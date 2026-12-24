// 0.3.0 팀장별 작업본 ① 서버 바닥(명세 W1·W2·W3·W4·W5·W6·W7·W12·W13).
// 실행기는 가짜, 저장소·전달 펌프·도구는 진짜, git 은 mktemp 임시 저장소에서 진짜로 돈다(IAMCEO_WORKTREE_WRITES=1 을 Orchestrator 환경으로만 넘긴다).
// 라이브 저장소·라이브 홈은 건드리지 않는다.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_HEADERS, type Backend, type Member } from "../shared/types.ts";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { ApiError, Store } from "../server/store.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { gitFailureLine, adminDir, changedIgnored, cloneTree, ignoredFingerprint, inProgress, lockOwner, ProjectLocks, spawnGit, WorktreeGit, writesAllowed, type GitSpawn } from "../server/worktrees.ts";
import { SWEEP_IDLE_MS } from "../server/flows/worktree.ts";
import { localFileRoots } from "../server/local-files.ts";
import { exportProjectZip } from "../server/lifecycle/project-data.ts";
import { createBackup } from "../server/backup.ts";
import { restoreBackup } from "../server/restore.ts";
import { DISK_LOW_BYTES, SystemWatch } from "../server/system-watch.ts";
import { Database } from "bun:sqlite";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";

const GiB = 1024 ** 3;

class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  starts: { memberId: string; cwd: string; resume: boolean; folderAtStart: boolean }[] = [];
  failStart = new Set<string>();
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, o: StartOpts) {
    this.starts.push({ memberId: m.id, cwd: m.cwd, resume: o.resume, folderAtStart: existsSync(join(m.cwd, ".git")) });
    if (this.failStart.has(m.name)) throw new CoreError("refused", "가짜 기동 실패");
    return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${this.starts.length}` };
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
}

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const until = async (cond: () => boolean, label: string, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${label} 시간 초과`); await Bun.sleep(5); }
};

/** 임시 저장소에서만 git 을 부른다. */
function git(dir: string, ...args: string[]): { code: number; out: string } {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { PATH: GIT_PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
}
function ok(dir: string, ...args: string[]): string {
  const r = git(dir, ...args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
  return r.out;
}

/** 진짜 git 임시 저장소: main 에 커밋 둘, 무시되는 .env·node_modules·supabase/. */
function makeRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-repo-")));
  ok(dir, "init", "-q", "-b", "main");
  ok(dir, "config", "user.name", "시험");
  ok(dir, "config", "user.email", "test@example.invalid");
  ok(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "# 시험\n");
  writeFileSync(join(dir, ".gitignore"), ".env\n.env.*\nnode_modules/\nsupabase/\n");
  writeFileSync(join(dir, "package-lock.json"), "{\"lockfileVersion\":3}\n");
  ok(dir, "add", "-A");
  ok(dir, "commit", "-q", "-m", "init");
  writeFileSync(join(dir, ".env"), "TOKEN=시험\n");
  writeFileSync(join(dir, ".env.example"), "TOKEN=\n");
  mkdirSync(join(dir, "node_modules", "left-pad"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  mkdirSync(join(dir, "supabase"), { recursive: true });
  writeFileSync(join(dir, "supabase", "seed.sql"), "select 1;\n");
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(opts: { writes?: "1" | "0" | null; repo?: string; free?: number; spawn?: GitSpawn } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-home-")));
  const work = opts.repo ?? makeRepo();
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/false" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude") };
  const db = openDb(config.dbPath);
  const bus = new Bus();
  const store = new Store(db, bus, new PushEventRecorder(new PushStore(db)));
  const runner = new FakeRunner();
  runner.store = store;
  store.patchSettings({ backend: "core" });
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: GIT_PATH };
  if (opts.writes !== null) worktreeEnv.IAMCEO_WORKTREE_WRITES = opts.writes ?? "1";
  let free = opts.free ?? 200 * GiB;
  // 0.4.0: 비서가 없는 프로젝트(비서로 옮기지 못하면 이렇게 돈다)에서 총괄이 대표 글을 받는 길을 본다. 서버가 저절로 옮기지 않게 분명히 끈다.
  const orch = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10 },
    worktreeEnv, disk: () => ({ freeBytes: free, totalBytes: 1000 * GiB }), worktreeGit: new WorktreeGit({ env: worktreeEnv, ...(opts.spawn ? { spawn: opts.spawn } : {}) }) });
  closers.push(() => orch.shutdown());
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });
  const call = (member: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(member.id), name, args);
  return { home, work, config, db, bus, store, runner, orch, project, call, setFree: (bytes: number) => { free = bytes; } };
}

async function enabled(opts: Parameters<typeof setup>[0] = {}) {
  const t = setup(opts);
  const lead = await t.orch.startConductor(t.project.id);
  await t.orch.pump(lead.id);
  const result = await t.orch.setWorktreeMode(t.project.id, { enabled: true });
  return { ...t, lead: t.store.requireMember(lead.id), result };
}

async function addOwn(t: Awaited<ReturnType<typeof enabled>>, name = "결제 연동", handle = "pay") {
  const added = await t.orch.addMember(t.project.id, { name, handle });
  await t.orch.pump(added.member.id);
  return { member: t.store.requireMember(added.member.id), wt: t.store.getWorktreeForMember(added.member.id)! };
}

describe("0.3.5 만들기 실패의 까닭", () => {
  const failure = async (t: Awaited<ReturnType<typeof enabled>>) => { try { await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }); return null; } catch (e) { return e as { code?: string; message: string }; } };

  test("같은 worktree_create_failed 라도 git 이 말한 까닭 한 줄이 붙는다(훅 실패, 'iamceo' 브랜치가 이미 있음). 이 Mac 의 폴더 경로와 비밀 값은 싣지 않는다", async () => {
    const hook = await enabled();
    const secret = `ghp_${"a1B2".repeat(9)}`;
    writeFileSync(join(hook.work, ".git", "hooks", "post-checkout"), `#!/bin/sh\necho "fatal: hook needs $PWD/setup.sh token ${secret}" >&2\nexit 3\n`, { mode: 0o755 });
    const refused = await failure(hook);
    expect(refused?.code).toBe("worktree_create_failed");
    expect(refused?.message).toStartWith("작업본을 만들지 못했습니다 (git: fatal: hook needs …/setup.sh");
    expect(refused?.message).not.toContain(hook.work);
    expect(refused?.message).not.toContain(secret);

    const taken = await enabled();
    ok(taken.work, "branch", "iamceo");
    const blocked = await failure(taken);
    expect(blocked?.code).toBe("worktree_create_failed");
    expect(blocked?.message).toContain("refs/heads/iamceo");
  }, 60_000);

  test("gitFailureLine: 진행 글은 까닭이 아니다. 글이 없으면 종료 코드, 시간이 넘었으면 그렇게 적는다", () => {
    const result = (stderr: string, extra = {}) => ({ code: 128, stdout: "", stderr, timedOut: false, ...extra });
    expect(gitFailureLine(result("Preparing worktree (new branch 'iamceo/pay')\ngit-lfs: command not found\nerror: external filter 'git-lfs smudge -- %f' failed 127\nfatal: a.bin: smudge filter lfs failed\n"))).toBe("git: fatal: a.bin: smudge filter lfs failed");
    expect(gitFailureLine(result("Preparing worktree (new branch 'iamceo/pay')\nHEAD is now at 1a2b3c4 init\n"))).toBe("git: exit code 128");
    expect(gitFailureLine(result("", { code: -1, timedOut: true }))).toBe("git: timed out");
    expect(gitFailureLine(result(`fatal: ${"가".repeat(400)}`)).length).toBeLessThan(220);
  });
});

const codeOf = async (work: Promise<unknown>) => { try { await work; return "ok"; } catch (e) { return e instanceof ApiError ? e.code : (e as Error).message; } };
const snapshot = (dir: string) => ({
  worktrees: git(dir, "worktree", "list", "--porcelain").out,
  refs: git(dir, "for-each-ref", "--format=%(refname) %(objectname)").out,
  exclude: existsSync(join(dir, ".git", "info", "exclude")) ? readFileSync(join(dir, ".git", "info", "exclude"), "utf8") : "",
});

describe("켜기 검사·쓰기 서버(W1·§12-2)", () => {
  test("git 아님·하위 폴더·linked worktree·커밋 없음·detached·base 없음·본사를 거절한다", async () => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-plain-")));
    closers.push(() => rmSync(plain, { recursive: true, force: true }));
    const t = setup({ repo: plain });
    expect(await codeOf(t.orch.setWorktreeMode(t.project.id, { enabled: true }))).toBe("worktree_not_git");

    const repo = makeRepo();
    mkdirSync(join(repo, "sub"));
    const sub = t.store.createProject({ name: "하위", cwd: join(repo, "sub"), runnerEnabled: true });
    expect(await codeOf(t.orch.setWorktreeMode(sub.id, { enabled: true }))).toBe("worktree_not_repo_root");
    ok(repo, "worktree", "add", "-q", join(repo, "..", `${repo.split("/").pop()}-linked`));
    const linkedPath = join(repo, "..", `${repo.split("/").pop()}-linked`);
    closers.push(() => rmSync(linkedPath, { recursive: true, force: true }));
    const linked = t.store.createProject({ name: "연결", cwd: realpathSync(linkedPath), runnerEnabled: true });
    expect(await codeOf(t.orch.setWorktreeMode(linked.id, { enabled: true }))).toBe("worktree_not_repo_root");

    const empty = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-empty-")));
    closers.push(() => rmSync(empty, { recursive: true, force: true }));
    ok(empty, "init", "-q", "-b", "main");
    const none = t.store.createProject({ name: "빈 저장소", cwd: empty, runnerEnabled: true });
    expect(await codeOf(t.orch.setWorktreeMode(none.id, { enabled: true }))).toBe("worktree_no_commits");

    const detachedRepo = makeRepo();
    ok(detachedRepo, "checkout", "-q", "--detach");
    const detached = t.store.createProject({ name: "떼어짐", cwd: detachedRepo, runnerEnabled: true });
    expect(await codeOf(t.orch.setWorktreeMode(detached.id, { enabled: true }))).toBe("worktree_base_detached");
    const fine = t.store.createProject({ name: "기준 없음", cwd: makeRepo(), runnerEnabled: true });
    expect(await codeOf(t.orch.setWorktreeMode(fine.id, { enabled: true, base: "nope" }))).toBe("worktree_base_missing");
    expect(await codeOf(t.orch.setWorktreeMode("hq", { enabled: true }))).toBe("worktree_hq_unsupported");
    // 거절된 켜기는 저장하지 않는다.
    expect(t.store.worktreeModeOn(fine.id)).toBe(false);
    expect(t.store.requireProject(fine.id).worktrees).toBeUndefined();
  });

  test("쓰기 서버가 아니면(라이브 홈 아님·IAMCEO_WORKTREE_WRITES=0) PUT 은 켜기·끄기·상한 모두 거절하고 저장소를 바꾸지 않는다", async () => {
    for (const writes of [null, "0"] as const) {
      const t = setup({ writes });
      const before = snapshot(t.work);
      expect(await codeOf(t.orch.setWorktreeMode(t.project.id, { enabled: true }))).toBe("worktree_writes_disabled");
      expect(await codeOf(t.orch.setWorktreeMode(t.project.id, { enabled: false }))).toBe("worktree_writes_disabled");
      expect(await codeOf(t.orch.setWorktreeMode(t.project.id, { enabled: true, maxActive: 1 }))).toBe("worktree_writes_disabled");
      // 시험 서버가 라이브 설정을 그대로 읽어도(켜짐 기록이 있어도) 만들기·기동 점검·정리가 저장소에 쓰지 않는다.
      t.store.setWorktreeMode(t.project.id, { enabled: true, base: "main", pmMayMerge: false, maxActive: 2, maxWorktrees: 4 });
      expect(t.store.requireProject(t.project.id).worktrees?.writable).toBe(false);
      const lead = await t.orch.startConductor(t.project.id);
      await t.orch.pump(lead.id);
      expect(await codeOf(t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }))).toBe("worktree_writes_disabled");
      await t.orch.recover();
      await t.orch.sweepWorktrees({ ignoreAge: true });
      expect(snapshot(t.work)).toEqual(before);
      // HTTP 도 같은 코드로 거절한다(앱 스위치는 writable false 를 보고 회색).
      const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
      closers.push(async () => { await server.stop(); });
      const put = await fetch(`http://127.0.0.1:${server.port}/api/projects/${t.project.id}/worktrees`, { method: "PUT", headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
      expect(put.status).toBe(409);
      expect(((await put.json()) as { code: string }).code).toBe("worktree_writes_disabled");
    }
    expect(writesAllowed("/tmp/x", { IAMCEO_WORKTREE_WRITES: "1" })).toBe(true);
    expect(writesAllowed("/Users/someone/.iamceo", {}, "/Users/someone")).toBe(true);
    expect(writesAllowed("/Users/someone/.iamceo", { IAMCEO_WORKTREE_WRITES: "0" }, "/Users/someone")).toBe(false);
    expect(writesAllowed("/tmp/rehearse/.iamceo", {}, "/Users/someone")).toBe(false);
  });

  test("켜면 Project.worktrees·경고, 기록이 있으면 기준 브랜치를 못 바꾼다, 끄면 설정만 끈다(기록이 남은 동안 칸은 남는다)", async () => {
    const t = await enabled();
    const mode = t.result.mode;
    expect(mode).toEqual({ enabled: true, base: "main", pmMayMerge: false, maxActive: 2, maxWorktrees: 4 });
    expect(t.store.requireProject(t.project.id).worktrees).toEqual({ ...mode, writable: true });
    const codes = t.result.warnings.map(w => w.code);
    expect(codes).toContain("worktree.warn_copy");
    expect(codes).toContain("worktree.warn_ignored");
    expect(codes).toContain("worktree.warn_trust");
    expect(t.result.warnings.find(w => w.code === "worktree.warn_ignored")!.text).toContain("supabase/");
    expect(t.result.warnings.find(w => w.code === "worktree.warn_ignored")!.text).not.toContain(".worktrees");
    ok(t.work, "branch", "dev");
    await addOwn(t);
    expect(await codeOf(t.orch.setWorktreeMode(t.project.id, { enabled: true, base: "dev" }))).toBe("worktree_base_locked");
    // 0.3.2 점검: 기준 브랜치의 이름이 바뀌면 까닭을 알리고, 남은 작업본이 있어도 새 이름으로 옮긴다. 다른 줄기(갈라진 커밋이 없음)로는 옮기지 않는다.
    ok(t.work, "branch", "-m", "main", "master");
    expect(await codeOf(addOwn(t, "둘째", "second"))).toBe("worktree_base_missing");
    ok(t.work, "checkout", "-q", "--orphan", "other"); ok(t.work, "commit", "-q", "--allow-empty", "-m", "다른 줄기"); ok(t.work, "checkout", "-q", "-f", "master");
    expect(await codeOf(t.orch.setWorktreeMode(t.project.id, { enabled: true, base: "other" }))).toBe("worktree_base_locked");
    expect((await t.orch.setWorktreeMode(t.project.id, { enabled: true, base: "master" })).mode.base).toBe("master");
    expect(t.store.listWorktrees(t.project.id).map(w => w.baseRef)).toEqual(["master"]);
    const off = await t.orch.setWorktreeMode(t.project.id, { enabled: false });
    expect(off.mode.enabled).toBe(false);
    expect(off.project.worktrees?.enabled).toBe(false);
    expect(t.store.worktreeInUse(t.project.id)).toBe(true);
  });

  test("경고: 뒤처짐·미커밋·디스크·공용 팀장·감시 도구·Claude MCP 이름(값은 안 실림)·Swift", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "Package.swift"), "// swift-tools-version:5.9\n");
    writeFileSync(join(repo, "tsconfig.json"), "{\"compilerOptions\":{}}\n");
    writeFileSync(join(repo, "metro.config.js"), "module.exports = { watchFolders: [root] };\n");
    ok(repo, "add", "Package.swift", "tsconfig.json", "metro.config.js");
    ok(repo, "commit", "-q", "-m", "swift");
    writeFileSync(join(repo, "README.md"), "# 바뀜\n");
    const t = setup({ repo, free: 12 * GiB });
    mkdirSync(join(t.home, "claude"), { recursive: true });
    writeFileSync(join(t.home, "claude", ".claude.json"), JSON.stringify({ projects: { [repo]: { mcpServers: { blender: { command: "secret-value" } } } } }));
    const lead = await t.orch.startConductor(t.project.id);
    await t.orch.pump(lead.id);
    await t.orch.addMember(t.project.id, { name: "문서 정리", handle: "docs" });
    const { warnings } = await t.orch.setWorktreeMode(t.project.id, { enabled: true });
    const text = (code: string) => warnings.find(w => w.code === code)?.text ?? "";
    expect(text("worktree.warn_dirty")).toContain("1");
    expect(text("worktree.warn_disk_low")).toContain("12");
    expect(text("worktree.warn_shared")).toContain("1");
    expect(text("worktree.warn_watchers")).toContain("metro.config.js");
    expect(text("worktree.warn_watchers")).toContain("tsconfig.json");
    expect(text("worktree.warn_mcp")).toContain("blender");
    expect(JSON.stringify(warnings)).not.toContain("secret-value");
    expect(text("worktree.warn_swift")).not.toBe("");
  });
});

describe("만들기·준비(W4·W5)", () => {
  test("team_add(own): 경로·브랜치·lock 까닭·exclude 한 줄·산출물 폴더·.env 복사·node_modules 복제·지문, 본판은 깨끗", async () => {
    const t = await enabled();
    const gitignore = readFileSync(join(t.work, ".gitignore"), "utf8");
    const reply = await t.call(t.lead, "team_add", { name: "결제 연동", role: "결제 붙이기", handle: "pay" });
    const member = t.store.listMembers(t.project.id).find(m => m.handle === "pay")!;
    const wt = t.store.getWorktreeForMember(member.id)!;
    expect(reply.text).toContain(".worktrees/pay");
    expect(reply.text).toContain("iamceo/pay");
    expect(member.cwd).toBe(join(t.work, ".worktrees", "pay"));
    expect(member.worktree).toEqual({ id: wt.id, branch: "iamceo/pay", base: "main", state: "active", ahead: null, dirty: null, outDir: join(t.work, ".worktrees", ".out", "pay") });
    expect(wt.state).toBe("active");
    expect(t.runner.starts.find(s => s.memberId === member.id)).toMatchObject({ cwd: wt.path, folderAtStart: true });
    const list = git(t.work, "worktree", "list", "--porcelain").out;
    expect(list).toContain(`locked IAMCEO ${wt.id}`);
    expect(lockOwner(`IAMCEO ${wt.id}`)).toBe(wt.id);
    expect(readFileSync(join(t.work, ".git", "info", "exclude"), "utf8").split("\n").filter(l => l === "/.worktrees/")).toHaveLength(1);
    expect(readFileSync(join(t.work, ".gitignore"), "utf8")).toBe(gitignore);
    expect(git(t.work, "status", "--porcelain").out).toBe("");
    expect(git(t.work, "add", "-A", "--dry-run").out).toBe("");
    expect(existsSync(join(t.work, ".worktrees", ".out", "pay"))).toBe(true);
    // 준비: .env 만 복사(예시 파일 제외), node_modules 는 잠금 파일이 같아 복제(링크 수 1), 지문에 BUILD_DIRS 아래는 없다.
    expect(readFileSync(join(wt.path, ".env"), "utf8")).toBe("TOKEN=시험\n");
    expect(existsSync(join(wt.path, ".env.example"))).toBe(false);
    expect(lstatSync(join(wt.path, "node_modules", "left-pad", "index.js")).nlink).toBe(1);
    expect(wt.setup?.copied).toEqual([".env"]);
    expect(wt.setup?.cloned).toEqual(["node_modules"]);
    expect(Object.keys(wt.setup!.fingerprint as object)).toEqual([".env"]);
    expect(wt.setup?.note).toContain("1");
    // 두 번째 작업본도 exclude 한 줄 그대로.
    await addOwn(t, "화면 개선", "ui");
    expect(readFileSync(join(t.work, ".git", "info", "exclude"), "utf8").split("\n").filter(l => l === "/.worktrees/")).toHaveLength(1);
  });

  test("명부 트랜잭션이 던지면 방금 만든 작업본·브랜치·산출물 폴더를 되돌리고 기록도 남기지 않는다", async () => {
    const t = await enabled();
    await t.orch.addMember(t.project.id, { name: "조사", handle: "docs", workspace: "shared" });
    const before = snapshot(t.work);
    // 이미 있는 핸들: 작업본(dir docs)은 만들어진 뒤 명부 쓰기에서 던진다.
    const created = spyOn(t.orch.worktrees, "create");
    expect(await codeOf(t.orch.addMember(t.project.id, { name: "문서 고치기", handle: "docs" }))).toBe("handle_taken");
    expect(created).toHaveBeenCalledTimes(1);
    expect((await (created.mock.results[0]!.value as ReturnType<typeof t.orch.worktrees.create>)).dir).toBe("docs");
    created.mockRestore();
    expect(existsSync(join(t.work, ".worktrees", "docs"))).toBe(false);
    expect(existsSync(join(t.work, ".worktrees", ".out", "docs"))).toBe(false);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/docs").code).not.toBe(0);
    expect(t.store.listWorktrees(t.project.id)).toEqual([]);
    expect(snapshot(t.work).worktrees).toBe(before.worktrees);
    expect(snapshot(t.work).refs).toBe(before.refs);
  });

  test("dir 겹침(일반 폴더·브랜치·.out·살아 있는 기록) → -2, 공용·하위 폴더 cwd 거절, 수 상한·디스크 하한", async () => {
    const t = await enabled();
    mkdirSync(join(t.work, ".worktrees", "pay"), { recursive: true });
    ok(t.work, "branch", "iamceo/pay-2");
    mkdirSync(join(t.work, ".worktrees", ".out", "pay-3"), { recursive: true });
    const first = await addOwn(t, "결제 연동", "pay");
    expect(first.wt.dir).toBe("pay-4");
    expect(await codeOf(t.orch.addMember(t.project.id, { name: "문서", handle: "doc", workspace: "shared", cwd: join(t.work, ".worktrees", "pay") }))).toBe("worktree_cwd_conflict");
    mkdirSync(join(t.work, "app"));
    expect(await codeOf(t.orch.addMember(t.project.id, { name: "앱", handle: "app", cwd: join(t.work, "app") }))).toBe("worktree_cwd_conflict");
    const shared = await t.orch.addMember(t.project.id, { name: "조사", handle: "research", workspace: "shared" });
    expect(shared.member.cwd).toBe(t.work);
    expect(t.store.getWorktreeForMember(shared.member.id)).toBeNull();
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, maxWorktrees: 1 });
    expect(await codeOf(t.orch.addMember(t.project.id, { name: "둘째", handle: "two" }))).toBe("worktree_limit");
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, maxWorktrees: 4 });
    t.setFree(14 * GiB);
    expect(await codeOf(t.orch.addMember(t.project.id, { name: "셋째", handle: "three" }))).toBe("worktree_low_disk");
    expect(t.store.listMembers(t.project.id).some(m => m.handle === "three")).toBe(false);
  });

  test("잠금 대기 상한을 넘으면 worktree_busy, 같은 이름 동시 두 번은 한 명", async () => {
    const locks = new ProjectLocks();
    let release!: () => void;
    const held = locks.with("p", 1000, () => new Promise<void>(resolve => { release = resolve; }));
    expect(await codeOf(locks.with("p", 30, async () => "x"))).toBe("worktree_busy");
    release();
    await held;
    expect(await locks.with("p", 30, async () => "y")).toBe("y");

    const t = await enabled();
    const [a, b] = await Promise.all([
      t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }, t.lead),
      t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }, t.lead),
    ]);
    expect(a.member.id).toBe(b.member.id);
    expect(b.repeated).toBe(true);
    expect(t.store.listMembers(t.project.id).filter(m => m.kind === "worker")).toHaveLength(1);
  });

  test("같은 턴의 team_add 되풀이(첫 호출이 끝난 뒤 포함)는 한 명, 첫 호출이 실패했으면 다시 만들 수 있고, 다음 턴에는 새로 만든다", async () => {
    const t = await enabled();
    await t.orch.sendUserMessage(t.project.id, { text: "결제를 붙여 줘" });
    await until(() => t.runner.isBusy(t.lead.id), "총괄 턴");
    t.setFree(1 * GiB);
    expect(await codeOf(t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }, t.lead))).toBe("worktree_low_disk");
    t.setFree(200 * GiB);
    const first = await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }, t.lead);
    expect(first.repeated).toBeUndefined();
    const again = await t.call(t.lead, "team_add", { name: "결제  연동", role: "결제", handle: "pay" });
    expect(again.text).toContain("이 턴에 같은 이름으로 이미 띄운 팀장입니다");
    expect(t.store.listMembers(t.project.id).filter(m => m.kind === "worker")).toHaveLength(1);
    const turnOf = () => (t.orch as unknown as { runtimes: Map<string, { turn: object | null }> }).runtimes.get(t.lead.id)?.turn ?? null;
    const turn = turnOf();
    expect(turn).not.toBeNull();
    t.runner.end(t.lead.id);
    await until(() => turnOf() !== turn, "턴 끝");
    await t.orch.closeMember(first.member.id);
    const next = await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" }, t.lead);
    expect(next.member.id).not.toBe(first.member.id);
    expect(next.repeated).toBeUndefined();
  });

  test("HTTP: GET 목록·PUT·보관 409 몸에 지워질 파일 이름", async () => {
    const t = await enabled();
    const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
    closers.push(async () => { await server.stop(); });
    const api = (method: string, path: string, body?: unknown) => fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    expect(((await (await api("GET", "/api/capabilities")).json()) as { capabilities: Record<string, unknown> }).capabilities.worktrees).toBe(true);
    expect((await api("PUT", `/api/projects/${t.project.id}/worktrees`, { enabled: true, maxActive: 9 })).status).toBe(400);
    const put = await api("PUT", `/api/projects/${t.project.id}/worktrees`, { enabled: true, pmMayMerge: true, maxActive: 1 });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { mode: { pmMayMerge: boolean; maxActive: number } }).mode).toMatchObject({ pmMayMerge: true, maxActive: 1 });
    const { member, wt } = await addOwn(t);
    writeFileSync(join(wt.path, ".env"), "TOKEN=새 값\n");
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "kept", "kept");
    const list = (await (await api("GET", `/api/projects/${t.project.id}/worktrees`)).json()) as { worktrees: { id: string; state: string }[]; eligible: boolean };
    expect(list.worktrees.map(w => [w.id, w.state])).toEqual([[wt.id, "kept"]]);
    const refused = await api("POST", `/api/projects/${t.project.id}/worktrees/${wt.id}/archive`, {});
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "worktree_ignored_changes", ignored: [".env"], largeFiles: [], outFiles: 0 });
    const archived = await api("POST", `/api/projects/${t.project.id}/worktrees/${wt.id}/archive`, { confirm: true });
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as { state: string }).state).toBe("archived");
    expect((await api("POST", `/api/projects/${t.project.id}/worktrees/${wt.id}/archive`, { confirm: true })).status).toBe(409);
  });

  test(".worktreeinclude: 패턴 폴더를 복사하되 .worktrees/·.git/ 아래는 ** 이어도 복사하지 않는다", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".worktreeinclude"), "**\n");
    const t = await enabled({ repo });
    const { wt } = await addOwn(t);
    const second = await addOwn(t, "화면 개선", "ui");
    expect(readFileSync(join(wt.path, "supabase", "seed.sql"), "utf8")).toBe("select 1;\n");
    expect(existsSync(join(second.wt.path, ".worktrees"))).toBe(false);
    expect(Object.keys(second.wt.setup!.fingerprint as object)).toContain("supabase/seed.sql");
  });

  test("준비가 상한을 넘어도 메모를 남기고 지문은 적는다(팀장은 띄운다)", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    expect(t.runner.starts.some(s => s.memberId === member.id)).toBe(true);
    const late = await t.orch.worktrees.prepare(t.work, wt.path, 0);
    expect(late.note).toContain("시간 안에 끝나지 않아");
    expect(late.fingerprint).not.toBeNull();
    expect(Object.keys(late.fingerprint as object)).toContain(".env");
  });

  test("잠금 파일이 본판과 다르면 복제하지 않고 메모, 띄우기 실패는 removing 을 먼저 적고 되돌린다", async () => {
    const t = await enabled();
    writeFileSync(join(t.work, "package-lock.json"), "{\"lockfileVersion\":3,\"x\":1}\n");
    const { wt } = await addOwn(t);
    expect(existsSync(join(wt.path, "node_modules"))).toBe(false);
    expect(wt.setup?.note).toContain("npm ci");
    t.runner.failStart.add("깨짐");
    const failed = await codeOf(t.orch.addMember(t.project.id, { name: "깨짐", handle: "broken" }));
    expect(failed).toBe("session_start_failed");
    await until(() => t.store.listWorktrees(t.project.id).filter(r => r.handle === "broken").every(r => r.state === "gone" || r.state === "kept"), "되돌림");
    const record = t.store.listWorktrees(t.project.id).find(r => r.handle === "broken")!;
    expect(record.state).toBe("gone");
    expect(existsSync(join(t.work, ".worktrees", "broken"))).toBe(false);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/broken").code).not.toBe(0);
    expect(existsSync(join(t.work, ".worktrees", ".out", "broken"))).toBe(false);
  });
});

describe("깨우기·기동(W6)", () => {
  test("관리 폴더는 gitdir 줄로 찾는다(다른 곳의 같은 끝 이름 작업본이 먼저 있으면 payment1)", async () => {
    const t = await enabled();
    const elsewhere = join(t.work, "..", `${t.work.split("/").pop()}-x`, "payment");
    ok(t.work, "worktree", "add", "-q", "-b", "other", elsewhere);
    closers.push(() => rmSync(join(elsewhere, ".."), { recursive: true, force: true }));
    const { wt } = await addOwn(t, "결제", "payment");
    expect(adminDir(wt.path)!.endsWith("payment1")).toBe(true);
    // 남의 작업본에 rebase 표시가 있어도 자기 것만 읽는다.
    mkdirSync(join(t.work, ".git", "worktrees", "payment", "rebase-merge"), { recursive: true });
    expect(inProgress(wt.path)).toEqual([]);
    mkdirSync(join(adminDir(wt.path)!, "rebase-merge"));
    expect(inProgress(wt.path)).toEqual(["rebase-merge"]);
  });

  test("폴더가 사라진 active → 그 경로만 remove --force 후 브랜치에서 다시(다른 prunable 기록은 남음), 알림", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    writeFileSync(join(wt.path, "a.txt"), "x\n");
    ok(wt.path, "add", "a.txt");
    ok(wt.path, "commit", "-q", "-m", "작업");
    const stray = join(t.work, "..", `${t.work.split("/").pop()}-stray`);
    ok(t.work, "worktree", "add", "-q", "-b", "stray", stray);
    rmSync(stray, { recursive: true, force: true });
    await t.orch.sleepMember(member.id, { force: true });
    rmSync(wt.path, { recursive: true, force: true });
    await t.orch.resumeMember(member.id);
    await until(() => t.store.requireMember(member.id).status !== "asleep", "깨움");
    expect(readFileSync(join(wt.path, "a.txt"), "utf8")).toBe("x\n");
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain("prunable");
    expect(t.store.listPending(member.id).some(d => d.text.includes("iamceo/pay"))).toBe(true);
    expect(t.store.listPending(t.lead.id).some(d => d.text.includes(member.name))).toBe(true);
    expect(t.runner.starts.at(-1)).toMatchObject({ memberId: member.id, folderAtStart: true });
  });

  test("치운(removed) 작업본은 앱 '새 세션'(freshMemberSession) 길로 띄워도 먼저 다시 만든다", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    await t.orch.sleepMember(member.id, { force: true });
    t.store.patchWorktree(wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(wt.id)!.state).toBe("removed");
    const startsBefore = t.runner.starts.length;
    await t.orch.freshMemberSession(member.id);
    await until(() => t.runner.starts.length > startsBefore, "새 세션");
    expect(t.runner.starts.at(-1)).toMatchObject({ memberId: member.id, cwd: wt.path, folderAtStart: true });
    expect(t.store.getWorktree(wt.id)!.state).toBe("active");
    expect(t.orch.worktrees.claudeMdExcludes(t.store.requireMember(member.id))).toBeNull();
  });

  test("프로젝트의 CLAUDE.md 가 추적 파일이면 작업본 팀장의 claudeMdExcludes 는 본판 CLAUDE.md 절대 경로 하나(공용 팀장은 null)", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "CLAUDE.md"), "# 규칙\n");
    ok(repo, "add", "CLAUDE.md");
    ok(repo, "commit", "-q", "-m", "claude");
    const t = await enabled({ repo });
    const { member, wt } = await addOwn(t);
    expect(wt.setup?.trackedClaudeMd).toBe(true);
    expect(t.orch.worktrees.claudeMdExcludes(member)).toEqual([join(repo, "CLAUDE.md")]);
    const shared = await t.orch.addMember(t.project.id, { name: "조사", handle: "research", workspace: "shared" });
    expect(t.orch.worktrees.claudeMdExcludes(shared.member)).toBeNull();
  });

  test("치운 작업본의 세션 없는 잠든 팀장에게 깨우는 전달이 오면(펌프의 새 세션 길) 먼저 다시 만든 뒤 띄운다", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    await t.orch.sleepMember(member.id, { force: true });
    t.store.patchWorktree(wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(wt.id)!.state).toBe("removed");
    t.store.patchMember(member.id, { sessionId: null, paneId: null });
    const startsBefore = t.runner.starts.length;
    t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", text: "새 일", wake: true });
    await t.orch.pump(member.id);
    await until(() => t.runner.starts.length > startsBefore, "새 세션");
    expect(t.runner.starts.at(-1)).toMatchObject({ memberId: member.id, cwd: wt.path, resume: false, folderAtStart: true });
    expect(t.store.getWorktree(wt.id)!.state).toBe("active");
  });

  test("기동 점검: 자기 lock 작업본은 kept 로 받아들이고, lock 없는 iamceo/ 작업본·다른 까닭 lock 은 손대지 않고 others 에만", async () => {
    const t = await enabled();
    ok(t.work, "worktree", "add", "-q", "--lock", "--reason", "IAMCEO wt_orphan123", "-b", "iamceo/orphan", join(t.work, ".worktrees", "orphan"));
    ok(t.work, "worktree", "add", "-q", "-b", "iamceo/hand", join(t.work, ".worktrees", "hand"));
    ok(t.work, "worktree", "add", "-q", "--lock", "--reason", "someone else", "-b", "feat/x", join(t.work, ".worktrees", "other"));
    const before = { hand: lstatSync(join(t.work, ".worktrees", "hand")).ino };
    await t.orch.recover();
    const adopted = t.store.getWorktree("wt_orphan123")!;
    expect(adopted).toMatchObject({ state: "kept", memberId: null, dir: "orphan", setup: null });
    const list = await t.orch.worktreeList(t.project.id);
    expect(list.others.map(o => o.branch).sort()).toEqual(["feat/x", "iamceo/hand"]);
    expect(lstatSync(join(t.work, ".worktrees", "hand")).ino).toBe(before.hand);
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain("locked someone else");
    // kept 대표 할 일 하나.
    expect(t.store.listTodos(t.project.id).filter(todo => !todo.done && todo.title.includes("1"))).toHaveLength(1);
    // 정리된(gone) 기록과 같은 id·같은 경로의 lock 이 남아 있으면 그 기록을 kept 로 되돌린다(새 기록을 만들지 않는다).
    ok(t.work, "worktree", "add", "-q", "--lock", "--reason", "IAMCEO wt_back123", "-b", "iamceo/back", join(t.work, ".worktrees", "back"));
    t.store.createWorktree({ id: "wt_back123", projectId: t.project.id, memberId: null, memberName: "되돌림", handle: "back", dir: "back",
      path: join(t.work, ".worktrees", "back"), branch: "iamceo/back", baseRef: "main", baseSha: "x", state: "gone", setup: null });
    await t.orch.recover();
    expect(t.store.getWorktree("wt_back123")!.state).toBe("kept");
    expect(t.store.listWorktrees(t.project.id).filter(r => r.dir === "back")).toHaveLength(1);
    // 받아들인 기록은 지문이 없어 보관할 때 무시 파일 전부를 confirm 으로 묻는다.
    writeFileSync(join(t.work, ".worktrees", "orphan", ".env"), "X=1\n");
    expect(await codeOf(t.orch.archiveWorktree(t.project.id, "wt_orphan123"))).toBe("worktree_ignored_changes");
    const archived = await t.orch.archiveWorktree(t.project.id, "wt_orphan123", true);
    expect(archived.state).toBe("archived");
  });

  test("기동 점검은 다른 까닭으로 잠긴 기록의 lock 을 건드리지 않고, 그 작업본은 닫아도 자동으로 지우지 않는다(kept)", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    ok(t.work, "worktree", "unlock", wt.path);
    ok(t.work, "worktree", "lock", "--reason", "held by a person", wt.path);
    await t.orch.recover();
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain("locked held by a person");
    await t.orch.closeMember(member.id);
    await until(() => ["gone", "kept"].includes(t.store.getWorktree(wt.id)!.state), "닫기 판정");
    expect(t.store.getWorktree(wt.id)!.state).toBe("kept");
    expect(existsSync(wt.path)).toBe(true);
    // 풀린 채 남은 기록은 기동 때 자기 까닭으로 다시 잠근다.
    const second = await addOwn(t, "화면", "ui");
    ok(t.work, "worktree", "unlock", second.wt.path);
    await t.orch.recover();
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain(`locked IAMCEO ${second.wt.id}`);
  });

  test("남은 작업본이 있으면 프로젝트 폴더를 옮기지 못하고, 작업본 팀장의 cwd 는 고정", async () => {
    const t = await enabled();
    const { member } = await addOwn(t);
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-move-")));
    closers.push(() => rmSync(elsewhere, { recursive: true, force: true }));
    expect(await codeOf(t.orch.patchProject(t.project.id, { cwd: elsewhere }))).toBe("worktree_project_move_unsupported");
    expect(await codeOf(Promise.resolve().then(() => t.store.patchMember(member.id, { cwd: t.work })))).toBe("worktree_cwd_locked");
  });

  test("폴더 신뢰: 신뢰한 프로젝트의 기록 있는 작업본은 물려받고, 기록 없는 .worktrees/* 와 신뢰 안 한 프로젝트는 아니다", async () => {
    const t = await enabled();
    const { member } = await addOwn(t);
    const trusts = (m: Member) => (t.orch as unknown as { trustsFolder(m: Member): boolean }).trustsFolder({ ...m, blockedReason: "setup", statusObservation: { error: { code: "folder_trust" } } as Member["statusObservation"] });
    expect(trusts(member)).toBe(false);
    t.store.trustProjectFolder(t.project.id, t.work);
    expect(trusts(member)).toBe(true);
    expect(trusts({ ...member, cwd: join(t.work, ".worktrees", "stranger") })).toBe(false);
    // 12-21 실측(Claude Code 2.1.353): 작업본 안에서 띄운 Claude 의 'Trust this repository?' 창은 프로젝트 폴더를 보인다. 실행기에 넘기는 팀장에
    // 그 폴더를 '받아들일 창 경로'로 싣는 것은 기록 있는 작업본 팀장뿐이다(총괄·기록 없는 .worktrees/* 는 cwd 일치만).
    const runnerMember = (m: Member) => (t.orch as unknown as { runnerMember(m: Member, p: unknown): RunnerMember }).runnerMember(m, t.store.requireProject(t.project.id));
    expect(runnerMember(member).folderTrustPaths).toEqual([t.work]);
    expect(runnerMember(t.lead).folderTrustPaths).toBeUndefined();
    expect(runnerMember({ ...member, cwd: join(t.work, ".worktrees", "stranger") }).folderTrustPaths).toBeUndefined();
  });
});

describe("정리(W12)·한 바퀴", () => {
  test("켜기 → team_add(own) → 잠든 지 72시간 → 치움 → 깨움(다시 만듦) → 닫기 → gone, 다시 띄워 kept → 보관", async () => {
    const t = await enabled();
    await t.call(t.lead, "team_add", { name: "결제 연동", role: "결제", handle: "pay" });
    let member = t.store.listMembers(t.project.id).find(m => m.handle === "pay")!;
    let wt = t.store.getWorktreeForMember(member.id)!;
    await t.orch.sleepMember(member.id, { force: true });
    // 72시간이 지나지 않았으면 그대로다.
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(wt.id)!.state).toBe("active");
    t.store.patchWorktree(wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(wt.id)!.state).toBe("removed");
    expect(existsSync(wt.path)).toBe(false);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/pay").code).not.toBe(0);
    expect(existsSync(join(t.work, ".worktrees", ".out", "pay"))).toBe(true);
    expect(t.store.requireMember(member.id).worktree?.state).toBe("removed");
    // 깨우면 같은 경로에 다시 만든 뒤 띄운다.
    const startsBefore = t.runner.starts.length;
    await t.orch.resumeMember(member.id);
    await until(() => t.runner.starts.length > startsBefore, "다시 띄움");
    expect(t.runner.starts.at(-1)).toMatchObject({ memberId: member.id, cwd: wt.path, folderAtStart: true });
    expect(t.store.getWorktree(wt.id)!.state).toBe("active");
    expect(existsSync(join(wt.path, ".env"))).toBe(true);
    // 0.3.2 점검: git 이 숨긴 변경(skip-worktree)이 있으면 깨끗하다고 보지 않는다. 표시만 있고 내용이 같으면 막지 않는다.
    const tracked = ok(wt.path, "ls-files").split("\n").find(f => !f.startsWith("."))!, kept = readFileSync(join(wt.path, tracked));
    ok(wt.path, "update-index", "--skip-worktree", tracked);
    const judge = () => t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.safeToRemove(t.store.getWorktree(wt.id)!));
    writeFileSync(join(wt.path, tracked), "내가 고친 설정\n");
    expect(await judge()).toMatchObject({ safe: false, reasons: ["ignored"], ignored: [tracked] });
    writeFileSync(join(wt.path, tracked), kept);
    expect((await judge()).reasons).toEqual([]);
    // 닫기: 깨끗하고 본판에 들어간 것 → gone(폴더·브랜치·빈 산출물 폴더).
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "gone", "닫기 판정");
    expect(existsSync(wt.path)).toBe(false);
    expect(existsSync(join(t.work, ".worktrees", ".out", "pay"))).toBe(false);
    // 다시 띄워 커밋 하나 + 새 무시 파일 → 닫으면 kept, PM 알림·대표 할 일.
    await t.call(t.lead, "team_add", { name: "결제 연동2", role: "결제", handle: "pay" });
    member = t.store.listMembers(t.project.id).find(m => m.name === "결제 연동2")!;
    wt = t.store.getWorktreeForMember(member.id)!;
    expect(wt.dir).toBe("pay");
    writeFileSync(join(wt.path, "pay.ts"), "export const pay = 1;\n");
    ok(wt.path, "add", "pay.ts");
    ok(wt.path, "commit", "-q", "-m", "결제");
    mkdirSync(join(wt.path, "supabase"), { recursive: true });
    writeFileSync(join(wt.path, "supabase", "new.sql"), "select 2;\n");
    writeFileSync(join(t.work, ".worktrees", ".out", "pay", "report.md"), "보고서\n");
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "kept", "kept 판정");
    expect(existsSync(wt.path)).toBe(true);
    expect(t.store.listPending(t.lead.id).some(d => d.text.includes(wt.id))).toBe(true);
    expect(t.store.listTodos(t.project.id).some(todo => !todo.done && todo.title.includes("1"))).toBe(true);
    // 보관하고 치우기: 새 무시 파일이 있어 confirm 없이는 409, confirm 이면 ref 를 남기고 지운다. 산출물 폴더는 파일이 남아 지우지 않는다.
    const refused = await t.orch.archiveWorktree(t.project.id, wt.id).catch(e => e);
    expect(refused.code).toBe("worktree_ignored_changes");
    expect(refused.detail.ignored).toEqual(["supabase/new.sql"]);
    const done = await t.orch.archiveWorktree(t.project.id, wt.id, true);
    expect(done.state).toBe("archived");
    expect(done.archiveRef).toMatch(/^refs\/iamceo\/archive\/pay-\d{8}-\d{4}$/);
    expect(ok(t.work, "show", "--stat", "--format=%s", done.archiveRef!)).toContain("pay.ts");
    expect(existsSync(wt.path)).toBe(false);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/pay").code).not.toBe(0);
    expect(done.outFiles).toBe(1);
    expect(existsSync(join(t.work, ".worktrees", ".out", "pay", "report.md"))).toBe(true);
    expect(t.store.listTodos(t.project.id).filter(todo => !todo.done && todo.who === "시스템")).toHaveLength(0);
    // 끈 뒤 기록이 모두 정리되면 Project.worktrees 는 켜기 전과 같다.
    await t.orch.setWorktreeMode(t.project.id, { enabled: false });
    expect(t.store.requireProject(t.project.id).worktrees).toBeUndefined();
    expect(existsSync(join(t.home, "run", `wt-${wt.id}.idx`))).toBe(false);
  });

  test("안 지우는 것: 미커밋·미반영·.env 바뀜·이미 있던 무시 폴더 안의 새 파일·중첩 작업본·지문 없음. 복사한 .env 를 지운 것·BUILD_DIRS 안 새 파일은 지운다", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".worktreeinclude"), "supabase/\n.env\n");
    const t = await enabled({ repo });
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, maxWorktrees: 8 });
    const judge = async (prep: (path: string) => void) => {
      const { member, wt } = await addOwn(t, `일 ${randomUUID().slice(0, 4)}`, `w${randomUUID().slice(0, 4)}`);
      prep(wt.path);
      await t.orch.closeMember(member.id);
      await until(() => ["gone", "kept"].includes(t.store.getWorktree(wt.id)!.state), "판정");
      return t.store.getWorktree(wt.id)!.state;
    };
    expect(await judge(path => writeFileSync(join(path, "README.md"), "# 바뀜\n"))).toBe("kept");
    expect(await judge(path => { writeFileSync(join(path, "b.ts"), "1\n"); ok(path, "add", "b.ts"); ok(path, "commit", "-q", "-m", "b"); })).toBe("kept");
    expect(await judge(path => writeFileSync(join(path, ".env"), "TOKEN=바뀜!!\n"))).toBe("kept");
    expect(await judge(path => writeFileSync(join(path, "supabase", "new.sql"), "select 3;\n"))).toBe("kept");
    expect(await judge(path => ok(path, "worktree", "add", "-q", "-b", `nested-${randomUUID().slice(0, 4)}`, join(path, ".claude", "worktrees", "n")))).toBe("kept");
    expect(await judge(path => rmSync(join(path, ".env")))).toBe("gone");
    expect(await judge(path => writeFileSync(join(path, "node_modules", "new.js"), "1\n"))).toBe("gone");
    const { member, wt } = await addOwn(t, "지문 없음", "nofp");
    t.store.patchWorktree(wt.id, { setup: { ...wt.setup!, fingerprint: null } });
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "kept", "지문 없음 판정");
  }, 20_000);

  test("removed 인 채 닫으면 바로 gone(kept 아님·할 일 셈에 안 듦), 잠든 동안 깨우는 전달이 있으면 치우지 않음", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    await t.orch.sleepMember(member.id, { force: true });
    t.store.patchWorktree(wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", text: "일", wake: true });
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(wt.id)!.state).toBe("active");
    for (const d of t.store.listPending(member.id)) t.store.markFailed(d.id, "시험");
    const second = await addOwn(t, "화면", "ui");
    await t.orch.sleepMember(second.member.id, { force: true });
    t.store.patchWorktree(second.wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(second.wt.id)!.state).toBe("removed");
    await t.orch.closeMember(second.member.id);
    expect(t.store.getWorktree(second.wt.id)!.state).toBe("gone");
    expect(t.store.listTodos(t.project.id).filter(todo => !todo.done && todo.who === "시스템")).toHaveLength(0);
  });

  test("지우는 중 죽음: 폴더가 남았으면 판정해 마저(또는 되돌림, 보관이면 kept), 폴더가 없으면 마저 → 끝 state 맞음", async () => {
    const t = await enabled();
    // 1) 정리 도중(unlock 뒤) 죽음, 폴더 남음, 깨끗 → 마저 지워 removed.
    const a = await addOwn(t, "가", "aa");
    await t.orch.sleepMember(a.member.id, { force: true });
    ok(t.work, "worktree", "unlock", a.wt.path);
    t.store.patchWorktree(a.wt.id, { state: "removing" });
    // 2) 닫기 도중(remove 뒤, branch -D 전) 죽음, 팀장 없음 → gone.
    const b = await addOwn(t, "나", "bb");
    t.store.patchWorktree(b.wt.id, { state: "removing", memberId: "m_gone" });
    ok(t.work, "worktree", "unlock", b.wt.path);
    ok(t.work, "worktree", "remove", b.wt.path);
    // 3) 보관 도중 죽음, 폴더 남음 → kept(판정 없이).
    const c = await addOwn(t, "다", "cc");
    writeFileSync(join(c.wt.path, "README.md"), "# 다\n");
    t.store.patchWorktree(c.wt.id, { state: "removing", memberId: "m_gone2", archiveRef: "refs/iamceo/archive/cc-x" });
    // 4) 정리 도중 죽음, 폴더 남음, 미커밋 → 되돌림(active, lock 다시).
    const d = await addOwn(t, "라", "dd");
    writeFileSync(join(d.wt.path, "README.md"), "# 라\n");
    ok(t.work, "worktree", "unlock", d.wt.path);
    t.store.patchWorktree(d.wt.id, { state: "removing" });
    await t.orch.recover();
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("removed");
    expect(existsSync(a.wt.path)).toBe(false);
    expect(t.store.getWorktree(b.wt.id)!.state).toBe("gone");
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/bb").code).not.toBe(0);
    expect(t.store.getWorktree(c.wt.id)).toMatchObject({ state: "kept", archiveRef: null });
    expect(t.store.getWorktree(d.wt.id)!.state).toBe("active");
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain(`locked IAMCEO ${d.wt.id}`);
    // 깨우기와 겹쳐도 폴더 없는 곳에서 띄우지 않는다: removing 이 남은 채 깨우면 마저 한 뒤 다시 만든다.
    await t.orch.sleepMember(d.member.id, { force: true });
    rmSync(join(d.wt.path, "README.md"));
    ok(d.wt.path, "checkout", "--", "README.md");
    t.store.patchWorktree(d.wt.id, { state: "removing" });
    const startsBefore = t.runner.starts.length;
    await t.orch.resumeMember(d.member.id);
    await until(() => t.runner.starts.length > startsBefore, "깨움");
    expect(t.runner.starts.at(-1)).toMatchObject({ memberId: d.member.id, folderAtStart: true });
    expect(t.store.getWorktree(d.wt.id)!.state).toBe("active");
  });

  test("닫는 중 서버 재시작: closing·팀장 없는 active 는 기동 때 gone/kept, 팀장 없는 removed 는 gone", async () => {
    const t = await enabled();
    const a = await addOwn(t, "가", "aa");
    const b = await addOwn(t, "나", "bb");
    const c = await addOwn(t, "다", "cc");
    writeFileSync(join(b.wt.path, "README.md"), "# 나\n");
    t.store.patchWorktree(a.wt.id, { state: "closing", memberId: "m_closed_a" });
    t.store.patchWorktree(b.wt.id, { memberId: "m_closed_b" });
    await t.orch.sleepMember(c.member.id, { force: true });
    t.store.patchWorktree(c.wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    t.store.patchWorktree(c.wt.id, { memberId: "m_closed_c" });
    await t.orch.recover();
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("gone");
    expect(t.store.getWorktree(b.wt.id)!.state).toBe("kept");
    expect(t.store.getWorktree(c.wt.id)!.state).toBe("gone");
    expect(existsSync(join(t.work, ".worktrees", ".out", "cc"))).toBe(false);
  });

  test("프로젝트 삭제: 안전한 것만 지우고 나머지는 잠금만 풀어 남긴다(삭제 응답에 수)", async () => {
    const t = await enabled();
    const a = await addOwn(t, "가", "aa");
    const b = await addOwn(t, "나", "bb");
    writeFileSync(join(b.wt.path, "README.md"), "# 나\n");
    for (const m of [a.member, b.member]) await t.orch.sleepMember(m.id, { force: true });
    await t.orch.patchProject(t.project.id, { archived: true });
    const result = await t.orch.beforeProjectDelete(t.project.id);
    expect(result).toMatchObject({ removed: 1, left: 1 });
    // 남긴 것이 있으면 그 수를 보고 언어 글로 싣는다(§12-7).
    expect(result?.note).toContain("1");
    expect(existsSync(a.wt.path)).toBe(false);
    expect(existsSync(b.wt.path)).toBe(true);
    expect(git(t.work, "worktree", "list", "--porcelain").out).not.toContain(`locked IAMCEO ${b.wt.id}`);
  });

  test("목록·점검표·파일 링크 뿌리·내보내기 칸, 기록이 없으면 Project·점검표·뿌리가 지금과 같다", async () => {
    const t = setup();
    expect(t.store.requireProject(t.project.id).worktrees).toBeUndefined();
    expect(await t.orch.worktreeDoctor()).toBeNull();
    expect(localFileRoots(t.store, t.project.id)).toEqual([t.work]);
    const lead = await t.orch.startConductor(t.project.id);
    await t.orch.pump(lead.id);
    // 꺼진 프로젝트: 기록 없는 팀장을 띄우고 깨워도 작업본 잠금을 잡지 않고 Member.worktree 도 없다.
    const lockCalls = spyOn(t.orch.worktrees.locks, "with");
    const plain = await t.orch.addMember(t.project.id, { name: "예전 팀장", handle: "old" });
    await t.orch.sleepMember(plain.member.id, { force: true });
    await t.orch.resumeMember(plain.member.id);
    expect(lockCalls).not.toHaveBeenCalled();
    lockCalls.mockRestore();
    expect(t.store.requireMember(plain.member.id).worktree).toBeUndefined();
    expect(t.store.requireMember(plain.member.id).cwd).toBe(t.work);
    await t.orch.setWorktreeMode(t.project.id, { enabled: true });
    const added = await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" });
    const wt = t.store.getWorktreeForMember(added.member.id)!;
    const list = await t.orch.worktreeList(t.project.id);
    expect(list.eligible).toBe(true);
    expect(list.worktrees).toHaveLength(1);
    expect(list.worktrees[0]).toMatchObject({ id: wt.id, handle: "pay", state: "active", ahead: 0, dirty: 0, outFiles: 0 });
    const doctor = await t.orch.worktreeDoctor();
    expect(doctor?.projects[0]).toMatchObject({ enabled: true, active: 1, kept: 0 });
    expect(doctor?.writable).toBe(true);
    expect(localFileRoots(t.store, t.project.id)).toContain(wt.path);
  });
});

describe("지우기·보관이 커밋·안의 저장소를 잃지 않는다(D9)", () => {
  test("0.3.2 점검: .git 연결이 끊긴 작업본은 '없음'이 아니라 '확인할 수 없음'이다: 닫기·정리·보관 모두 지우지 않는다", async () => {
    for (const broken of ["removed", "reinit"] as const) {
      const t = await enabled(); const { member, wt } = await addOwn(t);
      t.runner.end(member.id);
      rmSync(join(wt.path, ".git"));
      if (broken === "reinit") ok(wt.path, "init", "-q", "-b", "main");
      writeFileSync(join(wt.path, "unsaved.txt"), "소중한 작업");
      await until(() => !t.runner.isBusy(member.id), "쉼");
      const judge = await t.orch.worktrees.withLock(t.project.id, 1000, () => t.orch.worktrees.safeToRemove(t.store.getWorktree(wt.id)!));
      expect(judge).toMatchObject({ safe: false, reasons: ["unknown"] });
      for (let i = 0; ; i++) { try { await t.orch.closeMember(member.id); break; } catch (e) { if (i > 50) throw e; await Bun.sleep(50); } }
      await until(() => t.store.getWorktree(wt.id)!.state === "kept", "남김");
      await t.orch.worktrees.sweep({ force: true, ignoreAge: true });
      for (const confirm of [false, true]) await expect(t.orch.worktrees.archive(t.project.id, wt.id, confirm)).rejects.toMatchObject({ code: "worktree_link_broken" });
      expect(readFileSync(join(wt.path, "unsaved.txt"), "utf8")).toBe("소중한 작업");
      expect(t.store.getWorktree(wt.id)!.state).toBe("kept");
      // 대표가 폴더를 직접 지우면 예전처럼 치울 수 있다.
      rmSync(wt.path, { recursive: true });
      await t.orch.worktrees.archive(t.project.id, wt.id, false);
      expect(["archived", "gone"]).toContain(t.store.getWorktree(wt.id)!.state);
    }
  }, 60_000);

  test("떼어진 HEAD 위 커밋·진행 중 표시가 있으면 72시간 정리·닫기에서 지우지 않는다(kept). HEAD 가 base 의 조상이면 지운다. 보관 ref 는 그 커밋을 담는다", async () => {
    const t = await enabled();
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, maxWorktrees: 8 });
    const judge = (id: string) => t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.safeToRemove(t.store.getWorktree(id)!));
    const closed = async (id: string, memberId: string) => {
      await t.orch.closeMember(memberId);
      await until(() => ["gone", "kept"].includes(t.store.getWorktree(id)!.state), "닫기 판정");
      return t.store.getWorktree(id)!.state;
    };
    // 1) 떼어진 HEAD 에서 커밋(브랜치 iamceo/pay 는 main 그대로): 잠든 72시간 정리에서 치우지 않고, 닫아도 kept.
    const a = await addOwn(t, "결제 연동", "pay");
    ok(a.wt.path, "checkout", "-q", "--detach");
    writeFileSync(join(a.wt.path, "pay.ts"), "export const pay = 1;\n");
    ok(a.wt.path, "add", "pay.ts");
    ok(a.wt.path, "commit", "-q", "-m", "떼어진 HEAD 의 일");
    const sha = ok(a.wt.path, "rev-parse", "HEAD");
    expect((await judge(a.wt.id)).reasons).toEqual(["head"]);
    await t.orch.sleepMember(a.member.id, { force: true });
    t.store.patchWorktree(a.wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("active");
    expect(existsSync(a.wt.path)).toBe(true);
    expect(await closed(a.wt.id, a.member.id)).toBe("kept");
    expect(ok(a.wt.path, "rev-parse", "HEAD")).toBe(sha);
    // 수가 모두 0 이어도 PM 알림에 남긴 까닭이 한 줄 붙는다.
    const keptNote = (id: string) => t.store.listPending(t.lead.id).find(d => d.text.includes(`(${id})`))?.text ?? "";
    expect(keptNote(a.wt.id)).toContain("반영 안 된 커밋 0 · 커밋 안 한 변경 0 · 새 무시 파일 0");
    expect(keptNote(a.wt.id)).toContain("\n남긴 까닭: 브랜치 밖(떼어진 HEAD 등)의 커밋");
    // 보관하고 치우면 그 커밋이 보관 ref 에 남는다.
    const archived = await t.orch.archiveWorktree(t.project.id, a.wt.id);
    expect(archived.state).toBe("archived");
    expect(git(t.work, "merge-base", "--is-ancestor", sha, archived.archiveRef!).code).toBe(0);
    // 2) 진행 중 표시(bisect) → kept.
    const b = await addOwn(t, "화면 개선", "ui");
    ok(b.wt.path, "bisect", "start");
    expect(inProgress(b.wt.path)).toContain("BISECT_LOG");
    expect((await judge(b.wt.id)).reasons).toEqual(["in_progress"]);
    expect(await closed(b.wt.id, b.member.id)).toBe("kept");
    expect(keptNote(b.wt.id)).toContain("남긴 까닭: 멈춰 있는 rebase·merge·cherry-pick·bisect");
    // 3) 떼어졌지만 새 커밋이 없다(HEAD 가 base 의 조상) → 지운다.
    const c = await addOwn(t, "문서", "docs");
    ok(c.wt.path, "checkout", "-q", "--detach");
    expect((await judge(c.wt.id)).safe).toBe(true);
    expect(await closed(c.wt.id, c.member.id)).toBe("gone");
  });

  test("보관하고 치우기: HEAD 가 브랜치 끝보다 뒤면 브랜치 끝을 둘째 부모로 담아 브랜치에만 있던 커밋도 남긴다", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t, "결제 정산", "rep");
    writeFileSync(join(wt.path, "a.ts"), "1\n"); ok(wt.path, "add", "a.ts"); ok(wt.path, "commit", "-q", "-m", "a");
    writeFileSync(join(wt.path, "b.ts"), "2\n"); ok(wt.path, "add", "b.ts"); ok(wt.path, "commit", "-q", "-m", "b");
    const tip = ok(wt.path, "rev-parse", "HEAD");
    ok(wt.path, "checkout", "-q", "--detach", "HEAD~1");
    const older = ok(wt.path, "rev-parse", "HEAD");
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "kept", "kept");
    const done = await t.orch.archiveWorktree(t.project.id, wt.id);
    expect(done.state).toBe("archived");
    expect(ok(t.work, "rev-list", "--parents", "-n", "1", done.archiveRef!).split(" ").slice(1)).toEqual([older, tip]);
    expect(git(t.work, "merge-base", "--is-ancestor", tip, done.archiveRef!).code).toBe(0);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/rep").code).not.toBe(0);
    expect(existsSync(wt.path)).toBe(false);
  });

  test("보관하고 치우기: 작업본 안 독립 저장소·커밋이 원격에 없는 서브모듈은 confirm 이어도 거절하고 폴더를 남긴다. 정리하면 보관된다", async () => {
    // 서브모듈 원본(임시 저장소)과 그것을 서브모듈로 둔 프로젝트.
    const lib = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-lib-")));
    closers.push(() => rmSync(lib, { recursive: true, force: true }));
    ok(lib, "init", "-q", "-b", "main");
    ok(lib, "config", "user.name", "시험"); ok(lib, "config", "user.email", "test@example.invalid");
    writeFileSync(join(lib, "lib.ts"), "export const lib = 1;\n"); ok(lib, "add", "-A"); ok(lib, "commit", "-q", "-m", "lib");
    const repo = makeRepo();
    ok(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "vendor/lib");
    ok(repo, "commit", "-q", "-m", "서브모듈");
    const t = await enabled({ repo });
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, maxWorktrees: 8 });
    // 1) 추적하지 않는 독립 저장소(커밋 하나 + 미커밋).
    const a = await addOwn(t, "실험", "exp");
    const nested = join(a.wt.path, "scratch-lib");
    mkdirSync(nested);
    ok(nested, "init", "-q", "-b", "main");
    ok(nested, "config", "user.name", "시험"); ok(nested, "config", "user.email", "test@example.invalid");
    writeFileSync(join(nested, "lib.ts"), "export const lib = 1;\n"); ok(nested, "add", "-A"); ok(nested, "commit", "-q", "-m", "lib");
    writeFileSync(join(nested, "wip.ts"), "미커밋\n");
    await t.orch.closeMember(a.member.id);
    await until(() => t.store.getWorktree(a.wt.id)!.state === "kept", "kept");
    for (const confirm of [false, true]) {
      const refused = await t.orch.archiveWorktree(t.project.id, a.wt.id, confirm).catch(e => e);
      expect(refused).toBeInstanceOf(ApiError);
      expect(refused.code).toBe("worktree_nested");
      expect(refused.message).toContain(nested);
    }
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("kept");
    expect(existsSync(join(nested, ".git"))).toBe(true);
    rmSync(nested, { recursive: true, force: true });
    expect((await t.orch.archiveWorktree(t.project.id, a.wt.id, true)).state).toBe("archived");
    // 2) 초기화된 서브모듈에 원격에 없는 커밋 → 거절. 원격의 커밋으로 돌려 두면 보관된다.
    const b = await addOwn(t, "라이브러리", "libwork");
    ok(b.wt.path, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q");
    const sub = join(b.wt.path, "vendor", "lib");
    ok(sub, "config", "user.name", "시험"); ok(sub, "config", "user.email", "test@example.invalid");
    writeFileSync(join(sub, "local.ts"), "1\n"); ok(sub, "add", "-A"); ok(sub, "commit", "-q", "-m", "서브모듈 로컬 커밋");
    await t.orch.closeMember(b.member.id);
    await until(() => t.store.getWorktree(b.wt.id)!.state === "kept", "kept");
    const refused = await t.orch.archiveWorktree(t.project.id, b.wt.id, true).catch(e => e);
    expect(refused.code).toBe("worktree_nested");
    expect(refused.message).toContain(sub);
    expect(existsSync(join(sub, "local.ts"))).toBe(true);
    ok(sub, "reset", "-q", "--hard", "origin/main");
    expect((await t.orch.archiveWorktree(t.project.id, b.wt.id, true)).state).toBe("archived");
    expect(existsSync(b.wt.path)).toBe(false);
    // 3) 팀장이 커밋해 넣은 저장소(.gitmodules 없는 gitlink, 원격 없음) → 거절.
    const c = await addOwn(t, "끼워 넣기", "embed");
    const embedded = join(c.wt.path, "embedded");
    mkdirSync(embedded);
    ok(embedded, "init", "-q", "-b", "main");
    ok(embedded, "config", "user.name", "시험"); ok(embedded, "config", "user.email", "test@example.invalid");
    writeFileSync(join(embedded, "e.ts"), "1\n"); ok(embedded, "add", "-A"); ok(embedded, "commit", "-q", "-m", "e");
    ok(c.wt.path, "add", "embedded");
    ok(c.wt.path, "commit", "-q", "-m", "저장소를 끼워 넣음");
    await t.orch.closeMember(c.member.id);
    await until(() => t.store.getWorktree(c.wt.id)!.state === "kept", "kept");
    const embedRefused = await t.orch.archiveWorktree(t.project.id, c.wt.id, true).catch(e => e);
    expect(embedRefused.code).toBe("worktree_nested");
    expect(embedRefused.message).toContain(embedded);
    expect(existsSync(join(embedded, ".git"))).toBe(true);
  });

  test("지우는 중 복구: 폴더가 없고 브랜치에 반영 안 된 커밋이 있으면 브랜치를 지우지 않고 kept 로 되돌린다. 보관하면 그 커밋이 남는다", async () => {
    const t = await enabled();
    const { wt } = await addOwn(t, "가", "aa");
    writeFileSync(join(wt.path, "a.ts"), "1\n"); ok(wt.path, "add", "a.ts"); ok(wt.path, "commit", "-q", "-m", "반영 안 된 일");
    const sha = ok(wt.path, "rev-parse", "HEAD");
    t.store.patchWorktree(wt.id, { state: "removing", memberId: "m_gone" });
    ok(t.work, "worktree", "unlock", wt.path);
    ok(t.work, "worktree", "remove", "--force", wt.path);
    await t.orch.recover();
    expect(t.store.getWorktree(wt.id)!.state).toBe("kept");
    expect(ok(t.work, "rev-parse", "refs/heads/iamceo/aa")).toBe(sha);
    const done = await t.orch.archiveWorktree(t.project.id, wt.id);
    expect(done.state).toBe("archived");
    expect(git(t.work, "merge-base", "--is-ancestor", sha, done.archiveRef!).code).toBe(0);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/aa").code).not.toBe(0);
  });

  test("작업본 안 상대 경로 .worktrees/ 에 쓴 산출물은 무시 파일 지문에 잡혀 닫아도 지우지 않는다(kept·까닭 한 줄). 보관 확인 창에 그 파일이 나온다", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    // R1 은 절대 경로의 산출물 자리를 주지만, 작업본(cwd) 기준 상대 경로로 쓰면 이 자리에 생긴다. 공용 info/exclude 의 /.worktrees/ 로 무시된다.
    const report = join(wt.path, ".worktrees", ".out", "pay", "report.md");
    mkdirSync(join(wt.path, ".worktrees", ".out", "pay"), { recursive: true });
    writeFileSync(report, "대표용 보고서\n");
    expect(ok(wt.path, "status", "--porcelain", "--untracked-files=all")).toBe("");
    const judged = await t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.safeToRemove(t.store.getWorktree(wt.id)!));
    expect(judged).toMatchObject({ safe: false, reasons: ["ignored"], ignored: [".worktrees/.out/pay/report.md"] });
    await t.orch.closeMember(member.id);
    await until(() => ["gone", "kept"].includes(t.store.getWorktree(wt.id)!.state), "닫기 판정");
    expect(t.store.getWorktree(wt.id)!.state).toBe("kept");
    expect(readFileSync(report, "utf8")).toBe("대표용 보고서\n");
    expect(t.store.listPending(t.lead.id).find(d => d.text.includes(`(${wt.id})`))?.text).toContain("남긴 까닭: 새로 생기거나 바뀐 무시 파일");
    const refused = await t.orch.archiveWorktree(t.project.id, wt.id).catch(e => e);
    expect(refused.code).toBe("worktree_ignored_changes");
    expect(refused.detail.ignored).toEqual([".worktrees/.out/pay/report.md"]);
    expect(existsSync(report)).toBe(true);
  });

  test("지우기는 판정 뒤 폴더를 휴지 자리로 한 번에 옮기고 비운다: 비우기가 시간 상한에 끊겨도 작업본 자리는 비고(removed) 반쯤 지운 폴더가 팀장에게 돌아가지 않는다. 남은 휴지는 다음 정리가 비운다", async () => {
    let slowRm = true;
    // 휴지 비우기(rm -rf)가 파일 하나를 지운 뒤 시간 상한에 끊긴 꼴.
    const spawn: GitSpawn = async (argv, o) => {
      if (slowRm && argv[0] === "/bin/rm") {
        rmSync(join(argv.at(-1)!, "README.md"), { force: true });
        return { code: -1, stdout: "", stderr: "", timedOut: true };
      }
      return spawnGit(argv, o);
    };
    const t = await enabled({ spawn });
    const { member, wt } = await addOwn(t);
    await t.orch.sleepMember(member.id, { force: true });
    t.store.patchWorktree(wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    await t.orch.sweepWorktrees();
    expect(await t.orch.worktrees.trashSettled(10_000)).toBe(true);
    expect(t.store.getWorktree(wt.id)!.state).toBe("removed");
    expect(existsSync(wt.path)).toBe(false);
    expect(git(t.work, "worktree", "list", "--porcelain").out).not.toContain(wt.path);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/pay").code).not.toBe(0);
    const trash = join(t.work, ".worktrees", ".trash");
    expect(readdirSync(trash)).toHaveLength(1);
    expect(existsSync(join(trash, readdirSync(trash)[0]!, "README.md"))).toBe(false);
    // 본판 status 에는 휴지 자리가 보이지 않는다(.worktrees 는 무시된다).
    expect(git(t.work, "status", "--porcelain").out).toBe("");
    // 깨우면 같은 자리에 온전한 작업본을 새로 만든다.
    const startsBefore = t.runner.starts.length;
    await t.orch.resumeMember(member.id);
    await until(() => t.runner.starts.length > startsBefore, "다시 띄움");
    expect(t.store.getWorktree(wt.id)!.state).toBe("active");
    expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("# 시험\n");
    expect(ok(wt.path, "status", "--porcelain")).toBe("");
    // 다음 정리가 남은 휴지를 마저 비운다.
    slowRm = false;
    await t.orch.sweepWorktrees();
    expect(await t.orch.worktrees.trashSettled(10_000)).toBe(true);
    expect(existsSync(trash)).toBe(false);
  });

  test("옮기기 전 status 가 바뀌었으면 옮기지 않고 되돌린다(lock 다시). 옮긴 뒤 git 기록 지우기가 실패하면 되돌리지 않고 removing 으로 두어 복구가 판정 없이 마저 지운다", async () => {
    let dirtyAtRemoval = false, failRecord = false;
    const spawn: GitSpawn = async (argv, o) => {
      // 판정과 옮기기 사이에 누가 파일을 만든 꼴(git worktree remove 가 -f 없이 하던 마지막 검사와 같은 자리).
      if (dirtyAtRemoval && argv.includes("--ignore-submodules=none")) return { code: 0, stdout: "?? late.txt\0", stderr: "", timedOut: false };
      if (failRecord && argv.includes("worktree") && argv.includes("remove")) return { code: 128, stdout: "", stderr: "가짜 실패", timedOut: false };
      return spawnGit(argv, o);
    };
    const t = await enabled({ spawn });
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, maxWorktrees: 8 });
    // 1) 옮기기 전 마지막 검사가 더럽다 → 아무것도 지우지 않고 active·lock 그대로, 활동 한 줄.
    const a = await addOwn(t, "결제 연동", "pay");
    await t.orch.sleepMember(a.member.id, { force: true });
    t.store.patchWorktree(a.wt.id, { lastActiveAt: Date.now() - SWEEP_IDLE_MS - 1000 });
    dirtyAtRemoval = true;
    await t.orch.sweepWorktrees();
    dirtyAtRemoval = false;
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("active");
    expect(existsSync(join(a.wt.path, "README.md"))).toBe(true);
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain(`locked IAMCEO ${a.wt.id}`);
    expect(existsSync(join(t.work, ".worktrees", ".trash"))).toBe(false);
    expect(t.store.listActivity(a.member.id).some(x => x.text.includes("되돌렸습니다"))).toBe(true);
    // 2) 옮긴 뒤 그 경로의 git 기록 지우기가 실패 → removing(폴더는 이미 작업본 자리에 없다), 다음 정리(또는 기동 복구)가 --force 로 마저 지워 gone.
    const b = await addOwn(t, "화면", "ui");
    failRecord = true;
    await t.orch.closeMember(b.member.id);
    await until(() => t.store.getWorktree(b.wt.id)!.state === "removing", "removing");
    expect(await t.orch.worktrees.drainLocks(10_000)).toBe(true);
    expect(t.store.getWorktree(b.wt.id)!.state).toBe("removing");
    expect(existsSync(b.wt.path)).toBe(false);
    expect(git(t.work, "worktree", "list", "--porcelain").out).toContain(b.wt.path);
    failRecord = false;
    await t.orch.sweepWorktrees();
    expect(t.store.getWorktree(b.wt.id)!.state).toBe("gone");
    expect(git(t.work, "worktree", "list", "--porcelain").out).not.toContain(b.wt.path);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/ui").code).not.toBe(0);
    expect(await t.orch.worktrees.trashSettled(10_000)).toBe(true);
    expect(existsSync(join(t.work, ".worktrees", ".trash"))).toBe(false);
  });

  test("node_modules 복제(clonefile)는 서버 스레드 밖에서 돌아 시간 상한이 듣는다: 상한을 넘기면 바로 false, 늦게 끝난 복제는 온전하다", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wt-clone-")));
    closers.push(() => rmSync(root, { recursive: true, force: true }));
    const src = join(root, "src");
    for (let i = 0; i < 20; i++) {
      mkdirSync(join(src, `d${i}`), { recursive: true });
      for (let j = 0; j < 100; j++) writeFileSync(join(src, `d${i}`, `f${j}.js`), `${i}-${j}\n`);
    }
    const g = new WorktreeGit({ env: { PATH: GIT_PATH } });
    expect(await cloneTree(g, src, join(root, "a"), 30_000)).toBe(true);
    expect(readFileSync(join(root, "a", "d19", "f99.js"), "utf8")).toBe("19-99\n");
    expect(lstatSync(join(root, "a", "d0", "f0.js")).nlink).toBe(1);
    // 이미 있는 자리에는 복제하지 않는다.
    expect(await cloneTree(g, src, join(root, "a"), 30_000)).toBe(false);
    // 1ms 상한: 작업 스레드의 답을 기다리지 않고 바로 false(서버 스레드에서 끝까지 붙잡지 않는다).
    const started = performance.now();
    expect(await cloneTree(g, src, join(root, "b"), 1)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
    // 늦게 끝난 복제는 다 만든 채 남는다(만들다 만 자리가 아니다).
    await until(() => existsSync(join(root, "b", "d19", "f99.js")), "늦은 복제");
    await Bun.sleep(100);
    expect(readFileSync(join(root, "b", "d19", "f99.js"), "utf8")).toBe("19-99\n");
  });
});

describe("문구", () => {
  // '시스템'은 서버가 연 할 일의 '누가' 값이다(system-watch 와 같은 자료 값, 글이 아니다).
  test("작업본 모듈에는 사용자·AI 가 읽는 한글 글이 textRef·오류 코드 밖에 박혀 있지 않다(주석 제외)", async () => {
    const ts = (await import("typescript")).default;
    const found: string[] = [];
    for (const file of ["server/worktrees.ts", "server/flows/worktree.ts"]) {
      const source = ts.createSourceFile(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: import("typescript").Node) => {
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /[가-힣]/.test(node.text) && node.text !== "시스템") found.push(`${file}: ${node.text}`);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
  });
});

describe("DB·지문 도움", () => {
  test("ensure 두 번 그대로, 90일 지난 gone 기록만 정리", () => {
    const t = setup();
    const again = openDb(t.config.dbPath);
    again.close();
    t.store.createWorktree({ id: "wt_old", projectId: t.project.id, memberId: null, memberName: "옛", handle: "old", dir: "old", path: join(t.work, ".worktrees", "old"), branch: "iamceo/old", baseRef: "main", baseSha: "x", state: "gone", setup: null });
    t.store.createWorktree({ id: "wt_live", projectId: t.project.id, memberId: null, memberName: "산", handle: "live", dir: "live", path: join(t.work, ".worktrees", "live"), branch: "iamceo/live", baseRef: "main", baseSha: "x", state: "kept", setup: null });
    t.db.query("UPDATE member_worktrees SET updated_at = ? WHERE id = 'wt_old'").run(Date.now() - 91 * 86_400_000);
    const result = t.store.pruneInternalRecords();
    expect(result.worktrees).toBe(1);
    expect(t.store.getWorktree("wt_old")).toBeNull();
    expect(t.store.getWorktree("wt_live")).not.toBeNull();
  });

  test("내보내기 worktrees.json 은 기록이 있을 때만, 디스크 할 일 상세 덧붙임도 살아 있는 기록이 있을 때만", async () => {
    const t = setup();
    const zipNames = async () => {
      const exported = await exportProjectZip(t.store, t.config, t.project.id);
      const zip = join(t.home, `${randomUUID()}.zip`);
      writeFileSync(zip, Buffer.from(await new Response(exported.stream).arrayBuffer()));
      const listed = Bun.spawnSync(["/usr/bin/unzip", "-Z1", zip], { stdout: "pipe", stderr: "pipe" }).stdout.toString().split("\n").filter(Boolean);
      const manifest = JSON.parse(Bun.spawnSync(["/usr/bin/unzip", "-p", zip, "manifest.json"], { stdout: "pipe" }).stdout.toString()) as { counts: Record<string, number> };
      return { listed, counts: manifest.counts };
    };
    const disk = () => {
      let free = 200 * GiB;
      const watch = new SystemWatch({ store: t.store, home: t.home, disk: () => ({ freeBytes: free, totalBytes: 1000 * GiB }), engineFault: () => null,
        notify: () => {}, intervalMs: 0, diskDetailExtra: () => t.orch.worktrees.diskTodoExtra() });
      // 공간이 돌아온 틱으로 앞 할 일을 닫고(감시 상태가 저장되어 이어진다), 다시 줄여 새 할 일을 연다.
      watch.tick();
      free = DISK_LOW_BYTES - 1;
      watch.tick();
      const todo = t.store.listProjects().flatMap(p => t.store.listTodos(p.id)).find(x => !x.done && x.who === "시스템")!;
      free = 200 * GiB;
      watch.tick();
      return todo.detail;
    };
    const plainExport = await zipNames();
    expect(plainExport.listed).not.toContain("worktrees.json");
    expect(plainExport.counts.worktrees).toBeUndefined();
    const plainDetail = disk();
    t.store.createWorktree({ id: "wt_exp", projectId: t.project.id, memberId: null, memberName: "남음", handle: "left", dir: "left", path: join(t.work, ".worktrees", "left"),
      branch: "iamceo/left", baseRef: "main", baseSha: "x", state: "kept", setup: null });
    t.store.patchWorktree("wt_exp", { lastBuildKb: 2 * 1024 * 1024 });
    const withExport = await zipNames();
    expect(withExport.listed).toContain("worktrees.json");
    expect(withExport.counts.worktrees).toBe(1);
    const withDetail = disk();
    expect(withDetail.startsWith(plainDetail)).toBe(true);
    expect(withDetail.length).toBeGreaterThan(plainDetail.length);
    expect(withDetail).toContain("left");
  });

  test("복원 relocate 는 작업본 경로를 members.cwd 와 같은 규칙으로 옮긴다", async () => {
    const runtime = createIsolatedRuntime();
    closers.push(() => runtime.stop());
    const home = runtime.paths.iamceoHome, at = "2026-12-20T00:00:00.000Z";
    writeFileSync(join(home, "config.json"), JSON.stringify({ accessCode: "fixture-secret", port: 0, hosts: ["127.0.0.1"] }), { mode: 0o600 });
    const db = openDb(join(home, "iamceo.db"));
    db.query("INSERT INTO projects (id,name,cwd,runner_enabled,created_at,updated_at) VALUES ('p','작업본',?,1,?,?)").run(join(home, "work"), at, at);
    db.query(`INSERT INTO member_worktrees (id,project_id,member_id,member_name,handle,dir,path,branch,base_ref,base_sha,state,created_at,updated_at)
      VALUES ('wt_r','p',NULL,'남음','left','left',?,'iamceo/left','main','x','kept',1,1)`).run(join(home, "work", ".worktrees", "left"));
    db.close();
    const snapshot = createBackup({ home, backupDir: join(runtime.dir, "backups"), now: new Date(at) });
    const destination = join(runtime.dir, "restored");
    restoreBackup({ snapshotDir: snapshot.directory, destinationHome: destination });
    const restored = new Database(join(destination, "iamceo.db"), { readonly: true });
    closers.push(() => restored.close());
    expect(restored.query("SELECT cwd FROM projects").get()).toEqual({ cwd: join(destination, "work") });
    expect(restored.query("SELECT path FROM member_worktrees").get()).toEqual({ path: join(destination, "work", ".worktrees", "left") });
  });

  test("지문은 파일 단위(이미 무시된 폴더 안 새 파일을 드러냄), BUILD_DIRS 아래는 없음, 5000 넘으면 셀 수 없음", async () => {
    const repo = makeRepo();
    const g = new WorktreeGit({ env: { PATH: GIT_PATH } });
    const before = await ignoredFingerprint(g, repo);
    expect(Object.keys(before as object).sort()).toEqual([".env", ".env.example", "supabase/seed.sql"]);
    writeFileSync(join(repo, "supabase", "new.sql"), "select 9;\n");
    expect(changedIgnored(before, await ignoredFingerprint(g, repo))).toEqual(["supabase/new.sql"]);
    mkdirSync(join(repo, "supabase", "many"), { recursive: true });
    for (let i = 0; i < 5001; i++) writeFileSync(join(repo, "supabase", "many", `${i}.sql`), "");
    expect(await ignoredFingerprint(g, repo)).toBe("uncountable");
    expect(statSync(repo).isDirectory()).toBe(true);
  });
});
