import { classifyTurnError, usageLimitMenu, networkRetryScreen } from "../api-outage.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { capturedContext } from "./statusline.ts";
import { readCodexContextFile } from "./codex-context.ts";
import { readCodexTurnEnd, readCodexTurnFinal, type CodexTurnCursor } from "./codex-turn.ts";
import { textRef } from "../../shared/server-text.ts";
import { createHash } from "node:crypto";
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ApprovalPrompt, Backend, CliProvider, DeliveryEvidence, MemberKind } from "../../shared/types.ts";
import { screenDialog } from "./screen-dialog.ts";
import { claudeAccountSwitch, claudeFolderTrust, codexFolderTrust, looksLikeFolderTrust, type FolderTrustDialog } from "./core-approval.ts";
import { geminiLimitMenu } from "../gemini-limit-screen.ts";
import { cleanText, clipUtf16 } from "../text.ts";
import { defaultGeminiHome } from "../config.ts";
import { childEnv, GEMINI_REMOTE_ENV } from "./env.ts";
import { claudeBusyReason, claudeQuietScreen, clearedNothing, draftKeepable, inputText, noteInputHint, screenContextPct } from "./claude-screen.ts";
import { GEMINI_FOLDER_TRUST_CODE, GEMINI_SELECTED_OPTION, GEMINI_SETUP_CODE, GEMINI_SETUP_NOTE, geminiDraft, geminiFolderTrust, geminiMcpPanel, geminiRetry, geminiSetupBlocked, geminiTurnToStop } from "./gemini-screen.ts";
import { geminiStatusPath, readGeminiStatus, type GeminiStatusRecord } from "./gemini-status.ts";
import { clearGeminiTurn, geminiHookEventsDir, geminiHookLastWrite, geminiHooksRecordTurns, geminiTurnWatch, parseGeminiHookLine, readGeminiDeliveryEvidence, readGeminiHookConversation, readGeminiTurnStop, type GeminiHookConversationWatch, type GeminiHookRecord, type GeminiTurnWatch } from "./gemini-hooks.ts";
import { traceEnvelope, type EnvelopeTrace } from "./conversation-log.ts";
import { geminiHasModelResponse, geminiPromptTokens, geminiTranscriptPath, geminiTranscriptRoot, geminiTurnFinalText } from "./gemini-transcript.ts";
import { geminiTurnErrorText } from "../gemini-errors.ts";
import { geminiInjectDir, geminiMcpServerName } from "./gemini-inject.ts";
import { validWindow } from "./context.ts";
import { CLAUDE_BACKGROUND_REASON, CLAUDE_LOGIN_ERRORS, CLAUDE_LOGIN_REASON, CLAUDE_SUBSCRIPTION_ERROR, claudeHookTurn, claudeTailBaseline, readClaudeTurn, type ClaudeHookTurnState, type ClaudeTurnCursor, type ClaudeTurnError } from "./claude-turn.ts";
import { defaultClaudeHome, findSessionFile } from "./session-files.ts";
import type { SessionLog } from "./session-steps.ts";
import { claudeSubagentWrittenAt, readClaudeSubagents, readCodexSubagents, type ClaudeSubagentCursor, type CodexSubagentState, type SubagentReading } from "./subagents.ts";
import { CoreError, coreRpc, coreSocketPath, type CoreHello, type CoreTerminal } from "./core-client.ts";
import { CLI_NOT_INSTALLED, GEMINI_LAUNCH_LABEL, providerFor, providerLaunch, isProviderArgv, type CoreProvider, type ProviderBins } from "./providers.ts";
import { codexBindingMarker, discoverCodexSession, observeCompactBoundary, type CodexBindingCursor, type CompactBoundaryBaseline, type CompactBoundaryCursor } from "./core-context.ts";
import { readDeliveryEvidence, readJsonlRange, parseCodexSessionMeta, providerLogPath, type DeliveryEvidenceCursor, type JsonlCursor } from "./delivery-evidence.ts";
import type { DeliveryDispatch, InterruptReason, RunnerRecoveryStore, StoppedInputState, TerminalLease } from "../service-contracts.ts";
import { codexScreenWorked, geminiTurnWorked, readTurnWorked } from "./turn-worked.ts";
import { modelRefused } from "../model-refused.ts";
import { readClaudeTurnFinal, readTranscriptTail, transcriptPath } from "./transcript.ts";
import { HookShadow } from "./hook-compare.ts";
import { HookEventReader, HookFileReader, hookEventsMark, hookEventsTrusted, isCompactEndHook, isHookEventsMark, type HookEventsMark } from "./hook-events.ts";
import { hookEventsDir } from "./hooks.ts";
import type { ScreenPromptOutcome, ScreenPromptReply } from "../tool-permission.ts";
import type { ClearDraftResult, UnsentDraft, FullRunner, RunnerEvent, RunnerMember, RunnerScreenPrompt, SendResult, StartOpts, TerminalControlAction, TerminalControlResult, DeliveryProbe, DeliveryInspection, DeliveryRepair, DeliveryLogBaseline, RunnerTerminalIdentity, RunnerReattachResult, RunnerObservation } from "./types.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { CORE_SIZE } from "../core-supervisor.ts";

/**
 * claudeHome: Claude session transcripts (default CLAUDE_CONFIG_DIR or ~/.claude), read for context usage only.
 * geminiHome: Antigravity CLI(agy)의 자료 폴더(기본 IAMCEO_GEMINI_HOME 또는 ~/.gemini/antigravity-cli). 이어 열 대화가 있는지(conversations/<id>.db)만 본다.
 * geminiBin(ProviderBins): Antigravity CLI 실행 파일(기본 `agy`).
 */
export interface CoreRunnerOptions extends ProviderBins { coreBin?: string; socketPath?: string; session?: string; stateDir?: string; configDir?: string; claudeHome?: string; codexHome?: string; geminiHome?: string; contextHome?: string }
export interface CoreCompactState {
  id: string; baseline: CompactBoundaryBaseline; phase: "sending" | "running" | "uncertain" | "succeeded" | "failed";
  startedAt: number; cursor: CompactBoundaryCursor | null;
  /**
   * user_resolved: 대표의 확인으로 닫음. completion_timeout: 넣은 것이 확인된(running) 압축의 완료를 기한 안에 확인하지 못함
   * (기한 전에 기록을 읽을 수 없어 관측이 '모름'이 된 경우도 같다. 넣기가 불확실한 send_uncertain 과 구별한다. 저장소가 compaction.reason 으로 옮긴다).
   * nothing_to_compact(phase failed): Claude 가 그 압축 명령을 'Not enough messages to compact.' 로 끝냈다(압축은 일어나지 않았고 CLI 는 쉰다,
   * CLAUDE_COMPACT_NOTHING). 문맥 상태(compaction)에도 failed/nothing_to_compact 로 옮긴다(지휘자 결정: 출시 앱은 reason 을 글자로 읽어 failed 의
   * 기본 글을 보이고, 0.2.7 앱은 줄을 보이지 않는다). 총괄은 이 까닭을 보고 '압축 실패' 줄 대신 짧은 활동 줄(activity.compact_nothing)만 남긴다.
   */
  reason?: "user_resolved" | "completion_timeout" | "nothing_to_compact";
  /** 무엇으로 완료를 확인했나. hook: 세션 기록의 경계 대신 CLI 의 압축 끝 훅(같은 세션, 넣은 뒤)과 정착한 CLI. 없으면 기록 경계. */
  evidence?: "hook";
  /**
   * 압축을 넣기 직전의 훅 사건 파일 자리(Claude). 압축 끝 훅은 이 뒤에 덧붙은 줄에서만 찾는다(세션 기록의 baseline.offset 과 같은 뜻).
   * null: 그때 자리를 읽지 못해 이 압축에는 훅을 근거로 쓰지 않는다. 없음: 이 칸을 모르던 서버가 넣은 압축이다. 그때는 사건 파일을 처음부터
   * 읽고 줄이 적은 시각으로만 거르며, 지금보다 뒤 시각을 적은 줄은 버린다.
   */
  hookMark?: HookEventsMark | null;
  /** Only acknowledged human input can arm resolution; idle alone is insufficient. */
  manualResolution?: { turn: number | null; unsettled: boolean };
  /**
   * 0.2.7 배포 전 확인(real-cli P3): IAMCEO 가 입력칸에 넣은 압축 명령 그대로('/compact 이어갈 일: …'). 이 압축을 '중단'으로 멈춘 뒤 Claude 가 그 글을
   * 입력칸에 되돌리면, 입력칸 글이 이것과 글자까지 같을 때만 IAMCEO 의 글로 보고 지운다(CoreRunner.clearCompactDraft). 없으면(옛 서버가 넣은 압축) 지우지 않는다.
   */
  command?: string;
}
export interface CoreRunnerDeps {
  /** 0.2.13: 턴 도중 문맥 크기를 다시 읽는 간격. 없으면 60초. */
  liveContextMs?: number;
  pollMs?: number; pollConcurrency?: number; rpcTimeoutMs?: number; sendTimeoutMs?: number; compactTimeoutMs?: number;
  /** Poll scheduling clock; does not change persisted observation timestamps or RPC deadlines. */
  pollNow?: () => number;
  contextTimeoutMs?: number; usageLimitCloseTimeoutMs?: number;
  /** How long a launched CLI may stay without any status report before the block is labelled start_not_ready. Default 60s. */
  startNotReadyMs?: number;
  /** 0.4.0: 이 Mac 에 그 CLI 의 로그인 기록이 있는가(doctor.probeLogin). 시작이 늦을 때 까닭을 고르는 데만 쓴다. 없으면 모른다. */
  loginState?: (provider: CliProvider) => "yes" | "no" | "unknown";
  /**
   * 0.2.12: 상태 보고(OSC 7501)를 아직 하지 않은 채 막 띄운 Claude 를 이 수까지만 둔다(기본 CLAUDE_LAUNCH_CONCURRENCY). Claude Code 2.1.331 은 시작할 때
   * 터미널에 OSC 7501 을 묻고 제때 답이 없으면 그 프로세스가 끝날 때까지 상태 보고를 끈다('probe: no reply to OSC 7501'). 계정·새 판 적용으로
   * 열여섯 개를 한꺼번에 다시 열었을 때 셋이 그렇게 되어 '시작 지연'에 묶였다(11-26 라이브).
   */
  launchConcurrency?: number;
  /** 0.2.12: 띄운 Claude 가 상태를 처음 보고하기를 자리를 쥔 채 기다리는 가장 긴 시간(기본 CLAUDE_LAUNCH_SETTLE_MS). */
  launchSettleMs?: number;
  /**
   * 0.2.12: 자리를 기다리는 가장 긴 시간(기본 CLAUDE_LAUNCH_SLOT_WAIT_MS). 넘기면 자리 없이 띄운다: 시작은 펌프의 제한 시간(45초) 안에 끝나야 하고,
   * 기다림이 길어 terminal.run 이 시간 초과로 끝나면 '시작 결과 모름'으로 묶이기 때문이다(줄 세우기는 최선 노력이다).
   */
  launchSlotWaitMs?: number;
  /**
   * How long a just-launched CLI that has not reported yet is treated as starting rather than blocked. Default 0 (off);
   * the production assembly (createOrchestrator) turns it on. Recognized dialogs are never held back.
   */
  startQuietMs?: number;
  /** 시험에서만 줄인다. 기본 GEMINI_MODE_SETTLE_MS. */
  geminiModeSettleMs?: number;
  /** 시험에서만 줄인다. 기본 GEMINI_MCP_PRIME_MS(primeGeminiMcp 가 MCP 관리 창에서 `✓ iamceo` 를 기다리는 시간). */
  geminiMcpPrimeMs?: number;
  /** How long one inspection keeps reading a legacy (baseline-less) provider log before returning scan_pending. */
  evidenceScanMs?: number;
  readContext?: typeof capturedContext;
  recoveryStore?: RunnerRecoveryStore;
  /** Synchronous transaction ports. A throw prevents external input. */
  repair?: { load(memberId: string, request: DeliveryRepair): DeliveryDispatch | null; prepare(memberId: string, request: DeliveryRepair, dispatch: DeliveryDispatch): boolean };
  /**
   * unconfirmed: the write ended without a receipt (its outcome is unknown, but nothing more can arrive from it).
   * riskApproved: the owner accepted the risk of a duplicate for every item of this envelope.
   */
  quiescence?: (memberId: string, dispatch: DeliveryDispatch) => { originalWrite: "not_written" | "rejected" | "settled" | "unresolved"; externalInput: boolean | null; unconfirmed?: boolean; riskApproved?: boolean };
  submitKeyVerified?: boolean;
  /** 0.3.4: 화면 카드의 답을 보낸 뒤 창이 바뀌기를 기다리는 가장 긴 시간. 없으면 5초. */
  screenAnswerSettleMs?: number;
  compactStore?: { load(memberId: string): CoreCompactState | null; save(memberId: string, state: CoreCompactState): void };
  /** E1: 훅 기록과 지금 판정을 맞대어 세기만 한다. 없으면 contextHome 이 있고 훅을 넣을 때 만든다. false 면 끈다. */
  hookShadow?: HookShadow | false;
  /**
   * Codex 가 남긴 백그라운드 터미널 때문에 working 으로 보이는데 그 턴의 끝을 Codex 기록으로 확인하지 못한 상태가 같은 까닭으로
   * 이만큼(pollNow) 이어지면 팀장 활동에 까닭을 한 번 남긴다. 판정은 바꾸지 않는다. 기본 30초.
   */
  backgroundNoticeMs?: number;
  /** 0.3.1(C3): 비서 턴 끝 글을 대화 기록에서 다시 읽으며 기다리는 가장 긴 시간(기본 SECRETARY_FINAL_WAIT_MS). 시험에서 줄인다. */
  secretaryFinalWaitMs?: number;
}
interface Track {
  /** 0.4.0: 시작이 늦어졌을 때 한 번 본 로그인 기록. 'no' 면 시작 지연의 메모가 로그인을 권한다. */
  startLogin?: "yes" | "no" | "unknown";
  /** 0.2.13: 이 터미널에서 '다른 계정 세션' 질문에 스스로 답하는 중인가, 몇 번 해 보았나(answerAccountSwitch). 세 번이면 그만두고 막힘으로 알린다. */
  accountSwitch?: { busy: boolean; tries: number };
  /** 0.2.13: 턴 도중·쉬는 동안의 문맥 크기 읽기(liveContext). 마지막으로 읽은 때·기록 파일·그때의 수정 시각. */
  liveContext?: { at: number; sessionId: string; path: string | null; mtimeMs: number | null };
  composerEmpty: boolean | null;
  /**
   * 0.2.7(D2-7): 쉬는 CLI 의 화면에서 입력칸을 알아보았는가(빈 칸이든 사람이 쓴 글이든). false 면 입력칸을 아직 못 알아본다:
   * Codex 는 쉬는 중을 알린 뒤에도 입력칸을 그리기 전이 있다(11-15 새로 띄운 팀장, 넣기 4번 실패). null 은 아직 모른다.
   */
  composerSeen: boolean | null;
  /** 0.5.1: 입력칸을 쓸 수 없어 세션 끝내기를 거절했다(쓰던 글, 입력칸을 가린 창). 빈 입력칸이 다시 보이면 input_ready 로 알린다. */
  closeRefused?: boolean;
  statusPublishedAt: number;
  publishedStatus: string | null;
  pendingStatus: Extract<RunnerEvent, { type: "status" }> | null;
  statusTimer: ReturnType<typeof setTimeout> | null;
  statusKey: string | null;
  setupAttempted: string | null;
  setupError: { code: string; note: string } | null;
  member: RunnerMember; terminal: CoreTerminal; sessionId: string | null; pending: boolean; uncertain: boolean; status: string | null;
  /** Uncertainty from input that has no dispatch (manual control, approval keys, parallel command). The store cannot resolve it. */
  controlUncertain: boolean;
  /** 0.3.4: 화면 카드의 답을 보냈는지 몰라 입력을 막았다(controlUncertain). 그 창의 지문. 창이 바뀐 것을 보면 이 막음만 푼다(liftScreenFence). */
  screenFence?: string | null;
  /** The persisted input state could not be read when this terminal was bound. Input stays fenced until a re-read succeeds. */
  restorePending: boolean;
  /** The Codex rollout file of this session, once found. */
  logFile: { sessionId: string; path: string } | null;
  /** 이 터미널에 마지막으로 넣은(넣는 중인) 전달 묶음의 표지. 저장소가 받아들임을 적기 전에 끝난 턴의 글을 찾는 데 쓴다(turnMarkers). */
  sentMarker?: string | null;
  /** The status report is gone but the turn is known to be over (decided by observe, which also reads the screen). */
  lost: boolean;
  /** When a live terminal's status report first went missing (pollNow). */
  silentSince: number | null;
  /** Last store re-read of the uncertain fence (pollNow) and how many re-reads left it in place. */
  settledAt: number; settleTries: number;
  epoch: number; endedTurn: number; completing: boolean; refresh: Promise<CoreTerminal> | null;
  nonce: string | null; bindingSince: string; binding: CodexBindingCursor | null; compact: CoreCompactState | null;
  /**
   * Antigravity CLI: 이 터미널을 띄울 때 정한 값(터미널 라벨 GEMINI_LAUNCH_LABEL). 상태줄 기록의 launch 칸이 이 값과 같아야 이 터미널의 기록이다.
   * 서버를 다시 켠 뒤 다시 붙을 때도 라벨에서 읽는다. null: 라벨이 없는 터미널이다(그 터미널의 기록은 쓰인 시각으로만 가른다).
   */
  launch: string | null;
  /** 이 압축(id)의 끝을 알리는 훅을 찾는 읽기. 한 번 찾으면 seen 이 남는다. */
  compactHook: { id: string; reader: HookEventReader; seen: boolean } | null;
  /** Antigravity CLI: 맨 /compact 를 받은 기록(PreInvocation compact) 뒤의 Stop(TERMINAL_CUSTOM_HOOK)을 찾는 읽기(압축 끝의 둘째 근거). */
  geminiCompactHook: { id: string; reader: HookFileReader<GeminiHookRecord>; received: boolean; seen: boolean } | null;
  /** Antigravity CLI: 턴 끝(Stop)의 terminationReason·오류 글을 찾는 읽기(붙을 때의 사건 파일 끝부터). 훅을 넣지 않는 환경이면 null. */
  geminiTurn: GeminiTurnWatch | null;
  /** 0.3.1(C3): 비서의 지금 턴에 멈춤 키를 보냈다(꼬리 끊기·소식 턴 다시 묶기). 그 턴의 끝 글은 버려지므로 기록을 기다리지 않는다(secretaryTurnFinal). */
  secretaryStopSent?: boolean;
  /**
   * Antigravity CLI: 이 터미널의 MCP 서버를 첫 전달 전에 띄웠는가(primeGeminiMcp). "needed": 아직 입력이 없었다(대화형 agy 는 MCP 를 첫 입력 때 띄운다).
   * "done": 띄웠거나 이미 입력이 있었다(더 하지 않는다). 숫자: 창을 닫지 못한 횟수(두 번이면 그만둔다).
   */
  geminiMcp: "needed" | "done" | number;
  dispatches: DeliveryDispatch[]; evidence: Map<string, DeliveryEvidenceCursor>; lastError: string | null;
  nextPollAt: number; pollDelay: number;
  observedAt: string; failures: number; failure: string | null;
}
/** Antigravity CLI: 상태줄의 default 모드를 믿기까지 띄운 뒤 기다리는 시간(observeGeminiMode). */
export const GEMINI_MODE_SETTLE_MS = 10_000;
/** Antigravity CLI: 첫 전달 앞에 연 MCP 관리 창에서 IAMCEO MCP 서버가 붙기(`✓ iamceo`, 비서는 `✓ iamceo_secretary`)를 기다리는 시간(primeGeminiMcp). 1.5.14 실측: 4초 안에 붙었다. */
export const GEMINI_MCP_PRIME_MS = 15_000;
/** primeGeminiMcp 가 넣는 글. 맨 `/mcp` 는 MCP 관리 창을 연다(모델을 부르지 않는다). */
export const GEMINI_MCP_COMMAND = "/mcp";
/** 0.2.12: 상태를 아직 보고하지 않은 채 함께 떠 있을 수 있는 막 띄운 Claude 의 수(CoreRunnerDeps.launchConcurrency). */
const CLAUDE_LAUNCH_CONCURRENCY = 3;
/** 0.2.12: 띄운 Claude 의 첫 상태 보고를 자리를 쥔 채 기다리는 가장 긴 시간(CoreRunnerDeps.launchSettleMs). */
const CLAUDE_LAUNCH_SETTLE_MS = 10_000;
/** 0.2.12: 자리를 기다리는 가장 긴 시간(CoreRunnerDeps.launchSlotWaitMs). */
const CLAUDE_LAUNCH_SLOT_WAIT_MS = 20_000;
/** core 가 아무것도 치지 않고 거절하는 말: "tN is still starting: its output has not settled: nothing was typed; …". */
const STILL_STARTING = /\bstill starting\b.*\bnothing was typed\b/i;
const REQUIRED_METHODS = ["terminal.run", "terminal.list", "terminal.get", "terminal.read", "terminal.send", "terminal.interrupt", "terminal.kill"];
/** herdr-core actually sends permission, question and auth; the other words are legacy. */
/** 0.2.14: 엔진 전체가 고장 난 오류 글(터미널 기록기 멈춤·디스크 가득). 한 터미널의 오류가 아니라 모든 터미널이 함께 실패한다. */
const ENGINE_FAULT = /registry writer stopped|cannot save terminals|no space left on device|ENOSPC/i;
const ENGINE_FAULT_FRESH_MS = 5 * 60_000;
const BLOCKED_KINDS: Record<string, "permission" | "selection" | "setup"> = { permission: "permission", selection: "selection", setup: "setup", question: "selection", auth: "setup" };
const SILENT_SETTLE_MS = 750;
/** 0.3.1(C3): 비서 턴이 끝났다는 보고 뒤 그 턴의 끝 글이 대화 기록에 쓰이기를 기다리는 가장 긴 시간(CoreRunnerDeps.secretaryFinalWaitMs). */
const SECRETARY_FINAL_WAIT_MS = 1_500;
/**
 * 0.5.0: 엔진은 실행 파일이 없을 때와 작업 폴더가 없을 때 똑같이 `cannot start "…": No such file or directory … check the program name and cwd` 라고 거절한다.
 * 어느 쪽인지 보고 사람이 할 일을 알 수 있는 말로 바꾼다. 둘 다 있으면(다른 까닭) 그대로 둔다.
 */
function startRefusal(error: unknown, bin: string, member: RunnerMember): unknown {
  if (!(error instanceof CoreError) || error.uncertain || !/No such file or directory|os error 2\b/i.test(error.message)) return error;
  const folder = !existsSync(member.cwd), code = folder ? "launch_cwd_missing" : bin.includes("/") && !existsSync(bin) ? CLI_NOT_INSTALLED[providerFor(member)] : null;
  return code ? new CoreError(error.kind, folder ? `${ERROR_CODES[code].ko}: ${member.cwd}` : ERROR_CODES[code].ko, false, error.deliveryEffect, error.causeCode, code) : error;
}
const unsupported = (detail: string): Extract<SendResult, { ok: false }> => ({ ok: false, reason: "error", retryable: false, deliveryEffect: "not_written", detail });

/**
 * 0.2.7 배포 전 재확인(real-cli-2 P6): Claude 에게 넣는 압축 명령 전체('/compact …')의 길이 상한(JS 글자 수 = UTF-16 단위).
 * Claude 2.1.323 은 붙여넣은 글이 800 단위를 넘거나(입력 처리의 `lf.length>h9`, h9=800) 줄바꿈이 3개 이상이면 `[Pasted text #N +M lines]`
 * 자리표시로 접는다. 그렇게 접힌 '/compact …' 는 슬래시 명령이 아니라 보통 글(<pasted_content>)로 들어가 압축이 돌지 않았다(실측 약 990자,
 * 60~80자는 매번 돌았다). 그러면 서버는 그 압축을 10분 붙잡고 전달을 막은 뒤 대표에게 '막힘'을 보냈다. 경계를 정확히 재지 못했으니 절반으로 둔다.
 */
export const CLAUDE_COMPACT_COMMAND_MAX = 400;
/**
 * Claude 의 압축 명령. 초점 글을 한 줄로 만든 뒤 전체가 CLAUDE_COMPACT_COMMAND_MAX 를 넘으면 초점 글 뒤쪽을 낱말 경계에서 자르고 '…'을 붙인다
 * (초점 글은 중요한 것을 앞에 둔다: Orchestrator.compactFocus). 이 글이 그대로 입력칸에 들어가고 CoreCompactState.command 로 저장된다.
 */
export function claudeCompactCommand(focus: string): string {
  const text = cleanText(focus).replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  const full = `/compact ${text}`.trim();
  if (full.length <= CLAUDE_COMPACT_COMMAND_MAX) return full;
  const head = "/compact ", room = CLAUDE_COMPACT_COMMAND_MAX - head.length - 1; // 끝의 '…' 한 자
  // 코드 포인트 경계에서 자른다(이모지 같은 두 단위 글자를 가르지 않는다, clipUtf16).
  let cut = clipUtf16(text, room);
  // 낱말 경계: 잘린 자리가 낱말 중간이면 앞 칸까지. 앞 칸이 너무 앞이면(긴 낱말 하나) 그대로 자른다.
  if (text[cut.length] !== " ") { const space = cut.lastIndexOf(" "); if (space >= room / 2) cut = cut.slice(0, space); }
  // 끝에 남은 구분 기호(' · ', ', ', ' / ', ':')는 뗀다.
  cut = cut.replace(/[\s·,/:]+$/, "");
  return `${head}${cut}…`;
}

/** Capture an EOF baseline, not an exhaustive delivery/absence scan of history. */
function compactLogBaseline(root: string, path: string): JsonlCursor | null {
  const target = providerLogPath(root, path);
  if (!target) return null;
  let fd: number;
  try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || providerLogPath(root, path) !== target) return null;
    const tail = Buffer.alloc(Math.min(stat.size, 4 * 1024 * 1024));
    const start = stat.size - tail.length;
    if (readSync(fd, tail, 0, tail.length, start) !== tail.length || (tail.length && tail.at(-1) !== 10)) return null;
    // Skip the first potentially partial line. Never adopt a partial EOF or an
    // oversized last line as a completed baseline, even if it contains a marker.
    let offset = start;
    if (start > 0) {
      const previous = Buffer.alloc(1);
      if (readSync(fd, previous, 0, 1, start - 1) !== 1) return null;
      if (previous[0] !== 10) {
        offset += tail.indexOf(10) + 1;
        if (offset <= start || offset === stat.size) return null;
      }
    }
    const range = readJsonlRange(root, path, null, { startOffset: offset, fileIdentity: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}` });
    return range.complete && range.cursor?.offset === stat.size ? range.cursor : null;
  } catch { return null; }
  finally { closeSync(fd); }
}

/**
 * EOF position of the provider log at a line boundary, without reading its history. A delivery envelope stores it so
 * that receipt checks read only what was appended after the send. Evidence used to be scanned from byte 0, 4 MiB per
 * check: on the real 200-500 MB transcripts a delivered message took 20 minutes to 2 hours to confirm.
 */
export function eofLogBaseline(root: string, path: string): DeliveryLogBaseline | null {
  const target = providerLogPath(root, path);
  if (!target) return null;
  let fd: number;
  try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || providerLogPath(root, path) !== target) return null;
    if (stat.size > 0) {
      // A partial last line cannot anchor a scan; that envelope falls back to the full scan.
      const last = Buffer.alloc(1);
      if (readSync(fd, last, 0, 1, stat.size - 1) !== 1 || last[0] !== 10) return null;
    }
    return { path, fileIdentity: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`, offset: stat.size, eventId: null };
  } catch { return null; }
  finally { closeSync(fd); }
}

/**
 * 턴은 끝났는데 Codex 가 띄운 백그라운드 터미널이 살아 있어 core 가 working 을 알리는 상태(CoreRunner.codexBackground).
 * turn: 그동안의 core turn 번호(working 이 이어지는 동안 오르지 않는다). runEnded: 그 턴을 연 실행 기록이 이미 끝났다.
 * reported: 이 상태로 턴 끝과 활동 줄을 이미 냈다.
 */
interface CodexBackground { turn: number; terminals: number; runEnded: boolean; reported: boolean;
  /** 0.2.7 배포 전 확인(real-cli P1): 그 턴이 중단(turn_aborted)으로 끝났다. 하던 명령이 백그라운드 터미널로 남아 계속 돈다. */
  aborted: boolean;
  /** 0.2.7 배포 전 확인 검토: 이 상태를 처음 본 때(벽시계 ms, 같은 working·turn 번호 동안 잇는다). 30분 지연 막힘 알림의 정착 기다림과 '한 상태에 한 번'을 가른다. */
  since: number }
interface CodexBackgroundWatch {
  state: CodexBackground | null;
  cursor: CodexTurnCursor | null;
  /** 화면은 백그라운드 터미널만 남은 모양인데 Codex 기록으로 턴 끝을 확인하지 못한 까닭과 그 시작(pollNow). 턴마다 한 번 알린다. */
  unverified: { turn: number; code: string; since: number; noted: boolean } | null;
}

/**
 * 11-16: Claude 가 자기 근거(세션 기록의 턴 끝, 또는 봉투 자리 뒤의 Stop·StopFailure 훅)로 턴을 끝냈고 화면도 입력을 받을 수 있는데, core 는
 * working 을 알리는 상태(CoreRunner.claudeQuiet).
 * background: 뒤 작업(Workflow·백그라운드 에이전트·셸·Monitor)이 남았다. 쉬는 중으로 보이고 입력을 받는다.
 * error: 그 턴이 로그인 밖의 API 오류(invalid_request·overloaded·rate_limit·billing_error 등)로 끝났다. core 의 error 보고와 같게 본다:
 *   오류 상태로 두고 입력을 받으며(넣을 때는 if:"working"), 끝내도 일이 끊기지 않는다. core 가 working 인 까닭은 대개 끝을 못 본 것(StopFailure)이다.
 * login: 그 턴이 로그인(계정) 오류로 끝났다(CLAUDE_LOGIN_ERRORS). '로그인 필요' 막힘으로 보이고 전달은 보류한다.
 * turn: 그동안의 core turn 번호(working 이 이어지는 동안 오르지 않는다). runId·runEnded: 지금 업무(이 세대에서 입력이 들어간 마지막 실행)와 그것이 이미 끝났는가.
 * reported: 이 상태로 그 업무의 턴 끝을 이미 냈다. error: 끝난 턴의 API 오류. label: 화면에 적힌 뒤 작업.
 */
interface ClaudeQuiet { kind: "background" | "error" | "login"; turn: number; runId: string; runEnded: boolean; reported: boolean; error: ClaudeTurnError | null; label: string | null }
interface ClaudeWatch {
  state: ClaudeQuiet | null;
  /** 지금 업무의 세션 기록 읽기 자리(질문이 바뀌면 처음부터, readClaudeTurn). */
  cursor: ClaudeTurnCursor | null;
  /** 지금 업무의 훅 읽기. 봉투의 hookMark 부터 앞으로만 읽는다. */
  hook: { runId: string; reader: HookEventReader; state: ClaudeHookTurnState } | null;
  /** 이 서버가 claudeQuiet 으로 턴 끝을 이미 낸 업무. */
  closedRun: string | null;
  /** 0.3.3: 이 세대에 서버가 넣은 글이 없을 때 기록을 읽기 시작한 자리(claudeSelfTurn). */
  self: { path: string; offset: number; fileIdentity: string } | null;
  /** 0.3.5: 기록은 턴이 끝났다는데 화면이 아니라고 한 때(pollNow, noteClaudeScreenBusy). 같은 working 에서 한 번만 적는다. */
  busy?: { turn: number; since: number; checkedAt: number; endedSince: number | null; noted: boolean } | null;
}

/**
 * Antigravity CLI 의 대화 id 를 훅 기록에서 찾을 때의 기억(track 마다, CoreRunner.geminiHookConversation).
 * sent: 이 실행기가 이 터미널에 넣은(넣으려 한) 전달 묶음의 표지. storeAsked: 저장소의 마지막 실행 봉투를 이미 물었다(서버를 다시 켠 뒤 한 번).
 * hook: 사건 파일을 읽던 자리.
 * knownAt: 지금 아는 대화 id 의 근거가 적힌 시각(ms). 상태줄 기록이면 그 기록을 쓴 시각, 훅 줄이면 그 줄의 시각, 붙을 때 넘겨받은 id 면 붙은 시각이다.
 *   훅 줄은 이보다 나중 것만 id 를 바꿀 수 있다: 상태줄이 알려 준(또는 넘겨받은) id 를 그보다 앞선 훅 줄이 되돌리지 않는다.
 */
interface GeminiSessionWatch { sent: Set<string>; storeAsked: boolean; hook: GeminiHookConversationWatch | null; knownAt: number }

/**
 * 0.2.7(묶음 6): 지금 돌고 있는 서브에이전트 수의 관측(track 마다, observeSubagents). 바뀔 때만 subagents 사건을 낸다.
 * path: 찾아 둔 Claude 주 대화 기록. key: 마지막으로 낸 값(quality:count).
 */
interface SubagentWatch { claude: ClaudeSubagentCursor | null; codex: CodexSubagentState | null; path: string | null; key: string | null }

/**
 * Codex 입력 앞에 붙이는 실행 선호 한 줄. Codex 는 자기 서브에이전트(features.multi_agent)를 스스로 띄울 수 있어, 병렬을 켜지 않은 세션에는
 * 띄우지 말라고 알린다.
 * 0.2.9: 총괄·본사 AI 에게는 '이 일을 순서대로 하라'고 하지 않는다. 그 줄을 읽은 Codex 총괄이 팀장에게 일을 나누는 것까지 순서대로 했다
 * (서로 상관없는 일을 앞 일이 끝날 때까지 미루고, 팀장 지시에도 '병렬 금지'를 적었다. 11-20 Codex 총괄 시험). 총괄에게는 자기 서브에이전트만
 * 막고, 팀장에게 일을 나누는 것은 이 줄과 상관없다고 적는다.
 */
export function codexExecutionPreference(kind: MemberKind, parallel: boolean): string {
  // 0.3.1(C3·L4): 비서에게는 싣지 않는다. 팀 도구가 없는 비서가 이 영어 단락을 읽고 '서브에이전트를 띄울까'를 고민했다(ux-design L4).
  if (kind === "secretary") return "";
  if (parallel) return "IAMCEO execution preference: Use native subagents for independent work in parallel when useful; retain your normal approvals and tool access.\n\n";
  if (kind !== "worker") return "IAMCEO execution preference: Do not spawn native subagents yourself. This is only about your own subagents: it does not limit how you hand out work with the IAMCEO team tools, and independent work still goes to team members right away so they run at the same time.\n\n";
  return "IAMCEO execution preference: Work sequentially for this task; do not spawn subagents.\n\n";
}

/**
 * 대화 id 를 모르는 Antigravity CLI 터미널에 잃을 대화가 있을 수 있는가. agy 는 첫 글을 받을 때 대화를 만든다(그 전에는 대화 id 가 없다, 문서).
 * 한 번도 턴이 끝난 적이 없고(core 턴 번호 0), 지금 턴이 도는 중도 아니고, 서버가 넣고 결과를 기다리는 글도 없는 터미널은 대화를 만든 적이 없다:
 * 그런 터미널이 사라지거나 재워졌을 때까지 '앞 대화를 잃었다'고 막으면, 지시를 받기 전에 재운 팀장을 다시 열 수 없다(새 세션으로만 시작해야 한다).
 * 하나라도 모르면 있을 수 있다고 본다(막는 쪽이 안전하다).
 */
export function geminiMayHaveConversed(terminal: Pick<CoreTerminal, "turn" | "status">, pending: boolean): boolean {
  if (pending || (terminal.turn ?? 0) > 0) return true;
  const state = terminal.status?.state;
  // 보고가 아예 없으면(뜨는 중에 사라짐) 대화도 없다. idle·done 은 쉬는 중이다.
  if (state === undefined || state === "idle" || state === "done") return false;
  // 로그인·첫 설정 화면과 폴더 신뢰 창(띄운 직후, 첫 글 전)에서는 아직 대화를 시작할 수 없다.
  if (geminiSetupBlocked(terminal.status) || geminiFolderTrust(terminal.status)) return false;
  // 그 밖(working·승인 창·error)은 턴이 돌았거나 도는 중일 수 있다.
  return true;
}

/** Terminals belong to core's holders. IAMCEO shutdown only detaches. */
export class CoreRunner implements FullRunner {
  readonly kind: Backend = "core";
  /** send() never writes into a working CLI: an urgent delivery waits for the turn to end like any other. */
  readonly interjects: boolean = false;
  readonly socketPath: string;
  private readonly rpcTimeoutMs: number;
  private readonly sendTimeoutMs: number;
  private readonly operation = new AsyncLocalStorage<{ signal: AbortSignal; waiting: (stage: string) => void; deadline: number }>();
  private readonly tracks = new Map<string, Track>();
  private readonly listeners = new Set<(event: RunnerEvent) => void>();
  private readonly configuring = new Set<string>();
  private readonly parallelPreferences = new Map<string, boolean>();
  private readonly leases = new Map<string, TerminalLease>();
  /**
   * 세션 id 를 알기 전에 터미널이 사라진 팀장(세대). Codex 와 Antigravity CLI 는 새 세션의 id 를 스스로 정해, 모르는 채로 다시 띄우면
   * 조용히 새 대화가 된다. 그 다시 띄우기를 session_unknown 으로 거절하는 데 쓴다.
   */
  private readonly lostCodex = new Map<string, number | undefined>();
  /**
   * 이 서버가 사라지는(또는 끝내는) 것을 지켜봤고 대화가 있었을 수 없다고 가린 Antigravity CLI 터미널(팀장 → 그 터미널). lostCodex 의 반대쪽이다.
   * 총괄은 사라진 core 터미널의 칸 번호를 곧바로 비우지 않는다. 명부에 그 칸 번호가 남은 채 다시 띄우라고 해도, 이 터미널이면 막지 않는다
   * (지켜본 판정이 디스크에 남은 근거보다 정확하다). 지켜보지 못한 터미널(서버가 꺼진 사이 사라졌다)은 여기 없고 디스크의 근거로 가린다.
   */
  private readonly geminiCleared = new Map<string, string>();
  private readonly unknownStarts = new Set<string>();
  private readonly sending = new Set<string>();
  private readonly starts = new Map<string, Promise<{ sessionId: string | null; paneId: string; rejoined?: boolean }>>();
  /** Codex 가 남긴 백그라운드 터미널의 관측(track 마다). 새 track 은 처음부터 다시 본다. */
  private readonly codexWatch = new WeakMap<Track, CodexBackgroundWatch>();
  /** Claude 가 자기 근거로 끝낸 턴의 관측(track 마다, claudeQuiet). */
  private readonly claudeWatch = new WeakMap<Track, ClaudeWatch>();
  /** 0.2.11: 쉬는 중(core idle·done)인데 화면에 Codex 의 백그라운드 터미널이 남아 있다는 관측(track 마다, observeCodexIdleBackground). */
  private readonly codexIdleWatch = new WeakMap<Track, { turn: number; state: string; terminals: number }>();
  /** 서브에이전트 수의 관측(track 마다). 새 track(다시 띄운 CLI)은 처음부터 다시 잰다. */
  private readonly subagentWatch = new WeakMap<Track, SubagentWatch>();
  /** Antigravity CLI 의 대화 id 를 훅 기록에서 찾는 기억(track 마다). 새 track(다시 띄운 CLI)은 처음부터 다시 본다. */
  private readonly geminiSessionWatch = new WeakMap<Track, GeminiSessionWatch>();
  /** Antigravity CLI: 터미널마다 마지막으로 알린 모드(gemini_mode 사건). 새 터미널이면 없다. */
  private readonly geminiModes = new WeakMap<Track, { cycleMode: string; sandbox: boolean | null }>();
  /** 0.2.7 배포 전 확인(P3): 멈춘 압축(id)의 되살아난 명령을 지웠는가·안내했는가(track 마다, 압축마다 한 번). */
  private readonly compactDrafts = new WeakMap<Track, { id: string; cleared: boolean; noted: boolean }>();
  /**
   * 0.3.1 4차 확인(새 문제 1): 이 터미널에 마지막으로 넣은 글(넣기가 받아들여진 것만)과 그때의 터미널·세션·세대. 서버가 그 턴을 멈추면(interrupt)
   * stoppedInputs 로 옮겨, Claude 가 멈춘 입력을 입력칸에 되살렸을 때 IAMCEO 의 글인지 견주는 데 쓴다.
   */
  private readonly sentInputs = new WeakMap<Track, { text: string; terminalId: string; sessionId: string | null; generation: number | undefined }>();
  /** 서버가 멈춘 턴의 입력(StoppedInputState). 저장소가 원본이고 여기는 읽어 둔 것이다: 서버가 다시 떠도 되살아난 글을 알아보고 다시 싣는다. */
  private readonly stoppedInputs = new WeakMap<Track, StoppedInputState>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly polling = new Set<Track>();
  private readonly inputRefreshes = new Map<Track, ReturnType<typeof setTimeout>>();
  private closed = false;
  /** 0.2.12: 상태를 아직 보고하지 않은 막 띄운 Claude 의 수와, 자리를 기다리는 띄우기(launchConcurrency). */
  private launching = 0;
  private readonly launchWaiters: Array<() => void> = [];
  private methods = new Set<string>();
  /** E1 나란히 모으기. 판정에는 쓰지 않는다. */
  private readonly hookShadow: HookShadow | null;
  /** 훅 사건 폴더. 압축 끝 훅을 완료의 근거로 읽을 때만 쓴다(checkCompact). 훅을 넣지 않는 환경이면 null. */
  private readonly hookEvents: string | null;
  /** Antigravity CLI 훅 사건 폴더(gemini-hooks.ts). 전달 수신 증거(PreInvocation 의 표지)를 읽는다. 훅을 넣지 않는 환경이면 null. */
  private readonly geminiHookEvents: string | null;

  constructor(private readonly options: CoreRunnerOptions = {}, private readonly deps: CoreRunnerDeps = {}) {
    this.socketPath = options.socketPath || coreSocketPath(options.session);
    this.rpcTimeoutMs = deps.rpcTimeoutMs ?? 8000;
    this.sendTimeoutMs = deps.sendTimeoutMs ?? 20_000;
    // 훅은 contextHome 이 있을 때만 넣는다(providers.ts). 같은 조건에서만 비교한다.
    this.hookEvents = options.contextHome && (options.hookEvents ?? process.env.IAMCEO_HOOK_EVENTS !== "0") ? hookEventsDir(options.contextHome) : null;
    this.geminiHookEvents = options.contextHome && (options.hookEvents ?? process.env.IAMCEO_HOOK_EVENTS !== "0") ? geminiHookEventsDir(options.contextHome) : null;
    this.hookShadow = deps.hookShadow === false ? null : deps.hookShadow ?? (this.hookEvents ? new HookShadow({ eventsDir: this.hookEvents }) : null);
    // 0.2.14: 성공한 턴 끝 훅(Stop)을 서버에 알린다(한도가 풀렸다는 근거). 지금 이 서버가 맡은 Claude 터미널의 것만.
    this.hookShadow?.onTurnSucceeded((memberId, at) => {
      const track = this.tracks.get(memberId);
      if (track && providerFor(track.member) === "claude") this.emit({ ...this.observation(track), type: "hook_turn_ok", memberId, at });
    });
  }
  /** Scope cancellation to this attempt; a late read must never initiate another input. */
  withSignal<T>(signal: AbortSignal, waiting: (stage: string) => void, action: () => Promise<T>, deadline: number): Promise<T> {
    return this.operation.run({ signal, waiting, deadline }, action);
  }
  private waitFor<T>(stage: string, action: () => Promise<T>, timeoutMs: number): Promise<T> {
    const scope = this.operation?.getStore();
    if (scope?.signal.aborted) return Promise.reject(scope.signal.reason);
    scope?.waiting(stage);
    return new Promise<T>((resolve, reject) => {
      const finish = (error: unknown, value?: T) => {
        clearTimeout(timer);
        scope?.signal.removeEventListener("abort", aborted);
        if (error) reject(error); else resolve(value as T);
      };
      const aborted = () => finish(scope!.signal.reason);
      const timer = setTimeout(() => finish(new CoreError("timeout", `${stage}: no completion within ${timeoutMs}ms`, true)), timeoutMs);
      scope?.signal.addEventListener("abort", aborted, { once: true });
      try { action().then(value => finish(null, value), error => finish(error)); }
      catch (error) { finish(error); }
    });
  }
  private call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = this.rpcTimeoutMs): Promise<T> {
    if (this.closed) return Promise.reject(new CoreError("closed", "CoreRunner is shut down"));
    const scope = this.operation.getStore();
    if (scope) {
      if (scope.signal.aborted) return Promise.reject(scope.signal.reason);
      const remaining = scope.deadline - Date.now();
      if (remaining <= 0) return Promise.reject(new CoreError("timeout", `${method}: pump deadline expired before RPC`, false, "not_written"));
      scope.waiting(method);
      timeoutMs = Math.min(timeoutMs, remaining);
    }
    // Let coreRpc destroy its socket before releasing the runner's input lock.
    // Racing a live socket against abort could otherwise allow a late connect
    // to write after a manual lease had been admitted. Non-pump input is unchanged.
    return coreRpc<T>(this.socketPath, method, params, timeoutMs).catch((error: unknown) => {
      // 0.2.14: 엔진 전체가 고장 난 오류를 기억한다(engineFault). 11-26 라이브: 디스크가 가득 차자 그때의 herdr-core 가 터미널 기록기를 멈추고
      // 되살리지 못해 모든 읽기·멈춤이 'cannot save terminals: registry writer stopped' 로 실패했다. IAMCEO 는 27명을 '상태 확인 불가'로만 보였다.
      if (error instanceof Error && ENGINE_FAULT.test(error.message)) this.lastEngineFault = { at: Date.now(), method, message: error.message.slice(0, 200) };
      throw error;
    });
  }
  private lastEngineFault: { at: number; method: string; message: string } | null = null;
  /**
   * 0.2.14: 최근(ENGINE_FAULT_FRESH_MS 안) 엔진 전체 고장 오류를 받았으면 그 내용. 엔진을 다시 시작해 오류가 멎으면 그 시간이 지나 null 이 된다.
   * 서버 감시(SystemWatch)가 대표에게 알린다. 판정·전달은 바꾸지 않는다.
   */
  engineFault(now = Date.now()): { at: number; method: string; message: string } | null {
    const fault = this.lastEngineFault;
    return fault && now - fault.at < ENGINE_FAULT_FRESH_MS ? fault : null;
  }
  async available(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const hello = await this.call<CoreHello>("hello", { generation: 1 });
      if (hello.generation !== 1) throw new CoreError("unsupported_generation", `Unsupported herdr-core generation: ${hello.generation}`);
      const missing = REQUIRED_METHODS.filter((method) => !hello.methods?.includes(method));
      if (missing.length) throw new CoreError("unsupported", `Core is missing methods: ${missing.join(", ")}`);
      this.methods = new Set(hello.methods);
      return { ok: true, detail: `herdr-core ${hello.version} (${this.socketPath}); status requires OSC 7501; attach with hc attach` };
    } catch (error) { return { ok: false, detail: `${error instanceof Error ? error.message : error}. Start herdr-core with ${this.options.coreBin || "hc"} server start` }; }
  }
  on(callback: (event: RunnerEvent) => void): void { this.listeners.add(callback); }
  private emit(event: RunnerEvent): void { for (const callback of this.listeners) callback(event); }
  private observation(track: Track): RunnerObservation {
    return { terminalId: track.terminal.address, ...(track.member.sessionGeneration !== undefined ? { sessionGeneration: track.member.sessionGeneration } : {}), turn: track.terminal.turn ?? null, inputEpoch: track.epoch, observedAt: track.observedAt };
  }
  private event(track: Track, event: RunnerEvent): void {
    const observed = { ...this.observation(track), ...event };
    this.hookShadow?.observe(observed, providerFor(track.member));
    this.emit(observed);
  }
  private publishStatus(track: Track, event: Extract<RunnerEvent, { type: "status" }>): void {
    const delay = 250 - (Date.now() - track.statusPublishedAt);
    if (["working", "idle"].includes(event.status) && ["working", "idle"].includes(track.publishedStatus ?? "") && event.observation?.freshness === "fresh" && delay > 0) {
      track.pendingStatus = event;
      track.statusTimer ??= setTimeout(() => {
        track.statusTimer = null;
        const latest = track.pendingStatus; track.pendingStatus = null;
        if (!this.closed && this.tracks.get(track.member.id) === track && latest) this.publishStatus(track, latest);
      }, delay);
      return;
    }
    if (track.statusTimer) clearTimeout(track.statusTimer);
    track.statusTimer = null; track.pendingStatus = null;
    track.statusPublishedAt = Date.now();
    track.publishedStatus = event.status;
    this.event(track, event);
  }
  private identity(track: Track): RunnerTerminalIdentity {
    return { terminalId: track.terminal.address, sessionId: track.sessionId, sessionGeneration: track.member.sessionGeneration ?? -1,
      process: track.terminal.pid ? { pid: track.terminal.pid, startedAt: null } : null };
  }
  private sameIdentity(a: RunnerTerminalIdentity, b: RunnerTerminalIdentity): boolean {
    return a.terminalId === b.terminalId && a.sessionId === b.sessionId && a.sessionGeneration === b.sessionGeneration && (!a.process || !b.process || a.process.pid === b.process.pid);
  }
  private reserve(memberId: string): () => void {
    if (this.sending.has(memberId)) throw new CoreError("busy", "A terminal input mutation is in progress");
    this.sending.add(memberId);
    return () => this.sending.delete(memberId);
  }
  private bump(track: Track): void { track.epoch++; }
  private restore(track: Track): void {
    const state = this.deps.recoveryStore?.inputState(track.member.id);
    // Recovery phase can lag a durable pre-write refusal across a restart.
    track.dispatches = (state?.unresolvedDispatches ?? []).filter(d => d.transportState !== "rejected");
    track.uncertain ||= track.dispatches.length > 0;
    if (state?.lease && state.lease.expiresAt > Date.now() && this.sameIdentity({ ...state.lease.identity, sessionId: track.sessionId ?? state.lease.identity.sessionId }, { ...this.identity(track), sessionId: track.sessionId ?? state.lease.identity.sessionId })) this.leases.set(track.member.id, state.lease);
    const compact = this.deps.compactStore?.load(track.member.id);
    if (compact && compact.baseline.generation === track.member.sessionGeneration && compact.baseline.terminalId === track.terminal.address && compact.baseline.sessionId === track.sessionId && !["failed", "succeeded"].includes(compact.phase)) {
      track.compact = { ...compact, phase: "uncertain" }; track.uncertain = true;
    }
  }
  /**
   * A fence that came from a dispatch is lifted once the store has resolved that dispatch. It used to stay until
   * the server restarted, so the member accepted nothing (real 2026-11-07 and 11-10 runs). Fences from manual
   * input or compaction are left alone.
   */
  private settleUncertain(track: Track, marker?: string, polled = false): boolean {
    if (track.restorePending) {
      // Same pacing as the fence re-read below: soon at first, every 5 s while it keeps failing.
      const now = this.pollNow();
      if (polled && now >= track.settledAt && now - track.settledAt < Math.min(5000, 500 * 2 ** Math.min(track.settleTries, 4))) return false;
      track.settledAt = now; track.settleTries++;
      try { this.restore(track); } catch { return false; }
      track.restorePending = false; track.settleTries = 0; track.settledAt = -Infinity;
      // The fence set at bind stood in for whatever the store holds. Now that it was read, keep only what it says.
      track.uncertain = track.dispatches.length > 0 || !!track.compact && !["failed", "succeeded"].includes(track.compact.phase);
      if (!track.uncertain) { track.evidence.clear(); return true; }
    }
    // 화면 카드의 답을 기다리던 창에서 벗어났다(막힘이 풀렸다).
    if (track.screenFence && ["working", "idle", "done", "error"].includes(track.terminal.status?.state ?? "") && this.liftScreenFence(track)) return true;
    if (!track.uncertain || track.controlUncertain || !this.deps.recoveryStore) return false;
    if (track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return false;
    // The store read costs as much as the dispatch history. Recheck a fresh fence soon, a long one (waiting for the owner) every 5s.
    const now = this.pollNow();
    if (polled && now >= track.settledAt && now - track.settledAt < Math.min(5000, 500 * 2 ** Math.min(track.settleTries, 4))) return false;
    track.settledAt = now; track.settleTries++;
    let unresolved: DeliveryDispatch[];
    try { unresolved = this.deps.recoveryStore.inputState(track.member.id).unresolvedDispatches; }
    catch { return false; } // Unreadable (e.g. the member is being removed): stay fenced.
    // The dispatch being written right now is not a previous unresolved write.
    track.dispatches = unresolved.filter(d => d.transportState !== "rejected" && (!marker || d.bundleMarker !== marker));
    if (track.dispatches.length) return false;
    track.uncertain = false; track.settleTries = 0;
    track.evidence.clear();
    return true;
  }
  /** 화면 카드의 답 뒤에 창이 바뀐 것을 보았다: 그 답 때문에 막은 입력만 푼다. 다른 까닭(전달·압축)이 없어 다 풀렸으면 true. */
  private liftScreenFence(track: Track): boolean {
    if (!track.screenFence) return false;
    track.screenFence = null; track.controlUncertain = false;
    track.uncertain = track.dispatches.length > 0 || !!track.compact && !["failed", "succeeded"].includes(track.compact.phase);
    if (track.uncertain) return false;
    track.evidence.clear();
    return true;
  }
  /**
   * A terminal whose report vanished after a finished turn reads as done. 11-16: so does a Claude whose own record ended the turn while
   * core still reports working for its background work (claudeQuiet background): it takes input (send guards it with if:"working").
   * A Claude turn that its own record ended with a non-login API error (claudeQuiet error) reads as core's error report.
   */
  private stateOf(track: Track | undefined, terminal: CoreTerminal): string | undefined {
    if (track?.lost && track.terminal === terminal && !terminal.status) return "done";
    const quiet = track ? this.claudeQuietOn(track, terminal) : null;
    if (quiet?.kind === "background") return "done";
    if (quiet?.kind === "error") return "error";
    return terminal.status?.state;
  }
  /** claudeQuiet 의 지금 판정. 그 track 의 지금 터미널이고 core 가 아직 working 이어야 한다. */
  private claudeQuietOn(track: Track, terminal: CoreTerminal = track.terminal): ClaudeQuiet | null {
    if (track.terminal !== terminal || terminal.state !== "live" || terminal.status?.state !== "working") return null;
    return this.claudeWatch.get(track)?.state ?? null;
  }
  /** 뒤 작업만 남은 Claude(claudeQuiet background)인가. 끝내거나 다시 열면 그 작업이 죽는다. */
  private claudeLingers(track: Track, terminal: CoreTerminal = track.terminal): boolean {
    return this.claudeQuietOn(track, terminal)?.kind === "background";
  }
  /**
   * 0.2.11(Codex 0.172.0 실측): 쉬는 중(core idle·done)인데 화면의 빈 입력칸 바로 위에 'N background terminal(s) running' 이 남은 Codex 면 그 수.
   * 그 track 의 지금 터미널이고 관측 때와 같은 core 상태·turn 번호여야 한다(넣은 일로 working 이 되면 곧바로 아니다).
   */
  private codexIdleTerminals(track: Track, terminal: CoreTerminal = track.terminal): number | null {
    const seen = this.codexIdleWatch.get(track);
    if (!seen || track.terminal !== terminal || terminal.state !== "live" || terminal.status?.state !== seen.state || (terminal.turn ?? 0) !== seen.turn) return null;
    return seen.terminals;
  }
  /**
   * core 에게는 working 이지만 Claude 자기 근거로 턴이 끝나 입력을 받는 Claude 인가: 뒤 작업만 남았거나(background), 로그인 밖의 API 오류로
   * 끝났다(error). 넣을 때는 넣기 직전에 다시 보고(stillClaudeQuiet) if:"working" 을 건다. 로그인 오류(login)는 받지 않는다(보류).
   */
  private claudeTakesInput(track: Track, terminal: CoreTerminal = track.terminal): boolean {
    const kind = this.claudeQuietOn(track, terminal)?.kind;
    return kind === "background" || kind === "error";
  }
  private validateTrack(track: Track): void {
    this.operation.getStore()?.signal.throwIfAborted();
    if (this.closed || this.tracks.get(track.member.id) !== track) throw new CoreError("conflict", "Terminal generation changed during operation");
  }
  private assertMember(track: Track, member: RunnerMember): void {
    if (track.member.sessionGeneration !== member.sessionGeneration || track.member.projectId !== member.projectId || providerFor(track.member) !== providerFor(member) || track.member.cwd !== member.cwd || (member.sessionId && track.sessionId && member.sessionId !== track.sessionId)) throw new CoreError("conflict", "Member identity or session generation changed");
  }
  private labels(member: RunnerMember) { return { "iamceo.member": member.id, "iamceo.project": member.projectId, "iamceo.cli": providerFor(member) }; }
  private owns(terminal: CoreTerminal, member: RunnerMember): boolean {
    return Object.entries(this.labels(member)).every(([key, value]) => terminal.labels?.[key] === value) && (member.sessionGeneration === undefined || terminal.labels?.["iamceo.generation"] === String(member.sessionGeneration));
  }
  private name(member: RunnerMember): string { return `iamceo-${createHash("sha256").update(`${member.projectId}:${member.id}`).digest("hex").slice(0, 24)}`; }
  private async bind(member: RunnerMember, terminal: CoreTerminal, sessionId: string | null): Promise<Track> {
    if (this.closed) throw new CoreError("closed", "CoreRunner shut down while starting; terminal remains owned by core");
    const launch = terminal.labels["iamceo.operation"] ? this.deps.recoveryStore?.getLifecycleJournal?.(terminal.labels["iamceo.operation"]) : null;
    const launchedAt = launch?.memberId === member.id && launch.intent === "start" ? launch.createdAt : null;
    const track: Track = { member: { ...member }, terminal, sessionId, pending: false, uncertain: false, controlUncertain: false, restorePending: false, lost: false, silentSince: null, settledAt: -Infinity, settleTries: 0, status: null, statusKey: null, composerEmpty: null, composerSeen: null, geminiMcp: providerFor(member) === "gemini" && (terminal.turn ?? 0) === 0 ? "needed" : "done", statusPublishedAt: 0, publishedStatus: null, pendingStatus: null, statusTimer: null, setupAttempted: null, setupError: null,
      epoch: 0, endedTurn: terminal.turn ?? 0, completing: false, refresh: null, nonce: terminal.labels["iamceo.binding"] || null, launch: terminal.labels[GEMINI_LAUNCH_LABEL] || null, bindingSince: terminal.labels["iamceo.startedAt"] || launchedAt || new Date().toISOString(), binding: null, compact: null, compactHook: null,
      geminiCompactHook: null, geminiTurn: providerFor(member) === "gemini" ? geminiTurnWatch(this.geminiHookEvents, member.id) : null,
      dispatches: [], evidence: new Map(), logFile: null, lastError: null, nextPollAt: 0, pollDelay: this.pollMs, observedAt: new Date().toISOString(), failures: 0, failure: null };
    // The terminal exists whether or not the persisted input state can be read. Throwing here left a terminal that
    // nobody tracked (terminal.run had already succeeded) and a start whose result read as unknown: every later
    // wake then failed the same way. Track it and fence input instead; the fence lifts once the state reads again.
    try { this.restore(track); } catch { track.restorePending = true; track.uncertain = true; }
    this.tracks.set(member.id, track);
    await this.observe(track, terminal, true);
    this.event(track, { type: "pane", memberId: member.id, paneId: terminal.address });
    if (sessionId) this.event(track, { type: "session", memberId: member.id, sessionId });
    if (!this.timer) {
      this.timer = this.operation.exit(() => setInterval(() => { this.poll(); }, Math.min(this.pollMs, 250)));
      this.timer.unref?.();
    }
    return track;
  }
  start(member: RunnerMember, opts: StartOpts): Promise<{ sessionId: string | null; paneId: string; rejoined?: boolean }> {
    const pending = this.starts.get(member.id);
    if (pending) return pending;
    let release: () => void;
    try { release = this.reserve(member.id); } catch (error) { return Promise.reject(error); }
    const promise = this.startLocked(member, opts).finally(() => { this.starts.delete(member.id); release(); });
    this.starts.set(member.id, promise);
    return promise;
  }
  private async startLocked(member: RunnerMember, opts: StartOpts) {
    const joined = await (async () => {
      const availability = await this.available();
      if (!availability.ok) throw new CoreError("unavailable", availability.detail || "Core unavailable");
      const snapshot = await this.call<{ terminals: CoreTerminal[] }>("terminal.list", {});
      return this.reattachFrom(member, snapshot.terminals.filter(terminal => terminal.state === "live"));
    })().catch(error => {
      // These RPCs only observe; a lost read reply cannot have created a CLI.
      if (error instanceof CoreError) throw new CoreError(error.kind, error.message, false, "not_written", error.causeCode);
      throw error;
    });
    if (joined.outcome === "rejoined") return { sessionId: joined.started.sessionId, paneId: joined.started.paneId!, rejoined: true };
    if (joined.outcome !== "not_found") throw new CoreError(joined.outcome, joined.detail || joined.code);
    if (this.unknownStarts.has(member.id)) throw new CoreError("starting_unknown", "Previous terminal.run may still create a holder; read-only reattach is required");
    // A persisted core pane is evidence of a previous program. Never replace it
    // on a transport failure, a missing snapshot, or an unknown Codex session.
    if (member.origin === "adopted") throw new CoreError("unsupported", "Core does not adopt terminals without IAMCEO ownership labels");
    if (providerFor(member) === "codex" && (member.paneId || (this.lostCodex.has(member.id) && this.lostCodex.get(member.id) === member.sessionGeneration)) && !member.sessionId) throw new CoreError("session_unknown", "The previous Codex terminal is gone and its native session id is unknown; explicitly start a fresh session with context handoff");
    // Antigravity CLI 도 대화 id 를 스스로 정한다. id 를 알기 전에 사라진 터미널을 그대로 다시 띄우면 앞 대화를 잃은 줄 모르고 새 대화가 된다.
    // 이 서버가 사라지는 것을 본 터미널은 그때 가렸다: 대화가 있었을 수 있으면 lostCodex 에(막는다), 없었으면 geminiCleared 에 적었다(막지 않는다).
    // 명부에 칸 번호만 남았고 이 서버가 지켜본 적이 없는 터미널(서버가 꺼진 사이 사라졌다)은 디스크의 근거로 가린다(geminiGoneMayHaveConversed):
    // 대화가 있었을 수 없으면 막지 않는다. 지시를 받기 전에 사라진 팀장을 다시 열 길이 '새 세션으로'뿐이 되지 않게.
    if (providerFor(member) === "gemini" && !member.sessionId) {
      const lost = this.lostCodex.has(member.id) && this.lostCodex.get(member.id) === member.sessionGeneration;
      const unseen = !!member.paneId && this.geminiCleared.get(member.id) !== member.paneId;
      if (lost || (unseen && this.geminiGoneMayHaveConversed(member, opts))) throw new CoreError("session_unknown", "The previous Antigravity CLI terminal is gone and its native session id is unknown; explicitly start a fresh session with context handoff");
    }
    const launch = providerLaunch(member, opts, this.options);
    const env = childEnv();
    for (const key of Object.keys(env)) if (/^(HC_|HERDR_)/.test(key)) delete env[key];
    // The core itself uses isolated XDG directories; its provider programs
    // retain the user's normal configuration/state roots.
    env.XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    env.XDG_STATE_HOME = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
    if (this.options.claudeHome) env.CLAUDE_CONFIG_DIR = this.options.claudeHome;
    if (this.options.codexHome) env.CODEX_HOME = this.options.codexHome;
    Object.assign(env, launch.env);
    // Antigravity CLI 는 SSH_CLIENT·SSH_TTY·SSH_CONNECTION 이 있으면 원격으로 보고 로그인 토큰을 키체인이 아닌 파일에서 읽고 쓴다.
    // 서버를 SSH 세션에서 띄웠어도 팀장이 폰 로그인(키체인, cli-login.ts)과 같은 계정을 쓰게 뺀다. SSH_AUTH_SOCK(git 의 ssh 열쇠)은 둔다.
    if (providerFor(member) === "gemini") for (const key of GEMINI_REMOTE_ENV) delete env[key];
    const nonce = providerFor(member) === "codex" ? crypto.randomUUID().replaceAll("-", "") : null;
    // 0.2.12: Claude 는 몇 개씩만 띄운다(launchConcurrency). 자리는 첫 상태 보고가 오거나 launchSettleMs 가 지나면 놓는다.
    const slot = providerFor(member) === "claude" ? await this.launchSlot() : null;
    let terminal: CoreTerminal;
    try { terminal = await this.call<CoreTerminal>("terminal.run", {
      argv: launch.argv, cwd: member.cwd, env, name: this.name(member), size: { ...CORE_SIZE },
      // launch.labels(띄우기마다의 라벨)를 먼저 펴서, 소유권·세대 라벨을 덮지 못하게 한다.
      labels: { ...(launch.labels ?? {}), ...this.labels(member), "iamceo.startedAt": new Date().toISOString(), ...(member.sessionGeneration !== undefined ? { "iamceo.generation": String(member.sessionGeneration) } : {}), ...(opts.operationId ? { "iamceo.operation": opts.operationId } : {}), ...(nonce ? { "iamceo.binding": nonce } : {}), ...(launch.sessionId && this.pinsSession(providerFor(member)) ? { "iamceo.session": launch.sessionId } : {}) },
      no_parent: true, outlive_parent: true, no_notify: true, keep: false, rm: false, wait: false,
    }, this.sendTimeoutMs);
      if (!terminal?.address || !terminal.labels || !Array.isArray(terminal.argv) || terminal.cwd !== member.cwd || !this.owns(terminal, member) || (terminal.turn !== undefined && (!Number.isSafeInteger(terminal.turn) || terminal.turn < 0))) throw new CoreError("protocol", "Invalid terminal.run identity; creation may have occurred", true);
    } catch (error) { slot?.(); if (!(error instanceof CoreError) || error.uncertain) this.unknownStarts.add(member.id); throw startRefusal(error, launch.argv[0]!, member); }
    // A timed-out run may have spawned a holder. A later start first searches
    // the stable member labels/name, rather than replaying terminal.run.
    let track: Track;
    try { track = await this.bind(member, terminal, launch.sessionId); }
    catch (error) { slot?.(); throw error; }
    if (slot) void this.releaseWhenReported(member.id, terminal.address, slot);
    // Antigravity CLI: 없는 id 로 이어 열면 agy 가 새 대화를 연다. 붙는 사이에 그 새 id 를 이미 알아냈으면(discoverGeminiSession) 그것을 돌려준다.
    return { sessionId: providerFor(member) === "gemini" ? track.sessionId ?? launch.sessionId : launch.sessionId, paneId: terminal.address };
  }
  /**
   * 띄울 때의 세션 id 를 터미널 라벨(iamceo.session)에 박아 두는가. 라벨은 뒤에 바꿀 수 없다.
   * Antigravity CLI 는 박지 않는다: 없는 id 로 이어 열면 경고만 찍고 새 대화(새 id)를 열어, 라벨의 id 가 그 터미널의 대화가 아니게 된다.
   * 그러면 서버를 다시 켠 뒤 다시 붙기가 '세션이 바뀜'으로 거절된다. agy 의 대화 id 는 상태줄 기록(없으면 훅 기록)으로 안다(discoverGeminiSession).
   */
  private pinsSession(provider: CoreProvider): boolean {
    switch (provider) {
      case "claude": case "codex": return true;
      case "gemini": return false;
      default: { const unlisted: never = provider; void unlisted; return true; }
    }
  }
  /** 이 CLI 의 실행 파일 설정값(터미널 소유권 확인에 쓴다). 설정하지 않았으면 undefined 이고 실행 파일 이름으로만 견준다. */
  private configuredBin(provider: CoreProvider): string | undefined {
    switch (provider) {
      case "claude": return this.options.claudeBin;
      case "codex": return this.options.codexBin;
      case "gemini": return this.options.geminiBin;
      default: { const unlisted: never = provider; void unlisted; return undefined; }
    }
  }
  /** 0.2.12: 막 띄운 Claude 의 자리 하나. 놓는 함수를 돌려준다(두 번 불러도 한 번만 놓는다). */
  private async launchSlot(): Promise<() => void> {
    const limit = Math.max(1, this.deps.launchConcurrency ?? CLAUDE_LAUNCH_CONCURRENCY);
    const until = Date.now() + (this.deps.launchSlotWaitMs ?? CLAUDE_LAUNCH_SLOT_WAIT_MS);
    while (this.launching >= limit && !this.closed) {
      const left = until - Date.now();
      // 오래 기다렸다: 자리 없이 띄운다(시작을 막지 않는다).
      if (left <= 0) break;
      await new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => { const at = this.launchWaiters.indexOf(wake); if (at >= 0) this.launchWaiters.splice(at, 1); resolve(); }, left);
        this.launchWaiters.push(wake);
      });
    }
    this.launching++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.launching--;
      this.launchWaiters.shift()?.();
    };
  }
  /** 0.2.12: 그 터미널이 상태를 처음 보고하거나(또는 사라지거나) launchSettleMs 가 지나면 자리를 놓는다. */
  private async releaseWhenReported(memberId: string, address: string, release: () => void): Promise<void> {
    const end = Date.now() + (this.deps.launchSettleMs ?? CLAUDE_LAUNCH_SETTLE_MS);
    try {
      while (Date.now() < end && !this.closed) {
        const track = this.tracks.get(memberId);
        if (!track || track.terminal.address !== address || track.terminal.state !== "live" || track.terminal.status?.state) return;
        await Bun.sleep(Math.min(100, this.pollMs));
      }
    } finally { release(); }
  }
  /** The orchestrator verified that no owned terminal appeared; a later start may create one again. */
  forgetUnknownStart(memberId: string): void { this.unknownStarts.delete(memberId); }
  async reattachOwned(member: RunnerMember): Promise<RunnerReattachResult> {
    // Re-observing an attached terminal only reads. Holding the input lock for it made the periodic supervisor
    // pass collide with deliveries, sleep and manual control ("busy"). Lock only when a terminal must be bound.
    const attached = this.tracks.get(member.id);
    if (attached && attached.member.sessionGeneration === member.sessionGeneration) {
      const result = await this.reattachWith(member, attached);
      if (result.outcome === "rejoined" || result.code !== "rebind_required") return result;
    }
    return this.reattachWith(member, null);
  }
  /** observed: re-observe that track without the lock; rebind_required means another terminal must be bound under it. */
  private async reattachWith(member: RunnerMember, observed: Track | null): Promise<RunnerReattachResult> {
    let release: (() => void) | null = null;
    try {
      if (!observed) release = this.reserve(member.id);
      const hello = await this.call<CoreHello>("hello", { generation: 1 });
      if (hello.generation !== 1) return { outcome: "conflict", code: "unsupported_generation" };
      this.methods = new Set(hello.methods);
      // 지금 붙어 있는 터미널 그대로라는 답은 이 팀장·이 세션을 내건 터미널만 받아도 같다. 다른 답이면 아래에서 전체 목록으로 정한다.
      const claims = observed && member.paneId === observed.terminal.address ? await this.liveClaims(member) : null;
      if (claims) {
        const joined = await this.reattachFrom(member, claims, observed);
        if (joined.outcome === "rejoined") return joined;
      }
      const snapshot = await this.call<{ terminals: CoreTerminal[] }>("terminal.list");
      const result = await this.reattachFrom(member, snapshot.terminals.filter((terminal) => terminal.state === "live"), observed);
      // A mutation ran while we looked without the lock: do not judge absence or conflict from that snapshot.
      if (observed && result.outcome !== "rejoined" && (this.sending.has(member.id) || this.tracks.get(member.id) !== observed)) return { outcome: "unknown", code: "mutation_in_progress" };
      return result;
    } catch (error) {
      // Sleep or start replaced the terminal while we looked without the lock; the observation is stale.
      if (observed && !this.closed && this.tracks.get(member.id) !== observed) return { outcome: "unknown", code: "mutation_in_progress" };
      return { outcome: error instanceof CoreError && error.kind === "conflict" ? "conflict" : "unknown", code: error instanceof CoreError ? error.kind : "error", detail: error instanceof Error ? error.message : String(error) };
    }
    finally { release?.(); }
  }
  /**
   * 이 팀장이나 이 세션의 라벨을 단 살아 있는 터미널만. 감독이 팀장마다 5초에 한 번 보는데, 전체 목록은 터미널이 31개면 한 번에 130KB 라
   * 쉬는 때 서버 CPU 의 큰 몫이었다(12-24 실측). 엔진이 라벨로 거르는 것을 거절하면 null(전체 목록을 쓴다).
   */
  private async liveClaims(member: RunnerMember): Promise<CoreTerminal[] | null> {
    const live = new Map<string, CoreTerminal>();
    try {
      for (const labels of [{ "iamceo.member": member.id }, ...(member.sessionId ? [{ "iamceo.session": member.sessionId }] : [])]) {
        for (const terminal of (await this.call<{ terminals: CoreTerminal[] }>("terminal.list", { labels })).terminals) if (terminal.state === "live") live.set(terminal.address, terminal);
      }
    } catch (error) {
      if (error instanceof CoreError && error.deliveryEffect === "rejected") return null;
      throw error;
    }
    return [...live.values()];
  }
  private async reattachFrom(member: RunnerMember, live: CoreTerminal[], observed: Track | null = null): Promise<RunnerReattachResult> {
    const matches = live.filter((terminal) => terminal.labels?.["iamceo.member"] === member.id && terminal.labels?.["iamceo.project"] === member.projectId);
    if (live.some(terminal => (terminal.address === member.paneId || terminal.labels?.["iamceo.member"] === member.id) && !this.owns(terminal, member))) return { outcome: "conflict", code: "ownership_changed", detail: "A recorded terminal or member label has conflicting ownership" };
    if (member.sessionId && live.some((terminal) => terminal.labels?.["iamceo.session"] === member.sessionId && !this.owns(terminal, member))) return { outcome: "conflict", code: "session_owned", detail: "CLI session is already owned by another live terminal" };
    if (!matches.length) return { outcome: "not_found", code: "no_owned_terminal" };
    if (matches.length !== 1) return { outcome: "conflict", code: "multiple_terminals", detail: "Multiple live terminals claim this member" };
    const terminal = matches[0];
    if (!this.owns(terminal, member) || !isProviderArgv(terminal.argv, providerFor(member), this.configuredBin(providerFor(member))) || terminal.cwd !== member.cwd ||
      (member.sessionId && terminal.labels["iamceo.session"] && terminal.labels["iamceo.session"] !== member.sessionId)) return { outcome: "conflict", code: "ownership_changed", detail: "Core terminal ownership, provider, cwd or generation changed" };
    const current = this.tracks.get(member.id);
    const sessionId = terminal.labels["iamceo.session"] || member.sessionId || (current?.terminal.address === terminal.address ? current.sessionId : null);
    const same = !!current && current.terminal.address === terminal.address && current.member.sessionGeneration === member.sessionGeneration;
    // A lock-free re-observation never binds: back off if the track changed, retry under the lock if another terminal is live.
    if (observed && current !== observed) return { outcome: "unknown", code: "mutation_in_progress" };
    if (observed && !same) return { outcome: "unknown", code: "rebind_required" };
    const track = same ? current! : await this.bind(member, terminal, sessionId);
    if (track === current) await this.refresh(track);
    if (observed && this.tracks.get(member.id) !== track) return { outcome: "unknown", code: "mutation_in_progress" };
    this.unknownStarts.delete(member.id);
    return { outcome: "rejoined", started: { sessionId: track.sessionId, paneId: terminal.address, rejoined: true, identity: this.identity(track) } };
  }
  private async observe(track: Track, terminal: CoreTerminal, initial = false): Promise<void> {
    this.validateTrack(track);
    const previous = track.terminal;
    if (terminal.turn !== undefined && (!Number.isSafeInteger(terminal.turn) || terminal.turn < 0)) throw new CoreError("protocol", "Invalid core turn counter");
    if (terminal.address !== previous.address || (previous.pid && terminal.pid && previous.pid !== terminal.pid)) throw new CoreError("conflict", "Core terminal process identity changed");
    if ((terminal.turn ?? 0) < (previous.turn ?? 0)) throw new CoreError("stale", "Discarded older core turn");
    track.terminal = terminal; track.lost = false;
    if (terminal.state !== "live" || terminal.status) track.silentSince = null; else track.silentSince ??= this.pollNow();
    track.observedAt = new Date().toISOString();
    const reported = terminal.status?.state;
    let status: "working" | "idle" | "blocked" | "gone" = terminal.state !== "live" ? "gone" : reported === "working" ? "working" : ["idle", "done", "error"].includes(reported || "") ? "idle" : "blocked";
    if (!initial && (terminal.turn !== previous.turn || reported !== previous.status?.state)) this.bump(track);
    if (status === "gone" && providerFor(track.member) === "codex" && !track.sessionId) this.lostCodex.set(track.member.id, track.member.sessionGeneration);
    if (status === "gone" && providerFor(track.member) === "gemini" && !track.sessionId && (geminiMayHaveConversed(previous, track.pending || track.uncertain || track.dispatches.length > 0) || (terminal.turn ?? 0) > 0)) this.lostCodex.set(track.member.id, track.member.sessionGeneration);
    // 엔진이 그 터미널을 모른다고만 답한 경우(not_found)는 새 관측이 아니다(마지막으로 본 옛 모습이다): '대화 없음'으로 적어 두지 않는다. 다시 띄울 때 디스크의 근거로 가린다.
    else if (status === "gone" && providerFor(track.member) === "gemini" && !track.sessionId && terminal.reason !== "not_found") this.geminiCleared.set(track.member.id, terminal.address);
    // Pump input has its own mandatory composer read. Diagnostic screen reads must
    // not consume that attempt's deadline or hide its pre-write timeout boundary.
    // 0.5.0: Codex 는 오류의 까닭을 화면에만 적는다. 읽지 않으면 거절된 모델·한도를 '까닭 모를 오류'로 본다(넣자마자 거절된 턴은 넣기 작업 안에서 보인다).
    const unexplained = reported === "error" && !terminal.status?.msg && providerFor(track.member) === "codex" && (initial || (terminal.turn ?? 0) > track.endedTurn);
    const screen = terminal.state === "live" && (!this.operation.getStore() || status === "blocked" || unexplained) ? await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 }).then(r => r.text, () => null) : null;
    this.workSegment?.("observe");
    this.validateTrack(track);
    // 0.2.7: 서브에이전트 수. 붙는 순간의 첫 관측에서는 내지 않는다(아직 pane 사건 전이라 총괄이 이 터미널을 모른다). 다음 관측이 낸다.
    if (!initial) this.observeSubagents(track, terminal);
    // 11-16: Codex 가 남긴 백그라운드 터미널로 core 가 working 을 알려도, 화면과 Codex 자기 기록이 그 턴의 끝을 보이면 끝난 턴이다.
    const background = this.codexBackground(track, terminal, screen, initial);
    this.observeCodexIdleBackground(track, terminal, screen);
    // 11-16: Claude 가 뒤 작업을 남기고(또는 로그인 오류로) 턴을 끝냈는데 core 가 working 을 알린다. 화면과 Claude 자기 기록(또는 훅)이 함께 그 끝을 보이면 끝난 턴이다.
    const claude = background ? null : this.claudeQuiet(track, terminal, screen, initial);
    // A CLI that has run turns, cleared its status report and shows its normal composer has finished its turn.
    // Real 2026-11-09/10 runs: after a turn ended with an API error the report vanished; the CLI reports again only
    // after input and IAMCEO typed only after a report, so the member was dead until slept by hand.
    // A CLI that never reported (turn 0) and any screen without the composer (dialog, setup) stay blocked.
    // A turn whose end was not seen (counter moved, no report) is ended only after the gap has lasted a moment.
    const silent = track.silentSince !== null && terminal.reported !== false && (terminal.turn ?? 0) > 0 && screen !== null &&
      composerDraft(providerFor(track.member), screen) !== null;
    track.lost = silent && ((terminal.turn ?? 0) <= track.endedTurn || this.pollNow() - track.silentSince! >= SILENT_SETTLE_MS);
    const state = track.lost || background || claude ? "done" : reported;
    // 로그인 밖의 API 오류로 끝난 턴은 core 의 error 보고처럼 쉬는 CLI 다(관측 상태 error, stateOf).
    if (track.lost || background || claude?.kind === "background" || claude?.kind === "error") status = "idle";
    // 로그인(계정) 오류로 끝난 턴: 다시 로그인해 다음 턴이 돌 때까지 막힘으로 보이고 전달은 보류한다.
    if (claude?.kind === "login") status = "blocked";
    // 사용 한도 메뉴·오류 줄의 화면 문구는 Claude·Codex 의 것이다. Antigravity CLI 는 턴의 오류 글로 한도를 알고(OSC 의 error 보고), 그 뒤에 뜨는
    // 한도 메뉴(gemini-limit-screen.ts)는 세션을 끝내거나 글을 넣어야 할 때 닫는다(closeLimitMenu). 여기서는 메뉴로 막힘을 알리지 않는다.
    // API 재시도 화면은 CLI 마다 판독기가 따로다(retryScreen): agy 는 1.5.14 실측의 진행 줄 'Model unavailable (attempt N/9), retrying in Ns...' 다.
    const wording = screenWordingKnown(providerFor(track.member));
    const usage = wording && screen !== null && state !== "working" ? usageLimitMenu(screen) : null;
    const retry = state === "working" && (screen === null ? track.setupError?.code === "network_retry" : retryScreen(providerFor(track.member), screen));
    // Codex 는 오류로 끝났다고만 알리고 까닭은 화면에 적는다.
    const codexError = (msg: string | undefined | null) => msg || (providerFor(track.member) === "codex" && screen !== null ? codexErrorLine(screen) : null);
    if (initial && state === "error" && !track.compact) {
      // Antigravity CLI 의 보고 글은 base64 일 수 있다(1.5.14 원시 보고). 풀어서 쓴다. 붙기 전의 훅 기록은 보지 않는다(이 터미널의 턴인지 모른다).
      track.lastError = usage?.raw ?? (providerFor(track.member) === "gemini" ? geminiTurnErrorText({ oscMsg: terminal.status?.msg }) : codexError(terminal.status?.msg) || "CLI reported an error");
      const errorText = track.lastError, worked = !usage && modelRefused(errorText) ? { worked: await this.turnWorked(track, screen, 0) } : {};
      this.validateTrack(track);
      this.event(track, { type: "turn_end", memberId: track.member.id, finalText: "", isError: true, errorText, ...worked });
    }
    // A compact OSC turn belongs exclusively to its control operation.
    if (track.compact && !["failed", "succeeded"].includes(track.compact.phase)) { await this.checkCompact(track); track.endedTurn = Math.max(track.endedTurn, terminal.turn ?? 0); }
    else if (background && !background.reported) await this.endCodexBackgroundTurn(track, terminal, background, initial);
    else if (claude && !claude.reported) await this.endClaudeQuietTurn(track, terminal, claude, initial);
    else if (!initial && !claude && ["idle", "done", "error"].includes(state || "") && (terminal.turn ?? 0) > track.endedTurn && state !== "error" && !usage && !track.lost && this.claudeIdleCompaction(track, terminal)) {
      // 11-16: 실행 기록 없이 CLI 가 쉬는 동안 스스로 압축한 것(Compacted while idle)은 턴 끝이 아니다. 끝을 알리지 않고 문맥은 압축 뒤 값으로 둔다.
    }
    else if (!initial && !claude && ["idle", "done", "error"].includes(state || "") && (terminal.turn ?? 0) > track.endedTurn) {
      track.completing = true;
      try { if (!this.manualLease(track.member.id)) await this.reportContext(track); } finally { track.completing = false; }
      // Antigravity CLI: 이 턴의 Stop 훅 기록. 오류로 끝난 턴의 까닭(오류 글 발췌)이 여기 있다: 장애·사용 한도·그 밖을 가르는 근거다(server/gemini-errors.ts).
      const gemini = providerFor(track.member) === "gemini";
      const stop = gemini ? await this.geminiTurnStop(track, state === "error") : null;
      // 0.3.1(C3): 비서의 턴 끝 글. 오류·사용 한도·보고가 사라져 끝으로 읽은 턴은 읽지 않는다(서버도 그 글을 쓰지 않는다).
      const finalText = state !== "error" && !usage && !track.lost && stop?.reason !== "ERROR" ? await this.secretaryTurnFinal(track, stop) : (track.secretaryStopSent = false, "");
      const reported = state !== "error" ? null : gemini ? geminiTurnErrorText({ oscMsg: terminal.status?.msg, stopError: stop?.error ?? null }) : codexError(terminal.status?.msg) || "CLI reported an error";
      const geminiFailed = gemini && state !== "error" && !usage && stop?.reason === "ERROR" ? geminiTurnErrorText({ stopError: stop.error ?? null }) : null;
      const worked = !usage && modelRefused(reported ?? geminiFailed) ? { worked: await this.turnWorked(track, screen) } : {};
      this.validateTrack(track);
      track.endedTurn = terminal.turn ?? track.endedTurn;
      track.pending = false;
      // 1.5.14 실측(agy-real net2): 재시도를 다 쓰고 끝난 턴은 OSC error(msg 'There was a network issue connecting to the server, please try again.',
      // 상태줄 agent_state 는 idle)와 Stop ERROR(error 글)다. 정상 끝은 done(msg 는 답 첫 줄), Esc 중단·승인 거절은 done 없이 idle 이고 Stop 이 없다:
      // 그런 턴은 아래에서 오류가 아니다(Stop 이 없으면 geminiFailed 는 null). done·idle 로 알렸어도 그 턴의 Stop 이 ERROR 면 오류로 끝난 턴으로 본다
      // (이어가기 판단이 OSC 보고 모양에 매이지 않게. 대화형에서 그런 턴은 아직 못 봤다).
      clearGeminiTurn(track.geminiTurn);
      // An idle report never clears an unresolved external write fence.
      // A turn read as over only because its report vanished mostly ended in an API error, so it is no proof of a
      // working connection (inferred). When the CLI's own error line sits above the composer, end it as that error.
      const failed = track.lost && !usage && wording ? screenTurnError(screen!) : geminiFailed;
      track.lastError = usage?.raw ?? reported ?? failed;
      this.event(track, { type: "turn_end", memberId: track.member.id, finalText: failed ? "" : finalText, isError: state === "error" || !!usage || !!failed, ...(state === "error" || usage || failed ? { errorText: track.lastError! } : {}), ...worked, ...(track.lost ? { inferred: true } : {}) });
    }
    if (status === "gone") track.pending = false;
    if (screen !== null && ["idle", "done", "error"].includes(state ?? "") && !usage) {
      const draft = composerDraft(providerFor(track.member), screen);
      // D2-7: 입력칸을 못 알아보던 CLI 가 빈 입력칸을 그렸으면, 글이 남아 있던 칸이 비었을 때처럼 미뤄 둔 전달을 다시 밀게 한다.
      const unseen = track.composerSeen === false;
      // 한도 메뉴는 넣는 쪽(send)이 닫는다. 입력칸을 못 본 것으로 치면 글이 거기까지 가지 못한다.
      track.composerSeen = draft !== null || !!limitMenu(providerFor(track.member), screen);
      if (draft === "" && (track.composerEmpty === false || unseen || track.closeRefused)) {
        track.composerEmpty = true; track.closeRefused = undefined;
        this.event(track, { type: "input_ready", memberId: track.member.id });
      }
    }
    const setup = screen !== null && !usage && status === "blocked" ? folderTrust(providerFor(track.member), screen, track.member) : null;
    // 0.2.13: Claude 가 다른 계정으로 시작한 세션을 다시 열며 묻는 창. IAMCEO 는 늘 같은 대화로 이어 가므로 스스로 답한다(answerAccountSwitch).
    // 답하는 동안은 막힘(상태 모름)으로 알리지 않는다. 답하지 못하면(대표가 터미널을 잡았다, 세 번 실패) 예전처럼 알린다.
    if (screen !== null && !usage && !setup && status === "blocked" && providerFor(track.member) === "claude" && claudeAccountSwitch(screen) && this.startAccountSwitch(track)) return;
    // Antigravity CLI 가 로그인·첫 설정(약관·데이터 수집 동의)에서 막혀 있다고 알렸다. 사람만 끝낼 수 있다: 키를 보내지 않고 알리기만 한다.
    const geminiSetup = providerFor(track.member) === "gemini" && terminal.state === "live" && geminiSetupBlocked(terminal.status);
    // Antigravity CLI 의 폴더 신뢰 창(1.5.14 실측: OSC 는 도구 승인과 같은 blocked·permission, msg 'Trust this folder?'). IAMCEO 는 trustedWorkspaces 로
    // 이 창을 피하지만 뜨면 대표가 볼 창이다: 도구 승인으로 세지 않고(blockedReason setup), 키를 보내지 않고(멈춤 Esc 도 interrupt 가 거절한다) 알리기만 한다.
    const geminiTrust = providerFor(track.member) === "gemini" && terminal.state === "live" && status === "blocked" && !geminiSetup && geminiFolderTrust(terminal.status, screen);
    // Labels for the owner only; neither sends a key. A dialog that merely reads like folder trust is never answered.
    const unreported = status === "blocked" && !usage && !setup && !geminiTrust && !reported;
    const trustLike = unreported && screen !== null && trustDialogLike(screen, providerFor(track.member));
    const notReady = unreported && !trustLike && (terminal.turn ?? 0) === 0 && Date.now() - Date.parse(track.bindingSince) >= (this.deps.startNotReadyMs ?? 60_000);
    if (notReady) track.startLogin ??= this.deps.loginState?.(providerFor(track.member)) ?? "unknown";
    // 0.2.6 Y: 정해진 메모는 오류 표의 대표 문장(observation_<code>). 앱은 영어 화면에서 코드로 영어 문장을 고른다(폴더는 ': ' 뒤 그대로).
    track.setupError = usage ? { code: "usage_limit", note: usage.raw } : claude?.kind === "login" ? { code: "login_required", note: ERROR_CODES.observation_login_required.ko }
      : geminiSetup ? { code: GEMINI_SETUP_CODE, note: GEMINI_SETUP_NOTE }
      : geminiTrust ? { code: GEMINI_FOLDER_TRUST_CODE, note: `${ERROR_CODES.observation_gemini_folder_trust.ko}: ${track.member.cwd}` }
      : retry ? { code: "network_retry", note: ERROR_CODES.observation_network_retry.ko } : setup ? { code: "folder_trust", note: `${ERROR_CODES.observation_folder_trust.ko}: ${setup.path}` }
      : trustLike ? { code: "trust_dialog_unrecognized", note: `${ERROR_CODES.observation_trust_dialog_unrecognized.ko}: ${track.member.cwd}` }
      : notReady ? { code: "start_not_ready", note: ERROR_CODES[track.startLogin === "no" ? "observation_start_login" : "observation_start_not_ready"].ko } : null;
    if (usage) { status = "blocked"; track.pending = false; }
    const blockedReason = usage ? "usage_limit" : setup || claude?.kind === "login" || geminiSetup || geminiTrust ? "setup" : state === "blocked" ? BLOCKED_KINDS[terminal.status?.kind || ""] ?? "status_unknown" : status === "blocked" ? "status_unknown" : null;
    if (state === "error" || claude?.kind === "error") {
      if (track.statusTimer) clearTimeout(track.statusTimer);
      track.statusTimer = null; track.pendingStatus = null;
    }
    // 백그라운드 터미널 상태에 들고 날 때도 쉬는 중을 다시 알린다: 나올 때의 알림이 미뤄 둔 전달을 곧바로 다시 밀게 한다.
    const statusKey = JSON.stringify([status, blockedReason, setup?.prompt.fingerprint ?? null, usage?.fingerprint ?? null, retry, trustLike ? "trust_dialog_unrecognized" : notReady ? "start_not_ready" : null, ...(background ? ["codex_background"] : []), ...(claude ? [`claude_${claude.kind}`] : []), ...(geminiSetup ? [GEMINI_SETUP_CODE] : []), ...(geminiTrust ? [GEMINI_FOLDER_TRUST_CODE] : [])]);
    // While the end of a silent turn is being watched (SILENT_SETTLE_MS) nothing is blocked yet: publishing it sent the
    // owner an approval alert for a dialog that does not exist. The next observation decides.
    if (silent && !track.lost && !track.failure && blockedReason === "status_unknown") return;
    // A CLI launched a moment ago that has not reported yet is starting, not stopped at a dialog. Publishing it as
    // blocked showed 'blocked' in the roster for a few seconds and alerted the owner to an approval dialog on every wake
    // (real 2026-11-12: a member woken by hand was idle 6 s later, no dialog). A recognized dialog (folder trust, usage
    // limit) is published at once; a CLI still silent after startQuietMs is published as before.
    const starting = unreported && !trustLike && !notReady && (terminal.turn ?? 0) === 0 && Date.now() - Date.parse(track.bindingSince) < (this.deps.startQuietMs ?? 0);
    if (starting && !track.failure) return;
    if (statusKey !== track.statusKey || track.failure) {
      track.status = status;
      track.statusKey = statusKey;
      if (state === "error" && !usage) return; // Keep the error result from being overwritten by an earlier queued status.
      // Claude 자기 근거로 닫은 턴이 (로그인 밖의) API 오류로 끝났으면 core 의 error 보고와 같게 다룬다: 그 오류 결과를 쉬는 중으로 덮지 않는다.
      if (claude?.kind === "error" && !usage) return;
      this.publishStatus(track, { type: "status", memberId: track.member.id, status, blockedReason, ...(usage ? { usageLimit: usage } : {}), observation: { source: "core", observedAt: track.observedAt, freshness: "fresh", ownership: "verified", consecutiveFailures: 0, error: track.setupError }, ...(status === "gone" ? { exit: { reason: terminal.reason ?? null, exitCode: terminal.exit_code ?? null } } : {}) });
    }
  }
  /**
   * Antigravity CLI: 지금 끝난 턴의 Stop 훅 기록(readGeminiTurnStop). wait(오류로 끝난 턴)이면 아직 없을 때 1초까지 기다린다:
   * agy 는 턴 끝 훅을 쉬는 중 보고와 거의 함께 돌린다(훅이 도는 동안 에이전트가 기다린다). 훅을 넣지 않는 환경이면 곧바로 null.
   */
  private async geminiTurnStop(track: Track, wait: boolean): Promise<GeminiHookRecord | null> {
    if (!track.geminiTurn) return null;
    const read = () => readGeminiTurnStop(track.geminiTurn, this.geminiHookEvents, track.sessionId, wait);
    let stop = read();
    for (let waited = 0; wait && !stop && waited < 1000 && !this.closed && this.tracks.get(track.member.id) === track; waited += 100) {
      await Bun.sleep(100);
      stop = read();
    }
    return stop;
  }
  /**
   * 0.3.1(C3, 재실측 문제 1): 비서의 이 턴 끝 글(대표에게 하는 답). 턴 끝 사건(finalText)에 실어야 서버가 '턴 끝 글 = 답'으로 남기고 보고 보완 턴을 넣지 않는다
   * (예전에는 늘 빈 글이라 글로 답한 턴마다 '보고 보완' 둘째 턴이 5~8초 붙었다). 비서가 아니면 늘 빈 글이다: 0.3.0 처럼 총괄·팀장의 턴 끝 글은 싣지 않는다
   * (서버의 fallbackReport 가 그 글을 대표·총괄에게 옮기는 길은 이 실행기에서 닿은 적이 없다).
   * Gemini 는 agy 대화 기록(geminiTurnFinalText), Claude 는 자기 세션 기록(readClaudeTurnFinal), Codex 는 자기 기록(readCodexTurnFinal, task_complete 의
   * last_agent_message)에서 이 턴 봉투의 표지가 든 입력 뒤 마지막 모델 글을 읽는다. 0.4.0 전에는 Codex 를 읽지 않아, 지침대로 글로만 답한 Codex 비서의 답이
   * 대표에게 닿지 않고 '보고 보완' 둘째 턴이 턴마다 붙었다.
   * 턴 끝 보고가 기록보다 먼저 올 수 있어 덜 쓰였으면 wait 동안 다시 읽는다(Gemini 는 Stop NO_TOOL_CALL 을 본 턴만: Esc 로 멈춘 턴은 Stop 이 없고 글도 버려진다).
   * 끝내 못 읽으면 빈 글(예전처럼 서버가 보고 보완을 묻는다).
   */
  private async secretaryTurnFinal(track: Track, stop: GeminiHookRecord | null): Promise<string> {
    const stopped = !!track.secretaryStopSent;
    track.secretaryStopSent = false;
    if (track.member.kind !== "secretary" || !track.sessionId) return "";
    const provider = providerFor(track.member);
    const markers = this.turnMarkers(track);
    if (!markers.length) return "";
    const sessionId = track.sessionId;
    const read = (): { state: "done" | "pending" | "none"; text: string } => {
      if (provider === "gemini") return geminiTurnFinalText(this.providerHome(track.member), sessionId, markers);
      const path = this.logPath(track);
      if (!path) return { state: "pending", text: "" };
      return provider === "claude" ? readClaudeTurnFinal(path, markers) : readCodexTurnFinal(path, markers);
    };
    // Gemini: Stop NO_TOOL_CALL(정상 끝)을 봤거나 훅 기록이 없는 환경이면 기다린다. 서버가 멈춘 턴(꼬리 끊기)은 기다리지 않는다(그 끝 글은 버려진다, 대표 글이 기다린다).
    const wait = !stopped && (provider !== "gemini" || stop?.reason === "NO_TOOL_CALL" || !track.geminiTurn);
    const limit = this.deps.secretaryFinalWaitMs ?? SECRETARY_FINAL_WAIT_MS;
    let result = read();
    for (let waited = 0; wait && result.state === "pending" && waited < limit && !this.closed && this.tracks.get(track.member.id) === track; waited += 50) {
      await Bun.sleep(50);
      result = read();
    }
    return result.state === "done" ? result.text : "";
  }
  /** 0.5.0: 모델 거절로 끝난 이 턴이 그 전에 일을 시작했는가(turn-worked.ts). 기록이 화면보다 늦을 수 있어 잠깐 기다리고, 끝내 모르면 null. */
  private async turnWorked(track: Track, screen: string | null, waitMs = this.deps.secretaryFinalWaitMs ?? SECRETARY_FINAL_WAIT_MS): Promise<boolean | null> {
    const provider = providerFor(track.member), markers = this.turnMarkers(track);
    const read = (): boolean | null => {
      if (!track.sessionId || !markers.length) return null;
      if (provider === "gemini") return geminiTurnWorked(this.providerHome(track.member), track.sessionId, markers);
      const path = this.logPath(track);
      return path ? readTurnWorked(provider, path, markers) : null;
    };
    let worked = read();
    for (let waited = 0; worked === null && waited < waitMs && !this.closed && this.tracks.get(track.member.id) === track; waited += 50) {
      await Bun.sleep(50);
      worked = read();
    }
    return worked ?? (provider === "codex" && screen !== null ? codexScreenWorked(screen) : null);
  }
  /**
   * 0.3.1(C3): 지금 끝난 턴의 입력에 실린 전달 표지. 이 세대·이 터미널에 마지막으로 쓴 봉투(lastWrittenRun)의 묶음·전달 표지가 먼저이고,
   * Gemini 는 이 턴의 모델 호출 훅(PreInvocation, 아직 비우기 전의 pending)의 묶음 표지와 이 실행기가 마지막으로 넣은 묶음 표지도 더한다.
   */
  private turnMarkers(track: Track): string[] {
    const out = new Set<string>();
    const generation = track.member.sessionGeneration;
    try {
      const dispatch = generation === undefined ? null : this.deps.recoveryStore?.lastWrittenRun?.(track.member.id, generation)?.dispatch ?? null;
      if (dispatch && dispatch.memberId === track.member.id && dispatch.backend === "core" && dispatch.cli === providerFor(track.member) && dispatch.identity.terminalId === track.terminal.address) {
        out.add(dispatch.bundleMarker);
        for (const item of dispatch.markers) out.add(item.marker);
      }
    } catch { /* 저장소를 읽지 못했다: 아래 근거만 쓴다 */ }
    // 0.4.0: 넣은 글을 저장소가 '받아들임'으로 적기 전에 턴이 끝날 수 있다. 그때 저장소의 봉투는 앞 턴의 것이거나 없다. 그것으로 읽으면 이 턴의 답을 잃거나
    // 앞 턴의 답을 다시 읽으므로, 방금 넣은 묶음의 표지만 쓴다.
    if (providerFor(track.member) !== "gemini" && track.sentMarker && !out.has(track.sentMarker)) return [track.sentMarker];
    if (providerFor(track.member) === "gemini") {
      const pre = track.geminiTurn?.pending.findLast(record => record.event === "PreInvocation" && (!track.sessionId || !record.conversationId || record.conversationId === track.sessionId) && record.markers?.length);
      for (const marker of pre?.markers ?? []) if (marker.startsWith("#iamceo_b_")) out.add(marker);
      const sent = [...this.geminiSessionWatch.get(track)?.sent ?? []].at(-1);
      if (sent) out.add(sent);
    }
    out.delete("");
    return [...out];
  }
  /**
   * 0.2.13: 턴 도중·쉬는 동안에도 약 1분마다 대화 기록의 마지막 모델 호출 크기를 알린다(live: 화면의 % 만 고친다).
   * 예전에는 턴 끝에만 재서 몇 시간짜리 턴 동안·압축이나 다시 열기 뒤 다음 턴 끝까지 % 가 비거나 옛 값이었다.
   * 기록이 바뀌지 않았으면 다시 읽지 않는다. 압축 경계 뒤면 기록의 압축 뒤 크기다(transcript.ts). Claude 만(Codex·Gemini 는 턴 끝 측정 그대로).
   */
  private liveContext(track: Track): void {
    if (providerFor(track.member) !== "claude" || track.completing) return;
    const sessionId = track.sessionId || track.member.sessionId;
    if (!sessionId) return;
    const now = this.pollNow();
    const last = track.liveContext?.sessionId === sessionId ? track.liveContext : null;
    if (last && now - last.at < (this.deps.liveContextMs ?? 60_000)) return;
    const state = { at: now, sessionId, path: last?.path ?? null, mtimeMs: last?.mtimeMs ?? null };
    track.liveContext = state;
    try {
      state.path ??= findSessionFile(this.options.claudeHome ?? defaultClaudeHome(), track.member.cwd, sessionId);
      if (!state.path) return;
      const mtimeMs = statSync(state.path).mtimeMs;
      if (mtimeMs === state.mtimeMs) return;
      state.mtimeMs = mtimeMs;
      const tail = readTranscriptTail(state.path);
      if (!tail || tail.contextTokens === null) return;
      this.event(track, { type: "context_usage", memberId: track.member.id, sessionId, tokens: tail.contextTokens, shownPct: null, model: track.member.model ?? tail.model, exact: null, live: true });
    } catch { state.path = null; /* 기록을 못 읽으면 다음에 다시 찾는다 */ }
  }
  /** 턴 끝 실측 창·사용량. core 는 문맥 표시만 하고 자동 압축은 하지 않는다. */
  private async reportContext(track: Track): Promise<void> {
    const sessionId = track.sessionId || track.member.sessionId;
    if (!sessionId) return;
    const endedAt = Date.now();
    const turn = track.terminal.turn;
    if (providerFor(track.member) === "codex") {
      const path = this.logPath(track);
      const reading = path ? readCodexContextFile(this.providerHome(track.member), path, sessionId).reading : null;
      if (reading) this.event(track, { type: "context_usage", memberId: track.member.id, ...reading, model: reading.model ?? track.member.model });
      return;
    }
    // Antigravity CLI 는 Claude 의 기록·화면 막대로 읽지 않는다. agy 가 상태줄로 알려 준 값만 쓴다.
    if (providerFor(track.member) === "gemini") { await this.reportGeminiContext(track, sessionId, endedAt, turn); return; }
    let tokens: number | null = null;
    let model: string | null = null;
    let compacted = false;
    try {
      const path = findSessionFile(this.options.claudeHome ?? defaultClaudeHome(), track.member.cwd, sessionId);
      const tail = path ? readTranscriptTail(path) : null;
      tokens = tail?.contextTokens ?? null;
      model = tail?.model ?? null;
      compacted = !!tail?.compactedAfterUsage;
    } catch { /* unreadable transcript: the screen may still show the % */ }
    // 11-16: 마지막 응답 뒤에 CLI 가 스스로 압축했다. 상태줄·화면의 % 는 압축 전 크기일 수 있어 쓰지 않고(정확한 값으로 적지 않는다),
    // 기록의 압축 뒤 크기(postTokens)만 싣는다. 그것도 없으면 재지 않는다: 측정은 신선하지 않은 채 다음 턴 끝을 기다린다.
    if (compacted) {
      if (tokens !== null) this.event(track, { type: "context_usage", memberId: track.member.id, sessionId, tokens, shownPct: null, model: track.member.model ?? model, exact: null });
      return;
    }
    const screen = await this.call<{ text: string }>("terminal.read", { terminal: track.terminal.address, lines: 0 }, Math.min(this.rpcTimeoutMs, 1900)).then((r) => r.text, () => "");
    if (this.closed || this.tracks.get(track.member.id) !== track) return;
    const shownPct = screenContextPct(screen);
    const reading = await this.waitFor("context_file", () => (this.deps?.readContext ?? capturedContext)(this.options.contextHome, sessionId, { tokens, shownPct, model: track.member.model ?? model }, endedAt), this.deps?.contextTimeoutMs ?? 2000).catch((error): Awaited<ReturnType<typeof capturedContext>> => {
      this.operation?.getStore()?.signal.throwIfAborted();
      if (!(error instanceof CoreError) || error.kind !== "timeout") throw error;
      // Optional usage capture must not prevent an observed turn from ending.
      return { tokens, shownPct, model: track.member.model ?? model };
    });
    if (this.closed || this.tracks.get(track.member.id) !== track || (track.sessionId || track.member.sessionId) !== sessionId || track.terminal.turn !== turn) return;
    if (reading.tokens === null && reading.shownPct === null && !reading.exact) return;
    this.event(track, { type: "context_usage", memberId: track.member.id, sessionId, ...reading });
  }
  /**
   * Antigravity CLI 의 턴 끝 문맥 크기.
   * - 먼저 대화 기록(transcript.jsonl)의 마지막 모델 호출 크기(input_tokens + cache_read_tokens)와 상태줄이 알려 준 창 크기(context_window_size)다:
   *   토큰 수와 함께 정확한 값으로 싣는다(자동 압축의 근거가 된다). 실측(헤드리스): 압축 뒤 첫 호출의 크기가 35,797 → 12,984 로 준다.
   *   1.5.14 실측(agy-real logs/trust/statusline.jsonl): 상태줄의 total_input_tokens(used_percentage 의 분자)는 누적이 아니라 압축 뒤 첫 모델 호출에서
   *   줄었다(16,552 → 15,070). 그러나 압축이 끝난 직후(쉬는 중이 된 순간)의 상태줄은 아직 압축 전 값이라(16,552 그대로) 기록을 먼저 쓴다.
   * - 기록의 마지막 모델 호출 뒤에 압축(CHECKPOINT)이 있으면 재지 않는다: 압축 뒤 크기를 모르고 상태줄은 압축 전 값이다(다음 모델 호출이 있는 턴 끝에 잰다).
   * - 기록을 읽지 못하면 예전처럼 상태줄 기록의 context.usedPct·windowSize 다. 턴이 끝날 무렵의 기록(끝나기 2초 전 이후에 쓴 것)이면 창 크기와 함께
   *   정확한 % 로, 그보다 오래된 기록이면 % 만 싣는다(토큰 수는 싣지 않는다). 이 대화의 기록이 아니거나 % 가 없으면 재지 않는다.
   */
  private async reportGeminiContext(track: Track, sessionId: string, endedAt: number, turn: number | undefined): Promise<void> {
    const fresh = (record: GeminiStatusRecord | null) => !!record && Date.parse(record.at) >= endedAt - 2000;
    let record = this.geminiStatus(track);
    // agy 는 쉬는 중이 되면서 상태줄을 다시 그린다(300ms 에 한 번까지). 그 기록을 잠깐 기다린다. 오지 않으면 앞선 기록의 % 만 쓴다.
    const waitMs = Math.min(this.deps.contextTimeoutMs ?? 2000, 600);
    for (let waited = 0; !fresh(record) && waited < waitMs; waited += 100) {
      await Bun.sleep(100);
      if (this.closed || this.tracks.get(track.member.id) !== track) return;
      record = this.geminiStatus(track);
    }
    if (this.closed || this.tracks.get(track.member.id) !== track || (track.sessionId || track.member.sessionId) !== sessionId || track.terminal.turn !== turn) return;
    const prompt = geminiPromptTokens(this.providerHome(track.member), sessionId);
    // 마지막 모델 호출 뒤에 압축이 끝났다(압축 뒤 모델을 부르지 않고 끝난 턴: 장애·중단·한도, 또는 agy 가 턴 끝에 스스로 압축). 압축 뒤 크기는 아직 모르고,
    // 상태줄의 % 는 압축 뒤 첫 모델 호출 전까지 압축 전 값이라 정확한 값으로도 % 로도 싣지 않는다(Claude 의 compactedAfterUsage 와 같은 뜻: 재지 않는다).
    // 그래야 총괄의 '자동 압축 뒤 첫 측정'(geminiAutoOff)이 압축 뒤 실제 모델 호출이 있었던 측정으로만 정해진다.
    if (prompt && "compacted" in prompt) return;
    const known = record && record.conversationId === sessionId ? record : null;
    const size = known?.context.windowSize ?? null;
    if (prompt && known && validWindow(size) && prompt.tokens <= size!) {
      this.event(track, { type: "context_usage", memberId: track.member.id, sessionId, tokens: prompt.tokens, shownPct: null, model: track.member.model ?? known.model.id ?? prompt.model, exact: { window: size!, source: "statusline" } });
      return;
    }
    if (!record || record.conversationId !== sessionId || record.context.usedPct === null) return;
    const window = record.context.windowSize;
    const exact = fresh(record) && validWindow(window) ? { window, source: "statusline" as const, pct: record.context.usedPct } : null;
    this.event(track, { type: "context_usage", memberId: track.member.id, sessionId, tokens: null, shownPct: record.context.usedPct, model: track.member.model ?? record.model.id, exact });
  }
  /**
   * 이 터미널의 상태줄 명령이 쓴 기록(<contextHome>/context/gemini/<팀장>.json). 없거나, 깨졌거나, 다른 터미널의 기록이면 null.
   * 기록 파일은 팀장마다 하나라, 방금 끝낸 예전 터미널의 래퍼가 늦게 쓴 기록이 새 터미널을 띄운 뒤에 놓일 수 있다('새 세션으로' 는 끝내자마자 띄운다).
   * 그래서 띄울 때 정한 값으로 가른다: 기록의 launch 가 이 터미널의 라벨(track.launch)과 같아야 한다. 쓰인 시각(띄운 뒤)도 함께 본다.
   * 라벨이 없는 터미널은 launch 를 적지 않은 기록만, 쓰인 시각으로 가른다(그 터미널의 상태줄 명령은 값을 받지 않았다).
   */
  private geminiStatus(track: Track): GeminiStatusRecord | null {
    if (!this.options.contextHome) return null;
    const record = readGeminiStatus(this.options.contextHome, track.member.id);
    if (!record || record.launch !== track.launch) return null;
    const since = Date.parse(track.bindingSince);
    return Number.isFinite(since) && Date.parse(record.at) > since ? record : null;
  }
  /**
   * Antigravity CLI 의 대화 id 를 알아낸다. agy 는 새 대화의 id 를 스스로 정하고, 없는 id 로 이어 열면 경고만 찍고 새 대화를
   * 새 id 로 연다(터미널에서 대화를 새로 열어도 id 가 바뀐다). 근거는 둘이다:
   * - 상태줄 기록의 conversationId(이 터미널의 기록만, geminiStatus).
   * - 상태줄 기록이 id 를 주지 못하면 훅 기록(geminiHookConversation): 서버가 이 터미널에 넣은 전달 묶음의 표지가 든 PreInvocation 줄의 conversationId.
   *   상태줄 입력의 conversation_id 는 아직 실제 agy 로 보지 못했고(대화형 화면이 있어야 한다), 훅 입력의 conversationId 는 확인했다.
   * 찾은 id 가 지금 아는 id 와 다르면 그것이 이 터미널의 대화다: session 사건을 낸다(총괄이 팀장의 세션 id 를 바꾼다).
   * 띄우는 중(start 가 아직 돌아오지 않음)에는 내지 않는다: 그 결과에 실린 id 가 뒤늦게 적용되어 방금 알린 새 id 를 덮지 않게 한다(다음 관측이 낸다).
   */
  private discoverGeminiSession(track: Track): void {
    if (providerFor(track.member) !== "gemini" || this.starts.has(track.member.id)) return;
    const watch = this.geminiWatch(track);
    const record = this.geminiStatus(track);
    let id = record?.conversationId ?? null, seenAt = id ? Date.parse(record!.at) : null;
    if (!id) ({ conversationId: id, at: seenAt } = this.geminiHookConversation(track, watch));
    if (!id) return;
    if (seenAt !== null && Number.isFinite(seenAt)) watch.knownAt = Math.max(watch.knownAt, seenAt);
    if (id === track.sessionId) return;
    track.sessionId = id;
    this.event(track, { type: "session", memberId: track.member.id, sessionId: id });
  }
  /**
   * Antigravity CLI 터미널이 실제로 든 모드(이 터미널의 상태줄 기록의 cycleMode·sandbox)가 자리 잡으면 gemini_mode 사건을 낸다. 값이 바뀔 때만 낸다.
   * default(칸 없음)는 띄운 뒤 GEMINI_MODE_SETTLE_MS 가 지나 쓰인 기록일 때만 믿는다: agy 는 로그인·실험 플래그를 받은 뒤에야 auto 로 바뀐다
   * (1.5.14 헤드리스 로그: 시작 몇 초 뒤 `SetCycleMode called: auto`). 그 전의 기록은 아직 default 일 수 있다.
   * 1.5.14 실측(agy-real logs/m-<모드>/statusline.jsonl): agent_state 는 initializing·authenticating → idle → working·tool_use, cycle_mode 는 매번 묻기에서 칸이 없고
   * accept-edits·plan 은 처음부터, auto(--settings agentMode auto·플래그 없음·--dangerously-skip-permissions)는 띄운 뒤 2초쯤에 칸이 생긴다. shift+tab 으로
   * 모드를 바꾸면 상태줄을 다시 그린다(default → accept-edits → auto → plan → default). sandbox 는 auto 에서도 {enabled:false} 였다.
   */
  private observeGeminiMode(track: Track): void {
    if (providerFor(track.member) !== "gemini") return;
    const record = this.geminiStatus(track);
    if (!record || record.cycleMode === null) return;
    if (record.cycleMode === "default") {
      const since = Date.parse(track.bindingSince);
      if (!Number.isFinite(since) || Date.parse(record.at) - since < (this.deps.geminiModeSettleMs ?? GEMINI_MODE_SETTLE_MS)) return;
      if (["initializing", "authenticating", "starting"].includes(record.agentState ?? "")) return;
    }
    const last = this.geminiModes.get(track);
    if (last && last.cycleMode === record.cycleMode && last.sandbox === record.sandbox) return;
    this.geminiModes.set(track, { cycleMode: record.cycleMode, sandbox: record.sandbox });
    this.event(track, { type: "gemini_mode", memberId: track.member.id, cycleMode: record.cycleMode, sandbox: record.sandbox, initial: !last });
  }
  /**
   * 이 실행기가 띄우는 CLI 에 결재함 도구 승인 훅을 싣는가(운영 조립은 true). 총괄이 Gemini 를 다시 띄우기 전에 미리 해 보는 검사(providerLaunch)가
   * 같은 값으로 주입 폴더의 훅 설정을 써야, 아직 떠 있는 그 팀장 세션의 승인 부분이 빠지지 않는다.
   */
  get toolPermissionHooks(): boolean { return this.options.toolPermission === true; }
  /** 이 팀장의 지금 터미널이 든 모드(observeGeminiMode 가 자리 잡았다고 본 값). 모르면 null. 결재함 승인 카드의 판정이 쓴다. */
  geminiMode(memberId: string): { cycleMode: string; sandbox: boolean | null } | null {
    const track = this.tracks.get(memberId);
    return track ? this.geminiModes.get(track) ?? null : null;
  }
  private geminiWatch(track: Track): GeminiSessionWatch {
    let watch = this.geminiSessionWatch.get(track);
    // 붙을 때 이미 아는 id(이어 연 세션, 명부의 id)는 지금 시각의 근거로 친다: 그 전의 훅 줄로는 바꾸지 않는다.
    if (!watch) this.geminiSessionWatch.set(track, watch = { sent: new Set(), storeAsked: false, hook: null, knownAt: track.sessionId ? Date.now() : Number.NEGATIVE_INFINITY });
    return watch;
  }
  /**
   * Antigravity CLI(대화형, 1.5.14 실측 11-23 격리 서버): agy 는 MCP 서버를 프로세스의 첫 입력 때에야 띄운다(새 대화도, --conversation 으로 이어 연 대화도:
   * 입력 전에는 MCP 다리 프로세스가 없고, 첫 입력 시각에 뜬다). 그 첫 입력의 모델 호출에는 연결 도구 목록이 없어 IAMCEO 도구(post·ask·team_add …)를 쓰지 못한다.
   * 실측: 대화형 IAMCEO 대화 여섯 개 모두 첫 턴에 call_mcp_tool 이 없었고(팀장은 '보고 보완'을 한 번 더 받았다), auto 총괄은 일을 나누지 못한 채 열쇠 파일·소스를
   * 뒤지다 curl 로 서버를 직접 부르려 했다. 헤드리스(-p)는 MCP 를 기다린 뒤 부른다(BlockOnMcpInit). 대화형에는 그 설정이 없다.
   * 맨 `/mcp`(MCP 관리 창)는 모델을 부르지 않고 MCP 를 띄운다(실측: 그때 다리가 뜨고 창에 `✓ iamceo`, OSC 는 쉬는 중 그대로, 훅 없음). 그래서 첫 전달 앞에
   * `/mcp` 를 넣고, `✓ iamceo` 가 보이거나 시간이 다 되면 창이 닫힐 때까지 Esc 를 하나씩 누른다(창이 보일 때만 누른다: 빈 화면의 Esc 는 뜻을 모른다).
   * 창이 끝내 열리지 않고 입력칸에 IAMCEO 가 넣은 `/mcp` 가 남았으면 그 글만 지운다. 창을 닫지 못하면 넣지 않고 다음 시도가 다시 닫아 본다(두 번이면 그만둔다).
   * 값(격리 서버 실측): core 의 terminal.send 가 턴 시작을 기다려 `/mcp` 넣기에 약 5초가 걸리고(그동안 창이 보인다), Esc 한 번에 닫힌다. 터미널마다 첫 전달이 그만큼 늦다.
   * send 안에서만 부른다: 그동안 앱의 터미널 조작 임대는 잡히지 않는다(reserve 가 거절한다). 그 사이 서버가 다시 켜져 창이 남으면 쓰기 결과를 모르는 봉투가
   * 넣기를 막으므로, 다시 붙은 뒤의 복구 확인(inspectLocked)이 같은 규칙(closeGeminiMcpPanel)으로 창을 닫는다.
   */
  private async primeGeminiMcp(track: Track, terminal: CoreTerminal, current: string): Promise<{ ok: true; screen: string } | { ok: false; detail: string }> {
    const read = async (): Promise<string> => { this.validateTrack(track); return (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text; };
    const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    let screen = current;
    // 창을 닫을 키가 없으면 열지 않는다(오늘처럼 첫 턴은 연결 도구 없이 돈다).
    if (!this.methods.has("terminal.keys")) { track.geminiMcp = "done"; return { ok: true, screen }; }
    // 빈 입력칸일 때만 연다. 사람이 쓴 글·모르는 화면이면 아무것도 넣지 않는다(부르는 쪽의 입력칸 검사가 막고, 다음 전달이 다시 본다).
    if (!geminiMcpPanel(screen).open && geminiDraft(screen) !== "") return { ok: true, screen };
    if (!geminiMcpPanel(screen).open) {
      this.bump(track);
      await this.call("terminal.send", { terminal: terminal.address, text: GEMINI_MCP_COMMAND, if: "idle", force: false, wait: false }, this.sendTimeoutMs);
      const limit = this.deps.geminiMcpPrimeMs ?? GEMINI_MCP_PRIME_MS;
      const started = Date.now();
      let opened = false;
      for (;;) {
        await pause(200);
        screen = await read();
        // 0.3.0: 비서의 서버 이름은 iamceo_secretary 다(gemini-inject.ts geminiMcpServerName). 팀장·총괄은 예전처럼 `✓ iamceo` 를 기다린다.
        // 0.3.1(C9): 라이브 홈이 아닌 서버의 비서는 홈 해시가 붙은 이름이다(띄울 때와 같은 홈).
        const panel = geminiMcpPanel(screen, geminiMcpServerName(track.member.kind, this.options.contextHome));
        opened ||= panel.open;
        if (panel.ready) break;
        // 창이 열렸는데 서버가 붙지 않으면 시간까지 기다린다. 창이 열리지 않으면(모양이 다르거나 글이 입력칸에 남았다) 조금만 기다린다.
        if (Date.now() - started >= (opened ? limit : Math.min(limit, 3000))) break;
      }
      if (!opened && geminiDraft(screen) === GEMINI_MCP_COMMAND && this.methods.has("terminal.keys")) {
        this.bump(track);
        await this.call("terminal.keys", { terminal: terminal.address, keys: Array(GEMINI_MCP_COMMAND.length).fill("backspace") }, this.sendTimeoutMs);
        await pause(200);
        screen = await read();
      }
    }
    screen = (await this.closeGeminiMcpPanel(track, terminal, screen)).screen;
    if (geminiMcpPanel(screen).open) {
      const failures = (typeof track.geminiMcp === "number" ? track.geminiMcp : 0) + 1;
      // 두 번 닫지 못하면 그만둔다: 창이 남아 있으면 입력칸을 알아보지 못해(geminiDraft null) 넣지 않으니, 사람이 터미널에서 닫으면 이어진다.
      track.geminiMcp = failures >= 2 ? "done" : failures;
      return { ok: false, detail: "The Antigravity MCP manager opened before the first delivery did not close" };
    }
    track.geminiMcp = "done";
    return { ok: true, screen };
  }
  /**
   * Antigravity CLI 의 MCP 관리 창(geminiMcpPanel)이 보이는 동안만 Esc 를 하나씩 누른다(최대 셋, 누를 때마다 0.6초까지 다시 읽는다). 창이 아닌 화면에는 키를 보내지
   * 않는다(승인·신뢰 창·슬래시 메뉴는 창으로 읽지 않는다, gemini-screen.ts). 누를 때마다 입력 세대를 올린다. 마지막으로 읽은 화면과 누른 수를 돌려준다.
   */
  private async closeGeminiMcpPanel(track: Track, terminal: CoreTerminal, current: string): Promise<{ screen: string; presses: number }> {
    const read = async (): Promise<string> => { this.validateTrack(track); return (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text; };
    let screen = current, presses = 0;
    for (; presses < 3 && geminiMcpPanel(screen).open; presses++) {
      this.bump(track);
      await this.call("terminal.keys", { terminal: terminal.address, keys: ["esc"] }, this.sendTimeoutMs);
      for (let reads = 0; reads < 6; reads++) { await new Promise<void>(resolve => setTimeout(resolve, 100)); screen = await read(); if (!geminiMcpPanel(screen).open) break; }
    }
    return { screen, presses };
  }
  /** 서버가 이 터미널에 넣으려는 전달 묶음의 표지를 적어 둔다(넣기 직전에 부른다: 결과를 모르게 끝나도 글은 들어갔을 수 있다). 최근 32개까지. */
  private noteGeminiSent(track: Track, bundleMarker: string | undefined): void {
    if (providerFor(track.member) !== "gemini" || !bundleMarker) return;
    const { sent } = this.geminiWatch(track);
    sent.delete(bundleMarker); sent.add(bundleMarker);
    for (const oldest of sent) { if (sent.size <= 32) break; sent.delete(oldest); }
  }
  /**
   * 훅 기록에서 찾은 이 터미널의 대화 id(없으면 null). 이 터미널을 띄운 뒤의 줄 가운데, 서버가 이 터미널에 넣은 전달 묶음의 표지가 글자까지 같게 든
   * PreInvocation 줄만 본다(gemini-hooks.ts readGeminiHookConversation). 표지 없는 줄은 근거로 쓰지 않는다: 남의 대화·예전 터미널의 줄과 섞이지 않게.
   * 넣은 표지는 이 실행기가 넣으며 적어 둔 것(noteGeminiSent), 결과를 모르는 봉투(track.dispatches), 그리고 서버를 다시 켠 뒤에는 저장소의
   * 마지막 실행 봉투(한 번만 묻는다)에서 모은다. 모두 이 터미널·이 세대에 묶인 봉투만이다.
   * 이미 아는 id 가 있으면 그 근거보다 나중에 적힌 줄만 본다(watch.knownAt): 터미널 안에서 대화를 새로 연 뒤 상태줄이 잠깐 id 를 비워도,
   * 앞선 전달의 줄이 그 앞 대화의 id 로 되돌리지 않는다.
   */
  private geminiHookConversation(track: Track, watch: GeminiSessionWatch): { conversationId: string | null; at: number | null } {
    const none = { conversationId: null, at: null };
    if (!this.geminiHookEvents) return none;
    const generation = track.member.sessionGeneration;
    const here = (dispatch: DeliveryDispatch | null | undefined): dispatch is DeliveryDispatch => !!dispatch && dispatch.memberId === track.member.id && dispatch.cli === "gemini" && dispatch.backend === "core"
      && dispatch.identity.terminalId === track.terminal.address && dispatch.identity.sessionGeneration === generation;
    for (const dispatch of track.dispatches) if (here(dispatch)) this.noteGeminiSent(track, dispatch.bundleMarker);
    if (!watch.storeAsked && generation !== undefined) {
      try {
        const run = this.deps.recoveryStore?.lastWrittenRun?.(track.member.id, generation);
        if (here(run?.dispatch)) this.noteGeminiSent(track, run.dispatch.bundleMarker);
        watch.storeAsked = true;
      } catch { /* 저장소를 읽지 못했다. 다음 관측이 다시 묻는다 */ }
    }
    if (!watch.sent.size) return none;
    const since = Math.max(Date.parse(track.bindingSince), track.sessionId ? watch.knownAt : Number.NEGATIVE_INFINITY);
    const read = readGeminiHookConversation({ eventsDir: this.geminiHookEvents, memberId: track.member.id, since, bundleMarkers: watch.sent }, watch.hook);
    watch.hook = read.watch;
    return { conversationId: read.conversationId, at: read.at };
  }
  /**
   * 서버를 다시 켠 뒤: 대화 id 를 모르는 채 사라진 Antigravity CLI 터미널(명부에 칸 번호만 남았다)에 잃을 대화가 있었을 수 있는가.
   * 그 터미널을 이 서버가 지켜본 적이 없어 디스크에 남은 근거로만 가린다. agy 는 첫 글을 받을 때 대화를 만들고, 그때 상태가 바뀌어 상태줄을 다시 그리고
   * (기록의 conversationId 가 채워진다) 훅 줄을 남긴다. 대화가 없었다고 볼 수 있는 것은 두 경우뿐이다:
   * - 이 팀장의 마지막 상태줄 기록이 있고 그 대화 id 가 비었다(마지막으로 상태줄을 그린 agy 에 대화가 없었다). 그 기록 뒤에 덧붙은 훅 줄도 없어야 한다
   *   (상태줄이 멈춘 뒤에 대화가 돌았으면 훅 줄이 남는다).
   * - 상태줄 기록이 아예 없고(한 번도 그리지 못하고 끝났다) 훅 줄도 하나도 없다. 훅을 싣고 띄웠다는 것(주입 폴더의 hooks.json)이 확인될 때만이다:
   *   훅을 싣지 않았으면 줄이 없다는 것은 근거가 아니다.
   * 그 밖(기록에 대화 id 가 있다, 기록이 깨졌다, 훅 줄이 있다, 볼 수 없다, contextHome 이 없다)은 있었을 수 있다고 본다(막는 쪽이 안전하다).
   * 읽기만 한다.
   */
  private geminiGoneMayHaveConversed(member: RunnerMember, opts: StartOpts): boolean {
    const home = this.options.contextHome;
    if (!home) return true;
    try {
      // 서버 자신의 기록이 먼저다: 이 세대에 입력이 들어간 실행이 있으면 대화가 있었다(상태줄·훅 기록의 순서와 상관없다).
      // 저장소가 없거나 읽지 못하면 모르는 것이다(막는다).
      const store = this.deps.recoveryStore;
      if (member.sessionGeneration === undefined || !store?.lastWrittenRun) return true;
      if (store.lastWrittenRun(member.id, member.sessionGeneration)) return true;
      // 훅을 넣지 않는 환경(IAMCEO_HOOK_EVENTS=0)에서는 '훅 줄이 없다'가 근거가 아니다: 상태줄 기록의 id 가 비었다는 것만으로 풀지 않는다.
      if (!this.geminiHookEvents) return true;
      let recorded = true;
      try { lstatSync(geminiStatusPath(home, member.id)); }
      catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return true; recorded = false; }
      const hookLines = this.geminiHookEvents ? geminiHookLastWrite(this.geminiHookEvents, member.id) : null;
      if (hookLines === "unknown") return true;
      if (recorded) {
        const record = readGeminiStatus(home, member.id);
        if (!record || record.conversationId !== null) return true;
        return hookLines !== null && hookLines > Date.parse(record.at);
      }
      if (!this.geminiHookEvents || hookLines !== null) return true;
      // hooks.json 에는 도구 훅(PreToolUse)만 있을 수도 있다(기록 훅을 만들지 못했다). 기록 사건(PreInvocation)이 실렸을 때만 '줄이 없다'가 근거다.
      return !geminiHooksRecordTurns(join(geminiInjectDir(opts.systemPromptFile, member.id), ".agents", "hooks.json"));
    } catch { return true; }
  }
  /** 0.3.5: 관측에서 답을 받은 뒤 이어지는 동기 구간의 이름을 지연 감시에 알린다(LoopMonitor.segment). 넘기지 않으면 재지 않는다. */
  measureWork(segment: (name: string) => void): void { this.workSegment = segment; }
  private workSegment: ((name: string) => void) | null = null;
  private refresh(track: Track): Promise<CoreTerminal> {
    if (track.refresh) return track.refresh;
    const startedAt = this.pollNow();
    const pending = (async () => {
      try {
        const terminal = await this.call<CoreTerminal>("terminal.get", { terminal: track.terminal.address });
        this.workSegment?.("observe");
        this.validateTrack(track);
        if (!this.owns(terminal, track.member) || !isProviderArgv(terminal.argv, providerFor(track.member), this.configuredBin(providerFor(track.member))) || terminal.cwd !== track.member.cwd) throw new CoreError("conflict", "Core terminal ownership changed");
        if (!this.manualLease(track.member.id)) { this.discoverBinding(track); this.discoverGeminiSession(track); this.observeGeminiMode(track); }
        await this.observe(track, terminal);
        if (!this.manualLease(track.member.id)) this.liveContext(track);
        track.failures = 0; track.failure = null;
        // Lifted: tell the orchestrator to push the deliveries it had been holding back.
        if (!this.sending.has(track.member.id) && this.settleUncertain(track, undefined, true)) this.event(track, { type: "input_ready", memberId: track.member.id });
        return track.terminal;
      } catch (error) {
        const previousFailure = track.failure;
        track.failures++; track.failure = error instanceof CoreError ? error.kind : "error";
        if (!this.closed && this.tracks.get(track.member.id) === track && previousFailure !== track.failure && track.failure !== "not_found") this.publishStatus(track, { type: "status", memberId: track.member.id, status: track.status as "working" | "idle" | "blocked" | "gone" || "blocked",
          observation: { source: "core", observedAt: track.observedAt, freshness: "stale", ownership: track.failure === "conflict" ? "conflict" : "unknown", consecutiveFailures: track.failures, error: { code: track.failure, note: "Core terminal observation failed; retry read-only inspection" } } });
        throw error;
      }
    })().finally(() => {
      if (track.refresh === pending) track.refresh = null;
      // A slow read is local to this employee, even when it eventually succeeds.
      const completedAt = this.pollNow();
      const delayed = track.failures > 0 || completedAt - startedAt >= this.pollMs;
      track.pollDelay = delayed
        ? Math.min(Math.max(this.pollMs, 30_000), track.pollDelay * 2) : this.pollMs;
      track.nextPollAt = delayed ? completedAt + track.pollDelay : startedAt + this.pollMs;
    });
    track.refresh = pending;
    return pending;
  }
  /**
   * 0.2.7(D2-7): 쉬는 중을 알렸지만 마지막으로 본 화면에서 입력칸을 알아보지 못했다. 지금 넣으면 send 가 같은 화면 판독으로 거절하고
   * (input_busy, 'Cannot identify an empty CLI composer') 실패 실행 기록만 남는다. 입력칸이 보이면 input_ready 로 알린다.
   */
  composerUnidentified(memberId: string): boolean {
    const track = this.tracks.get(memberId);
    if (!track || track.composerSeen !== false || track.terminal.state !== "live") return false;
    return ["idle", "done", "error"].includes(this.stateOf(track, track.terminal) ?? "");
  }
  observationState(memberId: string): { observedAt: string; failures: number; failure: string | null; lastError: string | null; identity: RunnerTerminalIdentity; inputEpoch: number; setupError: Track["setupError"]; turn: number | null; state: string | null; composerEmpty: boolean | null } | null {
    const track = this.tracks.get(memberId);
    // composerEmpty: 마지막으로 본 입력칸이 비었는가(넣기 직전의 확인, 쉬는 CLI 화면 관측). 모르면 null.
    return track ? { observedAt: track.observedAt, failures: track.failures, failure: track.failure, lastError: track.lastError, identity: this.identity(track), inputEpoch: track.epoch, setupError: track.setupError, composerEmpty: track.composerEmpty,
      // A finished turn whose report vanished reads as done here too, exactly as send() judges it.
      turn: track.terminal.state === "live" ? track.terminal.turn ?? null : null, state: track.terminal.state === "live" ? this.stateOf(track, track.terminal) ?? null : null } : null;
  }
  private get pollMs(): number { return Math.max(1, this.deps.pollMs ?? 1000); }
  private pollNow(): number { return (this.deps.pollNow ?? Date.now)(); }
  private poll(): void {
    if (this.closed) return;
    const limit = Math.max(1, Math.floor(this.deps.pollConcurrency ?? 4));
    const active = new Set([...this.polling, ...[...this.tracks.values()].filter(track => track.refresh)]);
    const now = this.pollNow();
    const due = [...this.tracks.values()].filter(track => !track.refresh && !this.polling.has(track) && track.nextPollAt <= now)
      .sort((a, b) => a.nextPollAt - b.nextPollAt);
    for (const track of due) {
      if (active.size >= limit) break;
      active.add(track); this.polling.add(track);
      void this.refresh(track).catch(async error => {
        // A socket outage is not proof a holder died. Only not_found ends it.
        if (!this.closed && this.tracks.get(track.member.id) === track && error instanceof CoreError && error.kind === "not_found") {
          await this.observe(track, { ...track.terminal, state: "finished", reason: "not_found" });
        }
      }).catch(() => undefined).finally(() => {
        this.polling.delete(track);
        this.poll();
      });
    }
  }
  isBusy(memberId: string): boolean {
    const track = this.tracks.get(memberId);
    return !!track && (this.turnBusy(track) ||
      // 턴은 끝났어도 Codex 의 백그라운드 터미널이 남아 core 가 working 인 동안은 입력을 넣지 않는다(codexBackground).
      !!this.codexWatch.get(track)?.state);
  }
  /**
   * 턴은 끝났고 Codex 가 남긴 백그라운드 터미널 때문에만 바쁜 팀장(codexBackground)이면 그 터미널 수, 아니면 null.
   * 다른 까닭(입력 중·결과 모름·압축·정말 일하는 중)으로도 바쁘면 null 이다. 총괄이 잠재우기·보관·CLI 바꾸기 거절의 까닭과
   * 잠재울 후보를 가를 때 쓴다(바쁨 판정 자체는 isBusy 그대로).
   */
  backgroundTerminals(memberId: string): number | null {
    return this.codexLingering(memberId)?.terminals ?? null;
  }
  /** 0.2.7 배포 전 확인 검토: backgroundTerminals 와 같은 상태를 처음 본 때(벽시계 ms). 그 상태가 아니면 null. */
  backgroundSince(memberId: string): number | null {
    return this.codexLingering(memberId)?.since ?? null;
  }
  private codexLingering(memberId: string): CodexBackground | null {
    const track = this.tracks.get(memberId);
    const state = track ? this.codexWatch.get(track)?.state : null;
    return track && state && !this.turnBusy(track) ? state : null;
  }
  /** 이 팀장의 Claude 프로세스 번호. Claude 가 아니거나 모르면 null. */
  claudePid(memberId: string): number | null {
    const track = this.tracks.get(memberId);
    return track && providerFor(track.member) === "claude" ? track.terminal.pid ?? null : null;
  }
  /**
   * 11-16: 턴은 끝났고 Claude 가 띄운 뒤 작업 때문에만 core 가 working 인 팀장(claudeQuiet background)인가. 다른 까닭(입력 중·결과 모름·압축·
   * 정말 일하는 중)으로 바쁘면 false. 이 팀장은 입력을 받지만(isBusy false), 잠재우기·보관·CLI 바꾸기·설정 적용·압축은 그 작업을 죽이므로 하지 않는다.
   */
  claudeBackground(memberId: string): boolean {
    const track = this.tracks.get(memberId);
    return !!track && this.claudeLingers(track) && !this.turnBusy(track);
  }
  /**
   * 0.2.11: 쉬는 중(Codex 0.172 는 core 가 done 을 알린다)이고 화면에 Codex 의 백그라운드 터미널이 남은 팀장이면 그 수, 아니면 null
   * (observeCodexIdleBackground). 입력은 받지만(isBusy false) 잠재우기·보관·CLI 바꾸기·설정 적용은 그 프로그램을 죽이므로 하지 않는다.
   */
  codexIdleBackground(memberId: string): number | null {
    const track = this.tracks.get(memberId);
    return track && !this.turnBusy(track) ? this.codexIdleTerminals(track) : null;
  }
  /**
   * 0.2.7(D2-5): 이 팀장의 지금 세션 기록이 마지막으로 쓰인 때(파일 mtime, ISO). CLI 가 일하며 기록에 줄을 더하면 오른다.
   * 업무의 '마지막 진전'(실행 기록 lastProgressAt)을 앞당기는 데만 쓴다(턴 끝·입력 판정에는 쓰지 않는다). 상태 사건·건강 확인마다 불리므로
   * 이미 아는 경로만 본다: Claude 는 작업 폴더의 기록 경로, Codex 는 이미 찾아 둔 rollout. 폴더를 훑지 않는다. 모르면 null.
   */
  logWrittenAt(memberId: string): string | null {
    const track = this.tracks.get(memberId);
    if (!track?.sessionId) return null;
    let path: string | null = null;
    if (providerFor(track.member) === "gemini") {
      // Antigravity CLI 의 기록(SQLite)은 읽지 않는다. agy 가 상태가 바뀔 때마다 다시 쓰게 하는 상태줄 기록의 시각이 '일하고 있다'는 근거다.
      const record = this.geminiStatus(track);
      return record && record.conversationId === track.sessionId ? record.at : null;
    }
    if (providerFor(track.member) === "claude") path = findSessionFile(this.providerHome(track.member), track.member.cwd, track.sessionId);
    else if (track.logFile?.sessionId === track.sessionId) path = track.logFile.path;
    else {
      const matches = track.binding?.files.filter(file => file.matched && !file.invalid && file.meta?.sessionId === track.sessionId) ?? [];
      if (matches.length === 1) path = matches[0]!.path;
    }
    if (!path) return null;
    try {
      const stat = statSync(path);
      return stat.isFile() ? new Date(stat.mtimeMs).toISOString() : null;
    } catch { return null; }
  }
  /**
   * 0.4.0: 이 Claude 팀장의 서브에이전트 기록이 마지막으로 쓰인 때(ms). 폴더를 훑으므로 30분째 조용해 보이는 팀장을 대표에게 알리기 직전에만 부른다. 없거나 모르면 null.
   */
  subagentWrittenAt(memberId: string): number | null {
    const track = this.tracks.get(memberId);
    if (!track?.sessionId || providerFor(track.member) !== "claude") return null;
    return claudeSubagentWrittenAt(join(this.providerHome(track.member), "projects"), findSessionFile(this.providerHome(track.member), track.member.cwd, track.sessionId) ?? transcriptPath(track.member.cwd, track.sessionId, this.providerHome(track.member)), track.sessionId);
  }
  private turnBusy(track: Track): boolean {
    return track.pending || track.uncertain || track.restorePending || track.completing || track.status === "working" || !!track.compact && !["failed", "succeeded"].includes(track.compact.phase);
  }
  occupiesTurnSlot(memberId: string): boolean {
    const track = this.tracks.get(memberId);
    if (!track) return false;
    const compacting = !!track.compact && !["failed", "succeeded"].includes(track.compact.phase);
    // Real 2026-11-07 run: one needs_owner delivery left its track "uncertain" while the CLI sat idle, and that
    // phantom turn halved maxConcurrentTurns=2 for every other member. Unknown input on an observed-idle CLI
    // stays fenced for delivery, but it is not a running turn.
    const observedQuiet = track.status === "idle"; // includes done; a blocked CLI may be paused mid-turn and still counts
    return track.pending || track.completing || track.status === "working" || compacting || (track.uncertain && !observedQuiet);
  }
  async send(member: RunnerMember, text: string, opts: StartOpts, _urgent = false): Promise<SendResult> {
    if (!cleanText(text).trim()) return unsupported("Message is empty");
    if (this.configuring.has(member.id)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written", detail: "CLI configuration is being reloaded" };
    if (this.manualLease(member.id)) return { ok: false, reason: "input_busy", retryable: true, deliveryEffect: "not_written", detail: "Manual terminal control is active" };
    if (this.sending.has(member.id)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
    this.sending.add(member.id);
    let track = this.tracks.get(member.id);
    let deliveryAttempted = false;
    try {
      if (!track) { await this.startLocked(member, opts); track = this.tracks.get(member.id)!; }
      this.assertMember(track, member);
      this.settleUncertain(track, opts.marker);
      if (track.pending || track.uncertain || track.restorePending || track.completing || track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return { ok: false, reason: "busy", retryable: false, deliveryEffect: "not_written", detail: "A previous send is still running or delivery is uncertain; inspect the terminal" };
      const terminal = await this.refresh(track);
      if (terminal.state !== "live") return { ok: false, reason: "gone", retryable: false, deliveryEffect: "not_written" };
      const state = this.stateOf(track, terminal);
      if (state === "working") return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      if (state === "blocked") return { ok: false, reason: "blocked", retryable: true, deliveryEffect: "not_written", detail: `Complete the CLI dialog with iamceo attach ${member.id}` };
      if (!["idle", "done", "error"].includes(state || "")) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written", detail: `No trustworthy idle OSC 7501 status; inspect CLI setup with iamceo attach ${member.id} (status=${JSON.stringify(terminal.status?.state ?? null)}, turn=${terminal.turn ?? null}, reported=${terminal.reported ?? null})` };
      let inputEpoch = track.epoch;
      let screen = await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 });
      const usage = screenWordingKnown(providerFor(member)) ? usageLimitMenu(screen.text) : null;
      if (usage) {
        track.status = "blocked";
        track.statusKey = JSON.stringify(["blocked", "usage_limit", null, usage.fingerprint, false]);
        track.setupError = { code: "usage_limit", note: usage.raw };
        this.publishStatus(track, { type: "status", memberId: member.id, status: "blocked", blockedReason: "usage_limit", usageLimit: usage,
          observation: { source: "core", observedAt: track.observedAt, freshness: "fresh", ownership: "verified", consecutiveFailures: 0, error: track.setupError } });
        return { ok: false, reason: "blocked", retryable: true, deliveryEffect: "not_written", detail: "사용 한도 메뉴는 확인 후 Esc로만 닫을 수 있습니다" };
      }
      // 0.5.1: 한도가 풀린 뒤에도 Antigravity CLI 의 한도 메뉴가 남아 있으면 닫고 넣는다. 그대로 두면 대표의 글이 들어가지 못한다.
      if (providerFor(member) === "gemini" && geminiLimitMenu(screen.text)) {
        const closed = await this.closeLimitMenu(track);
        if (!closed.ok) return { ok: false, reason: "input_busy", retryable: true, deliveryEffect: "not_written", detail: `The usage limit menu covers the composer: ${closed.note}` };
        screen = { text: closed.screen };
        inputEpoch = track.epoch;
      }
      // Antigravity CLI: 이 터미널의 첫 입력이면 먼저 MCP 를 띄운다(primeGeminiMcp: 모델을 부르지 않는 `/mcp` 와 Esc). 사람이 쓴 글이 있으면 아무것도 넣지 않고
      // 아래 입력칸 검사가 막는다. 지난 시도에서 닫지 못한 관리 창이 입력칸을 가리고 있으면 여기서 다시 닫아 본다. 닫지 못했으면 이번에는 넣지 않는다.
      if (providerFor(member) === "gemini" && track.geminiMcp !== "done") {
        if (state !== "idle") track.geminiMcp = "done";
        else {
          const primed = await this.primeGeminiMcp(track, terminal, screen.text);
          if (!primed.ok) return { ok: false, reason: "input_busy", retryable: true, deliveryEffect: "not_written", detail: primed.detail };
          screen = { text: primed.screen };
          inputEpoch = track.epoch;
        }
      }
      // Never erase a person's draft or deliver through an unidentified dialog.
      // An empty composer never establishes readiness; only the OSC gate above can permit input.
      const settled = await this.settledDraft(track, terminal, screen.text);
      const draft = settled.draft;
      if (settled.cleared) { screen = { text: settled.screen }; inputEpoch = track.epoch; }
      track.composerEmpty = draft === "";
      track.composerSeen = draft !== null;
      if (draft !== "") return { ok: false, reason: "input_busy", retryable: false, deliveryEffect: "not_written", detail: draft === null ? "Cannot identify an empty CLI composer" : "A user draft is present; IAMCEO leaves it untouched" };
      // 11-16: 뒤 작업만 남은 Claude, 로그인 밖의 API 오류로 턴을 끝낸 Claude 에는 넣는다(core 에게는 working). 넣기 직전에 화면(일하는 중의
      // 상태 줄 없음)과 Claude 자기 기록(지금 업무의 턴이 닫혀 있음)으로 다시 본다. 그 사이 뒤 작업 알림으로 Claude 가 스스로 새 턴을 열었으면
      // 넣지 않는다(다음 관측이 다시 정한다).
      const quietInput = this.claudeTakesInput(track, terminal);
      if (quietInput && !this.stillClaudeQuiet(track, screen.text)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written", detail: "Claude started a turn of its own; waiting for it to end" };
      const preference = this.parallelPreferences.get(member.id) ?? member.parallel;
      // Antigravity CLI 도 자기 서브에이전트를 스스로 띄울 수 있다. Codex 와 같은 실행 선호 줄을 붙인다(끄고 켜는 명령은 없다).
      const prefix = (providerFor(member) === "codex" || providerFor(member) === "gemini") && preference !== undefined ? codexExecutionPreference(member.kind, preference) : "";
      const binding = providerFor(member) === "codex" && !track.sessionId && track.nonce ? codexBindingMarker(track.nonce) + "\n\n" : "";
      // 0.3.2: 되살아난 입력을 지웠으면 그 글은 Claude 의 대화에서도 빠졌다(12-22 라이브 기록 확인). 다음 전달 끝에 다시 싣는다(슬래시 명령에는 붙이지 않는다).
      // 전달보다 먼저 들어가는 제어 명령(/effort ultracode)은 표지가 없다: 싣지도, 다시 실을 글을 치우지도 않는다(noteSentInput).
      const lost = opts.marker && !text.trimStart().startsWith("/") ? this.lostInput(track) : "";
      const cleaned = cleanText(binding + prefix + text + lost);
      if (!cleaned.trim()) return unsupported("Message is empty");
      // Core generation 1 only permits if:idle|working. A done/error report has
      // no exact conditional; force:false still refuses any approval dialog.
      // IAMCEO manual controls use a lease; direct external attach cannot be
      // made atomic with this guard by the current core API.
      if (this.configuring.has(member.id)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      if (this.manualLease(member.id)) return { ok: false, reason: "input_busy", retryable: true, deliveryEffect: "not_written", detail: "Manual terminal control is active" };
      const current = await this.refresh(track);
      this.validateTrack(track);
      if (current.state !== "live" || this.stateOf(track, current) !== state || track.epoch !== inputEpoch) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      track.pending = true; this.bump(track);
      deliveryAttempted = true;
      // Antigravity CLI: 이 터미널에 넣는 전달 묶음의 표지를 적어 둔다. 훅 기록에서 이 터미널의 대화 id 를 가려내는 열쇠다(geminiHookConversation).
      this.noteGeminiSent(track, opts.marker);
      if (opts.marker) track.sentMarker = opts.marker;
      // 그런 Claude 는 core 에게 working 이다. if:"working" 으로 그 사이 승인 창(blocked)·끝남(idle)으로 바뀌었으면 넣지 않게 한다.
      const sendText = () => this.call<{ turn: number; started?: boolean | null }>("terminal.send", { terminal: terminal.address, text: cleaned, ...(state === "idle" ? { if: "idle" } : quietInput ? { if: "working" } : {}), force: false, wait: false }, this.sendTimeoutMs);
      const epoch = track.epoch;
      const result = await sendText().catch(async (error: unknown) => {
        // 0.4.0: 막 띄운 CLI 의 화면이 5초 안에 가라앉지 않으면 core 는 아무것도 치지 않고 거절한다(12-25 실측: 새 Claude 의 첫 글마다). 전달 복구에 맡기면
        // 5초를 더 쉬므로, 그사이 달라진 것이 없으면 바로 한 번만 다시 넣는다. 남은 시간이 모자라면(쓰는 도중 끊기면 넣었는지 모르게 된다) 하지 않는다.
        if (!(error instanceof CoreError) || error.deliveryEffect !== "rejected" || !STILL_STARTING.test(error.message)) throw error;
        const deadline = this.operation.getStore()?.deadline;
        if (deadline !== undefined && deadline - Date.now() <= this.sendTimeoutMs + this.rpcTimeoutMs) throw error;
        const now = await this.refresh(track!).catch(() => null);
        if (!now || now.state !== "live" || this.stateOf(track!, now) !== state || track!.epoch !== epoch || this.tracks.get(member.id) !== track || this.configuring.has(member.id) || this.manualLease(member.id)) throw error;
        return sendText();
      });
      if (!Number.isSafeInteger(result.turn)) throw new CoreError("protocol", "Send reply has no valid turn counter", true);
      this.hookShadow?.sent(member.id, providerFor(member), { sessionId: track.sessionId, text: cleaned });
      this.noteSentInput(track, terminal.address, cleaned, opts.marker ? "delivery" : "control");
      // started:false still means paste+Enter was delivered. Never resend it.
      await this.refresh(track).catch(() => undefined);
      return { ok: true, started: result.started ?? null, turn: result.turn };
    } catch (error) {
      if (track && deliveryAttempted && (!(error instanceof CoreError) || error.uncertain)) { track.pending = false; track.uncertain = true; if (!opts.marker) { track.controlUncertain = true; track.screenFence = null; } return { ...unsupported(`Delivery may have occurred; do not resend automatically. ${error instanceof Error ? error.message : String(error)}`), deliveryEffect: "unknown" }; }
      if (track && deliveryAttempted) { track.pending = false; track.sentMarker = null; }
      if (error instanceof CoreError && ["blocked", "status_mismatch", "busy"].includes(error.kind)) return { ok: false, reason: error.kind === "blocked" ? "blocked" : "busy", retryable: true, detail: error.message, deliveryEffect: deliveryAttempted ? "rejected" : "not_written" };
      return { ok: false, reason: error instanceof CoreError && error.deliveryEffect === "not_written" ? "down" : "error", retryable: error instanceof CoreError && error.deliveryEffect === "not_written", deliveryEffect: !deliveryAttempted ? "not_written" : error instanceof CoreError ? error.deliveryEffect : "unknown", detail: error instanceof Error ? error.message : String(error) };
    } finally { this.sending.delete(member.id); }
  }

  /** False only when the provider's own store holds no record of this session; an unreadable store is not proof. */
  sessionExists(member: RunnerMember): boolean {
    if (!member.sessionId) return false;
    const home = this.providerHome(member);
    if (providerFor(member) === "claude") {
      if (existsSync(transcriptPath(member.cwd, member.sessionId, home))) return true;
      // A session that changed directory is recorded under another project folder. Only a missing store is absence.
      const projects = join(home, "projects");
      try { return readdirSync(projects).some(dir => existsSync(join(projects, dir, `${member.sessionId}.jsonl`))); }
      catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    }
    if (providerFor(member) === "gemini") {
      // Antigravity CLI 는 대화를 <홈>/conversations/<id>.db 에 둔다. 있는지만 본다(읽지 않는다). 없는 것이 확실할 때만 false 다.
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(member.sessionId)) return false;
      try { statSync(join(home, "conversations", `${member.sessionId}.db`)); return true; }
      catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
    }
    try {
      for (const _ of new Bun.Glob(`**/rollout-*-${member.sessionId}.jsonl`).scanSync({ cwd: join(home, "sessions"), onlyFiles: true, followSymlinks: false })) return true;
      return false;
    } catch { return true; }
  }
  private providerHome(member: RunnerMember): string {
    const provider = providerFor(member);
    switch (provider) {
      case "claude": return this.options.claudeHome ?? defaultClaudeHome();
      case "codex": return this.options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
      case "gemini": return this.options.geminiHome ?? defaultGeminiHome();
      // 타입 밖의 값은 지금까지처럼 Codex 자리다. CLI 를 더하면 아래 줄이 컴파일 오류가 되어 여기를 고치게 한다.
      default: { const unlisted: never = provider; void unlisted; return this.options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"); }
    }
  }
  private discoverBinding(track: Track): void {
    if (providerFor(track.member) !== "codex" || track.sessionId || !track.nonce || track.member.sessionGeneration === undefined) return;
    const result = discoverCodexSession({ home: this.providerHome(track.member), cwd: track.member.cwd, generation: track.member.sessionGeneration, nonce: track.nonce, since: track.bindingSince, cursor: track.binding });
    track.binding = result.cursor;
    if (result.outcome === "bound" && result.sessionId) {
      track.sessionId = result.sessionId;
      this.event(track, { type: "session", memberId: track.member.id, sessionId: result.sessionId });
    }
  }
  /**
   * 11-16 라이브: Codex 는 턴을 끝냈어도 자기가 띄운 백그라운드 터미널(exec 세션)이 살아 있으면 core 에 working 으로 보인다.
   * 화면이 빈 입력칸·진행 줄 없음·'N background terminal(s) running'(codexBackgroundTerminals)이고, Codex 자기 기록이 지금 업무의 턴이
   * 끝났다고 보이면(codex-turn.ts) 그 상태를 돌려준다. 그 밖에는 null 이고 지금처럼 core 의 working 을 따른다. 시간만으로는 정하지 않는다.
   * 이 상태에서도 입력은 넣지 않는다(isBusy): core 의 turn 번호는 working 이 끝날 때에야 올라, 넣은 다음 턴의 끝을 가려낼 수 없다.
   * 백그라운드 프로그램을 끄지도 않는다. 그것이 끝나 core 가 쉬는 중을 알리면 평소대로 이어 간다.
   */
  private codexBackground(track: Track, terminal: CoreTerminal, screen: string | null, initial: boolean): CodexBackground | null {
    if (providerFor(track.member) !== "codex") return null;
    let watch = this.codexWatch.get(track);
    if (!watch) this.codexWatch.set(track, watch = { state: null, cursor: null, unverified: null });
    const turn = terminal.turn ?? 0;
    if (terminal.state !== "live" || terminal.status?.state !== "working" || !!track.compact && !["failed", "succeeded"].includes(track.compact.phase)) {
      watch.unverified = null;
      return watch.state = null;
    }
    const previous = watch.state?.turn === turn ? watch.state : null;
    // 입력 직전의 관측은 화면을 읽지 않는다(그 시도의 기한을 쓰지 않게). 같은 working·같은 turn 번호면 앞 판정을 잇는다.
    if (screen === null) return watch.state = previous;
    const terminals = codexBackgroundTerminals(screen);
    if (terminals === null) { watch.unverified = null; return watch.state = null; }
    // 사람이 터미널을 쥐고 있으면 기록을 새로 읽지 않는다(inspectLocked 와 같다). 화면이 그 모양 그대로면 앞 판정을 잇는다.
    if (this.manualLease(track.member.id)) return watch.state = previous && { ...previous, terminals };
    const verdict = this.codexTurnEnd(track, watch);
    if (verdict.outcome === "ended") {
      watch.unverified = null;
      // 붙는 순간의 첫 관측에서는 아직 닫지 않은 업무의 턴 끝을 내지 않는다. 다음 관측이 턴 끝을 먼저 내고 쉬는 중을 알린다
      // (쉬는 중을 먼저 알리면 열린 업무 때문에 '진전 없음' 표시가 쉬는 팀장에 붙는다). 이미 닫힌 업무면(재시작) 곧바로 쉬는 중이다.
      if (initial && !verdict.runEnded) return watch.state = null;
      return watch.state = { turn, terminals, runEnded: verdict.runEnded, reported: previous?.reported ?? false, aborted: previous?.aborted ?? verdict.code === "turn_aborted", since: previous?.since ?? Date.now() };
    }
    // 열린 턴(running)은 정말 일하는 중이다. 아직 읽는 중이거나 덜 쓴 줄이면 다음 관측이 이어 읽는다.
    if (verdict.outcome === "unknown" && !["scan_pending", "partial_log"].includes(verdict.code)) this.noteCodexBackground(track, watch, terminal, terminals, verdict.code);
    else watch.unverified = null;
    return watch.state = null;
  }
  /**
   * 0.2.11(Codex 0.172.0 실측, 견본 tests/fixtures/cli/codex/0.172.0/background-idle.txt): 0.172 는 백그라운드 터미널(예: 미리보기 서버)을 남기고
   * 턴을 끝내면 core 에 working 이 아니라 done 을 알린다(0.166 은 working, codexBackground). 턴 끝·전달은 평소대로다(core 의 turn 번호가 오른다).
   * 다만 끝내거나 다시 열면 그 프로그램이 죽으므로, 화면이 그 모양인 동안을 적어 두어 잠재우기·보관·CLI 바꾸기는 거절하고 설정 적용(다시 열기)은
   * 미룬다(codexIdleBackground). 화면만 본다: 다른 모양(진행 줄, 초안, 그 줄 없음)이면 곧바로 지운다. 입력 직전의 관측(화면을 읽지 않음)은 앞 관측을 잇는다.
   */
  private observeCodexIdleBackground(track: Track, terminal: CoreTerminal, screen: string | null): void {
    const state = terminal.status?.state ?? "";
    if (providerFor(track.member) !== "codex" || terminal.state !== "live" || !["idle", "done"].includes(state) || !!track.compact && !["failed", "succeeded"].includes(track.compact.phase)) {
      this.codexIdleWatch.delete(track);
      return;
    }
    if (screen === null) {
      const seen = this.codexIdleWatch.get(track);
      if (seen && (seen.turn !== (terminal.turn ?? 0) || seen.state !== state)) this.codexIdleWatch.delete(track);
      return;
    }
    const terminals = codexBackgroundTerminals(screen);
    if (terminals === null) this.codexIdleWatch.delete(track);
    else this.codexIdleWatch.set(track, { turn: terminal.turn ?? 0, state, terminals });
  }
  /** 지금 업무(이 세대에서 입력이 들어간 마지막 실행)의 턴이 Codex 기록에서 끝났는가. 같은 세대·같은 터미널·같은 세션의 기록만 본다. */
  private codexTurnEnd(track: Track, watch: CodexBackgroundWatch): { outcome: "ended" | "running" | "unknown"; code: string; runEnded: boolean } {
    const unknown = (code: string) => ({ outcome: "unknown" as const, code, runEnded: false });
    const generation = track.member.sessionGeneration;
    if (!track.sessionId) return unknown("session_unbound");
    const path = this.logPath(track);
    if (!path) return unknown("log_missing");
    let run: { dispatch: DeliveryDispatch | null; ended: boolean } | null;
    try { run = generation === undefined ? null : this.deps.recoveryStore?.lastWrittenRun?.(track.member.id, generation) ?? null; }
    catch { return unknown("store_unreadable"); }
    const dispatch = run?.dispatch;
    if (!run || !dispatch || dispatch.memberId !== track.member.id || dispatch.cli !== "codex" || dispatch.backend !== "core") return unknown("no_dispatch");
    if (dispatch.identity.sessionGeneration !== generation || dispatch.identity.terminalId !== track.terminal.address || (dispatch.identity.sessionId !== null && dispatch.identity.sessionId !== track.sessionId)) return unknown("other_terminal");
    const home = this.providerHome(track.member), root = join(home, "sessions"), target = providerLogPath(root, path);
    // 봉투를 쓸 때 세션을 몰랐으면(첫 전달) 기록 기준선이 없다. 그때는 그 전달의 표지가 든 사용자 글부터 센다.
    const log = target ? dispatch.baseline.logs.find(item => providerLogPath(root, item.path) === target) : undefined;
    const result = readCodexTurnEnd({ home, path, sessionId: track.sessionId, cwd: track.member.cwd, baseline: log ? { offset: log.offset, fileIdentity: log.fileIdentity } : null,
      markers: [dispatch.bundleMarker, ...dispatch.markers.map(item => item.marker)] }, watch.cursor);
    watch.cursor = result.cursor;
    return { outcome: result.outcome, code: result.code, runEnded: run.ended };
  }
  /** 백그라운드 터미널 상태로 끝난 턴을 평소의 턴 끝(성공)으로 알리고, 팀장 활동에 그 프로그램이 남아 있다는 줄을 한 번 남긴다. */
  private async endCodexBackgroundTurn(track: Track, terminal: CoreTerminal, background: CodexBackground, initial: boolean): Promise<void> {
    background.reported = true;
    // core 의 turn 번호는 이 working 이 끝날 때 하나 오른다. 그것은 이 턴의 끝이므로 그때 다시 알리지 않는다.
    track.endedTurn = Math.max(track.endedTurn, (terminal.turn ?? 0) + 1);
    track.pending = false;
    // 붙는 순간(재시작 뒤)에는 이미 닫힌 업무만 여기 온다. 활동 줄도 이미 남았다.
    if (initial) return;
    if (!background.runEnded) {
      // 이 끝의 문맥 측정(reportContext 의 context_usage)은 지금 core turn 번호(working 이 이어지는 동안의 번호)를 싣는다. 직접 조작 중이면 재지 않는다.
      const leased = !!this.manualLease(track.member.id);
      const measuredTurn = leased ? null : track.terminal.turn ?? null;
      track.completing = true;
      try { if (!leased) await this.reportContext(track); } finally { track.completing = false; }
      // 비서면 그 턴의 끝 글(답)을 싣는다. 멈춘 턴은 빈 글이다(readCodexTurnFinal).
      const finalText = await this.secretaryTurnFinal(track, null);
      this.validateTrack(track);
      track.lastError = null;
      // turn 번호는 비운다. 끝을 나타낼 번호(위의 +1)는 core 가 아직 내지 않았다. 미리 쓰면 같은 working 의 다음 관측들이 지난 turn 으로 버려진다.
      // 대신 측정의 번호를 contextTurn 으로 실어, 총괄이 '방금 끝난 턴의 측정'으로 알아보게 한다(자동 압축, orchestrator pump 의 exact).
      this.event(track, { type: "turn_end", memberId: track.member.id, finalText, isError: false, reason: "codex_background_terminal", turn: null, ...(measuredTurn !== null ? { contextTurn: measuredTurn } : {}) });
    }
    // 멈춘 턴(중단·급한 지시)이면 '턴은 멈췄지만 실행하던 명령이 계속 돈다'고 쓴다. 그 명령이 끝나거나 /stop 으로 닫아야 다음 전달이 들어간다.
    this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true,
      text: textRef(background.aborted ? "activity.codex_background_after_stop" : "activity.codex_background_left", { count: String(background.terminals) }), eventKey: this.codexBackgroundKey(track, terminal, "left") });
  }
  /** 턴 끝을 확인하지 못한 까닭이 같은 working 에서 backgroundNoticeMs 동안 이어지면 서버 기록과 팀장 활동에 한 번 남긴다. 판정은 그대로다. */
  private noteCodexBackground(track: Track, watch: CodexBackgroundWatch, terminal: CoreTerminal, terminals: number, code: string): void {
    const turn = terminal.turn ?? 0, now = this.pollNow();
    if (watch.unverified?.turn !== turn || watch.unverified.code !== code) watch.unverified = { turn, code, since: now, noted: watch.unverified?.turn === turn && watch.unverified.noted };
    if (watch.unverified.noted || now - watch.unverified.since < (this.deps.backgroundNoticeMs ?? 30_000)) return;
    watch.unverified.noted = true;
    const why = ["session_unbound", "log_missing", "path_unavailable"].includes(code) ? "why.codex_log_unbound" as const
      : ["no_dispatch", "other_terminal", "marker_missing", "no_turn_complete", "turn_aborted"].includes(code) ? "why.codex_turn_unconfirmed" as const : "why.codex_log_unreadable" as const;
    console.warn(`[codex] ${track.member.id}: 백그라운드 터미널 ${terminals}개가 남아 실행 엔진이 일하는 중으로 알립니다. 턴 끝을 Codex 기록으로 확인하지 못해 그대로 둡니다 (${code})`);
    this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true,
      text: textRef("activity.codex_background_unverified", { count: String(terminals), why: textRef(why) }), eventKey: this.codexBackgroundKey(track, terminal, "unverified") });
  }
  private codexBackgroundKey(track: Track, terminal: CoreTerminal, kind: "left" | "unverified"): string {
    return `codex_background_${kind}:${track.member.id}:${track.member.sessionGeneration ?? -1}:${terminal.address}:${terminal.turn ?? 0}`;
  }
  /**
   * 11-16 라이브: Claude 가 뒤 작업(Workflow·백그라운드 에이전트·셸·Monitor)을 띄우고 턴을 끝내면 core 는 그 작업이 끝날 때까지 working 을 알린다
   * (라이브: 3시간 10분 동안 '일하는 중', 대표 전달 3건이 묶임). 로그인 오류로 끝난 턴에서도 core 가 끝을 알리지 않았다(99분).
   * core 가 working 이라도 화면이 입력을 받을 수 있고(claudeQuietScreen: 빈 입력칸, 일하는 중의 상태 줄 없음), 지금 업무(이 세대에서 입력이 들어간
   * 마지막 실행)의 봉투 기준선 뒤 Claude 자기 기록(같은 세션의 stop_hook_summary·turn_duration)이 그 턴을 닫았으면 끝난 턴이다. 기록으로 정하지 못하면
   * 봉투를 쓰기 직전의 훅 자리 뒤에 덧붙은 같은 세션의 Stop·StopFailure 를 본다(핫픽스 A 의 자리 묶기·신뢰 검사). 시간만으로는 정하지 않는다.
   * 그 턴이 로그인(계정) 오류로 끝났으면 login, 로그인 밖의 API 오류로 끝났으면 error, 아니면 background 다. 그 밖에는 null 이고 지금처럼 core 의
   * working 을 따른다.
   * 업무가 이미 끝났어도(재시작 뒤, 스스로 연 턴 뒤) 같은 판정으로 쉬는 중을 보인다. 열린 턴(뒤 작업 알림으로 Claude 가 스스로 연 턴)이면 null(일하는 중).
   */
  private claudeQuiet(track: Track, terminal: CoreTerminal, screen: string | null, initial: boolean): ClaudeQuiet | null {
    if (providerFor(track.member) !== "claude") return null;
    let watch = this.claudeWatch.get(track);
    if (!watch) this.claudeWatch.set(track, watch = { state: null, cursor: null, hook: null, closedRun: null, self: null });
    const turn = terminal.turn ?? 0;
    if (terminal.state !== "live" || terminal.status?.state !== "working" || !!track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return watch.state = null;
    const previous = watch.state?.turn === turn ? watch.state : null;
    // 입력 직전의 관측은 화면을 읽지 않는다(그 시도의 기한을 쓰지 않게). 같은 working·같은 turn 번호면 앞 판정을 잇는다. 넣기 직전에 send 가 다시 본다.
    if (screen === null) return watch.state = previous;
    // 사람이 터미널을 쥐고 있으면 기록을 새로 읽지 않는다(inspectLocked 와 같다).
    if (this.manualLease(track.member.id)) return watch.state = previous;
    const quiet = claudeQuietScreen(screen);
    if (!quiet) { this.noteClaudeScreenBusy(track, watch, turn, screen); return watch.state = null; }
    watch.busy = null;
    const verdict = this.claudeTurnVerdict(track, watch);
    if (verdict.outcome !== "ended" || !verdict.runId) return watch.state = null;
    // 붙는 순간의 첫 관측에서는 아직 닫지 않은 업무를 닫지 않는다. 다음 관측이 턴 끝을 먼저 내고 쉬는 중을 알린다(Codex 와 같다).
    if (initial && !verdict.runEnded) return watch.state = null;
    const kind = !verdict.error ? "background" : CLAUDE_LOGIN_ERRORS.has(verdict.error.error) ? "login" : "error";
    const same = previous?.kind === kind && previous.runId === verdict.runId ? previous : null;
    return watch.state = { kind, turn, runId: verdict.runId, runEnded: verdict.runEnded, reported: !!same?.reported || verdict.runEnded || watch.closedRun === verdict.runId, error: verdict.error, label: quiet.label };
  }
  /**
   * 0.3.5: 턴이 끝났는데 몇 분 '일하는 중'으로 남는 드문 경우의 까닭을 찾는 기록. 세션 기록이 그 턴을 닫았다는데 화면이 아니라고 하는 상태가
   * 30초 넘게 이어지면 걸린 규칙과 그 줄의 꼴만 서버 기록에 한 줄 남긴다. 판정은 바꾸지 않는다. 일하는 동안 기록을 거듭 읽지 않게 10초에 한 번만 본다.
   */
  private noteClaudeScreenBusy(track: Track, watch: ClaudeWatch, turn: number, screen: string): void {
    const now = this.pollNow(), limit = this.deps.backgroundNoticeMs ?? 30_000;
    if (watch.busy?.turn !== turn) watch.busy = { turn, since: now, checkedAt: now, endedSince: null, noted: false };
    const seen = watch.busy;
    if (seen.noted || now - seen.checkedAt < Math.min(10_000, limit)) return;
    seen.checkedAt = now;
    let ended = false;
    try { ended = this.claudeTurnVerdict(track, watch).outcome === "ended"; } catch { /* 기록용이다. 관측을 막지 않는다 */ }
    if (!ended) { seen.endedSince = null; return; }
    seen.endedSince ??= now;
    if (now - seen.endedSince < limit) return;
    seen.noted = true;
    const why = claudeBusyReason(screen);
    console.warn(`[claude] ${track.member.id}: 세션 기록은 턴이 끝났다는데 화면이 일하는 중으로 읽혀 ${Math.round((now - seen.endedSince) / 1000)}초째 '일하는 중'입니다 (${why ? `${why.code}: ${why.shape}` : "unknown"})`);
  }
  /**
   * 0.2.7(묶음 6): 이 팀장에게서 지금 돌고 있는 서브에이전트 수를 CLI 자기 기록으로 잰다(server/runner/subagents.ts). 읽기만 하고,
   * 값(quality·count)이 바뀔 때만 subagents 사건을 낸다. 판정(상태·전달)은 바꾸지 않는다. 읽지 못하면 unknown 이다(시간만으로 0 으로 두지 않는다).
   */
  private observeSubagents(track: Track, terminal: CoreTerminal): void {
    let watch = this.subagentWatch.get(track);
    if (!watch) this.subagentWatch.set(track, watch = { claude: null, codex: null, path: null, key: null });
    let reading: SubagentReading;
    try { reading = this.readSubagents(track, terminal, watch); }
    catch { reading = { quality: "unknown", count: null, code: "read_failed" }; }
    const key = `${reading.quality}:${reading.count}`;
    if (key === watch.key) return;
    watch.key = key;
    this.event(track, { type: "subagents", memberId: track.member.id, quality: reading.quality, count: reading.quality === "unknown" ? null : reading.count });
  }
  private readSubagents(track: Track, terminal: CoreTerminal, watch: SubagentWatch): SubagentReading {
    const unknown = (code: string): SubagentReading => ({ quality: "unknown", count: null, code });
    if (terminal.state !== "live") return unknown("terminal_gone");
    if (!track.sessionId) return unknown("session_unbound");
    if (providerFor(track.member) === "gemini") {
      // Antigravity CLI: 상태줄 기록의 도는 서브에이전트 수(status "running" 인 항목, gemini-status.ts).
      const record = this.geminiStatus(track);
      if (!record || record.conversationId !== track.sessionId) return unknown("status_missing");
      // 도는 것도 끝난 것("completed")도 아닌 항목이 섞였으면(또는 그것을 세지 않던 래퍼의 기록이면) 도는 수를 정확히 모른다. 정확한 값인 것처럼 내지 않는다.
      if (record.subagentsUnknown !== 0) return unknown("subagent_status_unknown");
      return { quality: "exact", count: record.subagents, code: "gemini_status" };
    }
    // 이 CLI 를 띄운 시각(터미널 라벨 iamceo.startedAt, 0.2.0 부터 모든 터미널에 있다). 앞 프로세스의 뒤 작업은 그 프로세스와 함께 끝났다.
    // 라벨이 없으면 붙은 시각(bindingSince)으로 대신하지 않는다: 그 앞의 띄움을 앞 프로세스의 것으로 버려 0 을 정확한 값처럼 낼 수 있다.
    const started = terminal.labels?.["iamceo.startedAt"];
    if (!started) return unknown("since_unknown");
    const since = Date.parse(started);
    const home = this.providerHome(track.member);
    if (providerFor(track.member) === "codex") {
      const read = readCodexSubagents({ home, sessionId: track.sessionId, since, now: Date.now() }, watch.codex);
      watch.codex = read.state;
      return read;
    }
    // 세션 안에서 cd 하면 기록이 다른 폴더 아래에 있다(findSessionFile 이 projects 를 훑는다). 찾은 자리는 기억해 둔다.
    if (!watch.path || !watch.path.endsWith(`${track.sessionId}.jsonl`) || !existsSync(watch.path)) { watch.path = this.logPath(track); watch.claude = null; }
    if (!watch.path) return unknown("log_missing");
    const read = readClaudeSubagents({ home, path: watch.path, sessionId: track.sessionId, since }, watch.claude);
    watch.claude = read.cursor;
    return read;
  }
  /** 지금 업무의 턴이 Claude 자기 기록(없으면 훅)에서 닫혔는가. 같은 세대·같은 터미널·같은 세션의 봉투와 기록만 본다. */
  private claudeTurnVerdict(track: Track, watch: ClaudeWatch): { outcome: "ended" | "running" | "unknown"; code: string; error: ClaudeTurnError | null; runId: string | null; runEnded: boolean } {
    const unknown = (code: string) => ({ outcome: "unknown" as const, code, error: null, runId: null, runEnded: false });
    const generation = track.member.sessionGeneration;
    if (!track.sessionId) return unknown("session_unbound");
    let run: { dispatch: DeliveryDispatch | null; ended: boolean } | null;
    try { run = generation === undefined ? null : this.deps.recoveryStore?.lastWrittenRun?.(track.member.id, generation) ?? null; }
    catch { return unknown("store_unreadable"); }
    if (!run) return this.deps.recoveryStore?.lastWrittenRun && generation !== undefined ? this.claudeSelfTurn(track, watch, generation) : unknown("no_dispatch");
    const dispatch = run.dispatch;
    if (!dispatch || dispatch.memberId !== track.member.id || dispatch.cli !== "claude" || dispatch.backend !== "core") return unknown("no_dispatch");
    // 0.3.3: 재웠다가 같은 세대로 다시 연 터미널이다(마지막 봉투는 끝난 앞 터미널의 것). 이 터미널에 넣은 글은 아직 없다.
    if (run.ended && generation !== undefined && dispatch.identity.sessionGeneration === generation && dispatch.identity.terminalId !== track.terminal.address) return this.claudeSelfTurn(track, watch, generation);
    if (dispatch.identity.sessionGeneration !== generation || dispatch.identity.terminalId !== track.terminal.address || (dispatch.identity.sessionId !== null && dispatch.identity.sessionId !== track.sessionId)) return unknown("other_terminal");
    const ids = { runId: dispatch.dispatchId, runEnded: run.ended };
    const markers = [dispatch.bundleMarker, ...dispatch.markers.map(item => item.marker)];
    const home = this.providerHome(track.member), root = join(home, "projects"), path = this.logPath(track);
    const target = path ? providerLogPath(root, path) : null;
    // 봉투의 기록 기준선(쓰기 직전의 기록 끝). 없으면 기록으로는 정하지 않는다(수백 MB 기록을 처음부터 읽지 않는다).
    const log = target ? dispatch.baseline.logs.find(item => providerLogPath(root, item.path) === target) : undefined;
    let record: { outcome: "ended" | "running" | "unknown"; code: string; error: ClaudeTurnError | null } = { outcome: "unknown", code: path ? "no_baseline" : "log_missing", error: null };
    if (path && log) {
      const read = readClaudeTurn({ home, path, sessionId: track.sessionId, baseline: { offset: log.offset, fileIdentity: log.fileIdentity }, markers }, watch.cursor);
      watch.cursor = read.cursor;
      record = read;
    }
    if (record.outcome !== "unknown") return { ...record, ...ids };
    return { ...(this.claudeHookVerdict(track, watch, dispatch, markers) ?? record), ...ids };
  }
  /**
   * 0.3.3(12-23 라이브): 이 터미널에 서버가 넣은 글이 하나도 없는데 Claude 가 스스로 턴을 돌았다(다시 연 뒤 다른 세션의 글·예약 알림·뒤 작업 알림,
   * 대표가 터미널에 직접 쓴 글). 그 턴이 뒤 작업을 남기고 끝나면 근거로 삼을 봉투가 없어, 뒤 작업이 끝날 때까지 '일하는 중'으로 보였다
   * (총괄의 감시 셸 하나로 대표 글과 보고가 1시간 반 넘게 묶임). 이 CLI 를 띄운 시각 뒤에 적힌 기록만으로 마지막 턴이 닫혔는지 본다.
   * 닫을 업무가 없으므로 runEnded 다: 쉬는 중으로만 보이고 턴 끝 사건은 내지 않는다. 띄운 시각(라벨)을 모르면 정하지 않는다.
   */
  private claudeSelfTurn(track: Track, watch: ClaudeWatch, generation: number): { outcome: "ended" | "running" | "unknown"; code: string; error: ClaudeTurnError | null; runId: string | null; runEnded: boolean } {
    const unknown = (code: string) => ({ outcome: "unknown" as const, code, error: null, runId: null, runEnded: false });
    // 넣는 중이거나 결과를 모르는 입력이 있으면 그 입력의 근거로만 정한다.
    if (track.pending || track.uncertain || track.dispatches.length) return unknown("input_unresolved");
    const since = Date.parse(track.terminal.labels?.["iamceo.startedAt"] ?? "");
    if (!Number.isFinite(since)) return unknown("since_unknown");
    const path = this.logPath(track);
    if (!path || !track.sessionId) return unknown("log_missing");
    const home = this.providerHome(track.member);
    if (watch.self?.path !== path) {
      const tail = claudeTailBaseline(home, path);
      watch.self = tail && { path, ...tail };
    }
    if (!watch.self) return unknown("log_missing");
    const read = readClaudeTurn({ home, path, sessionId: track.sessionId, baseline: { offset: watch.self.offset, fileIdentity: watch.self.fileIdentity }, markers: [], since }, watch.cursor);
    watch.cursor = read.cursor;
    // 기록 파일이 바뀌었으면 다음 관측이 새 자리부터 읽는다.
    if (read.code === "file_changed" || read.code === "invalid_offset") watch.self = null;
    return { outcome: read.outcome, code: read.code, error: read.error, runId: `self:${generation}:${track.terminal.address}`, runEnded: true };
  }
  /**
   * 기록으로 정하지 못한 턴을 훅으로 본다. 봉투를 쓰기 직전의 사건 파일 자리(baseline.hookMark) 뒤에 덧붙은 줄만, 믿을 수 있는 사건 파일에서만 읽는다
   * (핫픽스 A 의 압축 끝 훅과 같은 묶기). 자리가 없는 봉투(이 칸을 모르던 서버가 썼거나 자리를 읽지 못함)는 훅으로 정하지 않는다.
   */
  private claudeHookVerdict(track: Track, watch: ClaudeWatch, dispatch: DeliveryDispatch, markers: string[]): { outcome: "ended" | "running"; code: string; error: ClaudeTurnError | null } | null {
    const mark = dispatch.baseline.hookMark;
    if (!this.hookEvents || !track.sessionId || !isHookEventsMark(mark)) return null;
    if (watch.hook?.runId !== dispatch.dispatchId) {
      try { watch.hook = { runId: dispatch.dispatchId, reader: new HookEventReader(this.hookEvents, track.member.id, undefined, mark), state: { anchored: false, open: false, ended: 0, last: null } }; }
      catch { watch.hook = null; return null; }
    }
    if (!hookEventsTrusted(this.hookEvents, track.member.id)) return null;
    let records: ReturnType<HookEventReader["read"]>["records"];
    try { records = watch.hook.reader.read().records; } catch { return null; }
    const verdict = claudeHookTurn(watch.hook.state, records, track.sessionId, markers);
    return verdict.outcome === "unknown" ? null : { outcome: verdict.outcome, code: verdict.code, error: verdict.error };
  }
  /**
   * 넣기 직전: 지금도 입력을 받는 Claude 인가(화면에 일하는 중의 상태 줄이 없고, 지금 업무의 턴이 기록에서 닫혀 있다). 그 턴이 로그인 오류로
   * 끝났으면 아니다(보류할 차례). 로그인 밖의 API 오류로 끝난 턴은 받는다(core 의 error 보고처럼 다음 글이 새 턴을 연다).
   */
  private stillClaudeQuiet(track: Track, screen: string): boolean {
    const watch = this.claudeWatch.get(track);
    if (!watch || !claudeQuietScreen(screen)) return false;
    const verdict = this.claudeTurnVerdict(track, watch);
    return verdict.outcome === "ended" && !(verdict.error && CLAUDE_LOGIN_ERRORS.has(verdict.error.error));
  }
  /**
   * claudeQuiet 으로 끝난 턴을 알린다. 뒤 작업이면 평소의 턴 끝(성공, 실행 기록 사유 claude_background_task)이고 팀장 활동에 뒤 작업이 남았다는 줄을
   * 그 working 구간에 한 번 남긴다. 로그인 오류면 오류 턴 끝(사유 claude_login_required)이고 '로그인 필요' 줄을 그 업무에 한 번 남긴다.
   * 로그인 밖의 API 오류면 core 의 error 보고처럼 오류 턴 끝만 낸다(실행 기록 사유는 그 오류 글).
   * turn 번호는 비운다(core 가 working 을 마칠 때에야 오른다. Codex 백그라운드와 같다). 그때 core 가 쉬는 중을 알리면 평소의 턴 끝이 한 번 더 나는데,
   * 그것은 그 사이 Claude 가 스스로 연 턴(뒤 작업 알림)의 끝이고 열린 실행 기록이 없으면 업무를 닫지 않는다(그 사이 넣은 업무가 그때 끝났으면 그것을 닫는다).
   */
  private async endClaudeQuietTurn(track: Track, terminal: CoreTerminal, quiet: ClaudeQuiet, initial: boolean): Promise<void> {
    quiet.reported = true;
    const watch = this.claudeWatch.get(track);
    if (watch) watch.closedRun = quiet.runId;
    track.pending = false;
    if (initial) return;
    if (!quiet.runEnded) {
      const leased = !!this.manualLease(track.member.id);
      // 이 끝의 문맥 측정(reportContext)은 지금 core turn 번호를 싣는다. 오류로 끝난 턴·직접 조작 중이면 재지 않는다.
      const measuredTurn = leased || quiet.error ? null : track.terminal.turn ?? null;
      if (measuredTurn !== null) {
        track.completing = true;
        try { await this.reportContext(track); } finally { track.completing = false; }
      }
      // 0.3.1(C3): 뒤 작업을 남기고 끝낸 비서 턴의 끝 글(오류로 끝난 턴은 읽지 않는다).
      const finalText = quiet.error ? (track.secretaryStopSent = false, "") : await this.secretaryTurnFinal(track, null);
      const errorText = quiet.error ? `${quiet.error.error}${quiet.error.text ? `: ${quiet.error.text}` : ""}` : null;
      const worked = modelRefused(errorText) ? { worked: await this.turnWorked(track, null) } : {};
      this.validateTrack(track);
      track.lastError = errorText;
      this.event(track, { type: "turn_end", memberId: track.member.id, finalText, isError: !!errorText, ...(errorText ? { errorText } : {}), ...worked,
        ...(quiet.kind === "error" ? {} : { reason: quiet.kind === "login" ? CLAUDE_LOGIN_REASON : CLAUDE_BACKGROUND_REASON }), turn: null, ...(measuredTurn !== null ? { contextTurn: measuredTurn } : {}) });
    }
    const key = `${track.member.id}:${track.member.sessionGeneration ?? -1}:${terminal.address}`;
    if (quiet.kind === "login") this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef(quiet.error?.error === CLAUDE_SUBSCRIPTION_ERROR ? "activity.claude_subscription_unavailable" : "activity.claude_login_required"), eventKey: `claude_login_required:${key}:${quiet.runId}` });
    else if (quiet.kind === "background") this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef("activity.claude_background_left"), eventKey: `claude_background_left:${key}:${terminal.turn ?? 0}` });
  }
  /**
   * 11-16(D2-2·D4-8): 실행 기록이 없는데 Claude 가 쉬는 동안 스스로 압축(Compacted while idle, compact_boundary trigger auto)하면 core 는 그 1~2분을
   * working 으로 알리고 끝나면 turn 번호를 올린다. 예전에는 그것을 턴 끝으로 적고(turn_start 없는 '턴 끝') 압축 전 사용량을 정확한 문맥 값으로 저장해
   * 문맥 % 가 부풀었고(15/41명) 이미 압축된 세션을 다시 압축했다. 기록 꼬리가 '턴 끝 → (턴 아님) → 자동 압축 경계'로 끝나고 이 세대에 열린 업무가 없으면
   * 턴 끝을 내지 않고, 압축 뒤 크기(compactMetadata.postTokens)를 정확하지 않은 값으로 싣는다(없으면 재지 않아 측정은 신선하지 않은 채 다음 턴을 기다린다).
   * 서버가 넣는 압축은 이 길을 타지 않는다(track.compact, checkCompact). 이렇게 닫았으면 true.
   */
  private claudeIdleCompaction(track: Track, terminal: CoreTerminal): boolean {
    if (providerFor(track.member) !== "claude" || track.pending || track.uncertain || !track.sessionId || track.member.sessionGeneration === undefined || this.manualLease(track.member.id)) return false;
    const store = this.deps.recoveryStore;
    if (!store?.lastWrittenRun) return false; // 열린 업무가 있는지 모른다.
    let tail: ReturnType<typeof readTranscriptTail> = null;
    try {
      const run = store.lastWrittenRun(track.member.id, track.member.sessionGeneration);
      if (run && !run.ended) return false; // 이 끝을 기다리는 업무가 있다: 평소대로 턴 끝이다.
      const path = this.logPath(track);
      tail = path ? readTranscriptTail(path) : null;
    } catch { return false; }
    if (!tail?.idleCompaction) return false;
    track.endedTurn = terminal.turn ?? track.endedTurn;
    track.pending = false;
    this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef("activity.claude_idle_compacted"),
      eventKey: `claude_idle_compacted:${track.member.id}:${track.member.sessionGeneration}:${terminal.address}:${terminal.turn ?? 0}` });
    if (tail.contextTokens !== null) this.event(track, { type: "context_usage", memberId: track.member.id, sessionId: track.sessionId, tokens: tail.contextTokens, shownPct: null, model: track.member.model ?? tail.model, exact: null });
    return true;
  }
  private logPath(track: Track): string | null {
    if (!track.sessionId) return null;
    // Antigravity CLI 의 대화는 SQLite 다. 줄 단위 기록(JSONL)을 전제로 한 읽기(기준선·수신 표지·압축 경계·턴 끝)에 넘길 파일이 없다.
    if (providerFor(track.member) === "gemini") return null;
    const home = this.providerHome(track.member);
    if (providerFor(track.member) === "claude") return findSessionFile(home, track.member.cwd, track.sessionId);
    if (track.binding) {
      const matches = track.binding.files.filter((file) => file.matched && !file.invalid && file.meta?.sessionId === track.sessionId);
      if (matches.length === 1) return matches[0].path;
    }
    // Asked on every send, inspection and turn end: remember the file once found.
    if (track.logFile?.sessionId === track.sessionId && existsSync(track.logFile.path)) return track.logFile.path;
    try {
      const matches = [...new Bun.Glob(`**/rollout-*-${track.sessionId}.jsonl`).scanSync({ cwd: join(home, "sessions"), absolute: true, onlyFiles: true, followSymlinks: false })].filter((path) => {
        const meta = parseCodexSessionMeta(readJsonlRange(join(home, "sessions"), path, null, { maxBytes: 1024 * 1024 }).records[0]?.value);
        return meta?.sessionId === track.sessionId && meta.cwd === track.member.cwd;
      });
      if (matches.length !== 1) return null;
      track.logFile = { sessionId: track.sessionId, path: matches[0] };
      return matches[0];
    } catch { return null; }
  }
  /** Captured just before an envelope is written. Empty when the log is not known yet or ends in a partial line. */
  deliveryBaseline(member: RunnerMember): DeliveryLogBaseline[] {
    const track = this.tracks.get(member.id);
    if (!track || !track.sessionId) return [];
    // Antigravity CLI: 기록 기준선이 없다. 수신 증거는 훅 사건 파일의 자리(deliveryHookMark)로 묶는다.
    if (providerFor(member) === "gemini") return [];
    try {
      const path = this.logPath(track);
      const baseline = path ? eofLogBaseline(join(this.providerHome(member), providerFor(member) === "claude" ? "projects" : "sessions"), path) : null;
      return baseline ? [baseline] : [];
    } catch { return []; }
  }
  /**
   * 11-16(Claude): 봉투를 쓰기 직전의 훅 사건 파일 자리(DeliveryBaseline.hookMark). 그 전달의 턴 끝 훅은 이 뒤에 덧붙은 줄에서만 찾는다.
   * Antigravity CLI 는 자기 훅 사건 파일(run/gemini-events)의 자리다: 그 뒤에 덧붙은 PreInvocation 의 표지가 수신 증거다(inspectDelivery).
   * Codex 이거나 훅을 넣지 않는 환경이면 undefined(칸을 두지 않는다).
   */
  deliveryHookMark(member: RunnerMember): HookEventsMark | null | undefined {
    const provider = providerFor(member);
    switch (provider) {
      case "claude": return this.hookEvents ? hookEventsMark(this.hookEvents, member.id) : undefined;
      case "gemini": return this.geminiHookEvents ? hookEventsMark(this.geminiHookEvents, member.id) : undefined;
      case "codex": return undefined;
      default: { const unlisted: never = provider; void unlisted; return undefined; }
    }
  }
  async inspectDelivery(member: RunnerMember, query: DeliveryProbe): Promise<DeliveryInspection> {
    const release = this.reserve(member.id);
    try { return await this.inspectLocked(member, query); } finally { release(); }
  }
  /** Read-only. A live terminal or no answer is false: silence is never proof that a terminal is gone. */
  async terminalGone(terminalId: string): Promise<boolean> {
    try { return (await this.call<CoreTerminal>("terminal.get", { terminal: terminalId }, Math.min(this.rpcTimeoutMs, 2000))).state !== "live"; }
    catch (error) { return error instanceof CoreError && error.kind === "not_found" && !error.uncertain; }
  }
  /** Session log of a session that has no attached terminal. Null when it cannot be told apart. */
  private sessionLogPath(member: RunnerMember, sessionId: string): string | null {
    if (providerFor(member) === "gemini") return null; // 줄 단위 기록이 없다(logPath 와 같다).
    const home = this.providerHome(member);
    try {
      if (providerFor(member) === "claude") return findSessionFile(home, member.cwd, sessionId);
      const matches = [...new Bun.Glob(`**/rollout-*-${sessionId}.jsonl`).scanSync({ cwd: join(home, "sessions"), absolute: true, onlyFiles: true, followSymlinks: false })].filter((path) => {
        const meta = parseCodexSessionMeta(readJsonlRange(join(home, "sessions"), path, null, { maxBytes: 1024 * 1024 }).records[0]?.value);
        return meta?.sessionId === sessionId && meta.cwd === member.cwd;
      });
      return matches.length === 1 ? matches[0]! : null;
    } catch { return null; }
  }
  traceEnvelope(member: RunnerMember, bundleMarker: string): EnvelopeTrace {
    const cli = providerFor(member), home = this.providerHome(member);
    if (!member.sessionId) return { kept: false, compacted: false };
    return cli === "gemini" ? traceEnvelope(cli, geminiTranscriptRoot(home), geminiTranscriptPath(home, member.sessionId), bundleMarker)
      : traceEnvelope(cli, join(home, cli === "claude" ? "projects" : "sessions"), this.sessionLogPath(member, member.sessionId), bundleMarker);
  }
  sessionLog(member: RunnerMember, sessionId: string): SessionLog | null {
    const cli = providerFor(member), home = this.providerHome(member);
    const path = cli === "gemini" ? geminiTranscriptPath(home, sessionId) : this.sessionLogPath(member, sessionId);
    return path ? { cli, root: cli === "gemini" ? geminiTranscriptRoot(home) : join(home, cli === "claude" ? "projects" : "sessions"), path } : null;
  }
  private readonly goneEvidence = new Map<string, DeliveryEvidenceCursor>();
  /**
   * The envelope's terminal is confirmed gone (the caller's precondition): a half-typed draft in its composer can
   * never be submitted, and its screen and turn counter no longer exist. Only the session log is left to ask.
   * received: every marker is a submitted user message. not_received: the whole range since the send was read and
   * holds none of them. Anything else (no log, a partial or unrecognized record, some markers only) is unknown.
   */
  inspectGoneDelivery(member: RunnerMember, query: DeliveryProbe): DeliveryInspection {
    const source = logEvidenceSource(providerFor(member));
    const unknown = (code: string): DeliveryInspection => ({ evidence: [{ source, verdict: "unknown", location: "none", code, complete: false, checkedAt: new Date().toISOString() }], finding: "unknown", receivedDeliveryIds: [], snapshot: null, quiescence: "unresolved" });
    if (providerFor(member) === "gemini") {
      // Antigravity CLI: 세션 기록 대신 훅 사건 파일을 본다. 그 팀장의 파일에서 봉투를 쓰기 직전의 자리 뒤만 읽으므로 대화 id 는 묻지 않는다
      // (첫 전달은 id 를 알기 전에 나간다). 표지가 있으면 받은 것이고, 없으면 모른다: '안 받았다'고 하지 않는다.
      if (query.cli !== "gemini" || query.backend !== "core" || query.identity.sessionGeneration !== member.sessionGeneration) return unknown("identity_changed");
      const read = readGeminiDeliveryEvidence({ eventsDir: this.geminiHookEvents, memberId: member.id, markers: query.markers, bundleMarker: query.bundleMarker, mark: query.baseline.hookMark });
      const allReceived = query.markers.length > 0 && query.markers.every((marker) => read.receivedDeliveryIds.includes(marker.deliveryId));
      return { evidence: [read.evidence], finding: allReceived ? "received" : "unknown", receivedDeliveryIds: read.receivedDeliveryIds, snapshot: null, quiescence: allReceived ? "settled" : "unresolved" };
    }
    const sessionId = query.identity.sessionId;
    if (query.cli !== providerFor(member) || query.backend !== "core" || !sessionId || sessionId !== member.sessionId || query.identity.sessionGeneration !== member.sessionGeneration) return unknown("identity_changed");
    const path = this.sessionLogPath(member, sessionId);
    if (!path) return unknown("file_missing");
    const baseline = query.baseline.logs.find((log) => log.path === path);
    const scan = () => readDeliveryEvidence({ cli: providerFor(member), home: this.providerHome(member), path, cwd: member.cwd, sessionId,
      sessionGeneration: query.identity.sessionGeneration, markers: query.markers, bundleMarker: query.bundleMarker, baseline, ...(query.channel ? { channel: query.channel } : {}),
      since: baseline ? undefined : query.baseline.capturedAt, cursor: this.goneEvidence.get(query.dispatchId) });
    let read = scan();
    if (read.evidence.code === "generation_changed" && this.goneEvidence.delete(query.dispatchId)) read = scan();
    // An envelope without a log baseline is read from the start, 4 MiB a piece. Bounded here; the next check continues.
    for (let pieces = 1; read.evidence.code === "scan_pending" && pieces < 8; pieces++) {
      if (read.cursor) this.goneEvidence.set(query.dispatchId, read.cursor);
      read = scan();
    }
    if (read.evidence.code === "scan_pending" && read.cursor) this.goneEvidence.set(query.dispatchId, read.cursor);
    else this.goneEvidence.delete(query.dispatchId);
    const allReceived = query.markers.length > 0 && query.markers.every((marker) => read.receivedDeliveryIds.includes(marker.deliveryId));
    const absent = read.evidence.complete && read.evidence.verdict === "absent" && !read.receivedDeliveryIds.length;
    return { evidence: [read.evidence], finding: allReceived ? "received" : absent ? "not_received" : "unknown", receivedDeliveryIds: read.receivedDeliveryIds, snapshot: null, quiescence: "settled" };
  }
  private async inspectLocked(member: RunnerMember, query: DeliveryProbe): Promise<DeliveryInspection> {
    const unknown = (code: string, finding: "unknown" | "wait" = "unknown"): DeliveryInspection => ({ evidence: [{ source: "transport", verdict: "unknown", location: "none", code, complete: false, checkedAt: new Date().toISOString() }], finding, receivedDeliveryIds: [], snapshot: null, quiescence: "unresolved" });
    const track = this.tracks.get(member.id);
    if (!track) return unknown("not_attached");
    this.assertMember(track, member);
    if (this.manualLease(member.id)) return unknown("manual_control", "wait"); // No provider record scan under lease.
    const terminal = await this.refresh(track);
    // Antigravity CLI 의 대화 id 는 전달 뒤에야 알게 되거나 바뀐다(봉투에는 없거나 옛 id 다). 그 증거는 팀장의 훅 사건 파일을 자리로 묶어 읽으므로
    // 터미널·대화 id 대신 같은 세션 세대인지만 본다. 받았다는 판정만 내므로 다른 터미널의 봉투여도 틀린 입력으로 이어지지 않는다.
    const sameSource = providerFor(member) === "gemini" ? query.identity.sessionGeneration === this.identity(track).sessionGeneration
      : this.sameIdentity(query.identity, this.identity(track)) || (!!query.identity.sessionId && query.identity.sessionId === track.sessionId);
    if (query.cli !== providerFor(member) || query.backend !== "core" || !sameSource) return unknown("identity_changed");
    const stored = this.deps.recoveryStore?.inputState(member.id).unresolvedDispatches ?? track.dispatches;
    const settledBefore = this.deps.recoveryStore?.getDispatch?.(query.dispatchId);
    const dispatch = stored.find((item) => item.dispatchId === query.dispatchId && item.wireSha256 === query.wireSha256) ??
      (settledBefore && settledBefore.memberId === member.id && settledBefore.wireSha256 === query.wireSha256 ? settledBefore : undefined);
    const barrier = dispatch && this.deps.quiescence?.(member.id, dispatch);
    const originalWrite = barrier?.originalWrite ?? (dispatch?.transportState === "accepted" ? "settled" : dispatch?.transportState === "rejected" ? "rejected" : "unresolved");
    const externalInput = barrier?.externalInput ?? null;
    let inputEpoch = track.epoch;
    let screen = (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text;
    this.validateTrack(track);
    if (track.epoch !== inputEpoch) return unknown("input_epoch_changed");
    // Antigravity CLI: 첫 전달 앞의 `/mcp`(primeGeminiMcp)가 연 MCP 관리 창이 남아 있다. 넣는 도중 서버가 다시 켜지면(배포·앱 업데이트) 봉투는 쓰기 결과를 모르는 채
    // 남고, 그 울타리 때문에 넣기(send)가 창을 닫기 전에 멈춘다. 창이 입력칸을 가려 입력칸이 '모름'이면 대표가 다시 보내기를 골라도 거절돼 대기열이 막혔다.
    // 그래서 복구 판정 전에 같은 규칙으로 닫고 다시 읽는다: 그 터미널에 아직 입력이 없었고(geminiMcp 가 done 이 아님), OSC 가 쉬는 중(idle)이고, 화면이 그 창일 때만
    // Esc 를 누른다. 승인 창·신뢰 창은 OSC 막힘이고 창으로 읽지 않으므로 키를 보내지 않는다.
    if (providerFor(member) === "gemini" && track.geminiMcp !== "done" && terminal.state === "live" && this.stateOf(track, terminal) === "idle" && this.methods.has("terminal.keys") && geminiMcpPanel(screen).open) {
      const closed = await this.closeGeminiMcpPanel(track, terminal, screen);
      screen = closed.screen;
      inputEpoch += closed.presses;
      if (track.epoch !== inputEpoch) return unknown("input_epoch_changed");
      // 관리 창이 떴다는 것은 `/mcp` 가 들어가 MCP 를 띄웠다는 뜻이다(primeGeminiMcp 가 창을 닫은 뒤와 같다).
      if (!geminiMcpPanel(screen).open) track.geminiMcp = "done";
    }
    const draft = composerDraft(providerFor(member), screen);
    const composer = draft === null ? "unknown" : draft === "" ? "empty" : dispatch && exactComposer(screen, providerFor(member)) === dispatch.wireText ? "matches" : "different";
    const state = this.stateOf(track, terminal);
    const status = terminal.state !== "live" ? "gone" : ["idle", "done", "working", "blocked"].includes(state || "") ? state as "idle" | "done" | "working" | "blocked" : "unknown";
    const snapshot: NonNullable<DeliveryInspection["snapshot"]> = { identity: this.identity(track), observedAt: track.observedAt, turn: terminal.turn ?? null, inputEpoch: track.epoch, ownership: "verified", status,
      blockedReason: status === "blocked" ? terminal.status?.kind === "permission" ? "permission" : "status_unknown" : null,
      leaseActive: false, mutation: "none", composer, originalWrite, externalInput };
    if (providerFor(member) === "gemini") {
      // Antigravity CLI: 수신 증거는 훅 사건 파일(봉투를 쓰기 직전의 자리 뒤의 PreInvocation 표지)뿐이다. 표지가 있으면 받은 것이다.
      // 없다는 것은 '안 받았다'는 근거가 아니어서(훅이 돌지 않았을 수 있다) 다시 넣기·제출만 하기로 이어지는 판정(not_received·draft_only)은 내지 않는다.
      const read = readGeminiDeliveryEvidence({ eventsDir: this.geminiHookEvents, memberId: member.id, markers: query.markers, bundleMarker: query.bundleMarker, mark: query.baseline.hookMark });
      const allReceived = query.markers.length > 0 && query.markers.every((marker) => read.receivedDeliveryIds.includes(marker.deliveryId));
      const screenEvidence: DeliveryEvidence = { source: "core_screen", verdict: composer === "unknown" ? "unknown" : "present", location: "composer", code: composer, complete: composer !== "unknown", checkedAt: new Date().toISOString() };
      return { evidence: [read.evidence, screenEvidence], finding: allReceived ? "received" : ["working", "blocked"].includes(status) ? "wait" : "unknown", receivedDeliveryIds: read.receivedDeliveryIds, snapshot, quiescence: originalWrite !== "unresolved" ? "settled" : "unresolved" };
    }
    const path = this.logPath(track);
    if (!path || !track.sessionId) return { ...unknown("session_unbound"), snapshot };
    const baseline = query.baseline.logs.find((log) => log.path === path);
    const scan = () => readDeliveryEvidence({ cli: providerFor(member), home: this.providerHome(member), path, cwd: member.cwd, sessionId: track.sessionId!,
      sessionGeneration: query.identity.sessionGeneration, markers: query.markers, bundleMarker: query.bundleMarker, baseline, ...(query.channel ? { channel: query.channel } : {}),
      since: baseline ? undefined : query.baseline.capturedAt, cursor: track.evidence.get(query.dispatchId) });
    let read = scan();
    // The cursor belongs to one exact question. A check that asks about fewer items of the envelope (they fall due
    // apart) is another question: without a fresh read every later check stayed generation_changed.
    if (read.evidence.code === "generation_changed" && track.evidence.delete(query.dispatchId)) read = scan();
    if (read.cursor) track.evidence.set(query.dispatchId, read.cursor);
    // An envelope without a log baseline (written by an older build) is read from the start. Keep reading in this
    // inspection, yielding between 4 MiB pieces, instead of one piece per 30 s check.
    for (let pieces = 1, started = Date.now(); read.evidence.code === "scan_pending" && pieces < 16 && Date.now() - started < (this.deps.evidenceScanMs ?? 250); pieces++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (this.closed || this.tracks.get(member.id) !== track || track.epoch !== inputEpoch || this.manualLease(member.id)) break;
      read = scan();
      if (read.cursor) track.evidence.set(query.dispatchId, read.cursor);
    }
    const settled = originalWrite !== "unresolved";
    const allReceived = query.markers.length > 0 && query.markers.every((marker) => read.receivedDeliveryIds.includes(marker.deliveryId));
    const completeAbsence = read.evidence.complete && read.evidence.verdict === "absent";
    // A write that ended without a receipt was not received when the whole log range since the send holds no record
    // of it, the composer is empty and the CLI's turn counter has not moved since the send. It used to stay unknown
    // forever (real restarts mid-send), fencing the member's whole queue until the member was removed.
    const untouched = query.baseline.turn !== null && (terminal.turn ?? null) === query.baseline.turn;
    const absentWrite = ["not_written", "rejected"].includes(originalWrite) || originalWrite === "settled" && barrier?.unconfirmed === true && untouched;
    const finding = allReceived ? "received" : ["working", "blocked"].includes(status) ? "wait" : completeAbsence && settled && externalInput === false && composer === "matches" ? "draft_only" : completeAbsence && absentWrite && externalInput === false && composer === "empty" ? "not_received" : "unknown";
    return { evidence: [read.evidence, { source: "core_screen", verdict: composer === "unknown" ? "unknown" : "present", location: "composer", code: composer, complete: composer !== "unknown", checkedAt: new Date().toISOString() }], finding, receivedDeliveryIds: read.receivedDeliveryIds, snapshot, quiescence: settled ? "settled" : "unresolved" };
  }
  async repairDelivery(member: RunnerMember, request: DeliveryRepair): Promise<SendResult> {
    let release: () => void;
    try { release = this.reserve(member.id); } catch { return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" }; }
    let attempted = false;
    const track = this.tracks.get(member.id);
    try {
      if (track?.compact && !["failed", "succeeded"].includes(track.compact.phase)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      if (!track || !this.deps.repair) return { ...unsupported("A durable delivery repair port and attached terminal are required"), deliveryEffect: "not_written" };
      const dispatch = this.deps.repair.load(member.id, request);
      if (!dispatch || dispatch.memberId !== member.id || dispatch.projectId !== member.projectId || dispatch.dispatchId !== request.dispatchId || createHash("sha256").update(dispatch.wireText).digest("hex") !== dispatch.wireSha256 || cleanText(dispatch.wireText) !== dispatch.wireText) return { ...unsupported("Stored delivery or reviewed recovery version changed"), deliveryEffect: "not_written" };
      const inspected = await this.inspectLocked(member, dispatch);
      const snapshot = inspected.snapshot;
      // Antigravity CLI 의 대화 id 는 첫 글이 들어간 뒤에야 알게 되고 터미널 안에서 바뀔 수도 있다(첫 전달의 봉투에는 id 가 없다). 복구 요청을 만든 뒤에
      // id 를 알아냈다는 것만으로 '세션이 바뀜'이라 하지 않는다: 세대와 터미널만 견준다(inspectLocked 의 sameSource 와 같다). Claude·Codex 는 그대로 세션 id 까지 견준다.
      if (!snapshot || request.expectedSessionGeneration !== snapshot.identity.sessionGeneration || (providerFor(member) !== "gemini" && request.expectedSessionId !== snapshot.identity.sessionId) || request.expectedTerminalId !== snapshot.identity.terminalId || request.expectedInputEpoch !== snapshot.inputEpoch || snapshot.externalInput !== false || snapshot.leaseActive || !["idle", "done"].includes(snapshot.status)) return { ok: false, reason: "input_busy", retryable: false, deliveryEffect: "not_written", detail: "Delivery identity, epoch or safe idle state changed" };
      if (inspected.receivedDeliveryIds.length) return { ...unsupported("User receipt already exists; reconcile delivery without input"), deliveryEffect: "not_written" };
      // The owner's explicit consent replaces the proof of absence, never the idle state or the empty composer.
      const consented = this.deps.quiescence?.(member.id, dispatch)?.riskApproved === true && inspected.finding === "unknown" && snapshot.composer === "empty";
      if (request.action === "resend" ? inspected.finding !== "not_received" && !consented : inspected.finding !== "draft_only" || !this.deps.submitKeyVerified || !this.methods.has("terminal.keys") || dispatch.submitAttempts !== 0) return { ...unsupported("No verified safe repair or submit-key barrier"), deliveryEffect: "not_written" };
      const final = await this.inspectLocked(member, dispatch);
      if (final.finding !== inspected.finding || final.receivedDeliveryIds.length || !final.snapshot || !["idle", "done"].includes(final.snapshot.status) || final.snapshot.inputEpoch !== request.expectedInputEpoch || this.manualLease(member.id)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      const latest = track.terminal;
      // This port revalidates recovery version, source revisions and cancellation,
      // then commits the one write attempt in the same synchronous transaction.
      if (!this.deps.repair.prepare(member.id, request, dispatch)) return { ...unsupported("Recovery version or source changed before repair"), deliveryEffect: "not_written" };
      this.validateTrack(track); this.bump(track); attempted = true; track.uncertain = true;
      if (request.action === "submit_only") {
        await this.call("terminal.keys", { terminal: latest.address, keys: ["enter"] }, this.sendTimeoutMs);
        return { ...unsupported("Submit key was sent once; await user-record evidence before further input"), deliveryEffect: "unknown" };
      }
      this.noteGeminiSent(track, dispatch.bundleMarker);
      // 어떤 입력이든 들어가면 agy 가 MCP 를 띄운다(primeGeminiMcp 가 더 할 일이 없다).
      track.geminiMcp = "done";
      // Same rule as send(): after any turn the CLI reports done until its next input, and core has no conditional for it.
      const result = await this.call<{ turn: number; started?: boolean }>("terminal.send", { terminal: latest.address, text: dispatch.wireText, ...(final.snapshot.status === "idle" ? { if: "idle" } : {}), force: false, wait: false }, this.sendTimeoutMs);
      if (!Number.isSafeInteger(result.turn)) throw new CoreError("protocol", "Invalid repair send receipt", true);
      this.hookShadow?.sent(member.id, providerFor(member), { sessionId: track.sessionId, text: dispatch.wireText });
      this.noteSentInput(track, latest.address, dispatch.wireText, "resend");
      track.pending = true;
      // The previous write was proved absent and this exact resend has a verified receipt.
      track.dispatches = track.dispatches.filter(item => item.dispatchId !== dispatch.dispatchId);
      track.controlUncertain = false; track.uncertain = track.dispatches.length > 0;
      return { ok: true, turn: result.turn, started: result.started ?? null, receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" } };
    } catch (error) {
      if (track && attempted) track.uncertain = true;
      return { ok: false, reason: "error", retryable: false, deliveryEffect: !attempted ? "not_written" : error instanceof CoreError ? error.deliveryEffect : "unknown", detail: error instanceof Error ? error.message : String(error) };
    } finally { release(); }
  }
  private saveCompact(track: Track, state: CoreCompactState): void {
    if (!this.deps.compactStore) throw new CoreError("unsupported", "Durable compact state port is required");
    this.deps.compactStore.save(track.member.id, state); track.compact = state;
  }
  /**
   * 문맥 압축 명령을 넣는다. Claude 는 '/compact <초점>'(400자 안), Codex·Antigravity CLI 는 맨 '/compact' 다.
   * Antigravity CLI(조사 parity/compact, 헤드리스 실측): 맨 '/compact' 는 요약(CHECKPOINT)만 쓰고 멈춘다. '/compact <글>' 은 압축한 뒤 그 글을 새 지시로
   * 답한다(문서·실측) — IAMCEO 의 초점 글('이어갈 일: …')을 붙이면 팀장이 그것을 지시로 받아 일을 시작하므로 붙이지 않는다. 표지·실행 선호 줄도 앞에
   * 붙이지 않는다("Only a leading /compact triggers compaction"). 끝은 대화 기록의 CHECKPOINT 줄로 판정한다(observeCompactBoundary).
   * 답이 하나도 없는 대화에는 넣지 않는다: 헤드리스에서는 '/compact' 를 보통 글처럼 모델에 보낸 뒤(도구 실행까지) 압축했다.
   * Gemini 1.5.14 실측(agy-real compact): 붙여 넣은 '/compact' + Enter(서버와 같은 길)가 메뉴에 먹히지 않고 곧바로 압축으로 들어갔다. 압축 중에는
   * 지난 입력 상자 '> /compact' 밑에 '⣷  Compacting conversation… (0s · esc to cancel)' 가 붙고 입력칸은 빈 칸, OSC 는 working 이다('중단'의 Esc 가 간다).
   * 끝나면 OSC done(msg 'Task complete'), Stop 훅 TERMINAL_CUSTOM_HOOK, transcript.jsonl 에 CHECKPOINT 줄이 생긴다.
   * UNVERIFIED-INTERACTIVE(Gemini): 대화형에서 답 없는 대화의 'Nothing to compact yet.'(문서)이 어디에 보이는지, 압축 중 Esc 뒤의 화면('Compaction cancelled…')과
   * 입력칸에 '/compact' 가 되돌아오는지(되돌아오면 전달이 입력칸 글로 막힌다: clearCompactDraft 는 지금 Claude 만 지운다)는 아직 보지 못했다.
   */
  async compact(member: RunnerMember, focus: string, _opts: StartOpts): Promise<SendResult> {
    const provider = providerFor(member);
    let release: () => void;
    try { release = this.reserve(member.id); } catch { return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" }; }
    let attempted = false;
    const track = this.tracks.get(member.id);
    try {
      if (!track || !track.sessionId || member.sessionGeneration === undefined || !this.deps.compactStore) return { ...unsupported("Compact requires an attached native session, generation and durable state port"), deliveryEffect: "not_written" };
      this.assertMember(track, member);
      // 뒤 작업만 남은 Claude 를 압축하면 끝을 확인할 수 없다(core 가 working 이다). 그 작업이 끝난 뒤에 한다.
      if (this.manualLease(member.id) || this.isBusy(member.id) || this.claudeLingers(track)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      const terminal = await this.refresh(track);
      if (this.claudeLingers(track, terminal)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      // After any turn core reports "done" until the next input, so "idle only" meant a compact requested after the
      // first turn never ran and fenced the member's queue forever (real 2026-11-07 run). Use the same rule as a
      // normal delivery: idle is sent with the core-side if:"idle" guard, done after the same client-side checks.
      if (terminal.state !== "live" || !["idle", "done"].includes(this.stateOf(track, terminal) || "")) return { ok: false, reason: "blocked", retryable: true, deliveryEffect: "not_written", detail: "Compact requires an idle or finished CLI" };
      // Antigravity CLI 가 로그인·첫 설정에서 막혀 있으면 아무것도 넣지 않는다(쉬는 중 보고가 아니라 위에서 이미 걸리지만, 보고 모양이 바뀌어도 키가 가지 않게).
      if (provider === "gemini" && geminiSetupBlocked(terminal.status)) return { ok: false, reason: "blocked", retryable: true, deliveryEffect: "not_written", detail: "Antigravity CLI is waiting for sign-in or first-run setup" };
      let shown = await this.screen(member);
      if (provider === "gemini" && geminiLimitMenu(shown)) {
        const closed = await this.closeLimitMenu(track);
        if (!closed.ok) return { ok: false, reason: "input_busy", retryable: true, deliveryEffect: "not_written", detail: closed.note };
        shown = closed.screen;
      }
      const { screen, draft } = await this.settledDraft(track, terminal, shown);
      const epoch = track.epoch;
      // Gemini: 입력칸 판독(geminiDraft)은 1.5.14 실측 화면 기준이다(tests/fixtures/cli/gemini/1.5.14). 빈 칸으로 읽힐 때만 넣는다(모르면 null → 넣지 않는다).
      if (draft !== "") return { ok: false, reason: "input_busy", retryable: true, deliveryEffect: "not_written" };
      const home = this.providerHome(member);
      const path = provider === "gemini" ? this.geminiTranscript(track) : this.logPath(track);
      if (!path) return { ...unsupported("Native session log is unavailable"), deliveryEffect: "not_written" };
      const root = provider === "claude" ? join(home, "projects") : provider === "gemini" ? geminiTranscriptRoot(home) : join(home, "sessions");
      if (provider === "gemini" && geminiHasModelResponse(home, track.sessionId) !== true) return { ...unsupported("Nothing to compact yet: the Antigravity conversation has no model response"), deliveryEffect: "not_written" };
      const baseline = compactLogBaseline(root, path);
      if (!baseline) return { ...unsupported("Compact log baseline is incomplete"), deliveryEffect: "not_written" };
      const current = await this.refresh(track);
      const currentState = this.stateOf(track, current);
      if (current.state !== "live" || !["idle", "done"].includes(currentState || "") || track.epoch !== epoch || this.manualLease(member.id) || !readJsonlRange(root, path, baseline, { maxBytes: 0 }).complete) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      // The read above may have been shared with the poller and so outlived this attempt's deadline. Once the caller
      // gave up (stage limit) nothing is persisted or written: it has already recorded this attempt as not started.
      this.validateTrack(track);
      // 훅 사건 파일의 지금 끝. startedAt 보다 먼저 읽어, 이 자리 뒤의 줄은 모두 압축 명령을 넣기로 한 뒤에 덧붙은 것이다.
      // Antigravity CLI 는 자기 사건 파일(run/gemini-events)의 자리다(PreInvocation compact → Stop TERMINAL_CUSTOM_HOOK, geminiCompactEndHook).
      const hookMark = provider === "claude" ? (this.hookEvents ? hookEventsMark(this.hookEvents, member.id) : null)
        : provider === "gemini" ? (this.geminiHookEvents ? hookEventsMark(this.geminiHookEvents, member.id) : null) : undefined;
      // real-cli-2 P6: Claude 의 명령은 400자 안으로 자른다(긴 붙여넣기는 슬래시 명령이 되지 않는다). 잘린 그 글이 넣는 글이고 command 로 저장된다.
      const command = provider === "claude" ? claudeCompactCommand(focus) : "/compact";
      this.saveCompact(track, { id: crypto.randomUUID(), phase: "sending", startedAt: Date.now(), cursor: null, baseline: { path, fileIdentity: baseline.fileIdentity, offset: baseline.offset,
        sessionId: track.sessionId, terminalId: current.address, generation: member.sessionGeneration, turn: current.turn ?? null, model: member.model },
        ...(hookMark !== undefined ? { hookMark } : {}), command });
      this.bump(track); track.pending = true; attempted = true;
      const result = await this.call<{ turn: number; started?: boolean }>("terminal.send", { terminal: current.address, text: command, ...(currentState === "idle" ? { if: "idle" } : {}), force: false, wait: false }, this.sendTimeoutMs);
      if (provider === "gemini") track.geminiMcp = "done";
      if (!Number.isSafeInteger(result.turn)) throw new CoreError("protocol", "Invalid compact receipt", true);
      this.saveCompact(track, { ...track.compact!, phase: "running" });
      return { ok: true, started: result.started ?? null, turn: result.turn };
    } catch (error) {
      if (track?.compact && attempted) {
        const uncertain = !(error instanceof CoreError) || error.uncertain;
        track.uncertain ||= uncertain;
        if (!uncertain) track.pending = false;
        const next: CoreCompactState = { ...track.compact, phase: uncertain ? "uncertain" : "failed" };
        track.compact = next; // Preserve in-memory fence even when persistence fails after input.
        try { this.saveCompact(track, next); } catch { track.uncertain = true; track.controlUncertain = true; track.screenFence = null; }
      }
      return { ok: false, reason: "error", retryable: false, deliveryEffect: !attempted ? "not_written" : error instanceof CoreError ? error.deliveryEffect : "unknown", detail: error instanceof Error ? error.message : String(error) };
    } finally { release(); }
  }
  private async checkCompact(track: Track): Promise<void> {
    let operation = track.compact!;
    const state = track.terminal.status?.state;
    const resolution = operation.manualResolution;
    if (operation.phase === "uncertain" && resolution && track.terminal.state === "live") {
      if (["working", "blocked"].includes(state || "") && !resolution.unsettled) {
        this.saveCompact(track, { ...operation, manualResolution: { ...resolution, unsettled: true } });
        operation = track.compact!;
      }
      if (["idle", "done"].includes(state || "") && (resolution.unsettled || resolution.turn !== null && (track.terminal.turn ?? -1) > resolution.turn)) {
        this.saveCompact(track, { ...operation, phase: "failed", reason: "user_resolved" });
        track.pending = false; track.controlUncertain = false; track.uncertain = track.dispatches.length > 0;
        this.event(track, { type: "activity", memberId: track.member.id, kind: "system", text: textRef("activity.compact_wait_released"), runId: operation.id });
        return;
      }
    }
    if (this.manualLease(track.member.id) || operation.phase === "sending") return;
    const settled = track.terminal.state === "live" && ["idle", "done"].includes(state || "");
    const result = observeCompactBoundary({ cli: providerFor(track.member), home: this.providerHome(track.member), cwd: track.member.cwd, baseline: operation.baseline,
      current: { sessionId: track.sessionId!, generation: track.member.sessionGeneration ?? -1, terminalId: track.terminal.address, turn: track.terminal.turn ?? null, model: track.member.model },
      settled, providerError: state === "error", cursor: operation.cursor });
    // 세션 기록에 경계가 없어도(기록 모양이 바뀜, 읽지 못함) CLI 가 압축 끝을 훅으로 알렸고 쉬고 있으면 끝난 것이다. 시간만으로는 닫지 않는다.
    const hook = result.outcome !== "succeeded" && state !== "error" && settled && this.compactEndHook(track, operation, result.code);
    if (result.outcome === "succeeded" || hook) {
      this.saveCompact(track, { ...operation, cursor: result.cursor, phase: "succeeded", ...(hook ? { evidence: "hook" as const } : {}) });
      if (hook) console.warn(`[hooks] ${track.member.id}: 세션 기록에서 압축 경계를 확인하지 못했지만(${result.code}) 압축 끝 훅과 쉬는 CLI 로 압축을 닫았습니다`);
      track.pending = false; track.controlUncertain = false; track.uncertain = track.dispatches.length > 0; track.endedTurn = Math.max(track.endedTurn, track.terminal.turn ?? 0);
      this.event(track, { type: "compacted", memberId: track.member.id, runId: operation.id });
      // 압축 뒤 스스로 연 턴이 도는 채로 닫았다. 서버는 압축 끝을 쉬는 중으로 적으므로 이 관측에서 '일하는 중'을 다시 알린다.
      if (!settled) track.statusKey = "";
      // Post-compact usage is collected by the next fresh provider sample; never emit 0%.
    } else if (result.outcome === "nothing" && state !== "error") {
      // real-cli-3 곁 문제: Claude 가 압축할 것이 없다고 끝냈다(기록에 그 출력, CLI 는 쉰다). 10분 기다릴 것 없이 곧바로 닫고 전달을 잇는다.
      // 대표에게 막힘을 보내지 않는다(결과 모름이 아니다). '중단'이 아니므로 P5 의 한 줄 표시도 만들지 않는다(그 기록에는 명령·출력 줄이 다 있다).
      this.saveCompact(track, { ...operation, cursor: result.cursor, phase: "failed", reason: "nothing_to_compact" });
      track.pending = false; track.controlUncertain = false; track.uncertain = track.dispatches.length > 0; track.endedTurn = Math.max(track.endedTurn, track.terminal.turn ?? 0);
      this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef("activity.compact_nothing"), eventKey: `compact_nothing:${operation.id}` });
    } else if (state === "error") {
      this.saveCompact(track, { ...operation, cursor: result.cursor, phase: "failed" });
      track.pending = false; track.controlUncertain = false; track.uncertain = track.dispatches.length > 0;
      track.lastError = providerFor(track.member) === "gemini" ? geminiTurnErrorText({ oscMsg: track.terminal.status?.msg }) : track.terminal.status?.msg || "CLI reported a compact error";
      this.event(track, { type: "activity", memberId: track.member.id, kind: "error", text: "CLI reported that context compaction failed", runId: operation.id });
    } else if (Date.now() - operation.startedAt >= (this.deps.compactTimeoutMs ?? 600_000) || result.outcome === "unknown") {
      // 넣은 것이 확인된(running) 압축이 여기서 '결과 모름'이 되면 완료를 확인하지 못한 것이다. 예전에는 저장소가 모든 uncertain 을
      // send_uncertain(넣기가 불확실)으로 적어, 넣기는 성공한 2026-11-15 압축도 그렇게 보였다.
      this.saveCompact(track, { ...operation, cursor: result.cursor, phase: "uncertain", ...(operation.phase === "running" ? { reason: "completion_timeout" as const } : {}) }); track.uncertain = true;
    } else operation.cursor = result.cursor;
  }
  /**
   * 이 압축의 끝을 알리는 훅이 왔는가. 같은 팀장(사건 파일), 압축을 넣은 그 세션·세대·터미널이 지금 것과 같고, 압축을 넣기 직전의 사건 파일 자리
   * (hookMark) 뒤에 덧붙은, 넣은 뒤(startedAt 이후) 시각의 PostCompact(manual)·SessionStart(compact) 기록이어야 한다(isCompactEndHook).
   * 자리로 묶으므로 압축 전에 미리 넣어 둔 줄(앞으로의 시각을 적은 것 포함)·앞선 압축의 훅은 시계와 상관없이 근거가 아니다. 자리를 모르던 서버가
   * 넣은 압축(hookMark 없음)은 처음부터 읽되 지금보다 뒤 시각의 줄은 버린다. 사건 폴더·파일이 이 사용자 것이 아니거나 남이 쓸 수 있으면 읽지 않는다.
   * Antigravity CLI 는 자기 훅 기록으로 따로 본다(geminiCompactEndHook). Codex 에는 훅이 없다. 정착한 CLI(쉼·끝남)는 부르는 쪽이 따로 요구한다.
   */
  private compactEndHook(track: Track, operation: CoreCompactState, code: string): boolean {
    if (providerFor(track.member) === "gemini") return this.geminiCompactEndHook(track, operation, code);
    if (!this.hookEvents || providerFor(track.member) !== "claude" || ["session_changed", "session_conflict"].includes(code)) return false;
    const { baseline, hookMark } = operation;
    if (hookMark !== undefined && !isHookEventsMark(hookMark)) return false; // 넣을 때 자리를 읽지 못했거나 저장값이 망가졌다.
    if (!track.sessionId || baseline.sessionId !== track.sessionId || baseline.generation !== (track.member.sessionGeneration ?? -1) || baseline.terminalId !== track.terminal.address) return false;
    let watch = track.compactHook;
    if (!watch || watch.id !== operation.id) {
      try { watch = track.compactHook = { id: operation.id, reader: new HookEventReader(this.hookEvents, track.member.id, undefined, hookMark), seen: false }; }
      catch { return false; }
    }
    if (watch.seen) return true;
    if (!hookEventsTrusted(this.hookEvents, track.member.id)) return false;
    let records: ReturnType<HookEventReader["read"]>["records"];
    try { records = watch.reader.read().records; } catch { return false; }
    const until = hookMark === undefined ? Date.now() : Number.POSITIVE_INFINITY;
    watch.seen = records.some(record => isCompactEndHook(record, baseline.sessionId, operation.startedAt, until));
    return watch.seen;
  }
  /**
   * Antigravity CLI 의 압축 끝 훅: 압축을 넣기 직전의 사건 파일 자리(hookMark) 뒤, 넣은 뒤 시각의, 같은 대화의 PreInvocation(compact: 맨 '/compact' 를 받음)
   * 다음 Stop(TERMINAL_CUSTOM_HOOK). 헤드리스 실측: 맨 /compact 는 PreInvocation 한 번 뒤 PostInvocation 없이 Stop TERMINAL_CUSTOM_HOOK 으로 끝났다(5번 모두).
   * 1.5.14 대화형 실측(agy-real fixtures hooks.jsonl)도 같다: PreInvocation(lastUserInput '/compact') 다음 Stop(TERMINAL_CUSTOM_HOOK). 대화 기록의 CHECKPOINT 를
   * 읽지 못할 때만 쓰는 둘째 근거다.
   */
  private geminiCompactEndHook(track: Track, operation: CoreCompactState, code: string): boolean {
    if (!this.geminiHookEvents || ["session_changed", "session_conflict"].includes(code)) return false;
    const { baseline, hookMark } = operation;
    if (!isHookEventsMark(hookMark)) return false;
    if (!track.sessionId || baseline.sessionId !== track.sessionId || baseline.generation !== (track.member.sessionGeneration ?? -1) || baseline.terminalId !== track.terminal.address) return false;
    let watch = track.geminiCompactHook;
    if (!watch || watch.id !== operation.id) {
      try { watch = track.geminiCompactHook = { id: operation.id, reader: new HookFileReader(this.geminiHookEvents, track.member.id, parseGeminiHookLine, undefined, hookMark), received: false, seen: false }; }
      catch { return false; }
    }
    if (watch.seen) return true;
    if (!hookEventsTrusted(this.geminiHookEvents, track.member.id)) return false;
    let records: GeminiHookRecord[];
    try { records = watch.reader.read().records; } catch { return false; }
    for (const record of records) {
      if (record.conversationId !== baseline.sessionId || record.at < operation.startedAt) continue;
      if (record.event === "PreInvocation") watch.received = record.compact === true;
      else if (record.event === "Stop" && watch.received && record.reason === "TERMINAL_CUSTOM_HOOK") watch.seen = true;
    }
    return watch.seen;
  }
  /** Antigravity CLI 의 대화 기록 파일(<홈>/brain/<대화 id>/…/transcript.jsonl). 대화 id 를 모르거나 파일이 없으면(기록 뿌리 밖·링크 포함) null. */
  private geminiTranscript(track: Track): string | null {
    if (!track.sessionId) return null;
    const home = this.providerHome(track.member);
    const path = geminiTranscriptPath(home, track.sessionId);
    return path && providerLogPath(geminiTranscriptRoot(home), path) ? path : null;
  }
  async setParallel(member: RunnerMember, on: boolean, opts: StartOpts): Promise<SendResult> {
    if (providerFor(member) === "codex") {
      // Codex has native subagents, not Claude's Ultracode switch. Its capability
      // stays enabled; this preference is added explicitly to each next task.
      this.parallelPreferences.set(member.id, on);
      return { ok: true };
    }
    if (providerFor(member) === "gemini") {
      // Antigravity CLI 도 Codex 처럼 다룬다: Claude 의 `/effort ultracode` 를 치지 않고, 선호만 적어 두었다가 다음 입력 앞에 붙인다.
      this.parallelPreferences.set(member.id, on);
      return { ok: true };
    }
    const command = `/effort ultracode ${on ? "on" : "off"}`;
    const sent = await this.send(member, command, opts);
    if (!sent.ok) return sent;
    const deadline = Date.now() + 5000;
    const word = on ? "on" : "off";
    while (Date.now() < deadline && !this.closed) {
      this.operation.getStore()?.signal.throwIfAborted();
      const screen = await this.screen(member).catch(() => "");
      const index = screen.lastIndexOf(command);
      if (index >= 0 && screen.slice(index + command.length).split("\n").some((line) => new RegExp(`^\\W*ultracode ${word}\\b`, "i").test(line))) {
        const track = this.tracks.get(member.id);
        if (track) track.pending = false;
        return { ok: true };
      }
      await Bun.sleep(150);
    }
    return { ...unsupported(`The command was delivered, but Ultracode ${word} was not confirmed; inspect the terminal before retrying`), deliveryEffect: "unknown" };
  }
  async applyConfig(member: RunnerMember, opts: StartOpts): Promise<SendResult> {
    const track = this.tracks.get(member.id);
    if (!track) return { ok: false, reason: "gone", retryable: false };
    if (this.manualLease(member.id)) return { ok: false, reason: "input_busy", retryable: true, detail: "Manual terminal control is active" };
    // 뒤 작업만 남은 Claude·백그라운드 터미널이 남은 Codex 를 다시 열면 그 작업이 끝난다. 그 작업이 끝난 뒤에 맞춘다.
    if (this.isBusy(member.id) || this.claudeLingers(track) || this.codexIdleTerminals(track) !== null || this.sending.has(member.id) || this.configuring.has(member.id)) return { ok: false, reason: "busy", retryable: true };
    const sessionId = track.sessionId || member.sessionId;
    if (!sessionId) return unsupported(providerFor(member) === "gemini" ? "Antigravity conversation id is unknown; explicitly start a fresh session" : "Native Codex session id is unknown; use the CLI /model menu or explicitly start a fresh session");
    const release = this.reserve(member.id);
    this.configuring.add(member.id);
    try {
      const terminal = await this.refresh(track);
      if (this.claudeLingers(track, terminal) || this.codexIdleTerminals(track, terminal) !== null) return { ok: false, reason: "busy", retryable: true };
      if (!["idle", "done"].includes(this.stateOf(track, terminal) || "")) return { ok: false, reason: "blocked", retryable: true };
      const screen = await this.screen(member), draft = (await this.settledDraft(track, terminal, screen)).draft ?? await this.uncover(track, terminal, screen, member, true);
      if (draft !== "") return { ok: false, reason: "input_busy", retryable: false, detail: "Configuration reload requires an identifiable empty composer; the user draft is preserved" };
      const resumed = { ...member, sessionId, paneId: null };
      providerLaunch(resumed, { ...opts, resume: true }, this.options); // Validate before stopping.
      await this.stopLocked(member, { whileWorking: false });
      await this.startLocked(resumed, { ...opts, resume: true });
      return { ok: true };
    } catch (error) { return unsupported(error instanceof Error ? error.message : String(error)); }
    finally { this.configuring.delete(member.id); release(); }
  }
  private async owned(member: RunnerMember): Promise<CoreTerminal> {
    const track = this.tracks.get(member.id);
    if (track) { this.assertMember(track, member); return this.refresh(track); }
    const address = this.tracks.get(member.id)?.terminal.address || member.paneId;
    if (!address) throw new CoreError("not_found", "No core terminal for member", false, "rejected", undefined, "core_terminal_missing");
    const terminal = await this.call<CoreTerminal>("terminal.get", { terminal: address });
    if (!this.owns(terminal, member)) throw new CoreError("conflict", "Refusing to control a core terminal without matching IAMCEO ownership labels");
    return terminal;
  }
  async interrupt(member: RunnerMember, why: InterruptReason = "owner"): Promise<void> {
    const release = this.reserve(member.id);
    try {
      const terminal = await this.owned(member);
      const track = this.tracks.get(member.id);
      // 0.2.7 배포 전 확인(real-cli P4): 멈출 턴이 없는(쉬는) CLI 에는 멈춤 키를 보내지 않는다. 쉬는 Codex 에 Esc 가 가면 'esc again to edit previous
      // message' 가 남아 입력칸을 알아보지 못하고, 한 번 더 가면 기록 보기(rewind) 화면에 들어가 전달이 멈췄다(Claude 도 빈 입력칸에서 Esc 두 번은 되감기 창이다).
      if (track && this.noTurnToStop(track, terminal)) {
        if (track.compact && !["failed", "succeeded"].includes(track.compact.phase)) {
          // 압축 확인 안내(chat.compact_unconfirmed)를 보고 누른 '중단': CLI 는 이미 쉬므로 키 없이 그 미확정 압축을 닫는다
          // (예전에는 Esc 를 보내고 core 가 stopped 로 쉬는 중을 확인했다. 근거는 같은 core 상태다).
          this.saveCompact(track, { ...track.compact, phase: "failed" }); track.pending = false; track.controlUncertain = false; track.uncertain = track.dispatches.length > 0;
          return;
        }
        throw new CoreError("no_turn", "No turn to stop: the CLI is idle", false, "not_written");
      }
      // Antigravity CLI 가 로그인·첫 설정(약관·데이터 수집 동의)에서 기다리는 중이면 멈출 턴이 없다. 멈춤 키(Esc)는 그 동의 창에 대한 답이 될 수 있다:
      // 이 화면에는 서버가 어떤 키도 보내지 않는다(사람이 이 Mac 의 터미널에서 끝낸다).
      if (providerFor(member) === "gemini" && terminal.state === "live" && geminiSetupBlocked(terminal.status)) throw new CoreError("no_turn", "No turn to stop: Antigravity CLI is waiting for sign-in or first-run setup in its own terminal", false, "not_written");
      // 폴더 신뢰 창도 같다(1.5.14 실측: 도구 승인과 같은 blocked·permission 으로 알린다). 그 창의 Esc 는 'No, exit' 일 수 있다: 대표가 터미널에서 답한다.
      // 보고 글로 못 가리는 경우(글이 바뀜)를 위해 막힘이면 화면도 읽어 본다.
      if (providerFor(member) === "gemini" && terminal.state === "live") {
        const screen = terminal.status?.state === "blocked" || !terminal.status ? await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 }).then(r => r.text, () => null) : null;
        if (geminiFolderTrust(terminal.status, screen)) throw new CoreError("no_turn", "No turn to stop: Antigravity CLI is asking whether to trust this folder in its own terminal", false, "not_written");
        // 그 밖에도 멈출 턴이 확실할 때만 보낸다(gemini-screen.ts geminiTurnToStop): 상태 보고가 아직 없거나 무엇을 묻는지 모르는 막힘이면
        // 그 화면이 동의 창일 수 있다(agy 가 문구를 바꾸거나 보고가 늦어도 키가 가지 않게).
        if (!geminiTurnToStop(terminal.status, !!track?.pending, screen)) throw new CoreError("no_turn", "No turn to stop: Antigravity CLI is not in a turn that an interrupt key can stop", false, "not_written");
      }
      if (track) this.bump(track);
      if (track && member.kind === "secretary") track.secretaryStopSent = true;
      // 0.3.1 4차 확인(새 문제 1): Claude 2.1.353 은 아직 답을 내지 않은 턴을 멈추면 그 턴의 입력을 입력칸에 되살린다(긴 글은 '[Pasted text #N +M lines]').
      // 그 글이 IAMCEO 가 넣은 것이면 다음 넣기 때 지우도록 적어 둔다(clearStoppedDraft). 압축 명령은 clearCompactDraft 가 따로 다룬다.
      // 멈춤 키보다 먼저 적는다: core 가 3초 안에 확인하지 못한 뒤(still_working) 늦게 멈춰도 알아본다. 멈추지 않고 끝나면 다음 전달이 치운다.
      const sent = track && !(track.compact && !["failed", "succeeded"].includes(track.compact.phase)) ? this.lastInput(track, terminal) : null;
      if (track && sent) this.saveStopped(track, { ...this.stoppedState(track), stopped: { ...sent, why, keyed: false } });
      const result = await this.call<{ outcome: string }>("terminal.interrupt", { terminal: terminal.address, timeout: 3 }, 6000);
      if (!["stopped", "exited"].includes(result.outcome)) throw new CoreError("not_stopped", `CLI interrupt outcome: ${result.outcome}`);
      // 이미 끝난 압축(이 터미널에서 앞서 끝난 것)은 건드리지 않는다. 다음 압축이 예약돼 있으면 그 저장이 409 로 거절돼, 턴은 멈췄는데 '중단'이 실패로 보였다.
      if (track?.compact && !["failed", "succeeded"].includes(track.compact.phase)) { this.saveCompact(track, { ...track.compact, phase: "failed" }); track.pending = false; track.controlUncertain = false; track.uncertain = track.dispatches.length > 0; }
    } finally { release(); }
  }
  /**
   * 0.3.2 점검: 글은 받았지만(paste+Enter) CLI 가 끝내 턴을 열지 않은 입력을 놓는다. 턴 번호가 오르지 않아 pending 이 풀리지 않고, 시간으로 끝내지 않는 것이
   * 원칙이라 대표가 '중단'을 눌렀을 때만 부른다. core 가 쉬는 중이고 그 뒤로 끝난 턴이 없을 때만 놓고 true. 넣은 글이 입력칸에 남아 있으면 다음 넣기가 지우고 다시 싣는다.
   */
  async releaseUnstarted(member: RunnerMember): Promise<boolean> {
    const track = this.tracks.get(member.id);
    if (!track?.pending || this.sending.has(member.id) || track.completing || track.uncertain || track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return false;
    const terminal = await this.refresh(track);
    if (terminal.state !== "live" || !["idle", "done"].includes(this.stateOf(track, terminal) ?? "") || (terminal.turn ?? 0) > track.endedTurn) return false;
    const sent = this.lastInput(track, terminal);
    if (sent && !this.stoppedState(track).stopped) this.saveStopped(track, { ...this.stoppedState(track), stopped: { ...sent, why: "owner", keyed: false } });
    track.pending = false; this.bump(track);
    return true;
  }
  /**
   * 0.2.7 배포 전 확인(P4): 이 CLI 에 멈출 턴이 없는가. core 가 쉬는 중(idle·done·error)을 알리거나(Claude 의 뒤 작업만 남은 끝난 턴도 done 이다),
   * core 는 working 이지만 Codex 의 턴은 끝났고 백그라운드 터미널만 남았다(codexBackground). 방금 넣은 입력이 아직 턴을 열지 않았거나(pending)
   * 승인 창(blocked)·상태를 모르는 CLI 는 지금처럼 멈춤 키를 보낸다. 미확정 압축은 확인될 때까지 pending 이지만, 그동안 core 가 쉬는 중을 알리면
   * 도는 압축이 없다(압축 턴은 working 이다): 압축 확인 안내의 '중단'에 키를 보내면 쉬는 Codex 가 'esc again' 상태로 남아 다음 전달이 막혔다.
   */
  private noTurnToStop(track: Track, terminal: CoreTerminal): boolean {
    const compacting = !!track.compact && !["failed", "succeeded"].includes(track.compact.phase);
    if (terminal.state !== "live" || track.terminal !== terminal || track.completing || track.pending && !compacting) return false;
    const state = this.stateOf(track, terminal);
    if (["idle", "done", "error"].includes(state ?? "")) return true;
    return state === "working" && !!this.codexWatch.get(track)?.state;
  }
  /**
   * 입력칸을 비우는 ctrl+c 를 눌러도 되는가: 대표가 터미널을 쥐지 않았고, 쉬는 중이고, 뒤 작업이 없다(일하는 턴에 누르면 그 턴이 끊긴다).
   * byOwner(대표가 고른 '지우고 이어서')는 core 가 error 로 알린 끝난 턴에서도 된다(12-29 라이브: 인터넷이 끊겨 오류로 끝난 PM 에게 두 번 모두 듣지 않았다). 서버가 스스로 지울 때는 하지 않는다.
   * core 에게는 working 인데 Claude 의 근거로만 끝난 턴(claudeQuiet)은 넣지 않는다.
   */
  private canClearInput(track: Track, terminal: CoreTerminal, byOwner = false): boolean {
    return !this.manualLease(track.member.id) && this.methods.has("terminal.keys") && !this.claudeLingers(track, terminal)
      && (["idle", "done"].includes(this.stateOf(track, terminal) ?? "") || byOwner && terminal.status?.state === "error");
  }
  /** 0.4.0(S12, A-8): Claude 입력칸에 남은 글을 읽는다. 키를 누르지 않는다. 비었으면 "empty", 지금 읽을 수 없으면(직접 조작 중·승인 창·연결 끊김) null. */
  async unsentDraft(member: RunnerMember): Promise<UnsentDraft | "empty" | null> {
    const track = this.tracks.get(member.id);
    if (!track || providerFor(track.member) !== "claude" || this.manualLease(member.id)) return null;
    this.assertMember(track, member);
    const terminal = await this.refresh(track);
    return terminal.state === "live" ? this.readUnsent(terminal) : null;
  }
  private async readUnsent(terminal: CoreTerminal): Promise<UnsentDraft | "empty" | null> {
    const text = inputText((await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text);
    // 칸 너비로 접힌 줄은 창 크기에 따라 달라지므로 공백을 빼고 견준다.
    return text ? { terminalId: terminal.address, text, hash: createHash("sha256").update(text.replace(/\s+/g, "")).digest("hex") } : text === "" ? "empty" : null;
  }
  /**
   * 0.4.0(S12, A-8): 대표가 카드에서 지우라고 한 글을 지운다. 화면을 다시 읽어 그 글 그대로일 때만 ctrl+c 를 한 번 누른다. 결과를 모르면 다시 누르지 않는다
   * (빈 칸의 두 번째 ctrl+c 는 Claude 를 끝낼 수 있다). busy: 지금은 누를 수 없다(일하는 중·직접 조작·뒤 작업·읽을 수 없는 화면·지우면 되살릴 수 없는 글). 키는 가지 않았다.
   */
  async clearDraft(member: RunnerMember, expected: { terminalId: string; hash: string }): Promise<ClearDraftResult> {
    let release: () => void;
    try { release = this.reserve(member.id); } catch { return "busy"; }
    try {
      const track = this.tracks.get(member.id);
      if (!track || providerFor(track.member) !== "claude") return "changed";
      this.assertMember(track, member);
      if (this.configuring.has(member.id) || track.pending || track.uncertain || track.completing || track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return "busy";
      const terminal = await this.refresh(track);
      if (terminal.state !== "live" || terminal.address !== expected.terminalId) return "changed";
      if (!this.canClearInput(track, terminal, true)) return "busy";
      const { epoch } = track, draft = await this.readUnsent(terminal);
      if (!draft) return "busy";
      if (draft === "empty" || draft.hash !== expected.hash) return "changed";
      if (!draftKeepable(draft.text)) return "busy";
      this.validateTrack(track);
      if (track.terminal !== terminal || track.epoch !== epoch || !this.canClearInput(track, terminal, true)) return "busy";
      this.bump(track);
      try { await this.call("terminal.keys", { terminal: terminal.address, keys: ["ctrl+c"] }, this.sendTimeoutMs); }
      catch (error) { return error instanceof CoreError && !error.uncertain ? "busy" : "unknown"; }
      for (let read = 0; read < 10; read++) {
        if (read) await Bun.sleep(100);
        try {
          const screen = (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text, left = inputText(screen);
          if (left === "") return "cleared";
          // 글은 그대로인데 Claude 가 '빈 칸에서 눌렀다'고 답했다: 친 글이 아니라 새 CLI 판의 모르는 안내 문구다.
          if (left === draft.text && clearedNothing(screen)) { noteInputHint(draft.text); return "hint"; }
        } catch { return "unknown"; }
      }
      return "unknown";
    } finally { release(); }
  }
  /**
   * 0.2.7 배포 전 확인(real-cli P3): Claude 2.1.323 은 도는 압축을 Esc 로 끊으면 끊긴 명령('/compact 이어갈 일: …')을 입력칸에 되돌린다. 그 글 때문에
   * 다음 전달이 input_busy 로 거듭 거절됐다(실측 6번, 사람이 터미널에서 지울 때까지). 대표가 쓴 글은 절대 지우지 않으므로, 입력칸 글이 이 터미널·세션·세대의
   * 멈춘 압축(phase failed)에 IAMCEO 가 넣은 명령(CoreCompactState.command)과 글자까지 같을 때만 IAMCEO 의 글로 보고 지운다(공백은 칸 너비로 접히므로 빼고 견준다).
   * 지우는 키는 ctrl+c 하나다: Claude 입력칸은 글이 있을 때 ctrl+c 를 '입력 비우기'로 받는다(2.1.323 의 입력 처리, 실측에서도 직접 조작의 ctrl+c 로 지워졌다).
   * 빈 칸에서는 '한 번 더 누르면 끝냄' 안내만 뜨고, 두 번째 ctrl+c 가 와야 끝나므로 압축마다 한 번만 누른다. CLI 가 쉬는 중(idle·done)이고 뒤 작업이 없고 대표가
   * 터미널을 쥐고 있지 않을 때만 누른다(일하는 턴에 ctrl+c 는 그 턴을 끊는다). 글자까지 같다고 확인하지 못했지만 압축 명령으로 보이는 글('/compact …'·
   * 긴 붙여넣기 자리표시)이면 지우지 않고 활동에 안내를 한 번 남긴다. 지웠으면 true(부르는 쪽이 입력칸을 다시 읽는다).
   */
  private async clearCompactDraft(track: Track, terminal: CoreTerminal, draft: string): Promise<boolean> {
    const compact = track.compact;
    if (providerFor(track.member) !== "claude" || compact?.phase !== "failed" || !compact.command) return false;
    const { baseline } = compact;
    if (baseline.terminalId !== terminal.address || baseline.generation !== track.member.sessionGeneration || baseline.sessionId !== track.sessionId) return false;
    let mark = this.compactDrafts.get(track);
    if (mark?.id !== compact.id) this.compactDrafts.set(track, mark = { id: compact.id, cleared: false, noted: false });
    const squash = (text: string) => text.replace(/\s+/g, "");
    const exact = squash(draft) === squash(compact.command);
    const safe = exact && !mark.cleared && this.canClearInput(track, terminal);
    if (!safe) {
      if (!mark.noted && (exact || /^\/compact(?:\s|$)|^\[Pasted text #\d+/.test(draft))) {
        mark.noted = true;
        this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef("activity.compact_draft_left") });
      }
      return false;
    }
    mark.cleared = true;
    this.bump(track);
    await this.call("terminal.keys", { terminal: terminal.address, keys: ["ctrl+c"] }, this.sendTimeoutMs);
    console.warn(`[core] ${track.member.id}: 멈춘 압축의 명령이 입력칸에 되살아나 지웠습니다(IAMCEO 가 넣은 글과 같음, ctrl+c 한 번)`);
    this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef("activity.compact_draft_cleared") });
    return true;
  }
  /**
   * 입력칸의 글을 읽되, IAMCEO 가 넣었다가 되살아난 글(멈춘 압축의 명령·멈춘 턴의 입력)이면 지우고 다시 읽는다. 대표가 쓴 글은 그대로 돌려준다.
   * 지운 뒤에는 화면이 빈 입력칸을 보일 때까지만(최대 열 번 읽기) 기다린다. 비지 않으면 그 글을 돌려준다(다음 시도가 다시 본다. 키는 다시 누르지 않는다).
   * 전달·압축·설정 적용·재우기가 함께 쓴다.
   */
  private async settledDraft(track: Track, terminal: CoreTerminal, screen: string): Promise<{ screen: string; draft: string | null; cleared: boolean }> {
    let draft = composerDraft(providerFor(track.member), screen);
    if (!draft || !(await this.clearCompactDraft(track, terminal, draft) || await this.clearStoppedDraft(track, terminal, draft))) return { screen, draft, cleared: false };
    for (let read = 0; read < 10; read++) {
      if (read) await Bun.sleep(100);
      this.validateTrack(track);
      screen = (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text;
      draft = inputText(screen);
      if (draft === "") break;
    }
    return { screen, draft, cleared: true };
  }
  private stoppedState(track: Track): StoppedInputState {
    let state = this.stoppedInputs.get(track);
    if (!state) this.stoppedInputs.set(track, state = (providerFor(track.member) === "claude" ? this.deps.recoveryStore?.stoppedInput?.(track.member.id) : null) ?? { stopped: null, lost: null });
    return state;
  }
  private saveStopped(track: Track, state: StoppedInputState): void {
    const before = this.stoppedState(track);
    this.stoppedInputs.set(track, state);
    if (!before.stopped && !before.lost && !state.stopped && !state.lost) return;
    try { this.deps.recoveryStore?.saveStoppedInput?.(track.member.id, state.stopped || state.lost ? state : null); }
    catch (error) { console.warn(`[core] ${track.member.id}: 멈춘 턴의 입력을 저장하지 못했습니다(메모리에는 남음):`, (error as Error).message); }
  }
  /** 지금 도는 턴에 IAMCEO 가 넣은 글. 서버가 턴 도중 다시 떠 메모리에 없으면 이 터미널에 마지막으로 쓴 봉투로 안다. */
  private lastInput(track: Track, terminal: CoreTerminal): { text: string; terminalId: string; sessionId: string | null; generation: number | undefined } | null {
    if (providerFor(track.member) !== "claude") return null;
    const generation = track.member.sessionGeneration, sent = this.sentInputs.get(track);
    if (sent && sent.terminalId === terminal.address && sent.sessionId === track.sessionId && sent.generation === generation) return sent;
    if (generation === undefined) return null;
    try {
      const run = this.deps.recoveryStore?.lastWrittenRun?.(track.member.id, generation);
      if (!run?.dispatch || run.ended || run.dispatch.identity.terminalId !== terminal.address) return null;
      return { text: cleanText(run.dispatch.wireText), terminalId: terminal.address, sessionId: track.sessionId, generation };
    } catch { return null; }
  }
  /** 지운 되살아난 입력(lost)을 다시 싣는 글. 없으면 빈 글. 같은 대화를 이어 연 터미널이면 터미널이 바뀌어도 싣는다. */
  private lostInput(track: Track): string {
    const lost = this.stoppedState(track).lost;
    if (!lost || lost.sessionId !== track.sessionId) return "";
    return lost.parts.map(part => "\n\n" + (part.byOwner
      ? "[시스템] 대표가 '중단'을 눌러 멈춘 턴에 실렸던 글입니다. 답하기 전에 멈춰 이 대화에서 빠졌기에 서버가 참고로 다시 싣습니다. 멈춘 일은 대표나 총괄이 다시 시키기 전에는 하지 말고, 함께 실렸던 보고·알림만 확인하세요."
      : "[시스템] 방금 멈춘 턴에 실렸던 글입니다. 읽기 전에 멈춰 이 대화에서 빠졌기에 서버가 다시 싣습니다. 위 글과 어긋나거나 취소된 일은 하지 말고, 나머지는 놓치지 마세요.") + "\n" + part.text).join("");
  }
  /**
   * 넣기가 받아들여진 글을 적는다. 그 뒤의 멈춤만 이 글을 견준다: 앞선 멈춤의 표시는 새 넣기가 받아들여졌으니 지운다.
   * 다시 실을 글(lost)은 그것을 실은 전달(delivery)이 받아들여졌을 때만 치운다. 제어 명령(control)과 봉투 그대로의 재전송(resend)에는 실리지 않았다.
   */
  private noteSentInput(track: Track, terminalId: string, text: string, kind: "delivery" | "control" | "resend"): void {
    if (providerFor(track.member) !== "claude") return;
    this.saveStopped(track, { stopped: null, lost: kind === "delivery" ? null : this.stoppedState(track).lost });
    if (kind !== "control") this.sentInputs.set(track, { text, terminalId, sessionId: track.sessionId, generation: track.member.sessionGeneration });
  }
  /**
   * 0.3.1 4차 확인(새 문제 1, 실측 12-21 A-s2): 서버가 생각 중인 Claude 의 턴을 멈추면(급한 취소·'중단') Claude 2.1.353 이 그 입력을 입력칸에 되살렸다
   * (`❯ [Pasted text #7 +6 lines]`). 서버는 그 글을 사람 글로 보고 넣지 않아 PM 전달이 17분 넘게 막혔다. clearCompactDraft 와 같은 규칙으로 지운다:
   * 이 터미널·세션·세대에서 서버가 멈춘 턴의 입력(StoppedInputState.stopped)이고, 입력칸 글이 그 글과 글자까지 같거나(공백 빼고) 그 글 하나를 접은 붙여넣기
   * 자리표시(줄 수가 그 글의 줄바꿈 수와 하나 안쪽으로 같다)일 때만, 쉬는 중이고 대표가 터미널을 쥐고 있지 않을 때 ctrl+c 한 번(멈춤마다 한 번)으로 지운다.
   * 다른 글(대표가 쓴 글)은 지우지 않는다. 지웠으면 true(부르는 쪽이 입력칸을 다시 읽는다).
   */
  private async clearStoppedDraft(track: Track, terminal: CoreTerminal, draft: string): Promise<boolean> {
    const { stopped, lost } = this.stoppedState(track);
    if (providerFor(track.member) !== "claude" || !stopped || stopped.keyed) return false;
    if (stopped.terminalId !== terminal.address || stopped.sessionId !== track.sessionId || stopped.generation !== track.member.sessionGeneration) return false;
    if (!stoppedDraftMatches(draft, stopped.text)) return false;
    if (!this.canClearInput(track, terminal)) return false;
    // 지우면 그 글은 어디에도 없다. 키를 누르기 전에 다시 실을 글로 적는다. 전달 표지는 뺀다(앞 전달을 다시 받은 것으로 세지 않게).
    const text = stopped.text.replace(/#iamceo_[\w-]+/g, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
    const parts = lost && lost.sessionId === track.sessionId ? lost.parts : [];
    this.saveStopped(track, { stopped: { ...stopped, keyed: true }, lost: stopped.why === "secretary" || !text ? lost : { sessionId: track.sessionId, parts: [...parts, { text, byOwner: stopped.why === "owner" }] } });
    this.bump(track);
    try { await this.call("terminal.keys", { terminal: terminal.address, keys: ["ctrl+c"] }, this.sendTimeoutMs); }
    catch (error) {
      // 키가 가지 않은 것이 확실하면 다음 시도가 다시 지운다. 결과를 모르면 다시 누르지 않는다(빈 칸의 두 번째 ctrl+c 는 Claude 를 끝낼 수 있다).
      if (error instanceof CoreError && !error.uncertain) this.saveStopped(track, { stopped, lost });
      throw error;
    }
    console.warn(`[core] ${track.member.id}: 서버가 멈춘 턴의 입력이 입력칸에 되살아나 지웠습니다(IAMCEO 가 넣은 글과 같음, ctrl+c 한 번)`);
    this.event(track, { type: "activity", memberId: track.member.id, kind: "system", notice: true, text: textRef("activity.stopped_draft_cleared") });
    return true;
  }
  /** held: 부르는 쪽(stopLocked)이 이미 입력 자리(sending)를 잡았다. 아니면 키를 보내야 할 때만 여기서 잡는다. */
  async checkStop(member: RunnerMember, opts: { whileWorking?: boolean; held?: boolean } = {}): Promise<void> {
    if (member.origin === "adopted") throw new CoreError("unsupported", "Cannot close an adopted user terminal");
    if (this.manualLease(member.id)) throw new CoreError("input_busy", "Manual terminal control lease is active");
    const track = this.tracks.get(member.id);
    if (!opts.whileWorking && track && this.isBusy(member.id)) throw new CoreError("busy", "A turn or unresolved input is still active");
    let terminal: CoreTerminal;
    try { terminal = await this.owned(member); }
    catch (error) {
      // A terminal confirmed absent has nothing left to close: stop() treats the same error as success.
      if (error instanceof CoreError && error.kind === "not_found" && !error.uncertain) return;
      throw error;
    }
    if (terminal.state !== "live") return;
    const quiet = this.quietForStop(track, terminal);
    if (!opts.whileWorking && !quiet) throw new CoreError("busy", "Resolve the current CLI turn/dialog before changing its provider or configuration");
    if (quiet) {
      const screen = await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 });
      let draft = track ? (await this.settledDraft(track, terminal, screen.text)).draft : composerDraft(providerFor(member), screen.text);
      // 닫기·강제 재우기(whileWorking)는 마지막 탈출구다. 오류로 끝난 CLI 는 예전에 초안 확인 없이 끝냈다: 오류 배너가 입력칸을 가려
      // 알아보지 못하는(null) 화면은 막지 않는다. 쓰던 글이 보이면 지금처럼 지킨다.
      const unreadableAfterError = draft === null && !!opts.whileWorking && this.stateOf(track, terminal) === "error";
      if (draft === null && !unreadableAfterError) draft = await this.uncover(track, terminal, screen.text, member, !!opts.held);
      if (draft !== "" && !unreadableAfterError) {
        if (track) track.closeRefused = true;
        throw new CoreError("input_busy", "Cannot close a CLI with a user draft or unknown composer; the draft is preserved", false, "rejected", undefined, draft === null ? "close_screen_covered" : "close_draft_typed");
      }
    }
  }
  /**
   * 0.5.1: 입력칸을 못 읽은 화면을 다시 본다. 한도 메뉴면 닫고, 다시 그리는 중이면 잠깐(1초) 기다린다. 그래도 못 읽으면 null 이고, 무엇인지 모르는 창이다.
   */
  private async uncover(track: Track | undefined, terminal: CoreTerminal, first: string, member: RunnerMember, held: boolean): Promise<string | null> {
    const provider = providerFor(member);
    let screen = first;
    for (let read = 0; ; read++) {
      if (track && provider === "gemini" && geminiLimitMenu(screen)) {
        // 확인만 하는 쪽(보관하기 앞)은 여기서 입력 자리를 잡는다. 다른 입력이 들어가는 중이면 busy 로 물러난다: 그 입력과 Esc 가 섞이면 새로 연 턴이 끊긴다.
        const release = held ? null : this.reserve(member.id);
        try { return (await this.closeLimitMenu(track)).ok ? "" : null; } finally { release?.(); }
      }
      if (read === 10) return null;
      await Bun.sleep(100);
      screen = (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text;
      const draft = composerDraft(provider, screen);
      if (draft !== null) return draft;
    }
  }
  /**
   * 일을 끊지 않고 끝낼 수 있는 CLI 인가: 쉬는 중(idle·done), 또는 오류 보고(error)로 끝난 턴의 끝을 이미 본 CLI.
   * 오류로 끝난 턴(API 오류·사용 한도)은 창이 아니라 입력을 기다리는 CLI 다. 예전에는 error 를 '처리 중'으로 읽어,
   * 사용 한도로 멈춘 팀장을 재우거나 설정을 바꿔 다시 열 수 없었다(2026-11-13 라이브). 초안 확인은 쉬는 CLI 와 같다.
   * 끝을 보지 못한 턴(턴 번호가 앞섰다)이나 이 서버가 지켜보지 않는 터미널의 error 는 지금처럼 막는다.
   */
  private quietForStop(track: Track | undefined, terminal: CoreTerminal): boolean {
    // 뒤 작업만 남은 Claude 는 입력은 받지만 끝내면 그 작업이 죽는다(쉬는 중으로 보여도). 강제(whileWorking)로만 끝낸다.
    if (track && this.claudeLingers(track, terminal)) return false;
    // 0.2.11: 백그라운드 터미널이 남은 Codex 0.172(쉬는 중으로 보인다)도 같다.
    if (track && this.codexIdleTerminals(track, terminal) !== null) return false;
    const state = this.stateOf(track, terminal);
    if (["idle", "done"].includes(state || "")) return true;
    // 0.2.8: 로그인(계정) 오류로 턴을 끝낸 Claude(claudeQuiet 의 login). core 는 working 을 알리지만(11-16 실측: 99분) Claude 는 기록으로 턴을 끝내고
    // 빈 입력칸에서 기다린다. 다시 로그인한 뒤 같은 대화를 이어 열려면 끝내야 한다. 뒤 작업이 남았으면 위에서 이미 거절했다.
    // 화면에 뒤 작업 표시(label)가 있으면 끝내면 그 작업이 죽는다: 로그인 오류로 끝난 턴이어도 거절한다(리뷰 지적 — 판정이 login 이면 claudeLingers 는 거짓이다).
    const quiet = track && track.terminal.address === terminal.address ? this.claudeQuietOn(track, terminal) : null;
    if (quiet?.kind === "login" && !quiet.label) return true;
    return state === "error" && !!track && track.terminal.address === terminal.address && (terminal.turn ?? 0) <= track.endedTurn;
  }
  async stop(member: RunnerMember, opts: { whileWorking?: boolean } = {}): Promise<void> {
    const release = this.reserve(member.id);
    try { await this.stopLocked(member, { whileWorking: opts.whileWorking ?? true }); } finally { release(); }
  }
  private async stopLocked(member: RunnerMember, opts: { whileWorking?: boolean }): Promise<void> {
    let terminal: CoreTerminal;
    try { await this.checkStop(member, { ...opts, held: true }); terminal = await this.owned(member); }
    catch (error) {
      if (error instanceof CoreError && error.kind === "not_found") { this.detachStopped(member); return; }
      // No terminal.kill has been attempted during these ownership/draft reads.
      if (error instanceof CoreError) throw new CoreError(error.kind, error.message, false, "not_written", error.causeCode, error.reason);
      throw error;
    }
    if (terminal.state === "live") {
      if (!opts.whileWorking && !this.quietForStop(this.tracks.get(member.id), terminal)) throw new CoreError("busy", "CLI state changed before stop");
      try {
        const result = await this.call<CoreTerminal>("terminal.kill", { terminal: terminal.address }, 15_000);
        if (result.state !== "finished") throw new CoreError("not_stopped", "Core did not confirm terminal termination");
      } catch (error) {
        if (!(error instanceof CoreError) || !error.uncertain) throw error;
        try { if ((await this.owned(member)).state !== "finished") throw error; }
        catch (inspection) {
          // A failed/cancelled verification read cannot turn an unknown kill
          // into a definite pre-write refusal. Retain the original write fence.
          if (!(inspection instanceof CoreError) || inspection.kind !== "not_found" || inspection.uncertain) throw error;
        }
      }
    }
    this.detachStopped(member);
  }
  private detachStopped(member: RunnerMember): void {
    const lease = this.leases.get(member.id);
    if (lease) this.deps.recoveryStore?.removeLease(member.id, lease.claimId);
    this.leases.delete(member.id); this.parallelPreferences.delete(member.id);
    const track = this.tracks.get(member.id);
    if (track && providerFor(member) === "codex" && !track.sessionId) this.lostCodex.set(member.id, member.sessionGeneration);
    if (track && providerFor(member) === "gemini" && !track.sessionId && geminiMayHaveConversed(track.terminal, track.pending || track.uncertain || track.dispatches.length > 0)) this.lostCodex.set(member.id, member.sessionGeneration);
    else if (track && providerFor(member) === "gemini" && !track.sessionId) this.geminiCleared.set(member.id, track.terminal.address);
    this.tracks.delete(member.id);
    if (track) this.event(track, { type: "status", memberId: member.id, status: "gone" });
  }
  async screen(member: RunnerMember): Promise<string> {
    const terminal = await this.owned(member);
    return (await this.call<{ text: string }>("terminal.read", { terminal: terminal.address, lines: 0 })).text;
  }
  async terminalInfo(member: RunnerMember): Promise<{ cols: number; rows: number }> {
    const terminal = await this.owned(member);
    if (terminal.address !== member.paneId) throw new CoreError("conflict", "터미널 연결이 바뀌었습니다");
    if (terminal.state !== "live") throw new CoreError("finished", "터미널이 끝났습니다");
    if (!Number.isInteger(terminal.cols) || !Number.isInteger(terminal.rows) || terminal.cols! < 1 || terminal.rows! < 1) {
      throw new CoreError("unsupported", "터미널 크기를 확인할 수 없습니다");
    }
    return { cols: terminal.cols!, rows: terminal.rows! };
  }
  terminalLease(memberId: string): TerminalLease | null { return this.manualLease(memberId); }
  renewLease(memberId: string, leaseId: string): number {
    const lease = this.manualLease(memberId);
    if (!lease || lease.leaseId !== leaseId) throw new CoreError("conflict", "조작권이 없습니다");
    const next = { ...lease, expiresAt: Date.now() + 5 * 60_000 };
    this.deps.recoveryStore?.saveLease(next);
    this.leases.set(memberId, next);
    return next.expiresAt;
  }
  async noteTerminalInput(memberId: string, write: () => void): Promise<void> {
    const track = this.tracks.get(memberId);
    if (!track) throw new CoreError("not_found", "Terminal is no longer tracked");
    const terminal = track.terminal;
    clearTimeout(this.inputRefreshes.get(track));
    this.inputRefreshes.delete(track);
    this.bump(track);
    const compact = this.disarmManualResolution(track);
    write(); // A successful local PTY write is the stream's acknowledgement.
    // Keep pre-write observations disarmed without putting them on the input chain.
    const previous = track.refresh;
    if (!previous) this.armManualResolution(track, compact, terminal);
    const armed = previous?.catch(() => undefined).then(() => {
      if (!this.closed && this.tracks.get(memberId) === track && this.inputRefreshes.get(track) === timer) this.armManualResolution(track, compact, terminal);
    }).catch(() => undefined);
    const timer = setTimeout(() => {
      void (async () => {
        await armed;
        if (this.closed || this.tracks.get(memberId) !== track || this.inputRefreshes.get(track) !== timer) return;
        await this.refresh(track);
      })().catch(() => undefined).finally(() => {
        if (this.inputRefreshes.get(track) === timer) this.inputRefreshes.delete(track);
      });
    }, 200);
    timer.unref();
    this.inputRefreshes.set(track, timer);
  }
  private disarmManualResolution(track: Track) {
    const compact = track.compact && ["running", "uncertain"].includes(track.compact.phase) ? track.compact : null;
    if (compact?.manualResolution) this.saveCompact(track, { ...compact, manualResolution: undefined });
    return compact;
  }
  private armManualResolution(track: Track, compact: Track["compact"], terminal: CoreTerminal): void {
    if (compact && track.compact?.id === compact.id && ["running", "uncertain"].includes(track.compact.phase)) this.saveCompact(track, { ...track.compact,
      manualResolution: { turn: terminal.turn ?? null, unsettled: ["working", "blocked"].includes(terminal.status?.state || "") } });
  }
  /** member: 받아들일 창 경로를 정하는 팀장(부르는 쪽이 넘긴 지금 값). 없으면 띄울 때의 값(track.member). */
  private async readSetup(track: Track, member: RunnerMember = track.member): Promise<FolderTrustDialog | null> {
    if (track.terminal.state !== "live" || ["working", "idle", "done", "error"].includes(track.terminal.status?.state || "")) return null;
    const epoch = track.epoch;
    const screen = await this.call<{ text: string }>("terminal.read", { terminal: track.terminal.address, lines: 0 });
    this.validateTrack(track);
    return epoch === track.epoch ? folderTrust(providerFor(track.member), screen.text, member) : null;
  }
  /** 계정 질문에 답하기를 시작했거나 이미 답하는 중이면 true. 대표가 터미널을 잡았거나 키를 보낼 수 없거나 세 번 해 보았으면 false(알리기만 한다). */
  private startAccountSwitch(track: Track): boolean {
    const state = track.accountSwitch ??= { busy: false, tries: 0 };
    if (state.busy) return true;
    if (state.tries >= 3 || this.manualLease(track.member.id) || !this.methods.has("terminal.keys")) return false;
    state.busy = true; state.tries++;
    void this.answerAccountSwitch(track).catch(() => undefined).finally(() => { state.busy = false; });
    return true;
  }
  /**
   * '다른 계정 세션' 질문(claudeAccountSwitch)에 답한다: 'Continue, and don't ask again' 으로 옮기고, 그 줄에 커서가 놓인 것을 다시 읽어 확인한 뒤에만
   * Enter. 이어지는 확인 창도 같게 'Continue'. 화면이 그 창이 아니면, 대표가 터미널을 잡았으면, 넣기·압축 중이면 키를 보내지 않는다.
   * 넣기와 같은 예약(reserve)을 잡아 그동안 전달이 끼어들지 않는다. 누를 때마다 입력 세대를 올린다.
   */
  private async answerAccountSwitch(track: Track): Promise<void> {
    let release: () => void;
    try { release = this.reserve(track.member.id); } catch { return; }
    try {
      this.settleUncertain(track);
      if (this.manualLease(track.member.id) || track.pending || track.uncertain || track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return;
      const address = track.terminal.address;
      const read = async () => { this.validateTrack(track); return claudeAccountSwitch((await this.call<{ text: string }>("terminal.read", { terminal: address, lines: 0 })).text); };
      const press = async (keys: string[]) => {
        if (this.manualLease(track.member.id)) throw new CoreError("conflict", "The owner took the terminal");
        this.bump(track);
        await this.call("terminal.keys", { terminal: address, keys }, this.sendTimeoutMs);
      };
      const settle = async (done: (dialog: ReturnType<typeof claudeAccountSwitch>) => boolean) => {
        let dialog = await read();
        for (let i = 0; i < 20 && !done(dialog); i++) { await Bun.sleep(100); dialog = await read(); }
        return dialog;
      };
      let dialog = await read();
      for (let step = 0; dialog && step < 2; step++) {
        const stage = dialog.stage;
        if (dialog.selected !== dialog.target) {
          const distance = dialog.target - dialog.selected;
          await press(Array(Math.abs(distance)).fill(distance < 0 ? "up" : "down"));
          dialog = await settle(next => next?.stage === stage && next.selected === next.target);
        }
        if (!dialog || dialog.stage !== stage || dialog.selected !== dialog.target) return;
        await press(["enter"]);
        dialog = await settle(next => next?.stage !== stage);
        if (dialog?.stage === stage) return;
      }
    } finally { release(); }
  }
  async usageLimitSnapshot(member: RunnerMember): Promise<{ menu: ReturnType<typeof usageLimitMenu>; state: string | null; quiet?: boolean }> {
    const { menu, state, quiet } = await this.readLimitScreen(member);
    return { menu, state, ...(quiet ? { quiet } : {}) };
  }
  private async readLimitScreen(member: RunnerMember): Promise<{ menu: ReturnType<typeof usageLimitMenu>; state: string | null; quiet?: boolean; screen: string }> {
    const track = this.tracks.get(member.id);
    if (!track) throw new CoreError("not_found", "No owned terminal");
    this.assertMember(track, member);
    await this.refresh(track);
    const identity = this.identity(track), epoch = track.epoch;
    const screen = await this.call<{ text: string }>("terminal.read", { terminal: track.terminal.address, lines: 0 });
    this.validateTrack(track);
    if (track.terminal.state !== "live" || epoch !== track.epoch || !this.sameIdentity(identity, this.identity(track))) throw new CoreError("conflict", "Terminal changed while reading usage menu");
    const state = track.terminal.status?.state ?? null;
    // 0.2.14 quiet: core 는 working 이지만 Claude 는 입력칸 앞에 있다(뒤 작업만 남았다, claudeQuietScreen). 일하는 중이 아니므로 한도가 풀렸다는 근거가 아니다.
    const quiet = state === "working" && providerFor(member) === "claude" && !!claudeQuietScreen(screen.text);
    return { menu: state === "working" ? null : limitMenu(providerFor(member), screen.text), state, ...(quiet ? { quiet } : {}), screen: screen.text };
  }
  async dismissUsageLimit(member: RunnerMember, fingerprint: string): Promise<{ ok: boolean; note?: string }> {
    let release: () => void;
    try { release = this.reserve(member.id); } catch { return { ok: false, note: "입력 처리 중입니다" }; }
    try {
      const track = this.tracks.get(member.id), closed = track ? await this.closeLimitMenu(track, member, fingerprint) : null;
      return closed ? closed.ok ? { ok: true } : closed : { ok: false, note: "창을 닫지 못했습니다" };
    } finally { release(); }
  }
  /**
   * 사용 한도 메뉴를 Esc 한 번으로 닫고, 닫힌 것을 확인한다. 이 메뉴에 키를 보내는 곳은 여기뿐이다: 비서의 AI 바꾸기, 팀장의 모델·AI 바꾸기와 재우기,
   * 한도가 풀려 이어 가기, 글 넣기가 모두 이것을 쓴다. 입력 자리(sending)를 잡은 쪽이 부른다. fingerprint 를 주면 화면의 메뉴가 그것일 때만 누른다.
   * 직접 조작 중이거나 메뉴가 바뀌었으면 누르지 않는다. Antigravity CLI 는 메뉴가 사라지고 빈 입력칸이 다시 보여야 닫힌 것이다.
   */
  private async closeLimitMenu(track: Track, member: RunnerMember = track.member, fingerprint?: string): Promise<{ ok: true; screen: string } | { ok: false; note: string }> {
    const gemini = providerFor(member) === "gemini";
    try {
      this.settleUncertain(track);
      if (this.manualLease(member.id) || track.pending || track.uncertain || track.compact && !["failed", "succeeded"].includes(track.compact.phase) || !this.methods.has("terminal.keys")) return { ok: false, note: "창을 닫지 못했습니다" };
      this.assertMember(track, member);
      const snapshot = await this.usageLimitSnapshot(member);
      fingerprint ??= snapshot.menu?.fingerprint;
      // Antigravity CLI 의 승인 창에서 Esc 는 거절이다. 턴이 끝났거나 쉰다고 알린 때에만 누른다(일하는 중이면 menu 가 이미 null 이다).
      const rests = (state: string | null) => !gemini || ["idle", "done", "error"].includes(state ?? "");
      if (!snapshot.menu || !rests(snapshot.state) || snapshot.menu.fingerprint !== fingerprint) return { ok: false, note: "화면이 바뀌었습니다. 다시 눌러 주세요" };
      const identity = this.identity(track), epoch = track.epoch;
      await this.refresh(track);
      const final = await this.usageLimitSnapshot(member);
      if (!final.menu || !rests(final.state) || final.menu.fingerprint !== fingerprint || track.epoch !== epoch || !this.sameIdentity(identity, this.identity(track)) || this.manualLease(member.id)) return { ok: false, note: "화면이 바뀌었습니다. 다시 눌러 주세요" };
      this.bump(track);
      // This path must never select a paid option, submit, or move the selection.
      await this.call("terminal.keys", { terminal: track.terminal.address, keys: ["esc"] }, this.sendTimeoutMs);
      const deadline = Date.now() + Math.min(Math.max(this.deps.usageLimitCloseTimeoutMs ?? 10_000, 1), 10_000);
      do {
        // 닫히며 CLI 가 상태를 새로 알리면 읽던 화면은 버려진다(conflict). 닫지 못한 것이 아니므로 다시 읽는다.
        const after = await this.waitFor("usage_limit_close", () => this.readLimitScreen(member), Math.max(deadline - Date.now(), 1)).catch((error: unknown) => { if (error instanceof CoreError && error.kind === "conflict") return null; throw error; });
        if (!after) { this.validateTrack(track); await Bun.sleep(20); continue; }
        if (after.menu && !gemini) return { ok: false, note: "창을 닫지 못했습니다" };
        if (after.state !== "blocked" && (!gemini || geminiDraft(after.screen) === "")) return { ok: true, screen: after.screen };
        await Bun.sleep(Math.min(100, Math.max(deadline - Date.now(), 0)));
      } while (Date.now() < deadline);
      return { ok: false, note: "창을 닫지 못했습니다" };
    } catch { return { ok: false, note: "창을 닫지 못했습니다" }; }
  }
  /**
   * 0.2.14: 상태를 한 번도 알리지 않은 Claude 가 화면에는 빈 입력칸을 그려 두었는가(준비는 됐는데 보고만 없다). 시작 지연(start_not_ready)을
   * 스스로 다시 열어 풀어도 되는 모양인지 가린다. 세션을 불러오는 중(Resuming…)·창·글이 든 입력칸이면 false. 읽지 못해도 false.
   */
  async startQuietComposer(member: RunnerMember): Promise<boolean> {
    const track = this.tracks.get(member.id);
    if (!track || providerFor(track.member) !== "claude" || this.manualLease(member.id)) return false;
    try {
      this.assertMember(track, member);
      await this.refresh(track);
      if (track.terminal.state !== "live" || track.terminal.status?.state || (track.terminal.turn ?? 0) > 0) return false;
      const screen = await this.call<{ text: string }>("terminal.read", { terminal: track.terminal.address, lines: 0 });
      return composerDraft("claude", screen.text) === "";
    } catch { return false; }
  }
  async approval(member: RunnerMember): Promise<ApprovalPrompt | null> {
    const track = this.tracks.get(member.id);
    if (!track) return null;
    this.assertMember(track, member);
    await this.refresh(track);
    const setup = await this.readSetup(track, member);
    return setup && setup.prompt.fingerprint !== track.setupAttempted ? setup.prompt : null;
  }
  /**
   * 0.3.0(12-21 실측, Claude 2.1.353): 누른 키가 버려져 같은 창이 글자까지 그대로 남았을 때만, 그 지문의 '다시 누르지 않음' 표시를 푼다.
   * 그래야 결재 카드(approval)가 다시 보여 대표가 답할 수 있다. 쓰기가 모호했거나(uncertain) 창이 바뀌었으면 풀지 않는다.
   */
  async releaseSetupAttempt(member: RunnerMember, fingerprint: string): Promise<boolean> {
    const track = this.tracks.get(member.id);
    if (!track || track.setupAttempted !== fingerprint || track.uncertain) return false;
    this.assertMember(track, member);
    await this.refresh(track);
    const setup = await this.readSetup(track, member);
    if (!setup || setup.prompt.fingerprint !== fingerprint || track.setupAttempted !== fingerprint || track.uncertain) return false;
    track.setupAttempted = null;
    return true;
  }
  async answerApproval(member: RunnerMember, fingerprint: string, option: number): Promise<import("./types.ts").ApprovalAnswer> {
    let release: () => void;
    try { release = this.reserve(member.id); } catch { return { ok: false, reason: "input_busy" }; }
    const track = this.tracks.get(member.id);
    let attempted = false;
    try {
      if (!track) return { ok: false, reason: "gone" };
      this.assertMember(track, member);
      this.settleUncertain(track);
      if (this.manualLease(member.id) || track.uncertain || track.compact && !["failed", "succeeded"].includes(track.compact.phase)) return { ok: false, reason: "input_busy" };
      if (!this.methods.has("terminal.keys")) return { ok: false, reason: "unrecognized" };
      const identity = this.identity(track);
      const epoch = track.epoch;
      await this.refresh(track);
      if (track.terminal.state !== "live") return { ok: false, reason: "gone" };
      const setup = await this.readSetup(track, member);
      if (!setup) return { ok: false, reason: "unrecognized" };
      const current = setup.prompt;
      if (fingerprint !== current.fingerprint || track.setupAttempted === fingerprint) return { ok: false, reason: "changed", current };
      const chosen = current.options.find((item) => item.n === option);
      if (!chosen) return { ok: false, reason: "no_option", current };
      // Revalidate identity/status after the screen read. No input crosses a lease or epoch change.
      await this.refresh(track);
      this.validateTrack(track);
      if (this.manualLease(member.id) || track.epoch !== epoch || !this.sameIdentity(identity, this.identity(track))) return { ok: false, reason: "input_busy" };
      // 누르기 직전 다시 읽는다. 창 경로는 처음 읽을 때와 같은 규칙(member.cwd 또는 작업본 팀장의 프로젝트 폴더)으로 다시 맞춘다.
      const final = await this.readSetup(track, member);
      if (!final || final.prompt.fingerprint !== fingerprint || track.epoch !== epoch) return { ok: false, reason: "changed", current: final?.prompt ?? null };
      const distance = option - 1 - final.selected;
      const keys = [...Array(Math.abs(distance)).fill(distance < 0 ? "up" : "down"), "enter"];
      // Fence before the single write, including ambiguous replies. Never replay a setup answer.
      track.setupAttempted = fingerprint; this.bump(track); attempted = true;
      await this.call("terminal.keys", { terminal: track.terminal.address, keys }, this.sendTimeoutMs);
      await this.refresh(track).catch(() => undefined); // Exit after 'No' is an observed exit, never a successful work turn.
      return { ok: true, prompt: current, chosen };
    } catch (error) {
      if (track && attempted && (!(error instanceof CoreError) || error.uncertain)) { track.uncertain = track.controlUncertain = true; track.screenFence = null; }
      if (!attempted && error instanceof CoreError && error.kind === "not_found") return { ok: false, reason: "gone" };
      if (!attempted && error instanceof CoreError && error.kind === "conflict") return { ok: false, reason: "changed" };
      throw error;
    } finally { release(); }
  }
  /** 0.3.4 화면 카드: 지금 막 확인한 막힘 신호와 화면에서 읽은 확인 창. 다른 길이 있는 창·입력칸이 보이는 화면이면 null. 키는 보내지 않는다. */
  private async readDialog(track: Track, member: RunnerMember): Promise<RunnerScreenPrompt | null> {
    await this.refresh(track);
    const { status, address, state } = track.terminal, provider = providerFor(track.member), epoch = track.epoch;
    if (state !== "live" || status?.state !== "blocked" || BLOCKED_KINDS[status.kind || ""] === "setup") return null;
    const { text } = await this.call<{ text: string }>("terminal.read", { terminal: address, lines: 0 });
    this.validateTrack(track);
    if (track.epoch !== epoch || track.terminal.address !== address) throw new CoreError("conflict", "Terminal changed while reading the dialog");
    if (folderTrust(provider, text, member) || provider === "claude" && claudeAccountSwitch(text) || limitMenu(provider, text) ||
      provider === "gemini" && (geminiSetupBlocked(status) || geminiFolderTrust(status, text)) || composerDraft(provider, text) !== null) return null;
    const dialog = screenDialog(text, provider, track.terminal.cols);
    if (!dialog) return null;
    const fingerprint = createHash("sha256").update(JSON.stringify([address, member.sessionGeneration ?? null, dialog.key])).digest("hex").slice(0, 32);
    if (track.screenFence && track.screenFence !== fingerprint) this.liftScreenFence(track);
    return { dialog, fingerprint };
  }
  async screenPrompt(member: RunnerMember): Promise<RunnerScreenPrompt | null> {
    const track = this.tracks.get(member.id);
    if (!track) return null;
    this.assertMember(track, member);
    const prompt = await this.readDialog(track, member);
    if (!prompt) return null;
    this.settleUncertain(track, undefined, true);
    // 입력이 막혀 있거나 키를 보낼 수 없는 엔진이면 카드에 답해도 닿지 않는다. 부르는 쪽이 터미널로 안내한다.
    return { ...prompt, answerable: this.methods.has("terminal.keys") && !track.uncertain && (!track.compact || ["failed", "succeeded"].includes(track.compact.phase)) };
  }
  /**
   * 화면 카드의 답. 대표가 본 창(fingerprint)일 때만, 고른 줄로 옮기고 그 줄이 골라진 것을 다시 읽은 뒤에만 Enter 를 한 번 보낸다.
   * 답이 되는 키(Enter·Esc·글)는 어떤 경우에도 두 번 보내지 않는다. 옮기기만 하고 그만둔 것은 답이 아니다(failed, 다시 해도 된다).
   */
  async answerScreenPrompt(member: RunnerMember, fingerprint: string, reply: ScreenPromptReply): Promise<ScreenPromptOutcome> {
    let release: () => void;
    try { release = this.reserve(member.id); } catch { return this.manualLease(member.id) ? "controlled" : "failed"; }
    const track = this.tracks.get(member.id);
    /** writing: 키를 넣는 요청의 답을 기다리는 중. answered: 답이 되는 키를 보냈다(또는 보내는 중). */
    let writing = false, answered = false;
    try {
      if (!track) return "gone";
      this.assertMember(track, member);
      this.settleUncertain(track);
      if (this.manualLease(member.id)) return "controlled";
      if (track.uncertain || track.compact && !["failed", "succeeded"].includes(track.compact.phase) || !this.methods.has("terminal.keys")) return "failed";
      const identity = this.identity(track), address = track.terminal.address;
      const same = (prompt: RunnerScreenPrompt | null) => prompt?.fingerprint === fingerprint && this.sameIdentity(identity, this.identity(track));
      const write = async (method: "terminal.keys" | "terminal.send", params: Record<string, unknown>) => { this.bump(track); writing = true; await this.call(method, { terminal: address, ...params }, this.sendTimeoutMs); writing = false; };
      let prompt = await this.readDialog(track, member);
      if (!prompt) return "gone";
      if (!same(prompt)) return "changed";
      const { rows } = prompt.dialog;
      const target = reply.kind === "option" ? rows.find(row => row.n === reply.option) : reply.kind === "text" && rows.length ? rows.find(row => row.input) : null;
      if (target === undefined) return "failed";
      if (target && prompt.dialog.selected !== target.n) {
        const distance = rows.indexOf(target) - rows.findIndex(row => row.n === prompt!.dialog.selected);
        if (this.manualLease(member.id)) return "controlled";
        await write("terminal.keys", { keys: Array(Math.abs(distance)).fill(distance < 0 ? "up" : "down") });
        for (let i = 0; i < 20; i++) {
          prompt = await this.readDialog(track, member);
          if (!prompt) return "gone";
          if (!same(prompt)) return "changed";
          if (prompt.dialog.selected === target.n) break;
          await Bun.sleep(100);
        }
      }
      // 누르기 직전에 한 번 더 읽는다. 옮겨지지 않았으면 Enter 를 보내지 않는다.
      prompt = await this.readDialog(track, member);
      if (!prompt) return "gone";
      if (!same(prompt)) return "changed";
      if (target && prompt.dialog.selected !== target.n) return "failed";
      if (this.manualLease(member.id)) return "controlled";
      answered = true;
      // 엔진(herdr-core 고정 판)의 상태 조건은 terminal.send 의 idle·working 뿐이고 terminal.keys 에는 없다. '막혀 있을 때만'은 걸 수 없어 바로 앞에서 다시 읽는 것으로 지킨다.
      if (reply.kind === "text") await write("terminal.send", { text: cleanText(reply.text), force: true, wait: false });
      else await write("terminal.keys", { keys: [reply.kind === "key" ? reply.key : "enter"] });
      const deadline = Date.now() + (this.deps.screenAnswerSettleMs ?? 5_000);
      do {
        const after = await this.readDialog(track, member).catch(error => { if (error instanceof CoreError && error.kind === "conflict" && !this.closed && this.tracks.get(member.id) === track) return prompt; throw error; });
        if (!after || after.fingerprint !== fingerprint) return "sent";
        await Bun.sleep(100);
      } while (Date.now() < deadline);
      return "unclear";
    } catch (error) {
      const known = error instanceof CoreError ? error : null;
      // 터미널이 끝났다: 답한 뒤면 그 답의 결과다(나가기를 고른 경우).
      if (known && !known.uncertain && ["not_found", "finished"].includes(known.kind)) return answered && !writing ? "sent" : "gone";
      // 쓰기의 결과를 모른다: 늦게 도착할 키가 다음 창에 닿지 않게 입력을 막아 둔다(answerApproval 과 같다).
      if (track && writing && (!known || known.uncertain)) { track.uncertain = track.controlUncertain = true; track.screenFence = fingerprint; return "unclear"; }
      if (answered && !writing) return "unclear";
      return known?.kind === "conflict" ? "changed" : "failed";
    } finally { release(); }
  }
  private manualLease(memberId: string): TerminalLease | null {
    const lease = this.leases.get(memberId);
    if (lease && this.deps.recoveryStore) {
      const saved = this.deps.recoveryStore.inputState(memberId).lease;
      if (!saved || saved.leaseId !== lease.leaseId || !this.sameIdentity(saved.identity, lease.identity)) {
        this.deps.recoveryStore.removeLease(memberId, lease.claimId);
        this.leases.delete(memberId);
        return null;
      }
      if (saved.expiresAt > Date.now()) { this.leases.set(memberId, saved); return saved; }
    }
    if (lease && lease.expiresAt > Date.now()) return lease;
    if (lease) this.deps.recoveryStore?.removeLease(memberId, lease.claimId);
    this.leases.delete(memberId);
    return null;
  }
  async terminalControl(member: RunnerMember, action: TerminalControlAction): Promise<TerminalControlResult> {
    const release = this.reserve(member.id);
    try {
      const lease = this.manualLease(member.id);
      // Revoking our own lease is local: terminal.get may already be not_found.
      if (action.action === "release") {
        const track = this.tracks.get(member.id);
        if (track) this.assertMember(track, member);
        if (!lease || action.leaseId !== lease.leaseId || lease.identity.sessionGeneration !== (member.sessionGeneration ?? -1) ||
            lease.identity.terminalId !== (member.paneId ?? track?.terminal.address)) throw new CoreError("conflict", "A matching active terminal control lease is required", false, "rejected", undefined, "core_lease_required");
        this.deps.recoveryStore?.removeLease(member.id, lease.claimId); this.leases.delete(member.id);
        if (track) this.bump(track);
        return {};
      }
      const terminal = await this.owned(member);
      const track = this.tracks.get(member.id);
      if (!track) throw new CoreError("not_found", "Reattach the owned terminal before claiming control");
      if (action.action === "claim") {
        if (lease && action.leaseId !== lease.leaseId && action.leaseId !== lease.claimId) throw new CoreError("conflict", "Another terminal control lease is active", false, "rejected", undefined, "core_lease_other");
        // Expired rows can also survive a restart, when there is no cached
        // lease left for manualLease to remove. Only clear this claim's row
        // after the store confirms there is no live holder.
        if (!lease && action.leaseId && this.deps.recoveryStore && !this.deps.recoveryStore.inputState(member.id).lease) {
          this.deps.recoveryStore.removeLease(member.id, action.leaseId);
        }
        const claimId = lease?.claimId || action.leaseId || crypto.randomUUID();
        // A claim is retry-stable; each new acquisition has a distinct incarnation.
        const next: TerminalLease = { memberId: member.id, claimId, leaseId: lease?.leaseId || crypto.randomUUID(), identity: this.identity(track),
          // 끌기만 하다 앱이 꺼지면 연결이 붙지 않아 놓아 줄 쪽이 없다. 읽기 연결이 붙으면 5분으로 늘어난다.
          expiresAt: action.reading ? Math.max(lease?.expiresAt ?? 0, Date.now() + 20_000) : Date.now() + 5 * 60_000, lastInputSequence: lease?.lastInputSequence ?? 0 };
        this.deps.recoveryStore?.saveLease(next); this.leases.set(member.id, next); this.bump(track);
        return { leaseId: next.leaseId, expiresAt: next.expiresAt };
      }
      if (!lease || action.leaseId !== lease.leaseId) throw new CoreError("conflict", "A matching active terminal control lease is required", false, "rejected", undefined, "core_lease_required");
      if (terminal.state !== "live") throw new CoreError("finished", "Terminal has finished", false, "rejected", undefined, "core_terminal_finished");
      if (action.action === "input" && (!action.text?.length || Buffer.byteLength(action.text) > 128 * 1024)) throw new CoreError("invalid_params", "Terminal input must contain 1–131072 bytes");
      if (action.action === "key" && !this.methods.has("terminal.keys")) throw new CoreError("unsupported", "Core does not support terminal.keys");
      if (action.action === "key" && (!action.key || !["enter", "up", "down", "esc", "tab", "ctrl+c", "backspace"].includes(action.key))) throw new CoreError("invalid_params", "Unsupported terminal control key");
      const next = { ...lease, expiresAt: Date.now() + 5 * 60_000, lastInputSequence: lease.lastInputSequence + 1 };
      this.deps.recoveryStore?.saveLease(next); this.leases.set(member.id, next); this.bump(track);
      const compact = this.disarmManualResolution(track);
      try {
        if (action.action === "input") { await this.call("terminal.send", { terminal: terminal.address, text: cleanText(action.text!), force: true, wait: false }, this.sendTimeoutMs); track.geminiMcp = "done"; }
        else await this.call("terminal.keys", { terminal: terminal.address, keys: [action.key] }, this.sendTimeoutMs);
      } catch (error) {
        if (!(error instanceof CoreError) || error.uncertain) { track.uncertain = track.controlUncertain = true; track.screenFence = null; }
        throw error;
      }
      // Drain any observation started before the ACK while resolution remains
      // disarmed. Only a newly requested observation may prove settled input.
      await track.refresh?.catch(() => undefined);
      this.validateTrack(track);
      this.armManualResolution(track, compact, terminal);
      // Re-observe after the ACK. Claim/release, elapsed time and unchanged idle
      // cannot prove that a human intervention settled this compact operation.
      await this.refresh(track).catch(() => undefined);
      return { leaseId: next.leaseId, expiresAt: next.expiresAt };
    } finally { release(); }
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const waiter of this.launchWaiters.splice(0)) waiter();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.configuring.clear();
    this.parallelPreferences.clear();
    this.leases.clear();
    for (const timer of this.inputRefreshes.values()) clearTimeout(timer);
    this.inputRefreshes.clear();
    for (const track of this.tracks.values()) if (track.statusTimer) clearTimeout(track.statusTimer);
    this.tracks.clear();
    this.hookShadow?.stop();
  }
}

/** No trimming or whitespace normalization for a submit-only full-wire comparison. */
function exactComposer(screen: string, provider: CoreProvider): string | null {
  if (/\x1b/.test(screen)) return null;
  // Antigravity CLI: 여러 줄 글이 입력칸에 어떻게 그려지는지 본 적이 없다. 글자까지 견줄 수 없으니 모른다고 한다('제출만 하기' 복구를 하지 않는다).
  if (provider === "gemini") return null;
  const lines = screen.split("\n");
  if (provider === "codex") {
    if (codexDraft(screen) === null) return null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const match = /^\s*› (.*)$/.exec(lines[i]);
      if (match) return match[1];
    }
    return null;
  }
  for (let bottom = lines.length - 1; bottom > 0; bottom--) {
    if (!/^[─━]{3,}$/.test(lines[bottom])) continue;
    let top = bottom - 1;
    while (top >= 0 && !/^[─━]{3,}$/.test(lines[top])) top--;
    if (top < 0) return null;
    const first = /^[❯>] (.*)$/.exec(lines[top + 1]);
    if (!first || lines.slice(top + 2, bottom).some(line => /[│┃]/.test(line))) return null;
    return [first[1], ...lines.slice(top + 2, bottom)].join("\n");
  }
  return null;
}

/** How a CLI starts its own error line. Only the start of a line counts, so conversation text that mentions an error is not one. */
const SCREEN_ERROR_LINE = /^(?:API Error\b|you['’]ve (?:hit|reached) your\b|you['’]re out of usage credits\b|your org is out of usage\b|stream disconnected\b|error sending request\b)/i;
/**
 * The CLI's own connection or usage-limit error line among the last lines of the screen (just above the composer),
 * for a turn that ended without a status report. Any other ending is null.
 */
export function screenTurnError(screen: string): string | null {
  const lines = screen.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/\r?\n/)
    .map(line => line.replace(/^[^\p{L}\p{N}]+/u, "").trimEnd()).filter(Boolean).slice(-12);
  const line = lines.findLast(line => SCREEN_ERROR_LINE.test(line));
  return line && ["network", "usage_limit"].includes(classifyTurnError(line)) ? line : null;
}

/** 오류로 끝난 Codex 턴의 까닭: 입력칸 바로 위의 '■ …' 줄(0.180 실측: 쓸 수 없는 모델). 오류로 끝났을 때만 부른다. */
export function codexErrorLine(screen: string): string | null {
  const lines = screen.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/\r?\n/).map(line => line.trim());
  const start = lines.findLastIndex(line => line.startsWith("■ "));
  if (start < 0) return null;
  // 좁은 화면에서는 긴 오류가 다음 줄로 접힌다. 빈 줄 앞까지가 한 오류다.
  const end = lines.findIndex((line, at) => at > start && !line);
  const error = lines.slice(start, end < 0 ? start + 1 : end);
  return lines.slice(start + error.length).filter(Boolean).length < 6 ? error.join(" ").slice(2).trim() || null : null;
}

/**
 * Guidance only, never a key: the screen reads like some version's folder-trust dialog. A screen that shows the
 * CLI's input box is not one (a real folder-trust dialog has no input box), whatever its banner path or its
 * conversation says about trust.
 */
export function trustDialogLike(screen: string, provider: CoreProvider): boolean {
  if (composerDraft(provider, screen) !== null) return false;
  // Antigravity CLI 의 승인 창은 고른 줄을 `> 1. …` 로, 폴더 신뢰 창은 번호 없이 `> Yes, I trust this folder` 로 그린다(1.5.14 실측). 안내에만 쓴다.
  return provider === "gemini" ? looksLikeFolderTrust(screen, GEMINI_SELECTED_OPTION) || geminiFolderTrust(null, screen) : looksLikeFolderTrust(screen);
}

/**
 * CLI 마다의 입력칸 판독(입력 안전에만 쓴다). "" 는 빈 칸, 글이 있으면 그 글, null 은 입력칸을 알아보지 못했다(넣지 않는다).
 * CLI 를 더하면 여기서 컴파일 오류가 난다: 남의 판독기로 읽으면 빈 칸을 못 알아보거나(전달이 영영 안 들어감) 남의 글을 빈 칸으로 읽는다.
 */
/**
 * 0.3.1 4차 확인(새 문제 1): 입력칸 글(draft)이 IAMCEO 가 넣었다가 멈춘 입력(sent)이 되살아난 것인가. 글자까지 같거나(공백 빼고 견줌: 칸 너비로 접힌다),
 * Claude 가 긴 붙여넣기를 접은 자리표시 하나뿐이고 그 줄 수가 sent 의 줄바꿈 수와 하나 안쪽으로 같을 때(sent 가 접힐 만큼 길 때만)만 true.
 */
export function stoppedDraftMatches(draft: string, sent: string): boolean {
  const squash = (text: string) => text.replace(/\s+/g, "");
  if (!squash(draft)) return false;
  if (squash(draft) === squash(sent)) return true;
  const placeholder = /^\[Pasted text #\d+(?: \+(\d+) lines?)?\]$/.exec(draft.trim());
  if (!placeholder) return false;
  const breaks = (sent.match(/\r\n|\r|\n/g) ?? []).length;
  if (breaks < 3 && sent.length <= 800) return false;
  const lines = placeholder[1] === undefined ? 0 : Number(placeholder[1]);
  return Math.abs(lines - breaks) <= 1;
}
/** 그 CLI 의 사용 한도 메뉴. Antigravity CLI 는 모양이 다르다(gemini-limit-screen.ts). */
const limitMenu = (provider: CoreProvider, screen: string): ReturnType<typeof usageLimitMenu> => provider === "gemini" ? geminiLimitMenu(screen) : screenWordingKnown(provider) ? usageLimitMenu(screen) : null;
export function composerDraft(provider: CoreProvider, screen: string): string | null {
  switch (provider) {
    case "claude": return inputText(screen);
    case "codex": return codexDraft(screen);
    case "gemini": return geminiDraft(screen);
    default: { const unlisted: never = provider; void unlisted; return null; }
  }
}

/**
 * 폴더 신뢰 창의 정확한 파서. 이 결과만이 키를 보낼 근거다(answerApproval).
 * Antigravity CLI 의 폴더 신뢰 창은 견본이 없어 파서를 두지 않았다(띄울 때 trustedWorkspaces 로 미리 막는다). 남의 파서로 읽지 않는다: 늘 null.
 */
function folderTrust(provider: CoreProvider, screen: string, member: RunnerMember): FolderTrustDialog | null {
  // 창 경로로 받아들일 폴더: 늘 cwd, 작업본 팀장이면 그 프로젝트 폴더도(RunnerMember.folderTrustPaths, 12-21 실측 2.1.353 의 repository 판).
  const paths = [member.cwd, ...(member.folderTrustPaths ?? [])];
  switch (provider) {
    case "claude": return claudeFolderTrust(screen, paths);
    case "codex": return codexFolderTrust(screen, paths);
    case "gemini": return null;
    default: { const unlisted: never = provider; void unlisted; return null; }
  }
}

/**
 * 화면 문구로 하는 판정(사용 한도 메뉴, 턴 끝의 오류 줄)을 이 CLI 에 대도 되는가. 그 문구들은 Claude·Codex 화면에서 본 것이다.
 * Antigravity CLI 의 한도 화면은 아직 본 적이 없어 대지 않는다(OSC 의 error·blocked 보고만 따른다). 턴 끝의 오류는 OSC error 의 msg 와 Stop 훅의 error 로 안다
 * (1.5.14 실측: 화면의 `⚠ There was a network issue …` 줄과 OSC msg 가 같은 글이다). API 재시도 화면은 retryScreen 이 CLI 마다 따로 읽는다.
 */
function screenWordingKnown(provider: CoreProvider): boolean {
  switch (provider) {
    case "claude": case "codex": return true;
    case "gemini": return false;
    default: { const unlisted: never = provider; void unlisted; return false; }
  }
}

/**
 * CLI 가 API 에 닿지 못해 스스로 다시 하는 중인 화면인가(관측 network_retry → 지휘가 networkRetryNoticeMs 동안 이어지면 장애로 연다).
 * Claude·Codex 는 `Waiting for API response … check your network`(networkRetryScreen), Antigravity CLI 는 입력칸 바로 위의 진행 줄
 * `Model unavailable (attempt N/9), retrying in Ns...`(1.5.14 실측, geminiRetry)다.
 */
function retryScreen(provider: CoreProvider, screen: string): boolean {
  switch (provider) {
    case "claude": case "codex": return networkRetryScreen(screen);
    case "gemini": return geminiRetry(screen) !== null;
    default: { const unlisted: never = provider; void unlisted; return false; }
  }
}

/** 세션 기록(또는 훅 기록)에서 읽은 전달 증거의 출처 이름. */
function logEvidenceSource(provider: CoreProvider): "claude_log" | "codex_log" | "gemini_log" {
  switch (provider) {
    case "claude": return "claude_log";
    case "codex": return "codex_log";
    case "gemini": return "gemini_log";
    default: { const unlisted: never = provider; void unlisted; return "codex_log"; }
  }
}

/** Input safety only. Unknown composer layouts refuse delivery. */
export function codexDraft(screen: string): string | null {
  const clean = screen.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const lines = clean.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = /^\s*›(?: (.*))?$/.exec(lines[i]);
    if (!match) continue;
    // terminal.read is plain text: the current native Codex placeholder is
    // indistinguishable from someone typing that exact sentence. A manual
    // control lease suspends automation while a person uses this composer.
    const below = lines.slice(i + 1).filter((line) => line.trim());
    // 0.172 실측: 초안이 있으면 단축키 안내가 사라지고 마지막 줄에 오른쪽 끝의 설정 경고 표시(`⚠ 2 warnings · f2 to view`)만 남는다.
    if (below.some((line) => !/^\s*(?:\? for shortcuts|← for agents · \? for shortcuts|\d+% context left|(?:GPT-|gpt-|o\d|codex)[^·]* · [/~]|\S+\s+\d+% context left)/i.test(line) &&
      !/^\s*⚠ \d{1,3} warnings? · f2 to view$/.test(line))) return null;
    const draft = match[1]?.trim() || "";
    return draft === "Ask Codex to do anything" ? "" : draft;
  }
  return null;
}

/** Codex 의 진행 줄: '• Working (12s • esc to interrupt)', 요약 제목이 붙은 '• Inspecting files (1m 02s • esc to interrupt)'. */
const CODEX_PROGRESS = /esc to interrupt|\bWorking \(|\(\s*\d+[hms]\b[^)]*•/i;
/** 0.166.0: '  1 background terminal running · /ps to view · /stop to close', 여럿이면 terminals. */
const CODEX_BACKGROUND = /^\s*(\d{1,4}) background terminals? running(?=\s|·|$)/i;
/**
 * 턴은 끝났지만 Codex 가 띄운 백그라운드 터미널이 살아 있는 화면이면 그 수, 아니면 null. 빈 입력칸(codexDraft 가 "")이고, 화면 어디에도
 * 진행 줄이 없고, 입력칸 바로 위의 글 줄이 'N background terminal(s) running …' 이어야 한다. 조금이라도 다르면 null 이다.
 * 화면만으로 턴 끝을 정하지 않는다(Codex 기록과 함께 본다. CoreRunner.codexBackground).
 */
export function codexBackgroundTerminals(screen: string): number | null {
  if (codexDraft(screen) !== "") return null;
  const lines = screen.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split("\n");
  if (lines.some(line => CODEX_PROGRESS.test(line))) return null;
  const composer = lines.findLastIndex(line => /^\s*›(?: (.*))?$/.test(line));
  for (let i = composer - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const count = Number(CODEX_BACKGROUND.exec(line)?.[1] ?? 0);
    return count > 0 ? count : null;
  }
  return null;
}


export { ensureCoreServer } from "../core-supervisor.ts";
