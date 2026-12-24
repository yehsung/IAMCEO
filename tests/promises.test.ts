// 0.4.0 약속 챙기기(server/promises.ts): 대표가 스스로 하겠다고 한 일을 한 번 묻고, 좋다고 한 때만 알리고, 지난 뒤 한 번만 묻는다. 시험 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { suggestionReply } from "../server/opener-consent.ts";
import { daysSaid, saysDone, saysWillDo } from "../server/promise-book.ts";
import { renderRole } from "../server/roles.ts";
import { ScheduleRunner } from "../server/schedule-runs.ts";
import { scheduledMark } from "../server/schedule-consent.ts";
import { schedules } from "../server/schedules.ts";
import { capabilities } from "./fixtures/capabilities.ts";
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

describe("글자 보기", () => {
  test("스스로 하겠다는 말만. 맡기거나 시키는 말은 아니다", () => {
    for (const yes of ["금요일까지 보내 줄게", "제가 내일 전화해 볼게요", "월요일에 정하겠습니다", "수요일에 내가 올릴 거야", "I'll send it by Friday"]) expect([yes, saysWillDo(yes)]).toEqual([yes, true]);
    for (const no of ["금요일까지 보내 줘", "너한테 맡길게", "금요일까지 기다릴게", "금요일이 마감이야", "그쪽에 부탁할게"]) expect([no, saysWillDo(no)]).toEqual([no, false]);
    for (const yes of ["보냈어", "다 했어요!", "완료"]) expect(saysDone(yes)).toBe(true);
    for (const no of ["아직 안 보냈어", "보냈어?", "어제 네가 보내 준 파일을 다시 열어서 이름을 바꿨어"]) expect(saysDone(no)).toBe(false);
  });
  test("말한 날", () => {
    const at = Date.parse("2026-03-04T03:00:00Z"), days = (text: string) => { const { exact, vague } = daysSaid(text, at, "UTC"); return [[...exact].sort(), vague]; }; // 수요일
    expect(days("금요일까지 할게")).toEqual([["2026-03-06"], false]);
    expect(days("다음 주 월요일에 할게")[0]).toEqual(["2026-03-09"]);
    expect(days("3월 20일까지 할게")).toEqual([["2026-03-20"], false]);
    expect(days("2일까지 할게")[0]).toEqual(["2026-04-02"]);
    expect(days("사흘은 아니고 3일 안에 할게")[0]).toEqual(["2026-03-07"]);
    expect(days("다음 주에 할게")).toEqual([[], true]);
    expect(days("언젠가 할게")).toEqual([[], false]);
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
  expect(rules()).toContain("`schedule`의 `offer`로");
  t.flow(t.project.id, { suggestions: false });
  expect(JSON.stringify(tool())).not.toContain("offer");
  t.flow(t.project.id, { suggestions: true });
  ready.recall = false;
  expect(JSON.stringify(tool())).not.toContain("offer");
  const vars = { PROJECT: "가게", NAME: "비서", ROLE: "비서", CONDUCTOR: "pm", SCHEDULE: true as const };
  expect(renderRole("secretary", vars)).not.toContain("offer");
  expect(Buffer.byteLength(renderRole("secretary", { ...vars, PROMISES: true })) - Buffer.byteLength(renderRole("secretary", vars))).toBeLessThanOrEqual(330);
});
