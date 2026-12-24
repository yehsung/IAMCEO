#!/bin/bash
# 0.4.0(S9) 사람이 직접 돌리는 확인: launchd 로 뜬 서버가 다시 켜져도 켜 둔 프로그램이 남고, 새 서버가 이어받아 끌 수 있는가.
# 자동 시험(check.sh)과 CI 는 돌리지 않는다. 시험용 이름의 로그인 서비스를 잠깐 등록하므로 대표의 Mac 에서는 승인을 받고 돌린다.
# 라이브 서비스(com.iamceo.server)·라이브 홈(~/.iamceo)·포트 7878 은 쓰지 않는다. 임시 폴더에서 runs.ts 만 띄운다.
#   bash scripts/verify-runs-launchd.sh          등록하고 재고 지운다
#   bash scripts/verify-runs-launchd.sh --direct launchd 없이 같은 차례를 돌려 스크립트만 확인한다
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd -P)"
bun="$(command -v bun)" || { echo "bun 이 없습니다" >&2; exit 1; }
dir="$(mktemp -d "${TMPDIR:-/tmp}/iamceo-runs-launchd.XXXXXX")"; dir="$(cd "$dir" && pwd -P)"
label="com.iamceo.verify-runs.$$"; domain="gui/$(id -u)"; direct=0; harness=""
[ "${1:-}" = "--direct" ] && direct=1

cleanup() {
  # 프로그램부터 끈다(이 스크립트가 켠 것만: 하네스가 pid 와 시작 시각을 확인하고 끈다).
  touch "$dir/stop"; for _ in $(seq 1 40); do [ -f "$dir/stopped" ] && break; sleep 0.25; done
  if [ "$direct" = 1 ]; then [ -z "$harness" ] || kill "$harness" 2>/dev/null || true
  else launchctl bootout "$domain/$label" 2>/dev/null || true; fi
  [ -f "$dir/stopped" ] || { echo "프로그램을 끄지 못했습니다. 기록을 남깁니다: $dir" >&2; return; }
  rm -rf "$dir"
}
trap cleanup EXIT

mkdir "$dir/home" "$dir/work"
cat > "$dir/harness.ts" <<TS
import { existsSync, writeFileSync } from "node:fs";
import { Bus } from "$repo/server/bus.ts";
import { openDb } from "$repo/server/db.ts";
import { projectFlows, V040_READY } from "$repo/server/project-flow.ts";
import { ProgramRuns } from "$repo/server/runs.ts";
import { Store } from "$repo/server/store.ts";
(V040_READY as Record<string, boolean>).programs = true;
const dir = "$dir", store = new Store(openDb(dir + "/home/iamceo.db"), new Bus());
store.patchSettings({ permissionMode: "bypassPermissions" });
const project = store.listProjects().find(p => p.name === "verify") ?? store.createProject({ name: "verify", cwd: dir + "/work" });
const member = store.listMembers(project.id).find(m => m.handle === "web") ?? store.createMember({ projectId: project.id, handle: "web", name: "verify", kind: "worker", cwd: dir + "/work" });
await projectFlows(store).set(project.id, { programs: true });
const runs = new ProgramRuns(store, { home: dir + "/home" });
await runs.ready;
const before = (await runs.list(project.id))[0];
const run = before ?? (await runs.start(member, { name: "watch", command: "while true; do date; sleep 1; done", screen: false })).run;
const pid = store.db.query<{ pid: number | null }, []>("SELECT pid FROM member_runs").get()?.pid;
writeFileSync(dir + "/state", [process.pid, pid, run.state, before ? "adopted" : "started"].join(" ") + "\n");
let stopping = false;
setInterval(async () => {
  if (stopping || !existsSync(dir + "/stop")) return;
  stopping = true;
  try { await runs.stop(run.id, "owner"); writeFileSync(dir + "/stopped", ""); } catch (error) { console.error(error); stopping = false; }
}, 200);
process.on("SIGTERM", () => { void runs.close().then(() => process.exit(0)); });
TS

begin() {
  rm -f "$dir/state"
  if [ "$direct" = 1 ]; then "$bun" "$dir/harness.ts" >>"$dir/log" 2>&1 & harness=$!
  elif [ "$1" = first ]; then launchctl bootstrap "$domain" "$dir/job.plist"
  else launchctl kickstart -k "$domain/$label" >/dev/null; fi
  for _ in $(seq 1 80); do [ -s "$dir/state" ] && return 0; sleep 0.25; done
  echo "서버가 뜨지 않았습니다" >&2; cat "$dir/log" >&2 || true; return 1
}
# 라이브 서비스(bin/iamceo.ts launchdPlist)와 같은 모양: 묶음을 남기라는 칸(AbandonProcessGroup)을 쓰지 않는다.
cat > "$dir/job.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array><string>$bun</string><string>$dir/harness.ts</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>$dir/log</string><key>StandardErrorPath</key><string>$dir/log</string>
</dict></plist>
PLIST

begin first; read -r server1 pid1 state1 how1 < "$dir/state"
echo "처음: 서버 $server1, 프로그램 $pid1 ($state1, $how1)"
if [ "$direct" = 1 ]; then kill "$harness"; wait "$harness" 2>/dev/null || true; fi
begin again; read -r server2 pid2 state2 how2 < "$dir/state"
echo "다시: 서버 $server2, 프로그램 $pid2 ($state2, $how2)"
kill -0 "$pid1" 2>/dev/null || { echo "실패: 서버가 다시 켜지면서 프로그램도 꺼졌습니다" >&2; exit 1; }
[ "$server1" != "$server2" ] && [ "$pid1" = "$pid2" ] && [ "$state2" = running ] && [ "$how2" = adopted ] || { echo "실패: 이어받지 못했습니다" >&2; exit 1; }
touch "$dir/stop"; for _ in $(seq 1 40); do [ -f "$dir/stopped" ] && break; sleep 0.25; done
if kill -0 "$pid1" 2>/dev/null; then echo "실패: 이어받은 프로그램을 끄지 못했습니다" >&2; exit 1; fi
echo "통과: 서버가 다시 켜져도 프로그램이 남았고, 이어받아 껐습니다"
