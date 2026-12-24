// 0.4.0: 대표 글이 무엇의 허락인지 가린다. 대표 글을 다른 일의 근거(QuoteSource)로 만드는 자리는 ownerMessageSource 하나뿐이다
// (tests/schedule-consent.test.ts 가 다른 곳에서 직접 만들지 않는지 본다). 근거의 한계를 더 가리려면 여기서 limit 을 채운다.
//
// 예약에서 허락은 그 시각에 서버가 넣은 글(run)뿐이다. 예약할 때 쓴 원래 글(origin)의 예약한 부분은 시각 전에도, 지운 뒤에도, 실행한 뒤에도 허락이 아니다.
// 되풀이로 들어온 글은 배포·삭제 같은 일의 허락이 되지 않는다. SQL 만 쓰고 다른 흐름을 부르지 않는다. store.ts 가 이 파일을 부르므로 Store 를 쓰지 않는다.
import type { Database } from "bun:sqlite";
import { findQuote, letters, quotePlaces, type Range } from "./checks/pieces.ts";
import { bracketed, type OriginText, type QuoteSource, type RequestSource, type ScheduledMark } from "./delivery-text.ts";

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

interface Row { id: string; quote: string; state: string; ever_repeat: number; sent: number }
type Said = { id: string; body: string };
type Mark = ScheduledMark & { scheduleId: string };

const overlap = (a: Range, b: Range) => a.start < b.end && b.start < a.end;
/** quote 가 body 의 일부인가. 못 찾으면 전체로 본다. 부호만 남으면 전체다. */
function isPart(body: string, quote: string): boolean {
  const place = findQuote(body, quote);
  return !!place && letters(body.slice(0, place.start)) + letters(body.slice(place.end)) > 0;
}

/** 이 대표 글을 원래 글로 둔 예약들. 기다리는 것, 지운 것, 끝난 것 차례다. */
function origins(db: Database, message: Said): Mark[] {
  if (!has(db)) return [];
  return db.query<Row, [string, string]>(`SELECT s.id, s.quote, s.state, s.ever_repeat, EXISTS (SELECT 1 FROM schedule_runs r WHERE r.schedule_id = s.id AND r.outcome = 'sent') AS sent FROM schedules s
    WHERE s.project_id = (SELECT project_id FROM messages WHERE id = ?) AND EXISTS (SELECT 1 FROM json_each(s.source_ids_json) j WHERE j.value = ?)
    ORDER BY CASE s.state WHEN 'removed' THEN 1 WHEN 'done' THEN 2 ELSE 0 END, s.created_at, s.id`).all(message.id, message.id)
    .map(row => ({ scheduleId: row.id, as: "origin", repeat: !!row.ever_repeat, state: row.state === "removed" || row.state === "done" ? row.state : "waiting", quote: row.quote, sent: !!row.sent,
      missed: row.state === "missed" || row.state === "done" && !row.sent, part: isPart(message.body, row.quote) }));
}

function marks(db: Database, message: Said): Mark[] {
  const run = scheduledRun(db, message.id);
  if (!run) return origins(db, message);
  const { state, quote } = db.query<{ state: string; quote: string }, [string]>("SELECT state, quote FROM schedules WHERE id = ?").get(run.scheduleId)!;
  return [{ scheduleId: run.scheduleId, as: "run", repeat: run.repeat, state: state === "removed" || state === "done" ? state : "waiting", quote, sent: true, missed: false, part: false }];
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

const NOT_ALLOWED = "배포·푸시·삭제·결제·발송·공개의 허락이 아니다";
/** 이 글이 지금 할 일의 허락이 아닌 까닭. 한 번 예약으로 들어온 글은 허락이라 null 이다. */
function limitOf(mark: ScheduledMark): string | null {
  if (mark.as === "run") return mark.repeat ? `되풀이 예약의 글이다. ${NOT_ALLOWED}` : null;
  if (mark.state === "removed") return "대표가 거둔 예약이다. 하지 않는다";
  if (mark.missed) return mark.state === "done" ? "놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다" : "놓친 예약의 원래 글이다. 대표가 지금 하라고 한 글이 있을 때만 한다";
  if (mark.state === "done") return "이미 들어간 예약의 원래 글이다. 허락은 예약한 시각에 들어온 글에 있다";
  return mark.repeat && mark.sent ? `되풀이 예약의 원래 글이다. 예약한 시각에 들어온 일일 때만 한다. ${NOT_ALLOWED}` : "아직 시각이 되지 않은 예약이다. 지금 하지 않는다";
}
/** PM 에게 가는 원문이 예약한 부분과 다른 말을 함께 담았을 때, 예약한 부분에 붙이는 한 줄. */
function partLine(mark: ScheduledMark): string {
  const name = `이 글의 ${bracketed(mark.quote)}`;
  if (mark.state === "removed") return `${name}는 대표가 예약을 거뒀다. 하지 않는다`;
  if (mark.missed) return mark.state === "done" ? `${name}는 놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다` : `${name}는 예약으로 따로 잡았다가 놓쳤다. 대표가 지금 하라고 한 글이 있을 때만 한다`;
  return mark.state === "done" ? `${name}는 예약으로 이미 들어갔다. 다시 하지 않는다` : `${name}는 예약으로 따로 잡았다. 지금 하지 않는다`;
}

/** 이 글에서 예약으로 따로 잡은 말의 자리. 글 전체를 예약한 것은 뺀다. */
export function scheduledParts(db: Database, messageId: string): Range[] {
  const message = has(db) ? db.query<Said, [string]>("SELECT id, body FROM messages WHERE id = ?").get(messageId) : null;
  return message ? origins(db, message).filter(mark => mark.part).flatMap(mark => findQuote(message.body, mark.quote) ?? []) : [];
}

/** 예약으로 들어온 글의 원래 글들(근거로 적은 차례). 원래 글이 하나이고 예약한 말이 그 전체면 같은 글이라 싣지 않는다. */
export function originTexts(db: Database, scheduleId: string): OriginText[] {
  const found = db.query<{ id: string; text: string; at: string; quote: string }, [string]>(`SELECT m.id, m.body AS text, m.at, s.quote FROM schedules s, json_each(s.source_ids_json) j JOIN messages m ON m.id = j.value WHERE s.id = ? ORDER BY j.key`).all(scheduleId);
  if (found.length === 1 && !isPart(found[0]!.text, found[0]!.quote)) return [];
  return found.map(({ id, text, at }) => ({ id, text, at }));
}

/** 대표 글로 근거를 만드는 하나뿐인 자리. cited 는 그 글에서 인용한 말이다(없으면 글 전체). */
export function ownerMessageSource(db: Database, message: { id: string; body: string; at: string }, cited?: string): QuoteSource {
  const source: QuoteSource = { id: message.id, text: message.body, at: message.at };
  const mark = markOf(db, message, cited);
  if (!mark) return source;
  const { scheduleId, ...scheduled } = mark, limit = limitOf(mark), origin = mark.as === "run" ? originTexts(db, scheduleId) : [];
  return { ...source, scheduled, ...(limit ? { limit } : {}), ...(origin.length ? { origin } : {}) };
}

/** PM 에게 넘기는 대표 글들에 예약의 표시를 단다. 예약과 상관없는 글은 받은 그대로다. */
export function requestSources<T extends RequestSource>(db: Database, sources: readonly T[]): T[] {
  const running = new Set(sources.flatMap(source => scheduledRun(db, source.id)?.scheduleId ?? []));
  return sources.map(source => {
    const all = marks(db, source);
    if (!all.length) return source;
    if (all[0]!.as === "run") {
      const limit = limitOf(all[0]!), origin = originTexts(db, all[0]!.scheduleId);
      return { ...source, ...(limit ? { limit } : {}), ...(origin.length ? { origin } : {}) };
    }
    // 그 예약으로 들어온 글이 함께 실렸으면 지금 할 일은 그 글이다.
    const line = (mark: Mark) => running.has(mark.scheduleId) ? `${mark.part ? `이 글의 ${bracketed(mark.quote)}는 ` : ""}함께 실린 예약 글의 원래 글이다` : mark.part ? partLine(mark) : limitOf(mark)!;
    const whole = all.filter(mark => !mark.part);
    return { ...source, ...(whole.length ? { limit: line(whole[0]!) } : {}), ...(all.some(mark => mark.part) ? { notes: all.filter(mark => mark.part).map(line) } : {}) };
  });
}
