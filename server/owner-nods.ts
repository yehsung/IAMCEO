// 0.4.0: 대표 글이 맞장구뿐인가('응', '고마워', '괜찮아'). 비서가 먼저 건 말(브리핑·제안)에 대한 짧은 답을 결재 답이나 기억의 근거와 가를 때 쓴다.
// 글 전체가 아래 낱말로만 되어 있을 때만 값을 준다. '보고는 짧게 해 줘', '추천대로 해', '응 그런데 색은 바꿔 줘'는 대표가 제 말로 쓴 것이라 null 이다.

export type Nod = "yes" | "no" | "thanks";

// 부호·빈칸·그림문자를 떼고 소문자로 맞춘 글과 견준다. 긴 낱말부터 본다.
const YO = ["", "요"] as const;
const WORDS: readonly (readonly [Nod | null, readonly string[]])[] = [
  ["yes", ["응", "으응", "엉", "웅", "어", "네", "넵", "넹", "넴", "네네", "예", "옙", "옛", "ㅇ", "ㅇㅇ", "ㅇㅋ", "오케이", "오키", "오케", "콜", "ㄱㄱ", "ㄱ", "고고",
    ...YO.flatMap(yo => [`좋아${yo}`, `좋지${yo}`, `좋네${yo}`, `그래${yo}`, `맞아${yo}`, `그렇게해${yo}`, `그렇게해줘${yo}`, `그렇게하자${yo}`, `그러자${yo}`, `해줘${yo}`, `해${yo}`, `부탁해${yo}`,
      `진행해${yo}`, `진행해줘${yo}`, `진행하자${yo}`, `승인해${yo}`, `승인해줘${yo}`, `하자${yo}`, `그대로${yo}`, `이대로${yo}`]),
    "진행", "진행해주세요", "진행하세요", "진행합시다", "승인", "승인합니다", "승인할게", "승인할게요", "승인해주세요", "합시다", "하세요",
    "좋습니다", "그렇게해주세요", "그렇게하세요", "그렇게합시다", "그럽시다", "그러세요", "그럼요", "해주세요", "부탁합니다", "부탁드려요", "맞습니다",
    "ok", "okay", "yes", "yep", "yeah", "yup", "sure", "goahead", "doit", "soundsgood", "please", "approve", "approved", "proceed", "goforit", "letsgo", "letsdoit"]],
  ["no", ["아니", "아니야", "아냐", "아니요", "아니오", "아뇨", "노", "노노", "ㄴㄴ",
    ...YO.flatMap(yo => [`괜찮아${yo}`, `됐어${yo}`, `되었어${yo}`, `하지마${yo}`, `싫어${yo}`, `안해도돼${yo}`, `안해도괜찮아${yo}`, `필요없어${yo}`, `안할래${yo}`]),
    "괜찮습니다", "됐습니다", "하지마세요", "하지말아줘", "필요없습니다", "no", "nope", "nothanks", "dont", "nevermind"]],
  ["thanks", [...YO.flatMap(yo => [`고마워${yo}`, `감사해${yo}`, `알겠어${yo}`, `알았어${yo}`, `수고했어${yo}`, `고생했어${yo}`, `잘했어${yo}`, `확인했어${yo}`, `그렇구나${yo}`, `그렇군${yo}`]),
    "고맙습니다", "감사합니다", "감사", "땡큐", "알겠습니다", "알았습니다", "알겠음", "수고", "수고했습니다", "수고하셨습니다", "수고많았어", "수고많았어요", "고생했습니다", "고생하셨습니다", "잘했습니다", "확인했습니다", "굿", "최고", "나이스",
    "thanks", "thankyou", "thx", "gotit", "great", "nice", "good", "cool"]],
  // 혼자서는 뜻이 없고 맞장구 옆에 붙는 말.
  [null, ["아", "오", "와", "음", "흠", "그럼", "일단", "정말", "진짜", "너무", "아주", "많이", "다", "늘", "항상", "very", "much", "so"]],
];
const TOKENS = WORDS.flatMap(([kind, words]) => words.map(word => [word, kind] as const)).sort((a, b) => b[0].length - a[0].length);
/** 이보다 긴 글은 맞장구가 아니다. */
const LONGEST = 40;

const bare = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").replace(/(?<!ㅇ)[ㅋㅎㅠㅜ]+/g, "");

function kindsOf(said: string, tokens: readonly (readonly [string, Nod | null])[] = TOKENS): Nod[] | null {
  // dead[i]: 여기서부터는 끝까지 나눌 수 없다. 같은 자리를 두 번 보지 않는다.
  const dead = new Set<number>();
  const from = (at: number): Nod[] | null => {
    if (at === said.length) return [];
    if (dead.has(at)) return null;
    for (const [word, kind] of tokens) {
      if (!said.startsWith(word, at)) continue;
      const rest = from(at + word.length);
      if (rest) return kind ? [kind, ...rest] : rest;
    }
    dead.add(at);
    return null;
  };
  return from(0);
}

/** 좋다는 맞장구 yes, 됐다는 맞장구 no, 고맙다·알겠다만 있으면 thanks. 다른 말이 섞였으면 null. yes 와 no 가 함께 있으면('네 괜찮아요') 뒤의 것이다. */
export function nodOf(text: string): Nod | null {
  const said = bare(text);
  if (!said) {
    if (!text.trim()) return null;
    return /[👎🙅❌✋]/u.test(text) ? "no" : /[👍👌🙆⭕✅🆗]/u.test(text) ? "yes" : "thanks";
  }
  if (said.length > LONGEST) return null;
  // '확인해 줘'는 시키는 말이라 '확인'은 그것뿐일 때만 맞장구다.
  if (said === "확인") return "thanks";
  const kinds = kindsOf(said);
  return kinds?.length ? kinds.findLast(kind => kind !== "thanks") ?? "thanks" : null;
}

/** 제안에 대한 맞장구. '그대로 해'는 하던 대로 두라는 말일 수 있어 좋다는 답으로 치지 않는다(비서가 글을 읽고 정한다). */
export function nodToOffer(text: string): Nod | null {
  const nod = nodOf(text);
  return nod === "yes" && /[그이]대로/.test(bare(text)) ? null : nod;
}

/** '그렇게 해 줘'처럼 방금 들은 추천을 그대로 받는 말(글 전체). '응'만으로는 무엇에 대한 말인지 모른다. */
const TAKES_IT = /^(?:응|네|예|그래요?|좋아요?)?(?:(?:그렇게|[그이]대로)(?:해요?|해줘요?|해주세요|하세요|하자|진행해요?|진행해줘요?|진행해주세요|진행하자)|진행(?:해요?|해줘요?|해주세요|하세요|하자|합시다)?|승인(?:해요?|해줘요?|해주세요|합니다|할게요?)?|하자|goahead|approved?|proceed)$/;
export const takesIt = (text: string): boolean => nodOf(text) === "yes" && TAKES_IT.test(bare(text));

/** 되묻거나, 미루거나, 다르게 하라는 말. 그렇다는 말과 섞이면 그대로 정한 것이 아니다. */
const HEDGE = /[?？]|근데|그런데|하지만|다만|대신|말고|빼고|아니|아냐|안\s?[돼되해할]|않|못\s?[하해]|싫|바꿔|바꾸|고쳐|수정|나중|보류|잠깐|잠시|기다|멈춰|먼저|까요?\s*[.!]*$|\b(?:but|not|don'?t|instead|except|later|wait|hold|first)\b/i;
/** 그렇다는 말로 시작한다. 뒤가 다른 낱말로 이어지면('네모난', '어디') 아니다. */
const YES_HEAD = /^(?:네|넵|넹|예|응|어|엉|그래|맞아|좋아|ㅇㅇ|ㅇㅋ|오케이|ok(?:ay)?|yes|yep|yeah|sure)요?(?![\p{L}\p{N}])/iu;
/** 정해서 시키는 말로 끝난다('파란 표지로 해 줘'). */
const SETTLES = /(?:해|해\s?줘|줘|하자|가자|할게|결정|확정|진행|처리|주세요|하세요|합시다|갑시다)요?[\s.!~]*$/u;
/**
 * 비서가 어느 결재인지 달아 물은 말에 그렇다고 한 답인가: 맞장구 '응', '네'로 시작하는 단추, '응 파란 걸로 해 줘', 또는 선택지를 짚어 정한 말.
 * 되묻는 말과 단서가 붙은 말은 아니다. options 는 그 결재의 선택지 글이다.
 */
export function saysYes(text: string, choices: readonly string[], options: readonly string[] = []): boolean {
  const said = text.normalize("NFC").trim(), nod = nodOf(said);
  if (nod) return nod === "yes";
  if (Array.from(said).length > LONGEST * 2 || HEDGE.test(said)) return false;
  if (choices.some(c => bare(c) === bare(said))) return YES_HEAD.test(said);
  return YES_HEAD.test(said) || SETTLES.test(said) && pointsTo(said, options);
}

/** 하지 말고 두라는 말('기다려', '시작하지 마'). '나중에'와 '괜찮아'는 무엇을 미루는지 알 수 없어 아니고, '기다리지 말고'는 거꾸로다. */
const WAIT = /기다려(?!\s*(?:도|줄))|기다리(?:세요|고\s*있)|멈춰|보류(?!\s*(?:하지|말))|시작하지\s*(?:마|말)|\b(?:wait|hold|pause)\b/i, NO_WAIT = /\b(?:don'?t|do not|no need to|stop)\s+(?:wait|hold|pause)/i;
export const saysWait = (text: string): boolean => WAIT.test(text.normalize("NFC")) && !NO_WAIT.test(text);

/** 아직 정하지 않았거나 스스로 정하겠다는 말('내가 보고 정할게', '좀 더 생각해 볼게', '아직 모르겠어'). */
const DEFERS = /(?:내가|제가|직접|나중에|다음에|내일|이따가?|더|천천히|곧)[^.!?\n]{0,20}(?:정할|정하(?:겠|려|고\s*싶)|고를|고르(?:겠|려|고\s*싶)|결정할|결정하(?:겠|려|고\s*싶))|생각(?:을|좀|\s)*(?:해\s*볼|할게|중)|고민\s*(?:해|할|좀|중)|아직\s*(?:못\s*(?:정|골)|안\s*(?:정|골)|모르|고민)|\b(?:i'?ll|let me|i want to)\b[^.!?\n]{0,20}\b(?:decide|pick|choose|think)\b|\b(?:not sure yet|haven'?t decided|still thinking)\b/i;
export const defers = (text: string): boolean => DEFERS.test(text.normalize("NFC"));

/** 여럿 가운데 어느 것인지 드러내는 말: 차례, 전부, 추천. */
const WHICH = /추천|번째|첫|둘|모두|전부|마지막|\d|\b(?:first|second|third|last|both|all|every|recommend\w*)\b/i;
/** 어느 것에나 붙는 말의 머리. 제목에 같은 낱말이 있어도 그것을 가리킨 것이 아니다. */
const PLAIN_HEADS: ReadonlySet<string> = new Set(["진행", "그대", "이대", "그렇", "이렇", "하자", "승인", "좋아", "해줘", "해주", "go", "ok"]);
const wordsOf = (text: string): string[] => text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** 이 말이 names(결재 제목·선택지)의 낱말이나 차례를 말해 어느 것인지 드러내는가. 토씨가 붙은 낱말은 앞 두 글자로 견준다. */
export const pointsTo = (text: string, names: readonly string[]): boolean => WHICH.test(text) || namesIt(text, names);
/** 차례나 '추천' 없이, names 의 낱말로만 가리켰는가. except 의 글에도 있는 낱말은 세지 않는다. */
export function namesIt(text: string, names: readonly string[], except = ""): boolean {
  const others = wordsOf(except), targets = names.flatMap(wordsOf).filter(target => !others.some(other => other.slice(0, 2) === target.slice(0, 2)));
  return wordsOf(text).some(word => targets.some(target => {
    if (Array.from(target).length === 1) return word.startsWith(target) && /^(?:|안|번|은|는|이|가|을|를|도|만|로|으로|안으로)$/.test(word.slice(target.length));
    const head = word.slice(0, 2);
    return head.length === 2 && !PLAIN_HEADS.has(head) && (/^[a-z]/.test(word) ? word === target : target.startsWith(head));
  }));
}

/** '그날 다시 말씀드릴까요?'에 "응, 알려 줘", "그날 말해 줘"라고 한 답. 다른 때나 다른 일이 섞이면('아침에 알려 줘') 아니다. */
const TELL = /^(?:응|으응|어|엉|네|넵|예|그래|좋아|ㅇㅇ|ㅇㅋ|요)*(?:그날|그때|다시|꼭|한번|미리말고|잊지않게|까먹지않게)*(?:알려|말해|얘기해|이야기해|말씀해)(?:줘|줘요|주세요|주라|줄래|줄래요)$/;
export const mayAgreeToTell = (text: string): boolean => TELL.test(bare(text));
/** '다시 말해 줘', '한번 말해 줘'만 있으면 방금 글을 다시 설명해 달라는 말일 수 있다. 서버가 정하지 않고 비서가 읽고 정한다. */
export const agreesToTell = (text: string): boolean => mayAgreeToTell(text) && !/^(?:다시|한번)/.test(bare(text));

// ---- 약속 물음의 답에만 쓰는 맞장구 ----
// '다시 말씀드릴까요?'는 알림 하나를 정하는 물음이라 흔한 말을 넓게 받는다. 결재, 제안, 기억의 근거는 위의 것만 쓴다: 여기를 넓혀도 돈, 배포, 삭제의 허락은 넓어지지 않는다.
const each = (stems: readonly string[], ends: readonly string[]): string[] => stems.flatMap(stem => ends.map(end => stem + end));
const GIVE = ["줘", "줘요", "주세요", "주라", "줘라", "주십시오", "주시죠", "주면돼", "주면돼요", "주시면돼요", "줄래", "줄래요", "주면좋겠어", "주면좋겠어요", "주면좋겠다", "주면좋지", "주면좋지요", "주면고맙지", "주면고맙겠어", "주면고맙겠어요", "주면고마워", "주시면좋겠어요", "주시면감사하겠습니다", "주면감사하죠"];
const PROMISE_YES: readonly string[] = [
  ...each(["그래", "그렇게해", "그리해", "해", "알려", "말해", "얘기해", "이야기해", "말씀해", "일러", "챙겨", "예약해", "알림해", "알림잡아", "알림맞춰", "잡아", "상기시켜", "리마인드해"], GIVE),
  "예약해", "예약해요", "예약해둬", "잡아둬", "챙겨둬", "그러면돼", "그러면돼요", "그러죠",
  ...each(["", "그렇게", "그걸로", "그렇게좀", "좀"], ["부탁", "부탁해", "부탁해요", "부탁할게", "부탁할게요", "부탁합니다", "부탁드려", "부탁드려요", "부탁드릴게요", "부탁드립니다"]),
  ...each(["", "그게", "그러면", "그럼", "그편이"], ["좋겠어", "좋겠어요", "좋겠네", "좋겠네요", "좋겠다", "좋겠습니다", "좋지", "좋지요", "좋죠"]),
  "좋은생각", "좋은생각이야", "좋은생각이에요", "좋은생각이네", "좋은생각이네요", "물론", "물론이지", "물론이죠", "물론이에요", "물론입니다", "당연하지", "당연하죠", "당연히",
  "ofcourse", "absolutely", "definitely", "certainly", "perfect", "goodidea", "thatsagoodidea", "soundsgreat", "thatworks", "thatworksforme", "worksforme", "dothat", "pleasedo", "dothatplease", "remindme", "remindmethen", "remindmethatday", "remindmeaboutit",
  "letmeknow", "tellme", "thatdbegreat", "thatwouldbegreat", "thatwouldbenice", "thatdbenice", "thatwouldhelp", "idlikethat", "iwouldlikethat", "idlovethat", "alright", "forsure",
];
/** 답의 뜻을 바꾸지 않는 말. 다른 때나 조건은 여기 없다: '아침에 알려 줘', '시간 되면 알려 줘'는 비서가 읽고 정한다. */
const PROMISE_PLAIN: readonly string[] = ["그날", "그날에", "그때", "그때에", "그럼", "그러면", "꼭", "잊지말고", "잊지않게", "안잊게", "까먹지말고", "까먹지않게", "안까먹게", "잊어버리지않게", "제발", "좀", "나한테", "저한테", "다시", "한번", "한번더", "then", "thatday", "onthatday", "me"];
const PROMISE_TOKENS = [...TOKENS, ...PROMISE_YES.map(word => [word, "yes"] as const), ...PROMISE_PLAIN.map(word => [word, null] as const)].sort((a, b) => b[0].length - a[0].length);
/** 물음표가 붙었어도 부탁하는 말이다. */
const ASKS_KINDLY = /(?:줄래|주실래|주시겠어|줄\s*수\s*있(?:어|나|을까))요?\s*[?？]|\b(?:can|could|would|will) you\b/i;
/**
 * '그날 다시 말씀드릴까요?'에 대한 답. 글 전체가 좋다거나 됐다는 말일 때만 값을 준다. 거절과 좋다는 말이 섞였거나 되묻는 말, 조건이나 다른 때가 붙은 말은 null 이고 비서가 읽고 정한다.
 */
export function promiseNod(text: string): Nod | null {
  if (/[?？]/.test(text) && !ASKS_KINDLY.test(text)) return null;
  const nod = nodToOffer(text);
  if (nod) return nod;
  if (agreesToTell(text)) return "yes";
  const said = bare(text);
  // '다시 말해 줘', '아 다시 말해 줘'는 방금 글을 다시 설명해 달라는 말일 수 있다.
  if (!said || said.length > LONGEST || /^(?:아|오|와|음|흠|좀|제발|진짜|정말|나한테|저한테)*(?:다시|한번)/.test(said) || /[그이]대로/.test(said)) return null;
  const kinds = kindsOf(said, PROMISE_TOKENS);
  return kinds?.includes("yes") && !kinds.includes("no") ? "yes" : null;
}
