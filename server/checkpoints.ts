// 0.4.0(S6): 되돌리기. 팀장의 업무 턴마다 앞뒤의 파일 상태를 저장해 두고, 대표가 앱에서 누르면 그 지시 전으로 파일을 돌린다. 명세는 0.4.0 의 2-6.
//
// 지키는 것
// - 저장소의 index·HEAD·브랜치·stash 를 바꾸지 않는다. 임시 index(GIT_INDEX_FILE)로 트리를 만들고 refs/iamceo/ckpt·restore 로만 붙들어 둔다.
//   `reset`·`checkout`·`clean`·`stash`·`checkout-index` 를 부르지 않는다.
// - 내용은 필터·줄바꿈 변환 없이 날것 그대로 넣고 꺼낸다. 저장하지 않는 것(비밀 이름·링크·큰 파일·필터가 걸린 파일)은 트리에 160000 표시로 남긴다:
//   '없음'으로 두면 되돌릴 때 새로 만든 파일로 알고 지운다.
// - 그 팀장이 마지막으로 만든 내용과 글자까지 같은 파일만 바꾼다(restore-files.ts 가 바꾸기 바로 앞에서 다시 본다). 누가 바꿨는지 모르는 파일은 그대로 둔다.
// - 저장은 턴을 붙들지 않는다. PRE_WAIT_MS 를 넘기면 그 지시는 되돌릴 수 없는 것(missed)으로 두고 턴을 시작한다.
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { ChangeFile, CheckpointItem, Delivery, Member, RestorePlan, RestoreResult, RestoreWhy } from "../shared/types.ts";
import { fileKind, isGeneratedPath, readDiffArgs, READ_ENV } from "./changes.ts";
import { flowOn } from "./project-flow.ts";
import { cleanTemps, fileState, revertFiles, swapFiles, withPerms, type FileState, type FileSwap } from "./restore-files.ts";
import { isSecretPath } from "./secret-paths.ts";
import { ApiError, type Store } from "./store.ts";
import { IN_PROGRESS_MARKERS, isInside, LOCK_WAIT, workFolder, WORKTREES_DIR, WORKTREE_MIN_FREE_BYTES, type GitResult, type WorktreeGit } from "./worktrees.ts";

/** 턴 앞에서 기다리는 상한. */
const PRE_WAIT_MS = 1_500;
const SNAPSHOT_MS = 30_000;
export const FILE_MAX = 5 * 1024 * 1024;
const TOTAL_MAX = 50 * 1024 * 1024, COUNT_MAX = 5_000;
/**
 * 추적하지 않는 파일(무시 규칙에 걸리지 않은 것)이 이보다 많은 폴더는 저장하지 않는다: 목록을 읽는 데만 PRE_WAIT_MS 를 넘기고, 하나씩 보면 서버가 멈칫한다.
 * 그런 폴더는 CROWDED_MS 동안 다시 세지 않아 턴마다 기다리지 않는다. 목록을 열 때는 다시 세므로, 정리한 뒤 열어 보면 바로 풀린다.
 */
export const UNTRACKED_MAX = 20_000;
const CROWDED_MS = 60 * 60_000;
export const CHECKPOINT_KEEP_MS = 14 * 86_400_000, CHECKPOINT_KEEP = 100;
/** 한 번에 넘기는 줄 수. 자식이 답을 파이프(64KB)에 다 담을 수 있어야 서로 기다리지 않는다. */
const STDIN_LINES = 500;
/** 저장하지 않은 파일의 표시(트리에는 서브모듈과 같은 종류로 들어가 내용이 없어도 된다). */
const MARK = "160000", LINK = "120000", ABSENT = "000000";

/** HEAD 기록에서 그 자리에서 커밋을 만든 움직임(commit, cherry-pick, revert, am, rebase 의 pick 등). 앞으로만 옮긴 merge·pull 과 reset·checkout 은 아니다. */
const MADE_HERE = /^(?:commit|cherry-pick|revert|am)\b|^[^:]*\((?:pick|reword|edit|squash|fixup|continue)\)/;

type Skip = Record<string, RestoreWhy>;
/**
 * 저장 한 번에서 트리에 담지 못하는 것. rules 는 이 폴더 안의 .gitignore 밖에 있는 무시 규칙(info/exclude, 저장소 위쪽 폴더의 .gitignore 등)의 지문이다.
 * perms 는 저장한 파일 가운데 권한이 0644·0755 가 아닌 것이다(트리에는 실행 권한만 남는다).
 */
interface Side { skip: Skip; nested: string[]; rules: string; perms?: Record<string, number> }
interface Snapshot extends Side { tree: string; head: string | null }
interface Row {
  id: string; project_id: string; member_id: string; member_name: string; cwd: string; worktree_id: string | null; label: string;
  pre_tree: string | null; post_tree: string | null; pre_head: string | null; post_head: string | null; skipped_json: string | null;
  state: "open" | "closed" | "missed" | "expired"; started_at: number; ended_at: number | null;
}
interface RestoreRow { id: string; project_id: string; checkpoint_id: string; cwd: string; safety_tree: string; files_json: string; state: "running" | "done" | "failed" | "undone"; created_at: number; ended_at: number | null }
/** 저장하지 않은 까닭(turn_checkpoints.skipped_json). space 는 저장 공간이 모자람, many 는 추적하지 않는 파일이 너무 많음. more 는 뒤 작업을 남기고 끝난 턴의 세션이다(sessionOf).
 * heads 는 뒤 작업까지 이으며 뒤로 밀려난 앞의 post_head 다(그사이 작업본을 반영했으면 post_head 는 합친 커밋이 되어, 무엇을 합쳤는지 이것으로 안다). */
interface Note { space?: true; many?: true; more?: string; heads?: string[] }
/** 뒤 작업을 남기고 끝난 지시에 그 뒤의 일을 잇는 상한. 개발 서버처럼 오래 도는 것이면 그사이 대표가 고친 파일까지 그 지시의 것이 된다. */
const JOIN_MS = 60 * 60_000;
/** restores.files_json. after 는 바꾼 뒤의 트리, undoOf 는 이것이 취소한 되돌리기다. */
interface Journal { member: string; files: FileSwap[]; after?: string; undoOf?: string }

/** 두 저장 사이에 바뀐 경로. */
type Diff = Map<string, { old: FileState | null; now: FileState | null }>;
interface Turn { member: string; from: number; to: number; /** 앞뒤를 모두 저장해, 그 사이의 변경을 이 턴의 것으로 볼 수 있다. */ whole: boolean }
interface Timeline { points: { at: number; tree: string }[]; diffs: Diff[]; own: Map<string, Diff>; turns: Turn[]; skip: Map<string, RestoreWhy>; now: Snapshot; prefix: string; /** 무시 규칙에 걸리는 경로인가(본 것만). */ ignored: Map<string, boolean> }
/** 그 지시 앞의 커밋 → 그 뒤에 남의 커밋으로 들어온 파일인가. */
type Risky = Map<string, (path: string) => boolean>;
interface Verdict { restore: FileSwap[]; keep: { path: string; why: RestoreWhy }[] }

export interface CheckpointHost {
  store: Store;
  git: WorktreeGit;
  home: string;
  userHome?: string;
  secretRoots?: readonly string[];
  /** 이 서버가 저장소에 써도 되는가(DB 사본으로 뜬 시험 서버는 거짓). */
  writable(): boolean;
  freeBytes(path: string): number;
  withLock<T>(projectId: string, waitMs: number, fn: () => Promise<T>): Promise<T>;
  /** 턴·뒤 작업·띄우기·다시 열기 가운데 하나라도 하는 중인가. */
  busy(member: Member): boolean;
  /** 턴은 끝났고 Claude 가 띄운 뒤 작업만 아직 도는가. */
  background(member: Member): boolean;
  setHold(memberId: string, on: boolean): void;
  tell(memberId: string, ref: ServerTextRef, wake: boolean): void;
  closed(): boolean;
  now?: () => number;
  preWaitMs?: number;
  /** 시험이 줄여 쓴다. 없으면 UNTRACKED_MAX. */
  untrackedMax?: number;
}

function refused(code: ErrorCode, status = 409, message: string = ERROR_CODES[code].ko): ApiError { return new ApiError(status, message, code); }
const parse = <T>(text: string | null, fallback: T): T => { try { return text ? JSON.parse(text) as T : fallback; } catch { return fallback; } };
const preRef = (id: string) => `refs/iamceo/ckpt/${id}-pre`, postRef = (id: string) => `refs/iamceo/ckpt/${id}-post`;
const safetyRef = (id: string) => `refs/iamceo/restore/${id}`, afterRef = (id: string) => `refs/iamceo/restore/${id}-after`;
const same = (a: FileState | null, b: FileState | null) => a?.sha === b?.sha && a?.mode === b?.mode;
const ancestors = (path: string): string[] => { const parts = path.split("/"); return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/")); };
const fold = (path: string) => path.normalize("NFC").toLowerCase();

/** 프로젝트를 지울 때 ref 를 지울 것이 있나. 되돌리기를 쓴 적이 없는 프로젝트는 총괄 쪽을 부르지 않고 예전처럼 지운다. */
export function hasCheckpoints(store: Store, projectId: string): boolean {
  return !!store.db.query("SELECT 1 FROM turn_checkpoints WHERE project_id = ?1 UNION ALL SELECT 1 FROM restores WHERE project_id = ?1 LIMIT 1").get(projectId);
}

export class Checkpoints {
  private readonly store: Store;
  private readonly git: WorktreeGit;
  /** 폴더마다 저장을 한 줄로 세운다: 앞 턴의 뒤 저장이 끝난 다음에 다음 턴의 앞을 저장한다. */
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly closing = new Set<string>();
  /** closing 가운데 뒤 작업을 남기고 끝난 것. */
  private readonly lingering = new Set<string>();
  private readonly running = new Map<string, Promise<RestoreResult>>();
  /** 뒤 작업이 도는 채로 연 턴 → 턴이 정말 들어가면 여기까지를 이을 앞 지시. 넣지 못하면 버려, 앞 지시가 계속 뒤 작업을 기다린다. */
  private readonly handovers = new Map<string, { row: Row; snap: Snapshot; at: number }>();
  /** 추적하지 않는 파일이 너무 많던 폴더 → 다시 세어 볼 때. */
  private readonly crowded = new Map<string, number>();
  private last = 0;

  constructor(private readonly host: CheckpointHost) {
    this.store = host.store;
    this.git = host.git;
  }

  // ---- 저장 ----

  /**
   * 팀장의 업무 턴을 시작하기 바로 앞. 저장하지 않는 프로젝트면 null. 기다리는 시간은 PRE_WAIT_MS 까지이고, 넘으면 늦게 끝난 저장은 버린다
   * (그때는 이미 턴이 파일을 바꾸고 있다). 저장하지 못한 까닭이 무엇이든 턴은 막지 않는다.
   */
  async begin(member: Member): Promise<string | null> {
    return this.open(member).catch(error => { console.warn(`[checkpoints] ${member.id}:`, (error as Error).message); return null; });
  }
  private async open(member: Member): Promise<string | null> {
    const project = this.store.getProject(member.projectId);
    if (!project || member.kind !== "worker" || !member.cwd || !this.host.writable() || !flowOn(this.store, member.projectId, "checkpoints")) return null;
    const id = `ck_${randomUUID().replaceAll("-", "")}`, { dir, worktreeId } = this.placeOf(member);
    this.settle(member.id);
    const background = this.host.background(member);
    const insert = (at: number, snap: Snapshot | null, note?: Note) => {
      this.store.db.query(`INSERT INTO turn_checkpoints (id, project_id, member_id, member_name, cwd, worktree_id, label, pre_tree, pre_head, skipped_json, state, started_at)
        VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`).run(id, member.projectId, member.id, member.name, dir, worktreeId, snap?.tree ?? null, snap?.head ?? null,
        JSON.stringify({ ...note, ...(snap ? { pre: side(snap) } : {}) }), snap ? "open" : "missed", at);
    };
    let low = false;
    try { low = this.host.freeBytes(dir) < WORKTREE_MIN_FREE_BYTES; } catch { /* 모르면 저장해 본다 */ }
    if (low) { insert(this.stamp(), null, { space: true }); return id; }
    if (this.isCrowded(dir)) { insert(this.stamp(), null, { many: true }); return id; }
    let late = false, timer: ReturnType<typeof setTimeout> | undefined;
    const saved = this.queued(dir, async () => {
      if (late) return;
      const joinedAt = this.stamp(), at = this.stamp(), snap = await this.snapshot(dir, id);
      if (late || this.host.closed()) return;
      if (snap === "not_git") return "none";
      // 이미 늦어 까닭 없이 적혔으면 턴이 끝날 때(end) 까닭을 더한다.
      if (snap === "crowded") { insert(at, null, { many: true }); return "saved"; }
      if (snap && !await this.keepRef(dir, preRef(id), snap.tree)) return;
      // 늦었으면 버린다: 턴이 시작돼 이미 파일을 바꾸고 있다.
      if (late) { if (snap) await this.dropRefs(dir, [preRef(id)]); return; }
      if (snap) {
        // 앞 지시의 뒤 작업이 아직 도는 채로 다음 지시가 왔다. 여기까지는 앞 지시가 한 일이다. 내용은 이미 저장했으므로 잇는 것은 턴이 들어간 뒤에 한다(entered).
        const before = background ? this.joinable(member.id) : null;
        insert(at, snap);
        if (before) this.handovers.set(id, { row: before, snap, at: joinedAt });
        return "saved";
      }
    }).catch(error => { console.warn(`[checkpoints] ${member.id}: 턴 앞의 상태를 저장하지 못했습니다:`, (error as Error).message); return undefined; });
    const result = await Promise.race([saved, new Promise<undefined>(done => { timer = setTimeout(() => done(undefined), this.host.preWaitMs ?? PRE_WAIT_MS); })]);
    clearTimeout(timer);
    if (result === "none") return null;
    if (result !== "saved") { late = true; if (!this.host.closed()) insert(this.stamp(), null); }
    return id;
  }

  /** 이 팀장이 지금 일하는 폴더. 작업본을 다시 만들지 못해 프로젝트 폴더에서 열렸으면 그 폴더이고, 그때는 작업본의 기록이 아니다. */
  private placeOf(member: Member): { dir: string; worktreeId: string | null } {
    const wt = this.store.getWorktreeForMember(member.id), dir = workFolder(this.store, member);
    return { dir, worktreeId: wt?.path === dir ? wt.id : null };
  }

  /** 그 턴에 넣은 글의 짧은 이름. */
  label(id: string, text: string): void { this.store.db.query("UPDATE turn_checkpoints SET label = ? WHERE id = ?").run(text, id); }

  /** 그 턴에 글이 들어갔다. 도는 뒤 작업이 여기까지 한 일을 앞 지시에 잇는다. */
  entered(id: string): void {
    const before = this.handovers.get(id);
    if (!before) return;
    this.handovers.delete(id);
    void this.queued(before.row.cwd, () => this.join(before.row, before.snap, before.at)).catch(error => console.warn(`[checkpoints] ${before.row.member_id}:`, (error as Error).message));
  }

  /** 턴이 시작되지 않았다(글을 넣지 못함). */
  discard(id: string): void {
    this.handovers.delete(id);
    const row = this.row(id);
    if (!row) return;
    this.store.db.query("DELETE FROM turn_checkpoints WHERE id = ?").run(id);
    void this.queued(row.cwd, () => this.dropRefs(row.cwd, [preRef(id)]));
  }

  /**
   * 뒤 작업(서브에이전트·긴 명령)을 남기고 끝난 이 팀장의 마지막 지시. 그 작업과, 작업이 끝나 Claude 가 스스로 연 턴이 바꾼 파일도 그 지시의 일이다.
   * 그 뒤로 다른 지시·되돌리기가 없고, 같은 세션이고(재웠다 깨우면 뒤 작업은 죽었다), JOIN_MS 안일 때만이다. 아니면 null.
   */
  private joinable(memberId: string): Row | null {
    const row = this.store.db.query<Row, [string]>("SELECT * FROM turn_checkpoints WHERE member_id = ? ORDER BY started_at DESC LIMIT 1").get(memberId), member = this.store.getMember(memberId);
    if (!row || row.state !== "closed" || row.ended_at === null || !member || workFolder(this.store, member) !== row.cwd || this.now() - row.ended_at > JOIN_MS) return null;
    if (parse<Note>(row.skipped_json, {}).more !== this.sessionOf(memberId)) return null;
    return this.store.db.query("SELECT 1 FROM restores WHERE cwd = ? AND created_at > ?").get(row.cwd, row.ended_at) ? null : row;
  }

  /** 지금 세션(세대와 터미널). 재웠다 깨우면 세대는 같아도 터미널이 바뀐다. */
  private sessionOf(memberId: string): string { return `${this.store.memberRevisions(memberId).sessionGeneration}:${this.store.getMember(memberId)?.paneId ?? ""}`; }

  /** 그 지시의 끝을 이 저장으로 옮긴다. */
  private async join(row: Row, snap: Snapshot, at: number): Promise<void> {
    if (this.host.closed() || !await this.keepRef(row.cwd, postRef(row.id), snap.tree)) return;
    const { more: _, heads = [], ...said } = parse<Note & { pre?: Side }>(row.skipped_json, {});
    if (row.post_head && row.post_head !== snap.head) heads.push(row.post_head);
    this.store.db.query("UPDATE turn_checkpoints SET post_tree = ?, post_head = ?, skipped_json = ?, ended_at = ? WHERE id = ? AND state = 'closed'").run(snap.tree, snap.head, JSON.stringify({ ...said, ...(heads.length ? { heads } satisfies Note : {}), post: side(snap) }), at, row.id);
  }

  /** 뒤 작업까지 끝나 정말 쉬게 됐다. 이을 지시가 없거나 저장하지 못하면 예전처럼 일한 시간만 남긴다. */
  private endLate(memberId: string, cwd: string, since?: string): void {
    void this.queued(cwd, async () => {
      const row = this.host.closed() || !this.host.writable() ? null : this.joinable(memberId);
      if (!row || !flowOn(this.store, row.project_id, "checkpoints")) return row ? undefined : this.unseen(memberId, since);
      const at = this.stamp(), snap = this.isCrowded(cwd) ? null : await this.snapshot(cwd, row.id);
      if (snap && typeof snap !== "string") await this.join(row, snap, at); else this.unseen(memberId, since);
    }).catch(error => console.warn(`[checkpoints] ${memberId}: 뒤 작업이 끝난 상태를 저장하지 못했습니다:`, (error as Error).message));
  }

  /** 팀장의 턴이 끝났다. 기다리지 않는다. since 는 그 턴이 시작한 때(모르면 없음), background 는 Claude 가 띄운 뒤 작업이 남았는가. */
  end(memberId: string, since?: string, background = false): void {
    const row = this.store.db.query<Row, [string]>("SELECT * FROM turn_checkpoints WHERE member_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1").get(memberId);
    if (this.host.closed()) return;
    const late = row ? this.lingering.has(row.id) ? row : null : this.joinable(memberId);
    if (late) { this.endLate(memberId, late.cwd, since); return; }
    if (!row) { this.unseen(memberId, since); return; }
    // 넣었는지 모르던 턴도 끝났으면 들어간 것이다.
    this.entered(row.id);
    this.closing.add(row.id);
    if (background) this.lingering.add(row.id);
    void this.queued(row.cwd, async () => {
      if (this.host.closed()) return;
      const at = this.stamp(), snap = this.host.writable() && flowOn(this.store, row.project_id, "checkpoints") ? this.isCrowded(row.cwd) ? "crowded" : await this.snapshot(row.cwd, row.id) : null;
      if (this.host.closed()) return;
      const fresh = this.row(row.id);
      if (!fresh) return;
      const post = snap && typeof snap !== "string" ? snap : null;
      // 턴 사이에 바뀐 파일이 없으면 남길 것이 없다.
      if (post && fresh.pre_tree === post.tree && !background) {
        this.store.db.query("DELETE FROM turn_checkpoints WHERE id = ?").run(row.id);
        await this.dropRefs(row.cwd, [preRef(row.id)]);
        return;
      }
      const more = background && post && fresh.pre_tree && fresh.state === "open" ? this.sessionOf(memberId) : undefined;
      if (post && !await this.keepRef(row.cwd, postRef(row.id), post.tree)) { this.store.db.query("UPDATE turn_checkpoints SET state = 'missed', ended_at = ? WHERE id = ?").run(at, row.id); return; }
      if (this.host.closed()) return;
      this.store.db.query("UPDATE turn_checkpoints SET post_tree = ?, post_head = ?, skipped_json = ?, state = ?, ended_at = ? WHERE id = ?").run(post?.tree ?? null, post?.head ?? null,
        JSON.stringify({ ...parse(fresh.skipped_json, {}), ...(snap === "crowded" ? { many: true } satisfies Note : {}), ...(more !== undefined ? { more } satisfies Note : {}), ...(post ? { post: side(post) } : {}) }), post && fresh.pre_tree && fresh.state === "open" ? "closed" : "missed", at, row.id);
    }).catch(error => console.warn(`[checkpoints] ${memberId}: 턴 뒤의 상태를 저장하지 못했습니다:`, (error as Error).message)).finally(() => { this.closing.delete(row.id); this.lingering.delete(row.id); });
  }

  /**
   * 앞을 저장하지 않고 시작한 턴이 끝났다(기능을 켤 때 이미 돌던 턴, 대표가 터미널에 직접 친 글, 전달 복구). 일한 시간만 남긴다: 없으면 그동안 바뀐 파일을
   * 같은 폴더의 다른 팀장이 한 것으로 본다.
   */
  private unseen(memberId: string, since?: string): void {
    const member = this.store.getMember(memberId);
    const { dir: cwd, worktreeId } = member ? this.placeOf(member) : { dir: "", worktreeId: null };
    if (!member || !cwd || !this.host.writable() || !flowOn(this.store, member.projectId, "checkpoints")) return;
    const before = this.store.db.query<{ at: number | null }, [string]>("SELECT MAX(ended_at) AS at FROM turn_checkpoints WHERE member_id = ?").get(memberId)?.at
      ?? this.store.db.query<{ at: number | null }, [string]>("SELECT MIN(started_at) AS at FROM turn_checkpoints WHERE cwd = ?").get(cwd)?.at;
    const end = this.stamp(), start = since ? Date.parse(since) : before ?? end;
    void this.queued(cwd, async () => {
      const inside = await this.git.run(cwd, ["rev-parse", "--is-inside-work-tree"]);
      if (inside.code !== 0 || this.host.closed() || !this.store.getProject(member.projectId)) return;
      this.store.db.query("INSERT INTO turn_checkpoints (id, project_id, member_id, member_name, cwd, worktree_id, label, state, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'missed', ?, ?)")
        .run(`ck_${randomUUID().replaceAll("-", "")}`, member.projectId, member.id, member.name, cwd, worktreeId, this.store.renderText(textRef("checkpoint.no_label")), Math.min(start, end), end);
    }).catch(error => console.warn(`[checkpoints] ${memberId}:`, (error as Error).message));
  }

  /** 도는 저장이 끝날 때까지 기다린다(서버 종료·시험). */
  async idle(): Promise<void> { while (this.queues.size) await Promise.all(this.queues.values()); }

  // ---- 목록과 판정 ----

  /** 그 팀장의 지난 지시. 새것부터. */
  async list(member: Member): Promise<CheckpointItem[]> {
    // 바꾼 파일 없이 뒤 작업만 남긴 턴(pre = post)은 이어지기 전까지 보이지 않는다.
    const cwd = workFolder(this.store, member);
    const rows = () => this.store.db.query<Row, [string, string]>("SELECT * FROM turn_checkpoints WHERE member_id = ? AND cwd = ? AND ended_at IS NOT NULL AND (state != 'closed' OR pre_tree != post_tree) ORDER BY started_at DESC LIMIT 100").all(member.id, cwd);
    if (!this.store.db.query("SELECT 1 FROM turn_checkpoints WHERE member_id = ? AND cwd = ?").get(member.id, cwd)) return [];
    await this.finishStopped(member.projectId, cwd);
    const line = this.host.writable() ? await this.queued(cwd, () => this.timeline(cwd)) : null, out: CheckpointItem[] = [], risky: Risky = new Map();
    for (const row of rows()) {
      const base = { id: row.id, label: row.label, startedAt: new Date(row.started_at).toISOString(), endedAt: new Date(row.ended_at!).toISOString() };
      const said = parse<Note>(row.skipped_json, {}), note = said.space ? "checkpoint.low_space" : said.many ? "checkpoint.many_files" : null;
      if (row.state !== "closed" || !line) { out.push({ ...base, files: 0, canRestore: false, why: row.state === "expired" ? "expired" : "missing", ...(note ? { note: this.store.renderText(textRef(note)) } : {}) }); continue; }
      const { restore, keep } = await this.judge(row, line, risky), files = line.own.get(row.id)?.size ?? 0;
      out.push({ ...base, files, canRestore: restore.length > 0, ...(restore.length ? {} : { why: keep[0]?.why ?? "changed_later" }) });
    }
    return out;
  }

  async plan(id: string): Promise<RestorePlan> {
    const row = this.closed(id);
    await this.finishStopped(row.project_id, row.cwd);
    return this.queued(row.cwd, async () => {
      const line = await this.timeline(row.cwd), verdict = line && this.row(id)?.state === "closed" ? await this.judge(row, line, new Map(), true) : null;
      if (!line || !verdict) throw refused("restore_unavailable");
      const wt = row.worktree_id ? this.store.getWorktree(row.worktree_id) : null;
      return { key: keyOf(row, verdict), restore: await this.changeFiles(row, line, verdict), keep: verdict.keep, merged: !!wt?.mergedAt && wt.mergedAt > row.started_at,
        committed: row.pre_head !== line.now.head, busy: this.folderMembers(row.cwd).filter(m => this.host.busy(m)).map(m => m.name) };
    });
  }

  /** 변경 보기(ChangeScope turn:<id>)가 견줄 두 트리. */
  trees(id: string, cwd: string): { base: string; to: string } | null {
    const row = this.row(id);
    return row?.state === "closed" && row.cwd === cwd ? { base: row.pre_tree!, to: row.post_tree! } : null;
  }

  /** 되돌리기나 취소가 속한 프로젝트. 없으면 404. */
  projectOf(kind: "checkpoint" | "restore", id: string): string {
    const row = kind === "checkpoint" ? this.row(id) : this.restoreRow(id);
    if (!row) throw refused("not_found", 404);
    return row.project_id;
  }

  // ---- 되돌리기와 취소 ----

  /** 같은 요청(id)은 한 번만 한다. */
  restore(checkpointId: string, req: { id: string; key: string }): Promise<RestoreResult> {
    return this.once(req.id, found => found.checkpoint_id === checkpointId && !parse<Partial<Journal>>(found.files_json, {}).undoOf, async () => {
      const row = this.closed(checkpointId);
      return this.alone(row.project_id, row.cwd, async () => {
        const at = this.stamp(), safety = await this.save(row.cwd, req.id);
        const line = await this.timeline(row.cwd, { at, snap: safety }), verdict = line && this.row(checkpointId)?.state === "closed" ? await this.judge(row, line, new Map(), true) : null;
        if (!line || !verdict?.restore.length) throw refused("restore_unavailable");
        if (keyOf(row, verdict) !== req.key) throw refused("restore_changed");
        await this.swap({ id: req.id, project_id: row.project_id, checkpoint_id: row.id, cwd: row.cwd, safety_tree: safety.tree, created_at: at }, { member: row.member_id, files: verdict.restore }, parse<{ pre?: Side }>(row.skipped_json, {}).pre?.perms);
        // 작업본은 커밋이 그대로라 되돌린 것이 '커밋하지 않은 변경'으로 남는다. 그사이 커밋이 있었으면 깨워 커밋하게 한다.
        const commit = !!row.worktree_id && row.pre_head !== safety.head;
        this.host.tell(row.member_id, textRef(commit ? "checkpoint.restored_commit" : "checkpoint.restored", { label: row.label || this.store.renderText(textRef("checkpoint.no_label")), count: String(verdict.restore.length) }), commit);
        return { id: req.id, restored: verdict.restore.length, canUndo: true };
      });
    });
  }

  /** 되돌리기 전으로. 되돌린 뒤 바뀐 파일이 하나라도 있으면 아무것도 하지 않는다. */
  undo(restoreId: string, req: { id: string }): Promise<RestoreResult> {
    return this.once(req.id, found => parse<Partial<Journal>>(found.files_json, {}).undoOf === restoreId, async () => {
      const row = this.restoreRow(restoreId), journal = parse<Journal | null>(row?.files_json ?? null, null);
      if (!row || !journal || row.state !== "done" || journal.undoOf || !this.host.writable()) throw refused("restore_unavailable");
      return this.alone(row.project_id, row.cwd, async () => {
        if (this.restoreRow(restoreId)?.state !== "done") throw refused("restore_unavailable");
        const at = this.stamp(), safety = await this.save(row.cwd, req.id);
        const files = journal.files.map(({ path, from, to, fromPerm, toPerm }): FileSwap => ({ path, from: to, to: from, ...(toPerm !== undefined ? { fromPerm: toPerm } : {}), ...(fromPerm !== undefined ? { toPerm: fromPerm } : {}) }));
        await this.swap({ id: req.id, project_id: row.project_id, checkpoint_id: row.checkpoint_id, cwd: row.cwd, safety_tree: safety.tree, created_at: at }, { member: journal.member, files, undoOf: restoreId });
        this.host.tell(journal.member, textRef("checkpoint.undone", { count: String(files.length) }), false);
        return { id: req.id, restored: files.length, canUndo: false };
      });
    });
  }

  /** 서버가 켜진 뒤 한 번. 되돌리다 죽은 것은 우리가 쓴 그대로인 파일만 원래대로 돌리고, 돌던 턴의 저장은 믿지 않는다(그사이의 변경이 누구 것인지 모른다). */
  async recover(): Promise<void> {
    if (!this.host.writable()) return;
    try {
      const run = join(this.host.home, "run");
      if (existsSync(run)) for (const name of readdirSync(run)) if (/^ck-[\w-]+\.idx(?:\.lock)?$/.test(name)) rmSync(join(run, name), { force: true });
    } catch { /* 다음에 다시 치운다 */ }
    this.store.db.query("UPDATE turn_checkpoints SET state = 'missed' WHERE state = 'open'").run();
    for (const row of this.store.db.query<RestoreRow, []>("SELECT * FROM restores WHERE state = 'running'").all()) {
      try {
        await this.host.withLock(row.project_id, LOCK_WAIT.other, () => this.putBack(row));
      } catch (error) { console.warn(`[checkpoints] 되돌리다 멈춘 것(${row.id})을 되돌려 놓지 못했습니다. 다음에 켤 때 다시 합니다:`, (error as Error).message); }
    }
  }

  /**
   * 반만 바꾸고 멈춘 되돌리기가 있으면 목록과 계획을 셈하기 전에 먼저 돌려놓는다. 그대로 셈하면 이미 바뀐 파일이 빠지고, 모두 바뀐 뒤 멈췄으면 되돌릴 것이
   * 없다고 나와 다시 누를 수 없다. 지금 하지 못하면(팀장이 일하는 중) 있는 그대로 보인다.
   */
  private async finishStopped(projectId: string, cwd: string): Promise<void> {
    if (!this.host.writable() || this.running.size || !this.store.db.query("SELECT 1 FROM restores WHERE cwd = ? AND state = 'running'").get(cwd)) return;
    await this.alone(projectId, cwd, async () => {}).catch(() => {});
  }

  /** 도중에 멈춘 되돌리기를 앞 상태로 돌린다. 우리가 쓴 그대로인 파일만이다. */
  private async putBack(row: RestoreRow): Promise<void> {
    const { files } = parse<Journal>(row.files_json, { member: "", files: [] });
    // 폴더가 사라졌으면 돌려놓을 자리도 없다.
    if (existsSync(row.cwd)) { cleanTemps(row.cwd, row.id, files); await revertFiles(this.git, row.cwd, row.id, files); }
    this.store.db.query("UPDATE restores SET state = 'failed', ended_at = ? WHERE id = ?").run(this.stamp(), row.id);
  }

  /** 14일이 지났거나 폴더마다 최근 100개를 넘은 저장을 지운다(storage-maintenance.ts 의 한 단계). */
  async sweep(): Promise<number> {
    if (!this.host.writable() || this.host.closed()) return 0;
    const before = this.now() - CHECKPOINT_KEEP_MS, gone = new Map<string, { project: string; refs: string[]; delete: () => void }[]>();
    const drop = (cwd: string, project: string, refs: string[], remove: () => void) => gone.set(cwd, [...(gone.get(cwd) ?? []), { project, refs, delete: remove }]);
    for (const row of this.store.db.query<Row & { place: number }, []>("SELECT *, ROW_NUMBER() OVER (PARTITION BY cwd ORDER BY started_at DESC) AS place FROM turn_checkpoints").all()) {
      if (row.started_at < before || (row.place > CHECKPOINT_KEEP && row.ended_at !== null)) drop(row.cwd, row.project_id, [preRef(row.id), postRef(row.id)], () => this.store.db.query("DELETE FROM turn_checkpoints WHERE id = ?").run(row.id));
    }
    for (const row of this.store.db.query<RestoreRow, [number]>("SELECT * FROM restores WHERE state != 'running' AND created_at < ?").all(before)) {
      drop(row.cwd, row.project_id, [safetyRef(row.id), afterRef(row.id)], () => this.store.db.query("DELETE FROM restores WHERE id = ?").run(row.id));
    }
    let count = 0;
    for (const [cwd, items] of gone) await this.queued(cwd, async () => {
      if (this.host.closed()) return;
      this.store.transaction(() => { for (const item of items) item.delete(); });
      count += items.length;
      await this.dropRefs(this.repo(cwd, items[0]!.project), items.flatMap(item => item.refs));
    });
    return count;
  }

  /** 프로젝트를 지우기 앞에서 저장소에 남긴 ref 를 지운다. 줄은 프로젝트와 함께 지워진다. */
  async forgetProject(projectId: string): Promise<void> {
    if (!this.host.writable()) return;
    const refs = [...this.store.db.query<{ id: string }, [string]>("SELECT id FROM turn_checkpoints WHERE project_id = ?").all(projectId).flatMap(({ id }) => [preRef(id), postRef(id)]),
      ...this.store.db.query<{ id: string }, [string]>("SELECT id FROM restores WHERE project_id = ?").all(projectId).flatMap(({ id }) => [safetyRef(id), afterRef(id)])];
    const cwd = this.store.getProject(projectId)?.cwd;
    if (refs.length && cwd) await this.dropRefs(cwd, refs);
  }

  // ---- 안쪽: 줄과 시각 ----
  private now(): number { return (this.host.now ?? Date.now)(); }
  /** 같은 밀리초에 일어난 일도 차례가 있게 한다. */
  private stamp(): number {
    if (!this.last) this.last = this.store.db.query<{ at: number | null }, []>("SELECT MAX(at) AS at FROM (SELECT MAX(MAX(started_at), COALESCE(MAX(ended_at), 0)) AS at FROM turn_checkpoints UNION ALL SELECT MAX(MAX(created_at), COALESCE(MAX(ended_at), 0)) FROM restores)").get()?.at ?? 0;
    return this.last = Math.max(this.now(), this.last + 1);
  }
  private row(id: string): Row | null { return this.store.db.query<Row, [string]>("SELECT * FROM turn_checkpoints WHERE id = ?").get(id); }
  private restoreRow(id: string): RestoreRow | null { return this.store.db.query<RestoreRow, [string]>("SELECT * FROM restores WHERE id = ?").get(id); }
  private closed(id: string): Row {
    const row = this.row(id);
    if (!row) throw refused("not_found", 404);
    if (row.state !== "closed" || !this.host.writable()) throw refused("restore_unavailable");
    return row;
  }
  private folderMembers(cwd: string): Member[] { return this.store.listAllMembers().filter(m => m.kind === "worker" && workFolder(this.store, m) === cwd); }
  private repo(cwd: string, projectId: string): string { return existsSync(cwd) ? cwd : this.store.getProject(projectId)?.cwd ?? cwd; }

  /** 끝을 듣지 못한 턴(서버가 다시 켜짐·세션이 죽음)을 닫는다. 언제 끝났는지 모르므로 그 사이의 변경은 되돌리지 않는다. */
  private settle(memberId?: string): void {
    for (const row of this.store.db.query<Row, []>("SELECT * FROM turn_checkpoints WHERE ended_at IS NULL").all()) {
      if (this.closing.has(row.id) || (memberId !== undefined && row.member_id !== memberId)) continue;
      const member = this.store.getMember(row.member_id);
      if (memberId === undefined && member && this.host.busy(member)) continue;
      this.handovers.delete(row.id);
      this.store.db.query("UPDATE turn_checkpoints SET state = 'missed', ended_at = ? WHERE id = ?").run(this.stamp(), row.id);
    }
  }

  private queued<T>(cwd: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(cwd) ?? Promise.resolve()).then(work, work), done: Promise<unknown> = run.then(() => {}, () => {}).then(() => { if (this.queues.get(cwd) === done) this.queues.delete(cwd); });
    this.queues.set(cwd, done);
    return run;
  }

  private once(id: string, mine: (row: RestoreRow) => boolean, work: () => Promise<RestoreResult>): Promise<RestoreResult> {
    const going = this.running.get(id);
    if (going) return going;
    const run = (async () => {
      const found = this.restoreRow(id);
      if (!found) return work();
      if (!mine(found)) throw refused("restore_changed");
      if (found.state !== "done" && found.state !== "undone") throw refused("restore_unavailable");
      const journal = parse<Journal>(found.files_json, { member: "", files: [] });
      return { id, restored: journal.files.length, canUndo: found.state === "done" && !journal.undoOf };
    })().finally(() => this.running.delete(id));
    this.running.set(id, run);
    return run;
  }

  /** 프로젝트 잠금을 잡고, 같은 폴더의 팀장이 모두 쉴 때 새 턴을 막은 채로 한다. */
  private alone<T>(projectId: string, cwd: string, work: () => Promise<T>): Promise<T> {
    return this.host.withLock(projectId, LOCK_WAIT.tool, async () => {
      const members = this.folderMembers(cwd), busy = members.filter(m => this.host.busy(m));
      if (busy.length) throw refused("restore_busy", 409, `${ERROR_CODES.restore_busy.ko}: ${busy.map(m => m.name).join(", ")}`);
      // 위의 확인과 같은 순간에 막는다(사이에 기다림이 없다).
      for (const m of members) this.host.setHold(m.id, true);
      try {
        const dir = await this.git.run(cwd, ["rev-parse", "--absolute-git-dir"]);
        if (dir.code !== 0) throw refused("restore_unavailable");
        if (IN_PROGRESS_MARKERS.some(name => existsSync(join(dir.stdout.trim(), name)))) throw refused("restore_in_progress");
        return await this.queued(cwd, async () => {
          // 앞서 반만 바꾸고 멈춘 것이 있으면 그것부터 돌려놓는다. 이 줄 안에서는 도는 되돌리기가 없으므로 running 은 모두 멈춘 것이다.
          for (const row of this.store.db.query<RestoreRow, [string]>("SELECT * FROM restores WHERE cwd = ? AND state = 'running'").all(cwd)) {
            try { await this.putBack(row); } catch (error) { console.warn(`[checkpoints] ${row.id}:`, (error as Error).message); throw refused("restore_stopped"); }
          }
          return work();
        });
      } finally { for (const m of members) this.host.setHold(m.id, false); }
    });
  }

  /** 바꾸기 전 상태를 저장한다. 못 하면 아무것도 하지 않는다. */
  private async save(cwd: string, id: string): Promise<Snapshot> {
    const snap = await this.snapshot(cwd, `r-${id}`);
    if (!snap || typeof snap === "string" || !await this.keepRef(cwd, safetyRef(id), snap.tree)) throw refused("restore_save_failed");
    return snap;
  }

  private async swap(row: Omit<RestoreRow, "files_json" | "state" | "ended_at">, wanted: Journal, perms?: Record<string, number>): Promise<void> {
    const journal: Journal = { ...wanted, files: withPerms(row.cwd, wanted.files, perms) };
    // 바꾸기 전에 되돌아올 내용이 저장소에 있는지 하나하나 본다.
    const blobs = await this.blobSizes(row.cwd, journal.files.flatMap(file => [file.from, file.to]).filter((s): s is FileState => !!s).map(s => s.sha));
    if (journal.files.some(({ from, to }) => (from && !blobs.has(from.sha)) || (to && !blobs.has(to.sha)))) throw refused("restore_save_failed");
    this.store.db.query("INSERT INTO restores (id, project_id, checkpoint_id, cwd, safety_tree, files_json, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?)")
      .run(row.id, row.project_id, row.checkpoint_id, row.cwd, row.safety_tree, JSON.stringify(journal), row.created_at);
    const finish = (state: RestoreRow["state"], more: Partial<Journal> = {}, at = this.stamp()) => this.store.transaction(() => {
      this.store.db.query("UPDATE restores SET state = ?, files_json = ?, ended_at = ? WHERE id = ?").run(state, JSON.stringify({ ...journal, ...more }), at, row.id);
      if (state === "done" && journal.undoOf) this.store.db.query("UPDATE restores SET state = 'undone' WHERE id = ?").run(journal.undoOf);
    });
    try { await swapFiles(this.git, row.cwd, row.id, journal.files); }
    catch (error) {
      // swapFiles 는 실패하면 스스로 앞 상태로 돌려놓는다. 돌려놓지 못했으면 줄을 running 으로 두어 다음에 켤 때나 이 폴더에서 다시 되돌릴 때 먼저 한다.
      if ((error as { restored?: boolean }).restored === false) { console.error(`[checkpoints] ${row.id}: 되돌리다 멈췄습니다`, (error as Error).message); throw refused("restore_stopped"); }
      finish("failed");
      if ((error as { changed?: boolean }).changed) throw refused("restore_changed");
      console.warn(`[checkpoints] ${row.id}: 파일을 바꾸지 못해 그대로 두었습니다:`, (error as Error).message);
      throw refused("restore_save_failed");
    }
    finish("done");
    // 바꾼 뒤의 상태가 있어야 더 앞 지시로 이어서 되돌릴 수 있다. 없어도 이번 것은 끝났다.
    const at = this.stamp(), after = await this.snapshot(row.cwd, `r-${row.id}`).catch(() => null);
    if (after && typeof after !== "string" && await this.keepRef(row.cwd, afterRef(row.id), after.tree)) finish("done", { after: after.tree }, at);
  }

  // ---- 안쪽: 저장 한 번 ----

  private async must(dir: string, args: string[], options: { env?: Record<string, string>; input?: string; keep?: (record: string) => boolean } = {}): Promise<string> {
    const result = await this.git.run(dir, args, { timeoutMs: SNAPSHOT_MS, ...options, env: { ...READ_ENV, ...options.env } });
    if (result.code !== 0 || result.truncated) { this.git.note(`checkpoint ${args.find(arg => /^[a-z]+-[a-z-]+$/.test(arg)) ?? args[0]}`, result); throw new Error("git"); }
    return result.stdout;
  }

  private isCrowded(dir: string): boolean { return (this.crowded.get(dir) ?? 0) > this.now(); }

  /** 지금 폴더의 상태를 트리로 만든다. git 저장소가 아니면 "not_git", 추적하지 않는 파일이 너무 많으면 "crowded", 하지 못했으면 null. */
  private async snapshot(dir: string, id: string): Promise<Snapshot | "not_git" | "crowded" | null> {
    if (!existsSync(dir) || !await this.git.gitReady()) return "not_git";
    const where = await this.git.run(dir, ["rev-parse", "--is-inside-work-tree", "--git-path", "index", "--git-path", "info/exclude", "--git-path", "info/attributes", "--show-toplevel", "--show-prefix"], { timeoutMs: SNAPSHOT_MS });
    const [inside, index, exclude, attributes, top, prefix = ""] = where.stdout.split("\n");
    if (where.code !== 0 || inside !== "true") return where.timedOut ? null : "not_git";
    const copy = join(this.host.home, "run", `ck-${id}.idx`), env = { GIT_INDEX_FILE: copy };
    try {
      mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
      const original = resolve(dir, index!);
      if (existsSync(original)) {
        copyFileSync(original, copy, constants.COPYFILE_FICLONE);
        // git 은 index 파일의 시각보다 늦게 바뀐 파일을 다시 읽는다. 사본의 시각이 새것이면 같은 순간에 바뀐 파일을 놓친다.
        const second = Math.floor(statSync(original).mtimeMs / 1000);
        utimesSync(copy, second, second);
      }
      const args = await readDiffArgs(this.git, dir, SNAPSHOT_MS), list = (text: string) => text.split("\0").filter(Boolean);
      const most = this.host.untrackedMax ?? UNTRACKED_MAX, others: string[] = [];
      const [raw, , headOut, config] = await Promise.all([
        this.must(dir, [...args, "diff-files", "-z", "--raw", "--no-abbrev", "--relative", "--ignore-submodules=all"], { env }),
        this.must(dir, [...args, "ls-files", "-o", "--exclude-standard", "-z", "--", ".", `:(exclude)${WORKTREES_DIR}`], { env, keep: path => { if (others.length <= most) others.push(path); return false; } }),
        this.git.run(dir, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { timeoutMs: SNAPSHOT_MS }),
        this.git.run(dir, ["config", "-z", "--get-regexp", "^core\\.(autocrlf|attributesfile|excludesfile)$"], { timeoutMs: SNAPSHOT_MS }),
      ]);
      if (others.length > most) { this.crowded.set(dir, this.now() + CROWDED_MS); return "crowded"; }
      this.crowded.delete(dir);
      const head = headOut.code === 0 ? headOut.stdout.trim() : null;
      const settings = new Map(list(config.stdout).map(record => { const at = record.indexOf("\n"); return at < 0 ? [record, "true"] as const : [record.slice(0, at), record.slice(at + 1)] as const; }));
      const removed: string[] = [], changed = new Set<string>(), nested: string[] = [], fields = raw.split("\0");
      for (let i = 0; i + 1 < fields.length; i += 2) if (fields[i]!.endsWith(" D")) removed.push(fields[i + 1]!); else changed.add(fields[i + 1]!);
      for (const path of others) if (path.endsWith("/")) nested.push(path.slice(0, -1)); else changed.add(path);

      const opaque = await this.conversions(dir, env, changed, { autocrlf: settings.get("core.autocrlf"), files: [resolve(dir, attributes!), this.userFile(settings.get("core.attributesfile"), "attributes")] });
      const zero = "0".repeat(head?.length ?? 40), skip: Skip = {}, marks: [path: string, id: string][] = [], save: { path: string; mode: string }[] = [], perms: Record<string, number> = {};
      const mark = (path: string, why: RestoreWhy, seen: string) => { skip[path] = why; marks.push([path, createHash("sha256").update(`${why}\0${seen}`).digest("hex").slice(0, zero.length)]); };
      let total = 0;
      for (const path of changed) {
        const abs = join(dir, path);
        let stat;
        try { stat = lstatSync(abs); } catch { removed.push(path); continue; }
        const seen = `${stat.size}:${stat.mtimeMs}:${stat.ino}`;
        if (stat.isSymbolicLink()) mark(path, "link", readlinkSync(abs));
        else if (!stat.isFile()) { if (stat.isDirectory()) removed.push(path); else mark(path, "missing", seen); }
        else if (this.secret(abs) || /[\n\ufffd]/.test(path) || !readable(abs)) mark(path, "missing", seen);
        else if (stat.size > FILE_MAX || total + stat.size > TOTAL_MAX || save.length >= COUNT_MAX) mark(path, "large", seen);
        else {
          total += stat.size; save.push({ path, mode: stat.mode & 0o100 ? "100755" : "100644" });
          if (![0o644, 0o755].includes(stat.mode & 0o777)) perms[path] = stat.mode & 0o777;
        }
      }
      const lines: string[] = [...removed.map(path => `0 ${zero}\t${prefix}${path}\0`), ...[...opaque].map(([path, sha]) => `${MARK} ${sha}\t${prefix}${path}\0`), ...marks.map(([path, sha]) => `${MARK} ${sha}\t${prefix}${path}\0`)];
      for (let i = 0; i < save.length; i += STDIN_LINES) {
        const part = save.slice(i, i + STDIN_LINES), ids = (await this.must(dir, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: part.map(({ path }) => `${join(dir, path)}\n`).join("") })).trim().split("\n");
        if (ids.length !== part.length) return null;
        part.forEach(({ path, mode }, at) => lines.push(`${mode} ${ids[at]!}\t${prefix}${path}\0`));
      }
      if (lines.length) await this.must(dir, ["-c", "core.splitIndex=false", "update-index", "-z", "--add", "--index-info"], { env, input: lines.join("") });
      const tree = (await this.must(dir, ["write-tree", "--missing-ok"], { env })).trim();
      const rules = createHash("sha256");
      // 프로젝트가 저장소의 안쪽 폴더면 위쪽 폴더들의 .gitignore 도 이 폴더의 파일을 가린다.
      const above = prefix.split("/").filter(Boolean).map((_, i, parts) => join(top!, ...parts.slice(0, i), ".gitignore"));
      for (const file of [resolve(dir, exclude!), this.userFile(settings.get("core.excludesfile"), "ignore"), ...above]) { try { rules.update(readFileSync(file)); } catch { /* 없다 */ } rules.update("\0"); }
      return { tree, head, skip, nested, rules: rules.digest("hex").slice(0, 32), ...(Object.keys(perms).length ? { perms } : {}) };
    } catch (error) {
      if ((error as Error).message !== "git") console.warn(`[checkpoints] ${id}: 상태를 저장하지 못했습니다:`, (error as Error).message);
      return null;
    } finally { rmSync(copy, { force: true }); rmSync(`${copy}.lock`, { force: true }); }
  }

  private userFile(value: string | undefined, name: string): string {
    const env = this.git.env, home = env.HOME || homedir();
    return value ? value.replace(/^~(?=\/)/, home) : join(env.XDG_CONFIG_HOME || join(home, ".config"), "git", name);
  }

  /**
   * git 이 '안 바뀜'으로 보는 파일도 변환이 걸려 있으면 index 의 내용과 폴더의 내용이 다르다. 필터·인코딩·ident 가 걸린 것은 날것을 알 수 없으므로
   * 저장하지 않는 것으로 돌려주고(경로 → index 의 객체), 줄바꿈만 다른 것은 크기로 찾아 날것을 저장할 목록(changed)에 넣는다. 변환을 정한 곳이 없으면 보지 않는다.
   */
  private async conversions(dir: string, env: Record<string, string>, changed: Set<string>, from: { autocrlf?: string; files: string[] }): Promise<Map<string, string>> {
    const opaque = new Map<string, string>();
    if ((!from.autocrlf || /^(?:false|no|off|0)$/i.test(from.autocrlf)) && !from.files.some(file => existsSync(file))
      && !await this.must(dir, ["ls-files", "-c", "-o", "--exclude-standard", "-z", "--", ":(top,glob)**/.gitattributes"], { env })) return opaque;
    const special = new Set<string>(), entries: { path: string; sha: string; size: number }[] = [];
    await Promise.all([
      ...["filter", "working-tree-encoding", "ident"].map(name => this.must(dir, ["ls-files", "-z", "--", ".", `:(exclude,attr:!${name})`], { env, keep: path => { special.add(path); return false; } })),
      this.must(dir, ["ls-files", "-z", "--format=%(objectmode) %(objectname) %(objectsize) %(stage) %(path)"], { env, keep: record => {
        const match = /^100\d{3} ([0-9a-f]+) +(\d+) 0 ([\s\S]+)$/.exec(record);
        if (match) entries.push({ sha: match[1]!, size: Number(match[2]), path: match[3]! });
        return false;
      } }),
    ]);
    for (const [at, { path, sha, size }] of entries.entries()) {
      // 파일이 많아도 서버를 오래 붙들지 않는다.
      if (at % 2_000 === 1_999) await new Promise<void>(done => setImmediate(done));
      if (changed.has(path)) continue;
      if (special.has(path)) { opaque.set(path, sha); continue; }
      try { const stat = lstatSync(join(dir, path)); if (stat.isFile() && stat.size !== size) changed.add(path); } catch { /* 폴더에 두지 않는 파일(sparse) */ }
    }
    return opaque;
  }

  private secret(abs: string): boolean { return isSecretPath(abs, this.host.userHome ?? homedir(), this.host.secretRoots); }
  private async keepRef(dir: string, ref: string, tree: string): Promise<boolean> {
    const result = await this.git.run(dir, ["update-ref", ref, tree], { read: false });
    this.git.note("update-ref", result);
    return result.code === 0;
  }
  private async dropRefs(dir: string, refs: string[]): Promise<void> {
    for (let i = 0; i < refs.length; i += STDIN_LINES) this.git.note("update-ref -d", await this.git.run(dir, ["update-ref", "--stdin"], { read: false, timeoutMs: SNAPSHOT_MS, input: refs.slice(i, i + STDIN_LINES).map(ref => `delete ${ref}\n`).join("") }));
  }

  // ---- 안쪽: 누가 바꿨나 ----

  /** 이 저장소에 있는 객체의 크기(종류는 kind). */
  private async objects(dir: string, ids: Iterable<string>, kind: "blob" | "tree"): Promise<Map<string, number>> {
    const all = [...new Set(ids)], out = new Map<string, number>();
    for (let i = 0; i < all.length; i += STDIN_LINES) for (const line of (await this.must(dir, ["cat-file", "--batch-check"], { input: all.slice(i, i + STDIN_LINES).map(id => `${id}\n`).join("") })).split("\n")) {
      const [id, type, size] = line.split(" ");
      if (type === kind) out.set(id!, Number(size));
    }
    return out;
  }
  private blobSizes(dir: string, ids: Iterable<string>): Promise<Map<string, number>> { return this.objects(dir, ids, "blob"); }

  /** 이 폴더의 저장을 시간 차례로 늘어놓고 이웃끼리 견준다. 맨 뒤는 지금 상태다. 지금을 읽지 못하면 null. */
  private async timeline(cwd: string, last?: { at: number; snap: Snapshot }): Promise<Timeline | null> {
    this.settle();
    const at = last?.at ?? this.stamp(), now = last?.snap ?? await this.snapshot(cwd, `now-${randomUUID().slice(0, 8)}`);
    if (!now || typeof now === "string") return null;
    try {
      const where = (await this.must(cwd, ["rev-parse", "--show-prefix"])).split("\n")[0]!;
      let rows = this.store.db.query<Row, [string]>("SELECT * FROM turn_checkpoints WHERE cwd = ? ORDER BY started_at").all(cwd);
      const restores = this.store.db.query<RestoreRow, [string]>("SELECT * FROM restores WHERE cwd = ? AND state IN ('done','undone') ORDER BY created_at").all(cwd).map(row => ({ row, journal: parse<Journal>(row.files_json, { member: "", files: [] }) }));
      const trees = await this.objects(cwd, [...rows.flatMap(r => [r.pre_tree, r.post_tree]), ...restores.flatMap(({ row, journal }) => [row.safety_tree, journal.after ?? null])].filter((tree): tree is string => !!tree), "tree");
      const lost = rows.filter(r => r.state === "closed" && !(trees.has(r.pre_tree!) && trees.has(r.post_tree!)));
      if (lost.length) {
        // 저장소를 다시 받았거나 다른 Mac 으로 옮겨 ref 가 없다.
        this.store.transaction(() => { for (const r of lost) this.store.db.query("UPDATE turn_checkpoints SET state = 'expired' WHERE id = ?").run(r.id); });
        rows = rows.map(r => lost.includes(r) ? { ...r, state: "expired" as const } : r);
      }
      const points: Timeline["points"] = [], turns: Turn[] = [], skip = new Map<string, RestoreWhy>();
      const point = (when: number, tree: string | null) => { if (tree && trees.has(tree)) points.push({ at: when, tree }); };
      for (const r of rows) {
        point(r.started_at, r.pre_tree);
        if (r.ended_at !== null) point(r.ended_at, r.post_tree);
        turns.push({ member: r.member_id, from: r.started_at, to: r.ended_at ?? Infinity, whole: r.state === "closed" });
        const sides = parse<{ pre?: Side; post?: Side }>(r.skipped_json, {});
        for (const one of [sides.pre, sides.post]) for (const [path, why] of Object.entries(one?.skip ?? {})) skip.set(path, why);
      }
      for (const { row, journal } of restores) {
        point(row.created_at, row.safety_tree);
        if (journal.after && trees.has(journal.after)) { point(row.ended_at!, journal.after); turns.push({ member: journal.member, from: row.created_at, to: row.ended_at!, whole: true }); }
      }
      // 폴더가 겹치는 다른 프로젝트의 턴(작업본은 따로다). 저장한 내용은 달라도 언제 일했는지는 쓴다.
      for (const other of this.store.db.query<{ cwd: string }, [string]>("SELECT DISTINCT cwd FROM turn_checkpoints WHERE cwd != ?").all(cwd)) {
        const inner = isInside(other.cwd, cwd) ? other.cwd.slice(cwd.length) : isInside(cwd, other.cwd) ? cwd.slice(other.cwd.length) : null;
        if (inner === null || inner.split("/").includes(WORKTREES_DIR)) continue;
        for (const r of this.store.db.query<Row, [string]>("SELECT * FROM turn_checkpoints WHERE cwd = ?").all(other.cwd)) turns.push({ member: `${r.member_id}@${r.cwd}`, from: r.started_at, to: r.ended_at ?? Infinity, whole: false });
      }
      points.sort((a, b) => a.at - b.at);
      points.push({ at, tree: now.tree });
      for (const [path, why] of Object.entries(now.skip)) skip.set(path, why);
      const own = rows.filter(r => r.state === "closed"), pairs = [...points.slice(1).map((p, i) => [points[i]!.tree, p.tree] as const), ...own.map(r => [r.pre_tree!, r.post_tree!] as const)];
      const diffs = await this.diffs(cwd, pairs, where);
      return { points, diffs: diffs.slice(0, points.length - 1), own: new Map(own.map((r, i) => [r.id, diffs[points.length - 1 + i]!])), turns, skip, now, prefix: where, ignored: new Map() };
    } catch (error) { if ((error as Error).message !== "git") throw error; return null; }
  }

  private async diffs(cwd: string, pairs: (readonly [string, string])[], prefix: string): Promise<Diff[]> {
    const key = (a: string, b: string) => `${a} ${b}`, wanted = new Map<string, Diff>();
    for (const [a, b] of pairs) wanted.set(key(a, b), new Map());
    const input = [...wanted.keys()].filter(k => { const [a, b] = k.split(" "); return a !== b; });
    for (let i = 0; i < input.length; i += 100) {
      const text = await this.must(cwd, ["diff-tree", "--stdin", "-r", "-z", "--raw", "--no-abbrev", "--no-renames"], { input: input.slice(i, i + 100).map(k => `${k}\n`).join("") });
      let diff: Diff | undefined;
      const fields = text.split("\0");
      for (let at = 0; at < fields.length; at++) {
        let field = fields[at]!;
        for (let header = /^([0-9a-f]{40,64} [0-9a-f]{40,64})\n/.exec(field); header; header = /^([0-9a-f]{40,64} [0-9a-f]{40,64})\n/.exec(field)) { diff = wanted.get(header[1]!); field = field.slice(header[0].length); }
        const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) [A-Z]/.exec(field);
        if (!match) continue;
        const path = fields[++at]!;
        if (!diff || !path.startsWith(prefix)) continue;
        diff.set(path.slice(prefix.length), { old: match[1] === ABSENT ? null : { mode: match[1]!, sha: match[3]! }, now: match[2] === ABSENT ? null : { mode: match[2]!, sha: match[4]! } });
      }
    }
    return pairs.map(([a, b]) => wanted.get(key(a, b))!);
  }

  /**
   * 그 지시의 앞부터 지금까지 바뀐 파일 가운데 되돌릴 것과 그대로 둘 것. deep 이면 파일을 읽어 저장한 것과 글자까지 같은지도 본다.
   * 한 경로가 바뀐 모든 구간이 그 팀장의 턴 안이고 그때 다른 팀장이 일하지 않았을 때만 그 팀장의 것으로 본다.
   */
  private async judge(row: Row, line: Timeline, cache: Risky, deep = false): Promise<Verdict> {
    const start = line.points.findIndex(p => p.at === row.started_at), keep = new Map<string, RestoreWhy>(), found: { path: string; old: FileState | null; now: FileState | null }[] = [];
    if (start < 0) return { restore: [], keep: [] };
    const states = new Map<string, { old: FileState | null; now: FileState | null; why: RestoreWhy | null; mine: boolean }>();
    for (let i = start; i < line.diffs.length; i++) {
      if (!line.diffs[i]!.size) continue;
      const from = line.points[i]!.at, to = line.points[i + 1]!.at, open = line.turns.filter(t => t.from < to && t.to > from), mine = open.filter(t => t.member === row.member_id);
      const why: RestoreWhy | null = open.length > mine.length ? "together" : mine.some(t => t.whole && t.from <= from && t.to >= to) ? null : mine.length ? "missing" : "changed_later";
      for (const [path, { old, now }] of line.diffs[i]!) {
        const state = states.get(path);
        if (!state) states.set(path, { old, now, why, mine: mine.length > 0 });
        else { state.now = now; state.why ??= why; state.mine ||= mine.length > 0; }
      }
    }
    const others = await this.broughtIn(row, line.now.head, cache), sides = parse<{ pre?: Side }>(row.skipped_json, {}), folds = new Map<string, number>(), hidden = await this.hidden(row, line, sides.pre, states);
    for (const path of states.keys()) folds.set(fold(path), (folds.get(fold(path)) ?? 0) + 1);
    const crossed = new Set<string>();
    for (const path of states.keys()) for (const up of ancestors(path)) if (states.has(up)) { crossed.add(path); crossed.add(up); }
    for (const [path, { old, now, why, mine }] of states) {
      // 다른 팀장만 바꾼 파일과, 바뀌었다가 처음으로 돌아온 파일은 이 지시와 상관이 없다.
      if (!mine || same(old, now)) continue;
      const reason = why ?? (others(path) ? "together" : null)
        ?? (this.secret(join(row.cwd, path)) ? "missing" : null)
        ?? ([old?.mode, now?.mode].includes(LINK) ? "link" : null)
        ?? ([old?.mode, now?.mode].includes(MARK) ? line.skip.get(path) ?? "converted" : null)
        ?? (crossed.has(path) ? "folder" : null)
        // 대소문자만 다른 이름은 한 파일이다(이 Mac 의 기본 파일 시스템). 하나를 쓰고 하나를 지우면 둘 다 사라진다.
        ?? (folds.get(fold(path))! > 1 ? "missing" : null)
        ?? (!old && hidden(path) ? "missing" : null)
        ?? placeOf(row.cwd, path, now);
      if (reason) keep.set(path, reason); else found.push({ path, old, now });
    }
    const ignored = await this.ignored(row.cwd, line, found.filter(f => !f.old).map(f => f.path));
    const sizes = await this.blobSizes(row.cwd, found.flatMap(f => [f.old?.sha, f.now?.sha]).filter((sha): sha is string => !!sha)).catch(() => new Map<string, number>());
    const restore: FileSwap[] = [];
    for (const { path, old, now } of found) {
      const size = [old, now].map(state => state ? sizes.get(state.sha) : 0);
      if (size.includes(undefined) || (!old && ignored(path))) keep.set(path, "missing");
      else if (Math.max(...size as number[]) > FILE_MAX) keep.set(path, "large");
      else if (deep && now && !same(fileState(join(row.cwd, path), now.sha.length) ?? null, now)) keep.set(path, "changed_later");
      else restore.push({ path, from: now, to: old });
    }
    restore.sort((a, b) => a.path < b.path ? -1 : 1);
    return { restore, keep: [...keep].map(([path, why]) => ({ path, why })).sort((a, b) => a.path < b.path ? -1 : 1) };
  }

  /**
   * '지시가 새로 만든 파일'이 정말 새것인지 볼 수 없는 경우를 가린다. 그때 이미 있었지만 저장에 없던 파일(무시 규칙에 걸렸거나 안쪽 저장소에 있던 것)을
   * 새 파일로 알고 지우면 안 된다. 무시 규칙은 줄이 늘기만 했으면(부정 규칙 제외) 가려졌던 것이 드러나지 않는다.
   */
  private async hidden(row: Row, line: Timeline, pre: Side | undefined, states: Map<string, { old: FileState | null; now: FileState | null }>): Promise<(path: string) => boolean> {
    if (!pre || pre.rules !== line.now.rules) return () => true;
    const read = async (state: FileState | null) => {
      if (!state) return [];
      const text = state.mode.startsWith("100") ? await this.git.run(row.cwd, ["cat-file", "blob", state.sha], { env: READ_ENV }) : null;
      return text?.code === 0 ? text.stdout.split("\n").map(s => s.trimEnd()).filter(s => s && !s.startsWith("#")) : null;
    };
    for (const [path, { old, now }] of states) {
      if (basename(path) !== ".gitignore" || same(old, now)) continue;
      const [before, after] = await Promise.all([read(old), read(now)]);
      if (!before || !after) return () => true;
      let at = 0;
      for (const rule of after) if (rule === before[at]) at++; else if (rule.startsWith("!")) return () => true;
      if (at < before.length) return () => true;
    }
    return path => ancestors(path).some(up => pre.nested.includes(up));
  }

  /**
   * 무시 규칙에 걸리는데 저장에 있는 파일은 `git add -f` 로 들어온 것이다. 그 앞의 저장에는 무시된 파일을 담지 않으므로, 전부터 있던 것인지 그때 만든 것인지 알 수 없다.
   * 알아보지 못하면 모두 그런 것으로 본다.
   */
  private async ignored(cwd: string, line: Timeline, paths: string[]): Promise<(path: string) => boolean> {
    const ask = paths.filter(path => !line.ignored.has(path));
    for (let i = 0; i < ask.length; i += STDIN_LINES) {
      const part = ask.slice(i, i + STDIN_LINES);
      // 앞의 `./` 는 콜론으로 시작하는 이름을 git 이 경로 문법으로 읽지 않게 한다. 1 은 걸리는 것이 없다는 뜻이다.
      const out = await this.git.run(cwd, ["check-ignore", "--no-index", "-z", "--stdin"], { timeoutMs: SNAPSHOT_MS, env: READ_ENV, input: part.map(path => `./${path}\0`).join("") });
      if (out.code !== 0 && out.code !== 1) this.git.note("check-ignore", out);
      const hit = (out.code === 0 || out.code === 1) && !out.truncated ? new Set(out.stdout.split("\0")) : null;
      for (const path of part) line.ignored.set(path, !hit || hit.has(`./${path}`));
    }
    return path => line.ignored.get(path) ?? true;
  }

  /** 그 지시 뒤에 다른 팀장의 커밋을 합치면서 들어온 파일인가. 되돌리면 그 팀장의 일이 사라진다. 커밋을 읽지 못하면 모두 그런 것으로 본다. */
  private async broughtIn(row: Row, head: string | null, cache: Risky): Promise<(path: string) => boolean> {
    if (!row.pre_head || !head || row.pre_head === head) return () => false;
    const known = cache.get(row.pre_head);
    if (known) return known;
    const wt = row.worktree_id ? this.store.getWorktree(row.worktree_id) : null, out = new Set<string>();
    let answer = (path: string) => out.has(path);
    try {
      const fork = async (commit: string) => wt ? (await this.must(row.cwd, ["merge-base", commit, `refs/heads/${wt.baseRef}`])).trim().split("\n")[0]! : commit;
      // 작업본은 갈라진 자리가 앞으로 간 만큼이 남의 커밋이다. 프로젝트 폴더는 합치기 커밋과, 여기서 만들지 않고 앞으로만 옮겨 들어온 커밋(GitHub 에 맞추기, pull)이
      // 남의 것이다. 여기서 만들었는지는 이 폴더의 HEAD 기록(reflog)으로 안다. 기록이 없으면 남의 것으로 본다. 이 팀장의 것을 합친 커밋은 뺀다.
      // 작업본의 HEAD 기록에 있는 커밋도 이 팀장의 것이다(턴이 끝난 뒤 뒤 작업이 만들어, 저장하기 전에 반영한 커밋).
      const mine = new Set(this.store.db.query<{ head: string; note: string | null }, [string]>("SELECT post_head AS head, skipped_json AS note FROM turn_checkpoints WHERE member_id = ? AND post_head IS NOT NULL").all(row.member_id)
        .flatMap(r => [r.head, ...(parse<Note>(r.note, {}).heads ?? [])]));
      const [from, to] = [await fork(row.pre_head), await fork(head)], made = new Set<string>();
      if (from !== to) await this.must(row.cwd, ["log", "-g", "-z", "--format=%H %gs", "HEAD"], { keep: line => {
        const move = /^([0-9a-f]+) (.*)/.exec(line);
        if (move && MADE_HERE.test(move[2]!)) made.add(move[1]!);
        return false;
      } });
      let take = false;
      for (const field of (await this.must(row.cwd, ["log", "--first-parent", "-m", "--no-renames", "--name-only", "--relative", "-z", "--format=%x01%H %P%x01", `${from}..${to}`])).split("\0")) {
        const commit = /\u0001([0-9a-f ]*)\u0001\n?/.exec(field), path = commit ? field.slice(commit.index + commit[0].length) : field.replace(/^\n/, "");
        if (commit) { const [id, ...parents] = commit[1]!.trim().split(" "); take = parents.length > 1 ? !mine.has(parents[1]!) && !(wt && made.has(parents[1]!)) : !!wt || !made.has(id!); }
        if (path && take) out.add(path);
      }
    } catch (error) { if ((error as Error).message !== "git") throw error; answer = () => true; }
    cache.set(row.pre_head, answer);
    return answer;
  }

  /** 시트에 보일 되돌릴 파일. 상태와 줄 수는 그 지시가 바꾼 쪽에서 본다(added = 지시가 새로 만들어 지울 파일). */
  private async changeFiles(row: Row, line: Timeline, { restore }: Verdict): Promise<ChangeFile[]> {
    const counts = new Map<string, [string, string]>();
    const out: GitResult = await this.git.run(row.cwd, ["diff-tree", "-r", "-z", "--numstat", "--no-renames", row.pre_tree!, line.now.tree], { timeoutMs: SNAPSHOT_MS, env: READ_ENV });
    if (out.code === 0) for (const record of out.stdout.split("\0")) { const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record); if (match) counts.set(match[3]!, [match[1]!, match[2]!]); }
    return restore.map(({ path, from, to }) => {
      const [added, removed] = counts.get(line.prefix + path) ?? ["-", "-"], text = added !== "-";
      return { path, status: !to ? "added" : !from ? "deleted" : "modified", added: text ? Number(added) : null, removed: text ? Number(removed) : null,
        kind: isGeneratedPath(path) ? "generated" : fileKind(path, text), risks: [] };
    });
  }
}

/** 그 턴에 넣은 글에서 지시의 첫 줄을 뽑는다. 지시도 대표 글도 없으면 깨운 글의 첫 줄이다. */
export function turnLabel(deliveries: readonly Pick<Delivery, "kind" | "text" | "wake">[]): string {
  const work = deliveries.find(d => d.kind === "instruction") ?? deliveries.find(d => d.kind === "user_message") ?? deliveries.find(d => d.wake) ?? deliveries[0];
  if (!work) return "";
  const text = (work.kind === "instruction" ? /^할 일: (.*)$/m.exec(work.text)?.[1] : null) ?? work.text.replace(/^\[[^\]\n]*\]\s*/, "").split("\n").find(line => line.trim()) ?? "";
  const plain = [...text.replace(/^"|"$/g, "").trim()];
  return plain.length > 80 ? `${plain.slice(0, 80).join("")}…` : plain.join("");
}

/** 바꿀 자리가 안전한가: 위 폴더가 모두 진짜 폴더이고, 그 자리에 폴더나 링크가 없고, 있고 없음이 저장한 것과 같다. */
function placeOf(cwd: string, path: string, now: FileState | null): RestoreWhy | null {
  for (const up of ancestors(path)) {
    try { const stat = lstatSync(join(cwd, up)); if (stat.isSymbolicLink()) return "link"; if (!stat.isDirectory()) return "folder"; }
    catch { if (now) return "changed_later"; break; }
  }
  try {
    const stat = lstatSync(join(cwd, path));
    return stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "folder" : now && stat.isFile() ? null : "changed_later";
  } catch { return now ? "changed_later" : null; }
}
function side({ skip, nested, rules, perms }: Snapshot): Side { return { skip, nested, rules, ...(perms ? { perms } : {}) }; }
function readable(path: string): boolean { try { accessSync(path, constants.R_OK); return true; } catch { return false; } }
function keyOf(row: Row, { restore }: Verdict): string {
  return createHash("sha256").update(JSON.stringify([row.id, restore.map(({ path, from, to }) => [path, from?.mode, from?.sha, to?.mode, to?.sha])])).digest("hex").slice(0, 40);
}
