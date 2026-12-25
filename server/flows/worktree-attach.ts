// 0.4.0: 폴더 없이 일하던 팀장에게 작업본을 붙인다(팀장의 workspace 도구). 세션은 프로젝트 폴더에 그대로 두어 대화 맥락을 잃지 않고, 고치고 시험하고 커밋하는 자리만 새 폴더로 바꾼다.
// 새 세션으로 시작할 때 작업 폴더도 그 폴더가 된다(orchestrator startManaged). 못 만들면 오류로 끝내지 않고 프로젝트 폴더에서 이어서 일하게 한다.
import { existsSync } from "node:fs";
import { langsParam, renderServerText, textRef } from "../../shared/server-text.ts";
import type { Member, WorktreeRecord } from "../../shared/types.ts";
import { worktreeRulesText } from "../roles.ts";
import { secretaryBook } from "../secretary-book.ts";
import type { Store } from "../store.ts";
import { LOCK_WAIT, WT_TIMEOUTS, baseStatus, outPath } from "../worktrees.ts";
import { newWorktreeId, offReason } from "./worktree.ts";
import type { MergeCtx } from "./worktree-merge.ts";

const FILES_MAX = 10;
const DONE = new Set(["done", "dropped"]);

/** 이 팀장에게 이어진 끝나지 않은 요청이 가장 먼저 이어진 때 바로 앞(ms). 없으면 undefined. 붙인 폴더의 커밋이 그 요청들의 것임을 안다(worktrees.ts workSince). */
function linkedSince(store: Store, memberId: string): number | undefined {
  const book = secretaryBook(store), open = book.memberLinks(memberId).filter(link => { const request = book.request(link.requestId); return request && !DONE.has(request.stage); }).map(link => Date.parse(link.createdAt)).filter(Number.isFinite);
  return open.length ? Math.min(...open) - 1 : undefined;
}

/** 붙인 폴더를 쓰려면 세션을 다시 열어야 하는가(샌드박스 안에서 도는 Codex). */
export const attachNeedsReopen = (store: Store, member: Pick<Member, "cli">): boolean => member.cli === "codex" && store.getSettings().permissionMode !== "bypassPermissions";

/** 이 실행이 그 폴더를 붙이느라 멈춰 일을 끝내지 못했으면 그 폴더. 이어서 하라고 서버가 깨운다(Orchestrator.requestMissingReport). */
export function pausedToAttach(store: Store, member: Member, run: { createdAt: string }): WorktreeRecord | null {
  const wt = member.kind === "worker" && attachNeedsReopen(store, member) ? store.getWorktreeForMember(member.id) : null;
  if (!wt || wt.state !== "active" || member.cwd === wt.path || wt.createdAt < Date.parse(run.createdAt)) return null;
  // 이 실행에서 대표에게 물었으면 답이 와서 깨운다. 그 전부터 열려 있던 결재는 이 일과 다른 것일 수 있어 보지 않는다.
  if (store.listOpenDecisionsByMember(member.id).some(d => d.createdAt >= run.createdAt)) return null;
  return store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND at >= ? AND kind IN ('완료','막힘') LIMIT 1").get(member.projectId, member.id, run.createdAt) ? null : wt;
}

/** workspace 도구의 답(보고 언어). ready 는 본판에 남은 커밋 안 한 변경을 확인했다는 뜻이다. */
export async function giveWorkspace(ctx: MergeCtx, member: Member, ready: boolean): Promise<string> {
  const { flows, store, host } = ctx, project = store.requireProject(member.projectId);
  const say = (wt: WorktreeRecord, fresh: boolean) => {
    const rules = worktreeRulesText("worker", { WORKTREE: { profile: "own", path: wt.path, branch: wt.branch, base: wt.baseRef, project: project.cwd, out: outPath(project.cwd, wt.dir), setup: wt.setup?.note?.trim() || store.renderText(textRef("worktree.setup_none")), ...(member.cwd !== wt.path ? { attached: true as const } : {}) } });
    // Codex 의 샌드박스는 git 이 쓰는 자리(본판의 .git)를 띄울 때만 허락한다. 다시 열려야 커밋할 수 있다. 샌드박스 없이 돌면 하던 턴에서 바로 잇는다.
    return [store.renderText(textRef(fresh && attachNeedsReopen(store, member) ? "worktree.attached_codex" : "worktree.attached", { path: wt.path, branch: wt.branch })), rules].join("\n");
  };
  const failed = (error: unknown) => store.renderText(textRef("worktree.attach_failed", { reason: offReason(error) }));
  const had = store.getWorktreeForMember(member.id);
  if (had) {
    if (had.state !== "active" || !existsSync(had.path) || flows.sharedFor(member.id)) {
      // 치웠거나 다시 만들지 못했던 폴더다. 세션을 띄울 때와 같은 길로 다시 만든다.
      try { await flows.ensureReady(member); } catch (error) { return failed(error); } finally { host.setHold(member.id, false); }
      if (flows.sharedFor(member.id)) return failed(null);
      host.regard?.(member.id);
    }
    return say(store.getWorktreeForMember(member.id)!, false);
  }
  if (!store.worktreeModeOn(project.id)) await flows.refreshEligibility(project.id);
  const now = store.requireProject(project.id);
  if (!store.worktreeModeOn(project.id)) return store.renderText(textRef("worktree.attach_failed", { reason: now.worktreesOff ? offReason(null, now.worktreesOff.code) : langsParam(renderServerText(textRef("worktree.off.create_failed"), "ko") ?? "", renderServerText(textRef("worktree.off.create_failed"), "en") ?? "") }));
  if (!ready) {
    // 읽지 못한 것은 '변경 없음'이 아니다. 그대로 만들면 팀장이 하던 커밋 안 한 일이 프로젝트 폴더에 주인 없이 남는다.
    const status = await baseStatus(ctx.git, project.cwd, WT_TIMEOUTS.read);
    if (!status) return store.renderText(textRef("worktree.attach_unread"));
    const changed = [...status.keys()].sort();
    if (changed.length) return store.renderText(textRef("worktree.attach_dirty", { count: String(changed.length), files: changed.slice(0, FILES_MAX).join(", ") + (changed.length > FILES_MAX ? ", …" : "") }));
  }
  try {
    const wt = await flows.withLock(project.id, LOCK_WAIT.tool, async () => {
      const raced = store.getWorktreeForMember(member.id);
      if (raced) return raced;
      const created = await flows.create(now, { id: newWorktreeId(), handle: member.handle });
      try {
        const fresh = store.requireMember(member.id), since = linkedSince(store, member.id);
        return store.createWorktree({ id: created.id, projectId: project.id, memberId: fresh.id, memberName: fresh.name, handle: fresh.handle, dir: created.dir, path: created.path, branch: created.branch,
          baseRef: created.baseRef, baseSha: created.baseSha, state: "active", setup: { ...created.setup, trackedClaudeMd: created.setup.trackedClaudeMd && fresh.cwd === created.path, ...(since !== undefined ? { linkedSince: since } : {}) }, lastActiveAt: ctx.now() });
      } catch (error) { await flows.rollbackCreate(now, created); throw error; }
    });
    host.regard?.(member.id);
    host.activity(member.id, textRef("worktree.attach_activity", { dir: wt.dir }));
    flows.noteFirst(now);
    return say(wt, true);
  } catch (error) { return failed(error); }
}
