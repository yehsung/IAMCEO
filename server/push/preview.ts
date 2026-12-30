// 0.4.0: 알림에 보일 비서 글의 앞부분. 기본은 꺼짐이고, 기기마다 켠 사람에게만 보인다.
//
// - 글은 Apple 에도 중계에도 싣지 않는다. 푸시는 예전 그대로 고정 문구이고, iPhone 의 알림 확장이 이 서버에서 직접 가져와 그 자리에서 바꾼다.
// - 확장에는 앱의 접속 코드를 주지 않는다. 앱이 만든 이 일만의 열쇠(nk1.<기기 ID>.<비밀>)로 GET /api/push/preview/:eventId 하나만 부른다.
//   그 기기로 보낸 알림의, 비서 글의, 앞부분만 준다. 다른 경로에서는 틀린 접속 코드와 같다.
// - 열쇠는 앱이 그 요청에 쓴 자격에 묶인다: 기기 열쇠를 끊거나, 공용 접속 코드를 바꾸거나, 알림을 해지하면 함께 못 쓴다. DB 에는 해시만 둔다.
// - 무엇이든 확실하지 않으면 글을 주지 않는다. 받는 쪽은 고정 문구를 그대로 보인다.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Message } from "../../shared/types.ts";
import { hasSecret } from "../said-secrets.ts";
import { ApiError, type Store } from "../store.ts";
import { cleanText, stripControls } from "../text.ts";
import { isPushApproval } from "./events.ts";
import type { PushStore } from "./store.ts";

/** 잠금 화면의 네 줄쯤(화면에 보이는 글자 수). */
export const PREVIEW_CHARS = 120;
/** 검사는 글 앞쪽만 본다. 앞부분에 나올 수 있는 자리보다 훨씬 넓다. */
const SCAN = 20_000;
/** 결재와 승인을 말하는 글은 이어진 카드가 없어도 보이지 않는다. */
const ABOUT_DECISION = /결재|승인|허가|허락|approv|permission|\bdecision/i;
/**
 * 이 서버의 접속 코드를 부르는 말. 모든 API 를 여는 값이라 비밀번호와 똑같이 본다. said-secrets.ts 의 이름 목록에 넣으면 기억 저장과 지난 글 싣기까지
 * 바뀌므로 여기에만 둔다.
 */
const ACCESS_CODE = /접속\s*(?:코드|번호|키)|access[\s_-]*(?:code|key)/gi;
/** 막 답한 결재를 전하는 글('1안으로 전했어요')도 결재 내용이다. */
const JUST_ANSWERED_MS = 10 * 60_000;

/** 보이지 않는 글자와 글 방향을 뒤집는 글자. 이모지를 잇는 글자(ZWJ)와 모양 고르기는 둔다. */
const HIDDEN = /[\u00ad\u034f\u061c\u115f\u1160\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]/gu;

/** 마크다운 기호와 코드·표를 뺀 글. 줄은 빈칸으로 잇는다. */
export function plainMarkdown(text: string): string {
  return stripControls(text).replace(HIDDEN, "").normalize("NFC")
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[^\n]*(?=\n|$)|$)/gm, "\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "")
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
    .replace(/<?\bhttps?:\/\/(?:[^\s/@>]*@)?([^\s/:>?#)\]]+)[^\s>)\]]*>?/gi, "$1")
    .replace(/<\/?[a-z][^>\n]*>/gi, "")
    .split("\n")
    .filter(line => !/^\s*\|/.test(line) && !/^\s*(?:[-*_=]\s*){3,}$/.test(line))
    .map(line => line.replace(/^\s*(?:>\s?)+/, "").replace(/^\s*#{1,6}\s+/, "").replace(/^\s*[-*+•]\s+(?:\[[ xX]\]\s+)?/, "· "))
    .join(" ")
    .replace(/(`+)([^`]+)\1/g, "$2")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?!\*)/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
    .replace(/\s+/g, " ").trim();
}

/** 화면에 보이는 글자로 센다(이모지를 가르지 않는다). 되도록 낱말 사이에서 자른다. */
export function clip(text: string, max: number): string {
  // 글자 하나가 길어도 이 안에 든다. 긴 글을 끝까지 나누지 않는다.
  const letters = [...new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(text.slice(0, max * 16))].map(part => part.segment);
  if (letters.length <= max) return text.length <= max * 16 ? text : letters.join("") + "…";
  const cut = letters.slice(0, max - 1).join(""), space = cut.lastIndexOf(" ");
  return (space > cut.length * 0.8 ? cut.slice(0, space) : cut).replace(/[\s,·:;(\[]+$/, "") + "…";
}

/** 알림에 보일 글. 비밀 값이나 결재를 말하는 글, 보일 것이 없는 글이면 null. sharedCode: 지금의 공용 접속 코드. 이름을 말하지 않고 값만 적은 글도 막는다. */
export function previewText(title: string, body: string, sharedCode = ""): string | null {
  const raw = `${title}\n${body}`.slice(0, SCAN), head = plainMarkdown(title), rest = plainMarkdown(body.slice(0, SCAN));
  const text = !head || rest.startsWith(head) ? rest : rest ? `${head}\n${rest}` : head;
  const solid = (one: string) => one.replace(/\s+/g, ""), code = solid(sharedCode);
  const hides = (one: string) => ABOUT_DECISION.test(one) || hasSecret(one) || hasSecret(one.replace(ACCESS_CODE, "비밀번호")) || !!code && solid(one).includes(code);
  // 꾸밈표가 비밀 값을 가를 수 있어 꾸민 글과 뺀 글을 다 본다. 자모가 풀린 한글(NFD)도 모아서 본다. 값만 가리지 않고 통째로 보이지 않는다.
  if (!text || [raw, cleanText(raw), text, cleanText(text)].some(one => hides(one.normalize("NFC")))) return null;
  return clip(text, PREVIEW_CHARS);
}

/** 이 글이 지금 알림에 앞부분을 보여도 되는 비서 글이면 그 앞부분. 지웠거나 고쳐 쓴 글, 대표가 이미 그 뒤에 글을 쓴 대화면 null. */
export function secretaryPreview(store: Store, messageId: string, sharedCode: string): string | null {
  const message = store.getMessage(messageId);
  if (!message || message.mine || !message.memberId || message.channel || message.kind === "시스템" || message.who === "시스템" || message.supersededBy) return null;
  if (store.getMember(message.memberId)?.kind !== "secretary" || store.getProject(message.projectId)?.archived !== false) return null;
  if (tellsDecision(store, message)) return null;
  if (store.db.query("SELECT 1 FROM messages WHERE project_id=? AND mine=1 AND channel IS NULL AND at>? LIMIT 1").get(message.projectId, message.at)) return null;
  return previewText(message.title, message.body, sharedCode);
}

/**
 * 결재 이야기일 수 있는 글인가. 비서가 한 번에 여러 결재를 전하면 글에 카드가 이어지지 않는다. 그래서 글을 쓸 때 열려 있던 결재(도구 승인·사용 한도 포함)가
 * 하나라도 있으면 그렇다고 본다. 카드로 올리지 못한 승인 창은 결재 행이 없으므로, 터미널에서 승인·선택을 기다리는 팀원이 있어도 그렇다고 본다.
 */
function tellsDecision(store: Store, message: Message): boolean {
  if (message.decisionId || store.getReportReferences(message.projectId, message.id)?.decisionIds.length) return true;
  if (store.listMembers(message.projectId).some(isPushApproval)) return true;
  const since = new Date(Date.parse(message.at) - JUST_ANSWERED_MS).toISOString();
  return !!store.db.query("SELECT 1 FROM decisions WHERE project_id=?1 AND (status='open' OR created_at<=?2 AND COALESCE(answered_at,updated_at)>=?3) LIMIT 1")
    .get(message.projectId, message.at, since);
}

const TOKEN = /^nk1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;
const EVENT = /^\/api\/push\/preview\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const NOTHING = Buffer.alloc(32);

export class NoticePreview {
  /** sharedCode: 지금의 공용 접속 코드. */
  constructor(private readonly push: PushStore, private readonly store: Store, private readonly sharedCode: () => string) {}

  private hash(secret: string, authDevice: string | null): Buffer {
    return createHash("sha256").update(JSON.stringify(["notice-preview", secret, authDevice === null ? { shared: this.sharedCode() } : { device: authDevice }])).digest();
  }

  /** 앱이 만든 열쇠를 이 기기에 적는다. 같은 열쇠면 쓰지 않는다(앱이 붙을 때마다 다시 보낸다). authDevice: 이 요청을 한 기기 열쇠. 공용 접속 코드면 null. */
  set(deviceId: string, secret: string, authDevice: string | null): void {
    this.push.transaction(() => {
      if (this.push.requireDevice(deviceId).state !== "active") throw new ApiError(404, "기기를 찾을 수 없습니다", "push_device_not_found");
      const hash = this.hash(secret, authDevice).toString("hex");
      this.push.db.query("UPDATE push_devices SET preview_hash=?1,preview_auth_device=?2 WHERE id=?3 AND (preview_hash IS NOT ?1 OR preview_auth_device IS NOT ?2)").run(hash, authDevice, deviceId);
    });
  }
  clear(deviceId: string): void {
    this.push.db.query("UPDATE push_devices SET preview_hash=NULL,preview_auth_device=NULL WHERE id=? AND preview_hash IS NOT NULL").run(deviceId);
  }

  /** 이 열쇠를 가진 기기. 맞지 않으면 null. */
  private device(token: string | null): string | null {
    const [, id = "", secret = ""] = TOKEN.exec(token ?? "") ?? [];
    const row = id ? this.push.db.query<{ preview_hash: string | null; preview_auth_device: string | null }, [string]>(
      "SELECT preview_hash,preview_auth_device FROM push_devices WHERE id=? AND state='active'").get(id) : null;
    const auth = row?.preview_auth_device ?? null;
    const same = timingSafeEqual(row?.preview_hash ? Buffer.from(row.preview_hash, "hex") : NOTHING, this.hash(secret, auth));
    if (!row?.preview_hash || !same) return null;
    return auth === null || this.push.db.query("SELECT 1 FROM auth_devices WHERE id=? AND revoked_at IS NULL").get(auth) ? id : null;
  }

  /** GET /api/push/preview/:eventId. 200 {text}, 보일 것이 없으면 204, 열쇠가 틀리면 401. */
  read(req: Request, url: URL): Response {
    const answer = (status: number, body: unknown = null): Response => body === null ? new Response(null, { status, headers: { "Cache-Control": "no-store" } })
      : Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
    try {
      if (req.method !== "GET") return answer(405, { error: "허용되지 않는 메서드입니다", code: "method_not_allowed" });
      const device = this.device(/^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? null);
      // 접속 기록에는 남기지 않는다: 접속 코드를 바꾼 뒤 앱을 아직 열지 않은 폰이 알림마다 이리로 온다.
      if (!device) return answer(401, { error: "인증이 필요합니다", code: "unauthorized" });
      const event = url.search ? null : this.push.getEvent(EVENT.exec(url.pathname)?.[1]?.toLowerCase() ?? "");
      if (!event || event.target.screen !== "chat" || Date.parse(event.expiresAt) <= Date.parse(this.push.timestamp())) return answer(204);
      if (!this.push.listDeliveries(event.id).some(one => one.deviceId === device && one.state !== "cancelled")) return answer(204);
      const text = secretaryPreview(this.store, event.target.messageId, this.sharedCode());
      return text ? answer(200, { text }) : answer(204);
    } catch {
      // 저장소 오류의 글에는 내용이 섞일 수 있다.
      return answer(500, { error: "푸시 요청을 처리하지 못했습니다", code: "internal_error" });
    }
  }
}
