// 전용 브라우저를 오래 켜 두었을 때와 갑자기 꺼졌을 때를 본다. 자동 시험(check.sh)에는 들어 있지 않다.
//   IAMCEO_BROWSER_PATH=… IAMCEO_AGENT_BROWSER_PATH=… bun scripts/browser-soak.ts --part=soak|memory|each|back|crash|idle|login|rest [--minutes=30] [--times=5] [--only=<글>] [--way=<길>] [--pause] [--busy]
//   soak 는 직원 셋이 화면을 이어서 열고 읽고 누르는 동안의 메모리·프로세스·열린 파일·폴더 크기·부름의 시간, memory 는 무엇이 메모리를 쥐는지와 줄이는 길 견주기, each 는 화면마다의 무게, back 은 앞 화면으로 돌아갔을 때(--pause 는 가운데 17초 쉼, --busy 는 그동안 턴이 이어지는 것으로 둠),
//   crash 는 일하는 도중에 브라우저·데몬·서버를 강제로 끝낸 뒤 되살아나는지, idle 은 쉬는 사이에 죽었을 때, login 은 로그인하고 얼마 뒤에 끝나야 로그인이 남는지, rest 는 운영 시간 그대로 쉬었다가 다시 켜지는지.
// 진짜 서버를 임시 홈·빈 포트로 통째로 띄우고(scripts/browser-server-idle.ts 와 같은 격리) 바깥에서 잰다. 사이트는 127.0.0.1 의 가짜다. 끝내는 것은 그 서버가 띄운 pid 뿐이다.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BrowserToolArgs } from "../shared/types.ts";
import type { SpawnBrowser } from "../server/site-browser/browser.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { systemProcesses } from "../server/process-tree.ts";
import { ACCOUNT, browserSite, FEED, NEWS, PAGES } from "./browser-site.ts";

/** 견주려고 켜는 모양을 바꾼 것. 제품은 바꾸지 않는다. */
interface Way { flags?: string[]; off?: string[]; /** 제품이 끈 것을 다시 켠다. */ on?: string[]; /** 화면을 이만큼 열 때마다 메모리 압박을 알린다. */ slim?: number; level?: "moderate" | "critical"; /** 쉬어서 얼릴 때(제품은 critical) 보내는 알림. */ rest?: "none" | "moderate" }
interface Answer { text: string; isError?: boolean; ms: number }
const middle = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0, high = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length * 0.95)] ?? 0;
const run = (...cmd: string[]) => Bun.spawnSync(cmd, { stderr: "ignore" }).stdout.toString();
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const runDir = (home: string) => `iamceo-ab-${new Bun.CryptoHasher("sha256").update(join(home, "browser")).digest("hex").slice(0, 12)}`;

// ---- 서버(자식 프로세스) ----
async function serve(root: string, way: Way): Promise<void> {
  if (process.env.IAMCEO_TEST !== "1" || process.env.HOME !== join(root, "home") || process.env.IAMCEO_HOME !== join(root, "iamceo")) throw new Error("격리한 환경에서만 돈다");
  const { loadConfig, updateConfigFile } = await import("../server/config.ts");
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], keepAwake: false });
  const config = loadConfig(), { startOpsRuntime } = await import("../bin/iamceo.ts"), { Orchestrator, ownBrowserParts } = await import("../server/orchestrator.ts"), { handleAgentTool } = await import("../server/agent-tools.ts");
  type Orch = InstanceType<typeof Orchestrator>;
  const spawn: SpawnBrowser = (command, options) => {
    const child = Bun.spawn([...command.filter(a => !way.on?.includes(a)).map(a => a.startsWith("--disable-features=") ? [...a.split(",").filter(name => !way.on?.includes(name)), ...way.off ?? []].join(",") : a), ...way.flags ?? []], { ...options, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    return { pid: child.pid, exited: child.exited.then(() => ({ code: child.exitCode, signal: child.signalCode === null ? null : String(child.signalCode) })), io: { readable: child.stdout as unknown as AsyncIterable<Uint8Array>, write: async bytes => { child.stdin.write(bytes); await child.stdin.flush(); } }, closeInput: () => { void Promise.resolve(child.stdin.end()).catch(() => undefined); }, kill: () => { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } } };
  };
  let orch!: Orch, store!: Orch["store"];
  const runtime = await startOpsRuntime(config, {
    createOrchestrator: (settings, at) => { store = at; return orch = new Orchestrator({ config: settings, store: at, runners: new Map(), secretaryAlways: true,
      siteLogin: { ...ownBrowserParts(settings, at, { allowLocal: true, allow: async () => true, peer: () => true, install: { created: () => {} }, ...(way.flags || way.off || way.on ? { spawn } : {}) }), allowLocal: true } }); },
    client: { send: async () => ({ state: "unavailable" as const, reason: "idle" }), status: () => [], close() {} }, maintenanceDelayMs: 2_000_000_000, secretaryAlways: true,
  });
  const cwd = join(root, "work"), old = store.listProjects().find(p => p.name === "오래"), project = old ?? store.createProject({ name: "오래", cwd });
  if (!old) orch.adoption.created(project.id);
  const member = (handle: string) => store.listMembers(project.id).find(m => m.handle === handle) ?? store.createMember({ projectId: project.id, kind: handle === "pm" ? "conductor" : "worker", handle, name: handle, cwd, backend: "core" });
  const own = orch.siteBrowser!, cdp = () => (Reflect.get(own, "live") as { cdp: { send(method: string, params?: object, session?: string, options?: object): Promise<any> } } | null)?.cdp;
  if (way.rest) { const { Tab } = await import("../server/site-browser/tab.ts"); Tab.prototype.slim = async function () { if (way.rest === "moderate") await (Reflect.get(this, "host") as { send(...a: unknown[]): Promise<unknown> }).send("Memory.simulatePressureNotification", { level: "moderate" }, this.sessionId, { soft: true }); }; }
  // 여기에는 AI 의 턴이 없다. busy 로 적은 직원은 턴이 이어지는 것으로 본다.
  const busy = new Set<string>(), port = Reflect.get(orch.browserTeam!, "port") as { busy(id: string): boolean }; port.busy = id => busy.has(id);
  const said = (line: string) => process.stdout.write(`${line}\n`);
  let opened = 0;
  const work: Record<string, (a: any) => Promise<unknown>> = {
    tool: async ({ who, args }: { who: string; args: BrowserToolArgs }) => {
      const at = performance.now(), got = await handleAgentTool(orch, member(who), "browser", args as Record<string, unknown>);
      if (way.slim && args.action === "open" && ++opened % way.slim === 0) { const tab = own.teamTab(member(who).id), t = performance.now(); if (tab) await cdp()?.send("Memory.simulatePressureNotification", { level: way.level ?? "critical" }, tab.sessionId, { soft: true }).catch(() => undefined); said(`돌려받기 ${Math.round(performance.now() - t)}ms`); }
      return { text: got.text, isError: got.isError, ms: Math.round(performance.now() - at) };
    },
    login: async ({ base }: { base: string }) => {
      const logins = orch.siteLogins, text = await logins.ask(member("pm"), { login_url: `${base}/login`, return_url: `${base}/data`, reason: "자료 받기" }), card = store.listOpenDecisions(project.id).find(d => d.siteLogin);
      if (!card) return { phase: text };
      const settle = async () => { for (;;) { const s = await logins.state(card.id); if (s.phase !== "sending" && s.phase !== "checking" && (s as { preparing?: unknown }).preparing === undefined) return s; await Bun.sleep(50); } };
      let s = await settle();
      for (const until = Date.now() + 15_000; !(s as { attempt?: string }).attempt && Date.now() < until;) { await Bun.sleep(100); s = await settle(); }
      await logins.submit(card.id, { attempt: s.attempt, origin: s.origin, kind: "password", id: ACCOUNT.id, confirmNew: true }, new TextEncoder().encode(ACCOUNT.password));
      s = await settle(); return { phase: s.phase };
    },
    limits: async ({ team, own: mine }: { team?: object; own?: object }) => { Object.assign(Reflect.get(orch.browserTeam!, "limits") as object, team); Object.assign(Reflect.get(own, "limits") as object, mine); },
    busy: async ({ who, on }: { who: string; on: boolean }) => { if (on) busy.add(member(who).id); else busy.delete(member(who).id); },
    /** 이 직원의 탭을 잠깐 바쁘게 한다: 어느 프로세스가 맡고 있는지 바깥에서 CPU 로 본다. */
    spin: async ({ who, ms }: { who: string; ms: number }) => { const tab = own.teamTab(member(who).id); if (tab) await cdp()?.send("Runtime.evaluate", { expression: `{const t=performance.now();while(performance.now()-t<${ms});}` }, tab.sessionId); },
    inside: async ({ who }: { who: string }) => { const tab = own.teamTab(member(who).id), history = tab && await cdp()?.send("Page.getNavigationHistory", {}, tab.sessionId); return { tabs: own.teamTabs().length, history: history?.entries.length ?? 0 }; },
    size: async () => { Bun.gc(true); const { rss, heapUsed, external } = process.memoryUsage(), seats = Reflect.get(orch.browserTeam!, "seats") as Map<string, { trees: Map<string, unknown> }>, live = Reflect.get(own, "live") as { sessions: Map<string, unknown>; linked: Map<string, unknown>; tabs: Map<string, unknown> } | null; return { rss, heapUsed, external, seats: seats.size, trees: [...seats.values()].reduce((n, s) => n + s.trees.size, 0), sessions: live?.sessions.size ?? 0, linked: live?.linked.size ?? 0, tabs: live?.tabs.size ?? 0 }; },
  };
  said(`READY ${process.pid}`);
  let held = "";
  for await (const chunk of Bun.stdin.stream() as unknown as AsyncIterable<Uint8Array>) {
    held += new TextDecoder().decode(chunk);
    for (let end; (end = held.indexOf("\n")) >= 0; held = held.slice(end + 1)) {
      const { id, name, args } = JSON.parse(held.slice(0, end)) as { id: number; name: string; args: unknown };
      if (name === "stop") { await runtime.stop(); said(`ANSWER ${JSON.stringify({ id, got: null })}`); process.exit(0); }
      void work[name]!(args).then(got => said(`ANSWER ${JSON.stringify({ id, got })}`), (error: Error) => said(`ANSWER ${JSON.stringify({ id, error: String(error.message ?? error) })}`));
    }
  }
  // 부르던 쪽이 먼저 끝나 stdin 이 끊겼다. 남지 않게 바르게 끄고 끝낸다.
  await runtime.stop();
  process.exit(0);
}

// ---- 바깥에서 부르고 재기 ----
const arg = (name: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.split("=").slice(1).join("="), browserPath = process.env.IAMCEO_BROWSER_PATH ?? "", agentPath = process.env.IAMCEO_AGENT_BROWSER_PATH ?? "";
const app = browserPath.replace(/\/Contents\/MacOS\/[^/]*$/, ""), say = (text: string) => console.log(text), clock = () => new Date().toTimeString().slice(0, 8), load = () => run("/usr/sbin/sysctl", "-n", "vm.loadavg").trim().split(" ")[1];
let failed = 0;
const check = (name: string, ok: boolean, more: unknown = "") => { if (!ok) failed++; say(`${ok ? "통과" : "실패"} ${name}${ok ? "" : ` ${typeof more === "string" ? more : JSON.stringify(more)}`}`); };

class Server {
  private child!: Bun.Subprocess<"pipe", "pipe", "ignore">;
  private seq = 0;
  private readonly waits = new Map<number, { done(got: any): void; no(error: Error): void }>();
  pid = 0; log: string[] = [];
  constructor(readonly root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-soak-"))), private readonly way: Way = WAYS[arg("way") ?? ""] ?? {}) { for (const dir of ["home", "iamceo", "claude", "codex", "gemini", "tmp", "work"]) mkdirSync(join(root, dir), { recursive: true, mode: 0o700 }); }
  get profile(): string { return join(this.root, "iamceo/browser/profile"); }
  /** 데몬의 소켓 폴더. */
  get run(): string { return [join(this.root, "iamceo/browser/agent/run"), join(this.root, "tmp", runDir(join(this.root, "iamceo"))), join("/tmp", runDir(join(this.root, "iamceo")))].find(path => existsSync(path)) ?? ""; }
  async start(): Promise<this> {
    const { root } = this, nowhere = "/usr/bin/false", at = (dir: string) => join(root, dir);
    this.child = Bun.spawn([process.execPath, import.meta.path, "--server", root, JSON.stringify(this.way)], { cwd: resolve(import.meta.dir, ".."), stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "ko_KR.UTF-8", HOME: at("home"), TMPDIR: at("tmp"), IAMCEO_TEST: "1", IAMCEO_PORT: "0", IAMCEO_HOME: at("iamceo"),
      IAMCEO_CORE_SOCKET: at("no-core.sock"), IAMCEO_HERDR_SOCKET: at("no-herdr.sock"), IAMCEO_CORE_BIN: nowhere, IAMCEO_CLAUDE_BIN: nowhere, IAMCEO_CODEX_BIN: nowhere, IAMCEO_GEMINI_BIN: nowhere, HERDR_BIN_PATH: nowhere,
      CLAUDE_CONFIG_DIR: at("claude"), CODEX_HOME: at("codex"), IAMCEO_GEMINI_HOME: at("gemini"), IAMCEO_BROWSER_PATH: browserPath, IAMCEO_AGENT_BROWSER_PATH: agentPath } });
    let up = () => {};
    const ready = new Promise<void>(done => { up = done; });
    void (async () => {
      let held = "";
      for await (const chunk of this.child.stdout as unknown as AsyncIterable<Uint8Array>) {
        held += new TextDecoder().decode(chunk);
        for (let end; (end = held.indexOf("\n")) >= 0; held = held.slice(end + 1)) {
          const line = held.slice(0, end);
          if (line.startsWith("READY ")) { this.pid = Number(line.slice(6)); up(); }
          else if (line.startsWith("ANSWER ")) { const { id, got, error } = JSON.parse(line.slice(7)); const wait = this.waits.get(id); this.waits.delete(id); if (error) wait?.no(new Error(error)); else wait?.done(got); }
          else this.log.push(line);
        }
      }
      for (const wait of this.waits.values()) wait.no(new Error("서버가 끝남"));
      this.waits.clear();
    })();
    if (await Promise.race([ready.then(() => true), this.child.exited.then(() => false), Bun.sleep(40_000).then(() => false)]) === false) { this.child.kill("SIGKILL"); throw new Error(`서버가 뜨지 않음: ${this.log.slice(-5).join(" / ")}`); }
    return this;
  }
  call<T>(name: string, args: unknown = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((done, no) => { this.waits.set(id, { done, no }); this.child.stdin.write(`${JSON.stringify({ id, name, args })}\n`); void this.child.stdin.flush(); });
  }
  tool(args: BrowserToolArgs, who = "pm"): Promise<Answer> { return this.call<Answer>("tool", { who, args }); }
  browsers() { return ownBrowsers(systemProcesses, [app], this.profile); }
  /** 데몬: 이 서버가 띄운 감싼 셸과 그 자식. */
  daemons(): { shell: number; pid: number }[] {
    const all = run("/bin/ps", "-Ao", "pid=,ppid=,command=").split("\n").map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(m => !!m).map(m => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }));
    return all.filter(p => p.ppid === this.pid && p.command.startsWith("/bin/sh -c exec 3<&0")).map(shell => ({ shell: shell.pid, pid: all.find(p => p.ppid === shell.pid && p.command.startsWith(agentPath))?.pid ?? 0 }));
  }
  async kill(): Promise<void> { this.child.kill("SIGKILL"); await this.child.exited; }
  async stop(): Promise<void> { if (this.child.exitCode !== null || this.child.signalCode) return; void this.call("stop").catch(() => undefined); if (!await Promise.race([this.child.exited.then(() => true), Bun.sleep(20_000).then(() => false)])) await this.kill(); }
  wipe(): void { rmSync(join("/tmp", runDir(join(this.root, "iamceo"))), { recursive: true, force: true }); rmSync(this.root, { recursive: true, force: true }); }
}

/** 겹쳐 세지 않은 메모리(MB). */
function footprints(pids: number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (!pids.length) return out;
  const text = run("/usr/bin/footprint", ...pids.flatMap(pid => ["-p", String(pid)]));
  for (const m of text.matchAll(/\[(\d+)\][^\n]*?Footprint:\s*([\d.]+)\s*(KB|MB|GB)/g)) out.set(Number(m[1]), Number(m[2]) * ({ KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[m[3]!]!);
  return out;
}
const kindOf = (command: string): string => { const type = /--type=([\w-]+)/.exec(command)?.[1]; return type === "utility" ? /--utility-sub-type=([\w.]+)/.exec(command)?.[1]?.split(".").at(-1) ?? type : type ?? "browser"; };
interface Sample { mb: number; count: number; renderers: number; kinds: Map<string, number>; each: { pid: number; kind: string; mb: number }[]; files: number; server: number; serverFiles: number; daemon: number; daemons: number }
async function sample(server: Server): Promise<Sample> {
  const found = await server.browsers(), daemons = server.daemons(), all = footprints([...found.map(p => p.pid), server.pid, ...daemons.map(d => d.pid).filter(Boolean)]), each = found.map(p => ({ pid: p.pid, kind: kindOf(p.command), mb: all.get(p.pid) ?? 0 })), kinds = new Map<string, number>();
  for (const one of each) kinds.set(one.kind, (kinds.get(one.kind) ?? 0) + one.mb);
  const open = (pids: number[]) => pids.length ? run("/usr/sbin/lsof", "-nP", "-p", pids.join(",")).split("\n").filter(line => /\s\d+[a-z]?[ rwuW]*\s/.test(line)).length : 0;
  return { mb: Math.round(each.reduce((n, x) => n + x.mb, 0)), count: found.length, renderers: each.filter(x => x.kind === "renderer").length, kinds, each, files: open(found.map(p => p.pid)), server: Math.round(all.get(server.pid) ?? 0), serverFiles: open([server.pid]), daemon: Math.round(daemons.reduce((n, d) => n + (all.get(d.pid) ?? 0), 0)), daemons: daemons.length };
}
const kindsText = (s: Sample) => [...s.kinds].sort((a, b) => b[1] - a[1]).map(([kind, mb]) => `${kind} ${Math.round(mb)}`).join(", ");
const kb = (path: string) => path && existsSync(path) ? Number(run("/usr/bin/du", "-sk", path).split("\t")[0]) : 0;
const refAt = (text: string, name: string): string => { for (const line of text.split("\n")) { const i = line.indexOf(name); if (i < 0) continue; const all = [...line.matchAll(/\[(e\d+)\]/g)], before = all.filter(m => m.index < i).at(-1) ?? all[0]; if (before) return before[1]!; } return ""; };

const site = process.argv[2] === "--server" ? null! : browserSite(), host = (n: number) => site.far.replace("login.", `w${n}.`);
/** 화면 하나를 열고 읽고 누르는 묶음들. 답에 있어야 할 글로 됐는지 본다. */
type Did = (action: string, args: BrowserToolArgs, want: string) => Promise<string>;
const ROUNDS: ((at: string, did: Did) => Promise<void>)[] = [
  async (at, did) => { await did("열기", { action: "open", url: `${at}/news` }, NEWS[0]!.title); await did("찾기", { action: "read", find: "기자 7" }, "기자 7"); await did("다시 읽기", { action: "read" }, "앞서 준 화면과 같다"); },
  async (at, did) => { let page = await did("열기", { action: "open", url: `${at}/list?p=1` }, PAGES[0]![0]!.no); for (const p of [2, 3]) page = await did("넘기기", { action: "click", n: refAt(page, "다음") }, PAGES[p - 1]![0]!.no); await did("뒤로", { action: "back" }, PAGES[1]![0]!.no); },
  async (at, did) => { const page = await did("열기", { action: "open", url: `${at}/like` }, "좋아요 0"); for (let i = 1; i <= 3; i++) await did("누르기", { action: "click", n: refAt(page, "단추 좋아요") }, `좋아요 ${i}`); },
  async (at, did) => { await did("열기", { action: "open", url: `${at}/table` }, "T-1001"); await did("찾기", { action: "read", find: "T-1433" }, "T-1433"); },
  async (at, did) => { const page = await did("열기", { action: "open", url: `${at}/form` }, "신청"); await did("쓰고 보내기", { steps: [{ action: "type", n: refAt(page, '칸 "이름"'), text: "지어낸 이" }, { action: "select", n: refAt(page, '고르기 "지역"'), text: "부산" }, { action: "click", n: refAt(page, "단추 신청") }] }, "접수 번호"); },
  async (at, did) => { const page = await did("열기", { action: "open", url: `${at}/frames` }, "프레임 2 속 글 22번"); await did("누르기", { action: "click", n: refAt(page, "프레임 2 단추") }, "프레임 2 눌림"); },
  async (at, did) => { await did("열기", { action: "open", url: `${at}/doc` }, "제1조"); await did("찾기", { action: "read", find: "37개월" }, "보관 기간은 37개월"); await did("뒤로", { action: "back" }, "프레임 2 속 글 22번"); },
  async (at, did) => { await did("열기", { action: "open", url: `${at}/ads` }, "기사 글 77번"); },
  async (at, did) => { await did("열기", { action: "open", url: `${at}/feed` }, FEED[0]!); await did("끝까지 읽기", { action: "read", all: true, save: true }, "저장함"); },
  async (at, did) => { const page = await did("열기", { action: "open", url: `${at}/popup` }, "새 창으로 열기"); await did("새 창", { action: "click", n: refAt(page, "새 창으로 열기") }, PAGES[1]![0]!.no); await did("그림", { action: "shot" }, "화면 사진"); },
];
interface Tally { all: Map<string, number[]>; ok: number; bad: string[] }
const tally = (): Tally => ({ all: new Map(), ok: 0, bad: [] });
const doing = (server: Server, who: string, tell: () => Tally, texts?: string[]): Did => async (action, args, want) => {
  const got = await server.tool(args, who), t = tell();
  t.all.set(action, [...t.all.get(action) ?? [], got.ms]);
  if (!got.isError && got.text.includes(want)) t.ok++; else t.bad.push(`${clock()} ${who} ${action}: ${got.text.slice(0, 160).replaceAll("\n", " / ")}`);
  texts?.push(got.text.replace(/\[e\d+\] /g, "").replace(/:\d{4,5}\b/g, "").replace(/(?:page|screen)-\S+/g, "파일").replace(/접수 번호 A-\d+/g, "접수 번호").replace(/전체(?:\([\d,]+자\)| [\d,]+자 가운데 [\d,]+~[\d,]+)|from=\d+|[\d,]+자\./g, "글자 수")); // 번호의 자릿수(e9, e10)만 달라도 글자 수가 달라진다
  return got.text;
};

// ---- 1. 오래 켜 두기 ----
async function soak(): Promise<void> {
  const minutes = Number(arg("minutes") ?? 30), pace = Number(arg("pace") ?? 700), server = await new Server().start(), who = ["a1", "a2", "a3"], begun = Date.now();
  let now = tally(), opens = 0, rounds = 0, done = false;
  const total = tally(), firstTimes: Tally[] = [];
  say(`부하 ${load()}, 직원 ${who.length}명, 부름 사이 ${pace}ms`);
  say("\n| 분 | 부름 | 안 됨 | 메모리 | 프로세스(화면) | 갈래(MB) | 열린 파일 | 데몬 | 서버 메모리·파일 | 프로필·임시(MB) | 열기 가운데/95% | 누르기 | 찾기 | 뒤로 | 부하 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  const line = async () => {
    const was = now; now = tally(); firstTimes.push(was); total.ok += was.ok; total.bad.push(...was.bad);
    const s = await sample(server), t = (name: string) => was.all.get(name) ?? [], size = await server.call<Record<string, number>>("size");
    say(`| ${((Date.now() - begun) / 60_000).toFixed(1)} | ${was.ok + was.bad.length} | ${was.bad.length} | ${s.mb} | ${s.count}(${s.renderers}) | ${kindsText(s)} | ${s.files} | ${s.daemons}개 ${s.daemon}MB | ${s.server}MB(쓰는 힙 ${Math.round(size.heapUsed! / 1048576)}) ${s.serverFiles} | ${(kb(server.profile) / 1024).toFixed(1)}·${(kb(join(server.root, "tmp")) / 1024).toFixed(1)}·${(kb(join(server.root, "iamceo/browser/incoming")) / 1024).toFixed(1)} | ${middle(t("열기"))}/${high(t("열기"))} | ${middle(t("누르기"))} | ${middle(t("찾기"))} | ${middle(t("뒤로"))} | ${load()} |`);
    return size;
  };
  try {
    const works = who.map(async (one, i) => {
      const did = doing(server, one, () => now), paced: Did = async (...a) => { if (done) throw new Error("끝"); const text = await did(...a); if (a[0] === "열기") opens++; await Bun.sleep(pace); return text; };
      for (let n = i * 2; !done; n++) { rounds++; await ROUNDS[n % ROUNDS.length]!(host(n % 17), paced).catch((error: Error) => { if (error.message !== "끝") now.bad.push(`${clock()} ${one} 묶음 ${n % ROUNDS.length}: ${error.message}`); }); }
    });
    for (const at of [0.5, 1, 2, 3, 5, ...Array.from({ length: 60 }, (_, i) => 7.5 + i * 2.5)].filter(m => m <= minutes)) { await Bun.sleep(Math.max(0, begun + at * 60_000 - Date.now())); await line(); }
    done = true; await Promise.all(works);
    say(`화면 ${opens}번 열기, 묶음 ${rounds}개, 부름 ${total.ok + total.bad.length + now.ok + now.bad.length}번`);
    const size = await server.call<Record<string, number>>("size"); say(`서버 안: 자리 ${size.seats}, 구조 ${size.trees}, 세션 ${size.sessions}, 다리의 세션 ${size.linked}, 탭 ${size.tabs}`);
    await Bun.sleep(20_000); const frozen = await sample(server); say(`모두 쉬어 얼린 뒤 ${frozen.mb}MB, 프로세스 ${frozen.count}(${kindsText(frozen)})`);
    await Bun.sleep(40_000); const later = await sample(server); say(`1분 쉰 뒤 ${later.mb}MB, 프로세스 ${later.count}(${kindsText(later)})`);
    for (const text of [...new Set([...total.bad, ...now.bad])].slice(0, 30)) say(`  안 됨: ${text}`);
    check(`오래 켜 두기: 부름 ${total.ok + total.bad.length + now.ok + now.bad.length}번이 모두 됐다`, !total.bad.length && !now.bad.length, total.bad.length + now.bad.length);
    const early = firstTimes.slice(3, 6).flatMap(t => t.all.get("열기") ?? []), late = firstTimes.slice(-3).flatMap(t => t.all.get("열기") ?? []); say(`열기: 처음 ${early.length}번 가운데 ${middle(early)}ms, 마지막 ${late.length}번 가운데 ${middle(late)}ms`);
  } finally { done = true; await finish(server); }
}
/** 끄고 남은 것이 없는지 본다. */
async function finish(server: Server): Promise<void> {
  const daemons = server.daemons(); await server.stop();
  // 바쁜 Mac 에서는 감싼 셸이 데몬을 4초까지 기다렸다 끝낸다(agent.ts).
  const at = Date.now(), still = () => daemons.filter(d => alive(d.pid) || alive(d.shell));
  while (still().length && Date.now() - at < 6_000) await Bun.sleep(100);
  const left = await server.browsers(), over = still(); check("끝: 남은 브라우저와 데몬이 없다", !left.length && !over.length, [left.map(p => p.pid), over]);
  for (const p of left) try { process.kill(p.pid, "SIGKILL"); } catch { /* 이미 끝남 */ }
  server.wipe();
}

// ---- 2. 무엇이 메모리를 쥐는가 ----
/** 창 없는 브라우저도 도구 막대와 주소 칸을 따로 도는 화면으로 그린다. 아무도 보지 않아 제품이 끈다(launch.ts). */
const DRAWN = ["WebUIReloadButton", "WebUIOmniboxPopup", "WebUIOmniboxAimPopup", "--disable-component-extensions-with-background-pages"];
const WAYS: Record<string, Way> = {
  "지금 그대로": {},
  "숨은 도구 막대와 확장 켜기": { on: DRAWN },
  "같은 사이트는 프로세스 함께 쓰기": { on: ["ProcessPerSiteUpToMainFrameThreshold"] },
  "앞뒤 화면 저장 끄기": { off: ["BackForwardCache"] },
  "앞 화면 하나만 저장": { flags: ["--enable-features=BackForwardCacheSize:cache_size/1/foreground_cache_size/1"] },
  "쉴 때 약하게만": { rest: "moderate" },
  "쉴 때 돌려받지 않기": { rest: "none" },
  "8번마다 메모리 돌려받기": { slim: 8 },
  "미리 켠 화면 프로세스 끄기": { off: ["SpareRendererForSitePerProcess"] },
  "화면 프로세스 수 줄이기": { flags: ["--renderer-process-limit=2"] },
  "스크립트 메모리 아끼기": { flags: ["--js-flags=--optimize-for-size"] },
  "한 배 화면": { flags: ["--force-device-scale-factor=1"] },
};
async function tabOf(server: Server, who: string): Promise<number> {
  const pids = (await server.browsers()).filter(p => kindOf(p.command) === "renderer").map(p => p.pid), times = () => new Map(run("/bin/ps", "-o", "pid=,time=", "-p", pids.join(",")).trim().split("\n").map(line => { const [pid = "", t = ""] = line.trim().split(/\s+/), [m = "0", s = "0"] = t.split(":"); return [Number(pid), Number(m) * 60 + Number(s)] as const; }));
  const before = times(); await server.call("spin", { who, ms: 500 });
  return [...times()].map(([pid, t]) => [pid, t - (before.get(pid) ?? 0)] as const).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}
async function memory(): Promise<void> {
  const times = Number(arg("times") ?? 1), only = arg("only")?.split(","), ways = Object.entries(WAYS).filter(([name]) => !only || only.some(o => o.endsWith("=") ? name === o.slice(0, -1) : name.includes(o))), pages = Number(arg("pages") ?? 40), same = process.argv.includes("--same");
  let texts: string[] | null = null;
  say(`\n한 직원이 화면 묶음을 이어서 ${pages}번 연다. 사이트는 ${same ? "하나" : "열일곱 곳을 돌아가며"}.\n| 길 | 번 | 화면 하나 | 10번 | 20번 | ${pages}번 | 그때 갈래(MB) | 화면을 맡은 것 / 나머지 화면 프로세스 | 얼린 뒤 | 부름(안 됨) | 열기 | 누르기 | 뒤로 | 모두(초) | 글이 같은가 | 부하 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
  for (let i = 0; i < times; i++) for (const [name, way] of i % 2 ? [...ways].reverse() : ways) {
    const server = await new Server(undefined, way).start(), t = tally(), said: string[] = [], mbs: number[] = [];
    try {
      const did = doing(server, "a1", () => t, said); let opens = 0;
      const seen: Did = async (...a) => { const text = await did(...a); if (a[0] === "열기" && [1, 10, 20, pages].includes(++opens)) { await Bun.sleep(1_000); mbs.push((await sample(server)).mb); } return text; };
      for (let n = 0; opens < pages; n++) await ROUNDS[n % ROUNDS.length]!(same ? site.far : host(n % 17), seen);
      const now = await sample(server), mine = await tabOf(server, "a1"), renderers = now.each.filter(x => x.kind === "renderer"), held = renderers.find(x => x.pid === mine)?.mb ?? 0;
      await Bun.sleep(18_000); const frozen = await sample(server), key = texts ?? said, differ = said.findIndex((text, k) => text !== key[k]);
      texts ??= said;
      const took = [...t.all.values()].flat().reduce((a, b) => a + b, 0), m = (what: string) => middle(t.all.get(what) ?? []);
      say(`| ${name} | ${i + 1} | ${mbs.join(" | ")} | ${kindsText(now)} | ${Math.round(held)} / ${renderers.filter(x => x.pid !== mine).map(x => Math.round(x.mb)).join("+")} | ${frozen.mb} | ${t.ok + t.bad.length}(${t.bad.length}) | ${m("열기")} | ${m("누르기")} | ${m("뒤로")} | ${(took / 1000).toFixed(1)} | ${differ < 0 ? "같음" : `${said.filter((text, k) => text !== key[k]).length}곳 다름`} | ${load()} |`);
      for (const bad of t.bad.slice(0, 5)) say(`  안 됨: ${bad}`);
      if (differ >= 0) { const a = key[differ]!.split("\n"), b = said[differ]!.split("\n"), k = b.findIndex((l, j) => l !== a[j]); say(`  처음 다른 곳(${differ}번째 부름): ${a[k]?.slice(0, 140)} ↔ ${b[k]?.slice(0, 140)}`); }
      const slims = server.log.map(l => /^돌려받기 (\d+)ms/.exec(l)?.[1]).filter(x => !!x).map(Number); if (slims.length) say(`  돌려받기 ${slims.length}번, 한 번에 가운데 ${middle(slims)}ms, 가장 긴 것 ${Math.max(...slims)}ms`);
      if (process.argv.includes("--detail")) for (const one of now.each.sort((a, b) => b.mb - a.mb).slice(0, 5)) say(`  ${one.kind}${one.pid === mine ? "(지금 탭)" : ""} ${Math.round(one.mb)}MB: ${run("/usr/bin/footprint", "-p", String(one.pid)).split("\n").map(l => /^\s*([\d.]+ [KMG]B)\s+[\d.]+ \w+\s+[\d.]+ \w+\s+\d+\s+(.+)$/.exec(l)).filter(m2 => !!m2).slice(0, 6).map(m2 => `${m2[2]!.trim()} ${m2[1]}`).join(", ")}`);
    } finally { await server.stop(); server.wipe(); }
  }
}

/** 화면 하나씩 새 탭으로 열어, 그 화면을 맡은 프로세스와 나머지를 나눠 잰다. */
async function each(): Promise<void> {
  const server = await new Server().start();
  try {
    say("\n| 화면 | 모두 | 이 화면을 맡은 것 | 나머지 화면 프로세스 | 그림 | 본체 |\n|---|---|---|---|---|---|");
    for (const path of ["/like", "/form", "/news", "/list?p=1", "/frames", "/table", "/doc", "/feed", "/ads", "/huge?n=6000"]) {
      await server.tool({ action: "close" }); await server.tool({ action: "open", url: `${site.far}${path}` }); await Bun.sleep(4_000);
      const mine = await tabOf(server, "pm"), s = await sample(server), of = (kind: string) => Math.round(s.kinds.get(kind) ?? 0);
      say(`| ${path} | ${s.mb} | ${Math.round(s.each.find(x => x.pid === mine)?.mb ?? 0)} | ${s.each.filter(x => x.kind === "renderer" && x.pid !== mine).map(x => Math.round(x.mb)).join("+")} | ${of("gpu-process")} | ${of("browser")} |`);
    }
  } finally { await server.stop(); server.wipe(); }
}
/** 앞 화면으로 돌아갔을 때 쓰던 것이 남는가. 몇 화면 앞까지, 사이트에 다시 부탁하는지. */
async function back(): Promise<void> {
  const only = arg("only")?.split(","), at = site.far;
  say("\n| 길 | 돌아간 화면 | 하던 것이 남음 | 사이트에 다시 부탁 | 시간 |\n|---|---|---|---|---|");
  for (const [name, way] of Object.entries(WAYS).filter(([n]) => !only || only.some(o => o.endsWith("=") ? n === o.slice(0, -1) : n.includes(o)))) {
    const server = await new Server(undefined, way).start(); if (process.argv.includes("--busy")) await server.call("busy", { who: "pm", on: true });
    try {
      for (let i = 0; i < Number(arg("times") ?? 3); i++) {
        const form = await server.tool({ action: "open", url: `${at}/form` }); await server.tool({ action: "type", n: refAt(form.text, '칸 "이름"'), text: "쓰다 만 글" });
        const like = await server.tool({ action: "open", url: `${host(1)}/like` }); for (let k = 0; k < 3; k++) await server.tool({ action: "click", n: refAt(like.text, "단추 좋아요") });
        const list = await server.tool({ action: "open", url: `${host(2)}/list?p=1` }); await server.tool({ action: "click", n: refAt(list.text, "다음") }); await server.tool({ action: "open", url: `${host(3)}/news` });
        // 제품은 15초 쉬면 얼리고 메모리를 돌려받는다. AI 가 생각하느라 쉬는 시간도 여기에 든다.
        if (process.argv.includes("--pause")) await Bun.sleep(17_000);
        for (const [what, path, want] of [["하나 앞: 목록 2쪽", "/list", "R-13"], ["둘 앞: 목록 1쪽", "/list", "R-1 "], ["셋 앞: 좋아요 3번", "/like", "좋아요 3"], ["넷 앞: 쓰다 만 양식", "/form", "쓰다 만 글"]] as const) {
          const was = site.hits.get(path) ?? 0, got = await server.tool({ action: "back" }); say(`| ${name} | ${what} | ${got.text.includes(want) ? "남음" : "없어짐"} | ${(site.hits.get(path) ?? 0) - was ? "다시" : "아니오"} | ${got.ms}ms |`);
        }
      }
    } finally { await server.stop(); server.wipe(); }
  }
}

// ---- 3. 갑자기 꺼짐 ----
/** 프로필과 임시 폴더에 남은 자물쇠와 소켓. */
const locks = (server: Server) => ({ profile: existsSync(server.profile) ? readdirSync(server.profile).filter(n => /^Singleton|\.lock$|^lockfile/.test(n)) : [], temp: readdirSync(join(server.root, "tmp")).filter(n => !n.startsWith("iamceo-ab-")), run: server.run ? readdirSync(server.run) : [] });
async function crash(): Promise<void> {
  const times = Number(arg("times") ?? 5), only = arg("only"), base = site.far;
  const KILLS: [string, (server: Server) => Promise<number>][] = [
    ["브라우저", async s => (await s.browsers()).find(p => kindOf(p.command) === "browser")?.pid ?? 0],
    ["화면 프로세스", async s => tabOf(s, "a1")],
    ["네트워크 프로세스", async s => (await s.browsers()).find(p => kindOf(p.command) === "NetworkService")?.pid ?? 0],
    ["데몬", async s => s.daemons()[0]?.pid ?? 0],
    ["데몬을 감싼 셸", async s => s.daemons()[0]?.shell ?? 0],
    ["서버", async s => s.pid],
  ];
  let server = await new Server().start();
  try {
    const { phase } = await server.call<{ phase: string }>("login", { base }); check("가짜 계정으로 로그인했다", phase === "done", phase);
    await Bun.sleep(35_000); // 쿠키가 디스크에 적히는 데 30초까지 걸린다(login 부분이 따로 본다)
    say("\n| 끝낸 것 | 번 | 하던 부름 | 다음 부름(열기) | 로그인 | 앞의 프로세스 남음 | 켜져 있는 동안 남은 것 |\n|---|---|---|---|---|---|---|");
    for (const [name, find] of KILLS.filter(([n]) => !only || n.includes(only))) for (let i = 1; i <= times; i++) {
      await server.tool({ action: "open", url: `${base}/feed` }, "a1");
      const victim = await find(server), before = (await server.browsers()).map(p => p.pid), daemons = server.daemons();
      if (!victim) { check(`${name}: 끝낼 것을 찾았다`, false); continue; }
      const at = performance.now(), busy = server.tool({ action: "read", all: true }, "a1").catch((error: Error): Answer => ({ text: error.message, isError: true, ms: Math.round(performance.now() - at) }));
      await Bun.sleep(250); process.kill(victim, "SIGKILL");
      const during = await busy; let up = 0;
      // 중간에 끊겼는데 모두 읽었다고 하면 안 된다.
      const got = FEED.filter(f => during.text.includes(f)).length;
      if (during.text.includes("끝까지 내려 모두")) check(`${name} ${i}: 모두 불러왔다는 말이 맞다(${FEED.length}개 가운데 ${got}개)`, got === FEED.length, during.text.slice(-300));
      if (name === "서버") { await server.kill(); await Bun.sleep(200); const t = performance.now(), leftBrowser = (await server.browsers()).length; server = await new Server(server.root).start(); up = Math.round(performance.now() - t); if (leftBrowser) say(`  서버가 끝난 지 0.2초에 브라우저 프로세스 ${leftBrowser}개`); }
      const next = await server.tool({ action: "open", url: `${base}/feed` }, "a1"), read = await server.tool({ action: "read", all: true }, "a1"), data = await server.tool({ action: "open", url: `${base}/data` }, "a1");
      await Bun.sleep(name.startsWith("데몬") || name === "서버" ? 5_000 : 500);
      const reborn = name === "브라우저" || name === "서버", old = [...reborn ? before : [victim], ...name.startsWith("데몬") || name === "서버" ? daemons.slice(0, name === "서버" ? 9 : 1).flatMap(d => [d.pid, d.shell]) : []].filter(alive), l = locks(server), signed = data.text.includes("받을 파일이 1개");
      say(`| ${name} | ${i} | ${during.isError ? "안 됨" : "됨"} ${during.ms}ms: ${during.text.split("\n")[0]!.slice(0, 60)} | ${next.isError ? `안 됨: ${next.text.slice(0, 80)}` : "됨"} ${next.ms}ms${up ? `(서버 켜기 ${up}ms)` : ""} | ${signed ? "남음" : "풀림"} | ${old.length} | 자물쇠 ${l.profile.length}, 임시 ${l.temp.length}, 소켓 폴더 ${l.run.length} |`);
      check(`${name} ${i}: 다음 부름이 스스로 되고 끝까지 읽는다`, !next.isError && next.text.includes(FEED[0]!) && read.text.includes("끝까지 내려"), [next, read.text.slice(0, 200)]);
      check(`${name} ${i}: 로그인이 남는다`, signed, data.text.slice(0, 200)); check(`${name} ${i}: 앞의 프로세스가 남지 않는다`, !old.length, old);
    }
    const now = locks(server); say(`켜져 있을 때: ${JSON.stringify(now)}`);
    await server.stop(); await Bun.sleep(500); const end = locks(server); say(`서버를 바르게 끈 뒤: ${JSON.stringify(end)}`);
    check("바르게 끄면 자물쇠와 소켓이 남지 않는다", !end.profile.length && !end.run.length, end);
  } finally { await finish(server); }
}
/** 화면을 열어 두고 쉬는 사이에 죽었다. AI 는 모르고 read 나 누르기를 먼저 부른다. */
async function idle(): Promise<void> {
  const times = Number(arg("times") ?? 3), only = arg("only"), server = await new Server().start(), at = site.far, main = async () => (await server.browsers()).find(p => kindOf(p.command) === "browser")?.pid ?? 0, stopped = new Set<number>();
  const frame = async () => { const was = await tabOf(server, "pm"), all = (await server.browsers()).filter(p => kindOf(p.command) === "renderer" && p.pid !== was).map(p => p.pid); return all; };
  const CASES: [string, string, () => Promise<number[]>, NodeJS.Signals][] = [
    ["브라우저", "/like", async () => [await main()], "SIGKILL"], ["화면 프로세스", "/like", async () => [await tabOf(server, "pm")], "SIGKILL"], ["다른 출처 프레임의 프로세스", "/frames", frame, "SIGKILL"], ["미리 켜 둔 빈 화면 프로세스", "/like", frame, "SIGKILL"],
    ["네트워크 프로세스", "/like", async () => [(await server.browsers()).find(p => kindOf(p.command) === "NetworkService")?.pid ?? 0], "SIGKILL"], ["그림 프로세스", "/like", async () => [(await server.browsers()).find(p => kindOf(p.command) === "gpu-process")?.pid ?? 0], "SIGKILL"],
    ["데몬", "/like", async () => [server.daemons()[0]?.pid ?? 0], "SIGKILL"], ["브라우저가 멈춤(끝나지 않음)", "/like", async () => [await main()], "SIGSTOP"], ["데몬이 멈춤(끝나지 않음)", "/like", async () => [server.daemons()[0]?.pid ?? 0], "SIGSTOP"],
  ];
  say("\n| 쉬는 사이 죽은 것 | 번 | 먼저 부른 read | 다음 open |\n|---|---|---|---|");
  try {
    for (const [name, path, find, signal] of CASES.filter(([n]) => !only || n.includes(only))) for (let i = 1; i <= times; i++) {
      await server.tool({ action: "close" }); await server.tool({ action: "open", url: `http://127.0.0.1:${new URL(site.base).port}${path}` });
      const pids = (await find()).filter(Boolean); if (!pids.length) { check(`${name}: 끝낼 것을 찾았다`, false); continue; }
      for (const pid of pids) { try { process.kill(pid, signal); } catch { /* 이미 끝남 */ } if (signal === "SIGSTOP") stopped.add(pid); }
      await Bun.sleep(1_500);
      const read = await server.tool({ action: "read", from: 0 }), next = await server.tool({ action: "open", url: `${at}/like` }), third = next.isError ? await server.tool({ action: "open", url: `${at}/like` }) : null;
      say(`| ${name} | ${i} | ${read.isError ? "안 됨" : "됨"} ${read.ms}ms: ${(read.isError ? read.text : `${read.text.split("\n").slice(1, 3).join(" / ")} … ${read.text.split("\n").at(-1)}`).slice(0, 200)} | ${next.isError ? `안 됨: ${next.text.slice(0, 80)}` : "됨"} ${next.ms}ms${third ? `, 한 번 더: ${third.isError ? "안 됨" : "됨"} ${third.ms}ms` : ""} |`);
      await Bun.sleep(5_000);
      check(`쉬는 사이 ${name} ${i}: open 으로 되살아난다`, (third ?? next).text.includes("좋아요 0"), next); const left = pids.filter(alive); if (reborn(name)) check(`쉬는 사이 ${name} ${i}: 죽은 것이 남지 않는다`, !left.length, left);
    }
  } finally { for (const pid of stopped) if (alive(pid)) { const mine = (await server.browsers()).some(p => p.pid === pid) || server.daemons().some(d => d.pid === pid); if (mine) process.kill(pid, "SIGKILL"); } await finish(server); }
}
const reborn = (name: string) => !name.includes("프레임");
/** 로그인하고 얼마 뒤에 갑자기 끝나야 로그인이 남는가. */
async function login(): Promise<void> {
  const times = Number(arg("times") ?? 3), waits = (arg("waits") ?? "0,10,20,35").split(",").map(Number), base = site.far;
  say("\n| 로그인 뒤 | 끝낸 것 | 로그인이 남음 |\n|---|---|---|");
  for (const what of ["브라우저", "서버"]) for (const wait of waits) {
    let kept = 0;
    for (let i = 0; i < times; i++) {
      let server = await new Server().start();
      try {
        const { phase } = await server.call<{ phase: string }>("login", { base }); if (phase !== "done") throw new Error(`로그인 안 됨: ${phase}`);
        await Bun.sleep(wait * 1_000);
        if (what === "서버") { await server.kill(); server = await new Server(server.root).start(); } else process.kill((await server.browsers()).find(p => kindOf(p.command) === "browser")!.pid, "SIGKILL");
        await Bun.sleep(300);
        // 갑자기 끝난 바로 뒤에는 앞의 화면이 없다는 답이 한 번 올 수 있다.
        let got = await server.tool({ action: "open", url: `${base}/data` }); if (got.isError) got = await server.tool({ action: "open", url: `${base}/data` });
        if (got.text.includes("받을 파일이 1개")) kept++; else if (!got.text.includes("로그인")) say(`  뜻밖의 답: ${got.text.slice(0, 200)}`);
      } finally { await server.stop(); server.wipe(); }
    }
    say(`| ${wait}초 | ${what} | ${times}번 가운데 ${kept}번 |`);
  }
}

// ---- 4. 쉬었다가 다시 ----
async function rest(): Promise<void> {
  const server = await new Server().start(), base = site.far;
  try {
    const { phase } = await server.call<{ phase: string }>("login", { base }); check("가짜 계정으로 로그인했다", phase === "done", phase);
    for (let i = 1; i <= Number(arg("times") ?? 2); i++) {
      const first = await server.tool({ action: "open", url: `${base}/data` }), again = await server.tool({ action: "read" }), at = Date.now(), seen: string[] = [];
      check(`쉬기 ${i}: 열리고 로그인이 남아 있다(열기 ${first.ms}ms, 다시 읽기 ${again.ms}ms)`, first.text.includes("받을 파일이 1개"), first.text.slice(0, 200));
      let was = "";
      for (;;) {
        const found = await server.browsers(), daemons = server.daemons().length, tabs = (await server.call<{ tabs: number }>("inside", { who: "pm" })).tabs, now = `브라우저 ${found.length ? "켜짐" : "꺼짐"}, 탭 ${tabs}, 데몬 ${daemons}`;
        if (now !== was) { seen.push(`${Math.round((Date.now() - at) / 1_000)}초 ${now}(${found.length}개)`); say(`  ${clock()} ${seen.at(-1)}`); was = now; }
        if (!found.length && !daemons || Date.now() - at > 20 * 60_000) break;
        await Bun.sleep(3_000);
      }
      check(`쉬기 ${i}: 저절로 0개가 된다(${Math.round((Date.now() - at) / 1_000)}초)`, was.startsWith("브라우저 꺼짐"), seen);
      const l = locks(server); check(`쉬기 ${i}: 자물쇠와 소켓이 남지 않는다`, !l.profile.length && !l.run.length, l); say(`  남은 것: ${JSON.stringify(l)}, 프로필 ${(kb(server.profile) / 1024).toFixed(1)}MB, 서버 ${footprints([server.pid]).get(server.pid)}MB`);
      const lost = await server.tool({ action: "read" }); say(`  꺼진 뒤 read: ${lost.ms}ms ${lost.text.slice(0, 120)}`);
    }
    const back = await server.tool({ action: "open", url: `${base}/data` }); check(`다시 켜짐: 열기 ${back.ms}ms, 로그인이 남아 있다`, back.text.includes("받을 파일이 1개"), back.text.slice(0, 200));
  } finally { await finish(server); }
}

if (process.argv[2] === "--server") { try { await serve(process.argv[3]!, JSON.parse(process.argv[4] ?? "{}") as Way); } catch (error) { console.log(String((error as Error).stack)); process.exit(1); } }
else {
  if (!existsSync(browserPath) || !existsSync(agentPath)) { say("IAMCEO_BROWSER_PATH 와 IAMCEO_AGENT_BROWSER_PATH 로 실행 파일을 주세요"); process.exit(2); }
  const parts = { soak, memory, each, back, crash, idle, login, rest };
  say(`${clock()} 부하 ${load()}`);
  try { for (const name of (arg("part") ?? "soak,memory,back,crash,idle,login,rest").split(",") as (keyof typeof parts)[]) await parts[name](); } finally { site.stop(); }
  say(`${clock()} ${failed ? `실패 ${failed}개` : "모두 통과"} (부하 ${load()})`);
  process.exit(failed ? 1 : 0);
}
