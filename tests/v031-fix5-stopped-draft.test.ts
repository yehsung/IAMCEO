/**
 * 0.3.1 4차 실제 Gemini 확인(12-21 A-s2)에서 본 새 문제 1: 서버가 생각 중인 Claude PM 의 턴을 급한 취소로 멈추자 Claude 2.1.353 이 그 입력을
 * 입력칸에 되살렸고(`❯ [Pasted text #7 +6 lines]`), 서버는 그 글을 사람 글로 보고 넣지 않아 PM 전달이 17분 넘게 막혔다.
 * 고침: 서버가 멈춘 턴의 입력이 그대로(또는 그 글을 접은 붙여넣기 자리표시로) 되살아났을 때만 ctrl+c 한 번으로 지우고 기다리던 전달을 넣는다.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { inputText } from "../server/runner/claude-screen.ts";
import { stoppedDraftMatches } from "../server/runner/core.ts";
import { coreSetup, type CoreEnv, type CoreSetupOptions, type FakeCoreCall } from "./fixtures/core-harness.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
async function setup(opts: CoreSetupOptions = {}): Promise<CoreEnv> {
  const t = await coreSetup({ ...opts, runnerDeps: { backgroundNoticeMs: 0, ...opts.runnerDeps } });
  cleanups.push(() => t.close());
  return t;
}
const codes = (t: CoreEnv, id: string) => t.store.listActivity(id, 500).map(a => a.textCode).filter(Boolean);
const clearOnKey = (t: CoreEnv, id: string) => t.core.onKeys((_terminal, pressed) => { if (pressed.includes("ctrl+c")) t.core.setDraft(id, ""); });
const turnWith = async (t: CoreEnv, id: string, text: string) => { await t.waitFor(text, () => t.core.turns(id).some(turn => turn.prompt.includes(text))); return t.core.turns(id).find(turn => turn.prompt.includes(text))!.prompt; };
const breaks = (text: string) => (text.match(/\r\n|\r|\n/g) ?? []).length;

/** 둘째 일을 받으면 끝내지 않고 working 으로 둔다. '중단'(Esc)을 받으면 Claude 2.1.353 처럼 그 턴의 입력을 입력칸에 되돌린다(restore 가 정한 글). */
async function thinkingClaude(t: CoreEnv, restore: (sent: string) => string | null, opts: { late?: boolean; stop?: boolean } = {}) {
  const m = await t.orch.createMember(t.project.id, { name: "자료 정리" });
  await t.orch.assign(t.project.id, m.handle, { text: "첫 일 @fake:post=첫일끝" });
  await t.idle(m.id);
  await t.waitFor("세션 기록", () => !!t.member(m.id).sessionId);
  let sent = "";
  t.core.intercept((call: FakeCoreCall) => {
    const terminal = t.core.terminalOf(m.id)!;
    if (call.params.terminal !== terminal.address) return undefined;
    if (call.method === "terminal.send" && String(call.params.text).includes("오래 생각할 일") && !sent) {
      sent = String(call.params.text);
      terminal.status = { state: "working" };
      return { result: { turn: terminal.turn ?? 0, started: true } };
    }
    if (call.method === "terminal.interrupt") {
      const finish = () => {
        terminal.status = { state: "done" }; terminal.turn = (terminal.turn ?? 0) + 1;
        const draft = restore(sent);
        if (draft !== null) t.core.setDraft(m.id, draft);
      };
      if (opts.late) { setTimeout(finish, 200); return { result: { outcome: "still_working", key: "esc" } }; }
      finish();
      return { result: { outcome: "stopped", key: "esc" } };
    }
    return undefined;
  });
  await t.orch.assign(t.project.id, m.handle, { text: "오래 생각할 일" });
  await t.waitFor("생각 중", () => !!sent && t.member(m.id).status === "working");
  if (opts.stop !== false) await t.orch.memberInterrupt(m.id).catch(e => { if (!opts.late) throw e; });
  return { m: t.member(m.id), sent: () => sent };
}

describe("서버가 멈춘 Claude 턴의 입력이 입력칸에 되살아남", () => {
  test("그 글과 글자까지 같으면 ctrl+c 한 번으로 지우고 기다리던 전달을 넣는다", async () => {
    const t = await setup();
    const { m, sent } = await thinkingClaude(t, text => text);
    expect(inputText(t.core.screenOf(m.id))?.replace(/\s+/g, "")).toBe(sent().replace(/\s+/g, ""));
    t.core.onKeys((_terminal, pressed) => { if (pressed.includes("ctrl+c")) t.core.setDraft(m.id, ""); });
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
    await t.waitFor("전달", () => t.core.turns(m.id).some(turn => turn.prompt.includes("기다리던 일")));
    expect(t.core.keys.filter(k => k.terminal === t.core.terminalOf(m.id)!.address).map(k => k.keys)).toEqual([["ctrl+c"]]);
    await t.waitFor("활동 줄", () => codes(t, m.id).includes("activity.stopped_draft_cleared"));
  }, 30_000);

  test("0.3.2: 지운 글은 Claude 의 대화에서도 빠졌으니 다음 전달 끝에 표지 없이 한 번 다시 싣는다", async () => {
    const t = await setup();
    const { m, sent } = await thinkingClaude(t, text => text);
    const marker = /#iamceo_b_[\w-]+/.exec(sent())![0];
    t.core.onKeys((_terminal, pressed) => { if (pressed.includes("ctrl+c")) t.core.setDraft(m.id, ""); });
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
    await t.waitFor("전달", () => t.core.turns(m.id).some(turn => turn.prompt.includes("기다리던 일")));
    const prompt = t.core.turns(m.id).find(turn => turn.prompt.includes("기다리던 일"))!.prompt;
    expect(prompt.indexOf("기다리던 일")).toBeLessThan(prompt.indexOf("멈춘 턴에 실렸던 글"));
    expect(prompt).toContain("대표가 '중단'을 눌러 멈춘 턴에 실렸던 글");
    expect(prompt).toContain("오래 생각할 일");
    expect(prompt).not.toContain(marker);
    await t.idle(m.id);
    await t.orch.assign(t.project.id, m.handle, { text: "그다음 일 @fake:post=끝" });
    await t.waitFor("다음 전달", () => t.core.turns(m.id).some(turn => turn.prompt.includes("그다음 일")));
    expect(t.core.turns(m.id).find(turn => turn.prompt.includes("그다음 일"))!.prompt).not.toContain("멈춘 턴에 실렸던 글");
  }, 30_000);

  test("Claude 가 긴 붙여넣기를 접은 자리표시('[Pasted text #7 +N lines]')로 되살려도 지운다", async () => {
    const t = await setup();
    const { m, sent } = await thinkingClaude(t, text => `[Pasted text #7 +${breaks(text)} lines]`);
    expect(breaks(sent())).toBeGreaterThanOrEqual(3);
    t.core.onKeys((_terminal, pressed) => { if (pressed.includes("ctrl+c")) t.core.setDraft(m.id, ""); });
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
    await t.waitFor("전달", () => t.core.turns(m.id).some(turn => turn.prompt.includes("기다리던 일")));
    expect(t.core.keys.map(k => k.keys)).toEqual([["ctrl+c"]]);
  }, 30_000);

  test("대표가 쓴 다른 글은 지우지 않고 전달도 넣지 않는다. 같은 글이라도 ctrl+c 는 멈춤마다 한 번뿐이다", async () => {
    const t = await setup({ timings: { inputBusyRetryMs: 20 } });
    const { m } = await thinkingClaude(t, () => "내가 터미널에 쓰던 글");
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일" });
    for (let i = 0; i < 3; i++) { await t.orch.pump(m.id); await Bun.sleep(40); }
    expect(t.core.keys).toHaveLength(0);
    expect(t.core.turns(m.id).some(turn => turn.prompt.includes("기다리던 일"))).toBe(false);
    expect(inputText(t.core.screenOf(m.id))).toBe("내가 터미널에 쓰던 글");
    expect(codes(t, m.id)).not.toContain("activity.stopped_draft_cleared");

    // 같은 글이지만 키가 듣지 않는(지워지지 않는) CLI: 한 번만 누르고 다시 누르지 않는다(빈 칸이 아닐 때 두 번째 ctrl+c 는 Claude 를 끝낼 수 있다).
    const t2 = await setup({ timings: { inputBusyRetryMs: 20 } });
    const second = await thinkingClaude(t2, text => text);
    await t2.orch.assign(t2.project.id, second.m.handle, { text: "기다리던 일" });
    await t2.waitFor("키 한 번", () => t2.core.keys.length === 1);
    for (let i = 0; i < 3; i++) { await t2.orch.pump(second.m.id); await Bun.sleep(40); }
    expect(t2.core.keys).toHaveLength(1);
  }, 30_000);
});

describe("0.3.2 점검: 멈춘 턴의 입력을 잃지 않는다", () => {
  test("전달 앞에 들어가는 /effort ultracode 가 입력칸을 비워도 그 전달이 지운 글을 다시 싣는다", async () => {
    const t = await setup();
    const { m } = await thinkingClaude(t, text => text);
    clearOnKey(t, m.id);
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝", parallel: true });
    const prompt = await turnWith(t, m.id, "기다리던 일");
    expect(t.core.turns(m.id).some(turn => turn.prompt.startsWith("/effort ultracode"))).toBe(true);
    expect(prompt).toContain("오래 생각할 일");
  }, 30_000);

  test("턴 도중 서버가 다시 뜬 뒤 멈춰도, 멈춘 뒤 다시 떠도, 지운 뒤 다시 떠도 다음 전달이 막히지 않고 글을 싣는다", async () => {
    for (const when of ["before-stop", "after-stop", "after-clear"] as const) {
      const t = await setup({ timings: { inputBusyRetryMs: 50, retryMs: 50 } });
      const { m } = await thinkingClaude(t, text => text, { stop: when !== "before-stop" });
      clearOnKey(t, m.id);
      if (when === "after-clear") {
        t.core.intercept((call: FakeCoreCall) => call.method === "terminal.send" ? { error: { kind: "busy", message: "거절" } } : undefined);
        await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
        await t.waitFor("지움", () => t.core.keys.length === 1);
        expect(t.store.stoppedInput(m.id)?.lost?.parts).toHaveLength(1);
      }
      if (when === "after-clear") await t.waitFor("거절", () => t.store.listUndelivered().some(d => d.memberId === m.id && d.status === "queued"));
      if (when === "after-clear") t.core.intercept(null);
      const t2 = await t.restart();
      cleanups.push(() => t2.close());
      clearOnKey(t2, m.id);
      // 거절된 전달은 간격을 두고 다시 넣는다. 그 간격을 기다리지 않는다.
      if (when === "after-clear") { t2.db.query("UPDATE deliveries SET next_attempt_at = NULL").run(); await t2.orch.pump(m.id); }
      if (when === "before-stop") { await t2.waitFor("일하는 중", () => t2.member(m.id).status === "working"); await t2.orch.memberInterrupt(m.id); }
      if (when !== "after-clear") await t2.orch.assign(t2.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
      expect(await turnWith(t2, m.id, "기다리던 일")).toContain("오래 생각할 일");
      await t2.idle(m.id);
      expect(t2.store.stoppedInput(m.id)).toBeNull();
    }
  }, 60_000);

  test("core 가 멈춘 것을 제때 확인하지 못했다가 늦게 멈춰도 되살아난 글을 지우고 넣는다", async () => {
    const t = await setup({ timings: { inputBusyRetryMs: 50, retryMs: 50 } });
    const { m } = await thinkingClaude(t, text => text, { late: true });
    clearOnKey(t, m.id);
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
    expect(await turnWith(t, m.id, "기다리던 일")).toContain("오래 생각할 일");
  }, 30_000);

  test("지우는 키가 가지 않은 것이 확실하면 다음 시도가 다시 지운다. 결과를 모르면 다시 누르지 않는다", async () => {
    for (const delivered of [true, false]) {
      const t = await setup({ timings: { inputBusyRetryMs: 50, retryMs: 50 }, runnerDeps: { sendTimeoutMs: 150 } });
      const { m } = await thinkingClaude(t, text => text);
      clearOnKey(t, m.id);
      let tries = 0;
      t.core.intercept((call: FakeCoreCall) => call.method === "terminal.keys" && ++tries === 1 ? delivered ? { error: { kind: "not_found", message: "키 실패" } } : "drop" : undefined);
      await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
      if (delivered) expect(await turnWith(t, m.id, "기다리던 일")).toContain("오래 생각할 일");
      else {
        await t.waitFor("키 한 번", () => tries === 1);
        for (let i = 0; i < 4; i++) { await t.orch.pump(m.id); await Bun.sleep(100); }
        expect(tries).toBe(1);
      }
    }
  }, 60_000);

  test("되살아난 글은 재우기를 막지 않는다", async () => {
    const t = await setup();
    const { m } = await thinkingClaude(t, text => text);
    clearOnKey(t, m.id);
    await t.waitFor("쉼", () => t.member(m.id).status !== "working");
    await t.orch.sleepMember(m.id);
    expect(t.member(m.id).status).toBe("asleep");
  }, 30_000);

  test("대표가 '중단'을 누른 턴에는 보고 보완을 묻지 않는다(멈춘 일을 다시 시작하게 하지 않는다)", async () => {
    const t = await setup();
    const { m } = await thinkingClaude(t, text => text);
    clearOnKey(t, m.id);
    await t.waitFor("쉼", () => t.member(m.id).status !== "working");
    await Bun.sleep(800);
    expect(t.core.turns(m.id).some(turn => turn.prompt.includes("보고 보완"))).toBe(false);
    expect(t.core.keys).toHaveLength(0);
  }, 30_000);

  test("Enter 가 삼켜져 턴이 열리지 않은 입력은 '중단'으로 놓이고 기다리던 전달이 이어 들어간다", async () => {
    const t = await setup();
    const m = await t.orch.createMember(t.project.id, { name: "자료 정리" });
    await t.orch.assign(t.project.id, m.handle, { text: "첫 일 @fake:post=첫일끝" });
    await t.idle(m.id);
    let swallow = true;
    t.core.intercept((call: FakeCoreCall) => swallow && call.method === "terminal.send" && String(call.params.text).includes("삼켜질 일")
      ? { result: { turn: t.core.terminalOf(m.id)!.turn ?? 0, started: false } } : undefined);
    await t.orch.assign(t.project.id, m.handle, { text: "삼켜질 일" });
    await t.waitFor("넣음", () => t.store.listPendingExecutions().some(run => run.memberId === m.id));
    swallow = false;
    await t.orch.assign(t.project.id, m.handle, { text: "기다리던 일 @fake:post=끝" });
    await Bun.sleep(300);
    expect(t.core.turns(m.id).some(turn => turn.prompt.includes("기다리던 일"))).toBe(false);
    t.db.query("UPDATE execution_journal SET created_at = ? WHERE member_id = ? AND phase NOT IN ('ended','interrupted')").run(new Date(Date.now() - 60_000).toISOString(), m.id);
    await t.orch.memberInterrupt(m.id);
    await turnWith(t, m.id, "기다리던 일");
  }, 30_000);
});

describe("stoppedDraftMatches", () => {
  const long = "첫 줄\n둘째 줄\n셋째 줄\n넷째 줄\n다섯째 줄\n여섯째 줄\n일곱째 줄";
  test("글자까지 같은 글(칸 너비로 접힌 공백은 빼고 견줌)", () => {
    expect(stoppedDraftMatches("첫 줄 둘째   줄", "첫 줄\n둘째 줄")).toBe(true);
    expect(stoppedDraftMatches("첫 줄 둘째 줄 더", "첫 줄\n둘째 줄")).toBe(false);
    expect(stoppedDraftMatches("   ", "")).toBe(false);
  });
  test("자리표시는 줄 수가 하나 안쪽으로 같고 넣은 글이 접힐 만큼 길 때만", () => {
    expect(stoppedDraftMatches("[Pasted text #7 +6 lines]", long)).toBe(true);
    expect(stoppedDraftMatches("[Pasted text #12 +7 lines]", long)).toBe(true);
    expect(stoppedDraftMatches("[Pasted text #7 +2 lines]", long)).toBe(false);
    expect(stoppedDraftMatches("[Pasted text #7 +6 lines] 더 쓴 말", long)).toBe(false);
    expect(stoppedDraftMatches("[Pasted text #1 +1 lines]", "짧은\n글")).toBe(false);
    expect(stoppedDraftMatches("[Pasted text #3]", "가".repeat(900))).toBe(true);
  });
});
