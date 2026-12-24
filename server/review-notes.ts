// 0.4.0(S4): 대표가 코드 줄에 단 의견. 대표 글(messages) 본문에는 대표가 쓴 말과 위치만 두고, 그 자리의 코드는 message_context 에 따로 적는다.
// 까닭: 대표 글 본문의 일부는 '대표 원문'으로 친다(flows/member.ts findQuoteSource). AI 가 쓴 주석이나 파일 이름이 본문에 섞여 승인 근거가 되면 안 된다.
import type { Database } from "bun:sqlite";
import { textRef } from "../shared/server-text.ts";
import type { ReviewItem, ReviewReq } from "../shared/types.ts";
import { gitHubNote } from "./github-context.ts";
import type { Store } from "./store.ts";
import { stripControls } from "./text.ts";

/** 의견 하나와 보낼 때의 그 자리. code 는 비밀 값을 가린 그 줄과 앞뒤 3줄, hash 는 가리기 전 그 줄들의 해시, at 은 그 가운데 의견을 단 줄의 자리. */
export interface ReviewLine extends ReviewItem { code: { n: number; s: string }[]; hash: string; at: number }
export interface ReviewNote { source: string; scope: ReviewReq["scope"]; key: string; note?: string; items: ReviewLine[] }

/** 파일 이름은 한 줄로 보인다. */
const oneLine = (text: string): string => text.replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");

/** 대표 글 본문. */
export function reviewBody(store: Store, review: ReviewNote): string {
  const list = review.items.map((item, i) => `${i + 1}. ${oneLine(item.path)} ${store.renderText(textRef(item.side === "old" ? "changes.review_line_old" : "changes.review_line", { line: String(item.line) }))}: ${item.text}`);
  return [...(review.note ? [review.note, ""] : []), ...list].join("\n");
}

export function saveReview(db: Database, messageId: string, projectId: string, review: ReviewNote): void {
  db.query("INSERT INTO message_context (message_id, project_id, kind, payload_json, created_at) VALUES (?, ?, 'review', ?, ?)").run(messageId, projectId, JSON.stringify(review), Date.now());
}

function parse(json: string): ReviewNote | null {
  try { const value = JSON.parse(json) as ReviewNote; return Array.isArray(value?.items) ? value : null; } catch { return null; }
}
/** 이 글에 붙은 의견. 보통 글이면 null. */
export function reviewOf(db: Database, messageId: string): ReviewNote | null {
  const row = db.query<{ payload_json: string }, [string]>("SELECT payload_json FROM message_context WHERE message_id = ? AND kind = 'review'").get(messageId);
  return row ? parse(row.payload_json) : null;
}
/** 새 의견부터. */
export function reviewRows(db: Database, projectId: string, limit: number): { messageId: string; at: string; review: ReviewNote }[] {
  return db.query<{ message_id: string; payload_json: string; created_at: number }, [string, number]>("SELECT message_id, payload_json, created_at FROM message_context WHERE project_id = ? AND kind = 'review' ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(projectId, limit).flatMap(row => { const review = parse(row.payload_json); return review ? [{ messageId: row.message_id, at: new Date(row.created_at).toISOString(), review }] : []; });
}

/** 전달 글 끝에 붙는 코드. 줄마다 `>` 를 붙여 어떤 코드도 서버나 대표의 글로 보이지 않게 한다. */
export function reviewCode(db: Database, messageId: string): string {
  const review = reviewOf(db, messageId);
  if (!review) return "";
  const out = ["", "[서버가 붙인 코드 · 대표 말이 아님]"];
  review.items.forEach((item, i) => {
    out.push(`${i + 1}. ${oneLine(item.path)} ${item.line}번 줄${item.side === "old" ? "(고치기 전)" : ""}`);
    for (const line of item.code) out.push(`> ${line.n === item.line ? "→" : " "} ${line.n}  ${stripControls(line.s).replace(/[\u2028\u2029]/g, " ")}`);
  });
  return out.join("\n");
}
/** 다른 팀장에게 준 글을 총괄에게 알릴 때는 코드 대신 개수만. */
export function reviewCount(db: Database, messageId: string): string {
  const review = reviewOf(db, messageId);
  return review ? `\n(코드 줄에 단 의견 ${review.items.length}개)` : "";
}

/**
 * 이 대표 글에서 대표가 쓴 말인가. 의견 글이면 대표가 쓴 말(전체 의견과 줄마다 쓴 의견)만 맞추고 파일 이름·줄 번호는 뺀다. 보통 글이면 본문 그대로다.
 * matches 는 인용을 맞추는 잣대(delivery-text.ts quoteMatches).
 */
export function ownerWrote(db: Database, message: { id: string; body: string }, matches: (text: string) => boolean): boolean {
  if (!matches(message.body)) return false;
  const review = reviewOf(db, message.id), github = review ? null : gitHubNote(db, message.id);
  // 이슈·PR 의 주소에 든 저장소 이름은 대표가 쓴 말이 아니다.
  if (github) return [github.said, github.note].some(text => !!text && matches(text));
  return !review || [review.note ?? "", ...review.items.map(item => item.text)].some(text => !!text && matches(text));
}
