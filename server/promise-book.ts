// 0.4.0 약속 챙기기의 표와 글자 보기. 대표가 스스로 하겠다고 한 일에 날짜가 있으면 비서가 다시 알려 드릴지 한 번 묻는다(흐름은 promises.ts).
// 새 표를 만들지 않는다: 물음은 secretary_openers(kind promise · promise_done), 알림은 예약(schedules)이다. 이 파일은 SQL 과 글자만 보고 다른 흐름을 부르지 않는다.
import type { Database } from "bun:sqlite";
import type { ScheduleWhen } from "../shared/types.ts";
import { hasOpeners, type SuggestionAnswer } from "./opener-consent.ts";
import { addDays, isDate, localAt, weekdayOf } from "./schedule-time.ts";

export type PromiseKind = "promise" | "promise_done";
export interface PromiseFacts {
  /** 대표가 본 물음 그대로. */
  question: string;
  signal: PromiseKind;
  /** 단추 글 둘: 그렇다, 아니다. */
  choices: string[];
  title: string;
  /** 약속한 대표 글과 그 말. */
  base: string; quote: string;
  /** 알릴 때. 대표가 말한 날(date)이다. */
  when: ScheduleWhen & { date: string };
  /** 좋다고 해서 만든 예약. 있으면 그 예약은 때가 될 때 일을 시키지 않고 대표에게 알리기만 한다. */
  scheduleId?: string;
  /** 대표가 했다고 했거나 그만두라고 했다. 더 묻지 않는다. */
  closed?: true;
}
export interface PromiseRow { id: string; projectId: string; key: string; kind: PromiseKind; facts: PromiseFacts; messageId: string | null; answer: SuggestionAnswer | null; createdAt: number }

type Row = { id: string; project_id: string; key: string; kind: PromiseKind; facts_json: string; message_id: string | null; answer: SuggestionAnswer | null; created_at: number };
/** where 뒤에 차례와 수를 붙일 수 있다. */
export function promiseRows(db: Database, where: string, ...params: (string | number)[]): PromiseRow[] {
  if (!hasOpeners(db)) return [];
  return db.query<Row, (string | number)[]>(`SELECT id, project_id, key, kind, facts_json, message_id, answer, created_at FROM secretary_openers WHERE kind IN ('promise', 'promise_done') AND ${where}`).all(...params)
    .map(r => ({ id: r.id, projectId: r.project_id, key: r.key, kind: r.kind, facts: JSON.parse(r.facts_json) as PromiseFacts, messageId: r.message_id, answer: r.answer, createdAt: r.created_at }));
}
/** 이 예약이 대표의 약속을 알리는 것이면 그 약속. */
export const promiseOf = (db: Database, scheduleId: string): PromiseRow | null => promiseRows(db, "kind = 'promise' AND json_extract(facts_json, '$.scheduleId') = ? LIMIT 1", scheduleId)[0] ?? null;
export function savePromise(db: Database, row: PromiseRow, change: Partial<PromiseFacts>, now: number): void {
  db.query("UPDATE secretary_openers SET facts_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...row.facts, ...change }), now, row.id);
}
/** 대표가 이미 했거나 그만뒀다. 지난 뒤에 묻지 않는다. 약속을 알리는 예약이 아니면 거짓. */
export function closePromise(db: Database, scheduleId: string, now: number): boolean {
  const row = promiseOf(db, scheduleId);
  if (row && !row.facts.closed) savePromise(db, row, { closed: true }, now);
  return !!row;
}

// ---- 약속한 말인가 ----
/** 받침이 ㄹ 인 글자 뒤의 '게·께·거야': 할게, 보낼게요, 줄께, 올릴 거야. */
const willDo = (text: string): boolean => [...text.matchAll(/([가-힣])\s*(?:게|께|거(?:야|예요|에요|라)|겁니다|건데)(?![가-힣]*\s*(?:하자|하지))/g)].some(([, last]) => (last!.charCodeAt(0) - 0xac00) % 28 === 8);
const COMMITS = /겠(?:어|습|음|다|네|지)|려고|예정|\bI(?:['’]ll| will|['’]?m (?:going|planning) to| am (?:going|planning) to| plan to)\b/i;
/** 남에게 맡기거나 기다린다는 말은 대표가 할 일이 아니다. */
const HANDS_OVER = /맡길|맡기겠|부탁할|부탁드릴|기다릴|기다리겠|시킬|시키겠/;
/** 대표가 스스로 하겠다고 한 말인가. 누가 할 일인지까지는 글자로 다 가릴 수 없어, 틀려도 한 번 묻는 데서 그친다. */
export const saysWillDo = (text: string): boolean => { const said = text.normalize("NFC"); return !HANDS_OVER.test(said) && (willDo(said) || COMMITS.test(said)); };

const DONE = /(?:했|보냈|끝냈|끝났|마쳤|냈|올렸|드렸|줬|정했)(?:어|다|지|음|습니다|네)?요?$|^(?:다\s*)?(?:완료|끝)$|^(?:all )?(?:done|sent(?: it)?|finished)$/i, NOT_DONE = /안\s*[했보끝]|못\s*[했보끝]|아직|않|\bnot\b/i;
/** 했다는 짧은 말('보냈어'). */
export const saysDone = (text: string): boolean => { const said = text.normalize("NFC").trim().replace(/[\s.!~ㅎㅋ]+$/, ""); return Array.from(said).length <= 20 && DONE.test(said) && !NOT_DONE.test(said) && !/[?？]/.test(text); };
export const saysNotYet = (text: string): boolean => Array.from(text.trim()).length <= 20 && /^(?:아니,?\s*)?아직|^not yet/i.test(text.normalize("NFC").trim());

const NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const VAGUE = /주말|(?:다다음|다음|담|이번|금)\s*(?:주|달)|(?:월|연)말|월초|\b(?:next|this) (?:week|month)\b|\bweekend\b/i;
/** 글에서 말한 날들. exact 는 그 글을 쓴 날로 셈한 날짜, vague 는 '다음 주'처럼 하루로 정해지지 않는 말이다. */
export function daysSaid(text: string, at: number, zone: string): { exact: Set<string>; vague: boolean } {
  const said = text.normalize("NFC"), today = localAt(at, zone).date, exact = new Set<string>(), year = Number(today.slice(0, 4)), monday = addDays(today, 1 - weekdayOf(today));
  const plus = (days: number) => exact.add(addDays(today, days)), pad = (n: string | number) => String(n).padStart(2, "0");
  const monthDay = (month: string | number, day: string) => { for (const y of [year, year + 1]) { const date = `${y}-${pad(month)}-${pad(day)}`; if (isDate(date) && date >= today) { exact.add(date); return; } } };
  if (/오늘|\b(?:today|tonight)\b/i.test(said)) plus(0);
  if (/내일(?!\s*모레)|\btomorrow\b/i.test(said)) plus(1);
  if (/모레/.test(said)) plus(2);
  if (/글피/.test(said)) plus(3);
  const weekday = (index: number, which: string) => {
    const days = index - weekdayOf(today);
    if (/^다다음/.test(which)) exact.add(addDays(monday, 14 + index - 1));
    else if (/^(?:다음|담|next)/i.test(which)) exact.add(addDays(monday, 7 + index - 1));
    else { plus((days + 7) % 7); if (!days) plus(7); }
    // 'next Friday' 는 이번 주 금요일을 가리키기도 한다.
    if (/^next/i.test(which)) plus((days + 7) % 7 || 7);
  };
  for (const [, which, name] of said.matchAll(/(?:(다다음|다음|담|이번|금)\s*주?\s*)?([월화수목금토일])(?:요일|욜)/g)) weekday("월화수목금토일".indexOf(name!) + 1, which ?? "");
  for (const [, which, name] of said.matchAll(/\b(?:(next|this)\s+)?(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b/gi)) weekday(NAMES.indexOf(name!.toLowerCase()) + 1, which ?? "");
  for (const [, month, day] of said.matchAll(/(\d{1,2})\s*(?:월|\/)\s*(\d{1,2})(?:\s*일)?/g)) monthDay(month!, day!);
  for (const [, day] of said.matchAll(/(?<![\d월]\s*)(\d{1,2})\s*일(?=까지|에|날|엔|\s*(?:까지|오전|오후|아침|저녁))/g)) { const month = Number(today.slice(5, 7)); if (Number(day) >= Number(today.slice(8))) monthDay(month, day!); else monthDay(month % 12 + 1, day!); }
  for (const [, days] of said.matchAll(/(\d{1,2})\s*일\s*(?:뒤|후|안|내|이내)/g)) plus(Number(days));
  for (const [, days] of said.matchAll(/\bin (\d{1,2}) days?\b/gi)) plus(Number(days));
  if (/일주일\s*(?:뒤|후|안|내)/.test(said)) plus(7);
  const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/gi;
  for (const [, month, day] of said.matchAll(MONTHS)) monthDay(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(month!.toLowerCase()) + 1, day!);
  return { exact, vague: VAGUE.test(said) };
}
