// 0.4.0: 대표 글이 비서가 먼저 한 제안(secretary_openers, kind suggestion)의 답인가. '그렇게 해 줘'는 물은 일 하나의 허락이라, 다른 일의 근거로 쓰는 자리에서 이것으로 가린다.
// SQL 만 쓰고 다른 흐름을 부르지 않는다. schedule-consent.ts 의 ownerMessageSource 가 QuoteSource.suggestion 에 싣는다.
import type { Database } from "bun:sqlite";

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
