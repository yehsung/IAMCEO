// 0.4.0: 대표 글이 무엇의 허락인지 가린다. 대표 글을 다른 일의 근거(QuoteSource)로 만드는 자리는 ownerMessageSource 하나뿐이다
// (tests/schedule-consent.test.ts 가 다른 곳에서 직접 만들지 않는지 본다). 근거의 한계를 더 가리려면 여기서 limit 을 채운다.
//
// 예약에서 허락은 그 시각에 서버가 넣은 글(run)뿐이다. 예약할 때 쓴 원래 글(origin)의 예약한 부분은 시각 전에도, 지운 뒤에도, 실행한 뒤에도 허락이 아니다.
// 되풀이로 들어온 글은 배포·삭제 같은 일의 허락이 되지 않는다. SQL 만 쓰고 다른 흐름을 부르지 않는다. store.ts 가 이 파일을 부르므로 Store 를 쓰지 않는다.
import type { Database } from "bun:sqlite";
import { findQuote, letters, quotePlaces, type Range } from "./checks/pieces.ts";
import { bracketed, type OriginText, type QuoteSource, type RequestSource, type ScheduledMark } from "./delivery-text.ts";
import { quoteNote } from "./message-quote.ts";
import { BRIEFING_NOD_LIMIT, briefingNod, suggestionAnswers, suggestionLimit, suggestionReply } from "./opener-consent.ts";
import { stampText } from "./schedule-time.ts";

const ready = new WeakSet<Database>();
/** 예약 표가 있는 DB 인가(33 에는 없다). 없던 것은 나중에 생길 수 있어 있을 때만 기억한다. */
function has(db: Database): boolean {
  if (ready.has(db)) return true;
  if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schedule_runs'").get()) return false;
  ready.add(db);
  return true;
}

/** 대표가 방금 한 말만 고르는 조건. messages 를 읽는 질의의 WHERE 끝에 붙인다: 예약으로 들어온 글은 대표가 그때 쓴 글이 아니다. */
export const spokenNow = (db: Database): string => has(db) ? " AND NOT EXISTS (SELECT 1 FROM schedule_runs r WHERE r.message_id = messages.id)" : "";

/** 예약으로 들어온 글이면 그 예약. */
export function scheduledRun(db: Database, messageId: string): { scheduleId: string; repeat: boolean; dueAt: number } | null {
  const row = has(db) ? db.query<{ schedule_id: string; repeat: string; due_at: number }, [string]>("SELECT schedule_id, repeat, due_at FROM schedule_runs WHERE message_id = ?").get(messageId) : null;
  return row ? { scheduleId: row.schedule_id, repeat: row.repeat !== "once", dueAt: row.due_at } : null;
}
/** 예약이 넣은 글이면 대표가 예약할 때 쓴 글들(처음 것이 앞). 보통 글이면 그 글 자신이다. */
export function originsOf(db: Database, messageId: string): string[] {
  const run = scheduledRun(db, messageId), row = run && db.query<{ ids: string }, [string]>("SELECT source_ids_json AS ids FROM schedules WHERE id = ?").get(run.scheduleId);
  return row ? JSON.parse(row.ids) as string[] : [messageId];
}

interface Row { id: string; title: string; quote: string; state: string; repeat: string; ever_repeat: number; created_at: number; updated_at: number; sent: number; last: string | null; last_at: number | null }
type Said = { id: string; body: string };
type Cited = Said & { at?: string | null };
/** turnMissed 는 되풀이의 마지막 차례를 놓쳤는가. since 는 놓친 때(지운 예약이면 만든 때): 그 뒤에 대표가 쓴 글이 함께 실렸으면 지금 하라는 말일 수 있다. 그런 때가 없으면 null. */
type Mark = ScheduledMark & { scheduleId: string; title: string; turnMissed: boolean; since: number | null };

const overlap = (a: Range, b: Range) => a.start < b.end && b.start < a.end;
/** quote 가 body 의 일부인가. 못 찾으면 전체로 본다. 부호만 남으면 전체다. */
function isPart(body: string, quote: string): boolean {
  const place = findQuote(body, quote);
  return !!place && letters(body.slice(0, place.start)) + letters(body.slice(place.end)) > 0;
}

/** 이 대표 글을 원래 글로 둔 예약들. 대표의 약속을 알리는 예약(promises.ts)은 뺀다: 그 말은 비서에게 시킨 일이 아니라 보통 대표 말 그대로다. 기다리는 것, 지운 것, 끝난 것 차례다. 놓쳤는지는 마지막 실행 기록으로 본다(되풀이로 돈 적이 있어도 마지막 차례를 놓쳤으면 놓친 것이다). */
function origins(db: Database, message: Said): Mark[] {
  if (!has(db)) return [];
  return db.query<Row, [string, string]>(`SELECT s.id, s.title, s.quote, s.state, s.repeat, s.ever_repeat, s.created_at, s.updated_at, EXISTS (SELECT 1 FROM schedule_runs r WHERE r.schedule_id = s.id AND r.outcome = 'sent') AS sent,
      l.outcome AS last, l.created_at AS last_at
    FROM schedules s LEFT JOIN schedule_runs l ON l.schedule_id = s.id AND l.due_at = (SELECT MAX(due_at) FROM schedule_runs WHERE schedule_id = s.id)
    WHERE s.project_id = (SELECT project_id FROM messages WHERE id = ?) AND EXISTS (SELECT 1 FROM json_each(s.source_ids_json) j WHERE j.value = ?)
      AND NOT EXISTS (SELECT 1 FROM secretary_openers o WHERE o.project_id = s.project_id AND o.kind = 'promise' AND json_extract(o.facts_json, '$.scheduleId') = s.id)
    ORDER BY CASE s.state WHEN 'removed' THEN 1 WHEN 'done' THEN 2 ELSE 0 END, s.created_at, s.id`).all(message.id, message.id)
    .map(row => {
      const missed = row.state === "missed" || row.state === "done" && row.last === "missed", turnMissed = row.last === "missed" && row.repeat !== "once" && row.state !== "done" && row.state !== "removed";
      return { scheduleId: row.id, title: row.title, as: "origin", repeat: !!row.ever_repeat, state: row.state === "removed" || row.state === "done" ? row.state : "waiting", quote: row.quote, sent: !!row.sent,
        missed, turnMissed, part: isPart(message.body, row.quote), since: row.state === "removed" ? row.created_at : turnMissed || missed && row.state === "done" ? row.last_at : null };
    });
}
/** 지우고 더 넓게 다시 만든 예약이면 지운 것은 PM 에게 말하지 않는다. */
function liveOrigins(db: Database, message: Said): Mark[] {
  const all = origins(db, message), covers = (a: Mark, b: Mark) => !a.part || b.part && quotePlaces(message.body, a.quote).some(x => quotePlaces(message.body, b.quote).some(y => x.start <= y.start && y.end <= x.end));
  return all.filter(mark => mark.state !== "removed" || !all.some(other => other.state !== "removed" && covers(other, mark)));
}

function marks(db: Database, message: Said): Mark[] {
  const run = scheduledRun(db, message.id);
  if (!run) return origins(db, message);
  const { state, quote, title } = db.query<{ state: string; quote: string; title: string }, [string]>("SELECT state, quote, title FROM schedules WHERE id = ?").get(run.scheduleId)!;
  return [{ scheduleId: run.scheduleId, title, turnMissed: false, since: null, as: "run", repeat: run.repeat, state: state === "removed" || state === "done" ? state : "waiting", quote, sent: true, missed: false, part: false }];
}

function markOf(db: Database, message: Said, cited?: string): Mark | null {
  const all = marks(db, message);
  if (cited === undefined || all[0]?.as === "run") return all[0] ?? null;
  const places = quotePlaces(message.body, cited);
  // 어느 쪽이든 자리를 찾지 못하면 겹친 것으로 본다.
  return all.find(mark => { const kept = quotePlaces(message.body, mark.quote); return !places.length || !kept.length || kept.some(k => places.some(p => overlap(k, p))); }) ?? null;
}

/**
 * 이 글이 예약과 어떤 사이인가. 상관없으면 null. cited(인용한 말)를 주면 예약한 부분과 겹칠 때만 표시한다: '지금 이거 하고 내일은 저거 해 줘'의 앞부분은 보통 대표 말이다.
 * 되풀이 여부는 실행한 때의 값(run)이나 한 번이라도 되풀이였는지(origin)로 본다. 뒤에 한 번으로 바꿔도 앞의 글이 허락으로 되살아나지 않는다.
 */
export function scheduledMark(db: Database, messageId: string, cited?: string): ScheduledMark | null {
  const message = has(db) ? db.query<Said, [string]>("SELECT id, body FROM messages WHERE id = ?").get(messageId) : null;
  return message ? markOf(db, message, cited) : null;
}

/** 이 글과 함께 끝나지 않은 요청의 근거가 된 다른 대표 글들. */
function citedWith(db: Database, messageId: string): Cited[] {
  return db.query<Cited, [string]>(`SELECT DISTINCT m.id, m.body, m.at FROM owner_requests q JOIN json_each(q.source_message_ids_json) a ON a.value = ?1 JOIN json_each(q.source_message_ids_json) b JOIN messages m ON m.id = b.value
    WHERE q.closed_at IS NULL AND m.id <> ?1 ORDER BY m.at`).all(messageId);
}
/** 놓치거나 지운 뒤에 대표가 쓴 글. 예약으로 들어온 글은 대표가 그때 쓴 글이 아니고, 첨부만 보낸 글에는 하라는 말이 없다. 아직 놓친 채인 한 번 예약은 대표의 답을 기다리는 중이라 없다. */
const after = (db: Database, mark: Mark, cited: readonly Cited[]): Cited[] =>
  mark.since === null ? [] : cited.filter(m => m.at && m.body.trim() && Date.parse(m.at) > mark.since! && !scheduledRun(db, m.id));

const NOT_ALLOWED = "배포·푸시·삭제·결제·발송·공개의 허락이 아니다";
/** 대표가 뒤에 쓴 글을 한 줄로(많으면 마지막 둘). 팀장은 그 글을 따로 받지 않으므로 말을 함께 싣는다. */
const laterText = (later: readonly Cited[]): string => later.slice(-2).map(m => `${bracketed(m.body.length > LATER_MAX ? `${m.body.slice(0, LATER_MAX)}…` : m.body)}(#${m.id})`).join(", ");
const LATER_MAX = 200;
/** 놓치거나 지운 뒤에 쓴 대표 글이 함께 있을 때. 배포 같은 일의 허락까지는 아니므로 이름표는 그대로 '문맥 확인 필요'다. */
function laterLine(mark: Mark, later: readonly Cited[]): string | null {
  if (!later.length) return null;
  if (mark.state === "removed") return `대표가 거둔 예약이고, 그 뒤 이렇게 썼다: ${laterText(later)}. 지금 할지는 그 말을 따른다`;
  if (mark.turnMissed) return `되풀이 예약의 이번 차례를 놓쳤고, 대표가 그 뒤 이렇게 썼다: ${laterText(later)}. 지금 하라는 말이면 이번 한 번 한다. 배포·삭제 같은 일은 결재를 먼저 받는다`;
  return null;
}
/** 이 글이 지금 할 일의 허락이 아닌 까닭. 한 번 예약으로 들어온 글은 허락이라 null 이다. */
function limitOf(mark: Mark, later: readonly Cited[]): string | null {
  if (mark.as === "run") return mark.repeat ? `되풀이 예약의 글이다. ${NOT_ALLOWED}` : null;
  const said = laterLine(mark, later);
  if (said) return said;
  if (mark.state === "removed") return "대표가 거둔 예약이다. 하지 않는다";
  if (mark.missed && mark.state === "done") return "놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다";
  if (mark.missed) return "놓친 예약의 원래 글이다. 대표가 지금 하라고 한 글이 있을 때만 한다";
  if (mark.state === "done") return "이미 들어간 예약의 원래 글이다. 허락은 예약한 시각에 들어온 글에 있다";
  return mark.repeat && mark.sent ? `되풀이 예약의 원래 글이다. 예약한 시각에 들어온 일일 때만 한다. ${NOT_ALLOWED}` : "아직 시각이 되지 않은 예약이다. 지금 하지 않는다";
}
/** 원문이 예약한 부분과 다른 말을 함께 담았을 때, 예약한 부분에 붙이는 한 줄. */
function partLine(mark: Mark, later: readonly Cited[]): string {
  const name = `이 글의 ${bracketed(mark.quote)}`, said = laterLine(mark, later);
  if (said) return `${name}는 ${said}`;
  if (mark.state === "removed") return `${name}는 대표가 예약을 거뒀다. 하지 않는다`;
  if (mark.missed && mark.state === "done") return `${name}는 놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다`;
  if (mark.missed) return `${name}는 예약으로 따로 잡았다가 놓쳤다. 대표가 지금 하라고 한 글이 있을 때만 한다`;
  return mark.state === "done" ? `${name}는 예약으로 이미 들어갔다. 다시 하지 않는다` : `${name}는 예약으로 따로 잡았다. 지금 하지 않는다`;
}
/** 예약한 시각에 들어온 글이라는 한 줄. 그 글은 예약할 때 쓴 말 그대로라, 이 줄이 없으면 '내일 9시에'를 지금부터 내일로 읽는다. */
function dueLine(db: Database, mark: Mark, messageId: string): string {
  const { due_at, time_zone } = db.query<{ due_at: number; time_zone: string }, [string]>("SELECT r.due_at, s.time_zone FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE r.message_id = ?").get(messageId)!;
  return `예약한 시각 ${stampText(due_at, time_zone)}이 되어 서버가 넣은 글이다. 글 속의 내일·9시 같은 말은 그 시각을 가리킨다. ${mark.state === "removed" ? "대표가 그 뒤 이 예약을 지웠다" : "더 기다리지 않고 지금 할 일이다"}`;
}

/** 이 글에서 예약으로 따로 잡은 말. 글 전체를 예약한 것은 뺀다. now 는 놓치거나 지운 뒤 대표가 다시 말해, 이 글의 요청에서 지금 다룰 것이다. */
export function scheduledParts(db: Database, messageId: string): { range: Range; title: string; now: boolean }[] {
  const message = has(db) ? db.query<Said, [string]>("SELECT id, body FROM messages WHERE id = ?").get(messageId) : null;
  const parts = message ? liveOrigins(db, message).filter(mark => mark.part) : [];
  if (!parts.length) return [];
  const cited = citedWith(db, messageId);
  return parts.flatMap(mark => { const range = findQuote(message!.body, mark.quote); return range ? [{ range, title: mark.title, now: after(db, mark, cited).length > 0 }] : []; });
}
/** 예약으로 따로 잡은 말을 뺀 나머지. 예약과 상관없는 글이면 그대로다. */
export function withoutScheduled(db: Database, message: Said): string {
  let text = message.body;
  for (const { range } of scheduledParts(db, message.id).sort((a, b) => b.range.start - a.range.start)) text = `${text.slice(0, range.start)}${text.slice(Math.min(range.end, text.length))}`;
  return text.trim();
}
/**
 * 이미 넘긴 요청의 원래 글 가운데 PM 에게 다시 실을 것: 예약을 놓치거나 지운 뒤에 쓴 글(added)로 지금 하라고 한 것이다. PM 이 앞서 받은 글에는 '지금 하지 않는다'가 적혀 있다.
 * 놓친 한 번 예약은 그 글로 끝낼 때(놓침에서 끝남으로) 한 번이다.
 */
export function revived<T extends Cited>(db: Database, sources: readonly T[], added: readonly T[], finished: readonly string[] = []): T[] {
  if (!has(db) || !added.length && !finished.length) return [];
  return sources.filter(source => !added.includes(source) && !scheduledRun(db, source.id) && liveOrigins(db, source).some(mark => finished.includes(mark.scheduleId) || mark.state !== "done" && after(db, mark, added).length > 0));
}

/** 예약으로 들어온 글의 원래 글들(근거로 적은 차례). 원래 글이 하나이고 예약한 말이 그 전체면 같은 글이라 싣지 않는다. */
export function originTexts(db: Database, scheduleId: string): OriginText[] {
  const found = db.query<{ id: string; text: string; at: string; quote: string }, [string]>(`SELECT m.id, m.body AS text, m.at, s.quote FROM schedules s, json_each(s.source_ids_json) j JOIN messages m ON m.id = j.value WHERE s.id = ? ORDER BY j.key`).all(scheduleId);
  if (found.length === 1 && !isPart(found[0]!.text, found[0]!.quote)) return [];
  return found.map(({ id, text, at }) => ({ id, text, at }));
}

/** 예약할 때 근거로 든 대표 글의 번호. */
const originIds = (db: Database, scheduleId: string): string[] => db.query<{ id: string }, [string]>("SELECT j.value AS id FROM schedules s, json_each(s.source_ids_json) j WHERE s.id = ? ORDER BY j.key").all(scheduleId).map(row => row.id);

/** 대표 글로 근거를 만드는 하나뿐인 자리. cited 는 그 글에서 인용한 말이다(없으면 글 전체). */
export function ownerMessageSource(db: Database, message: { id: string; body: string; at: string }, cited?: string): QuoteSource {
  const suggestion = suggestionReply(db, message.id), mark = markOf(db, message, cited);
  const nod = suggestion ? null : briefingNod(db, message.id, message.body);
  const source: QuoteSource = { id: message.id, text: message.body, at: message.at, ...(suggestion ? { suggestion, limit: suggestionLimit(suggestion) } : nod ? { briefingNod: nod, limit: BRIEFING_NOD_LIMIT } : {}) };
  if (!mark) return source;
  const { scheduleId, title: _title, since: _since, turnMissed: _turn, ...scheduled } = mark, run = mark.as === "run", later = run ? [] : after(db, mark, citedWith(db, message.id));
  // 예약한 부분보다 넓게 인용했으면 어느 부분의 말인지 적는다.
  const wider = mark.part && !!cited && quotePlaces(cited, mark.quote).length > 0 && isPart(cited, mark.quote);
  const limit = wider ? partLine(mark, later) : limitOf(mark, later), origin = run ? originTexts(db, scheduleId) : [];
  return { ...source, scheduled, ...(run ? { due: dueLine(db, mark, message.id) } : {}), ...(limit ? { limit } : {}), ...(origin.length ? { origin } : {}) };
}

/** PM 에게 넘기는 대표 글들에 예약의 표시와, 비서의 제안에 답한 글이면 그 물음을, 아침 브리핑에 한 맞장구면 그 한계를, 답장이면 어느 글에 단 것인지를 단다(제안의 답이면 물음이 이미 있어 달지 않는다). 어느 것과도 상관없는 글은 받은 그대로다. */
export function requestSources<T extends RequestSource>(db: Database, sources: readonly T[]): T[] {
  const running = new Set(sources.flatMap(source => scheduledRun(db, source.id)?.scheduleId ?? []));
  return sources.map(plain => {
    const suggestion = suggestionReply(db, plain.id);
    const quoted = suggestion ? null : quoteNote(db, plain.id), said = quoted ? { ...plain, quoted } : plain;
    const source = suggestion ? { ...plain, answers: suggestionAnswers(suggestion) } : briefingNod(db, plain.id, plain.body) ? { ...said, limit: BRIEFING_NOD_LIMIT } : said;
    const run = scheduledRun(db, source.id), all = run ? marks(db, source) : liveOrigins(db, source);
    if (!all.length) return source;
    if (run) {
      const limit = limitOf(all[0]!, []), origin = originTexts(db, run.scheduleId);
      // 0.5.1: 예약할 때 쓴 글이 답장이었으면 그것도 함께(들어온 글 자체는 답장이 아니다). 원래 글이 여럿이면 어느 글의 줄인지 적는다.
      const replied = originIds(db, run.scheduleId).flatMap((id, _, ids) => { const note = quoteNote(db, id); return note ? [ids.length > 1 ? `#${id} ${note}` : note] : []; });
      return { ...source, ...(replied.length ? { quoted: replied.join("\n") } : {}), due: dueLine(db, all[0]!, source.id), ...(limit ? { limit } : {}), ...(origin.length ? { origin } : {}) };
    }
    const cited = [...new Map([...citedWith(db, source.id), ...sources].filter(m => m.id !== source.id).map(m => [m.id, m])).values()].sort((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""));
    // 그 예약으로 들어온 글이 함께 실렸으면 지금 할 일은 그 글이다.
    const line = (mark: Mark) => running.has(mark.scheduleId) ? `${mark.part ? `이 글의 ${bracketed(mark.quote)}는 ` : ""}함께 실린 예약 글의 원래 글이다`
      : mark.part ? partLine(mark, after(db, mark, cited)) : limitOf(mark, after(db, mark, cited))!;
    const whole = all.filter(mark => !mark.part);
    return { ...source, ...(whole.length ? { limit: line(whole[0]!) } : {}), ...(all.some(mark => mark.part) ? { notes: all.filter(mark => mark.part).map(line) } : {}) };
  });
}
