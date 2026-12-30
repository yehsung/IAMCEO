// 0.4.0: 대표 글이 비서가 먼저 한 제안(secretary_openers, kind suggestion·promise·promise_done)의 답인가. '그렇게 해 줘'는 물은 일 하나의 허락이라, 다른 일의 근거로 쓰는 자리에서 이것으로 가린다.
// SQL 만 쓰고 다른 흐름을 부르지 않는다. schedule-consent.ts 의 ownerMessageSource 가 QuoteSource.suggestion 에 싣는다.
import type { Database } from "bun:sqlite";
import { bracketed, normalizeSpace } from "./delivery-text.ts";
import { quotedId } from "./message-quote.ts";
import { nodOf, nodToOffer, type Nod } from "./owner-nods.ts";
import { cutsOf, holdsForgotten, quoteStays } from "./recall-cuts.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";
import { NOT_CARRIED } from "./secretary-asked.ts";

export type OfferSignal = "stuck" | "quiet" | "unmerged" | "repeat";
/** promise 와 promise_done 은 대표의 약속을 다시 알려 드릴지, 했는지 물은 것이다(promises.ts). 답의 한계는 제안과 같다. */
export type SuggestionSignal = OfferSignal | "promise" | "promise_done";
export type SuggestionAnswer = "yes" | "no" | "stop" | "said" | "late";
/** 제안의 답. question 은 대표가 본 물음 그대로라 견주는 데만 쓰고, 글로 실을 때는 askedWords 를 쓴다. hidden 은 그 물음에 잊으라고 한 말이 들었다. requestId 는 물은 요청(repeat 에는 없다). again 은 다른 말을 이미 한 뒤에 온 좋다는 글이다(표에는 적지 않는다). quoted 는 대표가 글을 골라 단 답장이다. */
export interface SuggestionReply { question: string; signal: SuggestionSignal; answer: SuggestionAnswer | "again"; requestId?: string; quoted?: true; hidden?: true }

/** 이만큼(빈칸 뺀 글자)보다 긴 '그 밖의 글'은 대표가 제 말로 쓴 것이라 보통 대표 글과 같다. secretary-asked.ts SHORT_CONFIRM_MAX 와 같은 값(tests/suggestion-consent.test.ts 가 견준다). */
export const SHORT_SAID_MAX = 12;
/** 제안한 지 이만큼 안에 온 짧은 글만 그 제안을 두고 한 말로 본다. secretary-asked.ts CONFIRM_FRESH_MS 와 같은 값(같은 시험이 견준다). */
export const SAID_FRESH_MS = 30 * 60_000;
/** 이보다 긴 글은 버튼 글도 맞장구도 짧은 글도 아니다. */
const REPLY_MAX = 60;

const ready = new WeakSet<Database>();
const hasTable = (db: Database, name: string): boolean => !!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
/** 표가 있는 DB 인가(33 에는 없다). 없던 것은 나중에 생길 수 있어 있을 때만 기억한다. */
export function hasOpeners(db: Database): boolean {
  if (ready.has(db)) return true;
  if (!hasTable(db, "secretary_openers")) return false;
  ready.add(db);
  return true;
}

/** '다 만들었는데 지금 합칠까요?'에 대표가 좋다고 하지 않은 요청인가. 늦은 '응'(late)과 다른 말(said)도 좋다고 한 것이 아니다. 답하지 않은 제안은 세지 않는다. */
export function mergeOfferDeclined(db: Database, projectId: string, requestId: string): boolean {
  return hasOpeners(db) && !!db.query(`SELECT 1 FROM secretary_openers WHERE project_id = ? AND kind = 'suggestion' AND json_extract(facts_json, '$.signal') = 'unmerged' AND json_extract(facts_json, '$.requestId') = ?
    AND answer IS NOT NULL AND answer <> 'yes' LIMIT 1`).get(projectId, requestId);
}

interface AskRow { project_id: string; message_id: string | null; facts_json: string }
/**
 * 비서가 먼저 건 물음(제안, 약속)을 비서나 팀에게 다시 실어도 되는가. 물은 글이나 그 근거인 대표 글을 잊으라고 했으면 안 된다: 물음은 대표 말을 줄이거나 바꿔 적은 것이라 글자로만 견주면 놓친다.
 * 0.5.1 답장은 잊으라고 한 뒤에도 그 물음을 골라 답할 수 있다.
 */
export function askStays(db: Database, { project_id, message_id, facts_json }: AskRow): boolean {
  const { question, base, quote, requestId } = JSON.parse(facts_json) as { question: string; base?: string; quote?: string; requestId?: string }, store = { db };
  if (message_id && cutsOf(store, message_id) || base && (quote ? !quoteStays(store, base, quote) : cutsOf(store, base)) || holdsForgotten(store, project_id, question)) return false;
  const sources = requestId ? db.query<{ id: string }, [string]>("SELECT j.value AS id FROM owner_requests q, json_each(q.source_message_ids_json) j WHERE q.id = ?").all(requestId) : [];
  return !sources.length || sources.some(({ id }) => cutsOf(store, id) !== "all");
}
/** 이 비서 글이 먼저 건 물음이 아니거나, 다시 실어도 되는 물음인가. */
export function openerStays(db: Database, messageId: string): boolean {
  const row = hasOpeners(db) ? db.query<AskRow, [string]>("SELECT project_id, message_id, facts_json FROM secretary_openers WHERE message_id = ? AND kind IN ('suggestion', 'promise', 'promise_done') LIMIT 1").get(messageId) : null;
  return !row || askStays(db, row);
}
/** 물음을 글에 싣는 꼴. */
export const askedWords = ({ question, hidden }: { question: string; hidden?: boolean }): string => bracketed(hidden ? NOT_CARRIED : question);

/** 이 대표 글이 제안의 짧은 답이면 그 제안. 제안과 상관없거나 대표가 제 말로 길게 쓴 글이면 null. */
export function suggestionReply(db: Database, messageId: string): SuggestionReply | null {
  const reply = hasOpeners(db) ? suggestionOf(db, messageId) : null;
  return reply && quotedId(db, messageId) ? { ...reply, quoted: true } : reply;
}
function suggestionOf(db: Database, messageId: string): SuggestionReply | null {
  const row = db.query<AskRow & { answer: SuggestionAnswer; body: string }, [string]>(`SELECT o.project_id, o.message_id, o.facts_json, o.answer, m.body FROM secretary_openers o JOIN messages m ON m.id = o.answer_message_id
    WHERE o.answer_message_id = ? AND o.kind IN ('suggestion', 'promise', 'promise_done') AND o.answer IS NOT NULL ORDER BY o.created_at DESC LIMIT 1`).get(messageId);
  if (!row) return laterReply(db, messageId);
  return row.answer === "said" && !isShort(row.body) ? null : replyOf(db, row, row.answer);
}
/** 빈칸을 빼고 열두 자까지인 글. */
export const isShort = (text: string): boolean => Array.from(text.replace(/\s+/g, "")).length <= SHORT_SAID_MAX;
type Facts = { question: string; signal: SuggestionSignal; requestId?: string; choices: string[] };
function replyOf(db: Database, row: AskRow, answer: SuggestionReply["answer"]): SuggestionReply {
  const facts = JSON.parse(row.facts_json) as Facts;
  return { question: facts.question, signal: facts.signal, answer, ...(facts.requestId ? { requestId: facts.requestId } : {}), ...(askStays(db, row) ? {} : { hidden: true }) };
}

interface Said { projectId: string; body: string; at: string; plain: boolean }
/** 대표가 비서 칸에 그때 쓴 글. 예약으로 들어온 글, 코드에 단 의견, 팀원에게 쓴 글이면 null: 비서가 먼저 건 말의 대꾸가 아니다. */
function saidToSecretary(db: Database, messageId: string): Said | null {
  const row = db.query<{ project_id: string; body: string; at: string; attachments: string | null; context_file_id: string | null }, [string]>(`SELECT project_id, body, at, attachments, context_file_id FROM messages m WHERE id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL
    ${hasTable(db, "schedule_runs") ? "AND NOT EXISTS (SELECT 1 FROM schedule_runs r WHERE r.message_id = m.id)" : ""} AND NOT EXISTS (SELECT 1 FROM message_context c WHERE c.message_id = m.id AND c.kind = 'review')`).get(messageId);
  return row ? { projectId: row.project_id, body: row.body, at: row.at, plain: !row.context_file_id && (!row.attachments || row.attachments === "[]") } : null;
}

/**
 * 답으로 적히지 않은 글이 그래도 제안을 두고 한 말인가: 이미 답한 제안의 버튼을 또 눌렀거나 짧게 덧붙인 글이다. 비서가 다시 말할 때까지 버튼이 남아 있어 쉽게 생긴다.
 * 이런 글도 물은 일 밖의 허락이 아니다. 좋다고 답한 뒤 같은 말을 또 한 것은 같은 허락이다.
 */
function laterReply(db: Database, messageId: string): SuggestionReply | null {
  const said = saidToSecretary(db, messageId);
  if (!said || said.body.length > REPLY_MAX) return null;
  const words = normalizeSpace(said.body), before = lastSaidBefore(db, messageId);
  const row = before && db.query<AskRow & { answer: SuggestionAnswer | null }, [string]>("SELECT project_id, message_id, facts_json, answer FROM secretary_openers WHERE message_id = ? AND kind IN ('suggestion', 'promise', 'promise_done') LIMIT 1").get(before.id);
  if (!row) {
    // '제안 그만 받기'는 뒤에 다른 글이 있어도 그 버튼의 글이다.
    const stop = said.plain ? db.query<AskRow, [string, string]>("SELECT project_id, message_id, facts_json FROM secretary_openers WHERE project_id = ? AND kind = 'suggestion' AND json_extract(facts_json, '$.choices[2]') = ? ORDER BY created_at DESC LIMIT 1").get(said.projectId, words) : null;
    return stop && replyOf(db, stop, "stop");
  }
  const pressed = said.plain ? (JSON.parse(row.facts_json) as Facts).choices.indexOf(words) : -1, nod = said.plain ? nodToOffer(said.body) : null;
  if (pressed === 2) return replyOf(db, row, "stop");
  if (pressed === 1 || pressed < 0 && nod === "no") return replyOf(db, row, "no");
  if (pressed === 0 || nod === "yes") return replyOf(db, row, row.answer === "yes" ? "yes" : "again");
  return nod || isShort(said.body) && Date.parse(said.at) - Date.parse(before!.at) <= SAID_FRESH_MS ? replyOf(db, row, "said") : null;
}

/** 그 밖의 짧은 글(said)은 제안의 답인지 새 지시인지 서버가 모른다. 답이라고 하지 않고 바로 앞의(답장이면 가리킨) 물음만 알린다. */
const askedJustBefore = (reply: SuggestionReply): string => `${reply.quoted ? `대표가 답장한 비서 글은 ${askedWords(reply)}라는 물음이다` : `바로 앞에 비서가 ${askedWords(reply)}라고 물었다`}. 이 글이 그 답인지는 글을 읽고 정한다`;
/** 총괄 지시와 반영이 보는 한계 한 줄: 짧은 답은 물은 일 하나의 허락일 뿐이다. */
export function suggestionLimit(reply: SuggestionReply): string {
  const { answer } = reply, asked = `비서의 제안 ${askedWords(reply)}`;
  if (answer === "no" || answer === "stop") return `${asked}에 하지 않겠다고 답한 글이다. 허락이 아니다`;
  if (answer === "late") return `${asked}에 뒤늦게 답한 글이다. 지금도 그렇게 할지 대표가 다시 말했을 때만 한다`;
  if (answer === "again") return `${asked}에 다른 말을 한 뒤에 온 글이다. 지금도 그렇게 할지 대표가 다시 말했을 때만 한다`;
  if (answer === "said") return `${askedJustBefore(reply)}. 배포·삭제 같은 일의 허락으로 보지 않는다`;
  return `${asked}에 대한 답이다. 그 일에만 근거다`;
}
/** PM 에게 가는 요청의 원문 아래 줄. '그렇게 해 줘'만으로는 무엇을 하라는지 알 수 없다. */
export const suggestionAnswers = (reply: SuggestionReply): string =>
  reply.answer === "yes" ? `(비서가 ${askedWords(reply)}라고 물었고 대표가 이 글로 답했다)`
    : reply.answer === "said" ? `(${askedJustBefore(reply)})` : suggestionLimit(reply);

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

/** 이 대표 글 바로 앞의 비서 글(대표 대화만). 답장이면 가리킨 글이 비서 글일 때 그 글이고, 아니면 null 이다. */
export function lastSaidBefore(db: Database, messageId: string): { id: string; at: string } | null {
  const quoted = quotedId(db, messageId);
  return db.query<{ id: string; at: string }, string[]>(`SELECT s.id, s.at FROM messages o JOIN members m ON m.project_id = o.project_id AND m.kind = 'secretary' JOIN messages s ON s.member_id = m.id AND s.project_id = o.project_id
    WHERE o.id = ? AND s.mine = 0 AND s.channel IS NULL AND s.${NOT_AI_NOTICE} AND (s.at < o.at OR s.at = o.at AND s.rowid < o.rowid)${quoted ? " AND s.id = ?" : ""} ORDER BY s.at DESC, s.rowid DESC LIMIT 1`).get(messageId, ...(quoted ? [quoted] : []));
}
/** 이 대표 글 바로 앞의 비서 글이 브리핑이면 그 브리핑. */
export function briefingBefore(db: Database, messageId: string): Briefing | null {
  if (!hasOpeners(db)) return null;
  const said = lastSaidBefore(db, messageId);
  return said ? briefings(db, "message_id = ?", said.id)[0] ?? null : null;
}

/** 아침 브리핑에 한 맞장구의 한계. 결재에 답한 글이면 그 답은 따로 남는다(flows/secretary.ts refuseNod 의 예외). */
export const BRIEFING_NOD_LIMIT = "아침 브리핑에 한 맞장구다. 비서가 이 글로 답한 결재 말고는 어느 일의 허락도 아니다";
/** 이 대표 글이 아침 브리핑에 한 맞장구뿐이면 그 뜻. 브리핑은 여러 일을 함께 전하므로 무엇을 하라는 말인지 알 수 없다. */
export function briefingNod(db: Database, messageId: string, body: string): Nod | null {
  if (!hasOpeners(db)) return null;
  const nod = nodOf(body);
  return nod && saidToSecretary(db, messageId) && briefingBefore(db, messageId) ? nod : null;
}
