// 0.4.0: 대표라는 사람에 대한 기억(말투와 보고받는 방식, 일하는 시간, 취향). 서버 전체에 하나이고 모든 프로젝트의 비서와 켜진 본사의 본사 AI 가 함께 쓴다.
// 프로젝트의 일은 지금처럼 그 프로젝트의 결정 기록(rule)이다. PM 과 팀장에게는 싣지 않는다.
// - 근거는 대표가 제 말로 쓴 글뿐이다. 짧은 답·버튼 글·예약으로 들어온 글은 근거가 아니고, 저장하는 인용은 늘 그 글 본문의 한 부분이다.
// - 다른 프로젝트에서 한 말이 새지 않게, 인용은 AI 에게 주지 않고 거절하는 글에도 어느 이름에 걸렸는지 적지 않는다.
// - 지우면 글과 인용을 비우고, 앞 비서 글에 붙은 표시(Message.ownerMemory)에서도 글을 뺀다.
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Member, MessageOwnerMemory, OwnerMemory } from "../shared/types.ts";
import { hasOwnerMemoryMarks } from "./db-v34.ts";
import { newId } from "./db.ts";
import { normalizeSpace } from "./delivery-text.ts";
import { notEnded, requireUntil, today } from "./memory-until.ts";
import { mayRemember } from "./owner-memory-read.ts";
import { LASTING, need, ONE_OFF, oneLine, PRIVATE_TOPICS, refuse, refuseNo, requireOwnWords } from "./owner-words.ts";
import { noteOwnerMemoryChange, requireOwnerQuote, type RuleToolHost } from "./project-rules.ts";
import { v040On } from "./project-flow.ts";
import { notesOn } from "./project-notes.ts";
import { cutAnswer, cutMemory, cutRequest, markedWith } from "./recall-cuts.ts";
import type { RememberArgs } from "./remember-tool.ts";
import { hasSecret } from "./said-secrets.ts";
import { turnStartAt } from "./secretary-conversation.ts";
import { ApiError, type Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

export const MEMORY_LIMIT = 12, MEMORY_TEXT_MAX = 50;
const QUOTE_MAX = 300;
/** list 가 함께 보이는 끝난 기억의 수. 앱에는 모두 보인다. */
const ENDED_MAX = 5;
/** 끝난 기억이 있을 때만 list 에 붙는 말. 없으면 비서는 목록이 빈 것을 보고 '저장돼 있지 않았다'고 잘못 사과한다(실제 Claude 시험, 2026-12-25). */
const ENDED_NOTE = "ended 는 적어 두었지만 until(그날까지)이 지나 끝난 기억이다. 지금은 따르지 않고, 지금 기억하는 것으로 말하지 않는다. 대표가 물으면 기억해 두었고 언제 끝났는지 말한다. 저장되지 않았다고 하거나 스스로 다시 적지 않는다.";

// ---- 표 ----
interface Row { id: string; text: string; quote: string; source_message_id: string | null; edited_by_owner: number; revision: number; state: "active" | "removed"; created_at: number; updated_at: number; until_date?: string | null }
/** 지금 맞는 기억. 끝나는 날이 지난 것은 비서에게 싣지 않고 한도에도 세지 않는다. */
const activeRows = (store: Pick<Store, "db">): Row[] => store.db.query<Row, []>(`SELECT * FROM owner_memories WHERE state = 'active'${notEnded(store.db)} ORDER BY created_at, rowid`).all();
/** 끝나는 날이 지난 기억. 늦게 끝난 것부터. */
const endedRows = (store: Pick<Store, "db">): Row[] => notEnded(store.db) ? store.db.query<Row, [string, number]>("SELECT * FROM owner_memories WHERE state = 'active' AND until_date < ? ORDER BY until_date DESC, updated_at DESC, rowid DESC LIMIT ?").all(today(), ENDED_MAX) : [];
const endedRow = (store: Pick<Store, "db">, text: string): Row | null => notEnded(store.db) ? store.db.query<Row, [string]>("SELECT * FROM owner_memories WHERE state = 'active' AND until_date < ? ORDER BY until_date DESC, updated_at DESC, rowid DESC").all(today()).find(row => normalizeSpace(row.text) === text) ?? null : null;
const rowOf = (store: Pick<Store, "db">, id: string): Row | null => store.db.query<Row, [string]>("SELECT * FROM owner_memories WHERE id = ?").get(id);
const shape = (row: Row): OwnerMemory => ({ id: row.id, text: row.text, quote: row.quote, revision: row.revision, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(), ...(row.edited_by_owner ? { editedByOwner: true as const } : {}), ...(row.until_date && row.state === "active" ? { until: row.until_date, ...(row.until_date < today() ? { ended: true as const } : {}) } : {}) });

/** 새로 적거나 고친 것부터. 앱에는 끝난 것도 보인다. */
export const listOwnerMemories = (store: Pick<Store, "db">): OwnerMemory[] => store.db.query<Row, []>("SELECT * FROM owner_memories WHERE state = 'active' ORDER BY updated_at DESC, rowid").all().map(shape);

export class MemoryChanged extends Error { constructor(readonly memory: OwnerMemory) { super(ERROR_CODES.memory_changed.ko); } }

// ---- 앱에서 고치고 지우기 ----
/** 대표가 앱에서 고친다. 그 손길이 근거라 길이와 비밀 값만 본다. */
export function editOwnerMemory(store: Store, id: string, input: { expectedRevision: number; text: string }): OwnerMemory {
  return store.transaction(() => {
    const row = rowOf(store, id), text = oneLine(input.text);
    if (!row || row.state !== "active") throw refuse(404, "memory_not_found");
    if (row.revision !== input.expectedRevision) throw new MemoryChanged(shape(row));
    if (!text) throw new ApiError(400, "기억할 말을 적어 주세요", "invalid_body");
    checkLength(text);
    if (hasSecret(text)) throw refuse(400, "memory_secret");
    if (text === row.text) return shape(row);
    store.db.query("UPDATE owner_memories SET text = ?, edited_by_owner = 1, revision = revision + 1, updated_at = ? WHERE id = ?").run(text, Date.now(), id);
    noteOwnerMemoryChange(store);
    return shape(rowOf(store, id)!);
  });
}
/** 지운다. 근거가 된 말도 비서에게 다시 싣지 않게 가린다(recall-cuts.ts). 이미 지운 것이면 그대로 돌려준다. 앱에서 지운 것이면 by 가 없다. */
export function removeOwnerMemory(store: Store, id: string, by?: { member: Member; /** 지워 달라고 한 글. 다른 기억과 합쳐 지울 때는 없다. */ sourceId?: string; quote?: string }): OwnerMemory {
  return store.transaction(() => {
    const row = rowOf(store, id);
    if (!row) throw refuse(404, "memory_not_found");
    if (row.state === "removed") return shape(row);
    // 자리는 인용을 비우기 전에 셈한다.
    const marked = markedWith(store, id);
    cutMemory(store, { id: row.source_message_id, quote: row.quote }, marked);
    if (by?.sourceId && by.quote) cutRequest(store, by.sourceId, by.quote);
    store.db.query("UPDATE owner_memories SET text = '', quote = '', source_message_id = ?, edited_by_owner = 0, state = 'removed', revision = revision + 1, updated_at = ? WHERE id = ?").run(by?.sourceId ?? null, Date.now(), id);
    // 표시에 남은 글도 지운다.
    if (marked.length) store.setMessageOwnerMemory(marked, { id, change: "removed" });
    noteOwnerMemoryChange(store, by?.member.id);
    return shape(rowOf(store, id)!);
  });
}

// ---- 적어도 되는 말인가 ----
function checkLength(text: string): void {
  if (Array.from(text).length > MEMORY_TEXT_MAX) throw refuse(400, "memory_too_long");
}
const GENERIC_NAMES = new Set(["비서", "총괄", "pm", "본사", "본사 ai", "본사ai", "팀장", "대표"]);
const PATH = /(?:^|[\s"'(])(?:~|\.{1,2})?\/[\w.-]+|\b[\w-]+\.(?:tsx?|jsx?|mjs|swift|py|json|css|html?|md|ya?ml|sh|go|rs|java|kt|sql|env)\b/i;
const ADDRESS = /https?:\/\/|\bwww\.|\b[\w-]+\.(?:com|net|org|io|kr|app|dev|ai)\b|[\w.+-]+@[\w-]+\.\w+/i;
/** 프로젝트의 일인가: 프로젝트와 직원의 이름, 경로, 주소, #번호. */
function projectFact(store: Pick<Store, "db">, text: string): boolean {
  if (PATH.test(text) || ADDRESS.test(text) || /#[\w가-힣]/.test(text)) return true;
  const said = text.normalize("NFC").toLowerCase();
  return store.db.query<{ name: string }, []>("SELECT name FROM projects UNION SELECT name FROM members").all().some(({ name }) => {
    const wanted = normalizeSpace(name).normalize("NFC").toLowerCase();
    if (Array.from(wanted).length < 2 || GENERIC_NAMES.has(wanted)) return false;
    for (let at = said.indexOf(wanted); at >= 0; at = said.indexOf(wanted, at + 1)) {
      // 영문 이름은 낱말로 맞을 때만(이름 'go' 가 'good' 에 걸리지 않게).
      const before = said[at - 1] ?? " ", after = said[at + wanted.length] ?? " ";
      if (!(/[a-z0-9]/.test(wanted[0]!) && /[a-z0-9]/.test(before)) && !(/[a-z0-9]/.test(wanted.at(-1)!) && /[a-z0-9]/.test(after))) return true;
    }
    return false;
  });
}

// ---- 도구(remember-tool.ts 가 부른다) ----
/** 비서가 대표 말로 적고 고치고 지우고 본다(remember 의 about owner). */
export function rememberOwner(host: RuleToolHost, member: Member, a: RememberArgs): string {
  const { store } = host, en = store.reportLang() === "en", brief = ({ id, text, until_date: until }: Pick<Row, "id" | "text" | "until_date">) => ({ id, text, ...(until ? { until } : {}) });
  if (a.action === "list") {
    const ended = endedRows(store);
    return JSON.stringify({ memories: activeRows(store).map(brief), ...(ended.length ? { ended: ended.map(brief), ended_note: ENDED_NOTE } : {}) });
  }
  const sourceId = need(a.source_message_id, "source_message_id(대표 글 번호)"), quote = need(a.user_quote, "user_quote(대표 원문)");
  if (a.action === "remove") return store.transaction(() => {
    const id = need(a.memory_id, "memory_id").trim().replace(/^#/, ""), row = rowOf(store, id);
    if (!row) throw refuse(404, "memory_not_found");
    // 지우는 쪽은 틀려도 퍼지는 것이 없다: '어느 걸 지울까요?'에 버튼으로 답한 것도 근거로 받는다.
    const { source } = requireOwnerQuote(host, member.projectId, quote, sourceId);
    refuseNo(store, source.id);
    removeOwnerMemory(store, id, { member, sourceId: source.id, quote });
    noteTurnOwnerMemory(store, member);
    return JSON.stringify({ removed: id, say: en ? "I've forgotten that." : "그 기억은 지웠어요" });
  });
  return store.transaction(() => {
    let before = a.action === "update" ? rowOf(store, need(a.memory_id, "memory_id").trim().replace(/^#/, "")) : null;
    if (a.action === "update" && before?.state !== "active") throw refuse(404, "memory_not_found");
    const basis = requireOwnWords(store, member.projectId, sourceId, quote, oneLine(a.text ?? "")), { message, said, whole } = basis;
    const text = oneLine(need(a.text, "text")), oneOff = ONE_OFF.test(whole) && !LASTING.test(whole), until = requireUntil(whole, a.until, oneOff);
    if (oneOff && !until) throw refuse(409, "memory_one_off", "이번에만 그렇게 합니다");
    checkLength(text);
    if (hasSecret(text) || hasSecret(whole)) throw refuse(400, "memory_secret", "대표가 기억하라고 했어도 적지 않습니다");
    if (projectFact(store, text)) throw refuse(400, "memory_project_fact", notesOn(store, member) ? "지킬 것이면 rule 을 씁니다. 대표가 기억하라고 한 이 프로젝트의 사실이면 about 을 project 로 줍니다. 그 밖은 적지 않습니다" : "지킬 것이면 rule 을 씁니다. 그 밖은 적지 않습니다");
    if ((PRIVATE_TOPICS.test(text) || PRIVATE_TOPICS.test(said)) && !basis.privateAsked) throw refuse(409, "memory_private", "대표에게 기억할지 묻지도 말고 넘어갑니다");
    if (/(?:이?라고|으?로)\s*(?:불러|부르|부른|호칭)|\bcall (?:me|him|her|them)\b/i.test(text)) throw refuse(409, "memory_address", "대표에게 앱의 아잉이 화면에서 이름을 바꿀 수 있다고 알려 줍니다");
    const all = activeRows(store), same = all.find(row => normalizeSpace(row.text) === text);
    // 0.5.0: 고친 글이 다른 기억과 같으면 고치려던 기억을 지운다. 둘 다 남으면 옛말과 새말이 함께 실려 어긋난다.
    let merged: string | null = null;
    if (same && before && before.id !== same.id) {
      merged = before.id;
      removeOwnerMemory(store, before.id, { member });
      before = same;
    }
    const removed = merged ? { removed: merged } : {};
    if (same && (same.until_date ?? null) === until) {
      if (merged) return JSON.stringify({ memory: brief(same), existing: true, ...removed, say: en ? `I'll remember: ${text}` : `기억해 둘게요: ${text}` });
      return JSON.stringify({ memory: brief(same), existing: true });
    }
    // 같은 사정의 끝나는 날만 바뀌었으면 그 줄을 고친다. 이미 끝난 같은 말이면 그 줄을 다시 살린다: 새 줄을 만들면 목록에 지금 것과 끝난 것이 함께 나와 어긋나고, 하나만 지워진다.
    before ??= same ?? endedRow(store, text);
    // 끝난 기억을 고쳐 다시 살리는 것도 한 줄이 느는 일이다.
    if (!all.some(row => row.id === before?.id) && all.length >= MEMORY_LIMIT) throw refuse(409, "memory_full", `스스로 지우지 않습니다. ${member.kind === "secretary"
      ? "비슷한 둘을 합친 한 문장을 지어 \"「…」로 합칠까요?\"라고 단추와 함께 묻고, 좋다고 하면 하나를 그 문장으로 고치고(update) 다른 하나를 지웁니다(remove). 합칠 것이 없으면 무엇을 뺄지 묻습니다."
      : "어느 것을 뺄지, 합치려면 어떤 문장으로 할지 대표가 직접 말하게 합니다. 앱 설정의 기억 목록에서 지워도 된다고 알려 줍니다."} 지금 목록: ${JSON.stringify(all.map(brief))}`);
    const now = Date.now(), kept = Array.from(basis.quote).slice(0, QUOTE_MAX).join(""), id = before?.id ?? newId("om_");
    if (before) store.db.query("UPDATE owner_memories SET text = ?, quote = ?, source_message_id = ?, edited_by_owner = 0, until_date = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(text, kept, message.id, until, now, id);
    else store.db.query("INSERT INTO owner_memories (id, text, quote, source_message_id, until_date, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)").run(id, text, kept, message.id, until, now, now);
    noteOwnerMemoryChange(store, member.id);
    noteTurnOwnerMemory(store, member);
    return JSON.stringify({ memory: { id, text, ...(until ? { until } : {}) }, ...removed, say: en ? `I'll remember: ${text}` : `기억해 둘게요: ${text}` });
  });
}

// ---- 비서 글에 붙는 표시 ----
/**
 * 이 턴에 이 직원이 마지막으로 적거나 고치거나 지운 기억(알아 둘 것도). 앱에서 고치거나 지운 것은 근거 글이 없거나 고친 이가 대표라 걸리지 않는다.
 * 새 줄로 바뀐 앞줄은 세지 않는다(바꾼 새 줄이 그 일이다).
 */
export function turnChange(store: Store, projectId: string, since: string): MessageOwnerMemory | null {
  const from = Date.parse(since), row = store.db.query<Row, [string, number]>(`SELECT o.* FROM owner_memories o JOIN messages m ON m.id = o.source_message_id
    WHERE m.project_id = ? AND o.updated_at >= ? AND o.edited_by_owner = 0 ORDER BY o.updated_at DESC, o.rowid DESC LIMIT 1`).get(projectId, from);
  const note = v040On(store.db, "projectMemory") ? store.db.query<Pick<Row, "id" | "text" | "state" | "updated_at"> & { again: number }, [string, number]>(`SELECT n.id, n.text, n.state, n.updated_at, EXISTS (SELECT 1 FROM project_notes p WHERE p.replaced_by = n.id) AS again FROM project_notes n
    WHERE n.project_id = ? AND n.updated_at >= ? AND n.state <> 'replaced' AND n.source_message_id IS NOT NULL AND (n.state = 'removed' OR n.edited_by_owner IS NULL) ORDER BY n.updated_at DESC, n.rowid DESC LIMIT 1`).get(projectId, from) : null;
  if (note && (!row || note.updated_at >= row.updated_at)) return note.state === "removed" ? { id: note.id, change: "removed", about: "project" } : { id: note.id, change: note.again ? "updated" : "added", text: note.text, about: "project" };
  if (!row) return null;
  return row.state === "removed" ? { id: row.id, change: "removed" } : { id: row.id, change: row.revision > 1 ? "updated" : "added", text: row.text };
}

/** 새 비서 글을 남긴 바로 뒤, 같은 거래에서: 이 턴에 바뀐 기억이 있고 이 턴의 다른 글이 아직 싣지 않았으면 이 글에 표시를 붙인다. */
export function markOwnerMemory(store: Store, member: Pick<Member, "id" | "kind" | "projectId">, messageId: string, since: string | null = turnStartAt(store, member.id)): void {
  cutAnswer(store, messageId);
  if (!since || !mayRemember(store, member) || !hasOwnerMemoryMarks(store.db)) return;
  const change = turnChange(store, member.projectId, since);
  if (!change) return;
  const carried = store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND at >= ? AND owner_memory_json IS NOT NULL AND json_extract(owner_memory_json, '$.id') = ? LIMIT 1").get(member.projectId, member.id, since, change.id);
  if (!carried) store.setMessageOwnerMemory([messageId], change);
}
/** 기억을 바꾼 바로 뒤: 이 턴에 이미 남긴 글이 있으면 가장 늦은 글에 붙인다. 한 턴에 여럿이면 마지막 것만 남는다. */
export function noteTurnOwnerMemory(store: Store, member: Member): void {
  const since = turnStartAt(store, member.id), change = since ? turnChange(store, member.projectId, since) : null;
  if (!since || !change) return;
  const row = store.db.query<{ id: string }, [string, string, string]>(`SELECT id FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND kind <> '시스템' AND channel IS NULL AND ${NOT_AI_NOTICE} ORDER BY at DESC, id DESC LIMIT 1`).get(member.projectId, member.id, since);
  if (row) store.setMessageOwnerMemory([row.id], change);
}
