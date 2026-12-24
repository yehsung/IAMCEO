// 0.4.0: 결재에 걸린 자료를 보며 비서에게 쓴 글. 어느 결재가 걸렸는지는 비서에게 알리되, 그 글만으로는 결재가 닫히지 않는다.
// 비서가 그 결재를 달아 물었고 대표가 그렇다고 했을 때만 답이 된다. 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { saysYes } from "../server/owner-nods.ts";
import { provisionalBook } from "../server/provisional-book.ts";
import { ApiError } from "../server/store.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

const YES = "네, 답으로 처리", NO = "아니요";
const codeOf = async (run: () => Promise<unknown> | unknown): Promise<string | null> => {
  try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); }
};

/** 팀장이 자료를 붙여 결재를 올렸고, 비서의 턴이 끝난 상태. */
async function asked() {
  const t = await secretaryOn();
  const worker = await withWorker(t);
  const file = t.store.createFile({ projectId: t.project.id, memberId: worker.id, title: "표지 시안", body: "시안 두 개" });
  const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "표지 고르기", options: [{ k: "a", label: "파란 표지" }, { k: "b", label: "하얀 표지" }], rec: "a", fileId: file.id });
  await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${decision.id}`)), "비서가 결재 소식을 받음");
  t.runner.end(t.secretary.id);
  /** 대표가 이 자료를 보며(또는 그냥) 쓴 글을 비서가 받는다. */
  const says = async (text: string, contextFileId?: string) => {
    const message = await t.orch.sendUserMessage(t.project.id, { text, ...(contextFileId ? { contextFileId } : {}) });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(`#${message.id}`)), "비서가 받음");
    return { ...message, received: t.runner.textsTo(t.secretary.id).find(x => x.includes(`#${message.id}`))! };
  };
  const answer = (sourceMessageId: string) => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, choice: "a", sourceMessageId });
  /** 비서가 이 결재(또는 다른 것)를 달아 묻고 턴을 끝낸다. */
  const asks = async (decisionId: string | undefined) => {
    await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "post", { kind: "진행", title: "파란 표지로 답할까요?", choices: [YES, NO], ...(decisionId ? { decision_id: decisionId } : {}) });
    t.runner.end(t.secretary.id);
  };
  return { ...t, worker, file, decision, says, answer, asks };
}

describe("자료를 보며 쓴 글과 결재", () => {
  test("비서는 어느 결재가 걸린 자료인지 받는다. 걸린 결재가 없는 자료면 그 줄이 없다", async () => {
    const t = await asked();
    const said = await t.says("파란 쪽이 차분하네", t.file.id);
    expect(said.received).toContain(`이 자료로 답을 기다리는 결재: 「표지 고르기」 #${t.decision.id}`);
    expect(said.received).toContain("이 글만으로 `decision_answer`를 부르지 않는다");
    expect(t.store.requireMessage(said.id).body).toBe("파란 쪽이 차분하네");
    t.runner.end(t.secretary.id);
    const other = t.store.createFile({ projectId: t.project.id, title: "다른 자료" });
    expect((await t.says("이건 뭐야", other.id)).received).not.toContain("답을 기다리는 결재");
  });

  test("추천안으로 곧 시작하는 결재면 되묻기 전에 세우라고 하고, 그 글로 세울 수 있다. 아니면 그 줄이 없다", async () => {
    const t = await asked(), HOLD = "되묻기 전에 `decision_answer`에 hold 만 주어 세워 둔다";
    expect((await t.says("이건 어떤 느낌이야", t.file.id)).received).not.toContain(HOLD);
    t.runner.end(t.secretary.id);
    provisionalBook(t.store).write(t.decision.id, { state: "waiting", choice: "a", undo: "커밋을 되돌립니다", startsAt: new Date(Date.now() + 1_800_000).toISOString(), worktreeId: "wt_시험" });
    const said = await t.says("표지는 아직 정하지 말고 기다려", t.file.id);
    expect(said.received).toContain(`답이 없으면 추천안으로 곧 시작하는 결재: 「표지 고르기」 #${t.decision.id}`);
    expect(said.received).toContain(HOLD);
    // 결재보다 먼저 쓴 글은 위 줄을 받지 못했을 수 있어, 거절하는 글에도 적는다.
    expect(await t.answer(said.id).then(() => "", (e: Error) => e.message)).toContain(`source_message_id(${said.id})와 hold 만 주어 세워 두세요`);
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, hold: true, sourceMessageId: said.id }))).toBeNull();
    expect(t.store.requireDecision(t.decision.id)).toMatchObject({ status: "open", provisional: { state: "held" } });
    t.runner.end(t.secretary.id);
    expect((await t.says("색이 차분하네", t.file.id)).received).not.toContain(HOLD);
  });

  test("답처럼 보여도 그 글만으로는 닫히지 않는다. 자료의 새 버전을 보며 쓴 글도 같다", async () => {
    const t = await asked();
    const said = await t.says("파란 표지로 하자", t.file.id);
    expect(await codeOf(() => t.answer(said.id))).toBe("viewed_file_not_answer");
    t.runner.end(t.secretary.id);
    const next = t.store.createFile({ projectId: t.project.id, memberId: t.worker.id, title: "표지 시안", body: "고친 시안", replaces: t.file.id });
    expect(await codeOf(async () => t.answer((await t.says("파란 표지로 해 줘", next.id)).id))).toBe("viewed_file_not_answer");
    expect(t.store.requireDecision(t.decision.id).status).toBe("open");
  });

  test("PM 이 그 글을 인용해 닫지도 못한다", async () => {
    const t = await asked();
    await t.says("표지는 파란 쪽으로 정하고 진행해 줘", t.file.id);
    expect(await codeOf(() => t.orch.closeDecision(t.store.requireMember(t.pm.id), { id: t.decision.id, kind: "decided", reason: "대표가 정함", userQuote: "표지는 파란 쪽으로 정하고 진행해 줘", followUp: { kind: "none" } }))).toBe("viewed_file_not_answer");
    expect(t.store.requireDecision(t.decision.id).status).toBe("open");
  });

  test("비서가 그 결재를 달아 묻고 대표가 '네'라고 하면 닫힌다. 근거에는 앞 글이 함께 실린다", async () => {
    const t = await asked();
    await t.says("파란 표지로 하자", t.file.id);
    await t.asks(t.decision.id);
    const yes = await t.says(YES, t.file.id);
    const answered = await t.answer(yes.id);
    expect(answered).toMatchObject({ choice: "a", answeredBy: "secretary", answerSourceMessageId: yes.id });
    expect(answered.answerQuote).toContain("파란 표지로 하자");
  });

  test("'아니요'나 다른 것을 물은 말에 한 '네'로는 닫히지 않는다", async () => {
    const t = await asked();
    await t.says("파란 표지로 하자", t.file.id);
    await t.asks(t.decision.id);
    expect(await codeOf(async () => t.answer((await t.says(NO, t.file.id)).id))).toBe("viewed_file_not_answer");
    await t.asks(undefined);
    expect(await codeOf(async () => t.answer((await t.says(YES, t.file.id)).id))).toBe("viewed_file_not_answer");
    expect(t.store.requireDecision(t.decision.id).status).toBe("open");
  });

  test("자료를 보지 않고 쓴 글은 전처럼 바로 답이 된다", async () => {
    const t = await asked();
    expect((await t.answer((await t.says("표지는 파란색으로 해 줘")).id)).status).not.toBe("open");
  });

  test("팀장에게 직접 쓴 글에는 붙지 않는다", async () => {
    const t = await asked();
    await t.says("이건 어때", t.file.id);
    const target = await t.orch.sendUserMessage(t.project.id, { text: "이 부분만 고쳐 줘", contextFileId: t.file.id, targetMemberId: t.worker.id });
    const texts = [...t.store.listPending(t.worker.id).map(d => d.text), ...t.runner.textsTo(t.worker.id)].filter(x => x.includes(target.id));
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.some(x => x.includes("답을 기다리는 결재"))).toBe(false);
  });

  test("제 말로 한 답과 늦은 답도 받는다. 비서에게는 확인된 답이라고 알린다", async () => {
    for (const said of ["응 파란 걸로 해 줘", "네 답으로 처리해 줘", "파란 표지로 진행해 줘"]) {
      const t = await asked();
      await t.says("파란 표지로 하자", t.file.id);
      await t.asks(t.decision.id);
// 물은 지 40분이 지났다.
      for (const row of t.store.db.query<{ id: string; at: string }, []>("SELECT id, at FROM messages").all()) t.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(new Date(Date.parse(row.at) - 40 * 60_000).toISOString(), row.id);
      const yes = await t.says(said, t.file.id);
      expect(yes.received).toContain("답하겠다고 확인했다");
      expect(yes.received).not.toContain("이 글만으로");
      const answered = await t.answer(yes.id);
      expect(answered.status).not.toBe("open");
      expect(answered.answerQuote).toContain("파란 표지로 하자 → 확인");
    }
  }, 60_000);

  test("자료를 보며 쓴 글에 이어 보낸 짧은 글로도 닫히지 않는다. 결재를 짚은 말이면 된다", async () => {
    const t = await asked();
    await t.says("파란 쪽이 낫네", t.file.id);
    const next = await t.orch.sendUserMessage(t.project.id, { text: "그렇게 해 줘" });
    expect(await codeOf(() => t.answer(next.id))).toBe("viewed_file_not_answer");
    const named = await t.orch.sendUserMessage(t.project.id, { text: "표지는 파란 걸로 해" });
    expect((await t.answer(named.id)).status).not.toBe("open");
  });

  test("PM 이 '필요 없어짐'으로 닫으며 그 글로 지시하지도 못한다", async () => {
    const t = await asked();
    const said = await t.says("표지는 파란 쪽으로 하고 로고도 키워 줘", t.file.id);
    expect(await codeOf(() => t.orch.closeDecision(t.store.requireMember(t.pm.id), { id: t.decision.id, kind: "obsolete", reason: "대표가 정함", followUp: { kind: "instruction", memberId: t.worker.id, text: "파란 표지로 진행", sourceMessageId: said.id } }))).toBe("viewed_file_not_answer");
    expect(t.store.requireDecision(t.decision.id).status).toBe("open");
  });

  test("항목이 여럿인 결재는 앞 글에서 한 말을 인용해 답한다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const file = t.store.createFile({ projectId: t.project.id, memberId: worker.id, title: "표지와 로고", body: "시안" });
    const options = [{ k: "a", label: "파랑" }, { k: "b", label: "하양" }];
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "두 가지 고르기", options: [], fileId: file.id, items: [{ id: "1", title: "표지", options, rec: "a", recReason: "무난함" }, { id: "2", title: "로고", options, rec: "b", recReason: "무난함" }] } as never);
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(decision.id)), "비서가 결재 소식을 받음");
    t.runner.end(t.secretary.id);
    const ids = decision.items!.map(i => i.id);
    await t.orch.sendUserMessage(t.project.id, { text: "1번은 파랑, 2번은 하양으로 해 줘", contextFileId: file.id });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("1번은 파랑")), "비서가 받음");
    await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "post", { kind: "진행", title: "1번 파랑, 2번 하양으로 답할까요?", choices: [YES, NO], decision_id: decision.id });
    t.runner.end(t.secretary.id);
    const yes = await t.orch.sendUserMessage(t.project.id, { text: YES, contextFileId: file.id });
    const answered = await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, sourceMessageId: yes.id, items: [{ id: ids[0]!, choice: "a", quote: "1번은 파랑" }, { id: ids[1]!, choice: "b", quote: "2번은 하양으로" }] });
    expect(answered.items!.map(i => i.answer?.choice)).toEqual(["a", "b"]);
  });

  test("그렇다는 답만 고른다", () => {
    const options = ["파란 표지", "하얀 표지"];
    for (const said of [YES, "응", "네", "그렇게 해 줘", "응 그걸로", "네 그걸로 진행해 줘", "파란 표지로 해 줘", "ok go with blue"]) expect([said, saysYes(said, [YES, NO], options)]).toEqual([said, true]);
    for (const said of [NO, "아니", "아니 하얀 걸로 해 줘", "네 근데 색은 바꿔 줘", "파란 표지", "파란 표지가 왜 좋아?", "네모난 표지", "어디가 다른 거야", "로고 키워 줘", "응 잠깐 기다려", "네 하얀 거 말고", "파란 표지 하나 더 만들어 줘?"])
      expect([said, saysYes(said, [YES, NO, "네모난 표지"], options)]).toEqual([said, false]);
  });
});
