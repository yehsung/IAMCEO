// 업그레이드·되돌리기·제거가 함께 쓰는 서버 확인과 DB·폴더 다루기.
import { Database } from "bun:sqlite";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { say } from "../cli-text.ts";
import { cloneDatabase } from "../backup.ts";
import type { Config } from "../config.ts";
import { acquireHomeOwner, HomeOwnershipError, type HomeOwner } from "../home-owner.ts";
import { LifecycleError } from "./launchd.ts";
import { localFetch } from "../local-proof.ts";

/** 이 Mac 안에서 서버에 닿는 주소. bin/iamceo.ts 의 localUrl 과 같은 규칙이다. */
export function localBase(config: Pick<Config, "hosts" | "port">): string {
  const host = config.hosts.includes("127.0.0.1") || config.hosts.some(h => h === "0.0.0.0" || h === "localhost") ? "127.0.0.1" : config.hosts[0]!;
  return `http://${host.includes(":") ? `[${host}]` : host}:${config.port}`;
}

export interface ExpectedRuntime { buildId: string | null; version: string }
export type ReadinessCheck = (config: Config, expected: ExpectedRuntime, timeoutMs: number) => Promise<void>;

/**
 * 인증된 /api/readiness 로 '이 실행 파일이 떠서 복구까지 끝났다'를 확인한다. buildId 가 null 이면 버전만 대조한다.
 * 살아 있다(health)만으로는 어느 판이 떠 있는지 모른다.
 */
export async function waitReady(config: Config, expected: ExpectedRuntime, timeoutMs: number,
  options: { fetch?: typeof fetch; pollMs?: number } = {}): Promise<void> {
  const deadline = Date.now() + Math.max(1, timeoutMs);
  let reason = say("서버 응답 없음", "no answer from the server");
  do {
    try {
      const response = await (options.fetch ?? localFetch())(`${localBase(config)}/api/readiness`, {
        headers: { Authorization: `Bearer ${config.accessCode}` }, redirect: "error",
        signal: AbortSignal.timeout(Math.max(1, Math.min(3_000, deadline - Date.now()))),
      });
      if (response.status === 401 || response.status === 403) throw new LifecycleError(say("서버가 접속 코드를 받지 않습니다", "The server refused the access code"));
      const body = await response.json().catch(() => null) as { ok?: boolean; daemon?: { ready?: boolean; buildId?: string; version?: string } | null } | null;
      const daemon = body?.daemon;
      if (response.status === 200 && body?.ok === true && daemon?.ready === true && daemon.version === expected.version &&
          (expected.buildId === null || daemon.buildId === expected.buildId)) return;
      reason = !daemon ? say(`준비 중(HTTP ${response.status})`, `starting (HTTP ${response.status})`)
        : daemon.version !== expected.version || (expected.buildId !== null && daemon.buildId !== expected.buildId)
          ? say(`다른 판이 떠 있음(${daemon.version ?? "?"})`, `a different build is running (${daemon.version ?? "?"})`)
          : say("복구가 끝나기를 기다리는 중", "waiting for recovery to finish");
    } catch (error) {
      if (error instanceof LifecycleError) throw error;
      reason = say("서버 응답 없음", "no answer from the server");
    }
    if (Date.now() < deadline) await Bun.sleep(Math.min(Math.max(1, options.pollMs ?? 500), Math.max(1, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new LifecycleError(say(`서버가 제한 시간 안에 준비되지 않았습니다: ${reason}`, `The server was not ready in time: ${reason}`));
}

/** 다른 프로세스(내려가는 중인 서버)가 홈을 놓을 때까지 기다린다. */
export async function waitHomeOwner(home: string, timeoutMs: number, sleep: (ms: number) => Promise<unknown>): Promise<HomeOwner> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return acquireHomeOwner(home); }
    catch (error) {
      if (!(error instanceof HomeOwnershipError) || Date.now() >= deadline) {
        throw new LifecycleError(say(`서버가 데이터 폴더를 아직 쓰고 있습니다: ${home}`, `The server is still using the data folder: ${home}`));
      }
      await sleep(250);
    }
  }
}

/** DB 의 스키마 판. 쓰기 없이 읽는다. -shm 없이 남은 WAL DB 는 내용을 바꾸지 않는 읽기/쓰기 연결로 머리만 읽는다. */
export function databaseSchema(path: string): number {
  const read = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  let db: Database | undefined;
  try { db = new Database(path, { readonly: true }); return read(db); }
  catch (error) {
    db?.close();
    db = undefined;
    if ((error as { code?: string }).code !== "SQLITE_CANTOPEN") throw error;
    db = new Database(path, { readwrite: true, create: false });
    return read(db);
  } finally { db?.close(); }
}

function fsyncFile(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function copyWholeDatabase(source: string, target: string): void {
  try {
    const db = new Database(source, { readonly: true });
    try { db.exec("PRAGMA busy_timeout = 5000"); db.query("VACUUM INTO ?").run(target); }
    finally { db.close(); }
  } catch (error) {
    // -shm 없이 남은 WAL DB 는 읽기 전용으로 못 연다. 반영되지 않은 WAL 이 없을 때만 파일을 그대로 복사한다.
    if ((error as { code?: string }).code !== "SQLITE_CANTOPEN" || (statSync(`${source}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) throw error;
    copyFileSync(source, target, constants.COPYFILE_EXCL);
  }
}

/**
 * 되돌리는 데 쓰는 DB 사본. APFS 볼륨이면 복제해(server/backup.ts cloneDatabase) 바로 끝나고 자리를 차지하지 않는다. 안 되면 예전처럼 원본을 읽기
 * 전용으로 열어 VACUUM INTO 로 반영된 WAL 까지 담은 독립 사본을 만든다. 어느 쪽이든 사본을 무결성 검사한다. 돌려주는 값은 사본의 스키마 판이다.
 */
export function snapshotDatabase(source: string, target: string): number {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  if (!cloneDatabase(source, target)) copyWholeDatabase(source, target);
  chmodSync(target, 0o600);
  const copy = new Database(target, { readonly: true });
  try {
    const checks = copy.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
    if (checks.length !== 1 || checks[0]!.integrity_check !== "ok") throw new LifecycleError(say("DB 사본의 무결성 검사가 실패했습니다", "The database copy failed its integrity check"));
    const version = copy.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    fsyncFile(target);
    return version;
  } finally { copy.close(); }
}

/** 아직 본 파일에 합치지 않은 -wal 이 있는가. 그때는 본 파일과 함께 다뤄야 한다. */
export function pendingWal(db: string): boolean { return existsSync(db + "-wal") && statSync(db + "-wal").size > 0; }
/** 같은 파일에 이름을 하나 더 붙인다. 링크를 못 만드는 볼륨이거나 파일이 없으면 false. */
export function keepLink(file: string, name: string): boolean {
  try { linkSync(file, name); return true; } catch { return false; }
}

/**
 * 홈의 DB 를 사본으로 되돌린다. 지금 DB(-wal·-shm 포함)는 지우지 않고 aside 폴더로 옮긴다.
 * 호출하는 쪽이 홈 잠금을 쥐고 있어야 한다(서버가 꺼져 있다는 증거).
 */
export function restoreDatabase(owner: HomeOwner, snapshot: string, aside: string): void {
  const live = join(owner.home, "iamceo.db");
  if (!existsSync(snapshot)) throw new LifecycleError(say(`되돌릴 DB 사본이 없습니다: ${snapshot}`, `The database copy to restore is missing: ${snapshot}`));
  // 사본을 다 옮겨 적은 뒤에야 지금 DB 를 뺀다. 예전에는 먼저 빼서, 복사가 실패하면(디스크 가득 참 등) DB 가 없는 홈이 남고 서버가 빈 DB 로 떴다.
  const temp = join(owner.home, `.iamceo.db.restore-${process.pid}`);
  const moved: string[] = [];
  let linked = false;
  try {
    rmSync(temp, { force: true }); // 같은 번호의 프로세스가 도중에 죽어 남긴 것
    copyFileSync(snapshot, temp, constants.COPYFILE_EXCL);
    chmodSync(temp, 0o600);
    fsyncFile(temp);
    // 0.5.0: 옆 사본은 이름만 하나 더 붙여(하드 링크) 만들고 사본으로 한 번에 덮는다. 먼저 빼면 그 사이에 꺼졌을 때 DB 가 없는 홈이 남고, 이미 돌려놓은 옛 판은
    // 끊긴 되돌리기를 몰라 빈 DB 로 뜬다. 아직 본 파일에 합치지 않은 -wal 이 있으면 둘이 갈라지지 않게 예전처럼 함께 옮긴다.
    if (existsSync(live) && !pendingWal(live)) { mkdirSync(aside, { recursive: true, mode: 0o700 }); linked = keepLink(live, join(aside, "iamceo.db")); }
    for (const suffix of linked ? ["-wal", "-shm"] : ["", "-wal", "-shm"]) {
      if (existsSync(live + suffix)) { mkdirSync(aside, { recursive: true, mode: 0o700 }); renameSync(live + suffix, join(aside, `iamceo.db${suffix}`)); moved.push(suffix); }
    }
    renameSync(temp, live);
  } catch (error) {
    for (const suffix of moved) renameSync(join(aside, `iamceo.db${suffix}`), live + suffix);
    if (linked) rmSync(join(aside, "iamceo.db"), { force: true });
    rmSync(temp, { force: true });
    throw error;
  }
  const dir = openSync(owner.home, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

/** 같은 볼륨이면 이름만 바꾼다. 다른 볼륨이면 ditto 로 복사한 뒤 원래 것을 지운다. */
export function moveBundle(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  if (existsSync(target)) throw new LifecycleError(say(`옮길 자리에 이미 무엇이 있습니다: ${target}`, `Something already exists at ${target}`));
  try { renameSync(source, target); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error; }
  const copied = Bun.spawnSync(["/usr/bin/ditto", source, target], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  if (copied.exitCode !== 0) {
    try { rmSync(target, { recursive: true, force: true }); } catch { /* 반쯤 만든 사본 */ }
    throw new LifecycleError(say(`앱을 옮기지 못했습니다: ${copied.stderr.toString().trim()}`, `Could not move the app: ${copied.stderr.toString().trim()}`));
  }
  rmSync(source, { recursive: true });
}
