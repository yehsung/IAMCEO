// 반영(team_merge)·반영 카드·겹침 경고·변경 보기 시험이 함께 쓰는 바탕: 임시 git 저장소, 진짜 git, 가짜 실행기, 작업본을 켠 프로젝트.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Backend, Member } from "../shared/types.ts";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import type { MergeCtx } from "../server/flows/worktree-merge.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";
import { spawnGit, WorktreeGit, type GitSpawn } from "../server/worktrees.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";

const GiB = 1024 ** 3;
export class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  busy = new Set<string>();
  sent: { memberId: string; text: string }[] = [];
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, _o: StartOpts) { return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${randomUUID().slice(0, 6)}` }; }
  sessionExists() { return true; }
  async applyConfig(): Promise<SendResult> { throw new Error("core 는 같은 대화로 다시 연다"); }
  async send(m: RunnerMember, text: string): Promise<SendResult> {
    this.busy.add(m.id);
    this.sent.push({ memberId: m.id, text });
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

export const until = async (cond: () => boolean, label: string, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${label} 시간 초과`); await Bun.sleep(5); }
};
export function git(dir: string, ...args: string[]): { code: number; out: string } {
  const r = Bun.spawnSync(["git", "-C", dir, "-c", "core.quotePath=false", ...args], { env: { PATH: GIT_PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
}
export function ok(dir: string, ...args: string[]): string {
  const r = git(dir, ...args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
  return r.out;
}
export const head = (dir: string, ref = "HEAD") => ok(dir, "rev-parse", ref);
export function write(dir: string, files: Record<string, string | Uint8Array>): void {
  for (const [file, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), content); }
}
export function commit(dir: string, files: Record<string, string | Uint8Array>, subject: string): string {
  write(dir, files);
  ok(dir, "add", "-f", "--", ...Object.keys(files));
  ok(dir, "commit", "-q", "-m", subject);
  return head(dir);
}
export function hook(repo: string, name: string, body: string): () => void {
  const path = join(repo, ".git", "hooks", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return () => rmSync(path);
}
/** 시험용 임시 저장소(커밋 하나). */
export function repo(closers: (() => unknown)[], files: Record<string, string> = {}): string {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-merge-repo-")));
  closers.push(() => rmSync(work, { recursive: true, force: true }));
  ok(work, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "시험"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(work, "config", key, value);
  commit(work, { "README.md": "# 시험\n", ".gitignore": ".env\nnode_modules/\n", ...files }, "init");
  return work;
}

/** 총괄이 있는 프로젝트. worktrees: false 면 작업본을 줄 수 없는 저장소처럼(자격을 보지 않는다), "auto" 면 아무도 켠 적 없는 실제 그대로. spawn 으로 git 을 바꿔 끼운다. */
export async function mergeWorld(closers: (() => unknown)[], opts: { pmMayMerge?: boolean; spawn?: GitSpawn; worktrees?: boolean | "auto"; turnWaitMs?: number; files?: Record<string, string>; githubEnv?: (home: string) => NodeJS.ProcessEnv } = {}) {
  const work = repo(closers, opts.files);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-merge-home-")));
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/false" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude") };
  const db = openDb(config.dbPath);
  const bus = new Bus(), store = new Store(db, bus, new PushEventRecorder(new PushStore(db)));
  const runner = new FakeRunner();
  runner.store = store;
  store.patchSettings({ backend: "core" });
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: GIT_PATH, IAMCEO_WORKTREE_WRITES: "1", GIT_CONFIG_NOSYSTEM: "1", HOME: home };
  const worktreeGit = new WorktreeGit({ env: worktreeEnv, spawn: opts.spawn ?? spawnGit, log: () => {} });
  // 0.4.0: 비서가 없는 프로젝트(비서로 옮기지 못하면 이렇게 돈다)에서 총괄이 대표 글을 받는 길을 본다. 서버가 저절로 옮기지 않게 분명히 끈다.
  const orch: Orchestrator = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, mergeTurnWaitMs: opts.turnWaitMs ?? 0 },
    worktreeEnv, disk: () => ({ freeBytes: 200 * GiB, totalBytes: 1000 * GiB }), worktreeGit, ...(opts.githubEnv ? { githubEnv: opts.githubEnv(home) } : {}) });
  closers.push(() => orch.shutdown());
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });
  const lead = store.requireMember((await orch.startConductor(project.id)).id);
  await orch.pump(lead.id);
  if (opts.worktrees === false) orch.worktrees.refreshEligibility = async () => null;
  else if (opts.worktrees !== "auto") await orch.setWorktreeMode(project.id, { enabled: true, pmMayMerge: opts.pmMayMerge ?? false });
  const add = async (name: string, handle: string) => {
    const added = await orch.addMember(project.id, { name, handle });
    await orch.pump(added.member.id);
    const member = store.requireMember(added.member.id);
    return { member, wt: store.getWorktreeForMember(member.id)! };
  };
  const call = (who: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(who.id), name, args);
  const endTurn = async (member: Member) => {
    runner.end(member.id);
    await until(() => !runner.isBusy(member.id) && store.requireMember(member.id).status !== "working", "턴 끝");
    await until(() => !(orch as unknown as { worktreeTurnEnding: Map<string, number> }).worktreeTurnEnding.has(member.id), "턴 끝 점검");
  };
  /** 그 팀원에게 간 글(깨우는지까지). */
  const notes = (member: Member) => db.query<{ text: string; wake: number; kind: string }, [string]>("SELECT text, wake, kind FROM deliveries WHERE member_id = ? ORDER BY rowid").all(member.id);
  const ctx = () => (orch.worktrees as unknown as { mergeCtx(): MergeCtx }).mergeCtx();
  return { work, home, config, db, store, bus, orch, runner, project, lead, add, call, endTurn, notes, ctx, git: worktreeGit };
}
export type MergeWorld = Awaited<ReturnType<typeof mergeWorld>>;
/** 진짜 HTTP 로 부른다. */
export async function api(closers: (() => unknown)[], t: MergeWorld) {
  const { startServer } = await import("../server/http.ts"), { APP_HEADERS } = await import("../shared/types.ts");
  const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
  closers.push(() => server.stop());
  return (method: string, path: string, body?: unknown) => fetch(`http://127.0.0.1:${server.port}${path.startsWith("/") ? path : `/api/projects/${t.project.id}/${path}`}`, { method,
    headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
