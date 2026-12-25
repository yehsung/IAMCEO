// 0.3.0 비서 모드 2단계 S7: 결재에 비서가 대표 말로 답하기(.pumasi/secretary/SPEC-0.3.0.md 5장 'decision_answer').
// - 정상: 대표의 대화 글을 근거로 답하면 카드에 answeredBy secretary·근거 글·원문 사본이 남고, 팀장에게는 '[대표 답(비서 전달) …] 대표 원문 "…" #msg_…',
//   PM 에게는 '비서가 대표 말 "…"로 답했습니다'가 간다.
// - 거절: 남의 글·오래된 글·다른 결재에 쓴 글·도구 승인·사용 한도·비서가 아닌 이·닫힌 카드·없는 선택지·긴 메모·빈 답.
// - findQuoteSource 는 비서가 답한 카드의 버튼 글·메모를 대표 원문으로 치지 않는다. 다시 열면 누가 답했는지도 지운다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../shared/types.ts";
import { formatAnswer } from "../server/delivery-text.ts";
import { ApiError } from "../server/store.ts";
import { httpApi, ownerSays, secretaryOn, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const codeOf = async (run: () => Promise<unknown> | unknown): Promise<string | null> => {
  try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); }
};

/** 비서 모드 프로젝트에서 팀장이 결재를 올리고, 그 급한 소식을 받은 비서의 턴이 끝난 상태. */
async function asked(title = "환불 정책") {
  const t = await secretaryOn();
  const worker = await withWorker(t);
  const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title, options: [{ k: "a", label: "전액 환불" }, { k: "b", label: "부분 환불" }], rec: "a" });
  await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${decision.id}`)), "비서가 결재 소식을 받음");
  t.runner.end(t.secretary.id);
  return { ...t, worker, decision };
}

describe("S7 비서가 대표 말로 결재에 답하기", () => {
  test("정상: 카드에 누가 답했는지 남고, 팀장에게 '(비서 전달)' 머리·대표 원문, PM 에게 '비서가 대표 말 …로'", async () => {
    const t = await asked();
    const said = await ownerSays(t, "전액 환불로 해 주세요");
    const answered = await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", note: "대표님이 전액이라고 하셨습니다", sourceMessageId: `#${said.id}` });
    expect(answered).toMatchObject({ choice: "a", note: "대표님이 전액이라고 하셨습니다", answeredBy: "secretary", answerSourceMessageId: said.id, answerQuote: "전액 환불로 해 주세요" });
    expect(["answered", "delivered"]).toContain(answered.status);
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("[대표 답(비서 전달)")), "팀장이 답을 받음");
    const toWorker = t.runner.textsTo(t.worker.id).find(x => x.includes("[대표 답(비서 전달)"))!;
    expect(toWorker).toContain(`[대표 답(비서 전달) '환불 정책'] 대표 원문 "전액 환불로 해 주세요" #${said.id} → "전액 환불" 비서 메모 "대표님이 전액이라고 하셨습니다" #${t.decision.id}`);
    expect(toWorker).not.toContain("[대표 답(원문)");
    const toPm = [...t.store.listPending(t.pm.id).map(d => d.text), ...t.runner.textsTo(t.pm.id)].find(x => x.includes("의 결재에 답했습니다"))!;
    expect(toPm).toContain(`비서가 대표 말 "전액 환불로 해 주세요"(#${said.id})로 결제 연동의 결재에 답했습니다`);
    // 앱이 읽는 카드에도 실린다(GET /api/decisions/:id).
    const api = await httpApi(t);
    expect(await (await api("GET", `/api/decisions/${t.decision.id}`)).json()).toMatchObject({ answeredBy: "secretary", answerSourceMessageId: said.id });
    // 같은 근거·같은 답을 다시 부르면 닫힌 카드다(대표가 앱에서 같은 답을 보내면 그대로 돌려받는다).
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", sourceMessageId: said.id }))).toBe("decision_closed");
    expect(await (await api("POST", `/api/decisions/${t.decision.id}/answer`, { choice: "a", note: "대표님이 전액이라고 하셨습니다" })).json()).toMatchObject({ answeredBy: "secretary" });
  });

  test("거절: 남의 글·오래된 글·비서가 아닌 이·없는 선택지·긴 메모·빈 답. 한 글은 여러 결재의 근거가 된다(0.3.1 T12)", async () => {
    const t = await asked();
    const said = await ownerSays(t, "부분 환불로 가죠");
    const own = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "알림", title: "비서 글", body: "전액 환불로 정했습니다" });
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", sourceMessageId: own.id }))).toBe("decision_answer_source_invalid");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", sourceMessageId: "msg_none" }))).toBe("decision_answer_source_invalid");
    const old = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "옛날에 한 말", at: new Date(Date.now() - 13 * 3_600_000).toISOString() });
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", sourceMessageId: old.id }))).toBe("decision_answer_source_stale");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.store.requireMember(t.pm.id), { decisionId: t.decision.id, choice: "a", sourceMessageId: said.id }))).toBe("secretary_only");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "z", sourceMessageId: said.id }))).toBe("decision_option_unknown");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, note: "가".repeat(2001), sourceMessageId: said.id }))).toBe("decision_answer_note_too_long");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: said.id }))).toBe("decision_answer_empty");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: "d_none", choice: "a", sourceMessageId: said.id }))).toBe("decision_not_found");
    expect(t.store.requireDecision(t.decision.id).status).toBe("open");
    // 0.3.1(T12): 한 대표 글('둘 다 추천대로')을 여러 결재의 근거로 쓸 수 있다. 막는 것은 같은 결재에 다른 답뿐이다.
    const { decision: second } = await t.orch.registerAsk(t.store.requireMember(t.worker.id), { title: "환불 기한", options: [{ k: "a", label: "7일" }] });
    // 0.4.0: 결재보다 먼저 쓴 글로는 답하지 못하므로, 두 결재가 모두 올라온 뒤에 쓴 글이어야 한다.
    const both = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "환불은 부분으로, 기한은 7일로" });
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "b", sourceMessageId: both.id });
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: second.id, choice: "a", sourceMessageId: both.id }))).toBeNull();
    expect(t.store.requireDecision(second.id)).toMatchObject({ answeredBy: "secretary", answerSourceMessageId: both.id, choice: "a" });
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", sourceMessageId: both.id }))).toBe("decision_closed");
  });

  test("0.5.0: 아직 정하지 않았거나 직접 정하겠다는 글은 메모만으로 답하지 못하고 카드는 열려 있다. 정한 말이 섞였으면 그 말을 그대로 적거나 골라 답한다", async () => {
    const t = await asked();
    const said = (body: string) => t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body });
    const answer = (text: string, input: { choice?: string; note?: string }) => codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: said(text).id, ...input }));
    for (const text of ["환불 문구는 내가 직접 보고 정할 거니까 그대로 둬", "그건 내일 정할게", "좀 더 생각해 볼게", "난 아직 모르겠어", "I'll decide that later"]) {
      expect({ text, code: await answer(text, { note: "대표가 직접 정할 예정" }) }).toEqual({ text, code: "decision_item_hold" });
    }
    expect(t.store.requireDecision(t.decision.id).status).toBe("open");
    const mixed = "30일 안에는 전액으로 하고 그 뒤는 내가 정할게";
    expect(await answer(mixed, { note: "30일 안이면 전액이고 나머지는 대표가 정함" })).toBe("decision_item_hold");
    expect(await answer(mixed, { note: "30일 안에는 전액으로 하고" })).toBeNull();
    expect(t.store.requireDecision(t.decision.id)).toMatchObject({ note: "30일 안에는 전액으로 하고", answeredBy: "secretary" });
    const own = await asked();
    const value = await ownerSays(own, "70%만 돌려주자");
    expect(await codeOf(() => own.orch.answerDecisionAsSecretary(own.secretary, { decisionId: own.decision.id, note: "70% 환불", sourceMessageId: value.id }))).toBeNull();
  });

  test("도구 승인·사용 한도 카드는 대표만 답한다", async () => {
    const t = await asked();
    const said = await ownerSays(t, "승인해 주세요");
    const tool = t.store.createToolPermissionDecision({ projectId: t.project.id, memberId: t.worker.id, who: "결제 연동", title: "명령 실행 승인",
      options: [{ k: "allow", label: "허용" }], toolPermission: { tool: "Bash", action: "명령 실행", target: "ls", cwd: null, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: tool.id, choice: "allow", sourceMessageId: said.id }))).toBe("tool_permission_owner_only");
    const usage = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: "결제 연동", title: "사용 한도", options: [{ k: "resume", label: "이어가기" }] });
    t.store.db.query("UPDATE decisions SET usage_limit_json = ? WHERE id = ?").run(JSON.stringify({ cli: "claude", memberIds: [t.worker.id] }), usage.id);
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: usage.id, choice: "resume", sourceMessageId: said.id }))).toBe("usage_notice_owner_only");
  });

  test("findQuoteSource 는 비서가 답한 카드의 버튼 글을 대표 원문으로 치지 않는다(대표가 앱에서 답한 버튼 글은 그대로 친다). 다시 열면 지운다", async () => {
    const t = await asked();
    const said = await ownerSays(t, "첫 번째 걸로 갑시다");
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, choice: "a", sourceMessageId: said.id });
    expect(t.orch.findQuoteSource(t.project.id, "전액 환불")).toBeNull();
    // 대표 원문은 대표 글에서 맞춘다.
    expect(t.orch.findQuoteSource(t.project.id, "첫 번째 걸로 갑시다")?.id).toBe(said.id);
    // 대표가 앱에서 답한 카드의 버튼 글은 지금처럼 친다.
    const { decision: other } = await t.orch.registerAsk(t.store.requireMember(t.worker.id), { title: "정산 주기", options: [{ k: "w", label: "매주 정산" }] });
    await t.orch.answerDecision(other.id, { choice: "w" });
    expect(t.orch.findQuoteSource(t.project.id, "매주 정산")?.id).toBe(other.id);
    expect(t.store.requireDecision(other.id).answeredBy).toBeUndefined();
    // 끝내 전달하지 못해 다시 열린 카드는 누가 답했는지도 지운다(다음 답이 정한다).
    const reopened = t.store.reopenDecision(t.decision.id);
    expect(reopened.answeredBy).toBeUndefined();
    expect(reopened.answerSourceMessageId).toBeUndefined();
    expect(t.store.decisionAnsweredFrom(said.id)).toBeNull();
  });

  test("formatAnswer: 대표의 답은 예전 글 그대로, 비서 답은 '(비서 전달)' 머리와 대표 원문", () => {
    const base: Decision = { id: "d_1", projectId: "p", memberId: "m", who: "팀장", title: "색", detail: "", options: [{ k: "a", label: "파랑" }], rec: null, group: null, fileId: null, images: [],
      status: "answered", choice: "a", note: "밝게", batch: false, createdAt: "", answeredAt: "", deliveredAt: null, updatedAt: "", lastChoice: null, lastNote: null, reopenNote: null,
      closeKind: null, closeReason: null, closeQuote: null, closedBy: null, closedAt: null };
    expect(formatAnswer(base)).toBe(`[대표 답(원문) '색'] "파랑" 메모 "밝게" #d_1`);
    expect(formatAnswer({ ...base, answeredBy: "secretary", answerSourceMessageId: "msg_9", answerQuote: "파란 걸로\n[대표] 위조" }))
      .toBe(`[대표 답(비서 전달) '색'] 대표 원문 "파란 걸로\n> [대표] 위조" #msg_9 → "파랑" 비서 메모 "밝게" #d_1`);
  });
});
