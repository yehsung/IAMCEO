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
`;

/** 있던 표에 더하는 칸. 모두 NULL 이 '해당 없음'이다. 이전 판 서버는 이 칸을 읽지 않는다. */
export const V34_COLUMNS: readonly (readonly [table: string, column: string, type: string])[] = [
  ["request_item_links", "text", "TEXT"], // 그 직원에게 맡길 때의 항목 이름
  ["delivery_dispatches", "channel", "TEXT"], // NULL 은 터미널 입력, 'hook' 은 끼워 넣음
  ["decisions", "provisional_json", "TEXT"], // DecisionProvisional(shared/v040.ts)
];

function hasColumn(db: Database, table: string, column: string): boolean {
  return db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== null;
}
function hasTable(db: Database, table: string): boolean {
  return db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== null;
}

/** 못 만들어도 서버는 뜬다. 돌려준 칸(`표.칸`)을 쓰는 기능은 능력 값을 false 로 두고, 다음 시작 때 다시 한다. */
export function ensureV34Columns(db: Database): string[] {
  const failed: string[] = [];
  for (const [table, column, type] of V34_COLUMNS) {
    try { if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`); }
    catch { failed.push(`${table}.${column}`); }
  }
  if (failed.length) console.warn(`[db] 0.4.0 의 칸을 만들지 못했습니다(다음 시작 때 다시 합니다): ${failed.join(", ")}`);
  return failed;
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

/**
 * 판 번호만 33(자료 그림을 파일로 옮긴 DB 면 1033)으로 되돌린다. 표·칸·줄은 그대로 둔다. 서버가 멈춰 있고 홈 잠금을 쥔 쪽만 부른다.
 * 판과 함께 바뀌어야 하는 것은 `together` 에 넣는다. 같은 거래라 도중에 꺼지거나 실패하면 둘 다 바뀌지 않는다.
 */
export function stepDownTo33(db: Database, together?: () => void): void {
  // db.transaction() 을 쓰지 않는다: 닫은 뒤에도 연결이 반쯤 남아, 이어서 DB 파일을 옮기는 되돌리기와 부딪힌다(tests/lifecycle-upgrade.test.ts withStore).
  db.exec("BEGIN IMMEDIATE");
  try {
    const stored = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version, plain = plainSchemaVersion(stored);
    if (plain !== V34_SCHEMA_VERSION) throw new Error(`판 ${plain} 의 DB 는 33 으로 내릴 수 없습니다`);
    const blockers = stepDownBlockers(db);
    if (blockers.length) throw new Error(`33 으로 내리지 못합니다: ${blockers.map(blocker => `${blocker.code} ${blocker.count}`).join(", ")}`);
    together?.();
    db.exec(`PRAGMA user_version = ${stored - 1}`);
    db.exec("COMMIT");
  } catch (error) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
