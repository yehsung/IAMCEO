// 0.4.0: 결재에 걸린 자료를 보며 비서에게 쓴 글. 어느 결재가 걸렸는지는 비서에게 알리되, 그 글만으로는 결재가 닫히지 않는다.
// 비서가 그 결재를 달아 물었고 대표가 그렇다고 했을 때만 답이 된다. 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { saysYes } from "../server/owner-nods.ts";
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

  test("그렇다는 답만 고른다", () => {
    for (const said of [YES, "응", "네", "그렇게 해 줘"]) expect(saysYes(said, [YES, NO])).toBe(true);
    for (const said of [NO, "아니", "네 근데 색은 바꿔 줘", "파란 표지", "네모난 표지"]) expect(saysYes(said, [YES, NO, "네모난 표지"])).toBe(false);
  });
});
