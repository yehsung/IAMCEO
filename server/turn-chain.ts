// 한 턴이 이어 가는 앞 실행을 거슬러 올라가 그 일의 전달을 모은다.
// 요청 흐름(flows/secretary.ts)과 요청의 저장(secretary-book.ts)이 함께 쓴다. store.ts 가 secretary-book.ts 를 부르므로 여기서 Store 는 타입으로만 쓰고,
// flows/ 의 것도 가져오지 않는다. 가져오면 서버의 모듈 40개가 한 고리로 묶여, 불러오는 순서에 따라 켜지지 않는다(tests/import-order.test.ts).
import { partialAnswerOf } from "./decision-items.ts";
import { jobTurnOf } from "./mac-jobs.ts";
import type { ExecutionJournal, Store } from "./store.ts";

/** 보고 보완 글이 잇는 앞 실행(Store.hasReportMessage 와 같은 표지). */
const SUPPLEMENT_SOURCE = /^\[시스템\] 보고 보완: 실행 (\S+)의/;
/** chainDeliveryIds 가 앞 실행을 거슬러 올라가는 단계 한도(결재 답 → 그 결재를 연 실행 → … 가 끝없이 이어지지 않게). */
const TURN_CHAIN_MAX = 6;

/** 이 팀장이 at 에 돌던(또는 그 직전에 시작한) 실행. 결재를 연 실행을 찾을 때 쓴다. */
export function executionAt(store: Store, memberId: string, at: string): ExecutionJournal | null {
  const row = store.db.query("SELECT run_id FROM execution_journal WHERE member_id = ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(memberId, at) as { run_id: string } | null;
  return row ? store.getExecutionJournal(row.run_id) : null;
}

/** 이 실행들에 실린 전달과, 보고 보완·결재 답·맡긴 일의 끝으로 그 실행들이 이어 가는 앞 실행의 전달(flows/secretary.ts turnDeliveryIds 의 몸). 실행을 닫은 뒤면 부르는 쪽이 그 턴의 전달을 준다. */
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
      let run: ExecutionJournal | null = null;
      if (delivery?.kind === "system") {
        // 0.5.0: 맡긴 일이 끝나 깨운 글이면 그 일을 맡긴 실행을 잇는다.
        const source = SUPPLEMENT_SOURCE.exec(delivery.text)?.[1] ?? jobTurnOf(store, delivery.id);
        run = source ? store.getExecutionJournal(source) : null;
      } else if (delivery?.kind === "answer" && (delivery.refType === "decision" || partialAnswerOf(delivery))) {
        const decision = store.getDecision(partialAnswerOf(delivery)?.decisionId ?? delivery.refId ?? "");
        run = decision?.memberId === member.id ? executionAt(store, member.id, decision.createdAt) : null;
      }
      if (!run || run.memberId !== member.id || seen.has(run.runId)) continue;
      seen.add(run.runId);
      for (const earlier of run.deliveryIds) if (!ids.has(earlier)) { ids.add(earlier); grew = true; }
    }
    if (!grew) break;
  }
  return ids;
}
