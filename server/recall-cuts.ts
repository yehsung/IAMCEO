// 0.4.0: 대표가 잊으라고 한 말을 비서에게 다시 싣지 않는다. 대화의 글은 지우지 않고(화면에는 남는다) 가릴 자리만 messages.recall_cuts_json 에 적는다.
// - 지난 글을 AI 에게 다시 싣는 자리는 모두 recallable 을 지난다: 찾기(recall)와 그 앞뒤 글, 이어받기, 답장한 원글(message-quote.ts). 새 자리를 만들면 이것을 부른다. 첨부 이름은 fileNameStays, 비서가 먼저 건 물음은 opener-consent.ts askStays 로 가린다.
//   대표가 되풀이한 부탁을 제안의 제목으로 쓰는 자리(opener-signals.ts repeatedAsk)는 가린 글을 아예 세지 않는다.
// - 가리는 때: 기억을 지울 때(owner-memory.ts, project-notes.ts)와 "그 얘기는 잊어 줘"(remember 의 forget).
// - 결정과 결재에 옮겨 적은 대표 원문은 ownerWordsStay 로 가린다. 다른 글이나 팀 보고, 결재의 물은 내용, 정리한 말과 요청 요약에 옮겨진 같은 말은 찾아내지 못한다.
// - 지금 지키는 결정은 지침과 rule list 에 대표 원문째 남는다. 결정은 대표가 뺄 때까지 살아 있기 때문이다.
import { letters, quotePlaces, sentencesOf } from "./checks/pieces.ts";
import { hasOwnerMemoryMarks, hasRecallCuts } from "./db-v34.ts";
import { hideSecrets } from "./said-secrets.ts";
import { matchWords, type Wanted } from "./recall-match.ts";
import { scheduledRun } from "./schedule-consent.ts";
import { confirmedQuestion } from "./secretary-asked.ts";
import type { Store } from "./store.ts";

/** 가릴 자리(UTF-16, 원문 기준). "all" 이면 제목까지 글 전체. */
export type Cuts = "all" | [start: number, end: number][];
type Db = Pick<Store, "db">;

/** 깨진 값은 글 전체를 가린다(새는 쪽보다 낫다). */
export function parseCuts(raw: string | null | undefined): Cuts | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every(r => Array.isArray(r) && r.length === 2 && r.every(Number.isInteger))) return value.length ? value as Cuts : null;
  } catch { /* 아래로 */ }
  return "all";
}
export function cutsOf(store: Db, messageId: string): Cuts | null {
  if (!hasRecallCuts(store.db)) return null;
  return parseCuts(store.db.query<{ cuts: string | null }, [string]>("SELECT recall_cuts_json AS cuts FROM messages WHERE id = ?").get(messageId)?.cuts);
}

export interface PastText { title?: string | null; body: string; recall_cuts_json?: string | null }
/** 가릴 자리를 뺀 글. 남은 말이 없으면 null. 비밀 값은 자르거나 띄어쓰기를 없애기 전인 여기서 가린다(secrets 가 거짓이면 그대로 둔다: 찾기가 꺼진 판의 이어받기). */
export function recallable(message: PastText, options: { secrets?: boolean } = {}): { title: string; body: string } | null {
  const cuts = parseCuts(message.recall_cuts_json), hide = options.secrets === false ? (text: string) => text : hideSecrets;
  if (cuts === "all") return null;
  let body = message.body;
  for (const [start, end] of [...cuts ?? []].sort((a, b) => b[0] - a[0])) body = `${body.slice(0, start)} ${body.slice(end)}`;
  if (cuts && !/[\p{L}\p{N}]/u.test(body)) return null;
  return { title: hide(message.title ?? ""), body: hide(body) };
}
/** 결정·결재·요청에 옮겨 적은 대표 원문을 다시 보여도 되는가. 그 글에서 가린 자리에 든 말이면 안 된다. 자리를 못 찾으면 안 되는 쪽이다. */
export function quoteStays(store: Db, messageId: string | null | undefined, quote: string): boolean {
  const cuts = messageId ? cutsOf(store, messageId) : null;
  if (!cuts || cuts === "all") return !cuts;
  const body = store.db.query<{ body: string }, [string]>("SELECT body FROM messages WHERE id = ?").get(messageId!)!.body, places = quotePlaces(body, quote);
  return places.length > 0 && !places.some(place => cuts.some(([start, end]) => start < place.end && place.start < end));
}

/** 옮겨 적은 원문을 만든 대로 나눈다: '앞 말 → 확인 「물음」: 응'(secretary-asked.ts confirmQuote). 줄인 끝의 '…'도 뗀다. */
const quotedParts = (quote: string): string[] => quote.split(/ → 확인 「|^확인 「|」: /).map(part => part.replace(/…$/, "").trim()).filter(part => letters(part) >= 4);
/** 이 프로젝트에서 잊으라고 한 글들과 그 안의 가린 자리. */
const forgotten = (store: Db, projectId: string): { text: string; gone: readonly (readonly [number, number])[] }[] => store.db.query<{ title: string; body: string; cuts: string }, [string]>("SELECT title, body, recall_cuts_json AS cuts FROM messages WHERE project_id = ? AND recall_cuts_json IS NOT NULL").all(projectId).map(row => {
  const cuts = parseCuts(row.cuts), text = cuts === "all" ? `${row.title}\n${row.body}` : row.body;
  return { text, gone: cuts === "all" ? [[0, text.length] as const] : cuts ?? [] };
});
/** 이 낱말들 가운데 이 프로젝트에서 잊으라고 한 말에 든 것. */
export function forgottenWords(store: Db, projectId: string, words: readonly Wanted[]): Set<Wanted> {
  if (!words.length || !hasRecallCuts(store.db)) return new Set();
  return new Set(forgotten(store, projectId).flatMap(({ text, gone }) => gone.flatMap(([start, end]) => matchWords(text.slice(start, end), words).which)));
}
/** 이 프로젝트에서 잊으라고 한 말이 이 원문에 들어 있는가. 근거 글을 모를 때만 쓴다. */
export function holdsForgotten(store: Db, projectId: string, quote: string): boolean {
  if (!hasRecallCuts(store.db)) return false;
  const parts = quotedParts(quote);
  return parts.length > 0 && forgotten(store, projectId).some(({ text, gone }) => {
    return parts.some(part => quotePlaces(text, part).some(place => gone.some(([start, end]) => start < place.end && place.start < end))
      || gone.some(([start, end]) => { const said = text.slice(start, end).trim().replace(/[.!?。]+$/, ""); return letters(said) >= 4 && quotePlaces(part, said).length > 0; }));
  });
}
/** 잊으라고 한 말이 든 첨부 이름 대신 적는 말. */
export const UNNAMED_FILE = "이름을 싣지 않는 파일";
/**
 * 글에 붙은 첨부의 이름을 다시 실어도 되는가. 이름은 말끝 없이 낱말만 잇는 일이 많아(병원_진료기록.pdf) 문장으로만 견주면 놓친다:
 * 그 글에서 가린 자리가 있으면 그 자리와 낱말로도 견준다. Mac 에서 올린 이름은 자모가 풀려 있을 수 있다.
 */
export function fileNameStays(store: Db, message: { project_id: string; body: string; recall_cuts_json?: string | null }, name: string): boolean {
  const cuts = parseCuts(message.recall_cuts_json), stem = name.normalize("NFC").replace(/\.[^.\s]{1,8}$/, "").replace(/[_.-]+/g, " ").trim();
  if (cuts === "all" || holdsForgotten(store, message.project_id, stem)) return false;
  const words = (text: string) => text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => Array.from(word).length >= 2 && /\p{L}/u.test(word));
  const named = words(stem), gone = (cuts ?? []).flatMap(([start, end]) => words(message.body.slice(start, end)));
  return !named.some(word => gone.some(other => other.includes(word) || word.includes(other)));
}
/**
 * 결정·결재에 옮겨 적은 대표 원문을 다시 보여도 되는가. 짧은 답('응')이 근거면 원문에 그 물음과 원래 말이 함께 들어 있어 셋을 다 본다.
 * 근거 글을 모르거나(대표 말로 닫은 결재) 원문의 자리를 못 찾으면 이 프로젝트에서 가린 말이 들어 있는지 본다.
 */
export function ownerWordsStay(store: Store, projectId: string, sourceId: string | null | undefined, quote: string | null): boolean {
  if (!quote || !hasRecallCuts(store.db)) return true;
  const source = sourceId ? store.getMessage(sourceId) : null;
  if (source) {
    if (!quoteStays(store, source.id, quote)) return false;
    const asked = confirmedQuestion(store, source);
    if (asked && [asked.id, asked.original?.id].some(id => id && cutsOf(store, id))) return false;
    // 예약이 넣은 글은 예약할 때 쓴 글을 잊으라고 했을 수 있어 아래도 본다.
    if ((asked || quotePlaces(source.body, quote).length) && !scheduledRun(store.db, source.id)) return true;
  }
  return !holdsForgotten(store, projectId, quote);
}

function saveCuts(store: Db, messageId: string, cuts: Cuts): void {
  store.db.query("UPDATE messages SET recall_cuts_json = ? WHERE id = ?").run(JSON.stringify(cuts), messageId);
}
/** 글 전체를 가린다. */
export function cutWhole(store: Db, messageIds: readonly string[]): void {
  if (hasRecallCuts(store.db)) for (const id of messageIds) saveCuts(store, id, "all");
}
/** 이 말이 든 문장을 가린다. 저장한 인용은 300자에서 잘려 있을 수 있어 문장 끝까지 넓힌다. 자리를 찾지 못하면 글 전체를 가린다. */
export function cutSaid(store: Store, messageId: string, quote: string): void {
  const message = hasRecallCuts(store.db) ? store.getMessage(messageId) : null, before = message && cutsOf(store, messageId);
  if (!message || before === "all") return;
  const places = quotePlaces(message.body, quote);
  if (!places.length) return cutWhole(store, [messageId]);
  const said = sentencesOf(message.body).filter(s => places.some(p => s.start < p.end && p.start < s.end));
  saveCuts(store, messageId, merged([...before ?? [], ...said.map(s => [s.start, s.end] as [number, number])]));
}
function merged(cuts: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [start, end] of cuts.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end); else out.push([start, end]);
  }
  return out;
}

/** 이 기억을 적거나 고쳤다고 표시된 비서 글(대표에 대한 기억과 알아 둘 것 모두). */
export const markedWith = (store: Pick<Store, "db">, id: string): string[] => !hasOwnerMemoryMarks(store.db) ? []
  : store.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE owner_memory_json IS NOT NULL AND json_extract(owner_memory_json, '$.id') = ? AND json_extract(owner_memory_json, '$.change') <> 'removed'").all(id).map(m => m.id);

/** 이 대표 글들에 답한 비서 글. */
export function answersTo(store: Db, messageIds: readonly string[]): string[] {
  return messageIds.flatMap(id => store.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE project_id = (SELECT project_id FROM messages WHERE id = ?1) AND reply_to = ?1 AND mine = 0").all(id).map(row => row.id));
}
/** 근거가 된 대표 글에서 그 말을 가린다. 비서의 물음에 '응'으로 답한 글이면 물은 글과, 그 물음을 부른 대표 말까지다. */
function cutSource(store: Store, messageId: string, quote: string): void {
  const message = store.getMessage(messageId), asked = message && confirmedQuestion(store, message);
  if (!message) return;
  cutSaid(store, message.id, quote);
  if (!asked) return;
  cutWhole(store, [asked.id]);
  if (asked.original) cutSaid(store, asked.original.id, Array.from(asked.original.text).slice(0, 200).join(""));
}
/**
 * 지운 기억의 근거를 가린다: 대표가 그렇게 말한 문장과 그 글에 한 비서의 답.
 * marked 는 그 기억을 적거나 고쳤다고 표시된 비서 글이다. 그 글이 답한 대표 글이 지금의 근거와 다르면 고치기 전의 근거라, 어느 말인지 알 수 없어 통째로 가린다.
 */
export function cutMemory(store: Store, source: { id: string | null; quote: string }, marked: readonly string[]): void {
  if (!hasRecallCuts(store.db)) return;
  const earlier = marked.flatMap(id => store.getMessage(id)?.replyTo ?? []).filter(id => id !== source.id);
  cutWhole(store, [...marked, ...earlier, ...answersTo(store, [...earlier, ...(source.id ? [source.id] : [])])]);
  if (source.id) cutSource(store, source.id, source.quote);
}
/** 대표가 잊으라고 한 대화 글과 바로 이은 비서의 답을 통째로 가린다. */
export function cutTalk(store: Store, messageIds: readonly string[]): void {
  const next = (id: string) => store.db.query<{ id: string; mine: number }, [string]>("SELECT n.id, n.mine FROM messages m JOIN messages n ON n.project_id = m.project_id AND n.channel IS NULL AND n.at > m.at WHERE m.id = ? AND m.mine = 1 AND m.channel IS NULL ORDER BY n.at, n.rowid LIMIT 1").all(id).filter(row => !row.mine).map(row => row.id);
  cutWhole(store, [...messageIds, ...answersTo(store, messageIds), ...messageIds.flatMap(next)]);
}
/** 잊으라고 한 대표 글: 인용한 문장과, 이미 남긴 답을 가린다. */
export function cutRequest(store: Store, messageId: string, quote: string): void {
  if (!hasRecallCuts(store.db)) return;
  cutSource(store, messageId, quote);
  cutWhole(store, answersTo(store, [messageId]));
}
/** 새 비서 글을 남긴 바로 뒤, 같은 거래에서: 가린 자리가 있는 대표 글에 한 답이면 그 답도 가린다('병원 얘기는 잊을게요'에 그 말이 다시 든다). */
export function cutAnswer(store: Store, messageId: string): void {
  const to = hasRecallCuts(store.db) ? store.getMessage(messageId)?.replyTo : undefined;
  if (to && cutsOf(store, to)) cutWhole(store, [messageId]);
}
