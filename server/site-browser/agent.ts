// 0.5.0: AI 팀의 웹 조종은 오픈소스 agent-browser(vercel-labs, Apache-2.0)가 한다. 여기서는 그 실행 파일을 받고, 직원마다 데몬 하나를 띄우고, 유닉스 소켓으로 바로 말한다.
//
// 지키는 것
// - 못박은 판 하나만 쓴다. 받은 파일의 sha256 이 코드에 적은 값과 같을 때만 제자리에 놓는다. 저절로 새 판으로 올리지 않는다(IAMCEO 업데이트로 올린다).
// - 데몬은 이 서버가 연 다리(bridge.ts)에만 붙는다. 스스로 브라우저를 켜게 하지 않는다: 붙는 일(launch)에 늘 다리의 주소를 준다. 비밀 값(헤더)은 환경 변수나 인자가 아니라 소켓으로 준다.
// - HOME 과 환경을 따로 준다. 대표의 ~/.agent-browser 설정과 서버의 환경 변수를 읽지 않는다. 판을 묻는 바깥 요청은 끈다(AGENT_BROWSER_NO_VERSION_CHECK).
// - 데몬이 스스로 여는 화면 중계 포트(StreamServer)는 뜨자마자 끈다.
// - 서버가 갑자기 죽어도 남지 않는다: 감싼 셸이 stdin 이 끊긴 것을 보고 데몬을 끝낸다.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserProblem, BrowserReady } from "../site-login/port.ts";
import { hostPlatform, type Platform } from "./install.ts";

export const AGENT_VERSION = "0.45.1";
const FILES: Record<Platform, { name: string; sha256: string }> = {
  "mac-arm64": { name: "agent-browser-darwin-arm64", sha256: "2d066f18d715ef7e89eb5bd4026cd2a266e9532c9e1dcd07fe018bdf87183fc7" },
  "mac-x64": { name: "agent-browser-darwin-x64", sha256: "8bedfd15ffc822f171ea835272d2afb0524489ecbf1204ea4d52d8c8dcf17e7b" },
};
const RELEASE = `https://github.com/vercel-labs/agent-browser/releases/download/v${AGENT_VERSION}/`;
/** GitHub 은 받는 파일을 이 호스트들로 돌린다. 다른 곳으로 돌리면 받지 않는다. */
const ASSETS = /^(?:release-assets|objects)\.githubusercontent\.com$/;
export const AGENT_LIMITS = { bytes: 80 * 1024 * 1024, fetchMs: 5 * 60_000, againMs: 60_000, startMs: 30_000, idleMs: 30 * 60_000, navigateMs: 25_000 } as const;

export interface AgentOptions {
  /** <home>/browser. */
  dir: string;
  /** IAMCEO_AGENT_BROWSER_PATH(시험과 막힌 회사망). 판이 같아야 한다: 해시를 똑같이 본다. */
  explicit?: string | null;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  platform?: () => Platform;
  /** 시험에서만. */
  sha256?: string;
}

/** 실행 파일을 받아 둔다. 처음 쓸 때 한 번이다. */
export class AgentInstall {
  private job: Promise<void> | null = null;
  private failed: { why: BrowserProblem; at: number } | null = null;
  private readonly stopper = new AbortController();
  private explicitOk: boolean | null = null;
  private readonly heard: ((problem: BrowserProblem | null) => void)[] = [];
  constructor(private readonly options: AgentOptions) {}
  /** 받는 일이 끝날 때마다. */
  onSettled(heard: (problem: BrowserProblem | null) => void): void { this.heard.push(heard); }
  private get want(): { name: string; sha256: string } { const file = FILES[(this.options.platform ?? hostPlatform)()]; return { ...file, sha256: this.options.sha256 ?? file.sha256 }; }
  private place(): string { return join(this.options.dir, "agent", `agent-browser-${AGENT_VERSION}`); }
  current(): string | null {
    const { explicit } = this.options;
    if (!explicit) return existsSync(this.place()) ? this.place() : null;
    this.explicitOk ??= existsSync(explicit) && createHash("sha256").update(readFileSync(explicit)).digest("hex") === this.want.sha256;
    return this.explicitOk ? explicit : null;
  }
  prepare(): BrowserReady {
    if (this.current()) return { ready: true };
    if (this.options.explicit) return { ready: false, problem: "browser_failed" };
    if (!this.job && this.failed && Date.now() - this.failed.at < AGENT_LIMITS.againMs) return { ready: false, problem: this.failed.why };
    this.job ??= this.download().then(() => { this.failed = null; }, (error: unknown) => {
      const code = (error as { code?: string })?.code;
      this.failed = { why: code === "ENOSPC" ? "no_space" : error instanceof Wrong ? "browser_failed" : "no_internet", at: Date.now() };
      if (!this.stopper.signal.aborted) console.warn(`[browser] agent-browser 를 받지 못했습니다(${error instanceof Wrong ? error.message : code ?? "연결"})`);
    }).finally(() => { this.job = null; if (!this.stopper.signal.aborted) for (const heard of this.heard) heard(this.failed?.why ?? null); });
    return { ready: false };
  }
  async settle(ms: number): Promise<BrowserReady> {
    for (const until = Date.now() + ms; ;) {
      const now = this.prepare(), left = until - Date.now();
      if (now.ready || now.problem || left <= 0) return now;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.job, new Promise<void>(done => { timer = setTimeout(done, left); })]);
      clearTimeout(timer);
    }
  }
  stop(): void { this.stopper.abort(); }
  private async download(): Promise<void> {
    const { name, sha256 } = this.want, get = this.options.fetch ?? fetch, signal = AbortSignal.any([this.stopper.signal, AbortSignal.timeout(AGENT_LIMITS.fetchMs)]);
    let res = await get(RELEASE + name, { redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400) {
      const to = new URL(res.headers.get("location") ?? "", RELEASE);
      if (to.protocol !== "https:" || !ASSETS.test(to.hostname)) throw new Error("다른 곳으로 돌림");
      res = await get(to.href, { redirect: "manual", signal });
    }
    if (res.status !== 200 || !res.body) throw new Error(`답 ${res.status}`);
    const hash = createHash("sha256"), pieces: Uint8Array[] = [];
    let size = 0;
    for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) { if ((size += piece.length) > AGENT_LIMITS.bytes) throw new Wrong("너무 큼"); hash.update(piece); pieces.push(piece); }
    if (hash.digest("hex") !== sha256) throw new Wrong("해시가 다름");
    const place = this.place(), temp = `${place}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    mkdirSync(join(this.options.dir, "agent"), { recursive: true, mode: 0o700 });
    try { writeFileSync(temp, Buffer.concat(pieces), { mode: 0o700 }); chmodSync(temp, 0o700); renameSync(temp, place); } finally { rmSync(temp, { force: true }); }
    console.log(`[browser] agent-browser ${AGENT_VERSION} 을 넣었습니다`);
  }
}
class Wrong extends Error {}

/** 데몬이 준 답. 실패의 글에는 화면의 글이 섞일 수 있어 기록하지 않는다. */
export interface AgentReply { success: boolean; data?: any; error?: string; code?: string; warning?: string }
export class AgentGone extends Error { constructor(readonly late = false) { super(late ? "agent-browser 가 답하지 않음" : "agent-browser 가 끝남"); } }

/** 인자는 글로 풀리지 않는다($0). 데몬이 스스로 끝나면 감시도 끝낸다. */
const WRAP = 'exec 3<&0; "$0" </dev/null >/dev/null 2>&1 3<&- & p=$!; { read -r x <&3; kill "$p"; sleep 4; kill -9 "$p"; } 2>/dev/null & w=$!; wait "$p"; kill "$w" 2>/dev/null';
let seq = 0;

/** 직원 하나의 데몬. 한 번에 명령 하나만 보낸다. */
export class AgentDaemon {
  private readonly child: ReturnType<typeof spawnDaemon>;
  private socket: Socket | null = null;
  private held: Buffer[] = [];
  private waiting: { resolve(reply: AgentReply): void; reject(error: Error): void } | null = null;
  private over = false;
  private n = 0;
  readonly pid: number;
  private constructor(bin: string, private readonly run: string, private readonly name: string, home: string) {
    this.child = spawnDaemon(bin, { AGENT_BROWSER_DAEMON: "1", AGENT_BROWSER_SESSION: name, AGENT_BROWSER_SOCKET_DIR: run, HOME: home, TMPDIR: tmpdir(), PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
      AGENT_BROWSER_NO_VERSION_CHECK: "1", AGENT_BROWSER_NO_AUTO_DIALOG: "1", AGENT_BROWSER_NO_WEBMCP: "1", AGENT_BROWSER_AUTOSAVE_INTERVAL_MS: "0", AGENT_BROWSER_IDLE_TIMEOUT_MS: String(AGENT_LIMITS.idleMs), AGENT_BROWSER_DEFAULT_TIMEOUT: String(AGENT_LIMITS.navigateMs) });
    this.pid = this.child.pid;
    void this.child.exited.then(() => this.end());
  }
  get closed(): boolean { return this.over; }

  static async start(bin: string, dir: string, attach: { url: string; headers: Record<string, string> }): Promise<AgentDaemon> {
    const home = join(dir, "agent", "home"), run = socketDir(dir);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const daemon = new AgentDaemon(bin, run, `s${process.pid.toString(36)}${(++seq).toString(36)}`, home);
    try {
      await daemon.connect();
      await daemon.call({ action: "stream_disable" }, 10_000);
      const ready = await daemon.call({ action: "launch", cdpUrl: attach.url, cdpHeaders: attach.headers }, AGENT_LIMITS.startMs);
      if (!ready.success) throw new AgentGone();
      return daemon;
    } catch (error) { await daemon.stop(); throw error; }
  }
  private async connect(): Promise<void> {
    const path = join(this.run, `${this.name}.sock`);
    for (const until = Date.now() + AGENT_LIMITS.startMs; ; await Bun.sleep(15)) {
      if (this.over || Date.now() > until) throw new AgentGone(!this.over);
      if (!existsSync(path)) continue;
      const socket = await new Promise<Socket | null>(done => { const s = connect(path); s.once("connect", () => { s.removeAllListeners(); done(s); }); s.once("error", () => done(null)); });
      if (!socket) continue;
      this.socket = socket;
      socket.on("data", (chunk: Buffer) => this.read(chunk)); socket.on("error", () => this.end()); socket.on("close", () => this.end());
      return;
    }
  }
  private read(chunk: Buffer): void {
    for (let end; (end = chunk.indexOf(10)) >= 0; chunk = chunk.subarray(end + 1)) {
      const line = Buffer.concat([...this.held, chunk.subarray(0, end)]).toString("utf8"), { waiting } = this;
      this.held = []; this.waiting = null;
      let reply: AgentReply;
      try { reply = JSON.parse(line) as AgentReply; } catch { reply = { success: false }; }
      waiting?.resolve(reply);
    }
    if (chunk.length) this.held.push(chunk);
  }
  /** 늦으면 데몬을 끝낸다: 답이 어긋난 채로 이어 쓰지 않는다. */
  call(command: Record<string, unknown>, timeoutMs = 45_000): Promise<AgentReply> {
    if (this.over || !this.socket) return Promise.reject(new AgentGone());
    if (this.waiting) return Promise.reject(new Error("앞 명령이 끝나지 않음"));
    return new Promise<AgentReply>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new AgentGone(true)); void this.stop(); }, timeoutMs);
      this.waiting = { resolve: reply => { clearTimeout(timer); resolve(reply); }, reject: error => { clearTimeout(timer); reject(error); } };
      this.socket!.write(`${JSON.stringify({ id: String(++this.n), ...command })}\n`);
    });
  }
  private end(): void {
    if (this.over) return;
    this.over = true;
    this.waiting?.reject(new AgentGone()); this.waiting = null;
    this.socket?.destroy(); this.child.closeInput();
  }
  async stop(): Promise<void> {
    this.end();
    if (!await Promise.race([this.child.exited.then(() => true), Bun.sleep(3_000).then(() => false)])) this.child.kill();
    // 데몬은 붙은 주소와 보던 탭을 적은 파일을 남긴다.
    tidyRun(this.run, `${this.name}.`);
  }
}
function spawnDaemon(bin: string, env: Record<string, string>) {
  const child = Bun.spawn(["/bin/sh", "-c", WRAP, bin], { env, cwd: "/", stdin: "pipe", stdout: "ignore", stderr: "ignore" });
  return { pid: child.pid, exited: child.exited, closeInput: () => { void Promise.resolve(child.stdin.end()).catch(() => undefined); }, kill: () => { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } } };
}
/** 유닉스 소켓의 경로는 104바이트까지다. 홈이 길면 임시 폴더에, 그 경로도 길면 /tmp 에 둔다. 홈마다 하나라 서버를 다시 켜도 늘지 않는다. */
function socketDir(dir: string): string {
  const name = `iamceo-ab-${createHash("sha256").update(dir).digest("hex").slice(0, 12)}`, run = [join(dir, "agent", "run"), join(tmpdir(), name)].find(path => Buffer.byteLength(path) < 80) ?? join("/tmp", name);
  mkdirSync(run, { recursive: true, mode: 0o700 });
  // 임시 폴더를 여럿이 쓰는 자리라면 남이 먼저 만들어 둔 것일 수 있다.
  const at = lstatSync(run);
  if (!at.isDirectory() || at.uid !== process.getuid?.() || at.mode & 0o077) throw new AgentGone();
  // 갑자기 끝난 서버가 남긴 것은 처음 쓸 때 치운다. 홈 하나에 서버는 하나다.
  if (!tidied.has(run)) { tidied.add(run); tidyRun(run, ""); }
  return run;
}
const tidied = new Set<string>();
function tidyRun(run: string, start: string): void {
  try { for (const name of readdirSync(run)) if (name.startsWith(start)) rmSync(join(run, name), { force: true, recursive: true }); } catch { /* 이미 없음 */ }
}
