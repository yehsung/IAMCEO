// 0.5.0 보안 점검(네트워크): QR 교환 본문의 한도, 막힌 주소, 풀 수 없는 주소, 실패 기록의 상한.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { connect, type Socket } from "node:net";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { DeviceKeys } from "../server/devices.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { MAX_FAIL_ADDRESSES, Pairing } from "../server/pairing.ts";
import { Store } from "../server/store.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const CODE = "sec-net-fixture-code";
const auth = { Authorization: `Bearer ${CODE}` };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

async function fixture() {
  const runtime = createIsolatedRuntime();
  const env = runtime.childEnv();
  updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), bus = new Bus(), store = new Store(openDb(config.dbPath), bus);
  const start = () => startServer({ config, store, bus, orch: {} as OrchestratorApi, detectHosts: () => [], pairBodyTimeoutMs: 300 });
  let server = await start();
  while (server.port === 7878) { await server.stop(); server = await start(); }
  cleanup.push(async () => { await server.stop(); store.db.close(); await runtime.stop(); });
  const port = server.port, base = `http://127.0.0.1:${port}`;
  /** 글자 그대로 보내고 답의 첫 줄과, 서버가 연결을 닫을 때까지 걸린 시간을 돌려준다. 닫지 않으면 null. */
  const raw = (text: string, waitMs = 2_500) => new Promise<{ status: number; closedMs: number | null }>((resolve) => {
    const began = Date.now(); let got = ""; let done = false;
    const socket: Socket = connect(port, "127.0.0.1", () => socket.write(text));
    const finish = (closedMs: number | null) => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(got)?.[1] ?? 0), closedMs }); };
    const timer = setTimeout(() => finish(null), waitMs);
    socket.on("data", (chunk) => { got += chunk; });
    socket.on("close", () => finish(Date.now() - began));
    socket.on("error", () => finish(Date.now() - began));
  });
  const claim = (body: string) => fetch(`${base}/pair/claim`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const qr = async () => ((await (await fetch(`${base}/api/pair/start`, { method: "POST", headers: auth })).json()) as { code: string }).code;
  return { base, port, raw, claim, qr };
}

describe("QR 교환의 본문", () => {
  test("작은 본문만 받는다. 출시된 앱이 보내는 모양은 그대로 된다", async () => {
    const f = await fixture();
    const code = await f.qr();
    const big = await f.claim(JSON.stringify({ code, device: "x".repeat(9 * 1024) }));
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ code: "invalid_body" });
    // 너무 큰 요청은 그 QR 을 쓰지 않는다.
    const ok = await f.claim(JSON.stringify({ code, device: "iPhone" }));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { accessCode: string }).accessCode).toStartWith("dk1.");
  });

  test("길이를 적지 않고 나눠 보내도 받은 만큼으로 재고, 읽지 않은 본문의 연결은 닫는다", async () => {
    const f = await fixture();
    const chunk = "a".repeat(0x2800);
    const answer = await f.raw(`POST /pair/claim HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nTransfer-Encoding: chunked\r\n\r\n2800\r\n${chunk}\r\n`);
    expect(answer.status).toBe(413);
  });

  test("다 오지 않은 본문은 정한 시간 뒤에 그만 기다린다", async () => {
    const f = await fixture();
    const answer = await f.raw(`POST /pair/claim HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nContent-Length: 100\r\n\r\n{`, 12_000);
    expect(answer.status).toBe(408);
    expect(answer.closedMs).not.toBeNull();
  });

  test("막힌 주소는 본문을 기다리지 않고 429 로 답한다", async () => {
    const f = await fixture();
    for (let i = 0; i < 10; i++) expect((await f.claim(JSON.stringify({ code: "WRONGCOD" }))).status).toBe(401);
    expect((await f.claim(JSON.stringify({ code: "x".repeat(9 * 1024) }))).status).toBe(429);
    const unfinished = await f.raw(`POST /pair/claim HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nContent-Length: 100\r\n\r\n{`, 250);
    expect(unfinished.status).toBe(429);
  });
});

describe("풀 수 없는 주소", () => {
  test("Host 나 경로를 풀지 못하면 서버 기록 없이 400·403 으로 답한다", async () => {
    const f = await fixture();
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const host of ["a b", "%zz", "["]) {
        const { status } = await f.raw(`GET /api/health HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        expect([400, 403]).toContain(status);
      }
      const terminal = await f.raw(`GET /api/members/%zz/terminal/stream HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nAuthorization: Bearer ${CODE}\r\nConnection: close\r\n\r\n`);
      expect(terminal.status).toBe(400);
      expect(logged).not.toHaveBeenCalled();
    } finally { logged.mockRestore(); }
  });

  test("지금 받던 Host 이름은 그대로 받는다", async () => {
    const f = await fixture();
    for (const host of ["127.0.0.1", "localhost", "my_mac", "my-mac.local", "mac.tail0000.ts.net", "[::1]:7000"]) {
      expect((await f.raw(`GET /api/health HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)).status).toBe(200);
    }
    expect((await f.raw("GET /api/health HTTP/1.1\r\nHost: other.example\r\nConnection: close\r\n\r\n")).status).toBe(403);
  });
});

describe("실패 기록의 상한", () => {
  test("틀린 주소를 기억하는 수에 상한이 있고, 창이 지난 주소부터 지운다", () => {
    let now = 1_000_000;
    const pairing = new Pairing(() => now);
    for (let i = 0; i < 10; i++) pairing.claim("WRONGCOD", "old");
    expect(pairing.limited("old")).toBe(true);
    now += 6 * 60_000;
    expect(pairing.limited("old")).toBe(false);
    for (let i = 0; i < 10; i++) pairing.claim("WRONGCOD", "blocked");
    for (let i = 0; i < MAX_FAIL_ADDRESSES - 1; i++) pairing.claim("WRONGCOD", `address-${i}`);
    expect(pairing.trackedFailures).toBeLessThanOrEqual(MAX_FAIL_ADDRESSES);
    // 아직 막혀 있는 주소보다 창이 지난 주소를 먼저 지운다.
    expect(pairing.limited("blocked")).toBe(true);
  });

  test("틀린 시도가 몰려도 연결·코드 교체 기록은 남는다", async () => {
    const runtime = createIsolatedRuntime();
    const db = openDb(loadConfig(runtime.childEnv()).dbPath);
    cleanup.push(async () => { db.close(); await runtime.stop(); });
    let now = Date.parse("2026-12-01T00:00:00.000Z");
    const keys = new DeviceKeys(db, { now: () => now, limits: { maxEvents: 20, maxFailureEvents: 10 } });
    keys.issue({ name: "iPhone", address: "100.64.0.2", platform: "ios" });
    keys.recordRotation(null);
    for (let i = 0; i < 60; i++) { now += 1_000; keys.recordFailure("pair_failed", `100.64.1.${i}`); }
    keys.prune();
    const kinds = db.query<{ kind: string; n: number }, []>("SELECT kind, COUNT(*) AS n FROM auth_events GROUP BY kind").all();
    expect(Object.fromEntries(kinds.map((row) => [row.kind, row.n]))).toEqual({ paired: 1, code_rotated: 1, pair_failed: 10 });
  });
});
