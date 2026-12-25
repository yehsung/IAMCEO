// 0.4.0 약속 챙기기(server/promises.ts): 대표가 스스로 하겠다고 한 일을 한 번 묻고, 좋다고 한 때만 알리고, 지난 뒤 한 번만 묻는다. 시험 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { suggestionReply } from "../server/opener-consent.ts";
import { daysSaid, saysDone, saysWillDo } from "../server/promise-book.ts";
import { renderRole } from "../server/roles.ts";
import { ScheduleRunner } from "../server/schedule-runs.ts";
import { scheduledMark } from "../server/schedule-consent.ts";
import { talkRoleOf } from "../server/schedule-tool.ts";
import { schedules } from "../server/schedules.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { agreesToTell } from "../server/owner-nods.ts";
import { DAY, helpers, HOUR, MIN } from "./fixtures/openers.ts";
import { textsOf } from "./fixtures/schedule-rows.ts";
import { secretaryOn } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });
const YES = "네, 알려 주세요", NO = "안 알려 줘도 돼요", SAID = "견적서는 내가 내일까지 보내 줄게";

async function world() {
  const t = helpers(await secretaryOn()), book = schedules(t.store), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  t.flow(t.project.id, { briefing: false });
  t.own.zone = () => zone;
  let ahead = 0;
  const clock = () => Date.now() + ahead;
  book.now = clock; t.own.now = clock;
  const say = async (text: string) => { const m = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(3); return m; };
  const line = (id: string) => t.store.listDeliveriesByRef("message", id).find(d => d.kind === "user_message")!.text.split("\n[서버가 붙임, 대표 말 아님] ")[1] ?? "";
  const use = async (m: { id: string; body: string }, args: Record<string, unknown> = {}) => {
    const r = await t.call(t.secretary, "schedule", { action: "offer", title: "견적서 보내기", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", ...args });
    return r.isError ? { error: r.text } : JSON.parse(r.text) as Record<string, any>;
  };
  const last = () => t.says().sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).at(-1)!;
  const all = () => t.store.db.query<{ id: string; state: string }, []>("SELECT id, state FROM schedules ORDER BY rowid").all();
  const sent: string[] = [];
  const schedule = new ScheduleRunner({ store: t.store, paused: () => false, send: async (_p, req) => { sent.push(req.text ?? ""); }, pump: async () => {} });
  /** 그 예약의 때에서 more 만큼 지난 때로 옮긴다. */
  const moveTo = (at: string, more = 0) => { ahead = Date.parse(at) + more - Date.now(); };
  /** 비서가 받은 글들을 다 읽고 쉴 때까지. */
  const rest = async () => { for (let i = 0; i < 20 && (t.runner.isBusy(t.secretary.id) || t.store.listPending(t.secretary.id).some(d => d.wake)); i++) { if (t.runner.isBusy(t.secretary.id)) t.finish(t.secretary.id, "네, 때가 되면 알려 드릴게요"); await Bun.sleep(30); } await t.settled(); };
  /** 묻고 좋다는 답까지. */
  const agreed = async () => { const m = await say(SAID); await use(m, { reply: "네, 그렇게 알고 있을게요" }); await say(YES); await rest(); return { m, schedule: book.get(all()[0]!.id) }; };
  return { ...t, book, say, line, use, last, all, sent, runs: schedule, moveTo, agreed, rest };
}

test("단추 대신 \"응, 알려 줘\"라고 써도 알림이 잡힌다", async () => {
  const t = await world(), m = await t.say(SAID);
  await t.use(m, { reply: "네, 그렇게 알고 있을게요" });
  await t.say("응, 알려 줘"); await t.rest();
  expect(t.all().map(row => row.state)).toEqual(["active"]);
});

describe("글자 보기", () => {
  test("스스로 하겠다는 말만. 맡기거나 시키는 말은 아니다", () => {
    for (const yes of ["금요일까지 보내 줄게", "제가 내일 전화해 볼게요", "월요일에 정하겠습니다", "수요일에 내가 올릴 거야", "I'll send it by Friday", "내일 보내려고 해요", "금요일에 보낼 예정이야", "오늘 안 되면 내일 보낼게", "금요일까지 할게, 괜찮지?", "알겠어. 내일까지 할게"]) expect([yes, saysWillDo(yes)]).toEqual([yes, true]);
    for (const no of ["금요일까지 보내 줘", "너한테 맡길게", "금요일까지 기다릴게", "금요일이 마감이야", "그쪽에 부탁할게", "내일까지 보내면 좋겠어", "내일까지 끝내 줬으면 좋겠어", "내일까지 해 주겠어?", "내일까지 해줄 거야?", "금요일까지 안 할게", "내일은 못 보낼 거야", "내일까지는 보내지 않을게", "비가 내일 오겠다", "내일 회의에서 쓰려고 하니까 만들어 줘", "알겠어, 내일까지", "I'll need it by Friday"]) expect([no, saysWillDo(no)]).toEqual([no, false]);
    for (const yes of ["보냈어", "다 했어요!", "완료"]) expect(saysDone(yes)).toBe(true);
    for (const no of ["아직 안 보냈어", "보냈어?", "어제 네가 보내 준 파일을 다시 열어서 이름을 바꿨어"]) expect(saysDone(no)).toBe(false);
  });
  test("알려 달라는 답. 다른 때나 다른 일이 섞이면 아니다", () => {
    for (const yes of ["응, 알려 줘", "알려 줘", "네 그날 알려주세요", "그래 다시 말해 줘", "네, 알려 주세요"]) expect([yes, agreesToTell(yes)]).toEqual([yes, true]);
    for (const no of ["아침에 알려 줘", "안 알려 줘도 돼", "응, 결과 알려 줘", "하루 전에 알려 줘", "알려 줘서 고마워", "다시 말해 줘", "한번 말해 줘", "다시 알려 줘"]) expect([no, agreesToTell(no)]).toEqual([no, false]);
  });
  test("말한 날", () => {
    const at = Date.parse("2026-03-04T03:00:00Z"), days = (text: string) => { const { exact, vague } = daysSaid(text, at, "UTC"); return [[...exact].sort(), vague] as [string[], boolean]; }; // 수요일
    expect(days("금요일까지 할게")).toEqual([["2026-03-06"], false]);
    expect(days("다음 주 월요일에 할게")[0]).toEqual(["2026-03-09"]);
    expect(days("3월 20일까지 할게")).toEqual([["2026-03-20"], false]);
    expect(days("2일까지 할게")[0]).toEqual(["2026-04-02"]);
    expect(days("사흘은 아니고 3일 안에 할게")[0]).toEqual(["2026-03-07"]);
    expect(days("다음 주에 할게")).toEqual([[], true]);
    expect(days("언젠가 할게")).toEqual([[], false]);
    for (const [text, day] of [["이틀 뒤에 할게", "2026-03-06"], ["사흘 안에 할게", "2026-03-07"], ["열흘 뒤에 할게", "2026-03-14"], ["2026-03-30까지 할게", "2026-03-30"], ["3.30까지 할게", "2026-03-30"], ["낼까지 보낼게", "2026-03-05"], ["3/4분기 자료는 금요일까지 할게", "2026-03-06"]] as const) expect([text, ...days(text)[0]]).toEqual([text, day]);
    for (const none of ["세금은 낼게", "0.4.0까지 할게"]) expect(days(none)[0]).toEqual([]);
  });
});

describe("묻기", () => {
  test("답 끝에 물음과 단추를 달고 아직 예약하지 않는다. 같은 약속은 다시 묻지 않는다", async () => {
    const t = await world(), m = await t.say(SAID), r = await t.use(m, { reply: "네, 그렇게 알고 있을게요" });
    expect(r.asked).toMatch(/^'견적서 보내기', .*오전 9시에 다시 말씀드릴까요\?$/);
    expect(t.last()).toMatchObject({ kind: "답변", choices: [YES, NO], replyTo: m.id });
    expect(t.last().body).toStartWith(`네, 그렇게 알고 있을게요\n\n${r.asked}\n`);
    expect(t.all()).toEqual([]);
    expect((await t.use(m)).error).toContain("같은 약속은 다시 묻지 않습니다");
    const again = await t.say("견적서 보내는 건 내일 내가 할게");
    expect((await t.use(again)).error).toContain("같은 약속은 다시 묻지 않습니다");
    // 비서가 제목을 달리 지어도 같은 일이다. 같은 날의 다른 일은 묻는다.
    for (const title of ["견적 발송", "거래처에 메일 보내기"]) expect((await t.use(again, { title })).error).toContain("같은 약속은 다시 묻지 않습니다: 「견적서 보내기」");
    expect((await t.use(await t.say("전단은 내가 내일 고를게"), { title: "전단 고르기" })).asked).toBeTruthy();
  });
  test("대표가 이미 그날 알려 달라고 한 일이면 묻지 않는다", async () => {
    const t = await world(), m = await t.say("내일 아침 9시에 견적서 보내라고 알려 줘");
    expect((await t.call(t.secretary, "schedule", { action: "create", title: "견적서 알림", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", time: "09:00" })).isError).toBeFalsy();
    expect((await t.use(await t.say(SAID))).error).toContain("그날 알려 드릴 예약이 이미 있습니다");
  });
  test("다른 물음과 함께 묻지 않는다: 답에 물음이 있거나, 비서가 방금 다른 것을 물었다", async () => {
    const t = await world(), m = await t.say(SAID), before = t.says().length;
    for (const reply of ["금액은 100만 원으로 둘까요?", "금액을 알려 주시면 넣을게요. 100만 원으로 둘까요"]) expect((await t.use(m, { reply })).error).toContain("다른 것을 함께 물을 때는");
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body: "금액은 100만 원으로 둘까요?" });
    expect((await t.use(m)).error).toContain("다른 것을 함께 물을 때는");
    expect(t.says().length).toBe(before + 1);
  });
  test("시킨 일, 말하지 않은 날, 날짜 없는 말에는 묻지 않는다. 글도 남기지 않는다", async () => {
    const t = await world(), before = t.says().length;
    expect((await t.use(await t.say("견적서는 내일까지 보내 줘"))).error).toContain("스스로 하겠다고 한");
    expect((await t.use(await t.say("견적서는 내가 보낼게"))).error).toContain("언제까지인지 말하지 않았으면");
    expect((await t.use(await t.say("견적서는 내가 오늘 보낼게"))).error).toContain("대표가 말한 날은");
    expect((await t.use(await t.say("전단은 내가 내일 만들게"), { repeat: "daily" })).error).toContain("repeat");
    expect(t.says().length).toBe(before);
    expect(t.all()).toEqual([]);
  });
  test("두 번 잇따라 마다하면 당분간 묻지 않는다", async () => {
    const t = await world();
    for (const what of ["전단", "간판"]) {
      expect((await t.use(await t.say(`${what} 시안은 내가 내일 고를게`), { title: `${what} 고르기` })).asked).toBeTruthy();
      expect(t.line((await t.say(NO)).id)).toContain("예약하지 않는다");
    }
    expect((await t.use(await t.say("명함은 내가 내일 고를게"), { title: "명함 고르기" })).error).toContain("당분간 묻지 않습니다");
    expect(t.all()).toEqual([]);
  });
});

describe("답", () => {
  test("좋다고 하면 서버가 예약한다. 다른 일의 허락이 아니고, 약속한 글은 여전히 보통 대표 글이다", async () => {
    const t = await world(), m = await t.say(SAID);
    await t.use(m);
    const yes = await t.say(YES), line = t.line(yes.id), [row] = t.all();
    expect(row).toMatchObject({ state: "active" });
    expect(line).toContain("대표가 좋다고 답해 서버가 알림을 예약했다");
    expect(line).toContain("다른 일의 답이 아니다");
    expect(suggestionReply(t.store.db, yes.id)).toBeTruthy();
    const schedule = t.book.get(row!.id);
    expect(schedule).toMatchObject({ reminder: true, repeat: "once", time: "09:00", title: "견적서 보내기", quote: SAID, sourceMessageId: m.id });
    expect(scheduledMark(t.store.db, m.id)).toBeFalsy();
    // 단추를 또 눌러도 하나다. 마음을 바꾸면 지운다.
    await t.say(YES);
    expect(t.all()).toHaveLength(1);
    expect(t.line((await t.say(NO)).id)).toContain("만들어 둔 알림은 서버가 지웠다");
    expect(t.all()[0]!.state).toBe("removed");
  });
  test("그냥 '응'도 답이다. 다른 말이면 예약하지 않고 비서가 읽는다", async () => {
    const t = await world();
    await t.use(await t.say(SAID));
    expect(t.line((await t.say("그보다 배너부터 보여 줘")).id)).toContain("이 글이 그 답인지는 글을 읽고 정한다");
    expect(t.all()).toEqual([]);
    const u = await world();
    await u.use(await u.say(SAID));
    await u.say("응");
    expect(u.all()).toMatchObject([{ state: "active" }]);
  });
  test("늦게 온 '응'은 서버가 답으로 치지 않는다. 비서가 읽고 그날로 만들면 그것도 알리기만 한다. 단추는 늦어도 답이다", async () => {
    const t = await world(), m = await t.say(SAID);
    await t.use(m);
    const age = (x: typeof t) => x.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(new Date(Date.now() - 2 * HOUR).toISOString(), x.last().id);
    t.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(new Date(Date.now() - 3 * HOUR).toISOString(), m.id);
    age(t);
    const yes = await t.say("응");
    expect(t.all()).toEqual([]);
    expect(t.line(yes.id)).toContain(`이 글과 #${m.id} 를 근거로`);
    const made = await t.call(t.secretary, "schedule", { action: "create", title: "견적서 보내기", source_message_ids: [yes.id, m.id], user_quote: SAID, day: "tomorrow", time: "09:00" });
    expect(made.isError).toBeFalsy();
    expect(t.book.get(t.all()[0]!.id)).toMatchObject({ reminder: true });
    const u = await world(), n = await u.say(SAID);
    await u.use(n);
    u.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(new Date(Date.now() - 3 * HOUR).toISOString(), n.id);
    age(u);
    await u.say(YES);
    expect(u.all()).toMatchObject([{ state: "active" }]);
  });
  test("비서가 그 뒤에 다른 것을 물었으면 같은 말이어도 약속의 답이 아니다", async () => {
    const t = await world();
    await t.use(await t.say(SAID));
    const tell = async (body: string) => { t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body }); await Bun.sleep(3); };
    await tell("배너가 나오면 알려 드릴까요?");
    expect(t.line((await t.say(YES)).id)).toBe("");
    expect(t.all()).toEqual([]);
    // 물음이 아닌 글이 뒤에 왔을 뿐이면 그 단추는 여전히 약속의 답이다. 단추가 아닌 '응'은 아니다.
    const u = await world();
    await u.use(await u.say(SAID));
    u.store.createMessage({ projectId: u.project.id, memberId: u.secretary.id, who: "비서", kind: "답변", body: "배너가 나왔어요." }); await Bun.sleep(3);
    await u.say("응");
    expect(u.all()).toEqual([]);
    await u.say(YES);
    expect(u.all()).toMatchObject([{ state: "active" }]);
  });
});

describe("때가 되면", () => {
  test("대표의 말을 다시 넣지 않고 알리기만 한다. 다음 날 한 번만 했는지 묻는다", async () => {
    const t = await world(), { schedule } = await t.agreed();
    t.moveTo(schedule.nextAt!, 5 * MIN);
    await t.runs.tick();
    expect(t.sent).toEqual([]);
    expect(t.last().body).toBe("'견적서 보내기', 오늘 하기로 하셨어요.");
    expect(t.book.get(schedule.id)).toMatchObject({ state: "done", lastRun: { outcome: "sent" } });
    expect(textsOf(t, t.secretary.id, "system").at(-1)).toContain("네가 할 일이 아니다");
    await t.rest();
    t.own.tick();
    expect(t.last().body).toContain("오늘 하기로");
    t.moveTo(schedule.nextAt!, DAY + 5 * MIN);
    t.own.tick(); t.own.tick();
    const asked = t.says().filter(m => m.body.startsWith("'견적서 보내기', 하셨어요?"));
    expect(asked).toMatchObject([{ choices: ["했어요", "아직이에요"] }]);
    expect(t.line((await t.say("했어요")).id)).toContain("대표가 했다고 답했다");
    await t.rest();
    t.moveTo(schedule.nextAt!, 2 * DAY);
    t.own.tick();
    expect(t.says().filter(m => m.body.includes("하셨어요?"))).toHaveLength(1);
  });
  test("그 뒤에 비서가 다른 것을 말했으면 흔한 말 '했어요'를 이 물음의 답으로 가로채지 않는다", async () => {
    const t = await world(), { schedule } = await t.agreed();
    t.moveTo(schedule.nextAt!, 5 * MIN);
    await t.runs.tick(); await t.rest();
    t.moveTo(schedule.nextAt!, DAY + 5 * MIN);
    t.own.tick();
    expect(t.last().body).toStartWith("'견적서 보내기', 하셨어요?");
    await Bun.sleep(3);
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body: "스토어 로그인은 하셨어요?" });
    await Bun.sleep(3);
    expect(t.line((await t.say("했어요")).id)).toBe("");
  });
  test("늦었어도 그날이면 알리고, 날이 지났으면 놓쳤다고 하지 않고 한 번 묻기만 한다", async () => {
    const t = await world(), { schedule } = await t.agreed(), before = t.says().length;
    t.moveTo(schedule.nextAt!, 5 * HOUR);
    await t.runs.tick();
    expect(t.last().body).toContain("오늘 하기로 하셨어요");
    const u = await world(), other = await u.agreed();
    u.moveTo(other.schedule.nextAt!, DAY + HOUR);
    await u.runs.tick();
    expect(u.says().length).toBe(before);
    expect(u.book.get(other.schedule.id)).toMatchObject({ state: "done", lastRun: { outcome: "skipped" } });
    await u.rest();
    u.own.tick();
    expect(u.last().body).toStartWith("'견적서 보내기', 하셨어요?");
  });
  test("했다고 해서 끝냈거나 지웠으면 알리지도 묻지도 않는다", async () => {
    const t = await world(), { schedule } = await t.agreed(), done = await t.say("견적서 보냈어");
    const r = await t.call(t.secretary, "schedule", { action: "finish", schedule_id: schedule.id, source_message_ids: [done.id], user_quote: done.body });
    expect(JSON.parse(r.text)).toMatchObject({ done: true });
    await t.rest();
    const before = t.says().length;
    for (const more of [MIN, DAY + 5 * MIN]) { t.moveTo(schedule.nextAt!, more); await t.runs.tick(); await t.rest(); t.own.tick(); }
    expect(t.says().length).toBe(before);
  });
});

test("찾기를 끄면 도구와 지침이 예전 그대로다. 제안을 그만 받겠다고 했으면 묻지 않는다", async () => {
  const t = await world(), tool = () => listAgentTools(t.store.requireMember(t.secretary.id), t.orch).find(each => each.name === "schedule")!;
  const rules = () => t.runner.starts.findLast(s => s.memberId === t.secretary.id)!.rules;
  expect(JSON.stringify(tool())).toContain("offer");
  expect(rules()).toContain('`schedule {"action":"offer"');
  expect(talkRoleOf(t.store, t.store.requireMember(t.secretary.id))).toContain("promises");
  t.flow(t.project.id, { suggestions: false });
  expect(JSON.stringify(tool())).not.toContain("offer");
  // 떠 있는 비서의 지침도 따라 바뀌게, 쉴 때 다시 연다.
  expect(talkRoleOf(t.store, t.store.requireMember(t.secretary.id))).not.toContain("promises");
  t.flow(t.project.id, { suggestions: true });
  ready.recall = false;
  expect(JSON.stringify(tool())).not.toContain("offer");
  const vars = { PROJECT: "가게", NAME: "비서", ROLE: "비서", CONDUCTOR: "pm", SCHEDULE: true as const };
  expect(renderRole("secretary", vars)).not.toContain("offer");
  expect(Buffer.byteLength(renderRole("secretary", { ...vars, PROMISES: true })) - Buffer.byteLength(renderRole("secretary", vars))).toBeLessThanOrEqual(360);
});
