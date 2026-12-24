import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Bus } from "../server/bus.ts";
import { ApiError, Store } from "../server/store.ts";
import { CoreRunner } from "../server/runner/core.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { startServer } from "../server/http.ts";
import { terminalSize, TerminalStreams, type SocketData } from "../server/terminal-stream.ts";
import { rejection } from "./fixtures/settle.ts";

const VT = "\x1bc\x1b[31mhello 터미널\x1b[0m\r\n";
// These are real shell/PTY/Bun processes. Startup scheduling is not a stream
// latency requirement; keep the explicit restoration/renewal timing assertions below.
setDefaultTimeout(30_000);
const NativeWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const until = async (predicate: () => boolean) => {
  const deadline = performance.now() + 5_000;
  while (!predicate() && performance.now() < deadline) await Bun.sleep(10);
  expect(predicate(), `Timed out waiting for ${predicate}`).toBe(true);
};

async function fixture(simulateDetach = false, restoreDelay = 150, cli: "claude" | "codex" = "claude") {
  const dir = mkdtempSync("/private/tmp/iamceo-terminal-test-");
  const binary = join(dir, "fake-core");
  const script = join(dir, "fake-core.ts");
  writeFileSync(script, `import { writeFileSync } from 'node:fs';
const observe = process.argv.includes('--observe');
if (!observe && !process.stdin.isTTY) { console.error(JSON.stringify({error:{kind:'usage',message:'attach needs a terminal'}})); process.exit(2); }
const initialTermios = process.env.IAMCEO_TEST_INITIAL_TERMIOS ?? '';
const [rows,cols] = observe ? [] : Bun.spawnSync(['/bin/stty','size'],{stdin:0}).stdout.toString().trim().split(/\\s+/).map(Number);
writeFileSync(${JSON.stringify(dir)} + '/attach-' + process.pid + '.json', JSON.stringify({pid:process.pid,observe,args:process.argv.slice(2),initialTermios,cols,rows,socket:process.env.HC_SOCKET,session:process.env.HC_SESSION,state:process.env.XDG_STATE_HOME,config:process.env.XDG_CONFIG_HOME}));
if (observe) process.stdout.write(${JSON.stringify(VT)});
else {
 process.stdin.resume();
 setTimeout(() => { process.stdin.setRawMode(true); process.stdout.write('PTY_READY\\r\\n'); }, 150);
 // Bun caches stdout.rows after its first write; stty reads the actual PTY grid.
 process.on('SIGWINCH',()=>{ const [rows,cols]=Bun.spawnSync(['/bin/stty','size'],{stdin:0}).stdout.toString().trim().split(/\\s+/).map(Number); process.stdout.write('SIZE:'+cols+'x'+rows+'\\r\\n'); });
 process.stdin.on('data', bytes => { if (bytes.includes(28)) { process.stdout.write('DETACHED\\r\\n'); if (${simulateDetach}) { writeFileSync(${JSON.stringify(dir)} + '/detaching', String(Date.now())); setTimeout(() => { writeFileSync(${JSON.stringify(dir)} + '/restore-at', String(Date.now()+${restoreDelay})); process.exit(0); }, 180); } else process.exit(0); return; } process.stdout.write('IN:'+Buffer.from(bytes).toString('hex')+'\\r\\n'); });
}
setInterval(()=>{},1000);
`);
  // Measure before Bun initializes stdin (Bun itself resets inherited termios).
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(binary, `#!/bin/sh
if [ "$2" != "--observe" ]; then
  IAMCEO_TEST_INITIAL_TERMIOS="$(/bin/stty -a)"
  export IAMCEO_TEST_INITIAL_TERMIOS
fi
exec ${quote(process.execPath)} ${quote(script)} "$@"
`);
  chmodSync(binary, 0o755);
  const socketPath = join(dir, "core.sock");
  const terminals = new Map<string, any>();
  let terminalCount = 0;
  const peers = new Set<Socket>();
  const sent: { detached: boolean; restored: boolean }[] = [];
  const rpc = createServer(socket => {
    peers.add(socket); socket.on("close", () => peers.delete(socket)); socket.setEncoding("utf8");
    let text = "";
    socket.on("data", chunk => {
      text += chunk;
      while (text.includes("\n")) {
        const index = text.indexOf("\n"); const request = JSON.parse(text.slice(0, index)); text = text.slice(index + 1);
        const p = request.params;
        let result: unknown;
        switch (request.method) {
          case "hello": result = { generation: 1, version: "fake", features: [], methods: ["terminal.run", "terminal.list", "terminal.get", "terminal.read", "terminal.send", "terminal.interrupt", "terminal.kill", "terminal.keys"] }; break;
          case "terminal.run": {
            result = { address: `t${++terminalCount}`, argv: p.argv, cwd: p.cwd, labels: p.labels, state: "live", cols: 200, rows: 120, turn: 0, status: { state: "idle", app: "claude-code" }, reported: true };
            terminals.set((result as any).address, result); break;
          }
          case "terminal.list": result = { terminals: [...terminals.values()].filter(t => Object.entries(p.labels || {}).every(([k,v]) => t.labels[k] === v)) }; break;
          case "terminal.get": {
            const t = terminals.get(p.terminal);
            if (simulateDetach && t && existsSync(join(dir, "detaching"))) {
              const restored = existsSync(join(dir, "restore-at")) && Date.now() >= Number(readFileSync(join(dir, "restore-at"), "utf8"));
              t.cols = restored ? 200 : 91; t.rows = restored ? 120 : 31;
            }
            result = t; break;
          }
          case "terminal.read": result = { text: terminals.get(p.terminal)?.labels["iamceo.cli"] === "codex" ? "› \n? for shortcuts" : "─".repeat(30)+"\n❯ \n"+"─".repeat(30) }; break;
          case "terminal.kill": {
            const t = terminals.get(p.terminal);
            if (t) { t.state = "finished"; result = t; }
            break;
          }
          case "terminal.send": case "terminal.keys":
            sent.push({ detached: pids().filter(p => !p.observe).every(p => !alive(p.pid)), restored: terminals.get(p.terminal)?.cols === 200 });
            result = { turn: 0, started: true, status: "idle" }; break;
        }
        socket.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...(result ? { result } : { error: { message: "not owned", data: { kind: "not_found" } } }) })+"\n");
      }
    });
  });
  await new Promise<void>(resolve => rpc.listen(socketPath, resolve));
  const config = loadConfig({ IAMCEO_HOME: join(dir, "home"), IAMCEO_PORT: "0", IAMCEO_CORE_SOCKET: socketPath, IAMCEO_CORE_BIN: binary, IAMCEO_CLAUDE_BIN: "/usr/bin/false", IAMCEO_CODEX_BIN: "/usr/bin/false", IAMCEO_GEMINI_BIN: "/usr/bin/false" });
  config.hosts = ["127.0.0.1"];
  config.claudeHome = join(dir, "claude"); config.codexHome = join(dir, "codex");
  const bus = new Bus(); const db = openDb(config.dbPath); const store = new Store(db, bus);
  const runner = new CoreRunner({ socketPath, claudeBin: "/usr/bin/false", codexBin: "/usr/bin/false", contextHome: dir, claudeHome: join(dir, "claude"), codexHome: join(dir, "codex") }, { recoveryStore: store, pollMs: 60_000 });
  const orch = new Orchestrator({ config, store, runners: new Map([["core", runner]]), providerHomes: { claudeHome: join(dir,"claude"), codexHome: join(dir,"codex") }, timings: { healthMs: 60_000, tickMs: 60_000 } });
  const project = store.createProject({ name: "터미널", cwd: dir });
  const member = await orch.createMember(project.id, { name: "직원", cli });
  const server = await startServer({ config, store, bus, orch, detectHosts: () => [] });
  const origin = `http://127.0.0.1:${server.port}`;
  const sockets: WebSocket[] = [];
  const pids = () => readdirSync(dir).filter(n => /^attach-\d+\.json$/.test(n)).map(n => JSON.parse(readFileSync(join(dir,n),"utf8")));
  cleanups.push(async () => {
    const pumping = [...((orch as any).runtimes as Map<string, any>).values()].map(rt => rt.pumping);
    sockets.forEach(ws => ws.close()); await server.stop(); await orch.shutdown();
    await Promise.all(pumping);
    peers.forEach(s => s.destroy()); await new Promise<void>(resolve => rpc.close(() => resolve()));
    db.close();
    for (const { pid } of pids()) expect(alive(pid)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
  const headers = { Authorization: `Bearer ${config.accessCode}` };
  async function status(query = "mode=observe", id = member.id, authorization = true) {
    return fetch(`${origin}/api/members/${id}/terminal/stream?${query}`, { headers: authorization ? headers : {} });
  }
  function connect(query = "mode=observe", id = member.id) {
    const ws = new NativeWebSocket(`${origin.replace("http", "ws")}/api/members/${id}/terminal/stream?${query}`, { headers });
    ws.binaryType = "arraybuffer"; sockets.push(ws);
    const events: any[] = []; const output: Buffer[] = []; let closed = false; let closeCode: number | undefined; let closeReason: string | undefined;
    ws.addEventListener("message", e => { if (typeof e.data === "string") events.push(JSON.parse(e.data)); else output.push(Buffer.from(e.data)); });
    ws.addEventListener("close", event => { closed = true; closeCode = event.code; closeReason = event.reason; });
    return { ws, events, output, get text() { return Buffer.concat(output).toString(); }, get closed() { return closed; }, get closeCode() { return closeCode; }, get closeReason() { return closeReason; } };
  }
  return { dir, config, store, runner, orch, server, project, member, terminals, status, connect, pids, sent, origin, headers };
}
function alive(pid: number) { try { process.kill(pid,0); return true; } catch { return false; } }

describe("terminal stream", () => {
  test("activity renews only after 60 seconds across reconnects, and observers ignore it", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const control = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    const observe = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
    const renew = spyOn(f.orch, "renewTerminalStreamLease"), base = Date.now(), now = spyOn(Date, "now");
    try {
      const activity = JSON.stringify({ type: "activity" });
      now.mockReturnValue(base + 59_000); control.message(activity); expect(renew).toHaveBeenCalledTimes(0);
      now.mockReturnValue(base + 60_000); control.message(activity); expect(renew).toHaveBeenCalledTimes(1);
      expect(f.store.inputState(f.member.id).lease!.expiresAt).toBe(base + 360_000);
      now.mockReturnValue(base + 119_999); control.message(activity); expect(renew).toHaveBeenCalledTimes(1);
      now.mockReturnValue(base + 120_000); control.message(activity); expect(renew).toHaveBeenCalledTimes(2);
      now.mockReturnValue(base + 180_000); observe.message(activity); expect(renew).toHaveBeenCalledTimes(2);
      await control.close();
      const reconnect = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
      reconnect.message(activity); expect(renew).toHaveBeenCalledTimes(3);
      const active = f.store.inputState(f.member.id).lease!;
      f.store.saveLease({ ...active, expiresAt: base + 179_999 });
      now.mockReturnValue(base + 181_000);
      reconnect.message(activity); expect(renew).toHaveBeenCalledTimes(3);
    } finally { now.mockRestore(); renew.mockRestore(); }
  });
  test("queued chunks use one ordered PTY write and reuse the lease validated by check", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    const output: Buffer[] = [];
    stream.open({ send: () => {}, sendBinary: (bytes: Uint8Array) => output.push(Buffer.from(bytes)), close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => Buffer.concat(output).toString().includes("PTY_READY"));
    stream.message(Buffer.from("prime"));
    await until(() => Buffer.concat(output).toString().includes("IN:7072696d65"));
    const lookup = spyOn(f.orch, "terminalStreamLease"), input = spyOn(f.orch, "terminalStreamInput");
    try {
      stream.check(); expect(lookup).toHaveBeenCalledTimes(1);
      stream.message(Buffer.from("A")); stream.message(Buffer.from([28, 66]));
      await until(() => Buffer.concat(output).toString().includes("IN:4142"));
      expect(input).toHaveBeenCalledTimes(1);
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally { lookup.mockRestore(); input.mockRestore(); }
  });
  test("observe prepare waits for restoration before reading the current size", async () => {
    const f = await fixture(), manager = new TerminalStreams(f.config, f.store, f.orch);
    cleanups.push(() => manager.close());
    let restored!: () => void;
    const restoring = new Promise<void>(resolve => { restored = resolve; });
    const restore = spyOn(manager, "restore").mockImplementation(() => restoring);
    const info = spyOn(f.orch, "terminalStreamInfo");
    try {
      const preparing = manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
      await Promise.resolve();
      expect(restore).toHaveBeenCalledWith(f.member.id); expect(info).toHaveBeenCalledTimes(0);
      Object.assign(f.terminals.get(f.member.paneId!), { cols: 160, rows: 50 });
      restored();
      expect((await preparing).size).toEqual({ cols: 160, rows: 50 });
      expect(info).toHaveBeenCalledTimes(1);
    } finally { restored(); restore.mockRestore(); info.mockRestore(); }
  });
  test("identical fit sizes do not resize the PTY or send SIGWINCH", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&cols=100&rows=30&lease=${lease.leaseId}`));
    let ready = false;
    stream.open({ send: (text: string) => { ready ||= JSON.parse(text).type === "ready"; }, sendBinary: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => ready);
    const resize = spyOn((stream as any).terminal, "resize"), kill = spyOn((stream as any).proc, "kill");
    try {
      stream.message(JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
      expect(resize).toHaveBeenCalledTimes(0); expect(kill).toHaveBeenCalledTimes(0);
      stream.message(JSON.stringify({ type: "resize", cols: 101, rows: 31 }));
      stream.message(JSON.stringify({ type: "resize", cols: 101, rows: 31 }));
      expect(resize).toHaveBeenCalledTimes(1); expect(kill).toHaveBeenCalledTimes(1);
      expect(kill).toHaveBeenCalledWith("SIGWINCH");
    } finally { resize.mockRestore(); kill.mockRestore(); }
  });
  test("bearer only, strict query, missing member and legacy/manual/project refusals before upgrade", async () => {
    const f = await fixture();
    expect((await f.status("mode=observe", f.member.id, false)).status).toBe(401);
    expect((await f.status(`mode=observe&t=${f.config.accessCode}`, f.member.id, false)).status).toBe(401);
    expect((await f.status(`mode=observe&t=${f.config.accessCode}`)).status).toBe(400);
    expect((await f.status("mode=observe", "missing")).status).toBe(404);
    expect((await f.status("mode=control&size=unknown")).status).toBe(400);
    for (const patch of [{ backend: "herdr" }, { origin: "manual" }, { paneId: null }] as const) {
      f.store.patchMember(f.member.id, patch);
      const response = await f.status(); expect(response.status).toBe(409); expect((await response.json()).code).toBe("TERMINAL_REFUSED");
      f.store.patchMember(f.member.id, { backend: "core", origin: "runner", paneId: f.member.paneId });
    }
    for (const patch of [{ archived: true }, { runnerEnabled: false }]) {
      f.store.patchProject(f.project.id, patch); expect((await f.status()).status).toBe(409);
      f.store.patchProject(f.project.id, { archived: false, runnerEnabled: true });
    }
    expect(f.pids()).toHaveLength(0);
  });
  test("same ownership validation as screen, lifecycle/runtime refusal", async () => {
    const f = await fixture(); const terminal = f.terminals.get(f.member.paneId!);
    terminal.labels["iamceo.member"] = "foreign";
    expect((await f.status()).status).toBe(409);
    terminal.labels["iamceo.member"] = f.member.id;
    f.store.patchMember(f.member.id, { paneId: "foreign-terminal" });
    expect((await f.status()).status).toBe(409);
    f.store.patchMember(f.member.id, { paneId: f.member.paneId });
    for (const field of ["closing", "starting", "reopening"]) {
      const rt = (f.orch as any).runtime(f.member.id); rt[field] = true;
      expect((await f.status()).status).toBe(409); rt[field] = false;
    }
    const journal = { operationId: crypto.randomUUID(), memberId: f.member.id, projectId: f.project.id, intent: "sleep", phase: "started", identity: { sessionGeneration: f.store.memberRevisions(f.member.id).sessionGeneration, terminalId: f.member.paneId, sessionId: f.member.sessionId, process: null }, runId: null, deliveryIds: [], baseline: null, reason: null, exitCode: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    f.store.saveLifecycleJournal(journal as any);
    expect((await f.status()).status).toBe(409);
  });
  test("observe sends ready/current grid and exact binary VT; ignores input; socket close reaps attach", async () => {
    const f = await fixture(); const stream = f.connect();
    await until(() => stream.text.includes("hello"));
    expect(stream.events[0]).toEqual({ type: "ready", mode: "observe", cols: 200, rows: 120 });
    expect(Buffer.concat(stream.output).equals(Buffer.from(VT))).toBe(true);
    stream.ws.send(Buffer.from("ignored")); stream.ws.send(JSON.stringify({type:"resize",cols:80,rows:24}));
    stream.ws.send(JSON.stringify({type:"ping"})); await until(() => stream.events.some(e => e.type === "pong"));
    const proc = f.pids()[0]; expect(proc).toMatchObject({ observe:true, socket:f.config.coreSocket, session:"iamceo", state:join(f.config.home,"core-state"), config:join(f.config.home,"core-config") });
    stream.ws.close(); await until(() => !alive(proc.pid));
  });
  test("observe and control both ask the core for past lines, and only control sizes the terminal", async () => {
    const f = await fixture(), observer = f.connect();
    await until(() => observer.text.includes("hello"));
    expect(f.pids()[0].args).toEqual(["attach", "--observe", "--history", "300", f.member.paneId]);
    observer.ws.send(JSON.stringify({ type: "resize", cols: 52, rows: 36 }));
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const control = f.connect(`mode=control&cols=52&rows=36&lease=${lease.leaseId}`);
    await until(() => control.text.includes("PTY_READY"));
    expect(f.pids().find(p => !p.observe)).toMatchObject({ args: ["attach", "--history", "300", f.member.paneId], cols: 52, rows: 36 });
    expect(observer.events.filter(e => e.type === "resize")).toHaveLength(0);
  });
  test("UX-T7 observing never claims control or pauses queued automatic delivery", async () => {
    const f = await fixture(), observer = f.connect();
    await until(() => observer.text.includes("hello"));
    expect(f.store.inputState(f.member.id).lease).toBeNull();
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "deliver-while-observing", wake: true });
    await f.orch.pump(f.member.id);
    await until(() => f.sent.length === 1);
    expect(observer.closed).toBe(false);
    expect(f.store.inputState(f.member.id).lease).toBeNull();
    expect(f.pids().every(p => p.observe)).toBe(true);
  });
  test("UX-T7 responsive observer survives beyond five minutes and another window's lease expiry", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const observe = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
    const control = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    const observed: any[] = [], controlled: any[] = [];
    const socket = (events: any[]) => ({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 }) as unknown as ServerWebSocket<SocketData>;
    observe.open(socket(observed)); control.open(socket(controlled));
    await until(() => observed.some(e => e.type === "ready") && controlled.some(e => e.type === "ready"));
    const base = Date.now(), now = spyOn(Date, "now");
    try {
      for (let elapsed = 15_000; elapsed <= 315_000; elapsed += 15_000) {
        now.mockReturnValue(base + elapsed);
        observe.pong(); control.pong(); observe.check(); control.check();
      }
      expect(controlled.some(e => e.reason === "lease_ended")).toBe(true);
      expect(observed.some(e => e.type === "closed")).toBe(false);
    } finally { now.mockRestore(); }
    await control.close(); await observe.close();
  });
  test("control requires current lease; PTY input filters detach, clamps resize and renews with throttle", async () => {
    const f = await fixture();
    expect((await f.status("mode=control")).status).toBe(409);
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    expect((await f.status("mode=control&lease=other")).status).toBe(409);
    const stream = f.connect(`mode=control&lease=${lease.leaseId}&cols=999&rows=1`);
    await until(() => stream.text.includes("PTY_READY"));
    expect(stream.events[0]).toMatchObject({ type:"ready",mode:"control",cols:320,rows:10,expiresAt:lease.expiresAt });
    const renew = f.orch.renewTerminalStreamLease.bind(f.orch); let renewals = 0;
    f.orch.renewTerminalStreamLease = (id, leaseId) => { renewals++; return renew(id,leaseId); };
    let invalidations = 0; const input = f.orch.terminalStreamInput.bind(f.orch);
    f.orch.terminalStreamInput = (id, write) => { invalidations++; return input(id, write); };
    stream.ws.send(Buffer.from([65,28,66])); await until(() => stream.text.includes("IN:4142"));
    stream.ws.send(Buffer.from("C")); await until(() => stream.text.includes("IN:43"));
    expect(stream.text).not.toContain("DETACHED"); expect(renewals).toBe(1); expect(invalidations).toBe(2);
    expect(stream.events.filter(e=>e.type==="lease")).toHaveLength(1);
    expect(f.store.inputState(f.member.id).lease!.expiresAt).toBeGreaterThanOrEqual(lease.expiresAt!);
    const later = Date.now() + 10_001;
    const now = spyOn(Date, "now").mockReturnValue(later);
    try {
      stream.ws.send(Buffer.from("D")); await until(() => stream.text.includes("IN:44"));
      expect(renewals).toBe(2);
      expect(f.store.inputState(f.member.id).lease!.expiresAt).toBe(later + 5 * 60_000);
      expect(f.store.inputState(f.member.id).lease!.lastInputSequence).toBe(0);
    } finally { now.mockRestore(); }
    stream.ws.send(JSON.stringify({type:"resize",cols:999,rows:999})); await until(() => stream.text.includes("SIZE:320x200"));

    await f.orch.terminalControl(f.member.id, {action:"release",leaseId:lease.leaseId});
    await until(() => stream.events.some(e=>e.type==="closed"&&e.reason==="lease_ended"));
    await until(() => f.pids().every(p=>!alive(p.pid)));
    expect(f.store.listActivity(f.member.id).filter(a=>a.text.startsWith("대표가 터미널에서 직접 입력을"))).toHaveLength(2);
  });
  test.each([{ cols: 160, rows: 50 }, { cols: 200, rows: 120 }])("size=core opens at current core grid %j, ignores client resize, follows external changes", async size => {
    const f = await fixture(), terminal = f.terminals.get(f.member.paneId!);
    Object.assign(terminal, size);
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&size=core&cols=80&rows=24&lease=${lease.leaseId}`));
    const events: any[] = [], output: Buffer[] = [];
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: (bytes: Uint8Array) => output.push(Buffer.from(bytes)), close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    expect(events[0]).toMatchObject({ type: "ready", mode: "control", ...size });
    expect(f.pids()[0]).toMatchObject(size); // stty reads the actual slave PTY, not ready metadata.
    stream.message(JSON.stringify({ type: "resize", cols: 100, rows: 40 }));
    stream.message(JSON.stringify({ type: "resize", cols: "invalid", rows: 0 }));
    stream.message(Buffer.from("still-accepts-input"));
    await until(() => Buffer.concat(output).toString().includes("IN:"));
    expect(Buffer.concat(output).toString()).not.toContain("SIZE:");
    expect(stream.size).toEqual(size); expect(terminal).toMatchObject(size);
    terminal.cols = 180; terminal.rows = 60;
    await stream.refreshSize();
    await until(() => Buffer.concat(output).toString().includes("SIZE:180x60"));
    expect(events).toContainEqual({ type: "resize", cols: 180, rows: 60 });
    expect(terminal).toMatchObject({ cols: 180, rows: 60 });
    await stream.close();
    expect(terminal).toMatchObject({ cols: 180, rows: 60, state: "live" });
  });
  test.each(["&size=fit", ""])("fit policy %s preserves client-sized PTY and resizing", async policy => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const stream = f.connect(`mode=control${policy}&cols=80&rows=24&lease=${lease.leaseId}`);
    await until(() => stream.text.includes("PTY_READY"));
    expect(stream.events[0]).toMatchObject({ mode: "control", cols: 80, rows: 24 });
    expect(f.pids()[0]).toMatchObject({ cols: 80, rows: 24 });
    stream.ws.send(JSON.stringify({ type: "resize", cols: 100, rows: 40 }));
    await until(() => stream.text.includes("SIZE:100x40"));
  });
  test("size=core query reaches the websocket route and uses core dimensions", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const stream = f.connect(`mode=control&size=core&cols=80&rows=24&lease=${lease.leaseId}`);
    await until(() => stream.text.includes("PTY_READY"));
    expect(stream.events[0]).toMatchObject({ cols: 200, rows: 120 });
    stream.ws.send(JSON.stringify({ type: "resize", cols: 100, rows: 40 }));
    stream.ws.send(JSON.stringify({ type: "ping" }));
    await until(() => stream.events.some(e => e.type === "pong"));
    expect(stream.text).not.toContain("SIZE:");
  });
  test("raw PTY is configured before spawn; delayed attach sends ready only after first paint; immediate Ctrl-C/CR survive", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const stream = f.connect(`mode=control&lease=${lease.leaseId}`);
    stream.ws.addEventListener("message", event => {
      if (typeof event.data === "string" && JSON.parse(event.data).type === "ready") stream.ws.send(Buffer.from([3,13]));
    });
    await until(() => stream.text.includes("IN:030d"));
    expect(stream.text).not.toContain("^C"); expect(stream.closed).toBe(false);
    for (const flag of ["-icanon", "-isig", "-echo", "-icrnl"]) expect(f.pids()[0].initialTermios).toContain(flag);
  });
  test("raw mode survives repeated PTY fd reuse", async () => {
    const f=await fixture(), lease=await f.orch.terminalControl(f.member.id,{action:"claim"});
    for (let attempt=0;attempt<3;attempt++) {
      const stream=f.connect(`mode=control&lease=${lease.leaseId}`);
      await until(()=>stream.text.includes("PTY_READY"));
      const proc=f.pids().find(p=>alive(p.pid));
      for (const flag of ["-icanon","-isig","-echo","-icrnl"]) expect(proc.initialTermios).toContain(flag);
      stream.ws.send(Buffer.from([3,13])); await until(()=>stream.text.includes("IN:030d"));
      stream.ws.close(); await until(()=>!alive(proc.pid));
    }
  });
  test("pre-ready input is held until delayed attach paints and bounded to 4KB", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config,f.store,f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    const events: any[] = [], output: Buffer[] = [];
    stream.open({send:(text:string)=>events.push(JSON.parse(text)),sendBinary:(bytes:Uint8Array)=>output.push(Buffer.from(bytes)),close:()=>{},getBufferedAmount:()=>0} as unknown as ServerWebSocket<SocketData>);
    stream.message(Buffer.from([3,13])); expect(events.some(e=>e.type==="ready")).toBe(false);
    await until(()=>Buffer.concat(output).toString().includes("IN:030d"));
    await stream.close();
    const overflow = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    overflow.open({send:(text:string)=>events.push(JSON.parse(text)),sendBinary:()=>{},close:()=>{},getBufferedAmount:()=>0} as unknown as ServerWebSocket<SocketData>);
    overflow.message(Buffer.alloc(4097,65)); await overflow.close();
    expect(events.some(e=>e.reason==="error" && e.message.includes("버퍼"))).toBe(true);
  });
  test("same current lease replaces an orphan; wrong lease cannot evict it", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const first = f.connect(`mode=control&lease=${lease.leaseId}`); await until(()=>first.text.includes("PTY_READY"));
    const pid = f.pids()[0].pid;
    expect((await f.status("mode=control&lease=foreign")).status).toBe(409); expect(alive(pid)).toBe(true);
    const next = f.connect(`mode=control&lease=${lease.leaseId}`); await until(()=>next.text.includes("PTY_READY"));
    expect(first.events.some(e=>e.reason==="replaced")).toBe(true); expect(alive(pid)).toBe(false);
    next.ws.send(Buffer.from("OK")); await until(()=>next.text.includes("IN:4f4b"));
  });
  test("a new current claim replaces the stale control with lease_ended", async () => {
    const f=await fixture(), lease=await f.orch.terminalControl(f.member.id,{action:"claim"});
    const old=f.connect(`mode=control&lease=${lease.leaseId}`); await until(()=>old.text.includes("PTY_READY"));
    const active=f.store.inputState(f.member.id).lease!;
    f.store.saveLease({...active,expiresAt:Date.now()-1});
    const replacement=await f.orch.terminalControl(f.member.id,{action:"claim",leaseId:"another-claim"});
    const next=f.connect(`mode=control&lease=${replacement.leaseId}`); await until(()=>next.text.includes("PTY_READY"));
    expect(old.events.find(e=>e.type==="closed")?.reason).toBe("lease_ended");
  });
  test.each(["observe", "control"])("%s heartbeat pings at 15s, pong extends liveness, 30s silence reaps attach", async mode => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, {action:"claim"});
    const manager = new TerminalStreams(f.config,f.store,f.orch); cleanups.push(()=>manager.close());
    const stream = await manager.prepare(f.member.id,new URL(`http://localhost/?mode=${mode}&lease=${lease.leaseId}`));
    const events: any[] = []; let pings=0;
    stream.open({send:(text:string)=>events.push(JSON.parse(text)),sendBinary:()=>{},ping:()=>pings++,close:()=>{},getBufferedAmount:()=>0} as unknown as ServerWebSocket<SocketData>);
    await until(()=>events.some(e=>e.type==="ready"));
    const base=Date.now(), now=spyOn(Date,"now");
    try {
      now.mockReturnValue(base+15_000); stream.check(); expect(pings).toBe(1); stream.pong();
      now.mockReturnValue(base+30_000); stream.check(); expect(pings).toBe(2); expect(events.some(e=>e.type==="closed")).toBe(false);
      now.mockReturnValue(base+45_000); stream.check();
      expect(events.some(e=>e.reason==="timeout")).toBe(true);
    } finally { now.mockRestore(); }
    await stream.close(); expect(f.pids().every(p=>!alive(p.pid))).toBe(true);
  });
  test.each(["paused", "lifecycle", "renew", "input", "write"])("%s failure preserves the lease and closes with refused/error, never lease_ended", async failure => {
    const f=await fixture(), lease=await f.orch.terminalControl(f.member.id,{action:"claim"});
    const stream=f.connect(`mode=control&lease=${lease.leaseId}`); await until(()=>stream.text.includes("PTY_READY"));
    if (failure==="paused") f.store.patchProject(f.project.id,{runnerEnabled:false});
    else if (failure==="lifecycle") (f.orch as any).runtime(f.member.id).closing=true;
    else if (failure==="renew") f.orch.renewTerminalStreamLease=()=>{throw new Error("disk full");};
    else if (failure==="input") f.orch.terminalStreamInput=async()=>{throw new Error("input persistence");};
    else f.orch.terminalStreamInput=async(_id,write)=>{ throw new Error("PTY closed"); };
    stream.ws.send(Buffer.from("X")); await until(()=>stream.events.some(e=>e.type==="closed"));
    expect(stream.events.find(e=>e.type==="closed").reason).toBe(["paused","lifecycle"].includes(failure)?"refused":"error");
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
    f.store.patchProject(f.project.id,{runnerEnabled:true}); (f.orch as any).runtime(f.member.id).closing=false;
    await f.orch.terminalControl(f.member.id,{action:"release",leaseId:lease.leaseId});
    expect(f.store.inputState(f.member.id).lease).toBeNull();
  });
  test("observers track external core size changes, control resize immediately, and detach restoration", async () => {
    const f=await fixture(), observer=f.connect(); await until(()=>observer.text.includes("hello"));
    const terminal=f.terminals.get(f.member.paneId!); terminal.cols=80; terminal.rows=24;
    await until(()=>observer.events.some(e=>e.type==="resize"&&e.cols===80&&e.rows===24));
    const lease=await f.orch.terminalControl(f.member.id,{action:"claim"});
    const control=f.connect(`mode=control&lease=${lease.leaseId}`); await until(()=>control.text.includes("PTY_READY"));
    terminal.cols=100; terminal.rows=40;
    control.ws.send(JSON.stringify({type:"resize",cols:100,rows:40}));
    await until(()=>observer.events.some(e=>e.type==="resize"&&e.cols===100&&e.rows===40));
    terminal.cols=200; terminal.rows=120; control.ws.close();
    await until(()=>observer.events.some(e=>e.type==="resize"&&e.cols===200&&e.rows===120));
    const redraw=f.connect(); await until(()=>redraw.text.includes("hello"));
    expect(redraw.events[0]).toMatchObject({cols:200,rows:120}); expect(redraw.text).toBe(VT);
  });
  test.each(["missing", "exit"])("%s attach sends no premature ready", async failure => {
    const f=await fixture();
    if (failure==="missing") f.config.coreBin=join(f.dir,"does-not-exist");
    else writeFileSync(f.config.coreBin!, "#!/bin/sh\nexit 1\n");
    const stream=f.connect(); await until(()=>stream.closed);
    expect(stream.events.some(e=>e.type==="ready")).toBe(false);
    expect(stream.events.some(e=>e.reason==="error")).toBe(true);
  });
  test.each([false,true])("expired persisted lease sequence is removed before reclaiming the same claim ID (empty cache: %s)", async emptyCache => {
    const f=await fixture(), lease=await f.orch.terminalControl(f.member.id,{action:"claim",leaseId:"stable-claim"});
    await f.orch.terminalControl(f.member.id,{action:"key",key:"esc",leaseId:lease.leaseId});
    expect(f.store.inputState(f.member.id).lease!.lastInputSequence).toBe(1);
    if (emptyCache) (f.runner as any).leases.clear();
    const now=spyOn(Date,"now").mockReturnValue(Date.now()+5*60_000+1);
    try {
      const next=await f.orch.terminalControl(f.member.id,{action:"claim",leaseId:"stable-claim"});
      expect(next.leaseId).not.toBe(lease.leaseId); expect(f.store.inputState(f.member.id).lease!.lastInputSequence).toBe(0);
    } finally { now.mockRestore(); }
  });
  test.each(["release", "expiry", "replacement"])("%s fences queued delivery until attach exit AND core restoration", async ending => {
    const f = await fixture(true);
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const control = f.connect(`mode=control&size=fit&cols=91&rows=31&lease=${lease.leaseId}`);
    await until(() => control.text.includes("PTY_READY"));
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "queued-after-control", wake: true });
    await f.orch.pump(f.member.id);
    expect(f.sent).toHaveLength(0);
    let release: Promise<unknown>;
    if (ending === "release") release = f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId });
    else {
      const saved = f.store.inputState(f.member.id).lease!;
      if (ending === "expiry") f.store.saveLease({ ...saved, expiresAt: Date.now() - 1 });
      else {
        f.store.removeLease(f.member.id, saved.claimId);
        // The cached stream still carries the old incarnation, even though core's holder was replaced and removed.
        f.store.saveLease({ ...saved, claimId: "replacement", leaseId: "replacement" });
        f.store.removeLease(f.member.id, "replacement");
      }
      release = f.orch.pump(f.member.id);
    }
    await until(() => existsSync(join(f.dir, "detaching")));
    // A concurrent pump (e.g. queue event/health tick) must obey the same fence.
    void f.orch.pump(f.member.id);
    await Bun.sleep(70);
    expect(f.sent).toHaveLength(0);
    expect(f.pids().some(p => !p.observe && alive(p.pid))).toBe(true);
    await release;
    await until(() => f.sent.length > 0);
    expect(f.sent.every(s => s.detached && s.restored)).toBe(true);
  });
  test("unverified restoration warns at the two-second limit and allows queued delivery", async () => {
    const f = await fixture(true, 60_000);
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const control = f.connect(`mode=control&size=fit&cols=91&rows=31&lease=${lease.leaseId}`);
    await until(() => control.text.includes("PTY_READY"));
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "wait-for-restoration", wake: true });
    const started = performance.now();
    await f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId });
    expect(performance.now() - started).toBeGreaterThanOrEqual(2000);
    expect(performance.now() - started).toBeLessThan(6000);
    expect(f.pids().every(p => !alive(p.pid))).toBe(true);
    await until(() => f.sent.length > 0);
    expect(f.sent.every(s => s.detached && !s.restored)).toBe(true);
    expect(f.store.listActivity(f.member.id).filter(a => a.text.includes("경고: 2초"))).toHaveLength(1);
    // 크기 되돌리기를 또 기다리면 2초가 걸린다.
    const later = performance.now();
    await f.orch.pump(f.member.id);
    expect(performance.now() - later).toBeLessThan(1500);
  });

  for (const expired of [false, true]) test.each(["terminal_gone", "finished", "not_found"])(`%s control termination releases without restore wait and reopens on wake (expiry=${expired})`, async ending => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    const events: any[] = [];
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    const terminal = f.terminals.get(f.member.paneId!);
    terminal.state = "finished";
    if (ending === "not_found") f.terminals.delete(f.member.paneId!);
    if (ending !== "terminal_gone") expect(await rejection(f.orch.terminalStreamInfo(f.member.id))).toMatchObject({ code: "TERMINAL_GONE" });
    await stream.close(ending === "terminal_gone" ? "terminal_gone" : undefined);
    f.store.patchMember(f.member.id, { status: "offline" });
    const start = performance.now();
    if (ending === "finished") {
      // 엔진이 그 터미널이 끝났다고 알렸다(위의 조회가 종료를 관측했다): 사라진 것이 확정된 터미널의 조작권은 서버가 스스로 거둔다.
      // 놓기나 만료(5분)를 기다리지 않는다. 이미 거둔 조작권을 놓으려 하면 만료된 조작권과 같은 거절이다.
      await until(() => f.store.inputState(f.member.id).lease === null);
      expect(await rejection(f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId }))).toMatchObject({ status: 409, code: "TERMINAL_REFUSED" });
      expect(f.store.listActivity(f.member.id).some(a => a.text.includes("직접 조작하던 터미널이 끝나 그 조작권을 거뒀습니다"))).toBe(true);
    } else {
      // 엔진이 종료를 알리지 않았다(화면 연결만 끊겼거나, 조회가 그 터미널을 찾지 못했을 뿐이다): 조작권은 놓거나 만료될 때까지 그대로다.
      expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
      if (expired) f.store.saveLease({ ...f.store.inputState(f.member.id).lease!, expiresAt: Date.now() - 1 });
      else await f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId });
    }
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "wake-after-terminal-exit", wake: true });
    await f.orch.pump(f.member.id);
    await until(() => f.sent.length > 0);
    expect(performance.now() - start).toBeLessThan(1000);
    const current = f.store.requireMember(f.member.id);
    expect(current.paneId).not.toBe(f.member.paneId);
    expect(f.terminals.get(current.paneId!)?.state).toBe("live");
    expect(f.store.listPending(f.member.id)).toHaveLength(0);
    expect(f.store.inputState(f.member.id).lease).toBeNull();
    expect(f.store.listActivity(f.member.id).some(a => a.text.includes("경고: 2초"))).toBe(false);
  });

  for (const v2 of [false, true]) for (const cli of ["claude", "codex"] as const) {
    test(`CLI-only PATCH resets incompatible saved overrides (${cli}, v2=${v2})`, async () => {
      const f = await fixture(false, 150, cli), nextCli = cli === "claude" ? "codex" : "claude";
      const oldModel = cli === "claude" ? "opus" : "gpt-6.1-sol";
      f.store.patchMember(f.member.id, { modelOverride: oldModel, effortOverride: cli === "claude" ? "max" : "minimal" });
      const headers = { ...f.headers, "Content-Type": "application/json", ...(v2 ? { "X-IAMCEO-Contract": "2", "If-Match": `"${f.store.memberRevisions(f.member.id).configRevision}"` } : {}) };
      const url = `${f.origin}/api/members/${f.member.id}`;
      const refused = await fetch(url, { method: "PATCH", headers, body: JSON.stringify({ cli: nextCli, modelOverride: oldModel }) });
      expect(refused.status).toBe(400);
      expect(f.store.requireMember(f.member.id).cli).toBe(cli);
      expect(f.terminals.get(f.member.paneId!).state).toBe("live");
      const res = await fetch(url, { method: "PATCH", headers, body: JSON.stringify({ cli: nextCli }) });
      expect(res.status).toBe(200);
      const body = await res.json(), updated = v2 ? body.member : body;
      expect(updated).toMatchObject({ cli: nextCli, modelOverride: null, effortOverride: null, resetOverrides: ["modelOverride", "effortOverride"] });
      expect(f.store.requireMember(f.member.id)).toMatchObject({ cli: nextCli, modelOverride: null, effortOverride: null });
      expect(f.store.listActivity(f.member.id).some(a => a.text.includes("modelOverride, effortOverride") && a.text.includes("직급 기본값"))).toBe(true);
    });

    test(`PATCH validates explicit model/effort against the new provider (${cli}, v2=${v2})`, async () => {
      const f = await fixture(false, 150, cli), nextCli = cli === "claude" ? "codex" : "claude";
      const newModel = nextCli === "claude" ? "sonnet" : "gpt-6.1-terra";
      const headers = { ...f.headers, "Content-Type": "application/json", ...(v2 ? { "X-IAMCEO-Contract": "2", "If-Match": `"${f.store.memberRevisions(f.member.id).configRevision}"` } : {}) };
      const res = await fetch(`${f.origin}/api/members/${f.member.id}`, { method: "PATCH", headers, body: JSON.stringify({ cli: nextCli, modelOverride: newModel, effortOverride: "high" }) });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(v2 ? body.member : body).toMatchObject({ cli: nextCli, modelOverride: newModel, effortOverride: "high" });
    });
  }

  test("HTTP and direct writes use per-model cached efforts for member and rank settings", async () => {
    const f = await fixture(false, 150, "codex");
    const home = join(f.dir, "codex"); mkdirSync(home, { recursive: true });
    const cached = (slug: string, effort: string) => ({ slug, visibility: "list", supported_reasoning_levels: [{ effort }] });
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [cached("future", "ultra"), cached("other", "tiny")] }));
    f.config.codexHome = home;
    // The server and orchestrator already use this isolated provider home.
    const headers = { ...f.headers, "Content-Type": "application/json" };
    for (const v2 of [false, true]) {
      const settingsHeaders = { ...headers, ...(v2 ? { "X-IAMCEO-Contract": "2", "If-Match": `"${f.store.settingsRevision()}"` } : {}) };
      const settings = await fetch(`${f.origin}/api/settings`, { method: "PUT", headers: settingsHeaders, body: JSON.stringify({ codexRanks: { lead: { model: "future", effort: "ultra" } } }) });
      expect(settings.status).toBe(200);
      await f.orch.pump(f.member.id);
      const bad = await fetch(`${f.origin}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ codexRanks: { lead: { effort: "tiny" } } }) });
      expect(bad.status).toBe(400);
      const memberHeaders = { ...headers, ...(v2 ? { "X-IAMCEO-Contract": "2", "If-Match": `"${f.store.memberRevisions(f.member.id).configRevision}"` } : {}) };
      const res = await fetch(`${f.origin}/api/members/${f.member.id}`, { method: "PATCH", headers: memberHeaders, body: JSON.stringify({ modelOverride: "future", effortOverride: "ultra" }) });
      expect(res.status).toBe(200);
      const body = await res.json(); expect((v2 ? body.member : body).effortOverride).toBe("ultra");
    }
    expect(await rejection(f.orch.patchMemberConfig(f.member.id, { effortOverride: "tiny" }))).toMatchObject({ status: 400 });
    expect(await rejection(f.orch.updateSettings({ codexRanks: { lead: { effort: "tiny" } } }))).toMatchObject({ status: 400 });
    expect((await f.orch.patchMemberConfig(f.member.id, { effortOverride: "ultra" })).effortOverride).toBe("ultra");
    expect((await f.orch.updateSettings({ codexRanks: { lead: { effort: "ultra" } } })).codexRanks.lead.effort).toBe("ultra");
    expect(f.store.requireMember(f.member.id).effortOverride).toBe("ultra");
    for (const v2 of [false, true]) {
      await f.orch.updateSettings({ codexRanks: { lead: { model: "future", effort: "ultra" } } });
      const requestHeaders = { ...headers, ...(v2 ? { "X-IAMCEO-Contract": "2", "If-Match": `"${f.store.settingsRevision()}"` } : {}) };
      const reset = await fetch(`${f.origin}/api/settings`, { method: "PUT", headers: requestHeaders, body: JSON.stringify({ codexRanks: { lead: { model: "other" } } }) });
      expect(reset.status).toBe(200);
      const body = await reset.json(), settings = v2 ? body.settings : body;
      expect(settings.codexRanks.lead).toEqual({ model: "other", effort: null });
      expect(settings.resetEfforts).toEqual(["codexRanks.lead.effort"]);
      expect(f.store.getSettings().codexRanks.lead).toEqual({ model: "other", effort: null });
      expect(f.store.getSettings().resetEfforts).toBeUndefined();
      const explicit = await fetch(`${f.origin}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ codexRanks: { lead: { model: "other", effort: "ultra" } } }) });
      expect(explicit.status).toBe(400);
      expect(f.store.getSettings().codexRanks.lead).toEqual({ model: "other", effort: null });
    }
    await f.orch.updateSettings({ codexRanks: { lead: { model: "future", effort: "ultra" } } });
    const direct = await f.orch.updateSettings({ codexRanks: { lead: { model: "other" } } });
    expect(direct.codexRanks.lead.effort).toBeNull();
    expect(direct.resetEfforts).toEqual(["codexRanks.lead.effort"]);
    const v2direct = await f.orch.updateSettingsV2({ codexRanks: { lead: { model: "future" } } }, { expectedRevision: f.store.settingsRevision() });
    expect(v2direct.settings.codexRanks.lead).toEqual({ model: "future", effort: null });
    expect(v2direct.settings.resetEfforts).toBeUndefined();
  });

  test("release without any control attach never waits for size restoration", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const info = spyOn(f.orch, "terminalStreamInfo").mockImplementation(async () => { throw new Error("must not check size"); });
    try {
      const start = performance.now();
      await f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId });
      expect(performance.now() - start).toBeLessThan(1500);
      expect(info).not.toHaveBeenCalled();
      expect(f.store.listActivity(f.member.id).some(a => a.text.includes("경고: 2초"))).toBe(false);
    } finally { info.mockRestore(); }
  });
  test("release immediately revokes a socket and queued input across the same claim's reacquisition", async () => {
    const f = await fixture(), claimId = "persistent-claim";
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim", leaseId: claimId });
    const stream = f.connect(`mode=control&lease=${lease.leaseId}`);
    await until(() => stream.text.includes("PTY_READY"));
    let pendingWrite: (() => void) | undefined;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    f.orch.terminalStreamInput = async (_id, write) => { pendingWrite = write; await gate; write(); };
    stream.ws.send(Buffer.from("queued-before-release"));
    await until(() => !!pendingWrite);
    const manager = (f.orch as any).terminal.terminalLeaseListeners as Set<(id: string, leaseId: string) => void>;
    expect(manager.size).toBeGreaterThan(0);
    await f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId });
    const next = await f.orch.terminalControl(f.member.id, { action: "claim", leaseId: claimId });
    expect(next.leaseId).not.toBe(lease.leaseId);
    expect(f.store.inputState(f.member.id).lease!.claimId).toBe(claimId);
    // No timer/check or replacement connection is needed to revoke pending input.
    expect(pendingWrite!).toThrow("Stream closed");
    if (stream.ws.readyState === 1) stream.ws.send(Buffer.from("late-after-reclaim"));
    resume();
    await until(() => stream.events.some(e => e.reason === "lease_ended"));
    await until(() => f.pids().every(p => !alive(p.pid)));
    expect(stream.text).not.toContain(Buffer.from("queued-before-release").toString("hex"));
    expect(stream.text).not.toContain(Buffer.from("late-after-reclaim").toString("hex"));
    expect((await f.status(`mode=control&lease=${lease.leaseId}`)).status).toBe(409);
  });
  test("lease expiration and replacement stop input and close control", async () => {
    const f = await fixture(); const lease = await f.orch.terminalControl(f.member.id,{action:"claim"});
    const stream = f.connect(`mode=control&lease=${lease.leaseId}`); await until(()=>stream.text.includes("PTY_READY"));
    const active = f.store.inputState(f.member.id).lease!;
    f.store.saveLease({...active,expiresAt:Date.now()-1});
    stream.ws.send(Buffer.from("do-not-send"));
    await until(()=>stream.events.some(e=>e.reason==="lease_ended"));
    expect(stream.text).not.toContain(Buffer.from("do-not-send").toString("hex"));
    const nextLease = await f.orch.terminalControl(f.member.id,{action:"claim"});
    await until(()=>f.pids().every(p=>!alive(p.pid)));
    const replacement = f.connect(`mode=control&lease=${nextLease.leaseId}`);
    await until(()=>replacement.text.includes("PTY_READY"));
    const activeAgain = f.store.inputState(f.member.id).lease!;
    f.store.removeLease(f.member.id,activeAgain.claimId);
    f.store.saveLease({...activeAgain,claimId:"new-claim",leaseId:"new-lease"});
    await until(()=>replacement.events.some(e=>e.reason==="lease_ended"));
  });
  test("process exit sends closed/error and a fresh observe attach redraws", async () => {
    const f = await fixture(); const stream = f.connect(); await until(()=>stream.text.includes("hello"));
    process.kill(f.pids()[0].pid,"SIGTERM");
    await until(()=>stream.events.some(e=>e.type==="closed"&&e.reason==="error"));
    const next = f.connect(); await until(()=>next.text.includes("hello"));
    expect(next.text).toBe(VT);
  });
  test("observe and global limits include pending handshakes; all processes reaped on HTTP stop", async () => {
    const f = await fixture();
    for (let memberIndex=0; memberIndex<4; memberIndex++) {
      const m = memberIndex===0 ? f.member : await f.orch.createMember(f.project.id,{name:`worker${memberIndex}`});
      const streams = Array.from({length:3},()=>f.connect("mode=observe",m.id));
      await until(()=>streams.every(s=>s.text.includes("hello")));
      expect((await f.status("mode=observe",m.id)).status).toBe(429);
    }
    const m = await f.orch.createMember(f.project.id,{name:"over-limit"});
    expect((await f.status("mode=observe",m.id)).status).toBe(429);
    expect(f.pids()).toHaveLength(12);
    await f.server.stop(); expect(f.pids().every(p=>!alive(p.pid))).toBe(true);
  });
  test("orchestrator shutdown reaps control and observe without stopping core sessions", async () => {
    const f = await fixture(); const lease = await f.orch.terminalControl(f.member.id,{action:"claim"});
    const observe = f.connect(); const control = f.connect(`mode=control&lease=${lease.leaseId}`);
    await until(()=>observe.text.includes("hello")&&control.text.includes("PTY_READY"));
    await f.orch.shutdown(); expect(f.pids().every(p=>!alive(p.pid))).toBe(true);
    expect(f.terminals.get(f.member.paneId!).state).toBe("live");
  });
  test("server restart closes observe and control with 1012 restarting", async () => {
    const f = await fixture();
    const lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const observe = f.connect();
    const control = f.connect(`mode=control&lease=${lease.leaseId}`);
    await until(() => observe.text.includes("hello") && control.text.includes("PTY_READY"));
    await f.server.stop();
    await until(() => observe.closed && control.closed);
    for (const stream of [observe, control]) {
      expect(stream.closeCode).toBe(1012);
      expect(stream.closeReason).toBe("restarting");
    }
    expect(f.pids().every(p => !alive(p.pid))).toBe(true);
  });
  test("slow client closes at 4MB and reaps its process", async () => {
    const f = await fixture(); const manager = new TerminalStreams(f.config,f.store,f.orch);
    const stream = await manager.prepare(f.member.id,new URL("http://localhost/?mode=observe"));
    const events:any[]=[]; let amount=0;
    const ws = { send:(text:string)=>events.push(JSON.parse(text)), sendBinary:()=>{}, close:()=>{}, getBufferedAmount:()=>amount } as unknown as ServerWebSocket<SocketData>;
    stream.open(ws); await until(()=>f.pids().length===1);
    amount=4*1024*1024+1; stream.output(Buffer.from("slow"));
    await until(()=>events.some(e=>e.reason==="slow_client"));
    await stream.close(); expect(f.pids().every(p=>!alive(p.pid))).toBe(true); await manager.close();
  });
  test("auth rotation closes terminal and realtime sockets", async () => {
    const f = await fixture(); const stream = f.connect(); await until(()=>stream.text.includes("hello"));
    const realtime = new NativeWebSocket(`${f.origin.replace("http","ws")}/ws?v=2`,{headers:f.headers});
    let realtimeClosed=false; realtime.onclose=()=>{realtimeClosed=true;};
    await new Promise<void>(resolve=>realtime.onopen=()=>resolve());
    const response = await fetch(`${f.origin}/api/auth/rotate`,{method:"POST",headers:f.headers}); expect(response.status).toBe(200);
    await until(()=>stream.closed&&realtimeClosed); await until(()=>f.pids().every(p=>!alive(p.pid)));
  });
  test("G: a device-key terminal stream survives code rotation and closes when that one device is revoked", async () => {
    const f = await fixture();
    const { code } = await (await fetch(`${f.origin}/api/pair/start`, { method: "POST", headers: f.headers })).json() as { code: string };
    const { accessCode: key } = await (await fetch(`${f.origin}/pair/claim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, device: "iPhone" }) })).json() as { accessCode: string };
    expect(key.startsWith("dk1.")).toBe(true);
    const ws = new NativeWebSocket(`${f.origin.replace("http", "ws")}/api/members/${f.member.id}/terminal/stream?mode=observe`, { headers: { Authorization: `Bearer ${key}` } });
    ws.binaryType = "arraybuffer";
    const output: Buffer[] = []; let closed = false;
    ws.addEventListener("message", e => { if (typeof e.data !== "string") output.push(Buffer.from(e.data)); });
    ws.addEventListener("close", () => { closed = true; });
    await until(() => Buffer.concat(output).toString().includes("hello"));
    // 공용 코드를 바꿔도 기기 열쇠로 연 스트림은 그대로다.
    expect((await fetch(`${f.origin}/api/auth/rotate`, { method: "POST", headers: f.headers })).status).toBe(200);
    await Bun.sleep(100);
    expect(closed).toBe(false);
    // 그 기기를 끊으면 스트림이 바로 닫히고 관찰 프로세스도 거둔다.
    const { devices } = await (await fetch(`${f.origin}/api/devices`, { headers: { Authorization: `Bearer ${key}` } })).json() as { devices: { id: string }[] };
    expect((await fetch(`${f.origin}/api/devices/${devices[0]!.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${key}` } })).status).toBe(200);
    await until(() => closed);
    await until(() => f.pids().every(p => !alive(p.pid)));
    expect((await fetch(`${f.origin}/api/members/${f.member.id}/terminal/stream?mode=observe`, { headers: { Authorization: `Bearer ${key}` } })).status).toBe(401);
  });
  test("a dropped control socket releases its lease after the grace period and queued delivery resumes", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch, { orphanLeaseMs: 40 }); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`));
    const events: any[] = [];
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "queued-behind-control", wake: true });
    await f.orch.pump(f.member.id);
    expect(f.sent).toHaveLength(0);
    // The app crashed: the socket closes and no HTTP release ever arrives.
    await stream.close();
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
    await until(() => f.store.inputState(f.member.id).lease === null);
    await until(() => f.sent.length === 1);
    expect(f.store.listPending(f.member.id)).toHaveLength(0);
    expect(f.store.listActivity(f.member.id).some(a => a.text.includes("직접 조작을 자동으로 끝냈습니다"))).toBe(true);
    // A late client release is the already-released refusal the app treats as done.
    expect(await rejection(f.orch.terminalControl(f.member.id, { action: "release", leaseId: lease.leaseId }))).toMatchObject({ status: 409 });
  });
  test("an orphaned lease is kept while its holder reattached, renewed it elsewhere, or was replaced", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    // The grace timer itself never fires in this test; the decision is exercised directly.
    const manager = new TerminalStreams(f.config, f.store, f.orch, { orphanLeaseMs: 600_000 }); cleanups.push(() => manager.close());
    const socket = () => ({ send: () => {}, sendBinary: () => {}, close: () => {}, getBufferedAmount: () => 0 }) as unknown as ServerWebSocket<SocketData>;
    const url = new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`);
    const first = await manager.prepare(f.member.id, url); first.open(socket());
    await until(() => f.pids().some(p => !p.observe));
    const seen = f.store.inputState(f.member.id).lease!.expiresAt;
    await first.close();
    // Same lease reattached within the grace period (the client's single transport retry).
    const again = await manager.prepare(f.member.id, url);
    expect(await manager.releaseOrphanLease(f.member.id, lease.leaseId!, seen)).toBe("kept");
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
    await again.close();
    // Renewed through another path since the socket dropped: the holder is alive.
    f.store.saveLease({ ...f.store.inputState(f.member.id).lease!, expiresAt: seen + 60_000 });
    expect(await manager.releaseOrphanLease(f.member.id, lease.leaseId!, seen)).toBe("kept");
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
    // A different lease now holds control: never release someone else's.
    expect(await manager.releaseOrphanLease(f.member.id, "stale-lease", seen)).toBe("kept");
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
    // A refused release (session operation in progress) asks for another try and keeps the lease.
    (f.orch as any).runtime(f.member.id).closing = true;
    expect(await manager.releaseOrphanLease(f.member.id, lease.leaseId!)).toBe("retry");
    (f.orch as any).runtime(f.member.id).closing = false;
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
    expect(await manager.releaseOrphanLease(f.member.id, lease.leaseId!)).toBe("released");
    expect(f.store.inputState(f.member.id).lease).toBeNull();
  });
  test("explicit endings never arm the orphan release: replaced, lease_ended, terminal_gone and server stop", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch, { orphanLeaseMs: 600_000 }); cleanups.push(() => manager.close());
    const orphans = (manager as any).orphans as Map<string, unknown>;
    const socket = () => ({ send: () => {}, sendBinary: () => {}, close: () => {}, getBufferedAmount: () => 0 }) as unknown as ServerWebSocket<SocketData>;
    const url = new URL(`http://localhost/?mode=control&lease=${lease.leaseId}`);
    for (const reason of ["replaced", "lease_ended", "terminal_gone"]) {
      const stream = await manager.prepare(f.member.id, url); stream.open(socket());
      await stream.close(reason);
      expect(orphans.size).toBe(0);
    }
    const dropped = await manager.prepare(f.member.id, url); dropped.open(socket());
    await dropped.close();
    expect(orphans.size).toBe(1);
    await manager.close();
    expect(orphans.size).toBe(0);
    expect(await manager.releaseOrphanLease(f.member.id, lease.leaseId!)).toBe("kept");
    expect(f.store.inputState(f.member.id).lease?.leaseId).toBe(lease.leaseId);
  });
  test("one failed size check keeps the observer; five in a row or a gone terminal closes it", async () => {
    const f = await fixture();
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const open = async () => {
      const stream = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
      const events: any[] = [];
      stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
      await until(() => events.some(e => e.type === "ready"));
      return { stream, events };
    };
    const info = spyOn(f.orch, "terminalStreamInfo");
    try {
      const refused = () => { throw new ApiError(409, "터미널 소유와 크기를 확인할 수 없습니다", "TERMINAL_REFUSED"); };
      const first = await open();
      info.mockImplementation(async () => refused());
      for (let i = 0; i < 4; i++) await first.stream.refreshSize();
      expect(first.events.some(e => e.type === "closed")).toBe(false);
      // A success in between starts the count again.
      info.mockImplementation(async () => ({ cols: 132, rows: 43 }));
      await first.stream.refreshSize();
      expect(first.events.at(-1)).toEqual({ type: "resize", cols: 132, rows: 43 });
      info.mockImplementation(async () => refused());
      for (let i = 0; i < 4; i++) await first.stream.refreshSize();
      expect(first.events.some(e => e.type === "closed")).toBe(false);
      await first.stream.refreshSize();
      expect(first.events.find(e => e.type === "closed")).toMatchObject({ reason: "refused" });
      await first.stream.close();

      info.mockRestore();
      const second = await open();
      spyOn(f.orch, "terminalStreamInfo").mockImplementation(async () => { throw new ApiError(409, "터미널이 끝났거나 없습니다", "TERMINAL_GONE"); });
      await second.stream.refreshSize();
      expect(second.events.find(e => e.type === "closed")).toMatchObject({ reason: "terminal_gone" });
      await second.stream.close();
    } finally { (f.orch.terminalStreamInfo as any).mockRestore?.(); }
  });
  test("an observer of a replaced terminal closes on the next check instead of waiting out failures", async () => {
    const f = await fixture();
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
    const events: any[] = [];
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    const base = Date.now(), now = spyOn(Date, "now");
    try {
      now.mockReturnValue(base + 2_000); stream.pong(); stream.check();
      expect(events.some(e => e.type === "closed")).toBe(false);
      f.store.patchMember(f.member.id, { paneId: "t-replacement" });
      now.mockReturnValue(base + 4_000); stream.pong(); stream.check();
      expect(events.find(e => e.type === "closed")).toMatchObject({ reason: "terminal_gone" });
    } finally { now.mockRestore(); }
    await stream.close();
  });
  test("a stalled event loop is not client silence: the timeout waits one ping interval after it resumes", async () => {
    const f = await fixture();
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
    const events: any[] = []; let pings = 0;
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => pings++, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    const base = Date.now(), now = spyOn(Date, "now");
    try {
      now.mockReturnValue(base + 14_000); stream.check(); expect(pings).toBe(0);
      // The loop was blocked from 14s to 31s: no ping left and no pong could be read.
      now.mockReturnValue(base + 31_000); stream.check(true);
      expect(pings).toBe(1); expect(events.some(e => e.type === "closed")).toBe(false);
      now.mockReturnValue(base + 45_000); stream.check();
      expect(events.some(e => e.type === "closed")).toBe(false);
      // Still silent a full ping interval after the stall: now it is a dead peer.
      now.mockReturnValue(base + 46_000); stream.check();
      expect(events.find(e => e.type === "closed")).toMatchObject({ reason: "timeout" });
    } finally { now.mockRestore(); }
    await stream.close();
  });
  test("a size change repaints the observer: resize first, then one fresh first screen without the old history", async () => {
    const f = await fixture(), observer = f.connect();
    await until(() => observer.text.includes("hello"));
    const [first] = f.pids();
    const order: string[] = [];
    observer.ws.addEventListener("message", e => { order.push(typeof e.data === "string" ? JSON.parse(e.data).type : Buffer.from(e.data).toString("latin1")); });
    Object.assign(f.terminals.get(f.member.paneId!), { cols: 52, rows: 36 });
    await until(() => observer.text.split("hello").length === 3);
    // CAN + CSI 3 J: 앞 화면의 덜 끝난 글을 끊고 지난 줄을 비운 뒤 엔진의 첫 화면이 온다.
    expect(order[0]).toBe("resize");
    expect(order.slice(1).join("")).toBe("\x18\x1b[3J" + Buffer.from(VT).toString("latin1"));
    await until(() => !alive(first.pid));
    expect(observer.closed).toBe(false);
    expect(observer.events.filter(e => e.type === "ready")).toHaveLength(1);
    const current = f.pids().find(p => p.pid !== first.pid)!;
    expect(current.args).toEqual(["attach", "--observe", "--history", "300", f.member.paneId]);
    // 새 보기가 이 연결의 보기다: 끝나면 닫힌다.
    process.kill(current.pid, "SIGTERM");
    await until(() => observer.events.some(e => e.type === "closed" && e.reason === "error"));
  });
  test("several quick size changes repaint once, and a repaint that never paints leaves the running observer alone", async () => {
    const f = await fixture();
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe"));
    const events: any[] = []; let output = "";
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: (bytes: Uint8Array) => { output += Buffer.from(bytes).toString(); }, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => output.includes("hello"));
    const info = spyOn(f.orch, "terminalStreamInfo");
    try {
      for (const cols of [90, 80, 70]) { info.mockImplementation(async () => ({ cols, rows: 30 })); await stream.refreshSize(); }
      await until(() => output.split("hello").length === 3);
      await Bun.sleep(400);
      expect(output.split("hello")).toHaveLength(3); expect(f.pids()).toHaveLength(2);
      expect(events.filter(e => e.type === "resize")).toHaveLength(3);
      writeFileSync(f.config.coreBin!, "#!/bin/sh\nexit 1\n");
      info.mockImplementation(async () => ({ cols: 60, rows: 30 })); await stream.refreshSize();
      await Bun.sleep(500);
      expect(events.some(e => e.type === "closed")).toBe(false);
    } finally { info.mockRestore(); }
    await stream.close();
  });
  test("a stream whose first screen never comes closes so the app attaches again", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    writeFileSync(f.config.coreBin!, "#!/bin/sh\nexec /bin/sleep 60\n");
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    for (const query of ["mode=observe", `mode=control&lease=${lease.leaseId}`]) {
      const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?${query}`));
      const events: any[] = [];
      stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
      const base = Date.now(), now = spyOn(Date, "now");
      try {
        now.mockReturnValue(base + 9_000); stream.pong(); stream.check();
        expect(events).toEqual([]);
        // 서버가 멈춰 있던 시간은 세지 않는다.
        now.mockReturnValue(base + 12_000); stream.pong(); stream.check(true);
        expect(events).toEqual([]);
        now.mockReturnValue(base + 22_500); stream.pong(); stream.check();
        expect(events).toEqual([{ type: "closed", reason: "error", message: "터미널 화면이 오지 않아 다시 연결합니다" }]);
      } finally { now.mockRestore(); }
      await stream.close();
    }
  });
  test("a reading stream passes only the wheel and jump-to-bottom, shows nothing, and is not counted as input", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    for (const bad of ["mode=observe&purpose=read", `mode=control&size=fit&purpose=read&lease=${lease.leaseId}`, `mode=control&size=core&purpose=other&lease=${lease.leaseId}`]) {
      expect((await f.status(bad)).status).toBe(400);
    }
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&size=core&purpose=read&lease=${lease.leaseId}`));
    expect(stream.size).toEqual({ cols: 200, rows: 120 });
    const events: any[] = []; let output = 0;
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => { output++; }, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    const input = spyOn(f.orch, "terminalStreamInput"), write = spyOn((stream as any).terminal, "write");
    const written = () => write.mock.calls.map(call => Buffer.from(call[0] as any).toString("latin1")).join("");
    try {
      const up = "\x1b[<64;20;10M", down = "\x1b[<65;20;10M";
      stream.message(Buffer.from(`rm -rf\r${up}\x03${up}\x1b[A${down}\x1c`));
      stream.message(Buffer.from("hello\r"));
      stream.message(JSON.stringify({ type: "resize", cols: 52, rows: 36 }));
      await until(() => written().length > 0); await Bun.sleep(30);
      expect(written()).toBe(up + up + down);
      expect(output).toBe(0); expect(input).toHaveBeenCalledTimes(0); expect(stream.size).toEqual({ cols: 200, rows: 120 });
      // 어떤 까닭으로 닫혀도 떼기 전에 맨 아래로 돌린다.
      await stream.close("timeout");
      expect(written()).toBe(up + up + down + down.repeat(21) + "\x1b[1;5F\x1c");
    } finally { input.mockRestore(); write.mockRestore(); }
    expect(f.store.listActivity(f.member.id).some(a => a.text.includes("직접 입력") || a.text.includes("직접 조작"))).toBe(false);
  });
  test("a dropped reading stream lets go of control within its own short grace period, without an activity line", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch, { orphanLeaseMs: 600_000, readingOrphanLeaseMs: 40 }); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&size=core&purpose=read&lease=${lease.leaseId}`));
    const events: any[] = [];
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "queued-behind-reading", wake: true });
    await f.orch.pump(f.member.id);
    expect(f.sent).toHaveLength(0);
    const before = f.store.listActivity(f.member.id).filter(a => a.text.includes("직접 조작을 자동으로")).length;
    await stream.close();
    await until(() => f.store.inputState(f.member.id).lease === null);
    await until(() => f.sent.length === 1);
    expect(f.store.listActivity(f.member.id).filter(a => a.text.includes("직접 조작을 자동으로"))).toHaveLength(before);
  });
  test("a reading stream nobody touches for over three minutes ends by itself", async () => {
    const f = await fixture(), lease = await f.orch.terminalControl(f.member.id, { action: "claim" });
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&size=core&purpose=read&lease=${lease.leaseId}`));
    const events: any[] = [];
    stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
    await until(() => events.some(e => e.type === "ready"));
    const base = Date.now(), now = spyOn(Date, "now");
    try {
      now.mockReturnValue(base + 100_000); stream.message(Buffer.from("\x1b[<64;1;1M")); stream.pong(); stream.check();
      await until(() => f.store.inputState(f.member.id).lease!.expiresAt === base + 400_000); // 휠도 조작권을 이어 간다
      now.mockReturnValue(base + 250_000); stream.pong(); stream.check();
      expect(events.some(e => e.type === "closed")).toBe(false);
      now.mockReturnValue(base + 301_000); stream.pong(); stream.check();
      expect(events.find(e => e.type === "closed")).toMatchObject({ reason: "timeout" });
    } finally { now.mockRestore(); }
    await stream.close();
  });
  const reader = async (f: Awaited<ReturnType<typeof fixture>>, claimId = "reader") => {
    const v2 = (action: "claim" | "release", id: string, purpose?: "read") => f.orch.terminalControlV2(f.member.id, { operationId: crypto.randomUUID(),
      expectedSessionGeneration: f.store.memberRevisions(f.member.id).sessionGeneration, claimId: id, ...(action === "claim" ? { action, ...(purpose ? { purpose } : {}) } : { action }) });
    const claim = await v2("claim", claimId, "read");
    expect(claim.status).toBe("applied");
    const claimed = f.store.inputState(f.member.id).lease!;
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&size=core&purpose=read&lease=${claimed.leaseId}`));
    const events: any[] = [];
    const open = async () => {
      stream.open({ send: (text: string) => events.push(JSON.parse(text)), sendBinary: () => {}, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 } as unknown as ServerWebSocket<SocketData>);
      await until(() => events.some(e => e.type === "ready"));
      return spyOn((stream as any).terminal, "write");
    };
    return { v2, claimed, manager, stream, events, open };
  };
  const text = (write: { mock: { calls: any[][] } }) => write.mock.calls.map(call => Buffer.from(call[0]).toString("latin1")).join("");
  test("a reading claim is short until its stream attaches, so an app that dies in between does not hold deliveries", async () => {
    const f = await fixture(), r = await reader(f);
    expect(r.claimed.expiresAt - Date.now()).toBeLessThanOrEqual(20_000);
    await r.open();
    expect(f.store.inputState(f.member.id).lease!.expiresAt - Date.now()).toBeGreaterThan(200_000);
  });
  test("a claim that arrives while the reader is still letting go waits for it instead of ending as unknown", async () => {
    const f = await fixture(true), r = await reader(f); await r.open();
    const release = r.v2("release", "reader");
    await until(() => f.store.inputState(f.member.id).lease === null);
    expect((f.orch as any).terminal.terminalMutations.has(f.member.id)).toBe(true);
    expect((await r.v2("claim", "other")).status).toBe("applied");
    expect((await release).status).toBe("applied");
    // 끝내 풀리지 않으면 엔진에 닿지 않은 거절이다. '결과 모름'이면 앱이 다음 조작을 막는다.
    (f.orch as any).terminal.terminalMutations.add(f.member.id);
    expect(await r.v2("claim", "other")).toMatchObject({ status: "refused", code: "TERMINAL_REFUSED", reason: "terminal_busy" });
    (f.orch as any).terminal.terminalMutations.delete(f.member.id);
  });
  test("starting input elsewhere takes over from a reader first returned to the bottom, but never from someone typing", async () => {
    const f = await fixture(), r = await reader(f), write = await r.open();
    r.stream.message(Buffer.from("\x1b[<64;1;1M".repeat(500)));
    await until(() => text(write).length > 0);
    expect(await r.v2("claim", "second-reader", "read")).toMatchObject({ status: "refused", reason: "terminal_lease_other" });
    f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "waits-for-both", wake: true });
    expect((await r.v2("claim", "typist")).status).toBe("applied");
    expect(r.events.at(-1)).toMatchObject({ type: "closed", reason: "lease_ended" });
    // ctrl+End 를 모르는 CLI 도 휠만으로 다 내려온다.
    expect(text(write).endsWith("\x1b[<65;1;1M".repeat(520) + "\x1b[1;5F\x1c")).toBe(true);
    await Bun.sleep(50);
    expect(f.sent).toHaveLength(0);
    expect(await r.v2("claim", "third")).toMatchObject({ status: "refused", reason: "terminal_lease_other" });
    expect((await r.v2("release", "typist")).status).toBe("applied");
    await until(() => f.sent.length === 1);
  });
  test("a reader who starts typing with the same lease is no longer moved aside", async () => {
    const f = await fixture(), r = await reader(f); await r.open();
    const typing = await r.manager.prepare(f.member.id, new URL(`http://localhost/?mode=control&lease=${r.claimed.leaseId}`));
    expect(r.events.at(-1)).toMatchObject({ type: "closed", reason: "replaced" });
    expect(await r.v2("claim", "other")).toMatchObject({ status: "refused", reason: "terminal_lease_other" });
    await typing.close();
  });
  test("answering an approval moves a reader aside, and leaves someone typing alone", async () => {
    const f = await fixture(), r = await reader(f); await r.open();
    let held: unknown;
    const answer = spyOn(f.runner, "answerApproval").mockImplementation(async () => { held = f.store.inputState(f.member.id).lease; return { ok: true,
      chosen: { n: 1, label: "Yes" }, prompt: { title: "Bash command", body: "ls", question: "Do you want to proceed?", options: [], fingerprint: "f" } } as any; });
    try {
      await f.orch.answerApproval(f.member.id, { fingerprint: "f", option: 1 });
      expect(held).toBeNull();
      expect(r.events.at(-1)).toMatchObject({ type: "closed", reason: "lease_ended" });
      expect((await r.v2("claim", "typist")).status).toBe("applied");
      await f.orch.answerApproval(f.member.id, { fingerprint: "f", option: 1 });
      expect(held).toMatchObject({ claimId: "typist" });
    } finally { answer.mockRestore(); }
  });
  test("a repaint whose first bytes arrive while the observer closes does not outlive it", async () => {
    const f = await fixture();
    const manager = new TerminalStreams(f.config, f.store, f.orch); cleanups.push(() => manager.close());
    const stream = await manager.prepare(f.member.id, new URL("http://localhost/?mode=observe")) as any;
    let output = "";
    stream.open({ send: () => {}, sendBinary: (bytes: Uint8Array) => { output += Buffer.from(bytes).toString(); }, ping: () => {}, close: () => {}, getBufferedAmount: () => 0 });
    await until(() => output.includes("hello"));
    const next = stream.repainting = stream.spawnObserver();
    const closing = stream.close();
    stream.observed(next, Buffer.from("late"));
    await closing;
    expect(alive(next.pid)).toBe(false);
  });
  test("integer size parsing", () => {
    expect(terminalSize(-5,999)).toEqual({cols:40,rows:200});
    for (const value of ["1.2","no",NaN,Infinity]) expect(()=>terminalSize(value,24)).toThrow();
  });
});
