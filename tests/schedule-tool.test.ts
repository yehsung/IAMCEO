// 0.4.0 예약 도구(server/schedule-tool.ts): 근거는 대표가 방금 쓴 말이어야 하고, 시각은 서버가 셈하고, 같은 부름은 하나다. 도구와 지침은 켜진 서버의 비서에게만 있다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { checksBook } from "../server/checks/book.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { renderRole } from "../server/roles.ts";
import { createSchedule } from "../server/schedule-tool.ts";
import { localAt } from "../server/schedule-time.ts";
import { schedules } from "../server/schedules.ts";
import { SECRETARY_TOOLS } from "../shared/types.ts";
import { DAILY, enter, textsOf } from "./fixtures/schedule-rows.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone, HOUR = 3_600_000;

async function world() {
  const t = await secretaryOn(), book = schedules(t.store);
  const say = async (text: string) => { const m = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(3); return m; };
  /** 도구를 부르고 JSON 답을 준다. 거절이면 error 에 글을 준다. */
  const use = async (args: Record<string, unknown>) => { const r = await t.call(t.secretary, "schedule", args); return r.isError ? { error: r.text } : JSON.parse(r.text) as Record<string, any>; };
  const create = (m: { id: string; body: string }, args: Record<string, unknown> = {}) => use({ action: "create", title: "매출 정리", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", time: "09:00", ...args });
  return { ...t, book, say, use, create };
}
const DAY = "내일 아침 9시에 매출 정리해 줘";

describe("누가 받나", () => {
  test("켜진 서버의 비서만. 끈 서버의 비서, PM, 팀장, 비서 모드를 끈 프로젝트의 총괄은 예전 그대로다", async () => {
    const t = await world(), pay = await withWorker(t), names = (m: typeof t.pm) => listAgentTools(t.store.requireMember(m.id), t.orch).map(tool => tool.name);
    expect(names(t.secretary)).toEqual([...SECRETARY_TOOLS, "schedule", "remember", "first_talk", "recall"]);
    for (const m of [t.pm, pay]) expect(names(m)).not.toContain("schedule");
    ready.schedules = false;
    expect(names(t.secretary)).toEqual([...SECRETARY_TOOLS, "remember", "first_talk", "recall"]);
    expect((await t.call(t.secretary, "schedule", { action: "list" })).isError).toBe(true);
    ready.schedules = true;
    const off = await started();
    expect(listAgentTools(off.pm, off.orch).map(tool => tool.name)).not.toContain("schedule");
  });

  test("지침 조각은 비서에게만 붙고 600바이트 안이다. 인자의 예는 도구가 받는 모양이고, 틀린 인자로 부르면 그 예를 돌려준다", async () => {
    const t = await world(), rules = (id: string) => t.runner.starts.filter(s => s.memberId === id).at(-1)!.rules;
    expect(rules(t.secretary.id)).toContain("## 예약\n");
    expect(rules(t.pm.id)).not.toContain("## 예약\n");
    const vars = { PROJECT: "시범 웹", NAME: "비서", ROLE: "", CONDUCTOR: "총괄" };
    const plain = renderRole("secretary", vars), added = renderRole("secretary", { ...vars, SCHEDULE: true });
    expect(added.startsWith(plain.trimEnd())).toBe(true);
    expect(Buffer.byteLength(added) - Buffer.byteLength(plain)).toBeLessThanOrEqual(600);
    const examples = [...renderRole("secretary", { ...vars, SCHEDULE: true, PROMISES: true, OWNER_MEMORY: { items: [] } }).matchAll(/`(schedule|remember) (\{.*?\})`/g)].map(m => ({ name: m[1]!, args: JSON.parse(m[2]!) as Record<string, unknown> }));
    expect(examples.map(e => `${e.name} ${e.args.action}`)).toEqual(["schedule create", "schedule offer", "remember add"]);
    for (const { name, args } of examples) {
      const props = (listAgentTools(t.store.requireMember(t.secretary.id), t.orch).find(tool => tool.name === name)!.inputSchema as { properties: Record<string, { enum?: unknown[] }> }).properties;
      for (const [key, value] of Object.entries(args)) expect({ name, key, known: key in props && (!props[key]!.enum || props[key]!.enum!.includes(value)) }).toEqual({ name, key, known: true });
    }
    const wrong = await t.call(t.secretary, "schedule", { action: "add", when: "내일 9시" });
    expect(wrong).toMatchObject({ isError: true, text: expect.stringContaining('맞는 모양: {"action":"create"') });
    expect(renderRole("worker", { ...vars, SCHEDULE: true })).toBe(renderRole("worker", vars));
  });

  test("도구 설명은 한 글에 답과 예약이 섞였으면 예약부터 하라고 한다", async () => {
    const t = await world();
    expect(listAgentTools(t.store.requireMember(t.secretary.id), t.orch).find(tool => tool.name === "schedule")!.description).toContain("이 도구를 먼저 부르고 나머지를 처리한다");
  });

  test("켜기 전에 뜬 비서는 쉬는 때 같은 대화로 한 번 다시 열린다. 꺼진 서버의 적용 기록에는 예약이 없다", async () => {
    ready.schedules = false;
    const t = await world(), before = t.store.requireMember(t.secretary.id).sessionId, opened = () => t.runner.starts.filter(s => s.memberId === t.secretary.id);
    expect(t.store.getAppliedConfig(t.secretary.id)?.talkRole).toBe("memory+first_talk+recall+notes");
    ready.schedules = true;
    await t.orch.pump(t.secretary.id);
    await until(() => t.store.getAppliedConfig(t.secretary.id)?.talkRole === "secretary+memory+first_talk+recall+notes+promises", "비서 다시 열기");
    expect(opened()).toHaveLength(2);
    expect(opened()[1]).toMatchObject({ resume: true });
    expect(t.store.requireMember(t.secretary.id).sessionId).toBe(before);
    expect(t.store.getAppliedConfig(t.pm.id)).not.toHaveProperty("talkRole");
  });

  test("예약을 만드는 것은 대표에게 답한 것이고, 보기만 한 것은 아니다", async () => {
    const t = await world(), acted = () => (Reflect.get(t.orch, "secretaryTurns") as { secretaryTurn(id: string): { state: { acted: boolean } } | null }).secretaryTurn(t.secretary.id)!.state.acted;
    const said = await ownerSays(t, DAY);
    await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "schedule", { action: "list" });
    expect(acted()).toBe(false);
    const made = await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "schedule", { action: "create", title: "매출 정리", source_message_ids: [said.id], user_quote: DAY, day: "tomorrow", time: "09:00" });
    expect(made.isError).toBeUndefined();
    expect(acted()).toBe(true);
  });
});

describe("만들기", () => {
  test("시각은 서버가 셈하고, 결과의 say 는 확인 문장이다", async () => {
    const t = await world(), said = await t.say(DAY), made = await t.create(said);
    expect(made.say).toMatch(/^매출 정리는 내일\(.\) 오전 9시에 할게요$/);
    expect(made).not.toHaveProperty("left");
    expect(made).not.toHaveProperty("note");
    const [saved] = t.book.list(t.project.id);
    expect(saved).toMatchObject({ id: made.schedule.id, title: "매출 정리", quote: DAY, sourceMessageId: said.id, repeat: "once", time: "09:00", timeZone: ZONE, state: "active" });
    t.store.patchSettings({ reportLanguage: "en" });
    expect((await t.create(await t.say("Sort the sales sheet tomorrow at 9"), { user_quote: "Sort the sales sheet tomorrow at 9" })).say).toMatch(/^I'll do "매출 정리" tomorrow \(...\) at 9:00 AM$/);
  });

  test("되풀이와 '몇 분 뒤에'. 되풀이에 배포 같은 일이 있으면 때마다 묻는다고 말하게 한다", async () => {
    const t = await world(), once = (args: Record<string, unknown>) => ({ day: undefined, time: undefined, ...args });
    const soon = await t.create(await t.say("30분 뒤에 결과 알려 줘"), once({ in_minutes: 30 }));
    const [saved] = t.book.list(t.project.id), now = t.book.now();
    expect(Date.parse(saved!.nextAt!) - now).toBeGreaterThan(28 * 60_000);
    expect(Date.parse(saved!.nextAt!) - now).toBeLessThanOrEqual(30 * 60_000);
    expect(soon.schedule.repeat).toBe("once");
    const weekly = await t.create(await t.say("매주 월요일과 목요일 아침 9시에 배포해 줘"), once({ repeat: "weekly", weekdays: ["thu", "mon"], time: "09:00" }));
    expect(weekly.say).toMatch(/^매출 정리는 .+부터 매주 월·목요일 오전 9시에 할게요$/);
    expect(weekly.note).toContain("때마다 결재로 확인받는다");
    expect((await t.create(await t.say("매월 말일 아침 9시에 정산 확인해 줘"), once({ repeat: "monthly", month_day: 31, time: "09:00" }))).say).toMatch(/부터 매월 말일 오전 9시에 할게요$/);
    expect((await t.create(await t.say("내일 9시에 배포해 줘"))).note).toBeUndefined();
  });

  test("잘라 온 인용이면 빠진 말을 돌려준다", async () => {
    const t = await world(), said = await t.say("내일 9시에 배포해 줘. 단, 시험이 다 통과했을 때만");
    const made = await t.create(said, { user_quote: "내일 9시에 배포해 줘" });
    expect(made.left).toBe("단, 시험이 다 통과했을 때만");
    expect(t.book.get(made.schedule.id).quote).toBe("내일 9시에 배포해 줘");
  });

  test("0.5.0: 5~8시라고만 했으면 오전인지 오후인지 한 번 묻게 한다. 가리는 말이 있거나, 물어서 답을 받았거나, 오늘 오전이 지났으면 그대로 잡는다", async () => {
    const t = await world(), at = async (text: string, time: string, args: Record<string, unknown> = {}) => t.create(await t.say(text), { time, ...args });
    for (const [text, time] of [["내일 7시에 주문 정리해 줘", "07:00"], ["내일 7시에 주문 정리해 줘", "19:00"], ["내일 여섯 시에 알려 줘", "18:00"], ["내일 8시 반에 알려 줘", "08:30"], ["Send the report tomorrow at 6", "06:00"]] as const) {
      expect({ text, error: (await at(text, time)).error }).toEqual({ text, error: expect.stringContaining("오전인지 오후인지") });
    }
    expect(t.book.list(t.project.id)).toHaveLength(0);
    for (const [text, time] of [["내일 아침 7시에 정리해 줘", "07:00"], ["내일 저녁 8시에 알려 줘", "20:00"], ["내일 19시에 알려 줘", "19:00"], ["내일 07:00에 알려 줘", "07:00"], ["Ping me tomorrow at 7pm", "19:00"], ["내일 10시에 알려 줘", "10:00"], ["내일 2시에 알려 줘", "14:00"], ["어제 7시간 걸린 일을 내일 오후에 정리해 줘", "17:00"]] as const) {
      expect({ text, error: (await at(text, time)).error }).toEqual({ text, error: undefined });
    }
    const what = await t.say("모레 7시에 재고 알려 줘"), when = await t.say("오전 7시");
    expect((await t.create(what, { day: "wed", time: "07:00" })).error).toContain("오전인지 오후인지");
    expect((await t.create(what, { source_message_ids: [what.id, when.id], day: "wed", time: "07:00" })).error).toBeUndefined();
    // 물은 글에 가리는 말이 있고 '응'이라고만 답했다.
    const ask = await t.say("모레 8시에 매장 사진 챙겨 줘");
    await t.call(t.secretary, "post", { kind: "진행", title: "오전 8시로 잡을까요?", choices: ["네", "오후 8시"] });
    await Bun.sleep(3);
    const yes = await t.say("응");
    expect((await t.create(ask, { source_message_ids: [ask.id, yes.id], day: "thu", time: "08:00" })).error).toBeUndefined();
  });

  test("되물은 두 글: 인용한 말이 든 글이 첫째 근거가 되고, 저장하는 말은 대표가 쓴 그대로다", async () => {
    const t = await world(), what = await t.say("결제  화면\n문구를 고쳐 줘"), when = await t.say("내일 아침 9시에");
    const made = await t.use({ action: "create", title: "문구 고치기", source_message_ids: [`#${when.id}`, what.id], user_quote: "\"결제 화면 문구를 고쳐 줘\"", day: "tomorrow", time: "09:00" });
    expect(t.book.get(made.schedule.id)).toMatchObject({ sourceMessageId: what.id, quote: "결제  화면\n문구를 고쳐 줘" });
  });

  test("근거: 없는 말, 팀장의 글, 다른 프로젝트의 글, 대표가 PM 에게 직접 쓴 글, 오래된 글", async () => {
    const t = await world(), said = await t.say(DAY);
    expect((await t.create(said, { user_quote: "내일 9시에 배포해 줘" })).error).toContain("찾지 못했습니다");
    expect((await t.create(said, { user_quote: "매출" })).error).toContain("찾지 못했습니다");
    expect((await t.create(said, { source_message_ids: [] })).error).toContain("1~3개");
    const from = async (m: { id: string; body: string }) => (await t.create(m)).error;
    expect(await from(t.store.createMessage({ projectId: t.project.id, memberId: t.pm.id, who: t.pm.name, kind: "진행", body: DAY }))).toContain("대표가 너에게 쓴 글이 아닙니다");
    const other = t.store.createProject({ name: "다른 웹", cwd: t.work, runnerEnabled: false });
    expect(await from(t.store.createMessage({ projectId: other.id, mine: true, who: "나", kind: "나", body: DAY }))).toContain("대표가 너에게 쓴 글이 아닙니다");
    expect(await from(await t.orch.sendUserMessage(t.project.id, { text: DAY, targetMemberId: t.pm.id }))).toContain("대표가 너에게 쓴 글이 아닙니다");
    const old = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: DAY, at: new Date(Date.now() - 13 * HOUR).toISOString() });
    expect(await from(old)).toContain("12시간");
    expect((await t.create(old, { source_message_ids: [old.id, said.id] })).say).toBeString();
    expect(t.book.list(t.project.id)).toHaveLength(1);
  });

  test("예약으로 들어온 글로는 예약을 만들거나 고칠 수 없다", async () => {
    const t = await world(), said = await t.say("매일 아침 9시에 매출 정리해 줘"), made = await t.create(said, { repeat: "daily", day: undefined });
    const run = enter(t, t.book.get(made.schedule.id));
    expect((await t.create(run)).error).toContain("예약으로 들어온 글로는");
    expect((await t.use({ action: "remove", schedule_id: made.schedule.id, source_message_ids: [run.id], user_quote: run.body })).error).toContain("예약으로 들어온 글로는");
  });

  test("같은 부름은 하나다. '30분 뒤에'를 1분 뒤 다시 불러도 같다. 지운 것은 다시 만들 수 있다", async () => {
    const t = await world(), said = await t.say("30분 뒤에 결과 알려 줘"), soon = { day: undefined, time: undefined, in_minutes: 30 };
    const one = await t.create(said, soon);
    t.book.now = () => Date.now() + 61_000;
    expect(await t.create(said, soon)).toMatchObject({ schedule: { id: one.schedule.id }, existing: true });
    expect(t.book.list(t.project.id)).toHaveLength(1);
    t.book.remove(one.schedule.id);
    const two = await t.create(said, soon);
    expect(two.schedule.id).not.toBe(one.schedule.id);
    t.book.finish(two.schedule.id);
    expect((await t.create(said, soon)).schedule.id).toBe(two.schedule.id);
    t.book.now = () => Date.now() + 15 * 60_000;
    expect((await t.create(said, soon)).schedule.id).not.toBe(two.schedule.id);
  });

  test("같은 글의 겹치는 말로 같은 때에 다시 만들면 하나다. 말이 더 넓으면 그 예약을 넓힌다", async () => {
    const t = await world(), body = `${DAY}. 단, 주말 매출은 빼 줘. 로그인 화면은 지금 고쳐 줘`, said = await t.say(body), all = () => t.book.list(t.project.id);
    await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const one = await t.create(said, { user_quote: DAY });
    const wide = await t.create(said, { user_quote: `${DAY}. 단, 주말 매출은 빼 줘` });
    expect(wide).toMatchObject({ schedule: { id: one.schedule.id }, existing: true, left: "로그인 화면은 지금 고쳐 줘" });
    expect(wide.note).toContain("지우지 않는다");
    expect(all().map(s => s.quote)).toEqual([`${DAY}. 단, 주말 매출은 빼 줘`]);
    expect(textsOf(t, t.pm.id, "system").at(-1)).toContain("단, 주말 매출은 빼 줘");
    // 날짜를 적는 법이나 말 길이만 다르다.
    const narrow = await t.create(said, { user_quote: "매출 정리해 줘", day: t.book.get(one.schedule.id).date });
    expect(narrow).toMatchObject({ schedule: { id: one.schedule.id }, existing: true });
    expect(narrow).not.toHaveProperty("note");
    expect(all()).toHaveLength(1);
    // 시각이나 되풀이가 다르거나, 겹치지 않는 말이면 다른 예약이다.
    await t.create(said, { user_quote: DAY, time: "10:00" });
    await t.create(said, { user_quote: DAY, repeat: "daily", day: undefined });
    await t.create(said, { user_quote: "로그인 화면은 지금 고쳐 줘" });
    expect(all()).toHaveLength(4);
    const soon = await t.say("30분 뒤에 결과 알려 줘. 짧게"), when = { day: undefined, time: undefined, in_minutes: 30 };
    const first = await t.create(soon, { ...when, user_quote: "30분 뒤에 결과 알려 줘" });
    t.book.now = () => Date.now() + 61_000;
    expect(await t.create(soon, when)).toMatchObject({ schedule: { id: first.schedule.id }, existing: true });
  });

  test("시각: 지난 시각, 1년 뒤, 읽을 수 없는 날, 빠진 시각, 섞은 칸", async () => {
    const t = await world(), said = await t.say(DAY), error = async (args: Record<string, unknown>) => (await t.create(said, args)).error as string;
    const past = localAt(Date.now() - 2 * 60_000, ZONE);
    expect(await error({ day: past.date, time: past.time })).toContain("이미 지난 시각");
    expect(await error({ day: "2099-01-01" })).toContain("1년 안");
    expect(await error({ day: "someday" })).toContain("day 를 읽을 수 없습니다");
    expect(await error({ time: "9시" })).toContain("time 을 읽을 수 없습니다");
    expect(await error({ time: undefined })).toContain("물으세요");
    expect(await error({ in_minutes: 10 })).toContain("in_minutes");
    expect(await error({ repeat: "daily" })).toContain("day 는 한 번 예약에만");
    expect(await error({ repeat: "weekly", day: undefined })).toContain("weekdays");
    expect(await error({ weekdays: ["mon"] })).toContain("weekdays 는 매주 예약에만");
    expect(await error({ repeat: "daily", day: undefined, weekdays: ["mon", "wed"] })).toContain("weekdays 는 매주 예약에만");
    expect(await error({ month_day: 3 })).toContain("month_day 는 매월 예약에만");
    expect(await error({ title: "가".repeat(61) })).toContain("title");
    expect(t.book.list(t.project.id)).toEqual([]);
  });

  test("프로젝트마다 20개까지. 끝난 것과 지운 것은 세지 않는다", async () => {
    const t = await world(), said = await t.say(DAY);
    const made: string[] = [];
    for (let i = 0; i < 20; i++) made.push((await t.create(said, { time: `${String(i).padStart(2, "0")}:30` })).schedule.id);
    expect((await t.create(said, { time: "21:00" })).error).toContain("20개");
    t.book.remove(made[0]!);
    expect((await t.create(said, { time: "21:00" })).say).toBeString();
  });

  test("섞인 글을 request 로 먼저 넘겼으면 PM 에게 예약한 말은 지금 하지 않는다고 깨우지 않고 알리고, 그 말은 항목에서 뺀다", async () => {
    const t = await world(), said = await t.say(`로그인 문구를 지금 고쳐 줘. ${DAY}`);
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const made = await t.create(said, { user_quote: DAY });
    const told = () => t.store.db.query<{ text: string; wake: number }, [string, string]>("SELECT text, wake FROM deliveries WHERE member_id = ? AND ref_id = ?").all(t.pm.id, made.schedule.id);
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatchObject({ wake: 0 });
    expect(told()[0]!.text).toContain(`#${request.id} 의 말 가운데 「${DAY}」는 예약으로 따로 잡았습니다`);
    expect(checksBook(t.store).items(request.id).filter(i => i.state === "not_ask").map(i => i.note)).toEqual(["예약으로 따로 잡은 말"]);
    const stop = await t.say("그 예약은 지워 줘");
    await t.use({ action: "remove", schedule_id: made.schedule.id, source_message_ids: [stop.id], user_quote: stop.body });
    expect(told().map(d => d.text).join("\n")).toContain("대표가 예약을 지웠습니다");
    expect(textsOf(t, t.secretary.id, "system").join("\n")).not.toContain("예약을 지웠습니다");
  });

  test("서버가 만들 때: 대표가 방금 좋다고 했으면 오래된 글도 근거가 되고, 첫 실행은 내일부터로 할 수 있다", async () => {
    const t = await world(), old = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "매출 정리해 줘", at: new Date(Date.now() - 20 * HOUR).toISOString() });
    const input = { projectId: t.project.id, createdBy: t.secretary.id, title: "매출 정리", sourceIds: [old.id], quote: old.body, when: { ...DAILY, time: "23:59" }, fromTomorrow: true };
    expect(() => createSchedule(t.store, input)).toThrow("12시간");
    const { schedule, existing } = createSchedule(t.store, { ...input, answered: true });
    expect(existing).toBe(false);
    expect(localAt(Date.parse(schedule.nextAt!), ZONE).date > localAt(Date.now(), ZONE).date).toBe(true);
    expect(createSchedule(t.store, { ...input, answered: true })).toMatchObject({ existing: true, schedule: { id: schedule.id } });
    expect(() => createSchedule(t.store, { ...input, quote: "대표가 쓰지 않은 말", answered: true })).toThrow("찾지 못했습니다");
  });
});

describe("고치기", () => {
  async function made() {
    const t = await world(), one = await t.create(await t.say(DAY)), said = await t.say("그 예약 바꿔 줘");
    const act = (action: string, args: Record<string, unknown> = {}) => t.use({ action, schedule_id: one.schedule.id, source_message_ids: [said.id], user_quote: said.body, ...args });
    return { ...t, id: one.schedule.id as string, act };
  }

  test("멈추고 켜고 지운다. 시각만 말하면 나머지는 그대로다", async () => {
    const t = await made(), date = t.book.get(t.id).date;
    expect(await t.act("pause")).toMatchObject({ state: "paused" });
    expect((await t.act("resume")).say).toContain("오전 9시에 할게요");
    expect((await t.act("update", { time: "22:30" })).say).toContain("오후 10시 30분에 할게요");
    expect(t.book.get(t.id)).toMatchObject({ date, time: "22:30", repeat: "once" });
    expect((await t.act("update", { repeat: "weekdays", title: "아침 정리" })).say).toContain("평일마다 오후 10시 30분에");
    expect(t.book.get(t.id)).toMatchObject({ title: "아침 정리", quote: DAY });
    expect((await t.use({ action: "list" })).schedules).toMatchObject([{ id: t.id, title: "아침 정리", repeat: "weekdays", state: "active" }]);
    expect(await t.act("remove")).toMatchObject({ state: "removed" });
    expect(await t.act("remove")).toMatchObject({ state: "removed" });
    expect((await t.act("resume")).error).toContain("이미 끝났거나 지운 예약");
    expect((await t.use({ action: "list" })).schedules).toEqual([]);
  });

  test("거절: 근거 없음, 없는 번호, 다른 프로젝트의 예약, 고칠 것이 없음. 제목은 시각이 거절되면 그대로다", async () => {
    const t = await made();
    expect((await t.act("pause", { source_message_ids: undefined })).error).toContain("1~3개");
    expect((await t.act("pause", { schedule_id: "sch_none" })).error).toContain("예약을 찾을 수 없습니다");
    expect((await t.act("update", { weekdays: ["mon"] })).error).toContain("repeat 를 weekly 로");
    expect((await t.act("update")).error).toContain("고칠 시각이나 제목");
    expect((await t.act("update", { title: "새 제목", time: "25:00" })).error).toContain("time 을 읽을 수 없습니다");
    expect(t.book.get(t.id).title).toBe("매출 정리");
    const other = t.store.createProject({ name: "다른 웹", cwd: t.work, runnerEnabled: false });
    t.store.db.query("UPDATE schedules SET project_id = ? WHERE id = ?").run(other.id, t.id);
    expect((await t.act("pause")).error).toContain("예약을 찾을 수 없습니다");
  });

  test("finish: 놓친 예약을, 놓친 뒤에 쓴 대표 글로만 끝낸다", async () => {
    const t = await made();
    expect((await t.act("finish")).error).toContain("놓친 예약만");
    const missed = t.book.get(t.id);
    t.store.transaction(() => t.book.record(missed, Date.now() - 3 * HOUR, "missed"));
    expect((await t.use({ action: "list" })).schedules[0]).toMatchObject({ state: "missed", next: null, missed: expect.any(String) });
    expect((await t.act("finish")).error).toContain("놓친 뒤에");
    await Bun.sleep(3);
    const now = await t.say("응 지금 해 줘");
    expect(await t.act("finish", { source_message_ids: [now.id], user_quote: now.body })).toMatchObject({ done: true });
    expect(t.book.get(t.id).state).toBe("done");
  });
});
