import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { startOpsRuntime, shutdownWithinBudget, waitForReadiness } from "../bin/iamceo.ts";
import { loadConfig, updateConfigFile, type Config } from "../server/config.ts";
import { acquireHomeOwner } from "../server/home-owner.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { startServer } from "../server/http.ts";
import { openDb } from "../server/db.ts";
import { Bus } from "../server/bus.ts";
import { Store } from "../server/store.ts";
import { FilePublication, prepareImport, writePublicationManifest, type PublicationManifest } from "../server/files.ts";
import { createStorageReferences, STAGING_GRACE_MS } from "../server/storage-maintenance.ts";
import { BackupManager, verifyBackup } from "../server/backup.ts";
import { DEFAULT_PUSH_BUNDLE_ID } from "../shared/push.ts";
import type { APNsNotification, APNsResult } from "../server/push/apns.ts";

const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop(); });
function config(): Config {
  const home = mkdtempSync("/private/tmp/iamceo-ops-");
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0", IAMCEO_HERDR_SOCKET: join(home, "no-herdr.sock"),
    IAMCEO_CORE_SOCKET: join(home, "no-core.sock"), IAMCEO_CORE_BIN: "/usr/bin/false", IAMCEO_CLAUDE_BIN: "/usr/bin/false", IAMCEO_CODEX_BIN: "/usr/bin/false", IAMCEO_GEMINI_BIN: "/usr/bin/false" };
  updateConfigFile({ hosts: ["127.0.0.1"] }, env);
  return loadConfig(env);
}
const fakeOrchestrator = (settings: Config, store: Store) => new Orchestrator({ config: settings, store,
  runners: new Map(), agentTools: { listAgentTools: () => [], handleAgentTool: async () => ({ text: "" }) } });
function client(send: (notification: APNsNotification) => Promise<APNsResult> = async () => ({ state: "accepted", reason: "accepted", status: 200 })) {
  let closed = 0;
  return { send, status: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }],
    close() { closed++; }, get closed() { return closed; } };
}

describe("operations runtime", () => {
  test("shutdown signal closes ingress during pending initialization without releasing DB ownership early", async () => {
    const settings = config();
    const shutdown = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const initializing = new Promise<void>(resolve => { entered = resolve; });
    let server!: Awaited<ReturnType<typeof startServer>>;
    const starting = startOpsRuntime(settings, { signal: shutdown.signal, client: client(),
      createOrchestrator: (c, state) => {
        const orch = fakeOrchestrator(c, state);
        orch.initializeRuntime = async () => { entered(); await gate; };
        orch.recover = async () => { throw new Error("Recovery must not start after shutdown was requested"); };
        return orch;
      },
      startServer: async context => { server = await startServer(context); return server; },
    });
    await initializing;
    const stop = spyOn(server, "stop");
    try {
      shutdown.abort();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(() => acquireHomeOwner(settings.home)).toThrow("다른 작업");
    } finally { release(); }
    const runtime = await starting;
    stops.push(runtime.stop);
    await runtime.stop();
    expect(existsSync(join(settings.home, "backups"))).toBe(false);
    using owner = acquireHomeOwner(settings.home);
  });

  test("인터넷 연결 감시: 넣은 서버만 지켜보고, 껐다 켜다 만 Wi-Fi 를 뜨자마자 켜며, 상태와 설정이 API 로 오간다", async () => {
    const settings = config(), detached: string[][] = [];
    const network = { detach: (argv: string[]) => { detached.push(argv); }, connect: async () => true,
      read: async (argv: string[]) => ({ code: 0, out: argv[0] === "/sbin/route" ? "gateway: 192.0.2.1\n  interface: en9\n" : argv[0] === "/sbin/ping" ? "20 packets transmitted, 19 packets received, 5.0% packet loss\n" : "Hardware Port: Wi-Fi\nDevice: en9\n" }) };
    writeFileSync(join(settings.home, "wifi-reconnect"), "en9");
    const runtime = await startOpsRuntime(settings, { client: client(), createOrchestrator: (c, store) => {
      const orch = fakeOrchestrator(c, store);
      // 세션을 되살리기 전에 켠다.
      orch.initializeRuntime = async () => { expect(detached.map(argv => argv.at(-3))).toEqual(["on"]); };
      return orch;
    }, network });
    stops.push(runtime.stop);
    const call = async (path: string, init: RequestInit = {}) => (await fetch(`http://127.0.0.1:${runtime.server.port}${path}`, { ...init, headers: { Authorization: `Bearer ${settings.accessCode}`, "Content-Type": "application/json" } })).json() as Promise<any>;
    expect((await call("/api/host")).link).toBeUndefined();
    for (const end = Date.now() + 15_000; !(await call("/api/host")).link && Date.now() < end;) await Bun.sleep(200);
    expect((await call("/api/host")).link).toEqual({ kind: "wifi", loss: 5, state: "good", since: expect.any(String), lastReconnectAt: null, lastReconnectWorked: null, autoReconnect: true });
    expect(await call("/api/settings", { method: "PUT", body: JSON.stringify({ wifiReconnect: false }) })).toMatchObject({ wifiReconnect: false });
    await Bun.sleep(3_100);
    expect((await call("/api/host")).link.autoReconnect).toBe(false);
    // 옛 앱은 이 칸 없이 보낸다. 고른 값은 그대로다.
    expect(await call("/api/settings", { method: "PUT", body: JSON.stringify({ notifyMac: false }) })).toMatchObject({ wifiReconnect: false });
    expect(await call("/api/settings", { method: "PUT", body: JSON.stringify({ wifiReconnect: "no" }) })).toMatchObject({ code: expect.any(String) });
  });

  test("명령을 넣지 않은 서버(시험 서버)는 연결을 재지도 Wi-Fi 를 건드리지도 않는다", async () => {
    const settings = config(); writeFileSync(join(settings.home, "wifi-reconnect"), "en9");
    const runtime = await startOpsRuntime(settings, { client: client(), createOrchestrator: fakeOrchestrator }); stops.push(runtime.stop);
    const host = await (await fetch(`http://127.0.0.1:${runtime.server.port}/api/host`, { headers: { Authorization: `Bearer ${settings.accessCode}` } })).json() as Record<string, unknown>;
    expect("link" in host).toBe(false); expect(readFileSync(join(settings.home, "wifi-reconnect"), "utf8")).toBe("en9");
  });

  test("runtime attributes slow onTick work to its timer", async () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    let orch!: Orchestrator;
    const runtime = await startOpsRuntime(config(), { client: client(), createOrchestrator: (c, store) => {
      orch = fakeOrchestrator(c, store);
      Reflect.set(orch, "onTick", () => {
        const until = performance.now() + 820;
        while (performance.now() < until) { /* injected synchronous timer workload */ }
      });
      return orch;
    } });
    stops.push(runtime.stop);
    try {
      (Reflect.get(orch, "onTick") as () => void).call(orch);
      await Bun.sleep(20);
      expect(warnings.mock.calls.some(([line]) => String(line).includes("slow timer:onTick"))).toBe(true);
      expect(warnings.mock.calls.some(([line]) => String(line).includes("lag work=timer:onTick"))).toBe(true);
    } finally { await runtime.stop(); warnings.mockRestore(); }
  });

  test("runtime initialization gates sync and status; ready does not await backup or sweep", async () => {
    const settings = config();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const initializing = new Promise<void>(resolve => { entered = resolve; });
    let origin = "";
    const starting = startOpsRuntime(settings, {
      client: client(),
      createOrchestrator: (c, store) => {
        const orch = fakeOrchestrator(c, store);
        orch.initializeRuntime = async () => { entered(); await gate; };
        return orch;
      },
      startServer: async context => {
        const server = await startServer(context);
        origin = server.urls[0]!;
        return server;
      },
    });
    await initializing;
    try {
      for (const path of ["/api/sync", "/api/readiness", "/api/runtime"]) {
        const response = await fetch(origin + path, { headers: { Authorization: `Bearer ${settings.accessCode}` } });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: "서버를 시작하는 중입니다", code: "STARTING" });
      }
    } finally { release(); }
    const runtime = await starting;
    stops.push(runtime.stop);
    expect(runtime.startupMs).toBeGreaterThan(0);
    expect(existsSync(join(settings.home, "backups"))).toBe(false);
    expect((await fetch(origin + "/api/readiness", { headers: { Authorization: `Bearer ${settings.accessCode}` } })).status).toBe(200);
    await runtime.stop();
    expect(existsSync(join(settings.home, "backups"))).toBe(false);
  });

  test("production assembly records in the domain transaction, mounts authenticated push HTTP, wakes only after commit and backs up", async () => {
    const settings = config();
    const sent: APNsNotification[] = [];
    const provider = client(async (notification) => { expect(runtime.store.db.inTransaction).toBe(false); sent.push(notification); return { state: "accepted", reason: "accepted", status: 200 }; });
    const runtime = await startOpsRuntime(settings, { createOrchestrator: fakeOrchestrator, client: provider });
    stops.push(runtime.stop);
    expect(runtime.server.port).not.toBe(7878);
    expect(() => acquireHomeOwner(settings.home)).toThrow("다른 작업");
    const headers = { Authorization: `Bearer ${settings.accessCode}` };
    const origin = runtime.server.urls[0]!;
    expect((await fetch(`${origin}/api/push/status`)).status).toBe(401);
    expect((await fetch(`${origin}/api/push/status`, { headers })).status).toBe(200);
    await waitForReadiness({ ...settings, port: runtime.server.port }, { timeoutMs: 1_000 });
    const device = runtime.push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID,
      environment: "sandbox", deviceToken: "aabb", authorization: "authorized" });
    runtime.push.patchDevice(device.id, { expectedRevision: device.revision, enabled: true });
    const member = runtime.store.createMember({ projectId: "hq", handle: "w", name: "직원", kind: "worker", origin: "manual" });
    expect(() => runtime.store.transaction(() => {
      runtime.store.createDecision({ projectId: "hq", memberId: member.id, who: member.name, title: "rollback" });
      throw new Error("rollback");
    })).toThrow("rollback");
    expect(runtime.push.listEvents()).toHaveLength(0);
    runtime.store.createDecision({ projectId: "hq", memberId: member.id, who: member.name, title: "private ask" });
    const deadline = Date.now() + 2_000;
    while (!sent.length && Date.now() < deadline) await Bun.sleep(10);
    expect(sent).toHaveLength(1);
    const snapshot = await runtime.backups.run(true);
    expect(verifyBackup(snapshot!.directory).manifest.database.size).toBeGreaterThan(0);
    expect(readdirSync(join(settings.home, "backups")).some((name) => name.startsWith("snapshot-"))).toBe(true);
    await runtime.stop(); await runtime.stop();
    expect(provider.closed).toBe(1);
    using owner = acquireHomeOwner(settings.home);
  });

  test("home lock precedes DB/schema access, and DB/HTTP/recovery failures release every resource", async () => {
    const settings = config();
    writeFileSync(settings.dbPath, "not a database");
    using first = acquireHomeOwner(settings.home);
    await expect(startOpsRuntime(settings)).rejects.toThrow("다른 작업");
    first.release();
    await expect(startOpsRuntime(settings)).rejects.toThrow();
    using next = acquireHomeOwner(settings.home);
    next.release();
    for (const phase of ["HTTP", "initialize", "recover"]) {
      const clean = config(); const provider = client();
      let serverStopped = false; let shutdown = false;
      await expect(startOpsRuntime(clean, { client: provider,
        createOrchestrator: (c, store) => {
          const orch = fakeOrchestrator(c, store);
          const stop = orch.shutdown.bind(orch);
          orch.shutdown = async () => { shutdown = true; await stop(); };
          if (phase === "initialize") orch.initializeRuntime = async () => { throw new Error(phase); };
          if (phase === "recover") orch.recover = async () => { throw new Error(phase); };
          return orch;
        },
        startServer: async (context) => {
          if (phase === "HTTP") throw new Error(phase);
          const server = await startServer(context);
          return { ...server, stop: async () => { serverStopped = true; await server.stop(); } };
        },
      })).rejects.toThrow(phase);
      expect(provider.closed).toBe(1); expect(shutdown).toBe(true);
      expect(serverStopped).toBe(phase !== "HTTP");
      using owner = acquireHomeOwner(clean.home);
    }
  });

  test("pending receipts are unknown before runtime initialization and durable leases survive", async () => {
    const settings = config(); const db = openDb(settings.dbPath); const store = new Store(db, new Bus());
    // 조작권은 그것을 얻은 터미널에 묶인다: 명부의 지금 터미널이 그 터미널일 때만 유효하다.
    const member = store.createMember({ projectId: "hq", handle: "w", name: "직원", kind: "worker", origin: "manual", paneId: "terminal" });
    const operationId = randomUUID();
    store.beginOperation({ operationId, kind: "terminal_control", projectId: "hq", memberId: member.id, request: { text: "never replay" } });
    const identity = { terminalId: "terminal", sessionGeneration: store.memberRevisions(member.id).sessionGeneration, sessionId: null, process: null };
    // Store owns serialization; the runtime never edits/replaces the lease journal.
    store.saveLease({ memberId: member.id, claimId: "claim", leaseId: "lease", identity,
      expiresAt: Date.now() + 60_000, lastInputSequence: 3 });
    db.close();
    const calls: string[] = [];
    const runtime = await startOpsRuntime(settings, { client: client(), createOrchestrator: (c, state) => {
      const orch = fakeOrchestrator(c, state);
      orch.initializeRuntime = async () => {
        calls.push("initialize");
        expect(state.getOperation(operationId)?.status).toBe("unknown");
        expect(state.inputState(member.id).lease?.claimId).toBe("claim");
      };
      const recover = orch.recover.bind(orch);
      orch.recover = async () => { calls.push("recover"); await recover(); };
      return orch;
    } });
    stops.push(runtime.stop);
    expect(calls).toEqual(["initialize", "recover"]);
    expect(runtime.store.getOperation(operationId)?.status).toBe("unknown");
    expect(runtime.store.inputState(member.id).lease?.lastInputSequence).toBe(3);
    // 그 터미널이 명부에서 사라지면(끝난 것이 확인돼 비워졌거나 새 터미널로 바뀜) 남은 줄은 조작권이 아니다. 만료(여기서는 60초)를 기다리지 않는다.
    runtime.store.patchMember(member.id, { paneId: null });
    expect(runtime.store.inputState(member.id).lease).toBeNull();
    runtime.store.patchMember(member.id, { paneId: "another-terminal" });
    expect(runtime.store.inputState(member.id).lease).toBeNull();
    // 새 터미널에서는 다른 조작권을 곧바로 얻을 수 있다(옛 줄이 막지 않는다).
    runtime.store.saveLease({ memberId: member.id, claimId: "next-claim", leaseId: "next-lease", identity: { ...identity, terminalId: "another-terminal" }, expiresAt: Date.now() + 60_000, lastInputSequence: 0 });
    expect(runtime.store.inputState(member.id).lease?.claimId).toBe("next-claim");
  });

  test("DB 를 열 때는 남긴 30일 지난 이주 전 사본을, 도는 서버의 저장소 정리가 지운다(DB 판이 오르지 않아도)", async () => {
    const settings = config(), day = 86_400_000, now = Date.now();
    openDb(settings.dbPath).close();
    const copy = (name: string, at: number) => { writeFileSync(join(settings.home, name), name); utimesSync(join(settings.home, name), at / 1000, at / 1000); return name; };
    const old = copy(`iamceo.db.pre-v33-${now - 31 * day}-0000000a.bak`, now - 31 * day), secretary = copy(`iamceo.db.before-secretary-${now - 31 * day}.bak`, now - 31 * day);
    const recent = copy(`iamceo.db.pre-v33-${now - 2 * day}-0000000b.bak`, now - 2 * day);
    await new BackupManager({ home: settings.home, backupDir: join(settings.home, "backups"), now: () => new Date(now - day), offload: false }).run(true);
    const runtime = await startOpsRuntime(settings, { client: client(), createOrchestrator: fakeOrchestrator, sweepIntervalMs: 20, maintenanceDelayMs: 100 });
    stops.push(runtime.stop);
    expect(existsSync(join(settings.home, old))).toBe(true);
    const deadline = Date.now() + 5_000;
    while (existsSync(join(settings.home, secretary)) && Date.now() < deadline) await Bun.sleep(10);
    expect(readdirSync(settings.home).filter(name => name.endsWith(".bak"))).toEqual([recent]);
  });

  test("periodic backups and conservative storage sweep run under ownership and stop with the runtime", async () => {
    const settings = config();
    const source = join(settings.home, "fixture.txt"); writeFileSync(source, "failed upload");
    const db = openDb(settings.dbPath); const store = new Store(db, new Bus());
    const publication = new FilePublication(settings.uploadsDir);
    await publication.stagePath(prepareImport(source));
    publication.fail(createStorageReferences(store, settings.inboxDir));
    const manifest = JSON.parse(readFileSync(join(publication.directory, "manifest.json"), "utf8")) as PublicationManifest;
    writePublicationManifest(publication.directory, { ...manifest, createdAt: Date.now() - STAGING_GRACE_MS - 10_000,
      failedAt: Date.now() - STAGING_GRACE_MS - 1_000 });
    db.close();
    const runtime = await startOpsRuntime(settings, { client: client(), createOrchestrator: fakeOrchestrator,
      backupPolicy: { intervalMs: 20 }, sweepIntervalMs: 20, maintenanceDelayMs: 10 });
    stops.push(runtime.stop);
    expect(existsSync(publication.directory)).toBe(true);
    expect(existsSync(join(settings.home, "backups"))).toBe(false);
    const maintenanceDeadline = Date.now() + 2_000;
    while (existsSync(publication.directory) && Date.now() < maintenanceDeadline) await Bun.sleep(10);
    expect(existsSync(join(settings.uploadsDir, ".quarantine", manifest.id))).toBe(true);
    expect(existsSync(publication.directory)).toBe(false);
    expect(runtime.storage.usage().quarantine.files).toBeGreaterThan(0);
    const initial = readdirSync(join(settings.home, "backups")).filter(name => name.startsWith("snapshot-"));
    const deadline = Date.now() + 2_000;
    let later = initial;
    while (Date.now() < deadline && later.join() === initial.join()) {
      await Bun.sleep(20);
      later = readdirSync(join(settings.home, "backups")).filter(name => name.startsWith("snapshot-"));
    }
    expect(later).not.toEqual(initial);
    await runtime.stop();
    const stopped = readdirSync(join(settings.home, "backups"));
    await Bun.sleep(50);
    expect(readdirSync(join(settings.home, "backups"))).toEqual(stopped);
  });

  test("shutdown drains the active APNs attempt as unknown within the shared 15-second budget", async () => {
    const settings = config(); let sending!: () => void;
    const entered = new Promise<void>(resolve => { sending = resolve; });
    const provider = client(async () => { sending(); return new Promise<APNsResult>(() => {}); });
    const runtime = await startOpsRuntime(settings, { client: provider, createOrchestrator: fakeOrchestrator });
    stops.push(runtime.stop);
    const device = runtime.push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID,
      environment: "sandbox", deviceToken: "aabb", authorization: "authorized" });
    runtime.push.patchDevice(device.id, { expectedRevision: device.revision, enabled: true });
    const member = runtime.store.createMember({ projectId: "hq", handle: "w", name: "직원", kind: "worker", origin: "manual" });
    runtime.store.createDecision({ projectId: "hq", memberId: member.id, who: member.name, title: "private ask" });
    await entered;
    const started = Date.now();
    await shutdownWithinBudget(runtime.stop);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(provider.closed).toBe(1);
    const db = openDb(settings.dbPath);
    try { expect(db.query<{ state: string }, []>("SELECT state FROM push_deliveries").get()?.state).toBe("unknown"); }
    finally { db.close(); }
  }, 12_000);

  test("one shutdown deadline bounds concurrent cleanup and surfaces failures", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const started = Date.now();
    // 명령줄 문구는 실행 환경의 언어를 따른다(server/cli-text.ts).
    await expect(shutdownWithinBudget(() => pending, 30)).rejects.toThrow(/종료 예산|15-second budget/);
    // 30ms 한도로 끝났는가. 기본 예산(15초)과만 갈리면 된다.
    expect(Date.now() - started).toBeLessThan(5_000);
    finish();
    await expect(shutdownWithinBudget(async () => { throw new Error("cleanup failed"); })).rejects.toThrow("cleanup failed");
  });
});

test("0.3.4: 실행기가 APNs 키를 위젯·실시간 표시의 보내기에 잇는다. 키를 내주지 않는 보내기면 받지 않는다", async () => {
  const pushAvailable = async (sender: ReturnType<typeof client> & { signer?: (environment: string) => never | null }) => {
    let available: boolean | undefined;
    const runtime = await startOpsRuntime(config(), { client: sender, createOrchestrator: fakeOrchestrator,
      startServer: async context => { available = context.glanceSender?.available("production"); return startServer(context); } });
    await runtime.stop();
    return available;
  };
  expect(await pushAvailable(client())).toBe(false);
  const asked: string[] = [];
  const signer = (environment: string) => { asked.push(environment); return {} as never; };
  expect(await pushAvailable({ ...client(), signer })).toBe(true);
  expect(asked).toContain("production");
});
