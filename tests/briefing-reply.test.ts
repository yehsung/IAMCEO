// 0.4.0 아침 브리핑에 대꾸한 말('응', '고마워')이 결재 답이 되지 않는지(flows/secretary.ts refuseNod, flows/owner.ts openerContext). 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { BRIEFING_REPLY_LINE } from "../server/opener-text.ts";
import { turnOn, world } from "./fixtures/openers.ts";
import { codeOf } from "./fixtures/schedule-rows.ts";

setDefaultTimeout(30_000);
turnOn("briefing");

/** 결재 하나를 실은 브리핑을 전한 뒤. */
async function briefed(more: readonly string[] = []) {
  const t = await world(), decision = t.decision("첫 화면 문구");
  for (const title of more) t.decision(title);
  await t.brief();
  t.finish(t.secretary.id, "오늘 정해 주실 건 첫 화면 문구예요. 짧은 쪽을 추천해요.");
  await t.settled();
  const reply = async (text: string) => {
    const message = await t.orch.sendUserMessage(t.project.id, { text });
    const answer = await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, choice: "a", sourceMessageId: message.id }));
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
    for (const text of ["추천대로 해", "짧은 쪽으로", "그렇게 해 줘", "응 그렇게 해"]) expect((await (await briefed()).reply(text)).answer).toBeNull();
    const two = await briefed(["버튼 색"]);
    expect((await two.reply("그렇게 해 줘")).answer).toBe("opener_reply_not_decision");
    // 브리핑 뒤에 새 결재가 올라왔다.
    const later = await briefed();
    later.decision("새로 올라온 것");
    expect((await later.reply("그렇게 해 줘")).answer).toBe("opener_reply_not_decision");
  });

  test("브리핑이 아닌 비서 글 뒤의 '응'은 지금 그대로다", async () => {
    const t = await briefed();
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "답변", body: "첫 화면 문구를 짧은 쪽으로 할까요?" });
    await Bun.sleep(2);
    expect(await t.reply("응")).toMatchObject({ answer: null, line: false });
  });

  test("열린 결재가 없으면 붙는 줄도 없다", async () => {
    const t = await briefed();
    await t.orch.answerDecision(t.card.id, { choice: "a" });
    const message = await t.orch.sendUserMessage(t.project.id, { text: "고마워" });
    expect(t.store.listDeliveriesByRef("message", message.id).find(d => d.kind === "user_message")!.text).not.toContain("아침 브리핑이다");
  });
});
