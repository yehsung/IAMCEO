// 디스크-3: DB 백업은 APFS 복제로 담고(자리를 차지하지 않는다), 일주일에 하나만 통째로 새로 쓴다. 두 종류 모두 그대로 복원된다.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { join } from "node:path";
import { cloneDatabase, createBackup, FULL_COPY_INTERVAL_MS, isFullCopy, pruneBackups, runBackupTask, verifyBackup } from "../server/backup.ts";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { withHomeOwner, acquireHomeOwner } from "../server/home-owner.ts";
import { restoreDatabase, snapshotDatabase } from "../server/lifecycle/runtime.ts";
import { restoreBackup } from "../server/restore.ts";
import { createIsolatedRuntime, type IsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const DAY = 86_400_000, start = Date.parse("2026-11-02T03:00:00.000Z"); // 월요일
const runtimes: IsolatedRuntime[] = [];
const databases: Database[] = [];
afterEach(async () => {
  for (const db of databases.splice(0).reverse()) db.close();
  for (const runtime of runtimes.splice(0)) await runtime.stop();
});

function fixture() {
  const runtime = createIsolatedRuntime();
  runtimes.push(runtime);
  const home = runtime.paths.iamceoHome, root = join(runtime.dir, "backups");
  fs.mkdirSync(join(home, "uploads"), { mode: 0o700 });
  fs.writeFileSync(join(home, "config.json"), JSON.stringify({ accessCode: "fixture-secret", port: 0, hosts: ["127.0.0.1"] }), { mode: 0o600 });
  const db = openDb(join(home, "iamceo.db"));
  databases.push(db);
  // 글이 WAL 에만 있는 채로 백업이 시작된다.
  db.exec("PRAGMA wal_autocheckpoint=0");
  const project = (id: string) => db.query("INSERT INTO projects (id,name,cwd,runner_enabled,created_at,updated_at) VALUES (?,?,?,1,'2026-11-01','2026-11-01')").run(id, id, join(home, "work"));
  project("p0");
  return { runtime, home, root, db, project, backup: (at: number, freeBytes?: () => number) => createBackup({ home, backupDir: root, now: new Date(at), freeBytes }) };
}
const names = (path: string) => { const db = new Database(path, { readonly: true }); try { return db.query<{ id: string }, []>("SELECT id FROM projects ORDER BY id").all().map(row => row.id); } finally { db.close(); } };

/**
 * 잠긴 DB 를 SQLite 가 기다리는 시간(운영 0.25초)만 짧게 한다. 이 Mac 에서는 SQLite 의 짧은 쉼이 길어져 0.25초가 1.5초쯤 되고, 다섯 번이면 8초다.
 * 운영 값을 그대로 청했는지는 돌려준 목록으로 본다.
 */
function shortBusyWait(): { asked: string[]; restore: () => void } {
  const asked: string[] = [], original = Database.prototype.exec;
  const spy = spyOn(Database.prototype, "exec").mockImplementation(function (this: Database, sql: string, ...rest: never[]) {
    if (sql.startsWith("PRAGMA busy_timeout")) { asked.push(sql); return original.call(this, "PRAGMA busy_timeout = 5"); }
    return original.call(this, sql, ...rest);
  } as typeof original);
  return { asked, restore: () => spy.mockRestore() };
}

describe("DB 백업의 두 종류", () => {
  test("첫 사본은 통째로, 그다음은 복제로 담는다. WAL 에만 있던 글까지 들고 옆 파일이 없으며 라이브 DB 가 바뀌어도 그대로다", () => {
    const f = fixture();
    const first = f.backup(start);
    expect(isFullCopy(first.directory)).toBe(true);
    f.project("p1");
    expect(fs.statSync(join(f.home, "iamceo.db-wal")).size).toBeGreaterThan(0);
    const second = f.backup(start + DAY);
    expect(isFullCopy(second.directory)).toBe(false);
    f.project("p2");
    f.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(names(join(second.directory, "iamceo.db"))).toEqual(["p0", "p1"]);
    expect(fs.readdirSync(second.directory).filter(name => name.startsWith("iamceo.db"))).toEqual(["iamceo.db"]);
    expect(verifyBackup(second.directory).manifest.schemaVersion).toBe(MIGRATIONS.length);
    // 이전 판도 읽는 모양 그대로다(모르는 칸이 있으면 이전 판이 거절한다).
    expect(Object.keys(second.manifest).sort()).toEqual(Object.keys(first.manifest).sort());
  });

  test("두 종류 모두 복원된다", () => {
    const f = fixture();
    const full = f.backup(start);
    f.project("p1");
    const clone = f.backup(start + DAY);
    expect([isFullCopy(full.directory), isFullCopy(clone.directory)]).toEqual([true, false]);
    for (const [snapshot, ids] of [[full, ["p0"]], [clone, ["p0", "p1"]]] as const) {
      const destination = join(f.runtime.dir, `restored-${ids.length}`);
      expect(restoreBackup({ snapshotDir: snapshot.directory, destinationHome: destination }).reconciliationRequired).toBe(true);
      expect(names(join(destination, "iamceo.db"))).toEqual([...ids]);
      // 복원한 DB 에 글을 써도 스냅샷은 그대로다.
      const db = openDb(join(destination, "iamceo.db")); db.exec("DELETE FROM projects"); db.close();
      expect(names(join(snapshot.directory, "iamceo.db"))).toEqual([...ids]);
      expect(() => verifyBackup(snapshot.directory)).not.toThrow();
    }
  });

  test("이레마다 하나는 통째로 쓰고, 정리한 뒤에도 최근 네 주는 통째로 쓴 사본이 남는다", () => {
    const f = fixture();
    const kinds: boolean[] = [];
    for (let day = 0; day < 36; day++) {
      // 하루 백업은 몇 분씩 늦어지기도 빨라지기도 한다.
      kinds.push(isFullCopy(f.backup(start + day * DAY + (day % 2 ? 0 : 5 * 60_000)).directory));
      pruneBackups(f.root);
    }
    expect(kinds.flatMap((full, day) => full ? [day] : [])).toEqual([0, 7, 14, 21, 28, 35]);
    const left = fs.readdirSync(f.root).filter(name => name.startsWith("snapshot-")).sort();
    // 하루 7개 + 그 앞 주들의 통째 사본 3개(넷째 주의 것은 하루 7개 안에도 든다).
    expect(left.filter(name => isFullCopy(join(f.root, name))).map(name => Math.round((Number(name.slice(9, 22)) - start) / DAY))).toEqual([14, 21, 28, 35]);
    expect(left).toHaveLength(10);
  }, 60_000);

  test("통째로 쓸 자리가 없으면 거르지 않고 복제로 담고, 복제할 자리도 없으면 storage_full 이다", () => {
    const f = fixture();
    const size = fs.statSync(join(f.home, "iamceo.db")).size;
    expect(isFullCopy(f.backup(start, () => size).directory)).toBe(false);
    expect(() => f.backup(start + DAY, () => 1)).toThrow("storage_full");
  });

  test("복제할 수 없으면 예전 방식으로 통째로 담는다", () => {
    const f = fixture();
    f.backup(start);
    f.project("p1");
    const original = fs.copyFileSync;
    const copies = spyOn(fs, "copyFileSync").mockImplementation(((source: string, target: string, mode?: number) => {
      if (source.endsWith("iamceo.db")) throw Object.assign(new Error("no clone"), { code: "ENOTSUP" });
      return original(source, target, mode);
    }) as typeof fs.copyFileSync);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    let snapshot;
    try { snapshot = f.backup(start + DAY); expect(warn.mock.calls.flat().join()).toContain("통째로 새로"); }
    finally { copies.mockRestore(); warn.mockRestore(); }
    expect(isFullCopy(snapshot.directory)).toBe(true);
    expect(names(join(snapshot.directory, "iamceo.db"))).toEqual(["p0", "p1"]);
  });

  test("다른 연결이 쓰는 중이면 기다렸다 물러나고, 만들다 만 파일을 남기지 않는다", () => {
    const f = fixture();
    const target = join(f.runtime.dir, "copy.db"), busy = shortBusyWait();
    try {
      f.db.exec("BEGIN IMMEDIATE");
      try { expect(cloneDatabase(join(f.home, "iamceo.db"), target)).toBe(false); } finally { f.db.exec("ROLLBACK"); }
    } finally { busy.restore(); }
    expect(busy.asked).toEqual(["PRAGMA busy_timeout = 250"]);
    expect(fs.readdirSync(f.runtime.dir).filter(name => name.startsWith("copy.db"))).toEqual([]);
    expect(cloneDatabase(join(f.home, "iamceo.db"), target)).toBe(true);
  }, 30_000);

  test("쓰는 중이라 못 했을 때만 쉬고, 그 사이 새 글이 들어 다시 할 때는 바로 한다", () => {
    const f = fixture(), source = join(f.home, "iamceo.db"), wait = spyOn(Atomics, "wait").mockImplementation((() => "timed-out") as typeof Atomics.wait);
    const original = fs.statSync;
    const busy = shortBusyWait();
    let left = 3;
    const stat = spyOn(fs, "statSync").mockImplementation(((path: string, options?: never) => path === `${source}-wal` && left-- > 0 ? { size: 1 } : original(path, options)) as typeof fs.statSync);
    try {
      expect(cloneDatabase(source, join(f.runtime.dir, "fresh.db"))).toBe(true);
      expect([left < 0, wait.mock.calls.length]).toEqual([true, 0]);
      f.db.exec("BEGIN IMMEDIATE");
      expect(cloneDatabase(source, join(f.runtime.dir, "busy.db"))).toBe(false);
      expect(wait.mock.calls.map(call => call[3])).toEqual([50, 80, 110, 140]);
    } finally { busy.restore(); stat.mockRestore(); wait.mockRestore(); if (f.db.inTransaction) f.db.exec("ROLLBACK"); }
  }, 30_000);

  test("서버가 계속 쓰는 동안 작업 스레드가 담아도 사본은 어느 한 순간의 온전한 DB 다", async () => {
    const f = fixture();
    f.db.exec("PRAGMA wal_autocheckpoint=50; CREATE TABLE pair_a (n INTEGER); CREATE TABLE pair_b (n INTEGER, pad TEXT)");
    // 두 표에 늘 같은 수만큼 쓴다. 한 거래의 반쪽만 담기면 두 수가 어긋난다.
    const write = f.db.transaction((n: number) => { f.db.query("INSERT INTO pair_a VALUES (?)").run(n); f.db.query("INSERT INTO pair_b VALUES (?, ?)").run(n, "x".repeat(3000)); });
    let n = 0, taken = 0;
    for (let round = 0; round < 8; round++) {
      const target = join(f.runtime.dir, `live-${round}.db`);
      let done = false;
      const job = runBackupTask({ op: "clone", source: join(f.home, "iamceo.db"), target }, { offload: true }).finally(() => { done = true; });
      // 스무 번 몰아 쓰고 아주 잠깐 놓는다. 쉬지 않고 쓰면 잠금이 거의 비지 않아, 담기가 틈을 만나는 것이 운에 달리고 한 번에 몇 초씩 걸린다
      // (운영은 그때 VACUUM INTO 로 넘어간다). 담는 동안 쓰기가 끼어드는 것은 그대로다.
      while (!done) { for (let i = 0; i < 20; i++) write(++n); await Bun.sleep(1); }
      if (await job !== true) continue;
      taken++;
      expect(await runBackupTask({ op: "check", path: target, maxVersion: MIGRATIONS.length }, { offload: false })).toBe(MIGRATIONS.length);
      const copy = new Database(target, { readonly: true });
      try {
        const counts = copy.query<{ a: number; b: number; m: number | null }, []>("SELECT (SELECT COUNT(*) FROM pair_a) a, (SELECT COUNT(*) FROM pair_b) b, (SELECT MAX(n) FROM pair_a) m").get()!;
        expect([counts.b, counts.m ?? 0]).toEqual([counts.a, counts.a]);
      } finally { copy.close(); }
    }
    expect(taken).toBeGreaterThan(0);
  }, 90_000);
});

test("업그레이드 직전 사본도 복제로 담고, 그 사본으로 DB 를 되돌린다", () => {
  const f = fixture();
  f.db.close(); databases.length = 0;
  Bun.gc(true);
  const live = join(f.home, "iamceo.db"), copy = join(f.runtime.dir, "pre", "iamceo.db");
  const vacuum = spyOn(Database.prototype, "query");
  let asked: string[];
  try { expect(withHomeOwner(f.home, () => snapshotDatabase(live, copy))).toBe(MIGRATIONS.length); asked = vacuum.mock.calls.map(call => String(call[0])); }
  finally { vacuum.mockRestore(); }
  expect(asked.some(sql => sql.includes("VACUUM"))).toBe(false);
  expect(fs.readdirSync(join(f.runtime.dir, "pre"))).toEqual(["iamceo.db"]);
  const db = openDb(live); db.exec("DELETE FROM projects"); db.close();
  using owner = acquireHomeOwner(f.home);
  restoreDatabase(owner, copy, join(f.runtime.dir, "aside"));
  expect(names(live)).toEqual(["p0"]);
  expect(FULL_COPY_INTERVAL_MS).toBe(7 * DAY);
});
