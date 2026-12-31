// 0.5.1 시킨 일마다의 막힘과 보류: 막혔다는 보고를 그 일에 적고(request_marks), 나중에 하기로 한 일과 때를 기다리는 일을 가른다(request_holds, member_waits).
// 틀은 tests/request-tasks-fixture.ts. 대표 글은 모두 지어낸 문장이다.
import { describe, expect, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { fillBlocks } from "../server/flows/request-blocks.ts";
import { requestHeld } from "../server/flows/request-tasks.ts";
import { endBlocks, endHolds, holdWork, liveBlocks, liveHolds } from "../server/request-holds.ts";
import { installProgramRuns, type ProgramRuns } from "../server/runs.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { serverCards } from "../server/server-cards.ts";
import { waits } from "../server/waits.ts";
import { assigned, checksOn, type Checks, ok, rest } from "./checks-fixture.ts";
import { HOUR, later, MIN, movingClock, skip } from "./fixtures/waits.ts";
import { agrees, amended, asked, COLOR, current, MAIL, PAY, rows, seen, split, THREE, three } from "./request-tasks-fixture.ts";
import { until, withWorker } from "./secretary-fixture.ts";

movingClock();
const SLOW = 30_000;
const NEEDS = { title: "색 이름표가 없습니다", body: "디자인 파일을 받아야 합니다" }, WHY = `${NEEDS.title} — ${NEEDS.body}`;
const ASK = { title: "어느 색으로 할까요?", options: [{ k: "a", label: "파랑" }, { k: "b", label: "초록" }], rec: "a", detail: "둘 다 준비돼 있습니다" };

const block = (t: Checks, member: Member, args: Record<string, unknown> = {}) => ok(t.call(member, "post", { kind: "막힘", ...NEEDS, ...args }));
const hold = (t: Checks, id: string, itemIds: string[], note?: string) => holdWork(t.store, { projectId: t.project.id, requestId: id, itemIds, note, sourceMessageId: current(t, id).sourceMessageIds[0]! }, new Date().toISOString());
const ids = (list: { id: string }[] | undefined) => (list ?? []).map(r => r.id);

describe("막힌 일은 그것만 막힘이다", () => {
  test("막힌 뒤 다른 일을 다른 팀장에게 맡겨 요청의 단계가 바뀌어도 그 일은 막힌 채다", async () => {
    const { t, id, color, pay, other, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "색 이름표가 없습니다", body: "디자인 파일을 받아야 합니다" }));
    await rest(t, t.worker);
    expect(current(t, id).stage).toBe("blocked");
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    expect(current(t, id).stage).toBe("in_progress");
    expect(row(color).blocked).toMatchObject({ why: "색 이름표가 없습니다 — 디자인 파일을 받아야 합니다", by: t.worker.name });
    expect(row(pay).blocked).toBeUndefined();
  }, SLOW);

  test("다른 팀장에게 다시 맡기면 막힘이 풀리고, 그 팀장이 돌면 하는 중이다", async () => {
    const { t, id, color, other, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await block(t, t.worker); await rest(t, t.worker);
    expect(row(color).blocked).toBeDefined();
    agrees(t);
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }, other);
    expect([row(color).blocked, row(color).doing]).toEqual([undefined, [{ id: other.id, name: other.name }]]);
    agrees(t);
  }, SLOW);

  test("번호를 적으면 그 일만 막힘이다. 틀린 번호는 버리고 보고는 받는다. PM 의 막힘도 같다", async () => {
    const { t, id, color, pay, mail, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    // 목록이 아니라 글자로 적어도 읽는다. 맡지 않은 번호는 알려만 준다.
    const reply = await block(t, t.worker, { blocked_items: `#${pay}, ${mail}` });
    expect(reply).toContain(`적지 않은 막힌 항목: ${mail}`);
    expect([row(color).blocked, row(pay).blocked?.why, row(mail).blocked, seen(t, id).looseBlocks]).toEqual([undefined, WHY, undefined, undefined]);
    agrees(t);
    // 번호 모양이 아니면 그 칸만 버린다.
    await ok(t.call(t.worker, "post", { kind: "진행", title: "색은 하는 중", blocked_items: { a: 1 } }));
    const said = await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "메일 계정이 없습니다", request_id: id, blocked_items: [mail, "ri_none"] }));
    expect(said).toContain("적지 않은 막힌 항목: ri_none");
    expect(row(mail).blocked).toMatchObject({ why: "메일 계정이 없습니다", by: "PM" });
    expect(row(color).blocked).toBeUndefined();
    agrees(t);
  }, SLOW);

  test("한 턴에 두 요청이 섞여도 번호를 적은 일에 적힌다", async () => {
    const { t, id, color, row } = await three(), second = await asked(t, "환불 버튼을 넣어 주세요");
    await assigned(t, { text: "다른 일부터" });
    await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "색 바꾸기", request_id: id, items: [{ item: color }] }));
    await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "환불 버튼 넣기", request_id: second.id }));
    t.runner.end(t.worker.id);
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("환불 버튼 넣기")) && !!row(color).doing, "두 지시가 들어감");
    const before = current(t, id).updatedAt;
    await Bun.sleep(5);
    await block(t, t.worker, { blocked_items: [color] });
    expect([current(t, id).stage, current(t, second.id).stage, row(color).blocked?.why, current(t, id).updatedAt > before]).toEqual(["in_progress", "in_progress", WHY, true]);
    agrees(t);
  }, SLOW);

  test("번호가 없으면 고르지 않는다: 한 봉투로 들어간 두 일은 '이 중 하나'이고, 하나를 답한 뒤 막히면 남은 하나다", async () => {
    const { t, id, color, pay, mail, row } = await three();
    await assigned(t, { text: "다른 일부터" });
    for (const [text, item] of [["색 바꾸기", color], ["결제 고치기", pay]] as const) await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text, request_id: id, items: [{ item }] }));
    await ok(t.call(t.worker, "post", { kind: "완료", title: "다른 일 끝" })); t.runner.end(t.worker.id);
    await until(() => !!row(color).doing && !!row(pay).doing, "두 지시가 들어감");
    await block(t, t.worker);
    expect([row(color).blocked, row(pay).blocked]).toEqual([undefined, undefined]);
    expect(seen(t, id).looseBlocks).toEqual([{ why: WHY, at: expect.any(String), messageId: expect.any(String), by: t.worker.name, taskIds: [color, pay] }]);
    agrees(t);
    await ok(t.call(t.worker, "post", { kind: "진행", title: "색은 바꿨습니다", results: [{ item: color, state: "done", ref: "첫 화면" }] }));
    expect(seen(t, id).looseBlocks![0]!.taskIds).toEqual([pay]);
    await block(t, t.worker, { title: "결제 권한이 없습니다" });
    expect([row(pay).blocked?.why.startsWith("결제 권한이 없습니다"), row(mail).blocked]).toEqual([true, undefined]);
    agrees(t);
  }, SLOW);

  test("엉뚱한 일을 고르지 않는다: 맡은 일을 다 답한 뒤의 막힘은 어느 일인지 모르는 줄이다", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    await ok(t.call(t.worker, "post", { kind: "진행", title: "색은 바꿨습니다", results: [{ item: color, state: "done", ref: "첫 화면" }] }));
    await block(t, t.worker);
    expect([row(pay).blocked, row(mail).blocked, row(pay).doing?.length]).toEqual([undefined, undefined, 1]);
    expect(seen(t, id).looseBlocks).toEqual([expect.objectContaining({ why: WHY })]);
    expect(seen(t, id).looseBlocks![0]!.taskIds).toBeUndefined();
    agrees(t);
  }, SLOW);

  test("남은 하나를 다른 팀장이 하는 중이면 PM 의 번호 없는 막힘을 그 일에 붙이지 않는다. 못 했다고 한 일이 있으면 그것이 막힌 일이다", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [{ item: color, state: "done", ref: "첫 화면" }, { item: mail, state: "done", ref: "보낸 편지함" }] }));
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "허락이 필요합니다", request_id: id }));
    expect([row(pay).blocked, row(pay).doing?.length, seen(t, id).looseBlocks?.length]).toEqual([undefined, 1, 1]);
    agrees(t);
    const u = await three();
    await assigned(u.t, { text: "색 바꾸기", request_id: u.id, items: [{ item: u.color }] });
    await block(u.t, u.t.worker, { results: [{ item: u.color, state: "not_done", note: "디자인 파일이 없어 못 했습니다" }] });
    expect([u.row(u.color).blocked?.why, u.row(u.pay).blocked, seen(u.t, u.id).looseBlocks]).toEqual(["디자인 파일이 없어 못 했습니다", undefined, undefined]);
    agrees(u.t);
  }, SLOW);

  test("보류한 일도 후보로 센다: 보류한 일 때문에 알린 막힘이 하고 있는 다른 일에 붙지 않는다", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [{ item: mail, state: "done", ref: "보낸 편지함" }] }));
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    hold(t, id, [color]);
    await Bun.sleep(5);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "디자인 파일이 없습니다", request_id: id }));
    expect([row(pay).blocked, row(pay).doing?.length, row(color).hold?.by, seen(t, id).looseBlocks?.length]).toEqual([undefined, 1, "owner", 1]);
    agrees(t);
  }, SLOW);

  test("팀장의 막힘을 PM 이 옮겨 알려도 줄은 하나이고, 결재의 답이 들어가면 풀린다", async () => {
    const { t, id, color, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "ask", ASK));
    await block(t, t.worker); await rest(t, t.worker);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "색을 정해야 합니다", request_id: id }));
    expect([seen(t, id).looseBlocks, row(color).blocked?.why]).toEqual([undefined, WHY]);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "색을 정해야 합니다", request_id: id, blocked_items: [color] }));
    expect(row(color).blocked).toMatchObject({ why: "색을 정해야 합니다", by: "PM" });
    agrees(t);
    await t.orch.answerDecision(t.store.listOpenDecisions(t.project.id)[0]!.id, { choice: "a" });
    await until(() => !!row(color).doing, "답을 받고 다시 시작함");
    expect(row(color).blocked).toBeUndefined();
    agrees(t);
  }, SLOW);

  test("답 칸을 비운 완료로 풀리고, 항목 없는 새 지시·다른 일만 고른 지시·다른 일만 답한 완료로는 풀리지 않는다", async () => {
    const { t, id, color, pay, mail, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await block(t, t.worker, { blocked_items: [color] });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "결제는 고쳤습니다", results: [{ item: pay, state: "done", ref: "결제 화면" }] }));
    expect(row(color).blocked).toBeDefined();
    await rest(t, t.worker);
    const reply = await assigned(t, { text: "하던 것 마저 하기", request_id: id });
    expect(reply).toContain(`막힌 항목(${color})을 이어서 시키는 것이면 items 로 고르세요`);
    await rest(t, t.worker);
    await assigned(t, { text: "메일 보내기", request_id: id, items: [{ item: mail }] });
    expect(row(color).blocked).toBeDefined();
    agrees(t);
    await rest(t, t.worker);
    // 옛 도구를 든 세션은 답할 칸이 없어 완료에 답이 비어도 받는다. 그 지시를 모두 끝냈다는 말이다.
    const u = await three();
    await assigned(u.t, { text: "색 바꾸기", request_id: u.id, items: [{ item: u.color }] });
    await block(u.t, u.t.worker);
    u.t.db.query("DELETE FROM agent_tool_shapes WHERE member_id = ?").run(u.t.worker.id);
    await ok(u.t.call(u.t.worker, "post", { kind: "완료", title: "다 했습니다" }));
    expect([u.row(u.color).state, u.row(u.color).blocked, u.row(u.color).step]).toEqual(["open", undefined, "reported"]);
    agrees(u.t);
  }, SLOW);

  test("맡긴 일이 끝나 깬 턴으로는 풀리지 않고, 다시 시작하면 풀린다", async () => {
    const { t, id, color, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    const run = t.store.listPendingExecutions().find(r => r.memberId === t.worker.id)!.runId;
    await block(t, t.worker); await rest(t, t.worker);
    t.store.enqueue({ projectId: t.project.id, memberId: t.worker.id, kind: "system", wake: true, refId: `turns:${run}`, text: "[시스템] 맡긴 일이 끝났습니다" });
    await t.orch.pump(t.worker.id);
    await until(() => !!row(color).doing, "맡긴 일의 끝으로 깸");
    expect(row(color).blocked).toBeDefined();
    expect(endBlocks(t.store, [color], new Date().toISOString())).toEqual([id]);
    expect(row(color).blocked).toBeUndefined();
  }, SLOW);

  test("PM 이 통째 항목을 나누면 막힘은 '이 중 하나'로 이어진다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE);
    await assigned(t, { text: "손보기", request_id: id });
    await block(t, t.worker);
    expect([current(t, id).stage, seen(t, id).tasks]).toEqual(["blocked", undefined]);
    await split(t, id, COLOR, PAY);
    const { tasks, looseBlocks } = seen(t, id);
    expect(looseBlocks).toEqual([expect.objectContaining({ why: WHY, taskIds: ids(tasks) })]);
    agrees(t);
  }, SLOW);
});

describe("서버가 뜰 때 적는 막힘", () => {
  const wipe = (t: Checks) => t.db.query("DELETE FROM request_marks").run();
  const marks = (t: Checks) => (t.db.query("SELECT COUNT(*) AS n FROM request_marks").get() as { n: number }).n;

  test("이 표가 없던 판에서 온 막힘이 뜰 때 들어온다. 두 번 떠도 늘지 않고 끝낸 것은 되살아나지 않는다", async () => {
    const { t, id, color, pay, other, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await block(t, t.worker); await rest(t, t.worker);
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    wipe(t);
    expect(row(color).blocked).toBeUndefined();
    fillBlocks(t.store);
    const once = marks(t);
    expect([row(color).blocked?.why, row(pay).blocked, seen(t, id).looseBlocks]).toEqual([WHY, undefined, undefined]);
    fillBlocks(t.store);
    expect(marks(t)).toBe(once);
    endBlocks(t.store, [color], new Date().toISOString());
    fillBlocks(t.store);
    expect(row(color).blocked).toBeUndefined();
  }, SLOW);

  test("결재의 답을 받아 이어 간 막힘은 적지 않고, PM 이 정한 막힘은 적는다", async () => {
    const { t, id, color, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "ask", ASK));
    await block(t, t.worker); await rest(t, t.worker);
    await t.orch.answerDecision(t.store.listOpenDecisions(t.project.id)[0]!.id, { choice: "a" });
    await until(() => !!row(color).doing, "답을 받고 다시 시작함");
    wipe(t); fillBlocks(t.store);
    expect([row(color).blocked, seen(t, id).looseBlocks]).toEqual([undefined, undefined]);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "허락이 필요합니다", request_id: id }));
    wipe(t); fillBlocks(t.store);
    expect(seen(t, id).looseBlocks).toEqual([expect.objectContaining({ why: "허락이 필요합니다", by: "PM" })]);
    agrees(t);
  }, SLOW);

  test("맡은 이·답·보류·보고한 이를 바꿔 가며 훑어도, 막힌 요청에 까닭이 보이지 않는 경우가 없다", async () => {
    for (const item of [true, false]) for (const answered of [true, false]) for (const held of [true, false]) for (const byPm of [true, false]) for (const wiped of [true, false]) {
      const { t, id, color, pay } = await three();
      await assigned(t, { text: "손보기", request_id: id, ...(item ? { items: [{ item: color }] } : {}) });
      if (answered) await ok(t.call(t.pm, "request_items", { request_id: id, settle: [{ item: pay, state: "done", ref: "결제 화면" }] }));
      if (held) hold(t, id, [color]);
      await Bun.sleep(2);
      if (byPm) await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "허락이 필요합니다", request_id: id })); else await block(t, t.worker);
      if (wiped) { wipe(t); fillBlocks(t.store); }
      expect([current(t, id).stage, [item, answered, held, byPm, wiped]]).toEqual(["blocked", [item, answered, held, byPm, wiped]]);
      agrees(t);
    }
  }, 120_000);
});

describe("적어 둔 기다림", () => {
  const until9 = () => later(20);

  test("PM 이 적어 둔 지시는 고른 일만 보류이고, 어느 일인지 모르면 보류가 아니다", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    const before = current(t, id).updatedAt;
    await Bun.sleep(5);
    await ok(t.call(t.pm, "team_assign", { member: other.handle, text: "결제 고치기", request_id: id, items: [{ item: pay }], when: { after: t.worker.name } }));
    expect(current(t, id).updatedAt > before).toBe(true);
    // 앞사람만 적었으면 서버가 정한 때(여섯 시간)는 약속한 시각이 아니다.
    expect([row(pay).hold, row(color).hold]).toEqual([{ by: "after", after: t.worker.name, since: expect.any(String) }, undefined]);
    agrees(t);
    await ok(t.call(t.pm, "team_assign", { member: other.handle, text: "나머지도 하기", request_id: id, when: { until: until9() } }));
    expect(row(mail).hold).toBeUndefined();
    // 한 사람이라도 그 일을 하고 있으면 진행 중이다.
    await ok(t.call(t.pm, "team_assign", { member: other.handle, text: "색 거들기", request_id: id, items: [{ item: color }], when: { until: until9() } }));
    expect([row(color).hold, row(color).doing?.length]).toEqual([undefined, 1]);
    agrees(t);
  }, SLOW);

  test("팀장의 기다림은 그 지시의 답 없는 일 모두이고, 30분 안에 이어 할 일은 진행 중에 둔다", async () => {
    const { t, id, color, pay, mail, row } = await three();
    const wait = async (args: Record<string, unknown>) => { await ok(t.call(t.worker, "post", { kind: "진행", title: "기다립니다", wait: { for: "심사 결과", ...args } })); };
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await wait({ until: new Date(Date.now() + 10 * MIN).toISOString() });
    await rest(t, t.worker);
    expect(row(color).hold).toBeUndefined();
    await assigned(t, { text: "하던 것 마저", request_id: id, items: [{ item: color }, { item: pay }] });
    const at = new Date(Date.now() + 2 * HOUR + 5 * MIN).toISOString();
    await wait({ until: at });
    // 아직 그 턴이 돌면 하는 중이다.
    expect([row(color).hold, row(color).doing?.length]).toEqual([undefined, 1]);
    const before = current(t, id).updatedAt;
    await Bun.sleep(5);
    await rest(t, t.worker);
    expect(current(t, id).updatedAt > before).toBe(true);
    expect([row(color).hold, row(pay).hold?.by, row(mail).hold]).toEqual([{ by: "until", text: "심사 결과", until: at, since: expect.any(String) }, "until", undefined]);
    agrees(t);
    // 때가 되면 곧 깨어날 일이라 보류가 아니다.
    skip(126);
    expect(row(color).hold).toBeUndefined();
  }, SLOW);

  test("때를 적지 않은 기다림에는 서버가 정한 때를 싣지 않고, 서버에 맡긴 일이 돌면 보류가 아니다", async () => {
    const { t, id, color, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "진행", title: "기다립니다", wait: { for: "심사 결과" } }));
    await rest(t, t.worker);
    expect(row(color).hold).toEqual({ by: "wait", text: "심사 결과", since: expect.any(String) });
    agrees(t);
    const turn = (t.db.query("SELECT run_id FROM execution_journal WHERE member_id = ?").get(t.worker.id) as { run_id: string }).run_id;
    installProgramRuns(t.store, { jobs: { pending: (id: string) => id === t.worker.id ? [{ turn }] : [] } } as unknown as ProgramRuns);
    expect(row(color).hold).toBeUndefined();
    installProgramRuns(t.store, null);
    expect(row(color).hold).toBeDefined();
  }, SLOW);

  test("대표의 답을 기다리는 일은 보류가 아니다: 팀장의 결재, 함께 기다리는 로그인 카드, PM 이 이 요청을 두고 올린 결재", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    const wait = async (member: Member) => { await ok(t.call(member, "post", { kind: "진행", title: "기다립니다", wait: { for: "대표 답", until: later(5) } })); };
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await wait(t.worker);
    await rest(t, t.worker);
    expect(row(color).hold).toBeDefined();
    const before = current(t, id).updatedAt;
    await Bun.sleep(5);
    await ok(t.call(t.worker, "ask", ASK));
    await until(() => current(t, id).updatedAt > before, "결재가 열려 요청의 바뀐 때가 오름");
    expect(row(color).hold).toBeUndefined();
    agrees(t);
    // 다른 팀장이 먼저 올린 로그인 카드를 함께 기다린다.
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    await wait(other); await rest(t, other);
    expect(row(pay).hold?.by).toBe("until");
    const card = t.store.listOpenDecisions(t.project.id)[0]!, cards = serverCards(t.store), list = cards.list.bind(cards);
    cards.list = ((kind: string, projectId: string) => kind === "site_login" ? [{ kind, state: "asked", decisionId: card.id, target: { waiting: [other.id] } }] : list(kind as "site_login", projectId)) as typeof cards.list;
    expect(row(pay).hold).toBeUndefined();
    cards.list = list;
    expect(row(pay).hold).toBeDefined();
    // PM 이 이 요청을 두고 물었다.
    await ok(t.call(t.pm, "request_items", { request_id: id, wait: [{ item: mail, for: "거래처 답" }] }));
    expect(row(mail).hold?.by).toBe("wait");
    await ok(t.call(t.pm, "ask", { ...ASK, title: "메일 문구를 정해 주세요" }));
    expect([row(mail).hold, row(pay).hold]).toEqual([undefined, undefined]);
    agrees(t);
  }, SLOW);

  test("항목에 적은 날까지 보류이고, 다음 날 틱에서 풀리며 요청의 바뀐 때가 오른다", async () => {
    const { t, id, mail, row } = await three(), own = waits(t.store), day = (n: number) => { const d = new Date(Date.now() + n * 24 * HOUR); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const before = current(t, id).updatedAt, today = day(0);
    await Bun.sleep(5);
    await ok(t.call(t.pm, "request_items", { request_id: id, wait: [{ item: mail, for: "거래처 답", until: today }] }));
    expect([row(mail).hold, current(t, id).updatedAt > before]).toEqual([{ by: "until", text: "거래처 답", until: today, since: expect.any(String) }, true]);
    agrees(t);
    await own.tick();
    const at = current(t, id).updatedAt;
    await Bun.sleep(5);
    await own.tick();
    expect(current(t, id).updatedAt).toBe(at);
    skip(24 * 60);
    await own.tick();
    expect([row(mail).hold, current(t, id).updatedAt > at]).toEqual([undefined, true]);
    agrees(t);
  }, SLOW);

  test("날짜 없이 적은 기다림은 그 일 하나를 든 턴이 시작하면 지워진다. 다른 일도 든 턴이면 그대로다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await rest(t, t.worker);
    await ok(t.call(t.pm, "request_items", { request_id: id, wait: [{ item: color, for: "거래처 답" }] }));
    expect(row(color).hold).toEqual({ by: "wait", text: "거래처 답", since: expect.any(String) });
    const run = (t.db.query("SELECT run_id FROM execution_journal WHERE member_id = ? ORDER BY rowid DESC LIMIT 1").get(t.worker.id) as { run_id: string }).run_id;
    const wake = async () => { t.store.enqueue({ projectId: t.project.id, memberId: t.worker.id, kind: "system", wake: true, refId: `turns:${run}`, text: "[시스템] 이어서 하세요" }); await t.orch.pump(t.worker.id); await until(() => t.runner.isBusy(t.worker.id), "깸"); };
    await wake();
    await until(() => !t.book.item(color)!.waitFor, "기다림이 지워짐");
    await rest(t, t.worker);
    expect(row(color).hold).toBeUndefined();
    await assigned(t, { text: "결제도 함께", request_id: id, items: [{ item: color }, { item: pay }] });
    await rest(t, t.worker);
    await ok(t.call(t.pm, "request_items", { request_id: id, wait: [{ item: color, for: "거래처 답" }] }));
    await assigned(t, { text: "하던 것 마저", request_id: id });
    expect(t.book.item(color)!.waitFor).toBe("거래처 답");
  }, SLOW);

  test("나누지 않은 요청은 요청째 보류다. 항목 검사가 꺼져 있어도 같다", async () => {
    for (const items of ["on", "off"] as const) {
      const t = await checksOn({ items }), { id } = await asked(t, "환불 버튼을 넣어 주세요"), other = await withWorker(t, "문서 정리", "docs");
      await assigned(t, { text: "버튼 넣기", request_id: id });
      await ok(t.call(t.worker, "post", { kind: "진행", title: "기다립니다", wait: { for: "심사 결과", until: later(3) } }));
      expect(seen(t, id).hold).toBeUndefined();
      const before = current(t, id).updatedAt;
      await Bun.sleep(5);
      await rest(t, t.worker);
      expect([seen(t, id).hold?.by, seen(t, id).hold?.text, seen(t, id).tasks, current(t, id).updatedAt > before]).toEqual(["until", "심사 결과", undefined, true]);
      agrees(t);
      // 끝을 보고하지 않은 다른 팀장이 있으면 보류가 아니다.
      await assigned(t, { text: "글 다듬기", request_id: id }, other);
      expect(seen(t, id).hold).toBeUndefined();
      agrees(t);
    }
  }, SLOW);
});

describe("일의 단계", () => {
  test("안 들어감, 들어감, 모두 완료 보고, 일을 고르지 않은 지시", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    expect(row(color)).toMatchObject({ step: "accepted" });
    await assigned(t, { text: "다른 일부터" });
    await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "색 바꾸기", request_id: id, items: [{ item: color }] }));
    const who = [{ id: t.worker.id, name: t.worker.name }];
    expect(row(color)).toMatchObject({ step: "assigned", members: who });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "다른 일 끝" })); t.runner.end(t.worker.id);
    await until(() => !!row(color).doing, "지시가 들어감");
    expect(row(color)).toMatchObject({ step: "in_progress", members: who });
    t.db.query("DELETE FROM agent_tool_shapes WHERE member_id = ?").run(t.worker.id);
    await ok(t.call(t.worker, "post", { kind: "완료", title: "다 했습니다" }));
    expect(row(color)).toMatchObject({ step: "reported", members: who, state: "open" });
    // 일을 고르지 않은 지시만 있으면 단계는 있지만 누구의 일인지는 말하지 않는다.
    await assigned(t, { text: "나머지 하기", request_id: id }, other);
    expect([row(pay).step, row(pay).members, row(mail).step]).toEqual(["in_progress", undefined, "in_progress"]);
    // 닫힌 팀장은 세지 않는다. 남은 것은 앞서 완료를 보고한, 일을 고르지 않은 지시뿐이다.
    await rest(t, other); await t.orch.closeMember(other.id);
    expect(row(pay).step).toBe("reported");
  }, SLOW);

  test("끝난 일에는 맡은 이와 결과와 보고 글이, 덧붙인 일에는 그 글의 때가 있다", async () => {
    const { t, id, color, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "바꿨습니다", results: [{ item: color, state: "done", ref: "첫 화면", note: "파란색으로 바꿨어요" }] }));
    const report = t.store.listMessages(t.project.id).filter(m => m.memberId === t.worker.id).at(-1)!;
    expect(row(color)).toMatchObject({ state: "done", note: "파란색으로 바꿨어요", members: [{ id: t.worker.id, name: t.worker.name }], reportMessageId: report.id, endedAt: t.book.item(color)!.at! });
    expect(row(color).step).toBeUndefined();
    const more = await amended(t, id, "약관도 다듬어 줘");
    expect(rows(t, id).at(-1)).toMatchObject({ text: "약관도 다듬어 줘", askedAt: t.store.getMessage(more.id)!.at });
    expect(row(color).askedAt).toBe(current(t, id).createdAt);
  }, SLOW);
});

describe("보류의 장부", () => {
  test("일 하나: 이유와 함께 보류로 가고, 끝내면 돌아오며 시간은 그때부터 센다", async () => {
    const { t, id, color, pay, row } = await three();
    expect([hold(t, id, [color], "명절 지나고"), hold(t, id, [color])]).toEqual([1, 0]);
    expect(row(color).hold).toEqual({ by: "owner", text: "명절 지나고", since: expect.any(String) });
    // 이유가 새로 왔으면 이유만 고친다.
    hold(t, id, [color], "새해에");
    expect([row(color).hold!.text, liveHolds(t.store, id).length, row(pay).hold, requestHeld(t.store, current(t, id))]).toEqual(["새해에", 1, undefined, false]);
    agrees(t);
    const at = new Date(Date.now() + 1000).toISOString();
    expect(endHolds(t.store, id, [color], "resume", at)).toBe(1);
    expect([row(color).hold, row(color).askedAt, row(pay).askedAt]).toEqual([undefined, at, current(t, id).createdAt]);
  }, SLOW);

  test("일을 모두 보류하면 요청째 보류이고, 뒤에 덧붙인 일은 휩쓸리지 않는다", async () => {
    const { t, id, color, pay, mail } = await three();
    hold(t, id, [color, pay, mail]);
    expect(requestHeld(t.store, current(t, id))).toBe(true);
    await amended(t, id, "약관도 다듬어 줘");
    expect(requestHeld(t.store, current(t, id))).toBe(false);
    expect(rows(t, id).map(r => r.hold?.by)).toEqual(["owner", "owner", "owner", undefined]);
    agrees(t);
    expect(endHolds(t.store, id, null, "resume", new Date().toISOString())).toBe(3);
    expect(rows(t, id).some(r => r.hold)).toBe(false);
  }, SLOW);

  test("나누지 않은 요청과 항목 검사가 꺼진 요청: 요청째 한 줄이다. 막힌 채 미루면 까닭이 함께 있고, 그 뒤 새로 막히면 막힘이다", async () => {
    for (const items of ["on", "off"] as const) {
      const t = await checksOn({ items }), { id } = await asked(t, "환불 버튼을 넣어 주세요");
      await assigned(t, { text: "버튼 넣기", request_id: id });
      await block(t, t.worker);
      agrees(t);
      await Bun.sleep(2);
      hold(t, id, items === "on" ? t.book.items(id).map(i => i.id) : [], "명절 지나고");
      expect(requestHeld(t.store, current(t, id))).toBe(true);
      expect(seen(t, id).hold).toEqual({ by: "owner", text: "명절 지나고", since: expect.any(String), blocked: { why: WHY, at: expect.any(String), messageId: current(t, id).resultMessageId!, by: t.worker.name } });
      agrees(t);
      await Bun.sleep(2);
      await block(t, t.worker, { title: "다른 까닭으로 막혔습니다" });
      expect(seen(t, id).hold).toBeUndefined();
      const at = new Date(Date.now() + 1000).toISOString();
      endHolds(t.store, id, null, "resume", at);
      expect(seen(t, id).askedAt).toBe(at);
    }
  }, SLOW);

  test("보류 뒤에 온 막힘은 막힘 절이고, 앞의 막힘은 보류에 붙는다. 보류한 채 끝나면 끝난 일이다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await block(t, t.worker, { blocked_items: [color] });
    await Bun.sleep(2);
    hold(t, id, [color, pay]);
    expect([row(color).blocked, row(color).hold?.blocked?.why, row(pay).hold?.blocked, row(pay).doing?.length]).toEqual([undefined, WHY, undefined, 1]);
    agrees(t);
    await Bun.sleep(2);
    await block(t, t.worker, { title: "결제 권한이 없습니다", blocked_items: [pay] });
    expect([row(pay).hold, row(pay).blocked?.why.startsWith("결제 권한이 없습니다")]).toEqual([undefined, true]);
    await ok(t.call(t.worker, "post", { kind: "완료", title: "색은 끝", results: [{ item: color, state: "done", ref: "첫 화면" }] }));
    expect([row(color).state, row(color).hold]).toEqual(["done", undefined]);
    agrees(t);
  }, SLOW);

  test("어느 일인지 모르는 막힘의 후보를 모두 미루면, 줄로 서지 않고 그 일들의 보류에 까닭이 붙는다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await block(t, t.worker);
    await Bun.sleep(2);
    hold(t, id, [color]);
    expect([seen(t, id).looseBlocks?.length, row(color).hold?.blocked]).toEqual([1, undefined]);
    hold(t, id, [pay]);
    expect([seen(t, id).looseBlocks, row(color).hold?.blocked?.why, row(pay).hold?.blocked?.why]).toEqual([undefined, WHY, WHY]);
    agrees(t);
  }, SLOW);

  test("시킨 말이 여럿인 글을 나누지 않은 채 미뤄도 새 일을 덧붙이면 보류한 줄이 남고, PM 이 나누면 모두 보류를 잇는다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE), whole = t.book.items(id)[0]!;
    hold(t, id, [whole.id], "명절 지나고");
    expect(seen(t, id).hold?.text).toBe("명절 지나고");
    await amended(t, id, "약관도 다듬어 줘");
    expect(rows(t, id).map(r => [r.id === whole.id, r.hold?.by])).toEqual([[true, "owner"], [false, undefined]]);
    agrees(t);
    await split(t, id, COLOR, PAY);
    const held = rows(t, id).filter(r => r.hold);
    expect(held.map(r => [r.text, r.hold!.text])).toEqual([[COLOR.text, "명절 지나고"], [PAY.text, "명절 지나고"]]);
    // 다시 시작하면 물러난 글의 줄까지 끝난다: 뒤에 나눈 조각이 보류를 되살리지 않는다.
    endHolds(t.store, id, ids(held), "resume", new Date().toISOString());
    await split(t, id, MAIL);
    expect(rows(t, id).some(r => r.hold)).toBe(false);
  }, SLOW);

  test("옛 서버로 되돌린 동안 다시 맡긴 일의 보류는 무효다. 요청째 보류도 같다", async () => {
    const { t, id, color, pay, row } = await three();
    hold(t, id, [color, pay]);
    await Bun.sleep(2);
    // 두 표를 모르는 서버는 보류를 보지 않고 맡긴다.
    const unseen = async (w: Checks, work: () => Promise<unknown>) => {
      w.db.run("UPDATE request_holds SET ended_at = 'hidden' WHERE ended_at IS NULL");
      await work();
      w.db.run("UPDATE request_holds SET ended_at = NULL WHERE ended_at = 'hidden'");
    };
    await unseen(t, () => assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }));
    expect([row(color).hold, row(pay).hold?.by, liveHolds(t.store, id).length]).toEqual([undefined, "owner", 1]);
    // 무효가 된 줄이 남아 있어도 다시 미룰 수 있다.
    await Bun.sleep(2);
    expect(hold(t, id, [color], "새해에")).toBe(1);
    expect(row(color).hold?.text).toBe("새해에");
    const off = await checksOn({ items: "off" }), one = await asked(off, "환불 버튼을 넣어 주세요");
    hold(off, one.id, []);
    expect(seen(off, one.id).hold?.by).toBe("owner");
    await Bun.sleep(2);
    await unseen(off, () => assigned(off, { text: "버튼 넣기", request_id: one.id }));
    expect([seen(off, one.id).hold, requestHeld(off.store, current(off, one.id))]).toEqual([undefined, false]);
  }, SLOW);

  test("요청째 한 줄로 미룬 뒤 일부만 풀면 나머지는 보류로 남는다", async () => {
    const { t, id, color, row } = await three();
    hold(t, id, []);
    expect(rows(t, id).every(r => r.hold)).toBe(true);
    endHolds(t.store, id, [color], "resume", new Date(Date.now() + 1000).toISOString());
    expect(rows(t, id).map(r => r.hold?.by)).toEqual([undefined, "owner", "owner"]);
    expect(row(color).hold).toBeUndefined();
    agrees(t);
  }, SLOW);

  test("끝난 요청에는 보류도 막힘도 없다. 표를 만들지 못하면 없는 것으로 본다", async () => {
    const { t, id, color, pay } = await three();
    hold(t, id, [color]);
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] });
    await block(t, t.worker);
    secretaryBook(t.store).setStage(id, "dropped");
    expect([liveHolds(t.store, id), liveBlocks(t.store, id), seen(t, id).looseBlocks]).toEqual([[], [], undefined]);
    expect(rows(t, id).some(r => r.hold || r.blocked)).toBe(false);
  }, SLOW);
});

describe("일을 빼거나 끝낸 뒤에도 남은 일의 상태가 맞다", () => {
  /** 둘을 시킨 요청과 두 팀장. */
  async function two() {
    const t = await checksOn(), { id } = await asked(t, "로그인 단추 색을 바꿔 줘. 그리고 결제 오류를 고쳐 줘", { items: [COLOR, PAY] }), [color, pay] = ids(rows(t, id)) as [string, string];
    const other = await withWorker(t, "문서 정리", "docs");
    t.book.noteToolShape(other.id, "checks1");
    return { t, id, color, pay, other, row: (item: string) => rows(t, id).find(r => r.id === item)! };
  }
  const drop = (t: Checks, id: string, ask: { quote: string }) => ok(t.call(t.pm, "request_items", { request_id: id, not_ask: [{ quote: ask.quote, note: "대표가 빼라고 함" }] }));
  const lines = (t: Checks) => t.store.getProject(t.project.id)!.secretary!.requests!.lines;

  test("막힌 일이 남고 다른 하나를 빼도 막힌 채다", async () => {
    const { t, id, color, pay, other, row } = await two();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await block(t, t.worker); await rest(t, t.worker);
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    expect(current(t, id).stage).toBe("in_progress");
    await drop(t, id, PAY);
    expect([row(color).blocked?.why, row(pay).cancelled, lines(t)]).toEqual([WHY, true, { blocked: 1, going: 0, held: 0 }]);
    agrees(t);
  }, SLOW);

  test("막힌 일을 빼면 남은 일은 진행 중이고 요청의 단계도 막힘이 아니다", async () => {
    for (const how of ["not_ask", "settle", "notify"] as const) {
      const { t, id, color, pay, other, row } = await two();
      await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
      await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
      await block(t, t.worker); await rest(t, t.worker);
      expect(current(t, id).stage).toBe("blocked");
      const settle = [{ item: color, state: "not_ask", note: "대표가 빼라고 함" }];
      if (how === "not_ask") await drop(t, id, COLOR);
      else if (how === "settle") await ok(t.call(t.pm, "request_items", { request_id: id, settle }));
      else await ok(t.call(t.pm, "owner_notify", { kind: "알림", title: "색은 뺐습니다", request_id: id, results: settle }));
      expect([how, current(t, id).stage, current(t, id).closeNote ?? null, row(pay).blocked, row(pay).doing?.length, lines(t)]).toEqual([how, "in_progress", null, undefined, 1, { blocked: 0, going: 1, held: 0 }]);
      agrees(t);
    }
  }, SLOW);

  test("하나가 끝난 뒤 남은 하나를 빼도 끝난 일은 제 줄에 있고, 요청이 끝나도 그대로다", async () => {
    const { t, id, color, pay, row } = await two();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "바꿨습니다", results: [{ item: color, state: "done", ref: "첫 화면", note: "파란색으로 바꿨어요" }] }));
    await rest(t, t.worker);
    await drop(t, id, PAY);
    expect([row(color).state, row(pay).cancelled, lines(t)?.going]).toEqual(["done", true, 0]);
    agrees(t);
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝났습니다", request_id: id }));
    expect([current(t, id).stage, ids(seen(t, id).tasks)]).toEqual(["done", [color, pay]]);
  }, SLOW);

  test("못 했다고 답한 일이 있는 막힘은 뜰 때 채워도 그 일만 막힘이다", async () => {
    const { t, id, color, pay, row } = await two();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await block(t, t.worker, { results: [{ item: color, state: "not_done", note: "디자인 파일이 없습니다" }] });
    for (const filled of [false, true]) {
      if (filled) { t.db.query("DELETE FROM request_marks").run(); fillBlocks(t.store); }
      expect([filled, row(color).blocked?.why, row(pay).blocked, seen(t, id).looseBlocks, lines(t)]).toEqual([filled, "디자인 파일이 없습니다", undefined, undefined, { blocked: 1, going: 1, held: 0 }]);
      agrees(t);
    }
  }, SLOW);

  test("미룬 일의 앞 막힘에 가려 PM 의 새 막힘이 사라지지 않는다", async () => {
    const { t, id, color, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await block(t, t.worker); await rest(t, t.worker);
    await Bun.sleep(2);
    hold(t, id, [color]);
    expect(row(color).hold?.blocked?.why).toBe(WHY);
    await Bun.sleep(2);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "결제 회사 허락이 필요합니다", request_id: id }));
    expect([seen(t, id).looseBlocks?.map(b => b.why), lines(t)]).toEqual([["결제 회사 허락이 필요합니다"], { blocked: 1, going: 2, held: 1 }]);
    agrees(t);
  }, SLOW);

  test("둘이 함께 맡은 일을 한 팀장이 못 했다고 하면 그 일이 막힘이고, 다른 팀장이 끝내도 못 한 일로 남는다", async () => {
    const { t, id, color, other, row } = await three();
    for (const to of [t.worker, other]) await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }, to);
    await block(t, t.worker, { results: [{ item: color, state: "not_done", note: "디자인 파일이 없습니다" }] });
    for (const filled of [false, true]) {
      if (filled) { t.db.query("DELETE FROM request_marks").run(); fillBlocks(t.store); }
      expect([filled, row(color).state, row(color).blocked?.why, lines(t)]).toEqual([filled, "open", WHY, { blocked: 1, going: 2, held: 0 }]);
      agrees(t);
    }
    await ok(t.call(other, "post", { kind: "완료", title: "제 쪽은 했습니다", results: [{ item: color, state: "done", ref: "첫 화면" }] }));
    expect([row(color).state, row(color).blocked?.why]).toEqual(["not_done", `${t.worker.name}: 디자인 파일이 없습니다`]);
  }, SLOW);

  test("결재의 답은 그 답으로 풀린 일의 막힘만 끝낸다: 번호로 적은 다른 일의 막힘은 남는다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await ok(t.call(t.worker, "ask", { ...ASK, title: "결제 화면 글은 어느 쪽으로 할까요?" }));
    await Bun.sleep(2);
    await block(t, t.worker, { title: "계정이 없습니다", blocked_items: [color] }); await rest(t, t.worker);
    const card = t.store.listOpenDecisions(t.project.id)[0]!;
    await t.orch.answerDecision(card.id, { choice: "a" });
    await until(() => !!row(pay).doing, "답을 받고 다시 시작함");
    expect([row(color).blocked?.why.startsWith("계정이 없습니다"), row(pay).blocked, lines(t)?.blocked]).toEqual([true, undefined, 1]);
    agrees(t);
    // 막힌 뒤에 올린 결재는 그 막힘을 풀려고 물은 것이다.
    await Bun.sleep(2);
    await ok(t.call(t.worker, "ask", ASK)); await rest(t, t.worker);
    await t.orch.answerDecision(t.store.listOpenDecisions(t.project.id)[0]!.id, { choice: "a" });
    await until(() => !row(color).blocked, "막힌 뒤에 물은 결재의 답으로 풀림");
    agrees(t);
  }, SLOW);

  test("다른 팀장의 완료나 결재 답은 이 팀장이 보고한 막힘을 지우지 않는다", async () => {
    const { t, id, color, other, row } = await three();
    for (const to of [t.worker, other]) await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }, to);
    await block(t, t.worker, { blocked_items: [color] }); await rest(t, t.worker);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "색을 정해야 합니다", request_id: id, blocked_items: [color] }));
    t.db.query("DELETE FROM agent_tool_shapes WHERE member_id = ?").run(other.id);
    await ok(t.call(other, "post", { kind: "완료", title: "제 쪽은 다 했습니다" }));
    // PM 이 옮겨 알린 것도 그대로다: 첫 팀장이 아직 막혀 있다.
    expect([row(color).blocked?.why, lines(t)?.blocked]).toEqual(["색을 정해야 합니다", 1]);
    agrees(t);
  }, SLOW);

  test("검사를 껐다 켜거나 비서 모드를 껐다 켜면 그동안 온 막힘이 들어온다", async () => {
    const { t, id, color, row } = await three();
    await t.orch.updateSettings({ checks: { items: "off" } });
    await assigned(t, { text: "색 바꾸기", request_id: id });
    await block(t, t.worker);
    expect([current(t, id).stage, seen(t, id).tasks]).toEqual(["blocked", undefined]);
    await t.orch.updateSettings({ checks: { items: "watch" } });
    expect([current(t, id).stage, seen(t, id).looseBlocks?.[0]?.why, row(color).blocked]).toEqual(["blocked", WHY, undefined]);
    agrees(t);
  }, SLOW);

  test("일을 고르지 않고 맡긴 지시의 막힘은, 이어서 시킨 지시를 끝내 요청이 '보고됨'이 되면 풀린다. 뜰 때 채워도 살아나지 않는다", async () => {
    const { t, id } = await three();
    await assigned(t, { text: "손보기", request_id: id });
    await block(t, t.worker); await rest(t, t.worker);
    expect(seen(t, id).looseBlocks).toHaveLength(1);
    await assigned(t, { text: "이렇게 이어서 하기", request_id: id });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "다 했습니다" }));
    expect(current(t, id).stage).toBe("reported");
    for (const filled of [false, true]) {
      if (filled) { t.db.query("DELETE FROM request_marks").run(); fillBlocks(t.store); }
      expect([filled, seen(t, id).looseBlocks, lines(t)?.blocked]).toEqual([filled, undefined, 0]);
      agrees(t);
    }
  }, SLOW);

  test("번호로 막힌 일은 다른 일이 끝나 요청이 '보고됨'이 돼도 막힌 채다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await block(t, t.worker); await rest(t, t.worker);
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "결제는 고쳤습니다", results: [{ item: pay, state: "done", ref: "결제 화면" }] }));
    expect(current(t, id).stage).toBe("reported");
    for (const filled of [false, true]) {
      if (filled) { t.db.query("DELETE FROM request_marks").run(); fillBlocks(t.store); }
      expect([filled, row(color).blocked?.why]).toEqual([filled, WHY]);
    }
  }, SLOW);
});
