// 0.5.0 비서 AI 자동 전환, 명세 5절 가: 평소에 한도가 찼을 때. 칸마다 시험 하나다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { autoWorld, FIVE, HOUR, MINUTE, ON, WEEK } from "./auto-switch-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const OFF = { on: false, ais: [] }, NEVER = { on: null, ais: [] };

describe("가. 끔, 다른 AI 없음", () => {
  for (const [who, hit] of [["대표 말", "ownerHits"], ["소식", "newsHits"]] as const) {
    test(`끔 · ${who}: 지금처럼 카드로 기다린다`, async () => {
      const w = await autoWorld({ auto: OFF, left: { gemini: WEEK } });
      await w[hit](); await w.is("waiting/off");
      expect(w.cards()).toHaveLength(1); expect(w.cards()[0]!.options.map(o => o.k)).toEqual(["resume"]);
      expect(w.view()).toMatchObject({ from: "gemini", to: null, decisionId: w.cards()[0]!.id, messageId: null });
      expect(w.notes()).toEqual([]); expect(w.me().cli).toBe("gemini");
    });
    for (const auto of [NEVER, ON]) test(`다른 AI 없음(${auto.on ? "켬" : "고른 적 없음"}) · ${who}: 카드 그대로이고 새 글이 없다`, async () => {
      const w = await autoWorld({ auto: { on: auto.on, ais: auto.on ? ["gemini"] : [] }, ready: { claude: "not_installed" }, left: { gemini: WEEK } });
      await w[hit](); await w.is("waiting/no_other");
      expect(w.cards()).toHaveLength(1); expect(w.notes()).toEqual([]); expect(w.pushes()).toEqual([]);
    });
  }
});

describe("가. 고른 적 없음", () => {
  for (const [who, hit] of [["대표 말", "ownerHits"], ["소식", "newsHits"]] as const) {
    test(`넉넉한 다른 AI 가 있으면 묻는다 · ${who}`, async () => {
      const w = await autoWorld({ left: { gemini: WEEK }, ready: { codex: "ready" } });
      await w[hit](); await w.is("asking");
      const [card] = w.cards();
      expect(w.view()).toMatchObject({ state: "asking", choices: ["claude", "codex"], decisionId: card!.id, window: "weekly", to: null });
      expect(card!.options.map(o => o.k)).toEqual(["model:@claude", "model:@codex", "model:@wait", "resume"]);
      expect(w.notes()).toEqual([{ code: "ask_many_at", event: "ask", alert: "ring", decisionId: card!.id }]);
      expect(w.view()!.messageId).toBe(w.store.listMessages(w.project.id).find(m => m.secretaryAi)!.id);
      expect(w.pushes()).toEqual(["ask"]); expect(w.me().cli).toBe("gemini");
    });
    test(`다른 AI 가 모두 20% 아래면 묻지 않는다 · ${who}`, async () => {
      const w = await autoWorld({ left: { gemini: WEEK, claude: { week: 15 } } });
      await w[hit](); await w.is("waiting/all_limited");
      expect(w.notes()).toMatchObject([{ code: "all_limited_at", event: "stuck", alert: "ring", decisionId: w.cards()[0]!.id }]); expect(w.pushes()).toEqual(["stuck"]);
    });
  }
});

describe("가. 20분 안에 풀림", () => {
  for (const auto of [NEVER, ON]) {
    const name = auto.on ? "켬" : "고른 적 없음", left = { gemini: { five: 0, fiveIn: 15 * MINUTE } };
    test(`${name} · 대표 말: 한 줄만 남기고 기다린다`, async () => {
      const w = await autoWorld({ auto, left });
      await w.ownerHits(); await w.is("waiting/soon");
      expect(w.notes()).toEqual([{ code: "soon", event: "note", alert: "none", decisionId: null }]); expect(w.allCards()).toEqual([]);
    });
    test(`${name} · 소식: 글도 카드도 없다. 대표가 말하면 그때 한 줄`, async () => {
      const w = await autoWorld({ auto, left });
      await w.newsHits(); await w.is("waiting/soon");
      expect(w.notes()).toEqual([]); expect(w.allCards()).toEqual([]);
      await w.orch.sendUserMessage(w.project.id, { text: "됐어?" }); await until(() => w.notes().length === 1, "한 줄"); await w.is("waiting/soon");
      expect(w.codes()).toEqual(["soon"]);
    });
  }
});

describe("가. 켬", () => {
  test("5시간 · 대표 말: 바로 바꾼다. 글이 답보다 먼저이고 카드가 없다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FIVE } });
    const m = await w.ownerHits(); await w.is("switched");
    expect(w.me().cli).toBe("claude"); expect(w.allCards()).toEqual([]);
    expect(w.view()).toMatchObject({ from: "gemini", to: "claude", window: "five_hour" });
    expect(w.notes()).toEqual([{ code: "switched_at", event: "switched", alert: "ring", decisionId: null }]); expect(w.pushes()).toEqual(["switched"]);
    await until(() => w.envelope(m.id).length === 2, "새 AI 가 받음");
    expect(w.store.replyOf(m.id)?.state).not.toBe("replied");
    await w.answers();
    const mine = w.store.listMessages(w.project.id).filter(x => !x.mine && x.memberId === w.S);
    expect(mine.map(x => !!x.secretaryAi)).toEqual([true, false]);
    expect(w.envelope(m.id)).toHaveLength(2); expect(w.store.replyOf(m.id)?.state).toBe("replied");
    expect(w.store.requireProject(w.project.id).secretary?.cli).toBe("gemini");
  });
  test("5시간 · 소식: 옮기지 않고 서버가 알린다. 대표가 말하면 그때 바꾸고 대표 말만 전한다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FIVE } });
    await w.newsHits("표지 글꼴이 없습니다", "막힘"); await w.is("waiting/five_hour");
    expect(w.notes()).toEqual([]); expect(w.allCards()).toEqual([]);
    expect(w.push.listEvents().some(e => e.kind === "report_blocked")).toBe(true);
    const m = await w.orch.sendUserMessage(w.project.id, { text: "표지 어때?" });
    await w.is("switched"); await until(() => w.envelope(m.id).length === 1, "받음");
    expect(w.me().cli).toBe("claude"); expect(w.codes()).toEqual(["switched_at"]);
  });
  for (const [what, left] of [["주간", WEEK], ["주간이 10% 아래인 채 5시간", { five: 0, week: 6 }]] as const)
    for (const [who, hit] of [["대표 말", "ownerHits"], ["소식", "newsHits"]] as const) test(`${what} · ${who}: 바꾼다`, async () => {
      const w = await autoWorld({ auto: ON, left: { gemini: left } });
      await w[hit](); await w.is("switched");
      expect(w.view()).toMatchObject({ window: "weekly", to: "claude" }); expect(w.codes()).toEqual(["switched_at"]); expect(w.allCards()).toEqual([]);
      // 며칠을 빌리므로 끊긴 소식도 빌린 AI 가 전한다.
      if (hit === "newsHits") await until(() => w.runner.isBusy(w.S) && w.sent().at(-1)!.includes("표지를 고쳤습니다"), "소식을 다시 받음");
    });
  for (const [who, hit] of [["대표 말", "ownerHits"], ["소식", "newsHits"]] as const) {
    test(`허락한 AI 가 모두 20% 아래 · ${who}`, async () => {
      const w = await autoWorld({ auto: ON, left: { gemini: WEEK, claude: { five: 10 } } });
      await w[hit](); await w.is("waiting/all_limited");
      expect(w.notes()).toMatchObject([{ code: "all_limited_at", event: "stuck" }]); expect(w.cards()).toHaveLength(1); expect(w.me().cli).toBe("gemini");
    });
    for (const state of ["login_needed", "not_installed"] as const) test(`허락한 AI 가 ${state} · ${who}`, async () => {
      const w = await autoWorld({ auto: { on: true, ais: ["gemini", "codex"] }, left: { gemini: WEEK }, ready: { claude: "not_installed", codex: state } });
      await w[hit](); await w.is("waiting/unavailable");
      expect(w.notes()).toMatchObject([{ code: "unavailable_at", event: "stuck", alert: "ring", decisionId: w.cards()[0]!.id }]);
    });
    test(`허락한 AI 가 뜨지 않음 · ${who}`, async () => {
      const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }); w.dead("claude");
      await w[hit](); await w.is("waiting/unavailable");
      expect(w.me().cli).toBe("gemini"); expect(w.codes()).toEqual(["unavailable_at"]); expect(w.orch.apiRecovery.usageLimited(w.S)).toBe(true); expect(w.pushes()).toEqual(["stuck"]);
    });
    test(`허락 밖의 AI 만 됨 · ${who}: 그 AI 만 묻는다`, async () => {
      const w = await autoWorld({ auto: ON, left: { gemini: WEEK }, ready: { claude: "login_needed", codex: "ready" } });
      await w[hit](); await w.is("asking");
      expect(w.view()!.choices).toEqual(["codex"]); expect(w.codes()).toEqual(["ask_at"]);
      expect(w.store.getSettings().secretaryAutoSwitch).toEqual(ON);
    });
  }
  test("빌릴 AI 의 남은 양을 모르면 대표 말에만 쓴다", async () => {
    for (const [hit, want] of [["newsHits", "waiting/five_hour"], ["ownerHits", "switched"]] as const) {
      const w = await autoWorld({ auto: ON, left: { gemini: WEEK } });
      w.store.db.run("DELETE FROM usage_limits");
      await w[hit](); await w.is(want);
    }
  });
  test("같은 AI 의 다른 모델로 갈 수 있는 한도도 똑같이 다른 AI 로 간다", async () => {
    const w = await autoWorld({ cli: "claude", auto: ON, left: { claude: { week: 40 } } });
    await w.hears("전단지 봐 줘"); w.runner.fail(w.S, "You've hit your weekly limit for Opus"); await w.is("switched");
    expect(w.me().cli).toBe("gemini");
  });
  test("Claude 를 쓰던 비서는 Gemini 로, Codex 를 쓰던 비서도 Gemini 부터 간다", async () => {
    for (const cli of ["claude", "codex"] as const) {
      const w = await autoWorld({ cli, auto: { on: true, ais: ["gemini", "claude", "codex"] }, ready: { codex: "ready" }, left: { [cli]: { week: 0, weekIn: 30 * HOUR } } });
      await w.ownerHits(); await w.is("switched"); expect(w.me().cli).toBe("gemini");
    }
  });
});
