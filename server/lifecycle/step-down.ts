// DB 를 판 34 에서 33 으로 내린다(`iamceo db step-down 33`, `iamceo rollback`, 자동 되돌리기가 함께 쓴다).
// 34 는 표와 칸을 더하기만 했으므로 0.3.5 가 이 DB 를 그대로 쓴다. 업그레이드 앞의 사본으로 돌아가면 그 뒤의 대화가 사라진다.
// 막는 까닭을 고르는 것은 db-v34.ts 의 stepDownBlockers, 그 까닭을 사람 말로 적는 것은 아래 BLOCKER_TEXT 다. 하나를 더하면 둘 다 고친다.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { plainSchemaVersion } from "../artifact-pictures.ts";
import { say } from "../cli-text.ts";
import { activeSchedules, restoreBriefings, stepDownBlockers, stepDownTo33, V34_SCHEMA_VERSION, type StepDownBlocker, type WithdrawnBriefing } from "../db-v34.ts";
import { normalizeHome, type HomeOwner } from "../home-owner.ts";
import { LifecycleError } from "./launchd.ts";

export const STEP_DOWN_TARGET = V34_SCHEMA_VERSION - 1;

const BLOCKER_TEXT: Record<StepDownBlocker["code"], (count: number) => string> = {
  interject_unconfirmed: n => say(`일하는 중인 팀원에게 바로 전한 글 ${n}개가 들어갔는지 아직 확인하지 못했습니다. 서버를 켜 두었다가 몇 분 뒤 다시 하세요. '확인 필요'로 남은 글은 앱에서 먼저 처리하세요.`,
    `${n} message(s) sent into a running turn are not confirmed yet. Leave the server running for a few minutes and try again. Settle the ones marked as needing a check in the app first.`),
  provisional_open: n => say(`추천안으로 먼저 진행하기로 한 결재가 ${n}건 있습니다. 앱에서 답하거나 답할 때까지 기다리게 한 뒤 다시 하세요.`,
    `${n} decision(s) are going ahead with the recommendation. Answer them in the app, or have them wait for you, and try again.`),
  card_running: n => say(`서버가 처리하고 있는 결재가 ${n}건 있습니다. 서버를 켜 두고 끝난 뒤 다시 하세요.`,
    `The server is still carrying out ${n} decision(s). Leave it running until they finish and try again.`),
  restore_running: n => say(`파일을 되돌리는 중인 것이 ${n}건 있습니다. 서버를 켜 두고 끝난 뒤 다시 하세요.`,
    `${n} file restore(s) are still running. Leave the server running until they finish and try again.`),
  program_running: n => say(`켜 둔 프로그램이 ${n}개 있습니다. --stop-programs 를 붙이면 끄고 내립니다.`,
    `${n} program(s) are still running. Add --stop-programs to stop them first.`),
};
export const blockerLine = (blocker: StepDownBlocker): string => BLOCKER_TEXT[blocker.code](blocker.count);

/** 막는 것이 있어 내리지 않았다. 아무것도 바뀌지 않았다. */
export class StepDownBlocked extends LifecycleError {
  constructor(readonly blockers: StepDownBlocker[]) {
    super(`${say("DB 를 0.3.4 가 쓰는 판 33 으로 내리지 못했습니다. 아무것도 바꾸지 않았습니다.", "The database could not be lowered to version 33 (used by 0.3.4). Nothing was changed.")}\n${blockers.map(b => `  · ${blockerLine(b)}`).join("\n")}`);
  }
}

export interface StepDownPlan {
  /** 지금 user_version 과 내린 뒤의 값(그림 표시 1000 은 그대로 둔다). */
  from: number;
  to: number;
  blockers: StepDownBlocker[];
  /** 대표의 답을 기다리는 올리기·PR 카드. 0.3.5 에서는 보통 결재가 되고 그 버튼 글이 허락으로 쓰인다. */
  uploads: { id: string; title: string }[];
  /** 켜져 있는 예약의 수. 내린 판에서는 돌지 않는다. 막지 않는다. */
  schedules: number;
  /** 비서가 있는 DB 인가. 0.3.0 보다 낮은 판은 비서를 몰라 이 DB 를 제대로 쓰지 못한다. */
  secretary: boolean;
}

/** 비서가 있을 때만 보이는 한 줄. 없으면 null. */
export const secretaryLine = (secretary: boolean): string | null => secretary
  ? say("0.3.0 보다 낮은 판에서는 비서를 쓸 수 없습니다. 그 판으로 돌아가려면 이 명령 대신 업그레이드 앞의 DB 사본을 쓰세요.", "Versions before 0.3.0 can't work with an assistant. To go back to one of those, use the database copy from before the upgrade instead of this command.") : null;

/** 내리면 돌지 않는 예약이 있을 때만 보이는 한 줄. 없으면 null. */
export const schedulesLine = (count: number): string | null => count
  ? say(`예약 ${count}개는 내린 판에서 실행되지 않습니다. 다시 올리면 이어집니다.`, `${count} scheduled task(s) won't run on the earlier version. They pick up again after you upgrade.`) : null;

const userVersion = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

/** 이 DB 를 내릴 수 있는가. 판 34 가 아니면 null. 읽기만 한다(서버가 켜져 있어도 된다). */
export function planStepDown(path: string): StepDownPlan | null {
  if (!existsSync(path)) return null;
  // -shm 없이 남은 WAL DB 는 읽기 전용으로 못 연다(runtime.ts databaseSchema 와 같은 까닭).
  let db = new Database(path, { readonly: true });
  try {
    try { userVersion(db); }
    catch (error) {
      if ((error as { code?: string }).code !== "SQLITE_CANTOPEN") throw error;
      db.close();
      db = new Database(path, { readwrite: true, create: false });
    }
    db.exec("PRAGMA busy_timeout = 5000");
    const from = userVersion(db);
    if (plainSchemaVersion(from) !== V34_SCHEMA_VERSION) return null;
    return { from, to: from - 1, blockers: stepDownBlockers(db), uploads: openUploads(db), schedules: activeSchedules(db), secretary: !!db.query("SELECT 1 FROM members WHERE kind = 'secretary' LIMIT 1").get() };
  } finally { db.close(); }
}

function openUploads(db: Database): StepDownPlan["uploads"] {
  return db.query<{ id: string; title: string }, []>(`SELECT d.id, d.title FROM server_cards c JOIN decisions d ON d.id = c.decision_id
    WHERE c.kind IN ('push','pr') AND c.state = 'asked' AND d.status = 'open' ORDER BY c.created_at, d.id`).all();
}

export interface StepDownOptions {
  /** 켜 둔 프로그램을 끈다. 없으면 program_running 이 막는다. */
  stopPrograms?: boolean;
  /** 열린 올리기·PR 카드를 닫는다. */
  closeUploads?: boolean;
}
export interface StepDownDeps { processes?: ProgramProcesses; sleep?: (ms: number) => Promise<unknown>;
  /** 프로그램을 끈 뒤 바로 부른다(그 뒤에 멈춰도 몇 개를 껐는지 말할 수 있게). */
  stopped?: (count: number) => void }
export interface StepDownResult {
  from: number;
  to: number;
  closed: number;
  stopped: number;
  /** 내린 것을 되돌린다(판 번호, 닫은 카드, 거둔 아침 브리핑). 끈 프로그램은 다시 켜지 않는다. 홈 잠금을 쥔 채 부른다. */
  undo: () => void;
}

/** 홈 잠금을 쥔 쪽만 부른다(서버가 꺼져 있다는 증거). 막는 것이 있으면 StepDownBlocked 를 던지고 아무것도 바꾸지 않는다. */
export async function stepDownDatabase(owner: HomeOwner, options: StepDownOptions = {}, deps: StepDownDeps = {}): Promise<StepDownResult> {
  const path = join(owner.home, "iamceo.db");
  const plan = planStepDown(path);
  if (!plan) throw new LifecycleError(say(`판 ${V34_SCHEMA_VERSION} 의 DB 가 아니어서 내리지 않았습니다: ${path}`, `Not a version ${V34_SCHEMA_VERSION} database, so nothing was lowered: ${path}`));
  const other = plan.blockers.filter(blocker => blocker.code !== "program_running" || !options.stopPrograms);
  if (other.length) throw new StepDownBlocked(plan.blockers);
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA foreign_keys = ON");
    const stopped = options.stopPrograms ? await stopPrograms(db, owner.home, deps) : 0;
    if (stopped) deps.stopped?.(stopped);
    const left = stepDownBlockers(db), stuck = left.find(blocker => blocker.code === "program_running");
    if (stuck && options.stopPrograms) throw new LifecycleError(say(`켜 둔 프로그램 ${stuck.count}개를 끄지 못해 DB 를 내리지 않았습니다. 활성 상태 보기에서 끈 뒤 다시 하세요.`,
      `${stuck.count} program(s) could not be stopped, so the database was not lowered. Quit them in Activity Monitor and try again.`));
    if (left.length) throw new StepDownBlocked(left);
    // 카드 닫기와 판 번호를 한 거래에 넣는다. 판만 내려간 채 꺼지면 다시 불러도 '이미 33' 이라 카드를 닫을 길이 없다.
    let closed: string[] = [];
    const withdrawn = stepDownTo33(db, () => { if (options.closeUploads) closed = closeUploads(db, plan.uploads.map(card => card.id)); });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return { from: plan.from, to: plan.to, closed: closed.length, stopped, undo: () => putBack(path, plan, closed, withdrawn) };
  } finally { db.close(); }
}

/** 카드만 닫는다. Store 를 쓰지 않는다: 이 프로세스에 DB 연결이 남으면 이어지는 되돌리기와 부딪힌다(db-v34.ts stepDownTo33). */
function closeUploads(db: Database, ids: string[]): string[] {
  const english = (() => {
    try { return JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'reportLanguage'").get()?.value ?? "null") === "en"; } catch { return false; }
  })();
  const reason = english ? "Closed because the server went back to an earlier version" : "이전 버전으로 되돌리면서 닫았습니다";
  const closed: string[] = [], at = new Date().toISOString();
  for (const id of ids) {
    const changed = db.query("UPDATE decisions SET status = 'closed', close_reason = ?, closed_by = '시스템', closed_at = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(reason, at, at, id).changes;
    if (!changed) continue;
    db.query("UPDATE server_cards SET state = 'closed', updated_at = ? WHERE decision_id = ?").run(Date.now(), id);
    closed.push(id);
  }
  return closed;
}

function putBack(path: string, plan: StepDownPlan, closed: string[], withdrawn: WithdrawnBriefing[]): void {
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("BEGIN IMMEDIATE");
    try {
      if (userVersion(db) === plan.to) db.exec(`PRAGMA user_version = ${plan.from}`);
      for (const id of closed) {
        const reopened = db.query("UPDATE decisions SET status = 'open', close_reason = NULL, closed_by = NULL, closed_at = NULL, updated_at = ? WHERE id = ? AND status = 'closed'").run(new Date().toISOString(), id).changes;
        if (reopened) db.query("UPDATE server_cards SET state = 'asked', updated_at = ? WHERE decision_id = ? AND state = 'closed'").run(Date.now(), id);
      }
      restoreBriefings(db, withdrawn);
      db.exec("COMMIT");
    } catch (error) { if (db.inTransaction) db.exec("ROLLBACK"); throw error; }
  } finally { db.close(); }
}

// ---- 켜 둔 프로그램 끄기(member_runs) ----
/** 프로세스 보기와 끄기. 시험은 가짜를 넣는다. */
export interface ProgramProcesses {
  /** 그 프로세스가 시작한 시각(member_runs.proc_started 와 견준다). 없으면 null. */
  startedAt(pid: number): string | null;
  /** 그 프로세스 묶음에 신호를 보낸다. */
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
}

/**
 * member_runs.proc_started 의 모양은 `ps -o lstart=`(LC_ALL=C, TZ=UTC)의 글 그대로다. 프로그램을 켜는 쪽(process-tree.ts)과 글자까지 같아야
 * 여기서 같은 프로세스인지 알아본다. pid 만 같으면 다시 쓰인 번호일 수 있다.
 */
export function processStartedAt(pid: number): string | null {
  const result = Bun.spawnSync(["/bin/ps", "-o", "lstart=", "-p", String(pid)], { env: { LC_ALL: "C", TZ: "UTC", PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  return result.exitCode === 0 ? result.stdout.toString().trim() || null : null;
}

const realProcesses: ProgramProcesses = {
  startedAt: processStartedAt,
  // 프로그램은 자기 묶음의 맨 앞으로 띄운다(detached). 묶음 전체에 보낸다.
  signal(pid, signal) { try { process.kill(-pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; } },
};

/** 이 홈에서 켜 둔 채 지금도 도는 프로그램의 이름. 프로그램 기록이 없거나 읽을 수 없는 DB 면 빈 목록(상한 DB 를 사본으로 되돌리는 길을 막지 않는다). */
export function runningPrograms(path: string, home: string, processes: ProgramProcesses = realProcesses): string[] {
  if (!existsSync(path)) return [];
  try { return readRunningPrograms(path, home, processes); } catch { return []; }
}
function readRunningPrograms(path: string, home: string, processes: ProgramProcesses): string[] {
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'member_runs'").get()) return [];
    return db.query<{ name: string; pid: number | null; proc_started: string | null; home: string }, []>("SELECT name, pid, proc_started, home FROM member_runs WHERE state IN ('starting','running') ORDER BY rowid").all()
      .filter(row => {
        if (row.pid === null || row.pid <= 1 || normalizeHome(row.home) !== normalizeHome(home)) return false;
        const started = processes.startedAt(row.pid);
        return started !== null && (row.proc_started === null || started === row.proc_started);
      }).map(row => row.name);
  } finally { db.close(); }
}
/** DB 를 사본으로 되돌리기 앞에 켜 둔 프로그램을 끈다. 끈 수를 준다. 홈 잠금을 쥔 쪽만 부른다. path: 끊긴 되돌리기가 이미 옆으로 빼 둔 DB. */
export async function stopRunningPrograms(owner: HomeOwner, deps: StepDownDeps = {}, path = join(owner.home, "iamceo.db")): Promise<number> {
  const db = new Database(path, { readwrite: true, create: false });
  try { db.exec("PRAGMA busy_timeout = 5000"); return await stopPrograms(db, owner.home, deps); } finally { db.close(); }
}

/** 적힌 프로그램을 끈다. 끄지 못한 것은 줄을 그대로 두어 막는 까닭으로 남는다. 다른 홈에서 켠 줄(DB 사본)은 손대지 않고 꺼진 것으로 적는다. */
async function stopPrograms(db: Database, home: string, deps: StepDownDeps): Promise<number> {
  const processes = deps.processes ?? realProcesses, sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const rows = db.query<{ id: string; pid: number | null; proc_started: string | null; home: string }, []>("SELECT id, pid, proc_started, home FROM member_runs WHERE state IN ('starting','running')").all();
  let stopped = 0;
  for (const row of rows) {
    const pid = row.pid, ours = pid !== null && pid > 1 && normalizeHome(row.home) === home;
    // 시작 시각을 적기 전에 서버가 죽은 줄은 같은 프로세스인지 알 수 없다. 끄지도, 꺼졌다고 적지도 않는다.
    if (ours && row.proc_started === null && processes.startedAt(pid) !== null) continue;
    const alive = () => ours && row.proc_started !== null && processes.startedAt(pid) === row.proc_started;
    if (alive()) {
      processes.signal(pid!, "SIGTERM");
      for (let waited = 0; waited < 5_000 && alive(); waited += 250) await sleep(250);
      if (alive()) { processes.signal(pid!, "SIGKILL"); await sleep(250); }
      if (alive()) continue;
    }
    db.query("UPDATE member_runs SET state = 'stopped', stop_reason = 'owner', pid = NULL, updated_at = ? WHERE id = ?").run(Date.now(), row.id);
    stopped++;
  }
  return stopped;
}
