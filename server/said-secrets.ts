// 0.4.0: 말로 적은 비밀번호. 모양으로 알아보는 것(secret-mask.ts)은 '비번 qwer1234!'나 '비밀번호는 sunflower' 같은 한국어 말을 지나친다.
// 두 곳에서 쓴다: 기억에 적지 않기(hasSecret)와, 지난 글을 비서에게 다시 실을 때 값만 가리기(hideSecrets). 이름 목록은 하나다: 가리는 것은 늘 적지도 않는다.
// 전화번호와 계좌번호는 비밀로 치지 않는다.
// 알아보지 못하는 것: 이름을 말하지 않은 값('admin/qwer1234'), 칸 나눔이 없어진 표(HTML 에서 뽑은 글, 쉼표로 나눈 글. mentionsPassword 로 거른다), 토씨 없이 이은 두 글자 이하나 두 낱말 이상의 한글 값('암호 파란 하늘').
import { MASK, redactSecrets } from "./secret-mask.ts";

// ---- 이름 ----
const PW = "(?<![A-Za-z])pwd?(?![A-Za-z])", ENGLISH = "password|passcode|passwd";
/** 비밀번호. '비 번 은', '비 밀 번 호'처럼 띄어 쓴 것도 본다('준비 번호'와 '비 번개'는 아니다). */
const PASS_WORD = "비\\s?밀\\s*번\\s?호|비번|(?<![가-힣])비 번(?=\\s|[은는이가을를도]|[:=：]|$)|패스워드|암호";
const PASS = `${PASS_WORD}|${ENGLISH}|${PW}`;
/** 받은 숫자를 옮겨 적는 것. */
const CODE = "인증\\s*(?:번호|코드)|보안\\s*(?:번호|코드)|(?<![A-Za-z])otp(?![A-Za-z])|(?:verification|security)\\s+code";
/** 비밀이 아닌 뜻으로도 많이 쓰는 것('토큰이 모자라서'). */
const KEY = "열쇠|토큰|api[\\s_-]*key|secret|token|\\bpin\\b";
const NAMES = `(?:${PASS}|${CODE}|${KEY})`;

// ---- 숫자가 든 값 ----
const CHAR = "[A-Za-z0-9!@#$%^&*_-]";
/** 숫자 넷 이상(빈칸이나 줄표 하나로 나뉜 것도 하나다. '2026년', '40000개'처럼 세는 말이 붙으면 아니다), 숫자가 섞인 넉 자 이상, 한 자씩 띄어 쓴 것. */
const COUNTER = "(?:년|줄|개|건|명|회|자리|원(?!래))";
const VALUE = `(?<!${CHAR})(?:(?=(?:\\d[ -]?){4})\\d+(?:[ -]\\d+)*(?!${CHAR}|${COUNTER})|(?=${CHAR}*\\d)(?!\\d+${COUNTER})${CHAR}{4,}|(?=(?:${CHAR} )*\\d)(?:${CHAR} ){3,}${CHAR}(?!${CHAR}))`;
const AFTER = new RegExp(`(${NAMES}[^\\n]{0,20}?)(${VALUE})`, "giu");
/** 값을 먼저 말한 꼴: 'qwer1234가 비번이야', 'qwer1234!로 비번 바꿨어'. */
const BEFORE = new RegExp(`(${VALUE})(?=\\s?(?:이|가|은|는|로|으로|라고|이라고)?\\s*(?:새|바뀐|임시|관리자)?\\s*(${NAMES}))`, "giu");
/** 기억에 적을 때는 이름 가까이에 숫자가 섞인 말이 있기만 해도 적지 않는다. 인증번호와 OTP 는 기능 이름으로도 자주 쓰고 값이 늘 숫자라 가려지는 것만 거절한다. */
const NEAR = new RegExp(`(?:${PASS}|${KEY})[^\\n]{0,20}?(?=${CHAR}*\\d)${CHAR}{4,}`, "i");
const ANY = new RegExp(NAMES, "iu");
/**
 * 이 서버의 접속 코드(config.ts 의 CODE_ALPHABET 열여섯 자, 넷씩 띄어 쓴 것도). 이름은 기능을 말할 때도 쓰므로('접속 코드를 어디서 봐?') 코드 모양이 있을 때만 가린다.
 */
const ACCESS_NAME = "(?:접속\\s*(?:코드|번호|키)|access[\\s_-]*(?:code|key))", ACCESS_VALUE = "(?<![A-Za-z0-9])(?:[2-9a-km-np-z]{4}[ -]?){3}[2-9a-km-np-z]{4}(?![A-Za-z0-9])";
const ACCESS_AFTER = new RegExp(`(${ACCESS_NAME}[^\\n]{0,20}?)${ACCESS_VALUE}`, "giu"), ACCESS_BEFORE = new RegExp(`${ACCESS_VALUE}(?=[^\\n]{0,8}?${ACCESS_NAME})`, "giu");
/** 띄어 쓴 꼴은 숫자가 있을 때만 코드로 본다(영어 네 글자 낱말이 이어진 것이 아니다). */
const isCode = (value: string): boolean => !/[ -]/.test(value) || /\d/.test(value);
export function hideAccessCode(text: string): string {
  if (!/접속|access/i.test(text)) return text;
  return text.replace(ACCESS_AFTER, (all, before: string) => isCode(all.slice(before.length)) ? before + MASK : all).replace(ACCESS_BEFORE, value => isCode(value) ? MASK : value);
}
const DATE = /^(?:19|20)\d\d-\d\d?-\d\d?(?: \d\d?)?$/, PHONE = /^0\d{1,2}[ -]?\d{3,4}[ -]?\d{4}$/, IS_CODE = new RegExp(`^(?:${CODE})`, "iu");
/** 비밀번호의 값일 리 없는 것: 날짜, 번호를 받을 전화. 토큰은 쓴 양을 말할 때가 많아 숫자뿐이면 둔다('토큰 40000개'). */
const notValue = (name: string, value: string): boolean => DATE.test(value) || IS_CODE.test(name) && PHONE.test(value) || /^(?:토큰|token)/i.test(name) && /^[\d _-]+$/.test(value);

// ---- 숫자가 없는 값 ----
/** '비밀번호는 sunflower', '비번은 해바라기꽃이야', 'password: …'. 이름 뒤에 토씨나 부호가 오고 값이 이어지는 꼴이다. */
const NAMED = new RegExp(`(?:${PASS_WORD}|열쇠|토큰|\\b(?:${ENGLISH}|api[\\s_-]*key|secret|token|pin)\\b|${PW})\\s*(?:(?:은|는|이|가)(?=[\\sA-Za-z])|[:=：]|\\bis\\b)\\s*(?=([^\\n]*))`, "giu");
/** 값이 아니라 어떻게 하라거나 어떻다는 말. 앞의 꾸밈말은 떼고 본다. 모르는 말은 값으로 본다(적지 않는 쪽으로 틀린다). */
const LEAD = /^(?:(?:늘|항상|언제나|매번|앞으로도?|절대로?|꼭|보통|주로|원래|평소에?|좀|너무|아주|다|모두|나는|나한테|내가|제가|네가|always|never|usually|really|too|very)\s+)+/i;
const NOT_VALUE = new RegExp([
  "^$|^[가-힣]+(?:게|대로|말고|대신|없이|마다|때)(?:\\s|$)",
  "^(?:적(?:지|어|는|게)|쓰(?:지|는|고)|써\\s|보(?:여|이)|말(?:하|해|로)|묻(?:지|는)|물어|알(?:려|리)|바(?:꾸|꿔)|가(?:려|리)|숨(?:기|겨)|저장|기억|관리|(?:다시|직접|따로|한\\s*번|안|못|더|덜)\\s|없|있|싫|좋(?:아|은|다)|귀찮|어려|어렵|헷갈|중요|필요|많(?:이|아|은)|아(?:끼|껴)|되|화면(?:에|으)|메모(?:에|하)|채팅(?:에|으)|대화(?:에|로))",
  "^(?:not|should|must|shouldn'?t|important|annoying|required|needed|hard|something|never|always)\\b",
].join("|"), "i");
/** 토씨 없이 이은 영문: '비밀번호를 sunflower로 바꿔 줘', '와이파이 비번 hello-world', 'password hunter'. 우리말로 띄어 이어지는 낱말('비번 reset 화면')은 두고, 토씨가 붙거나 값으로 끝나는 꼴만 본다. */
const LATIN = new RegExp(`((?:${PASS})(?:를|을)?\\s+)([A-Za-z]${CHAR}{3,})(?=\\s?(?:으?로\\s|이?야|이?에요|예요|입니다)|(?:이랑|랑|와|과|하고|인|라고|이라고|[을를이가은는도고])(?![가-힣])|[.!?。,]?\\s*(?:\\n|$))`, "giu");
/** 비밀번호 화면이나 기능, 비밀번호를 맡기는 서비스를 말하는 영문 낱말. */
const PLAIN_LATIN = /^(?:re-?set|change|policy|rules?|field|input|page|screen|form|log-?in|sign-?in|manager|hash|length|check|validation|prompt|dialog|modal|popup|button|label|text|error|recovery|hint|generator|strength|settings?|update|sync|vault|keychain|feature|flow|e-?mail|link|code|token|option|file|protect(?:ion)?|autofill|please|again|later|today|tomorrow|here|there|also|thanks?|sorry|github|google|firebase|apple|icloud|bitwarden|chrome|safari|slack|notion|touch|face|[a-z]+(?:ed|ing))$/i;
/** 토씨 없이 이은 한글 한 낱말: '암호 해바라기', '비번 무지개야 기억해 줘'. 세 글자부터, 글이 끝나거나 적어 달라는 말이 이어질 때만 본다. */
const HANGUL = new RegExp(`((?:${PASS})\\s+)([가-힣]{3,}?)(?=(?:이?야|이?에요|예요|입니다)?[.!?。]*\\s*(?:\\n|$|기억|적어|외워))`, "giu");
/** 비밀번호를 두고 하는 말: 풀이말로 끝나거나 화면·기능의 이름이다. */
const PLAIN_HANGUL = /(?:[어아해줘요지고서면니까나네다라자게함됨음임중데래대죠군걸든며려]|[었았했였됐겠])$|초기화|설정|변경|입력|찾기|바꾸기|만들기|맞추기|보기|보이기|숨기기|넣기|정하기|지우기|적기|쓰기|풀기|잠그기|정책|규칙|화면|페이지|관리|표시|오류|확인|발급|암호|복호|문제|기능|버튼|필드|방식|복구|검사|로그인|가입|저장|길이|목록|파일|문자|숫자|그대로|때문|이야기|얘기|부분|관련|안내|알림|메일|없이|어디|무엇|뭐|언제|누구/;

// ---- 표 ----
/** 칸이 이름으로 끝나면 값은 같은 줄의 뒤 칸이나(머리 줄이면) 그 아래 칸에 있다. '비밀번호 찾기'처럼 다른 말로 끝나면 이름이 아니다. */
const CELL_NAME = new RegExp(`(?:${NAMES})(?:\\s*(?:값|\\d{1,2}))?$`, "iu");
/** 표의 칸에서 비밀 값이 아닌 말: 진행 상태, 자료형, 길이 규칙. */
const PLAIN_CELL = /^(?:완료|진행\s?중|대기|예정|보류|미정|필수|선택|사용(?:\s?안\s?함)?|\d+\s*(?:자|글자|자리)(?:\s*(?:이상|이하|이내|까지)\D*)?|string|text|varchar|number|int(?:eger)?|bool(?:ean)?|required|optional|true|false|null|yes|no|ok|done|todo|n\/a)$/i;
const cellText = (cell: string): string => cell.replace(/[*_`~]+|[(（][^)）]*[)）]/g, "").trim();
function secretCell(name: string, cell: string): boolean {
  const value = cell.trim(), plain = cellText(cell);
  if (!/[\p{L}\p{N}]/u.test(value) || value.includes(MASK) || PLAIN_CELL.test(plain) || NOT_VALUE.test(plain.replace(LEAD, "")) || notValue(name, plain)) return false;
  // 받은 번호는 숫자이고, 토큰과 열쇠는 우리말이 이어지면 값이 아니다.
  return IS_CODE.test(name) ? /\d(?:[ -]?\d){3}/.test(plain) : !/^(?:토큰|열쇠|secret|token)/i.test(name) || !/^[가-힣]/.test(plain);
}
/** 표에 적은 값. 자료의 표는 이름과 값 사이가 칸 나눔(|)이고, 머리 줄에 이름이 있으면 값은 다른 줄에 있다. */
function hideCells(text: string): string {
  const lines = text.split("\n"), cells = (line: string) => line.split(/(?<!\\)\|/), rule = (line: string | undefined) => !!line && line.includes("|") && line.includes("-") && /^[\s|:-]+$/.test(line);
  for (let at = 0; at < lines.length; at++) {
    if (!lines[at]!.includes("|")) continue;
    let end = at;
    while (lines[end + 1]?.includes("|")) end++;
    const ruled = rule(lines[at + 1]), columns = new Map<number, string>();
    if (ruled || lines[at]!.trimStart().startsWith("|")) for (let i = at; i <= end; i++) {
      const row = cells(lines[i]!), last = row.findLastIndex(cell => cell.trim());
      let name: string | null = null;
      for (const [j, cell] of row.entries()) {
        const of: string | undefined = name ?? columns.get(j), named: string | undefined = of ? undefined : CELL_NAME.exec(cellText(cell))?.[0];
        if (of) { if (secretCell(of, cell)) row[j] = cell.replace(cell.trim(), () => MASK); }
        else if (named && i === at && (ruled || j === last)) columns.set(j, named);
        else if (named) name = named;
      }
      lines[i] = row.join("|");
    }
    at = end;
  }
  return lines.join("\n");
}
const PASS_ANY = new RegExp(PASS, "iu");
/** 비밀번호를 말하는 글인가. 칸 나눔이 없어져 어느 것이 값인지 알 수 없는 글을 거를 때 쓴다. */
export const mentionsPassword = (text: string): boolean => PASS_ANY.test(text);

/** 이 글이 비밀번호 같은 것의 값을 말하는가. */
function namesSecret(text: string): boolean {
  return [...text.normalize("NFC").matchAll(NAMED)].some(([, rest = ""]) => !NOT_VALUE.test(rest.trim().replace(LEAD, "")));
}
export const hasSecret = (text: string): boolean => hideSecrets(text) !== text.normalize("NFC") || NEAR.test(text) || namesSecret(text);

/** 비밀 값을 가린 글. 자르기 전의 글에 쓴다(자른 값은 모양이 달라져 지나친다). */
export function hideSecrets(text: string): string {
  let out = hideAccessCode(redactSecrets(text.normalize("NFC")));
  if (!ANY.test(out)) return out;
  if (out.includes("|")) out = hideCells(out);
  // 한 번에 하나씩 바뀌므로('비번은 a1b2, 예전 것은 c3d4') 더 바뀌지 않을 때까지 한다.
  for (let i = 0; i < 8; i++) {
    const next = out.replace(AFTER, (all, before: string, value: string) => notValue(before, value) ? all : `${before}${MASK}`)
      .replace(BEFORE, (value: string, _: string, name: string) => /^(?:19|20)\d\d$/.test(value) || DATE.test(value) || IS_CODE.test(name) && PHONE.test(value) ? value : MASK);
    if (next === out) break;
    out = next;
  }
  // 숫자가 없는 값은 어디까지인지 알 수 없어 문장 끝까지 가린다.
  out = out.replace(LATIN, (all, before: string, value: string) => PLAIN_LATIN.test(value) ? all : `${before}${MASK}`)
    .replace(HANGUL, (all, before: string, value: string) => PLAIN_HANGUL.test(value) ? all : `${before}${MASK}`);
  let done = "", from = 0;
  for (const found of out.matchAll(NAMED)) {
    const at = found.index + found[0].length, rest = found[1] ?? "", said = rest.replace(LEAD, "");
    // 토큰과 열쇠는 비밀이 아닌 뜻으로도 많이 쓴다('토큰이 모자라서'): 우리말이 이어지면 값이 아니다.
    if (at < from || NOT_VALUE.test(said.trim()) || said.startsWith(MASK) || /^(?:토큰|열쇠|secret|token)/i.test(found[0]) && /^[가-힣]/.test(said)) continue;
    done += out.slice(from, at + rest.length - said.length) + MASK;
    from = at + rest.length - said.length + /^.*?(?=[.!?。,]?\s*$|[.!?。,]\s)/.exec(said)![0].length;
  }
  return done + out.slice(from);
}
