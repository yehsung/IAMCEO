// 0.4.0: 대표가 붙인 그림이 비서를 지나 PM 과 물은 직원에게 닿는가, 결재보다 먼저 쓴 글로 그 결재가 닫히지 않는가.
// - 결재 답: 근거 글의 첨부와, 되물은 뒤의 답이면 앞 글의 첨부. 보통·목록·반영 카드, 다시 부름.
// - 요청·덧붙임: 글 없이 첨부만 보낸 글도 근거로 받는다. 취소·결재 답·예약은 말이 있어야 한다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { provisionalBook } from "../server/provisional-book.ts";
import { schedules } from "../server/schedules.ts";
import { serverCards } from "../server/server-cards.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { codeOf, reserve, setState, textsOf } from "./fixtures/schedule-rows.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
const YES = "네, 그렇게", NO = "아니요";
const OPTIONS = [{ k: "a", label: "밝은 느낌" }, { k: "b", label: "어두운 느낌" }, { k: "memo", label: "직접 적기", needsNote: true }];

async function world() {
  const t = await secretaryOn(), worker = await withWorker(t);
  let n = 0;
  const picture = (name = "느낌.png") => {
    const id = `a_pic${++n}`, path = join(t.work, `${id}.png`);
    writeFileSync(path, `그림 ${id}`);
    return t.store.createAttachment({ id, name, mime: "image/png", size: 10, path });
  };
  /** 대표가 비서에게 쓴다. 비서의 턴은 바로 끝낸다. */
  const say = async (text: string, files: { id: string }[] = []) => {
    await Bun.sleep(3);
    const message = await t.orch.sendUserMessage(t.project.id, { text, attachmentIds: files.map(f => f.id) });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(message.id)), "비서가 받음");
    await Bun.sleep(3);
    return message;
  };
  const ask = async (input: Record<string, unknown> = {}) => (await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "첫 화면 시안", options: OPTIONS, rec: "a", ...input } as never)).decision;
  /** 비서가 단추로 되묻고 턴을 끝낸다. */
  const askBack = async (args: Record<string, unknown> = {}) => {
    const r = await t.call(t.secretary, "post", { kind: "진행", title: "그렇게 답할까요?", choices: [YES, NO], ...args });
    if (r.isError) throw new Error(r.text);
    t.runner.end(t.secretary.id);
  };
  const answer = (decisionId: string, sourceMessageId: string, input: Record<string, unknown> = { choice: "a" }) => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId, sourceMessageId, ...input });
  const told = (memberId: string) => textsOf(t, memberId, "answer").at(-1)!;
  const files = (decisionId: string) => (t.store.requireDecision(decisionId).answerAttachments ?? []).map(f => f.id);
  return { ...t, worker, picture, say, ask, askBack, answer, told, files };
}

describe("결재 답에 대표의 첨부가 함께 간다", () => {
  test("보통 결재: 카드와 직원에게 가는 글에 첨부가 실린다. 다시 불러도 같은 답이다", async () => {
    const t = await world(), card = await t.ask(), pic = t.picture(), said = await t.say("이 느낌으로 해 줘", [pic]);
    await t.answer(card.id, said.id);
    expect(t.files(card.id)).toEqual([pic.id]);
    expect(t.told(t.worker.id)).toContain(`대표가 올린 첨부: ${pic.id}`);
    expect(t.told(t.worker.id)).toMatch(new RegExp(`첨부: \\S*/inbox/${t.worker.id}/${pic.id}-느낌\\.png`));
    expect((await t.answer(card.id, said.id)).id).toBe(card.id);
    expect(textsOf(t, t.worker.id, "answer")).toHaveLength(1);
    expect(await codeOf(() => t.answer(card.id, said.id, { choice: "b" }))).toBe("decision_closed");
  });

  test("되물은 뒤의 '네'로 답하면 앞 글의 첨부가 간다. 그 결재를 달아 물었든 그냥 물었든, 앞 글이 그림뿐이든 같다", async () => {
    for (const [text, linked] of [["이 느낌으로 해 줘", true], ["이 느낌으로 해 줘", false], ["", true]] as const) {
      const t = await world(), card = await t.ask(), pic = t.picture();
      await t.say(text, [pic]);
      await t.askBack(linked ? { decision_id: card.id } : {});
      await t.answer(card.id, (await t.say(YES)).id);
      expect([text, linked, t.files(card.id)]).toEqual([text, linked, [pic.id]]);
    }
  });

  test("목록 결재: 답 글에만 첨부가 붙고, 일부만 답한 뒤 남은 답에도 함께 간다", async () => {
    const options = OPTIONS.slice(0, 2), item = (id: string, title: string) => ({ id, title, options, rec: "a", recReason: "무난함" });
    const t = await world(), card = await t.ask({ title: "두 가지 고르기", options: [], items: [item("1", "표지"), item("2", "로고")] }), pic = t.picture();
    const first = await t.say("1번은 이 그림처럼 밝게", [pic]);
    await t.answer(card.id, first.id, { items: [{ id: "1", choice: "a", quote: "1번은 이 그림처럼 밝게" }] });
    expect(t.store.requireDecision(card.id).status).toBe("open");
    expect(t.told(t.worker.id)).toContain(`${pic.id}-느낌.png`);
    const rest = await t.say("2번은 어둡게");
    await t.answer(card.id, rest.id, { items: [{ id: "2", choice: "b", quote: "2번은 어둡게" }] });
    expect(t.told(t.worker.id)).toContain("앞서 보낸 답:");
    expect(t.told(t.worker.id)).toContain(`${pic.id}-느낌.png`);
    expect(t.files(card.id)).toEqual([]);
  });

  test("직접 띄운 직원이 받아 가는 답에도 첨부가 실린다. 보통 결재도 목록 결재도 같다", async () => {
    const options = OPTIONS.slice(0, 2);
    for (const items of [null, [{ id: "1", title: "표지", options, rec: "a", recReason: "무난함" }, { id: "2", title: "로고", options, rec: "a", recReason: "무난함" }]]) {
      const t = await world(), card = await t.ask(items ? { title: "두 가지 고르기", options: [], items } : {}), pic = t.picture();
      t.store.db.query("UPDATE members SET origin = 'manual' WHERE id = ?").run(t.worker.id);
      const said = await t.say("둘 다 이 그림처럼 밝게", [pic]);
      await t.answer(card.id, said.id, items ? { items: items.map(({ id }) => ({ id, choice: "a", quote: "둘 다 이 그림처럼 밝게" })) } : { choice: "a" });
      const got = await t.orch.askWait(t.store.requireMember(t.worker.id), card.id, 0);
      if (!got.done) throw new Error("답을 받지 못했습니다");
      expect([!!items, got.text.includes(`${pic.id}-느낌.png`)]).toEqual([!!items, true]);
    }
  });

  test("반영 카드: 첨부가 있어도 지금처럼 PM 에게 가고 서버가 실행하지 않는다", async () => {
    const t = await world(), cards = serverCards(t.store), ran: string[] = [];
    cards.register({ kind: "merge", run: async (card: { decisionId: string }) => { ran.push(card.decisionId); return { state: "done" }; }, recover: async () => ({ state: "done" }) } as never);
    const card = cards.ask({ kind: "merge", target: { worktreeId: "wt_1" }, decision: { projectId: t.project.id, memberId: t.pm.id, who: "총괄", title: "반영할까요?", detail: "내용", options: [{ k: "yes", label: "반영" }, { k: "no", label: "그대로" }] } } as never);
    const pic = t.picture(), said = await t.say("이 화면처럼 됐으면 반영해 줘", [pic]);
    await t.answer(card.id, said.id, { choice: "yes" });
    await cards.idle();
    expect(ran).toEqual([]);
    expect(cards.get(card.id)?.state).toBe("asked");
    expect(t.told(t.pm.id)).toContain(`${pic.id}-느낌.png`);
  });

  test("첨부가 있어도 메모가 필요한 선택지는 메모 없이 받지 않는다", async () => {
    const t = await world(), card = await t.ask(), said = await t.say("이대로 직접 적은 걸로", [t.picture()]);
    expect(await codeOf(() => t.answer(card.id, said.id, { choice: "memo" }))).toBe("decision_note_required");
    expect(await codeOf(() => t.answer(card.id, said.id, { choice: "memo", note: "그림의 색을 그대로" }))).toBeNull();
  });
});

describe("결재보다 먼저 쓴 글", () => {
  test("그 글로는 결재가 닫히지 않는다. 새 판으로 바뀐 카드도 같다. 그 결재를 달아 물은 뒤의 답이면 된다", async () => {
    const t = await world(), said = await t.say("응 그렇게 해"), card = await t.ask();
    expect(await codeOf(() => t.answer(card.id, said.id))).toBe("decision_answer_before_card");
    const again = await t.say("밝은 쪽으로 해"), next = await t.ask({ title: "첫 화면 시안 새 판", replaces: card.id });
    expect(await codeOf(() => t.answer(next.id, again.id))).toBe("decision_answer_before_card");
    expect(t.store.requireDecision(next.id).status).toBe("open");
    t.runner.end(t.secretary.id);
    await t.askBack({ decision_id: next.id });
    expect(await codeOf(async () => t.answer(next.id, (await t.say(YES)).id))).toBeNull();
  });

  test("추천안으로 곧 시작하는 결재면 거절하면서 먼저 세우라고 알리고, 그 글로 세울 수 있다. 아니면 그 말이 없다", async () => {
    const t = await world(), said = await t.say("첫 화면은 어두운 느낌으로 해 줘"), card = await t.ask(), HOLD = `되묻기 전에 source_message_id(${said.id})와 hold 만 주어 세워 두세요`;
    const refused = () => t.answer(card.id, said.id, { choice: "b" }).then(() => "", (e: Error) => e.message);
    expect(await refused()).toContain(`post 에 decision_id(${card.id})를 달아`);
    expect(await refused()).not.toContain("hold");
    provisionalBook(t.store).write(card.id, { state: "waiting", choice: "a", undo: "커밋을 되돌립니다", startsAt: new Date(Date.now() + 1_800_000).toISOString(), worktreeId: "wt_시험" });
    expect(await refused()).toContain(HOLD);
    await t.answer(card.id, said.id, { hold: true });
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", provisional: { state: "held" } });
    expect(await refused()).not.toContain("hold");
  });

  test("기다리라는 말은 먼저 쓴 글이어도 막지 않는다", async () => {
    const t = await world(), said = await t.say("아직 시작하지 말고 기다려"), card = await t.ask();
    expect(await codeOf(() => t.answer(card.id, said.id, { hold: true }))).not.toBe("decision_answer_before_card");
  });
});

describe("글 없이 첨부만 보낸 글", () => {
  test("요청: 뒤에 쓴 말과 함께, 또는 그 글만으로 넘긴다. 첨부가 PM 에게 가고 원문에는 빈 글이 섞이지 않는다", async () => {
    const t = await world(), pic = t.picture(), sent = await t.say("", [pic]), said = await t.say("이거 고쳐 줘");
    const { request, deliveryId } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [sent.id, said.id] });
    expect(request).toMatchObject({ summary: "이거 고쳐 줘", quote: "이거 고쳐 줘", sourceMessageIds: [sent.id, said.id] });
    const text = t.store.getDelivery(deliveryId!)!.text;
    expect(text).toContain(`: (글 없이 첨부만 보냄)\n#${sent.id}`);
    expect(text).toContain(`: "이거 고쳐 줘"\n#${said.id}`);
    expect(text).toContain(`${pic.id}-느낌.png`);
    const alone = await t.say("", [t.picture()]), only = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [alone.id] });
    expect(only.request).toMatchObject({ summary: "첨부로 보낸 내용", quote: "" });
  });

  test("덧붙임: 하던 일에 그림만 더 보내면 PM 에게 간다. 앞의 원문은 그대로다", async () => {
    const t = await world(), said = await t.say("첫 화면을 고쳐 줘"), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const pic = t.picture(), more = await t.say("", [pic]);
    const { created, deliveryId, request: now } = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id] });
    expect(created).toBe(true);
    expect(now).toMatchObject({ quote: "첫 화면을 고쳐 줘", sourceMessageIds: [said.id, more.id] });
    expect(t.store.getDelivery(deliveryId!)!.text).toContain(`${pic.id}-느낌.png`);
  });

  test("취소·결재 답·예약은 받지 않고, 대표가 쓴 글이 아니라고 하지 않는다", async () => {
    const t = await world(), card = await t.ask(), said = await t.say("첫 화면을 고쳐 줘"), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const only = await t.say("", [t.picture()]);
    const errors = [
      await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [only.id] }).then(() => null, e => e as Error),
      await t.answer(card.id, only.id).then(() => null, e => e as Error),
      new Error((await t.call(t.secretary, "schedule", { action: "create", title: "고치기", source_message_ids: [only.id], user_quote: "내일 해 줘", day: "tomorrow", time: "09:00" })).text),
    ];
    for (const error of errors) {
      expect(error!.message).toContain("글 없이 첨부만 보낸 글입니다");
      expect(error!.message).not.toContain("대표가 쓴");
    }
    expect(t.store.requireDecision(card.id).status).toBe("open");
    // 빈 글은 여전히 근거가 아니다.
    const blank = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "" });
    expect(await codeOf(() => t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [blank.id] }))).toBe("request_source_not_owner");
  });

  test("그림은 지금 하라는 말이 아니다: 오래된 말이나 거두거나 놓친 예약을 되살리지 않는다", async () => {
    ready.recall = true;
    const t = await world(), old = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "결제 화면을 배포해 줘", at: new Date(Date.now() - 20 * 3_600_000).toISOString() });
    const only = await t.say("", [t.picture()]);
    expect(await codeOf(() => t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [old.id, only.id] }))).toBe("owner_words_stale");
    const SALES = "내일 아침 9시에 매출 정리해 줘", mixed = await t.say(`로그인 화면을 고쳐 줘. ${SALES}`), schedule = reserve(t, [mixed], SALES);
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [mixed.id], summary: "로그인 화면 고치기" });
    schedules(t.store).record(schedules(t.store).get(schedule.id), Date.now() - 1_000, "missed");
    setState(t, schedule, "missed");
    const later = await t.say("", [t.picture()]);
    const { deliveryId } = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [mixed.id, later.id] });
    expect(schedules(t.store).get(schedule.id).state).toBe("missed");
    expect(t.store.getDelivery(deliveryId!)!.text).not.toContain(SALES);
  });
});
