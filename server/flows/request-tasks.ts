// 0.5.1: 대표가 시킨 일을 하나씩 앱에 싣는다(OwnerRequest.tasks, 잠금 화면의 남은 일). 장부는 server/checks/book.ts 이고 여기서는 읽기만 한다.
// - 세는 일은 itemCounts 와 같다(ChecksBook.visible). checks.items 가 watch 여도 싣는다: 보여 주기만 하고 아무것도 막지 않는다.
// - '끝'은 직원·PM 의 답이 적힌 것만이다. '하는 중'(doing)은 지금 도는 턴이 그 일의 지시를 들고 있을 때만이고, 모르면 싣지 않는다.
import type { Member, OwnerRequest, Project, RequestItemState, RequestTask } from "../../shared/types.ts";
import { checksBook, type CheckItem } from "../checks/book.ts";
import { core, hasAsk } from "../checks/pieces.ts";
import type { GlanceTasks } from "../glance.ts";
import { hasSecret } from "../said-secrets.ts";
import { clipLine, CLOSED_STAGES, secretaryBook } from "../secretary-book.ts";
import type { ExecutionJournal, Store } from "../store.ts";
import { chainDeliveryIds } from "../turn-chain.ts";
import { checkModes, looseWords, singleAsk, TASK_NAME_MAX } from "./checks.ts";

/** 한 요청에 싣는 일의 수. */
const TASKS_MAX = 40;
/** 못 한 까닭의 길이(말줄임표까지). */
const WHY_MAX = 80;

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

/** 이 요청의 일(시킨 차례). 하나뿐이면 빈 목록이다. 자르지 않는다. */
function tasksOf(store: Store, request: OwnerRequest, turns: Turns): RequestTask[] {
  const book = checksBook(store), items = book.visible(request.id), lone = loneAsks(store, request, items);
  const rows = lone.size ? book.ordered([...items, ...lone.keys()]) : items;
  if (rows.length < 2) return [];
  const closed = CLOSED_STAGES.has(request.stage), named = new Map([...lone].map(([item, name]) => [item.id, name]));
  return rows.map(item => {
    const doing = new Map(closed || item.state !== "open" ? [] : book.links(item.id).filter(l => !l.state && !l.closed && turns(l.memberId).has(l.deliveryId)).map(l => [l.memberId, l.memberName ?? ""] as const));
    return { id: item.id, n: item.n, text: clipLine((named.get(item.id) ?? book.nameOf(item)) || request.summary, TASK_NAME_MAX - 1), state: item.state as RequestItemState,
      ...(doing.size ? { doing: [...doing].map(([id, name]) => ({ id, name })) } : {}), ...(item.state === "not_done" && item.note ? { why: clipLine(item.note, WHY_MAX - 1) } : {}) };
  });
}

/**
 * 다른 글의 일이 이미 줄로 있으면, 시킨 말이 하나뿐인 글의 나누지 않은 통째 항목도 일 하나로 센다(항목 → 이름). 빼면 처음 시킨 일이나 나중에 덧붙인 일이
 * 목록에서 사라지고, 직원이 하는 중인데도 다 끝난 것처럼 보인다. 시킨 말이 여럿인데 아직 나누지 않은 글을 한 줄로 보이지는 않는다.
 * 시키는 말투가 없는 덧붙임(사정 설명)은 누가 맡았을 때만 센다. 이름은 처음 글이면 요청의 요약, 덧붙인 글이면 대표 말이다.
 */
function loneAsks(store: Store, request: OwnerRequest, items: readonly CheckItem[]): Map<CheckItem, string> {
  const out = new Map<CheckItem, string>();
  if (!items.length) return out;
  const book = checksBook(store), wholes = book.items(request.id).filter(i => i.whole && i.state !== "not_ask" && i.sourceKind === "message" && request.sourceMessageIds.includes(i.sourceId) && !items.some(one => one.id === i.id));
  const first = wholes.length ? secretaryBook(store).firstSources(request.id) : null;
  for (const item of wholes) {
    const words = book.quoteOf(item) ?? "";
    if (!items.some(i => i.sourceId !== item.sourceId) || !(hasAsk(words) || book.links(item.id).length) || !singleAsk(store, request.projectId, request.id, item)) continue;
    const said = core(words, { start: 0, end: words.length });
    out.set(item, first?.size === 1 && first.has(item.sourceId) ? request.summary : clipLine(words.slice(said.start, said.end), 40));
  }
  return out;
}

/** 이 요청의 일과, 답 없는 일이 없는데도 남은 대표 말의 수. */
function boardOf(store: Store, request: OwnerRequest, turns: Turns): { tasks: RequestTask[]; rest: number } {
  const tasks = tasksOf(store, request, turns);
  return { tasks, rest: !tasks.length || tasks.some(t => t.state === "open") ? 0 : looseWords(store, request.projectId, request.id).length };
}

/** 싣는 수를 넘으면 끝난 일부터, 그다음 못 한 일을 뺀다(차례는 그대로). 앞에서 자르면 남은 일이 있는데도 앱에는 다 끝난 것처럼 보인다. */
function fitted(tasks: RequestTask[]): RequestTask[] {
  if (tasks.length <= TASKS_MAX) return tasks;
  const open = tasks.filter(t => t.state === "open"), failed = tasks.filter(t => t.state === "not_done");
  const kept = new Set([...new Set([...open, ...failed, ...tasks])].slice(0, TASKS_MAX));
  return tasks.filter(t => kept.has(t));
}

/** 앱에 싣는 요청에 시킨 일을 하나씩 더한다. 항목 검사가 off 거나 일이 하나면 받은 그대로다. 읽다 고장 나도 요청은 그대로 준다. */
export function withTasks(store: Store, request: OwnerRequest, turns: Turns = turnReader(store)): OwnerRequest {
  if (checkModes(store, request.projectId).items === "off") return request;
  try {
    const { tasks, rest } = boardOf(store, request, turns);
    return tasks.length ? { ...request, tasks: fitted(tasks), ...(rest ? { tasksRest: rest } : {}) } : request;
  } catch (e) {
    console.warn("[checks] 시킨 일을 읽지 못했습니다:", (e as Error)?.message ?? e);
    return request;
  }
}

/**
 * 직원의 턴이 끝났다(실행을 닫은 거래 안에서 부른다): 답 없는 일을 든 채 쉬면 그 요청의 '바뀐 때'를 올려 앱이 목록을 다시 읽게 한다.
 * 그러지 않으면 앱에 지난 '하는 중'이 남아, 그 직원이 다른 물음에 답하는 동안 그 일을 하는 것처럼 보인다. 줄이 없는(하나만 시킨) 요청은 건드리지 않는다.
 */
export function noteTurnEnded(store: Store, member: Pick<Member, "id" | "kind" | "projectId">, run: Pick<ExecutionJournal, "runId" | "deliveryIds">): void {
  if (member.kind !== "worker" || checkModes(store, member.projectId).items === "off") return;
  try {
    const book = checksBook(store), requests = secretaryBook(store), idle: Turns = () => new Set();
    const ids = new Set(book.unanswered([...chainDeliveryIds(store, member.id, [run])], member.id).map(i => i.requestId).filter((id): id is string => !!id));
    for (const id of ids) {
      const request = requests.request(id);
      if (request && !CLOSED_STAGES.has(request.stage) && tasksOf(store, request, idle).length) requests.touch(id);
    }
  } catch (e) { console.warn("[checks] 쉬는 직원의 일을 적지 못했습니다:", (e as Error)?.message ?? e); }
}

/**
 * 잠금 화면에 보일 남은 일(이 프로젝트들의 열린 요청만). 일이 여럿인 요청이 하나도 없으면 없다: 앱의 아잉이 아래 줄과 같은 조건이고, 잠금 화면은 예전 그대로다.
 * left 는 앱의 tasksLeft 와 같은 규칙으로 센다: 나누지 않은 요청은 하나, 나눈 요청은 답 없는 일의 수, 답은 다 있어도 막혔거나 남은 말이 있으면 하나.
 */
export function glanceTasks(store: Store, projects: readonly Pick<Project, "id">[]): GlanceTasks | undefined {
  try {
    const on = new Set(projects.filter(p => checkModes(store, p.id).items !== "off").map(p => p.id));
    const requests = secretaryBook(store).allOpen().filter(r => on.has(r.projectId)), turns = turnReader(store);
    const book = checksBook(store), byMember = new Map<string, string>(), counted = new Map<string, string>();
    // 잠금 화면과 Apple 로 나가는 글이다. 비밀번호를 말한 일은 이름을 싣지 않는다(직원이 적어 둔 '지금 하는 일'이 보인다). 이름은 자른 글이라, 대표 말을 옮긴 것이면 원문을 본다.
    const secret = (task: RequestTask) => { const item = book.item(task.id); return hasSecret(task.text) || !!item?.whole && hasSecret(book.quoteOf(item) ?? ""); };
    let left = 0, several = false;
    for (const request of requests) {
      const { tasks, rest } = boardOf(store, request, turns), open = tasks.filter(t => t.state === "open");
      several ||= tasks.length > 0;
      left += !tasks.length ? 1 : Math.max(open.length, rest || request.stage === "blocked" ? 1 : 0);
      for (const task of open) for (const { id } of task.doing ?? []) {
        if (byMember.has(id)) continue;
        counted.set(id, task.id);
        if (!secret(task)) byMember.set(id, task.text);
      }
      // 일이 여럿인 요청에서는 답 없는 일을 하고 있는 직원만 센다: 답을 다 적고 아직 턴 안인 직원의 줄은 남은 일이 아니다.
      if (!tasks.length) for (const link of request.links) if (!counted.has(link.memberId) && turns(link.memberId).has(link.deliveryId)) counted.set(link.memberId, request.id);
    }
    return several ? { left, byMember, counted } : undefined;
  } catch (e) {
    console.warn("[checks] 남은 일을 세지 못했습니다:", (e as Error)?.message ?? e);
    return undefined;
  }
}
