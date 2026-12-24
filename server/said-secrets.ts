// 0.4.0: 말로 적은 비밀번호. 모양으로 알아보는 것(secret-mask.ts)은 '비번 qwer1234!'나 '비밀번호는 sunflower' 같은 한국어 말을 지나친다.
// 두 곳에서 쓴다: 기억에 적지 않기(hasSecret)와, 지난 글을 비서에게 다시 실을 때 값만 가리기(hideSecrets). 전화번호와 계좌번호는 비밀로 치지 않는다.
import { MASK, redactSecrets } from "./secret-mask.ts";

/** 비밀번호라고 말하고 값까지 적은 것. */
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
export const hasSecret = (text: string): boolean => redactSecrets(text) !== text || SAID_SECRET.test(text) || namesSecret(text);

// ---- 값만 가리기 ----
const NAMES = "(?:비밀\\s*번호|비번|패스워드|암호|인증\\s*번호|열쇠|토큰|password|passcode|passwd|api[\\s_-]*key|secret|token|\\bpin\\b)";
const CHAR = "[A-Za-z0-9!@#$%^&*_-]";
const AFTER = new RegExp(`(${NAMES}[^\\n]{0,20}?)((?<!${CHAR})(?=${CHAR}*\\d)${CHAR}{4,})`, "giu");
/** 값을 먼저 말한 꼴: 'qwer1234가 비번이야', 'qwer1234!로 비번 바꿨어'. */
const BEFORE = new RegExp(`((?<!${CHAR})(?=${CHAR}*\\d)${CHAR}{4,})(?=\\s?(?:이|가|은|는|로|으로|라고|이라고)?\\s*(?:새|바뀐|임시|관리자)?\\s*${NAMES})`, "giu");
/** 숫자가 없는 영문 값: '비밀번호를 sunflower로 바꿔 줘', '와이파이 비번 hello-world'. 우리말로 이어지는 낱말('비번 reset 화면')은 두고, 값으로 끝나는 꼴만 본다. */
const LATIN = new RegExp(`((?:비밀\\s*번호|비번|패스워드|암호)(?:를|을)?\\s+)([A-Za-z]${CHAR}{3,})(?=\\s?(?:으?로\\s|이?야|이?에요|예요|입니다)|[.!?。,]?\\s*(?:\\n|$))`, "gu");
/** 비밀번호의 값일 리 없는 것: 날짜. 토큰은 쓴 양을 말할 때가 많아 숫자뿐이면 둔다('토큰 40000개'). */
const notValue = (name: string, value: string): boolean => /^(?:19|20)\d\d-\d\d?-\d\d?$/.test(value) || /^(?:토큰|token)/i.test(name) && /^[\d_-]+$/.test(value);

/** 비밀 값을 가린 글. 자르기 전의 글에 쓴다(자른 값은 모양이 달라져 지나친다). */
export function hideSecrets(text: string): string {
  let out = redactSecrets(text.normalize("NFC"));
  // 한 번에 하나씩 바뀌므로('비번은 a1b2, 예전 것은 c3d4') 더 바뀌지 않을 때까지 한다.
  for (let i = 0; i < 8; i++) {
    const next = out.replace(AFTER, (all, before: string, value: string) => notValue(before, value) ? all : `${before}${MASK}`).replace(BEFORE, value => /^(?:19|20)\d\d(?:-\d\d?-\d\d?)?$/.test(value) ? value : MASK);
    if (next === out) break;
    out = next;
  }
  // 숫자가 없는 값은 어디까지인지 알 수 없어 문장 끝까지 가린다.
  out = out.replace(LATIN, `$1${MASK}`);
  let done = "", from = 0;
  for (const found of out.matchAll(NAMED_SECRET)) {
    const at = found.index + found[0].length, rest = found[1] ?? "", said = rest.replace(LEAD, "");
    // 토큰과 열쇠는 비밀이 아닌 뜻으로도 많이 쓴다('토큰이 모자라서'): 우리말이 이어지면 값이 아니다.
    if (at < from || NOT_VALUE.test(said.trim()) || said.startsWith(MASK) || /^(?:토큰|열쇠|secret|token)/i.test(found[0]) && /^[가-힣]/.test(said)) continue;
    done += out.slice(from, at + rest.length - said.length) + MASK;
    from = at + rest.length - said.length + /^.*?(?=[.!?。,]?\s*$|[.!?。,]\s)/.exec(said)![0].length;
  }
  return done + out.slice(from);
}
