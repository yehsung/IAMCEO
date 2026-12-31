// 0.3.5 자동 검사의 흐름(.pumasi/checks-035/SPEC-0.3.5.md 4·6·7절). 비서 모드가 켜진 프로젝트에서 대표가 시킨 말을 항목으로 적고, 직원의 완료(post)와
// PM 의 완료(owner_notify)에 빈 항목이 있는지 본다. 장부(표와 SQL)는 server/checks/book.ts, 글 나누기는 server/checks/pieces.ts 다.
// - 스위치(settings 의 checks.items)가 off 이거나 비서 모드가 꺼졌으면 모두 아무것도 하지 않는다(0.3.4 와 같다).
// - watch 는 장부와 직원·PM 에게 가는 글만 새 모양이다. 돌려보내지 않고 check_runs 에 적기만 하며, 비서 소식과 앱에 보이는 것은 바뀌지 않는다.
// - 여기가 스스로 고장 나도 접수·지시·보고는 그대로 간다(quietly, 검사는 broken 으로 적는다). ApiError 만 부르는 쪽으로 던진다.
// - 돌려보낸 횟수(noteReturned)는 저장 거래에 들어가기 전에 적는다.
import type { CheckSettings, Decision, Delivery, Member, Message, OwnerRequest } from "../../shared/types.ts";
import type { ErrorCode } from "../../shared/error-codes.ts";
import { attemptHash, checksBook, projectChecks, RETURNS_PER_RUN, RETURNS_TOTAL, type CheckItem, type CheckPlace, type ChecksBook, type ItemAnswerInput, type ItemSourceKind, type KeepText } from "../checks/book.ts";
import { fullRange } from "../checks/owner-text.ts";
import { askPieces, findLoosely, findQuote, letters, quotePlaces, type Range, sameTask, uncovered, wantsAnswer } from "../checks/pieces.ts";
import { newId } from "../db.ts";
import { itemNoteId, ownerItemAnswers, ownerNote } from "../decision-items.ts";
import { formatSystem, type HandedTask, normalizeSpace, originCut, quotedInline, type QuoteSource, REQUEST_HEAD, scheduledLines } from "../delivery-text.ts";
import { ownerMessageSource, scheduledParts } from "../schedule-consent.ts";
import { clipLine, CLOSED_STAGES, secretaryBook } from "../secretary-book.ts";
import { heldAmong, liveBlocks } from "../request-holds.ts";
import { ApiError, type Store } from "../store.ts";
import { refuseHeldSplit } from "./request-hold.ts";
import { decisionRequestId, turnDeliveryIds } from "./secretary.ts";
import { fullBody, isKept, keepLater, keepsForItem, keepUnits, supersede } from "./text-checks.ts";

/** 지시 글과 도구 답에 싣는 대표 말의 길이. */
const QUOTE_LINE_MAX = 120;
/** 한 번에 늘어놓는 줄 수. 그 뒤는 '외 n'. */
const LIST_MAX = 10;
const OFF: CheckSettings = { items: "off", text: "off" };

/** 도구의 results 한 칸(agent-tools.ts RESULT). */
export interface ItemResultInput { item: string; state: ItemAnswerInput["state"]; ref?: string; note?: string }
/** 도구의 items 한 칸: 대표 글에서 새로 나누거나(quote·text) 이미 나눈 항목을 고른다(item). */
export type ItemArg = { quote: string; text: string } | { item: string };

// ---- 공통 ----

/** 이 프로젝트의 스위치. 읽지 못하면 off 다. */
export function checkModes(store: Store, projectId: string): CheckSettings {
  try { return projectChecks(store, projectId); } catch (e) { warn("스위치를 읽지 못했습니다", e); return OFF; }
}

function warn(what: string, error: unknown): void {
  console.warn(`[checks] ${what}:`, (error as Error)?.message ?? error);
}

/** 장부를 적다 고장 나도 하던 일(접수·지시·보고)은 그대로 간다. */
function quietly<T>(what: string, run: () => T, fallback: T): T {
  try { return run(); } catch (e) {
    if (e instanceof ApiError) throw e;
    warn(what, e);
    return fallback;
  }
}

/** 검사가 스스로 고장 났다: 기록만 남긴다. 기록도 못 남기면 서버 기록에만. */
export function noteBroken(store: Store, where: { projectId: string; mode: "watch" | "on"; place: CheckPlace; memberId: string; runId?: string | null; requestId?: string | null }, error: unknown): void {
  warn("검사가 고장 나 그대로 통과시켰습니다", error);
  try { checksBook(store).record({ ...where, result: "broken", code: (error as Error)?.name ?? "Error" }); } catch (e) { warn("고장 기록을 남기지 못했습니다", e); }
}

const bareId = (id: string) => id.trim().replace(/^#/, "");
/** 이름 몇 개와 '외 n'. */
function some(names: readonly string[], max: number, sep = ", "): string {
  return names.length > max ? `${names.slice(0, max).join(sep)} 외 ${names.length - max}` : names.join(sep);
}
/** 줄이 많으면 앞의 것만 싣고 끝에 '외 n'. */
function someLines(lines: readonly string[], max = LIST_MAX): string[] {
  return lines.length > max ? [...lines.slice(0, max), `- 외 ${lines.length - max}`] : [...lines];
}
/** 큰따옴표로 감싼 대표 말 한 줄. */
const said = (text: string, max = QUOTE_LINE_MAX) => `"${quotedInline(clipLine(text, max))}"`;
/** 직원·PM 에게 보이는 항목 이름. 아직 나누지 않은 통째 항목은 대표 말의 앞부분을 붙인다. name 은 그 직원에게 맡길 때 준 이름이다: 그 직원의 답을 다루는 글에만 준다. */
function label(book: ChecksBook, item: CheckItem, name?: string | null): string {
  return name ?? item.text ?? `통째 ${said(book.quoteOf(item) ?? "", 40)}`;
}

/** 이 전달들이 실은 비서 요청 id: 받은 요청(머리), 팀장 지시(요청 링크), 팀장 보고(그 보고로 적힌 링크). 표가 없으면 빈 목록. */
export function requestIdsOf(store: Store, deliveries: readonly Delivery[]): string[] {
  const book = secretaryBook(store);
  if (!deliveries.length || !book.available()) return [];
  const ids = new Set<string>();
  for (const d of deliveries) {
    const head = d.kind === "request" ? REQUEST_HEAD.exec(d.text) : null;
    if (head) ids.add(head[1]!);
  }
  for (const link of book.linksByDeliveries(deliveries.filter(d => d.kind === "instruction").map(d => d.id))) ids.add(link.requestId);
  const reports = deliveries.filter(d => d.kind === "report" && d.refType === "message" && !!d.refId).map(d => d.refId!);
  if (reports.length) {
    const rows = store.db.query("SELECT DISTINCT request_id FROM owner_request_links WHERE report_message_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(reports)) as { request_id: string }[];
    for (const row of rows) ids.add(row.request_id);
  }
  return [...ids];
}

/** 이 전달들에 이어진, 아직 끝나지 않은 요청. */
export function openRequestsOf(store: Store, projectId: string, deliveryIds: Iterable<string>): OwnerRequest[] {
  const deliveries = [...deliveryIds].map(id => store.getDelivery(id)).filter((d): d is Delivery => !!d);
  return requestIdsOf(store, deliveries).map(id => secretaryBook(store).request(id))
    .filter((r): r is OwnerRequest => !!r && r.projectId === projectId && !CLOSED_STAGES.has(r.stage));
}

/** 이 직원의 지금 턴(끝나지 않은 실행) 번호. 없으면 null(직접 띄운 직원). */
export function runOf(store: Store, memberId: string): string | null {
  return store.listPendingExecutions().filter(run => run.memberId === memberId).at(-1)?.runId ?? null;
}

// ---- 4-1 말이 들어오는 자리 ----

/** 요청의 근거가 된 대표 글들을 항목으로 적는다(요청 만들기·덧붙이기의 거래 안에서 부른다). */
export function noteRequestSources(store: Store, projectId: string, requestId: string, messages: readonly Message[]): void {
  if (checkModes(store, projectId).items === "off") return;
  quietly("요청의 항목을 적지 못했습니다", () => {
    const book = checksBook(store);
    for (const m of messages) {
      // 취소했거나 끝난 일을 대표가 다시 하라고 했다: 같은 글의 항목은 새 요청에서 새로 연다(앞 요청의 답을 새 일의 답으로 치지 않는다).
      const before = book.itemsOfSource("message", m.id).find(i => i.requestId && i.requestId !== requestId)?.requestId;
      if (before && CLOSED_STAGES.has(secretaryBook(store).request(before)?.stage ?? "dropped")) book.retireSource("message", m.id);
      book.addSource({ projectId, requestId, sourceKind: "message", sourceId: m.id, body: m.body, attachments: m.attachments });
      skipScheduled(store, m.id);
      keepLater(store, projectId, "message", m.id);
    }
  }, undefined);
}

// ---- 0.5.1 비서가 요청을 넘기며 나눈 일 ----

/** request 도구의 items 한 칸(agent-tools.ts). quote 는 그 일을 시킨 대표 말이고, later 는 대표가 나중에 하라고 한 일이다. */
export interface RequestedTask { text: string; quote: string; later?: boolean }
/** 다듬은 일. id 는 PM 에게 가는 글과 장부가 함께 쓴다. later 는 나중에 하라고 한 일이면 그것이 온 칸이다: 하나라도 빠졌으면 부르는 쪽이 요청을 넘기지 않는다. */
export interface DraftTask extends HandedTask { sourceId: string; range: Range; later?: RequestedTask }
/** 일 이름의 길이(말줄임표까지). */
export const TASK_NAME_MAX = 60;

/** 다듬은 일과, 그 글에 있지만 어느 일에도 들지 않은 시킨 말(missed). PM 이 목록을 전부로 알고 빠뜨리지 않게 함께 싣는다. */
export interface DraftPlan { tasks: DraftTask[]; missed: string[] }
/** 이보다 짧은 인용('줘', '…')은 어느 일을 말하는지 알 수 없다. */
const QUOTE_LETTERS_MIN = 4;

/**
 * 비서가 나눈 일을 다듬는다. 아무것도 적지 않는다(요청 거래 안에서, PM 에게 가는 글을 만들기 전에 부른다). 대표 글에 없는 인용, 너무 짧은 인용, 이미 있는 일과 겹치는 것, 예약으로 따로 잡은 말은 그 일만 버린다.
 * 인용은 글자 그대로 찾고, 없으면 띄어쓰기와 부호를 빼고 한 번 더 찾는다.
 * 다른 요청의 항목이 된 글은 보지 않는다(quoteSources 와 같다). 끝난 요청의 글을 다시 시켜 그 항목이 이번에 내려갈 때만 본다: fresh 는 noteRequestSources 에 줄 글이다.
 * 남은 것이 least 보다 적으면 모두 버린다: 하나만 시킨 요청은 나누지 않는다.
 */
export function planDrafts(store: Store, projectId: string, requestId: string, messages: readonly Message[], fresh: readonly Message[], items: readonly RequestedTask[] | null | undefined, least: number): DraftPlan {
  const none: DraftPlan = { tasks: [], missed: [] };
  if (!items?.length || checkModes(store, projectId).items === "off") return none;
  return quietly("비서가 나눈 일을 읽지 못했습니다", () => {
    const book = checksBook(store), taken = new Map<Source, Range[]>();
    for (const m of messages) {
      const other = book.itemsOfSource("message", m.id).find(i => i.requestId && i.requestId !== requestId)?.requestId;
      // 끝난 요청의 글을 다시 시켰으면 그 항목은 곧 내려간다(noteRequestSources). 이미 이 요청에도 실려 있던 글이면 내려가지 않는다.
      const again = !!other && fresh.some(f => f.id === m.id) && CLOSED_STAGES.has(secretaryBook(store).request(other)?.stage ?? "dropped");
      if (other && !again) continue;
      const covered = [...(again ? [] : book.taken("message", m.id)), ...scheduledParts(store.db, m.id).filter(part => !part.now).map(part => part.range)];
      taken.set({ kind: "message", id: m.id, body: m.body, covered }, [...covered]);
    }
    const sources = [...taken.keys()], found: (DraftTask & { order: number })[] = [];
    for (const item of items) {
      const text = clipLine(item.text, TASK_NAME_MAX - 1), place = text && letters(item.quote) >= QUOTE_LETTERS_MIN ? placeQuote(sources, item.quote) ?? placeQuote(sources, item.quote, findLoosely) : null;
      if (!place || taken.get(place.source)!.some(range => sameTask(range, place.range))) continue;
      taken.get(place.source)!.push(place.range);
      found.push({ id: newId("ri_"), text, sourceId: place.source.id, range: place.range, ...(item.later ? { later: item } : {}), order: sources.indexOf(place.source) });
    }
    if (found.length < least) return none;
    const missed = sources.flatMap(source => {
      // 그대로 쓰라고 붙인 글은 시킨 말이 아니다.
      const full = fullRange(source.body), inFull = (p: Range) => full.start > 0 && p.start >= full.start;
      return uncovered(source.body, taken.get(source)!).filter(p => !inFull(p)).map(p => source.body.slice(p.start, p.end)).filter(wantsAnswer);
    });
    // 대표가 말한 차례로 센다.
    return { tasks: found.sort((a, b) => a.order - b.order || a.range.start - b.range.start).map(({ order: _, ...task }) => task), missed };
  }, none);
}

/** 아무 일에도 들지 않고 남은 시킨 말을 저마다 일로 적는다(이미 나눈 글만). 적은 일의 번호를 돌려준다. 대표가 요청을 미룰 때 그 말만 진행 중에 남지 않게 한다. */
export function draftLoose(store: Store, request: Pick<OwnerRequest, "id" | "projectId">): string[] {
  if (checkModes(store, request.projectId).items === "off") return [];
  const drafts = unsplit(store, request.projectId, request.id).flatMap(w => w.blocks && w.at ? [{ id: newId("ri_"), text: clipLine(w.text, TASK_NAME_MAX - 1), ...w.at }] : []);
  return drafts.filter(d => checksBook(store).draft({ ...d, projectId: request.projectId, requestId: request.id })).map(d => d.id);
}
/** 다듬은 일을 장부에 적는다(noteRequestSources 바로 뒤, 같은 거래). */
export function noteDrafts(store: Store, projectId: string, requestId: string, drafts: readonly DraftTask[]): void {
  if (drafts.length) quietly("비서가 나눈 일을 적지 못했습니다", () => { for (const { id, text, sourceId, range } of drafts) checksBook(store).draft({ id, text, sourceKind: "message", sourceId, range, projectId, requestId }); }, undefined);
}

const SCHEDULED_NOTE = "예약으로 따로 잡은 말";
/**
 * 0.4.0: 대표 글의 일부를 예약으로 따로 잡았으면 그 말은 이 요청에서 답할 것이 아니다. 요청과 예약 가운데 뒤에 만드는 쪽이 부른다.
 * 놓치거나 지운 뒤에 대표가 다시 말해 이 요청에서 지금 할 것이 된 말은 빼지 않고, 앞서 뺐으면 다시 연다.
 */
export function skipScheduled(store: Store, messageId: string): void {
  const parts = scheduledParts(store.db, messageId);
  if (parts.length) quietly("예약한 말을 항목에서 빼지 못했습니다", () => {
    const book = checksBook(store), live = book.itemsOfSource("message", messageId), item = live.find(i => i.requestId) ?? live[0];
    if (!item) return;
    const at = { sourceKind: "message" as const, sourceId: messageId, projectId: item.projectId, requestId: item.requestId }, meets = (a: Range, b: Range) => a.start < b.end && b.start < a.end;
    const kept = parts.filter(part => !part.now);
    for (const { range } of kept) book.skip({ ...at, range, note: SCHEDULED_NOTE, by: "server" });
    for (const { range, title } of parts.filter(part => part.now && !kept.some(other => meets(other.range, part.range)))) {
      const skipped = live.find(i => i.state === "not_ask" && i.note === SCHEDULED_NOTE && i.range && meets(i.range, range));
      if (skipped) book.split({ ...at, range: skipped.range!, text: title });
    }
  }, undefined);
}

/** 항목으로 만들 메모인가: 글자가 둘 이상이고 단추 글과 똑같지 않다(고른 답은 항목이 아니다). */
function isMemo(decision: Decision, note: string | null): note is string {
  if (!note || letters(note) < 2) return false;
  const line = normalizeSpace(note);
  return !decision.options.some(o => normalizeSpace(o.label) === line);
}

/**
 * 대표가 결재에 답하며 쓴 메모를 항목으로 적는다(답을 저장하는 거래 안에서 부른다). 새로 만든 항목을 돌려주고, 부르는 쪽이 답 전달에 잇는다(assignItems).
 * 비서가 대표 말로 답한 카드의 메모는 비서가 쓴 것이라, 근거로 든 대표 글로 만든다. 그 글이 이미 다른 요청의 항목이면 만들지 않는다.
 */
export function noteDecisionMemo(store: Store, decision: Decision): CheckItem[] {
  settleChoice(store, decision);
  if (checkModes(store, decision.projectId).items === "off" || !isMemo(decision, decision.note)) return [];
  return quietly("결재 메모의 항목을 적지 못했습니다", () => {
    const book = checksBook(store);
    const relayed = decision.answeredBy === "secretary";
    const message = relayed && decision.answerSourceMessageId ? store.getMessage(decision.answerSourceMessageId) : null;
    if (relayed && (!message || !isMemo(decision, message.body) || secretaryBook(store).requestIdContaining(decision.projectId, message.id))) return [];
    const source = message ? { sourceKind: "message" as const, sourceId: message.id, body: message.body } : { sourceKind: "decision_note" as const, sourceId: decision.id, body: decision.note! };
    const { created } = book.addSource({ projectId: decision.projectId, requestId: decisionRequestId(store, decision), ...source });
    if (message) skipScheduled(store, message.id);
    keepLater(store, decision.projectId, source.sourceKind, source.sourceId);
    return created.map(id => book.item(id)).filter((i): i is CheckItem => !!i && i.state !== "replaced");
  }, []);
}

/** 0.4.0: '이 선택지면 대표 글을 이렇게 바꾼다'고 적어 두고 물은 결재면, 고른 답대로 그 자리를 푼다(직원이 대표 말을 따로 대지 않아도 된다). */
function settleChoice(store: Store, decision: Decision): void {
  quietly("결재 답으로 풀린 곳을 적지 못했습니다", () => checksBook(store).settlePieces(decision), undefined);
}

/** 0.3.5 목록 결재: 이번에 보낸 항목별 답(at)의 메모를 항목마다 적는다. 근거 id 는 `<결재>/<번호>` 이고, 비서가 옮긴 메모는 근거로 든 대표 글로 만든다(noteDecisionMemo 와 같다). */
export function noteItemMemos(store: Store, decision: Decision, at: string | null): CheckItem[] {
  // 옛 앱이 카드 전체에 쓴 글(note)도 항목이다.
  return [...noteDecisionMemo(store, decision), ...(decision.items ?? []).filter(i => i.answer?.at === at).flatMap(i => noteDecisionMemo(store, {
    ...decision, id: itemNoteId(decision.id, i.id), options: i.options, note: i.answer!.note, answeredBy: i.answer!.answeredBy, answerSourceMessageId: i.answer!.sourceMessageId }))];
}

/** 대표가 결재를 다시 답했다: 메모가 바뀌었으면 앞 답으로 만든 항목을 내리고 새 메모로 만든다. */
export function noteDecisionChanged(store: Store, before: Decision, after: Decision): CheckItem[] {
  settleChoice(store, after); // 메모가 그대로여도 고른 답은 바뀌었을 수 있다
  if (checkModes(store, after.projectId).items === "off" || (before.note ?? "") === (after.note ?? "")) return [];
  quietly("앞 결재 답의 항목을 내리지 못했습니다", () => checksBook(store).answerWithdrawn(before), undefined);
  return noteDecisionMemo(store, after);
}

/** 이 결재에 쓴 대표 메모의 열린 항목. 답 글에 [맡은 항목] 을 붙이고 그 전달에 잇는다(직접 띄운 직원은 답을 받아 갈 때 전달이 생긴다). */
export function openMemoItems(store: Store, decision: Decision): CheckItem[] {
  if (checkModes(store, decision.projectId).items === "off") return [];
  return quietly("결재 메모의 항목을 읽지 못했습니다", () => [decision.id, ...(decision.items ?? []).map(i => itemNoteId(decision.id, i.id))]
    .flatMap(id => checksBook(store).itemsOfSource("decision_note", id)).filter(i => i.state === "open"), []);
}

/** 지시로 맡기는 항목. name 은 이번에 이 직원에게 준 이름이다. */
export type AssignItem = CheckItem & { name?: string };
/** 항목을 직원에게 간 지시나 결재 답에 잇는다(그 전달을 만든 거래 안에서 부른다). */
export function assignItems(store: Store, items: readonly AssignItem[], delivery: Delivery): void {
  if (items.length) quietly("항목을 지시에 잇지 못했습니다", () => {
    checksBook(store).assign(items.map(i => i.id), { deliveryId: delivery.id, memberId: delivery.memberId }, undefined, new Map(items.flatMap(i => i.name ? [[i.id, i.name] as const] : [])));
  }, undefined);
}

/** 비서가 요청을 취소했다(취소 거래 안). 스위치와 상관없이 닫는다: 껐다 켠 뒤 취소한 일이 다시 묻히지 않게. */
export function noteRequestCancelled(store: Store, requestId: string): void {
  quietly("취소한 요청의 항목을 닫지 못했습니다", () => checksBook(store).cancelRequest(requestId), undefined);
}

/** 0.4.0: 덧붙임만 취소했다. 그 덧붙임이 가져온 글의 항목만 내린다(앞서 끝난 일의 항목은 그대로). 다시 하라고 하면 새로 연다.
 * 0.5.1: 이미 실린 글의 남은 일을 덧붙인 것이면, 그때 비서가 나눈 일(taskIds)만 닫는다. */
export function noteAmendmentCancelled(store: Store, requestId: string, messageIds: readonly string[], taskIds: readonly string[] = []): void {
  quietly("취소한 덧붙임의 항목을 내리지 못했습니다", () => {
    for (const id of messageIds) checksBook(store).retireSource("message", id);
    if (taskIds.length) checksBook(store).withdrawDrafts(requestId, taskIds);
  }, undefined);
}

// ---- 4-2 나누기 ----

interface Source { kind: ItemSourceKind; id: string; body: string; covered: Range[] }

/** 이 요청에서 인용을 찾을 대표 말: 요청의 근거 글과 메모, 그다음 어느 요청에도 못 이은 결재 메모. 비서가 나눈 일은 PM 이 다시 나눌 수 있으니 덮인 자리로 치지 않는다(이번에 고른 picked 는 친다). */
function quoteSources(store: Store, request: OwnerRequest, picked: ReadonlySet<string> = new Set()): Source[] {
  const book = checksBook(store), out = new Map<string, Source>();
  const add = (kind: ItemSourceKind, id: string, requestId: string | null) => {
    const key = `${kind}:${id}`, body = out.has(key) ? null : book.sourceText(kind, id);
    if (body === null) return;
    const items = book.itemsOfSource(kind, id);
    // 다른 요청의 항목이 된 글은 그 요청의 것이다.
    if (items.some(i => i.requestId && i.requestId !== requestId)) return;
    out.set(key, { kind, id, body, covered: items.filter(i => i.range && !i.whole && (picked.has(i.id) || !book.isDraft(i))).map(i => i.range!) });
  };
  for (const id of request.sourceMessageIds) add("message", id, request.id);
  for (const s of book.sources(request.id)) add(s.sourceKind, s.sourceId, request.id);
  for (const { item } of book.openItems(request.projectId)) if (!item.requestId) add(item.sourceKind, item.sourceId, null);
  return [...out.values()];
}

/** 인용이 든 대표 말과 자리. find 는 한 글에서 찾는 법이다. 아직 덮이지 않은 자리가 먼저다. 찾은 자리는 덮인 것으로 친다(같은 인용을 두 번 주면 다음 자리). */
function placeQuote(sources: readonly Source[], quote: string, find: typeof findQuote = findQuote): { source: Source; range: Range } | null {
  let first: { source: Source; range: Range } | null = null;
  for (const source of sources) {
    const range = find(source.body, quote, source.covered);
    if (!range) continue;
    first ??= { source, range };
    if (!source.covered.some(c => c.start < range.end && range.start < c.end)) { first = { source, range }; break; }
  }
  first?.source.covered.push(first.range);
  return first;
}

/** 인용을 찾지 못했다. 이 요청의 근거 글이지만 다른 요청의 항목이 된 글이면 그 요청과 항목을 알려 준다. pick 은 이미 나눈 항목을 id 로 고를 수 있는 자리(items)인가. */
function quoteMissing(store: Store, request: OwnerRequest, quote: string, pick: boolean): ApiError {
  const book = checksBook(store);
  for (const id of request.sourceMessageIds) {
    const items = book.itemsOfSource("message", id), other = items.find(i => i.requestId && i.requestId !== request.id)?.requestId;
    const range = other ? findQuote(book.sourceText("message", id) ?? "", quote) : null;
    if (!other || !range) continue;
    const named = pick ? items.find(i => i.range && !i.whole && i.range.start < range.end && range.start < i.range.end) : undefined;
    return new ApiError(400, named ? `이 말은 요청 #${other} 의 항목입니다: ${named.id} ${label(book, named)}. items 에 item 으로 그 id 를 넣으세요`
      : `이 말은 요청 #${other} 의 대표 글입니다: ${said(quote)}. request_id 를 #${other} 로 넣으세요`, "item_quote_missing");
  }
  return new ApiError(400, `대표 글에 없는 문장입니다: ${said(quote)}. quote 는 대표 글에서 글자 그대로 옮기세요`, "item_quote_missing");
}
const itemNotFound = (id: string) => new ApiError(404, `항목을 찾을 수 없습니다: ${id}`, "item_not_found");

/** 지시에 이을 항목. 지시를 넣기 전에 검사를 마친 것이다. */
export interface ItemPlan {
  request: OwnerRequest | null;
  steps: ({ split: { source: Source; range: Range; text: string } } | { pick: string })[];
  /** watch 라 돌려보내지 않고 뺀 것의 까닭. */
  dropped: string[];
  /** 0.5.1: 나누며 비서의 일을 갈음했으면 그것을 되보이는 줄(regroupLines). */
  regrouped: string[];
}

/**
 * team_assign·team_add·team_resume 의 items 를 지시를 넣기 전에 푼다. 아무것도 적지 않는다. items 를 주지 않았거나 off 면 null.
 * request_id 가 없으면 이 턴의 요청이 하나일 때 그것이다. 틀리면 던진다: item_request_needed(400)·item_quote_missing(400)·item_not_found(404).
 * watch 는 지시를 막지 않으므로 틀린 것만 빼고 까닭을 dropped 에 적는다.
 */
export function planItems(store: Store, pm: Member | undefined, items: readonly ItemArg[] | undefined, requestId: string | null | undefined): ItemPlan | null {
  if (!pm || !items?.length) return null;
  const mode = checkModes(store, pm.projectId).items;
  if (mode === "off") return null;
  return quietly("items 를 풀지 못했습니다", () => {
    const plan: ItemPlan = { request: null, steps: [], dropped: [], regrouped: [] };
    const refuse = (error: ApiError) => { if (mode === "on") throw error; plan.dropped.push(error.message); };
    const requests = requestId ? [secretaryBook(store).request(bareId(requestId))].filter((r): r is OwnerRequest => !!r) : openRequestsOf(store, pm.projectId, turnDeliveryIds(store, pm));
    plan.request = requests.length === 1 ? requests[0]! : null;
    const sources = plan.request ? quoteSources(store, plan.request, new Set(items.flatMap(i => "item" in i ? [bareId(i.item)] : []))) : [];
    for (const item of items) {
      if ("item" in item) {
        const found = checksBook(store).item(item.item);
        if (!found || found.projectId !== pm.projectId || found.state === "replaced") refuse(itemNotFound(item.item));
        else plan.steps.push({ pick: found.id });
      } else if (!plan.request) {
        refuse(new ApiError(400, requests.length ? `어느 요청의 항목인지 정해 주세요. 이 턴에 요청이 여럿입니다: ${requests.map(r => `#${r.id}`).join(", ")}. request_id 를 넣으세요` : "어느 요청의 항목인지 정해 주세요. request_id 를 넣으세요", "item_request_needed"));
        if (mode === "watch") break;
      } else {
        const place = placeQuote(sources, item.quote);
        if (place) plan.steps.push({ split: { ...place, text: item.text } });
        else refuse(quoteMissing(store, plan.request, item.quote, true));
      }
    }
    return plan;
  }, null);
}

/**
 * 0.5.1: PM 이 다시 나누거나 합쳐 물러난 비서의 일을 도구 답에서 되보인다. 인용 하나가 여러 일을 삼키면 나머지가 말없이 사라진 것일 수 있다.
 * retired 는 이번에 물러난 일, items 는 이번에 나눈 항목이다.
 */
function regroupLines(book: ChecksBook, retired: readonly CheckItem[], items: readonly CheckItem[]): string[] {
  const over = (i: CheckItem) => retired.filter(d => d.sourceId === i.sourceId && d.range && i.range && sameTask(i.range, d.range)), names = (list: readonly CheckItem[]) => some(list.map(i => said(label(book, i), 40)), LIST_MAX);
  const merged = items.filter(i => over(i).length > 1), swallowed = new Set(merged.flatMap(i => over(i).map(d => d.id)));
  return [
    ...merged.map(i => `비서가 나눈 ${over(i).length}가지(${names(over(i))})가 ${i.id} ${label(book, i)} 하나가 됐습니다. 따로 할 일이면 하나씩 다시 나누세요`),
    ...retired.filter(d => !swallowed.has(d.id)).flatMap(d => {
      const into = items.filter(i => over(i).includes(d));
      return into.length ? [`비서가 나눈 ${names([d])} 대신 ${names(into)}`] : [];
    }),
  ];
}

/** 나누기를 적고 항목을 돌려준다(거래 안). names 는 이번에 준 이름이다(항목 id 로). 배포 전이나 꺼 둔 동안 만든 요청이면 그 글의 항목부터 만든다. */
function applyPlan(store: Store, pm: Member, plan: ItemPlan): { items: CheckItem[]; names: Map<string, string> } {
  const book = checksBook(store), items = new Map<string, CheckItem>(), names = new Map<string, string>(), retired: CheckItem[] = [];
  if (plan.request && plan.steps.some(s => "split" in s)) ensureSources(store, plan.request);
  // 함께 고른 일은 같은 지시의 나누기로 물러나지 않는다.
  const keep = new Set(plan.steps.flatMap(s => "pick" in s ? [s.pick] : []));
  for (const step of plan.steps) {
    const made = "pick" in step ? null : book.split({ projectId: pm.projectId, requestId: plan.request?.id ?? null, sourceKind: step.split.source.kind, sourceId: step.split.source.id, range: step.split.range, text: step.split.text, keep });
    const item = "pick" in step ? book.item(step.pick) : made?.item;
    if (made && "split" in step) { retired.push(...made.retired); names.set(made.item.id, step.split.text); }
    if (item) { items.set(item.id, item); keep.add(item.id); }
  }
  plan.regrouped = regroupLines(book, retired, [...items.values()]);
  return { items: [...items.values()], names };
}
/** 배포 전이나 꺼 둔 동안 만든 요청이면 그 글의 항목부터 만든다. */
export function ensureSources(store: Store, request: OwnerRequest): void {
  const book = checksBook(store);
  noteRequestSources(store, request.projectId, request.id, request.sourceMessageIds.filter(id => !book.itemsOfSource("message", id).length).map(id => store.getMessage(id)).filter((m): m is Message => !!m));
}

/** 지시를 넣는 거래 안에서 부른다: 항목을 나누고, 지시 글 끝에 붙일 줄을 만든다. 지시를 넣은 뒤 items 를 assignItems 로 잇는다. quoted 는 그 지시가 인용한 대표 글이다. */
export function itemsForInstruction(store: Store, pm: Member | undefined, plan: ItemPlan | null | undefined, quoted?: QuoteSource | null): { items: AssignItem[]; text: string } {
  const none = { items: [] as AssignItem[], text: "" };
  if (!pm || !plan?.steps.length) return none;
  return quietly("지시의 항목을 적지 못했습니다", () => store.transaction(() => {
    // 같은 말을 다른 이름으로 나눠 맡겼으면 장부의 이름은 처음 것이지만, 이 직원에게는 이번에 준 이름을 보이고 그 이름을 지시와 함께 적어 둔다.
    const { items, names } = applyPlan(store, pm, plan);
    return { items: items.map(i => ({ ...i, ...(names.has(i.id) ? { name: names.get(i.id)! } : {}) })), text: assignedText(store, pm.projectId, items, names, quoted) };
  }), none);
}

/** 0.4.0: 맡은 말이 비서의 제안에 한 답이면 그 제안을, 예약의 글에서 왔으면 예약할 때 쓴 전문과 까닭을 글마다 한 번 싣는다: 항목에는 예약한 말만 있어 '단, …일 때만' 같은 조건이 빠진다. 지시가 인용하며 이미 실은 글은 뺀다. */
function scheduledNotes(store: Store, items: readonly CheckItem[], quoted?: QuoteSource | null): string[] {
  const out = new Set<string>();
  for (const item of items) {
    const message = item.sourceKind === "message" && !((quoted?.scheduled || quoted?.suggestion || quoted?.briefingNod) && quoted.id === item.sourceId) ? store.getMessage(item.sourceId) : null;
    const source = message && ownerMessageSource(store.db, message, item.range ? message.body.slice(item.range.start, item.range.end) : undefined), lines = source ? scheduledLines(source) : [];
    if (lines.length) out.add([`[${source!.scheduled ? "예약한 말" : source!.suggestion ? "제안의 답" : "브리핑에 한 대꾸"}] 대표 글 #${item.sourceId}: ${lines[0]}`, ...lines.slice(1), ...(originCut(source!) ? ["전문이 길어 뒤가 잘렸다. 조건이 더 있는지 확인하고 한다"] : [])].join("\n"));
  }
  return [...out];
}

/** 4-3: 지시와 결재 답 끝에 붙는 `[맡은 항목]`·`[지킬 글]`. 항목이 없으면 빈 글. 앞에 줄바꿈이 든다. */
export function assignedText(store: Store, projectId: string, items: readonly CheckItem[], names?: ReadonlyMap<string, string>, quoted?: QuoteSource | null): string {
  if (!items.length) return "";
  return quietly("맡은 항목 줄을 만들지 못했습니다", () => {
    const book = checksBook(store), keeps = new Map<string, KeepText>();
    const lines = items.map(item => {
      const quote = book.quoteOf(item);
      return `- ${item.id} ${names?.get(item.id) ?? item.text ?? "통째"}${quote ? ` — 대표 말: ${said(quote)}` : ""}`;
    });
    if (checkModes(store, projectId).text !== "off") for (const item of items) for (const keep of keepsForItem(store, item)) keeps.set(keep.id, keep);
    return ["", "[맡은 항목] 완료 보고 때 post 의 results 에 하나씩 답한다. 막힘이면 blocked_items 에 막힌 항목 번호를 적는다.", ...lines, ...scheduledNotes(store, items, quoted), ...[...keeps.values()].map(k => `[지킬 글] ${keepLine(store, k)}`)].join("\n");
  }, "");
}

/** 지킬 글 한 줄. 문장 수는 지킬 문장, 뺀 곳은 괄호로 시킨 말과 대표 말로 뺀 문장이다. */
export function keepLine(store: Store, keep: KeepText): string {
  const body = checksBook(store).sourceText(keep.sourceKind, keep.sourceId) ?? "";
  const from = `${keep.sourceKind === "message" ? "대표 글" : "결재 메모"} #${keep.sourceId}`;
  if (keep.kind === "swap") return `${keep.id} 바꾸기(${from}): ${said(body.slice(keep.range.start, keep.range.end))}. 글자 그대로 바꾼다.`;
  const us = keepUnits(store, keep, body), orders = us.filter(u => u.why === "paren").length, kept = us.filter(isKept).length;
  const cut = checksBook(store).cuts(keep.id).length ? keepUnits(store, keep, body, []).filter(isKept).length - kept : 0;
  return `${keep.id} 전문(${from}, ${kept}문장). 글자 그대로 쓴다.${orders ? ` 괄호로 시킨 ${orders}곳은 뺐다.` : ""}${cut ? ` 대표 말로 뺀 문장 ${cut}.` : ""}`;
}

/** 아직 항목이 덮지 않은 말 하나. blocks 는 이것이 남았으면 완료가 아닌가(시키는 말투나 물음). 아니면 PM 의 도구 답에만 보인다. */
interface LooseWord { text: string; item: CheckItem | null; blocks: boolean; /** 이미 나눈 글에 남은 말의 자리. */ at?: { sourceKind: ItemSourceKind; sourceId: string; range: Range } }

/** 요청의 대표 말 가운데 아직 항목이 덮지 않은 말. 나누지 않은 글은 조각이 둘 이상일 때만(하나면 PM 의 완료가 곧 답이다). 지킬 글(전문)의 본문은 빼고 센다. */
function unsplit(store: Store, projectId: string, requestId: string): LooseWord[] {
  const text = checkModes(store, projectId).text !== "off";
  return checksBook(store).sources(requestId).flatMap(({ sourceKind, sourceId, body, whole, covered, drafted }): LooseWord[] => {
    if (body === null) return [];
    const full = text ? fullBody(store, projectId, sourceKind, sourceId, body) : [], outside = (p: Range) => !full.some(u => u.start < p.end && p.start < u.end);
    if (whole) {
      // 통째로 '못 함'이나 '시킨 말이 아님'이라 한 것은 까닭이 남아 있다. '했음'은 글의 어느 말까지인지 알 수 없어 나누게 한다.
      if (whole.state === "not_done" || whole.state === "not_ask") return [];
      const words = askPieces(body).filter(outside).map(p => body.slice(p.start, p.end));
      if (words.length < 2) return [];
      // 시킨 말이 하나뿐이고 나머지가 설명이면 나누지 않아도 PM 의 완료가 답이다.
      const several = words.filter(wantsAnswer).length > 1;
      return words.map(w => ({ text: w, item: whole, blocks: several && wantsAnswer(w) }));
    }
    const words = uncovered(body, covered, drafted).filter(outside).map(p => ({ text: body.slice(p.start, p.end), item: null, blocks: !!p.lost || wantsAnswer(body.slice(p.start, p.end)), at: { sourceKind, sourceId, range: { start: p.start, end: p.end } } }));
    // 전문을 두고 한 말도 전문도 아무 항목이 맡지 않았으면(끝에 붙은 다른 지시만 나눔) 전문을 한 줄로 남긴다.
    const first = full[0], taken = !first || covered.some(c => !outside(c) || c.end <= first.start);
    return taken ? words : [{ text: body.slice(first.start, first.end), item: null, blocks: true, at: { sourceKind, sourceId, range: { start: first.start, end: first.end } } }, ...words];
  });
}
/** 나누지 않은 통째 항목의 글에 시킨 말이 하나뿐인가(그 항목 하나가 곧 일 하나다). */
export function singleAsk(store: Store, projectId: string, requestId: string, item: CheckItem): boolean {
  return item.whole && !unsplit(store, projectId, requestId).some(w => w.item?.id === item.id && w.blocks);
}
function unsplitLine(store: Store, projectId: string, requestId: string): string | null {
  const words = unsplit(store, projectId, requestId);
  return words.length ? `아직 나누지 않은 말: ${some(words.map(w => said(w.text)), 5)}` : null;
}

/**
 * 수에 들지 않은 채 열려 있는 대표 말: 나누지 않은 말과, 조각이 하나뿐인 통째 항목(덧붙인 한 마디). 센 항목이 모두 끝났어도 이것이 있으면 다 끝난 것이 아니다.
 * but 은 셈에서 뺄 통째 항목이다.
 */
export function looseWords(store: Store, projectId: string, requestId: string, but: ReadonlySet<string> = new Set()): string[] {
  const words = unsplit(store, projectId, requestId).filter(w => w.blocks && !but.has(w.item?.id ?? "")), split = new Set(words.map(w => w.item?.id)), book = checksBook(store);
  return [...words.map(w => w.text), ...book.items(requestId).filter(i => i.whole && i.state === "open" && !split.has(i.id) && !but.has(i.id)).map(i => book.quoteOf(i)).filter((q): q is string => !!q)];
}

/** PM 의 지시 도구 답 끝에 붙는 줄(4-2·4-3). off 면 빈 목록. */
export function assignItemNotes(store: Store, pm: Member | undefined, plan: ItemPlan | null | undefined, items: readonly CheckItem[], requestIds: readonly string[]): string[] {
  if (!pm || checkModes(store, pm.projectId).items === "off") return [];
  return quietly("항목 안내를 만들지 못했습니다", () => {
    const book = checksBook(store), notes = (plan?.dropped ?? []).map(why => `items 하나를 뺐습니다. ${why}`);
    if (items.length) notes.push(`맡긴 항목: ${items.map(i => `${i.id} ${label(book, i)}`).join(", ")}`);
    else if (!plan && requestIds.some(id => book.items(id).length)) notes.push("이 지시가 맡은 항목을 적지 않았습니다");
    notes.push(...plan?.regrouped ?? []);
    if (plan) for (const id of new Set([...(plan.request ? [plan.request.id] : []), ...requestIds])) { const line = unsplitLine(store, pm.projectId, id); if (line) notes.push(line); }
    return notes;
  }, []);
}

// ---- 답 검사(4-4) ----

/** 답에 꼭 적을 것이 빠졌는가. 빠진 것을 말하는 글, 다 있으면 null. */
function missingPart(r: ItemResultInput): string | null {
  const note = r.note ?? "", ref = r.ref ?? "";
  if (r.state === "done") return Array.from(ref).length >= 2 ? null : "done 에는 ref(대표가 어디를 보면 되는지: 자료 id·주소·커밋·화면 이름)가 필요합니다";
  if (r.state === "answered") return note || ref ? null : "answered 에는 note(답)나 ref 가 필요합니다";
  if (r.state === "not_done") return letters(note) >= 6 ? null : "not_done 에는 note(까닭, 6자 이상)가 필요합니다";
  return note ? null : "not_ask 에는 note(까닭)가 필요합니다";
}
const toAnswer = (r: ItemResultInput): ItemAnswerInput => ({ itemId: bareId(r.item), state: r.state, note: r.note || null, ref: r.ref || null });

/** 검사 하나에서 걸린 것. 항목 검사와 글자 비교가 함께 쓰고, decideReturn 이 글 하나로 모은다. */
export interface Finding {
  mode: "watch" | "on";
  code: Extract<ErrorCode, "items_unanswered" | "item_not_yours" | "item_result_incomplete" | "item_needs_file" | "owner_text_changed" | "owner_words_invalid">;
  /** 돌려주는 글의 줄(무엇이 걸렸나)과 고치는 법. 머리('완료를 저장하지 않았습니다.')는 decideReturn 이 붙인다. */
  what: string[];
  fix: string;
  /** 걸린 채 받았을 때 PM 보고 글에 적는 짧은 말. */
  brief: string;
  /** 이 때문에 돌려보낸 횟수를 셀 항목·지킬 글. 모두 RETURNS_TOTAL 번을 넘겼으면 더 돌려보내지 않는다. */
  itemIds: string[];
  keepIds: string[];
  /** 고친 것 없이 같은 보고가 또 와서 받을 때 '했음'이나 '답함'으로 적지 않고 열어 둘 항목. */
  holds?: string[];
  /** 돌려보낸 기록에 함께 적을 것(번호와 수만). */
  detail?: Record<string, unknown>;
  /** 이것으로 돌려보냈을 때만 할 일(저장 거래 밖에서 부른다). */
  onReturn?: () => void;
}

/** 돌려주는 코드는 하나다. 글자가 함께 걸리면 owner_text_changed 이고(7절), 대표 말을 잘못 댔으면 그것부터 알린다. */
const FINDING_ORDER: readonly Finding["code"][] = ["owner_words_invalid", "owner_text_changed", "item_needs_file", "item_not_yours", "item_result_incomplete", "items_unanswered"];

/**
 * 직원의 완료 보고에서 걸린 것을 보고 돌려보낼지 정한다(4-6). 돌려보내면 횟수를 적고 던진다(부르는 쪽은 저장 거래 밖이어야 한다). 받으면 걸린 채 받은 것(mode on)과, 앞서 돌려보낸 것과 똑같은 보고였는지(repeated)를 돌려준다.
 * 받는 때: 이 턴에 이미 두 번 돌려보냄 · 고친 것 없이 같은 보고가 또 옴 · 항목과 지킬 글마다 통틀어 네 번을 넘김 · 급한 지시의 완료.
 */
export function decideReturn(store: Store, member: Member, findings: readonly Finding[], report: { runId: string | null; hash: string; urgent: boolean }): { marked: Finding[]; repeated: boolean } {
  const book = checksBook(store), base = { projectId: member.projectId, place: "post" as const, memberId: member.id, runId: report.runId, attemptHash: report.hash };
  const worst = (list: readonly Finding[]) => FINDING_ORDER.find(code => list.some(f => f.code === code))!;
  const watch = findings.filter(f => f.mode === "watch"), on = findings.filter(f => f.mode === "on");
  const returned = (mode: Finding["mode"], list: readonly Finding[]) => {
    book.noteReturned({ ...base, mode, code: worst(list), detail: Object.assign({}, ...list.map(f => f.detail ?? {})) }, { itemIds: list.flatMap(f => f.itemIds), keepIds: list.flatMap(f => f.keepIds) });
    for (const f of list) f.onReturn?.();
  };
  if (watch.length) returned("watch", watch);
  if (!on.length) return { marked: [], repeated: false };
  const spent = (f: Finding) => {
    const counts = [...f.itemIds.map(id => book.item(id)?.returns ?? 0), ...f.keepIds.map(id => book.keep(id)?.returns ?? 0)];
    return counts.length > 0 && counts.every(n => n >= RETURNS_TOTAL);
  };
  const back = on.filter(f => !spent(f));
  const repeated = book.returnedBefore(member.projectId, member.id, report.hash);
  const pass = report.urgent ? "urgent" : !back.length ? "returns_total" : report.runId && book.returnedCount({ place: "post", runId: report.runId }) >= RETURNS_PER_RUN ? "returns_run"
    : repeated ? "same_report" : null;
  const itemIds = [...new Set(on.flatMap(f => f.itemIds))], keepIds = [...new Set(on.flatMap(f => f.keepIds))];
  if (pass) {
    book.record({ ...base, mode: "on", result: "sent_marked", code: worst(on), detail: { why: pass, itemIds, keepIds } });
    return { marked: on, repeated };
  }
  returned("on", back);
  const [head, ...rest] = back.flatMap(f => f.what);
  throw new ApiError(400, [`완료를 저장하지 않았습니다. ${head}`, ...rest, ...new Set(back.map(f => f.fix))].join("\n"), worst(back));
}

// ---- 4-5 (가) 직원의 post ----

/** recordPost 에 넘기는, 검사가 보는 보고. */
export interface CheckedPost { kind: string; title: string; body?: string; fileIds?: readonly string[]; results?: readonly ItemResultInput[]; ownerWords?: readonly { piece: string; quote: string }[] }
/** 검사를 마친 보고에서 저장할 것. */
export interface PostCheck {
  /** 이 턴의 지시들. */
  deliveryIds: string[];
  /** 답을 적을, 앞서 받은 지시들(그때 답하지 않은 항목에 이제 답했다). */
  lateIds: string[];
  answers: ItemAnswerInput[];
  /** 적지 않은 답의 까닭(직원에게 알린다). */
  dropped: string[];
  /** 걸린 채 받은 것(mode on). */
  marked: Finding[];
}

/** 이 직원의 지금 턴에 이어진 전달. 직접 띄운 직원은 실행 기록이 없어, 받아 갔고 아직 답하지 않은 항목이 있는 지시로 본다. */
export function reportDeliveries(store: Store, member: Member): string[] {
  if (member.origin !== "manual") return [...turnDeliveryIds(store, member)];
  return checksBook(store).waitingDeliveries(member.id).filter(id => store.getDelivery(id)?.status === "delivered");
}

/**
 * 앞서 받은 지시에서 맡고 아직 답하지 않은 항목(지금 턴의 것은 뺀다). '아직'으로 남긴 항목을 나중 턴에 끝냈을 때 그 답도 받는다.
 * 직접 띄운 직원은 답하지 않은 지시가 모두 지금 일이라 여기에는 없다.
 */
export function lateItems(store: Store, member: Member, deliveryIds: readonly string[]): { deliveryId: string; item: CheckItem; name: string | null }[] {
  const book = checksBook(store), now = new Set([...deliveryIds, ...book.assigned(deliveryIds, member.id).map(a => a.item.id)]);
  return book.waitingDeliveries(member.id).filter(id => !now.has(id) && store.getDelivery(id)?.status === "delivered")
    .flatMap(id => book.assigned([id], member.id).filter(a => !a.answer && !now.has(a.item.id)).map(a => ({ deliveryId: id, item: a.item, name: a.name })));
}

/**
 * 직원의 보고를 저장하기 전에 본다(저장 거래 밖). 걸리면 400 을 던지고, 받을 것이면 저장할 답을 돌려준다. 볼 것이 없으면 null.
 * text 는 글자 비교(지킬 글, flows/text-checks.ts reviewPostText)가 찾은 것이다: 항목과 함께 글 하나로 돌려준다.
 */
export function checkPost(store: Store, member: Member, post: CheckedPost, text: readonly Finding[] = []): PostCheck | null {
  if (member.kind !== "worker") return null;
  const { items: mode } = checkModes(store, member.projectId);
  if (mode === "off") return null;
  let runId: string | null = null;
  try {
    const book = checksBook(store), done = post.kind === "완료";
    runId = runOf(store, member.id);
    const deliveryIds = reportDeliveries(store, member), assigned = book.assigned(deliveryIds, member.id);
    const findings: Finding[] = done ? [...text] : [];
    if (!assigned.length && !post.results?.length && !findings.length) return null;
    const answers: ItemAnswerInput[] = [], strange: string[] = [], again: string[] = [], partial: { id: string; why: string }[] = [];
    const late = post.results?.length ? lateItems(store, member, deliveryIds) : [];
    for (const r of post.results ?? []) {
      const id = bareId(r.item), why = missingPart(r);
      if (!assigned.some(a => a.item.id === id) && !late.some(l => l.item.id === id)) (book.links(id).some(l => l.memberId === member.id && l.state) ? again : strange).push(id);
      else if (why) partial.push({ id, why });
      else answers.push(toAnswer(r));
    }
    const answering = new Set(answers.map(a => a.itemId));
    const pending = assigned.filter(a => !a.answer && a.item.state === "open" && !answering.has(a.item.id)).map(a => ({ id: a.item.id, name: label(book, a.item, a.name) }));
    // 돌려보낸 횟수를 셀 턴이 없으면(직접 띄운 직원) 맡지 않은 번호 때문에는 막지 않는다. 끝없이 되돌릴 수 있다.
    if (done && strange.length && runId) findings.push({ mode, code: "item_not_yours", itemIds: [], keepIds: [], brief: "맡지 않은 항목 번호",
      what: ["이 지시에서 맡은 항목이 아닙니다.", ...someLines(strange.map(id => `- ${id}`))], fix: assigned.length ? `맡은 항목은 ${assigned.map(a => a.item.id).join(", ")} 입니다. results 에서 다른 번호를 빼고 다시 부르세요.` : "맡은 항목이 없는 지시입니다. results 를 빼고 다시 부르세요." });
    if (done && partial.length) findings.push({ mode, code: "item_result_incomplete", itemIds: partial.map(p => p.id), keepIds: [], brief: `답에 빠진 칸이 있는 항목 ${some(partial.map(p => p.id), 3)}`,
      what: ["항목 답에 빠진 칸이 있습니다.", ...someLines(partial.map(p => `- ${p.id}: ${p.why}`))], fix: "빠진 칸을 채워 post 를 다시 부르세요." });
    // 하나라도 답했으면 받는다. 한 턴에 두 일을 받아 하나만 끝낸 보고가 막히지 않게, 나머지는 '아직'으로 남긴다.
    if (done && pending.length && !answers.length && !partial.length && !assigned.some(a => a.answer)) findings.push({ mode, code: "items_unanswered", itemIds: pending.map(i => i.id), keepIds: [], brief: `답하지 않은 항목 ${some(pending.map(i => i.name), 5)}`,
      what: ["맡은 항목에 답이 없습니다.", ...someLines(pending.map(i => `- ${i.id} ${i.name}`))],
      fix: "post 를 다시 부르며 results 에 답하세요. 했으면 done 과 ref(어디를 보면 되는지), 못 했으면 not_done 과 까닭입니다. 아직 하는 중인 항목은 적지 않아도 됩니다. 하나도 끝나지 않았으면 kind 를 진행으로 남기세요." });
    const kept = { deliveryIds, lateIds: [...new Set(late.filter(l => answering.has(l.item.id)).map(l => l.deliveryId))] };
    const dropped = [...strange.map(id => `${id}: 이 지시에서 맡은 항목이 아닙니다`), ...again.map(id => `${id}: 앞선 보고에서 이미 답한 항목입니다`), ...partial.map(p => `${p.id}: ${p.why}`)];
    if (!findings.length) {
      if (done) book.record({ projectId: member.projectId, mode, place: "post", memberId: member.id, runId, result: "pass", detail: { items: assigned.length, answered: answers.length, open: pending.length } });
      return { ...kept, answers, dropped, marked: [] };
    }
    // 옛 도구를 든 세션은 답할 칸이 없다. 돌려보내지 않고 항목을 열어 둔다(PM 이 채운다).
    if (!book.hasCheckTools(member.id)) {
      book.record({ projectId: member.projectId, mode, place: "post", memberId: member.id, runId, result: "not_compared", code: "old_tools", detail: { items: assigned.length, open: pending.length } });
      return { ...kept, answers, dropped, marked: [] };
    }
    const hash = attemptHash({ title: post.title, body: post.body ?? "", files: post.fileIds ?? [], results: post.results ?? [], words: post.ownerWords ?? [], deliveries: [...deliveryIds].sort() });
    const urgent = deliveryIds.some(id => { const d = store.getDelivery(id); return !!d?.urgent && d.kind === "instruction"; });
    const { marked, repeated } = decideReturn(store, member, findings, { runId, hash, urgent });
    // 고친 것 없는 되풀이는 지름길이 되지 않게 그 항목을 열어 둔다(4-6). 받은 까닭이 횟수여도 같다. PM 이 보고 채우거나 다시 맡긴다.
    const holds = new Set(repeated ? marked.flatMap(f => f.holds ?? []) : []), held = answers.filter(a => (a.state === "done" || a.state === "answered") && holds.has(a.itemId));
    return { ...kept, answers: answers.filter(a => !held.includes(a)), dropped: [...dropped, ...held.map(a => `${a.itemId}: 고친 것 없이 같은 보고라 '${STATE_TEXT[a.state]}'으로 적지 않았습니다`)], marked };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    noteBroken(store, { projectId: member.projectId, mode, place: "post", memberId: member.id, runId }, e);
    return null;
  }
}

/** 앞선 턴에 맡고 아직 답하지 않은 항목을 완료 보고의 도구 답에서 알린다(막지 않는다). 심사·빌드를 기다렸다 나중 턴에 끝낸 일의 답이 비지 않게. 답할 칸이 없는 옛 도구면 null. */
function lateLine(store: Store, member: Member, message: Message): string | null {
  if (member.kind !== "worker" || message.kind !== "완료" || checkModes(store, member.projectId).items === "off") return null;
  return quietly("앞서 맡은 항목을 읽지 못했습니다", () => {
    const book = checksBook(store);
    if (!book.hasCheckTools(member.id)) return null;
    const late = lateItems(store, member, reportDeliveries(store, member)).filter(l => l.item.state === "open"), held = heldIds(store, late.map(l => l.item));
    const items = new Map(late.filter(l => !held.has(l.item.id)).map(l => [l.item.id, `${l.item.id} ${label(book, l.item, l.name)}`]));
    return items.size ? `앞서 맡은 항목에 아직 답이 없습니다: ${some([...items.values()], 5)}. 이 가운데 끝난 것이 있으면 kind 진행으로 post 를 불러 results 에 답하세요` : null;
  }, null);
}

/** 보고를 저장한 거래 안에서 답을 적고, 직원의 도구 답(reply)과 PM 보고 글(report)에 붙일 줄을 만든다. */
export function savePostAnswers(store: Store, member: Member, check: PostCheck | null, message: Message): { reply: string[]; report: string[] } {
  const none = { reply: [] as string[], report: [] as string[] };
  if (!check) {
    const line = lateLine(store, member, message);
    if (line) return { reply: [line], report: [] };
    // 비서 모드나 검사를 끈 동안에도 이미 맡은 항목은 어느 보고였는지 적어 둔다(다시 켜면 [빈 항목] 에 보인다).
    if (member.kind === "worker" && message.kind === "완료" && checkModes(store, member.projectId).items === "off") quietly("꺼 둔 동안 온 보고를 적지 못했습니다", () => checksBook(store).noteOffReport(reportDeliveries(store, member), member.id, message.id), 0);
    return none;
  }
  try {
    return store.transaction(() => {
      const book = checksBook(store), refused = check.answers.filter(a => a.state === "not_done");
      // 0.5.1: 대표가 미뤄 멈춘 일은 못 한 일이 아니다. 적으면 보류에서 막힘으로 간다. 정말 막혔으면 막힘 보고로 온다.
      const parked = heldIds(store, refused.flatMap(a => book.item(a.itemId) ?? [])), answers = check.answers.filter(a => a.state !== "not_done" || !parked.has(a.itemId));
      if (answers.length) book.recordAnswers({ memberId: member.id, deliveryIds: [...check.deliveryIds, ...check.lateIds], reportMessageId: message.id, answers });
      const mine = book.assigned(check.deliveryIds, member.id).filter(a => !parked.has(a.item.id) && (a.answer || a.item.state !== "replaced"));
      const left = mine.filter(a => !a.answer && a.item.state === "open").map(a => label(book, a.item, a.name));
      const early = book.assigned(check.lateIds, member.id).filter(a => a.answer && !mine.some(m => m.item.id === a.item.id) && check.answers.some(x => x.itemId === a.item.id));
      const reply: string[] = [], report: string[] = [];
      if (mine.length && (message.kind === "완료" || answers.length)) reply.push(`항목 ${mine.length}개 ${left.length ? `중 ${mine.length - left.length}개 답함. 아직: ${some(left, 5)}` : "모두 답함"}`);
      if (early.length) reply.push(`앞서 받은 지시의 항목에도 답을 적었습니다: ${some(early.map(a => label(book, a.item, a.name)), 5)}`);
      if (check.dropped.length) reply.push(`적지 않은 답: ${some(check.dropped, 5, " / ")}`);
      if (parked.size) reply.push(`대표가 나중으로 미룬 일이라 '못 함'으로 적지 않고 보류로 두었습니다: ${some([...parked].flatMap(id => { const item = book.item(id); return item ? [label(book, item)] : []; }), 5)}`);
      const later = lateLine(store, member, message);
      if (later) reply.push(later);
      if (check.marked.length) report.push(`[서버 검사] 걸린 채 온 보고입니다: ${check.marked.map(f => f.brief).join(" / ")}`);
      else if (message.kind === "완료" && left.length) report.push(`[항목] ${mine.length}개 중 ${mine.length - left.length}개 답함. 아직: ${some(left, 5)}`);
      if (message.kind === "완료" && check.dropped.length) report.push(`[항목] 적지 않은 답: ${some(check.dropped, 5, " / ")}`);
      // 직원은 시킨 말이 아니라는데 대표 말에 시키는 말투가 있어 열어 둔 것(4-4 의 5)은 PM 이 다시 본다.
      const again = [...mine, ...early].filter(a => a.answer === "not_ask" && a.item.state === "open").map(a => `${a.item.id} ${label(book, a.item, a.name)}(${clipLine(a.item.note ?? "", 60)})`);
      if (again.length) report.push(`[항목] 직원은 시킨 말이 아니라고 했지만 대표 말은 시키는 말투입니다. 다시 보세요: ${some(again, 5)}`);
      return { reply, report };
    });
  } catch (e) {
    const mode = checkModes(store, member.projectId).items;
    if (mode !== "off") noteBroken(store, { projectId: member.projectId, mode, place: "post", memberId: member.id, runId: null }, e);
    return none;
  }
}

/** 보고 없이 턴을 끝낸 직원의 자동 알림에 붙이는 줄(4-7). 그 턴의 전달(앞 실행까지)을 준다. */
export function unansweredLine(store: Store, member: Member, deliveryIds: Iterable<string>): string | null {
  if (checkModes(store, member.projectId).items === "off") return null;
  return quietly("답하지 않은 항목을 읽지 못했습니다", () => {
    const book = checksBook(store), left = book.assigned([...deliveryIds], member.id).filter(a => !a.answer && a.item.state === "open");
    return left.length ? `답하지 않은 항목: ${some(left.map(a => `${a.item.id} ${label(book, a.item, a.name)}`), 5)}` : null;
  }, null);
}

/**
 * 완료를 돌려받은 직원이 그 뒤 진행·알림 글로 턴을 끝냈으면 그 마지막 글(그 글은 PM 을 깨우지 않는다). 턴이 끝날 때 부른다.
 * 그 뒤 결과 보고(완료·막힘·질문·답변)를 냈거나 열린 결재가 있으면 PM 이 이미 아는 일이라 null 이다. 보고 보완 턴이면 원 실행에서 돌려보낸 것도 본다.
 */
export function progressAfterReturn(store: Store, member: Member, run: { runId: string; deliveryIds: readonly string[] }): Message | null {
  if (member.kind !== "worker" || checkModes(store, member.projectId).items === "off") return null;
  return quietly("돌려보낸 뒤의 보고를 읽지 못했습니다", () => {
    const ids = new Set<string>(), next = [run];
    for (let r = next.pop(); r; r = next.pop()) {
      if (ids.has(r.runId)) continue;
      ids.add(r.runId);
      for (const id of r.deliveryIds) {
        const source = /^\[시스템\] 보고 보완: 실행 (\S+)의/.exec(store.getDelivery(id)?.text ?? "")?.[1], before = source ? store.getExecutionJournal(source) : null;
        if (before) next.push(before);
      }
    }
    const back = checksBook(store).lastReturned(member.id, [...ids]);
    if (!back || store.listOpenDecisionsByMember(member.id).length) return null;
    const rows = store.db.query("SELECT id, kind FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? ORDER BY at, rowid").all(member.projectId, member.id, back) as { id: string; kind: string }[];
    if (rows.some(r => ["완료", "막힘", "질문", "답변"].includes(r.kind))) return null;
    const last = rows.filter(r => r.kind === "진행" || r.kind === "알림").at(-1);
    return last ? store.getMessage(last.id) : null;
  }, null);
}

// ---- 4-5 (나) PM 의 owner_notify ----

/** 항목을 맡아 아직 하는 중인가: 지시가 아직 안 들어갔거나, 그 턴이 돌거나, 그 직원이 결재 답을 기다린다. */
function working(store: Store, link: { memberId: string; deliveryId: string }): boolean {
  const delivery = store.getDelivery(link.deliveryId);
  return (!!delivery && delivery.status !== "delivered" && delivery.status !== "failed") || turnDeliveryIds(store, { id: link.memberId }).has(link.deliveryId) || store.listOpenDecisionsByMember(link.memberId).length > 0;
}
/** 열린 항목이 왜 비었나. */
function whyOpen(book: ChecksBook, item: CheckItem): string {
  const waiting = book.links(item.id).filter(l => !l.state && !l.closed);
  if (waiting.length) return `${[...new Set(waiting.map(l => l.memberName ?? l.memberId))].join(", ")} 답 없음${item.note ? `, ${clipLine(item.note, 60)}` : ""}`;
  return item.note ? `다시 볼 것: ${clipLine(item.note, 60)}` : "맡은 이 없음";
}

/** 이 가운데 대표가 보류한, 아직 답이 없거나 못 한 일. */
const heldIds = (store: Store, items: readonly CheckItem[]): Set<string> => new Set(heldAmong(store, items.filter(i => i.state === "open" || i.state === "not_done")).map(i => i.id));

interface Left { total: number; lines: string[]; names: string[]; itemIds: string[]; /** 이 완료가 곧 답인, 조각이 하나뿐인 통째 항목. */ settle: string[] }
function leftOf(store: Store, projectId: string, requestId: string): Left {
  // 0.5.1: 대표가 나중에 하라고 한 일은 남은 것으로 세지 않는다(완료를 어떻게 받을지는 ownerNotify 가 정한다).
  const book = checksBook(store), all = book.items(requestId), held = heldIds(store, all), items = all.filter(i => !held.has(i.id)), words = unsplit(store, projectId, requestId).filter(w => w.blocks && !held.has(w.item?.id ?? ""));
  const unsplitIds = new Set(words.map(w => w.item?.id));
  // 나누지 않고 여러 직원에게 맡긴 한 마디는 맡은 이가 모두 답해야 끝난다(한 직원의 일이면 PM 의 완료가 곧 답이다).
  const waiting = items.filter(i => i.whole && i.state === "open" && !unsplitIds.has(i.id) && book.waiting(i.id).length > 0 && new Set(book.links(i.id).map(l => l.memberId)).size > 1);
  const named = items.filter(i => !i.whole && i.state !== "not_ask" && !book.attachedTo(i)), open = [...named.filter(i => i.state === "open"), ...waiting];
  return {
    total: named.length + waiting.length + items.filter(i => i.whole && i.state === "not_done").length + words.length,
    lines: [...open.map(i => `- ${i.id} ${label(book, i)} — ${whyOpen(book, i)}`), ...words.map(w => `- 아직 나누지 않은 말: ${said(w.text)}`)],
    names: [...open.map(i => clipLine(label(book, i), 40)), ...words.map(w => said(w.text, 40))],
    itemIds: [...open.map(i => i.id), ...new Set(words.flatMap(w => w.item ? [w.item.id] : []))],
    settle: items.filter(i => i.whole && i.state === "open" && !unsplitIds.has(i.id) && !waiting.includes(i)).map(i => i.id),
  };
}

/** owner_notify 의 검사 결과. */
export interface NotifyCheck {
  /** 완료로 닫으며 서버가 채울 항목. */
  settle: string[];
  /** 세 번째라 '일부 끝'으로 받는다: 요청을 닫지 않는다. 남은 것의 이름. */
  partial: string[] | null;
  /** 적지 않은 답의 까닭(PM 에게 알린다). */
  dropped: string[];
}

/** PM 이 직접 확인한 답을 적는다. strict 면 하나라도 틀리면 모두 되돌리고 던진다. 아니면 틀린 것만 빼고 까닭을 돌려준다. */
export function settleResults(store: Store, pm: Member, results: readonly ItemResultInput[], strict: boolean): string[] {
  const book = checksBook(store), dropped: string[] = [];
  store.transaction(() => {
    for (const r of results) {
      const answer = toAnswer(r), item = book.item(answer.itemId), why = missingPart(r);
      const fail = (error: ApiError) => { if (strict) throw error; dropped.push(error.message); };
      if (!item || item.projectId !== pm.projectId) { fail(itemNotFound(r.item)); continue; }
      if (why) { fail(new ApiError(400, `항목 답에 빠진 칸이 있습니다. ${item.id} ${label(book, item)}: ${why}`, "item_result_incomplete")); continue; }
      // 0.5.1: '보류'를 '못 함'으로 적으면 대표가 미룬 일이 막힘으로 간다.
      if (answer.state === "not_done" && heldIds(store, [item]).size) { fail(new ApiError(409, `대표가 나중에 하기로 한 일입니다: ${item.id} ${label(book, item)}. 못 한 일이 아니니 results 에서 빼세요`, "request_held")); continue; }
      const done = book.settleByPm(pm.id, answer);
      if (!done.ok) fail(done.code === "item_not_found" ? itemNotFound(r.item)
        : new ApiError(409, `직원이 못 했다고 한 항목입니다: ${item.id} ${label(book, item)}. 다시 맡겨 직원이 했다고 답해야 바뀝니다. 못 한 채로 끝내려면 이 항목은 results 에서 빼세요`, "item_worker_said_no"));
    }
  });
  return dropped;
}

/** 막힌 일을 PM 이 빼거나 답을 적어 막힌 것이 더 없으면 요청의 단계도 막힘에서 푼다. 두면 남은 일이 앞의 까닭으로 막힌 것처럼 전해진다. */
function liftStage(store: Store, requestId: string | null | undefined): void {
  const requests = secretaryBook(store), request = requestId ? requests.request(requestId) : null;
  if (request?.stage !== "blocked" || liveBlocks(store, request.id).length || checksBook(store).items(request.id).some(i => i.state === "not_done")) return;
  const links = request.links.filter(l => l.reportedKind !== "완료" && l.reportedKind !== "막힘").map(l => store.getDelivery(l.deliveryId)?.status);
  requests.setStage(request.id, links.includes("delivered") ? "in_progress" : links.some(s => s && s !== "failed") ? "assigned" : "accepted", null);
}

/**
 * PM 의 owner_notify 를 저장하기 전에 본다(저장 거래 밖). results 는 종류와 상관없이 적는다. 완료인데 빈 것이 있으면 409 items_left 를 던지고,
 * 요청마다 두 번 돌려보낸 뒤에는 '일부 끝'(partial)으로 받게 한다. off 면 null.
 */
export function checkNotify(store: Store, pm: Member, request: OwnerRequest | null, kind: string, results: readonly ItemResultInput[] | undefined): NotifyCheck | null {
  const { items: mode } = checkModes(store, pm.projectId);
  if (mode === "off") return null;
  const closing = kind === "완료" && !!request && !CLOSED_STAGES.has(request.stage), requestId = request?.id ?? null;
  let runId: string | null = null;
  try {
    const book = checksBook(store);
    runId = runOf(store, pm.id);
    const base = { projectId: pm.projectId, mode, place: "owner_notify" as const, memberId: pm.id, runId, requestId };
    const again = requestId ? book.returnedCount({ place: "owner_notify", requestId }) : 0;
    let dropped: string[] = [];
    if (results?.length) {
      try { dropped = settleResults(store, pm, results, mode === "on" && closing && again < RETURNS_PER_RUN); }
      catch (e) { if (e instanceof ApiError) book.noteReturned({ ...base, code: e.code }, {}); throw e; }
      if (kind !== "완료" && kind !== "막힘") for (const id of new Set(results.map(r => book.item(bareId(r.item))?.requestId))) liftStage(store, id);
    }
    if (!closing) return { settle: [], partial: null, dropped };
    const left = leftOf(store, pm.projectId, requestId!);
    if (!left.lines.length) {
      book.record({ ...base, result: "pass", detail: { items: left.total, settled: left.settle.length } });
      return { settle: left.settle, partial: null, dropped };
    }
    if (!book.hasCheckTools(pm.id)) {
      book.record({ ...base, result: "not_compared", code: "old_tools", detail: { items: left.total, open: left.lines.length } });
      return { settle: left.settle, partial: null, dropped };
    }
    const spent = left.itemIds.length > 0 && left.itemIds.every(id => (book.item(id)?.returns ?? 0) >= RETURNS_TOTAL);
    if (mode === "on" && (again >= RETURNS_PER_RUN || spent)) {
      book.record({ ...base, result: "sent_marked", code: "items_left", detail: { itemIds: left.itemIds, open: left.lines.length } });
      return { settle: left.settle, partial: left.names, dropped };
    }
    book.noteReturned({ ...base, code: "items_left", detail: { items: left.total, open: left.lines.length } }, { itemIds: left.itemIds });
    if (mode === "watch") return { settle: left.settle, partial: null, dropped };
    throw new ApiError(409, [`요청을 끝내지 않았습니다. ${left.total}가지 중 답이 없는 것이 ${left.lines.length}가지입니다.`, ...someLines(left.lines),
      `직접 확인했으면 owner_notify 의 results 로 답을 채워 다시 부르세요. 할 일이 남았으면 맡기세요. 시킨 말이 아니면 request_items 의 not_ask 로 적으세요. 일부만 먼저 알리려면 kind 를 알림으로 남기세요.${results?.length ? " 이번에 준 results 는 적어 두었습니다." : ""}`].join("\n"), "items_left");
  } catch (e) {
    if (e instanceof ApiError) throw e;
    noteBroken(store, { projectId: pm.projectId, mode, place: "owner_notify", memberId: pm.id, runId, requestId }, e);
    return null;
  }
}

/** 완료로 닫는 거래 안에서: 이 완료가 곧 답인 항목을 채운다. */
export function settleByNotice(store: Store, check: NotifyCheck | null, messageId: string): void {
  if (check?.settle.length && !check.partial) quietly("완료로 끝난 항목을 적지 못했습니다", () => checksBook(store).settleByServer(check.settle, `#${messageId}`), undefined);
}

/**
 * 비서 소식 끝에 붙는 남은 수(4-7). on 일 때만 있다. request 를 준 알림이면 그 요청, 아니면 PM 의 이 턴에 이어진 열린 요청 셋까지.
 * 항목이 하나뿐인 요청에는 붙이지 않는다(못 한 것이 있으면 그 까닭만).
 */
export function countsLine(store: Store, pm: Member, request: OwnerRequest | null): string {
  if (checkModes(store, pm.projectId).items !== "on") return "";
  return quietly("남은 수를 세지 못했습니다", () => {
    const requests = request ? [request] : openRequestsOf(store, pm.projectId, turnDeliveryIds(store, pm)).slice(0, 3);
    const lines = requests.map(r => {
      const text = countText(store, r.projectId, r.id);
      return text && `${request ? "이 요청" : `요청 #${r.id}`} ${text}`;
    }).filter(Boolean);
    return lines.length ? ` · ${lines.join(" · ")}` : "";
  }, "");
}
/** left 는 '일부 끝'일 때 남은 것의 이름이다: 셀 것이 하나 이하면 그대로 늘어놓는다. 0.5.1: 대표가 보류한 일은 '남은 것'이나 '못 했어요'가 아니라 따로 적는다. */
function countText(store: Store, projectId: string, requestId: string, left?: readonly string[], heldNames?: readonly string[]): string {
  const book = checksBook(store), items = book.items(requestId), later = heldIds(store, items), held = heldNames ?? items.filter(i => later.has(i.id) && !book.attachedTo(i)).map(i => book.nameOf(i));
  const now = book.overview(requestId, later), { openNames, notDone } = now, counts = { ...now.counts, total: book.overview(requestId).counts.total };
  // 센 것은 다 끝났는데 나누지 않은 말이 남았다: '2가지 중 2 끝'이라고 하면 다 된 줄로 읽힌다. '남은 것'에는 센 항목만 넣어 앞의 수와 맞춘다.
  const loose = counts.total > 1 ? looseWords(store, projectId, requestId, later).map(w => said(w, 40)) : [], names = counts.total > 1 ? openNames : left ?? [];
  const head = !loose.length || counts.open ? `${counts.total}가지 중 ${counts.done} 끝` : counts.done === counts.total ? `나눈 ${counts.total}가지는 끝` : `나눈 ${counts.total}가지 중 ${counts.done} 끝`;
  return [
    counts.total > 1 ? head : "",
    names.length ? `남은 것: ${some(names.map(n => clipLine(n, 40)), 3)}` : "",
    loose.length ? `나누지 않은 말 있음: ${some(loose, 3)}` : "",
    notDone.length ? `${notDone.length}가지는 못 했어요: ${some(notDone.map(n => `${clipLine(n.text, 40)}(${clipLine(n.note, 80)})`), 3)}` : "",
    held.length ? `나머지 ${held.length}가지는 보류(${some(held.map(n => clipLine(n, 40)), 3)})` : "",
  ].filter(Boolean).join(", ");
}
/** '일부 끝' 소식의 몸: `4가지 중 3 끝, 남은 것: …`. held 는 대표가 보류한 일의 이름이다. */
export function partialText(store: Store, request: Pick<OwnerRequest, "id" | "projectId">, left: readonly string[], held: readonly string[] = []): string {
  return quietly("남은 수를 세지 못했습니다", () => countText(store, request.projectId, request.id, left, held), `남은 것: ${some([...left, ...held], 3)}`);
}

/** 요청을 끝내는데 지킬 글을 일부만 견줬다(PM 이 남은 항목을 직접 채웠거나 직원들이 나눠 맡음): 전체를 견준 적이 없다고 알린다. */
function uncomparedLine(store: Store, request: OwnerRequest): string | null {
  if (checkModes(store, request.projectId).text !== "on" || CLOSED_STAGES.has(request.stage)) return null;
  return quietly("견주지 않은 지킬 글을 읽지 못했습니다", () => {
    const book = checksBook(store), runs = book.requestTexts(request.id).filter(r => (r.code === "partial" || r.detail.part) && book.keep(r.keepId!)?.kind === "full");
    return runs.length ? `대표가 그대로 쓰라고 준 글 전체를 견준 적이 없습니다: ${some(runs.map(r => `${r.keepId}${r.detail.part ? `(일부만 견줬고 다른 곳 ${r.detail.diffs})` : ""}`), 5)}. 끝난 자료를 대표 글과 직접 견주세요` : null;
  }, null);
}

/** 완료의 도구 답에 붙는 줄(4-7). request_id 없이 왔으면 이 턴에 이어진 열린 요청을, 있으면 다 견주지 않은 지킬 글을 알린다. 알릴 것이 없으면 null. */
export function closeRequestHint(store: Store, pm: Member, kind: string, request: OwnerRequest | null): string | null {
  if (request) return kind === "완료" ? uncomparedLine(store, request) : null;
  if (kind !== "완료" || checkModes(store, pm.projectId).items === "off") return null;
  return quietly("이 턴의 요청을 읽지 못했습니다", () => {
    const open = openRequestsOf(store, pm.projectId, turnDeliveryIds(store, pm)).slice(0, 3);
    return open.length ? `요청 ${open.map(r => `#${r.id}`).join(", ")} 를 끝낸 것이면 request_id 를 넣어 다시 남기세요` : null;
  }, null);
}

// ---- 4-7 PM 입력의 [빈 항목] ----

const OPEN_HEAD = "[빈 항목]";
/**
 * PM 에게 봉투를 보내려 할 때 부른다: 아무도 하고 있지 않은 열린 항목이 바뀌었으면 깨우지 않는 시스템 글 한 건을 대기열에 넣어 돌려준다(같은 봉투에 싣는다).
 * 맡아서 하는 중인 항목, 이 봉투로 막 받는 요청의 항목, PM 의 완료가 곧 답인(시킨 말이 하나뿐인) 요청은 뺀다.
 */
export function takeOpenItemsNotice(store: Store, member: Member, fresh: readonly Delivery[]): Delivery | null {
  if (member.kind !== "conductor" || checkModes(store, member.projectId).items === "off") return null;
  return quietly("빈 항목 줄을 만들지 못했습니다", () => {
    const book = checksBook(store), arriving = new Set(requestIdsOf(store, fresh.filter(d => d.kind === "request")));
    const items = book.openItems(member.projectId), held = heldIds(store, items.map(({ item }) => item));
    const open = items.filter(({ item, waiting }) => {
      if (held.has(item.id)) return false;
      if (item.requestId && arriving.has(item.requestId)) return false;
      if (waiting.some(link => working(store, link))) return false;
      return !item.whole || !item.requestId || unsplit(store, item.projectId, item.requestId).some(w => w.blocks && w.item?.id === item.id);
    }).map(({ item }) => item);
    if (!open.length) return null;
    const text = formatSystem(`${OPEN_HEAD} ${open.length} — ${some(open.map(i => `${i.id} ${label(book, i)}(${whyOpen(book, i)})`), 5)}`);
    const last = store.db.query("SELECT text FROM deliveries WHERE member_id = ? AND kind = 'system' AND text LIKE ? ORDER BY rowid DESC LIMIT 1").get(member.id, `${formatSystem(OPEN_HEAD)}%`) as { text: string } | null;
    return last?.text === text ? null : store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text, wake: false });
  }, null);
}

// ---- 도구의 모양(6-1) ----

/** 이 직원의 세션이 받아 간 도구 목록의 모양을 적는다: 항목에 답하는 칸이 있으면 checks1, 아니면 plain. 비서·본사 AI 는 검사하지 않아 적지 않는다. */
export function noteAgentTools(store: Store, member: Member, tools: readonly { name: string; inputSchema: Record<string, unknown> }[]): void {
  if (member.kind !== "worker" && member.kind !== "conductor") return;
  const has = (name: string) => "results" in ((tools.find(t => t.name === name)?.inputSchema.properties as object | undefined) ?? {});
  quietly("도구 모양을 적지 못했습니다", () => checksBook(store).noteToolShape(member.id, has(member.kind === "worker" ? "post" : "owner_notify") ? "checks1" : "plain"), undefined);
}

// ---- request_items 도구 ----

export interface RequestItemsArgs {
  request_id?: string;
  split?: { quote: string; text: string }[];
  settle?: ItemResultInput[];
  not_ask?: { quote: string; note: string }[];
  wait?: { item: string; for: string; until?: string }[];
  keep?: { message_id: string; from?: string; to?: string; items?: string[] }[];
  unkeep?: { keep: string; reason: string; quote: string; text?: string }[];
}

/** PM 이 항목 목록을 보고 고친다. 한 번의 호출은 거래 하나다: 하나라도 틀리면 모두 되돌리고 어느 것이 틀렸는지 말한다. */
export function manageItems(store: Store, pm: Member, a: RequestItemsArgs): string {
  const book = checksBook(store), turn = () => openRequestsOf(store, pm.projectId, turnDeliveryIds(store, pm));
  const request = a.request_id ? secretaryBook(store).request(bareId(a.request_id)) : null;
  if (a.request_id && request?.projectId !== pm.projectId) throw new ApiError(404, `요청을 찾을 수 없습니다: ${a.request_id}`, "request_not_found");
  const added: string[] = [], linked = new Map<string, string[]>();
  let regrouped: string[] = [];
  const changed = store.transaction(() => {
    const touched = new Set<string>();
    if (a.split?.length || a.not_ask?.length) {
      const open = request ? [request] : turn();
      if (open.length !== 1) throw new ApiError(400, "어느 요청의 항목인지 정해 주세요. split 과 not_ask 에는 request_id 가 필요합니다", "item_request_needed");
      ensureSources(store, open[0]!);
      const sources = quoteSources(store, open[0]!);
      const at = (quote: string) => {
        const place = placeQuote(sources, quote);
        if (!place) throw quoteMissing(store, open[0]!, quote, false);
        return { projectId: pm.projectId, requestId: open[0]!.id, sourceKind: place.source.kind, sourceId: place.source.id, range: place.range, keep: touched };
      };
      const retired: CheckItem[] = [];
      for (const s of a.split ?? []) {
        const spot = at(s.quote);
        refuseHeldSplit(store, spot);
        const made = book.split({ ...spot, text: s.text })!;
        touched.add(made.item.id);
        retired.push(...made.retired);
      }
      regrouped = regroupLines(book, retired, [...touched].map(id => book.item(id)).filter((i): i is CheckItem => !!i));
      for (const s of a.not_ask ?? []) {
        const done = book.skip({ ...at(s.quote), note: s.note, by: pm.id });
        if (!done.ok) throw done.code === "item_not_found" ? quoteMissing(store, open[0]!, s.quote, false)
          : new ApiError(409, `직원이 못 했다고 한 말입니다: ${said(s.quote)}. 다시 맡겨 직원이 했다고 답해야 바뀝니다`, "item_worker_said_no");
        touched.add(done.item.id);
      }
    }
    if (a.settle?.length) { settleResults(store, pm, a.settle, true); for (const r of a.settle) touched.add(bareId(r.item)); }
    if (a.settle?.length || a.not_ask?.length) for (const id of new Set([...touched].map(id => book.item(id)?.requestId))) liftStage(store, id);
    for (const w of a.wait ?? []) {
      const item = book.item(w.item);
      if (!item || item.projectId !== pm.projectId || !book.wait(item.id, w.for, w.until ?? null)) throw new ApiError(404, `열린 항목이 아닙니다: ${w.item}`, "item_not_found");
      touched.add(item.id);
    }
    for (const k of a.keep ?? []) {
      const m = store.getMessage(bareId(k.message_id));
      if (!m?.mine || m.projectId !== pm.projectId || !m.body.trim()) throw new ApiError(400, `이 프로젝트에서 대표가 쓴 글이 아닙니다: ${k.message_id}`, "request_source_not_owner");
      const items = [...new Set((k.items ?? []).map(id => {
        const item = book.item(id);
        if (!item || item.projectId !== pm.projectId || item.state !== "open") throw new ApiError(404, `열린 항목이 아닙니다: ${id}. items 에는 그 글을 지켜야 하는 이번 요청의 열린 항목 id 를 넣으세요`, "item_not_found");
        return item.id;
      }))];
      const range = keepRange(m, k), before = book.keeps(pm.projectId).filter(o => o.kind === "full" && o.sourceKind === "message" && o.sourceId === m.id);
      // 이미 지키는 글을 잇기만 할 때는 앞서 정한 범위를 그대로 둔다.
      const there = items.length && !k.from && !k.to ? before.at(-1) : undefined;
      const { keep } = there ? { keep: there } : book.addKeep({ projectId: pm.projectId, sourceKind: "message", sourceId: m.id, body: m.body, kind: "full", range, addedBy: pm.id });
      // 한 글의 전문은 하나다: 범위를 다시 정하면 앞의 것을 갈음한다.
      for (const old of before) if (old.id !== keep.id) { book.carryKeep(old, keep); book.dropKeep(old.id, { reason: "범위를 다시 정함" }); }
      for (const id of items) {
        if (!book.linkKeep(keep.id, id, pm.id)) throw new ApiError(503, "앞에 준 글을 다른 항목에 잇는 기능을 지금 쓸 수 없습니다. 서버를 다시 켠 뒤 해 보세요", "item_not_found");
        touched.add(id);
      }
      if (items.length) linked.set(keep.id, [...linked.get(keep.id) ?? [], ...items]);
      if (!there) added.push(keep.id);
    }
    for (const k of a.unkeep ?? []) {
      const keep = book.keep(k.keep);
      if (!keep || keep.projectId !== pm.projectId || !keep.on) throw new ApiError(404, `지킬 글을 찾을 수 없습니다: ${k.keep}`, "item_not_found");
      const quote = dropWords(store, keep, k.quote);
      if (typeof quote === "string") throw new ApiError(400, `근거로 쓸 수 없는 대표 말입니다: ${said(k.quote)}. ${quote}${keep.kind === "full" && k.text === undefined ? ". 이 unkeep 은 전문을 통째로 뺍니다. 가운데 문장만 빼려면 text 에 그 문장을 넣고, 앞뒤에 잘못 든 문장만 빼려면 keep 에 message_id 와 from·to(본문의 시작·끝)를 넣어 범위를 다시 정하세요" : ""}`, "owner_words_invalid");
      if (k.text === undefined) book.dropKeep(keep.id, { reason: k.reason, quote });
      else {
        const { sourceId, ...range } = quote;
        if (!book.cutKeep(keep.id, { range: cutRange(store, keep, k.text), sourceId, quote: range, addedBy: pm.id })) throw new ApiError(503, "문장만 빼는 기능을 지금 쓸 수 없습니다. 서버를 다시 켠 뒤 해 보세요", "item_not_found");
      }
    }
    return touched;
  });
  for (const id of added) void supersede(store, id).catch(e => warn("앞선 지킬 글을 정리하지 못했습니다", e));
  // 고친 요청 또는 물은 요청의 항목 전부. 요청을 정하지 않고 보기만 하면 열린 항목 전부다.
  const requestIds = request ? [request.id] : [...new Set([...changed].map(id => book.item(id)?.requestId ?? null).filter((id): id is string => !!id))];
  const shown = new Map<string, CheckItem>();
  for (const id of requestIds) for (const item of book.items(id)) shown.set(item.id, item);
  for (const id of changed) { const item = book.item(id); if (item) shown.set(item.id, item); }
  if (!request && !changed.size) for (const { item } of book.openItems(pm.projectId, "9999-12-31")) { shown.set(item.id, item); if (item.requestId && !requestIds.includes(item.requestId)) requestIds.push(item.requestId); }
  const lines = [...shown.values()].map(item => itemLine(book, item));
  const joined = (k: KeepText) => book.linkedItems(k.id), sent = [...new Set([...linked.values()].flat())].filter(id => book.waiting(id).length > 0);
  const keeps = book.keeps(pm.projectId).filter(k => !requestIds.length || [...shown.values()].some(i => (i.sourceKind === k.sourceKind && i.sourceId === k.sourceId) || joined(k).some(j => j.id === i.id)) || a.keep?.some(m => bareId(m.message_id) === k.sourceId) || a.unkeep?.some(u => bareId(u.keep) === k.id));
  const words = requestIds.flatMap(id => unsplit(store, pm.projectId, id)).map(w => said(w.text));
  const whole = (a.unkeep ?? []).filter(k => k.text === undefined), parts = (a.unkeep ?? []).filter(k => k.text !== undefined);
  const waitingFor = (id: string) => { const keep = book.keep(id); return !!keep && book.itemsOfSource(keep.sourceKind, keep.sourceId).some(i => i.state === "open" && book.waiting(i.id).length > 0); };
  return [
    ...(whole.length ? [`지킬 글에서 뺐습니다: ${whole.map(k => bareId(k.keep)).join(", ")}`] : []),
    ...parts.map(k => `지킬 글 ${bareId(k.keep)} 에서 이 문장만 뺐습니다: ${said(k.text!)}${waitingFor(k.keep) ? ". 이미 맡긴 지시에는 앞 글이 실려 있습니다. 직원에게 알리세요" : ""}`),
    ...(lines.length ? lines : ["항목이 없습니다"]),
    ...keeps.map(k => `[지킬 글] ${keepLine(store, k)}${joined(k).length ? ` 이은 항목: ${some(joined(k).map(i => `${i.id} ${label(book, i)}`), 5)}.` : ""}`),
    ...(sent.length ? [`${sent.join(", ")} 을 맡긴 지시는 이미 갔습니다. 이미 간 지시에는 이 글이 실리지 않았습니다. 직원에게 알리세요`]
      : linked.size ? ["맡길 때 지시에 그 글을 글자 그대로 옮겨 적으세요. 완료 보고 때 서버가 견줍니다"] : []),
    ...added.flatMap(id => book.keep(id) ?? []).filter(k => !linked.has(k.id) && !book.itemsOfSource(k.sourceKind, k.sourceId).some(i => i.range && (request ? i.requestId === request.id : i.state === "open")))
      .map(k => `${k.id} 은 이번 요청의 글이 아니라 완료 보고 때 저절로 견주지 않습니다. 맡길 때 지시에 그 글을 글자 그대로 옮겨 적고, 결과는 직접 견주세요. 저절로 견주게 하려면 keep 의 items 에 이번 요청의 항목 id 를 넣으세요`),
    ...regrouped,
    ...(words.length ? [`아직 나누지 않은 말: ${some(words, LIST_MAX)}`] : []),
  ].join("\n");
}

/** keep 이 지킬 자리: from·to 를 주면 그 인용의 시작과 끝, 아니면 앞에 붙인 말을 뺀 본문. */
function keepRange(m: Message, k: { from?: string; to?: string }): Range {
  const range = fullRange(m.body), find = (quote: string, after: number): Range => {
    const place = quotePlaces(m.body, quote).find(p => p.start >= after);
    if (!place) throw new ApiError(400, `그 글에 없는 문장입니다: ${said(quote)}. from 과 to 는 지킬 본문의 첫 문장과 끝 문장을 글자 그대로 옮기세요`, "item_quote_missing");
    return place;
  };
  const from = k.from ? find(k.from, 0) : null, to = k.to ? find(k.to, from?.start ?? 0) : null;
  return from || to ? { start: from?.start ?? Math.min(range.start, to!.start), end: to?.end ?? m.body.length } : range;
}

/** unkeep 의 text 가 가리키는 자리. 전문 안에 한 곳이어야 하고, 빼고도 지킬 문장이 남아야 한다. */
function cutRange(store: Store, keep: KeepText, text: string): Range {
  const refuse = (why: string) => new ApiError(400, `${said(text)}: ${why}`, "item_quote_missing");
  if (keep.kind !== "full") throw refuse("바꾸기 한 줄에는 text 를 쓰지 않습니다. 통째로 빼려면 text 없이 부르세요");
  const body = checksBook(store).sourceText(keep.sourceKind, keep.sourceId) ?? "", places = quotePlaces(body, text).filter(p => p.start >= keep.range.start && p.end <= keep.range.end);
  if (!places.length) throw refuse(`지킬 글 ${keep.id} 에 없는 문장입니다. text 는 대표 글에서 글자 그대로 옮기세요`);
  if (places.length > 1) throw refuse(`지킬 글 ${keep.id} 에 ${places.length}곳 있습니다. 앞뒤 문장을 더 넣어 한 곳만 짚으세요`);
  const range = places[0]!, kept = keepUnits(store, keep, body).filter(isKept), hit = (u: Range) => u.start < range.end && range.start < u.end;
  if (!kept.some(hit)) throw refuse("이미 견주지 않는 말입니다(대표 말로 뺐거나 괄호·따로 이름 붙인 지시입니다)");
  if (kept.every(hit)) throw refuse("지킬 문장이 모두 빠집니다. 통째로 빼려면 text 없이 부르세요");
  // 견주기는 문장 단위라 낱말만 짚으면 문장이 통째로 빠진다. 무엇이 빠지는지 알고 고르게 한다.
  const cutOff = kept.find(u => hit(u) && (letters(body.slice(u.start, range.start)) > 0 || letters(body.slice(range.end, u.end)) > 0));
  if (cutOff) throw refuse(`문장의 일부입니다. 문장 단위로만 뺍니다. 빼려면 문장을 통째로 넣으세요: ${said(body.slice(cutOff.start, cutOff.end))}`);
  return range;
}

const STATE_TEXT = { open: "아직", done: "했음", answered: "답함", not_done: "못 함", not_ask: "시킨 말이 아님", replaced: "다시 나눔" } as const;
/** `ri_7Kd2 · 속도 조절 · 했음(화면 담당) · #f_…` */
function itemLine(book: ChecksBook, item: CheckItem): string {
  const links = book.links(item.id), by = links.find(l => l.memberId === item.by)?.memberName;
  const who = item.state === "open" ? whyOpen(book, item) : item.via === "pm" ? "PM 확인" : item.via === "server" ? "완료로 끝냄" : by ?? "직원";
  const wait = item.state === "open" && item.waitFor ? `기다림: ${item.waitFor}${item.waitUntil ? ` (${item.waitUntil}까지)` : ""}` : "";
  return [item.id, label(book, item), `${STATE_TEXT[item.state]}(${who})`, item.state === "open" ? wait : item.note ?? "", item.ref ?? ""].filter(Boolean).join(" · ");
}

/**
 * 지킬 글을 빼라고 한 대표 말의 자리. 못 쓰는 말이면 그 까닭. 대표 글이나 대표가 쓴 결재 메모여야 하고, 지킬 글보다 앞서 한 말은 안 된다.
 * 지킬 글이 든 그 글의 말이면 지킬 글 밖의 말이거나 괄호·따로 이름 붙인 지시여야 한다. 지킬 글 자신을 근거로 댈 수는 없다(checkOwnerWords 와 같은 잣대).
 */
function dropWords(store: Store, keep: KeepText, quote: string): ({ sourceId: string } & Range) | string {
  if (letters(quote) < 12) return "12자보다 짧습니다";
  const at = keep.sourceKind === "message" ? store.getMessage(keep.sourceId)?.at : ownerNote(store.db, keep.sourceId)?.at;
  const rows = store.db.query(`SELECT id, body, at FROM messages WHERE project_id = ?1 AND mine = 1
    UNION ALL SELECT id, note AS body, answered_at AS at FROM decisions WHERE project_id = ?1 AND note IS NOT NULL AND answered_at IS NOT NULL AND COALESCE(answered_by, 'owner') <> 'secretary'
    ORDER BY at DESC`).all(keep.projectId) as { id: string; body: string; at: string }[];
  const picked = ownerItemAnswers(store.db, keep.projectId);
  rows.push(...picked.flatMap(a => a.note ? [{ id: a.id, body: a.note, at: a.at }] : []));
  if (picked.length) rows.sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  const orders = (body: string) => keepUnits(store, keep, body).filter(u => u.why === "paren" || u.why === "order");
  let early = false;
  for (const row of rows) {
    const places = quotePlaces(row.body, quote);
    if (!places.length) continue;
    const range = row.id !== keep.sourceId ? places[0] : places.find(p => p.end <= keep.range.start || p.start >= keep.range.end || orders(row.body).some(u => u.start <= p.start && p.end <= u.end));
    if (range && row.at >= (at ?? "")) return { sourceId: row.id, ...range };
    early = true;
  }
  if (early) return "전문보다 앞서 한 말이거나 다른 쪽의 지시입니다";
  return store.listAllDoneDecisions(keep.projectId).some(d => d.options.some(o => normalizeSpace(o.label) === normalizeSpace(quote))) || picked.some(a => a.label && normalizeSpace(a.label) === normalizeSpace(quote)) ? "단추 글이라 뜻을 알 수 없습니다" : "대표 글에 없습니다";
}
