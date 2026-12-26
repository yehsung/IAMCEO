// 0.5.0: 비서가 새 요청을 넘기기 전에 서버가 아는 사실과 견준다(server/request-guard.ts). 시험 글은 지어낸 것이다.
// - 결재에 답한 말을 새 요청으로도 넘기면 되돌려 준다. 함께 시킨 다른 일은 그대로 넘어가고, 헷갈려 되돌려 준 것도 그 말을 실으면 넘어간다.
// - 끝난 일을 취소하라고만 했으면 되돌릴지 묻게 한다. 되돌리라고 했거나 물은 뒤의 답이면 바로 넘어간다.
import { describe, expect, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { ownerSays, secretaryOn, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
type T = Awaited<ReturnType<typeof secretaryOn>>;
const tool = (t: T, member: { id: string }, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
const create = (t: T, ids: string[], note: string, more: Record<string, unknown> = {}) => tool(t, t.secretary, "request", { action: "create", source_message_ids: ids, note, reply: "네, 맡겼어요.", ...more });
const requests = (t: T) => t.orch.ownerRequests(t.project.id).open.length;
const spoken = (t: T) => t.store.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM messages WHERE member_id = ? AND channel IS NULL").get(t.secretary.id)!.n;
async function say(t: T, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}

async function withCard(title = "당일 배송 마감 시각", labels = ["오후 2시", "오후 4시"]) {
  const t = await secretaryOn(), worker = await withWorker(t, "배송", "ship");
  const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title, options: labels.map((label, i) => ({ k: "ab"[i]!, label })), rec: "b" });
  await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${decision.id}`)), "비서가 결재 소식을 받음");
  return { ...t, worker, decision };
}

describe("결재에 답한 말", () => {
  const SAID = "마감은 4시로 하는데 토요일은 2시까지만 받자", NOTE = "당일 배송 주문 마감: 평일 오후 4시, 토요일 오후 2시";

  test("요청을 먼저 넘기려 하면 넘기지 않고 결재로 답하게 한다. 결재는 그대로 답할 수 있다", async () => {
    const t = await withCard(), said = await say(t, SAID), before = spoken(t);
    const refused = await create(t, [said.id], NOTE);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(t.decision.id);
    expect(refused.text).toContain("decision_answer");
    expect([requests(t), spoken(t)]).toEqual([0, before]);
    expect((await tool(t, t.secretary, "decision_answer", { decision_id: t.decision.id, choice: "b", note: "토요일은 2시까지", source_message_id: said.id })).isError).toBeUndefined();
  }, SLOW);

  test("결재에 먼저 답했으면 같은 내용의 요청은 이미 답했다고 돌려준다", async () => {
    const t = await withCard(), said = await say(t, SAID);
    await tool(t, t.secretary, "decision_answer", { decision_id: t.decision.id, choice: "b", note: "토요일은 2시까지", source_message_id: said.id });
    const refused = await create(t, [said.id], NOTE);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("이미");
    expect(requests(t)).toBe(0);
  }, SLOW);

  test("함께 시킨 다른 일은 앞뒤 어느 차례로 불러도 막지 않는다", async () => {
    for (const first of [true, false]) {
      const t = await withCard(), said = await say(t, "마감은 4시로 하고, 회원가입 화면에 생일 칸도 넣어 줘");
      const answer = () => tool(t, t.secretary, "decision_answer", { decision_id: t.decision.id, choice: "b", source_message_id: said.id });
      if (first) await answer();
      expect((await create(t, [said.id], "회원가입 화면에 생일 칸 넣기")).isError).toBeUndefined();
      if (!first) expect((await answer()).isError).toBeUndefined();
      expect(requests(t)).toBe(1);
    }
  }, SLOW);

  test("결재와 낱말이 겹치는 다른 일은 그 말을 실으면 넘어간다. 대표가 하지 않은 말로는 넘어가지 않는다", async () => {
    const t = await withCard(), said = await say(t, "마감은 4시로 해. 그리고 배송 마감 안내 글씨도 키워 줘"), note = "배송 마감 안내 글씨 키우기(4시)";
    expect((await create(t, [said.id], note)).isError).toBe(true);
    expect((await create(t, [said.id], note, { user_quote: "배송 안내를 새로 써 줘" })).isError).toBe(true);
    expect((await create(t, [said.id], note, { user_quote: "배송 마감 안내 글씨도 키워 줘" })).isError).toBeUndefined();
    expect(requests(t)).toBe(1);
  }, SLOW);

  test("결재의 낱말이 있어도 무엇을 정했는지 말하지 않은 일은 막지 않는다", async () => {
    const t = await withCard(), said = await say(t, "다른 가게들은 당일 배송 마감을 언제로 하는지 조사해 줘");
    expect((await create(t, [said.id], "당일 배송 마감 시각 조사")).isError).toBeUndefined();
  }, SLOW);

  test("선택지와 같은 낱말만 있는 다른 일은 막지 않는다. 고를 것 없이 값을 정한 말은 막는다", async () => {
    const t = await withCard("주문 버튼 색", ["갈색", "초록"]), logo = await say(t, "로고는 초록으로 바꿔 줘");
    expect((await create(t, [logo.id], "로고 색을 초록으로 바꾸기")).isError).toBeUndefined();
    const p = await withCard("적립금 비율", ["1%", "3%"]), own = await say(p, "적립은 2%로 하자");
    expect((await create(p, [own.id], "적립을 2%로 하기")).isError).toBe(true);
    const e = await withCard("Order cutoff time", ["2 pm", "4 pm"]), cutoff = await say(e, "Make it 4 pm, but 2 pm on Saturdays");
    expect((await create(e, [cutoff.id], "Order cutoff: 4 pm, Saturdays 2 pm")).isError).toBe(true);
    const page = await say(e, "Also add an order history page");
    expect((await create(e, [page.id], "Add an order history page")).isError).toBeUndefined();
  }, SLOW);
});

describe("끝난 일을 취소하라는 말", () => {
  const NOTE = "「메뉴 페이지 만들기」 되돌리기";
  async function made(stage: "reported" | "done" = "done") {
    const t = await secretaryOn(), worker: Member = await withWorker(t, "화면", "ui"), said = await say(t, "메뉴 페이지를 새로 만들어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], summary: "메뉴 페이지 만들기" });
    t.runner.end(t.secretary.id);
    await until(() => { if (t.runner.textsTo(t.pm.id).some(x => x.includes(request.id))) return true; if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id); return false; }, "PM 이 요청을 받음");
    await tool(t, t.pm, "team_assign", { member: worker.handle, text: "메뉴 페이지 만들기", request_id: request.id });
    await until(() => t.runner.isBusy(worker.id), "팀장이 지시를 받음");
    await tool(t, worker, "post", { kind: "완료", title: "메뉴 페이지를 만들었습니다" });
    if (stage === "done") await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "메뉴 페이지를 만들었어요", requestId: request.id });
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe(stage);
    return { t, id: request.id };
  }
  const undoes = (t: T) => t.runner.textsTo(t.pm.id).concat(t.store.listPending(t.pm.id).map(d => d.text)).filter(x => x.includes("되돌리기")).length;

  for (const stage of ["reported", "done"] as const) test(`취소하라고만 했으면 되돌리기를 넘기지 않고 묻게 한다(${stage}). 물은 뒤의 답이면 넘어간다`, async () => {
    const { t, id } = await made(stage), said = await say(t, "메뉴 페이지 만든 거 취소해 줘"), before = spoken(t);
    const refused = await create(t, [said.id], NOTE, { request_id: id });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("물으세요");
    // 번호를 빼고 불러도 같다.
    expect((await create(t, [said.id], NOTE)).isError).toBe(true);
    expect([undoes(t), spoken(t)]).toEqual([0, before]);
    await tool(t, t.secretary, "post", { kind: "진행", title: "메뉴 페이지는 이미 만들었어요. 다시 걷을까요?", choices: ["되돌리기", "그대로 두기"] });
    // 묻기만 하고 답을 듣기 전에는 넘기지 않는다.
    expect((await create(t, [said.id], NOTE, { request_id: id })).isError).toBe(true);
    const yes = await say(t, "응 취소해 줘");
    expect((await create(t, [said.id, yes.id], NOTE, { request_id: id })).isError).toBeUndefined();
  }, SLOW);

  test("되돌리라고 했거나 끝난 것을 알고 한 말이면 묻지 않는다. 취소 도구로 불러도 다시 묻게 하지 않는다", async () => {
    for (const text of ["메뉴 페이지 만든 거 되돌려 줘", "메뉴 페이지 취소하고 원래대로 해 줘", "이미 다 만든 거 아는데 취소해 줘", "메뉴 페이지는 빼 줘", "Undo the menu page"]) {
      const { t, id } = await made(), said = await say(t, text);
      const cancel = await tool(t, t.secretary, "request", { action: "cancel", source_message_ids: [said.id], request_id: id });
      expect({ text, again: cancel.text.includes("다시 묻지 말고") }).toEqual({ text, again: true });
      expect({ text, error: (await create(t, [said.id], NOTE, { request_id: id })).isError }).toEqual({ text, error: undefined });
    }
    const { t, id } = await made(), said = await say(t, "메뉴 페이지는 취소해 줘");
    expect((await tool(t, t.secretary, "request", { action: "cancel", source_message_ids: [said.id], request_id: id })).text).toContain("되돌릴지 먼저 물으세요");
  }, SLOW);
});
