// 0.4.0: 대표 글이 비서가 먼저 한 제안(secretary_openers, kind suggestion)의 답인가. '그렇게 해 줘'는 물은 일 하나의 허락이라, 다른 일의 근거로 쓰는 자리에서 이것으로 가린다.
// SQL 만 쓰고 다른 흐름을 부르지 않는다. schedule-consent.ts 의 ownerMessageSource 가 QuoteSource.suggestion 에 싣는다.
import type { Database } from "bun:sqlite";
import { bracketed } from "./delivery-text.ts";

export type SuggestionSignal = "stuck" | "quiet" | "unmerged" | "repeat";
export type SuggestionAnswer = "yes" | "no" | "stop" | "said" | "late";
/** 제안의 답. question 은 대표가 본 물음 그대로다. requestId 는 물은 요청(repeat 에는 없다). */
export interface SuggestionReply { question: string; signal: SuggestionSignal; answer: SuggestionAnswer; requestId?: string }

/** 이만큼(빈칸 뺀 글자)보다 긴 '그 밖의 글'은 대표가 제 말로 쓴 것이라 보통 대표 글과 같다. secretary-asked.ts SHORT_CONFIRM_MAX 와 같은 값(tests/suggestion-consent.test.ts 가 견준다). */
export const SHORT_SAID_MAX = 12;

const ready = new WeakSet<Database>();
/** 표가 있는 DB 인가(33 에는 없다). 없던 것은 나중에 생길 수 있어 있을 때만 기억한다. */
export function hasOpeners(db: Database): boolean {
  if (ready.has(db)) return true;
  if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'secretary_openers'").get()) return false;
  ready.add(db);
  return true;
}

/** 이 대표 글이 제안의 짧은 답이면 그 제안. 제안과 상관없거나 대표가 제 말로 길게 쓴 글이면 null. */
export function suggestionReply(db: Database, messageId: string): SuggestionReply | null {
  if (!hasOpeners(db)) return null;
  const row = db.query<{ facts_json: string; answer: SuggestionAnswer; body: string }, [string]>(`SELECT o.facts_json, o.answer, m.body FROM secretary_openers o JOIN messages m ON m.id = o.answer_message_id
    WHERE o.answer_message_id = ? AND o.kind = 'suggestion' AND o.answer IS NOT NULL ORDER BY o.created_at DESC LIMIT 1`).get(messageId);
  if (!row || row.answer === "said" && Array.from(row.body.replace(/\s+/g, "")).length > SHORT_SAID_MAX) return null;
  const facts = JSON.parse(row.facts_json) as { question: string; signal: SuggestionSignal; requestId?: string };
  return { question: facts.question, signal: facts.signal, answer: row.answer, ...(facts.requestId ? { requestId: facts.requestId } : {}) };
}

/** 총괄 지시와 반영이 보는 한계 한 줄: 짧은 답은 물은 일 하나의 허락일 뿐이다. */
export function suggestionLimit({ question, answer }: SuggestionReply): string {
  const asked = `비서의 제안 ${bracketed(question)}`;
  if (answer === "no" || answer === "stop") return `${asked}에 하지 않겠다고 답한 글이다. 허락이 아니다`;
  if (answer === "late") return `${asked}에 뒤늦게 답한 글이다. 지금도 그렇게 할지 대표가 다시 말했을 때만 한다`;
  return `${asked}에 대한 답이다. 그 일에만 근거다`;
}
/** PM 에게 가는 요청의 원문 아래 줄. '그렇게 해 줘'만으로는 무엇을 하라는지 알 수 없다. */
export const suggestionAnswers = (reply: SuggestionReply): string =>
  reply.answer === "yes" || reply.answer === "said" ? `(비서가 ${bracketed(reply.question)}라고 물었고 대표가 이 글로 답했다)` : suggestionLimit(reply);

// ---- 아침 브리핑 ----
export type BriefingState = "waiting" | "queued" | "sent" | "silent" | "empty" | "late" | "off";
/** 브리핑 줄의 facts_json. 말한 대상의 번호만 둔다: 다음 브리핑이 새것인지 견준다. */
export interface BriefingFacts {
  /** 사실을 고른 때(ms). 다음 브리핑은 이때부터 끝난 일을 센다. */
  at?: number;
  done?: string[];
  /** 요청:막힌 때. 풀렸다 다시 막힌 것은 새것이다. */
  blocked?: string[];
  /** 결재 번호와 '요청:unmerged'. */
  decide?: string[];
  /** 처음 알리는 말을 붙였다. */
  introduced?: true;
  /** 턴이 끊겨 다시 넣은 수. */
  tries?: number;
}
export interface Briefing { id: string; projectId: string; key: string; state: BriefingState; facts: BriefingFacts; deliveryId: string | null; messageId: string | null; updatedAt: number }

type BriefingRow = { id: string; project_id: string; key: string; state: BriefingState; facts_json: string; delivery_id: string | null; message_id: string | null; updated_at: number };
/** 브리핑 줄을 고른다. where 뒤에 차례와 수를 붙일 수 있다. */
export function briefings(db: Database, where: string, ...params: (string | number)[]): Briefing[] {
  if (!hasOpeners(db)) return [];
  return db.query<BriefingRow, (string | number)[]>(`SELECT id, project_id, key, state, facts_json, delivery_id, message_id, updated_at FROM secretary_openers WHERE kind = 'briefing' AND ${where}`).all(...params)
    .map(r => ({ id: r.id, projectId: r.project_id, key: r.key, state: r.state, facts: JSON.parse(r.facts_json) as BriefingFacts, deliveryId: r.delivery_id, messageId: r.message_id, updatedAt: r.updated_at }));
}
/** 이 전달이 실은 브리핑. */
export const briefingByDelivery = (db: Database, deliveryId: string): Briefing | null => briefings(db, "delivery_id = ?", deliveryId)[0] ?? null;
/** 깨우는 전달이 브리핑 하나뿐인 봉투면 그 브리핑. */
export function briefingOf(db: Database, deliveries: readonly { id: string; wake: boolean; kind: string }[]): Briefing | null {
  const wake = deliveries.filter(d => d.wake);
  return wake.length === 1 && wake[0]!.kind === "news" ? briefingByDelivery(db, wake[0]!.id) : null;
}

/** 이 대표 글 바로 앞의 비서 글(대표 대화만). */
export function lastSaidBefore(db: Database, messageId: string): { id: string; at: string } | null {
  return db.query<{ id: string; at: string }, [string]>(`SELECT s.id, s.at FROM messages o JOIN members m ON m.project_id = o.project_id AND m.kind = 'secretary' JOIN messages s ON s.member_id = m.id AND s.project_id = o.project_id
    WHERE o.id = ? AND s.mine = 0 AND s.channel IS NULL AND (s.at < o.at OR s.at = o.at AND s.rowid < o.rowid) ORDER BY s.at DESC, s.rowid DESC LIMIT 1`).get(messageId);
}
/** 이 대표 글 바로 앞의 비서 글이 브리핑이면 그 브리핑. */
export function briefingBefore(db: Database, messageId: string): Briefing | null {
  if (!hasOpeners(db)) return null;
  const said = lastSaidBefore(db, messageId);
  return said ? briefings(db, "message_id = ?", said.id)[0] ?? null : null;
}
