// v2 전용 쓰기 계약. v1 body/응답에 새 필드를 필수화하지 않는다.
import type { AnswerReq, Member, PatchMemberReq, Settings, SettingsPatch, Todo } from "./types.ts";

export const CONTRACT_HEADER = "X-IAMCEO-Contract";
export const CONTRACT_VERSION = 2;

/** HTTP 경계에서 안전 정수 범위를 검증한다. If-Match는 따옴표를 포함한 정수 revision이다. */
export type Revision = number;
export type SessionGeneration = number;
export interface MemberRevisions { configRevision: Revision; sessionGeneration: SessionGeneration }
export interface SyncRevisions {
  settings: Revision;
  members: Record<string, MemberRevisions>;
  todos: Record<string, Revision>;
}
/** 아직 연결되지 않은 기능은 false. 조회 실패는 연결 전체 실패/쓰기 재생의 근거가 아니다. */
export interface ServerCapabilities {
  contractVersion: 2;
  capabilities: {
    paging: boolean;
    archive: boolean;
    delivery: boolean;
    realtime: boolean;
    push: boolean;
    operations: boolean;
    /**
     * 0.2.7 묶음 4: 결재 답 첨부(AnswerReq.fileIds)와 할 일 닫기 결과(TodoDoneRequest.outcome)를 받는다. 없으면(옛 서버) 새 앱은 그 단추를 감춘다:
     * 옛 서버는 v1 몸의 모르는 칸을 버려 '팀장에게 맡김'이 '했음'으로, 첨부가 빠진 답으로 나가고, v2 몸은 400 이다.
     */
    revisions?: boolean;
    /**
     * 0.2.10: `/api/sync`·`/api/projects/:id/state` 의 `window=1`(창 묶음, ProjectState.window), `/ws?v=2&lite=1&window=1`,
     * `GET /api/projects/:id/todos/done`·`/work/done` 을 받는다. 옛 서버의 `/api/sync` 는 모르는 query 를 400 으로 거절하므로 새 앱은 이 값을 보고 보낸다.
     */
    windowedState?: boolean;
    /** 0.2.10: `GET /api/projects/:id/archive/state?lite=1`(자료 본문을 뺀 보관 상태)을 받는다. 옛 서버는 400 이다. */
    archiveLite?: boolean;
    /**
     * 0.3.0: 비서 모드(PUT /api/projects/:id/secretary, Project.secretary, Message.channel, 대화 쪽 읽기의 scope=owner·team)를 안다.
     * 없으면(옛 서버) 새 앱은 '비서 모드' 줄을 숨기고 지금처럼 그린다.
     */
    secretaryMode?: boolean;
    /** 0.3.0: '메인 컴퓨터' 상태(`GET /api/host`, HostStatus)를 준다. 없으면(옛 서버, 404) 새 앱은 홈의 '메인 컴퓨터' 카드를 그리지 않는다. */
    hostStatus?: boolean;
    /**
     * 0.3.0: 팀장별 작업본(PUT·GET /api/projects/:id/worktrees, Project.worktrees, Member.worktree, POST …/worktrees/:wid/archive)을 안다.
     * 없으면(옛 서버, 404) 새 앱은 '팀장별 작업본' 줄을 숨긴다.
     */
    worktrees?: boolean;
    /**
     * 0.3.1(R3): 결정 기록 쓰기(POST /api/projects/:id/rules)·지난 기록(GET …/rules?history=1)·ProjectRulesList.mode·ProjectSecretary.recordRevision 을 안다.
     * 없거나 false 면 새 앱은 history·POST 를 부르지 않고 메뉴 이름도 '상시 규칙…' 그대로다.
     */
    decisionRecord?: boolean;
    /**
     * 0.3.1(R4): 비서가 대표 말로 답한 결재를 대표가 다르게 다시 답하기(POST /api/decisions/:id/reanswer, Decision.reanswerableUntil·previousAnswer)를 안다.
     * 없거나 false 면 새 앱은 '다르게 답하기' 단추를 숨긴다.
     */
    decisionReanswer?: boolean;
    /**
     * 0.3.1(R5·R1·R2): 비서 대화 칸의 새 칸을 싣는 서버다. Message.choices·replyTo·memory, OwnerRequest.replyMessageId(대화 안 요청 카드),
     * MessageReply.readAt·replyId·doing·slow. 없거나 false 면 새 앱은 빠른 답 단추·요청 카드·머리 상태 줄·기억 칩을 숨긴다(말풍선과 읽는 중 세 단계는 보인다).
     */
    secretaryChat?: boolean;
    /** 0.3.4: 프로젝트마다 비서의 모습 고르기(PUT /api/projects/:id/secretary/character, ProjectSecretary.character). 없으면 새 앱은 고르기를 숨긴다. */
    secretaryCharacters?: boolean;
    /** 0.3.4: 위젯이 읽는 한 묶음(`GET /api/glance`, shared/glance.ts)을 준다. 없으면(옛 서버, 404) 위젯은 업데이트를 안내한다. */
    glance?: boolean;
    /** 0.3.4: 위젯·실시간 표시의 푸시 토큰(`PUT·DELETE /api/glance/push`)을 받는다. 이 Mac 에 APNs 키가 있을 때만 true(중계로는 보내지 않는다). */
    glancePush?: boolean;
    /**
     * 0.3.5: 요청 항목 목록(`GET /api/projects/:id/requests/:requestId/items`, OwnerRequest.itemCounts·notDoneItems·textDiffs, Decision.textCheck)을 안다.
     * 없거나 false 면(옛 서버, 항목 표를 만들지 못한 서버) 새 앱은 그 줄과 목록을 그리지 않는다.
     */
    requestItems?: boolean;
    /** 0.5.0: 요청 하나의 과정(`GET /api/projects/:id/requests/:requestId/steps`)을 안다. 없으면(옛 서버) 새 앱은 카드를 눌렀을 때 예전처럼 요청판을 연다. */
    requestSteps?: boolean;
    /**
     * 0.3.5: `GET /api/sync` 에 머리글 `X-IAMCEO-Sync-Parts`(가진 칸의 지문)를 보내면 같은 칸을 빼고 답한다(SyncSnapshot.parts).
     * 없으면(옛 서버) 새 앱은 머리글을 보내지 않고 예전처럼 전체를 받는다.
     */
    syncParts?: boolean;
    /**
     * 0.4.0: 터미널의 지난 내용 보기 연결(`…/terminal/stream?mode=control&size=core&purpose=read`)을 받는다.
     * 없으면(옛 서버, 모르는 조회 이름은 400) 새 앱은 `purpose` 를 붙이지 않는다.
     */
    terminalReading?: boolean;
    /**
     * 0.4.0 의 새 기능. 없거나 false 면 새 앱은 그 줄·단추를 그리지 않는다. 서버는 그 기능이 실제로 될 때만 true 로 싣는다(server/http.ts).
     * interject 바로 말 전하기 · provisionalDecisions 추천안으로 먼저 진행 · buildQueue 빌드 줄 · changes 바뀐 파일 보기 · mergeCards 반영 카드 ·
     * checkpoints 되돌리기 · github GitHub 에 올리기 · programs 프로그램 켜 두기 · preview 미리 보기(문이 실제로 열렸을 때만) · leftovers 남은 프로그램 ·
     * ownerAddress 부르는 이름(Settings.ownerAddress, PUT /api/settings) · schedules 예약(/api/projects/:id/schedules·/api/schedules, Project.schedules, Message.scheduled) ·
     * hqSecretary 본사 비서(Project.hqSecretary) · briefing 아침 브리핑(ProjectFlow.briefing·briefingTime) · suggestions 먼저 제안하기(ProjectFlow.suggestions) ·
     * ownerMemory 대표에 대한 기억(/api/owner/memories, Settings.ownerMemory, Message.ownerMemory) ·
     * recall 비서가 지난 기록 찾기(Message.sources, GET …/rules/:rule·…/requests/:rid) · projectMemory 이 프로젝트에서 알아 둘 것(/api/projects/:id/notes) ·
     * siteLogin 대화창에서 사이트 로그인(Decision.siteLogin, /api/site-logins/:id. macOS 에서 IAMCEO_SITE_LOGIN=0 으로 끄지 않았을 때. 브라우저를 아직 받지 않았어도 true) ·
     * siteLoginView 그 가운데 화면 보며 로그인(…/view·frame·input·text) ·
     * webBrowserChoice(0.5.0) 웹 일에 쓸 브라우저 고르기(Settings.webBrowser, GET /api/site-browser, DELETE /api/site-browser/logins) ·
     * githubConnect(0.5.0) GitHub 계정 연결(Decision.githubConnect, /api/github/login).
     */
    interject?: boolean;
    provisionalDecisions?: boolean;
    buildQueue?: boolean;
    changes?: boolean;
    mergeCards?: boolean;
    checkpoints?: boolean;
    github?: boolean;
    programs?: boolean;
    preview?: boolean;
    leftovers?: boolean;
    ownerAddress?: boolean;
    schedules?: boolean;
    hqSecretary?: boolean;
    briefing?: boolean;
    suggestions?: boolean;
    ownerMemory?: boolean;
    recall?: boolean;
    projectMemory?: boolean;
    /** 0.4.0: 팀장마다 작업본을 나누는 것이 설정이 아니라 기본 동작이다(켜고 끄는 스위치를 보이지 않는다). */
    worktreesAlways?: boolean;
    /** 0.4.0: 모든 프로젝트가 비서와 일한다(끄는 길이 없다). 없으면(옛 서버) 새 앱은 비서를 켜고 끄는 예전 화면을 그린다. */
    secretaryAlways?: boolean;
    /** 0.5.0: 비서가 쓰는 AI 의 한도가 차면 다른 AI 로 답하고 풀리면 돌아온다. 없으면(옛 서버) 앱은 스위치와 표시를 그리지 않는다. */
    secretaryAutoSwitch?: boolean;
    /** 0.4.0: 알림에 보일 비서 글의 앞부분을 준다(`GET /api/messages/:id/preview`, shared/push.ts). 없으면(옛 서버) 새 앱은 그 설정에 까닭을 적고 켤 수 없게 한다. */
    noticePreview?: boolean;
    siteLogin?: boolean;
    siteLoginView?: boolean;
    webBrowserChoice?: boolean;
    githubConnect?: boolean;
    /** 큰 영상을 조각으로 나눠 올리기(/api/uploads/video, VideoUploadStatus, Attachment.scenes). 없으면(옛 서버, 404) 새 앱은 영상도 50MB 까지만 올린다. */
    videoUploads?: boolean;
    /** 0.5.1: 막힌 요청에 바로 열 카드(OwnerRequest.unblock)를 싣는다. 분명할 때만이라 참이어도 칸이 없을 수 있다. */
    requestUnblock?: boolean;
    /** 0.5.1: 대화의 글 하나를 골라 답장하기(SendMessageReq.replyToMessageId, Message.quote). 없으면(옛 서버) 새 앱은 '답장' 메뉴를 숨긴다: 옛 서버는 그 칸을 조용히 버린다. */
    messageReplies?: boolean;
    /**
     * 0.5.1: 시킨 일마다의 막힘·보류·단계(RequestTask.step·blocked·hold, OwnerRequest.hold·looseBlocks, OwnerRequestSummary.lines)를 싣는다.
     * 없으면(옛 서버) 새 앱은 '보류' 칸을 그리지 않고, 일의 '봤음'도 적지 않는다.
     */
    requestHolds?: boolean;
  };
}

/** expectedRevision은 서비스 인자이며 JSON body가 아닌 If-Match에서 읽는다. */
export interface RevisionPrecondition { expectedRevision: Revision }
export type SettingsWriteRequest = SettingsPatch;
export type MemberConfigWriteRequest = PatchMemberReq;
/**
 * outcome(0.2.7 묶음 4): done=true 일 때 닫는 결과. 없으면 done(했음). dropped(필요 없음)·delegated(팀장에게 맡김)는 note 가 까닭·부탁이 된다.
 * 출시 앱은 보내지 않는다.
 */
export interface TodoDoneRequest { done: boolean; note?: string; fileIds?: string[]; outcome?: "done" | "dropped" | "delegated" }
/** Decision.updatedAt 문자열이다. delivery recovery의 숫자 version과 혼용하지 않는다. */
export type AnswerRequestV2 = Omit<AnswerReq, "expectedVersion"> & { expectedVersion: string };
export interface SettingsWriteResult { settings: Settings; revision: Revision }
export interface MemberConfigWriteResult { member: Member; configRevision: Revision; sessionGeneration: SessionGeneration }
export interface TodoWriteResult { todo: Todo; revision: Revision }

export interface FreshSessionRequest {
  operationId: string;
  expectedSessionGeneration: SessionGeneration;
}
export interface FreshSessionResult { member: Member; sessionGeneration: SessionGeneration }

export type TerminalKey = "enter" | "up" | "down" | "esc" | "tab" | "ctrl+c" | "backspace";
/** claimId는 클라이언트가 생성해 응답 유실에도 재사용한다. lease는 terminal/세대에 결합한다. */
export type TerminalControlRequestV2 = {
  operationId: string;
  expectedSessionGeneration: SessionGeneration;
  claimId: string;
} & (
  /** purpose "read"(0.4.0, capabilities.terminalReading): 지난 내용을 보려는 조작권. 다른 기기가 입력을 시작하거나 승인 창에 답하면 서버가 거둔다. */
  | { action: "claim"; purpose?: "read"; inputSequence?: never; text?: never; key?: never }
  | { action: "release"; purpose?: never; inputSequence?: never; text?: never; key?: never }
  | { action: "input"; inputSequence: number; text: string; key?: never }
  | { action: "key"; inputSequence: number; key: TerminalKey; text?: never }
);
export interface TerminalControlResultV2 {
  memberId: string;
  action: TerminalControlRequestV2["action"];
  claimId: string;
  sessionGeneration: SessionGeneration;
  inputSequence?: number;
  leaseId?: string;
  /** 기존 terminal 응답과 같은 Unix epoch milliseconds. */
  expiresAt?: number;
}

export type OperationStatus = "pending" | "applied" | "refused" | "unknown";
/** 허용된 결과만 열거한다. 요청 body/인증 토큰/임의 JSON을 receipt로 돌려주지 않는다. */
export interface OperationResults {
  fresh_session: FreshSessionResult;
  terminal_control: TerminalControlResultV2;
  settings: SettingsWriteResult;
  member_config: MemberConfigWriteResult;
  todo_done: TodoWriteResult;
}
export type OperationKind = keyof OperationResults;
export type OperationReceipt<K extends OperationKind = OperationKind> = {
  [P in K]: {
    operationId: string;
    kind: P;
    projectId: string | null;
    memberId: string | null;
    createdAt: string;
    updatedAt: string;
  } & (
    | { status: "pending"; result?: never; code?: never; error?: never }
    | { status: "applied"; result: OperationResults[P]; code?: never; error?: never }
    /** reason: 넓은 code(TERMINAL_REFUSED 등) 아래의 좁은 사유 코드(shared/error-codes.ts). 옛 서버의 영수증에는 없다. */
    | { status: "refused" | "unknown"; result?: never; code: string; error: string; reason?: string }
  )
}[K];

/** 새 호출은 같은 본문이어도 다른 operationId다. stable ID의 재요청만 합친다. */
export interface AgentOperationContext { operationId: string }
export interface ManualInboxItem {
  deliveryId: string;
  text: string;
  ref: { type: "message" | "decision" | "todo"; id: string } | null;
}
/** ACK 전 같은 batch를 다시 조회한다. 반환만으로 delivered/소비 완료가 되지 않는다. */
export interface ManualInboxBatch {
  id: string;
  memberId: string;
  items: ManualInboxItem[];
  createdAt: string;
}
export interface ManualInboxAckRequest { batchId: string }
export interface ManualInboxAckResult { batchId: string; acknowledged: true }
