// 0.2.13 점검표 '개발 도구'(run-verify-13)와 가져오기가 남긴 git 훅 끄기 되돌리기(run-verify-7), 서비스 PATH 에 폴더 더하기.
// 진짜 로그인 셸·gh 는 부르지 않는다: 셸은 임시 폴더의 가짜 셸(이름만 zsh)로, gh 는 주입한 실행기로 본다.
// git 설정 고치기는 진짜 git 으로 임시 저장소의 .git/config 에서만 한다.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCTOR_CHECK_IDS, type DoctorAction, type DoctorReport } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { appendPath, isServicePathDir, loadConfig, savedServicePath, updateConfigFile, VERSION, type Config } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { DevtoolsProbe, LOGIN_SHELL_CACHE_MS, hooksOffProjects, loginShellCommand, parseGhAuthStatus, parseLoginShellPath, pathDifferences, readLoginShellEnv, readLoginShellPath, restoreGitHooks, runCommand, servicePathDirState, type DevtoolsDeps, type DevtoolsFacts, type RunCommand } from "../server/devtools.ts";
import { doctorChecks, formatDoctorReport, doctorReport, toolFolderLabel, type DoctorFacts } from "../server/doctor.ts";
import { CLONE_HARDENING, gitConfigEntries, hardeningLeft, hardeningUnsetArgs } from "../server/git-hardening.ts";
import { startServer, type RunningServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { Store } from "../server/store.ts";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const REAL_GIT = Bun.which("git") ?? "/usr/bin/git";
function temp(prefix = "iamceo-devtools-"): string { return realpathSync(mkdtempSync(join(tmpdir(), prefix))); }
function exe(path: string, body = "#!/bin/sh\nexit 0\n"): string { writeFileSync(path, body); chmodSync(path, 0o755); return path; }
function git(args: string[], cwd?: string): string {
  const result = Bun.spawnSync([REAL_GIT, ...args], { cwd, env: { HOME: tmpdir(), PATH: "/usr/bin:/bin" } });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}
/** IAMCEO 가져오기(gh 경로)가 남긴 것과 같은 저장소. */
function hardenedRepo(root: string, name: string, extra: string[][] = []): string {
  const dir = join(root, name);
  git(["init", "-q", dir]);
  for (const item of CLONE_HARDENING) git(["-C", dir, "config", item.key, item.value]);
  for (const [key, value] of extra) git(["-C", dir, "config", key!, value!]);
  return dir;
}

describe("가져오기 보호값 읽기(git-hardening)", () => {
  test("섹션·부섹션·옛 꼴·따옴표·주석을 읽고, 우리 값과 같은 것만 '남았다'고 본다", () => {
    const text = `[core]\n\tbare = false\n\thooksPath = "/dev/null" # 가져오기\n[protocol "file"]\n\tallow = never\n[user]\n\tname = t\n`;
    expect(gitConfigEntries(text)).toContainEqual({ key: "core.hookspath", value: "/dev/null" });
    expect(gitConfigEntries(text)).toContainEqual({ key: "protocol.file.allow", value: "never" });
    expect(hardeningLeft(text).map(item => item.key)).toEqual(["protocol.file.allow", "core.hooksPath"]);
    expect(hardeningLeft("[Protocol.File]\n  allow=never\n")).toEqual([{ key: "protocol.file.allow", value: "never" }]);
    expect(hardeningLeft("[core]\n\thooksPath = .husky\n[protocol \"file\"]\n\tallow = user\n")).toEqual([]);
  });

  test("지우기 인자는 값까지 같은 줄만 지운다: 사용자가 정한 다른 값은 그대로 남는다", () => {
    const root = temp(), config = join(root, "config");
    writeFileSync(config, `[core]\n\thooksPath = .husky\n\thooksPath = /dev/null\n[protocol "file"]\n\tallow = never\n[user]\n\tname = t\n`);
    for (const item of CLONE_HARDENING) expect(Bun.spawnSync([REAL_GIT, ...hardeningUnsetArgs(config, item)]).exitCode).toBe(0);
    const after = readFileSync(config, "utf8");
    expect(after).toContain("hooksPath = .husky");
    expect(hardeningLeft(after)).toEqual([]);
    expect(after).toContain("name = t");
    // 다시 지우면 지울 줄이 없다(5). 그 밖의 줄은 그대로.
    expect(Bun.spawnSync([REAL_GIT, ...hardeningUnsetArgs(config, CLONE_HARDENING[1]!)]).exitCode).toBe(5);
    expect(readFileSync(config, "utf8")).toBe(after);
  });
});

describe("훅을 꺼 둔 프로젝트와 되돌리기", () => {
  test("둘 다 남은 저장소만 알리고, 같은 폴더는 한 번, 훅 설치 도구 표식을 함께 준다", () => {
    const root = temp();
    const both = hardenedRepo(root, "both");
    mkdirSync(join(both, ".husky"));
    writeFileSync(join(both, ".pre-commit-config.yaml"), "repos: []\n");
    const onlyHooks = join(root, "only-hooks");
    git(["init", "-q", onlyHooks]); git(["-C", onlyHooks, "config", "core.hooksPath", "/dev/null"]);
    const userHooks = join(root, "user-hooks");
    git(["init", "-q", userHooks]); git(["-C", userHooks, "config", "core.hooksPath", ".husky"]); git(["-C", userHooks, "config", "protocol.file.allow", "never"]);
    const plain = join(root, "plain"); mkdirSync(plain);
    const found = hooksOffProjects([
      { id: "a", name: "결제 연동", cwd: both }, { id: "a2", name: "같은 폴더", cwd: both },
      { id: "b", name: "훅만", cwd: onlyHooks }, { id: "c", name: "사용자 훅", cwd: userHooks }, { id: "d", name: "git 없음", cwd: plain },
      { id: "e", name: "없는 폴더", cwd: join(root, "gone") },
    ]);
    expect(found).toEqual([{ projectId: "a", name: "결제 연동", reinstall: [".husky", ".pre-commit-config.yaml"] }]);
  });

  test("되돌리기는 그 두 값만 지우고 다른 설정은 그대로 둔다. 남은 것이 없으면 손대지 않는다", async () => {
    const root = temp();
    const repo = hardenedRepo(root, "repo", [["user.name", "t"], ["core.autocrlf", "input"]]);
    writeFileSync(join(repo, "lefthook.yml"), "pre-commit: {}\n");
    const before = git(["-C", repo, "config", "--local", "--list"]);
    expect(await restoreGitHooks(repo, null)).toEqual({ state: "no_git" });
    expect(git(["-C", repo, "config", "--local", "--list"])).toBe(before);
    expect(await restoreGitHooks(repo, REAL_GIT)).toEqual({ state: "restored", reinstall: ["lefthook.yml"] });
    const after = git(["-C", repo, "config", "--local", "--list"]).toLowerCase();
    expect(after).not.toContain("core.hookspath");
    expect(after).not.toContain("protocol.file.allow");
    expect(after).toContain("user.name=t");
    expect(after).toContain("core.autocrlf=input");
    expect(await restoreGitHooks(repo, REAL_GIT)).toEqual({ state: "not_off" });
    // 하나만 남았으면(우리가 남긴 것인지 모른다) 손대지 않는다.
    git(["-C", repo, "config", "core.hooksPath", "/dev/null"]);
    expect(await restoreGitHooks(repo, REAL_GIT)).toEqual({ state: "not_off" });
    expect(git(["-C", repo, "config", "core.hooksPath"]).trim()).toBe("/dev/null");
  });

  test("git 이 지우지 못하면 실패로 알린다", async () => {
    const repo = hardenedRepo(temp(), "repo");
    const failing: RunCommand = async () => ({ code: 128, output: "", timedOut: false });
    expect(await restoreGitHooks(repo, REAL_GIT, failing)).toEqual({ state: "failed" });
  });
});

describe("로그인 셸 PATH", () => {
  /** 가짜 로그인 셸: 이름만 zsh. 셸 설정처럼 글을 찍고 PATH 를 바꾼 뒤 받은 명령(-c 다음 인자)을 /bin/sh 로 돌린다. */
  function fakeShell(body: string): { shell: string; root: string } {
    const root = temp(), bin = join(root, "bin"); mkdirSync(bin);
    return { root, shell: exe(join(bin, "zsh"), `#!/bin/sh\n${body}\nfor last; do :; done\nexec /bin/sh -c "$last"\n`) };
  }

  test("셸 설정이 찍는 글(앞뒤·표준 오류)을 견디고 표식 사이의 PATH 만 읽는다. 환경은 짧은 PATH 와 홈·사용자만", async () => {
    const { root, shell } = fakeShell(`echo "welcome to zsh"; echo "nvm: warning" >&2; /usr/bin/env > "$HOME/seen-env"; printf '%s\\n' "$@" > "$HOME/seen-args"; PATH="/opt/mise/shims:$PATH:/Users/u/.cargo/bin"; export PATH`);
    const home = join(root, "home"); mkdirSync(home);
    const path = await readLoginShellPath({ shell, env: { HOME: home, USER: "u", PATH: "/server/only", IAMCEO_HOME: "/secret", GH_TOKEN: "gho_secret" } });
    expect(path).toBe("/opt/mise/shims:/usr/bin:/bin:/usr/sbin:/sbin:/Users/u/.cargo/bin");
    const seen = readFileSync(join(home, "seen-env"), "utf8");
    expect(seen).toContain("USER=u");
    expect(seen).toContain("IAMCEO_SHELL_PROBE=1");
    expect(seen).not.toContain("IAMCEO_HOME");
    expect(seen).not.toContain("gho_secret");
    expect(seen).not.toContain("/server/only");
    expect(readFileSync(join(home, "seen-args"), "utf8").split("\n").slice(0, 3)).toEqual(["-l", "-i", "-c"]);
  });

  test("답하지 않는 셸은 시간 제한에 끊고 null. 띄운 뒤 작업이 출력 관을 쥐어도 기다리지 않는다", async () => {
    const slow = fakeShell("/bin/sleep 10");
    const started = performance.now();
    expect(await readLoginShellPath({ shell: slow.shell, env: { HOME: slow.root }, timeoutMs: 300 })).toBeNull();
    expect(performance.now() - started).toBeLessThan(3_000);
    const holder = fakeShell("(/bin/sleep 8; echo late) &");
    const begun = performance.now();
    expect(await readLoginShellPath({ shell: holder.shell, env: { HOME: holder.root }, timeoutMs: 5_000 })).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
    expect(performance.now() - begun).toBeLessThan(3_000);
  });

  test("표식이 없거나 깨진 출력은 null. 받지 않는 셸(csh·상대 경로)은 띄우지 않는다", async () => {
    expect(parseLoginShellPath("noise\n__IAMCEO_PATH_BEGIN__/a:/b\n__IAMCEO_PATH_END__\nbye")).toBe("/a:/b");
    expect(parseLoginShellPath("__IAMCEO_PATH_BEGIN__/a\n/b\n__IAMCEO_PATH_END__")).toBeNull();
    expect(parseLoginShellPath("no markers")).toBeNull();
    expect(loginShellCommand("/bin/csh")).toBeNull();
    expect(loginShellCommand("zsh")).toBeNull();
    let ran = false;
    const run: RunCommand = async () => { ran = true; return { code: 0, output: "", timedOut: false }; };
    expect(await readLoginShellPath({ shell: "/bin/tcsh", run })).toBeNull();
    expect(ran).toBe(false);
  });
});

describe("PATH 비교", () => {
  test("터미널에만 있는 폴더는 서버가 못 찾는 실행 파일이 들었을 때만, 개발 명령은 다른 파일로 잡힐 때만 알린다", () => {
    const root = temp();
    const dir = (name: string) => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path; };
    const server = dir("server"), mise = dir("mise/shims"), dup = dir("dup"), empty = dir("empty");
    exe(join(server, "node")); exe(join(server, "git"));
    exe(join(mise, "node")); exe(join(mise, "cargo")); writeFileSync(join(mise, "README"), "not executable");
    exe(join(dup, "git"));
    const loginPath = [mise, `${dup}/`, empty, join(root, "gone"), "/System/Cryptexes/App/usr/bin", "relative/bin", server].join(":");
    expect(pathDifferences(server, loginPath)).toEqual({
      missing: [{ dir: mise, commands: ["cargo"] }],
      differs: [{ name: "node", terminal: join(mise, "node"), server: join(server, "node") }],
    });
    // 같은 PATH 면 알릴 것이 없다.
    expect(pathDifferences(server, server)).toEqual({ missing: [], differs: [] });
  });

  test("서비스 PATH 에 더할 폴더: 있는 폴더, 남이 쓸 수 없는 폴더만. 글자는 절대·정규화 경로만", () => {
    const root = temp(), open = join(root, "open"); mkdirSync(open); chmodSync(open, 0o777);
    expect(servicePathDirState(root)).toBe("ok");
    expect(servicePathDirState(open)).toBe("unsafe");
    expect(servicePathDirState(join(root, "gone"))).toBe("missing");
    expect(servicePathDirState(exe(join(root, "file")))).toBe("missing");
    // 검토 뒤: 위 폴더까지 본다. 남이 쓸 수 있는 폴더 안의 폴더는 바꿔치기될 수 있어 위험하고, sticky(/tmp 같은)면 괜찮다.
    const inner = join(open, "inner"); mkdirSync(inner); chmodSync(inner, 0o755);
    expect(servicePathDirState(inner)).toBe("unsafe");
    const sticky = join(root, "sticky"), kept = join(sticky, "bin"); mkdirSync(kept, { recursive: true });
    // Bun 1.3 의 chmodSync 는 sticky 비트를 떨군다(실측). 셸의 chmod 로 건다.
    expect(Bun.spawnSync(["chmod", "1777", sticky]).exitCode).toBe(0);
    expect(servicePathDirState(kept)).toBe("ok");
    // 그룹이 쓸 수 있는 폴더는 wheel·admin 그룹일 때만(모든 사용자가 든 staff 는 안 된다).
    const group = join(root, "group"); mkdirSync(group); chmodSync(group, 0o775);
    const gid = statSync(group).gid;
    expect(servicePathDirState(group)).toBe(gid === 0 || gid === 80 ? "ok" : "unsafe");
    // 링크는 따라간 실제 폴더로 본다.
    symlinkSync(inner, join(root, "link"));
    expect(servicePathDirState(join(root, "link"))).toBe("unsafe");
    for (const ok of ["/opt/homebrew/opt/openjdk@21/bin", "/Users/u/.cargo/bin"]) expect(isServicePathDir(ok)).toBe(true);
    for (const bad of ["relative/bin", "/a:b", "/a/../b", "/a/", "/", "/a\nb", 3]) expect(isServicePathDir(bad)).toBe(false);
    expect(appendPath("/a:/b", ["/c", "/a", "/c"])).toBe("/a:/b:/c");
    expect(appendPath(undefined, ["/c"])).toBe("/c");
  });
});

describe("gh 로그인 읽기", () => {
  test("로그인·범위만 뽑는다(토큰 글자는 남기지 않는다). 새·옛 출력, 로그인 안 됨, 만료, 시간 초과", () => {
    const current = "github.com\n  ✓ Logged in to github.com account mona (keyring)\n  - Active account: true\n  - Git operations protocol: https\n  - Token: gho_************************************\n  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'\n";
    const parsed = parseGhAuthStatus(current);
    expect(parsed).toEqual({ login: "yes", scopes: ["gist", "read:org", "repo", "workflow"] });
    expect(JSON.stringify(parsed)).not.toContain("gho_");
    expect(parseGhAuthStatus("github.com\n  ✓ Logged in to github.com as mona (/Users/m/.config/gh/hosts.yml)\n  ✓ Token: *******************\n  ✓ Token scopes: gist, read:org, repo\n")).toEqual({ login: "yes", scopes: ["gist", "read:org", "repo"] });
    expect(parseGhAuthStatus("github.com\n  ✓ Logged in to github.com account mona (GH_TOKEN)\n  - Token: github_pat_****\n")).toEqual({ login: "yes", scopes: null });
    expect(parseGhAuthStatus("You are not logged into any GitHub hosts. To log in, run: gh auth login\n")).toEqual({ login: "no", scopes: null });
    expect(parseGhAuthStatus("github.com\n  X Failed to log in to github.com account mona (keyring)\n  - The token in keyring is invalid.\n")).toEqual({ login: "no", scopes: null });
    expect(parseGhAuthStatus("github.com\n  X Timeout trying to log in to github.com account mona (keyring)\n")).toEqual({ login: "unknown", scopes: null });
    expect(parseGhAuthStatus("")).toEqual({ login: "unknown", scopes: null });
  });
});

/** 주입한 실행기: git·gh 의 판과 gh auth status. 부른 명령을 적어 둔다. */
function fakeRun(options: { ghAuth?: string; xcodeSelect?: number } = {}): { run: RunCommand; calls: string[][] } {
  const calls: string[][] = [];
  // 명령줄 도구가 깔린 Mac 처럼 답할 때 가리킬 자리(usr/bin/git 이 있는 폴더).
  const developer = temp("iamceo-devtools-clt-");
  mkdirSync(join(developer, "usr", "bin"), { recursive: true });
  exe(join(developer, "usr", "bin", "git"));
  const run: RunCommand = async (argv, opts) => {
    calls.push(argv);
    if (argv[1] === "config") return runCommand(argv, opts);
    if (argv[0] === "/usr/bin/xcode-select") return (options.xcodeSelect ?? 0) === 0 ? { code: 0, output: `${developer}\n`, timedOut: false } : { code: options.xcodeSelect!, output: "", timedOut: false };
    if (argv[1] === "--version") return { code: 0, output: argv[0]!.endsWith("gh") ? "gh version 2.83.0 (2025-11-04)\n" : "git version 2.54.0 (Apple Git-157)\n", timedOut: false };
    if (argv[1] === "auth") return { code: 0, output: options.ghAuth ?? "  ✓ Logged in to github.com account mona (keyring)\n  - Token scopes: 'repo', 'workflow'\n", timedOut: false };
    return { code: 1, output: "", timedOut: false };
  };
  return { run, calls };
}

describe("DevtoolsProbe", () => {
  test("모은 사실: git·gh 판과 로그인, PATH 차이(더해 둔 폴더는 적용 전), 훅을 꺼 둔 프로젝트. 느린 사실은 10초 기억한다", async () => {
    const root = temp();
    const server = join(root, "server"), cargo = join(root, "home", ".cargo", "bin");
    mkdirSync(server); mkdirSync(cargo, { recursive: true });
    exe(join(cargo, "cargo"));
    const repo = hardenedRepo(root, "repo");
    const { run, calls } = fakeRun();
    let now = 0, shells = 0;
    const probe = new DevtoolsProbe({
      serverPath: () => server, run, now: () => now, home: join(root, "home"),
      loginPath: async () => { shells++; return `${server}:${cargo}`; },
      which: name => (name === "git" ? "/opt/git/bin/git" : name === "gh" ? "/opt/gh/bin/gh" : null),
    });
    const facts = await probe.facts({ projects: [{ id: "p", name: "결제 연동", cwd: repo }], extraPath: [cargo] });
    expect(facts).toEqual({
      git: { installed: true, version: "2.54.0" },
      gh: { installed: true, version: "2.83.0", login: "yes", scopes: ["repo", "workflow"] },
      path: { missing: [{ dir: cargo, commands: ["cargo"], pending: true }], differs: [] },
      hooksOff: [{ projectId: "p", name: "결제 연동", reinstall: [] }],
      home: join(root, "home"),
    });
    expect(calls).toContainEqual(["/opt/gh/bin/gh", "auth", "status", "--hostname", "github.com"]);
    await probe.facts({ projects: [], extraPath: [] });
    expect(shells).toBe(1);
    // gh·git 은 10초 뒤 다시 읽지만, 로그인 셸(대표의 .zshrc 가 돈다)은 10분 동안 다시 띄우지 않는다.
    const ghCalls = () => calls.filter(c => c[0] === "/opt/gh/bin/gh" && c[1] === "auth").length;
    const ghBefore = ghCalls();
    now = 10_000;
    await probe.facts({ projects: [], extraPath: [] });
    expect(ghCalls()).toBe(ghBefore + 1);
    expect(shells).toBe(1);
    expect(await probe.inLoginPath(cargo)).toBe(true);
    expect(shells).toBe(1);
    now = LOGIN_SHELL_CACHE_MS;
    await probe.facts({ projects: [], extraPath: [] });
    expect(shells).toBe(2);
    expect(await probe.inLoginPath(cargo)).toBe(true);
    expect(await probe.inLoginPath(join(root, "else"))).toBe(false);
  });

  test("명령줄 도구가 없는 Mac 의 /usr/bin/git 은 부르지 않는다(설치 창이 뜬다). 셸을 읽지 못하면 PATH 는 모른다", async () => {
    const { run, calls } = fakeRun({ xcodeSelect: 2 });
    const probe = new DevtoolsProbe({ serverPath: () => "/usr/bin", run, loginPath: async () => null, which: name => (name === "git" ? "/usr/bin/git" : null) });
    const facts = await probe.facts({ projects: [], extraPath: [] });
    expect(facts.git).toEqual({ installed: false, version: null });
    expect(facts.gh.installed).toBe(false);
    expect(facts.path).toBeNull();
    expect(calls).toEqual([["/usr/bin/xcode-select", "-p"]]);
    expect(await probe.inLoginPath("/usr/bin")).toBeNull();
  });
});

// ---- 판정 ----

const HOME = "/Users/u";
function devtools(patch: Partial<DevtoolsFacts> = {}): DevtoolsFacts {
  return {
    git: { installed: true, version: "2.54.0" },
    gh: { installed: true, version: "2.83.0", login: "yes", scopes: ["gist", "repo", "workflow"] },
    path: { missing: [], differs: [] },
    hooksOff: [],
    home: HOME,
    ...patch,
  };
}
const NOW = new Date("2026-12-11T03:00:00.000Z");
function facts(d: DevtoolsFacts | null, patch: Partial<DoctorFacts> = {}): DoctorFacts {
  return {
    now: NOW,
    server: { state: "running", ready: true, version: "0.2.13" },
    engine: { installed: true, available: true, version: "0.5.2", detail: null, status: { state: "ok", version: "0.5.2", expectedVersion: "0.5.2" } },
    providers: { claude: { installed: true, login: "yes" }, codex: { installed: true, login: "yes" } },
    codexInUse: true,
    cliVersions: [{ provider: "claude", installed: true, version: "2.1.322", known: true }],
    tailscale: { auto: true, address: "100.64.0.7", everOpened: true, status: { state: "ok", lastAddress: "100.64.0.7" } },
    service: { state: "running", pid: 42 },
    backup: { lastSuccessAt: new Date(NOW.getTime() - 3_600_000).toISOString(), failing: false, failures: 0, cause: null, intervalMs: 86_400_000, homeAgeMs: 30 * 86_400_000 },
    disk: { freeBytes: 120e9, totalBytes: 500e9 },
    devtools: d,
    ...patch,
  };
}
const itemOf = (id: string) => (d: DevtoolsFacts | null, lang: "ko" | "en" = "ko") => doctorChecks(facts(d), lang).find(item => item.id === id);
const check = itemOf("devtools"), hooksCheck = itemOf("git_hooks"), toolsCheck = itemOf("terminal_tools");

describe("점검 판정: 개발 도구", () => {
  test("사실이 없거나, git·gh 가 없고 알릴 것도 없으면 항목이 없다(점검표가 예전 그대로)", () => {
    expect(doctorChecks(facts(null)).map(item => item.id)).toEqual([...DOCTOR_CHECK_IDS]);
    expect(check(devtools({ git: { installed: false, version: null }, gh: { installed: false, version: null, login: "unknown", scopes: null } }))).toBeUndefined();
  });

  test("문제가 없으면 정상 한 줄, 고치는 법·단추 없음. 고정 목록 뒤, 고친 역할 지침 앞에 붙는다", () => {
    expect(check(devtools())).toEqual({ id: "devtools", state: "ok", title: "개발 도구", detail: "git 2.54.0 · GitHub CLI 2.83.0 로그인됨", more: "GitHub CLI 권한 범위: repo, workflow" });
    expect(check(devtools(), "en")).toMatchObject({ state: "ok", title: "Developer tools", detail: "git 2.54.0 · GitHub CLI 2.83.0 signed in", more: "GitHub CLI scopes: repo, workflow" });
    expect(check(devtools({ gh: { installed: false, version: null, login: "unknown", scopes: null } }))!.detail).toBe("git 2.54.0");
    const ids = doctorChecks(facts(devtools(), { roles: [{ kind: "worker", extra: { unreadable: false } }] as DoctorFacts["roles"] })).map(item => item.id);
    expect(ids.slice(-3)).toEqual(["disk", "devtools", "roles"]);
  });

  test("터미널에만 있는 도구는 안내로만(정상): 앞에는 도구 이름과 할 일, 폴더 경로·PATH 는 more 에만. 폴더마다 단추 하나, 더해 둔 폴더는 적용 전 표시", () => {
    const d = devtools({ path: {
      missing: [
        { dir: `${HOME}/.cargo/bin`, commands: ["cargo", "cargo-clippy", "rustc", "rustup", "x", "y"], pending: false },
        { dir: "/opt/homebrew/opt/openjdk@21/bin", commands: ["jshell"], pending: true },
      ],
      differs: [{ name: "node", terminal: `${HOME}/.local/share/mise/shims/node`, server: "/opt/homebrew/bin/node" }],
    } });
    const item = toolsCheck(d)!;
    expect(item).toMatchObject({ state: "ok", title: "터미널에서만 되는 도구", detail: "Rust, Java", fix: "그대로 두어도 괜찮습니다. 팀장에게 이 도구가 필요한 일을 맡길 때만 추가하세요." });
    expect(item.problem).toBeUndefined();
    for (const line of ["~/.cargo/bin (cargo, cargo-clippy, rustc…)", "/opt/homebrew/opt/openjdk@21/bin (jshell)"]) expect(item.more!.split("\n")).toContain(line);
    expect(item.actions).toEqual([
      { kind: "service_path_add", dir: `${HOME}/.cargo/bin`, commands: ["cargo", "cargo-clippy", "rustc", "rustup", "x"], pending: false, label: "Rust" },
      { kind: "service_path_add", dir: "/opt/homebrew/opt/openjdk@21/bin", commands: ["jshell"], pending: true, label: "Java" },
    ] satisfies DoctorAction[]);
    expect(toolsCheck(d, "en")).toMatchObject({ detail: "Rust, Java", fix: expect.stringContaining("You can leave this as it is") });
    // 모두 더해 두었으면 남은 것은 다시 시작뿐이다.
    expect(toolsCheck(devtools({ path: { missing: [d.path!.missing[1]!], differs: [] } }))!.fix).toContain("서버를 다시 시작하면");
    // 개발 도구 항목에는 도구 이야기가 섞이지 않는다. 다르게 잡히는 명령은 안내만(단추는 없다: 끝에 더하는 폴더로는 바뀌지 않는다). /usr/bin 의 Apple 껍데기 때문에 흔하다.
    const tools = check(d)!;
    expect(tools).toMatchObject({ state: "ok", detail: "git 2.54.0 · GitHub CLI 2.83.0 로그인됨" });
    expect(tools.fix).toBeUndefined();
    expect(tools.actions).toBeUndefined();
    expect(tools.more).toContain("전체 경로");
    expect(tools.more!.split("\n")).toContain("node: 터미널 ~/.local/share/mise/shims/node · 팀장 /opt/homebrew/bin/node");
    expect(toolsCheck(devtools({ path: { missing: [], differs: d.path!.differs } }))).toBeUndefined();
  });

  test("IAMCEO 가 훅을 꺼 둔 프로젝트는 제 항목 하나로 확인 필요와 단추. gh 로그인이 풀린 것은 안내만(정상), gh 는 있는데 git 이 없으면 확인 필요", () => {
    const off = devtools({ hooksOff: [{ projectId: "p1", name: "결제 연동", reinstall: [".husky"] }], gh: { installed: true, version: "2.83.0", login: "no", scopes: null },
      path: { missing: [{ dir: "/x/openjdk/bin", commands: ["jshell"], pending: false }], differs: [] } });
    const hooks = hooksCheck(off)!;
    expect(hooks).toMatchObject({ state: "warn", problem: "커밋할 때 도는 자동 검사가 꺼진 프로젝트가 있습니다", detail: "꺼진 프로젝트: 결제 연동" });
    // 다른 이야기(터미널의 도구, GitHub 로그인)가 섞이지 않고 한 문단으로 끝난다.
    expect(`${hooks.detail} ${hooks.fix} ${hooks.more}`).not.toMatch(/Java|터미널|gh auth/);
    expect(hooks.fix).not.toContain("\n");
    expect(hooks.more).toContain("core.hooksPath=/dev/null");
    expect(hooks.actions).toEqual([{ kind: "git_hooks_restore", projectId: "p1", project: "결제 연동", reinstall: [".husky"] }]);
    // 확인 필요는 훅 하나뿐이다.
    const ids = doctorChecks(facts(off)).filter(item => item.state !== "ok").map(item => item.id);
    expect(ids).toEqual(["git_hooks"]);
    expect(doctorChecks(facts(off)).map(item => item.id).slice(-3)).toEqual(["devtools", "git_hooks", "terminal_tools"]);
    const loggedOut = check(devtools({ gh: { installed: true, version: "2.83.0", login: "no", scopes: null } }))!;
    expect(loggedOut).toMatchObject({ state: "ok", detail: "git 2.54.0 · GitHub CLI 2.83.0 로그인 안 됨" });
    expect(loggedOut.fix).toContain("gh auth login");
    expect(check(devtools({ gh: { installed: true, version: null, login: "unknown", scopes: null } }))!.state).toBe("ok");
    const noGit = check(devtools({ git: { installed: false, version: null } }))!;
    expect(noGit).toMatchObject({ state: "warn", problem: "git이 없어 GitHub에서 프로젝트를 가져올 수 없습니다" });
    expect(noGit.fix).toContain("xcode-select --install");
  });

  test("터미널 PATH 를 읽지 못하면 그 사실만 적는다(확인 필요로 올리지 않는다). 고치는 법에 개발자 명령이 없다", () => {
    const item = check(devtools({ path: null }))!;
    expect(item.state).toBe("ok");
    expect(item.detail!.split("\n")).toHaveLength(1);
    expect(item.more).toContain("터미널의 설정을 제때 읽지 못해");
    for (const lang of ["ko", "en"] as const) {
      const all = doctorChecks(facts(devtools({ hooksOff: [{ projectId: "p", name: "x", reinstall: [] }], gh: { installed: true, version: null, login: "no", scopes: null },
        path: { missing: [{ dir: "/x/bin", commands: ["x"], pending: false }], differs: [] } })), lang).slice(-3);
      for (const one of all) expect(`${one.detail} ${one.fix}`).not.toMatch(/bun run|setup:core|iamceo open/);
    }
  });

  test("서버는 못 찾지만 터미널에는 있는 AI CLI 는 '설치하지 않음'이라 하지 않고, 그 줄에 바로 더하는 단추를 단다", () => {
    const dir = `${HOME}/.nvm/versions/node/v22.4.0/bin`;
    const d = (pending = false) => devtools({ path: { missing: [{ dir, commands: ["claude", "codex", "npm"], pending }, { dir: "/opt/agy/bin", commands: ["agy"], pending: false }], differs: [] } });
    const missing = { claude: { installed: false, login: "unknown" as const }, codex: { installed: false, login: "unknown" as const } };
    const line = (id: string, facts_: DoctorFacts, lang: "ko" | "en" = "ko") => doctorChecks(facts_, lang).find(item => item.id === id)!;
    const claude = line("claude", facts(d(), { providers: missing }));
    expect(claude).toMatchObject({ state: "fail", detail: "터미널에는 Claude Code가 있지만 서버가 찾지 못합니다 · ~/.nvm/versions/node/v22.4.0/bin",
      problem: "이 Mac에 있는 Claude Code를 IAMCEO가 찾지 못합니다",
      actions: [{ kind: "service_path_add", dir, commands: ["claude"], pending: false, label: "Claude Code" }] });
    expect(claude.fix).toContain("다시 설치하지 않아도 됩니다");
    expect(line("codex", facts(d(), { providers: missing, codexInUse: true }))).toMatchObject({ state: "fail", actions: [{ dir, commands: ["codex"] }] });
    expect(line("codex", facts(d(), { providers: missing, codexInUse: false }))).toMatchObject({ state: "unknown", actions: [{ label: "Codex" }] });
    expect(line("codex", facts(d(), { providers: missing, codexInUse: false })).problem).toBeUndefined();
    expect(line("gemini", facts(d(), { providers: missing, geminiInUse: true }))).toMatchObject({ state: "fail", actions: [{ dir: "/opt/agy/bin", commands: ["agy"] }] });
    // 더한 뒤 아직 다시 시작하지 않았으면 다시 시작만 남았다고 한다.
    const pending = line("claude", facts(d(true), { providers: missing }));
    expect(pending.fix).toContain("추가해 두었습니다");
    expect(pending.problem).toBe("서버를 다시 시작하면 Claude Code를 쓸 수 있습니다");
    // 단추 이름은 앱의 버전마다 다르고 다시 시작하는 단추는 앱이 관리하는 서버에만 보인다. 글은 단추를 부르지 않고 단추 없이 하는 법도 알린다.
    for (const item of [claude, pending]) {
      expect(item.fix).toContain("서버나 Mac을 다시 시작하면");
      expect(item.fix).not.toMatch(/'|iamceo service/);
      expect(item.more).toContain("iamceo service install --restart");
    }
    expect(pending.actions).toEqual([{ kind: "service_path_add", dir, commands: ["claude"], pending: true, label: "Claude Code" }]);
    expect(line("claude", facts(d(), { providers: missing }), "en").detail).toContain("available in Terminal");
    // 터미널에도 없거나 셸을 읽지 못했으면 예전처럼 설치를 권한다.
    for (const none of [devtools(), devtools({ path: null }), null]) {
      const item = line("claude", facts(none, { providers: missing }));
      expect(item).toMatchObject({ state: "fail", detail: "Claude Code, Codex CLI, Antigravity CLI(Gemini)를 모두 찾지 못했습니다" });
      expect(item.actions).toBeUndefined();
    }
  });

  test("도구 폴더의 이름: 아는 자리는 도구 이름, 모르면 부를 만한 명령만(숨은 파일·스크립트는 뺀다)", () => {
    const name = (dir: string, commands: string[] = ["x"], lang: "ko" | "en" = "ko") => toolFolderLabel(dir, commands, lang);
    expect(name("/opt/homebrew/opt/openjdk@21/bin")).toBe("Java");
    expect(name("/opt/anaconda3/bin")).toBe("Anaconda(Python)");
    expect(name(`${HOME}/Library/Android/sdk/emulator`)).toBe("Android 에뮬레이터");
    expect(name(`${HOME}/Library/Android/sdk/platform-tools`, ["adb"], "en")).toBe("Android SDK");
    expect(name(`${HOME}/.nvm/versions/node/v22.4.0/bin`)).toBe("Node.js");
    expect(name(`${HOME}/.npm-global/bin`)).toBe("npm으로 설치한 도구");
    expect(name("/opt/tools/bin", [".post-link.sh", "a.jar", "alpha", "beta", "gamma", "run.sh", "zeta"])).toBe("alpha, beta, gamma 등");
    expect(name("/opt/tools/bin", ["alpha", "beta"], "en")).toBe("alpha, beta");
    expect(name("/opt/tools/bin", [".only-hidden"])).toBe(".only-hidden");
    // 같은 이름은 글에 한 번만. 단추는 폴더마다 하나이고, 부를 만한 명령만 싣는다.
    const item = toolsCheck(devtools({ path: { missing: [{ dir: "/a/jdk-17/bin", commands: [".x.sh", "jshell"], pending: false }, { dir: "/a/jdk-21/bin", commands: ["jwebserver"], pending: false }], differs: [] } }))!;
    expect(item.detail).toBe("Java");
    expect(item.actions!.map(action => action.kind === "service_path_add" ? action.commands : [])).toEqual([["jshell"], ["jwebserver"]]);
  });

  test("앞에 보이는 글(detail·fix·problem)에는 개발 용어가 없다", () => {
    const d = devtools({ hooksOff: [{ projectId: "p", name: "결제 연동", reinstall: [".husky"] }],
      path: { missing: [{ dir: "/opt/homebrew/opt/openjdk@21/bin", commands: ["jshell"], pending: false }], differs: [{ name: "node", terminal: "/a/node", server: "/b/node" }] } });
    for (const lang of ["ko", "en"] as const) for (const item of [check(d, lang)!, hooksCheck(d, lang)!, toolsCheck(d, lang)!]) {
      expect(`${item.detail} ${item.fix} ${item.problem}`).not.toMatch(/PATH|훅|hook|extraPath|config\.json|core\.|MCP|\/bin/i);
    }
  });

  test("명령줄 출력은 여러 줄 설명의 이어지는 줄을 들여 쓴다", () => {
    const report = doctorReport(facts(devtools({ hooksOff: [{ projectId: "p", name: "결제 연동", reinstall: [] }] })), "ko", "0.2.13");
    expect(formatDoctorReport(report, "ko")).toContain("✓ 개발 도구 — git 2.54.0 · GitHub CLI 2.83.0 로그인됨\n    GitHub CLI 권한 범위: repo, workflow\n! 커밋할 때 도는 자동 검사 — 꺼진 프로젝트: 결제 연동\n    고치는 법: ");
    // 명령줄은 접을 수 없으니 기술 정보까지 다 보인다.
    expect(formatDoctorReport(report, "ko")).toContain("core.hooksPath=/dev/null");
    expect(formatDoctorReport(report, "ko")).toContain("버튼은 앱의 설정 → AI 모델 → 실행 환경에 있습니다.");
  });
});

// ---- HTTP ----

async function boot(deps: Partial<DevtoolsDeps> | undefined) {
  const home = temp("iamceo-devtools-http-");
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code" }, env);
  const config: Config = { ...loadConfig(env), hosts: ["127.0.0.1"], hostsAuto: true, claudeBin: join(home, "no-claude"), codexBin: join(home, "no-codex"), geminiBin: join(home, "no-agy") };
  const bus = new Bus();
  const store = new Store(openDb(config.dbPath), bus);
  const orch = new Orchestrator({ config, store, runners: new Map(), notifier: () => {} });
  const context = {
    config, store, bus, orch, detectHosts: () => [],
    daemon: () => ({ ready: true, buildId: "build", version: VERSION }),
    doctorProbes: { service: async () => ({ state: "running" as const, pid: 7 }), disk: () => ({ freeBytes: 50e9, totalBytes: 100e9 }), login: () => "yes" as const, cliVersions: async () => null },
    ...(deps ? { devtools: deps } : {}),
  };
  let server: RunningServer = await startServer(context);
  while (server.port === 7878) { await server.stop(); server = await startServer(context); }
  cleanups.push(async () => { await server.stop(); await orch.shutdown(); store.db.close(); });
  const request = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: { Authorization: "Bearer code", "Content-Type": "application/json", ...init.headers } });
  const post = (path: string, body: unknown) => request(path, { method: "POST", body: JSON.stringify(body) });
  const doctorItem = async (id: string) => ((await (await request("/api/doctor")).json()) as DoctorReport).checks.find(item => item.id === id);
  return { home, config, store, request, post, devtoolsCheck: () => doctorItem("devtools"), hooksCheck: () => doctorItem("git_hooks"), toolsCheck: () => doctorItem("terminal_tools") };
}

describe("GET /api/doctor · POST /api/devtools/*", () => {
  test("시험 환경에서 주입하지 않으면 항목이 없고 단추 경로는 아무것도 바꾸지 않는다", async () => {
    const t = await boot(undefined);
    expect(await t.devtoolsCheck()).toBeUndefined();
    const project = t.store.createProject({ name: "x", cwd: t.home });
    expect((await t.post("/api/devtools/git-hooks", { projectId: project.id })).status).toBe(409);
    // 로그인 셸을 띄우지 않으므로 터미널 PATH 를 모른다: 더하지 않는다.
    expect((await t.post("/api/devtools/service-path", { dir: t.home })).status).toBe(400);
    expect(savedServicePath(t.home)).toEqual([]);
  });

  test("되돌리기: 확인 뒤 그 프로젝트의 두 값만 지우고, 점검표에서 빠진다. 없는 프로젝트·이미 되돌린 것·잘못된 요청", async () => {
    const root = temp();
    const repo = hardenedRepo(root, "repo", [["user.name", "t"]]);
    mkdirSync(join(repo, ".husky"));
    const { run } = fakeRun();
    const t = await boot({ serverPath: () => "/usr/bin", loginPath: async () => "/usr/bin", run, which: name => (name === "git" ? REAL_GIT : null), home: root });
    const project = t.store.createProject({ name: "결제 연동", cwd: repo });
    const before = (await t.hooksCheck())!;
    expect(before.state).toBe("warn");
    expect(before.actions).toEqual([{ kind: "git_hooks_restore", projectId: project.id, project: "결제 연동", reinstall: [".husky"] }]);
    const restored = await t.post("/api/devtools/git-hooks", { projectId: project.id });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({ ok: true, reinstall: [".husky"] });
    expect(git(["-C", repo, "config", "--local", "--list"]).toLowerCase()).not.toContain("hookspath");
    expect(git(["-C", repo, "config", "user.name"]).trim()).toBe("t");
    expect(await t.hooksCheck()).toBeUndefined();
    expect((await t.devtoolsCheck())!.state).toBe("ok");
    const again = await t.post("/api/devtools/git-hooks", { projectId: project.id });
    expect(again.status).toBe(409);
    expect((await again.json() as { code: string }).code).toBe("git_hooks_not_off");
    expect((await t.post("/api/devtools/git-hooks", { projectId: "nope" })).status).toBe(404);
    expect((await t.post("/api/devtools/git-hooks", { projectId: project.id, extra: 1 })).status).toBe(400);
    expect((await t.request("/api/devtools/git-hooks")).status).toBe(405);
    expect((await t.request("/api/devtools/git-hooks?x=1", { method: "POST", body: "{}" })).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${new URL((await t.request("/api/doctor")).url).port}/api/devtools/git-hooks`, { method: "POST", body: "{}" })).status).toBe(401);
  });

  test("서비스 PATH 더하기: 터미널 PATH 의 폴더만 config.json 끝에 적고(다음 재시작부터), 점검표는 '적용 전'으로 보인다", async () => {
    const root = temp();
    const server = join(root, "server"), cargo = join(root, ".cargo", "bin"), outside = join(root, "outside"), open = join(root, "open");
    for (const dir of [server, cargo, outside, open]) mkdirSync(dir, { recursive: true });
    chmodSync(open, 0o777);
    exe(join(cargo, "cargo")); exe(join(open, "evil"));
    const { run } = fakeRun();
    const t = await boot({ serverPath: () => server, loginPath: async () => `${server}:${cargo}:${open}`, run, which: () => null, home: root });
    const before = (await t.toolsCheck())!;
    // 터미널에만 있는 폴더는 개발자 Mac 에 흔하다. 늘 노랗게 두지 않고 안내와 단추만.
    expect(before.state).toBe("ok");
    expect(before.actions).toContainEqual({ kind: "service_path_add", dir: cargo, commands: ["cargo"], pending: false, label: "Rust" });
    const added = await t.post("/api/devtools/service-path", { dir: cargo });
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ ok: true, extraPath: [cargo], appliesAfterRestart: true });
    expect(savedServicePath(t.home)).toEqual([cargo]);
    expect((JSON.parse(readFileSync(join(t.home, "config.json"), "utf8")) as { accessCode: string }).accessCode).toBe("code");
    // 이 서버의 PATH 는 그대로라 폴더는 아직 '없는' 쪽이고, 단추 대신 적용 전으로 보인다.
    expect((await t.toolsCheck())!.actions).toContainEqual({ kind: "service_path_add", dir: cargo, commands: ["cargo"], pending: true, label: "Rust" });
    expect((await t.post("/api/devtools/service-path", { dir: cargo })).status).toBe(200);
    expect(savedServicePath(t.home)).toEqual([cargo]);
    // 검토 뒤: 더한 뒤 남이 쓸 수 있게 바뀐 폴더는 서버가 뜰 때도 빼고 넣지 않는다.
    chmodSync(cargo, 0o777);
    expect(savedServicePath(t.home)).toEqual([]);
    chmodSync(cargo, 0o755);
    expect(savedServicePath(t.home)).toEqual([cargo]);
    const refuse = async (dir: string, code: string) => {
      const response = await t.post("/api/devtools/service-path", { dir });
      expect(response.status).toBe(400);
      expect((await response.json() as { code: string }).code).toBe(code);
    };
    await refuse(outside, "service_path_not_in_terminal");
    await refuse(open, "service_path_unsafe");
    await refuse("relative/bin", "service_path_invalid");
    await refuse(`${cargo}:/tmp`, "service_path_invalid");
    await refuse(join(root, "gone"), "service_path_invalid");
    expect(savedServicePath(t.home)).toEqual([cargo]);
    expect(existsSync(join(open, "evil"))).toBe(true);
  });
});

test("로그인 셸의 환경은 표식 사이만 읽고, 셸과 터미널이 스스로 정하는 값은 뺀다(0.5.0)", async () => {
  let asked: string[] = [];
  const read = (body: string, timedOut = false) => readLoginShellEnv({ shell: "/bin/zsh", env: {}, run: async argv => {
    asked = argv;
    const [begin, end] = /printf '\\n([^']+)'.*printf '([^']+)\\n'/.exec(argv.at(-1)!)!.slice(1);
    return { exitCode: 0, timedOut, output: `인사말 A=1\n${begin}${body}${end}\n` } as never;
  } });
  expect(await read("PATH=/a:/b\0JAVA_HOME=/jdk\0여러=x\0LINES=3\0MULTI=한 줄\n두 줄=2\0PWD=/x\0TERM=xterm\0IAMCEO_TOKEN=t\0")).toEqual({ PATH: "/a:/b", JAVA_HOME: "/jdk", MULTI: "한 줄\n두 줄=2" });
  expect(asked.slice(0, 4)).toEqual(["/bin/zsh", "-l", "-i", "-c"]);
  expect(await read("JAVA_HOME=/jdk\0")).toBeNull();
  expect(await read("PATH=/a\0", true)).toBeNull();
  expect(await readLoginShellEnv({ shell: "/opt/fish", env: {} })).toBeNull();
});
