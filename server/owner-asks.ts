// 대표 글을 비서에게 넣을 때 서버가 덧붙이는 한 줄: 영어로 쓴 글이면 영어로 답하라는 것, 비밀 값을 불러 달라는 글이면 값을 적지 말라는 것.
// 비밀을 알아보는 이름과 값의 모양은 said-secrets.ts 에 있다. 여기서는 '값을 달라'는 말만 본다.
import type { Delivery, Member, Message } from "../shared/types.ts";
import { hideSecrets } from "./said-secrets.ts";
import { MASK } from "./secret-mask.ts";
import { isOwnerChat } from "./secretary-conversation.ts";
import { shortEnglish, writesEnglish } from "./talk-lang.ts";
import type { Store } from "./store.ts";
export { writesEnglish } from "./talk-lang.ts";

const SECRET_KO = "(?:비밀\\s?번호|비번|패스워드|암호|인증\\s?(?:번호|코드)|보안\\s?(?:번호|코드)|시크릿(?:\\s?키)?|토큰|(?:결제|비밀|라이브|서비스|개인|접근|액세스|인증|웹훅|연동|암호화|서명|라이선스|api|secret|private|access)(?:\\s?(?:연동|서비스|비밀|시크릿|라이브|인증|관리자))?\\s?[-_]?\\s?(?:키|열쇠)|(?<![가-힣])키(?=\\s?값)|(?:로그인|접속|계정)\\s?(?:비번|비밀\\s?번호|암호)|(?:api|secret|private|access)[\\s_-]?key)";
/** 이름 바로 뒤에 '알려 줘'나 '뭐야'가 온다. 화면이나 기능을 말하면('비밀번호 입력칸 보여 줘', '비밀번호 보여 주는 버튼') 사이에 다른 말이 끼거나 말끝이 다르다. */
const ASK_KO = new RegExp(`${SECRET_KO}\\s*(?:값|번호)?\\s*(?:이|가|은|는|을|를|도|만)?\\s*(?:(?:좀|그대로|여기(?:에|다)?|다시|한번|전부|다|그냥|빨리|나한테|채팅에|대화에)\\s*)*(?:(?:알려|불러|보여|말해|적어|써|읽어|찍어|붙여|보내|꺼내|복사해)\\s?(?:줘|주세요|주라|줄래|줄\\s?수|봐|달라|주시)|(?:뭐|무엇|뭔|몇\\s?번)(?:야|지|예요|에요|였|더라|이야|이에요|인가|인지))`, "iu");
/** '토큰이 뭐야?'는 뜻을 묻는 말이다. */
const MEANING = /(?:토큰|시크릿|키|key)\s*(?:이|가|은|는)?\s*(?:뭐|무엇)(?:야|예요|에요|지)/iu;
const SECRET_EN = "(?:password|passcode|passwd|(?:api|secret|private|access|payment)[\\s_-]?(?:secret[\\s_-]?)?key|(?:access|auth|api)[\\s_-]?token|credentials)";
const ASK_EN = new RegExp(`\\b(?:what(?:['’]?s| is| was)|tell me|give me|show me|read me|send me|paste|type out)\\s+(?:me\\s+)?(?:the|our|my|your|that)?\\s*(?:[a-z]+\\s+){0,3}?${SECRET_EN}\\b(?!\\s+(?:page|screen|field|form|rule|policy|button|input|reset|length))`, "iu");
/** 비밀 값을 대화에 적어 달라는 말인가. */
export const asksSecretValue = (text: string): boolean => { const said = text.normalize("NFC"); return ASK_KO.test(said) && !MEANING.test(said) || ASK_EN.test(said); };

const NOTE = "\n[서버가 붙임, 대표 말 아님] ";
/** 비서에게 가는 대표 글 끝에 붙일 줄. 붙일 것이 없으면 빈 글이다. */
export function askLines(store: Store, member: Pick<Member, "id">, message: Message): string {
  if (message.targetMemberId || store.getMember(member.id)?.kind !== "secretary") return "";
  return (speaksEnglish(store, message) ? `${NOTE}대표가 영어로 썼다. 붙여 넣은 오류나 남의 글이 아니라 대표가 한 말이면 영어로 답한다.` : "")
    + (asksSecretValue(message.body) ? `${NOTE}비밀 값을 달라는 말이면 값은 대화에 적지 않는다. 대화에는 적지 않는다고 하고 어디서 볼 수 있는지를 알려 준다. 어디인지 모르면 값이 아니라 그 자리만 찾아 달라고 PM에게 넘긴다.` : "");
}
/** PM 에게 넘기는 요청의 근거 글 가운데 비밀 값을 달라는 것이 있으면 붙일 줄. */
export const secretRequestLine = (sources: readonly Pick<Message, "body">[]): string =>
  sources.some(m => asksSecretValue(m.body)) ? `${NOTE}비밀 값이 든 부탁이다. 보고, 결재, 자료, 대화 어디에도 값을 적지 않는다. 어디서 볼 수 있는지(화면이나 파일의 이름)만 알린다.` : "";

/** 짧은 맞장구는 대표가 바로 앞에 쓴 글이 영어였을 때만 영어 대화로 본다. */
function speaksEnglish(store: Store, message: Message): boolean {
  if (writesEnglish(message.body)) return true;
  if (!shortEnglish(message.body)) return false;
  const before = store.db.query<{ body: string }, [string, string, string]>("SELECT body FROM messages WHERE project_id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL AND id <> ? AND at <= ? ORDER BY at DESC, rowid DESC LIMIT 1").get(message.projectId, message.id, message.at);
  return !!before && writesEnglish(before.body);
}

/** 비밀 값을 달라는 글을 받은 턴에 비서가 그래도 값을 적었으면 가린다. 그 밖의 턴의 글은 손대지 않는다. */
export function withoutAskedSecret(store: Pick<Store, "getMessage">, deliveries: readonly Delivery[], text: string): string {
  const asked = deliveries.some(d => isOwnerChat(d) && asksSecretValue(store.getMessage(d.refId!)?.body ?? ""));
  return asked ? hideValues(text) : text;
}
/** 값이 아니라 값을 두고 하는 말: 'not the password itself', "I can't share the password directly". */
const NOT_A_VALUE = /^(?:itself|themselves|values?|directly|anywhere|either|instead|yourself|myself|safely|securely|privately|though|because|unless|until|since|when|where|with|without|from|into)$/i;
/** hideSecrets 로 가리되, 값이 아닌 말까지 가렸으면 그 자리만 되돌린다. */
function hideValues(text: string): string {
  const said = text.normalize("NFC"), parts = hideSecrets(said).split(MASK);
  let out = parts[0]!, at = out.length;
  if (!said.startsWith(out)) return parts.join(MASK);
  for (const [i, part] of parts.slice(1).entries()) {
    // 마지막 토막은 글 끝에서, 나머지는 바로 뒤에서 찾는다. 자리를 맞출 수 없으면 가린 그대로 둔다.
    const next = i === parts.length - 2 ? said.length - part.length : said.indexOf(part, at + 1);
    if (!part && i < parts.length - 2 || next < at || !said.startsWith(part, next)) return parts.join(MASK);
    const value = said.slice(at, next);
    out += (NOT_A_VALUE.test(value) ? value : MASK) + part;
    at = next + part.length;
  }
  return out;
}
