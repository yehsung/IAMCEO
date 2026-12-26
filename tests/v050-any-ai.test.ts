// 0.5.0: Claude 만, Codex 만, Gemini 만 있는 Mac 에서 저마다 처음부터 끝까지 막히지 않는다.
// 본사 첫 글 → 새 프로젝트 → 비서에게 말하기 → PM 이 팀장에게 맡기기 → 결재 답 → 자료.
// 설치·로그인은 가짜 실행 파일을 진짜 계정 읽기(CliLogins)로 읽고, 세션은 가짜 core 가 흉내 낸다. 진짜 AI 의 판단은 여기서 보지 않는다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { CliLogins } from "../server/cli-login.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { CLI_PROVIDERS, type CliProvider, type Project } from "../shared/types.ts";
import { coreSetup, type CoreEnv, type CoreSetupOptions, type FakeTurnContext } from "./fixtures/core-harness.ts";

setDefaultTimeout(60_000);
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await Promise.resolve(close()).catch(() => {}); });

/** 계정을 묻는 명령에만 답하는 가짜 실행 파일. 같은 폴더에 `<이름>.out` 이 있으면 로그인하지 않은 것이다. */
const SCRIPT: Record<CliProvider, string> = {
  claude: `[ -e "$0.out" ] && echo '{"loggedIn":false}' || echo '{"loggedIn":true,"email":"a@example.com","orgId":"o1","authMethod":"claude.ai"}'`,
  codex: `if [ -e "$0.out" ]; then echo 'Not logged in' >&2; exit 1; fi; echo 'Logged in using ChatGPT' >&2`,
  gemini: `if [ -e "$0.out" ]; then echo 'Error: not logged in. Please sign in' >&2; exit 1; fi; printf 'gemini-4-neon\\n'`,
};
const PROGRAM: Record<CliProvider, string> = { claude: "claude", codex: "codex", gemini: "agy" };

interface Mac extends CoreEnv { install(cli: CliProvider, signedIn?: boolean): void; uninstall(cli: CliProvider): void; signIn(cli: CliProvider): Promise<void>; hq(): Project }
/** 적은 AI 만 깔린 Mac 의 새 서버. */
async function mac(installed: Partial<Record<CliProvider, "in" | "out">>, onTurn?: (ctx: FakeTurnContext, t: () => Mac) => Promise<boolean | void> | boolean | void, more: CoreSetupOptions = {}): Promise<Mac> {
  let self: Mac | null = null;
  const t = await coreSetup({ live: false, secretaryAlways: true, agentTools: { listAgentTools, handleAgentTool }, ...more, timings: { tickMs: 100, healthMs: 40, retryMs: 30, ...more.timings }, fake: { checksStart: true, codexRecords: true, ...more.fake },
    onTurn: ctx => onTurn?.(ctx, () => self!) });
  cleanups.push(() => t.close());
  const bin = join(t.home, "bin");
  mkdirSync(bin, { recursive: true });
  const at = (cli: CliProvider) => join(bin, PROGRAM[cli]);
  const paths = { claudeBin: at("claude"), codexBin: at("codex"), geminiBin: at("gemini") };
  Object.assign(t.config, paths);
  Object.assign((t.runner as unknown as { options: Record<string, string> }).options, paths);
  const install = (cli: CliProvider, signedIn = true) => {
    if (!signedIn) writeFileSync(`${at(cli)}.out`, "");
    writeFileSync(at(cli), `#!/bin/sh\n${SCRIPT[cli]}\n`); chmodSync(at(cli), 0o755);
  };
  for (const [cli, state] of Object.entries(installed)) install(cli as CliProvider, state === "in");
  const logins = new CliLogins({ ...paths, claudeHome: t.config.claudeHome, codexHome: t.config.codexHome, geminiHome: t.config.geminiHome, runDir: join(t.home, "run"), env: { HOME: t.home, USER: "tester", PATH: "/usr/bin:/bin" },
    onLoggedIn: (cli, after, before) => t.orch.cliLoggedIn(cli, after, before), onAccountSeen: (cli, identity, relogin) => t.orch.cliAccountSeen(cli, identity, relogin), onUsable: () => t.orch.secretaryAiFound() });
  cleanups.push(() => logins.close());
  t.orch.secretaryAiState = (cli, fresh, waitMs) => logins.readiness(cli, waitMs ?? 5000, fresh);
  t.orch.secretaryAiKnown = cli => logins.knownReadiness(cli);
  self = { ...t, install, hq: () => t.store.listProjects().find(p => p.isHq)!,
    uninstall: cli => unlinkSync(at(cli)), signIn: async cli => { unlinkSync(`${at(cli)}.out`); await logins.accounts(true); } };
  await t.orch.initializeRuntime();
  await t.orch.recover();
  return self;
}
const say = async (t: Mac, projectId: string, text: string) => {
  const sent = await t.api("POST", `/api/projects/${projectId}/messages`, { text });
  expect(sent.status).toBeLessThan(300);
  return (await sent.json() as { id: string }).id;
};
const delivered = (t: Mac, id: string) => t.waitFor(`전달(${t.store.getMessage(id)?.deliveryNote ?? "까닭 없음"})`, () => t.store.getMessage(id)?.delivery === "delivered", 15_000);

/** 정해 둔 말에만 움직이는 가짜 AI: 비서는 요청을 넘기고, PM 은 팀장을 띄우고, 팀장은 결재를 묻고 답을 받으면 자료를 올린다. */
async function staff(ctx: FakeTurnContext, t: () => Mac): Promise<boolean> {
  const member = ctx.memberId ? t().store.getMember(ctx.memberId) : null;
  if (!member) return true;
  if (member.kind === "root") { await ctx.tool("post", { kind: "완료", title: "네, 무엇을 만들까요?" }); ctx.say("네."); return true; }
  if (member.kind === "secretary" && ctx.prompt.includes("소개 글을 써 주세요")) {
    const said = t().store.listMessages(member.projectId, { limit: 50 }).find(m => m.mine && m.body.includes("소개 글을 써 주세요"))!;
    await ctx.tool("request", { action: "create", source_message_ids: [said.id], reply: "네, 맡겼어요." });
  } else if (member.kind === "conductor" && /소개 글을 써 주세요/.test(ctx.prompt) && !t().store.listMembers(member.projectId).some(m => m.kind === "worker")) {
    const rq = /#(rq_[A-Za-z0-9_-]+)/.exec(ctx.prompt)?.[1];
    await ctx.tool("team_add", { name: "소개 글", role: "소개 글 쓰기", first_instruction: "소개 글을 쓰세요. 말투는 대표에게 물어보세요", ...(rq ? { request_id: rq } : {}) });
  } else if (member.kind === "worker" && ctx.prompt.includes("소개 글을 쓰세요")) {
    await ctx.tool("ask", { title: "말투", detail: "소개 글의 말투를 정해 주세요", options: [{ k: "a", label: "부드럽게" }, { k: "b", label: "딱딱하게" }], rec: "a" });
  } else if (member.kind === "worker" && ctx.prompt.includes("부드럽게")) {
    const made = await ctx.tool("file", { title: "소개 글", content: "# 소개\n\n안녕하세요." });
    const id = /#(f_[A-Za-z0-9_-]+)/.exec(made)?.[1];
    await ctx.tool("post", { kind: "완료", title: "소개 글을 썼습니다", ...(id ? { file_ids: [id] } : {}) });
  }
  ctx.say("네.");
  return true;
}

async function wholeWay(t: Mac, cli: CliProvider): Promise<void> {
  await t.waitFor("본사의 답", () => t.store.listMessages(t.hq().id).some(m => m.title === "네, 무엇을 만들까요?" && m.memberId === t.store.getConductor(t.hq().id)!.id));
  const cwd = join(t.home, "새 일");
  mkdirSync(cwd);
  const made = await t.api("POST", "/api/projects", { name: "새 일", cwd, startConductor: true });
  expect(await made.json()).toMatchObject({ name: "새 일" });
  expect(made.status).toBe(200);
  const project = t.store.listProjects().find(p => p.name === "새 일")!;
  expect(t.store.chiefCli(project.id)).toBe(cli);
  await delivered(t, await say(t, project.id, "소개 글을 써 주세요"));
  const card = await t.waitFor("결재", () => t.store.listDecisions(project.id).find(d => d.title === "말투"), 20_000);
  expect((await t.api("POST", `/api/decisions/${card.id}/answer`, { choice: "a" })).status).toBe(200);
  await t.waitFor("자료", () => t.store.listFiles(project.id).some(f => f.title === "소개 글"), 20_000);
  const people = t.store.listMembers(project.id);
  expect(people.map(m => m.kind).sort()).toEqual(["conductor", "secretary", "worker"]);
  expect(new Set(people.map(m => m.cli))).toEqual(new Set([cli]));
  // 띄운 CLI 는 모두 그 AI 다. 다른 AI 의 모델·생각 깊이가 넘어가지 않는다.
  for (const run of t.runs()) {
    expect(run.cli).toBe(cli);
    expect(run.argv[0]).toBe(join(t.home, "bin", PROGRAM[cli]));
    if (cli !== "claude") expect(run.argv.filter(arg => /^(?:claude-|opus|sonnet|haiku)/.test(arg))).toEqual([]);
  }
}

for (const cli of CLI_PROVIDERS) describe(`${cli} 만 있는 Mac`, () => {
  test("본사 첫 글부터 자료까지 그 AI 하나로 끝난다", async () => {
    const t = await mac({ [cli]: "in" }, staff);
    await delivered(t, await say(t, t.hq().id, "안녕하세요"));
    expect(t.store.getConductor(t.hq().id)).toMatchObject({ kind: "root", cli });
    await wholeWay(t, cli);
  });

  test("아무것도 없다가 설치하고 로그인하면, 기다리던 글이 저절로 전달되고 끝까지 간다", async () => {
    const t = await mac({}, staff);
    const waiting = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보류", () => t.store.getMessage(waiting)?.delivery === "held");
    expect(t.store.getMessage(waiting)).toMatchObject({ deliveryNote: ERROR_CODES.held_ai_missing.ko, deliveryCode: "held_ai_missing" });
    expect(t.runs()).toEqual([]);
    t.install(cli);
    await delivered(t, waiting);
    expect(t.store.getConductor(t.hq().id)).toMatchObject({ cli });
    await wholeWay(t, cli);
  });
});

const lead = (t: Mac, projectId = t.hq().id) => t.store.getConductor(projectId);

describe("여럿이 있거나 로그인이 남았을 때", () => {
  test.each<[string, Partial<Record<CliProvider, "in" | "out">>, CliProvider]>([
    ["셋 다 로그인돼 있으면 지금의 기본(Claude)", { claude: "in", codex: "in", gemini: "in" }, "claude"],
    ["Claude 가 로그인되지 않았으면 로그인된 Codex", { claude: "out", codex: "in", gemini: "in" }, "codex"],
    ["로그인된 것이 Gemini 뿐이면 Gemini", { claude: "out", codex: "out", gemini: "in" }, "gemini"],
    ["아무것도 로그인되지 않았으면 깔려 있는 것 가운데 기본", { codex: "out", gemini: "out" }, "codex"],
  ])("%s", async (_name, installed, cli) => {
    const t = await mac(installed, staff);
    await delivered(t, await say(t, t.hq().id, "안녕하세요"));
    expect(lead(t)).toMatchObject({ cli });
    const cwd = join(t.home, "새 일");
    mkdirSync(cwd);
    await t.api("POST", "/api/projects", { name: "새 일", cwd, startConductor: true });
    expect(lead(t, t.store.listProjects().find(p => p.name === "새 일")!.id)).toMatchObject({ cli });
  });

  test("로그인하지 않은 Claude 앞에서 멈춘 본사는, 다른 AI 에 로그인하면 그 AI 로 바꿔 기다리던 글을 받는다", async () => {
    const t = await mac({ claude: "out", codex: "out" }, staff, { fake: { startState: null }, timings: { startGraceMs: 100, blockedNoticeMs: 60 }, runnerDeps: { startNotReadyMs: 60, loginState: () => "no" } });
    const waiting = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("로그인을 기다림", () => t.store.getMessage(waiting)?.deliveryCode === "held_login");
    expect(lead(t)).toMatchObject({ cli: "claude" });
    await t.signIn("codex");
    const run = await t.waitFor("Codex 로 다시 열기", () => t.runs(lead(t)!.id).find(r => r.cli === "codex"));
    expect(run.argv.filter(arg => arg === "--model")).toEqual([]);
    await t.waitFor("터미널", () => lead(t)!.paneId === run.terminal);
    t.core.setStatus(lead(t)!.id, { state: "idle", app: "codex" });
    await delivered(t, waiting);
  });

  test("말한 적이 있는 본사와 대표가 고른 AI 는 그 AI 를 못 쓰게 되어도 바꾸지 않는다", async () => {
    const t = await mac({ claude: "in", codex: "in" }, staff);
    await delivered(t, await say(t, t.hq().id, "안녕하세요"));
    const cwd = join(t.home, "고른 일");
    mkdirSync(cwd);
    t.uninstall("claude");
    const made = await t.api("POST", "/api/projects", { name: "고른 일", cwd, startConductor: true, chiefCli: "claude" });
    expect(await made.json()).toMatchObject({ reason: "claude_not_installed" });
    expect(t.store.chiefCli(t.store.listProjects().find(p => p.name === "고른 일")!.id)).toBe("claude");
    await t.idle(lead(t)!.id);
    // 전달 확인이 끝나기 전에는 재우지 않는다(sleep_delivery_unknown): 실행이 닫힐 때까지 기다린다.
    await t.waitFor("전달 확인", () => !t.store.listPendingExecutions().some(run => run.memberId === lead(t)!.id) && !t.orch.deliveryRecovery.fenced(lead(t)!.id));
    await t.orch.sleepMember(lead(t)!.id);
    const waiting = await say(t, t.hq().id, "또 왔어요");
    await t.waitFor("보류", () => t.store.getMessage(waiting)?.delivery === "held");
    await Bun.sleep(500);
    expect(lead(t)).toMatchObject({ cli: "claude" });
    expect(t.store.getMessage(waiting)?.deliveryCode).toBe("held_claude_missing");
  });

  test("GET /api/runtime 의 leadCli: 앱이 처음 보일 AI. 깔린 것이 없으면 null 이고, 설치하면 바뀐다", async () => {
    const t = await mac({}, staff), read = async () => (await (await t.api("GET", "/api/runtime")).json() as { leadCli?: CliProvider | null }).leadCli;
    expect(await read()).toBeNull();
    t.install("gemini");
    expect(await read()).toBe("gemini");
    // 첫 글을 보내기 전에도 본사가 그 AI 로 보인다.
    await t.waitFor("본사", () => t.store.chiefCli(t.hq().id) === "gemini");
    // 로그인하지 않은 Codex 가 생겨도 그대로다.
    t.install("codex", false);
    await t.orch.secretaryAiState!("codex", true);
    expect(await read()).toBe("gemini");
  });

  test("아무것도 없을 때 만든 프로젝트: 무엇을 설치할지 알리고, 설치하면 비서에게 해 둔 말이 그 AI 로 이어진다", async () => {
    const t = await mac({}, staff), cwd = join(t.home, "새 일");
    mkdirSync(cwd);
    const made = await t.api("POST", "/api/projects", { name: "새 일", cwd, startConductor: true });
    expect(made.status).toBe(502);
    expect(await made.json()).toMatchObject({ code: "session_start_failed", reason: "ai_not_installed", error: ERROR_CODES.ai_not_installed.ko });
    const project = t.store.listProjects().find(p => p.name === "새 일")!;
    const waiting = await say(t, project.id, "소개 글을 써 주세요");
    await t.waitFor("보류", () => t.store.getMessage(waiting)?.delivery === "held");
    expect(t.store.getMessage(waiting)).toMatchObject({ deliveryNote: ERROR_CODES.held_ai_missing.ko, deliveryCode: "held_ai_missing" });
    t.install("codex");
    await delivered(t, waiting);
    await t.waitFor("팀장까지", () => t.store.listMembers(project.id).length === 3, 20_000);
    expect(t.store.listMembers(project.id).map(m => m.cli)).toEqual(["codex", "codex", "codex"]);
  });
});

describe("고르는 사이에 형편이 바뀌었을 때", () => {
  /** 띄우기를 붙잡아 두거나 실패시킨다. */
  const starts = (t: Mac) => {
    const runner = t.runner as unknown as { start(...args: unknown[]): Promise<unknown> }, start = runner.start.bind(runner);
    return (before: (cli: CliProvider) => Promise<void> | void) => { runner.start = async (...args) => { await before((args[0] as { cli: CliProvider }).cli); return start(...args); }; };
  };

  test("본사를 띄우려고 AI 를 확인하는 동안 다른 확인이 먼저 AI 를 바꿨으면, 바뀐 AI 로 띄운다", async () => {
    const t = await mac({ claude: "out", codex: "out" }, staff), read = t.orch.secretaryAiState!;
    let release = () => {}, asked = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    t.orch.secretaryAiState = async (...args) => { if (!asked) { asked = true; await gate; } return read(...args); };
    const waiting = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("확인 시작", () => asked);
    unlinkSync(join(t.home, "bin", "codex.out"));
    await read("codex", true);
    (t.orch.leadAi as unknown as { wear(projectId: string, cli: CliProvider): boolean }).wear(t.hq().id, "codex");
    release();
    await delivered(t, waiting);
    expect(t.runs(lead(t)!.id).map(run => run.cli)).toEqual(["codex"]);
    expect(lead(t)).toMatchObject({ cli: "codex" });
  });

  test("고른 AI 를 띄우다 한 번 실패해도, 이어지는 다시 띄우기가 앞 AI 로 돌아가지 않는다", async () => {
    const t = await mac({ codex: "in" }, staff), tried: CliProvider[] = [];
    // 본사의 자리를 먼저 만들어 재운다: 세션이 없는 채로 다시 여는 길이다.
    t.store.createMember({ projectId: t.hq().id, handle: "root", name: "본사 AI", kind: "root", cli: "claude", origin: "runner", status: "offline", modelOverride: "opus" });
    t.store.patchMember(lead(t)!.id, { effortOverride: "high", backend: "core" });
    starts(t)(cli => { tried.push(cli); if (tried.length === 1) throw new CoreError("unavailable", "띄우지 못함", false, "rejected"); });
    await delivered(t, await say(t, t.hq().id, "안녕하세요"));
    expect(new Set(tried)).toEqual(new Set(["codex"]));
    expect(t.runs(lead(t)!.id).map(run => run.cli)).toEqual(["codex"]);
    // 앞 AI 에 맞춰 고른 모델과 생각 깊이도 넘어가지 않는다.
    expect(lead(t)).toMatchObject({ modelOverride: null, effortOverride: null });
    expect(t.runs(lead(t)!.id)[0]!.argv.join(" ")).not.toContain("opus");
  });

  test("Claude 를 띄우는 도중에 Codex 로그인이 끝나도, 뜨는 세션과 명부의 AI 가 어긋나지 않는다", async () => {
    const t = await mac({ claude: "out", codex: "out" }, staff, { fake: { startState: null }, timings: { startGraceMs: 100, blockedNoticeMs: 60 }, runnerDeps: { startNotReadyMs: 60, loginState: () => "no" } });
    let release = () => {}, launching = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    starts(t)(async cli => { if (cli === "claude") { launching = true; await gate; } });
    const waiting = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("띄우는 중", () => launching);
    await t.signIn("codex");
    await Bun.sleep(300);
    expect(lead(t)).toMatchObject({ cli: "claude" });
    release();
    await t.waitFor("로그인을 기다림", () => t.store.getMessage(waiting)?.deliveryCode === "held_login");
    expect(t.runs().find(run => run.terminal === lead(t)!.paneId)?.cli).toBe(lead(t)!.cli);
    // 다 뜬 뒤의 확인이 Codex 로 바꿔 연다.
    t.orch.leadAi.recheck();
    const run = await t.waitFor("Codex 로 다시 열기", () => t.runs(lead(t)!.id).find(r => r.cli === "codex"));
    await t.waitFor("터미널", () => lead(t)!.paneId === run.terminal);
    t.core.setStatus(lead(t)!.id, { state: "idle", app: "codex" });
    await delivered(t, waiting);
  });

  test("대표가 터미널에서만 이야기한 본사(서버에는 글이 없다)도 말한 것으로 보고, 로그인이 풀려도 다른 AI 로 바꾸지 않는다", async () => {
    const t = await mac({ claude: "out", codex: "in" }, staff), id = crypto.randomUUID(), dir = join(t.config.claudeHome!, "projects", "-");
    t.store.createMember({ projectId: t.hq().id, handle: "root", name: "본사 AI", kind: "root", cli: "claude", origin: "runner", status: "asleep" });
    t.store.patchMember(lead(t)!.id, { sessionId: id, backend: "core" });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: "user", sessionId: id, message: { role: "user", content: "터미널에서 한 말" } })}\n`);
    t.orch.leadAi.recheck();
    await Bun.sleep(500);
    expect(lead(t)).toMatchObject({ cli: "claude", sessionId: id });
    await t.orch.resumeMember(lead(t)!.id);
    expect(lead(t)).toMatchObject({ cli: "claude", sessionId: id });
    expect(t.runs(lead(t)!.id).map(run => run.cli)).toEqual(["claude"]);
  });

  test("로그인한 AI 가 없을 때 AI 를 고르지 않고 만든 프로젝트: 다른 AI 에 로그인하면 PM 과 비서가 함께 그 AI 로 시작한다", async () => {
    const t = await mac({ claude: "out", codex: "out" }, staff, { fake: { startState: null }, timings: { startGraceMs: 100, blockedNoticeMs: 60 }, runnerDeps: { startNotReadyMs: 60, loginState: () => "no" } });
    const cwd = join(t.home, "새 일");
    mkdirSync(cwd);
    await t.api("POST", "/api/projects", { name: "새 일", cwd, startConductor: true });
    const project = t.store.listProjects().find(p => p.name === "새 일")!;
    expect(lead(t, project.id)).toMatchObject({ cli: "claude" });
    await say(t, project.id, "소개 글을 써 주세요");
    await t.waitFor("PM 이 로그인을 기다림", () => lead(t, project.id)?.blockedCode === "start_not_ready" || lead(t, project.id)?.status === "blocked");
    await t.signIn("codex");
    await t.waitFor("PM 과 비서", () => { const people = t.store.listMembers(project.id); return people.length === 2 && people.every(m => m.cli === "codex" && m.paneId); });
  });

  test("점검은 프로젝트가 늘어도 무거워지지 않는다: 고를 것이 없는 프로젝트는 자세히 읽지 않는다", async () => {
    const t = await mac({ claude: "in" }, staff), { store } = t, tick = () => {
      let reads = 0;
      const plain = store.db.query.bind(store.db);
      store.db.query = ((...args: Parameters<typeof plain>) => { reads++; return plain(...args); }) as typeof store.db.query;
      try { t.orch.leadAi.tick(); } finally { store.db.query = plain as typeof store.db.query; }
      return reads;
    };
    const one = tick();
    for (let i = 0; i < 12; i++) store.createProject({ name: `일 ${i}`, cwd: t.home, runnerEnabled: true });
    expect(tick()).toBe(one);
    expect(one).toBeLessThan(6);
  });

  test("다른 AI 로 바꾸기가 거절돼 그대로면 고른 것으로 치지 않는다: 나중에 설치한 AI 로 시작한다", async () => {
    const t = await mac({}, staff), waiting = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보류", () => t.store.getMessage(waiting)?.delivery === "held");
    // 다시 띄워 보는 중에 누르면 거절된다(session_busy).
    const rt = (t.orch as unknown as { runtime(id: string): { closing: boolean } }).runtime(lead(t)!.id);
    rt.closing = true;
    try { expect((await t.api("PATCH", `/api/members/${lead(t)!.id}`, { cli: "codex" })).status).toBe(409); } finally { rt.closing = false; }
    expect(lead(t)).toMatchObject({ cli: "claude" });
    t.install("gemini");
    await delivered(t, waiting);
    expect(lead(t)).toMatchObject({ cli: "gemini" });
  });
});
