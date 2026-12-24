// 0.4.0 둘째 묶음(기능 없이 정리만): 반영(team_merge)이 하는 일의 차례를 통째로 붙잡아 둔다.
//
// 검사(보기만)와 실행(합치기)을 나누기 전에, 나누기 전 코드(b215ba4)에서 떴다. 경우마다 다음을 차례대로 적어 견준다:
// - 부른 git 의 인자·시간 상한·읽기 표시(GIT_OPTIONAL_LOCKS=0)·표준 입력, 그때 프로젝트 잠금을 쥐고 있었는지
// - 잠금 잡기·풀기와 기다리는 시간, 기록 고치기, 활동 줄·PM 알림, '반영 기다림' 표시, 팀장 붙잡기(worktreeHold), 남은 작업본 치우기
// - 끝에 돌려준 글 또는 오류(상태·코드·글), 본판 HEAD 가 움직였는지
// 매번 다른 값(폴더·id·커밋·시각)은 자리표로 바꾼다. 커밋은 처음 나온 차례로 번호를 붙여 같은 커밋인지까지 본다.
//
// 기준 값은 tests/fixtures/worktree-merge-trace.json 이다. 반영의 동작을 일부러 바꾼 때에만 다시 쓰고(IAMCEO_WRITE_MERGE_TRACE=1), 바뀐 줄이 그 변경의 것인지 본다.
// 기준은 반영 카드가 나오기 전 것이라 그 기능(mergeCards)만 끄고 견준다. 켠 서버의 차례는 마지막 시험이 같은 기준과 견준다.
// git 은 임시 저장소에서만 진짜로 돌고, 실행기는 가짜다. 시험 글은 지어낸 것이다.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Backend, Member } from "../shared/types.ts";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { inspectMerge, type MergeCtx, type MergeInspection, type MergeInspectOptions, type TeamMergeInput } from "../server/flows/worktree-merge.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { ApiError, Store } from "../server/store.ts";
import { spawnGit, WorktreeGit, type GitResult, type GitSpawn } from "../server/worktrees.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";

const GiB = 1024 ** 3;
setDefaultTimeout(120_000);
const PATH_JSON = join(import.meta.dir, "fixtures", "worktree-merge-trace.json");
const WRITE = process.env.IAMCEO_WRITE_MERGE_TRACE === "1";
const ready = capabilities();
beforeEach(() => { ready.mergeCards = false; });
const golden: Record<string, string[]> = existsSync(PATH_JSON) ? JSON.parse(readFileSync(PATH_JSON, "utf8")) : {};

class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  busy = new Set<string>();
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, _o: StartOpts) { return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${randomUUID().slice(0, 6)}` }; }
  sessionExists() { return true; }
  async applyConfig(): Promise<SendResult> { throw new Error("core 는 같은 대화로 다시 연다"); }
  async send(m: RunnerMember, text: string): Promise<SendResult> {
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
function commit(dir: string, files: Record<string, string>, subject: string, ...extra: string[]): string {
  for (const [file, content] of Object.entries(files)) { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), content); }
  ok(dir, "add", ...extra, "--", ...Object.keys(files));
  ok(dir, "commit", "-q", "-m", subject);
  return head(dir);
}
function hook(repo: string, name: string, body: string): () => void {
  const path = join(repo, ".git", "hooks", name);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return () => rmSync(path);
}

type GitHook = (args: string[], index: number) => GitResult | void;

async function world(opts: { pmMayMerge?: boolean } = {}) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wtt-repo-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-wtt-home-")));
  closers.push(() => rmSync(work, { recursive: true, force: true }), () => rmSync(home, { recursive: true, force: true }));
  ok(work, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "시험"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(work, "config", key, value);
  commit(work, { "README.md": "# 시험\n", ".gitignore": ".env\n.env.*\nnode_modules/\nsupabase/\n" }, "init");
  writeFileSync(join(work, ".env"), "TOKEN=시험\n");

  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/false" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude") };
  const db = openDb(config.dbPath);
  const store = new Store(db, new Bus(), new PushEventRecorder(new PushStore(db)));
  const runner = new FakeRunner();
  runner.store = store;
  store.patchSettings({ backend: "core" });

  // ---- 적기 ----
  let events: string[] | null = null, index = 0, before: GitHook | null = null;
  const note = (line: string) => { events?.push(line); };
  const locked = () => orch.worktrees.locks.isHeld(project.id) ? "잠금" : "잠금 없음";
  let running = 0, last = 0;
  const really: GitSpawn = async (argv, o) => { running++; try { return await spawnGit(argv, o); } finally { running--; last = Date.now(); } };
  const spawn: GitSpawn = async (argv, o) => {
    if (!events) return really(argv, o);
    const args = argv.slice(1);
    const file = args.includes("-F") ? readFileSync(args[args.indexOf("-F") + 1]!, "utf8") : null;
    note(`git ${JSON.stringify([argv[0]!.split("/").at(-1), ...args])} ${o.timeoutMs}ms ${o.env.GIT_OPTIONAL_LOCKS === "0" ? "읽기" : "쓰기"} ${locked()}${o.env.GIT_LITERAL_PATHSPECS ? " literal" : ""}${o.input !== undefined ? ` 입력 ${JSON.stringify(o.input)}` : ""}${file !== null ? ` 메시지 ${JSON.stringify(file)}` : ""}`);
    return before?.(args, index++) ?? really(argv, o);
  };
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: GIT_PATH, IAMCEO_WORKTREE_WRITES: "1", GIT_CONFIG_NOSYSTEM: "1", HOME: home };
  // 0.4.0: 비서가 없는 프로젝트(비서로 옮기지 못하면 이렇게 돈다)에서 총괄이 대표 글을 받는 길을 본다. 서버가 저절로 옮기지 않게 분명히 끈다.
  const orch: Orchestrator = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, mergeTurnWaitMs: 0 },
    worktreeEnv, disk: () => ({ freeBytes: 200 * GiB, totalBytes: 1000 * GiB }), worktreeGit: new WorktreeGit({ env: worktreeEnv, spawn, log: line => note(`기록 ${line}`) }) });
  closers.push(() => orch.shutdown());
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });

  /** 부르는 차례를 적고 원래 함수를 그대로 부른다. */
  const watch = (target: object, name: string, show: (args: unknown[]) => string) => {
    const at = target as Record<string, (...args: unknown[]) => unknown>;
    const original = at[name]!;
    at[name] = function (this: unknown, ...args: unknown[]) { note(`${show(args)} ${locked()}`); return original.apply(target, args); };
  };
  const flows = orch.worktrees, host = (flows as unknown as { host: object }).host;
  watch(store, "patchWorktree", ([, patch]) => `기록 고치기 ${JSON.stringify(patch)}`);
  watch(host, "activity", ([member, ref]) => `활동 ${String(member)} ${JSON.stringify(ref)}`);
  watch(host, "notifyLead", ([, ref, o]) => `PM 알림 ${JSON.stringify(ref)} ${JSON.stringify(o ?? null)}`);
  watch(host, "setHold", ([, on]) => `붙잡기 ${String(on)}`);
  watch(host, "findQuoteSource", ([, quote]) => `원문 찾기 ${String(quote)}`);
  watch(flows, "noteMergeWaiting", ([member, lead]) => `반영 기다림 ${String(member)} ${String(lead)}`);
  watch(flows, "clearMergeWaiting", ([member]) => `반영 기다림 지움 ${String(member)}`);
  watch(flows, "removeWorktree", ([, mode]) => `작업본 치우기 ${String(mode)}`);
  watch(flows, "refreshKeptTodo", () => "남은 작업본 할 일 고침");
  const withLock = flows.withLock.bind(flows);
  flows.withLock = async (projectId, waitMs, fn) => {
    note(`잠금 기다림 ${waitMs}ms`);
    try { return await withLock(projectId, waitMs, fn); } finally { note(`잠금 풀림 ${locked()}`); }
  };

  const lead = store.requireMember((await orch.startConductor(project.id)).id);
  await orch.pump(lead.id);
  await orch.setWorktreeMode(project.id, { enabled: true, ...(opts.pmMayMerge === false ? {} : { pmMayMerge: true }) });
  const added = await orch.addMember(project.id, { name: "결제 연동", handle: "pay" });
  await orch.pump(added.member.id);
  const member = store.requireMember(added.member.id), wt = store.getWorktreeForMember(member.id)!;

  /** 매번 다른 값을 자리표로. */
  const plain = (lines: string[]): string[] => {
    const shas: string[] = [];
    return lines.map(line => line
      .replaceAll(work, "<본판>").replaceAll(home, "<홈>").replaceAll(wt.id, "<기록>").replaceAll(member.id, "<팀장>").replaceAll(lead.id, "<총괄>")
      .replace(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g, sha => { if (!shas.includes(sha)) shas.push(sha); return `<커밋 ${shas.indexOf(sha) + 1}>`; })
      .replace(/(?<![0-9a-f])[0-9a-f]{9}(?![0-9a-f])/g, short => { const at = shas.findIndex(sha => sha.startsWith(short)); return at < 0 ? short : `<커밋 ${at + 1} 앞 9자>`; })
      .replace(/(\.trash\/pay-<기록>-)[0-9a-z]+/g, "$1<시각>")
      .replace(/(?<!\d)1\d{12}(?!\d)/g, "<시각>"));
  };
  /** 세션을 띄울 때 뒤에서 도는 git(`.iamceo/` 를 exclude 에 더하기)이 반영의 차례에 섞이지 않게 먼저 끝나기를 기다린다. */
  const quiet = () => until(() => running === 0 && Date.now() - last > 100 && readFileSync(join(work, ".git", "info", "exclude"), "utf8").includes(".iamceo/"), "뒤에서 도는 git");
  /** 반영을 한 번 부르고 그동안의 일을 차례대로 돌려준다. */
  const trace = async (input: TeamMergeInput, gitHook: GitHook | null = null): Promise<string[]> => {
    await quiet();
    const lines: string[] = [], was = head(work);
    events = lines; index = 0; before = gitHook;
    let end: string;
    try { end = `글 ${JSON.stringify(await orch.teamMerge(store.requireMember(lead.id), input))}`; }
    catch (error) {
      end = error instanceof ApiError ? `오류 ${JSON.stringify({ status: error.status, code: error.code, reason: error.reason ?? null, message: error.message })}` : `다른 오류 ${String(error)}`;
    } finally { events = null; before = null; }
    lines.push(end, `본판 HEAD ${head(work) === was ? "그대로" : "움직임"} · MERGE_HEAD ${existsSync(join(work, ".git", "MERGE_HEAD")) ? "있음" : "없음"} · status ${JSON.stringify(git(work, "status", "--porcelain").out)}`);
    return plain(lines);
  };
  /** 검사만 부른다. 그동안 한 일의 차례도 돌려준다. */
  const inspect = async (input: TeamMergeInput, o: MergeInspectOptions): Promise<{ found: MergeInspection; lines: string[] }> => {
    await quiet();
    const lines: string[] = [], ctx = (flows as unknown as { mergeCtx(): MergeCtx }).mergeCtx();
    return flows.withLock(project.id, 1_000, async () => {
      events = lines; index = 0;
      try { return { found: await inspectMerge(ctx, store.requireMember(lead.id), input, o), lines }; } finally { events = null; }
    });
  };
  const call = (who: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(who.id), name, args);
  const endTurn = async () => {
    await call(member, "post", { kind: "완료", title: "맡은 일 끝" });
    runner.end(member.id);
    await until(() => !runner.isBusy(member.id) && store.requireMember(member.id).status !== "working", "턴 끝");
    await until(() => !(orch as unknown as { worktreeTurnEnding: Map<string, number> }).worktreeTurnEnding.has(member.id), "턴 끝 점검");
  };
  const close = async () => {
    await orch.closeMember(member.id);
    await until(() => store.getWorktree(wt.id)!.state === "kept", "kept");
  };
  return { work, home, store, orch, runner, project, lead, member, wt, trace, inspect, call, endTurn, close };
}

/** 경우 하나를 기준과 견준다. 다르면 처음 달라진 줄이 보인다. */
function same(name: string, lines: string[]): void {
  expect(lines.length).toBeGreaterThan(1);
  if (WRITE) {
    golden[name] = lines;
    writeFileSync(PATH_JSON, `${JSON.stringify(Object.fromEntries(Object.entries(golden).sort(([a], [b]) => a < b ? -1 : 1)), null, 1)}\n`);
    return;
  }
  expect({ [name]: lines }).toEqual({ [name]: golden[name]! });
}

test("근거와 넣을 것: 원문 없음·모르는 원문 → 거절, 원문 → 반영, 다시 부르면 넣을 것 없음", async () => {
  const t = await world({ pmMayMerge: false });
  commit(t.work, { "main.txt": "본판\n" }, "main moved");
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제 붙임");
  same("원문 없음", await t.trace({ member: "pay" }));
  same("모르는 원문", await t.trace({ member: "pay", userQuote: "대표가 하지 않은 말" }));
  await t.orch.sendUserMessage(t.project.id, { text: "결제 붙인 것 본판에 반영해 주세요" });
  same("원문으로 반영", await t.trace({ member: "pay", userQuote: "결제 붙인 것 본판에 반영해 주세요" }));
  same("넣을 것 없음", await t.trace({ member: "pay" }));
});

test("거절: 대상 없음·일하는 중·더러움·본판이 바쁨·다른 브랜치·stage 한 변경·미커밋 겹침·무시 파일, 모두 풀면 반영", async () => {
  const t = await world();
  commit(t.wt.path, { "README.md": "# 결제\n" }, "README 고침");
  same("작업본이 아닌 팀원", await t.trace({ member: t.lead.handle }));
  same("모르는 작업본", await t.trace({ worktree: "wt_none" }));
  await t.orch.assign(t.project.id, "pay", { text: "결제 화면 손보기" }, t.lead);
  await until(() => t.runner.isBusy(t.member.id), "팀장 턴");
  same("일하는 중", await t.trace({ member: "pay" }));
  expect(t.orch.worktrees.hasMergeWaiting(t.member.id)).toBe(true);
  await t.endTurn();
  writeFileSync(join(t.wt.path, "scratch.txt"), "임시\n");
  same("작업본 더러움", await t.trace({ member: "pay" }));
  rmSync(join(t.wt.path, "scratch.txt"));
  for (const marker of ["index.lock", "CHERRY_PICK_HEAD"]) {
    writeFileSync(join(t.work, ".git", marker), "");
    same(`본판이 바쁨 ${marker}`, await t.trace({ member: "pay" }));
    rmSync(join(t.work, ".git", marker));
  }
  ok(t.work, "switch", "-q", "--detach");
  same("본판이 다른 브랜치", await t.trace({ member: "pay" }));
  ok(t.work, "switch", "-q", "main");
  writeFileSync(join(t.work, "대표.txt"), "내 글\n");
  ok(t.work, "add", "대표.txt");
  same("본판에 stage 한 변경", await t.trace({ member: "pay" }));
  ok(t.work, "rm", "-q", "--cached", "대표.txt");
  rmSync(join(t.work, "대표.txt"));
  writeFileSync(join(t.work, "README.md"), "# 대표가 고치던 중\n");
  same("본판의 저장 안 된 변경과 겹침", await t.trace({ member: "pay" }));
  ok(t.work, "checkout", "--", "README.md");
  commit(t.wt.path, { ".env": "TOKEN=작업본\n" }, "env 넣음", "-f");
  same("무시 파일 덮어쓰기", await t.trace({ member: "pay" }));
  ok(t.wt.path, "rm", "-q", "--cached", ".env");
  ok(t.wt.path, "commit", "-q", "-m", "env 뺌");
  // 완료 보고 뒤에 커밋이 더 들어갔다는 줄까지.
  same("모두 풀고 반영", await t.trace({ member: "pay" }));
});

test("충돌은 오류가 아닌 응답 글이다. 닫힌 팀장의 남은 작업본도 같다", async () => {
  const t = await world();
  commit(t.work, { "README.md": "# 본판\n" }, "본판 고침");
  commit(t.wt.path, { "README.md": "# 작업본\n" }, "작업본 고침");
  same("충돌", await t.trace({ member: "pay" }));
  await t.close();
  same("남은 작업본의 충돌", await t.trace({ worktree: t.wt.id }));
});

test("크기: 파일 301개·원격에서 온 커밋은 거절, 대표 원문과 large 가 있으면 반영(커밋 제목은 20개까지)", async () => {
  const t = await world();
  commit(t.wt.path, Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`many/f${String(i).padStart(3, "0")}.txt`, `${i}\n`])), "파일 많음");
  same("파일이 많음", await t.trace({ member: "pay" }));
  same("파일이 많음 large 만", await t.trace({ member: "pay", large: true }));
  ok(t.wt.path, "update-ref", "refs/remotes/origin/feature", "HEAD");
  for (let i = 0; i < 21; i++) ok(t.wt.path, "commit", "-q", "--allow-empty", "-m", `빈 커밋 ${i + 1}`);
  await t.orch.sendUserMessage(t.project.id, { text: "큰 묶음도 모두 넣어 주세요" });
  same("원문만 있고 large 없음", await t.trace({ member: "pay", userQuote: "큰 묶음도 모두 넣어 주세요" }));
  same("원문과 large", await t.trace({ member: "pay", userQuote: "큰 묶음도 모두 넣어 주세요", large: true }));
});

test("남은 작업본(kept): 더러움·반영하고 치움", async () => {
  const t = await world();
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  writeFileSync(join(t.wt.path, "draft.txt"), "초안\n");
  await t.close();
  same("남은 작업본 더러움", await t.trace({ worktree: t.wt.id }));
  rmSync(join(t.wt.path, "draft.txt"));
  same("남은 작업본 반영", await t.trace({ worktree: t.wt.id }));
  same("치운 작업본", await t.trace({ worktree: t.wt.id }));
});

test("합치기 실패: 훅이 거절·검사 뒤에 본판이 움직임 → 되돌리고 일지를 지운다", async () => {
  const t = await world();
  commit(t.work, { "main.txt": "본판\n" }, "main moved");
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  const unhook = hook(t.work, "commit-msg", "exit 1");
  same("훅이 거절", await t.trace({ member: "pay" }));
  unhook();
  same("검사 뒤에 본판이 움직임", await t.trace({ member: "pay" }, args => {
    if (args.includes("log") && args.includes("--reverse")) commit(t.work, { "late.txt": "늦음\n" }, "그사이");
  }));
  same("뒤이은 반영", await t.trace({ member: "pay" }));
});

test("git 이 도중에 실패: 합치기 전의 몇 번째 git 이 실패하든 끝나는 자리와 글이 같고 본판은 그대로다", async () => {
  const t = await world({ pmMayMerge: false });
  commit(t.work, { "main.txt": "본판\n" }, "main moved");
  // README.md 는 본판에 있는 파일이라 check-ignore 를, slot 은 본판에 빈 폴더로 있는 자리라 ls-files -o -i 를 부르게 한다.
  commit(t.wt.path, { "README.md": "# 결제\n", "slot": "a\n" }, "결제");
  mkdirSync(join(t.work, "slot"));
  await t.orch.sendUserMessage(t.project.id, { text: "본판에 넣어 주세요" });
  const lines: string[] = [];
  let count = 0;
  for (let nth = 0; ; nth++) {
    let hit = "";
    const seen = await t.trace({ member: "pay", userQuote: "본판에 넣어 주세요" }, (args, index) => {
      if (index !== nth || (args.includes("merge") && args.includes("--no-ff"))) return;
      hit = args.slice(2, 5).filter(arg => !/[0-9a-f]{40}/.test(arg)).join(" ");
      return { code: 128, stdout: "", stderr: "fatal: 시험", timedOut: false };
    });
    count++;
    lines.push(`${nth}번째 실패 [${hit}] git ${seen.filter(l => l.startsWith("git ")).length}번 → ${seen.at(-2)} / ${seen.at(-1)}`);
    if (seen.at(-1)!.includes("HEAD 움직임")) break;
    if (count > 40) throw new Error("반영되지 않는다");
  }
  // 커밋 번호는 경우마다 다시 매기므로 줄마다 따로 읽는다.
  same("git 이 도중에 실패", lines);
});

test("기준의 원격 읽기는 실패해도 견딘다. 그 밖의 읽기는 합치기 전에 몇 번째가 실패하든 본판을 바꾸지 않는다", async () => {
  // 위의 시험은 견디는 읽기에서 반영까지 가고 멈춘다. 여기서는 그것을 세지 않고 나머지를 끝까지 하나씩 실패시킨다.
  const t = await world({ pmMayMerge: false });
  commit(t.work, { "main.txt": "본판\n" }, "main moved");
  commit(t.wt.path, { "README.md": "# 결제\n", "slot": "a\n" }, "결제");
  mkdirSync(join(t.work, "slot"));
  await t.orch.sendUserMessage(t.project.id, { text: "본판에 넣어 주세요" });
  const was = head(t.work), refused = new Set<string>();
  for (let nth = 0; head(t.work) === was; nth++) {
    if (nth > 40) throw new Error("반영되지 않는다");
    let at = -1, hit = "";
    const seen = await t.trace({ member: "pay", userQuote: "본판에 넣어 주세요" }, args => {
      if (args.includes("--format=%(upstream)") || (args.includes("merge") && args.includes("--no-ff")) || ++at !== nth) return;
      hit = args[2]!;
      return { code: 128, stdout: "", stderr: "fatal: 시험", timedOut: false };
    });
    if (head(t.work) !== was) break;
    expect(seen.at(-2)).toMatch(/"code":"(merge_unknown|merge_base_not_checked_out)"/);
    expect(git(t.work, "rev-parse", "-q", "--verify", "MERGE_HEAD").code).not.toBe(0);
    expect(git(t.work, "status", "--porcelain").out).toBe("");
    refused.add(hit);
  }
  for (const read of ["rev-list", "status", "rev-parse", "diff", "symbolic-ref", "merge-tree", "check-ignore", "ls-files"]) expect([...refused]).toContain(read);
});

test("검사만 부르면 아무것도 바꾸지 않는다. 근거를 건너뛰면(반영 카드) 원문도 크기도 묻지 않는다", async () => {
  const t = await world({ pmMayMerge: false });
  const T = commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  const was = head(t.work);
  const asked = await t.inspect({ member: "pay" }, { basis: "check" });
  expect(asked.found).toMatchObject({ ok: false, code: "merge_quote_required" });
  const { found, lines } = await t.inspect({ member: "pay" }, { basis: "skip" });
  if (!found.ok) throw new Error("검사를 지나야 한다");
  expect(found.basis).toBeNull();
  expect(found.plan).toMatchObject({ kept: false, base: was, target: T, commits: 1, files: 1, changed: ["pay.ts"] });
  // 읽기 git 만 불렀고 기록·활동·알림·표시가 없다.
  expect(lines.length).toBeGreaterThan(5);
  expect(lines.filter(line => !/^git .* 읽기 잠금( literal)?( 입력 .*)?$/.test(line))).toEqual([]);
  // 일하는 중이면 부른 쪽에 알리기만 하고 스스로 표시하지 않는다.
  await t.orch.assign(t.project.id, "pay", { text: "더 손보기" }, t.lead);
  await until(() => t.runner.isBusy(t.member.id), "팀장 턴");
  const told: string[] = [];
  expect((await t.inspect({ member: "pay" }, { basis: "skip", onWorking: id => told.push(id) })).found).toMatchObject({ ok: false, code: "merge_member_working" });
  expect(told).toEqual([t.member.id]);
  expect(t.orch.worktrees.hasMergeWaiting(t.member.id)).toBe(false);
  await t.endTurn();
  ok(t.wt.path, "update-ref", "refs/remotes/origin/feature", "HEAD");
  // 0.4.0: 카드 길은 크기로 거절하지 않고 계획에 적어 카드가 밝힌다. 원문 길의 상한은 그대로다.
  expect((await t.inspect({ member: "pay" }, { basis: "skip" })).found).toMatchObject({ ok: true, plan: { commits: 1, files: 1 } });
  ok(t.wt.path, "update-ref", "-d", "refs/remotes/origin/feature");
  expect(head(t.work)).toBe(was);
  expect(git(t.work, "status", "--porcelain").out).toBe("");
  expect(t.store.getWorktree(t.wt.id)).toMatchObject({ mergeStartedAt: null, mergeTarget: null, mergedAt: null });
  // 충돌은 파일 목록과 글로 온다.
  commit(t.wt.path, { "README.md": "# 작업본\n" }, "작업본 고침");
  commit(t.work, { "README.md": "# 본판\n" }, "본판 고침");
  expect((await t.inspect({ member: "pay" }, { basis: "skip" })).found).toMatchObject({ ok: false, conflict: true, files: ["README.md"] });
});

test("반영 카드가 되는 서버에서도 반영은 같은 차례다. 근거가 없다는 글에 카드 안내가 붙고, 반영을 마친 뒤 겹침을 읽기만 한다", async () => {
  ready.mergeCards = true;
  const t = await world({ pmMayMerge: false });
  commit(t.work, { "main.txt": "본판\n" }, "main moved");
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제 붙임");
  const HINT = ". 받은 답이 없으면 ask 대신 team_merge(ask: true, summary)로 반영 카드를 올립니다";
  const asked = await t.trace({ member: "pay" });
  expect(asked.some(line => line.includes(HINT))).toBe(true);
  expect(asked.map(line => line.replace(HINT, ""))).toEqual(golden["원문 없음"]!);
  await t.orch.sendUserMessage(t.project.id, { text: "결제 붙인 것 본판에 반영해 주세요" });
  const lines = await t.trace({ member: "pay", userQuote: "결제 붙인 것 본판에 반영해 주세요" }), before = golden["원문으로 반영"]!;
  // 겹침은 잠금을 푼 뒤 뒤에서 잰다. 그 읽기가 답보다 먼저 적힐 수 있다.
  const open = lines.findLastIndex(line => line.startsWith("잠금 풀림")) + 1, late = (line: string) => /^git .* 읽기 잠금 없음( literal)?$/.test(line) && !before.includes(line);
  expect(lines.filter((line, i) => i < open || !late(line))).toEqual(before);
});
