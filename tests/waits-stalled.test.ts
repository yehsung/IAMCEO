// 잊힌 일: 끝났다는 보고도 기다리는 까닭도 없이 두 시간을 쉰 팀장. PM 에게 한 번 알리고, 그대로면 비서가 대표에게 한 줄로 말한다.
// 일하는 중이거나 기다릴 까닭이 있는 사람에게는 알리지 않는 것이 먼저다. 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { serverCards } from "../server/server-cards.ts";
import { waitsReady } from "../server/waits.ts";
import { agentApi, ok } from "./checks-fixture.ts";
import { HOUR, later, MIN, movingClock, world, type World } from "./fixtures/waits.ts";
import { until } from "./secretary-fixture.ts";

movingClock();
const STUCK = "멈춘 일 ";
const stuck = (t: World) => t.got(t.pm, STUCK);
/** 대표에게 옮길 멈춘 일의 줄(말없이 끝난 PM 턴의 다른 알림은 세지 않는다). */
const alerts = (t: World) => t.db.query("SELECT text, request_id FROM owner_digest_items WHERE kind = 'member_alert' AND text LIKE '%째 멈춰 있습니다%' ORDER BY rowid").all() as { text: string; request_id: string | null }[];

/** 그림을 글로만 쉬게 했다. 기다리는 칸은 비어 있다. */
async function onlyWords(t: World): Promise<void> {
  await ok(t.post(t.painter, "진행", "그림을 쉬고 맥 시험이 끝나기를 기다립니다"));
  await t.rest(t.painter);
}

describe("겪은 일 그대로", () => {
  test("글로만 쉬게 했으면 앞 시험이 끝나도 아무도 시작시키지 않고, 두 시간이 지나면 PM 이 한 번 안다", async () => {
    const t = await world();
    await ok(t.call(t.pm, "team_assign", { member: t.painter.handle, text: "메모리가 모자라니 그림을 쉰다. 다시 시작할 차례는 맥 시험 담당이 알려 준다" }));
    await onlyWords(t); await t.rest(t.pm);
    // PM 은 그 사이 다른 일로 여러 번 깬다. 그것이 시계를 되돌리지 않는다.
    for (let i = 0; i < 4; i++) {
      await t.pass(24);
      t.store.enqueue({ projectId: t.project.id, memberId: t.pm.id, kind: "report", text: `다른 일의 소식 ${i}`, wake: true });
      await t.orch.pump(t.pm.id); await t.rest(t.pm);
    }
    await t.done(t.tester); await t.rest(t.pm);
    await t.pass(16);
    expect(stuck(t)).toBe(0);
    await t.pass(12);
    await until(() => stuck(t) === 1, "PM 이 앎");
    const told = t.runner.textsTo(t.pm.id).at(-1)!;
    expect(told).toContain(`${STUCK}1건`);
    expect(told).toContain(t.painter.name);
    expect(told).toContain(`#${t.request.id}`);
    // PM 이 다시 맡기면 끝난다.
    await t.give(t.painter, "그림 이어 그리기"); await t.working(t.painter, "그림 이어 그리기");
    await t.rest(t.pm);
    await t.pass(60);
    expect(stuck(t)).toBe(1);
    expect(alerts(t)).toEqual([]);
  });

  test("이어서 할 지시를 함께 적었으면 앞 시험이 끝나고 저절로 이어진다", async () => {
    const t = await world();
    await ok(t.call(t.pm, "team_assign", { member: t.painter.handle, text: "메모리가 모자라니 그림을 쉰다" }));
    await t.give(t.painter, "그림 이어 그리기", { when: { after: "맥 시험" } });
    await onlyWords(t); await t.rest(t.pm);
    // 앞 시험이 두 시간 넘게 걸려도 기다리는 까닭이 적혀 있으니 PM 을 깨우지 않는다.
    await t.pass(150);
    expect([stuck(t), t.got(t.painter, "그림 이어 그리기")]).toEqual([0, 0]);
    await t.done(t.tester); await t.rest(t.pm);
    await t.pass(4);
    await t.working(t.painter, "그림 이어 그리기");
    await t.done(t.painter); await t.rest(t.pm);
    expect(t.link(t.painter).at(-1)).toMatchObject({ reportedKind: "완료" });
    await t.pass(150);
    expect(stuck(t)).toBe(0);
  });
});

describe("알리지 않는 때", () => {
  const reasons: [string, (t: World) => Promise<unknown> | unknown][] = [
    ["일하는 중이다", t => { const { busy } = t.port; t.port.busy = member => member.id === t.painter.id || busy(member); }],
    ["보고 보완을 받은 뒤에도 뒤 작업이 돌고 있다", t => { t.port.lingers = member => member.id === t.painter.id; }],
    ["서버에 맡긴 일이 줄에 서 있거나 돌고 있다", t => { t.port.jobs = id => id === t.painter.id ? [null] : []; }],
    ["한도로 멈춰 있다", t => { t.port.held = member => member.id === t.painter.id; }],
    ["오류로 멈춰 있다", t => { t.store.patchMember(t.painter.id, { status: "error" }); }],
    ["깨우는 글이 보류돼 기다린다", t => { t.db.query("UPDATE deliveries SET status = 'held' WHERE id = ?").run(t.store.enqueue({ projectId: t.project.id, memberId: t.painter.id, kind: "system", text: "보류", wake: true }).id); }],
    ["결재를 올리고 기다린다", t => { t.store.createDecision({ projectId: t.project.id, memberId: t.painter.id, who: t.painter.name, title: "고를 것", detail: "둘 가운데", options: [{ k: "a", label: "왼쪽" }, { k: "b", label: "오른쪽" }], rec: null }); }],
    ["기다리는 까닭을 적었다", t => ok(t.post(t.painter, "진행", "기다립니다", { wait: { for: "차례", until: later(12) } }))],
    ["그 요청이 막힘으로 남아 있다", t => { t.requests.setStage(t.request.id, "blocked", "까닭"); }],
    ["그 요청이 끝났다", t => { t.requests.setStage(t.request.id, "done", null); }],
    ["프로젝트의 실행이 꺼졌다", t => { t.store.patchProject(t.project.id, { runnerEnabled: false }); }],
    ["잠들어 있다", t => t.orch.sleepMember(t.painter.id)],
  ];
  for (const [name, hold] of reasons) test(name, async () => {
    const t = await world();
    await t.done(t.tester);
    await onlyWords(t); await t.rest(t.pm);
    await hold(t);
    await t.rest(t.pm);
    await t.pass(130);
    expect(stuck(t)).toBe(0);
    expect(t.rows("stuck")).toEqual([]);
  });

  test("wait 칸을 받지 못한 옛 세션이면 묻지 않고, 도구를 새로 받아 간 뒤의 턴부터 본다", async () => {
    const t = await world(), api = await agentApi(t);
    t.db.query("DELETE FROM member_wait_tools").run();
    await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
    await t.pass(130);
    expect(stuck(t)).toBe(0);
    await api.tools(t.painter);
    await t.pass(130);
    expect(stuck(t)).toBe(0);
    t.runner.busy.add(t.painter.id); t.runner.end(t.painter.id);
    await t.pass(130);
    await until(() => stuck(t) === 1, "PM 이 앎");
  });

  test("다른 팀장이 올린 로그인 카드를 함께 기다린다", async () => {
    const t = await world();
    await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
    const card = serverCards(t.store).ask({ kind: "github_connect", target: { memberId: t.tester.id, waiting: [t.painter.id] },
      decision: { projectId: t.project.id, memberId: t.tester.id, who: t.tester.name, title: "연결", detail: "", options: [{ k: "done", label: "연결" }, { k: "skip", label: "안 함" }] } });
    await t.pass(200);
    expect(stuck(t)).toBe(0);
    expect(t.store.getDecision(card.id)?.status).toBe("open");
  });

  test("항목에 적은 날까지는 기다리고, 그날이 지난 뒤부터 센다", async () => {
    const t = await world();
    await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
    const day = new Date().toISOString().slice(0, 10), left = (Date.parse(`${day}T00:00:00Z`) + 24 * HOUR - Date.now()) / MIN;
    t.db.query(`INSERT INTO request_items (id, project_id, request_id, n, source_kind, source_id, source_hash, text, state, wait_for, wait_until, created_at, updated_at) VALUES ('it_1', ?, ?, 1, 'message', 'msg_1', 'x', '그림', 'open', '정한 날', ?, ?, ?)`).run(t.project.id, t.request.id, day, new Date().toISOString(), new Date().toISOString());
    await t.pass(Math.max(1, left - 8));
    expect(stuck(t)).toBe(0);
    await t.pass(100);
    expect(stuck(t)).toBe(0);
    await t.pass(40);
    await until(() => stuck(t) === 1, "PM 이 앎");
  });

  test("스스로 깬 턴이 조금 전에 끝났으면 그때부터 다시 센다", async () => {
    const t = await world();
    await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
    await t.pass(100);
    t.runner.busy.add(t.painter.id); t.runner.end(t.painter.id);
    await t.pass(60);
    expect(stuck(t)).toBe(0);
    await t.pass(70);
    await until(() => stuck(t) === 1, "PM 이 앎");
  });

  test("대표의 답을 기다린 동안은 세지 않고, 답이 온 뒤 잊히면 다시 알린다", async () => {
    const t = await world();
    await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
    const asked = t.store.createDecision({ projectId: t.project.id, memberId: t.painter.id, who: t.painter.name, title: "고를 것", detail: "둘 가운데", options: [{ k: "a", label: "왼쪽" }, { k: "b", label: "오른쪽" }], rec: null });
    await t.pass(200);
    t.db.query("UPDATE decisions SET status = 'answered', answered_at = ? WHERE id = ?").run(new Date().toISOString(), asked.id);
    await t.pass(110);
    expect(stuck(t)).toBe(0);
    await t.pass(20);
    await until(() => stuck(t) === 1, "PM 이 앎");
    await t.rest(t.pm);
  });

  test("완료나 막힘을 이미 보고했으면 묻지 않는다", async () => {
    const t = await world();
    await t.done(t.painter); await t.done(t.tester, "막힘"); await t.rest(t.pm);
    t.requests.setStage(t.request.id, "in_progress");
    await t.pass(200);
    expect(stuck(t)).toBe(0);
  });

  test("기능이 꺼진 서버에서는 도구에도 칸이 없고 표도 보지 않는다", async () => {
    const t = await world(), before = { ...waitsReady };
    try {
      Object.assign(waitsReady, { saved: false, stalled: false });
      const tools = await t.orch.listAgentTools(t.pm);
      expect(JSON.stringify(tools.find(tool => tool.name === "team_assign"))).not.toContain("\"when\"");
      expect((await t.call(t.pm, "team_assign", { member: t.painter.handle, text: "이어 그리기", when: { until: later(12) } })).isError).toBe(true);
      expect(await ok(t.post(t.painter, "진행", "기다립니다", { wait: { for: "차례" } }))).not.toContain("wait");
      await t.rest(t.painter); await t.rest(t.pm);
      await t.pass(200);
      expect(stuck(t)).toBe(0);
    } finally { Object.assign(waitsReady, before); }
  });
});

describe("알린 뒤", () => {
  test("여럿이면 한 글에 모으고, PM 이 그대로 두면 30분 뒤 비서 소식에 한 줄만 얹는다", async () => {
    const t = await world();
    await onlyWords(t);
    await ok(t.post(t.tester, "진행", "잠시 쉽니다")); await t.rest(t.tester); await t.rest(t.pm);
    await t.pass(130);
    await until(() => stuck(t) === 1, "PM 이 앎");
    expect(t.runner.textsTo(t.pm.id).at(-1)).toContain(`${STUCK}2건`);
    // PM 의 턴이 도는 동안에는 기다린다.
    await t.pass(40);
    expect(alerts(t)).toEqual([]);
    await t.rest(t.pm);
    await t.pass(24);
    expect(alerts(t)).toEqual([]);
    await t.pass(12);
    expect(alerts(t)).toHaveLength(1);
    expect(alerts(t)[0]).toMatchObject({ request_id: t.request.id });
    expect(alerts(t)[0]!.text).toContain("PM에게 알렸지만");
    await t.pass(200);
    expect([stuck(t), alerts(t).length]).toEqual([1, 1]);
  });

  test("한 프로젝트에 30분에 한 번을 넘지 않는다", async () => {
    const t = await world();
    await onlyWords(t); await t.rest(t.pm);
    await t.pass(12);
    await ok(t.post(t.tester, "진행", "잠시 쉽니다")); await t.rest(t.tester); await t.rest(t.pm);
    await t.pass(112);
    await until(() => stuck(t) === 1, "첫 사람");
    await t.rest(t.pm);
    await t.pass(16);
    expect(stuck(t)).toBe(1);
    await t.pass(20);
    await until(() => stuck(t) === 2, "다음 사람");
    expect(t.runner.textsTo(t.pm.id).at(-1)).toContain(t.tester.name);
    expect(t.runner.textsTo(t.pm.id).at(-1)).not.toContain(t.painter.name);
  });

  test("같은 요청에서 다시 멈추면 네 시간 뒤에 알리고, PM 이 한도로 멈춰 있으면 풀린 뒤에 알린다", async () => {
    const t = await world();
    await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
    const { held } = t.port;
    t.port.held = member => member.id === t.pm.id || held(member);
    await t.pass(150);
    expect(t.rows("stuck")).toEqual([]);
    t.port.held = held;
    await t.pass(2);
    await until(() => stuck(t) === 1, "PM 이 앎");
    expect(t.runner.textsTo(t.pm.id).at(-1)).toContain("그림을 쉬고 맥 시험이");
    await t.give(t.painter, "지금 어디까지 했는지 알려 주기"); await t.working(t.painter, "지금 어디까지"); await t.rest(t.pm);
    await onlyWords(t); await t.rest(t.pm);
    await t.pass(220);
    expect(stuck(t)).toBe(1);
    await t.pass(30);
    await until(() => stuck(t) === 2, "다시 앎");
  });

  test("PM 이 다시 볼 때를 정하거나 막힘을 남기면 대표에게까지 가지 않는다", async () => {
    for (const act of [
      (t: World) => t.give(t.painter, "그림 이어 그리기", { when: { until: later(12) }, request_id: t.request.id }),
      (t: World) => ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "그림이 막혔습니다", request_id: t.request.id })),
    ]) {
      const t = await world();
        await t.done(t.tester); await onlyWords(t); await t.rest(t.pm);
      await t.pass(130);
      await until(() => stuck(t) === 1, "PM 이 앎");
      await act(t);
      await t.rest(t.pm);
      await t.pass(60);
      expect(alerts(t)).toEqual([]);
    }
  });
});
