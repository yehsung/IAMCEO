// 0.3.4: 위젯 푸시와 실시간 표시(Live Activity)의 보내기. 직접 APNs 키가 있는 환경에서만 된다(중계로는 보내지 않는다).
// 서명 토큰은 알림 길과 나눠 쓴다(따로 만들면 Apple 이 토큰을 너무 자주 바꾼다고 거절한다). 연결은 따로 둔다:
// 여기서 시간이 넘어 연결을 버려도 나가던 알림이 끊기지 않고, 여기서 난 오류가 알림 길을 멈추지 않는다.
import { randomUUID } from "node:crypto";
import type { PushEnvironment } from "../../shared/push.ts";
import { GLANCE_ACTIVITY_TYPE } from "../../shared/glance.ts";
import type { GlanceActivityAttributes, GlanceActivityState } from "../../shared/glance.ts";
import type { TextLang } from "../../shared/server-text.ts";
import { APNS_ORIGINS, classifyAPNsResponse, HTTP2APNsTransport } from "./apns.ts";
import type { APNsResult, APNsTokenCache, APNsTransport, APNsTransportResult } from "./apns.ts";
import type { APNsCredential } from "./config.ts";

export const GLANCE_PAYLOAD_LIMIT = 4096;
export interface APNsSigner { credential: APNsCredential; tokens: APNsTokenCache }
export interface GlancePush {
  environment: PushEnvironment;
  token: string;
  type: "widgets" | "liveactivity";
  priority: 5 | 10;
  /** 이때(밀리초)까지 닿지 못하면 버린다. */
  expiresAt: number;
  body: string;
}

// ---- 본문 ----
const seconds = (ms: number) => Math.floor(ms / 1000);
export function widgetPushBody(): string { return JSON.stringify({ aps: { "content-changed": true } }); }

/** 4KB 를 넘으면 하는 일을 뒤에서부터 빼고, 그래도 넘으면 지금 상황을 뺀다. 숫자는 늘 남는다. */
function fit(state: GlanceActivityState, build: (state: GlanceActivityState) => unknown): string {
  for (let count = state.items.length; ; count--) {
    const body = JSON.stringify(build(count < 0 ? { ...state, items: [], headline: null } : { ...state, items: state.items.slice(0, count) }));
    if (Buffer.byteLength(body, "utf8") <= GLANCE_PAYLOAD_LIMIT) return body;
    if (count < 0) throw new Error("payload_too_large");
  }
}
export function activityUpdateBody(state: GlanceActivityState, now: number, staleAt: number): string {
  return fit(state, content => ({ aps: { timestamp: seconds(now), event: "update", "content-state": content, "stale-date": seconds(staleAt) } }));
}
/** dismissal-date 가 지난 때라 바로 사라진다(없으면 잠금화면에 4시간까지 남는다). */
export function activityEndBody(state: GlanceActivityState, now: number): string {
  return fit(state, content => ({ aps: { timestamp: seconds(now), event: "end", "content-state": content, "dismissal-date": seconds(now) - 1 } }));
}
/** push 로 여는 활동에는 알림 글이 꼭 있어야 한다. 소리는 넣지 않는다. */
export const GLANCE_START_TEXTS: Record<TextLang, { started: string; renewed: string }> = {
  ko: { started: "AI 팀이 일을 시작했습니다.", renewed: "잠금화면 실시간 표시를 이어서 보여 줍니다." },
  en: { started: "Your AI team started working.", renewed: "Continuing the live status on your Lock Screen." },
};
export function activityStartBody(attributes: GlanceActivityAttributes, state: GlanceActivityState, lang: TextLang, reason: "started" | "renewed", now: number, staleAt: number): string {
  return fit(state, content => ({ aps: { timestamp: seconds(now), event: "start", "attributes-type": GLANCE_ACTIVITY_TYPE, attributes, "content-state": content,
    "stale-date": seconds(staleAt), "input-push-token": 1, alert: { title: "IAMCEO", body: GLANCE_START_TEXTS[lang][reason] } } }));
}

export class GlanceSender {
  private readonly transport: APNsTransport;
  private readonly now: () => number;
  private closed = false;
  constructor(private readonly signer: (environment: PushEnvironment) => APNsSigner | null,
    private readonly options: { transport?: APNsTransport; now?: () => number; timeoutMs?: number } = {}) {
    this.transport = options.transport ?? new HTTP2APNsTransport();
    this.now = options.now ?? Date.now;
  }
  available(environment: PushEnvironment): boolean { return !this.closed && this.signer(environment) !== null; }

  async send(push: GlancePush): Promise<APNsResult> {
    if (this.closed) return { state: "unavailable", reason: "shutdown" };
    const signer = this.signer(push.environment);
    if (!signer) return { state: "unavailable", reason: "unconfigured" };
    if (!/^(?:[0-9a-f]{2}){1,512}$/.test(push.token) || Buffer.byteLength(push.body, "utf8") > GLANCE_PAYLOAD_LIMIT) return { state: "failed", reason: "invalid_payload" };
    const { credential, tokens } = signer;
    for (let attempt = 0; ; attempt++) {
      let bearer: string;
      try { bearer = tokens.get(); } catch { return { state: "unavailable", reason: "invalid_key" }; }
      let response: APNsTransportResult;
      try {
        response = await this.transport.send({ credential, body: push.body, timeoutMs: this.options.timeoutMs ?? 8_000, headers: {
          ":method": "POST", ":path": `/3/device/${push.token}`, ":scheme": "https", ":authority": new URL(APNS_ORIGINS[push.environment]).hostname,
          authorization: `bearer ${bearer}`, "apns-topic": `${credential.bundleId}.push-type.${push.type}`, "apns-push-type": push.type,
          "apns-priority": String(push.priority), "apns-id": randomUUID(), "apns-expiration": String(seconds(push.expiresAt)), "content-type": "application/json",
        } });
      } catch { return { state: "unknown", reason: "network_error" }; }
      if (response.type !== "response") return { state: response.type === "not_sent" ? "retry" : "unknown", reason: response.reason };
      const result = classifyAPNsResponse(response, this.now());
      if (result.reason === "ExpiredProviderToken" && attempt === 0) {
        try { if (tokens.refreshExpired(bearer)) continue; } catch { /* 아래에서 그대로 돌려준다 */ }
      }
      return result;
    }
  }
  close(): void { this.closed = true; this.transport.close(); }
}
