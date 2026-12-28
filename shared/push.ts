// APNs 전용 계약. Settings/Bootstrap/WsEvent 및 v1 응답을 확장하지 않는다.
import { CLI_INFO, type CliProvider } from "./types.ts";
export const PUSH_KINDS = ["decision", "approval_wait", "error", "report_complete", "todo_created", "report_blocked"] as const;
/** 자유 답변 ask도 decision 사건 하나이며 질문 메시지는 별도 사건을 만들지 않는다. */
export type PushKind = (typeof PUSH_KINDS)[number];
/**
 * 알림 사건의 종류. 기기 설정 칸(PushKind)에 더해, 설정 칸이 없는 것: test(연결 확인)와
 * tailnet_off(0.2.7 D4-3: 서버 Mac 의 Tailscale 이 꺼져 iPhone 에서 연결할 수 없다. '실행 문제(error)' 설정을 따른다).
 * cli_update(0.2.11: 서버 Mac 의 AI 도구에 새 판이 나왔다. 판마다 한 번. 종류별 설정 칸 없이 기기의 알림 켜기만 따른다).
 * secretary_reply(0.3.4: 비서 모드에서 비서가 대표 대화에 쓴 글. 글마다 한 번. 완료·막힘 글은 그 종류로 간다. 설정 칸 없이 기기의 알림 켜기만 따른다).
 * 출시 앱은 모르는 종류의 알림을 눌러도 화면을 옮기지 않을 뿐 배너는 그대로 보인다(문구는 서버·중계가 만든다).
 */
export type PushEventKind = PushKind | "test" | "tailnet_off" | "cli_update" | "secretary_reply";
/** 이 종류의 알림을 보낼지 정하는 기기 설정 칸. test·cli_update·secretary_reply 는 늘 보낸다(null). */
export function pushPreferenceOf(kind: PushEventKind): PushKind | null {
  return kind === "test" || kind === "cli_update" || kind === "secretary_reply" ? null : kind === "tailnet_off" ? "error" : kind;
}
/**
 * 0.4.0: 도구 승인 알림이 무엇에 대한 것인지의 큰 갈래. 알림에는 이 갈래의 고정 문구만 싣는다(명령·파일 이름·주소·프로젝트 이름은 싣지 않는다).
 * delete 에는 되돌리기 어려운 일(변경 버리기 등)도 든다.
 */
export const PUSH_APPROVALS = ["delete", "run", "push", "publish", "send", "system", "install", "git", "edit", "get", "read"] as const;
export type PushApproval = (typeof PUSH_APPROVALS)[number];
/**
 * 0.5.0: 비서의 AI 가 바뀐 것을 알리는 글(secretary_reply)이 무엇에 대한 것인지. 알림에는 AI 이름이 든 고정 문구만 싣는다(프로젝트 이름, 글, 풀리는 때는 싣지 않는다).
 * switched 다른 AI 로 답하기 시작, returned 원래 AI 로 돌아옴, ask 바꿀지 물음, stuck 풀릴 때까지 답하지 못함.
 */
export const PUSH_SECRETARY_AI_EVENTS = ["switched", "returned", "ask", "stuck"] as const;
export interface PushSecretaryAi { event: (typeof PUSH_SECRETARY_AI_EVENTS)[number]; from: CliProvider; to: CliProvider | null }
/** 아는 값만 골라 다시 만든다. 하나라도 모르면 null 이고, 부르는 쪽은 예전 문구로 보낸다. */
export function pushSecretaryAi(value: unknown): PushSecretaryAi | null {
  const { event, from, to = null } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const cli = (name: unknown): name is CliProvider => typeof name === "string" && Object.hasOwn(CLI_INFO, name);
  if (!(PUSH_SECRETARY_AI_EVENTS as readonly unknown[]).includes(event) || !cli(from) || to !== null && !cli(to) || event === "switched" && !to) return null;
  return { event: event as PushSecretaryAi["event"], from, to: to as CliProvider | null };
}
export type PushPreferences = Record<PushKind, boolean>;
/** 종류 기본값과 전체 opt-in은 별개다. 새 기기의 enabled는 false다. */
export const DEFAULT_PUSH_PREFERENCES: Readonly<PushPreferences> = Object.freeze({
  decision: true,
  approval_wait: true,
  error: true,
  report_complete: true,
  todo_created: true,
  report_blocked: true,
});
export const DEFAULT_PUSH_BUNDLE_ID = "com.yehsung.iamceo";
export const PUSH_REPORT_GROUP_WINDOW_MS = 120_000;
/**
 * 0.3.4 비서 모드: 새 결재 알림을 미루는 시간. 그 안에 비서가 그 결재를 전하면 비서 글 알림 하나만 간다(같은 일로 두 번 울리지 않게).
 * 비서가 못 전하면 이 시간 뒤에 결재 알림이 그대로 간다. 실제 기록에서 비서는 보통 8~13초, 자리를 비운 동안 모아도 1분 남짓에 전했다.
 */
export const PUSH_SECRETARY_DECISION_DELAY_MS = 120_000;

/**
 * 0.3.4: '승인 대기' 알림을 미루는 시간. 막힌 창은 훅이 곧바로, 또는 서버가 5초 뒤 화면을 읽어 결재 카드로 올린다. 카드가 열리면 결재 알림 하나만 가고
 * 이 알림은 거둔다(PushStore.isEventCurrent). 카드가 열리지 않으면 이 시간 뒤에 그대로 간다.
 */
export const PUSH_APPROVAL_CARD_DELAY_MS = 8_000;

export type PushEnvironment = "sandbox" | "production";
export type PushAuthorization = "authorized" | "provisional" | "ephemeral" | "denied" | "notDetermined";
export type PushDeviceState = "active" | "revoked" | "invalid" | "expired";
/** 응답 DTO에는 deviceToken/registrationGeneration/키 설정을 노출하지 않는다. */
export interface PushDevice {
  id: string;
  label: string;
  platform: "ios";
  bundleId: string;
  environment: PushEnvironment;
  enabled: boolean;
  authorization: PushAuthorization;
  preferences: PushPreferences;
  state: PushDeviceState;
  revision: number;
  registeredAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** APNs 접수이며 기기 수신/읽음의 증거가 아니다. */
  lastAcceptedAt: string | null;
  lastFailure: "token_invalid" | "provider_error" | "temporary_error" | null;
}
export interface RegisterPushDeviceRequest {
  expectedRevision: number | null;
  platform: "ios";
  bundleId: string;
  environment: PushEnvironment;
  deviceToken: string;
  authorization: PushAuthorization;
  label?: string;
}
export interface PatchPushDeviceRequest {
  expectedRevision: number;
  enabled?: boolean;
  preferences?: Partial<PushPreferences>;
  label?: string;
  authorization?: PushAuthorization;
}
export interface PushDeviceList { devices: PushDevice[] }
export interface PushProviderStatus {
  environment: PushEnvironment;
  bundleId: string;
  state: "ready" | "unconfigured" | "configuration_error" | "temporarily_unavailable";
  lastError: "key_unreadable" | "invalid_key" | "auth_failed" | "network_error" | null;
  /** 선택(옛 서버엔 없음): 이 Mac 의 키로 직접 보내는지(key), 개발자의 알림 중계로 보내는지(relay). 설정이 없으면 싣지 않는다. */
  via?: "key" | "relay";
}
export interface PushStatus { serverId: string; supported: boolean; providers: PushProviderStatus[] }
export type PushTarget =
  | { screen: "home"; projectId: string }
  | { screen: "inbox"; projectId: string; decisionId: string }
  | { screen: "team"; projectId: string; memberId: string }
  | { screen: "chat"; projectId: string; memberId: string | null; messageId: string; groupId?: string };
/** cli_update(0.2.11)의 target 은 첫 화면에 CLI 와 판을 더한 세 열쇠다(알림 글을 그 값으로 만든다). 출시 앱은 이 종류를 모른다. */
export type PushEventTarget = PushTarget | { screen: "home" } | { screen: "home"; cli: CliProvider; version: string };
export interface PushReportGroupReference {
  id: string;
  projectId: string;
  memberId: string;
  openedAt: string;
  closesAt: string;
  lastMessageId: string;
  /** 완료 보고의 원본 message ID 목록, 작성 순서 유지. */
  reportIds: string[];
}
/** 서버 영속 DTO. 첫 보고의 수신 기기 집합을 고정하고 늦은 등록 기기에 소급하지 않는다. */
export interface PushReportGroup extends PushReportGroupReference {
  state: "open" | "closed" | "cancelled";
  recipients: { deviceId: string; registrationGeneration: number; cancelledAt: string | null }[];
  eventId: string | null;
  closedAt: string | null;
}
export interface PushEventTargetResult {
  serverId: string;
  eventId: string;
  target: PushEventTarget;
  reportGroup?: PushReportGroupReference;
}
export interface PushTestRequest { requestId: string }
export interface PushTestResult { notificationId: string; state: "queued" }
export interface PushPayload {
  /** mutable-content(0.3.4): 프로젝트가 있는 알림에만. iPhone 앱의 알림 확장이 기기에 남겨 둔 이름으로 제목을 바꾼다. */
  aps: { alert: { title: "IAMCEO"; body: string }; /** 없으면(0.5.0 돌아왔다는 알림) 소리 없이 알림 센터에만 남긴다. */ sound?: "default"; "interruption-level"?: "passive"; "thread-id": string; "mutable-content"?: 1 };
  iamceo: { v: 1; serverId: string; eventId: string; kind: PushEventKind; target: PushEventTarget };
}
export type PushDeliveryState = "queued" | "sending" | "retry" | "accepted" | "cancelled" | "invalid" | "expired" | "failed" | "unknown";
/** 0.4.0: `GET /api/messages/:id/preview`(앱의 접속 자격)와 `GET /api/push/preview/:eventId`(그 기기의 좁은 열쇠, 보일 것이 없으면 204)의 답. */
export interface MessagePreview { text: string | null }
