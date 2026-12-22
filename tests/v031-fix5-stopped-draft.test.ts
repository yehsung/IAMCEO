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
const breaks = (text: string) => (text.match(/\r\n|\r|\n/g) ?? []).length;

/** 둘째 일을 받으면 끝내지 않고 working 으로 둔다. '중단'(Esc)을 받으면 Claude 2.1.353 처럼 그 턴의 입력을 입력칸에 되돌린다(restore 가 정한 글). */
async function thinkingClaude(t: CoreEnv, restore: (sent: string) => string | null) {
  const m = await t.orch.createMember(t.project.id, { name: "자료 정리" });
  await t.orch.assign(t.project.id, m.handle, { text: "첫 일 @fake:post=첫일끝" });
  await t.idle(m.id);
  await t.waitFor("세션 기록", () => !!t.member(m.id).sessionId);
  let sent = "";
  t.core.intercept((call: FakeCoreCall) => {
    const terminal = t.core.terminalOf(m.id)!;
    if (call.params.terminal !== terminal.address) return undefined;
    if (call.method === "terminal.send" && String(call.params.text).includes("오래 생각할 일") && !String(call.params.text).includes("방금 멈춘 턴")) {
      sent = String(call.params.text);
      terminal.status = { state: "working" };
      return { result: { turn: terminal.turn ?? 0, started: true } };
    }
    if (call.method === "terminal.interrupt") {
      terminal.status = { state: "done" }; terminal.turn = (terminal.turn ?? 0) + 1;
      const draft = restore(sent);
      if (draft !== null) t.core.setDraft(m.id, draft);
      return { result: { outcome: "stopped", key: "esc" } };
    }
    return undefined;
  });
  await t.orch.assign(t.project.id, m.handle, { text: "오래 생각할 일" });
  await t.waitFor("생각 중", () => !!sent && t.member(m.id).status === "working");
  await t.orch.memberInterrupt(m.id);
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
    expect(prompt.indexOf("기다리던 일")).toBeLessThan(prompt.indexOf("방금 멈춘 턴에 실렸던 글"));
    expect(prompt).toContain("오래 생각할 일");
    expect(prompt).not.toContain(marker);
    await t.idle(m.id);
    await t.orch.assign(t.project.id, m.handle, { text: "그다음 일 @fake:post=끝" });
    await t.waitFor("다음 전달", () => t.core.turns(m.id).some(turn => turn.prompt.includes("그다음 일")));
    expect(t.core.turns(m.id).find(turn => turn.prompt.includes("그다음 일"))!.prompt).not.toContain("방금 멈춘 턴에 실렸던 글");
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
