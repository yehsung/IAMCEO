// 0.3.0 팀장별 작업본 ③: 본판 반영(명세 W11, §12-1·5·6·7)과 완료 보고·지시 응답·명부의 작업본 칸(W10). git 은 server/worktrees.ts 의 WorktreeGit 으로만 부른다.
//
// 반영(team_merge)
// - 검사와 실행은 모두 한 번의 프로젝트 잠금(대기 20초, 넘으면 worktree_busy) 안에서 한다. 검사가 실패하면 아무것도 바꾸지 않는다.
// - 12-21 실측: 작업본 팀장의 '완료' post 는 그 팀장의 턴 안에서 가므로, 받자마자 부른 반영은 팀장이 아직 일하는 중이다. 그 팀장의 마지막 보고가 '완료'이고
//   브랜치 끝이 done_head 이면 잠금을 잡기 전에(잠금 밖에서) 그 팀장의 턴 끝을 최대 MERGE_TURN_WAIT_MS 기다린다. 잠금 대기는 남은 예산(LOCK_WAIT.tool − 기다린 시간)이다.
//   그래도 일하는 중이라 merge_member_working 으로 거절하면 '반영 기다림' 표시를 남기고, 그 팀장의 턴 끝(W9)이 거절당한 총괄·PM 을 한 번 깨운다.
// - §12-1 의 검사: 그 팀장이 일하는 중이 아님 · 작업본이 깨끗함 · 근거(대표 원문 또는 pmMayMerge. 비서 모드 PM 이면 그 팀장에게 이어진 요청보다 뒤의
//   대표 글이거나 가장 늦은 요청 자신의 원문, 이어진 요청이 취소됐으면 취소 뒤의 원문) · 충돌 없음 · 크기 상한. '링크마다 보고됨'과 merge_unreported 는 두지
//   않는다. 완료 보고 때의 브랜치 끝(done_head)은 응답에 알리기만 한다.
// - 본판에서 `merge --no-ff` 한다(사용자 훅·서명은 그대로 듣는다). 실패하면 `merge --abort` 로 되돌리고 HEAD·MERGE_HEAD·index.lock 을 확인한다.
//   되돌리지 못했으면 merge_left_dirty(대표 할 일)이고 서버는 더 손대지 않는다.
// - git 2.54 의 ort 전략은 `--no-overwrite-ignore` 를 주어도 무시 파일을 덮어쓴다(임시 저장소 실측). 그래서 merge-tree 결과로 바뀔 경로 가운데
//   본판에 무시된 채 있는 파일(그 경로·상위 경로 자리의 파일, 그 경로 자리 폴더 안의 무시 파일까지)을 먼저 찾아 merge_ignored_overwrite 로 거절한다.
// - 반영 일지(merge_started_at·merge_target)는 시작 때 적고 끝나면 지운다. 그사이 서버가 죽으면 기동 복구(recoverMerge)가 마저 적거나 되돌린다.
//   git merge 는 분리된 프로세스 묶음이라 서버가 죽어도 훅을 마저 돈다: 그 프로세스가 아직 돌면 일지를 두고 30초 틱(recheckMerges)이 다시 본다.
// - 사용자·AI 가 읽는 글은 shared/server-text.ts 의 textRef 와 shared/error-codes.ts 의 오류 코드뿐이다.
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { langsParam, renderServerText, textRef, type ServerTextCode, type ServerTextRef } from "../../shared/server-text.ts";
import type { ChangeRisk, Member, OwnerRequest, Project, WorktreeRecord } from "../../shared/types.ts";
import { Changes } from "../changes.ts";
import { asksToCommit, mergeCardsOn } from "../project-flow.ts";
import { mergeOfferDeclined } from "../opener-consent.ts";
import { provisionalBook } from "../provisional-book.ts";
import { reviewRows } from "../review-notes.ts";
import { secretaryBook } from "../secretary-book.ts";
import { isPm } from "../secretary.ts";
import { serverCards, type ServerCard } from "../server-cards.ts";
import { ApiError, type Store } from "../store.ts";
import { BRANCH_PREFIX, LOCK_WAIT, WT_TIMEOUTS, isAncestor, upstreamRef, workSince, baseStatus, branchExists, headBranch, mainBranch, inProgress, mergeProcessAlive, outPath, porcelainPaths, revParse, summary, unlinkQuiet, wtError, type GitResult, type WorktreeGit, type WorktreeSummary } from "../worktrees.ts";
import type { WorktreeFlows, WorktreeHost } from "./worktree.ts";
import { saveRef } from "./worktree-land.ts";

/** 크기 상한(W11 검사 8): 이보다 크거나 원격에서 온 커밋이 있으면 대표 원문과 large 가 둘 다 있거나, 대표가 크기를 적은 카드를 눌러야 한다. */
export const MERGE_MAX_COMMITS = 100, MERGE_MAX_FILES = 300;
/** 묻지 않고 반영하는 '작은 일'의 바뀐 줄 상한(더하고 뺀 줄, 자동 생성 파일은 빼고). 파일 하나에 몇만 줄이 바뀌어도 위의 두 상한에는 걸리지 않는다. 카드에도 적는다. */
export const AUTO_MAX_LINES = 5_000;
/**
 * 0.4.0(12-25 대표가 허락): 끝난 작은 일은 PM 이 대표에게 묻지 않고 반영한다. 삭제·DB·배포 설정·비밀 값·큰 변경 등은 카드로 묻는다(autoCheck).
 * 듣지 않는 곳: 커밋도 묻기로 한 프로젝트, 묻지 않고 합치기를 끈 프로젝트(mergesWithoutAsking). 'PM 이 알아서 반영'(pmMayMerge)을 전에 켠 프로젝트는 이 값과 상관없이 그대로다.
 */
export const MERGE_RULES = { withoutAsking: true };
/** 지금 막혔어도 저절로 풀릴 수 있는 까닭. 적어 두고 풀리면 PM 에게 한 번 더 묻는다(recheckBlocked). */
const TEMPORARY: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["merge_local_changes", "merge_project_busy", "merge_ignored_overwrite", "merge_base_not_checked_out", "worktree_busy", "merge_owner_waiting"]);
/** 끝난 일을 다시 물은 기록(api_recovery_state): 작업본 id → 물은 커밋과, 그 뒤 잠깐 막힌 까닭. */
const NAG_KEY = "worktree_merge_nag";
type Nag = { head: string; blocked?: string };
/** 반영 커밋 메시지·응답에 싣는 커밋 제목 수. */
const SUBJECTS_MAX = 20;
/** 오류·안내에 싣는 파일 이름 수. */
const FILES_MAX = 10;
/** 서버가 연 할 일의 '누가'(system-watch 의 디스크 할 일과 같은 자료 값). */
const SYSTEM_WHO = "시스템";
/** 반영 일지의 merge git 이 이보다 오래 끝나지 않으면(훅이 멈춤 등) 대표 할 일(merge_left_dirty)로 넘긴다(ms). */
const MERGE_STUCK_MS = 30 * 60_000;
/** 이보다 새 index.lock 은 다른 git 이 잠깐 쥔 것일 수 있어 기다린다(ms). 이보다 오래면 죽은 git 이 남긴 것으로 본다. */
const INDEX_LOCK_STALE_MS = 2 * 60_000;
/**
 * 완료 보고 직후 부른 반영이 그 팀장의 턴 끝을 기다리는 가장 긴 시간(ms, 12-21 실측). 도구 잠금 대기 예산(LOCK_WAIT.tool 20초) 안이다:
 * 기다린 만큼 잠금 대기를 줄여 도구 응답이 예산을 넘지 않게 한다.
 */
export const MERGE_TURN_WAIT_MS = 12_000;
/** 턴 끝을 기다리며 다시 보는 간격(ms). */
const MERGE_TURN_POLL_MS = 100;
/** 턴 끝을 기다린 뒤에도 잠금을 기다리는 가장 짧은 시간(ms). */
const MERGE_LOCK_MIN_WAIT_MS = 1_000;
/** 본판이 무엇을 하는 중이라는 표시(W11 검사 9). */
export const BUSY_MARKERS = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "index.lock"] as const;

/** team_merge 의 인자(W16). member 와 worktree 가운데 꼭 하나(도구 스키마가 검사한다). */
export interface TeamMergeInput { member?: string; worktree?: string; userQuote?: string; large?: boolean }

/** WorktreeFlows 가 넘기는 것(그 안의 비공개 값을 이 모듈이 쓴다). */
export interface MergeCtx {
  flows: WorktreeFlows;
  store: Store;
  git: WorktreeGit;
  host: WorktreeHost;
  now: () => number;
  log: (line: string) => void;
}

/** 본판 merge 한 번의 결과. 실패면 본판을 되돌렸는지(left_dirty 가 아니면 되돌림)와 까닭 코드·파일. */
export type MergeRun = { ok: true; commit: string } | { ok: false; code: ErrorCode; files: string[] };

/** 근거(W11 검사 4·5). quote 는 대표 원문으로, pm 은 설정 'PM 이 알아서 반영'으로, card 는 대표가 누른 반영 카드(server/cards/merge.ts)로 넘었다. requests 는 함께 반영될 이어진 요청(비서 모드 PM 일 때만). suggested 는 비서의 제안에 답한 글이다: 물음에 크기가 없었으므로 큰 반영(large)은 넘지 못한다. */
export interface MergeBasis { kind: "quote" | "pm" | "card"; requests: OwnerRequest[]; suggested?: boolean; /** 묻지 않고 반영하는 길(MERGE_RULES)이라 autoCheck 를 지나야 한다. */ auto?: boolean; /** auto 일 때 autoCheck 가 본, 묻지는 않지만 대표에게 알릴 것(의존성). */ risks?: ChangeRisk[] }

/** 검사를 모두 지난 반영 하나(inspectMerge 가 만들고 executeMerge 가 쓴다). 검사한 그 잠금 안에서만 쓴다: 잠금을 놓으면 본판·작업본이 바뀔 수 있다. */
export interface MergePlan {
  project: Project;
  wt: WorktreeRecord;
  /** 닫힌 팀장의 남은 작업본인가(state kept). */
  kept: boolean;
  member: Member | null;
  /** B = 본판 브랜치 끝, T = 작업본 브랜치 끝. */
  base: string;
  target: string;
  commits: number;
  files: number;
  /** 바뀐 것을 견줄 곳. 본판이 원격보다 뒤처지기만 했으면 원격 끝이다(남의 변경을 이 일의 것으로 세지 않는다). */
  since: string;
  /** 함께 들어오는, 이 일이 아닌 원격의 커밋 수. */
  incoming: number;
  /** 본판과 원격에 서로 없는 커밋이 있다(갈라졌다). 뒤처지기만 했으면 거짓이다. */
  diverged: boolean;
  /**
   * 기록의 기준(from) 대신 지금 프로젝트 폴더가 선 이 브랜치에 넣는다(wt.baseRef 도 이 브랜치다). follows 는 기준 브랜치가 그 안에 다 들어 있어 따라간 것이고, 아니면 카드로만 넣는다.
   * 기록의 기준은 합치기에 성공했을 때 같은 쓰기에서만 바꾼다: 검사만 했거나 되돌렸거나 도중에 꺼졌으면 앞의 기준 그대로다.
   */
  onto?: { branch: string; from: string; follows: boolean };
  /** 합친 결과로 바뀔 경로와 그 트리(merge-tree). */
  changed: string[];
  tree: string;
}

/**
 * 검사의 결과. 충돌은 오류가 아니라 응답 글이라 따로 둔다. 그 밖의 거절은 부르는 쪽이 error 를 그대로 던지거나 code·text 를 보인다.
 * basis 는 근거 검사를 건너뛰었으면 null 이다.
 */
export type MergeInspection =
  | { ok: true; plan: MergePlan; basis: MergeBasis | null }
  | { ok: false; conflict: true; files: string[]; text: string }
  | { ok: false; conflict?: undefined; code: ErrorCode; text: string; error: ApiError };
/** 근거를 볼지("skip" 은 대표가 카드를 보고 정하는 때: 작업본이 자기 브랜치에 있지 않으면 거절한다. 크기로는 거절하지 않는다: 카드에 적는다)와, 일하는 중이라 거절하기 직전에 부를 것.
 * onto 는 프로젝트 폴더가 기준과 다른 브랜치에 섰을 때다: 없으면 그 브랜치에 넣는 것으로 보고(카드를 올릴 때), null 이면 거절하고, 이름이면 그 브랜치일 때만 넣는다(카드를 누를 때). */
export interface MergeInspectOptions { basis: "check" | "skip"; onto?: string | null; onWorking?: (memberId: string) => void }

// ---- 반영(W11) ----

/**
 * team_merge(총괄·PM 의 도구). 쓰기 서버만. 검사·실행·맞추기·남은 작업본 판정을 한 번의 프로젝트 잠금 안에서 하고, 도구 응답 글(보고 언어)을 돌려준다.
 * 충돌은 오류가 아니라 응답 글이다(본판·작업본은 그대로). 그 밖의 거절은 ApiError(오류 코드).
 */
export async function teamMerge(ctx: MergeCtx, lead: Member, input: TeamMergeInput): Promise<string> {
  if (!ctx.flows.writesAllowed()) throw wtError(409, "worktree_writes_disabled");
  if (!(await ctx.git.gitReady())) throw wtError(503, "worktree_git_unavailable");
  // 잠금 밖에서 기다린다: 잠금을 쥔 채 기다리면 그 팀장의 턴 끝 처리(W9 의 미뤄 둔 맞추기)가 잠금을 못 잡는다.
  const waited = await awaitDoneTurnEnd(ctx, lead, input);
  let keptTouched = false;
  try {
    return await ctx.flows.withLock(lead.projectId, Math.max(MERGE_LOCK_MIN_WAIT_MS, LOCK_WAIT.tool - waited), async () => {
      const outcome = await mergeLocked(ctx, lead, input);
      keptTouched = outcome.kept;
      return outcome.text;
    });
  } catch (error) {
    noteBlocked(ctx, lead, input, error);
    throw error;
  } finally {
    // 남은 작업본(kept)을 반영해 지웠으면 대표 할 일의 수를 고쳐 쓴다(0 이면 닫는다).
    if (keptTouched) ctx.flows.refreshKeptTodo(lead.projectId);
  }
}

/** team_merge(ask: true)의 인자. summary 는 무엇이 달라지는지 대표가 읽을 글이다. */
export interface MergeAskInput { member?: string; worktree?: string; summary: string }

export const RISK_NAMES: Record<ChangeRisk, ServerTextCode> = {
  deleted: "card.merge.risk_deleted", database: "card.merge.risk_database", env: "card.merge.risk_env", dependency: "card.merge.risk_dependency",
  ci: "card.merge.risk_ci", secret: "card.merge.risk_secret", large: "card.merge.risk_large",
};

/**
 * 0.4.0(S5): 반영하지 않고 대표에게 반영 카드를 올린다. 근거만 빼고 반영과 같은 검사를 한다: 충돌이면 응답 글로, 커밋 안 한 변경·큰 반영 등은 오류로 PM 에게 돌려주고
 * 카드를 만들지 않는다. 카드는 지금 브랜치 끝(target) 하나의 허락이고, 카드의 파일 수·확인할 것·'바뀐 파일 보기'도 그 커밋의 것이다(작업 폴더가 아니다).
 * 확인할 것을 읽지 못하면 '확인할 것 없음'으로 보이지 않게 카드를 만들지 않는다. 작업본 하나에 카드 하나: 다시 올리면 앞 카드를 닫고 잇는다.
 * 누르면 하는 일은 server/cards/merge.ts.
 */
export async function askMerge(ctx: MergeCtx, lead: Member, input: MergeAskInput): Promise<string> {
  const { store, flows, host } = ctx;
  if (!flows.writesAllowed()) throw wtError(409, "worktree_writes_disabled");
  if (!(await ctx.git.gitReady())) throw wtError(503, "worktree_git_unavailable");
  const waited = await awaitDoneTurnEnd(ctx, lead, input);
  return flows.withLock(lead.projectId, Math.max(MERGE_LOCK_MIN_WAIT_MS, LOCK_WAIT.tool - waited), async () => {
    const found = await inspectMerge(ctx, lead, { member: input.member, worktree: input.worktree }, { basis: "skip", onWorking: memberId => flows.noteMergeWaiting(memberId, lead.id) });
    if (!found.ok) {
      if (found.conflict) return found.text;
      throw found.error;
    }
    const { wt, base, target, commits, since, incoming, diverged, onto } = found.plan, cards = serverCards(store);
    const changes = new Changes({ store, git: ctx.git }), brief = await changes.mergeBrief(lead.projectId, wt.id, since, target);
    if (!brief) throw new ApiError(409, `${ERROR_CODES.changes_unreadable.ko}. ${renderServerText(textRef("worktree.merge_card_unreadable"), "ko")}`, "changes_unreadable");
    const requests = isPm(store, lead) ? linkedRequests(store, wt) : [], dropped = requests.filter(r => r.stage === "dropped"), { files, risks } = brief;
    const stands = store.getWorktree(wt.id)?.doneHead ?? null, afterDone = stands && stands !== target ? await countOf(ctx.git, found.plan.project.cwd, ["rev-list", "--count", `${stands}..${target}`]) : 0;
    const big = commits > MERGE_MAX_COMMITS || files > MERGE_MAX_FILES;
    // '확인할 것'은 지금 내용만 본다. 넣었다 지운 비밀 값은 바뀐 파일에 보이지 않으니 따로 알린다. 큰 것은 훑는 데 오래 걸려 보지 않는다(양이 많다고 적는다).
    const buried = !big && !risks.includes("secret") && await changes.secretInHistory(lead.projectId, since, target, true) === true;
    const heavy = !big && !risks.includes("large") && await changes.largeInHistory(lead.projectId, since, target) === true;
    const others = await otherLeads(ctx, found.plan.project, wt, [base, since], target);
    const extra = (lang: "ko" | "en") => [
      ...(onto && !onto.follows ? [] : [textRef("card.merge.into", { branch: wt.baseRef })]),
      ...(!stands ? [textRef("card.merge.not_done")] : afterDone === null ? [textRef("card.merge.after_done_unknown")] : afterDone ? [textRef("card.merge.after_done", { count: String(afterDone) })] : []),
      ...(big ? [textRef("card.merge.big")] : []),
      ...(brief.lines > AUTO_MAX_LINES ? [textRef("card.merge.lines", { count: brief.lines.toLocaleString("en-US") })] : []),
      ...(others?.length ? [textRef("card.merge.others", { list: others.join(", ") })] : []),
      ...(diverged ? [textRef("card.merge.diverged")] : []),
      ...(incoming ? [textRef("card.merge.incoming", { count: String(incoming) })] : []),
      ...(onto && !onto.follows ? [textRef("card.merge.onto", { from: onto.from, to: onto.branch })] : []),
      ...(risks.length ? [textRef("card.merge.risks", { list: risks.map(risk => renderServerText(textRef(RISK_NAMES[risk]), lang)).join(", ") })] : []),
      ...(buried ? [textRef("card.merge.secret_history")] : []),
      ...(heavy ? [textRef("card.merge.large_history")] : []),
      ...(brief.submodules ? [textRef("card.merge.submodule")] : []),
      // 이미 취소한 일도 이 브랜치에 있으면 함께 들어간다. 대표가 알고 눌러야 한다.
      ...(dropped.length ? [textRef("card.merge.dropped", { list: dropped.map(r => clip(r.summary, 60)).join(" / ") })] : []),
    ].map(ref => `\n${renderServerText(ref, lang)}`).join("");
    const decision = store.transaction(() => {
      // 검사하는 사이 프로젝트가 보관됐으면 답할 곳이 없다.
      if (store.requireProject(lead.projectId).archived) throw new ApiError(409, ERROR_CODES.ask_project_archived.ko, "ask_project_archived");
      const same = cards.list("merge", lead.projectId).filter(card => card.target.worktreeId === wt.id);
      if (same.some(card => card.state === "running")) throw wtError(409, "worktree_busy");
      const before = same.filter(card => card.state === "asked" && store.getDecision(card.decisionId)?.status === "open");
      const decision = cards.ask({ kind: "merge", target: { worktreeId: wt.id, base, target, requestIds: requests.map(r => r.id), into: wt.baseRef },
        change: { source: wt.id, key: brief.key, files, risks }, recommend: !dropped.length && !buried,
        decision: { projectId: lead.projectId, memberId: lead.id, who: lead.name, title: "", replaces: before[0]?.decisionId ?? null,
          options: [{ k: "merge", label: "" }, { k: "fix", label: "", needsNote: true }],
          texts: { text: textRef("card.merge", { name: (wt.memberId && store.getMember(wt.memberId)?.name) || wt.memberName, summary: input.summary, files: String(files), commits: String(commits), extra: langsParam(extra("ko"), extra("en")) }),
            options: { merge: { label: textRef("card.merge.option_merge") }, fix: { label: textRef("card.merge.option_fix") } } } } });
      for (const card of before) {
        store.setDecisionReplacedBy(card.decisionId, decision.id);
        cards.withdraw(card.decisionId, textRef("card.replaced"));
      }
      return decision;
    });
    host.asked?.(lead, decision);
    return store.renderText(textRef("worktree.merge_card_asked", { id: decision.id, files: String(files), commits: String(commits) }));
  });
}

async function mergeLocked(ctx: MergeCtx, lead: Member, input: TeamMergeInput): Promise<MergeOutcome> {
  const found = await inspectMerge(ctx, lead, input, { basis: "check", onWorking: memberId => ctx.flows.noteMergeWaiting(memberId, lead.id) });
  if (!found.ok) {
    if (found.conflict) return { text: found.text, kept: false };
    throw found.error;
  }
  return executeMerge(ctx, lead, found.plan, found.basis!);
}

/**
 * 반영해도 되는지 본다(W11 검사 1~8b). 잠금 안에서. 본판·작업본의 파일과 브랜치, 기록을 바꾸지 않는다(merge-tree 가 .git 에 객체만 더한다).
 * 거절은 던지지 않고 돌려준다. 뜻밖의 오류(ApiError 가 아닌 것)만 그대로 던진다.
 */
export async function inspectMerge(ctx: MergeCtx, lead: Member, input: TeamMergeInput, opts: MergeInspectOptions): Promise<MergeInspection> {
  try { return await inspectOrThrow(ctx, lead, input, opts); }
  catch (error) {
    if (error instanceof ApiError) return { ok: false, code: error.code, text: error.message, error };
    throw error;
  }
}

async function inspectOrThrow(ctx: MergeCtx, lead: Member, input: TeamMergeInput, opts: MergeInspectOptions): Promise<MergeInspection> {
  const { store, git } = ctx;
  const project = store.requireProject(lead.projectId);
  const render = (ref: ServerTextRef) => store.renderText(ref);
  // 1. 대상: member 면 그 팀장의 active 기록, worktree 면 이 프로젝트의 active·kept 기록. removed 는 이미 반영하고 치운 것이다.
  let wt = pickTarget(store, project, input);
  // 0.4.0: 프로젝트 폴더가 다른 브랜치로 옮겨 갔다. 기준 브랜치가 그 안에 다 들어 있으면 기록이 따라가고, 아니면 카드로만 그 브랜치에 넣는다. 서버는 본판의 브랜치를 바꾸지 않는다.
  const stands = mainBranch(project.cwd);
  let onto: MergePlan["onto"];
  // 카드에 말로 답했으면 그 카드에 적힌 브랜치와 커밋만 허락한 것이다. 누른 것과 같은 기준으로 본다(server/cards/merge.ts).
  const answered = opts.basis === "check" ? answeredCard(ctx, lead, wt, input) : null, into = answered?.target.into ?? answered?.target.onto;
  if (into && stands && stands !== into) throw cardChanged(store, "worktree.merge_card_said_branch", { branch: into });
  if (typeof opts.onto === "string" && stands !== opts.onto) throw wtError(409, "merge_base_not_checked_out");
  if (stands && stands !== wt.baseRef && !stands.startsWith(BRANCH_PREFIX)) {
    // onto 가 null 이면 '다른 브랜치로 바꾸지 않는다'는 뜻이라 따라가지도 않는다.
    const follows = opts.onto !== null && await ctx.flows.followsCheckout(project, wt, stands);
    if (follows || opts.basis === "skip" && opts.onto !== null || into === stands) { onto = { branch: stands, from: wt.baseRef, follows }; wt = { ...wt, baseRef: stands }; }
  }
  const kept = wt.state === "kept";
  const member = wt.memberId ? store.getMember(wt.memberId) : null;
  // 1b. 추천안으로 먼저 한 일은 대표의 답을 받고(다르면 바로잡고) 나서 들어간다. 팀장이 빠져 남은 작업본에는 보고할 이가 없으므로, 카드가 끝났으면 대표가 정한 때만 들인다.
  const open = provisionalBook(store).blockOn(project.id, wt.id);
  const refuseOpen = () => new ApiError(409, `${ERROR_CODES.merge_provisional_open.ko} (#${open!.id})`, "merge_provisional_open");
  const keptOpen = !!open && kept && open.status !== "open";
  if (open && !keptOpen) throw refuseOpen();
  // 2. 일하는 중이 아님(active 만. kept 는 팀장이 없다). 거절하면 부른 쪽이 '반영 기다림' 표시를 남긴다: 그 팀장의 턴 끝(W9)이 이 총괄·PM 을 한 번 깨운다.
  //    표시는 돌려준 뒤가 아니라 여기서 바로 남긴다: 본 때와 표시한 때 사이에 턴이 끝나면 깨울 이가 없다.
  if (!kept && member && memberBusy(ctx, member)) {
    opts.onWorking?.(member.id);
    throw wtError(409, "merge_member_working");
  }
  // 3. 깨끗함(무시 파일 빼고 untracked 포함).
  const sum = existsSync(wt.path) ? await summary(git, project.cwd, wt) : null;
  if (!sum) throw wtError(409, "merge_unknown");
  if (sum.dirty > 0) throw withFiles(kept ? "merge_dirty_kept" : "merge_dirty", sum.dirtyFiles, sum.dirty);
  // 3b. 카드로 묻거나 카드를 실행할 때는 작업본이 자기 브랜치에 서 있어야 한다. 떨어진 HEAD·다른 브랜치·끝나지 않은 rebase·bisect 면 팀장이 본 것과 브랜치 끝이 다를 수 있다.
  if (opts.basis === "skip") requireOwnBranch(wt);
  // 4. 넣을 것: B = 본판 브랜치 끝, T = 작업본 브랜치 끝(sha 로 합친다: 그사이 팀장이 커밋해도 이 판만 들어간다).
  const B = await revParse(git, project.cwd, `refs/heads/${wt.baseRef}`);
  const T = await revParse(git, project.cwd, `refs/heads/${wt.branch}`);
  if (!B && !(await branchExists(git, project.cwd, wt.baseRef))) throw wtError(409, "worktree_base_missing");
  if (!B || !T) throw wtError(409, "merge_unknown");
  const commits = await countOf(git, project.cwd, ["rev-list", "--count", `${B}..${T}`]);
  if (commits === null) throw wtError(409, "merge_unknown");
  if (commits === 0) throw wtError(409, "merge_nothing");
  if (answered) {
    const linked = isPm(store, lead) ? linkedRequests(store, wt) : [], seen = answered.target.requestIds;
    if (T !== answered.target.target || linked.some(r => !seen.includes(r.id) || r.stage === "dropped" && Date.parse(r.closedAt ?? r.createdAt) >= answered.createdAt)) throw cardChanged(store, "worktree.merge_card_said_moved");
  }
  // 5. 근거(대표 원문 또는 pmMayMerge, 비서 모드 PM 이면 이어진 요청과 시각을 맞춘다).
  const basis = opts.basis === "check" ? judgeBasis(ctx, lead, wt, input, !!answered) : null;
  // 5b. 대표가 정하지 않은 채 카드가 닫힌, 먼저 한 커밋이 남아 있으면 'PM 이 알아서 반영'으로는 넣지 않는다. 카드(basis 없음)는 대표가 보고 누른다.
  if (basis && basis.kind !== "quote") {
    if (keptOpen) throw refuseOpen();
    for (const card of provisionalBook(store).ownerless(project.id, wt.id)) {
      if (await firstCommitsLeft(git, project.cwd, B, T, card)) throw new ApiError(409, `${ERROR_CODES.merge_provisional_owner.ko} (#${card.id})`, "merge_provisional_owner");
    }
  }
  // 6. 크기: 커밋 수·바뀐 파일 수·원격에서 온 커밋(자기 브랜치를 올린 원격 ref 는 빼고 센다). 본판이 원격보다 뒤처지기만 했으면 원격 끝부터 센다.
  const upstream = await upstreamRef(git, project.cwd, wt.baseRef), U = upstream ? await revParse(git, project.cwd, upstream) : null;
  const behind = !!U && U !== B && await isAncestor(git, project.cwd, B, U) === true, since = behind ? U : B;
  const diverged = !!U && !behind && U !== B && await isAncestor(git, project.cwd, U, B) !== true;
  const own = behind ? await countOf(git, project.cwd, ["rev-list", "--count", T, "--not", B, U]) : commits;
  const changedFiles = await git.run(project.cwd, ["diff", "--name-only", "-z", `${since}...${T}`], { timeoutMs: WT_TIMEOUTS.read });
  const local = await countOf(git, project.cwd, ["rev-list", "--count", `${B}..${T}`, "--not", "--exclude=*/iamceo/*", "--remotes"]);
  if (changedFiles.code !== 0 || local === null || own === null) throw wtError(409, "merge_unknown");
  if (own === 0) throw wtError(409, "merge_nothing");
  const files = changedFiles.stdout.split("\0").filter(Boolean).length;
  const remote = Math.max(0, own - local), big = own > MERGE_MAX_COMMITS || files > MERGE_MAX_FILES || remote > 0;
  if (basis?.auto) basis.risks = await autoCheck(ctx, project, wt, { base: B, since, target: T, behind, diverged, big, member, moved: !!onto, requests: basis.requests });
  // 카드(basis 없음)에는 크기를 적어 대표가 보고 누른다.
  else if (basis && big && !answered && !(input.large && basis.kind === "quote" && !basis.suggested)) {
    throw new ApiError(409, `${ERROR_CODES.merge_too_large.ko} (commits ${own}, files ${files}, remote ${remote})${cardHint(store, project.id)}`, "merge_too_large");
  } else if (basis?.kind === "pm" && behind) throw behindError(store, project.id);
  // 7. 본판이 기준 브랜치를 checkout 하고 있고, 진행 중인 merge·rebase·cherry-pick·index.lock 이 없다.
  const head = await git.run(project.cwd, ["symbolic-ref", "-q", "HEAD"], { timeoutMs: WT_TIMEOUTS.quick });
  if (head.code !== 0 || head.stdout.trim() !== `refs/heads/${wt.baseRef}`) throw wtError(409, "merge_base_not_checked_out", ERROR_CODES.merge_base_not_checked_out.ko + cardHint(store, project.id));
  const commonDir = join(project.cwd, ".git");
  if (BUSY_MARKERS.some(name => existsSync(join(commonDir, name)))) throw wtError(409, "merge_project_busy");
  // 7b. 본판에 stage 한 변경이 없다(git merge 도 이때 거절한다). 이것을 먼저 보아 두면, merge 가 도중에 죽어 index 만 바뀐 채 남았을 때
  //     그 index 차이는 모두 이 merge 의 것이라 되돌려도 대표의 변경을 잃지 않는다(restoreBase).
  const staged = await stagedPaths(git, project.cwd);
  if (!staged) throw wtError(409, "merge_unknown");
  if (staged.length) throw withFiles("merge_local_changes", staged, staged.length);
  // 8. 충돌 미리 보기(본판은 건드리지 않는다). exit 1 = 충돌: 오류가 아니라 응답 글로 파일 목록을 돌려준다.
  const preview = await git.run(project.cwd, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", B, T], { timeoutMs: WT_TIMEOUTS.mergeTree });
  if (preview.code === 1) {
    // -z 가 없으면 git 이 한글 이름을 숫자 부호로 바꿔 적는다.
    const conflicted = preview.stdout.split("\0").slice(1).filter(Boolean);
    const list = fileList(conflicted.length ? conflicted : ["?"]);
    return { ok: false, conflict: true, files: conflicted, text: render(kept ? textRef("worktree.merge_conflict_kept", { files: list }) : textRef("worktree.merge_conflict", { files: list, base: wt.baseRef })) };
  }
  const tree = preview.stdout.split("\0")[0]?.trim() ?? "";
  if (preview.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) { git.note("merge-tree", preview); throw wtError(409, "merge_unknown"); }
  // 8b. 무시 파일 덮어쓰기: 합친 결과로 바뀔 경로 가운데 본판에 무시된 채(추적 안 됨) 있는 파일.
  const changed = await changedPaths(git, project.cwd, B, tree);
  if (!changed) throw wtError(409, "merge_unknown");
  const ignored = await ignoredOnDisk(git, project.cwd, changed);
  if (ignored === null) throw wtError(409, "merge_unknown");
  if (ignored.length) throw withFiles("merge_ignored_overwrite", ignored, ignored.length);

  return { ok: true, plan: { project, wt, kept, member, base: B, target: T, commits: own, files, since, incoming: commits - own + remote, diverged, ...(onto ? { onto } : {}), changed, tree }, basis };
}

const behindError = (store: Store, projectId: string) => wtError(409, "merge_base_behind", ERROR_CODES.merge_base_behind.ko + cardHint(store, projectId));
/**
 * 0.4.0: 대표에게 묻지 않고 넣어도 되는 반영인가(MERGE_RULES.withoutAsking). 아니면 까닭을 적어 카드로 묻게 한다. 의존성 변경만으로는 묻지 않는다: 돌려주어 완료 소식에 적게 한다.
 * - 대표의 답을 기다리는 카드(이 작업본의 합치기·PR 카드, 그 팀장의 결재)가 있으면 넣지 않는다. 물어 놓고 답 전에 넣으면 카드가 '이미 합쳤습니다'로 닫힌다.
 * - 본판이 원격보다 뒤처졌거나 이 작업본의 PR 이 열려 있으면 PR 로 합치는 저장소다: 여기서 합치면 원격과 갈라진다.
 * - 닫은 팀장의 남은 폴더와 그사이 브랜치를 옮긴 프로젝트 폴더는 대표가 정할 것이다: 앞의 것은 이어진 요청(취소 포함)을 알 수 없고, 뒤의 것은 대표가 하던 브랜치에 들어간다.
 * - 대표가 이 일을 합치자는 물음에 좋다고 하지 않은 적이 있으면(카드의 '고칠 게 있어요', '지금 합칠까요?'에 마다함) 고친 뒤에도 다시 보인다.
 * - 완료 보고 뒤에 대표가 이 작업의 코드 줄에 의견을 달았으면, 고쳐서 다시 완료로 보고할 때까지 묻지 않고 넣지 않는다.
 * - 아직 본판에 없는 다른 팀장의 커밋을 받아 왔으면 묻는다. 그 일은 끝나지 않았거나 대표가 미뤄 둔 것일 수 있고, 여기의 검사는 그 팀장의 것을 보지 않는다.
 * - 비밀 값과 큰 파일은 지금 내용만이 아니라 중간 커밋도 본다. 합치면 기록에 남는다. 하위 모듈은 가리키는 커밋만 보이고 안의 내용을 볼 수 없어 묻는다.
 */
async function autoCheck(ctx: MergeCtx, project: Project, wt: WorktreeRecord, seen: { base: string; since: string; target: string; behind: boolean; diverged: boolean; big: boolean; member: Member | null; moved: boolean; requests: OwnerRequest[] }): Promise<ChangeRisk[]> {
  const { store, git } = ctx, waiting = waitingCard(store, wt, seen.member);
  if (waiting) throw new ApiError(409, `${ERROR_CODES.merge_owner_waiting.ko} (#${waiting})`, "merge_owner_waiting");
  // 작업본이 다른 브랜치에 서 있거나 rebase 도중이면 팀장이 끝냈다고 한 것과 브랜치 끝이 다를 수 있다.
  if (wt.state === "active") requireOwnBranch(wt);
  if (seen.behind) throw behindError(store, project.id);
  const why: ServerTextCode[] = [];
  if (seen.diverged) why.push("worktree.card_why.diverged");
  if (wt.state === "kept") why.push("worktree.card_why.kept");
  if (seen.moved) why.push("worktree.card_why.branch");
  if (seen.requests.some(r => r.stage === "dropped")) why.push("worktree.card_why.dropped");
  if (heldByOwner(store, wt, seen.requests)) why.push("worktree.card_why.held");
  if (reviewedSinceDone(store, wt)) why.push("worktree.card_why.review");
  if (hasOpenPr(store, wt)) why.push("worktree.card_why.pr");
  const others = await otherLeads(ctx, project, wt, [seen.base, seen.since], seen.target);
  if (!others) throw wtError(409, "merge_unknown");
  if (others.length) why.push("worktree.card_why.others");
  if (wt.doneHead !== seen.target) why.push("worktree.card_why.not_done");
  if (seen.big) why.push("worktree.card_why.big");
  const changes = new Changes({ store, git }), brief = await changes.mergeBrief(project.id, wt.id, seen.since, seen.target);
  if (!brief) throw new ApiError(409, `${ERROR_CODES.changes_unreadable.ko}${cardHint(store, project.id)}`, "changes_unreadable");
  if (!seen.big && brief.lines > AUTO_MAX_LINES) why.push("worktree.card_why.lines");
  if (brief.submodules) why.push("worktree.card_why.submodule");
  why.push(...brief.risks.filter(risk => risk !== "dependency").map(risk => RISK_NAMES[risk]));
  // 큰 것은 이미 카드로 간다. 읽지 못했으면 없다고 하지 않는다.
  if (!seen.big && !brief.risks.includes("secret") && await changes.secretInHistory(project.id, seen.since, seen.target, true) !== false) why.push("worktree.card_why.secret_history");
  if (!seen.big && !brief.risks.includes("large") && await changes.largeInHistory(project.id, seen.since, seen.target) !== false) why.push("worktree.card_why.large_history");
  if (why.length) throw new ApiError(409, `${ERROR_CODES.merge_needs_card.ko} (${why.map(code => renderServerText(textRef(code), "ko")).join(", ")})`, "merge_needs_card");
  return brief.risks;
}
/** 이 일을 두고 대표의 답을 기다리는 결재의 id. 이 작업본의 합치기·PR 카드(실행 중 포함)와 그 팀장이 물은 것이다. */
function waitingCard(store: Store, wt: WorktreeRecord, member: Member | null): string | null {
  const cards = serverCards(store), own = [...cards.list("merge", wt.projectId), ...cards.list("pr", wt.projectId)]
    .find(card => card.target.worktreeId === wt.id && (card.state === "running" || card.state === "asked" && store.getDecision(card.decisionId)?.status === "open"));
  return own?.decisionId ?? (member ? store.listOpenDecisionsByMember(member.id)[0]?.id : null) ?? null;
}
/** 지난 반영 뒤로 대표가 이 일을 합치자는 물음에 '합치기'나 '그렇게 해 줘'가 아닌 답을 했는가. */
function heldByOwner(store: Store, wt: WorktreeRecord, requests: OwnerRequest[]): boolean {
  if (serverCards(store).list("merge", wt.projectId).some(card => {
    const decision = card.target.worktreeId === wt.id && card.createdAt > workSince(wt) ? store.getDecision(card.decisionId) : null;
    return !!decision && decision.status !== "open" && decision.status !== "closed" && decision.choice !== decision.options[0]?.k;
  })) return true;
  return requests.some(r => mergeOfferDeclined(store.db, r.projectId, r.id));
}
/** 마지막 완료 보고 뒤에 대표가 이 작업본의 코드 줄에 의견을 달았는가('바뀐 파일 보기'). */
function reviewedSinceDone(store: Store, wt: WorktreeRecord): boolean {
  const done = wt.memberId ? store.lastDoneAt(wt.projectId, wt.memberId) : null, since = done ? Date.parse(done) : workSince(wt);
  return reviewRows(store.db, wt.projectId, 50).some(row => row.review.source === wt.id && row.review.scope !== "last_merge" && Date.parse(row.at) > since);
}
/** 넣을 커밋 가운데 본판에 아직 없는 다른 팀장의 브랜치에도 있는 것이 있으면 그 팀장들의 이름. 어느 쪽이 받아 온 것인지는 가리지 않는다. 읽지 못하면 null. */
async function otherLeads({ store, git }: MergeCtx, project: Project, wt: WorktreeRecord, known: string[], target: string): Promise<string[] | null> {
  const names: string[] = [], left = (...more: string[]) => countOf(git, project.cwd, ["rev-list", "--count", target, "--not", ...known, ...more]), all = await left();
  for (const row of store.listWorktrees(project.id, ["active", "kept"])) {
    const tip = row.id !== wt.id ? await revParse(git, project.cwd, `refs/heads/${row.branch}`) : null;
    if (!tip) continue;
    const rest = await left(tip);
    if (all === null || rest === null) return null;
    if (rest !== all) names.push(nameOf(store, row));
  }
  return names;
}
/** 작업본이 자기 브랜치에 서 있고 끝나지 않은 rebase·bisect 가 없어야 한다. */
function requireOwnBranch(wt: WorktreeRecord): void {
  const at = headBranch(wt.path), ops = inProgress(wt.path);
  if (at !== wt.branch || ops.length) throw new ApiError(409, `${ERROR_CODES.merge_head_moved.ko} (${[`${wt.branch}, ${at ?? "HEAD"}`, ...ops].join(", ")})`, "merge_head_moved");
}
/** 이 작업본에서 올린, 아직 끝나지 않은 PR 이 있는가(서버가 지켜보는 것만). */
function hasOpenPr(store: Store, wt: Pick<WorktreeRecord, "id" | "projectId">): boolean {
  return !!store.db.query("SELECT 1 FROM github_targets WHERE project_id = ? AND worktree_id = ? AND kind = 'pr' AND state NOT IN ('merged', 'closed') LIMIT 1").get(wt.projectId, wt.id);
}

/**
 * 추천안으로 먼저 한 커밋(시작한 커밋 뒤부터 완료로 보고한 커밋까지)이 되돌리지 않은 채 T 에 남아 있는가. 본판에 이미 들어간 것은 세지 않는다.
 * 어느 커밋이 그 일의 것인지는 모르므로 그 사이의 것을 모두 본다. 되돌림은 git revert 가 남기는 글로 안다. 읽지 못하면 남은 것으로 본다.
 */
async function firstCommitsLeft(git: WorktreeGit, cwd: string, B: string, T: string, card: { base?: string; stop?: string }): Promise<boolean> {
  if (!card.base) return true;
  const log = await git.run(cwd, ["log", "--no-merges", "--format=%H%x00%B%x00", T, "--not", B, card.base], { timeoutMs: WT_TIMEOUTS.read });
  const after = card.stop ? await git.run(cwd, ["rev-list", T, "--not", card.stop], { timeoutMs: WT_TIMEOUTS.read }) : null;
  if (log.code !== 0) return true;
  const later = new Set(after?.code === 0 ? after.stdout.split("\n") : []), reverted = new Set<string>(), parts = log.stdout.split("\0");
  // 새것부터 본다: 되돌린 것을 다시 되돌렸으면 앞의 되돌림은 없던 일이다.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const sha = parts[i]!.trim(), undone = [...parts[i + 1]!.matchAll(/^This reverts commit ([0-9a-f]{40})/gm)].map(m => m[1]!);
    if (reverted.has(sha)) continue;
    if (undone.length) for (const target of undone) reverted.add(target);
    else if (!later.has(sha)) return true;
  }
  return false;
}

/**
 * 반영된 작업본에 더 물을 것을 거둔다: 끝난 일 알림, 이 팀장의 '반영 기다림' 표시(턴 끝에 깨우지 않는다), 열린 반영 카드(카드가 아닌 길로 반영했을 때).
 * 답을 받아 도는 카드는 그대로 두고 그 카드의 실행·복구가 끝낸다.
 */
function settleMerged(ctx: MergeCtx, wt: WorktreeRecord): void {
  const { store } = ctx;
  saveNag(store, wt.id, null);
  if (wt.memberId && store.getMember(wt.memberId)) ctx.flows.clearMergeWaiting(wt.memberId);
  for (const card of serverCards(store).list("merge", wt.projectId)) if (card.target.worktreeId === wt.id) serverCards(store).withdraw(card.decisionId, textRef("card.merge_already"));
}

/** 도구 응답 글과, 남은 작업본(kept)을 건드렸는지(대표 할 일의 수를 고쳐 쓴다). */
export interface MergeOutcome { text: string; kept: boolean }

/** 검사를 지난 반영을 실제로 합치고 뒤처리까지 한다. inspectMerge 를 부른 그 잠금 안에서 이어 부른다(본판이 그사이 움직였는지는 mergeIntoBase 가 다시 본다). */
export async function executeMerge(ctx: MergeCtx, lead: Member, plan: MergePlan, basis: MergeBasis): Promise<MergeOutcome> {
  const { store, git, host } = ctx;
  const { project, wt, kept, member, base: B, target: T, commits, files, changed, tree } = plan;
  const render = (ref: ServerTextRef) => store.renderText(ref);

  // ---- 실행 ----
  const subjectsAll = await commitSubjects(git, project.cwd, B, T);
  const subjects = subjectsAll.slice(0, SUBJECTS_MAX);
  const more = subjectsAll.length > SUBJECTS_MAX ? render(textRef("worktree.merge_more", { count: String(subjectsAll.length - SUBJECTS_MAX) })) : null;
  const handle = member?.handle ?? wt.handle;
  const message = [
    `Merge branch '${wt.branch}' — ${member?.name ?? wt.memberName}`, "",
    ...subjects.map(s => `- ${s}`), ...(more ? [`- ${more}`] : []), "",
    `IAMCEO-Member: ${handle}`, ...basis.requests.map(r => `IAMCEO-Request: ${r.id}`), "",
  ].join("\n");
  const run = await mergeIntoBase(ctx, project, wt, { base: B, target: T, message, changed, tree });
  if (!run.ok) {
    if (run.code === "merge_left_dirty") leftDirty(ctx, project, wt);
    throw run.files.length ? withFiles(run.code, run.files, run.files.length) : wtError(409, run.code);
  }

  // ---- 성공 뒤 ----
  const sha = run.commit.slice(0, 9);
  const now = ctx.now();
  const requestList = basis.requests.map(r => `#${r.id}(${r.stage})`).join(", ");
  // 다른 브랜치에 넣은 일은 그 브랜치가 지워지면 가리키는 것이 없다. 끝 커밋을 남긴다.
  if (plan.onto) await saveRef(git, project.cwd, "merged", wt.dir, T, now);
  // 완료 보고는 방금 넣은 일의 것이다. 비우지 않으면 다음 일의 중간 커밋이 '끝난 일'로 보인다(undelivered).
  store.patchWorktree(wt.id, { mergedAt: now, mergeCommit: run.commit, mergeBaseBefore: B, mergeStartedAt: null, mergeTarget: null, lastAhead: 0, lastCheckedAt: now, ffPending: !kept && !!member, doneHead: null, ...(plan.onto ? { baseRef: plan.onto.branch } : {}) });
  settleMerged(ctx, wt);
  const activity = textRef("worktree.merge_activity", { sha, commits: String(commits), files: String(files), requests: requestList || "-" });
  host.activity(lead.id, activity);
  if (member && member.id !== lead.id) host.activity(member.id, activity);
  const lines: string[] = [render(textRef("worktree.merge_done", {
    base: wt.baseRef, branch: wt.branch, commits: String(commits), files: String(files), sha,
    subjects: [...subjects, ...(more ? [more] : [])].join(" / ") || "-",
  }))];
  if (requestList) lines.push(render(textRef("worktree.merge_requests", { list: requestList })));
  // 완료 보고 때의 브랜치 끝과 다르면 알린다(막지 않는다, §12-1).
  if (!wt.doneHead) lines.push(render(textRef("worktree.merge_no_done_report")));
  else if (wt.doneHead !== T) {
    const after = await countOf(git, project.cwd, ["rev-list", "--count", `${wt.doneHead}..${T}`]);
    lines.push(render(textRef("worktree.merge_after_done", { count: after === null ? "?" : String(after) })));
  }
  if (!kept && member) {
    // 맞추기(W11 성공 뒤 3): 팀장이 쉬는 중이면 같은 잠금 안에서 worktreeHold 를 세우고 ff. 일하는 중이면 ff_pending 으로 두고 턴 끝(W9)이 한다.
    // 무시 파일에 막혔으면 '쉬는 때 서버가 한다'가 아니라 막혔다는 것과 파일 수를 알린다(팀장이 옮겨야 맞춘다).
    const ff = await fastForwardAfterMerge(ctx, store.getWorktree(wt.id)!);
    const blocked = ff === "blocked" ? ctx.flows.ffBlockedOf(wt.id) : [];
    if (blocked.length) lines.push(render(textRef("worktree.merge_ff_blocked", { count: String(blocked.length), files: fileList(blocked) })));
    else if (store.getWorktree(wt.id)?.ffPending) lines.push(render(textRef("worktree.merge_ff_later")));
  }
  let keptTouched = false;
  if (kept) {
    // 닫힌 팀장의 남은 작업본: ff 없이 정리 판정을 다시 한다(안전하면 지우고 gone, 아니면 kept 그대로. 반영 안 된 커밋은 0 이 됐다).
    const outcome = await ctx.flows.removeWorktree(store.getWorktree(wt.id)!, "safe");
    lines.push(render(outcome.removed ? textRef("worktree.merge_kept_cleared") : textRef("worktree.merge_kept_left", { reasons: (outcome.judge?.reasons ?? [outcome.reason ?? "?"]).join(", ") })));
    keptTouched = true;
  }
  // 묻지 않고 넣었으면 대표는 이 소식으로만 안다. 되돌리는 길도 PM 이 알고 있어야 한다.
  if (basis.auto) {
    lines.push(render(textRef("worktree.merge_auto_tell", { sha })));
    if (basis.risks?.includes("dependency")) lines.push(render(textRef("worktree.merge_auto_dependency")));
  }
  lines.push(render(textRef("worktree.merge_revert_hint", { sha })));
  return { text: lines.join("\n"), kept: keptTouched };
}

/** 반영할 기록(W11 검사 1). 맞지 않으면 merge_not_worktree(반영할 수 있는 기록 목록과 함께) 또는 merge_nothing(removed). */
function pickTarget(store: Store, project: Project, input: TeamMergeInput): WorktreeRecord {
  let wt: WorktreeRecord | null = null;
  if (input.member !== undefined) {
    // 닫힌 팀장(명부에 없음)은 member 로 고를 수 없다: 아래 목록(남은 작업본 id)과 함께 merge_not_worktree 로 알려 worktree 로 다시 부르게 한다.
    const member = store.findMember(project.id, input.member);
    wt = member ? store.getWorktreeForMember(member.id) : null;
    if (wt?.state === "removed") throw wtError(409, "merge_nothing");
    if (wt?.state !== "active") wt = null;
  } else if (input.worktree !== undefined) {
    const found = store.getWorktree(input.worktree.trim());
    if (found && found.projectId === project.id) {
      if (found.state === "removed") throw wtError(409, "merge_nothing");
      if (found.state === "active" || found.state === "kept") wt = found;
    }
  }
  if (wt) return wt;
  const candidates = store.listWorktrees(project.id, ["active", "kept"]).map(r => `${r.memberName}(${r.id}, ${r.state})`);
  throw new ApiError(409, `${ERROR_CODES.merge_not_worktree.ko}${candidates.length ? `: ${candidates.join(", ")}` : ""}`, "merge_not_worktree");
}

/** 일하는 중(W11 검사 2): 상태 working, 또는 턴·띄우기·다시 열기·펌프·닫기·worktreeHold·끝나지 않은 생명주기 중 하나. */
function memberBusy(ctx: MergeCtx, member: Member): boolean {
  const fresh = ctx.store.getMember(member.id) ?? member;
  return fresh.status === "working" || ctx.host.sessionBusy(member.id);
}

/**
 * 완료 보고 직후의 반영(12-21 실측): 대상이 살아 있는 작업본 팀장(기록 active)이고 지금 일하는 중이며, 그 팀장의 마지막 보고가 '완료'이고 브랜치 끝이
 * done_head 이면 그 턴이 끝나기를 최대 MERGE_TURN_WAIT_MS(host.mergeTurnWaitMs) 기다린다. 그 밖에는 기다리지 않는다(0). 기다린 시간(ms)을 돌려준다.
 * 잠금을 잡지 않고 읽기만 한다(기록·상태·브랜치 끝). 판정은 기다린 뒤 잠금 안에서 처음부터 다시 한다(mergeLocked).
 * 교착 없음: 여기는 어떤 잠금도 쥐지 않고, 팀장의 턴 끝(실행기 사건 → onTurnEnd → W9)은 이 도구 호출을 기다리지 않는다. 상한이 있어 늘 끝난다.
 */
export async function awaitDoneTurnEnd(ctx: MergeCtx, lead: Member, input: TeamMergeInput): Promise<number> {
  const limit = ctx.host.mergeTurnWaitMs ?? MERGE_TURN_WAIT_MS;
  if (limit <= 0) return 0;
  const { store } = ctx;
  let wt: WorktreeRecord | null = null;
  if (input.member !== undefined) {
    const target = store.findMember(lead.projectId, input.member);
    wt = target ? store.getWorktreeForMember(target.id) : null;
  } else if (input.worktree !== undefined) {
    wt = store.getWorktree(input.worktree.trim());
  }
  const member = wt?.memberId ? store.getMember(wt.memberId) : null;
  if (!wt || !member || wt.projectId !== lead.projectId || wt.state !== "active" || !wt.doneHead || !memberBusy(ctx, member)) return 0;
  if (!store.lastReportDone(member.projectId, member.id)) return 0;
  // 시계는 실제 시간이다(ctx.now 는 시험이 바꾸는 기록 시각이다).
  const started = Date.now();
  if (await ctx.flows.branchHead(wt) !== wt.doneHead) return Date.now() - started;
  // 턴 끝 = 일하는 중이 풀리고 그 턴의 W9 점검(앞섬·미커밋 기록, 본판 변경 감지, 미뤄 둔 맞추기)도 끝난 때. 점검이 본판 status 를 읽는 동안 merge 를 돌리지 않는다.
  const turnOpen = () => memberBusy(ctx, member) || !!ctx.host.turnEndRunning?.(member.id);
  while (Date.now() - started < limit && !ctx.host.closed() && store.getMember(member.id) && turnOpen()) await Bun.sleep(MERGE_TURN_POLL_MS);
  return Date.now() - started;
}

/** 이 대표 원문이 이 작업본의 반영 카드에 말로 한 답이면 그 카드(여럿이면 마지막). '고칠 것이 있어요'를 고른 글은 카드의 커밋을 허락한 것이 아니라 지금처럼 원문으로만 본다. */
function answeredCard(ctx: MergeCtx, lead: Member, wt: WorktreeRecord, input: TeamMergeInput): ServerCard<"merge"> | null {
  const cards = input.userQuote?.trim() ? serverCards(ctx.store).list("merge", lead.projectId).filter(card => card.target.worktreeId === wt.id) : [];
  const source = cards.length ? ctx.host.findQuoteSource?.(lead.projectId, input.userQuote!)?.id : null;
  if (!source) return null;
  return cards.filter(card => {
    const decision = ctx.store.getDecision(card.decisionId);
    return !!decision && (decision.id === source || decision.answerSourceMessageId === source) && (!decision.choice || decision.choice === decision.options[0]?.k);
  }).sort((a, b) => a.createdAt - b.createdAt).at(-1) ?? null;
}
const cardChanged = (store: Store, code: "worktree.merge_card_said_moved" | "worktree.merge_card_said_branch", params: Record<string, string> = {}): ApiError =>
  new ApiError(409, store.renderText(textRef(code, params)), "server_card_changed");

/**
 * 근거(W11 검사 4·5, §12-1 ③). 대표 원문(findQuoteSource 로 확인된 글)이 '새것'이면 quote, 아니면 pmMayMerge 면 pm.
 * 비서 모드 PM 이면 이 기록의 팀장에게 지난 반영 뒤 이어진 요청(단계 무엇이든)을 모두 함께 반영한다: 원문은 그 요청들 가운데 가장 늦게 생긴 것보다 뒤의
 * 대표 글이거나 그 요청 자신의 원문이어야 새것이다. 이어진 요청에 취소(dropped)가 있으면 pmMayMerge 로는 넘지 못하고 취소 뒤의 원문이 있어야 한다.
 * 묻지 않고 반영하는 프로젝트에서는 새것이라도 끝난 일을 보고 한 말(saidOfResult)이나 카드에 한 답이 아니면 묻지 않는 길(auto)로 본다: 일을 시킨 말만 싣고
 * 삭제·DB·비밀 값 검사를 건너뛰지 못하게 한다. 비서의 제안에 '응' 한 것도 물음에 확인할 것이 없었으므로 같다.
 */
function judgeBasis(ctx: MergeCtx, lead: Member, wt: WorktreeRecord, input: TeamMergeInput, answered: boolean): MergeBasis {
  const { store } = ctx;
  const mode = store.getWorktreeMode(lead.projectId);
  const found = input.userQuote?.trim() ? ctx.host.findQuoteSource?.(lead.projectId, input.userQuote) ?? null : null;
  const requests = isPm(store, lead) ? linkedRequests(store, wt) : [];
  // 0.4.0: '다 만들었는데 지금 반영할까요?'에 좋다고 한 글은 물은 요청 하나만 든 작업본의 근거다. 그 사이 요청이 더 이어졌거나 취소한 것이 섞였으면 아니다.
  const merges = found?.suggestion, suggested = merges?.signal === "unmerged" && merges.answer === "yes" && requests.length === 1 && requests[0]!.id === merges.requestId && requests[0]!.stage !== "dropped";
  // 0.4.0: 다른 제안의 답, 되풀이로 들어온 글, 예약의 원래 글은 반영의 근거가 아니다(요청의 근거 글이어도).
  const quote = found?.limit && !suggested ? null : found;
  const dropped = requests.filter(r => r.stage === "dropped");
  const quoteAt = quote?.at ? Date.parse(quote.at) : NaN;
  const after = (iso: string | null | undefined) => !!iso && Number.isFinite(quoteAt) && quoteAt > Date.parse(iso);
  const latest = requests.reduce<OwnerRequest | null>((a, r) => (!a || Date.parse(r.createdAt) > Date.parse(a.createdAt) ? r : a), null);
  const fresh = !!quote && (!latest || after(latest.createdAt) || (latest.stage !== "dropped" && latest.sourceMessageIds.includes(quote.id)))
    && dropped.every(r => after(r.closedAt ?? r.createdAt));
  const listed = (list: OwnerRequest[]) => list.map(r => `#${r.id}(${r.stage}) ${clip(r.summary, 60)}`).join("; ");
  const auto = !mode.pmMayMerge && mergesWithoutAsking(store, lead.projectId);
  if (fresh && auto && !answered && (suggested || !saidOfResult(store, wt, requests, quote!))) return { kind: "pm", requests, auto };
  if (fresh) return { kind: "quote", requests, ...(suggested ? { suggested } : {}) };
  if (dropped.length) {
    if (quote) throw new ApiError(409, `${ERROR_CODES.merge_quote_stale.ko} (${listed(requests)})`, "merge_quote_stale");
    throw new ApiError(409, `${ERROR_CODES.merge_quote_required.ko}${cardHint(store, lead.projectId)} (${listed(dropped)})`, "merge_quote_required");
  }
  if (mode.pmMayMerge) return { kind: "pm", requests };
  if (auto) return { kind: "pm", requests, auto };
  if (quote) throw new ApiError(409, `${ERROR_CODES.merge_quote_stale.ko} (${listed(requests)})`, "merge_quote_stale");
  throw wtError(409, "merge_quote_required", ERROR_CODES.merge_quote_required.ko + cardHint(store, lead.projectId));
}
/** 대표가 끝난 일을 두고 한 말인가: 마지막 완료 보고 뒤의 글이다. 완료 보고가 없으면 이 일을 시작한 뒤의 글이고, 일을 시킨 그 글은 아니다. */
function saidOfResult(store: Store, wt: WorktreeRecord, requests: OwnerRequest[], quote: { id: string; at?: string | null }): boolean {
  const at = quote.at ? Date.parse(quote.at) : NaN, done = wt.memberId ? store.lastDoneAt(wt.projectId, wt.memberId) : null, since = workSince(wt);
  if (done && Date.parse(done) > since) return at > Date.parse(done);
  return at > since && !requests.some(r => r.sourceMessageIds.includes(quote.id));
}
/**
 * 끝난 작은 일을 묻지 않고 반영하는 프로젝트인가. 커밋을 묻기로 한 프로젝트(비서 없이 쓰다 올린 곳의 처음 값)는 반영도 묻고,
 * '묻지 않고 합치기'를 켰다가 끈 프로젝트는 먼저 물어 달라고 고른 것이라 늘 묻는다.
 */
export function mergesWithoutAsking(store: Store, projectId: string): boolean {
  return MERGE_RULES.withoutAsking && store.secretaryModeOn(projectId) && !asksToCommit(store, projectId) && !store.worktreeMergeDeclined(projectId);
}
/** 반영 카드를 쓸 수 있으면 그 길을 함께 알린다. */
const cardHint = (store: Store, projectId: string): string => mergeCardsOn(store, projectId) ? `. ${renderServerText(textRef("worktree.merge_card_hint"), "ko")}` : "";

/**
 * 이 기록의 팀장에게 지난 반영(없으면 기록을 만든 때, 일하던 도중 폴더를 붙여 받았으면 그 일이 이어진 때) 뒤에 이어진 요청(단계 무엇이든, 만든 차례). 시각은 ms 로 견준다(§12-7).
 * 0.5.0: 지시가 팀장에게 들어간 때로 센다. 아직 들어가지 않은 지시로만 이어진 요청은 이번에 든 일이 아니고, 들어간 뒤의 반영이 센다(취소 확인도 그때 걸린다).
 */
export function linkedRequests(store: Store, wt: Pick<WorktreeRecord, "memberId" | "mergedAt" | "createdAt" | "setup">): OwnerRequest[] {
  if (!wt.memberId) return [];
  const since = workSince(wt);
  const book = secretaryBook(store);
  const ids = [...new Set(book.memberLinks(wt.memberId).filter(l => l.entered && Date.parse(l.enteredAt ?? l.createdAt) > since).map(l => l.requestId))];
  return ids.map(id => book.request(id)).filter((r): r is OwnerRequest => !!r).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/**
 * 본판 merge 한 번(W11 실행 1~5). 잠금 안에서. 일지를 먼저 적고, 본판 HEAD 가 아직 B 인지 보고, `merge --no-ff -F <메시지 파일> T` 를 돌린다.
 * 실패하면 까닭을 가른 뒤 `merge --abort`(MERGE_HEAD 가 있을 때) 로 되돌리고 HEAD == B·MERGE_HEAD 없음·index.lock 없음을 확인한다.
 * 성공 기록(merged_at 등)과 일지 지우기는 부르는 쪽이 같은 쓰기로 한다. 실패하면 여기서 일지를 지운다.
 */
export async function mergeIntoBase(ctx: MergeCtx, project: Project, wt: WorktreeRecord, opts: { base: string; target: string; message: string; changed: string[]; tree: string }): Promise<MergeRun> {
  const { store, git } = ctx;
  ctx.flows.assertLocked(project.id);
  const commonDir = join(project.cwd, ".git");
  store.patchWorktree(wt.id, { mergeStartedAt: ctx.now(), mergeTarget: opts.target, mergeBaseBefore: opts.base });
  const clearJournal = () => { if (store.getWorktree(wt.id)) store.patchWorktree(wt.id, { mergeStartedAt: null, mergeTarget: null }); };
  if (await revParse(git, project.cwd, "HEAD") !== opts.base) { clearJournal(); return { ok: false, code: "merge_conflict_race", files: [] }; }
  const file = join(ctx.host.home, "run", `wt-${wt.id}.merge-msg`);
  const before = await baseStatus(git, project.cwd, WT_TIMEOUTS.read);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, opts.message, { mode: 0o600 });
    // 사용자 훅·서명 설정은 존중한다(--no-verify 를 쓰지 않는다). 120초를 넘으면 묶음째 SIGKILL 한다(spawnGit).
    // merge.autostash 를 켠 저장소에서도 치우지 않는다: 대표가 고치던 파일과 겹치면 git 이 합친 뒤 되돌리다가 그 파일에 충돌 표시를 쓰고도 성공으로 끝난다. 끄면 겹칠 때 시작 전에 거절한다.
    const merged = await git.run(project.cwd, ["merge", "--no-ff", "--no-autostash", "--no-overwrite-ignore", "--no-edit", "-F", file, opts.target], { read: false, timeoutMs: WT_TIMEOUTS.merge });
    if (merged.code === 0) return { ok: true, commit: await revParse(git, project.cwd, "HEAD") ?? opts.target };
    git.note("merge", merged);
    // 끝난 뒤 훅(post-merge)이 시간을 넘긴 것처럼 커밋은 이미 생겼으면 성공이다. git 은 그 훅이 끝난 뒤에 MERGE_HEAD 를 지우므로 도중에 멈추면 그것만 남는다.
    const stashed = readHead(join(commonDir, AUTOSTASH));
    if (ownMergeHead(commonDir, opts.target) && await isMergeOf(git, project.cwd, "HEAD", opts.base, opts.target)) {
      await forgetMergeState(ctx, project, opts.base, opts.target);
      return { ok: true, commit: await revParse(git, project.cwd, "HEAD") ?? opts.target };
    }
    const failure = await classifyFailure(git, project.cwd, merged, opts.changed, before);
    const restored = await restoreBase(git, project.cwd, opts.base, { tree: opts.tree, changed: opts.changed });
    const left = restored ? await clearMergeLeftovers(git, project.cwd, before, opts) : [];
    if (restored) await giveBackAutostash(ctx, project, opts.base, stashed);
    clearJournal();
    return restored && !left.length ? failure : { ok: false, code: "merge_left_dirty", files: left };
  } finally { unlinkQuiet(file); }
}

/**
 * merge 가 실패한 까닭(되돌리기 전에 본다). git 글은 언어 설정에 따라 바뀌므로 읽지 않고 상태로 가른다:
 * MERGE_HEAD 가 없으면 시작 전에 거절한 것 → 바뀔 경로와 본판 status 가 겹치면 merge_local_changes(겹친 파일). MERGE_HEAD 가 있고 합치지 못한 경로가
 * 있으면 검사와 실행 사이의 충돌(merge_conflict_race). 그 밖(훅·서명·시간 초과)은 merge_failed.
 */
async function classifyFailure(git: WorktreeGit, cwd: string, merged: GitResult, changed: string[], before: Map<string, string> | null): Promise<MergeRun & { ok: false }> {
  const commonDir = join(cwd, ".git");
  if (!merged.timedOut && existsSync(join(commonDir, "MERGE_HEAD"))) {
    const unmerged = await git.run(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"], { timeoutMs: WT_TIMEOUTS.read });
    const files = unmerged.code === 0 ? unmerged.stdout.split("\0").filter(Boolean) : [];
    if (files.length) return { ok: false, code: "merge_conflict_race", files };
    return { ok: false, code: "merge_failed", files: [] };
  }
  if (!merged.timedOut) {
    const status = await git.run(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
    if (status.code === 0) {
      // 같은 경로이거나, 한쪽이 다른 쪽의 상위 폴더 자리다(추적 안 된 파일 자리에 폴더를 만드는 것도 git 이 거절한다).
      // merge 가 쓰다 만 파일은 대표의 변경이 아니다: merge 전에도 있던 것만 본다.
      const local = porcelainPaths(status.stdout).filter(path => !before || before.has(path)).map(path => path.replace(/\/$/, ""));
      const crosses = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
      const overlap = local.filter(path => changed.some(c => crosses(c, path)));
      if (overlap.length) return { ok: false, code: "merge_local_changes", files: overlap };
    }
  }
  return { ok: false, code: "merge_failed", files: [] };
}

/**
 * 되돌리기(W11 실행 4): MERGE_HEAD 가 있으면 `merge --abort`(15초). 없는데 index 가 이 merge 의 결과로 바뀐 채 남았으면(pre-merge-commit 훅이 도는 중
 * 시간이 넘어 죽었다: git 은 MERGE_HEAD 를 훅이 실패한 뒤에야 적는다, 임시 저장소 실측) `reset --merge` 로 같은 되돌리기를 한다. 이때만 하는 조건:
 * merge 전에 index == HEAD 였고(검사 7b), 지금 stage 된 경로가 모두 이 merge 가 바꾸는 경로이며 그 내용이 합친 결과 트리와 같다(대표의 것이 아니다).
 * `reset --merge` 는 stage 되지 않은 작업 폴더 변경(대표의 미커밋)을 남긴다. 그 뒤 HEAD == B, MERGE_HEAD 없음, index.lock 없음, index == HEAD 이면 참.
 * index.lock 은 지우지 않는다.
 */
async function restoreBase(git: WorktreeGit, cwd: string, base: string, merge?: { tree: string; changed: readonly string[] }): Promise<boolean> {
  const commonDir = join(cwd, ".git");
  if (existsSync(join(commonDir, "MERGE_HEAD"))) {
    const aborted = await git.run(cwd, ["merge", "--abort"], { read: false, timeoutMs: WT_TIMEOUTS.abort });
    git.note("merge --abort", aborted);
  } else if (merge && !existsSync(join(commonDir, "index.lock")) && await revParse(git, cwd, "HEAD") === base) {
    const staged = await stagedPaths(git, cwd);
    const touched = new Set(merge.changed);
    if (staged?.length && staged.every(path => touched.has(path))
      && (await git.run(cwd, ["diff", "--cached", "--quiet", merge.tree, "--", ...staged], { timeoutMs: WT_TIMEOUTS.read })).code === 0) {
      const reset = await git.run(cwd, ["reset", "-q", "--merge"], { read: false, timeoutMs: WT_TIMEOUTS.abort });
      git.note("reset --merge", reset);
    }
  }
  if (await revParse(git, cwd, "HEAD") !== base || existsSync(join(commonDir, "MERGE_HEAD")) || existsSync(join(commonDir, "index.lock"))) return false;
  return (await stagedPaths(git, cwd))?.length === 0;
}

/**
 * 0.3.2 점검: git merge 가 파일을 쓰다가 실패하면(쓸 수 없는 폴더, 디스크 부족) 이미 쓴 파일이 본판에 남는다. git 은 되돌리지 않고, 다음 반영은
 * 그 파일을 '본판의 저장 안 된 변경'으로 보고 계속 거절했다. merge 전에 깨끗했던 경로이고 내용이 합친 결과와 똑같은 것만 되돌린다.
 * 하나라도 다르면(사람이 그사이 썼을 수 있다) 손대지 않고 그 경로를 돌려준다.
 */
async function clearMergeLeftovers(git: WorktreeGit, cwd: string, before: Map<string, string> | null, opts: { base: string; tree: string; changed: readonly string[] }): Promise<string[]> {
  const after = await baseStatus(git, cwd, WT_TIMEOUTS.read);
  if (!before || !after) return [];
  const blob = async (at: string, path: string) => {
    const found = await git.run(cwd, ["rev-parse", "--verify", "-q", `${at}:${path}`], { timeoutMs: WT_TIMEOUTS.read });
    return found.code === 0 ? found.stdout.trim() : "";
  };
  const left: string[] = [];
  for (const path of opts.changed) {
    if (before.has(path) || !after.has(path)) continue;
    const full = join(cwd, path);
    const [ours, merged, original] = await Promise.all([
      existsSync(full) ? git.run(cwd, ["hash-object", "--path", path, "--", full], { timeoutMs: WT_TIMEOUTS.read }).then(r => r.code === 0 ? r.stdout.trim() : null) : "",
      blob(opts.tree, path), blob(opts.base, path),
    ]);
    if (ours === null || ours !== merged) { left.push(path); continue; }
    if (original) {
      const back = await git.run(cwd, ["checkout", "-q", opts.base, "--", `:(literal)${path}`], { read: false, timeoutMs: WT_TIMEOUTS.abort });
      if (back.code !== 0) left.push(path);
    } else unlinkQuiet(full);
  }
  return left;
}

/** 되돌리지 못했다(merge_left_dirty): PM 에게 알림 하나, 대표 할 일 하나. 서버는 더 손대지 않는다. */
function leftDirty(ctx: MergeCtx, project: Project, wt: WorktreeRecord): void {
  ctx.log(`[worktree] ${wt.id}: merge left ${project.cwd} mid-merge`);
  ctx.host.notifyLead(project.id, textRef("worktree.merge_left_dirty", { name: wt.memberName, path: project.cwd }), { news: true });
  try {
    ctx.store.createTodo({ projectId: project.id, who: SYSTEM_WHO, title: ctx.store.renderText(textRef("worktree.merge_left_dirty_todo", { path: project.cwd })),
      detail: ctx.store.renderText(textRef("worktree.merge_left_dirty_todo_detail")) });
  } catch (error) { ctx.log(`[worktree] merge todo: ${(error as Error).message}`); }
}

/**
 * 반영 뒤 맞추기(W11 성공 뒤 3, §12-7): 잠금 안에서. 팀장이 쉬는 중이면 worktreeHold 를 세우고 applyPendingFf(깨끗하면 `merge --ff-only <base>`,
 * ff 할 수 없으면 ff_pending 을 내린다. 무시 파일에 막혔으면 "blocked"). 일하는 중이면 ff_pending 그대로 두고 턴 끝(W9)이 한다.
 */
export async function fastForwardAfterMerge(ctx: MergeCtx, wt: WorktreeRecord): Promise<"done" | "skipped" | "dropped" | "blocked"> {
  ctx.flows.assertLocked(wt.projectId);
  const member = wt.memberId ? ctx.store.getMember(wt.memberId) : null;
  if (!wt.ffPending || wt.state !== "active") return "skipped";
  if (!member) { ctx.store.patchWorktree(wt.id, { ffPending: false }); return "dropped"; }
  if (memberBusy(ctx, member)) return "skipped";
  ctx.host.setHold(member.id, true);
  try { return await ctx.flows.applyPendingFf(wt); }
  finally { ctx.host.setHold(member.id, false); }
}

// ---- 기동 복구(W11, W6 기동 3) ----

/**
 * 반영 일지가 남은 기록(서버가 반영 중 죽었다). 잠금 안에서, 쓰기 서버만. 본판 HEAD 가 부모 (merge_base_before, merge_target) 인 merge 커밋이면
 * 성공을 마저 적는다(merge_recovered). 그 merge 의 git(`git -C <본판> merge … <target>`)이 아직 돌면(서버만 다시 켜졌고 git 은 훅을 마저 돈다)
 * 일지를 그대로 두고 돌아간다: 30초 틱(recheckMerges)·다음 기동이 다시 본다(MERGE_STUCK_MS 를 넘기면 merge_left_dirty). git 이 끝났으면
 * MERGE_HEAD 가 merge_target 일 때 `merge --abort` 뒤 확인하고(merge_reverted_on_restart, 되돌리지 못하면 merge_left_dirty), HEAD 가 아직
 * merge_base_before 인데 이 merge 의 결과가 stage 된 채 남았으면(훅 도중 죽음) 합친 결과와 같을 때만 `reset --merge` 로 되돌리고(아니거나
 * index.lock 이 남았으면 merge_left_dirty), 아무것도 남지 않았으면 본판은 반영 전 그대로다(merge_reverted_on_restart). 그 밖(사람이 이미 손댐)은
 * 손대지 않는다(merge_touched). 모두 PM 에게 깨우지 않는 알림 하나. 끝에 일지를 지운다.
 */
export async function recoverMerge(ctx: MergeCtx, wt: WorktreeRecord): Promise<void> {
  const { store, git, host } = ctx;
  ctx.flows.assertLocked(wt.projectId);
  if (wt.mergeStartedAt === null || !ctx.flows.writesAllowed()) return;
  const project = store.requireProject(wt.projectId);
  const commonDir = join(project.cwd, ".git");
  const B = wt.mergeBaseBefore, T = wt.mergeTarget;
  const name = wt.memberName, stashed = readHead(join(commonDir, AUTOSTASH));
  const clear = () => store.patchWorktree(wt.id, { mergeStartedAt: null, mergeTarget: null });
  // 커밋은 생겼는데 MERGE_HEAD 가 남았으면 끝난 뒤 훅(post-merge)이 도는 중이거나 그때 꺼진 것이다. 도는 중이면 아래에서 기다린다.
  if (B && T && ownMergeHead(commonDir, T) && await isMergeOf(git, project.cwd, "HEAD", B, T)
    && (!existsSync(join(commonDir, "MERGE_HEAD")) || ctx.now() - wt.mergeStartedAt >= MERGE_STUCK_MS || await mergeProcessAlive(git, project.cwd, T) === false)) {
    await forgetMergeState(ctx, project, B, T);
    const commit = await revParse(git, project.cwd, "HEAD") ?? T;
    const now = ctx.now();
    const alive = !!(wt.memberId && store.getMember(wt.memberId));
    // 다른 브랜치에 넣던 것이면(executeMerge 의 onto) 성공을 마저 적으며 기준도 옮긴다.
    const stands = mainBranch(project.cwd), into = stands && stands !== wt.baseRef && !stands.startsWith(BRANCH_PREFIX) ? stands : null;
    if (into) await saveRef(git, project.cwd, "merged", wt.dir, T, now);
    store.patchWorktree(wt.id, { mergedAt: now, mergeCommit: commit, mergeStartedAt: null, mergeTarget: null, lastAhead: 0, lastCheckedAt: now, ffPending: wt.state === "active" && alive, doneHead: null, ...(into ? { baseRef: into } : {}) });
    settleMerged(ctx, wt);
    host.notifyLead(project.id, textRef("worktree.merge_recovered", { name, branch: wt.branch, base: into ?? wt.baseRef, sha: commit.slice(0, 9) }));
    // 맞추기: 팀장이 쉬는 중이면 지금, 아니면 턴 끝(W9)이 한다.
    if (wt.state === "active" && alive) await fastForwardAfterMerge(ctx, store.getWorktree(wt.id)!);
    if (wt.state === "kept") {
      await ctx.flows.removeWorktree(store.getWorktree(wt.id)!, "safe");
      ctx.flows.refreshKeptTodo(project.id);
    }
    return;
  }
  if (T) {
    // 그 merge 의 git 이 아직 돌거나(ps 를 못 읽었으면 모름) 갓 생긴 index.lock 이 있다(다른 git 이 잠깐 쥔 것일 수 있다): 되돌리기를 그 git 과
    // 다투지 않게 일지를 두고 나중에 다시 본다. MERGE_STUCK_MS 를 넘기면 대표 할 일로 넘긴다.
    const alive = await mergeProcessAlive(git, project.cwd, T);
    const lockAge = fileAgeMs(join(commonDir, "index.lock"), ctx.now());
    if (alive !== false || (lockAge !== null && lockAge < INDEX_LOCK_STALE_MS)) {
      if (ctx.now() - wt.mergeStartedAt < MERGE_STUCK_MS) {
        ctx.log(`[worktree] ${wt.id}: merge into ${project.cwd} may still be running (${alive === null ? "ps unreadable" : alive ? "git alive" : "fresh index.lock"}); will check again`);
        return;
      }
      ctx.log(`[worktree] ${wt.id}: merge into ${project.cwd} still unresolved after ${Math.round(MERGE_STUCK_MS / 60_000)} min`);
      clear();
      leftDirty(ctx, project, wt);
      return;
    }
  }
  const mergeHead = readHead(join(commonDir, "MERGE_HEAD"));
  if (B && T && mergeHead === T) {
    const restored = await restoreBase(git, project.cwd, B);
    if (restored) await giveBackAutostash(ctx, project, B, stashed);
    clear();
    if (restored) host.notifyLead(project.id, textRef("worktree.merge_reverted_on_restart", { name }));
    else leftDirty(ctx, project, wt);
    return;
  }
  if (B && T && !mergeHead && await revParse(git, project.cwd, "HEAD") === B) {
    const staged = await stagedPaths(git, project.cwd);
    const locked = existsSync(join(commonDir, "index.lock"));
    if (staged === null || staged.length || locked) {
      // 훅 도중 죽은 merge 가 index 에 합친 결과를 stage 한 채 남겼다(MERGE_HEAD 는 훅이 실패한 뒤에야 적힌다). 합친 결과와 같을 때만 되돌린다.
      const merge = locked ? null : await mergePreview(git, project.cwd, B, T);
      if (merge && staged?.length && !staged.every(path => merge.changed.includes(path))) {
        // 이 merge 가 바꾸지 않는 경로가 stage 돼 있다: 그사이 사람이 손댄 것이라 건드리지 않는다.
        clear();
        host.notifyLead(project.id, textRef("worktree.merge_touched", { name }));
        return;
      }
      const restored = merge ? await restoreBase(git, project.cwd, B, merge) : false;
      if (restored) await giveBackAutostash(ctx, project, B, stashed);
      clear();
      if (restored) host.notifyLead(project.id, textRef("worktree.merge_reverted_on_restart", { name }));
      else leftDirty(ctx, project, wt);
      return;
    }
    // 아무것도 남지 않았다: 본판은 반영 전 그대로다.
    await giveBackAutostash(ctx, project, B, stashed);
    clear();
    host.notifyLead(project.id, textRef("worktree.merge_reverted_on_restart", { name }));
    return;
  }
  clear();
  host.notifyLead(project.id, textRef("worktree.merge_touched", { name }));
}

/** merge-tree 로 다시 구한 합친 결과(트리와 B 에서 바뀌는 경로). 충돌·못 읽으면 null. */
async function mergePreview(git: WorktreeGit, cwd: string, base: string, target: string): Promise<{ tree: string; changed: string[] } | null> {
  const preview = await git.run(cwd, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", base, target], { timeoutMs: WT_TIMEOUTS.mergeTree });
  const tree = preview.stdout.split("\0")[0]?.trim() ?? "";
  if (preview.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) return null;
  const changed = await changedPaths(git, cwd, base, tree);
  return changed ? { tree, changed } : null;
}

// ---- 완료 보고·지시 응답·명부(W10) ----

/** 완료 보고 때 구한 값(W10): 그 작업본 기록, 브랜치 끝(못 읽으면 null), 요약(못 읽으면 null). */
export interface DoneSnapshot { wt: WorktreeRecord; head: string | null; sum: WorktreeSummary | null; out: string }

/**
 * 작업본 팀장(기록 active, 폴더 있음)의 완료 보고면 거래 전에 브랜치 끝(done_head)과 요약을 구한다(각 상한 3초). 그 밖(공용 팀장·꺼진 프로젝트·총괄)은 null.
 * done_head 는 못 읽어도 null 로 적는다(반영 응답이 '완료 보고 기록 없음'을 알린다).
 */
export async function doneSnapshot(flows: WorktreeFlows, store: Store, member: Member): Promise<DoneSnapshot | null> {
  if (member.kind !== "worker") return null;
  const wt = store.getWorktreeForMember(member.id);
  if (!wt || wt.state !== "active" || !existsSync(wt.path)) return null;
  const project = store.getProject(wt.projectId);
  if (!project) return null;
  const [head, sum] = await Promise.all([flows.branchHead(wt, WT_TIMEOUTS.quick), flows.summaryOf(wt, WT_TIMEOUTS.quick)]);
  return { wt, head, sum, out: outPath(project.cwd, wt.dir) };
}

/** 완료 보고의 기록 갱신(done_head·last_*, 거래 안에서). */
export function recordDone(store: Store, snap: DoneSnapshot, now: number): void {
  if (!store.getWorktree(snap.wt.id)) return;
  store.patchWorktree(snap.wt.id, { doneHead: snap.head, ...(snap.sum ? { lastAhead: snap.sum.ahead, lastBehind: snap.sum.behind, lastDirty: snap.sum.dirty, lastCheckedAt: now } : {}) });
}

/** PM(총괄)에게 가는 report 전달 글 끝의 서버 줄(요약을 못 읽었으면 null). */
export function doneReportLine(store: Store, snap: DoneSnapshot): string | null {
  if (!snap.sum) return null;
  return store.renderText(textRef("worktree.report_line", { branch: snap.wt.branch, base: snap.wt.baseRef, ahead: String(snap.sum.ahead), dirty: String(snap.sum.dirty) }));
}

/** 커밋 안 한 변경이 있으면 post 응답의 systemInstruction 에 붙일 안내(없으면 null). */
export function doneUncommittedNote(store: Store, snap: DoneSnapshot): string | null {
  if (!snap.sum || snap.sum.dirty <= 0) return null;
  return store.renderText(textRef("worktree.uncommitted_on_done", { count: String(snap.sum.dirty), files: fileList(snap.sum.dirtyFiles), out: snap.out }));
}

/** 반영을 기다리는가(W10 roster mergeWaiting): 기록 active, 마지막으로 잰 앞섬이 0 보다 크고 그 뒤 반영되지 않았다. git 을 부르지 않는다. */
export function mergeWaiting(wt: WorktreeRecord): boolean {
  return wt.state === "active" && (wt.lastAhead ?? 0) > 0 && (wt.mergedAt === null || (wt.lastCheckedAt ?? 0) > wt.mergedAt);
}

/** 명부·비서 board 의 작업본 칸(W10). 작업본 팀장에게만, 캐시만 읽는다. 그 밖(공용 팀장·총괄·비서)은 빈 객체(칸 없음). */
export function worktreeRosterFields(store: Store, member: Pick<Member, "id" | "kind" | "worktree">): { workspace?: "own"; ahead?: number | null; dirty?: number | null; mergeWaiting?: boolean } {
  if (member.kind !== "worker" || !member.worktree) return {};
  const wt = store.getWorktreeForMember(member.id);
  if (!wt) return {};
  return { workspace: "own", ahead: wt.lastAhead, dirty: wt.lastDirty, mergeWaiting: mergeWaiting(wt) };
}

/**
 * team_assign 응답에 덧붙일 줄(W10): 작업본 팀장에게 반영 안 된 커밋이 있으면 unmerged_on_assign, 비서 모드 PM 이 이번 요청과 다른 이어진 요청 위에 얹으면
 * request_mix_on_assign, 켜진 프로젝트의 공용 팀장이면 shared_member_note. 막지 않는다. 해당이 없으면 빈 목록(응답은 지금 그대로).
 */
export function assignNotes(store: Store, target: Member, opts: { pm: boolean; requestIds?: readonly string[] }): string[] {
  if (target.kind !== "worker") return [];
  const wt = store.getWorktreeForMember(target.id);
  if (!wt) return sharedNotes(store, target);
  const lines: string[] = [];
  if (mergeWaiting(wt)) lines.push(store.renderText(textRef("worktree.unmerged_on_assign", { count: String(wt.lastAhead ?? 0) })));
  if (opts.pm && opts.requestIds?.length) {
    const now = new Set(opts.requestIds);
    const others = linkedRequests(store, wt).map(r => r.id).filter(id => !now.has(id));
    if (others.length) lines.push(store.renderText(textRef("worktree.request_mix_on_assign", { old: others.map(id => `#${id}`).join(", "), now: [...now].map(id => `#${id}`).join(", ") })));
  }
  return lines;
}

/** team_resume·team_assign 응답 줄(W10): 켜진 프로젝트(켜짐 기준)에서 대상이 공용 worker 면 shared_member_note. 그 밖은 빈 목록. */
export function sharedNotes(store: Store, target: Member): string[] {
  if (target.kind !== "worker" || !store.worktreeModeOn(target.projectId) || store.getWorktreeForMember(target.id)) return [];
  return [store.renderText(textRef("worktree.shared_member_note"))];
}

// ---- 끝난 일이 쌓이지 않게(0.4.0) ----

const nags = (store: Store) => store.loadApiRecovery<Record<string, Nag>>(NAG_KEY) ?? {};
function saveNag(store: Store, id: string, nag: Nag | null): void {
  const all = nags(store);
  if (!nag && !all[id]) return;
  if (nag) all[id] = nag; else delete all[id];
  for (const key of Object.keys(all)) if (!store.getWorktree(key)) delete all[key];
  store.saveApiRecovery(NAG_KEY, all);
}
function noteBlocked(ctx: MergeCtx, lead: Member, input: TeamMergeInput, error: unknown): void {
  if (!(error instanceof ApiError) || !TEMPORARY.has(error.code as ErrorCode) || !isPm(ctx.store, lead)) return;
  try {
    const wt = pickTarget(ctx.store, ctx.store.requireProject(lead.projectId), input);
    if (wt.doneHead) saveNag(ctx.store, wt.id, { head: wt.doneHead, blocked: error.code });
  } catch { /* 대상이 없다 */ }
}
/**
 * 완료로 보고했는데 본판에 없고, 카드도 PR 도 올라가지 않은 작업본. 닫은 팀장의 남은 폴더도 센다. 브랜치 끝이 완료 보고 때의 커밋이거나 그 안에 있는 것만이다: 그 뒤에 커밋이
 * 더 있으면 아직 하는 중이고, 다음 완료 보고를 기다린다.
 */
async function undelivered({ store, flows, git }: Pick<MergeCtx, "store" | "flows" | "git">, projectId: string): Promise<WorktreeRecord[]> {
  const asked = new Set(serverCards(store).list("merge", projectId).filter(card => card.state === "running" || store.getDecision(card.decisionId)?.status === "open").map(card => card.target.worktreeId));
  const rows = store.listWorktrees(projectId, ["active", "kept"]).filter(wt => wt.doneHead && mergeWaiting({ ...wt, state: "active" }) && !asked.has(wt.id) && !hasOpenPr(store, wt) && !provisionalBook(store).blockOn(projectId, wt.id));
  const cwd = rows.length ? store.requireProject(projectId).cwd : "", out: WorktreeRecord[] = [];
  for (const wt of rows) { const tip = await flows.branchHead(wt); if (tip && (tip === wt.doneHead || await isAncestor(git, cwd, tip, wt.doneHead!))) out.push(wt); }
  return out;
}
const nameOf = (store: Store, wt: WorktreeRecord) => (wt.memberId && store.getMember(wt.memberId)?.name) || wt.memberName;
/** 이름, 기록 id, 앞선 커밋 수의 목록(총괄에게 알리는 글). */
export const listOf = (store: Store, rows: readonly WorktreeRecord[], lang: "ko" | "en") => rows.map(wt => renderServerText(textRef("worktree.undelivered_item", { name: nameOf(store, wt), id: wt.id, count: String(wt.lastAhead ?? 0) }), lang)).join(", ");
/** PM 의 턴이 끝났을 때: 끝난 일이 본판에 없으면 물을 글을 돌려준다. 완료한 커밋마다 한 번. still 은 git 을 읽는 사이 물을 까닭이 사라지지 않았는지 다시 본다(사라졌으면 물은 것으로 적지 않는다). */
export async function undeliveredNote(ctx: Pick<MergeCtx, "store" | "flows" | "git">, projectId: string, still: () => boolean = () => true): Promise<string | null> {
  const { store } = ctx, rows = (await undelivered(ctx, projectId)).filter(wt => nags(store)[wt.id]?.head !== wt.doneHead);
  if (!rows.length || !still()) return null;
  for (const wt of rows) saveNag(store, wt.id, { head: wt.doneHead! });
  return store.renderText(textRef("worktree.undelivered", { list: langsParam(listOf(store, rows, "ko"), listOf(store, rows, "en")) }));
}
/** 10분 정리: 잠깐의 까닭으로 막혔던 반영이 풀렸으면 PM 을 한 번 깨운다. 아직 막혀 있으면 다음에 다시 본다. */
export async function recheckBlocked(ctx: MergeCtx): Promise<void> {
  const { store, flows } = ctx;
  for (const [id, nag] of Object.entries(nags(store))) {
    if (!nag.blocked || ctx.host.closed()) continue;
    const wt = store.getWorktree(id), lead = wt ? store.getConductor(wt.projectId) : null;
    if (!wt || !lead || wt.doneHead !== nag.head || !(await undelivered(ctx, wt.projectId)).some(row => row.id === id)) { saveNag(store, id, null); continue; }
    try {
      if (waitingCard(store, wt, wt.memberId ? store.getMember(wt.memberId) : null)) continue;
      const stuck = await flows.withLock(wt.projectId, LOCK_WAIT.other, async () => {
        const found = await inspectMerge(ctx, lead, { worktree: id }, { basis: "skip" });
        // 프로젝트 폴더가 갈라진 다른 브랜치에 서 있으면 카드로만 넣을 수 있다. 막힌 까닭이 풀린 것은 아니다.
        if (found.ok && found.plan.onto && !found.plan.onto.follows) return true;
        if (!found.ok) return !found.conflict && (TEMPORARY.has(found.code) || found.code === "merge_member_working");
        // 본판의 커밋 안 한 변경이 같은 파일이면 검사는 지나도 git 이 합치지 않는다.
        const local = await baseStatus(ctx.git, found.plan.project.cwd, WT_TIMEOUTS.read);
        return !local || found.plan.changed.some(file => local.has(file));
      });
      if (stuck) continue;
      saveNag(store, id, { head: nag.head });
      ctx.host.wakeLead?.(wt.projectId, store.renderText(textRef("worktree.undelivered_free", { list: langsParam(listOf(store, [wt], "ko"), listOf(store, [wt], "en")) })));
    } catch (error) { if (!(error instanceof ApiError)) ctx.log(`[worktree] ${id}: could not recheck the blocked merge (${(error as Error).message})`); }
  }
}

// ---- 도움 ----

/** 오류 코드 + 파일 이름(최대 10, 파일 이름 목록은 git 에서 온 글을 싣는 유일한 예외다). */
function withFiles(code: ErrorCode, files: readonly string[], count: number): ApiError {
  return new ApiError(409, `${ERROR_CODES[code].ko} (${count}: ${fileList(files)})`, code);
}

function fileList(files: readonly string[]): string {
  return files.slice(0, FILES_MAX).map(file => file.replace(/[\u0000-\u001f\u007f]+/g, " ")).join(", ") + (files.length > FILES_MAX ? ", …" : "");
}

export function clip(value: string, max: number): string {
  const chars = Array.from(value.replace(/\s+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

/** `rev-list --count …` 같은 수 하나. 못 읽으면 null. */
export async function countOf(git: WorktreeGit, cwd: string, args: string[]): Promise<number | null> {
  const result = await git.run(cwd, args, { timeoutMs: WT_TIMEOUTS.read });
  if (result.code !== 0) { git.note(args.slice(0, 2).join(" "), result); return null; }
  const n = Number(result.stdout.trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** 들어갈 커밋 제목(오래된 것부터). */
async function commitSubjects(git: WorktreeGit, cwd: string, base: string, target: string): Promise<string[]> {
  const result = await git.run(cwd, ["log", "--reverse", "--format=%s", `${base}..${target}`], { timeoutMs: WT_TIMEOUTS.read });
  return result.code === 0 ? result.stdout.split("\n").map(s => s.trim()).filter(Boolean) : [];
}

/** 커밋 B 와 합친 결과 트리 사이에 바뀌는 경로(이름 바꿈은 둘로 본다). 못 읽으면 null. */
export async function changedPaths(git: WorktreeGit, cwd: string, base: string, tree: string): Promise<string[] | null> {
  const result = await git.run(cwd, ["diff", "--name-only", "-z", "--no-renames", base, tree], { timeoutMs: WT_TIMEOUTS.read });
  return result.code === 0 ? result.stdout.split("\0").filter(Boolean) : null;
}

/**
 * 합친 결과가 본판 폴더에서 지울 무시 파일(ort 는 --no-overwrite-ignore 를 듣지 않는다, 임시 저장소 실측). 바뀔 경로마다 본판 폴더를 위에서부터 보아:
 * - 그 경로나 그 상위 경로가 본판에 '파일'(폴더가 아님)로 있으면 그 파일을 check-ignore 에 넣는다(상위면 합친 결과가 그 자리에 폴더를 만든다),
 * - 그 경로 자체가 본판에 '폴더'로 있으면(합친 결과가 그 자리에 파일을 만든다) 그 폴더 안의 무시 파일을 `ls-files -o -i` 로 찾는다.
 * 추적하지 않으며 무시되는 것만 낸다(check-ignore·ls-files -o 는 추적 파일을 내지 않는다). 못 읽으면 null.
 */
export async function ignoredOnDisk(git: WorktreeGit, cwd: string, paths: string[]): Promise<string[] | null> {
  const files = new Set<string>(), dirs = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join("/");
      let st: ReturnType<typeof lstatSync>;
      try { st = lstatSync(join(cwd, at)); } catch { break; }
      if (!st.isDirectory()) { files.add(at); break; }
      if (i === parts.length) dirs.add(at);
    }
  }
  const out = new Set<string>();
  if (files.size) {
    const checked = await git.run(cwd, ["check-ignore", "-z", "--stdin"], { timeoutMs: WT_TIMEOUTS.read, input: `${[...files].join("\0")}\0` });
    // check-ignore: 0 = 하나 이상 무시됨, 1 = 없음, 그 밖 = 오류.
    if (checked.code !== 0 && checked.code !== 1) { git.note("check-ignore", checked); return null; }
    if (checked.code === 0) for (const f of checked.stdout.split("\0").filter(Boolean)) out.add(f);
  }
  if (dirs.size) {
    const inside = await git.run(cwd, ["ls-files", "-o", "-i", "--exclude-standard", "-z", "--", ...dirs], { timeoutMs: WT_TIMEOUTS.read, env: { GIT_LITERAL_PATHSPECS: "1" } });
    if (inside.code !== 0) { git.note("ls-files (ignored in folder)", inside); return null; }
    for (const f of inside.stdout.split("\0").filter(Boolean)) out.add(f);
  }
  return [...out].sort();
}

/** 본판 index 에서 HEAD 와 다른(stage 된) 경로. 못 읽으면 null. */
async function stagedPaths(git: WorktreeGit, cwd: string): Promise<string[] | null> {
  const result = await git.run(cwd, ["diff", "--cached", "--name-only", "-z", "--no-renames"], { timeoutMs: WT_TIMEOUTS.read });
  return result.code === 0 ? result.stdout.split("\0").filter(Boolean) : null;
}

/** rev 가 부모 (first, second) 인 merge 커밋인가. */
async function isMergeOf(git: WorktreeGit, cwd: string, rev: string, first: string, second: string): Promise<boolean> {
  const parents = await git.run(cwd, ["rev-list", "--parents", "-n", "1", rev], { timeoutMs: WT_TIMEOUTS.quick });
  if (parents.code !== 0) return false;
  const [, p1, p2, p3] = parents.stdout.trim().split(/\s+/);
  return p1 === first && p2 === second && p3 === undefined;
}

/** MERGE_HEAD 가 없거나, 있으면 이 반영의 것인가. */
function ownMergeHead(commonDir: string, target: string): boolean {
  return !existsSync(join(commonDir, "MERGE_HEAD")) || readHead(join(commonDir, "MERGE_HEAD")) === target;
}

/** 커밋까지 끝난 이 반영이 남긴 것을 정리한다. `merge --quit` 은 index 와 작업 폴더를 그대로 둔다. */
async function forgetMergeState(ctx: MergeCtx, project: Project, base: string, target: string): Promise<void> {
  const { git } = ctx, cwd = project.cwd, commonDir = join(cwd, ".git"), stashed = readHead(join(commonDir, AUTOSTASH));
  const quit = async () => {
    if (readHead(join(commonDir, "MERGE_HEAD")) !== target) return;
    git.note("merge --quit", await git.run(cwd, ["merge", "--quit"], { read: false, timeoutMs: WT_TIMEOUTS.abort }));
  };
  await giveBackAutostash(ctx, project, base, stashed, quit);
}

/** merge.autostash 를 켠 저장소에서 git merge 가 대표의 저장 안 한 변경을 치워 둔 커밋을 적는 파일. */
const AUTOSTASH = "MERGE_AUTOSTASH";
/**
 * merge.autostash: git 은 본판의 저장 안 한 변경을 stash 로 치우고 합친 뒤, 훅까지 끝나야 되돌린다. 도중에 멈추면 대표가 고치던 글이 폴더에서 사라진 채 남고,
 * `merge --quit`·`reset --merge` 는 그것을 stash 목록으로 옮기기만 한다. 충돌 없이 되돌릴 수 있을 때만 되돌리고, 아니면 stash 에 둔 채 대표 할 일과 PM 알림을 남긴다.
 * oid 는 정리하기 전에 읽은 것, base 는 합치기 전 본판이다(이 반영이 치운 것인지 본다). quit 은 남은 합치기 상태를 정리하는 일이다.
 * 되돌린 뒤에 정리한다: 그 사이 서버가 꺼지면 다음에 켤 때 다시 되돌리려다 겹쳐 실패하고, 알림을 남긴다(말없이 사라지지 않는다).
 */
async function giveBackAutostash(ctx: MergeCtx, project: Project, base: string, oid: string | null, quit: () => Promise<void> = async () => {}): Promise<void> {
  const { git, store, host } = ctx, cwd = project.cwd, file = join(cwd, ".git", AUTOSTASH);
  if (!oid || !/^[0-9a-f]{40,64}$/.test(oid) || await revParse(git, cwd, `${oid}^1`) !== base) return quit();
  /** 아직 돌려놓지 않은 것이 있는 곳. `merge --abort` 는 스스로 되돌리고 지운다. */
  const inFile = () => readHead(file) === oid, inList = async () => await revParse(git, cwd, "refs/stash") === oid;
  if (inFile() || await inList()) {
    const clean = await git.run(cwd, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${base}`, "HEAD", oid], { timeoutMs: WT_TIMEOUTS.mergeTree });
    // 그사이 대표가 stage 한 파일과 겹치면 충돌 표시가 남을 수 있다.
    const held = await changedPaths(git, cwd, base, oid), staged = new Set(await stagedPaths(git, cwd) ?? held);
    const fits = clean.code === 0 && !!held && !held.some(path => staged.has(path));
    const applied = fits ? await git.run(cwd, ["stash", "apply", "-q", oid], { read: false, timeoutMs: WT_TIMEOUTS.abort }) : null;
    if (applied?.code !== 0) git.note("autostash", applied ?? clean);
    else if (inFile()) unlinkQuiet(file);
    else if (await inList()) git.note("stash drop", await git.run(cwd, ["stash", "drop", "-q", "stash@{0}"], { read: false, timeoutMs: WT_TIMEOUTS.quick }));
  }
  await quit();
  // 목록에 없어도 git 이 지우기 전까지는 oid 로 되돌릴 수 있다. 잃지 않게 목록에 올린다.
  if (inFile() && (await git.run(cwd, ["stash", "store", "-m", "autostash", oid], { read: false, timeoutMs: WT_TIMEOUTS.quick })).code === 0) unlinkQuiet(file);
  if (!inFile() && !(await inList())) return;
  const params = { path: cwd, sha: oid.slice(0, 9) };
  ctx.log(`[worktree] ${cwd}: autostash ${params.sha} was not applied`);
  host.notifyLead(project.id, textRef("worktree.merge_autostash_left", params), { news: true });
  try {
    store.createTodo({ projectId: project.id, who: SYSTEM_WHO, title: store.renderText(textRef("worktree.merge_autostash_todo", { path: cwd })), detail: store.renderText(textRef("worktree.merge_autostash_todo_detail", { sha: params.sha })) });
  } catch (error) { ctx.log(`[worktree] merge todo: ${(error as Error).message}`); }
}

/** 파일이 수정된 뒤 지난 시간(ms). 없으면 null. */
function fileAgeMs(path: string, now: number): number | null {
  try { return Math.max(0, now - statSync(path).mtimeMs); } catch { return null; }
}

/** MERGE_HEAD 같은 파일의 첫 줄(없으면 null). */
function readHead(path: string): string | null {
  try { return readFileSync(path, "utf8").split("\n")[0]!.trim() || null; } catch { return null; }
}
