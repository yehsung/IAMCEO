// 0.4.0 S10: 미리 보기 문(server/preview-proxy.ts)과 프로그램 경로(server/routes/programs.ts). 문과 서버는 진짜이고 이 Mac 안에서만 듣는다.
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, connect, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { DeviceKeys } from "../server/devices.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { PREVIEW_LIMITS, PreviewDoor, previewHost, previewNames, type PreviewDoorDeps } from "../server/preview-proxy.ts";
import { forgetFlow, projectFlows } from "../server/project-flow.ts";
import type { PreviewTarget } from "../server/runs.ts";
import type { ServerCapabilities } from "../shared/operations.ts";
import type { LeftoverList, PreviewTicket, ProgramRun } from "../shared/types.ts";
import { rejection } from "./fixtures/settle.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { alive, cleanup, fakeTable, fixture, STOP, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();
const ready = capabilities();

/** 문에 붙어 CONNECT 한 줄을 보내고 첫 답을 받는다. */
async function tunnel(ticket: Partial<PreviewTicket> & { proxyPort: number }, target?: string, auth?: string | null, host = "127.0.0.1") {
  const socket = connect({ host, port: ticket.proxyPort });
  cleanup(() => socket.destroy());
  let closed = false, buffer = "";
  socket.on("close", () => { closed = true; }).on("error", () => { closed = true; }).on("data", chunk => { buffer += chunk.toString("utf8"); });
  await new Promise<void>((done, fail) => socket.once("connect", done).once("error", fail));
  const credential = auth === undefined ? `Basic ${Buffer.from(`${ticket.username}:${ticket.password}`).toString("base64")}` : auth;
  const at = target ?? `${ticket.host}:${ticket.port}`;
  socket.write(`CONNECT ${at} HTTP/1.1\r\nHost: ${at}\r\n${credential ? `Proxy-Authorization: ${credential}\r\n` : ""}\r\n`);
  await until(() => closed || buffer.includes("\r\n\r\n"), "문의 답");
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(buffer)?.[1] ?? 0);
  buffer = buffer.slice(buffer.indexOf("\r\n\r\n") + 4);
  return { status, socket, closed: () => closed, get body() { return buffer; }, async get(path: string) {
    buffer = "";
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${at}\r\nConnection: close\r\n\r\n`);
    await until(() => closed, "본문"); return buffer;
  } };
}

/** 프로그램 대신 되울리는 서버 하나를 둔 문. */
async function door(extra: Partial<PreviewDoorDeps> = {}) {
  const echo = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => new Response("화면 " + new URL(req.url).pathname) });
  cleanup(() => echo.stop(true));
  const reserve = createServer(); await new Promise<void>(done => reserve.listen(0, "127.0.0.1", done)); cleanup(() => { reserve.close(); });
  const state = { target: { hosts: ["127.0.0.1"], port: echo.port! } as PreviewTarget | null, now: Date.now(), wanted: true, hosts: ["127.0.0.1"], used: 0 };
  const one = new PreviewDoor({ runs: { previewTarget: async () => state.target, used: () => { state.used++; } }, serverPort: () => (reserve.address() as { port: number }).port, hosts: () => state.hosts, wanted: () => state.wanted, now: () => state.now, ...extra });
  cleanup(() => one.close());
  await one.sync();
  const issue = (runId = "run_1", device?: string) => one.issue(runId, device, "127.0.0.1", () => true);
  return { one, state, issue, echo, serverPort: (reserve.address() as { port: number }).port };
}
const codeOf = async (work: Promise<unknown>) => { try { await work; return null; } catch (error) { return (error as { code?: string }).code; } };

describe("문", () => {
  test("표에 적힌 주소로만 잇는다. 이름 둘 다 되고, 같은 프로그램은 늘 같은 이름이다", async () => {
    const f = await door(), ticket = await f.issue();
    // bun 의 toMatchObject 는 견본(stringMatching)을 받은 값에 써 넣는다. 표는 뒤에서 쓰므로 칸마다 견준다.
    expect(ticket.host).toMatch(/^r[0-9a-f]{16}\.localhost$/);
    expect(ticket.address).toMatch(/^10\.\d+\.\d+\.\d+$/);
    expect([ticket.port, ticket.proxyPort]).toEqual([f.echo.port!, f.one.proxyPort]);
    expect(Buffer.from(ticket.password, "base64url")).toHaveLength(32);
    expect(Date.parse(ticket.expiresAt) - f.state.now).toBe(PREVIEW_LIMITS.ticketMs);
    for (const name of [ticket.host, ticket.address!]) {
      const t = await tunnel(ticket, `${name}:${ticket.port}`);
      expect(t.status).toBe(200);
      expect(await t.get("/cart")).toContain("화면 /cart");
    }
    expect(f.state.used).toBeGreaterThan(0);
    const again = await f.issue();
    expect([again.host, again.address]).toEqual([ticket.host, ticket.address]);
    expect(again.password).not.toBe(ticket.password);
    expect(previewNames("run_2")).not.toEqual(previewNames("run_1"));
  });

  test("암호가 없거나 틀리거나 때가 지나면 407, 다른 대상이면 403 이다", async () => {
    const f = await door(), ticket = await f.issue(), other = await f.issue("run_2");
    const basic = (text: string) => `Basic ${Buffer.from(text).toString("base64")}`;
    for (const auth of [null, basic(`${ticket.username}:`), basic(`${ticket.username}:${ticket.password}x`), basic(`x:${ticket.password}`), basic(`${ticket.username}:${other.password}`), `Bearer ${ticket.password}`]) expect([auth, (await tunnel(ticket, undefined, auth)).status]).toEqual([auth, 407]);
    const targets = [`127.0.0.1:${ticket.port}`, `localhost:${ticket.port}`, `${other.host}:${ticket.port}`, `${ticket.host}:${ticket.port + 1}`, `${ticket.host}:0${ticket.port}`, `${ticket.host.toUpperCase()}:${ticket.port}`, `${ticket.host}.:${ticket.port}`,
      `${ticket.host}:${f.serverPort}`, `${ticket.host}:${ticket.proxyPort}`, "example.com:443", "169.254.169.254:80", ticket.host];
    for (const target of targets) expect([target, (await tunnel(ticket, target)).status]).toEqual([target, 403]);
    f.state.now += PREVIEW_LIMITS.ticketMs;
    expect((await tunnel(ticket)).status).toBe(407);
  });

  test("CONNECT 가 아닌 요청은 405", async () => {
    const f = await door(), url = `http://127.0.0.1:${f.one.proxyPort}`;
    for (const method of ["GET", "POST", "OPTIONS"]) expect((await fetch(`${url}/api/bootstrap`, { method })).status).toBe(405);
    const ticket = await f.issue(), auth = Buffer.from(`${ticket.username}:${ticket.password}`).toString("base64");
    const absolute = Bun.spawn(["/usr/bin/curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-x", url, "-H", `Proxy-Authorization: Basic ${auth}`, `http://${ticket.host}:${ticket.port}/`], { stdout: "pipe" });
    expect(await new Response(absolute.stdout).text()).toBe("405");
  });

  test("프로그램이 꺼졌거나 그 포트를 확인할 수 없으면 잇지 않고 표도 주지 않는다", async () => {
    const f = await door(), ticket = await f.issue();
    f.state.target = null;
    expect((await tunnel(ticket)).status).toBe(502);
    expect(await codeOf(f.issue())).toBe("preview_unavailable");
    f.state.target = { hosts: ["127.0.0.1"], port: f.echo.port! + 1 };
    expect((await tunnel(ticket)).status).toBe(502);
    // 프로그램이 이 서버나 문의 포트라고 하면 표를 주지 않는다.
    for (const port of [f.serverPort, f.one.proxyPort]) { f.state.target = { hosts: ["127.0.0.1"], port }; expect(await codeOf(f.issue())).toBe("preview_unavailable"); }
  });

  test("자격을 잃거나 프로그램이 꺼지거나 때가 지나면 열린 연결까지 닫는다", async () => {
    const f = await door();
    const open = async (run: string, device?: string) => { const ticket = await f.issue(run, device), t = await tunnel(ticket); expect(t.status).toBe(200); return { ...t, ticket }; };
    const [phone, pad, shared] = [await open("run_1", "d_phone"), await open("run_1", "d_pad"), await open("run_2")];
    f.one.drop(device => device === "d_phone");
    await until(phone.closed, "끊긴 기기");
    expect([pad.closed(), shared.closed(), (await tunnel(phone.ticket)).status]).toEqual([false, false, 407]);
    f.one.drop(device => !device);
    await until(shared.closed, "바뀐 접속 코드");
    f.one.dropRun("run_1");
    await until(pad.closed, "꺼진 프로그램");
    // 표를 버리는 사이에 잇던 것도 열리지 않는다.
    const ticket = await f.issue(); let release = () => {};
    const target = f.state.target; Object.defineProperty(f.state, "target", { get: () => new Promise(done => { release = () => done(target); }), configurable: true });
    const late = tunnel(ticket); await Bun.sleep(80); f.one.drop(() => true); release();
    expect([(await late).status, (await late).closed()]).toEqual([0, true]);
  });

  test("표를 재는 사이에 자격이 끊기면 주지 않는다", async () => {
    const f = await door();
    expect(await codeOf(f.one.issue("run_1", "d", "127.0.0.1", () => false))).toBe("auth_changed");
  });

  test("표마다 64개, 전체 256개까지만 잇는다. 닫히면 다시 열린다", async () => {
    const f = await door({ now: undefined }), tickets = [await f.issue("a"), await f.issue("b"), await f.issue("c")], sockets: Socket[] = [];
    const fill = async (ticket: PreviewTicket) => { let n = 0; for (;;) { const t = await tunnel(ticket); if (t.status !== 200) return [n, t.status]; sockets.push(t.socket); n++; } };
    expect(await fill(tickets[0]!)).toEqual([64, 503]);
    expect((await tunnel(tickets[1]!)).status).toBe(200);
    for (const socket of sockets) socket.destroy();
    await Bun.sleep(100);
    expect((await tunnel(tickets[0]!)).status).toBe(200);
  }, 30_000);

  test("이름으로 붙은 앱에는 문이 Tailscale 주소에서도 듣고 있을 때만 표를 준다. LAN 이름은 거절한다", async () => {
    const f = await door(), names = ["mac.example.ts.net", "MAC", "mac.local", "mac.local.", "localhost", "192.168.0.5"];
    const answers = async () => Object.fromEntries(await Promise.all(names.map(async name => [name, await codeOf(f.one.issue("run_1", undefined, name, () => true))] as const)));
    const no = "preview_unavailable";
    expect(await answers()).toEqual({ "mac.example.ts.net": no, MAC: no, "mac.local": no, "mac.local.": no, localhost: null, "192.168.0.5": no });
    // 이 Mac 의 Tailscale 주소에서도 듣는 문.
    const tail = createServer(); await new Promise<void>(done => tail.listen(0, "127.0.0.1", done));
    f.state.hosts = ["127.0.0.1", "100.64.0.9"];
    (f.one as unknown as { doors: { host: string; server: unknown }[] }).doors.push({ host: "100.64.0.9", server: tail });
    expect(await answers()).toEqual({ "mac.example.ts.net": null, MAC: null, "mac.local": no, "mac.local.": no, localhost: null, "192.168.0.5": no });
  });

  test("LAN 에는 열지 않는다. 바라는 프로젝트가 없으면 닫아 둔다", async () => {
    const lan = Object.values(networkInterfaces()).flat().find(a => a && !a.internal && a.family === "IPv4" && !previewHost(a.address))?.address ?? "192.168.0.10";
    const f = await door();
    f.state.hosts = ["0.0.0.0", "::", "localhost", lan, "127.0.0.1"];
    await f.one.sync();
    expect(f.one.hosts).toEqual(["127.0.0.1"]);
    expect(await codeOf(f.one.issue("run_1", undefined, lan, () => true))).toBe("preview_unavailable");
    if (lan !== "192.168.0.10") expect(await rejection(tunnel({ proxyPort: f.one.proxyPort }, "x:1", null, lan))).toBeInstanceOf(Error);
    const ticket = await f.issue(), t = await tunnel(ticket);
    f.state.wanted = false; await f.one.sync();
    await until(t.closed, "닫힌 문");
    expect(f.one.open).toBe(false);
    expect(await rejection(tunnel(ticket))).toBeInstanceOf(Error);
    f.state.wanted = true; await f.one.sync();
    expect([f.one.open, f.one.failed]).toEqual([true, false]);
    // LAN 에서만 듣는 설정이면 열 곳이 없다.
    f.state.hosts = [lan]; await f.one.sync();
    expect([f.one.open, f.one.failed]).toEqual([false, true]);
  });
});

async function served(hosts = ["127.0.0.1"]) {
  const f = await fixture();
  const env = { IAMCEO_HOME: f.home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "preview-code", hosts }, env);
  // 모드와 보관은 저장만 한다(세션 일은 저마다의 시험이 본다).
  f.store.worktreeWritable = () => true;
  const orch = { cliCommand: () => "fixture-cli", engineStatus: () => null,
    setSecretaryMode: async (id: string, req: { enabled: boolean }) => ({ mode: f.store.setSecretaryMode(id, req), project: f.store.requireProject(id) }),
    setWorktreeMode: async (id: string, req: { enabled: boolean }) => (f.store.setWorktreeAuto(id, { ok: req.enabled, code: req.enabled ? null : "worktree_not_git", base: "main", at: 1 }), { mode: f.store.getWorktreeMode(id), project: f.store.requireProject(id), warnings: [] }),
    patchProject: async (id: string, patch: { archived?: boolean }) => f.store.patchProject(id, patch) } as unknown as OrchestratorApi;
  const left = fakeTable([{ pid: 700, command: "vite" }], { folders: { 700: f.work } });
  await f.runs.close();
  const server = await startServer({ config: loadConfig(env), store: f.store, bus: { epoch: "e", seq: 0, cursor: { epoch: "e", seq: 0 }, subscribe: () => () => {}, emit: () => {} } as never, orch, detectHosts: () => [],
    programs: { runs: { readyMs: 15_000, sweepMs: 3_600_000, stop: STOP }, leftovers: { table: left.table, launchd: async () => new Set(), now: () => Date.parse("2026-12-24T05:00:00Z"), stop: { ...STOP, sleep: async () => {} } } } });
  const { programRuns } = await import("../server/runs.ts"), runs = programRuns(f.store)!;
  cleanup(async () => { await runs.stopProject(f.project.id).catch(() => false); await server.stop(); });
  const api = async <T>(method: string, path: string, body?: unknown, key = "preview-code") => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() as T & { code?: string } };
  };
  return { ...f, server, runs, api, left };
}

describe("서버와 함께", () => {
  test("::1 에만 붙은 화면도 열리고, 웹소켓이 오간다. 기기를 끊으면 닫힌다", async () => {
    const f = await served();
    const { run } = await f.runs.start(f.worker, { name: "web", command: `HOST=::1 ${f.serve}` });
    expect(run.state).toBe("running");
    const issued = new DeviceKeys(f.store.db).issue({ name: "시험 폰", address: null, platform: "ios" })!;
    const { status, body: ticket } = await f.api<PreviewTicket>("POST", `/api/runs/${run.id}/preview`, undefined, issued.key);
    expect(status).toBe(200);
    expect(await (await tunnel(ticket)).get("/x")).toContain("화면 /x");
    const ws = await tunnel(ticket);
    ws.socket.write(`GET / HTTP/1.1\r\nHost: ${ticket.host}:${ticket.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from(randomUUID().slice(0, 16)).toString("base64")}\r\n\r\n`);
    await until(() => ws.body.includes("101 Switching"), "웹소켓 열기");
    const text = Buffer.from("hi"), mask = Buffer.from([1, 2, 3, 4]);
    ws.socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | text.length]), mask, text.map((b, i) => b ^ mask[i % 4]!)]));
    await until(() => ws.body.includes("받음 hi"), "웹소켓 왕복");
    const list = await f.api<{ devices: { id: string }[] }>("GET", "/api/devices");
    expect((await f.api("DELETE", `/api/devices/${list.body.devices[0]!.id}`)).status).toBe(200);
    await until(ws.closed, "끊긴 기기");
    expect((await tunnel(ticket)).status).toBe(407);
  }, 60_000);

  test("프로그램이 꺼지면 닫히고, 같은 번호를 다른 프로세스가 잡으면 잇지 않는다", async () => {
    const f = await served();
    const { run } = await f.runs.start(f.worker, { name: "web", command: f.serve });
    const { body: ticket } = await f.api<PreviewTicket>("POST", `/api/runs/${run.id}/preview`), t = await tunnel(ticket);
    expect(t.status).toBe(200);
    // 남이 같은 번호를 다른 loopback 주소에 잡았다(프로그램은 살아 있다).
    const thief = Bun.serve({ hostname: "::1", port: run.port!, fetch: () => new Response("남의 화면") }); cleanup(() => thief.stop(true));
    (f.runs as unknown as { targets: Map<string, unknown> }).targets.clear();
    expect((await tunnel(ticket)).status).toBe(502);
    await f.runs.stop(run.id, "owner");
    await until(t.closed, "꺼진 프로그램");
    expect((await tunnel(ticket)).status).toBe(407);
    expect((await f.api("POST", `/api/runs/${run.id}/preview`)).body.code).toBe("preview_unavailable");
  }, 60_000);

  test("비서 모드나 작업본을 끄거나 프로젝트를 보관해 쓰는 프로젝트가 없어지면 문이 닫힌다", async () => {
    const f = await served(), path = `/api/projects/${f.project.id}`;
    // '프로그램 켜기'를 고르지 않았다: 값이 모드를 따라간다.
    forgetFlow(f.store, f.project.id);
    const put = async (method: string, to: string, body: unknown) => expect((await f.api(method, to, body)).status).toBe(200);
    const closes = async (close: () => Promise<void>) => {
      const { run } = await f.runs.start(f.worker, { name: "web", command: f.serve });
      const { status, body: ticket } = await f.api<PreviewTicket>("POST", `/api/runs/${run.id}/preview`), t = await tunnel(ticket);
      expect([status, t.status]).toEqual([200, 200]);
      await close();
      await until(t.closed, "닫힌 문");
      expect(await rejection(tunnel(ticket))).toBeInstanceOf(Error);
    };
    await put("PUT", `${path}/worktrees`, { enabled: true });
    await closes(() => put("PUT", `${path}/worktrees`, { enabled: false }));
    await put("PUT", `${path}/secretary`, { enabled: true });
    await closes(() => put("PUT", `${path}/secretary`, { enabled: false }));
    await put("PUT", `${path}/secretary`, { enabled: true });
    await closes(() => put("PATCH", path, { archived: true }));
  }, 60_000);

  test("경로: 목록·기록·켜기·끄기. 명령을 보내도 받지 않고, 접속 코드가 있어야 한다", async () => {
    const f = await served();
    const { run } = await f.runs.start(f.worker, { name: "watch", command: "echo 하나; echo 둘; sleep 300", screen: false });
    const pid = f.pidOf(run.id)!;
    for (const [method, path] of [["GET", `/api/projects/${f.project.id}/runs`], ["GET", `/api/runs/${run.id}/logs`], ["POST", `/api/runs/${run.id}/start`], ["POST", `/api/runs/${run.id}/stop`], ["POST", `/api/runs/${run.id}/preview`], ["GET", "/api/host/leftovers"], ["POST", "/api/host/leftovers/stop"]] as const) expect([path, (await f.api(method, path, undefined, "wrong")).status]).toEqual([path, 401]);
    expect(alive(pid)).toBe(true);
    expect((await f.api<{ runs: ProgramRun[] }>("GET", `/api/projects/${f.project.id}/runs`)).body.runs).toMatchObject([{ id: run.id, state: "running", command: "echo 하나; echo 둘; sleep 300" }]);
    expect((await f.api("GET", `/api/runs/${run.id}/logs?lines=1`)).body).toEqual({ text: "둘", cut: true } as never);
    expect((await f.api("GET", `/api/runs/${run.id}/logs?lines=401`)).status).toBe(400);
    expect((await f.api("GET", "/api/runs/run_없음/logs")).body.code).toBe("run_not_found");
    expect((await f.api("POST", `/api/runs/${run.id}/preview`)).body.code).toBe("preview_unavailable");
    expect((await f.api("POST", `/api/runs/${run.id}/stop`)).body).toMatchObject({ state: "stopped", stopReason: "owner" });
    expect(alive(pid)).toBe(false);
    expect((await f.api<ProgramRun>("POST", `/api/runs/${run.id}/start`, { command: "rm -rf x" })).body.command).toBe("echo 하나; echo 둘; sleep 300");
    f.store.patchProject(f.project.id, { archived: true });
    expect((await f.api("POST", `/api/runs/${run.id}/start`)).status).toBe(404);
    // 보관한 프로젝트를 지우면 프로그램을 먼저 끈다.
    const left = f.pidOf(run.id)!;
    expect((await f.api("DELETE", `/api/projects/${f.project.id}`)).status).toBe(200);
    expect(alive(left)).toBe(false);
  }, 60_000);

  test("남은 프로그램 경로", async () => {
    const f = await served();
    const { body } = await f.api<LeftoverList>("GET", "/api/host/leftovers");
    expect(body.items).toMatchObject([{ kind: "dev_server", label: "vite", projectId: f.project.id }]);
    expect((await f.api("POST", "/api/host/leftovers/stop", { ids: [] })).status).toBe(400);
    expect((await f.api("POST", "/api/host/leftovers/stop", { ids: [body.items[0]!.id, "1-x"] })).body).toEqual({ stopped: [body.items[0]!.id], skipped: ["1-x"] } as never);
  });

  test("능력 값: 준비되지 않았으면 false 다. 켠 프로젝트가 없어 문을 열지 않은 것은 된다고 답한다", async () => {
    const f = await served();
    const preview = async () => (await f.api<ServerCapabilities>("GET", "/api/capabilities")).body.capabilities.preview;
    expect(await preview()).toBe(true);
    ready.preview = false;
    expect(await preview()).toBe(false);
    await projectFlows(f.store).set(f.project.id, { programs: false });
    await Bun.sleep(50);
    ready.preview = true;
    expect(await preview()).toBe(true);
  });
});
