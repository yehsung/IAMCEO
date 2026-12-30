// 대표가 자료를 보며 쓴 글과, 그 자료로 답을 기다리는 결재.
// 자료를 보며 한 말이 모두 결재의 답은 아니다. 그래서 어느 결재가 걸려 있는지만 비서에게 알리고, 그 글만으로는 결재에 답하지 못하게 한다.
// 답이 되는 길은 둘이다: 대표가 앱에서 '결재 답으로 보내기'를 켜고 보내거나(결재 답 API), 비서가 그 결재를 달아 물은 말에 그렇다고 답하거나.
import type { Attachment, Decision, Message } from "../shared/types.ts";
import { bracketed } from "./delivery-text.ts";
import { quotedId } from "./message-quote.ts";
import { isShort } from "./opener-consent.ts";
import { nodOf, pointsTo, saysYes } from "./owner-nods.ts";
import { fileNameStays, recallable } from "./recall-cuts.ts";
import { scheduledRun } from "./schedule-consent.ts";
import { type AskedQuestion, confirmedQuestion, questionBefore } from "./secretary-asked.ts";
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

/**
 * 비서가 이 결재를 달아 단추로 물었고 이 글이 그렇다는 답이면 그 질문. 비서가 이미 어느 결재인지 물었으므로 '응 파란 걸로 해 줘'처럼 제 말로 한 답도 받는다.
 * 물은 뒤 다른 대표 글이 없어야 한다(questionBefore). 오래된 답은 부르는 쪽이 막는다(12시간).
 */
export function confirmedDecision(store: Store, message: Pick<Message, "id" | "projectId" | "at" | "body" | "mine">, decision: Decision): AskedQuestion | null {
  if (!message.mine || scheduledRun(store.db, message.id)) return null;
  const question = questionBefore(store, message);
  if (!question || store.getMessage(question.id)?.decisionId !== decision.id) return null;
  return saysYes(message.body, question.choices, [decision, ...(decision.items ?? [])].flatMap(d => d.options.map(o => o.label))) ? question : null;
}

/**
 * 비서가 대표의 이 글로 결재에 답할 때 함께 전할 첨부: 그 글에 붙인 것과, 비서가 되물은 뒤의 답이면 되묻기 전 글에 붙인 것('이 느낌으로' + 그림 → '그렇게 답할까요?' → '네').
 * 되묻기 전 글은 근거 원문에 함께 싣는 글과 같다(flows/secretary.ts answerDecision). 그림만 보낸 글이면 원문에는 없어도 첨부는 싣는다. 그 글을 잊으라고 했으면 첨부도 싣지 않는다.
 */
export function answerFiles(store: Store, source: Message, decision: Decision): Attachment[] {
  const question = confirmedDecision(store, source, decision) ?? confirmedQuestion(store, source);
  const asked = question ? store.getMessage(question.id)?.replyTo : null, before = asked ? store.getMessage(asked) : null;
  const row = before?.mine && before.projectId === source.projectId ? store.db.query<{ project_id: string; body: string; recall_cuts_json?: string | null }, [string]>("SELECT * FROM messages WHERE id = ?").get(before.id) : null;
  const files = [...(row && recallable(row) ? before!.attachments.filter(file => fileNameStays(store, row, file.name)) : []), ...source.attachments];
  return [...new Map(files.map(file => [file.id, file])).values()];
}
/** 목록 결재에서 비서가 전한 항목 답들의 첨부. 항목에는 첨부를 적는 칸이 없어 근거 글에서 다시 찾는다(답 글이 앞서 보낸 답도 다시 싣는 것과 같이 모두 싣는다). */
export function itemAnswerFiles(store: Store, decision: Decision): Attachment[] {
  const ids = new Set((decision.items ?? []).flatMap(item => item.answer?.answeredBy === "secretary" && item.answer.sourceMessageId ? [item.answer.sourceMessageId] : []));
  const files = [...ids].flatMap(id => { const source = store.getMessage(id); return source ? answerFiles(store, source, decision) : []; });
  return [...new Map(files.map(file => [file.id, file])).values()];
}

/** 이 글이 이 결재의 자료를 보며 쓴 말인가. 자료를 보며 쓴 글 바로 뒤에(비서가 답하기 전) 이어 보낸 짧은 글은 앞 글에 딸린 말로 본다. 답장이면 바로 앞 글이 아니라 가리킨 글로 본다(비서 글에 단 답장은 딸린 말이 아니다). */
export function saidOverFile(store: Store, message: Message, decision: Decision): boolean {
  if (decisionOnFile(store, decision, message.contextFileId)) return true;
  if (message.contextFileId || !(nodOf(message.body) || isShort(message.body)) || pointsTo(message.body, namesOf(decision))) return false;
  const quoted = quotedId(store.db, message.id);
  const before = store.db.query<{ mine: number; context: string | null }, string[]>(`SELECT mine, context_file_id AS context FROM messages
    WHERE project_id = ? AND channel IS NULL AND rowid < (SELECT rowid FROM messages WHERE id = ?)${quoted ? " AND id = ?" : ""} ORDER BY rowid DESC LIMIT 1`).get(message.projectId, message.id, ...(quoted ? [quoted] : []));
  return !!before?.mine && decisionOnFile(store, decision, before.context);
}
const namesOf = (decision: Decision): string[] => [decision, ...(decision.items ?? [])].flatMap(d => [d.title, ...d.options.flatMap(o => [o.k, o.label])]);

/** 비서에게 가는 글 끝에 붙는 줄. 걸린 결재가 없으면 빈 글이다. 대표만 누를 수 있는 카드(도구 승인·사용 한도)는 뺀다. */
export function viewedDecisionLine(store: Store, message: Message): string {
  if (!message.contextFileId || !store.secretaryModeOn(message.projectId)) return "";
  const open = store.listOpenDecisions(message.projectId)
    .filter(d => d.kind !== "tool_permission" && d.kind !== "usage_limit" && d.createdAt <= message.at && decisionOnFile(store, d, message.contextFileId));
  if (!open.length) return "";
  const named = (list: Decision[]) => list.slice(0, DECISIONS_MAX).map(d => `${bracketed(clipLine(d.title, 80))} #${d.id}`).join(", ") + (list.length > DECISIONS_MAX ? ` 외 ${list.length - DECISIONS_MAX}건` : "");
  const confirmed = open.filter(d => confirmedDecision(store, message, d)), others = open.filter(d => !confirmed.includes(d));
  if (confirmed.length) return `\n대표가 이 결재에 답하겠다고 확인했다: ${named(confirmed)}\n이 글 번호로 \`decision_answer\`를 부른다. 다시 묻지 않는다.`;
  // 시각이 되면 추천안으로 시작한다. 되묻는 동안에도 시각은 가므로 먼저 세운다.
  const soon = others.filter(d => d.provisional?.state === "waiting");
  return `\n이 자료로 답을 기다리는 결재: ${named(others)}\n대표는 이 글을 결재 답으로 보내지 않았다. 이 글만으로 \`decision_answer\`를 부르지 않는다. 질문이나 다른 지시면 그 말에만 답한다. `
    + "결재를 정한 말로 보이면 `post`에 decision_id 를 달아 어떻게 답할지 한 줄로 묻고 choices 는 \"네, 답으로 처리\"·\"아니요\"로 준다. 그렇다고 하면 그 글 번호로 답한다."
    + (soon.length ? `\n답이 없으면 추천안으로 곧 시작하는 결재: ${named(soon)}. 이 글이 기다리라는 말이거나 이 결재를 정한 말로 보이면, 되묻기 전에 \`decision_answer\`에 hold 만 주어 세워 둔다(답이 아니라서 이 글로 된다).` : "");
}
