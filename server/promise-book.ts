// 0.4.0 약속 챙기기의 표와 글자 보기. 대표가 스스로 하겠다고 한 일에 날짜가 있으면 비서가 다시 알려 드릴지 한 번 묻는다(흐름은 promises.ts).
// 새 표를 만들지 않는다: 물음은 secretary_openers(kind promise · promise_done), 알림은 예약(schedules)이다. 이 파일은 SQL 과 글자만 보고 다른 흐름을 부르지 않는다.
import type { Database } from "bun:sqlite";
import type { Schedule, ScheduleWhen } from "../shared/types.ts";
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
/**
 * 물음에 대표가 한 말을 비서가 읽고 같은 날로 만든 예약이면, 이것도 일을 시키지 않고 알리기만 하게 한다. sources 는 비서가 댄 근거 글들: 약속한 글이나 그 답 가운데 하나다.
 * 물음 뒤에 같은 날의 다른 일을 시켰을 수도 있다('내일 10시에 매출 정리해 줘'). 알림으로 바꾸면 그 일을 아무도 하지 않으므로, 약속한 말을 인용한 것이 아니면 같은 일이고 시키는 말(works)이 아닐 때만 한다.
 */
export function adoptPromise(db: Database, schedule: Pick<Schedule, "id" | "date" | "title" | "quote" | "sourceMessageId">, sources: readonly string[], works: boolean, now: number): void {
  const list = JSON.stringify(sources), row = promiseRows(db, "kind = 'promise' AND answer = 'said' AND (key IN (SELECT value FROM json_each(?)) OR answer_message_id IN (SELECT value FROM json_each(?))) ORDER BY created_at DESC LIMIT 1", list, list)[0];
  if (!row || schedule.sourceMessageId !== row.key && (works || !sameDeed(row.facts, schedule))) return;
  if (!row.facts.scheduleId && row.facts.when.date === schedule.date) savePromise(db, row, { scheduleId: schedule.id }, now);
}
/** 대표가 이미 했거나 그만뒀다. 지난 뒤에 묻지 않는다. 약속을 알리는 예약이 아니면 거짓. */
export function closePromise(db: Database, scheduleId: string, now: number): boolean {
  const row = promiseOf(db, scheduleId);
  if (row && !row.facts.closed) savePromise(db, row, { closed: true }, now);
  return !!row;
}

// ---- 약속한 말인가 ----
/** 대표가 스스로 하겠다는 말끝. 1번 묶음은 그 앞 글자다: '할게'의 할, '하겠다'의 하. */
const WILL = /([가-힣])\s*(?:게|께|(거)(?:야|예요|에요|라)|(겁)니다|건데)(?![가-힣]*\s*(?:하자|하지))/g;
/** '정해 줄 테니까 칸부터 만들어 둬', '보내 줄 거니까'. 남의 일이나 짐작('비가 올 테니까')일 수 있어 '내가'가 있을 때만 약속으로 본다. */
const MEANWHILE = /(?:^|\s)(?:내가|제가|우리가)\s[^.!?\n]*?([가-힣])\s*(?:테니|거니|거라)/g;
const SHALL = /([가-힣])겠(?:어|습|음|(다))/g;
/** '보내려고 해', '보낼 예정이야'. 뒤에 다른 말이 이어지면('쓰려고 하니까 만들어 줘') 까닭을 댄 것이다. */
const PLAN = /([가-힣])려고(?:요|\s*(?:해요?|합니다|생각\s*중(?:이야|이에요|입니다)?))?(?=\s*(?:[.!~…,\n]|$))|([가-힣])\s*예정(?:이야|이에요|입니다|이다|임)?(?=\s*(?:[.!~…,\n]|$))/g;
const ENGLISH = /\bI(?:['’]ll| will|['’]?m (?:going|planning) to| am (?:going|planning) to| plan to)\b(?!\s+(?:not|never|need|wait|leave|let)\b)/i;
/** 말끝의 동사까지가 이러면 약속이 아니다: 안 하겠다는 말, 남에게 맡기거나 기다린다는 말, 어떻겠다는 짐작이나 바람. */
const REFUSES = /(?:^|\s)(?:안|못)\s+(?:[가-힣]*[해내어아여가]\s+)?[가-힣]+$|(?:^|\s)(?:안|못)(?:하|할|가|갈|보내|보낼)$|(?:않|않을|지\s*못할|지\s*못하|지\s*말)$/;
const HANDS_OVER = /(?:맡길|맡기|부탁할|부탁하|부탁드릴|부탁드리|기다릴|기다리|시킬|시키)$/;
const SUPPOSES = /(?:좋|좋을|되|될|있|있을|없|없을|알|모르|모를|걸리|걸릴|늦|늦을|맞|맞을|힘들|어렵|괜찮|싶)$/;
/** 물음표가 붙은 말끝은 시키거나 묻는 말이다('해 주겠어?', '해 줄 거야?'). */
const ASKED = /^[가-힣]{0,3}\s*[?？]/;
/** 대표가 스스로 하겠다고 한 말인가. 누가 할 일인지까지는 글자로 다 가릴 수 없어, 틀려도 한 번 묻는 데서 그친다. */
export function saysWillDo(text: string): boolean {
  const said = text.normalize("NFC"), closed = (letter: string) => (letter.charCodeAt(0) - 0xac00) % 28 === 8; // 받침이 ㄹ
  const mine = (match: RegExpMatchArray, guess: boolean) => {
    const verb = said.slice(0, match.index! + 1);
    return !ASKED.test(said.slice(match.index! + match[0].length)) && !REFUSES.test(verb) && !HANDS_OVER.test(verb) && !(guess && SUPPOSES.test(verb));
  };
  return [...said.matchAll(WILL)].some(m => closed(m[1]!) && mine(m, !!(m[2] ?? m[3])))
    || [...said.matchAll(MEANWHILE)].some(m => { const verb = m[0].replace(/\s*(?:테니|거니|거라)$/, ""); return closed(m[1]!) && !REFUSES.test(verb) && !HANDS_OVER.test(verb) && !SUPPOSES.test(verb); })
    || [...said.matchAll(SHALL)].some(m => mine(m, true) && !(m[2] && m[1] === "오")) // '비가 오겠다'
    || [...said.matchAll(PLAN)].some(m => (m[1] !== undefined || closed(m[2]!)) && mine(m, false))
    || ENGLISH.test(said);
}

// ---- 같은 약속인가 ----
const plain = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const wordsIn = (text: string): string[] => text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** 제목에서 무엇에 대한 일인지만 남긴다: 하는 일은 한국어면 끝 낱말('보내기', '발송'), 영어면 첫 낱말이다. 조사와 어미가 달라도 맞게 앞 글자만 견준다. */
function aboutOf(title: string): string[] {
  const words = wordsIn(title), korean = /[가-힣]/.test(title), kept = words.length < 2 ? words : korean ? words.slice(0, -1) : words.slice(1);
  return kept.filter(word => !/^(?:the|a|an|to|my|for|and)$/.test(word)).map(word => Array.from(word).slice(0, /[가-힣]/.test(word) ? 2 : 4).join(""));
}
const mentions = (text: string, about: readonly string[]): boolean => { const words = wordsIn(text); return about.length > 0 && about.every(each => words.some(word => word.startsWith(each))); };
/** 같은 날의 두 약속이 같은 일인가. 제목은 부를 때마다 비서가 지으므로('견적서 보내기', '견적 발송') 대표의 말과도 견준다. */
export function sameDeed(a: Pick<PromiseFacts, "title" | "quote">, b: Pick<PromiseFacts, "title" | "quote">): boolean {
  const x = plain(a.title), y = plain(b.title);
  return x.includes(y) || y.includes(x) || mentions(`${b.title} ${b.quote}`, aboutOf(a.title)) || mentions(`${a.title} ${a.quote}`, aboutOf(b.title));
}

const DONE = /(?:했|보냈|끝냈|끝났|마쳤|냈|올렸|드렸|줬|정했)(?:어|다|지|음|습니다|네)?요?$|^(?:다\s*)?(?:완료|끝)$|^(?:all )?(?:done|sent(?: it)?|finished)$/i, NOT_DONE = /안\s*[했보끝]|못\s*[했보끝]|아직|않|\bnot\b/i;
/** 했다는 짧은 말('보냈어'). */
export const saysDone = (text: string): boolean => { const said = text.normalize("NFC").trim().replace(/[\s.!~ㅎㅋ]+$/, ""); return Array.from(said).length <= 20 && DONE.test(said) && !NOT_DONE.test(said) && !/[?？]/.test(text); };
export const saysNotYet = (text: string): boolean => Array.from(text.trim()).length <= 20 && /^(?:아니,?\s*)?아직|^not yet/i.test(text.normalize("NFC").trim());

const COUNTED: Record<string, number> = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 엿새: 6, 열흘: 10, 보름: 15 };
const NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const VAGUE = /주말|(?:다다음|다음|담|이번|금)\s*(?:주|달)|(?:월|연)말|월초|\b(?:next|this) (?:week|month)\b|\bweekend\b/i;
/** 글에서 말한 날들. exact 는 그 글을 쓴 날로 셈한 날짜, vague 는 '다음 주'처럼 하루로 정해지지 않는 말이다. */
export function daysSaid(text: string, at: number, zone: string): { exact: Set<string>; vague: boolean } {
  const today = localAt(at, zone).date, exact = new Set<string>(), year = Number(today.slice(0, 4)), monday = addDays(today, 1 - weekdayOf(today));
  const plus = (days: number) => exact.add(addDays(today, days)), pad = (n: string | number) => String(n).padStart(2, "0");
  const monthDay = (month: string | number, day: string) => { for (const y of [year, year + 1]) { const date = `${y}-${pad(month)}-${pad(day)}`; if (isDate(date) && date >= today) { exact.add(date); return; } } };
  // 해까지 적은 날(2026-12-30)과 '3/4분기'를 먼저 뗀다. 남겨 두면 월/일로 잘못 읽힌다.
  const said = text.normalize("NFC").replace(/(?<!\d)(20\d\d)[-./]\s?(\d{1,2})[-./]\s?(\d{1,2})(?!\d)/g, (_all, y: string, month: string, day: string) => { const date = `${y}-${pad(month)}-${pad(day)}`; if (isDate(date)) exact.add(date); return " "; }).replace(/\d\s*\/\s*\d\s*분기/g, " ");
  if (/오늘|\b(?:today|tonight)\b/i.test(said)) plus(0);
  if (/내일(?!\s*모레)|(?<![가-힣])낼(?=까지|은|엔|\s+(?!거|게|건|겁|수|때))|\btomorrow\b/i.test(said)) plus(1);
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
  for (const [, month, day] of said.matchAll(/(?<![\d.])(\d{1,2})\.(\d{1,2})(?=까지|에|전|\s+(?:까지|전|오전|오후))/g)) monthDay(month!, day!);
  for (const [, day] of said.matchAll(/(?<![\d월]\s*)(\d{1,2})\s*일(?=까지|에|날|엔|\s*(?:까지|오전|오후|아침|저녁))/g)) { const month = Number(today.slice(5, 7)); if (Number(day) >= Number(today.slice(8))) monthDay(month, day!); else monthDay(month % 12 + 1, day!); }
  for (const [, days] of said.matchAll(/(\d{1,2})\s*일\s*(?:뒤|후|안|내|이내)/g)) plus(Number(days));
  for (const [, days] of said.matchAll(/(하루|이틀|사흘|나흘|닷새|엿새|열흘|보름)\s*(?:뒤|후|안|내|이내)/g)) plus(COUNTED[days!]!);
  for (const [, days] of said.matchAll(/\bin (\d{1,2}) days?\b/gi)) plus(Number(days));
  if (/일주일\s*(?:뒤|후|안|내)/.test(said)) plus(7);
  const MONTHS = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/gi;
  for (const [, month, day] of said.matchAll(MONTHS)) monthDay(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(month!.toLowerCase()) + 1, day!);
  return { exact, vague: VAGUE.test(said) };
}
