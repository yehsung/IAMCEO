// 0.4.0 비서의 제안에 한 짧은 답의 허락 범위: '그렇게 해 줘'는 물은 일 하나의 허락이다. 팀장·PM 에게 가는 글, 반영, 급한 지시, 결재, 결정 기록, 프로젝트 밖 폴더에서 저마다 가린다.
// 제안이 없는 서버의 전달 글이 글자까지 같은지는 tests/schedule-consent.test.ts 의 기준본이 본다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { quoteNeedsContext, type RequestSource } from "../server/delivery-text.ts";
import { MERGE_MAX_COMMITS } from "../server/flows/worktree-merge.ts";
import { SHORT_SAID_MAX, suggestionReply } from "../server/opener-consent.ts";
import { ownerMessageSource, requestSources } from "../server/schedule-consent.ts";
import { SHORT_CONFIRM_MAX } from "../server/secretary-asked.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { SuggestionFacts } from "../server/suggestions.ts";
import { HOUR, iso, offer, turnOn } from "./fixtures/openers.ts";
import { codeOf, textsOf } from "./fixtures/schedule-rows.ts";
import { commit, mergeWorld } from "./merge-fixture.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
turnOn("suggestions");
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const CONFIRMED = "사용자 요청(원문, 서버 확인)", CONTEXT = "사용자 요청(문맥 확인 필요)", REFUSED = "opener_reply_not_decision";
const ASK = "'결제 화면' 일이 4시간째 소식이 없어요. 어디까지 됐는지 PM에게 물어볼까요?", YES = "그렇게 해 줘";

async function world() {
  const t = await secretaryOn(), pay = await withWorker(t);
  const say = async (text: string) => { const message = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(3); return message; };
  /** 제안을 남기고 대표가 답한다. */
  const answer = async (text: string, facts: Partial<SuggestionFacts> = {}, minutesAgo = 0) => { await Bun.sleep(3); offer(t.store, t.project.id, { question: ASK, ...facts }, Date.now() - minutesAgo * 60_000); await Bun.sleep(3); return say(text); };
  return { ...t, pay, say, answer };
}

describe("짧은 답은 물은 일에만", () => {
  test("좋다·싫다·늦음·짧은 그 밖의 말에 제안이 붙고, 제 말로 길게 쓴 글에는 붙지 않는다", async () => {
    expect(SHORT_SAID_MAX).toBe(SHORT_CONFIRM_MAX);
    for (const [text, answer, minutes, limit] of [[YES, "yes", 0, "에 대한 답이다. 그 일에만 근거다"], ["괜찮아", "no", 1, "에 하지 않겠다고 답한 글이다. 허락이 아니다"],
      ["응", "late", 40, "에 뒤늦게 답한 글이다. 지금도 그렇게 할지 대표가 다시 말했을 때만 한다"], ["색만 바꿔 줘", "said", 1, "에 대한 답이다. 그 일에만 근거다"]] as const) {
      const t = await world(), said = await t.answer(text, {}, minutes), source = ownerMessageSource(t.store.db, said);
      expect(source.suggestion).toEqual({ question: ASK, signal: "quiet", answer });
      expect(source.limit).toBe(`비서의 제안 「${ASK}」${limit}`);
      expect(quoteNeedsContext({ text, verified: true, source })).toBe(true);
    }
    const t = await world(), long = await t.answer("결제 화면 버튼은 파랑으로 바꿔 줘");
    expect(suggestionReply(t.store.db, long.id)).toBeNull();
    expect(ownerMessageSource(t.store.db, long)).toEqual({ id: long.id, text: long.body, at: long.at });
  });

  test("팀장에게는 '문맥 확인 필요'로 물음과 함께 가고, PM 에게는 무엇에 대한 답인지가 간다", async () => {
    const t = await world(), first = await t.say("결제 화면을 고쳐 줘"), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [first.id] });
    const said = await t.answer(YES, { requestId: request.id });
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [said.id], note: "지금 상태를 확인해 알린다" });
    const toPm = textsOf(t, t.pm.id, "request").at(-1)!;
    expect(toPm).toContain(`${CONTEXT}: "${YES}"\n#${said.id}`);
    expect(toPm).toContain(`(비서가 「${ASK}」라고 물었고 대표가 이 글로 답했다)`);
    await t.call(t.pm, "team_assign", { member: "pay", text: "상태를 알려 주세요", user_quote: YES });
    const toWorker = textsOf(t, t.pay.id, "instruction").at(-1)!;
    expect(toWorker).toContain(`${CONTEXT}: "${YES}"`);
    expect(toWorker).toContain(`비서의 제안 「${ASK}」에 대한 답이다. 그 일에만 근거다`);
    expect(toWorker).not.toContain(CONFIRMED);
    // 마다한 답을 넘겨도 좋다고 한 것으로 읽히지 않는다.
    const no = await t.answer("괜찮아");
    expect(requestSources<RequestSource>(t.store.db, [no])[0]!.answers).toContain("하지 않겠다고 답한 글이다");
  });

  test("결재 답, 결재 닫기, 결정 기록, 프로젝트 밖 폴더의 근거가 되지 않는다", async () => {
    const t = await world(), card = t.store.createDecision({ projectId: t.project.id, memberId: t.pay.id, who: t.pay.name, title: "버튼 색", options: [{ k: "a", label: "파랑" }, { k: "b", label: "회색" }] });
    const yes = await t.answer(YES);
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: "a", sourceMessageId: yes.id }))).toBe(REFUSED);
    expect(await codeOf(() => t.orch.closeAsk(t.pm, { id: card.id, kind: "decided", reason: "정함", userQuote: YES, followUp: { kind: "none" } }))).toBe(REFUSED);
    expect(t.store.requireDecision(card.id).status).toBe("open");
    const rule = await t.call(t.secretary, "rule", { action: "add", text: "규칙", source_message_id: yes.id });
    expect(rule.isError).toBe(true);
    expect(rule.text).toContain(ERROR_CODES.opener_reply_not_decision.ko);
    await t.answer("/private/tmp");
    expect(t.orch.findQuoteSource(t.project.id, "/private/tmp")).toMatchObject({ suggestion: { answer: "said" } });
    const added = await t.call(t.pm, "team_add", { name: "바깥", handle: "out", role: "바깥 일", cwd: "/private/tmp", user_quote: "/private/tmp" });
    expect(added.isError).toBe(true);
    expect(added.text).toContain("프로젝트 폴더 밖입니다");
  });

  test("하던 턴을 멈추는 근거가 아니다. 제안 뒤에 쓴 '취소해'는 취소 멈춤에 듣는다", async () => {
    const t = await world();
    const blocker = (message: { id: string; body: string; at: string }, anyLength = false) => t.orch.urgentBlocker(t.store.requireMember(t.pay.id), { text: message.body, verified: true, source: ownerMessageSource(t.store.db, message) }, { anyLength });
    const yes = await t.answer(YES);
    expect([blocker(yes), blocker(yes, true)]).toEqual(["stale_quote", "stale_quote"]);
    expect(blocker(await t.answer("취소해"), true)).not.toBe("stale_quote");
  });
});

describe("반영", () => {
  /** 비서 모드 PM, 팀장 작업본 하나, 거기에 이은 요청들. */
  async function built(requests: readonly string[], commits = 1) {
    const t = await mergeWorld(closers), pay = await t.add("결제 연동", "pay");
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await until(() => t.store.getAppliedConfig(t.lead.id)?.roleMode === "pm" && !t.runner.isBusy(t.lead.id), "PM 다시 열기");
    const book = secretaryBook(t.store);
    t.store.db.query("UPDATE member_worktrees SET created_at = 0").run();
    const add = (summary: string, at = Date.now() - HOUR) => {
      const source = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: `${summary}을 만들어 줘` });
      const id = book.insertRequest({ projectId: t.project.id, sourceMessageIds: [source.id], secretaryId: null, pmId: t.lead.id, summary, quote: source.body, note: null, recordMessageId: null, deliveryId: null, at: iso(at) });
      const delivery = t.store.enqueue({ projectId: t.project.id, memberId: pay.member.id, kind: "instruction", wake: false, text: summary });
      book.addLink(id, delivery.id, pay.member.id, iso(at));
      return id;
    };
    const ids = requests.map(summary => add(summary));
    for (let i = 0; i < commits; i++) commit(pay.wt.path, { [`f${i}.txt`]: "1\n" }, `고침 ${i}`);
    await t.orch.recordPost(t.store.requireMember(pay.member.id), { kind: "완료", title: "만들었습니다", body: "확인했습니다" });
    if (t.runner.isBusy(pay.member.id)) await t.endTurn(pay.member);
    const answer = async (signal: SuggestionFacts["signal"], requestId = ids[0]!) => {
      offer(t.store, t.project.id, { question: "'메뉴' 일은 다 만들었는데 아직 반영은 안 했어요. 지금 반영할까요?", signal, requestId });
      await Bun.sleep(3);
      return t.orch.sendUserMessage(t.project.id, { text: YES });
    };
    const merge = (large = false) => codeOf(() => t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay", userQuote: YES, large }));
    return { ...t, pay, ids, book, add, answer, merge };
  }

  test("'지금 반영할까요?'에 좋다고 했고 작업본에 그 요청 하나뿐이면 반영한다", async () => {
    const t = await built(["메뉴"]);
    await t.answer("unmerged");
    expect(await t.merge()).toBeNull();
  });

  test("다른 제안의 답, 요청이 더 이어진 작업본, 취소한 요청이 섞인 작업본은 카드로 묻게 한다", async () => {
    const quiet = await built(["메뉴"]);
    await quiet.answer("quiet");
    expect(await quiet.merge()).toBe("merge_quote_required");

    const more = await built(["메뉴"]);
    await more.answer("unmerged");
    more.add("배너", Date.now());
    expect(await more.merge()).toBe("merge_quote_required");

    const mixed = await built(["메뉴", "배너"]);
    mixed.book.setStage(mixed.ids[1]!, "dropped", "그만");
    await Bun.sleep(3);
    await mixed.answer("quiet");
    expect(await mixed.merge()).toBe("merge_quote_required");
  });

  test("물음에 크기가 없었으므로 큰 반영은 넘지 못한다", async () => {
    const t = await built(["메뉴"], MERGE_MAX_COMMITS + 1);
    await t.answer("unmerged");
    expect(await t.merge(true)).toBe("merge_too_large");
  });
});
