// 0.5.0: 비서가 새 요청(request create)을 넘기기 전에 서버가 아는 사실과 견준다. 막는 것이 아니라 되돌려 주는 것이다: 넘기지 않은 까닭과 다시 부르는 법을 도구 결과로 알리고, 대표의 말은 버리지 않는다.
// - 결재와 같은 일: 대표가 결재에 답한 말을 새 요청으로도 넘기면 물은 팀장과 PM 이 같은 일을 두 번 받는다. 정말 다른 일이면 그 일을 시킨 말을 user_quote 에 실어 다시 부른다.
// - 끝난 일 되돌리기: 대표가 취소하라고만 했으면 끝난 줄 모르고 한 말일 수 있다. 되돌릴지 물은 뒤에 넘긴다. 되돌리라고 했거나 끝난 것을 알고 한 말이면 묻지 않는다.
import type { Decision, Message, OwnerRequest } from "../shared/types.ts";
import { bracketed } from "./delivery-text.ts";
import { spokenNow } from "./schedule-consent.ts";
import { reportedUnmerged } from "./secretary-conversation.ts";
import { serverCards } from "./server-cards.ts";
import type { Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

// ---- 결재와 같은 일인가 ----
const wordsOf = (text: string): string[] => [...new Set(text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}%]+/u).filter(Boolean))];
/** 결재 제목에 흔히 붙지만 무엇에 대한 결재인지는 말하지 않는 낱말. */
const PLAIN = /^(?:무엇|무슨|어느|어떤|어떻게|언제|얼마|누구|정할|정하|고를|있는|없는|(?:the|an?|of|to|for|in|on|or|and|which|what|when|how|who)$)/;
/** 토씨가 붙은 낱말은 앞 두 글자로, 한 글자 낱말은 토씨까지 떼고 견준다. */
const same = (word: string, target: string): boolean => Array.from(target).length === 1 || /^\d/.test(target)
  ? word.startsWith(target) && /^(?:|안|은|는|이|가|을|를|도|만|로|으로|까지|부터)$/.test(word.slice(target.length))
  : /^[a-z]/.test(target) ? word === target : word.length > 1 && target.startsWith(word.slice(0, 2));

/** 숫자와 그 단위의 첫 글자('4시' → '시'). 전화번호나 '그림 3장'은 '10쪽'을 고르는 결재의 값이 아니다. */
const units = (words: readonly string[]): string[] => words.flatMap(word => /^\d+(\D?)/.exec(word)?.[1] ?? []);

/**
 * note 의 첫 줄이 이 결재가 정하는 것을 말하는가: 제목의 낱말이 둘이나 절반 넘게 있거나, 하나와 선택지 하나가 통째로 있다.
 * 아직 답하지 않은 결재(open)는 정한 값도 있어야 한다: 선택지의 낱말이나 같은 단위의 숫자. 이미 답한 결재는 제목의 낱말이 모두 있어도 된다.
 * '환불 정책 조사'는 '환불 정책' 결재에 답한 말이 아니다. 선택지 없이 부르면(끝난 요청의 이름과 견줄 때) 이름만 본다.
 */
export function sameAsDecision(line: string, title: string, options: readonly string[], open = false): boolean {
  const words = wordsOf(line), said = (target: string) => words.some(word => same(word, target)), labels = options.map(wordsOf);
  const targets = wordsOf(title).filter(word => !PLAIN.test(word)), hits = targets.filter(said);
  const valued = units(words).some(unit => units(labels.flat()).includes(unit)) || labels.some(label => label.some(word => !hits.includes(word) && said(word)));
  if (!hits.length || labels.length > 0 && !valued && (open || hits.length < targets.length)) return false;
  return hits.length >= 2 || hits.length * 2 >= targets.length || Array.from(hits[0]!).length > 1 && labels.some(label => label.length > 0 && label.every(said));
}

/** 이 요청과 같은 일로 보이는 결재: 이 글로 비서가 방금 답했거나, 이 글보다 먼저 올라와 열려 있는 것. 대표만 답하는 카드(사이트 로그인, 올리기 등)는 비서가 답할 수 없으니 견주지 않는다. */
function decisionLike(store: Store, projectId: string, sources: readonly Message[], line: string): { decision: Decision; answered: boolean } | null {
  const last = Math.max(...sources.map(m => Date.parse(m.at)));
  const answered = sources.flatMap(m => store.decisionsAnsweredFrom(projectId, m.id));
  const open = store.listOpenDecisions(projectId).filter(d => d.kind !== "usage_limit" && d.kind !== "tool_permission" && !serverCards(store).ownerOnly(d.id) && Date.parse(d.createdAt) <= last && !answered.some(a => a.id === d.id));
  for (const decision of [...answered, ...open]) {
    const parts = [decision, ...(decision.items ?? [])];
    if (parts.some(part => sameAsDecision(line, part.title, part.options.map(option => option.label), !answered.includes(decision)))) return { decision, answered: answered.includes(decision) };
  }
  return null;
}

/** 부호와 띄어쓰기를 뺀 글자. 비서가 옮겨 적으며 따옴표나 줄임표가 달라져도 같은 말이다. */
const letters = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * 새 요청이 대표가 결재에 답한 말과 같은 일로 보이면 비서에게 돌려줄 글. user_quote(다른 일을 시킨 말, 글이 여럿이면 줄마다 하나)가 대표 글에 있으면 다른 일로 받는다.
 * 이미 그 글로 결재에 답했으면 글을 통째로 실은 것은 받지 않는다: 결재에 답한 말까지 든 것이라 같은 일이 또 간다. 글 없이 첨부만 보낸 것은 결재에 답한 말이 아니다.
 */
export function sameWorkRefusal(store: Store, projectId: string, sources: readonly Message[], line: string, quote?: string | null): string | null {
  const bodies = sources.map(m => letters(m.body)).filter(Boolean);
  const like = bodies.length ? decisionLike(store, projectId, sources, line) : null;
  if (!like) return null;
  const { decision, answered } = like, card = `결재 #${decision.id}(${bracketed(decision.title)})`;
  const whole = letters(quote ?? ""), parts = (quote ?? "").split("\n").map(letters).filter(Boolean);
  const found = parts.length > 0 && (bodies.some(body => body.includes(whole)) || parts.every(part => bodies.some(body => body.includes(part))));
  if (found && !(answered && bodies.join("") === whole)) return null;
  return `${answered ? `그 글로 이미 ${card}에 답했고, 물은 직원에게 대표 원문과 함께 전해집니다` : `지금 열린 ${card}와 같은 일로 보입니다`}. 같은 일을 두 번 맡기지 않게 넘기지 않았고 대표에게 남긴 말도 없습니다. ${
    answered ? "그 결재에 붙인 조건이면 더 넘길 것이 없으니 대표에게 짧게 답하고 끝내세요" : "그 결재를 정한 말이면 요청 대신 decision_answer 로 답하고, 붙인 조건은 그 note 에 적으세요"}. 결재와 다른 일도 함께 시킨 글이면 그 일을 시킨 말만 user_quote 에 그대로 실어 다시 부르세요(note 에도 그 일만)${
    found ? ". 이번 user_quote 는 글 전체라 결재에 답한 말까지 들어 있습니다" : parts.length ? ". 이번 user_quote 는 대표 글에 없는 말입니다" : ""}`;
}

// ---- 끝난 일 되돌리기 ----
const CANCELS = /취소|그만|없던\s*(?:일|걸|것|거)|하지\s*(?:마|말)|안\s*(?:해도|할래|하기로|할게)|관두|때려치|중단|멈[춰추]|필요\s*없|\b(?:cancel|stop|never\s?mind|scrap|drop|call (?:it|that) off|don['’]?t)\b/i;
/** 만든 것을 물리라는 말. '취소'만으로는 아직 하는 중인 줄 알고 한 말인지 모른다. */
const UNDOES = /되돌|원래(?:대로|\s*(?:처럼|모습|상태|걸로|거로|것으로))|(?:예|이)전(?:으로|처럼|\s*(?:대로|모습|상태|걸로|거로|것으로|화면|버전))|(?<![가-힣])전(?:으로|처럼)|(?:지난|옛)\s*버전|복구|복원|롤백|빼|없애|지워|지우|삭제|떼어|떼\s|내려|걷어|들어내|치워|물러|물려|\b(?:revert|undo|roll\s?(?:it\s)?back|restore|remove|delete|put\b[\w\s]{1,30}\bback|take (?:it|that) (?:out|down|off)|get rid of)\b/i;
/** 끝난 것을 안다거나 다시 묻지 말라는 말. */
const KNOWS = /이미\s*(?:다\s*)?(?:들어|넣|됐|된|되었|끝|만들|올라|올린|올렸|반영|완성)|다\s*(?:된(?!다)|끝난|끝났|만든|만들었|넣은|넣었)|(?:안|말고)\s*물어|묻지\s*(?:마|말)|물어보지|확실(?:해|하)|\b(?:already|don['’]?t ask|no need to ask)\b/i;
/** 시켰던 일의 이름(name)에 든 낱말을 글에서 한 번씩 뺀다. '할인 배너 없애라고 한 거 취소해 줘'의 '없애'는 일의 이름이지 되돌리라는 말이 아니다. */
function withoutName(text: string, name: string): string {
  const forms = new Map([["지우", "지[우워운]"], ["내리", "내[리려린]"], ["없애", "없[애앤]"], ["빼", "[빼뺀]"], ["되돌", "되돌[리려린]?"]]);
  return wordsOf(name).reduce((rest, word) => {
    const english = /^[a-z]/.test(word), stem = english ? word : Array.from(word.replace(/(?<=.)기$/, "")).slice(0, 2).join(""), form = forms.get(stem);
    // 한 글자('그', 'a')까지 빼면 '그만', 'cancel' 이 깨진다.
    return form || Array.from(stem).length > 1 ? rest.replace(new RegExp(form ?? (english ? `\\b${stem}\\b` : stem), "i"), " ") : rest;
  }, text);
}
/** 끝난 일(name)을 되돌리라고 분명히 한 말인가. */
export const saysUndo = (text: string, name = ""): boolean => UNDOES.test(withoutName(text, name)) || KNOWS.test(text);
/** 비서가 되돌릴지 물은 말. */
const ASKS_UNDO = /(?:되돌|원래대로|(?:이|예)전으로|(?:빼|없애|지워|내려|걷어|치워|취소해?)\s*(?:드|줄|볼)|뺄|없앨|지울|내릴|걷을|걷어낼|치울|물릴|취소할|삭제할|복구할).*(?:까요?|[?？])|되돌리기|\b(?:undo|revert|roll|restore|remove|delete|put .* back|take .* (?:out|down|off))\b.*\?/is;
const KEEPS = /그대로\s*(?:두|둬|둘|놔)|놔\s*(?:두|둬|둘)|냅\s*(?:두|둬)|\b(?:keep|leave) (?:it|that)\b/i;

/** 비서가 되돌릴지 물었고 그 뒤에 대표가 답했는가. 묻고 나서 대표가 두 마디쯤 더 했어도 물은 것이다(같은 것을 또 묻지 않는다). 그대로 두라고 한 물음은 세지 않는다. */
function askedToUndo(store: Store, message: Message): boolean {
  const spoken = spokenNow(store.db), said = store.db.query<{ at: string; body: string | null }, [string]>(`SELECT at, body FROM messages WHERE project_id = ? AND channel IS NULL AND mine = 1${spoken} ORDER BY at DESC, rowid DESC LIMIT 20`).all(message.projectId);
  const from = said.filter(m => m.at < message.at)[2]?.at ?? "", last = said[0]?.at ?? message.at, secretary = store.getSecretary(message.projectId)?.id ?? "";
  return store.db.query<{ at: string; title: string | null; body: string | null; choices: string | null }, [string, string, string, string]>(`SELECT at, title, body, choices_json AS choices FROM messages WHERE project_id = ? AND member_id = ? AND channel IS NULL AND mine = 0 AND ${NOT_AI_NOTICE} AND at > ? AND at < ?`)
    .all(message.projectId, secretary, from, last)
    .some(row => ASKS_UNDO.test(`${row.title ?? ""} ${row.body ?? ""} ${row.choices ?? ""}`) && !said.some(m => m.at > row.at && KEEPS.test(m.body ?? "")));
}

/** 요청 번호 없이 '「요청 이름」 되돌리기'라고 넘긴 것이 가리키는 끝난 요청. 이름이 그대로 있는 것이 먼저이고, 조금 다르게 적었으면 낱말로 찾는다. */
export function undoTarget(line: string, requests: readonly OwnerRequest[]): OwnerRequest | null {
  if (!/되돌리/.test(line)) return null;
  const finished = requests.filter(r => r.stage === "done" || r.stage === "reported");
  return finished.find(r => line.includes(r.summary)) ?? finished.find(r => sameAsDecision(line, r.summary, [])) ?? null;
}

/** 끝난 요청(reverted)을 되돌리는 새 요청인데 대표가 취소하라고만 했고 되돌릴지 묻지도 않았으면 비서에게 돌려줄 글. */
export function undoRefusal(store: Store, reverted: OwnerRequest | null, sources: readonly Message[]): string | null {
  if (!reverted || reverted.stage !== "done" && (reverted.stage !== "reported" || reportedUnmerged(store, reverted))) return null;
  const said = sources.reduce((a, b) => (b.at > a.at ? b : a), sources[0]!);
  if (!CANCELS.test(withoutName(said.body, reverted.summary)) || saysUndo(said.body, reverted.summary) || askedToUndo(store, said)) return null;
  return `요청 #${reverted.id}(${bracketed(reverted.summary)})는 이미 끝난 일입니다. 대표는 취소하라고만 했고, 끝난 줄 모르고 한 말일 수 있어 넘기지 않았습니다(대표에게 남긴 말도 없습니다). 이미 끝났다고 말하고 되돌릴지 한 번 물으세요(post 의 choices "되돌리기"·"그대로 두기"). 되돌리라고 하면 그 글 번호도 source_message_ids 에 넣어 다시 부르세요`;
}
