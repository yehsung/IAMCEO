// 0.5.0 비서 AI 자동 전환이 멈추거나 헛도는 때: 사용량 읽기와 CLI 의 말이 다를 때, 못 연 AI, 끝내기 결과를 놓친 때, 풀리는 때가 지난 한도.
// 지키는 것: 막힌 AI 를 쉼 없이 부르지 않고, 대표의 말이 갇히지 않고, 대화의 마지막 전환 글이 지금 답하는 AI 와 같다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { CliProvider } from "../shared/types.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { asking, autoWorld, crash, DAY, HOUR, MINUTE, ON, switched, waiting, WEEK, type AutoWorld } from "./auto-switch-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const FREE = {};
/** 그 AI 는 글을 받을 때마다 한도로 거절한다. 사용량 읽기가 무엇이라고 하든. */
function wall(w: AutoWorld, cli: CliProvider = "gemini", text?: () => string) {
  const send = w.runner.send.bind(w.runner);
  let shut = true, hits = 0;
  w.runner.send = async (m, body) => {
    const done = await send(m, body);
    if (shut && m.id === w.S && w.me().cli === cli) { hits++; setTimeout(() => { if (w.me().cli === cli && w.runner.isBusy(w.S)) { if (text) w.runner.fail(w.S, text()); else w.full(); } }, 8); }
    return done;
  };
  return { hits: () => hits, open: () => { shut = false; } };
}
const say = (w: AutoWorld, text: string) => w.orch.sendUserMessage(w.project.id, { text });
const settle = async (w: AutoWorld, ms = 300) => { await Bun.sleep(ms); await w.calm(); };
/** 대화의 마지막 전환 글이 말하는 AI 와 지금 답하는 AI 가 같다. */
const agree = (w: AutoWorld) => {
  const last = w.store.listMessages(w.project.id).filter(m => m.secretaryAi && ["switched", "returned"].includes(m.secretaryAi.event)).at(-1)!.secretaryAi!;
  expect(last.event === "switched" ? last.to! : last.from).toBe(w.me().cli);
};
const bodies = (w: AutoWorld) => w.store.listMessages(w.project.id).filter(m => m.secretaryAi).map(m => m.body);
/** 이 Mac 의 시각으로 '3:41am' 꼴. */
const clock = (at: number) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();

describe("읽기는 남았다는데 CLI 가 거절한다", () => {
  test("0.5.0 이 남긴 five_hour 에서 대표가 말하면 한 번만 이어 보고 다른 AI 로 답한다", async () => {
    const w = await waiting("off"); w.set(ON); w.auto.book.put(w.project.id, { ...w.rec()!, why: "five_hour" }); w.left("gemini", FREE); const blocked = wall(w), m = await say(w, "어디까지 했어?");
    await until(() => w.me().cli === "claude" && w.envelope(m.id).length > 0, "빌린 AI 가 받음"); await settle(w);
    expect(blocked.hits()).toBeLessThanOrEqual(1); await w.answers(); expect(w.shape()).toBe("switched");
  });
  test("soon·all_limited 에서 저절로 이어 볼 때 되풀이하지 않는다", async () => {
    for (const why of ["soon", "all_limited"] as const) {
      const w = await waiting(why); w.left("gemini", FREE); if (why === "all_limited") w.left("claude", { week: 0 }); const blocked = wall(w);
      await w.pass(5 * DAY); await settle(w, 600); expect(blocked.hits()).toBeLessThanOrEqual(2);
      const n = blocked.hits(); for (let i = 0; i < 6; i++) { await w.pass(MINUTE); await settle(w, 30); } expect(blocked.hits() - n).toBeLessThanOrEqual(1);
    }
  });
  test("다른 AI 가 없는 판정이어도 대표가 말할 때마다 한 번을 넘지 않고, 간격이 늘어난다", async () => {
    const w = await waiting("all_limited"); w.left("gemini", FREE); w.left("claude", { week: 0 }); const blocked = wall(w);
    const each: number[] = [];
    for (let i = 0; i < 6; i++) { await w.pass(6 * MINUTE); const n = blocked.hits(); await say(w, `또 물어요 ${i}`); await settle(w, 80); each.push(blocked.hits() - n); }
    expect(Math.max(...each)).toBeLessThanOrEqual(1); expect(each.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3);
    // 진짜 풀리면 쌓인 말을 잇는다.
    blocked.open(); await w.pass(5 * DAY); await until(() => w.runner.isBusy(w.S), "이음"); await w.answers(); await w.is("none");
  });
});

describe("대표의 말이 갇히지 않는다", () => {
  test("판정한 지 5분 안에 온 말도 5분이 되면 본다", async () => {
    const w = await waiting("all_limited"); await w.pass(MINUTE); w.left("claude", FREE); const m = await say(w, "하나만 물을게요"); await w.calm(); expect(w.shape()).toBe("waiting/all_limited");
    await w.pass(5 * MINUTE); await w.is("switched"); await until(() => w.envelope(m.id).length > 0, "받음"); expect(w.me().cli).toBe("claude");
  });
  test("빌릴 AI 의 한도가 풀리는 때에 다시 본다. 대표가 더 말하지 않아도 된다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: WEEK, claude: { five: 0, fiveIn: 90 * MINUTE } } }), m = await w.ownerHits(); await w.is("waiting/all_limited");
    await w.pass(HOUR); expect(w.shape()).toBe("waiting/all_limited"); await w.pass(32 * MINUTE); await w.is("switched"); await until(() => w.envelope(m.id).length === 2, "받음");
  });
  test("다른 AI 가 한 번 못 떠도 간격을 늘려 다시 연다. 로그인을 확인하라고 하지 않는다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }), start = w.runner.start.bind(w.runner); let up = false, tries = 0;
    w.runner.start = async (m, o) => { if (m.cli === "claude" && m.id === w.S) { tries++; if (!up) throw new CoreError("invalid", "뜨지 않음"); } return start(m, o); };
    const m = await w.ownerHits(); await w.is("waiting/unavailable"); expect(bodies(w).join()).not.toContain("로그인"); const n = w.codes().length;
    const seen = [tries]; for (const gap of [6, 6, 6, 6, 11, 21]) { await w.pass(gap * MINUTE); await w.is("waiting/unavailable"); seen.push(tries); }
    expect(seen.at(-1)!).toBeGreaterThanOrEqual(3); expect(seen.at(-1)!).toBeLessThanOrEqual(5); expect(w.codes()).toHaveLength(n);
    up = true; await w.pass(HOUR); await w.is("switched"); await until(() => w.envelope(m.id).length >= 2, "받음"); await w.answers();
  });
  test("로그인이 풀린 것이면 로그인을 확인해 달라고 한다", async () => { const w = await waiting("unavailable"); expect(bodies(w).at(-1)).toContain("로그인을 확인해 주세요"); });
  test("허락한 AI 가 둘이면 못 뜬 것 다음 것으로 바로 간다", async () => {
    const w = await autoWorld({ auto: { on: true, ais: ["gemini", "claude", "codex"] }, ready: { codex: "ready" }, left: { gemini: WEEK } }); w.dead("claude");
    const m = await w.ownerHits(); await w.is("switched"); expect(w.view()!.to).toBe("codex"); await until(() => w.envelope(m.id).length >= 2, "받음");
  });
  test("빌린 세션을 끝낸 결과를 놓쳐도, 돌아온 비서가 기다리던 말에 답한다", async () => {
    const w = await switched({ busy: true }), stop = w.runner.stop.bind(w.runner); let lost = true;
    w.runner.stop = async m => { await stop(m); if (lost && m.id === w.S) { lost = false; throw new CoreError("unavailable", "대답이 없음", true); } };
    w.left("gemini", FREE); w.runner.fail(w.S, "Not logged in · Please run /login"); await until(() => !lost, "끝냄"); await settle(w, 60);
    await (w.orch as unknown as { recoverStops(): Promise<void> }).recoverStops(); await w.calm(); expect(w.me().status).toBe("asleep");
    await w.pass(2 * MINUTE); await until(() => w.me().cli === "gemini" && w.runner.isBusy(w.S), "원래 AI 가 받음"); await w.answers(); await w.is("none");
    expect(w.store.replyOf(w.m.id)?.state).toBe("replied"); agree(w);
  });
  test("돌아가야 하는데 Claude 의 뒤 작업이 남았으면 간격을 늘리고, 기다리는 말은 빌린 AI 가 먼저 답한다", async () => {
    const w = await switched(), orch = w.orch as unknown as { claudeLingering(m: { id: string }): boolean }, inner = w.orch as unknown as { secretarySwitch: { to: Function } };
    let left = true, tries = 0; const was = orch.claudeLingering.bind(orch), to = inner.secretarySwitch.to.bind(inner.secretarySwitch);
    orch.claudeLingering = m => left && m.id === w.S && w.me().cli === "claude" || was(m); inner.secretarySwitch.to = (...a: unknown[]) => { tries++; return to(...a); };
    w.left("gemini", FREE); await w.pass(5 * DAY); await w.is("returning/reset"); await Bun.sleep(4_000); expect(tries).toBeLessThanOrEqual(4);
    const m = await say(w, "급한 거 하나만요"); await settle(w, 60); expect(w.envelope(m.id)).toHaveLength(0);
    await w.pass(3 * MINUTE); await until(() => w.envelope(m.id).length === 1, "빌린 AI 가 받음"); expect(w.me().cli).toBe("claude"); await w.answers("네, 바로 볼게요");
    expect(w.shape()).toBe("returning/reset"); left = false; await w.pass(2 * MINUTE); await w.is("none"); expect(w.me().cli).toBe("gemini"); agree(w);
  });
  test("빌린 AI 의 모델이 거절되면 원래 AI 로 돌아가 기다린다", async () => {
    const w = await switched(), m = await w.hears("이것도 봐 줘");
    w.runner.fail(w.S, "There's an issue with the selected model (claude-x). It may not exist or you may not have access to it. Run /model to pick a different model."); await settle(w);
    for (let i = 0; i < 3 && w.runner.isBusy(w.S) && w.me().cli === "claude"; i++) { w.runner.fail(w.S, "There's an issue with the selected model (claude-x). It may not exist or you may not have access to it. Run /model to pick a different model."); await settle(w); }
    await w.pass(MINUTE); expect(w.me().cli === "claude" && w.me().status === "error").toBe(false); void m;
  });
});

describe("돌아왔다가 또 막히기를 되풀이한다", () => {
  test("간격이 늘어나고, 마지막 전환 글이 늘 지금 답하는 AI 와 같다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FREE } }); wall(w); await say(w, "전단지 봐 줘"); await w.is("switched"); await until(() => w.runner.isBusy(w.S), "받음"); await w.answers(); agree(w);
    const gaps: number[] = [];
    for (let round = 0; round < 4; round++) {
      let gone = 0; while (w.shape() === "switched" && gone < 2 * DAY) { await w.pass(10 * MINUTE); gone += 10; if (gone > 2_000) break; }
      gaps.push(gone); await w.is("none"); expect(w.me().cli).toBe("gemini"); agree(w);
      await say(w, `다시 물어요 ${round}`); await w.is("switched"); await until(() => w.runner.isBusy(w.S), "받음"); await w.answers(); agree(w);
    }
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]!).toBeGreaterThan(gaps[i - 1]! * 1.4 - (i === 1 ? 60 : 0));
    expect(w.pushes()).toEqual(["switched", "returned"]); expect(new Set(w.store.listMessages(w.project.id).flatMap(m => m.secretaryAi?.episode ?? [])).size).toBe(1);
  });
  test("돌아온 뒤 한참 지나 첫 말에서 또 막혀도 같은 한도다. 한 번 답한 뒤면 새 한도다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FREE } }), blocked = wall(w); await say(w, "전단지 봐 줘"); await w.is("switched"); await until(() => w.runner.isBusy(w.S), "받음"); await w.answers();
    const episode = w.view()!.episode; await w.pass(62 * MINUTE); await w.is("none"); await w.pass(5 * HOUR); await say(w, "이제 돼요?"); await w.is("switched"); expect(w.view()!.episode).toBe(episode); agree(w);
    blocked.open(); await until(() => w.runner.isBusy(w.S), "받음"); await w.answers(); await w.pass(3 * HOUR); await w.is("none"); await w.talk("됐네요"); await w.calm(); await w.pass(5 * HOUR);
    await w.ownerHits("그리고요"); await w.is("switched"); expect(w.view()!.episode).not.toBe(episode);
  });
});

describe("풀리는 때가 지난 한도", () => {
  test("방금 지난 시각만 적힌 글을 내일로 읽지 않는다. 한 번 해 보고 막히면 때를 모르는 것으로 본다", async () => {
    const w = await autoWorld({ cli: "claude", auto: ON }), text = () => `You've hit your limit · resets ${clock(Date.now() - 2 * MINUTE)}`, blocked = wall(w, "claude", text);
    const m = await say(w, "전단지 봐 줘"); await w.is("waiting/soon"); expect(w.view()!.window).not.toBe("weekly"); expect(w.view()!.resetsAt).toBeNull(); expect(bodies(w)).toEqual([]);
    await w.pass(2 * MINUTE); await w.is("switched"); expect(blocked.hits()).toBe(2); expect(w.view()).toMatchObject({ to: "gemini", resetsAt: null }); expect(w.codes()).toEqual(["switched"]); await until(() => w.envelope(m.id).length === 3, "받음");
  });
  test("날짜가 있는 지난 시각도 한 번 해 본 뒤 옮긴다", async () => {
    const past = new Date(Date.now() - 3 * MINUTE), day = past.toLocaleDateString("en-US", { month: "short", day: "numeric" }), text = () => `You've hit your weekly limit · resets ${day} at ${clock(past.getTime())}`;
    const w = await autoWorld({ cli: "claude", auto: ON }), blocked = wall(w, "claude", text), m = await say(w, "전단지 봐 줘");
    for (let i = 0; i < 3 && w.shape() !== "switched"; i++) { await w.pass(2 * MINUTE); await settle(w, 60); }
    await w.is("switched"); expect(blocked.hits()).toBeLessThanOrEqual(2); expect(w.view()!.resetsAt).toBeNull(); expect(w.codes()).toEqual(["switched"]); await until(() => w.envelope(m.id).length >= 2, "받음");
  });
});

test("실행을 끈 프로젝트에 남은 옛 한도에 새 한도를 합치지 않는다: 알림이 간다", async () => {
  const w = await waiting("all_limited"), old = w.rec()!.episode; await w.orch.patchProject(w.project.id, { runnerEnabled: false }); await w.pass(25 * DAY); expect(w.rec()!.episode).toBe(old);
  w.left("claude", FREE); w.left("gemini", { week: 0, weekIn: 3 * DAY }); const other = await w.another("새 전단"); await other.hits(); await w.is("switched", other.project.id);
  expect(w.view(other.project.id)!.episode).not.toBe(old); expect(w.pushes()).toContain("switched");
});

test("돌아갔다가 다시 옮긴 뒤의 '돌아가기'도 먹는다", async () => {
  const w = await switched(); await w.press("return"); await w.is("waiting/declined"); await w.switchOn({ on: false }); await w.is("waiting/off"); await w.switchOn({ on: true, ais: ["gemini", "claude"] }); await say(w, "이어서요"); await w.is("switched");
  await until(() => w.runner.isBusy(w.S), "받음"); await w.answers(); await w.press("return"); await w.is("waiting/declined"); expect(w.me().cli).toBe("gemini");
});

test("다시 물었을 때의 '기다리기'도 먹는다", async () => {
  const w = await asking({ ready: { claude: "ready", codex: "ready" }, auto: { on: true, ais: ["gemini"] } }); await w.press("wait"); await w.is("waiting/declined");
  await w.switchOn({ on: false }); await w.is("waiting/off"); await w.switchOn({ on: true, ais: ["gemini"] }); await w.is("asking"); await w.press("wait"); await w.is("waiting/declined");
});

test("다른 AI 를 여는 도중에 프로젝트 설정을 저장해도 그대로 바뀐다", async () => {
  const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }), start = w.runner.start.bind(w.runner); let open!: () => void, opening = false; const gate = new Promise<void>(done => { open = done; });
  w.runner.start = async (m, o) => { if (m.id === w.S && m.cli === "claude") { opening = true; await gate; } return start(m, o); };
  const m = await w.ownerHits(); await until(() => opening, "여는 중"); const saved = w.orch.setSecretaryMode(w.project.id, { enabled: true, cli: "gemini" }).then(() => "ok", e => (e as { code?: string }).code ?? "error");
  await Bun.sleep(50); open(); expect(await saved).toBe("ok"); await w.is("switched"); expect(w.me().cli).toBe("claude"); await until(() => w.envelope(m.id).length === 2, "받음"); expect(w.store.requireProject(w.project.id).secretary?.cli).toBe("gemini");
});

test("준비 상태를 모르는 채로 있어도 틱마다 계정을 다시 읽지 않는다", async () => {
  const w = await switched(); let reads = 0; w.ready.gemini = "unknown"; w.ready.claude = "unknown"; w.orch.secretaryAiKnown = () => "login_needed"; w.orch.secretaryAiState = async cli => { reads++; return w.ready[cli]; };
  for (let i = 0; i < 6; i++) await w.pass(30_000); expect(reads).toBeLessThanOrEqual(2); expect(w.shape()).toBe("switched");
});

test("다시 켠 서버도 5분을 채우면 대표의 말을 본다", async () => {
  const w = await waiting("all_limited"); await w.pass(MINUTE); await say(w, "하나만 물을게요"); await w.calm(); w.left("claude", FREE); await w.pass(4 * MINUTE + 30_000 - 1); const r = await crash(w); await w.pass(MINUTE); await r.tick(); await r.is("switched"); await r.stop();
});

test("서버가 꺼진 뒤에는, 다시 열려고 미뤄 둔 일이 닫힌 DB 를 읽지 않는다", async () => {
  const w = await autoWorld(), next = await crash(w); next.store.patchMember(w.S, { status: "blocked", blockedReason: "status_unknown", sessionId: "s-1" });
  const errors: unknown[] = [], warn = console.warn, seen = (error: unknown) => { errors.push(error); }; process.on("unhandledRejection", seen); console.warn = (...a: unknown[]) => { if (String(a[0]).includes("다시 열지 못했습니다")) errors.push(a); };
  try {
    // 다시 연 서버가 준비되자마자 꺼진다: 미뤄 둔 일은 DB 가 닫힌 뒤에 돈다.
    const inner = next.orch as unknown as { retryStartNotReady(m: unknown): boolean; closed: boolean }; expect(inner.retryStartNotReady(next.store.requireMember(w.S))).toBe(true);
    inner.closed = true; next.store.db.close(); await Bun.sleep(30); expect(errors).toEqual([]);
  } finally { process.off("unhandledRejection", seen); console.warn = warn; await next.orch.shutdown().catch(() => {}); }
});

test("두 AI 가 모두 막혔는데 읽기만 넉넉하면, 번갈아 부르지 않고 기다린다", async () => {
  const w = await autoWorld({ auto: ON }), home = wall(w, "gemini"), away = wall(w, "claude"), m = await say(w, "전단지 봐 줘");
  await settle(w, 800); await w.is("waiting/all_limited"); expect(home.hits()).toBeLessThanOrEqual(2); expect(away.hits()).toBe(1); expect(w.me().cli).toBe("gemini");
  const n = home.hits() + away.hits(); for (let i = 0; i < 12; i++) { await w.pass(HOUR); await settle(w, 40); } expect(home.hits() + away.hits() - n).toBeLessThanOrEqual(12);
  home.open(); away.open(); await w.pass(DAY); await until(() => w.runner.isBusy(w.S), "이음"); await w.answers(); expect(w.store.replyOf(m.id)?.state).toBe("replied");
});

test("답하는 중에 계정 기록만 풀린 것으로 보이면, 그 턴이 마친 답을 다시 시키지 않는다", async () => {
  const w = await switched({ busy: true }); w.ready.claude = "login_needed"; await w.tick(); await w.answers(); await w.is("waiting/unavailable");
  expect(w.store.replyOf(w.m.id)?.state).toBe("replied"); expect(w.store.listPending(w.S).filter(d => d.wake)).toEqual([]); expect(w.envelope(w.m.id)).toHaveLength(2);
});

test("대표가 돌아가라고 했거나 스위치를 껐으면, 뒤 작업이 남아도 2분 뒤에는 돌아가고 그 AI 에 새 말을 넣지 않는다", async () => {
  for (const cause of ["owner", "off"] as const) {
    const w = await switched(), orch = w.orch as unknown as { claudeLingering(m: { id: string }): boolean }, was = orch.claudeLingering.bind(orch);
    orch.claudeLingering = m => m.id === w.S && w.me().cli === "claude" || was(m);
    if (cause === "owner") await w.press("return"); else await w.switchOn({ on: false });
    await w.is(`returning/${cause}`); const m = await say(w, "이것도요"); await settle(w, 60); await w.pass(MINUTE); expect(w.shape()).toBe(`returning/${cause}`);
    await w.pass(2 * MINUTE); await w.is(cause === "owner" ? "waiting/declined" : "waiting/off"); expect(w.me().cli).toBe("gemini"); expect(w.envelope(m.id)).toHaveLength(0);
    w.left("gemini", FREE); await w.pass(5 * DAY); await until(() => w.envelope(m.id).length === 1, "원래 AI 가 받음"); expect(w.me().cli).toBe("gemini");
  }
});

test("다른 AI 가 뜨지 않아 기다리는 동안 요금제를 올리면, 대표가 말할 때 원래 AI 가 바로 답한다", async () => {
  const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }); w.dead("claude"); await w.ownerHits(); await w.is("waiting/unavailable");
  w.left("gemini", FREE); await w.pass(4 * MINUTE + 30_000); const m = await say(w, "이제 되나요?"); await w.calm(); await w.pass(31_000);
  await until(() => w.envelope(m.id).length === 1, "원래 AI 가 받음"); expect(w.me().cli).toBe("gemini"); await w.answers(); await w.is("none");
});
