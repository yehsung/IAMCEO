// 0.3.1(재실측 문제 6·13): 비서가 빠른 답 단추(choices)로 대표에게 되물은 질문과 그 앞뒤 대표 글을 읽는다.
// - 문제 13: 되물은 앞 글('사이트 좀 손봐줘')은 그 뒤 대표 글이 구체화한다. request 의 근거에서 빼지 않고(검토 뒤: 긴 보충 답이면 실제 일을 말한
//   앞 글이 빠졌다) PM 에게 가는 원문에 '비서가 되물은 글' 표시를 단다(flows/secretary.ts createRequest, delivery-text.ts formatRequest).
// - 문제 6: 'ㅇㅇ ㄱㄱ' 같은 짧은 확인 답만 근거로 남으면 뜻이 사라진다. 결정 기록·결재 답의 근거 원문에 그 질문과 원래 지시 글을 함께 싣는다.
// 대표 대화(channel 없음)의 글만 본다. 모드가 꺼진 프로젝트(비서가 없음)는 아무것도 하지 않는다(글자 그대로).
import { SERVER_TEXTS } from "../shared/server-text.ts";
import type { Message } from "../shared/types.ts";
import { normalizeSpace } from "./delivery-text.ts";
import { quotedId } from "./message-quote.ts";
import { openerStays } from "./opener-consent.ts";
import { holdsForgotten, recallable } from "./recall-cuts.ts";
import { scheduledRun, spokenNow } from "./schedule-consent.ts";
import { clipLine } from "./secretary-book.ts";
import type { Store } from "./store.ts";

/** 이만큼(빈칸 뺀 글자) 이하인 대표 글은 되물음의 짧은 답('ㅇㅇ ㄱㄱ'·'응 그렇게 해'·'두번째꺼로')으로 본다. 단추 글과 같으면 길이와 상관없이 답이다. */
export const SHORT_CONFIRM_MAX = 12;
/** 잊으라고 한 말이 든 물음의 자리에 적는 말. */
export const NOT_CARRIED = "(싣지 않는 글)";
/** 근거 원문에 싣는 질문·원래 지시 글의 길이 한도(글자). */
const CONTEXT_MAX = 200;
/** 짧은 답이 이 질문의 답으로 칠 수 있는 시간(질문 뒤). 넘으면 다른 일의 말로 보고 문맥을 붙이지 않는다. */
export const CONFIRM_FRESH_MS = 30 * 60_000;

interface ChatRow { id: string; at: string; mine: number; member_id: string | null; title: string; body: string; reply_to: string | null; choices_json: string | null }

function textOf(row: Pick<ChatRow, "title" | "body">): string {
  return (row.body ?? "").trim() || (row.title ?? "").trim();
}

/** 옛 앱용 '고를 것: …' 줄(flows/member.ts 가 질문 본문 끝에 붙이는 chat.secretary_choices_fallback, 보고 언어마다)의 머리. */
const CHOICES_LINE_HEADS = Object.values(SERVER_TEXTS["chat.secretary_choices_fallback"]).map(template => template.slice(0, template.indexOf("{")).trim()).filter(Boolean);

/** 옛 앱용 '고를 것: …' 줄을 뺀 글. 단추가 있는 글에만 쓴다(새 앱은 그 줄을 숨긴다). */
export const withoutChoicesLine = (text: string): string => text.split("\n").filter(line => !CHOICES_LINE_HEADS.some(head => line.trim().startsWith(head))).join("\n");

/**
 * 3차 실측 N10: 비서 질문 글의 질문. 질문은 title 에 있다(지침: title 에 질문 한 줄). title 이 없으면 본문 첫 줄이되 '고를 것: …' 줄은 뺀다.
 * 예전에는 본문을 먼저 읽어 근거 원문의 질문 자리에 단추 줄('확인 「고를 것: 평일 오후로 바꿀게요 · …」')이 들어갔다.
 */
function questionOf(row: Pick<ChatRow, "title" | "body">): string {
  const title = (row.title ?? "").trim();
  if (title) return title;
  return (row.body ?? "").split("\n").map(line => line.trim()).find(line => line && !CHOICES_LINE_HEADS.some(head => line.startsWith(head))) ?? "";
}

function choicesOf(raw: string | null): string[] {
  try {
    const value = raw ? JSON.parse(raw) : null;
    return Array.isArray(value) ? value.filter((c): c is string => typeof c === "string" && !!c.trim()) : [];
  } catch { return []; }
}

/** 비서 모드 프로젝트의 비서 id. 모드가 꺼졌거나 비서가 없으면 null. */
function secretaryOf(store: Store, projectId: string): string | null {
  if (!store.secretaryModeOn(projectId)) return null;
  return store.getSecretary(projectId)?.id ?? null;
}

function rows(store: Pick<Store, "db">, sql: string, ...params: unknown[]): ChatRow[] {
  // choices_json·reply_to 열이 없는 옛 DB 면 아무것도 찾지 않는다.
  try { return store.db.query(sql).all(...(params as never[])) as ChatRow[]; } catch { return []; }
}

const COLUMNS = "id, at, mine, member_id, title, body, reply_to, choices_json";

/** 이 대표 글이 앞 질문(choices)의 짧은 답인가: 단추 글과 같거나 빈칸 뺀 글자가 SHORT_CONFIRM_MAX 이하. */
export function isShortAnswer(text: string, choices: readonly string[]): boolean {
  const said = normalizeSpace(text);
  if (!said) return false;
  if (choices.some(choice => normalizeSpace(choice) === said)) return true;
  return Array.from(said.replace(/\s+/g, "")).length <= SHORT_CONFIRM_MAX;
}

/** 되물은 질문 하나와 그 질문이 답한 대표 글(질문의 replyTo). */
export interface AskedQuestion {
  id: string;
  at: string;
  text: string;
  choices: string[];
  /** 질문이 답한 대표 글(원래 지시). 소식 턴의 질문이면 없다. */
  original: { id: string; text: string } | null;
}

/**
 * 이 대표 글 바로 앞(그 사이 다른 대표 글 없음)에 비서가 choices 로 물은 마지막 질문. 없으면 null.
 * 0.5.1: 답장이면 짐작하지 않고 가리킨 글만 본다(사이에 다른 글이 있어도 그 질문이고, 질문이 아닌 글을 가리켰으면 null).
 */
export function questionBefore(store: Store, answer: Pick<Message, "id" | "projectId" | "at">): AskedQuestion | null {
  const secretary = secretaryOf(store, answer.projectId);
  if (!secretary) return null;
  const quoted = quotedId(store.db, answer.id);
  const previous = quoted ? "" : rows(store, `SELECT at FROM messages WHERE project_id = ? AND channel IS NULL AND mine = 1 AND at < ?${spokenNow(store.db)} ORDER BY at DESC, rowid DESC LIMIT 1`, answer.projectId, answer.at)[0]?.at ?? "";
  const question = rows(store, `SELECT ${COLUMNS} FROM messages WHERE project_id = ? AND member_id = ? AND channel IS NULL AND at > ? AND at < ?${quoted ? " AND id = ?" : ""}
    AND choices_json IS NOT NULL AND choices_json NOT IN ('', '[]') ORDER BY at DESC, rowid DESC LIMIT 1`, answer.projectId, secretary, previous, answer.at, ...(quoted ? [quoted] : []))[0];
  if (!question) return null;
  const choices = choicesOf(question.choices_json);
  if (!choices.length) return null;
  const original = question.reply_to ? rows(store, `SELECT ${COLUMNS} FROM messages WHERE id = ? AND project_id = ? AND mine = 1`, question.reply_to, answer.projectId)[0] : undefined;
  return { id: question.id, at: question.at, text: questionOf(question), choices, original: original && textOf(original) ? { id: original.id, text: textOf(original) } : null };
}

/** 이 대표 글이 비서가 choices 로 물은 바로 뒤의 짧은 답이면 그 질문. 아니면 null. 그 질문을 골라 답장한 글이면 시간 한도를 보지 않는다(한도는 짐작이 틀릴까 봐 둔 것이다). */
export function confirmedQuestion(store: Store, answer: Pick<Message, "id" | "projectId" | "at" | "body" | "mine">): AskedQuestion | null {
  if (!answer.mine || scheduledRun(store.db, answer.id)) return null;
  const question = questionBefore(store, answer);
  if (!question || !isShortAnswer(answer.body, question.choices)) return null;
  return quotedId(store.db, answer.id) || Date.parse(answer.at) - Date.parse(question.at) <= CONFIRM_FRESH_MS ? question : null;
}

/**
 * 문제 6: 근거 글이 비서가 choices 로 물은 바로 뒤의 짧은 답이면 그 질문과 원래 지시 글을 함께 담은 근거 원문
 * ('아 오전 말고 오후로 바꿔 → 확인 「오후로 바꿀까요?」: ㅇㅇ ㄱㄱ'). 그런 답이 아니면 null(부르는 쪽이 대표 글 그대로 쓴다).
 */
export function confirmQuote(store: Store, answer: Pick<Message, "id" | "projectId" | "at" | "body" | "mine">): string | null {
  const question = confirmedQuestion(store, answer);
  return question && questionQuote(store, question, answer.body);
}
/** 대표가 잊으라고 한 말을 뺀 글. 남은 말이 없으면 null. 비밀 값은 예전처럼 그대로 둔다(대표 원문을 전하는 자리다). */
function stillSaid(store: Pick<Store, "db">, id: string, read: (row: Pick<ChatRow, "title" | "body">) => string): string | null {
  const row = store.db.query<ChatRow & { project_id: string; recall_cuts_json?: string | null }, [string]>("SELECT * FROM messages WHERE id = ?").get(id), left = row && recallable(row, { secrets: false });
  if (!left) return null;
  const text = read(left);
  // 비서의 물음은 가린 대표 말을 옮겨 적었을 수 있다.
  return !row.mine && (holdsForgotten(store, row.project_id, text) || !openerStays(store.db, id)) ? null : text;
}
/** 되묻기 전의 대표 글에서 잊으라고 한 말을 뺀 것. 남은 말이 없으면 null. */
export const originalSaid = (store: Pick<Store, "db">, question: AskedQuestion): string | null => question.original && stillSaid(store, question.original.id, textOf);
/**
 * 원래 지시 글과 질문과 그 답을 한 줄로. 결재와 규칙의 근거로 남고 팀장에게도 가므로, 잊으라고 한 말은 싣지 않는다:
 * 답장(0.5.1)은 잊으라고 한 뒤에도 그 물음을 골라 답할 수 있다. 무엇의 답인지의 판정(confirmedQuestion)은 그대로다.
 */
export function questionQuote(store: Pick<Store, "db">, question: AskedQuestion, body: string): string {
  const said = normalizeSpace(body);
  const { project_id } = store.db.query<{ project_id: string }, [string]>("SELECT project_id FROM messages WHERE id = ?").get(question.id)!;
  const text = stillSaid(store, question.id, questionOf), original = originalSaid(store, question);
  // 물음 없이 단추만 있는 글이면 단추를 적는데, 거기에도 잊으라고 한 말이 들었을 수 있다.
  const asked = text === null || !text && question.choices.some(choice => holdsForgotten(store, project_id, choice)) ? NOT_CARRIED : clipLine(text || question.choices.join(" · "), CONTEXT_MAX);
  return `${original ? `${clipLine(original, CONTEXT_MAX)} → ` : ""}확인 「${asked}」: ${said}`;
}

/**
 * 문제 13(검토 뒤 srv-1·talk-3): 이 대표 글에 비서가 choices 로 되물었고(질문의 replyTo 가 이 글, 이 글 뒤 다른 대표 글 전) 그 뒤 대표 글이 있는가.
 * 그러면 그 뒤 글이 이 글의 답·구체화다. 예전에는 뒤 글이 짧은 답이 아니면 이 글을 요청 원문에서 뺐는데, 대표가 단추 대신 길게 보충하면
 * ('깃허브 페이지에 올려주고 끝나면 알려줘', '아메리카노 4500원, 라떼 5000원') 실제 일을 말한 이 글이 PM·팀장 원문에서 빠졌다. 이제는 빼지 않고 표시만 한다.
 */
export function askedAbout(store: Store, message: Pick<Message, "id" | "projectId" | "at" | "mine">): boolean {
  if (!message.mine || scheduledRun(store.db, message.id)) return false;
  const secretary = secretaryOf(store, message.projectId);
  if (!secretary) return false;
  const next = rows(store, `SELECT ${COLUMNS} FROM messages WHERE project_id = ? AND channel IS NULL AND mine = 1 AND at > ?${spokenNow(store.db)} ORDER BY at, rowid LIMIT 1`, message.projectId, message.at)[0];
  if (!next) return false;
  const question = rows(store, `SELECT ${COLUMNS} FROM messages WHERE project_id = ? AND member_id = ? AND channel IS NULL AND at > ? AND at < ?
    AND choices_json IS NOT NULL AND choices_json NOT IN ('', '[]') ORDER BY at DESC, rowid DESC LIMIT 1`, message.projectId, secretary, message.at, next.at)[0];
  // 질문이 이 글에 답한 것만 본다(소식 턴의 질문·다른 대표 글에 답한 질문은 이 글과 상관없다).
  if (!question || question.reply_to !== message.id || !choicesOf(question.choices_json).length) return false;
  // 0.5.1: 뒤 대표 글이 다른 글에 단 답장이면 이 질문의 답이 아니다.
  const quoted = quotedId(store.db, next.id);
  return !quoted || quoted === question.id;
}
