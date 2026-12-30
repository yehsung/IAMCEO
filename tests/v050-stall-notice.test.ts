import { afterEach, expect, test } from "bun:test";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { Store } from "../server/store.ts";

const close: (() => void)[] = [];
afterEach(() => { for (const fn of close.splice(0)) fn(); });
const MIN = 60_000;

function fixture() {
  const db = openDb(":memory:"); close.push(() => db.close());
  const store = new Store(db, new Bus()), project = store.createProject({ name: "stall", cwd: "/private/tmp/fake-stall" });
  let made = 0;
  const member = (name: string) => store.createMember({ projectId: project.id, handle: `w${++made}`, name, cli: "claude", kind: "worker", backend: "core", paneId: `t-${name}`, sessionId: `s-${name}` });
  const enqueue = (m: { id: string }, n: number) => Array.from({ length: n }, (_, i) => store.enqueue({ projectId: project.id, memberId: m.id, kind: "instruction", text: `일 ${i}` }));
  return { store, member, enqueue, notices: () => store.listMessages(project.id).filter(m => m.title === "전달 확인 필요"), lines: () => (db.query("SELECT COUNT(*) AS n FROM activity WHERE delivery_event_key LIKE 'delivery-stalled:%'").get() as { n: number }).n };
}

test("밀린 전달 31건은 팀장마다 글 하나로 건수를 적는다", () => {
  const f = fixture(), a = f.member("가온"), b = f.member("나래"), many = f.enqueue(a, 31); f.enqueue(b, 1);
  f.store.detectDeliveryStalls(Date.now() + 3 * MIN);
  expect(f.notices().map(m => m.body).sort()).toEqual(["가온에게 보낸 메시지 31건이 전달되지 않고 있습니다. 전달 정보에서 '다시 확인'을 눌러 주세요. 같은 내용을 두 번 보내지 않습니다.", "나래에게 메시지가 전달되지 않고 있습니다. 전달 정보에서 '다시 확인'을 눌러 주세요. 같은 내용을 두 번 보내지 않습니다."]);
  expect(f.lines()).toBe(2); expect(many.every(d => f.store.deliveryStalled(d.id))).toBe(true);
});

test("앞 전달이 멈춘 채 더 멈추면 새 글 없이 건수만 고친다", () => {
  const f = fixture(), a = f.member("가온"); f.enqueue(a, 1); f.store.detectDeliveryStalls(Date.now() + 3 * MIN);
  expect(f.notices().map(m => m.textCode)).toEqual(["chat.delivery_stalled"]);
  f.enqueue(a, 2); f.store.detectDeliveryStalls(Date.now() + 90 * MIN);
  expect(f.notices().map(m => [m.textCode, m.textParams?.count])).toEqual([["chat.delivery_stalled_many", "3"]]); expect(f.lines()).toBe(1);
});

test("붙잡혔던 전달은 풀린 때부터 센다", () => {
  const f = fixture(), a = f.member("가온"); f.enqueue(a, 5); const now = Date.now() + 11 * 60 * MIN;
  f.store.recordPumpVerdict(a.id, { code: "api_outage" }); f.store.detectDeliveryStalls(now);
  f.store.recordPumpVerdict(a.id, { code: "pump_error" });
  f.store.detectDeliveryStalls(now + 10_000); f.store.detectDeliveryStalls(now + 119_000); expect(f.notices()).toHaveLength(0);
  f.store.detectDeliveryStalls(now + 121_000); expect(f.notices().map(m => m.textParams?.count)).toEqual(["5"]);
});

test("다시 보내기를 되풀이하는 전달은 그때마다 새로 세지 않는다", () => {
  const f = fixture(), a = f.member("가온"); f.enqueue(a, 1); const now = Date.now() + 10 * MIN;
  f.store.recordPumpVerdict(a.id, { code: "retry_wait" }); f.store.detectDeliveryStalls(now);
  f.store.recordPumpVerdict(a.id, { code: "pump_error" }); f.store.detectDeliveryStalls(now + 10_000); expect(f.notices()).toHaveLength(1);
});
