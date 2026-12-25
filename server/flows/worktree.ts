// 0.3.0 팀장별 작업본의 흐름(명세 ① W1·W2·W4·W5·W6·W12·W13). git 은 server/worktrees.ts 의 WorktreeGit 으로만 부른다.
//
// 세 가지 기준(§2): 켜짐(store.worktreeModeOn) · 쓰는 중(store.worktreeInUse) · 기록(그 팀장의 살아 있는 기록).
// 이 파일은 켜짐(만들기·켜기 검사·경고)과 기록(깨우기·정리)을 맡는다. 기록이 없는 세션에는 아무 일도 하지 않고 잠금도 잡지 않는다.
//
// 잠금 계약(§12-6): 여기의 바깥 진입점(setMode·create 를 감싼 addMember·ensureReady·sweep·judgeClosed·archive·beforeProjectDelete·recoverOnStartup·merge)만
// 프로젝트 잠금을 잡는다. removeWorktree·recoverRemoving·safeToRemove·applyPendingFf·archiveWorktree 는 잡힌 잠금 안에서만 부른다(assertLocked).
// ③ 반영(team_merge·mergeIntoBase·recoverMerge·fastForward)은 server/flows/worktree-merge.ts 에 있고 이 클래스가 겉면만 둔다.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { DiskFacts } from "../doctor.ts";
import type { QuoteSource } from "../delivery-text.ts";
import { ApiError, WORKTREE_OFF_TEXT, type Store, type WorktreeAuto } from "../store.ts";
import { baseTargets, clearableBuilds, holdsWork, landedAs, madeInBuilds, parkFiles, pruneLeftFiles, pruneMergedRefs, saveRef, unparkFiles, worthKeeping, type Landed } from "./worktree-land.ts";
import { clearHalf, leftoverOf, neverCheckedOut } from "./worktree-remake.ts";
import { listOf, mergesWithoutAsking, mergeWaiting, recheckBlocked, askMerge, fastForwardAfterMerge, mergeIntoBase, recoverMerge, teamMerge, type MergeAskInput, type MergeCtx, type MergeRun, type TeamMergeInput } from "./worktree-merge.ts";
import { mergeCardHandler } from "../cards/merge.ts";
import { mergeCardsOn } from "../project-flow.ts";
import { serverCards } from "../server-cards.ts";
import { worktreeOverlaps } from "../worktree-overlap.ts";
import { stopProgramsIn } from "../runs.ts";
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { langsParam, renderServerText, textRef, type ServerTextCode, type ServerTextParam, type ServerTextRef } from "../../shared/server-text.ts";
import type { Decision, Member, Project, ProjectDeleteWorktrees, WorktreeArchiveRefusal, WorktreeArchiveResult, WorktreeListItem, WorktreeListResult, WorktreeModeReq, WorktreeModeResult, WorktreeModeSetting, WorktreeOutputs, WorktreeRecord, WorktreeSetup, WorktreeState, WorktreeWarning } from "../../shared/types.ts";
import {
  BRANCH_PREFIX, BUILD_DIRS, LIVE_STATES, LOCK_WAIT, OUT_DIR, ProjectLocks, TRASH_DIR, WORKTREE_LINES, WORKTREE_MIN_FREE_BYTES, WORKTREE_WAKE_FREE_BYTES, WORKTREES_DIR, WT_TIMEOUTS,
  adminDir, worktreePresence, baseStatus, branchExists, branchState, busy, buildSize, changedIgnored, checkEligible, cloneTree, countFiles, ensureExcluded, ensureScratchExcluded, findBuildDirs, foreignEntries, gitFailureLine, headBranch, ignoredFingerprint,
  initializedSubmodules, inProgress, isAncestor, isInside, listGitWorktrees, lockOwner, lockReason, moveToTrash, outPath, porcelainPaths, purgeTrashEntry, realish, removeOutIfEmpty, revParse, startPoint, summary, trashEntries,
  unlinkQuiet, worktreePath, writesAllowed, wtError, type WorktreeGit, type WorktreeListEntry, type WorktreeSummary,
} from "../worktrees.ts";

const GiB = 1024 ** 3;
/** 잠든 팀장의 깨끗한 작업본을 치우는 나이(D10). */
export const SWEEP_IDLE_MS = 72 * 3_600_000;
/** 빌드 폴더 크기를 다시 재는 간격과 한 번에 재는 수(W12-2). */
const BUILD_MEASURE_MS = 6 * 3_600_000, BUILD_MEASURE_PER_TICK = 2;
/** 닫는 중(closing)이 이보다 오래 남으면 정리 단계가 마저 판정한다. */
const CLOSING_STALE_MS = 10 * 60_000;
/** 보관할 때 빼는 큰 미추적 파일. */
const ARCHIVE_LARGE_BYTES = 50 * 1024 * 1024;
/** kept 대표 할 일의 기록 키(api_recovery_state, 프로젝트 id → 할 일 id). */
const KEPT_TODO_KEY = "worktree_kept_todo";
/** 프로젝트마다 그 할 일로 이미 알린 남은 폴더의 기록 id. 옛 서버가 읽는 위 값과 따로 둔다. */
const KEPT_SEEN_KEY = "worktree_kept_seen";
/** 서버가 연 할 일의 '누가'(system-watch 의 디스크 할 일과 같은 값). */
const SYSTEM_WHO = "시스템";
/** 자격 확인(refreshEligibility)이 기다리는 상한(ms). 넘으면 앞의 값을 그대로 쓴다. */
const ELIGIBLE_MS = 5_000;
/** 첫 작업본을 만든 때를 적는 자리(api_recovery_state, 프로젝트 id → ms). 소식과 검사 설정 알림은 프로젝트마다 한 번이다. */
const FIRST_FOLDER_KEY = "worktree_first_folder";
/** 닫은 팀장의 남은 작업본(kept)을 다시 보고 오래된 merged ref 를 지우는 간격. */
const DAILY_MS = 24 * 3_600_000;
/** 치우지 못한 폴더를 정리 단계가 다시 해 보는 첫 간격. 실패할 때마다 두 배, 하루까지. */
const REMOVE_RETRY_MS = 10 * 60_000;
/** 반영 일지 다시 보기가 잠금을 기다리는 상한(ms). 넘으면 다음 틱에 한다. */
const MERGE_RECHECK_LOCK_WAIT_MS = 1_000;
/** 잠금 파일 → 설치 명령(준비 메모에만 싣는다. 서버는 돌리지 않는다, D6). */
const LOCK_FILES: [string, string][] = [["pnpm-lock.yaml", "pnpm install --frozen-lockfile"], ["package-lock.json", "npm ci"], ["bun.lock", "bun install"], ["bun.lockb", "bun install"], ["yarn.lock", "yarn install --frozen-lockfile"]];

/** Orchestrator 가 넘기는 것. 이 파일은 실행기·전달 펌프를 직접 만지지 않는다. */
export interface WorktreeHost {
  store: Store;
  home: string;
  git: WorktreeGit;
  env: NodeJS.ProcessEnv;
  /** Claude 설정 파일(경고 7). CLAUDE_CONFIG_DIR 이 있으면 그 안의 .claude.json, 없으면 ~/.claude.json. */
  claudeConfigPath: string;
  disk(path: string): DiskFacts | null;
  closed(): boolean;
  /** 띄우는 중·다시 여는 중·펌프 중·닫는 중·worktreeHold·끝나지 않은 생명주기·턴 중 하나라도 있다. */
  sessionBusy(memberId: string): boolean;
  /** 그 팀장의 깨우는 전달이 줄에 있다. */
  wakeQueued(memberId: string): boolean;
  /** Runtime.worktreeHold(정리·펌프가 보고 건너뛴다). */
  setHold(memberId: string, on: boolean): void;
  /** 그 팀장의 다음 전달 앞에 시스템 줄 하나(깨우지 않는다). */
  enqueueSystem(memberId: string, ref: ServerTextRef): void;
  /**
   * 총괄(PM)에게 깨우지 않는 시스템 알림 하나. 총괄이 없으면 아무것도 하지 않는다.
   * news 면 비서 모드에서 그 글을 팀 소식(대표·비서가 보는 칸)에도 남긴다(§12-7: 닫은 팀장의 작업본을 남겼다는 알림).
   */
  notifyLead(projectId: string, ref: ServerTextRef, options?: { news?: boolean }): void;
  /** 0.4.0: 비서 모드면 팀 소식 한 줄(총괄에게는 보내지 않는다). */
  news?(projectId: string, ref: ServerTextRef): void;
  /** 0.4.0: 폴더를 붙인 팀장의 명령 막기 설정을 그 자리에서 그 폴더의 것으로 바꾼다(훅은 부를 때마다 읽는다). */
  regard?(memberId: string): void;
  /** 팀장 활동 줄. */
  activity(memberId: string, ref: ServerTextRef): void;
  /** ③ 반영(W11)의 근거: 대표 원문을 이 프로젝트의 대표 글에서 찾는다(MemberFlows.findQuoteSource). 없으면 원문은 늘 확인되지 않은 것으로 본다. */
  findQuoteSource?(projectId: string, quote: string): QuoteSource | null;
  /** 완료 보고 직후 부른 team_merge 가 그 팀장의 턴 끝을 잠금 밖에서 기다리는 가장 긴 시간(ms). 없으면 MERGE_TURN_WAIT_MS(12초). 시험이 줄인다. */
  mergeTurnWaitMs?: number;
  /** 그 팀장의 W9 턴 끝 점검(onWorktreeTurnEnd)이 아직 돈다. 완료 보고 직후의 team_merge 가 이것까지 끝나기를 잠금 밖에서 기다린다. 없으면 보지 않는다. */
  turnEndRunning?(memberId: string): boolean;
  /** 0.4.0(S5): 총괄(PM)을 깨우는 시스템 글 하나(반영 카드의 결과). 총괄이 없으면 아무것도 하지 않는다. */
  wakeLead?(projectId: string, text: string): void;
  /** 0.4.0(S5): 총괄이 도구로 결재를 올렸다. ask 도구로 올린 것과 같이 대화와 그 턴에 적고 대표에게 알린다. */
  asked?(lead: Member, decision: Decision): void;
  now?(): number;
  log?(line: string): void;
}

/** 만들기(W4 1~6)의 결과. 트랜잭션이 행을 적는다. */
export interface CreatedWorktree { id: string; dir: string; path: string; branch: string; baseRef: string; baseSha: string; setup: WorktreeSetup }
/** safeToRemove 의 판정. reasons 가 비면 안전하다. */
export interface SafeJudgement { safe: boolean; reasons: string[]; ahead: number | null; dirty: number | null; ignored: string[]; nested: string[];
  /** 0.4.0: 잃을 것은 아니지만 치우기 전에 산출물 자리로 옮겨 둘 무시 파일. */
  park: string[] }
export interface RemoveOutcome { removed: boolean; state: WorktreeState; reason?: string; judge?: SafeJudgement; outLeft: number }

/** 보관 거절(409 worktree_ignored_changes): 지워질 파일 이름을 몸에 함께 싣는다(http.ts 가 칸으로 펼친다). */
export class WorktreeArchiveRefused extends ApiError {
  constructor(readonly detail: WorktreeArchiveRefusal) {
    super(409, ERROR_CODES.worktree_ignored_changes.ko, "worktree_ignored_changes");
  }
}

/** 폴더 수의 선에 걸렸다(worktree_limit). why 는 어느 선이고 무엇이 찼는지를 적은 글이다. */
class NoRoomError extends ApiError { constructor(readonly why: ServerTextRef) { super(409, ERROR_CODES.worktree_limit.ko, "worktree_limit"); } }

/** 폴더를 주지 못한 까닭을 두 언어 글자 값으로. 만들다 실패한 것은 git 이 말한 까닭 한 줄을 덧붙인다. */
export function offReason(error: unknown, known?: string): ServerTextParam {
  const code: string = known ?? (error instanceof ApiError ? error.code : "worktree_create_failed"), ref = !known && error instanceof NoRoomError ? error.why : textRef(WORKTREE_OFF_TEXT[code as ErrorCode] ?? "worktree.off.create_failed");
  const why = code === "worktree_create_failed" && error instanceof ApiError ? /\((.+)\)$/.exec(error.message)?.[1] : undefined;
  const say = (lang: "ko" | "en") => (renderServerText(ref, lang) ?? "") + (why ? ` (${why})` : "");
  return langsParam(say("ko"), say("en"));
}

export function newWorktreeId(): string { return `wt_${randomBytes(9).toString("base64url")}`; }

export class WorktreeFlows {
  readonly locks = new ProjectLocks();
  private readonly store: Store;
  /** git 실행기(②·③ 도 이것으로 부른다: git 은 늘 server/worktrees.ts 한 곳). */
  readonly git: WorktreeGit;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private lastSweep = 0;
  private readonly writesSkippedLogged = new Set<string>();
  /** 기록 id → 무시 파일에 막힌 맞추기(ff)를 그 팀장에게 알린 열쇠(본판 sha + 파일). 같은 막힘은 되풀이해 알리지 않는다. */
  private readonly ffBlockedNoted = new Map<string, string>();
  /** 기록 id → 마지막 맞추기(ff)를 막은 무시 파일(반영 응답이 막힌 까닭과 수를 싣는다). 맞추면 지운다. */
  private readonly ffBlockedFiles = new Map<string, string[]>();
  /** 비우는 중인 휴지 자리 항목(.worktrees/.trash/…). */
  private readonly purging = new Set<string>();
  /** 반영 일지 다시 보기(recheckMerges)가 도는 중. */
  private mergeRecheckRunning = false;
  /**
   * '반영 기다림'(12-21 실측): 작업본 팀장 id → 그 팀장이 일하는 중이라 team_merge 가 merge_member_working 으로 거절된 총괄·PM id.
   * 그 팀장의 턴 끝(W9 onWorktreeTurnEnd)이 한 번 깨우고 지운다. 반영되거나 팀장이 닫히면 지운다. 메모리에만 둔다(서버를 다시 켜면 잃어도 된다).
   */
  private readonly mergeWaiters = new Map<string, Set<string>>();
  /**
   * 다시 볼 반영 일지가 있을 수 있다(recoverMerge 가 일지를 남겼다). 기동 뒤 첫 틱은 한 번 본다. 이 서버 안의 반영은 잠금 안에서 일지를 지우므로
   * 이 표시가 없으면 틱마다 모든 기록(지문 JSON 포함)을 읽지 않는다.
   */
  private mergeJournalsPending = true;
  /** 폴더를 다시 만들지 못해 이번에는 프로젝트 폴더에서 연 팀장(폴더를 붙여 받은 이만). 막기와 지침도 공용으로 싣는다. */
  private readonly wokeShared = new Set<string>();
  /** 합치지 않은 작업본이 쌓였다고 총괄에게 알린 프로젝트. 무른 선 아래로 내려오면 지운다. */
  private readonly piledUp = new Set<string>();
  private lastDaily = 0;

  constructor(private readonly host: WorktreeHost) {
    this.store = host.store;
    this.git = host.git;
    this.now = host.now ?? Date.now;
    this.log = host.log ?? (line => console.warn(line));
    this.store.worktreeShared = memberId => this.sharedFor(memberId);
    this.store.worktreeMergesAlone = projectId => mergesWithoutAsking(this.store, projectId);
    serverCards(this.store).register(mergeCardHandler(this.mergeCtx()));
  }

  /** §12-2: 이 서버가 저장소에 써도 되는가(라이브 홈, 또는 IAMCEO_WORKTREE_WRITES=1). */
  writesAllowed(): boolean { return writesAllowed(this.host.home, this.host.env); }

  /** 0.3.1(재실측 문제 16): .iamceo/ 무시 줄을 이미 확인한(또는 확인 중인) 프로젝트 폴더. 서버가 뜬 동안 한 번만 본다. */
  private readonly scratchChecked = new Map<string, Promise<boolean>>();

  /**
   * 0.3.1(재실측 문제 16): 비서 모드나 작업본을 켠 프로젝트의 저장소가 팀장의 작업 자리(.iamceo/: 캡처·임시 브라우저 프로필·되돌린 결과물)를 무시하게 한다
   * (`<공용 .git>/info/exclude` 에 `.iamceo/` 한 줄, 사용자 .gitignore 는 건드리지 않는다). 둘 다 꺼진 프로젝트·쓰기 서버가 아닌 서버(라이브 DB 사본 시험 서버)는
   * 하지 않는다. 프로젝트 폴더마다 서버가 뜬 동안 한 번(실패하면 다음에 다시). 던지지 않는다.
   */
  ensureScratchExcluded(project: Pick<Project, "id" | "cwd">): Promise<boolean> {
    if (!(this.store.secretaryModeOn(project.id) || this.store.worktreeModeOn(project.id)) || !this.writesAllowed() || !project.cwd) return Promise.resolve(false);
    const known = this.scratchChecked.get(project.cwd);
    if (known) return known;
    const task = ensureScratchExcluded(this.git, project.cwd).catch(() => false).then(ok => {
      if (!ok) this.scratchChecked.delete(project.cwd);
      return ok;
    });
    this.scratchChecked.set(project.cwd, task);
    return task;
  }

  withLock<T>(projectId: string, waitMs: number, fn: () => Promise<T>): Promise<T> { return this.locks.with(projectId, waitMs, fn); }
  /** 명세 이름(W3 withProjectLock). withLock 과 같다. */
  withProjectLock<T>(projectId: string, waitMs: number, fn: () => Promise<T>): Promise<T> { return this.locks.with(projectId, waitMs, fn); }

  /** §12-6: 이 함수들은 부르는 쪽이 잠금을 잡았다고 가정한다. */
  assertLocked(projectId: string): void {
    if (!this.locks.isHeld(projectId)) throw new Error(`worktree lock not held: ${projectId}`);
  }

  private requireWrites(): void {
    if (!this.writesAllowed()) throw wtError(409, "worktree_writes_disabled");
  }

  /** 배경 일(기동 점검·정리)이 쓰기 꺼진 서버에서 건너뛰었다는 서버 기록 한 줄(프로젝트마다 한 번). */
  private skipWrites(projectId: string, what: string): boolean {
    if (this.writesAllowed()) return false;
    if (!this.writesSkippedLogged.has(`${projectId}:${what}`)) {
      this.writesSkippedLogged.add(`${projectId}:${what}`);
      this.log(`[worktree] ${projectId}: this server is not the writing server; skipped ${what}`);
    }
    return true;
  }

  // ---- 자격(0.4.0) ----

  /**
   * 이 저장소에서 팀장마다 작업본을 나눌 수 있는지 보고 적는다(store.worktreeModeOn 이 읽는다). 저장소에는 쓰지 않는다. 던지지 않는다.
   * 한때의 상태(떨어진 HEAD, 시간 초과, 폴더가 잠깐 안 보임)로는 이미 되는 프로젝트의 자격과 기준 브랜치를 떼지 않는다: 바뀌면 그 프로젝트의 모든 세션이 다시 열린다.
   */
  async refreshEligibility(projectId: string, options: { moved?: boolean } = {}): Promise<WorktreeAuto | null> {
    // 폴더를 옮긴 프로젝트의 앞 값은 다른 저장소의 것이다.
    const project = this.store.getProject(projectId), before = options.moved ? null : this.store.getWorktreeAuto(projectId);
    if (!project || project.isHq || !project.cwd || !this.writesAllowed()) return before;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(done => { timer = setTimeout(() => done(null), ELIGIBLE_MS); });
    const seen = await Promise.race([checkEligible(this.git, project.cwd).catch(() => null), late]).finally(() => clearTimeout(timer));
    if (this.host.closed() || !this.store.getProject(projectId)) return before;
    if (options.moved && (!seen || !seen.ok && seen.passing)) { this.store.setWorktreeAuto(projectId, { ok: false, code: seen && !seen.ok ? seen.code : "worktree_git_unavailable", base: "", at: this.now() }); return this.store.getWorktreeAuto(projectId); }
    if (!seen) return before;
    if (!seen.ok && seen.passing && (before?.ok || !["worktree_base_detached", "worktree_git_unavailable"].includes(seen.code))) return before;
    this.store.setWorktreeAuto(projectId, seen.ok ? { ok: true, code: null, base: seen.base, at: this.now() } : { ok: false, code: seen.code, base: before?.base ?? "", at: this.now() });
    if (seen.ok) await this.followRenamedBase(project, seen.base).catch(() => {});
    return this.store.getWorktreeAuto(projectId);
  }
  /** 서버 기동: 보관하지 않은 프로젝트를 한꺼번에 본다(프로젝트마다 5초까지). */
  async refreshAll(): Promise<void> {
    if (this.writesAllowed()) await Promise.all(this.store.listProjects().filter(p => !p.archived).map(p => this.refreshEligibility(p.id)));
  }

  /** 기준 브랜치의 이름이 바뀌었으면(main → master) 기록이 새 이름을 따라간다: 옛 이름이 없고, 그 작업본이 갈라진 커밋이 지금 브랜치(나 그 원격) 안에 있을 때만. */
  private async followRenamedBase(project: Project, base: string): Promise<void> {
    for (const wt of this.store.listWorktrees(project.id, LIVE_STATES)) {
      if (wt.baseRef === base || !wt.baseSha || await branchExists(this.git, project.cwd, wt.baseRef)) continue;
      if (await this.forkedIn(project, wt, base) && this.store.patchWorktree(wt.id, { baseRef: base })) this.log(`[worktree] ${wt.id}: base branch ${wt.baseRef} is gone; now ${base}`);
    }
  }
  /** 본판이 다른 브랜치에 섰을 때 그 브랜치를 새 기준으로 삼아도 되는가: 기준 브랜치가 그 안에 다 들어 있다(기준이 사라졌으면 갈라진 커밋이). 읽기만 한다: 기록은 합친 뒤에 옮긴다. */
  async followsCheckout(project: Project, wt: WorktreeRecord, stands: string): Promise<boolean> {
    if (!await branchExists(this.git, project.cwd, wt.baseRef)) return !!wt.baseSha && this.forkedIn(project, wt, stands);
    return await isAncestor(this.git, project.cwd, `refs/heads/${wt.baseRef}`, `refs/heads/${stands}`) === true;
  }
  /** 갈라진 커밋이 그 브랜치나 그 원격에 들어 있는가. */
  private async forkedIn(project: Project, wt: WorktreeRecord, base: string): Promise<boolean> {
    for (const target of await baseTargets(this.git, project.cwd, base)) if (await isAncestor(this.git, project.cwd, wt.baseSha, target)) return true;
    return false;
  }

  // ---- W1 설정 ----

  /**
   * PUT /api/projects/:id/worktrees(옛 앱의 스위치). 0.4.0 부터 켜고 끄지 않는다: pmMayMerge 만 저장하고 실제 값을 돌려준다. 오류로 답하면 옛 앱은 같은 창의
   * 다른 설정도 저장하지 못한다. 켜려는 프로젝트가 자격이 안 되면 까닭을 warnings 에 싣는다. 쓰기 서버가 아니면 지금처럼 거절한다(worktree_writes_disabled).
   */
  async setMode(projectId: string, req: WorktreeModeReq): Promise<WorktreeModeResult> {
    const project = this.store.requireProject(projectId);
    this.requireWrites();
    if (project.isHq || this.store.listMembers(projectId).some(m => m.kind === "root")) throw wtError(400, "worktree_hq_unsupported");
    await this.refreshEligibility(projectId);
    // 끄려는 요청(enabled: false)에 딸려 온 '자동 반영'은 허락이 아니다: 옛 앱은 끌 때도 앞의 값을 그대로 실어 보낸다. 통째로 끄려던 것이므로 묻지 않고 합치는 것도 함께 끈다.
    const may = req.enabled && req.pmMayMerge === true;
    if (may !== this.store.getWorktreeMode(projectId).pmMayMerge && (!req.enabled || req.pmMayMerge !== undefined)) this.store.setWorktreePmMayMerge(projectId, may);
    const fresh = this.store.requireProject(projectId), mode = this.store.getWorktreeMode(projectId), off = fresh.worktreesOff;
    return { mode, project: fresh, warnings: req.enabled && !mode.enabled && off ? [off] : [] };
  }

  // ---- W5 준비 ----

  /** 복사 대상(무시된 파일만)과 복제할 node_modules. */
  async copyTargets(cwd: string, timeoutMs: number): Promise<{ copy: string[]; nodeModules: string[] }> {
    let copy: string[] = [];
    if (existsSync(join(cwd, ".worktreeinclude"))) {
      const listed = await this.git.run(cwd, ["ls-files", "--others", "--ignored", "--exclude-from=.worktreeinclude", "--directory", "--no-empty-directory", "-z"], { timeoutMs });
      if (listed.code !== 0) throw new Error("ls-files");
      const candidates = listed.stdout.split("\0").filter(Boolean).filter(rel => !isUnder(rel, WORKTREES_DIR) && !isUnder(rel, ".git"));
      if (candidates.length) {
        const checked = await this.git.run(cwd, ["check-ignore", "--stdin", "-z"], { timeoutMs, input: `${candidates.map(c => c.replace(/\/$/, "")).join("\0")}\0` });
        const ignored = new Set(checked.stdout.split("\0").filter(Boolean));
        copy = candidates.filter(c => ignored.has(c.replace(/\/$/, "")));
      }
    } else {
      const listed = await this.git.run(cwd, ["ls-files", "-o", "-i", "--exclude-standard", "-z", "--", ":(glob)**/.env", ":(glob)**/.env.*", ":(exclude,glob)**/node_modules/**", `:(exclude)${WORKTREES_DIR}`], { timeoutMs });
      if (listed.code !== 0) throw new Error("ls-files");
      copy = listed.stdout.split("\0").filter(Boolean).filter(rel => !/\.(example|sample|template)$/.test(rel) && !isUnder(rel, WORKTREES_DIR));
    }
    const dirs = await this.git.run(cwd, ["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"], { timeoutMs });
    const nodeModules = dirs.code === 0 ? dirs.stdout.split("\0").filter(rel => /(^|\/)node_modules\/$/.test(rel) && rel.split("/").filter(Boolean).length <= 4 && !isUnder(rel, WORKTREES_DIR)) : [];
    return { copy, nodeModules };
  }

  /**
   * 실행 준비(W5): 무시된 .env 류(또는 .worktreeinclude 패턴) 복사, 잠금 파일이 같은 node_modules 의 APFS 복제. 설치 명령은 돌리지 않는다.
   * 상한을 넘거나 실패해도 지문은 적는다(못 적으면 null → 자동으로 지우지 않는다).
   */
  async prepare(cwd: string, wtPath: string, timeoutMs: number): Promise<WorktreeSetup> {
    const started = this.now();
    const left = () => started + timeoutMs - this.now();
    const copied: string[] = [], cloned: string[] = [];
    let skipped = 0, timedOut = false, install: string | null = null, cloneMs = 0;
    try {
      const targets = await this.copyTargets(cwd, Math.max(1_000, Math.min(WT_TIMEOUTS.read, left())));
      for (const raw of targets.copy) {
        if (left() <= 0) { timedOut = true; break; }
        const rel = raw.replace(/\/$/, ""), src = join(cwd, rel), dst = join(wtPath, rel);
        if (existsSync(dst)) continue;
        let st: ReturnType<typeof lstatSync>;
        try { st = lstatSync(src); } catch { skipped++; continue; }
        if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) { skipped++; continue; }
        if (st.isFile() && st.size > 10 * 1024 * 1024) { skipped++; continue; }
        if (st.isDirectory() && dirBytes(src, 500 * 1024 * 1024) > 500 * 1024 * 1024) { skipped++; continue; }
        if (await cloneTree(this.git, src, dst, left())) copied.push(rel); else skipped++;
      }
      for (const raw of targets.nodeModules) {
        if (left() <= 0) { timedOut = true; break; }
        const rel = raw.replace(/\/$/, ""), src = join(cwd, rel), dst = join(wtPath, rel);
        if (existsSync(dst) || !existsSync(dirname(dst))) continue;
        const lock = sameLockFile(cwd, wtPath, dirname(rel));
        if (!lock.same) { install ??= lock.command; continue; }
        const t0 = this.now();
        if (await cloneTree(this.git, src, dst, left())) { cloned.push(rel); cloneMs += this.now() - t0; } else skipped++;
      }
    } catch (error) { this.log(`[worktree] prepare: ${(error as Error).message}`); }
    const fingerprint = await ignoredFingerprint(this.git, wtPath, WT_TIMEOUTS.read).catch(() => null);
    const trackedClaudeMd = await this.tracksClaudeMd(wtPath);
    const notes: ServerTextRef[] = [];
    if (copied.length) notes.push(textRef("worktree.setup_copied", { count: String(copied.length) }));
    if (cloned.length) notes.push(textRef("worktree.setup_cloned", { count: String(cloned.length), seconds: (cloneMs / 1000).toFixed(1) }));
    if (install) notes.push(textRef("worktree.setup_install", { command: install }));
    if (skipped) notes.push(textRef("worktree.setup_skipped", { count: String(skipped) }));
    if (timedOut) notes.push(textRef("worktree.setup_timeout"));
    if (!notes.length) notes.push(textRef("worktree.setup_none"));
    const note = notes.map(ref => this.store.renderText(ref)).join(", ");
    return { copied, cloned, fingerprint, trackedClaudeMd, note, ms: this.now() - started };
  }

  private async tracksClaudeMd(wtPath: string): Promise<boolean> { return (await this.git.run(wtPath, ["ls-files", "--error-unmatch", "--", "CLAUDE.md"], { timeoutMs: WT_TIMEOUTS.quick })).code === 0; }
  /** 폴더를 붙여 받은 팀장의 세션이 이제 그 폴더에서 열린다: 본판 CLAUDE.md 를 두 번 싣지 않게 적어 둔 값을 실제 값으로 되돌린다. */
  async noteMovedIn(memberId: string): Promise<void> {
    const wt = this.store.getWorktreeForMember(memberId);
    if (wt?.setup && !wt.setup.trackedClaudeMd && await this.tracksClaudeMd(wt.path)) this.store.patchWorktree(wt.id, { setup: { ...wt.setup, trackedClaudeMd: true } });
  }

  // ---- W4 만들기 ----

  /** 디스크에 폴더가 있는 기록. 저절로 치운 것(removed)은 자리를 차지하지 않는다. */
  private onDisk(projectId?: string): WorktreeRecord[] {
    return this.store.listAllWorktrees(LIVE_STATES).filter(r => (!projectId || r.projectId === projectId) && existsSync(r.path));
  }

  /**
   * 0.4.0: 새 폴더의 자리. 무른 선이나 디스크 하한에 걸리면 이 프로젝트의 오래 쉰 깨끗한 폴더부터 치운다. 단단한 선(프로젝트마다·이 Mac 전체)이나 디스크에 그래도 걸리면
   * 던진다(부르는 쪽은 공용 폴더로 비킨다). 반영하지 않은 일은 지우지 않는다. 잠금 안에서.
   */
  private async makeRoom(project: Project, self: string | null, minFree: number): Promise<void> {
    this.assertLocked(project.id);
    const short = () => { const disk = this.host.disk(project.cwd); return disk && disk.freeBytes < minFree ? disk.freeBytes : null; };
    const full = () => this.onDisk().length >= WORKTREE_LINES.total, crowded = () => this.onDisk(project.id).length >= WORKTREE_LINES.soft || full();
    const restingIn = (all: WorktreeRecord[]) => all.filter(r => r.id !== self && existsSync(r.path)).map(wt => ({ wt, member: wt.memberId ? this.store.getMember(wt.memberId) : null }))
      .filter((row): row is { wt: WorktreeRecord; member: Member } => !!row.member && this.resting(row.member)).sort((a, b) => lastActive(a.wt, a.member) - lastActive(b.wt, b.member));
    const clear = async ({ wt, member }: { wt: WorktreeRecord; member: Member }) => {
      if ((await this.removeWorktree(wt, "safe")).removed) this.host.activity(member.id, textRef("worktree.swept", { dir: wt.dir }));
      if (short() !== null) await this.trashSettled(10_000);
    };
    for (const row of crowded() || short() !== null ? restingIn(this.store.listWorktrees(project.id, ["active"])) : []) {
      if (!crowded() && short() === null) break;
      await clear(row);
    }
    // 이 Mac 전체의 자리나 디스크가 모자라면 다른 프로젝트의 쉬는 깨끗한 폴더도 치운다. 그 프로젝트의 잠금은 비어 있을 때만 잡는다: 기다리면 서로 기다릴 수 있다.
    for (const row of full() || short() !== null ? restingIn(this.store.listAllWorktrees(["active"]).filter(r => r.projectId !== project.id)) : []) {
      if (!full() && short() === null) break;
      await this.locks.tryWith(row.wt.projectId, async () => {
        const wt = this.store.getWorktree(row.wt.id), member = this.store.getMember(row.member.id);
        if (wt?.state === "active" && member && this.resting(member)) await clear({ wt, member });
      });
    }
    // 적어 둔 앞섬은 턴이 끝나야 고쳐진다. 총괄에게 알리거나 까닭을 가를 때만 지금 것을 잰다.
    const here = this.onDisk(project.id), free = short(), seen = here.length < WORKTREE_LINES.soft ? [] : await Promise.all(here.map(async wt => { const sum = await this.summaryOf(wt); return sum ? { ...wt, lastAhead: sum.ahead, lastDirty: sum.dirty } : wt; }));
    const left = seen.filter(r => r.state === "kept" || mergeWaiting(r) || (r.lastDirty ?? 0) > 0);
    if (here.length < WORKTREE_LINES.soft) this.piledUp.delete(project.id);
    else if (left.length && !this.piledUp.has(project.id)) { this.piledUp.add(project.id); this.host.notifyLead(project.id, textRef("worktree.piled_up", { count: String(left.length), list: langsParam(listOf(this.store, left, "ko"), listOf(this.store, left, "en")) })); }
    if (here.length >= WORKTREE_LINES.project) throw new NoRoomError(left.length ? textRef("worktree.off.limit") : textRef("worktree.off.full", { count: String(here.length) }));
    if (full()) throw new NoRoomError(textRef("worktree.off.limit_total", { count: String(this.onDisk().length) }));
    if (free !== null) throw new ApiError(409, `${ERROR_CODES.worktree_low_disk.ko} (${gbText(free)})`, "worktree_low_disk");
  }
  /** 잠들었고 띄우거나 깨울 일도 없는 팀장. */
  private resting(member: Member): boolean { return member.status === "asleep" && !this.host.sessionBusy(member.id) && !this.host.wakeQueued(member.id); }

  /** 비상용 IAMCEO_WORKTREES=0: 새로 만드는 것만 멈춘다. 이미 있는 폴더의 반영과 정리는 그대로 된다. */
  private paused(): boolean { return this.host.env.IAMCEO_WORKTREES === "0"; }

  /**
   * 작업본을 만든다(W4 1~6: 자리 → 기준 브랜치와 시작점 → dir → exclude → worktree add --lock → 산출물 폴더 → 준비). 잠금 안에서 부른다.
   * 기준 브랜치는 지금 본판이 선 브랜치다. 행은 부르는 쪽 트랜잭션이 적는다(실패하면 rollbackCreate).
   */
  async create(project: Project, input: { id: string; handle: string }): Promise<CreatedWorktree> {
    this.assertLocked(project.id);
    if (!(await this.git.gitReady())) throw wtError(503, "worktree_git_unavailable");
    this.requireWrites();
    if (this.paused()) throw wtError(409, "worktree_writes_disabled");
    await this.makeRoom(project, null, WORKTREE_MIN_FREE_BYTES);
    const live = this.store.listWorktrees(project.id, LIVE_STATES);
    const commonDir = join(project.cwd, ".git");
    const stands = await this.git.run(project.cwd, ["symbolic-ref", "-q", "--short", "HEAD"], { timeoutMs: WT_TIMEOUTS.read }), baseRef = stands.code === 0 ? stands.stdout.trim() : "";
    if (!baseRef || baseRef.startsWith(BRANCH_PREFIX)) throw wtError(409, "worktree_base_detached");
    const start = await startPoint(this.git, project.cwd, baseRef);
    if (!start) throw wtError(409, "worktree_create_failed");
    const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.other) ?? [];
    const dir = await this.pickDir(project, input.handle, live, entries);
    if (!(await ensureExcluded(this.git, project.cwd, commonDir, dir))) throw wtError(500, "worktree_create_failed");
    const path = worktreePath(project.cwd, dir), branch = `${BRANCH_PREFIX}${dir}`;
    const added = await this.git.run(project.cwd, ["worktree", "add", "--lock", "--reason", lockReason(input.id), "--no-track", "-b", branch, path, start.ref], { read: false, timeoutMs: WT_TIMEOUTS.add });
    if (added.code !== 0) {
      this.git.note("worktree add", added);
      await this.rollbackCreate(project, { path, dir, branch, baseSha: start.sha });
      // 0.3.5: LFS 명령 없음·훅 실패·'iamceo' 브랜치가 이미 있음이 모두 같은 글이라 무엇을 고칠지 알 수 없었다. git 이 말한 까닭 한 줄을 붙인다.
      throw new ApiError(500, `${ERROR_CODES.worktree_create_failed.ko} (${gitFailureLine(added)})`, "worktree_create_failed");
    }
    try { mkdirSync(outPath(project.cwd, dir), { recursive: true, mode: 0o755 }); } catch { /* 산출물 자리는 없어도 띄운다 */ }
    const setup = await this.prepare(project.cwd, path, WT_TIMEOUTS.prepareAdd);
    return { id: input.id, dir, path, branch, baseRef, baseSha: start.sha, setup };
  }

  /** 이 프로젝트의 첫 작업본이 생겼다: 대표에게 소식 한 줄, 본판의 검사 설정이 사본까지 훑을 수 있으면 총괄에게 한 줄. 프로젝트마다 한 번. */
  noteFirst(project: Project): void {
    const map = this.store.loadApiRecovery<Record<string, number>>(FIRST_FOLDER_KEY) ?? {};
    if (map[project.id]) return;
    this.store.saveApiRecovery(FIRST_FOLDER_KEY, { ...map, [project.id]: this.now() });
    // 예전에 '묻지 않고 합치기'를 켠 프로젝트는 이미 작업 폴더를 쓰던 곳이고 아래 두 글의 합치는 방법과 다르다. 새 소식이 아니다.
    if (!this.store.getWorktreeMode(project.id).pmMayMerge) this.host.news?.(project.id, textRef(mergesWithoutAsking(this.store, project.id) ? "worktree.first_folder_auto" : "worktree.first_folder"));
    const files = watcherFiles(project.cwd);
    if (files.length) this.host.notifyLead(project.id, textRef("worktree.watchers", { files: files.join(", ") }));
  }

  /**
   * 만들기·트랜잭션이 실패했을 때 방금 만든 것을 되돌린다(이때만 force). 잠금 안에서. 브랜치 이름은 pickDir 가 없는 것을 확인하고 골랐고,
   * 끝이 시작한 커밋 그대로일 때만 지운다: 다르면 이 만들기가 만든 것이 아니거나 그 위에 일이 있다.
   */
  async rollbackCreate(project: Project, created: Pick<CreatedWorktree, "path" | "dir" | "branch" | "baseSha">): Promise<void> {
    await this.git.run(project.cwd, ["worktree", "unlock", created.path], { read: false });
    await this.git.run(project.cwd, ["worktree", "remove", "--force", created.path], { read: false, timeoutMs: WT_TIMEOUTS.add });
    if (await revParse(this.git, project.cwd, `refs/heads/${created.branch}`) === created.baseSha) await this.git.run(project.cwd, ["branch", "-D", created.branch], { read: false });
    removeOutIfEmpty(outPath(project.cwd, created.dir));
  }

  /** dir: 핸들 그대로, 겹치면 -2, -3 …(일반 폴더·git 작업본·브랜치·산출물 자리·살아 있는 기록의 dir·path 모두 피한다). */
  private async pickDir(project: Project, handle: string, live: WorktreeRecord[], entries: WorktreeListEntry[]): Promise<string> {
    const base = handle.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 28) || "w";
    const listed = new Set(entries.map(e => realish(e.path)));
    let unknown = 0;
    for (let n = 1; n < 1000; n++) {
      const dir = n === 1 ? base : `${base}-${n}`;
      if (dir === OUT_DIR || dir === TRASH_DIR) continue;
      const path = worktreePath(project.cwd, dir);
      const taken = existsOrLink(path) || listed.has(realish(path)) || existsOrLink(outPath(project.cwd, dir)) ||
        live.some(r => r.dir === dir || r.path === path);
      if (taken) continue;
      const branch = await branchState(this.git, project.cwd, `${BRANCH_PREFIX}${dir}`);
      if (branch === "absent") return dir;
      // 있는지 읽지 못한 이름은 있는 것으로 보고 다음 이름을 본다. 거듭 읽지 못하면 git 이 답하지 않는 것이다.
      if (branch === "unknown" && ++unknown >= 3) break;
    }
    throw wtError(500, "worktree_create_failed");
  }

  // ---- W6 깨우기 ----

  /**
   * startManaged 한 곳에서 부른다(requireActive 바로 뒤, 실행 파일 쓰기·runner.start 앞). 기록이 없으면 잠금 없이 바로 돌아간다.
   * 기록이 있으면 잠금 안에서 다시 읽고: active(폴더 있음)는 통과, removed 는 같은 경로에 다시 만들고, active 인데 폴더가 없으면 브랜치에서
   * 다시 만들고(알림), removing 은 마저 한 뒤 다시 본다. 실패면 worktree_missing·worktree_low_disk·worktree_busy. 잠금을 풀기 전에 hold 를 세운다.
   * 0.4.0: 폴더를 붙여 받은 팀장은 세션이 프로젝트 폴더에 있으니 실패해도 붙잡지 않고 공용으로 연다(wokeShared). 일이 남은 브랜치 이름을 알린다.
   */
  async ensureReady(member: Member): Promise<void> {
    const first = this.store.getWorktreeForMember(member.id);
    if (!first) return;
    this.wokeShared.delete(member.id);
    try { await this.readyFolder(member, first); }
    catch (error) {
      // 폴더가 제자리에 있는데 잠금만 못 잡았으면 다시 부르게 한다. 치운 자리에 다른 것이 들어섰으면 공용으로 연다.
      if (!(error instanceof ApiError) || member.cwd === first.path || this.store.getWorktree(first.id)?.state === "active" && existsSync(join(first.path, ".git"))) throw error;
      this.wokeShared.add(member.id);
      this.host.enqueueSystem(member.id, textRef("worktree.wake_shared", { reason: offReason(error), branch: first.branch }));
    }
  }
  /** 폴더를 붙여 받았지만 이번에는 프로젝트 폴더에서 열린 팀장인가. */
  sharedFor(memberId: string): boolean { return this.wokeShared.has(memberId); }

  private async readyFolder(member: Member, first: WorktreeRecord): Promise<void> {
    await this.withLock(first.projectId, LOCK_WAIT.other, async () => {
      let wt = this.store.getWorktree(first.id);
      if (!wt) throw wtError(409, "worktree_missing");
      if (wt.state === "removing") {
        await this.recoverRemoving(wt);
        wt = this.store.getWorktree(wt.id)!;
      }
      const project = this.store.requireProject(wt.projectId);
      if (wt.state === "active") {
        if (!(existsSync(wt.path) && existsSync(join(wt.path, ".git"))) || neverCheckedOut(wt.path)) {
          if (!this.writesAllowed()) throw wtError(409, "worktree_missing");
          await this.recreate(project, wt, "missing");
          this.host.enqueueSystem(member.id, textRef("worktree.recreated", { branch: wt.branch }));
          this.host.notifyLead(project.id, textRef("worktree.recreated_lead", { name: member.name, branch: wt.branch }));
        } else if (wt.setup?.cleared?.length) await this.refillBuilds(project, wt, member);
      } else if (wt.state === "removed") {
        if (!this.writesAllowed()) throw wtError(409, "worktree_missing");
        // 폴더에서 열린 세션은 비킬 데가 없어 선과 상관없이 만든다. 디스크도 소스를 풀 자리만 본다: 저절로 치운 폴더 때문에 대표의 글이 막히면 안 된다.
        try { await this.makeRoom(project, wt.id, WORKTREE_WAKE_FREE_BYTES); }
        catch (error) { if (member.cwd !== wt.path || !(error instanceof ApiError && error.code === "worktree_limit")) throw error; }
        await this.recreate(project, wt, "removed");
      } else throw wtError(409, "worktree_missing");
      this.host.setHold(member.id, true);
    });
  }

  /** 저장 공간 때문에 비운 빌드 결과(clearBuilds): 본판의 node_modules 를 다시 복제하고, 못 하는 것은 설치 명령과 함께 팀장에게 한 줄로 알린다. 폴더 자체는 멀쩡하므로 실패해도 막지 않는다. */
  private async refillBuilds(project: Project, wt: WorktreeRecord, member: Member): Promise<void> {
    const cleared = wt.setup?.cleared ?? [], cloned: string[] = [], started = this.now();
    let install = "";
    if (this.writesAllowed()) for (const rel of cleared.filter(rel => /(?:^|\/)node_modules$/.test(rel) && !existsSync(join(wt.path, rel)))) {
      const lock = sameLockFile(project.cwd, wt.path, dirname(rel)), left = started + WT_TIMEOUTS.prepareWake - this.now();
      if (lock.same && left > 0 && existsSync(join(project.cwd, rel)) && await cloneTree(this.git, join(project.cwd, rel), join(wt.path, rel), left)) cloned.push(rel);
      else install ||= lock.command;
    }
    const setup = { ...wt.setup!, cloned: [...new Set([...wt.setup!.cloned, ...cloned])] };
    delete setup.cleared;
    this.store.patchWorktree(wt.id, { setup });
    const gone = cleared.filter(rel => !cloned.includes(rel));
    if (gone.length) this.host.enqueueSystem(member.id, install ? textRef("worktree.builds_cleared_install", { dirs: gone.join(", "), command: install }) : textRef("worktree.builds_cleared", { dirs: gone.join(", ") }));
  }

  /**
   * 같은 경로에 다시 만든다. removed 는 base 에서 새 브랜치(남은 브랜치가 있으면 그것), 폴더가 사라진 active 는 브랜치에서. 준비·지문도 새로.
   * 앞서 만들다 멈춘 것이 남았으면 다 풀린 폴더는 그대로 받아 준비부터 이어 하고, 덜 풀린 것은 치우고 다시 만든다(worktree-remake.ts).
   */
  async recreate(project: Project, wt: WorktreeRecord, why: "missing" | "removed"): Promise<void> {
    await ensureExcluded(this.git, project.cwd, join(project.cwd, ".git"), wt.dir);
    const left = why === "removed" || neverCheckedOut(wt.path) ? await leftoverOf(this.git, project, wt) : "none", resumed = left === "ready";
    if (left === "busy") throw busy();
    if (left === "foreign" || left === "unknown" || left === "half" && !await this.dropHalf(project, wt)) { this.log(`[worktree] ${wt.id} (${wt.dir}): something else is at ${wt.path} (${left}); not touched`); throw wtError(409, "worktree_missing"); }
    if (why === "missing" && left === "none") {
      // 그 경로의 git 기록 하나만 지운다(폴더가 없어도 된다). worktree prune 은 서버가 만들지 않은 작업본 기록까지 지우므로 쓰지 않는다.
      await this.git.run(project.cwd, ["worktree", "unlock", wt.path], { read: false });
      await this.git.run(project.cwd, ["worktree", "remove", "--force", wt.path], { read: false, timeoutMs: WT_TIMEOUTS.add });
    }
    const base = await startPoint(this.git, project.cwd, wt.baseRef), hasBranch = await branchExists(this.git, project.cwd, wt.branch);
    // 앞 일이 원격에만 들어가 있어 본판의 시작점에 없으면, 팀장이 만든 것이 빠지지 않게 그 끝에서 시작한다.
    const resumeAt = wt.setup?.resumeAt, own = !hasBranch && resumeAt && base && await revParse(this.git, project.cwd, resumeAt) && !await holdsWork(this.git, this.store, project, wt, base.sha, resumeAt) ? { ref: resumeAt, sha: resumeAt } : null, start = own ?? base;
    if (!resumed) {
      const args = hasBranch
        ? ["worktree", "add", "--lock", "--reason", lockReason(wt.id), wt.path, wt.branch]
        : ["worktree", "add", "--lock", "--reason", lockReason(wt.id), "--no-track", "-b", wt.branch, wt.path, start?.ref ?? wt.baseRef];
      const added = await this.git.run(project.cwd, args, { read: false, timeoutMs: WT_TIMEOUTS.addAgain });
      if (added.code !== 0) {
        this.git.note("worktree add (again)", added);
        // 도중에 끊겼으면 남은 것을 지금 치워 다음에 처음부터 다시 만들게 한다.
        if (await leftoverOf(this.git, project, wt) === "half") await this.dropHalf(project, wt);
        throw wtError(409, "worktree_missing");
      }
    }
    try { mkdirSync(outPath(project.cwd, wt.dir), { recursive: true, mode: 0o755 }); } catch { /* 없어도 띄운다 */ }
    // 치울 때 옮겨 둔 무시 파일을 먼저 제자리에 놓는다(준비가 본판의 것으로 채우기 전에).
    const back = unparkFiles(project.cwd, wt);
    if (resumed) await this.dropHalfClones(project, wt);
    const setup = await this.prepare(project.cwd, wt.path, WT_TIMEOUTS.prepareWake);
    // 되돌린 파일은 '만들 때부터 있던 것'이 아니다. 지문에 남기면 다음에 치울 때 본판에 없는 것인데도 옮겨 두지 않는다.
    if (setup.fingerprint && setup.fingerprint !== "uncountable") {
      // 이어 하는 것이면 무엇을 되돌렸는지 모른다: 본판에 같은 것이 없는 파일은 모두 되돌린 것으로 본다. 읽지 못하면 전부 그렇게 본다.
      const own = resumed ? await worthKeeping(project.cwd, wt.path, Object.keys(setup.fingerprint)) ?? Object.keys(setup.fingerprint) : back;
      for (const rel of own) delete setup.fingerprint[rel];
    }
    if (wt.setup?.linkedSince !== undefined) setup.linkedSince = wt.setup.linkedSince;
    if (this.sessionElsewhere(wt)) setup.trackedClaudeMd = false;
    // 갈라진 자리: 새 브랜치면 시작점, 남은 브랜치가 시작점보다 앞선 것이 없으면(만들다 멈춘 것) 그 끝.
    const tip = hasBranch && base ? await revParse(this.git, project.cwd, `refs/heads/${wt.branch}`) : null, forked = hasBranch ? tip && base && await isAncestor(this.git, project.cwd, tip, base.sha) ? tip : null : start?.sha ?? null;
    this.store.patchWorktree(wt.id, { state: "active", setup, removedAt: null, archiveRef: null, lastActiveAt: this.now(), ...(forked ? { baseSha: forked } : {}) });
  }
  /** 만들다 만 폴더를 치운다. 못 치웠으면 거짓. */
  private async dropHalf(project: Project, wt: WorktreeRecord): Promise<boolean> {
    const trashed = await clearHalf(this.git, project, wt, this.now());
    if (!trashed) return false;
    this.log(`[worktree] ${wt.id} (${wt.dir}): cleared a half-made folder`);
    this.purgeTrash(project, trashed);
    return true;
  }
  /** 준비 도중 멈춘 폴더의 node_modules 는 반쯤 복제된 것일 수 있다. 휴지 자리로 옮겨 다시 복제하게 한다. */
  private async dropHalfClones(project: Project, wt: WorktreeRecord): Promise<void> {
    const { nodeModules } = await this.copyTargets(project.cwd, WT_TIMEOUTS.read).catch(() => ({ nodeModules: [] as string[] }));
    this.purgeTrash(project, nodeModules.map(rel => rel.replace(/\/$/, "")).filter(rel => existsSync(join(wt.path, rel))).flatMap((rel, i) => moveToTrash(project.cwd, join(wt.path, rel), `${wt.dir}-half-${i}`, this.now()) ?? []));
  }
  /** 이 폴더를 붙여 받은 팀장의 세션이 아직 프로젝트 폴더에 있는가. 옛 서버(0.3.x)는 trackedClaudeMd 만 보고 본판 CLAUDE.md 를 빼므로, 그 세션의 유일한 지침이 빠지지 않게 거짓으로 적는다. */
  private sessionElsewhere(wt: Pick<WorktreeRecord, "memberId" | "path">): boolean { const member = wt.memberId ? this.store.getMember(wt.memberId) : null; return !!member && member.cwd !== wt.path; }

  /**
   * W6: 작업본 팀장(Claude)의 `--settings` 에 더할 claudeMdExcludes. 프로젝트의 CLAUDE.md 가 base 에서 추적 파일이었을 때만(작업본에도 있어
   * 본판 것과 두 번 실린다) 본판 CLAUDE.md 의 절대 경로 하나. 기록이 없거나 추적하지 않으면 null(② 가 실행 인자에 싣는다).
   */
  claudeMdExcludes(member: Member): string[] | null {
    const wt = this.store.getWorktreeForMember(member.id);
    // 세션이 프로젝트 폴더에 열려 있으면 본판 CLAUDE.md 하나만 실린다(작업본의 것은 읽지 않는다).
    if (!wt?.setup?.trackedClaudeMd || member.cwd !== wt.path) return null;
    const project = this.store.getProject(wt.projectId);
    return project ? [join(project.cwd, "CLAUDE.md")] : null;
  }

  // ---- W12 판정·지우기 ----

  /**
   * 자동으로 지워도 되는가(모두 참일 때만): 깨끗함, 브랜치가 base 의 조상, 작업본 HEAD 가 브랜치 끝이거나 base 의 조상(떼어진 HEAD·다른 브랜치
   * 위의 커밋은 지우면 가리키는 ref 가 하나도 남지 않는다, D9), 진행 중인 rebase·merge·bisect 등이 없음, 무시 파일이 만들 때 지문과 같음
   * (새로 생기거나 바뀐 것 없음), 아래에 다른 linked worktree 없음, lock 까닭이 이 기록의 것, 초기화된 서브모듈 없음(§12-3). 잠금 안에서.
   */
  async safeToRemove(wt: WorktreeRecord, opts: { allowUnlocked?: boolean } = {}): Promise<SafeJudgement> {
    this.assertLocked(wt.projectId);
    const project = this.store.requireProject(wt.projectId);
    const reasons: string[] = [];
    let ahead: number | null = null, dirty: number | null = null, ignored: string[] = [], nested: string[] = [], park: string[] = [];
    const presence = worktreePresence(wt.path);
    const landed = await landedAs(this.git, this.store, project, wt, this.writesAllowed());
    if (landed === null || landed === "unknown") reasons.push(landed === null ? "unmerged" : "unknown");
    // 폴더가 없으면 잃을 미커밋·무시 파일도 없다. 브랜치만 본다.
    if (presence === "gone") return { safe: reasons.length === 0, reasons, ahead, dirty, ignored, nested, park };
    if (presence === "broken") return { safe: false, reasons: [...new Set([...reasons, "unknown"])], ahead, dirty, ignored, nested, park };
    if (inProgress(wt.path).length) reasons.push("in_progress");
    const head = await revParse(this.git, wt.path, "HEAD", WT_TIMEOUTS.read);
    if (!head) reasons.push("unknown");
    else if (head !== await revParse(this.git, project.cwd, `refs/heads/${wt.branch}`, WT_TIMEOUTS.read)) {
      const inside: (boolean | null)[] = [];
      for (const target of await baseTargets(this.git, project.cwd, wt.baseRef)) inside.push(await isAncestor(this.git, project.cwd, head, target));
      if (!inside.includes(true)) reasons.push(inside.includes(false) ? "head" : "unknown");
    }
    const sum = await summary(this.git, project.cwd, wt);
    if (!sum) reasons.push("unknown");
    else { ahead = landed && landed !== "unknown" ? 0 : sum.ahead; dirty = sum.dirty; if (sum.dirty > 0) reasons.push("dirty"); }
    const now = await ignoredFingerprint(this.git, wt.path);
    const known = changedIgnored(wt.setup?.fingerprint, now), made = await madeInBuilds(this.git, wt.path), changed = known && made && [...known, ...made];
    if (changed === null) reasons.push("fingerprint");
    else if (changed.length) {
      // 지문은 빌드 폴더를 빼므로 그 안의 열쇠와 묶은 결과물(made)을 따로 더한다. 링크이거나 본판에 같은 것이 있으면 잃을 것이 없다. 나머지는 모두 합쳐 200MB 까지 산출물 자리로 옮겨 두고 치운다.
      const keep = await worthKeeping(project.cwd, wt.path, changed);
      if (keep) park = keep; else { ignored = changed; reasons.push("ignored"); }
    }
    // skip-worktree·assume-unchanged 표시를 한 파일의 변경은 git status 가 보여 주지 않는다. 그대로 지우면 고친 내용이 말없이 사라진다.
    const hidden = await this.hiddenChanges(wt.path);
    if (hidden === null) reasons.push("unknown");
    else if (hidden.length) { ignored = [...ignored, ...hidden]; reasons.push("ignored"); }
    const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.read);
    if (!entries) reasons.push("unknown");
    else {
      nested = entries.filter(e => realish(e.path) !== realish(wt.path) && isInside(realish(e.path), realish(wt.path))).map(e => e.path);
      if (nested.length) reasons.push("nested");
      const self = entries.find(e => realish(e.path) === realish(wt.path));
      if (!(self && lockOwner(self.lockReason) === wt.id) && !(opts.allowUnlocked && self && !self.locked)) reasons.push("lock");
    }
    if (initializedSubmodules(wt.path).length) reasons.push("submodule");
    return { safe: reasons.length === 0, reasons: [...new Set(reasons)], ahead, dirty, ignored, nested, park };
  }

  /**
   * git status 에서 숨긴 추적 파일 가운데 내용이 index 와 다른 것. 못 읽었거나 목록이 잘렸으면(뒤쪽 파일을 보지 못했다) null.
   * `ls-files -v` 는 추적 파일을 모두 적어 파일이 수만 개면 상한을 넘는다. 읽으면서 숨긴 표시가 있고 폴더에 있는 것만 남겨, 파일 수 때문에 잘리지 않게 한다.
   */
  private async hiddenChanges(cwd: string): Promise<string[] | null> {
    const keep = (line: string) => /^[Sa-z] /.test(line) && existsSync(join(cwd, line.slice(2)));
    const flags = await this.git.run(cwd, ["ls-files", "-v", "-z"], { timeoutMs: WT_TIMEOUTS.read, keep });
    if (flags.code !== 0 || flags.truncated) return null;
    const paths = flags.stdout.split("\0").filter(Boolean).map(l => l.slice(2));
    const out: string[] = [];
    for (const path of paths) {
      const [index, file] = await Promise.all([
        this.git.run(cwd, ["rev-parse", "--verify", "-q", `:${path}`], { timeoutMs: WT_TIMEOUTS.read }),
        this.git.run(cwd, ["hash-object", "--path", path, "--", path], { timeoutMs: WT_TIMEOUTS.read }),
      ]);
      if (index.code !== 0 || file.code !== 0) return null;
      if (index.stdout.trim() !== file.stdout.trim()) out.push(path);
    }
    return out;
  }

  /**
   * 모든 지우기 길이 쓰는 한 함수(§2·D9): 판정(safe) 또는 보관 ref(archive) 뒤 state 를 removing 으로 먼저 적고, unlock → (safe 면 status 한 번 더)
   * → 휴지 자리로 옮김 → worktree remove --force(그 경로의 기록) → branch -D → (팀장이 없으면) 비어 있는 산출물 폴더 지우기 → 끝 state(archived·removed·gone).
   * 옮기기 전의 실패는 그 자리에서 되돌린다(§12-3). 옮긴 뒤에는 되돌리지 않는다(finishRemoval). 잠금 안에서: 그동안 팀장은 깨어날 수 없다
   * (ensureReady 가 같은 잠금을 기다린다).
   */
  async removeWorktree(wt: WorktreeRecord, mode: "safe" | "archive" | "force", opts: { archiveRef?: string | null } = {}): Promise<RemoveOutcome> {
    this.assertLocked(wt.projectId);
    if (!this.writesAllowed()) return { removed: false, state: wt.state, reason: "writes_disabled", outLeft: 0 };
    let judge: SafeJudgement | undefined;
    if (mode === "safe") {
      // 판정은 그 팀장이 일하지 않을 때만 뜻이 있다. 잠금을 쥔 동안에는 깨어날 수 없고(ensureReady 가 기다린다), 이미 일하는 중이면 지우지 않는다.
      const member = wt.memberId ? this.store.getMember(wt.memberId) : null;
      if (member && (member.status === "working" || this.host.sessionBusy(member.id))) return { removed: false, state: wt.state, reason: "busy", outLeft: 0 };
      judge = await this.safeToRemove(wt);
      if (!judge.safe) return { removed: false, state: wt.state, reason: "unsafe", judge, outLeft: 0 };
    }
    const previous = wt.state;
    const marked = this.store.patchWorktree(wt.id, { state: "removing", ...(mode === "archive" ? { archiveRef: opts.archiveRef ?? null } : {}) });
    const outcome = await this.finishRemoval(marked, previous, mode, judge?.park);
    return judge ? { ...outcome, judge } : outcome;
  }

  /**
   * removeWorktree 의 3·4 단계(지우는 중 복구도 같은 길을 쓴다). 잠금 안에서.
   * 폴더가 있으면 lock 을 풀고, safe 면 `git worktree remove`(‑f 없이)가 하는 깨끗함 검사(status, 서브모듈 포함)를 그 자리에서 한 번 더 한 뒤
   * 같은 볼륨의 휴지 자리로 한 번에 옮긴다(rename). 여기까지 실패하면 아무것도 지우지 않았으니 그 자리에서 되돌린다(§12-3).
   * 옮긴 뒤에는 되돌리지 않는다(판정을 마친 지우기): 그 경로의 git 기록만 `worktree remove --force` 로 지우고(폴더가 없으니 관리 폴더만 지운다),
   * 그것이 실패하면 removing 으로 두어 복구(recoverRemoving)가 판정 없이 마저 지우게 한다. 휴지 자리의 폴더는 하위 프로세스로 비운다(상한 10분,
   * 넘거나 실패해도 그 폴더는 이미 작업본 자리에 없고, 다음 정리·기동이 마저 비운다). 예전처럼 지우던 폴더가 반쯤 남아 팀장에게 돌아가지 않는다.
   */
  private async finishRemoval(wt: WorktreeRecord, previous: WorktreeState, mode: "safe" | "archive" | "force", park: readonly string[] = []): Promise<RemoveOutcome> {
    const project = this.store.requireProject(wt.projectId);
    // 0.4.0(S9): 이 폴더에서 켜 둔 프로그램을 먼저 끈다. 끄지 못하면 지우기를 미룬다.
    if (!await stopProgramsIn(this.store, wt.path)) return this.putBack(wt, previous, mode, "stop programs");
    await this.git.run(project.cwd, ["worktree", "unlock", wt.path], { read: false });
    if (existsSync(wt.path)) {
      if (mode !== "force" && worktreePresence(wt.path) === "broken") return this.putBack(wt, previous, mode, "git link check");
      if (mode === "safe") {
        const status = await this.git.run(wt.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"], { timeoutMs: WT_TIMEOUTS.read });
        if (status.code !== 0 || status.stdout !== "") {
          this.git.note("status before removal", status);
          return this.putBack(wt, previous, mode, "worktree remove");
        }
        if (!await parkFiles(project.cwd, wt, park, this.now())) return this.putBack(wt, previous, mode, "ignored files");
      }
      const trashed = moveToTrash(project.cwd, wt.path, `${wt.dir}-${wt.id}`, this.now());
      if (!trashed) {
        this.log(`[worktree] ${wt.id} (${wt.dir}): could not move ${wt.path} to ${TRASH_DIR}`);
        return this.putBack(wt, previous, mode, "worktree remove");
      }
      this.purgeTrash(project, [trashed]);
    }
    // 폴더는 이제 그 자리에 없다: 그 경로의 git 기록만 지운다(--force 여야 지워진다). 기록이 이미 없어 실패한 것은 지운 것과 같다.
    const removed = await this.git.run(project.cwd, ["worktree", "remove", "--force", wt.path], { read: false, timeoutMs: WT_TIMEOUTS.add });
    if (removed.code !== 0 && await this.gitRecordLeft(project, wt.path)) {
      this.git.note("worktree remove --force", removed);
      this.log(`[worktree] ${wt.id} (${wt.dir}): the folder is gone but its git record remains; left as removing for recovery`);
      return { removed: false, state: "removing", reason: "remove_failed", outLeft: 0 };
    }
    if (await branchExists(this.git, project.cwd, wt.branch)) {
      // 브랜치에만 있는 커밋을 잃지 않게: 브랜치 끝이 base 나 보관 ref 에 들어 있을 때만 지운다(force 는 띄우지 못한 팀장의 갓 만든 브랜치뿐).
      const covered = mode === "force" || await this.branchCovered(project, wt);
      const deleted = covered ? await this.git.run(project.cwd, ["branch", "-D", wt.branch], { read: false }) : null;
      if ((!deleted || deleted.code !== 0) && await branchExists(this.git, project.cwd, wt.branch)) {
        // §12-3: 그 자리에서 되돌린다. 폴더는 이미 지웠으니 lock 은 걸 수 없다: 팀장이 있으면 removed(깨우면 남은 브랜치로 같은 자리에 다시 만든다),
        // 없으면 이전 state(닫는 중은 정리 단계가 다시 판정하고, kept 는 브랜치로 보관할 수 있다). removing 으로 남겨 깨우기를 막지 않는다.
        if (deleted) this.git.note("branch -D", deleted);
        else this.log(`[worktree] ${wt.id} (${wt.dir}): ${wt.branch} has commits outside ${wt.baseRef} and the archive; kept the branch`);
        const state = this.revertedWithoutFolder(wt, previous);
        this.store.patchWorktree(wt.id, { state, ...(mode === "archive" ? { archiveRef: null } : {}) });
        this.noteRemoveFailed(wt, "branch -D");
        return { removed: false, state, reason: "remove_failed", outLeft: 0 };
      }
    }
    const alive = !!(wt.memberId && this.store.getMember(wt.memberId));
    const outLeft = alive ? 0 : removeOutIfEmpty(outPath(project.cwd, wt.dir));
    const state: WorktreeState = alive ? "removed" : wt.archiveRef ? "archived" : "gone";
    this.store.patchWorktree(wt.id, { state, removedAt: this.now() });
    this.removeFailures.delete(wt.id);
    for (const card of serverCards(this.store).list("merge", wt.projectId)) if (card.target.worktreeId === wt.id) serverCards(this.store).withdraw(card.decisionId, textRef("card.merge_gone"));
    return { removed: true, state, outLeft };
  }

  /**
   * 폴더는 지웠는데 브랜치를 지우지 못했을 때 되돌릴 state(§12-3). 팀장이 있으면 removed(깨우면 남은 브랜치로 같은 자리에 다시 만든다),
   * 없으면 닫는 중은 closing(정리 단계가 10분 뒤 다시 판정), 그 밖은 kept(브랜치 끝으로 보관할 수 있다).
   */
  private revertedWithoutFolder(wt: WorktreeRecord, previous: WorktreeState): WorktreeState {
    if (wt.memberId && this.store.getMember(wt.memberId)) return "removed";
    return previous === "closing" ? "closing" : "kept";
  }

  /** 아무것도 지우기 전의 실패(§12-3): lock 을 다시 걸고 이전 state 로 되돌린 뒤 한 줄 남긴다. */
  private async putBack(wt: WorktreeRecord, previous: WorktreeState, mode: "safe" | "archive" | "force", step: string): Promise<RemoveOutcome> {
    await this.relock(wt);
    this.store.patchWorktree(wt.id, { state: previous, ...(mode === "archive" ? { archiveRef: null } : {}) });
    this.noteRemoveFailed(wt, step);
    return { removed: false, state: previous, reason: "remove_failed", outLeft: 0 };
  }

  /** 그 경로의 git 작업본 기록이 아직 있는가(`worktree list`). 못 읽으면 있다고 본다. */
  private async gitRecordLeft(project: Project, path: string): Promise<boolean> {
    const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.read);
    return !entries || entries.some(e => realish(e.path) === realish(path));
  }

  /**
   * 휴지 자리(.worktrees/.trash)의 항목을 하위 프로세스로 비운다(기다리지 않는다). 휴지 자리에 든 것은 이미 지우기로 판정한 것이라 언제 비워도 된다.
   * 이미 비우는 중인 항목은 건너뛴다. 못 비운 것은 다음 정리·기동이 다시 한다. 쓰기 서버만.
   */
  private purgeTrash(project: Pick<Project, "id" | "cwd">, entries: string[] = trashEntries(project.cwd)): void {
    if (!this.writesAllowed()) return;
    for (const entry of entries) {
      if (this.purging.has(entry)) continue;
      this.purging.add(entry);
      void purgeTrashEntry(this.git, project.cwd, entry)
        .then(done => { if (!done) this.log(`[worktree] ${project.id}: could not empty ${entry} yet; will retry`); })
        .catch(error => this.log(`[worktree] ${project.id}: emptying ${entry} failed (${(error as Error).message})`))
        .finally(() => this.purging.delete(entry));
    }
  }

  /** 비우는 중인 휴지 자리 항목이 모두 끝나기를 기다린다(시험·종료용, 상한 ms). 다 끝났으면 참. */
  async trashSettled(timeoutMs: number): Promise<boolean> {
    const end = Date.now() + Math.max(0, timeoutMs);
    while (this.purging.size) {
      if (Date.now() >= end) return false;
      await Bun.sleep(20);
    }
    return true;
  }

  /**
   * branch -D 앞: 브랜치 끝이 기준 브랜치나 그 원격, 이 기록의 보관 ref 에 들어 있는가. squash 나 PR 로 합쳐져 커밋 자체는 어디에도 없으면 끝을 refs/iamceo/merged/ 에 남기고
   * 참. 브랜치가 없으면 참, 읽지 못하면 거짓.
   */
  private async branchCovered(project: Project, wt: WorktreeRecord): Promise<boolean> {
    if (!(await branchExists(this.git, project.cwd, wt.branch))) return true;
    const tip = await revParse(this.git, project.cwd, `refs/heads/${wt.branch}`, WT_TIMEOUTS.read);
    if (!tip) return false;
    if (wt.archiveRef && await isAncestor(this.git, project.cwd, tip, wt.archiveRef)) return true;
    const landed = await landedAs(this.git, this.store, project, wt, true);
    if (!landed || landed === "unknown") return false;
    const start = await startPoint(this.git, project.cwd, wt.baseRef), held = !!start && await holdsWork(this.git, this.store, project, wt, start.sha, tip);
    if ((landed !== "ancestor" || !held) && await saveRef(this.git, project.cwd, "merged", wt.dir, tip, this.now()) === null) return false;
    const setup = this.store.getWorktree(wt.id)?.setup;
    if (setup && !held && setup.resumeAt !== tip) this.store.patchWorktree(wt.id, { setup: { ...setup, resumeAt: tip } });
    return true;
  }

  /** 치우지 못한 작업본 → 이미 알린 단계와 정리 단계가 다시 해 볼 때. 치우면 지운다. */
  private readonly removeFailures = new Map<string, { steps: Set<string>; tries: number; next: number }>();
  /** 지우기 실패를 서버 기록과(팀장이 있으면) 그 팀장 활동에 한 줄 남긴다(§12-3). 활동은 같은 단계의 실패마다 한 번만이다. git 원문은 git.note 가 서버 기록에만 남겼다. */
  private noteRemoveFailed(wt: WorktreeRecord, step: string): void {
    this.log(`[worktree] ${wt.id} (${wt.dir}): removal failed at ${step}; put back`);
    const failure = this.removeFailures.get(wt.id) ?? { steps: new Set<string>(), tries: 0, next: 0 }, told = failure.steps.has(step);
    failure.steps.add(step);
    failure.next = this.now() + Math.min(DAILY_MS, REMOVE_RETRY_MS * 2 ** failure.tries++);
    this.removeFailures.set(wt.id, failure);
    if (told) return;
    if (wt.memberId && this.store.getMember(wt.memberId)) this.host.activity(wt.memberId, textRef("worktree.remove_failed", { dir: wt.dir }));
  }

  /**
   * 지우는 중(removing) 복구(W12): 폴더가 있으면(휴지 자리로 옮기기 전에 멈췄다: 아무것도 지우지 않았다) 보관 중이던 것은 판정 없이 kept 로,
   * 그 밖은 판정해 안전하면 마저 지우고 아니면 되돌린다(팀장이 있으면 active, 없으면 kept, lock 다시 걸기). 폴더가 없으면(판정을 마치고 휴지 자리로
   * 옮긴 뒤다) 다시 판정하지 않고 그 경로의 git 기록을 --force 로, 브랜치를 마저 지우고 휴지 자리를 비운다. 알림 없음. 잠금 안에서.
   */
  async recoverRemoving(wt: WorktreeRecord): Promise<WorktreeRecord> {
    this.assertLocked(wt.projectId);
    if (wt.state !== "removing" || !this.writesAllowed()) return wt;
    const project = this.store.requireProject(wt.projectId);
    const alive = !!(wt.memberId && this.store.getMember(wt.memberId));
    if (existsSync(wt.path)) {
      if (wt.archiveRef) {
        await this.relock(wt);
        return this.store.patchWorktree(wt.id, { state: alive ? "active" : "kept", archiveRef: null });
      }
      const judge = await this.safeToRemove(wt, { allowUnlocked: true });
      if (judge.safe) {
        await this.finishRemoval(wt, alive ? "active" : "kept", "safe", judge.park);
        return this.store.getWorktree(wt.id)!;
      }
      await this.relock(wt);
      return this.store.patchWorktree(wt.id, { state: alive ? "active" : "kept" });
    }
    await this.git.run(project.cwd, ["worktree", "unlock", wt.path], { read: false });
    await this.git.run(project.cwd, ["worktree", "remove", "--force", wt.path], { read: false, timeoutMs: WT_TIMEOUTS.add });
    this.purgeTrash(project);
    // 브랜치 끝이 base 나 보관 ref 에 들어 있을 때만 지운다(finishRemoval 과 같은 규칙).
    if (await branchExists(this.git, project.cwd, wt.branch) && await this.branchCovered(project, wt)) await this.git.run(project.cwd, ["branch", "-D", wt.branch], { read: false });
    if (await branchExists(this.git, project.cwd, wt.branch)) {
      // §12-3: 브랜치를 지우지 못했으면(또는 브랜치에만 있는 커밋이 있으면) removing 으로 두지 않고 되돌린다(깨우기를 막지 않게).
      this.noteRemoveFailed(wt, "branch -D");
      return this.store.patchWorktree(wt.id, { state: this.revertedWithoutFolder(wt, alive ? "active" : "kept"), archiveRef: null });
    }
    if (!alive) removeOutIfEmpty(outPath(project.cwd, wt.dir));
    this.removeFailures.delete(wt.id);
    return this.store.patchWorktree(wt.id, { state: alive ? "removed" : wt.archiveRef ? "archived" : "gone", removedAt: this.now() });
  }

  /**
   * lock 을 이 기록의 까닭으로 다시 건다(폴더가 있고 풀려 있을 때만). 이미 이 기록의 까닭이면 그대로 참.
   * 다른 까닭(다른 기록 id·사람·다른 도구)으로 잠겨 있으면 건드리지 않는다(W6 기동 0: wt id 가 다른 lock 은 손대지 않는다).
   * 그런 작업본은 safeToRemove 가 'lock' 으로 안전하지 않다고 보아 자동으로 지우지 않는다.
   */
  async relock(wt: WorktreeRecord): Promise<boolean> {
    if (!existsSync(wt.path) || !this.writesAllowed()) return false;
    const project = this.store.getProject(wt.projectId);
    if (!project) return false;
    const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.read);
    const self = entries?.find(e => realish(e.path) === realish(wt.path));
    if (!self) return false;
    if (self.locked) return lockOwner(self.lockReason) === wt.id;
    const locked = await this.git.run(project.cwd, ["worktree", "lock", "--reason", lockReason(wt.id), wt.path], { read: false });
    this.git.note("worktree lock", locked);
    return locked.code === 0;
  }

  /**
   * 미뤄 둔 맞추기(ff_pending, W9·W11): 작업본이 깨끗하면 `merge --ff-only --no-overwrite-ignore <base>`(git 의 기본값은 무시 파일을 말없이 덮어쓴다:
   * 본판이 새로 추적하는 경로가 작업본에 무시 파일로 있으면 팀장의 로컬 파일이 사라진다). ff 할 수 없으면(그사이 팀장이 커밋을 얹음) ff_pending 을
   * 내린다(다음 반영이 함께 넣는다). 무시 파일에 막혔으면 ff_pending 을 두고(그 파일을 옮기면 다음 턴 끝에 맞춘다) 그 팀장에게 겹친 파일 이름을
   * 시스템 줄 하나로 알리고(같은 막힘은 되풀이하지 않는다) "blocked"(막은 파일은 ffBlockedOf). 부르는 쪽이 잠금과 worktreeHold 를 잡는다(§12-5·6).
   * 폴더·파일이 엇갈리는 자리(본판이 무시 파일 자리에 폴더를, 무시 파일이 든 폴더 자리에 파일을 만드는 것)도 git 이 거절한다(임시 저장소 실측).
   */
  async applyPendingFf(wt: WorktreeRecord): Promise<"done" | "skipped" | "dropped" | "blocked"> {
    this.assertLocked(wt.projectId);
    if (!wt.ffPending || wt.state !== "active" || !this.writesAllowed() || !existsSync(wt.path)) return "skipped";
    const project = this.store.requireProject(wt.projectId);
    const status = await this.git.run(wt.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
    if (status.code !== 0 || porcelainPaths(status.stdout).length) return "skipped";
    const settled = () => { this.ffBlockedNoted.delete(wt.id); this.ffBlockedFiles.delete(wt.id); };
    const start = (await startPoint(this.git, project.cwd, wt.baseRef))?.ref ?? `refs/heads/${wt.baseRef}`;
    const merged = await this.git.run(wt.path, ["merge", "--ff-only", "--no-overwrite-ignore", start], { read: false, timeoutMs: WT_TIMEOUTS.merge });
    if (merged.code === 0) { this.store.patchWorktree(wt.id, { ffPending: false }); settled(); return "done"; }
    if (await isAncestor(this.git, project.cwd, `refs/heads/${wt.branch}`, start) === false) { this.store.patchWorktree(wt.id, { ffPending: false }); settled(); return "dropped"; }
    const blocked = await this.ignoredInTheWay(wt, start);
    this.ffBlockedFiles.delete(wt.id);
    if (blocked.length) {
      this.ffBlockedFiles.set(wt.id, blocked);
      const key = `${await revParse(this.git, project.cwd, start, WT_TIMEOUTS.quick) ?? ""}\0${blocked.join("\0")}`;
      if (this.ffBlockedNoted.get(wt.id) !== key) {
        this.ffBlockedNoted.set(wt.id, key);
        this.log(`[worktree] ${wt.id} (${wt.dir}): fast-forward to ${wt.baseRef} would overwrite ignored files; left as is`);
        const files = blocked.slice(0, 10).join(", ") + (blocked.length > 10 ? ", …" : "");
        if (wt.memberId && this.store.getMember(wt.memberId)) this.host.enqueueSystem(wt.memberId, textRef("worktree.ff_ignored_blocked", { base: wt.baseRef, files }));
      }
      return "blocked";
    }
    this.git.note("merge --ff-only", merged);
    return "skipped";
  }

  /**
   * 0.4.0: 새 일을 맡기기 전에 쉬는 팀장의 폴더를 시작점으로 맞춘다. 깨끗하고 남은 커밋이 없으면 앞으로 감고, PR 이 squash 로 합쳐져 갈라졌으면 끝을 refs/iamceo/merged/ 에 남긴 뒤
   * 옮긴다. 맞추지 않으면 묵은 코드에서 시작하거나, 이미 들어간 커밋이 다음 반영에서 충돌한다. 못 맞추면 그대로 둔다(던지지 않는다).
   */
  async freshen(member: Member): Promise<void> {
    const first = this.store.getWorktreeForMember(member.id);
    const busy = () => { const now = this.store.getMember(member.id); return !now || now.status === "working" || this.host.sessionBusy(member.id); };
    if (!first || first.state !== "active" || !this.writesAllowed() || busy()) return;
    try {
      await this.withLock(first.projectId, LOCK_WAIT.tool, async () => {
        const wt = this.store.getWorktree(first.id);
        if (!wt || wt.state !== "active" || busy()) return;
        this.host.setHold(member.id, true);
        try { await this.matchStart(wt); } finally { this.host.setHold(member.id, false); }
      });
    } catch (error) { if (!(error instanceof ApiError && error.code === "worktree_busy")) this.log(`[worktree] ${first.id}: could not match the start point (${(error as Error).message})`); }
  }
  private async matchStart(wt: WorktreeRecord): Promise<void> {
    const project = this.store.requireProject(wt.projectId), branch = `refs/heads/${wt.branch}`;
    if (!existsSync(wt.path) || inProgress(wt.path).length || headBranch(wt.path) !== wt.branch) return;
    const start = await startPoint(this.git, project.cwd, wt.baseRef);
    if (!start || await isAncestor(this.git, project.cwd, start.sha, branch) !== false) return;
    const status = await this.git.run(wt.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
    if (status.code !== 0 || porcelainPaths(status.stdout).length) return;
    if (await isAncestor(this.git, project.cwd, branch, start.sha)) { await this.applyPendingFf(this.store.patchWorktree(wt.id, { ffPending: true })); return; }
    const landed = await landedAs(this.git, this.store, project, wt, true), tip = await revParse(this.git, project.cwd, branch);
    if ((landed !== "content" && landed !== "pr") || !tip || !await holdsWork(this.git, this.store, project, wt, start.sha, tip) || (await this.ignoredInTheWay(wt, start.sha)).length) return;
    if (!await saveRef(this.git, project.cwd, "merged", wt.dir, tip, this.now())) return;
    const moved = await this.git.run(wt.path, ["reset", "--keep", start.sha], { read: false, timeoutMs: WT_TIMEOUTS.merge });
    if (moved.code !== 0) { this.git.note("reset --keep", moved); return; }
    const at = this.now();
    this.store.patchWorktree(wt.id, { ffPending: false, lastAhead: 0, lastBehind: 0, lastDirty: 0, lastCheckedAt: at, mergedAt: at });
  }

  /** 마지막 맞추기(ff)를 막은 작업본의 무시 파일(없으면 빈 목록). */
  ffBlockedOf(worktreeId: string): string[] { return this.ffBlockedFiles.get(worktreeId) ?? []; }

  /**
   * 맞추기(ff)가 덮어쓸 작업본의 무시 파일: HEAD → base 에서 새로 생기는 경로 가운데 작업본에 이미 그 자리가 있는 것. 그 자리가 파일이면 그 파일,
   * 위 폴더 자리에 파일이 있으면 그 파일(본판이 그 자리에 폴더를 만든다), 그 자리가 폴더면 그 안의 무시 파일(본판이 그 자리에 파일을 만든다. 무시
   * 파일을 찾지 못하면 폴더 이름). 작업본은 깨끗하다고 본 뒤에 부르므로 그런 자리는 무시 파일이다. 못 읽으면 빈 목록.
   */
  private async ignoredInTheWay(wt: WorktreeRecord, target: string): Promise<string[]> {
    const added = await this.git.run(wt.path, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=A", "HEAD", target], { timeoutMs: WT_TIMEOUTS.read });
    if (added.code !== 0) return [];
    const out = new Set<string>(), dirs: string[] = [];
    for (const rel of added.stdout.split("\0").filter(Boolean)) {
      const parts = rel.split("/");
      for (let i = 1; i <= parts.length; i++) {
        const at = parts.slice(0, i).join("/");
        let st: ReturnType<typeof lstatSync> | null = null;
        try { st = lstatSync(join(wt.path, at)); } catch { break; }
        if (!st.isDirectory()) { out.add(at); break; }
        if (i === parts.length) { dirs.push(at); break; }
      }
    }
    if (dirs.length) {
      const inside = await this.git.run(wt.path, ["ls-files", "-o", "-i", "--exclude-standard", "-z", "--", ...dirs], { timeoutMs: WT_TIMEOUTS.read, env: { GIT_LITERAL_PATHSPECS: "1" } });
      const files = inside.code === 0 ? inside.stdout.split("\0").filter(Boolean) : [];
      for (const dir of dirs) {
        const mine = files.filter(f => f === dir || f.startsWith(`${dir}/`));
        for (const f of mine.length ? mine : [dir]) out.add(f);
      }
    }
    return [...out].sort();
  }

  // ---- W3 읽기(②·③ 이 쓴다. 잠금 없이 부른다: 읽기만 한다) ----

  /** 기록의 앞섬·뒤처짐·미커밋(W9 턴 끝·W10 보고). 이미 반영된 커밋(squash·합쳐진 PR)은 앞섬으로 세지 않는다. 못 읽으면 null. */
  async summaryOf(wt: WorktreeRecord, timeoutMs: number = WT_TIMEOUTS.read): Promise<WorktreeSummary | null> {
    const project = this.store.getProject(wt.projectId);
    if (!project || !existsSync(wt.path)) return null;
    try {
      const sum = await summary(this.git, project.cwd, wt, timeoutMs);
      return sum?.ahead && await this.landed(project, wt) ? { ...sum, ahead: 0 } : sum;
    } catch { return null; }
  }
  /** 같은 끝을 되풀이해 합쳐 보지 않게 답을 기억한다(브랜치와 기준의 커밋이 그대로인 동안). */
  private readonly landedSeen = new Map<string, { key: string; as: Landed | null }>();
  private async landed(project: Project, wt: WorktreeRecord): Promise<Landed | null> {
    const refs = [`refs/heads/${wt.branch}`, ...await baseTargets(this.git, project.cwd, wt.baseRef)], key = (await Promise.all(refs.map(ref => revParse(this.git, project.cwd, ref)))).join(" "), seen = this.landedSeen.get(wt.id);
    if (seen?.key === key && seen.as) return seen.as;
    const as = await landedAs(this.git, this.store, project, wt, this.writesAllowed() && seen?.key !== key);
    if (as === "unknown") return null;
    this.landedSeen.set(wt.id, { key, as });
    return as;
  }

  /** 기록의 git 관리 폴더(`<작업본>/.git` 의 gitdir 줄). */
  adminDirOf(wt: Pick<WorktreeRecord, "path">): string | null { return adminDir(wt.path); }

  /** 기록에 진행 중인 rebase·merge 등의 표시(W9). */
  inProgressOf(wt: Pick<WorktreeRecord, "path">): string[] { return inProgress(wt.path); }

  /** 기록의 HEAD 브랜치(W9 HEAD 확인, 파일만 읽는다). detached 면 null. */
  headBranchOf(wt: Pick<WorktreeRecord, "path">): string | null { return headBranch(wt.path); }

  /** 프로젝트 폴더(본판)의 status: 경로 → 상태 글자(W9 본판 변경 감지, 상한 3초). 못 읽으면 null. */
  baseStatusOf(project: Pick<Project, "cwd">, timeoutMs: number = WT_TIMEOUTS.quick): Promise<Map<string, string> | null> {
    return baseStatus(this.git, project.cwd, timeoutMs).catch(() => null);
  }

  /** 브랜치 끝 sha(W10 done_head, 상한 3초). 못 읽으면 null. */
  branchHead(wt: WorktreeRecord, timeoutMs: number = WT_TIMEOUTS.quick): Promise<string | null> {
    const project = this.store.getProject(wt.projectId);
    return project ? revParse(this.git, project.cwd, `refs/heads/${wt.branch}`, timeoutMs).catch(() => null) : Promise.resolve(null);
  }

  /** 기록의 빌드 폴더 크기(KB, W12-2). */
  buildSizeOf(wt: Pick<WorktreeRecord, "path">): Promise<number | null> { return buildSize(this.git, wt.path).catch(() => null); }

  // ---- W11 반영(③, server/flows/worktree-merge.ts) ----

  /** ③ 반영 모듈에 넘기는 값(이 클래스의 비공개 값을 함께 쓴다). */
  mergeCtx(): MergeCtx { return { flows: this, store: this.store, git: this.git, host: this.host, now: this.now, log: this.log }; }

  /** team_merge(총괄·PM 의 도구): 잠금을 스스로 잡는 바깥 진입점. 도구 응답 글을 돌려준다(충돌도 응답 글, 그 밖의 거절은 ApiError). */
  async merge(lead: Member, input: TeamMergeInput): Promise<string> {
    const text = await teamMerge(this.mergeCtx(), lead, input);
    this.checkOverlaps(lead.projectId);
    return text;
  }

  /** 0.4.0(S5) team_merge(ask: true): 반영하지 않고 대표에게 반영 카드를 올린다. */
  askMerge(lead: Member, input: MergeAskInput): Promise<string> { return askMerge(this.mergeCtx(), lead, input); }

  private readonly overlapRuns = new Map<string, { again: boolean; done: Promise<void> }>();
  /**
   * 0.4.0(S5): 작업본끼리 겹치는 파일을 뒤에서 다시 잰다(작업본 팀장의 턴 끝과 반영 뒤). 기다리지 않는다. 도는 중에 또 부르면 끝난 뒤 한 번 더 잰다.
   * 반영 카드를 쓰지 않는 프로젝트(mergeCardsOn)에서는 하지 않는다.
   */
  checkOverlaps(projectId: string): void {
    if (this.host.closed() || !mergeCardsOn(this.store, projectId)) return;
    const running = this.overlapRuns.get(projectId);
    if (running) { running.again = true; return; }
    const run = { again: false, done: Promise.resolve() };
    this.overlapRuns.set(projectId, run);
    run.done = (async () => {
      do {
        run.again = false;
        try { await worktreeOverlaps(this.store).check(this.git, projectId, ref => { if (!this.host.closed()) this.host.notifyLead(projectId, ref); }); }
        catch (error) { if (!this.host.closed()) this.log(`[worktree] ${projectId}: overlap check failed (${(error as Error).message})`); }
      } while (run.again && !this.host.closed());
      this.overlapRuns.delete(projectId);
    })();
  }
  /** 도는 겹침 확인이 끝날 때까지 기다린다(시험). */
  async overlapsIdle(): Promise<void> { while (this.overlapRuns.size) await Promise.all([...this.overlapRuns.values()].map(run => run.done)); }

  /** '반영 기다림' 표시를 남긴다: 그 팀장이 쉬는 중이 되면 이 총괄·PM 을 깨운다(merge_member_working 으로 거절했을 때). */
  noteMergeWaiting(memberId: string, leadId: string): void {
    const leads = this.mergeWaiters.get(memberId) ?? new Set<string>();
    leads.add(leadId);
    this.mergeWaiters.set(memberId, leads);
  }

  /** '반영 기다림' 표시를 꺼내며 지운다(깨울 총괄·PM id). 없으면 빈 목록. */
  takeMergeWaiting(memberId: string): string[] {
    const leads = this.mergeWaiters.get(memberId);
    this.mergeWaiters.delete(memberId);
    return leads ? [...leads] : [];
  }

  /** '반영 기다림' 표시가 있는가. */
  hasMergeWaiting(memberId: string): boolean { return this.mergeWaiters.has(memberId); }

  /** '반영 기다림' 표시를 지운다(반영됨·팀장 닫힘·작업본이 반영할 수 없는 상태). */
  clearMergeWaiting(memberId: string): void { this.mergeWaiters.delete(memberId); }

  /** 본판 merge 한 번(일지·HEAD 재확인·merge --no-ff·실패 시 abort 와 확인). 잠금 안에서. */
  mergeIntoBase(project: Project, wt: WorktreeRecord, opts: { base: string; target: string; message: string; changed: string[]; tree: string }): Promise<MergeRun> {
    return mergeIntoBase(this.mergeCtx(), project, wt, opts);
  }

  /** 반영 일지가 남은 기록의 기동 복구(W6 기동 3). 잠금 안에서. 일지를 남겼으면(그 merge 의 git 이 아직 돈다) 30초 틱이 다시 보게 표시한다. */
  async recoverMerge(wt: WorktreeRecord): Promise<void> {
    await recoverMerge(this.mergeCtx(), wt);
    if (this.store.getWorktree(wt.id)?.mergeStartedAt != null) this.mergeJournalsPending = true;
  }

  /** 반영 뒤 맞추기(팀장이 쉬면 worktreeHold 를 세우고 applyPendingFf). 잠금 안에서. */
  fastForward(wt: WorktreeRecord): Promise<"done" | "skipped" | "dropped" | "blocked"> { return fastForwardAfterMerge(this.mergeCtx(), wt); }

  /** `git worktree repair <경로들>`(인자 없는 repair 는 효과가 없었다). 쓰기 서버만. */
  async repair(project: Project, paths: string[]): Promise<boolean> {
    if (!paths.length || !this.writesAllowed()) return false;
    const result = await this.git.run(project.cwd, ["worktree", "repair", ...paths], { read: false });
    this.git.note("worktree repair", result);
    return result.code === 0;
  }

  // ---- W4 띄우기 실패 되돌리기 ----

  /** 띄우지 못해 명부에서 빼는 팀장(abandonSpawn): 지우기 전에 state removing 을 먼저 적는다(§2). 기록이 없으면 null. */
  markAbandoned(memberId: string): WorktreeRecord | null {
    const wt = this.store.getWorktreeForMember(memberId);
    if (!wt || wt.state !== "active") return null;
    return this.store.patchWorktree(wt.id, { state: "removing" });
  }

  /** markAbandoned 뒤 잠금 안에서 force 로 지운다(unlock → remove --force → branch -D → 빈 산출물 폴더 → gone). 실패하면 kept 로 되돌린다. */
  async finishAbandoned(wt: WorktreeRecord): Promise<void> {
    if (this.skipWrites(wt.projectId, "abandon")) return;
    await this.withLock(wt.projectId, LOCK_WAIT.other, async () => {
      const fresh = this.store.getWorktree(wt.id);
      if (!fresh || fresh.state !== "removing") return;
      await this.finishRemoval(fresh, "kept", "force");
    });
    this.refreshKeptTodo(wt.projectId);
  }

  /**
   * 닫기 거래(markWorktreeClosing) 뒤: closing 이면 잠금 안에서 판정(gone/kept), removed 에서 바로 gone 이 된 것은 비어 있는 산출물 폴더를 지운다.
   */
  async afterClosed(wt: WorktreeRecord): Promise<void> {
    if (wt.state === "closing") { await this.judgeClosed(wt.id); return; }
    if (wt.state === "gone" && this.writesAllowed()) {
      const project = this.store.getProject(wt.projectId);
      if (project) await this.withLock(wt.projectId, LOCK_WAIT.other, async () => { removeOutIfEmpty(outPath(project.cwd, wt.dir)); });
    }
  }

  // ---- W12-1 닫기 ----

  /**
   * 닫기의 판정(closing 기록): 안전하면 지우고 gone, 아니면 kept(폴더·브랜치·lock 그대로). kept 면 PM 에게 깨우지 않는 알림 하나(§12-7),
   * kept 대표 할 일을 고쳐 쓴다. 잠금을 스스로 잡는다(바깥 진입점).
   */
  async judgeClosed(worktreeId: string): Promise<WorktreeState | null> {
    const first = this.store.getWorktree(worktreeId);
    if (!first || this.skipWrites(first.projectId, "close")) return null;
    const state = await this.withLock(first.projectId, LOCK_WAIT.other, () => this.judgeClosedLocked(worktreeId));
    this.refreshKeptTodo(first.projectId);
    return state;
  }

  private async judgeClosedLocked(worktreeId: string): Promise<WorktreeState | null> {
    const wt = this.store.getWorktree(worktreeId);
    if (!wt) return null;
    const alive = !!(wt.memberId && this.store.getMember(wt.memberId));
    if (wt.state === "removed" && !alive) {
      removeOutIfEmpty(outPath(this.store.requireProject(wt.projectId).cwd, wt.dir));
      return this.store.patchWorktree(wt.id, { state: "gone", removedAt: this.now() }).state;
    }
    if (wt.state !== "closing" && !(wt.state === "active" && !alive)) return wt.state;
    const outcome = await this.removeWorktree(wt, "safe");
    if (outcome.removed) return outcome.state;
    // 지우다 실패해 되돌렸거나(§12-3), 폴더는 지웠는데 브랜치가 남아 removing 으로 둔 것(기동 복구가 마저 한다)은 kept 로 적지 않는다.
    if (outcome.reason !== "unsafe") return this.store.getWorktree(wt.id)?.state ?? null;
    const kept = this.store.patchWorktree(wt.id, { state: "kept" });
    const judge = outcome.judge;
    // 수가 모두 0 이어도 남는 까닭(떼어진 HEAD·진행 중 표시·중첩·lock 등)이 있으니 판정 까닭을 한 줄 덧붙인다.
    this.host.notifyLead(wt.projectId, textRef("worktree.kept_on_close", {
      name: wt.memberName, id: wt.id, ahead: String(judge?.ahead ?? "?"), dirty: String(judge?.dirty ?? "?"), ignored: String(judge?.ignored.length ?? 0),
      reasons: keepReasonsParam(judge?.reasons ?? []),
    }), { news: true });
    return kept.state;
  }

  // ---- W12-2 정리 단계 ----

  /**
   * 30초 틱의 10분 간격 단계(worktree_sweep). 잠든 지 72시간 넘은 팀장의 안전한 작업본을 치우고(removed), 빌드 폴더 크기를 재고,
   * 오래 남은 closing·팀장 없는 active·removed 를 마저 판정한다. force 면 간격을 무시한다(시험·디스크 부족).
   */
  async sweep(options: { now?: number; force?: boolean; ignoreAge?: boolean; projectId?: string; awakeIdle?: boolean } = {}): Promise<void> {
    const now = options.now ?? this.now();
    if (!options.force && now - this.lastSweep < 10 * 60_000) return;
    this.lastSweep = now;
    if (this.host.closed()) return;
    // 닫은 팀장의 남은 폴더(kept)는 나중에 PR 로 합쳐질 수 있어 하루 한 번 다시 본다.
    const daily = options.ignoreAge || now - this.lastDaily >= DAILY_MS;
    if (daily && !options.projectId) this.lastDaily = now;
    const records = this.store.listAllWorktrees(["active", "closing", "removed", "removing", ...(daily ? ["kept" as const] : [])]).filter(r => !options.projectId || r.projectId === options.projectId);
    for (const wt of records) {
      if (this.host.closed()) return;
      if (this.skipWrites(wt.projectId, "sweep")) continue;
      const member = wt.memberId ? this.store.getMember(wt.memberId) : null;
      try {
        if (wt.state === "removing") {
          // 휴지 자리로 옮긴 뒤 git 기록 지우기가 실패해 남은 것(finishRemoval: 폴더는 이미 없다)을 마저 한다. 잠금을 잡은 뒤에도 removing 이면
          // 도는 지우기가 없다. 폴더가 남은 removing(띄우기 실패 되돌리기 직전, 기동 전의 멈춤)은 그 길과 기동 복구가 맡는다.
          if (existsSync(wt.path)) continue;
          await this.withLock(wt.projectId, LOCK_WAIT.other, async () => {
            const fresh = this.store.getWorktree(wt.id);
            if (fresh?.state === "removing" && !existsSync(fresh.path)) await this.recoverRemoving(fresh);
          });
          this.refreshKeptTodo(wt.projectId);
          continue;
        }
        // 여러 번 치우지 못한 폴더는 간격을 두고 다시 해 본다.
        if (!options.force && !options.ignoreAge && now < (this.removeFailures.get(wt.id)?.next ?? 0)) continue;
        if (wt.state === "kept") {
          // 폴더를 손으로 지웠어도 본다: 그때는 브랜치만 보고, 합쳐졌으면 기록을 닫는다. 디스크가 떨어져 프로젝트 폴더가 없으면 건너뛴다.
          if (!existsSync(this.store.requireProject(wt.projectId).cwd)) continue;
          await this.withLock(wt.projectId, LOCK_WAIT.other, async () => {
            const fresh = this.store.getWorktree(wt.id);
            if (fresh?.state === "kept") await this.removeWorktree(fresh, "safe");
          });
          this.refreshKeptTodo(wt.projectId);
          continue;
        }
        if (wt.state === "closing" ? now - wt.updatedAt >= CLOSING_STALE_MS : !member) { await this.judgeClosed(wt.id); continue; }
        if (wt.state === "removed" && member && existsSync(wt.path)) { await this.finishRemake(wt, member); continue; }
        if (wt.state !== "active" || !member) continue;
        const idle = options.awakeIdle ? member.status !== "working" : member.status === "asleep";
        if (!idle || (!options.ignoreAge && now - lastActive(wt, member) < SWEEP_IDLE_MS)) continue;
        if (this.host.sessionBusy(member.id) || this.host.wakeQueued(member.id)) continue;
        await this.withLock(wt.projectId, LOCK_WAIT.other, async () => {
          // 잠금을 잡은 뒤 다시 본다(깨우기·턴 시작과 겹치지 않게).
          const fresh = this.store.getWorktree(wt.id), current = this.store.getMember(member.id);
          if (!fresh || fresh.state !== "active" || !current) return;
          const stillIdle = options.awakeIdle ? current.status !== "working" : current.status === "asleep";
          if (!stillIdle || this.host.sessionBusy(current.id) || this.host.wakeQueued(current.id)) return;
          const outcome = await this.removeWorktree(fresh, "safe");
          if (outcome.removed) this.host.activity(current.id, textRef("worktree.swept", { dir: fresh.dir }));
        });
      } catch (error) { this.log(`[worktree] sweep ${wt.id}: ${(error as Error).message}`); }
    }
    if (daily) for (const project of this.store.listProjects()) {
      if (this.host.closed()) return;
      if ((!options.projectId || project.id === options.projectId) && this.store.listWorktrees(project.id).length && !this.skipWrites(project.id, "refs")) {
        await pruneMergedRefs(this.git, project.cwd, now);
        pruneLeftFiles(project.cwd, this.closedOutputs(project), now);
      }
    }
    if (!options.projectId) {
      await recheckBlocked(this.mergeCtx());
      // 나눌 수 없던 프로젝트가 그사이 git 저장소가 됐거나 브랜치로 돌아왔을 수 있다. 폴더를 청할 길이 없는 팀장만 있으면 다시 볼 때가 여기뿐이다.
      for (const project of this.store.listProjects()) if (!this.host.closed() && !project.archived && !this.store.getWorktreeAuto(project.id)?.ok) await this.refreshEligibility(project.id);
    }
    // 지난번에 다 비우지 못한 휴지 자리(시간 초과·서버 재시작)를 마저 비운다. 휴지 자리에 든 것은 이미 지우기로 판정한 것이다.
    if (!this.host.closed()) {
      for (const project of this.store.listProjects()) {
        if ((!options.projectId || project.id === options.projectId) && trashEntries(project.cwd).length && !this.skipWrites(project.id, "trash")) this.purgeTrash(project);
      }
    }
    if (!this.host.closed()) await this.measureBuilds(now).catch(error => this.log(`[worktree] build size: ${(error as Error).message}`));
  }

  /** 다시 만들다 멈춘 폴더(기록은 치워 둠, 폴더는 있음)가 깨울 일 없이 남지 않게 쉬는 때 마저 한다: 덜 풀린 것은 치우고, 다 풀린 것은 준비까지 마쳐 여느 폴더로 돌린다. */
  private async finishRemake(wt: WorktreeRecord, member: Member): Promise<void> {
    if (!this.resting(member)) return;
    await this.withLock(wt.projectId, LOCK_WAIT.other, async () => {
      const fresh = this.store.getWorktree(wt.id), project = this.store.getProject(wt.projectId);
      if (!project || fresh?.state !== "removed" || !this.resting(this.store.getMember(member.id) ?? member)) return;
      const left = await leftoverOf(this.git, project, fresh);
      if (left === "half") await this.dropHalf(project, fresh);
      else if (left === "ready") await this.recreate(project, fresh, "removed");
    });
  }

  private async measureBuilds(now: number): Promise<void> {
    const due = this.store.listAllWorktrees(["active"]).filter(r => existsSync(r.path) && now - (r.lastBuildAt ?? 0) >= BUILD_MEASURE_MS)
      .sort((a, b) => (a.lastBuildAt ?? 0) - (b.lastBuildAt ?? 0)).slice(0, BUILD_MEASURE_PER_TICK);
    for (const wt of due) {
      const kb = await buildSize(this.git, wt.path).catch(() => null);
      if (this.store.getWorktree(wt.id)) this.store.patchWorktree(wt.id, { lastBuildAt: now, ...(kb !== null ? { lastBuildKb: kb } : {}) });
    }
  }

  // ---- kept 대표 할 일 ----

  /** 프로젝트마다 kept 수를 대표 할 일 하나로 고쳐 쓴다. 0 이 되면 닫는다. 대표가 끝냈거나 지웠으면 그 뒤에 새로 남은 폴더가 생겼을 때만 다시 만든다. */
  refreshKeptTodo(projectId: string): void {
    try {
      const project = this.store.getProject(projectId);
      const map = this.store.loadApiRecovery<Record<string, string>>(KEPT_TODO_KEY) ?? {};
      const seen = this.store.loadApiRecovery<Record<string, string[]>>(KEPT_SEEN_KEY) ?? {};
      const ids = project ? this.store.listWorktrees(projectId, ["kept"]).map(wt => wt.id) : [], count = ids.length;
      const remember = () => { if (seen[projectId]?.join() !== ids.join()) { seen[projectId] = ids; this.store.saveApiRecovery(KEPT_SEEN_KEY, seen); } };
      const openId = map[projectId];
      const open = openId ? this.store.getTodo(openId) : null;
      if (!count) {
        if (open && !open.done) this.store.closeTodo(open.id, { outcome: "done", reason: this.store.renderText(textRef("worktree.kept_todo_closed")), by: SYSTEM_WHO });
        if (openId) { delete map[projectId]; this.store.saveApiRecovery(KEPT_TODO_KEY, map); }
        if (seen[projectId]) { delete seen[projectId]; this.store.saveApiRecovery(KEPT_SEEN_KEY, seen); }
        return;
      }
      const title = this.store.renderText(textRef("worktree.kept_todo", { project: project!.name, count: String(count) }));
      const detail = this.store.renderText(textRef("worktree.kept_todo_detail"));
      if (open && !open.done) { this.store.updateTodo(open.id, { title, detail }); remember(); return; }
      // 목록이 없으면(예전 서버가 만든 할 일) 지금 남은 것은 이미 알린 것이다.
      if (openId && ids.every(id => (seen[projectId] ?? ids).includes(id))) { if (!seen[projectId]) remember(); return; }
      const todo = this.store.createTodo({ projectId, who: SYSTEM_WHO, title, detail });
      map[projectId] = todo.id;
      this.store.saveApiRecovery(KEPT_TODO_KEY, map);
      remember();
    } catch (error) { this.log(`[worktree] kept todo: ${(error as Error).message}`); }
  }

  /** 디스크 할 일 상세에 덧붙일 줄(W12-3). 살아 있는 기록이 있는 프로젝트가 없으면 null(디스크 할 일 글은 지금과 같다). */
  diskTodoExtra(): ServerTextRef | null {
    const live = this.store.listAllWorktrees(LIVE_STATES);
    if (!live.length) return null;
    const kept = live.filter(r => r.state === "kept").length;
    const top = live.filter(r => (r.lastBuildKb ?? 0) > 0).sort((a, b) => (b.lastBuildKb ?? 0) - (a.lastBuildKb ?? 0)).slice(0, 3)
      .map(r => `${r.memberName}(${r.dir}) ${gbText((r.lastBuildKb ?? 0) * 1024)}`);
    return textRef("worktree.disk_todo_extra", { kept: String(kept), top: top.length ? top.join(", ") : "-" });
  }

  // ---- 닫은 팀장의 산출물 자리 ----

  /** 쓰는 이가 없는 산출물 자리의 이름(`.worktrees/.out/<이름>`): 살아 있는 기록의 것이 아닌 것. */
  private closedOutputs(project: Pick<Project, "id" | "cwd">): string[] {
    const live = new Set(this.store.listWorktrees(project.id, LIVE_STATES).map(r => r.dir));
    try { return readdirSync(join(project.cwd, WORKTREES_DIR, OUT_DIR), { withFileTypes: true }).filter(entry => entry.isDirectory() && !live.has(entry.name)).map(entry => entry.name); } catch { return []; }
  }
  /** 닫은 팀장들이 남긴 산출물의 수와 크기(앱 설정의 한 줄). 없으면 null. */
  private outputsOf(project: Pick<Project, "id" | "cwd">): WorktreeOutputs | null {
    const dirs = this.closedOutputs(project).map(dir => outPath(project.cwd, dir)), files = dirs.reduce((sum, dir) => sum + countFiles(dir), 0);
    return files ? { folders: dirs.filter(dir => countFiles(dir) > 0).length, files, kb: Math.ceil(dirs.reduce((sum, dir) => sum + dirBytes(dir, 1024 ** 4), 0) / 1024) } : null;
  }
  /** 앱 버튼(POST …/worktrees/outputs/clear): 닫은 팀장들의 산출물 자리를 비운다. 자료에 올린 것은 서버가 따로 가진 사본이라 그대로다. 잠금을 스스로 잡는다. */
  async clearOutputs(projectId: string): Promise<WorktreeOutputs> {
    const project = this.store.requireProject(projectId);
    this.requireWrites();
    return this.withLock(projectId, LOCK_WAIT.other, async () => {
      const before = this.outputsOf(project) ?? { folders: 0, files: 0, kb: 0 };
      this.purgeTrash(project, this.closedOutputs(project).flatMap(dir => moveToTrash(project.cwd, outPath(project.cwd, dir), `${dir}-out`, this.now()) ?? []));
      return before;
    });
  }

  // ---- 프로젝트 폴더 바꾸기 ----

  /**
   * 프로젝트 폴더를 바꾸기 전에: 쉬는 팀장의 잃을 것 없는 폴더를 치우고, 그래도 남은 것이 있으면 그 이름과 함께 거절한다. 앞 폴더가 이미 사라졌으면(폴더째 옮겼다) 치울 것이 없다.
   * 폴더는 치웠지만 브랜치에 합치지 않은 커밋이 있는 것도 남은 것이다: 그 브랜치는 앞 저장소에만 있다. 새 폴더에 그 브랜치가 있으면(폴더째 옮긴 저장소) 남은 것이 아니다.
   */
  async readyToMove(project: Project, to: string): Promise<void> {
    if (!this.store.liveWorktreeCount(project.id)) return;
    const moved = !existsSync(project.cwd);
    if (!moved && this.writesAllowed()) await this.sweep({ force: true, ignoreAge: true, projectId: project.id });
    const left: string[] = [];
    for (const wt of this.store.listWorktrees(project.id, LIVE_STATES)) if (moved ? wt.state !== "removed" && !await branchExists(this.git, to, wt.branch) : wt.state !== "removed" || existsSync(wt.path) || await branchExists(this.git, project.cwd, wt.branch)) left.push((wt.memberId && this.store.getMember(wt.memberId)?.name) || wt.memberName);
    if (left.length) throw new ApiError(409, `${ERROR_CODES.worktree_project_move_unsupported.ko}: ${left.slice(0, 10).join(", ")}${left.length > 10 ? ", …" : ""}`, "worktree_project_move_unsupported");
  }
  /**
   * 프로젝트 폴더를 바꾼 뒤(자격을 다시 본 뒤): 기록과, 그 폴더에서 세션을 연 팀장의 cwd 를 새 폴더 기준으로 옮긴다. 폴더째 옮긴 저장소면 git 연결도 고친다.
   * 새 폴더에서 나눌 수 없으면 폴더 없는 기록은 끝내고 그 팀장은 프로젝트 폴더에서 연다. 깨울 때 이을 대화를 그 자리에서 찾지 못하면 새 세션으로 열린다(orchestrator).
   */
  async followMove(project: Project, from: string): Promise<void> {
    const live = this.store.listWorktrees(project.id, LIVE_STATES);
    if (!live.length) return;
    const on = this.store.worktreeModeOn(project.id), base = this.store.getWorktreeMode(project.id).base;
    await this.withLock(project.id, LOCK_WAIT.other, async () => {
      const paths: string[] = [];
      for (const first of live) {
        const wt = this.store.getWorktree(first.id);
        if (!wt) continue;
        const member = wt.memberId ? this.store.getMember(wt.memberId) : null, inside = !!member && member.cwd === wt.path, path = worktreePath(project.cwd, wt.dir);
        if (!on && !existsSync(path)) {
          this.store.patchWorktree(wt.id, { state: "gone", removedAt: this.now() });
          if (inside) this.store.patchMember(member!.id, { cwd: project.cwd });
          continue;
        }
        this.store.moveWorktree(wt.id, path);
        if (base && !await branchExists(this.git, project.cwd, wt.baseRef)) this.store.patchWorktree(wt.id, { baseRef: base });
        if (inside) this.store.patchMember(member!.id, { cwd: path });
        if (existsSync(path)) paths.push(path);
        else moveOutputs(outPath(from, wt.dir), outPath(project.cwd, wt.dir));
      }
      const broken = paths.filter(path => !linkHealthy(path));
      if (broken.length) await this.repair(project, broken);
    });
  }

  // ---- W12-4 보관하고 치우기 ----

  /** 앱 버튼(POST …/worktrees/:wid/archive). kept 만. 잠금을 스스로 잡는다. */
  async archive(projectId: string, worktreeId: string, confirm: boolean): Promise<WorktreeArchiveResult> {
    const wt = this.store.getWorktree(worktreeId);
    if (!wt || wt.projectId !== projectId) throw wtError(404, "worktree_not_found");
    this.requireWrites();
    const result = await this.withLock(projectId, LOCK_WAIT.other, async () => {
      const fresh = this.store.getWorktree(worktreeId)!;
      if (fresh.state !== "kept") throw wtError(409, "worktree_archive_not_kept");
      return this.archiveWorktree(fresh, confirm);
    });
    this.refreshKeptTodo(projectId);
    return result;
  }

  /**
   * 보관 커밋·ref 를 남기고 지운다(W12-4). 안에 다른 작업본이나 내용을 보관할 수 없는 git 저장소(독립 저장소·잃을 것이 있는 서브모듈)가 있으면
   * confirm 이어도 worktree_nested 로 거절한다. 임시 index 로 read-tree HEAD → add -A → 50MB 넘는 미추적 파일 빼기 → write-tree →
   * (다르거나 브랜치 끝이 HEAD 밖이면) commit-tree(부모 HEAD, 필요하면 브랜치 끝) → base 의 조상이 아니면 refs/iamceo/archive/<dir>-<YYYYMMDD-HHmm>
   * → removeWorktree(archive). 잠금 안에서.
   */
  async archiveWorktree(wt: WorktreeRecord, confirm: boolean): Promise<WorktreeArchiveResult> {
    this.assertLocked(wt.projectId);
    if (wt.state !== "kept") throw wtError(409, "worktree_archive_not_kept");
    this.requireWrites();
    const project = this.store.requireProject(wt.projectId);
    const presence = worktreePresence(wt.path), present = presence === "linked";
    if (presence === "broken") throw wtError(409, "worktree_link_broken");
    const outFiles = countFiles(outPath(project.cwd, wt.dir));
    let commit: string | null;
    if (present) {
      const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.read) ?? [];
      const nested = entries.filter(e => realish(e.path) !== realish(wt.path) && isInside(realish(e.path), realish(wt.path))).map(e => e.path);
      // 보관 커밋에는 안의 git 저장소가 gitlink 한 줄로만 들어가고, --force 지우기는 그 .git(서브모듈은 관리 폴더의 modules/*)까지 지운다.
      // 그 커밋·변경을 잃을 수 있는 것은 confirm 으로도 넘기지 않고 대표가 먼저 옮기거나 정리하게 한다(중첩 작업본과 같은 거절).
      nested.push(...(await this.localRepos(wt)).map(rel => join(wt.path, rel)));
      if (nested.length) throw new ApiError(409, `${ERROR_CODES.worktree_nested.ko}: ${nested.join(", ")}`, "worktree_nested");
      const now = await ignoredFingerprint(this.git, wt.path);
      const changed = changedIgnored(wt.setup?.fingerprint, now);
      // 지문이 없는 받아들인 기록은 무시 파일 전부를 알린다.
      const ignored = [...(changed ?? (now && now !== "uncountable" ? Object.keys(now) : ["…"])), ...(await madeInBuilds(this.git, wt.path) ?? ["…"])];
      const largeFiles = await this.largeUntracked(wt.path);
      if (!confirm && (ignored.length || largeFiles.length)) throw new WorktreeArchiveRefused({ ignored: ignored.slice(0, 200), largeFiles, outFiles });
      commit = await this.archiveCommit(project, wt, largeFiles);
    } else commit = await revParse(this.git, project.cwd, `refs/heads/${wt.branch}`);
    if (!commit) throw wtError(500, "worktree_remove_failed");
    const ancestor = await this.git.run(project.cwd, ["merge-base", "--is-ancestor", commit, `refs/heads/${wt.baseRef}`]);
    let archiveRef = commit;
    if (ancestor.code !== 0) {
      const ref = await saveRef(this.git, project.cwd, "archive", wt.dir, commit, this.now());
      if (!ref) throw wtError(500, "worktree_remove_failed");
      archiveRef = ref;
    }
    const outcome = await this.removeWorktree(wt, "archive", { archiveRef });
    if (!outcome.removed) throw wtError(409, "worktree_remove_failed");
    return { id: wt.id, state: outcome.state, archiveRef, outFiles: outcome.outLeft };
  }

  private async largeUntracked(path: string): Promise<string[]> {
    const status = await this.git.run(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
    if (status.code !== 0) return [];
    const out: string[] = [];
    for (const entry of status.stdout.split("\0")) {
      if (!entry.startsWith("?? ")) continue;
      const rel = entry.slice(3);
      try { if (statSync(join(path, rel)).size > ARCHIVE_LARGE_BYTES) out.push(rel); } catch { /* 그사이 지워졌다 */ }
    }
    return out;
  }

  private async archiveCommit(project: Project, wt: WorktreeRecord, large: string[]): Promise<string | null> {
    const index = join(this.host.home, "run", `wt-${wt.id}.idx`);
    try {
      mkdirSync(dirname(index), { recursive: true, mode: 0o700 });
      const env = { GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: "IAMCEO", GIT_AUTHOR_EMAIL: "iamceo@localhost", GIT_COMMITTER_NAME: "IAMCEO", GIT_COMMITTER_EMAIL: "iamceo@localhost" };
      const step = async (args: string[]) => {
        const result = await this.git.run(wt.path, args, { read: false, env, timeoutMs: WT_TIMEOUTS.merge });
        this.git.note(`archive ${args[0]}`, result);
        return result;
      };
      if ((await step(["read-tree", "HEAD"])).code !== 0) return null;
      if ((await step(["add", "-A"])).code !== 0) return null;
      for (const rel of large) await step(["rm", "--cached", "-q", "--", rel]);
      const tree = await step(["write-tree"]);
      if (tree.code !== 0) return null;
      const head = await revParse(this.git, wt.path, "HEAD");
      const headTree = await this.git.run(wt.path, ["rev-parse", "HEAD^{tree}"]);
      if (!head) return null;
      // HEAD 가 브랜치 끝을 담고 있지 않으면(떼어진 옛 판·다른 브랜치) 브랜치 끝을 둘째 부모로 넣는다: 브랜치는 보관 뒤 지우므로
      // 브랜치에만 있던 커밋도 보관 ref 에 남아야 한다.
      const parents = [head];
      const tip = await revParse(this.git, project.cwd, `refs/heads/${wt.branch}`, WT_TIMEOUTS.read);
      if (tip && tip !== head && (await this.git.run(project.cwd, ["merge-base", "--is-ancestor", tip, head], { timeoutMs: WT_TIMEOUTS.read })).code !== 0) parents.push(tip);
      if (parents.length === 1 && headTree.stdout.trim() === tree.stdout.trim()) return head;
      const message = this.store.renderText(textRef("worktree.archive_commit", { name: wt.memberName }));
      const committed = await step(["commit-tree", tree.stdout.trim(), ...parents.flatMap(p => ["-p", p]), "-m", message]);
      return committed.code === 0 ? committed.stdout.trim() || null : null;
    } finally { unlinkQuiet(index); }
  }

  /**
   * 보관 커밋에 내용이 들어가지 않는 작업본 안 git 저장소(작업본 기준 상대 경로): 추적하지 않는 독립 저장소 전부(status 의 `?? x/` 가운데 x/.git 이
   * 있는 것), 그리고 초기화된 서브모듈·팀장이 커밋해 넣은 저장소(base 와 견준 index 의 gitlink) 가운데 커밋 안 한 변경이 있거나 HEAD 가 원격 추적
   * ref 어디에도 없는 것(--force 로 지우면 그 .git 과 함께 커밋을 잃는다).
   */
  private async localRepos(wt: WorktreeRecord): Promise<string[]> {
    const out = new Set<string>();
    const status = await this.git.run(wt.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
    if (status.code === 0) {
      for (const entry of status.stdout.split("\0")) {
        if (!entry.startsWith("?? ") || !entry.endsWith("/")) continue;
        const rel = entry.slice(3, -1);
        if (existsOrLink(join(wt.path, rel, ".git"))) out.add(rel);
      }
    }
    const gitlinks = new Set(initializedSubmodules(wt.path));
    // `:<옛 모드> <새 모드> <옛 sha> <새 sha> <상태>\0<경로>\0` 꼴. 바뀐 경로만 나오므로 큰 저장소에서도 짧다.
    const raw = await this.git.run(wt.path, ["diff-index", "--cached", "-z", "--raw", "--no-renames", `refs/heads/${wt.baseRef}`], { timeoutMs: WT_TIMEOUTS.read });
    if (raw.code === 0) {
      const parts = raw.stdout.split("\0");
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const rel = parts[i + 1]!;
        if (parts[i]!.split(" ")[1] === "160000" && existsOrLink(join(wt.path, rel, ".git"))) gitlinks.add(rel);
      }
    }
    for (const rel of gitlinks) {
      const sub = join(wt.path, rel);
      const changes = await this.git.run(sub, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
      const pushed = await this.git.run(sub, ["for-each-ref", "--count=1", "--contains", "HEAD", "--format=%(refname)", "refs/remotes"], { timeoutMs: WT_TIMEOUTS.read });
      if (changes.code !== 0 || changes.stdout !== "" || pushed.code !== 0 || !pushed.stdout.trim()) out.add(rel);
    }
    return [...out];
  }

  // ---- W12-3·5 프로젝트 보관·삭제 ----

  /** 프로젝트 보관(beforeProjectPatch archived): 일하는 중이 아닌 팀장의 안전한 작업본을 시간 조건 없이 치운다. */
  async onProjectArchived(projectId: string): Promise<void> {
    if (this.skipWrites(projectId, "archive")) return;
    await this.sweep({ force: true, ignoreAge: true, awakeIdle: true, projectId });
  }

  /** 디스크 부족(system-watch low 단계 진입): 잠든 팀장의 안전한 작업본을 시간 조건 없이 치운다. */
  async onDiskLow(): Promise<void> {
    await this.sweep({ force: true, ignoreAge: true });
    await this.clearBuilds();
  }

  /** 0.4.0: 치울 수 없는(합치지 않은) 폴더 가운데 잠든 팀장의 것은 빌드 결과만 비운다. 일은 그대로 남고 다음 빌드가 오래 걸린다. */
  private async clearBuilds(): Promise<void> {
    for (const wt of this.store.listAllWorktrees(["active", "kept"])) {
      if (this.host.closed()) return;
      if (!existsSync(wt.path) || this.skipWrites(wt.projectId, "builds")) continue;
      try {
        await this.withLock(wt.projectId, LOCK_WAIT.other, async () => {
          const fresh = this.store.getWorktree(wt.id), project = this.store.getProject(wt.projectId), member = fresh?.memberId ? this.store.getMember(fresh.memberId) : null;
          if (!project || !fresh || fresh.state !== wt.state || (member ? !this.resting(member) : fresh.state !== "kept")) return;
          // git 연결이 끊긴 폴더에서는 git 이 본판을 보고 답한다. 본판에서 복제한 node_modules 는 지워도 비는 자리가 거의 없고 깨울 때 다시 넣어야 하므로 둔다.
          if (worktreePresence(fresh.path) !== "linked") return;
          const dirs = (await clearableBuilds(this.git, fresh.path)).filter(rel => !fresh.setup?.cloned.includes(rel));
          if (!dirs.length || !await stopProgramsIn(this.store, fresh.path)) return;
          const cleared: string[] = [], moved = dirs.flatMap((rel, i) => { const to = moveToTrash(project.cwd, join(fresh.path, rel), `${fresh.dir}-build-${i}`, this.now()); if (to) cleared.push(rel); return to ?? []; });
          this.purgeTrash(project, moved);
          if (moved.length) this.store.patchWorktree(fresh.id, { lastBuildAt: null, lastBuildKb: 0, ...(fresh.setup && member ? { setup: { ...fresh.setup, cleared: [...new Set([...fresh.setup.cleared ?? [], ...cleared])] } } : {}) });
        });
      } catch (error) { this.log(`[worktree] clear builds ${wt.id}: ${(error as Error).message}`); }
    }
  }

  /**
   * 프로젝트 삭제 전(IAMCEO 데이터를 지우기 전): 기록마다 안전하면 지우고, 아니면 unlock 만 해 보통 git 작업본으로 남긴다.
   * 기록이 없으면 null(삭제 응답은 지금과 같다).
   */
  async beforeProjectDelete(projectId: string): Promise<ProjectDeleteWorktrees | null> {
    const live = this.store.listWorktrees(projectId, LIVE_STATES);
    if (!live.length) return null;
    // 남긴 것이 있으면 삭제 응답에 그 수를 보고 언어로 싣는다(§12-7 textRef).
    const result = (removed: number, left: number, branches: string[] = []): ProjectDeleteWorktrees => {
      const notes = [...(left ? [textRef("worktree.delete_left", { left: String(left), removed: String(removed) })] : []),
        ...(branches.length ? [textRef("worktree.delete_branches", { count: String(branches.length), names: branches.join(", ") })] : [])];
      return { removed, left, ...(notes.length ? { note: notes.map(note => this.store.renderText(note)).join("\n") } : {}) };
    };
    if (this.skipWrites(projectId, "delete")) return result(0, live.length);
    const project = this.store.requireProject(projectId);
    return this.withLock(projectId, LOCK_WAIT.other, async () => {
      let removed = 0, left = 0;
      // 폴더는 이미 없는데 지우지 않은 브랜치: 합치지 않은 일이 거기에만 있을 수 있어 이름을 알린다.
      const branches: string[] = [];
      for (const first of live) {
        let wt = this.store.getWorktree(first.id)!;
        if (wt.state === "removing") wt = await this.recoverRemoving(wt);
        if (!existsSync(wt.path)) {
          if (wt.state !== "removed") { await this.git.run(project.cwd, ["worktree", "remove", "--force", wt.path], { read: false }); }
          if (await branchState(this.git, project.cwd, wt.branch) !== "absent") {
            if ((await this.git.run(project.cwd, ["merge-base", "--is-ancestor", `refs/heads/${wt.branch}`, `refs/heads/${wt.baseRef}`])).code === 0) await this.git.run(project.cwd, ["branch", "-D", wt.branch], { read: false });
            else branches.push(wt.branch);
          }
          removed++;
          continue;
        }
        const outcome = await this.removeWorktree(wt, "safe");
        if (outcome.removed) { removed++; continue; }
        await this.git.run(project.cwd, ["worktree", "unlock", wt.path], { read: false });
        left++;
      }
      // 지운 작업본의 빈 산출물 폴더도 치운다(파일이 남았으면 그대로, §12-4).
      for (const wt of live) removeOutIfEmpty(outPath(project.cwd, wt.dir));
      this.log(`[worktree] project ${projectId} deleted: removed ${removed}, left ${left} as plain git worktrees`);
      return result(removed, left, branches);
    });
  }

  // ---- W6 기동 ----

  /**
   * 서버 기동 때(쓰기 서버만, 기록이 있거나 켜진 프로젝트, 잠금 안에서 차례대로): 0 repair·다시 잠그기, 1 removing 복구, 2 closing·팀장 없는 active →
   * gone/kept, 팀장 없는 removed → gone, 3 반영 일지(③. 그 merge 의 git 이 아직 돌면 일지를 두고 30초 틱이 다시 본다), 4 자기 lock 이 걸렸는데
   * 기록이 없는 작업본 → kept 로 받아들임(그 밖은 손대지 않음), 5 휴지 자리 비우기.
   */
  async recoverOnStartup(): Promise<void> {
    const projects = this.startupProjects();
    for (const projectId of projects) {
      if (this.skipWrites(projectId, "startup")) continue;
      const project = this.store.getProject(projectId);
      if (!project) continue;
      try {
        await this.withLock(projectId, LOCK_WAIT.other, () => this.recoverProject(project));
      } catch (error) { this.log(`[worktree] startup ${projectId}: ${(error as Error).message}`); }
      this.refreshKeptTodo(projectId);
    }
  }

  /** 기동 점검할 프로젝트: 살아 있는 기록·반영 일지가 있거나 켜진 프로젝트. */
  private startupProjects(): Set<string> {
    return new Set<string>([...this.store.listAllWorktrees(LIVE_STATES).map(r => r.projectId),
      ...this.store.listAllWorktrees().filter(r => r.mergeStartedAt !== null).map(r => r.projectId),
      ...this.store.listProjects().filter(p => this.store.worktreeModeOn(p.id)).map(p => p.id)]);
  }

  /** 기동 점검할 것이 있는가(없으면 기동 순서는 지금과 같다: 기다림도 끼지 않는다). */
  hasStartupWork(): boolean { return this.startupProjects().size > 0; }

  /**
   * 반영 일지 다시 보기(30초 틱): 일지가 남은 기록(서버가 반영 중 다시 켜졌는데 그 merge 의 git 이 아직 돌아 기동 복구가 일지를 남긴 것)을
   * 잠금 안에서 recoverMerge 로 다시 본다. 잠금이 바쁘면 다음 틱에 한다. 이 서버 안의 반영은 같은 잠금 안에서 일지를 지우고 끝나므로,
   * 잠금을 잡은 뒤에 남은 일지는 늘 앞 서버의 것이다. 일지가 없으면 git 을 부르지 않는다. 쓰기 서버만.
   */
  async recheckMerges(): Promise<void> {
    if (!this.mergeJournalsPending || this.mergeRecheckRunning || this.host.closed()) return;
    this.mergeJournalsPending = false;
    const journals = this.store.listAllWorktrees().filter(r => r.mergeStartedAt !== null);
    if (!journals.length) return;
    this.mergeRecheckRunning = true;
    try {
      for (const first of journals) {
        if (this.host.closed() || this.skipWrites(first.projectId, "merge recheck")) continue;
        try {
          await this.withLock(first.projectId, MERGE_RECHECK_LOCK_WAIT_MS, async () => {
            const wt = this.store.getWorktree(first.id);
            if (wt && wt.mergeStartedAt !== null) await this.recoverMerge(wt);
          });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === "worktree_busy")) this.log(`[worktree] merge recheck ${first.id}: ${(error as Error).message}`);
        }
        // 잠금이 바빴거나 git 이 아직 돌아 일지가 남았으면 다음 틱에 다시 본다.
        if (this.store.getWorktree(first.id)?.mergeStartedAt != null) this.mergeJournalsPending = true;
      }
    } finally { this.mergeRecheckRunning = false; }
  }

  /** 서버 종료: 작업본 잠금 안에서 도는 일(반영·지우기·만들기)이 끝나기를 상한까지 기다린다. 다 끝났으면 참. */
  drainLocks(timeoutMs: number): Promise<boolean> { return this.locks.drain(timeoutMs); }

  private async recoverProject(project: Project): Promise<void> {
    // 0. 경로가 옮겨진 기록(복원 relocate)은 repair, 잠금이 풀린 것은 다시 잠근다.
    const live = this.store.listWorktrees(project.id, LIVE_STATES);
    const broken = live.filter(r => existsSync(r.path) && !linkHealthy(r.path)).map(r => r.path);
    if (broken.length) await this.repair(project, broken);
    for (const wt of live) if (wt.state !== "removing" && existsSync(wt.path)) await this.relock(wt);
    // 1. 지우는 중
    for (const wt of this.store.listWorktrees(project.id, ["removing"])) await this.recoverRemoving(wt);
    // 2. 닫는 중·팀장 없는 기록
    for (const wt of this.store.listWorktrees(project.id, ["closing", "active", "removed"])) {
      const alive = !!(wt.memberId && this.store.getMember(wt.memberId));
      if (wt.state === "closing" || !alive) await this.judgeClosedLocked(wt.id);
    }
    // 2-1. 치운 폴더를 다시 만들다 앞 서버가 꺼진 것: 덜 풀린 것만 치운다. 다 풀린 것은 깨울 때나 다음 정리가 준비부터 이어 한다.
    for (const wt of this.store.listWorktrees(project.id, ["removed"])) if (existsSync(wt.path) && await leftoverOf(this.git, project, wt) === "half") await this.dropHalf(project, wt);
    // 3. 반영 일지가 남은 기록(반영 중 서버가 죽었다): 본판을 보고 성공을 마저 적거나 되돌리거나, 사람이 손댔으면 알리기만 한다(③ recoverMerge).
    for (const wt of this.store.listWorktrees(project.id).filter(r => r.mergeStartedAt !== null)) {
      try { await this.recoverMerge(wt); } catch (error) { this.log(`[worktree] merge recovery ${wt.id}: ${(error as Error).message}`); }
    }
    // 4. 자기 lock 이 걸렸는데 기록이 없는 작업본 → kept 로 받아들인다.
    const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.read) ?? [];
    const known = new Set(this.store.listWorktrees(project.id, LIVE_STATES).map(r => realish(r.path)));
    const mode = this.store.getWorktreeMode(project.id);
    for (const entry of entries) {
      const owner = lockOwner(entry.lockReason);
      if (!owner || known.has(realish(entry.path))) continue;
      const previous = this.store.getWorktree(owner);
      if (previous) {
        // 정리된(gone·archived) 같은 기록이 같은 경로에 남아 있으면 kept 로 되돌린다. 다른 프로젝트·다른 경로·살아 있는 기록이면 손대지 않는다(others).
        if (previous.projectId === project.id && (previous.state === "gone" || previous.state === "archived") && realish(previous.path) === realish(entry.path)) {
          this.store.patchWorktree(previous.id, { state: "kept", removedAt: null, archiveRef: null });
        }
        continue;
      }
      const rel = entry.path.startsWith(join(project.cwd, WORKTREES_DIR) + "/") ? entry.path.slice(join(project.cwd, WORKTREES_DIR).length + 1) : null;
      if (!rel || rel.includes("/")) continue;
      const baseSha = mode.base ? await revParse(this.git, project.cwd, `refs/heads/${mode.base}`) : null;
      this.store.createWorktree({ id: owner, projectId: project.id, memberId: null, memberName: rel, handle: rel, dir: rel, path: entry.path,
        branch: entry.branch ?? `${BRANCH_PREFIX}${rel}`, baseRef: mode.base, baseSha: baseSha ?? "", state: "kept", setup: null });
    }
    // 5. 앞 서버가 다 비우지 못한 휴지 자리(.worktrees/.trash)를 비운다(기다리지 않는다).
    this.purgeTrash(project);
  }

  // ---- W1 목록 ----

  /** GET /api/projects/:id/worktrees. git 을 부르는 칸은 상한 5초, 넘으면 null. */
  async list(projectId: string): Promise<WorktreeListResult> {
    const project = this.store.requireProject(projectId);
    // 살아 있는 기록과, 정리됐지만 산출물이 남은 기록(같은 dir 의 기록이 여럿이면 가장 늦은 것 하나, §12-4).
    const all = this.store.listWorktrees(projectId);
    const liveDirs = new Set(all.filter(r => LIVE_STATES.includes(r.state)).map(r => r.dir));
    const latestDone = new Map<string, WorktreeRecord>();
    for (const r of all) if (!liveDirs.has(r.dir) && !LIVE_STATES.includes(r.state)) latestDone.set(r.dir, r);
    const records = [...all.filter(r => LIVE_STATES.includes(r.state)), ...[...latestDone.values()].filter(r => countFiles(outPath(project.cwd, r.dir)) > 0)];
    const worktrees: WorktreeListItem[] = await Promise.all(records.map(async r => {
      const present = (r.state === "active" || r.state === "kept" || r.state === "closing") && existsSync(r.path);
      const sum: WorktreeSummary | null = present ? await this.summaryOf(r, WT_TIMEOUTS.list) : null;
      if (sum && LIVE_STATES.includes(r.state)) this.store.patchWorktree(r.id, { lastAhead: sum.ahead, lastBehind: sum.behind, lastDirty: sum.dirty, lastCheckedAt: this.now() });
      return {
        id: r.id, memberId: r.memberId, memberName: r.memberName, handle: r.memberId ? this.store.getMember(r.memberId)?.handle ?? r.handle : r.handle,
        path: r.path, branch: r.branch, base: r.baseRef, state: r.state,
        ahead: present ? sum?.ahead ?? null : r.state === "removed" ? 0 : null, dirty: present ? sum?.dirty ?? null : r.state === "removed" ? 0 : null,
        buildKb: r.lastBuildKb, lastActiveAt: r.lastActiveAt ? new Date(r.lastActiveAt).toISOString() : null,
        outFiles: countFiles(outPath(project.cwd, r.dir)),
      };
    }));
    const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.list);
    const others = entries ? foreignEntries(entries, project.cwd, this.store.listWorktrees(projectId)) : [];
    let eligible = false, reason: string | null = null;
    if (project.isHq) reason = "worktree_hq_unsupported";
    else {
      const check = await checkEligible(this.git, project.cwd).catch(() => ({ ok: false as const, code: "worktree_git_unavailable" as const }));
      eligible = check.ok;
      reason = check.ok ? null : check.code;
    }
    const outputs = this.outputsOf(project);
    return { worktrees, others, eligible, reason, ...(outputs ? { outputs } : {}) };
  }

  // ---- W13 점검표 ----

  /** 점검표 'worktrees' 항목의 사실. 쓰는 중인 프로젝트가 없으면 빈 목록(항목을 싣지 않는다). */
  async doctorFacts(): Promise<WorktreeDoctorFacts | null> {
    const projects = this.store.listProjects().filter(p => this.store.worktreeInUse(p.id));
    if (!projects.length) return null;
    const ready = await this.git.gitReady();
    const rows: WorktreeDoctorProject[] = [];
    for (const project of projects) {
      const records = this.store.listWorktrees(project.id);
      const count = (state: WorktreeState) => records.filter(r => r.state === state).length;
      const entries = await listGitWorktrees(this.git, project.cwd, WT_TIMEOUTS.list);
      const others = entries ? foreignEntries(entries, project.cwd, records) : null;
      rows.push({
        name: project.name, enabled: this.store.worktreeModeOn(project.id),
        active: count("active"), removed: count("removed"), closing: count("closing"), kept: count("kept"), removing: count("removing"),
        merging: records.filter(r => r.mergeStartedAt !== null).length,
        prunable: entries ? entries.filter(e => e.prunable).length : null,
        others: others ? others.length : null,
        othersIamceo: others ? others.filter(o => o.branch?.startsWith(BRANCH_PREFIX)).length : null,
        buildKb: records.filter(r => LIVE_STATES.includes(r.state)).reduce((sum, r) => sum + (r.lastBuildKb ?? 0), 0),
        outFiles: [...new Set(records.map(r => r.dir))].reduce((sum, dir) => sum + countFiles(outPath(project.cwd, dir)), 0),
      });
    }
    return { writable: this.writesAllowed(), gitReady: ready, gitVersion: this.git.version, projects: rows };
  }
}

/** 점검표 사실(server/doctor.ts 의 worktreesCheck 가 그린다). */
export interface WorktreeDoctorProject { name: string; enabled: boolean; active: number; removed: number; closing: number; kept: number; removing: number; merging: number; prunable: number | null; /** IAMCEO 가 만들지 않은 작업본. 건드리지 않고 수만 알린다. */ others: number | null; othersIamceo: number | null; buildKb: number; outFiles: number }
export interface WorktreeDoctorFacts { writable: boolean; gitReady: boolean; gitVersion: string | null; projects: WorktreeDoctorProject[] }

// ---- 도움 ----

/** 마지막 활동(ms): 작업본 기록의 턴 끝 시각과 팀장의 마지막 활동(ISO) 가운데 늦은 것. 둘 다 없으면 기록을 만든 때. */
function lastActive(wt: WorktreeRecord, member: Member): number {
  const fromMember = member.lastActiveAt ? Date.parse(member.lastActiveAt) : NaN;
  return Math.max(wt.lastActiveAt ?? wt.createdAt, Number.isFinite(fromMember) ? fromMember : 0);
}
function gbText(bytes: number): string { return `${(bytes / GiB).toFixed(bytes < 10 * GiB ? 1 : 0)}GB`; }

/** 정리 판정 까닭 코드(safeToRemove reasons) → 문구 코드. 모르는 까닭은 unknown 으로 읽는다. */
const KEEP_REASON_TEXT: Record<string, ServerTextCode> = {
  unmerged: "worktree.keep_reason.unmerged", head: "worktree.keep_reason.head", in_progress: "worktree.keep_reason.in_progress", dirty: "worktree.keep_reason.dirty",
  ignored: "worktree.keep_reason.ignored", fingerprint: "worktree.keep_reason.fingerprint", nested: "worktree.keep_reason.nested", lock: "worktree.keep_reason.lock",
  submodule: "worktree.keep_reason.submodule", unknown: "worktree.keep_reason.unknown",
};

/** 남긴 까닭 목록을 두 언어 글자 값으로(한 값에 여럿을 싣는다). 까닭이 없으면 unknown 하나. */
export function keepReasonsParam(reasons: readonly string[]): ServerTextParam {
  const codes = [...new Set((reasons.length ? reasons : ["unknown"]).map(r => KEEP_REASON_TEXT[r] ?? KEEP_REASON_TEXT.unknown!))];
  const join = (lang: "ko" | "en") => codes.map(code => renderServerText(textRef(code), lang) ?? code).join(", ");
  return langsParam(join("ko"), join("en"));
}

function isUnder(rel: string, dir: string): boolean { return rel === dir || rel === `${dir}/` || rel.startsWith(`${dir}/`); }
function underBuild(rel: string): boolean {
  const parts = rel.replace(/\/$/, "").split("/");
  return parts.some((part, i) => BUILD_DIRS.some(b => b.startsWith("*.") ? i === parts.length - 1 && part.endsWith(b.slice(1)) : part === b));
}
function existsOrLink(path: string): boolean { try { lstatSync(path); return true; } catch { return false; } }

/** 치운 폴더에서 옮겨 둔 파일(산출물 자리의 left)도 새 프로젝트 폴더로 따라가게 한다. 다른 볼륨이라 못 옮기면 앞 폴더에 그대로 남는다. */
function moveOutputs(from: string, to: string): void {
  try { if (existsSync(from) && !existsSync(to)) { mkdirSync(dirname(to), { recursive: true, mode: 0o755 }); renameSync(from, to); } } catch { /* 앞 폴더에 남는다 */ }
}

/** 폴더 크기(바이트, limit 을 넘으면 그만 센다). 링크는 따라가지 않는다. */
function dirBytes(root: string, limit: number): number {
  let total = 0;
  const walk = (path: string) => {
    if (total > limit) return;
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) walk(child);
      else if (entry.isFile()) { try { total += lstatSync(child).size; } catch { /* 지워졌다 */ } }
      if (total > limit) return;
    }
  };
  walk(root);
  return total;
}

/** node_modules 가 든 폴더에서 프로젝트 뿌리까지 올라가며 처음 만나는 잠금 파일. 본판과 작업본에서 바이트가 같은가. 둘 다 없으면 같다. */
function sameLockFile(cwd: string, wtPath: string, relDir: string): { same: boolean; command: string } {
  const parts = relDir === "." || relDir === "" ? [] : relDir.split("/");
  for (let i = parts.length; i >= 0; i--) {
    const rel = parts.slice(0, i).join("/");
    for (const [name, command] of LOCK_FILES) {
      const a = join(cwd, rel, name), b = join(wtPath, rel, name);
      if (!existsSync(a) && !existsSync(b)) continue;
      try { return { same: readFileSync(a).equals(readFileSync(b)), command }; } catch { return { same: false, command }; }
    }
  }
  return { same: true, command: "" };
}

/** 작업본의 .git 파일이 가리키는 관리 폴더가 있고, 그 관리 폴더의 gitdir 이 이 작업본을 가리키는가(복원으로 경로가 옮겨졌으면 거짓). */
function linkHealthy(wtPath: string): boolean {
  const admin = adminDir(wtPath);
  if (!admin || !existsSync(admin)) return false;
  try {
    const back = readFileSync(join(admin, "gitdir"), "utf8").trim();
    return realish(back) === realish(join(wtPath, ".git"));
  } catch { return false; }
}

/** 본판에서 도는 감시·검사 도구가 .worktrees 의 사본도 볼 수 있는 설정 파일(글자만 본다. 실행하지 않는다, W1 경고 6). */
export function watcherFiles(cwd: string): string[] {
  const out: string[] = [];
  const read = (name: string) => { try { return readFileSync(join(cwd, name), "utf8"); } catch { return null; } };
  let names: string[] = [];
  try { names = readdirSync(cwd); } catch { return out; }
  for (const name of names) {
    if (/^metro\.config\.(js|cjs|mjs|ts)$/.test(name) && /watchFolders/.test(read(name) ?? "")) out.push(name);
    if (/^jest\.config\.(js|cjs|mjs|ts|json)$/.test(name)) { const text = read(name) ?? ""; if (/\broots\b/.test(text) && !/modulePathIgnorePatterns[\s\S]*\.worktrees/.test(text)) out.push(name); }
    if (/^vitest\.config\.(js|cjs|mjs|ts|mts)$/.test(name) && !/\.worktrees/.test(read(name) ?? "")) out.push(name);
    if (/^eslint\.config\.(js|cjs|mjs|ts)$/.test(name) && !/\.worktrees/.test(read(name) ?? "")) out.push(name);
  }
  const pkg = read("package.json");
  if (pkg) { try { const jest = (JSON.parse(pkg) as { jest?: { roots?: unknown; modulePathIgnorePatterns?: unknown } }).jest; if (jest?.roots && !JSON.stringify(jest.modulePathIgnorePatterns ?? []).includes(".worktrees")) out.push("package.json (jest)"); } catch { /* 형식이 다르다 */ } }
  const tsconfig = read("tsconfig.json");
  if (tsconfig && !/"include"\s*:/.test(tsconfig) && !/"exclude"[\s\S]*\.worktrees/.test(tsconfig)) out.push("tsconfig.json");
  return out.sort();
}

/** Claude 설정 파일의 projects[<프로젝트 경로>].mcpServers 이름만(값은 읽어 싣지 않는다, W1 경고 7). */
export function claudeProjectMcpNames(configPath: string, cwd: string): string[] {
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { projects?: Record<string, { mcpServers?: Record<string, unknown> }> };
    const entry = parsed.projects?.[cwd] ?? parsed.projects?.[realish(cwd)];
    return entry?.mcpServers && typeof entry.mcpServers === "object" ? Object.keys(entry.mcpServers).sort() : [];
  } catch { return []; }
}

