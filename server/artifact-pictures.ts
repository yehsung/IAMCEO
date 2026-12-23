// 0.3.5: 자료(아티팩트) html 안에 글자로 들어 있는 그림(data:…;base64,…)을 내용 해시 이름의 파일로 한 번만 둔다.
//
// - 그림을 뺀 글은 files.html 에, 그림이 있던 자리와 해시는 artifact_html_pictures 에, 원래 html 전체의 SHA-256 은 artifact_html_moves 에 있다.
//   artifact_html_moves 에 행이 없는 자료는 예전 그대로다(files.html 이 원본 전체).
// - 그림 파일은 DB 옆 `artifact-media/<앞 두 글자>/<sha256>` 이다. 파일을 쓰고 fsync 한 뒤에만 행을 바꾼다. 한 번 쓴 파일은 고치지 않는다.
// - 읽는 쪽은 readArtifactHtml 하나만 쓴다. 되돌린 html 의 SHA-256 이 원래 값과 다르면 자료를 내주지 않고 오류를 낸다(그림이 빠진 html 을 조용히 내주지 않는다).
// - 저절로 옮기지 않는다. 있는 자료는 `iamceo files pictures move` 로만 옮기고, 새 자료는 설정(기본 꺼짐)을 켰을 때만 이렇게 담는다.
// - 옮긴 자료가 하나라도 있으면 DB 의 user_version 에 PICTURE_SCHEMA_FENCE 를 더해 둔다: 이 방식을 모르는 옛 서버는 그 DB 를 열지 않는다.
//   `iamceo files pictures put-back` 이 모두 되돌리면 표시도 지워져 옛 서버가 다시 연다.
import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

/** 이보다 짧은 조각은 html 에 그대로 둔다(작은 아이콘까지 파일로 빼면 파일 수만 늘고 줄어드는 것은 거의 없다). */
export const PICTURE_MIN_CHARS = 4096;
export const PICTURE_DIR = "artifact-media";
/** user_version 에 더하는 값. 옛 서버는 이 DB 를 '미래 스키마'로 보고 아무것도 바꾸지 않은 채 멈춘다. */
export const PICTURE_SCHEMA_FENCE = 1000;
/** 하루가 안 된 파일은 치우지 않는다(지금 쓰는 중인 것과 헷갈리지 않게). */
export const PICTURE_SWEEP_GRACE_MS = 86_400_000;
const SETTING_KEY = "artifactPictures";
const MARK = ";base64,";
const SHA = /^[a-f0-9]{64}$/;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS artifact_html_moves (
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    html_sha256 TEXT NOT NULL,
    html_bytes INTEGER NOT NULL,
    moved_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS artifact_html_pictures (
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    position INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    PRIMARY KEY (file_id, seq)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS artifact_html_pictures_sha ON artifact_html_pictures(sha256, size);
`;

/** 판 번호를 올리지 않는다(옮긴 자료가 없으면 이전 판 서버도 이 DB 를 그대로 연다). html 읽기가 이 표를 보므로 못 만들면 서버가 뜨지 않는다. */
export function ensureArtifactPictureSchema(db: Database): void {
  db.exec(SCHEMA);
}

/** user_version 에서 스키마 판만. 표시가 없으면 그대로다. */
export function plainSchemaVersion(userVersion: number): number {
  return userVersion >= PICTURE_SCHEMA_FENCE && userVersion < PICTURE_SCHEMA_FENCE * 2 ? userVersion - PICTURE_SCHEMA_FENCE : userVersion;
}

/** `now` 의 DB 를 `from` 때의 서버가 열지 못하는가(스키마 판이 올랐거나, 그 뒤에 자료 그림을 파일로 옮겼다). */
export function needsOlderDatabase(from: number, now: number): boolean {
  return plainSchemaVersion(now) > plainSchemaVersion(from) || picturesMovedSince(from, now);
}

export function picturesMovedSince(from: number, now: number): boolean {
  return plainSchemaVersion(now) !== now && plainSchemaVersion(from) === from;
}

function userVersion(db: Database): number {
  return db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
}

/** 거래 안에서 부른다(PRAGMA user_version 도 거래에 묶인다). */
function setFence(db: Database, on: boolean): void {
  const now = userVersion(db), next = plainSchemaVersion(now) + (on ? PICTURE_SCHEMA_FENCE : 0);
  if (next !== now) db.exec(`PRAGMA user_version = ${next}`);
}

/** 그림 파일이 없거나 내용이 다르다. 자료 하나의 문제이고 DB 는 멀쩡하다. */
export class ArtifactPictureError extends Error {
  constructor(readonly fileId: string, readonly sha256: string | null) {
    super("Artifact picture file is missing or damaged");
    this.name = "ArtifactPictureError";
  }
}

export function pictureDir(databasePath: string): string { return join(dirname(databasePath), PICTURE_DIR); }
/** `artifact-media/` 안에서의 자리. 백업과 복원도 같은 모양을 쓴다. */
export function pictureName(sha256: string): string {
  if (!SHA.test(sha256)) throw new Error("Invalid picture hash");
  return `${sha256.slice(0, 2)}/${sha256}`;
}

function dirOf(db: Database): string | null {
  return db.filename && db.filename !== ":memory:" ? pictureDir(db.filename) : null;
}

const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const encodedChars = (size: number) => Math.ceil(size / 3) * 4;

interface Picture { position: number; sha256: string; size: number }
interface SplitPicture extends Picture { bytes: Buffer }

const BASE64 = (() => {
  const table = new Uint8Array(128);
  for (const char of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/") table[char.charCodeAt(0)] = 1;
  return table;
})();

/** 그림을 뺀 글과 그림들. 다시 끼웠을 때 글자 하나까지 같은 조각만 뺀다(줄바꿈이 든 base64 등은 그대로 둔다). */
export function splitPictures(html: string): { text: string; pictures: SplitPicture[] } {
  const kept: string[] = [], pictures: SplitPicture[] = [];
  let from = 0, length = 0;
  for (let at = html.indexOf(MARK); at !== -1;) {
    const start = at + MARK.length;
    let end = start;
    while (end < html.length && BASE64[html.charCodeAt(end)] === 1) end++;
    for (let pad = 0; pad < 2 && html[end] === "="; pad++) end++;
    if (end - start >= PICTURE_MIN_CHARS && (end - start) % 4 === 0) {
      const encoded = html.slice(start, end), bytes = Buffer.from(encoded, "base64");
      if (bytes.toString("base64") === encoded) {
        kept.push(html.slice(from, start));
        length += start - from;
        pictures.push({ position: length, sha256: sha256(bytes), size: bytes.length, bytes });
        from = end;
      }
    }
    at = html.indexOf(MARK, end);
  }
  return { text: kept.join("") + html.slice(from), pictures };
}

function joinPictures(text: string, pictures: readonly Picture[], encoded: (picture: Picture) => string): string {
  const parts: string[] = [];
  let from = 0;
  for (const picture of pictures) {
    parts.push(text.slice(from, picture.position), encoded(picture));
    from = picture.position;
  }
  parts.push(text.slice(from));
  return parts.join("");
}

// ---- 파일 ----

function readPicture(dir: string | null, picture: Picture): Buffer | null {
  if (!dir) return null;
  let fd: number | undefined;
  try {
    fd = openSync(join(dir, pictureName(picture.sha256)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== picture.size) return null;
    return readFileSync(fd);
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function realDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new Error("Picture folder must be a real directory");
}

/** 새 자료를 올리는 길(한 거래 안이라 기다릴 수 없다). 돌아오면 파일과 폴더가 모두 디스크에 있다. */
function writePicturesNow(dir: string, pictures: readonly SplitPicture[]): void {
  realDirectory(dir);
  const touched = new Set<string>();
  for (const picture of pictures) {
    const path = join(dir, pictureName(picture.sha256)), folder = dirname(path);
    if (readPicture(dir, picture)?.equals(picture.bytes)) continue;
    realDirectory(folder);
    const temp = join(folder, `.${randomUUID()}.tmp`);
    try {
      const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, picture.bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, path);
    } catch (error) { try { unlinkSync(temp); } catch { /* 만들지 못했거나 이미 옮겼다 */ } throw error; }
    touched.add(folder);
  }
  for (const folder of touched) syncDirectory(folder);
  if (touched.size) syncDirectory(dir);
}

/**
 * 없거나 깨진 그림 파일을 예전 백업에서 되살린다(최근 것부터). 이름이 곧 내용 해시라 해시가 맞는 것만 쓴다. 되살렸으면 true.
 * backups 는 `snapshot-…` 폴더들이 있는 백업 폴더다.
 */
export function revivePicture(dir: string, backups: string, picture: { sha256: string; size: number }): boolean {
  let names: string[];
  try { names = readdirSync(backups).filter((name) => name.startsWith("snapshot-")).sort().reverse(); } catch { return false; }
  for (const name of names) {
    const bytes = readPicture(join(backups, name, PICTURE_DIR), { ...picture, position: 0 });
    if (!bytes || sha256(bytes) !== picture.sha256) continue;
    writePicturesNow(dir, [{ ...picture, position: 0, bytes }]);
    return true;
  }
  return false;
}

/** 이 그림을 쓰는 자료들. */
export function pictureOwners(db: Database, hash: string): string[] {
  return db.query<{ id: string }, [string]>("SELECT DISTINCT file_id AS id FROM artifact_html_pictures WHERE sha256 = ? ORDER BY file_id").all(hash).map((row) => row.id);
}

/** 그림 파일이 없거나 크기가 다른 자료들(내용까지는 읽지 않는다). */
function filesMissingPictures(db: Database): string[] {
  const dir = dirOf(db), missing = pictureInventory(db).filter((picture) => {
    try { const stat = lstatSync(join(dir!, pictureName(picture.sha256))); return !stat.isFile() || stat.size !== picture.size; } catch { return true; }
  });
  return [...new Set(missing.flatMap((picture) => pictureOwners(db, picture.sha256)))].sort();
}

/** 있는 자료를 옮기는 길. 쓰기와 fsync 를 다른 스레드에서 한다(서버를 붙잡지 않는다). */
async function writePictures(dir: string, pictures: readonly SplitPicture[]): Promise<void> {
  realDirectory(dir);
  const touched = new Set<string>();
  for (const picture of new Map(pictures.map((p) => [p.sha256, p])).values()) {
    const path = join(dir, pictureName(picture.sha256)), folder = dirname(path);
    const existing = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
    if (existing) {
      let same = false;
      try { const stat = await existing.stat(); same = stat.isFile() && stat.size === picture.size && picture.bytes.equals(await existing.readFile()); }
      catch { /* 못 읽는 파일은 새로 쓴다 */ }
      finally { await existing.close(); }
      if (same) continue;
    }
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) throw new Error("Picture folder must be a real directory");
    const temp = join(folder, `.${randomUUID()}.tmp`);
    try {
      const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await file.writeFile(picture.bytes); await file.sync(); } finally { await file.close(); }
      await rename(temp, path);
    } catch (error) { await unlink(temp).catch(() => {}); throw error; }
    touched.add(folder);
  }
  for (const folder of [...touched, ...(touched.size ? [dir] : [])]) {
    const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
  }
}

// ---- 읽기 ----

function picturesOf(db: Database, fileId: string): Picture[] {
  return db.query<Picture, [string]>("SELECT position, sha256, size FROM artifact_html_pictures WHERE file_id = ? ORDER BY seq").all(fileId);
}

/** 자료의 원본 html. 옮긴 자료는 그림을 다시 끼우고 전체 해시를 맞춰 본 뒤에만 준다. 그림 파일이 없거나 깨졌으면 ArtifactPictureError. */
export function readArtifactHtml(db: Database, fileId: string): string | null {
  const row = db.query<{ html: string | null; expected: string | null }, [string]>(
    "SELECT f.html AS html, m.html_sha256 AS expected FROM files f LEFT JOIN artifact_html_moves m ON m.file_id = f.id WHERE f.id = ?").get(fileId);
  if (!row || row.html === null) return null;
  return row.expected === null ? row.html : restoreHtml(db, fileId, row.html, row.expected);
}

function restoreHtml(db: Database, fileId: string, text: string, expected: string): string {
  const dir = dirOf(db), seen = new Map<string, string>();
  const html = joinPictures(text, picturesOf(db, fileId), (picture) => {
    let encoded = seen.get(picture.sha256);
    if (encoded === undefined) {
      const bytes = readPicture(dir, picture);
      if (!bytes) throw new ArtifactPictureError(fileId, picture.sha256);
      seen.set(picture.sha256, encoded = bytes.toString("base64"));
    }
    return encoded;
  });
  if (sha256(html) !== expected) throw new ArtifactPictureError(fileId, null);
  return html;
}

/**
 * 검색 색인이 읽는 앞부분: 그림을 옮기지 않았을 때의 `substr(html, 1, limit)` 와 같은 글자. `text` 는 옮긴 글의 `substr(html, 1, limit)`.
 * 그림 파일이 없어도 색인은 만든다(본문 글은 그대로라 같은 길이의 채움 글자로 자리만 맞춘다).
 */
export function indexedArtifactHtml(db: Database, fileId: string, text: string, limit: number): string {
  if (!db.query("SELECT 1 FROM artifact_html_moves WHERE file_id = ?").get(fileId)) return text;
  const dir = dirOf(db), needed: Picture[] = [];
  let length = 0;
  for (const picture of picturesOf(db, fileId)) {
    // 글자 수(코드 포인트)는 길이(UTF-16)의 절반보다 적지 않다. limit 의 두 배 뒤는 색인에 들어가지 않는다.
    if (picture.position > text.length || picture.position + length > limit * 2) break;
    needed.push(picture);
    length += encodedChars(picture.size);
  }
  const html = joinPictures(text, needed, (picture) => readPicture(dir, picture)?.toString("base64") ?? "A".repeat(encodedChars(picture.size)));
  return Array.from(html.slice(0, limit * 2)).slice(0, limit).join("");
}

/** 백업·복원이 함께 담을 그림 파일들. 이 표가 없는 옛 DB 는 빈 목록이다. */
export function pictureInventory(db: Database): { sha256: string; size: number }[] {
  if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'artifact_html_pictures'").get()) return [];
  return db.query<{ sha256: string; size: number }, []>("SELECT DISTINCT sha256, size FROM artifact_html_pictures ORDER BY sha256").all();
}

// ---- 새 자료 ----

export function newFilePicturesEnabled(db: Database): boolean {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(SETTING_KEY);
  try { return (JSON.parse(row?.value ?? "null") as { newFiles?: unknown } | null)?.newFiles === true; } catch { return false; }
}

function setNewFilePictures(db: Database, on: boolean): void {
  db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SETTING_KEY, JSON.stringify({ newFiles: on }));
}

function recordMove(db: Database, fileId: string, html: string, pictures: readonly Picture[]): void {
  db.query("INSERT INTO artifact_html_moves (file_id, html_sha256, html_bytes, moved_at) VALUES (?, ?, ?, ?)").run(fileId, sha256(html), Buffer.byteLength(html), new Date().toISOString());
  const insert = db.query("INSERT INTO artifact_html_pictures (file_id, seq, position, sha256, size) VALUES (?, ?, ?, ?, ?)");
  pictures.forEach((picture, seq) => insert.run(fileId, seq, picture.position, picture.sha256, picture.size));
  setFence(db, true);
}

/**
 * 새 자료를 넣는 거래 안에서 부른다. 설정이 꺼져 있거나(기본) 뺄 그림이 없으면 null 이고 예전처럼 통째로 넣는다.
 * 그림 파일을 쓰지 못해도 null 이다: 자료 올리기는 이 기능 때문에 실패하지 않는다.
 */
export function prepareNewHtml(db: Database, html: string | null | undefined): { text: string; record(fileId: string): void } | null {
  // 짝 없는 글자가 든 html 은 DB 가 넣으면서 바꾼다. 원래 값의 해시를 정할 수 없으니 예전처럼 둔다.
  if (!html || html.length < PICTURE_MIN_CHARS || !html.isWellFormed() || !newFilePicturesEnabled(db)) return null;
  const dir = dirOf(db);
  if (!dir) return null;
  try {
    const { text, pictures } = splitPictures(html);
    if (!pictures.length) return null;
    writePicturesNow(dir, pictures);
    return { text, record: (fileId) => recordMove(db, fileId, html, pictures) };
  } catch (error) {
    console.warn(`[artifact-pictures] 새 자료의 그림을 따로 담지 못해 DB 에 통째로 넣습니다 (${(error as { code?: string }).code ?? (error as Error).name})`);
    return null;
  }
}

// ---- 있는 자료 옮기기와 되돌리기 ----

export interface PictureBatch {
  /** 다음 묶음에 그대로 넘긴다. */
  cursor: string;
  done: boolean;
  /** 읽어 본 자료 / 바꾼(시험 실행이면 바꿀) 자료 / 그림 조각 수. */
  scanned: number;
  changed: number;
  pictures: number;
  /** 바꾼 자료들의 DB 안 html 바이트: 전과 후. */
  bytesBefore: number;
  bytesAfter: number;
  /** 바꾸지 못한 자료 id. 원래대로 남아 있다. */
  failed: string[];
  /** put-back 의 allowMissing 에서만: 되살릴 수 없는 그림을 빈 그림으로 바꿔 되돌린 자료 id. */
  withoutPictures?: string[];
  /** 시험 실행에서만: 이 묶음에 나온 그림의 [해시, 크기]. 부르는 쪽이 겹침을 센다. */
  seen?: [string, number][];
}
export interface PictureBatchOptions { cursor?: string; dryRun?: boolean; budgetMs?: number }

const BATCH_BUDGET_MS = 1500;
/** 도는 일이 있는 DB 의 경로. Store 는 연결을 감싸 쓰므로(server/store.ts) 객체로는 같은 DB 인지 알 수 없다. */
const running = new Set<string>();
export class ArtifactPicturesBusyError extends Error {
  constructor() { super("Another picture task is running"); this.name = "ArtifactPicturesBusyError"; }
}

async function exclusive<T>(db: Database, work: () => Promise<T>): Promise<T> {
  if (running.has(db.filename)) throw new ArtifactPicturesBusyError();
  running.add(db.filename);
  try { return await work(); } finally { running.delete(db.filename); }
}

/** 자료마다 이벤트 루프를 놓고 그만큼 쉬고, 시간이 다 되면 다음 묶음의 자리를 돌려준다. 묶음 사이에 멈춰도 한 일은 남는다. */
async function eachFile(ids: string[], options: PictureBatchOptions, work: (id: string, out: PictureBatch) => Promise<void>): Promise<PictureBatch> {
  const out: PictureBatch = { cursor: options.cursor ?? "", done: true, scanned: 0, changed: 0, pictures: 0, bytesBefore: 0, bytesAfter: 0, failed: [], ...(options.dryRun ? { seen: [] } : {}) };
  const ends = performance.now() + (options.budgetMs ?? BATCH_BUDGET_MS);
  for (const id of ids) {
    if (out.scanned && performance.now() >= ends) { out.done = false; break; }
    const started = performance.now();
    try { await work(id, out); }
    catch (error) {
      if (error instanceof ArtifactPictureError) out.failed.push(id);
      else throw error;
    }
    out.scanned++;
    out.cursor = id;
    // 한 일만큼(길어도 50 ms) 쉰다. 자료가 많아도 서버의 다른 일이 뒤로 밀리지 않는다.
    await Bun.sleep(Math.min(performance.now() - started, 50));
  }
  return out;
}

/** 새 판에 밀려난 옛 판만(all 이면 지금 판까지) id 순서로. */
function unmovedIds(db: Database, all: boolean, cursor: string): string[] {
  const superseded = db.query("SELECT 1 FROM pragma_table_info('files') WHERE name = 'replaced_by'").get() ? "f.replaced_by IS NOT NULL" : "0";
  return db.query<{ id: string }, []>(`SELECT f.id FROM files f LEFT JOIN artifact_html_moves m ON m.file_id = f.id WHERE m.file_id IS NULL${all ? "" : ` AND ${superseded}`}`)
    .all().map((row) => row.id).filter((id) => id > cursor).sort();
}

export function movePictures(db: Database, options: PictureBatchOptions & { all?: boolean; reindex?: (fileId: string) => void } = {}): Promise<PictureBatch> {
  return exclusive(db, async () => {
    const dir = dirOf(db);
    if (!dir) throw new Error("This database has no folder for pictures");
    const read = db.query<{ html: string; bytes: number }, [string]>("SELECT html, length(CAST(html AS BLOB)) AS bytes FROM files WHERE id = ? AND typeof(html) = 'text'");
    return eachFile(unmovedIds(db, options.all === true, options.cursor ?? ""), options, async (id, out) => {
      const row = read.get(id);
      // 저장된 바이트와 읽은 글자가 어긋나는 행(깨진 글자 등)은 그대로 둔다.
      if (!row || row.html.length < PICTURE_MIN_CHARS || Buffer.byteLength(row.html) !== row.bytes) return;
      const { text, pictures } = splitPictures(row.html);
      if (!pictures.length) return;
      const byHash = new Map(pictures.map((p) => [p.sha256, p.bytes]));
      if (joinPictures(text, pictures, (p) => byHash.get(p.sha256)!.toString("base64")) !== row.html) { out.failed.push(id); return; }
      if (!options.dryRun) {
        await writePictures(dir, pictures);
        const moved = db.transaction(() => {
          // 파일을 쓰는 동안 자료가 지워졌거나 그림 파일이 치워졌으면(프로젝트 지우기) 이번에는 건드리지 않는다.
          if (read.get(id)?.html !== row.html) return false;
          if ([...byHash].some(([hash, bytes]) => { try { const stat = lstatSync(join(dir, pictureName(hash))); return !stat.isFile() || stat.size !== bytes.length; } catch { return true; } })) return false;
          db.query("UPDATE files SET html = ? WHERE id = ?").run(text, id);
          recordMove(db, id, row.html, pictures);
          if (read.get(id)?.html !== text) throw new Error("Stored text does not match");
          options.reindex?.(id);
          return true;
        }).immediate();
        if (!moved) { out.failed.push(id); return; }
      }
      out.changed++;
      out.pictures += pictures.length;
      out.bytesBefore += row.bytes;
      out.bytesAfter += Buffer.byteLength(text);
      out.seen?.push(...[...byHash].map(([hash, bytes]): [string, number] => [hash, bytes.length]));
    });
  });
}

/** 투명한 1×1 PNG. 어디에도 남지 않은 그림의 자리를 채운다(allowMissing). */
const EMPTY_PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/**
 * 옮긴 자료를 모두 DB 안의 원래 html 로 되돌린다(이 방식을 모르는 옛 서버로 내리기 전에). 새 자료 설정도 끈다.
 * 그림 파일이 없거나 깨졌으면 백업 폴더(DB 옆 backups)에서 먼저 되살린다. 거기에도 없는 자료는 failed 로 남고, allowMissing 이면 그 그림만 비우고 되돌린다.
 * 그림 파일은 지우지 않는다. 하나도 남지 않으면 user_version 의 표시를 지운다.
 */
export function putPicturesBack(db: Database, options: PictureBatchOptions & { allowMissing?: boolean; reindex?: (fileId: string) => void } = {}): Promise<PictureBatch> {
  return exclusive(db, async () => {
    if (!options.dryRun && newFilePicturesEnabled(db)) setNewFilePictures(db, false);
    const ids = db.query<{ id: string }, []>("SELECT file_id AS id FROM artifact_html_moves").all().map((row) => row.id).filter((id) => id > (options.cursor ?? "")).sort();
    const out = await eachFile(ids, options, async (id, out) => {
      db.transaction(() => {
        const row = db.query<{ text: string; bytes: number; expected: string }, [string]>(
          "SELECT f.html AS text, m.html_bytes AS bytes, m.html_sha256 AS expected FROM artifact_html_moves m JOIN files f ON f.id = m.file_id WHERE m.file_id = ?").get(id);
        if (!row) return;
        const pictures = picturesOf(db, id);
        let html: string;
        try { html = restoreHtml(db, id, row.text, row.expected); }
        catch (error) {
          const dir = dirOf(db);
          if (!(error instanceof ArtifactPictureError) || !dir) throw error;
          const intact = (picture: Picture) => { const bytes = readPicture(dir, picture); return bytes && sha256(bytes) === picture.sha256 ? bytes : null; };
          const lost = new Set(pictures.filter((picture) => !intact(picture) && (options.dryRun || !revivePicture(dir, join(dirname(db.filename), "backups"), picture))).map((picture) => picture.sha256));
          // 빠진 그림이 없는데 해시가 다르면 글이 달라진 것이다. 그때는 비울 그림도 없으니 그대로 오류다.
          if (!lost.size) html = restoreHtml(db, id, row.text, row.expected);
          else {
            if (!options.allowMissing) throw error;
            html = joinPictures(row.text, pictures, (picture) => lost.has(picture.sha256) ? EMPTY_PICTURE : intact(picture)!.toString("base64"));
            (out.withoutPictures ??= []).push(id);
          }
        }
        if (!options.dryRun) {
          db.query("UPDATE files SET html = ? WHERE id = ?").run(html, id);
          db.query("DELETE FROM artifact_html_pictures WHERE file_id = ?").run(id);
          db.query("DELETE FROM artifact_html_moves WHERE file_id = ?").run(id);
          options.reindex?.(id);
        }
        out.changed++;
        out.pictures += pictures.length;
        out.bytesBefore += Buffer.byteLength(row.text);
        out.bytesAfter += row.bytes;
        out.seen?.push(...pictures.map((p): [string, number] => [p.sha256, p.size]));
      }).immediate();
    });
    if (!options.dryRun && out.done) db.transaction(() => {
      if (!db.query("SELECT 1 FROM artifact_html_moves LIMIT 1").get()) setFence(db, false);
    }).immediate();
    return out;
  });
}

// ---- 상태와 정리 ----

export interface PictureStatus {
  folder: string | null;
  newFiles: boolean;
  /** 그림을 파일로 옮긴 자료 수와, 그 자료들이 가리키는 그림(겹치지 않는 것)의 수·바이트. */
  movedFiles: number;
  pictures: number;
  pictureBytes: number;
  /** 그 자료들의 원래 html 바이트 합. */
  htmlBytes: number;
  /** 옛 서버가 이 DB 를 열지 못하는 상태인가. */
  olderServersBlocked: boolean;
  /** 그림 파일이 없거나 크기가 달라 열 수 없는 자료 id(명령 status 에서만 본다). */
  missingFiles?: string[];
}

export function pictureStatus(db: Database): PictureStatus {
  const moved = db.query<{ n: number; bytes: number }, []>("SELECT COUNT(*) AS n, COALESCE(SUM(html_bytes), 0) AS bytes FROM artifact_html_moves").get()!;
  const inventory = pictureInventory(db), version = userVersion(db);
  return { folder: dirOf(db), newFiles: newFilePicturesEnabled(db), movedFiles: moved.n, pictures: inventory.length,
    pictureBytes: inventory.reduce((sum, p) => sum + p.size, 0), htmlBytes: moved.bytes, olderServersBlocked: plainSchemaVersion(version) !== version };
}

export interface PictureSweep {
  /** 어느 자료도 가리키지 않고 하루가 지난 파일. */
  files: number;
  bytes: number;
  /** 옮겨 담은 폴더(apply 일 때만). 지우지는 않는다. */
  folder?: string;
}

/**
 * 어느 판도 가리키지 않는 그림 파일을 찾는다. apply 면 `artifact-media/.removed-<시각>/` 로 옮긴다: 지우지 않는다(부르는 쪽이 휴지통으로 보낸다).
 * 가리키는지는 옮기기 바로 앞에서 다시 본다.
 */
export function sweepPictures(db: Database, options: { apply?: boolean; now?: number } = {}): PictureSweep {
  if (running.has(db.filename)) throw new ArtifactPicturesBusyError();
  const dir = dirOf(db), now = options.now ?? Date.now(), out: PictureSweep = { files: 0, bytes: 0 };
  if (!dir || !existsSync(dir)) return out;
  if (!lstatSync(dir).isDirectory()) throw new Error("Picture folder must be a real directory");
  const referenced = new Set(pictureInventory(db).map((picture) => picture.sha256));
  const stillReferenced = db.query("SELECT 1 FROM artifact_html_pictures WHERE sha256 = ? LIMIT 1");
  for (const folder of readdirSync(dir).filter((name) => /^[a-f0-9]{2}$/.test(name))) {
    const parent = join(dir, folder);
    if (!lstatSync(parent).isDirectory()) continue;
    for (const name of readdirSync(parent)) {
      const temporary = /^\.[0-9a-f-]{36}\.tmp$/.test(name);
      if (!temporary && (!SHA.test(name) || referenced.has(name))) continue;
      const stat = lstatSync(join(parent, name));
      if (!stat.isFile() || stat.nlink !== 1 || now - Math.max(stat.mtimeMs, stat.ctimeMs) < PICTURE_SWEEP_GRACE_MS) continue;
      if (options.apply) {
        if (!temporary && stillReferenced.get(name)) continue;
        if (!out.folder) realDirectory(out.folder = join(dir, `.removed-${new Date(now).toISOString().replace(/[:.]/g, "-")}`));
        renameSync(join(parent, name), join(out.folder, name));
      }
      out.files++;
      out.bytes += stat.size;
    }
  }
  return out;
}

/** 프로젝트를 지우는 거래 안에서, 행을 지우기 앞과 뒤에 부른다: 그 프로젝트의 자료만 가리키던 그림. */
export function projectPictures(db: Database, projectId: string): string[] {
  return db.query<{ sha256: string }, [string]>("SELECT DISTINCT p.sha256 FROM artifact_html_pictures p JOIN files f ON f.id = p.file_id WHERE f.project_id = ?").all(projectId).map((row) => row.sha256);
}
export function unreferencedPictures(db: Database, hashes: readonly string[]): string[] {
  const query = db.query("SELECT 1 FROM artifact_html_pictures WHERE sha256 = ? LIMIT 1");
  return hashes.filter((hash) => !query.get(hash));
}

// ---- 명령(iamceo files pictures) ----

export type PictureAction =
  | { action: "status" }
  | { action: "move"; all?: boolean; dryRun?: boolean; cursor?: string }
  | { action: "put-back"; dryRun?: boolean; allowMissing?: boolean; cursor?: string }
  | { action: "new-files"; on: boolean }
  | { action: "sweep"; apply?: boolean };
export type PictureActionResult = { status: PictureStatus } | { batch: PictureBatch } | { sweep: PictureSweep };

/** 서버(POST /api/artifact-pictures)와 서버가 꺼진 홈의 명령줄이 함께 쓴다. */
export async function runPictureAction(db: Database, input: PictureAction, reindex: (fileId: string) => void): Promise<PictureActionResult> {
  switch (input.action) {
    case "status": { const missingFiles = filesMissingPictures(db); return { status: { ...pictureStatus(db), ...(missingFiles.length ? { missingFiles } : {}) } }; }
    case "move": return { batch: await movePictures(db, { ...input, reindex }) };
    case "put-back": return { batch: await putPicturesBack(db, { ...input, reindex }) };
    case "new-files": setNewFilePictures(db, input.on); return { status: pictureStatus(db) };
    case "sweep": return { sweep: sweepPictures(db, { apply: input.apply }) };
  }
}
