// 0.3.5 목록 결재: 카드 한 장에 여러 결정(2~12개)을 담고 항목별로 답을 받는다. 저장 모양(decisions.items_json)과 순수 로직만 둔다.
// 옛 앱은 항목을 모르므로 같은 내용을 detail(번호 붙은 목록)과 options('추천대로 모두')로도 적어 둔다(legacyShape). 일부만 답하면 다시 적는다.
import type { Database } from "bun:sqlite";
import type { AnswerReq, Decision, DecisionItem, DecisionItemAnswer, DecisionItemReply, DecisionOption } from "../shared/types.ts";
import { mustRender, type TextLang } from "../shared/server-text.ts";
import { ANSWER_CHANGE_TAIL, guardLines, normalizeSpace, quotedInline } from "./delivery-text.ts";
import { stripControls } from "./text.ts";

/**
 * 되돌리기 어려운 결재의 낱말(제목·고른 안). 비서가 대표 말로 답한 이런 결재의 안은 팀장 지시 원문 칸에서 '서버 확인'으로 올리지 않는다(talk-11).
 * 넓게 잡는다(잘못 잡으면 예전처럼 '문맥 확인 필요'일 뿐이다). 목록 결재의 항목은 riskyItem 이 본다.
 */
export const RISKY_DECISION = /배포|푸시|삭제|지우|지워|지울|지움|발송|출시|결제|공개|되돌리|되돌린|되살리|\b(?:deploy|push|delete|publish|release|revert|reset)\b/i;

/** 목록 결재에서 올린 이가 되돌릴 수 없는 항목인지 적지 않았을 때 보는 낱말. 돈·해지·보내기와 '되돌릴 수 없다'는 말까지 넓게 잡는다(잘못 잡으면 대표가 한 번 더 누를 뿐이다). */
const RISKY_ITEM = new RegExp([
  "배포|푸시|삭제|지우|지워|지울|지움|비우기|비워|비울|발송|출시|공개|되돌리|되돌린|되돌릴|되살리|복구\\S*\\s*(?:없|불가|어렵)|영구|초기화|폐기",
  "결제|구매|구입|송금|이체|환불|해지|탈퇴|(?:메일|문자|알림|초대|안내)\\S*\\s*보(?:내|낼)",
  "\\b(?:deploy|push|delet|publish|releas|revert|reset|remov|eras|wip|send|buy|purchas|pay|refund|terminat|unsubscrib)(?:e|es|s|ed|d|ing|ment|ments|ting)?\\b",
  "\\bcancel(?:ing|ling)?\\s+(?:\\w+\\s+){0,3}(?:subscription|plan|account|order|contract)|\\btransfer(?:ring)?\\s+(?:\\w+\\s+)?(?:money|funds)|\\bdrop\\s+(?:\\w+\\s+)?(?:table|database)",
  "\\birreversibl|\\bpermanent|can(?:not|['’]t| not) be (?:undone|reversed)|\\bundone\\b",
].join("|"), "i");
/** 되돌릴 수 있다고 적은 말. 위 낱말보다 먼저 지운다. */
const REVERSIBLE = /되돌릴 수(?:도)? 있|되돌리기 쉽|비공개|(?<!not |cannot |['’]t )\bbe undone\b|\breversible\b/gi;
/** 항목을 되돌릴 수 없는 일로 볼까: 제목·설명과 모든 선택지의 이름·설명을 본다(추천이 아닌 것을 고를 수도 있다). */
export function riskyItem(item: Pick<NewDecisionItem, "title" | "desc" | "options">): boolean {
  return RISKY_ITEM.test([item.title, item.desc, ...item.options.flatMap(o => [o.label, o.desc])].filter(Boolean).join("\n").replace(REVERSIBLE, " "));
}

export const ITEMS_MIN = 2, ITEMS_MAX = 12, ITEM_OPTIONS_MAX = 4;
/** 옛 앱에 보이는 '추천대로 모두' 선택지의 키. */
export const ALL_REC = "all_rec";
/** 항목별로 다 답한 카드의 choice. 항목을 모르는 앱이 '답 없음'이 아니라 '항목별로 답함'으로 보이게 하는 표시일 뿐, 대표가 고른 버튼 글이 아니다. */
export const BY_ITEM = "by_item";

export interface StoredItems { lead: string; items: DecisionItem[] }
export interface NewDecisionItem { title: string; desc?: string; options: DecisionOption[]; rec: string; recReason: string; irreversible?: boolean }

export function parseItems(raw: unknown): StoredItems | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const stored = JSON.parse(raw) as StoredItems;
    return Array.isArray(stored?.items) && stored.items.length ? { lead: stored.lead ?? "", items: stored.items } : null;
  } catch { return null; }
}

export function numberItems(input: readonly NewDecisionItem[]): DecisionItem[] {
  return input.map((item, i) => ({
    id: String(i + 1), title: item.title, ...(item.desc ? { desc: item.desc } : {}), options: item.options, rec: item.rec, recReason: item.recReason,
    ...(item.irreversible ? { irreversible: true } : {}),
  }));
}

export const openItems = (items: readonly DecisionItem[]): DecisionItem[] => items.filter(item => !item.answer);
const optionOf = (item: DecisionItem, k: string | null | undefined): DecisionOption | undefined => k ? item.options.find(o => o.k === k) : undefined;
/** '추천대로 모두 고르기'가 골라도 되는 항목인가: 되돌릴 수 없거나, 추천 선택지에 메모가 꼭 필요하면 대표가 직접 골라야 한다. */
export const takesRec = (item: DecisionItem): boolean => !item.irreversible && !optionOf(item, item.rec)?.needsNote;

/** 항목의 고른 것을 한 줄로: "선택지" · 메모. 카드와 목록에 보이는 글이다. */
export function itemAnswerText(item: DecisionItem): string {
  const label = optionOf(item, item.answer?.choice)?.label, note = item.answer?.note ? normalizeSpace(item.answer.note) : null;
  return [label, note].filter(Boolean).join(" · ");
}

/** 항목을 모르는 앱에 보일 글과 선택지. 남은 항목이 모두 추천대로 정해도 되는 것일 때만 '추천대로 모두'를 둔다. */
export function legacyShape({ lead, items }: StoredItems, lang: TextLang): { detail: string; options: DecisionOption[]; rec: string | null } {
  const text = (code: string, params: Record<string, string> = {}) => mustRender({ code, params }, lang);
  const line = (value: string) => normalizeSpace(value);
  const list = items.map(item => [
    `${item.id}. **${line(item.title)}**${item.irreversible ? ` (${text("card.items_irreversible")})` : ""}`,
    ...(item.desc ? [`   ${line(item.desc)}`] : []),
    ...(item.answer ? [`   - ${text("card.items_answered", { answer: itemAnswerText(item) })}`] : [
      ...item.options.map(o => `   - ${line(o.label)}${o.desc ? `: ${line(o.desc)}` : ""}`),
      `   - ${text("card.items_rec", { label: line(optionOf(item, item.rec)?.label ?? ""), reason: line(item.recReason) })}`,
    ]),
  ].join("\n")).join("\n");
  const left = openItems(items);
  const detail = [lead.trim(), list, ...(left.length ? [text("card.items_how")] : [])].filter(Boolean).join("\n\n");
  if (!left.length) return { detail, options: [{ k: BY_ITEM, label: text("card.items_by_item") }], rec: null };
  if (!left.every(takesRec)) return { detail, options: [], rec: null };
  return { detail, options: [{ k: ALL_REC, label: text("card.items_all_rec"), desc: text("card.items_all_rec_desc", { count: String(left.length) }) }], rec: ALL_REC };
}

export type ItemProblem = "decision_items_missing" | "decision_items_alone" | "decision_item_unknown" | "decision_item_repeated" | "decision_answer_empty" | "decision_option_unknown" | "decision_note_required";
export interface ItemReply { id: string; choice: string | null; note: string | null }

/** 항목별 답을 검사하고 다듬는다. 틀리면 오류 코드. */
export function readReplies(items: readonly DecisionItem[] | undefined, req: AnswerReq): ItemReply[] | { problem: ItemProblem; item?: string } {
  if (!items) return { problem: "decision_items_missing" };
  if (req.choice || req.note || req.batch || req.fileIds?.length) return { problem: "decision_items_alone" };
  if (!req.items?.length) return { problem: "decision_answer_empty" };
  const replies: ItemReply[] = [];
  for (const reply of req.items as DecisionItemReply[]) {
    const id = reply.id.trim(), item = items.find(i => i.id === id);
    if (!item) return { problem: "decision_item_unknown", item: id };
    if (replies.some(r => r.id === id)) return { problem: "decision_item_repeated", item: id };
    const choice = reply.choice?.trim() || null, note = reply.note == null ? null : stripControls(reply.note).trim() || null;
    if (!choice && !note) return { problem: "decision_answer_empty", item: id };
    const option = optionOf(item, choice);
    if (choice && !option) return { problem: "decision_option_unknown", item: id };
    if (option?.needsNote && !note) return { problem: "decision_note_required", item: id };
    replies.push({ id, choice, note });
  }
  return replies;
}
export const sameReply = (answer: DecisionItemAnswer | undefined, reply: ItemReply): boolean => !!answer && answer.choice === reply.choice && answer.note === reply.note;

/** 비서가 대표 말로 답한 항목을 대표가 앱에서 바꿀 수 있는 마지막 때(없으면 바꿀 수 없다). 기간은 보통 결재의 '다르게 답하기'와 같다(windowMs). */
export function itemReanswerableUntil(answer: DecisionItemAnswer | undefined, windowMs: number, now = Date.now()): string | null {
  const until = answer?.answeredBy === "secretary" ? Date.parse(answer.at) + windowMs : NaN;
  return until > now ? new Date(until).toISOString() : null;
}
/** 저장할 글. 읽을 때 셈해 싣는 칸(reanswerableUntil)은 저장하지 않는다. */
export const itemsJson = (stored: StoredItems): string => JSON.stringify({ lead: stored.lead, items: stored.items.map(item => {
  if (!item.answer) return item;
  const { reanswerableUntil, ...answer } = item.answer;
  return { ...item, answer };
}) });

/** 답을 붙인 새 목록. */
export function withAnswers(items: readonly DecisionItem[], answers: ReadonlyMap<string, DecisionItemAnswer>): DecisionItem[] {
  return items.map(({ last, ...item }) => answers.has(item.id) ? { ...item, answer: answers.get(item.id)! } : { ...item, ...(last ? { last } : {}) });
}
/** 전달하지 못한 답(그때들 ats 에 보낸 것)을 거두고 직전 답으로 남긴다. */
export function withoutAnswers(items: readonly DecisionItem[], ats: ReadonlySet<string | null>): { items: DecisionItem[]; withdrawn: DecisionItem[] } {
  return { withdrawn: items.filter(item => item.answer && ats.has(item.answer.at)), items: items.map(({ answer, ...item }) => answer && ats.has(answer.at) ? { ...item, last: { choice: answer.choice, note: answer.note } } : { ...item, ...(answer ? { answer } : {}) }) };
}

// ---- 물은 이에게 가는 글 ----
function answerLine(item: DecisionItem, guard: boolean, now = false): string {
  const a = item.answer!, option = optionOf(item, a.choice), relayed = a.answeredBy === "secretary";
  const note = a.note ? guardLines(a.note, guard) : null;
  return [`${item.id}. '${quotedInline(item.title)}'`,
    ...(relayed ? [`대표 원문 "${guardLines(a.quote ?? "", true)}"${a.sourceMessageId ? ` #${a.sourceMessageId}` : ""}`] : []), "→",
    ...(option ? [`"${quotedInline(option.label)}"${option.desc ? `(${quotedInline(option.desc)})` : ""}`] : []),
    ...(note ? [`${relayed ? "비서 메모" : option ? "메모" : "메모만"} "${note}"`] : []),
    ...(now && a.was ? [`(앞서 비서가 전한 답은 취소: "${quotedInline(itemAnswerText({ ...item, answer: { ...a.was, at: a.at } }))}")`] : []),
  ].join(" ");
}
/** 이번 답에 비서가 전한 답을 대표가 바꾼 항목이 있으면 붙이는 줄(물은 이에게만). */
export const itemsChangeTail = (d: Decision, at: string | null): string[] => (d.items ?? []).some(i => i.answer?.was && i.answer.at === at) ? [ANSWER_CHANGE_TAIL] : [];

/**
 * 목록 결재의 답 글. 이번에 온 답, 앞서 보낸 답, 아직 답하지 않은 항목을 가른다. 답하지 않은 항목을 물은 이가 추측으로 채우지 않게 그렇게 적는다.
 * 카드 전체에 글로만 답한 옛 앱의 답(note)도 같은 모양이다.
 */
export function formatItemsAnswer(d: Decision, at: string | null, secretary = false): string {
  const items = d.items ?? [], now = items.filter(i => i.answer && i.answer.at === at), before = items.filter(i => i.answer && i.answer.at !== at), left = openItems(items);
  const relayed = now.length > 0 && now.every(i => i.answer!.answeredBy === "secretary"), guard = secretary || relayed;
  const lines = [`[대표 답(${relayed ? "비서 전달" : "원문"}) '${quotedInline(d.title)}'] 항목별 답 ${now.length}개${left.length ? `, 답하지 않은 항목 ${left.length}개` : ""} #${d.id}`, ...now.map(i => answerLine(i, guard, true))];
  if (d.note) lines.push(`카드 전체에 쓴 글: "${guardLines(d.note, guard)}"`);
  if (before.length) lines.push("앞서 보낸 답:", ...before.map(i => answerLine(i, guard)));
  if (left.length) {
    lines.push(`${d.status === "open" ? "아직 답하지 않은 항목(답은 이 카드에서 따로 온다. 추측으로 정하지 않는다)" : d.note ? "따로 고르지 않은 항목(위 글에 없는 것은 추측으로 정하지 말고 다시 묻는다)" : "답하지 않은 항목(추측으로 정하지 않는다)"}:`,
      ...left.map(i => `${i.id}. '${quotedInline(i.title)}'`));
  }
  const files = d.answerAttachments ?? [];
  if (files.length) lines.push(`대표가 올린 첨부: ${files.map(f => f.id).join(", ")}`);
  return lines.join("\n");
}

/**
 * 일부만 답한 글의 전달은 결재 카드(refType decision)에 묶지 않는다: 묶으면 그 전달의 결과가 열려 있는 카드의 상태를 바꾼다. 어느 카드의 언제 보낸 답인지는
 * refId 에만 `<결재 id>/<보낸 때>` 로 적는다(refType 이 없으면 전달 쪽은 원문 없는 글로 다룬다).
 */
export const partialRef = (decisionId: string, at: string): string => `${decisionId}/${at}`;
export function partialAnswerOf(delivery: { kind: string; refType: string | null; refId: string | null }): { decisionId: string; at: string } | null {
  if (delivery.kind !== "answer" || delivery.refType || !delivery.refId) return null;
  const cut = delivery.refId.indexOf("/");
  return cut > 0 ? { decisionId: delivery.refId.slice(0, cut), at: delivery.refId.slice(cut + 1) } : null;
}

// ---- 말이 짚은 항목(비서가 옮긴 답의 근거) ----
/** 숫자 뒤에 오면 항목 번호가 아닌 말('3시에'·'2개'·'10%'). */
const UNIT = /^\s?(?:시간|시|분|초|일|월|년|주|개월|개|가지|건|장|명|원|만\s*원|천|억|배|차|층|대|회|쪽|줄|칸|살|글자|퍼센트|프로|%|px|pt|am|pm|hours?|min(?:ute)?s?|days?|weeks?|months?|times|items?|[kmg]b)(?=$|[^가-힣A-Za-z]|에|은|는|이|가|을|를|도|만|로|까|부|쯤|간|뒤|후|전|내|안|씩|더|마|의|반|정도|예)/i;
const NUMBERS = /(?<![\w:]|\d[.,])#?\d{1,2}(?!\d)(?:\s*번(?:째)?)?(?:(?:이랑|랑|하고|과|와|부터)?\s*(?:[,·/&~–-]|and\b|or\b)?\s*#?\d{1,2}(?!\d)(?:\s*번(?:째)?)?)*/gi;
const LEFT_OUT = /^\s*(?:항목)?(?:은|는|만|을|를)?\s*(?:빼|뺀|제외|말고)/;

/**
 * 말에 든 항목 번호. 'N번'과 늘어놓은 번호('1, 3 추천대로'·'1~3번'), 홀로 쓴 번호('2. 보류'·'2는')만 본다. 단위가 붙은 숫자('3시'·'2개')는 번호가 아니다.
 * '3번 빼고 다'의 3 은 excluded 다.
 */
export function itemNumbers(words: string, count: number): { named: Set<string>; excluded: Set<string> } {
  const named = new Set<string>(), excluded = new Set<string>();
  for (const match of words.matchAll(NUMBERS)) {
    const before = words.slice(0, match.index), after = words.slice(match.index + match[0].length);
    const tokens = [...match[0].matchAll(/(#?)(\d+)(\s*번(?:째)?)?([^\d#]*)/g)].map(t => ({ n: Number(t[2]), sure: !!t[1] || !!t[3], range: /[~–-]|부터/.test(t[4]!), slash: t[4]!.includes("/") }));
    // '1번 3시에'의 3, '2, 3일 뒤'의 2·3 은 번호가 아니다.
    if (UNIT.test(after)) while (tokens.length && !tokens.at(-1)!.sure) tokens.pop();
    if (!tokens.length) continue;
    const small = tokens.every(t => t.n >= 1 && t.n <= count);
    const except = /\b(?:except|but not|other than|without)\s*(?:for\s*)?(?:items?|no\.?)?\s*$/i.test(before);
    const alone = except || /(?:항목|\bitem|\bno\.?|\bnumber)\s*$/i.test(before) || /^(?:[.):](?=\s|$)|(?:은|는|을|를|도|만)(?=\s|$))/.test(after) || words.trim() === match[0].trim();
    if (!tokens.some(t => t.sure) && !(small && !tokens.some(t => t.slash) && (tokens.length > 1 || alone))) continue;
    const out = LEFT_OUT.test(after) || except ? excluded : named;
    tokens.forEach((t, i) => {
      const next = tokens[i + 1], first = tokens.length === 1 && /^\s*까지/.test(after) ? 1 : t.n, last = t.range && next ? next.n : t.n;
      for (let n = first; n <= Math.min(last, ITEMS_MAX); n++) out.add(String(n));
      out.add(String(t.n));
    });
  }
  return { named, excluded };
}

/** 어느 항목 이야기인지 알려 주지 못하는 제목의 낱말. */
const COMMON_WORD = /^(?:추천.*|오늘|내일|어제|지금|이번|다음|나중|먼저|진행|결정|선택|확인|여부|방식|방법|정리|변경|항목|결재|할지|the|and|for|with|this|that|today|tomorrow|now|next|how|what|which|when)$/i;
/** 말에 이 항목의 제목 낱말이 있는가. 다른 항목 제목에도 있는 낱말과 '…빼고'의 낱말은 세지 않는다. */
function titleIn(items: readonly DecisionItem[], item: DecisionItem, words: string): boolean {
  const said = words.toLowerCase(), others = items.filter(i => i.id !== item.id).map(i => i.title.toLowerCase());
  return item.title.toLowerCase().split(/[\s,·/()'"「」?!.]+/).some(word => {
    if (Array.from(word).length < 2 || COMMON_WORD.test(word) || others.some(title => title.includes(word))) return false;
    for (let at = said.indexOf(word); at >= 0; at = said.indexOf(word, at + 1)) {
      if (!/^\S*(?:\s+[^\s,.]+){0,2}?\s*(?:빼고|제외|말고)/.test(said.slice(at + word.length))) return true;
    }
    return false;
  });
}
/** 말이 짚은 항목들. 번호가 있으면 그 번호만 따른다(제목 낱말로 뒤집지 않는다). */
export function namedItems(items: readonly DecisionItem[], words: string): { ids: Set<string>; numbered: boolean; excluded: Set<string> } {
  const { named, excluded } = itemNumbers(words, items.length);
  return { ids: named.size ? named : new Set(items.filter(i => !excluded.has(i.id) && titleIn(items, i, words)).map(i => i.id)), numbered: named.size > 0, excluded };
}
/** 답이 아니라 미루는 말뿐인가('보류'·'나중에 정할게'). 그런 항목은 답으로 닫지 않고 카드에 남긴다. */
export const isHold = (note: string): boolean => /^(?:(?:이건|일단|우선|잠시|조금)\s*)*(?:보류|나중에|다음에|홀드|hold|on hold|later|not now)(?:\s*(?:해\S*|할\S*|하\S*|로|요|다시|정할\S*|볼\S*|봐\S*|결정\S*|줘\S*|주세요|둬\S*|두\S*|for now|it))*[\s.!~]*$/i.test(normalizeSpace(note));

// ---- 대표가 쓴 말로 읽기 ----
/** 항목 메모의 근거 id: `<결재 id>/<항목 번호>`. 자동 검사가 결재 메모(decision_note)의 원문 id 로 쓴다. */
export const itemNoteId = (decisionId: string, itemId: string): string => `${decisionId}/${itemId}`;
export const decisionIdOf = (sourceId: string): string => sourceId.split("/", 1)[0]!;

export interface OwnerNote { id: string; projectId: string; body: string | null; at: string | null; fileId: string | null }
/** 대표가 결재에 쓴 메모 하나(카드 메모 또는 항목 메모). */
export function ownerNote(db: Database, sourceId: string): OwnerNote | null {
  const [id, itemId] = sourceId.split("/", 2);
  const row = db.query(`SELECT * FROM decisions WHERE id = ?`).get(id!) as { project_id: string; note: string | null; answered_at: string | null; file_id: string | null; items_json?: string | null } | null;
  if (!row) return null;
  const answer = itemId === undefined ? { note: row.note, at: row.answered_at } : parseItems(row.items_json)?.items.find(i => i.id === itemId)?.answer;
  return { id: sourceId, projectId: row.project_id, body: answer?.note ?? null, at: answer?.at ?? null, fileId: row.file_id };
}
export interface OwnerItemAnswer { id: string; decisionId: string; title: string; label: string | null; note: string | null; at: string }
/** 대표가 앱에서 직접 답한 항목들(비서가 옮긴 것은 뺀다). 아직 다 답하지 않아 열려 있는 카드의 것도 들어간다. */
export function ownerItemAnswers(db: Database, projectId: string): OwnerItemAnswer[] {
  let rows: { id: string; items_json: string }[];
  try { rows = db.query("SELECT id, items_json FROM decisions WHERE project_id = ? AND items_json IS NOT NULL").all(projectId) as typeof rows; } catch { return []; }
  return rows.flatMap(row => (parseItems(row.items_json)?.items ?? []).flatMap(item => item.answer && item.answer.answeredBy !== "secretary"
    ? [{ id: itemNoteId(row.id, item.id), decisionId: row.id, title: item.title, label: optionOf(item, item.answer.choice)?.label ?? null, note: item.answer.note, at: item.answer.at }] : []));
}
