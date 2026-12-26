// 0.5.0: 비서의 한도를 카드 없이 기다리기(api-outage.ts quietLimits). 카드를 내고 거두는 일과, 카드가 없어도 저절로 이어 가는 일.
import { afterEach, describe, expect, test } from "bun:test";
import { ApiRecovery, type ApiRecoveryOptions } from "../server/api-outage.ts";
import { answerChoices } from "../server/secretary-ai-text.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { Store } from "../server/store.ts";
import type { CliProvider } from "../shared/types.ts";

const close: (() => void)[] = [];
afterEach(() => { for (const fn of close.splice(0)) fn(); });
const LIMIT = "You've hit your weekly limit · resets Nov 13 at 10am (Asia/Seoul)";

function world(over: Partial<ApiRecoveryOptions> = {}) {
  const db = openDb(":memory:"); close.push(() => db.close());
  const store = new Store(db, new Bus()), project = store.createProject({ name: "시험", cwd: "/private/tmp/fake-quiet-limit" });
  const member = (handle: string, kind: "worker" | "secretary", projectId = project.id) => store.createMember({ projectId, handle, name: handle, cli: "claude", kind, backend: "core", paneId: `t-${handle}`, sessionId: `s-${handle}` });
  let now = Date.parse("2026-11-10T06:00:00Z"), answers: CliProvider[] = [];
  const freed: string[] = [], held: string[] = [];
  const options: ApiRecoveryOptions = { store, now: () => now, notify: () => {}, pump: () => {}, inspect: async () => ({ menu: null, state: "error" }), dismiss: async () => ({ ok: true }),
    quiet: m => m.kind === "secretary", held: m => { held.push(m.handle); }, freed: id => { freed.push(id); }, answers: ids => answers.length && ids.some(id => store.getMember(id)?.kind === "secretary") ? answerChoices(answers) : [], ...over };
  let service = new ApiRecovery(options);
  return { db, store, project, member, freed, held, get s() { return service; }, again: () => { service = new ApiRecovery(options); }, ask: (clis: CliProvider[]) => { answers = clis; },
    pass: (ms: number) => { now += ms; }, cards: () => store.listDecisions(project.id), say: (id: string) => store.enqueue({ projectId: project.id, memberId: id, kind: "user_message", text: "안녕" }) };
}
const DAY = 86_400_000;

describe("카드 없이 기다리는 한도", () => {
  test("비서의 한도는 카드를 만들지 않고 붙잡고, 다시 떠도 기다린다", () => {
    const w = world(), a = w.member("a", "secretary"), d = w.say(a.id);
    w.s.usageFailure(a, LIMIT);
    expect(w.cards()).toEqual([]); expect(w.s.usageLimited(a.id)).toBe(true); expect(w.held).toEqual(["a"]);
    expect(w.store.getDelivery(d.id)?.holdReason).toBe("usage_limit");
    expect(w.s.limitOf(a.id)).toEqual({ cli: "claude", raw: LIMIT, resetsAt: "2026-11-13T01:00:00.000Z", decisionId: null });
    w.again();
    expect(w.s.usageLimited(a.id)).toBe(true); expect(w.s.holdReason(a.id)).toBe("usage_limit");
  });
  test("옛 서버가 읽는 칸에는 카드 없는 묶음을 넣지 않는다", () => {
    const w = world(), a = w.member("a", "secretary");
    w.s.usageFailure(a, LIMIT);
    expect(w.store.loadApiRecovery<{ limits: unknown[]; quietLimits: unknown[] }>("api_recovery")).toMatchObject({ limits: [], quietLimits: [{ decisionId: "" }] });
    w.s.releaseMember(a.id);
    expect(w.store.loadApiRecovery<object>("api_recovery")).not.toHaveProperty("quietLimits");
  });
  test("카드가 없어도 풀리는 때가 지나면 저절로 잇고, 답하면 기다림에서 빠진다", async () => {
    const w = world(), a = w.member("a", "secretary");
    w.s.usageFailure(a, LIMIT);
    await w.s.tick(); expect(w.s.usageLimited(a.id)).toBe(true);
    w.pass(4 * DAY); await w.s.tick();
    expect(w.s.usageLimited(a.id)).toBe(false); expect(w.store.listPending(a.id).filter(d => d.kind === "system" && d.wake)).toHaveLength(1);
    expect(w.freed).toEqual([]);
    w.s.completed(a.id);
    expect(w.freed).toEqual([a.id]); expect(w.cards()).toEqual([]);
  });
  test("잇다가 또 막히면 카드 없이 계속 기다린다", async () => {
    const w = world(), a = w.member("a", "secretary");
    w.s.usageFailure(a, LIMIT); w.pass(4 * DAY); await w.s.tick();
    w.s.usageFailure(w.store.requireMember(a.id), LIMIT);
    expect(w.s.usageLimited(a.id)).toBe(true); expect(w.cards()).toEqual([]); expect(w.freed).toEqual([]);
  });
  test("카드에 올리면 맨 앞에 비서의 선택지가 있고, 한 번만 만든다", () => {
    const w = world(), a = w.member("a", "secretary"), b = w.member("b", "secretary", w.store.createProject({ name: "둘째", cwd: "/private/tmp/fake-quiet-limit-2" }).id);
    w.s.usageFailure(a, LIMIT); w.s.usageFailure(b, LIMIT); w.ask(["codex"]);
    const id = w.s.promote(a.id)!;
    expect(w.s.promote(b.id)).toBe(id); expect(w.s.promote(a.id)).toBe(id);
    expect(w.cards()).toHaveLength(1);
    expect(w.cards()[0]).toMatchObject({ id, status: "open", usageLimit: { memberIds: [a.id, b.id] } });
    expect(w.cards()[0]!.options.map(o => [o.k, o.label])).toEqual([["model:@codex", "비서는 Codex로 답하기"], ["model:@wait", "풀릴 때까지 기다리기"], ["resume", expect.any(String)]]);
    expect(w.s.usageLimited(a.id) && w.s.usageLimited(b.id)).toBe(true);
  });
  test("비서만 걸린 카드는 내리면 닫히고, 팀원도 걸린 카드는 선택지만 빠진다", () => {
    const w = world(), a = w.member("a", "secretary"), t = w.member("t", "worker");
    w.s.usageFailure(a, LIMIT); w.ask(["codex"]); w.s.promote(a.id);
    w.ask([]); w.s.demote(a.id);
    expect(w.cards()[0]!.status).toBe("closed"); expect(w.s.usageLimited(a.id)).toBe(true); expect(w.freed).toEqual([]);
    w.s.usageFailure(t, LIMIT); w.ask(["codex"]);
    const id = w.s.promote(a.id)!, card = () => w.cards().find(d => d.id === id)!;
    expect(card().options[0]!.k).toBe("model:@codex");
    w.ask([]); w.s.demote(a.id);
    expect(card()).toMatchObject({ status: "open", options: [{ k: "resume" }], usageLimit: { memberIds: [t.id, a.id] } });
  });
  test("다시 쓸 수 있다고 확인하면 때를 기다리지 않고 잇는다", async () => {
    const w = world(), a = w.member("a", "secretary");
    w.s.usageFailure(a, LIMIT);
    w.s.retryNow(a.id); await w.s.tick();
    expect(w.s.usageLimited(a.id)).toBe(false);
  });
  test("팀원 카드의 이어가기를 누르면 카드 없이 기다리던 비서도 함께 잇는다", async () => {
    const w = world(), a = w.member("a", "secretary"), t = w.member("t", "worker");
    w.s.usageFailure(a, LIMIT); w.s.usageFailure(t, LIMIT);
    await w.s.resumeUsage(w.cards()[0]!.id);
    expect(w.s.usageLimited(a.id) || w.s.usageLimited(t.id)).toBe(false);
  });
  test("팀원의 한도는 예전처럼 바로 카드가 된다", () => {
    const w = world(), t = w.member("t", "worker");
    w.s.usageFailure(t, LIMIT);
    expect(w.cards()[0]).toMatchObject({ status: "open", options: [{ k: "resume" }] });
  });
});
