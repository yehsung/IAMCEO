// 한 턴이 이어 가는 앞 실행을 거슬러 올라가 그 일의 전달을 모은다.
// 요청 흐름(flows/secretary.ts)과 요청의 저장(secretary-book.ts)이 함께 쓴다. store.ts 가 secretary-book.ts 를 부르므로 여기서 Store 는 타입으로만 쓰고,
// flows/ 의 것도 가져오지 않는다. 가져오면 서버의 모듈 40개가 한 고리로 묶여, 불러오는 순서에 따라 켜지지 않는다(tests/import-order.test.ts).
import { partialAnswerOf } from "./decision-items.ts";
import { jobTurnOf } from "./mac-jobs.ts";
import type { ExecutionJournal, Store } from "./store.ts";

/** 보고 보완 글이 잇는 앞 실행(Store.hasReportMessage 와 같은 표지). */
const SUPPLEMENT_SOURCE = /^\[시스템\] 보고 보완: 실행 (\S+)의/;
/** 보고 보완 글이면 그 글이 잇는 실행의 번호. */
export const supplementSource = (text: string): string | null => SUPPLEMENT_SOURCE.exec(text)?.[1] ?? null;
/** chainDeliveryIds 가 앞 실행을 거슬러 올라가는 단계 한도(결재 답 → 그 결재를 연 실행 → … 가 끝없이 이어지지 않게). */
const TURN_CHAIN_MAX = 6;

/** 서버가 깨우는 글의 refId 에 적는, 그 글이 잇는 앞 실행들(사이트 로그인·전용 브라우저를 기다린 턴). refType 은 비운다. */
const WAKE_TURNS = "turns:";
export function wakeTurnsRef(runIds: readonly string[]): string | null { return runIds.length ? WAKE_TURNS + runIds.join(",") : null; }
/** 이 시스템 글이 깨워 이어 가는 앞 실행들: 기다리던 로그인·브라우저가 됐거나, 맡긴 일이 끝났다. */
export function wokenTurns(store: Pick<Store, "db">, delivery: { id: string; kind: string; refType?: string | null; refId?: string | null }): string[] {
  if (delivery.kind !== "system") return [];
  if (!delivery.refType && delivery.refId?.startsWith(WAKE_TURNS)) return delivery.refId.slice(WAKE_TURNS.length).split(",");
  const turn = jobTurnOf(store, delivery.id);
  return turn ? [turn] : [];
}

/** 이 팀장이 at 에 돌던(또는 그 직전에 시작한) 실행. 결재를 연 실행을 찾을 때 쓴다. */
export function executionAt(store: Store, memberId: string, at: string): ExecutionJournal | null {
  const row = store.db.query("SELECT run_id FROM execution_journal WHERE member_id = ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(memberId, at) as { run_id: string } | null;
  return row ? store.getExecutionJournal(row.run_id) : null;
}

/** 한 사람이 같은 로그인을 부탁한 실행을 이만큼 적는다. */
const ASKED_TURNS_MAX = 20;
/** 로그인 카드의 turns 에 이 사람의 지금 실행을 더한다. 더할 것이 없으면 받은 것 그대로다. */
export function askedTurns(store: Store, memberId: string, turns: Record<string, string[]>): Record<string, string[]> {
  const run = executionAt(store, memberId, new Date().toISOString())?.runId, had = turns[memberId] ?? [];
  return run && !had.includes(run) ? { ...turns, [memberId]: [...had, run].slice(-ASKED_TURNS_MAX) } : turns;
}

/** 이 실행들에 실린 전달과, 보고 보완·결재 답·맡긴 일의 끝·기다리던 로그인으로 그 실행들이 이어 가는 앞 실행의 전달(flows/secretary.ts turnDeliveryIds 의 몸). 실행을 닫은 뒤면 부르는 쪽이 그 턴의 전달을 준다. */
export function chainDeliveryIds(store: Store, memberId: string, runs: readonly Pick<ExecutionJournal, "runId" | "deliveryIds">[]): Set<string> {
  const member = { id: memberId };
  const ids = new Set(runs.flatMap(run => run.deliveryIds));
  const seen = new Set(runs.map(run => run.runId));
  const checked = new Set<string>();
  for (let hop = 0; hop < TURN_CHAIN_MAX; hop++) {
    let grew = false;
    for (const id of [...ids]) {
      if (checked.has(id)) continue;
      checked.add(id);
      const delivery = store.getDelivery(id);
      let before: (ExecutionJournal | null)[] = [];
      if (delivery?.kind === "system") {
        // 0.5.0: 맡긴 일이 끝나거나 기다리던 로그인·브라우저가 돼 깨운 글이면 그 일을 맡기거나 부탁한 실행을 잇는다.
        const source = supplementSource(delivery.text);
        before = (source ? [source] : wokenTurns(store, delivery)).map(id => store.getExecutionJournal(id));
      } else if (delivery?.kind === "answer" && (delivery.refType === "decision" || partialAnswerOf(delivery))) {
        const decision = store.getDecision(partialAnswerOf(delivery)?.decisionId ?? delivery.refId ?? "");
        before = [decision?.memberId === member.id ? executionAt(store, member.id, decision.createdAt) : null];
      }
      for (const run of before) {
        if (!run || run.memberId !== member.id || seen.has(run.runId)) continue;
        seen.add(run.runId);
        for (const earlier of run.deliveryIds) if (!ids.has(earlier)) { ids.add(earlier); grew = true; }
      }
    }
    if (!grew) break;
  }
  return ids;
}
