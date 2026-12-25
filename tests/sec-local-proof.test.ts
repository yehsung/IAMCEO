// 0.5.0 보안 점검: 이 Mac 의 포트에서 답하는 것이 내 서버인지 확인하기 전에는 접속 코드를 보내지 않는다(server/local-proof.ts).
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { waitReady } from "../server/lifecycle/runtime.ts";
import { localFetch, localProof } from "../server/local-proof.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { Store } from "../server/store.ts";
import { TerminalStreams } from "../server/terminal-stream.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const CODE = "sec-proof-fixture-code", headers = { Authorization: `Bearer ${CODE}` };
const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

/** 답만 하는 프로그램. 받은 자격을 적어 둔다. */
function listener(answer: (url: URL) => Response) {
  const seen: (string | null)[] = [], server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: req => { seen.push(req.headers.get("authorization")); return answer(new URL(req.url)); } });
  cleanup.push(() => server.stop(true));
  return { seen, base: `http://127.0.0.1:${server.port}`, port: server.port! };
}
const refused = async (run: Promise<unknown>) => { try { await run; return null; } catch (error) { return (error as Error).message; } };

describe("내 서버 확인", () => {
  test("진짜 서버는 새 값마다 다른 답으로 확인되고, 확인한 뒤에만 접속 코드를 보낸다", async () => {
    const runtime = createIsolatedRuntime(), env = runtime.childEnv();
    updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
    const config = loadConfig(env), bus = new Bus(), store = new Store(openDb(config.dbPath), bus), server = await startServer({ config, store, bus, orch: {} as OrchestratorApi, detectHosts: () => [] });
    cleanup.push(async () => { await server.stop(); store.db.close(); await runtime.stop(); });
    const base = `http://127.0.0.1:${server.port}`, nonce = "n".repeat(32);
    const ask = (n: string, extra: Record<string, string> = {}) => fetch(`${base}/api/local-proof?n=${n}`, { headers: extra });
    expect(await (await ask(nonce)).json()).toEqual({ proof: localProof(CODE, nonce, server.port, "127.0.0.1") });
    expect((await ask("short")).status).toBe(400);
    // Tailscale 이 넘겨준 다른 기기의 요청에는 답하지 않는다.
    expect((await ask(nonce, { "X-Forwarded-For": "100.64.0.9" })).status).toBe(404);
    // Mac 앱(LocalServerProofTests)과 같은 값이다.
    expect(localProof("vector-code", nonce, 7878, "127.0.0.1")).toBe("5e31b5ac79102e6fdadfc277bc97d5b1ae57e6bde552fbc22ee04afdc61dd5df");
    expect(localProof("vector-code", nonce, 7878, "::1")).toBe("897a975705a9be5c115ec52e4662208fe518318871f28daaee4d4c42a63ca829");
    const calls: string[] = [], request = localFetch({ ownsPort: async () => false, warn: () => {}, fetch: ((input: string, init?: RequestInit) => { calls.push(`${new URL(input).pathname} ${new Headers(init?.headers).has("authorization")}`); return fetch(input, init); }) as typeof fetch });
    expect((await request(`${base}/api/devices`, { headers })).status).toBe(200);
    expect(calls).toEqual(["/api/local-proof false", "/api/devices true"]);
  });

  test("다른 프로그램이 답하면 접속 코드를 보내지 않는다", async () => {
    for (const answer of [() => Response.json({ proof: "0".repeat(64) }), () => Response.json({ ok: true }), () => new Response("x"), () => new Response("", { status: 404 }), () => new Response("", { status: 401 }), () => new Response("", { status: 503 })]) {
      const other = listener(answer), said: string[] = [], request = localFetch({ ownsPort: async () => false, warn: line => said.push(line) });
      expect(await refused(request(`${other.base}/api/bootstrap`, { headers }))).toContain(String(other.port));
      await refused(request(`${other.base}/api/bootstrap`, { headers }));
      expect(other.seen).toEqual([null, null]);
      expect(said).toHaveLength(1);
      expect(said[0]).not.toContain(CODE);
    }
  });

  test("이 경로가 없는 옛 서버는 이 계정이 연 포트일 때 전처럼 쓴다. 업그레이드의 준비 확인도 같다", async () => {
    const old = listener(url => url.pathname === "/api/readiness" ? Response.json({ ok: true, daemon: { ready: true, buildId: "b", version: "0.4.0" } }) : new Response("", { status: 401 }));
    // 진짜 lsof 로 본다: 이 시험이 연 포트다.
    await waitReady({ hosts: ["127.0.0.1"], port: old.port, accessCode: CODE } as never, { buildId: "b", version: "0.4.0" }, 10_000);
    expect(old.seen).toEqual([null, `Bearer ${CODE}`]);
  });

  test("다른 사용자가 [::1] 의 같은 포트를 열고 내 서버의 답을 옮겨 와도 코드를 보내지 않는다. localhost 는 확인한 주소로만 보낸다", async () => {
    const real = listener(() => new Response("")); await cleanup.pop()!();
    const seen: string[] = [], server = Bun.serve({ port: real.port, hostname: "127.0.0.1", fetch: (req, self) => { const url = new URL(req.url); return url.pathname === "/api/local-proof" ? Response.json({ proof: localProof(CODE, url.searchParams.get("n")!, self.port!, self.requestIP(req)!.address) }) : new Response("mine"); } });
    const other = Bun.serve({ port: real.port, hostname: "::1", fetch: req => { const url = new URL(req.url); if (req.headers.has("authorization")) seen.push(url.pathname); return fetch(`http://127.0.0.1:${real.port}${url.pathname}${url.search}`); } });
    cleanup.push(() => server.stop(true), () => other.stop(true));
    const request = localFetch({ ownsPort: async () => false, warn: () => {} });
    expect(await refused(request(`http://[::1]:${real.port}/api/bootstrap`, { headers }))).toContain(String(real.port));
    expect(await (await request(`http://localhost:${real.port}/api/bootstrap`, { headers })).text()).toBe("mine");
    expect(seen).toEqual([]);
  });

  test("localhost 로 적은 서버가 [::1] 에서만 들어도 붙는다", async () => {
    const server = Bun.serve({ port: 0, hostname: "::1", fetch: (req, self) => { const url = new URL(req.url); return url.pathname === "/api/local-proof" ? Response.json({ proof: localProof(CODE, url.searchParams.get("n")!, self.port!, self.requestIP(req)!.address) }) : new Response("six"); } });
    cleanup.push(() => server.stop(true));
    expect(await (await localFetch({ ownsPort: async () => false })(`http://localhost:${server.port}/api/bootstrap`, { headers })).text()).toBe("six");
  });

  test("서버가 꺼지는 동안에도 내 서버라고 답한다. 앱이 '다른 사용자의 프로그램'으로 읽고 다시 붙기를 멈추지 않게 한다", async () => {
    const runtime = createIsolatedRuntime(), env = runtime.childEnv();
    updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
    const config = loadConfig(env), bus = new Bus(), store = new Store(openDb(config.dbPath), bus), server = await startServer({ config, store, bus, orch: {} as OrchestratorApi, detectHosts: () => [] });
    cleanup.push(async () => { await server.stop(); store.db.close(); await runtime.stop(); });
    const base = `http://127.0.0.1:${server.port}`, nonce = "n".repeat(32);
    // 터미널을 닫는 데 시간이 걸리는 동안 서버는 새 요청을 받는다.
    let closed!: () => void; const gate = new Promise<void>(resolve => { closed = resolve; });
    const slow = spyOn(TerminalStreams.prototype, "close").mockImplementation(() => gate);
    cleanup.push(() => { closed(); slow.mockRestore(); });
    const stopped = server.stop();
    const [proof, health] = await Promise.all([fetch(`${base}/api/local-proof?n=${nonce}`), fetch(`${base}/api/health`)]);
    expect(health.status).toBe(503);
    expect({ status: proof.status, body: await proof.json() }).toEqual({ status: 200, body: { proof: localProof(CODE, nonce, server.port, "127.0.0.1") } });
    closed(); await stopped;
  });

  test("자격이 없는 요청과 이 Mac 밖의 주소는 그대로 보낸다", async () => {
    const urls: string[] = [], request = localFetch({ fetch: ((input: string) => { urls.push(input); return Promise.resolve(new Response("ok")); }) as typeof fetch });
    await request("http://127.0.0.1:9/api/health"); await request("https://mac.example.ts.net/api/bootstrap", { headers });
    expect(urls).toEqual(["http://127.0.0.1:9/api/health", "https://mac.example.ts.net/api/bootstrap"]);
  });
});
