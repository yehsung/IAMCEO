import { z } from "zod";
import { DEFAULT_PUSH_BUNDLE_ID } from "../../shared/push.ts";
import type { PushProviderStatus, PushTestResult } from "../../shared/push.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { readAppClient } from "../app-version.ts";
import { readSmallBody } from "../read-body.ts";
import { ApiError } from "../store.ts";
import type { PushCredential, PushStore } from "./store.ts";
import type { NoticePreview } from "./preview.ts";
import type { TextLang } from "../../shared/server-text.ts";

export interface PushRoutesContext {
  store: PushStore;
  providers: () => readonly PushProviderStatus[];
  /** Called after commit. The host owns the worker and its lifetime. */
  wake?: () => void | Promise<void>;
  /** 0.4.0: 알림에 비서 글의 앞부분을 보이는 열쇠(PUT·DELETE …/:id/preview). 없으면 그 경로가 없다. */
  preview?: NoticePreview;
}
/** 이 요청의 자격. deviceId: 기기 열쇠면 그 ID, 공용 접속 코드면 null. current: 본문을 기다리는 사이 자격을 잃지 않았는가. */
export interface PushAccess { deviceId: string | null; current: () => boolean }
/** 등록에 적을 자격. 이 요청이 어느 열쇠로 왔는지 모르면(접속 검사를 거치지 않은 시험) 적지 않는다. */
const credentialOf = (access: PushAccess | undefined): PushCredential | undefined => access ? { deviceId: access.deviceId } : undefined;

const MAX_BODY_BYTES = 8 * 1024;

/**
 * 시험 알림을 지금 보낼 수 있는가. 진짜 알림은 중계가 거절·중지된 동안에도 줄에 세우지만(store.ts providerUsable),
 * 시험 알림은 바로 오는지 보려는 것이라 인터넷이 잠깐 끊긴 때가 아니면 보내지 못한다고 답한다.
 */
const sendsNow = (provider: PushProviderStatus): boolean =>
  provider.state === "ready" || (provider.state === "temporarily_unavailable" && provider.lastError === "network_error");

/**
 * 0.2.6 Y: 이 iPhone 이 알림을 받을 언어. 그 iPhone 이 보내는 등록(PUT)의 Accept-Language 첫 언어로 정한다
 * (출시된 0.2.4·0.2.5 는 앱 화면 언어, 0.2.6 부터는 앱이 화면 언어를 직접 적는다). 머리글이 없거나 `*` 면 모른다(null: 저장된 값을 두고, 없으면 한국어).
 * 등록 본문에 새 칸을 더하지 않는다: 본문 검사가 엄격해 새 앱이 옛 서버에 보내면 400 이 난다.
 */
export function requestLanguage(req: Request): TextLang | null {
  const first = req.headers.get("accept-language")?.split(",")[0]?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!first || first === "*") return null;
  return first.split(/[-_]/)[0] === "ko" ? "ko" : "en";
}
const uuid = z.string().refine((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)).transform((value) => value.toLowerCase());
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const authorization = z.enum(["authorized", "provisional", "ephemeral", "denied", "notDetermined"]);
const label = z.string().refine((value) => Array.from(value).length >= 1 && Array.from(value).length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(value));
const preferences = z.strictObject({ decision: z.boolean().optional(), approval_wait: z.boolean().optional(),
  error: z.boolean().optional(), report_complete: z.boolean().optional(), todo_created: z.boolean().optional(), report_blocked: z.boolean().optional() }).refine((value) => Object.keys(value).length > 0);
const register = z.strictObject({ expectedRevision: revision.nullable(), platform: z.literal("ios"),
  bundleId: z.string().min(1).max(255), environment: z.enum(["sandbox", "production"]),
  deviceToken: z.string().max(1024).refine((value) => /^(?:[0-9a-f]{2})+$/i.test(value)).transform((value) => value.toLowerCase()),
  authorization: z.enum(["authorized", "provisional", "ephemeral"]), label: label.optional() });
const patch = z.strictObject({ expectedRevision: revision, enabled: z.boolean().optional(), preferences: preferences.optional(),
  label: label.optional(), authorization: authorization.optional() }).refine((value) => Object.keys(value).length > 1);
const testRequest = z.strictObject({ requestId: uuid });
const previewKey = z.strictObject({ key: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

function parse<T>(value: unknown, schema: z.ZodType<T>): T {
  const result = schema.safeParse(value);
  // Zod diagnostics may include a device token. Never pass them to the HTTP catch/log.
  if (!result.success) throw new ApiError(400, "푸시 요청 값이 올바르지 않습니다", "push_invalid_request");
  return result.data;
}

/** Bound actual UTF-8 bytes, including chunked bodies and bodies on read/delete routes. */
function body(req: Request): Promise<string> {
  return readSmallBody(req, MAX_BODY_BYTES, {
    length: () => new ApiError(400, "본문 길이가 올바르지 않습니다", "push_invalid_length"),
    tooLarge: () => new ApiError(413, "푸시 요청 본문은 8KiB 이하여야 합니다", "push_body_too_large"),
    unreadable: () => new ApiError(400, "푸시 요청 본문을 읽을 수 없습니다", "push_body_unreadable"),
  });
}

function json<T>(text: string, schema: z.ZodType<T>): T {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new ApiError(400, "JSON 본문이 올바르지 않습니다", "invalid_json"); }
  return parse(value, schema);
}

function deleteRevision(req: Request): number {
  const match = /^"([1-9]\d*)"$/.exec(req.headers.get("if-match") ?? "");
  if (!match) throw new ApiError(400, "If-Match revision이 필요합니다", "push_revision_required");
  return parse(Number(match[1]), revision);
}

/** Mount ONLY after user Bearer, Host/Origin/IP checks; never on the agent router. */
export function createPushHandler(ctx: PushRoutesContext): (req: Request, url: URL, access?: PushAccess) => Promise<Response> {
  const response = (value: unknown, status = 200): Response => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
  return async (req, url, access) => {
    try {
      if (url.search) throw new ApiError(400, "푸시 요청에는 query를 사용할 수 없습니다", "push_query_not_allowed");
      const devicePath = /^\/api\/push\/devices\/([^/]+)(\/test|\/preview)?$/.exec(url.pathname);
      const targetPath = /^\/api\/push\/events\/([^/]+)\/target$/.exec(url.pathname);
      const statusPath = url.pathname === "/api/push/status";
      const listPath = url.pathname === "/api/push/devices";
      const preview = devicePath?.[2] === "/preview" && ctx.preview && access ? { keys: ctx.preview, access } : null;
      if (!devicePath && !targetPath && !statusPath && !listPath || devicePath?.[2] === "/preview" && !preview) throw new ApiError(404, "없는 푸시 경로입니다", "push_route_not_found");
      const methods = preview ? ["PUT", "DELETE"] : devicePath ? devicePath[2] ? ["POST"] : ["GET", "PUT", "PATCH", "DELETE"] : ["GET"];
      if (!methods.includes(req.method)) throw new ApiError(405, "허용되지 않는 메서드입니다", "method_not_allowed");
      let id = "";
      if (devicePath || targetPath) {
        let decoded: string;
        try { decoded = decodeURIComponent((devicePath ?? targetPath)![1]); } catch { throw new ApiError(400, "경로가 올바르지 않습니다", "invalid_path"); }
        id = parse(decoded, uuid);
      }
      const text = await body(req);
      if (["GET", "DELETE"].includes(req.method) && text.length) throw new ApiError(400, "본문이 없는 요청이어야 합니다", "push_body_not_allowed");
      const push = ctx.store;
      if (statusPath) {
        // Project only public fields, even when a provider object also holds credentials.
        const configured = ctx.providers();
        const providers = (["sandbox", "production"] as const).map((environment) => {
          const provider = configured.find((entry) => entry.environment === environment);
          return { environment, bundleId: provider?.bundleId ?? DEFAULT_PUSH_BUNDLE_ID,
            state: provider?.state ?? "unconfigured", lastError: provider?.lastError ?? null,
            // 선택 필드: 출시된 앱은 모르는 키를 무시한다. 중계 주소·설치 ID 같은 값은 싣지 않는다.
            ...(provider?.via === "key" || provider?.via === "relay" ? { via: provider.via } : {}) };
        });
        return response({ serverId: push.serverId, supported: true, providers });
      }
      if (preview) {
        if (req.method === "DELETE") { preview.keys.clear(id); return response({ ok: true }); }
        const { key } = json(text, previewKey);
        // 본문을 기다리는 사이 끊긴 기기의 열쇠를 남기지 않는다.
        if (!preview.access.current()) throw new ApiError(401, ERROR_CODES.auth_changed.ko, "auth_changed");
        preview.keys.set(id, key, preview.access.deviceId);
        return response({ ok: true });
      }
      if (listPath) return response({ devices: push.listDevices() });
      if (targetPath) return response(push.eventTarget(id));
      if (req.method === "GET") {
        const found = push.requireDevice(id);
        // 이 조회는 그 iPhone 이 붙을 때마다 자기 등록을 볼 때만 온다(출시된 앱 모두). 같은 토큰은 하루 안에 다시 올리지 않으므로,
        // 새 QR 로 다시 연결한 iPhone 의 자격을 여기서도 새로 적는다. Mac 앱은 남의 줄을 볼 수 있어 적지 않는다.
        if (access?.current() && readAppClient(req.headers)?.platform !== "macos") push.recordAccess(id, { deviceId: access.deviceId });
        return response(found);
      }
      if (req.method === "PUT") {
        const request = json(text, register);
        // 본문을 기다리는 사이 끊긴 기기의 자격으로 등록하지 않는다.
        if (access && !access.current()) throw new ApiError(401, ERROR_CODES.auth_changed.ko, "auth_changed");
        const saved = push.registerDevice(id, request, requestLanguage(req), credentialOf(access));
        return response(saved, request.expectedRevision === null ? 201 : 200);
      }
      // 언어는 PUT 에서만 정한다(PATCH 는 다른 앱이 남의 기기 줄을 바꿀 때도 온다).
      if (req.method === "PATCH") return response(push.patchDevice(id, json(text, patch)));
      if (req.method === "DELETE") {
        push.revokeDevice(id, deleteRevision(req));
        return response({ ok: true });
      }
      const request = json(text, testRequest);
      let created = false;
      const result = push.transaction<PushTestResult>(() => {
        push.sweep();
        const sourceKey = `test:${id}:${request.requestId}`;
        const existing = push.eventBySource(sourceKey);
        if (existing) return { notificationId: existing.id, state: "queued" };
        const registration = push.getRegistration(id);
        if (!registration) throw new ApiError(404, "기기를 찾을 수 없습니다", "push_device_not_found");
        const { device, deviceToken } = registration;
        const at = push.timestamp();
        if (!device.enabled || device.state !== "active" || !deviceToken ||
            !["authorized", "provisional", "ephemeral"].includes(device.authorization) || device.expiresAt <= at ||
            !ctx.providers().some((provider) => provider.environment === device.environment && provider.bundleId === device.bundleId && sendsNow(provider))) {
          throw new ApiError(409, "이 기기에서 시험 알림을 보낼 수 없습니다", "push_test_unavailable");
        }
        const cutoff = new Date(Date.parse(at) - 60_000).toISOString();
        if (push.db.query("SELECT 1 FROM push_events WHERE kind='test' AND source_key LIKE ? AND occurred_at>? LIMIT 1")
          .get(`test:${id}:%`, cutoff)) throw new ApiError(429, "시험 알림은 기기당 분당 한 번 보낼 수 있습니다", "push_test_rate_limited");
        const event = push.recordEvent({ sourceKey, kind: "test", projectId: null, memberId: null,
          target: { screen: "home" }, occurredAt: at }, [{ deviceId: id, registrationGeneration: registration.registrationGeneration }]);
        if (push.listDeliveries(event.id).length !== 1) throw new ApiError(409, "이 기기에서 시험 알림을 보낼 수 없습니다", "push_test_unavailable");
        created = true;
        return { notificationId: event.id, state: "queued" };
      });
      if (created && ctx.wake) {
        void Promise.resolve().then(() => ctx.wake!()).catch(() => { console.error("푸시 큐 처리 실패"); });
      }
      return response(result, 202);
    } catch (error) {
      if (error instanceof ApiError) return response({ error: error.message, code: error.code }, error.status);
      // SQLite/provider exceptions can contain tokens, paths or credential objects.
      return response({ error: "푸시 요청을 처리하지 못했습니다", code: "internal_error" }, 500);
    }
  };
}
