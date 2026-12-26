// 0.3.0 팀장별 작업본 ②(명세 W8·W9·W15·R0~R4): 세션 쪽 — 실행 인자(막기 훅·추가 폴더·Codex shim·도구 시간), desiredConfig worktreeRole·다시 열기,
// 지침 조각, 동시 상한, 턴 끝 점검(진행 중·HEAD·summary·본판 변경 감지·미뤄 둔 ff)과 꺼짐 회귀 스냅샷.
// 실행기는 가짜(띄울 때 providerLaunch 로 실제 인자를 만든다), 저장소·펌프·도구는 진짜, git 은 mktemp 임시 저장소에서만 돈다(IAMCEO_WORKTREE_WRITES=1).
import { TEAM_LIMITS } from "../server/site-browser/team.ts";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Backend, CliProvider, Member } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { providerLaunch, type ProviderBins } from "../server/runner/providers.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";
import { WorktreeGit } from "../server/worktrees.ts";
import { CLAUDE_GUARD_MATCHER, guardTexts, type GitGuardConfig } from "../server/git-guard.ts";
import { ENGLISH_REPORT_RULE, flowPartsText, ROLE_PARTS } from "../server/roles.ts";
import { without, withoutNewFeatures } from "./fixtures/capabilities.ts";
import { withoutLaterLines } from "./fixtures/later-secretary-lines.ts";
import { compactSnapshot, captureOffSnapshot } from "./fixtures/worktree-off-snapshot.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";

const GiB = 1024 ** 3;

interface Launched { member: RunnerMember; argv: string[]; env: Record<string, string>; opts: StartOpts }

class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  readonly toolPermissionHooks = false;
  bins: ProviderBins = {};
  launches: Launched[] = [];
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, o: StartOpts) {
    const launch = providerLaunch(m, o, this.bins);
    this.launches.push({ member: m, argv: launch.argv, env: launch.env, opts: o });
    return { sessionId: m.sessionId ?? (m.cli === "gemini" ? `g${randomUUID().replaceAll("-", "")}` : randomUUID()), paneId: `t-${m.id}-${this.launches.length}` };
  }
  sessionExists() { return true; }
  async applyConfig(): Promise<SendResult> { throw new Error("core 는 같은 대화로 다시 연다"); }
  async send(m: RunnerMember, text: string): Promise<SendResult> {
    this.sent.push({ memberId: m.id, text });
    this.busy.add(m.id);
    const dispatch = this.store?.listDispatches(m.id).find(d => d.wireText === text && d.transportState === "write_started");
    return { ok: true, ...(dispatch ? { receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" as const } } : {}) };
  }
  isBusy(id: string) { return this.busy.has(id); }
  async compact(): Promise<SendResult> { return { ok: true, started: false }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt(m: RunnerMember) { setTimeout(() => this.end(m.id), 0); }
  async stop(m: RunnerMember) { this.busy.delete(m.id); }
  async screen() { return ""; }
  on(cb: (e: RunnerEvent) => void) { this.cb = cb; }
  async shutdown() {}
  end(memberId: string) { this.busy.delete(memberId); this.cb({ type: "turn_end", memberId, finalText: "", isError: false }); }
  last(memberId: string): Launched { const found = this.launches.filter(l => l.member.id === memberId).at(-1); if (!found) throw new Error(`no launch: ${memberId}`); return found; }
}

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const until = async (cond: () => boolean, label: string, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${label} 시간 초과`); await Bun.sleep(5); }
};

function git(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { PATH: GIT_PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function makeRepo(opts: { claudeMd?: boolean } = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wts-repo-")));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "시험");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "remote", "add", "origin", "https://example.invalid/x.git");
  writeFileSync(join(dir, "README.md"), "# 시험\n");
  writeFileSync(join(dir, ".gitignore"), ".env\nnode_modules/\n");
  if (opts.claudeMd) writeFileSync(join(dir, "CLAUDE.md"), "# 규칙\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(opts: { claudeMd?: boolean; lang?: "ko" | "en"; /** 작업본을 줄 수 없는 저장소처럼. */ off?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wts-home-")));
  const work = makeRepo(opts);
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude") };
  const db = openDb(config.dbPath);
  const store = new Store(db, new Bus(), new PushEventRecorder(new PushStore(db)));
  const runner = new FakeRunner();
  runner.store = store;
  runner.bins = { claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo", contextHome: home };
  store.patchSettings({ backend: "core", ...(opts.lang ? { reportLanguage: opts.lang } : {}) });
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: GIT_PATH, IAMCEO_WORKTREE_WRITES: "1" };
  // 0.4.0: 비서가 없는 프로젝트(비서로 옮기지 못하면 이렇게 돈다)에서 총괄이 대표 글을 받는 길을 본다. 서버가 저절로 옮기지 않게 분명히 끈다.
  const orch = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10 },
    worktreeEnv, disk: () => ({ freeBytes: 200 * GiB, totalBytes: 1000 * GiB }), worktreeGit: new WorktreeGit({ env: worktreeEnv }) });
  if (opts.off) orch.worktrees.refreshEligibility = async () => null;
  closers.push(() => orch.shutdown());
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });
  const priv = orch as unknown as {
    desiredConfig(m: Member): Record<string, unknown>; configPending(m: Member): boolean; rulesFor(m: Member, p: unknown): string;
    runtime(id: string): { worktreeHold?: boolean; worktreeTurn?: { base: Promise<unknown> } | null; turn: unknown };
  };
  return { home, work, config, store, runner, orch, project, priv };
}

type T = ReturnType<typeof setup>;

async function enable(t: T, req: { pmMayMerge?: boolean } = {}) {
  const lead = await t.orch.startConductor(t.project.id);
  await t.orch.pump(lead.id);
  await t.orch.setWorktreeMode(t.project.id, { enabled: true, ...req });
  await t.orch.pump(lead.id);
  return t.store.requireMember(lead.id);
}

async function add(t: T, name: string, handle: string, extra: { cli?: CliProvider; workspace?: "own" | "shared" } = {}) {
  const added = await t.orch.addMember(t.project.id, { name, handle, ...extra });
  await t.orch.pump(added.member.id);
  return t.store.requireMember(added.member.id);
}

/** Claude 실행 인자의 --settings JSON. */
const settingsOf = (argv: string[]) => JSON.parse(argv[argv.indexOf("--settings") + 1]!) as Record<string, any>;
const preToolUse = (settings: Record<string, any>) => (settings.hooks?.PreToolUse ?? []) as { matcher: string; hooks: { command: string; timeout: number }[] }[];
const guardFile = (t: T, memberId: string) => JSON.parse(readFileSync(join(t.home, "run", `${memberId}.git-guard.json`), "utf8")) as GitGuardConfig;
const pendingText = (t: T, memberId: string) => t.store.listPending(memberId).map(d => d.text).join("\n");

describe("꺼짐 = 지금 그대로(스냅샷, 1a67642 대조)", () => {
  const capture = () => captureOffSnapshot({ afterSecretary: async (orch, project) => { await orch.setWorktreeMode(project.id, { enabled: true }); } });
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/worktree-off-snapshot.json", import.meta.url), "utf8")) as { members: Record<string, unknown>; runScripts: Record<string, string> };

  test("0.4.0 기능을 모두 켠 서버에서도 비서 모드와 작업본을 끈 프로젝트의 총괄·팀장(Claude·Codex·Gemini)은 기준과 글자까지 같고, 늘어난 스크립트는 비서 모드의 중간 전달 훅 하나다", async () => {
    const snapshot = await capture(), plain = (members: Record<string, unknown>) => Object.fromEntries(Object.entries(members).filter(([name]) => name.startsWith("a-")));
    expect(Object.keys(plain(fixture.members))).toEqual(["a-lead", "a-pay", "a-search", "a-docs"]);
    expect(compactSnapshot(plain(snapshot.members))).toEqual(plain(fixture.members));
    const { "iamceo-interject-hook.mjs": hook, ...scripts } = snapshot.runScripts;
    expect(hook).toBeString();
    expect(scripts).toEqual(fixture.runScripts);
    expect(JSON.stringify(plain(snapshot.members))).not.toContain("interject");
    expect(snapshot.secretaryAfter).toEqual(snapshot.members["b-secretary"]);
  }, 60_000);

  // 비서 모드 프로젝트(b-)에는 0.4.0 의 새 도구와 조각이 실린다(tests/v040-together.test.ts). 여기서는 그 기능이 없는 서버로 견준다.
  test("꺼진 프로젝트의 총괄·팀장(Claude·Codex·Gemini)·PM·비서, 켜진 프로젝트의 비서: 실행 인자·설정·지침·도구·desiredConfig 가 기준과 같다", async () => {
    const snapshot = await withoutNewFeatures(capture);
    // 비서 모드 프로젝트(b-)의 PM·팀장에만 뒤에 더한 줄이 있다. 비서 모드를 끈 프로젝트(a-)는 손대지 않고 그대로 견준다.
    for (const [name, role] of [["b-pm", "pm"], ["b-ui", "worker"]] as const) {
      const member = snapshot.members[name] as { rules: string };
      member.rules = withoutLaterLines(role, member.rules);
    }
    expect(compactSnapshot({ members: snapshot.members, runScripts: snapshot.runScripts })).toEqual(fixture);
    // 비서 모드 프로젝트에서 작업본을 켜도 비서는 아무것도 받지 않는다(지침·훅·desiredConfig·도구·실행 인자 그대로).
    expect(snapshot.secretaryAfter).toEqual(snapshot.members["b-secretary"]);
  }, 60_000);

  test("꺼진 프로젝트: 작업본 칸·막기 훅·추가 폴더·shim 이 없고, 옛 적용 기록(칸 없음)으로 다시 열리지 않는다. 기록 없는 턴은 본판 status 를 부르지 않는다", async () => {
    const t = setup({ off: true });
    const lead = await t.orch.startConductor(t.project.id);
    const worker = await add(t, "결제 연동", "pay");
    const codex = await add(t, "검색", "search", { cli: "codex" });
    for (const member of [lead, worker, codex]) {
      const launch = t.runner.last(member.id);
      expect(launch.member.worktreeLaunch).toBeUndefined();
      expect(launch.argv).not.toContain("--add-dir");
      expect(launch.env.PATH).toBeUndefined();
      expect(t.priv.desiredConfig(t.store.requireMember(member.id)).worktreeRole).toBeUndefined();
      expect(t.priv.configPending(t.store.requireMember(member.id))).toBe(false);
      expect(existsSync(join(t.home, "run", `${member.id}.git-guard.json`))).toBe(false);
    }
    const settings = settingsOf(t.runner.last(worker.id).argv);
    expect(preToolUse(settings)).toEqual([]);
    expect(settings.permissions).toBeUndefined();
    expect(settings.claudeMdExcludes).toBeUndefined();
    // 기록 없는 팀장의 턴: 본판 status 를 부르지 않는다.
    const spy = spyOn(t.orch.worktrees, "baseStatusOf");
    t.store.enqueue({ projectId: t.project.id, memberId: worker.id, kind: "instruction", text: "일", wake: true });
    await t.orch.pump(worker.id);
    await until(() => t.runner.sent.some(s => s.memberId === worker.id), "보냄");
    t.runner.end(worker.id);
    await Bun.sleep(50);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }, 30_000);
});

describe("실행 인자(W8)", () => {
  test("작업본 팀장(Claude): PreToolUse 훅(matcher 전부)·permissions.deny·추적 CLAUDE.md 의 claudeMdExcludes·산출물 자리 --add-dir, 설정 파일의 ctx", async () => {
    const t = setup({ claudeMd: true });
    await enable(t);
    const member = await add(t, "결제 연동", "pay");
    const wt = t.store.getWorktreeForMember(member.id)!;
    const launch = t.runner.last(member.id);
    expect(launch.member.cwd).toBe(wt.path);
    expect(launch.member.worktreeLaunch?.role).toBe("own");
    const out = join(t.work, ".worktrees", ".out", wt.dir);
    expect(launch.argv.slice(launch.argv.indexOf("--add-dir"), launch.argv.indexOf("--add-dir") + 2)).toEqual(["--add-dir", out]);
    const settings = settingsOf(launch.argv);
    const hooks = preToolUse(settings);
    expect(hooks.map(h => h.matcher)).toEqual([CLAUDE_GUARD_MATCHER]);
    expect(hooks[0]!.hooks[0]!.command).toContain("iamceo-git-guard.mjs");
    expect(hooks[0]!.hooks[0]!.timeout).toBe(5);
    expect(settings.permissions).toEqual({ deny: ["EnterWorktree", "ExitWorktree"] });
    expect(settings.claudeMdExcludes).toEqual([join(t.work, "CLAUDE.md")]);
    const guard = guardFile(t, member.id);
    expect(guard.ctx).toEqual({ profile: "own", project: t.work, commonDir: join(t.work, ".git"), worktree: realpathSync(wt.path), outDir: realpathSync(out), branch: wt.branch, base: "main", remotes: ["origin"] });
    expect(guard.texts).toEqual(guardTexts("ko"));
    expect(t.priv.desiredConfig(member).worktreeRole).toBe("own");
  }, 30_000);

  test("공용 팀장·총괄(켜진 프로젝트): shared 판 훅·deny, 추가 폴더 없음. 추적 CLAUDE.md 가 없으면 claudeMdExcludes 없음", async () => {
    const t = setup();
    const lead = await enable(t);
    const shared = await add(t, "자료 조사", "research", { workspace: "shared" });
    for (const member of [lead, shared]) {
      const launch = t.runner.last(member.id);
      expect(launch.argv).not.toContain("--add-dir");
      const settings = settingsOf(launch.argv);
      expect(preToolUse(settings).map(h => h.matcher)).toEqual([CLAUDE_GUARD_MATCHER]);
      expect(settings.permissions).toEqual({ deny: ["EnterWorktree", "ExitWorktree"] });
      expect(settings.claudeMdExcludes).toBeUndefined();
      expect(guardFile(t, member.id).ctx.profile).toBe("shared");
      expect(guardFile(t, member.id).ctx.worktree).toBeUndefined();
    }
    expect(t.priv.desiredConfig(lead).worktreeRole).toBe("lead");
    expect(t.priv.desiredConfig(shared).worktreeRole).toBe("shared");
  }, 30_000);

  test("Codex 작업본 팀장: --add-dir 산출물 자리·공용 git 폴더, git shim PATH·설정 env. Gemini 작업본 팀장: 주입 폴더 뒤 --add-dir, 훅 설정의 gitGuard", async () => {
    const t = setup();
    await enable(t);
    const codex = await add(t, "검색 개선", "search", { cli: "codex" });
    const cwt = t.store.getWorktreeForMember(codex.id)!;
    const c = t.runner.last(codex.id);
    const dirs = c.argv.flatMap((arg, i) => arg === "--add-dir" ? [c.argv[i + 1]] : []);
    expect(dirs).toEqual([join(t.work, ".worktrees", ".out", cwt.dir), join(t.work, ".git")]);
    expect(c.env.PATH!.split(":")[0]).toBe(join(t.home, "run", "gitshim"));
    expect(c.env.IAMCEO_GIT_GUARD).toBe(join(t.home, "run", `${codex.id}.git-guard.json`));
    expect(existsSync(join(t.home, "run", "gitshim", "git"))).toBe(true);
    expect(c.argv.some(a => a.includes("tool_timeout_sec"))).toBe(false);
    // 이어 열 때는 --add-dir 를 주지 않는다: Codex 0.180 이 받지 않고 꺼진다. 샌드박스가 있으면 같은 폴더를 쓰기 자리로 준다.
    const files = { systemPromptFile: join(t.home, "rules.md"), mcpConfigFile: join(t.home, "mcp.json") };
    writeFileSync(files.systemPromptFile, "rules");
    writeFileSync(files.mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { command: "/bin/echo", args: ["mcp"], env: {} } } }));
    const again = (permissionMode: "bypassPermissions" | "default") => providerLaunch({ cli: "codex", id: codex.id, projectId: "p", handle: "search", name: "검색 개선", cwd: cwt.path, sessionId: "0199-a", paneId: null, model: null, effort: null, subagentModel: null,
      permissionMode, kind: "worker", worktreeLaunch: { role: "own", guard: { v: 1, ctx: { profile: "shared", project: t.work, commonDir: join(t.work, ".git"), base: "main", remotes: [] }, texts: guardTexts("ko") }, addDirs: dirs as string[] } } as RunnerMember, { ...files, resume: true }, { codexBin: "/bin/echo", contextHome: t.home }).argv;
    for (const mode of ["bypassPermissions", "default"] as const) {
      expect(again(mode)).not.toContain("--add-dir");
      expect(again(mode).slice(-2)).toEqual(["resume", "0199-a"]);
    }
    expect(again("default")).toContain(`sandbox_workspace_write.writable_roots=[${dirs.map(dir => JSON.stringify(dir)).join(",")}]`);
    expect(again("bypassPermissions").some(arg => arg.includes("writable_roots"))).toBe(false);

    const gemini = await add(t, "문서 정리", "docs", { cli: "gemini" });
    const gwt = t.store.getWorktreeForMember(gemini.id)!;
    const g = t.runner.last(gemini.id);
    const gdirs = g.argv.flatMap((arg, i) => arg === "--add-dir" ? [g.argv[i + 1]!] : []);
    expect(gdirs.length).toBe(2);
    expect(gdirs[0]).toContain(join(t.home, "run"));
    expect(gdirs[1]).toBe(join(t.work, ".worktrees", ".out", gwt.dir));
    const hookConfig = JSON.parse(readFileSync(`${gdirs[0]}.hook.json`, "utf8"));
    expect(hookConfig.gitGuard.ctx.profile).toBe("own");
    expect(hookConfig.gitGuard.ctx.worktree).toBe(realpathSync(gwt.path));
    const hooksFile = JSON.parse(readFileSync(join(gdirs[0]!, ".agents", "hooks.json"), "utf8"));
    expect(JSON.stringify(hooksFile)).toContain("iamceo-gemini-tool-hook-guard.mjs");
  }, 30_000);

  test("켜진 프로젝트의 Codex 총괄: IAMCEO 도구 시간 상한 300초(lead·lead-merge 만)", () => {
    const t = setup();
    const mcpConfigFile = join(t.home, "mcp.json");
    writeFileSync(mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { command: "/bin/echo", args: ["mcp"], env: { IAMCEO_URL: "http://127.0.0.1:1", IAMCEO_TOKEN: "x" } } } }));
    const systemPromptFile = join(t.home, "rules.md");
    writeFileSync(systemPromptFile, "rules");
    const base: RunnerMember = { cli: "codex", id: "m_lead", projectId: "p", handle: "lead", name: "총괄", cwd: t.work, sessionId: null, paneId: null, model: null, effort: null, subagentModel: null, permissionMode: "bypassPermissions", kind: "conductor" };
    const guard: GitGuardConfig = { v: 1, ctx: { profile: "shared", project: t.work, commonDir: join(t.work, ".git"), base: "main", remotes: [] }, texts: guardTexts("ko") };
    const argvOf = (role?: "lead" | "lead-merge" | "shared") => providerLaunch(role ? { ...base, worktreeLaunch: { role, guard, addDirs: [] } } : base, { systemPromptFile, mcpConfigFile, resume: false }, { codexBin: "/bin/echo", contextHome: t.home }).argv;
    for (const role of ["lead", "lead-merge"] as const) expect(argvOf(role)).toContain("mcp_servers.iamceo.tool_timeout_sec=300");
    expect(argvOf("shared")).not.toContain("mcp_servers.iamceo.tool_timeout_sec=300");
    expect(argvOf()).not.toContain("mcp_servers.iamceo.tool_timeout_sec=300");
    // 0.5.0: browser 를 받는 세션은 부름 하나의 끝(cutMs)보다 오래 기다린다. 작업본 총괄은 300초 그대로다.
    const web = (more: Partial<RunnerMember>) => providerLaunch({ ...base, webTools: true, ...more }, { systemPromptFile, mcpConfigFile, resume: false }, { codexBin: "/bin/echo", contextHome: t.home }).argv.filter(arg => arg.includes("tool_timeout_sec"));
    expect([web({ kind: "worker" }), web({ worktreeLaunch: { role: "lead", guard, addDirs: [] } })]).toEqual([["mcp_servers.iamceo.tool_timeout_sec=180"], ["mcp_servers.iamceo.tool_timeout_sec=300"]]);
    expect(TEAM_LIMITS.cutMs).toBeLessThan(180_000 - 20_000);
  });
});

describe("worktreeRole·다시 열기(W8·R4)", () => {
  test("켜면 총괄·공용 팀장이 쉬는 때 다시 열린다. pmMayMerge 를 바꾸면 총괄만, 끄면 공용 세션만 다시 열리고 작업본 팀장은 그대로(own)", async () => {
    const t = setup();
    const lead = await t.orch.startConductor(t.project.id);
    const shared = await add(t, "자료 조사", "research", { workspace: "shared" });
    expect(t.priv.configPending(t.store.requireMember(lead.id))).toBe(false);
    expect(t.priv.configPending(t.store.requireMember(shared.id))).toBe(false);
    await t.orch.setWorktreeMode(t.project.id, { enabled: true });
    expect(t.priv.configPending(t.store.requireMember(lead.id))).toBe(true);
    expect(t.priv.configPending(t.store.requireMember(shared.id))).toBe(true);
    await t.orch.pump(lead.id);
    await t.orch.pump(shared.id);
    expect(t.store.getAppliedConfig(lead.id)?.worktreeRole).toBe("lead");
    expect(t.store.getAppliedConfig(shared.id)?.worktreeRole).toBe("shared");
    const own = await add(t, "결제 연동", "pay");
    expect(t.store.getAppliedConfig(own.id)?.worktreeRole).toBe("own");

    await t.orch.setWorktreeMode(t.project.id, { enabled: true, pmMayMerge: true });
    expect(t.priv.desiredConfig(t.store.requireMember(lead.id)).worktreeRole).toBe("lead-merge");
    expect(t.priv.configPending(t.store.requireMember(lead.id))).toBe(true);
    expect(t.priv.configPending(t.store.requireMember(shared.id))).toBe(false);
    expect(t.priv.configPending(t.store.requireMember(own.id))).toBe(false);
    await t.orch.pump(lead.id);
    expect(t.runner.last(lead.id).opts.resume).toBe(true);

    t.store.setWorktreeAuto(t.project.id, { ok: false, code: "worktree_not_git", base: "main", at: 1 });
    expect(t.priv.desiredConfig(t.store.requireMember(lead.id)).worktreeRole).toBeUndefined();
    expect(t.priv.desiredConfig(t.store.requireMember(shared.id)).worktreeRole).toBeUndefined();
    expect(t.priv.desiredConfig(t.store.requireMember(own.id)).worktreeRole).toBe("own");
    expect(t.priv.configPending(t.store.requireMember(lead.id))).toBe(true);
    expect(t.priv.configPending(t.store.requireMember(shared.id))).toBe(true);
    expect(t.priv.configPending(t.store.requireMember(own.id))).toBe(false);
    await t.orch.pump(shared.id);
    expect(t.runner.last(shared.id).member.worktreeLaunch).toBeUndefined();
    expect(preToolUse(settingsOf(t.runner.last(shared.id).argv))).toEqual([]);
  }, 60_000);
});

describe("지침(R0~R3)", () => {
  test("R1 작업본 팀장·R2 공용 팀장·R3 총괄: 자리표시 없이 채워지고, 꺼진 세션은 그대로", async () => {
    const t = setup();
    const lead = await enable(t);
    const own = await add(t, "결제 연동", "pay");
    const shared = await add(t, "자료 조사", "research", { workspace: "shared" });
    const wt = t.store.getWorktreeForMember(own.id)!;
    const ownRules = t.priv.rulesFor(t.store.requireMember(own.id), t.project);
    expect(ownRules).toContain("## 작업본\n- 네 작업 폴더는 이 프로젝트의 작업본");
    expect(ownRules).toContain(`\`${wt.path}\`, 브랜치 \`${wt.branch}\``);
    expect(ownRules).toContain(`\`${join(t.work, ".worktrees", ".out", wt.dir)}\``);
    expect(ownRules).toContain(`- 준비: ${wt.setup!.note}`);
    expect(ownRules).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(ownRules).not.toContain(ROLE_PARTS["worktree-shared"]!.trim());
    const sharedRules = t.priv.rulesFor(t.store.requireMember(shared.id), t.project);
    expect(sharedRules).toContain(ROLE_PARTS["worktree-shared"]!.trim());
    expect(sharedRules).not.toContain("네 작업 폴더는 이 프로젝트의 작업본");
    const leadRules = t.priv.rulesFor(t.store.requireMember(lead.id), t.project);
    expect(leadRules).toContain("## 팀장별 작업본");
    expect(leadRules).toContain(ROLE_PARTS["worktree-merge-card"]!.trim());
    expect(leadRules).toContain(ROLE_PARTS["worktree-lead-overlap"]!.trim());
    // 반영 카드가 없는 서버의 총괄은 0.3.5 의 글 그대로다.
    const quoted = without(["mergeCards"], () => t.priv.rulesFor(t.store.requireMember(lead.id), t.project));
    expect(quoted).toBe(leadRules.replace(ROLE_PARTS["worktree-merge-card"]!.trim(), () => ROLE_PARTS["worktree-merge-quote"]!.trim()).replace(`\n${ROLE_PARTS["worktree-lead-overlap"]!.trimEnd()}`, ""));
    expect(leadRules).not.toContain(ROLE_PARTS["worktree-lead-pm"]!.trim());
    expect(leadRules).not.toMatch(/\{\{[A-Z_]+\}\}/);
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, pmMayMerge: true });
    expect(t.priv.rulesFor(t.store.requireMember(lead.id), t.project)).toContain(ROLE_PARTS["worktree-merge-pm"]!.trim());
    // 끄면 총괄·공용 팀장의 조각은 빠지고 작업본 팀장의 R1 은 그대로(기록 기준).
    t.store.setWorktreeAuto(t.project.id, { ok: false, code: "worktree_not_git", base: "main", at: 1 });
    expect(t.priv.rulesFor(t.store.requireMember(lead.id), t.project)).not.toContain("## 팀장별 작업본");
    expect(t.priv.rulesFor(t.store.requireMember(shared.id), t.project)).not.toContain(ROLE_PARTS["worktree-shared"]!.trim());
    // 켜 둔 프로그램의 처음 값은 작업본을 따르므로 그 조각도 함께 빠진다. 나머지는 글자까지 같다.
    const programs = flowPartsText("worker", { programs: true });
    expect(ownRules.split(programs)).toHaveLength(2);
    expect(t.priv.rulesFor(t.store.requireMember(own.id), t.project)).toBe(ownRules.replace(`\n\n${programs}`, ""));
  }, 60_000);

  test("비서 모드와 함께: PM 은 R3 + PM 두 줄, 팀장 R1 은 비서 모드 조각 뒤·보고 언어 줄 앞", async () => {
    const t = setup({ lang: "en" });
    const lead = await t.orch.startConductor(t.project.id);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await t.orch.setWorktreeMode(t.project.id, { enabled: true });
    const own = await add(t, "결제 연동", "pay");
    const rules = t.priv.rulesFor(t.store.requireMember(own.id), t.project);
    const secretaryAt = rules.indexOf("## 비서 모드"), worktreeAt = rules.indexOf("## 작업본"), englishAt = rules.indexOf(ENGLISH_REPORT_RULE);
    expect(secretaryAt).toBeGreaterThan(0);
    expect(worktreeAt).toBeGreaterThan(secretaryAt);
    expect(englishAt).toBeGreaterThan(worktreeAt);
    const pmRules = t.priv.rulesFor(t.store.requireMember(lead.id), t.project);
    expect(pmRules).toContain("## 팀장별 작업본");
    expect(pmRules).toContain(ROLE_PARTS["worktree-lead-pm"]!.trim());
    expect(pmRules.indexOf("## 팀장별 작업본")).toBeLessThan(pmRules.indexOf(ENGLISH_REPORT_RULE));
    const secretary = t.store.listMembers(t.project.id).find(m => m.kind === "secretary")!;
    expect(t.priv.rulesFor(secretary, t.project)).not.toContain("작업본");
    expect(t.priv.desiredConfig(secretary).worktreeRole).toBeUndefined();
  }, 60_000);
});

describe("동시 상한·펌프의 worktreeHold(W9)", () => {
  test("0.4.0: 작업본만의 동시 상한은 없다. 작업본 팀장 다섯이 함께 일하고, 전체 상한만 듣는다", async () => {
    const t = setup();
    t.store.patchSettings({ maxConcurrentTurns: 5 });
    await enable(t);
    const five: Member[] = [];
    for (const handle of ["aa", "bb", "cc", "dd", "ee"]) five.push(await add(t, `일 ${handle}`, handle));
    const shared = await add(t, "공용", "shared", { workspace: "shared" });
    for (const m of [...five, shared]) t.store.enqueue({ projectId: t.project.id, memberId: m.id, kind: "instruction", text: `일 ${m.handle}`, wake: true });
    for (const m of [...five, shared]) await t.orch.pump(m.id);
    await until(() => five.every(m => t.runner.sent.some(s => s.memberId === m.id)), "다섯 보냄");
    expect(t.store.pumpVerdict(shared.id)?.runLimit).toEqual({ used: 5, limit: 5 });
  }, 60_000);

  test("꺼진 프로젝트의 전체 상한 대기에는 scope 가 없다", async () => {
    const t = setup({ off: true });
    t.store.patchSettings({ maxConcurrentTurns: 1 });
    await t.orch.startConductor(t.project.id);
    const a = await add(t, "가", "aa"), b = await add(t, "나", "bb");
    for (const m of [a, b]) t.store.enqueue({ projectId: t.project.id, memberId: m.id, kind: "instruction", text: "일", wake: true });
    await t.orch.pump(a.id);
    await t.orch.pump(b.id);
    expect(t.store.pumpVerdict(b.id)?.runLimit).toEqual({ used: 1, limit: 1 });
  }, 30_000);

  test("worktreeHold 인 팀장에게는 턴을 시작하지 않고(waking), 풀리면 보낸다", async () => {
    const t = setup();
    await enable(t);
    const a = await add(t, "가", "aa");
    t.priv.runtime(a.id).worktreeHold = true;
    t.store.enqueue({ projectId: t.project.id, memberId: a.id, kind: "instruction", text: "일", wake: true });
    await t.orch.pump(a.id);
    expect(t.store.pumpVerdict(a.id)?.code).toBe("waking");
    expect(t.runner.sent.some(s => s.memberId === a.id)).toBe(false);
    t.priv.runtime(a.id).worktreeHold = false;
    await until(() => t.runner.sent.some(s => s.memberId === a.id), "풀린 뒤 보냄");
  }, 30_000);
});

describe("턴 끝 점검(W9)", () => {
  /** 턴 하나를 연다. 끝낼 때는 end(): 완료 보고를 남기고 끝내 보고 보완 턴이 이어지지 않게 한다. */
  async function turn(t: T, member: Member, during?: () => void) {
    t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", text: `일 ${randomUUID()}`, wake: true });
    await t.orch.pump(member.id);
    await until(() => !!t.priv.runtime(member.id).turn && t.runner.busy.has(member.id), "턴 열림");
    await t.priv.runtime(member.id).worktreeTurn?.base;
    during?.();
  }
  /** 완료 보고를 남기고 끝낸다(완료 보고는 총괄을 깨운다. 총괄의 턴은 본판 변경 감지의 셈에 들지 않는다). */
  async function end(t: T, member: Member) {
    await t.orch.handleAgentTool(t.store.requireMember(member.id), "post", { kind: "완료", title: "끝" });
    t.runner.end(member.id);
  }
  /** 그 팀장에게 간 글(대기 중이거나 이미 보낸 것). 시스템 줄은 다음 전달 앞에 붙어 함께 나간다. */
  const seen = (t: T, memberId: string) => `${pendingText(t, memberId)}\n${t.runner.sent.filter(s => s.memberId === memberId).map(s => s.text).join("\n")}`;
  const settle = () => Bun.sleep(200);

  test("본판 변경 감지: 작업본 팀장 턴 동안 본판 파일이 바뀌면 그 팀장 시스템 줄·총괄 알림 하나. 공용 세션이 같이 돌면 알리지 않는다", async () => {
    const t = setup();
    const lead = await enable(t);
    const own = await add(t, "결제 연동", "pay");
    const shared = await add(t, "자료 조사", "research", { workspace: "shared" });
    await turn(t, own, () => writeFileSync(join(t.work, "a.txt"), "x\n"));
    t.runner.end(own.id);
    await until(() => seen(t, own.id).includes("a.txt"), "팀장 줄");
    const wt = t.store.getWorktreeForMember(own.id)!;
    expect(seen(t, own.id)).toContain(wt.path);
    await until(() => seen(t, lead.id).includes("a.txt"), "총괄 알림");
    expect(t.store.listPending(lead.id).filter(d => d.text.includes("a.txt")).every(d => !d.wake)).toBe(true);

    // 공용 팀장이 같은 때 일하면 누구의 것인지 몰라 알리지 않는다.
    await turn(t, own);
    t.store.enqueue({ projectId: t.project.id, memberId: shared.id, kind: "instruction", text: "조사", wake: true });
    await t.orch.pump(shared.id);
    await until(() => t.runner.sent.some(s => s.memberId === shared.id), "공용 보냄");
    writeFileSync(join(t.work, "b.txt"), "x\n");
    t.runner.end(own.id);
    await settle();
    expect(seen(t, own.id)).not.toContain("b.txt");
    expect(seen(t, lead.id)).not.toContain("b.txt");
    t.runner.end(shared.id);
  }, 60_000);

  test("본판 변경 감지: 총괄(PM)·비서의 턴은 셈에 들지 않는다. 작업본 팀장의 완료 보고가 총괄을 깨워 같은 때 돌아도 알린다", async () => {
    const t = setup();
    const lead = await enable(t);
    const own = await add(t, "결제 연동", "pay");
    await turn(t, own, () => writeFileSync(join(t.work, "d.txt"), "x\n"));
    // 완료 보고가 총괄을 깨운다(총괄의 턴이 팀장 턴 끝보다 먼저 열린다).
    await t.orch.handleAgentTool(t.store.requireMember(own.id), "post", { kind: "완료", title: "끝" });
    await until(() => t.runner.busy.has(lead.id), "총괄 깨어남");
    t.runner.end(own.id);
    await until(() => seen(t, own.id).includes("d.txt"), "팀장 줄");
    await until(() => seen(t, lead.id).includes("d.txt"), "총괄 알림");
    // 총괄이 일하는 중인 동안 연 팀장의 턴도 마찬가지다.
    await turn(t, own, () => writeFileSync(join(t.work, "e.txt"), "x\n"));
    expect(t.runner.busy.has(lead.id)).toBe(true);
    t.runner.end(own.id);
    await until(() => seen(t, own.id).includes("e.txt"), "팀장 줄 2");
    t.runner.end(lead.id);
  }, 60_000);

  test("작업본 팀장 둘의 턴이 겹치면 둘 다 '네가 한 것이면' 줄, 총괄 알림은 하나", async () => {
    const t = setup();
    const lead = await enable(t);
    const a = await add(t, "가", "aa"), b = await add(t, "나", "bb");
    await turn(t, a);
    await turn(t, b);
    writeFileSync(join(t.work, "c.txt"), "x\n");
    t.runner.end(a.id);
    await until(() => seen(t, a.id).includes("c.txt"), "가 줄");
    t.runner.end(b.id);
    await until(() => seen(t, b.id).includes("c.txt"), "나 줄");
    await settle();
    expect(seen(t, lead.id).split("c.txt").length - 1).toBe(1);
  }, 60_000);

  test("브랜치가 바뀌면 한 번만 알리고, rebase·merge 가 멈춰 있으면 브랜치 알림 대신 진행 중 알림. 앞섬·미커밋을 기록에 적는다", async () => {
    const t = setup();
    await enable(t);
    const own = await add(t, "결제 연동", "pay");
    const wt = t.store.getWorktreeForMember(own.id)!;
    writeFileSync(join(wt.path, "pay.ts"), "export {};\n");
    git(wt.path, "add", "pay.ts");
    git(wt.path, "commit", "-q", "-m", "결제");
    writeFileSync(join(wt.path, "draft.ts"), "x\n");
    await turn(t, own);
    await end(t, own);
    await until(() => t.store.getWorktree(wt.id)?.lastCheckedAt !== null, "summary");
    expect(t.store.getWorktree(wt.id)).toMatchObject({ lastAhead: 1, lastBehind: 0, lastDirty: 1 });

    git(wt.path, "switch", "-q", "-c", "elsewhere");
    await turn(t, own);
    await end(t, own);
    await until(() => seen(t, own.id).includes("git switch iamceo/"), "브랜치 알림");
    const count = () => seen(t, own.id).split(`git switch ${wt.branch}`).length - 1;
    await turn(t, own);
    await end(t, own);
    await settle();
    expect(count()).toBe(1);

    // 진행 중 표시는 관리 폴더(gitdir 줄)에서 읽는다.
    const admin = t.orch.worktrees.adminDirOf(wt)!;
    writeFileSync(join(admin, "MERGE_HEAD"), git(t.work, "rev-parse", "main") + "\n");
    await turn(t, own);
    await end(t, own);
    await until(() => seen(t, own.id).includes("MERGE_HEAD"), "진행 중 알림");
    expect(count()).toBe(1);
  }, 60_000);

  test("미뤄 둔 맞추기(ff_pending): 턴 끝에 깨끗하면 본판 끝으로 ff 하고 내린다. 앞선 커밋이 있으면 ff 하지 못하고 내린다", async () => {
    const t = setup();
    await enable(t);
    const own = await add(t, "결제 연동", "pay");
    const wt = t.store.getWorktreeForMember(own.id)!;
    writeFileSync(join(t.work, "main.txt"), "x\n");
    git(t.work, "add", "main.txt");
    git(t.work, "commit", "-q", "-m", "본판 진행");
    t.store.patchWorktree(wt.id, { ffPending: true });
    await turn(t, own);
    await end(t, own);
    await until(() => t.store.getWorktree(wt.id)?.ffPending === false, "ff");
    expect(git(t.work, "rev-parse", wt.branch)).toBe(git(t.work, "rev-parse", "main"));

    writeFileSync(join(wt.path, "own.txt"), "x\n");
    git(wt.path, "add", "own.txt");
    git(wt.path, "commit", "-q", "-m", "팀장 커밋");
    writeFileSync(join(t.work, "main2.txt"), "x\n");
    git(t.work, "add", "main2.txt");
    git(t.work, "commit", "-q", "-m", "본판 진행 2");
    const before = git(t.work, "rev-parse", wt.branch);
    t.store.patchWorktree(wt.id, { ffPending: true });
    await turn(t, own);
    await end(t, own);
    await until(() => t.store.getWorktree(wt.id)?.ffPending === false, "내림");
    expect(git(t.work, "rev-parse", wt.branch)).toBe(before);
  }, 60_000);
});
