// 0.4.0: remember 의 about project. 대표가 기억하라고 한 이 프로젝트의 사실을 알아 둘 것(project_notes)에 적고 바꾸고 지우고 본다. 찾는 일은 recall 이 한다.
// 부탁하지 않은 사실은 적지 않는다: 원본이 대화와 결정, 보고에 있어 recall 로 찾으면 된다.
import type { Member } from "../shared/types.ts";
import { newId } from "./db.ts";
import { normalizeSpace } from "./delivery-text.ts";
import { memoryOn } from "./owner-memory-read.ts";
import { noteTurnOwnerMemory } from "./owner-memory.ts";
import { changedWithin, need, newlyPrivate, oneLine, PRIVATE_TOPICS, refuse, refuseNo, requireOwnWords } from "./owner-words.ts";
import { activeNotes, NOTE_LIMIT, NOTE_TEXT_MAX, NOTE_WORDS_MAX, noteRow, type NoteRow, removeProjectNote } from "./project-notes.ts";
import { requireOwnerQuote, type RuleToolHost } from "./project-rules.ts";
import { cutRequest } from "./recall-cuts.ts";
import { keyedSource } from "./recall.ts";
import type { RememberArgs } from "./remember-tool.ts";
import { hasSecret } from "./said-secrets.ts";
import { ApiError, type Store } from "./store.ts";

const QUOTE_MAX = 300, LIST_MAX = 40;
const brief = ({ id, text }: Pick<NoteRow, "id" | "text">) => ({ id, text });

const digits = (text: string): string => text.replace(/\D/g, "");
/** 숫자와 영문 낱말이 대표 말에 그대로 있는가. 전화번호와 금액, 이름을 잘못 옮기는 것을 막는다. 숫자 사이의 줄표·쉼표·빈칸은 달라도 된다. */
export function copiedRight(text: string, said: string): boolean {
  const numbers = new Set([...said.matchAll(/\d(?:[\d\s.,:/()-]*\d)?/g)].flatMap(([run]) => [digits(run), ...run.split(/\s+/).map(digits), ...run.split(/\D+/)]).filter(Boolean));
  const words = new Set(said.normalize("NFC").toLowerCase().match(/[a-z][a-z0-9]*/g) ?? []);
  return [...text.matchAll(/\d(?:[\d.,:/()-]*\d)?/g)].every(([run]) => numbers.has(digits(run))) && (text.normalize("NFC").toLowerCase().match(/[a-z][a-z0-9]*/g) ?? []).every(word => words.has(word));
}

/** memory_id 로 알아 둘 것의 번호(pn_…)나 recall 이 준 열쇠를 받는다. */
function noteOf(store: Store, member: Member, raw: string | undefined): NoteRow | null {
  const given = need(raw, "memory_id").trim().replace(/^#/, ""), source = given.startsWith("k") ? keyedSource(store, member, given) : null;
  return noteRow(store, member.projectId, source?.kind === "note" ? source.id : given);
}

const MEMORY_WORD = /기억|메모|외워|잊지|(?:알고|알아)만|적어\s*(?:둬|두|놔|놓|줘|주)|\b(?:remember|memorize|forget|note|in mind)\b/i;
/** 부탁을 찾지 못했을 때 비서가 할 일. 기억하거나 바꾸라는 말 같은데 받지 못한 것이면 알겠다고만 하지 않는다: 대표는 적힌 줄 안다. */
function notAsked(said: string, text: string, update: boolean): string {
  const again = "기억하라는 말이 그 글에 있으면 그 말까지 user_quote 에 넣어 다시 합니다.";
  if (!update && !MEMORY_WORD.test(said)) return `${again} 그런 말이 없으면 적지 않고, 답에서는 "네, 알겠어요"처럼 알아들었다고만 합니다. 나중에 물으면 recall 로 찾습니다`;
  return `${again} 그래도 안 되고 대표가 기억하거나 바꾸라고 한 뜻이면, 알겠다고만 하지 말고 ${PRIVATE_TOPICS.test(text) ? "적어 두지 못했다고 그대로 말합니다" : "\"「적을 말」로 기억해 둘까요?\"라고 단추와 함께 묻습니다"}. 그런 뜻이 아니면 적지 않습니다`;
}

export function rememberProject(host: RuleToolHost, member: Member, a: RememberArgs): string {
  const { store } = host, projectId = member.projectId, en = store.reportLang() === "en";
  if (a.action === "list") {
    const all = activeNotes(store, projectId);
    return JSON.stringify({ notes: all.slice(0, LIST_MAX).map(brief), ...(all.length > LIST_MAX ? { more: `${all.length}개 가운데 새것 ${LIST_MAX}개. 나머지는 recall 로 찾는다` } : {}) });
  }
  const sourceId = need(a.source_message_id, "source_message_id(대표 글 번호)"), quote = need(a.user_quote, "user_quote(대표 원문)");
  if (a.until !== undefined) throw new ApiError(400, "until 은 대표에 대한 기억에만 있습니다. 나중에 할 일이면 schedule 로 예약합니다", "invalid_body");
  if (a.action === "remove") return store.transaction(() => {
    const row = noteOf(store, member, a.memory_id);
    if (!row) throw refuse(404, "memory_not_found");
    const { source } = requireOwnerQuote(host, projectId, quote, sourceId);
    refuseNo(store, source.id);
    removeProjectNote(store, projectId, row.id, source.id);
    cutRequest(store, source.id, quote);
    noteTurnOwnerMemory(store, member);
    return JSON.stringify({ removed: row.id, say: en ? "I've forgotten that." : "그 기억은 지웠어요" });
  });
  if (!memoryOn(store)) throw refuse(409, "memory_off", "적지 않습니다. 지우고 찾는 것은 됩니다");
  return store.transaction(() => {
    const before = a.action === "update" ? noteOf(store, member, a.memory_id) : null;
    if (a.action === "update" && before?.state !== "active") throw refuse(404, "memory_not_found");
    const text = oneLine(need(a.text, "text")), words = oneLine(a.words ?? ""), basis = requireOwnWords(store, projectId, sourceId, quote, text);
    // 대표가 기억하라고 해서 적어 둔 것은, 바꾸라는 말만 있어도 고친다. 옛말이 남으면 어긋난다. 새로 든 말은 대표 말에 있어야 하고, 사적인 것으로 바꾸는 것은 기억하라고 할 때만이다.
    const changed = !!before && basis.changed && !newlyPrivate(text, before.text);
    if (!basis.asked && !changed) throw refuse(409, "note_not_asked", notAsked(basis.message.body, text, !!before));
    if (!basis.asked && !changedWithin(text, before!.text, basis.said)) throw new ApiError(400, "text 에 적어 둔 것에도 user_quote 에도 없는 말이 있습니다. 대표가 바꾸라고 한 것만 바꾸세요", "invalid_body");
    if (Array.from(text).length > NOTE_TEXT_MAX) throw refuse(400, "note_too_long");
    if (Array.from(words).length > NOTE_WORDS_MAX) throw new ApiError(400, `words 는 ${NOTE_WORDS_MAX}자까지입니다`, "invalid_body");
    if (hasSecret(text) || hasSecret(words) || hasSecret(basis.whole)) throw refuse(400, "memory_secret", "대표가 기억하라고 했어도 적지 않습니다");
    if (basis.agreed && PRIVATE_TOPICS.test(text)) throw refuse(409, "memory_private", "대표가 스스로 기억하라고 할 때만 적습니다");
    if (!copiedRight(text, basis.agreed ? text : basis.said)) throw new ApiError(400, "text 의 숫자나 영문 이름이 user_quote 에 없습니다. 대표가 쓴 그대로 옮기세요", "invalid_body");
    const all = activeNotes(store, projectId), same = all.find(row => normalizeSpace(row.text) === text);
    if (same) {
      if (!before || before.id === same.id) return JSON.stringify({ memory: brief(same), existing: true });
      // 0.5.0: 고친 글이 다른 줄과 같으면 고치려던 줄은 그 줄로 바뀐 것이다. 둘 다 남으면 옛말과 새말이 함께 실려 어긋난다.
      store.db.query("UPDATE project_notes SET state = 'replaced', replaced_by = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(same.id, Date.now(), before.id);
      return JSON.stringify({ memory: brief(same), existing: true, removed: before.id, say: en ? `I'll remember: ${text}` : `기억해 둘게요: ${text}` });
    }
    if (!before && all.length >= NOTE_LIMIT) throw refuse(409, "note_full", "스스로 지우지 말고 무엇을 뺄지 대표에게 묻습니다. list 로 봅니다");
    const now = Date.now(), id = newId("pn_");
    store.db.query("INSERT INTO project_notes (id, project_id, text, words, quote, source_message_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)").run(id, projectId, text, words, Array.from(basis.quote).slice(0, QUOTE_MAX).join(""), basis.message.id, now, now);
    if (before) store.db.query("UPDATE project_notes SET state = 'replaced', replaced_by = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(id, now, before.id);
    noteTurnOwnerMemory(store, member);
    return JSON.stringify({ memory: { id, text }, say: en ? `I'll remember: ${text}` : `기억해 둘게요: ${text}` });
  });
}
