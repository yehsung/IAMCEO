// 팀장의 모델·effort·CLI 바꾸기와, 사용 한도로 멈춘 팀장을 다른 모델로 이어 가게 하기. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
// 한도 카드의 모델 선택지와 그 답, Gemini 한도 묶음 읽기, 설정을 바꾼 세션의 인계 글 첫머리도 여기 있다. 갖고 있는 상태는 없다(한도 보류는 api-outage.ts).
// 세션을 끝내고 띄우는 일(switchProvider)과 전달 펌프는 Orchestrator 가 맡는다. 여기서는 UsageSwitchPort 로만 묻고 부른다.
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { CutOutcome } from "./secretary-cut.ts";
import type { Backend, CliProvider, Decision, DecisionOption, Member, PatchMemberReq, Project } from "../shared/types.ts";
import { limitedModelName, modelCreditLimit, USAGE_ACCOUNT_RESUME_TEXT, USAGE_MODEL_PREFIX, usageModelResumeText, withRo, type ApiRecovery, type TurnErrorKind } from "./api-outage.ts";
import { formatSystem } from "./delivery-text.ts";
import { geminiExhaustedResetAt, geminiGroupAvailable, geminiGroupExhausted, geminiModelKey, geminiStatusResetAt, geminiStatusUsage, geminiUsageGroup, type AgyUsage, type GeminiQuotaReader } from "./gemini-quota.ts";
import { geminiLimitMenu, geminiScreenCovered, saveGeminiLimitScreen } from "./gemini-limit-screen.ts";
import type { ModelCatalogReader } from "./models.ts";
import { josa } from "./roles.ts";
import { CoreError } from "./runner/core-client.ts";
import { CoreRunner } from "./runner/core.ts";
import { readGeminiStatus, type GeminiStatusRecord } from "./runner/gemini-status.ts";
import type { Runner, RunnerMember } from "./runner/types.ts";
import type { LifecycleJournal } from "./service-contracts.ts";
import { ApiError, type AppliedConfig, type ExecutionJournal, type Store } from "./store.ts";

/** 사용 한도로 보류 중인 팀장의 설정 변경. runId: 멈출 때 하던 실행(이어가기 글을 넣을 것). 쉬던 중 걸렸으면 null. */
export interface UsageStop { runId: string | null }

/**
 * 설정 변경(patchMemberConfig)이 실제로 한 일. 총괄의 team_model 답이 서버가 한 일과 어긋나지 않게 부른 쪽이 넘겨 받는다.
 * usage: 사용 한도 보류를 풀었다. continued: 멈춘 일의 이어가기 글을 넣었다(같은 대화를 이어 열 수 있었다).
 * opened: resumed 같은 세션을 새 설정으로 이어 열었다 · fresh 새 세션으로 열었다 · later 지금은 열지 않았다(잠듦·꺼짐, 또는 다시 여는 데 실패해 곧 다시 연다).
 */
export interface ConfigOutcome { usage: boolean; continued: boolean; opened: "resumed" | "fresh" | "later" | null }

/**
 * 재실측 문제 18: 설정 바꾸기 인계 글인가(switchProvider 가 formatSystem 으로 줄 세운 글: configChangeLine 머리 + '…세션…' 여는 말).
 * 비서 앞에 쌓인 앞 인계 글을 새 글로 대신할 때만 쓴다.
 */
export function isConfigHandoff(text: string): boolean {
  const first = text.split("\n", 1)[0] ?? "";
  return /^\[시스템\] (?:CLI 설정 변경: |모델 변경: |effort 변경: |새 세션 시작\. |설정 변경\. )/u.test(first) && first.includes("세션");
}

/** 설정 바꾸기가 보는 한 팀장의 진행 상태(Orchestrator 가 들고 있다). 다시 열기를 미룬 설정(configGaveUp)만 적는다. */
export interface UsageSwitchSession {
  readonly closing: boolean;
  readonly starting: Promise<void> | null;
  readonly reopening: Promise<Member | null> | null;
  configGaveUp: string | null;
}

/** 모델 바꾸기가 Orchestrator 에서 받는 것. */
export interface UsageSwitchPort {
  readonly store: Store;
  readonly config: { readonly home: string };
  readonly models: ModelCatalogReader;
  /** Gemini 의 /usage 읽기. 없으면 상태줄 기록만 본다. */
  readonly geminiQuota: GeminiQuotaReader | null;
  /** 서버를 닫는 중이다. */
  closed(): boolean;
  /** 재시작 복구(recover)가 도는 중이다. */
  recovering(): boolean;
  /** 사용 한도 보류·이어가기(api-outage.ts). */
  apiRecovery(): ApiRecovery;
  /** 보관했거나 보관 중인 프로젝트면 ApiError(409). */
  requireActive(project: Project): void;
  runtime(memberId: string): UsageSwitchSession;
  /** 결과를 아직 모르는 지금 세대의 세션 작업(띄우기·끝내기) 기록. */
  pendingLifecycle(memberId: string): LifecycleJournal | undefined;
  /** 그 실행 방식의 실행기. 없으면 undefined. */
  runner(backend: Backend): Runner | undefined;
  /** 이 직원의 세션을 다루는 실행기. 없으면 undefined. */
  runnerFor(member: Member): Runner | undefined;
  /** 이 직원의 세션을 다루는 실행기. 없으면 ApiError(503). */
  runnerOf(member: Member): Runner;
  runnerMember(member: Member, project: Project): RunnerMember;
  /** 이 직원의 세션에 들어가 있어야 할 설정. */
  desiredConfig(member: Member): AppliedConfig;
  /** 말을 걸지 않은 Gemini 세션인가(대화 id 가 아직 없다). */
  geminiNeverConversed(member: Member, runner: Runner): boolean;
  turnErrorKind(member: Pick<Member, "cli">, errorText: string): TurnErrorKind;
  /** 비서의 준비 턴만 실은 실행인가. */
  prepOnlyRun(run: Pick<ExecutionJournal, "deliveryIds">): boolean;
  /** 이 팀장의 일을 알릴 총괄. 알리지 않을 팀장(비서)이면 null. */
  teamLead(member: Member): Member | null;
  noticeInterrupted(member: Member, run: ExecutionJournal, why: string | ServerTextRef): void;
  /** 0.5.0: 끊긴 비서 턴을 잇는다. 비서가 아니거나 이을 턴이 아니면 false. endless 는 한도처럼 때가 되면 풀리는 까닭이다. */
  resumeSecretary(member: Member, run: ExecutionJournal, endless?: boolean): CutOutcome | false;
  systemMessage(projectId: string, body: string | ServerTextRef, about?: Member | null): void;
  /** 직원별 모델·effort 를 바꾸는 겉면(쓰는 중 겹침 막기 포함). */
  patchMemberConfig(memberId: string, patch: PatchMemberReq, outcome?: ConfigOutcome): Promise<Member>;
  /** 세션을 끝내고 새 설정으로 다시 연다. */
  switchProvider(member: Member, patch: PatchMemberReq, fromPump: boolean, freshSession: boolean, usage: UsageStop | null, outcome?: ConfigOutcome): Promise<Member>;
  pump(memberId: string): Promise<void>;
}

export class UsageSwitch {
  private readonly store: Store;
  private readonly config: UsageSwitchPort["config"];
  private readonly models: ModelCatalogReader;
  private readonly geminiQuota: GeminiQuotaReader | null;

  constructor(private readonly port: UsageSwitchPort) {
    this.store = port.store;
    this.config = port.config;
    this.models = port.models;
    this.geminiQuota = port.geminiQuota;
  }

  async applyMemberConfig(memberId: string, patch: PatchMemberReq, outcome?: ConfigOutcome): Promise<Member> {
    const member = this.store.requireMember(memberId);
    this.port.requireActive(this.store.requireProject(member.projectId));
    if (this.port.runtime(memberId).closing || this.port.runtime(memberId).starting || this.port.runtime(memberId).reopening || this.port.pendingLifecycle(memberId)) throw new ApiError(409, "세션을 처리하는 중입니다", "session_busy");
    if (member.origin === "manual") throw new ApiError(400, "직접 띄운 세션은 설정을 바꿀 수 없습니다", "manual_session_unsupported");
    const normalized = this.models.memberPatch(member, patch, this.store.getSettings());
    patch = normalized.patch;
    if (patch.cli && patch.cli !== member.cli) {
      // 사용 한도로 멈춘 팀장의 CLI 를 바꾼다: 새 CLI 는 그 한도에 묶이지 않는다. 옛 CLI 의 한도 보류를 풀고 카드에서 뺀다(새 세션이라 이어가기 글 대신 중단 알림).
      // 예전에는 보류를 그대로 두어, 새 Codex 세션에 대표의 말이 '사용 한도 해제를 기다립니다'로 붙잡혔다.
      const updated = await this.port.switchProvider(member, patch, false, false, this.usageStop(member), outcome);
      if (normalized.resetOverrides.length) {
        this.store.appendActivity(memberId, "system", textRef("activity.overrides_reset", { fields: normalized.resetOverrides.join(", ") }));
        return { ...updated, resetOverrides: normalized.resetOverrides };
      }
      return updated;
    }
    if (member.backend === "core" && (member.sessionId || member.paneId) &&
        ((patch.modelOverride !== undefined && patch.modelOverride !== member.modelOverride) || (patch.effortOverride !== undefined && patch.effortOverride !== member.effortOverride))) {
      // 사용 한도로 멈춘 팀장이면 모델을 바꿔 같은 세션을 이어 연다. 한도 보류·한도 메뉴의 막힘 때문에 미루지 않는다.
      const usage = member.sessionId ? this.usageStop(member) : null;
      // 말을 걸지 않은 Gemini 세션(대화 id 가 아직 없다)은 미루지 않고 새 설정으로 다시 띄운다(syncConfig 와 같은 까닭).
      const memberRunner = this.port.runnerFor(member);
      const pristineGemini = !!memberRunner && this.port.geminiNeverConversed(member, memberRunner);
      if ((!member.sessionId && !pristineGemini) || ["asleep", "offline"].includes(member.status)) {
        const saved = this.store.patchMember(memberId, patch);
        if (outcome) outcome.opened = "later";
        if (!member.sessionId && member.paneId && !["asleep", "offline"].includes(member.status)) {
          this.port.runtime(memberId).configGaveUp = JSON.stringify(this.port.desiredConfig(saved));
          this.store.deferMemberConfig(memberId, JSON.stringify(this.port.desiredConfig(saved)));
          this.store.appendActivity(memberId, "system", textRef("activity.settings_held_session"));
        }
        if (!usage) return saved;
        // 터미널 없이(잠듦·꺼짐) 보류된 팀장: 보류를 풀고, 하던 일이 있었으면 이어가기 글을 넣는다. 그 글이 다음 펌프에서 새 모델로 같은 세션을 연다.
        const project = this.store.requireProject(saved.projectId);
        const resumable = this.port.runner(this.store.effectiveBackend())?.sessionExists?.(this.port.runnerMember(saved, project)) !== false;
        const continued = this.store.transaction(() => this.resumeAfterUsageStop(saved, usage, resumable, { kind: "model", label: this.modelLabel(saved) }));
        if (outcome) { outcome.usage = true; outcome.continued = continued; }
        return this.store.requireMember(memberId);
      }
      return this.port.switchProvider(member, { ...patch, cli: member.cli }, false, false, usage, outcome);
    }
    if (outcome) outcome.opened = "later";
    return this.store.patchMember(memberId, patch);
  }

  /**
   * 총괄의 team_model: 있는 팀장의 모델(과 effort)을 바꾼다. 앱의 팀장 설정 변경(patchMemberConfig)과 같은 길이다.
   * 살아 있는 세션은 같은 세션을 새 모델로 이어 연다. 사용 한도로 멈춘 팀장은 그 보류를 풀고 멈춘 일을 이어서 하게 한다.
   */
  async changeMemberModel(memberId: string, patch: Pick<PatchMemberReq, "modelOverride" | "effortOverride">): Promise<{ member: Member; model: string; opened: "resumed" | "fresh" | "later"; usage: boolean; continued: boolean }> {
    const before = this.store.requireMember(memberId);
    const limited = this.port.apiRecovery().usageLimited(before.id);
    const same = (patch.modelOverride === undefined || patch.modelOverride === before.modelOverride) && (patch.effortOverride === undefined || patch.effortOverride === before.effortOverride);
    if (same) throw new ApiError(400, `${josa(before.name, "은")} 이미 그 모델·effort 입니다${limited ? ". 사용 한도로 멈춘 직원은 다른 모델로 바꿔야 이어 갑니다" : ""}`, "model_unchanged");
    // 세션 ID 를 모르면 같은 대화를 이어 열 수 없어 보류도 풀지 않는다(설정만 미뤄진다). '다음에 열 때 새 모델로'라고 답하면 총괄은 바뀐 줄 알고 기다리는데
    // 그 팀장은 한도가 풀릴 때까지 멈춰 있다. 아무것도 바꾸지 않고 그대로 알린다.
    if (limited && !before.sessionId) throw new ApiError(409, `${before.name}의 세션 ID를 확인하지 못해 한도 보류를 풀 수 없습니다. 한도가 풀리면 서버가 이어 갑니다`, "usage_resume_session_unknown");
    const outcome: ConfigOutcome = { usage: false, continued: false, opened: null };
    const member = await this.port.patchMemberConfig(memberId, patch, outcome);
    // 답은 서버가 실제로 한 일로만 정한다(잠듦·꺼짐이거나 다시 여는 데 실패했으면 later, 이어가기 글을 넣었을 때만 continued).
    const opened = outcome.opened ?? (["asleep", "offline"].includes(member.status) || !member.paneId ? "later" : member.sessionId === before.sessionId ? "resumed" : "fresh");
    return { member, model: this.modelLabel(member), opened, usage: outcome.usage, continued: outcome.continued };
  }

  /**
   * 사용 한도로 보류 중인 팀장이면, 멈출 때 하던 실행: 이 세대에서 입력이 들어간 마지막 실행이 한도 오류로 끝났고 아직 이어가기·중단 알림을 만들지 않은 것.
   * 쉬던 중 한도에 걸렸으면(마지막 실행이 성공했거나, 한도 메뉴 때문에 넣지 못한 입력뿐이면) runId 는 null 이다. 보류 중이 아니면 null.
   */
  usageStop(member: Member): UsageStop | null {
    if (!this.port.apiRecovery().usageLimited(member.id)) return null;
    const run = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    const stopped = !!run && run.phase === "ended" && run.result === "error" && this.port.turnErrorKind(member, run.reason ?? "") === "usage_limit" && !run.interruptionNotifiedAt;
    return { runId: stopped ? run!.runId : null };
  }

  /**
   * 사용 한도 메뉴가 떠 있으면 Esc 로만 닫는다(ApiRecovery.closeMenu). 못 닫으면 409: 세션을 끝내거나 다시 열지 않고 그대로 둔다.
   * 메뉴가 떠 있었고 닫았으면 true(뒤에 끝내기가 실패하면 restoreAfterUsageMenu 로 상태를 다시 적는다).
   * 거절 글에 '사용 한도'를 쓰지 않는다: 앱은 그 낱말이 든 오류를 모두 '…다른 모델로 바꾸면 바로 이어 갑니다'로 바꿔 보여 줘 실제 까닭이 가려졌다.
   */
  async closeUsageMenu(member: Member): Promise<boolean> {
    let result: { ok: boolean; note?: string; closed?: boolean };
    try { result = await this.port.apiRecovery().closeMenu(member); }
    catch (e) {
      // 이 서버가 지켜보지 않는 터미널이다(끝났거나 없다). 닫을 메뉴도 없다. 끝내기 쪽이 그대로 판정한다.
      if (e instanceof CoreError && e.kind === "not_found" && !e.uncertain) return false;
      throw new ApiError(409, `한도 창을 확인하지 못했습니다: ${(e as Error).message}. 잠시 뒤 다시 해 주세요`, "usage_menu_unreadable");
    }
    if (!result.ok) throw new ApiError(409, `한도 창을 Esc로 닫지 못했습니다(${result.note ?? "창을 닫지 못했습니다"}). 터미널을 확인한 뒤 다시 해 주세요`, "usage_menu_close_failed");
    return !!result.closed;
  }

  /**
   * 한도 메뉴를 Esc 로 닫은 뒤 끝내기가 실패했다(입력칸 거절·조작권·kill 시간 초과). 닫는 동안(closing) 온 상태 이벤트는 버려졌고 core 는 상태가 바뀔 때만
   * 다시 알리므로, 명부가 blocked 로 굳어 팀 설정의 '적용'이 막혔다. 지금 관측으로 상태를 고쳐 적는다. 한도 보류·표시(막힘 사유·오류 글)는 그대로다:
   * 메뉴 없이 한도 오류로 멈춘 팀장과 같은 모양(error)이 된다.
   */
  restoreAfterUsageMenu(member: Member): void {
    const current = this.store.getMember(member.id);
    if (!current || current.status !== "blocked") return;
    const runner = this.port.runnerOf(current);
    const state = runner instanceof CoreRunner ? runner.observationState(member.id)?.state ?? null : null;
    if (state === "working") this.store.patchMember(member.id, { status: "working" });
    else if (["error", "idle", "done"].includes(state ?? "")) this.store.patchMember(member.id, { status: this.port.apiRecovery().usageLimited(member.id) ? "error" : "idle" });
  }

  /**
   * 재실측 문제 18: 이 비서 앞에 아직 넣지 않은 설정 바꾸기 인계 글(깨우지 않는 시스템 글, configChangeLine 머리)을 거둔다. 새 인계 글이 그 자리를 대신한다
   * (12-21 bench-B: 모델을 잇달아 바꾸자 'CLI 기본 모델 → Gemini Helium' 알림이 쌓였다가 neon 의 첫 봉투에 실렸다).
   */
  dropStaleHandoffs(memberId: string): void {
    for (const d of this.store.listPending(memberId)) {
      if (d.kind === "system" && !d.wake && isConfigHandoff(d.text)) this.store.withdrawQueued(d.id, "새 설정 바꾸기 인계 글로 대신했습니다");
    }
  }

  /** 설정 변경 인계 글의 첫머리. 같은 CLI 면 'claude → claude' 가 아니라 실제로 바뀐 것(모델·effort)을 적는다. */
  configChangeLine(before: Member, after: Member, freshSession: boolean, appliedRole: AppliedConfig["roleMode"] | null = null): string {
    if (before.cli !== after.cli) return `CLI 설정 변경: ${before.cli} → ${after.cli}`;
    const was = this.port.desiredConfig(before), now = this.port.desiredConfig(after);
    const changes = [
      was.model !== now.model ? `모델 변경: ${this.modelLabel(before)} → ${this.modelLabel(after)}` : null,
      was.effort !== now.effort ? `effort 변경: ${was.effort ?? "기본"} → ${now.effort ?? "기본"}` : null,
      // 0.3.0: 비서 모드를 켜고 끌 때 총괄의 지침(PM ↔ 총괄)이 바뀐다. 세션을 끝내기 전의 적용 기록과 지금 뜻을 견준다.
      before.kind === "conductor" && (appliedRole ?? null) !== (now.roleMode ?? null)
        ? (now.roleMode === "pm" ? "역할 변경: 비서 모드가 켜져 PM 이 되었습니다. 대표 말은 비서가 받고, 너는 [비서 요청]을 받아 팀을 운영한다"
          // 0.3.1(T22): PM 때의 '대표에게 직접 말하지 않는다'가 같은 세션에 남아 첫 답이 post 없이 끝났다. 이제 post 로 답한다고 분명히 적는다.
          : "역할 변경: 비서 모드가 꺼져 다시 대표와 직접 대화하는 총괄입니다. 이제 대표 글에는 post 로 직접 답합니다(owner_notify 는 쓰지 않는다)")
        : null,
    ].filter(Boolean);
    return changes.length ? changes.join(" · ") : freshSession ? "새 세션 시작" : "설정 변경";
  }

  /**
   * 사용 한도로 멈춘 팀장을 새 모델(또는 새 CLI)로 다시 열 때(설정 변경). 그 팀장의 한도 보류만 풀고(같은 계정의 다른 팀장은 그대로), 멈출 때 하던 일이 있었으면
   * 이어가기 글을 넣는다. 재시작 이어가기와 같은 장치다: execution journal 의 중단 통지 칸으로 실행마다 한 번(서버를 다시 띄워도),
   * 기다리던 다른 전달보다 먼저 혼자 나가고, 원래 지시는 다시 넣지 않는다. 총괄에게는 깨우지 않는 소식만 간다.
   * 같은 대화를 이어 열지 못하면(세션 기록 없음, 다른 CLI) 이어가기 글 대신 예전처럼 총괄을 깨워 중단을 알린다.
   * 이어가기 글을 넣었으면 true(총괄의 team_model 답이 이것으로 '이어서 한다'를 말한다).
   */
  resumeAfterUsageStop(member: Member, stop: UsageStop, continued: boolean, change: { kind: "model" | "cli" | "account"; label: string }): boolean {
    const model = change.label;
    this.port.apiRecovery().releaseMember(member.id);
    this.store.appendActivity(member.id, "system", change.kind === "account"
      ? textRef(continued ? "activity.usage_reopen_account_continue" : "activity.usage_reopen_account_new")
      : change.kind === "model"
      ? textRef(continued ? "activity.usage_reopen_model_continue" : "activity.usage_reopen_model_new", { model })
      : textRef(continued ? "activity.usage_reopen_cli_continue" : "activity.usage_reopen_cli_new", { cli: model }));
    const run = stop.runId ? this.store.getExecutionJournal(stop.runId) : null;
    if (!run || run.memberId !== member.id) return false;
    // 재실측 문제 14: 한도에 걸린 것이 비서의 준비 턴(대표 말 아님)이면 이어 할 일이 없다(이어가기 글이 엉뚱한 턴을 만든다). 새로 띄우면 준비 턴이 다시 선다.
    if (member.kind === "secretary" && this.port.prepOnlyRun(run)) return false;
    let wakeConductor: string | null = null;
    let resumed = false;
    this.store.claimExecutionNotice(run.runId, "interruption", () => {
      if (this.port.resumeSecretary(member, run, true)) { resumed = continued; return; }
      // 0.3.0(S6): 비서가 당한 것은 PM 에게 알리지 않는다.
      const lead = this.port.teamLead(member);
      if (!continued || change.kind === "cli") {
        this.port.noticeInterrupted(member, run, change.kind === "account" ? textRef("why.usage_account_new_session") : change.kind === "model" ? textRef("why.usage_model_new_session", { model })
          : textRef("why.usage_cli_new_session", { cli: model }));
        wakeConductor = lead?.id ?? null;
        return;
      }
      resumed = true;
      if (change.kind === "account") {
        this.port.apiRecovery().continueAfter(member, USAGE_ACCOUNT_RESUME_TEXT);
        this.port.systemMessage(member.projectId, textRef("chat.usage_account_resumed", { name: member.name, run: run.runId }), member);
        if (lead) this.store.enqueue({ projectId: member.projectId, memberId: lead.id, kind: "system", wake: false,
          text: formatSystem(`${member.name}의 일(실행 ${run.runId})이 사용 한도로 멈춰, 대표가 다른 계정으로 로그인한 뒤 같은 대화를 이어 열고 멈춘 곳부터 이어서 하게 했습니다. 같은 일을 다시 지시하거나 다른 직원을 새로 띄워 넘기지 마세요. 결과는 ${member.name}의 보고로 옵니다. 전달 ${run.deliveryIds.join(", ")}.`) });
        return;
      }
      this.port.apiRecovery().continueAfter(member, usageModelResumeText(model));
      this.port.systemMessage(member.projectId, textRef("chat.usage_model_resumed", { name: member.name, run: run.runId, model }), member);
      // 총괄이 같은 일을 또 맡기거나 새 직원에게 넘겨 두 번 하게 되지 않도록, 깨우지 않는 소식으로만 알린다.
      if (lead) this.store.enqueue({ projectId: member.projectId, memberId: lead.id, kind: "system", wake: false,
        text: formatSystem(`${member.name}의 일(실행 ${run.runId})이 사용 한도로 멈춰, 모델을 ${withRo(model)} 바꿔 같은 대화를 이어 열고 멈춘 곳부터 이어서 하게 했습니다. 같은 일을 다시 지시하거나 다른 직원을 새로 띄워 넘기지 마세요. 결과는 ${member.name}의 보고로 옵니다. 전달 ${run.deliveryIds.join(", ")}.`) });
    });
    this.store.afterCommit(() => { if (wakeConductor && !this.port.closed() && !this.port.recovering()) void this.port.pump(wakeConductor); });
    return resumed;
  }

  /** 화면·글에 쓰는 모델 이름: 모델 목록의 표시 이름, 목록에 없으면 값 그대로, 정하지 않았으면 'CLI 기본 모델'. */
  modelLabel(member: Member): string {
    const model = this.port.desiredConfig(member).model;
    if (!model) return "CLI 기본 모델";
    return this.models.read()[member.cli].models.find(option => option.value === model)?.label ?? model;
  }

  /**
   * 사용 한도 카드의 모델 선택지(`model:<값>`, 글 '<표시 이름>로 바꿔 이어가기'): 그 CLI 의 모델 목록(/api/models 와 같은 목록)에서
   * 카드 전체에서 한도에 걸린 모델을 뺀 것. 한도에 걸린 모델은 카드의 팀장들이 지금 쓰는 모델(설정), 한도 글에 이름이 나온 모델
   * (예: 'keep using Fable 5.2' 의 Fable 5.2), 그리고 이 카드에서 앞서 걸린 모델(blocked: 그 팀장이 모델을 바꿔 빠졌어도 그 한도는 그대로다)이다.
   * 팀장마다 모델이 달라도 교집합이 아니라 카드 전체에서 걸린 모델들을 뺀다.
   * 모델에 한정된 한도(모델 크레딧 소진, 목록의 모델 이름이 붙은 한도)가 하나도 없으면 [] 다: 계정 전체의 한도는 모델을 바꿔도 곧바로 다시 걸린다.
   */
  usageModelChoices(cli: CliProvider, limited: { memberId: string; raw: string }[], blocked: string[] = []): (DecisionOption & { model: string })[] {
    const catalog = this.models.read()[cli].models;
    if (cli === "gemini") return this.geminiUsageChoices(limited, blocked);
    const scoped = limited.some(entry => modelCreditLimit(entry.raw) !== null || this.catalogValuesNamed(cli, limitedModelName(entry.raw)).length > 0);
    if (!scoped) return [];
    const excluded = new Set(blocked.map(model => model.toLowerCase()));
    for (const entry of limited) {
      const member = this.store.getMember(entry.memberId);
      for (const model of member ? this.usageBlockedModels(member, entry.raw) : this.catalogValuesNamed(cli, limitedModelName(entry.raw))) excluded.add(model);
    }
    // Y: 이름은 보고 언어로 그린다(카드가 코드로 다시 그린다). model 은 카드가 선택지 코드의 값으로 쓰고 응답에는 싣지 않는다.
    return catalog.filter(option => !excluded.has(option.value.toLowerCase())).map(option => ({ k: `${USAGE_MODEL_PREFIX}${option.value}`, label: this.store.renderText(textRef("card.usage_limit.option_model", { model: option.label })), model: option.label }));
  }

  /** 이 팀장이 이 글로 한도에 걸렸을 때 막힌 모델 값(소문자): 쓰던 모델(설정)과 글에 이름이 나온 모델. 카드가 blockedModels 로 기억한다. */
  usageBlockedModels(member: Member, raw: string): string[] {
    const model = this.port.desiredConfig(member).model;
    // Gemini: 한도는 모델 묶음마다다. 그 팀장 모델의 묶음이 바닥났으면 그 묶음의 모델이 모두 막힌다(/usage, 없으면 상태줄 기록의 묶음).
    const group = member.cli === "gemini" ? geminiUsageGroup(this.geminiUsageView([member.id]), this.geminiModelNames(member)) : null;
    const siblings = group && geminiGroupExhausted(group) ? this.geminiCatalogIn(group.models) : [];
    return [...new Set([...(model ? [model.toLowerCase()] : []), ...this.catalogValuesNamed(member.cli, limitedModelName(raw)), ...siblings])];
  }

  /**
   * Gemini 팀장의 모델을 한도 묶음과 견줄 이름들(앞의 것이 더 믿을 만하다): 정한 모델의 값과 목록의 표시 이름, 그다음 상태줄이 알린 지금 모델
   * (id 꼴 `gemini-3.8-flash-low` 면 effort 를 떼고 목록의 표시 이름도). 모델을 정하지 않은 팀장(CLI 기본 모델)은 상태줄의 것뿐이다.
   */
  geminiModelNames(member: Member): string[] {
    const catalog = this.models.read().gemini.models;
    const names: string[] = [];
    const add = (value: string | null | undefined) => {
      if (!value) return;
      names.push(value);
      const base = /^(.+)-(?:low|medium|high|xhigh|max)$/.exec(value)?.[1] ?? value;
      const label = catalog.find(option => option.value === value || option.value === base)?.label;
      if (label) names.push(label);
    };
    add(this.port.desiredConfig(member).model);
    add(readGeminiStatus(this.config.home, member.id)?.model.id);
    return names;
  }

  /**
   * Gemini 한도 묶음: 최근 /usage(운영, 30분 안), 없으면 이 팀장들의 상태줄 기록 가운데 가장 최근 것(30분 안)의 묶음으로 만든 것이다.
   * 1.5.14 실측: 상태줄 quota 의 키는 /usage 의 bucket id 와 같아 묶음 id 로 모델 갈래를 안다(gemini-quota.ts geminiStatusUsage). 둘 다 없으면 null.
   */
  private geminiUsageView(memberIds: string[]): AgyUsage | null {
    const usage = this.geminiQuota?.latest() ?? null;
    if (usage) return usage;
    const fresh = Date.now() - 30 * 60_000;
    const records = memberIds.map(id => readGeminiStatus(this.config.home, id)).filter((record): record is GeminiStatusRecord => !!record && Date.parse(record.at) >= fresh)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return geminiStatusUsage(records[0] ?? null, this.models.read().gemini.models);
  }

  /** 묶음의 모델 표시 이름들에 맞는 Gemini 목록의 값(소문자). */
  private geminiCatalogIn(models: string[]): string[] {
    const keys = new Set(models.map(geminiModelKey));
    return this.models.read().gemini.models.filter(option => keys.has(geminiModelKey(option.label)) || keys.has(geminiModelKey(option.value))).map(option => option.value.toLowerCase());
  }

  /**
   * Gemini 팀장의 한도가 그 모델 묶음에만 걸린 것인가(카드의 모델 선택지를 낼지): 최근 /usage(없으면 상태줄 기록의 묶음)에서 그 팀장 모델의 묶음이
   * 바닥났고, 남은 묶음(모든 칸이 0 보다 큰 것)에 목록의 모델이 하나라도 있다. 묶음을 모르면 아니다(계정 전체 한도처럼 기다리기만 한다).
   */
  geminiLimitScoped(memberId: string): boolean {
    const usage = this.geminiUsageView([memberId]);
    const member = this.store.getMember(memberId);
    if (!usage || !member) return false;
    const mine = geminiUsageGroup(usage, this.geminiModelNames(member));
    return !!mine && geminiGroupExhausted(mine) && usage.groups.some(group => group !== mine && geminiGroupAvailable(group) && this.geminiCatalogIn(group.models).length > 0);
  }

  /**
   * Gemini 한도 카드의 모델 선택지: 최근 /usage(없으면 카드 팀장들의 상태줄 기록의 묶음)에서 남은 묶음(모든 칸이 0 보다 큰 것)에 든 목록의 모델 가운데
   * 카드에서 막힌 모델을 뺀 것. Gemini 모델 ↔ gemini-*, Claude·GPT-OSS ↔ 3p-*, Argon ↔ gemini-argon-* 다. 묶음을 모르는 모델은 내지 않는다
   * (고른 뒤 곧바로 다시 걸릴 수 있다). 묶음을 모르면 [](이어가기만).
   */
  private geminiUsageChoices(limited: { memberId: string; raw: string }[], blocked: string[]): (DecisionOption & { model: string })[] {
    const usage = this.geminiUsageView(limited.map(entry => entry.memberId));
    if (!usage) return [];
    const excluded = new Set(blocked.map(model => model.toLowerCase()));
    for (const entry of limited) {
      const member = this.store.getMember(entry.memberId);
      if (member) for (const model of this.usageBlockedModels(member, entry.raw)) excluded.add(model);
    }
    const open = new Set(usage.groups.filter(geminiGroupAvailable).flatMap(group => this.geminiCatalogIn(group.models)));
    return this.models.read().gemini.models.filter(option => open.has(option.value.toLowerCase()) && !excluded.has(option.value.toLowerCase()))
      .map(option => ({ k: `${USAGE_MODEL_PREFIX}${option.value}`, label: this.store.renderText(textRef("card.usage_limit.option_model", { model: option.label })), model: option.label }));
  }

  /**
   * Gemini 팀장의 사용 한도. 보류부터 건다(전달이 곧바로 멈춘다). 초기화 시각은 차례로
   * ① /usage(운영에서만, 뒤에서 새로 읽는다): 그 팀장 모델의 묶음에서 다 쓴 칸의 가장 늦은 시각 → noteUsageReset 으로 넣는다.
   * ② /usage 가 없거나 못 읽거나 묶음을 못 찾으면: 상태줄 기록에서 그 팀장 모델 갈래의 묶음(gemini-*·3p-*·gemini-argon-*)의 다 쓴 칸 가운데 가장 늦은 시각
   *    (갈래를 모르면 정하지 않는다: 다른 갈래 칸의 늦은 시각을 빌리면 며칠 동안 이어 보지 않는다).
   * ③ 글 속 시각(parseUsageReset) → ④ 모름: 한 시간 뒤부터 간격을 벌려 다시 이어 본다(이르게 이어 가도 agy 는 할당량 오류를 곧바로 돌려준다).
   * 크레딧 설정(useG1Credits·AI Credit Overages)은 건드리지 않는다: 켜 두었으면 agy 가 한도에서 멈추지 않고 크레딧으로 이어 간다(유료 선택은 대표 몫).
   */
  geminiUsageFailure(member: Member, errorText: string, errorKey: string | undefined, status: GeminiStatusRecord | null): void {
    void this.watchLimitScreen(member);
    this.port.apiRecovery().usageFailure(member, errorText, null, errorKey, { resetsAt: this.geminiQuota ? null : geminiStatusResetAt(status, this.geminiModelNames(member)) });
    const quota = this.geminiQuota;
    if (!quota) return;
    // 새로 읽는다: 앞 팀장의 한도 때 읽어 둔 답(60초 캐시)에는 이 팀장의 묶음이 아직 바닥나지 않았을 수 있다. 그 답으로는 초기화 시각을 못 정하고,
    // 카드는 30분 동안 그 답(latest)으로 바닥난 묶음의 모델을 선택지로 낸다(검토 지적). 한 번에 하나만 도는 규칙은 GeminiQuotaReader 가 지킨다.
    void quota.read(true).then(usage => {
      if (this.port.closed()) return;
      const current = this.store.getMember(member.id);
      if (!current || !this.port.apiRecovery().usageLimited(member.id)) return;
      const group = geminiUsageGroup(usage, this.geminiModelNames(current));
      const at = (group ? geminiExhaustedResetAt(group.buckets) : null) ?? geminiStatusResetAt(readGeminiStatus(this.config.home, member.id), this.geminiModelNames(current));
      if (at) this.port.apiRecovery().noteUsageReset(member.id, at);
    }).catch(error => console.warn("Gemini 사용 한도 초기화 시각을 읽지 못했습니다:", (error as Error).message));
  }

  /**
   * 0.5.0: 한도 뒤에 입력칸을 가린 창이 떴는가. 모르는 창이면 키를 보내지 않고, 화면을 가려서 저장하고 카드에 할 일을 적는다.
   * 0.5.1: 아는 한도 메뉴는 그대로 둔다. 모델·AI 를 바꾸거나, 재우거나, 이어 가거나, 글을 넣을 때 서버가 닫는다(core.ts closeLimitMenu).
   */
  private async watchLimitScreen(member: Member): Promise<void> {
    try {
      for (const wait of this.limitScreenWaits) {
        await Bun.sleep(wait);
        const current = this.port.closed() ? null : this.store.getMember(member.id);
        if (!current?.paneId || current.paneId !== member.paneId || !this.port.apiRecovery().usageLimited(member.id)) return;
        const screen = await this.port.runnerFor(current)?.screen(this.port.runnerMember(current, this.store.requireProject(current.projectId))) ?? "";
        if (geminiLimitMenu(screen)) return;
        if (!geminiScreenCovered(screen)) continue;
        saveGeminiLimitScreen(this.config.home, screen);
        this.port.apiRecovery().noteFailure(member.id, this.store.renderText(textRef("card.usage_limit.press_esc")));
        return;
      }
    } catch (error) { console.warn("한도 뒤의 Antigravity 화면을 확인하지 못했습니다:", (error as Error).message); }
  }
  /** 창이 늦게 뜰 수 있어 두 번 본다. */
  limitScreenWaits = [2_000, 6_000];

  /**
   * 한도 글에 나온 모델 이름에 맞는 그 CLI 모델 목록의 값들(소문자). 'Fable 5.2'(크레딧 글)는 그 모델, 'Fable'·'Opus'(메뉴 제목의 모델 한도)는
   * 그 계열 전부(표시 이름이 'Fable 5.2' 거나 값이 claude-fable-5-2 인 것)다.
   */
  private catalogValuesNamed(cli: CliProvider, name: string | null): string[] {
    const named = name?.trim().toLowerCase();
    if (!named) return [];
    return this.models.read()[cli].models.filter(option => {
      const label = option.label.toLowerCase(), value = option.value.toLowerCase();
      return named === label || named === value || named.startsWith(`${label} `) || label.startsWith(`${named} `) || value.split(/[-:/ ]/).includes(named);
    }).map(option => option.value.toLowerCase());
  }

  /**
   * 사용 한도 카드에서 다른 모델을 골랐다: 카드에 남은(아직 기다리는) 팀장마다 모델을 그 값으로 바꾼다. 대표가 팀장 설정에서 바꾼 것과 같은 길이라
   * (patchMemberConfig) 같은 세션을 새 모델로 이어 열고, 일하던 중이었으면 이어가기 글이 한 번 들어가며, 그 팀장은 카드에서 빠진다.
   * 새 모델이 그 팀장의 effort 를 받지 않으면 effort 지정은 직급 기본으로 되돌린다. 바꾸지 못한 팀장은 까닭과 함께 카드에 남는다.
   */
  async switchUsageCard(card: Decision, choice: string, model: string): Promise<Decision> {
    const ids = (card.usageLimit?.memberIds ?? []).filter(id => this.port.apiRecovery().usageLimited(id));
    // 카드의 팀장이 모두 이어가기 결과를 기다리는 중이다(보류가 아니다). 아무것도 하지 않고 200 을 주면 앱은 바꾼 줄 안다.
    if (!ids.length) throw new ApiError(409, "카드의 팀장이 모두 이어가기 결과를 기다리는 중입니다. 잠시 뒤 카드를 다시 확인해 주세요", "usage_notice_pending");
    const failures: string[] = [];
    let noted = false;
    for (const id of ids) {
      const member = this.store.getMember(id);
      if (!member) continue;
      const effort = member.effortOverride && !this.models.efforts(member.cli, model).includes(member.effortOverride) ? { effortOverride: null } : {};
      try {
        await this.port.patchMemberConfig(id, { modelOverride: model, ...effort });
        // 한 명이라도 바꾼 뒤에 적어 둔다: 같은 답이 다시 오면(응답을 잃은 앱의 재시도) 닫힌 카드를 그대로 돌려준다. 아무도 못 바꿨으면 적지 않는다.
        if (!noted) { this.port.apiRecovery().noteAnswer(card.id, choice); noted = true; }
      } catch (e) {
        const why = (e as Error).message;
        failures.push(`${member.name}: ${why}`);
        if (this.store.getMember(id) && this.port.apiRecovery().usageLimited(id)) this.port.apiRecovery().noteFailure(id, `모델을 바꾸지 못했습니다(${why})`);
      }
    }
    if (failures.length === ids.length) throw new ApiError(409, `모델을 바꾸지 못했습니다. ${failures.join(" / ")}`, "model_switch_failed");
    return this.store.requireDecision(card.id);
  }
}
