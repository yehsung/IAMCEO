// http.ts 가 부르는 Orchestrator 의 겉면. 비즈니스 흐름은 구현체(orchestrator.ts)가 맡는다.
// 처리할 수 없는 요청은 ApiError(status, 한국어 메시지)를 던지면 그대로 응답이 된다.
import type {
  AnswerApprovalReq,
  AnswerReq,
  DecisionReanswerReq,
  ApprovalPrompt,
  CliAccountCli,
  CliProvider,
  CreateProjectReq,
  CreateMemberReq,
  RuntimeInfo,
  Decision,
  Member,
  Message,
  PatchMemberReq,
  PatchProjectReq,
  Project,
  SendMessageReq,
  Settings,
  SettingsPatch,
  TidyResult,
  Todo,
  DeliveryRecoveryRequest,
  DeliveryRecoveryResult,
} from "../shared/types.ts";

import type {
  AgentOperationContext,
  FreshSessionRequest,
  ManualInboxAckRequest,
  ManualInboxAckResult,
  ManualInboxBatch,
  MemberConfigWriteRequest,
  MemberConfigWriteResult,
  OperationReceipt,
  RevisionPrecondition,
  SettingsWriteRequest,
  SettingsWriteResult,
  TerminalControlRequestV2,
  TodoDoneRequest,
  TodoWriteResult,
} from "../shared/operations.ts";

import type { TerminalControlAction, TerminalControlResult } from "./runner/types.ts";
import type { ToolPermissionPoll, ToolPermissionRequest } from "./tool-permission.ts";

export { ApiError } from "./store.ts";

/** `GET /agent/tools` 응답의 한 항목. MCP 도구 정의와 같은 모양. */
export interface AgentToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** `POST /agent/tool` 응답. text 는 CLI 세션이 받는 도구 결과. */
export interface AgentToolResult {
  text: string;
  isError?: boolean;
  /** 있으면 브리지가 `/agent/ask/wait` 로 답을 기다린 뒤 그 글을 결과로 돌려준다(origin=manual 의 ask). */
  wait?: { decisionId: string };
}

/** `POST /agent/ask/wait` 응답. done=false 면 브리지가 다시 부른다. */
export type AskWaitResult = { done: false } | { done: true; text: string; decision: Decision };

export interface OrchestratorApi {
  /** 0.5.0: 줄에 넣은 글을 그 팀장에게 보낸다(맡긴 일이 끝났을 때 runs.ts 가 부른다). */
  pump?(memberId: string): Promise<void>;
  /** 0.5.0: 그 직원의 세션 하나의 대화 기록 파일(요청의 과정). 못 찾으면 null. */
  sessionLog?(memberId: string, sessionId: string): import("./runner/session-steps.ts").SessionLog | null;
  terminalStreamInfo?(memberId: string): Promise<{ cols: number; rows: number }>;
  terminalStreamLease?(memberId: string): import("./service-contracts.ts").TerminalLease | null;
  renewTerminalStreamLease?(memberId: string, leaseId: string): number;
  terminalStreamInput?(memberId: string, write: () => void): Promise<void>;
  /** 이 조작권으로 입력 연결을 연다(지난 내용만 보던 것이 아니다). */
  noteTerminalInputStarted?(memberId: string): void;
  onTerminalStreamShutdown?(close: () => Promise<void>): () => void;
  onTerminalLeaseEnded?(ended: (memberId: string, leaseId: string | null) => Promise<void>): () => void;
  /** Store 로 프로젝트를 만들고 goal·startConductor 를 처리한다. */
  createProject(req: CreateProjectReq): Promise<Project>;
  /** 프로젝트 변경 단일 진입점. W9 HTTP 전환 전 fake/v1 hook은 호환한다. */
  patchProject?(projectId: string, patch: PatchProjectReq): Promise<Project>;
  createMember?(projectId: string, req: CreateMemberReq): Promise<Member>;
  runtimeInfo?(): Promise<RuntimeInfo>;
  /**
   * 0.2.8: 앱에서 CLI 로그인이 끝났다(server/cli-login.ts). 떠 있는 팀장에게 새 계정을 적용한다(Orchestrator.cliLoggedIn).
   * 0.2.10 부터 Gemini(Antigravity CLI)도 받는다(계정 세대가 CLI 마다 따로다). setupBlocked 는 Gemini 만: 로그인·첫 설정 화면에서 멈춰 그대로 둔 팀장 수.
   */
  cliLoggedIn?(cli: CliAccountCli, after: string | null, before: string | null): Promise<{ changed: boolean | null; reopenedNow: number; atNextTurn: number; setupBlocked?: number }>;
  /** 0.2.12: 서버가 다시 읽은 계정 지문. IAMCEO 밖에서 바뀐 계정이면 떠 있는 팀장에게 적용한다(Orchestrator.cliAccountSeen). */
  cliAccountSeen?(cli: CliAccountCli, identity: string, relogin?: boolean): Promise<unknown>;
  /** 0.2.12: 그 CLI 에 사용 한도·로그인 오류로 멈춘 팀장이 있다(계정을 짧은 간격으로 다시 읽는다). */
  accountUrgent?(cli: CliAccountCli): boolean;
  /** 0.2.12: 한도 카드의 이어가기가 이어가기 전에 지금 계정을 새로 읽게 하는 길(서버를 꾸릴 때 넣는다). */
  accountRefresh?: ((cli: CliAccountCli, waitMs?: number) => Promise<void>) | null;
  /** 0.2.11: 앱에서 대표가 CLI 를 새 판으로 올렸다(server/cli-update.ts). 떠 있는 총괄·팀장은 쉬는 때에 같은 대화로 다시 열려 새 판을 쓴다(Orchestrator.cliUpdated). */
  cliUpdated?(cli: CliProvider): Promise<{ atNextTurn: number }>;
  /** 0.2.13: 이 프로젝트의 팀장에게 싣는 개인 도구를 바꾼다. 떠 있는 Claude 팀장은 쉬는 때에 같은 대화로 다시 열린다. */
  setMemberTools?(projectId: string, patch: import("../shared/types.ts").MemberToolsReq): { memberTools: import("../shared/types.ts").MemberTools; atNextTurn: number };
  /**
   * 0.3.0: 프로젝트의 비서 모드를 바꾼다(Orchestrator.setSecretaryMode). 켜면 비서를 띄우고(잠든 비서는 같은 세션으로 깨운다) 총괄을 PM 으로 쉬는 때 다시 연다.
   * 끄면 비서를 잠재우고 총괄을 되돌린다. 켜진 채 cli 만 바꾸면 비서의 AI 도구를 바꾼다(projects.chief_cli 는 그대로).
   */
  setSecretaryMode?(projectId: string, req: import("../shared/types.ts").SecretaryModeReq): Promise<import("../shared/types.ts").SecretaryModeResult>;
  /** 0.4.0: 비서 AI 를 고른 적이 없는 프로젝트에 서버가 고른 AI(고른 적이 있으면 null). */
  secretaryAi?(projectId: string): Promise<import("../shared/types.ts").SecretaryAiPick | null>;
  /** 0.5.0: 비서 AI 자동 전환의 버튼(POST /api/projects/:id/secretary/ai-switch). */
  pressSecretaryAiSwitch?(projectId: string, req: import("../shared/types.ts").SecretaryAiSwitchReq): Promise<import("../shared/types.ts").Project>;
  /** 0.5.1: 상태 화면이 한도를 읽었다. Gemini 기록이 묵었으면 뒤에서 새로 읽는다(기다리지 않는다). */
  refreshGeminiLimits?(): void;
  /** 0.4.0: secretaryAiState 의 마지막 답. 새로 읽지 않는다(http.ts 가 넣는다). */
  secretaryAiKnown?: ((cli: import("../shared/types.ts").CliProvider) => import("../shared/types.ts").SecretaryAiState | undefined) | null;
  /** 0.4.0: 그 AI 를 지금 비서로 쓸 수 있는가를 묻는 길. 서버를 꾸릴 때 넣는다(http.ts). */
  secretaryAiState?: ((cli: import("../shared/types.ts").CliProvider, fresh?: boolean, waitMs?: number) => Promise<import("../shared/types.ts").SecretaryAiState>) | null;
  /** 0.5.0: 설치된 CLI 의 판을 묻는 길. 서버를 꾸릴 때 넣는다(http.ts). */
  cliVersion?: ((cli: import("../shared/types.ts").CliProvider) => string | null) | null;
  /** 0.4.0: 로그인된 AI 를 확인했다. AI 가 없어 멈춘 비서를 다시 본다(Orchestrator.secretaryAiFound). */
  secretaryAiFound?(cli?: import("../shared/types.ts").CliProvider): void;
  /** 0.4.0: 모든 프로젝트가 비서와 일하는 서버인가. 없으면 secretary-adopt.ts 의 SECRETARY_ALWAYS 다. */
  readonly secretaryAlways?: boolean;
  /** 0.4.0: 서버가 뜰 때 전환 앞의 DB 사본을 만들지 못한 까닭(점검표). */
  readonly secretaryBackupError?: string;
  /** 0.3.0: 팀장별 작업본 설정(PUT /api/projects/:id/worktrees). 쓰기 서버가 아니면 worktree_writes_disabled. */
  setWorktreeMode?(projectId: string, req: import("../shared/types.ts").WorktreeModeReq): Promise<import("../shared/types.ts").WorktreeModeResult>;
  /** 0.3.0: 작업본 기록 목록·IAMCEO 가 만들지 않은 작업본·켜기 검사(GET /api/projects/:id/worktrees, 읽기만). */
  worktreeList?(projectId: string): Promise<import("../shared/types.ts").WorktreeListResult>;
  /** 0.3.0: 닫힌 팀장의 남은 작업본(kept)을 보관 ref 를 남기고 치운다(POST …/worktrees/:wid/archive). */
  clearWorktreeOutputs?(projectId: string): Promise<import("../shared/types.ts").WorktreeOutputs>;
  archiveWorktree?(projectId: string, worktreeId: string, confirm?: boolean): Promise<import("../shared/types.ts").WorktreeArchiveResult>;
  /** 0.3.0: 점검표 'worktrees' 항목의 사실. 작업본을 쓰는 프로젝트가 없으면 null. */
  worktreeDoctor?(): Promise<import("./flows/worktree.ts").WorktreeDoctorFacts | null>;
  /** 0.3.0: 프로젝트를 지우기 전에 작업본을 정리한다. 기록이 없으면 null. */
  /** 0.4.0(S6): 지난 지시의 저장과 되돌리기. */
  checkpoints?: import("./checkpoints.ts").Checkpoints;
  /** 0.4.0(S7): GitHub 연결. */
  github?: import("./github-link.ts").GitHubLink;
  /** 0.4.0: 대화창에서 사이트 로그인. */
  siteLogins?: import("./site-login/sessions.ts").SiteLogins;
  /** 0.4.0: IAMCEO 브라우저. 기능을 끈 서버와 시험에는 없다. */
  siteBrowser?: import("./site-browser/browser.ts").OwnBrowser | null;
  /** 0.5.0: AI 팀의 browser 도구. */
  browserTeam?: import("./site-browser/team.ts").BrowserTeam | null;
  /** 0.5.0: 웹 일에 쓸 브라우저(GET /api/site-browser)와 남은 로그인 지우기. */
  webBrowserInfo?(): import("../shared/types.ts").WebBrowserInfo;
  clearWebLogins?(): Promise<import("../shared/types.ts").WebBrowserInfo>;
  beforeProjectDelete?(projectId: string): Promise<import("../shared/types.ts").ProjectDeleteWorktrees | null>;
  /** 0.2.11: 그 CLI 로 떠 있는 총괄·팀장 수와 새 판으로 다시 열기를 기다리는 수. */
  cliUpdateStatus?(cli: CliProvider): { live: number; pending: number };
  /** 실행 엔진(herdr-core) 상태. 아직 모르거나 엔진이 없으면 null. */
  engineStatus?(): import("../shared/types.ts").EngineStatus | null;
  /** 운영 안내(예: Tailscale 꺼짐)를 Mac 알림으로 띄운다. 결재 알림 설정과 무관하다. 실제로 띄웠으면 true. */
  notifyOperations?(title: string, body: string): boolean;
  terminalControl?(memberId: string, action: TerminalControlAction): Promise<TerminalControlResult>;
  /** http.ts 가 store.patchProject 를 끝낸 뒤 부른다(runnerEnabled 변화 등에 반응). */
  onProjectPatched(project: Project, patch: PatchProjectReq): void | Promise<void>;
  /** 저장 전에 부른다. 보관할 수 없으면 ApiError 를 던진다. */
  beforeProjectPatch?(project: Project, patch: PatchProjectReq): void | Promise<void>;
  /** 전체 설정. 실행 방식은 core 하나라 다른 값은 ApiError(400)다. */
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  /** 직원별 모델·effort. */
  patchMemberConfig(memberId: string, patch: PatchMemberReq): Promise<Member>;
  freshMemberSession?(memberId: string): Promise<Member>;
  /** 별도 v2 포트. 미지원이면 501/capability=false이며 v1로 쓰기를 내려 보내지 않는다. */
  updateSettingsV2?(patch: SettingsWriteRequest, precondition: RevisionPrecondition): Promise<SettingsWriteResult>;
  patchMemberConfigV2?(memberId: string, patch: MemberConfigWriteRequest, precondition: RevisionPrecondition): Promise<MemberConfigWriteResult>;
  dropTodoV2?(todoId: string, request: { reason?: string }, precondition: RevisionPrecondition): Promise<TodoWriteResult>;
  dropTodo?(todoId: string, reason?: string): Promise<Todo>;
  setTodoDoneV2?(todoId: string, request: TodoDoneRequest, precondition: RevisionPrecondition): Promise<TodoWriteResult>;
  /** 동일 receipt는 세대 재검사 전에 반환한다. pending/unknown 외부 작업을 재생하지 않는다. */
  freshMemberSessionV2?(memberId: string, request: FreshSessionRequest): Promise<OperationReceipt<"fresh_session">>;
  /** claim ID와 입력 순번은 영속 lease에 결합한다. unknown 입력은 조회만 한다. */
  terminalControlV2?(memberId: string, request: TerminalControlRequestV2): Promise<OperationReceipt<"terminal_control">>;
  /** 내부 요청/토큰 없이 허용된 결과만 반환하며 소속은 매번 검사한다. */
  operation?(operationId: string): Promise<OperationReceipt>;
  recoverDelivery?(deliveryId: string, request: DeliveryRecoveryRequest): Promise<DeliveryRecoveryResult>;
  /** 실행기를 지금 다시 본다. 입력을 받기 전에 부른다. */
  refreshConnection?(): Promise<void>;
  /** 연결 상태만 다시 보고 뒤따르는 정리는 기다리지 않는다. 없으면 refreshConnection 을 쓴다. */
  refreshHealth?(): Promise<void>;
  startConductor(projectId: string, cli?: CliProvider): Promise<Member>;
  /** http.ts 가 프로젝트·대상·첨부·멱등(같은 id 재전송)을 먼저 걸러 준다. */
  sendUserMessage(projectId: string, req: SendMessageReq): Promise<Message>;
  /** 0.4.0(S4): 코드 줄에 단 의견을 글 하나로 보낸다. http.ts 가 멱등과 그 줄의 코드를 먼저 챙긴다. */
  sendReview?(projectId: string, req: import("../shared/types.ts").ReviewReq, lines: import("./review-notes.ts").ReviewLine[]): Promise<Message>;
  /** 작업본의 git(바뀐 파일 보기도 이것으로 읽는다). 없으면 http.ts 가 새로 만든다. */
  readonly worktrees?: { git: import("./worktrees.ts").WorktreeGit };
  /** http.ts 가 같은 답 재전송(그대로 반환)·다른 답(409)을 먼저 걸러 준다. store.answerDecision 으로 기록한다. */
  answerDecision(decisionId: string, req: AnswerReq): Promise<Decision>;
  /** 0.4.0(S2): 답이 없으면 추천안으로 먼저 하는 카드의 단추. 없으면(옛 포트) 501. */
  setProvisional?(decisionId: string, action: "hold" | "resume" | "start_now"): Decision;
  /** 끝내 실패한 대표 글을 같은 id 로 다시 넣는다. */
  resendMessage?(existing: Message): Promise<Message>;
  /** 값이 실제로 바뀔 때만 불린다. */
  setTodoDone(todoId: string, done: boolean, completion?: { note?: string; fileIds?: string[]; outcome?: "done" | "dropped" | "delegated" }): Promise<Todo>;
  /** AI 가 닫은 결재(closeKind 있음)를 대표가 다시 연다. 아니면 409. */
  reopenDecision?(decisionId: string): Promise<Decision>;
  /** 0.3.1(R4): 비서가 대표 말로 답한 결재를 대표가 다르게 다시 답한다. 검사(비서 답·24시간·한 번·판)는 저장소가 한다. 없으면(옛 포트) 501. */
  reanswerDecision?(decisionId: string, req: DecisionReanswerReq): Promise<Decision>;
  /** '지금 판 정리'. 총괄에게 판 정리 지시를 넣는다(없거나 잠들었으면 띄운다). http 가 연결을 먼저 본다. */
  tidyBoard?(projectId: string): Promise<TidyResult>;
  /** force: 대표가 화면에서 '그래도 재우기'를 눌렀을 때만. */
  memberSleep(memberId: string, opts?: { force?: boolean }): Promise<Member | void>;
  memberResume(memberId: string): Promise<Member | void>;
  memberCompact(memberId: string): Promise<Member | void>;
  memberInterrupt(memberId: string): Promise<Member | void>;
  /** 0.4.0(S1): 아직 들어가지 않은 대표 글을 하던 턴을 멈추고 지금 보낸다(POST /api/messages/:id/interrupt). */
  interruptForMessage?(messageId: string): Promise<Message>;
  /** 0.4.0(S1): 팀장의 CLI 가 도구를 마치고 물었다(POST /agent/interject). 하던 턴에 넣을 글 또는 null. */
  claimInterject?(member: Member, input: { sessionId: string; hookEvent: string }): string | null;
  /** 직접 띄운 세션을 명부에서 뺀다. */
  memberClose?(memberId: string): Promise<void>;
  /** 직접 띄운 CLI 의 도구 호출로 상태를 고친다. */
  noteManualCall?(member: Member, tool: string): void;
  /** 팀원 터미널의 화면 글. */
  memberScreen(memberId: string): Promise<string>;
  /** 칸이 권한 승인 창 앞이면 그 창. 아니면 null. */
  memberApproval?(memberId: string): Promise<ApprovalPrompt | null>;
  /** 대표가 승인 창의 선택지를 고른다. 창이 바뀌었거나 닫혔으면 409. AI 도구에는 없다. */
  answerApproval?(memberId: string, req: AnswerApprovalReq): Promise<void>;
  /** K(E2): 팀장의 CLI 가 도구 승인 창 앞에서 PermissionRequest 훅으로 올린 요청. 결재 카드를 띄우고 한 번 기다린다(/agent/permission). */
  requestToolPermission?(member: Member, input: ToolPermissionRequest, signal?: AbortSignal): Promise<ToolPermissionPoll>;
  /** K(E2): 같은 카드를 다시 기다린다(/agent/permission/wait). 모르는 카드는 closed. */
  waitToolPermission?(member: Member, id: string, signal?: AbortSignal): Promise<ToolPermissionPoll>;
  /** 0.3.4: 글로 답한 화면 카드에 온 답이 앞의 것과 같은가. null 이면 그런 카드가 아니다. */
  sameTypedAnswer?(decisionId: string, req: AnswerReq): boolean | null;
  /** 0.3.5: 이 답을 서버가 스스로 처리하는가. 참이면 http 가 실행기 연결을 보지 않는다. */
  handlesAnswer?(decisionId: string, req: AnswerReq): boolean;
  /** 터미널에서 CLI 를 부르는 명령. */
  cliCommand?(): string;
  listAgentTools(member: Member): AgentToolDef[] | Promise<AgentToolDef[]>;
  /** signal: 호출한 쪽 연결이 끊기면 기다리던 도구(wait)를 그만둔다. */
  handleAgentTool(member: Member, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AgentToolResult>;
  handleAgentOperation?(member: Member, name: string, args: Record<string, unknown>, context: AgentOperationContext, signal?: AbortSignal): Promise<AgentToolResult>;
  manualInbox?(memberId: string, timeoutMs: number, signal?: AbortSignal): Promise<ManualInboxBatch | null>;
  acknowledgeManualInbox?(memberId: string, request: ManualInboxAckRequest): Promise<ManualInboxAckResult>;
  /** 답이 오거나 timeoutMs(최대 50초)가 지나면 돌아온다. */
  askWait(member: Member, decisionId: string, timeoutMs: number, signal?: AbortSignal): Promise<AskWaitResult>;
}

/** 기다리되 ms 를 넘기면 fallback 으로 답한다. 원래 작업은 계속 돈다. */
export function briefly<T>(work: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback()), ms); })]).finally(() => { if (timer) clearTimeout(timer); });
}
