// 0.4.0 의 이주(판 34)와 33 으로 내리는 길(server/db-v34.ts, server/lifecycle/step-down.ts, iamceo db step-down).
// 옛 판은 두 가지로 본다: 이 저장소에 그 커밋이 있으면 진짜 옛 코드(git archive), 언제나 도는 것은 지금 코드의 이주를 33 까지만 남긴 흉내.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dbCommand, type DbCommandDeps } from "../bin/db-commands.ts";
import { PICTURE_SCHEMA_FENCE } from "../server/artifact-pictures.ts";
import { Bus } from "../server/bus.ts";
import { ensureLiveIndexes, ensureUsageTables, MIGRATIONS, openDb } from "../server/db.ts";
import { activeSchedules, ensureV34Columns, stepDownBlockers, stepDownTo33, V34_COLUMNS, V34_TABLES, type StepDownBlocker } from "../server/db-v34.ts";
import { acquireHomeOwner } from "../server/home-owner.ts";
import { processStartedAt, stepDownDatabase } from "../server/lifecycle/step-down.ts";
import { Store } from "../server/store.ts";

setDefaultTimeout(120_000);
const root = resolve(import.meta.dir, "..");
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-v34-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const TABLES = [...V34_TABLES.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(match => match[1]!);
const CHECKS = ["request_item_links", "request_items", "keep_waivers", "keep_texts", "check_runs", "agent_tool_shapes"];
const version = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
const has = (db: Database, table: string) => db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== null;
const columns = (db: Database, table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map(row => row.name);
function raw<T>(path: string, read: (db: Database) => T): T {
  const db = new Database(path);
  try { return read(db); } finally { db.close(); }
}
/** 34 의 모양이 갖춰졌는가: 판 번호, 새 표 모두, 더한 칸 모두, 정합성. */
function expectV34(db: Database, stored = 34): void {
  expect(version(db)).toBe(stored);
  expect(TABLES.filter(table => !has(db, table))).toEqual([]);
  expect(V34_COLUMNS.filter(([table, column]) => !columns(db, table).includes(column))).toEqual([]);
  expect(db.query("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
}

/** 옛 판의 DB 에 넣는 견본(모두 지어낸 글). 옛 코드에서도 도는 Store 부르기만 쓴다. */
const SEED = `

const db = openDb(path), store = new Store(db, new Bus());
const project = store.createProject({ name: "시범 웹", cwd: "/private/tmp/iamceo-v34-work" });
const lead = store.createMember({ projectId: project.id, handle: "lead", name: "총괄", kind: "conductor" });
const worker = store.createMember({ projectId: project.id, handle: "pay", name: "결제 연동", kind: "worker" });
const message = store.createMessage({ projectId: project.id, mine: true, kind: "지시", body: "첫 화면 글자를 키워 줘" });
const open = store.createDecision({ projectId: project.id, memberId: worker.id, who: "결제 연동", title: "어느 색으로 할까요?", options: [{ k: "a", label: "파랑" }, { k: "b", label: "초록" }], rec: "a" });
const answered = store.createDecision({ projectId: project.id, memberId: worker.id, who: "결제 연동", title: "글자 크기", options: [{ k: "a", label: "크게" }, { k: "b", label: "그대로" }] });
store.answerDecision(answered.id, { choice: "a", note: "조금만" });
db.close();
console.log(JSON.stringify({ projectId: project.id, workerId: worker.id, leadId: lead.id, messageId: message.id, openId: open.id, answeredId: answered.id }));
process.exit(0);`;
type Seed = { projectId: string; workerId: string; leadId: string; messageId: string; openId: string; answeredId: string };
const imports = (code: string) => `import { openDb, MIGRATIONS } from ${JSON.stringify(join(code, "server", "db.ts"))};
import { Store } from ${JSON.stringify(join(code, "server", "store.ts"))};
import { Bus } from ${JSON.stringify(join(code, "server", "bus.ts"))};
const path = process.argv.at(-1);\n`;
function runCode<T>(code: string, script: string, path: string): { code: number; value: T | null; stderr: string } {
  const result = Bun.spawnSync([process.execPath, "-e", imports(code) + script, path], { cwd: code, env: process.env, stdout: "pipe", stderr: "pipe" });
  const line = result.stdout.toString().trim().split("\n").at(-1) ?? "";
  return { code: result.exitCode, value: line ? JSON.parse(line) as T : null, stderr: result.stderr.toString() };
}
function seed(code: string, path: string): Seed {
  const made = runCode<Seed>(code, SEED, path);
  if (made.code !== 0) throw new Error(made.stderr);
  return made.value!;
}

const gitHas = (rev: string) => Bun.spawnSync(["git", "-C", root, "cat-file", "-e", `${rev}^{commit}`], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
/** 그 커밋의 서버 코드. 의존성은 이 작업 폴더의 것을 쓴다. */
const extracted = new Map<string, string>();
function codeAt(rev: string): string {
  const known = extracted.get(rev);
  if (known && existsSync(known)) return known;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-v34-code-")));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  const made = Bun.spawnSync(["/bin/sh", "-c", `git -C "$1" archive "$2" server shared bin vendor/herdr-core package.json | tar -x -C "$3"`, "sh", root, rev, dir], { stdout: "ignore", stderr: "pipe" });
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  extracted.set(rev, dir);
  return dir;
}
/** 0.3.4 는 공개한 태그, 0.3.5 는 이 판이 갈라져 나온 커밋이다. 얕은 복제본(CI)에는 없을 수 있어 그때는 건너뛴다. */
const V034 = "v0.3.4", V035 = "9a62e22";

/** 0.3.4 의 모양: 판은 33 인데 0.3.5 의 자동 검사 표가 없다. 34 의 것도 모두 없앤다. */
function shape034(path: string): Seed {
  const made = seed(root, path);
  raw(path, db => {
    db.exec("PRAGMA foreign_keys = OFF");
    for (const table of [...TABLES, ...CHECKS]) db.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const [table, column] of V34_COLUMNS) if (has(db, table)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    db.exec("PRAGMA user_version = 33");
  });
  return made;
}
function shape035(path: string): Seed {
  const made = seed(root, path);
  raw(path, db => {
    db.exec("PRAGMA foreign_keys = OFF");
    for (const table of TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const [table, column] of V34_COLUMNS) if (!TABLES.includes(table)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    db.exec("PRAGMA user_version = 33");
  });
  return made;
}
function expectSeed(path: string, made: Seed): void {
  const db = openDb(path);
  try {
    expectV34(db);
    const store = new Store(db, new Bus());
    expect(store.getMessage(made.messageId)?.body).toBe("첫 화면 글자를 키워 줘");
    expect(store.getDecision(made.openId)).toMatchObject({ status: "open", title: "어느 색으로 할까요?" });
    expect(store.getDecision(made.answeredId)).toMatchObject({ choice: "a", note: "조금만" });
  } finally { db.close(); }
}

describe("33 → 34", () => {
  test("이주는 IF NOT EXISTS 로 만드는 것뿐이고, 새 DB 가 34 의 모양을 갖춘다", () => {
    expect(MIGRATIONS).toHaveLength(34);
    expect(MIGRATIONS[33]).toBe(V34_TABLES);
    const statements = V34_TABLES.replace(/--.*$/gm, "").split(";").map(part => part.trim()).filter(Boolean);
    expect(statements.filter(sql => !/^CREATE (TABLE|INDEX|UNIQUE INDEX) IF NOT EXISTS /.test(sql))).toEqual([]);
    expect(TABLES).toEqual(["decision_pieces", "keep_cuts", "keep_links", "server_cards", "message_context", "turn_checkpoints", "restores", "github_targets", "member_runs", "schedules", "schedule_runs", "secretary_openers", "owner_memories", "project_notes", "recall_hits"]);
    const db = openDb(join(temp(), "new.db"));
    try { expectV34(db); } finally { db.close(); }
  });

  test("0.3.5 의 모양에서 올린다. 이주 앞 사본은 33 이고, 두 번 열어도 같다", () => {
    const dir = temp(), path = join(dir, "iamceo.db"), made = shape035(path);
    expectSeed(path, made);
    const backups = () => readdirSync(dir).filter(name => name.includes(".pre-v33-") && name.endsWith(".bak"));
    expect(backups()).toHaveLength(1);
    expect(raw(join(dir, backups()[0]!), version)).toBe(33);
    expectSeed(path, made);
    expect(backups()).toHaveLength(1);
  });

  test("0.3.4 의 모양(33 이지만 자동 검사 표가 없다)에서 바로 올린다", () => {
    const path = join(temp(), "iamceo.db"), made = shape034(path);
    raw(path, db => expect(CHECKS.filter(table => has(db, table))).toEqual([]));
    expectSeed(path, made);
    expectSeed(path, made);
    // 새 표가 가리키는 자동 검사 표도 그때 생겨, 새 줄을 넣고 지울 수 있다.
    const db = openDb(path);
    try {
      db.query("INSERT INTO keep_texts (id, project_id, source_kind, source_id, source_hash, kind, start_at, end_at, added_by, created_at, updated_at) VALUES ('kt_1', ?, 'message', ?, 'h', 'full', 0, 3, 'x', '', '')").run(made.projectId, made.messageId);
      db.query("INSERT INTO decision_pieces VALUES (?, 'a', 'kt_1', 0, 3, 'h', ?, '')").run(made.openId, made.workerId);
      expect(db.query("DELETE FROM keep_texts WHERE id = 'kt_1'").run().changes).toBeGreaterThan(0);
      expect(db.query("SELECT COUNT(*) n FROM decision_pieces").get()).toEqual({ n: 0 });
    } finally { db.close(); }
  });

  test.skipIf(!gitHas(V034))("진짜 0.3.4 코드가 만든 DB 에서 바로 올린다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(codeAt(V034), path);
    raw(path, db => { expect(version(db)).toBe(33); expect(has(db, "request_items")).toBe(false); });
    expectSeed(path, made);
  });
  test.skipIf(!gitHas(V035))("진짜 0.3.5 코드가 만든 DB 에서 올린다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(codeAt(V035), path);
    raw(path, db => { expect(version(db)).toBe(33); expect(has(db, "request_items")).toBe(true); });
    expectSeed(path, made);
  });

  test("자료 그림을 옮긴 DB(1033)는 1034 가 된다", () => {
    const path = join(temp(), "iamceo.db");
    shape035(path);
    raw(path, db => db.exec(`PRAGMA user_version = ${PICTURE_SCHEMA_FENCE + 33}`));
    const db = openDb(path);
    try { expectV34(db, PICTURE_SCHEMA_FENCE + 34); } finally { db.close(); }
  });

  test("칸을 더하지 못해도 던지지 않고 못 만든 칸을 알린다", () => {
    const db = new Database(":memory:");
    const warn = console.warn; console.warn = () => {};
    try {
      db.exec("CREATE TABLE decisions (id TEXT)");
      expect(ensureV34Columns(db)).toEqual(["request_item_links.text", "delivery_dispatches.channel", "messages.owner_memory_json", "messages.recall_cuts_json", "messages.recall_sources_json"]);
      expect(columns(db, "decisions")).toEqual(["id", "provisional_json", "retired_at"]);
      expect(ensureV34Columns(db)).toHaveLength(5);
    } finally { console.warn = warn; db.close(); }
  });

  test("프로젝트를 지우면 새 표의 줄도 모두 지워진다. 대표에 대한 기억만 남는다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(root, path), db = openDb(path);
    try {
      fill(db, made);
      for (const table of TABLES) expect(db.query(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({ n: 1 });
      const store = new Store(db, new Bus());
      db.query("UPDATE projects SET archived = 1 WHERE id = ?").run(made.projectId);
      store.deleteArchivedProject(made.projectId);
      for (const table of TABLES) expect({ table, ...db.query<{ n: number }, []>(`SELECT COUNT(*) n FROM ${table}`).get()! }).toEqual({ table, n: table === "owner_memories" ? 1 : 0 });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally { db.close(); }
  });
});

/** 새 표마다 줄 하나, 더한 칸과 0.3.5 가 모르는 값까지. 막는 상태는 없다. */
function fill(db: Database, made: Seed): void {
  const p = made.projectId;
  db.query("INSERT INTO request_items (id, project_id, n, source_kind, source_id, source_hash, text, created_at, updated_at) VALUES ('it_1', ?, 1, 'message', ?, 'h', '글자 키우기', '', '')").run(p, made.messageId);
  db.query("INSERT INTO request_item_links (item_id, delivery_id, member_id, created_at, text) VALUES ('it_1', 'del_1', ?, '', '첫 화면 글자')").run(made.workerId);
  db.query("INSERT INTO keep_texts (id, project_id, source_kind, source_id, source_hash, kind, start_at, end_at, added_by, created_at, updated_at) VALUES ('kt_1', ?, 'message', ?, 'h', 'full', 0, 5, 'x', '', '')").run(p, made.messageId);
  db.query("INSERT INTO keep_waivers (keep_id, piece_start, piece_end, now_hash, source_kind, source_id, quote_start, quote_end, member_id, created_at) VALUES ('kt_1', 0, 2, 'n', 'decision_choice', ?, 0, 2, ?, '')").run(made.answeredId, made.workerId);
  db.query("INSERT INTO decision_pieces VALUES (?, 'a', 'kt_1', 0, 2, 'n', ?, '')").run(made.openId, made.workerId);
  db.exec("INSERT INTO keep_cuts VALUES ('kt_1', 0, 2, 'msg', 0, 2, 'x', '')");
  db.exec("INSERT INTO keep_links VALUES ('kt_1', 'it_1', 'x', '')");
  db.query("INSERT INTO server_cards VALUES (?, ?, 'push', '{}', 'asked', NULL, NULL, 1, 1)").run(made.openId, p);
  db.query("INSERT INTO message_context VALUES (?, ?, 'review', '{}', 1)").run(made.messageId, p);
  db.query("INSERT INTO turn_checkpoints (id, project_id, member_id, member_name, cwd, label, state, started_at) VALUES ('ck', ?, ?, 'x', '/x', 'x', 'closed', 1)").run(p, made.workerId);
  db.query("INSERT INTO restores VALUES ('rs', ?, 'ck', '/x', 't', '[]', 'done', 1, 2)").run(p);
  db.query("INSERT INTO github_targets (id, project_id, kind, repo, sha, branch, state, created_at, updated_at) VALUES ('gt', ?, 'push', 'a/b', 's', 'main', 'watching', 1, 1)").run(p);
  db.query("INSERT INTO member_runs (id, project_id, member_id, member_name, name, command, cwd, state, home, updated_at) VALUES ('run', ?, ?, 'x', 'web', 'x', '/x', 'stopped', '/x', 1)").run(p, made.workerId);
  db.query(`INSERT INTO schedules (id, project_id, title, quote, source_ids_json, repeat, local_time, time_zone, next_at, state, create_key, created_by, created_at, updated_at)
    VALUES ('sch_1', ?, '아침 정리', '매일 9시에 정리해 줘', ?, 'daily', '09:00', 'Asia/Seoul', 100, 'active', 'k', ?, 1, 1)`).run(p, JSON.stringify([made.messageId]), made.leadId);
  db.query("INSERT INTO schedule_runs VALUES ('sr_1', 'sch_1', ?, 50, 'daily', 'sent', ?, 51)").run(p, made.messageId);
  db.query("INSERT INTO secretary_openers VALUES ('op_1', ?, 'briefing', '2026-12-25', '2026-12-25', 'sent', '{}', 'dl_x', ?, NULL, NULL, 1, 1)").run(p, made.messageId);
  db.query("INSERT INTO owner_memories (id, text, quote, source_message_id, state, created_at, updated_at) VALUES ('om_1', '보고는 짧게', '앞으로 보고는 짧게', ?, 'active', 1, 1)").run(made.messageId);
  db.query("UPDATE owner_memories SET until_date = '2026-12-31'").run();
  db.query("INSERT INTO project_notes (id, project_id, text, words, quote, source_message_id, state, created_at, updated_at) VALUES ('pn_1', ?, '인쇄소 담당자는 김 과장', '인쇄 업체', '인쇄소 담당자는 김 과장이야. 기억해 줘', ?, 'active', 1, 1)").run(p, made.messageId);
  db.query("INSERT INTO recall_hits VALUES (?, 'k1', ?, '{}', 1)").run(made.workerId, p);
  db.query("UPDATE messages SET recall_cuts_json = '[[0,3]]', recall_sources_json = '[]' WHERE id = ?").run(made.messageId);
  db.query("UPDATE messages SET owner_memory_json = ? WHERE id = ?").run(JSON.stringify({ id: "om_1", change: "added", text: "보고는 짧게" }), made.messageId);
  db.query("UPDATE decisions SET provisional_json = ? WHERE id = ?").run(JSON.stringify({ state: "confirmed", choice: "a" }), made.answeredId);
}

/** 옛 코드로 연 DB 를 읽어 본다. */
const READ_OLD = `
const { checksBook } = await import("./server/checks/book.ts");
const db = openDb(path), store = new Store(db, new Bus());
const id = db.query("SELECT id FROM projects WHERE name = '시범 웹'").get().id;
const state = store.projectState(id), decisions = db.query("SELECT id FROM decisions ORDER BY rowid").all().map(r => store.getDecision(r.id));
console.log(JSON.stringify({ supported: MIGRATIONS.length, version: db.query("PRAGMA user_version").get().user_version, messages: state.messages.length, decisions: decisions.map(d => [d.title, d.status, d.choice]),
  waivers: checksBook(store).waivers("kt_1").map(w => w.sourceKind), keeps: checksBook(store).keeps(id).length, integrity: db.query("PRAGMA integrity_check").get().integrity_check }));
db.close();
process.exit(0);`;
const AS_33 = "MIGRATIONS.length = 33;\n";
const expectReadable = (read: { code: number; value: unknown; stderr: string }) => {
  expect(read.code, read.stderr).toBe(0);
  expect(read.value).toEqual({ supported: 33, version: 33, messages: expect.any(Number), decisions: [["어느 색으로 할까요?", "open", null], ["글자 크기", "answered", "a"]],
    waivers: ["decision_choice"], keeps: 1, integrity: "ok" });
  expect((read.value as { messages: number }).messages).toBeGreaterThan(0);
};

describe("34 → 33", () => {
  test("옛 코드는 34 를 열지 않고, 33 으로 내리면 새 값이 남은 채로 읽고 쓴다. 다시 올려도 줄이 그대로다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(root, path);
    let db = openDb(path);
    fill(db, made);
    db.close();
    const refused = runCode(root, AS_33 + READ_OLD, path);
    expect(refused.code).not.toBe(0);
    raw(path, open => { stepDownTo33(open); expect(version(open)).toBe(33); });
    expectReadable(runCode(root, AS_33 + READ_OLD, path));
    db = openDb(path);
    try {
      expectV34(db);
      for (const table of TABLES) expect(db.query(`SELECT COUNT(*) n FROM ${table}`).get()).toEqual({ n: 1 });
    } finally { db.close(); }
  });

  test("33 → 34 → 33 → 34: 예약과 실행 기록, 비서가 먼저 건 말, 기억과 가린 자리가 글자까지 남고, 다시 올려도 같은 시각을 두 번 적을 수 없다", () => {
    const path = join(temp(), "iamceo.db"), made = shape035(path);
    raw(path, db => { expect(version(db)).toBe(33); expect(activeSchedules(db)).toBe(0); });
    let db = openDb(path);
    fill(db, made);
    const rows = (from: Database) => [from.query("SELECT * FROM schedules").all(), from.query("SELECT * FROM schedule_runs").all(),
      from.query("SELECT * FROM secretary_openers").all(), from.query("SELECT * FROM owner_memories").all(), from.query("SELECT * FROM project_notes").all(), from.query("SELECT recall_cuts_json, recall_sources_json FROM messages WHERE recall_cuts_json IS NOT NULL").all(), from.query("SELECT owner_memory_json FROM messages WHERE owner_memory_json IS NOT NULL").all()];
    const before = rows(db);
    db.close();
    raw(path, open => {
      expect(activeSchedules(open)).toBe(1);
      expect(stepDownBlockers(open)).toEqual([]);
      stepDownTo33(open);
      expect(version(open)).toBe(33);
      expect(rows(open)).toEqual(before);
    });
    expectReadable(runCode(root, AS_33 + READ_OLD, path));
    db = openDb(path);
    try {
      expectV34(db);
      expect(rows(db)).toEqual(before);
      expect(() => db.query("INSERT INTO schedule_runs VALUES ('sr_2', 'sch_1', ?, 50, 'daily', 'sent', NULL, 52)").run(made.projectId)).toThrow("UNIQUE");
      // 글을 지워도 실행 기록은 남는다(같은 시각에 다시 돌지 않게).
      db.query("DELETE FROM messages WHERE id = ?").run(made.messageId);
      expect(db.query("SELECT due_at, message_id FROM schedule_runs").get()).toEqual({ due_at: 50, message_id: null });
    } finally { db.close(); }
  });

  test("줄에 남은 아침 브리핑은 거두고, 이미 쓰기 시작한 것과 다른 글은 둔다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(root, path), db = openDb(path);
    const store = new Store(db, new Bus()), add = (kind: "news" | "instruction") => store.enqueue({ projectId: made.projectId, memberId: made.workerId, kind, wake: true, text: "글" }).id;
    const left = add("news"), started = add("news"), other = add("instruction");
    for (const [key, id] of [["2026-12-01", left], ["2026-12-02", started]] as const)
      db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, delivery_id, created_at, updated_at) VALUES (?, ?, 'briefing', ?, ?, 'queued', '{}', ?, 1, 1)").run(`op_${key}`, made.projectId, key, key, id);
    db.query(`INSERT INTO delivery_dispatches (id, project_id, member_id, bundle_marker, cli, backend, generation, terminal_identity_json, baseline_json, wire_text, wire_sha256, transport_state, created_at, updated_at)
      VALUES ('d_started', ?, ?, 'd_started', 'claude', 'core', 0, '{}', '{}', '', '', 'write_started', '', '')`).run(made.projectId, made.workerId);
    db.query("INSERT INTO delivery_dispatch_items (dispatch_id, delivery_id, ordinal) VALUES ('d_started', ?, 0)").run(started);
    db.close();
    raw(path, open => {
      stepDownTo33(open);
      expect([left, started, other].map(id => open.query<{ status: string }, [string]>("SELECT status FROM deliveries WHERE id = ?").get(id)!.status)).toEqual(["failed", "queued", "queued"]);
      expect(open.query("SELECT key, state FROM secretary_openers ORDER BY key").all()).toEqual([{ key: "2026-12-01", state: "off" }, { key: "2026-12-02", state: "queued" }]);
      expect(open.query("SELECT phase, reason FROM delivery_recovery WHERE delivery_id = ?").get(left)).toEqual({ phase: "stopped", reason: "withdrawn" });
    });
  });

  test.skipIf(!gitHas(V035))("진짜 0.3.5 코드로 연다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(root, path), db = openDb(path);
    fill(db, made);
    db.close();
    expect(runCode(codeAt(V035), READ_OLD, path).code).not.toBe(0);
    raw(path, stepDownTo33);
    expectReadable(runCode(codeAt(V035), READ_OLD, path));
  });

  test("그림 표시가 있으면 1033 이 되고, 34 가 아닌 판은 내리지 않는다", () => {
    const db = openDb(":memory:");
    try {
      db.exec(`PRAGMA user_version = ${PICTURE_SCHEMA_FENCE + 34}`);
      stepDownTo33(db);
      expect(version(db)).toBe(PICTURE_SCHEMA_FENCE + 33);
      expect(() => stepDownTo33(db)).toThrow("판 33");
      db.exec("PRAGMA user_version = 35");
      expect(() => stepDownTo33(db)).toThrow("판 35");
      expect(version(db)).toBe(35);
    } finally { db.close(); }
  });

  test("막는 것 다섯을 저마다 센다. 하나라도 있으면 내리지 않는다", () => {
    const path = join(temp(), "iamceo.db"), made = seed(root, path), db = openDb(path);
    try {
      fill(db, made);
      expect(stepDownBlockers(db)).toEqual([]);
      const store = new Store(db, new Bus());
      const delivery = store.enqueue({ projectId: made.projectId, memberId: made.workerId, kind: "instruction", text: "단추를 왼쪽으로" });
      const envelope = (id: string, state: string, channel: string | null) => {
        db.query(`INSERT INTO delivery_dispatches (id, project_id, member_id, bundle_marker, cli, backend, generation, terminal_identity_json, baseline_json, wire_text, wire_sha256, transport_state, created_at, updated_at, channel)
          VALUES (?, ?, ?, ?, 'claude', 'core', 0, '{}', '{}', '', '', ?, ?, '', ?)`).run(id, made.projectId, made.workerId, id, state, id, channel);
        db.query("INSERT INTO delivery_dispatch_items (dispatch_id, delivery_id, ordinal) VALUES (?, ?, 0)").run(id, delivery.id);
      };
      const phase = (value: string) => db.query("UPDATE delivery_recovery SET phase = ? WHERE delivery_id = ?").run(value, delivery.id);
      const codes = () => stepDownBlockers(db).map(blocker => [blocker.code, blocker.count]);
      const blocked = (code: StepDownBlocker["code"]) => {
        expect(codes()).toEqual([[code, 1]]);
        expect(() => stepDownTo33(db)).toThrow(code);
        expect(version(db)).toBe(34);
      };
      // 터미널 입력으로 보낸 봉투는 0.3.5 도 안다.
      envelope("d1", "write_started", null);
      expect(codes()).toEqual([]);
      db.exec("UPDATE delivery_dispatches SET channel = 'hook'");
      for (const state of ["prepared", "write_started", "unknown"]) { db.query("UPDATE delivery_dispatches SET transport_state = ?").run(state); blocked("interject_unconfirmed"); }
      db.exec("UPDATE delivery_dispatches SET transport_state = 'accepted'");
      for (const value of ["checking", "waiting", "retry_wait", "needs_owner"]) { phase(value); blocked("interject_unconfirmed"); }
      phase("resolved");
      expect(codes()).toEqual([]);
      // 거절된 뒤 터미널로 다시 보낸 것은 0.3.5 가 이어서 확인한다.
      phase("checking");
      envelope("d2", "accepted", null);
      expect(codes()).toEqual([]);
      phase("resolved");

      for (const state of ["waiting", "running"]) { db.query("UPDATE decisions SET provisional_json = ? WHERE id = ?").run(JSON.stringify({ state }), made.openId); blocked("provisional_open"); }
      for (const value of [JSON.stringify({ state: "held" }), "{깨진 글", null]) { db.query("UPDATE decisions SET provisional_json = ? WHERE id = ?").run(value, made.openId); expect(codes()).toEqual([]); }

      db.exec("UPDATE server_cards SET state = 'running'"); blocked("card_running");
      db.exec("UPDATE server_cards SET state = 'done'; UPDATE restores SET state = 'running'"); blocked("restore_running");
      db.exec("UPDATE restores SET state = 'undone'");
      for (const state of ["starting", "running"]) { db.query("UPDATE member_runs SET state = ?").run(state); blocked("program_running"); }
      db.exec("UPDATE member_runs SET state = 'waiting'");
      expect(codes()).toEqual([]);
      stepDownTo33(db);
      expect(version(db)).toBe(33);
    } finally { db.close(); }
  });
});

describe("iamceo db step-down 33", () => {
  const savedLang = process.env.IAMCEO_LANG;
  function command(options: { fill?: boolean } = {}) {
    process.env.IAMCEO_LANG = "ko";
    cleanups.push(() => { if (savedLang === undefined) delete process.env.IAMCEO_LANG; else process.env.IAMCEO_LANG = savedLang; });
    const home = join(temp(), "home");
    mkdirSync(home, { mode: 0o700 });
    const path = join(home, "iamceo.db"), made = seed(root, path);
    if (options.fill !== false) { const db = openDb(path); fill(db, made); db.close(); }
    const logs: string[] = [];
    const call = async (args: string[], extra: Partial<DbCommandDeps> = {}) => {
      logs.length = 0;
      try { await dbCommand(args, { home, self: ["unused"], log: line => logs.push(line), sleep: async () => {}, waitMs: 0, ...extra }); return { ok: true, text: logs.join("\n") }; }
      catch (error) { return { ok: false, text: (error as Error).message }; }
    };
    const set = (sql: string) => raw(path, db => db.exec(sql));
    const card = () => raw(path, db => db.query("SELECT d.status, d.close_reason AS reason, c.state FROM decisions d JOIN server_cards c ON c.decision_id = d.id").get());
    return { home, path, made, call, set, card, version: () => raw(path, version) };
  }

  test("열린 올리기 카드는 닫을지 묻고, 물을 수 없으면 깃발을 알린다", async () => {
    const f = command();
    const refused = await f.call(["step-down", "33"]);
    expect(refused).toMatchObject({ ok: false });
    expect(refused.text).toContain("어느 색으로 할까요?");
    expect(refused.text).toContain("--close-cards");
    expect(f.version()).toBe(34);
    const preview = await f.call(["step-down", "33", "--dry-run"]);
    expect(preview.text).toContain("34 → 33");
    expect(f.version()).toBe(34);
    // 아니요: 카드를 그대로 두고 내린다.
    let asked = "";
    expect(await f.call(["step-down", "33"], { confirm: async question => { asked = question; return false; } })).toMatchObject({ ok: true });
    expect(asked).toContain("다른 올리기의 허락");
    expect(f.version()).toBe(33);
    expect(f.card()).toEqual({ status: "open", reason: null, state: "asked" });
    expect((await f.call(["step-down", "33"])).text).toContain("이미 판 33");
    f.set("PRAGMA user_version = 34");
    expect((await f.call(["step-down", "33", "--close-cards"])).text).toContain("닫은 결재 1건");
    expect(f.card()).toEqual({ status: "closed", reason: "이전 버전으로 되돌리면서 닫았습니다", state: "closed" });
  });

  test("비서가 있는 DB 면 0.3.0 보다 낮은 판에서는 비서를 쓸 수 없다고 알린다", async () => {
    const f = command(), line = "0.3.0 보다 낮은 판에서는 비서를 쓸 수 없습니다";
    f.set("DELETE FROM members WHERE kind = 'secretary'");
    expect((await f.call(["step-down", "33", "--dry-run"])).text).not.toContain(line);
    f.set("INSERT INTO members (id, project_id, handle, name, role, kind, origin, status, cwd, token, created_at, updated_at) SELECT 'sec', id, 'sec', '비서', '비서', 'secretary', 'runner', 'asleep', '/x', 'sec', 'x', 'x' FROM projects LIMIT 1");
    expect((await f.call(["step-down", "33", "--dry-run"])).text).toContain(line);
    expect((await f.call(["step-down", "33", "--close-cards"])).text).toContain(line);
  });

  test("켜져 있는 예약은 막지 않고 한 줄로 알린다. 없으면 아무 말도 하지 않는다", async () => {
    const f = command(), line = "예약 1개는 내린 판에서 실행되지 않습니다. 다시 올리면 이어집니다.";
    expect((await f.call(["step-down", "33", "--dry-run"])).text.split("\n").at(-1)).toBe(line);
    const lowered = await f.call(["step-down", "33", "--close-cards"]);
    expect(lowered).toMatchObject({ ok: true });
    expect(lowered.text).toContain(line);
    f.set("PRAGMA user_version = 34; UPDATE schedules SET state = 'paused'");
    expect((await f.call(["step-down", "33", "--dry-run"])).text).not.toContain("예약");
    expect((await f.call(["step-down", "33", "--close-cards"])).text).not.toContain("예약");
  });

  test("카드 닫기와 판 번호는 함께 바뀐다: 사이에서 꺼지거나 실패하면 둘 다 그대로고, 다시 부르면 끝난다", async () => {
    // 그 SQL 을 돌리기 직전에 프로세스를 죽인다(전원이 나간 것과 같다).
    const killed = (f: ReturnType<typeof command>, at: string) => {
      const child = Bun.spawnSync([process.execPath, "-e", `import { Database } from "bun:sqlite";
        import { dbCommand } from ${JSON.stringify(join(root, "bin", "db-commands.ts"))};
        for (const name of ["query", "exec"]) {
          const real = Database.prototype[name];
          Database.prototype[name] = function (sql, ...rest) { if (sql.includes(${JSON.stringify(at)})) process.kill(process.pid, "SIGKILL"); return real.call(this, sql, ...rest); };
        }
        await dbCommand(["step-down", "33", "--close-cards"], { home: ${JSON.stringify(f.home)}, self: ["unused"], log: () => {} });`],
        { cwd: root, env: process.env, stdout: "ignore", stderr: "ignore" });
      expect(child.signalCode).toBe("SIGKILL");
    };
    for (const at of ["UPDATE decisions SET status = 'closed'", "UPDATE server_cards SET state = 'closed'", "PRAGMA user_version = 33"]) {
      const f = command();
      killed(f, at);
      expect(f.version()).toBe(34);
      expect(f.card()).toEqual({ status: "open", reason: null, state: "asked" });
      expect((await f.call(["step-down", "33", "--close-cards"])).text).toContain("닫은 결재 1건");
      expect(f.version()).toBe(33);
      expect(f.card()).toMatchObject({ status: "closed", state: "closed" });
    }
    const f = command();
    f.set("CREATE TRIGGER stuck BEFORE UPDATE ON server_cards BEGIN SELECT RAISE(ABORT, 'stuck'); END");
    expect(await f.call(["step-down", "33", "--close-cards"])).toMatchObject({ ok: false });
    expect(f.version()).toBe(34);
    expect(f.card()).toEqual({ status: "open", reason: null, state: "asked" });
  });

  test("되돌리기가 실패해 다시 올릴 때도 판 번호와 카드는 함께 돌아온다", async () => {
    const f = command(), owner = acquireHomeOwner(f.home);
    try {
      const lowered = await stepDownDatabase(owner, { closeUploads: true });
      expect([f.version(), f.card()]).toEqual([33, { status: "closed", reason: "이전 버전으로 되돌리면서 닫았습니다", state: "closed" }]);
      f.set("CREATE TRIGGER stuck BEFORE UPDATE ON server_cards BEGIN SELECT RAISE(ABORT, 'stuck'); END");
      expect(() => lowered.undo()).toThrow("stuck");
      expect([f.version(), f.card()]).toEqual([33, { status: "closed", reason: "이전 버전으로 되돌리면서 닫았습니다", state: "closed" }]);
      f.set("DROP TRIGGER stuck");
      lowered.undo();
      expect([f.version(), f.card()]).toEqual([34, { status: "open", reason: null, state: "asked" }]);
    } finally { owner.release(); }
  });

  test("막는 것은 까닭과 할 일을 한 줄씩 알리고 아무것도 바꾸지 않는다", async () => {
    const f = command();
    f.set(`UPDATE restores SET state = 'running'; UPDATE member_runs SET state = 'running'`);
    const refused = await f.call(["step-down", "33", "--close-cards"]);
    expect(refused.ok).toBe(false);
    expect(refused.text.split("\n")).toHaveLength(3);
    expect(refused.text).toContain("파일을 되돌리는 중인 것이 1건");
    expect(refused.text).toContain("--stop-programs");
    expect(f.version()).toBe(34);
    expect(f.card()).toMatchObject({ status: "open", state: "asked" });
  });

  test("서버가 켜져 있으면(홈 잠금) 내리지 않는다. 잘못 부른 것도 바꾸지 않는다", async () => {
    const f = command();
    const owner = acquireHomeOwner(f.home);
    try { expect((await f.call(["step-down", "33", "--close-cards"])).text).toContain("서버가 켜져 있습니다"); } finally { owner.release(); }
    // 방금 내린 서버가 놓을 때까지는 기다린다.
    const closing = acquireHomeOwner(f.home);
    expect(await f.call(["step-down", "33", "--close-cards"], { waitMs: 5_000, sleep: async () => { closing.release(); } })).toMatchObject({ ok: true });
    f.set("PRAGMA user_version = 34");
    for (const args of [["step-down"], ["step-down", "32"], ["step-down", "33", "--close-cards", "--keep-cards"], ["other"], []]) expect((await f.call(args)).text).toContain("쓰는 법");
    f.set("PRAGMA user_version = 35");
    expect((await f.call(["step-down", "33"])).text).toContain("판 35");
    f.set("PRAGMA user_version = 34");
    expect(f.version()).toBe(34);
  });

  test("--stop-programs: 적힌 프로세스와 시작 시각이 같을 때만 묶음째 끈다. 다른 홈의 줄과 다시 쓰인 번호는 끄지 않는다", async () => {
    const f = command();
    const child = Bun.spawn(["/bin/sh", "-c", "sleep 60 & wait"], { stdout: "ignore", stderr: "ignore", detached: true });
    cleanups.push(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 꺼졌다 */ } });
    const row = (id: string, pid: number, started: string | null, home: string) => raw(f.path, db => db.query(`INSERT INTO member_runs (id, project_id, member_name, name, command, cwd, state, pid, proc_started, home, updated_at)
      VALUES (?, ?, 'x', ?, 'x', '/x', 'running', ?, ?, ?, 1)`).run(id, f.made.projectId, id, pid, started, home));
    row("mine", child.pid, processStartedAt(child.pid), f.home);
    row("reused", process.pid, "Mon Jan  1 00:00:00 2024", f.home);
    row("copy", process.pid, processStartedAt(process.pid), "/private/tmp/other-home");
    const done = await f.call(["step-down", "33", "--close-cards", "--stop-programs"], { sleep: ms => Bun.sleep(ms) });
    expect(done.text).toContain("끈 프로그램 3개");
    await child.exited;
    expect(f.version()).toBe(33);
    expect(raw(f.path, db => db.query("SELECT DISTINCT state, stop_reason AS why FROM member_runs WHERE id <> 'run'").all())).toEqual([{ state: "stopped", why: "owner" }]);
  });

  test("끄지 못한 프로그램이 있으면 내리지 않는다", async () => {
    const f = command();
    f.set(`UPDATE member_runs SET state = 'running', pid = 4321, proc_started = 'then', home = '${f.home}'`);
    const sent: string[] = [];
    const stubborn = await f.call(["step-down", "33", "--close-cards", "--stop-programs"], { processes: { startedAt: () => "then", signal: (pid, signal) => { sent.push(`${pid} ${signal}`); } } });
    expect(stubborn.text).toContain("끄지 못해");
    expect(sent).toEqual(["4321 SIGTERM", "4321 SIGKILL"]);
    expect(f.version()).toBe(34);
    expect(f.card()).toMatchObject({ status: "open" });
    // 시작 시각이 적히지 않은 줄은 같은 프로세스인지 모르므로 건드리지 않는다.
    f.set("UPDATE member_runs SET proc_started = NULL");
    sent.length = 0;
    expect((await f.call(["step-down", "33", "--stop-programs", "--close-cards"], { processes: { startedAt: () => "then", signal: () => { sent.push("x"); } } })).ok).toBe(false);
    expect(sent).toEqual([]);
  });

  test("진입 모듈로 부른다: 진짜 예행이 33 의 사본을 34 로 띄워 보고 원본은 그대로 둔다. 도움말에도 있다", () => {
    const home = join(temp(), "home");
    mkdirSync(home, { mode: 0o700 });
    const path = join(home, "iamceo.db");
    shape035(path);
    const cli = (...args: string[]) => {
      const result = Bun.spawnSync([process.execPath, join(root, "bin", "iamceo.ts"), ...args], { env: { ...process.env, IAMCEO_HOME: home, IAMCEO_LANG: "ko" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      return { code: result.exitCode, text: result.stdout.toString() + result.stderr.toString() };
    };
    const rehearsal = cli("db", "rehearse", path);
    expect(rehearsal.text).toMatch(/^startup_ms=\d+$/m);
    expect(raw(path, version)).toBe(33);
    expect(cli("db", "step-down", "33").text).toContain("이미 판 33");
    openDb(path).close();
    expect(cli("db", "step-down", "33")).toMatchObject({ code: 0 });
    expect(raw(path, version)).toBe(33);
    const wrong = cli("db", "step-up");
    expect(wrong.code).toBe(1);
    expect(wrong.text.trim()).toStartWith("쓰는 법: iamceo db step-down 33");
    expect(cli("help").text).toContain("db step-down 33");
  });

  test("rehearse: 걸린 시간을 한 줄로 적고, 실패하면 던진다", async () => {
    const f = command({ fill: false });
    const rows = [{ step: "shutdown", ok: true, ms: 1, detail: "" }];
    expect((await f.call(["rehearse", f.path], { rehearse: async () => ({ ok: true, rows, startupMs: 1234.6, exitCode: 0 }) })).text).toBe("startup_ms=1235");
    expect(await f.call(["rehearse", f.path], { rehearse: async () => ({ ok: false, rows: [], startupMs: null, exitCode: 1 }) })).toMatchObject({ ok: false });
  });
});

test("보조 표를 못 만들면 경고에 오류 코드가 붙고, 돌려주는 값은 그대로다", () => {
  const path = join(temp(), "read-only.db");
  raw(path, db => db.exec("CREATE TABLE deliveries (project_id TEXT)"));
  const db = new Database(path, { readonly: true });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(ensureUsageTables(db)).toBe(false);
    expect(ensureLiveIndexes(db)).toContain("deliveries_project");
    // Mac 이 바쁠 때 끼어드는 멈춤 기록은 뺀다.
    const lines = warn.mock.calls.map(call => String(call[0])).filter(line => !line.startsWith("[loop-monitor]"));
    expect(lines[0]).toBe("[db] 사용량 표를 만들지 못했습니다(다음 시작 때 다시 합니다, SQLITE_READONLY)");
    expect(lines[1]).toStartWith("[db] 보조 색인을 만들지 못했습니다(다음 시작 때 다시 합니다, ");
    expect(lines[1]).toContain("SQLITE_READONLY");
  } finally { warn.mockRestore(); db.close(); }
});
