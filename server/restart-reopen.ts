// 재시작(Mac 또는 실행 엔진)으로 꺼진 팀장을 서버가 스스로 다시 열기. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
// 대상·속도·글은 restart-wake.ts. '깨우기'와 같은 길(reopen)로 같은 세션을 이어 연다. 입력은 넣지 않는다.
// 턴 도중에 끊긴 실행이 있었을 때만, 다시 연 뒤 이어가기 글을 실행마다 한 번 넣는다.
// 세션 수명과 전달 펌프는 Orchestrator 가 맡는다. 여기서는 RestartReopenPort 로만 묻고 부른다.
import type { CutOutcome } from "./secretary-cut.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { Member } from "../shared/types.ts";
import { formatSystem } from "./delivery-text.ts";
import { RESTART_RESUME_TEXT, RESTART_WAKE_MAX_ATTEMPTS, restartNoteIn, type RestartWake, type RestartWakePacing } from "./restart-wake.ts";
import { CoreRunner } from "./runner/core.ts";
import type { Runner } from "./runner/types.ts";
import type { LifecycleJournal } from "./service-contracts.ts";
import type { ExecutionJournal, Store } from "./store.ts";

/** 다시 열기가 보는 한 팀장의 진행 상태(Orchestrator 가 들고 있다). */
export interface RestartSession {
  readonly closing: boolean;
  readonly starting: Promise<void> | null;
  readonly reopening: Promise<Member | null> | null;
  readonly quickExits: number;
  readonly quickExitAt: number;
  /** 이어 연 Gemini 대화. 이어가기로 처리한 실행을 runIds 에 덧붙인다. */
  readonly resumedConversation: { sessionId: string; runIds: string[] } | null;
}

/** 다시 열기가 Orchestrator 에서 받는 것. */
export interface RestartReopenPort {
  readonly store: Store;
  timings(): RestartWakePacing & { quickExitRetryMs: number };
  /** 서버를 닫는 중이다. */
  closed(): boolean;
  /** 재시작 복구(recover)가 도는 중이다. */
  recovering(): boolean;
  /** 보관하는 중인 프로젝트다. */
  archiving(projectId: string): boolean;
  /** 사용 한도로 보류 중인 팀장이다. */
  usageLimited(memberId: string): boolean;
  /** 한 팀장의 진행 상태. 없으면 만든다. */
  runtime(memberId: string): RestartSession;
  /** 이미 있는 진행 상태만. 없으면 만들지 않고 undefined. */
  knownRuntime(memberId: string): RestartSession | undefined;
  /** 결과를 아직 모르는 지금 세대의 세션 작업(띄우기·끝내기) 기록. */
  pendingLifecycle(memberId: string): LifecycleJournal | undefined;
  /** 이 팀장의 세션을 다루는 실행기. 없으면 undefined. */
  runnerFor(member: Member): Runner | undefined;
  /** 엔진이 답했고 이 팀장의 터미널이 없다는 것이 확인됐다. */
  coreAbsenceConfirmed(member: Member): boolean;
  /** 이 팀장의 일을 알릴 총괄. 알리지 않을 팀장(비서)이면 null. */
  teamLead(member: Member): Member | null;
  noticeInterrupted(member: Member, run: ExecutionJournal, why: string | ServerTextRef): void;
  /** 0.5.0: 끊긴 비서 턴을 잇는다. 비서가 아니거나 이을 턴이 아니면 false. endless 는 한도처럼 때가 되면 풀리는 까닭이다. */
  resumeSecretary(member: Member, run: ExecutionJournal, endless?: boolean): CutOutcome | false;
  systemMessage(projectId: string, body: string | ServerTextRef, about?: Member | null): void;
  checkAwakeLimit(projectId: string): void;
  /** 같은 세션을 이어 연다. 열지 못했으면 null. */
  reopen(member: Member): Promise<Member | null>;
  pump(memberId: string): Promise<void>;
}

/**
 * 재시작으로 꺼진 팀장을 다시 여는 차례: 만든 순서로 줄 세운 뒤 0.3.0 비서 → 총괄(비서 모드의 PM)·본사 AI → 팀장. 대표가 말을 거는 쪽부터 연다.
 * 비서가 없으면 예전 차례(총괄 먼저, 그다음 만든 순서) 그대로다.
 */
export function restartWakeOrder<T extends Pick<Member, "kind" | "createdAt">>(members: readonly T[]): T[] {
  const ready = [...members].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return [...ready.filter(m => m.kind === "secretary"), ...ready.filter(m => m.kind !== "worker" && m.kind !== "secretary"), ...ready.filter(m => m.kind === "worker")];
}

export class RestartReopen {
  private readonly store: Store;

  constructor(private readonly port: RestartReopenPort) {
    this.store = port.store;
  }

  private quickExitLocked(rt: RestartSession): boolean {
    return rt.quickExits >= 3 && Date.now() < rt.quickExitAt + this.port.timings().quickExitRetryMs;
  }

  /**
   * 서버가 스스로 다시 열어도 되는 팀장인가. 서버가 띄운 core 세션이고 세션 ID 가 있으며, 프로젝트가 보관되지 않았고 실행이 켜져 있어야 한다.
   * 잠든 팀장(대표나 총괄이 재운 것)·직접 붙인 세션·넘겨받은 명부·옛 실행기의 세션은 아니다.
   * 사용 한도로 보류 중인 팀장도 아니다: 다시 열어도 전달은 한도로 붙잡히고, 연 CLI 의 상태가 한도 표시를 지워 화면(쉬는 중)과 실제(한도 보류)가
   * 어긋났다(2026-11-13 라이브 DB 사본). 한도가 풀리거나(자동 이어가기·카드의 '이어가기') 모델을 바꾸면 그 길이 다시 연다.
   */
  restartWakeTarget(member: Member): boolean {
    // 0.3.0: 모드가 꺼진 프로젝트의 비서는 다시 열지 않는다(모드를 끄면 잠든다. 잠재우지 못한 채 재시작으로 꺼졌으면 꺼진 채 둔다: retryRetiredSecretary).
    if (member.kind === "secretary" && !this.store.secretaryModeOn(member.projectId)) return false;
    const project = this.store.getProject(member.projectId);
    return member.origin === "runner" && member.backend === "core" && !!member.sessionId && member.status !== "asleep" &&
      !!project && !project.archived && !this.port.archiving(project.id) && project.runnerEnabled && !this.port.usageLimited(member.id);
  }

  /**
   * 재시작으로 터미널을 잃은 것을 표식으로 적는다. 서버가 스스로 다시 열 대상이면 true.
   * 띄우기·끝내기 결과를 모르는 팀장, 닫는 중인 팀장, 시작하자마자 끝나기를 되풀이한 팀장은 적지 않는다(예전처럼 꺼진 채 남는다).
   */
  noteRestartLoss(snapshot: Member, reason: RestartWake["reason"]): boolean {
    const member = this.store.getMember(snapshot.id);
    if (!member) return false;
    const rt = this.port.runtime(member.id);
    if (!this.restartWakeTarget(member) || this.port.pendingLifecycle(member.id) || rt.closing || this.quickExitLocked(rt)) return false;
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    const before = this.store.getRestartWake(member.id);
    const lostAt = new Date().toISOString();
    if (before && before.generation === generation) {
      // 같은 꺼짐을 두 번 본다(종료 이벤트, 그 뒤의 재결합 조회): 기다리거나 여는 중인 표식은 그대로 둔다.
      // 실패로 닫았거나 다시 연 뒤의 표식이면 새로 꺼진 것이다. 처음부터 다시 센다(나가지 않은 이어가기 글은 그대로 쓴다).
      if (before.state === "failed" || before.state === "resumed") this.store.setRestartWake(member.id, { ...before, reason, lostAt, state: "pending", attempts: 0 });
      return true;
    }
    this.store.setRestartWake(member.id, { generation, reason, lostAt, state: "pending", attempts: 0, runIds: [], resumeId: null });
    return true;
  }

  /**
   * 이 기능 전에 재시작으로 꺼진 팀장은 표식 없이 lastError 의 글만 남아 있다(라이브 DB 의 옛 글 포함). 서버가 뜰 때 한 번 표식으로 옮긴다.
   * 끊긴 실행은 그때 이미 총괄에게 알렸으므로 세션만 다시 연다.
   */
  adoptRestartNotes(): void {
    const wakes = this.store.restartWakes();
    for (const member of this.store.listAllMembers()) {
      if (wakes[member.id] || member.status !== "offline" || member.paneId || !restartNoteIn(member.lastError)) continue;
      if (!this.restartWakeTarget(member) || this.port.pendingLifecycle(member.id)) continue;
      this.store.setRestartWake(member.id, { generation: this.store.memberRevisions(member.id).sessionGeneration, reason: "legacy_note", lostAt: member.updatedAt, state: "pending", attempts: 0, runIds: [], resumeId: null });
    }
  }

  /**
   * 표식을 닫는다.
   * - resumed: 같은 세션을 이어 열었다. 활동에 한 줄 남기고, 끊긴 실행마다 이어가기 글을 한 번 넣는다(총괄에게는 깨우지 않는 소식).
   * - dropped: 대상에서 빠졌다(대표가 재우거나 닫음, 새 세션, 보관 등). 끊긴 실행은 예전처럼 총괄을 깨워 알린다.
   * - failed: 여는 데 실패했다. dropped 와 같되 표식을 남겨, 같은 꺼짐에 다시 스스로 열지 않는다.
   * 알림과 이어가기 글은 실행 기록의 통지 칸(claimExecutionNotice)으로 한 번만 만든다. 서버가 또 재시작해도 두 번 만들지 않는다.
   */
  settleRestartWake(memberId: string, outcome: "resumed" | "dropped" | "failed"): void {
    const wake = this.store.getRestartWake(memberId);
    if (!wake) return;
    // 지금 도는 다시 열기 묶음의 실패로 센다(묶음이 끝나면 한 번에 알린다). 이미 실패로 닫힌 표식을 다시 닫는 것은 세지 않는다.
    if (outcome === "failed" && wake.state !== "failed") this.restartBatch?.failed.add(memberId);
    const member = this.store.getMember(memberId);
    if (!member) { this.store.setRestartWake(memberId, null); return; }
    let wakeConductor: string | null = null;
    this.store.transaction(() => {
      // 0.3.0(S6): 비서가 당한 것은 PM 에게 알리지 않는다.
      const lead = this.port.teamLead(member);
      let resumeId = wake.resumeId && ["queued", "held"].includes(this.store.getDelivery(wake.resumeId)?.status ?? "") ? wake.resumeId : null;
      for (const runId of wake.runIds) {
        const run = this.store.getExecutionJournal(runId);
        if (!run || run.memberId !== member.id) continue;
        this.store.claimExecutionNotice(runId, "interruption", () => {
          if (outcome !== "resumed") {
            this.port.noticeInterrupted(member, run, textRef(outcome === "failed" ? "why.restart_cut_reopen_failed" : "why.restart_cut"));
            wakeConductor = lead?.id ?? null;
            return;
          }
          if (this.port.resumeSecretary(member, run)) return;
          resumeId ??= this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: RESTART_RESUME_TEXT, wake: true }).id;
          // Gemini: 이어 연 대화가 실제로는 새 대화였던 것이 나중에 드러나면, 이 실행을 그때 중단으로 다시 알린다(onGeminiConversationReplaced).
          this.port.knownRuntime(member.id)?.resumedConversation?.runIds.push(run.runId);
          this.port.systemMessage(member.projectId, textRef("chat.run_restart_resumed", { name: member.name, run: run.runId }), member);
          // 총괄이 같은 일을 또 맡겨 두 번 하게 되지 않도록, 깨우지 않는 소식으로만 알린다.
          if (lead) this.store.enqueue({ projectId: member.projectId, memberId: lead.id, kind: "system", wake: false,
            text: formatSystem(`${member.name}의 일(실행 ${run.runId})이 Mac이나 실행 엔진의 재시작으로 끊겼습니다. 세션을 다시 열어 끊긴 곳부터 이어서 하게 했으니 같은 일을 다시 지시하지 마세요. 결과는 ${member.name}의 보고로 옵니다. 전달 ${run.deliveryIds.join(", ")}.`) });
        });
      }
      if (outcome === "resumed" && wake.state !== "resumed") this.store.appendActivity(member.id, "system", textRef("activity.restart_reopened"));
      // D2-4: 열지 못한 것은 묶음이 알릴 때까지 '알리지 않음'으로 둔다(묶음 도중 서버가 내려가면 다음 서버의 묶음이 알린다).
      this.store.setRestartWake(memberId, outcome === "failed" ? { ...wake, state: "failed", runIds: [], ...(wake.state !== "failed" || wake.unreported ? { unreported: true } : {}) }
        : outcome === "resumed" && resumeId ? { ...wake, state: "resumed", runIds: [], resumeId } : null);
      // 총괄의 전달은 트랜잭션이 끝난 뒤에 민다(재시작 복구 중이면 복구 끝의 펌프가 민다).
      this.store.afterCommit(() => { if (wakeConductor && !this.port.closed() && !this.port.recovering()) void this.port.pump(wakeConductor); });
    });
  }

  /** 지금 스스로 열 차례인 팀장들(총괄 먼저, 그다음 만든 순서). 대상에서 빠진 표식은 여기서 닫는다. */
  private restartWakeQueue(): Member[] {
    const ready: Member[] = [];
    for (const [memberId, saved] of Object.entries(this.store.restartWakes())) {
      const member = this.store.getMember(memberId);
      if (!member) { this.store.setRestartWake(memberId, null); continue; }
      let wake = saved;
      if (wake.state === "resumed") {
        // 이어가기 글이 나갔거나 없어졌으면 표식의 일은 끝났다.
        const resume = wake.resumeId ? this.store.getDelivery(wake.resumeId) : null;
        if (!resume || !["queued", "held", "delivering"].includes(resume.status)) this.store.setRestartWake(memberId, null);
        continue;
      }
      if (wake.generation !== this.store.memberRevisions(memberId).sessionGeneration || !this.restartWakeTarget(member)) { this.settleRestartWake(memberId, "dropped"); continue; }
      const rt = this.port.runtime(memberId);
      // 띄우기·끝내기가 진행 중이거나 결과를 모른다. 정해진 뒤에 다시 본다.
      if (this.port.pendingLifecycle(memberId) || rt.closing || rt.reopening || rt.starting) continue;
      // 다른 길(대표의 말, 깨우기, 재결합)로 이미 깨어 있다.
      if (member.status !== "offline") { this.settleRestartWake(memberId, "dropped"); continue; }
      if (wake.state === "failed") {
        // D2-4: 앞 서버의 묶음이 알리기 전에 내려갔다. 이 묶음의 실패로 이어서 알린다.
        if (wake.unreported) this.restartBatch?.failed.add(memberId);
        continue;
      }
      if (wake.state === "opening") {
        // 여는 중이던 시도가 결과를 남기지 못했다(그사이 서버가 내려갔거나, 뜨지 않은 것으로 정리됐다). 한 번만 더 해 본다.
        if (wake.attempts >= RESTART_WAKE_MAX_ATTEMPTS) { this.settleRestartWake(memberId, "failed"); continue; }
        wake = { ...wake, state: "pending" };
        this.store.setRestartWake(memberId, wake);
      }
      if (this.quickExitLocked(rt)) { this.settleRestartWake(memberId, "dropped"); continue; }
      // 엔진이 답했고 이 팀장의 터미널이 없다는 것이 확인돼야 연다. 엔진이 아직 답하지 않으면(부팅 직후) 기다린다.
      if (member.paneId || !this.port.coreAbsenceConfirmed(member)) continue;
      ready.push(member);
    }
    return restartWakeOrder(ready);
  }

  private restartWaking: Promise<void> | null = null;
  /** 지금 도는 다시 열기 한 묶음(kickRestartWakes 한 번). 끝나면 프로젝트마다 한 줄 요약, 실패가 있으면 알림 한 번(D2-4·D4-2). */
  private restartBatch: { projects: Set<string>; opened: Set<string>; failed: Set<string> } | null = null;
  /**
   * 재시작으로 꺼진 팀장을 차례로 다시 연다. recover 가 끝난 뒤와 실행기 상태를 볼 때마다 부른다(엔진이 늦게 뜨면 그때 이어진다).
   * 한 번에 restartWakeParallel 명씩만 연다. 대표의 말이나 지시로 깨우는 기존 길(전달 펌프, 깨우기)은 이 줄을 기다리지 않고,
   * 같은 팀장을 함께 열어도 세션은 하나다(reopen).
   */
  kickRestartWakes(): void {
    if (this.port.closed() || this.port.recovering() || this.restartWaking) return;
    // 묶음을 먼저 연다: 줄을 고르는 동안 닫히는 실패(앞 서버가 여는 도중 내려가 횟수를 다 쓴 팀장)도 이 묶음의 실패로 센다.
    const batch = { projects: new Set<string>(), opened: new Set<string>(), failed: new Set<string>() };
    this.restartBatch = batch;
    let ready = false;
    try { ready = this.restartWakeQueue().length > 0; }
    catch (e) { console.error("재시작으로 꺼진 팀장 확인 실패:", e); }
    if (!ready) {
      this.restartBatch = null;
      // D2-4: 앞 서버가 알리지 못한 실패만 있고, 엔진의 답을 기다리는 표식이 남아 있으면 그 표식을 여는 묶음에 함께 싣는다(요약 한 줄·알림 한 번).
      const waiting = Object.values(this.store.restartWakes()).some(w => w.state === "pending" || w.state === "opening");
      if (!waiting) { try { this.reportRestartBatch(batch); } catch (e) { console.error("재시작 다시 열기 요약 실패:", e); } }
      return;
    }
    const lanes = Math.max(1, Math.floor(this.port.timings().restartWakeParallel) || 1);
    const run: Promise<void> = Promise.all(Array.from({ length: lanes }, () => this.restartWakeLane(batch.projects, batch.opened)))
      // 원래 깨어 있던 팀장들이다. 상한을 넘으면 프로젝트마다 한 번만 총괄에게 알린다.
      .then(() => { if (!this.port.closed()) for (const projectId of batch.projects) this.port.checkAwakeLimit(projectId); })
      .catch(e => console.error("재시작으로 꺼진 팀장을 다시 여는 중 오류:", e))
      .finally(() => {
        if (this.restartBatch === batch) this.restartBatch = null;
        if (!this.port.closed()) { try { this.reportRestartBatch(batch); } catch (e) { console.error("재시작 다시 열기 요약 실패:", e); } }
        if (this.restartWaking === run) this.restartWaking = null;
      });
    this.restartWaking = run;
  }

  /**
   * 다시 열기 한 묶음의 결과를 프로젝트마다 대화에 한 줄로 남기고, 다시 열지 못한 팀장이 있으면 iPhone 알림을 한 번만 낸다(D2-4·D4-2).
   * 다 열렸으면 알림은 없다: 할 일이 없다. 팀장마다의 꺼짐·다시 엶은 지금처럼 그 팀장의 활동에 남는다.
   */
  private reportRestartBatch(batch: { opened: Set<string>; failed: Set<string> }): void {
    const byProject = new Map<string, { opened: Member[]; failed: Member[] }>();
    const add = (id: string, key: "opened" | "failed") => {
      const member = this.store.getMember(id);
      if (!member || this.store.getProject(member.projectId)?.archived) return;
      const entry = byProject.get(member.projectId) ?? { opened: [], failed: [] };
      entry[key].push(member);
      byProject.set(member.projectId, entry);
    };
    for (const id of batch.opened) if (!batch.failed.has(id)) add(id, "opened");
    for (const id of batch.failed) add(id, "failed");
    // 요약 글·알림과 '알렸다' 표시를 한 번에 남긴다(그 사이 서버가 내려가 두 번 알리거나 빠뜨리지 않게).
    this.store.transaction(() => {
      for (const [projectId, { opened, failed }] of byProject) {
        // 0.3.0: 비서 모드면 팀원만의 요약은 팀 소식, 비서가 들었으면 대표 대화에 남긴다.
        const all = [...opened, ...failed];
        this.port.systemMessage(projectId, failed.length
          ? textRef("chat.restart_reopen_failed_summary", { total: String(opened.length + failed.length), opened: String(opened.length), names: failed.map(m => m.name).join(", ") })
          : textRef("chat.restart_reopened_summary", { count: String(opened.length) }), all.find(m => m.kind === "secretary") ?? all[0]);
      }
      const failed = [...byProject.values()].flatMap(entry => entry.failed.map(m => m.id));
      if (failed.length) this.store.recordRestartFailures(failed);
      // 알렸다(지운 팀장·보관한 프로젝트처럼 알리지 않는 것도). 다음 서버가 다시 알리지 않는다.
      for (const id of batch.failed) {
        const wake = this.store.getRestartWake(id);
        if (wake?.unreported) { const { unreported: _done, ...rest } = wake; this.store.setRestartWake(id, rest); }
      }
    });
  }

  private async restartWakeLane(opened: Set<string>, reopenedMembers: Set<string>): Promise<void> {
    while (!this.port.closed() && !this.port.recovering()) {
      const member = this.restartWakeQueue()[0];
      if (!member) return;
      const wake = this.store.getRestartWake(member.id)!;
      // 열기 전에 적는다. 서버가 도중에 내려가도 '한 번 해 봤다'가 남는다.
      this.store.setRestartWake(member.id, { ...wake, state: "opening", attempts: wake.attempts + 1 });
      let reopened: Member | null = null;
      try { reopened = await this.port.reopen(member); }
      catch (e) { console.warn(`${member.name} 스스로 다시 열기 실패:`, (e as Error).message); }
      if (this.port.closed()) return;
      if (reopened) {
        opened.add(member.projectId);
        reopenedMembers.add(member.id);
        void this.port.pump(member.id);
      } else if (this.store.getMember(member.id) && this.port.pendingLifecycle(member.id)?.intent !== "start") {
        // 꺼진 채 두고 다음 팀장으로 넘어간다. 오류 안내는 reopen 이 lastError 에 남겼다.
        this.settleRestartWake(member.id, "failed");
      }
      // 띄운 결과를 모르면(미확정 기동) 표식을 '여는 중'으로 둔다. 재결합이 떴다고 확인하거나, 뜨지 않은 것으로 정리된 뒤에 다시 본다.
      await this.restartWakeSettle(member.id);
    }
  }

  /** 방금 연 팀장이 자리를 잡을 때까지 다음 차례를 미룬다: CLI 가 상태를 알렸거나(쉬는 중·일하는 중·막힘), restartWakeSettleMs 가 지났다. */
  private async restartWakeSettle(memberId: string): Promise<void> {
    const since = Date.now();
    for (;;) {
      if (this.port.closed()) return;
      const elapsed = Date.now() - since;
      if (elapsed >= this.port.timings().restartWakeGapMs && (elapsed >= this.port.timings().restartWakeSettleMs || this.restartWakeSettled(memberId))) return;
      await new Promise<void>(resolve => { const timer = setTimeout(resolve, Math.max(1, this.port.timings().restartWakePollMs)); timer.unref?.(); });
    }
  }

  private restartWakeSettled(memberId: string): boolean {
    const member = this.store.getMember(memberId);
    if (!member || !member.paneId || member.status === "offline" || member.status === "asleep") return true;
    const runner = this.port.runnerFor(member);
    const observed = runner instanceof CoreRunner ? runner.observationState(memberId) : null;
    // CLI 가 스스로 알린 상태가 있거나, 알아본 창(폴더 신뢰·사용 한도 등) 앞이다. 아직 아무것도 알리지 않았으면 뜨는 중이다.
    return !observed || !!observed.setupError || ["idle", "done", "error", "working", "blocked"].includes(observed.state ?? "");
  }
}
