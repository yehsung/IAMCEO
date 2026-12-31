// 0.5.1: 막혔다는 보고가 어느 일의 것인지 정해 적는다(request_marks, server/request-holds.ts). 요청의 단계(blocked)는 다른 일을 맡기는 순간 바뀌므로, 막힌 일은 여기 적은 것으로 보인다.
// - 보고를 받는 거래에서 적는다. 읽을 때 다시 짐작하지 않는다: 링크에 적힌 보고는 다음 보고가 덮어쓴다.
// - 어느 일인지 모르면 하나를 고르지 않는다. 후보가 여럿이면 '이 가운데 하나', 후보도 모르면 '어느 일인지 모름'으로 적는다.
// - 여기가 고장 나도 보고는 그대로 받는다.
import type { Member, Message, OwnerRequest } from "../../shared/types.ts";
import { checksBook, type CheckItem } from "../checks/book.ts";
import { hasAsk } from "../checks/pieces.ts";
import { nowIso } from "../db.ts";
import { blockNoted, endReportBlocks, endWorkBlocks, heldAmong, liveBlocks, liveHolds, noteBlock, settleLooseBlocks, type BlockKind } from "../request-holds.ts";
import { CLOSED_STAGES, secretaryBook } from "../secretary-book.ts";
import type { Store } from "../store.ts";
import { chainDeliveryIds } from "../turn-chain.ts";
import { checkModes, lateItems, looseWords } from "./checks.ts";

const bareId = (id: string): string => id.trim().replace(/^#/, "");

/** 막혔다고 한 보고 하나. */
export interface BlockReport {
  message: Pick<Message, "id" | "at">;
  /** 도구의 blocked_items. */
  named?: readonly string[];
  /** 같은 보고의 results. 여기 답한 일은 막힌 일이 아니다. */
  results?: readonly { item: string; state: string }[];
}
interface Placed { items: CheckItem[]; kind: BlockKind }

/** 장부를 적다 고장 나도 보고는 그대로 받는다. */
function quietly<T>(run: () => T, fallback: T): T {
  try { return run(); } catch (e) { console.warn("[checks] 막힌 일을 적지 못했습니다:", (e as Error)?.message ?? e); return fallback; }
}
function put(store: Store, report: { refId: string; requestId: string; memberId: string | null; at: string }, placed: Placed): void {
  noteBlock(store, report, placed.items.map(item => ({ itemId: item.id, kind: placed.kind })));
  secretaryBook(store).touch(report.requestId);
}
/** 다시 나눠 물러난 항목이면 그 자리의 지금 항목들. */
function currentOf(store: Store, item: CheckItem): CheckItem[] {
  if (item.state !== "replaced") return [item];
  const range = item.range;
  return !range ? [] : checksBook(store).itemsOfSource(item.sourceKind, item.sourceId).filter(i => i.range && i.range.start < range.end && range.start < i.range.end);
}
/** 그때 이미 시킨 일인가. PM 이 뒤에 다시 나눴어도 앞서 시킨 말이면 그렇다. */
const askedBy = (store: Store, item: CheckItem, at: string): boolean => item.createdAt <= at || item.sourceKind === "message" && (store.getMessage(item.sourceId)?.at ?? item.createdAt) <= at;

/** 이 요청의 그때(at) 답 없던 일. 이 보고(refId)로 답한 것은 뺀다. 나누지 않은 글은 시키는 말투가 있거나 누가 맡았을 때만 일로 센다. */
function workOf(store: Store, requestId: string, refId: string, at: string): CheckItem[] {
  const book = checksBook(store);
  return book.items(requestId).filter(i => (i.state === "open" || i.state !== "not_ask" && (i.at ?? "") > at && !book.links(i.id).some(l => l.reportMessageId === refId)) && !book.attachedTo(i) && askedBy(store, i, at)
    && (!i.whole || hasAsk(book.quoteOf(i, Number.POSITIVE_INFINITY) ?? "") || book.links(i.id).length > 0));
}

/** 번호 없는 보고(refId)가 어느 일의 것인지. deliveryIds 는 이 보고가 실린, 그 요청의 지시들이다(PM 이면 빈 목록). at 은 지금이거나, 지난 보고를 뒤늦게 적을 때는 그 보고의 때다. */
function guess(store: Store, member: Pick<Member, "id" | "projectId">, requestId: string, refId: string, deliveryIds: readonly string[], at: string): Placed {
  const book = checksBook(store), all = workOf(store, requestId, refId, at), work = new Set(all.map(i => i.id));
  const held = book.assigned(deliveryIds, member.id).filter(a => a.item.requestId === requestId);
  if (held.length) {
    // 물러난 항목을 들고 있었으면 그 자리의 지금 항목 가운데 다른 사람이 맡은 것은 뺀다.
    const mine = held.filter(a => !a.answer || book.links(a.item.id).some(l => l.memberId === member.id && l.reportMessageId !== refId && (l.answeredAt ?? "") > at)).flatMap(a => a.item.state === "replaced"
      ? currentOf(store, a.item).filter(i => book.waiting(i.id).every(l => l.memberId === member.id)) : [a.item]).filter(i => work.has(i.id));
    const left = [...new Map(mine.map(i => [i.id, i])).values()];
    if (left.length) return { items: left, kind: left.length === 1 ? "blocked" : "maybe" };
    return { items: all, kind: "unsure" };
  }
  const only = all.length === 1 ? all[0]! : null, waiting = only ? book.waiting(only.id) : [];
  const sure = !!only && !looseWords(store, member.projectId, requestId, new Set([only.id])).length && (!waiting.length || waiting.some(l => l.memberId === member.id));
  return { items: all, kind: sure ? "blocked" : "unsure" };
}

/**
 * 팀장의 막힘을 일에 적는다(글을 남기는 거래 안, 답을 적은 뒤). work 는 서버가 이 보고의 것으로 정한 요청과 지시다(정하지 못했으면 null: 번호가 있을 때만 적는다).
 * 적지 않은 번호의 까닭을 돌려준다.
 */
export function noteTeamBlock(store: Store, member: Member, report: BlockReport, turn: { deliveryIds: readonly string[]; work: { requestId: string; deliveryIds: readonly string[] } | null }): string[] {
  if (member.kind !== "worker" || checkModes(store, member.projectId).items === "off") return [];
  return quietly(() => {
    const book = checksBook(store), requests = secretaryBook(store), { message } = report, dropped: string[] = [];
    const mine = [...book.unanswered(turn.deliveryIds, member.id), ...lateItems(store, member, turn.deliveryIds).map(l => l.item).filter(i => i.state === "open")];
    const answered = new Set((report.results ?? []).map(r => bareId(r.item))), named = new Map<string, CheckItem>();
    for (const id of new Set((report.named ?? []).map(bareId))) {
      if (answered.has(id)) continue;
      const item = mine.find(i => i.id === id);
      if (item?.requestId && !CLOSED_STAGES.has(requests.request(item.requestId)?.stage ?? "dropped")) named.set(id, item);
      else dropped.push(`${id}: 맡아서 아직 답하지 않은 항목이 아닙니다`);
    }
    const from = { refId: message.id, memberId: member.id, at: message.at };
    for (const requestId of new Set([...named.values()].map(i => i.requestId!))) put(store, { ...from, requestId }, { items: [...named.values()].filter(i => i.requestId === requestId), kind: "blocked" });
    // 이 보고에서 못 했다고 한 일이 곧 막힌 일이다. 답이 적혀 '못 함'이 됐으면 그것으로 보이고, 함께 맡은 다른 팀장이 아직 답하지 않아 열려 있으면 여기 적는다.
    const refused = (report.results ?? []).filter(r => r.state === "not_done").flatMap(r => book.item(bareId(r.item)) ?? []).filter(i => i.requestId && i.projectId === member.projectId && book.links(i.id).some(l => l.memberId === member.id));
    // 대표가 미룬 일을 못 했다고 한 것은 미뤘다는 말일 때가 많다. 달리 막힌 일을 찾지 못할 때만 그 일을 막힘으로 본다.
    const parked = new Set(heldAmong(store, refused).map(i => i.id)), real = refused.filter(i => !parked.has(i.id));
    noteRefused(store, from, real);
    if (named.size || !turn.work || CLOSED_STAGES.has(requests.request(turn.work.requestId)?.stage ?? "dropped")) return dropped;
    // 못 한 일을 적은 보고면 남은 다른 일을 막힘으로 적지 않는다.
    if (real.length) { if (!blockNoted(store, turn.work.requestId, message.id)) noteBlock(store, { ...from, requestId: turn.work.requestId }, [], true); return dropped; }
    const placed = guess(store, member, turn.work.requestId, message.id, turn.work.deliveryIds, nowIso()), rest = placed.items.filter(i => !parked.has(i.id));
    if (!parked.size) put(store, { ...from, requestId: turn.work.requestId }, placed);
    else if (rest.length) put(store, { ...from, requestId: turn.work.requestId }, { items: rest, kind: rest.length === 1 && placed.kind === "maybe" ? "blocked" : placed.kind });
    else noteRefused(store, from, refused);
    return dropped;
  }, []);
}

/** 못 했다고 답했지만 아직 열려 있는 일(다른 팀장의 답을 기다리거나, 대표가 미뤄 답을 적지 않았다)에 막힘을 적는다. */
function noteRefused(store: Store, from: { refId: string; memberId: string | null; at: string }, items: readonly CheckItem[]): void {
  for (const [requestId, open] of Map.groupBy(items.filter(i => i.state === "open"), i => i.requestId!)) put(store, { ...from, requestId }, { items: open, kind: "blocked" });
}

/** PM 의 막힘을 일에 적는다(owner_notify 의 거래 안). 적지 않은 번호의 까닭을 돌려준다. */
export function notePmBlock(store: Store, pm: Member, request: Pick<OwnerRequest, "id">, report: BlockReport): string[] {
  if (checkModes(store, pm.projectId).items === "off") return [];
  return quietly(() => {
    const { message } = report, dropped: string[] = [], answered = new Set((report.results ?? []).map(r => bareId(r.item))), named: CheckItem[] = [];
    const open = checksBook(store).items(request.id).filter(i => i.state === "open");
    for (const id of new Set((report.named ?? []).map(bareId))) {
      if (answered.has(id)) continue;
      const item = open.find(i => i.id === id);
      if (item) named.push(item); else dropped.push(`${id}: 이 요청의 답 없는 항목이 아닙니다`);
    }
    const from = { refId: message.id, requestId: request.id, memberId: pm.id, at: message.at };
    if (named.length) {
      put(store, from, { items: named, kind: "blocked" });
      settleLooseBlocks(store, request.id, named.map(i => i.id), message.id, message.at);
    } else if (shownBlocked(store, request.id)) noteBlock(store, from, [], true);
    else put(store, from, guess(store, pm, request.id, message.id, [], nowIso()));
    return dropped;
  }, []);
}
/**
 * 이 요청에 막힘으로 보이는 것이 이미 있는가. PM 은 팀장의 막힘을 받아 옮겨 알리는 때가 많다: 번호 없이 알린 것으로 줄을 하나 더 세우지 않는다.
 * 막힌 뒤 대표가 미룬 일은 보류에 있어 세지 않는다. 세면 새 막힘이 어디에도 보이지 않는다.
 */
function shownBlocked(store: Store, requestId: string): boolean {
  const holds = liveHolds(store, requestId), items = checksBook(store).items(requestId), held = (list: readonly CheckItem[], at = "") => heldAmong(store, list, holds.filter(h => h.heldAt >= at)).length > 0;
  return liveBlocks(store, requestId).some(m => !held(items.filter(i => i.id === m.itemId), m.at)) || items.some(i => i.state === "not_done" && !held([i]));
}

/** 일을 고르지 않고 맡긴 지시들인가. 이런 지시의 막힘은 어느 일의 것인지 몰라, 이어서 시킨 지시가 끝나면 풀린 것으로 본다. 일을 골라 맡겼으면 그 일의 답이나 다시 맡김으로만 풀린다. */
const unpicked = (store: Store, links: readonly OwnerRequest["links"][number][]): boolean => links.length > 0 && links.every(l => !checksBook(store).assigned([l.deliveryId], l.memberId).length);
/** 요청이 '보고됨'이 됐다(같은 거래): 일을 고르지 않고 맡긴 지시의 막힘을 끝낸다. */
export function endReportedRequest(store: Store, requestId: string, at: string): void {
  quietly(() => {
    const links = secretaryBook(store).request(requestId)?.links ?? [], refs = [...new Set(liveBlocks(store, requestId).map(m => m.refId))].filter(ref => unpicked(store, links.filter(l => l.reportMessageId === ref)));
    if (endReportBlocks(store, requestId, refs, at).length) secretaryBook(store).touch(requestId);
  }, undefined);
}

/** 답 칸을 비운 완료: 이 지시들을 모두 끝냈다는 말이다. 링크의 앞 보고를 덮어쓰기 전에 부른다. */
export function endReportedBlocks(store: Store, member: Pick<Member, "id">, deliveryIds: Iterable<string>, at: string): void {
  quietly(() => { for (const id of endWorkBlocks(store, member.id, deliveryIds, at)) secretaryBook(store).touch(id); }, undefined);
}

/** 막힌 팀장에게 항목을 고르지 않고 새로 맡겼을 때 PM 의 도구 답에 붙는 줄. 서버는 그 지시가 막힌 일을 잇는 것인지 모른다. */
export function stillBlocked(store: Store, member: Pick<Member, "id" | "projectId">): string[] {
  if (checkModes(store, member.projectId).items === "off") return [];
  return quietly(() => {
    const book = checksBook(store), ids = [...new Set(liveBlocks(store).flatMap(m => m.itemId && book.waiting(m.itemId).some(l => l.memberId === member.id) ? [m.itemId] : []))];
    return ids.length ? [`막힌 항목(${ids.join(", ")})을 이어서 시키는 것이면 items 로 고르세요. 그래야 막힘이 풀립니다`] : [];
  }, []);
}

/** 이 직원이 그 지시를 하다 막힌 뒤 결재의 답을 받아 이어 갔는가. */
function resumed(store: Store, memberId: string, deliveryId: string, at: string): boolean {
  const answers = store.db.query<{ id: string }, [string, string]>("SELECT id FROM deliveries WHERE member_id = ? AND kind = 'answer' AND status = 'delivered' AND delivered_at > ?").all(memberId, at);
  return answers.some(({ id }) => chainDeliveryIds(store, memberId, [{ runId: "", deliveryIds: [id] }]).has(deliveryId));
}

/**
 * 서버가 뜰 때 한 번: 열린 요청의 막힘 보고 가운데 아직 적지 않은 것을 적는다. 이 표가 없던 판에서 온 막힘과, 그 판으로 되돌린 동안의 막힘이 이것으로 들어온다.
 * 항목 검사나 비서 모드를 다시 켤 때도 부른다(꺼 둔 동안의 막힘). 한 번 적은 보고는 끝난 줄이라도 다시 적지 않는다. 링크의 보고를 먼저 적고, 요청을 막힘으로 둔 글은 나중에 본다(PM 이 옮겨 알린 것이면 줄을 더 세우지 않는다).
 */
export function fillBlocks(store: Store): void {
  for (const request of secretaryBook(store).allOpen()) quietly(() => {
    if (checkModes(store, request.projectId).items === "off") return;
    const pm = store.getConductor(request.projectId), last = request.stage === "blocked" ? request.resultMessageId ?? null : null;
    for (const refId of new Set([...request.links.filter(l => l.reportedKind === "막힘" && l.reportMessageId).map(l => l.reportMessageId!), ...last ? [last] : []])) {
      const message = store.getMessage(refId);
      if (!message || blockNoted(store, request.id, refId)) continue;
      const links = request.links.filter(l => l.reportMessageId === refId), author = message.memberId ? store.getMember(message.memberId) : null, member = author ?? { id: links[0]?.memberId ?? "", projectId: request.projectId };
      const from = { refId, requestId: request.id, memberId: member.id || null, at: message.at };
      // 받을 때와 같은 규칙이다: 못 했다고 답한 일이 있으면 그것이 막힌 일이고, 그 뒤 이어서 시킨 지시가 끝났으면 풀린 막힘이다.
      const refused = checksBook(store).items(request.id).filter(i => checksBook(store).links(i.id).some(l => l.reportMessageId === refId && l.state === "not_done"));
      const over = unpicked(store, links) && (request.stage === "reported" || request.links.some(n => n.reportedKind === "완료" && n.createdAt >= message.at && links.some(l => l.memberId === n.memberId)));
      if (over || links.some(l => resumed(store, l.memberId, l.deliveryId, message.at)) || member.id === pm?.id && shownBlocked(store, request.id)) noteBlock(store, from, [], true);
      else if (refused.length) { noteRefused(store, from, refused); if (!blockNoted(store, request.id, refId)) noteBlock(store, from, [], true); }
      else put(store, from, guess(store, member, request.id, refId, links.map(l => l.deliveryId), message.at));
    }
  }, undefined);
}
