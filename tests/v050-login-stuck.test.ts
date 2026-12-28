// 0.5.0 첫 사용 점검: 로그인하지 않은 채 띄운 총괄·팀장.
// - 로그인하면 저절로 다시 열려 기다리던 글을 받는다(앱의 로그인, 터미널의 첫 로그인, 어느 쪽이든).
// - 한 턴도 돌지 않은 세션이라 재우기를 막지 않는다. 기다리던 글은 남아 깨우면 들어간다.
// - 대표에게는 '승인 창 앞'이 아니라 로그인이 필요하다고 말한다(옛 앱이 아는 reason·waitReason 은 그대로).
import { afterEach, describe, expect, test } from "bun:test";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Member } from "../shared/types.ts";
import { coreSetup, type CoreEnv } from "./fixtures/core-harness.ts";

const FAST = { tickMs: 100, healthMs: 40, retryMs: 30, inputBusyRetryMs: 30, writeSettleMs: 40, startGraceMs: 100, blockedNoticeMs: 60, accountReopenRetryMs: 80 };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close().catch(() => {}); });

async function stuck(login: "yes" | "no" | "unknown" = "no", timings: { sameAccountRetryMs?: number[] } = {}): Promise<{ t: CoreEnv; lead: Member; messageId: string }> {
  const t = await coreSetup({ timings: { ...FAST, ...timings }, runnerDeps: { startNotReadyMs: 60, loginState: () => login }, fake: { startState: null } });
  cleanups.push(() => t.close());
  const lead = await t.orch.createMember(t.project.id, { name: "결제 연동" });
  t.core.setScreen(lead.id, "Select login method:\n ❯ 1. Claude account with subscription\n");
  const message = await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요", targetMemberId: lead.id });
  await t.waitFor("시작 지연", () => t.member(lead.id).blockedCode === "start_not_ready");
  return { t, lead, messageId: message.id };
}
/** 다시 띄운 CLI 는 로그인되어 곧 준비를 알린다. */
async function ready(t: CoreEnv, id: string, before: number): Promise<void> {
  await t.waitFor("다시 열기", () => t.runs(id).length > before);
  t.core.setStatus(id, { state: "idle", app: "claude-code" });
}

describe("로그인하지 않아 시작하지 못한 총괄·팀장", () => {
  test("앱에서 로그인하면 다시 열리고 기다리던 글이 들어간다", async () => {
    const { t, lead, messageId } = await stuck();
    const before = t.runs(lead.id).length;
    expect(await t.orch.cliLoggedIn("claude", "a", null)).toMatchObject({ reopenedNow: 1 });
    await ready(t, lead.id, before);
    await t.waitFor("전달", () => t.store.getMessage(messageId)?.delivery === "delivered");
    expect(t.member(lead.id).blockedCode).toBeUndefined();
  }, 30_000);

  test("터미널에서 처음 로그인해도(앞 계정을 모른다) 다시 열린다. 로그인 여부를 새로 본 것이 아니면 건드리지 않는다", async () => {
    const { t, lead } = await stuck();
    const before = t.runs(lead.id).length;
    expect(t.orch.accountUrgent("claude")).toBe(true);
    expect(await t.orch.cliAccountSeen("claude", "a", false)).toBeNull();
    expect(t.runs(lead.id)).toHaveLength(before);
    expect(await t.orch.cliAccountSeen("claude", "a", true)).toMatchObject({ reopenedNow: 1 });
    await ready(t, lead.id, before);
    await t.waitFor("풀림", () => t.member(lead.id).blockedCode === undefined && t.member(lead.id).status !== "blocked");
  }, 30_000);

  test("앞 계정을 모르는 첫 읽기가 곧 로그인이어도 다시 열린다", async () => {
    const { t, lead } = await stuck();
    const before = t.runs(lead.id).length;
    expect(await t.orch.cliAccountSeen("claude", "a", true)).toMatchObject({ reopenedNow: 1 });
    await ready(t, lead.id, before);
  }, 30_000);

  test("계정이 그대로여도 멈춘 채면 긴 간격으로 다시 열어 보고, 정한 횟수에서 그만둔다", async () => {
    const { t, lead } = await stuck("no", { sameAccountRetryMs: [300, 300] });
    const before = t.runs(lead.id).length;
    expect(await t.orch.cliAccountSeen("claude", "a")).toBeNull(); // 기준을 적는다
    expect(await t.orch.cliAccountSeen("claude", "a")).toBeNull(); // 간격을 재기 시작한다
    expect(await t.orch.cliAccountSeen("claude", "a")).toBeNull(); // 아직 때가 아니다
    for (let time = 1; time <= 2; time++) {
      await t.waitFor(`${time}번째 멈춤`, () => t.member(lead.id).blockedCode === "start_not_ready");
      await Bun.sleep(320);
      expect(await t.orch.cliAccountSeen("claude", "a")).toMatchObject({ changed: false, reopenedNow: 1 });
      await t.orch.accountReopening;
      expect(t.runs(lead.id)).toHaveLength(before + time);
      t.core.setScreen(lead.id, "Select login method:\n ❯ 1. Claude account with subscription\n");
    }
    await t.waitFor("또 멈춤", () => t.member(lead.id).blockedCode === "start_not_ready");
    await Bun.sleep(320);
    expect(await t.orch.cliAccountSeen("claude", "a")).toBeNull();
    expect(t.runs(lead.id)).toHaveLength(before + 2);
    // 새로 로그인하면 바로 다시 연다.
    expect(await t.orch.cliAccountSeen("claude", "a", true)).toMatchObject({ reopenedNow: 1 });
  }, 30_000);

  test("로그인과 상관없이 늦게 뜨는 팀장은 로그인으로 다시 열지 않는다", async () => {
    const { t, lead } = await stuck("yes");
    const before = t.runs(lead.id).length;
    expect(await t.orch.cliLoggedIn("claude", "a", "a")).toMatchObject({ reopenedNow: 0 });
    await t.orch.accountReopening;
    expect(t.runs(lead.id)).toHaveLength(before);
  }, 30_000);

  test("한 턴도 돌지 않은 세션이라 강제 없이 재워지고, 기다리던 글은 깨우면 들어간다", async () => {
    const { t, lead, messageId } = await stuck();
    expect((await t.orch.sleepMember(lead.id)).status).toBe("asleep");
    expect(t.store.getMessage(messageId)?.delivery).toBe("held");
    const before = t.runs(lead.id).length;
    await t.orch.resumeMember(lead.id);
    await ready(t, lead.id, before);
    await t.waitFor("전달", () => t.store.getMessage(messageId)?.delivery === "delivered");
  }, 30_000);

  test("글에는 로그인이 필요하다고 적힌다. 옛 앱이 아는 까닭은 그대로고 stopCause 로 더한다", async () => {
    const { t, lead, messageId } = await stuck();
    await t.waitFor("보류", () => t.store.getMessage(messageId)?.delivery === "held");
    const message = t.store.getMessage(messageId)!;
    expect(message.deliveryNote).toBe(ERROR_CODES.held_login.ko);
    expect(message.reply).toMatchObject({ state: "blocked", reason: "approval", stopCause: "login" });
    const info = message.deliveryInfo?.find(row => row.memberId === lead.id);
    expect(info).toMatchObject({ waitReason: "approval", stopCause: "login" });
  }, 30_000);

  test("로그인과 상관없는 시작 지연은 로그인 탓이라고 하지 않는다", async () => {
    const { t, messageId } = await stuck("unknown");
    await t.waitFor("보류", () => t.store.getMessage(messageId)?.delivery === "held");
    expect(t.store.getMessage(messageId)!.deliveryNote).not.toBe(ERROR_CODES.held_login.ko);
    expect(t.store.getMessage(messageId)!.reply?.stopCause).toBeUndefined();
  }, 30_000);
});

test("한 계정의 로그인이 풀려 여럿이 멈춰도 대화에는 쉬운 말로 한 번만 적고, 원문은 저마다의 활동에 남긴다", async () => {
  const t = await coreSetup({ timings: FAST });
  cleanups.push(() => t.close());
  const staff = [await t.orch.createMember(t.project.id, { name: "결제 연동" }), await t.orch.createMember(t.project.id, { name: "문서 정리" })];
  for (const m of staff) await t.orch.sendUserMessage(t.project.id, { text: "해 줘 @fake:error=authentication_failed:token-expired", targetMemberId: m.id });
  for (const m of staff) await t.waitFor("오류", () => !!t.member(m.id).lastError);
  await Bun.sleep(300);
  const errors = t.store.listMessages(t.project.id, { limit: 50 }).filter(m => m.body.includes(" 오류: "));
  expect(errors.map(m => m.body.replace(/^.+? 오류: /, ""))).toEqual(["로그인이 필요해 멈췄습니다. 설정 › AI 모델 › AI 계정에서 Claude에 로그인하면 이어 갑니다"]);
  for (const m of staff) expect(t.store.listActivity(m.id).some(row => row.text.includes("authentication_failed:token-expired"))).toBe(true);
}, 30_000);
