// 대표가 자료를 보며 쓴 글과, 그 자료로 답을 기다리는 결재.
// 자료를 보며 한 말이 모두 결재의 답은 아니다. 그래서 어느 결재가 걸려 있는지만 비서에게 알리고, 그 글만으로는 결재에 답하지 못하게 한다.
// 답이 되는 길은 둘이다: 대표가 앱에서 '결재 답으로 보내기'를 켜고 보내거나(결재 답 API), 비서가 그 결재를 달아 물은 말에 그렇다고 답하거나.
import type { Decision, Message } from "../shared/types.ts";
import { bracketed } from "./delivery-text.ts";
import { clipLine } from "./secretary-book.ts";
import type { Store } from "./store.ts";

/** 한 자료에 걸린 결재를 이만큼만 적는다. */
const DECISIONS_MAX = 3;

/** 같은 자료의 가장 새 버전 id. */
export function newestFileId(store: Store, id: string): string {
  const seen = new Set<string>();
  let at = id;
  while (!seen.has(at)) {
    seen.add(at);
    const next = (store.db.query("SELECT replaced_by AS next FROM files WHERE id = ?").get(at) as { next: string | null } | null)?.next;
    if (!next) break;
    at = next;
  }
  return at;
}

/** 이 결재가 이 자료(이전·새 버전 포함)를 근거로 하는가. */
export function decisionOnFile(store: Store, decision: Decision, fileId: string | null | undefined): boolean {
  return !!fileId && !!decision.fileId && newestFileId(store, decision.fileId) === newestFileId(store, fileId);
}

/** 비서에게 가는 글 끝에 붙는 줄. 걸린 결재가 없으면 빈 글이다. 대표만 누를 수 있는 카드(도구 승인·사용 한도)는 뺀다. */
export function viewedDecisionLine(store: Store, message: Message): string {
  if (!message.contextFileId || !store.secretaryModeOn(message.projectId)) return "";
  const open = store.listOpenDecisions(message.projectId)
    .filter(d => d.kind !== "tool_permission" && d.kind !== "usage_limit" && d.createdAt <= message.at && decisionOnFile(store, d, message.contextFileId));
  if (!open.length) return "";
  const cards = open.slice(0, DECISIONS_MAX).map(d => `${bracketed(clipLine(d.title, 80))} #${d.id}`).join(", ") + (open.length > DECISIONS_MAX ? ` 외 ${open.length - DECISIONS_MAX}건` : "");
  return `\n이 자료로 답을 기다리는 결재: ${cards}\n대표는 이 글을 결재 답으로 보내지 않았다. 이 글만으로 \`decision_answer\`를 부르지 않는다. 질문이나 다른 지시면 그 말에만 답한다. `
    + "결재를 정한 말로 보이면 `post`에 decision_id 를 달아 어떻게 답할지 한 줄로 묻고 choices 는 \"네, 답으로 처리\"·\"아니요\"로 준다. 그렇다고 하면 그 글 번호로 답한다.";
}
