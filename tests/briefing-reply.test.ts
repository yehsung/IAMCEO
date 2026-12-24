// 0.4.0 아침 브리핑에 대꾸한 말('응', '고마워')이 결재 답이 되지 않는지(flows/secretary.ts refuseNod, flows/owner.ts openerContext). 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { BRIEFING_REPLY_LINE } from "../server/opener-text.ts";
import { BRIEFING_NOD_LIMIT } from "../server/opener-consent.ts";
import { formatInstruction, type RequestSource } from "../server/delivery-text.ts";
import { ownerMessageSource, requestSources } from "../server/schedule-consent.ts";
import { HOUR, turnOn, world } from "./fixtures/openers.ts";
import { codeOf } from "./fixtures/schedule-rows.ts";
import { until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
turnOn("briefing");

/** 결재 하나를 실은 브리핑을 전한 뒤. */
async function briefed(more: readonly string[] = [], extra: Record<string, unknown> = {}) {
  const t = await world(), decision = t.decision("첫 화면 문구", extra);
  for (const title of more) t.decision(title);
  await t.brief();
  t.finish(t.secretary.id, "오늘 정해 주실 건 첫 화면 문구예요. 짧은 쪽을 추천해요.");
  await t.settled();
  const reply = async (text: string, choice = "a") => {
    const message = await t.orch.sendUserMessage(t.project.id, { text });
    const answer = await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, choice, sourceMessageId: message.id }));
    const line = t.store.listDeliveriesByRef("message", message.id).find(d => d.kind === "user_message")!.text.includes(BRIEFING_REPLY_LINE.trim());
    return { answer, line, status: t.store.requireDecision(decision.id).status };
  };
  return { ...t, card: decision, reply };
}

describe("브리핑에 대꾸한 말", () => {
  test("맞장구로는 결재에 답하지 못하고 카드는 열려 있다", async () => {
    for (const text of ["응", "고마워", "좋아", "알겠어"]) {
      const t = await briefed();
      expect(await t.reply(text)).toEqual({ answer: "opener_reply_not_decision", line: true, status: "open" });
    }
  });

  test("고를 것을 말했으면 된다. '그렇게 해 줘'는 정할 것이 그 하나일 때만 된다", async () => {
    for (const text of ["추천대로 해", "짧은 쪽으로", "그렇게 해 줘", "응 그렇게 해", "진행해 줘", "그대로 해", "승인"]) expect((await (await briefed()).reply(text)).answer).toBeNull();
    const two = await briefed(["버튼 색"]);
    expect((await two.reply("그렇게 해 줘")).answer).toBe("opener_reply_not_decision");
    // 브리핑 뒤에 새 결재가 올라왔다.
    const later = await briefed();
    later.decision("새로 올라온 것");
    expect((await later.reply("그렇게 해 줘")).answer).toBe("opener_reply_not_decision");
  });

  test("정할 것이 여럿이면 어느 결재인지 드러나는 말이어야 한다", async () => {
    for (const text of ["진행해 줘", "그대로 해", "하자", "승인", "빨리 해 줘"]) expect((await (await briefed(["운영에 배포할까요"])).reply(text)).answer).toBe("opener_reply_not_decision");
    for (const text of ["추천대로 해", "짧은 쪽으로", "첫 화면은 진행", "첫 번째는 그렇게 해", "문구는 a로", "앞에서 말한 화면 글은 짧은 것이 좋겠어"]) expect({ text, answer: (await (await briefed(["운영에 배포할까요"])).reply(text)).answer }).toEqual({ text, answer: null });
  });

  test("추천이 없는 결재이거나 추천이 아닌 답이면 '그렇게 해 줘'로 답하지 못한다", async () => {
    expect((await (await briefed([], { rec: null })).reply("그렇게 해 줘", "b")).answer).toBe("opener_reply_not_decision");
    expect((await (await briefed()).reply("그렇게 해 줘", "b")).answer).toBe("opener_reply_not_decision");
  });

  test("맞장구는 결재 닫기, 결정 기록, 급한 지시의 근거도 아니고, 팀장과 PM 에게 그 까닭이 간다", async () => {
    const t = await briefed(["운영에 배포할까요"]), said = await t.orch.sendUserMessage(t.project.id, { text: "그렇게 해 줘" });
    expect(await codeOf(() => t.orch.closeAsk(t.pm, { id: t.card.id, kind: "decided", reason: "정함", userQuote: said.body, followUp: { kind: "none" } }))).toBe("opener_reply_not_decision");
    expect(t.store.requireDecision(t.card.id).status).toBe("open");
    expect((await t.call(t.secretary, "rule", { action: "add", text: "규칙", source_message_id: said.id })).isError).toBe(true);
    const source = t.orch.findQuoteSource(t.project.id, said.body)!;
    expect(source).toMatchObject({ id: said.id, briefingNod: "yes", limit: BRIEFING_NOD_LIMIT });
    expect(t.orch.urgentBlocker(t.store.requireMember(t.pm.id), { text: said.body, verified: true, source })).toBe("stale_quote");
    expect(formatInstruction("결제", "배포", { text: said.body, verified: true, source })).toContain(`사용자 요청(문맥 확인 필요): "그렇게 해 줘"`);
    expect(requestSources<RequestSource>(t.store.db, [said])[0]).toMatchObject({ limit: BRIEFING_NOD_LIMIT });
    // 제 말로 쓴 글과 팀원에게 바로 쓴 글은 보통 대표 글이다.
    const own = await t.orch.sendUserMessage(t.project.id, { text: "배너 색을 파랑으로 바꿔 줘" }), direct = await t.orch.sendUserMessage(t.project.id, { text: "그렇게 해 줘", targetMemberId: t.pm.id });
    for (const m of [own, direct]) expect(ownerMessageSource(t.store.db, m)).toEqual({ id: m.id, text: m.body, at: m.at });
  });

  test("반영 안 한 일만 있는 브리핑이어도 줄이 붙고, 맞장구는 반영의 근거가 아니다", async () => {
    const t = await world(), pay = await withWorker(t);
    await until(() => t.store.requireMember(pay.id).status === "idle" && !t.runner.isBusy(pay.id), "팀장이 쉼");
    const id = t.built("메뉴 화면", pay, Date.now() - 3 * HOUR);
    await t.brief();
    t.finish(t.secretary.id, "메뉴 화면은 다 만들었고 아직 반영하지 않았어요.");
    await t.settled();
    expect(t.rows()[0]!.facts.decide).toEqual([`${id}:unmerged`]);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "그렇게 해 줘" });
    expect(t.store.listDeliveriesByRef("message", said.id).find(d => d.kind === "user_message")!.text).toContain(BRIEFING_REPLY_LINE.trim());
    expect(ownerMessageSource(t.store.db, said).limit).toBe(BRIEFING_NOD_LIMIT);
  });

  test("브리핑이 아닌 비서 글 뒤의 '응'은 지금 그대로다", async () => {
    const t = await briefed();
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "답변", body: "첫 화면 문구를 짧은 쪽으로 할까요?" });
    await Bun.sleep(2);
    expect(await t.reply("응")).toMatchObject({ answer: null, line: false });
  });

  test("정할 것이 없던 브리핑이고 열린 결재도 없으면 붙는 줄이 없다", async () => {
    const t = await briefed();
    await t.orch.answerDecision(t.card.id, { choice: "a" });
    t.store.db.query("UPDATE secretary_openers SET facts_json = json_set(facts_json, '$.decide', json('[]'))").run();
    const message = await t.orch.sendUserMessage(t.project.id, { text: "고마워" });
    expect(t.store.listDeliveriesByRef("message", message.id).find(d => d.kind === "user_message")!.text).not.toContain("아침 브리핑이다");
  });
});
