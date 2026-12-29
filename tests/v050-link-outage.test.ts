import { afterEach, expect, test } from "bun:test";
import { ApiRecovery, type ApiRecoveryOptions } from "../server/api-outage.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { Store } from "../server/store.ts";

const close: (() => void)[] = [];
afterEach(() => { for (const fn of close.splice(0)) fn(); });
const MIN = 60_000;

function fixture() {
  const db = openDb(":memory:"); close.push(() => db.close());
  const store = new Store(db, new Bus());
  let now = Date.parse("2026-11-10T06:00:00Z"), up = true;
  const alerts: string[] = [];
  const place = (name: string) => { const project = store.createProject({ name, cwd: `/private/tmp/fake-${name}` });
    return { project, member: store.createMember({ projectId: project.id, handle: name, name, cli: "claude", kind: "worker", backend: "core", paneId: `t-${name}`, sessionId: `s-${name}` }) }; };
  const a = place("a"), b = place("b");
  const options: ApiRecoveryOptions = { store, now: () => now, intervalMs: 30_000, urls: ["https://fake.invalid"], probe: async () => { if (!up) throw new Error("offline"); },
    notify: (projectId, text, alertOwner = true) => { if (alertOwner) alerts.push(typeof text === "string" ? text : text.code); return store.createMessage({ projectId, who: "시스템", kind: "시스템", ...(typeof text === "string" ? { body: text } : { text }) }).id; },
    pump: () => {}, inspect: async () => ({ menu: null, state: "idle" }), dismiss: async () => ({ ok: true }) };
  const service = new ApiRecovery(options); close.push(() => void service.shutdown());
  return { store, a, b, service, alerts, get now() { return now; }, set now(v: number) { now = v; }, set up(v: boolean) { up = v; },
    codes: (p = a) => store.listMessages(p.project.id).map(m => m.textCode), async probes(n: number) { for (let i = 0; i < n; i++) { now += 30_000; await service.tick(); } } };
}

test("Wi-Fi 가 나쁜 동안에는 탐침이 두 번 성공해도 닫지 않고, 좋아지면 곧바로 닫는다", async () => {
  const f = fixture(); f.service.linkBad = () => true;
  f.service.networkFailure(f.a.member); await f.probes(6); expect(f.service.outage()).not.toBeNull();
  f.service.linkBad = () => false; await f.service.linkRecovered(null);
  expect(f.service.outage()).toBeNull(); expect(f.codes()).toEqual(["chat.api_outage", "chat.api_recovered"]);
});

test("Wi-Fi 는 좋아졌는데 AI 회사에 닿지 않으면 닫지 않는다", async () => {
  const f = fixture(); f.up = false; f.service.networkFailure(f.a.member); await f.service.linkRecovered(null); expect(f.service.outage()).not.toBeNull();
});

test("손실은 크게 재어져도 탐침이 10분 내내 이어 성공하면 닫는다(ping 만 버리는 공유기에서 영영 멈추지 않는다)", async () => {
  const f = fixture(); f.service.linkBad = () => true; f.service.networkFailure(f.a.member);
  await f.probes(19); expect(f.service.outage()).not.toBeNull(); await f.probes(1); expect(f.service.outage()).toBeNull();
});

test("30분 안에 되풀이되는 불안정·돌아옴은 글 둘로 끝나고 대표에게 다시 알리지 않는다", async () => {
  const f = fixture();
  for (let i = 0; i < 12; i++) { f.service.networkFailure(f.a.member, true, `e${i}`); f.service.finishNetwork(f.a.member.id); await f.probes(2); f.service.completed(f.a.member.id); expect(f.service.outage()).toBeNull(); f.now += 10 * MIN; }
  expect(f.codes()).toEqual(["chat.api_outage", "chat.api_recovered"]); expect(f.alerts).toEqual(["chat.api_outage", "chat.api_recovered"]);
  // 끊긴 동안에는 마지막 글이 지금 상태를 말한다.
  f.service.networkFailure(f.a.member, true, "again"); expect(f.codes()).toEqual(["chat.api_outage", "chat.api_outage"]);
  // 고쳐 쓴 장애가 30분 넘게 이어졌으면 돌아온 것은 새로 알린다.
  f.up = false; await f.probes(80); f.up = true; await f.probes(2);
  expect(f.codes()).toEqual(["chat.api_outage", "chat.api_outage", "chat.api_recovered"]);
  f.service.completed(f.a.member.id); f.now += 31 * MIN; f.service.networkFailure(f.a.member, true, "later"); expect(f.codes()).toHaveLength(4);
});

test("껐다 켜 되살렸으면 '돌아왔다' 대신 영향받은 프로젝트마다 한 번, 대표에게는 한 번 알린다", async () => {
  const f = fixture(), from = new Date(f.now).toISOString();
  f.service.networkFailure(f.a.member); f.service.networkFailure(f.b.member); f.now += 5 * MIN;
  await f.service.linkRecovered({ from, to: new Date(f.now).toISOString() });
  for (const p of [f.a, f.b]) expect(f.codes(p)).toEqual(["chat.api_outage", "chat.wifi_reconnected"]);
  expect(f.alerts).toEqual(["chat.api_outage", "chat.wifi_reconnected"]);
  // 바로 또 끊겨도 그 글을 덮어쓰지 않는다.
  for (const p of [f.a, f.b]) f.service.completed(p.member.id);
  f.now += MIN; f.service.networkFailure(f.a.member, true, "x"); expect(f.codes()).toEqual(["chat.api_outage", "chat.wifi_reconnected", "chat.api_outage"]);
});

test("이어 가다 다시 끊긴 같은 장애라 이미 '돌아왔다'고 알렸어도 껐다 켠 소식은 적는다", async () => {
  const f = fixture(), from = new Date(f.now).toISOString();
  f.service.networkFailure(f.a.member, true, "1"); await f.probes(2); f.service.networkFailure(f.a.member, true, "2"); expect(f.service.outage()).not.toBeNull();
  await f.service.linkRecovered({ from, to: new Date(f.now).toISOString() });
  expect(f.codes()).toEqual(["chat.api_outage", "chat.api_recovered", "chat.wifi_reconnected"]);
});

test("장애가 벌써 닫혔으면 나쁜 동안 알림을 받은 프로젝트에만 적고, 아무도 멈추지 않았으면 적지 않는다", async () => {
  const f = fixture(), from = new Date(f.now).toISOString();
  await f.service.linkRecovered({ from, to: from }); expect([f.codes(), f.codes(f.b), f.alerts]).toEqual([[], [], []]);
  f.service.networkFailure(f.a.member); await f.probes(2); await f.service.linkRecovered({ from, to: new Date(f.now).toISOString() });
  expect(f.codes()).toEqual(["chat.api_outage", "chat.api_recovered", "chat.wifi_reconnected"]); expect(f.codes(f.b)).toEqual([]);
});
