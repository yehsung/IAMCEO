// 0.4.0: 대표라는 사람에 대한 기억(말투와 보고받는 방식, 일하는 시간, 취향). 서버 전체에 하나이고 모든 프로젝트의 비서와 켜진 본사의 본사 AI 가 함께 쓴다.
// 프로젝트의 일은 지금처럼 그 프로젝트의 결정 기록(rule)이다. PM 과 팀장에게는 싣지 않는다.
// - 근거는 대표가 제 말로 쓴 글뿐이다. 짧은 답·버튼 글·예약으로 들어온 글은 근거가 아니고, 저장하는 인용은 늘 그 글 본문의 한 부분이다.
// - 다른 프로젝트에서 한 말이 새지 않게, 인용은 AI 에게 주지 않고 거절하는 글에도 어느 이름에 걸렸는지 적지 않는다.
// - 지우면 글과 인용을 비우고, 앞 비서 글에 붙은 표시(Message.ownerMemory)에서도 글을 뺀다.
import { z } from "zod";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import type { Member, Message, MessageOwnerMemory, OwnerMemory } from "../shared/types.ts";
import { quotePlaces, type Range } from "./checks/pieces.ts";
import { hasOwnerMemoryMarks } from "./db-v34.ts";
import { newId } from "./db.ts";
import { normalizeQuote, normalizeSpace, quoteMatches } from "./delivery-text.ts";
import { suggestionReply } from "./opener-consent.ts";
import { mayRemember, memoryOn } from "./owner-memory-read.ts";
import { nodOf } from "./owner-nods.ts";
import { noteOwnerMemoryChange, requireOwnerQuote, type RuleToolHost } from "./project-rules.ts";
import { ownerWrote } from "./review-notes.ts";
import { ownerMessageSource } from "./schedule-consent.ts";
import { redactSecrets } from "./secret-mask.ts";
import { questionBefore } from "./secretary-asked.ts";
import { turnStartAt } from "./secretary-conversation.ts";
import { ApiError, type Store } from "./store.ts";
import { cleanText } from "./text.ts";

export { REMEMBER_DESCRIPTION } from "./owner-memory-text.ts";

export const MEMORY_LIMIT = 12, MEMORY_TEXT_MAX = 50;
const QUOTE_MAX = 300;

// ---- 표 ----
interface Row { id: string; text: string; quote: string; source_message_id: string | null; edited_by_owner: number; revision: number; state: "active" | "removed"; created_at: number; updated_at: number }
const activeRows = (store: Pick<Store, "db">): Row[] => store.db.query<Row, []>("SELECT * FROM owner_memories WHERE state = 'active' ORDER BY created_at, rowid").all();
const rowOf = (store: Pick<Store, "db">, id: string): Row | null => store.db.query<Row, [string]>("SELECT * FROM owner_memories WHERE id = ?").get(id);
const shape = (row: Row): OwnerMemory => ({ id: row.id, text: row.text, quote: row.quote, revision: row.revision, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(), ...(row.edited_by_owner ? { editedByOwner: true as const } : {}) });

/** 새로 적거나 고친 것부터. */
export const listOwnerMemories = (store: Pick<Store, "db">): OwnerMemory[] => activeRows(store).sort((a, b) => b.updated_at - a.updated_at).map(shape);

export class MemoryChanged extends Error { constructor(readonly memory: OwnerMemory) { super(ERROR_CODES.memory_changed.ko); } }

const refuse = (status: number, code: ErrorCode, more = ""): ApiError => new ApiError(status, `${ERROR_CODES[code].ko}${more ? `. ${more}` : ""}`, code);
const oneLine = (raw: string): string => normalizeSpace(cleanText(raw));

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
/** 지운다. 이미 지운 것이면 그대로 돌려준다. 앱에서 지운 것이면 by 가 없다. */
export function removeOwnerMemory(store: Store, id: string, by?: { member: Member; sourceId: string }): OwnerMemory {
  return store.transaction(() => {
    const row = rowOf(store, id);
    if (!row) throw refuse(404, "memory_not_found");
    if (row.state === "removed") return shape(row);
    store.db.query("UPDATE owner_memories SET text = '', quote = '', source_message_id = ?, edited_by_owner = 0, state = 'removed', revision = revision + 1, updated_at = ? WHERE id = ?").run(by?.sourceId ?? null, Date.now(), id);
    // 표시에 남은 글도 지운다.
    const marked = !hasOwnerMemoryMarks(store.db) ? [] : store.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE owner_memory_json IS NOT NULL AND json_extract(owner_memory_json, '$.id') = ? AND json_extract(owner_memory_json, '$.change') <> 'removed'").all(id);
    if (marked.length) store.setMessageOwnerMemory(marked.map(m => m.id), { id, change: "removed" });
    noteOwnerMemoryChange(store, by?.member.id);
    return shape(rowOf(store, id)!);
  });
}

// ---- 적어도 되는 말인가 ----
function checkLength(text: string): void {
  if (Array.from(text).length > MEMORY_TEXT_MAX) throw refuse(400, "memory_too_long");
}
/** 비밀 값. 모양으로 알아보는 것(secret-mask)과, 비밀번호라고 말하고 값까지 적은 것. */
const SAID_SECRET = /(?:비밀\s*번호|비번|패스워드|암호|인증\s*번호|열쇠|토큰|password|passcode|passwd|api[\s_-]*key|secret|token|\bpin\b)[^\n]{0,20}?(?=[A-Za-z0-9!@#$%^&*_-]*\d)[A-Za-z0-9!@#$%^&*_-]{4,}/i;
/** 숫자가 없는 비밀번호: '비밀번호는 sunflower', '비번은 해바라기꽃이야', 'password: …'. 이름 뒤에 토씨나 부호가 오고 값이 이어지는 꼴이다. */
const NAMED_SECRET = /(?:비밀\s*번호|비번|패스워드|암호|열쇠|토큰|\b(?:password|passcode|passwd|api[\s_-]*key|secret|token|pin)\b)\s*(?:(?:은|는|이|가)(?=[\sA-Za-z])|[:=：]|\bis\b)\s*(?=([^\n]*))/giu;
/** 값이 아니라 어떻게 하라거나 어떻다는 말. 앞의 꾸밈말은 떼고 본다. 모르는 말은 값으로 본다(적지 않는 쪽으로 틀린다). */
const LEAD = /^(?:(?:늘|항상|언제나|매번|앞으로도?|절대로?|꼭|보통|주로|원래|평소에?|좀|너무|아주|다|모두|나는|나한테|내가|제가|네가|always|never|usually|really|too|very)\s+)+/i;
const NOT_VALUE = new RegExp([
  "^$|^[가-힣]+(?:게|대로|말고|대신|없이|마다|때)(?:\\s|$)",
  "^(?:적(?:지|어|는|게)|쓰(?:지|는|고)|써\\s|보(?:여|이)|말(?:하|해|로)|묻(?:지|는)|물어|알(?:려|리)|바(?:꾸|꿔)|가(?:려|리)|숨(?:기|겨)|저장|기억|관리|(?:다시|직접|따로|한\\s*번|안|못|더|덜)\\s|없|있|싫|좋(?:아|은|다)|귀찮|어려|어렵|헷갈|중요|필요|많(?:이|아|은)|아(?:끼|껴)|되|화면(?:에|으)|메모(?:에|하)|채팅(?:에|으)|대화(?:에|로))",
  "^(?:not|should|must|shouldn'?t|important|annoying|required|needed|hard|something|never|always)\\b",
].join("|"), "i");
/** 이 글이 비밀번호 같은 것의 값을 말하는가. */
function namesSecret(text: string): boolean {
  return [...text.normalize("NFC").matchAll(NAMED_SECRET)].some(([, rest = ""]) => !NOT_VALUE.test(rest.trim().replace(LEAD, "")));
}
const hasSecret = (text: string): boolean => redactSecrets(text) !== text || SAID_SECRET.test(text) || namesSecret(text);

/** 한 번뿐인 말. '늘'은 '오늘'의 끝이 아니어야 하고 '위주로'는 늘 그렇다는 말이 아니다. */
const ONE_OFF = /오늘|지금(?!처럼|까지처럼)|이번|잠깐|당분간|내일|\b(?:today|tonight|tomorrow|right now|for now|this time|this week|just once|just this once|for the moment|temporarily)\b/i;
const LASTING = /앞으로|(?<![가-힣])늘(?![가-힣])|항상|언제나|매번|평소|원래|(?<!위)주로|보통|마다|지금부터|오늘부터|\b(?:always|from now on|going forward|usually|normally|generally|every|never|whenever|in general)\b/i;

const PRIVATE_TOPICS = new RegExp([
  "병원|질병|지병|병가|입원|수술|진료|진단|처방|통증|우울|불면|당뇨|혈압|임신|치료|건강\\s*검진|(?<![가-힣])약(?:을|은|이|도)?\\s*(?:먹|복용|챙)",
  "월급|연봉|급여|빚|대출|계좌|카드\\s*번호|통장|재산|잔고|주식",
  "가족|아내|남편|와이프|신랑|엄마|아빠|어머니|아버지|부모|(?<![가-힣])(?:딸|아들)(?![가-힣]{2})|(?<![가-힣])아이(?:가|를|는|들|랑|하고|와|도|한테|때문)|자녀|육아|이혼|결혼|연애|여자\\s*친구|남자\\s*친구|여친|남친|애인",
  "종교|교회|성당|불교|기독교|천주교|정치|정당|투표|대선|총선",
  "집\\s*주소|사는\\s*곳|(?:전화|휴대폰|핸드폰|주민(?:\\s*등록)?|여권)\\s*번호|생년월일|생일|01\\d[-\\s.]?\\d{3,4}[-\\s.]?\\d{4}|\\d{6}-\\d{7}",
  "\\b(?:hospital|doctor|medication|medicine|surgery|pregnan\\w*|depress\\w*|therapy|salary|debt|loan|bank account|credit card|savings|family|wife|husband|son|daughter|kids?|girlfriend|boyfriend|divorce\\w*|wedding|religion|church|politic\\w*|home address|phone number|passport|birthday)\\b",
].join("|"), "i");
/** 기억하라고 시키는 말만. '기억해?', '기억하지', '기억나'는 물음이다. */
const ASKS = /(?:기억해|외워|알아|적어)\s*(?:줘|둬|놔|주(?:세요|십시오|라)|두(?:세요|십시오|라)|놓(?:으세요|아)|줄래|주시겠어)(?:요)?|잊지\s*(?:마|말)(?:세요|아\s*(?:줘|주세요)|고)?|(?<!\b(?:do|did|can|could) (?:you )?)\b(?:remember (?:that|this|it)|keep (?:that|this|it)? ?in mind|don'?t forget|note that|memorize)\b/i;
const ASK_FILLER = /이거|이건|이것|그거|그건|이\s*말|도|꼭|좀|그리고|부탁(?:해|드려요)?|please|and|to/gi;

interface Sentence extends Range { text: string }
/** 글을 문장으로 나눈다. 마침표가 숫자나 영문 사이에 있으면 끝이 아니다. */
function sentencesOf(body: string): Sentence[] {
  const out: Sentence[] = [];
  let start = 0;
  const push = (end: number) => { if (body.slice(start, end).trim()) out.push({ start, end, text: body.slice(start, end) }); start = end; };
  for (const found of body.matchAll(/(?:[!?…。！？]|\.(?![A-Za-z0-9]))+|\n+/g)) push(found.index + found[0].length);
  push(body.length);
  return out;
}
const within = (outer: Range, inner: Range): boolean => outer.start <= inner.start && inner.end <= outer.end;
const crosses = (a: Range, b: Range): boolean => a.start < b.end && b.start < a.end;
/** 대표가 붙여 넣은 남의 글이나 파일 내용으로 보이는 자리: 줄 머리의 '>' 인용과 ``` 블록(닫지 않았으면 끝까지). 표시 없이 붙여 넣은 글은 가릴 수 없다. */
const pastedIn = (body: string): Range[] => [/^[ \t]*[>＞].*$/gm, /(```|~~~)[\s\S]*?(?:\1|$)/g].flatMap(marks => [...body.matchAll(marks)].map(found => ({ start: found.index, end: found.index + found[0].length })));
function askIn(sentence: Sentence): Range | null {
  const found = ASKS.exec(sentence.text);
  // '기억해 둬?'는 물음이지만 '기억해 줄래?'는 부탁이다.
  return found && (/줄래|주시겠어/.test(found[0]) || !/^\s*\?/.test(sentence.text.slice(found.index + found[0].length))) ? { start: sentence.start + found.index, end: sentence.start + found.index + found[0].length } : null;
}

/** 사적인 말마다 그것을 기억하라는 부탁이 같은 문장이나 바로 다음 문장(부탁뿐)에 있고, 인용이 그 부탁까지 담았는가. */
function askedToRemember(sentences: readonly Sentence[], quoted: Range): boolean {
  const near = sentences.filter(s => crosses(s, quoted)), touchy = near.filter(s => PRIVATE_TOPICS.test(s.text));
  return (touchy.length ? touchy : near).every(sentence => {
    const here = askIn(sentence);
    if (here) return within(quoted, here);
    const next = sentences[sentences.indexOf(sentence) + 1], ask = next && askIn(next);
    if (!next || !ask || !within(quoted, ask)) return false;
    return !/[\p{L}\p{N}]/u.test(`${next.text.slice(0, ask.start - next.start)} ${next.text.slice(ask.end - next.start)}`.replace(ASK_FILLER, ""));
  });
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

// ---- 근거 ----
/**
 * 대표가 제 말로 쓴 글 하나와 그 안의 인용. 결정 기록의 requireOwnerQuote 를 쓰지 않는다: 그쪽은 비서 물음에 버튼이나 '응'으로 답한 글을 받아 주고, 돌려주는 글에 비서의 물음이 섞인다.
 */
function requireOwnWords(store: Store, projectId: string, rawId: string, rawQuote: string): { message: Message; quoted: Range } {
  const id = rawId.trim().replace(/^#/, ""), message = id ? store.getMessage(id) : null;
  if (!message || message.projectId !== projectId || !message.mine || message.channel === "team" || !message.body.trim()) throw new ApiError(400, `이 프로젝트에서 대표가 너에게 쓴 글이 아닙니다: ${rawId}`, "request_source_not_owner");
  const quote = normalizeQuote(rawQuote);
  const places = quote && ownerWrote(store.db, message, text => quoteMatches(text, quote)) ? quotePlaces(message.body, quote) : [], pasted = places.length ? pastedIn(message.body) : [];
  const quoted = places.find(place => !pasted.some(range => crosses(range, place)));
  if (!places.length) throw new ApiError(400, "user_quote 를 그 대표 글에서 찾지 못했습니다. 고치거나 요약하지 말고 그대로 주세요", "item_quote_missing");
  if (ownerMessageSource(store.db, message, quote).scheduled) throw refuse(409, "scheduled_quote_not_answer", "대표에 대한 기억도 마찬가지입니다. 적지 않고 넘어갑니다");
  const choices = questionBefore(store, message)?.choices ?? [];
  if (nodOf(message.body) || choices.some(choice => normalizeSpace(choice) === normalizeSpace(message.body)) || suggestionReply(store.db, message.id)) throw refuse(409, "memory_needs_words", "적지 않고 넘어갑니다. 대표에게 기억할지 묻지도 않습니다");
  if (!quoted) throw refuse(409, "memory_needs_words", "대표가 붙여 넣은 남의 글이나 파일 내용은 대표 말이 아닙니다. 적지 않고 넘어갑니다");
  return { message, quoted };
}

// ---- 도구 ----
export const RememberSchema = z.strictObject({
  action: z.enum(["add", "update", "remove", "list"]),
  memory_id: z.string().max(100).optional().describe("update·remove: 고치거나 뺄 기억(om_…). list 로 본다"),
  text: z.string().max(400).optional().describe(`add·update: 한 줄, ${MEMORY_TEXT_MAX}자까지`),
  source_message_id: z.string().max(100).optional().describe("그렇게 말한 대표 글 번호. list 밖에서는 꼭"),
  user_quote: z.string().max(2_000).optional().describe("그 글의 원문 그대로. list 밖에서는 꼭"),
});
export type RememberArgs = z.output<typeof RememberSchema>;

const need = (value: string | undefined, name: string): string => {
  if (!value?.trim()) throw new ApiError(400, `${name} 이(가) 필요합니다`, "invalid_body");
  return value;
};

export function runRemember(host: RuleToolHost, member: Member, a: RememberArgs): string {
  const { store } = host, en = store.reportLang() === "en", brief = ({ id, text }: { id: string; text: string }) => ({ id, text });
  if (!memoryOn(store)) throw refuse(409, "memory_off", "적지도 찾지도 않습니다");
  if (a.action === "list") return JSON.stringify({ memories: activeRows(store).map(brief) });
  const sourceId = need(a.source_message_id, "source_message_id(대표 글 번호)"), quote = need(a.user_quote, "user_quote(대표 원문)");
  if (a.action === "remove") return store.transaction(() => {
    const id = need(a.memory_id, "memory_id").trim().replace(/^#/, ""), row = rowOf(store, id);
    if (!row) throw refuse(404, "memory_not_found");
    // 지우는 쪽은 틀려도 퍼지는 것이 없다: '어느 걸 지울까요?'에 버튼으로 답한 것도 근거로 받는다.
    const { source } = requireOwnerQuote(host, member.projectId, quote, sourceId);
    removeOwnerMemory(store, id, { member, sourceId: source.id });
    noteTurnOwnerMemory(store, member);
    return JSON.stringify({ removed: id, say: en ? "I've forgotten that." : "그 기억은 지웠어요" });
  });
  return store.transaction(() => {
    const before = a.action === "update" ? rowOf(store, need(a.memory_id, "memory_id").trim().replace(/^#/, "")) : null;
    if (a.action === "update" && before?.state !== "active") throw refuse(404, "memory_not_found");
    const { message, quoted } = requireOwnWords(store, member.projectId, sourceId, quote);
    const said = message.body.slice(quoted.start, quoted.end), sentences = sentencesOf(message.body), whole = sentences.filter(s => crosses(s, quoted)).map(s => s.text).join(" ");
    if (ONE_OFF.test(whole) && !LASTING.test(whole)) throw refuse(409, "memory_one_off", "이번에만 그렇게 합니다");
    const text = oneLine(need(a.text, "text"));
    checkLength(text);
    if (hasSecret(text) || hasSecret(whole)) throw refuse(400, "memory_secret", "대표가 기억하라고 했어도 적지 않습니다");
    if (projectFact(store, text)) throw refuse(400, "memory_project_fact", "rule 을 씁니다");
    if ((PRIVATE_TOPICS.test(text) || PRIVATE_TOPICS.test(said)) && !askedToRemember(sentences, quoted)) throw refuse(409, "memory_private", "대표에게 기억할지 묻지도 말고 넘어갑니다");
    if (/(?:이?라고|으?로)\s*(?:불러|부르|부른|호칭)|\bcall (?:me|him|her|them)\b/i.test(text)) throw refuse(409, "memory_address", "대표에게 앱의 아잉이 화면에서 이름을 바꿀 수 있다고 알려 줍니다");
    const all = activeRows(store), same = all.find(row => normalizeSpace(row.text) === text);
    if (same) return JSON.stringify({ memory: brief(same), existing: true });
    if (!before && all.length >= MEMORY_LIMIT) throw refuse(409, "memory_full", `스스로 지우지 말고 무엇을 뺄지 대표에게 묻습니다. 지금 목록: ${JSON.stringify(all.map(brief))}`);
    const now = Date.now(), kept = Array.from(said).slice(0, QUOTE_MAX).join(""), id = before?.id ?? newId("om_");
    if (before) store.db.query("UPDATE owner_memories SET text = ?, quote = ?, source_message_id = ?, edited_by_owner = 0, revision = revision + 1, updated_at = ? WHERE id = ?").run(text, kept, message.id, now, id);
    else store.db.query("INSERT INTO owner_memories (id, text, quote, source_message_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)").run(id, text, kept, message.id, now, now);
    noteOwnerMemoryChange(store, member.id);
    noteTurnOwnerMemory(store, member);
    return JSON.stringify({ memory: { id, text }, say: en ? `I'll remember: ${text}` : `기억해 둘게요: ${text}` });
  });
}

// ---- 비서 글에 붙는 표시 ----
/** 이 턴에 이 직원이 마지막으로 적거나 고치거나 지운 기억. 앱에서 고치거나 지운 것은 근거 글이 없거나 고친 이가 대표라 걸리지 않는다. */
function turnChange(store: Pick<Store, "db">, projectId: string, since: string): MessageOwnerMemory | null {
  const row = store.db.query<Row, [string, number]>(`SELECT o.* FROM owner_memories o JOIN messages m ON m.id = o.source_message_id
    WHERE m.project_id = ? AND o.updated_at >= ? AND o.edited_by_owner = 0 ORDER BY o.updated_at DESC, o.rowid DESC LIMIT 1`).get(projectId, Date.parse(since));
  if (!row) return null;
  return row.state === "removed" ? { id: row.id, change: "removed" } : { id: row.id, change: row.revision > 1 ? "updated" : "added", text: row.text };
}

/** 새 비서 글을 남긴 바로 뒤, 같은 거래에서: 이 턴에 바뀐 기억이 있고 이 턴의 다른 글이 아직 싣지 않았으면 이 글에 표시를 붙인다. */
export function markOwnerMemory(store: Store, member: Pick<Member, "id" | "kind" | "projectId">, messageId: string, since: string | null = turnStartAt(store, member.id)): void {
  if (!since || !mayRemember(store, member) || !hasOwnerMemoryMarks(store.db)) return;
  const change = turnChange(store, member.projectId, since);
  if (!change) return;
  const carried = store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND at >= ? AND owner_memory_json IS NOT NULL AND json_extract(owner_memory_json, '$.id') = ? LIMIT 1").get(member.projectId, member.id, since, change.id);
  if (!carried) store.setMessageOwnerMemory([messageId], change);
}
/** 기억을 바꾼 바로 뒤: 이 턴에 이미 남긴 글이 있으면 가장 늦은 글에 붙인다. 한 턴에 여럿이면 마지막 것만 남는다. */
function noteTurnOwnerMemory(store: Store, member: Member): void {
  const since = turnStartAt(store, member.id), change = since ? turnChange(store, member.projectId, since) : null;
  if (!since || !change) return;
  const row = store.db.query<{ id: string }, [string, string, string]>(`SELECT id FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND kind <> '시스템' AND channel IS NULL ORDER BY at DESC, id DESC LIMIT 1`).get(member.projectId, member.id, since);
  if (row) store.setMessageOwnerMemory([row.id], change);
}
