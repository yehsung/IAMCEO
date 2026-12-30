// 0.4.0 의 이주 한 단계(판 33 → 34)와, 대화를 잃지 않고 33 으로 내리는 길. 명세는 0.4.0 의 1-2.
//
// - 표는 V34_TABLES 하나에 모은다(db.ts 의 MIGRATIONS[33]). 0.4.0 안에서 판 번호를 더 올리지 않는다. CREATE … IF NOT EXISTS 만 쓴다:
//   33 으로 내렸다가 다시 올리면 같은 글이 한 번 더 돌고, 그때 표와 줄은 그대로 남아 있어야 한다.
// - 있던 표에 더하는 칸은 ensureV34Columns 가 연다. 0.3.4 의 DB 는 33 이면서 request_item_links 가 없어(0.3.5 의 ensureChecksSchema 가 만든다)
//   이주 안에서 칸을 더하면 서버가 뜨지 못한다. openDb 가 ensureChecksSchema 뒤에 부른다.
// - 뒤 갈래가 고칠 것: 자기 표에 '내리면 안 되는 상태'가 새로 생기면 stepDownBlockers 에 줄을 더하고, 그 까닭과 할 일은 lifecycle/step-down.ts 의 BLOCKER_TEXT 에 적는다.
// - 프로젝트를 지우면 projects(id) 의 CASCADE 로 함께 지워진다. 파일·git ref·프로세스처럼 CASCADE 가 못 지우는 것은
//   http.ts 의 deleteArchivedProject 를 부르는 자리에서 먼저 정리한다.
import type { Database } from "bun:sqlite";
import { plainSchemaVersion } from "./artifact-pictures.ts";

export const V34_SCHEMA_VERSION = 34;

export const V34_TABLES = `
  -- 자동 검사(시각은 checks 식구와 같은 ISO 글자)
  CREATE TABLE IF NOT EXISTS decision_pieces (
    decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE, option_key TEXT NOT NULL,
    keep_id TEXT NOT NULL REFERENCES keep_texts(id) ON DELETE CASCADE,
    piece_start INTEGER NOT NULL, piece_end INTEGER NOT NULL, now_hash TEXT NOT NULL,
    member_id TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (decision_id, option_key, keep_id, piece_start, piece_end, now_hash));
  CREATE TABLE IF NOT EXISTS keep_cuts (
    keep_id TEXT NOT NULL REFERENCES keep_texts(id) ON DELETE CASCADE,
    start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
    source_id TEXT NOT NULL, quote_start INTEGER NOT NULL, quote_end INTEGER NOT NULL,
    added_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (keep_id, start_at, end_at));
  CREATE TABLE IF NOT EXISTS keep_links (
    keep_id TEXT NOT NULL REFERENCES keep_texts(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES request_items(id) ON DELETE CASCADE,
    added_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (keep_id, item_id));
  -- 서버가 실행하는 카드(시각은 ms)
  CREATE TABLE IF NOT EXISTS server_cards (
    decision_id TEXT PRIMARY KEY REFERENCES decisions(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,            -- merge | push | pr | run_start | draft_clear
    target_json TEXT NOT NULL,     -- 카드가 가리키는 대상(1-6)
    state TEXT NOT NULL,           -- asked | running | done | failed | closed
    error_code TEXT, result_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS server_cards_open ON server_cards(state, kind) WHERE state IN ('asked','running');
  -- 대표 글에 붙는, 대표 말이 아닌 자료
  CREATE TABLE IF NOT EXISTS message_context (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,            -- review | issue | github_thread
    payload_json TEXT NOT NULL, created_at INTEGER NOT NULL);
  -- 되돌리기
  CREATE TABLE IF NOT EXISTS turn_checkpoints (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL, member_name TEXT NOT NULL, cwd TEXT NOT NULL, worktree_id TEXT, run_id TEXT,
    label TEXT NOT NULL, pre_tree TEXT, post_tree TEXT, pre_head TEXT, post_head TEXT, skipped_json TEXT,
    state TEXT NOT NULL,           -- open | closed | missed | expired
    started_at INTEGER NOT NULL, ended_at INTEGER);
  CREATE INDEX IF NOT EXISTS turn_checkpoints_cwd ON turn_checkpoints(cwd, started_at);
  CREATE TABLE IF NOT EXISTS restores (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    checkpoint_id TEXT NOT NULL, cwd TEXT NOT NULL, safety_tree TEXT NOT NULL, files_json TEXT NOT NULL,
    state TEXT NOT NULL,           -- running | done | failed | undone
    created_at INTEGER NOT NULL, ended_at INTEGER);
  -- GitHub 에 올린 것
  CREATE TABLE IF NOT EXISTS github_targets (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,            -- push | pr
    repo TEXT NOT NULL, sha TEXT NOT NULL, branch TEXT NOT NULL, number INTEGER, url TEXT, title TEXT,
    member_id TEXT, worktree_id TEXT,
    state TEXT NOT NULL,           -- watching | passed | failed | merged | closed | stopped
    checks_json TEXT, threads_seen TEXT, returned INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER, error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  -- 켜 둔 프로그램
  CREATE TABLE IF NOT EXISTS member_runs (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id TEXT, member_name TEXT NOT NULL, name TEXT NOT NULL, command TEXT NOT NULL, cwd TEXT NOT NULL,
    screen INTEGER NOT NULL DEFAULT 1, port INTEGER, fixed_port INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL,           -- waiting | starting | running | stopped | failed
    stop_reason TEXT, exit_code INTEGER, pid INTEGER, proc_started TEXT, boot_at INTEGER, home TEXT NOT NULL,
    approved_hash TEXT, decision_id TEXT, started_at INTEGER, last_used_at INTEGER, updated_at INTEGER NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS member_runs_name ON member_runs(project_id, member_id, name);
  -- 예약(시각은 ms). 할 말은 대표 원문이고 제목만 AI 가 붙인다. 지우기는 state='removed' 다: 줄을 지우면 이미 들어간 글의 표시와 허락 판정이 사라진다.
  CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,                 -- sch_…
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,                 -- 60자까지. AI 가 붙인 짧은 이름(대표 말 아님)
    quote TEXT NOT NULL,                 -- 대표 원문에서 이 예약에 해당하는 부분
    source_ids_json TEXT NOT NULL,       -- 근거 대표 글 1~3개. 첫째가 quote 가 든 글
    repeat TEXT NOT NULL,                -- once | daily | weekdays | weekly | monthly
    local_date TEXT,                     -- once: YYYY-MM-DD
    weekdays_json TEXT,                  -- weekly: [1..7], 월=1
    month_day INTEGER,                   -- monthly: 1..31
    local_time TEXT NOT NULL,            -- HH:MM
    time_zone TEXT NOT NULL,             -- IANA
    next_at INTEGER,                     -- 다음 실행. done·missed·removed 는 NULL, paused 는 그대로 둔다
    state TEXT NOT NULL,                 -- active | paused | missed | done | removed
    revision INTEGER NOT NULL DEFAULT 1, -- 고칠 때와 한 번 예약이 끝나거나 놓쳤을 때 오른다. 되풀이가 한 번 돈 것으로는 오르지 않는다
    ever_repeat INTEGER NOT NULL DEFAULT 0, -- 한 번이라도 되풀이였으면 1. 다시 0 이 되지 않는다
    create_key TEXT NOT NULL,            -- 같은 부름을 두 번 만들지 않는 열쇠
    created_by TEXT NOT NULL,            -- 만든 직원 id
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS schedules_due ON schedules(next_at) WHERE state = 'active';
  CREATE INDEX IF NOT EXISTS schedules_project ON schedules(project_id, state);
  -- 예약의 실행 기록. 한 시각에 한 줄이라 두 번 돌지 않는다.
  CREATE TABLE IF NOT EXISTS schedule_runs (
    id TEXT PRIMARY KEY,                 -- sr_…
    schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    due_at INTEGER NOT NULL,             -- 원래 시각
    repeat TEXT NOT NULL,                -- 실행할 때의 되풀이 값. 나중에 예약을 고쳐도 바뀌지 않는다
    outcome TEXT NOT NULL,               -- sent | missed | skipped
    message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (schedule_id, due_at));
  CREATE UNIQUE INDEX IF NOT EXISTS schedule_runs_message ON schedule_runs(message_id) WHERE message_id IS NOT NULL;
  -- 비서가 먼저 건 말(시각은 ms): 아침 브리핑과 제안. 같은 것을 두 번 말하지 않게 한다.
  CREATE TABLE IF NOT EXISTS secretary_openers (
    id TEXT PRIMARY KEY,                 -- op_…
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                  -- briefing | suggestion
    key TEXT NOT NULL,                   -- briefing: 2026-12-25 / suggestion: stuck:rq_… 처럼 신호:대상
    local_date TEXT NOT NULL,            -- 하루 한 번을 세는 날(Mac 시간대)
    state TEXT NOT NULL,                 -- briefing: waiting | queued | sent | silent | empty | late | off. suggestion 은 sent 뿐
    facts_json TEXT NOT NULL,            -- 서버가 고른 사실. 제안이면 실제로 보인 물음과 할 일
    delivery_id TEXT,                    -- 브리핑을 실은 전달
    message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    answer TEXT,                         -- suggestion: yes | no | stop | said | late. NULL 은 답 없음
    answer_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (project_id, kind, key));
  CREATE INDEX IF NOT EXISTS secretary_openers_delivery ON secretary_openers(delivery_id) WHERE delivery_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS secretary_openers_message ON secretary_openers(message_id) WHERE message_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS secretary_openers_answer ON secretary_openers(answer_message_id) WHERE answer_message_id IS NOT NULL;
  -- 대표라는 사람에 대한 기억(시각은 ms). 서버 전체에 하나이고 프로젝트를 지워도 남는다. 지우면 text·quote 를 빈 글로 바꾼다.
  CREATE TABLE IF NOT EXISTS owner_memories (
    id TEXT PRIMARY KEY,                 -- om_…
    text TEXT NOT NULL,                  -- 비서에게 싣는 한 줄. 50자까지
    quote TEXT NOT NULL,                 -- 근거가 된 대표 말. 300자까지. AI 에게는 싣지 않는다
    source_message_id TEXT,              -- 외래키를 걸지 않는다(프로젝트를 지워도 기억은 남는다)
    edited_by_owner INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL,                 -- active | removed
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS owner_memories_active ON owner_memories(updated_at) WHERE state = 'active';
  -- 대표가 기억하라고 한 이 프로젝트의 사실(시각은 ms). 비서가 찾을 때만 나온다. 지우면 text·words·quote 를 빈 글로 바꾼다.
  CREATE TABLE IF NOT EXISTS project_notes (
    id TEXT PRIMARY KEY,                 -- pn_…
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    text TEXT NOT NULL,                  -- 120자까지. '인쇄소 담당자는 김 과장'
    words TEXT NOT NULL DEFAULT '',      -- 찾을 때 쓸 비슷한 말. 60자까지. AI 가 붙인다
    quote TEXT NOT NULL,                 -- 근거가 된 대표 말. 300자까지
    source_message_id TEXT,
    state TEXT NOT NULL,                 -- active | replaced | removed
    replaced_by TEXT,                    -- 이 줄을 대신한 줄
    revision INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS project_notes_active ON project_notes(project_id, updated_at) WHERE state = 'active';
  -- 비서가 찾은 기록의 열쇠. 답에 붙인 근거가 그 턴에 서버가 준 것인지 확인한다. 찾은 말과 기록의 글은 남기지 않는다.
  CREATE TABLE IF NOT EXISTS recall_hits (
    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    key TEXT NOT NULL,                   -- k…
    project_id TEXT NOT NULL,
    source_json TEXT NOT NULL,           -- MessageSource(shared/v040.ts)
    given_at INTEGER NOT NULL,           -- 마지막으로 이 열쇠를 준 때
    PRIMARY KEY (member_id, key));
`;

/** 있던 표에 더하는 칸. 모두 NULL 이 '해당 없음'이다. 이전 판 서버는 이 칸을 읽지 않는다. */
export const V34_COLUMNS: readonly (readonly [table: string, column: string, type: string])[] = [
  ["request_item_links", "text", "TEXT"], // 그 직원에게 맡길 때의 항목 이름
  ["delivery_dispatches", "channel", "TEXT"], // NULL 은 터미널 입력, 'hook' 은 끼워 넣음
  ["decisions", "provisional_json", "TEXT"], // DecisionProvisional(shared/v040.ts)
  ["decisions", "retired_at", "TEXT"], // 대표가 앱에서 그 답을 더는 따르지 않기로 한 때. 답과 기록은 그대로다
  ["messages", "owner_memory_json", "TEXT"], // MessageOwnerMemory(shared/v040.ts): 비서 글에 붙는 '기억했다' 표시
  ["messages", "recall_cuts_json", "TEXT"], // 대표가 잊으라고 해 비서에게 다시 싣지 않을 자리: [[시작, 끝], …](UTF-16) 또는 "all". 글은 담지 않는다
  ["messages", "recall_sources_json", "TEXT"], // MessageSource[](shared/v040.ts): 비서 글의 근거가 된 지난 기록
  ["owner_memories", "until_date", "TEXT"], // 끝나는 날(YYYY-MM-DD). NULL 이면 계속
  ["member_runs", "job", "TEXT"], // 0.5.0: 맡긴 일이면 heavy | alone. 줄에 선 동안은 state 가 starting 이고 started_at 이 비어 있다
  ["member_runs", "job_json", "TEXT"], // 0.5.0: JobNote(server/run-jobs.ts)
  ["project_notes", "edited_by_owner", "INTEGER"], // 대표가 앱에서 글을 고쳤으면 1. quote 는 고치기 전의 말이라 지금 글의 근거가 아니다
];

export function hasColumn(db: Database, table: string, column: string): boolean {
  return db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== null;
}
/** 기억했다는 표시의 칸이 있는가. 못 만든 DB 에서도 기억을 지우고 글을 남길 수 있어야 한다. */
export const hasOwnerMemoryMarks = (db: Database): boolean => hasColumn(db, "messages", "owner_memory_json");
const cutColumn = new WeakSet<Database>();
/** 대표가 잊으라고 한 자리를 적는 칸이 있는가. 있음만 기억한다. */
export function hasRecallCuts(db: Database): boolean {
  if (!cutColumn.has(db) && hasColumn(db, "messages", "recall_cuts_json")) cutColumn.add(db);
  return cutColumn.has(db);
}
const quoteColumn = new WeakSet<Database>();
/** 0.5.1: 대표가 답장한 원글을 적는 칸(messages.quote_message_id)이 있는가. 있음만 기억한다. */
export function hasMessageQuotes(db: Database): boolean {
  if (!quoteColumn.has(db) && hasColumn(db, "messages", "quote_message_id")) quoteColumn.add(db);
  return quoteColumn.has(db);
}
function hasTable(db: Database, table: string): boolean {
  return db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== null;
}

/** [db] 경고에 붙이는 까닭: SQLite·OS 의 오류 코드(SQLITE_FULL, SQLITE_BUSY …), 없으면 오류 종류와 번호. 오류 글은 적지 않는다. */
export function dbErrorCode(error: unknown): string {
  const { code, name, errno } = (error ?? {}) as { code?: unknown; name?: unknown; errno?: unknown };
  if (typeof code === "string" && code) return code;
  return [typeof name === "string" && name ? name : "error", ...(typeof errno === "number" ? [errno] : [])].join(" ");
}
/** '(다음 시작 때 다시 합니다, SQLITE_FULL)' */
export function retryNote(codes: Iterable<string>): string {
  return `(${["다음 시작 때 다시 합니다", ...codes].join(", ")})`;
}

/** 못 만들어도 서버는 뜬다. 돌려준 칸(`표.칸`)을 쓰는 기능은 능력 값을 false 로 두고, 다음 시작 때 다시 한다. */
export function ensureV34Columns(db: Database): string[] {
  const failed: string[] = [], why = new Set<string>();
  // 0.4.0 을 만드는 동안 먼저 34 가 된 시험 DB 에는 뒤에 더한 표가 없다.
  try { if (!hasTable(db, "recall_hits")) db.exec(V34_TABLES); }
  catch (error) { failed.push("recall_hits"); why.add(dbErrorCode(error)); }
  for (const [table, column, type] of V34_COLUMNS) {
    try { if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`); }
    catch (error) { failed.push(`${table}.${column}`); why.add(dbErrorCode(error)); }
  }
  if (failed.length) console.warn(`[db] 0.4.0 의 칸을 만들지 못했습니다${retryNote(why)}: ${failed.join(", ")}`);
  return failed;
}

/** 켜져 있는 예약의 수. 33 의 서버는 예약을 모르므로 돌지 않는다. 막지는 않고 내리기 전에 알린다(줄은 남아 다시 올리면 이어진다). */
export function activeSchedules(db: Database): number {
  return hasTable(db, "schedules") ? db.query<{ n: number }, []>("SELECT COUNT(*) n FROM schedules WHERE state = 'active'").get()!.n : 0;
}

export type StepDownBlocker = {
  code: "interject_unconfirmed" | "provisional_open" | "card_running" | "restore_running" | "program_running";
  count: number;
};

/**
 * 33 으로 내리면 안 되는 까닭. 0.3.5 는 이것들을 몰라 이어서 처리하지 못한다. 읽기만 한다.
 * - interject_unconfirmed: 끼워 넣은 글이 들어갔는지 아직 모른다. 0.3.5 는 터미널 입력으로 알고 찾다가 같은 글을 다시 보낼 수 있다.
 * - provisional_open: 추천안으로 먼저 하기로 했거나 하고 있다. 0.3.5 에는 본판에 넣지 못하게 막는 것이 없다.
 * - card_running·restore_running: 서버가 하던 일의 끝을 확인해야 한다. - program_running: 켜 둔 프로그램을 끌 사람이 없어진다.
 */
export function stepDownBlockers(db: Database): StepDownBlocker[] {
  const count = (code: StepDownBlocker["code"], ready: boolean, sql: string): StepDownBlocker =>
    ({ code, count: ready ? db.query<{ n: number }, []>(sql).get()!.n : 0 });
  return [
    count("interject_unconfirmed", hasColumn(db, "delivery_dispatches", "channel"), `SELECT COUNT(*) n FROM delivery_dispatches d WHERE d.channel = 'hook' AND (
      d.transport_state IN ('prepared','write_started','unknown') OR (d.transport_state = 'accepted' AND EXISTS (
        SELECT 1 FROM delivery_dispatch_items i JOIN delivery_recovery r ON r.delivery_id = i.delivery_id
        WHERE i.dispatch_id = d.id AND r.phase IN ('checking','waiting','retry_wait','needs_owner')
          AND NOT EXISTS (SELECT 1 FROM delivery_dispatch_items j JOIN delivery_dispatches later ON later.id = j.dispatch_id
            WHERE j.delivery_id = i.delivery_id AND later.rowid > d.rowid))))`),
    count("provisional_open", hasColumn(db, "decisions", "provisional_json"), `SELECT COUNT(*) n FROM decisions
      WHERE provisional_json IS NOT NULL AND json_valid(provisional_json) AND json_extract(provisional_json, '$.state') IN ('waiting','running')`),
    count("card_running", hasTable(db, "server_cards"), "SELECT COUNT(*) n FROM server_cards WHERE state = 'running'"),
    count("restore_running", hasTable(db, "restores"), "SELECT COUNT(*) n FROM restores WHERE state = 'running'"),
    count("program_running", hasTable(db, "member_runs"), "SELECT COUNT(*) n FROM member_runs WHERE state IN ('starting','running')"),
  ].filter(blocker => blocker.count > 0);
}

/** 줄에 남은 아침 브리핑을 거둔다. 33 의 서버는 보통 소식으로 보내는데, 그 턴에 도구를 막는 장치가 없다. 이미 넣기 시작한 것은 두고 전달 확인에 맡긴다. */
function withdrawBriefings(db: Database): WithdrawnBriefing[] {
  if (!hasTable(db, "secretary_openers")) return [];
  const left = db.query<{ opener: string; delivery: string }, []>(`SELECT o.id AS opener, d.id AS delivery FROM secretary_openers o JOIN deliveries d ON d.id = o.delivery_id
    WHERE o.kind = 'briefing' AND o.state = 'queued' AND d.status IN ('queued','held') AND NOT EXISTS (SELECT 1 FROM delivery_dispatch_items i JOIN delivery_dispatches x ON x.id = i.dispatch_id
      WHERE i.delivery_id = d.id AND x.transport_state IN ('write_started','unknown','accepted'))`).all();
  const withdrawn: WithdrawnBriefing[] = [];
  for (const { opener, delivery } of left) {
    withdrawn.push({ opener, delivery, before: db.query<BriefingBefore, [string]>(`SELECT d.status, d.hold_reason, d.last_error, r.phase, r.reason, r.next_check_at
      FROM deliveries d LEFT JOIN delivery_recovery r ON r.delivery_id = d.id WHERE d.id = ?`).get(delivery)! });
    db.query("UPDATE deliveries SET status = 'failed', last_error = '이전 판으로 내려 아침 브리핑을 거뒀습니다' WHERE id = ?").run(delivery);
    db.query("UPDATE delivery_recovery SET phase = 'stopped', reason = 'withdrawn', next_check_at = NULL, version = version + 1 WHERE delivery_id = ?").run(delivery);
    db.query("UPDATE secretary_openers SET state = 'off', updated_at = ? WHERE id = ?").run(Date.now(), opener);
  }
  return withdrawn;
}
interface BriefingBefore { status: string; hold_reason: string | null; last_error: string | null; phase: string | null; reason: string | null; next_check_at: string | null }
/** 내리며 거둔 아침 브리핑과 그 앞의 상태. 되돌리기가 실패해 원래대로 돌릴 때 쓴다. */
export interface WithdrawnBriefing { opener: string; delivery: string; before: BriefingBefore }
/** withdrawBriefings 를 되돌린다. 거둔 뒤 누가 바꾼 줄은 그대로 둔다. */
export function restoreBriefings(db: Database, withdrawn: readonly WithdrawnBriefing[]): void {
  for (const { opener, delivery, before } of withdrawn) {
    if (!db.query("UPDATE deliveries SET status = ?, hold_reason = ?, last_error = ? WHERE id = ? AND status = 'failed'").run(before.status, before.hold_reason, before.last_error, delivery).changes) continue;
    if (before.phase !== null) db.query("UPDATE delivery_recovery SET phase = ?, reason = ?, next_check_at = ?, version = version + 1 WHERE delivery_id = ? AND phase = 'stopped' AND reason = 'withdrawn'")
      .run(before.phase, before.reason, before.next_check_at, delivery);
    db.query("UPDATE secretary_openers SET state = 'queued', updated_at = ? WHERE id = ? AND state = 'off'").run(Date.now(), opener);
  }
}

/**
 * 판 번호만 33(자료 그림을 파일로 옮긴 DB 면 1033)으로 되돌린다. 표·칸·줄은 그대로 두고, 줄에 남은 아침 브리핑만 거둔다. 서버가 멈춰 있고 홈 잠금을 쥔 쪽만 부른다.
 * 판과 함께 바뀌어야 하는 것은 `together` 에 넣는다. 같은 거래라 도중에 꺼지거나 실패하면 둘 다 바뀌지 않는다.
 */
export function stepDownTo33(db: Database, together?: () => void): WithdrawnBriefing[] {
  // db.transaction() 을 쓰지 않는다: 닫은 뒤에도 연결이 반쯤 남아, 이어서 DB 파일을 옮기는 되돌리기와 부딪힌다(tests/lifecycle-upgrade.test.ts withStore).
  db.exec("BEGIN IMMEDIATE");
  try {
    const stored = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version, plain = plainSchemaVersion(stored);
    if (plain !== V34_SCHEMA_VERSION) throw new Error(`판 ${plain} 의 DB 는 33 으로 내릴 수 없습니다`);
    const blockers = stepDownBlockers(db);
    if (blockers.length) throw new Error(`33 으로 내리지 못합니다: ${blockers.map(blocker => `${blocker.code} ${blocker.count}`).join(", ")}`);
    together?.();
    const withdrawn = withdrawBriefings(db);
    db.exec(`PRAGMA user_version = ${stored - 1}`);
    db.exec("COMMIT");
    return withdrawn;
  } catch (error) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
