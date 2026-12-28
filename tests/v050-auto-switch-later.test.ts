// 0.5.0 비서 AI 자동 전환, 명세 5절 나의 뒤쪽: 저절로 일어나는 일. 줄과 칸마다 시험 하나다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { asking, autoWorld, DAY, FIVE, HOUR, MINUTE, ON, returning, switched, waiting, WEEK, type AutoWorld } from "./auto-switch-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const home = (w: AutoWorld) => { expect(w.me().cli).toBe("gemini"); };
const held = (w: AutoWorld) => { home(w); expect(w.orch.apiRecovery.usageLimited(w.S)).toBe(true); };
const settings = (w: AutoWorld) => w.store.getSettings().secretaryAutoSwitch;
const sleep = async (w: AutoWorld) => { await w.orch.sleepMember(w.S, { force: true }); await w.calm(); expect(w.me().status).toBe("asleep"); };

describe("원래 AI 의 한도가 풀림", () => {
  test("묻는 중: 물음을 거두고 평소. 고른 적 없음 그대로", async () => {
    const w = await asking(); w.left("gemini", {}); await w.pass(5 * DAY);
    await until(() => w.envelope(w.m.id).length === 2, "이음"); await w.answers(); await w.is("none"); home(w); expect(w.cards()).toEqual([]); expect(settings(w)?.on ?? null).toBeNull();
  });
  test("전환 중: 새로 읽어 확인되면 원래 대화로 돌아온다. 알림은 소리 없이 하나", async () => {
    const w = await switched(), read = w.agy.reads; w.left("gemini", {}); await w.pass(4 * DAY + 2 * MINUTE); await w.is("none");
    expect(w.agy.reads).toBeGreaterThan(read); home(w); expect(w.runner.starts.at(-1)).toMatchObject({ cli: "gemini", resume: true });
    expect(w.notes().at(-1)).toEqual({ code: "returned", event: "returned", alert: "quiet", decisionId: null }); expect(w.pushes()).toEqual(["switched", "returned"]);
    const { env } = await w.talk("돌아왔네"); expect(env).toContain("전단지 봐 줘");
  });
  test("전환 중: 풀리는 때가 지나기 전에는 읽지 않는다", async () => { const w = await switched(), read = w.agy.reads; await w.pass(3 * DAY); expect(w.agy.reads).toBe(read); expect(w.shape()).toBe("switched"); });
  test("전환 중: 못 읽으면 그대로 두고 5·10·20·30분으로 늘려 다시 읽는다", async () => {
    const w = await switched(); w.agy.broken = true; w.agy.last = null; await w.pass(4 * DAY + 2 * MINUTE);
    for (const gap of [5, 10, 20, 30, 30]) { const read = w.agy.reads; expect(w.shape()).toBe("switched"); await w.pass((gap - 1) * MINUTE); expect(w.agy.reads).toBe(read); await w.pass(2 * MINUTE); expect(w.agy.reads).toBe(read + 1); }
    w.agy.broken = false; w.left("gemini", {}); await w.pass(31 * MINUTE); await w.is("none"); home(w);
  });
  test("전환 중: 새로 읽으니 아직 차 있으면 그때로 미룬다", async () => {
    const w = await switched(); w.left("gemini", { week: 0, weekIn: 6 * DAY }); await w.pass(4 * DAY + 2 * MINUTE); expect(w.shape()).toBe("switched");
    expect(Date.parse(w.view()!.resetsAt!) - w.now()).toBeGreaterThan(DAY); expect(w.codes()).toEqual(["switched_at"]);
  });
  test("돌아오는 중: 그대로", async () => { const w = await returning("owner"); w.left("gemini", {}); await w.pass(5 * DAY); expect(w.shape()).toBe("returning/owner"); await w.answers(); await w.is("none"); });
  test("기다림: 평소. 쌓인 글을 잇고 새 글은 없다", async () => {
    for (const why of ["soon", "all_limited", "unavailable", "off", "no_other", "drained", "declined"] as const) {
      const w = await waiting(why), notes = w.codes(), m = await w.orch.sendUserMessage(w.project.id, { text: "이어서 부탁해요" }); await w.calm();
      expect(w.shape()).toBe(`waiting/${why}`); w.left("gemini", {}); await w.pass(5 * DAY);
      await until(() => w.envelope(m.id).length === 1, `이음 ${why}`); await w.answers(); await w.is("none"); home(w); expect(w.codes()).toEqual(notes); expect(w.cards()).toEqual([]);
    }
    const five = await waiting("five_hour"); five.left("gemini", {}); await five.pass(4 * HOUR); if (five.runner.isBusy(five.S)) await five.answers(); await five.is("none"); home(five);
  });
});

describe("비서가 쉬게 되면 돌아온다", () => {
  test("reset 이면 평소, owner 면 declined, off 면 off(카드 없음)", async () => {
    for (const [cause, want] of [["reset", "none"], ["owner", "waiting/declined"], ["off", "waiting/off"]] as const) {
      const w = await returning(cause); expect(w.me().cli).toBe("claude"); await w.answers(); await w.is(want); home(w); expect(w.allCards()).toEqual([]); expect(w.runner.starts.at(-1)).toMatchObject({ cli: "gemini", resume: true });
    }
  });
  test("한도가 이미 풀렸으면 모두 평소다", async () => { for (const cause of ["owner", "off"] as const) { const w = await returning(cause); w.left("gemini", {}); await w.answers(); await w.is("none"); home(w); } });
  test("묻는 중·전환 중·기다림: 틱이 지나도 그대로", async () => { for (const make of [() => asking(), () => switched(), () => waiting("all_limited")]) { const w: AutoWorld = await make(), state = w.shape(), n = w.codes(); await w.pass(HOUR); await w.pass(HOUR); expect(w.shape()).toBe(state); expect(w.codes()).toEqual(n); } });
});

describe("돌아갔는데 또 막힘", () => {
  test("reset: 같은 한도로 보고 전환 중으로. 다시 옮겼다고 말하되 알리지 않는다. 다음 확인은 30분 뒤", async () => {
    const w = await switched(); w.left("gemini", {}); await w.pass(5 * DAY); await w.is("none"); const episode = w.rec()!.episode;
    w.left("gemini", { week: 0, weekIn: MINUTE }); await w.ownerHits("다시 해 볼까"); await w.is("switched");
    expect(w.view()!.episode).toBe(episode); expect(w.codes()).toEqual(["switched_at", "returned", "relapsed_at"]); expect(w.notes().at(-1)).toMatchObject({ event: "switched", alert: "none" }); expect(w.view()!.messageId).toBe(w.store.listMessages(w.project.id).filter(m => m.secretaryAi).at(-1)!.id);
    expect(w.pushes()).toEqual(["switched", "returned"]); expect(w.me().cli).toBe("claude"); expect(w.allCards()).toEqual([]);
    await w.answers(); w.left("gemini", {}); await w.pass(25 * MINUTE); expect(w.shape()).toBe("switched"); await w.pass(6 * MINUTE); await w.is("none"); expect(w.pushes()).toEqual(["switched", "returned"]);
  });
  test("owner·off: 그대로 원래 AI 에서 기다린다. 이미 풀린 줄 알고 돌아간 것도 같다", async () => {
    for (const cause of ["owner", "off"] as const) {
      const w = await returning(cause); w.left("gemini", {}); await w.answers(); await w.is("none");
      w.left("gemini", WEEK); await w.ownerHits("다시 해 볼까"); await w.is(cause === "owner" ? "waiting/declined" : "waiting/off"); held(w); expect(w.allCards()).toEqual([]);
      await w.pass(10 * MINUTE); held(w);
    }
  });
  test("묻는 중·기다림에서 이어 봤는데 또 막히면 그대로", async () => {
    for (const make of [() => asking(), () => waiting("all_limited"), () => waiting("declined")]) {
      const w: AutoWorld = await make(), state = w.shape(), n = w.codes(), m = await w.orch.sendUserMessage(w.project.id, { text: "어때?" }); await w.calm();
      w.agy.broken = true; w.agy.last = null; await w.pass(5 * DAY); await until(() => w.envelope(m.id).length === 1, "이어 봄"); w.agy.broken = false; w.left("gemini", { week: 0, weekIn: 2 * DAY }); w.left("claude", state === "waiting/all_limited" ? { week: 5 } : {});
      w.full(); await w.is(state); expect(w.codes()).toEqual(n); held(w);
    }
  });
});

describe("5시간이 풀렸는데 주간이 10% 아래", () => {
  const low = { five: 100, week: 5, weekIn: 3 * DAY };
  test("전환 중: 돌아가지 않고 주간으로. 글은 한 번이고 버튼이 그 글로 옮겨 간다", async () => {
    const w = await switched({ left: { gemini: FIVE } }), first = w.view()!.messageId; expect(w.view()!.window).toBe("five_hour");
    w.left("gemini", low); await w.pass(3 * HOUR + 2 * MINUTE); await w.is("switched");
    expect(w.view()!.window).toBe("weekly"); expect(w.view()!.messageId).not.toBe(first); expect(w.notes().at(-1)).toMatchObject({ code: "extended_at", event: "note", alert: "none" }); expect(w.pushes()).toEqual(["switched"]);
    await w.pass(HOUR); expect(w.codes()).toEqual(["switched_at", "extended_at"]);
  });
  test("돌아오는 중: reset 이면 원래 AI 가 또 막힐 때 전환 중으로, owner·off 면 그대로 돌아가 기다린다", async () => {
    const w = await returning("reset", { left: { gemini: FIVE } }); w.left("gemini", { five: 0, week: 5 }); await w.answers(); await w.is("none"); await w.ownerHits("또?"); await w.is("switched"); expect(w.codes()).toEqual(["switched_at", "returned", "relapsed_at"]);
    for (const [cause, want] of [["owner", "waiting/declined"], ["off", "waiting/off"]] as const) { const o = await returning(cause, { left: { gemini: FIVE } }); o.left("gemini", low); await o.answers(); await o.is(want); held(o); }
  });
  test("묻는 중과 기다림: 풀리는 때만 고친다", async () => {
    for (const make of [() => asking({ left: { gemini: FIVE } }), () => waiting("all_limited", { left: { gemini: FIVE, claude: { week: 5 } } }), () => waiting("five_hour")]) {
      const w: AutoWorld = await make(), state = w.shape(), n = w.codes(); w.left("gemini", low); w.agy.last = { ...w.agy.usage!, at: new Date(w.now()).toISOString() };
      await w.tick(); expect(w.shape()).toBe(state); expect(w.view()!.window).toBe("weekly"); expect(Date.parse(w.view()!.resetsAt!) - w.now()).toBeGreaterThan(2 * DAY); expect(w.codes()).toEqual(n);
      await w.pass(4 * HOUR); expect(w.shape()).toBe(state); held(w);
    }
  });
});

describe("빌린 AI 가 모자란다", () => {
  test("20% 아래: 그대로이고 소식은 알림으로, 대표 말만 받는다", async () => {
    const w = await switched(); w.left("claude", { week: 15 }); await w.tick(); expect(w.shape()).toBe("switched");
    const n = w.sent().length; await w.news("막힘", "글꼴이 없습니다"); w.orch.flushOwnerDigests(undefined, Date.now() + 200_000); await w.calm(); await Bun.sleep(50);
    expect(w.sent()).toHaveLength(n); expect(w.push.listEvents().some(e => e.kind === "report_blocked")).toBe(true); await w.talk("어디까지 했어?"); expect(w.shape()).toBe("switched");
    const r = await returning("owner"); r.left("claude", { week: 15 }); await r.tick(); expect(r.shape()).toBe("returning/owner");
  });
  test("10% 아래: 원래 AI 로 돌려놓고 기다린다. 다른 AI 로 또 옮기지 않는다", async () => {
    const w = await switched({ auto: { on: true, ais: ["gemini", "claude", "codex"] }, ready: { codex: "ready" } }); w.left("claude", { week: 5 }); await w.tick(); await w.is("waiting/drained"); held(w);
    expect(w.notes().at(-1)).toMatchObject({ code: "drained_at", event: "stuck", alert: "ring", decisionId: w.cards()[0]!.id });
    await w.orch.sendUserMessage(w.project.id, { text: "계속해 줘" }); await w.calm(); await w.pass(10 * MINUTE); expect(w.shape()).toBe("waiting/drained"); held(w);
  });
  test("한도에 걸림: 못 답한 말은 원래 AI 가 이어 받는다", async () => {
    const w = await switched({ busy: true }); w.full(); await w.is("waiting/drained"); held(w);
    w.left("gemini", {}); await w.pass(5 * DAY); await until(() => w.envelope(w.m.id).length === 3, "이음"); await w.answers(); await w.is("none");
  });
  test("돌아오는 중에 바닥나면 돌아가기를 마친다", async () => { for (const [cause, want] of [["reset", "none"], ["owner", "waiting/declined"], ["off", "waiting/off"]] as const) { const w = await returning(cause); w.full(); await w.is(want); home(w); if (cause === "reset") await until(() => w.envelope(w.m.id).length === 3, "이음"); } });
});

describe("로그인이 풀림", () => {
  test("빌릴 AI · 묻는 중: 목록에서 빼고, 없으면 카드로 기다린다", async () => {
    const w = await asking({ ready: { codex: "ready" } }), n = w.codes(); w.ready.claude = "login_needed"; await w.tick(); await w.is("asking"); expect(w.view()!.choices).toEqual(["codex"]); expect(w.cards()[0]!.options.map(o => o.k)).toEqual(["model:@codex", "model:@wait", "resume"]);
    w.ready.codex = "not_installed"; await w.tick(); await w.is("waiting/no_other"); expect(w.cards()[0]!.options.map(o => o.k)).toEqual(["resume"]); expect(w.codes()).toEqual(n);
  });
  test("빌린 AI · 전환 중: 원래 AI 로 돌아가 기다린다. 로그인하라는 카드는 없다", async () => {
    const idle = await switched(); idle.ready.claude = "login_needed"; await idle.tick(); await idle.is("waiting/unavailable"); held(idle); expect(idle.notes().at(-1)).toMatchObject({ code: "unavailable_at", event: "stuck", alert: "ring" });
    const busy = await switched({ busy: true }); busy.ready.claude = "login_needed"; busy.runner.fail(busy.S, "Not logged in · Please run /login"); await busy.is("waiting/unavailable"); held(busy);
    for (const w of [idle, busy]) expect(w.store.listDecisions(w.project.id).filter(d => d.status === "open").map(d => d.kind)).toEqual(["usage_limit"]);
    busy.left("gemini", {}); await busy.pass(5 * DAY); await until(() => busy.envelope(busy.m.id).length === 3, "이음");
  });
  test("빌린 AI · 돌아오는 중: 돌아가기를 마친다. 기다림: 그대로", async () => {
    const r = await returning("owner"); r.ready.claude = "login_needed"; r.runner.fail(r.S, "Not logged in · Please run /login"); await r.is("waiting/declined"); held(r);
    const w = await waiting("all_limited"); w.ready.claude = "login_needed"; await w.tick(); await w.is("waiting/all_limited");
  });
  test("다시 로그인하면 연결이 안 돼 기다리던 비서가 바뀐다", async () => { const w = await waiting("unavailable"); w.ready.claude = "ready"; w.orch.secretaryAiFound(); await w.is("switched"); expect(w.pushes()).toEqual(["stuck", "switched"]); });
  test("원래 AI · 묻는 중과 기다림: 평소로 두고 지금의 setup 카드", async () => {
    for (const make of [() => asking(), () => waiting("declined"), () => waiting("all_limited")]) { const w: AutoWorld = await make(); w.ready.gemini = "login_needed"; await w.tick(); await w.is("none"); home(w); expect(w.cards()).toEqual([]);
      await w.orch.sendUserMessage(w.project.id, { text: "됐어?" }); await until(() => !!w.store.requireProject(w.project.id).secretary?.setup, "setup"); }
  });
  test("원래 AI · 전환 중: 그대로. 풀려도 로그인이 없으면 계속 빌린다", async () => {
    const w = await switched(); w.ready.gemini = "login_needed"; await w.tick(); expect(w.shape()).toBe("switched"); w.left("gemini", {}); await w.pass(5 * DAY); expect(w.shape()).toBe("switched"); expect(w.me().cli).toBe("claude");
    w.ready.gemini = "ready"; await w.pass(31 * MINUTE); await w.is("none"); home(w);
  });
  test("원래 AI · 돌아오는 중: reset 이면 전환 중으로, owner·off 면 돌아가고 setup 카드", async () => {
    const r = await returning("reset"); r.ready.gemini = "login_needed"; await r.answers(); await r.is("switched"); expect(r.me().cli).toBe("claude");
    for (const cause of ["owner", "off"] as const) { const w = await returning(cause); w.ready.gemini = "login_needed"; await w.answers(); await w.is("none"); home(w); await until(() => !!w.store.requireProject(w.project.id).secretary?.setup, "setup"); }
  });
});

describe("말과 소식", () => {
  test("대표의 새 말: 묻는 중에는 쌓이고, 전환 중에는 빌린 AI 가, 돌아오는 중에는 돌아간 뒤 원래 AI 가 받는다", async () => {
    const a = await asking(), m = await a.orch.sendUserMessage(a.project.id, { text: "하나 더" }); await a.calm(); expect(a.envelope(m.id)).toHaveLength(0); expect(a.shape()).toBe("asking");
    const s = await switched(); await s.talk("하나 더"); expect(s.me().cli).toBe("claude");
    // 아직 답하기 전의 턴이면 새 말과 합치려고 지금 규칙대로 끊는다. 그 말도 원래 AI 가 받는다.
    const r = await returning("reset"), claude = r.sent().length, n = await r.orch.sendUserMessage(r.project.id, { text: "하나 더" }); await r.calm(); if (r.me().cli === "claude") await r.answers();
    await until(() => r.envelope(n.id).length === 1, "받음"); home(r); expect(r.sent().slice(0, claude).some(x => x.includes(n.id))).toBe(false); expect(r.envelope(r.m.id)).toHaveLength(3);
    for (const cause of ["owner", "off"] as const) { const o = await returning(cause), k = await o.orch.sendUserMessage(o.project.id, { text: "하나 더" }); await o.calm(); if (o.me().cli === "claude") await o.answers(); held(o); expect(o.envelope(k.id)).toHaveLength(0); }
  });
  test("대표의 새 말 · 기다림: 5분에 한 번까지 다시 판정한다. 요금제를 올렸으면 풀린다", async () => {
    const w = await waiting("all_limited"); w.left("claude", {});
    await w.orch.sendUserMessage(w.project.id, { text: "하나" }); await w.calm(); expect(w.shape()).toBe("waiting/all_limited");
    await w.pass(6 * MINUTE); await w.orch.sendUserMessage(w.project.id, { text: "둘" }); await w.is("switched");
    for (const why of ["declined", "off", "drained"] as const) { const q = await waiting(why); q.left("claude", {}); await q.pass(6 * MINUTE); await q.orch.sendUserMessage(q.project.id, { text: "하나" }); await q.calm(); expect(q.shape()).toBe(`waiting/${why}`); held(q);
      q.left("gemini", {}); await q.pass(6 * MINUTE); const m = await q.orch.sendUserMessage(q.project.id, { text: "둘" }); await until(() => q.envelope(m.id).length === 1, `요금제 ${why}`); await q.answers(); await q.is("none"); home(q); }
  });
  test("소식: 묻는 중과 기다림은 알림으로, 5시간은 알림으로 보내고 돌아와서 참고로, 주간은 비서가 전한다", async () => {
    const say = async (w: AutoWorld) => { await w.news("막힘", "글꼴이 없습니다"); w.orch.flushOwnerDigests(undefined, Date.now() + 200_000); await w.calm(); await Bun.sleep(30); }, told = (w: AutoWorld) => w.push.listEvents().some(e => e.kind === "report_blocked"), got = (w: AutoWorld) => w.sent().some(x => x.includes("글꼴이 없습니다"));
    for (const make of [() => asking(), () => waiting("all_limited"), () => switched({ left: { gemini: FIVE } })]) { const w: AutoWorld = await make(); await say(w); expect(told(w)).toBe(true); expect(got(w)).toBe(false); }
    const week = await switched(); await say(week); await until(() => got(week), "비서가 전함"); expect(week.me().cli).toBe("claude"); expect(told(week)).toBe(false);
    const r = await returning("reset"); await say(r); expect(got(r)).toBe(false); await r.answers(); await until(() => got(r), "돌아간 뒤"); home(r);
  });
});

describe("잠듦·실행 끔·보관", () => {
  test("잠듦: 묻는 중과 기다림은 그대로이고, 풀리면 쌓인 말로 깨어난다", async () => {
    for (const make of [() => asking(), () => waiting("all_limited")]) { const w: AutoWorld = await make(), state = w.shape(); await sleep(w); await w.tick(); expect(w.shape()).toBe(state); const m = await w.orch.sendUserMessage(w.project.id, { text: "일어나" }); await w.calm(); expect(w.shape()).toBe(state); w.left("gemini", {}); await w.pass(5 * DAY); await until(() => w.envelope(m.id).length === 1, "깨어남"); await w.answers(); await w.is("none"); home(w); }
  });
  test("전환 중에 잠듦: 빌린 AI 의 같은 대화로 깨어난다. 잠든 채 풀리면 깨우지 않고 돌려놓는다", async () => {
    const w = await switched(), session = w.me().sessionId; await sleep(w); expect(w.shape()).toBe("switched"); await w.talk("일어나"); expect(w.me()).toMatchObject({ cli: "claude", sessionId: session }); expect(w.shape()).toBe("switched");
    await sleep(w); const starts = w.runner.starts.length; w.left("gemini", {}); await w.pass(5 * DAY); await w.is("none"); home(w); expect(w.me().status).toBe("asleep"); expect(w.runner.starts).toHaveLength(starts); expect(w.codes().at(-1)).toBe("returned");
    const { env } = await w.talk("잘 잤어?"); expect(env).toContain("일어나"); expect(w.runner.starts.at(-1)).toMatchObject({ cli: "gemini", resume: true });
  });
  test("돌아오는 중에 잠듦: 깨우지 않고 돌려놓는다", async () => { const w = await returning("owner"), starts = w.runner.starts.length; await sleep(w); await w.tick(); await w.is("waiting/declined"); held(w); expect(w.me().status).toBe("asleep"); expect(w.runner.starts).toHaveLength(starts); });
  test("실행을 끔: 묻는 중·전환 중·기다림은 그대로, 돌아오는 중은 세션을 열지 않고 돌려놓는다. 켜면 다시 본다", async () => {
    for (const make of [() => asking(), () => switched(), () => waiting("all_limited")]) { const w: AutoWorld = await make(), state = w.shape(), n = w.codes(); await w.orch.patchProject(w.project.id, { runnerEnabled: false }); await w.pass(HOUR); expect(w.shape()).toBe(state); await w.orch.patchProject(w.project.id, { runnerEnabled: true }); await w.calm(); expect(w.shape()).toBe(state); expect(w.codes()).toEqual(n); }
    const r = await returning("owner"), starts = r.runner.starts.length; await r.orch.patchProject(r.project.id, { runnerEnabled: false }); await r.answers(); await r.is("waiting/declined"); held(r); expect(r.runner.starts).toHaveLength(starts);
  });
  test("보관: 모두 평소. 전환 중이면 말없이 원래 AI 로", async () => {
    for (const make of [() => asking(), () => switched(), () => waiting("all_limited")]) { const w: AutoWorld = await make(), n = w.codes(), p = w.pushes(); await w.orch.patchProject(w.project.id, { archived: true }); await w.is("none"); home(w); expect(w.cards()).toEqual([]); expect(w.codes()).toEqual(n); expect(w.pushes()).toEqual(p); expect(w.store.projectSummaries().find(x => x.id === w.project.id)?.secretaryAiSwitch).toBeUndefined(); }
    const r = await returning("owner"); r.runner.end(r.S); await r.orch.patchProject(r.project.id, { archived: true }).catch(() => {}); await until(() => !r.runner.isBusy(r.S), "끝"); await r.calm(); if (!r.store.requireProject(r.project.id).archived) await r.orch.patchProject(r.project.id, { archived: true }); await r.is("none"); home(r);
  });
});
