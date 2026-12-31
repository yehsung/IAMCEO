// 0.5.1: 대표가 시킨 일을 하나씩 앱에 싣는다(OwnerRequest.tasks, 잠금 화면의 남은 일). 장부는 server/checks/book.ts 이고 여기서는 읽기만 한다.
// - 세는 일은 itemCounts 와 같다(ChecksBook.visible). checks.items 가 watch 여도 싣는다: 보여 주기만 하고 아무것도 막지 않는다.
// - '끝'은 직원·PM 의 답이 적힌 것만이다. '하는 중'(doing)은 지금 도는 턴이 그 일의 지시를 들고 있을 때만이고, 모르면 싣지 않는다.
// - 0.5.1: 막힘과 보류도 여기서 정한다(boardOf). 요청 목록, 요약의 줄 수, 잠금 화면이 모두 이 판정 하나를 쓴다. 막힘과 대표의 보류는 request-holds.ts, 적어 둔 기다림은 wait-book.ts 에 있다.
import type { Decision, Member, OwnerRequest, OwnerRequestSummary, Project, RequestBlock, RequestHold, RequestItemState, RequestTask } from "../../shared/types.ts";
import { PM_LABEL } from "../../shared/server-text.ts";
import { checksBook, isCancelled, type CheckItem, SKIPPED_NAME } from "../checks/book.ts";
import { core, hasAsk } from "../checks/pieces.ts";
import type { GlanceTasks } from "../glance.ts";
import { type BlockMark, heldAmong, type HeldWork, liveBlocks, liveHolds, resumedTimes } from "../request-holds.ts";
import { programRuns } from "../runs.ts";
import { hasSecret } from "../said-secrets.ts";
import { localAt } from "../schedule-time.ts";
import { clipLine, CLOSED_STAGES, secretaryBook } from "../secretary-book.ts";
import { serverCards, type ServerCard } from "../server-cards.ts";
import type { ExecutionJournal, Store } from "../store.ts";
import { chainDeliveryIds } from "../turn-chain.ts";
import { findWaits, type MemberWait, vague, waitingFor } from "../wait-book.ts";
import { checkModes, looseWords, singleAsk, TASK_NAME_MAX } from "./checks.ts";
import { decisionRequestId, withdrawn } from "./secretary.ts";

/** 한 요청에 싣는 일의 수. */
const TASKS_MAX = 40;
/** 못 한 까닭·결과·보류 이유의 길이(말줄임표까지). */
const WHY_MAX = 80;
/** 막힌 까닭의 길이. */
const BLOCK_MAX = 300;

/** 직원이 지금 들고 있는 지시: 도는 턴과 뒤에서 도는 턴, 그 턴들이 이어 가는 앞 턴의 것까지. */
export type Turns = (memberId: string) => ReadonlySet<string>;

/** 목록 하나를 읽는 동안 쓰는 Turns. 직원마다 한 번만 읽는다. */
export function turnReader(store: Store): Turns {
  const read = new Map<string, ReadonlySet<string>>();
  let pending: ExecutionJournal[] | null = null;
  // 넣는 중이라 아직 받지 않은 글의 턴은 시작한 일이 아니다.
  const entered = (run: ExecutionJournal) => !!run.inputReceivedAt || !!run.startedAt || run.deliveryIds.some(id => store.getDelivery(id)?.status === "delivered");
  return memberId => {
    let ids = read.get(memberId);
    if (!ids) {
      pending ??= store.listPendingExecutions();
      ids = chainDeliveryIds(store, memberId, [...pending.filter(run => run.memberId === memberId && entered(run)), ...store.backgroundAwaitingRuns(memberId)]);
      read.set(memberId, ids);
    }
    return ids;
  };
}

/** 대표가 시킨 일 하나와 화면에 보일 이름. */
interface Row { item: CheckItem; name: string }

/** 이 요청의 일(시킨 차례). 자르지 않는다. held 는 대표가 보류한 항목이다. */
function rowsOf(store: Store, request: OwnerRequest, held: ReadonlySet<string>): Row[] {
  const book = checksBook(store), all = book.items(request.id), visible = book.visible(request.id), cancelled = all.filter(i => isCancelled(i) && (!i.attachmentId || book.links(i.id).length > 0));
  const shown = [...visible, ...cancelled.filter(i => !i.whole)], ids = new Set(shown.map(i => i.id)), dropped = all.filter(i => !ids.has(i.id) && takenOut(i));
  const lone = loneAsks(store, request, [...shown, ...dropped], all.filter(i => i.whole && !ids.has(i.id) && (i.state !== "not_ask" || cancelled.includes(i))), held);
  const names = new Map([...lone].map(([item, name]) => [item.id, name]));
  const lines = [...shown, ...lone.keys()];
  // 줄이 하나면 목록을 싣지 않는다. 뺀 일까지 실어 둘로 두지 않으면 남은 일의 막힘이나 이미 끝난 결과가 요청 한 줄로 돌아가 사라진다.
  return book.ordered(lines.length === 1 ? [...lines, ...dropped] : lines).map(item => ({ item, name: clipLine((names.get(item.id) ?? book.nameOf(item)) || request.summary, TASK_NAME_MAX - 1) }));
}

/** 줄로 있던 일을 대표가 빼라고 해 PM 이 시킨 말이 아닌 것으로 적었다. 이름을 붙인 적 없는 인사말 자리와 예약으로 넘어간 말은 아니다. */
const takenOut = (item: CheckItem): boolean => item.state === "not_ask" && !item.whole && item.text !== SKIPPED_NAME && !item.attachmentId && item.via !== "server" && item.by !== "server";

/**
 * 다른 글의 일이 이미 줄로 있으면, 시킨 말이 하나뿐인 글의 나누지 않은 통째 항목도 일 하나로 센다(항목 → 이름). 빼면 처음 시킨 일이나 나중에 덧붙인 일이
 * 목록에서 사라지고, 직원이 하는 중인데도 다 끝난 것처럼 보인다. 시킨 말이 여럿인데 아직 나누지 않은 글을 한 줄로 보이지는 않는다.
 * 시키는 말투가 없는 덧붙임(사정 설명)은 누가 맡았을 때만 센다. 이름은 처음 글이면 요청의 요약, 덧붙인 글이면 대표 말이다.
 * 대표가 보류한 통째 항목은 늘 센다. 보류한 일이 있으면 다른 글도 시킨 말이 여럿이어도 한 줄로 센다: 빼면 줄이 하나뿐이라 보류한 일이 목록에서 사라진다.
 */
function loneAsks(store: Store, request: OwnerRequest, shown: readonly CheckItem[], candidates: readonly CheckItem[], held: ReadonlySet<string>): Map<CheckItem, string> {
  const out = new Map<CheckItem, string>(), wholes = candidates.filter(i => i.sourceKind === "message" && request.sourceMessageIds.includes(i.sourceId)), pinned = wholes.filter(i => held.has(i.id)), anyHeld = pinned.length > 0 || shown.some(i => held.has(i.id));
  if (!wholes.length || !shown.length && !pinned.length) return out;
  const book = checksBook(store), others = [...shown, ...pinned], first = secretaryBook(store).firstSources(request.id);
  for (const item of wholes) {
    const words = book.quoteOf(item) ?? "";
    if (!held.has(item.id) && (!others.some(i => i.sourceId !== item.sourceId) || !(hasAsk(words) || book.links(item.id).length) || !anyHeld && !singleAsk(store, request.projectId, request.id, item))) continue;
    const said = core(words, { start: 0, end: words.length });
    out.set(item, first?.size === 1 && first.has(item.sourceId) ? request.summary : clipLine(words.slice(said.start, said.end), 40));
  }
  return out;
}

// ---- 판정 ----

/** 목록 하나를 읽는 동안 쓰는 것. 요청마다 다시 읽지 않는다. */
export interface BoardReader {
  turns: Turns;
  /** 서버에 맡긴 일(run 의 job)이 도는 지시. 맡긴 실행을 모르는 일이 있으면 any. */
  jobs(memberId: string): { any: boolean; ids: ReadonlySet<string> };
  holds(requestId: string): HeldWork[];
  blocks(requestId: string): BlockMark[];
  /** 대표가 보류를 풀고 다시 시작한 때(일 → 때, 요청째면 빈 글자). */
  resumed(requestId: string): ReadonlyMap<string, string> | undefined;
  /** 아직 때가 되지 않은, 적어 둔 기다림. 팀장의 것은 30분 넘게 남은 것과 앞사람을 기다리는 것만이다. */
  waits(projectId: string): Waited[];
  awaited(request: Pick<OwnerRequest, "id" | "projectId">, memberIds: readonly string[]): boolean;
  /** 오늘(YYYY-MM-DD). */
  today: string;
}
/** 적어 둔 기다림과, 그것이 기다리게 한 일. deliveryIds 는 팀장이 스스로 기다리는 지시들, itemIds 는 PM 이 적어 둔 지시에서 고른 항목들이다. */
interface Waited { wait: MemberWait; deliveryIds: ReadonlySet<string>; itemIds: ReadonlySet<string> }

/** 이보다 짧게 기다리는 팀장의 일은 진행 중에 그대로 둔다(줄이 절을 오가지 않게). */
const LONG_WAIT_MS = 30 * 60_000;

export function boardReader(store: Store, now = Date.now(), turns: Turns = turnReader(store)): BoardReader {
  const once = <T>(read: () => T) => { let got: { value: T } | null = null; return () => (got ??= { value: read() }).value; };
  const grouped = <T extends { requestId: string }>(read: () => T[]) => { const all = once(() => Map.groupBy(read(), one => one.requestId)); return (id: string) => all().get(id) ?? []; };
  const keyed = <T>(read: (key: string) => T) => { const seen = new Map<string, T>(); return (key: string) => { if (!seen.has(key)) seen.set(key, read(key)); return seen.get(key)!; }; };
  const journals = (ids: readonly (string | null)[]) => ids.flatMap(id => (id && store.getExecutionJournal(id)) || []);
  const resumed = once(() => resumedTimes(store)), asking = keyed(memberId => asksOwner(store, memberId)), pmAsks = keyed(projectId => pmAsksFor(store, projectId));
  const waits = once(() => findWaits(store, "state = 'waiting' AND kind IN ('assign','self')")
    .filter(w => (w.untilAt === null || w.untilAt > now) && (w.kind === "assign" || !!w.after || (w.untilAt ?? 0) - w.createdAt > LONG_WAIT_MS))
    .map((wait): Waited => ({ wait, deliveryIds: wait.kind === "self" ? chainDeliveryIds(store, wait.memberId, journals(wait.turns)) : new Set(),
      itemIds: new Set(wait.kind === "assign" ? ((wait.input as { items?: { item?: string }[] } | null)?.items ?? []).flatMap(one => one.item ? [one.item.trim().replace(/^#/, "")] : []) : []) })));
  return {
    turns, holds: grouped(() => liveHolds(store)), blocks: grouped(() => liveBlocks(store)), resumed: id => resumed().get(id), waits: projectId => waits().filter(w => w.wait.projectId === projectId),
    jobs: keyed(memberId => { const runs = programRuns(store)?.jobs.pending(memberId).map(job => job.turn) ?? []; return { any: runs.some(run => !run), ids: runs.length ? chainDeliveryIds(store, memberId, journals(runs)) : new Set<string>() }; }),
    awaited: (request, memberIds) => memberIds.some(asking) || pmAsks(request.projectId).has(request.id), today: localAt(now, Intl.DateTimeFormat().resolvedOptions().timeZone).date,
  };
}

/** 이 직원이 대표를 기다린다: 올린 결재가 열려 있거나, 다른 팀장이 먼저 올린 로그인·연결 카드를 함께 기다린다. */
export function asksOwner(store: Store, memberId: string): boolean {
  if (store.listOpenDecisionsByMember(memberId).length) return true;
  const projectId = store.getMember(memberId)?.projectId, cards = serverCards(store);
  return !!projectId && [...cards.list("site_login", projectId), ...cards.list("github_connect", projectId)]
    .some(card => !!card.target.waiting?.includes(memberId) && (card.state === "running" || card.state === "asked" && store.getDecision(card.decisionId)?.status === "open"));
}
/** PM 이 대표에게 묻고 있는 요청. */
function pmAsksFor(store: Store, projectId: string): Set<string> {
  const pm = store.getConductor(projectId);
  return new Set(pm ? store.listOpenDecisionsByMember(pm.id).flatMap(d => decisionRequestId(store, d) ?? []) : []);
}
/** 이 요청의 일이 대표의 답을 기다리는가: 맡은 직원이 물었거나 PM 이 이 요청을 두고 물었다. */
export const ownerAwaited = (store: Store, request: Pick<OwnerRequest, "id" | "projectId">, memberIds: readonly string[]): boolean =>
  memberIds.some(id => asksOwner(store, id)) || pmAsksFor(store, request.projectId).has(request.id);

/** 막혔다는 보고 하나를 화면의 까닭으로. */
function blockText(store: Store, projectId: string, refId: string, at: string): RequestBlock {
  const message = store.getMessage(refId), by = !message ? null : message.memberId === store.getConductor(projectId)?.id ? PM_LABEL : message.memberId && store.getMember(message.memberId)?.name || message.who;
  return { why: message ? clipLine(message.body ? `${message.title} — ${message.body}` : message.title, BLOCK_MAX - 1) : "", at, messageId: refId, ...(by ? { by } : {}) };
}
const ownerHold = (hold: Pick<HeldWork, "note" | "heldAt">, blocked?: RequestBlock | null): RequestHold => ({ by: "owner", ...(hold.note ? { text: clipLine(hold.note, WHY_MAX - 1) } : {}), since: hold.heldAt, ...(blocked ? { blocked } : {}) });
/** 적어 둔 기다림을 화면의 보류로. 서버가 스스로 정한 때(앞사람만 적었거나 아무것도 적지 않음)는 약속한 시각이 아니라 싣지 않는다. */
function waitHold({ wait: w }: Waited): RequestHold {
  const until = !w.after && w.untilAt !== null && !vague(w) ? new Date(w.untilAt).toISOString() : null;
  return { by: w.after ? "after" : until ? "until" : "wait", ...(w.kind === "self" ? { text: clipLine(w.reason, WHY_MAX - 1) } : {}), ...(w.after ? { after: w.after.name } : {}), ...(until ? { until } : {}), since: new Date(w.createdAt).toISOString() };
}
/** 항목에 PM 이 적은 기다림(request_items 의 wait). 적은 날까지 기다린다. */
const itemHold = (item: CheckItem, today: string): RequestHold | null => item.waitUntil ? item.waitUntil >= today ? { by: "until", ...(item.waitFor ? { text: clipLine(item.waitFor, WHY_MAX - 1) } : {}), until: item.waitUntil, since: item.updatedAt } : null
  : item.waitFor ? { by: "wait", text: clipLine(item.waitFor, WHY_MAX - 1), since: item.updatedAt } : null;

/** 이 지시들을 든 직원이 모두 기다리면 그 기다림. 지시가 없으면 PM 이 적어 둔 지시만 본다. */
function waitedFor(links: readonly { memberId: string; deliveryId: string }[], waits: readonly Waited[], saved: (w: Waited) => boolean): RequestHold | null {
  const mine = waits.filter(w => w.wait.kind === "assign" ? saved(w) : links.some(l => l.memberId === w.wait.memberId && w.deliveryIds.has(l.deliveryId)));
  if (!mine.length || !links.every(l => mine.some(w => w.wait.memberId === l.memberId && (w.wait.kind === "assign" || w.deliveryIds.has(l.deliveryId))))) return null;
  return waitHold(mine.at(-1)!);
}
const running = (read: BoardReader, links: readonly { memberId: string; deliveryId: string }[]): boolean => links.some(l => { const jobs = read.jobs(l.memberId); return read.turns(l.memberId).has(l.deliveryId) || jobs.any || jobs.ids.has(l.deliveryId); });

interface Board { tasks: RequestTask[]; rest: number; loose: RequestBlock[]; hold?: RequestHold; askedAt?: string }

/** 이 요청의 화면 줄. 일이 하나뿐이거나 항목 검사가 꺼졌으면 tasks 가 비고, 요청째의 보류만 있다. */
function boardOf(store: Store, request: OwnerRequest, read: BoardReader): Board {
  const closed = CLOSED_STAGES.has(request.stage), holds = closed ? [] : read.holds(request.id), counted = checkModes(store, request.projectId).items !== "off";
  const rows = counted ? rowsOf(store, request, new Set(holds.flatMap(h => h.itemId ?? []))) : [];
  if (rows.length < 2) {
    const hold = closed ? null : wholeHold(store, request, read, holds, counted), again = [...read.resumed(request.id)?.values() ?? []].sort().at(-1);
    return { tasks: [], rest: 0, loose: [], ...(hold ? { hold } : {}), ...(again ? { askedAt: again } : {}) };
  }
  const book = checksBook(store), first = secretaryBook(store).firstSources(request.id), resumed = read.resumed(request.id), marks = closed ? [] : read.blocks(request.id), ids = new Set(rows.map(r => r.item.id));
  const heldBy = (item: CheckItem) => holds.find(h => h.itemId === item.id) ?? holds.find(h => !h.itemId && item.createdAt <= h.heldAt) ?? null;
  // 후보가 모두 그 뒤에 보류됐으면 어느 일이 막혔는지 모르는 줄로 세우지 않고 그 일들의 보류에 까닭을 붙인다.
  const reports = Map.groupBy(marks.filter(m => m.kind !== "blocked" || !ids.has(m.itemId ?? "")), m => m.refId), loose: RequestBlock[] = [], heldBlocks = new Map<string, RequestBlock>();
  for (const [refId, list] of reports) {
    const block = blockText(store, request.projectId, refId, list[0]!.at), items = rows.map(r => r.item).filter(i => list.some(m => m.itemId === i.id));
    if (items.length && items.length === list.length && items.every(i => (heldBy(i)?.heldAt ?? "") >= block.at)) for (const i of items) heldBlocks.set(i.id, block);
    else loose.push({ ...block, ...(items.length && list.every(m => m.kind === "maybe") ? { taskIds: items.map(i => i.id) } : {}) });
  }
  const tasks = rows.map(({ item, name }): RequestTask => {
    const links = book.links(item.id), cancelled = item.state === "not_ask", open = item.state === "open";
    const asked = item.sourceKind !== "message" ? item.createdAt : !first || first.has(item.sourceId) ? request.createdAt : store.getMessage(item.sourceId)?.at ?? item.createdAt;
    const base = { id: item.id, n: item.n, text: name, state: (cancelled ? "open" : item.state) as RequestItemState, askedAt: [resumed?.get(item.id), resumed?.get("")].filter(at => !!at).sort().at(-1) ?? asked };
    if (cancelled) return { ...base, ...(item.at ? { endedAt: item.at } : {}), cancelled: true };
    if (!open) {
      const answered = links.filter(l => l.state === item.state), report = item.via === "server" ? /^#?(msg_\S+)$/.exec(item.ref ?? "")?.[1] : answered.at(-1)?.reportMessageId, members = people(answered);
      const done = { ...base, ...(item.at ? { endedAt: item.at } : {}), ...(members.length ? { members } : {}), ...(report ? { reportMessageId: report } : {}) };
      if (item.state !== "not_done") return { ...done, ...(item.note ? { note: clipLine(item.note, WHY_MAX - 1) } : {}) };
      const said = answered.at(-1)?.memberName ?? (item.by && item.by === store.getConductor(request.projectId)?.id ? PM_LABEL : null);
      const why: RequestBlock = { why: clipLine(item.note ?? "", BLOCK_MAX - 1), at: item.at ?? item.updatedAt, ...(report ? { messageId: report } : {}), ...(said ? { by: said } : {}) }, hold = heldBy(item);
      return { ...done, ...(item.note ? { why: clipLine(item.note, WHY_MAX - 1) } : {}), ...(closed ? {} : hold ? { hold: ownerHold(hold, why) } : { blocked: why }) };
    }
    if (closed) return { ...base, ...(request.closedAt ? { endedAt: request.closedAt } : {}) };
    const left = book.waiting(item.id).filter(l => !l.closed && !withdrawn(store, l.deliveryId)), at = stepOf(store, request, left);
    const doing = people(left.filter(l => read.turns(l.memberId).has(l.deliveryId))), task = { ...base, step: at.step, ...(at.members.length ? { members: at.members } : {}), ...(doing.length ? { doing } : {}) };
    const mark = marks.filter(m => m.kind === "blocked" && m.itemId === item.id).at(-1), blocked = mark ? blockText(store, request.projectId, mark.refId, mark.at) : null, hold = heldBy(item);
    if (hold && !(blocked && blocked.at > hold.heldAt)) return { ...task, hold: ownerHold(hold, blocked ?? heldBlocks.get(item.id)) };
    if (blocked) return { ...task, blocked };
    if (running(read, left) || read.awaited(request, left.map(l => l.memberId))) return task;
    const waits = waitedFor(left, read.waits(request.projectId), w => w.itemIds.has(item.id)) ?? itemHold(item, read.today);
    return waits ? { ...task, hold: waits } : task;
  });
  // 답 없는 일이 없거나 모두 보류인데도 남은 대표 말의 수. 한 줄로 센 통째 항목은 뺀다.
  const going = tasks.some(t => t.state === "open" && !t.cancelled && !t.hold);
  return { tasks, rest: going || request.stage === "dropped" ? 0 : looseWords(store, request.projectId, request.id, new Set(tasks.filter(t => t.hold).map(t => t.id))).length, loose };
}
const people = (links: readonly { memberId: string; memberName: string | null }[]): { id: string; name: string }[] => [...new Map(links.filter(l => l.memberName).map(l => [l.memberId, { id: l.memberId, name: l.memberName! }])).values()];

/** 답 없는 일의 단계. 뜻은 요청의 단계와 같다. 일을 고르지 않은 지시만 있으면 단계는 세되 누구의 일인지는 말하지 않는다. */
function stepOf(store: Store, request: OwnerRequest, left: readonly { memberId: string; deliveryId: string; memberName: string | null }[]): { step: NonNullable<RequestTask["step"]>; members: { id: string; name: string }[] } {
  const book = checksBook(store), mine = left.length ? left : request.links.filter(l => l.memberName && !withdrawn(store, l.deliveryId) && !book.assigned([l.deliveryId], l.memberId).length);
  if (!mine.length) return { step: request.stage === "received" ? "received" : "accepted", members: [] };
  const sent = mine.map(l => request.links.find(r => r.deliveryId === l.deliveryId && r.memberId === l.memberId) ?? { delivered: store.getDelivery(l.deliveryId)?.status === "delivered", reportedKind: null });
  return { step: sent.every(l => l.reportedKind === "완료") ? "reported" : sent.some(l => l.delivered) ? "in_progress" : "assigned", members: people(left) };
}

/** 나누지 않은 요청의 보류. 보류 뒤에 새로 막혔으면 보류가 아니다. */
function wholeHold(store: Store, request: OwnerRequest, read: BoardReader, holds: readonly HeldWork[], counted: boolean): RequestHold | null {
  if (holds.length && heldWhole(store, request, holds)) {
    const last = holds.at(-1)!, note = holds.findLast(h => h.note)?.note ?? null, stuck = request.stage === "blocked";
    // 막힌 채 다른 까닭으로 또 막히면 단계의 때는 그대로다. 그 글의 때까지 본다.
    const at = [request.stageAt, (request.resultMessageId && store.getMessage(request.resultMessageId)?.at) || ""].sort().at(-1)!;
    if (stuck && at > last.heldAt) return null;
    const said = stuck && request.resultMessageId ? blockText(store, request.projectId, request.resultMessageId, at) : null;
    return ownerHold({ ...last, note }, stuck ? { ...said, at, why: request.closeNote ? clipLine(request.closeNote, BLOCK_MAX - 1) : said?.why ?? "" } : null);
  }
  if (request.stage === "blocked") return null;
  const left = request.links.filter(l => l.memberName && l.reportedKind !== "완료" && !withdrawn(store, l.deliveryId));
  if (running(read, left) || read.awaited(request, left.map(l => l.memberId))) return null;
  const waits = waitedFor(left, read.waits(request.projectId), w => w.wait.requestId === request.id);
  if (waits || !counted) return waits;
  const open = checksBook(store).items(request.id).filter(i => i.state === "open" && !checksBook(store).attachedTo(i));
  return open.length === 1 ? itemHold(open[0]!, read.today) : null;
}

/** 이 요청에서 아직 답이 필요한 일: 못 한 일과, 답 없는 일. 시키는 말투도 맡은 이도 없는 나누지 않은 글(사정 설명)은 뺀다. */
export function itemsLeft(store: Store, requestId: string): CheckItem[] {
  const book = checksBook(store);
  return book.items(requestId).filter(i => i.state === "not_done" || i.state === "open" && !book.attachedTo(i) && (!i.whole || hasAsk(book.quoteOf(i, Number.POSITIVE_INFINITY) ?? "") || book.links(i.id).length > 0));
}
/** 요청째 보류인가: 요청째 미뤘고 그 뒤 새로 시킨 일이 없거나, 답이 필요한 일이 하나도 빠짐없이 보류다. 이미 답한 일은 세지 않는다. */
function heldWhole(store: Store, request: Pick<OwnerRequest, "id" | "projectId">, holds: readonly HeldWork[]): boolean {
  if (!holds.length) return false;
  const left = itemsLeft(store, request.id), whole = holds.some(h => !h.itemId);
  if (heldAmong(store, left, holds).length < left.length) return false;
  // 나누지 않은 통째는 위에서 항목으로 셌다. 여기서는 나눈 글에 남은 말만 본다.
  return whole || left.length > 0 && !looseWords(store, request.projectId, request.id, new Set(checksBook(store).items(request.id).filter(i => i.whole).map(i => i.id))).length;
}
/** 대표가 이 요청을 통째로 미뤘는가(남은 일이 모두 보류). 그러면 새로 맡기지 않는다. */
export const requestHeld = (store: Store, request: Pick<OwnerRequest, "id" | "projectId">, holds: readonly HeldWork[] = liveHolds(store, request.id)): boolean => heldWhole(store, request, holds.filter(h => h.requestId === request.id));

/** 이 요청의 일과 화면의 이름(시킨 차례). 비서와 PM 에게도 같은 이름으로 말한다. */
export const namedItems = (store: Store, request: OwnerRequest): { item: CheckItem; name: string }[] => rowsOf(store, request, new Set(liveHolds(store, request.id).flatMap(h => h.itemId ?? [])));

/** 싣는 수를 넘으면 취소한 일, 끝난 일, 보류한 일부터 뺀다(차례는 그대로). 앞에서 자르면 남은 일이 있는데도 앱에는 다 끝난 것처럼 보인다. */
function fitted(tasks: RequestTask[]): RequestTask[] {
  if (tasks.length <= TASKS_MAX) return tasks;
  const weight = (t: RequestTask) => t.cancelled ? 4 : t.blocked || t.state === "not_done" && !t.hold ? 0 : t.hold ? 2 : t.state === "open" ? 1 : 3;
  const kept = new Set([...tasks].sort((a, b) => weight(a) - weight(b)).slice(0, TASKS_MAX));
  return tasks.filter(t => kept.has(t));
}

/** 앱에 싣는 요청에 시킨 일을 하나씩 더한다. 항목 검사가 off 거나 일이 하나면 요청째의 보류만 더한다. 읽다 고장 나도 요청은 그대로 준다. */
export function withTasks(store: Store, request: OwnerRequest, read: BoardReader = boardReader(store)): OwnerRequest {
  try {
    const { tasks, rest, loose, hold, askedAt } = boardOf(store, request, read);
    return { ...request, ...(tasks.length ? { tasks: fitted(tasks), ...(rest ? { tasksRest: rest } : {}), ...(loose.length ? { looseBlocks: loose } : {}) } : { ...(hold ? { hold } : {}), ...(askedAt ? { askedAt } : {}) }) };
  } catch (e) {
    console.warn("[checks] 시킨 일을 읽지 못했습니다:", (e as Error)?.message ?? e);
    return request;
  }
}

/** 요청 하나가 화면에서 차지하는 줄 수(절마다). 앱의 '절 고르기'와 같다. 답은 다 있어도 남은 말이 있으면 진행 중에 한 줄이다. */
function linesOf(request: OwnerRequest, { tasks, rest, loose, hold }: Board): { blocked: number; going: number; held: number } {
  if (!tasks.length) return { blocked: !hold && request.stage === "blocked" ? 1 : 0, going: !hold && request.stage !== "blocked" ? 1 : 0, held: hold ? 1 : 0 };
  const held = tasks.filter(t => t.hold).length, blocked = tasks.filter(t => t.blocked).length;
  return { blocked: blocked + loose.length, going: tasks.filter(t => t.state === "open" && !t.cancelled && !t.hold && !t.blocked).length + (rest ? 1 : 0), held };
}

/** 요약에 싣는 줄 수(OwnerRequestSummary.lines). 상태를 보낼 때마다 불리므로 요청판이 바뀐 때에만 다시 센다. 세다 고장 나면 싣지 않는다. */
export class RequestLines {
  private readonly seen = new Map<string, { key: string; lines: NonNullable<OwnerRequestSummary["lines"]> }>();
  constructor(private readonly store: Store) {}
  count(projectId: string, updatedAt: string | null): OwnerRequestSummary["lines"] {
    try {
      const key = `${updatedAt}|${checkModes(this.store, projectId).items}`, had = this.seen.get(projectId);
      if (had?.key === key) return had.lines;
      const read = boardReader(this.store), lines = { blocked: 0, going: 0, held: 0 };
      for (const request of secretaryBook(this.store).list(projectId, 0).open) {
        const one = linesOf(request, boardOf(this.store, request, read));
        lines.blocked += one.blocked; lines.going += one.going; lines.held += one.held;
      }
      // 같은 때에 한 번 더 바뀔 수 있다. 바뀐 때가 지나간 뒤에 센 것만 기억한다.
      if (Date.now() - (Date.parse(updatedAt ?? "") || 0) > 1000) this.seen.set(projectId, { key, lines });
      return lines;
    } catch (e) {
      console.warn("[checks] 요청의 줄을 세지 못했습니다:", (e as Error)?.message ?? e);
      return undefined;
    }
  }
}

/** 때가 지나 저절로 풀리는 보류를 앱이 알게 한다. 30초마다 요청의 보류한 일을 앞에 본 것과 견줘, 달라졌으면 그 요청의 '바뀐 때'를 올린다. 처음에는 적기만 한다. */
export class HoldWatch {
  private seen: Map<string, string> | null = null;
  constructor(private readonly store: Store) {}
  tick(now: number): void {
    try {
      const read = boardReader(this.store, now), requests = secretaryBook(this.store), next = new Map<string, string>();
      for (const request of requests.allOpen()) {
        const { tasks, hold } = boardOf(this.store, request, read), held = hold ? hold.by : tasks.filter(t => t.hold).map(t => t.id).join(",");
        if (held) next.set(request.id, held);
      }
      const was = this.seen;
      this.seen = next;
      if (was) for (const id of new Set([...was.keys(), ...next.keys()])) if (was.get(id) !== next.get(id)) requests.touch(id);
    } catch (e) { console.warn("[checks] 보류한 일을 다시 보지 못했습니다:", (e as Error)?.message ?? e); }
  }
}

/** 이 전달들에서 직원이 아직 답하지 않은 일의 요청(열린 것만). 항목이 없으면 끝을 보고하지 않은 지시의 요청이다. */
export function openWorkRequests(store: Store, memberId: string, deliveryIds: Iterable<string>): Set<string> {
  const ids = [...deliveryIds], requests = secretaryBook(store);
  const all = new Set([...checksBook(store).unanswered(ids, memberId).flatMap(i => i.requestId ?? []), ...requests.linksByDeliveries(ids).filter(l => l.memberId === memberId && l.reportedKind !== "완료").map(l => l.requestId)]);
  return new Set([...all].filter(id => !CLOSED_STAGES.has(requests.request(id)?.stage ?? "dropped")));
}

/**
 * 직원의 턴이 시작됐다. 기다린다고 적은 일을 다시 하면 보류가 아니므로 앱이 목록을 다시 읽게 한다. 날짜 없이 적은 항목의 기다림(PM 의 wait_for)은 여기서 끝난다:
 * 그 턴의 답 없는 일이 그 일 하나일 때만이다(다른 일로 깬 턴이 지우지 않게).
 */
export function noteTurnStarted(store: Store, member: Pick<Member, "id" | "kind" | "projectId">, run: Pick<ExecutionJournal, "runId" | "deliveryIds">): void {
  if (member.kind !== "worker") return;
  try {
    const book = checksBook(store), ids = chainDeliveryIds(store, member.id, [run]), items = book.unanswered([...ids], member.id);
    if (items.length === 1 && items[0]!.waitFor && !items[0]!.waitUntil) book.endWait(items[0]!.id);
    if (waitingFor(store, [member.id]).length) for (const id of openWorkRequests(store, member.id, ids)) secretaryBook(store).touch(id);
  } catch (e) { console.warn("[checks] 다시 시작한 일을 적지 못했습니다:", (e as Error)?.message ?? e); }
}

/** 결재나 로그인·연결 카드가 열리거나 닫혔다: 대표를 기다리는 일은 보류로 보이지 않으므로, 그 직원의 답 없는 일(PM 이면 그 결재를 올린 요청)의 '바뀐 때'를 올린다. */
export function noteOwnerAsked(store: Store, decision: Pick<Decision, "id" | "projectId" | "memberId" | "createdAt">): void {
  try {
    if (!decision.memberId) return;
    const requests = secretaryBook(store), pm = store.getConductor(decision.projectId), own = pm?.id === decision.memberId ? decisionRequestId(store, decision) : null;
    if (own) requests.touch(own);
    const card = serverCards(store).get(decision.id), others = card?.kind === "site_login" || card?.kind === "github_connect" ? (card as ServerCard<"site_login" | "github_connect">).target.waiting ?? [] : [];
    for (const memberId of new Set([decision.memberId, ...others])) if (memberId !== pm?.id) for (const id of requests.unreportedOf(memberId)) requests.touch(id);
  } catch (e) { console.warn("[checks] 대표를 기다리는 일을 적지 못했습니다:", (e as Error)?.message ?? e); }
}

/**
 * 직원의 턴이 끝났다(실행을 닫은 거래 안에서 부른다): 답 없는 일을 든 채 쉬면 그 요청의 '바뀐 때'를 올려 앱이 목록을 다시 읽게 한다.
 * 그러지 않으면 앱에 지난 '하는 중'이 남아, 그 직원이 다른 물음에 답하는 동안 그 일을 하는 것처럼 보인다. 하나만 시킨 요청은 보류일 때만이다(기다린다고 적고 턴을 끝내면 그때 보류로 간다).
 */
export function noteTurnEnded(store: Store, member: Pick<Member, "id" | "kind" | "projectId">, run: Pick<ExecutionJournal, "runId" | "deliveryIds">): void {
  if (member.kind !== "worker") return;
  try {
    const requests = secretaryBook(store), idle = boardReader(store, Date.now(), () => new Set());
    for (const id of openWorkRequests(store, member.id, chainDeliveryIds(store, member.id, [run]))) {
      const { tasks, hold } = boardOf(store, requests.request(id)!, idle);
      if (tasks.length || hold) requests.touch(id);
    }
  } catch (e) { console.warn("[checks] 쉬는 직원의 일을 적지 못했습니다:", (e as Error)?.message ?? e); }
}

/**
 * 잠금 화면에 보일 남은 일(이 프로젝트들의 열린 요청만). 열린 요청이 있으면 늘 있다: 하나를 미루거나 나눴다고 '+n' 의 뜻이 바뀌지 않는다(앱의 아잉이 아래 줄과 같다).
 * left 는 막힘과 진행 중에 있는 일의 수다. 어느 일이 막혔는지 모르는 줄은 그 일들과 겹치므로 세지 않되, 셀 일이 없으면 하나로 센다. 보류한 일은 세지 않는다.
 */
export function glanceTasks(store: Store, projects: readonly Pick<Project, "id">[]): GlanceTasks | undefined {
  try {
    const on = new Set(projects.map(p => p.id)), requests = secretaryBook(store).allOpen().filter(r => on.has(r.projectId)), read = boardReader(store);
    if (!requests.length) return undefined;
    const book = checksBook(store), byMember = new Map<string, string>(), counted = new Map<string, string>();
    // 잠금 화면과 Apple 로 나가는 글이다. 비밀번호를 말한 일은 이름을 싣지 않는다(직원이 적어 둔 '지금 하는 일'이 보인다). 이름은 자른 글이라, 대표 말을 옮긴 것이면 원문을 본다.
    const secret = (task: RequestTask) => { const item = book.item(task.id); return hasSecret(task.text) || !!item?.whole && hasSecret(book.quoteOf(item) ?? ""); };
    let left = 0;
    for (const request of requests) {
      const board = boardOf(store, request, read), { tasks } = board, lines = linesOf(request, board), loose = board.loose.length;
      left += Math.max(lines.blocked - loose + lines.going, loose ? 1 : 0);
      for (const task of tasks) if (task.state === "open" && !task.hold) for (const { id } of task.doing ?? []) {
        if (byMember.has(id)) continue;
        counted.set(id, task.id);
        if (!secret(task)) byMember.set(id, task.text);
      }
      // 일이 여럿인 요청에서는 답 없는 일을 하고 있는 직원만 센다: 답을 다 적고 아직 턴 안인 직원의 줄은 남은 일이 아니다.
      if (!tasks.length && !board.hold) for (const link of request.links) if (!counted.has(link.memberId) && read.turns(link.memberId).has(link.deliveryId)) counted.set(link.memberId, request.id);
    }
    return { left, byMember, counted };
  } catch (e) {
    console.warn("[checks] 남은 일을 세지 못했습니다:", (e as Error)?.message ?? e);
    return undefined;
  }
}
