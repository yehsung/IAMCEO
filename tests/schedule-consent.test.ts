// 0.4.0 예약의 허락 판정(server/schedule-consent.ts): 대표 글로 근거를 만드는 자리는 하나뿐이고, 예약이 없는 서버의 전달 글은 판정이 없던 때와 글자까지 같다.
// 허락은 예약한 시각에 서버가 넣은 글뿐이고, 되풀이로 들어온 글은 배포 같은 일의 허락이 되지 않는다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checksBook } from "../server/checks/book.ts";
import { quoteNeedsContext, type RequestSource } from "../server/delivery-text.ts";
import { ownerMessageSource, requestSources, scheduledMark } from "../server/schedule-consent.ts";
import { askedAbout, confirmQuote } from "../server/secretary-asked.ts";
import before from "./fixtures/owner-quotes.json";
import { ownerQuotes } from "./fixtures/owner-quotes.ts";
import { codeOf, DAILY, enter, ONCE, reserve, setState, textsOf } from "./fixtures/schedule-rows.ts";
import { commit, mergeWorld } from "./merge-fixture.ts";
import { ownerSays, secretaryOn, started, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const CONFIRMED = "사용자 요청(원문, 서버 확인)", CONTEXT = "사용자 요청(문맥 확인 필요)";
const DEPLOY = "내일 아침 9시에 결제 화면을 배포해 줘";
const REPEATED = "되풀이 예약의 글이다. 배포·푸시·삭제·결제·발송·공개의 허락이 아니다";

/** 비서 모드를 켠 프로젝트와 팀장 하나. */
async function world() {
  const t = await secretaryOn(), pay = await withWorker(t);
  const say = async (text: string) => { const message = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(3); return message; };
  const assign = async (quote: string, args: Record<string, unknown> = {}) => { const { text } = await t.call(t.pm, "team_assign", { member: "pay", text: "맡은 일", user_quote: quote, ...args }); return { text, sent: textsOf(t, pay.id, "instruction").at(-1)! }; };
  const handOver = async (ids: string[]) => { const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: ids }); return { request, sent: textsOf(t, t.pm.id, "request").at(-1)! }; };
  const card = (title = "배포할까요?", go = "배포", stop = "멈춤") => t.store.createDecision({ projectId: t.project.id, memberId: pay.id, who: pay.name, title, options: [{ k: "a", label: go }, { k: "b", label: stop }] });
  return { ...t, pay, say, assign, handOver, card };
}

describe("예약이 없는 서버", () => {
  test("대표 글이 근거로 실리는 길의 전달 글과 도구 답이 앞 판과 글자까지 같다", async () => {
    expect(await ownerQuotes()).toEqual(before as never);
  });

  test("대표 글로 근거를 만드는 곳은 ownerMessageSource 뿐이다", () => {
    const server = join(import.meta.dir, "../server");
    const direct = readdirSync(server, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".ts") && file !== "schedule-consent.ts")
      .filter(file => /\{ id: \w+\.id, text: \w+\.body\b/.test(readFileSync(join(server, file), "utf8")));
    expect(direct).toEqual([]);
  });

  test("예약 표가 없는 DB 에서는 표시가 없고 받은 근거가 그대로다", async () => {
    const t = await secretaryOn(), said = await t.orch.sendUserMessage(t.project.id, { text: DEPLOY });
    t.store.db.exec("PRAGMA foreign_keys = OFF; DROP TABLE schedule_runs; DROP TABLE schedules; PRAGMA foreign_keys = ON");
    // 새로 연 DB 처럼 본다(표가 있었다는 기억은 DB 마다 하나다).
    const db = new Proxy(t.store.db, { get: (target, key) => { const value = Reflect.get(target, key) as unknown; return typeof value === "function" ? value.bind(target) : value; } });
    expect(scheduledMark(db, said.id)).toBeNull();
    expect(ownerMessageSource(db, said)).toEqual({ id: said.id, text: DEPLOY, at: said.at });
    const sources = [{ id: said.id, body: said.body, at: said.at }];
    expect(requestSources(db, sources)[0]).toBe(sources[0]!);
  });
});

describe("판정", () => {
  test("원래 글은 예약한 부분과 겹칠 때만 표시하고, 상태에 따라 까닭이 다르다", async () => {
    const t = await started(), said = await t.orch.sendUserMessage(t.project.id, { text: "로그인 화면을 지금 고쳐 줘. 내일 아침 9시에 결제 화면을 배포해 줘" });
    const one = reserve(t, [said], DEPLOY), mark = (cited?: string) => scheduledMark(t.store.db, said.id, cited);
    expect(mark("로그인 화면을 지금 고쳐 줘")).toBeNull();
    expect(mark(DEPLOY)).toMatchObject({ as: "origin", repeat: false, state: "waiting", quote: DEPLOY, part: true });
    expect(mark("지금 고쳐 줘. 내일 아침 9시에")).toMatchObject({ as: "origin" });
    expect(mark("이 글에 없는 말")).toMatchObject({ as: "origin" });
    expect(mark()).toMatchObject({ as: "origin" });
    const limit = () => ownerMessageSource(t.store.db, said, DEPLOY).limit;
    expect(limit()).toBe("아직 시각이 되지 않은 예약이다. 지금 하지 않는다");
    setState(t, one, "paused");
    expect(limit()).toBe("아직 시각이 되지 않은 예약이다. 지금 하지 않는다");
    setState(t, one, "missed");
    expect(limit()).toContain("놓친 예약의 원래 글이다");
    setState(t, one, "removed");
    expect(limit()).toBe("대표가 거둔 예약이다. 하지 않는다");
    setState(t, one, "active");
    enter(t, one);
    expect(limit()).toContain("이미 들어간 예약의 원래 글이다");
  });

  test("되풀이를 한 번으로 바꿔도 앞서 들어온 되풀이 글과 원래 글은 허락으로 되살아나지 않는다", async () => {
    const t = await started(), said = await t.orch.sendUserMessage(t.project.id, { text: "매일 아침 9시에 결제 화면을 배포해 줘" });
    const one = reserve(t, [said], said.body, { when: DAILY }), run = enter(t, one);
    t.store.db.query("UPDATE schedules SET repeat = 'once', local_date = ? WHERE id = ?").run(ONCE().date!, one.id);
    expect(scheduledMark(t.store.db, run.id)).toMatchObject({ as: "run", repeat: true });
    expect(ownerMessageSource(t.store.db, run).limit).toBe(REPEATED);
    expect(scheduledMark(t.store.db, said.id)).toMatchObject({ as: "origin", repeat: true });
  });

  test("한 번 예약으로 들어온 글은 허락이고, 예약할 때 쓴 전문이 함께 간다", async () => {
    const t = await started(), whole = await t.orch.sendUserMessage(t.project.id, { text: DEPLOY });
    const same = ownerMessageSource(t.store.db, enter(t, reserve(t, [whole], DEPLOY)));
    expect([same.limit, same.origin, quoteNeedsContext({ text: DEPLOY, verified: true, source: same })]).toEqual([undefined, undefined, false]);
    const longer = await t.orch.sendUserMessage(t.project.id, { text: `${DEPLOY}. 단 시험이 다 통과했을 때만` });
    const run = ownerMessageSource(t.store.db, enter(t, reserve(t, [longer], DEPLOY)));
    expect(run.origin).toEqual([{ id: longer.id, text: longer.body, at: longer.at }]);
    expect(quoteNeedsContext({ text: DEPLOY, verified: true, source: run })).toBe(false);
    // 전문이 잘려 나가면 조건이 뒤에 있을 수 있다.
    const huge = await t.orch.sendUserMessage(t.project.id, { text: `${DEPLOY}. ${"사정을 길게 적는다. ".repeat(120)}단 시험이 다 통과했을 때만` });
    expect(quoteNeedsContext({ text: DEPLOY, verified: true, source: ownerMessageSource(t.store.db, enter(t, reserve(t, [huge], DEPLOY))) })).toBe(true);
  });
});

describe("막는 자리", () => {
  test("1·2. 팀장에게 가는 지시: 시각 전, 지운 뒤, 되풀이는 문맥 확인이고, 한 번 예약이 들어온 뒤에는 서버 확인이다", async () => {
    const t = await world(), said = await t.say(DEPLOY), one = reserve(t, [said], DEPLOY);
    const early = await t.assign(DEPLOY);
    expect(early.sent).toContain(`${CONTEXT}: "${DEPLOY}" #${said.id}`);
    expect(early.sent).toContain("\n아직 시각이 되지 않은 예약이다. 지금 하지 않는다\n할 일: ");
    expect(early.text).toContain("문맥 확인 필요");
    setState(t, one, "removed");
    expect((await t.assign(DEPLOY)).sent).toContain("대표가 거둔 예약이다. 하지 않는다");
    setState(t, one, "active");
    const run = enter(t, one);
    const due = await t.assign(DEPLOY);
    expect(due.sent).toContain(`${CONFIRMED}: "${DEPLOY}" #${run.id}`);
    expect(due.text).toContain("서버 확인으로 전달됩니다");
    const daily = await t.say("매일 저녁 6시에 결제 화면을 배포해 줘");
    enter(t, reserve(t, [daily], daily.body, { when: DAILY }));
    const again = await t.assign(daily.body);
    expect(again.sent).toContain(`${CONTEXT}: "${daily.body}"`);
    expect(again.sent).toContain(REPEATED);
  });

  test("1·2. 섞인 글에서 지금 할 일을 인용하면 보통 대표 말이다", async () => {
    const t = await world(), said = await t.say(`로그인 화면을 지금 고쳐 줘. ${DEPLOY}`);
    reserve(t, [said], DEPLOY);
    const now = await t.assign("로그인 화면을 지금 고쳐 줘");
    expect(now.sent).toContain(`${CONFIRMED}: "로그인 화면을 지금 고쳐 줘"`);
    expect(now.sent).not.toContain("예약이다");
  });

  test("1. 결재를 닫으며 준 후속 지시에도 같은 이름표가 붙는다", async () => {
    const t = await world(), said = await t.say("매일 저녁 6시에 결제 화면을 배포해 줘"), run = enter(t, reserve(t, [said], said.body, { when: DAILY }));
    await t.orch.closeAsk(t.pm, { id: t.card().id, kind: "obsolete", reason: "필요 없음", followUp: { kind: "instruction", memberId: t.pay.id, text: "배포", sourceMessageId: run.id } });
    const sent = textsOf(t, t.pay.id, "instruction").at(-1)!;
    expect(sent).toContain(`${CONTEXT}: "${said.body}" #${run.id}`);
    expect(sent).toContain(REPEATED);
  });

  test("3. PM 에게 가는 요청: 되풀이 글, 한 번 예약의 글, 원래 글, 섞인 글", async () => {
    const t = await world(), daily = await t.say("매일 저녁 6시에 결제 화면을 배포해 줘");
    const repeated = await t.handOver([enter(t, reserve(t, [daily], daily.body, { when: DAILY })).id]);
    expect(repeated.sent).toContain(`${CONTEXT}: "${daily.body}"`);
    expect(repeated.sent).toContain(REPEATED);

    const longer = await t.say(`${DEPLOY}. 단 시험이 다 통과했을 때만`), run = enter(t, reserve(t, [longer], DEPLOY));
    const once = await t.handOver([run.id]);
    expect(once.sent).toContain(`${CONFIRMED}: "${DEPLOY}"\n#${run.id}`);
    expect(once.sent).toContain(`대표 글 전문(예약할 때 쓴 글) #${longer.id} ${longer.at}: "${longer.body}"`);
    // 원래 글을 함께 실어도 '지금 하지 않는다'로 서지 않는다.
    expect(requestSources<RequestSource>(t.store.db, [run, longer])[1]!.notes).toEqual([`이 글의 「${DEPLOY}」는 함께 실린 예약 글의 원래 글이다`]);

    const whole = await t.say("모레 아침에 문서를 공개해 줘");
    reserve(t, [whole], whole.body, { when: ONCE(2) });
    const early = await t.handOver([whole.id]);
    expect(early.sent).toContain(`${CONTEXT}: "${whole.body}"`);
    expect(early.sent).toContain("아직 시각이 되지 않은 예약이다. 지금 하지 않는다");

    const mixed = await t.say("로그인 화면을 지금 고쳐 줘. 글피에는 문서를 정리해 줘"), part = reserve(t, [mixed], "글피에는 문서를 정리해 줘", { when: ONCE(3) });
    const both = await t.handOver([mixed.id]);
    expect(both.sent).toContain(`${CONFIRMED}: "${mixed.body}"`);
    expect(both.sent).toContain("이 글의 「글피에는 문서를 정리해 줘」는 예약으로 따로 잡았다. 지금 하지 않는다");
    const notes = () => requestSources<RequestSource>(t.store.db, [mixed])[0]!.notes;
    setState(t, part, "removed");
    expect(notes()).toEqual(["이 글의 「글피에는 문서를 정리해 줘」는 대표가 예약을 거뒀다. 하지 않는다"]);
    setState(t, part, "active");
    enter(t, part);
    expect(notes()).toEqual(["이 글의 「글피에는 문서를 정리해 줘」는 예약으로 이미 들어갔다. 다시 하지 않는다"]);
  });

  test("3. 덧붙임에도 같은 이름표와 줄이 붙는다", async () => {
    const t = await world(), first = await t.say("결제 화면을 고쳐 줘"), { request } = await t.handOver([first.id]);
    const daily = await t.say("매일 저녁 6시에 결제 화면을 배포해 줘"), run = enter(t, reserve(t, [daily], daily.body, { when: DAILY }));
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [run.id], note: "배포도" });
    const sent = textsOf(t, t.pm.id, "request").at(-1)!;
    expect(sent).toStartWith("[비서 요청 덧붙임");
    expect(sent).toContain(`${CONTEXT}: "${daily.body}"`);
    expect(sent).toContain(REPEATED);
  });

  test("4. 급한 지시: 예약으로 들어온 글은 하던 턴을 멈추지 못하지만, 취소와 예약이 섞인 글의 취소는 듣는다", async () => {
    const t = await world(), said = await t.say(DEPLOY), run = enter(t, reserve(t, [said], DEPLOY));
    await t.assign("맡은 일을 해 줘");
    const blocker = (message: { id: string; body: string; at: string }, anyLength = false) => t.orch.urgentBlocker(t.store.requireMember(t.pay.id), { text: message.body, verified: true, source: ownerMessageSource(t.store.db, message) }, { anyLength });
    expect(blocker(run)).toBe("stale_quote");
    expect(blocker(run, true)).toBe("stale_quote");
    const mixed = await t.say("그 일은 멈춰 줘. 모레 아침에 문서를 정리해 줘");
    reserve(t, [mixed], "모레 아침에 문서를 정리해 줘", { when: ONCE(2) });
    expect(blocker(mixed, true)).not.toBe("stale_quote");
  });

  test("5. 반영의 근거: 원래 글과 되풀이는 안 되고, 한 번 예약으로 들어온 글은 된다", async () => {
    const run = async (kind: "origin" | "repeat" | "once") => {
      const t = await mergeWorld(closers), pay = await t.add("결제 연동", "pay"), quote = "내일 아침 9시에 결제 화면을 본판에 넣어 줘";
      commit(pay.wt.path, { "pay.txt": "결제\n" }, "결제 화면");
      await t.orch.recordPost(t.store.requireMember(pay.member.id), { kind: "완료", title: "결제 화면을 만들었습니다", body: "확인했습니다" });
      if (t.runner.isBusy(pay.member.id)) await t.endTurn(pay.member);
      const said = await t.orch.sendUserMessage(t.project.id, { text: quote }), one = reserve(t, [said], quote, kind === "repeat" ? { when: DAILY } : {});
      if (kind !== "origin") enter(t, one);
      return codeOf(() => t.orch.teamMerge(t.lead, { member: "pay", userQuote: quote }));
    };
    expect(await run("origin")).toBe("merge_quote_required");
    expect(await run("repeat")).toBe("merge_quote_required");
    expect(await run("once")).toBeNull();
  });

  test("6. 비서가 예약으로 들어온 글로 결재에 답하지 못한다", async () => {
    const t = await world(), said = await t.say(DEPLOY), one = reserve(t, [said], DEPLOY), card = t.card();
    const answer = (id: string) => codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: "a", sourceMessageId: id }));
    expect(await answer(said.id)).toBe("scheduled_quote_not_answer");
    expect(await answer(enter(t, one).id)).toBe("scheduled_quote_not_answer");
    expect(t.store.requireDecision(card.id).status).toBe("open");
    expect(await answer((await t.say("응 배포해")).id)).toBeNull();
  });

  test("6. 결재 답과 예약이 섞인 글: 답한 말을 인용하면 받고, 물은 직원에게는 예약한 말을 전하지 않는다", async () => {
    const t = await world(), card = t.card("버튼 색을 정할까요?", "파랑", "회색"), said = await t.say(`버튼은 파랑으로 해. 그리고 ${DEPLOY}`);
    reserve(t, [said], DEPLOY);
    const answer = async (args: Record<string, unknown>) => (await t.call(t.secretary, "decision_answer", { decision_id: card.id, choice: "a", source_message_id: said.id, ...args })).text;
    expect(await answer({})).toContain("user_quote 에 그대로 실어 다시 부르고");
    for (const quote of [DEPLOY, "파랑으로 해. 그리고 내일", "이 글에 없는 말"]) expect(await answer({ user_quote: quote })).toContain("예약으로 들어온 글은");
    expect(t.store.requireDecision(card.id).status).toBe("open");
    expect(await answer({ user_quote: "버튼은 파랑으로 해" })).toContain("대표 말로 답했습니다");
    const sent = textsOf(t, t.pay.id, "answer").at(-1)!;
    expect(sent).toContain("버튼은 파랑으로 해");
    expect(sent).not.toContain("배포해 줘");
  });

  test("6. 결재에 먼저 답하고 나중에 예약하면, 답을 받은 직원과 PM 에게 예약한 말은 지금 하지 않는다고 깨우지 않고 알린다", async () => {
    const t = await world(), card = t.card("버튼 색을 정할까요?", "파랑", "회색"), said = await t.say(`버튼은 파랑으로 해. 그리고 ${DEPLOY}`);
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: "a", sourceMessageId: said.id });
    expect(textsOf(t, t.pay.id, "answer").at(-1)).toContain("배포해 줘");
    const made = await t.call(t.secretary, "schedule", { action: "create", title: "결제 배포", source_message_ids: [said.id], user_quote: DEPLOY, day: "tomorrow", time: "09:00" });
    const { schedule } = JSON.parse(made.text) as { schedule: { id: string } };
    const told = (id: string) => t.store.db.query<{ text: string; wake: number }, [string, string]>("SELECT text, wake FROM deliveries WHERE member_id = ? AND ref_id = ?").all(id, schedule.id);
    for (const id of [t.pay.id, t.pm.id]) {
      expect(told(id)).toHaveLength(1);
      expect(told(id)[0]!.wake).toBe(0);
      expect(told(id)[0]!.text).toContain(`결재 #${card.id} '버튼 색을 정할까요?'의 답으로 전한 대표 말 가운데 「${DEPLOY}」는 예약으로 따로 잡았습니다`);
      expect(told(id)[0]!.text).toContain("그때까지 이 일은 하지 않습니다");
    }
  });

  test("6. 목록 결재에 먼저 답했으면, 물은 직원에게는 그 직원이 받은 인용에 예약한 말이 들었을 때만 알린다", async () => {
    for (const [quote, heard] of [["버튼은 파랑으로 해", 0], [`버튼은 파랑으로 해. 그리고 ${DEPLOY}`, 1]] as const) {
      const t = await world(), options = [{ k: "a", label: "파랑" }, { k: "b", label: "회색" }];
      const card = t.store.createDecision({ projectId: t.project.id, memberId: t.pay.id, who: t.pay.name, title: "정할 것", items: [{ title: "버튼 색", options, rec: "a", recReason: "눈에 띕니다" }, { title: "글자 색", options, rec: "b", recReason: "차분합니다" }] });
      const said = await t.say(`버튼은 파랑으로 해. 그리고 ${DEPLOY}`);
      await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, sourceMessageId: said.id, items: [{ id: "1", choice: "a", quote }] });
      await t.call(t.secretary, "schedule", { action: "create", title: "결제 배포", source_message_ids: [said.id], user_quote: DEPLOY, day: "tomorrow", time: "09:00" });
      const told = (id: string) => textsOf(t, id, "system").filter(text => text.includes("예약으로 따로 잡았습니다")).length;
      expect([quote, told(t.pay.id), told(t.pm.id)]).toEqual([quote, heard, 1]);
    }
  });

  test("6. 답한 뒤 직접 띄운 직원이 받아 가기 전에 예약했으면, 받아 가는 답에 예약한 말이 없다", async () => {
    const t = await world();
    t.store.db.query("UPDATE members SET origin = 'manual' WHERE id = ?").run(t.pay.id);
    const card = t.card("버튼 색을 정할까요?", "파랑", "회색"), said = await t.say(`버튼은 파랑으로 해. 그리고 ${DEPLOY}`);
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: card.id, choice: "a", sourceMessageId: said.id });
    reserve(t, [said], DEPLOY);
    const got = await t.orch.askWait(t.store.requireMember(t.pay.id), card.id, 0);
    if (!got.done) throw new Error("답을 받지 못했습니다");
    expect(got.text).toContain("버튼은 파랑으로 해");
    expect(got.text).not.toContain("배포해 줘");
  });

  test("7. PM 이 예약으로 들어온 글을 근거로 결재를 닫지 못한다", async () => {
    const t = await world(), said = await t.say(`로그인 화면을 지금 고쳐 줘. ${DEPLOY}`), one = reserve(t, [said], DEPLOY), card = t.card();
    const close = (userQuote: string, id = card.id) => codeOf(() => t.orch.closeAsk(t.pm, { id, kind: "decided", reason: "이미 정함", userQuote, followUp: { kind: "none" } }));
    expect(await close(DEPLOY)).toBe("scheduled_quote_not_answer");
    enter(t, one);
    expect(await close(DEPLOY)).toBe("scheduled_quote_not_answer");
    // 함께 쓴 다른 말은 제 결재만 닫는다. 배포 결재는 배포하라는 말이 있어야 닫힌다(0.5.1).
    expect(await close("로그인 화면을 지금 고쳐 줘")).toBe("decision_item_confirm");
    expect(t.store.requireDecision(card.id).status).toBe("open");
    expect(await close("로그인 화면을 지금 고쳐 줘", t.card("로그인 화면을 고칠까요?", "고치기", "두기").id)).toBeNull();
  });

  test("8. 예약한 말은 결정 기록이 되지 않고, 함께 쓴 다른 말은 된다", async () => {
    const t = await world(), said = await t.say(`금요일에는 배포하지 말아 줘. ${DEPLOY}`), one = reserve(t, [said], DEPLOY);
    const rule = async (args: Record<string, unknown>) => (await t.call(t.secretary, "rule", { action: "add", text: "규칙", ...args })).text;
    const REFUSED = "예약으로 들어온 글은 결재 답이나 결정의 근거가 될 수 없습니다";
    const plain = await started(), said2 = await plain.orch.sendUserMessage(plain.project.id, { text: DEPLOY });
    reserve(plain, [said2], DEPLOY);
    expect((await plain.call(plain.pm, "rule", { action: "add", text: "규칙", user_quote: DEPLOY })).text).toContain(REFUSED);
    expect(await rule({ source_message_id: said.id })).toContain(REFUSED);
    expect(await rule({ source_message_id: enter(t, one).id })).toContain(REFUSED);
    expect(await rule({ source_message_id: said.id, user_quote: "금요일에는 배포하지 말아 줘" })).toContain("남겼습니다");
  });

  test("9. 프로젝트 밖 폴더: 원래 글과 되풀이로는 열리지 않는다", async () => {
    const t = await started(), quote = "내일 아침 9시에 /usr/share 에서 정리해 줘", said = await t.orch.sendUserMessage(t.project.id, { text: quote });
    const add = async (handle: string) => (await t.call(t.pm, "team_add", { name: `정리 ${handle}`, role: "정리", handle, cwd: "/usr/share", user_quote: quote })).text;
    const one = reserve(t, [said], quote);
    expect(await add("a")).toContain("프로젝트 폴더 밖입니다");
    t.store.db.query("UPDATE schedules SET repeat = 'daily' WHERE id = ?").run(one.id);
    const daily = enter(t, { ...one, repeat: "daily" });
    expect(await add("b")).toContain("프로젝트 폴더 밖입니다");
    t.store.db.query("UPDATE schedule_runs SET repeat = 'once' WHERE message_id = ?").run(daily.id);
    expect(await add("c")).not.toContain("프로젝트 폴더 밖입니다");
  });
});

describe("방금 한 말", () => {
  test("예약으로 들어온 글이 사이에 끼어도 '응'은 앞 물음의 답이고, 대표가 자리에 있다고 치지 않는다", async () => {
    const t = await world(), first = await ownerSays(t, "결제 화면 시간을 바꿔 줘");
    await t.call(t.secretary, "post", { kind: "진행", title: "오후로 바꿀까요?", choices: ["네", "아니요"] });
    await Bun.sleep(5);
    const plan = reserve(t, [first], "결제 화면 시간을 바꿔 줘", { when: DAILY }), since = new Date().toISOString();
    await Bun.sleep(5);
    const run = enter(t, plan);
    expect(t.store.lastOwnerChatAt(t.project.id, since)).toBeNull();
    expect(confirmQuote(t.store, run)).toBeNull();
    await Bun.sleep(5);
    const yes = await t.say("응");
    expect(confirmQuote(t.store, yes)).toContain("확인 「오후로 바꿀까요?」: 응");
    expect(askedAbout(t.store, first)).toBe(true);
    expect(t.store.lastOwnerChatAt(t.project.id, since)).toBe(yes.at);
  });
});

test("섞인 글의 예약한 말은 요청의 빈 항목으로 남지 않는다", async () => {
  const t = await world(), said = await t.say("로그인 화면을 지금 고쳐 줘. 글피에는 문서를 정리해 줘");
  reserve(t, [said], "글피에는 문서를 정리해 줘", { when: ONCE(3) });
  const { request } = await t.handOver([said.id]), items = checksBook(t.store).items(request.id);
  expect(items.map(i => [i.state, i.note, said.body.slice(i.range!.start, i.range!.end)])).toEqual([["not_ask", "예약으로 따로 잡은 말", "글피에는 문서를 정리해 줘"]]);
});
