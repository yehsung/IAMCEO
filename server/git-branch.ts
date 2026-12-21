// 0.2.13(isolation-git-2 c): 팀장 폴더의 git 브랜치를 읽는다. 총괄의 roster 가 '누가 어느 폴더·브랜치에서 일하는지' 싣는 데 쓴다.
// git 명령은 부르지 않고 작업본의 HEAD 파일만 읽는다. 명령줄 도구(Xcode CLT)가 없는 Mac 에서 /usr/bin/git 을 부르면 대표 화면에
// 설치 창이 뜨고, roster 는 동기 함수라 하위 프로세스를 기다리지도 못한다. 읽지 못하면 null 이고 roster 는 그 칸만 뺀다.
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const CACHE_MS = 5_000;
const CACHE_MAX = 256;
/** 폴더를 거슬러 올라가며 .git 을 찾는 깊이 한도. 루트에 닿으면 먼저 멈춘다. */
const MAX_DEPTH = 64;
const cache = new Map<string, { at: number; branch: string | null }>();

/**
 * cwd 가 든 git 작업본의 지금 브랜치(`git rev-parse --abbrev-ref HEAD` 와 같은 이름). 떼어진 HEAD 면 짧은 SHA(7자리).
 * git 작업본이 아니거나, 읽지 못하거나, 알 수 없는 모양(reftable 저장소 등)이면 null. 같은 폴더는 몇 초 동안 다시 읽지 않는다.
 */
export function gitBranch(cwd: string, now = Date.now()): string | null {
  const key = resolve(cwd);
  const hit = cache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < CACHE_MS) return hit.branch;
  let branch: string | null;
  try { branch = readBranch(key); } catch { branch = null; }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: now, branch });
  return branch;
}

/**
 * 작은 일반 파일의 앞부분만 읽는다(검토 뒤). FIFO·장치(`/dev/zero`·`/dev/tty`)로 바꿔 둔 `.git`·`HEAD` 가 서버(이벤트 루프)를 멈추거나 메모리를
 * 채우지 않게, 막히지 않게 열고(O_NONBLOCK) 일반 파일이며 이 사용자(또는 root) 것인지 본 뒤 limit 바이트까지만 읽는다. 아니면 null.
 */
export function readSmallFile(path: string, limit: number): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)); } catch { return null; }
  try {
    const stat = fstatSync(fd);
    const uid = process.getuid?.() ?? -1;
    if (!stat.isFile() || (stat.uid !== uid && stat.uid !== 0)) return null;
    const buffer = Buffer.alloc(limit);
    const read = readSync(fd, buffer, 0, limit, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch { return null; } finally { closeSync(fd); }
}

/** 작업본의 git 폴더. 보통 저장소는 `.git` 폴더, linked worktree·서브모듈은 `.git` 파일의 `gitdir: <경로>`(상대 경로는 그 파일이 있는 폴더 기준). */
function gitDirOf(start: string): string | null {
  let dir = start;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const dotGit = join(dir, ".git");
    const stat = statSync(dotGit, { throwIfNoEntry: false });
    // 다른 사용자가 만든 저장소(`/tmp/.git` 등)는 남의 것이라 읽지 않는다(git 의 safe.directory 와 같은 뜻).
    const uid = process.getuid?.() ?? -1;
    if (stat && stat.uid !== uid && stat.uid !== 0) return null;
    if (stat?.isDirectory()) return dotGit;
    if (stat?.isFile()) {
      const text = readSmallFile(dotGit, 4096);
      const pointer = text === null ? undefined : /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(text)?.[1];
      return pointer ? resolve(dir, pointer) : null;
    }
    if (stat) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function readBranch(cwd: string): string | null {
  const gitDir = gitDirOf(cwd);
  if (!gitDir) return null;
  const text = readSmallFile(join(gitDir, "HEAD"), 1024);
  if (text === null) return null;
  const head = text.trim();
  const ref = /^ref:[ \t]*(\S+)$/.exec(head)?.[1];
  if (ref !== undefined) {
    // reftable 저장소의 HEAD 파일은 자리표시(refs/heads/.invalid)다. 진짜 브랜치를 알 수 없으니 싣지 않는다.
    if (!ref.startsWith("refs/heads/") || ref === "refs/heads/.invalid") return null;
    return ref.slice("refs/heads/".length) || null;
  }
  // 떼어진 HEAD: SHA-1(40) 또는 SHA-256(64) 전체가 들어 있다.
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ? head.slice(0, 7) : null;
}
