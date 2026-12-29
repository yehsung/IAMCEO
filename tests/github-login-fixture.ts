// GitHub 계정 연결 시험의 바탕: 비서 모드 프로젝트에 팀장 둘, 그리고 가짜 gh. 진짜 gh 와 GitHub 에 닿지 않는다.
// 가짜 gh 가 찍는 글은 gh 2.96.0 의 `auth login --web`(pkg/cmd/auth/login, internal/authflow)이 터미널 밖에서 표준 오류에 찍는 것과 같다.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GithubConnectTimings } from "../server/github-connect.ts";
import type { GithubLogin, Member } from "../shared/types.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

export const CODE = "WDJB-MJHT", TOKEN = "gho_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE1234", ACCOUNT = "octo-dev";
/** allow 허용함 · deny 거절함 · expire 코드가 만료됨 · timeup gh 가 스스로 시간을 다 셈 · down GitHub 에 닿지 못함 · broken 그 밖의 실패. */
type Said = "allow" | "deny" | "expire" | "timeup" | "down" | "broken";

export function fakeGh() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-ghlogin-"))), bin = join(dir, "bin"), at = (name: string) => join(dir, name);
  mkdirSync(bin);
  writeFileSync(at("calls"), ""); writeFileSync(at("pids"), "");
  writeFileSync(join(bin, "gh"), `#!/bin/bash
echo "$*" >> "${at("calls")}"
if [ "$1 $2" = "api user" ]; then
  # 느린 답: 결과는 물은 때의 것이다.
  signed=; [ -e "${at("signed")}" ] && signed=1
  [ -e "${at("slow")}" ] && sleep "$(cat "${at("slow")}")"
  [ -e "${at("limited")}" ] && { echo '{"message":"API rate limit exceeded","status":"403"}'; echo "gh: API rate limit exceeded (HTTP 403)" >&2; exit 1; }
  [ -e "${at("offline")}" ] && { echo "error connecting to api.github.com" >&2; exit 1; }
  if [ -n "$GH_TOKEN$GITHUB_TOKEN" ] && [ ! -e "${at("envok")}" ]; then echo '{"message":"Bad credentials","status":"401"}'; echo "gh: Bad credentials (HTTP 401)" >&2; exit 1; fi
  if [ -n "$signed" ] || [ -e "${at("envok")}" ]; then echo '{"login":"${ACCOUNT}"}'; exit 0; fi
  echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4
fi
if [ "$1 $2" = "auth status" ]; then [ -e "${at("signed")}" ]; exit; fi
if [ "$1 $2" = "repo list" ]; then echo '[]'; exit 0; fi
[ "$1 $2" = "auth login" ] || { echo "unexpected: $*" >&2; exit 9; }
/usr/bin/env > "${at("env")}"
[ -e "${at("old")}" ] && { echo "unknown flag: --skip-ssh-key" >&2; exit 1; }
[ -e "${at("stubborn")}" ] && trap '' TERM
# 진짜 gh 도 자격 증명을 정하느라 git 을 띄운다. 묶음째 끝나는지 본다.
sleep 300 >/dev/null 2>&1 &
echo "$$ $!" >> "${at("pids")}"
[ -e "${at("mute")}" ] && while :; do sleep 0.05; done
printf '\\n\\033[0;33m!\\033[0m First copy your one-time code: \\033[0;1;39m${CODE}\\033[0m\\n' >&2
printf 'Open this URL to continue in your web browser: %s\\n' "$(cat "${at("url")}" 2>/dev/null || echo https://github.com/login/device)" >&2
while :; do
  case "$(cat "${at("said")}" 2>/dev/null)" in
    allow) [ -e "${at("lost")}" ] || touch "${at("signed")}"; echo "${TOKEN}" > "${at("hosts.yml")}"; printf '✓ Authentication complete.\\n- gh config set -h github.com git_protocol https\\n✓ Configured git protocol\\n✓ Logged in as ${ACCOUNT}\\n' >&2; exit 0;;
    deny) echo "failed to authenticate via web browser: This 'device_code' has been denied. (access_denied)" >&2; exit 1;;
    expire) echo "failed to authenticate via web browser: This 'device_code' has expired. (expired_token)" >&2; exit 1;;
    down) echo 'failed to authenticate via web browser: Post "https://github.com/login/oauth/access_token": dial tcp: lookup github.com: no such host' >&2; exit 1;;
    timeup) echo "failed to authenticate via web browser: context deadline exceeded" >&2; exit 1;;
    broken) echo "failed to authenticate via web browser: ${TOKEN}" >&2; exit 1;;
  esac
  sleep 0.02
done
`);
  chmodSync(join(bin, "gh"), 0o755);
  const read = (name: string) => existsSync(at(name)) ? readFileSync(at(name), "utf8") : "";
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  return {
    dir, bin,
    on: (name: "signed" | "offline" | "limited" | "envok" | "old" | "stubborn" | "mute" | "lost") => writeFileSync(at(name), ""),
    off: (name: string) => rmSync(at(name), { force: true }),
    /** 계정을 묻는 답을 늦춘다(초). */
    slow: (seconds: number) => writeFileSync(at("slow"), String(seconds)),
    url: (value: string) => writeFileSync(at("url"), value),
    say: (value: Said | "") => writeFileSync(at("said"), value),
    calls: () => read("calls").split("\n").filter(Boolean),
    logins: () => read("calls").split("\n").filter(line => line.startsWith("auth login")),
    env: () => read("env"),
    /** 지금까지 띄운 gh 와 그 자식 가운데 살아 있는 것. */
    left: () => read("pids").split(/\s+/).filter(Boolean).map(Number).filter(alive),
    /** 시험이 끝나면 남은 것을 끄고 지운다. */
    close: () => { for (const pid of read("pids").split(/\s+/).filter(Boolean).map(Number)) if (alive(pid)) process.kill(pid, "SIGKILL"); rmSync(dir, { recursive: true, force: true }); },
  };
}

export async function githubLoginFixture(closers: (() => unknown)[], opts: { timings?: GithubConnectTimings; env?: NodeJS.ProcessEnv } = {}) {
  const gh = fakeGh(), notices: string[] = [];
  closers.push(() => gh.close());
  const env: NodeJS.ProcessEnv = { PATH: `${gh.bin}:${GIT_PATH}`, HOME: gh.dir, IAMCEO_TEST: "1", IAMCEO_SECRET: "x", GH_DEBUG: "api", GH_FORCE_TTY: "80", BROWSER: "/bin/false", ...opts.env };
  const deps = { githubEnv: env, githubLogin: { killMs: 200, retryMs: 5, ...opts.timings }, worktreeEnv: { PATH: GIT_PATH, IAMCEO_WORKTREE_WRITES: "1", GIT_CONFIG_NOSYSTEM: "1", HOME: gh.dir } };
  const t = await secretaryOn({ notifier: title => { notices.push(title); }, deps });
  t.store.patchSettings({ notifyMac: true });
  const lead = await withWorker(t, "결제 연동", "pay"), other = await withWorker(t, "지도 정리", "map"), connect = t.orch.github.connect;
  const cards = () => t.store.listOpenDecisions(t.project.id).filter(d => d.githubConnect);
  const card = (member: Member = lead) => { const said = connect.ask(t.store.requireMember(member.id)), found = cards()[0]; if (!found) throw new Error(String(said)); return found; };
  /** 이 직원에게 간 글 가운데 이 말이 든 것. */
  const heard = (id: string, what: string) => t.runner.textsTo(id).concat(t.store.listPending(id).map(d => d.text)).filter(x => x.includes(what));
  const phase = async (want: GithubLogin["phase"]) => { await until(() => connect.state()?.phase === want, `${want}: 지금 ${JSON.stringify(connect.state())}`); return connect.state()!; };
  const said = () => t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id && m.kind === "알림").map(m => m.body);
  return { ...t, gh, env, deps, notices, lead, other, connect, cards, card, heard, phase, said };
}
export type GithubLoginFixture = Awaited<ReturnType<typeof githubLoginFixture>>;
