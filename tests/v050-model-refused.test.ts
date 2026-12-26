// 0.5.0: 지금 계정이 쓸 수 없는 모델 때문에 답이 없는 일을 막는다(요금제를 내림, 계정을 바꿈, 모델이 없어짐, 직급표에 옛 모델이 남음).
// 실제로 난 일(12-26): Codex 설정(config.toml)에 남은 모델을 무료 계정이 못 써, 본사에 보낸 첫 글이 영어 오류만 남기고 멈췄다.
// 설치·로그인은 가짜 실행 파일, 세션은 가짜 core 다. 진짜 AI 는 부르지 않는다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { CliLogins } from "../server/cli-login.ts";
import { codexAccountModels, codexConfigModel } from "../server/codex-model.ts";
import { doctorChecks, localDoctorFacts, serverDoctorFacts, type DoctorProbes } from "../server/doctor.ts";
import { jobTurnOf, linkMacJobWake, recordMacJob } from "../server/mac-jobs.ts";
import { modelRefused } from "../server/model-refused.ts";
import { codexErrorLine } from "../server/runner/core.ts";
import { codexScreenWorked, parseTurnWorked } from "../server/runner/turn-worked.ts";
import type { CliProvider, Project } from "../shared/types.ts";
import { coreSetup, type CoreEnv, type CoreSetupOptions, type FakeRun, type FakeTurnContext } from "./fixtures/core-harness.ts";

setDefaultTimeout(60_000);
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await Promise.resolve(close()).catch(() => {}); });

const VERSION = "0.180.0", OLD = "gpt-6-astra", LUNA = "gpt-6-luna", LITE = "gpt-5.6-luna";
/** 실제 Codex 0.180.0 의 글. */
const codexRefusal = (model: string) => `The '${model}' model is not supported when using Codex with a ChatGPT account.`;
/** 실제 Claude Code 의 글(모델 이름은 지어낸 것). */
const claudeRefusal = (model: string) => `model_not_found: There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run /model to pick a different model.`;
const SCRIPT: Record<CliProvider, string> = {
  claude: `echo '{"loggedIn":true,"email":"a@example.com","orgId":"o1","authMethod":"claude.ai"}'`,
  codex: `echo 'Logged in using ChatGPT' >&2`,
  gemini: `printf 'gemini-4-neon\\n'`,
};
const PROGRAM: Record<CliProvider, string> = { claude: "claude", codex: "codex", gemini: "agy" };

const flag = (run: FakeRun, name: string): string | null => { const at = run.argv.indexOf(name); return at < 0 ? null : run.argv[at + 1] ?? null; };
const effortOf = (run: FakeRun): string | null => run.argv.find(arg => arg.startsWith("model_reasoning_effort="))?.split("=")[1]?.replaceAll('"', "") ?? null;

interface Mac extends CoreEnv {
  hq(): Project;
  /** 가짜 계정이 받는 모델. 여기 없는 모델로 글을 보내면 실제처럼 거절한다. */
  allowed: Set<string>;
  /** 가짜 CLI 의 설정 파일. */
  codexConfig(text: string): void;
  /** Codex 가 받아 둔 모델 목록. */
  cache(models: (string | { slug: string; efforts?: string[]; hide?: boolean })[], more?: { fetchedAt?: string; version?: string }): void;
}
type Act = (ctx: FakeTurnContext, t: Mac, model: string) => Promise<void> | void;
async function mac(cli: CliProvider, act: Act = ctx => ctx.say("네."), more: CoreSetupOptions = {}): Promise<Mac> {
  let self: Mac | null = null;
  const configured = () => /^model = "([^"]+)"/m.exec((() => { try { return readFileSync(join(self!.config_, "config.toml"), "utf8"); } catch { return ""; } })())?.[1] ?? "기본";
  const t = await coreSetup({ live: false, secretaryAlways: true, agentTools: { listAgentTools, handleAgentTool }, ...more,
    timings: { tickMs: 100, healthMs: 40, retryMs: 30, ...more.timings }, fake: { checksStart: true, codexRecords: true, ...more.fake },
    onTurn: async ctx => {
      const model = flag(ctx.turn.run, "--model") ?? (cli === "codex" ? configured() : "기본");
      await act(ctx, self!, model);
      if (!self!.allowed.has(model)) throw new Error(cli === "claude" ? claudeRefusal(model) : cli === "gemini" ? `models/${model} is not found for API version v1beta, or is not supported for generateContent` : codexRefusal(model));
      return true;
    } });
  cleanups.push(() => t.close());
  const bin = join(t.home, "bin"), codexHome = t.config.codexHome!;
  mkdirSync(bin, { recursive: true });
  const at = (one: CliProvider) => join(bin, PROGRAM[one]);
  const paths = { claudeBin: at("claude"), codexBin: at("codex"), geminiBin: at("gemini") };
  writeFileSync(at(cli), `#!/bin/sh\n${SCRIPT[cli]}\n`); chmodSync(at(cli), 0o755);
  const wire = (env: CoreEnv) => {
    Object.assign(env.config, paths);
    Object.assign((env.runner as unknown as { options: Record<string, string> }).options, paths);
    const logins = new CliLogins({ ...paths, claudeHome: env.config.claudeHome, codexHome, geminiHome: env.config.geminiHome, runDir: join(env.home, "run"), env: { HOME: env.home, USER: "tester", PATH: "/usr/bin:/bin" },
      onLoggedIn: (one, after, before) => env.orch.cliLoggedIn(one, after, before), onAccountSeen: (one, identity, relogin) => env.orch.cliAccountSeen(one, identity, relogin), onUsable: () => env.orch.secretaryAiFound() });
    cleanups.push(() => logins.close());
    env.orch.secretaryAiState = (one, fresh, waitMs) => logins.readiness(one, waitMs ?? 5000, fresh);
    env.orch.secretaryAiKnown = one => logins.knownReadiness(one);
    Object.assign(env.orch, { cliVersion: () => VERSION });
  };
  wire(t);
  const wrap = (env: CoreEnv): Mac => Object.assign({ ...env }, {
    allowed: self?.allowed ?? new Set<string>(["기본"]), config_: codexHome, hq: () => env.store.listProjects().find(p => p.isHq)!,
    codexConfig: (text: string) => writeFileSync(join(codexHome, "config.toml"), text),
    cache: (models: Parameters<Mac["cache"]>[0], opts: Parameters<Mac["cache"]>[1] = {}) => writeFileSync(join(codexHome, "models_cache.json"), JSON.stringify({
      fetched_at: opts.fetchedAt ?? new Date(Date.now() - 60_000).toISOString(), etag: "e", client_version: opts.version ?? VERSION, identity: "x",
      models: models.map((m, i) => { const one = typeof m === "string" ? { slug: m } : m; return { slug: one.slug, display_name: one.slug, visibility: "hide" in one && one.hide ? "hide" : "list", priority: i + 1, default_reasoning_level: "medium",
        supported_reasoning_levels: (("efforts" in one ? one.efforts : undefined) ?? ["low", "medium", "high"]).map(effort => ({ effort, description: "" })) }; }) })),
  }) as unknown as Mac & { config_: string };
  self = wrap(t);
  const restart = async (): Promise<Mac> => {
    await self!.stopServer();
    const next = await coreSetup({ ...more, home: t.home, core: t.core, projectId: t.project.id, live: false, secretaryAlways: true, agentTools: { listAgentTools, handleAgentTool }, timings: { tickMs: 100, healthMs: 40, retryMs: 30, ...more.timings } });
    cleanups.push(() => next.close());
    wire(next);
    Object.assign(self!, wrap(next), { restart });
    await next.orch.initializeRuntime(); await next.orch.recover();
    return self!;
  };
  Object.assign(self, { restart });
  await t.orch.initializeRuntime();
  await t.orch.recover();
  return self;
}
interface Mac { config_: string }

const say = async (t: Mac, projectId: string, text: string) => {
  const sent = await t.api("POST", `/api/projects/${projectId}/messages`, { text });
  expect(sent.status).toBeLessThan(300);
  return (await sent.json() as { id: string }).id;
};
const post: Act = async (ctx, t, model) => { if (t.allowed.has(model)) { await ctx.tool("post", { kind: "완료", title: `답 ${model}` }); ctx.say("네."); } };
const root = (t: Mac) => t.store.getConductor(t.hq().id)!;
const reply = (t: Mac, id: string) => t.store.listMessages(t.hq().id).find(m => m.id === id)?.reply;
const answered = (t: Mac, title: string, ms = 15_000) => t.waitFor(`답 '${title}'(${JSON.stringify(t.store.listMessages(t.hq().id).slice(-3).map(m => m.body || m.title))})`, () => t.store.listMessages(t.hq().id).find(m => m.title === title), ms);
const coded = (t: Mac, code: string, projectId = t.hq().id) => t.store.listMessages(projectId, { limit: 200 }).filter(m => (m.textCode as string | undefined) === code);
/** 앱의 '다시 확인'. */
const recheck = async (t: Mac, memberId: string) => {
  const held = t.store.listPending(memberId)[0]!;
  expect((await t.api("POST", `/api/deliveries/${held.id}/recovery`, { operationId: crypto.randomUUID(), expectedVersion: t.store.getDeliveryRecovery(held.id)!.version, action: "recheck" })).status).toBe(202);
};
const turnsWith = (t: Mac, memberId: string, text: string) => t.turns(memberId).filter(turn => turn.prompt.includes(text));

describe("Codex 만 있는 Mac: 설정에 남은 모델을 지금 계정이 못 쓴다", () => {
  test("본사 첫 글에 답이 온다. CLI 가 권하는 첫 모델로 띄우고, 바꿨다고 한 번만 알린다", async () => {
    const t = await mac("codex", post);
    const settings = `model = "${OLD}"\nmodel_reasoning_effort = "high"\n`;
    t.codexConfig(settings); t.cache([{ slug: "gpt-reserve", hide: true }, LUNA, LITE]); t.allowed = new Set([LUNA, LITE]);
    const first = await say(t, t.hq().id, "안녕하세요");
    await answered(t, `답 ${LUNA}`);
    await t.waitFor("답 상태", () => reply(t, first)?.state === "replied");
    // 거절당하지 않고 처음부터 쓸 수 있는 모델로 떴다. high 는 그 모델도 받으므로 CLI 설정 그대로 둔다.
    expect(t.runs(root(t).id).map(run => [flag(run, "--model"), effortOf(run)])).toEqual([[LUNA, null]]);
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(1);
    expect(coded(t, "chat.model_replaced")).toHaveLength(1);
    expect(coded(t, "chat.model_replaced")[0]!.body).toContain(LUNA);
    expect(readFileSync(join(t.config_, "config.toml"), "utf8")).toBe(settings);
    // 명부의 고른 값은 비어 있는 그대로다(사람이 고른 것처럼 굳히지 않는다).
    expect(root(t).modelOverride).toBeNull();

    // 다음 글과 서버 재시작 뒤에도 같은 세션이고 다시 알리지 않는다.
    await say(t, t.hq().id, "둘째 글");
    await t.waitFor("둘째 글", () => turnsWith(t, root(t).id, "둘째 글").length === 1);
    await t.idle(root(t).id);
    await (t as unknown as { restart(): Promise<Mac> }).restart();
    await say(t, t.hq().id, "셋째 글");
    await t.waitFor("셋째 글", () => turnsWith(t, root(t).id, "셋째 글").length === 1);
    expect(t.runs(root(t).id)).toHaveLength(1);
    expect(coded(t, "chat.model_replaced")).toHaveLength(1);
  });

  test("생각 깊이도 그 모델이 받는 값으로 맞춘다", async () => {
    const t = await mac("codex", post);
    t.codexConfig(`model = "${OLD}"\nmodel_reasoning_effort = "ultra"\n`); t.cache([LUNA]); t.allowed = new Set([LUNA]);
    await say(t, t.hq().id, "안녕하세요");
    await answered(t, `답 ${LUNA}`);
    expect(t.runs(root(t).id).map(run => [flag(run, "--model"), effortOf(run)])).toEqual([[LUNA, "medium"]]);
  });

  test("목록에 그 모델이 있으면(유료 계정) 아무것도 달라지지 않는다", async () => {
    const t = await mac("codex", post);
    t.codexConfig(`model = "${OLD}"\nmodel_reasoning_effort = "ultra"\n`); t.cache([LUNA, { slug: OLD, hide: true }]); t.allowed = new Set([OLD]);
    await say(t, t.hq().id, "안녕하세요");
    await answered(t, `답 ${OLD}`);
    expect(t.runs(root(t).id).map(run => [flag(run, "--model"), effortOf(run)])).toEqual([[null, null]]);
    expect(t.store.getAppliedConfig(root(t).id)).toMatchObject({ model: null, effort: null });
    expect(t.store.listMessages(t.hq().id).filter(m => m.who === "시스템")).toEqual([]);
  });

  test.each<[string, (t: Mac) => void]>([
    ["오래된 목록", t => t.cache([LUNA], { fetchedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() })],
    ["다른 판의 목록", t => t.cache([LUNA], { version: "0.170.0" })],
    ["로그인이 목록보다 새로움", t => { t.cache([LUNA]); writeFileSync(join(t.config_, "auth.json"), "{}"); utimesSync(join(t.config_, "auth.json"), new Date(), new Date()); }],
  ])("%s이면 짐작하지 않고 그대로 띄운다. 거절당하면 같은 글을 쓸 수 있는 모델로 한 번만 다시 한다", async (_name, prepare) => {
    const t = await mac("codex", post);
    t.codexConfig(`model = "${OLD}"\n`); prepare(t); t.allowed = new Set([LUNA]);
    const first = await say(t, t.hq().id, "안녕하세요");
    await answered(t, `답 ${LUNA}`);
    await t.waitFor("답 상태", () => reply(t, first)?.state === "replied");
    expect(t.runs(root(t).id).map(run => flag(run, "--model"))).toEqual([null, LUNA]);
    await t.idle(root(t).id);
    expect(turnsWith(t, root(t).id, "안녕하세요").map(turn => turn.outcome)).toEqual(["error", "done"]);
    expect(coded(t, "chat.model_replaced")).toHaveLength(1);
    // 영어 원문은 대화에 남지 않는다.
    expect(t.store.listMessages(t.hq().id).some(m => /not supported/.test(m.body))).toBe(false);
  });

  test("다시 해도 거절당하면 멈추고 쉬운 말로 알린다. 글은 보관했다가 모델을 바꾸면 이어 보낸다", async () => {
    const t = await mac("codex", post);
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA, LITE], { version: "0.170.0" }); t.allowed = new Set();
    const first = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(first)?.deliveryCode === "held_model_refused" as never);
    expect(reply(t, first)).toMatchObject({ state: "blocked", stopCause: "model" });
    await Bun.sleep(500);
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(2);
    const notice = coded(t, "chat.model_refused_stopped");
    expect(notice).toHaveLength(1);
    expect(notice[0]!.body).not.toMatch(/not supported/);
    // 서버를 다시 켜도 그대로 기다린다(또 거절당하러 가지 않는다).
    await (t as unknown as { restart(): Promise<Mac> }).restart();
    await Bun.sleep(400);
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(2);
    expect(t.store.getMessage(first)).toMatchObject({ delivery: "held", deliveryCode: "held_model_refused" });

    t.allowed.add(LITE);
    expect((await t.api("PATCH", `/api/members/${root(t).id}`, { modelOverride: LITE })).status).toBe(200);
    await answered(t, `답 ${LITE}`);
    await t.waitFor("답 상태", () => reply(t, first)?.state === "replied");
    expect(coded(t, "chat.model_refused_stopped")).toHaveLength(1);
    expect(root(t)).toMatchObject({ lastError: null });
  });

  test("이미 도구를 쓴 턴은 되풀이하지 않는다. 다음 글은 쓸 수 있는 모델로 들어간다", async () => {
    const t = await mac("codex", async (ctx, m, model) => { if (!m.allowed.has(model)) await ctx.tool("board", {}); else await post(ctx, m, model); });
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA], { version: "0.170.0" }); t.allowed = new Set([LUNA]);
    await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("알림", () => coded(t, "chat.model_refused_midway").length === 1);
    await Bun.sleep(400);
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(1);
    await say(t, t.hq().id, "이어서 해 주세요");
    await answered(t, `답 ${LUNA}`);
    expect(turnsWith(t, root(t).id, "이어서 해 주세요")).toHaveLength(1);
  });

  test("비서·PM·팀장도 같은 길로 시작한다", async () => {
    const t = await mac("codex", wholeTeam);
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA]); t.allowed = new Set([LUNA]);
    const project = await newProject(t);
    await say(t, project.id, "글을 써 주세요");
    await t.waitFor("팀장의 보고", () => t.store.listMessages(project.id, { limit: 200 }).some(m => m.title === "썼습니다"), 20_000);
    expect(t.store.listMembers(project.id).map(m => m.kind).sort()).toEqual(["conductor", "secretary", "worker"]);
    expect(new Set(t.runs().map(run => flag(run, "--model")))).toEqual(new Set([LUNA]));
    expect(t.turns().some(turn => turn.outcome === "error")).toBe(false);
    // 같은 까닭은 사람마다가 아니라 한 번만 알린다.
    expect(t.store.listProjects().flatMap(p => coded(t, "chat.model_replaced", p.id))).toHaveLength(1);
  });

  test("목록에 없는 옛 모델이 명부에 굳어 있던 비서도 지금 목록에서 다시 고른다", async () => {
    const t = await mac("codex", (ctx, m, model) => { if (m.allowed.has(model)) ctx.say("네, 여기 있어요."); });
    t.cache([OLD, LUNA]); t.allowed = new Set([OLD, LUNA]);
    const project = await newProject(t);
    await say(t, project.id, "첫 글");
    await t.waitFor("비서의 첫 답", () => t.store.listMessages(project.id).some(m => m.body.includes("여기 있어요")));
    const secretary = t.store.getSecretary(project.id)!;
    expect(secretary.modelOverride).toBe(OLD);
    await t.idle(secretary.id);
    expect((await t.api("POST", `/api/members/${secretary.id}/sleep`)).status).toBeLessThan(300);
    t.cache([LUNA]); t.allowed = new Set([LUNA]);
    await say(t, project.id, "안녕하세요");
    await t.waitFor("비서의 답", () => t.store.listMessages(project.id).filter(m => m.body.includes("여기 있어요")).length > 1);
    expect(flag(t.runs(secretary.id).at(-1)!, "--model")).toBe(LUNA);
    expect(turnsWith(t, secretary.id, "안녕하세요")).toHaveLength(1);
  });
});

/** 비서가 글을 PM 에게 맡기고, PM 이 팀장을 두고, 팀장이 완료를 남긴다. */
const wholeTeam: Act = async (ctx, m, model) => {
  const member = m.store.getMember(ctx.memberId!)!;
  if (!m.allowed.has(model)) return;
  if (member.kind === "secretary" && ctx.prompt.includes("글을 써 주세요")) {
    const said = m.store.listMessages(member.projectId, { limit: 50 }).find(one => one.mine)!;
    await ctx.tool("request", { action: "create", source_message_ids: [said.id], reply: "네, 맡겼어요." });
  } else if (member.kind === "conductor" && !m.store.listMembers(member.projectId).some(one => one.kind === "worker")) await ctx.tool("team_add", { name: "글", role: "글 쓰기", first_instruction: "글을 쓰세요" });
  else if (member.kind === "worker") await ctx.tool("post", { kind: "완료", title: "썼습니다" });
  ctx.say("네.");
};
const newProject = async (t: Mac) => {
  const cwd = join(t.home, "새 일"); mkdirSync(cwd);
  expect((await t.api("POST", "/api/projects", { name: "새 일", cwd, startConductor: true })).status).toBe(200);
  return t.store.listProjects().find(p => p.name === "새 일")!;
};

describe("사람이 고른 모델은 몰래 바꾸지 않는다", () => {
  test("팀원에게 고른 모델을 못 쓰면 무엇으로 바꾸면 되는지 알리고, 바꾸면 기다리던 글을 이어 보낸다", async () => {
    const t = await mac("codex", post);
    t.cache([OLD, LUNA]); t.allowed = new Set([OLD, LUNA]);
    await say(t, t.hq().id, "안녕하세요");
    await answered(t, `답 기본`, 1_000).catch(() => {});
    await t.idle(root(t).id);
    expect((await t.api("PATCH", `/api/members/${root(t).id}`, { modelOverride: OLD })).status).toBe(200);
    t.allowed = new Set([LUNA]);
    const said = await say(t, t.hq().id, "이 일을 해 주세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    expect(root(t).modelOverride).toBe(OLD);
    expect(turnsWith(t, root(t).id, "이 일을 해 주세요")).toHaveLength(1);
    const notice = coded(t, "chat.model_refused_chosen");
    expect(notice).toHaveLength(1);
    expect(notice[0]!.body).toContain(OLD); expect(notice[0]!.body).toContain(LUNA);
    expect(coded(t, "chat.model_replaced")).toEqual([]);
    // 그사이 온 글도 거절당하러 가지 않고 함께 기다린다.
    const later = await say(t, t.hq().id, "하나 더요");
    await t.waitFor("함께 보관", () => t.store.getMessage(later)?.deliveryCode === "held_model_refused" as never);
    expect((await t.api("PATCH", `/api/members/${root(t).id}`, { modelOverride: LUNA })).status).toBe(200);
    await t.waitFor("이어 보냄", () => turnsWith(t, root(t).id, "이 일을 해 주세요").length === 2 && turnsWith(t, root(t).id, "하나 더요").length === 1);
    await t.waitFor("답 상태", () => reply(t, said)?.state === "replied");
  });

  test("직급표에 적어 둔 옛 모델이면 설정에서 바꾸라고 하고, 직급표를 바꾸면 이어 보낸다", async () => {
    const t = await mac("codex", post);
    t.cache([OLD, LUNA]); t.allowed = new Set([LUNA]);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: OLD } } })).status).toBe(200);
    const said = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    expect(coded(t, "chat.model_refused_rank")).toHaveLength(1);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: LUNA } } })).status).toBe(200);
    await answered(t, `답 ${LUNA}`);
  });

  test("PM 이 멈추면 비서가 맡긴 요청을 보관하고, 모델을 바꾸면 그 요청이 끊기지 않고 이어진다", async () => {
    const t = await mac("codex", wholeTeam);
    t.cache([OLD, LUNA]); t.allowed = new Set(["기본", LUNA]);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: OLD } } })).status).toBe(200);
    const project = await newProject(t), pm = t.store.getConductor(project.id)!;
    await say(t, project.id, "글을 써 주세요");
    await t.waitFor("PM 멈춤", () => t.store.requireMember(pm.id).lastErrorCode === "last_error_model_refused");
    const request = () => t.store.db.query<{ id: string; delivery_id: string }, [string]>("SELECT id, delivery_id FROM owner_requests WHERE project_id = ?").all(project.id);
    const [waiting] = request();
    await t.waitFor("요청 보관", () => t.store.getDelivery(request()[0]!.delivery_id)?.holdReason === "model_refused");
    expect(coded(t, "chat.model_refused_rank", project.id).map(m => m.body)[0]).toContain("PM");
    t.cache([LUNA]);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: LUNA } } })).status).toBe(200);
    await t.waitFor("팀장의 보고", () => t.store.listMessages(project.id, { limit: 200 }).some(m => m.title === "썼습니다"), 20_000);
    expect(request()).toHaveLength(1);
    expect(request()[0]!.id).toBe(waiting!.id);
    expect(t.store.getDelivery(request()[0]!.delivery_id)).toMatchObject({ memberId: pm.id, status: "delivered" });
  });

  test("'다시 확인'을 누르면 그 모델로 한 번 더 해 본다", async () => {
    const t = await mac("codex", post);
    t.cache([OLD, LUNA]); t.allowed = new Set([LUNA]);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: OLD } } })).status).toBe(200);
    const said = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    t.allowed.add(OLD);
    await recheck(t, root(t).id);
    await answered(t, `답 ${OLD}`);
  });

  test("다른 계정으로 로그인하면 고른 모델 그대로 이어 보낸다", async () => {
    const t = await mac("codex", post);
    t.cache([OLD, LUNA]);
    await say(t, t.hq().id, "첫 글");
    await answered(t, "답 기본");
    await t.idle(root(t).id);
    expect((await t.api("PATCH", `/api/members/${root(t).id}`, { modelOverride: OLD })).status).toBe(200);
    t.allowed = new Set([LUNA]);
    const said = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    t.allowed = new Set([OLD, LUNA]);
    await t.orch.cliLoggedIn("codex", "acct-new", "acct-old");
    await answered(t, `답 ${OLD}`);
  });
});

/** 글 하나를 잡아 두었다가 놓는다(턴이 도는 사이에 다른 일이 생기게). */
const gate = () => { let open = false; return { open: () => { open = true; }, act: (async (ctx, t, model) => { while (!open && ctx.prompt.includes("기다려 주세요")) await ctx.sleep(10); await post(ctx, t, model); }) as Act }; };
const running = (t: Mac) => t.waitFor("도는 턴", () => t.turns(root(t).id).some(turn => turn.outcome === "running" && turn.prompt.includes("기다려 주세요")) && t.store.requireMember(root(t).id).status === "working");
const systemLines = (t: Mac) => t.store.listMessages(t.hq().id, { limit: 200 }).filter(m => m.who === "시스템").map(m => m.body);

describe("도중에 서버나 계정, 설정이 바뀐다", () => {
  test("서버가 꺼진 사이에 거절로 끝난 글도 사라지지 않고 쓸 수 있는 모델로 한 번 이어 답한다", async () => {
    const held = gate(), t = await mac("codex", held.act);
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA], { version: "0.170.0" }); t.allowed = new Set([LUNA]);
    const said = await say(t, t.hq().id, "기다려 주세요");
    await running(t);
    await t.stopServer();
    held.open();
    await t.waitFor("거절", () => t.turns().at(-1)?.outcome === "error");
    await (t as unknown as { restart(): Promise<Mac> }).restart();
    await answered(t, `답 ${LUNA}`);
    await t.waitFor("답 상태", () => reply(t, said)?.state === "replied");
    expect(turnsWith(t, root(t).id, "기다려 주세요")).toHaveLength(2);
    expect(systemLines(t)).toHaveLength(1);
  });

  test("다시 하려는 바로 그때 서버가 꺼졌다 켜져도 글이 사라지거나 두 번 들어가지 않는다", async () => {
    // 둘째 턴이 서버가 꺼진 사이에 돌 수 있다. 그때 도구가 서버에 닿지 않는 것은 여기서 볼 일이 아니다.
    const t = await mac("codex", async (ctx, m, model) => { try { await post(ctx, m, model); } catch { /* 닿지 않음 */ } });
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA], { version: "0.170.0" }); t.allowed = new Set([LUNA]);
    const said = await say(t, t.hq().id, "안녕하세요");
    while (!t.store.db.query("SELECT 1 FROM settings WHERE key = 'model_refusals' AND value LIKE '%\"swapped\":true%'").get()) await Bun.sleep(1);
    await (t as unknown as { restart(): Promise<Mac> }).restart();
    await t.waitFor("둘째 턴", () => turnsWith(t, root(t).id, "안녕하세요").some(turn => turn.outcome === "done"));
    await Bun.sleep(400);
    expect(turnsWith(t, root(t).id, "안녕하세요").map(turn => turn.outcome)).toEqual(["error", "done"]);
    expect(t.store.getMessage(said)).toMatchObject({ delivery: "delivered" });
    expect(t.store.listPending(root(t).id)).toEqual([]);
  });

  test("멈춰 둔 뒤 서버를 여러 번 다시 켜도 같은 알림을 되풀이하지 않는다", async () => {
    const t = await mac("codex", post);
    t.cache([OLD, LUNA]); t.allowed = new Set([LUNA]);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: OLD } } })).status).toBe(200);
    const said = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    const before = systemLines(t);
    for (let i = 0; i < 2; i++) { await (t as unknown as { restart(): Promise<Mac> }).restart(); await Bun.sleep(400); }
    expect(systemLines(t)).toEqual(before);
    expect(root(t)).toMatchObject({ status: "error", lastErrorCode: "last_error_model_refused" });
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(1);
    expect(t.store.getMessage(said)).toMatchObject({ delivery: "held", deliveryCode: "held_model_refused" });
  });

  test("턴이 도는 사이 다른 계정으로 로그인했으면 새 계정에서 고른 모델 그대로 다시 한다. 앞 계정의 거절을 새 계정에 씌우지 않는다", async () => {
    const held = gate(), t = await mac("codex", held.act);
    t.cache([OLD, LUNA]); t.allowed = new Set([LUNA]);
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: OLD } } })).status).toBe(200);
    const said = await say(t, t.hq().id, "기다려 주세요");
    await running(t);
    await t.orch.cliLoggedIn("codex", "acct-new", "acct-old");
    held.open();
    await t.waitFor("앞 계정의 거절", () => turnsWith(t, root(t).id, "기다려 주세요")[0]?.outcome === "error");
    t.allowed = new Set([OLD, LUNA]);
    await answered(t, `답 ${OLD}`);
    await t.waitFor("답 상태", () => reply(t, said)?.state === "replied");
    expect(systemLines(t)).toEqual([]);
  });

  test("턴이 도는 사이 CLI 설정의 모델을 고쳤으면 고친 모델로 다시 한다. 고친 모델을 못 쓰는 모델로 적지 않는다", async () => {
    const held = gate(), t = await mac("codex", async (ctx, m, model) => { await held.act(ctx, m, model); });
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA, LITE], { version: "0.170.0" }); t.allowed = new Set([LUNA, LITE]);
    await say(t, t.hq().id, "기다려 주세요");
    await running(t);
    t.codexConfig(`model = "${LITE}"\n`);
    held.open();
    await answered(t, `답 ${LITE}`);
    expect(t.runs(root(t).id).map(run => flag(run, "--model"))).toEqual([null, null]);
    expect(systemLines(t)).toEqual([]);
  });

  // reads: Codex 가 그 폴더의 설정을 읽는가(믿지 않는 폴더면 읽지 않고 사용자 설정으로 뜬다).
  test.each([[true], [false]])("프로젝트의 .codex 설정에 적힌 모델이 있어도 답이 오고, 다른 프로젝트의 모델은 그대로다(Codex 가 그 설정을 읽음: %p)", async reads => {
    const GONE = "gpt-gone", USER = reads ? OLD : "gpt-user-gone";
    const t = await mac("codex", async (ctx, m, model) => {
      if (reads && !flag(ctx.turn.run, "--model") && ctx.turn.run.cwd.endsWith("새 일")) throw new Error(codexRefusal(GONE));
      if (m.allowed.has(model)) ctx.say(`${model} 예요.`);
    });
    t.codexConfig(`model = "${USER}"\n`); t.cache([OLD, LUNA], { version: "0.170.0" }); t.allowed = new Set([OLD, LUNA]);
    const project = await newProject(t), pm = t.store.getConductor(project.id)!;
    mkdirSync(join(project.cwd!, ".codex"), { recursive: true });
    writeFileSync(join(project.cwd!, ".codex", "config.toml"), `model = "${GONE}"\n`);
    t.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "system", wake: true, text: "[시스템] 이 일을 해 주세요" });
    void t.orch.pump(pm.id);
    await t.waitFor("PM 의 턴", () => turnsWith(t, pm.id, "이 일을 해 주세요").some(turn => turn.outcome === "done"));
    expect(turnsWith(t, pm.id, "이 일을 해 주세요").at(-1)!.run.argv).toContain("--model");
    expect(turnsWith(t, pm.id, "이 일을 해 주세요").length).toBeLessThanOrEqual(3);
    if (!reads) return;
    await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("본사의 턴", () => t.turns(root(t).id).some(turn => turn.outcome === "done"));
    expect(t.runs(root(t).id).map(run => flag(run, "--model"))).toEqual([null]);
  });
});

describe("그 밖의 길", () => {
  test("비서도 두 번 거절되면 글을 보관한다. CLI 설정 파일을 고치면 저절로 이어 답한다", async () => {
    const t = await mac("codex", (ctx, m, model) => { if (m.allowed.has(model)) ctx.say(`${model} 예요.`); });
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA, LITE], { version: "0.170.0" }); t.allowed = new Set();
    const project = await newProject(t), said = await say(t, project.id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    expect(coded(t, "chat.secretary_model_refused", project.id)).toHaveLength(1);
    expect(turnsWith(t, t.store.getSecretary(project.id)!.id, "안녕하세요")).toHaveLength(2);
    t.allowed = new Set([OLD, LUNA, LITE]);
    t.codexConfig(`model = "${LITE}"\n`);
    // 비서는 서버가 고른 모델을 쓴다: 설정이 아니라 목록이 바뀌어도 '다시 확인'으로 이어진다.
    await recheck(t, t.store.getSecretary(project.id)!.id);
    await t.waitFor("답", () => t.store.listMessages(project.id).some(m => m.body.endsWith("예요.")));
    expect(t.store.getSecretary(project.id)).toMatchObject({ lastError: null });
  });

  test("CLI 설정 파일의 모델을 고치면 멈춘 본사가 저절로 이어 답한다", async () => {
    const t = await mac("codex", post);
    t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA], { version: "0.170.0" }); t.allowed = new Set([LITE]);
    const said = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    t.codexConfig(`model = "${LITE}"\n`);
    await answered(t, `답 ${LITE}`);
    expect(flag(t.runs(root(t).id).at(-1)!, "--model")).toBeNull();
  });
});

describe("판정", () => {
  test("모델 거절로 읽는 글과 아닌 글", () => {
    for (const text of [codexRefusal(OLD), claudeRefusal("claude-x"), "models/x is not found for API version v1beta, or is not supported for generateContent",
      'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}', "Claude Opus is not available with the Claude Pro plan.",
      "The 'x' model requires a newer version of Codex. Please upgrade"]) expect([text, modelRefused(text)]).toEqual([text, true]);
    for (const text of ["This model does not support image input", "The model is not available right now, try again later", "Model unavailable (attempt 3/9), retrying", "MODEL_CAPACITY_EXHAUSTED",
      "plan model not specified; you must specify a valid model", "agent executor error: Output retries exhausted after 4 attempts", "", null,
      "Unsupported value: 'xhigh' is not supported with the 'gpt-5.6-luna' model. Supported values are: 'low', 'medium', and 'high'.", '"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive"',
      "Encrypted content is not supported with this model", "Model metadata for `gpt-x` not found. Defaulting to fallback metadata", "Model provider `corp` not found",
      "Assistant message prefill is not supported for this model", "fast mode is not available for this model",
      "Stop hook failed: the model wrote a file but /w/build.sh was not found"]) expect([text, modelRefused(text)]).toEqual([text, false]);
  });

  test("접힌 Codex 오류도 한 줄로 읽는다", () => {
    expect(codexErrorLine(["› 안녕", "", "■ The 'gpt-6-astra' model is not", "supported when using Codex with a", "ChatGPT account.", "", "› Ask Codex to do anything", "", "  gpt-6-astra · /w"].join("\n"))).toBe(codexRefusal(OLD));
  });

  test("거절 앞에 일을 시작했는지 기록에서 읽는다", () => {
    const user = (text: string) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
    const call = JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "shell" } }), end = JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } });
    expect(parseTurnWorked("codex", [call, user("#iamceo_b_1 안녕"), end].join("\n"), ["#iamceo_b_1"])).toBe(false);
    expect(parseTurnWorked("codex", [user("#iamceo_b_1 안녕"), call, end].join("\n"), ["#iamceo_b_1"])).toBe(true);
    expect(parseTurnWorked("codex", [call, end].join("\n"), ["#iamceo_b_1"])).toBeNull();
    const claude = (type: string, message: unknown, more = {}) => JSON.stringify({ type, message, ...more });
    const said = claude("user", { role: "user", content: "#iamceo_b_1 안녕" });
    expect(parseTurnWorked("claude", [said, claude("assistant", { model: "<synthetic>", content: [{ type: "text", text: "오류" }] }, { isApiErrorMessage: true })].join("\n"), ["#iamceo_b_1"])).toBe(false);
    expect(parseTurnWorked("claude", [said, claude("assistant", { model: "claude-x", content: [{ type: "tool_use", name: "Bash" }] })].join("\n"), ["#iamceo_b_1"])).toBe(true);
    expect(codexScreenWorked(`› 안녕\n\n■ ${codexRefusal(OLD)}\n\n› Ask`)).toBe(false);
    expect(codexScreenWorked(`› 안녕\n\n• Ran ls\n\n■ ${codexRefusal(OLD)}\n\n› Ask`)).toBe(true);
    expect(codexScreenWorked(`■ ${codexRefusal(OLD)}`)).toBeNull();
  });

  test("Codex 목록을 믿지 않는 때", () => {
    const home = mkdtempSync(join(tmpdir(), "iamceo-codex-model-")), project = join(home, "일");
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const now = Date.now(), at = new Date(now - 60_000).toISOString();
    const write = (patch: object = {}) => writeFileSync(join(home, "models_cache.json"), JSON.stringify({ fetched_at: at, client_version: VERSION, models: [{ slug: LUNA }, { slug: "숨김" }], ...patch }));
    const read = (more: object = {}) => codexAccountModels({ home, version: `codex-cli ${VERSION}`, env: {}, now, ...more });
    const config = (text: string) => writeFileSync(join(home, "config.toml"), text);
    write(); config(`model = "${OLD}"\n`);
    expect([...read()!]).toEqual([LUNA, "숨김"]);
    // 본사처럼 홈 아래에 있고 git 이 아닌 폴더. 위에 있는 사용자의 ~/.codex/config.toml 을 프로젝트 설정으로 보지 않는다.
    const user = mkdtempSync(join(tmpdir(), "iamceo-codex-user-")), own = join(user, ".codex"), hq = join(user, ".iamceo", "hq");
    cleanups.push(() => rmSync(user, { recursive: true, force: true }));
    mkdirSync(own); mkdirSync(hq, { recursive: true });
    for (const name of ["models_cache.json", "config.toml"]) writeFileSync(join(own, name), readFileSync(join(home, name)));
    expect(read({ home: own, cwd: hq })?.has(LUNA)).toBe(true);
    // 홈에서 바로 띄우거나 홈이 git 저장소여도 그 파일은 사용자 설정이다.
    expect(read({ home: own, cwd: user })?.has(LUNA)).toBe(true);
    mkdirSync(join(user, ".git"));
    expect(read({ home: own, cwd: hq })?.has(LUNA)).toBe(true);
    expect(read({ version: null })).toBeNull();
    expect(read({ version: "0.181.0" })).toBeNull();
    expect(read({ env: { OPENAI_API_KEY: "x" } })).toBeNull();
    config(`model_provider = "ollama"\n`); expect(read()).toBeNull();
    config(`openai_base_url = "http://127.0.0.1:1"\n`); expect(read()).toBeNull();
    config("망가진 [ 설정"); expect(codexConfigModel(home)).toEqual({ model: null, effort: null });
    config(`model = "a"\nprofile = "p"\n[profiles.p]\nmodel = "b"\nmodel_reasoning_effort = "low"\n`);
    expect(codexConfigModel(home)).toEqual({ model: "b", effort: "low" });
    mkdirSync(join(project, ".codex"), { recursive: true });
    expect(read({ cwd: project })).not.toBeNull();
    writeFileSync(join(project, ".codex", "config.toml"), `model = "c"\n`); expect(read({ cwd: project })).toBeNull();
    for (const patch of [{ fetched_at: undefined }, { fetched_at: new Date(now - 25 * 3_600_000).toISOString() }, { fetched_at: new Date(now + 3_600_000).toISOString() }, { client_version: undefined }, { models: [] }, { models: "x" }]) { write(patch); expect(read()).toBeNull(); }
    rmSync(join(home, "models_cache.json")); expect(read()).toBeNull();
  });
});

describe("점검표", () => {
  const probes: Partial<DoctorProbes> = { service: async () => ({ state: "running" }), disk: () => null, tailscaleAddress: () => null, run: async () => ({ code: 1, stdout: "" }),
    cliVersions: async () => [{ provider: "codex", installed: true, version: VERSION, known: true }] };
  const line = async (t: Mac, id: string, lang: "ko" | "en") => {
    const facts = await serverDoctorFacts({ config: t.config, db: t.store.db, ready: true, runtime: null, engine: null, tailnet: null, tailnetSeen: false, detectedTailnet: [], codexInUse: true, probes });
    const local = await localDoctorFacts({ home: t.home, config: t.config, server: { state: "down" }, env: {}, probes });
    const check = doctorChecks(facts, lang).find(one => one.id === id)!;
    // 서버가 꺼졌을 때의 `iamceo doctor` 도 같은 답이다.
    expect(doctorChecks(local, lang).find(one => one.id === id)).toEqual(check);
    return check;
  };
  test("설정의 모델을 못 쓰거나 모델 때문에 멈췄으면 '확인 필요'로 나온다. 한·영", async () => {
    const t = await mac("codex", post);
    t.codexConfig(`model = "${OLD}"\n`); t.cache([OLD, LUNA]); t.allowed = new Set([OLD, LUNA]);
    const auth = join(t.config_, "auth.json"), before = new Date(Date.now() - 3_600_000);
    writeFileSync(auth, JSON.stringify({ tokens: { id_token: "가짜" } })); utimesSync(auth, before, before);
    expect((await line(t, "codex", "ko")).state).toBe("ok");
    // 거절당하기 전에도, 그 설정으로 띄울 팀원이 있으면 목록만으로 안다.
    await say(t, t.hq().id, "안녕하세요");
    await answered(t, `답 ${OLD}`);
    await t.idle(root(t).id);
    t.cache([LUNA]); t.allowed = new Set([LUNA]);
    for (const [lang, words] of [["ko", "쓸 수 없습니다"], ["en", "isn't available to this account"]] as const) {
      const check = await line(t, "codex", lang);
      expect(check).toMatchObject({ state: "warn" });
      expect(check.detail).toContain(OLD); expect(check.detail).toContain(LUNA); expect(check.problem).toContain(words); expect(check.fix).toContain("config.toml");
      expect(/[가-힣]/.test(`${check.detail}${check.fix}${check.problem}`)).toBe(lang === "ko");
    }
    // 설정 파일은 그대로여도 안내대로 모델을 고르면, 또는 Codex 를 쓰는 팀원이 없으면(Claude·Gemini 만 쓰는 사람) 알릴 일이 아니다.
    const all = (model: string | null) => t.api("PUT", "/api/settings", { codexRanks: { manager: { model }, lead: { model } } });
    expect((await all(LUNA)).status).toBe(200);
    expect((await line(t, "codex", "ko")).state).toBe("ok");
    expect((await all(null)).status).toBe(200);
    expect((await line(t, "codex", "ko")).state).toBe("warn");
    t.store.db.query("UPDATE members SET cli = 'claude'").run();
    expect((await line(t, "codex", "ko")).state).toBe("ok");
    t.store.db.query("UPDATE members SET cli = 'codex'").run();
    // 사람이 고른 모델 때문에 멈췄다.
    expect((await t.api("PUT", "/api/settings", { codexRanks: { manager: { model: LUNA } } })).status).toBe(200);
    t.codexConfig(""); t.allowed = new Set();
    const said = await say(t, t.hq().id, "안녕하세요");
    await t.waitFor("보관", () => t.store.getMessage(said)?.deliveryCode === "held_model_refused" as never);
    expect((await line(t, "codex", "ko")).detail).toContain("1개 세션이 모델을 바꾸기를 기다립니다");
    expect((await line(t, "codex", "en")).detail).toContain("1 session is waiting");
    t.allowed.add(LUNA);
    await recheck(t, root(t).id);
    await answered(t, `답 ${LUNA}`);
    expect((await line(t, "codex", "ko")).state).toBe("ok");
  });
});

describe("Claude·Gemini", () => {
  test("거절이 없으면 띄우는 값이 예전 그대로다", async () => {
    for (const cli of ["claude", "gemini"] as const) {
      const t = await mac(cli, post);
      t.codexConfig(`model = "${OLD}"\n`); t.cache([LUNA]);
      await say(t, t.hq().id, "안녕하세요");
      await answered(t, "답 기본");
      expect(t.runs(root(t).id).map(run => flag(run, "--model"))).toEqual([null]);
      expect(t.store.listMessages(t.hq().id).filter(m => m.who === "시스템")).toEqual([]);
    }
  });

  test("Claude 가 설정의 모델을 거절하면 같은 글을 쓸 수 있는 모델로 한 번 다시 한다", async () => {
    const t = await mac("claude", post);
    t.allowed = new Set(["sonnet"]);
    const first = await say(t, t.hq().id, "안녕하세요");
    await answered(t, "답 sonnet");
    await t.waitFor("답 상태", () => reply(t, first)?.state === "replied");
    expect(t.runs(root(t).id).map(run => flag(run, "--model"))).toEqual([null, "sonnet"]);
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(2);
  });

  test("맡긴 일이 끝나 깨운 글이 거절돼 다시 들어가도, 그 일을 맡긴 턴과의 이음이 남는다", async () => {
    // 깨우는 글이 들어온 그 턴에서 모델이 막힌다. 앞 턴이 도는 중에 막으면 깨우는 글은 처음부터 바뀐 모델로 들어간다.
    const t = await mac("claude", (ctx, t, model) => { if (ctx.prompt.includes("맡긴 일이 끝났다")) t.allowed = new Set(["sonnet"]); return post(ctx, t, model); });
    await say(t, t.hq().id, "안녕하세요"); await answered(t, "답 기본");
    const hq = root(t), at = Date.now(), job = recordMacJob(t.store, { projectId: hq.projectId, memberId: hq.id, label: "전체시험", kind: "heavy", source: "run", turnRunId: "run_first", queuedAt: at, startedAt: at, endedAt: at, exitCode: 0, overlapped: false })!;
    const woke = t.store.enqueue({ projectId: hq.projectId, memberId: hq.id, kind: "system", text: "[시스템] 맡긴 일이 끝났다: 전체시험(종료 코드 0)", wake: true });
    linkMacJobWake(t.store, job, woke.id);
    void t.orch.pump(hq.id);
    await answered(t, "답 sonnet");
    const again = t.store.db.query<{ id: string }, [string]>("SELECT id FROM deliveries WHERE text LIKE '%맡긴 일이 끝났다%' AND id <> ?").all(woke.id);
    expect(again).toHaveLength(1);
    expect(jobTurnOf(t.store, again[0]!.id)).toBe("run_first");
  });

  test("Gemini 도 같다", async () => {
    const t = await mac("gemini", post);
    mkdirSync(join(t.home, "cache"), { recursive: true });
    writeFileSync(join(t.home, "cache", "gemini-models.json"), JSON.stringify({ models: [{ value: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium"] }], updatedAt: new Date().toISOString() }));
    t.allowed = new Set(["gemini-4-neon"]);
    await say(t, t.hq().id, "안녕하세요");
    await answered(t, "답 gemini-4-neon");
    expect(turnsWith(t, root(t).id, "안녕하세요")).toHaveLength(2);
  });
});
