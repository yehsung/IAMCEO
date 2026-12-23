// 첨부(attachments)를 가리키는 칸의 목록. 백업·복원의 확인, 복원의 경로 옮기기, 프로젝트 지우기, 안 보낸 첨부 정리가 이 목록 하나를 읽는다.
// 첨부를 담는 칸을 새로 만들면 여기에 더한다(tests/attachment-refs.test.ts 가 빠진 칸을 찾는다).
import type { Database } from "bun:sqlite";

/** objects: Attachment 배열. nested: 안쪽 어딘가에 Attachment 가 든 JSON. ids: 첨부 id 배열. id: 첨부 id 하나. */
type AttachmentShape = "objects" | "nested" | "ids" | "id";
export interface AttachmentColumn { table: string; column: string; shape: AttachmentShape; since?: string }

/** since: 그 판부터 생긴 칸이라 옛 DB 에 없을 수 있고, 어긋나도 백업·복원을 막지 않고 경고만 한다. */
export const ATTACHMENT_COLUMNS: readonly AttachmentColumn[] = [
  { table: "messages", column: "attachments", shape: "objects" },
  { table: "files", column: "attachments", shape: "objects" },
  { table: "decisions", column: "images", shape: "objects" },
  { table: "decisions", column: "answer_attachments", shape: "objects", since: "0.2.7" },
  { table: "decisions", column: "last_answer_attachments", shape: "objects", since: "0.2.7" },
  { table: "decisions", column: "previous_answer_json", shape: "nested", since: "0.3.1" },
  { table: "todos", column: "completion_file_ids", shape: "ids" },
  { table: "request_items", column: "attachment_id", shape: "id", since: "0.3.5" },
];

/** 이 DB 에 있는 칸만. */
export function attachmentColumns(db: Database): AttachmentColumn[] {
  return ATTACHMENT_COLUMNS.filter(({ table, column, since }) => !since || !!db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column));
}

/** 칸의 값이 가리키는 첨부들. 읽지 못하는 값이면 빈 목록. path 는 Attachment 를 통째로 담는 칸에만 있다. */
export function attachmentRefs(shape: AttachmentShape, value: unknown): { id: string; path?: string }[] {
  if (typeof value !== "string" || !value) return [];
  if (shape === "id") return [{ id: value }];
  const refs: { id: string; path?: string }[] = [];
  try {
    JSON.parse(value, (_key, item: unknown) => {
      if (shape === "ids") { if (typeof item === "string") refs.push({ id: item }); return item; }
      const entry = item as { id?: unknown; path?: unknown } | null;
      if (entry && typeof entry === "object" && typeof entry.id === "string" && (shape === "objects" || typeof entry.path === "string")) refs.push({ id: entry.id, ...(typeof entry.path === "string" ? { path: entry.path } : {}) });
      return item;
    });
  } catch { return []; }
  return refs;
}

/** 막지 않는 칸(since)에서 어긋난 첨부의 수를 경고로 남긴다. 어긋나지 않으면 아무것도 하지 않는다. */
export function warnAttachmentMismatch(area: "backup" | "restore", { table, column }: AttachmentColumn, count: number): void {
  if (count) console.warn(`[${area}] ${table}.${column}: 첨부 목록과 맞지 않는 첨부 ${count}개. 막지 않고 계속합니다`);
}
