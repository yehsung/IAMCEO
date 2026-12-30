/** 0.4.0(S12, A-8): Claude 입력칸에 쓰던 글이 남아 지시가 막히면 대표에게 묻고, 대표가 고른 때만 지운다. 엔진은 가짜, 실행기·총괄·HTTP 는 운영 배선이다. */
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { DRAFT_ASK_MS, type DraftClear } from "../server/cards/draft-clear.ts";
import type { CoreRunner } from "../server/runner/core.ts";
import type { RunnerMember, UnsentDraft } from "../server/runner/types.ts";
import { serverCards } from "../server/server-cards.ts";
import { inputText } from "../server/runner/claude-screen.ts";
import { composerScreen, coreSetup, type CoreEnv, type FakeCoreCall } from "./fixtures/core-harness.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const TEXT = "로그인 화면 문구는 이렇게 하고";

async function setup({ secretary = true, cli }: { secretary?: boolean; cli?: "codex" } = {}) {
  const t = await coreSetup({ timings: { inputBusyLimitMs: 120, inputBusyRetryMs: 30 }, runnerDeps: { backgroundNoticeMs: 0 } });
  cleanups.push(async () => { await t.close(); rmSync(t.home, { recursive: true, force: true }); });
  if (secretary) await t.orch.setSecretaryMode(t.project.id, { enabled: true });
  const m = (await t.orch.addMember(t.project.id, { name: "화면 담당", handle: "web", role: "개발", ...(cli ? { cli } : {}) })).member;
  await t.orch.assign(t.project.id, "web", { text: "첫 일 @fake:post=첫일끝" });
  await t.idle(m.id);
  if (!cli) await t.waitFor("세션 기록", () => !!t.member(m.id).sessionId);
  return Object.assign(t, { m, draftClear: (t.orch as unknown as { draftClear: DraftClear }).draftClear });
}
type Env = Awaited<ReturnType<typeof setup>>;
const block = async (t: Env, text = TEXT) => {
  t.core.setDraft(t.m.id, text);
  await t.orch.assign(t.project.id, "web", { text: "기다리던 일 @fake:post=끝" });
  await t.waitFor("입력 보류", () => t.store.listPending(t.m.id).some(d => d.holdReason === "input_busy"));
};
/** 다시 넣어 보는 짧은 동안을 지나, 입력칸에 막혀 기다리는 전달. */
const held = async (t: Env) => {
  const find = () => t.store.listPending(t.m.id).find(d => d.holdReason === "input_busy");
  await t.waitFor("입력 보류", () => !!find());
  return find()!;
};
/** 막힌 것을 처음 본 뒤 ms 가 지나 다시 살핀다. */
let clock = Date.now();
const later = async (t: Env, ms = DRAFT_ASK_MS) => { await t.draftClear.check(clock); await t.draftClear.check(clock += ms); };
const cards = (t: Env) => serverCards(t.store).list("draft_clear", t.project.id);
const pressed = (t: Env) => t.core.keys.filter(k => k.terminal === t.core.terminalOf(t.m.id)!.address).map(k => k.keys);
const codes = (t: CoreEnv, id: string) => t.store.listActivity(id, 500).map(a => a.textCode).filter(Boolean);
const clearOnKey = (t: Env) => t.core.onKeys((_terminal, keys) => { if (keys.includes("ctrl+c")) t.core.setDraft(t.m.id, ""); });
const answer = async (t: Env, choice: string) => { const res = await t.api("POST", `/api/decisions/${cards(t)[0]!.decisionId}/answer`, { choice }); expect(res.status).toBe(200); await serverCards(t.store).idle(); };
const done = (t: Env) => t.core.turns(t.m.id).some(turn => turn.prompt.includes("기다리던 일"));

describe("카드", () => {
  test("막힌 지 10분이 지나고 같은 글이 이어질 때 한 장만 묻는다", async () => {
    const t = await setup();
    await block(t);
    await later(t, DRAFT_ASK_MS - 1);
    expect(cards(t)).toEqual([]);
    t.core.setDraft(t.m.id, `${TEXT} 하는 중`); // 지금 쓰는 중이다
    await later(t, DRAFT_ASK_MS - 1);
    expect(cards(t)).toEqual([]);
    await t.draftClear.check(clock += 1); await t.draftClear.check(clock += 30_000);
    expect(cards(t)).toHaveLength(1);
    const card = t.store.requireDecision(cards(t)[0]!.decisionId);
    expect(card).toMatchObject({ title: "화면 담당에게 지시가 전달되지 않고 있어요", status: "open", rec: null, options: [{ k: "clear", label: "지우고 이어서 전달" }, { k: "keep", label: "그대로 두기" }] });
    expect(card.detail).toContain(`"${TEXT} 하는 중"`);
    expect(pressed(t)).toEqual([]);
  }, 30_000);

  test("비서 모드가 꺼진 프로젝트와 Codex 는 묻지 않는다", async () => {
    const off = await setup({ secretary: false });
    await block(off); await later(off);
    expect(off.store.db.query("SELECT 1 FROM server_cards").all()).toEqual([]);
    const codex = await setup({ cli: "codex" });
    codex.store.enqueue({ projectId: codex.project.id, memberId: codex.m.id, kind: "system", text: "글", wake: false });
    codex.store.recordPumpVerdict(codex.m.id, { code: "input_hold" });
    await later(codex);
    expect(cards(codex)).toEqual([]);
  }, 30_000);

  test("글이 없어지거나 전달이 들어가면 카드를 거둔다", async () => {
    const t = await setup();
    await block(t); await later(t);
    expect(cards(t)).toHaveLength(1);
    t.core.setDraft(t.m.id, "");
    await t.waitFor("전달", () => done(t));
    await t.draftClear.check();
    expect(cards(t)[0]!.state).toBe("closed");
    expect(t.store.requireDecision(cards(t)[0]!.decisionId).status).toBe("closed");
  }, 30_000);

  test("다시 넣어 보는 동안 살펴도 카드를 거두거나 시각을 새로 세지 않는다", async () => {
    const t = await setup();
    await block(t); await t.draftClear.check(clock);
    const during = async (at: number) => {
      const d = await held(t);
      t.store.setDeliveryStatus(d.id, "delivering");
      expect(t.store.listPending(t.m.id)).toEqual([]);
      await t.draftClear.check(at);
      t.store.setDeliveryStatus(d.id, "held", { holdReason: "input_busy" });
    };
    await during(clock + DRAFT_ASK_MS / 2);
    await t.draftClear.check(clock += DRAFT_ASK_MS);
    expect(cards(t)).toHaveLength(1);
    await during(clock += 30_000);
    expect(cards(t)).toMatchObject([{ state: "asked" }]);
  }, 30_000);

  test("그대로 두면 같은 글로 다시 묻지 않고 지연 알림도 겹치지 않는다. 글이 바뀌면 다시 묻는다", async () => {
    const t = await setup();
    await block(t);
    expect(t.draftClear.covers(t.member(t.m.id), await held(t))).toBe(false);
    await later(t); await answer(t, "keep");
    expect(pressed(t)).toEqual([]);
    await later(t);
    expect(cards(t)).toHaveLength(1);
    expect(t.draftClear.covers(t.member(t.m.id), await held(t))).toBe(true);
    const notices = () => t.store.listMessages(t.project.id, { limit: 100 }).filter(m => m.kind === "막힘").length, before = notices();
    t.orch.notifyDelayedDeliveries(Date.now() + 40 * 60_000);
    expect(notices()).toBe(before);
    t.core.setDraft(t.m.id, "다른 글");
    await later(t);
    expect(cards(t)).toHaveLength(2);
  }, 30_000);
});

const manual = (t: Env, action: "claim" | "release", id: string) => t.orch.terminalControl(t.m.id, action === "release" ? { action, leaseId: id } as never : { operationId: crypto.randomUUID(), expectedSessionGeneration: t.store.memberRevisions(t.m.id).sessionGeneration, claimId: id, action } as never) as Promise<{ leaseId: string }>;

describe("지금 읽을 수 없거나 되살릴 수 없는 글", () => {
  test("대표가 터미널을 쥔 동안에는 카드를 그대로 두고, 지우기를 눌러도 글이 바뀌었다고 하지 않는다", async () => {
    const t = await setup();
    await block(t); await later(t);
    const id = cards(t)[0]!.decisionId;
    const { leaseId } = await manual(t, "claim", crypto.randomUUID());
    await later(t);
    expect(cards(t)).toMatchObject([{ decisionId: id, state: "asked" }]);
    await answer(t, "clear");
    expect(cards(t)[0]).toMatchObject({ state: "failed", result: { pressed: false } });
    expect(codes(t, t.m.id)).toContain("activity.draft_clear_busy");
    expect(pressed(t)).toEqual([]);
    // 놓은 뒤 글이 그대로면 다시 묻는다.
    await manual(t, "release", leaseId);
    await later(t);
    expect(cards(t)).toHaveLength(2);
  }, 30_000);

  test("붙여넣은 글은 카드로 묻지 않고 터미널에서 정리해 달라고 한 번 알린다", async () => {
    const t = await setup();
    await block(t); await later(t); await answer(t, "keep");
    t.core.setDraft(t.m.id, "이대로 고쳐 주세요 [Pasted text #1 +42 lines]");
    await t.draftClear.check(clock += 1);
    expect(t.draftClear.covers(t.member(t.m.id), await held(t))).toBe(false);
    await later(t); await later(t);
    expect(cards(t)).toHaveLength(1);
    const stuck = t.store.listMessages(t.project.id, { limit: 100 }).filter(m => m.kind === "막힘");
    expect(stuck).toHaveLength(1);
    expect(`${stuck[0]!.title} ${stuck[0]!.body}`).toContain("붙여 넣은 글이나 긴 글이 남아 있는데");
    expect(t.draftClear.covers(t.member(t.m.id), await held(t))).toBe(true);
    expect(pressed(t)).toEqual([]);
  }, 30_000);
});

describe("지우기", () => {
  test("지운 글은 줄을 나눈 그대로, 자르지 않고 남긴다", async () => {
    const t = await setup(), long = ["첫 줄은 이렇게", "둘째 줄은 " + "나".repeat(60), "셋째 줄"].join("\n");
    clearOnKey(t);
    await block(t, long); await later(t); await answer(t, "clear");
    expect(cards(t)[0]!.state).toBe("done");
    expect(t.store.listActivity(t.m.id, 100).find(a => a.textCode === "activity.draft_cleared")!.text).toContain(long);
  }, 30_000);

  test("지우고 이어서: ctrl+c 한 번, 지운 글은 활동에 남고 기다리던 일이 들어간다", async () => {
    const t = await setup();
    clearOnKey(t);
    await block(t); await later(t); await answer(t, "clear");
    expect(cards(t)[0]!.state).toBe("done");
    expect(pressed(t)).toEqual([["ctrl+c"]]);
    expect(t.store.listActivity(t.m.id, 100).some(a => a.textCode === "activity.draft_cleared" && a.text.includes(TEXT))).toBe(true);
    await t.waitFor("전달", () => done(t));
  }, 30_000);

  test("그 사이 글이 바뀌었으면 누르지 않고 카드를 닫는다", async () => {
    const t = await setup();
    await block(t); await later(t);
    t.core.setDraft(t.m.id, "대표가 이어 쓴 글");
    await answer(t, "clear");
    expect(cards(t)[0]).toMatchObject({ state: "closed", errorCode: "server_card_changed" });
    expect(pressed(t)).toEqual([]);
  }, 30_000);

  test("눌렀는데 지워졌는지 모르면 다시 누르지 않고 같은 글로 다시 묻지 않는다", async () => {
    const t = await setup();
    await block(t); await later(t); await answer(t, "clear"); // 키를 받아도 글이 그대로다
    expect(cards(t)[0]).toMatchObject({ state: "failed", result: { pressed: true } });
    expect(pressed(t)).toEqual([["ctrl+c"]]);
    expect(codes(t, t.m.id)).toContain("activity.draft_clear_unknown");
    await later(t);
    expect(cards(t)).toHaveLength(1);
    expect(pressed(t)).toHaveLength(1);
  }, 30_000);

  const runner = (t: Env) => (t.orch as unknown as { runners: Map<string, CoreRunner> }).runners.get("core")!;
  const asRunner = (t: Env) => { const m = t.member(t.m.id); return { ...m, sessionGeneration: t.store.memberRevisions(m.id).sessionGeneration } as unknown as RunnerMember; };
  test("일하는 중이거나 대표가 터미널을 쥐고 있으면 누르지 않는다. 다른 터미널이면 바뀐 것이다", async () => {
    const t = await setup();
    t.core.setDraft(t.m.id, TEXT);
    const draft = (await runner(t).unsentDraft(asRunner(t))) as UnsentDraft;
    expect(draft).toMatchObject({ text: TEXT, terminalId: t.member(t.m.id).paneId! });
    expect(await runner(t).clearDraft(asRunner(t), { ...draft, hash: "다른 지문" })).toBe("changed");
    expect(await runner(t).clearDraft(asRunner(t), { ...draft, terminalId: "t_other" })).toBe("changed");
    const terminal = t.core.terminalOf(t.m.id)!, status = terminal.status;
    terminal.status = { state: "working" };
    expect(await runner(t).clearDraft(asRunner(t), draft)).toBe("busy");
    terminal.status = status;
    await t.orch.terminalControl(t.m.id, { operationId: crypto.randomUUID(), expectedSessionGeneration: t.store.memberRevisions(t.m.id).sessionGeneration, claimId: crypto.randomUUID(), action: "claim" } as never);
    expect(await runner(t).clearDraft(asRunner(t), draft)).toBe("busy");
    expect(await runner(t).unsentDraft(asRunner(t))).toBeNull();
    expect(pressed(t)).toEqual([]);
  }, 30_000);

  test("붙여넣은 글·그림·아주 긴 글은 확인을 거쳐도 지우지 않는다", async () => {
    const t = await setup();
    for (const text of ["앞말 [Pasted text #1 +42 lines]", "[Image #2] 이 화면처럼", "가".repeat(2_001)]) {
      t.core.setDraft(t.m.id, text);
      expect(await runner(t).clearDraft(asRunner(t), (await runner(t).unsentDraft(asRunner(t))) as UnsentDraft)).toBe("busy");
    }
    expect(pressed(t)).toEqual([]);
  }, 30_000);

  test("키를 보낸 결과를 모르면 unknown, 가지 않은 것이 확실하면 busy", async () => {
    const t = await setup();
    t.core.setDraft(t.m.id, TEXT);
    const draft = (await runner(t).unsentDraft(asRunner(t))) as UnsentDraft;
    t.core.intercept((call: FakeCoreCall) => call.method === "terminal.keys" ? { error: { kind: "busy", message: "가짜 거절" } } : undefined);
    expect(await runner(t).clearDraft(asRunner(t), draft)).toBe("busy");
    t.core.intercept((call: FakeCoreCall) => call.method === "terminal.keys" ? "drop" : undefined);
    expect(await runner(t).clearDraft(asRunner(t), draft)).toBe("unknown");
  }, 30_000);

  test("오류로 끝난 턴의 입력칸도 지운다. 일하는 중이면 누르지 않는다", async () => {
    const t = await setup();
    clearOnKey(t);
    t.core.setDraft(t.m.id, TEXT);
    const draft = (await runner(t).unsentDraft(asRunner(t))) as UnsentDraft;
    t.core.terminalOf(t.m.id)!.status = { state: "error" };
    expect(await runner(t).clearDraft(asRunner(t), draft)).toBe("cleared");
    expect(pressed(t)).toEqual([["ctrl+c"]]);
  }, 30_000);

  test("모르는 안내 문구: 눌러도 그대로고 Claude 가 빈 칸이라고 답하면 빈 칸으로 읽고 기다리던 일을 넣는다", async () => {
    const t = await setup(), hint = "Say hello to begin a brand new turn";
    await block(t, hint); await later(t);
    let asked = false;
    t.core.onKeys((_terminal, keys) => { if (keys.includes("ctrl+c")) asked = true; });
    t.core.intercept((call: FakeCoreCall) => asked && call.method === "terminal.read" ? { result: { text: composerScreen("", hint).replace("? for shortcuts", "Press Ctrl-C again to exit"), complete: true, how: "screen" } } : undefined);
    await answer(t, "clear");
    expect(cards(t)[0]!.state).toBe("done");
    expect(pressed(t)).toEqual([["ctrl+c"]]);
    expect(inputText(composerScreen("", hint))).toBe("");
    expect(codes(t, t.m.id)).not.toContain("activity.draft_cleared");
    t.core.intercept(null as never);
    await t.waitFor("전달", () => done(t));
  }, 30_000);
});

describe("빈 칸의 안내 문구", () => {
  test("API 오류 뒤의 안내는 빈 칸이다. 넓은 칸과 접힌 칸이 같다", () => {
    expect(inputText(composerScreen("⏺ API Error: No response from API", "Send a message to try again"))).toBe("");
    expect(inputText(composerScreen("", "Send a message to\n  try again"))).toBe("");
    expect(inputText(composerScreen("", "Send a message to continue."))).toBe("");
  });
  test("사람이 쓴 글은 그대로 읽는다", () => {
    for (const text of ["Send a message to Kim", "Send a message to try again tomorrow", "다시 해 봐"]) expect(inputText(composerScreen("", text))).toBe(text);
  });
  test("안내 문구가 떠 있어도 이어서 넣는다", async () => {
    const t = await setup();
    t.core.setDraft(t.m.id, "Send a message to try again");
    await t.orch.assign(t.project.id, "web", { text: "기다리던 일 @fake:post=끝" });
    await t.waitFor("전달", () => done(t));
    expect(pressed(t)).toEqual([]);
  }, 30_000);
});
