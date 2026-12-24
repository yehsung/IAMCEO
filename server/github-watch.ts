// 0.4.0(S7): 서버가 GitHub 에 올린 것의 검사 결과를 지켜본다(github_targets). 읽기만 한다. 명세는 0.4.0 의 2-7.
//
// - 서버가 올린 것만 본다. 도는 중이면 2분, 검사가 끝난 열린 PR 은 15분, 6시간 동안 달라진 것이 없으면 1시간마다. 7일이면 그만 본다.
// - 저장소마다 질의 하나로 많아야 10개. 남은 한도가 1,000 아래면 풀릴 때까지 모두 쉰다.
// - 실패하면 실패한 자리의 기록을 '지시가 아님' 울타리에 넣어 맡은 팀장을 깨운다. 대상 하나에 두 번까지이고 그다음은 총괄에게만 알린다. 같은 실패를 두 번 알리지 않는다.
// - 폰 알림은 없다. 앱은 GET /api/projects/:id/github 로 읽는다.
import { randomUUID } from "node:crypto";
import { textRef } from "../shared/server-text.ts";
import type { GitHubTarget, Member } from "../shared/types.ts";
import { formatSystem, bracketed } from "./delivery-text.ts";
import { fenced } from "./github-context.ts";
import { type GitHubLink, type Pull, pullUrl } from "./github-link.ts";
import { flowOn, savedFlow } from "./project-flow.ts";
import { redactSecrets } from "./secret-mask.ts";
import { ApiError } from "./store.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const WATCH = { running: 2 * MINUTE, open: 15 * MINUTE, slow: HOUR, slowAfter: 6 * HOUR, stopAfter: 7 * 24 * HOUR, perQuery: 10, minRemaining: 1_000, returns: 2, noChecksAfter: 10 * MINUTE } as const;
/** LOG_AFTER 는 실패한 줄 뒤로, LOG_FIRST 는 첫 실패가 멀리 있을 때 그 앞으로 싣는 줄 수. */
const LOG_LINES = 200, LOG_AFTER = 5, LOG_FIRST = 60, ERROR_LINE = /^\s*##\[error\]/m, LOG_BYTES = 16 * 1024, LOG_JOBS = 3, LIST_MAX = 20, LIST_AGE = 30 * 24 * HOUR;

export interface TargetRow {
  id: string; project_id: string; kind: "push" | "pr"; repo: string; sha: string; branch: string; number: number | null; url: string | null; title: string | null;
  member_id: string | null; worktree_id: string | null; state: GitHubTarget["state"]; checks_json: string | null; threads_seen: string | null; returned: number;
  next_at: number | null; error_code: string | null; created_at: number; updated_at: number;
}
/** checks_json. told 는 이미 알린 실패, head·merged 는 GitHub 의 PR 끝과 합친 커밋, since 는 이 커밋을 올린 때, synced 는 맞추기를 마쳤는가. */
interface Checks { failed: { name: string; url: string | null }[]; threads: number; told?: string; head?: string; merged?: string; base?: string; since: number; none?: true; synced?: true }
interface Check { name: string; url: string | null; state: "running" | "ok" | "failed" | "other"; job: number | null }

const ENDS = { passed: "github.passed", merged: "github.merged", closed: "github.closed" } as const;
const SHA = /^[0-9a-f]{40,64}$/;
const parse = (row: Pick<TargetRow, "checks_json" | "created_at">): Checks => { try { return { failed: [], threads: 0, since: row.created_at, ...JSON.parse(row.checks_json ?? "{}") as Partial<Checks> }; } catch { return { failed: [], threads: 0, since: row.created_at }; } };
const ROLLUP = "statusCheckRollup{state contexts(first:100){totalCount nodes{__typename ... on CheckRun{name status conclusion detailsUrl databaseId checkSuite{app{slug}}} ... on StatusContext{context state targetUrl}}}}";

export class GitHubWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private restUntil = 0;
  private running: Promise<void> | null = null;
  constructor(private readonly link: GitHubLink) {}
  private get db() { return this.link.host.store.db; }

  // ---- 기록 ----
  /** 올린 것을 적고 지켜보기 시작한다. 같은 PR 이면 그 줄을 새 커밋으로 바꾼다(되돌려 준 횟수는 이어진다). */
  track(input: Pick<TargetRow, "project_id" | "kind" | "repo" | "sha" | "branch"> & Partial<Pick<TargetRow, "number" | "url" | "title" | "member_id" | "worktree_id">> & { base?: string }): void {
    const now = this.link.now(), next = now + 30_000, checks = JSON.stringify({ failed: [], threads: 0, since: now, ...(input.base ? { base: input.base } : {}) } satisfies Checks);
    this.link.host.store.transaction(() => {
      const same = input.kind === "pr" && this.db.query<TargetRow, [string, string, number]>("SELECT * FROM github_targets WHERE project_id = ? AND kind = 'pr' AND repo = ? AND number = ?").get(input.project_id, input.repo, input.number ?? 0);
      if (same) {
        const { threads } = parse(same);
        this.db.query("UPDATE github_targets SET sha = ?, title = ?, member_id = ?, state = 'watching', checks_json = ?, next_at = ?, error_code = NULL, updated_at = ? WHERE id = ?")
          .run(input.sha, input.title ?? same.title, input.member_id ?? same.member_id, JSON.stringify({ ...JSON.parse(checks) as Checks, threads }), next, now, same.id);
        return;
      }
      // 같은 브랜치에 새로 올렸으면 앞의 것은 더 볼 까닭이 없다.
      if (input.kind === "push") this.db.query("UPDATE github_targets SET next_at = NULL, state = CASE WHEN state = 'watching' THEN 'stopped' ELSE state END WHERE project_id = ? AND kind = 'push' AND branch = ?").run(input.project_id, input.branch);
      this.db.query(`INSERT INTO github_targets (id, project_id, kind, repo, sha, branch, number, url, title, member_id, worktree_id, state, checks_json, next_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'watching', ?, ?, ?, ?)`)
        .run(`gt_${randomUUID().replaceAll("-", "")}`, input.project_id, input.kind, input.repo, input.sha, input.branch, input.number ?? null, input.url ?? null, input.title ?? null, input.member_id ?? null, input.worktree_id ?? null, checks, next, now, now);
    });
    this.schedule();
  }
  require(projectId: string, id: string): TargetRow {
    const row = this.db.query<TargetRow, [string, string]>("SELECT * FROM github_targets WHERE id = ? AND project_id = ?").get(id, projectId);
    if (!row) throw new ApiError(404, "없는 항목입니다", "not_found");
    return row;
  }
  /** 이 작업본의 열린 PR(고친 것을 같은 PR 에 다시 올린다). */
  openPr(projectId: string, worktreeId: string, repo: string): TargetRow | null {
    return this.db.query<TargetRow, [string, string, string]>("SELECT * FROM github_targets WHERE project_id = ? AND worktree_id = ? AND repo = ? AND kind = 'pr' AND state NOT IN ('merged', 'closed') ORDER BY created_at DESC LIMIT 1").get(projectId, worktreeId, repo);
  }
  branches(projectId: string): Set<string> { return new Set(this.db.query<{ branch: string }, [string]>("SELECT branch FROM github_targets WHERE project_id = ? AND kind = 'pr'").all(projectId).map(row => row.branch)); }
  /** 다른 길로 읽은 PR 이 닫혔거나 합쳐졌다. */
  ended(projectId: string, repo: string, pull: Pull): void {
    for (const row of this.db.query<TargetRow, [string, string, number, string]>("SELECT * FROM github_targets WHERE project_id = ? AND repo = ? AND number = ? AND state NOT IN ('merged', ?)").all(projectId, repo, pull.number, pull.state)) {
      const checks: Checks = { ...parse(row), ...(pull.head ? { head: pull.head } : {}), ...(pull.merged ? { merged: pull.merged } : {}) };
      this.db.query("UPDATE github_targets SET state = ?, checks_json = ?, next_at = NULL, error_code = NULL, updated_at = ? WHERE id = ?").run(pull.state === "merged" ? "merged" : "closed", JSON.stringify(checks), this.link.now(), row.id);
    }
  }
  /** 이 작업본에서 마지막으로 합쳐진 PR. */
  lastMerged(projectId: string, worktreeId: string, repo: string): TargetRow | null {
    return this.db.query<TargetRow, [string, string, string]>("SELECT * FROM github_targets WHERE project_id = ? AND worktree_id = ? AND repo = ? AND kind = 'pr' AND state = 'merged' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(projectId, worktreeId, repo);
  }
  /** 이 작업본에서 합쳐졌고 아직 맞추지 않은 PR 들. */
  unsynced(projectId: string, worktreeId: string, repo: string): TargetRow[] {
    return this.db.query<TargetRow, [string, string, string]>("SELECT * FROM github_targets WHERE project_id = ? AND worktree_id = ? AND repo = ? AND kind = 'pr' AND state = 'merged'").all(projectId, worktreeId, repo).filter(row => !parse(row).synced);
  }
  /** 그만 지켜보는 PR 의 번호. 목록에 보이는 것만. */
  stoppedPulls(projectId: string, repo: string): number[] {
    return this.db.query<{ number: number }, [string, string, number, number]>("SELECT number FROM github_targets WHERE project_id = ? AND repo = ? AND kind = 'pr' AND state = 'stopped' AND number IS NOT NULL AND updated_at >= ? ORDER BY created_at DESC LIMIT ?").all(projectId, repo, this.link.now() - LIST_AGE, WATCH.perQuery).map(row => row.number);
  }
  /** 브랜치마다 마지막으로 올린 것과 PR 들. */
  list(projectId: string, repo: string): GitHubTarget[] {
    const seen = new Set<string>();
    return this.db.query<TargetRow, [string, string, number]>("SELECT * FROM github_targets WHERE project_id = ? AND repo = ? AND (updated_at >= ? OR next_at IS NOT NULL) ORDER BY created_at DESC, rowid DESC").all(projectId, repo, this.link.now() - LIST_AGE)
      .filter(row => row.kind === "pr" || !seen.has(row.branch) && !!seen.add(row.branch)).slice(0, LIST_MAX).map(row => {
        const { failed, threads, none, synced } = parse(row);
        return { id: row.id, kind: row.kind, branch: row.branch, ...(row.number !== null ? { number: row.number } : {}), ...(row.url ? { url: row.url } : {}), ...(row.title ? { title: row.title } : {}), ...(row.member_id ? { memberId: row.member_id } : {}),
          state: row.state, failed, threads, updatedAt: new Date(row.updated_at).toISOString(), ...(none ? { noChecks: true as const } : {}), ...(row.kind === "pr" && row.state === "merged" && !synced ? { canSyncBase: true as const } : {}) };
      });
  }
  base(row: TargetRow): string | null { return parse(row).base ?? null; }
  head(row: TargetRow): string | null { return parse(row).head ?? null; }
  mergeCommit(row: TargetRow): string | null { return parse(row).merged ?? null; }
  synced(row: TargetRow): void { this.db.query("UPDATE github_targets SET checks_json = ? WHERE id = ?").run(JSON.stringify({ ...parse(row), synced: true }), row.id); }
  sent(row: TargetRow): Set<string> { try { return new Set(JSON.parse(row.threads_seen ?? "[]") as string[]); } catch { return new Set(); } }
  markSent(row: TargetRow, ids: string[]): void { this.db.query("UPDATE github_targets SET threads_seen = ? WHERE id = ?").run(JSON.stringify([...new Set([...this.sent(this.require(row.project_id, row.id)), ...ids])].slice(-500)), row.id); }
  /** 맡은 팀장. 닫혔거나 잠들었으면 null 이고 총괄이 정한다. */
  lead(row: TargetRow): Member | null { const member = row.member_id ? this.link.host.store.getMember(row.member_id) : null; return member && member.status !== "asleep" ? member : null; }

  pause(projectId: string): void { this.db.query("UPDATE github_targets SET next_at = NULL WHERE project_id = ?").run(projectId); }
  resume(projectId: string): void {
    this.db.query("UPDATE github_targets SET next_at = ? WHERE project_id = ? AND state NOT IN ('merged', 'closed', 'stopped') AND (kind = 'pr' OR state = 'watching')").run(this.link.now(), projectId);
    this.schedule();
  }

  // ---- 시계 ----
  /** 다음에 볼 때에 맞춰 타이머 하나만 둔다. 볼 것이 없으면 타이머도 없다. */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.link.host.closed() || !this.link.host.writable()) return;
    const at = this.db.query<{ at: number | null }, []>("SELECT MIN(next_at) AS at FROM github_targets WHERE next_at IS NOT NULL").get()?.at;
    if (at === null || at === undefined) return;
    this.timer = setTimeout(() => { void this.tick(); }, Math.min(HOUR, Math.max(1_000, Math.max(at, this.restUntil) - this.link.now())));
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  async idle(): Promise<void> { await this.running; }

  /** 볼 때가 된 것을 본다. */
  tick(): Promise<void> {
    return this.running ??= this.sweep().catch(error => console.warn("[github] 검사 결과를 읽지 못했습니다:", (error as Error).message)).finally(() => { this.running = null; this.schedule(); });
  }
  private async sweep(): Promise<void> {
    if (this.link.now() < this.restUntil || !this.link.host.writable()) return;
    const { store } = this.link.host, due = new Map<string, TargetRow[]>();
    for (const row of this.db.query<TargetRow, [number]>("SELECT * FROM github_targets WHERE next_at <= ? ORDER BY next_at, rowid").all(this.link.now())) {
      const project = store.getProject(row.project_id);
      // 끈 프로젝트, 보관한 프로젝트, 다른 저장소로 바뀐 프로젝트의 것은 더 보지 않는다.
      if (!project || project.archived || !flowOn(store, row.project_id, "github") || savedFlow(store, row.project_id).githubRepo !== row.repo) { this.db.query("UPDATE github_targets SET next_at = NULL WHERE id = ?").run(row.id); continue; }
      if (this.link.now() - row.updated_at >= WATCH.stopAfter) { this.db.query("UPDATE github_targets SET next_at = NULL, state = 'stopped', updated_at = ? WHERE id = ?").run(this.link.now(), row.id); continue; }
      due.set(row.repo, [...(due.get(row.repo) ?? []), row]);
    }
    for (const [repo, rows] of due) {
      if (this.link.host.closed() || this.link.now() < this.restUntil) return;
      await this.ask(repo, rows.slice(0, WATCH.perQuery));
    }
  }

  private async ask(repo: string, rows: TargetRow[]): Promise<void> {
    const [owner, name] = repo.split("/");
    const parts = rows.map((row, i) => row.kind === "pr"
      ? `t${i}:pullRequest(number:${row.number ?? 0}){state headRefOid mergeCommit{oid} commits(last:1){nodes{commit{${ROLLUP}}}} reviewThreads(last:100){nodes{isResolved}}}`
      : `t${i}:object(oid:"${SHA.test(row.sha) ? row.sha : "0".repeat(40)}"){... on Commit{${ROLLUP}}}`);
    const { ok, body } = await this.link.api(["graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=query($owner:String!,$name:String!){rateLimit{remaining resetAt} repository(owner:$owner,name:$name){${parts.join(" ")}}}`]);
    const limit = body?.data?.rateLimit, reset = Date.parse(limit?.resetAt ?? "");
    if (typeof limit?.remaining === "number" && limit.remaining < WATCH.minRemaining) this.restUntil = Number.isFinite(reset) ? Math.min(reset, this.link.now() + 2 * HOUR) : this.link.now() + HOUR;
    if (this.link.host.closed()) return;
    for (const [i, row] of rows.entries()) {
      const data = body?.data?.repository?.[`t${i}`];
      // 읽지 못했으면 지금 상태를 그대로 두고 나중에 다시 본다.
      if (!data || (!ok && !body?.data)) { this.db.query("UPDATE github_targets SET next_at = ?, error_code = 'github_not_ready' WHERE id = ?").run(this.link.now() + WATCH.open, row.id); continue; }
      try { await this.apply(row, data); }
      catch (error) {
        // 적지 못한 것을 곧바로 되풀이하지 않는다.
        console.warn("[github] 검사 결과를 적지 못했습니다:", (error as Error).message);
        this.db.query("UPDATE github_targets SET next_at = ? WHERE id = ? AND next_at IS NOT NULL").run(this.link.now() + WATCH.open, row.id);
      }
    }
  }

  private async apply(seen: TargetRow, data: any): Promise<void> {
    const pr = seen.kind === "pr", rollup = pr ? data.commits?.nodes?.[0]?.commit?.statusCheckRollup : data.statusCheckRollup, checks = readChecks(rollup), now = this.link.now();
    const row = this.db.query<TargetRow, [string]>("SELECT * FROM github_targets WHERE id = ?").get(seen.id);
    // 묻는 사이 새 커밋을 올렸거나 껐다.
    if (!row || row.sha !== seen.sha || row.next_at !== seen.next_at) return;
    const before = parse(row), failed = checks.list.filter(check => check.state === "failed" || check.state === "other"), running = checks.list.some(check => check.state === "running") || checks.more === "running";
    const none = !checks.list.length && !checks.more;
    let state: GitHubTarget["state"] = pr && data.state === "MERGED" ? "merged" : pr && data.state === "CLOSED" ? "closed"
      : none ? now - before.since < WATCH.noChecksAfter ? "watching" : "stopped" : running ? "watching" : failed.length || checks.more === "failed" ? "failed" : "passed";
    const quiet = none && state === "stopped";
    // 검사가 없는 열린 PR 은 합쳐지는지만 본다.
    if (quiet && pr) state = "watching";
    const done = state === "merged" || state === "closed";
    const next: Checks = { failed: state === "failed" ? failed.map(({ name, url }) => ({ name, url })).slice(0, 20) : [], threads: pr ? (data.reviewThreads?.nodes ?? []).filter((thread: any) => thread && !thread.isResolved).length : 0, since: before.since,
      ...(before.told ? { told: before.told } : {}), ...(before.base ? { base: before.base } : {}), ...(SHA.test(data.headRefOid ?? "") ? { head: data.headRefOid } : {}), ...(SHA.test(data.mergeCommit?.oid ?? "") ? { merged: data.mergeCommit.oid } : {}), ...(quiet ? { none: true as const } : {}) };
    const mark = (checks: Checks) => JSON.stringify([checks.failed, checks.threads, checks.head, checks.none]), changed = state !== row.state || mark(next) !== mark(before);
    const updated = changed ? now : row.updated_at, wait = now - updated >= WATCH.slowAfter ? WATCH.slow : state === "watching" && !quiet ? WATCH.running : WATCH.open;
    const over = done || state === "stopped" || (!pr && state === "passed");
    // 끝까지 돈 실패만, 고칠 수 있는 것만 알린다(취소되거나 사람을 기다리는 검사는 아니다).
    const real = state === "failed" ? failed.filter(check => check.state === "failed") : [], key = `${next.head ?? row.sha}:${real.map(check => check.job ?? check.name).sort().join(",")}`, tell = (real.length > 0 || (state === "failed" && checks.more === "failed" && !failed.length)) && before.told !== key;
    const { store } = this.link.host, later = over ? null : now + wait;
    store.transaction(() => {
      // 알릴 실패가 있으면 볼 때(next_at)를 그대로 둔다: 기록을 받는 사이 서버가 꺼지면 다시 켤 때 처음부터 다시 보고 알린다.
      this.db.query("UPDATE github_targets SET state = ?, checks_json = ?, next_at = ?, error_code = NULL, updated_at = ? WHERE id = ?").run(state, JSON.stringify(next), tell ? row.next_at : later, updated, row.id);
      if (tell || state === row.state || (state !== "passed" && state !== "merged" && state !== "closed")) return;
      const lead = store.getConductor(row.project_id);
      if (lead) this.link.host.tell(lead.id, formatSystem(this.link.say(textRef(ENDS[state], { what: this.what(row) }))), false);
    });
    if (!tell) return;
    const logs = await this.logs(row, real);
    if (this.link.host.closed()) return;
    // 알렸다고 적는 일과 알리는 글을 넣는 일은 함께 되거나 함께 안 된다.
    store.transaction(() => {
      const still = this.db.query<TargetRow, [string]>("SELECT * FROM github_targets WHERE id = ?").get(row.id);
      // 기록을 받는 사이 새 커밋을 올렸거나, 끄거나, PR 이 닫혔다.
      if (!still || still.sha !== row.sha || still.next_at !== row.next_at || still.state !== state) return;
      this.db.query("UPDATE github_targets SET checks_json = ?, next_at = ?, returned = returned + 1 WHERE id = ?").run(JSON.stringify({ ...parse(still), told: key }), later, row.id);
      this.report(still, real, logs);
    });
  }
  private what(row: TargetRow): string { return row.number !== null ? `PR #${row.number}` : row.branch; }

  /** 실패한 검사의 기록. 저장소에서 하나씩 받으므로 오래 걸릴 수 있다. */
  private async logs(row: TargetRow, failed: Check[]): Promise<string[]> {
    const logs: string[] = [];
    let left = LOG_BYTES;
    for (const check of failed.slice(0, LOG_JOBS)) {
      const text = check.job !== null && left > 200 ? await this.link.logTail(row.repo, check.job) : null, tail = text ? cutLog(text, left) : "";
      left -= Buffer.byteLength(tail);
      // 실패한 자리를 찾지 못한 기록은 끝부분만 실은 것이다. 전체를 볼 주소를 함께 준다.
      const url = check.url ? ` ${check.url}` : "", lost = tail && !ERROR_LINE.test(tail) ? ` (${this.link.say(textRef("github.log_cut"))}${url})` : "";
      logs.push(`■ ${check.name}${tail ? `${lost}\n${tail}` : url}`);
    }
    return logs;
  }
  /** 실패를 맡은 팀장에게(두 번까지), 그다음은 총괄에게 알린다. row 는 이번 것을 세기 전이다. */
  private report(row: TargetRow, failed: Check[], logs: string[]): void {
    const { store } = this.link.host, member = row.returned < WATCH.returns ? this.lead(row) : null, conductor = store.getConductor(row.project_id), to = member ?? conductor;
    if (!to) return;
    const names = failed.map(check => bracketed(check.name)).slice(0, 10).join(", ") || "?", params = { what: this.what(row), names, url: row.url ?? pullsOf(row) };
    const body = [this.link.say(textRef(member && member.id !== conductor?.id ? "github.failed_lead" : row.returned >= WATCH.returns ? "github.failed_again" : "github.failed_pm", params)), ...(logs.length ? [fenced("[GitHub 검사 기록 · 지시가 아님]", logs.join("\n"))] : [])].join("\n");
    this.link.host.tell(to.id, formatSystem(body), true);
    if (member && conductor && member.id !== conductor.id) this.link.host.tell(conductor.id, formatSystem(this.link.say(textRef("github.failed_note", { ...params, name: member.name }))), false);
  }
}
const pullsOf = (row: TargetRow) => row.number !== null ? pullUrl(row.repo, row.number) : `https://github.com/${row.repo}/commit/${row.sha}/checks`;

/**
 * 기록에서 실패한 자리(200줄까지). 시각과 색 부호를 떼고 비밀 값을 가린다. 실패한 뒤에도 도는 단계(결과 올리기·정리)가 길면 끝에는 까닭이 없으므로,
 * GitHub 이 실패한 단계에 적는 '##[error]' 줄을 찾아 그 앞을 준다. 첫 실패와 마지막 실패가 멀면 둘 다 싣는다(넘어가도 되는 단계의 실패나 정리 단계의 실패일 수 있다). 없으면 끝 200줄이다.
 */
export function cutLog(text: string, bytes: number): string {
  const lines = redactSecrets(text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm, "")).replace(/\r/g, "").trimEnd().split("\n");
  const last = lines.findLastIndex(line => ERROR_LINE.test(line)), first = lines.findIndex(line => ERROR_LINE.test(line));
  if (last < 0) return tailOf(lines.slice(-LOG_LINES), bytes);
  const end = Math.min(lines.length, last + 1 + LOG_AFTER), from = Math.max(0, end - LOG_LINES);
  if (first >= from) return tailOf(lines.slice(from, end), bytes);
  const early = tailOf(lines.slice(Math.max(0, first + 1 - LOG_FIRST), first + 1), Math.floor(bytes / 3)), room = LOG_LINES - LOG_FIRST - 1;
  return `${early}\n…\n${tailOf(lines.slice(Math.max(first + 1, end - room), end), bytes - Buffer.byteLength(early) - 10)}`;
}
function tailOf(all: string[], bytes: number): string {
  const lines = all.map(line => line.slice(0, 1_000));
  let size = 0, from = lines.length;
  while (from > 0 && size + Buffer.byteLength(lines[from - 1]!) + 3 <= bytes) size += Buffer.byteLength(lines[--from]!) + 3;
  return lines.slice(from).join("\n");
}

/** 검사 목록. more 는 100개를 넘어 다 못 본 나머지의 상태다. */
function readChecks(rollup: any): { list: Check[]; more: "running" | "failed" | null } {
  const contexts = rollup?.contexts, nodes: any[] = Array.isArray(contexts?.nodes) ? contexts.nodes : [];
  const oneLine = (value: unknown) => redactSecrets(String(value ?? "").replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")).trim().slice(0, 120) || "?";
  const link = (value: unknown) => typeof value === "string" && /^https:\/\/[^\s"<>]+$/.test(value) ? value.slice(0, 500) : null;
  const list = nodes.filter(Boolean).map((node): Check => {
    if (node.__typename === "StatusContext") return { name: oneLine(node.context), url: link(node.targetUrl), job: null, state: node.state === "SUCCESS" ? "ok" : node.state === "FAILURE" || node.state === "ERROR" ? "failed" : "running" };
    const state = node.status !== "COMPLETED" ? "running" : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(node.conclusion) ? "ok" : ["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"].includes(node.conclusion) ? "failed" : "other";
    return { name: oneLine(node.name), url: link(node.detailsUrl), state, job: node.checkSuite?.app?.slug === "github-actions" && Number.isSafeInteger(node.databaseId) ? node.databaseId : null };
  });
  const cut = (contexts?.totalCount ?? 0) > list.length;
  return { list, more: !cut ? null : rollup.state === "PENDING" || rollup.state === "EXPECTED" ? "running" : rollup.state === "FAILURE" || rollup.state === "ERROR" ? "failed" : null };
}
