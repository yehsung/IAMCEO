// 0.3.5: 준비된 SQL 문장 보관. Bun 의 기본(20문장)으로는 서버가 자주 쓰는 문장도 부를 때마다 새로 준비했다.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { MIGRATIONS, openDb, STATEMENT_CACHE_SIZE } from "../server/db.ts";
import { PushStore } from "../server/push/store.ts";
import { Store } from "../server/store.ts";
import { countQueries, readVitals, vitalsLine, workLine } from "../server/vitals.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const step of cleanup.splice(0).reverse()) step(); });
function file(): string {
  const dir = mkdtempSync(join(tmpdir(), "iamceo-statements-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "iamceo.db");
}

describe("준비된 문장 보관", () => {
  test("같은 읽기를 되풀이하면 문장을 새로 준비하지 않는다(20가지가 넘어도)", () => {
    const db = openDb(file());
    cleanup.push(() => db.close());
    const counts = countQueries(db);
    const store = new Store(db, new Bus());
    const project = store.createProject({ name: "예시", cwd: tmpdir() });
    const member = store.createMember({ projectId: project.id, handle: "pay", name: "결제 연동", kind: "worker", backend: "core" });
    const round = () => { store.getMember(member.id); store.getSettings(); store.listPending(member.id); store.listAllMembers(); store.requireProject(project.id); store.inputState(member.id); store.memberRevisions(member.id);
      for (let i = 0; i < 40; i++) db.query(`SELECT ${i} AS n`).get(); };
    round();
    const before = counts();
    for (let i = 0; i < 5; i++) round();
    const after = counts();
    expect(after.queries - before.queries).toBeGreaterThan(5 * 45);
    expect(after.prepares - before.prepares).toBe(0);
  });

  // Bun 1.4 의 db.query 는 연결의 prepare 를 부르지 않아, 그것만 세면 준비한 수가 늘 0 이고 위 시험은 헛돈다.
  test("새로 준비한 문장만 센다: 처음 본 글, 직접 준비한 것, 보관을 비운 뒤 다시 준비한 것", () => {
    const db = openDb(file());
    cleanup.push(() => db.close());
    const counts = countQueries(db);
    for (let round = 0; round < 3; round++) for (let i = 0; i < 40; i++) db.query(`SELECT ${i} AS fresh`).get();
    expect(counts()).toEqual({ queries: 120, prepares: 40 });
    for (let i = 0; i < 2; i++) db.prepare("SELECT 1 AS direct").get();
    expect(counts()).toEqual({ queries: 120, prepares: 42 });
    db.clearQueryCache();
    db.query("SELECT 0 AS fresh").get();
    expect(counts()).toEqual({ queries: 121, prepares: 43 });
  });

  test("상한은 이주가 끝난 뒤에 걸리고, 이주에 실패해도 되돌아온다", () => {
    openDb(file()).close();
    expect(Database.MAX_QUERY_CACHE_SIZE).toBe(STATEMENT_CACHE_SIZE);
    const future = file(), db = new Database(future, { create: true });
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    expect(() => openDb(future)).toThrow();
    expect(Database.MAX_QUERY_CACHE_SIZE).toBe(STATEMENT_CACHE_SIZE);
  });

  test("푸시 표를 다시 만든 뒤 앞 모양의 문장으로 읽지 않는다", () => {
    const db = openDb(file());
    cleanup.push(() => db.close());
    new PushStore(db);
    // 언어 칸이 없던 옛 표를 흉내 낸다. 같은 문장을 먼저 읽어 둔다.
    db.exec("ALTER TABLE push_devices DROP COLUMN language");
    db.clearQueryCache();
    const columns = () => { const statement = db.query("SELECT * FROM push_devices"); statement.all(); return statement.columnNames; };
    expect(columns()).not.toContain("language");
    new PushStore(db);
    expect(columns()).toContain("language");
  });

  test("찾는 것을 다 찾아 도중에 멈춘 읽기가 읽기 트랜잭션을 쥐고 남지 않는다(WAL 이 접힌다)", () => {
    const path = file(), db = openDb(path);
    cleanup.push(() => db.close());
    const store = new Store(db, new Bus());
    const mine = store.createProject({ name: "지울 곳", cwd: tmpdir() }), other = store.createProject({ name: "남을 곳", cwd: tmpdir() });
    const id = "abcdef0123456789";
    const member = store.createMember({ projectId: other.id, handle: "pay", name: "결제 연동", kind: "worker", backend: "core" });
    for (let i = 0; i < 5; i++) store.enqueue({ projectId: other.id, memberId: member.id, kind: "system", text: `그림 ${id} (${i})` });
    const search = (Reflect.get(store, "attachmentsMentionedElsewhere") as (projectId: string, ids: string[]) => Set<string>).bind(store);
    expect([...search(mine.id, [id])]).toEqual([id]);
    const writer = new Database(path);
    cleanup.push(() => writer.close());
    writer.exec("CREATE TABLE IF NOT EXISTS probe(x); INSERT INTO probe VALUES(1)");
    expect(writer.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get()!.busy).toBe(0);
  });
});

describe("5분 상태 줄", () => {
  test("앞 줄 뒤로 서버가 쓴 CPU·쿼리·전달 처리 수와 Mac 부하가 붙는다", () => {
    const work = workLine({ atMs: 1_000, cpuMs: 500, queries: 100, prepares: 50, pumps: 10 }, { atMs: 301_000, cpuMs: 36_500, queries: 30_100, prepares: 80, pumps: 1_510 }, [12.34, 9, 7.06]);
    expect(work).toBe("overSec=300 cpuMs=36000 cpuPct=12.0 load=12.3/9.0/7.1 queriesPerSec=100.0 preparesPerSec=0.1 pumpsPerSec=5.0");
    const path = file(), db = openDb(path);
    cleanup.push(() => db.close());
    expect(vitalsLine(readVitals(db, path), work).line).toEndWith(work);
  });
});
