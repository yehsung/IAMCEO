// 0.4.0 비서와 본사 AI 의 도구 schedule: 대표가 나중에 하거나 되풀이하라고 한 말을 예약한다. 근거인 대표 글을 확인하는 곳이다.
// - createSchedule 은 서버도 부른다: 대표가 '매일 해 드릴까요?'에 좋다고 답한 때처럼 AI 를 거치지 않고 예약을 만들 때.
// - 때가 되면 실행하는 일은 schedule-runs.ts, 표는 schedules.ts.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Member, Message, Schedule, ScheduleWhen } from "../shared/types.ts";
import { findQuote, type Range } from "./checks/pieces.ts";
import { RISKY_DECISION } from "./decision-items.ts";
import { bracketed, formatSystem, normalizeQuote, normalizeSpace, quotedInline, quoteMatches } from "./delivery-text.ts";
import { mayFirstTalk } from "./first-talk.ts";
import { skipScheduled } from "./flows/checks.ts";
import { hqSecretaryOn } from "./hq-secretary.ts";
import { mayRemember } from "./owner-memory-read.ts";
import { promiseNod } from "./owner-nods.ts";
import { notesOn } from "./project-notes.ts";
import { mayRecall } from "./recall-may.ts";
import { flowOn, V040_READY } from "./project-flow.ts";
import { adoptPromise, closePromise } from "./promise-book.ts";
import { ownerWrote } from "./review-notes.ts";
import { scheduledMark, scheduledRun } from "./schedule-consent.ts";
import { requireHalf } from "./schedule-hour.ts";
import { describeWhen, isTime, localAt, momentText, resolveDay } from "./schedule-time.ts";
import { ScheduleRefused, SCHEDULE_TITLE_MAX, schedules } from "./schedules.ts";
import { CLOSED_STAGES, secretaryBook } from "./secretary-book.ts";
import { ApiError, type AppliedConfig, type Store } from "./store.ts";
import { langFor } from "./talk-lang.ts";
import { oneLineProblem } from "./text.ts";

/** 근거인 대표 글 가운데 하나는 이 안에 쓴 것이어야 한다. */
const SOURCE_FRESH_MS = 12 * 3_600_000;
const SOURCES_MAX = 3, QUOTE_MAX = 2_000, LEFT_MAX = 1_000, LIST_MAX = 20;

/** 이 직원이 예약 도구를 받는가. */
export function maySchedule(store: Store, member: Pick<Member, "kind" | "projectId">): boolean {
  return V040_READY.schedules && (member.kind === "secretary" ? store.secretaryModeOn(member.projectId) : member.kind === "root" && hqSecretaryOn(store));
}

/** 이 비서가 대표의 약속을 챙기는가(promises.ts). 찾기(recall)와 함께 켜지고, 대표가 제안을 그만 받겠다고 했으면 묻지 않는다. 이미 좋다고 한 알림은 그래도 간다. */
export const promisesOn = (store: Store, member: Pick<Member, "kind" | "projectId">): boolean =>
  member.kind === "secretary" && mayRecall(store, member) && maySchedule(store, member) && flowOn(store, member.projectId, "suggestions");

/** 이 세션이 띄울 때 알아야 하는 말하는 법과 도구(AppliedConfig.talkRole). */
export function talkRoleOf(store: Store, member: Pick<Member, "kind" | "projectId">): AppliedConfig["talkRole"] {
  const talks = member.kind === "root" ? hqSecretaryOn(store) ? V040_READY.schedules ? "hq" : "hq_only" : null : maySchedule(store, member) ? "secretary" : null;
  return [talks, mayRemember(store, member) ? "memory" : null, mayFirstTalk(store, member) ? "first_talk" : null, mayRecall(store, member) ? "recall" : null, notesOn(store, member) ? "notes" : null, promisesOn(store, member) ? "promises" : null].filter(Boolean).join("+") || undefined;
}

export const SCHEDULE_DESCRIPTION = [
  "대표가 나중에 하거나 되풀이하라고 한 일을 예약한다. 때가 되면 서버가 대표의 그 말을 새 대표 글로 다시 넣는다. 그때 처리하면 되니 지금 `request`로 넘기지 않는다.",
  "한 글에 결재 답이나 지금 할 일이 함께 있으면 이 도구를 먼저 부르고 나머지를 처리한다. 그래야 예약한 말이 다른 직원에게 지금 할 일로 가지 않는다.",
  "`user_quote`에는 예약할 부분의 대표 원문을 그대로 넣는다. \"단, …일 때만\", \"…는 하지 마\" 같은 조건과 금지는 빼지 않는다. 할 일이 앞 글에 있으면(\"그거 내일 해 줘\") 그 글의 번호도 넣는다. 되물어 시각을 받았으면 두 글의 번호를 모두 `source_message_ids`에 넣고 할 일이 적힌 글을 앞에 둔다.",
  "날짜는 셈하지 말고 `day`에 `tomorrow`·`mon`·`next-mon`처럼 대표가 말한 그대로 준다. 시각이 없거나 오전·오후가 헷갈리면 만들지 말고 한 번 묻는다.",
  "결과의 `say`는 서버가 확인한 시각이다. 대표에게 그대로 말한다.",
  "결과에 `left`가 있으면 인용에서 빠진 대표 말이다. 이 예약의 조건이면 `remove`하고 넓게 다시 만든다.",
  "놓친 예약을 대표가 지금 하라고 해서 네가 직접 처리하면 `finish`로 끝낸다. `request`로 넘기면 서버가 끝낸다.",
  "하루에 여러 번 되풀이하는 예약은 없다. 그렇게 말하면 안 된다고 하고 하루 한 번을 권한다.",
  "대표가 스스로 예약하라고 하지 않은 일은 만들지 않는다.",
].join("\n");

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const ScheduleSchema = z.strictObject({
  action: z.enum(["create", "list", "update", "pause", "resume", "remove", "finish"]),
  schedule_id: z.string().max(100).optional().describe("list·create 밖에서는 꼭"),
  title: z.string().max(400).optional().describe(`할 일만 짧게(${SCHEDULE_TITLE_MAX}자까지). 시각은 넣지 않는다. create 에는 꼭`),
  source_message_ids: z.array(z.string().max(100)).max(SOURCES_MAX).optional().describe(`그렇게 말한 대표 글 번호 1~${SOURCES_MAX}개. list 밖에서는 꼭`),
  user_quote: z.string().max(QUOTE_MAX * 2).optional().describe("대표 원문 그대로. list 밖에서는 꼭"),
  repeat: z.enum(["once", "daily", "weekdays", "weekly", "monthly"]).optional().describe("생략하면 once"),
  day: z.string().max(20).optional().describe("once: today · tomorrow · mon…sun · next-mon…next-sun · YYYY-MM-DD"),
  in_minutes: z.number().int().min(1).max(10_080).optional().describe("once: day·time 대신 몇 분 뒤"),
  weekdays: z.array(z.enum(DAYS)).max(7).optional().describe("weekly: mon…sun"),
  month_day: z.number().int().min(1).max(31).optional().describe("monthly: 1~31. 말일은 31"),
  time: z.string().max(5).optional().describe("HH:MM, 24시간"),
});
export type ScheduleToolArgs = z.output<typeof ScheduleSchema>;

/** 약속도 챙기는 비서(promises.ts promisesOn)의 판. 그 밖에는 위의 것을 글자 그대로 준다. */
export const SCHEDULE_OFFER_DESCRIPTION = `${SCHEDULE_DESCRIPTION}\n${[
  "`offer`: 대표가 스스로 하겠다고 한 일에 날짜가 있을 때 다시 말씀드릴지 묻는다. 예약은 대표가 좋다고 한 뒤에 서버가 만든다. 다른 도구를 다 부른 뒤 그 턴의 마지막에 부르고, 대표에게 할 답은 `reply`에 넣는다. `title`, `source_message_ids`, `user_quote`, `day`, `reply`를 한 번에 모두 준다. 서버가 그 끝에 물음을 붙여 보내므로 턴 끝에 글을 더 쓰지 않는다.",
  "시킨 일, 날짜 없는 말, 이미 끝낸 일에는 `offer`를 쓰지 않는다. 다른 것을 물어야 하는 턴에도 쓰지 않는다. 거절되면 묻지 않고 넘어간다.",
  "목록에 `reminder`가 있는 예약은 대표가 할 일을 알리기만 한다. 대표가 했다고 하거나 그만둔다고 하면 `finish`로 끝낸다.",
].join("\n")}`;
export const ScheduleOfferSchema = ScheduleSchema.extend({
  action: z.enum(["create", "list", "update", "pause", "resume", "remove", "finish", "offer"]),
  day: ScheduleSchema.shape.day.describe("once·offer: today · tomorrow · mon…sun · next-mon…next-sun · YYYY-MM-DD"),
  time: ScheduleSchema.shape.time.describe("HH:MM, 24시간. offer 는 생략하면 09:00"),
  reply: z.string().max(4_000).optional().describe("offer: 대표 글에 대한 네 답. 물음이 있으면 거절된다"),
});
export type ScheduleOfferArgs = z.output<typeof ScheduleOfferSchema>;

// ---- 근거 ----
interface Basis { /** 인용한 말이 든 글이 첫째다. */ sources: Message[]; /** 대표 글에 있는 그대로의 말. */ quote: string; /** 그 글에서 인용하지 않은 나머지. */ left: string }

const leftOf = (body: string, said: Range): string => {
  const rest = normalizeSpace(`${body.slice(0, said.start)} ${body.slice(said.end)}`);
  return /[\p{L}\p{N}]/u.test(rest) ? rest.replace(/^[\s.,!?;·…]+/, "") : "";
};
export function basisOf(store: Store, projectId: string, ids: readonly string[], rawQuote: string): Basis {
  const wanted = [...new Set(ids.map(id => id.trim().replace(/^#/, "")).filter(Boolean))], raw = rawQuote.trim();
  if (!wanted.length || wanted.length > SOURCES_MAX) throw new ApiError(400, `대표 글 번호(source_message_ids)를 1~${SOURCES_MAX}개 주세요`, "request_sources_invalid");
  if (raw.length < 2 || raw.length > QUOTE_MAX) throw new ApiError(400, `user_quote 에 대표 원문을 2~${QUOTE_MAX}자로 그대로 주세요`, "item_quote_missing");
  const sources = wanted.map(id => {
    const message = store.getMessage(id);
    if (!message || message.projectId !== projectId || !message.mine || message.channel === "team" || !message.body.trim() && !message.attachments.length) throw new ApiError(400, `이 프로젝트에서 대표가 너에게 쓴 글이 아닙니다: ${id}`, "request_source_not_owner");
    if (!message.body.trim()) throw new ApiError(400, `글 없이 첨부만 보낸 글입니다. 언제 무엇을 하라는 것인지 대표에게 물으세요: ${id}`, "request_source_not_owner");
    if (scheduledRun(store.db, id)) throw new ApiError(409, "예약으로 들어온 글로는 예약을 만들거나 고칠 수 없습니다. 지금 할 일만 합니다", "schedule_from_run");
    return message;
  });
  const writer = (said: string) => said ? sources.find(m => ownerWrote(store.db, m, text => quoteMatches(text, said))) : undefined;
  let quote = normalizeQuote(raw), first = writer(quote);
  // 두 글의 말을 한 줄로 이어 댔다('내일 재 볼게 / 저녁 6시에 알려 줘'). 토막이 모두 대표의 말 그대로면 가장 나중 글의 토막을 근거로 쓴다.
  if (!first && sources.length > 1) {
    const parts = raw.split(/\s*\n\s*|\s+\/\s+/).map(normalizeQuote).filter(Boolean).map(said => ({ said, by: writer(said) }));
    const last = parts.every(part => part.by && part.said.length > 1) ? parts.reduce<(typeof parts)[number] | undefined>((late, part) => late && late.by!.at > part.by!.at ? late : part, undefined) : undefined;
    if (last) { quote = last.said; first = last.by; }
  }
  if (!first) throw new ApiError(400, "user_quote 를 그 대표 글에서 찾지 못했습니다. 고치거나 요약하지 말고 그대로 주세요", "item_quote_missing");
  const place = findQuote(first.body, quote);
  return { sources: [first, ...sources.filter(m => m !== first)], quote: place ? first.body.slice(place.start, place.end).trim() : quote, left: place ? leftOf(first.body, place) : "" };
}
export function requireFresh(sources: readonly Message[], now: number): void {
  if (sources.some(m => now - Date.parse(m.at) <= SOURCE_FRESH_MS)) return;
  throw new ApiError(409, "12시간 안에 대표가 한 말로만 예약을 만들거나 고칠 수 있습니다. 대표에게 다시 물으세요", "schedule_source_stale");
}
/** 저장하는 쪽의 거절을 도구가 답할 수 있는 오류로. */
function guarded<T>(work: () => T): T {
  try { return work(); } catch (e) { throw e instanceof ScheduleRefused ? new ApiError(e.status, e.message, e.code) : e; }
}

// ---- 만들기 ----
export interface CreateSchedule {
  projectId: string; createdBy: string; title: string;
  sourceIds: readonly string[]; quote: string;
  when: ScheduleWhen;
  /** 같은 부름을 알아보는 시각. 받은 그대로 준다(셈한 값이면 '30분 뒤에'를 1분 뒤 다시 부를 때 달라진다). 없으면 when. */
  asked?: unknown;
  /** 대표가 방금 좋다고 답했다: 근거 글이 12시간보다 오래돼도 된다. */
  answered?: boolean;
  /** '30분 뒤에'처럼 지금부터 얼마 뒤로 잡았다. */
  inMinutes?: boolean;
  /** 되풀이의 첫 실행을 내일부터로 한다. */
  fromTomorrow?: boolean;
  /** 대표가 스스로 할 일을 알리기만 한다(promises.ts). 다른 직원이 하지 말아야 할 일이 아니다. */
  reminder?: boolean;
}
/** 대표의 말을 확인하고 예약을 만든다. 같은 부름이면 있는 것을 돌려준다. 같은 글의 겹치는 말로 같은 때에 잡은 예약이 있으면 그것이고, 이번 말이 더 넓으면 그 예약의 말을 넓힌다(widened). 그 글로 이미 맡긴 일이나 답한 결재가 있으면 그 글을 받은 직원에게 예약한 말은 지금 하지 않는다고 알린다. */
export function createSchedule(store: Store, input: CreateSchedule): { schedule: Schedule; existing: boolean; widened: boolean; left: string } {
  const book = schedules(store);
  return guarded(() => store.transaction(() => {
    const { sources, quote, left } = basisOf(store, input.projectId, input.sourceIds, input.quote);
    if (!input.answered) requireFresh(sources, book.now());
    const createKey = createHash("sha256").update(JSON.stringify([sources[0]!.id, normalizeQuote(quote), input.asked ?? input.when])).digest("hex");
    const same = book.sameCall(input.projectId, createKey);
    if (same) return { schedule: same, existing: true, widened: false, left };
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, twin = book.twin({ projectId: input.projectId, quote, when: input.when, timeZone }, sources[0]!, input.inMinutes);
    if (twin) {
      const { body } = sources[0]!, said = findQuote(body, quote)!, kept = findQuote(body, twin.quote)!, span = { start: Math.min(said.start, kept.start), end: Math.max(said.end, kept.end) };
      const widened = said.start < kept.start || said.end > kept.end;
      const schedule = widened ? book.widen(twin.id, body.slice(span.start, span.end).trim(), sources.map(m => m.id)) : twin;
      if (widened) tellHandedOver(store, schedule, sources);
      return { schedule, existing: true, widened, left: leftOf(body, span) };
    }
    if (book.full(input.projectId)) throw new ScheduleRefused("schedule_limit", 409);
    const schedule = book.insert({ projectId: input.projectId, title: input.title, quote, sourceIds: sources.map(m => m.id), when: input.when, timeZone,
      createKey, createdBy: input.createdBy, fromTomorrow: input.fromTomorrow });
    if (!input.reminder) tellHandedOver(store, schedule, sources);
    return { schedule, existing: false, widened: false, left };
  }));
}
/** 섞인 글을 request 로 먼저 넘겼거나, 그 글로 결재에 먼저 답했다. 예약한 말까지 받은 직원에게 지금 할 일이 아니라고 알린다(깨우지 않는다). */
function tellHandedOver(store: Store, schedule: Schedule, sources: readonly Message[]): void {
  const book = secretaryBook(store), told = new Set<string>();
  const tell = (memberId: string | null | undefined, where: string) => {
    if (!memberId || told.has(memberId) || !store.getMember(memberId)) return;
    told.add(memberId);
    store.enqueue({ projectId: schedule.projectId, memberId, kind: "system", wake: false, refId: schedule.id, text: formatSystem(`${where} 말 가운데 ${bracketed(schedule.quote)}는 예약으로 따로 잡았습니다. `
      + `다음은 ${momentText(Date.parse(schedule.nextAt!), schedules(store).now(), schedule.timeZone, "ko", false)}(${schedule.timeZone})이고, 그때까지 이 일은 하지 않습니다.`) });
  };
  for (const source of sources) {
    skipScheduled(store, source.id);
    const id = book.requestIdContaining(schedule.projectId, source.id), request = id ? book.request(id) : null;
    if (request && !CLOSED_STAGES.has(request.stage)) tell(store.db.query<{ pm_id: string | null }, [string]>("SELECT pm_id FROM owner_requests WHERE id = ?").get(request.id)?.pm_id, `대표가 맡긴 요청 #${request.id} 의`);
    for (const decision of store.decisionsAnsweredFrom(schedule.projectId, source.id)) {
      const conductor = store.getConductor(schedule.projectId)?.id, where = `결재 #${decision.id} '${quotedInline(decision.title)}'의 답으로 전한 대표`;
      // 목록 결재의 물은 직원은 항목마다 인용한 말만 받는다. 예약한 말이 거기 들었을 때만 알린다. PM 이 받은 글에는 대표 글이 실려 있다.
      const heard = !decision.items || decision.items.some(({ answer }) => answer?.sourceMessageId === source.id && scheduledMark(store.db, source.id, answer.quote ?? ""));
      if (heard) tell((decision.memberId && store.getMember(decision.memberId) ? decision.memberId : null) ?? conductor, where);
      tell(conductor, where);
    }
  }
}

// ---- 도구 ----
const need = <T>(value: T | undefined, name: string): T => {
  if (value === undefined || value === "") throw new ApiError(400, `${name} 이(가) 필요합니다`, "schedule_time_invalid");
  return value;
};
/** 되풀이의 모양. 거절 글과 맞는 모양의 예가 함께 쓴다. */
export const REPEAT_SHAPES = '매주는 day 대신 "repeat":"weekly","weekdays":["mon"], 매월은 day 대신 "repeat":"monthly","month_day":1(말일은 31)로 줍니다. 하루에 여러 번은 없으니 하루 한 번을 권합니다';
const LAST_DAY = /^(?:-1|last(?:[ _-]?day.*)?|end(?:[ _-]?of[ _-]?month)?|month[ _-]?end|eom|말일|마지막\s*날)$/i;
/** 뜻이 하나뿐인데 모양만 다른 인자를 맞춘다: 매월의 day·"last"·-1·"31", 매주의 day "mon", "9:00". 뜻을 알 수 없으면 그대로 두어 거절되게 한다. */
export function looseSchedule(raw: Record<string, unknown>): Record<string, unknown> {
  const a = { ...raw }, text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  // 이름만 다르게 적은 예약 번호.
  if (a.schedule_id === undefined && /^#?sch_/.test(text(a.id)) && a.action !== "create") { a.schedule_id = text(a.id); delete a.id; }
  if (/^\d:\d\d$/.test(text(a.time))) a.time = `0${text(a.time)}`;
  if (a.repeat === "monthly") {
    const date = (value: unknown) => { const said = text(value); return LAST_DAY.test(said) ? 31 : /^\d{1,2}일?$/.test(said) ? parseInt(said, 10) : null; };
    const given = date(a.month_day), day = date(a.day);
    if (given !== null) a.month_day = given;
    if (day !== null && (a.month_day === undefined || a.month_day === day)) { a.month_day = day; delete a.day; }
  }
  if (a.repeat === "weekly") {
    const name = (value: unknown) => { const said = text(value).toLowerCase(), short = said.slice(0, 3); return (DAYS as readonly string[]).includes(short) && /^(?:mon|tue|wed|thu|fri|sat|sun)(?:day|s|sday|nesday|rs|rsday|urday)?$/.test(said) ? short : null; };
    if (typeof a.weekdays === "string") a.weekdays = a.weekdays.split(/[\s,]+/).filter(Boolean);
    if (Array.isArray(a.weekdays)) a.weekdays = a.weekdays.map(day => name(day) ?? day);
    if (name(a.day) && (a.weekdays === undefined || Array.isArray(a.weekdays) && !a.weekdays.length)) { a.weekdays = [name(a.day)]; delete a.day; }
  }
  return a;
}
/** 도구의 시각 인자를 저장할 모양으로. before 를 주면 말하지 않은 칸은 그대로 둔다(고치기). */
function whenFrom(a: ScheduleToolArgs, now: number, zone: string, before?: Schedule): ScheduleWhen {
  const repeat = a.repeat ?? (a.in_minutes !== undefined ? "once" : before?.repeat ?? "once");
  // 맞지 않는 칸을 말없이 버리면 비서는 그대로 된 줄 안다.
  if (a.weekdays?.length && repeat !== "weekly") throw new ApiError(400, "weekdays 는 매주 예약에만 씁니다. 그 요일마다면 repeat 를 weekly 로, 그 요일 한 번이면 day 로 주세요", "schedule_time_invalid");
  if (a.month_day !== undefined && repeat !== "monthly") throw new ApiError(400, "month_day 는 매월 예약에만 씁니다. 매월이면 repeat 를 monthly 로, 그날 한 번이면 day 로 주세요", "schedule_time_invalid");
  if (a.in_minutes !== undefined) {
    if (repeat !== "once" || a.day !== undefined || a.time !== undefined) throw new ApiError(400, "in_minutes 는 한 번 예약에서 day·time 대신 씁니다", "schedule_time_invalid");
    return { repeat, ...localAt(now + a.in_minutes * 60_000, zone) };
  }
  const time = need(a.time ?? before?.time, "time(HH:MM, 24시간. 대표가 시각을 말하지 않았으면 물으세요)");
  if (!isTime(time)) throw new ApiError(400, `time 을 읽을 수 없습니다: ${time}. HH:MM(24시간)으로 주세요`, "schedule_time_invalid");
  if (repeat === "once") {
    const date = a.day !== undefined ? resolveDay(a.day.trim().toLowerCase(), now, zone, time) : need(before?.date, "day(today · tomorrow · mon · next-mon · YYYY-MM-DD)");
    if (!date) throw new ApiError(400, `day 를 읽을 수 없습니다: ${a.day}. today · tomorrow · mon…sun · next-mon…next-sun · YYYY-MM-DD 로 주세요`, "schedule_time_invalid");
    return { repeat, date, time };
  }
  if (a.day !== undefined) throw new ApiError(400, `day 는 한 번 예약에만 씁니다. ${REPEAT_SHAPES}`, "schedule_time_invalid");
  if (repeat === "weekly") return { repeat, weekdays: a.weekdays?.length ? a.weekdays.map(day => DAYS.indexOf(day) + 1) : need(before?.weekdays, "weekdays"), time };
  if (repeat === "monthly") return { repeat, monthDay: need(a.month_day ?? before?.monthDay, "month_day"), time };
  return { repeat, time };
}
/** 일을 시킨 것이 아니라 그때 알려만 달라는 말인가. 남에게 알리거나, 다른 일을 하고 나서 알려 달라는 것은 할 일이다. */
const TELL_ME = /(?:알려|말해|얘기해|이야기해|일러|상기시켜|리마인드\s*해)\s*(?:줘|주|달|줄)|\bremind me\b/i, TELLS_OTHERS = /(?<![나저])(?:에게|한테|께)(?=\s)|(?<=[가-힣])들에게/, TELLS = /알려|말해|얘기해|이야기해/;
/** 대표가 그 사람에게 할 일을 알려 달라는 말('교수님께 메일 보내라고 알려 줘'). 여럿에게('직원들에게 …')는 남에게 알리라는 말이 많아 넣지 않는다. */
const MY_DEED = /[^\s들](?:에게|한테|께)\s[^.!?\n]*(?:보내|드리|돌려주|갚|(?:전화|연락|답장|문자|메일|입금|송금|부탁|사과|전달)하|물어보)(?:라고|야\s*한다고)\s/;
/** '-고'나 '-서'로 끝나지만 한 일이 아니라 물건의 이름인 말('재고 세라고 알려 줘', '견적서 보내라고 알려 줘'). */
const THING = /(?:재|광|창|냉장|금|차|원|잔|경|신|참|최|권|입|출)고$|(?:에|안내|명세)서$/;
/** 앞말을 물리거나 까닭을 대는 말이라 일을 하고 나서라는 뜻이 아닌 것('아침 말고 저녁에 알려 줘', '바쁠 거라서 저녁에 알려 줘'). '골라서'는 일이다. */
const JOINS = /(?:말|아니|그리)고$|(?:거|이|니)라서$|^그래서$/;
/** 어떤 일을 하고 나서 알려 달라는 말인가('주문을 세고 알려 줘', '정리해서 알려 줘'). '-서'는 앞 글자가 받침 없이 ㅏㅐㅓㅔㅕㅘㅙㅝ 로 끝날 때만 풀이말이다. */
function afterWork(quote: string): boolean {
  return quote.split(/[.!?\n]/).some(line => [...line.matchAll(/([가-힣]+)\s+/g)].some(({ 0: all, 1: word = "", index }) => {
    if (THING.test(word) || JOINS.test(word) || !TELLS.test(line.slice(index + all.length))) return false;
    if (/[^라다자냐]고$/.test(word)) return true;
    const before = /[가-힣]서$/.test(word) ? word.charCodeAt(word.length - 2) - 0xac00 : -1;
    return before >= 0 && before % 28 === 0 && [0, 1, 4, 5, 6, 9, 10, 14].includes(Math.floor(before / 28) % 21);
  }));
}
/** 비서에게 일을 시키는 말. */
const ORDERS = /줘|주세요|주라|(?:해|하)라(?![고는])|시켜|하세요|\bplease\b/i;
const onlyTells = (quote: string): boolean => TELL_ME.test(quote) && (!TELLS_OTHERS.test(quote) || MY_DEED.test(quote)) && !afterWork(quote);
/** 예약을 확인하는 말. 켜져 있어 다음 시각이 있는 예약에만 쓴다. */
export const saySchedule = (store: Store, s: Schedule, now = schedules(store).now()): string =>
  describeWhen(s, Date.parse(s.nextAt!), now, langFor(store, s.quote), { title: s.title, reminder: s.reminder || onlyTells(s.quote) });

export function titleFrom(raw: string): string {
  const title = normalizeSpace(raw), problem = title ? oneLineProblem(title, SCHEDULE_TITLE_MAX) : "비어 있습니다";
  if (problem) throw new ApiError(400, `title 이 잘못되었습니다: ${problem}`, "invalid_body");
  return title;
}

export function runSchedule(store: Store, member: Member, a: ScheduleToolArgs): string {
  const book = schedules(store), now = book.now(), lang = store.reportLang();
  const at = (s: Schedule) => s.nextAt === null ? null : momentText(Date.parse(s.nextAt), now, s.timeZone, lang);
  const brief = (s: Schedule) => ({ id: s.id, title: s.title, repeat: s.repeat, next: at(s) });
  const say = (s: Schedule) => saySchedule(store, s, now);
  if (a.action === "list") {
    const all = book.list(member.projectId);
    return JSON.stringify({ schedules: all.slice(0, LIST_MAX).map(s => ({ ...brief(s), state: s.state, source: `#${s.sourceMessageId}`, ...(s.weekdays ? { weekdays: s.weekdays.map(day => DAYS[day - 1]) } : {}), ...(s.monthDay ? { month_day: s.monthDay } : {}), ...(s.reminder ? { reminder: true } : {}),
      ...(s.state === "missed" && s.lastRun ? { missed: momentText(Date.parse(s.lastRun.dueAt), now, s.timeZone, lang) } : {}) })), ...(all.length > LIST_MAX ? { more: all.length - LIST_MAX } : {}) });
  }
  const ids = a.source_message_ids ?? [], quote = a.user_quote ?? "";
  if (a.action === "create") {
    const title = titleFrom(a.title ?? ""), zone = Intl.DateTimeFormat().resolvedOptions().timeZone, when = whenFrom(a, now, zone);
    if (a.in_minutes === undefined) requireHalf(store, basisOf(store, member.projectId, ids, quote).sources, when, now, zone);
    const { schedule: made, existing, widened, left } = createSchedule(store, { projectId: member.projectId, createdBy: member.id, title, sourceIds: ids, quote, inMinutes: a.in_minutes !== undefined,
      when, asked: [a.repeat ?? "once", a.day ?? null, a.in_minutes ?? null, a.weekdays ?? null, a.month_day ?? null, a.time ?? null] });
    if (!existing) adoptPromise(store.db, made, ids.map(id => id.trim().replace(/^#/, "")), ORDERS.test(made.quote) && !onlyTells(made.quote) && promiseNod(made.quote) !== "yes", now);
    const schedule = existing ? made : book.get(made.id);
    const risky = schedule.repeat !== "once" && RISKY_DECISION.test(`${schedule.quote} ${schedule.title}`);
    return JSON.stringify({ schedule: brief(schedule), ...(schedule.state === "active" ? { say: say(schedule) } : { state: schedule.state }), ...(left ? { left: left.length > LEFT_MAX ? `${left.slice(0, LEFT_MAX)}…` : left } : {}),
      ...(risky || widened ? { note: [...(widened ? ["같은 때로 잡아 둔 이 예약의 말을 넓혔다. 예약은 하나이니 지우지 않는다."] : []), ...(risky ? ["배포·삭제처럼 되돌리기 어려운 일은 때마다 결재로 확인받는다고 함께 말한다."] : [])].join(" ") } : {}), ...(existing ? { existing: true } : {}) });
  }
  return guarded(() => store.transaction(() => {
    const id = (a.schedule_id ?? "").trim().replace(/^#/, ""), before = id ? book.get(id) : null;
    if (!before || before.projectId !== member.projectId) throw new ScheduleRefused("schedule_not_found", 404);
    const { sources } = basisOf(store, member.projectId, ids, quote);
    requireFresh(sources, now);
    // 대표가 스스로 할 일을 알리는 예약은 언제든 끝낸다: 했다고 했거나 그만두겠다고 했다. 지난 뒤에 묻지 않는다.
    if ((a.action === "finish" || a.action === "remove") && closePromise(store.db, id, now)) return JSON.stringify({ schedule: brief(book.remove(id).schedule), done: true });
    if (a.action === "finish") {
      if (before.state !== "missed") throw new ScheduleRefused("schedule_not_missed", 409);
      const missedAt = Date.parse(before.lastRun?.at ?? before.updatedAt);
      if (!sources.some(m => Date.parse(m.at) > missedAt)) throw new ApiError(409, "놓친 뒤에 대표가 지금 하라고 한 글이 근거여야 합니다", "schedule_source_stale");
      return JSON.stringify({ schedule: brief(book.finish(id)), done: true });
    }
    if (before.state === "done" || before.state === "removed") {
      if (a.action === "remove") return JSON.stringify({ schedule: brief(before), state: before.state });
      throw new ApiError(409, "이미 끝났거나 지운 예약입니다. 필요하면 새로 만듭니다", "schedule_changed");
    }
    let result: { schedule: Schedule; changed: boolean; retimed?: boolean };
    if (a.action === "remove") result = book.remove(id);
    else if (a.action === "update") {
      const retime = [a.repeat, a.day, a.in_minutes, a.weekdays, a.month_day, a.time].some(value => value !== undefined);
      if (!retime && a.title === undefined) throw new ApiError(400, "고칠 시각이나 제목을 주세요. 할 일을 바꾸려면 지우고 새로 만듭니다", "invalid_body");
      if (a.title !== undefined) book.rename(id, titleFrom(a.title));
      const named = book.get(id);
      result = retime ? book.change(id, { expectedRevision: named.revision, when: whenFrom(a, now, before.timeZone, before) }) : { schedule: named, changed: false };
    } else result = book.change(id, { expectedRevision: before.revision, state: a.action === "pause" ? "paused" : "active" });
    if (result.changed) book.tellAppChange(result.schedule, !!result.retimed, true);
    return JSON.stringify({ schedule: brief(result.schedule), ...(result.schedule.state === "active" ? { say: say(result.schedule) } : { state: result.schedule.state }) });
  }));
}
