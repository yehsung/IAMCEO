// DB 파일을 담고 검사하는 일(server/backup.ts 에서 옮겼다). 정기 백업·업그레이드 직전 사본·이주 전 사본(server/db.ts openDb)이 함께 쓴다.
// backup.ts 가 db.ts 를 가져오므로, db.ts 도 쓸 수 있게 서버의 다른 파일을 가져오지 않는 파일로 둔다.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, fstatSync, fsyncSync, openSync, readSync, rmSync, statSync } from "node:fs";

/**
 * 한 덩어리로 오래 걸리는 일(DB 무결성·외래 키 검사, DB 복제·VACUUM INTO, DB 파일 전체 해시). 정기 백업은 이것을 작업 스레드에서
 * 돌려 서버를 멈추지 않는다(11-22: 원본 검사·VACUUM INTO·사본 검사가 서버 스레드를 1.4초까지 붙잡았고 DB 크기에 비례해 늘었다).
 * 동기 호출(createBackup·verifyBackup·restore)과 작업 스레드를 쓸 수 없을 때는 예전처럼 이 스레드에서 돈다.
 */
export type BackupTask =
  | { op: "check"; path: string; maxVersion: number }
  | { op: "vacuum"; source: string; target: string }
  | { op: "clone"; source: string; target: string }
  | { op: "digest"; path: string };

interface BackupTaskDeps {
  Database: typeof Database;
  openSync: typeof openSync;
  fstatSync: typeof fstatSync;
  readSync: typeof readSync;
  closeSync: typeof closeSync;
  fsyncSync: typeof fsyncSync;
  statSync: typeof statSync;
  copyFileSync: typeof copyFileSync;
  rmSync: typeof rmSync;
  constants: typeof constants;
  createHash: typeof createHash;
}

/**
 * 일부러 바깥 이름을 쓰지 않는다: 이 함수의 소스(Function.prototype.toString)가 그대로 작업 스레드의 프로그램이 된다.
 * 매개변수와 언어 기본 전역(Buffer·Error·Atomics)만 쓴다. `checkOpen` 은 이미 연 DB(복원)를 이 스레드에서 검사할 때만 쓴다.
 */
export function backupTask(deps: BackupTaskDeps, task: BackupTask | { op: "checkOpen"; db: Database; maxVersion: number }): unknown {
  const check = (db: Database, maxVersion: number): number => {
    const stored = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    // 1000 은 server/artifact-pictures.ts PICTURE_SCHEMA_FENCE(자료 그림을 파일로 옮긴 DB 의 표시). 이 함수는 바깥 이름을 쓸 수 없다.
    const version = stored >= 1000 && stored < 2000 ? stored - 1000 : stored;
    if (version < 1 || version > maxVersion) throw new Error("Unsupported backup DB schema");
    const checks = db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
    if (checks.length !== 1 || checks[0]!.integrity_check !== "ok") throw new Error("Backup DB integrity check failed");
    if (db.query("PRAGMA foreign_key_check").all().length) throw new Error("Backup DB foreign key check failed");
    return version;
  };
  if (task.op === "checkOpen") return check(task.db, task.maxVersion);
  if (task.op === "digest") {
    const { openSync, fstatSync, readSync, closeSync, constants, createHash } = deps;
    const input = openSync(task.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = fstatSync(input);
      if (!before.isFile()) throw new Error("Backup input must be a regular file");
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(1024 * 1024);
      let size = 0;
      for (let count; (count = readSync(input, buffer, 0, buffer.length, null)) > 0;) {
        hash.update(buffer.subarray(0, count));
        size += count;
      }
      const after = fstatSync(input);
      if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error("Backup input changed during copy");
      return { size, sha256: hash.digest("hex") };
    } finally { closeSync(input); }
  }
  if (task.op === "clone") {
    // 디스크-3: WAL 을 본 파일에 다 옮기고, 쓰기 잠금을 쥔 채(그 사이 아무도 쓰지 못한다) 파일을 APFS 로 복제한다. 사본은 원본과 블록을
    // 나눠 가져 자리를 차지하지 않는다. 담지 못했으면 false: 부르는 쪽이 VACUUM INTO 로 한다. 잠금은 수십 ms 만 쥔다.
    const { openSync, closeSync, fsyncSync, statSync, copyFileSync, rmSync, constants } = deps;
    let cloned = false;
    const db = new deps.Database(task.source, { readwrite: true, create: false });
    try {
      db.exec("PRAGMA busy_timeout = 250");
      for (let attempt = 0, busy = false; attempt < 5 && !cloned; attempt++) {
        // 다른 연결이 쓰는 중이라 못 했으면 다섯 번이 몇 ms 만에 끝나 버린다. 쓰던 것이 끝나도록 점점 길게 쉬었다 다시 한다(모두 합쳐 0.4초 안쪽).
        // WAL 에 새 글이 들어 다시 할 때는 쉬지 않는다: 쉬는 동안 또 쌓여 같은 까닭으로 놓친다.
        if (busy) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + attempt * 30);
        busy = true;
        let locked = false;
        try {
          const checkpoint = db.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get();
          if (checkpoint?.busy) continue;
          db.exec("BEGIN IMMEDIATE");
          locked = true;
          // 체크포인트와 잠금 사이에 누가 썼으면 그 글은 아직 WAL 에만 있다. 처음부터 다시 한다.
          if ((statSync(`${task.source}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) { busy = false; continue; }
          copyFileSync(task.source, task.target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
          cloned = true;
        } catch (error) {
          if (!String((error as { code?: unknown }).code).startsWith("SQLITE_BUSY")) throw error;
        } finally { if (locked) db.exec("ROLLBACK"); }
      }
    } finally { db.close(); }
    if (!cloned) return false;
    // 사본의 머리에는 WAL 로 쓰던 표시가 남아 있다. 옆 파일(-wal·-shm) 없이 읽기 전용으로 열리는 한 파일로 바꾼다.
    const copy = new deps.Database(task.target, { readwrite: true, create: false });
    try {
      const mode = copy.query<{ journal_mode: string }, []>("PRAGMA journal_mode = DELETE").get();
      if (mode?.journal_mode !== "delete") throw new Error("Backup DB copy kept its write-ahead log");
    } finally { copy.close(); }
    // macOS 의 SQLite 는 저널 방식을 바꿔 닫아도 -shm 을 남긴다. 닫힌 사본의 것이라 내용이 없다.
    if ((statSync(`${task.target}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) throw new Error("Backup DB copy kept its write-ahead log");
    for (const suffix of ["-wal", "-shm"]) rmSync(task.target + suffix, { force: true });
    const fd = openSync(task.target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { fsyncSync(fd); } finally { closeSync(fd); }
    return true;
  }
  if (task.op === "vacuum") {
    const db = new deps.Database(task.source, { readonly: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.query("VACUUM INTO ?").run(task.target);
    } finally { db.close(); }
    // Flush the new copy here too, so publishing's fsync on the server thread has nothing large left to write.
    const fd = deps.openSync(task.target, deps.constants.O_RDONLY | deps.constants.O_NOFOLLOW);
    try { deps.fsyncSync(fd); } finally { deps.closeSync(fd); }
    return null;
  }
  const db = new deps.Database(task.path, { readonly: true });
  try { return check(db, task.maxVersion); } finally { db.close(); }
}

/** Live bindings: tests that spy on node:fs see these reads too. */
export const hereDeps = (): BackupTaskDeps => ({ Database, openSync, fstatSync, readSync, closeSync, fsyncSync, statSync, copyFileSync, rmSync, constants, createHash });

/**
 * DB 를 APFS 복제로 담는다(부르는 스레드에서). 담았으면 true. 복제할 수 없는 볼륨이거나 잠금을 얻지 못했으면 만들다 만 것을 치우고 false 다:
 * 부르는 쪽이 VACUUM INTO 로 한다. 원본에는 WAL 을 본 파일로 옮기는 것 말고는 쓰지 않는다. target 은 아직 없는 이름이어야 한다.
 */
export function cloneDatabase(source: string, target: string): boolean {
  if (existsSync(target)) throw new Error("Database copy target already exists");
  try { if (runTaskHere({ op: "clone", source, target }) === true) return true; }
  catch { /* 아래에서 치우고 VACUUM INTO 로 넘긴다. DB 가 상한 것이면 그쪽 검사가 까닭을 말한다. */ }
  removeDatabaseCopy(target);
  return false;
}

export function removeDatabaseCopy(target: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(target + suffix, { force: true });
}

export function runTaskHere(task: BackupTask): unknown {
  return backupTask(hereDeps(), task);
}
