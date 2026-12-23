// 0.4.0(S13 B4): 첨부를 가리키는 칸의 목록은 하나다(server/attachment-refs.ts). 새 칸·새 표가 빠지면 여기서 떨어진다.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ATTACHMENT_COLUMNS, attachmentColumns, attachmentRefs } from "../server/attachment-refs.ts";
import { createBackup, verifyBackup } from "../server/backup.ts";
import { Bus } from "../server/bus.ts";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { restoreBackup, verifyRestoredHome } from "../server/restore.ts";
import { Store } from "../server/store.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const at = "2026-11-07T00:00:00.000Z";
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const tablesOf = (db: Database) => db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'file_search_fts%'").all().map(row => row.name);
const columnsOf = (db: Database, table: string) => db.query<{ name: string; type: string; notnull: number; pk: number }, []>(`PRAGMA table_info(${table})`).all();

function fixture() {
  const runtime = createIsolatedRuntime();
  cleanups.push(() => runtime.stop());
  const home = runtime.paths.iamceoHome;
  mkdirSync(join(home, "uploads"), { mode: 0o700 });
  writeFileSync(join(home, "config.json"), JSON.stringify({ accessCode: "fixture-secret", port: 0, hosts: ["127.0.0.1"] }), { mode: 0o600 });
  const store = new Store(openDb(join(home, "iamceo.db")), new Bus());
  cleanups.push(() => store.db.close());
  const attach = (id: string) => {
    const path = join(home, "uploads", `${id}.txt`);
    writeFileSync(path, id, { mode: 0o600 });
    return store.createAttachment({ id, name: `${id}.txt`, mime: "text/plain", size: statSync(path).size, path });
  };
  return { runtime, home, store, attach };
}

describe("첨부를 가리키는 칸의 목록", () => {
  test("새 DB 의 첨부 모양 칸은 모두 목록에 있고, 목록의 칸은 모두 새 DB 에 있다", () => {
    const db = openDb(":memory:");
    cleanups.push(() => db.close());
    const listed = new Set(ATTACHMENT_COLUMNS.map(({ table, column }) => `${table}.${column}`));
    // report_references.file_ids_json 은 첨부가 아니라 자료(files) id 다.
    const notAttachments = new Set(["report_references.file_ids_json"]);
    const found = tablesOf(db).flatMap(table => columnsOf(db, table).filter(({ name }) => /attachment|image|upload|file_ids|previous_answer/.test(name)).map(({ name }) => `${table}.${name}`)).filter(name => !notAttachments.has(name));
    expect(found.filter(name => !listed.has(name))).toEqual([]);
    expect(attachmentColumns(db)).toEqual([...ATTACHMENT_COLUMNS]);
  });

  test("나중에 생긴 칸이 없는 옛 DB 에서는 그 칸만 뺀다", () => {
    const db = new Database(":memory:");
    cleanups.push(() => db.close());
    for (const sql of MIGRATIONS) db.exec(sql);
    const missing = ATTACHMENT_COLUMNS.filter(({ table, column }) => !columnsOf(db, table).some(({ name }) => name === column));
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.every(({ since }) => since)).toBe(true);
    expect(attachmentColumns(db)).toEqual(ATTACHMENT_COLUMNS.filter(item => !missing.includes(item)));
  });

  test("모양마다 첨부 id 를 읽고, 읽지 못하는 값이면 빈 목록", () => {
    const a = { id: "a", name: "a.txt", path: "/x/a" };
    expect(attachmentRefs("objects", JSON.stringify([a]))).toEqual([{ id: "a", path: "/x/a" }]);
    expect(attachmentRefs("nested", JSON.stringify({ choice: "k", id: "앞 답", attachments: [a] }))).toEqual([{ id: "a", path: "/x/a" }]);
    expect(attachmentRefs("ids", JSON.stringify(["a", "b"]))).toEqual([{ id: "a" }, { id: "b" }]);
    expect(attachmentRefs("id", "a")).toEqual([{ id: "a" }]);
    for (const value of [null, "", "{깨짐", 3]) expect(attachmentRefs("objects", value)).toEqual([]);
  });
});

test("프로젝트를 지우면 project_id·member_id 가 있는 모든 표에서 그 줄이 사라진다", () => {
  const { store } = fixture(), { db } = store;
  const project = store.createProject({ name: "지울 것", cwd: "/tmp", runnerEnabled: false }).id;
  const member = store.createMember({ projectId: project, handle: "w", name: "팀장", kind: "worker" }).id;
  const tables = tablesOf(db).filter(table => !["projects", "members"].includes(table) && columnsOf(db, table).some(({ name }) => name === "project_id" || name === "member_id"));
  expect(tables.length).toBeGreaterThan(20);
  // 모양만 채운 줄을 표마다 하나씩 넣는다(다른 표를 가리키는 칸은 그 표에 넣은 줄). 새 표가 생기면 그 표도 저절로 본다.
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  for (const table of tables) {
    const all = columnsOf(db, table), keys = all.filter(({ pk }) => pk).length;
    const parents = new Map(db.query<{ from: string; table: string }, []>(`PRAGMA foreign_key_list(${table})`).all().map(key => [key.from, key.table]));
    const columns = all.filter(({ name, notnull, pk, type }) => name === "project_id" || name === "member_id" || (notnull || pk) && !(pk && keys === 1 && type === "INTEGER"));
    db.query(`INSERT INTO ${table} (${columns.map(({ name }) => `"${name}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
      .run(...columns.map(({ name, type }) => name === "project_id" ? project : name === "member_id" ? member : /INT|REAL|NUM/.test(type) ? 1 : `${parents.get(name) ?? table}-줄`));
  }
  db.exec("PRAGMA foreign_keys = ON; PRAGMA ignore_check_constraints = OFF");
  const count = (table: string) => db.query<{ n: number }, [string, string]>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${columnsOf(db, table).filter(({ name }) => name === "project_id" || name === "member_id").map(({ name }) => `${name} = ?${name === "project_id" ? 1 : 2}`).join(" OR ")} OR ?1 = ?2`).get(project, member)!.n;
  expect(tables.filter(table => count(table) < 1)).toEqual([]);
  store.patchProject(project, { archived: true });
  store.deleteArchivedProject(project);
  expect(tables.filter(table => count(table) > 0)).toEqual([]);
});

test("프로젝트를 지울 때 다시 답한 결재의 앞 답 첨부도 본다: 다른 프로젝트의 것이면 남기고, 이 프로젝트만의 것이면 지운다", () => {
  const { store, attach } = fixture();
  const mine = attach("att_prevmine1"), theirs = attach("att_prevother");
  const gone = store.createProject({ name: "지울 것", cwd: "/tmp", runnerEnabled: false }).id;
  const left = store.createProject({ name: "남을 것", cwd: "/tmp", runnerEnabled: false }).id;
  store.createMessage({ projectId: gone, mine: true, who: "대표", kind: "나", body: "첨부", attachments: [theirs] });
  for (const [projectId, attachment] of [[gone, mine], [left, theirs]] as const) {
    const decision = store.createDecision({ projectId, who: "팀장", title: "고를 것" });
    store.db.query("UPDATE decisions SET previous_answer_json = ? WHERE id = ?").run(JSON.stringify({ choice: "a", attachments: [attachment] }), decision.id);
  }
  store.patchProject(gone, { archived: true });
  expect(store.deleteArchivedProject(gone).attachments).toEqual([{ id: mine.id, path: mine.path }]);
  expect(store.getAttachment(theirs.id)).not.toBeNull();
});

describe("백업·복원의 확인", () => {
  const COLUMNS = ["answer_attachments", "last_answer_attachments", "previous_answer_json"] as const;
  function backed(broken: boolean) {
    const f = fixture(), file = f.attach("att_answer");
    const project = f.store.createProject({ name: "보관할 것", cwd: "/tmp", runnerEnabled: false }).id;
    const ref = broken ? { ...file, id: "att_없는것" } : file;
    for (const column of COLUMNS) {
      const decision = f.store.createDecision({ projectId: project, who: "팀장", title: column });
      f.store.db.query(`UPDATE decisions SET ${column} = ? WHERE id = ?`).run(JSON.stringify(column === "previous_answer_json" ? { choice: "a", attachments: [ref] } : [ref]), decision.id);
    }
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const snapshot = createBackup({ home: f.home, backupDir: join(f.runtime.dir, "backups"), now: new Date(at) });
    const warned = (area: string) => warn.mock.calls.map(call => String(call[0])).filter(line => line.startsWith(`[${area}] decisions.`));
    return { ...f, snapshot, warn, warned };
  }

  test("결재 답의 첨부가 맞으면 조용히 통과하고, 복원하면 새 자리의 경로다", () => {
    const t = backed(false), destination = join(t.runtime.dir, "restored");
    expect(verifyBackup(t.snapshot.directory).manifest.id).toBe(t.snapshot.manifest.id);
    restoreBackup({ snapshotDir: t.snapshot.directory, destinationHome: destination, mode: "same-host" });
    verifyRestoredHome(destination);
    expect([...t.warned("backup"), ...t.warned("restore")]).toEqual([]);
  });

  test("어긋나면 막지 않고 칸마다 경고한다(이미 있는 백업을 못 쓰게 만들지 않는다)", () => {
    const t = backed(true), destination = join(t.runtime.dir, "restored");
    t.warn.mockClear();
    verifyBackup(t.snapshot.directory);
    expect(t.warned("backup").map(line => line.split(":")[0])).toEqual(COLUMNS.map(column => `[backup] decisions.${column}`));
    restoreBackup({ snapshotDir: t.snapshot.directory, destinationHome: destination, mode: "same-host" });
    t.warn.mockClear();
    verifyRestoredHome(destination);
    expect(t.warned("restore").map(line => line.split(":")[0])).toEqual(COLUMNS.map(column => `[restore] decisions.${column}`));
  });

  test("예전부터 보던 칸(대화의 첨부)이 어긋난 백업은 지금처럼 막는다", () => {
    const f = fixture(), file = f.attach("att_message");
    const project = f.store.createProject({ name: "보관할 것", cwd: "/tmp", runnerEnabled: false }).id;
    f.store.createMessage({ projectId: project, mine: true, who: "대표", kind: "나", body: "첨부", attachments: [{ ...file, id: "att_없는것" }] });
    expect(() => createBackup({ home: f.home, backupDir: join(f.runtime.dir, "backups"), now: new Date(at) })).toThrow();
  });
});
