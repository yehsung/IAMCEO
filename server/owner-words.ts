// 0.4.0: 기억(대표에 대한 것과 이 프로젝트에서 알아 둘 것)의 근거가 되는 대표 말을 가린다. 두 기억이 함께 쓴다(owner-memory.ts, remember-project.ts).
// - 근거는 대표가 제 말로 쓴 글이다. 붙여 넣은 남의 글, 예약으로 들어온 글은 아니다.
// - 비서가 「적을 말」로 기억할지 단추와 함께 묻고 대표가 바로 좋다고 한 답은 받는다(agreed). 그때 적는 말은 그 물음에 있던 글자 그대로여야 한다.
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import type { Message } from "../shared/types.ts";
import { quotePlaces, sentencesOf, type Range, type Sentence } from "./checks/pieces.ts";
import { normalizeQuote, normalizeSpace, quoteMatches } from "./delivery-text.ts";
import { briefingNod, suggestionReply } from "./opener-consent.ts";
import { nodOf } from "./owner-nods.ts";
import { ownerWrote } from "./review-notes.ts";
import { ownerMessageSource } from "./schedule-consent.ts";
import { confirmedQuestion, confirmQuote, questionBefore } from "./secretary-asked.ts";
import { ApiError, type Store } from "./store.ts";
import { cleanText } from "./text.ts";

export const refuse = (status: number, code: ErrorCode, more = ""): ApiError => new ApiError(status, `${ERROR_CODES[code].ko}${more ? `. ${more}` : ""}`, code);
export const oneLine = (raw: string): string => normalizeSpace(cleanText(raw));
export const need = (value: string | undefined, name: string): string => {
  if (!value?.trim()) throw new ApiError(400, `${name} 이(가) 필요합니다`, "invalid_body");
  return value;
};

/** '지울까요?'에 아니라고 한 답으로 지우지 않는다. */
export function refuseNo(store: Store, messageId: string): void {
  if (nodOf(store.getMessage(messageId)?.body ?? "") === "no") throw refuse(409, "forget_not_asked");
}

/** 한 번뿐인 말. '늘'은 '오늘'의 끝이 아니어야 하고 '위주로'는 늘 그렇다는 말이 아니다. */
export const ONE_OFF = /오늘|지금(?!처럼|까지처럼)|이번|잠깐|당분간|내일|\b(?:today|tonight|tomorrow|right now|for now|this time|this week|just once|just this once|for the moment|temporarily)\b/i;
export const LASTING = /앞으로|(?<![가-힣])늘(?![가-힣])|항상|언제나|매번|평소|원래|(?<!위)주로|보통|마다|지금부터|오늘부터|\b(?:always|from now on|going forward|usually|normally|generally|every|never|whenever|in general)\b/i;

export const PRIVATE_TOPICS = new RegExp([
  "병원|질병|지병|병가|입원|수술|진료|진단|처방|통증|우울|불면|당뇨|혈압|임신|치료|건강\\s*검진|(?<![가-힣])약(?:을|은|이|도)?\\s*(?:먹|복용|챙)",
  "월급|연봉|급여|빚|대출|계좌|카드\\s*번호|통장|재산|잔고|주식",
  "가족|아내|남편|와이프|신랑|엄마|아빠|어머니|아버지|부모|(?<![가-힣])(?:딸|아들)(?![가-힣]{2})|(?<![가-힣])아이(?:가|를|는|들|랑|하고|와|도|한테|때문)|자녀|육아|이혼|결혼|연애|여자\\s*친구|남자\\s*친구|여친|남친|애인",
  "종교|교회|성당|불교|기독교|천주교|정치|정당|투표|대선|총선",
  "집\\s*주소|사는\\s*곳|(?:전화|휴대폰|핸드폰|주민(?:\\s*등록)?|여권)\\s*번호|생년월일|생일|01\\d[-\\s.]?\\d{3,4}[-\\s.]?\\d{4}|\\d{6}-\\d{7}",
  "\\b(?:hospital|doctor|medication|medicine|surgery|pregnan\\w*|depress\\w*|therapy|salary|debt|loan|bank account|credit card|savings|family|wife|husband|son|daughter|kids?|girlfriend|boyfriend|divorce\\w*|wedding|religion|church|politic\\w*|home address|phone number|passport|birthday)\\b",
].join("|"), "i");
/** 기억하라고 시키는 말만. '기억해?', '기억하지', '기억나'는 물음이다. */
const ASKS = /(?:기억해|외워|알아|적어)\s*(?:줘|둬|놔|주(?:세요|십시오|라)|두(?:세요|십시오|라)|놓(?:으세요|아)|줄래|주시겠어)(?:요)?|잊지\s*(?:마|말)(?:세요|아\s*(?:줘|주세요)|고)?|(?<!\b(?:do|did|can|could) (?:you )?)\b(?:remember (?:that|this|it)|keep (?:that|this|it)? ?in mind|don'?t forget|note that|memorize)\b/i;
/** 문장이나 마디의 끝. 물음표는 아니다. */
const END = "(?=\\s*(?:[.,!~…:;)\\]ㅋㅎㅠㅜ]|$))";
/** '해 둬'의 뒷말. 이어지는 글자가 있으면('해 둬도 돼?', '해 줘서 고마워') 아니고, 옮긴 말("'해 둬'라고 했는데")도 아니다. */
const GIVE = `(?:줘|둬라?|놔라?|주(?:세요|십시오|라)|두(?:세요|십시오|라|자)|놓(?:으세요|아|자)|두면\\s*(?:돼|됩니다)|줄래|주시겠어|주실래)요?(?![가-힣]|["'”’」]\\s*(?:라|이라|고|하))`;
const DO = `(?:해(?:\\s*${GIVE}|[라요]?${END})|하(?:세요|자|면\\s*(?:돼요?|됩니다))${END})`;
/** '기억만 해 둬', '기억해 두기만 해', '이것도 기억만', '알고만 있어'. 일은 시키지 말고 기억하라는 말이다. '기억만으로는 부족해', '기억만 나'는 아니다. */
const ONLY_ASK = `(?<!(?:나[는도만]?|난|저[는도]?|전|우리[는도]?|다들|모두|이미|아직)\\s*)(?:기억만\\s*(?:좀\\s*)?${DO}|기억하기만\\s*${DO}|(?:기억해|외워|알아|적어)\\s*(?:두|놓)기만\\s*${DO}|(?:기억해|외워|알아|적어)만\\s*${GIVE}`
  + `|알고만\\s*있(?:어(?:\\s*(?:줘|주세요)|요)?|으세요|으면\\s*(?:돼요?|됩니다))${END}|(?:[이그](?:것도|거도|건|것은|거)|그냥|일단|우선|지금은|로)\\s*기억만${END})`;
const ONLY = new RegExp(ONLY_ASK);
/** '지금은 기억만 해'의 '지금'은 맡기지 말라는 뜻이지 그 말이 한 번뿐이라는 뜻이 아니다. */
const ONLY_NOW = new RegExp(`(?:지금|오늘|이번)(?:은|엔|에는)\\s*(?:그냥|일단|우선)?\\s*(?=${ONLY_ASK})`, "g");
/** 적어 둔 것을 다른 것으로 바꾸라거나 바뀌었다는 말('조 선생님으로 바꿔 줘'). 묻는 말과 '바꾸지 마', '바뀌었다고 들었는데'는 아니다. */
const CHANGE = new RegExp(`로\\s*(?:다시\\s*)?(?:[가-힣]{1,6}[을를]?\\s+)?(?:(?:바꿔|고쳐|(?:수정|변경|정정)\\s*해)(?:\\s*${GIVE}|요?${END})|(?:바꾸|고치|(?:수정|변경|정정)\\s*하)자${END}|(?:바꿀|고칠|(?:수정|변경|정정)\\s*할)\\s*(?:게|래|거야)요?${END}`
  + `|(?:바뀌었|바꿨|고쳤|(?:수정|변경|정정)\\s*(?:했|됐|되었))(?:어요?|습니다|다|고|으니까?|거든요?)(?![가-힣]))|\\b(?:change|update|correct) (?:it|that|this|[\\w' ]{1,40}) to\\b`, "i");
const ASK_FILLER = /지금은|일단|그냥|우선|맡기지(?:는|진)?\s*말고|이거|이건|이것|그거|그건|이\s*말|도|꼭|좀|그리고|부탁(?:해|드려요)?|please|and|to/gi;

const within = (outer: Range, inner: Range): boolean => outer.start <= inner.start && inner.end <= outer.end;
export const crosses = (a: Range, b: Range): boolean => a.start < b.end && b.start < a.end;
/** 대표가 붙여 넣은 남의 글이나 파일 내용으로 보이는 자리: 줄 머리의 '>' 인용과 ``` 블록(닫지 않았으면 끝까지). 표시 없이 붙여 넣은 글은 가릴 수 없다. */
const pastedIn = (body: string): Range[] => [/^[ \t]*[>＞].*$/gm, /(```|~~~)[\s\S]*?(?:\1|$)/g].flatMap(marks => [...body.matchAll(marks)].map(found => ({ start: found.index, end: found.index + found[0].length })));
function saidIn(sentence: Sentence, words: RegExp): Range | null {
  const found = words.exec(sentence.text);
  // '기억해 둬?'는 물음이지만 '기억해 줄래?'는 부탁이다.
  return found && (/줄래|주시겠어|주실래/.test(found[0]) || !/^\s*[?？]/.test(sentence.text.slice(found.index + found[0].length))) ? { start: sentence.start + found.index, end: sentence.start + found.index + found[0].length } : null;
}
const askIn = (sentence: Sentence): Range | null => saidIn(sentence, ASKS) ?? saidIn(sentence, ONLY);

/** 사적인 말마다 그것을 기억하라는 부탁이 같은 문장이나 바로 다음 문장(부탁뿐)에 있고, 인용이 그 부탁까지 담았는가. */
export function askedToRemember(sentences: readonly Sentence[], quoted: Range): boolean {
  const near = sentences.filter(s => crosses(s, quoted)), touchy = near.filter(s => PRIVATE_TOPICS.test(s.text));
  return (touchy.length ? touchy : near).every(sentence => {
    const here = askIn(sentence);
    if (here) return within(quoted, here);
    const next = sentences[sentences.indexOf(sentence) + 1], ask = next && askIn(next);
    if (!next || !ask || !within(quoted, ask)) return false;
    return !/[\p{L}\p{N}]/u.test(`${next.text.slice(0, ask.start - next.start)} ${next.text.slice(ask.end - next.start)}`.replace(ASK_FILLER, ""));
  });
}

/** 인용한 대목 안에 기억하라는 부탁이 있는가. 부탁이 앞에 오는 것('이거 기억해 둬. 인쇄소는 …')도 받는다. */
export const asksWithin = (sentences: readonly Sentence[], quoted: Range): boolean => sentences.some(s => { const ask = crosses(s, quoted) ? askIn(s) : null; return !!ask && within(quoted, ask); });

/** 인용한 대목 안에 적어 둔 것을 바꾸라는 말이 있는가. */
const changesWithin = (sentences: readonly Sentence[], quoted: Range): boolean => sentences.some(s => { const change = crosses(s, quoted) ? saidIn(s, CHANGE) : null; return !!change && !/\?\s*$/.test(s.text.replace(/(?:줄래|주시겠어|주실래)요?\s*\?\s*$/, "")) && within(quoted, change); });
/** 고친 글에 새로 든 낱말이 모두 대표 말에 있는가. 붙은 말('수요일이다')은 앞의 절반으로 본다. */
export function changedWithin(text: string, before: string, said: string): boolean {
  const words = (raw: string) => raw.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [], known = new Set(words(before)), spoken = words(said).join(" ");
  return words(text).every(word => known.has(word) || spoken.includes(Array.from(word).slice(0, Math.ceil(Array.from(word).length / 2)).join("")));
}

// ---- 근거 ----
export interface OwnWords {
  message: Message;
  /** 인용한 대목과, 그 대목이 걸친 문장 전체. agreed 면 둘 다 비서가 물은 「」 안의 말이다. */
  said: string;
  whole: string;
  /** 저장할 근거. agreed 면 물음과 답을 함께 담은 글이다. */
  quote: string;
  agreed: boolean;
  /** 인용 안에 기억하라는 부탁이 있다. privateAsked 는 사적인 말마다 그 부탁이 붙어 있는가다. */
  asked: boolean;
  privateAsked: boolean;
  /** 인용 안에 다른 것으로 바꾸라거나 바뀌었다는 말이 있다. 이미 적어 둔 것을 고칠 때의 근거다. */
  changed: boolean;
}
/** 좋다는 단추인가: '네, 기억해 주세요', '기억하기', '그렇게 합치기'. */
const yesChoice = (choice: string): boolean => nodOf(choice) === "yes" || /^(?:네|넵|응|예|좋아요?|그래요?|맞아요?)(?![가-힣])|기억(?:해|하)|합치|그렇게|\b(?:yes|remember|merge)\b/i.test(choice) && !/아니|(?<![가-힣])안(?![가-힣])|말(?:아|고)|않|마세요|나중|됐|\b(?:no|not|don'?t)\b/i.test(choice);
const MEMORY_ASK = "(?:기억(?:해\\s*(?:둘|놓을|드릴|도\\s*될)|할|하면\\s*될)|적어\\s*(?:둘|놓을|드릴|도\\s*될)|(?:고쳐|바꿔)\\s*(?:적을|기억할|(?:적어|기억해)\\s*둘)|합칠|합쳐\\s*(?:둘|적을|기억할|도\\s*될))까", MEMORY_ASK_EN = "\\b(?:remember|memorize|merge|combine|keep (?:it |that |this )?in mind|note (?:it |that |this )?down)\\b";
/** 「」 바로 뒤에서 같은 문장으로 기억할지 묻는다("「…」로 기억해 둘까요?"). */
const ASKED_AFTER = new RegExp(`^[^「」\\n.!?。]*(?:${MEMORY_ASK}|${MEMORY_ASK_EN})`, "i");
/** 기억할지 묻고 바로 「」를 잇는다("이렇게 기억해 둘까요? 「…」", "Shall I remember 「…」"). */
const ASKED_BEFORE = new RegExp(`(?:${MEMORY_ASK}[가-힣]*\\s*[?？:]*|${MEMORY_ASK_EN}[^「」\\n.!?。]*)\\s*$`, "i");
/** 이 물음이 「적을 말」을 기억할지 물었는가. '첫 화면 제목을 「…」로 바꿀까요?'에 한 '네'는 기억하라는 말이 아니다. 적을 말을 본문에 썼으면 제목이 기억할지 묻는 말이어야 한다. */
function asksToKeep(title: string, body: string, text: string): boolean {
  const mark = `「${text}」`, near = (whole: string): boolean => {
    for (let at = whole.indexOf(mark); at >= 0; at = whole.indexOf(mark, at + 1)) if (ASKED_AFTER.test(whole.slice(at + mark.length)) || ASKED_BEFORE.test(whole.slice(0, at))) return true;
    return false;
  };
  return near(title) || near(body) || body.includes(mark) && new RegExp(`${MEMORY_ASK}|${MEMORY_ASK_EN}`, "i").test(title);
}
/** 비서가 「적을 말」로 기억할지 물은 바로 뒤에 대표가 좋다고 한 답인가. 브리핑과 제안에 한 답은 아니다. */
function agreedTo(store: Store, message: Message, text: string): OwnWords | null {
  const asked = confirmedQuestion(store, message);
  if (!asked || !text || suggestionReply(store.db, message.id) || briefingNod(store.db, message.id, message.body)) return null;
  const flat = (each: string) => normalizeSpace(each).normalize("NFC"), pressed = asked.choices.find(choice => flat(choice) === flat(message.body));
  if (pressed ? !yesChoice(pressed) : nodOf(message.body) !== "yes") return null;
  // 물음은 title 에 있지만 적을 말을 body 에 쓴 것도 대표가 보고 답한 것이다.
  if (!asksToKeep(flat(asked.text), flat(store.getMessage(asked.id)?.body ?? ""), flat(text))) return null;
  return { message, said: text, whole: text, quote: confirmQuote(store, message)!, agreed: true, asked: true, privateAsked: false, changed: false };
}
/**
 * 대표가 제 말로 쓴 글 하나와 그 안의 인용. 비서의 물음에 좋다고 한 답이면 그 물음(agreed). 결정 기록의 requireOwnerQuote 를 쓰지 않는다: 그쪽은 비서 물음에 버튼이나 '응'으로 답한 글을 받아 주고, 돌려주는 글에 비서의 물음이 섞인다.
 */
export function requireOwnWords(store: Store, projectId: string, rawId: string, rawQuote: string, text: string): OwnWords {
  const id = rawId.trim().replace(/^#/, ""), message = id ? store.getMessage(id) : null;
  if (!message || message.projectId !== projectId || !message.mine || message.channel === "team" || !message.body.trim()) throw new ApiError(400, `이 프로젝트에서 대표가 너에게 쓴 글이 아닙니다: ${rawId}`, "request_source_not_owner");
  const quote = normalizeQuote(rawQuote);
  const places = quote && ownerWrote(store.db, message, text => quoteMatches(text, quote)) ? quotePlaces(message.body, quote) : [], pasted = places.length ? pastedIn(message.body) : [];
  const quoted = places.find(place => !pasted.some(range => crosses(range, place)));
  if (!places.length) throw new ApiError(400, "user_quote 를 그 대표 글에서 찾지 못했습니다. 고치거나 요약하지 말고 그대로 주세요", "item_quote_missing");
  if (ownerMessageSource(store.db, message, quote).scheduled) throw refuse(409, "scheduled_quote_not_answer", "대표에 대한 기억도 마찬가지입니다. 적지 않고 넘어갑니다");
  const agreed = agreedTo(store, message, text);
  if (agreed) return agreed;
  const choices = questionBefore(store, message)?.choices ?? [];
  if (nodOf(message.body) || choices.some(choice => normalizeSpace(choice) === normalizeSpace(message.body)) || suggestionReply(store.db, message.id)) throw refuse(409, "memory_needs_words", "기억할지 단추와 함께 물은 말에 바로 좋다고 한 답이면, 물을 때 「」에 넣은 말을 글자 그대로 text 에 넣습니다. 아니면 적지 않고 넘어갑니다");
  if (!quoted) throw refuse(409, "memory_needs_words", "대표가 붙여 넣은 남의 글이나 파일 내용은 대표 말이 아닙니다. 적지 않고 넘어갑니다");
  const sentences = sentencesOf(message.body), said = message.body.slice(quoted.start, quoted.end);
  return { message, said, whole: sentences.filter(s => crosses(s, quoted)).map(s => s.text.replace(ONLY_NOW, "")).join(" "), quote: said, agreed: false, asked: asksWithin(sentences, quoted), privateAsked: askedToRemember(sentences, quoted), changed: changesWithin(sentences, quoted) };
}
