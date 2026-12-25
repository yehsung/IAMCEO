// 0.4.0(S5): 반영 카드(server_cards kind merge)를 대표가 눌렀을 때 하는 일. 카드를 올리는 일은 flows/worktree-merge.ts askMerge, 답을 받는 규칙은 server-cards.ts.
//
// - 카드는 올릴 때의 브랜치 끝(target) 하나의 허락이다. 그 뒤에 커밋이나 이어진 요청이 늘었으면 반영하지 않고 카드를 다시 연다. PM 이 새 카드로 바꿔 올린다.
//   카드를 올린 뒤 취소된 요청이 있으면 반영하지 않는다.
// - 카드는 적힌 브랜치(into)에 넣는 허락이다. 프로젝트 폴더가 그 뒤 다른 브랜치로 옮겨 갔으면 반영하지 않고 카드를 다시 연다.
// - 검사(inspectMerge)와 반영(executeMerge)은 한 번의 프로젝트 잠금 안에서 이어 한다. 본판이 그사이 앞서 나간 것만으로는 막지 않는다: 충돌은 검사가 다시 본다.
// - 팀장이 일하는 중이거나 본판이 잠깐 바쁘면 카드를 다시 열고 까닭을 적는다. 그 밖의 거절(충돌·커밋 안 한 변경 등)은 실패로 적고 PM 을 깨운다.
// - 끝나면 PM 을 깨워 team_merge 응답과 같은 글을 준다. 대표에게는 새 글을 만들지 않는다(카드의 상태로 보인다).
// - 실행하던 중에 서버가 꺼졌으면 다시 반영하지 않는다. 본판에 target 이 들어 있으면 끝난 것이고, 아니면 카드를 다시 연다.
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { textRef } from "../../shared/server-text.ts";
import type { Member } from "../../shared/types.ts";
import { formatSystem } from "../delivery-text.ts";
import { awaitDoneTurnEnd, executeMerge, inspectMerge, linkedRequests, type MergeCtx } from "../flows/worktree-merge.ts";
import { isPm } from "../secretary.ts";
import type { ServerCard, ServerCardHandler, ServerCardOutcome } from "../server-cards.ts";
import { ApiError } from "../store.ts";
import { LOCK_WAIT, WT_TIMEOUTS, mainBranch, wtError } from "../worktrees.ts";

type Card = ServerCard<"merge">;
type Outcome = ServerCardOutcome<"merge">;
/** 잠시 뒤 다시 누르면 되는 것. */
const PASSING: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["merge_member_working", "merge_project_busy", "worktree_busy", "merge_conflict_race", "worktree_git_unavailable"]);
const RECOVER_POLL_MS = 1_000;

export function mergeCardHandler(ctx: MergeCtx): ServerCardHandler<"merge"> {
  const { store, flows, host, git } = ctx;
  const nameOf = (card: Card) => { const wt = store.getWorktree(card.target.worktreeId); return (wt?.memberId && store.getMember(wt.memberId)?.name) || wt?.memberName || "?"; };
  const tell = (card: Card, code: "worktree.merge_card_done" | "worktree.merge_card_already" | "worktree.merge_card_failed" | "worktree.merge_card_moved" | "worktree.merge_card_branch", text = "") =>
    host.wakeLead?.(card.projectId, formatSystem([store.renderText(textRef(code, { name: nameOf(card), id: card.decisionId, ...(code === "worktree.merge_card_branch" ? { branch: intoOf(card) ?? "?" } : {}) })), text].filter(Boolean).join("\n")));

  /** 카드에 적힌, 넣을 브랜치. 이 칸이 생기기 전의 카드면 null(그때의 기준 브랜치에만 넣는다). */
  const intoOf = (card: Card): string | null => card.target.into ?? card.target.onto ?? null;
  /** 카드의 커밋이 본판에 이미 들어 있는가. 못 읽으면 null. */
  const merged = async (card: Card): Promise<boolean | null> => {
    const wt = store.getWorktree(card.target.worktreeId), project = store.getProject(card.projectId);
    if (!wt || !project) return null;
    const { code } = await git.run(project.cwd, ["merge-base", "--is-ancestor", card.target.target, `refs/heads/${intoOf(card) ?? wt.baseRef}`], { timeoutMs: WT_TIMEOUTS.read });
    return code === 0 ? true : code === 1 ? false : null;
  };

  /** 브랜치가 카드의 커밋에서 움직였어도 새 커밋이 없는가. 서버가 다시 켜지며 반영을 마저 적으면 쉬는 팀장의 브랜치가 본판의 끝으로 옮겨 간다. */
  const nothingNew = async (card: Card, tip: string): Promise<boolean> => {
    const wt = store.getWorktree(card.target.worktreeId)!, project = store.requireProject(card.projectId);
    return (await git.run(project.cwd, ["merge-base", "--is-ancestor", tip, `refs/heads/${intoOf(card) ?? wt.baseRef}`], { timeoutMs: WT_TIMEOUTS.read })).code === 0;
  };

  async function locked(card: Card, lead: Member): Promise<Outcome> {
    const { target } = card, wt = store.getWorktree(target.worktreeId);
    const fail = (code: ErrorCode, text: string = ERROR_CODES[code].ko): Outcome => { tell(card, "worktree.merge_card_failed", text); return { state: "failed", errorCode: code }; };
    const moved = (): Outcome => { tell(card, "worktree.merge_card_moved"); return { state: "changed", reason: textRef("card.merge_moved") }; };
    if (!wt || wt.projectId !== card.projectId) return fail("worktree_not_found");
    const tip = await flows.branchHead(wt);
    if ((!tip || tip === target.target || await nothingNew(card, tip)) && await merged(card)) { tell(card, "worktree.merge_card_already"); return { state: "done", result: { already: true } }; }
    if (tip && tip !== target.target) return moved();

    const requests = isPm(store, lead) ? linkedRequests(store, wt) : [];
    if (requests.some(r => target.requestIds.includes(r.id) && r.stage === "dropped" && Date.parse(r.closedAt ?? r.createdAt) >= card.createdAt)) return fail("server_card_changed", store.renderText(textRef("worktree.merge_card_cancelled")));
    // 카드를 올린 뒤 이어진 요청이 있으면 대표가 본 것과 함께 들어가는 일이 다르다.
    if (requests.some(r => !target.requestIds.includes(r.id))) return moved();

    const into = intoOf(card), project = store.requireProject(card.projectId);
    if (into && mainBranch(project.cwd) !== into) { tell(card, "worktree.merge_card_branch"); return { state: "changed", reason: textRef("card.merge_branch", { branch: into }) }; }
    const found = await inspectMerge(ctx, lead, { worktree: wt.id }, { basis: "skip", onto: into });
    if (!found.ok) {
      if (found.conflict) return fail("merge_conflict_race", found.text);
      if (PASSING.has(found.code)) throw found.error;
      return fail(found.code, found.text);
    }
    if (found.plan.target !== target.target) return moved();
    try {
      const outcome = await executeMerge(ctx, lead, found.plan, { kind: "card", requests });
      if (outcome.kept) flows.refreshKeptTodo(card.projectId);
      tell(card, "worktree.merge_card_done", outcome.text);
      return { state: "done", result: { commit: store.getWorktree(wt.id)?.mergeCommit ?? null } };
    } catch (error) {
      // 본판에는 들어갔는데 뒤처리에서 막혔다. 실패로 적으면 한 번 더 반영하려 든다.
      if (await merged(card)) { tell(card, "worktree.merge_card_done", (error as Error).message); return { state: "done", result: { commit: null } }; }
      if (error instanceof ApiError && !PASSING.has(error.code)) return fail(error.code, error.message);
      throw error;
    }
  }

  return {
    kind: "merge",
    async run(card, decision) {
      const lead = store.getConductor(card.projectId) ?? (decision.memberId ? store.getMember(decision.memberId) : null);
      try {
        if (!flows.writesAllowed()) throw wtError(409, "worktree_writes_disabled");
        if (!(await git.gitReady())) throw wtError(503, "worktree_git_unavailable");
        if (!lead) throw wtError(409, "merge_unknown");
        await awaitDoneTurnEnd(ctx, lead, { worktree: card.target.worktreeId });
        const outcome = await flows.withLock(card.projectId, LOCK_WAIT.other, () => locked(card, lead));
        if (outcome.state === "done") flows.checkOverlaps(card.projectId);
        return outcome;
      } catch (error) {
        if (error instanceof ApiError && PASSING.has(error.code)) return { state: "changed", reason: textRef("card.merge_busy", { name: nameOf(card) }) };
        // 까닭을 모르는 실패(서버 오류)도 PM 이 본판을 확인하게 알린다.
        tell(card, "worktree.merge_card_failed", error instanceof ApiError ? error.message : ERROR_CODES.merge_unknown.ko);
        throw error;
      }
    },
    async recover(card) {
      // 그 반영의 git 이 아직 돌거나 뒤처리를 못 마쳤으면(반영 일지) 끝날 때까지 기다린다. 일지는 30초 점검이 정리한다(flows/worktree.ts recheckMerges).
      while (store.getWorktree(card.target.worktreeId)?.mergeStartedAt != null) {
        // 다시 꺼지는 중이면 아무것도 적지 않는다: 실행 중으로 남아야 다음에 켤 때 또 확인한다.
        if (host.closed()) return new Promise(() => {});
        await Bun.sleep(RECOVER_POLL_MS);
      }
      const done = await merged(card);
      if (done) { tell(card, "worktree.merge_card_done"); return { state: "done", result: { restarted: true } }; }
      if (done === false) return { state: "changed", reason: textRef("card.merge_restarted") };
      tell(card, "worktree.merge_card_failed", ERROR_CODES.merge_unknown.ko);
      return { state: "failed", errorCode: "merge_unknown" };
    },
  };
}
