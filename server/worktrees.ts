// 0.3.0 팀장별 작업본(git worktree)의 git 실행 한 곳(명세 W3).
//
// - git 은 늘 이 모듈에서 부른다. 오류는 고정 코드(shared/error-codes.ts)로만 내고 git 원문(stderr)은 서버 기록에만 남긴다(파일 이름 목록만 예외).
// - 서버가 사용자 저장소에 쓰는 것은 명세 §2 의 목록뿐이다: `.worktrees/<이름>`·`.worktrees/.out/<이름>/` 만들기·지우기, `iamceo/<이름>` 브랜치,
//   `refs/iamceo/archive/*`, `<공용 .git>/info/exclude` 한 줄, `git worktree lock/unlock/repair <경로>`, `git worktree remove [--force] <그 경로>`.
//   지우기로 판정한 작업본 폴더는 먼저 같은 볼륨의 휴지 자리 `.worktrees/.trash/<이름>-<기록 id>-<시각>` 로 옮긴 뒤(한 번의 rename) 비운다:
//   지우다 시간이 넘거나 실패해도 반쯤 지운 폴더가 팀장에게 돌아가지 않는다.
//   `git worktree prune`(저장소 전체)·`.gitignore`·설정 파일·훅·`core.*` 는 건드리지 않는다.
// - 쓰기는 라이브 홈의 서버만(§12-2, writesAllowed). 시험은 IAMCEO_WORKTREE_WRITES=1 을 명시해야 임시 저장소에 쓴다.
// - 잠금 계약(§12-6): removeWorktree·recoverRemoving·safeToRemove·applyPendingFf·archiveWorktree 는 부르는 쪽이 프로젝트 잠금을 이미 잡았다고
//   가정한다(스스로 잡지 않고 assertLocked 로 확인한다). 잠금을 잡는 것은 바깥 진입점(PUT·도구·틱·startManaged·닫기)뿐이다.
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, utimesSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { normalizeHome } from "./home-owner.ts";
import { githubEnvironment } from "./gh-run.ts";
import { ApiError, type Store } from "./store.ts";
import { redactSecrets } from "./secret-mask.ts";
import { cleanText } from "./text.ts";
import type { Member, Project, WorktreeFingerprint, WorktreeForeign, WorktreeRecord, WorktreeState } from "../shared/types.ts";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";

// ---- 상수 ----

/** 작업본 자리(<프로젝트>/.worktrees)와 산출물 자리(<프로젝트>/.worktrees/.out/<이름>). */
export const WORKTREES_DIR = ".worktrees";
export const OUT_DIR = ".out";
/** 지우기로 판정한 작업본 폴더를 옮겨 두고 비우는 자리(<프로젝트>/.worktrees/.trash). 작업본 이름은 점으로 시작하지 않아 겹치지 않는다. */
export const TRASH_DIR = ".trash";
/** 작업본 브랜치 앞머리. */
export const BRANCH_PREFIX = "iamceo/";
/** 이 팀장이 지금 파일을 고치는 폴더. 작업본을 받았으면 세션이 프로젝트 폴더에 있어도 작업본이다. 그 폴더를 치웠거나 다시 만들지 못해 이번에는 프로젝트 폴더에서 열렸으면 세션의 폴더다. */
export function workFolder(store: Pick<Store, "getWorktreeForMember"> & Partial<Pick<Store, "worktreeShared">>, member: Pick<Member, "id" | "cwd">): string {
  const wt = store.getWorktreeForMember(member.id);
  return wt?.state === "active" && !store.worktreeShared?.(member.id) ? wt.path : member.cwd;
}
/** 이 작업본에 든 일이 언제부터 이어진 것인가(ms): 지난 반영, 없으면 일하던 도중 붙여 받은 폴더는 그 일이 이어진 때, 아니면 만든 때. 이보다 뒤의 이음만 센다. */
export function workSince(wt: Pick<WorktreeRecord, "mergedAt" | "createdAt" | "setup">): number { return wt.mergedAt ?? wt.setup?.linkedSince ?? wt.createdAt; }
/** lock 까닭 앞머리. 까닭 = `IAMCEO <기록 id>`(§12-2 로 홈 해시는 두지 않는다: 쓰기는 라이브 홈의 서버만 한다). */
export const LOCK_PREFIX = "IAMCEO ";
/** 판정·크기에 쓰는 알려진 빌드·의존성 폴더 이름(W12, §12-7 의 흔한 캐시 포함). `*.` 으로 시작하는 것은 파일 이름 꼴이다. */
export const BUILD_DIRS = ["node_modules", ".build", "build", ".gradle", "DerivedData", "dist", ".next", ".nuxt", ".turbo", ".cache", "Pods", "__pycache__", ".venv", "target", "coverage",
  ".pytest_cache", ".mypy_cache", ".ruff_cache", ".eslintcache", ".expo", ".svelte-kit", "test-results", "*.tsbuildinfo"] as const;
/** 무시 파일 지문이 이보다 많으면 '셀 수 없음'(그 작업본은 자동으로 지우지 않는다). */
export const FINGERPRINT_LIMIT = 5000;
/** 작업본을 만들거나 다시 만들 때 남아야 하는 저장 공간. 저장 공간 알림(system-watch, 20GB)과 따로 정한다: 알림을 일찍 받아도 작업본은 지금처럼 만든다. */
export const WORKTREE_MIN_FREE_BYTES = 15 * 1024 ** 3;
/** 0.4.0: 잠든 팀장을 깨우며 치운 폴더를 다시 만들 때의 하한. 저절로 치운 폴더의 주인이 글을 받지 못하면 안 되므로 소스를 풀 자리만 본다. */
export const WORKTREE_WAKE_FREE_BYTES = 3 * 1024 ** 3;
/** 0.4.0: 디스크에 있는 작업본 수의 선. SOFT 를 넘으면 만들기 전에 오래 쉰 것부터 치우고, PROJECT(프로젝트마다)·TOTAL(이 Mac 전체)이면 새 팀장은 공용 폴더에서 일한다. */
export const WORKTREE_LINES = { soft: 8, project: 16, total: 24 } as const;
/** 시간 상한(ms, W3). addAgain 은 치운 폴더를 깨우며 다시 만들 때다(이 폴더에서 열린 세션은 비킬 데가 없다). remove 는 휴지 자리로 옮긴 폴더를 비우는 상한이다(큰 node_modules 복제도 끝나게 길게). */
export const WT_TIMEOUTS = { add: 30_000, addAgain: 90_000, read: 10_000, mergeTree: 30_000, merge: 120_000, abort: 15_000, prepareAdd: 45_000, prepareWake: 60_000, du: 10_000, other: 15_000, quick: 3_000, list: 5_000, remove: 600_000 } as const;
/** 잠금 대기 상한(ms): team_add·team_merge 20초, 그 밖 180초. */
export const LOCK_WAIT = { tool: 20_000, other: 180_000 } as const;
/** 복사 대상 상한(W5). */
const COPY_FILE_MAX = 10 * 1024 * 1024, COPY_DIR_MAX = 500 * 1024 * 1024;
/** 진행 중 표시(W9): 작업본의 git 관리 폴더에 있으면 rebase·merge 등이 멈춰 있다. */
export const IN_PROGRESS_MARKERS = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"] as const;
/** 산출물 폴더의 파일 수를 셀 때의 상한. */
const OUT_COUNT_LIMIT = 10_000;

/** 기록이 살아 있는 상태(§2). */
export const LIVE_STATES: readonly WorktreeState[] = ["active", "removing", "removed", "closing", "kept"];

// ---- 쓰기 허용(§12-2) ----

/**
 * 이 서버가 작업본 git 쓰기(만들기·지우기·lock·exclude·merge·브랜치)와 작업본 설정 PUT 을 해도 되는가.
 * IAMCEO_WORKTREE_WRITES=1 이면 늘 참(시험이 임시 저장소에 쓸 때 명시한다), =0 이면 늘 거짓, 없으면 서버 홈이 기본 홈(~/.iamceo)일 때만 참.
 * 라이브 DB 사본으로 띄운 시험 서버·업그레이드 리허설은 홈이 달라 쓰지 않는다(D16 단순화).
 */
export function writesAllowed(home: string, env: NodeJS.ProcessEnv = process.env, userHome = homedir()): boolean {
  const flag = env.IAMCEO_WORKTREE_WRITES;
  if (flag === "1") return true;
  if (flag === "0") return false;
  try { return normalizeHome(home) === normalizeHome(join(userHome, ".iamceo")); } catch { return false; }
}

export function lockReason(id: string): string { return `${LOCK_PREFIX}${id}`; }
/** lock 까닭에서 기록 id. IAMCEO 까닭이 아니면 null. */
export function lockOwner(reason: string | null | undefined): string | null {
  if (!reason || !reason.startsWith(LOCK_PREFIX)) return null;
  const id = reason.slice(LOCK_PREFIX.length).trim().split(/\s+/).at(-1) ?? "";
  return /^wt_[A-Za-z0-9_-]+$/.test(id) ? id : null;
}

// ---- 프로젝트 잠금(W3) ----

/** 프로젝트마다 비동기 잠금 하나(재진입 안 됨). 기다리다 상한을 넘으면 worktree_busy. */
export class ProjectLocks {
  private readonly locked = new Set<string>();
  private readonly waiters = new Map<string, (() => void)[]>();

  isHeld(projectId: string): boolean { return this.locked.has(projectId); }

  /**
   * 잡힌 잠금이 모두 풀릴 때까지 기다린다(서버 종료: 반영·지우기 같은 작업본 git 일을 끊지 않게). 상한을 넘으면 거짓.
   * 기다리는 줄의 다음 차례도 잠금을 넘겨받으므로 줄이 빌 때까지 본다.
   */
  async drain(timeoutMs: number): Promise<boolean> {
    const end = Date.now() + Math.max(0, timeoutMs);
    while (this.locked.size) {
      if (Date.now() >= end) return false;
      await Bun.sleep(25);
    }
    return true;
  }

  async with<T>(projectId: string, waitMs: number, fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire(projectId, waitMs);
    try { return await fn(); } finally { release(); }
  }

  /** 잠금이 비어 있을 때만 잡고 한다. 이미 잡혀 있으면 기다리지 않고 null(다른 프로젝트의 잠금을 쥔 채 불러도 서로 기다리지 않는다). */
  async tryWith<T>(projectId: string, fn: () => Promise<T>): Promise<T | null> { return this.locked.has(projectId) ? null : this.with(projectId, 0, fn); }

  private acquire(projectId: string, waitMs: number): Promise<() => void> {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const queue = this.waiters.get(projectId);
      const next = queue?.shift();
      if (queue && !queue.length) this.waiters.delete(projectId);
      if (next) next(); else this.locked.delete(projectId);
    };
    if (!this.locked.has(projectId)) { this.locked.add(projectId); return Promise.resolve(release); }
    return new Promise((resolveLock, reject) => {
      const queue = this.waiters.get(projectId) ?? [];
      this.waiters.set(projectId, queue);
      const waiter = () => { clearTimeout(timer); resolveLock(release); };
      const timer = setTimeout(() => {
        const list = this.waiters.get(projectId);
        const at = list?.indexOf(waiter) ?? -1;
        if (list && at >= 0) list.splice(at, 1);
        if (list && !list.length) this.waiters.delete(projectId);
        reject(busy());
      }, Math.max(0, waitMs));
      queue.push(waiter);
    });
  }
}

export function busy(): ApiError { return new ApiError(409, ERROR_CODES.worktree_busy.ko, "worktree_busy"); }
export function wtError(status: number, code: ErrorCode, message?: string): ApiError { return new ApiError(status, message ?? ERROR_CODES[code].ko, code); }

// ---- git 실행 ----

export interface GitResult {
  code: number; stdout: string; stderr: string; timedOut: boolean;
  /** 표준 출력이 상한(OUTPUT_LIMIT)을 넘어 뒤를 버렸다. 버리지 않았으면 칸이 없다. 종료 값은 0 일 수 있으므로, '없음'을 믿어야 하는 곳은 이것도 본다. */
  truncated?: true;
}
/**
 * keep: 표준 출력이 NUL 로 끝나는 기록의 목록(-z)일 때, 읽으면서 참인 기록만(NUL 까지) 남긴다. 상한도 남긴 것에만 센다. 던지지 않는 함수여야 한다.
 * 추적 파일이 수만 개라 목록은 상한을 넘지만 찾는 것은 몇 줄뿐인 읽기에 쓴다.
 */
export type GitSpawn = (argv: string[], options: { timeoutMs: number; env: Record<string, string>; input?: string; keep?: (record: string) => boolean }) => Promise<GitResult>;
const OUTPUT_LIMIT = 4 * 1024 * 1024;

/** 명령 하나를 새 프로세스 묶음으로 띄워 표준 출력·오류를 따로 읽는다. 시간이 다 되면 묶음째 SIGKILL(devtools.runCommand 와 같은 방식). */
export const spawnGit: GitSpawn = async (argv, { timeoutMs, env, input, keep }) => {
  let child: ReturnType<typeof Bun.spawn>;
  try { child = Bun.spawn(argv, { env, stdin: input === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", detached: true }); }
  catch { return { code: -1, stdout: "", stderr: "spawn failed", timedOut: false }; }
  if (input !== undefined) {
    try { const sink = child.stdin as import("bun").FileSink; sink.write(input); await sink.end(); } catch { /* 이미 끝났다 */ }
  }
  let truncated = false;
  const read = async (stream: ReadableStream<Uint8Array>, onCut?: () => void, only?: (record: string) => boolean) => {
    const chunks: Buffer[] = []; let size = 0, rest = Buffer.alloc(0);
    const take = (bytes: Uint8Array) => {
      if (size < OUTPUT_LIMIT) { chunks.push(Buffer.from(bytes)); size += bytes.length; }
      else if (bytes.length) onCut?.();
    };
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!only) { take(value); continue; }
        rest = Buffer.concat([rest, value]);
        let from = 0;
        for (let end = rest.indexOf(0); end >= 0; from = end + 1, end = rest.indexOf(0, from)) {
          if (only(rest.toString("utf8", from, end))) take(rest.subarray(from, end + 1));
        }
        rest = rest.subarray(from);
      }
    } catch { /* 읽기를 그만두었다 */ }
    return Buffer.concat(chunks).toString("utf8");
  };
  let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined;
  const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* 이미 끝났다 */ } } };
  const deadline = new Promise<void>(done => { timer = setTimeout(() => { timedOut = true; kill(); done(); }, timeoutMs); });
  const outputs = Promise.all([read(child.stdout as ReadableStream<Uint8Array>, () => { truncated = true; }, keep), read(child.stderr as ReadableStream<Uint8Array>)]);
  await Promise.race([child.exited.then(() => outputs), deadline]);
  clearTimeout(timer);
  const [stdout, stderr] = timedOut ? ["", ""] : await outputs;
  const code = timedOut ? -1 : await child.exited;
  return { code, stdout, stderr, timedOut, ...(truncated && !timedOut ? { truncated: true as const } : {}) };
};

/**
 * git 에 넘길 환경: GIT_*·SSH_ASKPASS 등 제거, GIT_TERMINAL_PROMPT=0. 읽기 명령에는 GIT_OPTIONAL_LOCKS=0(팀장의 index.lock 과 다투지 않게).
 * refs/replace 는 따르지 않는다: git 은 읽을 때만 바꿔 보이고 올릴 때는 원래 커밋을 보내므로, 카드에 보인 것과 GitHub 에 올라가는 것이 달라진다.
 */
export function gitEnv(base: NodeJS.ProcessEnv, read: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(githubEnvironment(base))) if (value !== undefined && !key.startsWith("GH_")) out[key] = value;
  out.GIT_TERMINAL_PROMPT = "0";
  out.GIT_NO_REPLACE_OBJECTS = "1";
  if (read) out.GIT_OPTIONAL_LOCKS = "0";
  return out;
}

export interface WorktreeGitDeps {
  spawn?: GitSpawn;
  env?: NodeJS.ProcessEnv;
  /** git 실행 파일. 없으면 서버 PATH 에서 찾는다. */
  gitPath?: string | null;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * 0.3.5: 실패한 git 명령의 까닭 한 줄(대표·PM 에게 보이는 글). 마지막 fatal·error 줄, 없으면(훅의 글 등) 마지막 줄이다.
 * 그 줄 아래에 파일 목록이 이어지면(덮어쓰게 되는 파일) 다섯 개까지 붙인다.
 * 절대 경로는 마지막 이름만 남기고, 비밀 값으로 보이는 글은 가리고, 길면 자른다. 전체 글은 서버 기록에만 있다(WorktreeGit.note).
 */
export function gitFailureLine(result: GitResult): string {
  if (result.timedOut) return "git: timed out";
  const lines = failureLines(result), at = lines.findLastIndex(item => /^(?:fatal|error):/i.test(item)), line = lines.at(at)?.trim();
  if (!line) return `git: exit code ${result.code}`;
  const rest = at >= 0 && line.endsWith(":") ? lines.slice(at + 1) : [], end = rest.findIndex(item => !item.startsWith("\t")), files = (end < 0 ? rest : rest.slice(0, end)).map(item => item.trim());
  return `git: ${plainFailure(line, 200)}${files.length ? ` ${plainFailure(files.slice(0, 5).join(", "), 300)}` : ""}`;
}
/** 진행 글과 빈 줄을 뺀 표준 오류. 목록의 줄(탭으로 시작)은 탭을 남긴다. */
function failureLines(result: GitResult): string[] {
  return cleanText(result.stderr.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")).split("\n").map(line => line.startsWith("\t") ? `\t${line.trim()}` : line.trim())
    .filter(line => line.trim() && !/^(?:Preparing worktree|Updating files:|HEAD is now at|hint:)/.test(line));
}
function plainFailure(text: string, max: number): string {
  const chars = Array.from(redactSecrets(text).replace(/(^|[\s'"(=:])((?:~|\/)[^\s'"():]*\/)([^\s'"():\/]+)/g, "$1…/$3"));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}
/**
 * 0.4.0(S7): 올리기가 거절된 까닭(세 줄까지). 거절된 push 의 마지막 error 줄은 늘 'failed to push some refs' 라 까닭이 아니다. 차례로 찾는다:
 * GitHub 이 한 말(remote: 줄) → 거절 표시의 괄호 안 → 그 밖의 끝 줄들(pre-push 훅의 글, ssh 의 Permission denied) → gitFailureLine.
 */
export function pushFailureLine(result: GitResult): string {
  if (result.timedOut) return gitFailureLine(result);
  const lines = failureLines(result).map(line => line.trim()), say = (who: string, texts: string[]) => `${who}: ${plainFailure(texts.join(" / "), 500)}`;
  const remote = lines.flatMap(line => /^remote:\s*(.+)$/.exec(line)?.[1] ?? []).filter(text => !/^(?:error:\s*)?(?:Trace:|See https?:|Review all |Resolving deltas|Resolve the following)|^[-—\s]*$|hook declined$/i.test(text));
  // 규칙 위반(GH013)은 error 줄에 까닭이 없고 그 아래 '- ' 줄에 있다.
  const said = remote.filter(text => /^(?:error:|- )/i.test(text));
  if (remote.length) return say("GitHub", (said.length ? said : remote).slice(0, 3).map(text => text.replace(/^error:\s*/i, "")));
  const refused = lines.flatMap(line => /^! \[(?:remote )?rejected\].*\(([^()]+)\)$/.exec(line)?.[1] ?? []);
  if (refused.length) return say("git", refused.slice(0, 3));
  const rest = lines.filter(line => !/^(?:! \[|To |error: failed to push some refs|Everything up-to-date|Please make sure you have the correct access rights|and the repository exists|(?:Enumerating|Counting|Compressing|Writing) objects|Delta compression|Total \d)/.test(line));
  return rest.length ? say("git", rest.slice(-3)) : gitFailureLine(result);
}

/** git 실행기(판 확인 캐시 포함). 시험은 spawn 을 바꿔 느린 명령을 흉내 낸다. */
export class WorktreeGit {
  readonly spawn: GitSpawn;
  readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private ready: { at: number; value: Promise<boolean> } | null = null;
  private readonly bin: string;
  /** 마지막으로 읽은 git 판(점검표). 모르면 null. */
  version: string | null = null;

  constructor(deps: WorktreeGitDeps = {}) {
    this.spawn = deps.spawn ?? spawnGit;
    this.env = deps.env ?? process.env;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (line => console.warn(line));
    this.bin = deps.gitPath ?? Bun.which("git", { PATH: this.env.PATH ?? "/usr/bin:/bin" }) ?? "/usr/bin/git";
  }

  /** `git -C <dir> <args>`. read 면 GIT_OPTIONAL_LOCKS=0. 실패해도 던지지 않는다(code 를 본다). */
  run(dir: string, args: string[], options: { timeoutMs?: number; read?: boolean; input?: string; env?: Record<string, string>; keep?: (record: string) => boolean } = {}): Promise<GitResult> {
    const env = { ...gitEnv(this.env, options.read !== false), ...options.env };
    return this.spawn([this.bin, "-C", dir, ...args], { timeoutMs: options.timeoutMs ?? WT_TIMEOUTS.other, env, ...(options.input !== undefined ? { input: options.input } : {}), ...(options.keep ? { keep: options.keep } : {}) });
  }

  /**
   * 작업 폴더를 읽는 `git diff`. git 은 GIT_OPTIONAL_LOCKS=0 이어도 diff 끝에 index 를 새로 써서, 그 순간 팀장의 git add·commit 이 index.lock 에 걸려 실패한다.
   * 그래서 index 의 사본을 보게 한다. 사본을 만들지 못하면 그냥 읽는다.
   */
  async diff(dir: string, args: string[], options: { timeoutMs: number; env?: Record<string, string> }): Promise<GitResult> {
    const where = await this.run(dir, ["rev-parse", "--git-path", "index"], { timeoutMs: options.timeoutMs });
    let copies: string | null = null, env = options.env;
    try {
      if (where.code === 0) try {
        const original = resolve(dir, where.stdout.replace(/\n$/, ""));
        copies = mkdtempSync(join(tmpdir(), "iamceo-index-"));
        const copy = join(copies, "index");
        copyFileSync(original, copy, constants.COPYFILE_FICLONE);
        // 사본의 시각이 새것이면 index 를 쓴 순간에 바뀐 파일을 git 이 다시 읽지 않는다.
        const second = Math.floor(statSync(original).mtimeMs / 1000);
        utimesSync(copy, second, second);
        env = { ...env, GIT_INDEX_FILE: copy };
      } catch { /* 커밋이 없는 저장소에는 index 가 없다 */ }
      return await this.run(dir, args, { ...options, ...(env ? { env } : {}) });
    } finally { if (copies) rmSync(copies, { recursive: true, force: true }); }
  }

  /** 읽기 명령의 표준 출력을 바이트 그대로 준다(그림). 실패하거나 시간이 다 되거나 limit 를 넘으면 null. */
  async bytes(dir: string, args: string[], options: { timeoutMs: number; limit: number; env?: Record<string, string> }): Promise<Uint8Array<ArrayBuffer> | null> {
    let child: ReturnType<typeof Bun.spawn>;
    try { child = Bun.spawn([this.bin, "-C", dir, ...args], { env: { ...gitEnv(this.env, true), ...options.env }, stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true }); } catch { return null; }
    const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } };
    const timer = setTimeout(kill, options.timeoutMs), chunks: Uint8Array[] = [];
    let size = 0;
    try {
      const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        if ((size += part.value.length) > options.limit) { kill(); return null; }
        chunks.push(part.value);
      }
      return await child.exited === 0 ? new Uint8Array(Buffer.concat(chunks)) : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }

  /** 실패한 git 의 원문은 서버 기록에만. */
  note(what: string, result: GitResult): void {
    if (result.code === 0) return;
    this.log(`[worktree] ${what} failed (code ${result.code}${result.timedOut ? ", timed out" : ""}): ${redactSecrets((result.stderr || result.stdout).trim().slice(0, 20_000)).slice(0, 400)}`);
  }

  /**
   * 명령줄 도구가 있고 git 판이 2.38 이상인가(merge-tree --write-tree, worktree add --lock --reason). 10분 기억한다.
   * /usr/bin/git 은 명령줄 도구가 없으면 설치 창을 띄우는 껍데기라 먼저 xcode-select -p 로 본다(devtools.gitFacts 와 같은 까닭).
   */
  gitReady(): Promise<boolean> {
    const now = this.now();
    if (!this.ready || now - this.ready.at >= 600_000) this.ready = { at: now, value: this.probeReady().catch(() => false) };
    return this.ready.value;
  }

  private async probeReady(): Promise<boolean> {
    const env = gitEnv(this.env, true);
    let real = this.bin;
    try { real = realpathSync(this.bin); } catch { return false; }
    if (real === "/usr/bin/git") {
      const selected = await this.spawn(["/usr/bin/xcode-select", "-p"], { timeoutMs: 3_000, env });
      const dir = selected.stdout.trim();
      if (selected.code !== 0 || !dir.startsWith("/") || !existsSync(join(dir, "usr", "bin", "git"))) return false;
    }
    const out = await this.spawn([this.bin, "--version"], { timeoutMs: 5_000, env });
    const match = /git version (\d+)\.(\d+)/.exec(out.stdout);
    if (out.code !== 0 || !match) return false;
    this.version = /git version (\S+)/.exec(out.stdout)?.[1] ?? null;
    const [major, minor] = [Number(match[1]), Number(match[2])];
    return major > 2 || (major === 2 && minor >= 38);
  }
}

// ---- 읽기 도움 ----

/** 있는 가장 가까운 부모의 realpath + 나머지. */
export function realish(path: string): string {
  const abs = resolve(path);
  try { return realpathSync(abs); }
  catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(realish(parent), basename(abs));
  }
}

export function isInside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** 작업본 경로·산출물 자리. */
export function worktreePath(projectCwd: string, dir: string): string { return join(projectCwd, WORKTREES_DIR, dir); }
export function outPath(projectCwd: string, dir: string): string { return join(projectCwd, WORKTREES_DIR, OUT_DIR, dir); }

/**
 * 작업본 폴더가 있는가. gone 은 폴더가 없거나 비었다(잃을 것이 없다). broken 은 파일이 든 폴더인데 git 연결(.git 파일)이 없거나 다르다:
 * 그 안의 git 명령은 본판을 보므로 저장 안 된 것이 있는지 확인할 수 없다. 없는 것으로 치지 않는다(지우면 되돌릴 수 없다).
 */
export function worktreePresence(wtPath: string): "gone" | "linked" | "broken" {
  if (adminDir(wtPath)) return "linked";
  try { return readdirSync(wtPath).length ? "broken" : "gone"; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? "gone" : "broken"; }
}

/**
 * 작업본의 git 관리 폴더(`<commonDir>/worktrees/<이름>/`). 늘 `<작업본>/.git` 파일의 `gitdir:` 줄로 찾는다(dir 로 짐작하지 않는다:
 * git 은 이 이름을 경로 끝 이름으로 짓고 겹치면 숫자를 붙인다). 파일이 없거나 형식이 다르면 null.
 */
export function adminDir(wtPath: string): string | null {
  try {
    const text = readFileSync(join(wtPath, ".git"), "utf8");
    const line = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
    if (!line) return null;
    return isAbsolute(line) ? line : resolve(wtPath, line);
  } catch { return null; }
}

/** 진행 중인 rebase·merge 등의 표시(W9). 관리 폴더를 못 찾으면 빈 목록. */
export function inProgress(wtPath: string): string[] {
  const admin = adminDir(wtPath);
  if (!admin) return [];
  return IN_PROGRESS_MARKERS.filter(name => existsSync(join(admin, name)));
}

/** 작업본의 HEAD 가 가리키는 브랜치(파일만 읽는다, git-branch.ts 처럼). detached 면 null. */
export function headBranch(wtPath: string): string | null { const admin = adminDir(wtPath); return admin ? branchAt(admin) : null; }
/** 본판(저장소 맨 위 폴더, .git 이 폴더)이 선 브랜치. detached 면 null. */
export function mainBranch(projectCwd: string): string | null { return branchAt(join(projectCwd, ".git")); }
function branchAt(admin: string): string | null {
  try {
    const head = readFileSync(join(admin, "HEAD"), "utf8").trim();
    const match = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return match ? match[1]! : null;
  } catch { return null; }
}

/**
 * 0.3.0(W8): 공용 git 폴더 config 의 원격 이름(`[remote "<이름>"]`). 파일만 읽는다(띄울 때마다 부르므로 git 을 돌리지 않는다).
 * 막기 판정이 `<원격>/…` 를 원격 추적 ref 로 가린다. 못 읽으면 빈 목록.
 */
export function configRemotes(commonDir: string): string[] {
  try {
    const out = new Set<string>();
    for (const match of readFileSync(join(commonDir, "config"), "utf8").matchAll(/^\s*\[remote\s+"([^"\n]+)"\s*\]/gm)) out.add(match[1]!);
    return [...out];
  } catch { return []; }
}

/** 기준 브랜치가 따라가는 원격 브랜치의 짧은 이름(`origin/main`). 설정 파일만 읽는다(git 을 부르지 않는다). 없으면 null. */
export function upstreamRefOf(commonDir: string, base: string): string | null {
  try {
    const at = readFileSync(join(commonDir, "config"), "utf8").split(/^(?=\s*\[)/m).find(part => part.trimStart().startsWith(`[branch "${base}"]`));
    const remote = /^\s*remote\s*=\s*(\S+)\s*$/m.exec(at ?? "")?.[1], branch = /^\s*merge\s*=\s*refs\/heads\/(\S+)\s*$/m.exec(at ?? "")?.[1];
    return remote && branch && remote !== "." ? `${remote}/${branch}` : null;
  } catch { return null; }
}

/** -z 로 나뉜 목록. */
function zList(text: string): string[] { return text.split("\0").filter(Boolean); }

/** `status --porcelain=v1 -z` 의 항목 경로들(이름 바꿈의 원래 이름은 뺀다). */
export function porcelainPaths(text: string): string[] {
  const parts = text.split("\0");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    out.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") i++;
  }
  return out;
}

/** `worktree list --porcelain` 한 묶음. */
export interface WorktreeListEntry { path: string; head: string | null; branch: string | null; detached: boolean; bare: boolean; locked: boolean; lockReason: string | null; prunable: boolean }
export function parseWorktreeList(text: string): WorktreeListEntry[] {
  const out: WorktreeListEntry[] = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block.split("\n").filter(Boolean);
    const path = lines.find(l => l.startsWith("worktree "))?.slice("worktree ".length);
    if (!path) continue;
    const lockedLine = lines.find(l => l === "locked" || l.startsWith("locked "));
    const branch = lines.find(l => l.startsWith("branch "))?.slice("branch ".length) ?? null;
    out.push({
      path, head: lines.find(l => l.startsWith("HEAD "))?.slice(5) ?? null,
      branch: branch?.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : branch,
      detached: lines.includes("detached"), bare: lines.includes("bare"),
      locked: !!lockedLine, lockReason: lockedLine && lockedLine !== "locked" ? lockedLine.slice("locked ".length) : null,
      prunable: lines.some(l => l === "prunable" || l.startsWith("prunable ")),
    });
  }
  return out;
}

// ---- 지문(W12) ----

/**
 * 지문·경고에서 빼는 pathspec(BUILD_DIRS 아래, Finder 의 .DS_Store). 본판에서 잴 때만 .worktrees 자체도 뺀다(다른 작업본·산출물 자리).
 * 작업본 안의 `.worktrees/…` 는 빼지 않는다: 공용 info/exclude 의 `/.worktrees/` 줄 때문에 작업본 안에서도 무시되는데, 팀장이 상대 경로
 * `.worktrees/.out/<이름>/` 에 쓴 산출물은 그 작업본을 지우면 함께 사라진다(지문에 잡혀야 지우지 않는다).
 */
export function excludePathspecs(scope: "worktree" | "base" = "worktree"): string[] {
  return [...BUILD_DIRS.map(b => b.startsWith("*.") ? `:(exclude,glob)**/${b}` : `:(exclude,glob)**/${b}/**`), ":(exclude,glob)**/.DS_Store",
    ...(scope === "base" ? [`:(exclude)${WORKTREES_DIR}`] : [])];
}

/**
 * 무시 파일 지문(파일 단위): `ls-files -o -i --exclude-standard -z`(BUILD_DIRS·.DS_Store 를 pathspec 으로 뺀다. 본판에서 잴 때만 .worktrees 도
 * 뺀다)로 나온 파일마다 (상대 경로, 크기, 수정 시각 ms). --directory 를 쓰지 않는다: 그 목록은 이미 무시된 폴더 안에 새로 생긴 파일을 드러내지 않는다.
 * FINGERPRINT_LIMIT 을 넘으면 "uncountable". 읽지 못하면 null. 작업본(dir = 작업본 경로)이 기본이다.
 */
export async function ignoredFingerprint(git: WorktreeGit, dir: string, timeoutMs: number = WT_TIMEOUTS.read, scope: "worktree" | "base" = "worktree"): Promise<WorktreeFingerprint | null> {
  const result = await git.run(dir, ["ls-files", "-o", "-i", "--exclude-standard", "-z", "--", ".", ...excludePathspecs(scope)], { timeoutMs });
  if (result.code !== 0) { git.note("ignored fingerprint", result); return null; }
  const files = zList(result.stdout);
  if (files.length > FINGERPRINT_LIMIT) return "uncountable";
  const out: Record<string, [number, number]> = {};
  for (const rel of files) {
    try {
      const st = lstatSync(join(dir, rel));
      out[rel] = [st.size, Math.floor(st.mtimeMs)];
    } catch { /* 그사이 지워졌다 */ }
  }
  return out;
}

/** 지금 지문에서, 만들 때 지문에 같은 크기·시각으로 없는 파일(새로 생기거나 바뀐 무시 파일). 어느 쪽이든 없거나 셀 수 없으면 null. */
export function changedIgnored(before: WorktreeFingerprint | null | undefined, now: WorktreeFingerprint | null): string[] | null {
  if (!before || !now || before === "uncountable" || now === "uncountable") return null;
  return Object.entries(now).filter(([rel, [size, mtime]]) => { const old = before[rel]; return !old || old[0] !== size || old[1] !== mtime; }).map(([rel]) => rel);
}

// ---- 판정·정리에 쓰는 값 ----

export interface WorktreeSummary { ahead: number; behind: number; dirty: number; dirtyFiles: string[] }

/** 기준 브랜치가 따라가는 원격 브랜치의 받아 둔 ref(`refs/remotes/origin/main`). 없거나 아직 받지 않았으면 null. fetch 는 하지 않는다. */
export async function upstreamRef(git: WorktreeGit, cwd: string, base: string, timeoutMs: number = WT_TIMEOUTS.read): Promise<string | null> {
  const read = await git.run(cwd, ["for-each-ref", "--format=%(upstream)", `refs/heads/${base}`], { timeoutMs });
  const ref = read.code === 0 ? read.stdout.trim() : "";
  return ref.startsWith("refs/remotes/") && await revParse(git, cwd, ref, timeoutMs) ? ref : null;
}

/** 앞이 뒤의 조상인가. 못 읽으면 null. */
export async function isAncestor(git: WorktreeGit, cwd: string, older: string, newer: string, timeoutMs: number = WT_TIMEOUTS.read): Promise<boolean | null> {
  const { code } = await git.run(cwd, ["merge-base", "--is-ancestor", older, newer], { timeoutMs });
  return code === 0 ? true : code === 1 ? false : null;
}

/** 새 작업본이 갈라질 자리: 본판의 기준 브랜치가 원격보다 뒤처지기만 했으면 받아 둔 원격 끝, 아니면 기준 브랜치 끝. */
export async function startPoint(git: WorktreeGit, cwd: string, base: string): Promise<{ ref: string; sha: string } | null> {
  const local = `refs/heads/${base}`, up = await upstreamRef(git, cwd, base);
  const ref = up && await isAncestor(git, cwd, local, up) ? up : local;
  const sha = await revParse(git, cwd, ref);
  return sha ? { ref, sha } : null;
}

/** 앞섬(기준 브랜치와 그 원격 어디에도 없는 커밋)·뒤처짐(본판 브랜치 기준)과 커밋 안 한 변경(무시 파일 빼고, untracked 포함). 못 읽으면 null. */
export async function summary(git: WorktreeGit, projectCwd: string, wt: Pick<WorktreeRecord, "path" | "branch" | "baseRef">, timeoutMs: number = WT_TIMEOUTS.read): Promise<WorktreeSummary | null> {
  const [counts, status, up] = await Promise.all([
    git.run(projectCwd, ["rev-list", "--left-right", "--count", `refs/heads/${wt.baseRef}...refs/heads/${wt.branch}`], { timeoutMs }),
    git.run(wt.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs }),
    upstreamRef(git, projectCwd, wt.baseRef, timeoutMs),
  ]);
  if (counts.code !== 0 || status.code !== 0) { git.note("worktree summary", counts.code !== 0 ? counts : status); return null; }
  let [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
  if (ahead && up) {
    const own = await git.run(projectCwd, ["rev-list", "--count", `refs/heads/${wt.branch}`, "--not", `refs/heads/${wt.baseRef}`, up], { timeoutMs });
    if (own.code !== 0) { git.note("worktree summary", own); return null; }
    ahead = Number(own.stdout.trim());
  }
  const dirtyFiles = porcelainPaths(status.stdout);
  return { ahead: ahead ?? 0, behind: behind ?? 0, dirty: dirtyFiles.length, dirtyFiles };
}

/** 프로젝트 폴더(본판)의 status: 경로 → 상태 글자(W9 본판 변경 감지). 상한 3초. 못 읽으면 null. */
export async function baseStatus(git: WorktreeGit, projectCwd: string, timeoutMs: number = WT_TIMEOUTS.quick): Promise<Map<string, string> | null> {
  const result = await git.run(projectCwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs });
  if (result.code !== 0) return null;
  const parts = result.stdout.split("\0");
  const out = new Map<string, string>();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    out.set(entry.slice(3), entry.slice(0, 2));
    if (entry[0] === "R" || entry[0] === "C") i++;
  }
  return out;
}

/** 작업본의 빌드 폴더 크기(KB): BUILD_DIRS 중 node_modules 를 뺀 폴더(깊이 3 이하) `du -sk` 합. APFS 복제인 node_modules 는 원래 크기로 세므로 재지 않는다. */
export async function buildSize(git: WorktreeGit, dir: string, timeoutMs: number = WT_TIMEOUTS.du): Promise<number | null> {
  const found = findBuildDirs(dir, 3);
  if (!found.length) return 0;
  const result = await git.spawn(["/usr/bin/du", "-sk", ...found], { timeoutMs, env: gitEnv(git.env, true) });
  if (result.code !== 0 && !result.stdout) return null;
  return result.stdout.split("\n").reduce((sum, line) => sum + (Number(line.split("\t")[0]) || 0), 0);
}

/** 폴더 아래(깊이 depth 이하)에서 BUILD_DIRS 이름의 폴더(node_modules·.git·.worktrees 아래는 보지 않는다). */
export function findBuildDirs(root: string, depth: number): string[] {
  const out: string[] = [];
  const names = new Set<string>(BUILD_DIRS.filter(b => !b.startsWith("*.") && b !== "node_modules"));
  const walk = (dir: string, level: number) => {
    if (level > depth || out.length > 200) return;
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name === ".git" || entry.name === WORKTREES_DIR || entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      if (names.has(entry.name)) { out.push(path); continue; }
      walk(path, level + 1);
    }
  };
  walk(root, 1);
  return out;
}

/** 산출물 폴더 안 파일 수(상한까지). 없으면 0. */
export function countFiles(dir: string): number {
  let count = 0;
  const walk = (path: string) => {
    if (count >= OUT_COUNT_LIMIT) return;
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) walk(join(path, entry.name));
      else count++;
    }
  };
  walk(dir);
  return count;
}

/** 산출물 폴더를 비었을 때만 지운다(§12-4: 빈 하위 폴더는 함께 지운다). 남은 파일 수. */
export function removeOutIfEmpty(dir: string): number {
  if (!existsSync(dir)) return 0;
  const files = countFiles(dir);
  if (files > 0) return files;
  const sweep = (path: string) => {
    let entries: import("node:fs").Dirent[] = [];
    try { entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) if (entry.isDirectory() && !entry.isSymbolicLink()) sweep(join(path, entry.name));
    try { rmdirSync(path); } catch { /* 그사이 무엇이 생겼다 */ }
  };
  sweep(dir);
  return existsSync(dir) ? countFiles(dir) : 0;
}

// ---- 복제(W5) ----

/**
 * clonefile(폴더째 한 번) 을 서버 스레드 밖에서 부르는 작업 스레드의 모듈. 큰 node_modules(항목 13만 개 꼴)는 한 번에 1~2초 걸리는데,
 * 서버 스레드에서 부르면 그동안 모든 프로젝트의 HTTP·실시간·펌프가 멈추고 시간 상한으로도 끊을 수 없다(W5).
 * blob 모듈이라 묶은 실행 파일에도 따로 둘 파일이 없다(backup.ts 의 작업 스레드와 같은 방식). 답은 clonefile 의 반환값(0 = 성공).
 */
let cloneWorkerUrl: string | undefined;
function cloneWorkerModule(): string {
  return cloneWorkerUrl ??= URL.createObjectURL(new Blob([`import { dlopen, ptr } from "bun:ffi";
const lib = dlopen("/usr/lib/libSystem.B.dylib", { clonefile: { args: ["ptr", "ptr", "u32"], returns: "i32" } });
const cstr = (text) => new TextEncoder().encode(text + "\\u0000");
self.onmessage = (event) => {
  let code = -1;
  try { const a = cstr(event.data.src), b = cstr(event.data.dst); code = lib.symbols.clonefile(ptr(a), ptr(b), ${CLONE_NOFOLLOW}); } catch { code = -1; }
  postMessage(code);
};
`], { type: "text/javascript" }));
}
const CLONE_NOFOLLOW = 0x0001;

/** 만들다 만 복제 자리를 지운다(부르기 전에 없던 자리만 넘긴다). */
function removeHalfMade(path: string): void { try { rmSync(path, { recursive: true, force: true }); } catch { /* 지우지 못했다 */ } }

/**
 * clonefile 한 번을 작업 스레드에서. 상한 안에 답이 없으면 timeout: 그 스레드는 시스템 호출이 끝날 때까지 두었다가 답이 오면 닫고,
 * 실패로 끝났으면 만들다 만 자리를 지운다(성공이면 다 만든 복제라 둔다). 작업 스레드를 못 띄우면 unavailable.
 */
function cloneInWorker(src: string, dst: string, timeoutMs: number): Promise<"ok" | "failed" | "timeout" | "unavailable"> {
  let worker: Worker;
  // 서버를 붙잡지 않는다(ref: false): 시간 상한 뒤에도 시스템 호출이 끝날 때까지 도는 스레드가 프로세스 끝내기를 막지 않게.
  try { worker = new Worker(cloneWorkerModule(), { ref: false }); } catch { return Promise.resolve("unavailable"); }
  return new Promise(done => {
    let settled = false;
    const settle = (answer: "ok" | "failed" | "timeout" | "unavailable") => { if (settled) return; settled = true; clearTimeout(timer); done(answer); };
    const close = () => { try { worker.terminate(); } catch { /* 이미 닫혔다 */ } };
    const timer = setTimeout(() => settle("timeout"), Math.max(0, timeoutMs));
    worker.onmessage = (event: MessageEvent<number>) => {
      close();
      if (event.data !== 0 && settled) removeHalfMade(dst);
      settle(event.data === 0 ? "ok" : "failed");
    };
    worker.onerror = () => { close(); settle("unavailable"); };
    try { worker.postMessage({ src, dst }); } catch { close(); settle("unavailable"); }
  });
}

/**
 * APFS 복제(clonefile, 폴더째, 작업 스레드에서). 실패하면 `cp -c -R`(하위 프로세스, 상한을 넘으면 끊고 만들다 만 자리를 지운다). 둘 다 실패하면 false.
 * 일반 복사·심볼릭 링크·하드 링크는 쓰지 않는다(D6). 서버 스레드에서는 파일 시스템을 오래 붙잡는 호출을 하지 않는다(상한이 늘 듣는다).
 */
export async function cloneTree(git: WorktreeGit, src: string, dst: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  mkdirSync(dirname(dst), { recursive: true });
  if (existsSync(dst)) return false;
  if (process.platform === "darwin") {
    const answer = await cloneInWorker(src, dst, timeoutMs);
    if (answer === "ok") return true;
    // 시간이 다 됐으면 그 시스템 호출이 아직 dst 를 만드는 중일 수 있어 cp 로 넘어가지 않는다.
    if (answer === "timeout") return false;
  }
  if (existsSync(dst) || Date.now() >= deadline) return false;
  const result = await git.spawn(["/bin/cp", "-c", "-R", src, dst], { timeoutMs: Math.max(1_000, deadline - Date.now()), env: gitEnv(git.env, true) });
  if (result.code !== 0) { removeHalfMade(dst); return false; }
  return true;
}

// ---- 켜기 검사(W1) ----

export interface EligibleOk { ok: true; base: string; commonDir: string }
/** passing: 그 저장소의 성질이 아니라 지금 읽지 못했거나 잠깐 그런 것(시간 초과, 폴더가 안 보임, 떨어진 HEAD). 이미 되는 프로젝트의 자격을 떼지 않는다. */
export interface EligibleNo { ok: false; code: ErrorCode; passing?: true }

/**
 * 켤 때 검사: git 사용 가능, 프로젝트 폴더가 저장소의 본 폴더(하위 폴더·linked worktree·submodule·bare 거절), 커밋 1개 이상, 기준 브랜치.
 * 본사 거절은 부르는 쪽이 먼저 한다.
 */
export async function checkEligible(git: WorktreeGit, cwd: string, base?: string): Promise<EligibleOk | EligibleNo> {
  // 판을 읽었는데 낮은 것만 그 Mac 의 성질이다. 읽지 못했으면 다음에 다시 본다.
  if (!(await git.gitReady())) return { ok: false, code: "worktree_git_unavailable", ...(git.version ? {} : { passing: true }) };
  let real: string;
  try { real = realpathSync(cwd); if (!statSync(real).isDirectory()) return { ok: false, code: "worktree_not_git" }; } catch { return { ok: false, code: "worktree_not_git", passing: true }; }
  const gitDir = await git.run(real, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { timeoutMs: WT_TIMEOUTS.other });
  if (gitDir.code !== 0) return { ok: false, code: "worktree_not_git", ...(gitDir.timedOut ? { passing: true } : {}) };
  const top = await git.run(real, ["rev-parse", "--show-toplevel"], { timeoutMs: WT_TIMEOUTS.other });
  if (top.code !== 0) return { ok: false, code: "worktree_not_repo_root", ...(top.timedOut ? { passing: true } : {}) };
  const [dirLine, commonLine] = gitDir.stdout.trim().split("\n");
  const expected = join(real, ".git");
  const same = (a: string | undefined, b: string) => !!a && realish(a) === realish(b);
  if (!same(top.stdout.trim(), real) || !same(dirLine, expected) || !same(commonLine, expected)) return { ok: false, code: "worktree_not_repo_root" };
  try { if (!lstatSync(expected).isDirectory()) return { ok: false, code: "worktree_not_repo_root" }; } catch { return { ok: false, code: "worktree_not_repo_root" }; }
  const anyBranch = await git.run(real, ["for-each-ref", "--count=1", "--format=%(refname)", "refs/heads"], { timeoutMs: WT_TIMEOUTS.other });
  if (anyBranch.code !== 0 || !anyBranch.stdout.trim()) return { ok: false, code: "worktree_no_commits", ...(anyBranch.timedOut ? { passing: true } : {}) };
  // 새 폴더의 서브모듈 자리는 빈 폴더라 빌드가 깨진다. 본판에서 쓰고 있는(초기화된) 것이 있을 때만 나누지 않는다.
  if (initializedSubmodules(real).length) return { ok: false, code: "worktree_submodules" };
  let chosen = base?.trim() ?? "";
  if (chosen) {
    const ok = /^[A-Za-z0-9._\/-]+$/.test(chosen) && !chosen.startsWith(BRANCH_PREFIX) && (await git.run(real, ["show-ref", "--verify", "-q", `refs/heads/${chosen}`])).code === 0;
    if (!ok) return { ok: false, code: "worktree_base_missing" };
  } else {
    const head = await git.run(real, ["symbolic-ref", "-q", "--short", "HEAD"]);
    chosen = head.code === 0 ? head.stdout.trim() : "";
    if (!chosen) return { ok: false, code: "worktree_base_detached", passing: true };
    if ((await git.run(real, ["show-ref", "--verify", "-q", `refs/heads/${chosen}`])).code !== 0) return { ok: false, code: "worktree_no_commits" };
  }
  return { ok: true, base: chosen, commonDir: expected };
}

/** .gitmodules 에 적힌 경로 가운데 .git 이 있는 것(초기화된 서브모듈)의 상대 경로. */
export function initializedSubmodules(root: string): string[] {
  try {
    const text = readFileSync(join(root, ".gitmodules"), "utf8");
    return [...text.matchAll(/^\s*path\s*=\s*(.+)$/gm)].map(m => m[1]!.trim()).filter(rel => rel && existsSync(join(root, rel, ".git")));
  } catch { return []; }
}

/** `worktree list --porcelain`(읽기만). 못 읽으면 null. */
export async function listGitWorktrees(git: WorktreeGit, cwd: string, timeoutMs: number = WT_TIMEOUTS.list): Promise<WorktreeListEntry[] | null> {
  const result = await git.run(cwd, ["worktree", "list", "--porcelain"], { timeoutMs });
  return result.code === 0 ? parseWorktreeList(result.stdout) : null;
}

/** IAMCEO 기록에 없는 git 작업본(본 폴더 제외, 읽기만). */
export function foreignEntries(entries: WorktreeListEntry[], projectCwd: string, records: readonly WorktreeRecord[]): WorktreeForeign[] {
  const main = realish(projectCwd);
  const known = new Set(records.filter(r => LIVE_STATES.includes(r.state)).map(r => realish(r.path)));
  return entries.filter(e => realish(e.path) !== main && !known.has(realish(e.path)))
    .map(e => ({ path: e.path, branch: e.branch, prunable: e.prunable, lockReason: e.lockReason }));
}

// ---- 저장소에 쓰는 것(늘 writesAllowed 뒤, 프로젝트 잠금 안) ----

/** `<공용 .git>/info/exclude` 끝에 `/.worktrees/` 한 줄. 이미 무시되면 더하지 않는다(.gitignore 는 건드리지 않는다). */
export async function ensureExcluded(git: WorktreeGit, cwd: string, commonDir: string, dir: string): Promise<boolean> {
  const check = await git.run(cwd, ["check-ignore", "-q", `${WORKTREES_DIR}/${dir}`]);
  if (check.code === 0) return true;
  const infoDir = join(commonDir, "info"), file = join(infoDir, "exclude");
  try {
    mkdirSync(infoDir, { recursive: true });
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (!before.split("\n").some(line => line.trim() === `/${WORKTREES_DIR}/`)) {
      if (!existsSync(file)) writeFileSync(file, "", { mode: 0o644 });
      appendFileSync(file, `${before && !before.endsWith("\n") ? "\n" : ""}/${WORKTREES_DIR}/\n`);
    }
    return (await git.run(cwd, ["check-ignore", "-q", `${WORKTREES_DIR}/${dir}`])).code === 0;
  } catch { return false; }
}

/** 0.3.1(재실측 문제 16): 팀장이 프로젝트 안에 두는 작업 자리(캡처·임시 브라우저 프로필·되돌린 결과물 보관 .iamceo/trash). 저장소에 올라가지 않게 무시한다. */
export const SCRATCH_DIR = ".iamceo";

/**
 * 0.3.1(재실측 문제 16): `<공용 .git>/info/exclude` 끝에 `.iamceo/` 한 줄(어느 깊이의 .iamceo 폴더든). 이미 무시되면(사용자 .gitignore 포함) 더하지 않는다.
 * 작업본이나 하위 폴더에서 불러도 공용 git 폴더(`rev-parse --git-common-dir`)의 exclude 를 쓴다(.gitignore 는 건드리지 않는다). git 저장소가 아니면 false.
 */
export async function ensureScratchExcluded(git: WorktreeGit, cwd: string): Promise<boolean> {
  const probe = `${SCRATCH_DIR}/x`;
  const check = await git.run(cwd, ["check-ignore", "-q", probe]);
  if (check.code === 0) return true;
  // 128: 저장소가 아님. 1: 무시되지 않음(더한다).
  if (check.code !== 1) return false;
  const common = await git.run(cwd, ["rev-parse", "--git-common-dir"]);
  const raw = common.code === 0 ? common.stdout.trim() : "";
  if (!raw) return false;
  const commonDir = resolve(cwd, raw);
  const infoDir = join(commonDir, "info"), file = join(infoDir, "exclude");
  try {
    mkdirSync(infoDir, { recursive: true });
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (!before.split("\n").some(line => line.trim() === `${SCRATCH_DIR}/` || line.trim() === `/${SCRATCH_DIR}/`)) {
      if (!existsSync(file)) writeFileSync(file, "", { mode: 0o644 });
      appendFileSync(file, `${before && !before.endsWith("\n") ? "\n" : ""}${SCRATCH_DIR}/\n`);
    }
    return (await git.run(cwd, ["check-ignore", "-q", probe])).code === 0;
  } catch { return false; }
}

/** 브랜치가 있는가. */
export async function branchExists(git: WorktreeGit, cwd: string, branch: string): Promise<boolean> {
  return (await branchState(git, cwd, branch)) === "present";
}
/** 브랜치가 있는가. show-ref 는 있으면 0, 없으면 1 로 끝난다. 그 밖(시간 초과·git 오류)은 모름이고, 없다고 보고 이름을 쓰거나 지우면 안 된다. */
export async function branchState(git: WorktreeGit, cwd: string, branch: string): Promise<"present" | "absent" | "unknown"> {
  const { code } = await git.run(cwd, ["show-ref", "--verify", "-q", `refs/heads/${branch}`]);
  return code === 0 ? "present" : code === 1 ? "absent" : "unknown";
}

/** 커밋 sha(못 읽으면 null). */
export async function revParse(git: WorktreeGit, cwd: string, ref: string, timeoutMs: number = WT_TIMEOUTS.other): Promise<string | null> {
  const result = await git.run(cwd, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { timeoutMs });
  return result.code === 0 ? result.stdout.trim() || null : null;
}

/** 파일을 지운다(없으면 그만). */
export function unlinkQuiet(path: string): void { try { unlinkSync(path); } catch { /* 없다 */ } }

/**
 * 본판 `git -C <프로젝트> merge … <target>` 프로세스가 아직 도는가(서버만 다시 켜졌을 때: spawnGit 은 분리된 프로세스 묶음이라 서버가 죽어도
 * merge 와 그 훅은 마저 돈다). `ps` 의 명령줄에 `-C <프로젝트 경로> `·merge·target sha 가 모두 있으면 참. ps 를 못 읽으면 null(모름).
 */
export async function mergeProcessAlive(git: WorktreeGit, projectCwd: string, target: string): Promise<boolean | null> {
  const result = await git.spawn(["/bin/ps", "-axww", "-o", "command="], { timeoutMs: WT_TIMEOUTS.quick, env: gitEnv(git.env, true) });
  if (result.code !== 0 || !result.stdout) return null;
  return result.stdout.split("\n").some(line => line.includes(` -C ${projectCwd} `) && line.includes(target) && /\smerge\s/.test(line));
}

// ---- 휴지 자리(.worktrees/.trash) ----

/** <프로젝트>/.worktrees/.trash. */
export function trashRoot(projectCwd: string): string { return join(projectCwd, WORKTREES_DIR, TRASH_DIR); }

/**
 * 작업본 폴더를 같은 볼륨의 휴지 자리로 한 번에 옮긴다(rename). 옮긴 경로, 못 옮기면 null(아무것도 바뀌지 않았다).
 * 휴지 자리가 심볼릭 링크이거나 폴더가 아니면 쓰지 않는다(다른 곳으로 옮겨 비우지 않게).
 */
export function moveToTrash(projectCwd: string, wtPath: string, name: string, now: number): string | null {
  const root = trashRoot(projectCwd);
  try {
    mkdirSync(root, { recursive: true, mode: 0o755 });
    const st = lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    let target = join(root, `${name}-${now.toString(36)}`);
    for (let n = 2; existsSync(target); n++) target = join(root, `${name}-${now.toString(36)}-${n}`);
    renameSync(wtPath, target);
    return target;
  } catch { return null; }
}

/** 휴지 자리 안의 항목(이름순). 없거나 못 읽으면 빈 목록. */
export function trashEntries(projectCwd: string): string[] {
  const root = trashRoot(projectCwd);
  try {
    const st = lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) return [];
    return readdirSync(root).sort().map(name => join(root, name));
  } catch { return []; }
}

/**
 * 휴지 자리의 한 항목을 비운다(`/bin/rm -rf`, 하위 프로세스, 상한 WT_TIMEOUTS.remove). 경로가 휴지 자리 바로 아래가 아니면 손대지 않는다.
 * 다 지웠으면 참. 휴지 자리가 비면 그 폴더도 지운다.
 */
export async function purgeTrashEntry(git: WorktreeGit, projectCwd: string, entry: string): Promise<boolean> {
  const root = trashRoot(projectCwd);
  if (dirname(entry) !== root || !basename(entry) || basename(entry).startsWith(".")) return false;
  const result = await git.spawn(["/bin/rm", "-rf", "--", entry], { timeoutMs: WT_TIMEOUTS.remove, env: gitEnv(git.env, true) });
  if (result.code !== 0) git.note("rm -rf (trash)", result);
  const gone = !existsSync(entry);
  if (gone) { try { rmdirSync(root); } catch { /* 다른 항목이 남았다 */ } }
  return gone;
}

export type { Project };
