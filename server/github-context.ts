// 0.4.0(S7): 대표 글에 붙는 GitHub 의 글(이슈 본문·리뷰 의견). 대표 글 본문에는 번호와 주소, 대표가 쓴 메모만 두고 남이 쓴 글은 message_context 에 적는다.
// 공개 저장소의 글은 누구나 쓸 수 있다. 본문에 섞이면 대표의 지시나 승인 근거(flows/member.ts findQuoteSource)가 된다.
import type { Database } from "bun:sqlite";
import { redactSecrets } from "./secret-mask.ts";
import { stripControls } from "./text.ts";

/** said 는 서버가 만든 대표 말('GitHub 이슈 #41을 맡아 줘.'), note 는 대표가 덧붙인 말이다. */
export interface GitHubNote { kind: "issue" | "github_thread"; said: string; note: string; items: { head: string; by: string; text: string }[] }

const ITEM_MAX = 8_000, ALL_MAX = 24_000;

/** 남이 쓴 글을 넣는 울타리. 줄마다 `>` 를 붙여 어떤 글도 서버나 대표의 글로 보이지 않게 한다. */
export function fenced(title: string, text: string): string {
  return [title, ...stripControls(redactSecrets(text)).replace(/\r/g, "").replace(/[\u2028\u2029\u0085]/g, "\n").split("\n").map(line => `> ${line}`), "[끝]"].join("\n");
}

export function saveGitHubNote(db: Database, messageId: string, projectId: string, note: GitHubNote): void {
  const items = note.items.map(item => ({ ...item, text: item.text.length > ITEM_MAX ? `${item.text.slice(0, ITEM_MAX)}…` : item.text }));
  db.query("INSERT INTO message_context (message_id, project_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?)").run(messageId, projectId, note.kind, JSON.stringify({ ...note, items }), Date.now());
}
export function gitHubNote(db: Database, messageId: string): GitHubNote | null {
  const row = db.query<{ payload_json: string }, [string]>("SELECT payload_json FROM message_context WHERE message_id = ? AND kind IN ('issue', 'github_thread')").get(messageId);
  try { const value = row && JSON.parse(row.payload_json) as GitHubNote; return value && Array.isArray(value.items) ? value : null; } catch { return null; }
}
/** 전달 글 끝에 붙는 자료. copy 는 총괄에게 보내는 알림 사본이라 개수만 적는다. */
export function gitHubText(db: Database, messageId: string, copy: boolean): string {
  const note = gitHubNote(db, messageId);
  if (!note) return "";
  if (copy) return `\n(GitHub 글 ${note.items.length}개)`;
  const text = note.items.map(item => `■ ${item.head}${item.by ? ` (${item.by})` : ""}\n${item.text}`).join("\n\n");
  return `\n${fenced(note.kind === "issue" ? "[GitHub 이슈 · 대표 말이 아님]" : "[GitHub 리뷰 의견 · 대표 말이 아님]", text.length > ALL_MAX ? `${text.slice(0, ALL_MAX)}…` : text)}`;
}
