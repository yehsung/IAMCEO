// 0.5.0: 대표 말에서 '기억해 둬', '기억만 해', '…로 바꿔 줘' 같은 부탁을 찾는다. 근거를 가리는 일은 owner-words.ts 가 한다.
// - 빈칸을 하나로 줄인 글에서 찾는다: 빈칸이 수만 개 이어진 글에서도 글 길이에 비례해 끝난다. 앞말은 끝의 80자만 본다.
// - '기억만 해', '기억해', '알고만 있어'는 부탁으로도, 남이 그런다는 말로도 읽힌다. 앞말이 끝난 자리에서 시작할 때만 부탁으로 본다. 아리송하면 받지 않고 비서가 단추로 묻는다.
import type { Range, Sentence } from "./checks/pieces.ts";

/** 빈칸을 하나로 줄인 글. at[i] 는 i 번째 글자의 원문 자리다. */
interface Flat { t: string; at: (i: number) => number }
function flatten(text: string): Flat {
  if (!/\s\s|[^\S ]/.test(text)) return { t: text, at: i => i };
  const parts: string[] = [], at: number[] = [];
  let gap = false;
  for (let i = 0; i < text.length; i++) {
    const space = /\s/.test(text[i]!);
    if (!space || !gap) { parts.push(space ? " " : text[i]!); at.push(i); }
    gap = space;
  }
  at.push(text.length);
  return { t: parts.join(""), at: i => at[i]! };
}

/** 기억하라고 시키는 말만. '기억해?', '기억하지', '기억나'는 물음이다. */
const ASKS = /(?:기억해|외워|알아|적어)\s*(?:줘|둬|놔|주(?:세요|십시오|라)|두(?:세요|십시오|라)|놓(?:으세요|아)|줄래|주시겠어)(?:요)?|잊지\s*(?:마|말)(?:세요|아\s*(?:줘|주세요)|고)?|(?<!\b(?:do|did|can|could) (?:you )?)\b(?:remember (?:that|this|it)|keep (?:that|this|it)? ?in mind|don'?t forget|note that|memorize)\b/i;

// ---- '기억만 해 둬', '기억해', '알고만 있어' ----
/** 문장이나 마디의 끝. 물음표는 아니다. */
const END = "(?= ?(?:[.,!~…:;)\\]^♡♥ㅋㅎㅠㅜ]|\\p{Extended_Pictographic}|$))";
/** '해 둬'의 뒷말. 이어지는 글자가 있으면('해 둬도 돼?', '해 줘서 고마워') 아니다. */
const GIVE = "(?:(?:줘|둬|놔)라?|주(?:세요|십시오|라)|두(?:십시오|라|자)|놓(?:아|자)|줄래요?|주시겠어요?|주실래요?)(?![가-힣])";
/** 시키는 말로도, 남이 그런다는 말로도 읽히는 뒷말('고객이 해 줘요', '어머니는 해 두세요'). */
const GIVE_SOFT = "(?:(?:줘|둬|놔|놓아)요|두세요|놓으세요|두면 ?(?:돼요?|됩니다))(?![가-힣])";
const DO = "(?:기억|메모)만? ?(?:좀 ?)?|기억하기만 ?|(?:기억해|외워|알아|적어|메모해) ?(?:두|놓)기만 ?", TO = "(?:기억해|외워|알아|적어|메모해)만|알고만 ?있어";
/** 시키는 말이 분명하다. */
const FIRM = new RegExp(`(?:${DO})(?:해 ?${GIVE}|(?:해라|하십시오|하자|합시다)${END})|(?:${TO}) ?${GIVE}|알고만 ?있어라${END}`, "gu");
/** 앞말이 끝난 자리에서 시작할 때만 부탁이다. */
const SOFT = new RegExp(`(?:${DO})(?:해 ?${GIVE_SOFT}|(?:해요?|하세요|하면 ?(?:돼요?|됩니다)|부탁(?:해요?|드려요?|드립니다|할게요?)?)${END})|(?:${TO}) ?${GIVE_SOFT}|알고만 ?(?:있어요?|있으세요|계세요|(?:있으|계시)면 ?(?:돼요?|됩니다))${END}|기억만${END}`, "gu");
const ENGLISH = /\b(?:(?:can|could|would|will) you (?:please |just )?(?:remember this|remember (?:that|it) for me|(?:make|take) (?:a )?note of (?:this|that|it))|(?:make|take) (?:a )?note of (?:this|that|it))(?: for me)?(?:,? please)?(?= ?(?:[.,!?~…;)]|$))/gi;
/** 바로 뒤에 붙어 남의 말이나 지난 말로 만드는 것('해 둬 라고 했잖아'). */
const QUOTED = /^["'”’」)\]]*[.,!~]* ?(?:이?라(?:고|는|며|면|니|던|길래)|하(?:고 ?(?:말|했|그)|면|길|더|던|래|는데)|했|그랬|그러(?:더|던|길|면|는))/;

/** 부탁 바로 앞에 끼는 말. 떼고 그 앞을 본다. */
const FILLER = /(?:^|[ ,])((?:지금|오늘|이번)(?:은|엔|에는)|일단은?|우선은?|그냥|당분간은?|좀|꼭|잘|[이그](?:거|건|것|걸|거는|것은|것을|거도|것도)|[이그] ?(?:말|내용)[은을도]?|너는|넌|그리고|그러니까?|아무튼)[ ,]*$/;
const JUST_NOW = /^(?:지금|오늘|이번)(?:은|엔|에는)$/;
/** '맡기지 말고'의 '말고'는 시키는 말에만 온다. */
const RATHER = /(?:[가-힣]지[는를도]?|[가-힣]진) ?말고[ ,]*$/;
const TRAIL = /[ .,!…~:;)\]ㅋㅎㅠㅜ-]+$/;
const CLOSED = /(?:[가-힣]야|[예에어아해여워와돼세네죠래데려겨져펴켜러거든군]요|죠|거든|(?:좋|싫|많|같|맞|높|낮|작|짧|길|쉬|열|닫|늦)[아어]|바빠|(?:시작|필요|가능|불가능|도착|출발|마감|중요)해|[니이하높좋많같맞작짧길늦]다)$/;
const OPEN = /(?:[은는이가도을를면서]|께서|에게|한테)$|(?:^| )(?:나|저|너|난|넌|전|우리|왜|맨날|매번|자꾸|늘|항상|다|다들|모두|이미|아직|또)$/;
/** 남이 안다는 말 뒤의 '알고만 있어'는 그 말을 잇는 것이다. */
const KNOWS = /(?:알아요?|알고 ?(?:있어요?|있다|있지요?|있습니다|계세요)|안다|압니다|아세요|아셔요?|알지요?|알죠|기억해요?|기억한다|기억합니다)$/;
/** 기억하는 이가 따로 있거나('고객이 기억만 해 둬') 불평이다('왜 기억만 해 둬'). */
const OTHERS = /(?:이|가|께서|께선|들은|들도)$|(?:^| )(?:나|난|나[는도]|저|전|저[는도]|우리[는도]?|다들|모두|이미|아직|왜|맨날|매번|자꾸)$/;
/** 받침이 ㅆ·ㅄ 인 글자 뒤의 '어·다', ㄴ 받침 뒤의 '다'는 끝난 말이다('했어', '없다', '간다'). */
function finished(word: string): boolean {
  const code = (word.at(-2)?.charCodeAt(0) ?? 0) - 0xac00, coda = code >= 0 && code < 11_172 ? code % 28 : 0, last = word.at(-1);
  return CLOSED.test(word) || (last === "어" || last === "다") && (coda === 20 || coda === 18) || last === "다" && coda === 4;
}

interface Before { /** 끼는 말을 떼고 남은 앞말. */ rest: string; cut: boolean; rather: boolean; fillers: number; /** '지금은'의 자리(줄인 글에서). */ now: Range[] }
function before(t: string, index: number): Before {
  const from = Math.max(0, index - 80), found: Before = { rest: t.slice(from, index), cut: from > 0, rather: false, fillers: 0, now: [] };
  for (;;) {
    const filler = FILLER.exec(found.rest);
    if (!filler) break;
    const at = filler.index + filler[0].indexOf(filler[1]!);
    if (JUST_NOW.test(filler[1]!)) found.now.push({ start: from + at, end: from + at + filler[1]!.length });
    found.rest = found.rest.slice(0, at);
    found.fillers++;
  }
  found.rather = RATHER.test(found.rest);
  return found;
}
/** 앞말이 끝나 있는가: 문장의 처음, 끝난 말, 쉼표로 끊은 말('바람길, 기억만 해'). */
function opens(head: Before, previous: string): boolean {
  if (head.rather) return true;
  const word = head.rest.replace(TRAIL, "");
  if (!word) return !head.cut && !KNOWS.test(previous);
  return !KNOWS.test(word) && (finished(word) || word.length < head.rest.trimEnd().length && !OPEN.test(word));
}
/** 줄인 글에서 찾은 부탁과 그 앞의 '지금은'. */
function looseAsk({ t }: Flat, previous: string): Range & { now: Range[] } | null {
  const found = [FIRM, SOFT, ENGLISH].flatMap(words => [...t.matchAll(words)].map(match => ({ words, text: match[0], start: match.index, end: match.index + match[0].length }))).sort((a, b) => a.start - b.start);
  for (const { words, text, start, end } of found) {
    if (words === ENGLISH) {
      if (HEAD.test(t.slice(Math.max(0, start - 80), start)) && (/ you /i.test(text) || !/^ ?\?/.test(t.slice(end, end + 2)))) return { start, end, now: [] };
      continue;
    }
    if (QUOTED.test(t.slice(end, end + 20)) || !/줄래|주시겠어|주실래/.test(text) && /^ ?[?？]/.test(t.slice(end, end + 2))) continue;
    const head = before(t, start);
    if (words === FIRM ? !OTHERS.test(head.rest.trimEnd()) : text === "기억만" ? /[가-힣]로 ?$/.test(head.rest) || head.fillers > 0 && opens(head, previous) : opens(head, previous)) return { start, end, now: head.now };
  }
  return null;
}
const lastOf = (sentence: Sentence | undefined): string => sentence ? flatten(sentence.text.slice(-200)).t.replace(TRAIL, "").slice(-20) : "";

/** i 번째 문장에 있는 기억하라는 부탁의 자리. */
export function askIn(sentences: readonly Sentence[], i: number): Range | null {
  const sentence = sentences[i];
  if (!sentence) return null;
  const flat = flatten(sentence.text), plain = ASKS.exec(flat.t), place = (range: Range): Range => ({ start: sentence.start + flat.at(range.start), end: sentence.start + flat.at(range.end - 1) + 1 });
  // '기억해 둬?'는 물음이지만 '기억해 줄래?'는 부탁이다.
  if (plain && (/줄래|주시겠어/.test(plain[0]) || !/^ ?[?？]/.test(flat.t.slice(plain.index + plain[0].length, plain.index + plain[0].length + 2)))) return place({ start: plain.index, end: plain.index + plain[0].length });
  const loose = looseAsk(flat, lastOf(sentences[i - 1]));
  return loose && place(loose);
}
/** '지금은 기억만 해'의 '지금'은 맡기지 말라는 뜻이지 그 말이 한 번뿐이라는 뜻이 아니다. 그 말을 뺀 문장. */
export function withoutJustNow(sentences: readonly Sentence[], i: number): string {
  const { text } = sentences[i]!, flat = flatten(text), now = looseAsk(flat, lastOf(sentences[i - 1]))?.now ?? [];
  return now.reduce((kept, range) => kept.slice(0, flat.at(range.start)) + kept.slice(flat.at(range.end)), text);
}

// ---- '…로 바꿔 줘', '…로 바뀌었어' ----
const TURN = "(?:수정|변경|정정) ?";
/** 적어 둔 것을 다른 것으로 바꾸라거나 바뀌었다는 말('조 선생님으로 바꿔 줘'). 사이에는 정해 둔 말과 '이름을'만 온다: '안', '못'이 지나가지 않는다. */
const CHANGE = new RegExp(`로 ?(?:(?:다시|좀|꼭|이제|새로|전부|모두|완전히|최근에|방금|오늘|어제|아예|그냥|[가-힣]{1,6}[을를]) ){0,2}(?:(?:바꿔|고쳐|${TURN}해)(?: ?(?:${GIVE}|${GIVE_SOFT})|요?${END})|(?:바꾸|고치|${TURN}하)자${END}|(?:바꿀|고칠|${TURN}할) ?(?:게|래|거야)요?${END}`
  + `|(?:바뀌었|바꿨|고쳤|${TURN}(?:했|됐|되었))(?:(?:어요?|습니다|다)${END}|(?:고|으니까?|거든요?)(?![가-힣])))`, "gu");
const CHANGE_ENGLISH = /\b(?:change|update|correct) (?:it|that|this|[\w' ]{1,40}) to\b/gi;
/** 영어로 시키는 말의 앞에 올 수 있는 것. */
const HEAD = /(?:^|[.,;:!)–—-]) ?(?:(?:please|and|so|now|just|also|then|ok|okay|yes|can you|could you|would you|will you|you can|let[’']?s)\b[ ,]*)*$/i;
/** 묻거나 지어낸 말. */
const SUPPOSED = /(?:^| )(?:누가|누구|왜|어떻게|어째서|혹시|설마|만약|만일|가령)|\b(?:if|when|unless|not|never|who|why|did)\b|n[’']t\b/i;
/** 바로 뒤나 다음 문장에서 거둔 말('아니다 취소'). */
const TAKEN_BACK = /^[ .,!~…]*(?:(?:아|음|그냥|방금|이거|이건|그거|그건|아까|아직은?|지금은|[이그] 말은?)[ ,.!]+)*(?:아니|아냐|그대로|잠깐|취소|하지 ?(?:마|말)|다시 ?생각|안 ?(?:바|할)|못 ?바|없던|(?:no|wait|cancel|never ?mind|scratch|actually,? no|just kidding)\b)|농담|거짓말|바꾸지 ?(?:마|말)|never ?mind|just kidding|scratch that|\bcancel (?:that|it)\b/i;

/** i 번째 문장에 있는, 적어 둔 것을 바꾸라는 말의 자리. */
export function changeIn(sentences: readonly Sentence[], i: number): Range | null {
  const sentence = sentences[i]!, flat = flatten(sentence.text), { t } = flat;
  if (/\?\s*$/.test(t.slice(-3)) && !/(?:줄래|주시겠어|주실래)요? ?\? ?$/.test(t.slice(-12))) return null;
  const found = [CHANGE, CHANGE_ENGLISH].flatMap(words => [...t.matchAll(words)].map(match => ({ words, start: match.index, end: match.index + match[0].length })));
  const change = found.find(({ words, start, end }) => {
    const head = t.slice(Math.max(0, start - 200), start);
    return !SUPPOSED.test(head) && (words === CHANGE || HEAD.test(head)) && !QUOTED.test(t.slice(end, end + 20)) && !TAKEN_BACK.test(t.slice(end, end + 200));
  });
  if (!change || sentences.slice(i + 1).some(next => TAKEN_BACK.test(flatten(next.text.slice(0, 400)).t))) return null;
  return { start: sentence.start + flat.at(change.start), end: sentence.start + flat.at(change.end - 1) + 1 };
}
