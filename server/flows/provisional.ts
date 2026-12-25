// 0.4.0(S2): 답이 없는 결재를 추천안으로 먼저 시작시킨다. 기록과 상태는 provisional-book.ts, 여기는 때를 보는 점검·명령 막기 설정·대표의 단추다.
// orchestrator.ts 를 부르지 않고 ProvisionalPort 로만 받는다.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { textLang } from "../../shared/server-text.ts";
import type { Decision, Member } from "../../shared/types.ts";
import { GIT_GUARD_MARKER, gitGuardConfigFile, guardTexts, writeGitGuardConfig, writeGitGuardHook, type GitGuardConfig } from "../git-guard.ts";
import { flowOn, projectFlows, savedFlow } from "../project-flow.ts";
import { provisionalBook, type ProvisionalBook } from "../provisional-book.ts";
import { geminiOwnMcpServers } from "../runner/gemini-inject.ts";
import { geminiToolHookConfigFile, writeGeminiToolHook } from "../runner/gemini-tool-hook.ts";
import { ApiError, type Store } from "../store.ts";
import { WT_TIMEOUTS, type WorktreeGit } from "../worktrees.ts";

/** 때가 됐을 때 서버가 꺼져 있던 카드는 켜진 뒤 이만큼 더 기다린다(켜자마자 한꺼번에 시작하지 않게). */
export const RESTART_GRACE_MS = 10 * 60_000;
/** 앞 점검과 이만큼 벌어졌으면 Mac 이 잤다(openers.ts 와 같은 값). 점검은 30초마다다. */
const SLEPT_MS = 5 * 60_000;

export interface ProvisionalPort {
  readonly store: Store;
  readonly git: WorktreeGit;
  /** IAMCEO 데이터 폴더(run/ 아래에 명령 막기 설정이 있다). */
  readonly home: string;
  /** 그 팀장의 Gemini 주입 폴더. */
  injectDir(memberId: string): string;
  closed(): boolean;
  pump(memberId: string): Promise<void>;
}
export type ProvisionalAction = "hold" | "resume" | "start_now";

export class ProvisionalFlows {
  private readonly book: ProvisionalBook;
  private recovered = false;
  private lastTick = 0;
  constructor(private readonly port: ProvisionalPort, private readonly bootedAt = Date.now()) {
    this.book = provisionalBook(port.store);
    this.book.hooks = {
      guardReady: member => this.readGuard(member) !== null,
      guard: (memberId, decisionId) => this.guard(memberId, decisionId),
      started: id => void this.noteHead(id, "Base"),
      stopped: id => void this.noteHead(id, "Stop"),
      pump: memberId => void port.pump(memberId),
    };
    // 끄면 새로 시작하지 않는다. 시작한 것은 답을 받을 때까지 그대로다.
    projectFlows(port.store).onChange((projectId, before, after) => {
      if (before.provisional && !after.provisional) for (const { id, record } of this.book.open()) if (record.state === "waiting" && port.store.getDecision(id)?.projectId === projectId) this.book.hold(id);
    });
  }

  /** 30초 점검. */
  tick(now = Date.now()): void {
    const { store } = this.port, slept = this.lastTick > 0 && now - this.lastTick > SLEPT_MS;
    this.lastTick = now;
    // 0.5.0: Mac 이 자는 동안 때가 지난 카드는 다시 켰을 때처럼 깬 때부터 10분을 더 준다. 자는 동안은 폰에서도 답할 수 없었다.
    if (slept) for (const { id, record } of this.book.open()) if (record.state === "waiting" && !record.startId && Date.parse(record.startsAt) <= now) this.book.write(id, { ...record, startsAt: new Date(now + RESTART_GRACE_MS).toISOString() });
    const rows = this.book.open();
    if (!this.recovered) {
      this.recovered = true;
      for (const { id, record } of rows) if (record.state === "waiting" && !record.startId && Date.parse(record.startsAt) < this.bootedAt) this.book.write(id, { ...record, startsAt: new Date(this.bootedAt + RESTART_GRACE_MS).toISOString() });
    }
    for (const { id } of rows) {
      try { this.check(id, now); } catch (e) { console.warn(`[provisional] ${id}: 점검하지 못했습니다:`, (e as Error).message); }
    }
    // 띄우는 사이에 설정이 다시 쓰였거나 앞에서 고치지 못했으면 맞춘다.
    for (const memberId of new Set([...this.book.stale, ...rows.filter(r => r.record.startId).flatMap(r => store.getDecision(r.id)?.memberId ?? [])])) {
      try { this.guard(memberId, this.book.blockOf(memberId)); this.book.stale.delete(memberId); } catch (e) { console.warn(`[provisional] ${memberId}: 명령 막기 설정을 맞추지 못했습니다:`, (e as Error).message); }
    }
  }

  private check(id: string, now: number): void {
    const { store } = this.port, d = store.getDecision(id), p = this.book.read(id);
    if (!d || !p || !["waiting", "running", "done"].includes(p.state)) return;
    const wt = store.getWorktree(p.worktreeId), lost = !wt || ["removed", "archived", "gone"].includes(wt.state);
    if (lost || store.requireProject(d.projectId).archived) return this.book.end(id, null, lost);
    if (p.state !== "waiting") return;
    if (p.startId) {
      // 시작 글을 끝내 넣지 못했다: 저절로 다시 하지 않고 답을 기다린다.
      const start = store.getDelivery(p.startId);
      if (!start || start.status === "failed") this.book.hold(id);
      return;
    }
    if (!flowOn(store, d.projectId, "provisional")) { this.book.hold(id); return; }
    if (Date.parse(p.startsAt) <= now) this.book.start(id);
  }

  // ---- 대표의 단추와 비서의 hold ----
  act(id: string, action: ProvisionalAction, now = Date.now()): Decision {
    const { store } = this.port, d = store.requireDecision(id);
    if (d.status !== "open") throw new ApiError(409, d.status === "closed" ? "이미 닫힌 결재입니다" : "대표가 이미 답한 결재입니다", "decision_closed");
    const p = this.book.read(id);
    if (!p || p.state === "ended") throw refuse("provisional_not_available");
    if (action === "hold") {
      if (p.state !== "held" && !this.book.hold(id)) throw refuse("provisional_started");
      return store.requireDecision(id);
    }
    // 두 번 눌렀거나 이미 시작했다.
    if (p.startedAt || p.startId || (action === "resume" && p.state === "waiting")) return d;
    const member = d.memberId ? store.getMember(d.memberId) : null;
    const why = !flowOn(store, d.projectId, "provisional") ? "이 프로젝트에서 꺼져 있습니다" : member ? this.book.memberRefusal(member, d) : "물은 팀장이 없습니다";
    if (why) throw refuse("provisional_not_available", why);
    const wait = action === "resume" ? savedFlow(store, d.projectId).provisionalWaitMinutes * 60_000 : 0;
    this.book.write(id, { ...p, state: "waiting", startsAt: new Date(now + wait).toISOString() });
    if (action === "start_now") { const failed = this.book.start(id); if (failed) throw refuse("provisional_not_available", failed); }
    return store.requireDecision(id);
  }

  // ---- 명령 막기 설정 ----
  private file(member: Pick<Member, "id" | "cli">): string {
    return member.cli === "gemini" ? geminiToolHookConfigFile(this.port.injectDir(member.id)) : gitGuardConfigFile(join(this.port.home, "run"), member.id);
  }
  /** 지금 작업본의 것으로 만들어 둔 설정 파일. 없거나 읽지 못하면 null. */
  private readGuard(member: Member): { file: Record<string, unknown>; guard: GitGuardConfig } | null {
    try {
      const file = JSON.parse(readFileSync(this.file(member), "utf8")) as Record<string, unknown>;
      const guard = (member.cli === "gemini" ? file.gitGuard : file) as GitGuardConfig | undefined;
      if (guard?.v !== 1 || guard.ctx.profile !== "own" || guard.ctx.branch !== this.port.store.getWorktreeForMember(member.id)?.branch) return null;
      return member.cli === "gemini" || existsSync(join(this.port.home, "run", `${GIT_GUARD_MARKER}.mjs`)) ? { file, guard } : null;
    } catch { return null; }
  }
  /** 훅은 부를 때마다 설정 파일을 읽는다. 켤 때는 판정 글과 스크립트도 이 판의 것으로 다시 쓴다(서버만 새 판이 되고 세션은 앞 판에 뜬 것일 수 있다). */
  private guard(memberId: string, decisionId: string | null): void {
    const member = this.port.store.getMember(memberId), found = member ? this.readGuard(member) : null;
    if (!member || !found) { if (decisionId) throw new Error("명령 막기 설정이 없습니다"); return; }
    if ((found.guard.ctx.provisional ?? null) === decisionId) return;
    const { provisional, ...ctx } = found.guard.ctx;
    const next: GitGuardConfig = { v: 1, ctx: { ...ctx, ...(decisionId ? { provisional: decisionId } : {}) }, texts: guardTexts(textLang(this.port.store.getSettings().reportLanguage)) };
    this.writeGuard(member, found.file, next, !!decisionId);
  }
  /** 떠 있는 세션의 막기 설정을 통째로 바꾼다(작업본을 붙인 때). 설정 없이 띄운 세션이면 아무것도 하지 않는다. */
  replaceGuard(member: Member, next: GitGuardConfig): void {
    let file: Record<string, unknown>;
    try { file = JSON.parse(readFileSync(this.file(member), "utf8")) as Record<string, unknown>; } catch { return; }
    if (((member.cli === "gemini" ? file.gitGuard : file) as GitGuardConfig | undefined)?.v === 1) this.writeGuard(member, file, next, true);
  }
  private writeGuard(member: Pick<Member, "id" | "cli">, file: Record<string, unknown>, next: GitGuardConfig, script: boolean): void {
    const runDir = join(this.port.home, "run");
    if (member.cli === "gemini") {
      if (script) writeGeminiToolHook(runDir, { ownServers: geminiOwnMcpServers(this.port.home) }, true, !!file.build);
      const path = this.file(member), tmp = `${path}.${crypto.randomUUID()}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ ...file, gitGuard: next })}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    } else {
      if (script) writeGitGuardHook(runDir);
      writeGitGuardConfig(runDir, member.id, next);
    }
  }

  /** 시작 글이 들어간 때(Base)와, 닫힌 뒤 완료로 보고한 때(Stop)의 작업본 커밋을 적는다. 읽지 못하면 비워 둔다(바로잡는 글은 시작한 시각을 대신 주고, 반영은 뒤의 커밋도 먼저 한 일로 본다). */
  private async noteHead(id: string, at: "Base" | "Stop"): Promise<void> {
    const p = this.book.read(id), wt = p ? this.port.store.getWorktree(p.worktreeId) : null;
    if (!wt) return;
    try {
      const head = await this.port.git.run(wt.path, ["rev-parse", "HEAD"], { timeoutMs: WT_TIMEOUTS.quick });
      if (head.code === 0 && !this.port.closed()) this.book[`set${at}`](id, head.stdout.trim());
    } catch (e) { console.warn(`[provisional] ${id}: 작업본의 커밋을 읽지 못했습니다:`, (e as Error).message); }
  }
}

const refuse = (code: ErrorCode, why?: string) => new ApiError(409, `${ERROR_CODES[code].ko}${why ? `(${why})` : ""}`, code);
