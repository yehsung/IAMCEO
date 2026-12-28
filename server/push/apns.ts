import { sign } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { connect, constants } from "node:http2";
import type { ClientHttp2Session, ClientHttp2Stream, IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http2";
import type { PushApproval, PushEnvironment, PushEventKind, PushProviderStatus, PushSecretaryAi } from "../../shared/push.ts";
import type { PushEventTarget, PushKind, PushPayload } from "./contracts.ts";
import type { APNsConfig, APNsCredential } from "./config.ts";
import { particleRoKo, type TextLang } from "../../shared/server-text.ts";
import { CLI_INFO, type CliProvider } from "../../shared/types.ts";

export const APNS_ORIGINS = Object.freeze({ sandbox: "https://api.sandbox.push.apple.com:443", production: "https://api.push.apple.com:443" });
export const APNS_TTL_MS = Object.freeze({ decision: 3_600_000, approval_wait: 900_000, error: 900_000, report_complete: 3_600_000, todo_created: 3_600_000, report_blocked: 900_000, test: 300_000, tailnet_off: 900_000, cli_update: 6 * 3_600_000, secretary_reply: 3_600_000 });

export interface APNsNotification {
  environment: PushEnvironment;
  deviceToken: string;
  deliveryId: string;
  eventId: string;
  serverId: string;
  kind: PushEventKind;
  target: PushEventTarget;
  occurredAt: string;
  expiresAt: string;
  reportSummary?: boolean;
  /** 0.2.6 Y: 알림 문구의 언어(그 iPhone 의 등록 언어). 없으면 한국어(예전 문구). 중계에는 본문의 lang 으로 간다. */
  lang?: TextLang;
  /** 0.4.0: 결재(decision)가 도구 승인이면 그 일의 갈래. 없으면 예전 문구("새 결재가 도착했습니다."). */
  approval?: PushApproval;
  /** 0.5.0: 비서 글(secretary_reply)이 비서의 AI 가 바뀐 것을 알리는 글이면 그 내용. 없으면 예전 문구("비서 아잉이가 메시지를 보냈어요."). */
  secretaryAi?: PushSecretaryAi;
}
export type APNsTransportResult =
  | { type: "response"; status: number; headers: IncomingHttpHeaders; body: string }
  | { type: "not_sent" | "unknown"; reason: "network_error" | "timeout" | "goaway" | "shutdown" | "invalid_response" };
export interface APNsTransportRequest {
  credential: APNsCredential;
  headers: OutgoingHttpHeaders;
  body: string;
  timeoutMs: number;
}
/** Injection is the only test origin override. Production config cannot set hosts/TLS. */
export interface APNsTransport {
  send(request: APNsTransportRequest): Promise<APNsTransportResult>;
  close(): void;
}
export type APNsResult = {
  state: "accepted" | "invalid" | "retry" | "failed" | "unknown" | "expired" | "unavailable";
  reason: string;
  status?: number;
  invalidatedAt?: number;
  retryAt?: number;
};

class ProviderError extends Error {
  constructor(readonly code: "clock_rollback" | "invalid_key") { super(code); }
}

/** Signing is synchronous, so concurrent callers share the same refresh atomically. */
export class APNsTokenCache {
  #token: string | undefined;
  #issuedAt = 0;
  #lastNow = 0;
  constructor(private readonly credential: APNsCredential, private readonly now: () => number = Date.now) {}
  get(): string {
    const now = this.time();
    if (!this.#token || now - this.#issuedAt >= 50 * 60_000) this.generate(now);
    return this.#token!;
  }
  /** Only a definite rejection of the current token can request an early refresh. */
  refreshExpired(rejectedToken: string): boolean {
    const now = this.time();
    if (this.#token !== rejectedToken) return true;
    if (now - this.#issuedAt < 20 * 60_000) return false;
    this.generate(now);
    return true;
  }
  nextRefreshAt(): number { return this.#issuedAt + 20 * 60_000; }
  private time(): number {
    const now = this.now();
    if (!Number.isFinite(now) || now < 0 || now < this.#lastNow - 60_000 || (this.#token && Math.floor(now / 1000) < Math.floor(this.#issuedAt / 1000))) throw new ProviderError("clock_rollback");
    this.#lastNow = Math.max(this.#lastNow, now);
    return now;
  }
  private generate(now: number): void {
    try {
      const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: this.credential.keyId })).toString("base64url");
      const claims = Buffer.from(JSON.stringify({ iss: this.credential.teamId, iat: Math.floor(now / 1000) })).toString("base64url");
      const input = `${header}.${claims}`;
      const signature = sign("sha256", Buffer.from(input), { key: this.credential.key, dsaEncoding: "ieee-p1363" });
      if (signature.length !== 64) throw new Error();
      this.#token = `${input}.${signature.toString("base64url")}`;
      this.#issuedAt = now;
    } catch { throw new ProviderError("invalid_key"); }
  }
}

function uuid(value: string): boolean { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value); }
function id(value: string): boolean { return /^[A-Za-z0-9_-]{1,200}$/.test(value); }

/**
 * 종류별 고정 문구(제목은 늘 IAMCEO). 0.2.6 Y: 영어를 더했다. 한국어는 예전 문구와 글자까지 같다.
 * 중계(relay/functions)도 이 표로 만든다: Mac 이 직접 보낼 때와 중계가 만들 때 같은 언어면 바이트까지 같다.
 * 내용(이름·제목·본문)은 싣지 않는다. 앱이 서버에서 읽어 보여 준다.
 */
/** 0.4.0: 도구 승인 알림의 문구. 무엇에 대한 승인인지 갈래만 말한다. */
export const APPROVAL_BODIES: Record<TextLang, Record<PushApproval, string>> = {
  ko: { delete: "승인 요청: 지우거나 되돌리기 어려운 작업입니다.", run: "승인 요청: 명령을 실행하는 작업입니다.", push: "승인 요청: 원격 저장소에 올리는 작업입니다.",
    publish: "승인 요청: 외부에 배포하거나 반영하는 작업입니다.", send: "승인 요청: 외부로 데이터를 보내거나 접속하는 작업입니다.", system: "승인 요청: 이 컴퓨터의 설정이나 프로그램을 바꾸는 작업입니다.",
    install: "승인 요청: 패키지를 설치하는 작업입니다.", git: "승인 요청: Git 저장소를 바꾸는 작업입니다.", edit: "승인 요청: 파일을 만들거나 고치는 작업입니다.",
    get: "승인 요청: 인터넷에서 내용을 가져오는 작업입니다.", read: "승인 요청: 내용을 읽는 작업입니다." },
  en: { delete: "Approval needed: this deletes something or is hard to undo.", run: "Approval needed: run a command.", push: "Approval needed: push to the remote repository.",
    publish: "Approval needed: deploy or change something online.", send: "Approval needed: send data out or connect to another computer.", system: "Approval needed: change settings or programs on this computer.",
    install: "Approval needed: install packages.", git: "Approval needed: change a Git repository.", edit: "Approval needed: create or edit files.",
    get: "Approval needed: fetch something from the internet.", read: "Approval needed: read something." },
};
/** 0.5.0: 비서의 AI 가 바뀌었다는 알림의 문구. AI 이름만 넣는다. */
export const SECRETARY_AI_BODIES: Record<TextLang, Record<PushSecretaryAi["event"], (from: string, to: string) => string>> = {
  ko: { switched: (from, to) => `${from} 사용 한도가 차서 비서가 ${to}${particleRoKo(to)} 답하고 있어요.`, returned: from => `비서가 다시 ${from}${particleRoKo(from)} 답하고 있어요.`,
    ask: from => `${from} 사용 한도가 찼어요. 비서가 다른 AI로 답할지 골라 주세요.`, stuck: () => "사용 한도가 차서 지금은 비서가 답하지 못해요." },
  en: { switched: (from, to) => `${from} reached its usage limit, so your assistant is answering with ${to}.`, returned: from => `Your assistant is answering with ${from} again.`,
    ask: from => `${from} reached its usage limit. Choose whether your assistant should use another AI.`, stuck: () => "Your assistant can't answer for now because of a usage limit." },
};
export const PUSH_BODIES: Record<TextLang, Record<PushEventKind | "report_more", string>> = {
  ko: { decision: "새 결재가 도착했습니다.", approval_wait: "진행을 위해 직접 확인이 필요합니다.", error: "실행 문제를 확인해 주세요.",
    report_complete: "완료 보고가 도착했습니다.", todo_created: "대표 할 일이 생겼습니다.", report_blocked: "막힘 보고를 확인해 주세요.",
    test: "iPhone 알림 연결을 확인합니다.", report_more: "추가 완료 보고가 도착했습니다.",
    // 0.2.7(D4-3)
    tailnet_off: "서버 Mac의 Tailscale이 꺼져 있어 iPhone에서 연결할 수 없습니다. Mac에서 Tailscale을 켜 주세요.",
    // 0.2.11: 실제 글은 CLI_UPDATE_BODIES(이름·판). 이 줄은 그 틀을 못 쓸 때만의 대신 글이다(target 검사가 통과하면 쓰이지 않는다).
    cli_update: "AI 도구 새 판이 나왔습니다.",
    // 0.3.4
    secretary_reply: "비서 아잉이가 메시지를 보냈어요." },
  en: { decision: "A new decision is waiting for you.", approval_wait: "Your confirmation is needed to continue.", error: "There's a problem with a run. Please check it.",
    report_complete: "A completion report arrived.", todo_created: "There is a new to-do for you.", report_blocked: "A report says work is blocked. Please check it.",
    test: "Checking iPhone notifications.", report_more: "More completion reports arrived.",
    tailnet_off: "Tailscale is off on your server Mac, so this iPhone can't connect. Turn on Tailscale on the Mac.",
    cli_update: "A new version of an AI tool is available.",
    secretary_reply: "Your assistant Aing sent you a message." },
};
/** 0.2.11 cli_update: CLI 이름과 판만 넣는다(target 의 cli·version 은 아래에서 검사한 값이다). */
export const CLI_UPDATE_BODIES: Record<TextLang, (name: string, version: string) => string> = {
  ko: (name, version) => `${name} ${version} 업데이트가 있습니다.`,
  en: (name, version) => `${name} ${version} is available.`,
};
const CLI_UPDATE_NAMES: Record<CliProvider, string> = { claude: CLI_INFO.claude.name, codex: CLI_INFO.codex.name, gemini: CLI_INFO.gemini.name };
const CLI_UPDATE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
/** 알림 글에 그대로 적는 판: 숫자와 흔한 시험판 이름뿐이다. 다른 낱말이 든 판은 알리되 글에 적지 않는다(중계는 누가 보낸 판인지 모른다). */
const CLI_UPDATE_SHOWN = /^\d{1,6}\.\d{1,6}\.\d{1,8}(?:-(?:(?:alpha|beta|rc|preview|nightly|canary|dev)(?:[.-]?\d{1,10})?|\d{1,10})(?:\.\d{1,10}){0,3})?$/;

/** Reconstruct allowlisted fields; extra properties from persisted objects never escape. */
export function buildAPNsPayload(notification: APNsNotification): PushPayload {
  if (!uuid(notification.serverId) || !uuid(notification.eventId)) throw new Error("invalid_payload");
  let target: PushEventTarget;
  const hint = notification.target;
  switch (notification.kind) {
    case "decision":
      if (hint.screen !== "inbox" || !id(hint.projectId) || !id(hint.decisionId)) throw new Error("invalid_payload");
      target = { screen: "inbox", projectId: hint.projectId, decisionId: hint.decisionId };
      break;
    case "approval_wait": case "error":
      if (hint.screen !== "team" || !id(hint.projectId) || !id(hint.memberId)) throw new Error("invalid_payload");
      target = { screen: "team", projectId: hint.projectId, memberId: hint.memberId };
      break;
    case "report_complete": case "report_blocked": case "secretary_reply":
      if (hint.screen !== "chat" || !id(hint.projectId) || !id(hint.messageId) ||
          (hint.memberId !== null && !id(hint.memberId)) || (hint.groupId !== undefined && !uuid(hint.groupId))) throw new Error("invalid_payload");
      target = { screen: "chat", projectId: hint.projectId, memberId: hint.memberId, messageId: hint.messageId,
        ...(hint.groupId === undefined ? {} : { groupId: hint.groupId }) };
      break;
    case "todo_created":
      if (hint.screen !== "home" || !("projectId" in hint) || !id(hint.projectId)) throw new Error("invalid_payload");
      target = { screen: "home", projectId: hint.projectId };
      break;
    case "test": case "tailnet_off":
      if (hint.screen !== "home") throw new Error("invalid_payload");
      target = { screen: "home" };
      break;
    case "cli_update": {
      // 0.2.11: 정확히 {screen:"home", cli, version}. 판 같지 않은 글자(글 꾸밈·긴 값)는 알림 글에 넣지 않는다.
      const raw = hint as Record<string, unknown>;
      const keys = Object.keys(raw).sort().join(",");
      if (hint.screen !== "home" || keys !== "cli,screen,version" || typeof raw.cli !== "string" || !Object.hasOwn(CLI_UPDATE_NAMES, raw.cli)
          || typeof raw.version !== "string" || raw.version.length > 40 || !CLI_UPDATE_VERSION.test(raw.version)) throw new Error("invalid_payload");
      target = { screen: "home", cli: raw.cli as CliProvider, version: raw.version };
      break;
    }
    default: throw new Error("invalid_payload");
  }
  const lang = notification.lang === "en" ? "en" : "ko";
  const bodies = PUSH_BODIES[lang];
  const ai = notification.kind === "secretary_reply" ? notification.secretaryAi : undefined;
  const body = ai ? SECRETARY_AI_BODIES[lang][ai.event](CLI_INFO[ai.from].short, ai.to ? CLI_INFO[ai.to].short : "")
    : notification.kind === "report_complete" && notification.reportSummary ? bodies.report_more
    : notification.kind === "cli_update" && "cli" in target && CLI_UPDATE_SHOWN.test(target.version) ? CLI_UPDATE_BODIES[lang](CLI_UPDATE_NAMES[target.cli], target.version)
    : notification.kind === "decision" && notification.approval && Object.hasOwn(APPROVAL_BODIES[lang], notification.approval) ? APPROVAL_BODIES[lang][notification.approval] : bodies[notification.kind];
  // 0.3.4: 프로젝트가 있는 알림은 iPhone 앱의 알림 확장이 기기에 남겨 둔 프로젝트 이름으로 제목을 바꿔 보인다. 이름은 싣지 않는다.
  // 중계는 Mac 의 페이로드를 받지 않고 이 함수로 스스로 만든다: 옛 중계는 이 칸 없이 보내고(제목은 IAMCEO 그대로) 다시 배포하면 싣는다.
  return { aps: { alert: { title: "IAMCEO", body },
    // 0.5.0: 돌아왔다는 알림은 할 일이 없고 새벽에 올 수 있다. 소리와 화면 켜짐 없이 알림 센터에만 남긴다.
    ...(ai?.event === "returned" ? { "interruption-level": "passive" as const } : { sound: "default" as const }), "thread-id": `iamceo:${notification.serverId}`, ...("projectId" in target ? { "mutable-content": 1 as const } : {}) },
    iamceo: { v: 1, serverId: notification.serverId, eventId: notification.eventId, kind: notification.kind, target } };
}

/** Shared serialization guard, including the UTF-8 (not JS string length) limit. */
export function serializeAPNsPayload(payload: PushPayload): string {
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body, "utf8") > 4096) throw new Error("payload_too_large");
  return body;
}

type Connector = (origin: string, options: { servername: string; rejectUnauthorized: true; ALPNProtocols: string[] }) => ClientHttp2Session;
type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
export type LookupFunction = (hostname: string, options: { all?: boolean; family?: number }, callback: LookupCallback) => void;

/** 0.2.7(D4-10): 주소 묶음마다 차례로 시도할 주소 수(IPv4·IPv6 각각). */
export const APNS_ADDRESSES_PER_FAMILY = 3;

/**
 * 0.2.7(D4-10): api.push.apple.com 은 주소를 열 개 넘게 돌려준다. 런타임의 연결(autoSelectFamily, 주소를 차례로 시도)은 시도마다 같은 소켓에
 * 'end' 듣개를 하나씩 더해, 연결이 안 되는 동안(인터넷 끊김) 열한 번째 시도에서 MaxListenersExceededWarning 과 소켓 객체 덤프(약 190줄)를
 * 서버 오류 로그에 남겼다. 실험(Bun 1.3.14): 주소 12개 → 경고, 6개 → 없음. 그래서 IPv4·IPv6 를 섞은 차례를 지키며 각 묶음의 앞 몇 개만 시도한다.
 * 한 번에 다 막혀도 연결은 실패로 끝나고 지금처럼 backoff 뒤 다시 시도한다(그때 DNS 가 다른 주소를 앞에 둘 수 있다).
 */
export function boundedLookup(resolve: LookupFunction = dnsLookup as unknown as LookupFunction, perFamily = APNS_ADDRESSES_PER_FAMILY): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, options, (error, address, family) => {
      if (error || !Array.isArray(address)) { callback(error, address, family); return; }
      const seen = new Map<number, number>();
      callback(null, address.filter(entry => {
        const count = seen.get(entry.family) ?? 0;
        seen.set(entry.family, count + 1);
        return count < perFamily;
      }));
    });
  };
}

/** 운영 연결: 위의 주소 수 제한을 단다. 시험은 resolve 를 갈아 끼워 연결을 실제로 해 본다. */
export function apnsConnector(resolve?: LookupFunction): Connector {
  const lookup = boundedLookup(resolve);
  return (origin, options) => connect(origin, { ...options, lookup } as Parameters<typeof connect>[1]);
}
interface Connection { session: ClientHttp2Session; draining: boolean; ready: Promise<boolean>; failed: boolean; usedAt: number; retire: () => void }
export interface HTTP2APNsTransportOptions {
  /** A session idle at least this long is PINGed before it carries a request. */
  idleProbeMs?: number;
  probeTimeoutMs?: number;
}

export class HTTP2APNsTransport implements APNsTransport {
  #connections = new Map<string, Connection>();
  #sessions = new Set<ClientHttp2Session>();
  #failures = new Map<string, { count: number; until: number }>();
  #closed = false;
  private readonly idleProbeMs: number;
  private readonly probeTimeoutMs: number;
  constructor(private readonly connector: Connector = apnsConnector(), private readonly now: () => number = Date.now,
    options: HTTP2APNsTransportOptions = {}) {
    this.idleProbeMs = Math.max(0, options.idleProbeMs ?? 30_000);
    this.probeTimeoutMs = Math.max(1, options.probeTimeoutMs ?? 3_000);
  }
  /** An idle session can be silently dead (NAT expiry, sleep). PING proves it before any HEADERS are written. */
  private alive(session: ClientHttp2Session, timeoutMs: number): Promise<boolean> {
    if (typeof session.ping !== "function") return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => { if (settled) return; settled = true; clearTimeout(timer); resolve(ok); };
      const timer = setTimeout(() => done(false), Math.max(1, timeoutMs));
      try { if (session.ping((error) => done(!error)) === false) done(false); } catch { done(false); }
    });
  }
  private backoff(key: string): void {
    const count = Math.min(7, (this.#failures.get(key)?.count ?? 0) + 1);
    this.#failures.set(key, { count, until: this.now() + Math.min(60_000, 1000 * 2 ** (count - 1)) });
  }
  async send(request: APNsTransportRequest): Promise<APNsTransportResult> {
    if (this.#closed) return { type: "not_sent", reason: "shutdown" };
    const deadline = Date.now() + request.timeoutMs;
    let connection = this.#connections.get(request.credential.cacheKey);
    if (connection && !connection.draining && !connection.session.closed && !connection.session.destroyed &&
        !connection.session.connecting && this.now() - connection.usedAt >= this.idleProbeMs) {
      // Nothing has been submitted yet, so a dead session costs a reconnect, never an unknown delivery.
      const idle = connection;
      if (await this.alive(idle.session, Math.min(this.probeTimeoutMs, deadline - Date.now()))) idle.usedAt = this.now();
      else { idle.retire(); idle.session.destroy(); }
      if (this.#closed) return { type: "not_sent", reason: "shutdown" };
      connection = this.#connections.get(request.credential.cacheKey);
    }
    if (!connection || connection.draining || connection.session.closed || connection.session.destroyed) {
      if ((this.#failures.get(request.credential.cacheKey)?.until ?? 0) > this.now()) return { type: "not_sent", reason: "network_error" };
      try {
        const origin = APNS_ORIGINS[request.credential.environment];
        const session = this.connector(origin, { servername: new URL(origin).hostname, rejectUnauthorized: true, ALPNProtocols: ["h2"] });
        const retire = () => {
          entry.draining = true;
          if (this.#connections.get(request.credential.cacheKey) === entry) this.#connections.delete(request.credential.cacheKey);
        };
        const entry: Connection = { session, draining: false, ready: Promise.resolve(false), failed: false, usedAt: this.now(), retire };
        connection = entry;
        this.#sessions.add(session);
        const failed = () => {
          if (!entry.failed && !this.#closed) { entry.failed = true; this.backoff(request.credential.cacheKey); }
          retire(); session.destroy();
        };
        session.on("error", failed); // Retire AND close failed TLS attempts before reconnecting.
        session.on("close", () => { retire(); this.#sessions.delete(session); });
        // Finish in-flight GOAWAY listeners before closing the retired session.
        session.on("goaway", () => { retire(); queueMicrotask(() => { if (!session.closed && !session.destroyed) session.close(); }); });
        this.#connections.set(request.credential.cacheKey, connection);
        // One handshake promise/listener set per session, shared by concurrent sends.
        entry.ready = new Promise<boolean>((resolve) => {
          if (!session.connecting) { resolve(!session.destroyed && session.alpnProtocol === "h2"); return; }
          let settled = false;
          const done = (ok: boolean) => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            session.off("connect", connected); session.off("error", closed); session.off("close", closed);
            resolve(ok);
            if (!ok) failed();
          };
          const connected = () => done(session.alpnProtocol === "h2");
          const closed = () => done(false);
          const timer = setTimeout(() => done(false), Math.max(1, request.timeoutMs));
          session.once("connect", connected); session.once("error", closed); session.once("close", closed);
        }).then(ready => { if (ready) this.#failures.delete(request.credential.cacheKey); return ready; });
      } catch { this.backoff(request.credential.cacheKey); return { type: "not_sent", reason: "network_error" }; }
    }
    const current = connection;
    const { session } = current;
    let failure: "network_error" | "timeout" = "network_error";
    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { failure = "timeout"; resolve(false); }, Math.max(1, deadline - Date.now()));
      void current.ready.then(ok => { clearTimeout(timer); resolve(ok); });
    });
    if (!ready || current.draining || this.#closed || Date.now() >= deadline) {
      session.destroy();
      return { type: "not_sent", reason: this.#closed ? "shutdown" : Date.now() >= deadline ? "timeout" : failure };
    }
    return new Promise<APNsTransportResult>((resolve) => {
      let stream: ClientHttp2Stream | undefined;
      let settled = false;
      let headers: IncomingHttpHeaders | undefined;
      const chunks: Buffer[] = [];
      let bytes = 0;
      const finish = (result: APNsTransportResult) => {
        if (settled) return;
        settled = true; clearTimeout(timer); session.off("goaway", goaway); session.off("close", closed); session.off("error", closed);
        resolve(result);
        if (result.type !== "response" && stream && !stream.closed) stream.close(constants.NGHTTP2_CANCEL);
        current.usedAt = this.now();
        // A session that swallowed a request is not reused: the next send must open a fresh connection.
        if (result.type !== "response" && result.reason === "timeout") { current.retire(); if (!session.destroyed) session.destroy(); }
      };
      const closed = () => finish({ type: !stream || stream.rstCode === constants.NGHTTP2_REFUSED_STREAM ? "not_sent" : "unknown", reason: "network_error" });
      // Bun 1.3.14 exposes the local maximum ID instead of the peer's ID.
      // With our single stream that cannot prove nonprocessing: keep unknown.
      const goaway = (_code: number, lastStreamID: number) => finish({
        type: stream?.id !== undefined && stream.id > lastStreamID ? "not_sent" : "unknown", reason: "goaway",
      });
      const timer = setTimeout(() => finish({ type: stream ? "unknown" : "not_sent", reason: "timeout" }), Math.max(1, deadline - Date.now()));
      session.on("goaway", goaway); session.on("close", closed); session.on("error", closed);
      try {
        // request() itself can submit HEADERS. From here on, absence of a response is unknown.
        stream = session.request(request.headers);
        stream.on("response", (value) => { headers = value; });
        stream.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 8192) { finish({ type: "unknown", reason: "invalid_response" }); return; }
          chunks.push(Buffer.from(chunk));
        });
        stream.on("error", () => finish({ type: stream?.rstCode === constants.NGHTTP2_REFUSED_STREAM ? "not_sent" : "unknown", reason: "network_error" }));
        stream.on("close", () => { if (!settled) closed(); });
        stream.on("end", () => {
          // Bun can emit end before delivering a REFUSED_STREAM reset. Wait for
          // close/error to observe that proof rather than classifying it early.
          if (!headers) return;
          if (!Number.isInteger(headers[":status"])) { finish({ type: "unknown", reason: "invalid_response" }); return; }
          finish({ type: "response", status: Number(headers[":status"]), headers, body: Buffer.concat(chunks).toString("utf8") });
        });
        stream.end(request.body);
      } catch { finish({ type: stream ? "unknown" : "not_sent", reason: "network_error" }); }
    });
  }
  close(): void {
    this.#closed = true;
    for (const session of this.#sessions) session.destroy();
    this.#sessions.clear();
    this.#connections.clear();
    this.#failures.clear();
  }
}

function retryAfter(headers: IncomingHttpHeaders, now: number): number | undefined {
  const value = headers["retry-after"];
  if (typeof value !== "string") return;
  if (/^\d+$/.test(value)) {
    const at = now + Number(value) * 1000;
    return Number.isSafeInteger(at) ? at : undefined;
  }
  // Do not let permissive Date.parse turn a malformed number into a date.
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(now, at) : undefined;
}

/** Safe, allowlisted classification; response text and opaque reasons are discarded. */
export function classifyAPNsResponse(response: Extract<APNsTransportResult, { type: "response" }>, now = Date.now()): APNsResult {
  const status = response.status;
  if (status === 200) return { state: "accepted", reason: "accepted", status };
  let reason: unknown;
  let timestamp: unknown;
  try {
    const body: unknown = JSON.parse(response.body);
    if (body && typeof body === "object") { reason = (body as Record<string, unknown>).reason; timestamp = (body as Record<string, unknown>).timestamp; }
  } catch { /* Status is still a definite APNs rejection. */ }
  if ((status === 410 && (reason === "Unregistered" || reason === "ExpiredToken")) ||
      (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"))) {
    return { state: "invalid", reason, status,
      ...(typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp >= 0 ? { invalidatedAt: timestamp } : {}) };
  }
  if (reason === "TooManyProviderTokenUpdates") return { state: "unavailable", reason, status, retryAt: retryAfter(response.headers, now) };
  if (status === 403) return { state: "unavailable", reason: reason === "ExpiredProviderToken" ? reason : "auth_failed", status };
  if (status === 429 || status === 500 || status === 503) return { state: "retry", reason: status === 429 ? "TooManyRequests" : "server_error", status, retryAt: retryAfter(response.headers, now) };
  if (status >= 400 && status < 500) return { state: "failed", reason: status === 413 ? "PayloadTooLarge" : "permanent_rejection", status };
  return { state: "unknown", reason: "invalid_response", status };
}

export class APNsClient {
  #tokens = new Map<string, APNsTokenCache>();
  #tails = new Map<PushEnvironment, Promise<unknown>>();
  #suspended = new Map<PushEnvironment, APNsResult>();
  #networkErrors = new Map<PushEnvironment, number>();
  #closed = false;
  private readonly transport: APNsTransport;
  private readonly now: () => number;
  constructor(private readonly config: APNsConfig, private readonly options: { transport?: APNsTransport; now?: () => number; timeoutMs?: number } = {}) {
    this.transport = options.transport ?? new HTTP2APNsTransport();
    this.now = options.now ?? Date.now;
  }
  status(): PushProviderStatus[] {
    return this.config.providers.map((provider) => {
      const suspension = this.#suspended.get(provider.environment);
      if (suspension && (suspension.retryAt === undefined || suspension.retryAt > this.now())) return { ...provider,
        state: suspension.reason === "auth_failed" || suspension.reason === "invalid_key" ? "configuration_error" : "temporarily_unavailable",
        lastError: suspension.reason === "invalid_key" ? "invalid_key" : suspension.reason === "auth_failed" || suspension.reason === "ExpiredProviderToken" ? "auth_failed" : "network_error" };
      // The flag records the last attempt only. Without traffic nothing would clear it, so it ages out.
      const failedAt = this.#networkErrors.get(provider.environment);
      if (failedAt !== undefined && this.now() - failedAt < 60_000) return { ...provider, state: "temporarily_unavailable", lastError: "network_error" };
      return { ...provider };
    });
  }
  /** 0.3.4: 위젯·실시간 표시(glance-sender.ts)가 같은 키의 서명 토큰을 나눠 쓴다. 키가 없는 환경은 null. */
  signer(environment: PushEnvironment): { credential: APNsCredential; tokens: APNsTokenCache } | null {
    const credential = this.config.credentials[environment];
    return credential && !this.#closed ? { credential, tokens: this.tokensOf(credential) } : null;
  }
  private tokensOf(credential: APNsCredential): APNsTokenCache {
    let tokens = this.#tokens.get(credential.cacheKey);
    if (!tokens) { tokens = new APNsTokenCache(credential, this.now); this.#tokens.set(credential.cacheKey, tokens); }
    return tokens;
  }
  send(notification: APNsNotification): Promise<APNsResult> {
    // Snapshot before queuing: callers cannot change a token or target while awaiting a stream.
    const snapshot = { ...notification, target: { ...notification.target } };
    const tail = this.#tails.get(notification.environment) ?? Promise.resolve();
    const result = tail.then(() => this.dispatch(snapshot));
    this.#tails.set(notification.environment, result.catch(() => {}));
    return result;
  }
  private async dispatch(notification: APNsNotification): Promise<APNsResult> {
    if (this.#closed) return { state: "unavailable", reason: "shutdown" };
    const credential = this.config.credentials[notification.environment];
    if (!credential) return { state: "unavailable", reason: "unconfigured" };
    const suspended = this.#suspended.get(notification.environment);
    if (suspended && (suspended.retryAt === undefined || suspended.retryAt > this.now())) return { ...suspended };
    this.#suspended.delete(notification.environment);
    const occurredAt = Date.parse(notification.occurredAt);
    const expiresAt = Date.parse(notification.expiresAt);
    if (!Number.isFinite(occurredAt) || !Number.isFinite(expiresAt) || expiresAt <= occurredAt ||
        expiresAt - occurredAt > APNS_TTL_MS[notification.kind]) return { state: "failed", reason: "invalid_expiration" };
    if (expiresAt <= this.now() || Math.floor(expiresAt / 1000) <= Math.floor(this.now() / 1000)) return { state: "expired", reason: "expired" };
    let body: string;
    try {
      if (!uuid(notification.deliveryId) || !/^(?:[0-9a-fA-F]{2}){1,512}$/.test(notification.deviceToken)) throw new Error();
      body = serializeAPNsPayload(buildAPNsPayload(notification));
    } catch { return { state: "failed", reason: "invalid_payload" }; }
    const tokens = this.tokensOf(credential);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (this.#closed) return { state: "unavailable", reason: "shutdown" };
        if (Math.floor(expiresAt / 1000) <= Math.floor(this.now() / 1000)) return { state: "expired", reason: "expired" };
        const token = tokens.get();
        let response: APNsTransportResult;
        try {
          // Shorter than the worker's 10s guard, so a definite not_sent arrives before the guard records unknown.
          response = await this.transport.send({ credential, body, timeoutMs: Math.min(10_000, Math.max(1, this.options.timeoutMs ?? 8_000)), headers: {
            ":method": "POST", ":path": `/3/device/${notification.deviceToken.toLowerCase()}`, ":scheme": "https",
            ":authority": new URL(APNS_ORIGINS[notification.environment]).hostname,
            authorization: `bearer ${token}`, "apns-topic": credential.bundleId, "apns-push-type": "alert", "apns-priority": "10",
            "apns-id": notification.deliveryId, "apns-collapse-id": notification.eventId, "apns-expiration": String(Math.floor(expiresAt / 1000)),
            "content-type": "application/json",
          } });
        } catch { this.#networkErrors.set(notification.environment, this.now()); return { state: "unknown", reason: "network_error" }; }
        if (response.type !== "response") {
          this.#networkErrors.set(notification.environment, this.now());
          return { state: response.type === "not_sent" ? "retry" : "unknown", reason: response.reason };
        }
        this.#networkErrors.delete(notification.environment);
        const result = classifyAPNsResponse(response, this.now());
        if (result.reason === "ExpiredProviderToken" && attempt === 0 && tokens.refreshExpired(token)) continue;
        if (result.state === "unavailable") {
          if (result.reason === "TooManyProviderTokenUpdates") result.retryAt = Math.max(result.retryAt ?? 0, tokens.nextRefreshAt(), this.now() + 60_000);
          this.#suspended.set(notification.environment, result);
        }
        return result;
      }
    } catch (error) {
      const reason = error instanceof ProviderError ? error.code : "invalid_key";
      const result: APNsResult = { state: "unavailable", reason,
        ...(reason === "clock_rollback" ? { retryAt: this.now() + 60_000 } : {}) };
      this.#suspended.set(notification.environment, result);
      return result;
    }
    return { state: "unavailable", reason: "auth_failed" };
  }
  close(): void { this.#closed = true; this.transport.close(); }
}
