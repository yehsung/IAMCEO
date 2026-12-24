// 0.4.0(S6): 파일 여러 개를 한 번에 바꾸는 일(checkpoints.ts 의 되돌리기·취소·복구가 쓴다). 저장소에는 손대지 않고, 폴더를 지우거나 덮지 않는다.
//
// - 새 내용을 먼저 같은 폴더의 임시 파일에 모두 쓴 다음, 기다림 없이 이어지는 한 번의 반복에서 파일마다 지금 내용을 다시 보고 바꾼다.
//   그사이 하나라도 달라졌으면 이미 바꾼 것을 돌려놓고 그만둔다.
// - 있던 파일은 rename 으로, 없던 자리는 link 로 놓는다(그 순간 생긴 파일을 덮지 않는다). 폴더에는 둘 다 실패한다.
import { createHash } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { READ_ENV } from "./changes.ts";
import type { WorktreeGit } from "./worktrees.ts";

/** 파일 하나의 상태: 내용의 git 객체 이름과 실행 권한(100644·100755). */
export interface FileState { mode: string; sha: string }
/** from 은 지금, to 는 바꿀 상태. null 은 '없음'이다. */
export interface FileSwap { path: string; from: FileState | null; to: FileState | null; fromPerm?: number; toPerm?: number }

const BLOB_MS = 30_000, READ_MAX = 64 * 1024 * 1024;
const same = (a: FileState | null, b: FileState | null) => a?.sha === b?.sha && a?.mode === b?.mode;
const tempOf = (cwd: string, path: string, id: string, n: number) => join(cwd, dirname(path), `.iamceo-restore-${id}-${n}`);

function objectId(bytes: Uint8Array, length: number): string { return createHash(length === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"); }

/** 그 자리의 파일. 없으면 null, 보통 파일이 아니거나 읽을 수 없으면 undefined. length 는 이 저장소의 객체 이름 길이다. */
export function fileState(path: string, length: number): FileState | null | undefined {
  let fd: number | null = null;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > READ_MAX) return undefined;
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0, n = 0;
    while (count < bytes.length && (n = readSync(fd, bytes, count, bytes.length - count, null)) > 0) count += n;
    return { mode: stat.mode & 0o100 ? "100755" : "100644", sha: objectId(bytes.subarray(0, count), length) };
  } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined; }
  finally { if (fd !== null) closeSync(fd); }
}

/** 위 폴더가 모두 진짜 폴더인가. make 면 없는 폴더를 만든다. */
function folders(cwd: string, path: string, make: boolean): boolean {
  let at = cwd;
  for (const part of path.split("/").slice(0, -1)) {
    at = join(at, part);
    try { if (!lstatSync(at).isDirectory()) return false; }
    catch { if (!make) return false; mkdirSync(at); }
  }
  return true;
}

const lengthOf = (file: FileSwap) => (file.from ?? file.to)!.sha.length;
const permOf = (state: FileState, perm: number) => state.mode === "100755" ? perm | 0o100 | ((perm & 0o044) >> 2) : perm & ~0o111;

/**
 * 바꿀 때 쓸 권한을 적는다. before 는 되돌아갈 때의 권한 가운데 0644·0755 가 아니던 것이다. 거기 없으면 실행 권한 말고는 지금 것을 잇고, 지금 파일이 없으면
 * git 이 다시 만들 때처럼 0644·0755 로 둔다(커밋한 내용이거나 그때 0644·0755 이던 파일이다).
 */
export function withPerms(cwd: string, files: FileSwap[], before: Record<string, number> = {}): FileSwap[] {
  return files.map(file => {
    if (file.fromPerm !== undefined || file.toPerm !== undefined) return file;
    let perm = 0o644;
    try { perm = lstatSync(join(cwd, file.path)).mode & 0o777; } catch { /* 없는 자리 */ }
    return { ...file, ...(file.from ? { fromPerm: perm } : {}), ...(file.to ? { toPerm: permOf(file.to, before[file.path] ?? perm) } : {}) };
  });
}

async function writeTemp(git: WorktreeGit, cwd: string, path: string, temp: string, state: FileState, perm: number): Promise<void> {
  const bytes = await git.bytes(cwd, ["cat-file", "blob", state.sha], { timeoutMs: BLOB_MS, limit: READ_MAX, env: READ_ENV });
  if (!bytes || objectId(bytes, state.sha.length) !== state.sha) throw new Error("저장한 내용을 읽지 못했습니다");
  if (!folders(cwd, path, true)) throw changed();
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
    fchmodSync(fd, perm);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}
function changed(): Error { return Object.assign(new Error("그사이 파일이 바뀌었습니다"), { changed: true }); }

/** 임시 파일을 그 자리에 놓거나(state), 그 자리의 파일을 지운다(null). 바로 앞에서 지금 상태를 본 뒤 기다림 없이 부른다. */
function place(target: string, temp: string, now: FileState | null, next: FileState | null): void {
  if (!next) unlinkSync(target);
  else if (now) renameSync(temp, target);
  else { linkSync(temp, target); unlinkSync(temp); }
}

export function cleanTemps(cwd: string, id: string, files: readonly FileSwap[]): void {
  files.forEach(({ path }, n) => { try { rmSync(tempOf(cwd, path, id, n), { force: true }); } catch { /* 폴더가 없다 */ } });
}

/** 모두 바꾸거나 하나도 바꾸지 않는다. 실패하면 던진다: changed 는 그사이 파일이 달라졌음, restored === false 는 돌려놓지도 못했음. */
export async function swapFiles(git: WorktreeGit, cwd: string, id: string, files: readonly FileSwap[]): Promise<void> {
  const done: number[] = [];
  try {
    for (let at = 0; at < files.length; at += 8) {
      const wrote = await Promise.allSettled(files.slice(at, at + 8).map(async ({ path, to, toPerm }, i) => { if (to) await writeTemp(git, cwd, path, tempOf(cwd, path, id, at + i), to, toPerm ?? permOf(to, 0o644)); }));
      const failed = wrote.find(one => one.status === "rejected");
      if (failed) throw failed.reason;
    }
    // 여기부터 끝까지 기다림이 없다.
    for (const [n, file] of files.entries()) {
      const target = join(cwd, file.path), now = fileState(target, lengthOf(file));
      if (now === undefined || !same(now, file.from) || !folders(cwd, file.path, false)) throw changed();
      place(target, tempOf(cwd, file.path, id, n), now, file.to);
      done.push(n);
    }
  } catch (error) {
    cleanTemps(cwd, id, files);
    try { await revertFiles(git, cwd, id, done.map(n => files[n]!)); }
    catch { throw Object.assign(error as Error, { restored: false }); }
    throw error;
  }
}

/** 바꾼 그대로인 파일만 from 으로 돌려놓는다. 그 뒤 달라진 파일은 그대로 둔다. */
export async function revertFiles(git: WorktreeGit, cwd: string, id: string, files: readonly FileSwap[]): Promise<void> {
  for (const [n, file] of files.entries()) {
    const target = join(cwd, file.path), temp = tempOf(cwd, file.path, id, n), ours = () => same(fileState(target, lengthOf(file)) ?? null, file.to) && (file.to !== null || fileState(target, lengthOf(file)) === null);
    if (!ours()) continue;
    try {
      if (file.from) await writeTemp(git, cwd, file.path, temp, file.from, file.fromPerm ?? permOf(file.from, 0o644));
      if (ours() && folders(cwd, file.path, false)) place(target, temp, file.to, file.from);
    } finally { rmSync(temp, { force: true }); }
  }
}
