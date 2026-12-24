// 0.4.0: 이 프로젝트에서 알아 둘 것. 대표가 기억하라고 한 사람·업체·숫자·자리를 한 줄씩 남긴다(표 project_notes).
// - 지킬 것은 결정 기록(rule), 대표라는 사람에 대한 것은 owner-memory.ts 다. 진행 상황과 보고에서 뽑은 것은 적지 않는다.
// - 늘 싣지 않는다. 그 프로젝트의 비서가 recall 로 찾을 때만 나오고, 앱에서는 보고 고치고 지운다.
// - 새로 적는 길은 remember 도구 하나다(remember-project.ts). 이 파일은 표와 앱의 고치기·지우기를 다룬다.
// - 비서가 바꾸면 새 줄이 앞줄을 대신하지만(근거가 된 말이 다르다), 대표가 앱에서 고치면 그 줄을 고친다: 새로 한 말이 없다.
import type { Member, ProjectNote } from "../shared/types.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { formatSystem } from "./delivery-text.ts";
import { oneLine, refuse } from "./owner-words.ts";
import { v040On } from "./project-flow.ts";
import { cutMemory, markedWith } from "./recall-cuts.ts";
import { hasSecret } from "./said-secrets.ts";
import { ApiError, type Store } from "./store.ts";

export const NOTE_LIMIT = 100, NOTE_TEXT_MAX = 120, NOTE_WORDS_MAX = 60;

export interface NoteRow { id: string; project_id: string; text: string; words: string; quote: string; source_message_id: string | null; state: "active" | "replaced" | "removed"; replaced_by: string | null; revision: number; created_at: number; updated_at: number; edited_by_owner?: number | null }
type Db = Pick<Store, "db">;
/** 이 직원이 알아 둘 것을 적고 찾는가. 비서 모드가 켜진 프로젝트의 비서뿐이다. */
export const notesOn = (store: Pick<Store, "db" | "secretaryModeOn">, member: Pick<Member, "kind" | "projectId">): boolean => member.kind === "secretary" && v040On(store.db, "projectMemory") && store.secretaryModeOn(member.projectId);
const iso = (ms: number): string => new Date(ms).toISOString();
export const noteShape = (row: NoteRow): ProjectNote => ({ id: row.id, text: row.text, quote: row.quote, ...(row.source_message_id && row.state !== "removed" ? { messageId: row.source_message_id } : {}), revision: row.revision, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), ...(row.edited_by_owner && row.state !== "removed" ? { editedByOwner: true as const } : {}), ...(row.state === "replaced" && row.replaced_by ? { replacedBy: row.replaced_by } : {}) });

/** 살아 있는 줄. 새로 적거나 바꾼 것부터. */
export const activeNotes = (store: Db, projectId: string): NoteRow[] => store.db.query<NoteRow, [string]>("SELECT * FROM project_notes WHERE project_id = ? AND state = 'active' ORDER BY updated_at DESC, rowid DESC").all(projectId);
export const noteRow = (store: Db, projectId: string, id: string): NoteRow | null => store.db.query<NoteRow, [string, string]>("SELECT * FROM project_notes WHERE id = ? AND project_id = ?").get(id, projectId);

export class NoteChanged extends Error { constructor(readonly note: ProjectNote) { super(ERROR_CODES.memory_changed.ko); } }

/** 이 줄을 대신해 지금 살아 있는 줄. 살아 있는 줄이면 그대로, 뒤에 지웠으면 null. */
export function noteNow(store: Db, row: NoteRow): NoteRow | null {
  const seen = new Set([row.id]);
  let at: NoteRow | null = row;
  while (at?.state === "replaced" && at.replaced_by && !seen.has(at.replaced_by)) { seen.add(at.replaced_by); at = noteRow(store, row.project_id, at.replaced_by); }
  return at?.state === "active" ? at : null;
}
/** 대표가 앱에서 고친다. 그 손길이 근거라 길이와 비밀 값만 본다(editOwnerMemory 와 같다). 그 사이 비서가 새 줄로 바꿨으면 새 줄을 돌려준다. */
export function editProjectNote(store: Store, projectId: string, id: string, input: { expectedRevision: number; text: string }): ProjectNote {
  return store.transaction(() => {
    const row = noteRow(store, projectId, id), now = row && noteNow(store, row), text = oneLine(input.text);
    if (!row || !now) throw refuse(404, "memory_not_found");
    if (now.id !== id || row.revision !== input.expectedRevision) throw new NoteChanged(noteShape(now));
    if (!text) throw new ApiError(400, "기억할 말을 적어 주세요", "invalid_body");
    if (Array.from(text).length > NOTE_TEXT_MAX) throw refuse(400, "note_too_long");
    if (hasSecret(text)) throw refuse(400, "memory_secret");
    if (text === row.text) return noteShape(row);
    store.db.query("UPDATE project_notes SET text = ?, edited_by_owner = 1, revision = revision + 1, updated_at = ? WHERE id = ?").run(text, Date.now(), id);
    noteChangedInApp(store, projectId);
    return noteShape(noteRow(store, projectId, id)!);
  });
}
const APP_CHANGE = "대표가 앱에서 이 프로젝트의 알아 둘 것을 고치거나 지웠습니다. 앞에서 찾은 내용은 옛것일 수 있으니, 그 일로 답할 때는 recall 로 다시 찾습니다. 대표에게 따로 말하지 않습니다.";
/** 비서의 대화에는 앞서 찾은 옛 내용이 남아 있다. 무엇이 바뀌었는지는 싣지 않고(지운 말이 다시 실린다) 다음 봉투에 한 번만 알린다. */
export function noteChangedInApp(store: Store, projectId: string): void {
  const secretary = store.getSecretary(projectId), text = formatSystem(APP_CHANGE);
  if (!secretary || !notesOn(store, secretary) || store.listPending(secretary.id).some(d => d.text === text)) return;
  store.enqueue({ projectId, memberId: secretary.id, kind: "system", text, wake: false });
}

/** 앱에서 지운다. 보고 있던 줄을 그 사이 비서가 새 줄로 바꿨으면 지우지 않고 새 줄을 알린다: 옛 줄만 지우면 새 줄이 남는데 지운 줄 안다. */
export function removeNoteInApp(store: Store, projectId: string, id: string): ProjectNote {
  return store.transaction(() => {
    const row = noteRow(store, projectId, id), now = row?.state === "replaced" ? noteNow(store, row) : null;
    if (now) throw new NoteChanged(noteShape(now));
    const removed = removeProjectNote(store, projectId, id);
    if (row?.state !== "removed") noteChangedInApp(store, projectId);
    return removed;
  });
}
/** 지운다. 새 줄로 바뀐 앞줄도 함께 비우고, 근거가 된 말도 비서에게 다시 싣지 않게 가린다. 이미 지운 것이면 그대로 돌려준다. 앱에서 지운 것이면 sourceId 가 없다. */
export function removeProjectNote(store: Store, projectId: string, id: string, sourceId?: string): ProjectNote {
  return store.transaction(() => {
    const row = noteRow(store, projectId, id);
    if (!row) throw new ApiError(404, ERROR_CODES.memory_not_found.ko, "memory_not_found");
    for (const each of [row, ...earlier(store, row)]) if (each.state !== "removed") {
      const marked = markedWith(store, each.id);
      cutMemory(store, { id: each.source_message_id, quote: each.quote }, marked);
      store.db.query("UPDATE project_notes SET text = '', words = '', quote = '', source_message_id = ?, state = 'removed', revision = revision + 1, updated_at = ? WHERE id = ?").run(sourceId ?? null, Date.now(), each.id);
      if (marked.length) store.setMessageOwnerMemory(marked, { id: each.id, change: "removed", about: "project" });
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
