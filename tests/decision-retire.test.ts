// 0.4.0 끝난 결재의 답을 더는 따르지 않기, 그리고 옛 결정의 근거가 된 대표 말을 찾았을 때의 표시. 시험 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { projectRules } from "../server/project-rules.ts";
import { httpApi, secretaryOn, withWorker } from "./secretary-fixture.ts";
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

describe("근거로 쓰지 않는다", () => {
  test("더는 따르지 않는 답의 메모와 버튼 글은 대표 원문으로 치지 않고, 그 결재로 다른 결재를 닫지 못한다", async () => {
    const t = await world(), d = t.card("결제 수단"), note = "이대로 진행하고 화면은 손대지 마", next = t.card("결제 화면"), close = (args: Record<string, unknown>) => t.orch.closeAsk(t.store.requireMember(t.pm.id), { id: next.id, kind: "decided", reason: "같은 안건", ...args });
    await t.store.answerDecision(d.id, { choice: "a", note });
    expect(t.orch.findQuoteSource(t.project.id, note)).toMatchObject({ id: d.id });
    await t.retire(d.id, true);
    for (const quote of [note, "카드만"]) expect(t.orch.findQuoteSource(t.project.id, quote)).toBeNull();
    for (const args of [{ answeredDecisionId: d.id, sameIssue: "같은 결제 안건" }, { userQuote: note }]) await expect(close(args)).rejects.toMatchObject({ status: 409 });
    expect(t.store.requireDecision(next.id).status).toBe("open");
    await t.retire(d.id, false);
    expect((await close({ answeredDecisionId: d.id, sameIssue: "같은 결제 안건" })).status).toBe("closed");
  });
  test("비서가 대표 말로 답한 결재면 그 대표 말에 표시가 붙고 허락으로 치지 않는다. 다시 따르면 돌아온다", async () => {
    const t = await world(), d = t.card("결제 수단"), words = "결제는 카드만 받는 걸로 정하자", said = t.said(words);
    t.store.answerDecision(d.id, { choice: "a", note: null }, { secretaryId: t.secretary.id, sourceMessageId: said.id, quote: words });
    expect(t.orch.findQuoteSource(t.project.id, words)).not.toHaveProperty("limit");
    await t.retire(d.id, true);
    expect(t.orch.findQuoteSource(t.project.id, words)).toMatchObject({ id: said.id, ended: true, pickedRisky: true, picked: expect.stringContaining("「카드만」(지금은 따르지 않음)"), limit: expect.stringContaining("지금 일의 허락이 아니다") });
    await expect(t.orch.closeAsk(t.store.requireMember(t.pm.id), { id: t.card("결제 화면").id, kind: "decided", reason: "이미 정함", userQuote: words })).rejects.toMatchObject({ code: "decision_close_evidence_invalid" });
    await t.retire(d.id, false);
    expect(t.orch.findQuoteSource(t.project.id, words)).not.toHaveProperty("ended");
  });
});

test("이어진 결정 기록은 함께 끝내지 않고, 응답과 대화와 알림이 남아 있다고 알린다", async () => {
  const t = await world(), d = t.card("환불 기한");
  await t.store.answerDecision(d.id, { choice: "a", note: "환불은 7일까지만 받자" });
  const rule = t.rule("환불은 7일까지 받는다", { id: d.id, body: "환불은 7일까지만 받자", at: d.createdAt });
  const { body } = await t.retire(d.id, true);
  expect(body.keptRules).toEqual([{ id: rule.id, text: "환불은 7일까지 받는다" }]);
  expect(t.store.listPending(t.pm.id).find(x => x.refId === d.id)!.text).toContain(`이 답과 이어진 결정 기록 #${rule.id} "환불은 7일까지 받는다" 는 대표가 아직 끝내지 않았으니 그대로 따릅니다`);
  expect(t.store.listMessages(t.project.id, { limit: 20 }).findLast(m => m.kind === "시스템")!.body).toContain("이 답과 이어진 결정 기록 1개는 계속 따라요");
  expect((await t.call("GET", `/api/projects/${t.project.id}/rules/${rule.id}`)).body.rule).not.toHaveProperty("endedAs");
  await t.call("DELETE", `/api/projects/${t.project.id}/rules/${rule.id}`);
  expect((await t.retire(d.id, true)).body).not.toHaveProperty("keptRules");
});

test("잠든 팀장이 물은 결재면 깨우지 않고 두었다가 다음에 깰 때 알린다", async () => {
  const t = await world(), worker = await withWorker(t), d = t.store.createDecision({ projectId: t.project.id, memberId: worker.id, who: worker.name, title: "버튼 색", options: [{ k: "a", label: "파랑" }, { k: "b", label: "초록" }] });
  await t.store.answerDecision(d.id, { choice: "a", note: null });
  t.runner.end(worker.id);
  t.store.patchMember(worker.id, { status: "asleep" });
  await t.retire(d.id, true);
  expect(t.store.listPending(worker.id).filter(x => x.refId === d.id && x.text.includes("더는 따르지 않기로"))).toMatchObject([{ wake: false }]);
  await t.orch.pump(worker.id);
  expect(t.store.requireMember(worker.id).status).toBe("asleep");
});

test("목록 결재: 항목을 새로 답하면 표시가 없어지고, 항목마다 다른 글로 답했어도 그 글들에 표시가 붙는다", async () => {
  const t = await world(), items = [{ title: "첫 화면 색", options: [{ k: "a", label: "파랑" }, { k: "b", label: "초록" }], rec: "a", recReason: "로고 색" }, { title: "문구 길이", options: [{ k: "s", label: "짧게" }, { k: "l", label: "길게" }], rec: "s", recReason: "한 줄" }];
  const d = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "총괄", title: "첫 화면", items }), color = t.said("화면 색은 파랑으로 가자"), length = t.said("화면 문구는 짧게 하자");
  const relay = (id: string, choice: string, said: { id: string; body: string }) => t.store.answerDecisionItems(d.id, { items: [{ id, choice }] }, { secretaryId: t.secretary.id, sourceMessageId: said.id, quote: said.body, quotes: new Map([[id, said.body]]) });
  relay("1", "a", color); relay("2", "s", length);
  await t.retire(d.id, true);
  for (const word of ["파랑으로", "짧게"]) expect(await t.line(word, "[대표 말]")).toContain("결재 '첫 화면': 지금은 따르지 않음");
  expect(t.store.answerDecisionItems(d.id, { items: [{ id: "1", choice: "b" }] }).decision).not.toHaveProperty("retiredAt");
  expect(await t.line("짧게", "[대표 말]")).not.toContain("따르지 않음");
});

test("대표 말로 정해져 닫힌 결재도 그 말에 표시가 붙는다. 같은 결정을 다시 남겼으면 옛말에 붙이지 않는다", async () => {
  const t = await world(), d = t.card("영업 시간"), words = t.said("주말에는 쉬는 걸로 하자. 평일은 여섯 시까지");
  t.store.closeDecision(d.id, { kind: "decided", reason: "이미 정함", by: "총괄", quote: "주말에는 쉬는 걸로 하자" });
  await t.retire(d.id, true);
  expect(await t.line("주말", "[대표 말]")).toContain("결재 '영업 시간': 지금은 따르지 않음");
  await t.retire(d.id, false);
  const rule = t.rule("평일은 여섯 시까지 연다", words);
  await t.call("DELETE", `/api/projects/${t.project.id}/rules/${rule.id}`);
  expect(await t.line("평일", "[대표 말]")).toContain("지금은 따르지 않음");
  expect((await t.call("POST", `/api/projects/${t.project.id}/rules`, { text: "평일은 여섯 시까지 연다", kind: "rule" })).status).toBeLessThan(300);
  expect(await t.line("평일", "[대표 말]")).not.toContain("따르지 않음");
});
