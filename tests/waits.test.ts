// 적어 둔 기다림: 일을 쉬게 하면서 이어서 할 지시(team_assign 의 when)나 기다리는 까닭(post 의 wait)을 적어 두면, 때가 됐을 때 서버가 그 사람을 깨운다.
// 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { ApiError } from "../server/store.ts";
import { parseUntil, Waits } from "../server/waits.ts";
import { ok, refused, requested } from "./checks-fixture.ts";
import { HOUR, later, MIN, movingClock, skip, world, type World } from "./fixtures/waits.ts";
import { until, withWorker } from "./secretary-fixture.ts";

movingClock();
const NEXT = "그림 이어 그리기";

/** 그림을 쉬게 하고 이어서 할 지시를 적어 둔다. */
async function paused(t: World, when: Record<string, unknown> = { after: "맥 시험" }, args: Record<string, unknown> = {}): Promise<string> {
  const reply = await t.give(t.painter, NEXT, { when, ...args });
  await t.rest(t.painter); await t.rest(t.pm);
  return reply;
}

describe("이어서 할 지시를 적어 둔다(team_assign 의 when)", () => {
  test("앞사람이 완료를 보고하고 2분이 지나면 지시가 한 번만 들어가고, 같은 요청에 이어진다", async () => {
    const t = await world();
    expect(await paused(t)).toContain("적어 두었습니다");
    expect(t.got(t.painter, NEXT)).toBe(0);
    await t.pass(30);
    expect(t.got(t.painter, NEXT)).toBe(0);
    await t.done(t.tester);
    await t.pass(1);
    expect(t.got(t.painter, NEXT)).toBe(0);
    await t.pass(3);
    await t.working(t.painter, NEXT);
    expect(t.runner.textsTo(t.painter.id).at(-1)).toContain("완료를 보고했습니다");
    await t.pass(20);
    expect(t.got(t.painter, NEXT)).toBe(1);
    expect(t.rows("assign").map(row => row.state)).toEqual(["done"]);
    await t.done(t.painter);
    expect(t.link(t.painter).at(-1)).toMatchObject({ reportedKind: "완료" });
  });

  test("앞사람이 그 일을 끝내고 곧바로 다른 일을 받아 계속 바빠도 풀린다", async () => {
    const t = await world();
    await paused(t);
    await requested(t, "다른 화면도 봐 주세요");
    await t.give(t.tester, "다른 시험 하나 더");
    await ok(t.post(t.tester, "완료", "앞 시험은 끝났습니다")); t.runner.end(t.tester.id);
    await t.working(t.tester, "다른 시험 하나 더");
    await t.pass(4);
    await t.working(t.painter, NEXT);
    expect(t.runner.isBusy(t.tester.id)).toBe(true);
  });

  test("앞사람이 맡긴 일이나 뒤 작업이 남아 있으면 풀리지 않는다", async () => {
    const t = await world();
    const run = t.store.listPendingExecutions().find(one => one.memberId === t.tester.id)!.runId;
    await paused(t);
    const { jobs, lingers } = t.port;
    t.port.jobs = id => id === t.tester.id ? [run] : jobs(id);
    await t.done(t.tester);
    await t.pass(30);
    expect(t.got(t.painter, NEXT)).toBe(0);
    t.port.jobs = jobs; t.port.lingers = member => member.id === t.tester.id || lingers(member);
    // 뒤 작업이 어느 일의 것인지 모르면, 끝을 보고한 일은 끝난 것으로 본다. 여기서는 보고 전이다.
    t.db.query("UPDATE owner_request_links SET reported_kind = NULL, reported_at = NULL WHERE member_id = ?").run(t.tester.id);
    await t.pass(30);
    expect(t.got(t.painter, NEXT)).toBe(0);
    t.port.lingers = lingers;
    await t.pass(4);
    await t.working(t.painter, NEXT);
  });

  const ends: [string, string, (t: World) => Promise<unknown> | unknown, number][] = [
    ["막힘을 보고했다", "막혔다고 보고했습니다", t => t.done(t.tester, "막힘"), 4],
    ["잠들었다", "잠들었습니다", async t => { await t.rest(t.tester); await t.orch.sleepMember(t.tester.id); }, 4],
    ["닫혔다", "닫혔습니다", async t => { await t.rest(t.tester); await t.orch.closeMember(t.tester.id); }, 4],
    ["보고 없이 쉰다", "보고 없이 쉬고 있습니다", t => t.rest(t.tester), 4],
    ["오류로 멈췄다", "멈춰 있습니다", async t => { await t.rest(t.tester); t.store.patchMember(t.tester.id, { status: "error" }); }, 16],
  ];
  for (const [name, said, end, minutes] of ends) test(`앞사람이 ${name}: 깨우고 어떻게 끝났는지 적는다`, async () => {
    const t = await world();
    await paused(t);
    await end(t);
    if (minutes > 10) { await t.pass(8); expect(t.got(t.painter, NEXT)).toBe(0); }
    await t.pass(minutes);
    await t.working(t.painter, NEXT);
    expect(t.runner.textsTo(t.painter.id).at(-1)).toContain(said);
  });

  test("앞사람이 결재를 기다리면 함께 기다리고, 여섯 시간이면 풀린다", async () => {
    const t = await world();
    await paused(t);
    await ok(t.call(t.tester, "ask", { title: "어느 쪽으로 할까요", detail: "둘 가운데 하나", options: [{ k: "a", label: "왼쪽" }, { k: "b", label: "오른쪽" }] }));
    await t.rest(t.tester);
    await t.pass(5 * 60);
    expect(t.got(t.painter, NEXT)).toBe(0);
    await t.pass(70);
    await t.working(t.painter, NEXT);
    expect(t.runner.textsTo(t.painter.id).at(-1)).toContain("정한 시각이 됐습니다");
  });

  test("서로를 기다리는 두 사람도 언젠가 풀린다", async () => {
    const t = await world();
    await ok(t.post(t.painter, "진행", "시험을 기다립니다", { wait: { for: "시험 결과", after: "맥 시험" } }));
    await ok(t.post(t.tester, "진행", "그림을 기다립니다", { wait: { for: "그림", after: "결제 연동" } }));
    for (const member of [t.painter, t.tester, t.pm]) await t.rest(member);
    await t.pass(5 * 60);
    expect(t.got(t.painter, "기다리던 때가 됐습니다") + t.got(t.tester, "기다리던 때가 됐습니다")).toBe(0);
    await t.pass(70);
    expect(t.got(t.painter, "기다리던 때가 됐습니다")).toBe(1);
  });

  test("쉬던 사람이 잠들었으면 다시 열려 받고, 닫혔으면 PM 이 그 지시를 받는다", async () => {
    const t = await world();
    await paused(t);
    await t.orch.sleepMember(t.painter.id);
    await t.done(t.tester); await t.rest(t.pm);
    await t.pass(4);
    await t.working(t.painter, NEXT);

    const u = await world();
    await paused(u);
    await u.orch.closeMember(u.painter.id);
    await u.pass(1);
    await until(() => u.got(u.pm, "적어 둔 지시를 넣지 못했습니다") === 1, "PM 이 받음");
    expect(u.runner.textsTo(u.pm.id).at(-1)).toContain(NEXT);
    expect(u.rows("assign").map(row => row.state)).toEqual(["handed"]);
  });

  test("요청이 취소되면 아무도 깨우지 않는다", async () => {
    const t = await world();
    await paused(t);
    const source = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: "그 그림은 취소해 줘" });
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: t.request.id, sourceMessageIds: [source.id] });
    for (const member of [t.tester, t.painter, t.pm]) await t.rest(member);
    await t.pass(8 * 60);
    expect(t.got(t.painter, NEXT)).toBe(0);
    expect(t.rows("assign").map(row => row.state)).toEqual(["cancelled"]);
  });

  test("서버를 다시 켜도 이어서 보고, 복구하는 동안에는 아무것도 하지 않는다", async () => {
    const t = await world();
    await paused(t);
    await t.done(t.tester);
    const again = new Waits(t.store); let recovering = true;
    again.zone = () => "UTC";
    again.connect({ ...t.port, paused: () => recovering });
    const walk = async (n: number) => { for (let i = 0; i < n; i++) { skip(1); await again.tick(); } };
    await walk(10);
    expect(t.got(t.painter, NEXT)).toBe(0);
    recovering = false;
    await walk(1);
    expect(t.got(t.painter, NEXT)).toBe(0);
    await walk(3);
    await t.working(t.painter, NEXT);
    expect(t.got(t.painter, NEXT)).toBe(1);
  });

  test("PM 의 지시와 팀장의 기다림이 함께 풀려도 한 번만 이어지고, 적은 때가 없는 기다림은 PM 이 정한 때를 앞지르지 않는다", async () => {
    const t = await world(), wake = "기다리던 때가 됐습니다";
    // 이름 뒤에 "팀장"을 붙여 적어도 같은 사람이다.
    await ok(t.post(t.painter, "진행", "시험이 끝나면 이어 그립니다", { wait: { for: "맥 시험 차례", after: "맥 시험 팀장" } }));
    await paused(t);
    await t.done(t.tester);
    await t.pass(4);
    await t.working(t.painter, NEXT);
    expect(t.runner.textsTo(t.painter.id).at(-1)).toContain("맥 시험 차례");
    await t.done(t.painter);
    await t.pass(30);
    expect([t.got(t.painter, NEXT), t.got(t.painter, wake)]).toEqual([1, 0]);

    const u = await world();
    await ok(u.post(u.painter, "진행", "쉬고 있겠습니다", { wait: { for: "다시 시작하라는 말" } }));
    await paused(u);
    await u.pass(170);
    expect([u.got(u.painter, NEXT), u.got(u.painter, wake)]).toEqual([0, 0]);
    await u.done(u.tester);
    await u.pass(4);
    await u.working(u.painter, NEXT);
    expect(u.rows("self").at(-1)).toMatchObject({ state: "cancelled" });
  });

  test("줄줄이 쉬게 한 일은 차례대로 이어진다: 앞사람이 적어 둔 지시를 기다리는 중이면 그 지시까지 끝나야 풀린다", async () => {
    const t = await world(), third = await withWorker(t, "소개 글", "intro");
    await paused(t);
    await t.give(third, "소개 글 다듬기", { when: { after: "결제 연동" }, request_id: t.request.id });
    await t.done(t.tester);
    await t.pass(4);
    await t.working(t.painter, NEXT);
    await t.pass(20);
    expect(t.got(third, "소개 글 다듬기")).toBe(0);
    await t.done(t.painter);
    await t.pass(4);
    await t.working(third, "소개 글 다듬기");
    expect(t.runner.textsTo(third.id).at(-1)).toContain("완료를 보고했습니다");
  });

  test("적어 둔 지시가 남은 채 그 팀장이 완료를 보고하면 PM 이 받는 보고에 그 지시가 보인다", async () => {
    const t = await world();
    await t.give(t.painter, NEXT, { when: { until: later(12) } });
    await t.done(t.painter); await t.rest(t.pm);
    expect(t.runner.textsTo(t.pm.id).findLast(text => text.includes("다 했습니다"))).toContain("적어 둔 지시가 있습니다");
  });

  test("필요 없어진 것은 withdraw 로 거둔다", async () => {
    const t = await world(), id = /wait_\w+/.exec(await t.give(t.painter, NEXT, { when: { after: "맥 시험" } }))![0];
    expect(await ok(t.call(t.pm, "withdraw", { deliveryId: id }))).toContain("거뒀습니다");
    for (const member of [t.painter, t.tester, t.pm]) await t.rest(member);
    await t.pass(10);
    expect(t.got(t.painter, NEXT)).toBe(0);
  });

  test("조건이 없거나, 이미 쉬는 사람이거나, 요청이 여럿이면 되묻는다", async () => {
    const t = await world(), when = (value: Record<string, unknown>, args: Record<string, unknown> = {}) => refused(t.call(t.pm, "team_assign", { member: t.painter.handle, text: NEXT, when: value, ...args }));
    expect(await when({})).toContain("after");
    expect(await when({ after: "없는 사람" })).toContain("없는 직원");
    expect(await when({ after: "결제 연동" })).toContain("자기 자신");
    expect(await when({ after: "맥 시험" }, { urgent: true })).toContain("함께");
    await t.rest(t.tester);
    expect(await when({ after: "맥 시험" })).toContain("이미 쉬고");
    expect(await when({ until: "99:00" })).toContain("until");
    expect(t.rows("assign")).toEqual([]);
  });

  test("요청이 여럿인 턴이면 어느 요청인지 묻고, 적은 요청에만 잇는다", async () => {
    const t = await world();
    t.runner.end(t.pm.id);
    const second = (await requested(t, "소개 글도 다듬어 주세요")).request;
    const run = t.store.listPendingExecutions().find(one => one.memberId === t.pm.id)!, asked = t.store.listDeliveries(t.project.id).find(d => d.kind === "request" && d.text.includes(t.request.id))!.id;
    t.store.saveExecutionJournal({ ...run, deliveryIds: [...run.deliveryIds, asked] });
    expect(await refused(t.call(t.pm, "team_assign", { member: t.painter.handle, text: NEXT, when: { until: later(12) } }))).toContain("request_id");
    await t.give(t.painter, NEXT, { when: { after: "맥 시험" }, request_id: t.request.id });
    await t.rest(t.painter); await t.done(t.tester);
    // 넣을 때 PM 은 다른 요청의 턴에 있다. 그 요청에 잘못 이어지지 않는다.
    await t.pass(4);
    await t.working(t.painter, NEXT);
    expect(t.link(t.painter)).toHaveLength(2);
    expect(t.requests.request(second.id)!.links).toEqual([]);
  });
});

describe("기다리는 까닭을 적는다(post 의 wait)", () => {
  const wake = "기다리던 때가 됐습니다";

  test("보고 보완으로 되묻지 않고, 때가 되면 깨우며, 깬 턴의 완료가 원래 요청에 붙는다", async () => {
    const t = await world();
    expect(await ok(t.post(t.painter, "진행", "시험이 끝나면 이어 그립니다", { wait: { for: "맥 시험 차례", after: "맥 시험" } }))).toContain("깨웁니다");
    await t.rest(t.painter); await t.rest(t.pm);
    expect(t.got(t.painter, "보고 보완")).toBe(0);
    await t.done(t.tester);
    await t.pass(4);
    await until(() => t.got(t.painter, wake) === 1, "깨움");
    expect(t.runner.textsTo(t.painter.id).at(-1)).toContain("맥 시험 차례");
    await t.done(t.painter);
    expect(t.link(t.painter)).toMatchObject([{ reportedKind: "완료" }]);
    await t.pass(30);
    expect(t.got(t.painter, wake)).toBe(1);
  });

  test("때를 적지 않으면 두 시간 뒤에 깨운다", async () => {
    const t = await world();
    await ok(t.post(t.painter, "진행", "차례를 기다립니다", { wait: { for: "앱 짓기 차례" } }));
    await t.rest(t.painter);
    await t.pass(116);
    expect(t.got(t.painter, wake)).toBe(0);
    await t.pass(8);
    await until(() => t.got(t.painter, wake) === 1, "깨움");
  });

  test("Mac 이 자는 동안 지난 때는 깬 뒤 한 번 깨운다", async () => {
    const t = await world();
    await ok(t.post(t.painter, "진행", "차례를 기다립니다", { wait: { for: "앱 짓기 차례" } }));
    await t.rest(t.painter);
    await t.pass(4); skip(9 * 60);
    await t.pass(12);
    await until(() => t.got(t.painter, wake) === 1, "깨움");
    expect(t.got(t.painter, wake)).toBe(1);
  });

  test("까닭을 적은 턴이 때를 넘겨 끝나도 깨운다", async () => {
    const t = await world();
    await ok(t.post(t.painter, "진행", "맥 시험을 기다립니다", { wait: { for: "맥 시험 차례", after: "맥 시험" } }));
    await t.done(t.tester);
    await t.pass(10);
    expect(t.rows("self").at(-1)!.met_at).not.toBeNull();
    expect(t.got(t.painter, wake)).toBe(0);
    await t.rest(t.painter);
    await t.pass(2);
    await until(() => t.got(t.painter, wake) === 1, "깨움");
  });

  test("거듭 기다리면 간격이 늘고, 여러 번 뒤의 완료도 처음 요청에 붙는다", async () => {
    const t = await world(), hours: number[] = [];
    for (let i = 0; i < 9; i++) {
      await ok(t.post(t.painter, "진행", `차례를 기다립니다 ${i}`, { wait: { for: "앱 짓기 차례" } }));
      const row = t.rows("self").at(-1)!;
      hours.push((Number(row.until_at) - Number(row.created_at)) / HOUR);
      await t.rest(t.painter); await t.rest(t.pm);
      skip(hours.at(-1)! * 60 + 1);
      await t.own.tick();
      await until(() => t.runner.isBusy(t.painter.id) && t.got(t.painter, wake) === i + 1, `깨움 ${i}`);
    }
    expect(hours).toEqual([2, 4, 8, 8, 8, 8, 8, 8, 8]);
    await t.done(t.painter);
    expect(t.link(t.painter)).toMatchObject([{ reportedKind: "완료" }]);
  });

  test("먼저 완료하거나 스스로 다시 움직였으면 깨우지 않고, 다시 적으면 갈음한다", async () => {
    const t = await world(), wait = { for: "앱 짓기 차례" };
    await ok(t.post(t.painter, "진행", "차례를 기다립니다", { wait }));
    await ok(t.post(t.painter, "진행", "더 기다립니다", { wait: { for: "다른 차례" } }));
    expect(t.rows("self").map(row => [row.state, row.reason])).toEqual([["cancelled", "앱 짓기 차례"], ["waiting", "다른 차례"]]);
    await t.done(t.painter);
    expect(t.rows("self").at(-1)).toMatchObject({ state: "cancelled" });

    // 조건이 찼을 때 이미 스스로 깨어 일하는 중이었다(뒤 작업이 끝나 저절로 돈 턴).
    await ok(t.post(t.tester, "진행", "차례를 기다립니다", { wait }));
    await t.rest(t.tester);
    await t.pass(116);
    t.runner.busy.add(t.tester.id);
    await t.pass(12);
    t.runner.end(t.tester.id);
    await t.pass(8);
    expect(t.got(t.tester, wake)).toBe(0);
    expect(t.rows("self").at(-1)).toMatchObject({ state: "cancelled" });
  });

  test("기다리는 까닭 없이 진행만 남기면 도구 답이 알려 주고, 완료에는 적지 못한다", async () => {
    const t = await world();
    expect(await ok(t.post(t.painter, "진행", "반쯤 그렸습니다"))).toContain("wait 를 넣어");
    expect(await ok(t.post(t.painter, "진행", "기다립니다", { wait: { for: "차례" } }))).not.toContain("wait 를 넣어");
    expect(await refused(t.post(t.painter, "완료", "끝", { wait: { for: "차례" } }))).toContain("진행");
    expect(await refused(t.post(t.painter, "진행", "기다립니다", { wait: {} }))).toContain("for");
  });

  test("명부에서 누가 무엇을 언제까지 기다리는지 보인다", async () => {
    const t = await world();
    await ok(t.post(t.painter, "진행", "기다립니다", { wait: { for: "앱 짓기 차례", after: "맥 시험" } }));
    expect(t.orch.roster(t.project.id).find(m => m.handle === t.painter.handle)?.waiting).toContain("앱 짓기 차례");
    expect(t.orch.roster(t.project.id).find(m => m.handle === t.tester.handle)).not.toHaveProperty("waiting");
  });
});

describe("시각을 읽는다", () => {
  const now = Date.parse("2026-12-30T21:00:00Z"), at = (text: string, zone = "UTC") => new Date(parseUntil(text, now, zone)).toISOString();
  test("다음 그 시각이다. 자정을 넘으면 내일이다", () => {
    expect(at("21:30")).toBe("2026-12-30T21:30:00.000Z");
    expect(at("02:10")).toBe("2026-12-31T02:10:00.000Z");
    expect(at("9:05", "UTC")).toBe("2026-12-31T09:05:00.000Z");
    expect(at("07:00", "Asia/Seoul")).toBe("2026-12-30T22:00:00.000Z");
    expect(at("2026-12-31T09:00")).toBe("2026-12-31T09:00:00.000Z");
    expect(at("2026-12-31T09:00:00+09:00")).toBe("2026-12-31T00:00:00.000Z");
  });
  test("방금 지난 시각, 지난 날짜, 너무 먼 날짜, 읽을 수 없는 글은 거절한다", () => {
    for (const bad of ["20:55", "16:00", "2026-12-30T20:00", "2027-01-20T09:00", "두 시간 뒤", "24:10", ""]) expect(() => at(bad)).toThrow(ApiError);
    expect(HOUR).toBe(60 * MIN);
  });
});
