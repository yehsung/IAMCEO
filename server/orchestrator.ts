import { configuredSecretRoots } from "./secret-paths.ts";
import { MEMORY_PRESSURE, parsePressure, runHostCommand } from "./host-status.ts";
import { createHash, randomUUID } from "node:crypto";
import { GeminiModelsRefresher, geminiModelsCachePath, ModelCatalogReader, type GeminiModelsRefresherOptions } from "./models.ts";
import { SecretaryGate, SecretaryNeedsAi, type GatedStart } from "./secretary-gate.ts";
import { adoptionOf } from "./secretary-carry.ts";
import { allowedSecretaryAis, readSecretaryAiTrace } from "./secretary-setup.ts";
import { SECRETARY_ALWAYS } from "./secretary-adopt.ts";
import { CONTROL_UNKNOWN_NOTE, CORE_RECONNECT_HELD_NOTE, HOLD_NOTES, launchHoldNote, LOGIN_NOTE, PROVIDER_OUTAGE_NOTE, REOPEN_RETRY_NOTE, startingUnknownNote, stopCheckHeldNote } from "./hold-codes.ts";
import { classifyGeminiTurnError, geminiTransientLimit } from "./gemini-errors.ts";
import { GeminiLimitRefresh } from "./gemini-limit-refresh.ts";
import { GeminiQuotaReader, geminiStatusExhausted } from "./gemini-quota.ts";
import { readGeminiStatus } from "./runner/gemini-status.ts";
import { geminiTranscriptPath, geminiTranscriptRoot } from "./runner/gemini-transcript.ts";
import { defaultGeminiHome } from "./config.ts";
import { ApiRecovery, classifyTurnError, CUT_RESUME_HEAD, heldAsleep, isResumeText, modelScopedLimit, NoTerminalError, providerOutageText, storageError, STORAGE_RESUME_TEXT, USAGE_MODEL_PREFIX, type ApiRecoveryOptions, type TurnErrorKind } from "./api-outage.ts";
import { DeliveryRecovery, type RecoveryRunner } from "./delivery-recovery.ts";
import { verdictRejudged, type PumpVerdictCode } from "./pump-verdict.ts";
import { writeStatuslineWrapper } from "./runner/statusline.ts";
import { emptyBunfig } from "./runner/bun-script.ts";
import { endedByRestart, RESTART_WAKE_PACING, type RestartWake, type RestartWakePacing } from "./restart-wake.ts";
import { FolderMove } from "./flows/folder-move.ts";
import { RestartReopen } from "./restart-reopen.ts";
export { restartWakeOrder } from "./restart-reopen.ts";
import { AccountReopener, type AccountReopen } from "./account-reopen.ts";
import { loginStartStuck, loginStopped } from "./member-stops.ts";
import { isConfigHandoff, UsageSwitch, type ConfigOutcome, type UsageStop } from "./usage-switch.ts";
import { UsageLedger } from "./usage.ts";
import { isPrepTurn, SecretaryTurns, type EnvelopePreface, type SecretaryActivity, type SecretaryChatTimings, type SecretaryTurn, type SecretaryTurnState } from "./secretary-turns.ts";
export type { SecretaryChatTimings } from "./secretary-turns.ts";
// Orchestrator: 전달 펌프, 턴 종료 처리, 압축 판단, 띄우기·잠재우기·다시 열기, 승인 근거 확인(spec §4·§6·§7).
// 다음은 떼어 낸 모듈이 맡고, 이 클래스는 같은 이름의 공개 메서드로 넘겨준다:
//   전달 글 delivery-text.ts · 판 정리 board-hygiene.ts · 대표 쪽 흐름 flows/owner.ts · 직원 쪽 흐름 flows/member.ts · 터미널 조작 terminal-control.ts
//   재시작 뒤 다시 열기 restart-reopen.ts · 계정 로그인·CLI 새 판 적용 account-reopen.ts · 모델 바꾸기·사용 한도 이어 가기 usage-switch.ts
//   비서 턴의 상태·꼬리 끊기·다시 묶기·이어받기 secretary-turns.ts
//
// server/agent-tools.ts 가 쓰는 공개 메서드:
//   팀       addMember · assign · compactMember · sleepMember · resumeMember · closeMember · changeMemberModel · roster
//   보고     recordPost · registerAsk · setMemberStatus · setProjectNow · setWork
//   직접 CLI waitInbox · askWait
//   프로젝트 createProject · ensureConductor
//   그 밖의 읽기·쓰기(file·todo·project_list)는 orch.store 를 그대로 쓴다.
// agent-tools.ts 는 다음 두 함수를 내보낸다(AgentToolsImpl).
//   listAgentTools(member): AgentToolDef[]
//   handleAgentTool(orch, member, name, args): Promise<AgentToolResult>
//
// 조립 순서: createOrchestrator(config, store) → startServer(ctx) → setServerUrl(url) → recover() · 끝낼 때 shutdown().
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type {
  AnswerApprovalReq,
  ApprovalPrompt,
  AnswerReq,
  Backend,
  BlockedCode,
  CliAccountCli,
  CliProvider,
  ContextCompaction,
  CreateMemberReq,
  EngineStatus,
  RuntimeInfo,
  CreateProjectReq,
  Decision,
  Delivery,
  Effort,
  Member,
  MemberKind,
  Message,
  OwnerRequest,
  OwnerRequestList,
  PatchProjectReq,
  Project,
  PatchMemberReq,
  SecretaryModeReq,
  SecretaryAiPick,
  SecretaryAiSwitchReq,
  UsageLimitWindow,
  SecretaryAiState,
  SecretaryModeResult,
  SecretaryModeSetting,
  ReviewReq,
  SendMessageReq,
  Settings,
  SettingsPatch,
  TidyResult,
  Todo,
  TodoOutcome,
  WebBrowserChoice,
  WebBrowserInfo,
  WorkItem,
} from "../shared/types.ts";
import { CLI_INFO, CLI_PROVIDERS, memberConfig, staffConfig } from "../shared/types.ts";
import type { Config } from "./config.ts";
import { briefly, type AgentToolDef, type AgentToolResult, type AskWaitResult, type OrchestratorApi } from "./orchestrator-api.ts";
import { josa, renderRole, type RoleVars } from "./roles.ts";
import { noteCommitRuleChange, noteOwnerAddressChange, noteOwnerMemoryChange, notePmRefusesPeers, noteRulesAfterCompact, noteSecretaryModeChange, noteStaleOwnerAddress, noteStaleOwnerMemory, noteReturnedMemory, dropMemoryNotice, projectRules, takeMemoryNotice, takeRuleNotice } from "./project-rules.ts";
import { coreAbsent, CoreError, coreRpc, type CoreHello, type CoreTerminal } from "./runner/core-client.ts";
import { CoreSupervisor } from "./core-supervisor.ts";
import type { DeliveryDispatch, InterruptReason, ReportReferences, LifecycleJournal } from "./service-contracts.ts";
import type { DeliveryRecoveryRequest, DeliveryRecoveryResult, MemberTools, MemberToolsReq, ProjectDeleteWorktrees, WorktreeArchiveResult, WorktreeOutputs, WorktreeListResult, WorktreeModeReq, WorktreeModeResult, WorktreeRecord } from "../shared/types.ts";
import type { DecisionReanswerReq } from "../shared/types.ts";
import type { AgentOperationContext, ManualInboxBatch, ManualInboxAckRequest, ManualInboxAckResult, FreshSessionRequest, MemberConfigWriteResult, OperationReceipt, RevisionPrecondition, SettingsWriteResult, TerminalControlRequestV2, TodoDoneRequest, TodoWriteResult } from "../shared/operations.ts";
import { coreContextMeasurement, observeCompactBoundary, type CompactBoundaryBaseline } from "./runner/core-context.ts";
import { readJsonlRange, parseCodexSessionMeta, jsonObject } from "./runner/delivery-evidence.ts";
import { defaultClaudeHome, findSessionFile, isMissingSessionError } from "./runner/session-files.ts";
import type { SessionLog } from "./runner/session-steps.ts";
import { CLI_NOT_INSTALLED, providerLaunch } from "./runner/providers.ts";
import { CoreRunner, codexBackgroundTerminals, ensureCoreServer, eofLogBaseline, type CoreCompactState, type CoreRunnerDeps, type CoreRunnerOptions } from "./runner/core.ts";
import { approvalSummary } from "./runner/core-approval.ts";
import { CLAUDE_BACKGROUND_REASON } from "./runner/claude-turn.ts";
import { ScreenPrompts } from "./screen-prompt.ts";
import { ToolPermissions, type GeminiEffectiveMode, type ToolPermissionPoll, type ToolPermissionRequest } from "./tool-permission.ts";
import { exactSource, knownWindow, measureContext, pctOfWindow, validWindow } from "./runner/context.ts";
import { mcpPluginIds } from "./claude-plugins.ts";
import { claudeSessionSettings } from "./claude-session-settings.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts, TerminalControlAction, TerminalControlResult, RunnerStartResult, RunnerTerminalIdentity, RunnerReattachResult, DeliveryBaseline, DeliveryRepair } from "./runner/types.ts";
import { reviewCode, type ReviewLine } from "./review-notes.ts";
import { quoteLine } from "./message-quote.ts";
import { ApiError, type AppliedConfig, type ExecutionJournal, type NewDelivery, type Store, type WorktreeRole } from "./store.ts";
import { clipUtf16, RESERVED_HANDLES } from "./text.ts";
import { BoardHygiene } from "./board-hygiene.ts";
import { IdleSleeper } from "./idle-sleep.ts";
import { gitBranch } from "./git-branch.ts";
import { TerminalControl } from "./terminal-control.ts";
import { OwnerFlows } from "./flows/owner.ts";
import { AdoptionFlow } from "./flows/adoption.ts";
import { earlierWorkReports, staysLead } from "./secretary-carry.ts";
import { isPm, PM_LABEL, pmLabelRef, PM_NOTIFY_SUPPLEMENT_SOURCE, pmNotifySupplementHead, secretarySupplementText, stripInternalIds, tellOwnerLine } from "./secretary.ts";
import { MemberFlows, type AskInput, type AssignInput, type AssignResult, type PostInput } from "./flows/member.ts";
import { assignItemNotes, assignItems, checkModes, type ItemArg, itemsForInstruction, planItems, progressAfterReturn, takeOpenItemsNotice, unansweredLine } from "./flows/checks.ts";
import { fillBlocks } from "./flows/request-blocks.ts";
import { noteOwnerAsked, noteTurnEnded, noteTurnStarted, requestHeld, RequestLines } from "./flows/request-tasks.ts";
import { UnblockWatch } from "./flows/request-unblock.ts";
import { asksWork, heldRunLine, heldWork } from "./flows/request-hold.ts";
import { checkAssignRequest, linkAssignment, recordSecretaryAnswer, SecretaryFlows, secretaryWords, trimHandledNews, type OwnerNotifyInput, type OwnerNotifyResult, type RequestAmendInput, type RequestCancelInput, type RequestCreateInput, type RequestHoldInput, type RequestHoldResult, type RequestResult, type SecretaryAnswerInput } from "./flows/secretary.ts";
import { clipLine, MEMBER_ALERT_REPEAT_MS, noteDigest, secretaryBook } from "./secretary-book.ts";
import { conductorHandoverText, gatherDeadline, isOwnerChat, newsHoldUntil, newsUntold, replyTarget, SECRETARY_ANSWER_SQL, SECRETARY_GEMINI_DEFAULT, secretaryAnswerText, secretaryCompactPct, secretaryNewsAnswerText } from "./secretary-conversation.ts";
import { aiBlocked } from "./ai-pick.ts";
import { LeadAi } from "./lead-ai.ts";
import { MODEL_REFUSED_NOTE, ModelRefusals } from "./model-refusal.ts";
import { modelRefused } from "./model-refused.ts";
import { pickSecretaryAi, secretaryDefaultModel } from "./secretary-ai.ts";
// 지시·보고·ask 의 입력 모양은 flows/member.ts 에 있다. 예전처럼 이 파일에서 가져가는 곳(agent-tools.ts·시험)을 위해 내보낸다.
export type { AskInput, AssignInput, AssignResult, PostInput } from "./flows/member.ts";
import { conductorHandle, conductorName, DEFAULT_NAMES, SECRETARY_NAMES } from "./text.ts";
import { mustRender, sinceParam, textLang, textRef, type ServerTextParam, type ServerTextRef } from "../shared/server-text.ts";
import { LOGIN_ERROR_QUIET_MS } from "./push/events.ts";
import { type BackupHealth, LOGIN_NAMES, SystemWatch } from "./system-watch.ts";
import { WorkFolders } from "./work-folders.ts";
import { lateReason, NEEDS_OVERDUE } from "./late-reason.ts";
import { BuildLane, installBuildLane } from "./build-lane.ts";
import { macJobOf, takeMacNotice } from "./mac-facts.ts";
import { OsMacMeter, type MacMeter } from "./mac-load.ts";
import { programRuns } from "./runs.ts";
import { DraftClear } from "./cards/draft-clear.ts";
import { geminiInjectDir } from "./runner/gemini-inject.ts";
import { ProvisionalFlows, type ProvisionalAction } from "./flows/provisional.ts";
import { provisionalBook } from "./provisional-book.ts";
import { Interjector, newInterjectCode } from "./interject.ts";
import { cliCommands, systemProcesses, type ProcessTable } from "./process-tree.ts";
import { asksToCommit, buildQueueOn, flowOn, flowRoles, projectFlows, V040_READY } from "./project-flow.ts";
import { talksAsSecretary, turnOnHqSecretary } from "./hq-secretary.ts";
import { Checkpoints, turnLabel } from "./checkpoints.ts";
import type { GithubConnectTimings } from "./github-connect.ts";
import { GitHubLink } from "./github-link.ts";
import { siteLoginCardHandler } from "./cards/site-login.ts";
import { OwnBrowser, type OwnBrowserOptions } from "./site-browser/browser.ts";
import { NO_BROWSER, type SiteBrowser } from "./site-login/port.ts";
import { AsideBrowser } from "./site-login/aside.ts";
import { browserName, ChosenBrowser, choiceKey, sameChoice, WEB_BROWSER_CHANGED } from "./site-login/chosen.ts";
import { AgentInstall } from "./site-browser/agent.ts";
import { homeIp, outside, proxyOn } from "./site-browser/guard.ts";
import { BrowserTeam } from "./site-browser/team.ts";
import { SiteLogins, siteLoginOff, type SiteLoginPort } from "./site-login/sessions.ts";
import { serverCards } from "./server-cards.ts";
import { ownerMessageSource } from "./schedule-consent.ts";
import { ScheduleRunner } from "./schedule-runs.ts";
import { openers, type Openers } from "./openers.ts";
import { findWaits } from "./wait-book.ts";
import { waits, type Waits } from "./waits.ts";
import { v040On } from "./project-flow.ts";
import { settleCutRun, type CutOutcome } from "./secretary-cut.ts";
import { SecretarySwitch, type SecretarySwitchAsk, type SwitchResult } from "./secretary-switch.ts";
import { autoSwitchOf, autoSwitchPatch } from "./secretary-auto-setting.ts";
import { codexServers } from "./codex-model.ts";
import { handoverTo } from "./secretary-handover.ts";
import { agyWindows } from "./secretary-auto-facts.ts";
import { SecretaryAiAuto } from "./secretary-auto-switch.ts";
import { readUsageLimits } from "./usage.ts";
import { countEmptyPromise } from "./empty-promises.ts";
import { remindForget } from "./forget-follow.ts";
import { notesOn } from "./project-notes.ts";
import { mayRecall } from "./recall-may.ts";
import { maySchedule, promisesOn, talkRoleOf, type ScheduleOfferArgs } from "./schedule-tool.ts";
import { chainDeliveryIds, executionAt, wakeTurnsRef } from "./turn-chain.ts";
import { memoriesFor, memoriesHash } from "./owner-memory-read.ts";
import { isMemoryNotice } from "./owner-memory-text.ts";
import { isStorageFull } from "./storage-errors.ts";
import { configRemotes, upstreamRefOf, workFolder, wtError, isInside as isInsidePath, LIVE_STATES as LIVE_WORKTREE_STATES, LOCK_WAIT, outPath as worktreeOutPath, realish as realOrSelfPath, WorktreeGit, writesAllowed as worktreeWritesAllowed } from "./worktrees.ts";
import { guardTexts, type GitGuardCtx } from "./git-guard.ts";
import { newWorktreeId, offReason, WorktreeFlows, type CreatedWorktree, type WorktreeDoctorFacts } from "./flows/worktree.ts";
import { giveWorkspace, pausedToAttach } from "./flows/worktree-attach.ts";
import { mergesWithoutAsking, undeliveredNote, worktreeRosterFields, type MergeAskInput, type TeamMergeInput } from "./flows/worktree-merge.ts";
import type { DiskFacts, LoginState } from "./doctor.ts";
import { probeDisk, probeLogin } from "./doctor.ts";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import { detailParam, exitActivity, exitDetail, lastErrorParam } from "./text-refs.ts";

// 전달 글(§4)은 delivery-text.ts 가 만든다. 예전처럼 이 파일에서 가져가는 곳(시험)을 위해 같은 이름으로 내보낸다.
import { isTidyNote, tidyNote, tidyNotices } from "./stale-notices.ts";
import { partialAnswerOf } from "./decision-items.ts";
import { bracketed, quotedInline, isResumeWork, RESUME_WORK, COMPACT_STOP_NOTICE, REQUEST_HEAD, formatAnswer, formatInstruction, formatProjectNow, formatReport, formatSystem, formatTodoUndone, formatUserMessage, guardLines, isCompactStopNotice, isTidy, normalizeSpace, quoteNeedsContext, sinceText, type QuoteSource, type VerifiedQuote } from "./delivery-text.ts";
import { ANSWER_PREFIX, NOT_AI_NOTICE } from "./secretary-ai-text.ts";
export { formatAnswer, formatInstruction, formatReport, formatSystem, formatTidy, formatTodoDone, formatTodoUndone, formatUserMessage, guardLines, normalizeSpace, quoteNeedsContext, TIDY_HEAD } from "./delivery-text.ts";
export type { QuoteSource, VerifiedQuote } from "./delivery-text.ts";

// ---- 공개 타입 ----
export interface AgentToolsImpl {
  /** host: 0.3.0 비서 모드의 PM 인지 가를 저장소를 가진 Orchestrator(없으면 PM 이 아닌 것으로 본다). */
  listAgentTools(member: Member, host?: { store?: unknown }): AgentToolDef[] | Promise<AgentToolDef[]>;
  handleAgentTool(orch: Orchestrator, member: Member, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AgentToolResult>;
}

export interface OrchestratorTimings extends RestartWakePacing {
  /** 0.3.1: 비서 대화의 모으기·꼬리 끊기·소식 턴 다시 묶기·준비 턴(없으면 SECRETARY_CHAT). */
  secretaryChat?: SecretaryChatTimings;
  inputBusyRetryMs: number;
  /** Maximum wait for one external pump operation, including its read guards. */
  pumpStageTimeoutMs: number;
  /** A pump still running after this long is reported once (diagnostics only). */
  stuckPumpMs: number;
  inputBusyLimitMs: number;
  retryMs: number;
  tickMs: number;
  compactTimeoutMs: number;
  /** 입력을 읽기 전에 오류로 끝난 턴을 다시 보내기까지(시도마다 곱한다). */
  turnErrorRetryMs: number;
  /** 직접 띄운 CLI: 도구 호출이 이만큼 없으면 일하는 중을 대기로, 안 보임으로 본다. */
  manualIdleMs: number;
  manualOfflineMs: number;
  /** 실행기가 켜졌는지 꺼졌는지 다시 보는 간격. 화면의 입력 허용이 이것을 따른다. */
  healthMs: number;
  /** 종료할 때 진행 중인 전달·세션 기동이 결과를 기록하기를 기다리는 상한. */
  shutdownDrainMs: number;
  /** 결과를 모르는 세션 기동을 '뜨지 않음'으로 닫기 전에 기다리는 시간. 기동 요청 제한(20초)과 단계 제한보다 길어야 한다. */
  startGraceMs: number;
  /** 화면 요청(bootstrap·readiness·보내기 전 확인)이 실행기 응답을 기다리는 상한. 넘으면 마지막으로 아는 상태로 답한다. */
  screenWaitMs: number;
  /** 띄운 뒤 이 시간 안에 끝난 세션은 '시작 직후 종료'로 센다. 3번 이어지면 quickExitRetryMs 동안 자동으로 다시 띄우지 않는다. */
  quickExitMs: number;
  quickExitRetryMs: number;
  /** 새 설정으로 다시 여는 데 실패한 꺼진 직원을 다시 열어 보기까지. 두 번째 실패부터는 5배. */
  configRetryMs: number;
  /** 0.5.0: 세션이 돌리는 명령이 있어 다시 열기를 미룬 뒤 다시 보기까지. */
  commandsHoldMs: number;
  /** 0.2.8: 로그인 뒤 멈춘 팀장을 그 자리에서 다시 열지 못했을 때 다시 해 보는 간격. 없으면 30초. */
  accountReopenRetryMs?: number;
  /** 0.5.0: 계정은 그대로인데 로그인 오류로 멈춘 팀장을 다시 열어 보는 간격들(그 수만큼만 해 본다). 기본 30분·1시간·2시간. */
  sameAccountRetryMs?: number[];
  /** 0.2.14: 저장 공간·엔진 고장 감시 간격(기본 1분). 0 이면 감시하지 않는다(시험). */
  systemWatchMs?: number;
  /** 디스크가 가득 차 적지 못한 턴 끝을 다시 처리하기까지. 없으면 5초. */
  storageRetryMs?: number;
  /** 0.2.12: 한도 카드의 이어가기가 바뀐 계정을 찾았을 때 다시 열기를 기다리는 가장 긴 시간. 없으면 ACCOUNT_RESUME_WAIT_MS. */
  accountResumeWaitMs?: number;
  /** 0.2.13: 턴 끝 측정 뒤 쉬는 때 압축을 판단하기까지(상태가 쉬는 중으로 바뀌기를 기다린다). 없으면 3초. */
  idleCompactDelayMs?: number;
  /** 0.2.12: 한도 카드의 이어가기가 지금 계정을 새로 읽기를 기다리는 가장 긴 시간. 없으면 ACCOUNT_REFRESH_WAIT_MS. */
  accountRefreshWaitMs?: number;
  /** 0.3.0(12-21 실측): 완료 보고 직후 부른 team_merge 가 그 작업본 팀장의 턴 끝을 기다리는 가장 긴 시간. 없으면 MERGE_TURN_WAIT_MS(12초). */
  mergeTurnWaitMs?: number;
  /** 0.3.4: 막힌 팀장의 확인 창을 다시 읽는 간격. 없으면 1.5초(server/screen-prompt.ts). */
  screenPromptSweepMs?: number;
  /** 0.3.0(12-21 실측): 폴더 신뢰 창을 처음 본 뒤 자동 답을 누르기까지 기다리는 시간. 없으면 AUTO_TRUST_SETTLE_MS(1초). */
  autoTrustSettleMs?: number;
  /** 0.3.0(12-21 실측): 자동 답을 누른 뒤 창이 닫히기를 기다리는 가장 긴 시간. 넘으면 답하지 못한 것으로 보고 대표에게 알린다. 없으면 AUTO_TRUST_VERIFY_MS(5초). */
  autoTrustVerifyMs?: number;
  /** 전송 호출이 끝난 뒤 이만큼 지나면 그 쓰기에서 더 올 것이 없다고 본다. 전송 제한(20초)보다 길어야 한다. */
  writeSettleMs: number;
  /** 실행 엔진(herdr-core)이 이만큼 이어서 답하지 않으면 화면에 '응답 없음'으로 알린다. */
  engineUnresponsiveMs: number;
  /**
   * 막힘이 이만큼 이어진 뒤에만 대표에게 알린다(Mac 알림). 명부의 막힘 표시와 승인 카드는 곧바로 보인다.
   * 깨운 직후 CLI 가 준비를 알리기 전의 몇 초가 막힘으로 스쳐, 승인 창이 없는데도 '승인 대기' 알림이 떴다(2026-11-12 실측).
   */
  blockedNoticeMs: number;
  /** 0.2.7 묶음 1(점검 D1-2·D3-2): 결재를 올리고 턴을 끝낸 팀장에게 급하지 않은 다른 일을 미루는 시간(기본 3분). */
  askHoldMs: number;
  /**
   * 0.2.7(D2-6): CLI 화면의 '응답 기다림(check your network)'이 이만큼 이어져야 인터넷 장애로 보고 대표에게 알린다.
   * 66초 늦은 응답 한 번에 '팀원이 멈췄습니다'가 갔고, 그 팀원은 곧 턴을 잘 마쳤다(11-16 01:52). 턴이 실제로 연결 오류로 끝나면 곧바로 알린다.
   */
  networkRetryNoticeMs: number;
}

const DEFAULT_TIMINGS: OrchestratorTimings = {
  inputBusyRetryMs: 5000,
  pumpStageTimeoutMs: 45_000,
  stuckPumpMs: 60_000,
  inputBusyLimitMs: 60_000,
  retryMs: 5000,
  tickMs: 30_000,
  compactTimeoutMs: 600_000,
  askHoldMs: 180_000,
  turnErrorRetryMs: 60_000,
  manualIdleMs: 5 * 60_000,
  manualOfflineMs: 30 * 60_000,
  healthMs: 5000,
  shutdownDrainMs: 5000,
  startGraceMs: 90_000,
  screenWaitMs: 1000,
  quickExitMs: 60_000,
  quickExitRetryMs: 10 * 60_000,
  configRetryMs: 60_000,
  commandsHoldMs: 60_000,
  writeSettleMs: 30_000,
  engineUnresponsiveMs: 60_000,
  blockedNoticeMs: 5000,
  networkRetryNoticeMs: 60_000,
  ...RESTART_WAKE_PACING,
};

/**
 * 대표가 프로젝트를 만들며 폴더를 신뢰한다고 답했을 때만 고르는 선택지. 실측한 창의 글자와 정확히 같아야 한다.
 * 'Yes, I trust this repository': Claude Code 2.1.353 이 작업본(git worktree) 안에서 띄우면 묻는 판(12-21 실측). 창 경로는 본 저장소 폴더다(core-approval.ts).
 */
/** 새 설정으로 다시 여는 쉬는 세션의 동시 수. */
const CONFIG_REOPEN_LIMIT = 2;
const TRUST_OPTION_LABELS = ["Yes, I trust this folder", "Yes, I trust this repository", "Trust and continue"];
/** 한 세션에서 폴더 신뢰 창에 자동으로 답해 보는 횟수의 상한. 넘으면 대표에게 맡긴다. */
const MAX_AUTO_TRUST_ATTEMPTS = 2;
/**
 * 12-21 실측(Claude Code 2.1.353, trust031): 막 그린 폴더 신뢰 창은 키를 버린다. 창이 보인 뒤 0.1초 안에 보낸 down·enter 는 먹히지 않았고
 * (선택이 '아니오'로 돌아가고 신뢰도 저장되지 않았다), 0.37초 뒤부터는 늘 먹었다. 처음 본 때부터 이만큼 지난 뒤에 누른다.
 */
const AUTO_TRUST_SETTLE_MS = 1000;
/** 자동 답을 누른 뒤 창이 닫히기를 기다리는 가장 긴 시간(관측 주기 1초의 몇 배). 넘으면 답하지 못한 것으로 보고 대표에게 알린다. */
const AUTO_TRUST_VERIFY_MS = 5000;

class MissingSessionError extends Error {
  constructor() { super("이어갈 세션 기록이 없습니다"); }
}

/** 설정·병렬 제어 오류의 제한된 재시도 상한. 업무 입력은 전달 복구만 재시도한다. */
const MAX_TURN_ERROR_ATTEMPTS = 3;

export interface OrchestratorDeps {
  apiRecovery?: Pick<ApiRecoveryOptions, "probe" | "now" | "urls" | "intervalMs">;
  config: Pick<Config, "home" | "rolesDir" | "port"> & Partial<Pick<Config, "claudeBin" | "codexBin" | "geminiBin" | "coreBin" | "coreSocket" | "claudeHome" | "codexHome" | "geminiHome">>;
  store: Store;
  runners: Map<Backend, Runner>;
  serverUrl?: string;
  agentTools?: AgentToolsImpl;
  timings?: Partial<OrchestratorTimings>;
  /** 맥 알림. 시험에서는 넣지 않으면 아무것도 안 한다. */
  notifier?: (title: string, body: string) => void;
  deliveryRecovery?: DeliveryRecovery;
  /** 주입한 CoreRunner와 같은 기록 루트. 시험은 임시 경로만 사용한다. Gemini(Antigravity CLI)의 기록은 여기서 읽지 않아 칸이 없다. */
  providerHomes?: { claudeHome: string; codexHome: string };
  /**
   * Gemini 모델 목록 캐시(<home>/cache/gemini-models.json)를 뒤에서 갱신한다(`agy models`). 넣지 않으면 갱신하지 않는다:
   * 운영 조립(createOrchestrator)만 만들고, 시험은 가짜 실행을 넣은 것을 넘긴다(실제 agy 를 띄우지 않는다).
   */
  geminiModels?: GeminiModelsRefresher | null;
  /**
   * Gemini 팀장이 사용 한도로 멈췄을 때 초기화 시각·한도 묶음을 읽는 `agy -p /usage --output-format json`(턴을 열지 않는다). 넣지 않으면 띄우지 않는다:
   * 운영 조립(createOrchestrator)만 만들고, 시험은 가짜 실행을 넣은 것을 넘긴다. 없으면 상태줄 기록의 한도 묶음만 본다.
   */
  geminiQuota?: GeminiQuotaReader | null;
  /** 0.3.0 팀장별 작업본: git 실행기(시험은 느린 명령을 흉내 낸 것을 넘긴다). 없으면 서버 PATH 의 git. */
  worktreeGit?: WorktreeGit;
  /** 0.4.0: 이 Mac 에 그 CLI 의 로그인 기록이 있는가. 운영 조립(createOrchestrator)만 넣는다(시험이 실제 로그인 기록을 읽지 않게). 없으면 싣지 않는다. */
  loginState?: ((provider: CliProvider) => LoginState) | null;
  /** 0.3.0: 저장 공간 읽기(작업본 15GiB 하한). 없으면 doctor.probeDisk. 시험은 넉넉한 값을 넘긴다. */
  disk?: (path: string) => DiskFacts | null;
  /** 0.5.0: 다시 열기 전에 세션이 돌리는 명령을 보는 곳. 운영 조립(createOrchestrator)만 넣는다. 없으면 보지 않는다. */
  processes?: Pick<ProcessTable, "list">;
  /** 0.5.0: 이 Mac 의 크기와 여유(mac-load.ts). 시험이 정해 준다. */
  macMeter?: MacMeter;
  /** 0.3.0: 작업본 쓰기 허용 판정에 쓰는 환경(IAMCEO_WORKTREE_WRITES). 없으면 process.env. */
  worktreeEnv?: NodeJS.ProcessEnv;
  /** 0.4.0(S7): gh 와, GitHub 와 이야기하는 git 의 환경(기본 worktreeEnv). 시험이 가짜 gh 를 PATH 에 둔다. */
  githubEnv?: NodeJS.ProcessEnv;
  /** 0.5.0: GitHub 연결의 시간(시험만). */
  githubLogin?: GithubConnectTimings;
  /**
   * 0.4.0: 사이트 로그인이 부르는 브라우저. 넣지 않으면 기능이 꺼져 있다: 운영 조립(createOrchestrator)만 진짜(site-browser/browser.ts)를 넘기고, 시험은 가짜를 넘긴다.
   */
  siteLogin?: { browser: SiteBrowser; /** 0.5.0: 대표가 골랐을 때만 쓰는 Aside. 시험은 가짜만 넣는다. */ aside?: SiteBrowser; /** 0.5.0: AI 팀의 browser 도구가 쓰는 agent-browser. */ agent?: AgentInstall } & Pick<SiteLoginPort, "allowLocal" | "timings" | "now"> | null;
  /** 0.4.0: 모든 프로젝트가 비서와 일하는가. 넣지 않으면 secretary-adopt.ts 의 SECRETARY_ALWAYS 다. 시험만 넣는다. */
  secretaryAlways?: boolean;
}

export interface NewMemberInput {
  cli?: CliProvider;
  modelOverride?: string | null;
  name: string;
  role?: string;
  handle?: string;
  cwd?: string;
  kind?: Exclude<MemberKind, "root">;
  firstInstruction?: string;
  userQuote?: string;
  parallel?: boolean;
  /**
   * 0.3.0 팀장별 작업본(W4): 켜진 프로젝트의 worker 는 생략하면 own(자기 작업본). shared 는 프로젝트 폴더를 같이 쓴다(코드가 아닌 일).
   * 꺼진 프로젝트에서는 보지 않는다(지금 그대로).
   */
  workspace?: "own" | "shared";
  /**
   * 0.3.1(T06): 비서 모드의 PM 이 team_add 의 첫 지시로 처리할 비서 요청. 주지 않아도 그 턴(PM 의 끝나지 않은 실행)에 실린 요청에 잇는다
   * (team_assign 과 같다, flows/secretary.ts linkAssignment). 모드가 꺼졌거나 PM 이 아니면 잇지 않는다.
   */
  requestId?: string | null;
  /** 0.3.5: 첫 지시가 맡는 항목(team_assign 의 items 와 같다). */
  items?: readonly ItemArg[];
}

/** addMember 의 결과. repeated: 같은 턴에 같은 이름으로 이미 띄운 팀장을 돌려줬다(W4). worktree: 그 팀장의 작업본(만들었을 때만). */
export interface AddMemberResult { member: Member; assigned: AssignResult | null; repeated?: boolean; worktree?: CreatedWorktree; /** 0.4.0: 작업본을 주지 못해 프로젝트 폴더에서 일하는 까닭. */ worktreeOff?: ServerTextParam }

export interface RosterEntry {
  handle: string;
  name: string;
  role: string;
  kind: MemberKind;
  status: Member["status"];
  now: string;
  next: string;
  queued: number;
  openDecisions: number;
  contextPct: number | null;
  subagents: number;
  parallel: boolean;
  updatedAt: string;
  /** 세션이 써야 할 값(직원별 지정 > 직급 기본). null 은 CLI 기본. */
  model: string | null;
  effort: Effort | null;
  /** 서브에이전트에 쓰는 값. */
  subagentModel: string | null;
  subagentEffort: Effort | null;
  /** 0.2.13: 팀장이 일하는 폴더. 프로젝트 폴더와 다를 때만 싣는다(같으면 빼서 토큰을 아낀다). */
  cwd?: string;
  /** 0.2.13: 그 폴더가 git 작업본이면 지금 브랜치(떼어진 HEAD 면 짧은 SHA). 아니거나 읽지 못하면 없다(server/git-branch.ts). */
  branch?: string;
  /**
   * 0.3.0 팀장별 작업본(W10): 작업본 팀장에게만 싣는다(공용 팀장·총괄·비서·꺼진 프로젝트에는 칸이 없다). 마지막으로 잰 값만 읽는다(git 을 부르지 않는다).
   * mergeWaiting: 앞선 커밋이 있고 그 뒤 반영되지 않았다(team_merge 를 기다린다).
   */
  workspace?: "own";
  ahead?: number | null;
  dirty?: number | null;
  mergeWaiting?: boolean;
  /** 0.5.0: 이 팀장의 무거운 일(차례를 기다리거나 도는 것) 한 줄. 턴이 끝나 쉬는 것처럼 보여도 일이 남은 것을 안다. */
  mac?: string;
  /** 0.5.1: 적어 둔 기다림과 이어서 할 지시(waits.ts). 없으면 칸이 없다. */
  waiting?: string;
}

/** 0.2.14: 대표와 말하는 쪽(총괄·본사 AI). 동시 실행 상한에 걸지도 세지도 않는다. 0.3.0: 비서도 같다(상한이 다 차도 대표 글이 바로 들어간다). */
/** 세션을 띄우지 못한 까닭을 문장 뒤에 붙인다. CLI 를 찾지 못한 것이면 무엇을 할지 적은 고정 문장만 싣고 reason 으로 가른다(영어 화면이 그 코드의 영어 문장으로 바꾼다). */
function launchFailure(status: number, code: ErrorCode, prefix: string, error: unknown): ApiError {
  const reason = error instanceof CoreError ? error.reason : undefined, message = (error as Error).message;
  return reason && (reason === "launch_cwd_missing" || reason === "ai_not_installed" || (Object.values(CLI_NOT_INSTALLED) as ErrorCode[]).includes(reason)) ? new ApiError(status, message, code, reason) : new ApiError(status, `${prefix}: ${message}`, code);
}
function isLeadKind(kind: Member["kind"]): boolean { return kind === "conductor" || kind === "root" || kind === "secretary"; }
/** 0.5.0: 같은 CLI 의 로그인 알림을 다시 내지 않는 시간. */
const LOGIN_NOTICE_QUIET_MS = 30 * 60_000;
/** 0.2.14: 시작 지연(start_not_ready)으로 스스로 다시 여는 것은 한 팀장에 이 시간 안에 한 번. */
const START_RETRY_WINDOW_MS = 30 * 60_000;
/** 재실측 문제 9: PM ↔ 총괄 지침 바꾸기가 '지금 끝낼 수 없음'으로 거절될 때 다시 해 보는 횟수(간격 timings.retryMs). 넘으면 예전처럼 설정을 보류한다. */
const ROLE_SWITCH_RETRIES = 12;
interface Turn {
  kind: "work" | "compact" | "control";
  boardReview?: { requestedRevision: number; reviewedRevision: number | null };
  text: string;
  interrupted: boolean;
  /** 이 턴으로 나간 전달. 수신 여부는 별도 복구 증거로만 판단한다. */
  deliveries?: Delivery[];
  /** 같은 턴에 ask를 이미 올렸으면 보고에서 다시 카드를 요구하지 않는다. */
  askedDecisionIds?: Set<string>;
  /** 0.3.0(W4): 켜진 프로젝트에서 이 턴에 team_add 로 띄운 이름(공백 정리) → 그 결과. 같은 턴의 되풀이는 새로 만들지 않는다. */
  added?: Map<string, Promise<AddMemberResult>>;
  /** 0.3.1: 이 턴의 봉투를 넣기 시작한 때(ISO). 턴 끝 글(실행을 닫은 뒤)이 이 턴에 만든 요청을 잇는 기준이다. */
  startedAt?: string;
  /** 0.3.1(C2·C3): 비서 모드 비서의 턴 상태(메모리). */
  secretary?: SecretaryTurnState;
  /** 0.5.0: 이 턴에 IAMCEO 도구를 불렀다. */
  tooled?: boolean;
}
/** 3차 실측 N2·N3·N12: PM 에게 간 비서 요청 전달의 머리(delivery-text.ts formatRequest·formatRequestAmend)에서 요청 id 를 읽는다. */
const REQUEST_DELIVERY_HEAD = /^\[비서 요청(?: 덧붙임)? #(rq_[A-Za-z0-9]+)/;
/** 3차 실측 N3: 취소 멈춤을 미룬 까닭이 이것이면(턴이 막 시작되는 중) 그 팀원의 턴이 시작될 때 한 번 더 멈춘다. */
const CANCEL_STOP_RETRY_BLOCKERS: ReadonlySet<UrgentWaitReason> = new Set(["receipt_check", "no_turn", "busy_unconfirmed", "session_busy"]);
/** 3차 실측 N3: 취소 멈춤을 다시 해 볼 수 있는 시간(취소한 때부터). 그 뒤에는 취소 알림이 턴 끝에 맨 먼저 들어가는 예전 길이다. */
const CANCEL_STOP_RETRY_MS = 60_000;
/** 0.3.5: 넣지 않고 거둔 지난 알림의 전달 기록에 남기는 까닭. */
const STALE_REASONS = { superseded: "같은 알림의 새 글로 대신했습니다", closed: "그 할 일이 닫혀 보내지 않았습니다", old: "오래 기다린 지난 소식이라 보내지 않았습니다" } as const;
interface Runtime {
  /** 화면 추정은 토큰이 달라진 다음 읽기와 맞아야 저장한다. */
  contextCandidate: { sessionId: string | null; window: number; tokens: number } | null;
  turn: Turn | null;
  pumping: Promise<void> | null;
  /** Where the current pump is waiting and since when (diagnostics only; never used to send or interrupt). */
  pumpStage: string | null;
  pumpSince: number | null;
  pumpReported: boolean;
  again: boolean;
  posted: boolean;
  /** 비서가 마지막으로 끝낸 턴의 끝 글(sameFinal). 다시 뜬 뒤 아직 끝낸 턴이 없으면 없다. */
  lastFinal?: string; lastFinalAt?: number;
  delegated: boolean;
  direct: boolean;
  /** 방금 압축했거나 압축이 실패했다. 다음 턴이 끝나 새 usage 를 받기 전까지 다시 압축하지 않는다. */
  skipCompact: boolean;
  compactRequest: string | null;
  compactTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  inputBusySince: number | null;
  /** 준비 보고(idle)를 기다리기 시작한 때. */
  readySince: number | null;
  /** 0.2.7(D2-7): 쉬는 중인데 화면에서 입력칸을 못 알아봐 기다리기 시작한 때. */
  composerWaitSince: number | null;
  /** 압축을 넣으려다 입력칸·창 때문에 미루기 시작한 시각. 오래 이어지면 압축을 접고 전달을 먼저 보낸다. */
  compactBusySince: number | null;
  wantParallel: boolean | null;
  /** 세션을 띄우는 중. 끝날 때까지 전달하지 않는다(둘이 함께 띄우면 칸이 둘 생기고 순서가 뒤집힌다). */
  starting: Promise<void> | null;
  reopening: Promise<Member | null> | null;
  /** 닫는 중. 틱이 대기열을 보고 세션을 다시 열면 명부 밖 칸이 남는다. */
  closing: boolean;
  /** 병렬 설정을 다시 시도한 횟수. 끝내 안 되면 총괄에게 알리고 일을 내보낸다. */
  parallelFails: number;
  /** 이 시각까지는 전달하지 않는다(입력을 못 읽고 끝난 턴을 곧바로 되풀이하지 않게). */
  holdUntil: number;
  /** 새 설정으로 다시 열기를 포기한 설정. 설정이 또 바뀌면 다시 시도한다. */
  configGaveUp: string | null;
  /** 0.5.0: 세션이 돌리는 명령이 있어 이 시각까지 다시 열기를 미룬다(전달은 받는다). */
  commandsHeldUntil?: number;
  /**
   * 0.2.14: 계정이 바뀌어 지금 다시 열려던 팀장(한도·로그인 오류로 멈춤)이 일하는 중(뒤 작업 포함)이라 그 자리의 재시도로 열지 못했다.
   * 쉬는 중이 되면(onStatus idle) 한 번 더 연다(reopenForAccount 가 아직 그 까닭이 남았는지 다시 본다). 메모리에만 있다.
   */
  accountReopenWanted?: AccountReopen | null;
  /**
   * Gemini(Antigravity CLI): 권한 auto 로 띄운 실행이 auto 로 뜨지 않았다(상태줄의 cycle_mode 가 default). 다음 띄우기부터 auto 를 대신하는 모드
   * (accept-edits + 터미널 샌드박스, gemini-inject.ts)로 띄운다. 메모리에만 있다: 서버를 다시 켜면 auto 를 다시 해 본다.
   */
  geminiAutoFallback?: boolean;
  /** 서버가 이 직원의 CLI 를 새로 띄운 시각. 곧바로 끝나는 세션을 세는 데만 쓴다. */
  launchedAt: number | null;
  /** 띄우자마자 끝난 횟수(연속)와 마지막 시각. 턴이 한 번이라도 끝나거나 대표가 직접 깨우면 0 으로 돌아간다. */
  quickExits: number;
  quickExitAt: number;
  quickExitNotified: boolean;
  /**
   * 0.2.7 묶음 1(점검 D1-2·D3-2): 방금 끝난 턴에서 올린 결재(ids)가 열려 있는 동안 until 까지 급하지 않은 다른 일을 미룬다.
   * 메모리에만 있다(재시작하면 평소대로 보낸다). timer 는 미룬 일을 until 에 다시 미는 것.
   */
  askHold: { ids: string[]; until: number; timer: ReturnType<typeof setTimeout> | null; requests?: string[] | null } | null;
  /**
   * Gemini(Antigravity CLI): 지금 터미널을 `--conversation <sessionId>` 로 이어 띄웠고, 그 뒤 첫 턴이 아직 끝나지 않았다. runIds 는 그 이어 열기를
   * 믿고 '끊긴 곳부터 이어서'로 처리한 실행들(재시작 이어가기)이다. agy 는 그 대화를 열지 못하면 오류 없이 새 대화를 열고, 서버는 첫 글이
   * 들어간 뒤에야 바뀐 id 로 그것을 안다(onGeminiConversationReplaced). 첫 턴이 같은 id 로 끝나면 이어 열린 것이라 지운다: 그 뒤에 대화가
   * 바뀌는 것은 대표가 터미널에서 새 대화를 연 것이다. 메모리에만 있다: 그 사이 서버가 다시 뜨면 활동 한 줄만 남는다.
   */
  resumedConversation: { sessionId: string; runIds: string[] } | null;
  /**
   * 재실측 문제 14: 방금 띄운 Gemini 비서(모드 켬·모델 바꿈·다시 켬)에 준비 턴을 넣을 차례. 띄울 때(applyStarted) 기다리는 깨우는 글이 없으면 세우고,
   * 다음 펌프가 준비 턴 글을 줄 세우며 내린다(띄울 때마다 한 번). 메모리에만 있다.
   */
  secretaryPrepDue?: boolean;
  /** 재실측 문제 9: PM ↔ 총괄 지침 바꾸기를 '지금 끝낼 수 없음'으로 거절당해 다시 해 본 횟수(ROLE_SWITCH_RETRIES 까지). 적용되면 0. */
  roleSwitchRetries?: number;
  /**
   * 0.3.0(W6): 작업본을 확인·다시 만든 뒤 CLI 를 띄우는 중(startManaged 의 finally 에서 내린다). 정리(W12)는 이 값이 참이면 건너뛰고,
   * 펌프는 턴을 시작하지 않는다(②). 작업본 기록이 없는 팀장에게는 늘 거짓이다.
   */
  worktreeHold?: boolean;
  /** 0.4.0(S1): 띄우는 중인 세션의 중간 전달 코드. 뜬 것이 확인되면 적용 기록(AppliedConfig.interject)으로 옮긴다. */
  interjectLaunch?: string | null;
  /** 0.4.0: 띄우는 중인 세션의 지침에 든 대표를 부르는 이름. 뜬 것이 확인되면 적용 기록(AppliedConfig.ownerAddress)으로 옮긴다. */
  addressLaunch?: string | null;
  /** 0.4.0: 띄우는 중인 세션의 지침에 든 대표에 대한 기억의 지문. 뜬 것이 확인되면 AppliedConfig.ownerMemory 로 옮긴다. */
  memoryLaunch?: string | null;
  /** 0.3.0(W9): 펌프가 이 작업본 팀장의 턴을 열 때 읽기 시작한 본판 status(경로 → 상태 글자). 그 턴의 끝에서 견준다. 메모리에만 있다. */
  worktreeTurn?: WorktreeTurnStart | null;
  /** 0.3.0(W9): 마지막으로 알린 진행 중 표시·브랜치(같은 상태로 되풀이해 알리지 않는다). */
  worktreeNoted?: { op?: string; branch?: string };
}

/** 0.3.0(W9): 작업본 팀장 턴의 시작. base 는 그때 읽기 시작한 본판 status(상한 3초, 못 읽으면 null). */
interface WorktreeTurnStart { turn: Turn; startedAt: number; base: Promise<Map<string, string> | null> }
/** 0.3.0(W9): 미뤄 둔 맞추기(ff_pending)를 턴 끝에서 할 때 프로젝트 잠금을 기다리는 시간. 못 잡으면 다음 턴 끝에 한다. */
const WORKTREE_FF_LOCK_WAIT_MS = 2_000;
/** 0.3.0: 종료 때 작업본 잠금 안의 일(반영·지우기)을 기다리는 상한. 서비스 감독자(bin/iamceo.ts serviceRun)가 15초 뒤 SIGKILL 하므로 그보다 짧다. */
const WORKTREE_SHUTDOWN_WAIT_MS = 10_000;
/** 0.3.0(W9): 총괄에게 알린 본판 변경(경로·상태 글자)을 프로젝트마다 기억하는 수. */
const BASE_WRITES_NOTED_MAX = 500;

/**
 * 0.2.7 묶음 1: 결재 답을 기다리는 동안에도 미루지 않는 대표 쪽 전달.
 * 0.3.0: 비서가 PM 에게 넘긴 대표 요청(request)도 대표의 일이다(결재 직후 3분 미루기에서 뺀다). 모드가 꺼진 프로젝트에는 이 종류가 없다.
 */
const OWNER_DELIVERY_KINDS: ReadonlySet<string> = new Set(["user_message", "answer", "todo_done", "request"]);
/** 0.2.7 묶음 1(점검 D5-1): 하던 턴을 멈추게 할 수 있는 대표 원문의 나이. 그보다 오래된 대표 글을 인용한 급한 지시는 턴이 끝나길 기다린다. */
export const URGENT_QUOTE_FRESH_MS = 30 * 60_000;
/** 0.2.7 묶음 1(점검 D1-3): 지연 알림에서 '정상 대기'로 보는 펌프 판정(그 팀장의 CLI 가 일하는 중으로 관측됨). */
const WORKING_VERDICTS: ReadonlySet<string> = new Set(["busy", "sent", "pending_run", "manual_busy"]);
/** 0.2.7 묶음 1: 진짜 막힘으로 알리기 전에 그 판정이 이어져야 하는 시간(턴이 막 끝나 수신을 확인하는 몇 초 같은 것은 막힘이 아니다). */
const DELAY_BLOCK_SETTLE_MS = 120_000;
/** 0.2.7 배포 전 확인 검토: 멈춤 키 뒤 Codex 화면이 '턴은 멈췄고 백그라운드 터미널만 남음'을 보이는지 읽는 횟수(0.4초 간격). */
const BACKGROUND_STOP_READS = 5;

/**
 * 0.2.7 묶음 1: 급한 지시로 하던 턴을 멈추지 못하고 기다리는 까닭(총괄 도구 응답에 그대로 싣는다).
 * 검토 뒤 더함: weak_quote(버튼 글·짧은 글 등 대표가 이 일로 쓴 문장이 아님), other_target(다른 팀장에게 쓴 대표 글), quote_used(그 대표 글로 이 팀장의 턴을
 * 이미 한 번 멈춤), no_turn(서버가 넣은 일하는 턴이 없는데 CLI 가 바쁨: 백그라운드 프로그램 등), busy_unconfirmed(일한다는데 CLI 는 쉬는 중으로 관측).
 */
export type UrgentWaitReason = "no_owner_quote" | "weak_quote" | "other_target" | "stale_quote" | "quote_used" | "approval" | "usage_limit" | "outage" | "compacting" | "manual_control" | "session_busy" | "receipt_check" | "not_managed" | "no_turn" | "busy_unconfirmed" | "interrupt_failed";
/**
 * 0.2.7 묶음 1: 급한 지시를 일하는 중인 팀장에게 줄 때 서버가 한 일. interrupted: '하던 턴 멈추고 넣기'(멈춘 것까지 확인).
 * unconfirmed(검토 뒤 더함): 멈춤 키는 보냈지만 core 가 3초 안에 멈춘 것을 확인하지 못했다(still_working·결과 모름). 뒤늦게 멈출 수 있어 멈춘 턴으로 다룬다.
 */
export type UrgentOutcome = { outcome: "interrupted" } | { outcome: "unconfirmed"; busySince: string | null } | { outcome: "waiting"; reason: UrgentWaitReason; busySince: string | null }
  /**
   * 0.2.7 배포 전 확인(real-cli P1): 멈춤 키로 Codex 의 턴은 멈췄지만 하던 셸 명령이 백그라운드 터미널(terminals 개)로 계속 돈다. 그 명령이 끝나거나
   * 터미널에서 /stop 으로 닫아야 급한 지시가 들어간다. IAMCEO 는 그 명령을 끄지 않는다(대표가 일부러 띄운 프로그램일 수 있다).
   */
  | { outcome: "background"; terminals: number };
/** 0.2.7 배포 전 확인: '하던 턴 멈추고 넣기'의 결과. no_turn 은 멈출 턴이 없었다(쉬는 CLI, 키를 보내지 않았다). */
export type UrgentStop = "interrupted" | "unconfirmed" | "no_turn" | false | { background: number };
/** 0.2.7 묶음 1 검토: 대표 글 하나로 한 팀장의 턴은 한 번만 멈춘다. 그 표식(활동 줄의 사건 키, DB 라 재시작해도 남는다). */
const urgentStopKey = (memberId: string, sourceId: string) => `urgent-stop:${memberId}:${sourceId}`;
/**
 * 0.2.7 묶음 1 검토(점검 D1-3): 30분 지연 알림에서 '막힘'으로 알리지 않는 대기. 대표가 이미 그 까닭의 알림을 받았거나(사용 한도 카드·인터넷 장애 글·승인 창 푸시)
 * 대표가 할 일이 없는 대기(동시에 일하는 팀장 수 상한, 대표가 보관한 프로젝트)다. 이것까지 막힘으로 알리면 한도 한 번에 전달 수만큼 막힘 푸시가 갔다.
 */
const OWNER_SIGNALED_WAITS: ReadonlySet<string> = new Set(["usage_limit", "api_outage", "approval", "run_limit", "archived"]);
/**
 * 0.2.7 묶음 1 검토(점검 D1-3): '하던 일을 마치는 중'이라는 알림급 대기는 진전이 있는 실행 뒤일 때만이다. 그 실행이 이만큼 진전(도구 사용·작업 상태 사건)
 * 없이 이어지면 정상 대기로 보지 않고 막힘으로 알린다. 알림일 뿐 턴을 끝내거나 입력·중단하지 않는다.
 */
const DELAY_SILENT_RUN_MS = 30 * 60_000;


/** 턴 오류·전달 오류가 이어질 때 ref 없는 전달(보고·지시·완료)을 다시 보내는 간격의 배수. 잃지 않되 사용량을 태우지 않게 멀리 둔다. */
const HELD_RETRY_FACTOR = 5;

/** Domain references also include orphan answers and todo correction notices. */
class OrchestratorDeliveryRecovery extends DeliveryRecovery {
  constructor(private readonly sourceStore: Store, runner: (member: Member) => RecoveryRunner | null, writerDone?: (dispatch: DeliveryDispatch) => boolean, admit?: (memberId: string) => boolean, writing?: (dispatch: DeliveryDispatch) => boolean,
    hookReceived?: (dispatch: DeliveryDispatch, deliveries: Delivery[]) => void, lateReceived?: (delivery: Delivery) => void) {
    super({ store: sourceStore, runner, writerDone, admit, writing, hookReceived, lateReceived, legacyMessageText: message => {
      const file = message.contextFileId ? sourceStore.getFile(message.contextFileId) : null;
      const context = file && file.projectId === message.projectId
        ? `\n[시스템 자료 맥락 · 대표 원문 아님]\n대표가 보던 자료: ${file.title.replace(/[\r\n]+/g, " ")} (${file.id})` : "";
      return formatUserMessage(message.body, message.attachments, message.id, false, sourceStore.secretaryModeOn(message.projectId)) + quoteLine(sourceStore, message) + context + reviewCode(sourceStore.db, message.id);
    } });
  }
  override sourceRevision(delivery: Delivery): string | null {
    const revision = super.sourceRevision(delivery);
    if (revision !== null) return revision;
    if (delivery.refType === "decision" && delivery.refId) {
      const decision = this.sourceStore.getDecision(delivery.refId);
      if (decision && decision.projectId === delivery.projectId && ["answered", "delivered"].includes(decision.status) &&
        (!decision.memberId || !this.sourceStore.getMember(decision.memberId)) && this.sourceStore.getConductor(delivery.projectId)?.id === delivery.memberId) {
        return createHash("sha256").update(JSON.stringify({ decision, memberId: delivery.memberId })).digest("hex");
      }
    }
    if (delivery.refType === "todo" && delivery.refId) {
      const todo = this.sourceStore.getTodo(delivery.refId);
      if (todo && todo.projectId === delivery.projectId && (delivery.kind === "system" || delivery.text === formatTodoUndone(todo))) {
        return createHash("sha256").update(JSON.stringify({ todo, revision: this.sourceStore.todoRevision(todo.id), text: delivery.text, memberId: delivery.memberId })).digest("hex");
      }
    }
    return null;
  }
}

/** 재시작으로 터미널을 잃은 종료를 표식의 사유로. 엔진이 그 터미널을 모른다(not_found)는 것도 엔진이 다시 시작된 것이다. CLI 가 스스로 끝났으면 null. */
function restartLossOf(reason: string | null | undefined, exitCode: number | null | undefined): RestartWake["reason"] | null {
  if (reason === "holder_lost" || reason === "stopped_by_restart") return reason;
  return reason === "not_found" && (exitCode === null || exitCode === undefined) ? "terminal_absent" : null;
}
/** 두 팀장 목록이 순서와 상관없이 같은가(사용 한도 카드의 답에 앱이 본 팀장을 실어 보냈을 때). */
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a), right = new Set(b);
  return left.size === right.size && [...left].every(id => right.has(id));
}

/** Runner의 외부 입력 baseline/cursor도 기존 세대별 문맥 행에 함께 저장한다. */
export function coreCompactStore(store: Store): NonNullable<CoreRunnerDeps["compactStore"]> {
  return {
    load(memberId) {
      const state = store.ensureContextState(memberId);
      const saved = state?.baseline?.coreCompact as CoreCompactState | undefined;
      if (!saved) {
        if (state.compaction && ["sending", "running", "uncertain"].includes(state.compaction.phase)) throw new ApiError(409, "미확정 압축의 baseline이 없어 자동 입력을 보류합니다", "compact_baseline_missing");
        return null;
      }
      if (!saved.baseline || !["sending", "running", "uncertain", "succeeded", "failed"].includes(saved.phase)) throw new ApiError(409, "압축 기록이 손상되어 자동 입력을 보류합니다", "compact_record_corrupt");
      if (saved.baseline.generation !== state.generation) return null;
      if (["sending", "running"].includes(saved.phase)) {
        const uncertain: CoreCompactState = { ...saved, phase: "uncertain" };
        store.saveContextState({ ...state, baseline: { ...state.baseline, coreCompact: uncertain },
          compaction: state.compaction ? { ...state.compaction, phase: "uncertain", reason: "send_uncertain" } : null });
        return uncertain;
      }
      return saved;
    },
    save(memberId, compact) {
      const state = store.ensureContextState(memberId);
      const member = store.requireMember(memberId);
      if (state.generation !== compact.baseline.generation || member.sessionId !== compact.baseline.sessionId || member.paneId !== compact.baseline.terminalId) throw new ApiError(409, "문맥 세대나 세션이 변경되었습니다", "context_generation_changed");
      const before = state.compaction;
      if (before && before.id !== compact.id && (compact.phase !== "sending" || !["queued", "succeeded", "failed"].includes(before.phase))) throw new ApiError(409, "다른 압축 작업의 결과입니다", "compact_result_mismatch");
      if (before?.id === compact.id && ["succeeded", "failed"].includes(before.phase) && compact.phase !== before.phase) return;
      const at = new Date().toISOString();
      // real-cli-2 검토 지적 1: 압축 중단의 한 줄(compactStopNotice)은 '실행기가 CLI 에 실제로 넣은 마지막 압축'이 그 끊긴 압축일 때만 맞다.
      // 다른 압축이 넣은 것으로 확인되면(영수증 = running) 그 압축의 기록이 caveat 뒤에 붙으므로 표시를 버린다. 예약만 되거나(queued) 넣기 전에
      // 실패한(입력칸 글 등) 새 압축은 CLI 에 닿지 않았으니 표시를 남긴다.
      const { compactStopNotice: stopNote, ...kept } = state.baseline ?? {};
      const stale = compact.phase === "running" && !!stopNote && (stopNote as { compactionId?: string }).compactionId !== compact.id;
      store.saveContextState({ ...state,
        measurement: compact.phase === "sending" || compact.phase === "succeeded" ? null : state.measurement,
        baseline: { ...(stale ? kept : state.baseline), coreCompact: compact },
        compaction: { id: compact.id, trigger: before?.trigger ?? "manual", phase: compact.phase,
          // 실행기가 넣은 것을 확인한 뒤의 '결과 모름'은 완료 미확인(completion_timeout)이다. 그 밖의 uncertain 은 예전처럼 넣기 불확실이다.
          // 압축할 것이 없다고 CLI 가 끝낸 압축(실행기 까닭 nothing_to_compact)은 그 까닭 그대로 싣는다(앱이 '터미널을 확인하세요' 줄 대신 아무 줄도 보이지 않는다).
          reason: compact.phase === "uncertain" ? (compact.reason === "completion_timeout" ? "completion_timeout" : "send_uncertain")
            : compact.phase === "failed" ? (compact.reason === "nothing_to_compact" ? "nothing_to_compact" : "provider_error") : null,
          requestedAt: before?.requestedAt ?? at, startedAt: new Date(compact.startedAt).toISOString(),
          finishedAt: ["succeeded", "failed"].includes(compact.phase) ? at : null },
      }, compact.phase === "sending" || compact.phase === "succeeded" ? { contextPct: null } : {});
    },
  };
}

/**
 * 시험이 운영과 같은 배선(복구 저장소·압축 저장소·복구 쓰기·쓰기 종료 판정)으로 core 실행기를 붙일 때만 넘기는 덮어쓰기.
 * 운영(bin/iamceo.ts)은 넘기지 않는다. 배선 자체는 바꿀 수 없고, 경로·간격·알림처럼 시험 환경에 따라 달라지는 값만 받는다.
 */
export interface AssemblyOverrides {
  /** CoreRunner 의 경로 설정(임시 소켓·CLI 기록 폴더 등). */
  runner?: Partial<CoreRunnerOptions>;
  /** CoreRunner 의 간격·제한 시간. 저장소 포트(recoveryStore·compactStore·repair·quiescence)는 덮어쓸 수 없다. */
  runnerDeps?: Omit<CoreRunnerDeps, "recoveryStore" | "compactStore" | "repair" | "quiescence">;
  orchestrator?: Pick<OrchestratorDeps, "agentTools" | "timings" | "notifier" | "providerHomes" | "apiRecovery" | "serverUrl" | "geminiModels" | "loginState" | "secretaryAlways" | "processes">;
}

/**
 * 갓 띄운 CLI 가 아직 준비를 알리지 않은 것을 '막힘'으로 보지 않는 시간(CoreRunnerDeps.startQuietMs). 2026-11-12 라이브에서 깨운 팀장이
 * 6초 뒤 쉬는 중이 됐는데 그사이 '승인 대기' 알림이 떴다. 이보다 오래 조용하면 예전처럼 막힘으로 보이고, 60초를 넘기면 '시작 지연'이다.
 */
const CORE_START_QUIET_MS = 20_000;

/**
 * 실제 실행기로 조립한다. 실행기는 core 하나다.
 * 옛 herdr·headless 실행기는 없다. 서버는 대표 개인의 herdr 소켓에 아무것도 보내지 않는다.
 */
export function createOrchestrator(config: Config, store: Store, overrides: AssemblyOverrides = {}): Orchestrator {
  const runners = new Map<Backend, Runner>();
  let orchestrator: Orchestrator | null = null;
  const deliveryRecovery = new OrchestratorDeliveryRecovery(store, member => orchestrator?.recoveryRunner(member) ?? null, dispatch => orchestrator?.writerDone(dispatch) ?? false, memberId => orchestrator?.repairAdmitted(memberId) ?? false, dispatch => orchestrator?.writing(dispatch) ?? false,
    (dispatch, deliveries) => orchestrator?.interject.received(dispatch, deliveries), delivery => orchestrator?.resumeLateReceived(delivery));
  // toolPermission(K, E2): 이 서버가 띄우는 Claude 팀장에게 도구 승인 훅을 넣는다(묻지 않기 팀장 제외, providers.ts).
  // Gemini 팀장이 띄우는 Antigravity CLI(agy)와 그 자료 폴더도 넘긴다. geminiHome 은 설정에 적었을 때만 있다(없으면 실행기가 기본 자리를 쓴다).
  const runnerOptions = { contextHome: config.home, coreBin: config.coreBin, socketPath: config.coreSocket, session: "iamceo", stateDir: join(config.home, "core-state"), configDir: join(config.home, "core-config"), claudeBin: config.claudeBin, codexBin: config.codexBin, geminiBin: config.geminiBin, geminiHome: config.geminiHome, toolPermission: true, ...overrides.runner };
  const loginState = overrides.orchestrator?.loginState ?? loginStateReader(config) ?? undefined;
  runners.set("core", new CoreRunner(runnerOptions, {
    loginState,
    startQuietMs: CORE_START_QUIET_MS,
    ...overrides.runnerDeps,
    recoveryStore: store,
    compactStore: coreCompactStore(store),
    repair: deliveryRecovery.repair,
    // Generation 1 has no post-write drain or external-attach barrier. A write stays unresolved while its call may
    // still be running; see Orchestrator.dispatchQuiescence for when it is over.
    quiescence: (memberId, dispatch) => orchestrator?.dispatchQuiescence(memberId, dispatch) ?? { originalWrite: dispatch.transportState === "rejected" ? "rejected" : dispatch.transportState === "accepted" ? "settled" : "unresolved", externalInput: null },
  }));
  orchestrator = new Orchestrator({ providerHomes: { claudeHome: defaultClaudeHome(), codexHome: process.env.CODEX_HOME || join(homedir(), ".codex") }, notifier: macNotifier(), geminiModels: geminiModelsRefresher(config, store), geminiQuota: geminiQuotaReader(config), processes: systemProcesses, loginState, siteLogin: siteBrowser(config, store), ...overrides.orchestrator, config, store, runners, deliveryRecovery });
  return orchestrator;
}

const apiRefuse = (status: number, code: ErrorCode): ApiError => new ApiError(status, ERROR_CODES[code].ko, code);
/** 0.5.0: IAMCEO 브라우저와 Aside. 만들기만 하고 켜거나 받지 않는다. 시험(IAMCEO_TEST=1, NODE_ENV=test)에서는 만들지 않는다: 시험이 인터넷에서 받거나 브라우저를 띄우면 안 된다. */
function siteBrowser(config: Config, store: Store): OrchestratorDeps["siteLogin"] {
  return process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test" || siteLoginOff() ? null : ownBrowserParts(config, store);
}
/** 확인 스크립트도 이 조립을 쓴다(allowLocal 만 다르다). */
export function ownBrowserParts(config: Pick<Config, "home" | "browserPath" | "agentBrowserPath">, store: Pick<Store, "getSettings">, more: Partial<OwnBrowserOptions> = {}): { browser: OwnBrowser; aside: SiteBrowser; agent: AgentInstall } {
  // 프록시로 나가는 Mac 에서는 답이 온 IP 가 프록시의 것이라 보지 않는다. 물어보는 데 시간이 드니 처음 볼 때 한 번 묻고 10분 동안 기억한다.
  let proxy = { on: true, at: 0 };
  const direct = () => { if (Date.now() - proxy.at > 10 * 60_000) proxy = { on: proxyOn(), at: Date.now() }; return !proxy.on; };
  const browser = new OwnBrowser({ home: config.home, explicit: config.browserPath, lang: () => textLang(store.getSettings().reportLanguage), allow: outside(), peer: ip => !homeIp(ip) || !direct(), ...more });
  return { browser, aside: new AsideBrowser(), agent: new AgentInstall({ dir: browser.dir, explicit: config.agentBrowserPath }) };
}

/**
 * 운영 조립의 Gemini 모델 목록 갱신기 설정. 갱신은 Gemini 를 쓰는 근거가 있을 때만 돈다(Store.geminiInUse: Gemini 인 팀장·총괄이 있거나
 * Gemini 직급표에 정한 값이 있다). agy 를 깔아만 둔 사람의 Mac 에서는 서버가 뜰 때도 6시간마다도 `agy models` 를 띄우지 않고,
 * 근거가 생기면(Gemini 팀장을 만들었다) 다음 틱에서 띄운다.
 */
export function geminiModelsRefresherOptions(config: Pick<Config, "home" | "geminiBin">, store: Pick<Store, "geminiInUse">): GeminiModelsRefresherOptions {
  return { bin: config.geminiBin, cachePath: geminiModelsCachePath(config.home), wanted: () => store.geminiInUse() };
}

/**
 * Gemini 모델 목록 갱신기. 서버가 뜬 뒤 한 번, 6시간마다, 캐시가 없을 때 `agy models` 를 뒤에서 띄운다(agy 가 없거나 Gemini 를 쓰는
 * 근거가 없으면 띄우지 않는다). 시험(IAMCEO_TEST=1, 또는 bun test 가 정하는 NODE_ENV=test)에서는 만들지 않는다: 이 Mac 에 깔린 실제 agy 를
 * 시험이 띄우면 안 된다(시험은 가짜 실행을 넣은 갱신기를 넘긴다). 버전 확인(http.ts 의 CliVersionMonitor)과 같은 기준이다.
 */
function geminiModelsRefresher(config: Pick<Config, "home" | "geminiBin">, store: Pick<Store, "geminiInUse">): GeminiModelsRefresher | null {
  if (process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test") return null;
  return new GeminiModelsRefresher(geminiModelsRefresherOptions(config, store));
}

/**
 * Gemini 의 /usage 읽기. 운영에서만 만든다: 시험(IAMCEO_TEST=1, NODE_ENV=test)에서 이 Mac 에 깔린 실제 agy 를 띄우면 안 된다(모델 목록 갱신기와 같은 기준).
 * Gemini 팀장이 사용 한도로 멈췄을 때와 상태 화면을 열었는데 기록이 묵었을 때(gemini-limit-refresh.ts)만 띄운다(60초 안에는 다시 띄우지 않는다). 빈 폴더 <home>/run/gemini-usage 에서 띄운다.
 */
function geminiQuotaReader(config: Pick<Config, "home" | "geminiBin">): GeminiQuotaReader | null {
  if (process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test") return null;
  return new GeminiQuotaReader({ bin: config.geminiBin, cwd: join(config.home, "run", "gemini-usage") });
}

/** 인자로 넘기므로 글에 무엇이 있어도 AppleScript 로 해석되지 않는다. */
/** 운영 조립의 로그인 기록 읽기(doctor.probeLogin, 있는지만 본다). 화면이 자주 물으므로 10초 동안 기억한다. 시험에서는 만들지 않는다: 이 Mac 의 실제 기록을 읽으면 안 된다. */
function loginStateReader(config: Pick<Config, "claudeHome" | "codexHome">): ((provider: CliProvider) => LoginState) | null {
  if (process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test") return null;
  const seen = new Map<CliProvider, { at: number; state: LoginState }>();
  return provider => {
    const known = seen.get(provider);
    if (known && Date.now() - known.at < 10_000) return known.state;
    const state = probeLogin(provider, { claudeHome: config.claudeHome, codexHome: config.codexHome });
    seen.set(provider, { at: Date.now(), state });
    return state;
  };
}

function macNotifier(): ((title: string, body: string) => void) | undefined {
  if (process.platform !== "darwin" || process.env.IAMCEO_TEST === "1") return undefined;
  return (title, body) => {
    try {
      Bun.spawn(["osascript", "-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", title, body], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
    } catch (e) {
      console.warn("맥 알림 실패:", (e as Error).message);
    }
  };
}

/** 멈춤 키가 가지 않은 것이 확정인 실패인가. core 의 not_stopped(키는 갔다)와 결과 모름은 뒤늦게 멈출 수 있어 아니다. */
const stopRefused = (e: unknown): boolean => e instanceof ApiError || (e instanceof CoreError && !e.uncertain && e.kind !== "not_stopped");

/** 0.5.0: 대표가 일부러 멈춘 비서 턴의 까닭. 끊긴 말을 다시 넣지 않는다. */
const DELIBERATE_STOPS = new Set(["why.slept", "why.closed", "why.fresh_session", "why.input_unstarted"]);

export class Orchestrator implements OrchestratorApi {
  readonly store: Store;
  readonly deliveryRecovery: DeliveryRecovery;
  /** 0.4.0(S1): 일하는 중인 Claude 팀장에게 하던 일을 멈추지 않고 글을 전한다. */
  readonly interject: Interjector;
  /** 0.4.0(S3): 무거운 빌드 줄(server/build-lane.ts). 꺼져 있으면 아무것도 하지 않는다. */
  readonly builds: BuildLane;
  /** 0.4.0(S12): 입력칸에 쓰던 글이 남아 지시가 막히면 묻는 카드(server/cards/draft-clear.ts). */
  private readonly draftClear: DraftClear;
  private readonly provisional: ProvisionalFlows;
  private readonly deliveryEpoch = randomUUID();
  private readonly config: OrchestratorDeps["config"];
  private readonly runners: Map<Backend, Runner>;
  private readonly timings: OrchestratorTimings;
  private serverUrl: string;
  private runtimes = new Map<string, Runtime>();
  /** 동시 턴 상한에 걸려 기다리는 직원. 턴이 끝나면 차례로 다시 민다. */
  private waiting = new Set<string>();
  /** 0.3.0(W9): 프로젝트마다 공용 세션(작업본 기록 없는 팀장·총괄)의 턴이 마지막으로 열리거나 끝난 시각. 본판 변경을 누가 했는지 모를 때를 가린다. */
  private readonly sharedTurnAt = new Map<string, number>();
  /** 0.3.0(W9): 프로젝트마다 총괄에게 이미 알린 본판 변경(`경로\t상태 글자`). 작업본 팀장 둘의 턴이 겹쳐도 총괄 알림은 하나다. */
  private readonly baseWritesNoted = new Map<string, string[]>();
  private tick: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private lastDeliveryNoticeCheck = 0;
  private lastProvisionalCheck = 0;
  readonly apiRecovery: ApiRecovery;
  private readonly notifier: ((title: string, body: string) => void) | null;
  /** 보관 전에 넘겨받은 칸을 끝내는 중인 프로젝트. 전달은 보관된 것처럼 멈춘다. */
  private archiving = new Set<string>();
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  /** 0.2.14: 저장 공간·실행 엔진 고장 감시(server/system-watch.ts). startTick 이 띄운다. */
  private systemWatch: SystemWatch | null = null;
  /** 0.4.0: 정기 백업의 상태. 백업을 돌리는 쪽(bin/iamceo.ts)이 넣는다. */
  backupHealth: (() => BackupHealth | null) | null = null;
  private healthProbe: Promise<void> | null = null;
  private healthKnown: Promise<void> | null = null;
  private recovering = false;
  private stopRecovery: Promise<void> | null = null;
  private readonly coreSupervisor: CoreSupervisor | null;
  private readonly absentCoreMembers = new Map<string, number>();
  /** 미확정 기동 저널이 있는 직원의 소유 터미널이 연속으로 안 보인 횟수. */
  private readonly absentStarts = new Map<string, number>();
  private readonly resolvedStarts = new Set<string>();
  private readonly eventQueues = new Map<string, Promise<void>>();
  private readonly observedTurns = new Map<string, { generation: number; terminal: string | null; turn: number; ended: number }>();
  private readonly configWrites = new Set<string>();
  /** 사용 한도 카드마다 지금 도는 답(고른 것과 그 결과). 다른 답이 앞 답의 결과를 받아 가지 않게 한다(answerDecision). */
  private readonly usageAnswers = new Map<string, { choice: string; task: Promise<Decision> }>();
  /** K(E2): 도구 승인 카드와 그 답을 기다리는 훅(server/tool-permission.ts). */
  readonly toolPermissions: ToolPermissions;
  /** 0.3.4: 훅이 없는 확인 창을 화면에서 읽어 같은 카드로 띄운다(server/screen-prompt.ts). */
  private readonly screenPrompts: ScreenPrompts;
  private settingsWriting = false;
  private readonly projectPatches = new Set<string>();
  private readonly providerHomes: OrchestratorDeps["providerHomes"];

  private readonly models: ModelCatalogReader;
  /** Gemini 모델 목록 캐시의 뒤 갱신. 없으면 갱신하지 않는다(목록은 있는 캐시나 기본 목록). */
  private readonly geminiModels: GeminiModelsRefresher | null;
  /** Gemini 의 /usage 읽기(한도로 멈췄을 때만 띄운다). 없으면 상태줄 기록만 본다. */
  private readonly geminiQuota: GeminiQuotaReader | null;
  private readonly geminiLimits: GeminiLimitRefresh;
  /** 판 정리·묵은 할 일 알림·직접 띄운 CLI 의 상태(board-hygiene.ts). */
  private readonly boardHygiene: BoardHygiene;
  private readonly idleSleeper: IdleSleeper;
  /** 대표 쪽 업무 흐름: 메시지·결재 답·할 일, 받을 사람 없이 멈춘 대표의 글(flows/owner.ts). */
  private readonly ownerFlows: OwnerFlows;
  /** 0.4.0: 비서 없이 쓰던 프로젝트를 비서와 일하는 프로젝트로 옮기는 때(flows/adoption.ts). */
  readonly adoption: AdoptionFlow;
  private readonly scheduleRunner: ScheduleRunner;
  private readonly openers: Openers;
  private readonly waits: Waits;
  /** 직원 쪽 업무 흐름: MCP 도구·지시·보고·ask·결재 닫기·수신함(flows/member.ts). */
  private readonly memberFlows: MemberFlows;
  /** 0.3.0 비서 모드 흐름: 요청 추적판·PM 의 대표 알림·소식 묶음·비서의 결재 답(flows/secretary.ts). */
  private readonly secretaryFlows: SecretaryFlows;
  /** 0.3.0 팀장별 작업본(server/flows/worktree.ts). git 은 server/worktrees.ts 한 곳에서 부른다. */
  readonly worktrees: WorktreeFlows;
  readonly checkpoints: Checkpoints;
  readonly github: GitHubLink;
  /** 0.4.0: 대화창에서 사이트 로그인. */
  readonly siteLogins: SiteLogins;
  /** 0.4.0: IAMCEO 브라우저. 팀의 도구도 이것을 쓴다(team…). 기능을 끈 서버와 시험에는 없다. */
  readonly siteBrowser: OwnBrowser | null;
  /** 0.5.0: AI 팀의 browser 도구. IAMCEO 브라우저와 agent-browser 가 있는 서버에만 있다. */
  readonly browserTeam: BrowserTeam | null;
  private readonly chosenBrowser: ChosenBrowser;
  /** 0.3.5(디스크-1·4): 오래된 작업 폴더·서브에이전트 기록 정리(server/work-folders.ts). */
  readonly workFolders: WorkFolders;
  /** 0.3.0: 같은 이름 team_add 를 묶는 표(부른 이에게 턴이 없을 때, 진행 중인 호출만). 열쇠 = 프로젝트·부른 이·이름. */
  private readonly addsInFlight = new Map<string, Promise<AddMemberResult>>();
  /** 터미널 직접 조작·실행 엔진 상태·런타임 정보·v2 작업 영수증(terminal-control.ts). */
  private readonly terminal: TerminalControl;
  /** 재시작으로 꺼진 팀장을 스스로 다시 열기(restart-reopen.ts). */
  private readonly restartReopen: RestartReopen;
  private readonly folders: FolderMove;
  /** 계정이 바뀌었거나 CLI 를 올린 뒤 떠 있는 팀장을 다시 열기(account-reopen.ts). */
  private readonly accounts: AccountReopener;
  /** 팀장의 모델·CLI 바꾸기와 사용 한도로 멈춘 팀장 이어 가기(usage-switch.ts). */
  private readonly usageSwitch: UsageSwitch;
  /** 비서 모드 비서의 턴 상태와 꼬리 끊기·다시 묶기·준비 턴·이어받기(secretary-turns.ts). */
  private readonly secretaryTurns: SecretaryTurns;
  /** 0.4.0: 비서의 세션을 띄우기 바로 앞의 문(secretary-gate.ts). on 이 거짓이면 아무것도 하지 않는다. */
  readonly secretaryGate: SecretaryGate;
  /** 0.5.0: 고르지 않은 본사 AI·PM 이 처음 쓸 AI. */
  readonly leadAi: LeadAi;
  /** 0.5.0: 지금 계정이 쓸 수 없는 모델(model-refusal.ts). 본사 AI·PM·비서·팀장이 모두 이 길로 간다. */
  private readonly refusals: ModelRefusals;
  /** 0.5.0: 설치된 CLI 의 판. 서버를 꾸릴 때 넣는다(http.ts). 읽은 적이 없으면 null. */
  cliVersion: ((cli: CliProvider) => string | null) | null = null;

  constructor(deps: OrchestratorDeps) {
    // config.home 으로 Gemini 모델 캐시의 자리(<home>/cache/gemini-models.json)가 정해진다.
    this.models = new ModelCatalogReader(deps.config);
    this.processes = deps.processes;
    this.geminiModels = deps.geminiModels ?? null;
    this.geminiQuota = deps.geminiQuota ?? null;
    this.geminiLimits = new GeminiLimitRefresh(deps.store.db, () => this.closed ? null : this.geminiQuota);
    this.store = deps.store;
    this.providerHomes = deps.providerHomes;
    this.config = deps.config;
    this.runners = deps.runners;
    // 대기 사유는 저장소가 펌프의 판정 줄(recordPumpVerdict)을 읽는다. 여기서는 '다시 확인'과 정체 전 스스로 다시 밀기만 잇는다.
    this.store.setDeliveryHooks({
      recheck: id => {
        // 대표의 '다시 확인'은 이어가기를 포기해 멈춰 둔 직원도 다시 보내 보라는 뜻이다.
        this.apiRecovery.releaseExhausted(id);
        this.refusals.release(id);
        this.store.retryDeferredConfigNow(id);
        this.recheckMemberDelivery(id);
      },
      nudge: id => this.nudgeStalled(id),
      // 판정 줄이 아직 없는 팀장(업그레이드 첫 시작). 재시도 간격은 풀지 않고 펌프만 돌려 판정을 남기게 한다. 복구 중이면 복구 끝의 펌프가 한다.
      interject: delivery => this.interject.soon(delivery),
      judge: id => { if (!this.closed && !this.recovering && !this.runtimes.get(id)?.pumping) void this.pump(id); },
    });
    this.deliveryRecovery = deps.deliveryRecovery ?? new OrchestratorDeliveryRecovery(this.store, member => this.recoveryRunner(member), dispatch => this.writerDone(dispatch), memberId => this.repairAdmitted(memberId), dispatch => this.writing(dispatch),
      (dispatch, deliveries) => this.interject.received(dispatch, deliveries), delivery => this.resumeLateReceived(delivery));
    this.timings = { ...DEFAULT_TIMINGS, ...deps.timings };
    this.interject = new Interjector({
      store: this.store,
      deliveryRecovery: this.deliveryRecovery,
      runDir: join(this.config.home, "run"),
      closed: () => this.closed,
      runtime: memberId => this.runtime(memberId),
      // 훅으로 준 글이 사라진 것이 확인돼 멈추기는 되는 때(turnStopBlocker)에도, 그 글보다 뒤의 글을 먼저 끼우지는 않는다.
      blocker: member => this.deliveryRecovery.fenced(member.id) ? "receipt_check" : this.turnStopBlocker(member),
      turnless: member => !this.serverTurnOpen(member),
      stopping: memberId => this.turnStopAt(memberId),
      // 재시작으로 끊긴 일의 이어가기 글이 있으면 그 글이 먼저다(sendablePending). 화면이 읽을 때도 부르므로 여기서는 아무것도 적지 않는다.
      sendable: memberId => this.store.getRestartWake(memberId)?.resumeId || this.retryDue(this.store.requireMember(memberId)) > Date.now() ? [] : this.apiRecovery.prioritize(memberId, this.store.listSendablePending(memberId)),
      envelope: member => {
        const runner = this.runners.get(this.backendOf(member));
        return runner ? this.envelopeBasis(member, this.store.requireProject(member.projectId), runner) : null;
      },
      received: deliveryId => this.apiRecovery.received(deliveryId),
      check: () => {
        if (this.recoveryTimer) { clearTimeout(this.recoveryTimer); this.recoveryTimer = null; }
        this.scheduleRecoveryCheck();
      },
    });
    this.builds = installBuildLane(this.store, new BuildLane({
      store: this.store,
      runDir: join(this.config.home, "run"),
      freeBytes: () => (deps.disk ?? probeDisk)(this.config.home)?.freeBytes ?? null,
      // 비서 모드에서는 거의 모든 턴이 비서 요청의 일이라 그것으로는 앞뒤가 갈리지 않는다. 대표가 직접 쓴 글과 급한 지시만 먼저다.
      ownerTurn: memberId => { const rt = this.runtime(memberId); return !!rt.direct || !!rt.turn?.deliveries?.some(d => d.urgent); },
      canHand: memberId => { const member = this.store.getMember(memberId); return !!member && member.kind !== "secretary" && this.store.getSettings().permissionMode === "bypassPermissions" && flowOn(this.store, member.projectId, "programs") && !!programRuns(this.store); },
      // 시험에서는 이 Mac 을 재지 않는다: 크기를 모르면 줄은 한 번에 하나이고 처음 값은 끔이다.
      meter: deps.macMeter ?? (process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test" ? undefined : new OsMacMeter({ disk: () => (deps.disk ?? probeDisk)(this.config.home) })),
      readyNow: memberId => this.interject.readyNow(memberId),
      resumed: memberId => { const member = this.store.getMember(memberId); if (member) this.noteToolProgress(member); },
    }));
    this.draftClear = new DraftClear({
      store: this.store,
      draft: async member => { const runner = this.runners.get(this.backendOf(member)); return runner instanceof CoreRunner ? runner.unsentDraft(this.runnerMember(member, this.store.requireProject(member.projectId))) : null; },
      clear: async (member, expected) => { const runner = this.runners.get(this.backendOf(member)); return runner instanceof CoreRunner ? runner.clearDraft(this.runnerMember(member, this.store.requireProject(member.projectId)), expected) : "changed"; },
      asked: decision => this.notifyInbox(textRef("notice.decision.title", { name: decision.who }), decision.title),
      stuck: (member, id) => {
        const ref = textRef("chat.draft_stuck", { name: member.name });
        const message = this.store.createMessage({ id, projectId: member.projectId, memberId: member.id, who: "시스템", kind: "막힘", text: ref });
        this.noteMemberAlert(member, ref, true);
        this.notifyInbox(message.title, message.body);
      },
      cleared: memberId => void this.recheckMemberDelivery(memberId),
    });
    this.store.setBuildWait(memberId => this.builds.waitOf(memberId));
    projectFlows(this.store).onChange((projectId, before, after) => {
      if (before.interject !== after.interject) this.interject.sweep();
      if ((before.commitWithoutAsking ?? true) !== (after.commitWithoutAsking ?? true)) noteCommitRuleChange(this.store, projectId);
    });
    this.folders = new FolderMove({ store: this.store, unsettled: memberId => !!this.pendingLifecycle(memberId) });
    this.restartReopen = new RestartReopen({
      store: this.store,
      timings: () => this.timings,
      closed: () => this.closed,
      recovering: () => this.recovering,
      archiving: projectId => this.archiving.has(projectId),
      usageLimited: memberId => !!this.apiRecovery?.usageLimited(memberId),
      runtime: memberId => this.runtime(memberId),
      knownRuntime: memberId => this.runtimes.get(memberId),
      pendingLifecycle: memberId => this.pendingLifecycle(memberId),
      runnerFor: member => this.runners.get(this.backendOf(member)),
      coreAbsenceConfirmed: member => this.coreAbsenceConfirmed(member),
      teamLead: member => this.teamLead(member),
      noticeInterrupted: (member, run, why) => this.noticeInterrupted(member, run, why),
      resumeSecretary: (member, run, endless) => this.resumeSecretary(member, run, endless),
      systemMessage: (projectId, body, about) => this.systemMessage(projectId, body, about),
      checkAwakeLimit: projectId => this.checkAwakeLimit(projectId),
      reopen: member => this.reopen(member),
      pump: memberId => this.pump(memberId),
    });
    this.accounts = new AccountReopener({
      store: this.store,
      timings: () => this.timings,
      closed: () => this.closed,
      recovering: () => this.recovering,
      apiRecovery: () => this.apiRecovery,
      runtime: memberId => this.runtime(memberId),
      desiredConfig: member => this.desiredConfig(member),
      sameLaunchExtras: (want, have) => this.sameLaunchExtras(want, have),
      configPending: member => this.configPending(member),
      backendOf: member => this.backendOf(member),
      teamLead: member => this.teamLead(member),
      noticeInterrupted: (member, run, why) => this.noticeInterrupted(member, run, why),
      resumeSecretary: (member, run, endless) => this.resumeSecretary(member, run, endless),
      systemMessage: (projectId, body, about) => this.systemMessage(projectId, body, about),
      notifyInbox: (title, body) => this.notifyInbox(title, body),
      usageStop: member => this.usageSwitch.usageStop(member),
      switchProvider: (member, patch, fromPump, freshSession, usage, outcome, account) => this.switchProvider(member, patch, fromPump, freshSession, usage, outcome, account),
      pump: memberId => this.pump(memberId),
    });
    this.usageSwitch = new UsageSwitch({
      store: this.store,
      config: this.config,
      models: this.models,
      geminiQuota: this.geminiQuota,
      closed: () => this.closed,
      recovering: () => this.recovering,
      apiRecovery: () => this.apiRecovery,
      requireActive: project => this.requireActive(project),
      runtime: memberId => this.runtime(memberId),
      pendingLifecycle: memberId => this.pendingLifecycle(memberId),
      runner: backend => this.runners.get(backend),
      runnerFor: member => this.runners.get(this.backendOf(member)),
      runnerOf: member => this.runnerOf(member),
      runnerMember: (member, project) => this.runnerMember(member, project),
      desiredConfig: member => this.desiredConfig(member),
      geminiNeverConversed: (member, runner) => this.geminiNeverConversed(member, runner),
      turnErrorKind: (member, errorText) => this.turnErrorKind(member, errorText),
      prepOnlyRun: run => this.secretaryTurns.prepOnlyRun(run),
      teamLead: member => this.teamLead(member),
      noticeInterrupted: (member, run, why) => this.noticeInterrupted(member, run, why),
      resumeSecretary: (member, run, endless) => this.resumeSecretary(member, run, endless),
      systemMessage: (projectId, body, about) => this.systemMessage(projectId, body, about),
      patchMemberConfig: (memberId, patch, outcome) => this.patchMemberConfig(memberId, patch, outcome),
      switchProvider: (member, patch, fromPump, freshSession, usage, outcome) => this.switchProvider(member, patch, fromPump, freshSession, usage, outcome),
      pump: memberId => this.pump(memberId),
    });
    this.secretaryTurns = new SecretaryTurns({
      store: this.store,
      config: this.config,
      timings: () => this.timings,
      closed: () => this.closed,
      flushDigests: projectId => { this.secretaryFlows.flushDigests(projectId); },
      runtime: memberId => this.runtime(memberId),
      knownRuntime: memberId => this.runtimes.get(memberId),
      runnerFor: member => this.runners.get(this.backendOf(member)),
      interjects: runner => this.interjects(runner),
      leavingAi: projectId => this.aiAuto.leaving(projectId),
      secretaryOwnerUnanswered: (member, turn) => this.secretaryOwnerUnanswered(member, turn),
      secretaryNewsUntold: (member, turn) => this.secretaryNewsUntold(member, turn),
      turnStopBlocker: member => this.turnStopBlocker(member),
      stoppingRuns: (runs, stop) => this.stoppingRuns(runs, stop),
      interruptTurn: (memberId, why) => this.interruptTurn(memberId, why),
      stopRefused,
      settle: (member, clearError) => this.settle(member, clearError),
      systemMessage: (projectId, body, about) => this.systemMessage(projectId, body, about),
      pump: memberId => this.pump(memberId),
      traceRun: (member, runId) => {
        const marker = this.store.getDispatch(runId)?.bundleMarker, runner = this.runners.get(this.backendOf(member));
        return marker && runner?.traceEnvelope ? runner.traceEnvelope(this.runnerMember(member, this.store.requireProject(member.projectId)), marker) : null;
      },
      contextWindow: member => this.windowOf(member),
    });
    this.secretarySwitch = new SecretarySwitch({
      store: this.store,
      carries: member => this.secretaryCarries(member),
      patch: (memberId, patch, settled) => this.patchMemberConfig(memberId, patch, undefined, settled),
      reopen: member => this.reopen(member),
      holdUsage: (member, raw, resetsAt) => this.apiRecovery.usageFailure(member, raw, null, undefined, { resetsAt, known: true }),
      systemMessage: (projectId, body, about) => this.systemMessage(projectId, body, about),
      landed: (member, ask) => this.aiAuto.landed(member, ask),
      gaveUp: member => this.aiAuto.rested(member.projectId),
    });
    this.aiAuto = new SecretaryAiAuto({
      store: this.store,
      closed: () => this.closed,
      manages: member => member.kind === "secretary" && member.origin === "runner" && this.secretaryCarries(member),
      recovery: () => this.apiRecovery,
      auto: () => autoSwitchOf(this.store.getSettings()),
      setAuto: secretaryAutoSwitch => { this.store.patchSettings({ secretaryAutoSwitch }); },
      canRead: () => !!this.secretaryAiState,
      readiness: async (cli, fresh) => await this.secretaryAiState?.(cli, fresh).catch(() => "unknown" as const) ?? "unknown",
      known: cli => this.secretaryAiKnown?.(cli),
      limits: () => this.aiLimits(),
      // Claude 와 Codex 의 남은 양은 그 세션이 일할 때 남긴 기록뿐이다.
      readLimits: async (cli, fresh) => { const usage = cli === "gemini" ? await this.geminiQuota?.read(fresh) : null; return usage ? agyWindows(usage) : null; },
      move: (memberId, ask) => this.secretarySwitch.to(memberId, ask),
      opening: memberId => this.secretarySwitch.unfinished(memberId),
      moving: memberId => this.secretarySwitch.owns(memberId),
      changing: memberId => this.configWrites.has(memberId) || this.secretaryModeWrites.has(this.store.getMember(memberId)?.projectId ?? ""),
      borrowedConfig: (projectId, cli) => this.secretaryOverrides({ ...this.store.getSecretaryMode(projectId), model: null, effort: null }, cli) as Pick<Member, "modelOverride" | "effortOverride">,
      idle: member => this.secretaryIdle(member),
      rest: memberId => this.restSecretary(memberId),
      unhold: member => { for (const d of this.store.listPending(member.id)) if (d.status === "held" && d.holdReason === "asleep") this.requeue(d); },
      refused: member => this.refusals.holds(member),
      seat: (member, cli, config) => { this.seatSecretary(member, cli, config); },
      saveCut: member => { this.resumeLimitedSecretary(member, null); },
      owes: member => this.owesOwner(member),
      tellNews: projectId => this.secretaryGate.limitedNow(projectId),
      lookAgain: projectId => this.secretaryGate.look(projectId),
      noteStuckScreen: (memberId, why) => this.apiRecovery.noteFailure(memberId, this.store.renderText(textRef(why === "draft" ? "card.usage_limit.unsent_text" : "card.usage_limit.press_esc"))),
      pump: memberId => { void this.pump(memberId); },
    });
    this.store.secretaryAiSwitch = { view: projectId => this.aiAuto.view(projectId), summary: projectId => this.aiAuto.summary(projectId) };
    this.refusals = new ModelRefusals({
      store: this.store,
      models: this.models,
      codexVersion: () => this.cliVersion?.("codex") ?? null,
      base: member => this.baseRun(member, this.store.getSettings()),
      epoch: cli => `${this.accounts.accountEpoch(cli)}.${this.accounts.updateEpoch(cli)}`,
      hold: delivery => this.hold(delivery, "model_refused"),
      settle: member => this.settle(member, true),
      systemMessage: (projectId, body, about) => { this.systemMessage(projectId, body, about); },
      noteMemberAlert: (member, text) => this.noteMemberAlert(member, text),
      reportStuck: (member, text) => this.reportToConductor(member, "막힘", "(자동) 쓸 수 없는 모델", mustRender(text, "ko"), true),
      pump: memberId => { void this.pump(memberId); },
    });
    this.leadAi = new LeadAi({
      store: this.store,
      closed: () => this.closed,
      readiness: () => { const read = this.secretaryAiState; return read && ((cli, fresh) => read(cli, fresh).catch(() => "unknown" as const)); },
      known: cli => this.secretaryAiKnown?.(cli),
      dropGeminiRun: memberId => this.removeGeminiRunDir(memberId),
      moving: memberId => { const rt = this.runtime(memberId); return !!rt.starting || !!rt.reopening || rt.closing || !!this.pendingLifecycle(memberId); },
      hasSession: lead => this.runnerOf(lead).sessionExists?.(this.runnerMember(lead, this.store.requireProject(lead.projectId))) === true,
      // 한 턴도 돌지 않은 세션이라 끊을 일이 없다. 기다리던 글은 남아 다시 열면 들어간다.
      reopen: async lead => { await this.sleepMember(lead.id, { force: lead.blockedCode !== "start_not_ready" }); await this.resumeMember(lead.id); },
      pump: memberId => { void this.pump(memberId); },
      secretaryChanged: () => this.secretaryGate.recheck(),
    });
    this.secretaryGate = new SecretaryGate({
      store: this.store,
      closed: () => this.closed,
      readiness: async (cli, fresh, waitMs) => await this.secretaryAiState?.(cli, fresh, waitMs).catch(() => "unknown" as const) ?? "unknown",
      overrides: (mode, cli) => this.secretaryOverrides(mode, cli),
      desiredConfig: member => this.desiredConfig(member),
      dropGeminiRun: memberId => this.removeGeminiRunDir(memberId),
      pump: memberId => { void this.pump(memberId); },
      follows: projectId => this.leadAi.withSecretary(projectId),
      limited: projectId => this.secretaryLimited(projectId),
      lost: secretary => this.aiAuto.lost(secretary),
    }, deps.secretaryAlways ?? SECRETARY_ALWAYS);
    if (this.secretaryGate.on) this.store.secretaryVoice = { setup: id => this.secretaryGate.setupOf(id), silent: id => this.secretaryGate.mute(id), repeats: message => this.secretaryGate.repeats(message) };
    this.idleSleeper = new IdleSleeper({
      // 맡긴 일이 남은 팀장은 재우지 않는다: 끝나면 곧 깨워야 한다.
      members: () => this.closed || this.recovering ? [] : this.store.listAllMembers().filter(member => !this.jobsLeft(member.id)),
      hours: () => this.store.getSettings().idleSleepHours,
      // 인터넷 장애로 일이 끊긴 팀장은 스스로 재우지 않는다(잠든 팀장은 복구가 깨우지 않는다).
      resumable: (member) => this.apiRecovery.holdReason(member.id) !== "api_outage" && this.runnerOf(member).sessionExists?.(this.runnerMember(member, this.store.requireProject(member.projectId))) !== false,
      sleep: (member) => this.sleepMember(member.id),
      slept: (member, hours) => { this.store.appendActivity(member.id, "system", textRef("activity.idle_slept", { hours: String(hours) })); },
    });
    this.boardHygiene = new BoardHygiene({
      store: this.store,
      timings: this.timings,
      closed: () => this.closed,
      archiving: projectId => this.archiving.has(projectId),
      leadBusy: lead => { const rt = this.runtime(lead.id); return this.isBusy(lead) || !!rt.starting || !!rt.reopening || !!rt.pumping || rt.closing; },
      turnDeliveries: memberId => this.runtimes.get(memberId)?.turn?.deliveries,
      requireActive: project => this.requireActive(project),
      ensureConductor: projectId => this.ensureConductor(projectId),
      pump: memberId => this.pump(memberId),
    });
    this.adoption = new AdoptionFlow({
      store: this.store,
      home: this.config.home,
      ...(deps.secretaryAlways !== undefined ? { always: deps.secretaryAlways } : {}),
      closed: () => this.closed,
      changing: projectId => this.secretaryModeWrites.has(projectId) || this.projectPatches.has(projectId) || this.archiving.has(projectId),
      inTurn: memberId => !!this.runtimes.get(memberId)?.turn,
      adopted: projectId => this.onAdopted(projectId),
      open: secretary => this.openSeated(secretary),
      held: secretary => this.warmHeld(secretary),
    });
    this.ownerFlows = new OwnerFlows({
      beforeMessage: projectId => this.adoption.beforeOwnerMessage(projectId),
      store: this.store,
      deliveryRecovery: this.deliveryRecovery,
      home: this.config.home,
      closed: () => this.closed,
      pump: memberId => this.pump(memberId),
      deliver: input => this.deliver(input),
      requireActive: project => this.requireActive(project),
      beginConductor: (project, retainOnFailure) => this.beginConductor(project, retainOnFailure),
      ensureConductor: projectId => this.ensureConductor(projectId),
      beginSecretary: (project, retainOnFailure) => this.beginSecretary(project, retainOnFailure),
      quickCancel: (secretary, message) => this.secretaryFlows.quickCancel(secretary, message),
      ensureSecretary: projectId => this.ensureSecretary(projectId),
      enableProject: projectId => this.enableProject(projectId),
      refreshHealth: () => this.refreshHealth(),
      refreshWaiting: memberId => this.refreshWaiting(memberId),
      isBusy: member => this.isBusy(member),
      deliveryOutlook: memberId => this.deliveryOutlook(memberId),
      turnEnded: member => !this.isBusy(member) || this.lingering(member) !== null,
      settle: member => this.settle(member),
      wakeAsk: decisionId => this.memberFlows.wakeAsk(decisionId),
      wakeInbox: memberId => this.memberFlows.wakeInbox(memberId),
      reportText: message => this.memberFlows.reportText(message),
      interjectNow: delivery => this.interject.offer(delivery),
    });
    this.scheduleRunner = new ScheduleRunner({ store: this.store, paused: () => this.closed || this.recovering, pump: memberId => this.pump(memberId),
      send: (projectId, req, record) => this.ownerFlows.sendUserMessage(projectId, req, { scheduled: { record } }) });
    // 0.4.0: 비서가 먼저 거는 말(아침 브리핑).
    this.openers = openers(this.store);
    this.openers.connect({ store: this.store, paused: () => this.closed || this.recovering, busy: member => this.isBusy(member) || this.workingBehind(member), pump: memberId => this.pump(memberId),
      held: member => !!this.apiRecovery.holdReason(member.id) || this.archiving.has(member.projectId) || !!this.pendingLifecycle(member.id) || !!this.store.inputState(member.id).lease });
    // 0.5.1: 쉬게 한 일을 때가 되면 다시 시작시키고, 잊힌 일을 PM 에게 알린다.
    this.waits = waits(this.store);
    this.waits.connect({ store: this.store, paused: () => this.closed || this.recovering, awake: now => this.openers.awake(now), pump: memberId => this.pump(memberId),
      busy: member => { const rt = this.runtime(member.id); return this.isBusy(member) && !this.lingersOn(member) || !!rt.starting || !!rt.reopening || rt.closing; },
      lingers: member => this.lingersOn(member),
      jobs: memberId => programRuns(this.store)?.jobs.pending(memberId).map(job => job.turn) ?? [],
      held: member => !!this.apiRecovery.holdReason(member.id) || this.archiving.has(member.projectId) || !!this.pendingLifecycle(member.id) || !!this.store.inputState(member.id).lease,
      check: (projectId, memberRef, input, by) => this.memberFlows.checkAssign(projectId, memberRef, input, by),
      assign: async (projectId, memberRef, input, by) => { await this.freshenWorkspace(this.requireInProject(projectId, memberRef).id); return this.memberFlows.assign(projectId, memberRef, input, by); } });
    // 0.5.1: 막힌 일을 적는 표가 없던 판에서 온 막힘을 적는다.
    fillBlocks(this.store);
    this.store.requestLines = new RequestLines(this.store);
    this.memberFlows = new MemberFlows({
      store: this.store,
      host: this,
      closed: () => this.closed,
      archiving: projectId => this.archiving.has(projectId),
      pump: memberId => this.pump(memberId),
      deliver: input => this.deliver(input),
      requireActive: project => this.requireActive(project),
      requireInProject: (projectId, memberRef) => this.requireInProject(projectId, memberRef),
      turnContext: memberId => this.runtime(memberId),
      isBusy: member => this.isBusy(member),
      interjects: member => this.interjects(this.runners.get(this.backendOf(member))),
      urgentBlocker: (member, quote) => this.urgentBlocker(member, quote),
      interruptForUrgent: (member, delivery, sourceId) => this.interruptForUrgent(member, delivery, sourceId),
      backgroundPrograms: member => this.lingering(member),
      busySince: memberId => this.busySince(memberId),
      settle: member => this.settle(member),
      refreshWaiting: memberId => this.refreshWaiting(memberId),
      notifyInbox: (title, body) => this.notifyInbox(title, body),
      reconcileTodoCorrections: () => this.ownerFlows.reconcileTodoCorrections(),
      attachmentsFor: (member, attachments) => this.ownerFlows.attachmentsFor(member, attachments),
    }, deps.agentTools ?? null);
    this.secretaryFlows = new SecretaryFlows({
      store: this.store,
      pump: memberId => this.pump(memberId),
      requireActive: project => this.requireActive(project),
      archiving: projectId => this.archiving.has(projectId),
      turnContext: memberId => this.runtime(memberId),
      isBusy: member => this.isBusy(member),
      programs: member => this.codexIdleLingering(member) !== null,
      jobs: member => programRuns(this.store)?.jobs.pending(member.id) ?? [],
      stopJobs: ids => { void programRuns(this.store)?.stopJobs(ids, "cancelled").catch(e => console.warn("맡긴 일을 멈추지 못했습니다:", (e as Error).message)); },
      attachmentsFor: (member, attachments) => this.ownerFlows.attachmentsFor(member, attachments),
      beginConductor: (project, retainOnFailure) => this.beginConductor(project, retainOnFailure),
      answerDecision: (decisionId, req, relayed) => {
        // 0.3.5(디스크-1): 폴더를 휴지통으로 옮기는 카드는 비서가 대신 답하지 않는다.
        if (this.workFolders.owns(decisionId)) throw new ApiError(403, ERROR_CODES.storage_cleanup_owner_only.ko, "storage_cleanup_owner_only");
        // 0.4.0: 누르면 서버가 올리거나 켜거나 지우는 카드도 대표만 답한다(반영 카드는 지금 길로 PM 에게 간다).
        if (serverCards(this.store).ownerOnly(decisionId)) throw new ApiError(403, ERROR_CODES.owner_only_card.ko, "owner_only_card");
        return this.ownerFlows.answerDecision(decisionId, req, relayed);
      },
      holdProvisional: decisionId => this.provisional.act(decisionId, "hold"),
      stopForCancel: (member, delivery, sourceId) => this.stopForCancel(member, delivery, sourceId),
      noteAnswered: memberId => this.secretaryTurns.noteSecretaryAnswered(memberId),
      // 재실측 문제 12: 같은 흐름의 다음 소식이 곧 올 수 있으면 소식 창을 잠깐 더 연다(시험이 timings.secretaryChat 으로 덮는다).
      // 3차 실측 N12: 그 턴에서 같은 흐름의 끝 소식이 아직 나올 근거가 있을 때만(newsMayFollow).
      holdNews: (items, now) => newsHoldUntil(this.store, items, memberId => this.newsMayFollow(memberId), now, this.secretaryTurns.chat.newsHoldMaxMs, this.secretaryTurns.chat.newsHoldStepMs),
    });
    // 0.3.0(S5): 급한 소식 항목(결재가 열림·막힘)이 들어온 커밋 뒤 그 프로젝트의 소식 창을 바로 닫아 비서에게 보낸다. 나머지는 30초 틱이 본다.
    this.store.onDigestDue = projectId => { if (!this.closed) this.secretaryFlows.flushDigests(projectId); };
    // 0.3.1(C4): 소식 창의 닫는 때에 맞춘 타이머(급함 3초·대화 중 10초·자리 비움 120초). 30초 틱은 서버가 다시 떴을 때 줍는 길이다.
    this.store.onDigestScheduled = (projectId, at) => this.secretaryTurns.scheduleDigest(projectId, at);
    // 0.3.1(R1): 비서가 받은 대표 글의 답 상태에 '하는 일'·'오래 걸림'(메모리 표)을 싣는다.
    this.store.setReplyActivity((memberId, run) => this.secretaryTurns.secretaryReplyActivity(memberId, run));
    // 0.3.0: 팀장별 작업본. 쓰기 허용은 라이브 홈(또는 IAMCEO_WORKTREE_WRITES=1)일 때만(§12-2).
    const worktreeEnv = deps.worktreeEnv ?? process.env;
    this.workFolders = new WorkFolders({ store: this.store, home: this.config.home, claudeHome: this.config.claudeHome, git: new WorktreeGit(), writable: () => worktreeWritesAllowed(this.config.home),
      say: (projectId, ref) => { if (!this.closed) this.systemMessage(projectId, ref); } });
    this.worktrees = new WorktreeFlows({
      store: this.store, home: this.config.home, git: deps.worktreeGit ?? new WorktreeGit({ env: worktreeEnv }), env: worktreeEnv,
      claudeConfigPath: this.config.claudeHome ? join(this.config.claudeHome, ".claude.json") : join(homedir(), ".claude.json"),
      disk: deps.disk ?? probeDisk,
      closed: () => this.closed,
      sessionBusy: memberId => {
        const rt = this.runtimes.get(memberId);
        return !!(rt && (rt.turn || rt.starting || rt.reopening || rt.pumping || rt.closing || rt.worktreeHold)) || !!this.pendingLifecycle(memberId);
      },
      wakeQueued: memberId => this.store.listPending(memberId).some(d => !!d.wake),
      setHold: (memberId, on) => { this.runtime(memberId).worktreeHold = on; },
      enqueueSystem: (memberId, ref) => {
        const member = this.store.getMember(memberId);
        if (member) this.store.enqueue({ projectId: member.projectId, memberId, kind: "system", text: formatSystem(this.store.renderText(ref)), wake: false });
      },
      notifyLead: (projectId, ref, options) => {
        const lead = this.store.getConductor(projectId);
        if (lead) this.store.enqueue({ projectId, memberId: lead.id, kind: "system", text: formatSystem(this.store.renderText(ref)), wake: false });
        // §12-7: 비서 모드면 팀 소식에도 남긴다(PM 에 관한 시스템 글이라 팀 소식 칸으로 간다. 비서·대표가 본다).
        if (options?.news && lead && this.store.secretaryModeOn(projectId)) this.systemMessage(projectId, ref, lead);
      },
      // 0.4.0(S5): 반영 카드. 결과는 총괄(PM)을 깨워 알리고, 카드를 올린 턴에는 ask 도구로 물은 것과 같이 적는다.
      wakeLead: (projectId, text) => {
        const lead = this.store.getConductor(projectId);
        if (!lead || this.closed) return;
        this.store.enqueue({ projectId, memberId: lead.id, kind: "system", text, wake: true });
        void this.pump(lead.id);
      },
      asked: (lead, decision) => this.askedCard(lead, decision),
      news: (projectId, ref) => { if (this.store.secretaryModeOn(projectId)) this.systemMessage(projectId, ref); },
      regard: memberId => this.regardWorktree(memberId),
      activity: (memberId, ref) => { if (this.store.getMember(memberId)) this.store.appendActivity(memberId, "system", ref); },
      // ③ 반영(W11)의 근거: 대표 원문 대조는 다른 도구와 같은 길이다.
      findQuoteSource: (projectId, quote) => this.findQuoteSource(projectId, quote),
      turnEndRunning: memberId => this.worktreeTurnEnding.has(memberId),
      ...(this.timings.mergeTurnWaitMs !== undefined ? { mergeTurnWaitMs: this.timings.mergeTurnWaitMs } : {}),
    });
    this.provisional = new ProvisionalFlows({ store: this.store, git: this.worktrees.git, home: this.config.home,
      injectDir: memberId => geminiInjectDir(join(geminiRunDir(this.config.home, memberId), "rules.md"), memberId), closed: () => this.closed, pump: memberId => this.pump(memberId) });
    // 0.4.0(S6): 턴 앞뒤의 파일 상태를 저장해 두고 대표가 누르면 되돌린다. 켠 프로젝트의 팀장만.
    this.checkpoints = new Checkpoints({
      store: this.store, git: this.worktrees.git, home: this.config.home, secretRoots: configuredSecretRoots(this.config, process.env),
      writable: () => worktreeWritesAllowed(this.config.home, worktreeEnv),
      freeBytes: path => (deps.disk ?? probeDisk)(path)?.freeBytes ?? Infinity,
      withLock: (projectId, waitMs, fn) => this.worktrees.withLock(projectId, waitMs, fn),
      busy: member => this.folderBusy(member),
      background: member => { const runner = this.runners.get(this.backendOf(member)); return runner instanceof CoreRunner && runner.claudeBackground(member.id); },
      setHold: (memberId, on) => { this.runtime(memberId).worktreeHold = on; if (!on) void this.pump(memberId); },
      tell: (memberId, ref, wake) => {
        const member = this.store.getMember(memberId);
        if (!member) return;
        this.store.enqueue({ projectId: member.projectId, memberId, kind: "system", text: formatSystem(this.store.renderText(ref)), wake });
        if (wake) void this.pump(memberId);
      },
      closed: () => this.closed,
    });
    // turns 는 이 로그인(사이트·GitHub)이나 브라우저를 부탁한 실행이다. 깬 턴의 보고가 그 실행이 받은 요청에 붙게 글에 적어 둔다.
    const wake = (memberId: string, text: string, turns: readonly string[]) => {
      const member = this.store.getMember(memberId);
      if (!member) return;
      this.store.enqueue({ projectId: member.projectId, memberId, kind: "system", text: text + heldRunLine(this.store, memberId, turns), wake: true, refId: wakeTurnsRef(turns) });
      queueMicrotask(() => { if (!this.closed) void this.pump(memberId); });
    };
    // 0.4.0(S7): GitHub 에 올리기·검사 결과·이슈. 켠 프로젝트만. 올리는 일은 대표가 누른 카드로만 한다.
    this.github = new GitHubLink({
      store: this.store, env: deps.githubEnv ?? worktreeEnv, merge: () => this.worktrees.mergeCtx(),
      writable: () => worktreeWritesAllowed(this.config.home, worktreeEnv), closed: () => this.closed,
      wakeLead: (projectId, text) => {
        const lead = this.store.getConductor(projectId);
        if (!lead || this.closed) return;
        this.store.enqueue({ projectId, memberId: lead.id, kind: "system", text, wake: true });
        void this.pump(lead.id);
      },
      tell: (memberId, text, wake) => {
        const member = this.store.getMember(memberId);
        if (!member || this.closed) return;
        this.store.enqueue({ projectId: member.projectId, memberId, kind: "system", text, wake });
        // 부르는 쪽의 거래가 끝난 뒤에 깨운다.
        if (wake) queueMicrotask(() => void this.pump(memberId));
      },
      asked: (lead, decision) => this.askedCard(lead, decision),
      askedConnect: (member, decision, inTurn) => this.askedCard(member, decision, inTurn), wake, ...(deps.githubLogin ? { loginTimings: deps.githubLogin } : {}),
      requireInProject: (projectId, ref) => this.requireInProject(projectId, ref),
      sendOwner: (projectId, req, note) => this.ownerFlows.sendGitHub(projectId, req, note),
    });
    this.siteBrowser = deps.siteLogin?.browser instanceof OwnBrowser ? deps.siteLogin.browser : null;
    const { browser: own = NO_BROWSER, aside = { ...NO_BROWSER, prepare: () => ({ ready: false as const, problem: "no_aside" as const }) }, agent, ...login } = deps.siteLogin ?? {};
    const choice = () => this.store.getSettings().webBrowser ?? { kind: "own" as const };
    this.chosenBrowser = new ChosenBrowser({ own, aside, choice });
    const sizes = new Map<string, { tokens: number; drops: number }>();
    this.browserTeam = this.siteBrowser && agent ? new BrowserTeam({
      browser: this.siteBrowser, agent, tell: wake, turnOf: memberId => executionAt(this.store, memberId, new Date().toISOString())?.runId ?? null,
      tight: async () => { const text = await runHostCommand(MEMORY_PRESSURE); return text !== null && parsePressure(text) === "critical"; },
      // 대화가 새로 열렸거나 압축되면 앞서 준 화면은 AI 에게 없다.
      // CLI 가 스스로 압축한 것은 서버가 모를 수 있어, 앞서 잰 문맥이 크게 준 것도 압축으로 본다.
      sessionKey: memberId => {
        const state = this.store.getContextState(memberId), done = state?.compaction, tokens = state?.measurement?.tokens ?? null, was = sizes.get(memberId) ?? { tokens: 0, drops: 0 };
        if (tokens !== null) { if (tokens < was.tokens * 0.7) was.drops++; was.tokens = tokens; sizes.set(memberId, was); }
        return `${this.store.memberRevisions(memberId).sessionGeneration}:${done && done.phase !== "queued" && done.phase !== "failed" ? done.id : ""}:${was.drops}`;
      },
      busy: memberId => { const member = this.store.getMember(memberId); return !!member && this.isBusy(member); },
    }) : null;
    agent?.onSettled(problem => this.browserTeam?.settled(problem));
    this.siteLogins = new SiteLogins({
      store: this.store, ...login, browser: this.chosenBrowser, choice,
      projectAt: folder => {
        const inside = (root: string) => folder === root || folder.startsWith(`${root}/`);
        const projectId = this.store.listAllWorktrees(["active", "closing", "kept"]).find(wt => inside(wt.path))?.projectId;
        return (projectId ? this.store.getProject(projectId) : this.store.listProjects().find(project => !!project.cwd && inside(project.cwd)))?.name ?? null;
      },
      asked: (lead, decision) => this.askedCard(lead, decision),
      // 끄는 중에 로그인이 끝나도 글은 적는다: 카드는 이미 닫혀, 적지 않으면 다시 켜져도 팀장이 깨지 않는다.
      tell: wake,
    });
    serverCards(this.store).register(siteLoginCardHandler(this.siteLogins));
    this.store.onDecision(decision => { if (decision.siteLogin?.state === "closed") queueMicrotask(() => { try { this.siteLogins.dropped(decision.id); } catch (e) { console.warn("[site-login] 기다리던 팀장에게 알리지 못했습니다:", (e as Error).message); } }); });
    const unblocks = new UnblockWatch(this.store);
    this.store.onDecision(decision => queueMicrotask(() => { if (this.closed) return; unblocks.decisionChanged(decision); noteOwnerAsked(this.store, decision); }));
    this.store.onDecision(decision => { if (decision.githubConnect?.state === "closed") queueMicrotask(() => { try { this.github.connect.dropped(decision.id); } catch (e) { console.warn("[github-login] 기다리던 직원에게 알리지 못했습니다:", (e as Error).message); } }); });
    this.store.worktreeWritable = () => worktreeWritesAllowed(this.config.home, worktreeEnv);
    this.terminal = new TerminalControl({
      store: this.store,
      config: this.config,
      timings: this.timings,
      closed: () => this.closed,
      coreRunner: () => this.runners.get("core"),
      loginState: deps.loginState ?? null,
      secretaryAiKnown: provider => this.secretaryAiKnown?.(provider),
      firstLead: () => this.secretaryAiState ? { leadCli: this.leadAi.shown() } : {},
      session: memberId => this.runtime(memberId),
      pendingLifecycle: memberId => this.pendingLifecycle(memberId),
      runnerOf: member => this.runnerOf(member),
      runnerMember: (member, project) => this.runnerMember(member, project),
      invalidateCoreMeasurement: member => this.invalidateCoreMeasurement(member),
      requireActive: project => this.requireActive(project),
      freshMemberSession: memberId => this.freshMemberSession(memberId),
      pump: memberId => this.pump(memberId),
    });
    this.notifier = deps.notifier ?? null;
    // K(E2): 허용하며 남긴 메모는 훅의 답에 실을 수 없어 팀장의 다음 입력으로 보낸다(결재와 묶지 않는다: 전달 실패가 카드를 다시 열지 않게).
    this.toolPermissions = new ToolPermissions({ store: this.store, notify: (title, body) => this.notifyInbox(title, body),
      deliverNote: (member, decision) => { this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "answer", text: formatAnswer(decision, this.store.secretaryModeOn(member.projectId)) }); void this.pump(member.id); },
      // 0.3.4: 훅 카드가 닫혀도 창이 남아 있으면 화면 카드로 잇는다. 읽지 못할 때만 터미널에서 답하라고 알린다.
      stillBlocked: member => void this.screenPrompts.open(member.id).then(open => { if (!open) this.notifyInbox(textRef("notice.approval_wait.title", { name: member.name }), textRef("notice.tool_card_unanswered")); }),
      geminiMode: member => this.geminiEffectiveMode(member) });
    this.screenPrompts = new ScreenPrompts({ member: id => this.store.getMember(id), cards: this.toolPermissions, settleMs: this.timings.blockedNoticeMs, sweepMs: this.timings.screenPromptSweepMs,
      read: async member => this.runtime(member.id).closing ? null : await this.runners.get(this.backendOf(member))?.screenPrompt?.(this.runnerMember(member, this.store.requireProject(member.projectId))) ?? null,
      guide: member => {
        this.notifyInbox(textRef("notice.approval_wait.title", { name: member.name }), textRef("notice.screen_in_terminal"));
        this.store.recordApprovalReminder(member.id);
      },
      answer: async (memberId, fingerprint, reply) => {
        const member = this.store.getMember(memberId);
        const runner = member && !this.runtime(memberId).closing ? this.runners.get(this.backendOf(member)) : null;
        if (!member || !runner?.answerScreenPrompt) return "gone";
        const project = this.store.requireProject(member.projectId);
        if (project.archived) return "gone";
        return this.withoutReader(memberId, () => runner.answerScreenPrompt!(this.runnerMember(member, project), fingerprint, reply));
      } });
    this.store.repairRejectedLimit();
    this.apiRecovery = new ApiRecovery({ ...deps.apiRecovery, store: this.store,
      notify: (projectId, text, alertOwner = true) => { const id = this.systemMessage(projectId, text); if (alertOwner) this.store.afterCommit(() => this.notifyInbox(textRef("notice.api_usage.title"), text)); return id; },
      pump: id => this.recheckMemberDelivery(id),
      inspect: async member => {
        if (member.status === "asleep" || member.status === "offline") throw new NoTerminalError();
        const runner = this.runners.get(this.backendOf(member));
        if (!runner?.usageLimitSnapshot) throw new Error("사용 한도 화면 판독을 지원하지 않습니다");
        return runner.usageLimitSnapshot(this.runnerMember(member, this.store.requireProject(member.projectId)));
      },
      dismiss: async (member, fingerprint) => {
        const runner = this.runners.get(this.backendOf(member));
        return runner?.dismissUsageLimit ? runner.dismissUsageLimit(this.runnerMember(member, this.store.requireProject(member.projectId)), fingerprint) : { ok: false, note: "창을 닫지 못했습니다" };
      },
      choices: (cli, limited, blocked) => this.usageSwitch.usageModelChoices(cli, limited, blocked),
      limitedModels: (member, raw) => this.usageSwitch.usageBlockedModels(member, raw),
      held: member => { if (member.kind === "secretary") this.aiAuto.held(member); },
      freed: memberId => this.aiAuto.freed(memberId),
      quiet: member => this.aiAuto.quiet(member),
      answers: memberIds => this.aiAuto.answers(memberIds),
      resumeCut: (member, previousId) => this.resumeLimitedSecretary(member, previousId),
      modelScoped: (cli, limited) => cli === "gemini" ? this.usageSwitch.geminiLimitScoped(limited.memberId) : modelScopedLimit(limited.raw),
    });
    this.serverUrl = deps.serverUrl ?? `http://127.0.0.1:${deps.config.port}`;
    const core = this.runners.get("core");
    this.coreSupervisor = core?.reattachOwned ? new CoreSupervisor({
      pollMs: this.timings.healthMs,
      retryMs: this.timings.healthMs,
      presence: async () => {
        if (!(core instanceof CoreRunner)) return (await core.available()).ok ? "owned" : "unknown";
        try {
          const hello = await coreRpc<CoreHello>(this.coreSocket(), "hello", { generation: 1 }, 1000);
          this.terminal.coreRefusedSince = null;
          this.terminal.noteEngine(hello);
          return hello.generation === 1 ? "owned" : "conflict";
        } catch (error) {
          this.terminal.noteEngine(null);
          this.terminal.noteCoreRefused(error instanceof CoreError && error.causeCode === "ECONNREFUSED");
          return coreAbsent(error) ? "absent" : "unknown";
        }
      },
      startOwned: () => ensureCoreServer({ coreBin: this.config.coreBin, socketPath: this.coreSocket(), session: "iamceo", stateDir: join(this.config.home, "core-state"), configDir: join(this.config.home, "core-config") }),
      reattachOwned: async watched => {
        const member = this.store.getMember(watched.id);
        if (!member || this.closed || this.runtime(watched.id).closing || this.runtime(watched.id).starting || this.runtime(watched.id).reopening || this.runtime(watched.id).pumping) return { outcome: "unknown", code: "mutation_in_progress" };
        const rt = this.runtime(member.id);
        const result = await core.reattachOwned!(this.runnerMember(member, this.store.requireProject(member.projectId)));
        if (result.outcome === "rejoined" && !this.closed && this.store.getMember(member.id)) {
          this.applyStarted(member.id, result.started);
          for (const journal of this.store.listPendingLifecycleJournals()) {
            if (journal.memberId === member.id && journal.intent === "start" && journal.identity.sessionGeneration === watched.sessionGeneration) this.finishLifecycle(journal, "confirmed", null, result.started.identity ?? this.identity(this.store.requireMember(member.id)));
          }
          const current = this.store.requireMember(member.id);
          if (current.fenceCode === "starting_unknown" || current.fenceCode === "core_reconnect_held") this.store.patchMember(member.id, { lastError: null });
          // 깨우다 결과를 놓친 기동이 실제로는 떠 있었다. 잠듦으로 두면 살아 있는 CLI 가 명부에서는 잠든 채 남는다.
          if (current.status === "asleep") this.settle(current);
          // 재시작으로 꺼진 줄 알았던 팀장의 터미널이 떠 있다. 서버가 다시 열다 결과를 놓친 것이면 이어 연 것으로 닫는다.
          const lost = this.store.getRestartWake(member.id);
          if (lost && lost.state !== "resumed") this.restartReopen.settleRestartWake(member.id, lost.state === "opening" ? "resumed" : "dropped");
          await this.reconcileExecutions(member.id);
        }
        const resolvedStart = this.resolveAbsentStart(member, result.outcome);
        // 한 번도 뜨지 못한 세션이다. 쉬는 중으로 두면 소유 미확인 관측 때문에 전달이 계속 멈춘다.
        if (resolvedStart && !member.paneId && !["asleep", "offline"].includes(member.status)) this.store.patchMember(member.id, { status: "offline" });
        // 엔진이 답했고 이 팀장의 터미널이 없다. 결과를 모르는 띄우기·끝내기가 없으면, 서버가 띄운 세션은 명부가 무엇이라 적혀 있든 꺼진 것이다.
        // 예전에는 터미널 칸이 비어 있고 상태가 '꺼짐'이 아니면(새 세션 띄우기가 확정 실패해 error 로 남은 팀장) 그대로 두어,
        // 소유 미확인 관측 때문에 전달이 영영 멈추고 깨우기도 아무 일을 하지 않았다. 잠든 팀장은 잠든 그대로 둔다.
        // 넘겨받은 명부(대표의 터미널에 세션이 살아 있을 수 있다)는 예전 조건 그대로다.
        if (result.outcome === "not_found" && !this.pendingLifecycle(member.id) && this.store.getMember(member.id)?.status !== "asleep" &&
            (member.paneId || member.status === "offline" || member.origin === "runner")) {
          if (member.paneId && !(await this.reconcileAbsentTerminal(member))) return { outcome: "unknown", code: "terminal_absence_unverified" };
          // 묻는 사이 다른 길(깨우기, 전달)이 이 팀장을 다시 열기 시작했으면 그쪽이 명부를 정한다.
          const current = this.store.getMember(member.id);
          if (current && current.status !== "asleep" && current.paneId === member.paneId && !rt.reopening && !rt.starting) {
            if (current.status !== "offline" || current.paneId) this.store.patchMember(member.id, { status: "offline", paneId: null });
            rt.turn = null;
            this.releaseSlots();
          }
        }
        if (resolvedStart) this.resolvedStarts.add(member.id);
        return result;
      },
      observed: state => {
        const member = this.store.getMember(state.memberId);
        if (!member || this.closed || state.code === "mutation_in_progress") return;
        const resolvedStart = this.resolvedStarts.delete(member.id);
        if (state.outcome === "not_found" && (member.status === "offline" || member.status === "asleep") && !member.paneId && !this.pendingLifecycle(member.id)) {
          if (member.status === "offline") this.absentCoreMembers.set(member.id, this.store.memberRevisions(member.id).sessionGeneration);
          // 사용 한도로 보류 중인 팀장은 한도 관측(앱의 '사용 한도 도달')을 남긴다. 지우면 앱이 '안 보임 · 새 지시가 오면 다시 엽니다'로 보였는데
          // 새 지시는 한도로 붙잡힌다. 터미널이 없다는 것은 엔진이 답해 확인됐다(verified). 보류가 풀리면 오류만 지워지고 펌프가 평소처럼 다시 연다.
          const usage = member.statusObservation?.error?.code === "usage_limit" && this.apiRecovery.usageLimited(member.id) ? member.statusObservation.error : null;
          this.store.patchMember(member.id, { statusObservation: usage ? { source: "core", observedAt: new Date().toISOString(), freshness: "stale", ownership: "verified", consecutiveFailures: 0, error: usage } : null });
          this.coreSupervisor?.unwatch(member.id);
          // 취소한 기동을 기다리던 전달이 있으면 다시 깨워 보낸다.
          if (resolvedStart && !this.recovering) void this.pump(member.id);
          return;
        }
        const setupError = state.outcome === "rejoined" && core instanceof CoreRunner ? core.observationState(member.id)?.setupError ?? null : null;
        this.store.patchMember(member.id, { statusObservation: this.executionObservation(member, { source: "core", observedAt: state.lastObservedAt === null ? null : new Date(state.lastObservedAt).toISOString(), freshness: state.outcome === "rejoined" ? "fresh" : "stale", ownership: state.outcome === "rejoined" ? "verified" : state.outcome === "conflict" ? "conflict" : "unknown", consecutiveFailures: state.failures, error: state.code ? { code: state.code, note: "소유 터미널을 다시 관측합니다. 후보가 여러 개면 자동 선택하거나 종료하지 않습니다" } : setupError }) });
        if (state.outcome === "rejoined" && !this.recovering) void this.pump(member.id);
      },
    }) : null;
    for (const runner of this.runners.values()) {
      runner.on((event) => {
        const member = this.store.getMember(event.memberId);
        if (member && member.backend && member.backend !== runner.kind) return;
        if (this.runtimes.get(event.memberId)?.closing && (event.type !== "status" || event.status === "gone")) return;
        this.queueRunnerEvent(event);
      });
    }
  }

  /** 팀장마다 온 순서대로 처리한다. */
  private queueRunnerEvent(event: RunnerEvent): void {
    const before = this.eventQueues.get(event.memberId);
    const pending = (before ? before.then(async () => {
      if (!this.closed) await this.measured(`runner:${event.type}`, () => this.onRunnerEvent(event));
    }) : this.measured(`runner:${event.type}`, () => this.onRunnerEvent(event))).catch((e) => console.error("실행기 이벤트 처리 오류:", event.type, e));
    this.eventQueues.set(event.memberId, pending);
    void pending.finally(() => { if (this.eventQueues.get(event.memberId) === pending) this.eventQueues.delete(event.memberId); });
  }

  private readonly turnEndRetries = new Set<ReturnType<typeof setTimeout>>();
  /**
   * 0.3.5(platform-7): 디스크가 가득 차 턴 끝을 하나도 적지 못했다. 그 턴을 '아직 끝을 못 본 것'으로 되돌리고 잠시 뒤 다시 처리한다. 예전에는 본 것으로만 남아
   * 같은 끝이 다시 와도 버렸고, 실행 기록이 '도는 중'으로 남았다. 그 사이 새 세션·새 턴이 시작됐으면 다시 온 끝은 onRunnerEvent 가 예전처럼 거른다.
   */
  private savingTurnEnd(event: Extract<RunnerEvent, { type: "turn_end" }>, write: () => void): void {
    try { write(); }
    catch (error) {
      if (isStorageFull(error) && event.turn != null) this.retryTurnEnd(event, event.turn);
      throw error;
    }
  }
  private retryTurnEnd(event: RunnerEvent, turn: number): void {
    const seen = this.observedTurns.get(event.memberId);
    if (seen?.ended === turn) this.observedTurns.set(event.memberId, { ...seen, ended: -1 });
    const timer = setTimeout(() => { this.turnEndRetries.delete(timer); if (!this.closed) this.queueRunnerEvent(event); }, this.timings.storageRetryMs ?? 5_000);
    timer.unref?.();
    this.turnEndRetries.add(timer);
  }

  /** Serve startup owns a private daemon; diagnostics remain read-only and shutdown leaves it alive. */
  async initializeRuntime(): Promise<void> {
    if (!this.runners.has("core")) return;
    if (this.coreSupervisor) {
      await this.coreSupervisor.tick();
      this.coreSupervisor.start();
    }
    await this.refreshConnection();
  }

  private coreSocket(): string { return this.config.coreSocket ?? join(this.config.home, "run", "core.sock"); }

  // ---- 터미널 직접 조작·실행 엔진 상태·런타임 정보: terminal-control.ts 가 맡는다 ----
  /** 실행 엔진 상태. 아직 한 번도 확인하지 못했거나 엔진이 없는 실행 방식이면 null. */
  engineStatus(): EngineStatus | null {
    return this.terminal.engineStatus();
  }

  onTerminalLeaseEnded(ended: (memberId: string, leaseId: string | null) => Promise<void>): () => void {
    return this.terminal.onTerminalLeaseEnded(ended);
  }

  onTerminalStreamShutdown(close: () => Promise<void>): () => void {
    return this.terminal.onTerminalStreamShutdown(close);
  }

  terminalStreamInfo(memberId: string): Promise<{ cols: number; rows: number }> {
    return this.terminal.terminalStreamInfo(memberId);
  }

  terminalStreamLease(memberId: string): ReturnType<TerminalControl["terminalStreamLease"]> {
    return this.terminal.terminalStreamLease(memberId);
  }

  renewTerminalStreamLease(memberId: string, leaseId: string): number {
    return this.terminal.renewTerminalStreamLease(memberId, leaseId);
  }

  noteTerminalInputStarted(memberId: string): void { this.terminal.noteTerminalInputStarted(memberId); }

  /** 다른 기기가 지난 내용을 보고 있으면 그 화면을 맨 아래로 돌려놓고 답한다. 직접 입력 중이면 그대로 두어 실행기가 거절한다. */
  private async withoutReader<T>(memberId: string, answer: () => Promise<T>): Promise<T> {
    if (!(await this.terminal.yieldReading(memberId))) return answer();
    await Bun.sleep(150); // CLI 가 맨 아래 화면을 다시 그릴 틈. 올라간 화면을 읽으면 창이 바뀐 것으로 본다.
    try { return await answer(); } finally { this.terminal.resumeAfterReading(memberId); }
  }

  terminalStreamInput(memberId: string, write: () => void): Promise<void> {
    return this.terminal.terminalStreamInput(memberId, write);
  }

  terminalControl(memberId: string, action: TerminalControlAction): Promise<TerminalControlResult> {
    return this.terminal.terminalControl(memberId, action);
  }

  runtimeInfo(): Promise<RuntimeInfo> {
    return this.terminal.runtimeInfo();
  }

  /** 접속 코드·토큰이 있는 폴더. file 도구가 읽지 못하게 막는다. */
  get dataDir(): string {
    return this.config.home;
  }

  get protectedFileRoots(): string[] {
    // config 에는 따로 정한 Gemini(Antigravity CLI) 자료 폴더(geminiHome)도 있다. configuredSecretRoots 가 함께 막는다(기본 자리 ~/.gemini 는 늘 막혀 있다).
    return configuredSecretRoots(this.config).concat(configuredSecretRoots(this.providerHomes ?? {}));
  }

  /** file 도구가 원본을 복사해 두는 곳. */
  get uploadsDir(): string {
    return join(this.config.home, "uploads");
  }

  /** 서버가 실제 포트로 뜬 뒤 부른다. MCP 설정 파일에 들어간다. */
  setServerUrl(url: string): void {
    this.serverUrl = url;
  }

  private identity(member: Member): RunnerTerminalIdentity {
    const runner = this.runners.get(this.backendOf(member));
    return (runner instanceof CoreRunner ? runner.observationState(member.id)?.identity : null) ?? { terminalId: member.paneId, sessionId: member.sessionId, sessionGeneration: this.store.memberRevisions(member.id).sessionGeneration, process: null };
  }

  private pendingLifecycle(memberId: string): LifecycleJournal | undefined {
    const generation = this.store.memberRevisions(memberId).sessionGeneration;
    return this.store.listPendingLifecycleJournals().find(j => j.memberId === memberId && j.identity.sessionGeneration === generation);
  }

  private watchesCore(member: Member, project: Project): boolean {
    return member.backend === "core" && member.origin !== "manual" && !project.archived && !this.coreAbsenceConfirmed(member) &&
      (member.status !== "asleep" || this.pendingLifecycle(member.id)?.intent === "start");
  }

  /**
   * 결과를 모르는 기동(start) 저널은 터미널이 나타나야만 닫혔다. 끝내 안 나타나면 그 직원은 깨우기·재우기·전달이
   * 모두 막힌 채 남았다. core 가 답했고 이 직원 라벨의 터미널이 없다는 관측이 유예 시간 뒤에도 두 번 이어지면
   * '뜨지 않음'으로 닫는다. 뒤늦게 터미널이 나타나도 다음 기동이 라벨로 먼저 찾아 붙으므로 둘이 되지 않는다.
   */
  private resolveAbsentStart(member: Member, outcome: RunnerReattachResult["outcome"]): boolean {
    const journal = this.pendingLifecycle(member.id);
    if (outcome !== "not_found" || journal?.intent !== "start") { this.absentStarts.delete(member.id); return false; }
    const seen = (this.absentStarts.get(member.id) ?? 0) + 1;
    this.absentStarts.set(member.id, seen);
    // prepared 는 기동 요청을 보내기 전이다. 이 프로세스가 지금 띄우는 중이 아니면(호출부가 확인) 보낸 적이 없다.
    if (seen < 2 || journal.phase !== "prepared" && Date.now() - Date.parse(journal.updatedAt) < this.timings.startGraceMs) return false;
    this.absentStarts.delete(member.id);
    this.finishLifecycle(journal, "refused", "소유 터미널이 생기지 않았습니다");
    const runner = this.runners.get("core");
    if (runner instanceof CoreRunner) runner.forgetUnknownStart(member.id);
    const current = this.store.requireMember(member.id);
    if (current.fenceCode === "starting_unknown") this.store.patchMember(member.id, { lastError: null });
    this.store.appendActivity(member.id, "system", textRef("activity.start_cancelled"));
    return true;
  }

  private prepareLifecycle(member: Member, intent: LifecycleJournal["intent"]): LifecycleJournal {
    const before = this.pendingLifecycle(member.id);
    if (before) {
      if (before.intent !== intent) throw new ApiError(409, "미확정 세션 작업을 먼저 확인해야 합니다", "lifecycle_unresolved");
      return before;
    }
    const at = new Date().toISOString();
    const run = this.store.listPendingExecutions().find(r => r.memberId === member.id);
    const entry: LifecycleJournal = { operationId: randomUUID(), memberId: member.id, projectId: member.projectId, intent, phase: "prepared", identity: this.identity(member), runId: run?.runId ?? null, deliveryIds: run?.deliveryIds ?? [], baseline: null, reason: null, exitCode: null, createdAt: at, updatedAt: at };
    this.store.saveLifecycleJournal(entry);
    return entry;
  }

  private finishLifecycle(entry: LifecycleJournal, phase: LifecycleJournal["phase"], reason: string | null, identity = entry.identity): void {
    this.store.saveLifecycleJournal({ ...entry, phase, reason, identity, updatedAt: new Date().toISOString() });
  }

  /** gate: 비서의 문(secretary-gate.ts)과 본사 AI·PM 의 처음 AI(lead-ai.ts). passed 는 문을 지난 뒤의 부름, picked 는 대표가 방금 이 AI 로 바꾼 부름이다. */
  private async startManaged(member: Member, project: Project, resume: boolean, prepared?: LifecycleJournal, gate?: "passed" | "picked"): Promise<GatedStart> {
    this.requireActive(this.store.requireProject(project.id));
    if (member.kind === "secretary" && this.secretaryGate.on && gate !== "passed") {
      return this.secretaryGate.start(member, gate === "picked", ready => this.startManaged(ready, project, resume && ready.cli === member.cli, prepared, "passed"));
    }
    if ((member.kind === "root" || member.kind === "conductor") && gate !== "passed" && this.leadAi.picks(project.id)) {
      const ready = await this.leadAi.ready(member);
      const started = await this.startManaged(ready, project, resume && ready.cli === member.cli, prepared, "passed");
      return ready === member ? started : { ...started, applied: this.desiredConfig(ready) };
    }
    const previous = this.pendingLifecycle(member.id);
    if (previous && (previous.operationId !== prepared?.operationId || previous.phase !== "prepared")) throw new CoreError("starting_unknown", "미완료 생성 의도가 있어 소유 라벨로 확인하는 중입니다");
    const entry = prepared ?? this.prepareLifecycle(member, "start");
    const runner = this.runnerOf(member);
    this.finishLifecycle(entry, "started", null);
    // 실행기에 넘기기 전의 실패(보관·실행 꺼짐, 실행 파일 쓰기)는 터미널을 만들었을 수 없다.
    let launched = false;
    try {
      this.requireActive(this.store.requireProject(project.id));
      // 0.3.0(W6): CLI 를 띄우는 길 여섯이 모두 여기를 지난다. 작업본 기록이 없으면 잠금 없이 바로 돌아간다(지금 그대로).
      // 있으면 잠금 안에서 폴더를 확인하거나 같은 경로에 다시 만들고 worktreeHold 를 세운다(아래 finally 에서 내린다). 실패면 다른 폴더로 띄우지 않는다.
      // 기록이 없으면 await 도 끼우지 않는다(기동 순서·시간이 지금과 글자 그대로 같다).
      // 0.3.1(재실측 문제 16): 비서 모드·작업본을 켠 프로젝트의 저장소가 팀장의 작업 자리(.iamceo/)를 무시하게 한다(기다리지 않는다, 폴더마다 한 번).
      void this.worktrees.ensureScratchExcluded(project);
      if (this.store.getWorktreeForMember(member.id)) {
        try {
          await this.worktrees.ensureReady(member);
          // 0.4.0: 폴더를 붙여 받은 팀장이 새 세션으로 시작한다. 이을 대화가 없으니 처음부터 그 폴더에서 연다.
          const wt = this.store.getWorktreeForMember(member.id);
          if (!resume && wt?.state === "active" && member.cwd !== wt.path && !this.worktrees.sharedFor(member.id)) { member = this.store.patchMember(member.id, { cwd: wt.path }); await this.worktrees.noteMovedIn(member.id); }
        }
        catch (error) {
          if (error instanceof ApiError && ["worktree_missing", "worktree_low_disk", "worktree_busy"].includes(error.code) && this.store.getMember(member.id)) {
            this.store.patchMember(member.id, { status: "offline", lastError: error.message });
          }
          throw error;
        }
      }
      this.absentCoreMembers.delete(member.id);
      const interjectBefore = this.beginInterjectLaunch(member);
      this.runtime(member.id).addressLaunch = this.ownerAddressRole(member).OWNER_ADDRESS ?? null;
      this.runtime(member.id).memoryLaunch = memoriesHash(this.store, member);
      // 0.5.0: 사람이 고르지 않은 모델을 지금 계정이 못 쓰면 쓸 수 있는 모델로 띄운다. 부른 쪽이 미리 적어 둔 설정 대신 실제로 띄운 설정을 적용 기록에 남긴다.
      const applied = this.refusals.prepare(member, member.cwd) ? this.desiredConfig(member) : null;
      const target = this.launchMember(member, project), opts = { ...this.writeRunFiles(member, project, resume), operationId: entry.operationId };
      // 앞 터미널을 이어 띄웠다는 표식은 그 터미널의 것이다. 띄우는 사이에 온 사건을 새 터미널의 것으로 읽지 않는다(applyStarted 가 다시 적는다).
      this.runtime(member.id).resumedConversation = null;
      const started = await this.pumpWait(member.id, this.runtime(member.id).closing ? "sync_config.start" : ["offline", "asleep"].includes(member.status) ? "reopen" : "start_session", () => { launched = true; return runner.start(target, opts); }, runner);
      if (!this.store.getMember(member.id)) return started;
      if (started.rejoined) this.keepInterjectCode(member.id, interjectBefore);
      const identity = started.identity ?? { ...entry.identity, sessionId: started.sessionId, terminalId: started.paneId };
      this.finishLifecycle(entry, "confirmed", null, identity);
      return applied ? { ...started, applied } : started;
    } catch (error) {
      this.runtime(member.id).interjectLaunch = this.runtime(member.id).addressLaunch = this.runtime(member.id).memoryLaunch = null;
      const unknown = launched && (!(error instanceof CoreError) || error.uncertain || ["starting_unknown", "conflict", "unknown"].includes(error.kind));
      this.finishLifecycle(entry, unknown ? "unknown" : "refused", (error as Error).message.slice(0, 500));
      if (unknown) {
        this.store.patchMember(member.id, { lastError: startingUnknownNote((error as Error).message), fenceCode: "starting_unknown" });
        this.coreSupervisor?.watch(this.runnerMember(this.store.requireMember(member.id), project));
      }
      throw error;
    } finally {
      const rt = this.runtimes.get(member.id);
      if (rt?.worktreeHold) rt.worktreeHold = false;
    }
  }

  private async stopManaged(member: Member, intent: "sleep" | "close" | "archive" | "fresh_session", whileWorking: boolean): Promise<void> {
    const lease = this.store.inputState(member.id).lease;
    if (lease && lease.identity.terminalId === member.paneId) throw new ApiError(409, "직접 조작권이 유효한 동안 세션을 종료할 수 없습니다", "terminal_lease_active");
    const entry = this.prepareLifecycle(member, intent);
    this.finishLifecycle(entry, "started", whileWorking ? "while_working:" : "idle_only:");
    try {
      await this.pumpWait(member.id, this.runtime(member.id).pumpStage === "sync_config" ? "sync_config.stop" : "stop_session", () => this.runnerOf(member).stop(this.runnerMember(member, this.store.requireProject(member.projectId)), { whileWorking }), this.runnerOf(member));
      // Final state and the confirmation share a transaction at the caller.
    } catch (error) {
      const refused = (error instanceof CoreError && !error.uncertain) || error instanceof ApiError;
      this.finishLifecycle(entry, entry.phase !== "unknown" && refused ? "refused" : "unknown", `${whileWorking ? "while_working" : "idle_only"}: ${(error as Error).message.slice(0, 500)}`);
      if (error instanceof CoreError && !error.uncertain && error.kind === "input_busy" && (error.reason === "close_screen_covered" || error.reason === "close_draft_typed")) throw new ApiError(409, ERROR_CODES[error.reason].ko, "close_draft_present", error.reason);
      if (error instanceof CoreError && !error.uncertain && error.kind === "input_busy") throw new ApiError(409, "입력칸에 글이 남아 있거나 입력 상태를 확인하지 못해 닫지 않았습니다. 터미널에서 지운 뒤 다시 시도하세요", "close_draft_present");
      if (error instanceof CoreError && !error.uncertain && error.kind === "busy") throw new ApiError(409, "실행 중인 일이나 미해결 입력이 있어 닫지 않았습니다. 터미널과 전달 결과를 확인해 주세요", "close_busy");
      throw error;
    }
  }

  private confirmStop(memberId: string): void {
    const journal = this.pendingLifecycle(memberId);
    if (journal && journal.intent !== "start") this.finishLifecycle(journal, "confirmed", null);
    this.coreSupervisor?.unwatch(memberId);
  }

  private recoverStops(): Promise<void> {
    this.stopRecovery ??= this.recoverStopsOnce().finally(() => { this.stopRecovery = null; });
    return this.stopRecovery;
  }

  private async recoverStopsOnce(): Promise<void> {
    for (const journal of this.store.listPendingLifecycleJournals()) {
      if (!["sleep", "close", "archive", "fresh_session"].includes(journal.intent)) continue;
      const member = this.store.getMember(journal.memberId);
      if (!member || this.store.memberRevisions(member.id).sessionGeneration !== journal.identity.sessionGeneration) continue;
      const rt = this.runtime(member.id);
      if (this.archiving.has(member.projectId) || rt.closing || rt.starting || rt.reopening || rt.pumping) continue;
      if (journal.intent === "fresh_session") {
        try { await this.recoverFreshStop(member, journal); }
        catch (error) { console.warn(`${member.name} 설정 변경 끝내기 확인 실패:`, (error as Error).message); }
        continue;
      }
      try {
        if (journal.intent === "close") await this.closeMember(member.id);
        else {
          await this.sleepMember(member.id, { force: journal.intent === "archive" || (journal.reason?.startsWith("while_working:") ?? false), recovering: true, ...(journal.intent === "archive" ? { holdAs: "archived" as const } : {}) });
          if (journal.intent === "archive" && !this.store.requireProject(member.projectId).archived) for (const d of this.store.listPending(member.id)) if (d.status === "held" && d.holdReason === "archived") this.hold(d, "asleep");
        }
        if (this.store.getMember(member.id)?.fenceCode === "stop_check_held") this.store.patchMember(member.id, { lastError: null });
      } catch (error) { this.store.patchMember(member.id, { lastError: stopCheckHeldNote((error as Error).message), fenceCode: "stop_check_held" }); }
    }
  }

  /**
   * 세션을 다시 열려고(설정·CLI 변경, 새 세션으로) 옛 터미널을 끝내다가 결과를 놓쳤다(fresh_session 미확정).
   * 끝내기가 확인돼야 다음 단계(설정 저장, 세션 교체)로 가므로 명부와 세션은 바뀌지 않은 채다.
   * 예전에는 이 의도를 닫는 자리가 없어, 그 팀장은 지시가 영영 대기하고 깨우기·재우기·설정 변경이 모두 막힌 채 남았다.
   * - 터미널이 끝났거나 엔진이 모른다고 확정해 답했다: 끝내기는 된 것이다. 의도를 확정하고 꺼짐으로 둔다(세션 ID 는 그대로).
   *   말을 걸거나 깨우면 같은 대화를 이어 연다(재시작으로 잃은 터미널이면 서버가 스스로 연다).
   * - 터미널이 살아 있고, 끝내기 요청에서 더 올 것이 없다(writeSettleMs): 끝내지 못한 것이다. 의도를 거절로 닫는다. 세션은 그대로 일한다.
   * - 엔진이 답하지 않는다: 아무것도 정하지 않고 다음 점검을 기다린다.
   * 하려던 변경은 어느 쪽이든 적용되지 않았다. 대표의 설정 변경은 그때 실패로 답했으니 다시 하면 되고, 직급 설정을 맞추던 것(syncConfig)은 다음 전달이 다시 한다.
   */
  private async recoverFreshStop(member: Member, journal: LifecycleJournal): Promise<void> {
    if (this.backendOf(member) !== "core" || !(this.runners.get("core") instanceof CoreRunner)) return;
    if (!member.paneId) {
      // 끝낼 터미널이 적혀 있지 않다. 끝낸 것이 없으니 의도만 닫는다.
      this.finishLifecycle(journal, "refused", "끝낼 터미널이 없습니다");
      void this.pump(member.id);
      return;
    }
    const probe = await this.probeOwnedTerminal(member);
    const rt = this.runtime(member.id);
    const current = this.store.getMember(member.id);
    if (this.closed || !current || current.paneId !== member.paneId || this.pendingLifecycle(member.id)?.operationId !== journal.operationId || rt.closing || rt.starting || rt.reopening) return;
    if (probe.state === "gone") {
      // 터미널에 묶인 상태 정리(releaseGoneTerminal)가 이 의도를 확정하고, 뒤이어 끊긴 실행과 재시작 표식을 정리한다.
      if (!(await this.reconcileAbsentTerminal(current, probe))) return;
      const after = this.store.getMember(member.id);
      if (after && after.paneId === member.paneId && !rt.reopening && !rt.starting) {
        this.store.patchMember(member.id, { status: "offline", paneId: null, ...this.subagentsDown(member.id) });
        rt.turn = null;
        this.releaseSlots();
      }
      if (!this.recovering) void this.pump(member.id);
      return;
    }
    if (probe.state !== "live" || Date.now() - Math.max(Date.parse(journal.updatedAt), this.startedAt) < this.timings.writeSettleMs) return;
    this.finishLifecycle(journal, "refused", "터미널이 그대로 살아 있습니다");
    this.store.appendActivity(member.id, "system", textRef("activity.reopen_live_stop"), `${journal.operationId}:live_stop`);
    if (!this.recovering) void this.pump(member.id);
  }

  /**
   * 명부에 적힌 터미널을 엔진에 한 번 묻는다. gone 은 엔진이 끝났다고 알렸거나(terminal 에 그 기록), 그 터미널을 모른다고 확정해 답한 것(terminal null)이다.
   * 엔진이 답하지 않거나 그 주소의 터미널이 이 팀장의 것이 아니면 unknown 이다: 사라졌다는 근거가 아니다.
   */
  private async probeOwnedTerminal(member: Member): Promise<{ state: "gone"; terminal: CoreTerminal | null } | { state: "live" | "unknown" }> {
    try {
      const terminal = await coreRpc<CoreTerminal>(this.coreSocket(), "terminal.get", { terminal: member.paneId! }, 1000);
      if (terminal.address !== member.paneId || terminal.labels?.["iamceo.member"] !== member.id || terminal.labels["iamceo.project"] !== member.projectId || terminal.labels["iamceo.cli"] !== member.cli || terminal.labels["iamceo.generation"] !== String(this.store.memberRevisions(member.id).sessionGeneration)) return { state: "unknown" };
      return terminal.state === "live" ? { state: "live" } : { state: "gone", terminal };
    } catch (error) {
      // 엔진이 답했고 그 터미널을 모른다: 엔진(또는 Mac)이 다시 시작되며 터미널이 사라졌다.
      return error instanceof CoreError && error.kind === "not_found" && !error.uncertain ? { state: "gone", terminal: null } : { state: "unknown" };
    }
  }

  /** probed: 방금 같은 터미널을 물어 얻은 답이 있으면 다시 묻지 않는다. */
  private async reconcileAbsentTerminal(member: Member, probed?: Awaited<ReturnType<Orchestrator["probeOwnedTerminal"]>>): Promise<boolean> {
    if (!(this.runners.get("core") instanceof CoreRunner)) {
      this.releaseGoneTerminal(member.id, member.paneId);
      this.endExecution(member, "interrupted", textRef("why.terminal_absent_rejoin"));
      return true;
    }
    const probe = probed ?? await this.probeOwnedTerminal(member);
    if (probe.state !== "gone") return false;
    // 실행을 끝내기 전에 정리한다. 받지 못한 것이 확인된 전달의 실행은 '중단'이 아니라 '넣지 못함'으로 닫혀 총괄에게 중단을 알리지 않고,
    // 받은 것이 확인된 전달의 실행은 끊긴 일로 다뤄진다(재시작이면 이어가기 글).
    this.releaseGoneTerminal(member.id, member.paneId);
    const terminal = probe.terminal;
    if (!terminal) {
      this.endExecution(member, "interrupted", textRef("why.terminal_absent"), null, undefined, this.restartReopen.noteRestartLoss(member, "terminal_absent"));
      return true;
    }
    const run = this.store.listPendingExecutions().find(r => r.memberId === member.id);
    const settled = ["idle", "done"].includes(terminal.status?.state ?? "") && run?.turn !== null && run?.turn !== undefined && (terminal.turn ?? -1) > run.turn;
    const result = terminal.status?.state === "error" ? "error" : settled ? "success" : "interrupted";
    const lost = restartLossOf(terminal.reason, terminal.exit_code);
    this.endExecution(member, result, terminal.reason ?? terminal.status?.msg ?? textRef("why.terminal_ended"), terminal.exit_code ?? null, terminal.turn, lost !== null && this.restartReopen.noteRestartLoss(member, lost));
    const detail = exitDetail(terminal.reason, terminal.exit_code);
    if (member.lastError !== detail) this.store.appendActivity(member.id, result === "success" || endedByRestart(terminal.reason) ? "system" : "error", exitActivity(terminal.reason, terminal.exit_code));
    // 한도로 보류 중인 팀장의 표시는 남긴다. 종료 사유는 위에서 활동에 남겼다.
    if (!this.keepsUsageNote(this.store.requireMember(member.id))) this.store.patchMember(member.id, { lastError: result === "success" ? null : detail.slice(0, 500) });
    return true;
  }

  /**
   * 터미널의 사라짐이 확정되는 순간, 그 터미널에 묶여 있던 미확정 상태를 한곳에서 정리한다.
   * 부르는 자리는 둘이다: 재결합 조회에서 부재를 확인했을 때(reconcileAbsentTerminal)와 실행기가 종료를 알렸을 때(onRunnerEvent 의 gone).
   * 확정의 기준은 엔진의 답이다. 터미널이 끝났다고 알렸거나, 그 터미널을 모른다고 확정해 답했다. 엔진이 답하지 않는 것은 확정이 아니어서
   * 그때는 부르지 않고 아래 상태가 모두 그대로 남는다(살아 있을 수 있는 터미널에 대한 보수적 동작은 바뀌지 않는다).
   *
   * 예전에는 상태마다 따로 풀었고 푸는 자리가 대부분 '터미널에 붙어야' 돌아서, 보류라 못 열고 못 열어 보류를 못 푸는 순환이 생겼다.
   * - 끝내기 결과 모름: 설정 변경으로 다시 열던 끝내기(fresh_session)는 끝난 것으로 확정한다. 재우기·닫기·보관은 recoverStops 가 마저 한다.
   * - 전달: 받았는지 모르는 봉투를 세션 기록으로 판정한다(DeliveryRecovery.settleGoneTerminal). 그 봉투의 실행 기록도 맞춘다.
   * - 압축: 그 터미널이 받은 미확정 압축을 닫는다(releaseOrphanCompact).
   * - 조작 결과 모름: 병렬 설정 명령의 확인 보류를 푼다.
   * - 조작권: 그 터미널의 조작권을 지운다.
   * 한 가지가 실패해도 나머지는 정리한다. 여러 번 불러도 결과가 같다(종료 이벤트와 뒤따르는 재결합 조회가 같은 터미널로 한 번씩 부른다).
   */
  private releaseGoneTerminal(memberId: string, terminalId: string | null): void {
    if (!terminalId) return;
    const steps: [string, (member: Member) => void][] = [
      ["끝내기", member => this.confirmGoneStop(member, terminalId)],
      ["전달", member => this.settleGoneDeliveries(member, terminalId)],
      ["압축", member => this.releaseOrphanCompact(member.id, terminalId)],
      ["조작 결과", member => this.releaseGoneControl(member, terminalId)],
      ["조작권", member => this.releaseGoneLease(member, terminalId)],
    ];
    for (const [what, step] of steps) {
      const member = this.store.getMember(memberId);
      if (!member || this.backendOf(member) !== "core") return;
      try { step(member); } catch (e) { console.error(`사라진 터미널에 묶인 상태 정리 실패(${what}):`, memberId, (e as Error).message); }
    }
  }

  private confirmGoneStop(member: Member, terminalId: string): void {
    const journal = this.pendingLifecycle(member.id);
    if (!journal || journal.intent === "start" || (journal.identity.terminalId !== null && journal.identity.terminalId !== terminalId)) return;
    if (journal.intent !== "fresh_session") {
      // 재우기·닫기·보관은 대기열 보류와 명부 정리가 따라온다. 끝내기를 마저 확인하는 복구가 한다(이제 끝내기가 곧바로 확인된다).
      setImmediate(() => { if (!this.closed && !this.recovering) void this.recoverStops().catch(e => console.warn("끝내기 확인 복구 실패:", (e as Error).message)); });
      return;
    }
    this.finishLifecycle(journal, "confirmed", "터미널이 끝난 것을 확인했습니다");
    this.store.appendActivity(member.id, "system", textRef("activity.reopen_gone_stop"), `${journal.operationId}:gone_stop`);
  }

  private settleGoneDeliveries(member: Member, terminalId: string): void {
    const settled = this.deliveryRecovery.settleGoneTerminal(member.id, terminalId);
    if (!settled.received.length && !settled.requeued.length) return;
    // 넣지 못한 것이 확인된 봉투의 실행은 '넣지 못함'으로 닫고, 받은 것이 확인된 봉투의 실행은 받은 것으로 적는다.
    this.reconcileRejectedExecutions();
    for (const run of this.store.listPendingExecutions()) if (run.memberId === member.id && run.identity.terminalId === terminalId) this.settleRecoveredStart(member, run, { turn: null, state: null });
  }

  private releaseGoneControl(member: Member, terminalId: string): void {
    // 결과를 모르는 병렬 설정 명령은 그때의 터미널에 들어갔다. 지금 터미널이 따로 있으면 그 보류는 지금 터미널의 것이다.
    if (member.paneId && member.paneId !== terminalId) return;
    const parallel = this.store.deferredMemberConfig(member.id)?.signature === `parallel_unknown:${this.store.memberRevisions(member.id).sessionGeneration}`;
    const noted = member.fenceCode === "control_unknown";
    if (!parallel && !noted) return;
    this.store.transaction(() => {
      if (parallel) this.store.clearDeferredMemberConfig(member.id);
      if (noted) this.store.patchMember(member.id, { lastError: null });
      this.store.appendActivity(member.id, "system", textRef("activity.parallel_released"));
    });
  }

  private releaseGoneLease(member: Member, terminalId: string): void {
    const leaseId = this.store.removeLeaseOfTerminal(member.id, terminalId);
    if (!leaseId) return;
    this.store.appendActivity(member.id, "system", textRef("activity.lease_released"), `${leaseId}:gone_lease`);
    // 그 조작권으로 붙어 있던 화면 연결을 닫게 한다. 터미널이 이미 없으니 결과를 기다리지 않는다.
    for (const ended of this.terminal.terminalLeaseListeners) void ended(member.id, leaseId).catch(() => {});
  }

  private async reconcileExecutions(memberId?: string): Promise<void> {
    for (const run of this.store.listPendingExecutions()) {
      if (memberId && run.memberId !== memberId) continue;
      const member = this.store.getMember(run.memberId);
      if (!member || this.store.memberRevisions(member.id).sessionGeneration !== run.identity.sessionGeneration) continue;
      const runner = this.runners.get(this.backendOf(member));
      const observed = runner instanceof CoreRunner ? runner.observationState(member.id) : null;
      if (!runner || !observed || observed.failures || observed.identity.terminalId !== run.identity.terminalId) continue;
      if (this.settleRecoveredStart(member, run, observed)) continue;
      if (this.replayMissedTurnEnd(member, run, runner as CoreRunner)) continue;
      const observation = this.executionObservation(member, { source: "core", observedAt: observed.observedAt, freshness: "fresh", ownership: "verified", consecutiveFailures: 0, error: observed.setupError });
      if (observation.error?.code === "progress_stalled" || observation.error?.code === "start_stalled" ||
          member.statusObservation?.error?.code === "progress_stalled" || member.statusObservation?.error?.code === "start_stalled") {
        this.store.patchMember(member.id, { statusObservation: observation });
      }
    }
  }

  /**
   * 닫는 중(잠재우기·설정 재적용이 거절로 끝나는 사이)에 온 이벤트는 버려지고, 코어는 상태가 바뀔 때만 다시 알린다.
   * 그 사이 턴이 끝났으면 실행 기록과 rt.turn 이 '일하는 중'으로 남아 그 직원의 전달이 모두 멈춘다.
   * 시간으로 끝내지 않는다: 관측이 이미 더 뒤의 종결 turn 을 보이고, 처리 중이거나 줄 선 이벤트가 없을 때만 놓친 종료를 평소 경로로 처리한다.
   */
  private replayMissedTurnEnd(member: Member, run: ExecutionJournal, runner: CoreRunner): boolean {
    const rt = this.runtime(member.id);
    if (this.closed || rt.closing || rt.pumping || rt.starting || rt.reopening || this.eventQueues.has(member.id) || runner.isBusy(member.id) || (rt.turn && rt.turn.kind !== "work")) return false;
    const observed = runner.observationState(member.id);
    if (!observed || observed.failures || observed.identity.terminalId !== run.identity.terminalId) return false;
    // 한도 창·설정 창 앞이거나 장애·한도로 멈춰 둔 직원의 턴은 '성공한 종료'로 보지 않는다.
    if (observed.setupError || this.apiRecovery.holdReason(member.id)) return false;
    if (run.turn === null || observed.turn === null || observed.turn <= run.turn || !["idle", "done"].includes(observed.state ?? "")) return false;
    const replay = this.onRunnerEvent({ type: "turn_end", memberId: member.id, finalText: "", isError: false, reason: "재관측으로 놓친 턴 종료를 확인했습니다",
      terminalId: observed.identity.terminalId, sessionGeneration: observed.identity.sessionGeneration, turn: observed.turn, observedAt: observed.observedAt })
      .catch(e => console.error("실행기 이벤트 처리 오류:", "turn_end", e));
    // 뒤따르는 실제 이벤트가 이 처리와 겹치지 않게 같은 줄에 세운다. 이어지는 전달까지 기다리느라 건강 확인을 붙잡지는 않는다.
    this.eventQueues.set(member.id, replay);
    void replay.finally(() => { if (this.eventQueues.get(member.id) === replay) this.eventQueues.delete(member.id); });
    return true;
  }

  /** Compose observation and execution evidence atomically. A successful reattach is not new output:
   * publishing its bare error:null used to erase the quiet-run advisory until the next reconciliation.
   * The same 20s threshold and execution timestamps apply to every observation writer. */
  private executionObservation(member: Member, observation: NonNullable<Member["statusObservation"]>, status: string = member.status): NonNullable<Member["statusObservation"]> {
    if (this.apiRecovery?.holdReason(member.id) && ["network_outage", "usage_limit"].includes(member.statusObservation?.error?.code ?? "") && !observation.error) return { ...observation, error: member.statusObservation!.error };
    // 0.4.0(S3): 빌드 차례를 기다리는 중이면 출력이 없는 것이 정상이다.
    if (this.builds.waitOf(member.id)) return observation;
    if (observation.source !== "core" || observation.freshness !== "fresh" || observation.ownership !== "verified" || observation.error || ["blocked", "waiting"].includes(status)) return observation;
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    let run = this.store.listPendingExecutions().find(run => run.memberId === member.id && run.identity.sessionGeneration === generation && run.identity.terminalId === member.paneId);
    if (!run) return observation;
    // 0.2.7(D2-5): core 는 상태가 바뀔 때만 알려, 일하는 동안의 진전이 실행 기록에 남지 않았다(20초 넘는 턴 거의 모두에 '화면 출력 없이 N분째').
    // CLI 가 세션 기록에 줄을 더한 때를 진전으로 적는다. 진전 표시에만 쓰고 턴 끝·입력 판정에는 쓰지 않는다.
    const runner = this.runners.get(this.backendOf(member));
    const written = run.startedAt && runner instanceof CoreRunner ? runner.logWrittenAt(member.id) : null;
    if (written && this.noteRunProgress(member, written)) run = this.store.getExecutionJournal(run.runId) ?? run;
    const since = run.lastProgressAt ?? run.startedAt ?? run.inputReceivedAt ?? run.createdAt;
    if (!(Date.now() - Date.parse(since) >= 20_000)) return observation;
    const code = run.startedAt ? "progress_stalled" : "start_stalled";
    return { ...observation, error: { code, note: `업무 ${run.runId}의 ${run.startedAt ? "진전" : "시작"}을 재관측 중입니다. 마지막 근거 ${since}. 소유 터미널과 업무 기록을 확인하세요. 시간만으로 입력·Enter·중단하지 않습니다` } };
  }

  /**
   * 0.2.7(D2-5): 그 팀장의 이 세대에서 이미 시작한(running) 업무의 마지막 진전을 at 으로 앞당긴다(더 앞이거나 시작 전이면 그대로). 바꿨으면 true.
   * 근거: 그 팀장의 MCP 도구 호출(status·post·file·ask …), 세션 기록이 마지막으로 쓰인 때. 시작(startedAt)은 바꾸지 않는다.
   */
  private noteRunProgress(member: Member, at: string): boolean {
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    let changed = false;
    for (const run of this.store.listPendingExecutions()) {
      if (run.memberId !== member.id || run.identity.sessionGeneration !== generation || run.phase !== "running" || !run.startedAt) continue;
      // 5초보다 잘게는 적지 않는다(도구를 몰아 부를 때마다 실행 기록을 쓰지 않는다). '진전 없음'의 기준 20초에는 넉넉하다.
      if (at < run.startedAt || (run.lastProgressAt && Date.parse(at) - Date.parse(run.lastProgressAt) < 5_000)) continue;
      this.store.saveExecutionJournal({ ...run, lastProgressAt: at, updatedAt: new Date().toISOString() });
      changed = true;
    }
    return changed;
  }

  /** 0.2.7(D2-5): 팀장이 MCP 도구를 불렀다(일하는 CLI 의 진전). 마지막 진전을 지금으로 적고, 걸려 있던 '진전 없음' 표시를 곧바로 다시 잰다. */
  private noteToolProgress(member: Member): void {
    const turn = this.runtimes.get(member.id)?.turn;
    if (turn) turn.tooled = true;
    try {
      if (!this.noteRunProgress(member, new Date().toISOString())) return;
      const current = this.store.getMember(member.id);
      const observation = current?.statusObservation;
      if (!current || observation?.error?.code !== "progress_stalled") return;
      const next = this.executionObservation(current, { ...observation, error: null });
      if (next.error?.code !== "progress_stalled") this.store.patchMember(current.id, { statusObservation: next });
    } catch (e) { console.error("도구 호출 진전 기록 실패:", member.id, e); }
  }

  /**
   * A write whose reply was lost (daemon killed mid-send, real 2026-11-07 run) leaves its run in "starting". Once
   * delivery recovery proves receipt from the CLI's own log, the run is received; the turn counter observed just
   * before the write is the comparison point. A quiet CLI past that counter means the input's turn already ended
   * while we were away: close it as success (which also asks for a missing report). Without that counter the run
   * stays received and fenced: elapsed time alone never ends it.
   */
  private settleRecoveredStart(member: Member, run: ExecutionJournal, observed: { turn: number | null; state: string | null }): boolean {
    // 응답을 잃어 결과를 모른 채(unknown) 남은 실행도 같다: 같은 프로세스가 그렇게 적어 둔 뒤 재시작하면 턴 끝 이벤트는 다시 오지 않는다.
    if (!["starting", "unknown"].includes(run.phase) || run.inputReceivedAt || !run.deliveryIds.length) return false;
    const dispatch = this.store.getDispatch(run.runId);
    if (!dispatch || dispatch.transportState === "rejected" || !run.deliveryIds.every(id => this.store.getDelivery(id)?.status === "delivered")) return false;
    const at = new Date().toISOString(), base = dispatch.baseline.turn ?? null;
    this.store.saveExecutionJournal({ ...run, phase: "received", inputReceivedAt: at, turn: base, reason: run.reason ?? "receipt_from_log", updatedAt: at });
    if (base !== null && observed.turn !== null && observed.turn > base && ["idle", "done"].includes(observed.state ?? "")) {
      this.endExecution(member, "success", "입력 응답은 끊겼지만 CLI 기록으로 수신을 확인했고, 그 턴이 끝난 것을 확인했습니다", null, observed.turn);
      this.runtime(member.id).turn = null;
      this.releaseSlots();
    }
    return true;
  }

  private completedReportSince(member: Member, since: string): boolean {
    let cursor: string | undefined;
    do {
      const opts = { scope: { kind: "member" as const, memberId: member.id }, cursor, limit: 200 };
      const page = this.store.requireProject(member.projectId).archived ? this.store.listArchiveMessagePage(member.projectId, opts) : this.store.listMessagePage(member.projectId, opts);
      if (page.items.some(message => message.memberId === member.id && !message.mine && message.at >= since && ["완료", "답변"].includes(message.kind))) return true;
      if (!page.nextCursor || !page.items.some(message => message.at >= since)) return false;
      cursor = page.nextCursor;
    } while (cursor);
    return false;
  }

  /**
   * restartLost: 재시작으로 터미널을 잃었고 서버가 그 팀장을 스스로 다시 연다(noteRestartLoss 가 참). 그때 끊긴 실행은 여기서 알리지 않고
   * 표식에 적어 둔다. 다시 열면 이어가기 글을 넣고, 못 열면 그때 예전처럼 총괄에게 알린다(settleRestartWake). 어느 쪽이든 실행마다 한 번이다.
   */
  private endExecution(member: Member, result: "success" | "error" | "interrupted", why: string | ServerTextRef | null, exitCode: number | null = null, turn?: number | null, restartLost = false, except?: ReadonlySet<string>): void {
    const at = new Date().toISOString();
    // 0.2.6 Y 리뷰: 서버가 정한 사유는 코드로 받는다. 실행 기록(journal)과 판정에는 지금처럼 한국어 문장을, 대화의 중단 글에는 코드를 쓴다.
    const reason = why === null || typeof why === "string" ? why : mustRender(why, "ko");
    this.store.transaction(() => {
      for (const run of this.store.listPendingExecutions().filter(r => r.memberId === member.id && r.identity.sessionGeneration === this.store.memberRevisions(member.id).sessionGeneration)) {
        if (except?.has(run.runId)) continue;
        const reported = this.completedReportSince(member, run.createdAt);
        const outcome = result === "interrupted" && reported ? "success" : result;
        this.store.saveExecutionJournal({ ...run, turn: turn ?? run.turn, phase: outcome === "interrupted" ? "interrupted" : "ended", result: outcome, reason, exitCode, endedAt: at, updatedAt: at });
        this.store.finishDelegationAck(member.id, run.runId);
        noteTurnEnded(this.store, member, run);
        if (result === "error" && ["network", "usage_limit"].includes(this.turnErrorKind(member, reason ?? ""))) continue;
        if (outcome === "success") {
          this.completeExecutionReview(member, run);
          // 핫픽스 C: 뒤 작업을 남기고 끝난 Claude 턴은 결과가 그 작업 뒤에 온다. 결과 보고 확인은 그 작업이 끝난 뒤의 턴 끝으로 미룬다(requestDeferredReports).
          if (reason !== CLAUDE_BACKGROUND_REASON) this.requestMissingReport(member, run);
        } else if (run.deliveryIds.some(id => this.store.getDelivery(id)?.text.startsWith(formatSystem("보고 보완")))) {
          this.requestMissingReport(member, run);
        }
        if (outcome !== "interrupted") continue;
        const wake = restartLost ? this.store.getRestartWake(member.id) : null;
        // 받았는지조차 모르는 입력(수신도 시작도 확인되지 않은 실행)은 '하던 일'이 아니다. 이어가기 글을 넣지 않고 예전처럼 알린다.
        if (wake && wake.generation === run.identity.sessionGeneration && ["pending", "opening"].includes(wake.state) && (run.inputReceivedAt || run.startedAt)) {
          if (!wake.runIds.includes(run.runId)) this.store.setRestartWake(member.id, { ...wake, runIds: [...wake.runIds, run.runId] });
          continue;
        }
        this.store.claimExecutionNotice(run.runId, "interruption", () => this.noticeInterrupted(member, run,
          endedByRestart(reason) ? textRef("why.restart_session_off") : why ?? textRef("why.session_vanished")));
      }
    });
  }

  /** 0.2.7(D2-6): 응답 기다림(network_retry) 화면을 처음 본 때와 그 확인 타이머. 팀장마다 하나. */
  private readonly networkRetries = new Map<string, { since: number; generation: number; timer: ReturnType<typeof setTimeout> }>();
  /**
   * CLI 화면의 '응답 기다림 · check your network' 를 보았다(retrying) 또는 사라졌다. 처음 보면 networkRetryNoticeMs 뒤에 다시 보고,
   * 그때도 같은 세션이 그 화면이면 인터넷 장애로 연다(networkFailure: 대표 알림·그 팀장의 전달 보류). 사라지면 아무것도 하지 않는다.
   * 판정은 화면 근거다: 시간만으로 장애를 열지 않고(그때 다시 본 관측이 여전히 그 화면이어야 한다), 턴을 끝내거나 입력하지도 않는다.
   */
  private noteNetworkRetry(member: Member | null, retrying: boolean, memberId = member?.id ?? ""): void {
    const known = this.networkRetries.get(memberId);
    if (!retrying || !member) {
      if (known) { clearTimeout(known.timer); this.networkRetries.delete(memberId); }
      return;
    }
    const generation = this.store.memberRevisions(memberId).sessionGeneration;
    if (known && known.generation === generation) return;
    if (known) clearTimeout(known.timer);
    const timer = setTimeout(() => {
      if (this.networkRetries.get(memberId)?.timer !== timer) return;
      this.networkRetries.delete(memberId);
      if (this.closed) return;
      try {
        const current = this.store.getMember(memberId);
        if (!current || this.store.memberRevisions(memberId).sessionGeneration !== generation || current.statusObservation?.error?.code !== "network_retry") return;
        this.apiRecovery.networkFailure(current, false);
      } catch (e) { console.warn("응답 기다림 확인 실패:", (e as Error).message); }
    }, Math.max(1, this.timings.networkRetryNoticeMs));
    timer.unref?.();
    this.networkRetries.set(memberId, { since: Date.now(), generation, timer });
  }

  /** 끊긴 실행을 대화에 남기고 총괄을 깨워 알린다. 실행마다 한 번이다(claimExecutionNotice 안에서만 부른다). */
  private noticeInterrupted(member: Member, run: ExecutionJournal, why: string | ServerTextRef): void {
    const text = textRef("chat.run_interrupted", { name: member.name, run: run.runId, why });
    if (this.secretaryCarries(member)) {
      // 0.5.0: 비서가 끊긴 것은 대표 대화에 실행 번호로 적지 않는다. 서버가 까닭이면 끊긴 말을 스스로 잇고, 대표가 일부러 멈춘 것이면 다시 넣지 않는다.
      this.store.appendActivity(member.id, "system", text);
      if (!(typeof why !== "string" && DELIBERATE_STOPS.has(why.code)) && this.resumeSecretary(member, run)) {
        // 끝난 터미널을 명부에 적은 뒤에 민다. 지금 밀면 아직 일하는 중으로 보여 다음 점검까지 기다린다.
        this.store.afterCommit(() => setImmediate(() => { if (!this.closed && !this.recovering) void this.pump(member.id); }));
      }
      return;
    }
    this.systemMessage(member.projectId, text, member);
    this.noteMemberAlert(member, text);
    // 0.3.0(S6): 비서가 당한 것은 PM 에게 보내지 않는다(대표 대화에 남는다).
    const conductor = this.teamLead(member);
    if (conductor) this.store.enqueue({ projectId: member.projectId, memberId: conductor.id, kind: "system", text: formatSystem(`${member.name}의 실행 ${run.runId}이 중단되었습니다. 전달 ${run.deliveryIds.join(", ")}. 기존 변경과 보고를 확인한 뒤 후속 지시를 결정하세요.`), wake: true });
    // 쉬고 있는 총괄이 다음 점검(30초)까지 기다리지 않게 바로 민다.
    if (conductor) this.store.afterCommit(() => void this.pump(conductor.id));
  }

  /** 0.5.0: 비서가 사용 한도로 멈춰 팀 소식을 전하지 못하는 동안인가. */
  private secretaryLimited(projectId: string): boolean {
    const secretary = this.store.getSecretary(projectId);
    return !!secretary && !!this.apiRecovery?.usageLimited(secretary.id);
  }

  private readonly secretarySwitch: SecretarySwitch;
  /** 0.5.0: 비서 AI 자동 전환(secretary-auto-switch.ts). 언제 바꾸고 돌아올지 정한다. */
  private readonly aiAuto: SecretaryAiAuto;
  /** 비서 AI 자동 전환의 버튼(POST /api/projects/:id/secretary/ai-switch). */
  async pressSecretaryAiSwitch(projectId: string, req: SecretaryAiSwitchReq): Promise<Project> {
    this.requireActive(this.store.requireProject(projectId));
    this.aiAuto.press(projectId, req);
    return this.store.requireProject(projectId);
  }
  /** 0.5.1: 상태 화면이 한도를 읽었다. Gemini 기록이 묵었으면 뒤에서 새로 읽는다. */
  refreshGeminiLimits(): void { void this.geminiLimits.request(); }
  /** 모아 둔 한도 기록에, 더 나중에 읽은 Antigravity 의 `/usage` 를 얹는다. */
  private aiLimits(): UsageLimitWindow[] {
    const kept = readUsageLimits(this.store.db, this.apiRecovery?.clock() ?? Date.now(), { keepReset: true }), usage = this.geminiQuota?.latest() ?? null;
    if (!usage) return kept;
    const newer = agyWindows(usage).filter(one => !kept.some(old => old.provider === "gemini" && old.window === one.window && Date.parse(old.observedAt) > Date.parse(one.observedAt)));
    return [...kept.filter(old => old.provider !== "gemini" || !newer.some(one => one.window === old.window)), ...newer];
  }
  /** 이 비서의 세션을 지금 끝내고 다른 AI 로 열어도 되는가. 한도로 멈춘 것은 쉬는 것이다. */
  private secretaryIdle(member: Member): boolean {
    const rt = this.runtime(member.id);
    return !rt.turn && !rt.starting && !rt.reopening && !rt.closing && !this.configWrites.has(member.id) && !this.pendingLifecycle(member.id) && !this.isBusy(member) && member.status !== "working"
      && (member.status !== "blocked" || this.apiRecovery.usageLimited(member.id) || member.blockedReason === "setup") && !this.store.inputState(member.id).lease && !this.deliveryRecovery.fenced(member.id);
  }
  /** 비서의 세션을 끝내고 재운다. 재우며 붙잡힌 글은 다시 줄에 세운다: 원래 AI 로 돌려놓은 뒤 들어간다. */
  private async restSecretary(memberId: string): Promise<void> {
    const slept = new Set(this.store.listPending(memberId).filter(d => d.status === "held" && d.holdReason === "asleep").map(d => d.id));
    await this.sleepMember(memberId, { force: true });
    for (const d of this.store.listPending(memberId)) if (d.status === "held" && d.holdReason === "asleep" && !slept.has(d.id)) this.requeue(d);
  }
  /** 세션을 열지 않고 명부의 AI 만 바꾼다. 그 AI 로 전에 쓰던 대화가 있으면 다음에 깨울 때 이어 연다(switchProvider 와 같다). 앞 AI 의 한도 기다림은 풀린다. */
  private seatSecretary(member: Member, cli: CliProvider, overrides: Pick<Member, "modelOverride" | "effortOverride"> | { modelOverride: string | null; effortOverride: string | null }): void {
    if (member.cli === "gemini" && cli !== "gemini") this.removeGeminiRunDir(member.id);
    const previous = this.store.previousSessionFor(member.id, cli), runner = this.runners.get(this.store.effectiveBackend());
    this.store.transaction(() => {
      const back = !!previous && runner?.sessionExists?.(this.runnerMember({ ...member, ...overrides, cli, sessionId: previous, paneId: null } as Member, this.store.requireProject(member.projectId))) === true;
      const carryTalk = back && this.secretaryCarries(member) ? handoverTo(this.store, member, { returning: previous! }) : null;
      this.store.archiveAndRotateSession(member.id, cli, "provider_switch");
      this.store.patchMember(member.id, { ...overrides, ...(back ? { sessionId: previous } : {}) } as Partial<Member>);
      carryTalk?.();
      if (back) noteReturnedMemory(this.store, member.id);
      if (this.apiRecovery.limitOf(member.id)) this.apiRecovery.releaseMember(member.id);
    });
  }
  /** 끊긴 턴에 실렸는데 아직 답하지 못한 대표의 말이 있는가. */
  private owesOwner(member: Member): boolean {
    const run = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    if (!run || run.result === "success" || run.interruptionNotifiedAt) return false;
    return run.deliveryIds.flatMap(id => this.store.getDelivery(id) ?? []).some(d => isOwnerChat(d)
      && !this.store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND reply_to = ? AND ${NOT_AI_NOTICE} LIMIT 1`).get(member.projectId, member.id, d.refId!));
  }
  /** 0.5.0: 한도를 보는 코드가 부르는 단 하나의 문. 비서의 AI 를 바꾸거나 되돌린다(secretary-switch.ts). */
  switchSecretaryAi(memberId: string, ask: SecretarySwitchAsk): Promise<SwitchResult> { return this.secretarySwitch.to(memberId, ask); }
  /** 0.5.0: 이 비서의 대화를 새 이어받기로 잇는가(찾기를 켠 판. 끈 판은 예전 그대로다). */
  private secretaryCarries(member: Member): boolean {
    return this.secretaryTurns.secretaryChatOn(member) && v040On(this.store.db, "recall");
  }
  /** 0.5.0: 끊긴 비서 턴을 잇는다(secretary-cut.ts). 부르는 쪽이 중단 통지 칸을 잡은 거래 안이다. 비서가 아니거나 준비 턴·브리핑뿐이면 false: 부르는 쪽이 예전 길로 간다. */
  private resumeSecretary(member: Member, run: ExecutionJournal, endless = false): CutOutcome | false {
    if (!this.secretaryCarries(member) || this.secretaryTurns.prepOnlyRun(run)) return false;
    const wakes = run.deliveryIds.flatMap(id => this.store.getDelivery(id) ?? []).filter(d => d.wake);
    if (wakes.length && wakes.every(d => openers(this.store).isBriefing(d.id))) return false;
    const outcome = settleCutRun(this.store, member, run, { endless });
    if (outcome.kind === "stopped") this.systemMessage(member.projectId, textRef("chat.secretary_turn_failed"), member);
    else if (outcome.kind !== "none") this.store.appendActivity(member.id, "system", textRef("activity.secretary_cut_resumed"));
    return outcome;
  }

  /**
   * 0.5.0: 비서의 턴이 끊길 때는 받았는지 몰라 잇지 않은 글이, 뒤늦게 받은 것으로 확인됐다(터미널이 죽은 뒤 대화 기록을 마저 읽었다). 이제 답할 턴이 없으니 여기서 잇는다.
   * 한 봉투는 모두 정해진 뒤에 한 번만 잇는다. 이미 다시 넣은 글이 있으면(그 뒤의 전달이 있다) 하지 않는다. 대표가 일부러 멈춘 턴은 그대로 둔다.
   */
  resumeLateReceived(delivery: Delivery): void {
    const member = this.store.getMember(delivery.memberId);
    if (!delivery.wake || !member || !this.secretaryCarries(member)) return;
    const found = this.store.db.query<{ id: string }, [string, string]>("SELECT run_id AS id FROM execution_journal WHERE member_id = ? AND EXISTS (SELECT 1 FROM json_each(delivery_ids_json) WHERE value = ?) ORDER BY rowid DESC LIMIT 1").get(member.id, delivery.id);
    const run = found && this.store.getExecutionJournal(found.id);
    if (!run || run.phase !== "interrupted" || [...DELIBERATE_STOPS].some(code => run.reason === mustRender({ code } as ServerTextRef, "ko"))) return;
    const carried = run.deliveryIds.flatMap(id => this.store.getDelivery(id) ?? []);
    if (carried.some(d => ["held", "delivering"].includes(d.status))) return;
    if (carried.some(d => d.wake && d.refId && this.store.db.query("SELECT 1 FROM deliveries WHERE member_id = ? AND kind = ? AND ref_id = ? AND rowid > (SELECT rowid FROM deliveries WHERE id = ?)").get(member.id, d.kind, d.refId, d.id))) return;
    if (this.resumeSecretary(member, run)) this.store.afterCommit(() => setImmediate(() => { if (!this.closed && !this.recovering) void this.pump(member.id); }));
  }

  /** 0.5.0: 한도가 풀려 같은 대화를 이어 간다. 카드가 지켜볼 깨우는 전달을 돌려준다. null 이면 이을 것이 없다. undefined 면 비서가 아니라 예전 이어가기 글을 넣는다. */
  private resumeLimitedSecretary(member: Member, previousId: string | null): string | null | undefined {
    if (!this.secretaryCarries(member)) return undefined;
    const run = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    let outcome: CutOutcome | false | null = null;
    if (run && run.result !== "success") this.store.claimExecutionNotice(run.runId, "interruption", () => { outcome = this.resumeSecretary(member, run, true); });
    if (outcome === false) return undefined;
    const waiting = this.store.listPending(member.id).filter(d => d.wake);
    return (outcome as CutOutcome | null)?.first ?? waiting.find(d => d.id === previousId)?.id ?? waiting[0]?.id ?? null;
  }

  // ---- 재시작(Mac 또는 실행 엔진)으로 꺼진 팀장을 서버가 스스로 다시 열기: restart-reopen.ts 가 맡는다 ----
  /** 시험이 이 이름으로 들여다본다. 서버 코드는 restartReopen 을 바로 부른다. */
  private restartWakeTarget(member: Member): boolean {
    return this.restartReopen.restartWakeTarget(member);
  }

  /**
   * 사용 한도로 보류 중인 팀장의 한도 표시(lastError '사용 한도 해제를 기다립니다')인가. 이 표시는 한도 그룹에서 실제로 풀릴 때만 지운다
   * (releaseMember·completed·이어가기). 다시 열기·재결합·CLI 의 쉬는 중 보고·터미널 종료 알림이 지우거나 덮어쓰지 않는다.
   */
  private keepsUsageNote(member: Member): boolean {
    return member.fenceCode === "usage_wait" && !!this.apiRecovery?.usageLimited(member.id);
  }

  /**
   * 0.2.7 배포 전 확인 검토(real-cli P3) + 재확인(real-cli-2 P7): '압축을 멈춘 뒤 입력칸에 글이 남아 전달을 기다립니다'(last_error_compact_draft) 상태 줄을
   * 지금 지우지 않는가. 그 글은 CLI 가 일하기 시작할 때까지(대표가 그 글을 보냈거나 지운 뒤 전달이 들어감) 입력칸에 그대로 있다. 그래서 그 사이의
   * 쉬는 중 알림(status idle)도, core 감독이 healthMs 마다 같은 터미널에 다시 붙은 것(rejoined → applyStarted)도 그 글이 없어진 근거가 아니다.
   * 예전에는 감독 길에 이 예외가 없어 상태 줄이 2~6초 만에 지워졌다(실측). cliWorking: 그 관측에서 CLI 가 일하는 중인가.
   * 검토 지적 6: 할 일이 없어진 뒤에는 남기지 않는다 — 그 글 때문에 기다리는(깨우는) 전달이 더 없거나(거둠·전달됨), 입력칸이 빈 것이 관측되면
   * (CLI 는 쉬는 중이어도) 지운다. 남기는 것은 '입력칸 글 때문에 기다리는 전달이 있고 입력칸이 아직 비지 않음'일 때뿐이다.
   */
  private keepsDraftNote(member: Member, cliWorking: boolean): boolean {
    if (member.lastError !== ERROR_CODES.last_error_compact_draft.ko || cliWorking) return false;
    const runner = this.runnerOf(member);
    if (runner instanceof CoreRunner && runner.observationState(member.id)?.composerEmpty === true) return false;
    return this.store.listPending(member.id).some((d) => d.wake) || this.store.listDelivering().some((d) => d.memberId === member.id && d.wake);
  }

  private completeExecutionReview(member: Member, run: ExecutionJournal): void {
    const match = /^board_review:(\d+):(\d+)$/.exec(run.reason ?? "");
    if (!match) return;
    const requestedRevision = Number(match[1]);
    const reviewedRevision = Number(match[2]);
    if (this.store.getBoardReview(member.projectId)?.requestedRevision !== requestedRevision) return;
    this.store.completeBoardReview(member.projectId, requestedRevision, reviewedRevision);
    this.store.setBoardTidiedAt(member.projectId, new Date().toISOString());
  }

  /** 0.3.1(C3): 비서(모드 켜짐)의 이번 턴 끝 글이 대표에게 남길 답인가(실행을 닫기 전에 적는다: requestMissingReport 가 본다). */
  private readonly secretaryAnswering = new Set<string>();
  private noteSecretaryFinal(member: Member, e: Extract<RunnerEvent, { type: "turn_end" }>): void {
    if (!this.secretaryTurns.secretaryChatOn(member)) return;
    const rt = this.runtime(member.id);
    // 검토 뒤(engine-7): post 한 턴이어도 그 post 가 결재 카드·소식뿐이라 대표 글에 아직 답하지 않았으면 끝 글이 답이다(secretaryOwnerUnanswered).
    const text = !e.isError && rt.turn?.kind === "work" && !rt.turn.interrupted && !rt.turn.secretary?.prep && (!rt.posted || this.secretaryOwnerUnanswered(member, rt.turn)) ? secretaryAnswerText(e.finalText) : null;
    if (text && stripInternalIds(text).text.trim()) {
      this.secretaryAnswering.add(member.id);
      // 배정 확인은 실행을 닫을 때 끝난다(endExecution). 그 전에 '비서가 말함'을 적어 서버의 '넘겼습니다' 글을 겹쳐 남기지 않는다.
      this.store.noteDelegationPost(member.id, text);
    } else this.secretaryAnswering.delete(member.id);
  }

  private requestMissingReport(member: Member, run: ExecutionJournal, opts: { ownTurnsOnly?: boolean } = {}): void {
    // 0.3.1(C3): 비서의 대화 답은 턴 끝 글이다. 그 글이 대표에게 남는 턴에는 보고 보완(post 로 다시 말하라)을 묻지 않는다.
    if (member.kind === "secretary" && this.secretaryAnswering.has(member.id) && this.store.secretaryModeOn(member.projectId)) return;
    // 0.2.7 묶음 1: 대표의 급한 지시로 멈추게 한 실행이다. 멈춘 일의 결과를 따로 묻지 않는다(그 지시와 함께 넣은 안내가 이어서 할지 정하게 한다).
    if (this.urgentStopped.delete(run.runId)) return;
    // 0.3.0: 모드가 꺼진 프로젝트의 비서. 끌 때 잠재우기가 늦어져(턴이 도는 중) 이어진 턴이다. 대표 글은 이미 총괄에게 넘겼고 비서의 post 는
    // secretary_mode_off 로 거절되므로, 보고 보완을 보내면 비서가 다시 깨어 거절당하기를 되풀이한다. 보내지 않고 잠재우기(펌프 끝·30초 틱)에 맡긴다.
    if (member.kind === "secretary" && !this.store.secretaryModeOn(member.projectId)) return;
    if (this.store.requireProject(member.projectId).archived || this.backendOf(member) !== "core") return;
    // 0.5.0: 이 실행이 맡긴 일(run 의 job)이 남았다. 결과는 그 일이 끝나 깨운 턴에서 보고한다(그 턴의 끝에서 다시 본다).
    if (member.kind === "worker" && programRuns(this.store)?.jobs.awaits(member.id, run.runId)) return;
    // 0.5.1: 기다리는 까닭과 때를 적고 끝낸 턴이다. 때가 돼 깨운 턴에서 보고한다.
    if (this.waits.holds(member.id, run.runId)) return;
    const delegated = run.reason === "awaiting_delegation" || this.runtime(member.id).delegated;
    const deliveries = run.deliveryIds.map(id => this.store.getDelivery(id)).filter((d): d is Delivery => !!d);
    const supplementOnly = deliveries.some(d => d.text.startsWith(formatSystem("보고 보완")) && !isResumeWork(d.text));
    // 0.4.0(S1): 하던 턴에 훅으로 받은 글과 그 글을 준 때. 그 앞에 남긴 보고·알림·맡김은 그 글을 처리한 흔적이 아니다. 보완 턴이면 앞 실행이 받은 글까지 본다.
    const heard = this.hookHeard(member.id, supplementOnly ? [...deliveries, ...this.supplementSource(member, deliveries)] : deliveries);
    // 비서 모드의 PM 이 훅으로 받은 요청(덧붙임·취소)은 그 턴이 다른 일을 맡긴 턴이어도 따로 본다.
    const pmHeard = heard.length && isPm(this.store, member) ? this.pmHeardGap(member, heard) : null;
    if (delegated) { if (pmHeard?.length) this.requestPmNotify(member, run, "request", pmHeard, supplementOnly); return; }
    if (!deliveries.some(d => d.wake) || deliveries.every(isTidy)) return;
    // 총괄의 직원 보고 확인 턴에는 대표에게 다시 최종 보고를 요구하지 않는다.
    // 0.3.0(S4): 비서 요청(request)으로 깬 PM 의 턴은 대표의 일이다. 모드가 켜져 있으면 아래 pmNotifyGap 이 owner_notify 로 판정한다(post 는 세지 않는다).
    // 이 아래의 request 갈래는 요청을 받은 뒤 모드가 꺼져 총괄로 돌아온 턴에만 닿는다(예전처럼 어떤 보고든 센다). 비서의 소식(news)으로 깬 턴에는 요구하지 않는다.
    const requests = deliveries.filter(d => d.wake && d.kind === "request");
    const ownerWork = deliveries.some(d => d.wake && ["user_message", "answer"].includes(d.kind));
    // 0.3.0(S4): 비서 모드의 PM 이 대표에게 알릴 요청 일을 owner_notify 로 남겼는가. PM 의 post 는 팀 소식이라 대표에게 가지 않으므로 세지 않는다.
    // 비서 요청을 받은 턴과, 팀장 완료로 '보고됨'이 된 요청의 보고를 받은 턴이 대상이다. 그 밖의 PM 턴은 아래 예전 판정 그대로다.
    if (isPm(this.store, member)) {
      const gap = this.pmNotifyGap(member, run, deliveries, supplementOnly);
      // 비서가 없던 때의 일(earlier)은 요청 번호가 아니라 보고 글이라, 훅으로 받은 요청과 한 글로 묻지 않는다. 남은 것은 그 보완 턴이 다시 본다.
      const missing = [...new Set([...(gap?.kind === "earlier" && pmHeard?.length ? [] : gap?.missing ?? []), ...pmHeard ?? []])];
      if (missing.length) { this.requestPmNotify(member, run, pmHeard?.length ? "request" : gap!.kind, missing, supplementOnly); return; }
      if (!supplementOnly) void this.askUndelivered(member).catch(e => { if (!this.closed) console.warn("끝난 일 확인 실패:", (e as Error).message); });
      // 훅으로 받은 요청은 위에서 다 봤다. 대표가 PM 에게 직접 쓴 글까지 하던 턴에 받았으면 그 글의 보고는 아래에서 본다.
      if (gap && !heard.some(h => h.delivery.kind === "user_message" || h.delivery.kind === "answer") || !gap && pmHeard && !ownerWork && !supplementOnly) return;
    }
    if (!supplementOnly && member.kind !== "worker" && !ownerWork && requests.every(d => this.parked(REQUEST_HEAD.exec(d.text)?.[1] ?? ""))) return;
    // 0.3.5: 서버가 완료를 돌려보내 진행 글로 끝낸 턴. 그 글은 PM 을 깨우지 않고, 진행으로 남기라고 한 것은 서버이니 다시 묻지 않는다. 글을 PM 에게 깨우는 보고로 넘긴다.
    const stopped = progressAfterReturn(this.store, member, run), pm = stopped ? this.store.getConductor(member.projectId) : null;
    if (stopped && pm) {
      this.store.claimExecutionNotice(run.runId, "report", () => {
        const left = unansweredLine(this.store, member, chainDeliveryIds(this.store, member.id, [run]));
        this.store.cancelPendingFor("message", stopped.id);
        this.store.enqueue({ projectId: member.projectId, memberId: pm.id, kind: "report", wake: true, refType: "message", refId: stopped.id,
          text: [this.memberFlows.reportText(stopped), "[서버 검사] 서버가 완료를 돌려보낸 뒤 이 글로 턴을 끝냈습니다. 이어서 할 일을 정하세요.", ...(left ? [left] : [])].join("\n") });
        setImmediate(() => void this.pump(pm.id));
      });
      return;
    }
    // 0.4.0(S1): 하던 턴에 받은 글이 있으면 그 글을 준 뒤에 쓴 보고만 센다. 그 앞의 완료 보고는 그 글의 답이 아니다.
    const givenAt = heard.filter(h => !pmHeard || h.delivery.kind !== "request").map(h => h.at).sort().at(-1);
    // 0.4.0: 작업 폴더를 받고 턴을 끝낸 Codex 팀장. 진행 글을 남겼어도 깨워 주지 않으면 아무도 그 일을 잇지 않는다.
    const paused = supplementOnly ? null : pausedToAttach(this.store, member, run);
    if (!paused && this.store.hasExecutionReport(givenAt ? { ...run, createdAt: givenAt, deliveryIds: [] } : run, opts)) return;
    this.store.claimExecutionNotice(run.runId, "report", () => {
      if (supplementOnly) {
        this.store.createMessage({ id: `msg_missing_report_${run.runId}`, projectId: member.projectId, who: "시스템", kind: "시스템", text: textRef("chat.missing_report", { name: member.name }), about: member.id });
        this.store.appendActivity(member.id, "error", textRef("activity.missing_report_final"), `${run.runId}:missing_report_final`);
        // 일을 맡긴 총괄은 보고가 와야 깨어난다. 끝내 보고가 없으면 프로젝트가 조용히 멈추므로, 중단 알림과 같은 길로 총괄에게 한 번 알린다.
        // 시스템 글로 깬 총괄의 턴에는 보고 보완이 붙지 않고(위 조건), 이 자리는 실행마다 한 번만 돈다(claimExecutionNotice).
        const conductor = member.kind === "worker" ? this.store.getConductor(member.projectId) : null;
        if (conductor && conductor.id !== member.id) {
          const source = deliveries.map(d => /^\[시스템\] 보고 보완: 실행 (\S+)의 결과만 post로/.exec(d.text)?.[1]).find(Boolean) ?? run.runId;
          this.store.enqueue({ projectId: member.projectId, memberId: conductor.id, kind: "system", text: formatSystem(`${member.name}의 결과 보고가 보완 요청 뒤에도 없습니다(실행 ${source}). 기존 업무를 다시 시키기 전에 기존 변경과 진행 상태를 확인한 뒤 후속 지시를 결정하세요.`), wake: true });
          // 이 자리는 DB 트랜잭션 안이다. 총괄의 전달은 트랜잭션이 끝난 뒤에 민다(재시작 복구 중이면 복구 끝의 펌프가 민다).
          setImmediate(() => void this.pump(conductor.id));
        }
        return;
      }
      this.store.appendActivity(member.id, "system", textRef("activity.missing_report_requested"), `${run.runId}:missing_report`);
      // 보완 글의 머리('보고 보완: 실행 …의 결과만 post로')는 같다: 보완 턴의 보고가 원 실행의 보고로 이어진다(Store.hasReportMessage).
      const requestIds = !ownerWork && !supplementOnly ? [...new Set(requests.map(d => REQUEST_HEAD.exec(d.text)?.[1]).filter(Boolean))] : [];
      const ask = paused ? `${RESUME_WORK} 받은 지시를 이제 ${paused.path} 에서 이어서 끝까지 하고, 그 결과를 남기세요.`
        : requests.length && !ownerWork && !supplementOnly
        ? `받은 비서 요청${requestIds.length ? `(${requestIds.map(id => `#${id}`).join(", ")})` : ""}을 처리한 흔적 없이 턴이 끝났습니다. 팀장에게 맡기려면 team_assign(request_id), 직접 끝냈으면 owner_notify(완료, request_id), 못 하면 owner_notify(막힘, request_id)로 남기세요. 기존 업무를 다시 실행하지 마세요.`
        : `기존 업무를 다시 실행하지 마세요. 완료·막힘 또는 질문/위임 대기 상태를 명시하세요.${member.kind === "worker" && this.waits.uses(member) ? " 기다리는 중이면 wait 로 적으세요." : ""}`;
      // 검토 뒤(talk-4): 비서(모드 켜짐)에게는 대화로 말하게 하는 글(보고꼴 '완료: …'을 대표 칸에 남기지 않게). Codex 는 끝 글을 못 읽은 때라 post 로.
      const text = member.kind === "secretary" && this.store.secretaryModeOn(member.projectId)
        ? secretarySupplementText(run.runId, member.cli !== "codex")
        : `보고 보완: 실행 ${run.runId}의 결과만 post로 알려 주세요. ${ask}`;
      this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", ...(this.recovering ? { nextAttemptAt: new Date(Date.now() + this.timings.retryMs).toISOString() } : {}), text: formatSystem(text) });
    });
  }

  /**
   * 0.3.0(S4): 비서 모드 PM 의 턴이 대표에게 알릴 요청 일을 owner_notify 로 남겼는가. null 이면 그런 턴이 아니다(예전 판정을 쓴다).
   * - 비서 요청(request)으로 깬 턴: owner_notify 를 남겼거나 결재를 올렸어야 한다(일을 맡긴 턴은 앞에서 빠진다). post 는 세지 않는다.
   * - 팀장 완료로 '보고됨'이 된 요청의 보고(report)를 받은 턴: 그 요청이 아직 '보고됨'이면 그 요청을 든 owner_notify 가 있어야 한다.
   * - 0.4.0: 비서와 일하기 앞에 총괄이 맡긴 일의 보고를 받은 턴: 요청이 없던 일이라 owner_notify 가 하나라도 있으면 된다. missing 은 그 보고 글이다(earlier).
   * - 0.5.1: 미루라는 글과, 서버가 적어 둔 지시로 이미 다시 시작한 글은 PM 이 할 일이 없을 수 있어 세지 않는다.
   * PM 보고 보완 턴은 그것이 잇는 앞 실행의 전달로 판정한다(예전 머리의 보완 턴은 null). 대표 글·결재 답이 함께 실린 턴은 예전 판정이다.
   * missing 은 아직 알리지 않은 요청 id 다(비었으면 처리했다).
   */
  private pmNotifyGap(member: Member, run: ExecutionJournal, deliveries: Delivery[], supplementOnly: boolean): { kind: "request" | "reported" | "earlier"; missing: string[] } | null {
    const gap = this.pmNotified(member, run, deliveries, supplementOnly);
    return gap && { ...gap, missing: gap.missing.filter(id => !this.parked(id)) };
  }
  /** 0.5.1: 대표가 통째로 미뤄 둔 요청. PM 은 맡길 수도 알릴 것도 없으니 처리한 흔적을 묻지 않는다(물으면 미룬 일을 막힘으로 적는다). */
  private parked(requestId: string): boolean {
    const request = secretaryBook(this.store).request(requestId);
    return !!request && requestHeld(this.store, request);
  }
  private pmNotified(member: Member, run: ExecutionJournal, deliveries: Delivery[], supplementOnly: boolean): { kind: "request" | "reported" | "earlier"; missing: string[] } | null {
    let base = deliveries;
    let since = run.createdAt;
    if (supplementOnly) {
      const sourceId = deliveries.map(d => PM_NOTIFY_SUPPLEMENT_SOURCE.exec(d.text)?.[1]).find(Boolean);
      const source = sourceId ? this.store.getExecutionJournal(sourceId) : null;
      if (!source || source.memberId !== member.id) return null;
      base = source.deliveryIds.map(id => this.store.getDelivery(id)).filter((d): d is Delivery => !!d);
      if (source.createdAt < since) since = source.createdAt;
    }
    // 0.4.0(S1): 하던 턴에 훅으로 받은 글은 준 때부터 세어야 한다(pmHeardGap).
    const heard = new Set(this.hookHeard(member.id, base).map(h => h.delivery.id));
    if (heard.size) base = base.filter(d => !heard.has(d.id));
    if (base.some(d => d.wake && (d.kind === "user_message" || d.kind === "answer"))) return null;
    const book = secretaryBook(this.store);
    const given = base.filter(d => d.wake && d.kind === "request"), requestIds = [...new Set(given.filter(d => asksWork(this.store, d)).map(d => REQUEST_HEAD.exec(d.text)?.[1]).filter((id): id is string => !!id))];
    if (requestIds.length) {
      const handled = book.notifiedSince(member.projectId, member.id, since) || this.store.listOpenDecisionsByMember(member.id).length > 0;
      return { kind: "request", missing: handled ? [] : requestIds };
    }
    const reports = base.filter(d => d.wake && d.kind === "report" && d.refType === "message" && d.refId).map(d => d.refId!);
    // 0.4.0: 반영 카드가 합쳐졌다는 글로 깬 턴. 그 카드로 들어간 요청이 아직 '보고됨'이면 여기서 끝났다고 알려야 한다.
    const notes = base.filter(d => d.wake && d.kind === "system"), landed = notes.length ? serverCards(this.store).list("merge", member.projectId).filter(card => card.state === "done" && notes.some(d => d.text.includes(card.decisionId))) : [];
    const reported = [...new Set([...book.reportedRequestsByReports(member.projectId, reports), ...landed.flatMap(card => card.target.requestIds).filter(id => book.request(id)?.stage === "reported")])];
    // 0.4.0: 그 요청을 넣을지 묻는 반영 카드를 이 턴에 올렸으면 대표에게 알린 것이다(카드는 서버가 비서에게 알리고, 답이 오면 PM 이 다시 깬다).
    // 여기서 또 물으면 PM 이 아직 넣지 않은 일을 '완료'나 '막힘'으로 적는다.
    const asked = new Set(serverCards(this.store).list("merge", member.projectId)
      .filter(card => card.createdAt >= Date.parse(since) && card.state !== "closed" && (this.store.getDecision(card.decisionId)?.status ?? "closed") !== "closed").flatMap(card => card.target.requestIds));
    const missing = reported.filter(id => !asked.has(id) && !book.notifiedSince(member.projectId, member.id, since, id));
    // 0.4.0: 비서와 일하기 앞에 맡긴 일의 결과. 요청 번호가 없으니 그 턴에 무엇이든 알렸으면 된 것으로 본다.
    const earlier = missing.length ? [] : earlierWorkReports(this.store, member.projectId, reports);
    if (earlier.length) return { kind: "earlier", missing: book.notifiedSince(member.projectId, member.id, since) ? [] : earlier };
    if (!reported.length && !supplementOnly && !given.length) return null;
    return { kind: "reported", missing };
  }

  /** 0.4.0: 끝난 일이 본판에 들어가지도, 카드나 PR 로 올라가지도 않은 채 PM 의 턴이 끝났으면 완료한 커밋마다 한 번 묻는다. 대표에게 물어 둔 것이 있으면 기다린다. */
  private async askUndelivered(pm: Member): Promise<void> {
    const due = () => !this.recovering && !this.closed && !!this.store.getMember(pm.id) && this.worktrees.writesAllowed() && !this.store.listOpenDecisionsByMember(pm.id).length && !this.store.listPending(pm.id).some(d => d.wake);
    if (!due()) return;
    const note = await undeliveredNote(this.worktrees.mergeCtx(), pm.projectId, due);
    if (!note) return;
    this.store.enqueue({ projectId: pm.projectId, memberId: pm.id, kind: "system", text: formatSystem(note), wake: true });
    setImmediate(() => void this.pump(pm.id));
  }
  /** 0.4.0: 끝맺지 않은 일을 두고 잠든 작업본 팀장. 완료 보고가 없어 위의 물음에 걸리지 않으므로 PM 에게 깨우지 않는 글로 한 번 남긴다. */
  private readonly unfinishedNoted = new Map<string, string>();
  private async noteUnfinished(member: Member): Promise<void> {
    const wt = this.store.getWorktreeForMember(member.id), pm = this.store.getConductor(member.projectId);
    if (!wt || wt.state !== "active" || !pm || !isPm(this.store, pm)) return;
    const [head, sum] = await Promise.all([this.worktrees.branchHead(wt), this.worktrees.summaryOf(wt)]), ahead = sum?.ahead ?? wt.lastAhead ?? 0, dirty = sum?.dirty ?? wt.lastDirty ?? 0, key = `${head}:${dirty}`;
    if (!ahead && !dirty) return;
    if (this.closed || !dirty && head === wt.doneHead || this.unfinishedNoted.get(wt.id) === key) return;
    this.unfinishedNoted.set(wt.id, key);
    this.store.enqueue({ projectId: pm.projectId, memberId: pm.id, kind: "system", text: formatSystem(this.store.renderText(textRef("worktree.left_unfinished", { name: member.name, ahead: String(ahead), dirty: String(dirty) }))), wake: false });
  }

  /** 0.4.0(S1): 이 전달들 가운데 하던 턴에 훅으로 준 것과 그때. */
  private hookHeard(memberId: string, deliveries: readonly Delivery[]): { delivery: Delivery; at: string }[] {
    return deliveries.flatMap(delivery => {
      const dispatch = delivery.wake ? this.store.latestDispatchFor(memberId, delivery.id) : null;
      return dispatch?.channel === "hook" ? [{ delivery, at: dispatch.createdAt }] : [];
    });
  }
  /** 보고 보완 턴이 잇는 앞 실행의 전달. */
  private supplementSource(member: Member, deliveries: readonly Delivery[]): Delivery[] {
    const id = deliveries.map(d => /^\[시스템\] 보고 보완: 실행 (\S+)의 결과/.exec(d.text)?.[1]).find(Boolean), source = id ? this.store.getExecutionJournal(id) : null;
    return source?.memberId === member.id ? source.deliveryIds.map(x => this.store.getDelivery(x)).filter((d): d is Delivery => !!d) : [];
  }
  /**
   * 0.4.0(S1): 비서 모드의 PM 이 하던 턴에 훅으로 받은 요청 글(덧붙임·취소) 가운데 받은 뒤 처리한 흔적이 없는 요청. 그 글을 준 때 뒤에 그 요청을 든(또는
   * 요청을 적지 않은) owner_notify 를 남겼거나, 그 요청으로 팀장에게 일을 맡겼거나, 결재를 열어 두었으면 처리한 것이다. 다른 요청의 알림은 세지 않는다.
   */
  private pmHeardGap(member: Member, heard: readonly { delivery: Delivery; at: string }[]): string[] | null {
    const last = new Map<string, string>();
    for (const { delivery, at } of heard) {
      const id = delivery.kind === "request" && asksWork(this.store, delivery) ? REQUEST_HEAD.exec(delivery.text)?.[1] : undefined;
      if (id && at > (last.get(id) ?? "")) last.set(id, at);
    }
    if (!last.size) return null;
    if (this.store.listOpenDecisionsByMember(member.id).length) return [];
    // 0.5.1: 이어서 할 지시를 적어 둔 것(team_assign 의 when)도 맡긴 것이다.
    return [...last].filter(([id, at]) => !this.parked(id) && !findWaits(this.store, "kind = 'assign' AND request_id = ? AND created_at >= ?", id, Date.parse(at)).length && !this.store.db.query(`SELECT 1 FROM owner_request_links WHERE request_id = ?1 AND created_at >= ?2
      UNION ALL SELECT 1 FROM messages m JOIN owner_digest_items i ON i.ref_type = 'message' AND i.ref_id = m.id
        WHERE m.project_id = ?3 AND m.member_id = ?4 AND m.at >= ?2 AND i.kind IN ('owner_notify','owner_quiet','request_done','request_blocked') AND (i.request_id = ?1 OR i.request_id IS NULL) LIMIT 1`)
      .get(id, at, member.projectId, member.id)).map(([id]) => id);
  }

  /**
   * 0.3.0(S4): PM 이 요청 일을 owner_notify 로 남기지 않았다. 처음이면 보고 보완(머리 '…의 결과를 owner_notify로', server/secretary.ts)을 보내고,
   * 보완 턴에서도 남기지 않았으면 예전 최종 누락 글과 함께 비서 소식(member_alert)으로 알린다: 대표는 그 요청이 어떻게 됐는지 모르므로 비서가 확인해 전한다.
   */
  private requestPmNotify(member: Member, run: ExecutionJournal, kind: "request" | "reported" | "earlier", requestIds: string[], supplementOnly: boolean): void {
    const ids = requestIds.map(id => `#${id}`).join(", ");
    // 비서가 없던 때 맡긴 일에는 요청 번호가 없다. 보고한 팀장과 제목으로 가리킨다.
    const work = kind === "earlier" ? requestIds.map(id => this.store.getMessage(id)).filter((m): m is Message => !!m).map(m => `${m.who} ${bracketed(clipLine(m.title || m.body, 80))}`).join(", ") : "";
    this.store.claimExecutionNotice(run.runId, "report", () => {
      if (supplementOnly) {
        this.store.createMessage({ id: `msg_missing_report_${run.runId}`, projectId: member.projectId, who: "시스템", kind: "시스템", text: textRef("chat.missing_report", { name: member.name }), about: member.id });
        this.store.appendActivity(member.id, "error", textRef("activity.missing_report_final"), `${run.runId}:missing_report_final`);
        this.noteMemberAlert(member, kind === "earlier"
          ? `${josa(member.name, "이")} 대표가 전에 맡긴 일의 결과(${work})를 보완 요청 뒤에도 owner_notify 로 남기지 않았습니다. board 의 팀 소식으로 확인해 대표에게 알리세요.`
          : `${josa(member.name, "이")} 요청 ${ids} 의 결과를 보완 요청 뒤에도 owner_notify 로 남기지 않았습니다. requests 와 board 의 팀 소식으로 확인해 대표에게 알리세요.`);
        return;
      }
      this.store.appendActivity(member.id, "system", textRef("activity.missing_report_requested"), `${run.runId}:missing_report`);
      const ask = kind === "request"
        ? `받은 비서 요청(${ids})을 처리한 흔적 없이 턴이 끝났습니다. post 는 팀 소식에만 남고 대표에게 가지 않습니다. 팀장에게 맡기려면 team_assign(request_id), 직접 끝냈으면 owner_notify(완료, request_id), 못 하면 owner_notify(막힘, request_id)로 남기세요. 기존 업무를 다시 실행하지 마세요.`
        : kind === "earlier"
        ? `대표가 전에 맡긴 일의 결과(${work})를 받았는데 대표에게 알리지 않았습니다. 결과를 확인했으면 owner_notify(완료), 막혔으면 owner_notify(막힘)를 request_id 없이 남기고, 더 할 일이 있으면 team_assign 으로 맡기세요. 대표가 시킨 일이 아니면 한 줄로 그렇게 남기면 됩니다. 기존 업무를 다시 실행하지 마세요.`
        : `요청 ${ids} 에 이은 팀장 일이 모두 완료로 보고됐는데 대표에게 알리지 않았습니다. 결과를 확인했으면 owner_notify(완료, request_id), 더 맡길 일이 있으면 team_assign(request_id), 막혔으면 owner_notify(막힘, request_id)로 남기세요. 기존 업무를 다시 실행하지 마세요.`;
      this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", ...(this.recovering ? { nextAttemptAt: new Date(Date.now() + this.timings.retryMs).toISOString() } : {}), text: formatSystem(`${pmNotifySupplementHead(run.runId)} ${ask}`) });
    });
  }

  /**
   * 핫픽스 C: 뒤 작업을 남기고 Claude 자기 근거로 닫은 업무(사유 claude_background_task) 가운데 아직 결과 보고를 확인하지 않은 것. 그 작업이 끝나 core 가
   * 쉬는 중을 알린 턴 끝(또는 그 뒤의 다른 업무 끝)에서 평소처럼 확인한다: 그 사이 Claude 가 스스로 연 턴에서 보고했으면 아무것도 하지 않는다.
   * 그 사이 넣은 다른 업무가 돈 구간에 쓴 보고는 그 업무의 것이라 세지 않는다(ownTurnsOnly). 뒤 작업이 아직 돌면(그 팀장이 여전히 그 상태면) 미룬다.
   */
  private requestDeferredReports(member: Member): void {
    if (this.claudeLingering(this.store.requireMember(member.id))) return;
    for (const run of this.store.listUnreportedRuns(member.id, this.store.memberRevisions(member.id).sessionGeneration, CLAUDE_BACKGROUND_REASON)) {
      this.requestMissingReport(member, run, { ownTurnsOnly: true });
      // 보고가 이미 있었거나 확인할 대상이 아니었으면 그 자리만 채운다(확인한 것으로 남겨 다음 턴 끝마다 다시 보지 않는다).
      this.store.claimExecutionNotice(run.runId, "report", () => {});
    }
  }

  /** v2 작업 영수증(새 세션·터미널 조작)은 terminal-control.ts 가 맡는다. */
  operation(operationId: string): Promise<OperationReceipt> {
    return this.terminal.operation(operationId);
  }

  freshMemberSessionV2(memberId: string, request: FreshSessionRequest): Promise<OperationReceipt<"fresh_session">> {
    return this.terminal.freshMemberSessionV2(memberId, request);
  }

  terminalControlV2(memberId: string, request: TerminalControlRequestV2): Promise<OperationReceipt<"terminal_control">> {
    return this.terminal.terminalControlV2(memberId, request);
  }

  async patchMemberConfigV2(memberId: string, patch: PatchMemberReq, precondition: RevisionPrecondition): Promise<MemberConfigWriteResult> {
    // 검토 뒤(srv-3): 막 띄운 비서면 설정 잠금(configWrites)을 잡기 전에 기다린다. 잡은 채 기다리면 준비 턴 멈춤이 session_busy 로 거절됐다.
    if (this.store.requireMember(memberId).kind === "secretary") await this.awaitSecretaryLaunch(memberId);
    if (this.configWrites.has(memberId)) throw new ApiError(409, "팀원 설정을 적용하는 중입니다", "member_config_busy");
    if (this.store.memberRevisions(memberId).configRevision !== precondition.expectedRevision) throw new ApiError(409, "팀원 설정이 변경되었습니다", "REVISION_CONFLICT");
    // 비서가 아니면 기다리지 않는다: 기다리는 틈에 뒤에 온 바꾸기가 잠금을 먼저 잡아 앞의 것이 거절됐다.
    if (this.store.requireMember(memberId).kind === "secretary" && await this.aiAuto.picked(this.store.requireMember(memberId), patch)) return { member: this.store.requireMember(memberId), ...this.store.memberRevisions(memberId) };
    if (this.configWrites.has(memberId)) throw new ApiError(409, "팀원 설정을 적용하는 중입니다", "member_config_busy");
    this.configWrites.add(memberId);
    try {
      const member = await this.patchMemberConfigOnce(memberId, patch);
      return { member, ...this.store.memberRevisions(memberId) };
    } finally { this.releaseConfigWrite(memberId); }
  }

  async updateSettingsV2(patch: SettingsPatch, precondition: RevisionPrecondition): Promise<SettingsWriteResult> {
    if (this.settingsWriting) throw new ApiError(409, "설정을 적용하는 중입니다", "settings_busy");
    if (this.store.settingsRevision() !== precondition.expectedRevision) throw new ApiError(409, "설정이 변경되었습니다", "REVISION_CONFLICT");
    this.settingsWriting = true;
    try {
      const settings = await this.updateSettingsOnce(patch);
      return { settings, revision: this.store.settingsRevision() };
    } finally { this.settingsWriting = false; this.resumePumps(); }
  }

  // ---- 시작·종료 ----
  /** 서버 재시작 복구(§6). 끊긴 턴을 정리하고 대기열을 다시 민다. */
  async recover(): Promise<void> {
    this.recovering = true;
    turnOnHqSecretary(this.store, this.secretaryGate.on);
    // E3: 지난 프로세스가 남긴 판정은 사유만 이어 보인다. 기한을 재는 시각은 이 프로세스에서 다시 센다(곧바로 다시 판정한다).
    this.recoverStep("전달 판정 시각", () => this.store.restartPumpVerdictClocks());
    try {
      for (const member of this.store.listAllMembers()) {
        if (this.backendOf(member) !== "core") continue;
        this.recoverStep(`${member.id} 문맥 상태`, () => {
          const state = this.store.ensureContextState(member.id);
          this.store.saveContextState({ ...state, measurement: state.measurement ? { ...state.measurement, fresh: false } : null,
            compaction: state.compaction && ["sending", "running"].includes(state.compaction.phase) ? { ...state.compaction, phase: "uncertain", reason: "send_uncertain" } : state.compaction });
        });
      }
      // An interrupted external mutation is never replayed on restart.
      for (const receipt of this.store.listPendingOperations()) if (receipt.status === "pending") this.store.finishOperation({ ...receipt, status: "unknown", code: "RESTART_UNKNOWN", error: "서버 재시작으로 작업 결과를 확인할 수 없습니다. 같은 입력을 재생하지 않습니다" });
      this.recoverStep("바로 말 전하기 표시", () => this.interject.sweep());
      await this.recoverStops();
      // 0.5.0: 프로젝트 폴더가 바뀐 뒤 앞 폴더에 남은 직원을 다시 열기 전에 옮긴다(예전 판에서 어긋난 것 포함).
      for (const project of this.store.listProjects()) this.recoverStep(`${project.id} 작업 폴더`, () => { this.folders.settleProject(this.folders.findDrift(project)); });
      // 0.4.0: 비서 모드를 정한 뒤, 세션을 다시 열기 전에 어느 프로젝트가 팀장마다 폴더를 나눌 수 있는지 본다. 뒤에 하면 세션을 두 번 다시 연다.
      if (this.worktrees.writesAllowed()) await this.worktrees.refreshAll().catch(e => console.warn("작업본 자격 확인 실패:", (e as Error).message));
      // 0.3.0(W6 기동): 작업본 기록이 있거나 켜진 프로젝트만, 쓰기 서버만. 세션을 다시 열기 전에 지우는 중·닫는 중을 마저 한다.
      if (this.worktrees.hasStartupWork()) await this.worktrees.recoverOnStartup().catch(e => console.warn("작업본 기동 점검 실패:", (e as Error).message));
      // 0.4.0(S6): 되돌리다 죽은 것을 앞 상태로 돌려놓는다.
      await this.checkpoints.recover().catch(e => console.warn("되돌리기 기동 점검 실패:", (e as Error).message));
      this.github.watch.schedule();
      // 0.5.0: 연결을 확인하던 중에 서버가 꺼졌으면 카드가 열린 채 남는다. 이미 연결됐으면 끝낸다. 열린 카드가 없으면 아무것도 묻지 않는다.
      this.github.connect.noticed();
      // 0.4.0: 앞 서버가 남긴 브라우저를 치우고, 받다 만 것(브라우저와 agent-browser)을 기다리는 이가 있으면 이어 받는다. 이미 다 있으면 바로 깨운다. 기다리지 않는다.
      void this.siteBrowser?.boot().then(() => { this.siteLogins.boot(); this.browserTeam?.settled(null); }).catch(e => console.warn("브라우저 기동 점검 실패:", (e as Error).message));
      // 봉투는 쓰기 직전에야 write_started 가 된다. 이전 프로세스가 prepared 로 남긴 것은 쓴 적이 없으니 거절로 닫아 다시 보내게 한다.
      for (const dispatch of this.store.listPreparedDispatches()) this.recoverStep(`봉투 ${dispatch.dispatchId}`, () => {
        if (dispatch.baseline.serverEpoch !== this.deliveryEpoch) this.store.updateDispatch(dispatch.dispatchId, "prepared", "rejected");
      });
      // 이미 전달된 것은 되살릴 일이 없다. 전부 훑으면 이력만큼 시작이 느려진다(실측 2,442건에 1.25초).
      for (const d of this.store.listDeliveries()) if (d.status !== "delivered") this.recoverStep(`전달 ${d.id}`, () => this.deliveryRecovery.requeueRejected(d.id));
      for (const d of this.store.listDelivering()) this.recoverStep(`전달 ${d.id}`, () => this.deliveryRecovery.beginRecovery(d.id));
      this.store.releaseHeldBeforeConnection();
      // K(E2): 지난 실행이 남긴 도구 승인 카드는 닫는다. 그 훅은 서버와 함께 끊겨 CLI 가 터미널의 원래 승인 창으로 갔다.
      this.recoverStep("도구 승인 카드", () => this.toolPermissions.closeLeftovers());
      await this.refreshConnection();
      for (const member of this.store.listAllMembers()) this.recoverStep(`${member.id} 세션 복구`, () => {
        // 지난 서버가 잰 서브에이전트 수는 믿지 않는다. 다시 붙은 실행기가 CLI 기록으로 다시 잰다(0.2.7).
        if (member.subagents !== 0 || member.subagentState?.quality !== "unknown") this.store.patchMember(member.id, this.subagentsDown(member.id));
        if (member.origin === "manual") return;
        const project = this.store.requireProject(member.projectId);
        // 0.5.0: 0.1.0 의 기본 방식(headless)은 턴마다 claude 를 따로 띄웠다. 남은 터미널도 프로세스도 없으니 같은 대화를 지금 방식으로 이어 연다(다음 글이 오면 열린다).
        if (member.backend === "headless" && member.origin === "runner" && member.cli === "claude" && member.sessionId) {
          this.store.patchMember(member.id, { backend: "core", paneId: null, lastError: null, ...(member.status === "asleep" ? {} : { status: "offline" as const }) });
          return;
        }
        // 지워진 옛 실행기(herdr·headless)가 띄운 세션이다. 이어 열지도 넘겨받지도 않고, 대표가 새 세션으로 바꿀 때까지 전달을 세워 둔다.
        if (member.backend !== "core" && (member.sessionId || member.paneId)) {
          for (const d of this.store.listPending(member.id)) this.hold(d, "legacy_session");
          this.store.patchMember(member.id, { lastError: "이전 실행기의 세션입니다. 새 core 세션으로 명시적으로 전환해야 합니다" });
          return;
        }
        if (this.watchesCore(member, project)) {
          this.coreSupervisor?.watch(this.runnerMember(member, project));
          if (!this.coreSupervisor && member.paneId) this.store.patchMember(member.id, { lastError: CORE_RECONNECT_HELD_NOTE, fenceCode: "core_reconnect_held" });
        }
      });
      await this.coreSupervisor?.tick();
      await Promise.all([...this.eventQueues.values()]);
      await this.reconcileExecutions();
    } finally { this.recovering = false; }
    this.coreSupervisor?.start();
    this.startTick();
    // 재시작으로 꺼진 팀장을 천천히 다시 연다. 기다리지 않는다: 아래의 전달·깨우기는 이 줄과 따로 간다.
    this.recoverStep("재시작으로 꺼진 팀장 다시 열기", () => { this.restartReopen.adoptRestartNotes(); this.restartReopen.kickRestartWakes(); });
    void this.settleSecretaryAi();
    const checking = this.settleInFlight();
    const ids = new Set(this.store.listUndelivered().map((d) => d.memberId));
    await Promise.all([checking, ...[...ids].map(id => this.pump(id))]);
    await this.ownerFlows.retryOrphans();
  }

  /** 0.5.0: 끝맺지 못한 비서 AI 바꾸기를 마친 뒤, 자동 전환의 다음 일을 본다(풀렸으면 돌아가기, 멈춘 판정 다시 하기). */
  private async settleSecretaryAi(): Promise<void> {
    await this.secretarySwitch.settle().catch(e => console.warn("비서 AI 바꾸기를 끝맺지 못했습니다:", (e as Error).message));
    await this.aiAuto.tick().catch(e => console.warn("비서 AI 자동 전환을 보지 못했습니다:", (e as Error).message));
  }

  /** 읽을 수 없는 행 하나가 서버 시작 전체를 막지 않게 한다. 그 항목은 건너뛰고 기록만 남긴다(다음 틱·점검이 다시 본다). */
  private recoverStep(what: string, step: () => unknown): void {
    try { step(); } catch (e) { console.error("재시작 복구 중 건너뜀:", what, (e as Error).message); }
  }

  /** Every backend uses persisted item evidence; legacy missing envelopes stay fenced. */
  private async settleInFlight(): Promise<void> {
    try {
      await this.deliveryRecovery.tick();
      this.ownerFlows.reconcileTodoCorrections();
      this.reconcileRejectedExecutions();
      this.releaseSlots();
      this.retryCancelAfterHooks();
    } finally { this.scheduleRecoveryCheck(); }
  }

  /**
   * 여러 직원의 펌프를 한 번에 쏟아내면 그 동기 구간과 뒤따르는 마이크로태스크가 소켓·타이머보다 먼저 돌아
   * HTTP·WebSocket·터미널 스트림이 그동안 멈춘다. 직원마다 차례를 넘겨 사이에 다른 일이 돌게 한다(직원별 순서는 rt.pumping 이 지킨다).
   */
  private pumpEach(ids: string[]): void {
    const [first, ...rest] = ids;
    if (first === undefined || this.closed) return;
    void this.pump(first);
    if (rest.length) setImmediate(() => this.pumpEach(rest));
  }

  private lastStallCheck = 0;
  /**
   * 정체 감지는 프로젝트의 전달 이력을 통째로 읽는다. 5초 점검·30초 틱·전달 확인이 저마다 돌리던 것을 10초에 한 번으로 묶는다
   * (판정 기준이 60초·120초라 그보다 자주 볼 까닭이 없다).
   */
  private detectStallsSoon(): void {
    // 복구 중에는 보지 않는다. 그동안 다시 밀기(nudgeStalled)는 아무것도 하지 않는데 '이미 밀어 봄'으로 세져, 다음 점검이 곧바로 알리게 된다.
    // 복구가 끝나면 recover() 의 전달 확인(settleInFlight)이 곧바로 다시 본다.
    if (this.recovering || this.closed) return;
    if (Date.now() - this.lastStallCheck < Math.min(10_000, this.timings.healthMs * 2)) return;
    this.lastStallCheck = Date.now();
    this.rejudgeQuietVerdicts();
    this.store.detectDeliveryStalls();
    this.noticeOverdueCompactions();
  }

  /**
   * 0.2.7 묶음 1 검토(점검 D1-1): 압축 중 판정이 지켜보기 기한(pump-verdict watch "compact")을 넘겼다. 완료 확인 타이머가 없는 미확정 압축
   * (넣기 자체가 불확실했던 send_uncertain, 재시작 뒤 이어 지켜보는 압축)에도 대표에게 '중단' 안내(chat.compact_unconfirmed, 막힘·푸시)를 압축마다 한 번 준다.
   * 정체 글이 안내하는 '다시 확인'은 압축 펜스를 풀지 않고, 미확정 압축을 닫는 길은 '중단'(memberInterrupt → interruptCoreCompaction)이다.
   */
  private noticeOverdueCompactions(): void {
    let ids: string[] = [];
    try { ids = this.store.overdueVerdictMembers("compacting"); } catch (e) { console.warn("압축 확인 알림 실패:", (e as Error).message); return; }
    for (const memberId of ids) {
      try {
        const member = this.store.getMember(memberId);
        const compact = member && this.backendOf(member) === "core" ? this.store.getContextState(memberId)?.compaction : null;
        if (compact && ["sending", "running", "uncertain"].includes(compact.phase)) this.noticeCompactUnconfirmed(memberId, compact.id);
      } catch (e) { console.warn("압축 확인 알림 실패:", memberId, (e as Error).message); }
    }
  }

  /**
   * E3: 끝을 알리는 사건이 빠지면 낡는 판정(일하는 중, 직접 띄운 세션)을 펌프가 다시 판정하게 한다. 기다리는 전달이 있는 팀장만.
   * 예전에는 저장소가 정체 점검 때마다 이 펌프의 메모리 상태를 콜백으로 읽어 '일한다는데 CLI 는 쉬는 중'을 다시 추측했다.
   * 이제는 펌프가 다시 판정해 남기고(busy_unconfirmed), 정체 점검은 그 판정이 기한을 넘겼는지만 본다.
   */
  private rejudgeQuietVerdicts(): void {
    if (this.closed || this.recovering) return;
    let ids: string[] = [];
    try { ids = [...new Set(this.store.listUndelivered().map(d => d.memberId))].filter(id => verdictRejudged(this.store.pumpVerdict(id)?.code ?? "")); }
    catch (e) { console.warn("전달 판정 다시 보기 실패:", (e as Error).message); return; }
    this.pumpEach(ids.filter(id => !this.runtimes.get(id)?.pumping));
  }

  /** 전송 호출이 아직 끝나지 않은 봉투. 단계 제한으로 펌프가 먼저 풀려도 호출이 끝날 때까지 남는다. */
  private readonly liveWrites = new Set<string>();
  /**
   * 0.2.9: 봉투를 넣는 사이(쓰기가 아직 끝나지 않았고 수신도 확인되지 않음)에 그 팀장의 턴 끝이 관측된 실행과 그 끝. 그 턴이 이 봉투로 시작한 것인지는
   * 쓰기 결과가 나와야 안다: 쓰지 못했으면 이 실행의 끝이 아니고(Codex 가 뜨면서 스스로 도는 첫 턴 등), 썼으면 턴 번호로 가린다(executeDispatch).
   * 예전에는 바로 '성공으로 끝남'으로 적어, 넣지도 못한 첫 지시에 보고 보완을 물었다(11-20 실제 Codex: 팀장이 일을 하지 않고 막힘으로 보고).
   */
  private readonly deferredEnds = new Map<string, { event: Extract<RunnerEvent, { type: "turn_end" }>; memberHandled: boolean }>();
  /** 쓰기 결과를 아직 기다리는 봉투(executeDispatch 가 답을 받아 deferredEnds 를 정리할 것이 확실한 동안만). 단계 제한으로 먼저 돌아온 뒤에는 빠진다. */
  private readonly awaitedWrites = new Set<string>();

  private readonly startedAt = Date.now();

  /**
   * 이 봉투의 쓰기에서 더 올 것이 없다: 전송 호출이 끝났고(또는 쓴 프로세스가 죽었고) 그 뒤 writeSettleMs 가 지났다.
   * 이전 프로세스의 쓰기는 이 프로세스가 뜬 때부터 센다. 적힌 시각은 쓰기를 시작한 때라, 죽기 직전까지 돌던 호출을 일찍 끝난 것으로 본다.
   */
  writerDone(dispatch: DeliveryDispatch): boolean {
    return !this.liveWrites.has(dispatch.dispatchId) && Date.now() - Math.max(Date.parse(dispatch.updatedAt), this.startedAt) >= this.timings.writeSettleMs;
  }

  /** 이 프로세스의 전송 호출이 아직 돌아오지 않은 봉투인가. 사라진 터미널의 봉투도 그 호출이 끝난 뒤에 판정한다. */
  writing(dispatch: DeliveryDispatch): boolean {
    return this.liveWrites.has(dispatch.dispatchId);
  }

  /**
   * core 실행기에 원래 쓰기의 상태를 알려 준다. 예전에는 영수증이 없으면 언제나 '미해결'이라 자동 재전송, 위험 동의 재전송,
   * '그만 보내기' 뒤의 해제가 모두 동작하지 않았고, 전송 중 재시작 한 번이 그 직원의 대기열을 영영 막았다.
   * - prepared: 쓰기 직전에야 write_started 로 바뀐다. 쓴 적이 없다.
   * - write_started/unknown: 전송 호출이 끝나고 writeSettleMs 가 지나면 더 올 것이 없다(결과는 모른다: unconfirmed).
   * - 다른 입력이 없었다는 판단: 대표가 중복 위험에 동의했거나, 보낸 뒤 CLI 의 턴 번호가 그대로다.
   * 실제로 다시 쓸지는 실행기가 기록·입력칸·쉬는 상태를 다시 확인해 정한다.
   */
  dispatchQuiescence(memberId: string, dispatch: DeliveryDispatch): { originalWrite: "not_written" | "rejected" | "settled" | "unresolved"; externalInput: boolean | null; unconfirmed?: boolean; riskApproved?: boolean } {
    const riskApproved = dispatch.items.length > 0 && dispatch.items.every(item => this.store.getDelivery(item.deliveryId) && this.store.getDeliveryRetry(item.deliveryId).retryReason?.startsWith("delivery_risk:"));
    const runner = this.runners.get("core");
    const observed = runner instanceof CoreRunner ? runner.observationState(memberId) : null;
    const untouched = !!observed && observed.failures === 0 && dispatch.baseline.turn !== null && observed.turn === dispatch.baseline.turn;
    const externalInput = riskApproved || untouched ? false : null;
    if (dispatch.transportState === "rejected") return { originalWrite: "rejected", externalInput, riskApproved };
    if (dispatch.transportState === "prepared") return { originalWrite: "not_written", externalInput, riskApproved };
    if (dispatch.transportState === "accepted") {
      const delivered = dispatch.items.every(item => this.store.getDelivery(item.deliveryId)?.status === "delivered");
      return { originalWrite: "settled", externalInput: delivered ? null : externalInput, unconfirmed: !delivered, riskApproved };
    }
    if (!this.writerDone(dispatch)) return { originalWrite: "unresolved", externalInput: null };
    return { originalWrite: "settled", externalInput, unconfirmed: true, riskApproved };
  }

  /** 단계 제한 뒤 늦게 끝난 전송 호출의 확정 결과(쓰지 않음·거절·수신)를 받아 '확인 필요'로 남은 봉투를 닫는다. */
  private lateSendResult(memberId: string, dispatch: DeliveryDispatch, late: SendResult): void {
    if (this.closed || !this.store.getMember(memberId)) return;
    if (!late.ok && !["not_written", "rejected"].includes(late.deliveryEffect ?? "unknown")) return;
    const at = new Date().toISOString();
    try {
      this.deliveryRecovery.recordResult(dispatch.dispatchId, late.ok ? { ...late, receipt: late.receipt ?? { dispatchId: dispatch.dispatchId, receivedAt: at, source: "transport" } } : late);
      const run = this.store.getExecutionJournal(dispatch.dispatchId);
      if (run && run.phase === "unknown") this.store.saveExecutionJournal({ ...run, ...(late.ok
        ? { phase: late.started ? "running" as const : "received" as const, inputReceivedAt: at, startedAt: late.started ? at : null, turn: late.turn ?? run.turn }
        : { phase: "ended" as const, result: "error" as const, reason: late.detail ?? late.reason, endedAt: at, startedAt: null, lastProgressAt: null, turn: null }), updatedAt: at });
      this.store.appendActivity(memberId, "system", textRef(late.ok ? "activity.late_receipt" : "activity.late_not_written"), `late-result:${dispatch.dispatchId}`);
    } catch (e) { console.warn("늦은 전송 결과 처리 실패:", memberId, (e as Error).message); return; }
    void this.pump(memberId);
  }

  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 전달 확인은 1·3·10초 간격으로 다시 보도록 적어 두지만 도는 곳은 30초 틱뿐이었다. 그래서 실제로 전달된 글도
   * 최대 30초씩 '확인 중'으로 그 직원의 대기열을 막았다. 다음 확인 시각이 틱보다 이르면 그때 한 번 더 본다.
   */
  private scheduleRecoveryCheck(): void {
    if (this.closed || this.recoveryTimer) return;
    // 방금 돈 확인이 그대로 둔 지난 시각(보관된 프로젝트, 직접 조작 중, 읽기 실패)은 30초 틱에 맡긴다. 세면 1초마다 영원히 다시 돈다.
    const next = this.store.nextDeliveryCheckAt(this.deliveryRecovery.lastRunAt), now = Date.now();
    // 일하는 직원을 기다리는 확인은 몇 시간씩 이어질 수 있다. 5초보다 자주 보지 않는다.
    const due = Math.min(next.active ?? Infinity, next.waiting === null ? Infinity : Math.max(next.waiting, now + 5000));
    if (due - now >= this.timings.tickMs) return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      void this.settleInFlight().catch(e => console.warn("전달 확인 실패:", e));
    }, Math.max(due - Date.now(), 1000));
    this.recoveryTimer.unref?.();
  }

  private reconcileRejectedExecutions(): void {
    for (const run of this.store.listPendingExecutions()) {
      const dispatch = this.store.getDispatch(run.runId);
      if (!dispatch || run.startedAt || run.inputReceivedAt) continue;
      // 받았는지 모른 채 닫힌 봉투: 쓰기는 끝났고 항목은 모두 '그만 보내기'나 새 봉투로 넘어갔다. 그 실행 기록이 남으면
      // 끝날 턴이 없는데도 '일하는 중'으로 세어져 그 직원의 전달이 계속 멈춘다.
      const abandoned = dispatch.transportState === "accepted" && dispatch.items.every(item => {
        const d = this.store.getDelivery(item.deliveryId);
        return !d || d.status !== "delivered" && (this.store.getDeliveryRecovery(d.id)?.phase === "stopped" ||
          this.store.latestDispatchFor(d.memberId, d.id)?.dispatchId !== dispatch.dispatchId);
      });
      if (dispatch.transportState !== "rejected" && !abandoned) continue;
      const at = new Date().toISOString();
      this.store.saveExecutionJournal({ ...run, phase: "ended", result: "error", reason: dispatch.transportState === "rejected" ? run.reason ?? "not_written" : "unconfirmed_closed", endedAt: at, updatedAt: at });
    }
  }

  /** 대표의 전달 복구 요청(다시 확인·위험 동의 재전송·그만 보내기). 결정이 다음 틱을 기다리지 않고 곧바로 반영되게 한다. */
  async recoverDelivery(deliveryId: string, request: DeliveryRecoveryRequest): Promise<DeliveryRecoveryResult> {
    const result = await this.deliveryRecovery.recover(deliveryId, request);
    try {
      const delivery = this.store.getDelivery(deliveryId);
      if (delivery && !this.closed) {
        // 0.2.7 묶음 1(점검 D3-10): 결재 답의 전달을 그만둬 카드가 다시 열렸으면 쉬던 팀장은 다시 결재를 기다리는 중이다.
        const asker = delivery.kind === "answer" ? this.store.getMember(delivery.memberId) : null;
        if (asker?.status === "idle") this.settle(asker);
        // 끝난 쓰기의 펜스와 실행 기록을 닫고, 확인·재전송을 지금 한 번 돌린 뒤 그 직원의 대기열을 민다.
        this.deliveryRecovery.fenced(delivery.memberId);
        void this.settleInFlight().catch(e => console.warn("전달 확인 실패:", e)).then(() => this.pump(delivery.memberId));
      }
    } catch (e) { console.warn("전달 복구 뒤 처리 실패:", (e as Error).message); }
    return result;
  }

  private startTick(): void {
    if (this.tick) return;
    this.apiRecovery.start();
    // 서버가 뜬 뒤 한 번 Gemini 모델 목록을 뒤에서 갱신하고 6시간마다 다시 한다(기다리지 않는다). Gemini 를 쓰는 근거가 없으면 띄우지 않는다.
    this.geminiModels?.start();
    this.tick = setInterval(() => this.onTick(), this.timings.tickMs);
    this.tick.unref?.();
    this.healthTimer = setInterval(() => void this.refreshConnection().catch((e) => console.warn("실행기 상태 확인 실패:", (e as Error).message)), this.timings.healthMs);
    this.healthTimer.unref?.();
    // 시험(bun test)에서는 이 Mac 의 실제 디스크를 보고 할 일을 열지 않게 끈다(시험은 SystemWatch 를 직접 부른다).
    const watchMs = this.timings.systemWatchMs ?? (process.env.NODE_ENV === "test" ? 0 : 60_000);
    if (watchMs > 0) {
      this.systemWatch = new SystemWatch({ store: this.store, home: this.config.home, disk: probeDisk,
        engineFault: () => { const core = this.runners.get("core"); return core instanceof CoreRunner ? core.engineFault() : null; },
        notify: (title, body) => { this.notifyOperations(title, body); }, intervalMs: watchMs, backup: () => this.backupHealth?.() ?? null, loginWaiting: () => this.loginWaiting(),
        // 0.3.0(W12-3): 디스크 부족 단계에 들어서면 잠든 팀장의 안전한 작업본을 치우고, 기록이 있을 때만 할 일 상세에 작업본 줄을 덧붙인다.
        onDiskLow: () => { if (this.store.listAllWorktrees(LIVE_WORKTREE_STATES).length) void this.worktrees.onDiskLow().catch(e => console.warn("작업본 정리 실패:", (e as Error).message)); },
        onDiskRecovered: () => this.continueAfterStorage(),
        onDiskRoom: () => this.continueAfterStorage(false),
        diskDetailExtra: () => [this.workFolders.biggest(), this.worktrees.diskTodoExtra()].filter(line => line !== null) });
      this.systemWatch.start();
      this.workFolders.start();
    }
  }

  /** 0.5.0: 나쁜 Wi-Fi 를 껐다 켜지 못했다(network-guard.ts, 하루에 한 번). Mac 앞의 사람이 할 일이라 본사(없으면 첫 프로젝트)에 적고 알린다. */
  tellWifiFailed(from: string, error: string): void {
    const project = this.store.listProjects()[0], text = textRef("chat.wifi_reconnect_failed", { from: sinceParam(from), error });
    if (project) this.systemMessage(project.id, text);
    this.notifyInbox(textRef("notice.api_usage.title"), text);
  }

  private readonly storageResumedAt = new Map<string, number>();
  /** 저장 공간이 없어 오류로 끝난 직원에게 이어가기를 한 번 넣는다. 그 뒤에 말을 걸어 다시 일한 직원은 걸리지 않는다(storageWaiting). 재운 직원은 깨어날 때 잇는다.
   * 넉넉하지 않을 때(plenty=false)는 한 직원에게 한 시간에 한 번만 넣는다. 자리가 모자란 일을 1분마다 되풀이하지 않게 한다. */
  continueAfterStorage(plenty = true): void {
    for (const member of this.apiRecovery.storageWaiting()) {
      const project = this.store.getProject(member.projectId);
      if (!project || project.archived || !project.runnerEnabled) continue;
      if (member.status === "asleep") { this.apiRecovery.storageAsleep(member.id); continue; }
      if (!["error", "idle", "offline"].includes(member.status)) continue;
      if (!plenty && Date.now() - (this.storageResumedAt.get(member.id) ?? 0) < 3_600_000) continue;
      this.storageResumedAt.set(member.id, Date.now());
      this.apiRecovery.continueAfter(member, STORAGE_RESUME_TEXT);
      if (member.lastError === ERROR_CODES.last_error_storage_full.ko) this.store.patchMember(member.id, { lastError: null });
      void this.pump(member.id);
    }
  }

  /** 로그인을 기다리며 멈춘 총괄·팀장의 이름(CLI 마다). 대표 할 일 하나로 묶는다. 잠든 사람과 보관한 프로젝트는 뺀다. */
  private loginWaiting(): Partial<Record<CliProvider, string[]>> {
    const waiting: Partial<Record<CliProvider, string[]>> = {};
    for (const member of this.store.listAllMembers()) {
      if (member.origin !== "runner" || !this.accounts.loginStopped(member) || this.store.getProject(member.projectId)?.archived) continue;
      (waiting[member.cli] ??= []).push(member.name);
    }
    return waiting;
  }

  /** 전역 실행기가 지금 쓸 수 있는지 다시 본다. 달라졌으면 화면에 알리고, 돌아왔으면 보류된 것을 민다. 겹쳐 불러도 한 번만 묻는다. */
  refreshConnection(): Promise<void> {
    if (!this.healthProbe) {
      let known!: () => void;
      this.healthKnown = new Promise<void>(resolve => { known = resolve; });
      this.healthProbe = this.probeHealth(known).finally(() => {
        known();
        this.healthProbe = null; this.healthKnown = null;
      });
    }
    return this.healthProbe;
  }

  /**
   * 화면 요청용. 연결 상태(실행기가 답하는지)만 다시 보고, 뒤따르는 정리(멈춤 복구·전 직원 재관측·정체 감지)는
   * 기다리지 않는다. 실행기가 늦게 답하면 마지막으로 아는 상태로 진행한다. 정리는 같은 점검이 뒤에서 끝낸다.
   */
  async refreshHealth(waitMs = this.timings.screenWaitMs): Promise<void> {
    const probe = this.refreshConnection();
    probe.catch(e => console.warn("실행기 상태 확인 실패:", (e as Error).message));
    await briefly(this.healthKnown ?? probe.catch(() => {}), waitMs, () => undefined);
  }

  /**
   * Real 2026-11-07 run: one member's pump never settled (queue stuck for minutes, other members fine, gone after a
   * daemon restart) and nothing said where it waited. Report the stage once per pump. Diagnostics only: this never
   * sends, presses Enter, interrupts or resets the pump.
   */
  private reportStuckPumps(timedOutMemberId?: string): void {
    const now = Date.now();
    for (const [memberId, rt] of this.runtimes) {
      if (!rt.pumping || rt.pumpReported || rt.pumpSince === null || now - rt.pumpSince < this.timings.stuckPumpMs && memberId !== timedOutMemberId) continue;
      const member = this.store.getMember(memberId);
      if (!member) continue;
      rt.pumpReported = true;
      const seconds = Math.round((now - rt.pumpSince) / 1000);
      this.store.appendActivity(memberId, "error", textRef("activity.pump_stuck", { seconds: String(seconds), stage: rt.pumpStage ?? textRef("word.unknown") }), `pump-stuck:${rt.pumpSince}`);
      console.warn("전달 펌프 정체:", memberId, rt.pumpStage, `${seconds}s`);
    }
  }

  private controlFenced(member: Member): boolean {
    return member.fenceCode === "control_unknown" ||
      this.store.deferredMemberConfig(member.id)?.signature === `parallel_unknown:${this.store.memberRevisions(member.id).sessionGeneration}`;
  }

  private coreAbsenceConfirmed(member: Member): boolean {
    return member.status === "offline" && !member.paneId && !this.pendingLifecycle(member.id) &&
      this.absentCoreMembers.get(member.id) === this.store.memberRevisions(member.id).sessionGeneration;
  }

  private async probeHealth(known?: () => void): Promise<void> {
    const backend = this.store.effectiveBackend();
    const runner = this.runners.get(backend);
    const state = runner ? await runner.available().catch((e: Error) => ({ ok: false, detail: e.message })) : { ok: false, detail: "실행기가 없습니다" };
    if (this.closed) return;
    if (backend === "core") this.terminal.lastCoreAvailability = state;
    const changed = this.store.setRunnerHealth(backend, { ok: state.ok, detail: state.ok ? null : state.detail });
    known?.();
    await this.recoverStops();
    for (const member of this.store.listAllMembers()) {
      const project = this.store.requireProject(member.projectId);
      if (this.watchesCore(member, project)) this.coreSupervisor?.watch(this.runnerMember(member, project));
      else this.coreSupervisor?.unwatch(member.id);
    }
    await this.coreSupervisor?.tick();
    await this.reconcileExecutions();
    // 엔진이 이제 답해 '터미널 없음'이 확인된 팀장, 서버가 떠 있는 동안 엔진이 다시 시작돼 꺼진 팀장을 이어서 연다.
    this.restartReopen.kickRestartWakes();
    this.reportStuckPumps();
    this.detectStallsSoon();
    if (!changed) return;
    if (!state.ok) return;
    for (const id of new Set(this.store.listUndelivered().map((d) => d.memberId))) void this.pump(id);
    void this.ownerFlows.retryOrphans().catch((e) => console.warn("보류된 말 전달 재시도 실패:", (e as Error).message));
  }

  /**
   * 틱의 한 단계나 직원 한 명의 읽을 수 없는 상태가 나머지 단계와 다른 직원의 전달을 막지 않게 한다.
   * 타이머 콜백에서 새어 나간 예외는 서버 프로세스를 끝낸다.
   */
  private tickStep(name: string, step: () => void): void {
    // 11-16(D4-5): 단계마다 따로 잰다(서버 조립이 지연 감시를 넣었을 때). 1초 넘게 걸린 틱이 다시 나오면 로그에 그 단계 이름이 남는다.
    // 이름에는 팀장 ID 를 넣지 않는다(compact:<id> → tick:compact).
    const measured = this.tickMeasure;
    try { if (measured) measured(`tick:${name.split(":")[0]}`, step); else step(); } catch (e) { this.tickFailed(name, e); }
  }
  private tickMeasure: (<T>(name: string, work: () => T) => T) | null = null;
  /** 서버 조립(bin/iamceo.ts)이 지연 감시(LoopMonitor.run)를 넘긴다. 넘기지 않으면 지금처럼 재지 않는다. */
  measureTickSteps(run: <T>(name: string, work: () => T) => T): void { this.tickMeasure = run; }
  /**
   * 0.3.5: 가장 자주 도는 세 일(전달 처리 pump, 실행기 사건 runner:<종류>, 터미널 관측 observe)에도 이름을 붙인다. 이름이 없어 12-12 이후 멈춤 기록 66건 가운데
   * 54건이 '원인 모름'이었다. 이름에 팀장 ID 는 넣지 않는다. segment 는 await 뒤에 이어지는 구간의 이름이다(LoopMonitor.segment).
   */
  measureWork(run: <T>(name: string, work: () => T) => T, segment: (name: string) => void): void {
    this.workMeasure = { run, segment };
    for (const runner of this.runners.values()) if (runner instanceof CoreRunner) runner.measureWork(segment);
  }
  private workMeasure: { run: <T>(name: string, work: () => T) => T; segment: (name: string) => void } | null = null;
  private measured<T>(name: string, work: () => T): T { return this.workMeasure ? this.workMeasure.run(name, work) : work(); }
  /** 0.3.5: 서버를 켠 뒤 전달 처리(pumpOnce)가 돈 횟수. 5분 상태 줄([vitals])이 앞 줄과의 차이를 적는다. */
  pumpRuns = 0;
  private readonly tickFailures = new Map<string, number>();
  private tickFailed(name: string, error: unknown): void {
    // 같은 실패가 틱마다 되풀이되면 1분에 한 줄만 남긴다.
    const now = Date.now(), key = `${name}:${(error as Error)?.message ?? error}`;
    if (now - (this.tickFailures.get(key) ?? 0) < 60_000) return;
    if (this.tickFailures.size >= 100) this.tickFailures.clear();
    this.tickFailures.set(key, now);
    console.error("틱 단계 실패:", name, error);
  }

  private onTick(): void {
    this.tickStep("api_recovery", () => void this.apiRecovery.tick().catch(e => console.warn("API 복구 확인 실패:", e)));
    this.tickStep("delayed_notice", () => { if (Date.now() - this.lastDeliveryNoticeCheck >= 30_000) { this.lastDeliveryNoticeCheck = Date.now(); void this.draftClear.check(); this.notifyDelayedDeliveries(); } });
    this.tickStep("provisional", () => { if (Date.now() - this.lastProvisionalCheck >= 30_000) { this.lastProvisionalCheck = Date.now(); this.provisional.tick(); } });
    // Gemini 모델 캐시가 없으면(agy 를 나중에 깔았거나 앞 갱신이 실패) 뒤에서 다시 건다. 파일은 10분에 한 번만 본다.
    // 쓰는 근거가 없어 건너뛴 갱신도 여기서 한다(Gemini 팀장을 처음 만든 뒤의 첫 틱).
    this.tickStep("gemini_models", () => this.geminiModels?.ensure());
    this.tickStep("stalls", () => this.detectStallsSoon());
    let members: Member[] = [];
    this.tickStep("members", () => { members = this.store.listAllMembers(); });
    for (const member of members) this.tickStep(`compact:${member.id}`, () => {
      if (this.backendOf(member) !== "core") return;
      this.reconcileCoreCompact(member);
      if (this.store.getContextState(member.id)?.compaction?.phase === "queued") void this.pump(member.id);
    });
    this.tickStep("secretary_switch", () => void this.settleSecretaryAi());
    this.tickStep("in_flight", () => void this.settleInFlight().catch(e => console.warn("전달 확인 실패:", e)));
    this.tickStep("manual_members", () => this.boardHygiene.checkManualMembers());
    // 입력칸을 못 찾았거나(선택 창 등) 소켓이 끊겨 못 맞춘 새 설정을 다시 시도한다.
    for (const m of members) this.tickStep(`config:${m.id}`, () => {
      if ((m.status === "idle" || m.status === "waiting") && this.configPending(m)) void this.pump(m.id);
    });
    // 0.4.0: 비서로 옮기지 못한 프로젝트를 다시 해 보고, 이어 답하기가 끝난 프로젝트를 적는다. 멈춘 글 넘기기보다 먼저다(받을 이가 바뀐다).
    this.tickStep("adoption", () => this.adoption.tick());
    this.tickStep("orphans", () => void this.ownerFlows.retryOrphans().catch((e) => console.warn("보류된 말 전달 재시도 실패:", (e as Error).message)));
    this.tickStep("model_refusals", () => this.refusals.tick());
    // 0.5.0: 처음 쓸 AI 를 고르지 못한 본사·PM. 비서보다 먼저다(비서가 PM 의 AI 를 따라간다).
    this.tickStep("lead_ai", () => this.leadAi.tick());
    // 0.4.0: 쓸 AI 가 없어 멈춘 비서를 늘어나는 간격으로 다시 본다.
    if (this.secretaryGate.on) this.tickStep("secretary_gate", () => this.secretaryGate.tick());
    // 0.3.0(S5): 닫는 때가 지난 소식 창을 비서에게 보낸다(급한 항목은 커밋 뒤 바로 보낸다: Store.onDigestDue).
    this.tickStep("owner_digest", () => { this.secretaryFlows.flushDigests(); });
    // 0.4.0: 때가 된 예약.
    this.tickStep("schedules", () => { void this.scheduleRunner.tick().catch(e => console.warn("예약 실행 실패:", (e as Error).message)); });
    this.tickStep("waits", () => { void this.waits.tick().catch(e => console.warn("적어 둔 기다림 확인 실패:", (e as Error).message)); });
    // 아침 브리핑. 예약이 먼저 들어가고, 그러면 비서가 쉴 때까지 기다린다.
    this.tickStep("openers", () => this.openers.tick());
    // 0.3.0: 모드가 꺼졌는데 잠들지 않은 비서(끌 때 잠재우지 못함)를 다시 잠재운다.
    for (const m of members) if (m.kind === "secretary") this.tickStep(`secretary_retire:${m.id}`, () => this.retryRetiredSecretary(m));
    this.tickStep("pump", () => {
      const ids = new Set(
        this.store
          .listUndelivered()
          .filter((d) => !(d.status === "held" && (d.holdReason === "asleep" || d.holdReason === "runner_disabled")))
          .map((d) => d.memberId),
      );
      this.pumpEach([...ids]);
    });
    this.tickStep("board", () => {
      this.checkStaleTodos();
      this.checkBoardTidy();
    });
    // 0.3.0(W12-2): 10분 간격으로 오래 잠든 팀장의 깨끗한 작업본을 치우고 빌드 폴더 크기를 잰다(기록이 없으면 할 일이 없다).
    this.tickStep("worktree_sweep", () => { if (this.store.listAllWorktrees(LIVE_WORKTREE_STATES).length) void this.worktrees.sweep().catch(e => console.warn("작업본 정리 실패:", (e as Error).message)); });
    this.tickStep("idle_sleep", () => { void this.sleepIdleMembers().catch(e => console.warn("오래 쉰 팀장 재우기 실패:", (e as Error).message)); });
    // 0.3.0(W11): 반영 중 서버가 다시 켜졌는데 그 merge 의 git 이 아직 돌아 기동 복구가 남겨 둔 반영 일지를 다시 본다(일지가 없으면 git 을 부르지 않는다).
    this.tickStep("worktree_merge_journal", () => { void this.worktrees.recheckMerges().catch(e => console.warn("작업본 반영 일지 확인 실패:", (e as Error).message)); });
  }

  /** 0.3.5: 오래 쉰 팀장을 재운다(idle-sleep.ts). 10분에 한 번만 본다. */
  sleepIdleMembers(now = Date.now()): Promise<string[]> { return this.idleSleeper.run(now); }

  /** Passive reminders never pump, start a session, or wake a sleeping member. 판 정리는 board-hygiene.ts 가 맡는다. */
  checkStaleTodos(now = Date.now()): string[] {
    return this.boardHygiene.checkStaleTodos(now);
  }

  checkBoardTidy(now = Date.now()): string[] {
    return this.boardHygiene.checkBoardTidy(now);
  }

  tidyBoard(projectId: string): Promise<TidyResult> {
    return this.boardHygiene.tidyBoard(projectId);
  }

  noteManualCall(member: Member, tool: string): void {
    this.boardHygiene.noteManualCall(member, tool);
  }

  /**
   * 전송은 I/O 전에 봉투를 write_started 로 적는다. 결과(거절 포함)를 적기 전에 실행기와 DB 가 닫히면
   * 쓰지도 않은 글이 재시작 뒤 '전달 확인 중'으로 남는다. 새 펌프는 closed 가 막으므로 돌던 것만 끝난다.
   */
  private async drainPumps(): Promise<void> {
    const active = [...this.runtimes.values()].flatMap(rt => [rt.pumping, rt.starting, rt.reopening]).filter((work): work is NonNullable<typeof work> => !!work);
    if (!active.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      Promise.allSettled(active).then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(this.timings.shutdownDrainMs, 0)); }),
    ]);
    if (timer) clearTimeout(timer);
    if (!drained) console.warn(`종료: 진행 중인 전달·세션 기동이 ${this.timings.shutdownDrainMs}ms 안에 끝나지 않아 기다리지 않고 닫습니다`);
  }

  /**
   * 0.3.0: 종료 때 작업본 잠금 안의 일(반영·지우기·만들기)이 끝나기를 WORKTREE_SHUTDOWN_WAIT_MS 까지 기다린다. 잠긴 것이 없으면 바로 돌아간다.
   * 서비스 감독자가 15초 뒤 서버를 끝내므로 상한은 그보다 짧다. 넘으면 서버 기록에 한 줄 남기고 닫는다(반영 일지는 다음 기동이 다시 본다).
   */
  private async drainWorktreeWork(): Promise<void> {
    if (await this.worktrees.drainLocks(WORKTREE_SHUTDOWN_WAIT_MS)) return;
    console.warn(`종료: 작업본 반영·정리가 ${WORKTREE_SHUTDOWN_WAIT_MS}ms 안에 끝나지 않아 기다리지 않고 닫습니다(다음 기동 때 다시 확인합니다)`);
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    // 0.3.0: 작업본 잠금 안에서 도는 일(본판 반영·지우기)은 끊지 않고 상한까지 기다린다. 반영 git 은 분리된 프로세스라 서버가 먼저 끝나면
    // 훅을 마저 돈 뒤 아무도 모르는 합치는 중 상태를 남길 수 있다(그래도 남으면 반영 일지를 기동 복구·틱이 다시 본다).
    this.github.watch.stop();
    // 로그인과 브라우저를 끄는 데 9초를 넘기지 않는다: 작업본 기다리기와 함께 돌려 감독자의 15초 안에 끝낸다.
    const browser = briefly(Promise.all([this.siteLogins.close(), this.browserTeam?.stop()]).then(() => this.siteBrowser?.close()), 9_000, () => undefined).catch(e => console.warn("브라우저 끄기 실패:", (e as Error).message));
    // GitHub 의 답이 늦어도 브라우저 닫기가 기다리지 않게 따로 끝낸다.
    const connect = briefly(this.github.connect.close(), 9_000, () => undefined).catch(e => console.warn("GitHub 로그인 끄기 실패:", (e as Error).message));
    await Promise.all([browser, connect, this.drainPumps(), this.drainWorktreeWork(), briefly(this.aiAuto.idle(), WORKTREE_SHUTDOWN_WAIT_MS, () => undefined), briefly(this.checkpoints.idle(), WORKTREE_SHUTDOWN_WAIT_MS, () => undefined), briefly(this.github.watch.idle(), WORKTREE_SHUTDOWN_WAIT_MS, () => undefined)]);
    await Promise.all([...this.terminal.terminalStreamClosers].map(close => close()));
    await this.coreSupervisor?.shutdown();
    await Promise.all([...this.eventQueues.values()]);
    if (this.tick) clearInterval(this.tick);
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.systemWatch?.stop();
    this.builds.close();
    this.workFolders.stop();
    for (const timer of this.turnEndRetries) clearTimeout(timer);
    this.turnEndRetries.clear();
    this.geminiModels?.stop();
    this.geminiQuota?.stop();
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    for (const memberId of [...this.blockedNoticeTimers.keys()]) this.cancelBlockedNotices(memberId);
    for (const memberId of [...this.networkRetries.keys()]) this.noteNetworkRetry(null, false, memberId);
    this.screenPrompts.dispose();
    this.toolPermissions.dispose();
    this.secretaryTurns.stop();
    this.aiAuto.stop();
    for (const rt of this.runtimes.values()) {
      if (rt.turn?.secretary?.tailTimer) clearTimeout(rt.turn.secretary.tailTimer);
      if (rt.compactTimer) clearTimeout(rt.compactTimer);
      if (rt.retryTimer) clearTimeout(rt.retryTimer);
    }
    this.memberFlows.wakeEveryone();
    await this.apiRecovery.shutdown();
    await this.deliveryRecovery.shutdown();
    await Promise.all([...this.runners.values()].map((r) => r.shutdown()));
  }

  // ---- REST 겉면 ----
  async createProject(req: CreateProjectReq): Promise<Project> {
    const goal = req.goal?.trim();
    // 0.5.0: AI 를 고르지 않았으면 이 Mac 에서 쓸 수 있는 것으로 시작한다.
    const first = req.chiefCli ? null : await this.leadAi.first();
    const project = this.store.createProject({ name: req.name, cwd: req.cwd, now: goal, creationGoal: req.goal ?? null });
    this.store.setChiefCli(project.id, req.chiefCli ?? first ?? "claude");
    if (first) this.leadAi.created(project.id, !req.secretaryCli);
    this.adoption.created(project.id, req.secretaryCli);
    // 총괄을 띄우기 전에 남긴다. 첫 기동의 폴더 신뢰 창을 이 답으로 처리한다.
    if (req.trustFolder === true) this.store.trustProjectFolder(project.id, project.cwd);
    if (this.worktrees.writesAllowed()) await this.worktrees.refreshEligibility(project.id);
    if (req.startConductor) {
      const conductor = await this.ensureConductor(project.id);
      if (goal) await this.deliver({ projectId: project.id, memberId: conductor.id, kind: "system", text: formatSystem(`프로젝트 목표: ${guardLines(goal, this.store.secretaryModeOn(project.id))}`) });
    }
    return this.store.requireProject(project.id);
  }

  async patchProject(projectId: string, patch: PatchProjectReq): Promise<Project> {
    if (this.projectPatches.has(projectId) || this.archiving.has(projectId)) throw new ApiError(409, "프로젝트 변경을 처리하는 중입니다. 잠시 뒤 다시 하세요", "project_busy");
    this.projectPatches.add(projectId);
    const awake = new Set(this.store.listMembers(projectId).filter(m => m.status !== "asleep").map(m => m.id));
    try {
      const project = this.store.requireProject(projectId);
      const validated = this.store.validateProjectPatch(projectId, patch);
      if (project.archived && patch.archived !== false && this.store.listMembers(projectId).some(m => m.origin !== "manual" && m.status !== "asleep" && (m.sessionId || m.paneId))) throw new ApiError(409, "보관된 프로젝트의 세션 종료 상태를 확인해야 합니다", "archive_stop_unverified");
      if (Object.entries(validated).every(([key, value]) => project[key as keyof Project] === value)) return project;
      // 작업본의 자리와 git 기록은 프로젝트 폴더에 묶여 있다. 치워도 되는 것은 치우고, 합치지 않은 것이 남았을 때만 거절한다.
      if (validated.cwd !== undefined && validated.cwd !== project.cwd) await this.worktrees.readyToMove(project, validated.cwd);
      await this.beforeProjectPatch(project, patch);
      const saved = this.store.patchProject(projectId, validated);
      const moved = saved.cwd !== project.cwd;
      if ((moved || project.archived && !saved.archived) && this.worktrees.writesAllowed()) await this.worktrees.refreshEligibility(projectId, { moved });
      if (moved) {
        await this.worktrees.followMove(saved, project.cwd);
        this.store.noteFormerProjectFolder(projectId, project.cwd);
        const followed = this.folders.settleProject(saved);
        this.restartReopen.kickRestartWakes();
        for (const member of followed) void this.pump(member.id);
      }
      if (project.archived && !saved.archived || !project.runnerEnabled && saved.runnerEnabled) this.openers.skipPassed(projectId);
      if (project.archived && !saved.archived) this.adoption.unarchived(projectId);
      await this.onProjectPatched(saved, patch);
      return this.store.requireProject(projectId);
    } catch (error) {
      if (!this.store.requireProject(projectId).archived) for (const memberId of awake) {
        if (this.store.getMember(memberId)?.status !== "asleep") continue;
        for (const delivery of this.store.listPending(memberId)) if (delivery.status === "held" && delivery.holdReason === "archived") this.hold(delivery, "asleep");
      }
      throw error;
    } finally {
      this.archiving.delete(projectId);
      this.projectPatches.delete(projectId);
    }
  }

  /** v1 HTTP hook 호환. W9에서 HTTP도 patchProject 한 곳으로 옮긴다. */
  async beforeProjectPatch(project: Project, patch: PatchProjectReq): Promise<void> {
    this.store.validateProjectPatch(project.id, patch);
    if (this.archiving.has(project.id)) throw new ApiError(409, "프로젝트 변경을 처리하는 중입니다. 잠시 뒤 다시 하세요", "project_busy");
    if (patch.runnerEnabled === true && (patch.archived ?? project.archived)) this.requireActive(project);
    if (patch.archived !== true || project.archived) return;
    this.archiving.add(project.id);
    const slept: Member[] = [];
    try {
      this.checkArchivable(project);
      const managed = this.store.listMembers(project.id).filter(m => m.origin !== "manual" && m.status !== "asleep" && (m.sessionId || m.paneId));
      for (const m of managed) {
        const rt = this.runtime(m.id);
        if (rt.starting || rt.reopening || rt.pumping || rt.closing || this.configWrites.has(m.id) || this.terminal.terminalMutations.has(m.id) || this.pendingLifecycle(m.id) || this.store.inputState(m.id).lease) throw new ApiError(409, `${m.name}의 세션을 처리하는 중입니다`, "session_busy");
        try {
          await this.verifyArchiveSession(m);
          await this.runnerOf(m).checkStop?.(this.runnerMember(m, project), { whileWorking: false });
        } catch (e) {
          if (this.backendOf(m) !== "core" && this.skipsArchiveRefusal(m, e)) continue;
          throw this.archiveRefusal(m, e);
        }
      }
      this.checkArchivable(project);
      for (const m of managed) {
        try {
          await this.sleepMember(m.id, { force: true, holdAs: "archived" });
          slept.push(m);
        } catch (e) {
          if (this.backendOf(m) !== "core" && this.skipsArchiveRefusal(m, e)) continue;
          const refusal = this.archiveRefusal(m, e);
          throw new ApiError(refusal.status, `${refusal.message}${slept.length ? ` (${slept.map(s => s.name).join(", ")}의 칸은 이미 끝나 잠든 채로 둡니다)` : ""}`, refusal.code);
        }
      }
      this.checkArchivable(project);
      // 장벽은 DB commit과 큐 보류까지 onProjectPatched가 유지한다.
    } catch (e) {
      for (const m of slept) for (const d of this.store.listPending(m.id)) if (d.status === "held" && d.holdReason === "archived") this.hold(d, "asleep");
      this.archiving.delete(project.id);
      throw e;
    }
  }

  private async verifyArchiveSession(member: Member): Promise<void> {
    const runner = this.runnerOf(member);
    if (this.store.inputState(member.id).lease) throw new ApiError(409, "직접 조작권을 해제한 뒤 보관하세요", "archive_terminal_lease");
    if (runner instanceof CoreRunner && !member.sessionId) {
      // 읽기 poll은 기존 terminal의 nonce만 탐색한다. 식별용 업무를 보내지 않는다.
      await runner.screen(this.runnerMember(member, this.store.requireProject(member.projectId)));
      await Promise.all([...this.eventQueues.values()]);
      member = this.store.requireMember(member.id);
    }
    // Gemini(Antigravity CLI)는 첫 글을 받을 때 대화를 만든다. 한 번도 말을 걸지 않은 총괄·팀장은 대화 id 가 영영 없어, 아래 줄에서
    // '확인하는 중'으로 막으면 기다려도 풀리지 않는다. 잃을 대화가 없으니 보관을 막지 않는다(꺼내서 깨우면 새 세션으로 열린다).
    if (this.geminiNeverConversed(member, runner)) return;
    // Gemini 의 대화 id 는 기다린다고 생기지 않는다(첫 설정·로그인 화면에 걸려 있거나, 대화가 돌았는데 끝내 알아내지 못했다). '확인하는 중'이 아니라 할 일을 알린다.
    if (!member.sessionId && member.cli === "gemini") throw new ApiError(409, ERROR_CODES.archive_gemini_session_unknown.ko, "archive_gemini_session_unknown");
    if (!member.sessionId) throw new ApiError(409, "이어갈 native 세션 기록을 확인하는 중입니다", "resume_record_checking");
    // 한 번도 턴을 돌지 않은 세션은 이어갈 기록이 없는 것이 정상이다. 잃을 대화가 없으니 보관을 막지 않는다(꺼내서 깨우면 새 세션으로 열린다).
    if (this.neverRan(member, runner)) return;
    if ((runner as Runner).sessionExists?.(this.runnerMember(member, this.store.requireProject(member.projectId))) === false) throw new ApiError(409, "이어갈 native 세션 기록을 확인할 수 없습니다", "resume_record_missing");
    if (runner instanceof CoreRunner) {
      // Gemini(Antigravity CLI)의 대화는 CLI 의 SQLite 파일에 있고 IAMCEO 는 그 파일을 읽지 않는다. 아래의 JSONL 기록 대조는 건너뛴다:
      // 이어 열 수 있는지는 위의 sessionExists(실행기)가 '없다'고 확정했을 때만 막는다(모르면 막지 않는다).
      if (member.cli === "gemini") return;
      const log = this.contextLog(member);
      if (!log) throw new ApiError(409, "이어갈 native 세션 기록을 확인할 수 없습니다", "resume_record_missing");
      const records = readJsonlRange(log.root, log.path).records;
      // Claude 줄의 cwd 는 Bash 의 cd 를 따라 바뀌는 지금 폴더라 보지 않는다. 기록 파일은 세션 ID 로 찾았고 줄의 sessionId 로 확인한다.
      if (member.cli !== "codex" && !records.some(record => {
        const entry = jsonObject(record.value);
        return entry?.sessionId === member.sessionId && !entry.isSidechain;
      })) throw new ApiError(409, "현재 native 세션과 일치하는 주 세션 기록을 확인할 수 없습니다", "resume_record_mismatch");
    }
  }

  /**
   * 띄우기만 하고 한 번도 턴을 돌지 않은 세션인가(총괄만 시작한 프로젝트, 첫 지시 없이 추가한 팀장).
   * 기록 파일이 없고, 이 세대에 받아들여진 전달이 없고, 관측된 턴도 0 일 때만 그렇다. 대표가 터미널에 직접 쳐서 턴을 돌렸으면 기록이 생겨 해당하지 않는다.
   * Codex 는 세션 ID 를 스스로 정하고 모르는 채로는 다시 띄울 수 없어(session_unknown) 여기서 다루지 않는다.
   * Gemini(Antigravity CLI)도 대화 ID 를 스스로 정한다(첫 대화 뒤에야 알 수 있다). ID 를 아는 Gemini 세션은 여기서 다루지 않고,
   * ID 를 아직 모르는(대화한 적 없는) Gemini 세션은 geminiNeverConversed 가 따로 본다.
   */
  private neverRan(member: Member, runner: Runner): boolean {
    if (!(runner instanceof CoreRunner) || member.cli === "codex" || member.cli === "gemini" || !member.sessionId) return false;
    if (runner.sessionExists(this.runnerMember(member, this.store.requireProject(member.projectId))) !== false) return false;
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    if (this.store.listDispatches(member.id).some(dispatch => dispatch.identity.sessionGeneration === generation && dispatch.transportState !== "rejected")) return false;
    return !runner.observationState(member.id)?.turn;
  }

  /**
   * 대화 ID 를 모르는 Gemini(Antigravity CLI) 세션이 한 번도 대화한 적이 없는가. agy 는 첫 글을 받을 때 대화를 만들므로(그 전에는 ID 가 없다),
   * 서버가 이 세대에 넣은 것이 없고 턴이 돈 흔적도 없으면 잃을 대화가 없다. neverRan(Claude)과 같은 근거다:
   * - 이 세대에 이 팀장에게 나간 봉투(거절된 것 제외)가 없고, 입력이 들어간 실행 기록·끝나지 않은 실행 기록도 없다.
   * - 쉬는 중이다. 일하는 중·넣는 중이 아니다.
   * - 실행기가 본 턴이 0 이고 CLI 도 쉬는 중이다(대표가 터미널에 직접 쳐서 돌렸거나 돌리는 턴이 있으면 해당하지 않는다).
   * 하나라도 채우지 못하거나 모르면 false 다(부른 쪽이 지금처럼 막는다).
   */
  private geminiNeverConversed(member: Member, runner: Runner): boolean {
    if (member.cli !== "gemini" || member.sessionId || member.status !== "idle") return false;
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    if (this.store.listDispatches(member.id).some(dispatch => dispatch.identity.sessionGeneration === generation && dispatch.transportState !== "rejected")) return false;
    if (this.store.lastWrittenExecution(member.id, generation)) return false;
    if (this.store.listPendingExecutions().some(run => run.memberId === member.id && run.identity.sessionGeneration === generation)) return false;
    if (this.runtime(member.id).turn || this.isBusy(member) || this.store.listDelivering().some(delivery => delivery.memberId === member.id)) return false;
    if (runner instanceof CoreRunner) {
      const seen = runner.observationState(member.id);
      // 관측이 없으면(이 터미널을 아직 못 봤다) 턴이 돌았는지 모른다. 턴 번호는 실행기와 같게 센다(없으면 0, geminiMayHaveConversed).
      if (!seen || (seen.turn ?? 0) > 0) return false;
      // 보고가 없거나 쉬는 중(idle·done)일 때만 대화가 없다고 본다. 그 밖(일하는 중·승인 창·오류)은 턴이 돌았거나 도는 중일 수 있다.
      if (seen.state !== null && seen.state !== "idle" && seen.state !== "done") return false;
    }
    return true;
  }

  /** 안 보이는 직원의 칸은 소켓이 안 닿아도 보관을 막지 않는다. 쓰던 글이 있다는 거절은 언제나 막는다. */
  private skipsArchiveRefusal(m: Member, e: unknown): boolean {
    if (m.status !== "offline" || this.isCannotExit(e)) return false;
    console.warn(`${m.name} 잠재우기 실패:`, (e as Error).message);
    return true;
  }

  private isCannotExit(e: unknown): boolean {
    return (e instanceof CoreError && !e.uncertain && ["busy", "input_busy", "conflict", "unsupported"].includes(e.kind)) || (e instanceof ApiError && e.status === 409);
  }

  private archiveRefusal(m: Member, e: unknown): ApiError {
    const why = (e as Error).message;
    return this.isCannotExit(e) ? new ApiError(409, `${m.name}의 칸을 끝내지 못해 보관할 수 없습니다: ${why}`, "archive_stop_failed") : new ApiError(503, `${m.name}의 칸을 확인하지 못해 보관할 수 없습니다: ${why}`, "archive_stop_unknown");
  }

  async createMember(projectId: string, req: CreateMemberReq): Promise<Member> {
    return (await this.addMember(projectId, req)).member;
  }

  async freshMemberSession(memberId: string): Promise<Member> {
    const member = this.store.requireMember(memberId);
    if (member.origin === "manual") throw new ApiError(400, "직접 띄운 세션은 새로 열 수 없습니다", "manual_session_unsupported");
    // 재실측 문제 18: 막 띄운 비서 CLI 가 준비를 알릴 때까지 잠깐 기다린다(모델을 바꾼 직후의 '새 세션'이 409 close_busy 였다).
    if (member.kind === "secretary" && await this.awaitSecretaryLaunch(memberId)) return this.switchProvider(this.store.requireMember(memberId), { cli: member.cli }, false, true);
    return this.switchProvider(member, { cli: member.cli }, false, true);
  }

  /**
   * 재실측 문제 18: 막 띄운(다시 띄운) 비서 CLI 가 아직 아무 상태도 알리지 않았으면(입력을 한 번도 넣지 않은 이 세대의 터미널) 준비를 알릴 때까지
   * launchSettleMs 까지 기다린다. 그 사이 끝내기는 'Resolve the current CLI turn/dialog' 로 거절돼 '새 세션'·모델 바꾸기가 409 였다(12-21 bench-A:
   * 모델을 바꾸고 48ms 뒤, agy 는 입력 받기까지 약 6초). 창(폴더 신뢰 등)·일하는 중·턴이 돈 터미널은 기다리지 않는다(지금처럼 거절). 기다렸으면 true.
   */
  private async awaitSecretaryLaunch(memberId: string): Promise<boolean> {
    const deadline = Date.now() + this.secretaryTurns.chat.launchSettleMs;
    let waited = false, stopping = false, lastStop = 0;
    for (;;) {
      const member = this.store.getMember(memberId);
      if (!member || member.kind !== "secretary" || this.closed || !member.paneId) return waited;
      // 재실측 문제 14·18: 막 띄운 비서의 준비 턴(대표 말 아님)이 도는 중이면 멈추고 끝나기를 기다린다(대표가 세션·모델을 바꾸는 것이 먼저다. 준비 턴 글은 남지 않는다).
      // agy 가 아직 입력을 받기 전이면 멈춤이 '멈출 턴 없음'으로 거절된다: 1초마다 다시 해 보고, 그동안 준비 턴이 끝나면 그대로 간다.
      const turn = this.runtime(memberId).turn;
      if (turn?.kind === "work" && turn.secretary?.prep) {
        if (!stopping && !turn.interrupted && Date.now() - lastStop >= 1_000) {
          stopping = true;
          lastStop = Date.now();
          void this.secretaryTurns.stopSecretaryTurn(member, turn).catch(() => false).finally(() => { stopping = false; });
        }
        if (Date.now() >= deadline) return waited;
        waited = true;
        await Bun.sleep(100);
        continue;
      }
      const runner = this.runners.get(this.backendOf(member));
      const seen = runner instanceof CoreRunner ? runner.observationState(memberId) : null;
      if (!seen || seen.state !== null || seen.setupError || (seen.turn ?? 0) > 0) return waited;
      const generation = this.store.memberRevisions(memberId).sessionGeneration;
      if (this.runtime(memberId).turn || this.store.lastWrittenExecution(memberId, generation)) return waited;
      if (Date.now() >= deadline) return waited;
      waited = true;
      await Bun.sleep(100);
    }
  }

  /**
   * usage: 사용 한도로 멈춘 팀장의 모델(또는 CLI)을 바꿔 다시 연다(patchMemberConfig). 그 턴은 이미 한도 오류로 끝났으므로, 한도 메뉴 때문에 적힌 막힘(blocked)으로는
   * 거절하지 않는다. 끝내기 전에 한도 메뉴를 Esc 로만 닫고, 끝낸 뒤 그 팀장의 한도 보류를 풀고 하던 일의 이어가기 글을 넣는다(resumeAfterUsageStop).
   * 정말 일하는 중이거나(턴·실행기의 일하는 중·불확실한 입력) 입력칸에 쓰던 글이 있으면 지금처럼 거절한다.
   * 보류를 푼 뒤에 새 터미널 기동만 실패하면(같은 CLI) 던지지 않는다: 설정은 미뤄 두었고 펌프가 곧 새 설정으로 다시 연다(outcome.opened "later").
   * outcome: 실제로 한 일을 부른 쪽에 알린다(총괄의 team_model 답).
   */
  private async switchProvider(member: Member, patch: PatchMemberReq & { cwd?: string }, fromPump = false, freshSession = false, usage: UsageStop | null = null, outcome?: ConfigOutcome, account?: AccountReopen): Promise<Member> {
    const project = this.store.requireProject(member.projectId);
    this.requireActive(project);
    const rt = this.runtime(member.id);
    // 0.2.8: 로그인 오류로 끝난 턴의 막힘(blocked, 설정 막힘 login_required)은 일하는 중이 아니다. 다시 로그인한 뒤 같은 대화로 다시 연다.
    // 0.2.10: Gemini 팀장은 막힘 코드 대신 인증 오류로 끝난 실행으로 가린다(geminiLoginStopped).
    const loginHeld = account === "login" && this.accounts.loginStopped(member);
    // 0.3.0: 세션을 끝내면 적용 기록이 지워진다. 인계 글의 '역할 변경'은 그 전의 기록과 견준다.
    const applied = this.store.getAppliedConfig(member.id), appliedRole = applied?.roleMode ?? null;
    // 멈출 때 하던 실행은 세대를 바꾸기 전에 찾는다(바꾼 뒤에는 새 세대의 기록만 보인다).
    const loginStuck = loginHeld && loginStartStuck(member);
    const loginRunId = loginHeld ? this.accounts.loginStopRun(member) : null;
    const handling = rt.closing || rt.starting || (!fromPump && rt.pumping) || rt.reopening || !!rt.turn || member.status === "working" || (member.status === "blocked" && !usage && !loginHeld);
    if (!handling && (this.isBusy(member) && this.lingering(member) !== null || this.codexIdleLingering(member) !== null)) throw new ApiError(409, ERROR_CODES.cli_switch_background_program.ko, "cli_switch_busy", "cli_switch_background_program");
    if (!handling && this.claudeLingering(member)) throw new ApiError(409, ERROR_CODES.cli_switch_background_task.ko, "cli_switch_busy", "cli_switch_background_task");
    if (handling || this.isBusy(member)) {
      throw new ApiError(409, "일하거나 세션을 처리하는 중입니다. 턴이 끝난 뒤 CLI를 바꾸세요", "cli_switch_busy");
    }
    if (this.store.listDelivering().some((d) => d.memberId === member.id) || this.store.listPending(member.id).some((d) => d.holdReason === "delivery_unknown")) {
      throw new ApiError(409, "전달 여부가 확인되지 않은 입력이 있어 CLI를 바꿀 수 없습니다", "cli_switch_delivery_unknown");
    }
    // 0.4.0: 비서가 쓸 AI 가 로그인되어 있는지는 지금 세션을 끝내기 전에 본다.
    const gated = member.kind === "secretary" && this.secretaryGate.on;
    if (gated) {
      await this.secretaryGate.usable(member, patch.cli!);
      if (rt.closing || rt.starting || rt.reopening || !!rt.turn || (!fromPump && rt.pumping) || this.isBusy(member)) throw new ApiError(409, "일하거나 세션을 처리하는 중입니다. 턴이 끝난 뒤 CLI를 바꾸세요", "cli_switch_busy");
    }
    // 대화가 없던 Gemini 세션(첫 글 전)을 같은 CLI 의 새 설정으로 다시 띄우는 것인가. 이어 열 대화도 인계할 맥락도 없다(끝내기 전에 가린다).
    const pristineRunner = this.runners.get(this.backendOf(member));
    const pristine = !freshSession && patch.cli === member.cli && !!pristineRunner && this.geminiNeverConversed(member, pristineRunner);
    rt.closing = true;
    let changedSession = false;
    let sessionReady = false;
    let usageReleased = false;
    try {
      const targetRunner = this.runners.get(this.store.effectiveBackend());
      // 같은 CLI 라도 세션 기록이 없으면(한 번도 턴을 돌지 않은 세션) 이어 열 것이 없다. reopenOnce 와 같은 판정이다:
      // 없는 세션을 --resume 하면 CLI 가 곧바로 끝나 offline·오류가 됐다. 저장소를 못 읽은 것은 없다는 증거가 아니다.
      const carries = this.secretaryCarries(member);
      // 0.5.0: 새 모델의 문맥 창이 지금 대화보다 작으면 이어 열지 않는다(저절로 압축되거나 거절된다). 새 대화로 열고 이어받기를 싣는다.
      const resumable = !freshSession && patch.cli === member.cli && !!member.sessionId && targetRunner?.sessionExists?.(this.runnerMember(member, project)) !== false
        && !(carries && this.outgrows(member, { ...member, ...patch, cli: patch.cli!, contextWindow: null }));
      // 0.3.1(C6): 비서가 전에 쓰던 CLI 로 돌아오면(gemini → claude → gemini) 그 CLI 의 마지막 세션을 이어 연다(세션 기록이 있을 때만). 다른 CLI 의 대화는
      // 이어 열 수 없지만, 같은 CLI 의 옛 대화에는 대표와 나눈 말이 남아 있다(T14 E8: 새 세션이 앞 질문을 틀리게 답했다).
      const returning = !resumable && !freshSession && member.kind === "secretary" && patch.cli !== member.cli ? this.store.previousSessionFor(member.id, patch.cli!) : null;
      const returned = !!returning && targetRunner?.sessionExists?.(this.runnerMember({ ...member, ...patch, cli: patch.cli!, sessionId: returning }, project)) === true;
      // Validate the target invocation before stopping a working installation.
      const target = { ...member, ...patch, cli: patch.cli!, sessionId: resumable ? member.sessionId : returned ? returning : null, paneId: null };
      if (targetRunner instanceof CoreRunner) {
        const model = this.desiredConfig(target).model;
        if (target.cli === "codex" && model && /^(?:claude[-:]|opus(?:-|$)|sonnet(?:-|$)|haiku(?:-|$))/i.test(model)) throw new ApiError(400, "Codex용 모델을 고르거나 팀원 모델 지정을 기본값으로 되돌리세요", "cli_switch_model_mismatch");
        // Gemini(Antigravity CLI)는 목록에 없는 모델을 시작 전에 오류로 끝낸다. 다른 CLI 의 모델 이름(opus·gpt-…)이 남아 있으면 지금 세션을 끝내기 전에 거절한다.
        if (target.cli === "gemini" && model && !this.models.listed("gemini", model)) throw new ApiError(400, "Gemini용 모델을 고르거나 팀원 모델 지정을 기본값으로 되돌리세요", "cli_switch_model_mismatch_gemini");
        // Gemini(Antigravity CLI)는 띄우기 인자를 만들면서 주입 폴더(규칙·MCP·훅 파일)를 고쳐 쓴다(runner/providers.ts). 실행기와 같은 기록 폴더를 줘야
        // 미리 해 보는 이 검사가, 아직 떠 있는 같은 팀장 세션의 훅 파일을 지우지 않는다(운영 조립의 contextHome 은 데이터 홈이다).
        // 결재함 승인 훅도 실행기와 같게 싣는다(아니면 이 검사가 떠 있는 세션의 훅 설정에서 승인 부분을 지운다).
        const bins = target.cli === "gemini" ? { ...this.config, contextHome: this.config.home, toolPermission: targetRunner.toolPermissionHooks } : this.config;
        try { providerLaunch(this.launchMember(target, project), this.writeRunFiles(target, project, !!target.sessionId), bins); }
        catch (e) { throw launchFailure(400, "cli_config_failed", "CLI 설정을 적용할 수 없습니다", e); }
      }
      // 사용 한도 메뉴가 떠 있으면 Esc 로만 닫는다. 끝내는 동안(closing) 온 턴 끝 이벤트는 버려지므로, 닫으며 끝난 턴이 한도 보류를 다시 걸지 않는다.
      const menuClosed = usage ? await this.usageSwitch.closeUsageMenu(member) : false;
      // Complete the old session before rotating credentials. Failure leaves the original identity intact.
      if ((member.sessionId || member.paneId) && !(freshSession && member.backend !== "core")) {
        try { await this.stopManaged(member, "fresh_session", loginStuck); } // 시작도 못 한 세션에는 끊을 턴이 없다.
        catch (e) {
          if (!(freshSession && member.status === "offline" && e instanceof CoreError && e.kind === "not_found")) {
            if (menuClosed) this.usageSwitch.restoreAfterUsageMenu(member);
            throw e;
          }
        }
      }
      changedSession = true;
      const sameProvider = patch.cli === member.cli;
      // 0.2.8: 다른 계정으로 로그인한 뒤 계정만 바뀐 세션을 같은 대화로 다시 여는 것(설정은 그대로)이면 인계 글 없이 활동 한 줄만 남긴다.
      const accountOnly = !freshSession && sameProvider && !usage && !account && this.accounts.accountOnlyPending(member);
      // 0.2.11: CLI 를 새 판으로 올린 뒤 같은 대화를 새 판으로 다시 여는 것(설정·계정은 그대로)도 인계 글 없이 활동 한 줄만 남긴다.
      const updateOnly = !freshSession && sameProvider && !usage && !account && !accountOnly && this.accounts.updateOnlyPending(member);
      let continued = false;
      this.store.transaction(() => {
        this.endExecution(member, "interrupted", textRef(freshSession ? "why.fresh_session" : "why.settings_changed"));
        this.confirmStop(member.id);
        // 0.2.7: 옛 CLI 와 함께 그 서브에이전트도 끝났다. 수를 모름으로 둔다(요약의 '일하는 중' 수도 다시 낸다). 새 CLI 는 실행기가 다시 잰다.
        this.store.patchMember(member.id, this.subagentsDown(member.id));
        // 검토 지적 2: 압축 중단 표시는 세대의 문맥 상태에 있어 세대를 바꾸면 사라진다. 같은 Claude 세션을 이어 열면 새 세대로 옮긴다.
        const carryStop = this.rotateCompactStop(member, resumable && sameProvider && member.cli === "claude");
        const carryTalk = carries ? handoverTo(this.store, member, returned ? { returning: returning! } : { same: resumable }) : null;
        this.store.archiveAndRotateSession(member.id, patch.cli!, freshSession ? "fresh_session" : sameProvider ? "settings_change" : "provider_switch");
        carryStop();
        carryTalk?.();
        this.notePeersRefused(this.store.requireMember(member.id), applied, this.desiredConfig(target));
        // 옛 터미널은 끝났다. 새 터미널을 띄우기 전에 보류를 풀고 이어가기 글을 줄에 세운다: 띄우기가 실패해도 다음 기동이 그 글부터 넣는다.
        if (usage) continued = this.usageSwitch.resumeAfterUsageStop(member, usage, resumable, account === "usage" ? { kind: "account", label: "" } : sameProvider ? { kind: "model", label: this.usageSwitch.modelLabel(target) } : { kind: "cli", label: cliShortName(patch.cli) });
        if (loginHeld) this.accounts.resumeAfterLoginStop(member, loginRunId, resumable && sameProvider);
      });
      if (usage) { usageReleased = true; if (outcome) { outcome.usage = true; outcome.continued = continued; } }
      // Gemini 에서 다른 CLI 로 바꿨다. Gemini 팀장만의 실행 폴더(규칙·MCP 설정·실행기의 주입 폴더)는 더 쓰이지 않는다: 옛 터미널은 위에서 끝났고
      // 그 안의 토큰은 방금 바뀌어 쓸 수 없지만, 지침과 옛 토큰을 디스크에 남겨 두지 않는다.
      if (member.cli === "gemini" && !sameProvider) this.removeGeminiRunDir(member.id);
      if (resumable) this.store.patchMember(member.id, { sessionId: member.sessionId });
      else if (returned) { this.store.patchMember(member.id, { sessionId: returning }); noteReturnedMemory(this.store, member.id); }
      this.store.patchMember(member.id, { ...patch, ...(freshSession ? { origin: "runner" as const } : {}), backend: this.store.effectiveBackend(), status: "idle", lastError: null });
      // 0.3.0: 비서의 CLI 는 프로젝트의 총괄 CLI(새 팀장의 기본 CLI)가 아니다. 총괄·본사 AI 만 덮는다.
      if (member.kind === "conductor" || member.kind === "root") this.store.setChiefCli(project.id, patch.cli!);
      const opened = `${resumable ? "같은 세션을 새 설정으로 이어 열었습니다" : returned ? "이 CLI 로 전에 쓰던 세션을 이어 열었습니다(그 뒤의 대화는 이어받기로 옵니다)" : !freshSession && sameProvider ? "이어 열 세션 기록이 없어 새 세션으로 열었습니다" : freshSession ? "이전 세션을 이어 열지 않은 새 세션입니다" : "이전 제공자의 세션을 재개하지 않는 새 세션입니다"}.`;
      // 0.3.1(T15·T22): 비서·모드가 켜진 프로젝트·모드를 막 끈 총괄(앞 지침이 PM)의 인계 글은 빈 칸을 빼고 끝 마침표를 다듬는다. PM 이면 역할은 'PM'.
      // 그 밖(모드를 켜지 않은 프로젝트의 CLI·설정 바꾸기)은 예전 글 그대로다.
      // 0.3.1(C6·T22): 모드를 꺼 총괄로 돌아온 세션은 모드 동안의 대표↔비서 대화를 이어받는다(그 대화를 본 적이 없다).
      const backFromPm = member.kind === "conductor" && appliedRole === "pm" && this.desiredConfig(target).roleMode !== "pm" ? conductorHandoverText(this.store, member) : null;
      const handoff = (member.kind === "secretary" || this.store.secretaryModeOn(project.id) || appliedRole === "pm"
        ? [`${this.usageSwitch.configChangeLine(member, target, freshSession, appliedRole)}. ${opened}`, ...handoffLines(member.kind === "conductor" && this.desiredConfig(target).roleMode === "pm" ? PM_LABEL : member.role, member, project), ...(backFromPm ? [backFromPm] : [])]
        : [
          `${this.usageSwitch.configChangeLine(member, target, freshSession, appliedRole)}. ${opened}`,
          `역할: ${member.role}. 현재 상황: ${member.now}. 다음: ${member.next}.`,
          `프로젝트 상황: ${project.now}. board 도구로 대화·결재·작업을 확인하고 계속하세요.`,
        ]).join("\n");
      // 사용 한도로 멈춘 팀장의 모델만 바꿔 같은 대화를 이어 열었다: 이어가기 글(하던 일이 없었으면 활동 한 줄)이 모델을 바꿨다고 이미 알린다.
      // 같은 대화라 역할·상황도 그대로다. 인계 글을 다음 턴에 붙이지 않는다(일반 설정 변경과 새 세션·다른 CLI 는 지금처럼 넣는다).
      // 0.5.0: 비서는 이 인계 글을 받지 않는다. 새로 열거나 되돌아온 대화는 이어받기를 받고, 같은 대화는 그대로 이어진다.
      const handoffNeeded = !carries && !((usage || loginHeld || accountOnly || updateOnly) && sameProvider && resumable) && !pristine && !(loginStuck && !resumable); // 시작도 못 한 세션이면 넘겨줄 맥락이 없다.
      if (accountOnly && resumable) this.store.appendActivity(member.id, "system", textRef("activity.account_reopen"));
      if (updateOnly && resumable) this.store.appendActivity(member.id, "system", textRef("activity.cli_update_reopen"));
      // 재실측 문제 18: 비서 앞에 아직 넣지 않은 앞 설정 바꾸기 인계 글은 이 글이 대신한다(깨우지 않아 쌓였다가 낡은 모델 이름이 다음 봉투에 실렸다).
      if (member.kind === "secretary" && (handoffNeeded || pristine || carries)) this.usageSwitch.dropStaleHandoffs(member.id);
      if (handoffNeeded) this.store.enqueue({ projectId: project.id, memberId: member.id, kind: "system", text: formatSystem(handoff), wake: false });
      const fresh = this.store.requireMember(member.id);
      this.openRunner(fresh);
      const started = await this.startManaged(fresh, project, !!fresh.sessionId, undefined, gated && patch.cli !== member.cli ? "picked" : undefined);
      this.applyStarted(member.id, started, this.desiredConfig(fresh), fresh.sessionId);
      // Gemini: 같은 대화를 이어 띄웠는데 띄운 결과가 다른 대화였다. 이어 연 것으로 답하지 않는다.
      const lostAtLaunch = this.geminiResumeLostAtLaunch(fresh, fresh.sessionId, started);
      sessionReady = true;
      if (handoffNeeded) this.store.appendActivity(member.id, "system", handoff);
      else if (carries && !usage) this.store.appendActivity(member.id, "system", `${this.usageSwitch.configChangeLine(member, target, freshSession, appliedRole)}. ${opened}`);
      if (outcome) outcome.opened = (resumable || returned) && !lostAtLaunch ? "resumed" : "fresh";
      return this.store.requireMember(member.id);
    } catch (e) {
      // Gemini 로 바꾸려다 아무것도 바꾸지 못하고 그만뒀다(옛 세션을 끝내지 못함 등). 미리 해 본 검사가 만든 Gemini 실행 폴더에는 지금도 쓰이는
      // 이 팀장의 토큰이 들어 있다. 이 팀장은 Gemini 가 아니므로 남기지 않는다.
      if (!changedSession && patch.cli === "gemini" && member.cli !== "gemini") this.removeGeminiRunDir(member.id);
      if (changedSession) {
        if (!freshSession && patch.cli === member.cli) {
          this.store.deferMemberConfig(member.id, JSON.stringify(this.desiredConfig(this.store.requireMember(member.id))), true);
          this.store.patchMember(member.id, { status: "offline", lastError: `설정 적용 보류: ${(e as Error).message}` });
        } else this.store.patchMember(member.id, { status: "error", lastError: `새 세션 시작 실패: ${(e as Error).message}` });
      }
      // 사용 한도 보류를 풀고 이어가기 글까지 넣은 뒤에 새 터미널 기동만 실패했다(같은 CLI). 설정은 미뤄 두었고(위) 펌프가 곧 새 설정으로 다시 연다.
      // 실패로 답하면 총괄이 다시 부르다 '이미 그 모델'을 받거나 새 직원을 띄웠다. 지금은 열지 못했고 곧 다시 연다고 답한다.
      if (usageReleased && !freshSession && patch.cli === member.cli && this.store.getMember(member.id)) {
        console.warn(`${member.name}: 사용 한도 보류를 풀고 모델을 바꿨지만 새 터미널을 열지 못했습니다. 곧 다시 엽니다:`, (e as Error).message);
        if (outcome) outcome.opened = "later";
        return this.store.requireMember(member.id);
      }
      throw e;
    } finally {
      rt.closing = false;
      if (sessionReady && !fromPump) void this.pump(member.id);
    }
  }

  /** 보관한 프로젝트는 화면에 없어 멈출 수 없다. 세션을 새로 띄우거나 깨우는 길은 모두 여기서 막는다. */
  private requireActive(project: Project): void {
    if (project.archived || this.archiving.has(project.id)) throw new ApiError(409, "보관된 프로젝트이거나 보관을 처리하는 중입니다. 꺼낸 뒤 다시 하세요", "project_archived");
  }

  /** 전체 설정을 고친다. 실행 방식(backend)은 core 하나라 다른 값은 400 으로 거절한다. */
  async updateSettings(patch: SettingsPatch): Promise<Settings> {
    if (this.settingsWriting) throw new ApiError(409, "설정을 적용하는 중입니다", "settings_busy");
    this.settingsWriting = true;
    try { return await this.updateSettingsOnce(patch); }
    finally { this.settingsWriting = false; this.resumePumps(); }
  }

  private async updateSettingsOnce(patch: SettingsPatch): Promise<Settings> {
    const normalized = this.models.settingsPatch(patch, this.store.getSettings());
    patch = await autoSwitchPatch(normalized.patch, this.store.getSettings(), async cli => await this.secretaryAiState?.(cli) === "ready");
    const response = (settings: Settings): Settings => normalized.resetEfforts.length ? { ...settings, resetEfforts: normalized.resetEfforts } : settings;
    if (this.archiving.size) throw new ApiError(409, "프로젝트 보관을 처리하는 중입니다", "archive_busy");
    // 실행기는 core 하나다. 설정의 backend 값은 출시된 앱이 읽는 칸이라 "core" 로 고정해 둔다.
    if (patch.backend && patch.backend !== "core") throw new ApiError(400, "실행기는 herdr-core 하나입니다", "backend_fixed");
    const chosen = this.store.getSettings().webBrowser, autoBefore = autoSwitchOf(this.store.getSettings());
    if (patch.webBrowser) patch = { ...patch, webBrowser: await this.checkedBrowser(patch.webBrowser, chosen) };
    const settings = this.store.transaction(() => {
      const { ownerAddress: called, ownerMemory: remembered } = this.store.getSettings();
      const saved = this.store.patchSettings({ ...patch, backend: "core" });
      if (saved.ownerAddress !== called) noteOwnerAddressChange(this.store);
      if (saved.ownerMemory !== remembered) noteOwnerMemoryChange(this.store);
      return saved;
    });
    // 0.5.1: 항목 검사를 꺼 둔 동안 온 막힘을 적는다. 이미 적은 보고는 건너뛴다.
    if (patch.checks) fillBlocks(this.store);
    if (!sameChoice(chosen, settings.webBrowser)) {
      // 팀이 열어 둔 화면을 닫고, 열려 있는 로그인 카드를 새 방식으로 다시 그린다. 세션은 아래의 설정 길로 쉴 때 다시 열린다.
      void this.browserTeam?.clear(...WEB_BROWSER_CHANGED).catch(() => undefined);
      this.siteLogins.rechoose();
    }
    this.aiAuto.settingsChanged(autoBefore);
    await this.refreshConnection();
    // 쉬고 있는 세션은 곧바로 새 설정으로 맞춘다. 응답을 터미널 여는 시간만큼 붙잡지 않는다.
    for (const member of this.store.listAllMembers()) if (this.configPending(member)) void this.pump(member.id);
    return response(settings);
  }

  /** 0.5.0: 바꿔도 되는 브라우저 고르기인가. 지금 값과 같으면 그대로 받는다(받은 설정을 통째로 돌려보내는 앱). */
  private async checkedBrowser(next: WebBrowserChoice, now: WebBrowserChoice | undefined): Promise<WebBrowserChoice> {
    const name = next.kind === "custom" ? browserName(next.name) : "";
    if (name === null) throw apiRefuse(400, "web_browser_name");
    const choice: WebBrowserChoice = next.kind === "custom" ? { kind: "custom", name: name! } : { kind: next.kind };
    if (sameChoice(choice, now)) return choice;
    if (choice.kind === "aside" && !this.chosenBrowser.aside.available()) throw apiRefuse(409, "web_browser_no_aside");
    await this.siteLogins.letGo();
    if (this.siteLogins.active) throw apiRefuse(409, "web_browser_busy");
    return choice;
  }
  /** GET /api/site-browser. */
  webBrowserInfo(): WebBrowserInfo { return { choice: this.chosenBrowser.choice(), aside: this.chosenBrowser.aside.available(), logins: !!this.siteBrowser?.hasProfile }; }
  /** DELETE /api/site-browser/logins. */
  async clearWebLogins(): Promise<WebBrowserInfo> {
    await this.siteLogins.letGo();
    if (this.siteLogins.active || this.siteBrowser?.windowed) throw apiRefuse(409, "web_browser_busy");
    try { await this.browserTeam?.clear("대표가 사이트 로그인을 지워 화면을 닫았다"); await this.siteBrowser?.clearLogins(); this.siteLogins.forget(); } catch (e) {
      console.warn("[browser] 로그인 상태를 지우지 못했습니다:", (e as Error).message);
      throw apiRefuse(500, "web_browser_clear_failed");
    }
    return this.webBrowserInfo();
  }

  /** 직원별 모델·effort. null 이면 직급 기본으로 돌아간다. outcome: 실제로 한 일(총괄의 team_model 답에 쓴다). settled: 바꾸기가 끝난 뒤(실패해도), 기다리던 전달이 나가기 전에 할 일. */
  async patchMemberConfig(memberId: string, patch: PatchMemberReq, outcome?: ConfigOutcome, settled?: (ok: boolean) => void): Promise<Member> {
    this.requireActive(this.store.requireProject(this.store.requireMember(memberId).projectId));
    // 재실측 문제 18: 막 띄운 비서 CLI 면 준비를 알릴 때까지(준비 턴이면 멈추고 끝날 때까지) 잠깐 기다린다(모델을 잇달아 바꾸거나 '새 세션' 직후에 바꾸면 끝내기가 거절됐다).
    // 검토 뒤(srv-3): 설정 잠금(configWrites)을 잡기 전에 기다린다. 잡은 채 기다리면 turnStopBlocker 가 session_busy 로 준비 턴 멈춤을 거절해
    // 준비 턴이 저절로 끝날 때까지 붙잡히고, 15초를 넘으면 cli_switch_busy 였다(비서 모드의 CLI 바꾸기는 설정까지 되돌렸다).
    if (this.store.requireMember(memberId).kind === "secretary") await this.awaitSecretaryLaunch(memberId);
    // 0.5.0: 다른 AI 를 빌려 쓰는 비서면 원래 AI 를 고르는 것은 돌아가기, 지금 AI 를 고르는 것은 계속 쓰기다.
    if (patch.cli && this.store.requireMember(memberId).kind === "secretary" && await this.aiAuto.picked(this.store.requireMember(memberId), patch)) return this.store.requireMember(memberId);
    if (this.configWrites.has(memberId)) throw new ApiError(409, "팀원 설정을 적용하는 중입니다", "member_config_busy");
    this.configWrites.add(memberId);
    let ok = false;
    try { const member = await this.patchMemberConfigOnce(memberId, patch, outcome); ok = true; return settled ? (settled(true), this.store.requireMember(memberId)) : member; }
    finally { try { if (!ok) settled?.(false); } finally { this.releaseConfigWrite(memberId); } }
  }

  private releaseConfigWrite(memberId: string): void {
    this.configWrites.delete(memberId);
    if (!this.closed && this.store.getMember(memberId)) void this.pump(memberId);
  }

  private async patchMemberConfigOnce(memberId: string, patch: PatchMemberReq, outcome?: ConfigOutcome): Promise<Member> {
    const before = this.store.requireMember(memberId);
    const beforeCli = before.cli;
    const unchoose = patch.cli && (before.kind === "root" || before.kind === "conductor") ? this.leadAi.chosen(before.projectId) : null;
    // 재실측 문제 2(앱의 '비서 기본값'): Gemini 비서의 모델을 기본으로 되돌리면(null) 지금 세션도 비서 기본(neon · low)으로 연다. 예전에는 직급 기본
    // (agy 기본 carbon medium)으로 열렸다가 다음에 새로 띄울 때만 neon 이 됐다. 설정에는 null(기본)로 남긴다(rememberSecretaryModel).
    // 0.4.0: Claude·Codex 비서도 같다.
    // 0.5.0: 자동 전환이 모델까지 정해 옮기는 것이면 그 값 그대로다(원래 AI 로 돌아갈 때 쓰던 모델이 바뀌지 않게).
    const auto = this.secretarySwitch.owns(memberId);
    const applied = before.kind === "secretary" && !(auto && patch.modelOverride !== undefined) ? this.secretaryDefaultPatch(before, patch) : patch;
    let updated: Member;
    try { updated = await this.usageSwitch.applyMemberConfig(memberId, applied, outcome); }
    catch (e) { if (this.store.getMember(memberId)?.cli === beforeCli) unchoose?.(); throw e; }
    finally {
      if (patch.cli && !auto) this.rememberSecretaryCli(memberId, patch.cli);
      const now = this.store.getMember(memberId);
      if (now?.kind === "secretary" && now.cli !== beforeCli && !auto) this.aiAuto.replaced(now);
    }
    if (!patch.cli || patch.cli === beforeCli) this.rememberSecretaryModel(updated, patch);
    else if (this.secretaryCarries(updated) && !auto) this.secretarySwitch.announce(updated, beforeCli, { reason: "owner" });
    return updated;
  }

  /**
   * 0.4.0: 팀원 화면에서 바꾼 비서의 AI 도 비서 모드 설정에 남긴다. 남기지 않으면 설정 화면에 옛 AI 가 보이고, 껐다 켤 때 말없이 그 AI 로 돌아갔다.
   * 모델·effort 는 덮지 않는다(rememberSecretaryModel). 비서 모드 설정이 바꾼 것이면 이미 같은 값이라 아무 일도 없다.
   * 새 AI 를 띄우지 못해 오류로 끝나도 명부가 이미 새 AI 로 바뀌었으면(다음 글이 그 AI 로 연다) 명부를 따른다. 바뀌지 않았으면 그대로 둔다.
   */
  private rememberSecretaryCli(memberId: string, asked: CliProvider): void {
    try {
      const member = this.store.getMember(memberId);
      // 0.5.0: 잠시 빌린 AI 는 대표가 고른 AI 가 아니다.
      if (member?.kind === "secretary" && member.cli === asked && this.aiAuto.borrowed(member.projectId)?.to !== asked) this.store.setSecretaryMode(member.projectId, { cli: asked });
    } catch (e) { console.warn(`${memberId}: 비서 AI 설정을 남기지 못했습니다:`, (e as Error).message); }
  }

  /**
   * 재실측 문제 2: 비서의 모델을 기본(null)으로 되돌리는 패치면 비서 기본(secretaryOverrides)을 넣은 패치. 아니면 그대로.
   * 0.4.0: Claude·Codex 도 같고, 모델을 적지 않고 AI 만 바꾸는 패치도 새 AI 의 비서 기본으로 연다(앞 AI 의 생각 깊이를 물려받지 않는다).
   * 비서 기본이 생기기 전부터 모델을 정하지 않고 쓰던 Claude·Codex 비서는, 모델을 비워 둔 채 보낸 패치(생각 깊이만 바꾸기 등)로 모델이 바뀌지 않게 둔다.
   */
  private secretaryDefaultPatch(member: Member, patch: PatchMemberReq): PatchMemberReq {
    const cli = patch.cli ?? member.cli, switching = cli !== member.cli;
    if (patch.modelOverride !== null && !(switching && patch.modelOverride === undefined)) return patch;
    if (!switching && cli !== "gemini" && member.modelOverride == null) return patch;
    const mode = this.store.getSecretaryMode(member.projectId);
    const effort = patch.effortOverride !== undefined ? patch.effortOverride : switching ? null : mode.effort ?? null;
    const defaults = this.secretaryOverrides({ ...mode, model: null, effort }, cli);
    return defaults.modelOverride || defaults.effortOverride ? { ...patch, ...defaults } : patch;
  }

  /**
   * 0.3.1(C8): 앱의 팀원 모델 고르기(PATCH /api/members/:id)로 비서의 모델·effort 를 바꿨으면 비서 모드 설정에도 남긴다(비서를 다시 띄울 때 그 값을 쓴다).
   * CLI 를 바꾸는 패치(비서 모드의 CLI 바꾸기 등)는 남기지 않는다: 그 CLI 에 맞춰 고른 값이라 저장된 선택을 덮지 않는다.
   */
  private rememberSecretaryModel(member: Member, patch: PatchMemberReq): void {
    if (member.kind !== "secretary" || (patch.modelOverride === undefined && patch.effortOverride === undefined)) return;
    try {
      // 기본으로 되돌린 값(null)은 null 로 남긴다(지금 세션에 넣은 비서 기본 이름을 굳히지 않는다: secretaryDefaultPatch).
      const picked = { ...(patch.modelOverride !== undefined ? { model: patch.modelOverride === null ? null : member.modelOverride ?? null } : {}),
        ...(patch.effortOverride !== undefined ? { effort: patch.effortOverride === null ? null : member.effortOverride ?? null } : {}) };
      // 0.5.0: 다른 AI 를 빌려 쓰는 동안 고른 모델은 그동안만 쓴다.
      if (!this.aiAuto.pickedModel(member, picked)) this.store.setSecretaryMode(member.projectId, picked);
    } catch (e) { console.warn(`${member.name}: 비서 모델 설정을 남기지 못했습니다:`, (e as Error).message); }
  }

  /**
   * 0.3.1(C8): 비서 모드 설정의 모델·effort 가운데 그 CLI 에 쓸 수 있는 것(Gemini 는 cache/gemini-models.json 목록에 있는 이름만). 아니면 null(CLI 기본).
   * 재실측 문제 2: 설정에 모델이 없고 CLI 가 Gemini 면 실측으로 고른 기본(SECRETARY_GEMINI_DEFAULT, gemini-4-neon · low)을 그 캐시에 있을 때만 쓴다
   * (예전에는 null = agy 기본 carbon medium 이라 첫 답이 중앙 23.8초였다). 저장된 effort 가 그 모델에 맞으면 그것을 쓴다.
   * 0.4.0: Claude·Codex 도 비서 기본(secretaryDefaultModel)을 쓴다. 저장된 모델이 이 CLI 의 것이 아닐 때도(다른 AI 에서 고른 값) 그 AI 의 비서 기본이다.
   */
  private secretaryOverrides(mode: SecretaryModeSetting, cli: CliProvider): { modelOverride: string | null; effortOverride: string | null } {
    // Gemini 모델 이름은 계정마다 다를 수 있어 기본 목록이 아니라 `agy models` 로 받은 캐시(cache/gemini-models.json)에 있을 때만 쓴다.
    const usable = (name: string) => this.models.listed(cli, name) && (cli !== "gemini" || this.models.read().gemini.source === "cli");
    // 3차 실측 N5: 캐시가 없는 새 홈(Gemini 를 처음 쓰는 Mac)에서는 비서 기본이 agy 기본(carbon medium)이었다. 캐시는 Gemini 직원이 생긴 뒤 첫 틱에야 생긴다.
    // 캐시가 없으면 내장 목록(GEMINI_DEFAULT_MODELS)에 있는 기본 이름을 쓴다. agy 1.6.1 은 대화형 세션에서 모르는 --model 을 경고와 함께 계정 기본으로
    // 되돌리고(바이너리의 변경 기록: 'interactive sessions keep the fallback-with-warning behavior') 끝내지 않는다. 옛 agy 처럼 띄우자마자 끝나면
    // 띄울 때만 그 이름을 뺀다(secretaryDefaultHeld, 검토 r4-4: 저장된 지정은 그대로 두어 캐시가 생기면 다시 쓴다). 캐시가 있으면 지금처럼 캐시가 정한다.
    const list = this.models.read()[cli], defaults = secretaryDefaultModel(cli, list);
    // 캐시가 없는 Gemini 에 저장된 이름은 대표가 고른 모델일 수 있다: 그때만 예전처럼 CLI 기본으로 띄운다.
    const foreign = !!mode.model && !usable(mode.model) && (cli !== "gemini" || list.source === "cli");
    if ((!mode.model || foreign) && (defaults.model || defaults.effort)) {
      const wanted = foreign ? null : mode.effort;
      return { modelOverride: defaults.model, effortOverride: wanted && this.models.efforts(cli, defaults.model).includes(wanted) ? wanted : defaults.effort };
    }
    const model = mode.model && usable(mode.model) ? mode.model : null;
    // 엔진 1 보고 4: 저장된 모델이 이 CLI 의 것이 아니면(다른 CLI 에서 고른 값) 그 모델에 맞춰 고른 effort 도 넘기지 않는다
    // (gemini 에서 neon · low 를 고른 비서가 claude 로 바뀌며 --effort low 를 물려받았다).
    const effort = mode.effort && (!mode.model || model) && (cli !== "gemini" || model) && this.models.efforts(cli, model).includes(mode.effort) ? mode.effort : null;
    return { modelOverride: model, effortOverride: effort };
  }

  /** 3차 실측 N5: 캐시 없이 내장 목록의 비서 기본 모델로 띄운 Gemini 비서가 띄우자마자 끝난 적이 있다(메모리. 캐시가 생기면 보지 않는다). */
  private secretaryDefaultRefused = false;

  /**
   * 3차 실측 N5: 모델 목록 캐시 없이(내장 목록으로) 비서 기본 모델을 넣어 띄운 Gemini 비서가 첫 턴도 끝내기 전에 끝났다(옛 agy 는 모르는 --model 을 시작 전에
   * 오류로 끝냈다). 캐시가 생길 때까지 비서를 띄울 때 그 이름을 빼고 CLI 기본으로 띄운다(secretaryDefaultHeld). 대표가 고른 모델(비서 모드 설정의 model)이나
   * 캐시로 확인한 이름이면 건드리지 않는다(서버가 닫는 중의 종료 사건은 onRunnerEvent 가 이미 버린다).
   * 검토 r4-4: 예전에는 저장된 지정을 비워(DB) 캐시가 생겨도 그 비서가 CLI 기본(carbon medium)에 머물렀다. 지금은 띄울 때만 빼고(메모리), 캐시가 생기면
   * 바라는 설정이 다시 기본 이름이 되어 쉬는 때 그 이름으로 다시 연다(configPending). 로그인·네트워크로 끝난 것이어도 캐시가 생기면 저절로 돌아온다.
   */
  private noteSecretaryDefaultRefused(member: Member): void {
    // 이미 빼고 띄운 뒤의 빠른 종료는 모델 탓이 아니다(보통의 빠른 종료 처리 quickExitHeld 가 맡는다).
    if (this.secretaryDefaultRefused || member.kind !== "secretary" || member.cli !== "gemini" || member.modelOverride !== SECRETARY_GEMINI_DEFAULT.model) return;
    try {
      if (this.models.read().gemini.source === "cli" || this.store.getSecretaryMode(member.projectId).model) return;
      this.secretaryDefaultRefused = true;
      this.store.appendActivity(member.id, "system", textRef("activity.secretary_default_model_refused", { model: SECRETARY_GEMINI_DEFAULT.model }));
      // 기다리는 대표 글이 있으면 곧바로 CLI 기본으로 다시 연다(없으면 다음 글이 연다).
      setImmediate(() => { if (!this.closed) void this.pump(member.id).catch(e => console.warn(`${member.name}: 비서 다시 열기 펌프 실패:`, (e as Error).message)); });
    } catch (e) { console.warn(`${member.name}: 비서 기본 모델을 되돌리지 못했습니다:`, (e as Error).message); }
  }

  /**
   * 검토 r4-4: 이 비서를 띄울 때 저장된 비서 기본 이름(SECRETARY_GEMINI_DEFAULT, 대표가 고른 것이 아님)을 빼는가. 캐시가 있으면 캐시에 그 이름이 없을 때,
   * 캐시가 없으면 이 서버에서 그 이름으로 띄운 비서가 곧바로 끝난 적이 있을 때(noteSecretaryDefaultRefused). 띄우기·바라는 설정·명부가 같은 답을 쓴다(memberRun).
   */
  private secretaryDefaultHeld(member: Pick<Member, "kind" | "cli" | "modelOverride" | "projectId">): boolean {
    if (member.kind !== "secretary" || member.cli !== "gemini" || member.modelOverride !== SECRETARY_GEMINI_DEFAULT.model) return false;
    try {
      const cached = this.models.read().gemini.source === "cli";
      if (cached ? this.models.listed("gemini", SECRETARY_GEMINI_DEFAULT.model) : !this.secretaryDefaultRefused) return false;
      return !this.store.getSecretaryMode(member.projectId).model;
    } catch { return false; }
  }

  // ---- 모델·CLI 바꾸기와 사용 한도로 멈춘 팀장 이어 가기: usage-switch.ts 가 맡는다 ----
  /** 총괄의 team_model: 있는 팀장의 모델(과 effort)을 바꾼다. 앱의 팀장 설정 변경(patchMemberConfig)과 같은 길이다. */
  changeMemberModel(memberId: string, patch: Pick<PatchMemberReq, "modelOverride" | "effortOverride">): ReturnType<UsageSwitch["changeMemberModel"]> {
    return this.usageSwitch.changeMemberModel(memberId, patch);
  }

  /** 보관하면 화면에서 사라진다. 답을 기다리는 세션이나 일하는 세션을 두고 사라지면 아무도 풀어 줄 수 없다. */
  private checkArchivable(project: Project): void {
    const members = this.store.listMembers(project.id);
    if (this.settingsWriting) throw new ApiError(409, "실행 설정을 처리하는 중입니다", "runner_settings_busy");
    for (const member of members) {
      const rt = this.runtime(member.id);
      if (rt.starting || rt.reopening || rt.pumping || rt.closing || this.configWrites.has(member.id) || this.terminal.terminalMutations.has(member.id)) throw new ApiError(409, `${member.name}의 세션을 처리하는 중입니다`, "session_busy");
    }
    const busyNow = (m: Member) => m.status === "working" || m.status === "blocked" || this.jobsLeft(m.id) || (m.origin !== "manual" && (this.isBusy(m) || this.claudeLingering(m) || this.codexIdleLingering(m) !== null));
    // 정말 일하는 팀장을 먼저 알린다. 백그라운드 프로그램·뒤 작업만 남은 팀장(쉬는 중으로 보인다)은 그 까닭을 따로 알린다(핫픽스 B·C, 0.2.11 Codex 0.172).
    const programs = (m: Member) => this.lingering(m) ?? this.codexIdleLingering(m);
    const busy = members.find((m) => busyNow(m) && programs(m) === null && !this.claudeLingering(m)) ?? members.find(busyNow);
    if (busy && programs(busy) !== null) throw new ApiError(409, `${josa(busy.name, "이")} 턴은 끝냈지만 Codex가 띄운 백그라운드 프로그램이 아직 돌고 있어 보관할 수 없습니다. 터미널에서 /stop 으로 닫은 뒤 보관하세요`, "archive_member_working", "archive_background_program");
    if (busy && this.claudeLingering(busy)) throw new ApiError(409, `${josa(busy.name, "이")} 턴은 끝냈지만 Claude가 띄운 뒤 작업이 아직 돌고 있어 보관할 수 없습니다. 그 작업이 끝난 뒤 보관하세요`, "archive_member_working", "archive_background_task");
    if (busy) throw new ApiError(409, `${josa(busy.name, "이")} 일하는 중이라 보관할 수 없습니다`, "archive_member_working");
    // 0.5.0: 이 프로젝트의 비서만 걸린 사용 한도 카드는 보관하면 함께 거둔다(secretary-auto-switch.ts archived).
    const limited = (d: Decision) => d.kind === "usage_limit" && this.aiAuto.waits(project.id) && !!d.usageLimit?.memberIds.length && d.usageLimit.memberIds.every(id => members.some(m => m.id === id && m.kind === "secretary"));
    const open = this.store.listDecisions(project.id).filter((d) => d.status === "open" && !limited(d)).length;
    if (open > 0) throw new ApiError(409, `열린 결재 ${open}건에 답한 뒤 보관하세요`, "archive_open_decisions");
    const todos = this.store.listTodos(project.id).filter((t) => !t.done).length;
    if (todos > 0) throw new ApiError(409, `안 한 할 일 ${todos}건을 처리한 뒤 보관하세요`, "archive_open_todos");
  }

  async onProjectPatched(project: Project, patch: PatchProjectReq): Promise<void> {
    try {
      if (patch.archived === true) {
        // 사전 hook에서 전원 종료했다. commit 뒤 새 입력은 없다.
        this.aiAuto.archived(project.id);
        for (const d of this.store.listUndelivered(project.id)) if (d.status === "queued" && d.attempts === 0) this.hold(d, "archived");
      }
      if (patch.runnerEnabled === false) this.aiAuto.rested(project.id);
      if (patch.runnerEnabled === true) {
        this.store.setRunnerByAdopt(project.id, false);
        if (patch.archived !== false) await this.enableProject(project.id);
      }
    } finally { this.archiving.delete(project.id); }
    // E3: 보관하거나 실행을 끄면 기다리던 전달의 까닭이 바뀐다. 펌프가 다시 판정해 남기게 한다(펌프는 그 상태에서 보내지 않는다).
    if (patch.archived === true || patch.runnerEnabled === false) for (const id of new Set(this.store.listUndelivered(project.id).map(d => d.memberId))) void this.pump(id);
    // 보관을 풀면 그 프로젝트에 기다리는 전달이 있는 팀장을 모두 다시 판정한다. 보관 전에 잠들어 '잠들 때 보류'만 남은 팀장도
    // 판정이 '보관됨'으로 남지 않게 한다(펌프는 그 팀장을 깨우지 않고 asleep_hold 로 판정만 한다. 30초 틱은 이런 팀장을 건너뛴다).
    if (patch.archived === false) for (const id of new Set(this.store.listUndelivered(project.id).map(d => d.memberId))) void this.pump(id);
    // 0.3.0(W12-3): 보관한 프로젝트의 일하지 않는 팀장의 안전한 작업본을 시간 조건 없이 치운다(기록이 없으면 할 일이 없다).
    if (patch.archived === true && this.store.listWorktrees(project.id, LIVE_WORKTREE_STATES).length) void this.worktrees.onProjectArchived(project.id).catch(e => console.warn("작업본 정리 실패:", (e as Error).message));
  }

  /** cli(0.5.0): 만들 때 고른 AI 로 총괄을 띄우지 못한 프로젝트에서 다른 AI 를 골라 다시 시작한다. 이미 떠 있는 총괄에는 쓰지 않는다(AI 바꾸기는 따로 있다). */
  async startConductor(projectId: string, cli?: CliProvider): Promise<Member> {
    const project = this.store.requireProject(projectId);
    this.requireActive(project);
    // 먼저 본다. 실행기가 없는데 켜 두면 연결된 것처럼 보인다.
    const backend = this.store.effectiveBackend();
    const runner = this.runners.get(backend);
    if (!runner) throw new ApiError(503, `실행기가 없습니다: ${backend}`, "backend_missing");
    const available = await runner.available();
    if (!available.ok) throw new ApiError(503, available.detail ?? "실행기를 쓸 수 없습니다", "backend_unavailable");
    this.requireActive(this.store.requireProject(projectId));
    if (!project.runnerEnabled) { this.store.patchProject(projectId, { runnerEnabled: true }); this.openers.skipPassed(projectId); }
    if (cli) {
      const lead = this.store.getConductor(projectId);
      if (lead && lead.cli !== cli && !lead.sessionId && !lead.paneId) await this.patchMemberConfig(lead.id, { cli });
      else { this.leadAi.chosen(projectId); if (!lead) this.store.setChiefCli(projectId, cli); }
    }
    const conductor = await this.ensureConductor(projectId);
    if (conductor.status === "asleep") await this.resumeMember(conductor.id);
    // 0.3.0: 비서 모드면 대표 글을 받을 비서도 띄운다(잠들었으면 깨운다). 멈춘 대표 글은 아래 enableProject 가 비서에게 넘긴다.
    // 비서를 띄우지 못해도 총괄 시작과 멈춘 글 넘기기는 이어 한다(대표 글은 비서 앞에 붙잡아 두고 펌프가 다시 연다: OwnerFlows.adoptOrphans).
    if (this.store.secretaryModeOn(projectId)) {
      await this.ensureSecretary(projectId).catch(e => console.warn(`${project.name} 비서를 띄우지 못했습니다(총괄 시작은 이어 합니다):`, (e as Error).message));
    }
    await this.enableProject(projectId);
    return this.store.requireMember(conductor.id);
  }

  private async enableProject(projectId: string): Promise<void> {
    this.requireActive(this.store.requireProject(projectId));
    await this.ownerFlows.adoptOrphans(projectId);
    this.aiAuto.enabled(projectId);
    await Promise.all(this.store.listMembers(projectId).map((m) => this.pump(m.id)));
  }

  // ---- 대표 쪽 업무 흐름(메시지·결재 답·할 일): flows/owner.ts 가 맡는다 ----
  resendMessage(existing: Message): Promise<Message> {
    return this.ownerFlows.resendMessage(existing);
  }

  sendUserMessage(projectId: string, req: SendMessageReq): Promise<Message> {
    return this.ownerFlows.sendUserMessage(projectId, req);
  }
  /** 0.4.0(S4): 코드 줄에 단 의견(POST /api/projects/:id/changes/review). */
  sendReview(projectId: string, req: ReviewReq, lines: ReviewLine[]): Promise<Message> {
    return this.ownerFlows.sendReview(projectId, req, lines);
  }

  dropTodo(todoId: string, reason?: string): Promise<Todo> {
    return this.ownerFlows.dropTodo(todoId, reason);
  }

  setTodoDone(todoId: string, done: boolean, completion?: { note?: string; fileIds?: string[]; outcome?: "done" | "dropped" | "delegated" }): Promise<Todo> {
    return this.ownerFlows.setTodoDone(todoId, done, completion);
  }

  setTodoDoneV2(todoId: string, request: TodoDoneRequest, precondition: RevisionPrecondition): Promise<TodoWriteResult> {
    return this.ownerFlows.setTodoDoneV2(todoId, request, precondition);
  }

  dropTodoV2(todoId: string, request: { reason?: string }, precondition: RevisionPrecondition): Promise<TodoWriteResult> {
    return this.ownerFlows.dropTodoV2(todoId, request, precondition);
  }

  /** 0.4.0(S2): 추천안으로 먼저 하기를 기다리게 하거나(hold) 다시 켜거나(resume) 바로 시작한다. */
  setProvisional(decisionId: string, action: ProvisionalAction): Decision {
    this.requireActive(this.store.requireProject(this.store.requireDecision(decisionId).projectId));
    return this.provisional.act(decisionId, action);
  }

  reopenDecision(decisionId: string): Promise<Decision> {
    return this.ownerFlows.reopenDecision(decisionId);
  }

  /** K(E2): 팀장의 CLI 가 도구 승인 창 앞에서 올린 요청(/agent/permission). 결재 카드를 띄우고 한 번 기다린다. */
  async requestToolPermission(member: Member, input: ToolPermissionRequest, signal?: AbortSignal): Promise<ToolPermissionPoll> {
    return this.toolPermissions.request(member, input, signal);
  }
  /** 0.3.4: 글로 답한 화면 카드에 온 답이 앞의 것과 같은가. null 이면 그런 카드가 아니다(글은 저장하지 않아 저장소가 견줄 수 없다). */
  /** 이 답을 서버가 스스로 처리하는가(오래된 작업 폴더 카드, 0.4.0 의 서버 카드). 그러면 실행기 연결을 묻지 않는다. */
  handlesAnswer(decisionId: string, req: AnswerReq): boolean { return this.workFolders.owns(decisionId) && !req.note?.trim() || serverCards(this.store).handles(decisionId, req); }
  sameTypedAnswer(decisionId: string, req: AnswerReq): boolean | null { return this.toolPermissions.sameTypedAnswer(decisionId, req); }
  /** K(E2): 같은 카드를 다시 기다린다(/agent/permission/wait). */
  async waitToolPermission(member: Member, id: string, signal?: AbortSignal): Promise<ToolPermissionPoll> {
    return this.toolPermissions.wait(member, id, signal);
  }

  async answerDecision(decisionId: string, req: AnswerReq): Promise<Decision> {
    // K(E2): 도구 승인 카드의 답은 기다리는 훅에(0.3.4 화면 카드면 터미널의 창에) 바로 돌려준다. 팀장에게 결재 답 글로 보내지 않는다.
    if (this.store.requireDecision(decisionId).kind === "tool_permission") return this.toolPermissions.answerCard(decisionId, req);
    if (this.store.requireDecision(decisionId).kind === "usage_limit") {
      const card = this.store.requireDecision(decisionId);
      this.requireActive(this.store.requireProject(card.projectId));
      const choice = req.choice ?? "";
      if (choice !== "resume" && !choice.startsWith(USAGE_MODEL_PREFIX)) throw new ApiError(400, "이어가기나 다른 모델만 선택할 수 있습니다", "usage_choice_invalid");
      // 이 카드에 답한 것이 아직 도는 중이다(모델을 바꾸는 데는 팀장마다 Esc·끝내기·다시 열기가 차례로 걸린다). 같은 답은 그 결과를 함께 받고,
      // 다른 답(다른 기기, 다시 누른 다른 버튼)은 앞 답의 결과를 성공으로 받아 가지 않게 409 로 돌려보낸다. 두 전환이 같은 팀장들을 함께 바꾸지도 않는다.
      const running = this.usageAnswers.get(decisionId);
      if (running) {
        if (running.choice === choice) return running.task;
        throw new ApiError(409, "다른 선택을 처리하는 중입니다. 잠시 뒤 카드를 다시 확인해 주세요", "usage_choice_busy");
      }
      // 0.5.0: '비서는 …로 답하기'와 '풀릴 때까지 기다리기'. 대화의 버튼과 같은 일이고 비서에게만 걸린다.
      if (choice.startsWith(ANSWER_PREFIX)) return this.aiAuto.answerCard(card, choice);
      const model = choice.startsWith(USAGE_MODEL_PREFIX) ? choice.slice(USAGE_MODEL_PREFIX.length) : null;
      // 그 CLI 의 모델 목록에 없는 값(다른 CLI 의 모델 포함)은 거절한다.
      if (model !== null && !this.models.read()[card.usageLimit?.cli ?? "claude"].models.some(option => option.value === model)) throw new ApiError(400, "이 CLI의 모델 목록에 없는 모델입니다", "model_unknown");
      // 같은 모델 답이 다시 왔다(응답을 잃은 앱의 재시도 등). 이미 바꿔 카드가 닫혔으면 한 번만 한 것으로 답한다.
      if (model !== null && card.status !== "open" && this.apiRecovery.answeredWith(decisionId) === choice) return card;
      if (card.status !== "open" || req.expectedVersion && req.expectedVersion !== card.updatedAt) throw new ApiError(409, "알림 상태가 바뀌었습니다. 다시 확인해 주세요", "usage_notice_changed");
      // 카드의 판은 푸시 알림에 묶여 팀장이 붙거나 빠져도 오르지 않는다. 앱이 본 팀장을 함께 보냈으면 그것으로 확인한다:
      // 대표가 A 만 보이는 카드에서 고른 모델로 그 사이 붙은 B 까지 바꾸지 않는다.
      if (model !== null && req.memberIds && !sameMembers(req.memberIds, card.usageLimit?.memberIds ?? [])) throw new ApiError(409, "카드의 팀장이 바뀌었습니다. 카드를 다시 확인해 주세요", "usage_notice_member_changed");
      if (model !== null && !card.options.some(option => option.k === choice)) throw new ApiError(400, "한도에 걸린 모델이거나 선택지에 없는 모델입니다. 카드를 다시 확인해 주세요", "usage_model_unavailable");
      const task = model === null ? this.accounts.resumeUsageCard(card) : this.usageSwitch.switchUsageCard(card, choice, model);
      this.usageAnswers.set(decisionId, { choice, task });
      const done = () => { if (this.usageAnswers.get(decisionId)?.task === task) this.usageAnswers.delete(decisionId); };
      void task.then(done, done);
      return task;
    }
    // 0.3.5(디스크-1): 오래된 작업 폴더 카드에서 선택지만 고른 답은 서버가 맡는다. 메모가 있으면 보통 결재처럼 총괄에게 간다.
    const cleaned = this.workFolders.answer(decisionId, req);
    if (cleaned) return cleaned;
    this.refuseSecretNote(decisionId, req);
    // 0.4.0: 누르면 서버가 실행하는 카드(server/server-cards.ts). 첫 선택지만 골랐을 때 서버가 맡고, 메모가 있으면 보통 결재처럼 간다.
    const carried = serverCards(this.store).answer(decisionId, req, () => this.ownerFlows.answerDecision(decisionId, req));
    if (carried) return carried;
    return this.ownerFlows.answerDecision(decisionId, req);
  }

  /** 0.4.0: 켜진 기능의 지침 조각. 사이트 로그인은 비서 모드 프로젝트에만. 0.5.0: 웹 일에 쓸 브라우저에 맞는 조각 하나. */
  private flowVars(projectId: string, secretaryMode: boolean): ReturnType<typeof flowRoles> {
    const flow = flowRoles(this.store, projectId);
    if (!secretaryMode || !this.siteLogins.available()) return flow;
    const choice = this.chosenBrowser.choice();
    return { FLOW: { ...flow.FLOW, siteLogin: true, siteLoginTalk: true, [choice.kind === "own" ? "siteLoginOwn" : choice.kind === "aside" ? "siteLoginAside" : "siteLoginCustom"]: true }, ...(choice.kind === "custom" ? { WEB_BROWSER: choice.name } : {}) };
  }

  /** 0.3.1(R4): 비서가 대표 말로 답한 결재를 대표가 다르게 다시 답한다(POST /api/decisions/:id/reanswer, OwnerFlows.reanswerDecision). */
  async reanswerDecision(decisionId: string, req: DecisionReanswerReq): Promise<Decision> {
    this.refuseSecretNote(decisionId, req);
    return this.ownerFlows.reanswerDecision(decisionId, req);
  }
  /** 0.4.0: 로그인 카드의 메모 칸은 비밀번호를 적기 쉬운 자리다. 저장하거나 팀장에게 전하기 전에 거절한다. */
  private refuseSecretNote(decisionId: string, req: AnswerReq): void {
    if (serverCards(this.store).refusesNote(decisionId, req)) throw new ApiError(400, ERROR_CODES.site_login_no_note.ko, "site_login_no_note");
  }

  async memberSleep(memberId: string, opts: { force?: boolean } = {}): Promise<Member> {
    return this.sleepMember(memberId, opts);
  }

  async memberResume(memberId: string): Promise<Member> {
    return this.resumeMember(memberId);
  }

  async memberCompact(memberId: string): Promise<Member> {
    return this.compactMember(memberId);
  }

  async memberInterrupt(memberId: string): Promise<Member> {
    const member = this.store.requireMember(memberId);
    const generation = this.store.memberRevisions(memberId).sessionGeneration;
    const runs = this.store.listPendingExecutions().filter(run => run.memberId === memberId);
    // 0.3.2 점검: 대표가 멈춘 턴에는 보고 보완을 묻지 않는다. 물으면 그 글이 팀장을 곧바로 다시 깨워, 방금 멈춘 일을 이어서 하게 했다.
    await this.stoppingRuns(runs.map(run => run.runId), async () => {
      try { await this.interruptTurn(memberId, "owner"); }
      catch (e) {
        if (!(e instanceof ApiError && e.code === "interrupt_no_turn") || !await this.releaseUnstartedRun(member, generation)) throw e;
        return;
      }
      await this.releaseUnstartedRun(member, generation);
    });
    return this.store.requireMember(memberId);
  }

  /**
   * 멈추려는 실행을 '보고 보완을 묻지 않음'(urgentStopped)으로 적고 멈춘다. 턴 끝이 멈춤 응답보다 먼저 올 수 있어 멈추기 전에 적는다.
   * 멈추지 못한 것이 확정인 실패면 거둔다. core 의 not_stopped(멈춤 키는 갔다)·결과 모름은 뒤늦게 멈출 수 있어 그대로 둔다.
   */
  private async stoppingRuns<T>(runs: readonly string[], stop: () => Promise<T>): Promise<T> {
    for (const id of runs) this.urgentStopped.add(id);
    try {
      const result = await stop();
      // 0.5.0: 멈춘 턴이 맡긴 일도 멈춘다. 다른 턴에 맡긴 것은 그대로 둔다.
      const jobs = programRuns(this.store), own = jobs ? runs.flatMap(id => { const run = this.store.getExecutionJournal(id); return run ? jobs.jobs.pending(run.memberId).filter(job => job.turn === id).map(job => job.id) : []; }) : [];
      if (own.length) void jobs!.stopJobs(own, "interrupted").catch(e => console.warn("맡긴 일을 멈추지 못했습니다:", (e as Error).message));
      // 턴 끝 이벤트를 받기 전에 서버가 다시 떠도 묻지 않게 실행 기록에도 적는다(메모리 표식은 재시작으로 사라진다).
      for (const id of runs) this.store.claimExecutionNotice(id, "report", () => {});
      return result;
    } catch (e) {
      if (stopRefused(e)) for (const id of runs) this.urgentStopped.delete(id);
      throw e;
    }
  }

  /**
   * 0.3.2 점검: 넣은 글이 턴을 열지 않은 채(Enter 가 삼켜짐) 남은 실행. 턴이 없어 끝나지도 않고, 그 팀장의 전달이 재시작 뒤에도 모두 막혔다.
   * 대표가 '중단'을 눌렀고 넣은 지 5초가 넘었는데 CLI 가 여전히 쉬는 중이면 그 실행을 중단으로 닫는다. 닫았으면 true.
   */
  private async releaseUnstartedRun(member: Member, generation: number): Promise<boolean> {
    const runner = this.runners.get(this.backendOf(member)), rt = this.runtime(member.id);
    if (!(runner instanceof CoreRunner) || rt.turn && rt.turn.kind !== "work") return false;
    const open = this.store.listPendingExecutions().filter(run => run.memberId === member.id && run.identity.sessionGeneration === generation);
    if (!open.length || open.some(run => Date.now() - Date.parse(run.createdAt) < 5_000)) return false;
    if (!await runner.releaseUnstarted(this.runnerMember(member, this.store.requireProject(member.projectId))).catch(() => false)) return false;
    if (this.store.memberRevisions(member.id).sessionGeneration !== generation) return false;
    this.endExecution(member, "interrupted", textRef("why.input_unstarted"));
    rt.turn = null;
    setImmediate(() => void this.pump(member.id));
    return true;
  }

  /**
   * 앱의 '중단'과 급한 지시가 함께 쓰는 멈추기. core 가 멈춘 것을 확인했으면 null.
   * 0.2.7 배포 전 확인 검토(real-cli P1, 앱 '중단' 길): core 는 멈춘 것을 확인하지 못했지만(still_working) 화면이 'Codex 의 턴은 멈췄고 실행하던 명령이
   * 백그라운드 터미널 N개로 남음'이면 N 을 돌려준다. 턴은 멈췄으므로 실패가 아니다(예전에는 앱에 500 'CLI interrupt outcome: still_working'이 떠
   * 멈춘 턴이 실패로 보였다). 그 명령이 계속 돈다는 것은 실행기의 활동 줄(codex_background_after_stop)과 30분 막힘 알림이 알린다.
   */
  private async interruptTurn(memberId: string, why: InterruptReason): Promise<number | null> {
    const member = this.store.requireMember(memberId);
    const rt = this.runtime(memberId);
    const project = this.store.requireProject(member.projectId);
    this.requireActive(project);
    const runner = this.runners.get(this.backendOf(member));
    if (member.origin === "manual" || !runner) throw new ApiError(400, "실행기가 관리하지 않는 세션입니다", "member_not_runner_managed");
    const turn = rt.turn, already = turn?.interrupted ?? false;
    if (turn) turn.interrupted = true;
    let background: number | null = null;
    // real-cli-2 P5: 이 '중단'이 끊는 압축(끊기 전 모습). 넣은 Claude 압축이었으면 끊은 뒤 첫 봉투 맨 앞에 한 줄을 싣게 적는다(noteCompactStop).
    let compacting: ContextCompaction | null = null;
    try { compacting = this.store.getContextState(memberId)?.compaction ?? null; } catch { compacting = null; }
    const compactInFlight = rt.turn?.kind === "compact";
    // 0.4.0(S1): 멈추기가 끝날 때까지 하던 턴에 글을 끼우지 않는다. 키를 보낸 때는 실행기가 답한 때로 적는다(늦게 잡는 쪽).
    const stop = this.turnStops.get(memberId) ?? { active: 0, at: 0 };
    stop.active++;
    this.turnStops.set(memberId, stop);
    try {
      await runner.interrupt(this.runnerMember(member, project), why);
    } catch (e) {
      // 0.2.7 배포 전 확인(real-cli P4): 멈출 턴이 없는(쉬는) CLI 에는 키를 보내지 않았다. 그 턴은 이미 끝났으니 중단된 턴으로 적지 않는다.
      if (e instanceof CoreError && e.kind === "no_turn") {
        if (turn && rt.turn === turn && !already) turn.interrupted = false;
        const programs = runner instanceof CoreRunner ? runner.backgroundTerminals(memberId) ?? runner.codexIdleBackground(memberId) : null;
        if (programs) throw new ApiError(409, ERROR_CODES.interrupt_background_program.ko, "interrupt_no_turn", "interrupt_background_program");
        throw new ApiError(409, ERROR_CODES.interrupt_no_turn.ko, "interrupt_no_turn");
      }
      if (e instanceof CoreError && e.kind === "not_stopped") background = await this.backgroundAfterStop(member);
      if (!background) throw e;
    } finally { stop.active--; stop.at = Date.now(); }
    this.interruptCoreCompaction(member);
    const state = this.store.getContextState(memberId);
    if (state?.compaction?.phase === "failed" && rt.turn?.kind === "compact") this.store.saveContextState({ ...state, compaction: { ...state.compaction, reason: "interrupted" } });
    rt.compactRequest = null;
    this.noteCompactStop(member, compacting, compactInFlight);
    if (rt.turn?.kind === "compact") this.endCompact(memberId, rt, textRef("why.compact_stopped"));
    return background;
  }

  /**
   * 0.2.7 배포 전 재확인(real-cli-2 P5): Claude 2.1.323 은 도는 압축을 Esc 로 끊으면 세션 기록에 `<local-command-caveat>The command below was run
   * directly in Claude Code, not sent to you as a request…` 만 남기고 명령·출력 줄은 남기지 않는다. 그래서 바로 다음 입력(IAMCEO 의 대표 지시)을 '그 로컬
   * 명령의 기록'으로 읽고 하지 않았다(실측 4/4, IAMCEO 의 자동 지우기든 사람이 지우든). 이 '중단'이 IAMCEO 가 넣은 Claude 압축을 닫았으면, 그 팀장에게
   * 처음 넣는 봉투의 맨 앞에 COMPACT_STOP_NOTICE 한 줄을 싣도록 문맥 상태(baseline.compactStopNotice)에 적는다.
   * - 저장 자리: 이미 저장되는 그 세대의 문맥 상태 행. 서버가 다시 떠도 남고, 세대가 바뀌면(새 세션) 행이 새로 시작해 함께 없어진다. 그 압축(id)과 세션에 묶어,
   *   그 뒤 새 압축이 예약·실행되면(compaction 이 바뀜) 쓰지 않는다(takeCompactStopNotice).
   * - 넣으려 한 압축만: 실행기는 명령을 넣기 전에 그 압축의 기준선(coreCompact)부터 저장한다. 그 기록이 없으면 넣은 적이 없어 로컬 명령 기록도 없다.
   * - 압축 확인 안내의 '중단'(쉬는 CLI, 키 없이 미확정 압축을 닫음)에도 적는다. 사람이 터미널에서 Esc 로 끊은 압축이면 같은 caveat 가 남아 있고,
   *   압축이 끝났거나 돌지 않은 경우에도 해가 없는 글이다(COMPACT_STOP_NOTICE 머리말). Codex 는 해당 없음(그런 기록을 남기지 않는다).
   */
  private noteCompactStop(member: Member, before: ContextCompaction | null, inFlight: boolean): void {
    if (!before || member.cli !== "claude" || this.backendOf(member) !== "core") return;
    if (!["sending", "running", "uncertain"].includes(before.phase) && !(before.phase === "queued" && inFlight)) return;
    try {
      this.store.transaction(() => {
        const state = this.store.getContextState(member.id);
        const saved = state?.baseline?.coreCompact as CoreCompactState | undefined;
        if (!state || state.compaction?.id !== before.id || state.compaction.phase !== "failed" || saved?.id !== before.id) return;
        this.store.saveContextState({ ...state, baseline: { ...state.baseline, compactStopNotice: { compactionId: before.id, sessionId: saved.baseline.sessionId } } });
      });
    } catch (e) { console.warn(`[compact] ${member.id}: 압축 중단 표시를 적지 못했습니다:`, (e as Error).message); }
  }

  /**
   * 검토 지적 2: 설정 변경(switchProvider → archiveAndRotateSession)은 같은 세션을 --resume 으로 이어 열어도 세대를 바꾸므로, 그 세대의 문맥 상태에 둔
   * 압축 중단 표시가 함께 사라졌다(압축 중 미뤄진 설정이 같은 펌프의 syncConfig 에서 봉투보다 먼저 도는 길 포함). 세대를 바꾸기 직전에 부르고, 돌려준 함수를
   * 세대를 바꾼 직후(같은 트랜잭션) 부른다.
   * - 같은 Claude 세션을 이어 열면(resumedSameClaude) 표시를 새 세대의 문맥 상태로 옮긴다. 이미 대기열에 든 그 한 줄도 그대로 둔다.
   * - 다른 세션(새 세션)·다른 CLI(Codex 로 바꿈)로 열면 표시는 버리고(옮기지 않음), 대기열에 든 그 한 줄도 거둔다 — 그 caveat 는 새 세션의 기록에 없고,
   *   Codex 에게는 맞지 않는 글이다.
   */
  private rotateCompactStop(member: Member, resumedSameClaude: boolean): () => void {
    let note: unknown = null;
    try { note = this.store.getContextState(member.id)?.baseline?.compactStopNotice ?? null; } catch { note = null; }
    return () => {
      if (resumedSameClaude) {
        if (!note || (note as { sessionId?: string | null }).sessionId !== member.sessionId) return;
        const state = this.store.ensureContextState(member.id);
        this.store.saveContextState({ ...state, baseline: { ...(state.baseline ?? {}), compactStopNotice: note } });
        return;
      }
      for (const d of this.store.listSendablePending(member.id).filter(isCompactStopNotice)) {
        const r = this.store.getDeliveryRecovery(d.id);
        if (r) this.store.updateDeliveryRecovery(d.id, r.version, { phase: "stopped", reason: "withdrawn", nextCheckAt: null });
        this.store.markFailed(d.id, "새 세션·다른 CLI 로 열어 압축 중단 안내를 거뒀습니다");
      }
    };
  }

  /**
   * real-cli-2 P5: 적어 둔 압축 중단 표시(noteCompactStop)가 지금 세션의 것이면 지우고, 깨우지 않는 시스템 글(COMPACT_STOP_NOTICE) 한 건을 대기열에 넣는다.
   * 지우기와 넣기가 한 트랜잭션이라 한 번만 만든다. 그 글은 실제로 들어갈 때까지 대기열에 남아(봉투가 거절되면 다음 봉투로) 늘 봉투 맨 앞에 선다(pumpOnce).
   * 들어간 뒤의 봉투에는 없다. 세션이 바뀌었으면 표시만 지운다. 그 사이 다른 압축이 CLI 에 실제로 들어갔으면 표시는 이미 지워져 있다(coreCompactStore.save).
   * 검토 지적 1: 예전에는 '가장 최근에 요청된 압축'(compaction.id)으로 견주어, 새 압축이 넣기 전에 실패하거나 예약(queued)으로 미뤄진 채 봉투가 나가면
   * 표시를 버렸다. 그 압축은 CLI 에 닿지 않았으니 끊긴 압축의 caveat 가 여전히 기록의 마지막이다.
   */
  private takeCompactStopNotice(memberId: string): void {
    const member = this.store.requireMember(memberId);
    if (member.cli !== "claude" || this.backendOf(member) !== "core") return;
    this.store.transaction(() => {
      const state = this.store.getContextState(memberId);
      const note = state?.baseline?.compactStopNotice as { compactionId?: string; sessionId?: string | null } | undefined;
      if (!state || !note) return;
      const { compactStopNotice: _taken, ...baseline } = state.baseline!;
      this.store.saveContextState({ ...state, baseline });
      const sessionId = this.store.requireMember(memberId).sessionId;
      if (!note.compactionId || !sessionId || sessionId !== note.sessionId) return;
      if (this.store.listSendablePending(memberId).some(isCompactStopNotice)) return;
      this.store.enqueue({ projectId: member.projectId, memberId, kind: "system", text: COMPACT_STOP_NOTICE, wake: false });
    });
  }

  /** 0.4.0(S1): 팀장마다 도는 중인 멈추기의 수와 마지막으로 멈춤 키를 보낸 때(interruptTurn). */
  private readonly turnStops = new Map<string, { active: number; at: number }>();
  /** 지금 턴에 멈춤 키를 보낸 때. 멈추지 않았으면 null, 멈추는 중이거나 때를 모르면 Infinity(InterjectPort.stopping). */
  private turnStopAt(memberId: string): number | null {
    const stop = this.turnStops.get(memberId);
    if (stop?.active) return Infinity;
    const stopped = this.runtime(memberId).turn?.interrupted || this.store.listPendingExecutions().some(run => run.memberId === memberId && this.urgentStopped.has(run.runId));
    return stopped ? stop?.at || Infinity : null;
  }

  /** 0.2.7 묶음 1: 급한 지시로 멈추게 한 실행. 그 실행에는 결과 보고 보완을 묻지 않는다(멈춘 일은 급한 지시 뒤에 이어서 하거나 그만둔다). */
  private readonly urgentStopped = new Set<string>();
  /**
   * 0.2.7 묶음 1 검토: 이미 턴을 멈춘 (팀장, 대표 글) 표식(urgentStopKey). DB 의 활동 줄 사건 키가 재시작 뒤에도 남기고, 이 메모리 표식은
   * 활동 줄이 직원당 상한(MAX_ACTIVITY_PER_MEMBER)으로 지워져도 남긴다. 둘 다 없어지려면 재시작과 500줄이 함께 일어나야 한다.
   */
  private readonly urgentStopSources = new Set<string>();

  /** 0.2.7 묶음 1: 이 팀장이 지금 하던 일을 시작한 때(열린 실행 기록, 없으면 펌프 판정이 이어진 시작). 모르면 null. */
  busySince(memberId: string): string | null {
    const generation = this.store.memberRevisions(memberId).sessionGeneration;
    const run = this.store.listPendingExecutions().filter(r => r.memberId === memberId && r.identity.sessionGeneration === generation).at(-1);
    if (run) return run.startedAt ?? run.inputReceivedAt ?? run.createdAt;
    return this.store.pumpVerdict(memberId)?.since ?? null;
  }

  /**
   * 0.2.7 묶음 1(점검 D1-6·D3-10): 지금 이 팀장에게 넣는 전달이 언제 들어가는지(총괄에게 주는 한국어 한 줄, AI 에게 가는 글).
   * 예전에는 결재 답을 접수한 순간 '이미 전달했습니다'라고 써, 대기열에서 몇십 분 기다린 답도 전달된 것처럼 알렸다.
   */
  deliveryOutlook(memberId: string): string {
    const member = this.store.getMember(memberId);
    if (!member) return "받을 팀장이 없습니다";
    const name = member.name;
    if (this.apiRecovery.holdReason(memberId) === "usage_limit") return `${josa(name, "이")} 사용 한도로 멈춰 있어 한도가 풀리면 들어갑니다`;
    if (this.apiRecovery.providerHeld(memberId)) return `${josa(name, "이")} AI 회사 서버의 장애로 멈춰 있어 서버가 다시 답하면 들어갑니다`;
    if (this.apiRecovery.holdReason(memberId)) return `${josa(name, "이")} 인터넷 장애로 멈춰 있어 연결이 돌아오면 들어갑니다`;
    if (loginStopped(member)) return `${josa(name, "이")} 로그인이 풀렸거나 로그인하지 않아 멈춰 있어, 대표가 설정 › AI 계정에서 로그인하면 들어갑니다`;
    if (member.status === "blocked") return `${josa(name, "이")} 승인 창 앞에서 멈춰 있어 대표가 풀면 들어갑니다`;
    if (member.status === "asleep" || member.status === "offline") return `${josa(name, "이")} 쉬고 있어 서버가 깨워 넣습니다`;
    if (this.store.inputState(memberId).lease) return `대표가 ${name}의 터미널을 직접 조작하는 중이라 끝나면 들어갑니다`;
    let compacting = false;
    try { compacting = this.coreCompactFenced(member); } catch { compacting = true; }
    if (compacting || this.runtime(memberId).turn?.kind === "compact") return `${josa(name, "이")} 문맥 정리(압축) 중이라 끝나면 들어갑니다`;
    // 0.2.7 배포 전 확인(real-cli P2): 턴은 끝났고 Codex 가 띄운 백그라운드 프로그램 때문에만 기다린다. 스스로 끝나지 않을 수 있다(개발 서버 등).
    const programs = this.lingering(member);
    if (programs !== null) return `${josa(name, "이")} 턴은 끝냈지만 Codex가 띄운 백그라운드 프로그램(${programs}개)이 남아 있어, 그 프로그램이 끝나거나 대표가 터미널에서 /stop 으로 닫아야 들어갑니다(IAMCEO는 그 프로그램을 끄지 않습니다)`;
    if (this.isBusy(member)) {
      const since = sinceText(this.busySince(memberId));
      return `${josa(name, "이")} ${since ? `${since} ` : ""}하던 일을 마치는 중이라 그 일이 끝나면 들어갑니다`;
    }
    return "곧 들어갑니다";
  }

  /**
   * 0.2.7 묶음 1(점검 D5-1·D1-2): 일하는 중인 팀장에게 온 급한 지시로 지금 '하던 턴 멈추고 넣기'를 할 수 없으면 그 까닭, 할 수 있으면 null.
   * 대표 원문(서버가 대표 글과 맞춰 본 인용, URGENT_QUOTE_FRESH_MS 안에 쓴 글)을 실은 지시만 멈춘다. 그리고 안전한 때만: 승인 창·사용 한도 메뉴·
   * 인터넷 장애 보류·압축 중·대표의 직접 조작 중·세션 처리 중(띄우기·닫기·설정 적용·재시작 복구)·앞 전달의 수신 확인 중이 아니고, 서버가 넣은 일하는 턴이
   * CLI 에서도 일하는 중으로 보일 때. 시간만으로 멈추지 않는다: 멈추는 근거는 대표가 '지금 바로'라고 쓴 글이다.
   * 검토 뒤(같은 도구 답이 '직원은 이 줄만으로 승인으로 치지 않는다'고 하는 인용을 그보다 강한 턴 멈추기의 근거로 쓰고 있었다):
   * - 버튼 글·짧은 글(quoteNeedsContext)은 근거가 아니다. 다른 결재에서 고른 '진행'이 다른 팀장의 턴을 끊었다.
   * - 대표가 총괄(또는 받는 팀장 자신)에게 쓴 글, 총괄·받는 팀장의 결재에 쓴 메모만 근거다. 다른 팀장에게 쓴 글·할 일 완료 메모·프로젝트 목표는 아니다.
   * - 대표 글 하나로 한 팀장의 턴은 한 번만 멈춘다(활동 줄의 사건 키). 같은 인용을 단 보충 지시가 급한 일을 하던 턴을 다시 끊었다.
   */
  urgentBlocker(member: Member, quote: VerifiedQuote | null, options: { anyLength?: boolean } = {}): UrgentWaitReason | null {
    if (!quote?.verified || !quote.source) return "no_owner_quote";
    // 0.3.1(T07): 취소 멈춤은 서버가 대표 글 번호로 고른 근거라('취소해' 같은 짧은 글도 대표가 쓴 그 글이다) 길이를 보지 않는다.
    // 0.4.0: 비서의 제안에 '그렇게 해 줘'라고 한 글도 하던 턴을 멈추는 근거가 아니다. 제안 뒤에 제 말로 쓴 '취소해'는 취소 멈춤의 근거가 된다.
    if (quote.source.suggestion && !(options.anyLength && quote.source.suggestion.answer === "said")) return "stale_quote";
    // 아침 브리핑에 한 맞장구도 같다. '하지 마'는 취소 멈춤의 근거가 된다.
    if (quote.source.briefingNod && !(options.anyLength && quote.source.briefingNod === "no")) return "stale_quote";
    if (!options.anyLength && quoteNeedsContext(quote)) return "weak_quote";
    const conductor = this.store.getConductor(member.projectId);
    const addressed = (id: string | null) => id === null || id === member.id || id === conductor?.id;
    const message = this.store.getMessage(quote.source.id);
    const decision = message ? null : this.store.getDecision(quote.source.id);
    if (message ? !message.mine || !addressed(message.targetMemberId) : decision ? !addressed(decision.memberId) : true) return message || decision ? "other_target" : "weak_quote";
    if (!(Date.now() - Date.parse(quote.source.at ?? "") <= URGENT_QUOTE_FRESH_MS)) return "stale_quote";
    // 0.4.0: 예약한 말은 하던 턴을 멈추는 근거가 아니다. 취소 멈춤은 글 전체를 싣고 오므로, 예약한 말이 그 글의 일부면 막지 않는다.
    if (quote.source.scheduled && !(options.anyLength && quote.source.scheduled.part)) return "stale_quote";
    const stopKey = urgentStopKey(member.id, quote.source.id);
    if (this.urgentStopSources.has(stopKey)) return "quote_used";
    // 재시작 뒤에는 DB 의 활동 표식으로 알아보고 메모리에도 다시 적는다(그 뒤 활동 줄이 상한으로 지워져도 남게).
    if (this.store.hasActivityEvent(stopKey)) { this.urgentStopSources.add(stopKey); return "quote_used"; }
    return this.turnStopBlocker(member);
  }

  /**
   * 하던 턴을 멈춰도 안전한가(urgentBlocker 의 근거 검사 뒤 부분). 0.3.1(C2·C3): 비서의 소식 턴 다시 묶기·꼬리 끊기도 같은 검사를 쓴다(대표 글 근거가 필요 없다).
   * 승인 창·사용 한도·장애 보류·압축 중·직접 조작·세션 처리 중·수신 확인 중이 아니고, 서버가 넣은 일하는 턴이 CLI 에서도 일하는 중으로 보일 때만 null.
   */
  private turnStopBlocker(member: Member): UrgentWaitReason | null {
    if (member.origin === "manual" || !this.runners.get(this.backendOf(member))) return "not_managed";
    if (member.status === "blocked" || this.toolPermissions.waiting(member.id)) return "approval";
    const hold = this.apiRecovery.holdReason(member.id);
    if (hold === "usage_limit" || member.statusObservation?.error?.code === "usage_limit") return "usage_limit";
    if (hold) return "outage";
    const rt = this.runtime(member.id);
    let compacting = false;
    try { compacting = this.coreCompactFenced(member) || this.store.getContextState(member.id)?.compaction?.phase === "sending"; } catch { compacting = true; }
    if (compacting || rt.turn?.kind === "compact") return "compacting";
    if (this.store.inputState(member.id).lease) return "manual_control";
    if (this.recovering || this.configWrites.has(member.id) || this.terminal.terminalMutations.has(member.id) || this.pendingLifecycle(member.id) || rt.closing || rt.starting || rt.reopening) return "session_busy";
    // 0.4.0(S1): 훅으로 준 글을 팀장이 받지 않은 것이 확인됐으면(훅은 끝났고 기록에 없다) 멈춰도 된다. 그 글을 다시 넣는 것은 턴이 끝난 뒤다.
    if (this.deliveryRecovery.fenced(member.id) && !this.deliveryRecovery.onlyLostHooks(member.id)) return "receipt_check";
    // 서버가 넣은 일하는 턴(재시작 뒤에는 그 턴의 열린 실행 기록)만 멈춘다. 압축·조작 턴, 실행 기록 없이 바쁜 CLI(Codex 백그라운드 터미널 등)는 멈출 턴이 없고,
    // 일한다는데 CLI 는 쉬는 중으로 관측되는 팀장은 일하는지부터 확인되지 않았다(검토 뒤: 예전에는 둘 다 '세션 처리 중'이라는 틀린 까닭을 줬다).
    if (!this.serverTurnOpen(member)) return "no_turn";
    if (this.busyVerdict(member, "busy") === "busy_unconfirmed") return "busy_unconfirmed";
    return null;
  }
  /** 서버가 넣은 일하는 턴이 열려 있는가(turnStopBlocker 의 no_turn 판정). 화면의 대기 사유도 부르므로 읽기만 한다. */
  private serverTurnOpen(member: Member): boolean {
    const turn = this.runtime(member.id).turn;
    if (turn) return turn.kind === "work";
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    return this.store.listPendingExecutions().some(run => run.memberId === member.id && run.identity.sessionGeneration === generation);
  }

  /**
   * 0.2.7 묶음 1: '하던 턴 멈추고 넣기'. 앱의 '중단' 단추와 같은 길(memberInterrupt)로 지금 턴을 멈춘다. 턴이 끝나면 펌프가 급한 지시를 맨 앞에 넣는다
   * (orderForBundle). 받는 팀장에게는 왜 멈췄는지 깨우지 않는 글을 함께 넣고, 활동에 한 줄 남긴다(그 줄의 사건 키가 '이 대표 글로 이미 멈춤' 표식이다).
   * - interrupted: core 가 멈춘 것까지 확인했다.
   * - unconfirmed(검토 뒤): 멈춤 키는 보냈는데 core 가 3초 안에 멈춘 것을 확인하지 못했다(still_working·결과 모름). Esc 가 이미 들어가 CLI 가 몇 초 뒤 멈출 수
   *   있으므로 앱 '중단'과 같이 멈춘 턴으로 둔다(안내 글·보고 보완 거르기 그대로). 예전에는 '안 멈춤'으로 확정해, 뒤늦게 멈춘 턴에 보고 보완을 묻고
   *   안내는 이미 거둔 뒤였다. 끝내 멈추지 않고 끝난 턴도 같은 안내('하던 일이 멈췄으면')로 어긋나지 않는다.
   * - false: 멈춤 키를 보내지 못한 것이 확정이다(터미널 없음·소유 불일치·서버 거절 등). 안내 글을 거두고 턴 표시를 되돌린다: 그 턴이 끝나길 기다린다.
   * - { background }(0.2.7 배포 전 확인, real-cli P1): core 가 멈춘 것을 확인하지 못했는데(still_working) 화면은 Codex 의 턴이 멈추고 백그라운드 터미널만
   *   남은 모양이다. 실제 Codex 0.166 은 오래 도는 셸 명령을 백그라운드 터미널로 넘긴 채 턴 안에서 기다리고, Esc 로 턴을 끊어도 그 명령은 계속 돈다.
   *   멈춘 턴으로 다루는 것은 unconfirmed 와 같고, 그 명령이 끝나거나 /stop 으로 닫아야 들어간다고 사실대로 알린다(IAMCEO 는 그 명령을 끄지 않는다).
   * - no_turn(0.2.7 배포 전 확인, P4): 실행기가 멈출 턴이 없다고 봐(쉬는 CLI) 키를 보내지 않았다. 안내 글을 거두고 받을 수 있게 되면 넣는다.
   */
  async interruptForUrgent(member: Member, delivery: Delivery, sourceId: string): Promise<UrgentStop> {
    const runs = this.store.listPendingExecutions().filter(run => run.memberId === member.id).map(run => run.runId);
    // 턴 끝이 멈춤 응답보다 먼저 올 수 있어 안내 글은 멈추기 전에 줄 세운다(급한 지시와 같은 봉투로 나가게). 멈춘 것이 확인되기 전이라 어느 쪽이든 맞는 글로 쓴다.
    const notice = this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", wake: false,
      text: formatSystem(`대표의 급한 지시(전달 ${delivery.id})를 먼저 넣으려고 하던 턴을 멈추게 했습니다. 그 지시를 먼저 하세요. 하던 일이 멈췄으면, 그 지시와 어긋나지 않을 때 이어서 하고 어긋나면 그만두세요.`) });
    const rt = this.runtime(member.id), turn = rt.turn, already = turn?.interrupted ?? false;
    const key = urgentStopKey(member.id, sourceId);
    let programs: number | null;
    try {
      // real-cli P1: 화면이 '턴은 멈췄고 백그라운드 터미널만 남음'이면 interruptTurn 이 그 수를 돌려준다(그 명령이 끝나거나 /stop 해야 들어간다).
      programs = await this.stoppingRuns(runs, () => this.interruptTurn(member.id, "urgent"));
    } catch (e) {
      const detail = ((e as Error)?.message ?? String(e)).slice(0, 200);
      // 보내지 못한 것이 확정인 실패만 되돌린다. core 의 not_stopped(멈춤 키는 갔다)·결과 모름·알 수 없는 오류는 멈췄을 수 있다.
      if (!stopRefused(e)) {
        this.urgentStopSources.add(key);
        this.store.appendActivity(member.id, "system", textRef("activity.urgent_interrupt_unconfirmed", { detail: detailParam(detail) }), key);
        return "unconfirmed";
      }
      const noTurn = e instanceof ApiError && e.code === "interrupt_no_turn";
      if (turn && rt.turn === turn && !already) turn.interrupted = false;
      this.store.transaction(() => {
        const current = this.store.getDelivery(notice.id);
        if (!current || !["queued", "held"].includes(current.status)) return;
        const r = this.store.getDeliveryRecovery(notice.id);
        if (r) this.store.updateDeliveryRecovery(notice.id, r.version, { phase: "stopped", reason: "withdrawn", nextCheckAt: null });
        this.store.markFailed(notice.id, noTurn ? "멈출 턴이 없어 거뒀습니다" : "하던 턴을 멈추지 못해 거뒀습니다");
      });
      // 멈출 턴이 없었다(그 사이 턴이 끝났거나 백그라운드 프로그램만 남음): 실패가 아니다. 받을 수 있게 되면 맨 먼저 들어간다.
      if (noTurn) return "no_turn";
      this.store.appendActivity(member.id, "error", textRef("activity.urgent_interrupt_failed", { detail: detailParam(detail) }));
      return false;
    }
    this.urgentStopSources.add(key);
    if (programs) {
      this.store.appendActivity(member.id, "system", textRef("activity.urgent_interrupt_background", { count: String(programs) }), key);
      return { background: programs };
    }
    this.store.appendActivity(member.id, "system", textRef("activity.urgent_interrupt"), key);
    return "interrupted";
  }

  /**
   * 0.3.1(T07): 대표가 비서에게 요청을 취소했다. 그 요청 일을 하는 중인 팀장의 지금 턴을 급한 지시와 같은 길로 멈춘다(근거 = 취소한 대표 글).
   * delivery 는 그 팀장에게 넣은 취소 알림(급함, flows/secretary.ts)이라 멈추면 맨 먼저 들어간다. 멈출 수 없는 때(승인 창·한도·압축·직접 조작·세션 처리 중 등,
   * urgentBlocker)는 멈추지 않고 그 턴이 끝나길 기다린다('waiting'). 같은 대표 글로 같은 팀장의 턴은 한 번만 멈춘다.
   */
  async stopForCancel(member: Member, delivery: Delivery, sourceMessageId: string): Promise<"interrupted" | "unconfirmed" | "waiting"> {
    const current = this.store.getMember(member.id);
    const source = this.store.getMessage(sourceMessageId);
    // 끼워 넣을 수 있는 실행기(옛 tmux)는 급한 글이 하던 턴에 바로 들어간다(멈출 필요가 없다).
    if (!current || !source || this.interjects(this.runners.get(this.backendOf(current)))) return "waiting";
    const quote: VerifiedQuote = { text: source.body, verified: true, source: ownerMessageSource(this.store.db, source) };
    const blocker = this.urgentBlocker(current, quote, { anyLength: true });
    if (blocker !== null) {
      // 3차 실측 N3: 그 팀원의 턴이 막 시작되는 중(지시 봉투의 수신 확인 중·CLI 가 아직 일하는 중으로 안 보임)이라 지금은 못 멈춘다. 예전에는 한 번으로 끝나
      // 취소한 일의 턴이 끝까지 돌고 커밋된 뒤 되돌렸다(B2 Q9x: 취소 알림이 20.5초 기다림). 그 턴이 시작되면(일하는 중 알림·봉투 들어감) 한 번 더 멈춘다.
      if (CANCEL_STOP_RETRY_BLOCKERS.has(blocker)) this.cancelStopRetries.set(current.id, { notice: delivery.id, source: source.id, until: Date.now() + CANCEL_STOP_RETRY_MS });
      // 0.4.0(S1): 멈추지 못하는 동안 하던 턴에 끼워 넣는다(취소를 턴이 끝난 뒤에야 듣지 않게).
      this.interject.offer(delivery);
      return "waiting";
    }
    this.cancelStopRetries.delete(current.id);
    const stopped = await this.interruptForUrgent(current, delivery, source.id);
    if (stopped !== "interrupted") this.interject.offer(delivery);
    return stopped === "interrupted" ? "interrupted" : stopped === "unconfirmed" || (stopped && typeof stopped === "object") ? "unconfirmed" : "waiting";
  }

  /** 3차 실측 N3: 턴이 막 시작되는 중이라 미룬 취소 멈춤(팀원마다 마지막 것 하나, 메모리). */
  private readonly cancelStopRetries = new Map<string, { notice: string; source: string; until: number }>();

  /**
   * 0.4.0(S1): 훅으로 준 글을 확인하느라 미룬 취소 멈춤. 그 확인은 턴 도중에 끝나므로 아래의 두 때(일하는 중 알림·봉투 들어감)가 다시 오지 않는다. 확인이 끝났거나
   * 그 글을 받지 않은 것이 확인됐으면 지금 다시 해 본다.
   */
  private retryCancelAfterHooks(): void {
    for (const id of [...this.cancelStopRetries.keys()]) {
      const member = this.store.getMember(id);
      if (member && this.interject.on(member) && this.isBusy(member) && this.turnStopBlocker(member) === null) this.retryCancelStop(id);
    }
  }

  /**
   * 3차 실측 N3: 미룬 취소 멈춤을 다시 해 본다(그 팀원의 턴이 시작됐다: 일하는 중 알림·봉투 들어감). 취소 알림이 아직 들어가지 않았고, 지금 턴이 취소된 요청의 일
   * (그 요청에 이은 지시, PM 이면 그 요청 전달)을 실었을 때만 멈춘다. 다른 일의 턴이면 기다린다(취소 알림은 그 턴 끝에 맨 먼저 들어간다). 시간이 지나면 버린다.
   */
  private retryCancelStop(memberId: string): void {
    const wanted = this.cancelStopRetries.get(memberId);
    if (!wanted || this.closed) return;
    const notice = this.store.getDelivery(wanted.notice);
    const member = this.store.getMember(memberId);
    if (Date.now() > wanted.until || !notice || !member || !["queued", "held"].includes(notice.status)) { this.cancelStopRetries.delete(memberId); return; }
    const turn = this.runtime(memberId).turn;
    if (turn?.kind !== "work" || !this.turnCarriesDropped(turn.deliveries ?? [])) return;
    this.cancelStopRetries.delete(memberId);
    void this.stopForCancel(member, notice, wanted.source)
      .then(result => { if (result === "waiting" && !this.cancelStopRetries.has(memberId)) console.warn(`${member.name}: 취소한 요청의 턴을 다시 멈추지 못해 그 턴 끝을 기다립니다`); })
      .catch(e => console.warn(`${member.name}: 취소한 요청의 턴을 다시 멈추지 못했습니다:`, (e as Error).message));
  }

  /**
   * 3차 실측 N12: 소식 창을 더 열어 둘 근거(newsHoldUntil 의 working). 이어질 소식(결재 열림·PM 알림)을 낸 이의 지금 턴에서 같은 흐름의 끝 소식이 아직 나올 수 있는가:
   * 비서 모드 PM 의 일하는 턴이 팀장 일이 끝난 요청(보고됨 — PM 이 owner_notify 완료로 끝낸다)이나 취소하고 아직 정리 알림이 없는 요청을 실었을 때만이다.
   * 팀장이 연 결재(팀장은 대표 소식을 직접 내지 않는다)·새 요청을 받은 PM 턴은 붙잡지 않는다(3차 실측: 이어 온 소식 없이 결재 소식만 8.0·10.1초 늦었다).
   */
  private newsMayFollow(memberId: string): boolean {
    const turn = this.runtimes.get(memberId)?.turn;
    if (turn?.kind !== "work") return false;
    const member = this.store.getMember(memberId);
    if (!member || !isPm(this.store, member)) return false;
    try {
      const book = secretaryBook(this.store);
      return this.deliveryRequestIds(turn.deliveries ?? []).some(id => {
        const request = book.request(id);
        return request?.stage === "reported" || (request?.stage === "dropped" && !book.closedNoticeOf(request));
      });
    } catch { return false; }
  }

  /** 3차 실측 N3: 이 전달들이 대표가 취소한(dropped) 비서 요청의 일을 실었는가. */
  private turnCarriesDropped(deliveries: readonly Delivery[]): boolean {
    const ids = this.deliveryRequestIds(deliveries);
    if (!ids.length) return false;
    const book = secretaryBook(this.store);
    return ids.some(id => book.request(id)?.stage === "dropped");
  }

  /**
   * 0.2.7 배포 전 확인(real-cli P1): 멈춤 키 뒤 Codex 화면이 '턴은 멈췄고 백그라운드 터미널 N개만 남음'(빈 입력칸·진행 줄 없음·입력칸 바로 위
   * 'N background terminal(s) running', 실측 견본 'Conversation interrupted' 아래)이면 N, 아니면 null. 화면만 본다: 도구 답·활동 줄의 문구를 고를 뿐이고
   * 턴 끝은 실행기가 Codex 기록(turn_aborted)과 함께 따로 정한다(CoreRunner.codexBackground).
   */
  private async backgroundAfterStop(member: Member): Promise<number | null> {
    if (this.store.getMember(member.id)?.cli !== "codex") return null;
    // 검토 뒤: core 의 3초 기다림이 끝난 순간 Codex 화면에 진행 줄이 아직 남아 있을 수 있다(멈춤이 화면에 늦게 그려짐). 그 모양이 보일 때까지만 몇 번 더 읽는다
    // (BACKGROUND_STOP_READS 번, 0.4초 간격 — 많아야 1.6초). 근거는 화면이다: 끝내 그 모양이 아니면 예전처럼 null(멈춤을 확인하지 못함).
    for (let read = 0; read < BACKGROUND_STOP_READS; read++) {
      if (read) await Bun.sleep(400);
      if (this.closed) return null;
      let screen: string;
      try { screen = await this.memberScreen(member.id); } catch { return null; }
      const programs = codexBackgroundTerminals(screen);
      if (programs) return programs;
    }
    return null;
  }

  /** 화면의 '명부에서 빼기'. 직접 띄운 세션만. 실행기 세션은 총괄이 team_close 로 닫는다. */
  async memberClose(memberId: string): Promise<void> {
    const member = this.store.requireMember(memberId);
    if (member.origin !== "manual") throw new ApiError(400, "직접 띄운 세션만 여기서 뺄 수 있습니다", "member_not_manual");
    const { projectId, name } = member;
    const dropped = await this.closeMember(memberId);
    const conductor = this.store.getConductor(projectId);
    // 총괄이 보낸 지시가 안 나간 채 사라졌다. 도구 응답을 받을 사람이 없으니 알린다.
    if (conductor && dropped.length > 0) {
      await this.deliver({ projectId, memberId: conductor.id, kind: "system", text: formatSystem(`대표가 ${josa(name, "을")} 명부에서 뺐습니다. 나가지 않은 입력 ${dropped.length}건: ${dropped.join(" / ")}`), wake: false });
    }
  }

  async memberScreen(memberId: string): Promise<string> {
    const member = this.store.requireMember(memberId);
    if (this.runtime(memberId).closing) return ""; // 빠지는 중이다. 화면을 읽으려고 칸을 다시 묶지 않는다.
    const project = this.store.requireProject(member.projectId);
    try { return (await this.runners.get(this.backendOf(member))?.screen(this.runnerMember(member, project))) ?? ""; }
    catch (e) {
      // 터미널이 끝났거나 없는 팀장(잠듦·offline)은 보여 줄 화면이 없을 뿐이다. 빈 글로 답한다. 소유 불일치·연결 실패는 그대로 오류다.
      if (e instanceof CoreError && !e.uncertain && ["not_found", "finished"].includes(e.kind)) return "";
      throw e;
    }
  }

  async memberApproval(memberId: string): Promise<ApprovalPrompt | null> {
    const member = this.store.requireMember(memberId);
    if (this.runtime(memberId).closing) return null;
    const runner = this.runners.get(this.backendOf(member));
    if (!runner?.approval) return null;
    return runner.approval(this.runnerMember(member, this.store.requireProject(member.projectId)));
  }

  /**
   * 대표가 승인 창의 선택지를 고른다. 대표 화면(HTTP)에서만 부른다. 총괄·직원의 도구에는 없다: AI 가 자기 일을 스스로 승인하면 안 된다.
   * 실행기가 누르기 직전 창을 다시 읽어 대표가 본 창과 같을 때만 누른다. 거절하며 남긴 말은 대표가 직원에게 직접 보낸 글로 넣는다.
   */
  async answerApproval(memberId: string, req: AnswerApprovalReq): Promise<void> {
    const member = this.store.requireMember(memberId);
    const runner = this.runners.get(this.backendOf(member));
    if (!runner?.answerApproval) throw new ApiError(501, "이 실행 방식에는 승인 창이 없습니다", "approval_unsupported");
    const project = this.store.requireProject(member.projectId);
    this.requireActive(project);
    const r = await this.withoutReader(memberId, () => runner.answerApproval!(this.runnerMember(member, project), req.fingerprint, req.option));
    if (!r.ok) {
      const why = {
        not_blocked: "승인 창 앞이 아닙니다. 이미 풀렸을 수 있습니다",
        unrecognized: "승인 창으로 읽히지 않는 창입니다. 터미널에서 푸세요",
        changed: "창이 바뀌었습니다. 새 창을 보고 다시 고르세요",
        no_option: "그 번호의 선택지가 없습니다",
        no_effect: "키를 눌렀지만 창이 그대로입니다. 터미널에서 확인하세요",
        gone: "칸을 찾지 못했습니다",
        input_busy: "수동 조작 중이거나 터미널 입력 상태가 바뀌었습니다. 조작을 끝내고 창을 다시 확인하세요",
      }[r.reason];
      throw new ApiError(r.reason === "no_option" ? 400 : 409, why, `approval_${r.reason}`);
    }
    this.store.appendActivity(member.id, "system", textRef("activity.approval_chosen", { n: String(r.chosen.n), label: r.chosen.label, summary: approvalSummary(r.prompt, 200) }));
    const note = req.note?.trim();
    if (r.chosen.reject && note) await this.sendUserMessage(member.projectId, { text: note, targetMemberId: member.id });
  }

  cliCommand(): string {
    return cliCommand();
  }

  // ---- 팀 ----
  /** 총괄·본사 AI 를 찾거나 만든다. 본사는 root. */
  async ensureConductor(projectId: string): Promise<Member> {
    this.requireActive(this.store.requireProject(projectId));
    const existing = this.store.getConductor(projectId);
    if (existing) {
      // 다른 요청이 띄우는 중이면 함께 기다린다.
      await this.runtime(existing.id).starting;
      return this.store.getConductor(projectId) ?? this.ensureConductor(projectId);
    }
    const spawn = this.beginConductor(this.store.requireProject(projectId));
    await spawn.ready;
    return this.store.requireMember(spawn.member.id);
  }

  private beginConductor(project: Project, retainOnFailure = false): { member: Member; ready: Promise<void> } {
    // 대표가 총괄을 시작했거나 말을 보냈다. 이제 편입만으로 켠 실행이 아니다.
    this.store.setRunnerByAdopt(project.id, false);
    // 예약 이름을 막기 전에 만들어진 명부에 같은 이름·핸들의 직원이 있어도 총괄은 떠야 한다.
    const free = (base: string, sep: string): string => {
      if (!this.store.findMember(project.id, base)) return base;
      for (let n = 2; ; n++) if (!this.store.findMember(project.id, `${base}${sep}${n}`)) return `${base}${sep}${n}`;
    };
    // Y: 서버가 정하는 기본 이름·역할은 만들 때의 보고 언어를 따른다(한국어면 예전 그대로).
    const names = DEFAULT_NAMES[this.store.reportLang()];
    const spawn = this.beginSpawn(project, {
      kind: project.isHq ? "root" : "conductor",
      handle: free(project.isHq ? "root" : conductorHandle(project.name), "-"),
      name: free(project.isHq ? names.hqAgent : conductorName(project.name, this.store.reportLang()), " "),
      role: project.isHq ? names.hqRole : names.leadRole,
      cli: this.store.chiefCli(project.id),
    }, retainOnFailure);
    if (project.now) {
      this.store.enqueue({ projectId: project.id, memberId: spawn.member.id, kind: "system", text: formatProjectNow(project.now, this.store.secretaryModeOn(project.id)), wake: false });
    }
    return spawn;
  }

  // ---- 0.3.0 비서 모드(.pumasi/secretary/SPEC-0.3.0.md S1) ----
  /** 프로젝트마다 모드 바꾸기를 하나씩. 켜기·끄기가 겹치면 비서를 띄우다 잠재우는 일이 엇갈린다. */
  private readonly secretaryModeWrites = new Set<string>();

  // ---- 0.3.0 팀장별 작업본(HTTP·점검표·시험이 부르는 겉면). 흐름은 server/flows/worktree.ts ----
  /** PUT /api/projects/:id/worktrees. 쓰기 서버가 아니면 worktree_writes_disabled. 켤 때만 켜기 검사와 경고. */
  // 0.4.0: 켜고 끄지 않는다. 옛 앱이 부르면 실제 값으로 답한다.
  async setWorktreeMode(projectId: string, req: WorktreeModeReq): Promise<WorktreeModeResult> {
    this.requireActive(this.store.requireProject(projectId));
    return this.worktrees.setMode(projectId, req);
  }

  /** 0.4.0 팀장의 workspace 도구: 세션은 그대로 두고 작업본을 붙인다. */
  giveWorkspace(member: Member, ready: boolean): Promise<string> {
    this.requireActive(this.store.requireProject(member.projectId));
    return giveWorkspace(this.worktrees.mergeCtx(), member, ready);
  }
  /** 0.4.0: 새 일을 맡기기 전에 쉬는 팀장의 작업본을 최신 코드로 맞춘다. 못 맞춰도 맡기는 일은 막지 않는다. */
  freshenWorkspace(memberId: string): Promise<void> {
    const member = this.store.getMember(memberId);
    return member ? this.worktrees.freshen(member) : Promise.resolve();
  }

  /** GET /api/projects/:id/worktrees. */
  worktreeList(projectId: string): Promise<WorktreeListResult> {
    return this.worktrees.list(projectId);
  }

  /** POST /api/projects/:id/worktrees/outputs/clear(닫은 팀장들의 산출물 지우기). */
  clearWorktreeOutputs(projectId: string): Promise<WorktreeOutputs> { return this.worktrees.clearOutputs(projectId); }

  /** POST /api/projects/:id/worktrees/:wid/archive(남은 작업본 보관하고 치우기). */
  archiveWorktree(projectId: string, worktreeId: string, confirm = false): Promise<WorktreeArchiveResult> {
    return this.worktrees.archive(projectId, worktreeId, confirm);
  }

  /** 프로젝트 삭제 전(W12-5). 기록이 없으면 null. */
  beforeProjectDelete(projectId: string): Promise<ProjectDeleteWorktrees | null> {
    return this.worktrees.beforeProjectDelete(projectId);
  }

  /**
   * 0.3.0 ③ team_merge(W11): 작업본 팀장의 커밋을 본판(프로젝트 폴더의 기준 브랜치)에 넣는다. 총괄·PM 의 도구가 부른다(도구 목록이 쓰는 중인 프로젝트로 거른다).
   * 흐름은 server/flows/worktree-merge.ts. 도구 응답 글을 돌려준다.
   */
  teamMerge(lead: Member, input: TeamMergeInput): Promise<string> {
    this.requireActive(this.store.requireProject(lead.projectId));
    return this.worktrees.merge(lead, input);
  }
  /** 총괄이 도구로 서버 카드를 올렸다. ask 도구로 물은 것과 같이 대화와 그 턴에 적고 대표에게 알린다. */
  private askedCard(lead: Member, decision: Decision, inTurn = true): void {
    const rt = this.runtime(lead.id);
    this.store.createMessage({ projectId: lead.projectId, memberId: lead.id, who: lead.name, kind: "질문", title: decision.title, body: decision.detail, decisionId: decision.id });
    // 대표가 누른 일이 막혀 올린 카드(inTurn 거짓)는 직원의 지금 일과 상관없다.
    if (inTurn) {
      this.store.patchMember(lead.id, { status: "waiting" });
      rt.posted = true;
      if (rt.turn) (rt.turn.askedDecisionIds ??= new Set()).add(decision.id);
    }
    // 로그인 카드는 누가 요청했는지 알리지 않는다.
    this.notifyInbox(decision.githubConnect ? textRef("notice.github_connect.title") : decision.siteLogin ? textRef("notice.site_login.title") : textRef("notice.decision.title", { name: lead.name }), decision.title);
  }
  /** 0.4.0(S5) team_merge(ask: true): 반영하지 않고 대표에게 반영 카드를 올린다. */
  askMerge(lead: Member, input: MergeAskInput): Promise<string> {
    this.requireActive(this.store.requireProject(lead.projectId));
    return this.worktrees.askMerge(lead, input);
  }

  /** 정리 단계를 지금 돌린다(시험·디스크 부족). */
  sweepWorktrees(options: { now?: number; ignoreAge?: boolean } = {}): Promise<void> {
    return this.worktrees.sweep({ ...options, force: true });
  }

  /** 점검표 'worktrees' 항목의 사실. 쓰는 중인 프로젝트가 없으면 null. */
  worktreeDoctor(): Promise<WorktreeDoctorFacts | null> {
    return this.worktrees.doctorFacts();
  }

  /**
   * 비서 모드를 바꾼다(PUT /api/projects/:id/secretary). 저장은 store.setSecretaryMode(본사는 secretary_hq_unsupported).
   * - 켜기: 비서를 찾거나 띄운다(ensureSecretary, 잠든 비서는 같은 세션으로 깨운다). cli 가 비서의 지금 CLI 와 다르면 바꾼다(switchProvider 길, chief_cli 는 그대로).
   *   총괄은 적용 기록의 roleMode 가 달라져 쉬는 때에 같은 대화로 다시 열린다(PM 지침).
   * - 끄기: 비서 앞에 남은 대표 글·결재 답·할 일 완료를 총괄에게 옮기고 비서를 잠재운다(닫지 않는다). 총괄은 쉬는 때에 총괄 지침으로 다시 열린다.
   * - 꺼진 채 cli 만 바꾸기: 저장만 한다(다음에 켤 때 그 CLI 로 뜬다. 잠든 비서는 켤 때 바꾼다).
   * - 0.4.0: AI 를 고른 적이 없는 프로젝트를 cli 없이 켜면 지금 쓸 수 있는 AI 를 고른다(secretaryAi). 쓸 수 있는 AI 가 없으면 아무것도 바꾸지 않고 secretary_no_ai.
   */
  async setSecretaryMode(projectId: string, req: SecretaryModeReq): Promise<SecretaryModeResult> {
    this.requireActive(this.store.requireProject(projectId));
    if (this.secretaryModeWrites.has(projectId)) throw new ApiError(409, ERROR_CODES.secretary_mode_busy.ko, "secretary_mode_busy");
    this.secretaryModeWrites.add(projectId);
    try {
      // 모드가 꺼진 비서를 다시 잠재우는 중이면 그 시도가 끝난 뒤에 바꾼다(켜면서 깨우는 것과 엇갈리지 않게, retryRetiredSecretary).
      const retiring = this.store.getSecretary(projectId);
      if (retiring) await this.secretaryRetries.get(retiring.id);
      // 0.4.0: 아직 비서로 옮기지 못한 프로젝트의 '다시 시도'다. 옛 켜기가 아니라 전환을 다시 한다: 총괄이 받아 둔 글과 처음 값을 잃지 않게.
      const unmoved = this.secretaryGate.on && !this.store.secretaryModeOn(projectId);
      if (req.enabled && !this.adoption.retryNow(projectId)) throw new ApiError(503, ERROR_CODES.secretary_adopt_failed.ko, "secretary_adopt_failed");
      const before = this.store.getSecretaryMode(projectId), saved = this.store.secretaryModeSaved(projectId);
      const retry = req.enabled && (this.secretaryGate.retryNow(projectId) || unmoved);
      const ai = req.enabled ? await this.firstSecretaryAi(projectId, req.cli) : null;
      const cli = req.cli ?? ai?.cli;
      // 고른 적이 없는데 cli 없이 끄기만 하면 저장할 것이 없다(처음 값을 '고른 AI' 로 굳히지 않는다).
      const mode = !saved && !req.enabled && !cli ? before : this.store.setSecretaryMode(projectId, { enabled: req.enabled, ...(cli ? { cli } : {}) });
      if (mode.enabled) {
        try {
          // 잠든(또는 아직 띄우지 않은) 비서의 CLI 가 다르면 깨우기 전에 바꿔 둔다: 다른 CLI 의 대화는 이어 열 수 없어 새 세션으로 뜬다(깨웠다가 다시 바꾸지 않는다).
          // 0.5.0: 다른 AI 를 빌려 쓰는 비서에 저장된 원래 AI 가 그대로 실려 온 것(설정 저장, 다시 시도)은 고른 것이 아니다. 지금 쓰는 AI 를 고르면 계속 쓰기다.
          if (req.cli) this.aiAuto.chosen(projectId, req.cli);
          const lent = this.aiAuto.away(projectId) === mode.cli;
          const sleeping = this.store.getSecretary(projectId);
          if (sleeping && sleeping.origin === "runner" && sleeping.cli !== mode.cli && !lent && (sleeping.status === "asleep" || (!sleeping.sessionId && !sleeping.paneId))) {
            // 0.3.1(C6): 그 CLI 로 전에 쓰던 세션이 있으면 깨울 때 이어 연다(세션 기록이 있을 때만, switchProvider 와 같다).
            this.store.transaction(() => {
              if (this.apiRecovery.limitOf(sleeping.id)) this.resumeLimitedSecretary(sleeping, null);
              this.seatSecretary(sleeping, mode.cli, this.secretaryOverrides(mode, mode.cli));
              this.aiAuto.replaced(this.store.requireMember(sleeping.id));
            });
          }
          // 실행이 꺼진 프로젝트는 비서를 명부에만 올린다(총괄을 시작하면 함께 뜬다, startConductor). 대표 글은 그때까지 보류된다.
          const secretary = await this.ensureSecretary(projectId, true);
          // 깨어 있는 비서의 CLI 를 바꾼다(앱의 팀장 CLI 바꾸기와 같은 길: 일하는 중이면 409 cli_switch_busy). projects.chief_cli 는 그대로다.
          // 0.3.1(C8): 저장된 비서 모델·effort 가 그 CLI 의 것이면 함께 넘기고, 아니면 CLI 기본으로 둔다(다른 CLI 의 모델 이름으로 띄우지 않게).
          if (secretary.cli !== mode.cli && !lent) await this.patchMemberConfig(secretary.id, { cli: mode.cli, ...this.secretaryOverrides(mode, mode.cli) });
          // 0.3.1(C6): 다시 켰다(같은 세션으로 깨웠어도): 꺼진 동안의 대표↔총괄 대화를 다음 봉투의 이어받기로 싣는다.
          if (!before.enabled) { this.secretaryTurns.resetSecretaryHandover(secretary.id); this.openers.skipPassed(projectId); }
          // 0.4.0: AI 가 없거나 뜨지 못해 멈춰 있던 비서다. 대표가 눌렀으니 간격을 기다리지 않고 지금 연다(방금 비서로 옮긴 프로젝트도 자리만 두지 않는다). 또 막히면 그 상태(setup)로 답한다.
          if (retry) await this.openSecretary(secretary.id);
        } catch (e) {
          // 비서를 띄우거나 깨우거나 CLI 를 바꾸지 못했다: 오류로 답하므로 설정도 요청 전으로 되돌린다. 켜진 채 두면 대표 글이 뜨지 못한 비서 앞에
          // 묶이고(앱에는 켜기 실패로 보인다) 총괄 시작까지 막혔다.
          // 0.4.0: 모든 프로젝트가 비서와 일하는 서버에서는 뜨지 못한 비서도 켜진 채다. 까닭은 Project.secretary.setup 으로 보이고, 글은 보류했다가 전한다.
          const seated = this.secretaryGate.on && (e instanceof SecretaryNeedsAi || e instanceof ApiError && (e.code === "session_start_failed" || e.code === "reopen_failed")) ? this.store.getSecretary(projectId) : null;
          if (!seated) {
            await this.revertSecretaryMode(projectId, before, saved);
            throw e;
          }
          if (!before.enabled) { this.secretaryTurns.resetSecretaryHandover(seated.id); this.openers.skipPassed(projectId); }
        }
      } else if (before.enabled) {
        await this.retireSecretary(projectId);
        this.aiAuto.archived(projectId);
      }
      // 이미 깨어 있는 팀장은 지침의 '비서 모드' 절이 바뀐 것을 다시 열릴 때까지 모른다: 다음 봉투에 깨우지 않는 안내 한 번을 싣는다(project-rules.ts).
      if (before.enabled !== mode.enabled) noteSecretaryModeChange(this.store, projectId, mode.enabled);
      // 0.5.1: 꺼 둔 동안 온 막힘을 적는다.
      if (mode.enabled && !before.enabled) fillBlocks(this.store);
      // 다시 켰다: 꺼진 동안 열어 둔 소식 창(끌 때 비서 앞에서 거둔 소식 포함)이 닫는 때를 지났으면 30초 틱을 기다리지 않고 보낸다.
      if (mode.enabled && !before.enabled) this.secretaryFlows.flushDigests(projectId);
      // 총괄(PM ↔ 총괄)의 지침을 쉬는 때에 바꾼다. 일하는 중이면 그 턴이 끝난 뒤다.
      const lead = this.store.getConductor(projectId);
      if (lead && before.enabled !== mode.enabled && this.configPending(lead)) void this.pump(lead.id);
      // 0.4.0: 비서 모드를 쓰기 시작한 서버면 본사 AI 도 비서처럼 말한다. 본사 세션은 쉬는 때에 같은 대화로 한 번 다시 열린다.
      if (mode.enabled && turnOnHqSecretary(this.store, this.secretaryGate.on)) for (const root of this.store.listAllMembers()) if (root.kind === "root" && this.configPending(root)) void this.pump(root.id);
      return { mode, project: this.store.requireProject(projectId), ...(ai && !req.cli ? { ai } : {}) };
    } finally {
      this.secretaryModeWrites.delete(projectId);
    }
  }

  /**
   * 0.4.0: 그 AI 를 지금 비서로 쓸 수 있는가를 묻는 길. 서버를 꾸릴 때 넣는다(http.ts, CliLogins.readiness). 없으면 저절로 고르지 않는다(Gemini).
   * fresh 면 담아 둔 계정을 믿지 않고 새로 읽는다.
   */
  secretaryAiState: ((cli: CliProvider, fresh?: boolean, waitMs?: number) => Promise<SecretaryAiState>) | null = null;
  /** 0.4.0: 마지막으로 읽은 같은 답. 새로 읽지 않고 기다리지 않는다. 읽은 적이 없으면 undefined(GET /api/runtime 의 ready). */
  secretaryAiKnown: ((cli: CliProvider) => SecretaryAiState | undefined) | null = null;
  /** 0.4.0: 모든 프로젝트가 비서와 일하는 서버인가(능력 값 secretaryAlways, 끄기 거절). */
  get secretaryAlways(): boolean { return this.secretaryGate.on; }
  /** 0.4.0: 서버가 뜰 때 전환 앞의 DB 사본을 만들지 못한 까닭(점검표). */
  get secretaryBackupError(): string | undefined { return this.adoption.startup?.backupError; }
  /** 0.4.0: 로그인된 AI 를 확인했다(cli-login.ts). AI 가 없어 멈춘 비서를 다시 본다. */
  secretaryAiFound(cli?: CliProvider): void { this.leadAi.recheck(); this.secretaryGate.recheck(); this.aiAuto.found(cli); }
  /** 비서 AI 를 대표가 고른 적이 있는가. */
  private secretaryAiSettled(projectId: string): boolean { return this.secretaryGate.on ? this.store.secretaryAiChosen(projectId) : this.store.secretaryModeSaved(projectId); }
  /** 문지기를 켠 서버에서 저절로 골라도 되는 AI. 꺼진 서버면 undefined(예전 차례). */
  private secretaryAiAllowed(projectId: string): CliProvider[] | undefined { return this.secretaryGate.on ? allowedSecretaryAis(readSecretaryAiTrace(this.store, projectId)) : undefined; }

  /**
   * 0.4.0: 대표가 아직 비서 AI 를 고르지 않은 프로젝트에 서버가 고른 AI(설정 화면이 미리 보인다). 저장된 설정이 있으면 null 이다: 고른 AI 는
   * 나중에 로그인이 풀려도 바꾸지 않는다. 저장하지 않으므로 다시 물으면 그때의 상태로 다시 고른다.
   */
  async secretaryAi(projectId: string): Promise<SecretaryAiPick | null> {
    if (!this.secretaryAiState || this.secretaryAiSettled(projectId) || this.store.requireProject(projectId).isHq) return null;
    const read = this.secretaryAiState;
    return pickSecretaryAi(cli => read(cli).catch(() => "unknown" as const), this.secretaryAiAllowed(projectId));
  }

  /**
   * 0.4.0: 처음 켤 때의 AI. asked(요청이 적은 AI)가 있으면 그대로 두되, 그것도 다른 것도 못 쓰면 켜지 않고 무엇을 할지 알린다.
   * 못 쓴다고 나온 AI 는 새로 한 번 더 읽는다: 방금 터미널에서 로그인한 것을 1분 담아 둔 값으로 거절하거나 다른 AI 로 굳히지 않는다.
   */
  private async firstSecretaryAi(projectId: string, asked?: CliProvider): Promise<SecretaryAiPick | null> {
    const ask = this.secretaryAiState;
    if (!ask || this.secretaryAiSettled(projectId) || this.store.requireProject(projectId).isHq) return null;
    const allowed = this.secretaryAiAllowed(projectId);
    if (allowed && asked) return null;
    const seen = new Map<CliProvider, Promise<SecretaryAiState>>();
    const read = (cli: CliProvider): Promise<SecretaryAiState> => {
      let state = seen.get(cli);
      if (!state) seen.set(cli, state = ask(cli).catch(() => "unknown" as const).then(known => aiBlocked(known) ? ask(cli, true).catch(() => known) : known));
      return state;
    };
    if (asked && !aiBlocked(await read(asked))) return null;
    const pick = await pickSecretaryAi(read, allowed);
    // 문지기를 켠 서버는 거절하지 않는다: 켜 두고 'AI 가 필요해요'(Project.secretary.setup)로 보인다.
    if (!pick.cli && allowed) return { ...pick, cli: allowed[0]! };
    if (!pick.cli) throw new ApiError(409, ERROR_CODES.secretary_no_ai.ko, "secretary_no_ai");
    return pick;
  }

  /**
   * 비서를 찾거나 만든다(ensureConductor 와 같은 모양: 다른 요청이 띄우는 중이면 함께 기다린다). 잠든 비서는 같은 세션으로 깨운다
   * (실행이 꺼진 프로젝트에서는 깨우지 않는다). 모드가 꺼진 프로젝트에서도 부르면 비서를 만든다: 부르는 쪽이 모드를 본다.
   */
  async ensureSecretary(projectId: string, seatOnly = false): Promise<Member> {
    const project = this.store.requireProject(projectId);
    this.requireActive(project);
    const existing = this.store.getSecretary(projectId);
    if (existing) {
      await this.runtime(existing.id).starting;
      const current = this.store.getSecretary(projectId);
      if (!current) return this.ensureSecretary(projectId, seatOnly);
      if ((current.status === "asleep" || !seatOnly && this.secretaryGate.on && !current.sessionId && !current.paneId) && current.origin === "runner" && this.store.requireProject(projectId).runnerEnabled) return this.resumeMember(current.id);
      return current;
    }
    const spawn = this.beginSecretary(project);
    await spawn.ready;
    return this.store.requireMember(spawn.member.id);
  }

  /** 0.4.0: 떠 있는 서버에서 프로젝트 하나를 비서와 일하게 옮겼다. 켜기(setSecretaryMode)가 하던 뒷일 가운데 메모리와 전달의 것을 맞춘다. */
  private onAdopted(projectId: string): void {
    const secretary = this.store.getSecretary(projectId), lead = this.store.getConductor(projectId);
    if (secretary) this.secretaryTurns.resetSecretaryHandover(secretary.id);
    fillBlocks(this.store);
    this.secretaryFlows.flushDigests(projectId);
    // 서버가 뜰 때는 본사가 없었거나 옮긴 프로젝트가 없었을 수 있다. 본사 AI 도 비서처럼 말하게 한다(쉬는 때에 같은 대화로 한 번 다시 열린다).
    if (turnOnHqSecretary(this.store, this.secretaryGate.on)) for (const root of this.store.listAllMembers()) if (root.kind === "root" && this.configPending(root)) void this.pump(root.id);
    for (const member of [secretary, lead]) if (member) void this.pump(member.id).catch(e => console.warn(`${member.name}: 비서로 옮긴 뒤의 펌프 실패:`, (e as Error).message));
  }

  /** 0.4.0: 자리만 있거나 잠든 비서의 세션을 연다(미리 띄우기). 이미 떠 있으면 아무 일도 없다. */
  private async openSeated(secretary: Member): Promise<void> {
    const current = this.store.getMember(secretary.id);
    if (!current || current.paneId && !["asleep", "offline"].includes(current.status)) return;
    if (current.sessionId || current.paneId) {
      try { await this.resumeMember(current.id); } catch (e) { if (!(e instanceof SecretaryNeedsAi)) throw e; }
      return;
    }
    // 연 적이 없는 자리는 첫 글이 왔을 때의 펌프와 같은 길로 띄운다. 못 띄워도 글이 오면 펌프가 다시 띄운다.
    const rt = this.runtime(current.id);
    rt.starting ??= (async () => {
      try {
        this.openRunner(current);
        const sent = this.desiredConfig(current);
        this.applyStarted(current.id, await this.startManaged(current, this.store.requireProject(current.projectId), false), sent);
      } catch (e) {
        // 쓸 AI 가 없으면 오류가 아니다. 까닭은 Project.secretary.setup 으로 보이고, 아래의 펌프가 글을 보류한다.
        if (e instanceof SecretaryNeedsAi) return;
        console.warn(`${current.name}: 미리 띄우지 못했습니다:`, (e as Error).message);
        if (this.store.getMember(current.id)) this.store.patchMember(current.id, { lastError: (e as Error).message });
      } finally { rt.starting = null; }
    })();
    await rt.starting;
    await this.pump(current.id);
  }

  /** 0.4.0: 지금은 미리 띄우지 않을 비서인가. 같은 AI 가 사용 한도에 걸렸거나 연결이 끊겼거나, 깨어 있는 팀장이 이미 상한이다. */
  private warmHeld(secretary: Member): boolean {
    if (this.apiRecovery.holdReason(secretary.id) || this.apiRecovery.outage()) return true;
    if (this.store.listAllMembers().some(m => m.cli === secretary.cli && this.apiRecovery.usageLimited(m.id))) return true;
    return this.store.listMembers(secretary.projectId).filter(m => m.kind === "worker" && m.origin !== "manual" && m.status !== "asleep" && m.status !== "offline").length >= this.store.getSettings().maxAwakeWorkers;
  }

  /** 0.4.0: 멈춰 있는 비서를 지금 다시 연다. 못 열어도 던지지 않는다: 까닭은 Project.secretary.setup 에 남고, 비서 앞 글은 펌프가 보류한다. */
  private async openSecretary(memberId: string): Promise<void> {
    const member = this.store.requireMember(memberId), rt = this.runtime(memberId);
    if (this.store.requireProject(member.projectId).runnerEnabled && (!member.paneId || member.status === "offline" || member.status === "asleep")
      && !rt.closing && !rt.starting && !this.pendingLifecycle(memberId)) {
      rt.quickExits = 0; rt.quickExitNotified = false;
      await this.reopen(member);
    }
    void this.pump(memberId);
  }

  /** 0.4.0: 쓸 AI 가 없어 비서를 띄우지 못했으면 비서 앞 글을 그 까닭으로 보류한다. 그런 까닭이 아니면 거짓. */
  private holdForSecretary(projectId: string, pending: Delivery[]): boolean {
    const note = this.secretaryGate.note(projectId);
    if (!note) return false;
    for (const d of pending) {
      this.store.markHeld(d.id, "backend_down");
      if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "held", note);
    }
    return true;
  }

  /**
   * 비서를 명부에 올리고 띄우기 시작한다(beginConductor 와 같은 모양). 이름은 '<프로젝트> 비서'(secretaryName), 핸들 secretary, CLI 는 비서 모드 설정, 폴더는 프로젝트 폴더.
   * retainOnFailure: 띄우지 못해도 명부에 남겨 대표의 글을 붙잡아 둔다.
   */
  private beginSecretary(project: Project, retainOnFailure = false): { member: Member; ready: Promise<void> } {
    // 대표가 비서 모드를 켰거나 말을 보냈다. 이제 편입만으로 켠 실행이 아니다.
    this.store.setRunnerByAdopt(project.id, false);
    const freeHandle = (base: string): string => {
      if (!this.store.findMember(project.id, base)) return base;
      for (let n = 2; ; n++) if (!this.store.findMember(project.id, `${base}-${n}`)) return `${base}-${n}`;
    };
    const lang = this.store.reportLang();
    // 0.3.1(C8): 비서 모드 설정에 저장된 모델·effort 를 넘긴다(그 CLI 의 목록에 있을 때만. 없으면 CLI 기본).
    const mode = this.store.getSecretaryMode(project.id);
    const spawn = this.beginSpawn(project, { kind: "secretary", handle: freeHandle("secretary"), name: this.store.freeSecretaryName(project.id, project.name, lang), role: SECRETARY_NAMES[lang].role, cli: mode.cli, ...this.secretaryOverrides(mode, mode.cli) }, retainOnFailure);
    if (project.now) {
      this.store.enqueue({ projectId: project.id, memberId: spawn.member.id, kind: "system", text: formatProjectNow(project.now, this.store.secretaryModeOn(project.id)), wake: false });
    }
    return spawn;
  }

  /**
   * 비서 모드를 껐다. 비서 앞에 남은 대표 글(아직 넣지 않은 것)·결재 답·할 일 완료를 총괄에게 옮기고(대표 글이 사라지지 않게),
   * 비서를 잠재운다(닫지 않는다: 다시 켜면 같은 세션으로 깨운다). 일하는 중이면 그 턴을 멈춘다. 잠재우지 못해도 모드는 꺼진 채다
   * (대표 글은 이제 총괄이 받는다). 그때는 활동에 남긴다.
   */
  private async retireSecretary(projectId: string, retry = false): Promise<void> {
    const secretary = this.store.getSecretary(projectId);
    if (!secretary) return;
    await this.runtime(secretary.id).starting;
    const moved = this.ownerFlows.handOverFromSecretary(projectId, secretary.id);
    for (const id of new Set(moved.map(d => d.memberId))) void this.pump(id);
    // 위에서 옮기지 못한 대표 글: 비서가 지금 받아 처리하던 것(끝나지 않은 실행에 실린 것. 잠재우면 그 턴이 끊긴다)과 넣는 중이던 것(보낸 봉투·전달 확인 중).
    // 잠재운 뒤 총괄에게 다시 넣는다(비서 도구는 모드가 꺼지면 쓰지 못해, 그 턴이 이어져도 PM 에게 넘기지 못한다).
    const inFlight = this.secretaryOwnerMessagesInFlight(secretary.id);
    const current = this.store.getMember(secretary.id);
    if (current && current.status !== "asleep" && current.origin === "runner") {
      try { await this.sleepMember(current.id, { force: true }); }
      catch (e) {
        // 잠재우지 못했다(띄우는·닫는 중이라 session_busy 등). 펌프가 끝날 때와 30초 틱에서 다시 해 본다(retryRetiredSecretary). 활동에는 처음 한 번만 남긴다.
        console.warn(`${current.name}: 비서 모드를 껐지만 잠재우지 못했습니다${retry ? "(다시 시도)" : ""}:`, (e as Error).message);
        if (!retry) this.store.appendActivity(current.id, "error", textRef("activity.secretary_sleep_failed", { error: lastErrorParam((e as Error).message) }));
      }
    }
    const resent = this.ownerFlows.handOverInFlight(projectId, inFlight);
    for (const id of new Set(resent.map(d => d.memberId))) void this.pump(id);
  }

  /** 모드가 꺼진 프로젝트의 비서를 다시 잠재우는 중(retryRetiredSecretary). 비서 id → 그 시도. */
  private readonly secretaryRetries = new Map<string, Promise<void>>();
  /** 비서마다 마지막으로 다시 잠재우기를 시도한 때. 펌프가 잦아도 몇 초에 한 번만 해 본다. */
  private readonly secretaryRetryAt = new Map<string, number>();
  /** 다시 잠재우기 시도 사이의 최소 간격. */
  private static readonly SECRETARY_RETRY_MS = 5_000;

  /**
   * 0.3.0: 모드가 꺼진 프로젝트에 깨어 있는(잠들지 않은) 비서가 남았다: 끌 때 잠재우지 못했거나(session_busy 등) 다른 길로 깨어났다. 펌프가 끝날 때와 30초 틱에서
   * 부른다. 끌 때와 같은 길(retireSecretary: 남은 대표 글을 총괄에게 옮기고 잠재움)로 다시 해 본다. 모드를 바꾸는 중·보관(중)·실행이 꺼진 프로젝트·
   * 직접 붙인 세션은 건드리지 않는다. 한 비서에 한 번에 하나, SECRETARY_RETRY_MS 에 한 번까지다.
   */
  private retryRetiredSecretary(member: Member | null): void {
    if (!member || member.kind !== "secretary" || member.origin !== "runner" || member.status === "asleep" || this.closed || this.recovering) return;
    if (this.store.secretaryModeOn(member.projectId) || this.secretaryModeWrites.has(member.projectId) || this.secretaryRetries.has(member.id)) return;
    const project = this.store.getProject(member.projectId);
    if (!project || project.archived || this.archiving.has(project.id) || !project.runnerEnabled) return;
    const rt = this.runtime(member.id);
    if (rt.starting || rt.reopening || rt.closing || this.pendingLifecycle(member.id)) return;
    const now = Date.now();
    if (now - (this.secretaryRetryAt.get(member.id) ?? 0) < Orchestrator.SECRETARY_RETRY_MS) return;
    this.secretaryRetryAt.set(member.id, now);
    const attempt = this.retireSecretary(member.projectId, true)
      .catch(e => console.warn(`${member.name}: 모드가 꺼진 비서를 다시 잠재우지 못했습니다:`, (e as Error).message))
      .finally(() => { if (this.secretaryRetries.get(member.id) === attempt) this.secretaryRetries.delete(member.id); });
    this.secretaryRetries.set(member.id, attempt);
  }

  /** 비서의 끝나지 않은 실행에 실린 대표 글과, 아직 비서 앞에 남은(넣는 중이라 옮기지 못한) 대표 글의 id. */
  private secretaryOwnerMessagesInFlight(secretaryId: string): string[] {
    const ids = new Set<string>();
    for (const run of this.store.listPendingExecutions()) if (run.memberId === secretaryId) for (const id of run.deliveryIds) ids.add(id);
    for (const d of this.store.listPending(secretaryId)) ids.add(d.id);
    const messages = new Set<string>();
    for (const id of ids) {
      const d = this.store.getDelivery(id);
      if (d && d.memberId === secretaryId && d.kind === "user_message" && d.refType === "message" && d.refId) messages.add(d.refId);
    }
    return [...messages];
  }

  /**
   * 비서 모드 켜기(또는 켜진 채 CLI 바꾸기)가 실패했다: 설정을 요청 전으로 되돌린다. 꺼져 있던 프로젝트면 그 사이 생긴 비서를 다시 잠재우고(남은 대표 글은 총괄에게),
   * 비서를 띄우다 실패해 받는 이 없이 남은 대표 글(고아)을 곧바로 총괄에게 넘긴다(30초 점검을 기다리지 않는다). 되돌리는 중의 오류는 로그만 남긴다.
   * 0.4.0: 고른 적이 없던 프로젝트(saved false)면 저장된 줄을 지운다. 남겨 두면 처음 값 Gemini 가 '대표가 고른 AI' 로 굳어 다음에 저절로 고르지 못한다.
   */
  private async revertSecretaryMode(projectId: string, before: SecretaryModeSetting, saved: boolean): Promise<void> {
    try {
      if (saved) this.store.setSecretaryMode(projectId, before);
      else this.store.clearSecretaryMode(projectId);
      if (before.enabled) return;
      await this.retireSecretary(projectId);
      if (this.store.requireProject(projectId).runnerEnabled && this.store.getConductor(projectId)) {
        await this.ownerFlows.adoptOrphans(projectId);
        for (const id of new Set(this.store.listUndelivered(projectId).map(d => d.memberId))) void this.pump(id);
      }
    } catch (e) {
      console.warn(`${projectId} 비서 모드 켜기 실패 뒤 되돌리기 오류:`, (e as Error).message);
    }
  }

  // ---- 0.3.0 비서 모드 2단계(S4 요청 추적판·S5 소식 묶음·S7 비서의 결재 답). 도구 손잡이(agent-tools.ts)가 부른다(flows/secretary.ts) ----
  /** request 도구 create: 비서가 대표 글을 PM 에게 요청으로 넘긴다. 같은 첫 대표 글로 다시 부르면 이미 있는 요청(created false). */
  createOwnerRequest(member: Member, input: RequestCreateInput): Promise<RequestResult> {
    return this.secretaryFlows.createRequest(member, input);
  }

  /** 0.4.0 schedule 도구 offer: 비서의 답 끝에 대표의 약속을 다시 알려 드릴지 묻는다(promises.ts). */
  offerPromise(member: Member, args: ScheduleOfferArgs): { asked: string } {
    return this.secretaryFlows.offerPromise(member, args);
  }

  /** request 도구 cancel: 비서가 대표 말(취소를 말한 대표 글)로 요청을 취소하고 PM 에게 알린다. */
  cancelOwnerRequest(member: Member, input: RequestCancelInput): Promise<RequestResult> {
    return this.secretaryFlows.cancelRequest(member, input);
  }

  /** 요청 추적판(requests 도구, GET /api/projects/:id/requests): 열린 요청 전부 + 끝난 요청 최근 closedLimit(기본 50)개. */
  ownerRequests(projectId: string, closedLimit?: number): OwnerRequestList {
    return this.secretaryFlows.listRequests(projectId, closedLimit);
  }

  /** 요청 하나(requests 도구의 request_id). 이 프로젝트의 것이 아니면 404 request_not_found. */
  ownerRequest(projectId: string, requestId: string): OwnerRequest {
    return this.secretaryFlows.getRequest(projectId, requestId);
  }

  /** owner_notify 도구: 비서 모드의 PM 이 대표에게 알릴 것을 남긴다(팀 소식 기록 글 + 비서 소식 + 요청 단계). */
  ownerNotify(member: Member, input: OwnerNotifyInput): Promise<OwnerNotifyResult> {
    return this.secretaryFlows.ownerNotify(member, input);
  }

  /** decision_answer 도구: 비서가 대표의 대화 글을 근거로 결재에 답한다(HTTP 답 길과 같은 검사를 거친다). */
  answerDecisionAsSecretary(member: Member, input: SecretaryAnswerInput): Promise<Decision> {
    return this.secretaryFlows.answerDecision(member, input);
  }

  /** 닫는 때가 지난 소식 창을 비서에게 보낸다(30초 틱과 급한 항목이 부른다). 시험은 now 를 앞으로 당겨 120초 창을 닫는다. */
  flushOwnerDigests(projectId?: string, now?: number): Delivery[] {
    return this.secretaryFlows.flushDigests(projectId, now);
  }

  /** 0.3.1(C2) request 도구 amend: 진행 중인 요청에 대표가 덧붙인 조건을 같은 요청으로 PM 에게 넘긴다(새 요청을 만들지 않는다). */
  amendOwnerRequest(member: Member, input: RequestAmendInput): Promise<RequestResult> {
    return this.secretaryFlows.amendRequest(member, input);
  }

  /** 0.5.1 request 도구 hold: 대표가 시킨 일을 나중으로 미뤘다. */
  holdOwnerRequest(member: Member, input: RequestHoldInput): Promise<RequestHoldResult> {
    return this.secretaryFlows.holdRequest(member, input);
  }

  /** 0.5.1 request 도구 resume: 미룬 일이나 막힌 일을 다시 시작하라고 했다. */
  resumeOwnerRequest(member: Member, input: RequestHoldInput): Promise<RequestHoldResult> {
    return this.secretaryFlows.resumeRequest(member, input);
  }

  // ---- 0.3.1 비서 대화(.pumasi/secretary/SPEC-0.3.1.md §3 C2·C3·C4·C6): secretary-turns.ts 가 맡는다. 글과 판정 조각은 secretary-conversation.ts ----
  /** 비서마다 지금 턴의 활동 하나. secretaryTurns 가 고치고 여기서는 읽기만 한다(시험도 이 이름으로 들여다본다). */
  private get secretaryActivity(): ReadonlyMap<string, SecretaryActivity> {
    return this.secretaryTurns.secretaryActivity;
  }

  addMember(projectId: string, input: NewMemberInput, assignedBy?: Member): Promise<AddMemberResult> {
    // 0.3.0(W4): 켜진 프로젝트에서 총괄·PM 이 부른 team_add 는 같은 턴의 같은 이름을 한 번만 띄운다(Codex PM 이 도구 시간 초과로 보고
    // 다시 불러 2호가 뜨는 일을 막는다). 첫 호출이 진행 중이든 끝났든 그 결과(같은 팀장)를 돌려주고, 실패로 끝났으면 다시 부를 수 있다.
    // 부른 이에게 턴이 없으면 진행 중인 호출만 묶는다. 꺼진 프로젝트·앱 팀장 추가는 지금 그대로다.
    if (assignedBy && (assignedBy.kind === "conductor" || assignedBy.kind === "root") && this.store.worktreeModeOn(projectId)) {
      const name = normalizeSpace(input.name);
      const turn = this.runtimes.get(assignedBy.id)?.turn ?? null;
      const table: Map<string, Promise<AddMemberResult>> = turn ? (turn.added ??= new Map<string, Promise<AddMemberResult>>()) : this.addsInFlight;
      const key = turn ? name : `${projectId}\0${assignedBy.id}\0${name}`;
      const earlier = table.get(key);
      if (earlier) return earlier.then(result => ({ member: this.store.getMember(result.member.id) ?? result.member, assigned: null, repeated: true, ...(result.worktree ? { worktree: result.worktree } : {}), ...(result.worktreeOff ? { worktreeOff: result.worktreeOff } : {}) }));
      const run = this.addMemberOnce(projectId, input, assignedBy);
      table.set(key, run);
      run.then(() => { if (!turn) table.delete(key); }, () => { if (table.get(key) === run) table.delete(key); });
      return run;
    }
    return this.addMemberOnce(projectId, input, assignedBy);
  }

  private async addMemberOnce(projectId: string, input: NewMemberInput, assignedBy?: Member): Promise<AddMemberResult> {
    // 0.2.9: CLI 를 정하지 않으면 띄우는 쪽(총괄)의 CLI 를, 화면에서 만들면 이 프로젝트 총괄의 CLI 를 따른다.
    // 예전에는 늘 claude 였다: Codex 만 쓰는 사람의 총괄이 띄운 팀장이 Claude 로 떠 로그인에서 멈췄다.
    let cli = input.cli ?? assignedBy?.cli ?? this.store.chiefCli(projectId);
    // CLI 없이 모델만 정했고 그 모델이 다른 CLI 의 것이면 그 CLI 로 띄운다(Codex 총괄에게 "Sonnet 으로 띄워"라고 한 경우. 예전 기본값 claude 에서는 됐다).
    if (!input.cli && input.modelOverride != null && !this.models.listed(cli, input.modelOverride)) {
      const model = input.modelOverride;
      const elsewhere = CLI_PROVIDERS.filter(other => other !== cli && this.models.listed(other, model));
      const paired: CliProvider | null = cli === "codex" ? "claude" : cli === "claude" ? "codex" : null;
      if (paired) {
        // Claude↔Codex 사이는 예전 그대로다(그쪽 목록에 있으면 그쪽).
        if (elsewhere.includes(paired)) cli = paired;
        // Gemini 로는 이름이 Gemini 계열(gemini-…)일 때만 보낸다. Antigravity CLI 의 목록에는 Claude·GPT 계열 모델(claude-opus-…, gpt-oss-…)도
        // 있다: 그런 이름이 agy 목록에만 있다고 Gemini 로 띄우면, Claude·Codex 총괄이 예전에는 '목록에 없는 모델'로 거절받던 이름으로
        // 다른 계정·한도·권한 방식의 팀장이 뜬다. 그 모델을 agy 로 쓰려면 총괄이 cli: "gemini" 를 명시한다.
        else if (GEMINI_FAMILY_MODEL.test(model) && elsewhere.includes("gemini")) cli = "gemini";
      } else if (elsewhere.length === 1) {
        // Gemini 총괄이 다른 CLI 의 모델 이름을 줬다: 그 이름이 한 CLI 에만 있을 때만 그 CLI 로 정한다(둘 다에 있으면 정하지 못해 거절).
        cli = elsewhere[0]!;
      }
    }
    this.models.requireModel(cli, input.modelOverride);
    const project = this.store.requireProject(projectId);
    if (!project.runnerEnabled) throw new ApiError(409, "이 프로젝트는 실행이 꺼져 있습니다", "runner_disabled");
    const name = input.name.trim();
    if (!name) throw new ApiError(400, "이름이 필요합니다", "name_required");
    // 0.3.1(T06): 이을 비서 요청은 띄우기 전에 확인한다(끝난 요청·PM 이 아닌 이면 띄우지 않고 거절).
    if (input.firstInstruction && input.requestId) checkAssignRequest(this.store, assignedBy, input.requestId, input.firstInstruction);
    // 0.3.5: 첫 지시가 맡을 항목도 띄우기 전에 푼다(대표 글에 없는 인용이면 띄우지 않고 거절). 넣을 때 같은 거래에서 다시 푼다.
    const plan = () => input.firstInstruction ? planItems(this.store, assignedBy, input.items, input.requestId) : null;
    const planned = plan();
    if (input.firstInstruction) heldWork(this.store, assignedBy, { requestId: input.requestId, task: input.firstInstruction, plan: planned });
    const source = input.userQuote?.trim() ? this.findQuoteSource(projectId, input.userQuote) : null;
    const quote = input.userQuote?.trim() ? { text: input.userQuote, verified: source !== null, source } : null;
    const kind = input.kind ?? "worker";
    let requestIds: string[] = [], itemNotes: string[] = [];
    const handle = input.handle ?? this.deriveHandle(projectId, name);
    const cwd = input.cwd ? this.resolveCwd(project, input.cwd) : undefined;
    // 0.4.0: worker 는 생략하면 자기 작업본(own)이다. 안 되는 프로젝트이거나 다른 cwd 를 정했거나 만들지 못하면 프로젝트 폴더에서 함께 일하고 까닭을 답에 싣는다.
    const wants = kind === "worker" && input.workspace !== "shared" && this.worktrees.writesAllowed();
    if (wants && !this.store.worktreeModeOn(projectId)) await this.worktrees.refreshEligibility(projectId);
    const on = this.store.worktreeModeOn(projectId);
    if (on && kind === "worker" && cwd && isInsidePath(realOrSelfPath(cwd), realOrSelfPath(join(project.cwd, ".worktrees")))) throw new ApiError(400, ERROR_CODES.worktree_cwd_conflict.ko, "worktree_cwd_conflict");
    const elsewhere = !!cwd && realOrSelfPath(cwd) !== realOrSelfPath(project.cwd), own = wants && on && !elsewhere;
    const offCode = this.store.requireProject(projectId).worktreesOff?.code;
    let off = wants && !on && offCode ? offReason(null, offCode) : wants && on && elsewhere ? offReason(null, "worktree_cwd_conflict") : null;
    const spawn = (spawnCwd: string | undefined, created?: CreatedWorktree) => this.store.transaction(() => {
      // 검토 뒤(flows-3): 작업본을 만드는 동안(잠금 대기·git worktree add·준비, 수십 초) 대표가 그 요청을 취소했을 수 있다. 명부에 올리기 전에 같은 거래에서 다시 본다
      // (닫혔으면 request_closed 로 던져 거래를 되돌리고, 작업본이면 아래에서 만든 것을 되돌린다). 그러지 않으면 새 팀장이 취소된 요청의 첫 지시로 일하고 아무도 멈추지 않는다.
      if (input.firstInstruction && input.requestId) checkAssignRequest(this.store, assignedBy, input.requestId, input.firstInstruction);
      // 0.5.1: 대표가 미룬 일이면 띄우지 않고 던진다.
      const given = plan(), held = input.firstInstruction ? heldWork(this.store, assignedBy, { requestId: input.requestId, task: input.firstInstruction, plan: given }) : null, itemPlan = held?.cleanup.length ? null : given;
      let work: ReturnType<typeof itemsForInstruction> = { items: [], text: "" };
      const spawned = this.store.withDeliveryIntents(() => this.beginSpawn(project, {
        kind,
        handle,
        name,
        role: input.role ?? "",
        cli,
        modelOverride: input.modelOverride,
        cwd: spawnCwd,
      }), ({ member }) => {
        if (!input.firstInstruction) return [];
        work = itemsForInstruction(this.store, assignedBy, itemPlan, quote?.source);
        return [{ projectId, memberId: member.id, kind: "instruction", text: formatInstruction(member.name, input.firstInstruction, quote) + work.text + (held?.line ?? "") }];
      });
      if (created) this.store.createWorktree({ id: created.id, projectId, memberId: spawned.value.member.id, memberName: spawned.value.member.name, handle: spawned.value.member.handle,
        dir: created.dir, path: created.path, branch: created.branch, baseRef: created.baseRef, baseSha: created.baseSha, state: "active", setup: created.setup, lastActiveAt: Date.now() });
      if (assignedBy) for (const delivery of spawned.deliveries) this.store.noteDelegation(assignedBy.id, delivery, false);
      // 0.3.1(T06): 비서 모드의 PM 이 띄우며 준 첫 지시도 비서 요청에 잇는다(같은 거래, team_assign 과 같다). 모드가 꺼졌으면 아무것도 하지 않는다.
      if (assignedBy && spawned.deliveries[0]) requestIds = linkAssignment(this.store, assignedBy, spawned.deliveries[0], input.requestId ?? null, held?.cleanup);
      if (spawned.deliveries[0]) {
        assignItems(this.store, work.items, spawned.deliveries[0]);
        itemNotes = assignItemNotes(this.store, assignedBy, itemPlan, work.items, requestIds);
      }
      return spawned;
    });
    let worktree: CreatedWorktree | undefined;
    let spawned: ReturnType<typeof spawn>;
    if (own) {
      // 잠금(대기 20초) 안에서 만들고 명부·기록을 한 트랜잭션에 적는다. 트랜잭션이 던지면 방금 만든 것을 되돌린다.
      // 잠금은 ready 를 기다리기 전에 푼다(startManaged 의 ensureReady 가 같은 잠금을 잡는다).
      // 0.4.0: 폴더를 만들지 못한 것은 오류로 끝내지 않는다(공용으로 비킨다). 명부에 올리다 난 오류는 그대로 던진다.
      let listing = false, made: ReturnType<typeof spawn> | null = null;
      try {
        made = await this.worktrees.withLock(projectId, LOCK_WAIT.tool, async () => {
          const created = await this.worktrees.create(project, { id: newWorktreeId(), handle });
          listing = true;
          try { const result = spawn(created.path, created); worktree = created; return result; }
          catch (error) { await this.worktrees.rollbackCreate(project, created); throw error; }
        });
      } catch (error) {
        if (listing) throw error;
        off = offReason(error);
        console.warn(`[worktree] ${projectId}: ${handle} 에게 작업본을 주지 못해 프로젝트 폴더에서 띄웁니다 (${(error as Error).message})`);
      }
      spawned = made ?? spawn(cwd);
      if (made) this.worktrees.noteFirst(project);
    } else spawned = spawn(cwd);
    const { value: { member, ready }, deliveries } = spawned;
    if (off) this.store.appendActivity(member.id, "system", textRef("worktree.shared_fallback", { reason: off }));
    if (input.parallel) this.runtime(member.id).wantParallel = true;
    await ready;
    await this.pump(member.id);
    const assigned = deliveries[0] ? { delivery: this.store.requireDelivery(deliveries[0].id), position: 0,
      verified: quote?.verified ?? null, needsContext: quote ? quoteNeedsContext(quote) : false, ...(requestIds.length ? { requestIds } : {}), ...(itemNotes.length ? { itemNotes } : {}) } : null;
    this.checkAwakeLimit(projectId);
    return { member: this.store.requireMember(member.id), assigned, ...(worktree ? { worktree } : {}), ...(off ? { worktreeOff: off } : {}) };
  }

  /** 명부에 올리고 세션을 띄우기 시작한다. 끝나기 전에는 pump 가 건너뛰고, 끝나면 다시 민다. */
  private beginSpawn(project: Project, input: { kind: MemberKind; handle: string; name: string; role: string; cwd?: string; cli?: CliProvider; modelOverride?: string | null; effortOverride?: string | null }, retainOnFailure = false): { member: Member; ready: Promise<void> } {
    this.requireActive(this.store.requireProject(project.id));
    const { effortOverride, ...create } = input;
    const created = this.store.createMember({ projectId: project.id, ...create, origin: "runner", status: "idle" });
    // 0.3.1(C8): 비서 모드 설정의 effort(만들 때 함께 적어 첫 띄우기부터 쓴다).
    const member = effortOverride ? this.store.patchMember(created.id, { effortOverride }) : created;
    if (!project.runnerEnabled) return { member, ready: Promise.resolve() };
    // 0.4.0: 모든 프로젝트가 비서와 일하는 서버에서는 뜨지 못한 비서도 명부에 남긴다(대표의 글이 갈 곳이 늘 있다).
    if (input.kind === "secretary" && this.secretaryGate.on) retainOnFailure = true;
    const rt = this.runtime(member.id);
    const intent = this.prepareLifecycle(member, "start");
    // No external start can observe a source transaction that may still roll back.
    const ready = new Promise<void>((resolve, reject) => {
      this.store.afterCommit(() => {
        void (async () => {
          this.openRunner(member);
          const sent = this.desiredConfig(member);
          const started = await this.startManaged(member, project, false, intent);
          this.applyStarted(member.id, started, sent);
        })().then(resolve, e => {
          // 정리 중의 오류가 reject 를 건너뛰면 rt.starting 이 영영 남아 이 직원의 전달이 멈춘다.
          try {
            const journal = this.store.getLifecycleJournal(intent.operationId);
            if (journal?.phase === "prepared") this.finishLifecycle(journal, "refused", (e as Error).message.slice(0, 500));
            if (e instanceof SecretaryNeedsAi) {
              this.holdForSecretary(project.id, this.store.listPending(member.id));
              this.judged(member.id, "retry_wait");
            } else if (retainOnFailure) {
              this.store.patchMember(member.id, { status: "offline", lastError: (e as Error).message });
              for (const d of this.store.listPending(member.id)) this.hold(d, "backend_down");
              // E3: 펌프 밖에서 보류했다. 그 까닭을 판정으로 남긴다.
              this.judged(member.id, "runner_off");
            } else if (this.backendOf(member) !== "core" || (e instanceof CoreError && !e.uncertain && !["starting_unknown", "conflict", "unknown"].includes(e.kind))) this.abandonSpawn(member.id);
          } catch (cleanup) { console.error("세션 기동 실패 정리 오류:", member.id, cleanup); }
          finally { reject(e instanceof SecretaryNeedsAi ? e : launchFailure(502, "session_start_failed", "세션을 띄우지 못했습니다", e)); }
        });
      });
    });
    rt.starting = ready.then(
      () => {
        rt.starting = null;
        void this.pump(member.id);
      },
      () => {
        rt.starting = null;
      },
    );
    return { member, ready };
  }

  /** 명부에서 빼기 전에 그 직원 앞으로 줄 선 대표의 말을 보류로 남긴다(CASCADE 로 전달 항목이 사라진다). */
  private abandonSpawn(memberId: string): void {
    for (const d of [...this.store.listRestoredHeld(memberId), ...this.store.listPending(memberId)]) {
      if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "held", HOLD_NOTES.backend_down);
    }
    const rt = this.runtimes.get(memberId);
    if (rt) this.clearRuntime(memberId, rt);
    // 0.3.0(W4): 띄우지 못해 명부에서 빼는 작업본 팀장의 작업본은 removing 을 먼저 적고 잠금 안에서 지운다(이때만 force).
    const abandoned = this.worktrees.markAbandoned(memberId);
    this.forgetMember(memberId);
    if (abandoned) void this.worktrees.finishAbandoned(abandoned).catch(e => console.warn("작업본 되돌리기 실패:", (e as Error).message));
  }

  /** 명부에서 뺀다. 그 직원의 실행 파일(규칙·MCP 설정·CLI 설정)도 지운다: MCP 설정에는 그 직원의 토큰이 들어 있다. */
  private forgetMember(memberId: string): void {
    this.blockedNotices.delete(memberId);
    this.cancelBlockedNotices(memberId);
    this.autoTrusts.delete(memberId);
    // 닫힌 팀장의 '반영 기다림' 표시는 지운다(턴 끝이 다시 오지 않는다).
    this.worktrees.clearMergeWaiting(memberId);
    this.store.setRestartWake(memberId, null);
    this.noteNetworkRetry(null, false, memberId);
    this.store.removeMember(memberId);
    // D4-12: 장애·한도 복구 상태에 지운 팀장이 남지 않게 한다.
    this.apiRecovery?.forget();
    this.store.afterCommit(() => {
      // 0.3.0: git-guard.json 은 작업본을 켠 프로젝트 세션의 막기 설정이다(없으면 아무 일도 없다).
      for (const suffix of ["rules.md", "mcp.json", "settings.json", "git-guard.json"]) {
        try { unlinkSync(join(this.config.home, "run", `${memberId}.${suffix}`)); } catch { /* 만든 적이 없거나 이미 없다 */ }
      }
      // Gemini 팀장의 실행 폴더(규칙·MCP 설정, 실행기가 그 옆에 만든 주입 폴더). 여기에도 토큰이 있다.
      this.removeGeminiRunDir(memberId);
      this.interject.clear(memberId);
    });
  }

  /** 그 팀장의 Gemini 실행 폴더(<home>/run/<id>.gemini)를 폴더째 지운다. 만든 적이 없으면 아무 일도 없다. */
  private removeGeminiRunDir(memberId: string): void {
    try { rmSync(geminiRunDir(this.config.home, memberId), { recursive: true, force: true }); } catch { /* 만든 적이 없거나 이미 없다 */ }
  }

  private usageLedger: UsageLedger | null = null;
  /**
   * 0.2.7(D4-9): 서버가 새로 띄운 세션을 사용량 장부에 '0 에서 시작'으로 적는다. 처음 보는 세션의 누적값은 기준값으로만 삼으므로(usage.ts),
   * 적지 않으면 새 세션의 첫 몫이 빠진다. 장부가 없거나 실패해도 띄우기는 그대로다.
   */
  private registerUsageSession(member: Member, sessionId: string): void {
    try {
      // 장부의 칸은 그 CLI 의 것이다. Gemini 세션을 Claude 장부에 적지 않는다(타입 밖의 옛 값만 지금까지처럼 claude).
      const provider: CliProvider = member.cli === "codex" ? "codex" : member.cli === "gemini" ? "gemini" : "claude";
      (this.usageLedger ??= new UsageLedger(this.store.db)).registerFreshSession(provider, sessionId, { id: member.id, projectId: member.projectId, name: member.name, kind: member.kind });
    } catch (e) { console.warn("사용량 세션 기록 실패:", (e as Error).message); }
  }

  /**
   * sent 는 start 에 실제로 넘긴 설정이다. 띄우는 동안 바뀐 값을 적으면 옛 값으로 돌면서 맞춘 것으로 기록된다.
   * resumedFrom: Gemini(Antigravity CLI)를 이어 띄울 때(`--conversation`) 넘긴 대화 id. 새 세션으로 띄웠으면 주지 않는다.
   */
  private applyStarted(memberId: string, started: { sessionId: string | null; paneId: string | null; rejoined?: boolean; applied?: AppliedConfig }, sent?: AppliedConfig, resumedFrom: string | null = null): void {
    sent &&= started.applied ?? sent;
    const runner = this.runnerOf(this.store.requireMember(memberId));
    const currentError = runner instanceof CoreRunner ? runner.observationState(memberId)?.lastError : null;
    const stored = this.store.requireMember(memberId);
    // real-cli-2 P7: 감독이 같은 터미널에 다시 붙은 것(rejoined)은 입력칸에 남은 압축 글이 없어진 근거가 아니다(쉬는 중 알림과 같은 판단, keepsDraftNote).
    // 새로 띄운 CLI(rejoined 아님)에는 그 글이 없으니 지운다.
    const draftNote = !!started.rejoined && this.keepsDraftNote(stored, runner instanceof CoreRunner && runner.observationState(memberId)?.state === "working");
    this.store.patchMember(memberId, { sessionId: started.sessionId, paneId: started.paneId, ...(!currentError && !(started.rejoined && stored.fenceCode === "control_unknown") && !this.keepsUsageNote(stored) && !draftNote ? { lastError: null } : {}) });
    // D4-9: 새로 띄운 세션(이어 연 것·이미 떠 있던 칸에 붙은 것이 아니다)의 사용량은 0 부터 센다.
    if (!started.rejoined && started.sessionId && started.sessionId !== stored.sessionId) this.registerUsageSession(stored, started.sessionId);
    if (!started.rejoined) this.runtime(memberId).launchedAt = Date.now();
    // Gemini(Antigravity CLI)를 그 대화로 이어 띄웠다(--conversation). agy 는 그 대화를 열지 못해도 오류 없이 새 대화를 연다: 뒤에 온 session
    // 사건의 id 가 이것과 다르면 그런 것이다(onGeminiConversationReplaced). 띄운 결과에 이미 다른 id 가 실려 왔으면 부른 쪽이 다룬다(geminiResumeLostAtLaunch).
    if (!started.rejoined) this.runtime(memberId).resumedConversation = stored.cli === "gemini" && resumedFrom && started.sessionId === resumedFrom ? { sessionId: resumedFrom, runIds: [] } : null;
    // 이미 떠 있던 칸에 붙었으면 이번 인자가 들어간 것이 아니다.
    const interjectCode = this.runtime(memberId).interjectLaunch;
    const address = this.runtime(memberId).addressLaunch, ownerMemory = this.runtime(memberId).memoryLaunch;
    this.runtime(memberId).interjectLaunch = this.runtime(memberId).addressLaunch = this.runtime(memberId).memoryLaunch = null;
    if (!started.rejoined && sent) {
      const before = this.store.getAppliedConfig(memberId);
      this.store.setAppliedConfig(memberId, { ...sent, ...(interjectCode ? { interject: interjectCode } : {}), ...(address ? { ownerAddress: address } : {}), ...(ownerMemory ? { ownerMemory } : {}) });
      this.notePeersRefused(stored, before, sent);
      if (started.sessionId && started.sessionId !== stored.sessionId) dropMemoryNotice(this.store, memberId);
      // 0.4.0: 띄우는 사이에 이름이나 기억이 바뀌었으면 지침에는 앞 것이 들어갔다.
      noteStaleOwnerAddress(this.store, stored);
      noteStaleOwnerMemory(this.store, stored);
      this.runtime(memberId).configGaveUp = null;
      this.runtime(memberId).roleSwitchRetries = 0;
      this.store.clearDeferredMemberConfig(memberId);
    }
    // 재실측 문제 14: 새로 띄운 Gemini 비서면 준비 턴 차례를 세운다(기다리는 깨우는 글이 없을 때만).
    if (!started.rejoined && stored.kind === "secretary") this.secretaryTurns.noteSecretaryLaunch(memberId);
  }

  private resolveCwd(project: Project, raw: string): string {
    const path = isAbsolute(raw) ? raw : resolve(project.cwd, raw);
    let isDir = false;
    try {
      isDir = statSync(path).isDirectory();
    } catch {
      // 없는 경로는 아래에서 같은 오류로 처리한다.
    }
    if (!isDir) throw new ApiError(400, `폴더가 없습니다: ${path}`, "folder_missing");
    return path;
  }

  private deriveHandle(projectId: string, name: string): string {
    const ascii = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z]+/, "").replace(/-+$/, "").slice(0, 32);
    if (ascii && !RESERVED_HANDLES.has(ascii) && !this.store.getMemberByHandle(projectId, ascii)) return ascii;
    for (let n = 1; ; n++) {
      const handle = `w${n}`;
      if (!this.store.getMemberByHandle(projectId, handle)) return handle;
    }
  }

  /** team_compact·화면 압축. 실행 중이어도 안전 조건을 우회하지 않고 예약한다. */
  async compactMember(memberId: string, focus?: string): Promise<Member> {
    const member = this.store.requireMember(memberId);
    if (member.origin === "manual") throw new ApiError(400, "직접 띄운 세션은 압축할 수 없습니다", "manual_session_unsupported");
    const project = this.store.requireProject(member.projectId);
    this.requireActive(project);
    // Gemini(Antigravity CLI)도 Codex 처럼 맨 '/compact' 를 넣고, 끝은 그 대화 기록(transcript.jsonl)의 CHECKPOINT 줄로 본다(CoreRunner.compact).
    if (!project.runnerEnabled || ["asleep", "offline"].includes(member.status)) throw new ApiError(409, "깨어 있고 실행이 켜진 팀원만 압축할 수 있습니다", "compact_not_awake");
    if (!member.sessionId) throw new ApiError(this.backendOf(member) === "core" ? 409 : 400, "아직 native 세션을 확인하지 못했습니다", "session_id_unknown");
    const normalized = (focus ? normalizeSpace(focus) : "") || this.compactFocus(member);
    if (this.backendOf(member) === "core") {
      if (!member.paneId) throw new ApiError(409, "세션 터미널이 없습니다", "session_terminal_missing");
      if (this.runnerOf(member) instanceof CoreRunner && !this.contextLog(member)) throw new ApiError(409, "압축 완료를 관찰할 native 세션 기록이 없습니다", "compact_record_missing");
      this.coreCompactFenced(member); // 손상된 영속 상태도 새 예약으로 덮지 않는다.
      const state = this.store.ensureContextState(memberId);
      if (state.compaction && ["queued", "sending", "running", "uncertain"].includes(state.compaction.phase)) return this.store.requireMember(memberId);
      const generation = this.store.memberRevisions(memberId).sessionGeneration;
      const available = await this.runnerOf(member).available();
      this.requireActive(this.store.requireProject(project.id));
      if (!available.ok) throw new ApiError(409, "실행기에 연결할 수 없습니다", "backend_unreachable");
      const current = this.store.requireMember(memberId);
      if (this.store.memberRevisions(memberId).sessionGeneration !== generation || current.sessionId !== member.sessionId || current.paneId !== member.paneId || ["asleep", "offline"].includes(current.status)) throw new ApiError(409, "압축을 예약하는 동안 세션이 변경되었습니다", "compact_session_changed");
      this.queueCoreCompact(this.store.requireMember(memberId), "manual", normalized);
    } else this.runtime(memberId).compactRequest = normalized;
    await this.pump(memberId);
    return this.store.requireMember(memberId);
  }

  private queueCoreCompact(member: Member, trigger: "manual" | "auto", focus: string): void {
    const state = this.store.ensureContextState(member.id);
    if (state.compaction && ["queued", "sending", "running", "uncertain"].includes(state.compaction.phase)) return;
    this.store.saveContextState({ ...state, baseline: { ...state.baseline, focus,
      ...(trigger === "auto" ? { autoTurn: state.measurement?.turn } : {}) },
      compaction: { id: randomUUID(), trigger, phase: "queued", reason: member.status === "working" ? "working" : member.status === "blocked" ? "blocked" : null,
        requestedAt: new Date().toISOString(), startedAt: null, finishedAt: null } });
    this.runtime(member.id).compactRequest = focus;
    this.runtime(member.id).compactBusySince = null;
  }

  /**
   * 그 세션의 CLI 기록(JSONL). root 는 그 기록이 들어 있어야 하는 폴더다(Claude <home>/projects, Codex <home>/sessions, Gemini <home>/brain).
   * Gemini(Antigravity CLI)는 대화마다 <gemini 홈>/brain/<대화 id>/.system_generated/logs/transcript.jsonl 이다(조사 parity/compact). 압축 경계·
   * 쉬는 동안 스스로 한 압축의 근거로만 쓰고, 이어 열기 대조(보관)에는 쓰지 않는다(그쪽은 대화 파일이 있는지만 본다). 파일이 없으면 null.
   */
  private contextLog(member: Member): { path: string; home: string; root: string } | null {
    if (!member.sessionId) return null;
    if (member.cli === "gemini") {
      const home = this.config.geminiHome ?? defaultGeminiHome();
      const path = geminiTranscriptPath(home, member.sessionId), root = geminiTranscriptRoot(home);
      return path && existsSync(path) ? { path, home, root } : null;
    }
    if (!this.providerHomes) return null;
    const home = member.cli === "codex" ? this.providerHomes.codexHome : this.providerHomes.claudeHome;
    if (member.cli !== "codex") {
      const path = findSessionFile(home, member.cwd, member.sessionId);
      return path ? { path, home, root: join(home, "projects") } : null;
    }
    const root = join(home, "sessions");
    // 턴이 끝날 때마다 부른다. 찾은 경로는 기억하고, 못 찾았을 때만 다시 훑는다.
    const known = this.codexLogs.get(member.id);
    if (known && known.sessionId === member.sessionId && known.cwd === member.cwd && existsSync(known.path)) return { path: known.path, home, root };
    try {
      const matching = (pattern: string) => [...new Bun.Glob(pattern).scanSync({ cwd: root, absolute: true, onlyFiles: true, followSymlinks: false })].filter(path => {
        const meta = parseCodexSessionMeta(readJsonlRange(root, path, null, { maxBytes: 1024 * 1024 }).records[0]?.value);
        return meta?.sessionId === member.sessionId && meta.cwd === member.cwd;
      });
      // Codex 는 기록 이름 끝에 세션 ID 를 붙인다. 그 이름부터 본다: 전체 rollout(수백 개)의 앞 1MB 를 다 읽으면 0.5초씩 멈춘다.
      let paths = matching(`**/rollout-*-${member.sessionId}.jsonl`);
      if (!paths.length) paths = matching("**/rollout-*.jsonl");
      if (paths.length !== 1) return null;
      this.codexLogs.set(member.id, { sessionId: member.sessionId, cwd: member.cwd, path: paths[0]! });
      return { path: paths[0]!, home, root };
    } catch { return null; }
  }
  private readonly codexLogs = new Map<string, { sessionId: string; cwd: string; path: string }>();

  private invalidateCoreMeasurement(member: Member): void {
    if (this.backendOf(member) !== "core") return;
    const state = this.store.getContextState(member.id);
    if (state?.measurement?.fresh) this.store.saveContextState({ ...state, measurement: { ...state.measurement, fresh: false } });
  }

  private deferCoreCompact(member: Member, reason: "manual_control" | "working" | "blocked" | "backend_down"): void {
    if (this.backendOf(member) !== "core") return;
    const state = this.store.getContextState(member.id);
    if (state?.compaction?.phase === "queued" && state.compaction.reason !== reason) this.store.saveContextState({ ...state, compaction: { ...state.compaction, reason } });
  }

  private interruptCoreCompaction(member: Member): void {
    if (this.backendOf(member) !== "core") return;
    const state = this.store.getContextState(member.id);
    if (!state?.compaction || ["succeeded", "failed"].includes(state.compaction.phase)) return;
    const saved = state.baseline?.coreCompact as CoreCompactState | undefined;
    this.store.saveContextState({ ...state, measurement: state.measurement ? { ...state.measurement, fresh: false } : null,
      baseline: { ...state.baseline, ...(saved?.id === state.compaction.id ? { coreCompact: { ...saved, phase: "failed" } } : {}) },
      compaction: { ...state.compaction, phase: "failed", reason: "interrupted", finishedAt: new Date().toISOString() } });
    this.runtime(member.id).compactRequest = null;
    this.runtime(member.id).skipCompact = true;
  }

  /**
   * 미확정 압축(sending·running·uncertain)은 그 명령을 받은 터미널에 묶여 있다. 실행기는 같은 터미널에 다시 붙을 때만 그 압축을
   * 이어 확인하므로(CoreRunner.restore), 터미널이 사라졌으면(Mac 재시작, 터미널 종료 뒤 새로 열림) 아무도 결과를 확정하지 못하고
   * 자동 입력이 끝없이 막힌다. 2026-11-12 실측: 재시작 뒤 14시간 동안 한 팀장이 지시를 하나도 받지 못했다.
   * 그 터미널이 없으면 거기서 돌던 압축도 없다: '중단'으로 닫고 대기열을 이어 간다.
   * - gone: 사라진 것이 확정된 터미널(releaseGoneTerminal 이 넘긴다). 그 터미널이 받은 압축은 띄우기·끝내기 결과와 무관하게 닫는다.
   * - gone 없이(전달 직전의 확인): 묶인 터미널이 지금 터미널과 다를 때 닫는다. 띄우기·끝내기 결과를 모르는 동안은 닫지 않는다.
   * - 묶인 터미널이 적히지 않은 미확정 압축: 실행기는 명령을 넣기 전에 기준선(받을 터미널)부터 저장하므로, 기준선이 없으면 넣은 적이 없다.
   *   예전 서버가 '넣기 전의 시간 초과'를 불확실로 적어 남긴 것이다(지금은 beginCompact 가 다시 예약한다). 어떤 조작으로도 풀리지 않았고,
   *   그 팀장을 다시 여는 것까지 실패시켰다. 터미널과 무관하게 닫는다.
   */
  private releaseOrphanCompact(memberId: string, gone: string | null = null): void {
    const member = this.store.getMember(memberId);
    if (!member || this.backendOf(member) !== "core") return;
    const state = this.store.getContextState(member.id);
    const compact = state?.compaction;
    if (!state || !compact || !["sending", "running", "uncertain"].includes(compact.phase)) return;
    const saved = state.baseline?.coreCompact as CoreCompactState | undefined;
    const own = saved?.id === compact.id ? saved : null;
    const bound = own?.baseline.terminalId ?? null;
    // 기준선 없는 압축을 넣은 적이 없다고 볼 수 있는 것은 넣기 전에 기준선부터 저장하는 실행기(CoreRunner)뿐이다.
    // 지금 넣는 중인 압축(기준선 저장 직전)은 건드리지 않는다. 그때의 단계는 queued 라 여기 오지 않지만, 넣는 중의 턴 표시도 함께 본다.
    if (!own && (!(this.runners.get("core") instanceof CoreRunner) || this.runtime(member.id).turn?.kind === "compact")) return;
    if (own && !(gone !== null && bound === gone) && (this.pendingLifecycle(member.id) || !bound || bound === member.paneId)) return;
    this.store.saveContextState({ ...state, measurement: state.measurement ? { ...state.measurement, fresh: false } : null,
      baseline: { ...state.baseline, ...(own ? { coreCompact: { ...own, phase: "failed" } } : {}) },
      compaction: { ...compact, phase: "failed", reason: "interrupted", finishedAt: new Date().toISOString() } });
    const rt = this.runtime(member.id);
    rt.compactRequest = null;
    rt.skipCompact = true; // 밀린 일이 먼저다. 압축은 다음 측정에서 다시 판단한다.
    this.store.appendActivity(member.id, "system", textRef(own ? "activity.orphan_compact_own" : "activity.orphan_compact_left"), `${compact.id}:orphan_compact`);
  }

  private coreCompactFenced(member: Member): boolean {
    if (this.backendOf(member) !== "core") return false;
    this.releaseOrphanCompact(member.id);
    const compact = this.store.getContextState(member.id)?.compaction;
    if (compact && !["queued", "sending", "running", "uncertain", "succeeded", "failed"].includes(compact.phase)) throw new ApiError(409, "압축 상태를 읽을 수 없어 자동 입력을 보류합니다", "compact_state_unreadable");
    return !!compact && ["sending", "running", "uncertain"].includes(compact.phase);
  }

  /** 실패/불확실도 Runner가 저장한 결과만 반영한다. idle이나 ACK는 완료 근거가 아니다. */
  private reconcileCoreCompact(member: Member): void {
    if (this.backendOf(member) !== "core") return;
    const state = this.store.getContextState(member.id);
    const rt = this.runtime(member.id);
    if (state?.compaction?.phase === "queued") rt.compactRequest ??= (state.baseline?.focus as string | undefined) ?? this.compactFocus(member);
    if (state?.compaction?.phase === "failed" && rt.turn?.kind === "compact") {
      // real-cli-3 곁 문제: Claude 가 압축할 것이 없다고 끝낸 압축(실행기가 활동에 짧은 한 줄을 남겼다)은 '압축 실패' 줄 없이 조용히 끝낸다.
      const saved = state.baseline?.coreCompact as CoreCompactState | undefined;
      if (state.compaction.reason === "nothing_to_compact" || saved?.id === state.compaction.id && saved.reason === "nothing_to_compact") this.endCompact(member.id, rt, null, true);
      else this.endCompact(member.id, rt, textRef("why.compact_ended"));
    }
  }

  /**
   * 압축 명령의 초점 글. 중요한 것부터: 지금 일 → 다음 일 → 대기 질문 → 대기열 앞부분 → 일 항목. Claude 의 압축 명령은 400자로 잘리므로
   * (claudeCompactCommand, real-cli-2 P6) 뒤쪽(일 항목·대기열)이 먼저 잘린다. 지금 일·다음 일(각 500자까지 받는다)이 길어도 대기 질문까지
   * 400자 안에 남게 지금 일 160자, 다음 일 100자, 질문 제목 60자로 자른다.
   */
  private compactFocus(member: Member): string {
    // 검토 지적 4: 자르는 자리는 모두 코드 포인트 경계(clipUtf16) — 이모지 같은 두 단위 글자를 반으로 가르지 않는다.
    const clip = (text: string | null | undefined, max: number) => { const one = normalizeSpace(text ?? ""); return one.length > max ? `${clipUtf16(one, max - 1)}…` : one; };
    const questions = this.store.listOpenDecisionsByMember(member.id).map((d) => clip(d.title, 60));
    const queue = this.store.listPending(member.id).slice(0, 3).map((d) => clipUtf16(normalizeSpace(d.text), 80));
    const board =
      member.kind === "worker"
        ? ""
        : this.store
            .listWork(member.projectId)
            .filter((w) => w.sec !== "done")
            .slice(0, 12)
            .map((w) => `${w.id} ${w.sec} ${clipUtf16(normalizeSpace(w.title), 40)}`)
            .join(", ");
    const parts = [clip(member.now, 160), clip(member.next, 100), questions.length ? `대기 질문: ${questions.join(", ")}` : "", queue.length ? `대기열 앞부분: ${queue.join(" / ")}` : "", board ? `일 항목: ${board}` : ""].filter(Boolean);
    return `이어갈 일: ${parts.join(" · ") || "대표의 말과 결정, 지금까지 한 일을 빠짐없이 남긴다"}`;
  }

  /**
   * 일하는 중·열린 결재·깨우는 입력이나 미수신 답이 있으면 거부(force 로만). 깨우지 않는 소식은 보존한다. sessionId 는 유지한다.
   * recovering 은 이미 시작한 종료를 마저 확인하는 내부 복구다. 그 사이 쌓인 결재·대기열로는 거부하지 않는다.
   */
  async sleepMember(memberId: string, opts: { force?: boolean; holdAs?: "archived"; recovering?: boolean } = {}): Promise<Member> {
    const member = this.store.requireMember(memberId);
    if (member.status === "asleep" && !this.pendingLifecycle(memberId)) return member;
    if (member.origin === "manual") throw new ApiError(400, "직접 띄운 세션은 잠재울 수 없습니다", "manual_session_unsupported");
    const project = this.store.requireProject(member.projectId);
    if (!opts.holdAs) this.requireActive(project);
    const rt = this.runtime(memberId);
    const pending = this.store.listPending(memberId);
    // 0.5.0: 띄운 뒤 한 턴도 돌지 못한 세션(로그인하지 않음 등)은 끊을 일이 없다. 기다리는 글은 남겨 두고 재운다(깨우면 들어간다).
    const neverStarted = member.status === "blocked" && member.blockedCode === "start_not_ready" && !rt.turn;
    if (!opts.force) {
      if (this.store.inputState(memberId).lease) throw new ApiError(409, "직접 조작권이 남아 있어 잠재울 수 없습니다. 조작을 끝내고 조작권을 놓아 주세요", "sleep_terminal_lease");
      if (this.deliveryRecovery.fenced(memberId)) throw new ApiError(409, "전달 결과가 확인되지 않은 입력이 있어 잠재울 수 없습니다. 전달 확인을 먼저 끝내세요", "sleep_delivery_unknown");
      if (this.coreCompactFenced(member)) throw new ApiError(409, "문맥 압축을 처리하고 있어 잠재울 수 없습니다. 압축 결과를 확인해 주세요", "sleep_compacting");
      // 백그라운드 프로그램만 남은 팀장은 쉬는 중으로 보여 '일하는 중'이 맞지 않는다. 코드는 그대로(출시된 앱의 '그래도 잠재우기'), 까닭을 reason 으로 싣는다.
      if (this.isBusy(member) && this.lingering(member) !== null || this.codexIdleLingering(member) !== null) throw new ApiError(409, ERROR_CODES.sleep_background_program.ko, "member_working", "sleep_background_program");
      if (this.claudeLingering(member)) throw new ApiError(409, ERROR_CODES.sleep_background_task.ko, "member_working", "sleep_background_task");
      if (this.isBusy(member)) throw new ApiError(409, `${josa(member.name, "은")} 일하는 중입니다`, "member_working");
      // 미확정 종료가 열려 있는 동안 전달 펌프는 멈춘다. 그 사이 온 입력으로 복구까지 거부하면 서로 영영 물린다.
      if (!opts.recovering) {
        if (this.store.listOpenDecisionsByMember(memberId).length > 0) throw new ApiError(409, `${member.name}에게 열린 결재가 있습니다`, "member_open_decision");
        if (!neverStarted && (pending.some(d => d.wake) || this.store.listUnreceivedAnswers(memberId).length > 0)) throw new ApiError(409, `${member.name}의 대기열이 남아 있습니다`, "member_queue_pending");
      }
    }
    if (rt.closing || rt.starting || rt.reopening) throw new ApiError(409, "세션을 처리하는 중입니다", "session_busy");
    // 재우기 시작한 뒤에 온 깨움을 가린다: 지금 대기열에 없던 것, 또는 앞선 미확정 종료가 시작된 뒤에 생긴 것.
    const queuedBefore = new Set(pending.map(d => d.id));
    const prior = this.pendingLifecycle(memberId);
    const priorStopAt = prior && prior.intent !== "start" ? prior.createdAt : null;
    let rewake = false;
    rt.closing = true;
    try {
      if (opts.holdAs === "archived") {
        await this.verifyArchiveSession(member);
        await this.runnerOf(member).checkStop?.(this.runnerMember(member, project), { whileWorking: neverStarted });
      }
      // 넘겨받은 명부(origin adopted)의 세션은 서버가 띄운 것이 아니다. 끊기 전에 끝낼 수 있는지부터 본다: 못 끝내면 아무것도 바꾸지 않고 이유를 돌려준다.
      if (member.origin === "adopted" && opts.force && !opts.holdAs && (this.isBusy(member) || member.status === "blocked")) {
        const runner = this.runnerOf(member);
        const target = this.runnerMember(member, project);
        await runner.checkStop?.(target, { whileWorking: true });
        // 0.2.7 배포 전 확인(P4): 멈출 턴이 없으면(쉬는 CLI) 실행기는 키를 보내지 않고 no_turn 으로 답한다. 끝낼 턴이 없을 뿐이니 그대로 이어 끝낸다.
        if (member.status !== "blocked") await runner.interrupt(target).catch((e: unknown) => { if (!(e instanceof CoreError && e.kind === "no_turn")) throw e; });
      }
      // 사용 한도로 멈춘 팀장: 그 턴은 이미 한도 오류로 끝났다. 한도 메뉴가 떠 있으면 Esc 로만 닫은 뒤, 쉬는 CLI 처럼 끝낸다(초안 확인은 그대로).
      const menuClosed = !opts.force && !opts.holdAs && this.apiRecovery.usageLimited(memberId) ? await this.usageSwitch.closeUsageMenu(member) : false;
      try { await this.stopManaged(member, opts.holdAs === "archived" ? "archive" : "sleep", neverStarted || !!opts.force && !opts.holdAs); }
      catch (e) { if (menuClosed) this.usageSwitch.restoreAfterUsageMenu(member); throw e; }
      this.endExecution(member, "interrupted", textRef("why.slept"));
      if (rt.turn) rt.turn.interrupted = true;
      rt.compactRequest = null;
      this.store.transaction(() => {
        this.interruptCoreCompaction(member);
        this.store.patchMember(memberId, { status: "asleep", ...this.subagentsDown(memberId), paneId: null });
        if (!opts.holdAs) this.store.afterCommit(() => void this.noteUnfinished(member).catch(e => console.warn(`[worktree] ${memberId}: 남은 일을 확인하지 못했습니다 (${(e as Error).message})`)));
        // 재시작으로 꺼진 팀장을 재웠다: 스스로 다시 열지 않는다. 잠든 팀장은 그대로 잔다.
        this.restartReopen.settleRestartWake(memberId, "dropped");
        for (const d of this.store.listPending(memberId)) {
          const history = this.store.listDispatchesFor(memberId, d.id);
          const unwritten = history.length ? history.every(dispatch => dispatch.transportState === "rejected") : d.attempts === 0 && d.holdReason !== "delivery_unknown";
          if (opts.holdAs && !unwritten && (d.attempts > 0 || d.status === "held" && d.holdReason !== "archived")) continue;
          // 재우는 사이 새로 온 깨움은 '잠듦'으로 묻지 않는다. 잠든 직후 온 말처럼 곧바로 다시 깨운다.
          if (!opts.holdAs && d.wake && (!queuedBefore.has(d.id) || (priorStopAt !== null && d.createdAt >= priorStopAt))) { rewake = true; continue; }
          this.hold(d, opts.holdAs ?? "asleep");
        }
        this.confirmStop(memberId);
      });
      // 터미널을 끝내면 turn_end 가 오지 않는다. 턴을 비우지 않으면 깨운 뒤 전달이 영영 막힌다.
      if (rt.compactTimer) clearTimeout(rt.compactTimer);
      rt.compactTimer = null;
      if (rt.turn) {
        rt.turn = null;
        this.releaseSlots();
      }
      // E3: 재우며 보류한 전달의 까닭을 남긴다(다시 깨우면 펌프가 새로 판정한다).
      if (!rewake && this.store.listPending(memberId).length) this.judged(memberId, opts.holdAs === "archived" ? "archived" : "asleep_hold");
      return this.store.requireMember(memberId);
    } finally {
      rt.closing = false;
      if (rewake) void this.pump(memberId);
    }
  }

  /** --resume 으로 다시 연다. 실패하면 같은 핸들로 새 세션을 띄우고 마지막 일을 첫 지시에 넣는다. items(0.3.5): 첫 지시가 맡을 항목과, 그 지시를 넣은 결과를 받을 곳. */
  async resumeMember(memberId: string, firstInstruction?: string, assignedBy?: Member, requestId: string | null = null, items?: { args: readonly ItemArg[] | undefined; assigned: (result: AssignResult) => void }): Promise<Member> {
    let member = this.store.requireMember(memberId);
    if (member.origin === "manual") throw new ApiError(400, "직접 띄운 세션은 다시 열 수 없습니다", "manual_session_unsupported");
    this.requireActive(this.store.requireProject(member.projectId));
    if (member.backend !== "core" && (member.sessionId || member.paneId)) throw new ApiError(409, "이전 실행기의 세션은 자동으로 다시 열지 않습니다", "legacy_session");
    // 깨우기가 성공으로 답하고 아무 일도 하지 않는 경우를 남기지 않는다.
    // 결과를 모르는 끝내기가 남아 있으면 지금 확인해 본다(터미널이 사라졌으면 여기서 닫힌다). 그래도 남으면 그 사실을 답한다.
    if (this.pendingLifecycle(memberId) && this.pendingLifecycle(memberId)!.intent !== "start") {
      await this.recoverStops();
      member = this.store.requireMember(memberId);
      const stop = this.pendingLifecycle(memberId);
      if (stop && stop.intent !== "start") throw new ApiError(409, `${member.name}의 세션을 끝내던 작업의 결과를 아직 확인하지 못했습니다. 실행 엔진이 답하면 스스로 정리합니다. 잠시 뒤 다시 깨워 주세요`, "stop_unverified");
    }
    const rt = this.runtime(memberId);
    if (rt.starting) { await rt.starting; member = this.store.requireMember(memberId); }
    // 터미널이 없는데 꺼짐·잠듦으로 적히지 않은 팀장(새 세션 띄우기가 확정 실패해 오류로 남은 경우)도 다시 연다.
    const unopened = member.origin === "runner" && member.backend === "core" && !member.paneId && !this.pendingLifecycle(memberId);
    if (member.status === "asleep" || member.status === "offline" || unopened) {
      // 가져온 프로젝트는 총괄을 시작하기 전에는 어떤 세션도 움직이지 않는다고 약속했다.
      if (!this.store.requireProject(member.projectId).runnerEnabled) throw new ApiError(409, "이 프로젝트는 실행이 꺼져 있습니다. 팀 화면에서 먼저 시작하세요", "runner_disabled");
      rt.quickExits = 0; rt.quickExitNotified = false;
      const reopened = await this.reopen(member);
      if (!reopened) {
        if (member.kind === "secretary" && this.secretaryGate.note(member.projectId)) { void this.pump(memberId); throw new SecretaryNeedsAi(); }
        const why = this.store.requireMember(memberId).lastError;
        throw new ApiError(502, `${josa(member.name, "을")} 다시 열지 못했습니다${why ? `: ${why}` : ""}`, "reopen_failed");
      }
      this.checkAwakeLimit(member.projectId);
    }
    if (firstInstruction?.trim()) {
      // 0.3.1(T06): 비서 모드의 PM 이 다시 열며 준 첫 지시도 비서 요청에 잇는다(team_assign 과 같은 길).
      const result = await this.assign(member.projectId, member.handle, { text: firstInstruction, ...(requestId ? { requestId } : {}), ...(items?.args ? { items: items.args } : {}) }, assignedBy);
      items?.assigned(result);
    } else {
      await this.pump(memberId);
    }
    return this.store.requireMember(memberId);
  }

  /**
   * 띄우자마자 끝나는 세션을 틱마다 다시 띄우면 CLI 프로세스만 계속 만들고 전달은 엉뚱한 사유로 남는다.
   * 세 번 이어지면 한동안 자동으로 깨우지 않고 이유를 한 번 알린다. 대표가 직접 깨우면 바로 다시 시도한다.
   */
  private quickExitHeld(member: Member, rt: Runtime, pending: Delivery[]): boolean {
    if (rt.quickExits < 3) return false;
    const until = rt.quickExitAt + this.timings.quickExitRetryMs;
    if (Date.now() >= until) { rt.quickExits = 2; return false; } // 한 번 더 띄워 본다. 또 끝나면 다시 멈춘다.
    for (const d of pending) this.hold(d, "offline");
    this.scheduleRetry(member.id, rt, until);
    if (member.kind === "secretary" && !rt.quickExitNotified) this.secretaryGate.keepsQuitting(member.projectId, member.lastError);
    if (!rt.quickExitNotified) {
      rt.quickExitNotified = true;
      const text = member.lastError ? textRef("chat.quick_exit_error", { name: member.name, error: lastErrorParam(member.lastError) }) : textRef("chat.quick_exit", { name: member.name });
      this.store.appendActivity(member.id, "error", text);
      this.systemMessage(member.projectId, text, member);
      this.noteMemberAlert(member, text);
      this.notifyInbox(textRef("notice.start_failed.title", { name: member.name }), text);
    }
    return true;
  }

  /** 깨우기와 전달 펌프가 함께 불러도 세션은 하나만 연다. */
  private reopen(member: Member): Promise<Member | null> {
    const rt = this.runtime(member.id);
    rt.reopening ??= this.reopenOnce(member).finally(() => {
      rt.reopening = null;
    });
    return rt.reopening;
  }

  private async reopenOnce(member: Member): Promise<Member | null> {
    member = this.folders.settle(member);
    const project = this.store.requireProject(member.projectId);
    const runner = this.openRunner(member);
    // 세션도 터미널도 없는 넘겨받은 명부(가져온 팀)는 넘겨받을 것이 없다. 서버가 새 세션을 띄운다. 실행기는 남의 터미널을 건드리지 않으려고
    // origin adopted 를 거절하므로 띄울 때만 서버 세션으로 넘기고, 명부의 origin 은 뜬 뒤에 바꾼다.
    // 세션 ID 가 남은 행은 대표의 터미널에서 살아 있을 수 있어 그대로 둔다('새 세션으로 이어가기'로 푼다).
    const launch = member.origin === "adopted" && !member.sessionId && !member.paneId ? { ...member, origin: "runner" as const } : member;
    const claimed = launch !== member;
    // 띄운 결과를 모르면 이 팀장 라벨의 터미널이 뒤늦게 나타날 수 있다. 그것은 서버가 띄운 것이라 명부도 서버 세션으로 맞춘다
    // (넘겨받은 채로 두면 재우기·닫기가 그 터미널을 끝내지 못한다).
    const claimIfUnknown = () => {
      if (claimed && this.store.getMember(member.id) && this.pendingLifecycle(member.id)?.intent === "start") this.store.patchMember(member.id, { origin: "runner" });
    };
    // 같은 세션을 이어 열었는가. 세션 기록이 없어 새 세션으로 열면 끊긴 턴의 맥락이 없다.
    let continued = !!member.sessionId;
    try {
      // core 는 터미널만 만들면 성공으로 답하므로, 없는 세션을 --resume 하면 오류 없이 CLI 가 곧바로 끝나고 끝없이 되풀이됐다.
      if (member.sessionId && runner.sessionExists?.(this.runnerMember(member, project)) === false) throw new MissingSessionError();
      const sent = this.desiredConfig(member);
      const started = await this.startManaged(launch, project, !!member.sessionId);
      if (await this.dropIfClosed(launch, project, runner, started)) return null;
      this.applyStarted(member.id, started, sent, member.sessionId);
      // Gemini: 이어 띄운 결과가 다른 대화였다(agy 가 그 대화를 열지 못했다). 세션 기록이 없어 새 세션으로 연 때(아래 catch)와 같이 다룬다.
      if (this.geminiResumeLostAtLaunch(member, member.sessionId, started)) continued = false;
      // 넘겨받은 세션도 서버가 다시 띄우면 도구와 규칙을 갖고 뜬다. 이제 서버가 띄운 세션과 같다.
      // 대표가 칸에서 그 세션을 다시 열어 거기 붙었으면(rejoined) 도구가 없는 그대로다.
      // 세션 없이 서버가 띄운 자리(claimed)는 다시 붙은 터미널도 서버가 띄운 것이다(이 팀장의 소유 라벨로만 붙는다).
      if (member.origin === "adopted" && (claimed || !started.rejoined)) {
        this.store.patchMember(member.id, { origin: "runner" });
        this.store.enqueue({ projectId: project.id, memberId: member.id, kind: "system", text: formatSystem("이제 이 세션에 iamceo 도구(post·ask·status·file·todo)가 연결되었습니다. 앞서 받은 '도구가 없다'는 안내는 취소입니다. 보고와 질문은 도구로 하세요."), wake: false });
      }
    } catch (e) {
      // 쓸 AI 가 없어 띄우지 않았다. 세션은 그대로이고 오류도 아니다.
      if (e instanceof SecretaryNeedsAi) return null;
      const message = (e as Error).message;
      // 잠깐의 시간 초과·소켓 끊김으로 멀쩡한 세션을 버리면 직원이 맥락을 잃는다. 세션이 정말 없을 때만 새로 연다.
      const missing = e instanceof MissingSessionError || isMissingSessionError(message) || runner.sessionExists?.(this.runnerMember(member, project)) === false;
      if (!missing) {
        console.warn(`${member.name} 이어 열기 실패, 세션을 그대로 두고 다시 시도합니다:`, message);
        if (this.store.getMember(member.id)) this.store.patchMember(member.id, { lastError: message });
        claimIfUnknown();
        return null;
      }
      console.warn(`${member.name}의 이전 세션이 없어 새 세션을 엽니다:`, message);
      continued = false;
      try {
        const fresh = { ...launch, sessionId: null };
        const sent = this.desiredConfig(fresh);
        const started = await this.startManaged(fresh, project, false);
        if (await this.dropIfClosed(launch, project, runner, started)) return null;
        this.applyStarted(member.id, started, sent);
        this.store.patchMember(member.id, { contextPct: null, parallel: false, ...(member.origin === "adopted" ? { origin: "runner" as const } : {}) });
        this.noteNewSession(member);
      } catch (e2) {
        // 새 세션을 띄운 결과를 모른다. 옛 세션 ID 를 그대로 두면 뒤늦게 뜬 새 터미널이 '다른 세션'으로 보여 재결합이 영영 막힌다.
        if (this.store.getMember(member.id) && member.sessionId && this.pendingLifecycle(member.id)?.intent === "start") {
          this.store.patchMember(member.id, { sessionId: null, contextPct: null, parallel: false });
          this.noteNewSession(member);
        }
        if (this.store.getMember(member.id) && !(e2 instanceof SecretaryNeedsAi)) this.store.patchMember(member.id, { lastError: (e2 as Error).message });
        claimIfUnknown();
        return null;
      }
    }
    // 재시작으로 꺼졌던 팀장이면(누가 깨웠든) 표식을 닫는다. 턴 도중에 끊긴 실행이 있었으면 이어가기 글이 여기서 줄에 선다.
    this.restartReopen.settleRestartWake(member.id, continued ? "resumed" : "dropped");
    this.settle(this.store.requireMember(member.id));
    return this.store.requireMember(member.id);
  }

  /** 띄우는 사이 직원이 닫혔다. 띄운 칸을 남기면 명부 밖에서 계속 산다. */
  private async dropIfClosed(member: Member, project: Project, runner: Runner, started: { sessionId: string | null; paneId: string | null; rejoined?: boolean }): Promise<boolean> {
    if (this.store.getMember(member.id)) return false;
    // 방금 띄운 칸은 서버 칸이다. 대표의 칸에 다시 붙은 경우(rejoined)만 넘겨받은 칸으로 다룬다.
    const origin = member.origin === "adopted" && !started.rejoined ? "runner" : member.origin;
    await this.pumpWait(member.id, "drop_closed_session", () => runner.stop(this.runnerMember({ ...member, origin, sessionId: started.sessionId, paneId: started.paneId }, project)), runner).catch((e) => console.warn("닫힌 팀원의 칸을 닫지 못했습니다:", (e as Error).message));
    return true;
  }

  /** 이전 세션 없이 새로 열었다고 알린다. 0.5.0: 비서는 그 글 대신 이어받기를 통째로 다시 받는다. */
  private noteNewSession(member: Member): void {
    if (this.secretaryCarries(member)) { this.secretaryTurns.resetSecretaryHandover(member.id); return; }
    this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: this.newSessionNote(member), wake: false });
  }
  private newSessionNote(member: Member): string {
    const last = [member.now && `지금 일: ${normalizeSpace(member.now)}`, member.next && `다음: ${normalizeSpace(member.next)}`].filter(Boolean).join(" · ");
    return formatSystem(`이전 세션을 찾지 못해 새 세션으로 시작합니다. ${last ? `마지막 일 — ${last}` : "이전 기록은 없습니다."}`);
  }

  /**
   * Gemini(Antigravity CLI) 팀장의 대화 id 가 아는 값에서 다른 값으로 바뀌었다(session 사건). before 는 바뀌기 전의 명부 값이다.
   * agy 는 `--conversation <id>` 의 대화를 열지 못하면 오류 없이 경고만 찍고 새 대화를 연다. 실행기는 그 새 id 를 첫 글이 들어간 뒤에야
   * 알아내므로, 서버는 그 전에 이미 같은 대화를 이어 연 것으로 처리했다(재시작 이어가기 글, 총괄에게 '같은 일을 다시 지시하지 마세요').
   * - 늘: 활동에 한 줄 남기고, 앞 대화의 문맥 % 는 지운다(새 대화의 값은 다음 턴 끝에 온다).
   * - 이 터미널을 그 옛 id 로 이어 띄웠고 그 뒤 첫 턴이 끝나기 전이면(resumedConversation): 세션 기록이 없어 새 세션으로 연 때
   *   (reopenOnce 의 MissingSessionError)와 같은 것을 넣는다. 팀장에게는 마지막 일을 적은 글(newSessionNote)을, 이어가기로 처리했던 끊긴 실행은
   *   총괄을 깨워 중단으로 알린다(noticeInterrupted. 그 실행의 알림 칸은 이어가기 때 이미 썼으므로 여기서는 표식으로 한 번만 부른다).
   * 이어 띄운 표식이 없으면(대표가 터미널에서 새 대화를 열었거나, 그 사이 서버가 다시 떴다) 활동 한 줄뿐이다.
   */
  private onGeminiConversationReplaced(before: Member): void {
    const rt = this.runtime(before.id);
    const resumed = rt.resumedConversation?.sessionId === before.sessionId ? rt.resumedConversation : null;
    rt.resumedConversation = null;
    if (this.secretaryCarries(before)) {
      this.store.patchMember(before.id, { contextPct: null });
      this.store.appendActivity(before.id, "system", textRef(resumed ? "activity.gemini_resume_lost" : "activity.gemini_conversation_changed"));
      this.secretaryTurns.conversationReplaced(this.store.requireMember(before.id));
      return;
    }
    const wakeConductor = this.store.transaction((): string | null => {
      if (!resumed) {
        this.store.patchMember(before.id, { contextPct: null });
        this.store.appendActivity(before.id, "system", textRef("activity.gemini_conversation_changed"));
        return null;
      }
      this.noteGeminiResumeLost(before);
      // 0.3.0(S6): 비서가 당한 것은 PM 을 깨우지 않는다.
      const conductor = this.teamLead(before);
      let noticed = false;
      for (const runId of resumed.runIds) {
        const run = this.store.getExecutionJournal(runId);
        if (!run || run.memberId !== before.id) continue;
        this.noticeInterrupted(before, run, textRef("why.gemini_resume_lost"));
        noticed = true;
      }
      return noticed && conductor ? conductor.id : null;
    });
    // 총괄의 전달은 트랜잭션이 끝난 뒤에 민다(settleRestartWake 와 같다).
    if (wakeConductor && !this.closed && !this.recovering) void this.pump(wakeConductor);
  }

  /**
   * 이어 연 줄 알았던 Gemini 대화가 새 대화였다. 팀장 쪽에 남길 것: 활동 한 줄, 앞 대화의 문맥 % 지우기, 그리고 세션 기록이 없어 새 세션으로
   * 연 때와 같은 글(마지막 일·다음을 적은 newSessionNote. 깨우지 않는 글이라 다음 전달과 함께 들어간다). before 는 이어 열려던 때의 명부 값이다.
   */
  private noteGeminiResumeLost(before: Member): void {
    this.store.patchMember(before.id, { contextPct: null });
    this.store.appendActivity(before.id, "system", textRef("activity.gemini_resume_lost"));
    this.noteNewSession(before);
  }

  /**
   * Gemini 를 이어 띄웠는데(`--conversation <asked>`) 띄운 결과에 다른 대화 id 가 실려 왔는가: 실행기가 붙는 사이에 agy 가 연 새 대화를 이미
   * 알아냈다(runner/core.ts 의 start). 그러면 팀장 쪽에 남길 것을 남기고 true 를 돌려준다. 부른 쪽은 '같은 대화를 이어 열었다'로 처리하지 않는다
   * (재시작 이어가기 글 대신 중단 알림, 설정 변경의 답은 새 세션).
   */
  private geminiResumeLostAtLaunch(before: Member, asked: string | null, started: { sessionId: string | null; rejoined?: boolean }): boolean {
    if (before.cli !== "gemini" || !asked || started.rejoined || !started.sessionId || started.sessionId === asked) return false;
    this.store.transaction(() => this.noteGeminiResumeLost({ ...before, sessionId: asked }));
    return true;
  }

  /** 세션을 끝내고 명부에서 뺀다. 대화·결재 기록은 남는다. 나가지 않고 사라진 입력의 요약을 돌려준다. */
  async closeMember(memberId: string): Promise<string[]> {
    const member = this.store.requireMember(memberId);
    if (this.archiving.has(member.projectId)) throw new ApiError(409, "프로젝트 보관을 처리하는 중입니다", "archive_busy");
    // 0.3.0: 비서는 닫지 않는다(비서 모드를 끄면 잠든다).
    if (member.kind === "secretary") throw new ApiError(400, ERROR_CODES.secretary_close_refused.ko, "secretary_close_refused");
    if (member.kind !== "worker") throw new ApiError(400, "팀장만 닫을 수 있습니다", "lead_close_refused");
    const rt = this.runtime(memberId);
    if (rt.closing || (this.backendOf(member) === "core" && (rt.starting || rt.reopening || rt.pumping))) throw new ApiError(409, "세션을 처리하는 중입니다", "session_busy");
    if (this.backendOf(member) !== "core") {
      const starting = this.pendingLifecycle(memberId);
      if (starting?.intent === "start") this.finishLifecycle(starting, "refused", "띄우는 동안 팀원이 닫혔습니다");
    }
    rt.closing = true;
    try {
      if (member.origin !== "manual") {
        // 넘겨받은 명부(origin adopted)의 세션은 서버가 띄운 것이 아니다. 닫아도 끝내지 않고 명부에서만 뺀다.
        // 지워진 옛 실행기(backend 가 core 가 아닌 값)의 세션도 같다. 다룰 실행기가 없어 끝낼 수 없으니('실행기가 없습니다' 503 이 났다) 명부에서만 뺀다.
        if (member.origin !== "adopted" && this.backendOf(member) === "core") await this.stopManaged(member, "close", true);
      }
      this.endExecution(member, "interrupted", textRef("why.closed"));
      if (rt.turn) rt.turn.interrupted = true;
      // 맡긴 일은 이 팀장의 결과를 기다리는 것이라 함께 멈춘다(끝나도 받을 사람이 없다).
      if (this.jobsLeft(memberId)) await programRuns(this.store)!.stopJobs(programRuns(this.store)!.jobs.pending(memberId).map(job => job.id), "closed").catch(e => console.warn(`${member.name}: 맡긴 일을 멈추지 못했습니다:`, (e as Error).message));
      if (member.origin !== "manual") this.store.patchMember(memberId, { status: "asleep" });
      this.confirmStop(memberId);
      const dropped: string[] = [];
      const doneTodos: Todo[] = [];
      const undelivered: Delivery[] = [];
      for (const d of [...this.store.listRestoredHeld(memberId), ...this.store.listPending(memberId)]) {
        if (d.refType === "message" && d.refId) {
          this.store.setMessageDelivery(d.refId, "failed", `${josa(member.name, "이")} 닫혔습니다`);
          if (d.kind === "user_message") dropped.push(`대표 글 #${d.refId} '${quotedInline(this.store.getMessage(d.refId)?.body ?? "")}'`);
        }
        else if (d.kind === "todo_done" && d.refId) {
          const todo = this.store.getTodo(d.refId);
          if (todo?.done) doneTodos.push(todo);
        } else if (d.kind === "answer") undelivered.push(d);
        else if (d.kind === "instruction") dropped.push(normalizeSpace(d.text.replace(/^\[총괄\][^\n]*\n/, "")).slice(0, 120));
      }
      for (const d of this.store.listOpenDecisionsByMember(memberId)) {
        const card = this.store.getDecision(d.id);
        this.store.closeDecision(d.id, { kind: null, reason: card?.siteLogin || card?.githubConnect ? textRef("card.site_login_gone") : textRef("card.closed_member_removed", { name: member.name }), by: "시스템" });
        this.memberFlows.wakeAsk(d.id);
      }
      this.restartReopen.settleRestartWake(memberId, "dropped");
      this.clearRuntime(memberId, rt);
      // 0.3.0(W12-1): 작업본 기록은 닫기와 같은 거래로 closing(또는 removed → gone)으로 적고, 판정은 커밋 뒤 잠금 안에서 한다.
      const closedWorktree = this.store.transaction(() => {
        const marked = this.store.markWorktreeClosing(memberId);
        this.forgetMember(memberId);
        return marked;
      });
      if (closedWorktree) void this.worktrees.afterClosed(closedWorktree).catch(e => console.warn("작업본 닫기 판정 실패:", (e as Error).message));
      this.releaseSlots();
      // 대표가 체크한 '했음'은 받을 직원이 사라져도 잃으면 안 된다. 총괄에게 넘긴다.
      const conductor = this.store.getConductor(member.projectId);
      for (const todo of doneTodos) {
        if (conductor) await this.deliver({ projectId: member.projectId, memberId: conductor.id, kind: "todo_done", text: this.ownerFlows.todoDoneText(todo, conductor), refType: "todo", refId: todo.id, wake: false });
        else this.store.setTodoNoticePending(todo.id, true);
      }
      // 0.3.2 점검: 대표가 이미 정한 결재 답도 같다. 예전에는 말없이 사라지고 결재는 '답함'으로 남아, 총괄은 그 결정이 전해진 줄 알았다.
      for (const d of undelivered) {
        const decision = this.store.getDecision(partialAnswerOf(d)?.decisionId ?? d.refId ?? "");
        const title = decision ? ` (결재 #${decision.id} '${quotedInline(decision.title)}')` : "";
        dropped.push(`대표의 결재 답${title}`);
        if (conductor && conductor.id !== memberId) await this.deliver({ projectId: member.projectId, memberId: conductor.id, kind: "system", wake: false,
          text: formatSystem(`${josa(member.name, "이")} 닫혀 대표의 결재 답이 전해지지 못했습니다${title}. 이 답에 따른 일이 남았는지 확인하세요. 답 원문:\n${d.text}`) });
      }
      return dropped;
    } finally { rt.closing = false; }
  }

  roster(projectId: string): RosterEntry[] {
    const settings = this.store.getSettings();
    const { ranks, codexRanks, geminiRanks } = settings;
    const project = this.store.getProject(projectId);
    const projectCwd = project ? resolve(project.cwd) : null;
    return this.store.listMembers(projectId).map((m) => ({
      handle: m.handle,
      name: m.name,
      role: m.role,
      kind: m.kind,
      status: m.status,
      now: m.now,
      next: m.next,
      queued: m.queuedCount,
      openDecisions: this.store.listOpenDecisionsByMember(m.id).length,
      contextPct: m.contextPct,
      subagents: m.subagents,
      parallel: m.parallel,
      updatedAt: m.updatedAt,
      ...this.memberRun(m, settings),
      subagentModel: staffConfig(m.cli, settings).model,
      subagentEffort: staffConfig(m.cli, settings).effort,
      ...this.rosterPlace(m, projectCwd),
      ...worktreeRosterFields(this.store, m),
      ...(mac => mac ? { mac } : {})(macJobOf(this.store, m.id)),
      ...(waiting => waiting ? { waiting } : {})(this.waits.rosterText(m.id)),
    }));
  }

  /** 0.2.13: 명부에 더하는 폴더·브랜치 칸. 폴더는 프로젝트 폴더와 다를 때만, 브랜치는 git 작업본일 때만. 무엇을 못 읽어도 명부는 늘 나온다. */
  private rosterPlace(member: Member, projectCwd: string | null): Pick<RosterEntry, "cwd" | "branch"> {
    if (!member.cwd) return {};
    const cwd = workFolder(this.store, member), branch = gitBranch(cwd);
    return { ...(resolve(cwd) !== projectCwd ? { cwd } : {}), ...(branch ? { branch } : {}) };
  }

  requireInProject(projectId: string, memberRef: string): Member {
    const member = this.store.findMember(projectId, memberRef);
    if (!member) throw new ApiError(404, `이 프로젝트에 없는 직원입니다: ${memberRef}`, "member_not_in_project");
    return member;
  }

  // ---- 직원 쪽 업무 흐름(MCP 도구·지시·보고·ask·결재 닫기·수신함): flows/member.ts 가 맡는다 ----
  listAgentTools(member: Member): Promise<AgentToolDef[]> {
    return this.memberFlows.listAgentTools(member);
  }

  handleAgentTool(member: Member, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AgentToolResult> {
    this.noteToolProgress(member);
    // 0.3.1(C2·C3): 비서의 도구 호출은 그 턴 상태(대답했나·마지막 도구 때)에 적는다(소식 턴 다시 묶기·꼬리 끊기).
    return this.secretaryTurns.trackSecretaryTool(member, name, args, () => this.memberFlows.handleAgentTool(member, name, args, signal));
  }

  handleAgentOperation(member: Member, name: string, args: Record<string, unknown>, context: AgentOperationContext, signal?: AbortSignal): Promise<AgentToolResult> {
    this.noteToolProgress(member);
    return this.secretaryTurns.trackSecretaryTool(member, name, args, () => this.memberFlows.handleAgentOperation(member, name, args, context, signal));
  }

  /** Called at the board read boundary; completion only covers the requested revision. */
  noteBoardReview(member: Member, revision?: number): void {
    this.memberFlows.noteBoardReview(member, revision);
  }

  askWait(member: Member, decisionId: string, timeoutMs: number, signal?: AbortSignal): Promise<AskWaitResult> {
    return this.memberFlows.askWait(member, decisionId, timeoutMs, signal);
  }

  /**
   * 0.4.0(S1): amends 는 그 팀장이 지금 하는 일을 고치는 지시라는 총괄의 말이다. 대표 원문(userQuote)을 서버가 확인했을 때만 하던 턴에 끼우고,
   * 아니면 턴 끝을 기다린다(amended 로 어느 쪽인지 알린다). 확인된 급한 지시도 하던 턴을 멈추지 못했으면 끼운다.
   */
  async assign(projectId: string, memberRef: string, input: AssignInput & { amends?: boolean }, assignedBy?: Member): Promise<AssignResult & { amended?: "soon" | "turn_end" }> {
    if (assignedBy) this.confirmInterjected(assignedBy.id);
    const { amends, ...rest } = input;
    const result = await this.memberFlows.assign(projectId, memberRef, rest, assignedBy);
    if (!amends && !input.urgent) return result;
    const waiting = this.store.getDelivery(result.delivery.id);
    if (!waiting || waiting.status !== "queued" && waiting.status !== "held") return result;
    // 예약으로 들어온 되풀이 글이나 비서가 먼저 건 말에 한 맞장구는 하던 일을 고치라는 말이 아니다. 턴이 끝난 뒤 그 까닭과 함께 들어간다.
    if (result.verified === true && !result.limited) this.interject.offer(waiting);
    return amends && result.position > 0 && !result.urgent ? { ...result, amended: this.interject.soon(waiting) ? "soon" : "turn_end" } : result;
  }

  /** 하던 턴에 훅으로 준 글이 있으면 지금 확인해 그 턴에 붙인다: 그 글을 읽고 바로 부른 도구(지시·보고)가 그 글의 일로 이어지게. */
  private confirmInterjected(memberId: string): void {
    try { this.deliveryRecovery.confirmHooks(memberId); } catch (error) { console.warn("[interject] 받은 글 확인 실패:", (error as Error).message); }
  }

  /** 팀장의 CLI 가 도구를 마치고 물었다(POST /agent/interject). 하던 턴에 넣을 글 또는 null. */
  claimInterject(member: Member, input: { sessionId: string; hookEvent: string }): string | null {
    return this.interject.claimInterject(member.id, input);
  }

  /** 멈추는 중인 팀장(겹쳐 누른 '멈추고 지금 보내기'가 두 번 멈추지 않게). */
  private readonly messageStops = new Set<string>();
  /**
   * 0.4.0(S1): 이미 쓴 대표 글을 '멈추고 지금 보내기'(POST /api/messages/:id/interrupt). 하던 턴을 급한 지시와 같은 길로 멈추고 이 글을 맨 먼저 넣는다.
   * 이미 들어갔으면 그대로 돌려준다. 넣은 것을 확인하는 중이면 멈추지 않는다: 멈추면 같은 글이 두 번 들어가거나 넣은 글이 버려질 수 있다.
   * 훅으로 준 그 글을 팀장이 받지 않은 것이 확인됐으면(onlyLostHooks) 멈춘다. 턴이 끝난 뒤의 확인이 그 글을 줄로 돌려 맨 먼저 넣는다.
   */
  async interruptForMessage(messageId: string): Promise<Message> {
    const message = this.store.getMessage(messageId);
    if (!message?.mine) throw new ApiError(404, "메시지를 찾을 수 없습니다", "message_not_found");
    this.requireActive(this.store.requireProject(message.projectId));
    const refused = () => new ApiError(409, ERROR_CODES.message_interrupt_refused.ko, "message_interrupt_refused");
    if (!flowOn(this.store, message.projectId, "interject")) throw refused();
    const delivery = this.store.listDeliveriesByRef("message", messageId, message.projectId).filter(d => d.kind === "user_message").at(-1);
    const member = delivery ? this.store.getMember(delivery.memberId) : null;
    if (!delivery || !member || ["delivered", "failed"].includes(delivery.status)) return message;
    if (member.kind === "secretary" || member.origin !== "runner") throw refused();
    const key = urgentStopKey(member.id, messageId);
    if (this.messageStops.has(member.id) || this.urgentStopSources.has(key) || this.store.hasActivityEvent(key)) return message;
    const blocker = this.isBusy(member) ? this.turnStopBlocker(member) : null;
    const unsettled = delivery.status === "delivering" || delivery.holdReason === "delivery_unknown";
    if (unsettled && !(this.isBusy(member) && this.deliveryRecovery.onlyLostHooks(member.id)) || blocker === "receipt_check") throw new ApiError(409, ERROR_CODES.message_interrupt_checking.ko, "message_interrupt_checking");
    if (blocker) throw refused();
    // 훅으로 줬다가 확인하지 못해 대표에게 묻고 있는 글이 있으면, 멈춰도 그 글도 뒤의 글도 저절로 들어가지 않는다. 하던 일만 끊긴다.
    if (this.store.listPhysicalDispatches(member.id).some(d => d.items.some(item => this.store.getDeliveryRecovery(item.deliveryId)?.phase === "needs_owner")))
      throw new ApiError(409, ERROR_CODES.message_interrupt_checking.ko, "message_interrupt_checking");
    this.store.markDeliveryUrgent(delivery.id);
    if (this.isBusy(member)) {
      this.messageStops.add(member.id);
      try { if (await this.interruptForUrgent(member, delivery, messageId) === false) throw refused(); }
      finally { this.messageStops.delete(member.id); }
    }
    void this.pump(member.id);
    return this.store.getMessage(messageId) ?? message;
  }

  findQuoteSource(projectId: string, rawQuote: string): QuoteSource | null {
    return this.memberFlows.findQuoteSource(projectId, rawQuote);
  }

  recordPost(member: Member, input: PostInput): Promise<Message & { systemInstruction?: string; itemNotes?: string[] }> {
    this.confirmInterjected(member.id);
    return this.memberFlows.recordPost(member, input);
  }

  reportReferences(projectId: string, messageId: string): ReportReferences {
    return this.memberFlows.reportReferences(projectId, messageId);
  }

  registerAsk(member: Member, input: AskInput): Promise<{ decision: Decision; blocking: boolean; text: string }> {
    return this.memberFlows.registerAsk(member, input);
  }

  closeDecision(member: Member, request: Parameters<MemberFlows["closeDecision"]>[1]): Promise<Decision> {
    return this.memberFlows.closeDecision(member, request);
  }

  closeAsk(member: Member, input: Parameters<MemberFlows["closeAsk"]>[1]): Promise<Decision> {
    return this.memberFlows.closeAsk(member, input);
  }

  closeTodo(member: Member, input: { id: string; outcome: TodoOutcome; reason: string }): Promise<Todo> {
    return this.memberFlows.closeTodo(member, input);
  }

  /** 0.2.7 묶음 4: todo_update(열린 할 일의 제목·내용 고치기). */
  updateTodo(member: Member, input: Parameters<MemberFlows["updateTodo"]>[1]): ReturnType<MemberFlows["updateTodo"]> {
    return this.memberFlows.updateTodo(member, input);
  }

  setMemberStatus(member: Member, now: string, next?: string): Member {
    return this.memberFlows.setMemberStatus(member, now, next);
  }

  setProjectNow(projectId: string, text: string): Project {
    return this.memberFlows.setProjectNow(projectId, text);
  }

  setWork(projectId: string, input: Parameters<MemberFlows["setWork"]>[1]): WorkItem {
    return this.memberFlows.setWork(projectId, input);
  }

  waitInbox(member: Member, timeoutMs: number, signal?: AbortSignal): Promise<string | null> {
    return this.memberFlows.waitInbox(member, timeoutMs, signal);
  }

  manualInbox(memberId: string, timeoutMs: number, signal?: AbortSignal): Promise<ManualInboxBatch | null> {
    return this.memberFlows.manualInbox(memberId, timeoutMs, signal);
  }

  acknowledgeManualInbox(memberId: string, request: ManualInboxAckRequest): Promise<ManualInboxAckResult> {
    return this.memberFlows.acknowledgeManualInbox(memberId, request);
  }

  // ---- 보고 ----
  private async reportToConductor(member: Member, kind: string, title: string, body: string, wake: boolean): Promise<void> {
    const conductor = this.store.getConductor(member.projectId);
    if (!conductor || conductor.id === member.id) return;
    await this.deliver({ projectId: member.projectId, memberId: conductor.id, kind: "report", text: formatReport(member.name, kind, title, body), wake });
  }

  /** 대표가 다른 창에 있어도 결정할 일을 알게 한다. 설정에서 켠 때만. */
  notifyInbox(title: string | ServerTextRef, body: string | ServerTextRef): void {
    if (!this.notifier || (!this.store.getSettings().notifyMac || this.store.getSettings().macScriptNotifications === false)) return;
    // Y: 서버가 정한 알림 글은 보고 언어로 그린다.
    const text = (value: string | ServerTextRef) => typeof value === "string" ? value : this.store.renderText(value);
    this.notifier(`IAMCEO · ${normalizeSpace(text(title)).slice(0, 60)}`, normalizeSpace(text(body)).slice(0, 200));
  }

  /**
   * 운영 안내(예: Tailscale 꺼짐). 결재 알림(notifyMac)을 꺼 두었어도 띄운다. 스크립트 알림 자체를 끈 설치
   * (macScriptNotifications=false: Mac 앱이 알림을 직접 맡는다)에서는 띄우지 않고 false 를 돌려준다.
   */
  notifyOperations(title: string, body: string): boolean {
    if (!this.notifier || this.store.getSettings().macScriptNotifications === false) return false;
    this.notifier(normalizeSpace(title).slice(0, 60), normalizeSpace(body).slice(0, 200));
    return true;
  }

  // ---- 전달 펌프 ----
  private async deliver(input: NewDelivery): Promise<Delivery> {
    const delivery = this.store.enqueue(input);
    await this.pump(input.memberId);
    return this.store.getDelivery(delivery.id) ?? delivery;
  }

  /** 0.5.0: 그 직원의 세션 하나의 대화 기록 파일(server/request-steps.ts). 읽기만 하므로 잠들었거나 도는 중이어도 된다. */
  sessionLog(memberId: string, sessionId: string): SessionLog | null {
    const member = this.store.getMember(memberId), project = member && this.store.getProject(member.projectId);
    return project ? this.runners.get(this.backendOf(member))?.sessionLog?.(this.runnerMember(member, project), sessionId) ?? null : null;
  }

  /** 직원마다 한 번에 하나만 돈다. 도는 중에 다시 불리면 끝나고 한 번 더 돈다. */
  pump(memberId: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    const rt = this.runtime(memberId);
    if (rt.pumping) {
      rt.again = true;
      return rt.pumping;
    }
    rt.pumpSince = Date.now(); rt.pumpStage = "start"; rt.pumpReported = false;
    rt.pumping = (async () => {
      try {
        do {
          rt.again = false;
          this.pumpRuns++;
          await this.measured("pump", () => this.pumpOnce(memberId));
        } while (rt.again && !this.closed);
      } catch (e) {
        // 정리 중의 오류가 다시 새면 rt.pumping 이 거부되고, 호출부 대부분은 void 라 프로세스가 끝난다.
        try { this.pumpFailed(memberId, rt, e); }
        catch (cleanup) { console.error("전달 펌프 오류 정리 실패:", memberId, cleanup); }
        console.error("전달 펌프 오류:", memberId, e);
      } finally {
        rt.pumping = null; rt.pumpStage = null; rt.pumpSince = null;
        // 갓 띄운 CLI 가 아직 준비를 알리지 않았으면 띄우는 중으로 둔다.
        if (rt.readySince === null) this.adoption.opened(memberId);
        // 0.3.0: 모드가 꺼진 프로젝트의 비서가 아직 깨어 있으면(끌 때 일하는 중이라 잠재우지 못함 등) 이 펌프가 끝난 지금 다시 잠재워 본다.
        if (!this.closed) {
          try { this.retryRetiredSecretary(this.store.getMember(memberId)); }
          catch (e) { console.warn("모드가 꺼진 비서 다시 잠재우기 확인 실패:", memberId, (e as Error).message); }
        }
      }
    })();
    return rt.pumping;
  }

  /**
   * 이유 없이(또는 실제와 어긋난 이유로) 멈춘 전달을 알리기 전에 한 번 스스로 다시 민다. 입력은 하지 않는다:
   * '아직 못 받음'으로 미룬 재시도 간격을 풀고(한도·인증 간격은 그대로) 펌프를 돌릴 뿐이다.
   * 실행 기록도 없이 남은 턴 표시는, CLI 가 쉬는 중으로 관측될 때에만 지운다.
   */
  private nudgeStalled(memberId: string): void {
    const member = this.store.getMember(memberId);
    if (!member || this.closed || this.recovering) return;
    const rt = this.runtime(memberId), runner = this.runners.get(this.backendOf(member));
    const observed = runner instanceof CoreRunner ? runner.observationState(memberId) : null;
    if (rt.turn?.kind === "work" && !rt.pumping && !rt.starting && !rt.reopening && !this.eventQueues.has(memberId) && observed?.failures === 0 && ["idle", "done"].includes(observed.state ?? "") &&
      !runner!.isBusy(memberId) && !this.store.listPendingExecutions().some(run => run.memberId === memberId)) {
      rt.turn = null;
      this.store.appendActivity(memberId, "system", textRef("activity.stale_turn_cleared"));
      if (member.status === "working") this.settle(member);
      this.releaseSlots();
    }
    void this.recheckMemberDelivery(memberId, true, true);
  }

  private pumpFailed(memberId: string, rt: Runtime, error: unknown): void {
    const turn = rt.turn;
    if (turn && !this.store.listPendingExecutions().some(run => run.memberId === memberId)) rt.turn = null;
    this.releaseSlots();
    if (!this.store.getMember(memberId)) return;
    // 실행기와 통신하다 난 오류만 '실행기에 연결할 수 없음'이다. 그 밖의 내부 오류에 그 사유를 붙이면 대표가 멀쩡한 실행기를 의심한다.
    if (error instanceof CoreError) {
      for (const delivery of this.store.listPending(memberId)) {
        if (delivery.attempts === 0 && !heldAsleep(this.store.getMember(memberId), delivery) && this.store.getDeliveryRecovery(delivery.id)?.phase === "none") this.hold(delivery, "backend_down");
      }
      this.judged(memberId, "runner_off");
      return;
    }
    const detail = `전달 처리 오류: ${((error as Error)?.message ?? String(error)).slice(0, 300)}`;
    if (this.store.requireMember(memberId).lastError !== detail) this.store.patchMember(memberId, { lastError: detail });
    this.judged(memberId, "pump_error");
  }

  /**
   * E3: 펌프의 판정을 남긴다. 화면의 대기 사유는 이것만 읽는다(store.rawDeliveryWait). 값이 바뀔 때만 적히고, 바뀌면 앱에 알린다.
   * 판정을 적다 실패해도 전달은 이어 간다.
   */
  private judged(memberId: string, code: PumpVerdictCode, runLimit?: { used: number; limit: number; scope?: "worktree" }): void {
    try { this.store.recordPumpVerdict(memberId, runLimit ? { code, runLimit } : { code }); }
    catch (e) { console.warn("전달 판정 기록 실패:", memberId, code, (e as Error).message); }
  }

  /** 일하는 중이라는 판정에 CLI 관측이 맞는가. 쉬는 중으로 관측되면(관측 실패 없이) 확인되지 않은 일하는 중이다: 기한을 넘기면 이유 없는 대기로 다룬다. */
  private busyVerdict(member: Member, confirmed: PumpVerdictCode): PumpVerdictCode {
    // 관측을 주는 실행기(core)만 본다. 관측이 없으면 일하는 중을 그대로 믿는다.
    const runner = this.runners.get(this.backendOf(member)) as Partial<Pick<CoreRunner, "observationState">> | undefined;
    const observed = typeof runner?.observationState === "function" ? runner.observationState(member.id) : null;
    return observed && observed.failures === 0 && ["idle", "done"].includes(observed.state ?? "") ? "busy_unconfirmed" : confirmed;
  }

  /** readyOnly: CLI 가 입력을 받을 수 있게 됐다는 신호로 부른다. '아직 못 받음' 때문에 미룬 것만 풀고 한도·인증 간격은 그대로 둔다. */
  private recheckMemberDelivery(memberId: string, pump = true, readyOnly = false): Promise<void> {
    const rt = this.runtime(memberId);
    rt.holdUntil = 0;
    for (const d of this.store.listPending(memberId)) {
      const r = this.store.getDeliveryRecovery(d.id);
      if (readyOnly && ["processing_quota", "processing_auth"].includes(this.store.getDeliveryRetry(d.id).retryReason ?? "")) continue;
      if (["none", "resolved"].includes(r?.phase ?? "none") || r?.phase === "waiting" && r.reason === "input_busy") this.store.patchDeliveryRetry(d.id, { nextAttemptAt: null });
    }
    return pump ? this.pump(memberId) : Promise.resolve();
  }

  /** 0.2.7 묶음 1: '하던 일을 마치는 중' 알림을 이미 한 전달(메모리, 서버가 다시 뜨면 한 번 더 알릴 수 있다). 막힘 알림은 DB(delay_notified_at)에 적는다. */
  private readonly delayBehindNoticed = new Set<string>();
  /** 0.2.7 배포 전 확인 검토: 백그라운드 프로그램 막힘(chat.owner_delivery_background)을 이미 알린 상태(팀장 → 그 상태를 처음 본 때, CoreRunner.backgroundSince). */
  private readonly backgroundNoticed = new Map<string, number>();

  /**
   * 30분 넘게 나가지 않은 대표의 일을 대기 사유에 따라 알린다(0.2.7 묶음 1, 점검 D1-3·D5-2·D1-1).
   * - 받는 팀장이 하던 일을 마치는 중(CLI 가 일하는 중으로 관측되는 펌프 판정 busy·sent·pending_run·manual_busy, 기한을 넘기지 않음)이면 막힘이 아니라
   *   '알림' 글('X가 HH:MM부터 하던 일을 마치는 중, 끝나면 들어갑니다')을 한 번 남기고 푸시·Mac 알림은 보내지 않는다. 대표가 할 일이 없다.
   * - 그 밖의 대기(압축 중·일한다는데 CLI 는 쉬는 중·이유 없는 대기·수신 확인·재시도 대기 등)가 2분 넘게 이어지거나, 일하는 중이라는 실행이 30분 넘게 진전 없으면
   *   예전처럼 '막힘' 글과 푸시로 알린다(전달마다 한 번). 대표가 이미 알림을 받은 대기(사용 한도·인터넷 장애·승인 창)와 대표가 할 일이 없는 대기(동시 상한·보관)는
   *   알리지 않는다(검토 뒤: 한도 한 번에 전달 수만큼 막힘 푸시가 갔다).
   *   잠깐의 사유(턴이 막 끝나 수신을 확인하는 몇 초, 결재 답을 기다리는 3분)는 알리지 않고 다음 점검에서 다시 본다. '알림'을 한 전달도 뒤에 막히면 이렇게 알린다.
   * - 대상: 대표 글·결재 답·할 일 완료와, 대표 원문을 실은 총괄 지시(점검 D1-1: 인스타 14시간 동안 지시만 막혀 알림이 0건이었다). 깨우지 않는 사본은 뺀다.
   * - 총괄에게도 깨우지 않는 사본을 넣되, 받는 이가 총괄 자신이면 넣지 않는다(늦은 대표 글과 같은 봉투로 들어가 같은 일을 두 번 읽었다).
   */
  notifyDelayedDeliveries(now = Date.now()): void {
    for (const d of this.store.listDelayedDeliveries(now)) {
      try { this.noticeDelayed(d, now); }
      catch (e) { console.warn("전달 지연 알림 실패:", d.id, (e as Error).message); }
    }
    if (this.delayBehindNoticed.size > 1000) for (const id of this.delayBehindNoticed) if (this.store.getDelivery(id)?.status === "delivered") this.delayBehindNoticed.delete(id);
  }

  private noticeDelayed(d: Delivery, now: number): void {
    const member = this.store.getMember(d.memberId);
    if (!member) return;
    const verdict = this.store.pumpVerdict(member.id);
    // 방금 올린 결재의 답을 3분 기다리는 중이다. 곧 풀린다.
    if (verdict?.code === "ask_hold") return;
    // 0.4.0(S12): 입력칸에 남은 글은 카드로 물었다. 같은 까닭으로 또 알리지 않는다.
    if (this.draftClear.covers(member, d)) return;
    const wait = this.store.deliveryWait(d).waitReason;
    // 검토 뒤: 대표가 이미 그 까닭의 알림을 받았거나(한도 카드·장애 글·승인 창) 할 일이 없는 대기(동시 상한·보관)는 막힘으로 알리지 않는다.
    // 그 대기가 풀린 뒤에도 30분 넘게 막혀 있으면 그때의 사유로 다시 본다(막힘 표시는 알릴 때만 적는다).
    if (OWNER_SIGNALED_WAITS.has(wait)) return;
    // 0.3.0(S6): 비서 앞의 지연은 PM 에게 알리지 않는다(대표 대화의 글로 남는다).
    const relay = this.teamLead(member);
    // 0.3.1(C5): 비서 모드 프로젝트는 지시가 PM 의 것이고('PM 지시'), 대표가 보는 글에 전달 번호를 싣지 않는다. 꺼진 프로젝트는 예전 글 그대로다.
    const live = this.store.secretaryModeOn(d.projectId);
    const what = textRef(d.kind === "answer" ? "word.owner_answer" : d.kind === "user_message" ? "word.owner_message" : d.kind === "todo_done" ? "word.owner_todo_done" : d.kind === "request" ? "word.owner_request" : live ? "word.owner_pm_instruction" : "word.owner_instruction");
    // 로그인 카드의 답('로그인하지 않기'·'연결하지 않기')이면 대표가 보는 글에 누가 요청했는지 적지 않는다. PM 사본은 그대로다.
    const answered = d.kind === "answer" && d.refType === "decision" && d.refId ? this.store.getDecision(d.refId) : null,
      login = answered?.siteLogin ? { behind: textRef("chat.site_login_skip_behind"), late: textRef("chat.site_login_skip_late") }
        : answered?.githubConnect ? { behind: textRef("chat.github_connect_skip_behind"), late: textRef("chat.github_connect_skip_late") } : null;
    // 0.2.7 배포 전 확인(real-cli P2): 턴은 끝났고 Codex 가 띄운 백그라운드 프로그램 때문에만 기다린다(핫픽스 B). 그 프로그램은 스스로 끝나지 않을 수 있고
    // (개발 서버) IAMCEO 는 끄지 않으므로 '하던 일을 마치는 중'(알림)이 아니라 막힘·푸시로, 대표가 할 일(/ps 로 보고 /stop 으로 닫기)을 알린다. 그 상태 하나에 한 번(아래).
    const programs = this.lingering(member);
    if (programs !== null) {
      // 검토 뒤: 그 상태가 막 생겼으면(예: 급한 지시·'중단'으로 턴이 멈추고 20초 남은 시험 명령이 백그라운드로 남음) 곧 저절로 풀릴 수 있다. 다른 막힘 사유와
      // 같이 정착(DELAY_BLOCK_SETTLE_MS) 뒤에 알린다. 그동안은 '하던 일을 마치는 중'(알림)도 쓰지 않는다(턴은 이미 끝났다). 상태가 언제 생겼는지 모르면 기다린다.
      const since = (this.runners.get(this.backendOf(member)) as CoreRunner).backgroundSince(member.id);
      if (since === null || now - since < DELAY_BLOCK_SETTLE_MS) return;
      // 까닭이 팀장 하나의 상태이므로 그 상태 하나에 한 번만 알린다(예전: 기다리던 대표 일마다 같은 막힘 푸시). 같은 상태의 다른 전달은 알림 표시를 적지 않고
      // 건너뛴다: 그 프로그램이 끝난 뒤 다른 까닭으로 막히면 그 까닭으로 알린다. 표시는 메모리라 서버가 다시 뜨면 남은 전달로 한 번 더 알릴 수 있다.
      if (this.backgroundNoticed.get(member.id) === since) return;
      const ref = textRef("chat.owner_delivery_background", { name: member.name, count: String(programs), what });
      this.store.transaction(() => {
        if (!this.store.markDelayNotified(d.id, now)) return;
        const message = this.store.createMessage({ projectId: d.projectId, memberId: member.id, who: "시스템", kind: "막힘", text: ref });
        // 0.3.0(S5): 비서 모드면 팀 소식의 막힘 글은 푸시가 나가지 않는다. 비서 소식(member_alert)으로 대표에게 전한다.
        this.noteMemberAlert(member, ref, true);
        // 총괄에게 주는 글(AI 글)에는 전달 번호를 남긴다.
        if (relay) this.store.enqueue({ projectId: d.projectId, memberId: relay.id, kind: "system", text: formatSystem(`${mustRender(ref, "ko")} (전달 ${d.id}) IAMCEO는 그 프로그램을 끄지 않습니다. ${this.tellOwner(relay, "대표에게 이대로 알리세요.")}`), wake: false });
        this.store.afterCommit(() => { if (relay) void this.pump(relay.id); this.notifyInbox(message.title, message.body); });
      });
      this.backgroundNoticed.set(member.id, since);
      return;
    }
    const working = wait === "member_busy" && !!verdict && WORKING_VERDICTS.has(verdict.code) && !verdict.overdueAt;
    // 검토 뒤(D1-3 '진전이 있는 실행 뒤'): 지금 실행이 30분 넘게 진전이 없으면 하던 일을 마치는 중이라고 하지 않고 막힘으로 알린다.
    const silent = working && this.silentRun(member, now);
    if (working && !silent) {
      if (this.delayBehindNoticed.has(d.id)) return;
      this.delayBehindNoticed.add(d.id);
      // 글은 고정 id 라 재시작 뒤 다시 생기지 않는다. 총괄 사본도 다시 넣지 않게 글이 있으면 멈춘다(검토 뒤: 재시작마다 사본이 쌓였다).
      const noticeId = `msg_delivery_behind_${d.id}`;
      if (this.store.getMessage(noticeId)) return;
      const since = this.busySince(member.id) ?? verdict!.since;
      // 0.2.7 배포 전 확인(문제 3): 오늘 일이면 시각만('오후 3시 23분부터'), 대표 글에는 내부 번호를 싣지 않는다(총괄 사본에만).
      const ref = textRef("chat.owner_delivery_behind", { name: member.name, since: sinceParam(since, now), what });
      this.store.transaction(() => {
        this.store.createMessage({ id: noticeId, projectId: d.projectId, memberId: member.id, who: "시스템", kind: "알림", text: login?.behind ?? ref });
        // 총괄에게 주는 글은 AI 에게 주는 글이라 한국어 그대로다(Y: 바꾸지 않는다).
        if (relay) this.store.enqueue({ projectId: d.projectId, memberId: relay.id, kind: "system", text: formatSystem(`${mustRender(ref, "ko")} (전달 ${d.id}) 막힌 것이 아니라 차례를 기다리는 것입니다. 대표가 할 일은 없습니다.`), wake: false });
      });
      return;
    }
    // 0.4.0: 압축·깨우기·세션 처리는 정해진 기한 안이면 정상으로 하던 일이다. 알리지 않고 다음 점검에서 다시 본다(기한을 넘기면 overdueAt 이 적힌다).
    if (verdict && !verdict.overdueAt && NEEDS_OVERDUE.has(verdict.code)) return;
    // 잠깐의 사유는 막힘으로 알리지 않는다(기한을 넘긴 판정·진전 없는 실행은 곧바로 알린다).
    if (!silent && verdict && !verdict.overdueAt && now - Date.parse(verdict.since) < DELAY_BLOCK_SETTLE_MS) return;
    const code = d.kind === "answer" ? (live ? "chat.owner_answer_late_plain" : "chat.owner_answer_late") : d.kind === "user_message" ? (live ? "chat.owner_message_late_plain" : "chat.owner_message_late")
      : d.kind === "todo_done" ? "chat.owner_todo_done_late" : d.kind === "request" ? "chat.owner_request_late" : live ? "chat.owner_pm_instruction_late" : "chat.owner_instruction_late";
    // 0.4.0(S12): 비서 모드 프로젝트는 까닭과 대표가 할 일을 말한다. 까닭을 모르면 예전 문장 그대로다.
    const late = live ? lateReason(verdict, silent) : null;
    const ref = late ? textRef("chat.owner_late_why", { name: member.name, what, why: textRef(late.why), todo: textRef(late.todo) })
      : textRef(code, (d.kind === "answer" || d.kind === "user_message") && !live ? { name: member.name, id: d.id } : { name: member.name });
    const told = login?.late ?? ref;
    this.store.transaction(() => {
      if (!this.store.markDelayNotified(d.id, now)) return;
      // Existing report_blocked path persists one APNs event with the domain message.
      const message = this.store.createMessage({ projectId: d.projectId, memberId: member.id, who: "시스템", kind: "막힘", text: told });
      // 0.3.0(S5): 비서 모드면 팀 소식의 막힘 글은 푸시가 나가지 않는다. 비서 소식(member_alert)으로 대표에게 전한다.
      this.noteMemberAlert(member, told, true);
      // 0.2.7 배포 전 확인(문제 3): 새 글(지시·할 일 완료)은 대표 글에 번호가 없으므로 총괄 사본에만 붙인다. 예전 글(대표 글·결재 답)은 문장에 이미 있다.
      const lead = mustRender(ref, "ko");
      if (relay) this.store.enqueue({ projectId: d.projectId, memberId: relay.id, kind: "system", text: formatSystem(lead.includes(d.id) ? lead : `${lead} (전달 ${d.id})`), wake: false });
      this.store.afterCommit(() => { if (relay) void this.pump(relay.id); this.notifyInbox(message.title, message.body); });
    });
  }

  /** 0.2.7 묶음 1 검토: 이 팀장의 지금 실행(이 세션 세대의 열린 실행 기록)이 DELAY_SILENT_RUN_MS 넘게 진전이 없는가. 실행 기록이 없으면 알 수 없어 false. */
  private silentRun(member: Member, now: number): boolean {
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    const run = this.store.listPendingExecutions().filter(r => r.memberId === member.id && r.identity.sessionGeneration === generation).at(-1);
    if (!run || this.builds.waitOf(member.id)) return false;
    const last = Date.parse(run.lastProgressAt ?? run.startedAt ?? run.inputReceivedAt ?? run.createdAt);
    if (!Number.isFinite(last) || now - last < DELAY_SILENT_RUN_MS) return false;
    // 0.4.0: 맡긴 서브에이전트를 기다리는 동안에는 Claude 의 본 기록이 늘지 않는다. 서브에이전트의 기록이 늘고 있으면 일하는 중이다.
    const runner = this.runners.get(this.backendOf(member));
    const helper = runner instanceof CoreRunner ? runner.subagentWrittenAt(member.id) : null;
    return helper === null || now - helper >= DELAY_SILENT_RUN_MS;
  }

  /**
   * 0.2.7 묶음 1(점검 D1-2·D3-2): 결재를 올리고 턴을 끝낸 팀장에게 지금 미룰 전달. 그 턴에서 올린 결재가 아직 열려 있고 기다림 시간이 지나지 않았으면,
   * 급하지 않은 깨우는 일(총괄 지시·시스템 글·직원 보고)을 미룬다(timings.askHoldMs, 기본 3분). 대표의 글·결재 답·할 일 완료, 급한 지시, 깨우지 않는 글, 압축은 미루지 않는다.
   * 답이 오면 결재 답이 펌프를 밀어 미룬 일과 함께(답이 앞) 나가고, 시간이 지나면 타이머가 민다. 시간만으로 입력하는 것이 아니라 평소 전달을 늦출 뿐이다.
   * 막지 못하는 경우: 대표가 3분 뒤에 답하거나, 질문 전에 이미 다른 턴이 돌고 있거나, 쉬는 동안 새 지시가 오면 예전처럼 차례대로 나간다.
   */
  private askHeld(memberId: string, rt: Runtime, pending: Delivery[]): Set<string> {
    const hold = rt.askHold;
    if (!hold) return new Set();
    if (Date.now() >= hold.until || !hold.ids.some(id => this.store.getDecision(id)?.status === "open")) {
      if (hold.timer) clearTimeout(hold.timer);
      rt.askHold = null;
      return new Set();
    }
    let held = new Set(pending.filter(d => d.wake && !d.urgent && d.kind !== "compact" && !OWNER_DELIVERY_KINDS.has(d.kind)).map(d => d.id));
    // 3차 실측 N2: 비서 모드 PM 의 결재 답은 대표 → 비서 → PM 으로 몇 분 걸린다(그동안 다른 요청의 팀장 완료 보고가 3분까지 묶여 대표 소식이 1.5~2.5분 늦었다).
    // 결재를 연 턴이 다루던 요청의 팀장 보고만 미루고, 다른 깨우는 전달로 어차피 턴이 열리면 미룬 보고도 함께 싣는다(급한 취소를 처리하던 PM 이 기다리던
    // 완료 보고를 못 받고 git 기록을 뒤졌다). 모드가 꺼진 프로젝트(requests 없음)는 0.2.7 그대로다.
    if (held.size && hold.requests) {
      const member = this.store.getMember(memberId);
      if (member && isPm(this.store, member)) {
        const scope = new Set(hold.requests);
        held = new Set(pending.filter(d => held.has(d.id) && d.kind === "report" && this.deliveryRequestIds([d]).some(id => scope.has(id))).map(d => d.id));
        if (held.size && pending.some(d => d.wake && !held.has(d.id))) held = new Set();
      } else if (member && member.kind === "worker" && this.store.secretaryModeOn(member.projectId)) {
        // 0.3.1 4차 확인(새 문제 2, 12-21 A-n2): 비서 모드 팀장이 결재를 연 뒤 PM 이 다른 요청 일을 같은 팀장에게 맡기면 그 지시가 3분 미뤄졌다
        // (대표 요청 → 완료 소식 228초). 다른 요청의 지시는 미루지 않는다. 결재를 연 턴의 요청 지시와 요청이 없는 전달은 0.2.7 그대로 미룬다.
        const scope = new Set(hold.requests);
        held = new Set([...held].filter(id => {
          const d = pending.find(item => item.id === id)!;
          const requests = d.kind === "instruction" ? this.deliveryRequestIds([d]) : [];
          return !requests.length || requests.some(request => scope.has(request));
        }));
      }
    }
    if (held.size && !hold.timer && !this.closed) {
      hold.timer = setTimeout(() => { hold.timer = null; void this.pump(memberId); }, Math.max(hold.until - Date.now(), 1));
      hold.timer.unref?.();
    }
    return held;
  }

  /** 0.2.7 묶음 1: 턴이 끝날 때, 그 턴에서 올린 결재가 열려 있으면 다른 일을 잠깐 미루기 시작한다(askHeld). */
  private beginAskHold(memberId: string, rt: Runtime, turn: Turn | null): void {
    if (rt.askHold?.timer) clearTimeout(rt.askHold.timer);
    rt.askHold = null;
    const open = [...(turn?.askedDecisionIds ?? [])].filter(id => this.store.getDecision(id)?.status === "open");
    if (!open.length) return;
    // 3차 실측 N2: 비서 모드 PM 이면 그 결재를 연 턴이 다루던 요청(askHeld 가 그 요청의 보고만 미룬다).
    const member = this.store.getMember(memberId);
    // 0.3.1 4차 확인(새 문제 2): 비서 모드 팀장도 같다(askHeld 가 다른 요청의 지시는 미루지 않는다).
    const requests = member && (isPm(this.store, member) || member.kind === "worker" && this.store.secretaryModeOn(member.projectId)) ? this.deliveryRequestIds(turn?.deliveries ?? []) : null;
    rt.askHold = { ids: open, until: Date.now() + this.timings.askHoldMs, timer: null, ...(requests ? { requests } : {}) };
  }

  /**
   * 3차 실측 N2·N3·N12: 이 전달들이 실은 비서 요청 id. PM 이 받은 요청 전달(머리 '[비서 요청 … #rq_…]'), 팀장 지시(요청 링크), 팀장의 완료·막힘 보고
   * (그 보고 글로 적힌 요청 링크). 요청 표가 없거나 읽지 못하면 빈 목록(모드가 꺼진 프로젝트에는 이런 전달이 없다).
   */
  private deliveryRequestIds(deliveries: readonly Delivery[]): string[] {
    if (!deliveries.length) return [];
    try {
      const book = secretaryBook(this.store);
      if (!book.available()) return [];
      const ids = new Set<string>();
      for (const d of deliveries) {
        const head = d.kind === "request" ? REQUEST_DELIVERY_HEAD.exec(d.text) : null;
        if (head) ids.add(head[1]!);
      }
      for (const link of book.linksByDeliveries(deliveries.filter(d => d.kind === "instruction").map(d => d.id))) ids.add(link.requestId);
      const reports = deliveries.filter(d => d.kind === "report" && d.refType === "message" && !!d.refId).map(d => d.refId!);
      if (reports.length) {
        const rows = this.store.db.query("SELECT DISTINCT request_id FROM owner_request_links WHERE report_message_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(reports)) as { request_id: string }[];
        for (const row of rows) ids.add(row.request_id);
      }
      return [...ids];
    } catch { return []; }
  }

  private sendablePending(memberId: string): Delivery[] {
    const pending = this.apiRecovery.prioritize(memberId, this.store.listSendablePending(memberId));
    // 재시작으로 끊긴 일의 이어가기 글은 기다리던 다른 전달보다 먼저, 혼자 나간다(끊긴 일을 정리한 뒤 새 일).
    const wake = this.store.getRestartWake(memberId);
    if (!wake?.resumeId) return pending;
    const resume = pending.find(d => d.id === wake.resumeId);
    if (resume) return [resume];
    if (wake.state === "resumed" && !["queued", "held", "delivering"].includes(this.store.getDelivery(wake.resumeId)?.status ?? "")) this.store.setRestartWake(memberId, null);
    return pending;
  }

  /**
   * 직원 한 명의 대기열을 한 번 민다. return 마다 그 까닭을 판정으로 남긴다(judged, E3): 화면의 대기 사유는 그 판정만 읽는다.
   * 오래 걸리는 단계(다시 열기·새로 띄우기·설정 적용·보내기)는 들어갈 때 판정을 남긴다. 그동안 화면이 앞 판정을 보여 주지 않게.
   */
  private async pumpOnce(memberId: string): Promise<void> {
    let member = this.store.getMember(memberId);
    if (!member) return;
    if (member.origin === "manual") {
      const pending = this.store.listPending(memberId);
      if (pending.some((d) => d.wake) || this.store.listUnreceivedAnswers(memberId).length > 0) {
        this.memberFlows.wakeInbox(memberId);
      }
      // 서버가 넣어 줄 수 없는 세션이다. 왜 안 가는지 화면에 보여 준다.
      for (const d of this.store.listPending(memberId)) {
        if (d.refType === "message" && d.refId && !this.store.getMessage(d.refId)?.deliveryNote) {
          this.store.setMessageDelivery(d.refId, "queued", `${member.name}이 wait 를 부르면 전달됩니다`);
        }
      }
      return this.judged(memberId, ["working", "waiting"].includes(this.store.requireMember(memberId).status) ? "manual_busy" : "manual_idle");
    }
    const project = this.store.requireProject(member.projectId);
    let outageHold = this.apiRecovery.holdReason(memberId);
    // 이어가기를 포기해 멈춰 둔 직원에게 대표가 새로 말을 걸었다. 장애가 끝난 뒤라면 그 말은 보낸다.
    if (outageHold === "api_outage" && this.apiRecovery.releaseForOwnerInput(memberId, this.store.listPending(memberId))) outageHold = this.apiRecovery.holdReason(memberId);
    if (outageHold) {
      const waiting = this.store.listPending(memberId), spoke = outageHold === "usage_limit" && member.kind === "secretary" && waiting.some(d => d.status === "queued" && isOwnerChat(d));
      for (const d of waiting) if (!heldAsleep(member, d)) this.hold(d, outageHold);
      if (spoke) this.aiAuto.ownerSpoke(member);
      return this.judged(memberId, outageHold);
    }
    // 0.5.0: 쓸 수 없는 모델이라 멈췄다. 모델·계정이 바뀔 때까지 글을 보관한다(또 거절당하러 보내지 않는다).
    if (this.refusals.holds(member)) {
      if (member.lastError !== MODEL_REFUSED_NOTE && !["asleep", "offline"].includes(member.status)) this.store.patchMember(memberId, { lastError: MODEL_REFUSED_NOTE });
      for (const d of this.store.listPending(memberId)) if (!heldAsleep(member, d)) this.hold(d, "model_refused");
      return this.judged(memberId, "model_refused");
    }
    member = this.store.requireMember(memberId);
    // 잠든 채 장애가 끝난 팀장이 깨어났다. 끊긴 일의 이어가기 글을 먼저 넣는다.
    if (member.status !== "asleep" && member.status !== "offline") this.apiRecovery.resumeWoken(member);
    let pending = this.store.listPending(memberId);
    if (member.backend && member.backend !== "core" && (member.sessionId || member.paneId)) {
      for (const d of pending) this.hold(d, "legacy_session");
      return this.judged(memberId, "legacy_session");
    }
    // Previously attempted entries must be inspected, including legacy held rows.
    for (const d of pending) if (d.attempts > 0 && !this.deliveryRecovery.requeueRejected(d.id) && this.store.getDeliveryRecovery(d.id)?.phase === "none") this.deliveryRecovery.beginRecovery(d.id);
    pending = this.sendablePending(memberId);
    if (this.recovering || this.configWrites.has(memberId) || this.terminal.terminalMutations.has(memberId) || this.pendingLifecycle(memberId)) return this.judged(memberId, "session_busy");
    if (this.store.inputState(memberId).lease) { this.deferCoreCompact(member, "manual_control"); return this.judged(memberId, "manual_control"); }
    // Expiry/replacement can be discovered by the runner/store before the socket timer.
    // Fence every delivery until old control attaches have detached and restored core.
    if (member.backend === "core" && this.terminal.terminalLeaseListeners.size) {
      await this.pumpWait(memberId, "lease_cleanup", () => Promise.all([...this.terminal.terminalLeaseListeners].map(ended => ended(memberId, null))));
    }
    this.workMeasure?.segment("pump");
    if (this.store.inputState(memberId).lease) return this.judged(memberId, "manual_control");
    if (this.terminal.terminalMutations.has(memberId)) return this.judged(memberId, "session_busy");
    if (member.backend === "core" && member.statusObservation && member.statusObservation.ownership !== "verified" && !(member.status === "offline" && member.statusObservation.error?.code === "no_owned_terminal")) return this.judged(memberId, "ownership_unverified");
    const openRuns = member.backend === "core" ? this.store.listPendingExecutions().filter(run => run.memberId === memberId && run.identity.sessionGeneration === this.store.memberRevisions(memberId).sessionGeneration) : [];
    // 끝나지 않은 실행 기록이 남았다. 받았는지 모르는 봉투(넣는 중·결과 모름)면 수신 확인 중이고, 받은 뒤면 일하는 중이다.
    if (openRuns.length && !this.runtime(memberId).turn) return this.judged(memberId, openRuns.some(run => run.phase === "starting" || run.phase === "unknown") ? "receipt_check" : this.busyVerdict(member, "pending_run"));
    if (this.controlFenced(member)) return this.judged(memberId, "control_unknown");
    if (this.deliveryRecovery.fenced(memberId)) return this.judged(memberId, "receipt_check");
    const rt = this.runtime(memberId);
    // 설정을 바꿔 다시 여는 데 실패한 직원. 세션이 살아 있으면(멈추지 못했거나 재결합으로 돌아왔으면) 옛 설정으로 계속 일하고
    // 설정은 다음 기동 때 맞춘다. 꺼져 있으면 곧바로 다시 열기를 되풀이하지 않고 간격을 두되, 영영 막지는 않는다.
    const deferred = this.store.deferredMemberConfig(memberId);
    const configFailed = !!deferred?.failed && deferred.signature === JSON.stringify(this.desiredConfig(member));
    if (configFailed && (member.status === "offline" || member.status === "asleep")) {
      const retryAt = (Date.parse(deferred!.failedAt ?? "") || 0) + this.timings.configRetryMs * ((deferred!.attempts ?? 1) > 1 ? 5 : 1);
      if (Date.now() < retryAt) {
        for (const d of pending) if (!(d.status === "held" && d.holdReason === "asleep")) {
          if (!(d.status === "held" && d.holdReason === "offline")) this.store.markHeld(d.id, "offline");
          if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "held", REOPEN_RETRY_NOTE);
        }
        if (pending.some(d => d.wake)) this.scheduleRetry(memberId, rt, retryAt);
        return this.judged(memberId, "retry_wait");
      }
    }
    this.reconcileCoreCompact(member);
    if (this.coreCompactFenced(member)) return this.judged(memberId, "compacting");
    if (rt.closing) return this.judged(memberId, "session_busy"); // 닫는 중에 다시 열면 명부 밖 칸이 남는다.
    if (this.settingsWriting) return this.judged(memberId, "session_busy"); // 설정 적용이 끝나면 다시 민다.
    if (rt.starting) return this.judged(memberId, "waking"); // 다 뜨면 다시 민다.
    const due = this.retryDue(member);
    if (Date.now() < Math.max(rt.holdUntil, due)) {
      this.scheduleRetry(memberId, rt, Math.max(rt.holdUntil, due));
      return this.judged(memberId, "retry_wait");
    }

    // 보관 중에는 아무도 깨우지 않는다. 꺼낼 때 onProjectPatched 가 다시 민다.
    if (project.archived || this.archiving.has(project.id)) {
      for (const d of pending) if (d.status === "queued") this.hold(d, "archived");
      return this.judged(memberId, "archived");
    }
    if (!project.runnerEnabled) {
      for (const d of pending) if (!heldAsleep(member, d)) this.hold(d, "runner_disabled");
      return this.judged(memberId, "runner_off");
    }
    // 0.5.0: 비서가 곧 다른 AI 로 바뀐다. 하던 턴만 마치고, 새 글은 바뀐 뒤에 넣는다.
    if (member.kind === "secretary" && this.aiAuto.holdsTurn(project.id) && !this.isBusy(member)) {
      for (const d of pending) if (d.status === "held" && !heldAsleep(member, d)) this.requeue(d);
      return this.judged(memberId, "session_busy");
    }
    // 세션이 없거나 잠들었으면 새로 연다: 전역 실행 방식을 따른다. 살아 있는 세션은 시작한 실행기로 계속 다룬다.
    const opening = member.status === "asleep" || member.status === "offline" || (!member.sessionId && !member.paneId);
    let runner = this.runners.get(opening ? this.store.effectiveBackend() : this.backendOf(member));
    if (!runner) {
      for (const d of pending) if (!heldAsleep(member, d)) this.hold(d, "backend_down");
      return this.judged(memberId, "runner_off");
    }

    // 0.4.0: 쓸 AI 가 없거나 잇달아 뜨지 못한 비서다. 늘어나는 간격이 지날 때까지 다시 띄워 보지 않는다(새로 온 대표의 글이 있으면 바로 본다).
    if (opening && member.kind === "secretary" && this.secretaryGate.waiting(project.id, pending.some(d => d.kind === "user_message" && d.wake && d.status === "queued"))) {
      const held = pending.filter(d => !(d.status === "held" && d.holdReason === "asleep"));
      if (!this.holdForSecretary(project.id, held)) for (const d of held) this.hold(d, "backend_down");
      return this.judged(memberId, "retry_wait");
    }

    // 0.4.0: 업데이트로 비서가 생긴 바로 뒤에는 소식 때문에 뜨는 비서를 한 번에 하나로 줄인다(flows/adoption.ts).
    const shut = member.status === "asleep" || member.status === "offline";
    if (member.kind === "secretary" && (shut || !member.sessionId && !member.paneId) && pending.some(d => d.wake && !(shut && d.status === "held" && d.holdReason === "asleep")) && !this.adoption.mayOpen(member, pending)) {
      this.scheduleRetry(memberId, rt, Date.now() + 1_000);
      return this.judged(memberId, "waking");
    }

    let opened = false;
    if (member.status === "asleep" || member.status === "offline") {
      // 잠들 때 보류된 것만 있으면 깨우지 않는다. 새 깨움이 와야 함께 나간다.
      const wakes = pending.some((d) => d.wake && !(d.status === "held" && d.holdReason === "asleep"));
      if (!wakes) return this.judged(memberId, "asleep_hold");
      if (this.quickExitHeld(member, rt, pending)) return this.judged(memberId, "retry_wait");
      rt.pumpStage = "reopen";
      this.judged(memberId, "waking");
      const reopened = await this.reopen(member);
      if (!reopened) {
        // 실패한 설정으로 다시 여는 것이 또 실패했다. 다음 시도는 더 멀리 둔다.
        if (configFailed && this.store.getMember(memberId)) this.store.deferMemberConfig(memberId, deferred!.signature, true);
        if (member.kind === "secretary" && this.holdForSecretary(project.id, pending)) return this.judged(memberId, "retry_wait");
        for (const d of pending) this.hold(d, member.status === "offline" ? "offline" : "backend_down");
        return this.judged(memberId, member.status === "offline" ? "reopen_failed" : "runner_off");
      }
      member = reopened;
      runner = this.runnerOf(member);
      this.checkAwakeLimit(member.projectId);
      opened = true;
      if (this.apiRecovery.resumeWoken(member)) pending = this.sendablePending(memberId);
    }

    // 턴 도중 승인 창에 걸려도 보류로 보여 준다. isBusy 보다 먼저 본다(§6).
    if (member.status === "blocked") {
      this.deferCoreCompact(member, "blocked");
      for (const d of pending) this.hold(d, "blocked");
      // K(E2) 합치기: 결재함에 도구 승인 카드가 열려 있으면 그 판정으로 남긴다(앱에는 같은 approval).
      return this.judged(memberId, this.toolPermissions.waiting(memberId) ? "tool_permission" : "approval");
    }
    if (this.isBusy(member)) {
      this.deferCoreCompact(member, "working");
      // 0.4.0(S1): 하던 일을 멈추지 않고 전할 글이 있으면 다음 도구가 끝날 때 훅이 가져가게 표시한다(켠 프로젝트의 Claude 팀장만).
      this.interject.markInterject(memberId);
      const urgent = pending.filter((d) => d.urgent);
      // 일하는 중이라는 판정은 긴급을 넣기 전에 남긴다(넣는 동안 화면이 앞 판정을 보여 주지 않게).
      // 도구 승인 카드가 열려 있으면 CLI 는 승인 창 앞이다(창을 blocked 로 알리지 않는 CLI 라도): 일하는 중이 아니라 승인 대기로 보인다. 동작은 같다.
      this.judged(memberId, this.toolPermissions.waiting(memberId) ? "tool_permission" : this.busyVerdict(member, "busy"));
      // core 는 돌고 있는 턴에 끼워 넣을 수 없다(interjects=false). 끝나면 묶어서 나간다.
      // 0.2.7 묶음 1: 대표 원문을 실은 급한 지시는 넣을 때(flows/member.ts assign) 하던 턴을 멈추게 한다('하던 턴 멈추고 넣기'). 펌프는 턴 끝을 기다린다.
      if (urgent.length > 0 && this.interjects(runner)) { rt.pumpStage = "send_urgent"; await this.sendUrgent(member, project, runner, urgent); }
      // 0.3.1(C2·C3): 비서 모드의 비서면 소식 턴 다시 묶기·꼬리 끊기를 본다(모드가 꺼진 프로젝트·팀장·총괄은 그대로 턴 끝을 기다린다).
      if (member.kind === "secretary") this.secretaryTurns.secretaryBusy(member, rt, pending);
      return;
    }

    // 뒤 작업만 남은 Claude(핫픽스 C)는 전달은 받지만, 다시 열거나(설정 적용) 압축하면 그 작업이 죽거나 끝을 확인할 수 없다. 그 작업이 끝난 뒤로 미룬다.
    // 0.2.11: 백그라운드 터미널이 남은 Codex 0.172(쉬는 중)도 다시 열면 그 프로그램이 죽는다. 설정 적용(새 판 적용 포함)만 미룬다(압축은 프로세스를 끝내지 않는다).
    const lingering = this.claudeLingering(member);
    const reopenHeld = lingering || this.codexIdleLingering(member) !== null || (rt.commandsHeldUntil ?? 0) > Date.now();
    // 쉬는 동안 바뀐 설정을 먼저 맞춘다. 일을 넣고 나면 턴이 끝날 때까지 못 맞춘다.
    // 0.3.2 점검: 할 일이 없는 세션은 한 번에 CONFIG_REOPEN_LIMIT 개까지만 다시 연다. 직급 기본 모델 하나를 바꿨을 때 쉬는 팀장 수십 명이
    // 한꺼번에 닫혔다 열려 Mac 이 멎을 만큼 무거웠다. 깨우는 글이 기다리면 줄을 서지 않는다. 앞 세션이 끝나면 다음을 민다.
    let configDue = !!runner.applyConfig && (this.configPending(member) || this.refusals.relaunch(memberId)) && !reopenHeld;
    this.configQueue.delete(memberId);
    if (configDue && this.configReopening.size >= CONFIG_REOPEN_LIMIT && !pending.some((d) => d.wake)) { this.configQueue.add(memberId); configDue = false; }
    if (configDue) {
      // 재실측 문제 9: 비서 모드를 켜거나 꺼 PM ↔ 총괄 지침이 바뀌었는데 막 띄운 CLI 가 아직 아무 상태도 알리지 않았다(폴더 신뢰 창 전 등). 지금 끝내기는
      // 'Resolve the current CLI turn/dialog' 로 거절되고, 예전에는 그 한 번으로 설정 적용을 포기해 PM 이 총괄 지침으로 남았다(12-21 bench-A 프로젝트 만들고
      // 0.14초 뒤 비서 켜기). 준비를 알릴 때까지 기다린다(쉬는 중 알림·이 재시도가 다시 민다). 띄운 뒤 inputBusyLimitMs 가 지나면 예전 길(시작 지연 막힘)로 간다.
      if (this.roleSwitchPending(member) && this.launchUnsettled(member, runner, rt)) {
        this.scheduleRetry(memberId, rt, Date.now() + this.timings.retryMs);
        return this.judged(memberId, "waking");
      }
      rt.pumpStage = "sync_config";
      this.judged(memberId, "session_busy");
      this.configReopening.add(memberId);
      let synced = false;
      try { synced = await this.syncConfig(member, rt); }
      finally {
        this.configReopening.delete(memberId);
        // 기다리던 것을 모두 밀어 본다(자리가 없으면 다시 줄에 선다). 하나만 밀면 그것이 그사이 일하기 시작했을 때 줄이 끊긴다.
        const waiting = [...this.configQueue];
        this.configQueue.clear();
        if (!this.closed) for (const id of waiting) void this.pump(id);
      }
      if (!synced) return this.judged(memberId, rt.holdUntil > Date.now() ? "retry_wait" : "config_failed");
      member = this.store.requireMember(memberId);
    }

    // 0.3.1(C3 준비 턴, 설정 상수 prepTurn)·재실측 문제 14: 방금 띄운 Gemini 비서면 보이지 않는 준비 턴 글을 줄 세운다(띄울 때마다 한 번, 기다리는 깨우는 글이 없을 때만).
    // 아직 넣지 않은 준비 턴 글 옆에 대표 글·소식이 기다리면 준비 턴은 거둔다(그 글이 agy 첫 입력 비용을 치른다).
    if (this.secretaryTurns.secretaryChatOn(member) && (this.secretaryTurns.takeSecretaryPrep(member, rt) || this.secretaryTurns.dropSupersededPrep(memberId))) pending = this.sendablePending(memberId);
    // 0.2.7 묶음 1(점검 D1-2·D3-2): 방금 결재를 올리고 턴을 끝낸 팀장이면 급하지 않은 다른 일은 잠깐 미룬다(답이 그 일의 긴 턴 뒤로 밀리지 않게).
    const asking = this.askHeld(memberId, rt, pending);
    const hasWake = pending.some((d) => d.wake && !asking.has(d.id));
    if (!hasWake && rt.compactRequest === null) {
      for (const d of pending) if (d.status === "held") this.requeue(d);
      return this.judged(memberId, asking.size ? "ask_hold" : "no_wake");
    }

    // 상한 검사와 자리 잡기(rt.turn) 사이에 await 가 끼면 상한을 넘을 수 있어 세션부터 마련한다.
    if (!member.sessionId && !member.paneId) {
      let failure: Error | null = null;
      const current = member;
      runner = this.openRunner(current);
      const started = (async () => {
        try {
          const sent = this.desiredConfig(current);
          const result = await this.startManaged(current, project, false);
          this.applyStarted(current.id, result, sent);
        } catch (e) {
          failure = e as Error;
        } finally {
          rt.starting = null;
        }
      })();
      rt.starting = started;
      rt.pumpStage = "start_session";
      this.judged(memberId, "waking");
      await started;
      if (failure) {
        if ((failure as Error) instanceof SecretaryNeedsAi) {
          this.holdForSecretary(project.id, pending);
          return this.judged(memberId, "retry_wait");
        }
        this.store.patchMember(member.id, { lastError: (failure as Error).message });
        for (const d of pending) this.hold(d, "backend_down");
        return this.judged(memberId, "runner_off");
      }
      member = this.store.requireMember(member.id);
      opened = true;
    }

    // 아직 준비를 보고하지 않은 core CLI(방금 띄웠거나 상태 보고 전)는 입력을 받지 못한다. 지금 넣으면 거절 기록만 쌓여
    // 그 직원의 대기열이 통째로 미뤄진다. 준비 신호(idle)가 다시 밀고, 안 오면 조금 뒤 다시 본다.
    const observedState = runner instanceof CoreRunner ? runner.observationState(member.id)?.state : undefined;
    if (runner instanceof CoreRunner && (opened || observedState !== undefined) && !["idle", "done", "error"].includes(observedState ?? "")) {
      rt.pumpStage = "await_ready";
      // 끝내 준비를 보고하지 않는 CLI(로그인 요구, 이어 열기 선택 창 등)는 사유 없이 대기로만 남았다. 오래 이어지면 막힘으로 드러낸다(준비 신호가 오면 풀린다).
      if (opened || rt.readySince === null) rt.readySince = Date.now();
      if (Date.now() - rt.readySince >= this.timings.inputBusyLimitMs) {
        rt.readySince = null;
        // 한 번도 준비를 알리지 않은 CLI 다. 승인 창이라고 단정하지 않고 '시작이 늦어짐'으로 알린다.
        this.markBlocked(member, runner.observationState(member.id)?.turn ? undefined : "start_not_ready");
        for (const d of pending) this.hold(d, "blocked");
        return this.judged(memberId, "approval");
      }
      this.scheduleRetry(memberId, rt, Date.now() + this.timings.retryMs);
      return this.judged(memberId, "waking");
    }
    rt.readySince = null;

    // D2-7: 쉬는 중을 알렸어도 화면에서 입력칸을 아직 알아볼 수 없다(Codex 는 쉬는 중을 알린 뒤 입력칸을 그리기 전이 있다). 지금 넣으면 실행기가
    // 같은 화면 판독으로 거절해 실패 실행 기록만 쌓이고 시도 수가 는다(11-15 새 팀장: 4번 실패 뒤 18초 만에 전달). 입력칸이 보이면 실행기가
    // input_ready 로 다시 민다(화면 근거). 오래 이어지면 예전처럼 '입력칸에 넣지 못함'으로 보류한다(입력·Enter 는 보내지 않는다).
    if (runner instanceof CoreRunner && runner.composerUnidentified(member.id)) {
      rt.pumpStage = "await_ready";
      rt.composerWaitSince ??= Date.now();
      if (Date.now() - rt.composerWaitSince >= this.timings.inputBusyLimitMs) {
        rt.composerWaitSince = null;
        for (const d of pending) this.hold(d, "input_busy");
        return this.judged(memberId, "input_hold");
      }
      this.scheduleRetry(memberId, rt, Date.now() + this.timings.inputBusyRetryMs);
      return this.judged(memberId, "waking");
    }
    rt.composerWaitSince = null;

    // 0.2.14: 총괄·본사 AI(대표와 말하는 쪽)는 동시 실행 상한에 걸지 않고 세지도 않는다. 12-18 라이브: 팀장 9명이 상한 9를 다 써서
    // 총괄 다섯이 대표 글을 받지 못했다(한 프로젝트에서 24건, 46분). 자리가 나도 줄 선 팀장들이 먼저 가져갔다.
    // 0.3.0(W9): 작업본을 확인·맞추는 중(띄우기 앞 준비, 미뤄 둔 ff)인 팀장에게는 턴을 시작하지 않는다. 기록 없는 팀장은 늘 거짓이다.
    if (rt.worktreeHold) {
      this.scheduleRetry(memberId, rt, Date.now() + this.timings.retryMs);
      return this.judged(memberId, "waking");
    }
    const used = this.activeAutomaticTurns(), limit = this.store.getSettings().maxConcurrentTurns;
    if (!isLeadKind(member.kind) && used >= limit) {
      this.waiting.add(memberId);
      for (const d of pending) if (d.status === "held") this.requeue(d);
      return this.judged(memberId, "run_limit", { used, limit });
    }
    // 0.3.1(C3·L7): 비서는 깨우는 글 앞에서 압축하지 않는다(대표가 기다린다). 쉬는 때 더 낮은 기준으로 한다(idleCompact).
    const autoCompact = hasWake && member.kind !== "secretary" && !rt.skipCompact && !lingering && this.autoCompactDue(member);
    if (autoCompact) this.queueCoreCompact(member, "auto", this.compactFocus(member));
    if ((rt.compactRequest !== null && !lingering) || autoCompact) {
      rt.pumpStage = "compact";
      this.judged(memberId, "compacting");
      await this.beginCompact(member, project, runner, rt, rt.compactRequest ?? this.compactFocus(member));
      return;
    }
    if (!hasWake) return this.judged(memberId, asking.size ? "ask_hold" : "no_wake");

    // 0.3.1(C2 모으기): 비서 모드의 비서가 받는 대표 글은 펌프 전에 잠깐(마지막 글 + 0.6초, 다시 묶은 글이면 1.8초, 첫 글부터 최대 6초) 모아 한 봉투로 넣는다(연달아 보낸 글이
    // 따로 답해지고 요청이 갈라지던 T03). 모드가 꺼진 프로젝트·PM·팀장 직접 글은 모으지 않는다(지금 그대로 곧바로).
    const secretaryChat = this.secretaryTurns.secretaryChatOn(member);
    // 재실측 문제 14: 준비 턴이 장애·한도로 끊긴 뒤의 이어가기 글뿐이면 그 이어가기도 준비 턴으로 넣는다(resumesPrep).
    // 0.4.0: 끊긴 아침 브리핑의 이어가기도 같다. 브리핑은 그 뒤 틱이 새 사실로 다시 넣는다.
    const cutBriefing = secretaryChat ? this.openers.resumes(member, this.sendablePending(memberId)) : null;
    const resumePrep = secretaryChat && (!!cutBriefing || this.secretaryTurns.resumesPrep(member, this.sendablePending(memberId)));
    const prepTurn = secretaryChat && (resumePrep || (!this.secretaryTurns.dropSupersededPrep(memberId) && this.sendablePending(memberId).some(isPrepTurn)));
    if (secretaryChat && !prepTurn) {
      const waiting = this.sendablePending(memberId);
      const again = this.secretaryTurns.chat.gatherMs > 0 && waiting.some(d => isOwnerChat(d) && this.secretaryTurns.ownerRestarted(d.refId!));
      const due = gatherDeadline(waiting, again ? Math.max(this.secretaryTurns.chat.gatherMs, this.secretaryTurns.chat.regatherMs) : this.secretaryTurns.chat.gatherMs, this.secretaryTurns.chat.gatherMaxMs);
      if (due !== null && due > Date.now()) {
        this.scheduleRetry(memberId, rt, due);
        return this.judged(memberId, "gathering");
      }
    }

    const turn: Turn = { kind: "work", text: "", interrupted: false, startedAt: new Date().toISOString(),
      ...(secretaryChat ? { secretary: { acted: false, answeredAt: null, lastToolAt: Date.now(), toolsInFlight: 0, acting: 0, tailTimer: null, restarting: false, newsCopies: null, prep: prepTurn, retry: false } } : {}) };
    rt.turn = turn;
    this.noteTurnStart(member, rt, turn);
    if (rt.wantParallel !== null && !lingering) {
      rt.pumpStage = "parallel";
      const go = await this.applyParallel(member, project, runner, rt, this.store.listPending(memberId));
      if (!go || this.store.requireMember(memberId).status === "asleep") {
        rt.turn = null;
        this.releaseSlots();
        // 병렬 설정을 바꾸지 못해 일을 미뤘다. 미룬 까닭(잠듦·승인 창·결과 모름·장애·재시도 시각)을 그대로 남긴다.
        const after = this.store.requireMember(memberId), hold = this.apiRecovery.holdReason(memberId);
        return this.judged(memberId, after.status === "asleep" ? "asleep_hold" : after.status === "blocked" ? "approval" : this.controlFenced(after) ? "control_unknown"
          : hold ?? (Math.max(rt.holdUntil, this.retryDue(after)) > Date.now() ? "retry_wait" : "parallel_failed"));
      }
    }

    // 0.4.0(S6): 턴이 파일을 바꾸기 전에 지금 상태를 저장한다(켠 프로젝트의 팀장만, 짧은 상한). 기다리는 사이 바뀐 것은 아래에서 다시 본다.
    // 저장하지 않았어도(git 저장소가 아님) 기다린 것은 같으므로, 저장했는지가 아니라 불렀는지로 다시 본다.
    const saves = member.kind === "worker" && flowOn(this.store, member.projectId, "checkpoints"), checkpoint = saves ? await this.checkpoints.begin(member) : null;
    const dropCheckpoint = () => { if (checkpoint) this.checkpoints.discard(checkpoint); };
    if (saves && (this.closed || rt.turn !== turn || this.store.getMember(memberId)?.status === "asleep")) {
      dropCheckpoint();
      if (rt.turn === turn) rt.turn = null;
      this.releaseSlots();
      return this.judged(memberId, "asleep_hold");
    }

    // 병렬 설정을 바꾸는 사이 답이 왔거나 기다림이 끝났을 수 있다. 미룰 것을 다시 본다.
    const sendable = this.sendablePending(memberId), later = this.askHeld(memberId, rt, sendable);
    let fresh = this.dropChangedSources(sendable.filter(d => !later.has(d.id)));
    if (!fresh.some(d => d.wake) || this.retryDue(member) > Date.now()) {
      dropCheckpoint();
      rt.turn = null;
      this.releaseSlots();
      return this.judged(memberId, fresh.some(d => d.wake) ? "retry_wait" : later.size ? "ask_hold" : "no_wake");
    }
    fresh = this.ownerFlows.refreshScheduled(member, this.tidyWaitingNotices(member, fresh));
    // 0.2.7 묶음 5 검토: 깨어 있는 동안 바뀐 대표 상시 규칙(압축 뒤 다시 알릴 목록 포함)은 대기열에 미리 두지 않고, 실제로 봉투를 보낼 이때 한 건으로 만들어 싣는다.
    // 재시작으로 끊긴 일의 이어가기 글은 혼자 나가므로(sendablePending) 그 봉투에는 싣지 않는다.
    const resumeId = this.store.getRestartWake(memberId)?.resumeId;
    if (!resumeId || !fresh.some(d => d.id === resumeId)) {
      const notice = takeRuleNotice(this.store, member);
      if (notice) fresh = [...fresh, notice];
      const memory = takeMemoryNotice(this.store, member);
      if (memory) fresh = [...fresh, memory];
      // 0.3.5: PM 의 봉투에는 아무도 하고 있지 않은 항목을 바뀐 때만 한 줄로 싣는다(이것 때문에 깨우지 않는다).
      const openItems = takeOpenItemsNotice(this.store, member, fresh);
      if (openItems) fresh = [...fresh, openItems];
      // 0.5.0: 일을 나눌 PM 에게 이 Mac 이 바쁠 때만 한 줄.
      const mac = takeMacNotice(this.store, member, fresh);
      if (mac) fresh = [...fresh, mac];
    }
    // real-cli-2 P5: Claude 의 압축을 '중단'으로 끊은 뒤 처음 넣는 봉투에는 맨 앞에 그 사실을 밝히는 한 줄을 싣는다. 앞 봉투가 거절돼 대기열에 남은 그 글도,
    // 이어가기 글이 혼자 나가는 봉투(sendablePending)에도 싣는다 — 끊긴 압축 바로 뒤의 입력이 무엇이든 그 앞에 서야 한다.
    try { this.takeCompactStopNotice(memberId); } catch (e) { console.warn(`[compact] ${memberId}: 압축 중단 안내를 만들지 못했습니다:`, (e as Error).message); }
    const stopNotices = this.store.listSendablePending(memberId).filter(isCompactStopNotice);
    if (stopNotices.length) fresh = [...stopNotices, ...fresh.filter((d) => !isCompactStopNotice(d))];
    // 0.3.1(C2·C3·C4·C6): 비서 모드의 비서 봉투. 준비 턴이면 그 글만, 아니면 이미 대표에게 전한 소식 항목을 빼고(겹침 막기) 맨 앞에 이어받기·판 요약을 붙인다.
    let preface: EnvelopePreface | null = null;
    if (secretaryChat) {
      const current = this.store.requireMember(memberId);
      // 3차 실측 N11: 설정 바꾸기 인계 글('board 로 확인하고 계속하세요')은 준비 턴('아무 도구도 부르지 말고')에 싣지 않는다. 줄에 남아 다음 대표 글 봉투로 간다.
      if (prepTurn) fresh = fresh.filter(d => isPrepTurn(d) || (resumePrep && d.wake && d.kind === "system") || (!d.wake && !(d.kind === "system" && isConfigHandoff(d.text))));
      // 0.5.0: 이어받을 것이 있으면 준비 턴에 미리 읽힌다. 대표의 다음 말은 가벼운 봉투로 간다. 끊긴 브리핑을 잇는 턴에는 싣지 않는다(그 뒤의 봉투가 싣는다).
      if (prepTurn && !cutBriefing) preface = this.secretaryTurns.secretaryPreface(current, fresh, true);
      if (!prepTurn) {
        const envelope = fresh;
        fresh = fresh.filter(d => !isPrepTurn(d) && trimHandledNews(this.store, current, d) && this.openers.keep(d, envelope)).map(d => d.kind === "news" ? this.store.getDelivery(d.id) ?? d : d);
        // 재실측 문제 8: 다시 묶은 대표 글 사본은 새 글보다 늦게 줄 서므로 대표 글은 쓴 차례로 싣는다.
        fresh = ownerChatsInOrder(this.store, fresh);
        if (!fresh.some(d => d.wake)) {
          rt.turn = null;
          this.releaseSlots();
          return this.judged(memberId, "no_wake");
        }
        if (turn.secretary) turn.secretary.retry = fresh.some(d => this.secretaryTurns.retryCopy(d.id));
        preface = this.secretaryTurns.secretaryPreface(current, fresh);
      }
    }
    const bundled = this.apiRecovery.preservesOrder(memberId) ? fresh : orderForBundle(fresh, secretaryChat);
    const ordered = [...bundled.filter(isCompactStopNotice), ...bundled.filter((d) => !isCompactStopNotice(d))];
    turn.text = [preface?.text ?? "", preface?.talk ?? "", ...ordered.map((d) => d.text)].filter(Boolean).join("\n\n");
    rt.posted = false;
    rt.delegated = false;
    if (ordered.some(isTidy)) {
      const review = this.store.getBoardReview(project.id) ?? this.store.requestBoardReview(project.id);
      turn.boardReview = { requestedRevision: review.requestedRevision, reviewedRevision: null };
    }
    // 대표가 이 팀장을 골라 보낸 글이 있는가. 전달 글의 '[대표 직접]' 표지(사람과 AI가 읽는 글)가 아니라 원본 메시지의 받는 사람으로 가른다.
    rt.direct = ordered.some((d) => d.kind === "user_message" && d.refType === "message" && !!d.refId && this.store.getMessage(d.refId)?.targetMemberId === d.memberId);
    turn.deliveries = ordered;
    if (checkpoint) this.checkpoints.label(checkpoint, turnLabel(ordered));
    const current = this.store.requireMember(memberId);
    let result: SendResult;
    rt.pumpStage = "send";
    this.judged(memberId, "sending");
    try { result = await this.sendEnvelope(current, project, runner, ordered, false, preface); }
    catch (error) {
      if (rt.turn === turn) rt.turn = null;
      this.releaseSlots();
      throw error;
    }
    if (result.ok) { if (checkpoint) this.checkpoints.entered(checkpoint); preface?.commit(); if (cutBriefing) this.openers.resumed(cutBriefing); }
    if (!result.ok) {
      if (rt.turn === turn) rt.turn = null;
      // 넣었는지 모르는 결과는 전달 확인이 맡는다(수신 확인 중).
      if (["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown")) dropCheckpoint();
      const failed: PumpVerdictCode = ["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown") ? this.onSendFailed(member, rt, ordered, result) : "receipt_check";
      this.releaseSlots();
      return this.judged(memberId, failed);
    }
    this.judged(memberId, "sent");
    rt.inputBusySince = null;
    // 0.3.1(검토 engine-10): 비서 봉투의 머리(이어받기·판 요약)는 활동에 싣지 않는다(300자가 늘 '[판 요약 …'으로 차 어느 대표 글로 돈 턴인지 안 보였다).
    // 0.4.0: 대표에 대한 기억의 알림도 싣지 않는다(지운 기억의 글이 활동에 남지 않게).
    const shown = ordered.filter((d) => !isMemoryNotice(d));
    this.store.appendActivity(memberId, "turn_start", normalizeSpace(preface || shown.length < ordered.length ? shown.map((d) => d.text).join("\n\n") : turn.text).slice(0, 300));
    // 아주 빠른 턴은 send 가 돌아오기 전에 끝날 수 있다. 그때는 이미 정리되어 있다.
    if (rt.turn === turn && this.store.requireMember(memberId).status !== "asleep") this.store.patchMember(memberId, { status: "working", lastError: null, ...(this.store.requireMember(memberId).statusObservation?.error && ["network_outage", "usage_limit"].includes(this.store.requireMember(memberId).statusObservation!.error!.code) ? { statusObservation: { ...this.store.requireMember(memberId).statusObservation!, error: null } } : {}) });
    // 3차 실측 N3: 이 봉투를 넣는 동안 대표가 그 일을 취소해 멈춤을 미뤘으면 지금(봉투가 들어갔다) 한 번 더 멈춘다.
    if (rt.turn === turn && this.cancelStopRetries.has(memberId)) this.retryCancelStop(memberId);
  }

  /** 이 직원의 세션에 들어가 있어야 할 설정. */
  /**
   * 이 팀장에게 실제로 적용할 모델·effort(팀장 지정 → 직급 → CLI 기본값).
   * Gemini(Antigravity CLI)는 모델마다 받는 effort 가 다르다. 팀장의 모델 지정과 직급에서 물려받은 effort 가 맞지 않거나(예: 직급 neon·xhigh 인데
   * 팀장 모델은 flash) 모델이 없으면 effort 를 넘기지 않는다: 그대로 넘기면 agy 가 시작 전에 종료 코드 1 로 끝난다(1.5.14 실측).
   * 띄우는 값·적용 기록·명부가 모두 이 값을 쓴다. Claude·Codex 는 memberConfig 그대로다.
   */
  private memberRun(member: Pick<Member, "id" | "kind" | "cli" | "modelOverride" | "effortOverride" | "projectId">, settings: Settings): ReturnType<typeof memberConfig> {
    return this.refusals.apply(member, this.baseRun(member, settings));
  }

  /** memberRun 에서 '이 계정이 못 쓰는 모델 대신 쓰기'(model-refusal.ts)를 뺀 값. */
  private baseRun(member: Pick<Member, "kind" | "cli" | "modelOverride" | "effortOverride" | "projectId">, settings: Settings): ReturnType<typeof memberConfig> {
    // 검토 r4-4: 띄울 때 뺄 비서 기본 이름이면 지정 없이(CLI 기본) 띄운다. 저장된 지정은 그대로다.
    const config = memberConfig(this.secretaryDefaultHeld(member) ? { ...member, modelOverride: null, effortOverride: null } : member, settings.ranks, settings.codexRanks, settings.geminiRanks);
    if (member.cli !== "gemini" || config.effort === null) return config;
    return this.models.efforts("gemini", config.model).includes(config.effort) ? config : { ...config, effort: null };
  }

  /** 이 직원이 쓸 모델의 문맥 창. 띄우기 전에 알 수 있거나(이름·설정), 지금 세션에서 잰 값이다. 모르면 null. */
  private windowOf(member: Member): number | null {
    return member.contextWindow ?? knownWindow(this.desiredConfig(member).model, this.store.getSettings().contextWindows);
  }
  /** 0.5.0: 지금 대화가 그 설정의 문맥 창에 넉넉히 들어가지 않는가. 둘 가운데 하나라도 모르면 false(지금처럼 이어 연다). */
  private outgrows(member: Member, target: Member): boolean {
    const window = this.windowOf(target), measured = this.store.getContextState(member.id)?.measurement?.tokens
      ?? (member.contextPct !== null && member.contextPct !== undefined && this.windowOf(member) ? member.contextPct / 100 * this.windowOf(member)! : null);
    return !!window && !!measured && measured > window * 0.8;
  }
  private desiredConfig(member: Member): AppliedConfig {
    const settings = this.store.getSettings();
    // 직급표는 그 팀장의 CLI 것이다(Gemini 팀장이 Claude 직급의 모델 이름을 받지 않는다).
    const { model, effort } = this.memberRun(member, settings);
    const staff = staffConfig(member.cli, settings);
    // 0.2.8: 앱에서 다른 계정으로 로그인한 뒤면 그 세대. 한 번도 없었으면 칸을 두지 않는다(예전 세션의 적용 기록과 글자까지 같다).
    const account = this.accounts.accountEpoch(member.cli);
    // Gemini: auto 가 들지 않은 팀장은 대신하는 모드로 다시 연다(칸이 다르면 쉴 때 같은 대화를 이어 연다). 칸이 없으면 예전 적용 기록과 글자까지 같다.
    const geminiMode = this.geminiAutoFallback(member) ? { geminiMode: "auto-fallback" as const } : {};
    // 0.2.11: 앱에서 이 CLI 를 새 판으로 올린 뒤면 그 세대. 한 번도 없었으면 칸을 두지 않는다(예전 세션의 적용 기록과 글자까지 같다).
    const cliUpdate = this.accounts.updateEpoch(member.cli);
    // 0.2.13(Claude): 싣지 않는 개인 도구와 자동 압축 크기. Codex·Gemini 는 칸을 두지 않는다(예전 적용 기록과 글자까지 같다).
    const launch = this.claudeLaunch(member);
    const tools = this.claudeToolsSignature(launch);
    // 0.3.0: 비서 모드가 켜진 프로젝트의 총괄(PM)만 칸을 둔다(모드가 꺼진 프로젝트는 예전 적용 기록과 글자까지 같다).
    const roleMode = this.runsAsPm(member) ? { roleMode: "pm" as const } : {};
    // 0.3.0 팀장별 작업본(W8): 막기·지침(R1~R3)·Codex 인자가 달라지는 세션만 칸을 둔다(꺼진 프로젝트·비서·본사 AI 는 예전 적용 기록과 글자까지 같다).
    const worktreeRole = this.worktreeRoleOf(member);
    const talkRole = talkRoleOf(this.store, member);
    // 0.5.0: 프로젝트 폴더가 바뀌었는데 이 세션은 앞 폴더에서 떠 있다. 옮길 때까지만 칸을 둔다(flows/folder-move.ts).
    const folder = this.folders.target(member);
    return { model, effort, staffModel: staff.model, staffEffort: staff.effort, ...(account ? { account } : {}), ...geminiMode, ...(cliUpdate ? { cliUpdate } : {}),
      ...(tools !== undefined ? { tools } : {}), ...(launch.compactWindow !== undefined ? { compactWindow: launch.compactWindow } : {}), ...roleMode,
      ...(this.refusesPeers(member) ? { peerInbound: "refuse" as const } : {}), ...(worktreeRole ? { worktreeRole } : {}),
      ...(talkRole ? { talkRole } : {}), ...(folder ? { cwd: folder } : {}),
      // 0.5.0: site_login 을 받는 세션만. 고른 브라우저가 바뀌면 도구와 지침이 달라진다.
      ...(this.usesWeb(member) ? { webBrowser: choiceKey(this.chosenBrowser.choice()) } : {}) };
  }
  /** 0.5.0: site_login 과 browser 를 받는 세션인가(agent-tools.ts 와 같은 판정). */
  private usesWeb(member: Pick<Member, "kind" | "projectId">): boolean { return (member.kind === "worker" || member.kind === "conductor") && this.store.secretaryModeOn(member.projectId) && this.siteLogins.available(); }

  /**
   * 0.3.5: 다른 Claude 세션이 직접 보낸 글(SendMessage)을 거절하고 띄울 세션인가. 비서 모드가 켜진 프로젝트의 PM(Claude)뿐이다: 그 글은 묶기·'진행 보고는 깨우지 않기'를
   * 거치지 않고 PM 을 바로 깨우고, 대표가 볼 기록도 남지 않았다(12-21~23: PM 334턴 가운데 194턴이 도구 없이 끝나거나 답장뿐이었다). 모드를 끈 프로젝트는 그대로다.
   */
  private refusesPeers(member: Pick<Member, "id" | "kind" | "cli" | "projectId">): boolean {
    return member.cli === "claude" && this.runsAsPm(member);
  }

  /** 총괄을 PM 의 지침으로 띄울 때인가. 비서와 일하기 앞에 받은 대표 글을 마치는 동안은 총괄로 둔다(secretary-carry.ts staysLead). 도구 목록(agent-tools.ts)도 같은 판정이다. */
  private runsAsPm(member: Pick<Member, "id" | "kind" | "projectId">): boolean {
    return isPm(this.store, member) && !staysLead(this.store, member);
  }

  /**
   * 0.3.5: 이미 PM 이던 세션이 이번 띄우기부터 직접 글을 거절한다. 떠 있는 팀장의 지침에는 그 말이 없으니 알린다(모드를 새로 켤 때는 켜짐 안내에 같은 줄이 있다).
   * 다시 여는 길(switchProvider)은 세션을 바꾸며 적용 기록을 지우므로 그 거래에서, 잠든 PM 을 깨우는 길은 띄운 뒤(applyStarted)에 부른다.
   */
  private notePeersRefused(pm: Member, before: AppliedConfig | null, now: AppliedConfig): void {
    if (now.peerInbound && before?.roleMode === "pm" && !before.peerInbound) notePmRefusesPeers(this.store, pm);
  }

  /**
   * 0.3.0 팀장별 작업본(W8 적용 범위, R0 와 같은 조건): own = 작업본 기록(active|removing|removed)이 있는 팀장(기록 기준이라 프로젝트를 꺼도 그대로),
   * shared = 켜진 프로젝트의 그 밖 팀장, lead·lead-merge = 켜진 프로젝트의 총괄(PM 포함. pmMayMerge 면 lead-merge). 비서·본사 AI·끈 프로젝트의 공용 세션은 null.
   */
  private worktreeRoleOf(member: Pick<Member, "id" | "kind" | "projectId">): WorktreeRole | null {
    if (member.kind === "worker") {
      if (this.store.getWorktreeForMember(member.id) && !this.worktrees.sharedFor(member.id)) return "own";
      return this.store.worktreeModeOn(member.projectId) ? "shared" : null;
    }
    if (member.kind !== "conductor" || !this.store.worktreeModeOn(member.projectId)) return null;
    return this.store.getWorktreeMode(member.projectId).pmMayMerge || mergesWithoutAsking(this.store, member.projectId) ? "lead-merge" : "lead";
  }

  /**
   * CLI 를 띄울 때 실행기에 넘기는 팀장(runnerMember + 0.3.0 작업본 칸). 작업본 칸이 없는 세션은 runnerMember 와 같다.
   * 띄우기(startManaged)와 그 앞의 미리 해 보기(switchProvider)만 쓴다: 미리 해 보기도 같은 칸을 넘겨야 Gemini 훅 설정을 다시 쓸 때 막기가 빠지지 않는다.
   */
  private launchMember(member: Member, project: Project): RunnerMember {
    const base = this.runnerMember(member, project);
    const worktreeLaunch = this.worktreeLaunch(member, project);
    return { ...base, ...(worktreeLaunch ? { worktreeLaunch } : {}), ...(this.usesWeb(member) ? { webTools: true as const } : {}), ...(this.interject.on(member) ? { interject: true as const } : {}),
      ...(buildQueueOn(this.store) && member.kind !== "secretary" && base.permissionMode === "bypassPermissions" && (base.cli === "claude" || base.cli === "gemini") ? { buildQueue: true as const } : {}) };
  }

  /**
   * 0.4.0(S1): 새로 띄울 세션의 중간 전달 코드를 만든다(지침과 훅이 함께 실린다). 떠 있던 세션의 코드는 띄우기 전에 지운다: 띄웠는지 모르게 끝나면
   * 지침에 든 코드와 어긋날 수 있고, 어긋난 코드의 글은 팀장이 자료로만 본다. 코드가 없으면 끼우지 않는다. 앞 코드를 돌려준다.
   */
  private beginInterjectLaunch(member: Member): string | null {
    this.runtime(member.id).interjectLaunch = this.interject.on(member) ? newInterjectCode() : null;
    const applied = this.store.getAppliedConfig(member.id);
    if (!applied?.interject) return null;
    const { interject, ...rest } = applied;
    this.store.setAppliedConfig(member.id, rest);
    this.interject.clear(member.id);
    return interject;
  }
  /** 새로 띄우지 않고 떠 있던 터미널에 다시 붙었다: 그 세션의 코드는 앞의 것이다. */
  private keepInterjectCode(memberId: string, code: string | null): void {
    this.runtime(memberId).interjectLaunch = null;
    const applied = this.store.getAppliedConfig(memberId);
    if (code && applied) this.store.setAppliedConfig(memberId, { ...applied, interject: code });
  }

  /** 0.3.0(W8): 막기 판정 문맥·까닭 글(보고 언어)·추가 폴더. 경로를 읽지 못하면 null(막기 없이 띄우고 서버 기록에 남긴다). */
  private worktreeLaunch(member: Member, project: Project): RunnerMember["worktreeLaunch"] | null {
    const role = this.worktreeRoleOf(member);
    if (!role) return null;
    try {
      const commonDir = join(project.cwd, ".git");
      const ctx: GitGuardCtx = { profile: role === "own" ? "own" : "shared", project: realOrSelfPath(project.cwd), commonDir: realOrSelfPath(commonDir),
        base: this.store.getWorktreeMode(project.id).base, remotes: configRemotes(commonDir) };
      const upstream = upstreamRefOf(commonDir, role === "own" ? this.store.getWorktreeForMember(member.id)!.baseRef : ctx.base ?? "");
      if (upstream) ctx.upstream = upstream;
      const addDirs: string[] = [];
      if (role === "own") {
        const wt = this.store.getWorktreeForMember(member.id)!;
        const out = worktreeOutPath(project.cwd, wt.dir);
        const provisional = provisionalBook(this.store).blockOf(member.id);
        Object.assign(ctx, { worktree: realOrSelfPath(wt.path), outDir: realOrSelfPath(out), branch: wt.branch, base: wt.baseRef, ...(member.cwd !== wt.path ? { attached: true } : {}), ...(provisional ? { provisional } : {}) });
        addDirs.push(out);
        if (member.cli === "codex") addDirs.push(commonDir);
      }
      return { role, guard: { v: 1, ctx, texts: guardTexts(textLang(this.store.getSettings().reportLanguage)) }, addDirs };
    } catch (error) {
      console.warn(`[worktree] ${member.id}: 막기 설정을 만들지 못해 빼고 띄웁니다 (${(error as Error).message})`);
      return null;
    }
  }

  /** 0.4.0: 폴더를 붙인 팀장의 명령 막기 설정을 그 자리에서 바꾼다. 막기 없이 띄운 세션이면 할 일이 없다(다시 열릴 때 실린다). */
  private regardWorktree(memberId: string): void {
    const member = this.store.getMember(memberId), launch = member ? this.worktreeLaunch(member, this.store.requireProject(member.projectId)) : null;
    if (member && launch) this.provisional.replaceGuard(member, launch.guard);
  }

  /**
   * 0.2.13: 싣지 않는 개인 도구(tools)가 같다. 자동 압축 크기(compactWindow)는 견주지 않는다: 문맥 기준만 바꿨다고 모든 Claude 세션을 다시 열면
   * 다시 여는 값(대화 전체를 캐시에 다시 쓴다)이 든다. 기준은 서버의 쉬는 때 압축이 바로 따르고, CLI 의 안전망 크기는 다음에 띄울 때 실린다.
   */
  private sameLaunchExtras(want: AppliedConfig, have: AppliedConfig): boolean {
    // 0.3.0: 총괄 ↔ PM(비서 모드)이 바뀌면 지침이 달라 같은 대화로 다시 연다.
    // 0.3.0(W8·R4): 작업본 칸(worktreeRole)이 바뀌면(켜고 끄기, pmMayMerge) 훅·지침·Codex 인자가 달라 같은 대화로 다시 연다. 칸이 없는 옛 기록은 null 이다.
    // 0.3.5: PM 이 다른 세션의 직접 글을 거절하는가(peerInbound). 이 칸이 없는 옛 기록의 PM 은 새 판을 띄운 뒤 쉬는 때에 한 번 다시 열려 거절과 새 지침을 싣는다.
    return (want.tools ?? null) === (have.tools ?? null) && (want.roleMode ?? null) === (have.roleMode ?? null) && (want.peerInbound ?? null) === (have.peerInbound ?? null) && (want.worktreeRole ?? null) === (have.worktreeRole ?? null)
      && (want.talkRole ?? null) === (have.talkRole ?? null) && (want.webBrowser ?? null) === (have.webBrowser ?? null);
  }

  /**
   * Gemini 팀장의 지금 모드(결재함 승인 카드의 판정, tool-permission.ts geminiNeedsCard). 띄운 뜻(권한 방식, 지금 세션이 대신하는 모드로 떴나)에서 시작해
   * 실행기가 알려 준 실제 모드(상태줄의 cycle_mode, CoreRunner.geminiMode)가 있으면 그것을 따른다.
   * 묻지 않기 팀장에게는 승인 훅을 싣지 않는다. 그래도 요청이 왔다면(띄운 뒤 권한 방식을 바꿨다) agy 는 띄울 때의 정책으로 묻고 있으니 default 로 본다.
   */
  private geminiEffectiveMode(member: Member): GeminiEffectiveMode {
    const fallback = this.store.getAppliedConfig(member.id)?.geminiMode === "auto-fallback";
    const launched: GeminiEffectiveMode = this.store.getSettings().permissionMode === "auto" ? (fallback ? "fallback" : "auto") : "default";
    const runner = this.runners.get(this.backendOf(member)) as (Runner & { geminiMode?(memberId: string): { cycleMode: string; sandbox: boolean | null } | null }) | undefined;
    const seen = runner?.geminiMode?.(member.id) ?? null;
    switch (seen?.cycleMode) {
      case undefined: return launched;
      case "auto": return "auto";
      // 대신하는 모드로 띄운 세션이 샌드박스를 켠 채 accept-edits 면 그 모드다. 사람이 Shift+Tab 으로 고른 accept-edits(샌드박스 없음)는 명령을 묻는다.
      case "accept-edits": return fallback && seen.sandbox !== false ? "fallback" : "accept-edits";
      case "default": case "plan": return "default";
      default: return launched;
    }
  }

  /** 이 Gemini 팀장을 권한 auto 대신의 모드로 띄울 것인가(권한 방식이 auto 이고 이 서버에서 그 팀장의 auto 가 들지 않은 적이 있다). */
  private geminiAutoFallback(member: Pick<Member, "id" | "cli">): boolean {
    return member.cli === "gemini" && this.store.getSettings().permissionMode === "auto" && this.runtime(member.id).geminiAutoFallback === true;
  }

  // ---- AI 계정 로그인·CLI 새 판 적용: account-reopen.ts 가 맡는다 ----
  /** 0.2.8: 로그인 뒤 멈춘 팀장을 다시 여는 일(시험이 기다린다). */
  get accountReopening(): Promise<void> {
    return this.accounts.accountReopening;
  }

  /** 0.2.12: 그 CLI 의 지금 계정을 새로 읽게 하는 길. 서버를 꾸릴 때 넣는다(http.ts). */
  get accountRefresh(): AccountReopener["accountRefresh"] {
    return this.accounts.accountRefresh;
  }
  set accountRefresh(refresh: AccountReopener["accountRefresh"]) {
    this.accounts.accountRefresh = refresh;
  }

  /** 앱에서 CLI 로그인이 끝났다(server/cli-login.ts). after·before: 로그인 뒤·전 계정의 지문(모르면 null). */
  cliLoggedIn(cli: CliAccountCli, after: string | null, before: string | null, opts: { reopenUsage?: boolean } = {}): ReturnType<AccountReopener["cliLoggedIn"]> {
    return this.accounts.cliLoggedIn(cli, after, before, opts);
  }

  /** 0.2.12: 서버가 그 CLI 의 계정을 다시 읽어 지문을 얻었다. IAMCEO 밖에서 계정이 바뀌었으면 떠 있는 팀장에게 적용한다. */
  cliAccountSeen(cli: CliAccountCli, identity: string, relogin = false): ReturnType<AccountReopener["cliAccountSeen"]> {
    return this.accounts.cliAccountSeen(cli, identity, relogin);
  }

  /** 0.2.12: 그 CLI 에 사용 한도·로그인 오류로 멈춘 총괄·팀장이 있다. */
  accountUrgent(cli: CliAccountCli): boolean {
    return this.accounts.accountUrgent(cli);
  }

  /** 앱에서 대표가 CLI 를 새 판으로 올렸다(server/cli-update.ts). 답은 다음 차례에 다시 열 수. */
  cliUpdated(cli: CliProvider): Promise<{ atNextTurn: number }> {
    return this.accounts.cliUpdated(cli);
  }

  /** 그 CLI 로 떠 있는 총괄·팀장 수와, 새 판으로 다시 열기를 기다리는 수(앱의 '적용 중: N명 남음'). */
  cliUpdateStatus(cli: CliProvider): { live: number; pending: number } {
    return this.accounts.cliUpdateStatus(cli);
  }

  /**
   * 0.2.13: 이 프로젝트의 팀장에게 싣는 개인 도구를 바꾼다. 떠 있는 Claude 총괄·팀장은 쉬는 때에(일하는 중이면 그 턴이 끝난 뒤) 같은 대화로 다시 열린다.
   * 잠든 팀장은 깨우지 않는다(깨울 때 바뀐 대로 뜬다).
   */
  setMemberTools(projectId: string, patch: MemberToolsReq): { memberTools: MemberTools; atNextTurn: number } {
    const memberTools = this.store.setMemberTools(projectId, patch);
    const pending = this.store.listMembers(projectId).filter((m) => m.cli === "claude" && this.configPending(m));
    for (const m of pending) void this.pump(m.id);
    return { memberTools, atNextTurn: pending.length };
  }

  // ---- 끝 ----

  /** 서버가 띄운 세션이 지금 설정과 다른가. 넘겨받은 세션은 대표가 쓰던 칸이라 스스로 닫지 않는다(깨울 때 맞춰진다). 잠든 세션은 깨울 때 맞춰진다. */
  private configPending(member: Member): boolean {
    if (member.origin !== "runner" || (!member.sessionId && !member.paneId) || member.status === "asleep" || member.status === "offline") return false;
    if (!this.runners.get(this.backendOf(member))?.applyConfig) return false;
    const want = this.desiredConfig(member);
    const deferred = this.store.deferredMemberConfig(member.id);
    if (this.runtime(member.id).configGaveUp === JSON.stringify(want) || deferred?.signature === JSON.stringify(want)) {
      // 0.2.8: 계정만 바뀐 세션은 다시 열기를 영영 포기하지 않는다(입력칸 글·펌프 경합으로 실패했어도). 옛 계정으로 남으면 Codex 는 토큰을 갱신하지
      // 못하고, Claude 는 대표가 바꾼 계정을 쓰지 않는다. 실패한 설정의 재시도와 같은 간격(configRetryMs, 두 번째부터 5배)이 지나면 다시 해 본다.
      // 0.2.11: 새 판만 다른 세션도 같다(옛 판으로 남으면 대표가 올린 판을 쓰지 않는다).
      // 재실측 문제 9: 비서 모드의 PM ↔ 총괄 지침 바꾸기도 같다(옛 지침으로 남으면 비서 모드인데 PM 이 총괄로 일한다).
      if (!(deferred?.failed && deferred.signature === JSON.stringify(want) && (this.accounts.accountOnlyPending(member) || this.accounts.updateOnlyPending(member) || this.roleSwitchPending(member) || !!want.cwd))) return false;
      const retryAt = (Date.parse(deferred.failedAt ?? "") || 0) + this.timings.configRetryMs * ((deferred.attempts ?? 1) > 1 ? 5 : 1);
      if (Date.now() < retryAt) return false;
    }
    const have = this.store.getAppliedConfig(member.id);
    return !!want.cwd || want.model !== (have?.model ?? null) || want.effort !== (have?.effort ?? null) || want.staffModel !== (have?.staffModel ?? null) || want.staffEffort !== (have?.staffEffort ?? null)
      // 0.2.8: 앱에서 다른 계정으로 로그인했다. 이 세션은 이전 계정으로 떠 있다.
      || (want.account ?? 0) !== (have?.account ?? 0)
      // 0.2.10: Gemini 의 auto 가 들지 않아 대신하는 모드로 바꾼다(또는 서버를 다시 켜 auto 를 다시 해 본다).
      || (want.geminiMode ?? null) !== (have?.geminiMode ?? null)
      // 0.2.11: 앱에서 이 CLI 를 새 판으로 올렸다. 이 세션은 옛 판으로 떠 있다.
      || (want.cliUpdate ?? 0) !== (have?.cliUpdate ?? 0)
      // 0.2.13(Claude): 싣지 않는 개인 도구가 다르다(이 칸이 없는 옛 기록 포함: 0.2.13 을 처음 띄우면 한 번 다시 열어 도구 덜기·압축 크기를 싣는다).
      // 적용 기록이 아예 없는 세션(이 서버가 띄운 적 없는 명부)은 이것만으로 다시 열지 않는다: 다음에 띄울 때 그대로 실린다.
      || (!!have && !this.sameLaunchExtras(want, have));
  }

  /**
   * 재실측 문제 9: 비서 모드를 켜거나 꺼 이 총괄의 지침(PM ↔ 총괄)이 지금 세션과 다르다(desiredConfig.roleMode ≠ 적용 기록). 비서 모드 프로젝트의 길에서만 참이다
   * (모드를 켜지 않은 프로젝트의 총괄은 roleMode 가 늘 없다).
   */
  private roleSwitchPending(member: Member): boolean {
    // 0.4.0: 비서와 본사 AI 의 말하는 법(talkRole)도 같다. 한 번 거절된 뒤 그만두면 앱은 새 화면인데 AI 는 예약 도구도 모른다.
    if (member.kind !== "conductor") return (talkRoleOf(this.store, member) ?? null) !== (this.store.getAppliedConfig(member.id)?.talkRole ?? null);
    return (this.desiredConfig(member).roleMode ?? null) !== (this.store.getAppliedConfig(member.id)?.roleMode ?? null);
  }

  /**
   * 재실측 문제 9: 이 서버가 방금 띄운 CLI 가 아직 아무 상태도 알리지 않았다(뜨는 중, 턴 0). 이때 끝내기는 거절된다. 띄운 뒤 inputBusyLimitMs 가 지났으면
   * 거짓(멈춘 CLI 는 예전 길이 '시작 지연'으로 드러낸다).
   */
  private launchUnsettled(member: Member, runner: Runner, rt: Runtime): boolean {
    if (!(runner instanceof CoreRunner) || rt.launchedAt === null || Date.now() - rt.launchedAt >= this.timings.inputBusyLimitMs) return false;
    const seen = runner.observationState(member.id);
    return !!seen && seen.state === null && (seen.turn ?? 0) === 0;
  }

  /**
   * 0.5.0(12-29): 이 세션이 돌리는 명령이 있는가. 다시 열면 그 명령이 죽는다. claudeLingering 은 화면을 본 뒤에만 알아, 서버가 막 떠서
   * 새 판의 설정을 맞출 때는 비어 있었다(쉬는 세션 열이 다시 열리며 감시 명령이 죽었다). 목록을 읽지 못하면 예전처럼 연다.
   */
  private async commandsRunning(cli: number): Promise<boolean> {
    const list = await this.processes!.list();
    return !!list && cliCommands(list, cli).length > 0;
  }
  private claudePid(member: Member): number | null {
    const runner = this.runners.get(this.backendOf(member));
    return runner instanceof CoreRunner ? runner.claudePid(member.id) : null;
  }

  /** 쉬는 세션을 새 설정으로 다시 연다(같은 대화를 이어 띄운다). 이번 전달을 그대로 이어가도 되면 true. */
  private async syncConfig(member: Member, rt: Runtime): Promise<boolean> {
    const cli = this.processes ? this.claudePid(member) : null;
    // 볼 것이 없으면 기다리지 않는다(펌프가 한 박자 늦어지면 잠재우기와 순서가 바뀐다).
    if (cli && await this.commandsRunning(cli)) {
      rt.commandsHeldUntil = Date.now() + this.timings.commandsHoldMs;
      setTimeout(() => { if (!this.closed) void this.pump(member.id); }, this.timings.commandsHoldMs + 10).unref?.();
      return true;
    }
    const want = this.desiredConfig(member);
    // Gemini(Antigravity CLI)는 첫 글을 받을 때 대화를 만든다: 그 전에는 대화 id 가 없는 것이 정상이고 잃을 대화도 없다. 미뤄 두면 첫 지시가
    // 옛 설정으로 돌고, id 를 안 뒤에도 재우고 깨우기 전까지 적용되지 않는다. 아래의 같은 길로 지금 다시 띄운다(이어 열 대화가 없어 새 세션이다).
    const runner = this.runners.get(this.backendOf(member));
    // 0.5.0: 첫 글이 모델 거절로 끝난 세션도 잃을 대화가 없다.
    if (!member.sessionId && !this.refusals.relaunch(member.id) && !(runner && this.geminiNeverConversed(member, runner))) {
      rt.configGaveUp = JSON.stringify(want);
      this.store.deferMemberConfig(member.id, JSON.stringify(want));
      this.store.appendActivity(member.id, "system", textRef("activity.settings_held_session"));
      return true;
    }
    try {
      // 폴더가 바뀐 Codex 는 앞 폴더의 기록을 이어 열 수 없어 새 세션으로 연다(flows/folder-move.ts).
      await this.switchProvider(member, { cli: member.cli, ...(want.cwd ? { cwd: want.cwd } : {}) }, true, !!want.cwd && member.cli === "codex");
      return true;
    } catch (e) {
      if (e instanceof SecretaryNeedsAi) {
        // 떠 있는 비서의 AI 가 로그아웃된 것 같다. 세션을 끝내지 않았으니 옛 설정으로 계속 말하고, 설정은 다음에 띄울 때 맞춘다.
        rt.configGaveUp = JSON.stringify(want);
        this.store.deferMemberConfig(member.id, rt.configGaveUp);
        return true;
      }
      if (e instanceof CoreError && !e.uncertain && ["timeout", "down", "closed", "unavailable"].includes(e.kind)) {
        this.retryLater(member.id, rt, this.timings.retryMs);
        return false;
      }
      // 재실측 문제 9: PM ↔ 총괄 지침 바꾸기가 '지금 끝낼 수 없음'(뜨는 중·창 앞·입력칸 글)으로 거절됐다. 한 번에 포기하면 비서 모드인데 PM 이 총괄 지침으로
      // 남는다(다시 해 보는 길이 꺼진 칸뿐이었다). 아무것도 끝내지 않은 거절이라 잠시 뒤 다시 해 본다(ROLE_SWITCH_RETRIES 번까지, 그 뒤는 예전처럼 보류).
      if (this.roleSwitchPending(member) && e instanceof ApiError && (e.code === "close_busy" || e.code === "close_draft_present") && (rt.roleSwitchRetries ?? 0) < ROLE_SWITCH_RETRIES) {
        rt.roleSwitchRetries = (rt.roleSwitchRetries ?? 0) + 1;
        this.retryLater(member.id, rt, this.timings.retryMs);
        return false;
      }
      this.refusals.relaunched(member.id);
      rt.configGaveUp = JSON.stringify(want);
      // switchProvider 가 같은 실패를 이미 적었으면 다시 세지 않는다. 두 번 세면 첫 재시도가 60초가 아니라 5분 뒤가 된다.
      const noted = this.store.deferredMemberConfig(member.id);
      if (!(noted?.failed && noted.signature === rt.configGaveUp)) this.store.deferMemberConfig(member.id, rt.configGaveUp, true);
      this.store.patchMember(member.id, { lastError: `설정 적용 보류: ${(e as Error).message}` });
      return false;
    }
  }

  /**
   * 원본이 바뀐 전달(체크를 푼 할 일의 완료 알림, 다시 열린 결재의 답, 지워진 글)은 봉투에 넣을 수 없다.
   * 한 건이 봉투 전체를 거절시켜 그 직원의 대기열이 통째로 영영 막혔다. 보낼 뜻이 없어진 것만 거두고 나머지는 보낸다.
   */
  /**
   * 0.3.5: 이번 봉투에 실을 깨우지 않는 알림을 정리한다(stale-notices.ts). 대신할 새 글이 있거나 끝난 일·오래된 진행 소식은 거두고, 남긴 것이 오래됐으면
   * 맨 앞에 그 사실을 한 줄로 밝힌다. 이어가기 봉투(재시작으로 끊긴 일)는 건드리지 않는다. 정리에 실패하면 예전처럼 모두 싣는다.
   */
  private tidyWaitingNotices(member: Member, deliveries: Delivery[]): Delivery[] {
    if (!deliveries.some(d => !d.wake)) return deliveries;
    const resumeId = this.store.getRestartWake(member.id)?.resumeId;
    if (resumeId && deliveries.some(d => d.id === resumeId)) return deliveries;
    try {
      return this.store.transaction(() => {
        const tidy = tidyNotices(deliveries, { now: Date.now(), todoOpen: id => this.store.getTodo(id)?.done === false, configHandoff: isConfigHandoff });
        const gone = new Set(tidy.drop.filter(item => this.store.withdrawQueued(item.id, STALE_REASONS[item.why])).map(item => item.id));
        if (gone.size) this.store.appendActivity(member.id, "system", textRef("activity.waiting_notices_tidied", { count: String(gone.size) }));
        const rest = deliveries.filter(d => !gone.has(d.id));
        const note = rest.some(isTidyNote) ? null : tidyNote(tidy);
        return note ? [this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: note, wake: false }), ...rest] : rest;
      });
    } catch (e) {
      console.warn(`[delivery] ${member.id}: 기다리던 알림을 정리하지 못했습니다:`, (e as Error).message);
      return deliveries;
    }
  }

  private dropChangedSources(deliveries: Delivery[]): Delivery[] {
    return deliveries.filter(d => {
      if (d.kind === "compact" || this.deliveryRecovery.sourceRevision(d) !== null) return true;
      this.store.transaction(() => {
        const r = this.store.getDeliveryRecovery(d.id);
        if (r && r.phase !== "stopped") this.store.updateDeliveryRecovery(d.id, r.version, { phase: "stopped", reason: "source_changed", nextCheckAt: null });
        this.store.patchDeliveryRetry(d.id, { nextAttemptAt: null, retryReason: null });
        this.store.markFailed(d.id, "원본이 바뀌어 보내지 않았습니다");
        if (d.refType === "message" && d.refId && this.store.getMessage(d.refId)) this.store.setMessageDelivery(d.refId, "failed", "원본이 바뀌어 보내지 않았습니다");
        this.store.appendActivity(d.memberId, "system", textRef("activity.source_changed", { id: d.id }), `source-changed:${d.id}`);
      });
      return false;
    });
  }

  private interjects(runner: Runner | undefined): boolean {
    return !!runner && runner.interjects !== false;
  }

  private async sendUrgent(member: Member, project: Project, runner: Runner, urgent: Delivery[]): Promise<void> {
    await this.sendEnvelope(member, project, runner, orderForBundle(urgent), true);
  }

  /** 봉투를 만드는 이 순간의 신원과 기준선. 받은 증거는 이 뒤에 덧붙은 기록에서만 찾는다. */
  private envelopeBasis(member: Member, project: Project, runner: Runner): { identity: RunnerTerminalIdentity; baseline: DeliveryBaseline } {
    const observed = runner instanceof CoreRunner ? runner.observationState(member.id) : null;
    const identity = observed?.identity ?? { terminalId: member.paneId, sessionId: member.sessionId, sessionGeneration: this.store.memberRevisions(member.id).sessionGeneration, process: null };
    // 세션 기록의 지금 끝 위치를 함께 적는다. 수신 확인이 이 봉투 뒤에 덧붙은 부분만 읽게 된다.
    // 11-16(Claude): 훅 사건 파일의 지금 끝 자리도 적는다. 그 전달의 턴 끝 훅(Stop·StopFailure)은 이 뒤에 덧붙은 줄에서만 찾는다(CoreRunner.claudeQuiet).
    return { identity, baseline: { serverEpoch: this.deliveryEpoch, turn: observed?.turn ?? null, inputEpoch: observed?.inputEpoch ?? null, logs: runner instanceof CoreRunner ? runner.deliveryBaseline(this.runnerMember(member, project)) : [], capturedAt: new Date().toISOString(),
      ...(() => { const hookMark = runner instanceof CoreRunner ? runner.deliveryHookMark(this.runnerMember(member, project)) : undefined; return hookMark !== undefined ? { hookMark } : {}; })() } };
  }

  /** Commit the exact envelope before I/O; all ambiguous results belong to recovery. */
  private async sendEnvelope(member: Member, project: Project, runner: Runner, deliveries: Delivery[], urgent: boolean, preface: EnvelopePreface | null = null): Promise<SendResult> {
    if (this.apiRecovery.holdReason(member.id) || project.archived || this.archiving.has(project.id) || this.coreCompactFenced(member) || !deliveries.length || this.deliveryRecovery.fenced(member.id)) return { ok: false, reason: "busy", retryable: false, deliveryEffect: "not_written" };
    const { identity, baseline } = this.envelopeBasis(member, project, runner);
    const dispatch = this.deliveryRecovery.prepareDispatch(deliveries.map(d => d.id), identity, baseline, preface?.text ?? null, undefined, preface?.talk ?? null);
    preface?.sent(dispatch.dispatchId);
    this.store.transaction(() => {
      this.store.updateDispatch(dispatch.dispatchId, "prepared", "write_started");
      for (const d of deliveries) this.store.setDeliveryStatus(d.id, "delivering", { attempt: true });
    });
    this.invalidateCoreMeasurement(member);
    return this.executeDispatch(member, dispatch, () => runner.send(this.runnerMember(member, project), dispatch.wireText, { ...this.writeRunFiles(member, project), marker: dispatch.bundleMarker }, urgent));
  }

  private async executeDispatch(member: Member, dispatch: DeliveryDispatch, send: () => Promise<SendResult>): Promise<SendResult> {
    const at = new Date().toISOString();
    const review = dispatch.items.some(item => { const delivery = this.store.getDelivery(item.deliveryId); return delivery && isTidy(delivery); }) ? this.store.getBoardReview(member.projectId) : null;
    const run: ExecutionJournal = { runId: dispatch.dispatchId, memberId: member.id, projectId: member.projectId, identity: dispatch.identity, turn: null, deliveryIds: dispatch.items.map(item => item.deliveryId), phase: "starting", inputReceivedAt: null, startedAt: null, lastProgressAt: null, endedAt: null, result: null, reason: null, exitCode: null, interruptionNotifiedAt: null, reportRequestedAt: null, createdAt: at, updatedAt: at };
    if (review) run.reason = `board_review:${review.requestedRevision}:pending`;
    this.store.transaction(() => {
      this.store.saveExecutionJournal(run);
      // 준비 턴은 설정 바꾸기 인계 글을 일부러 두고 간다(N11). 끊긴 일의 이어가기 글도 기다리던 안내 글을 두고 혼자 나간다(sendablePending).
      // 0.5.0: 끊긴 비서 턴을 잇는 글은 기다리던 것과 한 봉투로 나가 두고 가는 글이 없다.
      // 그 글들이 기다리는 '다음 턴'은 이 턴이 아니라 그 뒤의 턴이다. 일부러 두고 간 때만 미룬다: 진짜로 빠뜨린 글의 정체 알림은 살린다.
      const restartResume = this.store.getRestartWake(member.id)?.resumeId;
      const leavesNotices = (d: Delivery) => isPrepTurn(d) || d.id === restartResume || d.kind === "system" && isResumeText(d.text) && !d.text.startsWith(CUT_RESUME_HEAD);
      if (run.deliveryIds.some(id => leavesNotices(this.store.requireDelivery(id)))) this.store.passOverPassive(run.runId);
      this.store.beginDelegationAck(run.runId, member.id, run.deliveryIds.map(id => this.store.requireDelivery(id)));
    });
    let original: Promise<SendResult> | null = null;
    this.liveWrites.add(dispatch.dispatchId);
    const tracked = (): Promise<SendResult> => {
      const call = send();
      original = call;
      void call.then(() => {}, () => {}).finally(() => this.liveWrites.delete(dispatch.dispatchId));
      return call;
    };
    this.awaitedWrites.add(run.runId);
    let result: SendResult;
    try { result = await this.safeSend(() => this.pumpWait(member.id, this.runtime(member.id).pumpStage?.startsWith("send_urgent") ? "send_urgent" : "send", tracked, this.runnerOf(member))); }
    finally { this.awaitedWrites.delete(run.runId); }
    if (!original) this.liveWrites.delete(dispatch.dispatchId);
    const first = result;
    // 아래에서 무엇이 던져도 미뤄 둔 턴 끝은 버리지 않는다(예전처럼 그 끝으로 닫는다). 제대로 정리했으면 비어 있다.
    try {
      return this.settleDispatch(member, dispatch, run, result, first, original);
    } finally {
      const left = this.deferredEnds.get(run.runId);
      if (left) {
        this.deferredEnds.delete(run.runId);
        try { this.applyDeferredEnd(member, left); } catch { /* 실행 기록은 다음 관측·재시작 복구가 다시 본다 */ }
      }
    }
  }

  /** 미뤄 둔 턴 끝을 지금 적용한다: 그 실행을 닫고, 팀장 단위의 턴 끝 처리를 아직 하지 않았으면 한다(펌프 안에서 부르므로 기다리지 않는다). */
  private applyDeferredEnd(member: Member, deferred: { event: Extract<RunnerEvent, { type: "turn_end" }>; memberHandled: boolean }): void {
    const e = deferred.event, now = this.store.getMember(member.id) ?? member;
    this.noteSecretaryFinal(now, e);
    this.endExecution(now, e.isError ? "error" : "success", e.errorText ?? e.reason ?? null, e.exitCode ?? null, e.turn);
    if (!deferred.memberHandled) void this.onTurnEnd(now, e).catch(error => console.error("미뤄 둔 턴 끝 처리 오류:", member.id, error instanceof Error ? error.message : "unknown"));
  }

  /** 쓰기 결과를 실행 기록·전달 복구에 적고, 넣는 사이 미뤄 둔 턴 끝(deferredEnds)을 정한다. */
  private settleDispatch(member: Member, dispatch: DeliveryDispatch, run: ExecutionJournal, sent: SendResult, first: SendResult, original: Promise<SendResult> | null): SendResult {
    let result = sent;
    if (result.ok && result.receipt && result.receipt.dispatchId !== dispatch.dispatchId) result = { ok: false, reason: "error", retryable: false, deliveryEffect: "unknown", detail: "다른 봉투의 수신 영수증입니다" };
    // The existing Runner.send success contract guarantees received input,
    // including core started:false. Bind legacy ACKs to the submitted envelope;
    // adapters with explicit receipts must identify this exact dispatch.
    this.deliveryRecovery.recordResult(dispatch.dispatchId, result.ok ? { ...result, receipt: result.receipt ?? { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" } } : result);
    for (const item of dispatch.items) if (this.store.getDelivery(item.deliveryId)?.status === "delivered") this.apiRecovery.received(item.deliveryId);
    if (!result.ok) this.scheduleRecoveryCheck();
    // 단계 제한이 먼저 끝났어도 호출은 계속 돈다. 그 확정 결과가 뒤에 오면 버리지 않는다.
    const pending = original as Promise<SendResult> | null;
    if (!result.ok && !["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown") && pending) void pending.then(late => { if (late !== first) this.lateSendResult(member.id, dispatch, late); }, () => {});
    this.ownerFlows.reconcileTodoCorrections();
    const current = this.store.getExecutionJournal(run.runId)!;
    const neverWritten = !result.ok && (result.deliveryEffect === "not_written" || result.deliveryEffect === "rejected");
    if (!["ended", "interrupted"].includes(current.phase)) {
      const updatedAt = new Date().toISOString();
      // 쓰지 못한 봉투는 시작한 적이 없다. 넣는 사이 관측된 '일하는 중'(Codex 가 뜨며 스스로 도는 턴 등)이 남긴 시작 시각·턴 번호를 지운다.
      this.store.saveExecutionJournal({ ...current, ...(result.ok ? { phase: current.startedAt || result.started ? "running" as const : "received" as const, inputReceivedAt: result.receipt?.receivedAt ?? updatedAt, startedAt: current.startedAt ?? (result.started ? updatedAt : null), turn: result.turn ?? current.turn } : neverWritten ? { phase: "ended" as const, result: "error" as const, reason: result.detail ?? result.reason, endedAt: updatedAt, startedAt: null, lastProgressAt: null, turn: null } : { phase: "unknown" as const, reason: result.detail ?? result.reason }), updatedAt });
      if (result.ok && !current.startedAt) noteTurnStarted(this.store, member, run);
    }
    // 0.2.9: 넣는 사이 관측된 턴 끝(deferredEnds). 쓰지 못했으면 이 실행의 끝이 아니다. 썼으면(또는 썼는지 모르면) 그 턴이 이 봉투 뒤의 턴일 때만 닫는다:
    // core 의 턴 번호는 턴이 끝날 때 오르므로, 쓴 순간의 번호(result.turn)보다 큰 번호의 끝만 이 봉투가 연 턴이다.
    const deferred = this.deferredEnds.get(run.runId);
    this.deferredEnds.delete(run.runId);
    const writtenAtTurn = result.ok ? result.turn ?? null : null;
    const endedTurn = deferred?.event.turn ?? null;
    if (deferred && !neverWritten && (endedTurn === null || writtenAtTurn === null || endedTurn > writtenAtTurn)) this.applyDeferredEnd(member, deferred);
    return result;
  }

  /**
   * 복구 쓰기를 지금 넣을 수 있는가(동시 턴 상한·장애 보류·재시도 간격·세션 처리 중이 아님). 전달 복구는 새 봉투를 남기기 전에도
   * 이것을 묻는다: 넣지 못하는 동안 확인할 때마다 쓰지 못한 봉투가 하나씩 쌓였다.
   */
  repairAdmitted(memberId: string): boolean {
    this.reconcileRejectedExecutions();
    const member = this.store.getMember(memberId), rt = this.runtime(memberId);
    if (member && !this.apiRecovery.holdReason(memberId) && !this.closed && !this.recovering && !this.settingsWriting && !this.configWrites.has(memberId) && !rt.turn && !rt.starting && !rt.closing && !rt.reopening && !rt.worktreeHold && this.retryDue(member) <= Date.now() && (isLeadKind(member.kind) || this.activeAutomaticTurns() < this.store.getSettings().maxConcurrentTurns)) return true;
    if (member) this.waiting.add(memberId);
    return false;
  }

  /** Recovery writes share admission with ordinary work; inspection remains read-only. */
  recoveryRunner(member: Member): RecoveryRunner | null {
    const runner = this.runners.get(this.backendOf(member));
    if (!runner) return null;
    return {
      ...(runner.inspectDelivery ? { inspectDelivery: runner.inspectDelivery.bind(runner) } : {}),
      ...(runner.terminalGone ? { terminalGone: runner.terminalGone.bind(runner) } : {}),
      ...(runner.inspectGoneDelivery ? { inspectGoneDelivery: runner.inspectGoneDelivery.bind(runner) } : {}),
      ...(runner.repairDelivery ? { repairDelivery: async (m: RunnerMember, request: DeliveryRepair): Promise<SendResult> => {
        const rt = this.runtime(member.id);
        const dispatch = this.store.getDispatch(request.dispatchId);
        if (!this.repairAdmitted(member.id) || !dispatch) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
        const turn: Turn = { kind: "work", text: dispatch.wireText, interrupted: false, deliveries: dispatch.items.map(item => this.store.requireDelivery(item.deliveryId)) };
        rt.turn = turn; rt.posted = false; rt.delegated = false;
        try {
          const result = await this.executeDispatch(member, dispatch, () => runner.repairDelivery!(m, request));
          if (!result.ok && rt.turn === turn) rt.turn = null;
          return result;
        } finally {
          if (!this.store.listPendingExecutions().some(run => run.memberId === member.id) && rt.turn === turn) rt.turn = null;
          this.releaseSlots();
        }
      } } : {}),
    };
  }

  /** Only race external leaves: late results cannot resume lifecycle/send continuations. */
  private async pumpWait<T>(memberId: string, stage: string, action: () => Promise<T>, runner?: Runner): Promise<T> {
    const rt = this.runtime(memberId);
    rt.pumpStage = stage;
    const controller = new AbortController();
    const deadline = Date.now() + this.timings.pumpStageTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            // 진단 기록이 실패해도 단계 제한은 반드시 걸려야 한다. 안 그러면 이 펌프가 영영 끝나지 않는다.
            try { this.reportStuckPumps(memberId); } catch (e) { console.error("전달 펌프 정체 기록 실패:", memberId, e); }
            const error = new CoreError("timeout", `Pump stage ${rt.pumpStage ?? stage} exceeded ${this.timings.pumpStageTimeoutMs}ms`, true);
            controller.abort(error);
            reject(error);
          }, this.timings.pumpStageTimeoutMs);
        }),
        runner instanceof CoreRunner ? runner.withSignal(controller.signal, waiting => { rt.pumpStage = `${stage}:${waiting}`; }, action, deadline) : action(),
      ]);
    } catch (error) {
      if (error instanceof CoreError && error.kind === "timeout") {
        const waiting = /^(hello|terminal\.[a-z_]+|context_file):/.exec(error.message)?.[1];
        if (waiting) rt.pumpStage = `${stage}:${waiting}`;
        this.reportStuckPumps(memberId);
      }
      throw error;
    } finally { if (timer) clearTimeout(timer); }
  }

  private async safeSend(send: () => Promise<SendResult>): Promise<SendResult> {
    try {
      return await send();
    } catch (e) {
      return { ok: false, reason: "error", detail: (e as Error).message, retryable: true };
    }
  }

  /** 일을 내보내도 되면 true. 일시적으로 못 바꿨으면 지시를 되살리고 일도 미룬다(순차로 나가 버리면 되돌릴 수 없다). */
  private async applyParallel(member: Member, project: Project, runner: Runner, rt: Runtime, pending: Delivery[] = []): Promise<boolean> {
    const want = rt.wantParallel!;
    rt.wantParallel = null;
    if (want === member.parallel) return true;
    const held = rt.turn;
    rt.turn = { kind: "control", text: "", interrupted: false };
    const result = await this.safeSend(() => this.pumpWait(member.id, "parallel", () => runner.setParallel(this.runnerMember(member, project), want, this.writeRunFiles(member, project)), runner));
    rt.turn = held;
    if (result.ok) {
      rt.parallelFails = 0;
      this.store.patchMember(member.id, { parallel: want });
      this.store.appendActivity(member.id, "system", textRef(want ? "activity.parallel_on" : "activity.parallel_off"));
      return true;
    }
    if (!["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown")) {
      this.store.transaction(() => {
        this.store.deferMemberConfig(member.id, `parallel_unknown:${this.store.memberRevisions(member.id).sessionGeneration}`, true);
        this.store.patchMember(member.id, { lastError: CONTROL_UNKNOWN_NOTE, fenceCode: "control_unknown" });
      });
      rt.wantParallel = null;
      return false;
    }
    const detail = result.detail ?? result.reason;
    this.store.appendActivity(member.id, "error", textRef("activity.parallel_failed", { detail: detailParam(detail) }));
    // 세션을 못 찾았다면 이어지는 턴이 새 세션을 만든다. 그때 다시 켠다.
    if (isMissingSessionError(result.detail)) {
      rt.wantParallel = want;
      return true;
    }
    // 그 사이 온 새 지시가 이긴다.
    rt.wantParallel ??= want;
    if (result.reason !== "error") {
      // 입력칸·승인 창·연결 문제는 보통 전달과 같게 미룬다.
      this.onSendFailed(member, rt, pending, result);
      return false;
    }
    rt.parallelFails++;
    if (result.retryable && rt.parallelFails < MAX_TURN_ERROR_ATTEMPTS) {
      this.retryLater(member.id, rt, this.timings.retryMs);
      return false;
    }
    // 끝내 안 된다. 일을 영영 막지는 않되, 순차로 돈다는 것을 총괄이 알게 한다.
    rt.wantParallel = null;
    rt.parallelFails = 0;
    // 0.3.0(S6): 비서의 병렬 실패는 PM 에게 알리지 않는다.
    const conductor = this.teamLead(member);
    if (conductor) {
      this.store.enqueue({ projectId: member.projectId, memberId: conductor.id, kind: "system", text: formatSystem(`${member.name} 병렬 ${want ? "켜기" : "끄기"} 실패: ${normalizeSpace(detail).slice(0, 200)}. 지금 설정대로 일을 넘겼습니다.`), wake: false });
    }
    return true;
  }

  /** 넣지 못한 봉투를 정리한다. 돌려주는 값은 그 뒤 펌프의 판정이다(동작은 그대로, 판정만 함께 정한다). */
  private onSendFailed(member: Member, rt: Runtime, deliveries: Delivery[], result: Extract<SendResult, { ok: false }>): PumpVerdictCode {
    const memberId = member.id;
    const availability = this.apiRecovery.holdReason(memberId);
    if (availability) { for (const delivery of deliveries) this.hold(delivery, availability); return availability; }
    if (["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown")) {
      for (const d of deliveries) this.deliveryRecovery.requeueRejected(d.id);
      const waits = deliveries.map(d => this.store.getDeliveryRetry(d.id).nextAttemptAt).filter((at): at is string => !!at);
      if (waits.length) { this.scheduleRetry(memberId, rt, Math.max(...waits.map(Date.parse))); return "retry_wait"; }
    }
    if (result.reason === "error" && ["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown")) {
      // A provider's non-retryable refusal is still not an ambiguous write.
      // Durable rejected-count admission bounds these ordinary retries.
      for (const d of deliveries) this.requeue(d);
      this.retryLater(memberId, rt, this.timings.retryMs);
      return "retry_wait";
    }
    if (this.backendOf(member) === "core" && !["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown") && (result.reason === "error" || (result as { reason: string }).reason === "unknown")) {
      for (const d of deliveries) this.hold(d, "delivery_unknown");
      this.store.patchMember(memberId, { lastError: result.detail ?? "전달 여부를 확인할 수 없습니다" });
      return "receipt_check";
    }
    switch (result.reason) {
      case "busy":
        for (const d of deliveries) this.requeue(d);
        this.retryLater(memberId, rt, this.timings.retryMs);
        return "retry_wait";
      case "blocked":
        this.markBlocked(member);
        for (const d of deliveries) this.hold(d, "blocked");
        return "approval";
      case "input_busy": {
        rt.inputBusySince ??= Date.now();
        if (Date.now() - rt.inputBusySince < this.timings.inputBusyLimitMs) {
          for (const d of deliveries) this.requeue(d);
          this.retryLater(memberId, rt, this.timings.inputBusyRetryMs);
          return "retry_wait";
        }
        rt.inputBusySince = null;
        for (const d of deliveries) this.hold(d, "input_busy");
        return "input_hold";
      }
      case "down":
        this.store.patchMember(memberId, { lastError: result.detail ?? "실행기에 연결할 수 없습니다" });
        for (const d of deliveries) this.hold(d, "backend_down");
        return "runner_off";
      case "gone":
        this.store.patchMember(memberId, { status: "offline", paneId: null });
        for (const d of deliveries) this.hold(d, "offline");
        return "session_gone";
      case "error": {
        const detail = result.detail ?? "전달 실패";
        const attempts = Math.max(...deliveries.map((d) => this.store.requireDelivery(d.id).attempts));
        if (result.retryable && attempts < 3) {
          for (const d of deliveries) this.requeue(d);
          this.retryLater(memberId, rt, this.timings.retryMs);
          return "retry_wait";
        }
        const first = member.status !== "error" || member.lastError !== detail;
        for (const d of deliveries) {
          if (d.refType === "message" && d.refId) {
            this.store.markFailed(d.id, detail);
            this.store.setMessageDelivery(d.refId, "failed", detail);
          } else {
            // 대표에게 돌려줄 글이 없는 전달(보고·지시·알림·완료)은 실패시키면 아무도 모르게 사라진다. 두었다가 다시 보낸다.
            this.hold(d, "send_error");
          }
        }
        this.store.patchMember(memberId, { status: "error", lastError: detail });
        this.holdHeld(memberId, rt, this.timings.retryMs);
        // 실행기가 준 까닭(result.detail)은 그대로, 없을 때의 정해진 말만 코드로.
        if (first) this.systemMessage(member.projectId, textRef("chat.delivery_failed", { name: member.name, detail: result.detail ? detailParam(result.detail) : textRef("why.delivery_failed") }), member);
        return "retry_wait";
      }
    }
    return "pump_error";
  }

  /** 보류해 둔 전달을 시간을 두고 다시 보낸다. 틱이 그 전에 밀어도 holdUntil 이 막는다. */
  private holdHeld(memberId: string, rt: Runtime, baseMs: number): void {
    if (this.store.listPending(memberId).length === 0) return;
    const wait = baseMs * HELD_RETRY_FACTOR;
    rt.holdUntil = Date.now() + wait;
    if (rt.retryTimer) clearTimeout(rt.retryTimer);
    rt.retryTimer = null;
    this.retryLater(memberId, rt, wait);
  }

  private retryDue(member: Member): number {
    return this.store.deliveryRetryDue(member.id, this.backendOf(member));
  }

  private scheduleRetry(memberId: string, rt: Runtime, due: number): void {
    if (rt.retryTimer) clearTimeout(rt.retryTimer);
    if (this.closed) return;
    rt.retryTimer = setTimeout(() => {
      rt.retryTimer = null;
      void this.pump(memberId);
    }, Math.min(Math.max(due - Date.now(), 1), 2_147_483_647));
    rt.retryTimer.unref?.();
  }

  private retryLater(memberId: string, rt: Runtime, ms: number): void {
    const due = Date.now() + Math.max(ms, 0);
    this.store.transaction(() => {
      for (const delivery of this.store.listPending(memberId)) {
        if (!["none", "resolved"].includes(this.store.getDeliveryRecovery(delivery.id)?.phase ?? "none")) continue;
        const retry = this.store.getDeliveryRetry(delivery.id);
        this.store.patchDeliveryRetry(delivery.id, { nextAttemptAt: new Date(Math.max(due, Date.parse(retry.nextAttemptAt ?? "") || 0)).toISOString(), retryScope: `member:${memberId}`, retryReason: retry.retryReason ?? "control_retry" });
      }
    });
    rt.holdUntil = Math.max(rt.holdUntil, due);
    this.scheduleRetry(memberId, rt, rt.holdUntil);
  }

  /** 보류 문장. 넓은 까닭(blocked·api_outage) 안의 진짜 까닭(로그인·AI 회사 장애)을 알면 그것을 적는다. */
  private holdNote(memberId: string, reason: string): string {
    if (reason === "api_outage" && this.apiRecovery.providerHeld(memberId)) return PROVIDER_OUTAGE_NOTE;
    const member = ["blocked", "backend_down", "offline"].includes(reason) ? this.store.getMember(memberId) : null;
    return (reason === "blocked" ? member && loginStopped(member) && LOGIN_NOTE : launchHoldNote(member?.lastError)) || (HOLD_NOTES[reason] ?? reason);
  }
  private hold(d: Delivery, reason: string): void {
    this.store.markHeld(d.id, reason);
    if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "held", this.holdNote(d.memberId, reason));
  }

  private requeue(d: Delivery): void {
    this.store.setDeliveryStatus(d.id, "queued");
    if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "queued");
  }

  private markDelivered(d: Delivery): void {
    this.store.markDelivered(d.id);
    if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "delivered");
    if (d.refType === "decision" && d.refId && this.store.getDecision(d.refId)?.status === "answered") {
      this.store.setDecisionStatus(d.refId, "delivered");
    }
  }

  private isBusy(member: Member): boolean {
    return this.coreCompactFenced(member) || this.runtime(member.id).turn !== null || !!this.runners.get(this.backendOf(member))?.isBusy(member.id);
  }

  /**
   * 핫픽스 B: 턴은 끝났고 Codex 가 띄운 백그라운드 프로그램 때문에만 바쁜 팀장이면 그 프로그램 수, 아니면 null(CoreRunner.backgroundTerminals).
   * 명부에는 쉬는 중으로 보이지만 입력은 넣지 않는다(isBusy 그대로). 잠재우기·보관·CLI 바꾸기 거절의 까닭, 잠재울 후보, 보이는 상태를 가를 때만 쓴다.
   */
  private lingering(member: Member): number | null {
    if (member.origin === "manual" || member.status === "working" || member.status === "blocked" || this.coreCompactFenced(member) || this.runtime(member.id).turn !== null) return null;
    const runner = this.runners.get(this.backendOf(member));
    return runner instanceof CoreRunner ? runner.backgroundTerminals(member.id) : null;
  }

  /**
   * 핫픽스 C: 턴은 끝났고 Claude 가 띄운 뒤 작업 때문에만 core 가 working 인 팀장인가(CoreRunner.claudeBackground). 쉬는 중으로 보이고 전달은 받지만
   * (isBusy false), 끝내거나 다시 열면 그 작업이 죽으므로 잠재우기·보관·CLI 바꾸기는 그 까닭으로 거절하고 설정 적용·병렬 바꾸기·압축은 그 작업이 끝난 뒤로 미룬다.
   */
  private claudeLingering(member: Member): boolean {
    if (member.origin === "manual" || member.status === "working" || member.status === "blocked" || this.coreCompactFenced(member) || this.runtime(member.id).turn !== null) return false;
    const runner = this.runners.get(this.backendOf(member));
    return runner instanceof CoreRunner && runner.claudeBackground(member.id);
  }

  /**
   * 0.2.11(Codex 0.172.0): 쉬는 중이고 화면에 Codex 의 백그라운드 터미널이 남은 팀장이면 그 수, 아니면 null(CoreRunner.codexIdleBackground).
   * 0.172 는 그 터미널을 남긴 턴 끝을 done 으로 알려 lingering(0.166 의 working)에 걸리지 않는다. 전달은 받지만(isBusy false) 잠재우기·보관·
   * CLI 바꾸기는 0.166 과 같은 까닭(…_background_program)으로 거절하고, 설정 적용(다시 열기)은 그 프로그램이 끝난 뒤로 미룬다.
   */
  private codexIdleLingering(member: Member): number | null {
    if (member.origin === "manual" || member.status === "working" || member.status === "blocked" || this.coreCompactFenced(member) || this.runtime(member.id).turn !== null) return null;
    const runner = this.runners.get(this.backendOf(member));
    return runner instanceof CoreRunner ? runner.codexIdleBackground(member.id) : null;
  }

  /**
   * 0.5.0: 턴은 끝났지만 하루 안에 남긴 Claude 의 뒤 작업이 돌고 있는가. 브리핑·제안이 이 팀장의 일을 '소식 없음'이나 다 된 일로 보지 않게 한다.
   * 개발 서버처럼 끝나지 않는 프로그램이 정말 멈춘 일을 끝없이 숨기지 않게 하루까지만 본다.
   */
  private workingBehind(member: Member): boolean {
    return this.jobsLeft(member.id) || this.claudeLingering(member) && this.store.backgroundAwaitingRuns(member.id).some(run => Date.now() - Date.parse(run.endedAt!) < 86_400_000);
  }

  /** 0.5.1: 턴은 끝났고 CLI 가 띄운 프로그램만 돌고 있는가(어느 CLI 든). */
  private lingersOn(member: Member): boolean { return this.claudeLingering(member) || this.lingering(member) !== null || this.codexIdleLingering(member) !== null; }

  /** 0.5.0: 서버에 맡긴 일(run 의 job)이 기다리거나 돌고 있는가. */
  private jobsLeft(memberId: string): boolean { return (programRuns(this.store)?.jobs.pending(memberId).length ?? 0) > 0; }

  /** 0.4.0(S6): 이 팀장이 자기 폴더의 파일을 지금 바꿀 수 있는가(턴·띄우기·다시 열기·뒤 작업). */
  private folderBusy(member: Member): boolean {
    const rt = this.runtimes.get(member.id);
    return member.status === "working" || member.status === "blocked" || this.jobsLeft(member.id) || !!(rt && (rt.starting || rt.reopening || rt.closing || rt.worktreeHold)) || !!this.pendingLifecycle(member.id)
      || this.isBusy(member) || this.lingering(member) !== null || this.claudeLingering(member) || this.codexIdleLingering(member) !== null;
  }

  /** Count persisted executions before admitting new work, including unknown/received turns. */
  private activeAutomaticTurns(): number {
    let count = 0;
    for (const id of this.turnHolders()) { const member = this.store.getMember(id); if (!member || !isLeadKind(member.kind)) count++; }
    return count;
  }

  // ---- 0.3.0 팀장별 작업본: 턴 시작·끝 점검(W9) ----

  /**
   * 펌프가 턴을 열었다. 작업본 팀장(기록 active)이면 본판 status 를 읽기 시작해 둔다(턴을 늦추지 않게 기다리지 않는다). 공용 팀장(작업본 기록
   * 없는 worker)은 공용 세션의 턴으로 시각만 적는다. 총괄(비서 모드의 PM 포함)·비서·본사 AI 는 지침상 코드를 고치지 않아 세지 않는다(통합 담당 결정:
   * 작업본 팀장의 완료 보고가 총괄을 깨워도 그 턴의 본판 변경 알림이 빠지지 않게). 기록 없는 세션의 턴에는 git 을 부르지 않는다.
   */
  private noteTurnStart(member: Member, rt: Runtime, turn: Turn): void {
    // 0.3.1(R1): 비서(모드 켜짐)의 일하는 턴이면 '하는 일' 표를 연다.
    if (talksAsSecretary(this.store, member)) { this.secretaryTurns.beginSecretaryActivity(member, turn); return; }
    if (member.kind !== "worker") return;
    const wt = this.store.getWorktreeForMember(member.id);
    if (wt?.state === "active") {
      const project = this.store.getProject(member.projectId);
      rt.worktreeTurn = { turn, startedAt: Date.now(), base: project ? this.worktrees.baseStatusOf(project) : Promise.resolve(null) };
    } else if (!wt) this.sharedTurnAt.set(member.projectId, Date.now());
  }

  /** 턴이 끝났다(onTurnEnd). 작업본 팀장이면 점검을 뒤에서 돌리고(턴 끝을 늦추지 않는다), 공용 팀장이면 시각만 적는다. 그 밖의 세션은 세지 않는다. */
  private noteTurnEnd(member: Member, rt: Runtime, turn: Turn | null, reason?: string | null): void {
    // 0.3.1(R1): 턴 끝 사건에서 비서의 '하는 일'을 지운다(그 턴의 것만).
    if (member.kind !== "worker") { const entry = this.secretaryActivity.get(member.id); if (entry && (!turn || entry.turn === turn)) this.secretaryTurns.endSecretaryActivity(member.id, entry); }
    const started = rt.worktreeTurn && rt.worktreeTurn.turn === turn ? rt.worktreeTurn : null;
    rt.worktreeTurn = null;
    if (member.kind !== "worker") return;
    if (V040_READY.checkpoints) this.checkpoints.end(member.id, turn?.startedAt, reason === CLAUDE_BACKGROUND_REASON);
    if (!this.store.getWorktreeForMember(member.id)) { this.sharedTurnAt.set(member.projectId, Date.now()); return; }
    // 점검이 도는 동안은 표시해 둔다: 완료 보고 직후 부른 team_merge 가 잠금 밖에서 이 점검까지 끝나기를 기다린다(worktree-merge.ts awaitDoneTurnEnd).
    this.worktreeTurnEnding.set(member.id, (this.worktreeTurnEnding.get(member.id) ?? 0) + 1);
    void this.onWorktreeTurnEnd(member.id, started)
      .catch(error => { if (!this.closed) console.warn(`[worktree] ${member.id}: 턴 끝 점검 실패 (${(error as Error).message})`); })
      .finally(() => {
        const left = (this.worktreeTurnEnding.get(member.id) ?? 1) - 1;
        if (left > 0) this.worktreeTurnEnding.set(member.id, left); else this.worktreeTurnEnding.delete(member.id);
      });
  }

  /**
   * W9 턴 끝 점검(작업본 팀장만, 비동기): 진행 중 표시(rebase·merge 등)가 있으면 그 알림 하나, 없으면 HEAD 가 자기 브랜치인지 보고 아니면 알림 하나
   * (같은 상태로 되풀이하지 않는다). 앞섬·뒤처짐·미커밋을 기록에 적고, 이 턴 동안 바뀐 본판 파일을 알린 뒤, 미뤄 둔 맞추기(ff_pending)를 한다.
   */
  async onWorktreeTurnEnd(memberId: string, started: WorktreeTurnStart | null): Promise<void> {
    if (this.closed) return;
    const member = this.store.getMember(memberId);
    const wt = member ? this.store.getWorktreeForMember(memberId) : null;
    // 반영할 수 없는 작업본(기록 active 가 아님·폴더 없음)이면 '반영 기다림' 표시는 할 일이 없다.
    if (!member || !wt || wt.state !== "active" || !existsSync(wt.path)) { this.worktrees.clearMergeWaiting(memberId); return; }
    const project = this.store.getProject(wt.projectId);
    if (!project) return;
    try { await this.worktreeTurnEndChecks(member, wt, project, started); }
    finally { this.wakeMergeWaiters(memberId); this.worktrees.checkOverlaps(wt.projectId); }
  }

  /** W9 턴 끝 점검의 본문(onWorktreeTurnEnd). */
  private async worktreeTurnEndChecks(member: Member, wt: WorktreeRecord, project: Project, started: WorktreeTurnStart | null): Promise<void> {
    const memberId = member.id;
    const noted = (this.runtime(memberId).worktreeNoted ??= {});
    const ops = this.worktrees.inProgressOf(wt);
    if (ops.length) {
      const key = ops.join(", ");
      if (noted.op !== key) { noted.op = key; this.worktreeNote(member, textRef("worktree.op_in_progress", { ops: key })); }
    } else {
      noted.op = undefined;
      const head = this.worktrees.headBranchOf(wt);
      if (head !== wt.branch) {
        const key = head ?? "HEAD";
        if (noted.branch !== key) { noted.branch = key; this.worktreeNote(member, textRef("worktree.branch_changed", { branch: wt.branch, head: key })); }
      } else noted.branch = undefined;
    }
    const sum = await this.worktrees.summaryOf(wt);
    if (this.closed) return;
    const now = Date.now();
    if (this.store.getWorktree(wt.id)?.state === "active") {
      this.store.patchWorktree(wt.id, { lastActiveAt: now, ...(sum ? { lastAhead: sum.ahead, lastBehind: sum.behind, lastDirty: sum.dirty, lastCheckedAt: now } : {}) });
    }
    if (started) await this.noticeBaseWrites(member, wt, project, started);
    if (!this.closed) await this.pendingFfAtTurnEnd(memberId, wt.id);
  }

  /**
   * 12-21 실측: 이 팀장이 일하는 중이라 team_merge 가 거절됐던(merge_member_working, '반영 기다림' 표시) 총괄·PM 을 이 턴 끝(W9 점검 뒤)에 한 번 깨운다.
   * 그사이 이 팀장의 새 업무 턴이 이미 시작됐으면 표시를 두고 그 턴 끝에 한다(깨워도 다시 거절된다. 업무 턴의 끝은 늘 이 자리를 지난다).
   * 압축·제어 턴이나 다시 열기는 이 자리를 지나지 않으므로 기다리지 않고 보낸다. 거절당한 세션이 없어졌으면 보내지 않는다.
   */
  private wakeMergeWaiters(memberId: string): void {
    if (this.closed || !this.worktrees.hasMergeWaiting(memberId)) return;
    if (this.runtimes.get(memberId)?.turn?.kind === "work") return;
    const member = this.store.getMember(memberId);
    const leads = this.worktrees.takeMergeWaiting(memberId);
    if (!member) return;
    const text = formatSystem(this.store.renderText(textRef("worktree.merge_member_idle", { name: member.name })));
    for (const leadId of leads) {
      const lead = this.store.getMember(leadId);
      if (!lead || lead.projectId !== member.projectId) continue;
      this.store.enqueue({ projectId: lead.projectId, memberId: lead.id, kind: "system", text, wake: true });
      void this.pump(lead.id);
    }
  }

  /** 그 팀장의 다음 전달 앞에 시스템 줄 하나(깨우지 않는다). */
  private worktreeNote(member: Member, ref: ServerTextRef): void {
    if (this.store.getMember(member.id)) this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: formatSystem(this.store.renderText(ref)), wake: false });
  }

  /**
   * 이 시각 뒤로 이 프로젝트의 공용 팀장(작업본 기록 없는 worker)이 턴을 돌았거나 지금 일하는 중이다. 총괄(비서 모드의 PM 포함)·비서·본사 AI 는
   * 세지 않는다(지침상 코드를 고치지 않는다, 통합 담당 결정).
   */
  private sharedActiveSince(projectId: string, since: number): boolean {
    if ((this.sharedTurnAt.get(projectId) ?? 0) >= since) return true;
    for (const m of this.store.listMembers(projectId)) {
      if (m.kind !== "worker" || this.store.getWorktreeForMember(m.id)) continue;
      if (this.isBusy(m)) return true;
    }
    return false;
  }

  /**
   * W9 본판 변경 감지: 턴 시작 때와 끝의 본판 status 를 견주어 새로 생기거나 상태 글자가 바뀐 경로가 있고, 그동안 공용 팀장이 돌지 않았으면
   * 그 팀장에게 시스템 줄 하나, 총괄(PM)에게 아직 알리지 않은 경로만 알림 하나. 공용 팀장이 같이 돌았으면 누구의 것인지 몰라 알리지 않는다.
   * 총괄·비서의 턴은 세지 않는다(작업본 팀장의 완료 보고가 총괄을 깨워도 알린다). 막지는 않는다(D11).
   */
  private async noticeBaseWrites(member: Member, wt: WorktreeRecord, project: Project, started: WorktreeTurnStart): Promise<void> {
    const before = await started.base;
    if (this.closed || !before || this.sharedActiveSince(project.id, started.startedAt)) return;
    const after = await this.worktrees.baseStatusOf(project);
    if (this.closed || !after || this.sharedActiveSince(project.id, started.startedAt)) return;
    const changed = [...after.entries()].filter(([path, state]) => before.get(path) !== state).map(([path]) => path).sort();
    if (!changed.length) return;
    const list = (paths: string[]) => paths.slice(0, 10).join(", ") + (paths.length > 10 ? ", …" : "");
    this.worktreeNote(member, textRef("worktree.wrote_base", { files: list(changed), worktree: wt.path }));
    const seen = this.baseWritesNoted.get(project.id) ?? [];
    const fresh = changed.filter(path => !seen.includes(`${path}	${after.get(path)}`));
    if (!fresh.length) return;
    this.baseWritesNoted.set(project.id, [...seen, ...fresh.map(path => `${path}	${after.get(path)}`)].slice(-BASE_WRITES_NOTED_MAX));
    const lead = this.store.getConductor(project.id);
    if (lead) this.store.enqueue({ projectId: project.id, memberId: lead.id, kind: "system", text: formatSystem(this.store.renderText(textRef("worktree.wrote_base_lead", { name: member.name, files: list(fresh) }))), wake: false });
  }

  /**
   * W9·W11: 미뤄 둔 맞추기(ff_pending). 턴이 없고 깨우는 전달이 줄에 없을 때 프로젝트 잠금(짧게 기다림) 안에서 worktreeHold 를 세우고
   * applyPendingFf(깨끗하면 ff, ff 할 수 없으면 내림). 잠금을 못 잡으면 다음 턴 끝에 한다. 끝나면 남은 전달을 다시 민다.
   */
  private async pendingFfAtTurnEnd(memberId: string, worktreeId: string): Promise<void> {
    const rt = this.runtime(memberId);
    const blocked = () => !!(rt.turn || rt.starting || rt.reopening || rt.closing) || this.store.listPending(memberId).some(d => d.wake);
    if (this.closed) return;
    const first = this.store.getWorktree(worktreeId);
    if (!first?.ffPending || first.state !== "active" || blocked()) return;
    try {
      await this.worktrees.withLock(first.projectId, WORKTREE_FF_LOCK_WAIT_MS, async () => {
        const wt = this.store.getWorktree(worktreeId);
        if (!wt?.ffPending || wt.state !== "active" || blocked()) return;
        rt.worktreeHold = true;
        try { await this.worktrees.applyPendingFf(wt); }
        finally { rt.worktreeHold = false; }
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "worktree_busy") && !this.closed) console.warn(`[worktree] ${memberId}: 미뤄 둔 맞추기 실패 (${(error as Error).message})`);
    }
    if (!this.closed && this.store.listPending(memberId).length) void this.pump(memberId);
  }

  /** 자리를 잡은 세션(끝나지 않은 실행·서버가 연 턴·core 가 일하는 중으로 본 세션). 동시 상한 둘(전체·작업본)이 같은 셈을 쓴다. */
  private turnHolders(): Set<string> {
    const ids = new Set<string>();
    for (const run of this.store.listPendingExecutions()) {
      const member = this.store.getMember(run.memberId);
      if (member && this.backendOf(member) === "core" && this.store.memberRevisions(member.id).sessionGeneration === run.identity.sessionGeneration) ids.add(member.id);
    }
    for (const [id, rt] of this.runtimes) if (rt.turn) ids.add(id);
    for (const member of this.store.listAllMembers()) if (member.origin !== "manual" && member.status !== "offline" && member.status !== "asleep" && this.backendOf(member) === "core" && this.coreOccupiesSlot(member.id)) ids.add(member.id);
    return ids;
  }

  private coreOccupiesSlot(memberId: string): boolean {
    const runner = this.runners.get("core");
    return !!runner && (runner.occupiesTurnSlot ? runner.occupiesTurnSlot(memberId) : runner.isBusy(memberId));
  }

  /** 새 설정으로 다시 여는 중인 세션과 차례를 기다리는 세션(할 일이 없는 것만 기다린다). */
  private readonly processes: OrchestratorDeps["processes"];
  private readonly configReopening = new Set<string>();
  private readonly configQueue = new Set<string>();

  private resumePumps(): void {
    if (this.closed) return;
    this.releaseSlots();
    for (const member of this.store.listAllMembers()) if (this.configPending(member) || this.store.listPending(member.id).length) void this.pump(member.id);
  }

  private releaseSlots(): void {
    const ids = [...this.waiting];
    this.waiting.clear();
    for (const id of ids) void this.pump(id);
  }

  // ---- 압축 ----
  private async beginCompact(member: Member, project: Project, runner: Runner, rt: Runtime, focus: string): Promise<void> {
    const state = this.store.ensureContextState(member.id);
    if (state.compaction?.phase !== "queued") {
      // 예약이 이미 돌았거나 닫혔는데 요청 표시만 남았다. 압축을 넣는 사이(예약이 아직 queued 인 동안) 온 실행기 이벤트가 표시를 되살린 것이다
      // (reconcileCoreCompact). 남겨 두면 전달마다 여기서 돌아가 그 팀장의 대기열이 영영 멈춘다. 표시를 지우고 전달을 이어 간다.
      rt.compactRequest = null;
      rt.again = true;
      return;
    }
    this.requireActive(this.store.requireProject(project.id));
    const turn: Turn = { kind: "compact", text: "", interrupted: false };
    rt.turn = turn; // admission은 첫 await 이전에 예약한다.
    rt.compactRequest = null;
    const result = await this.safeSend(() => this.pumpWait(member.id, "compact", () => runner.compact(this.runnerMember(member, project), focus, this.writeRunFiles(member, project)), runner));
    if (rt.turn !== turn) return;
    const latest = this.store.ensureContextState(member.id);
    if (latest.compaction?.phase === "succeeded") { this.endCompact(member.id, rt, null); return; }
    if (result.ok) {
      rt.compactBusySince = null;
      this.store.appendActivity(member.id, "compact", textRef("activity.compact_start", { pct: `${member.contextPct ?? "?"}%` }));
      this.store.patchMember(member.id, { status: "working" });
      const id = latest.compaction?.id;
      rt.compactTimer = setTimeout(() => {
        rt.compactTimer = null;
        try {
          const current = this.store.getContextState(member.id);
          if (!current?.compaction || current.compaction.id !== id || !["sending", "running"].includes(current.compaction.phase)) return;
          this.store.saveContextState({ ...current, compaction: { ...current.compaction, phase: "uncertain", reason: "completion_timeout" } });
          this.store.appendActivity(member.id, "error", textRef("activity.compact_unconfirmed"));
          this.noticeCompactUnconfirmed(member.id, current.compaction.id);
        } catch (e) { console.error("압축 시간 초과 처리 실패:", member.id, e); }
      }, this.timings.compactTimeoutMs);
      return;
    }
    // 실행기는 압축 명령을 넣기 전에 기준선(받을 터미널)부터 저장한다. 결과를 모르는 실패(단계 제한, 끊긴 응답)라도 기준선이 없으면 넣은 적이 없고,
    // 단계 제한 뒤에는 실행기도 더 진행하지 않는다(CoreRunner.compact). 예전에는 이것을 '불확실'로 적어, 묶인 터미널이 없는 미확정 압축이
    // 어떤 조작으로도 풀리지 않은 채 남았다. 넣지 못한 것으로 보고 다시 예약한다.
    const unknownEffect = !["not_written", "rejected"].includes(result.deliveryEffect ?? "unknown");
    const neverWritten = unknownEffect && runner instanceof CoreRunner && (latest.baseline?.coreCompact as CoreCompactState | undefined)?.id !== latest.compaction?.id;
    const uncertain = unknownEffect && !neverWritten;
    const retryable = !uncertain && (neverWritten || result.deliveryEffect === "rejected" || ["busy", "blocked", "input_busy", "down"].includes(result.reason));
    // 입력칸의 글·창·CLI 상태 때문에 압축을 못 넣는 동안 전달은 모두 압축 뒤에 선다. 끝없이 되풀이하면 그 직원의 전달이 이유 없이 굶는다.
    if (retryable) rt.compactBusySince ??= Date.now(); else rt.compactBusySince = null;
    const retry = retryable && Date.now() - rt.compactBusySince! < this.timings.inputBusyLimitMs;
    if (retryable && !retry) rt.compactBusySince = null;
    if (latest.compaction && (latest.compaction.phase !== "failed" || retry)) this.store.saveContextState({ ...latest,
      compaction: { ...latest.compaction, phase: uncertain ? "uncertain" : retry ? "queued" : "failed",
        reason: uncertain ? "send_uncertain" : neverWritten ? "backend_down" : result.reason === "input_busy" ? "draft" : result.reason === "blocked" ? "blocked" : result.reason === "down" ? "backend_down" : retryable ? "working" : "provider_error",
        finishedAt: !uncertain && !retry ? new Date().toISOString() : null } });
    if (uncertain) {
      this.store.appendActivity(member.id, "error", textRef("activity.compact_uncertain"));
      return;
    }
    rt.turn = null;
    if (retry) { rt.compactRequest = focus; this.retryLater(member.id, rt, this.timings.retryMs); }
    else {
      rt.skipCompact = true; rt.again = true;
      this.store.appendActivity(member.id, "error", neverWritten ? textRef("activity.compact_failed_engine")
        : retryable ? textRef("activity.compact_failed_busy") : textRef("activity.compact_failed", { detail: detailParam(result.detail ?? result.reason) }));
    }
    this.settle(this.store.requireMember(member.id));
    this.releaseSlots();
  }

  /**
   * 0.2.7 묶음 1(점검 D1-1): 넣은 압축의 끝을 기한(compactTimeoutMs) 안에 확인하지 못해 '결과 모름'이 되면 그 팀장에게 가는 전달이 모두 멈춘다
   * (하위 폴더 압축으로 몇 시간 막혔고 그동안 서버 알림이 0건이었다). 대표에게 '막힘'(푸시)으로 한 번 알리고 할 일('중단')을 적는다. 압축마다 한 번.
   * 그 팀장의 펌프 판정 compacting 은 지켜보기 기한이 있어(pump-verdict watch "compact") 기한을 넘기면 대기 사유가 '이유 없는 대기'(확인 필요)로 바뀐다.
   */
  private noticeCompactUnconfirmed(memberId: string, compactionId: string): void {
    const member = this.store.getMember(memberId);
    if (!member) return;
    // 압축마다 한 번(완료 확인 타이머와 정체 점검 두 길이 부른다). 이미 알렸으면 Mac 알림도 다시 내지 않는다.
    if (this.store.getMessage(`msg_compact_unconfirmed_${compactionId}`)) return;
    const message = this.store.createMessage({ id: `msg_compact_unconfirmed_${compactionId}`, projectId: member.projectId, memberId: member.id, who: "시스템", kind: "막힘", text: textRef("chat.compact_unconfirmed", { name: member.name }) });
    this.store.afterCommit(() => this.notifyInbox(message.title, message.body));
  }

  /** 압축 턴 정리. 실패해도 대기열은 멈추지 않는다. nothing: 압축할 것이 없어 끝남(활동 줄은 실행기가 남겼다, 압축 뒤 처리도 하지 않는다). */
  private endCompact(memberId: string, rt: Runtime, error: ServerTextParam | null, nothing = false): void {
    rt.turn = null;
    if (rt.compactTimer) clearTimeout(rt.compactTimer);
    rt.compactTimer = null;
    rt.skipCompact = true;
    const member = this.store.getMember(memberId);
    if (member) {
      if (error) {
        this.store.appendActivity(memberId, "error", textRef("activity.compact_failed", { detail: error }));
      } else if (!nothing) {
        this.afterCompacted(member);
      }
      if (member.status !== "asleep") this.settle(this.store.requireMember(memberId));
      if (member.status !== "asleep") void this.pump(memberId);
    }
    this.releaseSlots();
  }

  /** 0.2.7: 세션이 내려가면 그 서브에이전트도 함께 끝난다. 수는 모름으로 둔다(다음에 띄운 CLI 를 실행기가 다시 잰다). */
  private subagentsDown(memberId: string): Pick<Member, "subagents" | "subagentState"> {
    return { subagents: 0, subagentState: { quality: "unknown", count: null, observedAt: null, sessionGeneration: this.store.memberRevisions(memberId).sessionGeneration } };
  }

  /**
   * 0.3.1(C3, 검토 engine-4): 압축이 끝났다(서버가 넣은 압축·Claude 가 쉬는 동안 스스로 한 압축). 같은 세션·같은 세대라도 앞 봉투의 판 요약은 요약문 속에 흐려졌으니
   * 비서의 판 요약 열쇠를 지워 다음 봉투에 판 요약을 다 싣는다('앞과 같음' 한 줄만 가면 비서가 열린 결재·요청을 모른다). 0.2.7 의 압축 뒤 상시 규칙 다시 싣기와 같은 까닭이다.
   * 이어받기(지난 대화)는 찾기(recall)를 켠 판에서만 다시 싣는다. 끈 판에서는 같은 세션의 압축 요약에 그 대화가 들어 있고, 열린 요청·결재는 판 요약이 다시 싣는다.
   */
  private noteCompactedForSecretary(member: Member): void {
    if (member.kind === "secretary") this.secretaryTurns.noteCompacted(member.id);
  }

  private afterCompacted(member: Member): void {
    if (this.backendOf(member) !== "core") this.store.patchMember(member.id, { contextPct: null });
    this.store.appendActivity(member.id, "compact", textRef("activity.compact_done"));
    this.noteCompactedForSecretary(member);
    noteStaleOwnerAddress(this.store, member);
    noteStaleOwnerMemory(this.store, member);
    // 0.2.7 묶음 5: 띄운 뒤 바뀐 대표 상시 규칙은 알림 글로만 받았다. 요약에서 흐려지지 않게 지금 목록을 다음 봉투에 다시 싣도록 적는다
    // (대기열에 미리 두지 않는다 — project-rules.ts 머리말). 넘겨받은 세션은 아래 규칙 전체에 들어 있다.
    if (member.origin !== "adopted") { noteRulesAfterCompact(this.store, member); return; }
    // 넘겨받은 세션은 규칙이 시스템 프롬프트에 없어 요약에서 흐려진다(스킬 §4).
    const project = this.store.requireProject(member.projectId);
    const text = formatSystem(`압축 뒤 규칙을 다시 보냅니다. 단, 이 세션에는 iamceo 도구(post·ask·status·file·todo)가 연결되어 있지 않으니 찾지 말고, 보고와 질문은 턴 마지막 글로 하세요. 서버가 그 글을 총괄에게 전합니다.\n\n${this.rulesFor(member, project)}`);
    if (!this.store.listPending(member.id).some((d) => d.text === text)) {
      this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text, wake: false });
    }
  }

  // ---- 실행기 이벤트 ----
  private async onRunnerEvent(e: RunnerEvent): Promise<void> {
    if (this.closed) return;
    const member = this.store.getMember(e.memberId);
    if (!member) {
      const rt = this.runtimes.get(e.memberId);
      if (rt && e.type === "turn_end") {
        this.clearRuntime(e.memberId, rt);
        this.releaseSlots();
      }
      return;
    }
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    if (e.sessionGeneration !== undefined && e.sessionGeneration !== generation) return;
    if (e.terminalId && member.paneId && e.terminalId !== member.paneId) return;
    if (this.runtime(member.id).closing) return;
    this.reconcileCoreCompact(member);
    if (e.turn !== undefined && e.turn !== null) {
      const previous = this.observedTurns.get(member.id);
      const same = previous?.generation === generation && previous.terminal === (e.terminalId ?? member.paneId);
      if (same && (e.turn < previous.turn || (e.type === "turn_end" && e.turn <= previous.ended))) return;
      this.observedTurns.set(member.id, { generation, terminal: e.terminalId ?? member.paneId, turn: e.turn, ended: e.type === "turn_end" ? e.turn : same ? previous.ended : -1 });
    }
    const pending = this.store.listPendingExecutions().filter(r => r.memberId === member.id && r.identity.sessionGeneration === generation && (!e.terminalId || !r.identity.terminalId || e.terminalId === r.identity.terminalId));
    const at = e.observedAt ?? new Date().toISOString();
    // 0.2.9: 아직 넣는 중인 봉투(쓰기 결과도 수신 확인도 없음)의 실행. 그 사이의 관측(Codex 가 뜨며 스스로 도는 턴 등)은 이 봉투가 한 일이 아닐 수 있어,
    // 쓰기 결과가 나올 때까지 이 실행의 시작·턴 번호·끝으로 적지 않는다(settleDispatch 가 정한다).
    const writing = new Set(pending.filter(run => this.awaitedWrites.has(run.runId) && !run.inputReceivedAt).map(run => run.runId));
    // 실행기가 남기는 알림 줄(notice)은 CLI 가 일한 근거가 아니다. 마지막 진전 시각을 바꾸면 멈춘 업무의 '진전 없음' 표시가 지워진다.
    if ((e.type === "activity" && !e.notice) || (e.type === "status" && e.status === "working" && (!e.observation || e.observation.freshness === "fresh"))) for (const run of pending) {
      if (writing.has(run.runId)) continue;
      this.store.saveExecutionJournal({ ...run, turn: e.turn ?? run.turn, phase: "running", startedAt: run.startedAt ?? at, lastProgressAt: at, updatedAt: at });
      if (!run.startedAt) noteTurnStarted(this.store, member, run);
    }
    switch (e.type) {
      case "hook_turn_ok":
        // 0.2.14: 한도에 걸린 뒤 성공한 턴(훅)이 있으면 한도 보류를 푼다. 나머지 판정은 바꾸지 않는다.
        if (this.apiRecovery.turnSucceeded(member.id, e.at)) void this.pump(member.id);
        return;
      case "input_ready":
        // 검토 지적 6: 입력칸이 빈 것이 보였다. 압축 글 상태 줄은 더 맞지 않는다(전달이 들어가 CLI 가 일하기 전이라도).
        if (member.lastError === ERROR_CODES.last_error_compact_draft.ko && !this.keepsDraftNote(member, false)) this.store.patchMember(member.id, { lastError: null });
        this.recheckMemberDelivery(member.id);
        if (member.kind === "secretary") this.aiAuto.uncovered(member.projectId);
        return;
      case "status":
        // K(E2): 승인 창 앞이던 팀장이 다른 상태로 가면(터미널에서 먼저 답함) 그 도구 승인 카드를 닫는다.
        this.toolPermissions.memberStatus(member.id, e.status);
        // 관측을 명부에 적기 전에, 저장돼 있던 막힘의 까닭을 이미 알린 것으로 잇는다.
        if (e.status === "blocked") this.recallBlockedNotice(member);
        if (this.apiRecovery.holdReason(member.id) === "api_outage" && this.store.requireMember(member.id).statusObservation?.error?.code === "network_outage" && e.status === "idle") return;
        // 0.2.7 배포 전 확인 검토(real-cli P3): 압축을 멈춘 뒤 입력칸에 글이 남았다는 상태 줄은 쉬는 중 알림으로 지우지 않는다(그 글은 그대로다. 늦게 온 쉬는 중
        // 알림이 방금 남긴 줄을 지웠다). CLI 가 일하기 시작하면(대표가 그 글을 보냈거나 지운 뒤 전달이 들어감) 지운다.
        if (["idle", "working"].includes(e.status) && (!e.observation || e.observation.freshness === "fresh") && member.lastError && member.fenceCode !== "control_unknown" && !this.keepsUsageNote(member) && !this.keepsDraftNote(member, e.status === "working") && member.lastError !== MODEL_REFUSED_NOTE) this.store.patchMember(member.id, { lastError: null });
        if (e.status === "working" || e.observation?.freshness === "stale") this.invalidateCoreMeasurement(member);
        if (e.status === "idle" && e.turn !== undefined && e.turn !== null && pending.some(run => !writing.has(run.runId) && run.turn !== null && e.turn! > run.turn)) {
          this.endExecution(member, "success", "서버 부재 중 더 뒤의 종결 turn을 확인했습니다", null, undefined, false, writing);
          this.runtime(member.id).turn = null;
          this.releaseSlots();
        }
        if (e.status === "gone") {
          // 실행기가 종료를 알렸다(엔진이 끝났다고 답했거나 그 터미널을 모른다고 답했다). 실행을 끝내기 전에 그 터미널에 묶인 상태부터 정리한다.
          this.releaseGoneTerminal(member.id, e.terminalId ?? member.paneId);
          const lost = restartLossOf(e.exit?.reason, e.exit?.exitCode);
          this.endExecution(member, "interrupted", e.exit?.reason ?? textRef("why.terminal_ended_or_gone"), e.exit?.exitCode ?? null, e.turn, lost !== null && this.restartReopen.noteRestartLoss(member, lost));
          if (e.exit) {
            const detail = exitDetail(e.exit.reason, e.exit.exitCode);
            if (member.lastError !== detail) this.store.appendActivity(member.id, endedByRestart(e.exit.reason) ? "system" : "error", exitActivity(e.exit.reason, e.exit.exitCode));
            // 한도로 보류 중인 팀장의 표시는 남긴다('말을 걸면 이어 연다'는 안내는 한도가 풀릴 때까지 맞지 않는다). 종료 사유는 활동에 남았다.
            if (!this.keepsUsageNote(this.store.requireMember(member.id))) this.store.patchMember(member.id, { lastError: detail.slice(0, 500) });
          }
        }

        if (e.usageLimit) {
          this.endExecution(member, "error", e.usageLimit.raw, null, e.turn);
          this.runtime(member.id).turn = null;
          this.apiRecovery.usageFailure(member, e.usageLimit.raw, e.usageLimit);
          this.releaseSlots();
        }
        // D2-6: 응답 기다림 화면 한 번은 장애가 아니다. networkRetryNoticeMs 동안 이어질 때만 장애로 연다(noteNetworkRetry).
        if (e.observation !== undefined) this.noteNetworkRetry(member, e.observation?.error?.code === "network_retry");
        // 한도로 보류 중인 팀장의 막힘 사유(usage_limit)는 CLI 의 쉬는 중·일하는 중 보고(막힘 사유 없음)로 지우지 않는다. 한도 그룹에서 풀릴 때 지운다.
        const keepUsageReason = e.blockedReason === null && this.store.requireMember(member.id).blockedReason === "usage_limit" && this.apiRecovery.usageLimited(member.id);
        if ((e.blockedReason !== undefined && !keepUsageReason) || e.observation !== undefined) this.store.patchMember(member.id, {
          ...(e.blockedReason !== undefined && !keepUsageReason ? { blockedReason: e.blockedReason } : {}),
          ...(e.observation !== undefined ? { statusObservation: this.executionObservation(this.store.requireMember(member.id), e.observation, e.status) } : {}),
        });
        // 깨운 직후나 턴이 끝난 직후에는 DB 상태가 이미 idle 이다. 그때 온 준비 신호도 '아직 못 받음'으로 미뤄 둔 전달을 곧바로 다시 보내게 한다.
        if (e.status === "idle" && this.backendOf(member) === "core") {
          if (member.status !== "idle") this.recheckMemberDelivery(member.id, false);
          else if (!e.observation || e.observation.freshness === "fresh") this.recheckMemberDelivery(member.id, false, true);
        }
        return this.onStatus(this.store.requireMember(member.id), e.status);
      case "turn_end":
        // 0.4.0(S1): 이 턴에 훅으로 준 글을 받았으면 실행을 닫기 전에 붙인다(답 상태·보고 보완이 그 글까지 본다).
        this.confirmInterjected(member.id);
        // 0.3.1(C3): 비서의 턴 끝 글이 대표에게 하는 답이면 실행을 닫을 때 보고 보완을 묻지 않는다(답 글은 onTurnEnd 가 남긴다).
        this.savingTurnEnd(e, () => this.noteSecretaryFinal(member, e));
        // Gemini: 이어 띄운 뒤의 첫 턴이 같은 대화 id 로 끝났다. 그 대화가 이어 열린 것이다(새 대화였다면 첫 글을 받을 때 id 가 바뀌어 왔다).
        // 오류로 끝난 턴은 근거가 아니다(대화가 만들어지기 전에 끝났을 수 있다): 표식을 남겨 다음 턴에서 가린다.
        if (!e.isError) this.runtime(member.id).resumedConversation = null;
        // Gemini 는 agy 오류 글 규칙(classifyGeminiTurnError)의 갈래로 같은 울타리를 친다(Claude·Codex 는 예전 낱말 그대로).
        const geminiKind = member.cli === "gemini" && e.isError ? classifyGeminiTurnError(e.errorText ?? "") : null;
        if (this.backendOf(member) === "core" && e.isError && (member.cli === "gemini" ? geminiKind === "usage_limit" || geminiKind === "auth" : /quota|rate.?limit|usage.?limit|authentication|unauthorized|한도|인증/i.test(e.errorText ?? "") && classifyTurnError(e.errorText ?? "") !== "network")) {
          const reason = member.cli === "gemini" ? geminiKind === "auth" ? "processing_auth" : "processing_quota" : /auth|unauthorized|인증/i.test(e.errorText ?? "") ? "processing_auth" : "processing_quota";
          const due = new Date(Date.now() + this.timings.turnErrorRetryMs).toISOString();
          this.savingTurnEnd(e, () => { for (const run of pending) for (const id of run.deliveryIds) this.store.patchDeliveryRetry(id, { nextAttemptAt: due, retryScope: `member:${member.id}`, retryReason: reason }); });
        }
        {
          // 0.2.9: 아직 넣는 중인 봉투의 실행은 이 턴 끝으로 닫지 않는다. 쓰기 결과가 나오면 정한다(deferredEnds → settleDispatch).
          // 그 턴이 이 팀장의 다른 실행의 것이 아니면(기다리는 실행이 넣는 중인 것뿐이면) 팀장 단위의 턴 끝 처리(onTurnEnd: 턴 문맥·위임 확인·보고 대기 해제)도
          // 그때로 미룬다. 지금 하면 뜨면서 돈 턴의 끝이 곧 들어갈 진짜 턴의 문맥을 지운다.
          // 오류로 끝난 턴은 미루지 않는다(예전 그대로): 오류 끝은 보고 보완을 묻지 않고, 한도·로그인·장애 처리는 곧바로 해야 한다.
          const held: ReadonlySet<string> = e.isError ? new Set() : writing;
          const memberHandled = pending.length > held.size;
          for (const runId of held) this.deferredEnds.set(runId, { event: e, memberHandled });
          // 한 트랜잭션이라 아무것도 적히지 않았고, 턴 문맥(onTurnEnd)도 아직 건드리지 않았다. 처음부터 다시 해도 겹치지 않는다.
          this.savingTurnEnd(e, () => this.endExecution(member, e.isError ? "error" : "success", e.errorText ?? e.reason ?? null, e.exitCode ?? null, e.turn, false, held));
          if (held.size && !memberHandled) return;
        }
        if (e.isError && !pending.length && member.status === "error" && (member.lastError === (e.errorText ?? "오류") || member.lastError === MODEL_REFUSED_NOTE && modelRefused(e.errorText))) return;
        await this.onTurnEnd(member, e, pending);
        {
          // 0.2.14: 계정 바뀜으로 다시 열려다 일하는 중이라 미룬 팀장의 턴이 끝났다(한도에 다시 걸려 끝났으면 쉬는 중 보고가 오지 않는다). 지금 다시 연다.
          const wanted = this.runtime(member.id).accountReopenWanted;
          if (wanted) this.accounts.reopenWanted(member.id, wanted);
        }
        return;
      case "activity":
        this.store.appendActivity(member.id, e.kind, e.text, e.eventKey);
        if (member.kind === "root" && !e.notice) this.secretaryTurns.noteHqWork(member.id);
        // 0.2.7 묶음 5 검토: Claude 가 쉬는 동안 스스로 압축했다(서버가 시킨 압축이 아니라 afterCompacted 를 지나지 않는다). 대표 상시 규칙을 다음 봉투에 다시 싣는다.
        if (typeof e.text === "object" && e.text.code === "activity.claude_idle_compacted") { noteStaleOwnerAddress(this.store, member); noteStaleOwnerMemory(this.store, member); noteRulesAfterCompact(this.store, member); this.noteCompactedForSecretary(member); }
        // 0.2.7 배포 전 확인 검토(real-cli P3): 압축을 멈춘 뒤 입력칸에 남은 글을 IAMCEO 가 지우지 못했다(글자까지 같은지 모르는 긴 붙여넣기 자리표시 등).
        // 활동 줄만으로는 팀장 상태가 그대로 보여, 팀장의 상태 줄(lastError)에도 남긴다. 다른 글(보류·오류)이 있으면 덮지 않는다. 다음 턴이 시작되면 지워진다.
        if (typeof e.text === "object" && e.text.code === "activity.compact_draft_left" && !this.store.requireMember(member.id).lastError) this.store.patchMember(member.id, { lastError: ERROR_CODES.last_error_compact_draft.ko });
        return;
      case "context_usage":
        this.onContextUsage(member, e);
        return;
      case "session":
        if (e.sessionId !== member.sessionId) {
          this.store.patchMember(member.id, { sessionId: e.sessionId });
          // Gemini 는 첫 글을 받아야 대화 id 가 생긴다. 그 전에 '세션 확인 뒤로' 미뤄 둔 설정(실패가 아닌 보류)은 이제 같은 대화를 이어 열어 적용할 수 있다:
          // 보류를 풀어 다음에 쉴 때 syncConfig 가 다시 열게 한다. 풀지 않으면 재우고 깨우기 전까지 옛 설정으로 돈다.
          if (member.cli === "gemini" && !member.sessionId && e.sessionId) {
            const deferred = this.store.deferredMemberConfig(member.id);
            if (deferred && !deferred.failed) { this.store.clearDeferredMemberConfig(member.id); this.runtime(member.id).configGaveUp = null; }
          }
          // D4-9: 서버가 띄운 세션이 새 ID 를 얻었다(새로 띄운 Claude, Codex 세션을 알아냄). 사용량은 0 부터 센다.
          // Gemini(Antigravity CLI)는 떠 있는 터미널에서 대화가 바뀔 수 있다(터미널에서 새 대화를 열었다). 그때 agy 가 비용·토큰을 이어 세는지
          // 0 부터 다시 세는지 확인하지 못했다: 이어 센다면 '0 부터'로 적는 순간 앞 대화의 누적값이 새 대화의 첫 몫으로 한 번 더 들어간다.
          // 그래서 띄운 뒤 처음 알아낸 id 만 0 부터로 적고, 바뀐 id 는 처음 보는 세션으로 둔다(첫 값은 기준값일 뿐, 늘어난 몫부터 센다).
          if (e.sessionId && !(member.cli === "gemini" && member.sessionId)) this.registerUsageSession(member, e.sessionId);
          // Gemini: 알던 대화 id 가 다른 값으로 바뀌었다. 앞 대화는 이어지지 않았다.
          if (member.cli === "gemini" && member.sessionId && e.sessionId) this.onGeminiConversationReplaced(member);
        }
        return;
      case "subagents": {
        // 0.2.7(묶음 6): 지금 돌고 있는 서브에이전트 수. 상태(status)·전달은 바꾸지 않는다. 내려간 세션의 늦은 사건은 버린다.
        if (!member.paneId || ["asleep", "offline"].includes(member.status)) return;
        const count = e.quality === "unknown" ? null : e.count;
        const current = member.subagentState;
        if (member.subagents === (count ?? 0) && current?.quality === e.quality && current.count === count && current.sessionGeneration === generation) return;
        this.store.patchMember(member.id, { subagents: count ?? 0, subagentState: { quality: e.quality, count, observedAt: at, sessionGeneration: generation } });
        return;
      }
      case "compacted": {
        const rt = this.runtime(member.id);
        if (this.backendOf(member) === "core") {
          const state = this.store.getContextState(member.id);
          if (state?.compaction?.phase !== "succeeded" || e.runId !== state.compaction.id || state.baseline?.reportedCompact === e.runId) return;
          this.store.saveContextState({ ...state, baseline: { ...state.baseline, reportedCompact: e.runId } });
        }
        if (rt.turn?.kind === "compact") {
          this.endCompact(member.id, rt, null);
        } else {
          rt.skipCompact = true;
          this.afterCompacted(member);
          this.releaseSlots();
          void this.pump(member.id);
        }
        return;
      }
      case "pane":
        this.store.patchMember(member.id, { paneId: e.paneId });
        return;
      case "gemini_mode":
        if (e.initial) this.onGeminiMode(member, e.cycleMode);
        return;
    }
  }

  /**
   * Gemini(Antigravity CLI) 터미널이 실제로 든 모드를 알렸다(CoreRunner, 상태줄의 cycle_mode). 권한 auto 로 띄웠는데 default 면 auto 가 들지 않은 것이다:
   * 1.5.14 실측으로 로그인 직후 실험 플래그를 받지 못한 실행(20여 번 중 3번)이 그렇게 떨어지고, auto 를 쓸 수 없는 계정·환경(기업 계정, 샌드박스 없음)도 같다.
   * 그대로 두면 그 팀장은 '매번 묻기'로 돈다(명령·파일 고치기마다 승인). 그래서 다음 띄우기부터 auto 를 대신하는 모드(accept-edits + 터미널 샌드박스)로
   * 띄운다: desiredConfig 의 칸이 바뀌어 쉬는 때에 같은 대화를 이어 연다(말을 걸기 전이면 새로 띄운다). 활동에 한 줄 남긴다.
   * 터미널에서 처음 자리 잡은 모드만 본다(그 뒤의 바뀜은 사람이 Shift+Tab 으로 바꾼 것이다). 대신하는 모드로 띄운 실행은 손대지 않는다.
   */
  private onGeminiMode(member: Member, cycleMode: string): void {
    if (member.cli !== "gemini" || member.origin !== "runner" || cycleMode !== "default") return;
    if (this.store.getSettings().permissionMode !== "auto") return;
    const rt = this.runtime(member.id);
    if (rt.geminiAutoFallback) return;
    // 이 터미널이 auto 를 바라고 띄운 것이어야 한다(적용 기록에 대신하는 모드 칸이 없다).
    if (this.store.getAppliedConfig(member.id)?.geminiMode) return;
    rt.geminiAutoFallback = true;
    this.store.appendActivity(member.id, "system", textRef("activity.gemini_auto_fallback"));
    void this.pump(member.id);
  }

  /** 지금의 막힘에서 이미 알린 까닭들. 메모리에만 있다. */
  private readonly blockedNotices = new Map<string, Set<string>>();
  /** 0.2.14: start_not_ready 로 스스로 다시 연 팀장과 그 시각(retryStartNotReady). 메모리에만 있다. */
  private readonly startRetries = new Map<string, number>();
  /** 막힘이 이어지는지 지켜보는 중인 알림(팀장 → 까닭 → 타이머). 아직 보내지 않았으므로 '알린 것'이 아니다. */
  private readonly blockedNoticeTimers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
  private cancelBlockedNotices(memberId: string): void {
    for (const timer of this.blockedNoticeTimers.get(memberId)?.values() ?? []) clearTimeout(timer);
    this.blockedNoticeTimers.delete(memberId);
  }
  /**
   * 막힘이 blockedNoticeMs 동안 이어지면 그때 대표에게 알린다. 그사이 풀렸거나 까닭이 달라졌거나 서버가 닫히는 중이면 보내지 않고,
   * 보내지 않은 것은 '알린 것'으로 적지 않는다(같은 막힘이 다시 이어질 때의 알림을 삼키지 않는다). waited 는 이미 지켜본 시간이다.
   */
  private scheduleBlockedNotice(memberId: string, key: string, waited = 0): void {
    if (this.closed) return;
    const pending = this.blockedNoticeTimers.get(memberId) ?? new Map<string, ReturnType<typeof setTimeout>>();
    if (pending.has(key)) return;
    const fire = () => {
      pending.delete(key);
      if (!pending.size && this.blockedNoticeTimers.get(memberId) === pending) this.blockedNoticeTimers.delete(memberId);
      if (this.closed) return;
      const current = this.store.getMember(memberId);
      if (!current || current.status !== "blocked" || (current.blockedCode ?? "blocked") !== key) return;
      const noticed = this.blockedNotices.get(memberId) ?? new Set<string>();
      if (noticed.has(key)) return;
      this.blockedNotices.set(memberId, noticed.add(key));
      void this.notifyBlocked(current).catch(e => console.warn("막힘 알림 실패:", memberId, (e as Error).message));
    };
    const delay = this.timings.blockedNoticeMs - waited;
    if (!(delay > 0)) { fire(); return; }
    this.blockedNoticeTimers.set(memberId, pending);
    const timer = setTimeout(() => { try { fire(); } catch (e) { console.error("막힘 알림 처리 실패:", memberId, e); } }, delay);
    timer.unref?.();
    pending.set(key, timer);
  }
  /**
   * 서버를 다시 띄운 뒤 처음 보는 팀장이 이미 막혀 있었다면, 저장돼 있던 까닭은 지난 실행에서 알린 것이다.
   * 알림 기록이 메모리에만 있어, 잇지 않으면 재시작(배포)마다 같은 알림이 다시 나갔다. stored 는 이번 관측을 적기 전의 명부 값이어야 한다.
   */
  private recallBlockedNotice(stored: Member): void {
    if (stored.status === "blocked" && !this.blockedNotices.has(stored.id)) this.blockedNotices.set(stored.id, new Set([stored.blockedCode ?? "blocked"]));
  }
  /** 자동 신뢰를 해 본 기록(세션 세대마다). firstAt: 이 세대에서 창을 처음 본 때. busy: 지금 누르는(기다리는) 중이면 true. */
  private readonly autoTrusts = new Map<string, { generation: number; fingerprints: Set<string>; firstAt: number; busy: boolean }>();
  /** 0.3.0(12-21): W9 턴 끝 점검(onWorktreeTurnEnd)이 도는 작업본 팀장 id → 도는 수. 메모리에만 둔다. */
  private readonly worktreeTurnEnding = new Map<string, number>();
  /**
   * 승인 창 앞에서는 대표가 풀어 줘야 움직인다. 결재함에 안 보이므로 다른 창을 보고 있어도 알린다.
   * code 는 서버가 스스로 판단한 까닭(준비 신호 없음)이다. 실행기가 이미 까닭을 관측했으면 그것을 둔다.
   */
  private markBlocked(member: Member, code?: BlockedCode): void {
    const entering = member.status !== "blocked";
    const observation = code && !member.statusObservation?.error ? { statusObservation: {
      ...(member.statusObservation ?? { source: this.backendOf(member), observedAt: new Date().toISOString(), freshness: "unknown" as const, ownership: "unknown" as const, consecutiveFailures: 0 }),
      error: { code, note: "띄운 뒤 60초 넘게 준비를 알리지 않았습니다. 터미널을 열어 화면을 확인해 주세요" } } } : {};
    // The observation's verified reason may have arrived before this status transition. `member` can be an older
    // snapshot than the roster (the pump holds one from its start), so the stored reason wins over it.
    const storedReason = this.store.getMember(member.id)?.blockedReason;
    const blocked = this.store.patchMember(member.id, { status: "blocked", blockedReason: storedReason ?? member.blockedReason ?? "status_unknown", ...observation });
    // 이미 막혀 있던 팀장은 이 막힘에서 처음 보는 까닭이 붙을 때만 다시 알린다(까닭이 오가도 한 번씩만).
    // 새 막힘이면 앞선 막힘에서 지켜보던 알림은 거둔다.
    // 빈 기록을 둔다: 이 막힘은 이 서버가 처음 본 것이다(지난 실행에서 알린 막힘으로 잇지 않는다. recallBlockedNotice).
    if (entering) { this.blockedNotices.set(member.id, new Set()); this.cancelBlockedNotices(member.id); } else this.recallBlockedNotice(member);
    this.screenPrompts.blocked(member.id, !entering);
    const key = blocked.blockedCode ?? "blocked";
    const notify = entering || (!!blocked.blockedCode && !this.blockedNotices.get(member.id)?.has(key));
    // 명부의 막힘과 승인 카드는 위에서 곧바로 반영됐다. 늦추는 것은 대표에게 가는 알림뿐이다(scheduleBlockedNotice).
    if (this.trustsFolder(blocked)) {
      // 대표가 프로젝트를 만들며 이미 답했다. 정확히 알아본 창에만 답하고, 안 되면 평소처럼 알린다.
      const since = Date.now();
      void this.autoTrust(blocked).then(answered => answered, e => { console.warn("폴더 신뢰 자동 답 실패:", member.id, (e as Error).message); return false; })
        .then(answered => {
          // 스스로 답한 창은 알린 것으로 친다: 그 창을 두고 대표에게 승인 대기라고 알리지 않는다.
          if (answered) this.blockedNotices.set(member.id, (this.blockedNotices.get(member.id) ?? new Set<string>()).add(key));
          else if (notify) this.scheduleBlockedNotice(member.id, key, Date.now() - since);
        });
      return;
    }
    // 0.2.14: 막 띄운 CLI 가 60초 넘게 준비를 알리지 않았다(start_not_ready). 대표에게 알리기 전에 같은 대화로 한 번 스스로 다시 연다
    // (12-12 라이브: 같은 대화로 다시 연 Claude 두 명이 상태 보고 없이 빈 입력칸으로 멈췄고, 재우고 다시 깨우니 바로 풀렸다).
    // 한 팀장에 START_RETRY_WINDOW_MS 안에 한 번뿐이다. 다시 연 뒤에도 같으면 예전처럼 알린다.
    if (notify && blocked.blockedCode === "start_not_ready" && this.retryStartNotReady(blocked)) return;
    if (notify) this.scheduleBlockedNotice(member.id, key);
  }

    private readonly loginNoticeAt = new Map<CliProvider, number>();
  /** 시작 지연 알림. 이 Mac 에 그 CLI 의 로그인 기록이 없으면(관측의 메모) 로그인을 권한다. */
  private notifyStartSlow(member: Member): void {
    const login = loginStartStuck(member);
    // 0.5.0: 한 계정의 로그인으로 여럿이 함께 멈춘다. 사람마다 알리지 않고 한 번만 알린다(누가 멈췄는지는 할 일에 있다: SystemWatch 의 로그인).
    if (login && Date.now() - (this.loginNoticeAt.get(member.cli) ?? 0) < LOGIN_NOTICE_QUIET_MS) return;
    if (login) this.loginNoticeAt.set(member.cli, Date.now());
    this.notifyInbox(textRef(login ? "notice.check_needed.title" : "notice.start_slow.title", { name: member.name }), textRef(login ? "notice.start_login" : "notice.start_slow"));
  }

  /** start_not_ready 로 막힌 팀장을 한 번 재우고 같은 대화로 다시 깨운다. 그렇게 하기로 했으면 true(알림은 그 결과에 맡긴다). */
  private retryStartNotReady(member: Member): boolean {
    const last = this.startRetries.get(member.id) ?? 0;
    if (member.origin !== "runner" || this.backendOf(member) !== "core" || !member.sessionId || Date.now() - last < START_RETRY_WINDOW_MS || this.closed || this.recovering) return false;
    if (this.store.inputState(member.id).lease) return false; // 대표가 터미널을 잡고 있다: 손대지 않고 알린다.
    this.startRetries.set(member.id, Date.now());
    console.warn(`${member.name}: 띄운 뒤 준비를 알리지 않아 같은 대화로 한 번 다시 엽니다`);
    // 펌프 안에서 불릴 수 있다(markBlocked). 펌프가 끝난 뒤에 한다.
    setTimeout(() => void (async () => {
      // 그사이 서버가 꺼졌으면 DB 도 닫혔다. 이 일은 아무도 기다리지 않으므로 읽기 전에 스스로 확인한다.
      if (this.closed) return;
      try {
        const now = this.store.getMember(member.id);
        if (!now || now.status !== "blocked" || now.blockedCode !== "start_not_ready") return;
        // 빈 입력칸 앞에서 보고만 없는 Claude 만 다시 연다. 큰 세션을 불러오는 중이면 다시 열수록 늦어지고 로그인 창이면 다시 열어도 같은 창이다: 예전처럼 알린다.
        // 로그인 기록이 없다는 것만으로 거르지 않는다: 기록은 파일로만 보므로 다른 길로 인증하는 사람에게도 '없음'으로 나올 수 있다.
        const runner = this.runners.get(this.backendOf(now));
        const quiet = runner instanceof CoreRunner && await runner.startQuietComposer(this.runnerMember(now, this.store.requireProject(now.projectId)));
        if (this.closed) return;
        if (!quiet) {
          this.scheduleBlockedNotice(member.id, "start_not_ready");
          return;
        }
        await this.sleepMember(member.id, { force: true });
        if (this.closed) return;
        await this.resumeMember(member.id);
        if (this.closed) return;
        this.store.appendActivity(member.id, "system", textRef("activity.start_retry"));
      } catch (e) {
        if (this.closed) return;
        console.warn(`${member.name}: 다시 열지 못했습니다(시작 지연):`, (e as Error).message);
        const now = this.store.getMember(member.id);
        if (now?.status === "blocked") this.scheduleBlockedNotice(member.id, now.blockedCode ?? "blocked");
        else if (now?.status === "asleep") this.notifyStartSlow(now);
      }
    })(), 0);
    return true;
  }

  /** 이 팀장이 멈춘 곳이, 대표가 프로젝트를 만들 때 신뢰한다고 답한 바로 그 폴더의 폴더 신뢰 창인가. */
  private trustsFolder(member: Member): boolean {
    if (member.blockedReason !== "setup" || member.statusObservation?.error?.code !== "folder_trust" || member.origin !== "runner") return false;
    const project = this.store.getProject(member.projectId);
    if (!project || project.archived || !project.runnerEnabled) return false;
    // 0.3.0(W7): 그 팀장의 작업본 기록(active|removed)의 경로면 프로젝트 폴더의 신뢰를 물려받는다. 기록에 없는 .worktrees/* 는 지금처럼 결재함에 뜬다.
    const worktree = member.cwd === project.cwd ? null : this.store.getWorktreeForMember(member.id);
    const own = !!worktree && (worktree.state === "active" || worktree.state === "removed") && worktree.path === member.cwd;
    return (member.cwd === project.cwd || own) && this.store.projectFolderTrusted(project.id, project.cwd);
  }

  /**
   * 기존 승인 답 경로(runner.answerApproval)로 '신뢰'를 고른다. 실행기가 누르기 직전 창을 다시 읽어 폴더 경로와 글자가
   * 정확히 맞을 때만 누른다. 창을 못 읽었거나 선택지가 실측과 다르면 아무것도 누르지 않는다.
   * 창 경로는 member.cwd, 또는 작업본 기록이 있는 팀장이면 그 프로젝트 폴더다(runnerMember 의 folderTrustPaths. 2.1.353 의 repository 판).
   */
  private async autoTrust(member: Member): Promise<boolean> {
    const runner = this.runners.get(this.backendOf(member));
    // 자동으로 고르는 것은 CoreRunner 가 정확히 알아본 폴더 신뢰 창뿐이다. 다른 실행기(시험용 가짜)의 approval 에는 답하지 않는다.
    if (!(runner instanceof CoreRunner) || this.runtime(member.id).closing) return false;
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    let tried = this.autoTrusts.get(member.id);
    if (!tried || tried.generation !== generation) this.autoTrusts.set(member.id, tried = { generation, fingerprints: new Set(), firstAt: Date.now(), busy: false });
    // 한 팀장에 한 번에 하나만 누른다. 관측마다 불리므로(12-21 실측: 37ms 사이에 두 번 눌러 상한 2번을 다 썼다) 도는 중이면 그 결과에 맡긴다.
    if (tried.busy) return false;
    tried.busy = true;
    try { return await this.autoTrustOnce(runner, member, tried); }
    finally { tried.busy = false; }
  }

  private async autoTrustOnce(runner: CoreRunner, member: Member, tried: { generation: number; fingerprints: Set<string>; firstAt: number }): Promise<boolean> {
    const target = this.runnerMember(member, this.store.requireProject(member.projectId));
    const pressable = (prompt: ApprovalPrompt | null): prompt is ApprovalPrompt =>
      !!prompt && prompt.options.length === 2 && !tried.fingerprints.has(prompt.fingerprint) && tried.fingerprints.size < MAX_AUTO_TRUST_ATTEMPTS;
    let prompt = await runner.approval(target);
    if (!pressable(prompt)) return false;
    // 12-21 실측(Claude 2.1.353): 막 그린 창은 키를 버린다(AUTO_TRUST_SETTLE_MS). 이 세대에서 창을 처음 본 뒤 그만큼 지나기 전에는 누르지 않고,
    // 기다린 뒤 창을 다시 읽는다(그 사이 다시 그려졌으면 새 지문으로 누른다).
    const wait = tried.firstAt + (this.timings.autoTrustSettleMs ?? AUTO_TRUST_SETTLE_MS) - Date.now();
    if (wait > 0) {
      await Bun.sleep(wait);
      if (this.closed || this.runtime(member.id).closing || this.store.memberRevisions(member.id).sessionGeneration !== tried.generation) return false;
      prompt = await runner.approval(target);
      if (!pressable(prompt)) return false;
    }
    const trust = prompt.options.find(option => !option.reject && TRUST_OPTION_LABELS.includes(option.label));
    if (!trust || !prompt.options.some(option => option !== trust && option.reject)) return false;
    // 누르기 전에 다시 본다: 그 사이 폴더가 바뀌었거나 프로젝트가 보관됐으면 그만둔다.
    const current = this.store.getMember(member.id);
    if (!current || !this.trustsFolder(current)) return false;
    tried.fingerprints.add(prompt.fingerprint);
    let result = await runner.answerApproval(target, prompt.fingerprint, trust.n);
    // 막 띄운 직후에는 기동이 입력 자리를 잠깐 잡고 있다. 그때의 거절은 아무것도 누르지 않은 것이라 조금 뒤 다시 해 본다.
    for (let i = 0; i < 5 && !result.ok && result.reason === "input_busy" && !this.closed; i++) {
      await Bun.sleep(200);
      result = await runner.answerApproval(target, prompt.fingerprint, trust.n);
    }
    if (!result.ok) return false;
    this.store.appendActivity(member.id, "system", textRef("activity.trust_auto", { label: trust.label, cwd: member.cwd }));
    if (await this.autoTrustTook(member.id, tried.generation)) return true;
    // 키를 보냈는데 창이 그대로다: 답한 것으로 치지 않는다. 대표에게 승인 대기로 알린다(markBlocked 의 then).
    // 실행기는 한 번 누른 창을 다시 누르지 않으려고 결재 카드에서도 감춘다. 누르기 전과 글자까지 같은 창이 그대로면 키가 버려진 것이라
    // 그 표시를 풀어 대표가 카드로 답할 수 있게 한다(자동 답은 이 지문을 다시 누르지 않는다: tried.fingerprints).
    const released = await runner.releaseSetupAttempt(target, prompt.fingerprint).catch(() => false);
    console.warn(`폴더 신뢰 자동 답: ${member.id} 누른 뒤에도 창이 닫히지 않아 대표에게 알립니다${released ? "(결재 카드로 다시 보임)" : ""}`);
    return false;
  }

  /**
   * 자동 답을 누른 뒤 폴더 신뢰 창이 닫혔는지 본다(12-21 실측: 버려진 키를 '골랐다'로 쳐 대표 알림까지 막혀, 팀장이 알림 없이 창 앞에 멈춰 있었다).
   * 막힘(folder_trust)이 풀리면 true, autoTrustVerifyMs 안에 풀리지 않으면 false. 팀장이 없어졌거나 새 세션이면 이 창은 끝났으므로 true.
   */
  private async autoTrustTook(memberId: string, generation: number): Promise<boolean> {
    const deadline = Date.now() + (this.timings.autoTrustVerifyMs ?? AUTO_TRUST_VERIFY_MS);
    for (;;) {
      const now = this.store.getMember(memberId);
      if (!now || this.closed || this.store.memberRevisions(memberId).sessionGeneration !== generation) return true;
      if (now.status !== "blocked" || now.statusObservation?.error?.code !== "folder_trust") return true;
      if (Date.now() >= deadline) return false;
      await Bun.sleep(100);
    }
  }

  /** 무엇을 승인할지 알림에 같이 싣는다. 창을 못 읽으면 예전 문구다. */
  private async notifyBlocked(member: Member): Promise<void> {
    // 승인 창이 아닌 막힘은 승인 대기라고 알리지 않는다.
    if (member.blockedCode === "start_not_ready") return this.notifyStartSlow(member);
    if (member.blockedCode === "trust_dialog_unrecognized") return this.notifyInbox(textRef("notice.check_needed.title", { name: member.name }), textRef("notice.trust_unreadable"));
    // 0.2.10: Antigravity CLI 의 로그인·첫 설정(약관·데이터 수집 동의)은 승인 창이 아니다. 사람이 터미널에서 직접 끝낸다(서버는 그 화면에 키를 보내지 않는다).
    if (member.blockedCode === "gemini_setup") return this.notifyInbox(textRef("notice.check_needed.title", { name: member.name }), textRef("notice.gemini_setup"));
    // 0.2.10: Antigravity CLI 의 폴더 신뢰 창도 승인 창으로 알리지 않는다(도구 승인과 같은 permission 으로 오지만 대표가 터미널에서 답하는 창이다).
    if (member.blockedCode === "gemini_folder_trust") return this.notifyInbox(textRef("notice.check_needed.title", { name: member.name }), textRef("notice.gemini_folder_trust"));
    // 핫픽스 C: 로그인(계정) 오류로 막힌 팀장은 승인 창이 아니다. 오류 턴 끝이 이미 기존 오류 알림(대화의 오류 글, 오류 푸시)으로 알렸다.
    if (member.blockedCode === "login_required") return;
    // K(E2): 이 승인 창은 도구 승인 카드로 이미 알렸다(또는 방금 답했다). 같은 일을 두 번 알리지 않는다.
    if (this.toolPermissions.covers(member.id)) return;
    // 0.3.4: 훅 카드가 없는 확인 창은 화면을 읽어 카드로 띄운다. 카드가 스스로 알리므로 '승인 대기' 알림을 겹쳐 내지 않는다.
    if (await this.screenPrompts.open(member.id) || this.toolPermissions.covers(member.id)) return;
    let body: ServerTextRef = textRef("notice.approval_prompt");
    try {
      const a = await this.memberApproval(member.id);
      if (a) body = textRef("notice.approval_summary", { summary: approvalSummary(a) });
    } catch { /* 알림은 그대로 보낸다 */ }
    this.notifyInbox(textRef("notice.approval_wait.title", { name: member.name }), body);
  }

  private onStatus(member: Member, status: "working" | "idle" | "blocked" | "gone"): void {
    if (member.status === "asleep") return;
    const rt = this.runtime(member.id);
    switch (status) {
      case "working":
        // waiting 은 답하지 않은 결재가 있을 때만 남긴다(이번 턴에 ask 했으면 턴이 끝날 때 정한다). 답이 끝난 waiting 은 지금 일하는 대로 고친다.
        if (member.status !== "working" && !(member.status === "waiting" && this.hasOpenAsk(member))) this.store.patchMember(member.id, { status: "working" });
        // 3차 실측 N3: 턴이 막 시작되는 중이라 미룬 취소 멈춤이 있으면 지금(CLI 가 일하는 중을 알렸다) 한 번 더 해 본다.
        if (this.cancelStopRetries.has(member.id)) this.retryCancelStop(member.id);
        break;
      case "idle":
        // turn_end 가 뒤따른다. 그때 정한다.
        if (!rt.turn && member.status !== "error") this.settle(member);
        if (rt.accountReopenWanted) { this.accounts.reopenWanted(member.id, rt.accountReopenWanted); return; }
        // 재실측 문제 9: 뜨는 중(폴더 신뢰 창 포함)이라 미룬 PM ↔ 총괄 지침 바꾸기를 처음 쉬는 중이 된 지금 한다(기다리는 전달이 없어도 펌프가 맞춘다).
        if (!rt.turn && this.roleSwitchPending(member) && this.configPending(member)) void this.pump(member.id).catch(e => console.warn(`${member.name}: 지침 바꾸기 펌프 실패:`, (e as Error).message));
        break;
      case "blocked":
        this.markBlocked(member);
        break;
      case "gone":
        if (rt.launchedAt !== null) {
          if (Date.now() - rt.launchedAt < this.timings.quickExitMs) { rt.quickExits++; rt.quickExitAt = Date.now(); this.noteSecretaryDefaultRefused(member); }
          else rt.quickExits = 0;
          rt.launchedAt = null;
        }
        this.interruptCoreCompaction(member);
        if (rt.compactTimer) clearTimeout(rt.compactTimer);
        rt.compactTimer = null;
        this.store.patchMember(member.id, { status: "offline", ...(this.backendOf(member) === "core" ? {} : { paneId: null }), ...this.subagentsDown(member.id) });
        rt.turn = null;
        this.releaseSlots();
        if (member.kind === "secretary") this.aiAuto.rested(member.projectId);
        return;
    }
    if (status !== "blocked") void this.pump(member.id);
  }

  private async onTurnEnd(member: Member, e: Extract<RunnerEvent, { type: "turn_end" }>, runs: readonly ExecutionJournal[] = []): Promise<void> {
    const rt = this.runtime(member.id);
    const turn = rt.turn;
    if (turn?.kind === "control") return;
    if (turn?.kind === "compact") {
      if (this.backendOf(member) === "core") return;
      if (turn.interrupted) {
        rt.turn = null;
        if (rt.compactTimer) clearTimeout(rt.compactTimer);
        rt.compactTimer = null;
        // 끊었는데 곧바로 다시 압축하면 멈출 길이 없다. 다음 턴이 끝날 때 다시 판단한다.
        rt.skipCompact = true;
        if (member.status !== "asleep") {
          this.settle(member);
          void this.pump(member.id);
        }
        this.releaseSlots();
        return;
      }
      if (e.isError && isMissingSessionError(e.errorText)) await this.resetSession(member);
      this.endCompact(member.id, rt, e.isError ? (e.errorText ? detailParam(e.errorText) : textRef("word.error")) : null);
      return;
    }

    rt.turn = null;
    if (turn?.secretary?.tailTimer) { clearTimeout(turn.secretary.tailTimer); turn.secretary.tailTimer = null; }
    // 검토 뒤(engine-2·engine-6): 소식 턴 다시 묶기의 사본을 펌프보다 먼저 정한다.
    this.secretaryTurns.settleNewsCopies(turn);
    this.noteTurnEnd(member, rt, turn, e.reason);
    if (turn?.kind === "work") this.beginAskHold(member.id, rt, turn);
    const { posted, direct } = rt;
    rt.posted = false;
    rt.direct = false;
    rt.skipCompact = false;
    rt.quickExits = 0; rt.quickExitNotified = false; rt.launchedAt = null;
    if (this.backendOf(member) === "core") {
      const state = this.store.ensureContextState(member.id);
      // turn 을 비운 끝(Codex 백그라운드 터미널)은 그 끝의 측정 번호(contextTurn)로 적는다. 비워 두면 측정(turn N)과 맞지 않아 자동 압축을 한 번 건너뛰었다.
      this.store.saveContextState({ ...state, baseline: { ...state.baseline, completedTurn: e.turn ?? e.contextTurn ?? null } });
    }
    // 0.3.1(C3): 비서(모드 켜짐)의 턴 끝 답은 실행을 닫기 전에 '말함'으로 적었다(noteSecretaryFinal). 답 글은 아래에서 남긴다.
    const secretaryChat = this.secretaryTurns.secretaryChatOn(member);
    this.secretaryAnswering.delete(member.id);
    this.store.finishDelegationAck(member.id);
    this.store.appendActivity(member.id, e.isError ? "error" : "turn_end", e.isError ? (e.errorText ?? textRef("word.error")) : textRef("activity.turn_end"));
    // 0.2.7: 턴이 끝나도 서브에이전트(뒤로 띄운 에이전트·워크플로)는 돌 수 있다. 그 수는 실행기가 CLI 기록으로 재어 subagents 사건으로 알린다.

    if (member.status === "asleep") {
      this.releaseSlots();
      return;
    }
    const errorKey = e.turn == null ? undefined : JSON.stringify([this.store.memberRevisions(member.id).sessionGeneration, e.terminalId ?? member.paneId, e.turn]);
    if (turn?.interrupted) {
      this.openers.turnEnded(member, turn.deliveries, turn.secretary?.restarting);
      this.settle(member);
    } else if (e.isError) {
      await this.onTurnError(member, e.errorText ?? "오류", errorKey, turn, posted, e.worked ?? null, runs);
    } else {
      // 핫픽스 C: 뒤 작업이 끝나 core 가 쉬는 중을 알린 턴 끝(그 사이 Claude 가 스스로 연 턴의 끝)에서, 그 작업을 남기고 닫았던 업무의 결과 보고를 확인한다.
      if (e.reason !== CLAUDE_BACKGROUND_REASON) this.requestDeferredReports(member);
      // 상태 보고가 사라져 끝난 것으로 읽은 턴은 성공의 증거가 아니다(주로 API 오류 뒤다). 장애·한도 보류를 풀지 않는다.
      if (!e.inferred) { this.apiRecovery.completed(member.id); this.refusals.succeeded(member.id); if (member.kind === "secretary") this.aiAuto.proved(member); }
      // 턴을 잘 마쳤으니 입력을 받을 수 있다. '아직 못 받음'으로 미뤄 둔 재시도 간격을 지금 푼다(한도·인증 간격은 그대로).
      void this.recheckMemberDelivery(member.id, false, true);
      this.settle(member, true);
      const tidied = member.kind !== "worker" && !!turn?.deliveries?.some(isTidy);
      // 판 정리만 받은 턴은 바뀐 게 없으면 아무것도 올리지 않기로 했다. 마지막 글은 활동에만 남긴다.
      const tidyOnly = tidied && !!turn?.deliveries?.every((d) => d.kind === "system");
      if (!posted && e.finalText.trim()) {
        if (tidyOnly) this.store.appendActivity(member.id, "system", textRef("activity.tidy", { text: normalizeSpace(e.finalText).slice(0, 300) }));
        else if (secretaryChat) { if (!this.sameFinal(member, rt, turn, e.finalText, e.reason)) this.secretaryFinalText(member, turn, e.finalText); }
        // 0.3.1(C3): 실행기가 비서의 턴 끝 글을 싣는다. 모드가 꺼진 뒤 끝난 비서 턴의 글은 0.3.0 처럼 아무 데도 남기지 않는다(그때 실행기는 늘 빈 글이었다).
        else if (member.kind !== "secretary") await this.fallbackReport(member, e.finalText, direct, turn);
      } else if (posted && secretaryChat && e.finalText.trim()) this.secretaryPostedFinal(member, turn, e.finalText);
      if (secretaryChat) { rt.lastFinal = normalizeSpace(e.finalText); rt.lastFinalAt = Date.now(); if (turn) this.secretaryTurns.tellLateDeeds(member, turn, true); }
      if (secretaryChat) { countEmptyPromise(this.store, member, turn?.startedAt ?? null); remindForget(this.store, member, turn?.deliveries ?? [], turn?.startedAt ?? null); }
      // 상태 보고가 사라져 끝난 것으로 읽은 턴은 정말 끝났는지 모른다. 틱이 다시 본다.
      if (!e.inferred) this.openers.turnEnded(member, turn?.deliveries);
    }
    // 0.4.0: 이 턴의 글(확인 글·끝 글)을 모두 남겼다. 비서와 일하기 앞의 대표 글에 다 답했으면 여기서 끝낸다.
    if (member.kind === "conductor") this.adoption.settle(member.projectId, member.id);
    await this.pump(member.id);
    this.releaseSlots();
    if (member.kind === "secretary") this.aiAuto.rested(member.projectId);
  }

  /**
   * 턴 오류의 갈래(연결 문제·사용 한도·인증·그 밖). Claude·Codex 는 그 CLI 들의 문구 규칙(classifyTurnError), Gemini(Antigravity CLI)는
   * agy 의 오류 글 규칙(classifyGeminiTurnError: 실행기가 OSC 보고 글과 그 턴의 Stop 훅 오류 글을 합쳐 넘긴다)이다. 같은 글이면 늘 같은 답이다.
   */
  private turnErrorKind(member: Pick<Member, "cli">, errorText: string): TurnErrorKind {
    return member.cli === "gemini" ? classifyGeminiTurnError(errorText) : classifyTurnError(errorText);
  }

  /** 0.5.0: 로그인 오류를 대화에 적은 때(프로젝트와 CLI 마다). */
  private readonly loginErrorAt = new Map<string, number>();

  private async onTurnError(member: Member, errorText: string, errorKey?: string, turn: Turn | null = null, posted = false, worked: boolean | null = null, runs: readonly ExecutionJournal[] = []): Promise<void> {
    let kind = this.turnErrorKind(member, errorText);
    // Gemini: 429·rate limit·RESOURCE_EXHAUSTED 만 말하는 글인데 상태줄 기록의 한도 묶음(그 팀장 모델의 갈래, 모르면 전부)이 하나도 바닥나지 않았으면
    // 잠깐의 용량 제한이다(agy 가 이미 4분까지 기다렸다): 한도 보류가 아니라 장애로 다룬다(탐침으로 돌아오면 이어 간다).
    // 남은 비율이 빠진 칸이 있으면 바닥났는지 모른다(geminiStatusExhausted 가 null): 한도로 둔다.
    const status = member.cli === "gemini" ? readGeminiStatus(this.config.home, member.id) : null;
    const transient = member.cli === "gemini" && kind === "usage_limit" && geminiTransientLimit(errorText) && geminiStatusExhausted(status, this.usageSwitch.geminiModelNames(member)) === false;
    if (transient) kind = "network";
    if (kind === "network" && (transient || providerOutageText(member.cli, errorText))) { this.apiRecovery.finishNetwork(member.id, false); this.apiRecovery.providerFailure(member, errorKey); return; }
    if (kind === "network") { this.apiRecovery.networkFailure(member, true, errorKey); return; }
    this.apiRecovery.finishNetwork(member.id);
    if (kind === "usage_limit" && member.cli === "gemini") { this.usageSwitch.geminiUsageFailure(member, errorText, errorKey, status); return; }
    if (kind === "usage_limit") { this.apiRecovery.usageFailure(member, errorText, null, errorKey); return; }
    // 0.5.0: 잠시 빌린 AI 의 로그인이 풀렸다. 로그인하라고 하지 않고 원래 AI 로 돌아가 기다린다.
    if (member.kind === "secretary" && (kind === "auth" || kind === "error" && /not logged in|\/login\b/i.test(errorText)) && this.aiAuto.lost(member)) {
      this.store.appendActivity(member.id, "error", textRef("activity.secretary_turn_error", { error: lastErrorParam(errorText) }));
      this.settle(member, true);
      return;
    }
    // 0.3.1(T11): 비서(모드 켜짐) 턴 오류는 대표 칸에 CLI 원문을 남기지 않는다(답했으면 활동에만, 답 전이면 한 번 다시 넣고 그래도 안 되면 한 줄 안내).
    // 검토 뒤(engine-3): 로그인(인증) 오류는 다시 넣어도 또 실패하고 '다시 보내 주세요' 안내가 로그인해야 한다는 것을 가린다. 0.3.0 처럼 오류 글(로그인 단서)을
    // 대표 칸에 남기고 오류 상태로 둔다(Gemini 는 앱의 로그인 표시가 없어 이 글이 유일한 단서다).
    // 0.4.0: 아침 브리핑은 대표가 묻지 않은 말이라 다시 넣지도, 멈췄다고 알리지도 않는다.
    const refused = kind === "error" && modelRefused(errorText);
    if (kind !== "auth" && this.openers.turnFailed(member, turn?.deliveries)) {
      if (refused) this.refusals.learn(member, errorText);
      this.store.appendActivity(member.id, "error", textRef("activity.secretary_turn_error", { error: lastErrorParam(errorText) }));
      this.settle(member, true);
      return;
    }
    // 0.5.0: 지금 계정이 못 쓰는 모델이다. 같은 글을 쓸 수 있는 모델로 한 번 다시 하거나, 보관하고 무엇을 바꾸면 되는지 알린다.
    // 서버가 다시 떠서 턴을 기억하지 못하면 방금 닫은 실행 기록에서 실렸던 글을 찾는다(그러지 않으면 그 글이 말없이 사라진다).
    if (refused && await this.refusals.refused(member, { errorText, known: !!turn || runs.length > 0, startedAt: turn?.startedAt ?? runs[0]?.createdAt ?? null, posted, tooled: turn ? !!turn.tooled : null, worked,
      deliveries: turn?.deliveries ?? runs.flatMap(run => run.deliveryIds).flatMap(id => this.store.getDelivery(id) ?? []) })) return;
    if (kind !== "auth" && this.secretaryTurns.onSecretaryTurnError(member, errorText, turn, posted)) return;
    // 0.5.0: 디스크가 가득 차거나 로그인이 풀려 끝난 턴은 영어 오류 대신 할 일을 적는다. 원문은 활동에 남긴다. 디스크는 자리가 돌아오면 continueAfterStorage 가 잇는다.
    const full = storageError(errorText), login = kind === "auth" && !/api.?key/i.test(errorText);
    if (full || login) this.store.appendActivity(member.id, "error", textRef("chat.member_error", { name: member.name, error: errorText }));
    if (full) { errorText = ERROR_CODES.last_error_storage_full.ko; if (member.origin !== "manual") this.apiRecovery.storageFailure(member.id); }
    this.store.patchMember(member.id, { status: "error", lastError: errorText });
    // 로그인이 풀리면 그 계정을 쓰는 사람이 모두 멈춘다. 대화에는 첫 사람만 적는다(푸시와 같다. 모두의 이름은 '로그인이 필요합니다' 할 일에 모인다).
    const account = `${member.projectId}:${member.cli}`, again = login && Date.now() - (this.loginErrorAt.get(account) ?? 0) < LOGIN_ERROR_QUIET_MS;
    if (login && !again) this.loginErrorAt.set(account, Date.now());
    const text = textRef("chat.member_error", { name: member.name, error: full ? textRef("word.error_storage_full") : login ? textRef("word.error_login", { cli: LOGIN_NAMES[member.cli] }) : errorText });
    if (!again) this.systemMessage(member.projectId, text, member);
    this.noteMemberAlert(member, text); // 비서에게는 누가 멈췄는지 모두 알린다
    if (member.kind === "worker") await this.reportToConductor(member, "막힘", "(자동) 턴 오류", errorText, true);
  }

  /**
   * 0.3.1(C3, ux-design L2): 비서(모드 켜짐)의 대화 답 = 턴 끝 글. post·request.reply 를 하지 않은 턴의 끝 글을 비서 글(kind '답변', 꼬리표 없음)로 대표 칸에 남긴다
   * (내부 번호 지우기, replyTo, 소식 한 건의 결재·요청 잇기, 이 턴에 만든 요청의 답 글로 잇기: recordSecretaryAnswer). 준비 턴의 끝 글과
   * '대표님께 … 남겼습니다' 꼴 혼잣말뿐인 글은 활동에만 남긴다.
   */
  private secretaryFinalText(member: Member, turn: Turn | null, finalText: string): void {
    if (turn?.secretary?.prep) return;
    const address = this.store.getSettings().ownerAddress;
    // 검토 뒤(talk-7): 대표 글 없이 소식만 받은 턴의 끝 글은 소식이다. '전하지 않을게요' 같은 판단 혼잣말 문장은 뺀다.
    const answer = replyTarget(this.store, turn?.deliveries ?? []) ? secretaryAnswerText(finalText, address) : secretaryNewsAnswerText(finalText, address);
    if (!answer) {
      this.store.appendActivity(member.id, "system", textRef("activity.secretary_monologue", { text: normalizeSpace(finalText).slice(0, 200) }));
      return;
    }
    // 이 턴에 이미 남긴 글이면 또 남기지 않는다(secretaryPostedFinal 과 같다).
    if (turn?.startedAt && this.secretaryRepeats(member, turn.startedAt, answer)) {
      this.store.appendActivity(member.id, "system", textRef("activity.secretary_final_dropped", { text: normalizeSpace(finalText).slice(0, 200) }));
      return;
    }
    recordSecretaryAnswer(this.store, member, answer, { deliveries: turn?.deliveries ?? [], since: turn?.startedAt ?? null });
  }

  /**
   * 이 턴 끝이 앞에서 이미 다룬 글을 또 싣고 왔는가. 뒤 작업을 남긴 Claude 의 턴은 끝이 두 번 알려진다: 조용해졌을 때(CLAUDE_BACKGROUND_REASON) 한 번, core 가 쉬는 중을 알릴 때 한 번.
   * 둘 다 같은 표지로 같은 끝 글을 읽는다. 그 사이 Claude 가 스스로 말을 이었으면 글이 다르므로 남긴다.
   * 턴이 있어도, 앞 턴이 뒤에 넣은 소식까지 읽고 한 글로 답했으면 그 소식의 턴 끝이 같은 글을 싣고 온다. 대표 글이 없는 턴에서 방금(1분 안) 다룬 글과 똑같을 때만 거른다: 대표가 또 물었거나 날마다 오는 같은 알림이면 남긴다.
   * 서버가 다시 떠서 앞의 끝을 기억하지 못하면 그 실행 뒤에 남긴 글, 남기지 않기로 하고 활동에만 적은 글과 견준다. 턴 도중에 다시 떠 이번이 첫 끝이면, 이미 답한 턴의 끝 글은 평소처럼 다룬다(secretaryPostedFinal).
   */
  private sameFinal(member: Member, rt: Runtime, turn: Turn | null, finalText: string, reason?: string | null): boolean {
    if (turn) return rt.lastFinal === normalizeSpace(finalText) && Date.now() - (rt.lastFinalAt ?? 0) < 60_000 && !replyTarget(this.store, turn.deliveries ?? []);
    if (rt.lastFinal !== undefined) return rt.lastFinal === normalizeSpace(finalText);
    const run = this.store.db.query<{ at: string; ended: string | null; reason: string | null; ids: string }, [string]>("SELECT created_at AS at, ended_at AS ended, reason, delivery_ids_json AS ids FROM execution_journal WHERE member_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(member.id);
    if (!run) return false;
    const clip = normalizeSpace(finalText).slice(0, 200);
    if (this.secretaryRepeats(member, run.at, finalText)
      || this.store.db.query<{ text: string }, [string, string]>("SELECT text FROM activity WHERE member_id = ? AND kind = 'system' AND at >= ?").all(member.id, run.at).some(row => row.text.endsWith(`: ${clip}`))) return true;
    // 뒤 작업을 남기고 이미 끝난 실행이면 이 글은 그 뒤에 Claude 가 이은 말이다.
    const first = !!run.ended && Date.now() - Date.parse(run.ended) < 10_000 && (run.reason !== CLAUDE_BACKGROUND_REASON || reason === CLAUDE_BACKGROUND_REASON);
    if (!first || !this.store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} AND at >= ? LIMIT 1`).get(member.projectId, member.id, run.at)) return false;
    const deliveries = (JSON.parse(run.ids) as string[]).map(id => this.store.getDelivery(id)).filter((d): d is Delivery => !!d);
    this.secretaryPostedFinal(member, { kind: "work", text: "", interrupted: false, deliveries, startedAt: run.at, secretary: { acted: true, answeredAt: null, lastToolAt: 0, toolsInFlight: 0, acting: 0, tailTimer: null } as SecretaryTurnState }, finalText);
    return true;
  }

  /**
   * 검토 뒤(engine-7): 비서가 이 턴에 post·request.reply 로 말한 뒤의 끝 글. 대표 글에 대한 답(SECRETARY_ANSWER_SQL: 결재 카드·소식 post 가 아닌 글)이 이미 있으면
   * 예전처럼 대표에게 남기지 않고 활동에만 남긴다(흔적 없이 버리던 것). 그 턴의 말이 결재 카드·소식 post 뿐이라 대표 글('지금 어때?')에 아직 답하지 않았으면
   * 끝 글을 답 글로 남긴다(지침이 '소식은 post, 대표에게 할 말은 끝 글'로 이끌어 그 답이 사라졌다). 앞 post 와 같은 말이면 남기지 않는다.
   */
  private secretaryPostedFinal(member: Member, turn: Turn | null, finalText: string): void {
    const clip = normalizeSpace(finalText).slice(0, 200);
    if (turn?.secretary?.prep) return;
    // 검토 뒤(talk-8): 대표 글에는 이미 답했어도(request.reply 등) 함께 온 소식을 이 턴에 아직 전하지 않았으면 끝 글이 그 소식이다
    // (지침: 대표 말에 먼저 답하고 소식은 끝에 한 줄). 예전에는 버려 대표가 완료 소식을 못 들었다.
    const newsTail = !this.secretaryOwnerUnanswered(member, turn);
    if (newsTail && !this.secretaryNewsUntold(member, turn)) {
      this.store.appendActivity(member.id, "system", textRef("activity.secretary_final_dropped", { text: clip }));
      return;
    }
    const address = this.store.getSettings().ownerAddress;
    const answer = newsTail ? secretaryNewsAnswerText(finalText, address) : secretaryAnswerText(finalText, address);
    if (!answer || this.secretaryRepeats(member, turn?.startedAt ?? null, answer)) {
      this.store.appendActivity(member.id, "system", textRef(answer ? "activity.secretary_final_dropped" : "activity.secretary_monologue", { text: clip }));
      return;
    }
    recordSecretaryAnswer(this.store, member, answer, { deliveries: turn?.deliveries ?? [], since: turn?.startedAt ?? null });
  }

  /**
   * 검토 뒤(engine-7): 이 비서 턴의 봉투에 대표 글이 있는데, 그 글에 대한 답 글(결재 카드·소식 post 가 아닌 비서 글)을 이 턴에 아직 남기지 않았다.
   * 대표 글이 없는 턴(소식뿐)·준비 턴·멈춘 턴이면 false(예전처럼 post 뒤 끝 글은 남기지 않는다). 표·열을 못 읽으면 false.
   */
  private secretaryOwnerUnanswered(member: Member, turn: SecretaryTurn | null): boolean {
    if (!turn || turn.kind !== "work" || !turn.secretary || turn.secretary.prep || turn.interrupted || !turn.startedAt) return false;
    const target = replyTarget(this.store, turn.deliveries ?? []);
    if (!target) return false;
    // 0.4.0: 결재를 달아 단추로 되물은 글은 대표 글에 대한 답이다. 끝 글이 한 줄 더 남으면 그 단추가 사라진다.
    try {
      return !this.store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND reply_to = ? AND channel IS NULL
        AND (${SECRETARY_ANSWER_SQL} OR decision_id IS NOT NULL AND COALESCE(choices_json, '[]') NOT IN ('', '[]')) LIMIT 1`)
        .get(member.projectId, member.id, turn.startedAt, target);
    } catch { return false; }
  }

  /**
   * 검토 뒤(talk-8): 이 비서 턴에 실린 깨우는 소식을 이 턴의 비서 글(결재·요청을 이은 글, 소식 post: 완료·막힘·알림)이 아직 다 전하지 않았다.
   * 검토 r4-1: 예전에는 소식 글이 하나라도 있으면 다 전한 것으로 보아, 소식 둘인 턴이 첫 소식 post 뒤 끊겨 둘째 소식이 사라졌다. 항목마다 본다(newsUntold).
   * 표·열을 못 읽으면 false(예전처럼 끝 글을 버린다).
   */
  private secretaryNewsUntold(member: Member, turn: SecretaryTurn | null): boolean {
    if (!turn || turn.kind !== "work" || !turn.secretary || turn.secretary.prep || turn.interrupted || !turn.startedAt) return false;
    return newsUntold(this.store, member, turn.deliveries ?? [], turn.startedAt);
  }

  /** 검토 뒤(engine-7): 이 끝 글이 이 턴의 앞 비서 글(post) 안에 이미 다 들어 있는가(같은 말을 두 번 남기지 않게). */
  private secretaryRepeats(member: Member, since: string | null, answer: string): boolean {
    if (!since) return false;
    const said = normalizeSpace(secretaryWords(this.store, member.projectId, answer).text);
    if (!said) return true;
    const rows = this.store.db.query(`SELECT title, body FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND ${NOT_AI_NOTICE} AND at >= ?`).all(member.projectId, member.id, since) as { title: string; body: string }[];
    return rows.some(row => normalizeSpace(`${row.title} ${row.body}`).includes(said));
  }

  /** post 를 안 부른 턴의 마지막 글(§6). 직원은 총괄에게 보고, 총괄·본사 AI 는 대표에게 하는 말. */
  private async fallbackReport(member: Member, finalText: string, direct: boolean, turn: Turn | null): Promise<void> {
    if (member.kind !== "worker") {
      this.store.createMessage({ projectId: member.projectId, memberId: member.id, who: member.name, kind: "답변", body: finalText });
      return;
    }
    const firstLine = normalizeSpace(finalText.split("\n")[0] ?? "").slice(0, 60);
    const title = `${direct ? "(직접) " : ""}(자동) ${firstLine}`;
    const conductor = this.store.getConductor(member.projectId);
    // 0.3.5: 항목을 맡고 보고 없이 끝났으면 PM 이 읽는 글에 남은 항목을 적는다.
    const left = unansweredLine(this.store, member, chainDeliveryIds(this.store, member.id, [{ runId: "", deliveryIds: turn?.deliveries?.map(d => d.id) ?? [] }]));
    const { deliveries } = this.store.withDeliveryIntents(() => this.store.createMessage({ projectId: member.projectId, memberId: member.id, who: member.name, kind: "알림", title, body: finalText }), message => conductor && conductor.id !== member.id ? [{
      projectId: member.projectId, memberId: conductor.id, kind: "report", text: formatReport(member.name, direct ? "(직접) (자동) 알림" : "(자동) 알림", firstLine, finalText.trim() === firstLine ? "" : finalText) + (left ? `\n${left}` : ""), wake: true, refType: "message", refId: message.id,
    }] : []);
    await Promise.all(deliveries.map(d => this.pump(d.memberId)));
  }

  private async resetSession(member: Member): Promise<Member> {
    const project = this.store.requireProject(member.projectId);
    this.store.patchMember(member.id, { sessionId: null, contextPct: null });
    if (this.secretaryCarries(member)) this.secretaryTurns.resetSecretaryHandover(member.id);
    const fresh = this.store.requireMember(member.id);
    const sent = this.desiredConfig(fresh);
    const started = await this.startManaged(fresh, project, false);
    this.applyStarted(member.id, started, sent);
    return this.store.requireMember(member.id);
  }

  /** 턴 밖의 상태. 답하지 않은 결재가 있으면 waiting, 없으면 idle. */
  private settle(member: Member, clearError = false): void {
    const open = member.origin !== "manual" && this.store.listOpenDecisionsByMember(member.id).length > 0;
    const status = open ? "waiting" : "idle";
    if (member.status === "error" && !clearError) return;
    if (member.status === status && !clearError) return;
    this.store.patchMember(member.id, { status, ...(clearError ? { lastError: null } : {}) });
  }

  private hasOpenAsk(member: Member): boolean {
    return member.origin !== "manual" && this.store.listOpenDecisionsByMember(member.id).length > 0;
  }

  /** waiting 인데 답하지 않은 결재가 남지 않았으면 지금 하는 대로(일하는 중·쉼) 바로 고친다. */
  private refreshWaiting(memberId: string): void {
    const member = this.store.getMember(memberId);
    if (!member || member.status !== "waiting" || member.origin === "manual" || this.hasOpenAsk(member)) return;
    // 백그라운드 프로그램만 남은 팀장은 턴이 끝났다: 일하는 중이 아니라 쉬는 중으로 고친다.
    if (this.isBusy(member) && this.lingering(member) === null) this.store.patchMember(member.id, { status: "working" });
    else this.settle(member);
  }

  /**
   * 마지막 턴 끝의 정확한 측정이 문맥 기준(모델 창 대비 %) 이상이고 그 측정으로 아직 자동 압축하지 않았다.
   * Gemini(Antigravity CLI)도 같은 기준이다(정확한 측정 = 대화 기록의 마지막 모델 호출 크기 + 상태줄의 창 크기). 다만 자동 압축 뒤의 첫 측정도
   * 기준 이상이면 그 세션 세대에서는 더 하지 않는다(geminiAutoOff, onContextUsage): 압축해도 줄지 않는 문맥에 일마다 압축을 되풀이하지 않게.
   * 0.2.13: 화면의 % 는 턴 도중에도 바뀌므로(live) 판단은 그 측정의 토큰·창으로 다시 셈한다.
   */
  private autoCompactDue(member: Member, atPct = this.store.getSettings().compactAtPct): boolean {
    const revisions = this.store.memberRevisions(member.id);
    const state = this.store.getContextState(member.id);
    const measurement = state?.measurement;
    const exact = measurement?.fresh && measurement.quality === "exact" && measurement.sessionId === member.sessionId &&
      measurement.sessionGeneration === revisions.sessionGeneration && measurement.turn !== null &&
      state?.baseline?.completedTurn === measurement.turn && state.baseline.autoTurn !== measurement.turn &&
      state.baseline.configRevision === revisions.configRevision;
    if (!exact) return false;
    if (member.cli === "gemini" && state?.baseline?.geminiAutoOff === revisions.sessionGeneration) return false;
    const pct = measurement.tokens !== null && validWindow(measurement.window) ? pctOfWindow(measurement.tokens, measurement.window) : member.contextPct;
    return pct !== null && pct >= atPct;
  }

  /**
   * 0.2.13: 문맥 기준을 넘은 팀장은 하던 일이 끝나 쉬는 때에 압축한다(흐름이 가장 덜 끊기는 때). 일 도중에는 끊지 않는다.
   * 다음 일이 이미 줄 서 있으면 펌프가 그 일을 넣기 전에 압축한다(예전과 같다). 대표 답을 기다리는 중·뒤 작업이 남은 중·밀린 일이 먼저인 때는 하지 않는다.
   * 턴 끝 측정이 상태를 '쉬는 중'으로 알리는 것보다 먼저 올 수 있어 잠깐 뒤에 본다.
   */
  private scheduleIdleCompact(memberId: string): void {
    const timer = setTimeout(() => { try { this.idleCompact(memberId); } catch (e) { console.warn("쉬는 때 압축을 판단하지 못했습니다:", (e as Error).message); } }, this.timings.idleCompactDelayMs ?? 3000);
    (timer as { unref?: () => void }).unref?.();
  }

  private idleCompact(memberId: string): void {
    if (this.closed) return;
    const member = this.store.getMember(memberId);
    if (!member || member.status !== "idle" || member.origin !== "runner" || this.backendOf(member) !== "core" || !member.sessionId) return;
    const project = this.store.getProject(member.projectId);
    if (!project?.runnerEnabled || project.archived) return;
    const rt = this.runtime(memberId);
    if (rt.compactRequest !== null || rt.skipCompact || this.isBusy(member) || this.claudeLingering(member)) return;
    if (this.store.listPending(memberId).some((d) => d.wake)) return;
    // 0.3.1(C3·L7): 비서는 깨우는 글 앞에서 압축하지 않는 대신 쉬는 때 더 낮은 기준으로 한다(문맥이 가벼울수록 답이 빠르다).
    if (!this.autoCompactDue(member, member.kind === "secretary" ? secretaryCompactPct(this.store.getSettings().compactAtPct) : undefined)) return;
    this.queueCoreCompact(member, "auto", this.compactFocus(member));
    void this.pump(memberId);
  }

  /** 0.2.13: 턴 도중·쉬는 동안 대화 기록으로 잰 크기(live). 화면의 % 만 고친다. 압축을 보내는 중·도는 중이면 옛 크기라 받지 않는다. */
  private onLiveContext(member: Member, e: Extract<RunnerEvent, { type: "context_usage" }>): void {
    const phase = this.store.getContextState(member.id)?.compaction?.phase;
    if (phase === "sending" || phase === "running" || phase === "uncertain") return;
    const settings = this.store.getSettings();
    const measured = measureContext(e, { learned: member.contextWindow, source: member.contextWindowSource, fallback: settings.contextWindowDefault, windows: settings.contextWindows });
    if (!measured || measured.pct === null || measured.pct === member.contextPct) return;
    this.store.patchMember(member.id, { contextPct: measured.pct });
  }

  /**
   * 화면 % 는 바로 표시하고, 창 추정은 두 읽기가 맞아야 저장한다.
   */
  private onContextUsage(member: Member, e: Extract<RunnerEvent, { type: "context_usage" }>): void {
    if (this.backendOf(member) === "core") {
      if (!member.sessionId || !member.paneId || e.sessionId && e.sessionId !== member.sessionId) return;
      if (e.live) { this.onLiveContext(member, e); return; }
      const state = this.store.ensureContextState(member.id);
      const settings = this.store.getSettings();
      const identity = { sessionId: member.sessionId, generation: state.generation, terminalId: member.paneId, turn: e.turn ?? null, model: e.model };
      const measurement = coreContextMeasurement(e, identity, identity,
        { learned: member.contextWindow, source: member.contextWindowSource, fallback: settings.contextWindowDefault, windows: settings.contextWindows },
        { complete: true, fresh: e.sessionGeneration === state.generation && e.terminalId === member.paneId, measuredAt: e.observedAt ?? new Date().toISOString() });
      if (!measurement) return;
      const measured = measureContext(e, { learned: member.contextWindow, source: member.contextWindowSource, fallback: settings.contextWindowDefault, windows: settings.contextWindows });
      const log = this.contextLog(member);
      const old = state.baseline?.measurementLog as CompactBoundaryBaseline | undefined;
      let builtin = false;
      if (log && old) builtin = observeCompactBoundary({ cli: member.cli, home: log.home, cwd: member.cwd, baseline: old, current: identity, settled: true, providerError: false }).outcome === "succeeded";
      // 지금 기록의 끝 위치만 적는다. 처음부터 4MB 를 읽으면 큰 기록(수십~수백 MB)에서는 끝에 닿지 못해 읽은 것을 버렸다.
      // Gemini 는 log 가 null 이다(contextLog). 기록 위치를 기준선으로 남기지 않고 문맥 % 만 적는다.
      const end = log ? eofLogBaseline(log.root, log.path) : null;
      const baseline = end?.fileIdentity && log ? { ...identity, path: log.path, fileIdentity: end.fileIdentity, offset: end.offset } : null;
      // Gemini: 서버가 넣은 자동 압축이 끝난 뒤의 첫 측정이 여전히 기준 이상이면 이 세션 세대에서는 자동 압축을 더 하지 않는다(한 번만 본다).
      const lastCompact = state.compaction;
      const afterAuto = member.cli === "gemini" && lastCompact?.trigger === "auto" && lastCompact.phase === "succeeded" && state.baseline?.geminiAutoChecked !== lastCompact.id;
      const autoOff = afterAuto && measured?.pct !== null && measured?.pct !== undefined && measured.pct >= settings.compactAtPct;
      if (autoOff) this.store.appendActivity(member.id, "system", textRef("activity.gemini_auto_compact_off", { pct: `${Math.round(measured!.pct!)}%` }));
      this.store.saveContextState({ ...state, measurement, baseline: { ...state.baseline, configRevision: this.store.memberRevisions(member.id).configRevision,
        measurementLog: baseline, ...(builtin ? { autoTurn: measurement.turn } : {}),
        ...(afterAuto ? { geminiAutoChecked: lastCompact!.id } : {}), ...(autoOff ? { geminiAutoOff: state.generation } : {}) } },
        { contextPct: measured?.pct ?? null, ...(measured?.learned !== null && measured?.learned !== undefined ? { contextWindow: measured.learned, contextWindowSource: measured.source } : {}) });
      this.scheduleIdleCompact(member.id);
      return;
    }
    const rt = this.runtime(member.id);
    if (rt.contextCandidate?.sessionId !== member.sessionId) rt.contextCandidate = null;
    if (e.sessionId && e.sessionId !== member.sessionId) return;
    const settings = this.store.getSettings();
    const measured = measureContext(e, { learned: member.contextWindow, source: member.contextWindowSource, fallback: settings.contextWindowDefault, windows: settings.contextWindows });
    if (!measured) return;
    if (exactSource(measured.source)) rt.contextCandidate = null;
    let learned: Partial<Member> = {};
    if (measured.learned !== null) {
      if (measured.source === "screen") {
        const candidate = rt.contextCandidate;
        if (member.contextWindow === measured.learned) {
          rt.contextCandidate = null;
        } else if (candidate && candidate.tokens !== e.tokens && Math.abs(candidate.window - measured.learned) / candidate.window <= 0.05) {
          learned = { contextWindow: measured.learned, contextWindowSource: "screen" };
          rt.contextCandidate = null;
        } else {
          rt.contextCandidate = { sessionId: member.sessionId, window: measured.learned, tokens: e.tokens! };
        }
      } else {
        learned = { contextWindow: measured.learned, contextWindowSource: measured.source ?? null };
      }
    }
    this.store.patchMember(member.id, { ...(measured.pct !== null ? { contextPct: measured.pct } : {}), ...learned });
  }

  /** 깨어 있는 직원이 상한을 넘으면 총괄에게 후보만 알린다. 잠재우기는 총괄 판단(§6). */
  private checkAwakeLimit(projectId: string): void {
    const max = this.store.getSettings().maxAwakeWorkers;
    const workers = this.store.listMembers(projectId).filter((m) => m.kind === "worker" && m.origin !== "manual");
    // 칸이 없는 offline(가져온 명부, 사라진 칸)은 깨어 있는 세션이 아니다.
    const awake = workers.filter((m) => m.status !== "asleep" && m.status !== "offline");
    if (awake.length <= max) return;
    const conductor = this.store.getConductor(projectId);
    if (!conductor) return;
    const candidates = awake
      // 백그라운드 프로그램만 남은 팀장은 쉬는 중으로 보여도 잠재우기가 거절된다(sleep_background_program). 후보로 권하지 않는다.
      .filter((m) => (m.status === "idle" || m.status === "waiting") && m.queuedCount === 0 && this.store.listOpenDecisionsByMember(m.id).length === 0 && this.lingering(m) === null && !this.claudeLingering(m) && this.codexIdleLingering(m) === null && !this.jobsLeft(m.id))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .map((m) => m.name);
    const list = candidates.length ? `잠재울 후보(오래된 순): ${candidates.join(", ")}` : "지금 잠재울 수 있는 직원이 없습니다";
    this.store.enqueue({
      projectId,
      memberId: conductor.id,
      kind: "system",
      text: formatSystem(`깨어 있는 직원이 ${awake.length}명으로 상한 ${max}명을 넘었습니다. ${list}`),
      wake: false,
    });
  }

  // ---- 도움 ----
  /**
   * 대화의 시스템 글. 코드를 주면 보고 언어로 그리고 코드를 함께 남긴다(Y).
   * 0.3.0: about 은 그 글이 다루는 팀원이다. 비서 모드면 그 팀원의 채널을 따른다(PM·팀장은 팀 소식, 비서·없음은 대표 대화).
   */
  private systemMessage(projectId: string, body: string | ServerTextRef, about?: Member | null): string {
    return this.store.createMessage({ projectId, who: "시스템", kind: "시스템", ...(typeof body === "string" ? { body } : { text: body }), ...(about ? { about: about.id } : {}) }).id;
  }

  /**
   * 0.3.0 비서 모드(S6): 팀원이 당한 사건(실행 끊김·재시작·한도·로그인·Gemini 대화 바뀜·전달 지연·병렬 실패)을 알릴 총괄.
   * 당한 쪽이 비서면 null 이다: PM 에게 보내지 않고, 그 사건의 시스템 글이 대표 대화에 남는다(systemMessage 의 about).
   * 팀장이 당한 것은 지금처럼 총괄(PM)이다(비서 소식에는 noteMemberAlert 로 얹는다). 총괄 자신이 당한 것도 지금처럼 null 이다.
   */
  private teamLead(member: Member): Member | null {
    if (member.kind === "secretary") return null;
    const conductor = this.store.getConductor(member.projectId);
    return conductor && conductor.id !== member.id ? conductor : null;
  }

  /**
   * 0.3.0 비서 모드(S5): 팀장·PM 이 오류·한도·로그인으로 멈췄거나 일이 끊겼거나 대표의 일이 30분 넘게 들어가지 않은 것을 비서 소식 묶음의
   * member_alert 항목(깨움, 급하지 않음)으로 얹는다. 그 사건의 시스템 글은 팀 소식에 남고 푸시가 나가지 않으므로 대표에게는 비서가 전한다.
   * 모드가 꺼진 프로젝트와 비서 자신의 사건은 거른다(비서 자신의 사건은 대표 대화의 시스템 글로 이미 남는다).
   */
  private noteMemberAlert(member: Member, text: string | ServerTextRef, repeats = false): void {
    if (member.kind === "secretary" || !this.store.secretaryModeOn(member.projectId)) return;
    // 0.3.1(C5): 비서가 읽는 소식에서도 PM 은 'PM' 이다(저장된 이름을 대표에게 옮기지 않게). 코드 글은 값을 바꾸고, 미리 만든 글은 그 이름을 바꾼다.
    const pm = this.store.getConductor(member.projectId);
    const line = typeof text === "string" ? (pm && member.id === pm.id ? text.split(pm.name).join(PM_LABEL) : text) : mustRender(pm ? pmLabelRef(text, pm.name) : text, "ko");
    // 0.3.4: 전달마다 되풀이되는 경고('30분 넘게 전달되지 않았습니다' 등, repeats)는 같은 글이면 1시간에 한 번만 전한다. 시스템 글은 팀 소식에 그대로 남는다.
    // 오류·끊김은 거르지 않는다(대표가 고친 뒤 같은 오류로 또 멈춘 것을 놓치지 않게).
    if (repeats && secretaryBook(this.store).hasRecent(member.projectId, "member_alert", line, new Date(Date.now() - MEMBER_ALERT_REPEAT_MS).toISOString())) return;
    noteDigest(this.store, member.projectId, { kind: "member_alert", wake: true, refType: "member", refId: member.id, text: line });
  }

  /** 0.3.0(S6): 총괄에게 '대표에게 이대로 알려라'라고 쓰는 자리의 말. 비서 모드의 PM 이면 owner_notify 로 남기게 한다(server/secretary.ts). */
  private tellOwner(lead: Member, legacy: string): string {
    return staysLead(this.store, lead) ? legacy : tellOwnerLine(this.store, lead, legacy);
  }

  private runtime(memberId: string): Runtime {
    let rt = this.runtimes.get(memberId);
    if (!rt) {
      rt = { contextCandidate: null, turn: null, pumping: null, pumpStage: null, pumpSince: null, pumpReported: false, again: false, posted: false, delegated: false, direct: false, skipCompact: false, compactRequest: null, compactTimer: null, retryTimer: null, inputBusySince: null, readySince: null, composerWaitSince: null, compactBusySince: null, wantParallel: null, starting: null, reopening: null, closing: false, parallelFails: 0, holdUntil: 0, configGaveUp: null, launchedAt: null, quickExits: 0, quickExitAt: 0, quickExitNotified: false, askHold: null, resumedConversation: null };
      this.runtimes.set(memberId, rt);
    }
    return rt;
  }

  private clearRuntime(memberId: string, rt: Runtime): void {
    if (rt.compactTimer) clearTimeout(rt.compactTimer);
    if (rt.retryTimer) clearTimeout(rt.retryTimer);
    if (rt.askHold?.timer) clearTimeout(rt.askHold.timer);
    this.waiting.delete(memberId);
    this.absentCoreMembers.delete(memberId);
    this.codexLogs.delete(memberId);
    this.runtimes.delete(memberId);
  }

  /** 이 직원의 세션을 다루는 실행 방식. 세션을 시작한 실행기로 계속 다룬다. 아직 없으면 전역 설정. */
  private backendOf(member: Member): Backend {
    return member.backend ?? this.store.effectiveBackend();
  }

  private runnerOf(member: Member): Runner {
    const backend = this.backendOf(member);
    const runner = this.runners.get(backend);
    if (!runner) throw new ApiError(503, `실행기가 없습니다: ${backend}`, "backend_missing");
    return runner;
  }

  /** 세션을 새로 띄우거나 다시 열 때. 전역 실행 방식을 따르고 그것을 기억한다. */
  private openRunner(member: Member): Runner {
    if (member.backend !== "core" && (member.sessionId || member.paneId)) {
      throw new ApiError(409, "이전 실행기의 세션은 자동 전환하지 않습니다. 새 팀장을 만들거나 CLI 전환으로 새 세션을 시작하세요", "legacy_session");
    }
    const backend = this.store.effectiveBackend();
    const runner = this.runners.get(backend);
    if (!runner) throw new ApiError(503, `실행기가 없습니다: ${backend}`, "backend_missing");
    if (backend === "core" && this.store.getMember(member.id)) this.store.ensureContextState(member.id);
    if (this.store.getMember(member.id) && member.backend !== backend) {
      this.store.patchMember(member.id, { backend });
      member.backend = backend;
    }
    return runner;
  }

  private runnerMember(member: Member, project: Project): RunnerMember {
    const settings = this.store.getSettings();
    return {
      id: member.id,
      projectId: member.projectId,
      handle: member.handle,
      name: member.name,
      cli: member.cli,
      parallel: member.parallel,
      cwd: member.cwd,
      sessionId: member.sessionId,
      paneId: member.paneId,
      ...this.memberRun(member, settings),
      subagentModel: staffConfig(member.cli, settings).model,
      permissionMode: settings.permissionMode,
      ...(this.geminiAutoFallback(member) ? { geminiAutoFallback: true } : {}),
      kind: member.kind,
      origin: member.origin,
      sessionGeneration: this.store.getMember(member.id) ? this.store.memberRevisions(member.id).sessionGeneration : undefined,
      ...this.claudeLaunch(member),
      ...(member.kind === "secretary" && member.cli === "codex" && this.providerHomes ? { codexOffServers: codexServers(this.providerHomes.codexHome) } : {}),
      ...this.folderTrustPaths(member, project),
    };
  }

  /**
   * 0.3.0(12-21 실측): 폴더 신뢰 창에서 cwd 말고도 받아들일 경로(RunnerMember.folderTrustPaths). 그 팀장의 작업본 기록(active|removed)의 경로가 cwd 인
   * 팀장에게만 그 프로젝트 폴더 하나다(trustsFolder 의 W7 조건과 같다). Claude Code 2.1.353 의 'Trust this repository?' 창은 작업본이 아니라 본 저장소
   * 폴더를 보인다. 그 밖의 세션은 칸이 없다(창 경로는 cwd 와 글자 일치만, 실행 인자·지침은 이 칸을 보지 않는다).
   */
  private folderTrustPaths(member: Member, project: Project): Pick<RunnerMember, "folderTrustPaths"> {
    if (member.cwd === project.cwd) return {};
    const worktree = this.store.getWorktreeForMember(member.id);
    return worktree && (worktree.state === "active" || worktree.state === "removed") && worktree.path === member.cwd ? { folderTrustPaths: [project.cwd] } : {};
  }

  /**
   * 0.2.13(Claude 만): 대표의 개인 도구를 빼고, 자동 압축 크기를 정해 띄운다. desiredConfig 의 tools·compactWindow 와 같은 값이다.
   * - 도구: 프로젝트에서 켜지 않은 claude.ai 커넥터와 MCP 서버를 띄우는 플러그인을 싣지 않는다(프로젝트 폴더의 MCP 서버는 그대로).
   * - 압축: 문맥 기준(모델 창 대비 %)보다 10만 토큰 위. 기준을 넘은 팀장은 하던 일이 끝나 쉴 때 서버가 압축하고(idleCompact),
   *   한 일이 그보다 길어지면 CLI 가 스스로 압축한다. 창보다 크게 잡지 않고 CLI 의 최솟값(10만) 아래로 잡지 않는다.
   */
  private claudeLaunch(member: Member): Pick<RunnerMember, "claudeTools" | "compactWindow"> {
    if (member.cli !== "claude") return {};
    // 비서는 프로젝트에서 켠 커넥터·플러그인도 싣지 않는다. 비서만 도구 설명을 미루지 않고 다 실어(ENABLE_TOOL_SEARCH=false), 켠 프로젝트에서는
    // 도구 427개로 첫 턴에 46만 토큰을 읽고 턴마다 압축했다(12-26 실측). 그 도구를 쓰는 일은 PM·팀장이 한다.
    const tools = member.kind === "secretary" ? { connectors: false, plugins: false } : this.store.memberTools(member.projectId);
    return {
      claudeTools: { connectors: tools.connectors, disablePlugins: tools.plugins ? [] : mcpPluginIds(this.providerHomes?.claudeHome ?? defaultClaudeHome()) },
      compactWindow: this.compactWindow(member),
    };
  }

  /**
   * 설정의 기본 창(1M)으로만 셈한다: 팀장마다 배운 창으로 셈하면 첫 측정 뒤 값이 바뀌어 다시 열기가 생긴다. 창이 더 작은 모델은 CLI 가 그 창에 맞춰 줄인다.
   */
  private compactWindow(_member: Member): number {
    const settings = this.store.getSettings();
    const window = validWindow(settings.contextWindowDefault) ? settings.contextWindowDefault : 1_000_000;
    const threshold = Math.round(window * settings.compactAtPct / 100);
    return Math.max(100_000, Math.min(window, Math.round((threshold + 100_000) / 10_000) * 10_000));
  }

  /** desiredConfig 의 tools 칸: 싣지 않는 것만 적는다. 다르면 쉴 때 같은 대화로 다시 연다. */
  private claudeToolsSignature(launch: Pick<RunnerMember, "claudeTools">): string | undefined {
    const tools = launch.claudeTools;
    if (!tools) return undefined;
    return [tools.connectors ? "connectors" : "no-connectors", ...tools.disablePlugins.map((id) => `-${id}`)].join(" ");
  }

  private rulesFor(member: Member, project: Project): string {
    const conductor = this.store.getConductor(project.id);
    const settings = this.store.getSettings();
    const staffEffort = staffConfig(member.cli, settings).effort;
    // B1: 보고 언어가 en 이면 지침 끝에 영어 보고 줄이 붙는다. 세션을 띄울 때마다(깨우기·재시작·압축 뒤 규칙) 지금 설정을 읽는다.
    // 0.2.7 묶음 5(D5-5): 이 프로젝트의 대표 상시 규칙을 지침 끝에 싣는다. 띄울 때마다 지금 것을 읽는다.
    // Gemini: 대표가 고른 서브에이전트 단계는 도구 훅이 invoke_subagent 의 Model 을 바꿔 쓴다. 팀장이 "Changed: Model" 알림에 놀라지 않게 한 줄 알린다.
    const tier = member.cli === "gemini" ? staffConfig(member.cli, settings).model : null;
    const subagentRule = tier ? `- 서브에이전트(invoke_subagent)의 단계(Model)는 대표가 정한 ${tier} 다. IAMCEO 가 그 값으로 맞추므로 Model 인자를 따로 고르지 않는다.`
      : staffEffort ? `- 서브에이전트·워크플로를 부를 때 effort=${staffEffort} 을 넘긴다.` : "";
    // 0.3.0(S10): 비서 모드가 켜진 프로젝트의 총괄은 PM 지침(pm.md)이다. desiredConfig 의 roleMode 와 같은 조건이라, 모드를 켜고 끄면 쉬는 때 같은 대화로
    // 다시 열리며 이 지침으로 바뀐다. 그 프로젝트의 팀장 지침에는 비서 모드 안내가 붙는다(SECRETARY_MODE). 모드가 꺼졌으면 지금 그대로다.
    const secretaryMode = this.store.secretaryModeOn(project.id);
    const template = this.runsAsPm(member) ? "pm" : member.kind;
    return renderRole(template, { PROJECT: project.name, NAME: member.name, ROLE: member.role, CONDUCTOR: conductor?.name ?? "총괄", SUBAGENT_EFFORT: subagentRule, REPORT_LANGUAGE: settings.reportLanguage, OWNER_RULES: projectRules(this.store).list(project.id),
      ...(secretaryMode && member.kind === "worker" ? { SECRETARY_MODE: true } : {}), ...(secretaryMode && asksToCommit(this.store, project.id) ? { ASK_COMMIT: true as const } : {}), ...(checkModes(this.store, project.id).items !== "off" ? { CHECKS: true } : {}), ...this.flowVars(project.id, secretaryMode), ...(maySchedule(this.store, member) ? { SCHEDULE: true as const } : {}), ...(mayRecall(this.store, member) ? { RECALL: true as const } : {}), ...(promisesOn(this.store, member) ? { PROMISES: true as const } : {}), ...(member.kind === "root" && talksAsSecretary(this.store, member) ? { HQ_SECRETARY: true as const } : {}), ...(template === "pm" && this.secretaryGate.on && adoptionOf(this.store, project.id) ? { LEAD_EXTRA: true as const } : {}), ...this.interjectRole(member), ...this.ownerAddressRole(member), ...this.ownerMemoryRole(member), ...this.worktreeRoleVars(member, project, template === "pm") }, this.config.rolesDir);
  }

  /**
   * 0.3.0(R0): 지침의 작업본 조각 값. desiredConfig 의 worktreeRole 과 같은 조건이다(own → R1, shared → R2, lead·lead-merge → R3).
   * R1 의 경로·브랜치는 기록에서 오므로 띄운 뒤 바뀌지 않는다(경로 고정). 해당이 없으면 빈 객체(지침은 지금 글자 그대로).
   */
  private worktreeRoleVars(member: Member, project: Project, pm: boolean): Pick<RoleVars, "WORKTREE" | "WORKTREE_LEAD"> {
    const role = this.worktreeRoleOf(member);
    if (role === "own") {
      const wt = this.store.getWorktreeForMember(member.id)!;
      const setup = wt.setup?.note?.trim() || this.store.renderText(textRef("worktree.setup_none"));
      return { WORKTREE: { profile: "own", path: wt.path, branch: wt.branch, base: wt.baseRef, project: project.cwd, out: worktreeOutPath(project.cwd, wt.dir), setup, ...(member.cwd !== wt.path ? { attached: true as const } : {}) } };
    }
    if (role === "shared") return { WORKTREE: { profile: "shared" } };
    if (role === "lead" || role === "lead-merge") return { WORKTREE_LEAD: { pmMayMerge: this.store.getWorktreeMode(project.id).pmMayMerge, ...(mergesWithoutAsking(this.store, project.id) ? { auto: true as const } : {}), pm, ...(V040_READY.mergeCards ? { cards: true as const } : {}) } };
    return {};
  }

  /** 0.4.0: 지침에 넣을 대표를 부르는 이름. 바꾸지 않은 서버와 대표에게 직접 말하지 않는 세션에는 없다. */
  private ownerAddressRole(member: Pick<Member, "kind">): Pick<RoleVars, "OWNER_ADDRESS"> {
    const name = talksAsSecretary(this.store, member) ? this.store.getSettings().ownerAddress : undefined;
    return name ? { OWNER_ADDRESS: name } : {};
  }

  /** 0.4.0: 지침에 넣을 대표에 대한 기억. 기억이 하나도 없어도 적는 법은 싣는다. */
  private ownerMemoryRole(member: Pick<Member, "kind" | "projectId">): Pick<RoleVars, "OWNER_MEMORY"> {
    const items = memoriesFor(this.store, member);
    return items ? { OWNER_MEMORY: { items, ...(notesOn(this.store, member) ? { notes: true as const } : {}) } } : {};
  }

  /** 0.4.0(S1): 이 세션의 중간 전달 코드. 띄우는 중이면 새 코드, 떠 있으면 띄울 때의 코드. 코드 없이 뜬 세션에는 그 조각이 없다. */
  private interjectRole(member: Member): Pick<RoleVars, "INTERJECT_CODE"> {
    const code = this.runtime(member.id).interjectLaunch ?? this.interject.codeOf(member.id);
    return code && this.interject.on(member) ? { INTERJECT_CODE: code } : {};
  }

  /** 시스템 프롬프트·MCP 설정 파일을 쓴다. MCP 설정에 멤버 토큰이 들어가 본인만 읽게 한다. */
  private writeRunFiles(member: Member, project: Project, resume: boolean = !!member.sessionId): StartOpts {
    const dir = join(this.config.home, "run");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    let systemPromptFile = join(dir, `${member.id}.rules.md`);
    let mcpConfigFile = join(dir, `${member.id}.mcp.json`);
    if (member.cli === "gemini") {
      // Antigravity CLI 에는 지침·MCP 를 파일 인자로 넘길 수 없다. 실행기가 이 파일들이 있는 폴더 아래(agy/…)에 세션 한정 주입 폴더를 만들어 --add-dir 로 넘긴다
      // (runner/gemini-inject.ts). 그 주입 폴더에는 토큰이 든 MCP 설정 사본이 있다. 이 팀장의 것이 한 폴더에 모이도록 팀장만의 폴더에 쓴다:
      // 다른 팀장의 것과 섞이지 않고, 팀장을 지울 때 폴더째 지운다(forgetMember, lifecycle/project-data.ts).
      const own = geminiRunDir(this.config.home, member.id);
      mkdirSync(own, { recursive: true, mode: 0o700 });
      chmodSync(own, 0o700);
      systemPromptFile = join(own, "rules.md");
      mcpConfigFile = join(own, "mcp.json");
    }
    writeFileSync(systemPromptFile, this.rulesFor(member, project));
    const env = { IAMCEO_URL: this.serverUrl, IAMCEO_TOKEN: this.store.getMemberToken(member.id) };
    writeFileSync(mcpConfigFile, `${JSON.stringify({ mcpServers: { iamceo: { ...mcpBridgeCommand(dir), env } } }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(mcpConfigFile, 0o600);
    // 바이패스는 대표가 확인한 모드일 때만 경고 창을 끈다. 그래야 첫 경고 창이 아무도 안 보는 칸에서 일을 막지 않는다.
    // 이 설정 파일은 Claude 형식이다(statusLine, skipDangerousModePermissionPrompt). Codex 는 받지 않고, Gemini(Antigravity CLI)의 --settings 는
    // 키가 달라 실행기가 그 JSON 을 직접 만든다(providerLaunch). 둘에게는 넘기지 않는다.
    let settingsFile: string | undefined;
    if (member.cli !== "codex" && member.cli !== "gemini") {
      settingsFile = join(dir, `${member.id}.settings.json`);
      // 0.3.0(W8·W6): 작업본을 켠 프로젝트의 세션은 Claude 자체 작업본 도구를 끈다(막기 훅과 두 겹. 묻지 않기 모드에서도 넣는다). 작업본 팀장은
      // 프로젝트의 추적 CLAUDE.md 를 빼고 읽는다(작업본에도 있어 두 번 실린다). 칸이 없는 세션의 설정 파일은 예전 글자 그대로다.
      const worktreeRole = this.worktreeRoleOf(member);
      const excludes = worktreeRole === "own" ? this.worktrees.claudeMdExcludes(member) : null;
      const settings = { statusLine: writeStatuslineWrapper(this.config.home),
        // 대표가 권한 방식을 확인하기 전에는 CLI 의 위험 모드 경고를 대신 꺼 주지 않는다.
        ...(this.store.getSettings().permissionMode === "bypassPermissions" && this.store.getSettings().permissionAcknowledged !== false ? { skipDangerousModePermissionPrompt: true } : {}),
        ...(worktreeRole ? { permissions: { deny: ["EnterWorktree", "ExitWorktree"] } } : {}), ...(excludes ? { claudeMdExcludes: excludes } : {}),
        // 0.3.5: 긴 명령 출력은 파일로, 드물게 쓰는 스킬은 이름만, PM 은 다른 세션의 직접 글을 거절(claude-session-settings.ts).
        ...claudeSessionSettings({ claudeHome: this.providerHomes?.claudeHome ?? defaultClaudeHome(), projectDirs: [project.cwd, member.cwd], refusePeers: this.refusesPeers(member) }) };
      writeFileSync(settingsFile, `${JSON.stringify(settings)}\n`, { mode: 0o600 });
    }
    return { systemPromptFile, mcpConfigFile, resume, settingsFile };
  }
}

/**
 * 재실측 문제 8: 비서 봉투의 대표 글을 쓴 차례(글 시각)로 놓는다. 다시 묶은 앞 대표 글의 사본은 새 글보다 늦게 줄 서므로 대기열 차례로는 거꾸로 실린다.
 * 대표 글이 아닌 전달은 제자리 그대로다(대표 글이 있던 자리만 차례를 바꾼다).
 */
function ownerChatsInOrder(store: Pick<Store, "getMessage">, deliveries: Delivery[]): Delivery[] {
  const slots = deliveries.map((d, i) => isOwnerChat(d) ? i : -1).filter(i => i >= 0);
  if (slots.length < 2) return deliveries;
  const at = (d: Delivery) => store.getMessage(d.refId!)?.at ?? d.createdAt;
  const sorted = slots.map(i => deliveries[i]!).sort((a, b) => at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0);
  const out = [...deliveries];
  slots.forEach((slot, k) => { out[slot] = sorted[k]!; });
  return out;
}

/**
 * 깨움 없는 것을 앞에 묶는다(§6). 0.2.7 묶음 1: 깨우는 것 가운데서는 급한 지시, 그다음 결재 답(그 팀장이 물은 카드의 답)을 앞에 둔다
 * (점검 D1-2·D3-2: 자기 카드의 답은 대기열 맨 앞). 나머지는 들어온 차례 그대로다.
 */
function orderForBundle(pending: Delivery[], secretary = false): Delivery[] {
  const wake = pending.filter((d) => d.wake);
  // 0.3.1(C2, ux-design R1): 비서 봉투에서는 대표 글을 소식보다 앞에 둔다(대표 말에 먼저 답하고 소식은 그 답 끝에 한 줄). 모드가 꺼진 프로젝트는 그대로다.
  if (secretary) return [...pending.filter((d) => !d.wake), ...wake.filter((d) => d.urgent), ...wake.filter((d) => !d.urgent && d.kind === "user_message"),
    ...wake.filter((d) => !d.urgent && d.kind === "answer"), ...wake.filter((d) => !d.urgent && d.kind !== "answer" && d.kind !== "user_message")];
  return [...pending.filter((d) => !d.wake), ...wake.filter((d) => d.urgent), ...wake.filter((d) => !d.urgent && d.kind === "answer"), ...wake.filter((d) => !d.urgent && d.kind !== "answer")];
}

/** 한 칸의 끝 마침표·빈칸을 다듬는다(인계 글에서 '…없습니다..' 처럼 겹치지 않게). */
function trimClause(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().replace(/[.。]+$/u, "").trim();
}

/**
 * 0.3.1(T15): 비서 모드 쪽 인계 글의 역할·상황 줄. 빈 칸은 빼고('현재 상황: .' 같은 줄을 만들지 않는다) 끝 마침표를 한 번만 찍는다.
 * 프로젝트 상황이 없으면 board 안내만 남는다.
 */
function handoffLines(role: string, member: Pick<Member, "now" | "next">, project: Pick<Project, "now">): string[] {
  const parts = [
    trimClause(role) ? `역할: ${trimClause(role)}` : null,
    trimClause(member.now) ? `현재 상황: ${trimClause(member.now)}` : null,
    trimClause(member.next) ? `다음: ${trimClause(member.next)}` : null,
  ].filter(Boolean);
  const projectNow = trimClause(project.now);
  return [
    ...(parts.length ? [`${parts.join(". ")}.`] : []),
    `${projectNow ? `프로젝트 상황: ${projectNow}. ` : ""}board 도구로 대화·결재·작업을 확인하고 계속하세요.`,
  ];
}

/** CLI 없이 모델 이름만 받았을 때 Gemini(Antigravity CLI)로 띄워도 되는 이름: Gemini 계열뿐이다(addMember). */
const GEMINI_FAMILY_MODEL = /^gemini-/i;

/** 화면·글에 쓰는 CLI 의 짧은 이름(Claude·Codex·Gemini). 타입 밖의 값(저장된 옛 행)은 지금까지처럼 Claude 다. */
function cliShortName(cli: CliProvider | undefined): string {
  return cli !== undefined && Object.hasOwn(CLI_INFO, cli) ? CLI_INFO[cli].short : CLI_INFO.claude.short;
}

/**
 * Gemini 팀장의 실행 파일(규칙 rules.md·MCP 설정 mcp.json)을 두는 그 팀장만의 폴더: <home>/run/<팀장 id>.gemini.
 * 실행기는 이 폴더 안(agy/…)에 세션 한정 주입 폴더를 만든다. MCP 설정에 그 팀장의 토큰이 있어 팀장을 지우면 폴더째 지운다.
 * 이름이 `<팀장 id>.` 로 시작해 run 폴더의 다른 실행 파일(<id>.rules.md 등)과 같은 규칙으로 찾을 수 있다.
 */
export function geminiRunDir(home: string, memberId: string): string {
  return join(home, "run", `${memberId}.gemini`);
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_\-./:=@]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** 서버 컴퓨터의 터미널에서 CLI 를 부르는 명령. 화면의 안내가 그대로 동작해야 한다. */
export function cliCommand(): string {
  if (Bun.which("iamceo")) return "iamceo";
  const { command, args } = mcpCommand();
  return [command, ...args.slice(0, -1)].map(shellQuote).join(" ");
}

/** 컴파일 실행이면 자기 자신, 아니면 bun 으로 CLI 를 띄운다. */
export function mcpCommand(): { command: string; args: string[] } {
  if (import.meta.path.startsWith("/$bunfs/")) return { command: process.execPath, args: ["mcp"] };
  return { command: process.execPath, args: [resolve(import.meta.dir, "..", "bin", "iamceo.ts"), "mcp"] };
}

/**
 * 팀장 MCP 설정의 다리 명령. CLI 는 다리를 팀장의 작업 폴더에서 띄운다. 소스로 돌 때(bun bin/iamceo.ts)는 그 폴더의 bunfig.toml(preload)·.env 를
 * 읽지 않게 한다(runner/bun-script.ts 와 같은 까닭: 팀장 열쇠를 쥔 프로세스에서 남의 저장소 코드가 돌거나 HTTP_PROXY 가 요청을 돌리지 않게).
 * 컴파일 실행 파일은 빌드할 때 그 자동 읽기를 끈다(--no-compile-autoload-dotenv·--no-compile-autoload-bunfig).
 */
export function mcpBridgeCommand(runDir: string): { command: string; args: string[] } {
  const { command, args } = mcpCommand();
  if (import.meta.path.startsWith("/$bunfs/")) return { command, args };
  return { command, args: [`--config=${emptyBunfig(runDir)}`, "--no-env-file", ...args] };
}
