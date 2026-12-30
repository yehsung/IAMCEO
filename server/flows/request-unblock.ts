// 0.5.1: 막힌 일(stage blocked)에서 바로 열 카드(OwnerRequest.unblock). 이 요청을 막고 있는 열린 카드가 딱 하나로 분명할 때만 싣는다. 읽기만 하고 아무것도 정하지 않는다.
// 근거는 둘이다.
// - PM 이 막힘을 알리며 단 결재(owner_notify 의 decision_id).
// - 막힘을 보고한 팀장이나 PM 이, 이 요청의 일(지시, 팀장의 보고)만 실린 턴에서 올린 카드. 결재의 답이 막힌 일을 푸는 판정(secretary-book.ts delivered)과 같은 근거다.
import type { Decision, OwnerRequest, RequestUnblock } from "../../shared/types.ts";
import { secretaryBook } from "../secretary-book.ts";
import { serverCards, type ServerCard } from "../server-cards.ts";
import type { Store } from "../store.ts";
import { chainDeliveryIds, executionAt } from "../turn-chain.ts";

const buttonOf = (decision: Decision): RequestUnblock => ({ kind: decision.siteLogin ? "site_login" : "decision", decisionId: decision.id });

/** 이 카드를 올린 턴들에 실린 열린 요청. 로그인 카드는 같은 로그인을 부탁한 사람마다 본다. */
function askedFor(store: Store, decision: Decision): { memberId: string; requests: Set<string> }[] {
  const book = secretaryBook(store), card = serverCards(store).get(decision.id);
  const signIn = card?.kind === "site_login" || card?.kind === "github_connect" ? (card as ServerCard<"site_login" | "github_connect">).target.turns : undefined;
  const turns = Object.entries(signIn ?? {}).map(([memberId, runs]) => ({ memberId, runs: runs.flatMap(id => store.getExecutionJournal(id) ?? []) }));
  if (!turns.length && decision.memberId) turns.push({ memberId: decision.memberId, runs: [executionAt(store, decision.memberId, decision.createdAt)].filter(run => !!run) });
  return turns.filter(turn => turn.runs.length).map(({ memberId, runs }) => ({ memberId, requests: new Set(book.openRequestsOf([...chainDeliveryIds(store, memberId, runs)])) }));
}

/** 이 프로젝트의 막힌 요청마다 바로 열 카드. 분명하지 않은 요청은 넣지 않는다. */
export function requestUnblocks(store: Store, projectId: string, blocked: readonly OwnerRequest[]): Map<string, RequestUnblock> {
  const out = new Map<string, RequestUnblock>();
  if (!blocked.length) return out;
  // 사용 한도 알림은 직원 하나의 일이 아니라 계정의 일이라 어느 요청을 막는지 말해 주지 않는다.
  const open = store.listOpenDecisions(projectId).filter(d => d.kind !== "usage_limit");
  if (!open.length) return out;
  const asked = open.map(decision => ({ decision, by: askedFor(store, decision) }));
  for (const request of blocked) {
    const noted = request.resultMessageId ? store.getMessage(request.resultMessageId)?.decisionId : null;
    const named = open.find(d => d.id === noted);
    const stuck = new Set([...request.links.filter(link => link.reportedKind === "막힘").map(link => link.memberId), ...(request.pmId ? [request.pmId] : [])]);
    // 한 턴에 여러 요청의 지시가 실렸으면 어느 일의 카드인지 모른다.
    const mine = named ? [named] : asked.filter(({ by }) => by.some(({ memberId, requests }) => stuck.has(memberId) && requests.size === 1 && requests.has(request.id))).map(({ decision }) => decision);
    if (mine.length === 1) out.set(request.id, buttonOf(mine[0]!));
  }
  return out;
}

/** 앱에 싣는 요청 목록에 바로 열 카드를 더한다. 읽다 고장 나도 요청은 그대로 준다. */
export function withUnblock(store: Store, projectId: string, requests: readonly OwnerRequest[]): (request: OwnerRequest) => OwnerRequest {
  let found: Map<string, RequestUnblock>;
  try { found = requestUnblocks(store, projectId, requests.filter(r => r.stage === "blocked")); } catch (e) {
    console.warn("[requests] 막힌 일의 카드를 찾지 못했습니다:", (e as Error)?.message ?? e);
    found = new Map();
  }
  return request => found.has(request.id) ? { ...request, unblock: found.get(request.id)! } : request;
}

/**
 * 결재가 열리거나 닫혀 막힌 일의 카드가 달라졌으면 그 요청의 '바뀐 때'를 올린다(앱은 그때 목록을 다시 읽는다). 막힘을 알린 뒤에 올린 카드도 곧 단추가 된다.
 * 앞에 본 것은 서버가 켜진 동안만 기억한다. 다시 켠 뒤 처음 한 번은 달라지지 않았어도 올릴 수 있다.
 */
export class UnblockWatch {
  private readonly seen = new Map<string, string>();
  constructor(private readonly store: Store) {}
  decisionChanged(decision: Pick<Decision, "projectId">): void {
    try {
      if (!this.store.secretaryModeOn(decision.projectId)) return;
      const book = secretaryBook(this.store), blocked = book.list(decision.projectId, 0).open.filter(r => r.stage === "blocked");
      if (!blocked.length) return;
      const found = requestUnblocks(this.store, decision.projectId, blocked);
      for (const { id } of blocked) {
        const now = found.get(id)?.decisionId ?? "";
        if ((this.seen.get(id) ?? "") === now) continue;
        this.seen.set(id, now);
        book.touch(id);
      }
    } catch (e) { console.warn("[requests] 막힌 일의 카드가 바뀐 것을 적지 못했습니다:", (e as Error)?.message ?? e); }
  }
}
