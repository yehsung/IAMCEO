// 0.4.0: 옛말이 지금의 허락이 되지 않게 한다. 비서가 지난 글을 찾아 읽을 수 있게 되면(recall) 몇 주 전 한마디가 오늘의 결정이나 요청의 근거로 되살아날 수 있다.
// 찾기가 켜진 판의 비서에게만 건다. 끈 판과 총괄의 동작은 그대로다.
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Member } from "../shared/types.ts";
import { isResumeText } from "./api-outage.ts";
import { v040On } from "./project-flow.ts";
import { ApiError, type Store } from "./store.ts";

export const OWNER_FRESH_MS = 12 * 3_600_000;

/** 이어 붙은 이어가기를 거슬러 보는 끝. 한도가 며칠 이어져도 이만큼이면 처음 턴에 닿는다. */
const RESUMES_MAX = 20;
/**
 * 이번 턴에 받은 글인가. 사용 한도나 서버 멈춤으로 12시간 넘게 기다렸다 전해진 지시도 지금 받은 말이다.
 * 끊긴 턴을 잇는 턴이면 서버가 원래 글을 다시 싣지 않으므로(api-outage.ts) 바로 앞의 끊긴 턴에 실렸던 글까지 본다.
 */
function receivedNow(store: Store, memberId: string, messageId: string): boolean {
  let runs = store.listPendingExecutions().filter(run => run.memberId === memberId).map(run => ({ id: run.runId, ids: run.deliveryIds }));
  for (let i = 0; i <= RESUMES_MAX && runs.length; i++) {
    const carried = runs.flatMap(run => run.ids).flatMap(id => store.getDelivery(id) ?? []);
    if (carried.some(d => d.kind === "user_message" && d.refType === "message" && d.refId === messageId)) return true;
    // 실린 글이 없는 턴(새로 연 대화의 준비)은 건너뛴다.
    if (!carried.some(d => d.kind === "system" && isResumeText(d.text)) && !(i > 0 && !carried.length)) return false;
    runs = store.db.query<{ id: string; ids: string }, [string, string]>("SELECT run_id AS id, delivery_ids_json AS ids FROM execution_journal WHERE member_id = ? AND rowid < (SELECT rowid FROM execution_journal WHERE run_id = ?) ORDER BY rowid DESC LIMIT 1")
      .all(memberId, runs[0]!.id).map(run => ({ id: run.id, ids: JSON.parse(run.ids) as string[] }));
  }
  return false;
}
/** 근거 가운데 하나는 이번 턴에 받았거나 12시간 안에 쓴 말이어야 한다. 아니면 던진다(409 owner_words_stale). */
export function requireFreshWords(store: Store, actor: Pick<Member, "id" | "kind">, sources: readonly { id: string; at?: string | null }[]): void {
  if (actor.kind !== "secretary" || !v040On(store.db, "recall")) return;
  if (sources.some(source => !!source.at && Date.now() - Date.parse(source.at) <= OWNER_FRESH_MS || receivedNow(store, actor.id, source.id))) return;
  throw new ApiError(409, `${ERROR_CODES.owner_words_stale.ko}(post 의 choices). 좋다고 하면 그 답 글의 번호를 함께 넣으세요. 대표가 방금 같은 말을 다시 했으면 그 글의 번호를 넣으세요. 남긴 것도 넘긴 것도 없습니다`, "owner_words_stale");
}
