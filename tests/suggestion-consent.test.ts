// 0.4.0 비서의 제안에 한 짧은 답의 허락 범위: '그렇게 해 줘'는 물은 일 하나의 허락이다. 팀장·PM 에게 가는 글, 반영, 급한 지시, 결재, 결정 기록, 프로젝트 밖 폴더에서 저마다 가린다.
// 제안이 없는 서버의 전달 글이 글자까지 같은지는 tests/schedule-consent.test.ts 의 기준본이 본다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { quoteNeedsContext, type RequestSource } from "../server/delivery-text.ts";
import { MERGE_MAX_COMMITS } from "../server/flows/worktree-merge.ts";
import { projectFlows } from "../server/project-flow.ts";
import { SAID_FRESH_MS, SHORT_SAID_MAX, suggestionReply } from "../server/opener-consent.ts";
import { ownerMessageSource, requestSources } from "../server/schedule-consent.ts";
import { CONFIRM_FRESH_MS, SHORT_CONFIRM_MAX } from "../server/secretary-asked.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { SuggestionFacts } from "../server/suggestions.ts";
import { HOUR, iso, offer } from "./fixtures/openers.ts";
import { codeOf, textsOf } from "./fixtures/schedule-rows.ts";
import { commit, git, mergeWorld } from "./merge-fixture.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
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
    expect([SHORT_SAID_MAX, SAID_FRESH_MS]).toEqual([SHORT_CONFIRM_MAX, CONFIRM_FRESH_MS]);
    for (const [text, answer, minutes, limit] of [[YES, "yes", 0, `비서의 제안 「${ASK}」에 대한 답이다. 그 일에만 근거다`], ["괜찮아", "no", 1, `비서의 제안 「${ASK}」에 하지 않겠다고 답한 글이다. 허락이 아니다`],
      ["응", "late", 40, `비서의 제안 「${ASK}」에 뒤늦게 답한 글이다. 지금도 그렇게 할지 대표가 다시 말했을 때만 한다`],
      ["색만 바꿔 줘", "said", 1, `바로 앞에 비서가 「${ASK}」라고 물었다. 이 글이 그 답인지는 글을 읽고 정한다. 배포·삭제 같은 일의 허락으로 보지 않는다`]] as const) {
      const t = await world(), said = await t.answer(text, {}, minutes), source = ownerMessageSource(t.store.db, said);
      expect(source.suggestion).toEqual({ question: ASK, signal: "quiet", answer });
      expect(source.limit).toBe(limit);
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

  test("제안 바로 뒤라도 결재를 짚어 한 말은 그 결재의 답이고, 제안의 물음은 근거에 붙지 않는다", async () => {
    const options = [{ k: "a", label: "파랑" }, { k: "b", label: "회색" }];
    for (const [text, code] of [["버튼은 파랑으로 해", null], ["회색으로", null], ["첫 번째로", REFUSED], ["추천대로 해", REFUSED], ["결제 화면 먼저", REFUSED], ["응 파랑", null], ["잠깐만", REFUSED]] as const) {
      const t = await world(), card = t.store.createDecision({ projectId: t.project.id, memberId: t.pay.id, who: t.pay.name, title: "결제 버튼 색", options });
      const said = await t.answer(text);
      expect([text, suggestionReply(t.store.db, said.id)?.question]).toEqual([text, ASK]);
      expect([text, await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: text === "회색으로" ? "b" : "a", sourceMessageId: said.id }))]).toEqual([text, code]);
      if (code) continue;
      expect(t.store.requireDecision(card.id).answerQuote).toBe(text);
      expect(textsOf(t, t.pay.id, "answer").at(-1)).not.toContain("물어볼까요");
    }
    // 목록 결재의 항목도 같다.
    const t = await world(), list = t.store.createDecision({ projectId: t.project.id, memberId: t.pay.id, who: t.pay.name, title: "정할 것", items: [{ title: "버튼 색", options, rec: "a", recReason: "눈에 띕니다" }, { title: "글자 크기", options: [{ k: "a", label: "크게" }, { k: "b", label: "작게" }], rec: "a", recReason: "읽기 쉽습니다" }] });
    const said = await t.answer("버튼은 파랑으로 해");
    const answered = await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: list.id, sourceMessageId: said.id, items: [{ id: "1", choice: "a", quote: "버튼은 파랑으로 해" }] });
    expect(answered.items!.map(i => i.answer?.quote ?? null)).toEqual(["버튼은 파랑으로 해", null]);
  });

  test("제안 뒤에 쓴 짧은 새 지시는 팀장에게도 그 제안의 답이라고 못 박지 않는다", async () => {
    const t = await world(), text = "로그인 고쳐 줘", said = await t.answer(text);
    expect(suggestionReply(t.store.db, said.id)?.answer).toBe("said");
    await t.call(t.pm, "team_assign", { member: "pay", text: "로그인 오류를 고쳐 주세요", user_quote: text });
    const toWorker = textsOf(t, t.pay.id, "instruction").at(-1)!;
    expect(toWorker).toContain(`${CONTEXT}: "${text}"`);
    expect(toWorker).toContain(`바로 앞에 비서가 「${ASK}」라고 물었다. 이 글이 그 답인지는 글을 읽고 정한다. 배포·삭제 같은 일의 허락으로 보지 않는다`);
    expect(toWorker).not.toContain("그 일에만 근거다");
    expect(toWorker).not.toContain(CONFIRMED);
  });

  test("제안 뒤의 짧은 그 밖의 말은 PM 에게 답이라고 못 박지 않고, 기록이 거절되면 무엇을 해야 하는지 알려 준다", async () => {
    const t = await world(), said = await t.answer("색만 바꿔 줘");
    expect(requestSources<RequestSource>(t.store.db, [said])[0]!.answers).toBe(`(바로 앞에 비서가 「${ASK}」라고 물었다. 이 글이 그 답인지는 글을 읽고 정한다)`);
    const rule = await t.call(t.secretary, "rule", { action: "add", text: "규칙", source_message_id: said.id });
    expect(rule.isError).toBe(true);
    expect(rule.text).toContain("단추(choices)로 한 번 묻고, 그렇다고 한 답의 글 번호로 다시 부르세요");
  });

  test("상관없는 결재의 '추천안으로 먼저'를 세우지 못한다. 기다리라고 한 말이나 그 결재를 짚어 한 말로만 세운다", async () => {
    for (const [first, said, held] of [["괜찮아", null, false], ["제안 그만 받기", null, false], ["나중에", null, false], ["그렇게 해 줘", null, false], ["기다리지 마", null, false], ["그렇게 해 줘", "괜찮아", false],
      ["기다려", null, true], ["버튼 색은 기다려", null, true], ["버튼은 파랑으로 해", null, true], ["그렇게 해 줘", "기다려", true]] as const) {
      const t = await world(), card = t.store.createDecision({ projectId: t.project.id, memberId: t.pay.id, who: t.pay.name, title: "버튼 색", options: [{ k: "a", label: "파랑" }, { k: "b", label: "회색" }] });
      const answered = await t.answer(first), source = said ? await t.say(said) : answered;
      expect(suggestionReply(t.store.db, source.id)).not.toBeNull();
      // 이 카드에는 먼저 할 추천안이 없어, 근거 검사를 지나면 그 까닭으로 거절된다(세우는 일은 tests/provisional-decision.test.ts 가 본다).
      expect([first, said, await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, hold: true, sourceMessageId: source.id }))]).toEqual([first, said, held ? "provisional_not_available" : REFUSED]);
    }
  });

  test("하던 턴을 멈추는 근거가 아니다. 제안 뒤에 쓴 '취소해'는 취소 멈춤에 듣는다", async () => {
    const t = await world();
    const blocker = (message: { id: string; body: string; at: string }, anyLength = false) => t.orch.urgentBlocker(t.store.requireMember(t.pay.id), { text: message.body, verified: true, source: ownerMessageSource(t.store.db, message) }, { anyLength });
    const yes = await t.answer(YES);
    expect([blocker(yes), blocker(yes, true)]).toEqual(["stale_quote", "stale_quote"]);
    expect(blocker(await t.answer("취소해"), true)).not.toBe("stale_quote");
  });
});

describe("비서가 다시 말하기 전에 또 보낸 글", () => {
  const lineOf = (t: Awaited<ReturnType<typeof world>>, id: string) => t.store.listDeliveriesByRef("message", id).find(d => d.kind === "user_message")!.text;
  test("같은 버튼을 또 눌렀거나 다른 말 뒤에 누른 글도 결재 답, 닫기, 기록, 급한 지시, 폴더의 근거가 아니다", async () => {
    for (const [first, answer, line] of [[YES, "yes", "이미 좋다고 답한 뒤 같은 뜻으로 또 보낸 글이다"], ["잠깐만", "again", "지금도 그렇게 할지 한 번 묻는다"], ["괜찮아", "again", "지금도 그렇게 할지 한 번 묻는다"]] as const) {
      const t = await world(), card = t.store.createDecision({ projectId: t.project.id, memberId: t.pay.id, who: t.pay.name, title: "운영에 배포할까요", options: [{ k: "a", label: "배포" }, { k: "b", label: "기다림" }] });
      await t.answer(first);
      const again = await t.say(YES), source = ownerMessageSource(t.store.db, again);
      expect(source.suggestion).toEqual({ question: ASK, signal: "quiet", answer });
      expect(source.limit).toContain(`비서의 제안 「${ASK}」에`);
      expect(lineOf(t, again.id)).toContain(line);
      expect(lineOf(t, again.id)).toContain("다른 결재나 다른 일의 답이 아니다");
      expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: "a", sourceMessageId: again.id }))).toBe(REFUSED);
      expect(await codeOf(() => t.orch.closeAsk(t.pm, { id: card.id, kind: "decided", reason: "정함", userQuote: YES, followUp: { kind: "none" } }))).toBe(REFUSED);
      expect(t.store.requireDecision(card.id).status).toBe("open");
      expect((await t.call(t.secretary, "rule", { action: "add", text: "규칙", source_message_id: again.id })).text).toContain(ERROR_CODES.opener_reply_not_decision.ko);
      expect(t.orch.urgentBlocker(t.store.requireMember(t.pay.id), { text: again.body, verified: true, source }, { anyLength: true })).toBe("stale_quote");
      await t.say("/private/tmp");
      expect((await t.call(t.pm, "team_add", { name: "바깥", handle: "out", role: "바깥 일", cwd: "/private/tmp", user_quote: "/private/tmp" })).text).toContain("프로젝트 폴더 밖입니다");
    }
  });

  test("좋다고 했다가 '괜찮아'라고 하면 앞의 글도 허락이 아니다", async () => {
    const t = await world(), yes = await t.answer(YES), no = await t.say("괜찮아");
    expect(lineOf(t, no.id)).toContain("하지 말라고 다시 답했다");
    expect([yes, no].map(m => suggestionReply(t.store.db, m.id)?.answer)).toEqual(["again", "no"]);
  });

  test("제 말로 길게 쓴 글, 비서가 다시 말한 뒤의 글, 팀원에게 쓴 글은 보통 대표 글이다. 덧붙인 '취소해'는 취소에 듣는다", async () => {
    const t = await world();
    await t.answer(YES);
    expect(suggestionReply(t.store.db, (await t.say("결제 화면 버튼은 파랑으로 바꿔 줘")).id)).toBeNull();
    const direct = await t.orch.sendUserMessage(t.project.id, { text: YES, targetMemberId: t.pm.id });
    expect(suggestionReply(t.store.db, direct.id)).toBeNull();
    const cancel = await t.say("취소해");
    expect(t.orch.urgentBlocker(t.store.requireMember(t.pay.id), { text: cancel.body, verified: true, source: ownerMessageSource(t.store.db, cancel) }, { anyLength: true })).not.toBe("stale_quote");
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "답변", body: "버튼은 파랑으로 할까요?" });
    await Bun.sleep(3);
    expect(suggestionReply(t.store.db, (await t.say(YES)).id)).toBeNull();
    // 옛 제안의 '제안 그만 받기'는 뒤에 다른 글이 있어도 그 버튼의 글이다.
    expect(suggestionReply(t.store.db, (await t.say("제안 그만 받기")).id)?.answer).toBe("stop");
  });
});

describe("반영", () => {
  /** 비서 모드 PM, 팀장 작업본 하나, 거기에 이은 요청들. */
  async function built(requests: readonly string[], commits = 1, asks = true) {
    const t = await mergeWorld(closers), pay = await t.add("결제 연동", "pay");
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    // 합치기 전에 늘 묻는 프로젝트(비서 없이 쓰다 올린 곳의 처음 값)에서 무엇이 근거가 되는지 본다. 묻지 않는 프로젝트는 맨 아래 시험이다.
    if (asks) projectFlows(t.store).save(t.project.id, { commitWithoutAsking: false });
    await until(() => t.store.getAppliedConfig(t.lead.id)?.roleMode === "pm" && !t.runner.isBusy(t.lead.id), "PM 다시 열기");
    const book = secretaryBook(t.store);
    t.store.db.query("UPDATE member_worktrees SET created_at = 0").run();
    const add = (summary: string, at = Date.now() - HOUR) => {
      const source = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: `${summary}을 만들어 줘` });
      const id = book.insertRequest({ projectId: t.project.id, sourceMessageIds: [source.id], secretaryId: null, pmId: t.lead.id, summary, quote: source.body, note: null, recordMessageId: null, deliveryId: null, at: iso(at) });
      const delivery = t.store.enqueue({ projectId: t.project.id, memberId: pay.member.id, kind: "instruction", wake: false, text: summary });
      book.addLink(id, delivery.id, pay.member.id, iso(at));
      t.store.setDeliveryStatus(delivery.id, "delivered");
      return id;
    };
    const ids = requests.map(summary => add(summary));
    for (let i = 0; i < commits; i++) commit(pay.wt.path, { [`f${i}.txt`]: "1\n" }, `고침 ${i}`);
    await t.orch.recordPost(t.store.requireMember(pay.member.id), { kind: "완료", title: "만들었습니다", body: "확인했습니다" });
    if (t.runner.isBusy(pay.member.id)) await t.endTurn(pay.member);
    const answer = async (signal: SuggestionFacts["signal"], requestId = ids[0]!, text = YES) => {
      offer(t.store, t.project.id, { question: "'메뉴' 일은 다 만들었는데 아직 프로젝트에 합치지 않았어요. 지금 합칠까요?", signal, requestId });
      await Bun.sleep(3);
      return t.orch.sendUserMessage(t.project.id, { text });
    };
    const merge = (large = false) => codeOf(() => t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay", userQuote: YES, large }));
    return { ...t, pay, ids, book, add, answer, merge };
  }

  test("'지금 합칠까요?'에 좋다고 했고 작업본에 그 요청 하나뿐이면 반영한다", async () => {
    const t = await built(["메뉴"]);
    await t.answer("unmerged");
    expect(await t.merge()).toBeNull();
  });

  test("같은 버튼을 두 번 눌러도 물은 반영만 된다. 다른 말 뒤에 눌렀거나 마음을 바꿨으면 안 된다", async () => {
    const send = async (t: Awaited<ReturnType<typeof built>>, text: string) => { await Bun.sleep(3); await t.orch.sendUserMessage(t.project.id, { text }); };
    const twice = await built(["메뉴"]);
    await twice.answer("unmerged"); await send(twice, YES);
    expect(await twice.merge()).toBeNull();
    const other = await built(["메뉴"]);
    await other.answer("quiet"); await send(other, YES);
    expect(await other.merge()).toBe("merge_quote_required");
    const wait = await built(["메뉴"]);
    await wait.answer("unmerged", undefined, "잠깐만"); await send(wait, YES);
    expect(await wait.merge()).toBe("merge_quote_required");
    const back = await built(["메뉴"]);
    await back.answer("unmerged"); await send(back, "괜찮아");
    expect(await back.merge()).toBe("merge_quote_required");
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

  test("아침 브리핑 뒤의 '그렇게 해 줘'는 반영의 근거가 아니다", async () => {
    const t = await built(["메뉴"]), secretary = t.store.getSecretary(t.project.id)!;
    const said = t.store.createMessage({ projectId: t.project.id, memberId: secretary.id, who: secretary.name, kind: "알림", body: "메뉴는 다 만들었고 아직 반영하지 않았어요." });
    t.store.db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, message_id, created_at, updated_at) VALUES ('op_b', ?, 'briefing', '2026-01-01', '2026-01-01', 'sent', ?, ?, 1, 1)").run(t.project.id, JSON.stringify({ at: 1, decide: [`${t.ids[0]}:unmerged`] }), said.id);
    await Bun.sleep(3);
    await t.orch.sendUserMessage(t.project.id, { text: YES });
    expect(await t.merge()).toBe("merge_quote_required");
    // 브리핑이 아닌 보통 글 뒤의 같은 말은 지금 그대로다.
    t.store.db.query("DELETE FROM secretary_openers").run();
    expect(await t.merge()).toBeNull();
  });

  test("물음에 크기가 없었으므로 큰 반영은 넘지 못한다", async () => {
    const t = await built(["메뉴"], MERGE_MAX_COMMITS + 1);
    await t.answer("unmerged");
    expect(await t.merge(true)).toBe("merge_too_large");
  });

  test("묻지 않고 합치는 프로젝트: 작은 일은 제안의 답과 상관없이 들어간다. 좋다고 했어도 물음에 없던 삭제는 카드로 묻고, 마다했으면 작은 일도 묻는다", async () => {
    const plain = await built(["메뉴"], 1, false);
    await plain.answer("quiet");
    expect(await plain.merge()).toBeNull();

    const risky = await built(["메뉴"], 1, false);
    git(risky.pay.wt.path, "rm", "-q", "README.md"); git(risky.pay.wt.path, "commit", "-q", "-m", "안내 글 지움");
    await risky.orch.recordPost(risky.store.requireMember(risky.pay.member.id), { kind: "완료", title: "지웠습니다", body: "" });
    await Bun.sleep(3);
    await risky.answer("unmerged");
    expect(await risky.merge()).toBe("merge_needs_card");

    const no = await built(["메뉴"], 1, false);
    await no.answer("unmerged", undefined, "괜찮아");
    expect(await no.merge()).toBe("merge_needs_card");
  });
});
