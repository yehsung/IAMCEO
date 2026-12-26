// 0.5.0: 업데이트(이주) 직전과 비서를 두기 직전의 DB 사본은 30일이 지나면 지운다. 되돌리기에 쓰는 사용자 자료라 분명하지 않으면 남긴다.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { basename, join } from "node:path";
import { BackupManager } from "../server/backup.ts";
import { openDb } from "../server/db.ts";
import { saveUpgradeRecord, upgradeDir, type UpgradeRecord } from "../server/lifecycle/state.ts";
import { DB_COPY_KEEP_DAYS, sweepDbCopies } from "../server/old-db-copies.ts";
import { StorageMaintenance } from "../server/storage-maintenance.ts";
import { createIsolatedRuntime, type IsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-26T09:00:00.000Z");
const runtimes: IsolatedRuntime[] = [];
afterEach(async () => { for (const runtime of runtimes.splice(0)) await runtime.stop(); });

function setup() {
  const runtime = createIsolatedRuntime();
  runtimes.push(runtime);
  const home = runtime.paths.iamceoHome, dbPath = join(home, "iamceo.db"), backupDir = join(home, "backups");
  fs.writeFileSync(join(home, "config.json"), JSON.stringify({ accessCode: "fixture-secret", port: 0, hosts: ["127.0.0.1"] }), { mode: 0o600 });
  fs.mkdirSync(join(home, "uploads"), { mode: 0o700 });
  openDb(dbPath).close();
  let serial = 0;
  /** 파일 하나. at 은 이름의 시각, mtime 은 파일 시각(기본은 같다). */
  const put = (name: string, mtime: number, body = name) => {
    fs.writeFileSync(join(home, name), body, { mode: 0o600 });
    fs.utimesSync(join(home, name), mtime / 1000, mtime / 1000);
    return name;
  };
  const migration = (at: number, mtime = at, version = 34) => put(`iamceo.db.pre-v${version}-${at}-${String(++serial).padStart(8, "0")}.bak`, mtime);
  const secretary = (at: number, mtime = at) => put(`iamceo.db.before-secretary-${at}.bak`, mtime);
  const backup = (at: number) => new BackupManager({ home, backupDir, now: () => new Date(at), offload: false, log: () => {} }).run(true);
  const sweep = (now = NOW) => sweepDbCopies({ dbPath, home, backupDir }, now);
  const copies = () => fs.readdirSync(home).filter(name => name.endsWith(".bak")).sort();
  const record = (at: number, extra: Partial<UpgradeRecord> = {}) => {
    const id = `u-${new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}-${String(++serial).padStart(8, "0")}`;
    fs.mkdirSync(upgradeDir(home, id), { recursive: true });
    saveUpgradeRecord({ format: 1, id, mode: "release", phase: "done", startedAt: new Date(at).toISOString(), home, from: { version: "0.4.0", buildId: null, schemaVersion: 34 },
      to: { version: "0.5.0", buildId: null }, plist: join(upgradeDir(home, id), "p.plist"), database: join(upgradeDir(home, id), "iamceo.db"), ...extra });
    return id;
  };
  return { runtime, home, dbPath, backupDir, put, migration, secretary, backup, sweep, copies, record };
}

describe("30일이 지난 DB 사본", () => {
  test("최근 셋 안에 있어도 지운다. 30일이 안 된 것, 하루 안의 것은 남긴다. 비서를 두기 직전 사본도 같다", async () => {
    const f = setup();
    expect(DB_COPY_KEEP_DAYS).toBe(30);
    await f.backup(NOW - DAY);
    const old = [f.migration(NOW - 31 * DAY), f.migration(NOW - 200 * DAY), f.secretary(NOW - 31 * DAY)];
    const kept = [f.migration(NOW - 30 * DAY + HOUR), f.migration(NOW - HOUR), f.secretary(NOW - 29 * DAY)];
    expect(f.sweep()).toEqual({ removed: old.sort(), errors: [] });
    expect(f.copies()).toEqual(kept.sort());
    // 두 시간 뒤에는 막 30일이 지난 것도 지운다.
    expect(f.sweep(NOW + 2 * HOUR).removed).toEqual([kept.find(name => name.includes(String(NOW - 30 * DAY + HOUR)))!]);
  });

  test("이름을 이어 붙인 두 사본(하드 링크)은 함께 지워져 내용이 남지 않는다", async () => {
    const f = setup();
    await f.backup(NOW - DAY);
    const at = NOW - 31 * DAY, first = f.migration(at), second = `iamceo.db.before-secretary-${at + 1_500}.bak`, witness = join(f.runtime.paths.work, "witness");
    fs.linkSync(join(f.home, first), join(f.home, second));
    fs.linkSync(join(f.home, first), witness);
    expect(fs.statSync(witness).nlink).toBe(3);
    expect(f.sweep().removed.sort()).toEqual([first, second].sort());
    expect(fs.statSync(witness).nlink).toBe(1);
  });

  test("이름과 파일 시각 가운데 늦은 것으로 센다", async () => {
    const f = setup();
    await f.backup(NOW - DAY);
    const byFile = f.migration(NOW - 60 * DAY, NOW - 5 * DAY), byName = f.migration(NOW - 5 * DAY, NOW - 60 * DAY);
    expect(f.sweep()).toEqual({ removed: [], errors: [] });
    expect(f.copies()).toEqual([byFile, byName].sort());
    expect(f.sweep(NOW + 24 * DAY).removed).toEqual([]); // 정상 백업이 그 무렵의 것이 아니다
    await f.backup(NOW + 25 * DAY);
    expect(f.sweep(NOW + 26 * DAY).removed.sort()).toEqual([byFile, byName].sort());
  });

  test("이름이 정확히 맞는 보통 파일만 지운다: 링크·폴더·손으로 만든 사본·다른 DB·정기 백업·DB 자신은 그대로다", async () => {
    const f = setup(), at = NOW - 90 * DAY;
    await f.backup(NOW - DAY);
    const outside = join(f.runtime.paths.work, "outside.db");
    fs.writeFileSync(outside, "outside"); fs.utimesSync(outside, at / 1000, at / 1000);
    const link = `iamceo.db.pre-v3-${at}-0000000a.bak`, linkTwo = `iamceo.db.before-secretary-${at}.bak`, folder = `iamceo.db.pre-v3-${at}-0000000b.bak`;
    fs.symlinkSync(outside, join(f.home, link)); fs.symlinkSync(outside, join(f.home, linkTwo));
    fs.mkdirSync(join(f.home, folder)); fs.writeFileSync(join(f.home, folder, "in"), "in");
    for (const name of [`other.db.pre-v3-${at}-00000001.bak`, `iamceo.db.pre-v3-${at}-00000001.bak.keep`, `iamceo.db.pre-v3-${at}-0000000g.bak`, `iamceo.db.pre-v3-${at}-000000012.bak`, `iamceo.db.pre-v-${at}-00000001.bak`,
      "iamceo.db.pre-v3-manual.bak", "iamceo.db.pre-v3-17-00000001.bak", "iamceo.db.before-secretary-1.bak", `iamceo.db.before-secretary-${at}-copy.bak`, `xiamceo.db.before-secretary-${at}.bak`, "iamceo.db.bak", "backup-before-update.db"]) f.put(name, at);
    const before = fs.readdirSync(f.home).sort(), target = f.migration(at);
    expect(f.sweep()).toEqual({ removed: [target], errors: [] });
    expect(fs.readdirSync(f.home).sort()).toEqual(before);
    expect(fs.readFileSync(outside, "utf8")).toBe("outside");
    expect(fs.readdirSync(f.backupDir).filter(name => name.startsWith("snapshot-"))).toHaveLength(1);
    expect(sweepDbCopies({ dbPath: join(f.home, "missing.db"), home: f.home, backupDir: f.backupDir }, NOW)).toEqual({ removed: [], errors: [] });
  });

  test("지우지 못하면 남기고 다음에 다시 한다", async () => {
    const f = setup();
    await f.backup(NOW - DAY);
    const old = f.migration(NOW - 31 * DAY);
    fs.chmodSync(f.home, 0o500);
    try { expect(f.sweep()).toEqual({ removed: [], errors: [old] }); } finally { fs.chmodSync(f.home, 0o700); }
    expect(f.sweep()).toEqual({ removed: [old], errors: [] });
  });
});

describe("정기 백업이 정상일 때만", () => {
  test("백업이 없거나, 방금 처음 만들었거나, 상했으면 지우지 않는다", async () => {
    const f = setup(), old = f.migration(NOW - 31 * DAY);
    expect(f.sweep().removed).toEqual([]);
    await f.backup(NOW - HOUR);
    expect(f.sweep().removed).toEqual([]);
    const made = (await f.backup(NOW - DAY))!;
    const db = join(made.directory, "iamceo.db"), bytes = fs.readFileSync(db);
    fs.writeFileSync(db, bytes.subarray(0, bytes.length - 1));
    expect(f.sweep().removed).toEqual([]);
    expect(f.copies()).toEqual([old]);
    fs.rmSync(made.directory, { recursive: true });
    await f.backup(NOW - DAY + HOUR);
    expect(f.sweep().removed).toEqual([old]);
  });

  test("다른 데이터 폴더의 백업은 근거가 아니다", async () => {
    const f = setup(), other = setup(), old = f.migration(NOW - 31 * DAY);
    await other.backup(NOW - DAY);
    expect(sweepDbCopies({ dbPath: f.dbPath, home: f.home, backupDir: other.backupDir }, NOW).removed).toEqual([]);
    expect(f.copies()).toEqual([old]);
  });

  test("사본의 기한이 지나기 전에 백업이 멈췄으면 남기고, 기한이 지난 뒤의 정상 백업이 있으면 지운다", async () => {
    const f = setup(), old = f.migration(NOW - 40 * DAY);
    await f.backup(NOW - 15 * DAY);
    expect(f.sweep().removed).toEqual([]);
    await f.backup(NOW - 6 * DAY);
    expect(f.sweep().removed).toEqual([old]);
  });
});

describe("Mac 시계가 미래로 갔다 온 경우", () => {
  test("시계가 갑자기 앞서면 모두 오래돼 보여도 지우지 않는다. 그 시계로 막 만든 백업도 근거가 아니다", async () => {
    const f = setup();
    const all = [f.migration(NOW - 2 * HOUR), f.migration(NOW - 3 * DAY), f.migration(NOW - 20 * DAY), f.secretary(NOW - 20 * DAY)].sort();
    for (const days of [3, 2, 1]) await f.backup(NOW - days * DAY);
    for (const jump of [31 * DAY, 400 * DAY, 4 * 365 * DAY]) expect(f.sweep(NOW + jump).removed).toEqual([]);
    await f.backup(NOW + 400 * DAY);
    expect(f.sweep(NOW + 400 * DAY + HOUR).removed).toEqual([]);
    expect(f.copies()).toEqual(all);
    // 돌아온 뒤에도 미래의 백업에 기대지 않고, 평소처럼 센다.
    expect(f.sweep(NOW + HOUR).removed).toEqual([]);
    await f.backup(NOW + 10 * DAY);
    expect(f.sweep(NOW + 11 * DAY).removed).toHaveLength(2);
  });

  test("미래 시각으로 만든 사본은 돌아온 때부터 30일을 센다. 영영 남지도 바로 지워지지도 않는다", async () => {
    const f = setup(), future = NOW + 900 * DAY, name = f.migration(future);
    await f.backup(NOW - DAY);
    expect(f.sweep()).toEqual({ removed: [], errors: [] });
    expect(fs.statSync(join(f.home, name)).mtimeMs).toBe(NOW);
    await f.backup(NOW + 28 * DAY);
    expect(f.sweep(NOW + 29 * DAY).removed).toEqual([]);
    await f.backup(NOW + 30 * DAY);
    expect(f.sweep(NOW + 31 * DAY).removed).toEqual([name]);
  });

  test("시계가 과거로 가 있는 동안에는 지우지 않고, 돌아오면 이름의 시각으로 센다", async () => {
    const f = setup(), fresh = f.migration(NOW - 2 * DAY), old = f.migration(NOW - 31 * DAY);
    await f.backup(NOW - DAY);
    expect(f.sweep(NOW - 3000 * DAY)).toEqual({ removed: [], errors: [] });
    expect(f.sweep().removed).toEqual([old]);
    expect(f.copies()).toEqual([fresh]);
  });

  test("미래 이름의 사본이 진짜 최근 셋을 밀어내지 않는다(DB 를 열 때의 정리)", () => {
    const f = setup(), now = Date.now();
    const future = [1, 2, 3].map(n => f.migration(now + n * 100 * DAY)), recent = [2, 3, 4].map(n => f.migration(now - n * DAY)), extra = f.migration(now - 5 * DAY);
    openDb(f.dbPath).close();
    expect(f.copies()).toEqual([...future, ...recent].sort());
    expect(f.copies()).not.toContain(extra);
  });
});

describe("되돌리기에 쓰는 사본", () => {
  test("업그레이드 기록이 DB 사본으로 가리키는 파일은 이름이 달라도 지우지 않는다", async () => {
    const f = setup();
    await f.backup(NOW - DAY);
    const pointed = f.migration(NOW - 40 * DAY), linked = f.migration(NOW - 41 * DAY), free = f.migration(NOW - 42 * DAY);
    f.record(NOW - 40 * DAY, { database: join(f.home, pointed) });
    const id = f.record(NOW - 41 * DAY);
    fs.linkSync(join(f.home, linked), join(upgradeDir(f.home, id), "iamceo.db"));
    expect(f.sweep().removed).toEqual([free]);
    expect(f.copies()).toEqual([pointed, linked].sort());
  });

  test("끝나지 않은 업그레이드나 되돌리기가 있으면 그 뒤에 만든 사본을 남긴다. 그 뒤에 끝난 업그레이드가 있으면 지운다", async () => {
    for (const how of ["replaced", "started", "rollback_failed", "rolling-back", "unreadable"] as const) {
      const f = setup();
      await f.backup(NOW - DAY);
      const before = f.migration(NOW - 41 * DAY), after = f.migration(NOW - 40 * DAY + HOUR), secretary = f.secretary(NOW - 40 * DAY + HOUR + 1);
      const id = f.record(NOW - 40 * DAY, { phase: how === "rolling-back" || how === "unreadable" ? "done" : how });
      if (how === "rolling-back") fs.writeFileSync(join(upgradeDir(f.home, id), "rolling-back"), "");
      if (how === "unreadable") fs.writeFileSync(join(upgradeDir(f.home, id), "upgrade.json"), "{");
      expect(f.sweep().removed, how).toEqual([before]);
      expect(f.copies(), how).toEqual([after, secretary].sort());
      f.record(NOW - 10 * DAY);
      expect(f.sweep().removed.sort(), how).toEqual([after, secretary].sort());
    }
  });

  test("미래 시각으로 적힌 끝난 업그레이드가 있어도, 도중에 멈춘 업그레이드의 사본을 남긴다", async () => {
    const f = setup();
    await f.backup(NOW - DAY);
    const mine = f.migration(NOW - 40 * DAY + HOUR);
    f.record(NOW + 500 * DAY);
    f.record(NOW - 40 * DAY, { phase: "replaced" });
    expect(f.sweep()).toEqual({ removed: [], errors: [] });
    expect(f.copies()).toEqual([mine]);
  });
});

test("저장소 정리가 함께 지우고 결과에 적는다", async () => {
  const f = setup();
  await f.backup(NOW - DAY);
  const old = f.migration(NOW - 31 * DAY), recent = f.migration(NOW - DAY);
  const options = { uploadsDir: join(f.home, "uploads"), inboxDir: join(f.home, "inbox"), backupDir: f.backupDir, references: { isReferenced: () => true } };
  expect(new StorageMaintenance(options).sweep(NOW).dbCopies).toBeUndefined();
  const result = new StorageMaintenance({ ...options, dbCopies: { dbPath: f.dbPath, home: f.home } }).sweep(NOW);
  expect(result.dbCopies).toEqual({ removed: [old], errors: [] });
  expect(result.errors).toEqual([]);
  expect(f.copies()).toEqual([basename(recent)]);
  // 서버의 정기 정리에 이어져 있다.
  expect(fs.readFileSync(join(import.meta.dir, "../bin/iamceo.ts"), "utf8")).toContain("dbCopies: { dbPath: config.dbPath, home: config.home }");
});
