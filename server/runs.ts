// 0.4.0(S9): 켜 둔 프로그램. 끝나지 않는 프로그램(개발 서버·watch)을 팀장의 셸이 아니라 서버가 띄우고 관리한다. 팀장이 잠들거나 닫혀도 남는다.
//
// 지키는 것
// - 우리가 띄운 것으로 확인된 것만 끈다: 띄울 때 적은 pid 와 시작 시각(proc_started)이 지금도 같을 때만이다. 서버가 다시 켜진 뒤 확인되지 않으면 꺼진 것으로만 적고 신호를 보내지 않는다.
// - DB 사본으로 뜬 다른 서버(home 이 다름)는 원래 서버의 프로그램을 이어받지도 끄지도 않는다.
// - 명령은 팀장이 run 도구로만 정한다. 대표용 API 는 저장된 명령만 켠다. 권한 방식이 '모두 허용'이 아니면 명령·폴더마다 대표에게 묻는다(cards/run-start.ts).
// - 저절로 다시 켜지 않는다.
// 켜기·끄기는 한 줄로 세워 하나씩 한다(serial). 준비를 기다리는 일은 그 밖에서 한다.
import { Database } from "bun:sqlite";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, ftruncateSync, mkdirSync, openSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { connect, createServer } from "node:net";
import { constants as osConstants } from "node:os";
import { join, resolve } from "node:path";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { langsParam, textLang, textRef, type ServerTextRef } from "../shared/server-text.ts";
import { LIVE_WORKTREE_STATES, type Member, type ProgramRun, type ProgramRunLogs, type RunToolArgs } from "../shared/types.ts";
import { heavyBuild } from "./build-detect.ts";
import { buildLane } from "./build-lane.ts";
import { stripAnsi } from "./cli-login.ts";
import { formatSystem } from "./delivery-text.ts";
import { judgeShell, type GitGuardCtx } from "./git-guard.ts";
import { normalizeHome } from "./home-owner.ts";
import { provisionalBook } from "./provisional-book.ts";
import { liveTree, stopTrees, systemProcesses, type Listening, type Proc, type ProcessTable, type ProcRef, type StopOptions, type TreeTarget } from "./process-tree.ts";
import { flowOn, projectFlows } from "./project-flow.ts";
import { JOB_LIMITS, jobQueued, RunJobs, type JobEnd } from "./run-jobs.ts";
import { programEnv } from "./runner/env.ts";
import { maskSecrets } from "./secret-mask.ts";
import { serverCards, type ServerCard, type ServerCardOutcome } from "./server-cards.ts";
import { ApiError, type Store } from "./store.ts";
import { configRemotes, isInside, outPath, realish, workFolder } from "./worktrees.ts";

export const RUN_LIMITS = { member: 3, server: 8, portFrom: 43_000, portTo: 43_099, readyMs: 25_000, jobMs: 2_500, idleMs: 24 * 3_600_000, logMax: 2 * 1024 * 1024, logKeep: 512 * 1024, lines: 80, linesMax: 400 } as const;
const SWEEP_MS = 5_000;
/** 정한 포트가 아닌 포트를 열었을 때, 그 포트로 보기까지 기다리는 시간. */
const OTHER_PORT_MS = 3_000;
/** 화면이 이만큼 지나도 포트를 열지 않으면 '켜는 중'을 끝낸다. 뒤에 열면 그때 적는다. */
const NO_PORT_MS = 120_000;
/** 부팅 시각은 시계를 맞추면 조금 움직인다. */
const BOOT_DRIFT_MS = 120_000;
/** 켠다고 적은 때부터 이 안에 시작한 것이면 우리가 띄운 것일 수 있다. */
const LAUNCH_MS = 30_000;
/** 화면이 아닌 것으로 흔히 함께 열리는 포트(Node 검사기, Vite HMR). */
const SIDE_PORTS = new Set([9229, 24678]);

type StopReason = NonNullable<ProgramRun["stopReason"]>;
interface Row {
  id: string; project_id: string; member_id: string | null; member_name: string; name: string; command: string; cwd: string; screen: number;
  port: number | null; fixed_port: number; state: ProgramRun["state"]; stop_reason: string | null; exit_code: number | null; pid: number | null; proc_started: string | null;
  job: string | null; job_json: string | null;
  boot_at: number | null; home: string; approved_hash: string | null; decision_id: string | null; started_at: number | null; last_used_at: number | null; updated_at: number;
}
/** 지금 살펴보는 프로그램. */
interface Live {
  ref: ProcRef; known: readonly ProcRef[]; group: TreeTarget["group"];
  /** 이 서버가 띄운 것이면 있다. 이어받은 것은 null 이라 목록으로 살핀다. */
  child: ChildProcess | null;
  exit: { code: number | null; signal: NodeJS.Signals | null } | null;
  launchedAt: number; stopping: boolean;
  /** 진짜 시계로 띄운 때. */
  spawnedAt?: number;
  /** run 도구가 켜지기를 기다리는 수. 그동안 꺼지면 따로 알리지 않는다(도구의 답에 적는다). */
  waiting: number;
  /** 같은 네트워크의 다른 기기에도 열려 있는 포트. */
  open: boolean;
  /** 화면 연결이 쓴 때(미리 보기). */
  usedAt: number;
  /** 무거운 빌드라 줄(build-lane.ts)에 섰다. held 면 셸이 아직 차례를 기다린다. */
  build?: { ticket: string; held: boolean; waiting: () => boolean };
}

export interface StartInput { name: string; command?: string; cwd?: string; screen?: boolean; port?: number }
export interface StartResult { run: ProgramRun; already: boolean; open: boolean; tail: string }
export interface PreviewTarget { hosts: readonly ("127.0.0.1" | "::1")[]; port: number }

export interface ProgramRunsDeps {
  home: string;
  table?: ProcessTable;
  now?: () => number;
  env?: Record<string, string | undefined>;
  /** 로그인 셸의 PATH. 처음 켤 때 한 번 읽는다. */
  loginPath?: () => Promise<string | null>;
  /** 로그인 셸의 환경 변수. 맡긴 일(run-jobs.ts)에만 준다. 처음 돌릴 때 한 번 읽는다. */
  loginEnv?: () => Promise<Record<string, string> | null>;
  /** 깨우는 글을 넣었다. */
  wake?: (memberId: string) => void;
  bootAt?: () => number | null;
  /** 프로그램에 주지 않을 포트(이 서버, 미리 보기 문). */
  reserved?: () => readonly number[];
  portBusy?: (port: number) => Promise<boolean>;
  /** 켜 두는 프로그램의 준비를 기다리는 시간과, 맡긴 일이 금방 끝나는지 보는 시간. */
  readyMs?: number; jobMs?: number; sweepMs?: number; idleMs?: number;
  stop?: StopOptions;
}

export function programHash(command: string, cwd: string): string { return createHash("sha256").update(JSON.stringify([command, cwd])).digest("hex"); }

export function bootTime(): number | null {
  const text = Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.boottime"], { env: { LC_ALL: "C" }, stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout.toString();
  const sec = /sec = (\d+)/.exec(text)?.[1];
  return sec ? Number(sec) * 1000 : null;
}

/** 두 loopback 주소 가운데 하나라도 답하거나 묶을 수 없으면 쓰는 중이다. 모든 주소(*)에 붙은 것은 묶기만으로는 드러나지 않아 이어 본다. */
export async function portBusy(port: number): Promise<boolean> {
  const answers = (host: string) => new Promise<boolean>(done => {
    const socket = connect({ host, port });
    const end = (value: boolean) => { socket.destroy(); done(value); };
    socket.setTimeout(500, () => end(true));
    socket.once("connect", () => end(true)).once("error", () => end(false));
  });
  const taken = (host: string) => new Promise<boolean>(done => {
    const server = createServer();
    // IPv6 를 끈 Mac 이면 ::1 에 묶을 수 없다. 그것은 쓰는 중이 아니다.
    server.once("error", error => done((error as NodeJS.ErrnoException).code !== "EADDRNOTAVAIL" && (error as NodeJS.ErrnoException).code !== "EAFNOSUPPORT"));
    server.listen({ host, port, exclusive: true }, () => server.close(() => done(false)));
  });
  for (const host of ["127.0.0.1", "::1"]) if (await answers(host) || await taken(host)) return true;
  return false;
}

const treeOf = (live: Live): TreeTarget => ({ root: live.ref, known: live.known, group: live.group, startedAt: live.spawnedAt, ended: live.exit !== null });
const refOf = (p: Proc): ProcRef => ({ pid: p.pid, started: p.started });
const rebooted = (row: Row, boot: number | null): boolean => boot !== null && row.boot_at !== null && Math.abs(boot - row.boot_at) >= BOOT_DRIFT_MS;
/** 줄에 적힌 그 프로세스. pid·시작 시각·묶음이 모두 같을 때만이다. */
const recorded = (list: readonly Proc[], row: Row): Proc | undefined => row.pid && row.pid > 1 && row.proc_started ? list.find(p => p.pid === row.pid && p.started === row.proc_started && p.pgid === row.pid) : undefined;
/**
 * 우리 것으로 확인되지는 않지만 우리가 띄운 것이 남았을 수 있는 프로세스: 시작 시각을 적지 못했거나 글이 어긋난 뿌리, 뿌리만 끝나고 남은 묶음.
 * 신호는 보내지 않는다. 폴더를 지워도 된다고 답하지 않는 데만 쓴다.
 */
function doubtful(list: readonly Proc[], row: Row, boot: number | null): Proc[] {
  const since = (p: Proc) => p.startedAt - (row.started_at ?? p.startedAt), root = list.find(p => p.pid === row.pid);
  if (root) return since(root) >= -3_000 && since(root) <= LAUNCH_MS ? [root] : [];
  return row.pid && !rebooted(row, boot) ? list.filter(p => p.pgid === row.pid && since(p) >= -3_000) : [];
}
const exitCodeOf = (exit: NonNullable<Live["exit"]>): number | null => exit.code ?? (exit.signal ? 128 + (osConstants.signals[exit.signal] ?? 0) : null);
const JOB_NAME_BUSY = "같은 이름의 맡긴 일이나 프로그램이 이미 있다. 끝나면 알려 준다. 다시 하려면 run stop 으로 끄고 맡기거나 다른 이름을 쓴다";
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const at = (ms: number | null): string | null => ms === null ? null : new Date(ms).toISOString();

export class ProgramRuns {
  /** 다시 켜진 뒤의 이어받기가 끝났다. */
  readonly ready: Promise<void>;
  private readonly live = new Map<string, Live>();
  private readonly table: ProcessTable;
  private readonly now: () => number;
  private readonly home: string;
  /** 켜진 것으로 적힌 줄을 아직 확인하지 못했다(목록을 읽지 못함). 확인할 때까지 그 줄은 껐다고 답하지 않는다. */
  private unread = true;
  /** 꺼진 것으로 적었지만 남아 있을 수 있는 프로세스. */
  private readonly lost = new Map<string, TreeTarget>();
  private readonly stopped: ((id: string) => void)[] = [];
  private readonly targets = new Map<string, { at: number; value: Promise<PreviewTarget | null> }>();
  private tail: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping: Promise<void> | null = null;
  private path: Promise<string | null> | null = null;
  private shellEnv: Promise<Record<string, string> | null> | null = null;
  /** 0.5.0: 맡긴 일의 차례와 끝. */
  readonly jobs: RunJobs;
  private closed = false;

  constructor(private readonly store: Store, private readonly deps: ProgramRunsDeps) {
    this.table = deps.table ?? systemProcesses;
    this.now = deps.now ?? Date.now;
    this.home = normalizeHome(deps.home);
    this.jobs = new RunJobs({ store, home: this.home, now: this.now, closed: () => this.closed, rows: (sql, ...params) => this.rows(sql, ...params), note: (id, note) => this.write(id, { job_json: JSON.stringify(note) }),
      launch: id => { void this.serial(() => this.launch(id)).catch(error => console.warn(`[runs] ${id}: 맡긴 일을 띄우지 못했습니다:`, (error as Error).message)); },
      tail: (id, lines) => this.readLog(id, lines).text, wake: id => deps.wake?.(id) });
    projectFlows(store).onChange((projectId, before, after) => { if (!this.closed && before.programs && !after.programs) void this.stopProject(projectId).catch(() => undefined); });
    this.ready = this.serial(() => this.adopt()).catch(error => { console.warn("[runs] 켜 둔 프로그램을 확인하지 못했습니다:", (error as Error).message); this.watch(); });
  }

  /** 프로그램이 꺼졌다(까닭을 가리지 않는다). 미리 보기 문이 표를 거둔다. */
  onStopped(listener: (id: string) => void): void { this.stopped.push(listener); }

  // ---- 보기 ----
  /** 대표의 화면에는 켜 둔 프로그램만 준다. 맡긴 일은 '빌드 순서'에 보인다. */
  async list(projectId: string, memberId?: string): Promise<ProgramRun[]> {
    await this.ready;
    const rows = this.rows("SELECT * FROM member_runs WHERE project_id = ? ORDER BY COALESCE(started_at, updated_at) DESC, rowid DESC", projectId).filter(row => memberId ? row.member_id === memberId : !row.job);
    const watched = rows.some(row => this.live.has(row.id)), list = watched ? await this.table.list() : null;
    return rows.map(row => this.view(row, list));
  }
  async get(id: string): Promise<ProgramRun> { await this.ready; return this.view(this.need(id)); }
  /** 그 팀장의 이름 붙은 것. 이름을 주지 않으면 하나뿐일 때 그것. */
  find(memberId: string, name?: string): ProgramRun | null {
    const rows = this.rows("SELECT * FROM member_runs WHERE member_id = ?", memberId), found = name ? rows.find(row => row.name === name) : rows.length === 1 ? rows[0] : undefined;
    return found ? this.view(found) : null;
  }

  async logs(id: string, lines: number = RUN_LIMITS.lines): Promise<ProgramRunLogs> {
    this.need(id);
    return this.readLog(id, Math.min(Math.max(1, lines), RUN_LIMITS.linesMax));
  }

  /** 관리하는 모든 pid. S8 의 목록에서 뺀다. */
  async managed(): Promise<ReadonlySet<number>> {
    await this.ready;
    const unread = this.unread ? this.rows("SELECT * FROM member_runs WHERE state IN ('starting','running')").flatMap(row => row.pid ? [row.pid] : []) : [];
    return new Set([...unread, ...[...this.live.values()].flatMap(live => [live.ref.pid, ...live.known.map(ref => ref.pid)])]);
  }

  isJob(id: string): boolean { return !!this.row(id)?.job; }
  jobKind(id: string): "heavy" | "alone" { return this.row(id)?.job === "alone" ? "alone" : "heavy"; }

  // ---- 켜기 ----
  /** run 도구. 켜고 준비될 때까지(최대 25초) 기다린다. */
  async start(member: Member, input: StartInput, signal?: AbortSignal): Promise<StartResult> {
    await this.ready;
    const { id, already } = await this.serial(async () => {
      this.requireOn(member.projectId);
      const found = this.rows("SELECT * FROM member_runs WHERE member_id = ? AND name = ?", member.id, input.name)[0] ?? null;
      if (found?.job && this.active(found)) throw new ApiError(409, JOB_NAME_BUSY, "run_limit");
      if (found?.job) this.write(found.id, { job: null, job_json: null });
      const row = found && { ...found, job: null, job_json: null };
      const command = (input.command ?? row?.command ?? "").trim();
      if (!command) throw new ApiError(400, "처음 켜는 프로그램에는 command 를 적습니다", "run_not_found");
      if (/[^\P{C}\n\t]/u.test(command)) throw new ApiError(400, "명령에 보이지 않는 글자가 들어 있습니다", "run_command_blocked");
      const cwd = this.place(member.projectId, member.id, command, input.cwd ?? (input.command === undefined ? row?.cwd : undefined));
      const active = row && this.active(row);
      if (row && row.command === command && row.cwd === cwd && (input.port === undefined || input.port === row.port)
        && (active || (row.state === "waiting" && this.asking(row)))) return { id: row.id, already: true };
      const screen = input.screen ?? (input.command === undefined && row ? row.screen === 1 : true);
      const next = { command, cwd, screen: screen ? 1 : 0, fixed_port: input.port ? 1 : input.command === undefined ? row?.fixed_port ?? 0 : 0, ...(input.port ? { port: input.port } : {}) };
      const allowed = this.allowed(row, programHash(command, cwd));
      // 켤 수 없는 까닭은 지금 켜 둔 것을 끄기 전에 알린다.
      this.checkLimits(member.id, row?.id);
      if (input.port && !(active && row.port === input.port)) await this.checkPort(input.port);
      if (row && !await this.stopRow(row, "member")) throw new ApiError(409, ERROR_CODES.run_stop_failed.ko, "run_stop_failed");
      const id = row?.id ?? `run_${randomBytes(8).toString("hex")}`;
      if (!row) {
        this.store.db.query("INSERT INTO member_runs (id, project_id, member_id, member_name, name, command, cwd, state, home, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?)")
          .run(id, member.projectId, member.id, member.name, input.name, command, cwd, this.home, this.now());
      }
      this.write(id, { ...next, member_name: member.name, stop_reason: null, exit_code: null });
      if (allowed) await this.begin(id); else this.ask(id);
      return { id, already: false };
    });
    const live = this.live.get(id);
    if (live) {
      live.waiting++;
      try { await this.settled(id, signal); } finally { live.waiting--; }
    }
    const run = this.view(this.need(id));
    return { run, already, open: this.live.get(id)?.open ?? false, tail: run.state === "starting" || run.state === "failed" || (run.state === "stopped" && !already) ? this.readLog(id, 20).text : "" };
  }

  /**
   * 0.5.0: 끝나는 일을 맡는다. 차례가 되면 서버가 돌린다. 금방(jobMs) 끝나면 결과를, 아니면 지금 상태를 바로 답하고 끝날 때 깨운다: 붙잡고 있으면 팀장이 다음 일을 그만큼 늦게 시작한다.
   * 명령마다 대표에게 물어야 하는 권한 방식에서는 받지 않는다: 빌드마다 카드가 열린다.
   */
  async startJob(member: Member, input: { name: string; command?: string; cwd?: string; job: "heavy" | "alone" }, signal?: AbortSignal): Promise<string> {
    await this.ready;
    const { id, wait } = await this.serial(async () => {
      this.requireOn(member.projectId);
      this.requireJobs();
      const row = this.rows("SELECT * FROM member_runs WHERE member_id = ? AND name = ?", member.id, input.name)[0] ?? null;
      if (row && (this.active(row) || row.state === "waiting")) throw new ApiError(409, JOB_NAME_BUSY, "run_limit");
      if (this.jobs.pending(member.id).length >= JOB_LIMITS.member) throw new ApiError(409, `맡겨 둔 일이 이미 ${JOB_LIMITS.member}개다. 끝난 뒤 맡기거나 run stop 으로 뺀다`, "run_limit");
      const command = (input.command ?? (row?.job ? row.command : "")).trim();
      if (!command) throw new ApiError(400, "맡길 command 를 적습니다", "run_not_found");
      if (/[^\P{C}\n\t]/u.test(command)) throw new ApiError(400, "명령에 보이지 않는 글자가 들어 있습니다", "run_command_blocked");
      const cwd = this.place(member.projectId, member.id, command, input.cwd ?? (input.command === undefined ? row?.cwd : undefined)), id = row?.id ?? `run_${randomBytes(8).toString("hex")}`;
      this.requireRoom(input.job, command, cwd);
      if (!row) this.store.db.query("INSERT INTO member_runs (id, project_id, member_id, member_name, name, command, cwd, state, home, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?)")
        .run(id, member.projectId, member.id, member.name, input.name, command, cwd, this.home, this.now());
      const { kind, note } = this.jobs.newNote(member, input.job, command, cwd);
      closeSync(this.openLog(id));
      this.write(id, { command, cwd, screen: 0, fixed_port: 0, port: null, member_name: member.name, home: this.home, job: kind, job_json: JSON.stringify(note), state: "starting", started_at: null, pid: null, proc_started: null, boot_at: null, stop_reason: null, exit_code: null, decision_id: null });
      const wait = this.jobs.hold(id);
      this.jobs.enter(this.need(id));
      this.watch();
      return { id, wait };
    });
    return await wait(this.deps.jobMs ?? RUN_LIMITS.jobMs, signal) ?? this.jobs.waitingText(this.need(id));
  }
  /** 맡긴 명령은 대표에게 묻지 않고 돈다. 기다리는 사이 묻는 설정으로 바뀌었을 수 있어 띄울 때도 본다. */
  private requireJobs(): void {
    if (this.store.getSettings().permissionMode !== "bypassPermissions") throw new ApiError(400, "이 프로젝트는 명령마다 대표에게 묻는 설정이라 맡길 수 없다. job 없이 셸로 돌린다", "run_command_blocked");
  }
  /** 저장 공간이 위험하면 셸의 빌드가 거절되는 것과 같게 한다(build-lane.ts request). */
  private requireRoom(job: string | null, command: string, cwd: string): void {
    const full = job === "heavy" || heavyBuild(command, { cwd }) ? buildLane(this.store)?.noRoom() : null;
    if (full) throw new ApiError(409, full, "run_limit");
  }
  /** 차례가 됐다. serial 안에서만 부른다. */
  private async launch(id: string): Promise<void> {
    const row = this.row(id);
    if (this.closed || !row || !jobQueued(row)) return;
    try {
      this.requireOn(row.project_id);
      this.requireJobs();
      this.place(row.project_id, row.member_id, row.command, row.cwd);
      this.requireRoom(row.job, row.command, row.cwd);
      await this.begin(id);
    } catch (error) {
      console.warn(`[runs] ${id}: 맡긴 일을 시작하지 못했습니다:`, (error as Error).message);
      if (!this.live.has(id)) { this.write(id, { state: "failed", stop_reason: "crashed", pid: null }); this.jobs.settle(row, { how: "failed", ...(error instanceof ApiError && error.code !== "run_outside_folder" ? { reason: error.message } : {}) }); }
    }
  }
  /** 맡긴 일을 멈춘다: 기다리는 것은 줄에서 빼고 도는 것은 끈다. 끄지 못한 것이 있으면 false. */
  async stopJobs(ids: readonly string[], why: Extract<JobEnd, { how: "stopped" }>["why"]): Promise<boolean> {
    await this.ready;
    return this.serial(async () => {
      let ok = true;
      for (const id of ids) { const row = this.row(id); if (row?.job && this.active(row)) ok = await this.stopRow(row, "member", why) && ok; }
      return ok;
    });
  }

  /** 대표의 '켜기'. 저장된 명령만 켠다. 허락하지 않은 명령이면 카드로 묻고 waiting 을 돌려준다. 준비를 기다리지 않는다. */
  async startSaved(id: string): Promise<ProgramRun> {
    await this.ready;
    await this.serial(async () => {
      const row = this.need(id);
      this.requireOn(row.project_id);
      if (this.active(row) || (row.state === "waiting" && this.asking(row))) return;
      this.place(row.project_id, row.member_id, row.command, row.cwd);
      this.checkLimits(row.member_id, id);
      if (this.allowed(row, programHash(row.command, row.cwd))) await this.begin(id); else this.ask(id);
    });
    return this.view(this.need(id));
  }

  /** 대표가 카드에서 '켜기'를 눌렀다. 카드에 보인 명령·폴더와 지금 저장된 것이 같을 때만 켠다. */
  async approved(card: ServerCard<"run_start">): Promise<ServerCardOutcome<"run_start">> {
    await this.ready;
    return this.serial(async () => {
      const row = this.asked(card);
      if (!row) return { state: "changed" };
      this.write(row.id, { approved_hash: card.target.hash });
      try {
        this.requireOn(row.project_id);
        this.place(row.project_id, row.member_id, row.command, row.cwd);
        await this.begin(row.id);
        return { state: "done", result: { runId: row.id } };
      } catch (error) {
        const code = error instanceof ApiError ? error.code : undefined;
        this.write(row.id, { state: "stopped", stop_reason: null });
        this.tell(row, textRef("run.start_failed", { name: row.name, reason: code ? langsParam(ERROR_CODES[code].ko, ERROR_CODES[code].en) : (error as Error).message }));
        return { state: "failed", ...(code ? { errorCode: code } : {}) };
      }
    });
  }
  /** 켜던 중에 서버가 꺼졌다. 켜졌으면 끝난 것이고, 아니면 허락만 남긴다(다시 켜지 않는다). */
  async approvedBefore(card: ServerCard<"run_start">): Promise<ServerCardOutcome<"run_start">> {
    await this.ready;
    return this.serial(async () => {
      const row = this.asked(card);
      if (!row) return this.live.has(card.target.runId) ? { state: "done", result: { restarted: true } } : { state: "failed" };
      this.write(row.id, { approved_hash: card.target.hash, state: "stopped", stop_reason: "unknown" });
      this.tell(row, textRef("run.start_failed", { name: row.name, reason: langsParam("켜는 중에 서버가 다시 켜졌다. run start 로 다시 켠다", "The server restarted while starting it. Use run start again") }));
      return { state: "failed" };
    });
  }

  // ---- 끄기 ----
  async stop(id: string, reason: Extract<StopReason, "owner" | "member">): Promise<ProgramRun> {
    await this.ready;
    await this.serial(async () => { if (!await this.stopRow(this.need(id), reason)) throw new ApiError(409, ERROR_CODES.run_stop_failed.ko, "run_stop_failed"); });
    return this.view(this.need(id));
  }
  /** 그 폴더 안에서 켠 것을 모두 끈다(작업본을 지우기 전). 하나라도 끄지 못하면 false. */
  async stopInside(folder: string): Promise<boolean> {
    await this.ready;
    const root = realish(folder);
    return this.serial(() => this.stopRows(this.rows("SELECT * FROM member_runs").filter(row => isInside(row.cwd, root)), "worktree_removed"));
  }
  async stopProject(projectId: string): Promise<boolean> {
    await this.ready;
    return this.serial(() => this.stopRows(this.rows("SELECT * FROM member_runs WHERE project_id = ?", projectId), "owner"));
  }
  /** 프로젝트를 지우기 전: 모두 끄고 기록 파일을 지운다. 끄지 못한 것이 있으면 지우지 못하게 던진다. */
  async forgetProject(projectId: string): Promise<void> {
    if (!await this.stopProject(projectId)) throw new ApiError(409, ERROR_CODES.run_stop_failed.ko, "run_stop_failed");
    for (const row of this.rows("SELECT * FROM member_runs WHERE project_id = ?", projectId)) rmSync(this.logPath(row.id), { force: true });
  }

  // ---- 미리 보기(preview-proxy.ts) ----
  /** 그 프로그램이 지금 듣고 있는 loopback 주소. 그 포트를 다른 프로세스도 듣고 있으면 null. 5초 동안 다시 재지 않는다. */
  async previewTarget(id: string): Promise<PreviewTarget | null> {
    await this.ready;
    const usable = () => { const row = this.row(id), live = this.live.get(id); return row?.state === "running" && row.port !== null && live && !live.stopping && !live.exit ? { row, live } : null; };
    const before = usable();
    if (!before) return null;
    let cached = this.targets.get(id);
    if (!cached || this.now() - cached.at >= 5_000) {
      cached = { at: this.now(), value: this.measure(id, before.live).then(found => {
        const onPort = found?.listening.filter(l => l.port === before.row.port) ?? [];
        if (!found || !onPort.length || onPort.some(l => !found.pids.has(l.pid))) return null;
        const every = onPort.some(l => l.host === "*"), hosts = (["127.0.0.1", "::1"] as const).filter(host => every || onPort.some(l => l.host === host));
        return hosts.length ? { hosts, port: before.row.port! } : null;
      }) };
      this.targets.set(id, cached);
    }
    const target = await cached.value;
    // 재는 사이에 꺼졌거나 다른 포트로 다시 켜졌으면 쓰지 않는다.
    return target && usable()?.row.port === target.port && this.live.get(id) === before.live ? target : null;
  }
  used(id: string): void { const live = this.live.get(id); if (live) live.usedAt = this.now(); }

  /** 서버가 꺼진다. 프로그램은 그대로 두고 살피기만 멈춘다. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.race([Promise.allSettled([this.tail, this.sweeping]), Bun.sleep(7_000)]);
  }

  // ---- 안쪽: 켜기 ----
  private requireOn(projectId: string): void {
    const project = this.store.requireProject(projectId);
    if (project.archived || !flowOn(this.store, projectId, "programs")) throw new ApiError(409, ERROR_CODES.run_off.ko, "run_off");
  }

  /** 실제 경로로 팀장의 작업 폴더 안인지 보고, 작업본을 쓰는 프로젝트면 셸 명령과 같은 막기를 거친다. */
  private place(projectId: string, memberId: string | null, command: string, folder = "."): string {
    const project = this.store.requireProject(projectId), member = memberId ? this.store.getMember(memberId) : null, found = member ? this.store.getWorktreeForMember(member.id) : null;
    // 작업본을 치웠거나 이번에는 공용으로 열려 프로젝트 폴더에서 일하는 팀장이면 그 폴더에서 공용 규칙으로 켠다. 치우는 중(removing)이거나 세션이 작업본에 열린 팀장은 작업본으로 본다.
    const own = found && (found.state === "removed" || found.state === "active") && workFolder(this.store, member!) !== found.path ? null : found;
    const root = realish(own ? own.path : member?.cwd || project.cwd), cwd = realish(resolve(root, folder));
    let directory = false;
    try { directory = statSync(cwd).isDirectory(); } catch { directory = false; }
    if (!directory || !isInside(cwd, root) || (own && own.state !== "active")) throw new ApiError(400, ERROR_CODES.run_outside_folder.ko, "run_outside_folder");
    // 팀장이 없어진 작업본은 위에서 찾지 못한다. 치우는 중인 폴더에서는 켜지 않는다.
    const kept = this.store.listWorktrees(projectId, LIVE_WORKTREE_STATES).filter(wt => isInside(cwd, realish(wt.path)));
    if (kept.length && !kept.some(wt => wt.state === "active")) throw new ApiError(400, ERROR_CODES.run_outside_folder.ko, "run_outside_folder");
    if (own || this.store.worktreeModeOn(projectId)) {
      const commonDir = realish(join(project.cwd, ".git"));
      // 답을 받지 못한 결재를 추천안으로 먼저 하는 동안에는 올리기와 배포도 막는다(훅의 막기와 같은 조건).
      const provisional = own && member ? provisionalBook(this.store).blockOf(member.id) : null;
      const ctx: GitGuardCtx = { profile: own ? "own" : "shared", project: realish(project.cwd), commonDir, base: own?.baseRef ?? this.store.getWorktreeMode(projectId).base, remotes: configRemotes(commonDir),
        ...(own ? { worktree: root, outDir: realish(outPath(project.cwd, own.dir)), branch: own.branch, ...(member && member.cwd !== own.path ? { attached: true } : {}), ...(provisional ? { provisional } : {}) } : {}) };
      const verdict = judgeShell(command.replaceAll("{port}", String(RUN_LIMITS.portFrom)), cwd, ctx, textLang(this.store.getSettings().reportLanguage));
      if (!verdict.ok) throw new ApiError(403, verdict.reason, "run_command_blocked");
    }
    return cwd;
  }

  private allowed(row: Row | null, hash: string): boolean { return this.store.getSettings().permissionMode === "bypassPermissions" || row?.approved_hash === hash; }

  private checkLimits(memberId: string | null, except?: string): void {
    const rows = this.rows("SELECT * FROM member_runs WHERE state IN ('starting','running') AND job IS NULL").filter(row => row.id !== except);
    if (rows.length >= RUN_LIMITS.server || (memberId && rows.filter(row => row.member_id === memberId).length >= RUN_LIMITS.member)) throw new ApiError(409, ERROR_CODES.run_limit.ko, "run_limit");
  }

  private async busy(port: number): Promise<boolean> { return !!this.deps.reserved?.().includes(port) || await (this.deps.portBusy ?? portBusy)(port); }
  private async checkPort(port: number): Promise<void> { if (await this.busy(port)) throw new ApiError(409, ERROR_CODES.run_port_busy.ko, "run_port_busy"); }

  /** 지난번 번호를 다시 쓰고, 처음이면 다른 프로그램이 쓴 적 없는 번호부터 고른다. */
  private async pickPort(row: Row): Promise<number> {
    if (row.fixed_port && row.port) { await this.checkPort(row.port); return row.port; }
    const { portFrom, portTo } = RUN_LIMITS, inRange = (port: number | null): port is number => port !== null && port >= portFrom && port <= portTo;
    const others = this.rows("SELECT * FROM member_runs WHERE id <> ?", row.id), used = new Set(others.map(other => other.port)), taken = new Set(others.filter(other => this.active(other)).map(other => other.port));
    const all = Array.from({ length: portTo - portFrom + 1 }, (_, i) => portFrom + i);
    for (const port of new Set([...(inRange(row.port) ? [row.port] : []), ...all.filter(port => !used.has(port)), ...all])) if (!taken.has(port) && !await this.busy(port)) return port;
    throw new ApiError(409, ERROR_CODES.run_port_busy.ko, "run_port_busy");
  }

  /** 저장된 명령을 띄운다. serial 안에서만 부른다. */
  private async begin(id: string): Promise<void> {
    const row = this.need(id), job = row.job !== null;
    if (!job) this.checkLimits(row.member_id, id);
    // 화면이 없는 프로그램은 명령에 {port} 를 적었거나 포트를 정했을 때만 번호를 준다.
    const port = !job && (row.screen || row.fixed_port || row.command.includes("{port}")) ? await this.pickPort(row) : null;
    const path = await (this.path ??= (this.deps.loginPath ?? (async () => null))().catch(() => null));
    if (this.closed) throw new ApiError(503, ERROR_CODES.run_off.ko, "run_off");
    const shell = job ? await (this.shellEnv ??= (this.deps.loginEnv ?? (async () => null))().catch(() => null)) : null;
    const env = programEnv(shell ? { ...(this.deps.env ?? process.env), ...shell } : this.deps.env, { path: shell?.PATH ?? path, port }), launchedAt = this.now();
    // 띄우기 전에 적는다: 띄우고 나서 서버가 꺼져도 무엇을 켜려 했는지 남는다.
    this.write(id, { state: "starting", port, stop_reason: null, exit_code: null, pid: null, proc_started: null, boot_at: (this.deps.bootAt ?? bootTime)(), home: this.home, decision_id: null, started_at: launchedAt, last_used_at: launchedAt });
    let child: ChildProcess;
    let log = -1;
    // 무거운 빌드면 셸이 스스로 차례를 기다린다. 여기서 기다리면 다른 프로그램을 켜고 끄는 일이 모두 멈춘다.
    const build = job ? null : buildLane(this.store)?.program(row.member_id, row.command, row.cwd) ?? null, command = port === null ? row.command : row.command.replaceAll("{port}", String(port));
    try {
      log = this.openLog(id);
      child = spawn("/bin/zsh", ["-c", (job ? this.jobs.prefix(row) : build?.prefix ?? "") + command], { cwd: row.cwd, env, detached: true, stdio: ["ignore", log, log] });
    } catch (error) { if (build) buildLane(this.store)?.release(build.ticket); this.write(id, { state: "failed", stop_reason: "crashed" }); throw error; } finally { if (log >= 0) closeSync(log); }
    child.on("error", error => console.warn(`[runs] ${id}: 띄우지 못했습니다:`, error.message));
    if (!child.pid) { if (build) buildLane(this.store)?.release(build.ticket); this.write(id, { state: "failed", stop_reason: "crashed" }); throw new ApiError(500, "프로그램을 띄우지 못했습니다", "run_not_found"); }
    child.unref();
    this.write(id, { pid: child.pid, ...(job ? { state: "running" as const } : {}) });
    // 시작 시각을 읽기 전에 끝날 수도 있다. 그때는 묶음에 남은 것만 찾는다.
    const live: Live = { ref: { pid: child.pid, started: "" }, known: [], group: "held", child, exit: null, launchedAt, spawnedAt: Date.now(), stopping: false, waiting: 0, open: false, usedAt: launchedAt, ...(build ? { build: { ticket: build.ticket, held: true, waiting: build.waiting } } : {}) };
    this.live.set(id, live);
    child.once("exit", (code, signal) => {
      live.exit = { code, signal };
      if (!this.closed && !live.stopping) void this.serial(() => this.ended(id, live)).catch(error => console.warn(`[runs] ${id}: 끝난 것을 적지 못했습니다:`, (error as Error).message));
    });
    this.identify(id, live, await this.table.list([child.pid]));
    this.watch();
    if (job) void this.jobs.started(this.need(id)).catch(() => undefined);
  }
  /** 띄운 것의 시작 시각을 적는다. 끝난 것을 아직 받지 않은 우리 자식이라 그 번호는 아직 우리 것이다. 아는지(또는 이미 끝났는지)를 돌려준다. */
  private identify(id: string, live: Live, list: readonly Proc[] | null): boolean {
    if (live.ref.started || live.exit || !live.child) return true;
    const proc = list?.find(p => p.pid === live.ref.pid);
    if (!proc) return false;
    live.ref = { pid: proc.pid, started: proc.started };
    live.known = [live.ref];
    live.group = proc.pgid === proc.pid ? "held" : undefined;
    this.write(id, { proc_started: proc.started });
    return true;
  }

  /** 켜지거나 꺼질 때까지 기다린다. */
  private async settled(id: string, signal?: AbortSignal): Promise<void> {
    const until = Date.now() + (this.deps.readyMs ?? RUN_LIMITS.readyMs);
    for (let pause = 250; !this.closed && !signal?.aborted && Date.now() < until; pause = Math.min(1_000, pause * 1.5)) {
      if (this.row(id)?.state !== "starting") return;
      await Bun.sleep(pause);
      await this.probe(id);
      if (this.live.get(id)?.build?.held) return;
    }
  }

  private async measure(id: string, live: Live): Promise<{ pids: ReadonlySet<number>; listening: Listening[] } | null> {
    const [list, listening] = await Promise.all([this.table.list(), this.table.listening()]);
    if (!list || !listening || this.closed || this.live.get(id) !== live || !this.identify(id, live, list)) return null;
    const tree = liveTree(list, treeOf(live));
    if (tree.length && !live.exit) live.known = tree.map(p => ({ pid: p.pid, started: p.started }));
    return { pids: new Set(tree.map(p => p.pid)), listening };
  }

  /** 켜는 중인 것(과 아직 포트를 열지 않은 화면)을 본다. */
  private async probe(id: string): Promise<void> {
    const live = this.live.get(id);
    if (!live || live.exit || live.stopping) return;
    // 차례를 기다리는 셸은 아직 켜지지 않은 것이다. 켜진 시간은 차례가 된 때부터 센다.
    if (live.build?.held) { if (live.build.waiting()) return; live.build.held = false; live.launchedAt = this.now(); }
    const found = await this.measure(id, live), row = this.row(id);
    if (!found || !row || this.closed || this.live.get(id) !== live || live.exit || live.stopping || !["starting", "running"].includes(row.state)) return;
    const age = this.now() - live.launchedAt, mine = found.listening.filter(l => found.pids.has(l.pid)), ports = [...new Set(mine.map(l => l.port))].sort((a, b) => a - b);
    if (!found.pids.size) return;
    if (!row.screen) { if (row.state === "starting" && age >= 1_000) this.running(row, live, row.port, mine); return; }
    if (row.port !== null && ports.includes(row.port)) { if (row.state === "starting") this.running(row, live, row.port, mine); return; }
    const other = ports.find(port => !SIDE_PORTS.has(port)) ?? ports[0];
    if (other !== undefined && age >= OTHER_PORT_MS) this.running(row, live, other, mine);
    else if (row.state === "starting" && age >= NO_PORT_MS) this.running(row, live, null, mine);
  }
  private running(row: Row, live: Live, port: number | null, mine: readonly Listening[]): void {
    live.open = port !== null && mine.some(l => l.port === port && !LOOPBACK.has(l.host));
    this.write(row.id, { state: "running", port, ...(port === row.port ? {} : { fixed_port: 0 }) });
  }

  // ---- 안쪽: 묻기 ----
  private ask(id: string): void {
    const row = this.need(id), hash = programHash(row.command, row.cwd), command = maskSecrets(row.command).text;
    const fence = "`".repeat(Math.max(3, ...[...command.matchAll(/`+/g)].map(m => m[0].length + 1)));
    const member = (row.member_id ? this.store.getMember(row.member_id) : null) ?? this.store.getConductor(row.project_id);
    if (!member) throw new ApiError(404, ERROR_CODES.run_not_found.ko, "run_not_found");
    const params = { name: row.member_name, fence, command, folder: row.cwd };
    this.store.transaction(() => {
      const card = serverCards(this.store).ask({ kind: "run_start", target: { runId: id, hash }, decision: {
        projectId: row.project_id, memberId: member.id, who: member.name, title: this.store.renderText(textRef("card.run_start.title", params)), detail: "",
        options: [{ k: "on", label: this.store.renderText(textRef("card.run_start.option_on")) }, { k: "off", label: this.store.renderText(textRef("card.run_start.option_off")) }],
        texts: { text: textRef("card.run_start", params), options: { on: { label: textRef("card.run_start.option_on") }, off: { label: textRef("card.run_start.option_off") } } },
      } });
      this.store.createMessage({ projectId: row.project_id, memberId: member.id, who: member.name, kind: "질문", title: card.title, body: card.detail, decisionId: card.id });
      this.write(id, { state: "waiting", decision_id: card.id, stop_reason: null, exit_code: null });
    });
    this.watch();
  }
  /** 아직 답을 기다리는 카드가 있는가. 답을 맡아 켜는 중(running)이면 그것도 기다리는 것이다. */
  private asking(row: Row): boolean {
    if (!row.decision_id) return false;
    const card = serverCards(this.store).get(row.decision_id);
    return card?.state === "running" || (card?.state === "asked" && this.store.getDecision(row.decision_id)?.status === "open");
  }
  /** 카드에 보인 그대로인 줄. 명령·폴더가 달라졌거나 다른 카드로 바뀌었으면 null. */
  private asked(card: ServerCard<"run_start">): Row | null {
    const row = this.row(card.target.runId);
    return row?.state === "waiting" && row.decision_id === card.decisionId && programHash(row.command, row.cwd) === card.target.hash ? row : null;
  }

  // ---- 안쪽: 끄기 ----
  /** 켜진 것을 모두 끈다. 꺼진 것으로 적은 줄에서도 남은 것이 없을 때만 true. */
  private async stopRows(rows: Row[], reason: StopReason): Promise<boolean> {
    const done = await Promise.all(rows.filter(row => row.state === "waiting" || this.active(row)).map(row => this.stopRow(row, reason)));
    return done.every(Boolean) && await this.settledLost(rows);
  }
  private async settledLost(rows: Row[]): Promise<boolean> {
    const held = rows.filter(row => this.lost.has(row.id)), list = held.length ? await this.table.list() : [];
    if (!list) return false;
    for (const { id } of held) if (!liveTree(list, this.lost.get(id)!).length) this.lost.delete(id);
    return !held.some(row => this.lost.has(row.id));
  }
  /** 끈 것을 확인하면 true. 이미 꺼진 것도 true. serial 안에서만 부른다. */
  private async stopRow(row: Row, reason: StopReason, why: Extract<JobEnd, { how: "stopped" }>["why"] = reason === "member" ? "member" : reason === "worktree_removed" ? "closed" : "owner"): Promise<boolean> {
    if (jobQueued(row)) {
      this.write(row.id, { state: "stopped", stop_reason: reason });
      this.jobs.settle(row, { how: "stopped", why });
      return true;
    }
    if (row.state === "waiting") {
      if (row.decision_id) serverCards(this.store).withdraw(row.decision_id, textRef("card.run_start_gone"));
      this.write(row.id, { state: "stopped", stop_reason: reason, decision_id: null });
      return true;
    }
    const live = this.live.get(row.id);
    // 켜진 것으로 적혔는데 살피고 있지 않으면 아직 확인하지 못한 것이다. 다음 살피기가 이어받거나 꺼진 것으로 적는다.
    if (!live) { if (!this.active(row)) return true; this.unread = true; this.watch(); return false; }
    // 시작 시각을 아직 적지 못했으면 다시 읽는다. 그래도 모르면 껐다고 적지 않는다.
    if (!this.identify(row.id, live, live.ref.started || live.exit ? null : await this.table.list([live.ref.pid]))) return false;
    live.stopping = true;
    const [ok] = await stopTrees(this.table, [treeOf(live)], this.deps.stop);
    live.stopping = false;
    if (!ok) { if (live.exit) await this.ended(row.id, live); return false; }
    this.gone(row.id, { state: "stopped", stop_reason: reason, exit_code: null });
    if (row.job) this.jobs.settle(row, { how: "stopped", why });
    return true;
  }
  private gone(id: string, patch: Partial<Row>): void {
    const build = this.live.get(id)?.build;
    if (build) buildLane(this.store)?.release(build.ticket);
    this.live.delete(id);
    this.targets.delete(id);
    this.write(id, { ...patch, pid: null });
    for (const listener of this.stopped) { try { listener(id); } catch (error) { console.warn("[runs] 꺼진 뒤의 일을 하지 못했습니다:", (error as Error).message); } }
  }
  /** 스스로 끝났다. 같은 묶음에 남은 것(앞 프로세스만 끝난 것)도 정리한다. */
  private async ended(id: string, live: Live): Promise<void> {
    const row = this.row(id);
    if (this.closed || !row || this.live.get(id) !== live) return;
    // 맡긴 일은 셸에서 돌린 것과 같게 둔다: 스스로 끝나며 남긴 것(gradle 데몬 등)을 끄지 않는다. 데몬을 끄면 다음 빌드가 느려진다.
    if (row.job) {
      const code = live.exit ? exitCodeOf(live.exit) : this.jobs.exitCode(id);
      this.gone(id, { state: code === 0 ? "stopped" : "failed", stop_reason: code === 0 ? null : "crashed", exit_code: code });
      this.jobs.settle(this.need(id), { how: "exited", code });
      return;
    }
    live.stopping = true;
    const [ok] = await stopTrees(this.table, [treeOf(live)], this.deps.stop);
    if (!ok) this.lost.set(id, treeOf(live));
    const code = live.exit ? exitCodeOf(live.exit) : null;
    // 화면이 없는 프로그램이 0 으로 끝난 것은 할 일을 마친 것이다. 개발 서버가 끝난 것은 0 이어도 죽은 것으로 본다.
    const finished = code === 0 && !row.screen;
    this.gone(id, finished ? { state: "stopped", stop_reason: null, exit_code: 0 } : { state: "failed", stop_reason: "crashed", exit_code: code });
    if (!live.waiting) this.tell(row, finished ? textRef("run.ended", { name: row.name }) : textRef("run.crashed", { name: row.name, code: String(code ?? "?") }));
  }

  // ---- 안쪽: 이어받기와 살피기 ----
  /** 켜진 것으로 적힌 줄을 이어받는다. 목록이나 부팅 시각을 읽지 못하면 줄을 그대로 두고 다음 살피기에서 다시 한다. */
  private async adopt(tries = 4): Promise<void> {
    const rows = this.rows("SELECT * FROM member_runs WHERE state IN ('starting','running')").filter(row => !this.live.has(row.id)), ours = rows.filter(row => normalizeHome(row.home) === this.home && !jobQueued(row));
    if (this.rows("SELECT * FROM member_runs WHERE state = 'waiting' LIMIT 1").length) this.watch();
    // 돌던 맡긴 일이 먼저 자리를 쥔다. 살아 있는지 읽는 동안 기다리던 일이나 새 빌드가 빈 줄로 보고 시작하면 겹친다.
    for (const row of ours) if (row.job && !this.jobs.has(row.id)) this.jobs.readopt(row);
    // 줄에 선 채 서버가 꺼진 맡긴 일은 처음 맡긴 때로 다시 선다. 꺼지며 알리지 못한 끝도 지금 알린다.
    for (const row of rows) if (jobQueued(row) && normalizeHome(row.home) === this.home && !this.jobs.has(row.id)) { this.jobs.enter(row); this.watch(); }
    for (const row of this.jobs.untold()) if (normalizeHome(this.need(row.id).home) === this.home) this.jobs.settle(row, { how: "exited", code: row.exit_code });
    for (const row of rows) if (normalizeHome(row.home) !== this.home) this.write(row.id, { state: "stopped", stop_reason: "unknown", pid: null });
    const read = async () => ({ boot: (this.deps.bootAt ?? bootTime)(), list: await this.table.list() });
    let now = ours.length ? await read() : { boot: 0, list: [] };
    for (let again = 1; (!now.list || now.boot === null) && again < tries; again++) { await Bun.sleep(1_000); now = await read(); }
    const { boot, list } = now;
    this.unread = !list || boot === null;
    if (ours.length) this.watch();
    if (!list || boot === null) { if (tries > 1) console.warn("[runs] 이 Mac 의 프로세스 목록을 읽지 못해 켜 둔 프로그램을 아직 확인하지 못했습니다. 다시 확인합니다"); return; }
    for (const row of ours) {
      const proc = row.boot_at !== null && !rebooted(row, boot) ? recorded(list, row) : undefined;
      if (!proc) {
        const reboot = rebooted(row, boot), code = row.job ? this.jobs.exitCode(row.id) : null;
        // 끝난 것을 아는 맡긴 일이 남긴 것(gradle 데몬 등)은 서버가 떠 있을 때처럼 그대로 둔다(ended).
        const left = code === null ? doubtful(list, row, boot) : [];
        if (left.length) { this.lost.set(row.id, { root: refOf(left[0]!), known: left.map(refOf) }); console.warn(`[runs] ${row.id}: 켜 둔 프로그램인지 확인할 수 없는 프로세스가 남아 있어 끄지 않았습니다(pid ${left.map(p => p.pid).join(", ")})`); }
        if (row.job) this.jobs.abandon(row.id);
        this.write(row.id, { state: "stopped", stop_reason: reboot ? "reboot" : "unknown", pid: null, ...(code === null ? {} : { exit_code: code }) });
        if (row.job) this.jobs.settle(row, code === null ? { how: "lost", reboot } : { how: "exited", code });
        continue;
      }
      const live: Live = { ref: refOf(proc), known: [], group: "leader", child: null, exit: null, launchedAt: row.started_at ?? this.now(), spawnedAt: proc.startedAt, stopping: false, waiting: 0, open: false, usedAt: row.last_used_at ?? this.now() };
      live.known = liveTree(list, treeOf(live)).map(refOf);
      this.live.set(row.id, live);
    }
  }

  private watch(): void {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => void this.sweep(), this.deps.sweepMs ?? SWEEP_MS);
    this.timer.unref?.();
  }

  /** 켜졌거나 기다리는 것이 있는 동안 5초마다. */
  sweep(): Promise<void> {
    return this.sweeping ??= this.look().catch(error => { if (!this.closed) console.warn("[runs] 살피지 못했습니다:", (error as Error).message); }).finally(() => { this.sweeping = null; });
  }
  private async look(): Promise<void> {
    if (this.closed) return;
    this.jobs.look();
    const rows = this.rows("SELECT * FROM member_runs WHERE state IN ('waiting','starting','running')");
    if (!rows.length && !this.live.size) { if (this.timer) clearInterval(this.timer); this.timer = null; return; }
    if (this.unread) await this.serial(() => this.adopt(1));
    const adopted = [...this.live].filter(([, live]) => !live.child && !live.stopping), list = adopted.length ? await this.table.list() : [];
    // 이어받은 것은 끝나도 신호가 오지 않는다. 맨 앞이 끝난 뒤에도 남은 것을 알아보도록 자손을 늘 새로 적어 둔다.
    if (list) for (const [id, live] of adopted) {
      if (list.some(p => p.pid === live.ref.pid && p.started === live.ref.started)) live.known = liveTree(list, treeOf(live)).map(refOf);
      else await this.serial(() => this.ended(id, live));
    }
    for (const id of this.jobs.stale()) await this.serial(async () => { const row = this.row(id); if (row && jobQueued(row)) await this.stopRow(row, "idle", "gave_up"); });
    for (const { id, project_id } of rows) {
      const row = this.row(id), live = this.live.get(id);
      if (this.closed || !row) return;
      if (row.job && this.active(row)) {
        if (!this.on(project_id)) await this.serial(() => this.stopRow(this.need(id), "owner"));
        else if (live) { this.trimLog(id); this.jobs.checkQuiet(row, this.logTime(id)); }
        continue;
      }
      if (row.state === "waiting") {
        // '켜지 않기'로 답했거나 카드가 닫혔다. 그 답은 보통 결재 길로 가므로 여기서 맞춘다.
        if (!this.asking(row)) await this.serial(async () => { const now = this.row(id); if (now?.state === "waiting" && now.decision_id === row.decision_id && !this.asking(now)) this.write(id, { state: "stopped", stop_reason: "owner", decision_id: null }); });
        else if (!this.on(project_id)) await this.serial(() => this.stopRow(this.need(id), "owner"));
        continue;
      }
      if (!live) continue;
      if (!this.on(project_id)) { await this.serial(() => this.stopRow(this.need(id), "owner")); continue; }
      this.trimLog(id);
      const used = Math.max(row.last_used_at ?? 0, live.usedAt, this.logTime(id));
      if (this.now() - used >= (this.deps.idleMs ?? RUN_LIMITS.idleMs)) {
        await this.serial(async () => { const now = this.row(id); if (now && this.live.get(id) === live && await this.stopRow(now, "idle")) this.tell(row, textRef("run.idle", { name: row.name })); });
        continue;
      }
      if (used - (row.last_used_at ?? 0) >= 600_000) this.store.db.query("UPDATE member_runs SET last_used_at = ? WHERE id = ?").run(used, id);
      if (row.state === "starting" || (row.screen && row.port === null)) await this.probe(id);
    }
  }
  private on(projectId: string): boolean { return !this.store.getProject(projectId)?.archived && flowOn(this.store, projectId, "programs"); }

  // ---- 안쪽: 기록 파일 ----
  private logPath(id: string): string { return join(this.home, "runs", `${id}.log`); }
  private openLog(id: string): number {
    const dir = join(this.home, "runs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return openSync(this.logPath(id), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  }
  private logTime(id: string): number { try { return statSync(this.logPath(id)).mtimeMs; } catch { return 0; } }
  /** 프로그램이 이어 쓰는(O_APPEND) 파일이라 그 자리에서 줄인다. 줄이는 사이에 쓴 몇 줄은 잃을 수 있다. */
  private trimLog(id: string): void {
    try {
      if (statSync(this.logPath(id)).size <= RUN_LIMITS.logMax) return;
      const keep = this.tailBytes(id, RUN_LIMITS.logKeep), fd = openSync(this.logPath(id), constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
      try { ftruncateSync(fd, 0); writeSync(fd, keep.bytes); } finally { closeSync(fd); }
    } catch { /* 다음에 다시 한다 */ }
  }
  private tailBytes(id: string, max: number): { bytes: Buffer; cut: boolean } {
    const fd = openSync(this.logPath(id), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const size = fstatSync(fd).size, bytes = Buffer.alloc(Math.min(size, max));
      const got = readSync(fd, bytes, 0, bytes.length, size - bytes.length);
      return { bytes: bytes.subarray(0, got), cut: size > max };
    } finally { closeSync(fd); }
  }
  private readLog(id: string, lines: number): ProgramRunLogs {
    let read: { bytes: Buffer; cut: boolean };
    try { read = this.tailBytes(id, RUN_LIMITS.logKeep); } catch { return { text: "", cut: false }; }
    let text = read.bytes.toString("utf8");
    // 가운데서 잘린 첫 줄은 버린다: 비밀 값의 뒷부분만 남으면 가리지 못한다.
    if (read.cut) text = text.slice(text.indexOf("\n") + 1);
    const all = maskSecrets(stripAnsi(text).replace(/\r\n?/g, "\n")).text.replace(/\n+$/, "").split("\n");
    return { text: all.slice(-lines).join("\n"), cut: read.cut || all.length > lines };
  }

  // ---- 안쪽: 줄 ----
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private rows(sql: string, ...params: (string | number)[]): Row[] { return this.store.db.query<Row, (string | number)[]>(sql).all(...params); }
  private row(id: string): Row | null { return this.rows("SELECT * FROM member_runs WHERE id = ?", id)[0] ?? null; }
  private need(id: string): Row {
    const row = this.row(id);
    if (!row) throw new ApiError(404, ERROR_CODES.run_not_found.ko, "run_not_found");
    return row;
  }
  private active(row: Row): boolean { return row.state === "starting" || row.state === "running"; }
  private write(id: string, patch: Partial<Row>): void {
    const keys = Object.keys(patch) as (keyof Row)[];
    this.store.db.query(`UPDATE member_runs SET ${keys.map(key => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...keys.map(key => patch[key] ?? null), this.now(), id);
    const row = this.row(id);
    // 앱은 프로젝트 사건을 받으면 목록을 다시 읽는다. 새 사건 종류는 만들지 않는다.
    if (row && "state" in patch) this.store.touchProject(row.project_id);
  }
  private tell(row: Row, ref: ServerTextRef): void {
    if (this.closed || !row.member_id || !this.store.getMember(row.member_id) || this.store.getProject(row.project_id)?.archived) return;
    this.store.enqueue({ projectId: row.project_id, memberId: row.member_id, kind: "system", text: formatSystem(this.store.renderText(ref)), wake: false });
  }
  private view(row: Row, list?: readonly Proc[] | null): ProgramRun {
    const live = this.live.get(row.id), tree = list && live ? liveTree(list, treeOf(live)) : null;
    return { id: row.id, projectId: row.project_id, memberId: row.member_id, memberName: row.member_name, name: row.name, screen: row.screen === 1, port: row.port, state: row.state,
      ...(row.stop_reason && (row.state === "stopped" || row.state === "failed") ? { stopReason: row.stop_reason as StopReason } : {}), ...(row.exit_code !== null ? { exitCode: row.exit_code } : {}),
      startedAt: at(row.started_at), ...(live ? { bytes: tree?.length ? tree.reduce((sum, p) => sum + p.bytes, 0) : null } : {}), command: maskSecrets(row.command).text };
  }
}

// ---- run 도구의 답(agent-tools.ts FLOW_TOOLS.run) ----
const STATE_TEXT: Record<ProgramRun["state"], string> = { waiting: "대표의 답을 기다림", starting: "아직 켜지는 중", running: "켜짐", stopped: "꺼짐", failed: "스스로 꺼짐" };
function runLine(run: ProgramRun): string {
  return [`${run.name}: ${STATE_TEXT[run.state]}${run.exitCode !== undefined ? `(종료 코드 ${run.exitCode})` : ""}`,
    ...(run.port !== null && (run.state === "running" || run.state === "starting") ? [run.screen ? `http://localhost:${run.port}` : `포트 ${run.port}`] : [])].join(" · ");
}
/** 맡긴 일의 상태는 프로그램과 말이 다르다. */
function jobLine(run: ProgramRun): string {
  const state = { waiting: "", starting: "차례를 기다림", running: "도는 중", stopped: run.exitCode === undefined ? "멈춤" : "끝남", failed: "끝남" }[run.state];
  return `${run.name}(맡긴 일): ${state}${run.exitCode !== undefined ? `(종료 코드 ${run.exitCode})` : ""}`;
}
export async function runTool(store: Store, member: Member, args: RunToolArgs, signal?: AbortSignal): Promise<string> {
  const runs = programRuns(store);
  if (!runs) throw new ApiError(409, ERROR_CODES.run_off.ko, "run_off");
  const lineOf = (run: ProgramRun) => runs.isJob(run.id) ? jobLine(run) : runLine(run);
  if (args.action === "list") return (await runs.list(member.projectId, member.id)).map(lineOf).join("\n") || "켜 둔 프로그램이 없다";
  await runs.ready;
  if (args.action !== "start") {
    const found = runs.find(member.id, args.name);
    if (!found) throw new ApiError(404, args.name ? `그 이름의 프로그램이 없다: ${args.name}` : "name 을 적는다. 이름은 run list 로 본다", "run_not_found");
    if (args.action === "logs") {
      const log = await runs.logs(found.id, args.lines);
      return [lineOf(found), log.cut ? "(앞부분 줄임)" : "", log.text || "(기록 없음)"].filter(Boolean).join("\n");
    }
    if (args.action === "stop") return lineOf(await runs.stop(found.id, "member"));
    if (found.state === "running" || found.state === "starting") await runs.stop(found.id, "member");
    args = { ...args, name: found.name, ...(runs.isJob(found.id) ? { job: args.job ?? runs.jobKind(found.id) } : {}) };
  }
  if (args.job) return runs.startJob(member, { name: args.name!, command: args.command, cwd: args.cwd, job: args.job }, signal);
  const { run, already, open, tail } = await runs.start(member, { name: args.name!, command: args.command, cwd: args.cwd, screen: args.screen, port: args.port }, signal);
  if (run.state === "waiting") return `${run.name}: 대표에게 켜도 되는지 물었다. 허락하면 서버가 켠다. 답을 받은 뒤 run list 로 확인한다. 그동안 할 일이 없으면 턴을 끝낸다`;
  return [`${runLine(run)}${already ? " · 이미 켜져 있던 것이다" : ""}`,
    open ? "같은 네트워크의 다른 기기에도 열려 있다. 명령에서 --host 를 빼고 다시 켠다" : "",
    tail ? `기록 끝부분:\n${tail}` : ""].filter(Boolean).join("\n");
}

const services = new WeakMap<Database, ProgramRuns>();
/** 이 저장소의 켜 둔 프로그램. 서버(http.ts startServer)가 만든 동안에만 있다. */
export function programRuns(store: Pick<Store, "db">): ProgramRuns | null { return services.get(store.db) ?? null; }
export function installProgramRuns(store: Store, runs: ProgramRuns | null): void { if (runs) services.set(store.db, runs); else services.delete(store.db); }

/** 작업본 폴더를 지우기 전에 그 안에서 켠 프로그램을 끈다. 끄지 못했거나 끌 수 있는지 모르면 false. */
export async function stopProgramsIn(store: Store, folder: string): Promise<boolean> {
  const runs = programRuns(store);
  if (runs) return runs.stopInside(folder);
  const root = realish(folder);
  if (!store.db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'member_runs'").get()) return true;
  return !store.db.query<{ cwd: string }, []>("SELECT cwd FROM member_runs WHERE state IN ('starting','running')").all().some(row => isInside(row.cwd, root));
}

/**
 * 서버가 꺼진 뒤 그 홈에서 켜 둔 프로그램을 끈다(iamceo uninstall). 홈 잠금을 쥔 쪽만 부른다. pid 와 시작 시각이 모두 맞는 것만 끄고,
 * 확인할 수 없는 것은 건드리지 않고 unsure 에 이름을 적는다(없으면 칸도 없다).
 */
export async function stopRecordedPrograms(dbPath: string, home: string, deps: { table?: ProcessTable; bootAt?: () => number | null; stop?: StopOptions } = {}): Promise<{ stopped: number; failed: number; unsure?: string[] }> {
  const db = new Database(dbPath, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'member_runs'").get()) return { stopped: 0, failed: 0 };
    const table = deps.table ?? systemProcesses, rows = db.query<Row, []>("SELECT * FROM member_runs WHERE state IN ('starting','running')").all().filter(row => normalizeHome(row.home) === normalizeHome(home));
    // 차례를 기다리던 맡긴 일은 프로세스가 없다. 옛 판의 DB 에는 job 칸이 없어 값도 없다.
    for (const row of rows.filter(jobQueued)) db.query("UPDATE member_runs SET state = 'stopped', stop_reason = 'owner', updated_at = ? WHERE id = ?").run(Date.now(), row.id);
    rows.splice(0, rows.length, ...rows.filter(row => !jobQueued(row)));
    if (!rows.length) return { stopped: 0, failed: 0 };
    const list = await table.list(), boot = (deps.bootAt ?? bootTime)(), ours = list ? rows.filter(row => recorded(list, row)) : [];
    // 번호를 적기 전에 서버가 죽은 줄은 무엇을 찾아야 할지도 모른다.
    const unsure = rows.filter(row => !ours.includes(row) && (!list || (row.pid ? doubtful(list, row, boot).length > 0 : !rebooted(row, boot)))).map(row => row.pid ? `${row.name}(pid ${row.pid})` : row.name);
    const done = await stopTrees(table, ours.map(row => ({ root: { pid: row.pid!, started: row.proc_started! }, group: "leader" as const })), deps.stop);
    ours.forEach((row, i) => { if (done[i]) db.query("UPDATE member_runs SET state = 'stopped', stop_reason = 'owner', pid = NULL, updated_at = ? WHERE id = ?").run(Date.now(), row.id); });
    const stopped = done.filter(Boolean).length;
    return { stopped, failed: ours.length - stopped, ...(unsure.length ? { unsure } : {}) };
  } finally { db.close(); }
}
