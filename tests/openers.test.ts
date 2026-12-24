// 0.4.0 아침 브리핑을 보내는 길(server/openers.ts): 틱, 혼자 가는 봉투, 말만 하는 턴, 끊긴 턴. 무엇을 고르는지는 tests/briefing.test.ts 가 본다. 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { API_RESUME_TEXT, isResumeText, LOGIN_RESUME_TEXT, USAGE_ACCOUNT_RESUME_TEXT, USAGE_RESUME_TEXT, usageModelResumeText } from "../server/api-outage.ts";
import { RESTART_RESUME_TEXT } from "../server/restart-wake.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { DAY, HOUR, helpers, MIN, world } from "./fixtures/openers.ts";
import { ownerSays, secretaryOn, until } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const TALK_ONLY = ERROR_CODES.opener_talk_only.ko;

describe("보내기", () => {
  test("때가 되면 사실을 한 번 넣고, 비서의 끝 글이 '알림' 하나로 남는다", async () => {
    const t = await world();
    t.request("예약 화면 글자 키우기", "done");
    await t.brief();
    expect(t.sent()).toHaveLength(1);
    expect(t.sent()[0]).toContain("끝난 것 1건: 「예약 화면 글자 키우기」");
    t.finish(t.secretary.id, "밤사이 예약 화면 글자를 키웠어요.");
    await t.settled();
    expect(t.says()).toMatchObject([{ kind: "알림", body: "밤사이 예약 화면 글자를 키웠어요." }]);
    expect(t.rows()).toMatchObject([{ state: "sent", messageId: t.says()[0]!.id }]);
    t.own.tick(); t.own.tick();
    await Bun.sleep(20);
    expect(t.sent()).toHaveLength(1);
  });

  test("알릴 것이 없으면 아무 말도 하지 않고 그날은 다시 보지 않는다", async () => {
    const t = await world();
    t.own.tick();
    expect(t.states()).toEqual(["empty"]);
    t.request("늦게 끝난 일", "done");
    t.own.tick();
    await Bun.sleep(20);
    expect(t.sent()).toEqual([]);
  });

  test("능력이 꺼졌거나 스위치·비서 모드·실행을 끈 프로젝트에는 줄도 전달도 없다", async () => {
    const t = await world(5, { secretaryAlways: false }), left = () => t.store.db.query("SELECT COUNT(*) n FROM secretary_openers").get() as { n: number };
    t.request("끝난 일", "done");
    t.flow(t.project.id, { briefing: false }); t.own.tick();
    t.flow(t.project.id, { briefing: true });
    t.store.patchProject(t.project.id, { runnerEnabled: false }); t.own.tick();
    t.store.patchProject(t.project.id, { runnerEnabled: true });
    await t.orch.setSecretaryMode(t.project.id, { enabled: false }); t.own.tick();
    expect(left().n).toBe(0);
    expect(t.sent()).toEqual([]);
  });

  test("비서가 일하거나 깨우는 글을 기다리면 다음 틱에 다시 본다", async () => {
    const t = await world();
    t.request("끝난 일", "done");
    await ownerSays(t, "안녕");
    t.own.tick();
    expect(t.states()).toEqual([]);
    t.finish(t.secretary.id, "안녕하세요");
    await t.settled();
    await t.brief();
    expect(t.states()).toEqual(["queued"]);
  });

  test("한 틱에 하나만, 글마다 자기 프로젝트의 일만 든다", async () => {
    const t = await world(), others = [];
    for (const name of ["둘째", "셋째"]) {
      const project = t.store.createProject({ name, cwd: t.work, runnerEnabled: true });
      await t.orch.setSecretaryMode(project.id, { enabled: true });
      // 비서 없던 프로젝트를 바꾸면 브리핑은 꺼진 채다.
      t.flow(project.id, { briefing: true });
      t.dueAgo(5, project.id);
      others.push({ project, secretary: t.store.getSecretary(project.id)! });
    }
    t.store.db.query("DELETE FROM secretary_openers").run();
    t.request("첫째의 일", "done");
    for (const { project } of others) t.request(`${project.name}의 일`, "done", Date.now(), null, project.id);
    const all = [{ project: t.project, secretary: t.secretary }, ...others], counts = () => all.map(a => t.sent(a.secretary.id).length);
    for (const [i, wanted] of [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 1, 1]].entries()) {
      t.own.tick();
      await until(() => JSON.stringify(counts()) === JSON.stringify(wanted), `${i + 1}번째 틱`);
    }
    expect(all.map(a => t.sent(a.secretary.id)[0]!.match(/「([^」]+)의 일」/)![1])).toEqual(["첫째", "둘째", "셋째"]);
  });

  test("넣는 거래가 실패하면 줄도 전달도 남지 않고 다음 틱이 다시 한다", async () => {
    const t = await world(), enqueue = t.store.enqueue.bind(t.store), warn = console.warn;
    t.request("끝난 일", "done");
    console.warn = () => {};
    t.store.enqueue = () => { throw new Error("디스크"); };
    try { t.own.tick(); } finally { t.store.enqueue = enqueue; console.warn = warn; }
    expect(t.states()).toEqual([]);
    await t.brief();
  });
});

describe("혼자 가는 봉투", () => {
  test("줄에 있는 동안 대표가 말하면 그 글이 먼저 가고 브리핑은 나중에 다시 간다", async () => {
    const t = await world();
    t.request("끝난 일", "done");
    // 펌프가 브리핑을 집기 전에 대표 글이 들어온다.
    const pump = t.port.pump;
    t.port.pump = async () => {};
    t.own.tick();
    t.port.pump = pump;
    expect(t.states()).toEqual(["queued"]);
    await ownerSays(t, "지금 어디까지 됐어?");
    expect(t.runner.textsTo(t.secretary.id).at(-1)).not.toContain("아침 브리핑");
    expect(t.states()).toEqual(["waiting"]);
    t.finish(t.secretary.id, "확인해 볼게요");
    await t.settled();
    await t.brief();
    expect(t.sent()).toHaveLength(1);
  });

  test("보내기 바로 앞에서 사실을 다시 고른다: 달라졌으면 고치고, 없어졌으면 거둔다", async () => {
    for (const gone of [false, true]) {
      const t = await world(), id = t.request("반쯤 된 일", "blocked", Date.now(), "열쇠가 없음"), pump = t.port.pump;
      t.port.pump = async () => {};
      t.own.tick();
      t.port.pump = pump;
      t.book.setStage(id, gone ? "in_progress" : "done", null, new Date().toISOString());
      await t.orch.pump(t.secretary.id);
      expect(t.states()).toEqual([gone ? "empty" : "queued"]);
      expect(t.sent()).toHaveLength(gone ? 0 : 1);
      if (!gone) { expect(t.sent()[0]).toContain("끝난 것 1건: 「반쯤 된 일」"); expect(t.sent()[0]).not.toContain("막힌 것 1건"); }
    }
  });

  test("거절돼 줄로 돌아온 전달은 거두고 새 전달로 다시 넣는다", async () => {
    const t = await world(), pump = t.port.pump;
    t.request("끝난 일", "done");
    t.port.pump = async () => {};
    t.own.tick();
    t.port.pump = pump;
    const first = t.rows()[0]!.deliveryId!;
    t.store.db.query("UPDATE deliveries SET attempts = 1 WHERE id = ?").run(first);
    expect(t.own.keep(t.store.getDelivery(first)!, [t.store.getDelivery(first)!])).toBe(false);
    expect(t.states()).toEqual(["waiting"]);
    expect(t.store.getDelivery(first)!.status).toBe("failed");
    await t.brief();
    expect(t.rows()[0]!.deliveryId).not.toBe(first);
  });

  test("줄에 있을 때 비서 모드를 끄면 전달은 사라지고 PM 에게 가지 않으며 줄은 정리된다", async () => {
    const t = await world(5, { secretaryAlways: false }), pump = t.port.pump;
    t.request("끝난 일", "done");
    t.port.pump = async () => {};
    t.own.tick();
    t.port.pump = pump;
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    t.own.tick();
    expect(t.states()).toEqual(["off"]);
    expect(t.runner.sent.some(s => s.text.includes("아침 브리핑"))).toBe(false);
  });
});

describe("말만 하는 턴", () => {
  test("post 밖의 모든 비서 도구를 막는다. 서버만 다시 떠도 실행 기록으로 가린다", async () => {
    const t = await world();
    t.request("끝난 일", "done");
    await t.brief();
    const names = listAgentTools(t.store.requireMember(t.secretary.id), t.orch).map(tool => tool.name);
    expect(names).toContain("first_talk");
    for (const name of names.filter(name => name !== "post")) expect(await t.call(t.secretary, name, {})).toEqual({ text: TALK_ONLY, isError: true });
    (t.orch as unknown as { runtimes: Map<string, { turn: unknown }> }).runtimes.get(t.secretary.id)!.turn = null;
    expect((await t.call(t.secretary, "board", {})).text).toBe(TALK_ONLY);
  });

  test("post 로 말하면 그 글이 브리핑이고, 버튼은 버리고 둘째 글은 받지 않는다", async () => {
    const t = await world();
    t.request("끝난 일", "done");
    await t.brief();
    expect((await t.call(t.secretary, "post", { kind: "완료", title: "밤사이 하나 끝났어요", body: "끝난 일이 있어요.", choices: ["좋아", "아니"] })).isError).toBeFalsy();
    expect((await t.call(t.secretary, "post", { kind: "알림", title: "하나 더 있어요" })).text).toBe(TALK_ONLY);
    t.finish(t.secretary.id, "다 전했어요. 오늘도 힘내세요.");
    await t.settled();
    expect(t.says()).toHaveLength(1);
    expect(t.says()[0]).toMatchObject({ kind: "알림", title: "밤사이 하나 끝났어요" });
    expect(t.says()[0]!.choices ?? []).toEqual([]);
    expect(t.rows()).toMatchObject([{ state: "sent", messageId: t.says()[0]!.id }]);
  });

  test("말없이 끝나거나 오류로 끝나면 silent 이고 사본도, 멈췄다는 알림도 없다", async () => {
    for (const error of [false, true]) {
      const t = await world();
      t.request("끝난 일", "done");
      await t.brief();
      const before = t.store.listMessages(t.project.id).length;
      if (error) t.finish(t.secretary.id, "", { isError: true, errorText: "알 수 없는 오류" }); else t.finish(t.secretary.id);
      await t.settled();
      t.own.tick();
      await Bun.sleep(20);
      expect(t.states()).toEqual(["silent"]);
      expect(t.sent()).toHaveLength(1);
      expect(t.store.listMessages(t.project.id)).toHaveLength(before);
    }
  });

  test("브리핑 턴 도중 대표가 말하면 멈추고 대표 글만 다시 간다. 브리핑은 비서가 쉬면 다시 간다", async () => {
    const t = await world();
    t.request("끝난 일", "done");
    await t.brief();
    await t.orch.sendUserMessage(t.project.id, { text: "급한 거 하나 있어" });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("급한 거 하나 있어")), "대표 글이 감");
    expect(t.runner.textsTo(t.secretary.id).at(-1)).not.toContain("아침 브리핑");
    expect(t.states()).toEqual(["waiting"]);
    t.finish(t.secretary.id, "네, 말씀하세요");
    await t.settled();
    await t.brief();
    t.finish(t.secretary.id, "밤사이 하나 끝났어요");
    await t.settled();
    expect(t.states()).toEqual(["sent"]);
    expect(t.says().map(m => m.body)).toEqual(["네, 말씀하세요", "밤사이 하나 끝났어요"]);
  });
});

describe("끊긴 턴", () => {
  const RESUMES = [API_RESUME_TEXT, USAGE_RESUME_TEXT, USAGE_ACCOUNT_RESUME_TEXT, LOGIN_RESUME_TEXT, RESTART_RESUME_TEXT, usageModelResumeText("opus")];
  test("이어가기 글을 모두 알아본다", () => {
    expect(RESUMES.every(isResumeText)).toBe(true);
    expect(isResumeText("[시스템] 다른 글")).toBe(false);
  });

  /** 브리핑 턴이 끝났다는 신호 없이 끊긴 것처럼 실행만 닫고, 이어가기 글을 넣는다. */
  async function cut(t: Awaited<ReturnType<typeof world>>, text: string) {
    t.store.db.query("UPDATE execution_journal SET phase = 'interrupted', result = 'interrupted', ended_at = ?, updated_at = ? WHERE member_id = ? AND phase NOT IN ('ended','interrupted')").run(new Date().toISOString(), new Date().toISOString(), t.secretary.id);
    (t.orch as unknown as { runtimes: Map<string, { turn: unknown }> }).runtimes.get(t.secretary.id)!.turn = null;
    t.runner.busy.delete(t.secretary.id);
    t.store.patchMember(t.secretary.id, { status: "idle" });
    t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", wake: true, text });
    await t.orch.pump(t.secretary.id);
    await until(() => t.runner.textsTo(t.secretary.id).at(-1)!.includes(text) && t.runner.isBusy(t.secretary.id), "이어가기를 받음");
  }

  test("어떤 까닭으로 끊겼든 이어가기는 조용히 지나가고 새 사실로 한 번 더 보낸다", async () => {
    for (const text of RESUMES) {
      const t = await world();
      t.request("끝난 일", "done");
      await t.brief();
      await cut(t, text);
      expect(t.states()).toEqual(["waiting"]);
      expect((await t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "post", { kind: "알림", title: "이어서 말할게요" })).isError).toBe(true);
      t.finish(t.secretary.id, "이어서 정리했어요");
      await t.settled();
      expect(t.says()).toEqual([]);
      t.request("그 사이 끝난 일", "done");
      await t.brief();
      expect(t.sent()).toHaveLength(2);
      expect(t.sent()[1]).toContain("그 사이 끝난 일");
      // 두 번째도 끊기면 그만둔다.
      await cut(t, text);
      expect(t.states()).toEqual(["silent"]);
      t.finish(t.secretary.id);
      await t.settled();
      t.own.tick();
      await Bun.sleep(10);
      expect(t.sent()).toHaveLength(2);
    }
  });

  test("이어가는 사이 네 시간이 지났으면 거른다", async () => {
    const t = await world(230);
    t.request("끝난 일", "done");
    await t.brief();
    await cut(t, API_RESUME_TEXT);
    t.finish(t.secretary.id);
    await t.settled();
    const real = t.own.now;
    t.own.now = () => real() + 20 * MIN;
    t.own.tick();
    expect(t.states()).toEqual(["late"]);
  });

  test("한도로 멈추면 표시가 풀린 뒤의 이어가기도 조용하고, 한도 표시가 남지 않는다", async () => {
    const t = await world();
    t.request("끝난 일", "done");
    await t.brief();
    const recovery = Reflect.get(t.orch, "apiRecovery") as { holdReason(id: string): string | null; usageLimited(id: string): boolean };
    t.finish(t.secretary.id, "", { isError: true, errorText: "You've hit your weekly limit" });
    await until(() => recovery.holdReason(t.secretary.id) === "usage_limit", "한도 표시");
    expect(t.states()).toEqual(["queued"]);
    // 붙잡힌 동안에는 틱이 줄을 건드리지 않는다.
    const real = t.own.now;
    t.own.now = () => real() + 10 * MIN;
    t.own.tick();
    expect(t.states()).toEqual(["queued"]);
    t.own.now = real;
    Object.assign(t.runner, { usageLimitSnapshot: async () => ({ menu: null, state: "idle" }) });
    const card = t.store.listOpenDecisions(t.project.id).find(d => d.kind === "usage_limit")!;
    await t.orch.answerDecision(card.id, { choice: card.options[0]!.k });
    await until(() => t.runner.textsTo(t.secretary.id).at(-1)!.includes(USAGE_RESUME_TEXT) && t.runner.isBusy(t.secretary.id), "이어가기를 받음");
    expect(t.states()).toEqual(["waiting"]);
    t.finish(t.secretary.id, "이어서 정리했어요");
    await t.settled();
    expect(recovery.usageLimited(t.secretary.id)).toBe(false);
    expect(t.says()).toEqual([]);
    await t.brief();
    expect(t.rows()).toMatchObject([{ state: "queued", facts: { tries: 1 } }]);
  });

  test("이어가기도 없이 끝난 줄은 5분 뒤 틱이 다시 넣는다", async () => {
    const t = await world(), real = t.own.now;
    t.request("끝난 일", "done");
    await t.brief();
    t.store.db.query("UPDATE execution_journal SET phase = 'interrupted', ended_at = ? WHERE member_id = ?").run(new Date().toISOString(), t.secretary.id);
    (t.orch as unknown as { runtimes: Map<string, { turn: unknown }> }).runtimes.get(t.secretary.id)!.turn = null;
    t.runner.busy.delete(t.secretary.id);
    t.store.patchMember(t.secretary.id, { status: "idle" });
    t.own.tick();
    expect(t.states()).toEqual(["queued"]);
    t.own.now = () => real() + 6 * MIN;
    t.own.tick();
    expect(t.rows()).toMatchObject([{ state: "queued", facts: { tries: 1 } }]);
    await until(() => t.sent().length === 2, "다시 받음");
  });
});

describe("처음 켠 날", () => {
  test("판을 올린 뒤 첫 틱은 이미 지난 때를 거른다", async () => {
    const t = await world();
    t.store.db.query("DELETE FROM settings WHERE key = 'openersReady'").run();
    t.request("끝난 일", "done");
    t.own.tick(); t.own.tick();
    await Bun.sleep(10);
    expect(t.states()).toEqual(["off"]);
    expect(t.sent()).toEqual([]);
  });

  test("비서 모드를 켬·보관 풂·실행 켬·시각 바꿈은 그날 바로 오지 않는다", async () => {
    const off = async (act: (t: Awaited<ReturnType<typeof world>>) => Promise<unknown>) => {
      const t = await world(5, { secretaryAlways: false });
      t.request("끝난 일", "done");
      await act(t);
      expect(t.states()).toEqual(["off"]);
      t.own.tick();
      await Bun.sleep(10);
      expect(t.sent()).toEqual([]);
    };
    await off(async t => { await t.orch.setSecretaryMode(t.project.id, { enabled: false }); await t.orch.setSecretaryMode(t.project.id, { enabled: true }); });
    await off(async t => { await t.orch.patchProject(t.project.id, { runnerEnabled: false }); await t.orch.patchProject(t.project.id, { runnerEnabled: true }); });
    await off(async t => { await t.orch.patchProject(t.project.id, { runnerEnabled: false }); await t.orch.startConductor(t.project.id); });
    await off(async t => {
      await t.orch.patchProject(t.project.id, { archived: true });
      await t.orch.patchProject(t.project.id, { archived: false, runnerEnabled: true });
    });
    await off(async t => {
      const { projectFlows } = await import("../server/project-flow.ts");
      await projectFlows(t.store).set(t.project.id, { briefingTime: new Date(Date.now() - 3 * MIN).toISOString().slice(11, 16) });
    });
  });
});

describe("치우기", () => {
  test("180일 지난 줄은 지우고, 대표가 답한 줄은 남긴다", async () => {
    const t = helpers(await secretaryOn()), old = Date.now() - 181 * DAY, answer = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: "그렇게 해 줘" });
    const add = (id: string, at: number, message: string | null) => t.store.db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, answer_message_id, created_at, updated_at) VALUES (?, ?, 'suggestion', ?, '2026-01-01', 'sent', '{}', ?, ?, ?)").run(id, t.project.id, id, message, at, at);
    add("op_old", old, null); add("op_answered", old, answer.id); add("op_new", Date.now() - 179 * DAY + HOUR, null);
    expect(t.store.pruneInternalRecords()).toMatchObject({ openers: 1, complete: true });
    expect(t.store.db.query<{ id: string }, []>("SELECT id FROM secretary_openers ORDER BY id").all().map(r => r.id)).toEqual(["op_answered", "op_new"]);
  });
});
