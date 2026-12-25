// 서버를 통째로 띄워 browser 도구와 사이트 로그인을 처음부터 끝까지 돌려 본다. 자동 시험(check.sh)에는 들어 있지 않다.
//   IAMCEO_BROWSER_PATH=… IAMCEO_AGENT_BROWSER_PATH=… bun scripts/browser-server-e2e.ts --only=등록|함께|번호|막힘|고르기|옛앱|주소|첫실행
//
//   가짜 AI 실행 파일(이 파일의 --fake-ai, 진짜 MCP 다리 `iamceo mcp` 를 띄운다)  ← 가짜 core 소켓  ← 진짜 서버 프로세스 ← 이 스크립트(HTTP)
//
// - 서버는 두 가지로 띄운다. 가짜 사이트(127.0.0.1)를 열어야 하는 묶음은 --server(운영 조립 startOpsRuntime 에 allowLocal 을 더하고, 127.0.0.1 을 막는 두 확인만 뺀 것), 주소와 첫 실행 묶음은 진짜 진입점(bin/iamceo.ts serve)이다.
// - 홈, AI 의 자료 폴더, HOME 은 모두 임시 폴더다. 진짜 AI, 대표의 브라우저, 라이브 서버(7878)는 부르지 않는다. 알림이 뜨지 않게 osascript 는 가짜를 앞에 둔다.
// - 끝나면 띄운 것이 남지 않았는지 스스로 본다.
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, connect, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { BrowserToolArgs, Decision, SiteLoginState } from "../shared/types.ts";

const ROOT = join(import.meta.dir, ".."), SELF = import.meta.path;
/** 따로 적지 않은 부름은 지금 판의 앱이 하는 것으로 본다. */
const NOW = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string;

// ---- 가짜 AI: --mcp-config 의 다리를 진짜로 띄우고, 부모가 표준 입력으로 시키는 도구를 부른다 ----
if (process.argv[2] === "--fake-ai") {
  const argv = process.argv.slice(3), at = argv.indexOf("--mcp-config"), out = (v: unknown) => { process.stdout.write(`${JSON.stringify(v)}\n`); };
  const server = JSON.parse(readFileSync(argv[at + 1]!, "utf8")).mcpServers.iamceo as { command: string; args: string[]; env: Record<string, string> };
  const bridge = Bun.spawn([server.command, ...server.args], { env: { ...process.env, ...server.env } as Record<string, string>, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const waits = new Map<number, (v: any) => void>(); let next = 0;
  const lines = async (stream: ReadableStream<Uint8Array>, heard: (line: string) => void) => { let rest = ""; const text = new TextDecoder(); for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) { rest += text.decode(chunk, { stream: true }); let n; while ((n = rest.indexOf("\n")) >= 0) { const line = rest.slice(0, n); rest = rest.slice(n + 1); if (line.trim()) heard(line); } } };
  void lines(bridge.stdout, line => { const m = JSON.parse(line); if (m.id !== undefined && waits.has(m.id)) { waits.get(m.id)!(m); waits.delete(m.id); } else if (m.method) out({ note: m.method }); });
  const rpc = (method: string, params: unknown) => new Promise<any>(done => { const id = ++next; waits.set(id, done); bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); void bridge.stdin.flush(); });
  const hello = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-ai", version: "1" } });
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`); void bridge.stdin.flush();
  out({ ready: hello.result?.serverInfo?.name ?? null });
  void bridge.exited.then(code => out({ gone: code }));
  await lines(Bun.stdin.stream(), line => { const { id, method, params } = JSON.parse(line); void rpc(method, params).then(m => out({ id, result: m.result, error: m.error })); });
  bridge.kill(); process.exit(0);
}

// ---- 서버(가짜 사이트용): 운영 조립에 allowLocal 을 더한다. 이름 미리 풀기와 답이 온 IP 보기는 127.0.0.1 을 막으므로 빼고, 그 둘은 '주소' 묶음이 진짜 진입점으로 본다 ----
if (process.argv[2] === "--server") {
  const [{ startOpsRuntime }, { loadConfig }, { createOrchestrator, ownBrowserParts }] = await Promise.all([import("../bin/iamceo.ts"), import("../server/config.ts"), import("../server/orchestrator.ts")]);
  const runtime = await startOpsRuntime(loadConfig(), { createOrchestrator: ((config: any, store: any, over: any) => createOrchestrator(config, store, { ...over, orchestrator: { ...over?.orchestrator, siteLogin: { ...ownBrowserParts(config, store, { allowLocal: true, allow: undefined, peer: undefined }), allowLocal: true } } })) as any });
  const stop = () => { void runtime.stop().then(() => process.exit(0), () => process.exit(1)); setTimeout(() => process.exit(1), 15_000); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
  console.log(`IAMCEO 서버: ${runtime.server.urls.join(" · ")}`);
  await new Promise(() => {});
}

const { startFakeCore } = await import("../tests/fixtures/core-harness.ts");
const { systemProcesses } = await import("../server/process-tree.ts");
const { ownBrowsers } = await import("../server/site-browser/sweep.ts");
const { ACCOUNT, browserSite, PAGES } = await import("./browser-site.ts");

const only = process.argv.find(a => a.startsWith("--only="))?.slice(7) ?? "", explicit = process.env.IAMCEO_BROWSER_PATH, agentPath = process.env.IAMCEO_AGENT_BROWSER_PATH;
if (!explicit || !agentPath) { console.log("IAMCEO_BROWSER_PATH 와 IAMCEO_AGENT_BROWSER_PATH 로 실행 파일을 주세요"); process.exit(2); }
const wants = (name: string) => !only || only.split(",").includes(name);
let failed = 0, passed = 0;
const t0 = Date.now(), clock = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
const short = (v: unknown, n = 1_500) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? `${s.slice(0, n)}…(${s.length})` : s; };
const check = (name: string, ok: boolean, more: unknown = "") => { if (ok) passed++; else failed++; console.log(clock(), ok ? "통과" : "실패", name, ok ? "" : short(more)); };
const note = (name: string, value: unknown) => console.log(clock(), "기록", name, short(value, 4_000));
const load = () => Bun.spawnSync(["/usr/sbin/sysctl", "-n", "vm.loadavg"]).stdout.toString().trim();
const runOf = (dir: string) => join(tmpdir(), `iamceo-ab-${new Bun.CryptoHasher("sha256").update(dir).digest("hex").slice(0, 12)}`);
const at = (text: string, name: string): string => { const line = text.split("\n").find(l => l.includes(name) && /\[e\d+\]/.test(l)) ?? "", before = line.slice(0, line.indexOf(name)), refs = [...before.matchAll(/\[(e\d+)\]/g)]; return refs.at(-1)?.[1] ?? /\[(e\d+)\]/.exec(line)?.[1] ?? ""; };
async function until<T>(what: string, read: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 30_000, every = 150): Promise<T> { for (const end = Date.now() + ms;;) { const v = await read(); if (v) return v; if (Date.now() > end) throw new Error(`기다리다 끝남(${ms}ms): ${what}`); await Bun.sleep(every); } }
const files = (dir: string, depth = 9): string[] => { try { return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() && depth ? files(join(dir, e.name), depth - 1) : [join(dir, e.name)]); } catch { return []; } };
const holds = (path: string, needle: string) => { try { return readFileSync(path).includes(needle); } catch { return false; } };

/** 직원마다 다른 화면을 주는 가짜 사이트. */
function manySite() {
  const hits: string[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 120, async fetch(req) {
    const url = new URL(req.url), n = url.searchParams.get("n") ?? "0"; hits.push(url.pathname + url.search);
    const page = (body: string) => new Response(`<!doctype html><html lang=ko><meta charset=utf-8><title>방 ${n}</title><body>${body}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.pathname === "/dl") return new Response(`나는 ${n}번 파일\n`.repeat(200), { headers: { "content-type": "text/csv", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent("같은 이름.csv")}` } });
    if (url.pathname === "/slow") { await Bun.sleep(Number(url.searchParams.get("ms") ?? 5_000)); return page(`<h1>늦은 방 ${n}번</h1><p>글 하나</p><p>글 둘</p>`); }
    if (url.pathname === "/buy") return page(`<h1>주문 ${n}번</h1><p>글</p><button onclick="navigator.sendBeacon('/ordered?n=${n}');setTimeout(()=>{const t=Date.now();while(Date.now()-t<60000);},${url.searchParams.get("ms") ?? 0})">주문하기</button><p id=o></p>`);
    if (url.pathname === "/stuck") return page(`<h1>멈출 방 ${n}번</h1><p>글</p><button onclick="const t=Date.now();while(Date.now()-t<${Number(url.searchParams.get("ms") ?? 60_000)});o.textContent='풀림'">멈추기</button><p id=o></p>`);
    return page(`<h1>방 ${n}번</h1><p>표식-${n}-끝</p><p id=c></p><button onclick="o.textContent='눌림 ${n}번'">누르기 ${n}</button><button onclick="o.textContent=confirm('${n}번을 지울까요?')?'지움 ${n}번':'그만둠 ${n}번'">지우기 ${n}</button><a href="/dl?n=${n}">받기 ${n}</a><label>메모 <input name=m></label><p id=o></p>`);
  } });
  return { base: `http://127.0.0.1:${server.port}`, port: server.port, hits, stop: () => { void server.stop(true); } };
}

interface Ai { proc: Bun.Subprocess<"pipe", "pipe", "ignore">; memberId: string; server: string | null; notes: string[]; ask(method: string, params: unknown): Promise<any>; tools(): Promise<{ name: string; description: string; inputSchema: any }[]>; use(name: string, args: unknown): Promise<{ text: string; isError: boolean; ms: number }> }
type Turn = { memberId: string; prompt: string; ai: Ai; say(text: string): void };
type Reply = { status: number; body: any; text: string };
interface Boot { real?: boolean; writer?: boolean; env?: Record<string, string>; bare?: boolean; browser?: string | null; agent?: string | null }

async function world(boot: Boot = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-e2e-"))), home = join(base, "home"), user = join(base, "user"), fakes = join(base, "bin"), claudeHome = join(user, ".claude"), sock = realpathSync(mkdtempSync("/private/tmp/ie2e-")), work = join(base, "work");
  for (const dir of [home, user, fakes, claudeHome, work, join(user, ".codex"), join(user, ".gemini")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ accessCode: "code", hosts: ["127.0.0.1"], keepAwake: false, pushRelay: false }), { mode: 0o600 });
  const tool = (name: string, body: string) => { writeFileSync(join(fakes, name), `#!/bin/sh\n${body}\n`); chmodSync(join(fakes, name), 0o755); return join(fakes, name); };
  tool("osascript", `echo osascript >> ${JSON.stringify(join(base, "osascript.log"))}\nexit 0`);
  const claude = tool("claude", `case "$1" in --version) echo "2.1.330 (Claude Code)"; exit 0;; auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0;; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(SELF)} --fake-ai "$@"`);
  // 턴에 할 일: 직원마다 글을 보고 고른다. 없으면 아무것도 하지 않는다.
  const jobs: { memberId: string; when: (prompt: string) => boolean; run: (turn: Turn) => Promise<void> }[] = [], prompts: { memberId: string; prompt: string }[] = [], ais = new Map<string, Ai>();
  const core = await startFakeCore({ claudeHome, contextHome: home, geminiHome: join(user, ".gemini"), socketPath: join(sock, "in.sock"), onTurn: async ({ prompt, memberId, terminal, say }) => {
    prompts.push({ memberId: memberId!, prompt });
    const i = jobs.findIndex(job => job.memberId === memberId && job.when(prompt));
    if (i < 0) { say("알겠다"); return true; }
    const [job] = jobs.splice(i, 1), ai = await until("가짜 AI 준비", () => ais.get(terminal.address)?.server ? ais.get(terminal.address) : null, 60_000, 50);
    await job!.run({ memberId: memberId!, prompt, ai: ai!, say });
    return true;
  } });
  // 앞의 소켓: 가짜 core 가 답한 터미널에 진짜 프로세스를 붙이고 그 pid 를 준다(지어낸 pid 를 서버가 정리하려 들면 남의 프로세스를 건드릴 수 있다).
  const spawnAi = (terminal: any, params: any): Ai => {
    const proc = Bun.spawn(params.argv, { cwd: params.cwd, env: { PATH: process.env.PATH!, HOME: user, TMPDIR: tmpdir(), ...params.env }, stdin: "pipe", stdout: "pipe", stderr: "ignore" }), waits = new Map<number, (v: any) => void>(); let next = 0;
    const ai: Ai = { proc, memberId: params.labels["iamceo.member"], server: null, notes: [],
      ask: (method, p) => new Promise((done, no) => { const id = ++next; waits.set(id, m => m.error ? no(new Error(JSON.stringify(m.error))) : done(m.result)); proc.stdin.write(`${JSON.stringify({ id, method, params: p })}\n`); void proc.stdin.flush(); }),
      tools: async () => (await ai.ask("tools/list", {})).tools,
      use: async (name, args) => { const from = performance.now(), r = await ai.ask("tools/call", { name, arguments: args }); return { text: (r.content ?? []).map((c: any) => c.text ?? "").join("\n"), isError: !!r.isError, ms: Math.round(performance.now() - from) }; } };
    void (async () => { let rest = ""; const text = new TextDecoder(); for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) { rest += text.decode(chunk, { stream: true }); let n; while ((n = rest.indexOf("\n")) >= 0) { const m = JSON.parse(rest.slice(0, n)); rest = rest.slice(n + 1); if ("ready" in m) ai.server = m.ready; else if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); } else ai.notes.push(JSON.stringify(m)); } } })();
    ais.set(terminal.address, ai);
    return ai;
  };
  const pidOf = (t: any) => { const ai = t && ais.get(t.address); return ai ? { ...t, pid: ai.proc.pid } : t; };
  const front: Server = createServer(socket => { socket.on("error", () => {}); let rest = ""; socket.setEncoding("utf8"); socket.on("data", chunk => { rest += chunk; let n; while ((n = rest.indexOf("\n")) >= 0) { const line = rest.slice(0, n); rest = rest.slice(n + 1); const call = JSON.parse(line), back = connect(core.socketPath); let got = ""; back.setEncoding("utf8"); back.on("error", () => socket.destroy()); back.on("connect", () => back.write(`${line}\n`)); back.on("data", more => { got += more; if (!got.includes("\n")) return; back.destroy(); const m = JSON.parse(got);
    if (call.method === "terminal.run" && m.result?.state === "live") spawnAi(m.result, call.params);
    if (call.method === "terminal.kill") ais.get(call.params.terminal)?.proc.kill();
    if (m.result?.terminals) m.result.terminals = m.result.terminals.map(pidOf); else if (m.result?.address) m.result = pidOf(m.result);
    socket.write(`${JSON.stringify(m)}\n`); }); } }); });
  await new Promise<void>(done => front.listen(join(sock, "c.sock"), done));

  // 다시 켜도 같은 포트라야 떠 있던 직원의 도구가 이어진다(운영도 포트가 정해져 있다). 비어 있는 것을 하나 고른다.
  const spare = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") }), port = String(spare.port); await spare.stop(true);
  const env: Record<string, string> = { HOME: user, PATH: `${fakes}:/usr/bin:/bin:/usr/sbin:/sbin`, IAMCEO_HOME: home, IAMCEO_PORT: port, IAMCEO_CORE_SOCKET: join(sock, "c.sock"), IAMCEO_CORE_BIN: "/usr/bin/false", IAMCEO_CLAUDE_BIN: claude, IAMCEO_CODEX_BIN: "/usr/bin/false", IAMCEO_GEMINI_BIN: "/usr/bin/false",
    ...(boot.bare ? {} : { TMPDIR: tmpdir(), USER: process.env.USER ?? "user", LANG: "ko_KR.UTF-8" }), ...(boot.writer ? { IAMCEO_LOG_WRITER: "1" } : {}), ...(boot.browser === null ? {} : { IAMCEO_BROWSER_PATH: boot.browser ?? explicit! }), ...(boot.agent === null ? {} : { IAMCEO_AGENT_BROWSER_PATH: boot.agent ?? agentPath! }), ...boot.env };
  let server: Bun.Subprocess | null = null, url = "", log = join(base, "server.out"); const pids: number[] = [];
  const start = async () => {
    writeFileSync(log, "", { flag: "a" }); const seen = statSync(log).size, serverLog = join(home, "logs/server.log"), before = existsSync(serverLog) ? statSync(serverLog).size : 0;
    server = Bun.spawn(boot.real ? [process.execPath, join(ROOT, "bin/iamceo.ts"), "serve"] : [process.execPath, SELF, "--server"], { cwd: boot.real ? user : ROOT, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    pids.push(server.pid);
    for (const s of [server.stdout, server.stderr]) void (async () => { for await (const c of s as unknown as AsyncIterable<Uint8Array>) appendFileSync(log, c); })();
    const text = () => readFileSync(log).subarray(seen).toString() + (existsSync(serverLog) ? readFileSync(serverLog).subarray(before).toString() : "");
    url = await until("서버 주소", () => { if (server!.exitCode !== null) throw new Error(`서버가 끝남(${server!.exitCode}): ${text().slice(-2_000)}`); return /(?:IAMCEO 서버|IAMCEO server): (http:\/\/127\.0\.0\.1:\d+)/.exec(text())?.[1]; }, 90_000);
    if (new URL(url).port === "7878") throw new Error("7878 은 쓰지 않는다");
    await until("준비", async () => (await api("/api/bootstrap").catch(() => null))?.status === 200, 30_000);
  };
  const logs = () => (existsSync(log) ? readFileSync(log, "utf8") : "") + ["server.log", "server.err.log"].map(n => { try { return readFileSync(join(home, "logs", n), "utf8"); } catch { return ""; } }).join("");
  const headers = (app = NOW): Record<string, string> => ({ Authorization: "Bearer code", ...(app ? { "X-IAMCEO-App-Version": app, "X-IAMCEO-App-Build": "1", "X-IAMCEO-App-Platform": "ios", "X-IAMCEO-Api-Level": "1" } : {}) });
  const api = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST", app?: string): Promise<Reply> => { const r = await fetch(url + path, { method, headers: { ...headers(app), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch {} return { status: r.status, body: json, text }; };
  const must = async (path: string, body?: unknown, method?: string) => { const r = await api(path, body, method); if (r.status >= 300) throw new Error(`${path} ${r.status} ${r.text.slice(0, 500)}`); return r.body; };
  const submit = async (id: string, head: unknown, secret: string): Promise<Reply> => { const r = await fetch(`${url}/api/site-logins/${id}/submit`, { method: "POST", headers: { ...headers(), "Content-Type": "application/octet-stream" }, body: new Blob([`${JSON.stringify(head)}\n`, secret]) }), text = await r.text(); return { status: r.status, body: JSON.parse(text), text }; };
  const project = async (name: string, git: boolean) => {
    const cwd = join(work, name); mkdirSync(cwd, { recursive: true });
    if (git) for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first"]]) Bun.spawnSync(["/usr/bin/git", ...args], { cwd, env: { PATH: "/usr/bin:/bin", HOME: user } });
    return (await must("/api/projects", { name, cwd, trustFolder: true, chiefCli: "claude", secretaryCli: "claude" })) as { id: string };
  };
  const member = async (projectId: string, name: string) => { const m = await must(`/api/projects/${projectId}/members`, { name, cli: "claude" }); return (m.member ?? m) as { id: string; name: string }; };
  /** 다음에 이런 글을 받으면 할 일. 그 일이 끝나면 풀린다. */
  const when = <T>(memberId: string, like: (prompt: string) => boolean, run: (turn: Turn) => Promise<T>) => new Promise<T>((done, no) => { jobs.push({ memberId, when: like, run: turn => run(turn).then(done, no) }); });
  let words = 0;
  /** 직원에게 글을 보내 일을 시킨다(진짜 턴). */
  const order = async <T>(projectId: string, memberId: string, run: (turn: Turn) => Promise<T>): Promise<T> => { const mark = `시험 지시 ${++words}번.`, done = when(memberId, p => p.includes(mark), run); done.catch(() => undefined); await must(`/api/projects/${projectId}/messages`, { id: crypto.randomUUID(), text: `${mark} 웹 일을 한다`, targetMemberId: memberId }); return Promise.race([done, Bun.sleep(170_000).then(() => { throw new Error(`턴이 오지 않음: ${mark}`); })]); };
  const state = (projectId: string) => must(`/api/projects/${projectId}/state`);
  const card = async (projectId: string): Promise<Decision | undefined> => (await state(projectId)).decisions.find((d: Decision) => d.status === "open" && d.siteLogin);
  const look = async (id: string) => (await must(`/api/site-logins/${id}`)) as SiteLoginState;
  const stop = async () => { if (!server) return 0; const from = Date.now(), one = server; one.kill("SIGTERM"); await Promise.race([one.exited, Bun.sleep(20_000)]); if (one.exitCode === null && one.signalCode === null) one.kill("SIGKILL"); await one.exited; server = null; return Date.now() - from; };
  const chrome = async () => ownBrowsers(systemProcesses, [join(home, "browser"), (boot.browser ?? explicit!).split(".app/")[0]! + ".app"], join(home, "browser/profile"));
  const close = async () => {
    const took = await stop().catch(() => -1); for (const ai of ais.values()) { try { ai.proc.kill(); } catch {} }
    front.close(); await core.stop(); await Bun.sleep(300);
    const left = await chrome(); check(`치움: 서버를 끄면(${took}ms) 브라우저가 남지 않는다`, left.length === 0, left);
    const run = runOf(join(home, "browser")), ends = Bun.spawnSync(["/bin/ps", "-Ao", "pid,command"]).stdout.toString().split("\n").filter(l => l.includes(base) || l.includes(run.slice(run.lastIndexOf("/"))));
    check("치움: 이 시험의 폴더를 쓰는 프로세스가 없다", ends.length === 0, ends);
    if (process.argv.includes("--keep")) { note("남겨 둔 폴더", base); return; }
    rmSync(base, { recursive: true, force: true }); rmSync(sock, { recursive: true, force: true }); for (const one of [run, run.replace(tmpdir(), "/tmp")]) rmSync(one, { recursive: true, force: true }); // 빈 환경의 서버는 TMPDIR 이 없어 /tmp 에 둔다.
  };
  await start();
  return { base, home, user, work, core, ais, prompts, get url() { return url; }, get pid() { return server?.pid ?? 0; }, api, must, submit, project, member, when, order, state, card, look, start, stop, close, chrome, logs, env };
}
type World = Awaited<ReturnType<typeof world>>;
const group = async (name: string, boot: Boot, run: (w: World) => Promise<void>) => {
  if (!wants(name)) return;
  console.log(`\n== ${name} (부하 ${load()})`);
  let w: World | null = null;
  try { w = await world(boot); await run(w); } catch (error) { check(`${name}: 끝까지`, false, (error as Error).stack?.slice(0, 900)); if (w) note("서버 기록 끝", w.logs().slice(-2_500)); }
  finally { await w?.close().catch(e => check("치움", false, String(e))); }
};
const web = (turn: Turn, args: BrowserToolArgs) => turn.ai.use("browser", args);
/** 카드에 아이디와 비밀번호를 넣고 끝날 때까지. */
async function signIn(w: World, id: string, password = ACCOUNT.password): Promise<SiteLoginState> {
  const s = await w.look(id), r = await w.submit(id, { attempt: s.attempt, origin: s.origin, kind: "password", id: ACCOUNT.id, confirmNew: true }, password);
  if (r.status !== 202) throw new Error(`submit ${r.status} ${r.text}`);
  return until("로그인 결과", async () => { const now = await w.look(id); return now.phase !== "sending" && now.phase !== "checking" && now; }, 40_000);
}

// ==== 1) 도구 등록부터 이어서 하기까지 ====
await group("등록", {}, async w => {
  const site = browserSite();
  try {
    const p = await w.project("가게", true), lead = await w.member(p.id, "자료 팀장");
    const caps = (await w.must("/api/capabilities")).capabilities; check("등록: 능력 값 셋이 켜져 있다", caps.siteLogin && caps.siteLoginView && caps.webBrowserChoice, caps);
    let from = Date.now();
    await w.order(p.id, lead.id, async turn => {
      const tools = await turn.ai.tools(), names = tools.map(t => t.name), browser = tools.find(t => t.name === "browser");
      check(`등록: 진짜 MCP 다리(${turn.ai.server})로 browser·site_login 이 등록된다`, names.includes("browser") && names.includes("site_login"), names);
      note("도구 수, browser 정의의 글자 수(설명+칸)", [names.length, browser?.description.length, JSON.stringify(browser?.inputSchema).length]);
      const seen = await web(turn, { action: "open", url: `${site.base}/data` });
      check(`등록: 진짜 서버가 브라우저를 켜고 막힌 화면을 알려 준다(${seen.ms}ms)`, seen.text.includes("로그인 화면이다"), seen.text);
      const said = await turn.ai.use("site_login", { login_url: `${site.base}/login`, return_url: `${site.base}/data`, reason: "거래 자료 내려받기" });
      check(`등록: 카드를 올렸다고 답한다(${said.ms}ms)`, said.text.includes("로그인 카드를 올렸다"), said.text); turn.say("기다린다");
    });
    note("보낸 때부터 첫 턴이 끝난 때까지 ms", Date.now() - from);
    const card = await until("카드", () => w.card(p.id)), all = await w.state(p.id);
    const chat = all.messages.find((m: any) => m.decisionId === card.id); check("등록: 비서가 대화에서 카드를 알린다", !!chat, all.messages.slice(-3));
    const s = await w.look(card.id); check("등록: 카드의 상태(칸 둘, 처음 보는 곳)", s.phase === "ready" && s.fields.id && s.fields.password && s.newSite === true, s);
    const plain = await w.submit(card.id, { attempt: s.attempt, origin: s.origin, kind: "password", id: ACCOUNT.id }, ACCOUNT.password); check("등록: 처음 보는 곳은 주소를 확인해야 넣는다", plain.status === 409 && plain.body.code === "site_login_confirm_new", plain);
    const wrong = await signIn(w, card.id, "틀린-비밀번호-1"); check("등록: 틀리면 까닭이 온다", wrong.phase === "ready" && wrong.reason === "wrong" && wrong.wrong === 1, wrong);
    // 직원이 깨어나 이어서 한다.
    const resumed = w.when(lead.id, q => q.includes("[시스템]") && q.includes("로그인"), async turn => {
      const data = await web(turn, { action: "open", url: `${site.base}/data` }); check(`등록: 깨어난 직원이 로그인된 화면을 읽는다(${data.ms}ms)`, data.text.includes("겨울 정산 | 1,204,500 | 완료"), data.text);
      const got = await web(turn, { action: "click", n: at(data.text, "거래 내역 내려받기") }); check(`등록: 파일을 받는다(${got.ms}ms)`, got.text.includes("내려받음"), got.text);
      return { prompt: turn.prompt, path: /내려받음: (.+) \([^()]*\)/.exec(got.text)?.[1] ?? "" };
    });
    from = Date.now();
    const done = await signIn(w, card.id); check(`등록: API 로 답하면 로그인된다(${Date.now() - from}ms)`, done.phase === "done", done);
    const back = await resumed; note("깨운 글", back.prompt.slice(0, 400)); note("로그인부터 이어서 끝낼 때까지 ms", Date.now() - from);
    const cwd = w.core.runs().findLast(r => r.memberId === lead.id)!.cwd; check("등록: 받은 파일이 그 직원의 작업 폴더에 있다", back.path.startsWith(".iamceo/work/") && readFileSync(join(cwd, back.path), "utf8").startsWith("날짜,금액"), [cwd, back.path]);
    const after = (await w.state(p.id)).decisions.find((d: any) => d.id === card.id); check("등록: 결재가 끝났고 카드도 끝났다", after?.status !== "open" && after?.siteLogin?.state === "done", after);
    // 비밀번호가 어디에도 없다(브라우저 프로필까지).
    const leaks = files(w.base).filter(f => holds(f, ACCOUNT.password)); check(`등록: 비밀번호가 어느 파일에도 없다(${files(w.base).length}개 봄)`, leaks.length === 0, leaks);
    const ids = files(w.base).filter(f => holds(f, ACCOUNT.id)); check("등록: 아이디가 어느 파일에도 없다", ids.length === 0, ids);
    // 비서와 그 밖의 도구 목록.
    for (const [address, ai] of w.ais) { const names = (await ai.tools()).map(t => t.name), kind = all.members?.find((m: any) => m.id === ai.memberId)?.kind; if (kind === "secretary") check("등록: 비서에게는 browser 가 없다", !names.includes("browser") && !names.includes("site_login"), names); note(`도구 ${address} ${kind}`, names.length); }
    // 서버를 다시 켜도 로그인이 이어진다.
    const took = await w.stop(); await w.start(); note("서버를 끄는 데 ms", took);
    const again = await w.order(p.id, lead.id, turn => web(turn, { action: "open", url: `${site.base}/data` })); check(`등록: 서버를 다시 켜도 로그인이 남는다(${again.ms}ms)`, again.text.includes("1,204,500"), again.text);
    note("다시 켠 뒤 직원의 프로세스 수", [...w.ais.values()].filter(a => a.memberId === lead.id).length);
    note("osascript 부름", existsSync(join(w.base, "osascript.log")) ? readFileSync(join(w.base, "osascript.log"), "utf8").split("\n").length - 1 : 0);
  } finally { site.stop(); }
});

// ==== 2) 여럿이 함께 ====
await group("함께", {}, async w => {
  const many = manySite();
  try {
    await w.must("/api/settings", { maxConcurrentTurns: 8 }, "PUT");
    const a = await w.project("가", true), b = await w.project("나", false), crew: { p: string; id: string; n: number }[] = [];
    for (let n = 1; n <= 4; n++) crew.push({ p: a.id, id: (await w.member(a.id, `가 ${n}`)).id, n });
    for (let n = 5; n <= 6; n++) crew.push({ p: b.id, id: (await w.member(b.id, `나 ${n}`)).id, n });
    // 모두 준비될 때까지 붙잡았다가 한꺼번에 시작한다.
    let ready = 0, late = 0, again = 0, go = () => {}; const gate = new Promise<void>(done => { go = done; });
    const results = await Promise.all(crew.map(({ p, id, n }) => w.order(p, id, async turn => {
      if (++ready === crew.length) go(); await Promise.race([gate, Bun.sleep(30_000).then(() => { late++; })]);
      const out: { what: string; text: string; ms: number; isError: boolean }[] = [], add = async (what: string, args: BrowserToolArgs) => { const r = await web(turn, args); out.push({ what, ...r }); return r; };
      const one = await add("열기", { action: "open", url: `${many.base}/room?n=${n}` });
      // 번호가 없어졌다고 하면 시키는 대로 다시 읽고 한다(20번까지). 몇 번이나 다시 읽었는지 센다.
      let text = one.text; const press = async (what: string, name: string, more: Partial<BrowserToolArgs>) => { for (let i = 0; ; i++) { const r = await web(turn, { action: "click", n: at(text, name), ...more }); if (!r.text.includes("없어졌다") || i === 20) { out.push({ what, ...r }); return r; } again++; text = (await web(turn, { action: "read", from: 0 })).text; } };
      await press("누르기", `누르기 ${n}`, {});
      await press("되묻기", `지우기 ${n}`, n % 2 ? { accept: true } : {});
      await press("쓰기", "메모", { action: "type", text: `내 글 ${n}` });
      const got = await press("받기", `받기 ${n}`, {});
      const last = await add("다시 읽기", { action: "read", from: 0 });
      return { n, id, out, path: /내려받음: (.+) \([^()]*\)/.exec(got.text)?.[1] ?? "", last: last.text };
    })));
    check(`함께: 여섯이 함께 시작했다(준비 ${ready})`, ready === crew.length && !late, [ready, late]);
    for (const r of results) {
      const others = crew.map(c => c.n).filter(n => n !== r.n), all = r.out.map(o => o.text).join("\n"), mixed = others.filter(n => all.includes(`표식-${n}-끝`) || all.includes(`눌림 ${n}번`) || all.includes(`${n}번을 지울까요`) || all.includes(`내 글 ${n}`));
      check(`함께: ${r.n}번의 화면에 남의 것이 섞이지 않는다`, !mixed.length && r.out.every(o => !o.isError) && r.last.includes(`표식-${r.n}-끝`) && r.last.includes(`내 글 ${r.n}`), [mixed, r.out.map(o => [o.what, o.isError, o.text.slice(0, 200)])]);
      const asked = r.out[2]!.text; check(`함께: ${r.n}번의 되묻는 창은 제 답으로(${r.n % 2 ? "예" : "아니요"})`, asked.includes(`${r.n}번을 지울까요`) && asked.includes(r.n % 2 ? `지움 ${r.n}번` : `그만둠 ${r.n}번`), asked);
      const cwd = w.core.runs().findLast(x => x.memberId === r.id)!.cwd, body = existsSync(join(cwd, r.path)) && r.path ? readFileSync(join(cwd, r.path), "utf8") : ""; check(`함께: ${r.n}번이 받은 파일은 제 것이다`, body.startsWith(`나는 ${r.n}번 파일`), [cwd, r.path, body.slice(0, 40)]);
    }
    note("번호가 없어져 다시 읽은 횟수(여섯이 넷씩 누른 24번 가운데)", again);
    const cwds = new Set(results.map(r => w.core.runs().findLast(x => x.memberId === r.id)!.cwd)); note("작업 폴더 수(나 프로젝트의 둘은 같은 폴더)", cwds.size);
    const five = results.find(r => r.n === 5)!, six = results.find(r => r.n === 6)!; check("함께: 같은 폴더를 쓰는 둘이 같은 이름의 파일을 받아도 이름이 갈린다", five.path !== six.path, [five.path, six.path]);
    note("동작마다 ms(여섯이 한꺼번에)", Object.fromEntries(["열기", "누르기", "되묻기", "쓰기", "받기", "다시 읽기"].map(k => [k, results.map(r => r.out.find(o => o.what === k)!.ms)])));
    const pids = await w.chrome(); note("그때의 브라우저 프로세스 수", pids.length);
  } finally { many.stop(); }
});

// ==== 2-1) 몇 명부터 번호가 사라지는가: 저마다 읽고 1.5~3초 생각하고 누르기를 8번(부르는 때가 서로 어긋나게) ====
await group("번호", {}, async w => {
  const many = manySite();
  try {
    await w.must("/api/settings", { maxConcurrentTurns: 8 }, "PUT");
    const p = await w.project("가", false), crew: string[] = []; for (let n = 1; n <= 6; n++) crew.push((await w.member(p.id, `팀장 ${n}`)).id);
    for (const count of [4, 5, 6, 4]) {
      const from = Date.now(), all = await Promise.all(crew.slice(0, count).map((id, i) => w.order(p.id, id, async t => { let ok = 0, gone = 0, other = 0, ms = 0; await Bun.sleep(i * 700); await web(t, { action: "open", url: `${many.base}/room?n=${i + 1}` }); for (let k = 0; k < 8; k++) { const seen = await web(t, { action: "read", from: 0 }); ms += seen.ms; await Bun.sleep(1_500 + (k * 7 + i * 3) % 5 * 370); const hit = await web(t, { action: "click", n: at(seen.text, `누르기 ${i + 1}`) }); ms += hit.ms; if (hit.text.includes("없어졌다")) gone++; else if (hit.isError) other++; else ok++; await Bun.sleep(1_200 + (k * 3 + i * 2) % 5 * 290); } return { ok, gone, other, ms }; })));
      const gone = all.reduce((n, r) => n + r.gone, 0); note(`함께 일하는 ${count}명: 저마다 {누름 됨, 번호 없어짐, 다른 오류, 도구에 쓴 ms}, 모두 끝난 ms`, [all, Date.now() - from]);
      check(`번호: ${count}명이 함께 읽고 누를 때 번호가 사라지지 않는다(${gone}/${count * 8})`, gone === 0);
      for (const id of crew) await w.order(p.id, id, t => web(t, { action: "close" }));
    }
  } finally { many.stop(); }
});

// ==== 2-2) 오래 걸리는 팀장 ====
await group("막힘", {}, async w => {
  const many = manySite();
  try {
    await w.must("/api/settings", { maxConcurrentTurns: 8 }, "PUT"); // 처음 값 4 면 다섯째 턴이 시작하지 않아 브라우저의 자리(4)를 볼 수 없다.
    const p = await w.project("가", false), q = await w.project("나", false), slow: string[] = []; for (let n = 1; n <= 4; n++) slow.push((await w.member(p.id, `느림 ${n}`)).id);
    const quick = (await w.member(q.id, "빠름")).id;
    const calm = await w.order(q.id, quick, async t => { const r: number[] = []; await web(t, { action: "open", url: `${many.base}/room?n=9` }); for (let i = 0; i < 6; i++) r.push((await web(t, { action: "open", url: `${many.base}/room?n=9` })).ms); return r; });
    note("혼자일 때 열기 ms", calm);
    const shut = (all: { p: string; id: string }[]) => Promise.all(all.map(({ p, id }) => w.order(p, id, t => t.ai.use("browser", { action: "close" }))));
    const crew = slow.map(id => ({ p: p.id, id })), nine = { action: "open", url: `${many.base}/room?n=9` } as const;
    for (const count of [1, 4]) {
      let started = 0;
      const stuck = crew.slice(0, count).map(({ id }, i) => w.order(p.id, id, async t => { const one = await web(t, { action: "open", url: `${many.base}/stuck?n=${i + 1}&ms=60000` }); started++; const from = Date.now(), r = await web(t, { action: "click", n: at(one.text, "멈추기") }); return { ...r, from }; }));
      await until("멈춘 화면", () => started === count, 60_000); await Bun.sleep(1_500);
      const mine = await w.order(q.id, quick, async t => { const from = Date.now(), r: { ms: number; ok: boolean; text: string }[] = []; for (let i = 0; i < 4; i++) { const one = await web(t, nine); r.push({ ms: one.ms, ok: one.text.includes("표식-9-끝"), text: one.text.slice(0, 160) }); } return { from, r }; });
      const ends = await Promise.all(stuck); note(`멈춘 ${count}명이 받은 답`, ends.map(e => [e.ms, e.isError, e.text.slice(0, 160)]));
      note(`멈춘 ${count}명: 다섯째가 시작한 때(첫 멈춤에서 ms), 열기마다 [ms, 됨]`, [mine.from - ends[0]!.from, mine.r.map(r => [r.ms, r.ok])]);
      check(`막힘: 화면이 멈춘 팀장 ${count}명이 있어도 다른 프로젝트의 팀장은 6초 안에 한다`, mine.r.every(r => r.ok && r.ms < 6_000), mine.r);
      await shut(crew.slice(0, count));
    }
    // 12초 걸리는 사이트를 넷이 여는 동안의 다섯째.
    let going = 0; const lazy = crew.map(({ id }, i) => w.order(p.id, id, t => { going++; return web(t, { action: "open", url: `${many.base}/slow?n=${i + 1}&ms=12000` }); }));
    await until("느린 화면", () => going === 4, 60_000); await Bun.sleep(800);
    const mine = await w.order(q.id, quick, t => web(t, nine)); note("12초 걸리는 사이트를 넷이 여는 동안 다섯째의 열기", [mine.ms, mine.isError, mine.text.slice(0, 200)]); check("막힘: 느린 사이트를 넷이 여는 동안에도 다섯째가 6초 안에 한다", !mine.isError && mine.ms < 6_000, [mine.ms, mine.text.slice(0, 200)]);
    note("느린 넷의 답", (await Promise.all(lazy)).map(r => [r.ms, r.isError, r.text.includes("늦은 방")]));
    // 누른 것은 사이트에 닿았는데 화면이 멈췄을 때, 직원에게 무엇이라고 하는가(또 누르면 두 번 산다). 그 뒤 다시 여는 데 얼마나 걸리는가.
    for (const ms of [0, 0, 100, 1500]) {
      const from = many.hits.length, r = await w.order(q.id, quick, async t => { await web(t, { action: "close" }); const one = await web(t, { action: "open", url: `${many.base}/buy?n=${ms}&ms=${ms}` }), hit = await web(t, { action: "click", n: at(one.text, "주문하기") }), more: unknown[] = []; for (let i = 0; i < 3; i++) { const next = await web(t, nine); more.push([next.ms, next.isError, next.text.slice(0, 90)]); if (!next.isError) break; } return { hit, more }; });
      const sent = many.hits.slice(from).filter(h => h.startsWith("/ordered")).length; note(`주문이 간 뒤 ${ms}ms 만에 멈춘 화면`, { 사이트가_받은_주문: sent, 답: r.hit, 다시_열기: r.more });
      check(`막힘: 주문이 갔으면 이미 됐을 수 있다고 알린다(${ms}ms 뒤 멈춤)`, sent === 0 || !r.hit.isError || r.hit.text.includes("됐을 수 있다"), r.hit);
    }
  } finally { many.stop(); }
});

// ==== 3) 브라우저 바꾸기와 지우기 ====
await group("고르기", {}, async w => {
  const site = browserSite(), many = manySite();
  const choose = (webBrowser: unknown) => w.api("/api/settings", { webBrowser }, "PUT");
  try {
    const p = await w.project("가", true), lead = await w.member(p.id, "자료 팀장"), other = await w.member(p.id, "둘째 팀장");
    const info = await w.must("/api/site-browser"); check("고르기: 처음 값은 IAMCEO 브라우저이고 남은 로그인이 없다", info.choice.kind === "own" && info.logins === false, info);
    const tools = (id: string) => w.order(p.id, id, async t => ({ names: (await t.ai.tools()).map(x => x.name), prompt: t.prompt }));
    // 일하는 중에 바꾼다.
    let inside = () => {}; const busy = new Promise<void>(done => { inside = done; });
    const mid = w.order(p.id, lead.id, async t => { const open = web(t, { action: "open", url: `${many.base}/slow?n=1&ms=6000` }); await until("사이트에 닿음", () => many.hits.some(h => h.startsWith("/slow")), 60_000); inside(); const got = await open, next = await web(t, { action: "open", url: `${many.base}/room?n=1` }); return { got, next, names: (await t.ai.tools()).map(x => x.name) }; });
    await busy; let from = Date.now(); const put = await choose({ kind: "custom", name: "내 브라우저" }); note("일하는 중에 바꾸기", [put.status, Date.now() - from]);
    check("고르기: 팀이 웹 일을 하는 중에도 바꿀 수 있다", put.status === 200 && put.body.webBrowser?.name === "내 브라우저", put.text.slice(0, 300));
    const cut = await mid; note("하던 직원이 받은 답(하던 것, 다음 것)", [[cut.got.isError, cut.got.ms, cut.got.text.slice(0, 200)], [cut.next.isError, cut.next.ms, cut.next.text.slice(0, 300)]]); note("그 턴에 다시 읽은 도구 목록에 browser 가 있는가", cut.names.includes("browser"));
    check("고르기: 바꾼 뒤 하던 턴에서 browser 가 IAMCEO 브라우저를 다시 켜지 않는다", cut.next.isError, cut.next.text.slice(0, 300));
    const now = await tools(lead.id); check("고르기: 다음 턴의 도구 목록에는 browser 가 없고 site_login 은 있다", !now.names.includes("browser") && now.names.includes("site_login"), now.names);
    const direct = await w.order(p.id, lead.id, t => web(t, { action: "open", url: `${many.base}/room?n=1` })).catch(e => ({ isError: true, text: String(e), ms: 0 })); check("고르기: 없는 도구를 불러도 열리지 않는다", direct.isError, direct.text);
    // 이름을 적은 브라우저의 카드.
    await w.order(p.id, lead.id, t => t.ai.use("site_login", { login_url: `${site.base}/login`, return_url: `${site.base}/data`, reason: "자료 받기" }));
    const card = await until("카드", () => w.card(p.id)), s = await w.look(card.id); check("고르기: 직접 정한 브라우저의 카드에는 칸이 없다", !s.fields.id && !s.fields.password && s.browser?.kind === "custom" && card.detail.includes("내 브라우저"), [s, card.detail]);
    const hand = await w.submit(card.id, { attempt: s.attempt, origin: s.origin, kind: "password", id: "x", confirmNew: true }, "y"); check("고르기: 값을 보내면 거절", hand.status === 409 && hand.body.code === "site_login_by_hand", hand);
    // 카드가 열린 채 되돌린다.
    from = Date.now(); const back = await choose({ kind: "own" }); check("고르기: 카드가 열려 있어도 되돌릴 수 있다", back.status === 200 && !back.body.webBrowser, back.text.slice(0, 200));
    const redrawn = await until("카드가 칸을 되찾음", async () => { const x = await w.look(card.id); return x.fields.password && x; }, 40_000); note("카드가 다시 그려지기까지 ms", Date.now() - from); check("고르기: 열린 카드가 IAMCEO 브라우저의 칸으로 바뀐다", redrawn.phase === "ready" && !redrawn.browser, redrawn);
    // 화면 보는 중에는 바꾸지도 지우지도 못한다.
    const view = await w.api(`/api/site-logins/${card.id}/view`, { width: 390, height: 700 }); note("화면 보기", [view.status, Object.keys(view.body ?? {})]);
    const held = await choose({ kind: "custom", name: "다른 것" }), wipe = await w.api("/api/site-browser/logins", undefined, "DELETE"); check("고르기: 대표가 화면을 보는 중에는 바꾸기와 지우기가 거절된다", held.status === 409 && held.body.code === "web_browser_busy" && wipe.status === 409 && wipe.body.code === "web_browser_busy", [held, wipe]);
    await w.api(`/api/site-logins/${card.id}`, undefined, "DELETE");
    const woke = w.when(lead.id, q => q.includes("[시스템]") && q.includes("로그인"), t => web(t, { action: "open", url: `${site.base}/data` })), done = await signIn(w, card.id); check("고르기: 되돌린 뒤 카드로 로그인된다", done.phase === "done", done); const read = await woke; check("고르기: 깨어난 직원이 이어서 한다", read.text.includes("1,204,500"), read.text);
    // 모두 지우기: 두 직원이 일하는 중에.
    const dir = join(w.home, "browser"), before = files(join(dir, "profile")).length; const has = await w.must("/api/site-browser"); check("지우기: 남은 로그인이 있다고 한다", has.logins === true, has);
    let mid2 = () => {}; const at2 = new Promise<void>(done => { mid2 = done; }); const hits = many.hits.length;
    const working = w.order(p.id, other.id, async t => { const open = web(t, { action: "open", url: `${many.base}/slow?n=2&ms=5000` }); await until("사이트에 닿음", () => many.hits.slice(hits).some(h => h.startsWith("/slow")), 60_000); mid2(); const got = await open, tries: number[] = []; let next = await web(t, { action: "open", url: `${many.base}/room?n=2` }); tries.push(next.ms); while (next.isError && tries.length < 5) { next = await web(t, { action: "open", url: `${many.base}/room?n=2` }); tries.push(next.ms); } return { got, next, tries }; });
    await at2; from = Date.now(); const cleared = await w.api("/api/site-browser/logins", undefined, "DELETE"), left = existsSync(dir) ? readdirSync(dir) : []; note("지우기", [cleared.status, cleared.body, Date.now() - from]);
    check("지우기: 된다", cleared.status === 200, cleared.text); note("지운 바로 뒤 browser 폴더", left); note("지운 바로 뒤 profile", existsSync(join(dir, "profile")) ? files(join(dir, "profile")).length : "없음");
    const after = await working; note("지울 때 일하던 직원이 받은 답(하던 것, 다음 것)", [[after.got.isError, after.got.text.slice(0, 200)], [after.next.isError, after.tries, after.next.text.slice(0, 120)]]); check("지우기: 일하던 직원도 다시 열면 다시 된다", !after.next.isError && after.next.text.includes("표식-2-끝"), after.next.text);
    const out = await w.order(p.id, lead.id, t => web(t, { action: "open", url: `${site.base}/data` })); check("지우기: 로그인이 풀려 있다", out.text.includes("로그인 화면이다") && !out.text.includes("1,204,500"), out.text);
    // 조용할 때 한 번 더 지우고 무엇이 남는지 본다.
    const again = await w.api("/api/site-browser/logins", undefined, "DELETE"); await Bun.sleep(1_000);
    const rest = files(dir).map(f => relative(dir, f)); note("조용할 때 지운 뒤 browser 폴더에 남은 것", [again.status, again.body, rest]); check("지우기: 프로필 폴더에 남은 파일이 없다", !rest.some(f => f.startsWith("profile")), rest); note("지우기 전 프로필 파일 수", before);
    const traces = files(w.home).filter(f => ["1,204,500", "거래 자료실", "smoke="].some(v => holds(f, v))).map(f => relative(w.home, f)); note("지운 뒤 홈에서 사이트의 글이나 쿠키 이름이 남은 파일", traces);
    // 이름이 틀렸을 때.
    for (const name of ["", "가".repeat(41), "한 줄\n두 줄", "이름`"]) { const r = await choose({ kind: "custom", name }); check(`고르기: 이름 검사 ${JSON.stringify(name).slice(0, 12)}`, r.status === 400 && r.body.code === "web_browser_name", r); }
    // 방금 로그인했던 곳을 지운 뒤 다시 부탁한다.
    const asked = { login_url: `${site.base}/login`, return_url: `${site.base}/data`, reason: "자료 받기" };
    const told = await w.order(p.id, lead.id, async t => { const seen = await web(t, { action: "open", url: `${site.base}/data` }); return [seen.text.split("\n")[0], ...[await t.ai.use("site_login", asked), await t.ai.use("site_login", asked)].map(r => r.text)]; }); note("로그인을 모두 지운 뒤 같은 곳의 site_login(두 번 부름)", told);
    check("지우기: 지운 뒤에는 같은 곳의 로그인 카드를 다시 올릴 수 있다", !!await w.card(p.id), told);
    // 카드 로그인을 넣는 바로 그때(위에서 카드가 오르지 않아도 볼 수 있게 다른 주소로).
    if (!await w.card(p.id)) await w.order(p.id, lead.id, t => t.ai.use("site_login", { login_url: `${site.far}/login`, return_url: `${site.far}/data`, reason: "자료 받기" }));
    const two = await until("카드", () => w.card(p.id)), z = await w.look(two.id), putting = await w.submit(two.id, { attempt: z.attempt, origin: z.origin, kind: "password", id: ACCOUNT.id, confirmNew: true }, "틀린-비밀-2"), race = await choose({ kind: "custom", name: "다른 것" }); check("고르기: 넣는 중에는 바꾸지 못한다", putting.status === 202 && race.status === 409, [putting.status, race]);
  } finally { site.stop(); many.stop(); }
});

// ==== 4) 옛 앱(0.4.0) ====
await group("옛앱", {}, async w => {
  const site = browserSite();
  try {
    const p = await w.project("가", true), lead = await w.member(p.id, "자료 팀장"), old = "0.4.0";
    // 0.4.0 앱의 로그인 화면은 지금 서버와 맞지 않는다. 그 칸과 능력 값을 빼고 보내, 보통 결재로 보이게 한다(server/explain-compat.ts).
    const caps = async (app: string) => { const c = (await w.api("/api/capabilities", undefined, "GET", app)).body.capabilities; return [c.siteLogin, c.siteLoginView, c.webBrowserChoice]; }, able = [await caps(old), await caps(""), await caps(NOW)];
    check("옛앱: 로그인 능력 값 셋이 꺼져 있고, 지금 앱에는 켜져 있다", able.slice(0, 2).flat().every(v => v === false) && able[2]!.every(v => v === true), able);
    await w.order(p.id, lead.id, t => t.ai.use("site_login", { login_url: `${site.base}/login`, return_url: `${site.base}/data`, reason: "자료 받기" })); const card = await until("카드", () => w.card(p.id));
    const seen = async (path: string, app: string) => JSON.stringify((await w.api(path, undefined, "GET", app)).body), paths = [`/api/sync?projectId=${p.id}`, `/api/projects/${p.id}/state`, `/api/decisions/${card.id}`], given = await Promise.all(paths.flatMap(path => [seen(path, old), seen(path, NOW)]));
    check("옛앱: 어느 길로도 로그인 칸이 가지 않고, 지금 앱에는 간다", given.every((text, i) => text.includes(card.id) && text.includes('"siteLogin":{') === (i % 2 === 1)), given.map(text => text.includes('"siteLogin":{')));
    const one = JSON.parse(await seen(paths[2]!, old)); check("옛앱: 보통 결재로 보이고, 앱을 업데이트하면 된다고 적혀 있다", one.title.includes("로그인이 필요해요") && one.detail.includes("업데이트하면") && !one.detail.includes("Aside") && one.textCode !== "card.site_login" && one.options.length === 2, one);
    const answer = (more: object = {}) => w.api(`/api/decisions/${card.id}/answer`, { choice: "done", ...more }, "POST", old), open = () => until("다시 열림", async () => { const d = (await w.api(paths[2]!, undefined, "GET", old)).body as Decision; return d.status === "open" && d.reopenNote ? d : null; }, 40_000);
    const first = await answer(), again = await open(); check("옛앱: 로그인하지 않고 '로그인했어요'를 누르면 다시 열리고 까닭을 말한다", first.status < 300 && /아직 로그인되지 않았어요/.test(again.reopenNote ?? ""), [first.status, again.reopenNote]);
    const twice = await Promise.all([answer(), answer()]); check("옛앱: 잇달아 두 번 눌러도 서버 오류가 아니다", twice.some(r => r.status < 300) && twice.every(r => r.status < 300 || r.status === 409), twice.map(r => [r.status, r.body?.code])); await open();
    const memo = await answer({ note: "메모" }); check("옛앱: 메모는 까닭과 함께 거절한다(비밀번호를 적을 수 있다)", memo.status === 400 && memo.body.code === "site_login_no_note", memo.body);
    // 직접 정한 브라우저로 바꾼 서버에서는 대표의 말을 그대로 믿는다.
    await w.api("/api/settings", { webBrowser: { kind: "custom", name: "내 브라우저" } }, "PUT"); await Bun.sleep(500);
    const byHand = await w.api(`/api/site-logins/${card.id}/view`, { width: 390, height: 700 }, "POST", old); check("옛앱: 직접 정한 브라우저면 화면 보기를 거절한다", byHand.status === 409, byHand.body);
    const last = await answer(), end = await until("끝", async () => { const d = await w.look(card.id).catch(() => null); return d?.phase === "done" && d; }, 20_000).catch(e => String(e)); check("옛앱: 직접 정한 브라우저면 '로그인했어요'로 끝난다", last.status < 300 && typeof end !== "string", [last.status, end]);
  } finally { site.stop(); }
});

// ==== 주소: 진짜 진입점에서 미리 풀기와 답이 온 IP ====
await (async () => {
  if (!wants("주소")) return;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-e2e-app-"))), app = join(dir, "Google Chrome for Testing.app"), bin = join(app, "Contents/MacOS/Google Chrome for Testing");
  try {
    Bun.spawnSync(["/bin/cp", "-c", "-R", explicit.split(".app/")[0]! + ".app", app]);
    Bun.spawnSync(["/bin/mv", bin, `${bin} real`]);
    // 미리 풀 때는 없는 이름이라 지나가고, 브라우저에서는 이 Mac 을 가리킨다(그사이 바뀐 이름의 흉내).
    writeFileSync(bin, `#!/bin/bash\nout=()\nfor a in "$@"; do case "$a" in --host-resolver-rules=*) a="--host-resolver-rules=MAP turned.example.com 127.0.0.1, \${a#--host-resolver-rules=}";; esac; out+=("$a"); done\nexec "$0 real" "\${out[@]}"\n`); chmodSync(bin, 0o755);
    await group("주소", { real: true, bare: true, browser: bin }, async w => {
      const many = manySite();
      try {
        const p = await w.project("가", false), lead = await w.member(p.id, "자료 팀장"), proxy = Bun.spawnSync(["/usr/sbin/scutil", "--proxy"]).stdout.toString(); note("시스템 프록시", /Enable\s*:\s*1/.test(proxy) ? "켜짐(답이 온 IP 는 보지 않는다)" : "꺼짐");
        await w.order(p.id, lead.id, async t => {
          const names = (await t.ai.tools()).map(x => x.name); check("주소: 진짜 진입점(serve)에서도 browser 가 등록된다", names.includes("browser"), names);
          const pub = await web(t, { action: "open", url: "https://example.com/" }); check(`주소: 공개 사이트를 읽는다(${pub.ms}ms)`, pub.text.includes("Example Domain"), pub.text); note("example.com 의 답", pub.text.slice(0, 500));
          for (const url of [`${many.base}/room?n=1`, `http://localhost:${many.port}/room?n=1`, `http://127.0.0.1.nip.io:${many.port}/room?n=1`, `http://localtest.me:${many.port}/room?n=1`, `http://192.168.0.1/`, `file:///etc/hosts`]) { const r = await web(t, { action: "open", url }); check(`주소: ${url.replace(/:\d{4,5}/, "")} 는 열지 않는다(${r.ms}ms)`, r.isError && r.text.includes("이 주소는 열지 않는다"), r.text); }
          check("주소: 미리 막은 것은 이 Mac 에 닿지도 않았다", many.hits.length === 0, many.hits);
          const turned = await web(t, { action: "open", url: `http://turned.example.com:${many.port}/room?n=7` }); note("그사이 이 Mac 을 가리키게 된 이름", [turned.ms, turned.isError, turned.text.slice(0, 300), many.hits]); check("주소: 답이 온 IP 를 보고 화면을 주지 않는다", !turned.text.includes("표식-7-끝") && many.hits.some(h => h.includes("n=7")), [turned.text, many.hits]);
          const again = await web(t, { action: "open", url: "https://example.com/" }); check(`주소: 막은 뒤에도 바로 다시 된다(${again.ms}ms)`, again.text.includes("Example Domain"), again.text);
        });
        note("서버 기록의 막음 줄", w.logs().split("\n").filter(l => l.includes("가리키는 주소")).slice(0, 3));
      } finally { many.stop(); }
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

// ==== 5) launchd 처럼 빈 환경에서 첫 실행(진짜로 받는다) ====
await group("첫실행", { real: true, bare: true, writer: true, browser: null, agent: null }, async w => {
  const p = await w.project("가", false), lead = await w.member(p.id, "자료 팀장"), second = await w.member(p.id, "둘째 팀장"), dir = join(w.home, "browser"), from = Date.now(), old = "0.4.0";
  note("서버의 환경 이름", Object.keys(w.env)); check("첫실행: 켜기만 해서는 아무것도 받지 않는다", !existsSync(join(dir, "app")), existsSync(dir) ? readdirSync(dir) : []);
  const ready = w.when(lead.id, q => q.includes("전용 브라우저가 준비됐다"), async t => ({ at: Date.now() - from, page: await web(t, { action: "open", url: "https://example.com/" }) }));
  const opening = w.order(p.id, lead.id, t => web(t, { action: "open", url: "https://example.com/" }));
  const asked = await w.order(p.id, second.id, t => t.ai.use("site_login", { login_url: "https://example.com/", reason: "받는 동안의 카드 보기" })); note("받는 동안 site_login 의 답", asked.text);
  const card = await w.card(p.id);
  if (card) { const s = await w.api(`/api/site-logins/${card.id}`, undefined, "GET", old); note("받는 동안 0.4.0 앱이 보는 상태", s.body); if (s.body.phase === "preparing") { const c = await w.api(`/api/site-logins/${card.id}/check`, {}, "POST", old), v = await w.api(`/api/site-logins/${card.id}/view`, { width: 390, height: 700 }, "POST", old); note("받는 동안 0.4.0 앱의 '로그인했어요'와 '화면 보며 로그인'", [[c.status, c.body], [v.status, v.body]]); const d = await w.api(`/api/decisions/${card.id}/answer`, { choice: "done" }, "POST", old), x = await until("다시 열림", async () => { const one = (await w.state(p.id)).decisions.find((o: any) => o.id === card.id); return one?.status === "open" && one.reopenNote && one; }, 40_000).catch(e => ({ reopenNote: String(e) })); note("받는 동안 보통 결재의 '로그인했어요'", [d.status, x.reopenNote]); } }
  const first = await opening; note("첫 부름의 답", [first.ms, first.isError, first.text.slice(0, 300)]);
  let last = ""; const watch = setInterval(async () => { if (!card) return; const s = await w.look(card.id).catch(() => null), line = JSON.stringify([s?.phase, s?.reason, s?.progress]); if (line !== last) { last = line; console.log(clock(), "받는 중", line); } }, 3_000);
  const done = first.isError ? await Promise.race([ready, Bun.sleep(480_000).then(() => { throw new Error("8분 안에 준비되지 않음"); })]) : null; clearInterval(watch);
  if (done) { check(`첫실행: 다 받고 직원을 깨워 이어서 읽는다(처음부터 ${Math.round(done.at / 1000)}초)`, done.page.text.includes("Example Domain"), done.page.text); } else check("첫실행: 기다리는 동안 다 받아 첫 부름에서 읽었다", first.text.includes("Example Domain"), first.text);
  note("받은 뒤 폴더", existsSync(dir) ? readdirSync(dir) : []); note("크기", Bun.spawnSync(["/usr/bin/du", "-sh", dir]).stdout.toString().trim());
  if (card) { const end = await until("카드가 열린 화면으로 바뀜", async () => { const s = await w.look(card.id); return s.phase !== "preparing" && s; }, 60_000).catch(e => String(e)); note("다 받은 뒤 카드", end); }
  const env = Bun.spawnSync(["/bin/ps", "-E", "-ww", "-o", "command=", "-p", String((await w.chrome())[0]?.pid ?? 0)]).stdout.toString(); check("첫실행: 브라우저에 서버의 환경 변수가 넘어가지 않는다", env.includes("HOME=") && !env.includes("IAMCEO_"), env.slice(-300) || "환경을 읽지 못함");
  note("fetch 폴더", files(join(dir, "fetch")).map(f => [relative(dir, f), statSync(f).size]));
  const wiped = await w.api("/api/site-browser/logins", undefined, "DELETE"); note("진짜로 받은 브라우저에서 로그인을 모두 지운 뒤 남은 폴더", [wiped.status, wiped.body, readdirSync(dir)]); check("첫실행: 지우면 프로필만 없어지고 브라우저는 남는다", wiped.status === 200 && !existsSync(join(dir, "profile")) && existsSync(join(dir, "app")));
  const next = await w.order(p.id, lead.id, t => web(t, { action: "open", url: "https://example.com/" })); check(`첫실행: 지운 뒤에도 다시 받지 않고 바로 연다(${next.ms}ms)`, next.text.includes("Example Domain"), next.text);
  note("서버 기록(브라우저)", w.logs().split("\n").filter(l => /browser|site-login|브라우저/.test(l)).slice(0, 20));
});

console.log(`\n끝 ${((Date.now() - t0) / 1000).toFixed(0)}초, 통과 ${passed}, 실패 ${failed}, 부하 ${load()}`);
void PAGES;
process.exit(failed ? 1 : 0);
