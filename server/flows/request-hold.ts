// 0.5.1: 대표가 "나중에 해"라고 한 일을 미루고(hold) "다시 시작해"라고 하면 푼다(resume). 비서의 도구와 PM 에게 가는 글은 flows/secretary.ts 가 맡고, 여기서는 어느 일인지 찾고 장부를 바꾼다.
// - 표는 server/request-holds.ts, 화면의 판정은 flows/request-tasks.ts 다. 앱이 보류로 보이는 일과 여기서 막는 일이 같아야 한다.
// - 서버는 하던 턴을 끊지 않는다. 아직 안 나간 지시만 거두고, 하던 것을 멈추는 일은 PM 이 '정리:' 지시로 한다.
// - 맡기기를 막는 것은 항목 검사가 아니라 대표의 말이라, 항목 검사가 watch 나 off 여도 막는다.
import type { Delivery, Member, Message, OwnerRequest, RequestBlock, RequestHold, RequestTask } from "../../shared/types.ts";
import { type CheckItem, checksBook } from "../checks/book.ts";
import { askPieces, sameTask, wantsAnswer } from "../checks/pieces.ts";
import { nowIso } from "../db.ts";
import { CLEANUP_PREFIX, type HandedTask, isCleanupTask, normalizeSpace, REQUEST_HOLD_HEAD } from "../delivery-text.ts";
import { endBlocks, endHolds, endRequestBlocks, heldAmong, type HeldWork, holdWork, isMarked, liveBlocks, liveHolds, resumedTimes } from "../request-holds.ts";
import { josa } from "../roles.ts";
import { stampText } from "../schedule-time.ts";
import { clipLine, CLOSED_STAGES, secretaryBook } from "../secretary-book.ts";
import { isPm } from "../secretary.ts";
import { ApiError, type Store } from "../store.ts";
import { chainDeliveryIds, executionAt } from "../turn-chain.ts";
import { findWaits, type MemberWait, pullWait } from "../wait-book.ts";
import { checkModes, type DraftTask, ensureSources, type ItemPlan, draftLoose, noteDrafts, planDrafts, planItems, type RequestedTask, singleAsk } from "./checks.ts";
import { itemsLeft, namedItems, requestHeld, turnReader, withTasks } from "./request-tasks.ts";
import { noteInstructionWithdrawn, openTurnRequests } from "./secretary.ts";

/** 보류 이유의 길이. */
export const HOLD_NOTE_MAX = 80;
/** 판 요약의 한 줄에 싣는 일의 수와 이름의 길이. */
const DIGEST_TASKS_MAX = 5, DIGEST_NAME_MAX = 40;

const bareId = (id: string): string => id.trim().replace(/^#/, "");
const named = (names: readonly string[], max = 10): string => names.length > max ? `${names.slice(0, max).join(", ")} 외 ${names.length - max}` : names.join(", ");
/** 이 일의 이름. 나누지 않은 요청이면 요청의 이름이다. */
function nameOf(store: Store, item: CheckItem): string {
  const request = item.requestId ? secretaryBook(store).request(item.requestId) : null, row = request ? namedItems(store, request).find(r => r.item.id === item.id) : undefined;
  return row?.name ?? (item.whole && request ? request.summary : checksBook(store).nameOf(item));
}
/** 이 요청에서 대표가 보류한 일의 이름. 요청째면 요청의 이름 하나다. */
export function heldNames(store: Store, request: OwnerRequest, holds: readonly HeldWork[] = liveHolds(store, request.id)): string[] {
  const left = checksBook(store).items(request.id).filter(i => i.state === "open" || i.state === "not_done"), names = heldAmong(store, left, holds.filter(h => h.requestId === request.id)).map(i => nameOf(store, i));
  return names.length ? names : holds.some(h => h.requestId === request.id) ? [request.summary] : [];
}

// ---- 비서와 도구에 보이는 상태 ----

/** 보류의 까닭 한 마디: `대표가 나중에 · 명절 지나고`, `포장 화면의 일이 끝나면`. */
export function holdText(hold: RequestHold): string {
  const why = hold.text ? ` · ${hold.text}` : "";
  if (hold.by === "owner") return `대표가 나중에${why}`;
  if (hold.by === "after") return `${hold.after}의 일이 끝나면${why}`;
  if (hold.by === "until" && hold.until) return `${hold.until.length > 10 ? stampText(Date.parse(hold.until), Intl.DateTimeFormat().resolvedOptions().timeZone) : hold.until}까지${why}`;
  return hold.text ?? "기다리는 중";
}
/** 지금 돌고 있거나, 맡겼고 앞 일이 끝나면 시작할 일인가. */
const underWay = (task: RequestTask): boolean => task.state === "open" && !task.cancelled && !task.hold && !task.blocked && (!!task.doing?.length || task.step === "assigned" && !!task.members?.length);
export function taskState(task: RequestTask): string {
  if (task.cancelled) return "취소됨";
  if (task.hold) return `보류(${holdText(task.hold)})`;
  if (task.blocked || task.state === "not_done") return `막힘${task.blocked?.why ? `(${clipLine(task.blocked.why, 60)})` : ""}`;
  if (task.state !== "open") return "끝남";
  if (task.doing?.length) return `하는 중(${task.doing.map(m => m.name).join(", ")})`;
  if (task.step === "reported") return "보고함(PM 확인 전)";
  return task.members?.length ? `${task.step === "assigned" ? "맡김" : "맡아 진행"}(${task.members.map(m => m.name).join(", ")})` : "아직 맡기지 않음";
}
/** requests 도구가 요청 하나를 자세히 볼 때 싣는 칸. */
export function requestTaskView(store: Store, request: OwnerRequest): { tasks?: { id: string; name: string; state: string }[]; hold?: string } {
  const view = withTasks(store, request);
  return { ...(view.tasks?.length ? { tasks: view.tasks.map(t => ({ id: t.id, name: t.text, state: taskState(t) })) } : {}), ...(view.hold ? { hold: holdText(view.hold) } : {}) };
}
/** 판 요약에서 요청 줄 아래에 붙는 줄. 보류나 막힌 일이 없으면 빈 목록이다. */
export function boardTaskLines(view: Pick<OwnerRequest, "tasks" | "hold" | "looseBlocks">): string[] {
  const name = (text: string) => clipLine(text, DIGEST_NAME_MAX), list = (all: readonly string[]) => named(all, DIGEST_TASKS_MAX), tasks = view.tasks ?? [];
  const held = tasks.filter(t => t.hold).map(t => `${name(t.text)}(${holdText(t.hold!)})`), blocked = tasks.filter(t => t.blocked).map(t => name(t.text));
  const loose = (view.looseBlocks ?? []).map((block: RequestBlock) => { const among = tasks.filter(t => block.taskIds?.includes(t.id)).map(t => name(t.text)); return among.length ? `이 중 하나: ${list(among)}` : "어느 일인지 모름"; });
  return [
    ...(held.length ? [`  보류: ${list(held)}`] : view.hold ? [`  보류: 요청 전체(${holdText(view.hold)})`] : []),
    ...(blocked.length || loose.length ? [`  막힌 일: ${[...(blocked.length ? [list(blocked)] : []), ...loose].join(" · ")}`] : []),
  ];
}

// ---- 어느 일인가 ----

const NOTHING_CHANGED = "바꾼 것이 없고 대표에게 남긴 말도 없습니다";
const refuse = (text: string): never => { throw new ApiError(409, text, "request_task_choose"); };
const SPLIT_FIRST = "아직 일을 나누지 않은 요청입니다. 일부만 미루려면 tasks 대신 items 에 그 요청에서 시킨 일을 모두 적고(text, quote 는 대표 말 그대로) 미룰 것에만 later:true 를 넣어 다시 hold 하세요. 전체를 미루려면 tasks 와 items 없이 부르세요";
const TAKEN = "이 요청의 일을 나눠 적을 수 없어 보류 칸에 넣지 못했습니다. amend 로 PM에게 전하세요. 보류 칸에 넣었다고 말하지 마세요";
const taskList = (tasks: readonly RequestTask[]): string => tasks.map(t => `${t.id} ${clipLine(t.text, DIGEST_NAME_MAX)} · ${taskState(t)}`).join(" / ");

/** 고른 말에 맞는 것 하나: 번호, 같은 이름, 한쪽이 다른 쪽을 품는 것이 하나뿐일 때. */
function pick<T extends { id: string; text: string }>(tasks: readonly T[], ref: string): T | null {
  const flat = (text: string) => normalizeSpace(text).normalize("NFC").toLowerCase().replace(/[\s.,!?"'「」·]+/g, ""), said = flat(ref), byId = tasks.find(t => t.id === bareId(ref));
  if (byId || !said) return byId ?? null;
  const same = tasks.filter(t => flat(t.text) === said);
  if (same.length) return same.length === 1 ? same[0]! : null;
  const near = tasks.filter(t => { const name = flat(t.text); return name.includes(said) || said.includes(name); });
  return near.length === 1 ? near[0]! : null;
}
/** 고른 말들을 일로 바꾼다. 하나라도 못 찾거나, 끝난 일이면 목록을 돌려주고 아무것도 하지 않는다. */
function choose(tasks: readonly RequestTask[], refs: readonly string[], verb: string): RequestTask[] {
  const list = `이 요청의 일: ${taskList(tasks)}`, found = refs.map(ref => pick(tasks, ref) ?? refuse(`어느 일인지 정하지 못했습니다: ${JSON.stringify(ref)}. ${NOTHING_CHANGED}. tasks 에 일의 번호(ri_…)를 넣어 다시 부르세요. ${list}`));
  const over = found.find(t => t.cancelled || t.state === "done" || t.state === "answered");
  if (over) refuse(`이미 끝난 일이라 ${verb} 수 없습니다: ${over.text}. ${NOTHING_CHANGED}. 고칠 것이 있으면 amend 로 덧붙이세요. ${list}`);
  return [...new Set(found)];
}
/** 나누지 않은 요청에서 고른 말이 그 요청 자체를 가리키는가. 시킨 말이 하나뿐이면 무엇이라 부르든 그 일이다. */
function meansWhole(store: Store, request: OwnerRequest, refs: readonly string[]): boolean {
  if (refs.length !== 1) return false;
  const items = checksBook(store).items(request.id), whole = items.filter(i => i.whole && i.state !== "not_ask"), row = namedItems(store, request)[0];
  if (items.some(i => i.id === bareId(refs[0]!)) || !!pick([{ id: request.id, text: request.summary }, ...(row && row.name !== request.summary ? [{ id: row.item.id, text: row.name }] : [])].filter(t => normalizeSpace(t.text) === normalizeSpace(refs[0]!)), refs[0]!)) return true;
  const single = items.length ? whole.length === 1 && singleAsk(store, request.projectId, request.id, whole[0]!) : request.sourceMessageIds.flatMap(id => { const body = store.getMessage(id)?.body ?? ""; return askPieces(body).filter(p => wantsAnswer(body.slice(p.start, p.end))); }).length < 2;
  return single && !!pick([{ id: request.id, text: `${request.summary} ${(whole[0] && checksBook(store).quoteOf(whole[0])) ?? request.quote ?? ""}` }], refs[0]!);
}

// ---- 미루기 ----

export interface HoldAsk { tasks?: readonly string[] | null; items?: readonly RequestedTask[] | null; note?: string | null }
export interface HoldPlan {
  /** 이 요청에 남는 일이 없다. */
  whole: boolean;
  itemIds: string[];
  /** 이번에 나눠 적을 일(나누지 않은 요청의 일부만 미룰 때). */
  drafts: DraftTask[];
}
/** 무엇을 미룰지 정한다. 아무것도 적지 않는다. 정하지 못하면 409 로 목록이나 부르는 법을 돌려준다. */
export function planHold(store: Store, request: OwnerRequest, ask: HoldAsk): HoldPlan {
  const view = withTasks(store, request), tasks = view.tasks ?? [], items = ask.items ?? [], given = (ask.tasks ?? []).map(t => t.trim()).filter(Boolean);
  // 이미 나뉜 요청이면 items 로 적은 것도 그 일의 이름으로 읽는다.
  const wanted = (items.some(i => i.later) ? items.filter(i => i.later) : given.length ? [] : items).map(i => i.text), refs = tasks.length ? [...new Set([...given, ...wanted])] : given;
  if (tasks.length && refs.length) return { whole: false, itemIds: choose(tasks, refs, "미룰").map(t => t.id), drafts: [] };
  if (!refs.length && !items.length || refs.length && meansWhole(store, request, refs)) {
    const left = itemsLeft(store, request.id).map(i => i.id);
    if (!left.length && (tasks.length || request.stage === "reported")) refuse(`미룰 일이 남아 있지 않습니다(답이 다 왔습니다). ${NOTHING_CHANGED}.${tasks.length ? ` 이 요청의 일: ${taskList(tasks)}` : ""}`);
    return { whole: true, itemIds: left, drafts: [] };
  }
  if (checkModes(store, request.projectId).items === "off") refuse(`이 프로젝트는 일을 나눠 적지 않아 일부만 보류 칸에 넣을 수 없습니다. ${NOTHING_CHANGED}. 일부만 미루는 말이면 amend 로 PM에게 전하고, 전체면 tasks 와 items 없이 다시 hold 하세요`);
  if (!items.some(i => i.later) || refs.some(ref => !pick(items.map((i, n) => ({ id: `${n}`, text: i.text })), ref))) refuse(`${SPLIT_FIRST}. ${NOTHING_CHANGED}`);
  const messages = request.sourceMessageIds.flatMap(id => store.getMessage(id) ?? []), { tasks: drafts } = planDrafts(store, request.projectId, request.id, messages, [], items, 2);
  if (!drafts.length && messages.some(m => checksBook(store).taken("message", m.id).length)) refuse(`${TAKEN}. ${NOTHING_CHANGED}`);
  requireLater(items, drafts, NOTHING_CHANGED);
  return { whole: false, itemIds: drafts.flatMap(d => d.later ? [d.id] : []), drafts };
}
/** 나중에 하라고 한 일이 모두 장부에 적힐 수 있는가. 못 적으면 보류 칸에 없는데 대표에게는 미뤘다고 말하게 된다. */
export function requireLater(items: readonly RequestedTask[], drafts: readonly DraftTask[], unchanged: string): void {
  const missing = items.filter(i => i.later && !drafts.some(d => d.later === i));
  if (missing.length) refuse(`나중에 할 일을 적지 못했습니다: ${missing.map(i => `「${clipLine(i.text, DIGEST_NAME_MAX)}」`).join(", ")}. ${unchanged}. quote 에 그 일을 시킨 대표 말만 글자 그대로(네 글자 이상, 다른 일과 겹치지 않게) 넣고, 시킨 일을 모두 items 에 적어 다시 부르세요`);
}
/** 이미 모두 미뤄 둔 일인가. */
export const alreadyHeld = (store: Store, request: OwnerRequest, plan: HoldPlan): boolean => {
  const holds = liveHolds(store, request.id), whole = holds.some(h => !h.itemId);
  return !plan.drafts.length && (plan.itemIds.length ? plan.itemIds.every(id => whole || holds.some(h => h.itemId === id)) : whole);
};

/** 한 일. withdrawn 은 거둔 지시, doers 는 이미 받은 지시로 그 일을 하는 팀장(지금 이름), pumped 는 줄의 글이 바뀐 팀장이다. */
export interface HoldDone { tasks: HandedTask[]; withdrawn: number; doers: string[]; whole: boolean }
/** 보류를 적고 아직 안 나간 지시를 거둔다(부르는 쪽의 거래 안에서). 보류 칸에 보이지 않으면 던져 모두 되돌린다. */
export function applyHold(store: Store, request: OwnerRequest, plan: HoldPlan, note: string | null, source: Message, at = nowIso()): HoldDone {
  const { projectId, id: requestId } = request;
  if (plan.drafts.length) { ensureSources(store, request); noteDrafts(store, projectId, requestId, plan.drafts); }
  // 통째로 미루는데 아무 일에도 들지 않은 시킨 말이 있으면 그 말도 일로 적는다: 두면 그것만 진행 중에 남는다.
  const loose = plan.whole && plan.itemIds.length ? draftLoose(store, request) : [], itemIds = [...plan.itemIds, ...loose];
  const hold = (ids: readonly string[]) => holdWork(store, { projectId, requestId, itemIds: ids, note: note ? clipLine(note, HOLD_NOTE_MAX - 1) : null, sourceMessageId: source.id }, at);
  hold(itemIds);
  // 시키는 말투가 없는 글은 일로 세지 않지만 PM 이 뒤에 나눌 수 있다. 그 자리에도 적어 두어야 나눈 조각이 보류를 잇는다.
  const quiet = itemIds.length ? [] : checksBook(store).items(requestId).filter(i => i.state === "open" && i.whole);
  if (quiet.length) hold(quiet.map(i => i.id));
  const shown = () => { const view = withTasks(store, secretaryBook(store).request(requestId)!); return view.tasks?.length ? itemIds.length > 0 && itemIds.every(id => view.tasks!.some(t => t.id === id && t.hold)) || view.tasks.length >= 40 : !!view.hold; };
  // 나눈 일이 하나뿐이라 줄이 서지 않는다. 남은 말도 일로 적으면 둘이 된다.
  if (!shown() && !(draftLoose(store, request).length && shown())) refuse(`${TAKEN}. ${NOTHING_CHANGED}`);
  const names = heldNames(store, request), book = checksBook(store);
  const tasks = itemIds.flatMap(id => { const item = book.item(id); return item ? [{ id, text: nameOf(store, item) }] : []; });
  const { withdrawn, doers } = withdrawHeld(store, request, itemIds, names, at);
  secretaryBook(store).touch(requestId);
  return { tasks, withdrawn, doers, whole: requestHeld(store, request) };
}

/** 지시 끝에 붙는 줄: 대표가 미뤄 이 지시로 하지 않는 일. */
const SKIP_HEAD = "하지 않는 일(대표가 나중으로 미룸): ", skipLine = (names: readonly string[]): string => `\n${SKIP_HEAD}${named(names)}`;
/** 미루며 거둔 지시에 남는 까닭. */
const WITHDRAWN = "대표가 나중으로 미뤄 서버가 거뒀습니다";
/** 아직 들어가지 않은 지시를 거두거나 고친다. 이미 들어간 지시의 팀장은 이름만 돌려준다(멈추는 일은 PM 이 정한다). */
function withdrawHeld(store: Store, request: OwnerRequest, itemIds: readonly string[], names: readonly string[], at: string): { withdrawn: number; doers: string[] } {
  const book = checksBook(store), links = new Map<string, string>(), held = new Set(itemIds), whole = requestHeld(store, request);
  for (const id of itemIds) for (const l of book.waiting(id)) links.set(l.deliveryId, l.memberId);
  // 일을 고르지 않고 맡긴 지시도 이 요청의 일이다.
  for (const l of request.links) if (l.reportedKind !== "완료" && !links.has(l.deliveryId) && !book.assigned([l.deliveryId], l.memberId).length) links.set(l.deliveryId, l.memberId);
  const doers = new Set<string>();
  let withdrawn = 0;
  for (const [deliveryId, memberId] of links) {
    const delivery = store.getDelivery(deliveryId), member = store.getMember(memberId);
    if (!delivery || delivery.status === "failed" || !member) continue;
    const work = book.unanswered([deliveryId], memberId), mine = work.filter(i => held.has(i.id));
    const all = work.length ? heldAmong(store, work).length === work.length : whole && secretaryBook(store).linksByDeliveries([deliveryId]).every(l => { const other = secretaryBook(store).request(l.requestId); return !other || CLOSED_STAGES.has(other.stage) || requestHeld(store, other); });
    if (delivery.status === "queued" || delivery.status === "held") {
      if (all && store.withdrawQueued(deliveryId, WITHDRAWN)) {
        book.forgetDelivery(deliveryId, at);
        noteInstructionWithdrawn(store, deliveryId);
        withdrawn++;
        continue;
      }
      // 미룬 일의 줄은 맡은 항목에서도 뺀다. 남기면 하지 않을 일의 답을 적게 된다.
      const kept = delivery.text.split("\n").filter(line => !mine.some(i => line.startsWith(`- ${i.id} `))).join("\n");
      if (!all && store.rewriteQueuedText(deliveryId, kept + skipLine(mine.length ? mine.map(i => nameOf(store, i)) : names))) { book.forgetDelivery(deliveryId, at, mine.map(i => i.id)); continue; }
    }
    if (mine.length || !work.length && whole) doers.add(member.name);
  }
  return { withdrawn, doers: [...doers] };
}

/** 요청째(항목 없이) 미룬 요청에 새로 시킨 일이 붙는다: 그때 있던 일마다의 줄로 바꾼다. 그러지 않으면 새 일까지 미룬 것이 되거나 미룬 일이 목록에서 사라진다. 바꿀 항목이 없으면 false. */
export function spreadHold(store: Store, requestId: string, at = nowIso()): boolean {
  const whole = liveHolds(store, requestId).find(h => !h.itemId);
  if (!whole) return true;
  const items = heldAmong(store, checksBook(store).items(requestId).filter(i => i.state === "open" || i.state === "not_done"), [whole]);
  if (!items.length) return false;
  endHolds(store, requestId, null, "done", at);
  holdWork(store, { ...whole, itemIds: items.map(i => i.id) }, whole.heldAt);
  return true;
}

// ---- 다시 시작 ----

export interface ResumePlan {
  whole: boolean;
  itemIds: string[];
  /** 고른 일이 모두 지금 하는 중이라 바꿀 것이 없다. 그 상태의 글이다. */
  running: string | null;
  /** 일부만 다시 시작하지만 어느 일인지 모르는 막힘까지 모두 푼다. */
  blocks?: true;
}
/**
 * 무엇을 다시 시작할지 정한다. 비우면 대표가 미룬 일, 막힌 일과 못 한 일, 때를 기다리는 일의 차례로 앞의 것이 있으면 그것 모두다: 막힘에 답한 말이 PM 이 순서를 정해 둔 뒷일을 당기지 않게.
 * 대표가 미룬 일과 막힌 일이 함께 있으면 어느 쪽인지 몰라 409 로 목록을 돌려준다.
 */
export function planResume(store: Store, request: OwnerRequest, given: readonly string[] | null | undefined): ResumePlan {
  const view = withTasks(store, request), tasks = view.tasks ?? [], refs = (given ?? []).map(t => t.trim()).filter(Boolean);
  if (tasks.length) {
    const open = tasks.filter(t => !t.cancelled && (t.state === "open" || t.state === "not_done")), held = open.filter(t => t.hold), put = held.filter(t => t.hold!.by === "owner"), stuck = open.filter(t => !t.hold && (t.blocked || t.state === "not_done")), blocked = stuck.length > 0 || !!view.looseBlocks?.length;
    if (!refs.length && put.length && blocked) refuse(`대표가 미룬 일과 막힌 일이 함께 있어 어느 것을 다시 시작할지 정하지 못했습니다. ${NOTHING_CHANGED}. 대표 말에 맞는 일의 번호(ri_…)를 tasks 에 넣어 다시 부르세요. 이 요청의 일: ${taskList(tasks)}`);
    const chosen = refs.length ? choose(tasks, refs, "다시 시작할") : put.length ? put : blocked ? stuck : held.length ? held : open;
    if (!chosen.length && !view.looseBlocks?.length) refuse(`다시 시작할 일이 없습니다. ${NOTHING_CHANGED}. 고칠 것이 있으면 amend 로 덧붙이세요. 이 요청의 일: ${taskList(tasks)}`);
    const still = chosen.filter(t => !underWay(t));
    if (chosen.length && !still.length) return { whole: false, itemIds: [], running: taskList(chosen) };
    return { whole: !refs.length && (!held.length || chosen.length === open.length), itemIds: still.map(t => t.id), running: null, ...(!refs.length && blocked ? { blocks: true as const } : {}) };
  }
  if (refs.length && !meansWhole(store, request, refs)) refuse(`아직 일을 나누지 않은 요청이라 고른 일을 찾지 못했습니다. ${NOTHING_CHANGED}. tasks 없이 부르면 이 요청 전체를 다시 시작합니다. 일부만 다시 할 것이면 전체를 다시 시작한 뒤, items 에 시킨 일을 모두 적고 계속 미룰 것에만 later:true 를 넣어 hold 하세요`);
  const read = turnReader(store), links = request.links.filter(l => l.reportedKind !== "완료" && l.memberName);
  const busy = links.filter(l => read(l.memberId).has(l.deliveryId) || ["queued", "held", "delivering"].includes(store.getDelivery(l.deliveryId)?.status ?? ""));
  if (!view.hold && request.stage !== "blocked") {
    if (busy.length) return { whole: true, itemIds: [], running: `${request.summary} · 하는 중(${[...new Set(busy.map(l => l.memberName))].join(", ")})` };
    if (request.stage === "reported") refuse(`이미 끝나 PM 이 마무리하는 요청입니다. ${NOTHING_CHANGED}. 고칠 것이 있으면 amend 로 덧붙이세요`);
  }
  return { whole: true, itemIds: itemsLeft(store, request.id).map(i => i.id), running: null };
}

export interface ResumeDone { tasks: HandedTask[]; /** 서버가 스스로 시작시키는 것을 PM 에게 알리는 줄. */ served: string[]; /** 고른 일이 모두 그렇게 시작된다. */ done: boolean }
/** 보류와 막힘을 풀고, 적어 둔 기다림이 있으면 때를 지금으로 당긴다(부르는 쪽의 거래 안에서). */
export function applyResume(store: Store, request: OwnerRequest, plan: ResumePlan, now: number, at = new Date(now).toISOString()): ResumeDone {
  const book = checksBook(store), requests = secretaryBook(store), ids = plan.itemIds, waits = waitsFor(store, request, ids, plan.whole);
  const before = ids.map(id => ({ id, left: book.waiting(id) as readonly { memberId: string; deliveryId: string }[] })), since = liveHolds(store, request.id)[0]?.heldAt ?? at;
  const tasks = namedItems(store, request).length > 1 ? ids.flatMap(id => { const item = book.item(id); return item ? [{ id, text: nameOf(store, item) }] : []; }) : [];
  endHolds(store, request.id, plan.whole ? null : ids, "resume", at);
  if (plan.whole || plan.blocks) endRequestBlocks(store, request.id, at); else endBlocks(store, ids, at);
  for (const id of ids) { book.endWait(id, at); book.reopen(id, at); }
  const served: string[] = [], started = new Set<string>(), woken = new Set<string>();
  for (const { wait, items } of waits) {
    // 아직 미룬 일이 섞인 지시는 그대로 넣을 수 없다. PM 이 다시 맡긴다.
    if (wait.kind === "assign" && heldAmong(store, items).length) continue;
    const member = store.getMember(wait.memberId);
    if (!member) continue;
    pullWait(store, wait.id, now);
    const what = items.filter(i => ids.includes(i.id)).map(i => i.id), list = what.length ? `(${what.join(", ")})` : "";
    for (const id of what) { started.add(id); woken.add(`${id} ${member.id}`); }
    woken.add(` ${member.id}`);
    served.push(wait.kind === "assign" ? `서버가 지금 ${member.name}에게 적어 둔 지시를 넣습니다${list}. 다시 맡기지 마세요` : `서버가 지금 ${josa(member.name, "을")} 깨워 이어서 하게 합니다${list}. 다시 맡기지 마세요`);
  }
  // 같은 일을 함께 맡았지만 기다림을 적지 않은 팀장(지시를 거뒀거나 '정리:'로 멈췄다)은 서버가 깨우지 않는다. PM 이 다시 맡겨야 한다.
  const works = tasks.length ? before : [{ id: "", left: request.links.filter(l => l.memberName && (l.reportedKind !== "완료" || (l.reportedAt ?? "") > since)) }];
  const behind = served.length ? leftBehind(store, request, works, woken) : [];
  if (behind.length) served.push(`${named(behind)}의 몫은 서버가 다시 시작시키지 않습니다. 같은 request_id 로 다시 맡기세요`);
  // 나머지가 다 끝나 '보고됨'이던 요청도 할 일이 다시 생겼다.
  if (request.stage === "reported" || request.stage === "blocked" && !liveBlocks(store, request.id).length) requests.setStage(request.id, "accepted", null, at);
  requests.touch(request.id);
  return { tasks, served, done: served.length > 0 && !behind.length && (ids.length && tasks.length ? ids.every(id => started.has(id)) : true) };
}
/**
 * 이 일들을 맡았는데 서버가 깨우지 않는(woken 은 `일 팀장`) 팀장의 이름. 지금 하고 있거나 지시가 들어갈 차례인 팀장은 뺀다.
 * 미루며 거두거나 고친 지시는 맡은 줄이 지워져 있어 글로 찾는다. 그 뒤 새로 맡긴 팀장이면 아니다.
 */
function leftBehind(store: Store, request: OwnerRequest, works: readonly { id: string; left: readonly { memberId: string; deliveryId: string }[] }[], woken: ReadonlySet<string>): string[] {
  const read = turnReader(store), out = new Set<string>();
  const cut = store.db.query<{ id: string; member_id: string; text: string; status: string }, [string, string, string, string]>(`SELECT d.id, d.member_id, d.text, d.status FROM deliveries d WHERE d.project_id = ? AND d.kind = 'instruction' AND (d.last_error = ? OR instr(d.text, ?) > 0)
    AND EXISTS (SELECT 1 FROM owner_request_links l WHERE l.delivery_id = d.id AND l.request_id = ?) AND NOT EXISTS (SELECT 1 FROM owner_request_links l WHERE l.request_id = ?4 AND l.member_id = d.member_id AND l.delivery_id <> d.id AND l.created_at >= d.created_at)`)
    .all(request.projectId, WITHDRAWN, SKIP_HEAD, request.id);
  for (const { id, left } of works) {
    const item = id ? checksBook(store).item(id) : null, name = item ? nameOf(store, item) : "";
    const lost = cut.filter(d => !item ? d.status === "failed" : d.status === "failed" ? d.text.includes(`- ${id} `) || !d.text.includes("- ri_") : d.text.includes(SKIP_HEAD) && d.text.split(SKIP_HEAD)[1]!.includes(name));
    const idle = left.filter(l => !read(l.memberId).has(l.deliveryId) && !["queued", "held", "delivering"].includes(store.getDelivery(l.deliveryId)?.status ?? ""));
    for (const memberId of [...idle.map(l => l.memberId), ...lost.map(d => d.member_id)]) if (!woken.has(`${id} ${memberId}`)) out.add(memberId);
  }
  return [...out].flatMap(id => store.getMember(id)?.name ?? []);
}
/** 고른 일을 기다리게 한 줄. 어느 일의 것인지 모르는 지시는 요청 전체를 다시 시작할 때만 당긴다. */
function waitsFor(store: Store, request: OwnerRequest, ids: readonly string[], whole: boolean): { wait: MemberWait; items: CheckItem[] }[] {
  return findWaits(store, "state = 'waiting' AND kind IN ('assign','self') AND project_id = ?", request.projectId).flatMap(wait => {
    const items = wait.kind === "assign" ? savedItems(store, wait) : checksBook(store).unanswered([...waitedWork(store, wait)], wait.memberId);
    const mine = items.length ? items.some(i => ids.includes(i.id)) : whole && (wait.requestId === request.id || wait.kind === "self" && request.links.some(l => l.memberId === wait.memberId && waitedWork(store, wait).has(l.deliveryId)));
    return mine ? [{ wait, items }] : [];
  });
}
/** 스스로 기다리는 팀장의 일(그 기다림을 적은 턴들이 이은 지시). */
const waitedWork = (store: Store, wait: MemberWait): Set<string> => chainDeliveryIds(store, wait.memberId, wait.turns.flatMap(id => store.getExecutionJournal(id) ?? []));
/** 적어 둔 지시가 고른 일. 인용으로 고른 것은 지금 그 자리에 있는 일이다. */
function savedItems(store: Store, wait: MemberWait): CheckItem[] {
  const input = wait.input as { items?: Parameters<typeof planItems>[2]; requestId?: string | null } | null, by = wait.byId ? store.getMember(wait.byId) : null;
  if (!input?.items?.length || !by) return [];
  let plan: ItemPlan | null = null;
  try { plan = planItems(store, by, input.items, wait.requestId ?? input.requestId); } catch { /* 때가 됐을 때 까닭과 함께 PM 에게 넘어간다 */ }
  return plan ? plannedItems(store, plan) : [];
}

// ---- 맡기기 막기 ----

const REFUSED = (names: readonly string[]): string => `대표가 나중에 하기로 한 일입니다: ${named(names)}. 다시 시작하라는 글이 오면 맡기세요. 하던 것을 멈추게 하는 지시만 '${CLEANUP_PREFIX}'로 시작해 보내세요`;
export const heldError = (names: readonly string[]): ApiError => new ApiError(409, REFUSED(names), "request_held");

/** 그 자리와 같은 일을 가리키는 항목. */
export function itemsAt(store: Store, spot: { sourceKind: CheckItem["sourceKind"]; sourceId: string; range: { start: number; end: number } }): CheckItem[] {
  return checksBook(store).itemsOfSource(spot.sourceKind, spot.sourceId).filter(i => i.range && (i.state === "open" || i.state === "not_done") && sameTask(i.range, spot.range));
}
const plannedItems = (store: Store, plan: ItemPlan): CheckItem[] => [...new Map(plan.steps.flatMap(step => "pick" in step ? checksBook(store).item(step.pick) ?? [] : itemsAt(store, { sourceKind: step.split.source.kind, sourceId: step.split.source.id, range: step.split.range }))
  .filter(i => i.state === "open" || i.state === "not_done").map(i => [i.id, i])).values()];

/** 맡기려는 것. saved 는 서버가 적어 둔 지시를 때가 돼 넣는 것이다(PM 의 턴이 아니다). */
export interface AssignWork { requestId?: string | null; task: string | null; plan?: ItemPlan | null; saved?: boolean }
/**
 * PM 이 맡기려는 일이 대표가 미룬 것이면 던진다(409 request_held). 지시를 넣는 거래 안, 넣기 전에 부른다: PM 의 턴이 도는 중에 온 보류도 여기서 잡힌다.
 * line 은 일부만 미룬 요청을 일을 고르지 않고 맡길 때 지시 끝에 붙일 줄, cleanup 은 이 지시가 보류한 일의 정리일 때 그 요청들이다(항목에도 요청에도 잇지 않는다).
 */
export function heldWork(store: Store, pm: Member | undefined, work: AssignWork): { line: string; cleanup: string[] } {
  const none = { line: "", cleanup: [] as string[] };
  if (!pm || !isPm(store, pm)) return none;
  const holds = liveHolds(store).filter(h => h.projectId === pm.projectId);
  if (!holds.length) return none;
  const book = secretaryBook(store), turn = work.requestId || work.saved ? { ids: [], deliveries: [] } : openTurnRequests(store, pm);
  const told = turn.deliveries.flatMap(d => (d.kind === "request" && REQUEST_HOLD_HEAD.exec(d.text)?.[1]) || []);
  const ids = work.requestId ? [bareId(work.requestId)] : [...new Set([...turn.ids, ...told])], requests = ids.flatMap(id => book.request(id) ?? []), some = requests.filter(r => holds.some(h => h.requestId === r.id));
  if (isCleanupTask(work.task) && some.length) return { line: "", cleanup: some.map(r => r.id) };
  const picked = heldAmong(store, work.plan ? plannedItems(store, work.plan) : [], holds);
  if (picked.length) throw heldError(picked.map(i => nameOf(store, i)));
  const whole = some.filter(r => requestHeld(store, r, holds)), refused = () => heldError(whole.flatMap(r => heldNames(store, r, holds)));
  if (work.requestId ? whole.length : whole.length && whole.length === requests.length && !otherWork(turn.deliveries)) throw refused();
  // 일을 골라 맡겼으면 무엇을 하는지 분명하다.
  if (work.plan?.steps.length) return none;
  const part = some.filter(r => !whole.includes(r) && (work.requestId || turn.ids.includes(r.id)));
  return { line: part.length ? skipLine(part.flatMap(r => heldNames(store, r, holds))) : "", cleanup: [] };
}
/** 이 턴에 비서 요청이 아닌 일도 있는가. 있으면 요청을 적지 않은 지시가 무엇의 것인지 모르니 막지 않는다. */
const otherWork = (turn: readonly Delivery[]): boolean => { const work = turn.filter(d => d.wake && d.kind !== "compact"); return !work.length || work.some(d => d.kind !== "request"); };

/** PM 이 맡기지 않고 나누기만 할 때(request_items 의 split): 나누지 않은 통째를 여러 조각으로 나누는 것은 되고 보류를 잇는다. 이미 나눈 보류한 일을 합치거나 다시 나누지는 못한다. */
export function refuseHeldSplit(store: Store, spot: Parameters<typeof itemsAt>[1]): void {
  const held = heldAmong(store, itemsAt(store, spot).filter(i => !i.whole && !(i.range!.start === spot.range.start && i.range!.end === spot.range.end)));
  if (held.length) throw heldError(held.map(i => nameOf(store, i)));
}

// ---- 이미 하던 팀장 ----

/** 이 지시들의 답 없는 일 가운데 대표가 미룬 것. all 이면 남은 일이 모두 그것이다. */
export function heldIn(store: Store, memberId: string, deliveryIds: Iterable<string>): { all: boolean; names: string[] } {
  const holds = liveHolds(store);
  if (!holds.length) return { all: false, names: [] };
  const ids = [...deliveryIds], items = checksBook(store).assigned(ids, memberId).filter(a => !a.answer && (a.item.state === "open" || a.item.state === "not_done")).map(a => a.item), held = heldAmong(store, items, holds);
  if (items.length) return { all: held.length === items.length, names: held.map(i => nameOf(store, i)) };
  const book = secretaryBook(store), requests = [...new Set(book.linksByDeliveries(ids).filter(l => l.memberId === memberId).map(l => l.requestId))].flatMap(id => book.request(id) ?? []).filter(r => !CLOSED_STAGES.has(r.stage));
  return { all: requests.length > 0 && requests.every(r => requestHeld(store, r, holds)), names: requests.flatMap(r => holds.some(h => h.requestId === r.id) ? heldNames(store, r, holds) : []) };
}
/** 적어 둔 기다림의 일 가운데 대표가 미룬 것. 정리 지시는 보류한 일을 멈추게 하는 것이라 막지 않는다. */
export function heldWait(store: Store, wait: MemberWait): { all: boolean; names: string[] } {
  const none = { all: false, names: [] as string[] };
  if (wait.kind === "self") return heldIn(store, wait.memberId, waitedWork(store, wait));
  const input = wait.input as { text?: string } | null, holds = liveHolds(store);
  if (!holds.length || isCleanupTask(input?.text)) return none;
  const items = savedItems(store, wait), held = heldAmong(store, items, holds), request = wait.requestId ? secretaryBook(store).request(wait.requestId) : null;
  if (items.length) return { all: held.length === items.length, names: held.map(i => nameOf(store, i)) };
  return request && requestHeld(store, request, holds) ? { all: true, names: [request.summary] } : none;
}
/** 팀장을 깨우는 글 끝에 붙는 줄(맡긴 일의 끝, 로그인, 결재의 답, 스스로 적은 기다림). 그 일에 미룬 것이 없으면 빈 글이다. */
export function heldLine(store: Store, memberId: string, deliveryIds: Iterable<string>): string {
  try {
    const { names } = heldIn(store, memberId, deliveryIds);
    return names.length ? `\n이 일은 대표가 나중으로 미뤘습니다: ${named(names)}. 이어서 하지 말고 결과만 적으세요` : "";
  } catch (e) { console.warn("[holds] 보류한 일을 읽지 못했습니다:", (e as Error)?.message ?? e); return ""; }
}
/** 그 실행들이 하던 일로 깨울 때. */
export const heldRunLine = (store: Store, memberId: string, runIds: readonly (string | null | undefined)[]): string =>
  heldLine(store, memberId, chainDeliveryIds(store, memberId, runIds.flatMap(id => (id && store.getExecutionJournal(id)) || [])));
/** 결재를 올린 턴의 일로 깨울 때. PM 에게 가는 답에는 붙이지 않는다. */
export function heldAnswerLine(store: Store, member: Pick<Member, "id" | "kind">, decision: { memberId: string | null; createdAt: string }): string {
  return member.kind === "worker" && decision.memberId === member.id ? heldRunLine(store, member.id, [executionAt(store, member.id, decision.createdAt)?.runId]) : "";
}

/** PM 에게 처리한 흔적을 바라는 요청 글인가. 미루라는 글과 서버가 이미 다시 시작한 글은 아니다(다시 물으면 들어간 일을 한 번 더 맡긴다). */
export const asksWork = (store: Store, delivery: Pick<Delivery, "id" | "text">): boolean =>
  REQUEST_HOLD_HEAD.exec(delivery.text)?.[2] !== "보류" && !isMarked(store, "resumed", delivery.id);

/** 이 지시의 일을 대표가 마지막으로 다시 시작시킨 때(ms). 없으면 0. */
export function resumedAt(store: Store, memberId: string, deliveryId: string, requestId: string): number {
  const times = resumedTimes(store).get(requestId);
  if (!times) return 0;
  const ids = checksBook(store).assigned([deliveryId], memberId).map(a => a.item.id);
  return Math.max(0, ...[...times].filter(([id]) => !id || !ids.length || ids.includes(id)).map(([, at]) => Date.parse(at) || 0));
}

// ---- PM 의 완료 ----

/** PM 이 완료로 알린 요청에 대표가 미룬 일이 남아 있다. answered 는 이 요청에서 이미 끝난 일이 있는가, whole 은 남은 일이 모두 보류인가. */
export function heldRest(store: Store, request: OwnerRequest): { names: string[]; itemIds: string[]; whole: boolean; answered: boolean } | null {
  const holds = liveHolds(store, request.id);
  if (!holds.length) return null;
  const items = checksBook(store).items(request.id), held = heldAmong(store, items.filter(i => i.state === "open" || i.state === "not_done"), holds);
  return { names: heldNames(store, request, holds), itemIds: held.map(i => i.id), whole: requestHeld(store, request, holds), answered: items.some(i => i.state === "done" || i.state === "answered") };
}
