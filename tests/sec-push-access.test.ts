// 0.5.0 보안 점검(알림): 끊은 iPhone 과 옛 접속 코드로 붙은 iPhone 에는 알림을 보내지 않는다. 다시 연결하면 스위치가 그대로 이어진다.
import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import type { APNsNotification } from "../server/push/apns.ts";
import { PushStore } from "../server/push/store.ts";
import { PushWorker } from "../server/push/worker.ts";
import { Store } from "../server/store.ts";
import { DEFAULT_PUSH_BUNDLE_ID, type PushDevice, type PushProviderStatus } from "../shared/push.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const CODE = "sec-push-fixture-code";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

async function fixture() {
  const runtime = createIsolatedRuntime();
  const env = runtime.childEnv();
  updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), db = openDb(config.dbPath), bus = new Bus();
  const providers: PushProviderStatus[] = (["sandbox", "production"] as const).map((environment) => ({ environment, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready", lastError: null }));
  const push = new PushStore(db, { providers: () => providers, sharedCode: () => config.accessCode });
  const store = new Store(db, bus);
  const sent: APNsNotification[] = [];
  const worker = new PushWorker(push, { status: () => providers, close: () => {}, send: async (one) => { sent.push(one); return { state: "accepted", reason: "accepted", status: 200 }; } });
  const start = () => startServer({ config, store, bus, orch: {} as OrchestratorApi, detectHosts: () => [], push: { store: push, providers: () => providers } });
  let server = await start();
  while (server.port === 7878) { await server.stop(); server = await start(); }
  cleanup.push(async () => { await worker.shutdown(); await server.stop(); db.close(); await runtime.stop(); });
  const base = `http://127.0.0.1:${server.port}`;
  const call = async <T>(key: string, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<T> => {
    const response = await fetch(base + path, { method, headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
    return response.json() as Promise<T>;
  };
  /** QR 로 연결해 그 기기만의 열쇠를 받는다. */
  const pair = async (): Promise<string> => {
    const { code } = await call<{ code: string }>(config.accessCode, "/api/pair/start", "POST");
    return ((await (await fetch(`${base}/pair/claim`, { method: "POST", body: JSON.stringify({ code, device: "iPhone" }) })).json()) as { accessCode: string }).accessCode;
  };
  const install = async (key: string, token: string): Promise<string> => {
    const id = randomUUID();
    const saved = await call<PushDevice>(key, `/api/push/devices/${id}`, "PUT", { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "sandbox", deviceToken: token, authorization: "authorized" });
    await call(key, `/api/push/devices/${id}`, "PATCH", { expectedRevision: saved.revision, enabled: true });
    return id;
  };
  /** 새 알림 하나를 만들고 실제로 나간 기기 토큰을 돌려준다. */
  let n = 0;
  const queue = () => { push.recordEvent({ sourceKey: `tailnet-off:${++n}`, kind: "tailnet_off", projectId: null, memberId: null, target: { screen: "home" }, occurredAt: push.timestamp() }); };
  const deliver = async () => { sent.length = 0; await worker.tick(); return sent.map((one) => one.deviceToken).sort(); };
  const notify = () => { queue(); return deliver(); };
  const deviceId = (key: string) => key.split(".")[1]!;
  return { config, db, push, call, pair, install, queue, deliver, notify, deviceId };
}

test("한 대를 끊으면 그 iPhone 에는 대기 중이던 알림도, 새 알림도 가지 않는다. 다른 기기는 그대로 받는다", async () => {
  const f = await fixture();
  const lost = await f.pair(), kept = await f.pair();
  const lostPhone = await f.install(lost, "aa"); await f.install(kept, "bb"); await f.install(CODE, "cc");
  expect(await f.notify()).toEqual(["aa", "bb", "cc"]);
  f.queue();
  await f.call(CODE, `/api/devices/${f.deviceId(lost)}`, "DELETE");
  expect(f.push.listDeliveries().filter((one) => one.deviceId === lostPhone).at(-1)?.state).toBe("cancelled");
  expect(await f.deliver()).toEqual(["bb", "cc"]);
  expect(await f.notify()).toEqual(["bb", "cc"]);
});

test("끊었던 iPhone 을 새 QR 로 다시 연결하면, 같은 토큰을 다시 올리지 않아도 자기 등록을 확인할 때 알림이 이어진다", async () => {
  const f = await fixture();
  const old = await f.pair(), phone = await f.install(old, "aa");
  await f.call(CODE, `/api/devices/${f.deviceId(old)}`, "DELETE");
  expect(await f.notify()).toEqual([]);
  // Mac 앱이 그 줄을 보거나 고쳐도 되살아나지 않는다.
  const mac = { "X-IAMCEO-App-Version": "0.4.0", "X-IAMCEO-App-Platform": "macos", "X-IAMCEO-API-Level": "1" };
  const row = await f.call<PushDevice>(CODE, `/api/push/devices/${phone}`, "GET", undefined, mac);
  await f.call(CODE, `/api/push/devices/${phone}`, "PATCH", { expectedRevision: row.revision, label: "옛 폰" }, mac);
  expect(await f.notify()).toEqual([]);
  const again = await f.pair();
  expect((await f.call<PushDevice>(again, `/api/push/devices/${phone}`)).enabled).toBe(true);
  expect(await f.notify()).toEqual(["aa"]);
});

test("접속 코드를 바꾸면 옛 코드로 올린 등록과 자격을 모르는 옛 등록에 보내지 않는다. 기기 열쇠로 올린 것은 그대로다", async () => {
  const f = await fixture();
  const key = await f.pair();
  await f.install(key, "aa"); const shared = await f.install(CODE, "bb"); const legacy = await f.install(CODE, "cc");
  // 이 판으로 올리기 전의 등록에는 자격이 없다. 올린 직후에는 예전처럼 받는다.
  f.db.query("UPDATE push_devices SET access_ref=NULL WHERE id=?").run(legacy);
  expect(await f.notify()).toEqual(["aa", "bb", "cc"]);
  f.queue();
  const { accessCode } = await f.call<{ accessCode: string }>(CODE, "/api/auth/rotate", "POST", {});
  expect(await f.deliver()).toEqual(["aa"]);
  expect(await f.notify()).toEqual(["aa"]);
  // 새 코드로 다시 붙은 iPhone 은 이어서 받는다.
  await f.call(accessCode, `/api/push/devices/${shared}`); await f.call(accessCode, `/api/push/devices/${legacy}`);
  expect(await f.notify()).toEqual(["aa", "bb", "cc"]);
});

test("기기 열쇠를 모두 끊으면 그 열쇠와 자격을 모르는 옛 등록에만 보내지 않는다", async () => {
  const f = await fixture();
  await f.install(await f.pair(), "aa"); await f.install(CODE, "bb"); const legacy = await f.install(CODE, "cc");
  f.db.query("UPDATE push_devices SET access_ref=NULL WHERE id=?").run(legacy);
  await f.call(CODE, "/api/devices", "DELETE");
  expect(await f.notify()).toEqual(["bb"]);
});

test("등록 자격은 어느 응답에도 싣지 않는다", async () => {
  const f = await fixture();
  const id = await f.install(CODE, "aa");
  for (const path of ["/api/push/devices", `/api/push/devices/${id}`]) expect(JSON.stringify(await f.call(CODE, path))).not.toMatch(/access|shared:/i);
});
