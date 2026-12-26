// 0.2.13 점검표의 '개발 도구' 항목(run-verify-13)에 쓰는 사실 모으기와, 그 항목의 단추 두 가지
// (가져오기가 남긴 git 훅 끄기 되돌리기 run-verify-7, 서비스 PATH 에 폴더 더하기).
//
// 모으는 것: git 판, GitHub CLI(gh)의 판·로그인·토큰 범위, 서버 PATH 와 로그인 셸 PATH 의 차이, IAMCEO 가 훅을 꺼 둔 프로젝트.
// - 로그인 셸은 대표의 셸 설정(~/.zshrc 등)을 돌린다. 느리거나 글을 찍어도 견디게 시간 제한(5초)을 걸고, 표식으로 감싼 PATH 만 읽는다.
//   한 번 읽은 것은 잠깐(DEVTOOLS_CACHE_MS) 기억하고, 점검표를 다시 읽으면(설정의 '다시 확인') 그 뒤라 다시 읽는다.
// - gh 로그인은 `gh auth status` 로 읽는다. 출력은 그 자리에서 로그인 여부와 범위 이름만 뽑고 버린다(토큰 글자는 저장·기록하지 않는다).
// - 시험은 deps(로그인 셸 읽기·명령 실행·실행 파일 찾기·서버 PATH)를 바꿔 진짜 셸·gh·git 을 부르지 않는다.
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { CLONE_HARDENING, hardeningLeft, hardeningUnsetArgs, hookInstallers, readRepoConfig } from "./git-hardening.ts";
import { githubEnvironment } from "./github.ts";
import { servicePathDirSafety } from "./config.ts";

export type DevtoolsLogin = "yes" | "no" | "unknown";

export interface DevtoolsFacts {
  git: { installed: boolean; version: string | null };
  gh: { installed: boolean; version: string | null; login: DevtoolsLogin; scopes: string[] | null };
  /** 로그인 셸의 PATH 를 읽지 못했으면 null. */
  path: {
    /** 로그인 셸 PATH 에는 있고 서버 PATH 에는 없는 폴더 가운데, 서버가 찾지 못하는 명령이 든 것. pending 은 extraPath 에 더해 두었지만 아직 이 서버에 적용되지 않은 것. */
    missing: { dir: string; commands: string[]; pending: boolean }[];
    /** 두 PATH 에서 다른 실행 파일로 잡히는 개발 명령(node·python3 등). */
    differs: { name: string; terminal: string; server: string }[];
  } | null;
  /** 로컬 .git/config 에 IAMCEO 가져오기의 보호값 둘이 다 남은 프로젝트. */
  hooksOff: { projectId: string; name: string; reinstall: string[] }[];
  /** 경로를 ~ 로 줄여 보일 사용자 홈. */
  home: string;
}

export interface RunResult { code: number; output: string; timedOut: boolean }
export type RunCommand = (argv: string[], options: { timeoutMs: number; env: Record<string, string> }) => Promise<RunResult>;

const OUTPUT_LIMIT = 256 * 1024;

/**
 * 명령 하나를 새 프로세스 묶음으로 띄워 표준 출력·오류를 합쳐 읽는다. 시간이 다 되면 묶음째 끝낸다.
 * 명령이 끝났는데 그 명령이 띄운 다른 프로세스가 출력 관을 쥐고 있으면(셸 설정이 띄운 뒤 작업) 잠깐만 더 읽고 그 묶음에 SIGTERM 을 보낸다.
 */
export const runCommand: RunCommand = async (argv, { timeoutMs, env }) => {
  let child: ReturnType<typeof Bun.spawn>;
  try { child = Bun.spawn(argv, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true }); }
  catch { return { code: -1, output: "", timedOut: false }; }
  const signal = (name: NodeJS.Signals) => { try { process.kill(-child.pid, name); } catch { try { child.kill(name); } catch { /* 이미 끝났다 */ } } };
  const chunks: Buffer[] = [];
  let size = 0, timedOut = false;
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader(); readers.push(reader);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (size < OUTPUT_LIMIT) { chunks.push(Buffer.from(value)); size += value.length; }
      }
    } catch { /* 읽기를 그만두었다 */ }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">(resolve => { timer = setTimeout(() => { timedOut = true; signal("SIGKILL"); resolve("timeout"); }, timeoutMs); });
  const reading = Promise.all([pump(child.stdout as ReadableStream<Uint8Array>), pump(child.stderr as ReadableStream<Uint8Array>)]).then(() => "read" as const);
  const ended = child.exited.then(() => Promise.race([reading, Bun.sleep(300).then(() => "held" as const)]));
  const outcome = await Promise.race([ended, deadline]);
  clearTimeout(timer);
  if (outcome === "held") signal("SIGTERM");
  for (const reader of readers) reader.cancel().catch(() => {});
  const code = timedOut ? -1 : await child.exited;
  return { code, output: Buffer.concat(chunks).toString("utf8"), timedOut };
};

// ---- 로그인 셸 PATH ----

/** 로그인 셸로 띄울 수 있는 셸. csh 계열은 -l 과 -c 를 함께 받지 않아 뺀다. */
const LOGIN_SHELLS = new Set(["zsh", "bash", "sh", "ksh", "dash", "fish"]);
const BEGIN = "__IAMCEO_PATH_BEGIN__", END = "__IAMCEO_PATH_END__";
export const LOGIN_SHELL_TIMEOUT_MS = 5_000;

/** 로그인·대화형 셸로 PATH 를 표식 사이에 찍는 명령. 셸 문법에 기대지 않게 PATH 는 printenv 가 찍는다. */
export function loginShellCommand(shell: string): string[] | null {
  if (!shell.startsWith("/") || !LOGIN_SHELLS.has(basename(shell))) return null;
  return [shell, "-l", "-i", "-c", `printf '\\n${BEGIN}'; /usr/bin/printenv PATH; printf '${END}\\n'`];
}

/** 셸 설정이 찍은 글은 버리고 마지막 표식 사이의 PATH 만. 이상하면 null. */
export function parseLoginShellPath(output: string): string | null {
  const start = output.lastIndexOf(BEGIN);
  if (start < 0) return null;
  const end = output.indexOf(END, start);
  if (end < 0) return null;
  const path = output.slice(start + BEGIN.length, end).replace(/\r?\n$/, "");
  return path && !/[\r\n\0]/.test(path) && path.length <= 64 * 1024 ? path : null;
}

/**
 * 터미널(Terminal.app)이 로그인 셸을 여는 것과 비슷한 환경: launchd 의 짧은 PATH 에서 시작해 셸 설정이 PATH 를 만들게 한다.
 * 홈·사용자 이름은 둔다(USER 없이 띄운 도구가 키체인에 'unknown' 항목을 만든 일이 있다).
 */
export function loginShellEnv(base: NodeJS.ProcessEnv, shell: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "__CF_USER_TEXT_ENCODING"]) if (base[key]) env[key] = base[key]!;
  try { env.USER ||= userInfo().username; } catch { /* 모르면 그대로 */ }
  if (env.USER) env.LOGNAME ||= env.USER;
  env.HOME ||= homedir();
  return { ...env, SHELL: shell, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", IAMCEO_SHELL_PROBE: "1" };
}

/** 대표의 로그인 셸(계정에 적힌 것, 없으면 SHELL)을 한 번 띄워 PATH 를 읽는다. 시간 안에 답하지 않거나 읽지 못하면 null. */
export async function readLoginShellPath(options: { shell?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; run?: RunCommand } = {}): Promise<string | null> {
  const base = options.env ?? process.env;
  let shell = options.shell;
  if (!shell) { try { shell = userInfo().shell ?? undefined; } catch { shell = undefined; } }
  shell ||= base.SHELL || "/bin/zsh";
  const argv = loginShellCommand(shell);
  if (!argv) return null;
  const result = await (options.run ?? runCommand)(argv, { timeoutMs: options.timeoutMs ?? LOGIN_SHELL_TIMEOUT_MS, env: loginShellEnv(base, shell) });
  return result.timedOut ? null : parseLoginShellPath(result.output);
}

/** 셸이 스스로 정하는 값과 터미널의 값. 다른 셸에 물려주지 않는다. */
const SHELL_OWN = /^(?:PWD|OLDPWD|SHLVL|_|TERM|TERM_.*|COLUMNS|LINES|IAMCEO_.*)$/;
/** `env -0` 의 글을 칸으로. */
export function parseLoginShellEnv(output: string): Record<string, string> | null {
  const start = output.lastIndexOf(BEGIN), end = output.indexOf(END, start);
  if (start < 0 || end < 0) return null;
  const env: Record<string, string> = {};
  for (const item of output.slice(start + BEGIN.length, end).split("\0")) {
    const parts = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(item);
    if (parts && !SHELL_OWN.test(parts[1]!)) env[parts[1]!] = parts[2]!;
  }
  return env.PATH ? env : null;
}
/** 0.5.0: 로그인 셸이 만드는 환경 변수 전체(JAVA_HOME 등). 맡긴 빌드가 대표의 터미널과 같은 도구를 쓰게 한다. 읽지 못하면 null. */
export async function readLoginShellEnv(options: { shell?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; run?: RunCommand } = {}): Promise<Record<string, string> | null> {
  const base = options.env ?? process.env;
  let shell = options.shell;
  if (!shell) { try { shell = userInfo().shell ?? undefined; } catch { shell = undefined; } }
  shell ||= base.SHELL || "/bin/zsh";
  if (!shell.startsWith("/") || !LOGIN_SHELLS.has(basename(shell))) return null;
  const result = await (options.run ?? runCommand)([shell, "-l", "-i", "-c", `printf '\\n${BEGIN}'; /usr/bin/env -0; printf '${END}\\n'`], { timeoutMs: options.timeoutMs ?? LOGIN_SHELL_TIMEOUT_MS, env: loginShellEnv(base, shell) });
  return result.timedOut ? null : parseLoginShellEnv(result.output);
}

// ---- PATH 비교 ----

/** 두 PATH 에서 갈려 잡히는지 보는 개발 명령. */
export const WATCHED_TOOLS = ["node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "python3", "pip3", "uv", "ruby", "bundle", "go", "cargo", "rustc", "java"] as const;
/** macOS 가 /etc/paths.d 로 넣는 시스템 폴더. 서버(launchd)에 없어도 알리지 않는다. */
const SYSTEM_DIR = /^(\/System\/|\/Library\/Apple\/|\/(private\/)?var\/run\/com\.apple\.)/;
const ENTRY_LIMIT = 4_000, MISSING_LIMIT = 12;

function pathDirs(path: string): string[] {
  const dirs: string[] = [];
  for (const raw of path.split(":")) {
    // 검토 뒤: `$GOPATH//bin`·`/a/./b` 같은 항목도 정규화한다. 서비스 PATH 더하기는 정규화된 절대 경로만 받아, 그대로 두면 단추가 늘 400 이었다.
    const dir = raw.startsWith("/") ? resolve(raw) : raw;
    if (dir.startsWith("/") && !dirs.includes(dir)) dirs.push(dir);
  }
  return dirs;
}
function real(path: string): string { try { return realpathSync(path); } catch { return path; } }
function names(dir: string): string[] {
  try { return readdirSync(dir).slice(0, ENTRY_LIMIT); } catch { return []; }
}
function executable(path: string): boolean {
  try { const stat = statSync(path); return stat.isFile() && (stat.mode & 0o111) !== 0; } catch { return false; }
}

/**
 * 로그인 셸 PATH 에만 있는 폴더 가운데, 서버 PATH 로는 찾지 못하는 실행 파일이 든 것(폴더 순서 그대로, 많아야 12개)과
 * 두 PATH 에서 다른 실행 파일로 잡히는 개발 명령. 시스템 폴더·없는 폴더·서버가 이미 다 찾는 폴더는 알리지 않는다(시끄럽지 않게).
 */
export function pathDifferences(serverPath: string, loginPath: string): { missing: { dir: string; commands: string[] }[]; differs: { name: string; terminal: string; server: string }[] } {
  const serverDirs = pathDirs(serverPath);
  const known = new Set(serverDirs.flatMap(dir => [dir, real(dir)]));
  const serverNames = new Set(serverDirs.flatMap(names));
  const missing: { dir: string; commands: string[] }[] = [];
  for (const dir of pathDirs(loginPath)) {
    if (missing.length >= MISSING_LIMIT) break;
    if (known.has(dir) || known.has(real(dir)) || SYSTEM_DIR.test(dir)) continue;
    const commands = names(dir).filter(name => !serverNames.has(name) && executable(join(dir, name))).sort();
    if (commands.length) missing.push({ dir, commands });
    // 같은 이름은 앞 폴더가 이긴다. 뒤 폴더에서 다시 '새 명령'으로 세지 않는다.
    for (const name of commands) serverNames.add(name);
  }
  const differs: { name: string; terminal: string; server: string }[] = [];
  for (const name of WATCHED_TOOLS) {
    const terminal = Bun.which(name, { PATH: loginPath }), server = Bun.which(name, { PATH: serverPath });
    if (terminal && server && real(terminal) !== real(server)) differs.push({ name, terminal, server });
  }
  return { missing, differs };
}

// ---- git·gh ----

/** `gh auth status` 의 출력에서 github.com 로그인 여부와 토큰 범위 이름만. 출력은 돌려주지도 남기지도 않는다. */
export function parseGhAuthStatus(output: string): { login: DevtoolsLogin; scopes: string[] | null } {
  const text = output.replace(/\x1b\[[0-9;]*m/g, "");
  if (/Logged in to github\.com/i.test(text)) {
    const line = /Token scopes:[ \t]*(.*)$/im.exec(text)?.[1];
    const scopes = line === undefined ? null : [...line.matchAll(/[A-Za-z][A-Za-z0-9:_-]*/g)].map(match => match[0]).filter(scope => scope.toLowerCase() !== "none");
    return { login: "yes", scopes };
  }
  if (/timeout|timed out|could not connect|error connecting|network is unreachable/i.test(text)) return { login: "unknown", scopes: null };
  if (/not logged in|Failed to log in|authentication failed|no longer valid|is invalid/i.test(text)) return { login: "no", scopes: null };
  return { login: "unknown", scopes: null };
}

/** gh·git 을 띄울 환경: 서버 환경에서 git 제어 변수를 빼고(github.ts 와 같다) 묻기·색·업데이트 알림을 끈다. */
function toolEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env = githubEnvironment(base);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined) out[key] = value;
  return { ...out, NO_COLOR: "1", CLICOLOR: "0", GH_NO_UPDATE_NOTIFIER: "1", GH_SPINNER_DISABLED: "1" };
}

/** launchd 의 짧은 PATH 에서도 Homebrew 의 gh 를 찾는다(github.ts 와 같은 자리). */
const GH_FALLBACK = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
export function defaultWhich(name: string, path: string): string | null {
  return Bun.which(name, { PATH: path }) ?? (name === "gh" ? GH_FALLBACK.find(candidate => existsSync(candidate)) ?? null : null);
}

// ---- 훅을 꺼 둔 프로젝트 ----

/** 로컬 .git/config 에 보호값 둘(core.hooksPath=/dev/null, protocol.file.allow=never)이 다 남은 프로젝트. 같은 폴더는 한 번만. */
export function hooksOffProjects(projects: readonly { id: string; name: string; cwd: string }[], limit = 200): DevtoolsFacts["hooksOff"] {
  const seen = new Set<string>(), found: DevtoolsFacts["hooksOff"] = [];
  for (const project of projects.slice(0, limit)) {
    if (!project.cwd || seen.has(project.cwd)) continue;
    seen.add(project.cwd);
    const repo = readRepoConfig(project.cwd);
    if (repo && hardeningLeft(repo.text).length === CLONE_HARDENING.length) found.push({ projectId: project.id, name: project.name, reinstall: hookInstallers(project.cwd) });
  }
  return found;
}

export type GitHooksRestore = { state: "restored"; reinstall: string[] } | { state: "not_off" } | { state: "no_git" } | { state: "failed" };

/**
 * 프로젝트 폴더의 .git/config 에서 IAMCEO 가져오기가 남긴 두 값만 지운다(값까지 같은 줄만, 다른 설정은 그대로).
 * 둘이 다 남아 있을 때만 손댄다(점검표가 알리는 조건과 같다). 훅 설치 명령은 돌리지 않고, 설치 도구의 표식만 돌려준다.
 */
export async function restoreGitHooks(folder: string, git: string | null, run: RunCommand = runCommand, env: NodeJS.ProcessEnv = process.env): Promise<GitHooksRestore> {
  const repo = readRepoConfig(folder);
  if (!repo || hardeningLeft(repo.text).length !== CLONE_HARDENING.length) return { state: "not_off" };
  if (!git) return { state: "no_git" };
  for (const item of CLONE_HARDENING) {
    const result = await run([git, ...hardeningUnsetArgs(repo.path, item)], { timeoutMs: 10_000, env: toolEnv(env) });
    // 5 = 지울 줄이 없다(그사이 누가 지웠다). 그 밖의 실패는 그대로 알린다.
    if (result.code !== 0 && result.code !== 5) return { state: "failed" };
  }
  const after = readRepoConfig(folder);
  if (!after || hardeningLeft(after.text).length) return { state: "failed" };
  return { state: "restored", reinstall: hookInstallers(folder) };
}

// ---- 서비스 PATH 에 더할 폴더 ----

export type ServicePathCheck = "ok" | "missing" | "unsafe";

/** 폴더가 있고, 남이 쓸 수 없고(모두 쓰기 권한 없음), 이 사용자나 root 의 것인가. PATH 에 남의 폴더를 넣지 않는다. */
export function servicePathDirState(dir: string): ServicePathCheck {
  // 검토 뒤: 위 폴더의 소유자·그룹 쓰기까지 본다(config.ts servicePathDirSafety — 서버가 뜰 때도 같은 검사).
  return servicePathDirSafety(dir);
}

// ---- 모으기 ----

export interface DevtoolsDeps {
  /** 서버(그리고 서버가 띄우는 CLI)의 PATH. */
  serverPath: () => string;
  /** 로그인 셸의 PATH. 못 읽으면 null. */
  loginPath: () => Promise<string | null>;
  run: RunCommand;
  which: (name: string, path: string) => string | null;
  env: NodeJS.ProcessEnv;
  home: string;
  now: () => number;
}

export function defaultDevtoolsDeps(): DevtoolsDeps {
  return {
    serverPath: () => process.env.PATH ?? "",
    loginPath: () => readLoginShellPath(),
    run: runCommand,
    which: defaultWhich,
    env: process.env,
    home: process.env.HOME || homedir(),
    now: () => Date.now(),
  };
}

/** 느린 사실(gh 로그인·판)을 이만큼 기억한다. 화면을 다시 열거나 '다시 확인'을 누르면 이보다 늦어 다시 읽는다. */
export const DEVTOOLS_CACHE_MS = 10_000;
/**
 * 로그인 셸 PATH 는 이만큼 기억한다(검토 뒤). 읽을 때마다 대표의 .zshrc 가 대화형으로 돌아, 그 안의 ssh-add·keychain·op signin 같은 줄이
 * Mac 화면에 암호·Touch ID 창을 띄울 수 있다. 점검표를 열 때마다(iPhone 에서 원격으로 열 때도) 다시 돌리지 않는다.
 */
export const LOGIN_SHELL_CACHE_MS = 10 * 60_000;

interface SlowFacts { git: DevtoolsFacts["git"]; gh: DevtoolsFacts["gh"]; loginPath: string | null }

export class DevtoolsProbe {
  private slow?: { at: number; value: Promise<Omit<SlowFacts, "loginPath">> };
  private login?: { at: number; value: Promise<string | null> };
  private readonly deps: DevtoolsDeps;
  constructor(deps: Partial<DevtoolsDeps> = {}) { this.deps = { ...defaultDevtoolsDeps(), ...deps }; }

  /** git 실행 파일(서버 PATH). 훅 되돌리기가 쓴다. */
  git(): string | null { return this.deps.which("git", this.deps.serverPath()); }
  get env(): NodeJS.ProcessEnv { return this.deps.env; }
  get run(): RunCommand { return this.deps.run; }

  private async gitFacts(env: Record<string, string>): Promise<DevtoolsFacts["git"]> {
    const git = this.git();
    if (!git) return { installed: false, version: null };
    if (real(git) === "/usr/bin/git") {
      // 명령줄 도구가 없는 Mac 의 /usr/bin/git 은 부르면 설치 창을 띄우는 껍데기다. 설치된 자리를 먼저 본다.
      const selected = await this.deps.run(["/usr/bin/xcode-select", "-p"], { timeoutMs: 3_000, env });
      const dir = selected.output.trim();
      if (selected.code !== 0 || !dir.startsWith("/") || !existsSync(join(dir, "usr", "bin", "git"))) return { installed: false, version: null };
    }
    const out = await this.deps.run([git, "--version"], { timeoutMs: 5_000, env });
    if (out.code !== 0) return { installed: false, version: null };
    return { installed: true, version: /git version (\S+)/.exec(out.output)?.[1] ?? null };
  }

  private async ghFacts(env: Record<string, string>): Promise<DevtoolsFacts["gh"]> {
    const gh = this.deps.which("gh", this.deps.serverPath());
    if (!gh) return { installed: false, version: null, login: "unknown", scopes: null };
    const [version, auth] = await Promise.all([
      this.deps.run([gh, "--version"], { timeoutMs: 5_000, env }),
      this.deps.run([gh, "auth", "status", "--hostname", "github.com"], { timeoutMs: 8_000, env }),
    ]);
    const parsed = auth.timedOut ? { login: "unknown" as const, scopes: null } : parseGhAuthStatus(auth.output);
    return { installed: true, version: version.code === 0 ? /gh version (\S+)/.exec(version.output)?.[1] ?? null : null, ...parsed };
  }

  private loginPath(maxAgeMs: number): Promise<string | null> {
    const now = this.deps.now();
    if (!this.login || now - this.login.at >= maxAgeMs) this.login = { at: now, value: this.deps.loginPath().catch(() => null) };
    return this.login.value;
  }

  private slowFacts(maxAgeMs: number, loginMaxAgeMs = LOGIN_SHELL_CACHE_MS): Promise<SlowFacts> {
    const now = this.deps.now();
    if (!this.slow || now - this.slow.at >= maxAgeMs) {
      const env = toolEnv(this.deps.env);
      const value = Promise.all([
        this.gitFacts(env).catch(() => ({ installed: false, version: null })),
        this.ghFacts(env).catch(() => ({ installed: false, version: null, login: "unknown" as const, scopes: null })),
      ]).then(([git, gh]) => ({ git, gh }));
      this.slow = { at: now, value };
    }
    return Promise.all([this.slow.value, this.loginPath(loginMaxAgeMs)]).then(([slow, loginPath]) => ({ ...slow, loginPath }));
  }

  /** 점검표의 사실. extraPath 는 지금 config.json 에 적힌 것(이 서버가 뜬 뒤 더한 것은 아직 적용 전이다). */
  async facts(input: { projects: readonly { id: string; name: string; cwd: string }[]; extraPath: readonly string[] }): Promise<DevtoolsFacts> {
    const slow = await this.slowFacts(DEVTOOLS_CACHE_MS);
    let path: DevtoolsFacts["path"] = null;
    if (slow.loginPath !== null) {
      const diff = pathDifferences(this.deps.serverPath(), slow.loginPath);
      path = { missing: diff.missing.map(item => ({ ...item, pending: input.extraPath.includes(item.dir) })), differs: diff.differs };
    }
    return { git: slow.git, gh: slow.gh, path, hooksOff: hooksOffProjects(input.projects), home: this.deps.home };
  }

  /** 이 폴더가 로그인 셸 PATH 에 있는가(점검표와 같은 기억). 읽지 못하면 null. */
  async inLoginPath(dir: string): Promise<boolean | null> {
    const login = await this.loginPath(LOGIN_SHELL_CACHE_MS);
    return login === null ? null : pathDirs(login).includes(dir);
  }
}
