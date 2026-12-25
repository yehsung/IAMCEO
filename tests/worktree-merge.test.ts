// 0.3.0 팀장별 작업본 ③ 서버(명세 W10·W11·W16, §12-1·5·6·7): 본판 반영 team_merge, 완료 보고의 서버 줄·done_head, 지시 응답 줄, 명부 칸, 도구 판.
// 실행기는 가짜, 저장소·전달 펌프·도구는 진짜, git 은 mktemp 임시 저장소에서 진짜로 돈다(IAMCEO_WORKTREE_WRITES=1 을 Orchestrator 환경으로만 넘긴다).
// 라이브 저장소·라이브 홈은 건드리지 않는다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONDUCTOR_TOOLS, PM_TOOLS, WORKER_TOOLS, type Backend, type Member } from "../shared/types.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { projectFlows } from "../server/project-flow.ts";
import { ApiError, Store } from "../server/store.ts";
import { spawnGit, WorktreeGit, type GitSpawn } from "../server/worktrees.ts";
import { withoutNewFeatures } from "./fixtures/capabilities.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";

const GiB = 1024 ** 3;
// 진짜 git 과 펌프를 여러 번 돌리는 시험이라 기본 5초보다 길게 둔다.
setDefaultTimeout(60_000);

class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, _o: StartOpts) { return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${randomUUID().slice(0, 6)}` }; }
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
  textsTo(memberId: string) { return this.sent.filter(s => s.memberId === memberId).map(s => s.text); }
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
const head = (dir: string, ref = "HEAD") => ok(dir, "rev-parse", ref);

/** 진짜 git 임시 저장소: main 에 커밋 하나, 무시되는 .env·node_modules·supabase/. */
function makeRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wtm-repo-")));
  ok(dir, "init", "-q", "-b", "main");
  ok(dir, "config", "user.name", "시험");
  ok(dir, "config", "user.email", "test@example.invalid");
  ok(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "# 시험\n");
  writeFileSync(join(dir, ".gitignore"), ".env\n.env.*\nnode_modules/\nsupabase/\n");
  ok(dir, "add", "-A");
  ok(dir, "commit", "-q", "-m", "init");
  writeFileSync(join(dir, ".env"), "TOKEN=시험\n");
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(opts: { repo?: string; spawn?: GitSpawn; timings?: { mergeTurnWaitMs?: number } } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wtm-home-")));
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
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: GIT_PATH, IAMCEO_WORKTREE_WRITES: "1" };
  // 0.4.0: 비서가 없는 프로젝트(비서로 옮기지 못하면 이렇게 돈다)에서 총괄이 대표 글을 받는 길을 본다. 서버가 저절로 옮기지 않게 분명히 끈다.
  const orch = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, ...opts.timings },
    worktreeEnv, disk: () => ({ freeBytes: 200 * GiB, totalBytes: 1000 * GiB }), worktreeGit: new WorktreeGit({ env: worktreeEnv, ...(opts.spawn ? { spawn: opts.spawn } : {}) }) });
  closers.push(() => orch.shutdown());
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });
  const call = (member: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(member.id), name, args);
  return { home, work, config, db, bus, store, runner, orch, project, call };
}

async function enabled(opts: Parameters<typeof setup>[0] & { pmMayMerge?: boolean } = {}) {
  const t = setup(opts);
  const lead = await t.orch.startConductor(t.project.id);
  await t.orch.pump(lead.id);
  await t.orch.setWorktreeMode(t.project.id, { enabled: true, ...(opts.pmMayMerge ? { pmMayMerge: true } : {}) });
  return { ...t, lead: t.store.requireMember(lead.id) };
}

async function addOwn(t: Awaited<ReturnType<typeof enabled>>, name = "결제 연동", handle = "pay") {
  const added = await t.orch.addMember(t.project.id, { name, handle });
  await t.orch.pump(added.member.id);
  return { member: t.store.requireMember(added.member.id), wt: t.store.getWorktreeForMember(added.member.id)! };
}

/** 작업본(또는 본판)에서 파일 하나를 고쳐 커밋한다. */
function commit(dir: string, file: string, content: string, subject: string, ...extra: string[]): string {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), content);
  ok(dir, "add", ...extra, "--", file);
  ok(dir, "commit", "-q", "-m", subject);
  return head(dir);
}

/** 팀장의 턴을 끝낸다. 완료·막힘 보고 없이 끝나면 서버가 보고 보완으로 다시 깨우므로 완료 보고를 먼저 남긴다. */
async function endTurn(t: ReturnType<typeof setup>, member: Member): Promise<void> {
  await handleAgentTool(t.orch, t.store.requireMember(member.id), "post", { kind: "완료", title: "맡은 일 끝" });
  t.runner.end(member.id);
  await until(() => !t.runner.isBusy(member.id) && t.store.requireMember(member.id).status !== "working", `${member.name} 턴 끝`);
  await Bun.sleep(30);
}

const codeOf = async (work: Promise<unknown>) => { try { await work; return "ok"; } catch (e) { return e instanceof ApiError ? e.code : (e as Error).message; } };
const leadTexts = (t: ReturnType<typeof setup>, leadId: string) => [...t.runner.textsTo(leadId), ...t.store.listPending(leadId).map(d => d.text)].join("\n");

describe("반영(W11, §12-1)", () => {
  test("본판이 앞서 있고 충돌 없음 → merge 커밋(제목·꼬리말), 팀장 브랜치 ff, 활동·응답, 일지 지움. 원문 없으면 거절, 두 번째는 넣을 것 없음", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    commit(t.work, "main.txt", "본판\n", "main moved");
    const B = head(t.work);
    const T = commit(wt.path, "pay.ts", "export const pay = 1;\n", "결제 붙임");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_quote_required");
    await t.orch.sendUserMessage(t.project.id, { text: "결제 붙인 것 본판에 반영해 주세요" });
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay", userQuote: "대표가 하지 않은 말" }))).toBe("merge_quote_required");
    const result = await t.call(t.lead, "team_merge", { member: "pay", user_quote: "결제 붙인 것 본판에 반영해 주세요" });
    expect(result.isError).toBeUndefined();
    const M = head(t.work);
    expect(ok(t.work, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toEqual([M, B, T]);
    const message = ok(t.work, "log", "-1", "--format=%B");
    expect(message).toContain("Merge branch 'iamceo/pay' — 결제 연동");
    expect(message).toContain("- 결제 붙임");
    expect(message).toContain("IAMCEO-Member: pay");
    expect(message).not.toContain("IAMCEO-Request");
    expect(result.text).toContain(`반영했습니다: main ← iamceo/pay (커밋 1, 파일 1, ${M.slice(0, 9)})`);
    expect(result.text).toContain("들어간 커밋: 결제 붙임");
    expect(result.text).toContain("push 는 하지 않았습니다");
    expect(result.text).toContain(`git revert -m 1 ${M.slice(0, 9)}`);
    // 완료 보고 없이 반영했다는 것을 알린다(막지 않는다, §12-1).
    expect(result.text).toContain("완료 보고 기록이 없는 채로");
    // 팀장 브랜치가 본판 끝으로 맞춰졌다(쉬는 중이라 같은 잠금 안에서 ff).
    expect(head(t.work, "refs/heads/iamceo/pay")).toBe(M);
    expect(head(wt.path)).toBe(M);
    const after = t.store.getWorktree(wt.id)!;
    expect(after).toMatchObject({ mergeCommit: M, mergeBaseBefore: B, mergeStartedAt: null, mergeTarget: null, lastAhead: 0, ffPending: false });
    expect(after.mergedAt).not.toBeNull();
    expect(t.store.listActivity(t.lead.id).some(a => a.text.includes(`프로젝트에 합침 ${M.slice(0, 9)} · 커밋 1 · 파일 1`))).toBe(true);
    expect(t.store.listActivity(member.id).some(a => a.text.includes("프로젝트에 합침"))).toBe(true);
    expect(git(t.work, "status", "--porcelain").out).toBe("");
    expect(existsSync(join(t.home, "run", `wt-${wt.id}.merge-msg`))).toBe(false);
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay", userQuote: "결제 붙인 것 본판에 반영해 주세요" }))).toBe("merge_nothing");
  });

  test("거절: 더러움·일하는 중·본판 미커밋 겹침·추적 안 된 파일 겹침·무시 파일 덮어쓰기·기준 브랜치 아님·index.lock — 본판은 그대로", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { member, wt } = await addOwn(t);
    const B = head(t.work);
    commit(wt.path, "README.md", "# 결제\n", "README 고침");
    // 작업본 더러움
    writeFileSync(join(wt.path, "scratch.txt"), "임시\n");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_dirty");
    rmSync(join(wt.path, "scratch.txt"));
    // 일하는 중
    await t.orch.assign(t.project.id, "pay", { text: "결제 화면 손보기" }, t.lead);
    await until(() => t.runner.isBusy(member.id), "팀장 턴");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_member_working");
    await endTurn(t, member);
    // 본판의 커밋 안 한 변경과 겹침: git 이 시작 전에 거절한다.
    writeFileSync(join(t.work, "README.md"), "# 대표가 고치던 중\n");
    const refused = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(ERROR_CODES.merge_local_changes.ko);
    expect(refused.text).toContain("README.md");
    expect(head(t.work)).toBe(B);
    expect(readFileSync(join(t.work, "README.md"), "utf8")).toBe("# 대표가 고치던 중\n");
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    ok(t.work, "checkout", "--", "README.md");
    // 추적 안 된 파일과 겹침
    commit(wt.path, "new.txt", "작업본\n", "새 파일");
    writeFileSync(join(t.work, "new.txt"), "대표 파일\n");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_local_changes");
    expect(readFileSync(join(t.work, "new.txt"), "utf8")).toBe("대표 파일\n");
    rmSync(join(t.work, "new.txt"));
    // 무시 파일 덮어쓰기(.env 를 커밋에 넣음): ort 는 --no-overwrite-ignore 로도 덮어쓰므로 서버가 먼저 거절한다.
    commit(wt.path, ".env", "TOKEN=작업본\n", "env 넣음", "-f");
    const ignored = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(ignored.text).toContain(ERROR_CODES.merge_ignored_overwrite.ko);
    expect(ignored.text).toContain(".env");
    expect(readFileSync(join(t.work, ".env"), "utf8")).toBe("TOKEN=시험\n");
    ok(wt.path, "rm", "-q", "--cached", ".env");
    ok(wt.path, "commit", "-q", "-m", "env 뺌");
    // 기준 브랜치가 아님·index.lock
    ok(t.work, "switch", "-q", "--detach");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_base_not_checked_out");
    ok(t.work, "switch", "-q", "main");
    writeFileSync(join(t.work, ".git", "index.lock"), "");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_project_busy");
    rmSync(join(t.work, ".git", "index.lock"));
    expect(head(t.work)).toBe(B);
    // 모두 풀면 반영된다(pmMayMerge: 원문 없이).
    expect((await t.call(t.lead, "team_merge", { member: "pay" })).text).toContain("반영했습니다");
    expect(readFileSync(join(t.work, ".env"), "utf8")).toBe("TOKEN=시험\n");
  });

  test("반영 뒤 맞추기(ff)는 본판이 새로 추적한 경로의 작업본 무시 파일을 덮어쓰지 않는다: ff_pending 을 두고 그 팀장에게 한 번만 알리며, 파일을 옮기면 맞춘다", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { member, wt } = await addOwn(t);
    // 팀장 작업본에만 있는 무시된 로컬 파일(supabase/ 는 무시 폴더).
    mkdirSync(join(wt.path, "supabase"), { recursive: true });
    writeFileSync(join(wt.path, "supabase", "seed.sql"), "-- 팀장의 로컬 시드\n");
    commit(wt.path, "pay.ts", "export const pay = 1;\n", "결제");
    // 대표가 본판에서 무시 폴더의 파일 하나를 강제로 추적에 넣는다.
    commit(t.work, "supabase/seed.sql", "-- 본판 시드\n", "시드 추적", "-f");
    await t.orch.sleepMember(member.id, { force: true });
    const result = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(result.text).toContain("반영했습니다");
    // 막혔으면 '쉬는 때 서버가 한다'가 아니라 막혔다는 것과 파일 수를 알린다.
    expect(result.text).toContain("팀장 작업본을 본판 끝으로 맞추지 못했다");
    expect(result.text).toContain("(1개: supabase/seed.sql)");
    expect(result.text).not.toContain("쉬는 때 서버가 한다");
    expect(readFileSync(join(wt.path, "supabase", "seed.sql"), "utf8")).toBe("-- 팀장의 로컬 시드\n");
    expect(t.store.getWorktree(wt.id)!.ffPending).toBe(true);
    const notes = () => t.store.listPending(member.id).filter(d => d.kind === "system" && d.text.includes("supabase/seed.sql"));
    expect(notes()).toHaveLength(1);
    expect(notes()[0]!.wake).toBe(false);
    // 같은 막힘은 되풀이해 알리지 않는다.
    const again = () => t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.applyPendingFf(t.store.getWorktree(wt.id)!));
    expect(await again()).toBe("blocked");
    expect(t.orch.worktrees.ffBlockedOf(wt.id)).toEqual(["supabase/seed.sql"]);
    expect(notes()).toHaveLength(1);
    expect(readFileSync(join(wt.path, "supabase", "seed.sql"), "utf8")).toBe("-- 팀장의 로컬 시드\n");
    // 팀장이 파일을 옮기면 다음 맞추기가 된다.
    rmSync(join(wt.path, "supabase", "seed.sql"));
    expect(await again()).toBe("done");
    expect(head(wt.path)).toBe(head(t.work));
    expect(t.store.getWorktree(wt.id)!.ffPending).toBe(false);
    expect(t.orch.worktrees.ffBlockedOf(wt.id)).toEqual([]);
  });

  test("무시 파일 덮어쓰기(폴더·파일 엇갈림): 본판의 무시 '파일' 자리에 폴더를, 무시 파일이 든 본판 폴더 자리에 파일을 만드는 반영은 거절한다. 대표 파일은 그대로", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".gitignore"), ".env\n.env.*\nnode_modules/\nsupabase/\nlocal.conf\n*.log\n");
    mkdirSync(join(repo, "logs"));
    writeFileSync(join(repo, "logs", "keep.txt"), "keep\n");
    ok(repo, "add", "-A");
    ok(repo, "commit", "-q", "-m", "logs·local.conf");
    // 본판에만 있는 대표의 무시 파일: 파일 local.conf, 추적 폴더 logs/ 안의 logs/a.log.
    writeFileSync(join(repo, "local.conf"), "대표의 로컬 설정\n");
    writeFileSync(join(repo, "logs", "a.log"), "대표의 로그\n");
    const t = await enabled({ repo, pmMayMerge: true });
    const { wt } = await addOwn(t);
    const B = head(t.work);
    // 1) 팀장이 local.conf 를 폴더로(local.conf/a.json): ort 는 본판의 무시 파일 local.conf 를 말없이 지운다(임시 저장소 실측).
    writeFileSync(join(wt.path, ".gitignore"), ".env\n.env.*\nnode_modules/\nsupabase/\n*.log\n");
    mkdirSync(join(wt.path, "local.conf"));
    writeFileSync(join(wt.path, "local.conf", "a.json"), "{}\n");
    ok(wt.path, "add", "-A");
    ok(wt.path, "commit", "-q", "-m", "local.conf 를 폴더로");
    const first = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(first.isError).toBe(true);
    expect(first.text).toContain(ERROR_CODES.merge_ignored_overwrite.ko);
    expect(first.text).toContain("local.conf");
    expect(readFileSync(join(t.work, "local.conf"), "utf8")).toBe("대표의 로컬 설정\n");
    expect(head(t.work)).toBe(B);
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    // 2) 팀장이 logs 를 파일로: 본판 logs/ 안의 무시 파일 logs/a.log 가 사라질 자리다.
    ok(wt.path, "reset", "-q", "--hard", B);
    ok(wt.path, "rm", "-q", "-r", "logs");
    writeFileSync(join(wt.path, "logs"), "이제 파일\n");
    ok(wt.path, "add", "-A");
    ok(wt.path, "commit", "-q", "-m", "logs 를 파일로");
    const second = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(second.text).toContain(ERROR_CODES.merge_ignored_overwrite.ko);
    expect(second.text).toContain("logs/a.log");
    expect(readFileSync(join(t.work, "logs", "a.log"), "utf8")).toBe("대표의 로그\n");
    expect(head(t.work)).toBe(B);
    // 대표가 그 파일을 옮기면 반영된다.
    rmSync(join(t.work, "logs", "a.log"));
    expect((await t.call(t.lead, "team_merge", { member: "pay" })).text).toContain("반영했습니다");
    expect(readFileSync(join(t.work, "logs"), "utf8")).toBe("이제 파일\n");
    expect(readFileSync(join(t.work, "local.conf"), "utf8")).toBe("대표의 로컬 설정\n");
  });

  test("반영 뒤 맞추기(ff)도 작업본의 폴더·파일 엇갈림 자리 무시 파일을 덮어쓰지 않는다: 응답에 막힘과 파일 수, 팀장에게 그 파일 이름(폴더면 그 안의 무시 파일)", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, ".gitignore"), ".env\n.env.*\nnode_modules/\nsupabase/\nlocal.conf\n*.log\n");
    mkdirSync(join(repo, "logs"));
    writeFileSync(join(repo, "logs", "keep.txt"), "keep\n");
    ok(repo, "add", "-A");
    ok(repo, "commit", "-q", "-m", "logs·local.conf");
    const t = await enabled({ repo, pmMayMerge: true });
    const { member, wt } = await addOwn(t);
    // 팀장 작업본에만 있는 무시 파일: 파일 local.conf, 추적 폴더 logs/ 안의 logs/a.log.
    writeFileSync(join(wt.path, "local.conf"), "팀장의 로컬 설정\n");
    writeFileSync(join(wt.path, "logs", "a.log"), "팀장의 로그\n");
    commit(wt.path, "pay.ts", "export const pay = 1;\n", "결제");
    // 대표가 본판에서 local.conf 를 폴더로, logs 를 파일로 바꾼다.
    writeFileSync(join(t.work, ".gitignore"), ".env\n.env.*\nnode_modules/\nsupabase/\n*.log\n");
    mkdirSync(join(t.work, "local.conf"));
    writeFileSync(join(t.work, "local.conf", "a.json"), "{}\n");
    ok(t.work, "rm", "-q", "-r", "logs");
    writeFileSync(join(t.work, "logs"), "이제 파일\n");
    ok(t.work, "add", "-A");
    ok(t.work, "commit", "-q", "-m", "엇갈림");
    await t.orch.sleepMember(member.id, { force: true });
    const result = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(result.text).toContain("반영했습니다");
    expect(result.text).toContain("(2개: local.conf, logs/a.log)");
    expect(result.text).not.toContain("쉬는 때 서버가 한다");
    expect(readFileSync(join(wt.path, "local.conf"), "utf8")).toBe("팀장의 로컬 설정\n");
    expect(readFileSync(join(wt.path, "logs", "a.log"), "utf8")).toBe("팀장의 로그\n");
    expect(t.store.getWorktree(wt.id)!.ffPending).toBe(true);
    const note = t.store.listPending(member.id).find(d => d.kind === "system" && d.text.includes("맞추지 못했다"));
    expect(note?.text).toContain("local.conf, logs/a.log");
  });

  test("충돌 → 오류가 아닌 응답 글(파일 목록·git merge main 안내), 본판·작업본 그대로", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { wt } = await addOwn(t);
    const B = commit(t.work, "README.md", "# 본판 쪽\n", "본판 README");
    const T = commit(wt.path, "README.md", "# 작업본 쪽\n", "작업본 README");
    const result = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("충돌이라 반영하지 않았다: README.md");
    expect(result.text).toContain("git merge main");
    expect(head(t.work)).toBe(B);
    expect(head(wt.path)).toBe(T);
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
  });

  test("크기: 파일 300 초과·원격에서 온 커밋은 pmMayMerge 로 못 넘고 대표 원문 + large 가 있어야 한다. 자기 브랜치를 올린 원격 ref 는 세지 않는다", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { wt } = await addOwn(t);
    const remote = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wtm-remote-")));
    closers.push(() => rmSync(remote, { recursive: true, force: true }));
    ok(remote, "init", "-q", "--bare", "-b", "main");
    ok(t.work, "remote", "add", "origin", remote);
    ok(t.work, "push", "-q", "origin", "main");
    // 자기 브랜치를 원격에 올려도 원격에서 온 커밋으로 세지 않는다.
    commit(wt.path, "pay.ts", "1\n", "결제");
    ok(wt.path, "push", "-q", "origin", "iamceo/pay");
    ok(t.work, "fetch", "-q", "origin");
    expect((await t.call(t.lead, "team_merge", { member: "pay" })).text).toContain("반영했습니다");
    // 원격 브랜치를 받아 합친 작업본 → 원격에서 온 커밋 1
    ok(t.work, "switch", "-q", "-c", "feature");
    commit(t.work, "feature.ts", "f\n", "원격 기능");
    ok(t.work, "push", "-q", "origin", "feature");
    ok(t.work, "switch", "-q", "main");
    ok(t.work, "branch", "-q", "-D", "feature");
    ok(t.work, "fetch", "-q", "origin");
    ok(wt.path, "merge", "-q", "--no-ff", "-m", "원격 받음", "origin/feature");
    const refused = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(refused.text).toContain(ERROR_CODES.merge_too_large.ko);
    expect(refused.text).toContain("remote 1");
    await t.orch.sendUserMessage(t.project.id, { text: "원격 기능까지 같이 넣어도 돼요" });
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay", userQuote: "원격 기능까지 같이 넣어도 돼요" }))).toBe("merge_too_large");
    expect((await t.call(t.lead, "team_merge", { member: "pay", user_quote: "원격 기능까지 같이 넣어도 돼요", large: true })).text).toContain("반영했습니다");
    // 파일 300 초과
    for (let i = 0; i < 301; i++) writeFileSync(join(wt.path, `gen-${i}.txt`), `${i}\n`);
    ok(wt.path, "add", "-A");
    ok(wt.path, "commit", "-q", "-m", "많은 파일");
    const many = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(many.text).toContain("files 301");
  });

  test("0.3.2 점검: 쓰다가 실패한 반영이 본판에 남긴 파일을 치운다. 그래서 원인을 고치면 다시 반영된다. 대표가 만든 파일은 그대로다", async () => {
    const t = await enabled({ pmMayMerge: true });
    commit(t.work, "a-old.txt", "옛것\n", "old"); commit(t.work, "locked/keep.txt", "k\n", "locked");
    const { wt } = await addOwn(t);
    ok(wt.path, "merge", "-q", "--ff-only", "main");
    commit(wt.path, "a-new.txt", "새것\n", "새 파일"); commit(wt.path, "a-old.txt", "고침\n", "고침"); commit(wt.path, "locked/x.txt", "x\n", "막힌 폴더");
    writeFileSync(join(t.work, "대표메모.txt"), "내 글");
    const status = git(t.work, "status", "--porcelain").out, B = head(t.work);
    chmodSync(join(t.work, "locked"), 0o555);
    try { expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_failed"); }
    finally { chmodSync(join(t.work, "locked"), 0o755); }
    expect(head(t.work)).toBe(B);
    expect(git(t.work, "status", "--porcelain").out).toBe(status);
    expect(existsSync(join(t.work, "a-new.txt"))).toBe(false);
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("ok");
    expect(existsSync(join(t.work, "대표메모.txt"))).toBe(true);
  });

  test("실패하는 commit-msg 훅 → abort 뒤 HEAD·MERGE_HEAD·status 가 반영 전과 같고 merge_failed. 시간 초과(느린 훅)도 같다", async () => {
    // merge 명령만 시간 상한을 1.5초로 줄인다(나머지 git 은 그대로).
    const spawn: GitSpawn = (argv, o) => spawnGit(argv, argv.includes("--no-ff") && argv.includes("merge") ? { ...o, timeoutMs: 1_500 } : o);
    const t = await enabled({ pmMayMerge: true, spawn });
    const { wt } = await addOwn(t);
    commit(t.work, "main.txt", "본판\n", "main moved");
    const B = head(t.work);
    commit(wt.path, "pay.ts", "1\n", "결제");
    const status = git(t.work, "status", "--porcelain").out;
    const hook = join(t.work, ".git", "hooks", "commit-msg");
    writeFileSync(hook, "#!/bin/sh\necho no >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_failed");
    expect(head(t.work)).toBe(B);
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(git(t.work, "status", "--porcelain").out).toBe(status);
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    rmSync(hook);
    const slow = join(t.work, ".git", "hooks", "pre-merge-commit");
    writeFileSync(slow, "#!/bin/sh\nsleep 5\n");
    chmodSync(slow, 0o755);
    const started = Date.now();
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_failed");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(head(t.work)).toBe(B);
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(existsSync(join(t.work, ".git", "index.lock"))).toBe(false);
    expect(git(t.work, "status", "--porcelain").out).toBe(status);
    rmSync(slow);
    expect((await t.call(t.lead, "team_merge", { member: "pay" })).text).toContain("반영했습니다");
  });

  test("반영 일지가 남은 채 기동: 끝난 merge 는 마저 적고, MERGE_HEAD 가 남은 것은 되돌리고, 사람이 손댄 것은 알리기만 한다", async () => {
    const t = await enabled();
    const { wt } = await addOwn(t);
    commit(t.work, "main.txt", "본판\n", "main moved");
    let B = head(t.work);
    let T = commit(wt.path, "pay.ts", "1\n", "결제");
    // (가) 서버가 merge 를 끝낸 뒤 일지를 지우기 전에 죽었다.
    ok(t.work, "merge", "-q", "--no-ff", "-m", "merge", T);
    const M = head(t.work);
    t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeTarget: T, mergeBaseBefore: B });
    await t.orch.recover();
    expect(t.store.getWorktree(wt.id)).toMatchObject({ mergeStartedAt: null, mergeTarget: null, mergeCommit: M, lastAhead: 0 });
    expect(leadTexts(t, t.lead.id)).toContain("서버가 다시 켜지기 전에 결제 연동의 반영이 끝났다");
    // (나) merge 가 MERGE_HEAD 를 남긴 채 죽었다 → abort.
    B = head(t.work);
    T = commit(wt.path, "pay2.ts", "2\n", "결제 2");
    const hook = join(t.work, ".git", "hooks", "commit-msg");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    expect(git(t.work, "merge", "--no-ff", "-m", "merge", T).code).not.toBe(0);
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(true);
    rmSync(hook);
    t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeTarget: T, mergeBaseBefore: B });
    await t.orch.recover();
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(head(t.work)).toBe(B);
    expect(git(t.work, "status", "--porcelain").out).toBe("");
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    expect(leadTexts(t, t.lead.id)).toContain("반영 중 서버가 다시 켜져 본판을 되돌렸다");
    // (다) 사람이 그사이 본판에 커밋했다 → 손대지 않는다.
    const C = commit(t.work, "owner.txt", "대표\n", "대표 커밋");
    t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeTarget: T, mergeBaseBefore: B });
    await t.orch.recover();
    expect(head(t.work)).toBe(C);
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    expect(leadTexts(t, t.lead.id)).toContain("손대지 않았다");
  });

  test("반영 중 재시작: merge 의 git 이 훅을 마저 도는 동안 기동 복구는 일지를 두고, 훅이 실패해 끝나면 틱이 되돌린다. 훅 도중 죽은 merge 는 되돌리고, 남은 index.lock 은 대표 할 일", async () => {
    const t = await enabled();
    const { wt } = await addOwn(t);
    commit(t.work, "main.txt", "본판\n", "main moved");
    const B = head(t.work);
    const T = commit(wt.path, "pay.ts", "1\n", "결제");
    // 느린 사용자 훅(시험·린트 같은 것): 끝내 실패한다. git 은 훅이 도는 동안 합친 결과를 index 에 stage 하고 MERGE_HEAD 는 실패한 뒤에야 적는다.
    const hook = join(t.work, ".git", "hooks", "pre-merge-commit");
    mkdirSync(join(t.work, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nsleep 2\nexit 1\n");
    chmodSync(hook, 0o755);
    // 서버가 일지를 적고 git merge(분리된 프로세스 묶음)를 띄운 직후 죽은 꼴.
    const merge = () => {
      t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeTarget: T, mergeBaseBefore: B });
      return Bun.spawn(["git", "-C", t.work, "merge", "--no-ff", "--no-edit", "-m", "merge", T], {
        env: { PATH: GIT_PATH, HOME: t.work, GIT_CONFIG_NOSYSTEM: "1" }, stdout: "ignore", stderr: "ignore", detached: true });
    };
    const staged = () => git(t.work, "diff", "--cached", "--name-only").out;
    const reverted = () => leadTexts(t, t.lead.id).split("반영 중 서버가 다시 켜져 본판을 되돌렸다").length - 1;
    // (가) 훅이 도는 동안 기동 복구: 그 git 이 살아 있어 일지를 두고 아무것도 되돌리지 않는다.
    const first = merge();
    await until(() => staged() === "pay.ts", "훅 도중 stage");
    await t.orch.recover();
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).not.toBeNull();
    expect(leadTexts(t, t.lead.id)).not.toContain("손대지 않았다");
    await first.exited;
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(true);
    // 훅이 실패해 git 이 끝났다: 다음 틱이 되돌린다.
    await t.orch.worktrees.recheckMerges();
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(head(t.work)).toBe(B);
    expect(git(t.work, "status", "--porcelain").out).toBe("");
    expect(reverted()).toBe(1);
    // (나) 훅 도중 git 이 프로세스 묶음째 죽었다: MERGE_HEAD 없이 stage 된 합친 결과만 남는다 → 합친 결과와 같아 되돌린다.
    const second = merge();
    await until(() => staged() === "pay.ts", "훅 도중 stage");
    process.kill(-second.pid, "SIGKILL");
    await second.exited;
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
    expect(staged()).toBe("pay.ts");
    await t.orch.recover();
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    expect(staged()).toBe("");
    expect(head(t.work)).toBe(B);
    expect(reverted()).toBe(2);
    // (다) index.lock 이 남았다. 갓 생긴 것이면 다른 git 이 쥔 것일 수 있어 일지를 두고 기다리고, 오래된 것(죽은 git 이 남김)이면 서버는 손대지 않고
    //      대표 할 일·PM 알림.
    const third = merge();
    await until(() => staged() === "pay.ts", "훅 도중 stage");
    process.kill(-third.pid, "SIGKILL");
    await third.exited;
    const lock = join(t.work, ".git", "index.lock");
    writeFileSync(lock, "");
    await t.orch.recover();
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).not.toBeNull();
    expect(leadTexts(t, t.lead.id)).not.toContain("합치는 중 상태로 남았다");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lock, old, old);
    await t.orch.worktrees.recheckMerges();
    expect(t.store.getWorktree(wt.id)!.mergeStartedAt).toBeNull();
    expect(existsSync(join(t.work, ".git", "index.lock"))).toBe(true);
    expect(t.store.listTodos(t.project.id).some(todo => !todo.done && todo.title.includes(t.work))).toBe(true);
    expect(leadTexts(t, t.lead.id)).toContain("합치는 중 상태로 남았다");
  });

  test("서버 종료는 작업본 잠금 안에서 도는 반영(느린 훅)이 끝나기를 기다린다: 끝난 뒤에는 일지가 지워지고 반영이 적혀 있다", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { wt } = await addOwn(t);
    commit(wt.path, "pay.ts", "1\n", "결제");
    const hook = join(t.work, ".git", "hooks", "pre-merge-commit");
    mkdirSync(join(t.work, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nsleep 1\nexit 0\n");
    chmodSync(hook, 0o755);
    const merging = t.orch.teamMerge(t.lead, { member: "pay" });
    await until(() => t.store.getWorktree(wt.id)!.mergeStartedAt !== null, "반영 시작");
    await t.orch.shutdown();
    expect(t.store.getWorktree(wt.id)).toMatchObject({ mergeStartedAt: null, mergeTarget: null, mergeCommit: head(t.work) });
    expect(await merging).toContain("반영했습니다");
    expect(existsSync(join(t.work, ".git", "MERGE_HEAD"))).toBe(false);
  });
});

// 12-21 실측: 작업본 팀장의 '완료' post 는 그 팀장의 턴 안에서 가서, 받자마자 부른 team_merge 가 merge_member_working 으로 거절되고 총괄을 다시 깨울 계기가
// 없었다(다른 보고가 63초 뒤 우연히 깨워 반영됨). (b) 반영이 잠금 밖에서 그 팀장의 턴 끝을 잠깐 기다리고, (a) 그래도 거절되면 턴 끝에 총괄을 한 번 깨운다.
describe("완료 보고 직후의 반영(12-21 실측)", () => {
  const WAKE = "결제 연동이 쉬는 중이 되었다. team_merge 를 다시 부를 수 있다";
  const wakes = (t: ReturnType<typeof setup>, leadId: string) => leadTexts(t, leadId).split(WAKE).length - 1;
  /** 팀장이 일하는 중에 커밋하고 '완료' 로 보고한다(턴은 아직 끝나지 않았다). */
  async function doneMidTurn(t: Awaited<ReturnType<typeof enabled>>, member: Member, wtPath: string, file: string): Promise<string> {
    await t.orch.assign(t.project.id, "pay", { text: `${file} 만들기` }, t.lead);
    await until(() => t.runner.isBusy(member.id), "팀장 턴");
    const T = commit(wtPath, file, `export const x = "${file}";\n`, `${file} 붙임`);
    await handleAgentTool(t.orch, t.store.requireMember(member.id), "post", { kind: "완료", title: `${file} 붙임` });
    expect(t.store.requireMember(member.id).status).toBe("working");
    return T;
  }

  test("(b) '완료' 보고를 받자마자 부른 반영은 잠금을 쥐지 않고 그 팀장의 턴 끝을 기다려 반영한다", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { member, wt } = await addOwn(t);
    const T = await doneMidTurn(t, member, wt.path, "pay.ts");
    expect(t.store.getWorktree(wt.id)!.doneHead).toBe(T);
    const begun = Date.now();
    const merging = t.call(t.lead, "team_merge", { member: "pay" });
    await Bun.sleep(300);
    // 기다리는 동안 프로젝트 잠금은 비어 있다: 턴 끝 처리(W9 의 미뤄 둔 맞추기)가 잠금을 잡을 수 있다(교착 없음).
    expect(await t.orch.worktrees.withLock(t.project.id, 1_000, async () => "잠금 비어 있음")).toBe("잠금 비어 있음");
    t.runner.end(member.id);
    const result = await merging;
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("반영했습니다: main ← iamceo/pay");
    expect(Date.now() - begun).toBeLessThan(12_000);
    expect(ok(t.work, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")[2]).toBe(T);
    // 거절하지 않았으니 '반영 기다림' 표시도, 턴 끝에 깨우는 전달도 없다.
    await Bun.sleep(100);
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(false);
    expect(wakes(t, t.lead.id)).toBe(0);
  });

  test("(a) 기다림을 넘기면 merge_member_working('쉬는 중이 되면 알려 준다') → 그 팀장의 턴 끝에 총괄을 한 번 깨운다 → 다시 부르면 반영. 시간 상한 안에 끝난다", async () => {
    const t = await enabled({ pmMayMerge: true, timings: { mergeTurnWaitMs: 300 } });
    const { member, wt } = await addOwn(t);
    const T = await doneMidTurn(t, member, wt.path, "pay.ts");
    const begun = Date.now();
    const refused = await t.call(t.lead, "team_merge", { member: "pay" });
    const took = Date.now() - begun;
    expect(refused).toEqual({ text: ERROR_CODES.merge_member_working.ko, isError: true });
    expect(refused.text).toContain("쉬는 중이 되면 알려 줍니다");
    // 턴 끝을 기다렸다가(300ms) 거절했고, 도구 잠금 예산(20초) 안에 끝났다.
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(5_000);
    expect(head(t.work)).not.toBe(T);
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(true);
    expect(wakes(t, t.lead.id)).toBe(0);
    // 그 팀장의 턴이 끝나면 총괄에게 깨우는 시스템 전달 한 번.
    t.runner.end(member.id);
    await until(() => wakes(t, t.lead.id) === 1, "총괄 깨움");
    const wake = t.store.listDeliveries(t.project.id).find(d => d.memberId === t.lead.id && d.text.includes(WAKE))!;
    expect(wake).toMatchObject({ kind: "system", wake: true });
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(false);
    // 한 번만: 그 팀장의 다음 턴 끝에는 다시 보내지 않는다.
    await t.orch.assign(t.project.id, "pay", { text: "설명 다듬기" }, t.lead);
    await until(() => t.runner.isBusy(member.id), "다음 턴");
    await endTurn(t, member);
    await Bun.sleep(100);
    expect(wakes(t, t.lead.id)).toBe(1);
    // 다시 부르면 반영된다.
    const merged = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(merged.isError).toBeUndefined();
    expect(ok(t.work, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")[2]).toBe(T);
  });

  test("(a) 완료가 아닌 보고 뒤에는 기다리지 않고 바로 거절한다. 표시는 반영되면 지워지고, 팀장이 닫혀도 지워진다", async () => {
    const t = await enabled({ pmMayMerge: true, timings: { mergeTurnWaitMs: 5_000 } });
    const { member, wt } = await addOwn(t);
    await t.orch.assign(t.project.id, "pay", { text: "결제 화면" }, t.lead);
    await until(() => t.runner.isBusy(member.id), "팀장 턴");
    commit(wt.path, "pay.ts", "export const pay = 1;\n", "결제 붙임");
    await handleAgentTool(t.orch, t.store.requireMember(member.id), "post", { kind: "진행", title: "절반" });
    const begun = Date.now();
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_member_working");
    expect(Date.now() - begun).toBeLessThan(2_000);
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(true);
    await endTurn(t, member);
    await until(() => wakes(t, t.lead.id) === 1, "총괄 깨움");
    // 반영되면 표시가 지워진다(남아 있던 표시가 있어도 반영 뒤 턴 끝에는 깨우지 않는다).
    t.orch.worktrees.noteMergeWaiting(member.id, t.lead.id);
    expect((await t.call(t.lead, "team_merge", { member: "pay" })).isError).toBeUndefined();
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(false);
    // 팀장이 닫히면 표시가 지워진다.
    commit(wt.path, "pay2.ts", "export const pay2 = 1;\n", "결제 둘");
    await t.orch.assign(t.project.id, "pay", { text: "결제 마무리" }, t.lead);
    await until(() => t.runner.isBusy(member.id), "팀장 턴 2");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_member_working");
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(true);
    await t.orch.closeMember(member.id);
    expect(t.orch.worktrees.hasMergeWaiting(member.id)).toBe(false);
    await Bun.sleep(100);
    expect(wakes(t, t.lead.id)).toBe(1);
  });
});

describe("닫힌 팀장의 반영·끈 뒤(W11·W16·D5)", () => {
  test("kept 기록을 worktree id 로 반영 → 판정해 gone(대표 할 일 닫힘). 인자 둘·없음 거절, removed 는 merge_nothing, 남의 대상은 목록과 함께 merge_not_worktree", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { member, wt } = await addOwn(t);
    commit(wt.path, "pay.ts", "1\n", "결제");
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "kept", "kept");
    expect(t.store.listTodos(t.project.id).some(todo => !todo.done && todo.title.includes("남은 작업 폴더 1개"))).toBe(true);
    expect((await t.call(t.lead, "team_merge", { member: "pay", worktree: wt.id })).text).toContain("인자가 잘못되었습니다");
    expect((await t.call(t.lead, "team_merge", {})).text).toContain("인자가 잘못되었습니다");
    // 닫힌 팀장은 member 로 고르지 못하고, 남은 작업본 id 목록과 함께 merge_not_worktree 를 받는다.
    const closed = await t.call(t.lead, "team_merge", { member: "pay" });
    expect(closed.text).toContain(ERROR_CODES.merge_not_worktree.ko);
    expect(closed.text).toContain(`결제 연동(${wt.id}, kept)`);
    const wrong = await t.call(t.lead, "team_merge", { member: t.lead.handle });
    expect(wrong.text).toContain(ERROR_CODES.merge_not_worktree.ko);
    expect(wrong.text).toContain(`${wt.id}, kept`);
    t.store.patchWorktree(wt.id, { state: "removed" });
    expect(await codeOf(t.orch.teamMerge(t.lead, { worktree: wt.id }))).toBe("merge_nothing");
    t.store.patchWorktree(wt.id, { state: "kept" });
    const merged = await t.call(t.lead, "team_merge", { worktree: wt.id });
    expect(merged.text).toContain("반영했습니다: main ← iamceo/pay");
    expect(merged.text).toContain("닫힌 팀장의 남은 작업본을 지웠다");
    expect(t.store.getWorktree(wt.id)!.state).toBe("gone");
    expect(existsSync(wt.path)).toBe(false);
    expect(git(t.work, "show-ref", "--verify", "-q", "refs/heads/iamceo/pay").code).not.toBe(0);
    expect(t.store.listTodos(t.project.id).some(todo => !todo.done && todo.title.includes("남은 작업 폴더"))).toBe(false);
  });

  test("kept 가 더럽면 merge_dirty_kept, 새 무시 파일은 산출물 자리에 옮겨 두고 치운다", async () => {
    const t = await enabled({ pmMayMerge: true });
    const { member, wt } = await addOwn(t);
    commit(wt.path, "pay.ts", "1\n", "결제");
    writeFileSync(join(wt.path, "draft.txt"), "초안\n");
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "kept", "kept");
    expect(await codeOf(t.orch.teamMerge(t.lead, { worktree: wt.id }))).toBe("merge_dirty_kept");
    rmSync(join(wt.path, "draft.txt"));
    mkdirSync(join(wt.path, "supabase"), { recursive: true });
    writeFileSync(join(wt.path, "supabase", "new.sql"), "select 2;\n");
    const merged = await t.call(t.lead, "team_merge", { worktree: wt.id });
    expect(merged.text).toContain("반영했습니다");
    expect(t.store.getWorktree(wt.id)!.state).toBe("gone");
    expect(readFileSync(join(t.work, ".worktrees", ".out", wt.dir, "left", "supabase", "new.sql"), "utf8")).toBe("select 2;\n");
  });

  test("끈 뒤: 총괄에게 team_merge 가 남고(team_add 에 workspace 없음) 반영이 된다. 기록이 모두 정리되면 총괄 도구가 켜기 전과 같다", async () => {
    const t = await enabled();
    const other = t.store.createProject({ name: "꺼진 웹", cwd: makeRepo(), runnerEnabled: true });
    const otherLead = await t.orch.startConductor(other.id);
    await t.orch.pump(otherLead.id);
    const baseline = listAgentTools(t.store.requireMember(otherLead.id), t.orch);
    const { member, wt } = await addOwn(t);
    commit(wt.path, "pay.ts", "1\n", "결제");
    t.store.setWorktreeAuto(t.project.id, { ok: false, code: "worktree_not_git", base: "main", at: 1 });
    const offTools = listAgentTools(t.store.requireMember(t.lead.id), t.orch);
    expect(offTools.map(x => x.name)).toEqual([...baseline.map(x => x.name), "team_merge"]);
    expect(offTools.find(x => x.name === "team_add")).toEqual(baseline.find(x => x.name === "team_add"));
    await t.orch.sendUserMessage(t.project.id, { text: "결제 반영해 주세요" });
    expect((await t.call(t.lead, "team_merge", { member: "pay", user_quote: "결제 반영해 주세요" })).text).toContain("반영했습니다");
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)!.state === "gone", "gone");
    expect(t.store.worktreeInUse(t.project.id)).toBe(false);
    expect(listAgentTools(t.store.requireMember(t.lead.id), t.orch)).toEqual(baseline);
    expect(t.store.requireProject(t.project.id).worktrees).toBeUndefined();
  });
});

describe("도구 판(W16)", () => {
  test("꺼진 총괄·켜진 총괄·끈 뒤 기록 남은 총괄: 이름 목록과 team_add·team_assign·team_merge 스키마. 비서·worker 에게는 없다", async () => {
    const t = await enabled();
    const off = t.store.createProject({ name: "꺼진 웹", cwd: makeRepo(), runnerEnabled: true });
    const offLead = t.store.requireMember((await t.orch.startConductor(off.id)).id);
    const tools = (m: Member) => listAgentTools(t.store.requireMember(m.id), t.orch);
    const schema = (m: Member, name: string) => tools(m).find(x => x.name === name)?.inputSchema as { properties: Record<string, unknown>; required?: string[] } | undefined;
    // 꺼진 총괄 = 지금 CONDUCTOR_TOOLS(글자·스키마 그대로).
    expect(tools(offLead).map(x => x.name)).toEqual([...WORKER_TOOLS, ...CONDUCTOR_TOOLS]);
    expect(Object.keys(schema(offLead, "team_add")!.properties)).not.toContain("workspace");
    expect((await handleAgentTool(t.orch, offLead, "team_merge", { member: "pay" })).text).toBe("쓸 수 없는 도구입니다: team_merge");
    const refused = await handleAgentTool(t.orch, offLead, "team_add", { name: "결제 연동", role: "결제", workspace: "own" });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("인자가 잘못되었습니다") });
    // 켜진 총괄 = CONDUCTOR_TOOLS + team_merge, team_add(workspace).
    expect(tools(t.lead).map(x => x.name)).toEqual([...WORKER_TOOLS, ...CONDUCTOR_TOOLS, "team_merge"]);
    expect(Object.keys(schema(t.lead, "team_add")!.properties)).toEqual([...Object.keys(schema(offLead, "team_add")!.properties), "workspace"]);
    expect(tools(t.lead).find(x => x.name === "team_add")!.description).toContain("새 직원은 자기 작업본에서 일한다(workspace own, 기본)");
    expect(schema(t.lead, "team_assign")).toEqual(schema(offLead, "team_assign"));
    expect(Object.keys(schema(t.lead, "team_merge")!.properties)).toEqual(["member", "worktree", "user_quote", "large", "ask", "summary"]);
    expect(withoutNewFeatures(() => Object.keys(schema(t.lead, "team_merge")!.properties))).toEqual(["member", "worktree", "user_quote", "large"]);
    expect(tools(t.lead).find(x => x.name === "team_merge")!.description).toContain("push 는 하지 않는다");
    // worker(작업본 팀장·공용 팀장)에게는 없다.
    const { member } = await addOwn(t);
    const shared = t.store.requireMember((await t.orch.addMember(t.project.id, { name: "문서 정리", handle: "docs", workspace: "shared" })).member.id);
    for (const m of [member, shared]) {
      expect(tools(m).map(x => x.name).filter(name => name !== "workspace")).toEqual([...WORKER_TOOLS, "run"]);
      expect(tools(m).some(x => x.name === "workspace")).toBe(m === shared);
      expect((await handleAgentTool(t.orch, t.store.requireMember(m.id), "team_merge", { member: "pay" })).text).toBe("쓸 수 없는 도구입니다: team_merge");
    }
    // 끈 뒤 기록 남은 총괄 = CONDUCTOR_TOOLS + team_merge(team_add 는 지금 그대로).
    t.store.setWorktreeAuto(t.project.id, { ok: false, code: "worktree_not_git", base: "main", at: 1 });
    expect(tools(t.lead).map(x => x.name)).toEqual([...WORKER_TOOLS, ...CONDUCTOR_TOOLS, "team_merge"]);
    expect(schema(t.lead, "team_add")).toEqual(schema(offLead, "team_add"));
  });

  test("비서 모드 PM × 꺼짐·켜짐·끈 뒤 기록 남음: PM 판에 같은 차이, team_merge 스키마는 총괄과 같다. 비서에게는 없다", async () => {
    const t = setup();
    const lead = t.store.requireMember((await t.orch.startConductor(t.project.id)).id);
    await t.orch.pump(lead.id);
    const plain = t.store.createProject({ name: "총괄 웹", cwd: makeRepo(), runnerEnabled: true });
    const plainLead = t.store.requireMember((await t.orch.startConductor(plain.id)).id);
    await t.orch.setWorktreeMode(plain.id, { enabled: true });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    const tools = (m: Member) => listAgentTools(t.store.requireMember(m.id), t.orch);
    const pmBase = [...WORKER_TOOLS, ...CONDUCTOR_TOOLS.filter(name => name !== "rule"), ...PM_TOOLS];
    expect(tools(lead).map(x => x.name)).toEqual(pmBase);
    await t.orch.setWorktreeMode(t.project.id, { enabled: true });
    expect(tools(lead).map(x => x.name)).toEqual([...pmBase, "team_merge"]);
    const pmAdd = tools(lead).find(x => x.name === "team_add")!.inputSchema as { properties: Record<string, unknown> };
    expect(Object.keys(pmAdd.properties)).toContain("workspace");
    const pmAssign = tools(lead).find(x => x.name === "team_assign")!.inputSchema as { properties: Record<string, unknown> };
    expect(Object.keys(pmAssign.properties)).toContain("request_id");
    expect(tools(lead).find(x => x.name === "team_merge")).toEqual(tools(plainLead).find(x => x.name === "team_merge"));
    expect(tools(secretary).some(x => x.name === "team_merge" || JSON.stringify(x.inputSchema).includes("workspace"))).toBe(false);
    await addOwn({ ...t, lead });
    t.store.setWorktreeAuto(t.project.id, { ok: false, code: "worktree_not_git", base: "main", at: 1 });
    expect(tools(lead).map(x => x.name)).toEqual([...pmBase, "team_merge"]);
    expect(Object.keys((tools(lead).find(x => x.name === "team_add")!.inputSchema as { properties: Record<string, unknown> }).properties)).not.toContain("workspace");
  });
});

describe("보고·명부·지시 응답(W10)", () => {
  test("완료 post: done_head·서버 줄·미커밋 안내('다시 완료'), 진행 post 는 done_head 를 바꾸지 않는다. 명부 칸은 작업본 팀장에게만", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    const shared = t.store.requireMember((await t.orch.addMember(t.project.id, { name: "문서 정리", handle: "docs", workspace: "shared" })).member.id);
    const T = commit(wt.path, "pay.ts", "1\n", "결제");
    writeFileSync(join(wt.path, "report.png"), "x");
    const posted = await t.call(member, "post", { kind: "완료", title: "결제 붙임" });
    expect(posted.text).toContain("커밋 안 한 변경 1개(report.png)");
    expect(posted.text).toContain("다시 '완료' 로 보고한다");
    expect(posted.text).toContain(join(t.work, ".worktrees", ".out", "pay"));
    expect(t.store.getWorktree(wt.id)).toMatchObject({ doneHead: T, lastAhead: 1, lastDirty: 1 });
    await until(() => leadTexts(t, t.lead.id).includes("[서버 확인] 작업본 iamceo/pay · 본판(main)보다 1커밋 앞섬 · 커밋 안 한 변경 1"), "서버 줄");
    // 진행 post 는 done_head 를 바꾸지 않는다.
    rmSync(join(wt.path, "report.png"));
    commit(wt.path, "pay2.ts", "2\n", "결제 2");
    const progress = await t.call(member, "post", { kind: "진행", title: "더 하는 중" });
    expect(progress.text).not.toContain("커밋 안 한 변경");
    expect(t.store.getWorktree(wt.id)!.doneHead).toBe(T);
    // 명부: 작업본 팀장에게만 workspace·ahead·dirty·mergeWaiting.
    const roster = JSON.parse((await t.call(t.lead, "roster", {})).text) as Record<string, unknown>[];
    expect(roster.find(r => r.handle === "pay")).toMatchObject({ workspace: "own", ahead: 1, dirty: 1, mergeWaiting: true });
    for (const handle of [shared.handle, t.lead.handle]) {
      const entry = roster.find(r => r.handle === handle)!;
      expect(["workspace", "ahead", "dirty", "mergeWaiting"].some(key => key in entry)).toBe(false);
    }
    // 반영 뒤 서버 줄의 done_head 와 다르면(완료 보고 뒤 커밋) 응답에 알린다.
    await t.orch.sendUserMessage(t.project.id, { text: "결제 반영해 주세요" });
    const merged = await t.call(t.lead, "team_merge", { member: "pay", user_quote: "결제 반영해 주세요" });
    expect(merged.text).toContain("마지막 완료 보고 뒤의 커밋 1개도 함께 들어갔다");
    const after = JSON.parse((await t.call(t.lead, "roster", {})).text) as Record<string, unknown>[];
    expect(after.find(r => r.handle === "pay")).toMatchObject({ workspace: "own", ahead: 0, mergeWaiting: false });
  });

  test("team_assign: 반영 안 된 커밋 줄·공용 팀장 줄, team_resume: 공용 팀장 줄. 꺼진 프로젝트의 응답은 한 줄 그대로", async () => {
    const t = await enabled();
    const { member, wt } = await addOwn(t);
    const shared = t.store.requireMember((await t.orch.addMember(t.project.id, { name: "문서 정리", handle: "docs", workspace: "shared" })).member.id);
    await t.orch.pump(shared.id);
    commit(wt.path, "pay.ts", "1\n", "결제");
    await t.call(member, "post", { kind: "완료", title: "결제 붙임" });
    const toOwn = await t.call(t.lead, "team_assign", { member: "pay", text: "다음 일" });
    expect(toOwn.text).toContain("이 팀장의 작업본에 반영 안 된 커밋 1개가 있다");
    const toShared = await t.call(t.lead, "team_assign", { member: "docs", text: "문서 손보기" });
    expect(toShared.text).toContain("이 팀장은 아직 작업본이 없다");
    await endTurn(t, shared);
    await t.orch.sleepMember(shared.id, { force: true });
    const resumed = await t.call(t.lead, "team_resume", { member: "docs" });
    expect(resumed.text).toContain("다시 열었습니다\n");
    expect(resumed.text).toContain("workspace 도구로 받는다");
    // 꺼진 프로젝트: 지금 응답 그대로(덧붙는 줄 없음).
    const app = join(makeRepo(), "app");
    mkdirSync(app);
    const off = t.store.createProject({ name: "꺼진 웹", cwd: app, runnerEnabled: true });
    const offLead = t.store.requireMember((await t.orch.startConductor(off.id)).id);
    await t.orch.pump(offLead.id);
    const offWorker = t.store.requireMember((await t.orch.addMember(off.id, { name: "결제 연동", handle: "pay" })).member.id);
    await t.orch.pump(offWorker.id);
    const plain = await handleAgentTool(t.orch, offLead, "team_assign", { member: "pay", text: "일" });
    expect(plain.text.split("\n")).toHaveLength(1);
    expect(t.store.getWorktreeForMember(offWorker.id)).toBeNull();
  });
});

describe("비서 모드 PM 의 반영(W11 검사 5, §12-1)", () => {
  async function pmProject() {
    const t = setup();
    const pmId = (await t.orch.startConductor(t.project.id)).id;
    await t.orch.pump(pmId);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    // 합치기 전에 늘 묻는 프로젝트의 근거 규칙을 본다. 묻지 않고 합치는 프로젝트는 tests/worktree-always.test.ts '합치기'다.
    projectFlows(t.store).save(t.project.id, { commitWithoutAsking: false });
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => t.store.getAppliedConfig(pmId)?.roleMode === "pm" && !t.runner.isBusy(pmId), "PM 다시 열기");
    await t.orch.setWorktreeMode(t.project.id, { enabled: true });
    const pm = () => t.store.requireMember(pmId);
    const { member, wt } = await addOwn({ ...t, lead: pm() });
    /** 대표 글 → 비서가 요청으로 넘김 → PM 이 그 팀장에게 맡김(링크). */
    const request = async (text: string) => {
      const said = await t.orch.sendUserMessage(t.project.id, { text });
      await Bun.sleep(5);
      const { request: made } = await t.orch.createOwnerRequest(t.store.requireMember(secretary.id), { sourceMessageIds: [said.id] });
      await Bun.sleep(5);
      const assigned = await t.call(pm(), "team_assign", { member: "pay", text, request_id: made.id });
      await endTurn(t, member);
      // 턴 끝 점검(W9)은 뒤에서 git 을 돌려 앞섬을 적는다. 끝나기를 기다리지 않으면 바쁜 기기에서 시험이 이어서 적은 값을 덮는다.
      await until(() => !(t.orch as unknown as { worktreeTurnEnding: Map<string, number> }).worktreeTurnEnding.has(member.id), "턴 끝 점검");
      return { said, request: made, assigned };
    };
    const owner = async (text: string) => { const m = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(5); return m; };
    return { ...t, pm, secretary, member, wt, request, owner };
  }

  test("요청 A·B 가 이어진 뒤 A 의 원문 → merge_quote_stale, 둘이 생긴 뒤의 대표 답 → 반영·꼬리말 둘·요청 목록. 섞임 줄은 B 를 맡길 때", async () => {
    const t = await pmProject();
    const a = await t.request("결제 버튼 만들어 주세요");
    commit(t.wt.path, "pay.ts", "1\n", "결제 버튼");
    const b = await t.request("환불 버튼도 만들어 주세요");
    expect(b.assigned.text).toContain(`반영 안 된 일은 요청 #${a.request.id} 의 것이다`);
    // 비서 board 의 팀 요약에도 명부와 같은 작업본 칸(작업본 팀장에게만).
    const board = JSON.parse((await t.call(t.store.requireMember(t.secretary.id), "board", {})).text) as { team: Record<string, unknown>[] };
    expect(board.team.find(m => m.name === "결제 연동")).toMatchObject({ workspace: "own", ahead: 1 });
    expect("workspace" in board.team.find(m => m.role === "PM")!).toBe(false);
    commit(t.wt.path, "refund.ts", "1\n", "환불 버튼");
    const stale = await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "결제 버튼 만들어 주세요" });
    expect(stale.text).toContain(ERROR_CODES.merge_quote_stale.ko);
    expect(stale.text).toContain(`#${b.request.id}`);
    await t.owner("둘 다 본판에 넣어 주세요");
    const merged = await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "둘 다 본판에 넣어 주세요" });
    expect(merged.text).toContain("반영했습니다");
    expect(merged.text).toContain(`함께 반영된 요청: #${a.request.id}(`);
    expect(merged.text).toContain(`#${b.request.id}(`);
    const message = ok(t.work, "log", "-1", "--format=%B");
    expect(message).toContain(`IAMCEO-Request: ${a.request.id}`);
    expect(message).toContain(`IAMCEO-Request: ${b.request.id}`);
    // 요청의 단계는 반영이 바꾸지 않는다(PM 이 owner_notify 로 끝낸다).
    expect(t.orch.ownerRequest(t.project.id, a.request.id).stage).not.toBe("done");
  });

  test("요청 하나 + 그 요청 자신의 원문 → 반영(그 요청이 이미 done 이어도). 취소된 요청은 pmMayMerge·자기 원문으로 못 넘고 취소 뒤 원문이어야 한다", async () => {
    const t = await pmProject();
    const d = await t.request("주문 목록 정렬해 주세요");
    commit(t.wt.path, "order.ts", "1\n", "정렬");
    await t.orch.ownerNotify(t.pm(), { kind: "완료", title: "정렬 끝", requestId: d.request.id });
    expect(t.orch.ownerRequest(t.project.id, d.request.id).stage).toBe("done");
    expect((await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "주문 목록 정렬해 주세요" })).text).toContain("반영했습니다");
    // 반영 뒤 이어진 요청 E 를 취소한다.
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, pmMayMerge: true });
    const e = await t.request("배너 바꿔 주세요");
    commit(t.wt.path, "banner.ts", "1\n", "배너");
    // 3차 실측 N1·검토 r4-3: 팀장 일이 끝난(reported) 요청의 취소는 그 일이 아직 본판에 반영되지 않았을 때만 받는다(마지막으로 잰 앞섬으로 본다).
    // 운영에서는 팀장 턴 안의 커밋을 턴 끝 점검(W9)이 재지만, 이 시험은 턴 밖에서 커밋하므로 그 점검 결과를 기록에 적는다.
    t.store.patchWorktree(t.wt.id, { lastAhead: 1, lastCheckedAt: Date.now() });
    const stop = await t.owner("배너는 그만둬 주세요");
    await t.orch.cancelOwnerRequest(t.store.requireMember(t.secretary.id), { requestId: e.request.id, sourceMessageIds: [stop.id] });
    expect(t.orch.ownerRequest(t.project.id, e.request.id).stage).toBe("dropped");
    const required = await t.call(t.pm(), "team_merge", { member: "pay" });
    expect(required.text).toContain(ERROR_CODES.merge_quote_required.ko);
    expect(required.text).toContain(`#${e.request.id}`);
    expect(await codeOf(t.orch.teamMerge(t.pm(), { member: "pay", userQuote: "배너 바꿔 주세요" }))).toBe("merge_quote_stale");
    await t.owner("배너 커밋도 그냥 넣어 주세요");
    expect((await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "배너 커밋도 그냥 넣어 주세요" })).text).toContain("반영했습니다");
  });
});

describe("문구", () => {
  test("반영 모듈에는 사용자·AI 가 읽는 한글 글이 textRef·오류 코드 밖에 박혀 있지 않다(주석 제외)", async () => {
    const ts = (await import("typescript")).default;
    const found: string[] = [];
    for (const file of ["server/flows/worktree-merge.ts"]) {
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
