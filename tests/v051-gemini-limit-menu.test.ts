// 0.5.1: Antigravity CLI 1.6.6 의 한도 메뉴(12-30 실측 모양, 계정과 오류 번호는 뺐다). 정확히 알아볼 때만 Esc 한 번으로 닫고, 다른 키는 어떤 때도 보내지 않는다.
// 실제 CoreRunner 를 가짜 엔진에 붙인다. 진짜 agy 는 띄우지 않는다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { geminiLimitMenu, geminiScreenCovered, maskLimitScreen } from "../server/gemini-limit-screen.ts";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { CoreRunner, type CoreCompactState } from "../server/runner/core.ts";
import type { CoreError } from "../server/runner/core-client.ts";
import type { RunnerEvent, RunnerMember, StartOpts } from "../server/runner/types.ts";
import { coreSetup, geminiComposerScreen, startFakeCore } from "./fixtures/core-harness.ts";

setDefaultTimeout(60_000);
const RULE = "─".repeat(80);
const PANEL = ["Antigravity CLI  quota limit reached", "Quota limit reached  (Google AI Pro)", "", "> Upgrade to AI Ultra", "  You can upgrade to a Google AI Ultra plan to receive higher rate limits.", "  Add AI credits",
  "  Purchase top-up credits in your browser", "  Switch model", "  Continue with another available model (/model)", "  Not now", "  Wait until quota resets 11:36 PM", "", "Keyboard: ↑/↓ Navigate  enter Select  esc Close"];
const screen = (panel: string[] = PANEL, draft = "", history = "  전단지 문구를 고쳤습니다.\n") => `${history}\n${RULE}\n> ${draft}\n${RULE}\n${panel.join("\n")}\n\nIAMCEO · Gemini Neon (Low) · ctx 44%\n`;
const MENU = screen(), without = (part: string) => PANEL.filter(row => !row.includes(part));
const UNKNOWN = screen(["What's new in this version", "> Got it", "Keyboard: enter Select  esc Close"]);

describe("한도 메뉴 알아보기", () => {
  test("입력칸이 비어 있고 머리글·Not now·esc Close 가 함께 있을 때만 한도 메뉴다", () => {
    expect(geminiLimitMenu(MENU)).toMatchObject({ resetsAt: null }); expect(geminiLimitMenu(MENU)!.raw).toContain("Not now");
    expect(geminiLimitMenu(screen(without("Antigravity CLI")))).not.toBeNull();
    expect(geminiLimitMenu(MENU)!.fingerprint).toBe(geminiLimitMenu(screen(PANEL, "", "  다른 대화\n"))!.fingerprint);
  });
  test("다른 모양이면 아니다", () => {
    const quoted = `${PANEL.join("\n")}\n`;
    for (const [what, text] of Object.entries({
      "쓰던 글": screen(PANEL, "이 글은 아직"), "머리글 없음": screen(without("Quota limit reached  ")), "esc 안내 없음": screen(without("Keyboard:")), "다른 안내": screen(PANEL.map(row => row.replace("esc Close", "esc Exit"))),
      "Not now 없음": screen(without("Not now")), "고른 줄 둘": screen(PANEL.map(row => row.replace("  Switch model", "> Switch model"))), "고른 줄 없음": screen(PANEL.map(row => row.replace("> Upgrade", "  Upgrade"))),
      "모르는 창": UNKNOWN, "대화에 인용된 글": geminiComposerScreen(quoted), "인용된 글과 쓰던 글": geminiComposerScreen(quoted, "이거 뭐예요?"), "일하는 중": geminiComposerScreen(quoted, "", undefined, "⣻  Generating..."), "입력칸 없음": PANEL.join("\n"), "빈 화면": "", "색 코드": `\x1b[1m${MENU}`,
    })) expect([what, geminiLimitMenu(text)]).toEqual([what, null]);
  });
  /** 좁은 터미널에서 그 폭으로 접힌 화면. 가로줄은 폭만큼 그려진다. */
  const folded = (cols: number) => MENU.split("\n").flatMap(row => /^─+$/.test(row) ? ["─".repeat(cols)] : row.match(new RegExp(`.{1,${cols}}`, "gu")) ?? [""]).join("\n");
  test("줄이 접힐 만큼 좁으면 모르는 창이다. 접히지 않으면 폭과 상관없이 알아본다", () => {
    for (const cols of [160, 100, 76]) expect([cols, geminiLimitMenu(folded(cols)) !== null]).toEqual([cols, true]);
    for (const cols of [46, 40, 32, 24]) { expect([cols, geminiLimitMenu(folded(cols))]).toEqual([cols, null]); expect([cols, geminiScreenCovered(folded(cols))]).toEqual([cols, true]); }
  });
  test("요금제에 따라 항목이 적어도 Not now 가 있으면 알아보고, Not now 가 없으면 모르는 창이다", () => {
    const less = (...parts: string[]) => screen(PANEL.filter(row => !parts.some(part => row.includes(part))));
    for (const text of [less("Add AI credits", "Purchase top-up"), less("Switch model", "Continue with"), screen(["Quota limit reached", "", "> Not now", "  Wait until quota resets 11:36 PM", "", PANEL.at(-1)!])]) expect(geminiLimitMenu(text)?.raw).toContain("Not now");
    expect(geminiLimitMenu(less("Not now", "Wait until"))).toBeNull();
  });
  test("진짜 agy 화면 견본(승인 창, 폴더 신뢰 창, 일하는 중, 쓰던 글, 다른 메뉴)은 하나도 한도 메뉴로 보지 않는다", () => {
    const dir = join(import.meta.dir, "fixtures/cli/gemini"), names = readdirSync(dir).flatMap(version => readdirSync(join(dir, version)).filter(name => name.endsWith(".txt")).map(name => `${version}/${name}`));
    expect(names.length).toBeGreaterThan(40); expect(names.filter(name => geminiLimitMenu(readFileSync(join(dir, name), "utf8")))).toEqual([]);
    // 앞 대화에 메뉴가 그대로 인용돼 있고 그 아래에 지금 화면이 있어도 같다.
    expect(names.filter(name => geminiLimitMenu(`${MENU}\n${readFileSync(join(dir, name), "utf8")}`))).toEqual([]);
  });
  test("입력칸을 가린 화면으로는 여전히 본다. 저장할 때 오류 번호를 가린다", () => {
    expect(geminiScreenCovered(MENU)).toBe(true); expect(geminiScreenCovered(UNKNOWN)).toBe(true); expect(geminiScreenCovered(geminiComposerScreen())).toBe(false);
    expect(maskLimitScreen("  Error ID: abc-123\n")).toBe("  Error ID: ***\n");
  });
});

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });
/** 턴 하나를 마치고 쉬는 Gemini 팀장. shown.shut 이 참이면 Esc 가 메뉴를 닫는다(lag 밀리초 뒤에). */
async function world(state: "idle" | "error" = "error") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-menu-"))), dirs = { claudeHome: join(home, "claude"), codexHome: join(home, "codex"), geminiHome: join(home, "gemini") }, run = join(home, "run");
  for (const dir of [...Object.values(dirs), run]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const core = await startFakeCore({ claudeHome: dirs.claudeHome, geminiHome: dirs.geminiHome, contextHome: home });
  const member: RunnerMember = { id: "m_menu", sessionGeneration: 1, projectId: "p_one", cli: "gemini", handle: "gem", name: "자료 조사", cwd: home, sessionId: null, paneId: null, model: null, effort: null, subagentModel: null, permissionMode: "bypassPermissions", kind: "worker" };
  const opts: StartOpts = { systemPromptFile: join(run, "rules.md"), mcpConfigFile: join(run, "mcp.json"), resume: false };
  writeFileSync(opts.systemPromptFile, "시험 팀장이다.\n"); writeFileSync(opts.mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { command: "/bin/echo", args: ["bridge"], env: { IAMCEO_TOKEN: "t", IAMCEO_URL: "http://127.0.0.1:1" } } } }), { mode: 0o600 });
  const compacts = new Map<string, CoreCompactState>(), runner = new CoreRunner({ socketPath: core.socketPath, claudeBin: "/usr/bin/false", codexBin: "/usr/bin/false", geminiBin: "/usr/bin/false", ...dirs, contextHome: home }, { pollMs: 20, rpcTimeoutMs: 2000, sendTimeoutMs: 2000, contextTimeoutMs: 300, hookShadow: false, usageLimitCloseTimeoutMs: 400, compactStore: { load: id => compacts.get(id) ?? null, save: (id, value) => { compacts.set(id, structuredClone(value)); } } });
  const events: RunnerEvent[] = []; runner.on(event => events.push(event));
  cleanups.push(async () => { await runner.shutdown(); await core.stop(); rmSync(home, { recursive: true, force: true }); });
  const until = async (what: string, ok: () => unknown, ms = 5000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error(`시간 초과: ${what}`); await Bun.sleep(10); } };
  const started = await runner.start(member, opts), first = { ...member, paneId: started.paneId };
  expect(await runner.send(first, "첫 일", opts)).toMatchObject({ ok: true });
  await until("턴 끝", () => events.some(e => e.type === "turn_end")); await until("대화 id", () => runner.observationState(member.id)?.identity.sessionId);
  const live = { ...first, sessionId: runner.observationState(member.id)!.identity.sessionId };
  const shown = { shut: true, lag: 0 };
  core.onKeys((_terminal, pressed) => { if (shown.shut && pressed.includes("esc")) { if (shown.lag) setTimeout(() => core.setScreen(member.id, null), shown.lag); else core.setScreen(member.id, null); } });
  const base = core.keys.length;
  const f = { core, runner, events, live, opts, shown, until,
    /** 메뉴가 뜬 뒤 눌린 키를 차례대로. */
    pressed: () => core.keys.slice(base).flatMap(k => k.keys),
    async show(text: string) { core.setScreen(member.id, text); if (state === "error") core.setStatus(member.id, { state: "error", msg: "You've reached your Google AI Pro quota limit." }); await Bun.sleep(80); },
    stop: () => runner.stop(live, { whileWorking: false }).then(() => null, (error: unknown) => error as CoreError),
    alive: () => core.terminalOf(member.id)!.state === "live", turns: () => core.turns(member.id).map(t => t.prompt),
    lease: () => (runner as unknown as { leases: Map<string, unknown> }).leases.set(member.id, { memberId: member.id, leaseId: "lease", expiresAt: Date.now() + 60_000 }) };
  return f;
}

describe("세션 끝내기(비서의 AI 바꾸기, 팀장의 모델·AI 바꾸기, 재우기)", () => {
  test("한도 메뉴면 Esc 한 번으로 닫고, 빈 입력칸을 본 뒤 끝낸다", async () => {
    for (const lag of [0, 150]) { const f = await world(); f.shown.lag = lag; await f.show(MENU); expect(await f.stop()).toBeNull(); expect(f.pressed()).toEqual(["esc"]); expect(f.alive()).toBe(false); }
  });
  test("모르는 창이면 키를 보내지 않고, 입력칸이 가려졌다고 알린다", async () => {
    const f = await world(); await f.show(UNKNOWN);
    expect(await f.stop()).toMatchObject({ kind: "input_busy", reason: "close_screen_covered" }); expect(f.pressed()).toEqual([]); expect(f.alive()).toBe(true);
  });
  test("쓰던 글이 있으면 키를 보내지 않고 그 글을 지킨다", async () => {
    for (const text of [screen(PANEL, "이 글은 아직"), geminiComposerScreen("", "이 글은 아직")]) {
      const f = await world(); await f.show(text); const error = await f.stop();
      expect(error).toMatchObject({ kind: "input_busy", reason: text.includes("Keyboard:") ? "close_screen_covered" : "close_draft_typed" }); expect(f.pressed()).toEqual([]); expect(f.alive()).toBe(true); expect(f.core.screenOf(f.live.id)).toContain("이 글은 아직");
    }
  });
  test("Esc 를 눌러도 닫히지 않으면 한 번만 누르고 그만둔다", async () => {
    const f = await world(); f.shown.shut = false; await f.show(MENU);
    expect(await f.stop()).toMatchObject({ reason: "close_screen_covered" }); expect(f.pressed()).toEqual(["esc"]); expect(f.alive()).toBe(true);
  });
  test("대표가 터미널을 직접 조작하고 있으면 누르지 않는다", async () => {
    const f = await world(); await f.show(MENU); f.lease();
    expect(await f.stop()).not.toBeNull(); const { menu } = await f.runner.usageLimitSnapshot(f.live);
    expect(await f.runner.dismissUsageLimit(f.live, menu!.fingerprint)).toMatchObject({ ok: false }); expect(await f.runner.send(f.live, "둘째 일", f.opts)).toMatchObject({ ok: false }); expect(f.pressed()).toEqual([]); expect(f.alive()).toBe(true);
  });
  test("일하는 중이면 창이 있든 없든 busy 다", async () => {
    const f = await world(); await f.show(MENU); f.core.setStatus(f.live.id, { state: "working" }); await Bun.sleep(60);
    expect(await f.stop()).toMatchObject({ kind: "busy" }); expect(f.pressed()).toEqual([]);
  });
  test("승인을 묻는 중이라고 알리면 화면에 메뉴가 보여도 어느 길로도 누르지 않는다", async () => {
    const f = await world("idle"); await f.show(MENU); const { menu } = await f.runner.usageLimitSnapshot(f.live);
    f.core.setStatus(f.live.id, { state: "blocked", kind: "permission", msg: "Run command?" } as never); await Bun.sleep(60);
    expect(await f.stop()).toMatchObject({ kind: "busy" }); expect(await f.runner.dismissUsageLimit(f.live, menu!.fingerprint)).toMatchObject({ ok: false });
    expect(await f.runner.send(f.live, "둘째 일", f.opts)).toMatchObject({ ok: false, reason: "blocked" }); expect(f.pressed()).toEqual([]);
  });
  test("다른 입력이 들어가는 중이면 확인만 하는 쪽(보관하기 앞)은 누르지 않는다", async () => {
    const f = await world(); await f.show(MENU); const sending = (f.runner as unknown as { sending: Set<string> }).sending; sending.add(f.live.id);
    expect(await f.runner.checkStop(f.live, { whileWorking: false }).then(() => null, (e: unknown) => e)).toMatchObject({ kind: "busy" }); expect(f.pressed()).toEqual([]);
    sending.delete(f.live.id); await f.runner.checkStop(f.live, { whileWorking: false }); expect(f.pressed()).toEqual(["esc"]); expect(sending.has(f.live.id)).toBe(false);
  });
  test("닫히는 사이 CLI 가 상태를 새로 알려도 닫힌 것으로 본다", async () => {
    const f = await world(); await f.show(MENU); let changed = 0;
    // 메뉴가 닫힌 뒤 화면을 읽는 바로 그 사이에 상태가 바뀐다.
    const inner = f.runner as unknown as { call: (method: string, ...rest: unknown[]) => Promise<unknown>; tracks: Map<string, { epoch: number }> }, call = inner.call.bind(f.runner);
    inner.call = async (method, ...rest) => { const done = await call(method, ...rest); if (method === "terminal.read" && f.pressed().length && changed < 2) { changed++; inner.tracks.get(f.live.id)!.epoch++; } return done; };
    expect(await f.stop()).toBeNull(); expect(changed).toBe(2); expect(f.pressed()).toEqual(["esc"]);
  });
  test("가린 창을 닫거나 쓰던 글을 지우면 입력칸이 비었다고 바로 알린다", async () => {
    for (const text of [UNKNOWN, geminiComposerScreen("", "이 글은 아직")]) {
      const f = await world("idle"); await f.show(text); await f.stop(); const ready = () => f.events.filter(e => e.type === "input_ready").length, n = ready();
      await Bun.sleep(80); expect(ready()).toBe(n); f.core.setScreen(f.live.id, null); await f.until("알림", () => ready() > n);
    }
  });
});

describe("메뉴가 남은 채 한도가 풀렸을 때", () => {
  test("이어 가기는 같은 메뉴일 때만 Esc 한 번으로 닫는다", async () => {
    const f = await world(); await f.show(MENU); expect(await f.runner.dismissUsageLimit(f.live, "다른 창")).toMatchObject({ ok: false }); expect(f.pressed()).toEqual([]);
    const { menu } = await f.runner.usageLimitSnapshot(f.live); expect(await f.runner.dismissUsageLimit(f.live, menu!.fingerprint)).toEqual({ ok: true }); expect(f.pressed()).toEqual(["esc"]); expect((await f.runner.usageLimitSnapshot(f.live)).menu).toBeNull();
  });
  test("글을 넣을 때 메뉴를 닫고 그 글을 한 번 넣는다", async () => {
    for (const state of ["idle", "error"] as const) {
      const f = await world(state); await f.show(MENU);
      expect(f.runner.composerUnidentified(f.live.id)).toBe(false); // 입력칸을 못 본 것으로 치면 글이 넣는 데까지 가지 못한다.
      expect(await f.runner.send(f.live, "대표의 글", f.opts)).toMatchObject({ ok: true }); expect(f.pressed()).toEqual(["esc"]); await f.until("받음", () => f.turns().length === 2); expect(f.turns()[1]).toContain("대표의 글");
    }
  });
  test("닫히지 않거나 모르는 창이면 글을 넣지 않고 다시 하게 둔다", async () => {
    const f = await world(); f.shown.shut = false; await f.show(MENU); expect(await f.runner.send(f.live, "대표의 글", f.opts)).toMatchObject({ ok: false, reason: "input_busy", retryable: true }); expect(f.pressed()).toEqual(["esc"]);
    const g = await world(); await g.show(UNKNOWN); expect(await g.runner.send(g.live, "대표의 글", g.opts)).toMatchObject({ ok: false, reason: "input_busy" }); expect(g.pressed()).toEqual([]); expect([f.turns().length, g.turns().length]).toEqual([1, 1]);
  });
  test("압축도 메뉴를 닫고 한다", async () => { const f = await world("idle"); await f.show(MENU); await f.runner.compact(f.live, "", f.opts); expect(f.pressed()).toEqual(["esc"]); expect(f.core.calls.some(c => c.method === "terminal.send" && String(c.params.text).trim() === "/compact")).toBe(true); });
});

describe("팀장(서버까지)", () => {
  const lead = async () => {
    const t = await coreSetup({ agentTools: { listAgentTools: () => [], handleAgentTool: async () => ({ text: "" }) }, runnerDeps: { usageLimitCloseTimeoutMs: 400 } }); cleanups.push(() => t.close());
    const member = (await t.orch.addMember(t.project.id, { name: "자료 조사", handle: "research", role: "조사", cli: "gemini" })).member; await t.idle(member.id);
    t.core.onKeys((_terminal, pressed) => { if (pressed.includes("esc") && geminiLimitMenu(t.core.screenOf(member.id))) t.core.setScreen(member.id, null); });
    return { t, id: member.id, base: t.core.keys.length, pressed: (from: number) => t.core.keys.slice(from).flatMap(k => k.keys) };
  };
  const change = async (t: Awaited<ReturnType<typeof lead>>["t"], id: string, patch: { cli?: "claude"; modelOverride?: string | null }) => { for (let i = 0; ; i++) { try { return await t.orch.patchMemberConfig(id, patch); } catch (e) { if ((e as { code?: string }).code !== "cli_switch_busy" || i > 100) throw e; await Bun.sleep(20); } } };
  test("한도 메뉴가 떠 있어도 모델과 AI 를 바꾼다. 누른 키는 Esc 하나다", async () => {
    for (const patch of [{ modelOverride: "gemini-4-argon" }, { cli: "claude" as const, modelOverride: null }]) {
      const { t, id } = await lead(); t.core.setScreen(id, MENU); await Bun.sleep(60); const from = t.core.keys.length;
      await change(t, id, patch); expect(t.member(id)).toMatchObject(patch); expect(t.core.keys.slice(from).flatMap(k => k.keys)).toEqual(["esc"]);
    }
  });
  test("모르는 창이면 바꾸지 않고 창을 닫아 달라고 말한다", async () => {
    const { t, id, pressed } = await lead(); t.core.setScreen(id, UNKNOWN); await Bun.sleep(60); const from = t.core.keys.length;
    expect(await change(t, id, { modelOverride: "gemini-4-argon" }).catch((e: unknown) => e)).toMatchObject({ status: 409, code: "close_draft_present", reason: "close_screen_covered" }); expect(pressed(from)).toEqual([]);
  });
  test("한도가 풀린 뒤 메뉴가 남아 있어도 대표가 보낸 글이 들어간다", async () => {
    const { t, id } = await lead(); t.core.setScreen(id, MENU); await Bun.sleep(80); const from = t.core.keys.length;
    await t.orch.sendUserMessage(t.project.id, { text: "이제 이어서 해 주세요", targetMemberId: id } as never);
    await t.waitFor("글이 들어감", () => t.turns(id).some(turn => turn.prompt.includes("이제 이어서 해 주세요"))); expect(t.turns(id).filter(turn => turn.prompt.includes("이제 이어서 해 주세요"))).toHaveLength(1);
    expect(t.core.keys.slice(from).flatMap(k => k.keys).every(key => key === "esc")).toBe(true);
  });
});

describe("비서(서버와 실행기까지)", () => {
  /** Gemini 비서가 대표의 말에 답하다 한도에 걸리고 그 자리에 메뉴가 뜬다. 빌린 Claude 는 답한다. */
  const limited = async (text: string) => {
    let id = ""; const asked: string[] = [], pressed: string[] = [];
    const t = await coreSetup({ secretaryAlways: true, live: false, agentTools: { listAgentTools, handleAgentTool }, runnerDeps: { usageLimitCloseTimeoutMs: 400 }, timings: { tickMs: 100, healthMs: 40, retryMs: 30 },
      onTurn: async ctx => {
        if (ctx.memberId !== id) return true;
        const cli = t.member(id).cli; asked.push(`${cli}:${/전단지 봐 줘|글꼴이 없습니다/.exec(ctx.prompt)?.[0] ?? ""}`);
        if (cli === "gemini") { t.core.setScreen(id, text); throw new Error("You've reached your Google AI Pro quota limit."); }
        await ctx.tool("post", { kind: "진행", title: "네, 봤어요" }); return true;
      } });
    cleanups.push(() => t.close());
    t.core.onKeys((terminal, keys) => { if (terminal.labels?.["iamceo.member"] === id) { pressed.push(...keys); if (keys.includes("esc") && geminiLimitMenu(t.core.screenOf(id))) t.core.setScreen(id, null); } });
    t.orch.secretaryAiState = async one => one === "codex" ? "not_installed" : "ready"; t.orch.secretaryAiKnown = one => one === "codex" ? "not_installed" : "ready";
    await t.orch.initializeRuntime(); await t.orch.recover();
    t.store.patchSettings({ secretaryAutoSwitch: { on: true, ais: ["gemini", "claude"] } });
    const project = t.store.createProject({ name: "전단지", cwd: realpathSync(mkdtempSync(join(tmpdir(), "iamceo-menu-p-"))), runnerEnabled: true }); cleanups.push(() => rmSync(project.cwd, { recursive: true, force: true }));
    t.orch.adoption.created(project.id, "gemini"); await t.orch.startConductor(project.id); await t.waitFor("비서", () => t.store.getSecretary(project.id)?.paneId, 15_000); id = t.store.getSecretary(project.id)!.id;
    await t.orch.sendUserMessage(project.id, { text: "전단지 봐 줘" });
    return { t, id, project, asked, pressed };
  };
  test("한도 메뉴가 떠도 저절로 닫고 다른 AI 로 바꿔 대표의 말에 답한다. 누른 키는 Esc 하나다", async () => {
    const { t, id, project, asked, pressed } = await limited(MENU);
    await t.waitFor("답", () => t.store.listMessages(project.id).some(m => m.title === "네, 봤어요"), 20_000);
    expect(t.member(id).cli).toBe("claude"); expect(asked.slice(0, 2)).toEqual(["gemini:전단지 봐 줘", "claude:전단지 봐 줘"]); expect(pressed.filter(key => key === "esc")).toHaveLength(1); expect(pressed).toEqual(["esc"]);
    expect(t.store.listMessages(project.id).filter(m => m.secretaryAi).map(m => m.secretaryAi!.event)).toEqual(["switched"]);
  });
  test("모르는 창이면 키를 보내지 않고 할 일을 말한다. 대표가 닫으면 바로 바꾼다", async () => {
    const { t, id, project, pressed } = await limited(UNKNOWN); const codes = () => t.store.listMessages(project.id).filter(m => m.secretaryAi).map(m => m.textCode);
    await t.waitFor("안내", () => codes().includes("chat.secretary_ai_covered"), 20_000); expect(t.member(id).cli).toBe("gemini"); expect(pressed).toEqual([]);
    t.core.setScreen(id, null); await t.waitFor("답", () => t.store.listMessages(project.id).some(m => m.title === "네, 봤어요"), 20_000); expect(t.member(id).cli).toBe("claude"); expect(pressed).toEqual([]);
  });
});
