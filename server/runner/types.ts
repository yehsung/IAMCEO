import type { ActivityKind, ApprovalOption, ApprovalPrompt, Backend, BlockedReason, CliProvider, DeliveryEvidence, DeliveryFinding, Effort, MemberKind, MemberOrigin, PermissionMode, StatusObservation } from "../../shared/types.ts";
import type { ContextReading } from "./context.ts";
import type { ServerTextRef } from "../../shared/server-text.ts";
import type { InterruptReason } from "../service-contracts.ts";
import type { EnvelopeTrace } from "./conversation-log.ts";
import type { SessionLog } from "./session-steps.ts";

// 실행기 계약. 운영이 등록하는 실행기는 core 하나다(server/runner/core.ts 의 CoreRunner).
// 옛 herdr·headless 실행기는 지웠다. 그 실행기만 내던 이벤트(context·subagents·background)와 전용 옵션도 함께 없앴다.
// subagents 사건은 0.2.7 에 core 실행기의 것으로 다시 생겼다(모양이 다르다: quality·count).

/**
 * not_blocked: 승인 창 앞이 아니다. unrecognized: 창은 있으나 승인 창으로 못 읽었다. changed: 보여 준 창과 지금 창이 다르다(current 에 새 창).
 * no_option: 그런 번호가 없다. no_effect: 눌렀는데 창이 그대로다. gone: 터미널이 없다.
 */
/** 0.3.4: 화면에서 읽은 확인 창과 그 지문(창의 글·터미널 주소·세션 세대). */
export interface RunnerScreenPrompt { fingerprint: string; dialog: import("./screen-dialog.ts").ScreenDialog; /** false 면 지금은 키를 보낼 수 없다(앞 입력의 결과를 모름, 키를 모르는 엔진). */ answerable?: boolean }
export type ApprovalAnswer =
  | { ok: true; prompt: ApprovalPrompt; chosen: ApprovalOption }
  | { ok: false; reason: "not_blocked" | "unrecognized" | "changed" | "no_option" | "no_effect" | "gone" | "input_busy"; current?: ApprovalPrompt | null };

export interface RunnerMember {
  /** Official interactive provider; absent means Claude. "gemini" 는 Antigravity CLI(`agy`)다. */
  cli?: CliProvider;
  /** Native subagent preference, retained across core reconnects. */
  parallel?: boolean;
  id: string;
  projectId: string;
  handle: string;
  name: string;
  cwd: string;
  sessionId: string | null;
  paneId: string | null;
  model: string | null;
  effort: Effort | null;
  /** 서브에이전트 모델. CLI 를 띄울 때 환경변수로 넘긴다. null 이면 넘기지 않는다. */
  subagentModel: string | null;
  permissionMode: PermissionMode;
  /**
   * Antigravity CLI 만: 권한 auto 를 대신하는 모드(accept-edits + 터미널 샌드박스)로 띄운다. 그 팀장의 앞 실행이 auto 로 뜨지 않았을 때 서버가 켠다
   * (gemini-inject.ts geminiSettings 의 autoFallback). 없으면 false.
   */
  geminiAutoFallback?: boolean;
  kind: MemberKind;
  /** adopted 는 옛 실행기 시절 넘겨받은 명부다. core 는 그 세션을 띄우지도 끝내지도 않는다(unsupported). */
  origin?: MemberOrigin;
  /** 영속 세대. 미확인을 0으로 복원하지 않는다. */
  sessionGeneration?: number;
  /**
   * 0.2.13(Claude 만): 대표의 개인 도구를 빼고 띄운다. connectors 가 false 면 claude.ai 커넥터를 싣지 않고(ENABLE_CLAUDEAI_MCP_SERVERS=false),
   * disablePlugins 의 플러그인은 끄고 띄운다(--settings 의 enabledPlugins). 없으면 사용자 설정 그대로다.
   */
  claudeTools?: { connectors: boolean; disablePlugins: string[] };
  /** 0.5.0(Codex 비서만): 사용자 설정에 적힌 MCP 서버 가운데 끄고 띄울 것(codex-model.ts codexServers). */
  codexOffServers?: string[];
  /** 0.2.13(Claude 만): 이 크기(토큰)에서 CLI 가 스스로 압축한다(CLAUDE_CODE_AUTO_COMPACT_WINDOW). 없으면 CLI 기본. */
  compactWindow?: number;
  /**
   * 0.3.0 팀장별 작업본(W8): 작업본을 켠 프로젝트의 세션(shared·lead)과 작업본 팀장(own)을 띄울 때만 있다(Orchestrator.launchMember). Member 의 worktree 칸(앱에 보이는 작업본 요약)과 다른 이름이다.
   * guard 는 위험한 git·파일 쓰기 판정 설정(Claude PreToolUse 훅·agy 도구 훅·Codex git shim), addDirs 는 CLI 의 '추가 폴더'
   * (own: 산출물 자리, Codex 는 공용 git 폴더도). lead·lead-merge 인 Codex 총괄은 IAMCEO 도구 시간 상한을 늘린다. 없으면 지금 그대로다.
   */
  worktreeLaunch?: { role: "own" | "shared" | "lead" | "lead-merge"; guard: import("../git-guard.ts").GitGuardConfig; addDirs: string[] };
  /** 0.5.0: browser·site_login 을 받는 세션. Codex 는 IAMCEO 도구의 시간 상한을 늘려 띄운다(기본 60초로는 browser 한 번이 끊기고, 이미 누른 것의 결과를 잃는다). */
  webTools?: true;
  /** 0.4.0(S1): 하던 턴에 글을 넣는 PostToolBatch 훅을 싣고 띄운다(interject-hook.ts). 바로 말 전하기를 켠 프로젝트의 Claude 팀장·총괄에만 있다. */
  interject?: true;
  /** 0.4.0(S3): 무거운 빌드를 줄 세우는 훅을 싣고 띄운다(build-hook.ts·gemini-tool-hook.ts). 줄을 켠 서버의 '모두 허용' 세션(Claude·Gemini)에만 있다. */
  buildQueue?: true;
  /**
   * 0.3.0: 폴더 신뢰 창의 경로로 cwd 말고도 받아들일 폴더. 작업본 기록(active|removed)이 있는 팀장에게만 그 프로젝트 폴더(project.cwd) 하나가 있다
   * (Orchestrator.runnerMember). Claude Code 2.1.353 은 작업본 안에서 띄우면 'Trust this repository?' 창에 작업본이 아니라 본 저장소 폴더를 보인다
   * (12-21 실측). 작업본이 프로젝트 폴더의 신뢰를 물려받는 W7 과 같은 근거다. 그 밖의 세션은 없다(창 경로는 cwd 와 글자 일치만).
   */
  folderTrustPaths?: string[];
}

export interface StartOpts {
  systemPromptFile: string;
  mcpConfigFile: string;
  resume: boolean;
  /** 있으면 --settings 로 넘긴다(Claude). 상태줄 기록과, 대표가 확인한 바이패스 모드의 경고 창 끄기가 들어 있다. */
  settingsFile?: string;
  /** 글 끝에 #id 가 없을 때 쓸 표지. 재시작 복구에서 이번 글이 들어갔는지 찾는다. */
  marker?: string;
  /** start 전 저장된 실행 의도. 응답 유실 뒤 같은 operation/member로 재결합한다. */
  operationId?: string;
}

/** 내부 식별자. 프로토콜 generation(예: core 1)과 멤버 sessionGeneration은 별개다. */
export interface RunnerTerminalIdentity {
  terminalId: string | null;
  sessionId: string | null;
  sessionGeneration: number;
  process: { pid: number; startedAt: string | null } | null;
}
/** 같은 관측에서 나온 이벤트는 같은 식별자를 싣는다. 시험용 가짜 실행기는 생략할 수 있다. */
export interface RunnerObservation {
  terminalId?: string | null;
  sessionGeneration?: number;
  turn?: number | null;
  inputEpoch?: number | null;
  observedAt?: string;
  runId?: string;
}
export interface RunnerStartResult {
  sessionId: string | null;
  paneId: string | null;
  rejoined?: boolean;
  identity?: RunnerTerminalIdentity;
}
export type RunnerReattachResult =
  | { outcome: "rejoined"; started: RunnerStartResult }
  | { outcome: "not_found" | "conflict" | "unknown"; code: string; detail?: string };
export interface RunnerStopOptions { whileWorking?: boolean }
export interface DeliveryLogBaseline {
  /** 검증된 provider 루트 내부 경로. HTTP 응답에 직렬화하지 않는다. */
  path: string;
  fileIdentity: string | null;
  /** 마지막 완성 JSONL 행 뒤의 byte offset. 일부 줄/미탐색은 완전 부재가 아니다. */
  offset: number;
  eventId: string | null;
}
export interface DeliveryBaseline {
  serverEpoch: string;
  turn: number | null;
  inputEpoch: number | null;
  logs: DeliveryLogBaseline[];
  /** native ID 미확정 후보 탐색도 재시작 때 같은 기준선을 사용한다. */
  capturedAt: string;
  /**
   * 11-16(Claude): 봉투를 쓰기 직전의 훅 사건 파일 자리. 그 전달의 턴 끝(Stop·StopFailure)은 이 뒤에 덧붙은 줄에서만 찾는다
   * (CoreRunner.claudeQuiet, 핫픽스 A 의 압축 hookMark 와 같은 뜻). null: 그때 자리를 읽지 못해 훅을 근거로 쓰지 않는다. 없음: 이 칸을 모르던 서버가 쓴 봉투.
   */
  hookMark?: import("./hook-events.ts").HookEventsMark | null;
}
export interface DeliveryProbe {
  dispatchId: string;
  cli: CliProvider;
  backend: Backend;
  markers: { deliveryId: string; marker: string }[];
  bundleMarker: string;
  identity: RunnerTerminalIdentity;
  baseline: DeliveryBaseline;
  wireSha256: string;
  /** 0.4.0(S1): 봉투가 들어간 길. 없으면 터미널 입력, "hook" 이면 일하는 중인 Claude 에게 PostToolBatch 훅으로 준 글이다(server/interject.ts). */
  channel?: "hook";
}
export interface DeliverySnapshot {
  identity: RunnerTerminalIdentity;
  observedAt: string;
  turn: number | null;
  inputEpoch: number | null;
  ownership: "verified" | "conflict" | "unknown";
  status: "working" | "idle" | "done" | "blocked" | "gone" | "unknown";
  blockedReason: BlockedReason | null;
  leaseActive: boolean;
  mutation: "none" | "send" | "config" | "compact" | "manual" | "unknown";
  composer: "empty" | "matches" | "different" | "unknown";
  /** settled는 원래 쓰기의 완료/입력 큐 소진 증거다. 단순 timeout/화면 안정이 아니다. */
  originalWrite: "not_written" | "rejected" | "settled" | "unresolved";
  externalInput: boolean | null;
}
export interface DeliveryInspection {
  evidence: DeliveryEvidence[];
  finding: DeliveryFinding;
  /** 일부 묶음만 확인되면 해당 ID만 반환한다. */
  receivedDeliveryIds: string[];
  snapshot: DeliverySnapshot | null;
  quiescence: "settled" | "unresolved";
}
/** 임의 본문을 받지 않는다. 저장 봉투/원본 판을 같은 입력 mutex 안에서 다시 검증한다. */
export interface DeliveryRepair {
  action: "resend" | "submit_only";
  dispatchId: string;
  expectedRecoveryVersion: number;
  expectedSessionGeneration: number;
  expectedSessionId: string | null;
  expectedTerminalId: string;
  expectedInputEpoch: number;
}
export type DeliveryEffect = "not_written" | "rejected" | "unknown";
export interface DeliveryReceipt {
  dispatchId: string;
  receivedAt: string;
  /** gemini_log: Antigravity CLI 훅 기록(PreInvocation 의 lastUserInput)에서 전달 표지를 찾았다. */
  source: "transport" | "claude_log" | "codex_log" | "gemini_log";
}

/** 0.4.0(S12, A-8): 입력칸에 보내지 않은 채 남은 글. hash 는 공백을 뺀 글의 지문이다. */
export interface UnsentDraft { terminalId: string; hash: string; text: string }
/** cleared 지웠다, changed 글이나 터미널이 달라졌다, busy 지금은 지울 수 없어 키를 누르지 않았다, unknown 눌렀는데 결과를 모른다. */
/** hint: 눌러 보니 친 글이 아니라 빈 칸의 안내 문구였다. 앞으로 빈 칸으로 읽는다. */
export type ClearDraftResult = "cleared" | "hint" | "changed" | "busy" | "unknown";
/**
 * input_busy: 빈 입력칸을 확인하지 못했다(사람이 쓰던 글, 선택 창·승인 창, 직접 조작권). core 는 남의 글을 지우지 않고 넣지 않는다.
 */
export type SendResult =
  | { ok: true; /** 검증된 수신 ACK와 턴 시작은 다르며 started:false도 재전송 근거가 아니다. */ started?: boolean | null; turn?: number; receipt?: DeliveryReceipt }
  | { ok: false; reason: "busy" | "blocked" | "input_busy" | "down" | "gone" | "error"; detail?: string; retryable: boolean; /** 누락/모르는 오류는 unknown으로 다룬다. */ deliveryEffect?: DeliveryEffect };

export type RunnerEvent = RunnerObservation & (
  | { type: "status"; memberId: string; status: "working" | "idle" | "blocked" | "gone"; blockedReason?: BlockedReason | null; usageLimit?: import("../api-outage.ts").UsageMenu; observation?: StatusObservation; exit?: { reason: string | null; exitCode: number | null } }
  | { type: "input_ready"; memberId: string }
  | { type: "turn_end"; memberId: string; finalText: string; isError: boolean; errorText?: string; exitCode?: number | null; reason?: string | null;
      /** 상태 보고가 사라져 끝난 것으로 읽은 턴. 끝난 것은 맞지만 성공했다는 증거는 아니다. */
      inferred?: boolean;
      /** 0.5.0: 모델 거절로 끝난 턴에만 싣는다. 그 전에 답을 쓰거나 도구를 불렀는가(모르면 null). */
      worked?: boolean | null;
      /**
       * turn 을 비운 끝(core 의 번호가 아직 오르지 않았다. Codex 백그라운드 터미널, CoreRunner.endCodexBackgroundTurn)에서 그 끝의
       * 문맥 측정(context_usage)이 실은 core turn 번호. 총괄은 '방금 끝난 턴'(completedTurn)을 적을 때만 쓴다.
       */
      contextTurn?: number }
  | { type: "activity"; memberId: string; kind: ActivityKind; text: string | ServerTextRef;
      /** 같은 줄을 한 번만 남기는 열쇠(재시작 뒤에도). Store.appendActivity 의 eventKey. */
      eventKey?: string;
      /** 서버가 남기는 알림 줄이다. CLI 가 일한 근거가 아니므로 실행 기록의 마지막 진전 시각을 바꾸지 않는다. */
      notice?: true }
  /**
   * 턴 끝 실측 창·사용량 또는 화면 추정. 서버가 출처와 함께 저장하고 문맥 % 를 정한다.
   * live: 0.2.13 — 턴 도중·쉬는 동안 대화 기록으로 잰 크기(약 1분마다). 화면의 % 만 고치고 압축 판단의 근거(턴 끝 측정)는 바꾸지 않는다.
   */
  | ({ type: "context_usage"; memberId: string; live?: true } & ContextReading)
  | { type: "session"; memberId: string; sessionId: string }
  /**
   * 0.2.7(묶음 6): 지금 돌고 있는 서브에이전트 수(CoreRunner 가 CLI 자기 기록으로 잰 값, server/runner/subagents.ts). 값이 바뀔 때만 낸다.
   * exact: CLI 자기 셈 그대로. estimated: 그 뒤의 띄움·끝 알림을 더하고 뺀 값. unknown: 근거가 없다(count null).
   */
  | { type: "subagents"; memberId: string; quality: "exact" | "estimated" | "unknown"; count: number | null }
  | { type: "compacted"; memberId: string }
  /**
   * 0.2.14: Claude 훅이 턴을 성공으로 끝냈다고 남겼다(Stop). at 은 훅 기록의 시각(ms). 서버의 턴 끝(turn_end)과 짝짓지 않는다:
   * 대표가 터미널에 직접 친 턴·뒤 작업 알림으로 Claude 가 스스로 연 턴처럼 서버가 끝을 모르는 턴도 든다. 한도가 풀렸다는 근거로만 쓴다.
   */
  | { type: "hook_turn_ok"; memberId: string; at: number }
  | { type: "pane"; memberId: string; paneId: string }
  /**
   * Antigravity CLI 만: 이 터미널의 agy 가 실제로 든 모드(상태줄 입력의 cycle_mode, gemini-status.ts). 띄운 뒤 자리 잡은 값이 바뀔 때만 낸다.
   * cycleMode: "auto"·"accept-edits"·"plan", 칸이 없으면 "default"(문서: default 모드에서는 빠진다). sandbox: 상태줄의 sandbox.enabled(모르면 null).
   * 서버는 권한 auto 로 띄웠는데 처음 자리 잡은 모드가 default 면 다음 띄우기를 대신하는 모드로 바꾼다(Orchestrator).
   */
  | { type: "gemini_mode"; memberId: string; cycleMode: string; sandbox: boolean | null;
      /** 이 터미널에서 처음 자리 잡은 모드인가. 처음이 아니면 사람이 터미널에서 바꾼 것이다(Shift+Tab). */
      initial: boolean }
);

export interface TerminalControlAction { action: "claim" | "release" | "input" | "key"; leaseId?: string; text?: string; key?: string;
  /** claim 만: 지난 내용을 보려는 조작권. 읽기 연결이 붙어 이어 가기 전에는 짧게만 준다. */
  reading?: boolean }
export type TerminalControlRequest = TerminalControlAction;
export interface TerminalControlResult { leaseId?: string; expiresAt?: number }

/**
 * 선택 항목(?)은 시험용 가짜 실행기가 생략할 수 있게 남겨 둔 것이다. 생략하면 총괄은 그 기능이 없는 것으로 다룬다.
 * 운영 실행기는 FullRunner 로 전부 구현한다.
 */
export interface Runner {
  terminalInfo?(m: RunnerMember): Promise<{ cols: number; rows: number }>;
  terminalLease?(memberId: string): import("../service-contracts.ts").TerminalLease | null;
  renewLease?(memberId: string, leaseId: string): number;
  noteTerminalInput?(memberId: string, write: () => void): Promise<void>;
  /** Explicit human terminal control; claim pauses automatic delivery. */
  terminalControl?(m: RunnerMember, action: TerminalControlAction): Promise<TerminalControlResult>;
  readonly kind: Backend;
  available(): Promise<{ ok: boolean; detail?: string }>;
  /** 세션을 만들거나 이어서 연다. */
  start(m: RunnerMember, o: StartOpts): Promise<RunnerStartResult>;
  /** 조회/기존 소유 terminal bind만 한다. 후보 부재/충돌을 terminal.run의 허가로 쓰지 않는다. */
  reattachOwned?(m: RunnerMember): Promise<RunnerReattachResult>;
  /** 턴을 시작한다(글 넣기). 한 직원당 동시에 한 턴. */
  send(m: RunnerMember, text: string, o: StartOpts, urgent?: boolean): Promise<SendResult>;
  /** 미지원 hook은 unknown이다. 성공으로 대체하거나 자동 본문 재전송하지 않는다. */
  inspectDelivery?(m: RunnerMember, query: DeliveryProbe): Promise<DeliveryInspection>;
  repairDelivery?(m: RunnerMember, request: DeliveryRepair): Promise<SendResult>;
  /** 0.5.0: 이 봉투(묶음 표식)가 지금 대화의 기록에 남아 있는가, 그 뒤에 압축이 있었는가. 읽기만 한다. 없으면 모르는 것으로 본다. */
  traceEnvelope?(m: RunnerMember, bundleMarker: string): EnvelopeTrace;
  /** 0.5.0: 그 세션의 대화 기록 파일이 있는 자리(요청의 과정이 한 일을 읽는다). 못 찾으면 null. */
  sessionLog?(m: RunnerMember, sessionId: string): SessionLog | null;
  /**
   * 엔진이 그 터미널을 끝났다고 알리거나, 모른다고 확정해 답했는가. 살아 있거나 답이 없으면 false 다(답이 없는 것은 사라졌다는 근거가 아니다).
   * 읽기만 한다.
   */
  terminalGone?(terminalId: string): Promise<boolean>;
  /**
   * 터미널 없이 세션 기록만 읽어 봉투의 수신 표지를 찾는다. 봉투가 묶인 터미널의 사라짐이 확정된 뒤에만 쓴다:
   * 그 터미널의 입력칸·턴 번호는 더 볼 수 없고 볼 까닭도 없다. snapshot 은 없고 finding 은 received·not_received·unknown 뿐이다.
   * not_received 는 판정 범위를 끝까지 읽었고 표지가 없다는 뜻이다.
   */
  inspectGoneDelivery?(m: RunnerMember, query: DeliveryProbe): DeliveryInspection;
  isBusy(memberId: string): boolean;
  /**
   * 일하는 중인 턴에 긴급 글을 끼워 넣을 수 있는가. false 면 긴급도 턴이 끝난 뒤 보통 묶음으로 나간다
   * (넣을 수 없는 실행기에 시도하면 거절 기록만 쌓여 그 직원의 대기열이 통째로 미뤄졌다). 없으면 넣을 수 있다고 본다.
   */
  readonly interjects?: boolean;
  /**
   * Whether this member is actually running (or may be running) a CLI turn and so holds one of maxConcurrentTurns.
   * A write whose result is unknown on a CLI that is observed idle/done is a delivery fence, not a running turn.
   * Absent: isBusy is used.
   */
  occupiesTurnSlot?(memberId: string): boolean;
  compact(m: RunnerMember, focus: string, o: StartOpts): Promise<SendResult>;
  setParallel(m: RunnerMember, on: boolean, o: StartOpts): Promise<SendResult>; // /effort ultracode on|off
  /** why: 누가 멈췄나(기본 owner). 멈춘 턴의 입력을 다음 전달에 어떻게 다시 실을지 정한다(StoppedInputState). */
  interrupt(m: RunnerMember, why?: InterruptReason): Promise<void>;
  /**
   * 잠재우기: 터미널을 끝낸다(세션 기록은 남는다). {whileWorking:false} 면 최종 상태를 다시 검사하고,
   * 실제 종료를 확인한 뒤 resolve 한다.
   */
  stop(m: RunnerMember, opts?: RunnerStopOptions): Promise<void>;
  /** stop 이 터미널을 끝낼 수 있는지 아무것도 바꾸지 않고 본다. 못 끝내면 stop 과 같은 오류를 던진다. whileWorking: 곧 끊을 턴이라 일하는 중은 문제 삼지 않는다. */
  checkStop?(m: RunnerMember, opts?: RunnerStopOptions): Promise<void>;
  screen(m: RunnerMember): Promise<string>;
  /** 실행기가 확인할 수 있는 승인·설정 창을 읽는다. 아니거나 알아볼 수 없는 창이면 null. */
  usageLimitSnapshot?(m: RunnerMember): Promise<{ menu: import("../api-outage.ts").UsageMenu | null; state: string | null }>;
  dismissUsageLimit?(m: RunnerMember, fingerprint: string): Promise<{ ok: boolean; note?: string }>;
  approval?(m: RunnerMember): Promise<ApprovalPrompt | null>;
  /** 화면을 다시 읽어 fingerprint 가 같을 때만 고른 선택지에 맞는 키를 한 번 보내고 상태를 다시 관측한다. */
  answerApproval?(m: RunnerMember, fingerprint: string, option: number): Promise<ApprovalAnswer>;
  /** 0.3.4 화면 카드: CLI 가 막힘을 알린 지금의 확인 창. 막힘이 아니거나 다른 길이 있는 창(폴더 신뢰·계정 전환·사용 한도·로그인)이면 null. */
  screenPrompt?(m: RunnerMember): Promise<RunnerScreenPrompt | null>;
  /** 화면을 다시 읽어 지문이 같을 때만 대표의 답을 한 번 보내고, 창이 바뀌는지 본다. */
  answerScreenPrompt?(m: RunnerMember, fingerprint: string, reply: import("../tool-permission.ts").ScreenPromptReply): Promise<import("../tool-permission.ts").ScreenPromptOutcome>;
  on(cb: (e: RunnerEvent) => void): void;
  shutdown(): Promise<void>;
  /**
   * 쉬고 있는 세션을 새 설정(모델·effort·서브에이전트)으로 다시 연다. 기록은 그대로 이어진다. 넣기 전 점검(승인 창·일하는 중·입력칸)을 똑같이 한다.
   * 총괄은 이 메서드가 있으면 '설정 맞추기를 하는 실행기'로 보고, 실제 다시 열기는 자기 쪽 절차(switchProvider)로 한다.
   */
  applyConfig?(m: RunnerMember, o: StartOpts): Promise<SendResult>;
  /** 세션 기록이 디스크에 있는가. 모르면 구현하지 않는다. 이어 열기가 실패했을 때 새 세션으로 갈지 정한다. */
  sessionExists?(m: RunnerMember): boolean;
}

/** 운영 실행기(CoreRunner)가 지키는 전체 계약. 선택 항목까지 모두 구현해야 컴파일된다. */
export type FullRunner = Required<Runner>;
