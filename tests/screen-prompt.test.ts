// 0.3.4 화면 카드: 훅이 없는 확인 창을 화면에서 읽어 결재 카드로 띄우고, 대표의 답을 터미널에 한 번만 보낸다.
// 진짜 CLI 는 띄우지 않는다. 가짜 core 의 화면·키로 실제 CoreRunner·Orchestrator·HTTP 를 돌린다.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { screenDialog } from "../server/runner/screen-dialog.ts";
import type { RunnerScreenPrompt } from "../server/runner/types.ts";
import { ScreenPrompts } from "../server/screen-prompt.ts";
import type { AgentToolsImpl, PostInput } from "../server/orchestrator.ts";
import type { Decision, Member } from "../shared/types.ts";
import { coreSetup, type CoreEnv, type CoreSetupOptions } from "./fixtures/core-harness.ts";

const fixture = (...path: string[]) => readFileSync(join(import.meta.dir, "fixtures", ...path), "utf8");
const REMOVAL = fixture("screen-prompt", "claude-2.1.356-removal.txt");

describe("화면 판독", () => {
  test("Claude 2.1.356 삭제 안전 확인 창: 선택지·설명과, 화면 끝에 닿았지만 이어지는 줄이 없는 명령 전문을 읽는다", () => {
    const dialog = screenDialog(REMOVAL, "claude")!;
    expect(dialog.rows.map(row => [row.n, row.label, row.deny])).toEqual([[1, "Yes", false], [2, "No", true]]);
    expect(dialog).toMatchObject({ selected: 1, tool: "Bash", command: `F=$(find . -name a -not -path "*/none/*" 2>/dev/null | head -3); echo "$F"; for f in \${(f)F}; do cat $f; break; done`, description: "Find files named a outside none dirs and print first one", truncated: false });
    expect(dialog.text).toStartWith(" Bash command");
    expect(dialog.text).toContain("rule out a dangerous removal");
  });
  test("Claude 2.1.331 승인 창: 명령 전문과 '앞으로 묻지 않기' 선택지", () => {
    const bash = screenDialog(fixture("cli", "claude", "2.1.331", "approval-bash.txt"), "claude")!;
    expect(bash).toMatchObject({ tool: "Bash", command: "mkdir -p sub && touch sub/a.txt", selected: 1 });
    expect(bash.rows.map(row => [row.persistent, row.deny])).toEqual([[false, false], [true, false], [true, false], [false, true]]);
    const write = screenDialog(fixture("cli", "claude", "2.1.331", "approval-write.txt"), "claude")!;
    expect(write).toMatchObject({ tool: "Write", command: null, truncated: false });
    expect(write.rows).toHaveLength(3);
  });
  test("Codex·Gemini 승인 창", () => {
    const codex = screenDialog(fixture("cli", "codex", "0.172.0", "mcp-approval.txt"), "codex")!;
    expect(codex.rows.map(row => [row.label.split(" · ")[0], row.persistent, row.deny])).toEqual([["Allow", false, false], ["Allow for this session", true, false], ["Always allow", true, false], ["Cancel", false, true]]);
    expect(codex.truncated).toBe(false);
    const gemini = screenDialog(fixture("cli", "gemini", "1.5.14", "approval-command.txt"), "gemini")!;
    expect(gemini).toMatchObject({ tool: "run_command", selected: 1, truncated: false });
    expect(gemini.rows).toHaveLength(4);
    // 고른 줄이 바뀌면 안내 줄도 바뀌지만 같은 창이다.
    const first = screenDialog(fixture("cli", "gemini", "1.5.14", "approval-edit.txt"), "gemini")!, second = screenDialog(fixture("cli", "gemini", "1.5.14", "approval-edit-reject-selected.txt"), "gemini")!;
    expect([first.selected, second.selected]).toEqual([1, 2]);
    expect(first.key).toBe(second.key);
  });
  // 견본이 없어 만든 모양이다(선택지 설명·글을 적는 줄·가로줄 아래 선택지).
  const QUESTION = `${"─".repeat(60)}\n ☐ 색\n\n어떤 색으로 할까요?\n\n❯ 1. 파랑\n     지금과 같은 색\n  2. 초록\n     새 색\n  3. Type something.\n${"─".repeat(60)}\n  4. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel\n`;
  test("질문 창: 설명을 선택지에 잇고 글을 적는 줄을 가려낸다", () => {
    const dialog = screenDialog(QUESTION, "claude")!;
    expect(dialog.rows.map(row => row.label)).toEqual(["파랑 지금과 같은 색", "초록 새 색", "Type something.", "Chat about this"]);
    expect(dialog.rows.map(row => row.input)).toEqual([false, false, true, false]);
  });
  test("번호가 이어지지 않거나 고른 줄이 없으면 선택지로 읽지 않고 끝 30줄을 준다", () => {
    expect(screenDialog("───────\n 물음?\n ❯ 1. Yes\n   3. No\n", "claude")!.rows).toEqual([]);
    expect(screenDialog("───────\n 물음?\n   1. Yes\n   2. No\n", "claude")!.rows).toEqual([]);
    const raw = screenDialog(Array.from({ length: 50 }, (_, i) => `줄 ${i}`).join("\n"), "claude")!;
    expect(raw.text.split("\n")).toHaveLength(30);
    expect(raw.text).toEndWith("줄 49");
  });
  test("창의 위쪽이 화면 밖이면 다 보이지 않는다고 알린다", () => {
    expect(screenDialog(REMOVAL.slice(REMOVAL.indexOf(" Do you want")), "claude")!.truncated).toBe(true);
  });
  test("지문: 초읽기 숫자는 빼고, 명령 안의 숫자는 남긴다", () => {
    const at = (command: string, seconds: number) => screenDialog(dialogScreen({ command, note: `Denies automatically in ${seconds}s` }), "claude")!.key;
    expect(at("sleep 5", 90)).toBe(at("sleep 5", 12));
    expect(at("echo run in 5s", 90)).not.toBe(at("echo run in 6s", 90));
  });
  test("Claude 가 스스로 거절한다는 문단: 키를 누르면 사라져도 같은 창이고, 남은 시간을 읽는다", () => {
    const note = (text: string) => screenDialog(dialogScreen({ note: text }), "claude")!;
    const shown = note("⚠ Claude Code will automatically block this request in 1:54, to avoid holding up an unattended session\n");
    expect(shown.closesInSec).toBe(114);
    expect(note("⚠ Claude Code will automatically block\n  this request in 0:09, to avoid holding\n  up an unattended session\n")).toMatchObject({ closesInSec: 9, key: shown.key });
    expect(note("")).toMatchObject({ closesInSec: null, key: shown.key });
    // 명령에 적힌 같은 글은 창의 말이 아니다.
    const typed = (seconds: string) => screenDialog(dialogScreen({ command: `⚠ Claude Code will automatically block this request in ${seconds}` }), "claude")!;
    expect(typed("1:54").closesInSec).toBeNull();
    expect(typed("1:54").key).not.toBe(typed("1:55").key);
  });
  test("명령 안의 가로줄을 창 경계로 읽지 않는다. 시작이나 끝을 확실히 모르면 다 보이지 않는 창이다", () => {
    const wide = "─".repeat(100), at = (command: string) => screenDialog(dialogScreen({ command }), "claude")!;
    for (const line of ["─".repeat(12), "╌".repeat(12)]) {
      const command = `rm -rf keep\n echo ${line}\n ${line}\n echo end`;
      expect(at(command)).toMatchObject({ tool: "Bash", truncated: false, command: command.replaceAll("\n ", "\n") });
    }
    // 화면 너비만 한 줄이 명령 안에 있어도 앞부분을 잃지 않는다.
    expect(at(`rm -rf keep\n${wide}\n echo end`).text).toContain("rm -rf keep");
    expect(at(`rm -rf keep\n${"╌".repeat(100)}\n echo end`)).toMatchObject({ truncated: true });
    // 제목이 화면 밖으로 나가고 명령 안의 긴 줄만 보인다.
    const cut = dialogScreen({ command: `${wide}\n echo end` });
    expect(screenDialog(cut.slice(cut.indexOf(wide, cut.indexOf("Bash command"))), "claude")).toMatchObject({ truncated: true, command: null });
  });
  test("선택지를 못 읽은 창이 30줄을 넘으면 다 보이지 않는다고 알린다", () => {
    const lines = (count: number) => screenDialog(Array.from({ length: count }, (_, i) => `줄 ${i}`).join("\n"), "claude")!.truncated;
    expect([lines(30), lines(31)]).toEqual([false, true]);
  });
  test("지문: 시간·진행 표시는 모든 CLI 에서 빼고, 명령의 숫자는 남긴다", () => {
    const codex = (time: string, command = "sleep 5") => screenDialog(`• 앞 대화\n\n  Run this? (${time} · esc to interrupt)\n  $ ${command}\n\n  › 1. Yes\n    2. No\n`, "codex")!;
    expect(codex("12s").rows).toHaveLength(2);
    expect(codex("12s").key).toBe(codex("1m 3s").key);
    expect(codex("12s").key).not.toBe(codex("12s", "sleep 6").key);
    const gemini = (left: string, command: string) => screenDialog(`Command\n${"─".repeat(80)}\n\nRequesting permission for:\n   ${command}\n\nExpires in ${left}\nRun this command?\n> 1. Yes\n  2. No\n`, "gemini")!.key;
    expect(gemini("30s", "sleep in 5s")).toBe(gemini("29s", "sleep in 5s"));
    expect(gemini("30s", "sleep in 5s")).not.toBe(gemini("30s", "sleep in 6s"));
    const unread = (spin: string) => screenDialog(`무엇을 할까요?\n${spin}\n 진행 42%\n`, "claude")!.key;
    expect(unread("✻ Cooking… (12s · ↓ 1.2k tokens)")).toBe(unread("✶ Baking… (13s · ↓ 1.3k tokens)"));
  });
  test("'앞으로 묻지 않기'로 시작하는 선택지는 거절이 아니다", () => {
    const rows = screenDialog(dialogScreen({ labels: ["Yes", "Don't ask again for this project", "No"] }), "claude")!.rows;
    expect(rows.map(row => [row.persistent, row.deny])).toEqual([[false, false], [true, false], [false, true]]);
  });
  test("여러 개 고르는 창을 알아본다", () => {
    expect(screenDialog(dialogScreen({ labels: ["[ ] 파랑", "[x] 초록", "Submit"] }), "claude")!.multi).toBe(true);
    expect(screenDialog("고르세요\n❯ [ ] 파랑\n  [x] 초록\n", "claude")!.multi).toBe(true);
    expect(screenDialog(dialogScreen({ command: "echo '[ ] 할 일'" }), "claude")!.multi).toBe(false);
  });
});

// ---- 카드와 답 ----
interface Dialog { command: string; selected: number; note: string; labels: string[] }
function dialogScreen(input: Partial<Dialog> = {}): string {
  const { command, selected, note, labels } = { command: "rm -rf build", selected: 1, note: "", labels: ["Yes", "No"], ...input };
  return [`⏺ 앞 대화`, "─".repeat(100), " Bash command", " 만든 파일 지우기", "╌".repeat(100), ` ${command}`, "╌".repeat(100), ...(note ? [` ${note}`] : []), " Do you want to proceed?",
    ...labels.map((label, i) => ` ${selected === i + 1 ? "❯" : " "} ${i + 1}. ${label}`), "", " Esc to cancel · Tab to amend", ""].join("\n");
}
const TOOLS: AgentToolsImpl = {
  listAgentTools: () => [],
  async handleAgentTool(orch, member, name, args) {
    if (name === "post") return { text: `보고함 ${(await orch.recordPost(member, args as unknown as PostInput)).id}` };
    return { text: "모르는 도구", isError: true };
  },
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

async function blocked(input: Partial<Dialog> = {}, opts: CoreSetupOptions = {}) {
  const notices: string[] = [];
  const t = await coreSetup({ agentTools: TOOLS, notifier: title => { notices.push(title); }, timings: { blockedNoticeMs: 60, screenPromptSweepMs: 30 }, runnerDeps: { screenAnswerSettleMs: 400 }, ...opts });
  cleanups.push(() => t.close());
  t.store.patchSettings({ notifyMac: true });
  const member = (await t.orch.addMember(t.project.id, { name: "자료 조사", handle: "research", role: "조사" })).member;
  await t.orch.assign(t.project.id, "research", { text: "준비 @fake:post=준비" });
  await t.waitFor("준비", () => t.texts().some(m => m.title === "준비"));
  await t.idle(member.id);
  const dialog = { command: "rm -rf build", selected: 1, note: "", labels: ["Yes", "No"], ...input };
  const draw = (next: Partial<Dialog> = {}) => t.core.setScreen(member.id, dialogScreen(Object.assign(dialog, next)));
  const leave = () => { t.core.setScreen(member.id, null); t.core.setStatus(member.id, { state: "working" }); };
  // 실제 창처럼 위·아래로 고른 줄을 옮기고 Enter·Esc 로 닫는다.
  t.core.onKeys((_terminal, keys) => {
    for (const key of keys) {
      if (key === "down") draw({ selected: Math.min(dialog.labels.length, dialog.selected + 1) });
      if (key === "up") draw({ selected: Math.max(1, dialog.selected - 1) });
      if (key === "enter" || key === "esc") leave();
    }
  });
  draw();
  t.core.setStatus(member.id, { state: "blocked", kind: "permission" });
  return { t, member, notices, dialog, draw, leave };
}
const openCard = (t: CoreEnv) => t.waitFor("화면 카드", () => t.store.listOpenToolPermissions()[0]);
const pressed = (t: CoreEnv) => t.core.keys.flatMap(entry => entry.keys);
const reply = (t: CoreEnv, card: Decision, body: Record<string, unknown>) => t.api("POST", `/api/decisions/${card.id}/answer`, body);
const codeOf = async (response: Response) => [response.status, (await response.json() as { code?: string }).code];

describe("화면 카드", () => {
  test("훅이 없는 창을 카드로 띄우고, 고른 선택지로 옮긴 뒤 Enter 를 한 번 보낸다", async () => {
    const { t, notices } = await blocked();
    const card = await openCard(t);
    expect(card.kind).toBe("tool_permission");
    expect(card.toolPermission).toMatchObject({ source: "screen", tool: "Bash", command: "rm -rf build", deletes: true, truncated: false, description: "만든 파일 지우기", expiresAt: null });
    expect(card.options.map(option => option.k)).toEqual(["opt1", "opt2"]);
    const answered = await reply(t, card, { choice: "opt2" });
    expect(answered.status).toBe(200);
    expect(pressed(t)).toEqual(["down", "enter"]);
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "delivered", choice: "opt2" });
    // 카드가 알렸으므로 '승인 대기' 알림을 겹쳐 내지 않는다.
    expect(notices.filter(title => title.includes("승인"))).toEqual(["IAMCEO · 자료 조사 도구 승인"]);
  });
  test("두 번 답해도 키는 한 번만 간다", async () => {
    const { t } = await blocked();
    const card = await openCard(t);
    const [first, second] = await Promise.all([reply(t, card, { choice: "opt1" }), reply(t, card, { choice: "opt1" })]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect((await reply(t, card, { choice: "opt1" })).status).toBe(200);
    expect(await codeOf(await reply(t, card, { choice: "opt2" }))).toEqual([409, "decision_already_answered"]);
    expect(pressed(t)).toEqual(["enter"]);
  });
  test("초읽기 숫자만 바뀌면 같은 카드다", async () => {
    const { t, draw } = await blocked({ note: "Denies automatically in 90s" });
    const card = await openCard(t);
    draw({ note: "Denies automatically in 41s" });
    await Bun.sleep(200);
    expect(t.store.listOpenToolPermissions().map(open => open.id)).toEqual([card.id]);
    expect((await reply(t, card, { choice: "opt1" })).status).toBe(200);
    expect(pressed(t)).toEqual(["enter"]);
  });
  test("첫 키에 사라지는 '스스로 거절' 문단이 있어도 거절이 끝까지 간다(2.1.356 실측)", async () => {
    const { t, draw, dialog } = await blocked({ note: "⚠ Claude Code will automatically block this request in 1:54, to avoid holding up an unattended session\n" });
    const card = await openCard(t);
    const left = Date.parse(card.toolPermission!.expiresAt!) - Date.now();
    expect(left).toBeGreaterThan(100_000); expect(left).toBeLessThan(115_000);
    t.core.onKeys((_terminal, keys) => { for (const key of keys) { if (key === "down") draw({ selected: dialog.selected + 1, note: "" }); if (key === "enter") { t.core.setScreen(card.memberId!, null); t.core.setStatus(card.memberId!, { state: "working" }); } } });
    expect((await reply(t, card, { choice: "opt2" })).status).toBe(200);
    expect(pressed(t)).toEqual(["down", "enter"]);
    expect(t.store.listOpenToolPermissions()).toEqual([]);
  });
  test("창이 바뀌었으면 아무 키도 보내지 않고, 새 창은 새 카드가 된다", async () => {
    const { t, draw } = await blocked({}, { timings: { blockedNoticeMs: 60, screenPromptSweepMs: 400 } });
    const card = await openCard(t);
    draw({ command: "rm -rf dist" });
    expect(await codeOf(await reply(t, card, { choice: "opt1" }))).toEqual([409, "tool_permission_screen_changed"]);
    expect(pressed(t)).toEqual([]);
    expect(t.store.requireDecision(card.id).status).toBe("closed");
    const next = await openCard(t);
    expect(next.toolPermission?.command).toBe("rm -rf dist");
  });
  test("선택지가 옮겨지지 않으면 Enter 를 보내지 않고 카드를 남긴다", async () => {
    const { t, leave } = await blocked();
    const card = await openCard(t);
    t.core.onKeys((_terminal, keys) => { if (keys.includes("enter")) leave(); });
    expect(await codeOf(await reply(t, card, { choice: "opt2" }))).toEqual([503, "tool_permission_not_sent"]);
    expect(pressed(t)).not.toContain("enter");
    expect(t.store.requireDecision(card.id).status).toBe("open");
  }, 15_000);
  test("대표가 터미널을 잡고 있으면 보내지 않고 알린다", async () => {
    const { t, member } = await blocked();
    const card = await openCard(t);
    const lease = await t.runner.terminalControl((t.orch as unknown as { runnerMember(m: Member, p: unknown): Parameters<typeof t.runner.terminalControl>[0] }).runnerMember(t.member(member.id), t.project), { action: "claim" });
    expect(await codeOf(await reply(t, card, { choice: "opt1" }))).toEqual([409, "tool_permission_controlled"]);
    expect(pressed(t)).toEqual([]);
    await t.runner.terminalControl((t.orch as unknown as { runnerMember(m: Member, p: unknown): Parameters<typeof t.runner.terminalControl>[0] }).runnerMember(t.member(member.id), t.project), { action: "release", leaseId: lease.leaseId! });
    expect((await reply(t, card, { choice: "opt1" })).status).toBe(200);
  });
  test("터미널에서 먼저 답해 창이 닫히면 카드도 닫히고 키를 보내지 않는다", async () => {
    const { t, leave } = await blocked();
    const card = await openCard(t);
    leave();
    expect(await codeOf(await reply(t, card, { choice: "opt1" }))).toEqual([409, "tool_permission_screen_changed"]);
    expect(t.store.requireDecision(card.id).status).toBe("closed");
    expect(pressed(t)).toEqual([]);
  });
  test("답하지 않아도 창이 닫히면 카드가 닫힌다", async () => {
    const { t, leave } = await blocked();
    const card = await openCard(t);
    leave();
    await t.waitFor("카드 닫힘", () => t.store.requireDecision(card.id).status === "closed");
  });
  test("Enter 뒤에도 창이 그대로면 다시 보내지 않고 터미널을 확인하라고 알린다", async () => {
    const { t, notices } = await blocked();
    const card = await openCard(t);
    t.core.onKeys(() => {});
    expect((await reply(t, card, { choice: "opt1" })).status).toBe(200);
    expect(notices).toContain("IAMCEO · 자료 조사 확인 필요");
    await Bun.sleep(300);
    expect(pressed(t)).toEqual(["enter"]);
    // 같은 창에 카드를 또 띄우지 않는다.
    expect(t.store.listOpenToolPermissions()).toEqual([]);
  });
  test("Enter 를 보냈는지 모르면 다시 보내지 않고 그 터미널의 입력을 막아 둔다", async () => {
    const { t, member, draw } = await blocked();
    const card = await openCard(t);
    let enters = 0;
    t.core.intercept(call => { if (call.method === "terminal.keys") { enters++; return "drop"; } return undefined; });
    expect((await reply(t, card, { choice: "opt1" })).status).toBe(200);
    await Bun.sleep(300);
    expect(enters).toBe(1);
    expect(t.store.requireDecision(card.id).status).toBe("delivered");
    expect(t.store.listOpenToolPermissions()).toEqual([]);
    const track = () => (t.runner as unknown as { tracks: Map<string, { uncertain: boolean; controlUncertain: boolean }> }).tracks.get(member.id)!;
    expect(track().uncertain).toBe(true);
    // 그 창이 다른 창으로 바뀐 것을 보면 막음을 풀고, 새 창의 카드에는 답할 수 있다.
    t.core.intercept(() => undefined);
    draw({ command: "rm -rf dist" });
    const next = await openCard(t);
    expect(next.toolPermission?.command).toBe("rm -rf dist");
    expect([track().uncertain, track().controlUncertain]).toEqual([false, false]);
    expect((await reply(t, next, { choice: "opt1" })).status).toBe(200);
  }, 15_000);
  test("결과를 모른 뒤 막힘이 풀려도 입력 막음을 푼다", async () => {
    const { t, member, leave } = await blocked();
    const card = await openCard(t);
    t.core.intercept(call => call.method === "terminal.keys" ? "drop" : undefined);
    expect((await reply(t, card, { choice: "opt1" })).status).toBe(200);
    t.core.intercept(() => undefined);
    leave();
    await t.waitFor("막음 풀림", () => !(t.runner as unknown as { tracks: Map<string, { uncertain: boolean }> }).tracks.get(member.id)!.uncertain);
  }, 15_000);
  test("입력이 막힌 터미널에는 카드 대신 터미널에서 답하라고 알린다", async () => {
    const { t, member, notices } = await blocked({}, { timings: { blockedNoticeMs: 300, screenPromptSweepMs: 30 } });
    Object.assign((t.runner as unknown as { tracks: Map<string, object> }).tracks.get(member.id)!, { uncertain: true, controlUncertain: true });
    await t.waitFor("승인 대기 알림", () => notices.some(title => title.includes("승인 대기")));
    await Bun.sleep(400);
    expect(t.store.listOpenToolPermissions()).toEqual([]);
    expect(notices.filter(title => title.includes("승인"))).toHaveLength(1);
  });
  test("여러 개 고르는 창에는 카드를 열지 않는다", async () => {
    const { t, notices } = await blocked({ command: "질문", labels: ["[ ] 파랑", "[ ] 초록", "Submit"] });
    await t.waitFor("승인 대기 알림", () => notices.some(title => title.includes("승인 대기")));
    expect(t.store.listOpenToolPermissions()).toEqual([]);
  });
  test("질문 창의 글 답은 글을 적는 줄로 옮긴 뒤 넣는다", async () => {
    const { t, member, dialog, draw } = await blocked({ command: "질문", labels: ["파랑", "초록", "Type something."] });
    const card = await openCard(t);
    expect(card.options.map(option => option.k)).toEqual(["opt1", "opt2"]);
    expect(card.toolPermission?.acceptsText).toBe(true);
    const turns = t.turns(member.id).length;
    t.core.intercept(call => { if (call.method === "terminal.send") { expect(dialog.selected).toBe(3); draw({ command: "다음 질문", selected: 1 }); return { result: { turn: 1, started: false } }; } return undefined; });
    expect((await reply(t, card, { note: "보라" })).status).toBe(200);
    expect(pressed(t)).toEqual(["down", "down"]);
    expect(t.turns(member.id)).toHaveLength(turns);
  });
  test("선택지를 못 읽은 창은 화면을 그대로 보이고 글을 보낼 수 있다", async () => {
    const { t, member } = await blocked();
    t.core.setScreen(member.id, "이름을 적어 주세요\n\n  이름: _\n");
    const card = await t.waitFor("글 카드", () => t.store.listOpenToolPermissions().find(open => open.toolPermission?.acceptsText));
    expect(card.options.map(option => option.k)).toEqual(["enter", "esc"]);
    expect(card.toolPermission?.screenText).toContain("이름을 적어 주세요");
    const turns = t.turns(member.id).length;
    t.core.setDirectives("hold");
    const sending = reply(t, card, { note: "새 이름" });
    await t.waitFor("글 보냄", () => t.turns(member.id).length > turns);
    t.core.setScreen(member.id, null);
    expect((await sending).status).toBe(200);
    expect(t.turns(member.id).slice(turns).map(turn => turn.prompt)).toEqual(["새 이름"]);
    // 글은 저장하지 않는다. 같은 글의 재전송은 앞 결과를, 다른 글은 409 를 받는다.
    expect(t.store.requireDecision(card.id).note).not.toContain("새 이름");
    expect((await reply(t, card, { note: "새 이름" })).status).toBe(200);
    expect(await codeOf(await reply(t, card, { note: "다른 이름" }))).toEqual([409, "decision_already_answered"]);
    expect(t.turns(member.id)).toHaveLength(turns + 1);
  });
  test("다 보이지 않는 창에는 거절만 보낸다", async () => {
    const { t, member } = await blocked();
    t.core.setScreen(member.id, " 앞이 잘린 명령\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n");
    const card = await t.waitFor("잘린 카드", () => t.store.listOpenToolPermissions().find(open => open.toolPermission?.truncated));
    expect(await codeOf(await reply(t, card, { choice: "opt1" }))).toEqual([409, "tool_permission_truncated"]);
    expect(pressed(t)).toEqual([]);
  });
  test("다른 길이 있는 창(폴더 신뢰)에는 화면 카드를 만들지 않는다", async () => {
    const { t, member } = await blocked({}, { timings: { blockedNoticeMs: 400, screenPromptSweepMs: 30 } });
    t.core.setScreen(member.id, fixture("cli", "claude", "2.1.331", "folder-trust.txt").replaceAll("/private/tmp/iamceo-cli-fixture/work", t.member(member.id).cwd));
    await t.waitFor("폴더 신뢰", () => t.member(member.id).blockedReason === "setup");
    await Bun.sleep(600);
    expect(t.store.listOpenToolPermissions()).toEqual([]);
  });
});

describe("카드로 붙잡지 못하는 창", () => {
  const member = { id: "m", status: "blocked", blockedReason: "permission", cwd: "/tmp" } as Member;
  function watcher(read: () => RunnerScreenPrompt | null) {
    const state = { guides: 0, opened: [] as string[], open: null as string | null };
    const prompts = new ScreenPrompts({ member: () => member, read: async () => read(), answer: async () => "sent", guide: () => { state.guides++; }, settleMs: 60, sweepMs: 10,
      cards: { covers: () => false, screenPrompt: () => state.open ? { decisionId: "d", fingerprint: state.open } : null, closeScreenPrompt: () => { state.open = null; return true; },
        openScreenPrompt: (_member, input) => { state.open = input.fingerprint; state.opened.push(input.fingerprint); return {} as Decision; } } });
    cleanups.push(async () => prompts.dispose());
    return { prompts, state };
  }
  const dialog = (multi = false) => ({ ...screenDialog(dialogScreen(), "claude")!, multi });
  test("지문이 계속 바뀌면 조용히 멈춰 있지 않게 한 번 알리고, 멎으면 카드를 연다", async () => {
    let n = 0, still = false;
    const { prompts, state } = watcher(() => ({ fingerprint: still ? "멎음" : `f${n++}`, dialog: dialog() }));
    prompts.blocked("m");
    await prompts.open("m");
    await Bun.sleep(200);
    expect([state.guides, state.open]).toEqual([1, null]);
    still = true;
    await Bun.sleep(150);
    expect([state.guides, state.open]).toEqual([1, "멎음"]);
  });
  test("막힘 알림 뒤에 뜬 여러 개 고르는 창은 한 번만 알린다. 지난 실행부터 막혀 있던 첫 창은 알리지 않는다", async () => {
    let multi = false;
    const live = watcher(() => ({ fingerprint: multi ? `m${Math.floor(Date.now() / 90)}` : "a", dialog: dialog(multi) }));
    live.prompts.blocked("m");
    expect(await live.prompts.open("m")).toBe(true);
    multi = true;
    await Bun.sleep(400);
    expect([live.state.guides, live.state.open]).toEqual([1, null]);
    const recalled = watcher(() => ({ fingerprint: "a", dialog: dialog(true) }));
    recalled.prompts.blocked("m", true);
    (recalled.prompts as unknown as { watches: Map<string, { guideFrom: number }> }).watches.get("m")!.guideFrom = 0;
    await Bun.sleep(200);
    expect(recalled.state.guides).toBe(0);
  });
});
