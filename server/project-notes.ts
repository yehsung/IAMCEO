// 0.4.0: 이 프로젝트에서 알아 둘 것. 대표가 기억하라고 한 사람·업체·숫자·자리를 한 줄씩 남긴다(표 project_notes).
// - 지킬 것은 결정 기록(rule), 대표라는 사람에 대한 것은 owner-memory.ts 다. 진행 상황과 보고에서 뽑은 것은 적지 않는다.
// - 늘 싣지 않는다. 그 프로젝트의 비서가 recall 로 찾을 때만 나오고, 앱에서는 보고 지운다.
// - 적는 길은 remember 도구 하나다(remember-project.ts). 이 파일은 표만 다룬다.
import type { ProjectNote } from "../shared/types.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { hasOwnerMemoryMarks } from "./db-v34.ts";
import { ApiError, type Store } from "./store.ts";

export const NOTE_LIMIT = 100, NOTE_TEXT_MAX = 120, NOTE_WORDS_MAX = 60;

export interface NoteRow { id: string; project_id: string; text: string; words: string; quote: string; source_message_id: string | null; state: "active" | "replaced" | "removed"; replaced_by: string | null; revision: number; created_at: number; updated_at: number }
type Db = Pick<Store, "db">;
const iso = (ms: number): string => new Date(ms).toISOString();
export const noteShape = (row: NoteRow): ProjectNote => ({ id: row.id, text: row.text, quote: row.quote, ...(row.source_message_id && row.state !== "removed" ? { messageId: row.source_message_id } : {}), revision: row.revision, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) });

/** 살아 있는 줄. 새로 적거나 바꾼 것부터. */
export const activeNotes = (store: Db, projectId: string): NoteRow[] => store.db.query<NoteRow, [string]>("SELECT * FROM project_notes WHERE project_id = ? AND state = 'active' ORDER BY updated_at DESC, rowid DESC").all(projectId);
export const noteRow = (store: Db, projectId: string, id: string): NoteRow | null => store.db.query<NoteRow, [string, string]>("SELECT * FROM project_notes WHERE id = ? AND project_id = ?").get(id, projectId);

/** 지운다. 새 줄로 바뀐 앞줄도 함께 비운다: 같은 사실의 옛말이 남지 않게. 이미 지운 것이면 그대로 돌려준다. 앱에서 지운 것이면 sourceId 가 없다. */
export function removeProjectNote(store: Store, projectId: string, id: string, sourceId?: string): ProjectNote {
  return store.transaction(() => {
    const row = noteRow(store, projectId, id);
    if (!row) throw new ApiError(404, ERROR_CODES.memory_not_found.ko, "memory_not_found");
    for (const each of [row, ...earlier(store, row)]) if (each.state !== "removed") {
      store.db.query("UPDATE project_notes SET text = '', words = '', quote = '', source_message_id = ?, state = 'removed', revision = revision + 1, updated_at = ? WHERE id = ?").run(sourceId ?? null, Date.now(), each.id);
      clearNoteMarks(store, each.id);
    }
    return noteShape(noteRow(store, projectId, id)!);
  });
}
/** 이 줄이 대신한 앞줄들. */
function earlier(store: Db, row: NoteRow): NoteRow[] {
  const out: NoteRow[] = [], seen = new Set([row.id]);
  for (let at = [row]; at.length;) at = at.flatMap(each => store.db.query<NoteRow, [string]>("SELECT * FROM project_notes WHERE replaced_by = ?").all(each.id)).filter(each => !seen.has(each.id) && (seen.add(each.id), out.push(each)));
  return out;
}
/** 앞 비서 글에 붙은 '기억했다' 표시에서 글을 뺀다. */
function clearNoteMarks(store: Store, id: string): void {
  if (!hasOwnerMemoryMarks(store.db)) return;
  const marked = store.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE owner_memory_json IS NOT NULL AND json_extract(owner_memory_json, '$.id') = ? AND json_extract(owner_memory_json, '$.change') <> 'removed'").all(id);
  if (marked.length) store.setMessageOwnerMemory(marked.map(m => m.id), { id, change: "removed", about: "project" });
}
