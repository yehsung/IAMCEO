// 0.4.0 먼저 제안하기: 비서가 대표와 이야기하던 끝에 한 가지를 먼저 묻는다. AI 를 부르지 않는다. 신호는 opener-signals.ts 가 기록에서 고르고, 서버가 비서 이름으로 물음을 남긴다.
// - 대표가 본 물음, 적어 둔 물음(facts_json), PM 에게 가는 물음이 같다. 답하기 전에는 아무것도 시작하지 않는다.
// - 답은 물은 일 하나의 허락이다. 다른 일의 근거로 쓰는 자리는 opener-consent.ts suggestionReply 로 가린다.
import { createHash } from "node:crypto";
import type { Member, Message, OwnerRequest, ScheduleWhen } from "../shared/types.ts";
import { textRef } from "../shared/server-text.ts";
import { newId } from "./db.ts";
import { bracketed, formatSystem, normalizeSpace } from "./delivery-text.ts";
import { askedWords, askStays, briefings, lastSaidBefore, suggestionReply, type OfferSignal, type SuggestionAnswer, type SuggestionReply } from "./opener-consent.ts";
import { quotedId } from "./message-quote.ts";
import { quietFor, repeatedAsk, stuckTimes, teamRests, unmerged, type SignalPort } from "./opener-signals.ts";
import { nodToOffer } from "./owner-nods.ts";
import { projectFlows } from "./project-flow.ts";
import { spokenNow } from "./schedule-consent.ts";
import { clockText, everyText, localAt, stampText } from "./schedule-time.ts";
import { createSchedule, maySchedule, saySchedule } from "./schedule-tool.ts";
import { schedules } from "./schedules.ts";
import { CONFIRM_FRESH_MS } from "./secretary-asked.ts";
import { clipLine, secretaryBook } from "./secretary-book.ts";
import { ApiError, type Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

const MINUTE = 60_000, DAY = 86_400_000;
/** 대표가 이 안에 말했을 때만 묻는다. 자리에 없는 대표에게는 제안하지 않는다. */
const HERE_MS = 15 * MINUTE;
/** 비서가 답한 뒤 이만큼은 기다린다. */
const AFTER_REPLY_MS = MINUTE;
/** 마다했거나 답이 없었으면 같은 종류를 쉬는 날. 두 번 잇따르면 뒤의 것. */
const REST_DAYS = [7, 30] as const;
const TITLE_MAX = 40;

export interface SuggestionFacts {
  /** 대표가 본 물음 그대로. */
  question: string;
  signal: OfferSignal;
  /** 단추 글 셋: 그렇게 해 줘, 괜찮아, 제안 그만 받기. */
  choices: string[];
  /** 물은 요청과, 그때 그 요청의 상태를 가리키는 값(답할 때 사정이 바뀌었는지 견준다). */
  requestId?: string; mark?: string;
  /** repeat: 예약의 근거로 삼을 대표 글과 때. */
  base?: string; when?: ScheduleWhen;
}
interface Clock { now: number; awakeSince: number; zone: string }
type Row = { id: string; key: string; state: string; facts_json: string; message_id: string | null; answer: SuggestionAnswer | null; answer_message_id: string | null; created_at: number };
const rows = (store: Store, projectId: string, where: string, ...params: (string | number)[]): Row[] =>
  store.db.query<Row, (string | number)[]>(`SELECT id, key, state, facts_json, message_id, answer, answer_message_id, created_at FROM secretary_openers WHERE kind = 'suggestion' AND project_id = ? AND ${where}`).all(projectId, ...params);
const factsOf = (row: Row): SuggestionFacts => JSON.parse(row.facts_json) as SuggestionFacts;
const markOf = (signal: OfferSignal, request: OwnerRequest): string => signal === "stuck" ? request.stageAt : request.updatedAt;

// ---- 묻기 ----
interface Found { key: string; facts: Omit<SuggestionFacts, "question" | "choices">; question: string }

/** 지금 물어도 되면 하나를 묻는다. 물었으면 참. */
export function suggest(port: SignalPort, secretary: Member, clock: Clock): boolean {
  const { store } = port;
  if (!goodMoment(store, secretary, clock)) return false;
  const found = find(port, secretary, clock);
  if (!found) return false;
  const choices = (["opener.choice_yes", "opener.choice_no", "opener.choice_stop"] as const).map(code => store.renderText(textRef(code)));
  const facts: SuggestionFacts = { ...found.facts, question: found.question, choices };
  store.transaction(() => {
    // 옛 앱은 단추를 모른다. 비서 물음의 '고를 것' 줄과 같다(새 앱은 숨긴다).
    const message = store.createMessage({ projectId: secretary.projectId, memberId: secretary.id, who: secretary.name, kind: "알림", choices,
      body: `${found.question}\n${store.renderText(textRef("chat.secretary_choices_fallback", { choices: choices.join(" · ") }))}` });
    store.db.query(`INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, message_id, created_at, updated_at) VALUES (?, ?, 'suggestion', ?, ?, 'sent', ?, ?, ?, ?)`)
      .run(newId("op_"), secretary.projectId, found.key, localAt(clock.now, clock.zone).date, JSON.stringify(facts), message.id, clock.now, clock.now);
    store.enqueue({ projectId: secretary.projectId, memberId: secretary.id, kind: "system", wake: false,
      text: formatSystem(`네 이름으로 대표에게 제안을 남겼다: ${bracketed(found.question)}. 아직 아무것도 시작하지 않았다. 대표가 답하면 그 글에 할 일이 붙어 온다. 그 전에는 아무것도 하지 않는다.`) });
  });
  return true;
}

/** 대표와 비서가 방금 이야기를 마쳤는가. 하나라도 아니면 적지 않고 다음 틱에 본다. 이 서버가 뜨기(Mac 이 깨기) 전의 이야기는 치지 않는다: 판을 올리자마자 프로젝트마다 묻지 않게. */
function goodMoment(store: Store, secretary: Member, { now, awakeSince, zone }: Clock): boolean {
  const { projectId } = secretary, today = localAt(now, zone).date;
  const wrote = store.lastOwnerChatAt(projectId, new Date(Math.max(now - HERE_MS, awakeSince)).toISOString());
  if (!wrote || rows(store, projectId, "local_date = ? LIMIT 1", today).length) return false;
  const last = store.db.query<{ at: string; title: string; body: string; choices_json: string | null }, [string, string]>(`SELECT at, title, body, choices_json FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} ORDER BY at DESC, rowid DESC LIMIT 1`).get(projectId, secretary.id);
  if (!last || last.at <= wrote || now - Date.parse(last.at) < AFTER_REPLY_MS) return false;
  if (last.choices_json && last.choices_json !== "[]" || /[?？][^\p{L}\p{N}]*$/u.test((last.body || last.title).trim())) return false;
  const news = secretaryBook(store).openWindow(projectId);
  return !news || !secretaryBook(store).items(news.id).some(item => item.wake && item.kind !== "owner_quiet");
}

/** 이 종류를 쉬는 중인가. */
function rests(store: Store, projectId: string, signal: OfferSignal, now: number): boolean {
  const [last, before] = rows(store, projectId, "key LIKE ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 2", `${signal}:%`, now).map(row => ({ at: row.created_at, refused: row.answer === null || row.answer === "no" || row.answer === "stop" }));
  return !!last?.refused && now - last.at < REST_DAYS[before?.refused ? 1 : 0] * DAY;
}

function find(port: SignalPort, secretary: Member, { now, awakeSince, zone }: Clock): Found | null {
  const { store } = port, { projectId } = secretary, today = localAt(now, zone).date, lang = store.reportLang();
  const unasked = (key: string) => !rows(store, projectId, "key = ? LIMIT 1", key).length;
  // 오늘 브리핑에서 말한 일은 다음 날부터 묻는다.
  const briefed = new Set(briefings(store.db, "project_id = ? AND state = 'sent' ORDER BY key DESC LIMIT 3", projectId).filter(row => row.facts.at && localAt(row.facts.at, zone).date === today)
    .flatMap(row => [...row.facts.done ?? [], ...row.facts.blocked ?? [], ...row.facts.decide ?? []]).map(id => id.split(":")[0]!));
  const open = secretaryBook(store).list(projectId, 0).open.filter(request => !briefed.has(request.id));
  const about = (signal: "stuck" | "quiet" | "unmerged", ask: (request: OwnerRequest, title: string) => string | null): Found | null => {
    if (rests(store, projectId, signal, now)) return null;
    for (const request of open) {
      const key = `${signal}:${request.id}`, question = unasked(key) ? ask(request, clipLine(request.summary, TITLE_MAX)) : null;
      if (question) return { key, question, facts: { signal, requestId: request.id, mark: markOf(signal, request) } };
    }
    return null;
  };
  const found = about("stuck", (request, title) => { const n = stuckTimes(port, secretary.id, request, now); return n === null ? null : store.renderText(textRef("opener.stuck", { title, n: String(n) })); })
    ?? about("quiet", (request, title) => { const ms = quietFor(port, request, awakeSince, now); return ms === null ? null : store.renderText(textRef("opener.quiet", { title, n: String(Math.floor(ms / 3_600_000)) })); })
    ?? about("unmerged", (request, title) => unmerged(port, request, now) ? store.renderText(textRef("opener.unmerged", { title })) : null);
  if (found || rests(store, projectId, "repeat", now) || !maySchedule(store, secretary) || schedules(store).full(projectId)) return found;
  const again = repeatedAsk(port, projectId, now, zone);
  if (!again) return null;
  const key = `repeat:${createHash("sha256").update(again.shape).digest("hex").slice(0, 16)}`, clock = clockText(again.when.time, lang), every = everyText(again.when, lang);
  return unasked(key) ? { key, facts: { signal: "repeat", base: again.base.id, when: again.when },
    question: store.renderText(textRef("opener.repeat", { title: clipLine(again.base.body, TITLE_MAX), n: String(again.times), when: lang === "ko" ? `${every} ${clock}` : `${every} at ${clock}` })) } : null;
}

// ---- 답 ----
export interface Answered { answer: SuggestionReply["answer"]; /** 비서에게 가는 그 글 끝에 붙는 줄. */ line: string }

/** 이 대표 글이 제안의 답이면 적고 붙일 줄을 준다. 바로 앞 비서 글이 그 제안이고 사이에 다른 대표 글이 없을 때만이다('제안 그만 받기'는 언제든). 0.5.1: 답장이면 가리킨 글이 그 제안일 때이고, 사이에 다른 글이 있어도 된다. 이미 답한 제안의 버튼을 또 누른 글에는 새로 시작하지 않게 하는 줄만 붙인다. */
export function takeAnswer(port: SignalPort, message: Message, { now, zone }: Omit<Clock, "awakeSince">): Answered | null {
  const { store } = port, { projectId } = message, words = normalizeSpace(message.body), plain = !message.attachments.length && !message.contextFileId;
  const write = (row: Row, answer: SuggestionAnswer) => store.db.query("UPDATE secretary_openers SET answer = ?, answer_message_id = ?, updated_at = ? WHERE id = ?").run(answer, message.id, now, row.id);
  const note = (answer: Answered["answer"], text: string): Answered => ({ answer, line: `\n[서버가 붙임, 대표 말 아님] ${text}` });
  const stop = plain ? rows(store, projectId, "message_id IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 20").find(row => factsOf(row).choices[2] === words) : undefined;
  if (stop) {
    projectFlows(store).save(projectId, { suggestions: false });
    if (stop.answer === null) write(stop, "stop");
    return note("stop", "서버가 이 프로젝트의 제안을 껐다. 껐다고 한 문장만 답한다.");
  }
  const quoted = !!quotedId(store.db, message.id), which = quoted ? "대표가 답장한 비서 글은" : "바로 앞 비서 글은";
  const said = lastSaidBefore(store.db, message.id), offered = said ? rows(store, projectId, "message_id = ?", said.id)[0] : undefined;
  const fresh = !!said && Date.parse(message.at) - Date.parse(said.at) <= CONFIRM_FRESH_MS;
  // 제안 뒤의 보통 글은 무슨 말이든 'said' 로 적힌다. 그 뒤에 그 제안을 골라 답장했으면 이 글이 답이다. 앞서 답장으로 이미 다른 말을 했으면('10시로 해 줘') 한 번 묻는다.
  const passed = quoted && fresh && offered?.answer === "said" && quotedId(store.db, offered.answer_message_id ?? "") !== said.id;
  const row = offered?.answer === null || passed ? offered : undefined;
  if (!said || !row || !quoted && store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL AND id <> ? AND at > ? AND at <= ?${spokenNow(store.db)} LIMIT 1`).get(projectId, message.id, said.at, message.at)) {
    const reply = suggestionReply(store.db, message.id), asked = reply && `제안 ${askedWords(reply)}`, before = offered;
    if (!reply || !before) return null;
    // 마음을 바꿨으면 앞의 좋다는 글도 더는 허락이 아니다.
    if (reply.answer === "no" && before.answer !== "stop") write(before, "no");
    return note(reply.answer, reply.answer === "yes" ? `${asked}에 이미 좋다고 답한 뒤 같은 뜻으로 또 보낸 글이다. 앞 글에 붙은 줄대로 하고, 이 글로 다시 시작하거나 예약하지 않는다. 다른 결재나 다른 일의 답이 아니다.`
      : reply.answer === "no" ? before.answer === "yes" ? `${asked}에 좋다고 했던 대표가 하지 말라고 다시 답했다. 아직 시작하지 않은 것은 하지 않는다. 이미 넘겼거나 예약한 것이 있으면 거둘지 한 번 묻는다.` : `${asked}에 대표가 괜찮다고 답했다. 하지 않는다. 알겠다고 한 문장만 답한다.`
      : reply.answer === "said" ? `${which} 대표가 이미 답한 ${asked}이다. 이 글이 거기에 덧붙인 말인지는 글을 읽고 정한다.`
      : `${asked}에 대표가 앞서 다른 말을 한 뒤에 온 글이다. 시작하지 말고 지금도 그렇게 할지 한 번 묻는다. 다른 결재나 다른 일의 답이 아니다.`);
  }
  const facts = factsOf(row), hidden = !askStays(store.db, { ...row, project_id: projectId }), asked = `제안 ${askedWords({ question: facts.question, hidden })}`, nod = plain ? nodToOffer(message.body) : null, pressed = plain ? facts.choices.indexOf(words) : -1;
  if (pressed === 1 || fresh && pressed < 0 && nod === "no") { write(row, "no"); return note("no", `${asked}에 대표가 괜찮다고 답했다. 하지 않는다. 알겠다고 한 문장만 답한다.`); }
  const yes = pressed === 0 || nod === "yes";
  if (!fresh) {
    if (!yes) return null;
    write(row, "late");
    return note("late", `${stampText(Date.parse(said.at), zone)}에 한 ${asked}에 대한 답으로 보인다. 시작하지 말고 지금도 그렇게 할지 한 번 묻는다.`);
  }
  if (!yes) { write(row, "said"); return note("said", `${which} ${asked}이다. 이 글이 그 답인지는 글을 읽고 정한다.`); }
  write(row, "yes");
  return note("yes", facts.signal === "repeat" ? reserve(store, message, facts, asked, hidden) : agreed(port, facts, asked, now));
}

const TODO: Record<Exclude<OfferSignal, "repeat">, string> = {
  stuck: "지금 방법을 멈추고 다른 방법을 먼저 정해 알리라고 덧붙인다",
  quiet: "지금 어디까지 됐는지 확인해 알리라고 덧붙인다",
  unmerged: "반영까지 마치라고 덧붙인다",
};
function agreed(port: SignalPort, facts: SuggestionFacts, asked: string, now: number): string {
  const { signal } = facts, request = facts.requestId ? secretaryBook(port.store).request(facts.requestId) : null;
  if (signal === "repeat" || !request || !(signal === "unmerged" ? unmerged(port, request, now) : markOf(signal, request) === facts.mark && (signal === "stuck" || teamRests(port, request)))) {
    return `${asked}에 대표가 좋다고 답했지만 그 사이 사정이 바뀌었다. 시작하지 말고 지금 상태를 알려 준다.`;
  }
  return `${asked}에 대표가 좋다고 답했다. 할 일: \`request\`의 amend로 요청 #${request.id}에 ${TODO[signal]}. 이 글이 근거다. 다른 결재나 다른 일의 답이 아니다.`;
}

/** 물음에 되풀이와 시각이 다 있었으므로 서버가 그대로 예약한다. 오늘 것은 이미 시킨 일이라 내일부터다. */
function reserve(store: Store, message: Message, facts: SuggestionFacts, asked: string, hidden: boolean): string {
  const failed = (why: string) => `${asked}에 대표가 좋다고 답했지만 서버가 예약을 만들지 못했다: ${why}. 그 까닭을 알려 주고, 필요하면 예약할 말과 시각을 다시 묻는다.`;
  const base = facts.base ? store.getMessage(facts.base) : null, secretary = store.getSecretary(message.projectId);
  if (!base || !facts.when || !secretary || !maySchedule(store, secretary)) return failed("근거인 대표 글이나 예약 기능이 없다");
  // 예약하면 잊으라고 한 말이 그 시각에 비서와 팀에게 다시 들어간다.
  if (hidden) return failed("대표가 잊으라고 한 말이 든 제안이다");
  try {
    const { schedule } = createSchedule(store, { projectId: message.projectId, createdBy: secretary.id, title: clipLine(base.body, TITLE_MAX), sourceIds: [base.id], quote: base.body, when: facts.when, answered: true, fromTomorrow: true });
    const say = schedule.nextAt ? saySchedule(store, schedule) : null;
    return `${asked}에 대표가 좋다고 답해 서버가 예약을 만들었다. ${say ? `결과를 그대로 말한다: ${bracketed(say)}. ` : ""}\`schedule\`을 또 부르지 않는다.`;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    return failed(e.message);
  }
}
