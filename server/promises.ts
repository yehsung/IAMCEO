// 0.4.0 약속 챙기기: "견적서는 내가 금요일까지 보내 줄게"처럼 대표가 스스로 하겠다고 한 일을, 대표가 좋다고 한 때만 알려 드린다. 달력과 메일은 보지 않는다.
// 1. 비서가 schedule 의 offer 를 부르면 서버가 근거를 확인하고 비서의 답 끝에 물음과 단추 둘을 단다. 아직 예약하지 않는다. 한 글에서 한 번만 묻는다.
// 2. 대표가 좋다고 하면 서버가 예약을 만든다. 때가 되면 대표의 말을 다시 넣지 않고(그 말은 비서가 할 일이 아니다) 비서 이름으로 알리기만 한다.
// 3. 그날이 지나면 했는지 한 번 묻는다. 그 뒤로는 묻지 않는다.
// 답은 다른 일의 허락이 아니다: 제안의 답과 같은 길(opener-consent.ts suggestionReply)로 가린다. AI 는 1 에서만 부르고 2·3 의 글은 서버가 쓴다.
import type { Delivery, Member, Message, Schedule } from "../shared/types.ts";
import { langsParam, mustRender, textRef, type ServerTextRef } from "../shared/server-text.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { newId } from "./db.ts";
import { bracketed, formatSystem, normalizeSpace } from "./delivery-text.ts";
import { askedWords, lastSaidBefore, openerStays, SAID_FRESH_MS, type SuggestionAnswer } from "./opener-consent.ts";
import { nodToOffer, promiseNod } from "./owner-nods.ts";
import { closePromise, daysSaid, promiseOf, promiseRows, sameDeed, savePromise, saysDone, saysNotYet, saysWillDo, type PromiseFacts, type PromiseKind, type PromiseRow } from "./promise-book.ts";
import { ownerWordsStay } from "./recall-cuts.ts";
import { scheduledRun, spokenNow } from "./schedule-consent.ts";
import { addDays, dayText, deedName, inSentence, localAt, momentText, resolveDay, zonedToUtc } from "./schedule-time.ts";
import { basisOf, createSchedule, maySchedule, promisesOn, requireFresh, saySchedule, titleFrom, type ScheduleOfferArgs } from "./schedule-tool.ts";
import { SCHEDULE_TITLE_MAX, schedules } from "./schedules.ts";
import { clipLine } from "./secretary-book.ts";
import { isOwnerChat } from "./secretary-conversation.ts";
import { ApiError, type Store } from "./store.ts";
import { langFor } from "./talk-lang.ts";
import { quotedId } from "./message-quote.ts";
import type { Answered } from "./suggestions.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

const MINUTE = 60_000, HOUR = 3_600_000, DAY = 24 * HOUR;
const DEFAULT_TIME = "09:00";
/** 알릴 때까지 이만큼은 남아야 묻는다. */
const AHEAD_MS = 10 * MINUTE;
/** 하루로 정해지지 않는 말('다음 주')이면 이 안의 날만 받는다. */
const VAGUE_DAYS = 62;
/** 두 번 잇따라 마다했거나 답이 없었으면 이만큼 묻지 않는다. */
const REST_MS = 14 * DAY;
/** '보냈어', '아직'은 무엇에 한 말인지 드러나 이 안이면 답으로 본다. 맞장구('네')는 제안처럼 30분(SAID_FRESH_MS)이다. */
const TOLD_MS = 12 * HOUR;
/** 했는지 묻는 것은 그날부터 이만큼, 이 시각 사이에만 한다. */
const ASK_DONE_MS = 3 * DAY, ASK_HOURS = ["08:00", "21:00"] as const;

interface Asking { title: string; body: string; choices_json: string | null }
/** 대표의 답을 기다리는 글인가: 단추가 있거나 물음표로 끝난다. */
const asks = (row: Asking): boolean => !!row.choices_json && row.choices_json !== "[]" || /[?？][^\p{L}\p{N}]*$/u.test((row.body || row.title).trim());
/** 글 어디에든 물음이 있는가. */
const QUESTION = /[?？](?![\p{L}\p{N}=&/])|까요[\s.!~]*$/mu;

// ---- 묻기 ----
export interface Offer { facts: PromiseFacts; key: string }
const refuse = (code: "promise_not_said" | "promise_day_unclear" | "promise_asked" | "promise_other_question", more: string): ApiError =>
  new ApiError(409, `${ERROR_CODES[code].ko}. ${more} 대표에게 남긴 글은 없습니다. 하던 답을 그대로 하고, 약속 이야기는 더 하지 않습니다`, code);

/** 물어도 되는지 확인하고 물음을 짓는다. 아무것도 적지 않는다. */
export function prepareOffer(store: Store, member: Member, a: ScheduleOfferArgs): Offer {
  if (!promisesOn(store, member)) throw new ApiError(409, ERROR_CODES.promise_off.ko, "promise_off");
  const book = schedules(store), now = book.now(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone, { projectId } = member;
  const extra = (["repeat", "in_minutes", "weekdays", "month_day", "schedule_id"] as const).filter(name => a[name] !== undefined && !(name === "repeat" && a.repeat === "once"));
  if (extra.length) throw new ApiError(400, `offer 에는 ${extra.join("·")} 를 쓰지 않습니다. 한 번 알릴 날(day)과 시각(time)만 줍니다`, "schedule_time_invalid");
  // 다른 물음과 함께 물으면 '네'가 어느 것의 답인지 알 수 없다.
  if (QUESTION.test(a.reply ?? "")) throw refuse("promise_other_question", "reply 에 물음이 있습니다. 물어야 할 것이면 그것만 묻습니다.");
  const { sources, quote } = basisOf(store, projectId, a.source_message_ids ?? [], a.user_quote ?? ""), base = sources[0]!, title = titleFrom(a.title ?? "");
  // 영어로 한 약속은 영어로 묻는다.
  const lang = langFor(store, base.body), render = (ref: ServerTextRef) => mustRender(ref, lang);
  requireFresh([base], now);
  if (!saysWillDo(quote)) throw refuse("promise_not_said", "user_quote 에 대표가 스스로 하겠다고 한 말('…할게', '…하겠다')이 있어야 합니다. 시킨 일이면 request 로 넘깁니다.");
  const time = a.time ?? DEFAULT_TIME, date = resolveDay((a.day ?? "").trim().toLowerCase(), now, zone, time), at = date && /^\d\d:\d\d$/.test(time) ? zonedToUtc(date, time, zone) : NaN;
  if (!date || Number.isNaN(at)) throw new ApiError(400, "알릴 날(day)을 읽을 수 없습니다. today · tomorrow · mon…sun · next-mon…next-sun · YYYY-MM-DD 로 주세요", "schedule_time_invalid");
  const { exact, vague } = daysSaid(sources.map(m => m.body).join("\n"), Date.parse(base.at), zone), today = localAt(now, zone).date;
  if (exact.size ? !exact.has(date) : !(vague && date > today && date <= addDays(today, VAGUE_DAYS)))
    throw refuse("promise_day_unclear", exact.size ? `대표가 말한 날은 ${[...exact].sort().join(", ")} 입니다. 그 날로 한 번만 다시 부르거나 묻지 않고 넘어갑니다.` : "언제까지인지 말하지 않았으면 묻지 않습니다.");
  if (at - now < AHEAD_MS) throw new ApiError(400, "그 시각은 이미 지났거나 곧입니다. 그날의 더 늦은 시각을 time 으로 주거나 묻지 않고 넘어갑니다", "schedule_past");
  const asked = promiseRows(store.db, "project_id = ? AND kind = 'promise' ORDER BY created_at DESC, rowid DESC LIMIT 50", projectId), deed = { title, quote };
  const twin = asked.find(row => row.key === base.id || row.facts.when.date === date && sameDeed(row.facts, deed));
  if (twin) throw refuse("promise_asked", `같은 약속은 다시 묻지 않습니다: ${bracketed(twin.facts.title)}.`);
  // 대표가 이미 그날 알려 달라고 한 일이면 알림이 둘이 된다.
  if (book.list(projectId).some(s => s.date === date && ASKS_REMINDER.test(s.quote) && sameDeed(s, deed))) throw refuse("promise_asked", "그날 알려 드릴 예약이 이미 있습니다.");
  if (store.db.query("SELECT 1 FROM schedules WHERE project_id = ? AND state <> 'removed' AND EXISTS (SELECT 1 FROM json_each(source_ids_json) j WHERE j.value = ?) LIMIT 1").get(projectId, base.id)) throw refuse("promise_asked", "그 글로 잡은 예약이 이미 있습니다.");
  // 대표의 마지막 글 뒤에 비서가 이미 다른 것을 물었다.
  const wrote = store.db.query<{ at: string | null }, [string]>("SELECT MAX(at) AS at FROM messages WHERE project_id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL").get(projectId)?.at ?? base.at;
  if (store.db.query<Asking, [string, string, string]>(`SELECT title, body, choices_json FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} AND at >= ?`).all(projectId, member.id, wrote).some(asks)) throw refuse("promise_other_question", "방금 대표에게 물은 것의 답을 기다립니다.");
  const [last, before] = asked, shrugged = (row: PromiseRow | undefined) => !!row && (row.answer === null || row.answer === "no");
  if (shrugged(last) && shrugged(before) && now - last!.createdAt < REST_MS) throw refuse("promise_asked", "최근 두 번 마다했거나 답이 없어 당분간 묻지 않습니다.");
  if (book.full(projectId)) throw refuse("promise_asked", "예약이 가득 찼습니다.");
  const choices = (["opener.promise_yes", "opener.promise_no"] as const).map(code => render(textRef(code)));
  return { key: base.id, facts: { signal: "promise", question: render(textRef("opener.promise", { title: langsParam(deedName(title), title), when: inSentence(momentText(at, now, zone, lang), lang) })), choices, title, base: base.id, quote, when: { repeat: "once", date, time } } };
}
const ASKS_REMINDER = /알려|알림|말해|말씀|\bremind|\btell me\b/i;

/**
 * 이 턴의 대표 글에 스스로 하겠다는 약속과 날이 있는데 아직 묻지 않았으면, 물으라고 비서에게 알리는 말. 덧붙임이나 결재 답을 먼저 처리하면 비서가 거기서 턴을 마치고 묻는 것을 빠뜨린다.
 * 약속인지는 비서가 읽고 정한다. 물을 수 없는 때(이미 물었거나 다른 물음이 있을 때)면 null 이다. answered 는 이 턴에 대표에게 이미 답했는가.
 */
export function promiseHint(store: Store, member: Member, deliveries: readonly Delivery[], answered: boolean): string | null {
  if (!promisesOn(store, member)) return null;
  const now = schedules(store).now(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const d of deliveries) {
    const message = isOwnerChat(d) ? store.getMessage(d.refId!) : null;
    if (!message || scheduledRun(store.db, message.id)) continue;
    // 날이 다른 문장에 있으면 시킨 일의 기한일 수 있다('금요일까지 고쳐 줘. 사진은 내가 줄게').
    for (const said of message.body.split(/(?<=[.!~\n])\s+|\n+/).map(part => part.trim()).filter(part => part && !/[?？]/.test(part) && saysWillDo(part))) {
      for (const day of [...daysSaid(said, Date.parse(message.at), zone).exact].sort()) {
        const offer = { action: "offer" as const, title: clipLine(said, SCHEDULE_TITLE_MAX), source_message_ids: [message.id], user_quote: said, day };
        try { prepareOffer(store, member, offer); } catch (e) { if (e instanceof ApiError) continue; throw e; }
        return `아직 끝내지 않는다. 대표 글에 스스로 하겠다는 말 ${bracketed(said)}이 있는데 그날 다시 말씀드릴지 묻지 않았다. 대표가 직접 할 일이면 남은 도구를 부른 뒤 마지막에 \`schedule\` ${JSON.stringify({ ...offer, title: "할 일만 짧게", ...(answered ? {} : { reply: "대표에게 할 답" }) })}를 부른다. ${answered ? "대표에게는 이미 답했으니 reply 는 비운다. " : ""}대표가 할 일이 아니면 부르지 않는다`;
      }
    }
  }
  return null;
}

/** 물은 것을 적는다. 물은 글을 남긴 거래 안에서 부른다. */
export function saveAsked(store: Store, projectId: string, kind: PromiseKind, key: string, facts: PromiseFacts, messageId: string, now: number): void {
  store.db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, message_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?)")
    .run(newId("op_"), projectId, kind, key, facts.when.date, JSON.stringify(facts), messageId, now, now);
}
/** 물음 아래 줄. 옛 앱은 단추를 모른다(새 앱은 숨긴다). */
export const withChoices = (store: Store, { question, choices }: PromiseFacts): string => `${question}\n${mustRender(textRef("chat.secretary_choices_fallback", { choices: choices.join(" · ") }), langFor(store, question))}`;

// ---- 답 ----
/** 잊으라고 한 약속의 물음인가. 때가 돼도 알리지 않으므로(reminderDue) 좋다고 해도 알림을 만들지 않는다. */
const isHidden = (store: Store, row: PromiseRow): boolean => !!row.messageId && !openerStays(store.db, row.messageId);
const HIDDEN_PROMISE = "대표가 잊으라고 한 말이 든 물음이다. 알림을 원하면 무엇을 언제 알릴지 다시 말해 달라고 한다";
/** 이 대표 글이 약속 물음의 답이면 적고, 비서에게 가는 글에 붙일 줄을 준다. 바로 앞 비서 글이 그 물음일 때, 또는 그 뒤에 비서가 다른 것을 묻지 않았고 알려 드릴지 물은 단추를 눌렀을 때다('했어요'는 흔한 말이라 바로 앞의 물음에만 답이다). 0.5.1: 답장이면 가리킨 글이 그 물음일 때만이고, 사이에 다른 글이 있어도 된다. */
export function takePromiseAnswer(store: Store, message: Message, now: number): Answered | null {
  const words = normalizeSpace(message.body), noFile = !message.attachments.length && !message.contextFileId, said = lastSaidBefore(store.db, message.id);
  const direct = said ? promiseRows(store.db, "message_id = ? LIMIT 1", said.id)[0] : undefined;
  const quoted = !!quotedId(store.db, message.id);
  if (quoted && !direct) return null;
  const other = said && !direct && store.db.query<Asking, [string]>("SELECT title, body, choices_json FROM messages WHERE id = ?").get(said.id);
  const row = direct ?? (noFile && !(other && asks(other)) ? promiseRows(store.db, "project_id = ? AND kind = 'promise' AND (answer IS NULL OR answer = 'said') AND created_at > ? ORDER BY created_at DESC, rowid DESC LIMIT 5", message.projectId, now - 2 * DAY).find(row => row.facts.choices.includes(words)) : undefined);
  if (!row) return said && other && !asks(other) && !store.getMessage(said.id)?.decisionId ? maybeMeant(store, message, now) : null;
  const { facts } = row, pressed = noFile ? facts.choices.indexOf(words) : -1, hidden = isHidden(store, row), asked = `약속 물음 ${askedWords({ question: facts.question, hidden })}`;
  const between = !quoted && !!said && !!store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL AND id <> ? AND at > ? AND at <= ?${spokenNow(store.db)} LIMIT 1`).get(message.projectId, message.id, said.at, message.at);
  const late = Date.parse(message.at) - Date.parse(said?.at ?? message.at), alone = noFile && !between;
  const told = alone && late <= TOLD_MS && row.kind === "promise_done" ? saysDone(words) ? "yes" : saysNotYet(words) ? "no" : null : null, nod = told ?? (alone && late <= SAID_FRESH_MS ? (row.kind === "promise" ? promiseNod : nodToOffer)(message.body) : null);
  const answer: SuggestionAnswer = pressed === 0 || pressed < 0 && nod === "yes" ? "yes" : pressed === 1 || nod === "no" ? "no" : "said";
  // 답한 뒤에 덧붙인 글은 대표가 제 말로 쓴 것이다. 단추를 또 눌렀거나 마음을 바꾼 것만 본다.
  if (row.answer !== null && row.answer !== "said" && answer === "said") return null;
  if (row.answer !== answer) store.db.query("UPDATE secretary_openers SET answer = ?, answer_message_id = ?, updated_at = ? WHERE id = ?").run(answer, message.id, now, row.id);
  const note = (text: string): Answered => ({ answer, line: `\n[서버가 붙임, 대표 말 아님] ${text}` });
  if (answer === "said") return note(`${quoted ? "대표가 답장한" : "바로 앞"} 비서 글은 ${asked}이다. 이 글이 그 답인지는 글을 읽고 정한다. ${row.kind === "promise" ? notYet(store, row) : ""}다른 때에 알려 달라고 하면 그 말을 근거로 \`schedule\`의 create 를 쓴다.`);
  if (row.kind === "promise_done") {
    if (answer === "yes" && facts.scheduleId) closePromise(store.db, facts.scheduleId, now);
    return note(answer === "yes" ? `${asked}에 대표가 했다고 답했다. 그것을 기다리던 일이 있으면 이어서 하고, 없으면 한 문장만 답한다. 다른 결재나 다른 일의 답이 아니다.`
      : `${asked}에 대표가 아직이라고 답했다. 알겠다고 한 문장만 답하고 다시 묻지 않는다. 또 알려 달라고 하면 그 말을 근거로 \`schedule\`의 create 를 쓴다.`);
  }
  if (answer === "no") {
    // 좋다고 했다가 마음을 바꿨으면 만든 예약을 거둔다. 대표가 이 물음에 한 말이라 다시 묻지 않는다.
    if (facts.scheduleId) { closePromise(store.db, facts.scheduleId, now); schedules(store).remove(facts.scheduleId); }
    return note(`${asked}에 대표가 괜찮다고 답했다. ${facts.scheduleId ? "만들어 둔 알림은 서버가 지웠다. " : ""}예약하지 않는다. 알겠다고 한 문장만 답하고 다시 묻지 않는다.`);
  }
  return note(remind(store, message, row, asked, now));
}
/** 서버가 답을 정하지 못한 때 늘 알린다. 이 말이 없으면 비서는 이미 예약된 줄 알고 약속만 한다. */
function notYet(store: Store, row: PromiseRow): string {
  const { facts } = row, live = facts.scheduleId ? schedules(store).get(facts.scheduleId) : null;
  if (live && live.state !== "removed") return "그 알림은 이미 예약돼 있다. ";
  if (isHidden(store, row)) return `서버는 예약하지 않았다. ${HIDDEN_PROMISE}. `;
  return `서버는 아직 예약하지 않았다. 좋다는 답이면 이 글과 #${facts.base} 를 근거로 그날(${facts.when.date} ${facts.when.time}) \`schedule\`의 create 를 먼저 쓴다. 쓰기 전에는 예약했다거나 알려 드리겠다고 하지 않는다. `;
}
/** 물은 뒤 비서가 다른 소식(결재 이야기가 아닌)을 전했고, 대표가 좋다고만 했다. 어느 말의 답인지 서버는 정하지 않는다: 아직 예약하지 않았다는 것만 알린다. */
function maybeMeant(store: Store, message: Message, now: number): Answered | null {
  if (message.attachments.length || message.contextFileId || promiseNod(message.body) !== "yes") return null;
  const row = promiseRows(store.db, "project_id = ? AND kind = 'promise' AND answer IS NULL AND created_at > ? ORDER BY created_at DESC, rowid DESC LIMIT 1", message.projectId, now - SAID_FRESH_MS)[0];
  if (!row) return null;
  store.db.query("UPDATE secretary_openers SET answer = 'said', answer_message_id = ?, updated_at = ? WHERE id = ?").run(message.id, now, row.id);
  return { answer: "said", line: `\n[서버가 붙임, 대표 말 아님] 앞서 물은 약속 물음 ${askedWords({ question: row.facts.question, hidden: isHidden(store, row) })}에 아직 답이 없다. 이 글이 그 답인지, 그 뒤에 전한 소식에 대한 말인지는 글을 읽고 정한다. ${notYet(store, row)}` };
}
/** 좋다고 했다: 서버가 예약을 만든다. 비서가 옮겨 적으며 때가 달라지지 않는다. */
function remind(store: Store, message: Message, row: PromiseRow, asked: string, now: number): string {
  const { facts } = row, secretary = store.getSecretary(message.projectId), book = schedules(store);
  const live = facts.scheduleId ? book.get(facts.scheduleId) : null;
  if (live && live.state !== "removed") return `${asked}에 이미 좋다고 답해 알림이 있다. 또 만들지 않는다. 다른 결재나 다른 일의 답이 아니다.`;
  if (isHidden(store, row)) return `${asked}에 대표가 좋다고 답했지만 서버가 알림을 만들지 않았다. ${HIDDEN_PROMISE}.`;
  try {
    if (!secretary || !maySchedule(store, secretary)) throw new ApiError(409, "예약 기능이 꺼져 있습니다", "schedule_past");
    const { schedule, existing } = createSchedule(store, { projectId: message.projectId, createdBy: secretary.id, title: facts.title, sourceIds: [facts.base], quote: facts.quote, when: facts.when, answered: true, reminder: true });
    // 대표가 그 사이 같은 말로 예약을 만들었으면 그 예약대로 둔다.
    if (!existing) savePromise(store.db, row, { scheduleId: schedule.id, closed: undefined }, now);
    return `${asked}에 대표가 좋다고 답해 서버가 알림을 예약했다. 결과를 그대로 말한다: ${bracketed(reminderSay(store, schedule))}. \`schedule\`을 또 부르지 않는다. 다른 결재나 다른 일의 답이 아니다.`;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    return `${asked}에 대표가 좋다고 답했지만 서버가 알림을 만들지 못했다: ${e.message}. 그 까닭을 알려 주고, 원하면 다른 때를 말해 달라고 한다.`;
  }
}
export const reminderSay = (store: Store, schedule: Schedule): string => saySchedule(store, { ...schedule, reminder: true });

// ---- 때가 됐을 때(schedule-runs.ts 가 부른다) ----
/** 약속을 알리는 예약인가. 아니면 null 이고, 알릴 것이 없으면(잊으라고 했거나 날이 지났거나 이미 했다) text 가 null 이다. */
export function reminderDue(store: Store, schedule: Schedule, due: number, now: number): { text: ServerTextRef | null; note: string } | null {
  const row = promiseOf(store.db, schedule.id);
  if (!row) return null;
  const today = localAt(now, schedule.timeZone).date, day = row.facts.when.date;
  if (row.facts.closed || localAt(due, schedule.timeZone).date !== today || !ownerWordsStay(store, row.projectId, row.facts.base, row.facts.quote)) return { text: null, note: "" };
  return { text: textRef("chat.promise_due", { title: langsParam(deedName(schedule.title), schedule.title), day: langsParam(day === today ? "오늘" : `${dayText(day, today, "ko", false)}에`, day === today ? "today" : `on ${dayText(day, today, "en", false)}`) }),
    note: `대표가 스스로 하겠다고 한 일 ${bracketed(schedule.title)}을 알려 드렸다(예약 #${schedule.id}). 네가 할 일이 아니다. 대표가 했다고 하거나 그만둔다고 하면 schedule 의 finish 로 끝낸다. 했는지는 서버가 한 번 물으니 먼저 묻지 않는다.` };
}

// ---- 지난 뒤 한 번 ----
/** 알린 다음 날 같은 시각부터, 비서가 쉬고 대표의 답을 기다리는 말이 없을 때 한 번 묻는다. 물었으면 참. */
export function askDone(store: Store, secretary: Member, now: number): boolean {
  const { projectId } = secretary;
  if (!promisesOn(store, secretary)) return false;
  for (const row of promiseRows(store.db, "project_id = ? AND kind = 'promise' AND answer = 'yes' AND json_extract(facts_json, '$.scheduleId') IS NOT NULL AND json_extract(facts_json, '$.closed') IS NULL ORDER BY created_at", projectId)) {
    const schedule = schedules(store).get(row.facts.scheduleId!), last = schedule.lastRun;
    if (schedule.state !== "done" || !last || promiseRows(store.db, "project_id = ? AND kind = 'promise_done' AND key = ? LIMIT 1", projectId, row.key).length) continue;
    const zone = schedule.timeZone, ran = localAt(Date.parse(last.dueAt), zone), from = zonedToUtc(addDays(ran.date > row.facts.when.date ? ran.date : row.facts.when.date, 1), ran.time, zone), { time } = localAt(now, zone);
    if (now < from || now - from > ASK_DONE_MS || time < ASK_HOURS[0] || time >= ASK_HOURS[1]) continue;
    if (!ownerWordsStay(store, projectId, row.facts.base, row.facts.quote) || !quietChat(store, secretary)) continue;
    const facts: PromiseFacts = { ...row.facts, signal: "promise_done", question: store.renderText(textRef("opener.promise_done", { title: langsParam(deedName(schedule.title), schedule.title) })), choices: (["opener.promise_done_yes", "opener.promise_done_no"] as const).map(code => store.renderText(textRef(code))) };
    store.transaction(() => {
      const message = store.createMessage({ projectId, memberId: secretary.id, who: secretary.name, kind: "알림", choices: facts.choices, body: withChoices(store, facts) });
      saveAsked(store, projectId, "promise_done", row.key, facts, message.id, now);
      store.enqueue({ projectId, memberId: secretary.id, kind: "system", wake: false, text: formatSystem(`네 이름으로 대표에게 물었다: ${bracketed(facts.question)}. 답하면 그 글에 할 일이 붙어 온다. 답이 없어도 다시 묻지 않는다.`) });
    });
    return true;
  }
  return false;
}
/** 대표가 답하지 않은 비서의 물음도, 비서가 답하지 않은 대표의 글도 없는가. */
function quietChat(store: Store, secretary: Member): boolean {
  const last = store.db.query<Asking & { mine: number }, [string, string]>(`SELECT mine, title, body, choices_json FROM messages WHERE project_id = ? AND channel IS NULL AND (mine = 1 AND target_member_id IS NULL OR member_id = ?) AND ${NOT_AI_NOTICE} ORDER BY at DESC, rowid DESC LIMIT 1`).get(secretary.projectId, secretary.id);
  return !last || !last.mine && !asks(last);
}
