import { describe, expect, test } from "bun:test";
import { CORE_SIZE, CoreSupervisor, ensureCoreServer, writeCoreDefaults, type CoreSupervisorDeps } from "../server/core-supervisor.ts";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreError } from "../server/runner/core-client.ts";
import { deadSocket } from "./fixtures/core-harness.ts";
import type { RunnerMember, RunnerReattachResult } from "../server/runner/types.ts";
import { rejection, thrower } from "./fixtures/settle.ts";

const member = (id = "worker"): RunnerMember => ({ id, projectId: "project", sessionGeneration: 1, handle: id, name: id, cwd: "/private/tmp", sessionId: null, paneId: "existing", model: null, effort: null, subagentModel: null, permissionMode: "default", kind: "worker" });
function fixture(overrides: Partial<CoreSupervisorDeps> = {}) {
  let now = 0, starts = 0, reads = 0;
  let presence: Awaited<ReturnType<CoreSupervisorDeps["presence"]>> = "owned";
  let result: RunnerReattachResult = { outcome: "unknown", code: "down" };
  const supervisor = new CoreSupervisor({ now: () => now, retryMs: 10, pollMs: 10, presence: async () => presence,
    startOwned: async () => { starts++; }, reattachOwned: async () => { reads++; return result; }, ...overrides });
  return { supervisor, starts: () => starts, reads: () => reads, advance(ms = 100) { now += ms; }, presence(value: typeof presence) { presence = value; }, result(value: RunnerReattachResult) { result = value; } };
}

describe("core runtime supervisor", () => {
  test("initial bind failure recovers with no delivery queue and no CLI start", async () => {
    const f = fixture(); f.supervisor.watch(member()); await f.supervisor.tick();
    expect(f.supervisor.observations()[0]).toMatchObject({ outcome: "unknown", failures: 1, lastObservedAt: null });
    f.advance(); f.result({ outcome: "rejoined", started: { sessionId: "native", paneId: "existing", rejoined: true } }); await f.supervisor.tick();
    expect(f.reads()).toBe(2); expect(f.starts()).toBe(0);
    expect(f.supervisor.observations()[0]).toMatchObject({ outcome: "rejoined", failures: 0, lastObservedAt: 100 });
    await f.supervisor.shutdown();
  });
  test("only verified owned absence permits limited startup with backoff", async () => {
    const f = fixture(); f.supervisor.watch(member()); f.presence("unknown"); await f.supervisor.tick(); expect(f.starts()).toBe(0);
    f.presence("absent"); await f.supervisor.tick(); expect(f.starts()).toBe(1);
    await f.supervisor.tick(); expect(f.starts()).toBe(1);
    for (let i = 0; i < 8; i++) { f.advance(); await f.supervisor.tick(); }
    expect(f.starts()).toBe(3); await f.supervisor.shutdown();
  });
  test("owner conflict is observable and triggers neither start nor terminal lookup", async () => {
    const f = fixture(); f.presence("conflict"); f.supervisor.watch(member()); await f.supervisor.tick();
    expect(f.starts()).toBe(0); expect(f.reads()).toBe(0);
    expect(f.supervisor.observations()[0]).toMatchObject({ outcome: "conflict", code: "core_owner_conflict" }); await f.supervisor.shutdown();
  });
  test("concurrent ticks share one reattachment; unwatch discards its late result", async () => {
    let resolve!: (result: RunnerReattachResult) => void;
    let reads = 0;
    const f = fixture({ reattachOwned: () => { reads++; return new Promise(r => { resolve = r; }); } });
    f.supervisor.watch(member()); const a = f.supervisor.tick(), b = f.supervisor.tick(); await Bun.sleep(1);
    expect(a).toBe(b); expect(reads).toBe(1); f.supervisor.unwatch("worker");
    resolve({ outcome: "not_found", code: "missing" }); await a; expect(f.supervisor.observations()).toEqual([]); await f.supervisor.shutdown();
  });
  test("uncertain server startup is not replayed even if absence is reported again", async () => {
    let starts = 0; const f = fixture({ startOwned: async () => { starts++; throw new CoreError("timeout", "late daemon", true); } });
    f.presence("absent"); await f.supervisor.tick(); f.advance(); await f.supervisor.tick(); expect(starts).toBe(1); await f.supervisor.shutdown();
  });
  test("a new member generation rejects a late old reattachment", async () => {
    let resolve!: (result: RunnerReattachResult) => void;
    const f = fixture({ reattachOwned: () => new Promise(r => { resolve = r; }) }); f.supervisor.watch(member());
    const pending = f.supervisor.tick(); await Bun.sleep(1); f.supervisor.watch({ ...member(), sessionGeneration: 2 });
    resolve({ outcome: "rejoined", started: { sessionId: "old", paneId: "old" } }); await pending;
    expect(f.supervisor.observations()[0]).toMatchObject({ lastObservedAt: null, outcome: "unknown" }); await f.supervisor.shutdown();
  });
  test("startup rejects implicit and nonabsolute configuration before touching any endpoint", async () => {
    expect(await thrower(ensureCoreServer({}))).toThrow("explicit");
    expect(await thrower(ensureCoreServer({ socketPath: "relative.sock", session: "iamceo", configDir: "/private/tmp/config", stateDir: "/private/tmp/state" }))).toThrow("absolute");
  });
});

test("concurrent owned startup invokes only its fake executable once with isolated paths", async () => {
  const dir = mkdtempSync(join(tmpdir(), "iamceo-supervisor-"));
  try {
    const bin = join(dir, "fake-core"), marker = join(dir, "started");
    writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$HC_SOCKET" "$HC_SESSION" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" >> "' + marker + '"\nexit 1\n'); chmodSync(bin, 0o700);
    const options = { coreBin: bin, socketPath: join(dir, "c.sock"), session: "iamceo-test", stateDir: join(dir, "state"), configDir: join(dir, "config") };
    const one = ensureCoreServer(options), two = ensureCoreServer(options); expect(one).toBe(two);
    expect((await Promise.allSettled([one, two])).every(result => result.status === "rejected")).toBe(true);
    expect(readFileSync(marker, "utf8").trim().split("\n")).toEqual([options.socketPath, options.session, options.stateDir, options.configDir]);
    // 보는 화면이 없을 때의 크기가 새 세션 크기와 같아야, 보기만 해도 CLI 가 화면 전체를 다시 그리는 일이 없다.
    const settings = join(options.configDir, "herdr-core", "config.toml");
    expect(readFileSync(settings, "utf8")).toBe(`headless = "${CORE_SIZE.cols}x${CORE_SIZE.rows}"\n`);
    writeFileSync(settings, 'headless = "120x40"\n'); writeCoreDefaults(options.configDir);
    expect(readFileSync(settings, "utf8")).toBe('headless = "120x40"\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a connected hello timeout never invokes the startup executable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "iamceo-supervisor-")), sockets = new Set<Socket>();
  const server = createServer(socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.on("data", () => {}); });
  const path = join(dir, "c.sock"), marker = join(dir, "must-not-start"), bin = join(dir, "fake-core");
  writeFileSync(bin, '#!/bin/sh\nprintf started > "' + marker + '"\n'); chmodSync(bin, 0o700);
  await new Promise<void>(resolve => server.listen(path, resolve));
  try {
    expect(await rejection(ensureCoreServer({ coreBin: bin, socketPath: path, session: "iamceo-test", stateDir: join(dir, "state"), configDir: join(dir, "config") }))).toMatchObject({ kind: "timeout" });
    expect(existsSync(marker)).toBe(false);
  } finally { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

// 엔진이 강제로 죽으면(kill -9·충돌·전원 꺼짐) 소켓 파일이 남는다. Bun 1.3 은 그 연결을 ENOENT, 1.4 는 ECONNREFUSED(보통 파일이면 ENOTSOCK)로 알린다.
// 1.4 에서는 이것을 '살아 있을지 모름'으로 읽어, 사람이 소켓 파일을 지울 때까지 엔진이 켜지지 않았다.
for (const [what, leave] of [["죽은 엔진이 남긴 소켓", deadSocket], ["소켓 자리에 놓인 보통 파일", async (path: string) => { writeFileSync(path, "x"); }]] as const) {
  test(`${what}이 있어도 엔진을 다시 켠다`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "iamceo-supervisor-")), path = join(dir, "c.sock"), ready = join(dir, "ready.sock"), bin = join(dir, "fake-core");
    // 엔진은 켜지면서 제 소켓을 그 자리에 놓는다. 여기서는 이 시험이 듣고 있는 소켓을 그 자리로 옮긴다.
    writeFileSync(bin, `#!/bin/sh\n/bin/mv -f "${ready}" "${path}"\n`); chmodSync(bin, 0o700);
    const server = createServer(socket => socket.on("data", chunk => { socket.end(`${JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(String(chunk)).id, result: { generation: 1, version: "0", methods: [], features: [] } })}\n`); }));
    await new Promise<void>(resolve => server.listen(ready, resolve));
    try {
      await leave(path);
      expect(existsSync(path)).toBe(true);
      await ensureCoreServer({ coreBin: bin, socketPath: path, session: "iamceo-test", stateDir: join(dir, "state"), configDir: join(dir, "config") });
      expect(lstatSync(path).isSocket()).toBe(true);
      expect(existsSync(ready)).toBe(false);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
  });
}
