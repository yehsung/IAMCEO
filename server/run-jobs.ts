// 0.5.0: 맡긴 일. 팀장이 run 에 job 을 주면 서버가 차례(build-lane.ts)를 받아 끝나는 명령을 돌리고, 끝나면 그 팀장을 한 번 깨운다. 띄우고 끄는 것은 runs.ts 가 한다.
//
// 지키는 것
// - 기다리는 동안에는 프로세스가 없다. 줄에 선 사실은 member_runs 의 줄(job 칸이 있고 started_at 이 비었다)에 있어 서버가 다시 떠도 처음 맡긴 때로 다시 선다.
// - 끝나는 길은 settle 하나다: 정상·실패·띄우기 실패·재부팅·서버가 꺼진 사이 끝남·오래 기다림·끔·취소. 자리를 풀고, 기록을 적고, 한 번만 알린다.
// - 다른 프로젝트의 일은 이름도 명령도 답에 적지 않는다.
// - 맡긴 일이 남은 팀장은 '뒤 작업이 도는 팀장'으로 다룬다(orchestrator.ts workingBehind·folderBusy, flows/secretary.ts haltRequestWork).
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Member, RunToolArgs } from "../shared/types.ts";
import { buildOnly } from "./build-detect.ts";
import { buildLane, type LaneFacts } from "./build-lane.ts";
import { formatSystem } from "./delivery-text.ts";
import { heldRunLine } from "./flows/request-hold.ts";
import { LANE, LANE_WHY } from "./lane-rules.ts";
import { jobTurnOf, linkMacJobWake, recordMacJob, typicalMs } from "./mac-jobs.ts";
import { buildQueueOn } from "./project-flow.ts";
import { shellQuote } from "./runner/bun-script.ts";
import type { Store } from "./store.ts";
import { WorktreeGit } from "./worktrees.ts";

export type JobKind = NonNullable<RunToolArgs["job"]>;
export const JOB_LIMITS = {
  /** 팀장 한 명이 함께 맡겨 둘 수 있는 수. 켜 둔 프로그램과 따로 센다. */
  member: 3,
  /** 이만큼 차례가 오지 않으면 돌리지 않고 알린다. */
  waitMs: 6 * 3_600_000,
  /** 이만큼 넘게 돌고(보통 시간을 알면 그 두 배도) silentMs 동안 기록이 없으면 멈춘 것일 수 있다고 한 번 깨운다. 서버가 끄지는 않는다. */
  slowMs: 60 * 60_000, silentMs: 30 * 60_000,
  /** 살피기가 이만큼 끊겼으면 Mac 이 잔 것이다. 그동안은 기다린 시간으로 세지 않는다. */
  sleptMs: 5 * 60_000,
  /** 기다릴 시간이 다 됐을 때 이미 끝난 일이면, 알릴 글이 만들어질 때까지 더 기다리는 최대 시간(지문을 재는 상한보다 길다). */
  endMs: 10_000,
  /** 깨우는 글에 싣는 기록의 끝 줄 수. */
  tail: 10,
} as const;

/** member_runs.job_json. 끝난 뒤에도 다음에 같은 이름을 맡길 때까지 남는다. */
export interface JobNote {
  askedAt: number;
  /** 맡긴 턴의 실행. 깨우는 글을 이 실행에 이어 완료 보고가 처음 요청에 붙게 한다. */
  turn: string | null;
  owner: boolean;
  /** 시작할 때의 커밋과 바뀐 파일의 지문. */
  mark?: string | null;
  /** 빌드만 하는 명령이라 혼자 돌리지 않는다. */
  plain?: boolean;
  /** 도는 사이 서버가 다시 떴다. 그동안 다른 일이 함께 돌았는지 모른다. */
  gap?: boolean;
  /** 멈춘 것일 수 있다고 알린 글. */
  quiet?: string;
  /** 끝난 것을 알렸다(또는 알릴 것이 없다). */
  told?: boolean;
}
export interface JobRow { id: string; project_id: string; member_id: string | null; name: string; command: string; cwd: string; job: string | null; job_json: string | null; state: string; started_at: number | null; exit_code: number | null }
/** 끝난 까닭. exited: 스스로 끝남, failed: 띄우지 못함(까닭을 알면 reason), lost: 서버가 꺼진 사이 끝나 결과를 모름, stopped: 껐다(누가·왜는 why). */
export type JobEnd = { how: "exited"; code: number | null } | { how: "failed"; reason?: string } | { how: "lost"; reboot: boolean } | { how: "stopped"; why: "member" | "owner" | "cancelled" | "interrupted" | "gave_up" | "closed" };

export interface JobHost {
  store: Store;
  home: string;
  now(): number;
  closed(): boolean;
  rows(sql: string, ...params: (string | number)[]): JobRow[];
  note(id: string, note: JobNote): void;
  /** 차례가 됐다. 띄운다. */
  launch(id: string): void;
  tail(id: string, lines: number): string;
  /** 깨울 글을 넣었다. */
  wake(memberId: string): void;
  git?: Pick<WorktreeGit, "run">;
}

interface Holder { text: string | null; ending: boolean; done: () => void }
const minutes = (ms: number): string => ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}초` : `${Math.round(ms / 60_000)}분`;
export const jobNote = (row: Pick<JobRow, "job_json">): JobNote | null => { try { return row.job_json ? JSON.parse(row.job_json) as JobNote : null; } catch { return null; } };
export const jobQueued = (row: Pick<JobRow, "job" | "state" | "started_at">): boolean => !!row.job && row.state === "starting" && row.started_at === null;

export class RunJobs {
  private readonly tickets = new Map<string, string>();
  /** run 도구가 끝나기를 기다리고 있다. 그 사이 끝나면 깨우지 않고 이 답으로 준다. */
  private readonly holders = new Map<string, Holder>();
  private readonly git: Pick<WorktreeGit, "run">;
  private lookedAt: number;
  /** 마지막으로 깬 때(또는 서버가 뜬 때). */
  private wokeAt: number;

  constructor(private readonly host: JobHost) { this.git = host.git ?? new WorktreeGit(); this.lookedAt = this.wokeAt = host.now(); }

  // ---- 맡기기 ----
  /** 새로 맡긴 줄의 메모. */
  newNote(member: Member, kind: JobKind, command: string, cwd: string): { kind: JobKind; note: JobNote } {
    const plain = kind === "alone" && buildOnly(command, { cwd }), turn = this.host.store.listPendingExecutions().filter(run => run.memberId === member.id).at(-1)?.runId ?? null;
    return { kind: plain ? "heavy" : kind, note: { askedAt: this.host.now(), turn, owner: this.ownerTurn(turn), ...(plain ? { plain } : {}) } };
  }
  private ownerTurn(turn: string | null): boolean {
    const run = turn ? this.host.store.getExecutionJournal(turn) : null;
    return !!run?.deliveryIds.some(id => { const delivery = this.host.store.getDelivery(id); return delivery?.kind === "user_message" || !!delivery?.urgent; });
  }
  /** 줄에 선다. 줄이 없는 서버면 바로 띄운다. startedAt 은 서버가 다시 떠서 되찾은 도는 일이다. */
  enter(row: JobRow, startedAt: number | null = null): void {
    const note = jobNote(row), lane = buildLane(this.host.store);
    if (!row.member_id || !lane) { if (startedAt === null) this.host.launch(row.id); return; }
    this.tickets.set(row.id, lane.enterJob({ memberId: row.member_id, label: row.name, kind: row.job === "alone" ? "alone" : "heavy", command: row.command, since: note?.askedAt ?? this.host.now(), owner: note?.owner ?? false, startedAt, onGrant: () => this.host.launch(row.id) }));
  }
  /** 서버가 다시 떠서 되찾은 도는 일. 정말 살아 있는지 알기 전에 먼저 자리를 쥔다: 그 사이 다른 일이 빈 줄로 보고 시작하지 않게 한다. */
  readopt(row: JobRow): void {
    const note = jobNote(row);
    if (note) { row.job_json = JSON.stringify({ ...note, gap: true } satisfies JobNote); this.host.note(row.id, { ...note, gap: true }); }
    this.enter(row, row.started_at ?? this.host.now());
  }
  /** 되찾아 보니 끝나 있었다. */
  abandon(id: string): void { const ticket = this.tickets.get(id); this.tickets.delete(id); if (ticket) buildLane(this.host.store)?.abandonJob(ticket); }
  /** 띄우는 셸의 앞줄. 종료 코드를 파일에도 적어 서버가 꺼진 사이 끝난 것도 안다. 재는 일의 우선순위는 낮추지 않는다. */
  prefix(row: JobRow): string {
    rmSync(this.exitPath(row.id), { force: true });
    return `${row.job === "alone" ? "" : "renice -n 10 -p $$ >/dev/null 2>&1\n"}trap ${shellQuote(`iamceo_rc=$?; echo $iamceo_rc > ${shellQuote(this.exitPath(row.id))}`)} EXIT\n`;
  }
  async started(row: JobRow): Promise<void> {
    const asked = jobNote(row)?.askedAt, mark = await this.mark(row.cwd), now = this.host.closed() ? undefined : this.host.rows("SELECT * FROM member_runs WHERE id = ?", row.id)[0], note = now && jobNote(now);
    if (note && note.askedAt === asked && now.state === "running") this.host.note(row.id, { ...note, mark });
  }
  exitCode(id: string): number | null { try { const text = readFileSync(this.exitPath(id), "utf8").trim(); return /^\d{1,3}$/.test(text) ? Number(text) : null; } catch { return null; } }
  exitPath(id: string): string { return join(this.host.home, "runs", `${id}.exit`); }

  /** 그 폴더의 커밋과, 바뀐 파일의 이름·크기·고친 때. git 폴더가 아니거나 읽지 못하면 null. */
  private async mark(cwd: string): Promise<string | null> {
    try {
      const [head, status] = await Promise.all([this.git.run(cwd, ["rev-parse", "HEAD"], { timeoutMs: 3_000 }), this.git.run(cwd, ["status", "--porcelain=v1", "-z"], { timeoutMs: 5_000 })]);
      if (status.code !== 0) return null;
      const top = (await this.git.run(cwd, ["rev-parse", "--show-toplevel"], { timeoutMs: 3_000 })).stdout.trim() || cwd;
      const files = status.stdout.split("\0").filter(Boolean).slice(0, 2_000).map(line => { try { const st = lstatSync(join(top, line.slice(3))); return st.isDirectory() ? line : `${line} ${st.size} ${Math.floor(st.mtimeMs)}`; } catch { return line; } });
      return createHash("sha256").update(JSON.stringify([head.stdout.trim(), files])).digest("hex").slice(0, 32);
    } catch { return null; }
  }

  // ---- 기다리는 답 ----
  /** 맡기기 전에 부른다. 돌려준 것을 기다리면, 그 안에 끝난 일의 결과를 준다. 아니면 null 이고 그 뒤에는 깨워서 알린다. */
  hold(id: string): (ms: number, signal?: AbortSignal) => Promise<string | null> {
    let ended = () => {};
    const end = new Promise<void>(done => { ended = done; }), holder: Holder = { text: null, ending: false, done: () => ended() };
    this.holders.set(id, holder);
    return async (ms, signal) => {
      const aborted = new Promise<void>(done => { signal?.addEventListener("abort", () => done(), { once: true }); });
      const within = async (limit: number) => { let timer: ReturnType<typeof setTimeout> | undefined; await Promise.race([end, aborted, new Promise<void>(done => { timer = setTimeout(done, limit); })]); clearTimeout(timer); };
      if (!signal?.aborted) await within(ms);
      // 이미 끝나 글만 남았으면 그 글로 답한다. 여기서 돌아가면 곧바로 깨우느라 턴이 하나 더 든다.
      if (holder.ending && holder.text === null && !signal?.aborted) await within(JOB_LIMITS.endMs);
      if (this.holders.get(id) === holder) this.holders.delete(id);
      return holder.text;
    };
  }
  /** 아직 끝나지 않은 일의 한 줄. */
  waitingText(row: JobRow): string {
    const ticket = this.tickets.get(row.id), lane = buildLane(this.host.store), facts = ticket ? lane?.factsOf(ticket) : null, usual = facts?.typicalMs ?? (row.member_id ? typicalMs(this.host.store, row.project_id, row.name) : null);
    const plain = jobNote(row)?.plain ? " 빌드만 하는 명령이라 혼자 돌리지 않고 다른 무거운 일과 같은 차례로 돌린다." : "";
    const state = jobQueued(row) ? `차례를 기다린다(앞에 ${ticket && lane ? lane.aheadOf(ticket) : 0}개${facts?.reason && facts.reason !== "ahead" ? `, ${LANE_WHY[facts.reason]}` : ""})` : "돌고 있다";
    return `${row.name}: ${state}${usual ? ` · 보통 ${minutes(usual)}` : ""}.${plain} 끝나면 결과로 깨운다. 그동안 이 폴더의 코드를 고치지 말고(결과가 어느 코드의 것인지 모르게 된다) 읽기·조사·글을 하고, 없으면 post(진행) 한 줄을 남기고 턴을 끝낸다`;
  }

  // ---- 끝 ----
  /** 맡긴 일이 끝났거나 돌리지 않게 됐다. 줄을 비우는 것은 바로 하고, 알리는 것은 지문을 잰 뒤에 한다. */
  settle(row: JobRow, end: JobEnd): void {
    const ticket = this.tickets.get(row.id), lane = buildLane(this.host.store), facts = ticket ? lane?.factsOf(ticket) ?? null : null, note = jobNote(row);
    this.tickets.delete(row.id);
    if (!note || note.told) return;
    // 알릴 글을 먼저 만들면 다음 일이 그만큼 늦어진다. 자리는 지금 놓는다.
    const code = end.how === "exited" ? end.code : null, silent = end.how === "stopped" && end.why !== "gave_up" && end.why !== "owner", done = { exitCode: code, turnRunId: note.turn };
    // 서버가 꺼진 사이 끝난 것은 자리가 없다. 그래도 어느 턴의 일인지는 적는다: 깨운 턴의 보고가 처음 요청에 붙는다. 언제 끝났는지 몰라 걸린 시간은 적지 않는다.
    const record = ticket && lane ? lane.finishJob(ticket, done) : recordMacJob(this.host.store, { projectId: row.project_id, memberId: row.member_id, label: row.name, kind: row.job === "alone" ? "alone" : "heavy", source: "run",
      ...done, queuedAt: note.askedAt, startedAt: null, endedAt: this.host.now(), overlapped: false });
    this.host.note(row.id, silent ? { ...note, told: true } : note);
    rmSync(this.exitPath(row.id), { force: true });
    if (end.how === "stopped" && end.why === "interrupted" && row.member_id && this.host.store.getMember(row.member_id)) this.host.store.enqueue({ projectId: row.project_id, memberId: row.member_id, kind: "system", wake: false,
      text: formatSystem(`하던 턴이 멈춰 그 턴에 맡긴 일도 멈췄다: ${row.name}. 이어서 할 일이면 다시 맡긴다`) });
    const holder = this.holders.get(row.id);
    if (holder && !silent) holder.ending = true;
    if (!silent) void this.report(row, end, note, facts, record, holder).catch(error => console.warn(`[runs] ${row.id}: 맡긴 일의 끝을 알리지 못했습니다:`, (error as Error).message));
  }
  private async report(row: JobRow, end: JobEnd, note: JobNote, facts: LaneFacts | null, record: string | null, asked: Holder | undefined): Promise<void> {
    const changed = end.how === "exited" && note.mark ? await this.mark(row.cwd).then(now => now !== null && now !== note.mark) : false;
    if (this.host.closed()) return;
    const text = this.endText(row, end, note, facts, changed), { store } = this.host;
    // 이 일을 맡긴 부름이 아직 기다릴 때만 그 답으로 준다. 글을 만드는 사이 같은 이름으로 다시 맡긴 부름이면 앞의 결과를 제 것으로 받게 된다.
    const holder = asked && this.holders.get(row.id) === asked ? asked : undefined;
    store.transaction(() => {
      const now = this.host.rows("SELECT * FROM member_runs WHERE id = ?", row.id)[0], current = now ? jobNote(now) : null;
      // 그 사이 같은 이름으로 다시 맡겼으면 그 줄의 메모는 건드리지 않는다.
      if (current && current.askedAt === note.askedAt) { if (current.told) return; this.host.note(row.id, { ...current, told: true }); }
      if (holder) { holder.text = text; holder.done(); return; }
      if (!row.member_id || !store.getMember(row.member_id) || store.getProject(row.project_id)?.archived) return;
      const delivery = store.enqueue({ projectId: row.project_id, memberId: row.member_id, kind: "system", text: formatSystem(text) + heldRunLine(store, row.member_id, [note.turn]), wake: true });
      if (record) linkMacJobWake(store, record, delivery.id);
      const memberId = row.member_id;
      queueMicrotask(() => this.host.wake(memberId));
    });
  }
  private endText(row: JobRow, end: JobEnd, note: JobNote, facts: LaneFacts | null, changed: boolean): string {
    const head = end.how === "exited" ? `맡긴 일이 끝났다: ${row.name}(${end.code === null ? "종료 코드 모름" : `종료 코드 ${end.code}`})`
      : end.how === "failed" ? `맡긴 일을 시작하지 못했다: ${row.name}. ${end.reason ?? "명령과 폴더를 확인한다"}`
      : end.how === "lost" ? `맡긴 일의 결과를 알 수 없다: ${row.name}. ${end.reboot ? "Mac 이 다시 켜져 끊겼다" : "서버가 꺼진 사이 끝났다"}. 기록을 보고 필요하면 다시 맡긴다`
      : end.why === "gave_up" ? `맡긴 일을 돌리지 못했다: ${row.name}. ${minutes(JOB_LIMITS.waitMs)} 동안 차례가 오지 않았다. 아직 필요하면 다시 맡긴다`
      : `맡긴 일을 멈췄다: ${row.name}. 대표가 껐거나 프로그램 켜 두기가 꺼졌다. 다시 맡기지 말고 셸로 할 일인지 본다`;
    const parts = facts ? [facts.waitedMs >= 5_000 ? `기다림 ${minutes(facts.waitedMs)}${facts.waitedMs >= LANE.longMs && facts.reason ? `(${LANE_WHY[facts.reason]})` : ""}` : "", facts.ranMs !== null ? `돈 시간 ${minutes(facts.ranMs)}` : ""].filter(Boolean) : [];
    const warn = [
      row.job === "alone" && facts?.overlapped ? "겹침: 도는 동안 다른 무거운 일이 함께 돌았다. 잰 값이면 그 일이 끝난 뒤 다시 잰다" : "",
      row.job === "alone" && note.gap && !facts?.overlapped ? "도는 사이 IAMCEO 서버가 다시 떠, 다른 무거운 일이 함께 돌았는지 다 보지 못했다. 잰 값이 이상하면 다시 잰다" : "",
      row.job === "alone" && !buildQueueOn(this.host.store) ? "이 Mac 은 빌드를 차례로 세우지 않는 설정이라 다른 빌드가 함께 돌았을 수 있다" : "",
      row.job === "alone" && facts?.crowdedPct ? `시작할 때 IAMCEO 밖의 프로그램이 CPU ${facts.crowdedPct}% 를 쓰고 있었다` : "",
      changed ? "도는 동안 파일이 바뀜: 이 결과는 지금 코드의 것이 아닐 수 있다" : "",
    ].filter(Boolean);
    const tail = end.how === "exited" || end.how === "lost" ? this.host.tail(row.id, JOB_LIMITS.tail) : "";
    return [[head, ...parts].join(" · "), ...warn, tail ? `기록 끝부분(더 보려면 run logs):\n${tail}` : ""].filter(Boolean).join("\n");
  }

  has(id: string): boolean { return this.tickets.has(id); }

  // ---- 묻기 ----
  private open(memberId: string): JobRow[] { return this.host.rows("SELECT * FROM member_runs WHERE member_id = ? AND job IS NOT NULL AND state IN ('starting','running')", memberId); }
  /** 아직 끝나지 않은 맡긴 일. */
  pending(memberId: string): { id: string; name: string; turn: string | null; quiet?: string }[] { return this.open(memberId).map(row => { const note = jobNote(row); return { id: row.id, name: row.name, turn: note?.turn ?? null, ...(note?.quiet ? { quiet: note.quiet } : {}) }; }); }
  /** 그 실행이 맡긴 일(또는 오래 돈다고 알린 일)이 남았거나, 끝난 것을 알리는 글이 아직 들어가지 않았다. */
  awaits(memberId: string, runId: string): boolean {
    const jobs = this.pending(memberId), heard = jobs.some(job => job.quiet) ? this.host.store.getExecutionJournal(runId)?.deliveryIds ?? [] : [];
    return jobs.some(job => job.turn === runId || !!job.quiet && heard.includes(job.quiet)) || this.unreported(memberId, runId) || this.host.store.listPending(memberId).some(delivery => delivery.kind === "system" && jobTurnOf(this.host.store, delivery.id) === runId);
  }
  /** 끝났지만 알리는 글을 아직 만드는 중이다. */
  private unreported(memberId: string, runId: string): boolean {
    return this.host.rows("SELECT * FROM member_runs WHERE member_id = ? AND job IS NOT NULL AND state IN ('stopped','failed')", memberId).some(row => { const note = jobNote(row); return note?.turn === runId && !note.told; });
  }
  /** 살피기 시작할 때마다 부른다. */
  look(): void { const now = this.host.now(); if (now - this.lookedAt >= JOB_LIMITS.sleptMs) this.wokeAt = now; this.lookedAt = now; }
  /** 오래 돌며 기록도 없는 일은 멈춘 것일 수 있다(끝나지 않는 시험). 그대로 두면 팀장도 PM 도 끝없이 기다린다. 한 번만 깨운다. */
  checkQuiet(row: JobRow, loggedAt: number): void {
    const note = jobNote(row), now = this.host.now(), { store } = this.host, started = row.started_at;
    if (!note || note.quiet || started === null || !row.member_id || now - Math.max(started, loggedAt, this.wokeAt) < JOB_LIMITS.silentMs || now - started < Math.max(JOB_LIMITS.slowMs, 2 * (typicalMs(store, row.project_id, row.name) ?? 0)) || !store.getMember(row.member_id)) return;
    const memberId = row.member_id;
    store.transaction(() => {
      const delivery = store.enqueue({ projectId: row.project_id, memberId, kind: "system", wake: true, text: formatSystem(`맡긴 일이 ${minutes(now - started)}째 도는데 ${minutes(JOB_LIMITS.silentMs)} 넘게 새 기록이 없다: ${row.name}. 멈춘 것일 수 있다. run logs 로 보고, 멈췄으면 run stop 으로 끄고 까닭을 찾는다. 도는 것이면 그대로 두고 턴을 끝낸다`) });
      this.host.note(row.id, { ...note, quiet: delivery.id });
    });
    queueMicrotask(() => this.host.wake(memberId));
  }
  /** 6시간 넘게 차례를 기다린 것. */
  stale(): string[] { return this.host.rows("SELECT * FROM member_runs WHERE job IS NOT NULL AND state = 'starting' AND started_at IS NULL").filter(row => this.host.now() - Math.max(jobNote(row)?.askedAt ?? this.host.now(), this.wokeAt) >= JOB_LIMITS.waitMs).map(row => row.id); }
  /** 서버가 꺼지며 알리지 못한 끝. */
  untold(): JobRow[] { return this.host.rows("SELECT * FROM member_runs WHERE job IS NOT NULL AND state IN ('stopped','failed')").filter(row => { const note = jobNote(row); return !!note && !note.told; }); }
}
