// 0.4.0 끝난 결재의 답을 더는 따르지 않기, 그리고 옛 결정의 근거가 된 대표 말을 찾았을 때의 표시. 시험 글은 지어낸 것이다.
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { projectRules } from "../server/project-rules.ts";
import { httpApi, secretaryOn } from "./secretary-fixture.ts";
import { capabilities } from "./fixtures/capabilities.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });

async function world() {
  const t = await secretaryOn(), request = await httpApi(t), project = t.project.id;
  const call = async (method: string, path: string, body?: unknown) => { const r = await request(method, path, body); return { status: r.status, body: await r.json() as any }; };
  const card = (title: string) => t.store.createDecision({ projectId: project, memberId: t.pm.id, who: "총괄", title, options: [{ k: "a", label: "카드만" }, { k: "b", label: "모두" }] });
  const retire = (id: string, retired: boolean) => call("POST", `/api/decisions/${id}/retire`, { retired });
  const said = (body: string) => t.store.createMessage({ projectId: project, who: "대표", kind: "지시", mine: true, body });
  const rule = (text: string, source: { id: string; body: string; at: string }, supersedes?: string) => projectRules(t.store).add({ projectId: project, text, quote: source.body, source: { id: source.id, text: source.body, at: source.at }, addedBy: "비서", decision: { kind: "rule", addedById: t.secretary.id, ...(supersedes ? { supersedes } : {}) } as never });
  const recall = async (args: Record<string, unknown>) => (await t.call(t.secretary, "recall", args)).text;
  const line = async (word: string, part: string) => (await recall({ words: [word] })).split("\n").find(each => each.includes(part))!;
  return { ...t, call, card, retire, said, rule, recall, line };
}

test("답은 그대로 두고 표시만 한다. 비서와 PM에게 깨우지 않고 알리고, 대화에 무엇이 그대로인지 남긴다. 다시 따를 수 있다", async () => {
  const t = await world(), d = t.card("결제 수단");
  expect((await t.retire(d.id, true)).body.code).toBe("decision_retire_unanswered");
  await t.store.answerDecision(d.id, { choice: "a", note: null });
  const before = t.store.requireDecision(d.id), { status, body } = await t.retire(d.id, true);
  expect(status).toBe(200);
  expect(body).toMatchObject({ id: d.id, status: before.status, choice: "a", answeredAt: before.answeredAt, retiredAt: expect.any(String) });
  expect(body.updatedAt > before.updatedAt).toBe(true);
  const told = (id: string) => t.store.listPending(id).filter(x => x.refId === d.id && x.text.includes("더는 따르지 않기로"));
  for (const id of [t.secretary.id, t.pm.id]) expect(told(id)).toMatchObject([{ wake: false }]);
  expect(told(t.pm.id)[0]!.text).toContain("이미 끝난 일과 코드는 되돌리지 않습니다");
  const chat = () => t.store.listMessages(t.project.id, { limit: 20 }).filter(m => m.kind === "시스템" && m.body.includes("결제 수단")).map(m => m.body);
  expect(chat()).toEqual(["'결제 수단' 결재의 답을 이제 따르지 않아요. 기록은 남고, 이미 끝난 일과 코드는 그대로예요."]);
  // 두 번 눌러도 같다.
  expect((await t.retire(d.id, true)).body).toEqual(body);
  expect([told(t.pm.id).length, chat().length]).toEqual([1, 1]);
  expect(await t.line("결제", "결제 수단")).toMatch(/\[결재, 대표가 답함, .*부터 따르지 않음\]/);
  expect((await t.retire(d.id, false)).body).not.toHaveProperty("retiredAt");
  expect(await t.line("결제", "\"결제 수단\"")).toContain("[결재, 대표가 답함]");
});

test("다시 열면 표시가 없어진다. 비서 모드나 찾기가 꺼졌으면 할 수 없다", async () => {
  const t = await world(), d = t.card("배송 방법");
  await t.store.answerDecision(d.id, { choice: "b", note: null });
  await t.retire(d.id, true);
  expect(t.store.reopenDecision(d.id)).not.toHaveProperty("retiredAt");
  await t.store.answerDecision(d.id, { choice: "a", note: null });
  expect((await t.call("POST", `/api/decisions/${d.id}/retire`, {})).status).toBe(400);
  ready.recall = false;
  expect((await t.retire(d.id, true)).body.code).toBe("decision_retire_off");
});

test("결정 기록에서 뺀 결정: 근거인 대표 말을 찾으면 무엇이 지금 것이 아닌지 붙는다. 함께 한 다른 말은 그대로다", async () => {
  const t = await world(), words = t.said("환불은 7일까지만 받고 포장은 종이로 하자"), refund = t.rule("환불은 7일까지 받는다", words), wrap = t.rule("포장은 종이로 한다", words);
  expect(await t.line("환불", "대표 말]")).not.toContain("정한 것 가운데");
  expect((await t.call("DELETE", `/api/projects/${t.project.id}/rules/${refund.id}`)).status).toBe(200);
  const found = await t.line("환불", "[대표 말]");
  expect(found).toContain("(이 말로 정한 것 가운데 '환불은 7일까지 받는다': 지금은 따르지 않음)");
  expect(await t.line("환불", "정리한 말: 환불은")).toContain("빼서 지금은 따르지 않음]");
  expect(await t.recall({ open: /k[0-9a-f]{8}/.exec(found)![0] })).toContain("'환불은 7일까지 받는다': 지금은 따르지 않음");
  // 대신한 결정이면 바뀌었다고 한다. 지난 기록은 그대로 열린다.
  t.rule("포장은 천으로 한다", t.said("포장은 천으로 바꾸자"), wrap.id);
  expect(await t.line("종이", "[대표 말]")).toContain("'포장은 종이로 한다': 뒤에 바뀜");
  expect((await t.call("GET", `/api/projects/${t.project.id}/rules/${refund.id}`)).body.rule).toMatchObject({ endedAs: "removed", quote: words.body });
});
