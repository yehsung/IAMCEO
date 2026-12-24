// 감독자용 배포 도구(scripts/deploy-live.sh, scripts/install-mac.sh)의 --dry-run 과 앞선 상태 확인.
// 임시 홈·임시 git 저장소·가짜 실행 파일만 쓴다. 진짜 서비스·앱·키체인은 부르지 않는다(실제 실행은 가짜 서비스와 가짜 앱으로만 본다).
import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
// 짧은 프로세스를 많이 띄운다. 바쁜 Mac 에서 파일만 따로 돌려도(기본 5초) 떨어지지 않게 한다.
setDefaultTimeout(30_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

/** 상태를 바꾸는 명령은 부르면 실패하고 기록이 남는다. */
const MUST_NOT_RUN = ["launchctl", "sqlite3", "curl", "osascript", "open", "ditto", "mv", "cp", "rm", "mkdir", "lsof"];
function sandbox() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dep-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin"), home = join(dir, "home");
  mkdirSync(bin); mkdirSync(home);
  const script = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o700); };
  for (const name of MUST_NOT_RUN) script(name, `echo "${name} $*" >> "${dir}/ran.log"; exit 91`);
  script("pgrep", "exit 1");
  const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  const run = (name: string, args: string[], extra: Record<string, string> = {}) => {
    const result = Bun.spawnSync(["/bin/bash", join(root, "scripts", name), ...args], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: dir, ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
  };
  /** 기다리는 시간이 긴 것 여럿을 나란히 돌릴 때. */
  const runAsync = async (name: string, args: string[], extra: Record<string, string> = {}) => {
    const child = Bun.spawn(["/bin/bash", join(root, "scripts", name), ...args], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: dir, ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, output: out + error };
  };
  const ran = () => existsSync(join(dir, "ran.log")) ? readFileSync(join(dir, "ran.log"), "utf8") : "";
  const tree = () => (readdirSync(dir, { recursive: true }) as string[]).filter(path => !path.includes(".git/")).sort();
  return { dir, bin, home, script, put, run, runAsync, ran, tree };
}

function liveFixture() {
  const box = sandbox();
  const live = join(box.dir, "live");
  mkdirSync(live);
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "user.name=Fixture", "-c", "user.email=1+fixture@users.noreply.github.com", "-C", live, ...args], { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  box.put(join(live, "bin/iamceo.ts"), "// one"); box.put(join(live, "package.json"), `{"version":"0.9.0"}`); box.put(join(live, "bun.lock"), "one"); git("add", "."); git("commit", "-qm", "one");
  const old = git("rev-parse", "HEAD");
  git("checkout", "-qb", "next"); box.put(join(live, "bin/iamceo.ts"), "// two"); box.put(join(live, "package.json"), `{"version":"0.9.1"}`); git("commit", "-qam", "two");
  const next = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  const data = join(box.home, "data");
  mkdirSync(data, { recursive: true });
  const db = new Database(join(data, "iamceo.db"), { create: true });
  db.exec("CREATE TABLE marks (text TEXT); INSERT INTO marks VALUES ('라이브')"); db.close();
  box.put(join(data, "config.json"), JSON.stringify({ port: 7990, accessCode: "do-not-print" }));
  const plist = join(box.home, "Library/LaunchAgents/com.iamceo.server.plist");
  const service = (program: string[]) => box.put(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>com.iamceo.server</string>
<key>ProgramArguments</key><array>${program.map(item => `<string>${item}</string>`).join("")}</array>
<key>EnvironmentVariables</key><dict><key>IAMCEO_HOME</key><string>${data}</string></dict></dict></plist>`);
  service(["/opt/bun", join(live, "bin/iamceo.ts"), "serve"]);
  return { ...box, live, git, old, next, data, service };
}

test("deploy-live --dry-run: 백업·합치기·다시 시작을 차례대로 보이기만 하고 아무것도 바꾸지 않는다", () => {
  const f = liveFixture(), before = f.tree();
  const result = f.run("deploy-live.sh", [f.old.slice(0, 7), "next", "--dry-run"]);
  expect(result.code, result.output).toBe(0);
  const at = (needle: string) => { const index = result.output.indexOf(needle); expect(index, needle).toBeGreaterThanOrEqual(0); return index; };
  const order = [at("[dry-run] 백업:"), at("[dry-run] git -C"), at("[dry-run] launchctl kickstart -k gui/"), at("[dry-run] http://127.0.0.1:7990/api/health 가 0.9.1 이라고 답할 때까지"), at("[dry-run] 확인:"), at("[dry-run] 되돌리기")];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // 자료 그림을 옮긴 DB 는 옛 서버가 열지 않는다. 되돌리는 명령보다 먼저 알린다.
  expect(at("iamceo files pictures put-back 을 먼저")).toBeLessThan(at("reset --keep"));
  expect(result.output).toContain(`${f.old.slice(0, 7)} → ${f.next.slice(0, 7)} (커밋 1개)`);
  // 할 일은 모두 dry-run 표시가 붙는다('== ' 는 실제로 할 때의 표시다).
  expect(result.output).not.toMatch(/^== /m);
  expect(result.output).not.toContain("do-not-print");
  expect(f.ran()).toBe("");
  expect(f.git("rev-parse", "HEAD")).toBe(f.old);
  expect(f.tree()).toEqual(before);
});

/** next 에 DB 코드를 바꾼 커밋을 더한다. v34 면 지금 판에는 없는 0.4.0 의 이주 파일이다. */
function schemaCommit(f: ReturnType<typeof liveFixture>, file: string): string {
  f.git("checkout", "-q", "next"); f.put(join(f.live, file), "// tables"); f.git("add", "."); f.git("commit", "-qm", "schema");
  const to = f.git("rev-parse", "HEAD");
  f.git("checkout", "-q", "main");
  return to;
}

test("deploy-live --dry-run: DB 코드가 바뀐 커밋이면 예행을 끼우고, 33 → 34 면 대화를 지키는 되돌리기를 알린다", () => {
  const plain = liveFixture();
  expect(plain.run("deploy-live.sh", [plain.old, "next", "--dry-run"]).output).not.toContain("예행");
  const f = liveFixture(), before = f.tree(), same = schemaCommit(f, "server/db.ts");
  const kept = f.run("deploy-live.sh", [f.old, same, "--dry-run"]);
  expect(kept.code, kept.output).toBe(0);
  expect(kept.output.indexOf("[dry-run] 백업:")).toBeLessThan(kept.output.indexOf("[dry-run] 예행:"));
  expect(kept.output.indexOf("[dry-run] 예행:")).toBeLessThan(kept.output.indexOf("[dry-run] git -C"));
  expect(kept.output).toContain("남은 공간");
  expect(kept.output).not.toContain("step-down");
  const up = f.run("deploy-live.sh", [f.old, schemaCommit(f, "server/db-v34.ts"), "--dry-run"]);
  expect(up.code, up.output).toBe(0);
  const back = up.output.split("\n").find(line => line.includes("db step-down 33"))!;
  expect(back.indexOf("launchctl bootout")).toBeLessThan(back.indexOf("db step-down 33"));
  expect(back).toContain("db step-down 33 --close-cards --stop-programs &&");
  expect(back).toContain("켜 둔 프로그램도 꺼집니다");
  expect(back.indexOf("db step-down 33")).toBeLessThan(back.indexOf("reset --keep"));
  expect(back.indexOf("reset --keep")).toBeLessThan(back.indexOf("launchctl bootstrap"));
  expect(f.ran()).toBe("");
  expect(f.tree()).toEqual(before);
});

/** 백업은 python3 가 진짜로 뜬다. 나머지 읽기는 정해진 답이다. */
const SQLITE = `case "$*" in *quick_check*) echo ok ;; *) echo "idle|3" ;; esac`;

/** 예행까지만 실제로 돌리는 틀. bun 자리의 가짜가 예행의 답을 준다. */
function rehearsed(answer: string) {
  const f = liveFixture(), to = schemaCommit(f, "server/db.ts");
  for (const name of ["cp", "mkdir", "rm"]) f.script(name, `exec /bin/${name} "$@"`);
  f.script("sqlite3", SQLITE);
  f.script("lsof", "exit 1");
  f.script("fake-bun", `echo "$*" >> "${f.dir}/bun.log"; [ -f server/db.ts ] || exit 9; ${answer}`);
  f.service([join(f.bin, "fake-bun"), join(f.live, "bin/iamceo.ts"), "serve"]);
  return { ...f, to, result: f.run("deploy-live.sh", [f.old, to], { IAMCEO_DEPLOY_WAIT: "1", IAMCEO_DEPLOY_WATCH: "0" }) };
}

test("deploy-live: 예행이 실패하거나 35초를 넘으면 합치기 전에 멈춘다. 예행은 올릴 코드로 백업 사본을 쓴다", () => {
  for (const [answer, why] of [["echo '미리 돌려 보기 실패: migrate' >&2; exit 1", "예행이 실패했습니다"], ["echo startup_ms=36000", "36초가 걸렸습니다"]] as const) {
    const f = rehearsed(answer);
    expect(f.result.code, f.result.output).toBe(1);
    expect(f.result.output).toContain(why);
    expect(f.git("rev-parse", "HEAD")).toBe(f.old);
    expect(f.ran()).not.toContain("launchctl kickstart");
    expect(f.tree().filter(path => path.startsWith("iamceo-deploy."))).toEqual([]);
    expect(readFileSync(join(f.dir, "bun.log"), "utf8")).toMatch(/^\S*iamceo-deploy\.\w+\/bin\/iamceo\.ts db rehearse \S*\/backups\/pre-\S*\/iamceo\.db\n$/);
  }
  const good = rehearsed("echo startup_ms=34000");
  expect(good.result.output).toContain("예행에서 뜨는 데 34초");
  expect(good.git("rev-parse", "HEAD")).toBe(good.to);
  const [kept] = readdirSync(join(good.data, "backups")), copy = new Database(join(good.data, "backups", kept!, "iamceo.db"), { readonly: true });
  expect(copy.query("SELECT text FROM marks").all()).toEqual([{ text: "라이브" }]);
  copy.close();
}, 60_000);

test("deploy-live: 백업이 정한 시간 안에 끝나지 않으면 만들다 만 폴더를 지우고 합치기 전에 멈춘다", () => {
  const f = liveFixture();
  for (const name of ["cp", "mkdir", "rm"]) f.script(name, `exec /bin/${name} "$@"`);
  f.script("sqlite3", SQLITE); f.script("lsof", "exit 1");
  // 다른 프로세스가 DB 를 붙들고 놓지 않는다.
  const holder = new Database(join(f.data, "iamceo.db"));
  holder.exec("BEGIN EXCLUSIVE");
  const result = f.run("deploy-live.sh", [f.old, "next"], { IAMCEO_DEPLOY_BACKUP_MAX: "1" });
  holder.exec("ROLLBACK"); holder.close();
  expect(result.code, result.output).toBe(1);
  expect(result.output).toContain("백업을 만들지 못했습니다");
  expect(readdirSync(join(f.data, "backups"))).toEqual([]);
  expect(f.git("rev-parse", "HEAD")).toBe(f.old);
  expect(f.ran()).not.toContain("launchctl kickstart");
});

/** 진짜로 실행해 보는 틀: 서비스는 가짜 launchctl 이 띄우는 작은 health 서버다. body 는 그 서버의 답(version)과 처음 답한 뒤 살아 있는 초.
 * 뜨는 데 걸리는 시간은 세지 않는다(부하가 걸리면 몇 초가 된다). up 이면 launchctl 이 그 서버가 뜬 뒤에 돌아온다: 끝까지 기다려야 하는 판에서 wait 를 짧게 둔다. */
function deployed(serves: { version: string; seconds: number; wait: number; up?: boolean }) {
  const f = liveFixture(), port = 20_000 + Math.floor(Math.random() * 20_000);
  f.put(join(f.data, "config.json"), JSON.stringify({ port }));
  f.put(join(f.dir, "serve.py"), `import http.server, sys, threading, os
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        global answered
        if not answered: answered = True; threading.Timer(${serves.seconds}, lambda: os._exit(0)).start()
        self.send_response(200); self.end_headers(); self.wfile.write(b'{"ok":true,"version":"${serves.version}"}')
    def log_message(self, *a): pass
answered = False
threading.Timer(120, lambda: os._exit(0)).start()
server = http.server.ThreadingHTTPServer(("127.0.0.1", ${port}), H)
open("${f.dir}/up", "w").close()
server.serve_forever()
`);
  for (const name of ["cp", "mkdir", "rm"]) f.script(name, `exec /bin/${name} "$@"`);
  f.script("sqlite3", SQLITE);
  f.script("launchctl", `case "$1" in kickstart) nohup /usr/bin/python3 "${f.dir}/serve.py" >/dev/null 2>&1 & ${serves.up ? `for i in $(seq 600); do [ -e "${f.dir}/up" ] && break; sleep 0.1; done ` : ""};; print) echo "	job state = running" ;; esac`);
  f.script("curl", `printf '200 0.001s  '`);
  // 이 데이터 폴더의 엔진은 그대로고, 그 사이 다른 폴더의 시험 엔진 하나가 꺼진다.
  f.script("lsof", `case "$*" in *${f.data}/run/core*) echo ${process.pid} ;; esac`);
  f.script("pgrep", `[ -e "${f.dir}/seen" ] || { : > "${f.dir}/seen"; echo ${process.pid}; }`);
  return f.runAsync("deploy-live.sh", [f.old, "next"], { IAMCEO_DEPLOY_WAIT: `${serves.wait}`, IAMCEO_DEPLOY_WATCH: "3" });
}

test("deploy-live: 새 판이 준비돼 계속 답할 때만 성공이다. 늦게 죽는 판과 다른 판이 답하는 것은 실패로 끝난다", async () => {
  // 셋 다 기다리는 시간이 거의 전부다. 저마다 다른 폴더와 포트라 나란히 돌린다.
  const [good, late, other] = await Promise.all([deployed({ version: "0.9.1", seconds: 30, wait: 60 }), deployed({ version: "0.9.1", seconds: 1.5, wait: 60 }), deployed({ version: "0.9.0", seconds: 30, wait: 2, up: true })]);
  expect(good.code, good.output).toBe(0);
  expect(good.output).toContain("응답 0.9.1");
  expect(good.output).toContain("하루 넘게 쉰 팀장은 저절로 잠듭니다");
  expect(good.output).toContain("비서 모드 PM과 비서, 본사 AI는 새 도구를 받으러 쉬는 때 한 번 다시 열리고");
  expect(good.output).toContain("비서 모드 PM과 비서, 본사 AI는 새 판의 도구를 쥐고 있어");
  expect(late.code, late.output).toBe(1);
  expect(late.output).toContain("뜬 뒤에 서버가 멈췄습니다");
  expect(other.code, other.output).toBe(1);
  expect(other.output).toContain("다른 판 0.9.0");
}, 90_000);

test("deploy-live: 설치할 패키지가 바뀐 커밋은 준비했다고 적기 전에는 올리지 않는다", () => {
  const f = liveFixture();
  f.git("checkout", "-q", "next"); f.put(join(f.live, "bun.lock"), "two"); f.git("commit", "-qam", "deps");
  const to = f.git("rev-parse", "HEAD"); f.git("checkout", "-q", "main");
  const refused = f.run("deploy-live.sh", [f.old, to, "--dry-run"]);
  expect(refused.code, refused.output).toBe(1);
  expect(refused.output).toContain("설치할 패키지가 바뀌었습니다");
  expect(f.run("deploy-live.sh", [f.old, to, "--dry-run"], { IAMCEO_DEPS_READY: to.slice(0, 7) }).code).toBe(0);
});

test("deploy-live: 라이브가 적은 커밋이 아니거나, 바뀐 파일이 있거나, 앞으로만 합칠 수 없거나, 다른 폴더면 백업 전에 멈춘다", () => {
  const f = liveFixture();
  const refuse = (args: string[], why: string) => {
    // --dry-run 이 없어도 확인에서 멈춘다.
    const result = f.run("deploy-live.sh", args);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain(why);
    expect(f.ran()).toBe("");
  };
  refuse([f.next.slice(0, 7), "next"], "라이브의 커밋이 다릅니다");
  refuse(["main", "next"], "7자리 이상");
  refuse([f.old, "no-such-branch"], "올릴 커밋을 찾지 못했습니다");
  refuse([f.old, f.old], "이미 그 커밋입니다");
  refuse([f.old, "next", "--live", f.home], "다릅니다");
  writeFileSync(join(f.live, "stray.txt"), "");
  refuse([f.old, "next"], "커밋하지 않은 변경");
  rmSync(join(f.live, "stray.txt"));
  // 라이브에만 있는 커밋: next 로 앞으로만 합칠 수 없다.
  f.put(join(f.live, "only-live.txt"), ""); f.git("add", "."); f.git("commit", "-qm", "live only");
  refuse([f.git("rev-parse", "HEAD"), "next"], "앞으로만 합칠 수 없습니다");
  f.git("checkout", "-q", "next");
  refuse([f.next, "main"], "main 이 아닙니다");
  // 앱에 든 서버(소스 폴더가 아님)는 이 도구의 몫이 아니다.
  f.service(["/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo", "serve"]);
  refuse([f.old, "next"], "소스 폴더에서 돌지 않습니다");
  expect(f.run("deploy-live.sh", []).code).toBe(2);
});

/** codesign 흉내: 앱마다 옆에 둔 sig 파일(팀, 서명 조건)을 읽는다. 권한은 서버 실행 파일 옆의 rights. */
function appFixture() {
  const box = sandbox();
  const app = (path: string, o: { version: string; team: string; bundle?: string }) => {
    box.put(join(path, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${o.bundle ?? "com.example.app"}</string><key>CFBundleShortVersionString</key><string>${o.version}</string></dict></plist>`);
    box.put(join(path, "Contents/MacOS/IAMCEO"), "app");
    box.put(join(path, "Contents/Resources/runtime/iamceo"), "server");
    box.put(join(path, "Contents/team"), o.team);
    return path;
  };
  box.script("codesign", `for last; do :; done
base=\${last%/Contents/*}
case "$*" in
  *--force*|*--sign*) echo "codesign $*" >> "${box.dir}/ran.log"; exit 91 ;;
  *--entitlements*) [ "$(cat "$base/Contents/team")" = "not set" ] || printf '<plist>rights</plist>' ;;
  "-d -r- "*) echo "designated => team $(cat "$base/Contents/team")" >&2 ;;
  "-dv "*) echo "TeamIdentifier=$(cat "$base/Contents/team")" >&2 ;;
  "--verify "*) exit 0 ;;
  *) exit 90 ;;
esac`);
  box.script("security", `echo '  1) 00 "Developer ID Application: Someone Else (OTHERTEAM1)"'; echo '  2) 00 "Developer ID Application: Fixture (FIXTURETM1)"'`);
  return { ...box, app, installed: app(join(box.dir, "Apps/IAMCEO.app"), { version: "0.9.0", team: "FIXTURETM1" }) };
}

test("install-mac --dry-run: 서명 → 서명 조건 확인 → 앞 앱 백업과 교체 → 열기 차례를 보이기만 한다", () => {
  const f = appFixture();
  const built = f.app(join(f.dir, "built/IAMCEO.app"), { version: "0.9.1", team: "not set" });
  const before = f.tree();
  const result = f.run("install-mac.sh", [built, "--dry-run", "--installed", f.installed]);
  expect(result.code, result.output).toBe(0);
  const at = (needle: string) => { const index = result.output.indexOf(needle); expect(index, needle).toBeGreaterThanOrEqual(0); return index; };
  const order = [at("설치된 앱 0.9.0 → 새 앱 0.9.1"), at("[dry-run] 서명("), at("[dry-run] 확인: 서명이 온전하고"), at("[dry-run] 확인: 앱에 든 서버"), at("[dry-run] 새 앱을"), at("[dry-run] 앱 열고")];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(result.output).not.toMatch(/^== /m);
  expect(f.ran()).toBe("");
  expect(f.tree()).toEqual(before);
  // 이미 같은 조건으로 서명된 앱은 다시 서명하지 않는다.
  const signed = f.app(join(f.dir, "signed/IAMCEO.app"), { version: "0.9.1", team: "FIXTURETM1" });
  const again = f.run("install-mac.sh", [signed, "--dry-run", "--installed", f.installed]);
  expect(again.code, again.output).toBe(0);
  expect(again.output).toContain("이미 설치된 앱과 같은 조건으로 서명돼 있습니다");
  expect(again.output).not.toContain("서명(");
  expect(f.ran()).toBe("");
});

test("install-mac: 새 앱을 옆에 먼저 복사해 확인한 뒤 바꾼다. 복사에 실패하면 설치된 앱은 그대로다. 낮은 판은 --version 을 적어야 넣는다", () => {
  const f = appFixture(), version = (path: string) => /String<\/key><string>([^<]+)/.exec(readFileSync(join(path, "Contents/Info.plist"), "utf8"))![1];
  const apps = () => readdirSync(join(f.dir, "Apps"));
  const build = (name: string, v: string) => {
    const path = f.app(join(f.dir, name, "IAMCEO.app"), { version: v, team: "FIXTURETM1" }), server = join(path, "Contents/Resources/runtime/iamceo");
    writeFileSync(server, `#!/bin/sh\necho ${v}\n`); chmodSync(server, 0o700);
    return path;
  };
  for (const name of ["mv", "mkdir", "rm"]) f.script(name, `exec /bin/${name} "$@"`);
  const built = build("built", "0.9.1"), older = build("older", "0.8.9");
  f.script("ditto", `/bin/mkdir -p "$2"; exit 1`);
  const failed = f.run("install-mac.sh", [built, "--installed", f.installed], { IAMCEO_HOME: join(f.home, "data") });
  expect(failed.code, failed.output).toBe(1);
  expect(failed.output).toContain("설치된 앱은 그대로입니다");
  expect([apps(), version(f.installed)]).toEqual([["IAMCEO.app"], "0.9.0"]);

  const low = f.run("install-mac.sh", [older, "--dry-run", "--installed", f.installed]);
  expect(low.code, low.output).toBe(1);
  expect(low.output).toContain("설치된 앱보다 낮은 판입니다");
  expect(f.run("install-mac.sh", [older, "--dry-run", "--installed", f.installed, "--version", "0.8.9"]).code).toBe(0);

  // 여는 단계는 가짜라 '떠 있지 않다'로 끝난다. 그때까지 앱은 바뀌어 있다.
  f.script("ditto", `exec /bin/cp -R "$1" "$2"`); f.script("open", "exit 0"); f.script("python3", "exit 0");
  const done = f.run("install-mac.sh", [built, "--installed", f.installed], { IAMCEO_HOME: join(f.home, "data") });
  expect(done.output).toContain("앱이 떠 있지 않습니다");
  expect([apps(), version(f.installed)]).toEqual([["IAMCEO.app"], "0.9.1"]);
});

test("install-mac: 판·앱이 다르거나, 설치된 앱이 없거나 배포 서명이 아니거나, 같은 팀의 인증서가 없으면 아무것도 하지 않고 멈춘다", () => {
  const f = appFixture();
  const built = f.app(join(f.dir, "built/IAMCEO.app"), { version: "0.9.1", team: "not set" });
  const refuse = (args: string[], why: string) => {
    const result = f.run("install-mac.sh", args);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain(why);
    expect(f.ran()).toBe("");
  };
  refuse([built, "--installed", f.installed, "--version", "0.9.2"], "앱의 판이 다릅니다");
  refuse([built, "--installed", join(f.dir, "Apps/none.app")], "설치된 앱이 없습니다");
  refuse([f.installed, "--installed", f.installed], "같은 폴더");
  refuse([f.app(join(f.dir, "other/IAMCEO.app"), { version: "0.9.1", team: "not set", bundle: "com.example.other" }), "--installed", f.installed], "다른 앱");
  refuse([built, "--installed", f.app(join(f.dir, "adhoc/IAMCEO.app"), { version: "0.9.0", team: "not set" })], "배포 서명이 없어");
  f.script("security", `echo '  1) 00 "Developer ID Application: Someone Else (OTHERTEAM1)"'`);
  refuse([built, "--installed", f.installed], "인증서가 없습니다");
  expect(f.run("install-mac.sh", []).code).toBe(2);
});

test("배포 도구에 이 Mac 의 값(팀 ID, 홈 경로, 프로세스 번호)이 없다", () => {
  for (const name of ["deploy-live.sh", "install-mac.sh"]) {
    const source = readFileSync(join(root, "scripts", name), "utf8");
    expect(source, name).not.toMatch(/\/Users\/|\/private\/tmp\//);
    expect(source, name).not.toMatch(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10}\b/);
    expect(source, name).not.toMatch(/\bps [^\n]*-p \d|\bkill (-\w+ )?\d/);
  }
});
