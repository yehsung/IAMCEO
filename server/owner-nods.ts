// 0.4.0: 대표 글이 맞장구뿐인가('응', '고마워', '괜찮아'). 비서가 먼저 건 말(브리핑·제안)에 대한 짧은 답을 결재 답이나 기억의 근거와 가를 때 쓴다.
// 글 전체가 아래 낱말로만 되어 있을 때만 값을 준다. '보고는 짧게 해 줘', '추천대로 해', '응 그런데 색은 바꿔 줘'는 대표가 제 말로 쓴 것이라 null 이다.

export type Nod = "yes" | "no" | "thanks";

// 부호·빈칸·그림문자를 떼고 소문자로 맞춘 글과 견준다. 긴 낱말부터 본다.
const YO = ["", "요"] as const;
const WORDS: readonly (readonly [Nod | null, readonly string[]])[] = [
  ["yes", ["응", "으응", "엉", "웅", "어", "네", "넵", "넹", "넴", "네네", "예", "옙", "옛", "ㅇ", "ㅇㅇ", "ㅇㅋ", "오케이", "오키", "오케", "콜", "ㄱㄱ", "ㄱ", "고고",
    ...YO.flatMap(yo => [`좋아${yo}`, `좋지${yo}`, `좋네${yo}`, `그래${yo}`, `맞아${yo}`, `그렇게해${yo}`, `그렇게해줘${yo}`, `그렇게하자${yo}`, `그러자${yo}`, `해줘${yo}`, `해${yo}`, `부탁해${yo}`]),
    "좋습니다", "그렇게해주세요", "그렇게하세요", "그렇게합시다", "그럽시다", "그러세요", "그럼요", "해주세요", "부탁합니다", "부탁드려요", "맞습니다",
    "ok", "okay", "yes", "yep", "yeah", "yup", "sure", "goahead", "doit", "soundsgood", "please"]],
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

function kindsOf(said: string): Nod[] | null {
  // dead[i]: 여기서부터는 끝까지 나눌 수 없다. 같은 자리를 두 번 보지 않는다.
  const dead = new Set<number>();
  const from = (at: number): Nod[] | null => {
    if (at === said.length) return [];
    if (dead.has(at)) return null;
    for (const [word, kind] of TOKENS) {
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
