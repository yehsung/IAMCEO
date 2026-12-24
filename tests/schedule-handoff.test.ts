// 0.4.0 예약한 말이 비서를 지나 PM 과 팀장에게 닿을 때의 글: 예약한 시각에 들어온 글, 놓치거나 지운 뒤 대표가 지금 하라고 한 글, 항목만으로 맡긴 글. 시험 글은 지어낸 것이다.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { checksBook } from "../server/checks/book.ts";
import { V040_READY } from "../server/project-flow.ts";
import type { ScheduleRunner } from "../server/schedule-runs.ts";
import { schedules } from "../server/schedules.ts";
import type { Message, Schedule } from "../shared/types.ts";
import { codeOf, DAILY, reserve, textsOf } from "./fixtures/schedule-rows.ts";
import { secretaryOn, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = V040_READY as Record<string, boolean>;
beforeEach(() => { ready.schedules = true; });
afterEach(() => { ready.schedules = false; });

const HOUR = 3_600_000, DEPLOY = "내일 아침 9시에 결제 화면을 배포해 줘", SALES = "내일 아침 9시에 매출 정리해 줘", LOGIN = "로그인 화면을 지금 고쳐 줘";
const CONFIRMED = "사용자 요청(원문, 서버 확인)", CONTEXT = "사용자 요청(문맥 확인 필요)", SKIPPED = "예약으로 따로 잡은 말";

/** 여섯 시간 뒤가 차례인 매일 예약. 정해진 시각이면 하루 가운데 두세 시간은 "세 시간 전에 놓쳤다"와 지금 사이에 다음 차례가 끼어 시험이 떨어진다. */
const dailyLater = () => ({ ...DAILY, time: new Date(Date.now() + 6 * HOUR).toISOString().slice(11, 16) });

async function world() {
  const t = await secretaryOn(), pay = await withWorker(t), book = schedules(t.store);
  const say = async (text: string) => { await Bun.sleep(3); const m = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(3); return m; };
  /** 그 예약의 때를 ago 전으로 옮기고 틱을 돌린다. 들어간 글이 있으면 그 글이다. */
  const due = async (s: Schedule, ago: number): Promise<Message | undefined> => {
    t.store.db.query("UPDATE schedules SET next_at = ? WHERE id = ?").run(Date.now() - ago, s.id);
    await (Reflect.get(t.orch, "scheduleRunner") as ScheduleRunner).tick();
    await Bun.sleep(3);
    const id = book.get(s.id).lastRun?.messageId;
    return id ? t.store.requireMessage(id) : undefined;
  };
  const pmGot = () => textsOf(t, t.pm.id, "request").at(-1)!;
  const create = async (ids: string[], extra = {}) => ({ ...await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: ids, ...extra }), sent: pmGot() });
  const amend = async (requestId: string, ids: string[]) => ({ ...await t.orch.amendOwnerRequest(t.secretary, { requestId, sourceMessageIds: ids }), sent: pmGot() });
  const assign = async (args: Record<string, unknown>) => { const { text, isError } = await t.call(t.pm, "team_assign", { member: "pay", text: "맡은 일", ...args }); if (isError) throw new Error(text); return textsOf(t, pay.id, "instruction").at(-1)!; };
  const items = (requestId: string) => checksBook(t.store).items(requestId).map(i => [i.state, i.note, i.range && t.store.requireMessage(i.sourceId).body.slice(i.range.start, i.range.end)]);
  return { ...t, pay, book, say, due, create, amend, assign, items };
}

test("글 전체를 한 번 예약하면 PM 과 팀장에게 예약한 시각과 지금 할 일이라는 줄이 함께 간다", async () => {
  const t = await world(), said = await t.say(DEPLOY), run = (await t.due(reserve(t, [said], DEPLOY), 1_000))!;
  const line = /\n예약한 시각 \d\d-\d\d\(.\) \d\d:\d\d이 되어 서버가 넣은 글이다\. 글 속의 내일·9시 같은 말은 그 시각을 가리킨다\. 더 기다리지 않고 지금 할 일이다\n/;
  const { request, sent } = await t.create([run.id]);
  expect(sent).toContain(`${CONFIRMED}: "${DEPLOY}"\n#${run.id}`);
  expect(sent).toMatch(line);
  const told = await t.assign({ user_quote: DEPLOY });
  expect(told).toContain(`${CONFIRMED}: "${DEPLOY}" #${run.id}`);
  expect(told).toMatch(line);
  const more = await t.say("결과도 알려 줘"), { sent: added } = await t.amend(request.id, [run.id, more.id]);
  expect(added).not.toMatch(line);
  // 되풀이도 때를 적고, 허락이 아니라는 줄은 그대로다. 그 뒤 지운 예약이면 지금 할 일이라고 하지 않는다.
  const daily = await t.say("매일 아침 9시에 매출 정리해 줘"), every = reserve(t, [daily], daily.body, { when: DAILY }), turn = (await t.due(every, 1_000))!;
  const again = await t.create([turn.id]);
  expect(again.sent).toMatch(line);
  expect(again.sent).toContain("되풀이 예약의 글이다.");
  t.book.remove(every.id);
  expect(await t.assign({ user_quote: daily.body })).toContain("그 시각을 가리킨다. 대표가 그 뒤 이 예약을 지웠다\n");
});

test("놓친 되풀이를 지금 하라고 하면 '지금 하지 않는다'가 가지 않는다. 배포 같은 일은 결재가 먼저다", async () => {
  const t = await world(), said = await t.say("매일 아침 9시에 매출 정리해 줘"), every = reserve(t, [said], said.body, { when: dailyLater() });
  await t.due(every, 3 * HOUR);
  const now = await t.say("응 지금 해 줘"), { sent } = await t.create([said.id, now.id]);
  const line = `되풀이 예약의 이번 차례를 놓쳤고, 대표가 그 뒤 이렇게 썼다: 「응 지금 해 줘」(#${now.id}). 지금 하라는 말이면 이번 한 번 한다. 배포·삭제 같은 일은 결재를 먼저 받는다`;
  expect(sent).toContain(`${CONTEXT}: "${said.body}"`);
  expect(sent).toContain(line);
  expect(sent).not.toContain("지금 하지 않는다");
  // 팀장은 뒤의 글을 따로 받지 않으므로 그 말도 함께 간다.
  expect(await t.assign({ user_quote: said.body })).toContain(line);
  expect(t.book.get(every.id).state).toBe("active");
  // 다음 차례가 돌면 놓친 것은 지난 일이다.
  const run = (await t.due(every, 1_000))!;
  expect((await t.assign({ user_quote: said.body }))).toContain(`#${run.id}`);
});

test("되풀이로 돈 적이 있는 예약을 한 번으로 바꾼 뒤 놓쳐도 놓친 예약으로 본다", async () => {
  const t = await world(), said = await t.say("매일 아침 9시에 매출 정리해 줘"), one = reserve(t, [said], said.body, { when: dailyLater() });
  await t.due(one, 1_000);
  t.store.db.query("UPDATE schedule_runs SET due_at = due_at - 86400000 WHERE schedule_id = ?").run(one.id);
  t.store.db.query("UPDATE schedules SET repeat = 'once', local_date = '2030-01-01' WHERE id = ?").run(one.id);
  await t.due(t.book.get(one.id), 3 * HOUR);
  const now = await t.say("응 지금 해 줘"), { sent } = await t.create([said.id, now.id]);
  expect(t.book.get(one.id).state).toBe("done");
  expect(sent).toContain("놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다");
});

test("섞인 글의 예약을 놓친 뒤 열린 요청에 덧붙이면 PM 이 원래 글을 다시 받고, 빼 두었던 항목이 열린다", async () => {
  const t = await world(), said = await t.say(`${LOGIN}. ${SALES}`), one = reserve(t, [said], SALES, { title: "매출 정리" }), { request } = await t.create([said.id]);
  expect(t.items(request.id)).toEqual([["not_ask", SKIPPED, SALES]]);
  await t.due(one, 3 * HOUR);
  const now = await t.say("응 지금 해 줘");
  // 새 요청으로 부르면 '이미 넘겼다'로 삼키지 않고 덧붙이라고 알린다.
  expect(await codeOf(() => t.create([said.id, now.id], { reply: "지금 할게요" }))).toBe("request_source_used");
  expect(t.book.get(one.id).state).toBe("missed");
  // 원래 글 없이 덧붙이면 예약은 그대로 남는다. 그 뒤 원래 글을 함께 주면 싣는다.
  await t.amend(request.id, [now.id]);
  expect(t.book.get(one.id).state).toBe("missed");
  const { sent, created } = await t.amend(request.id, [said.id, now.id]);
  expect(created).toBe(true);
  expect(sent).toContain(`${CONFIRMED}: "${said.body}"`);
  expect(sent).toContain(`이 글의 「${SALES}」는 놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다`);
  expect(t.book.get(one.id).state).toBe("done");
  expect(t.items(request.id)).toContainEqual(["open", null, SALES]);
  // 끝난 뒤의 덧붙임에는 다시 싣지 않는다.
  const blue = await t.say("버튼은 파랑으로 해 줘");
  expect((await t.amend(request.id, [said.id, blue.id])).sent).not.toContain("놓친 예약");
});

test("앞 요청이 끝난 뒤 놓친 예약을 새 요청으로 넘기면 그 말은 시킨 말로 남는다", async () => {
  const t = await world(), said = await t.say(`${LOGIN}. ${SALES}`), one = reserve(t, [said], SALES), first = await t.create([said.id]);
  t.store.db.query("UPDATE owner_requests SET stage = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), first.request.id);
  await t.due(one, 3 * HOUR);
  const now = await t.say("응 지금 해 줘"), next = await t.create([said.id, now.id]);
  expect(next.request.id).not.toBe(first.request.id);
  expect(next.sent).toContain(`이 글의 「${SALES}」는 놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다`);
  expect(t.items(next.request.id).filter(([state]) => state === "not_ask")).toEqual([]);
});

test("예약을 거두고 지금 하라고 하면 '하지 않는다' 대신 뒤의 글을 따르게 한다. 뒤의 글이 없으면 하지 않는다", async () => {
  const t = await world(), said = await t.say(DEPLOY), one = reserve(t, [said], DEPLOY), now = await t.say("아니다 그냥 지금 해 줘");
  t.book.remove(one.id);
  const { sent } = await t.create([said.id, now.id]), line = `대표가 거둔 예약이고, 그 뒤 이렇게 썼다: 「아니다 그냥 지금 해 줘」(#${now.id}). 지금 할지는 그 말을 따른다`;
  expect(sent).toContain(`${CONTEXT}: "${DEPLOY}"`);
  expect(sent).toContain(line);
  expect(sent).not.toContain("하지 않는다");
  const told = await t.assign({ user_quote: DEPLOY });
  expect(told).toContain(`${CONTEXT}: "${DEPLOY}"`);
  expect(told).toContain(line);
  const other = await t.say(SALES);
  t.book.remove(reserve(t, [other], SALES).id);
  expect((await t.create([other.id])).sent).toContain("대표가 거둔 예약이다. 하지 않는다");
});

test("지우고 더 넓게 다시 만든 예약이면 지운 것은 말하지 않는다", async () => {
  const t = await world(), said = await t.say(`${LOGIN}. ${SALES}. 단 주말은 빼 줘`);
  t.book.remove(reserve(t, [said], SALES).id);
  reserve(t, [said], `${SALES}. 단 주말은 빼 줘`);
  const { sent } = await t.create([said.id]);
  expect(sent).toContain("는 예약으로 따로 잡았다. 지금 하지 않는다");
  expect(sent).not.toContain("거뒀다");
});

test("항목만으로 맡겨도 예약할 때 쓴 전문과 되풀이 표시가 팀장에게 한 번 간다", async () => {
  const t = await world(), quote = "매일 아침 9시에 결제 화면을 배포해 줘", said = await t.say(`${quote}. 단 시험이 통과했을 때만`), run = (await t.due(reserve(t, [said], quote, { when: DAILY }), 1_000))!;
  const { request } = await t.create([run.id]), args = { request_id: request.id, items: [{ quote, text: "배포" }] };
  const sent = await t.assign(args);
  expect(sent).toContain(`\n[예약한 말] 대표 글 #${run.id}: 예약한 시각 `);
  expect(sent).toContain(`대표 글 전문(예약할 때 쓴 글) #${said.id} ${said.at}: "${said.body}"`);
  expect(sent).toContain("되풀이 예약의 글이다.");
  // 지시가 그 글을 인용했으면 위에 이미 있다.
  const both = await t.assign({ ...args, user_quote: quote });
  expect(both.split("단 시험이 통과했을 때만")).toHaveLength(2);
  expect(both).not.toContain("[예약한 말]");
  // 예약과 상관없는 글의 항목에는 붙지 않는다.
  const plain = await t.say("로그인 문구를 고쳐 줘"), next = await t.create([plain.id]);
  expect(await t.assign({ request_id: next.request.id, items: [{ quote: plain.body, text: "문구" }] })).not.toContain("예약");
});
