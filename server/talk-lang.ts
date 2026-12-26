// 비서가 대표에게 하는 말의 언어. 대표가 방금 영어로만 말했으면 그 일을 확인하는 말도 영어다. 그 밖은 보고 언어를 따른다.
import type { TextLang } from "../shared/server-text.ts";
import { nodOf } from "./owner-nods.ts";
import type { Store } from "./store.ts";

/** 주소, 코드, 파일 이름, 명령처럼 어느 말에나 섞이는 것은 떼고 본다. */
const NOT_WORDS = /https?:\/\/\S+|`[^`]*`|\S*[/\\_@#=]\S*|\b[\w-]+\.[a-z]\w*\b/gi;
/** 영어 문장에만 나오는 말. 명령('npm run build')이나 이름만 적은 글에는 없다. */
const FUNCTION_WORDS = /\b(?:the|a|an|is|are|was|were|am|do|does|did|have|has|had|can|could|will|would|should|what|what['’]?s|how|how['’]?s|when|where|why|who|which|any|my|me|your|you|i|i['’](?:m|ll|ve|d)|it|it['’]?s|this|that|these|those|we|please|on|in|at|for|of|to|and|with|not|don['’]?t|yet|there|let['’]?s|every)\b/i;
/** 영어로 쓴 글인가. 한글이 한 글자라도 있으면 한국어로 말하는 것이다. */
export function writesEnglish(text: string): boolean {
  if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text.normalize("NFC"))) return false;
  const words = text.replace(NOT_WORDS, " ").match(/[a-z][a-z'’-]*/gi) ?? [];
  return words.length >= 2 && FUNCTION_WORDS.test(words.join(" "));
}
/** 짧은 맞장구('Sounds good')는 앞 글의 말을 잇는다. 그 자체로는 어느 말로 하는 대화인지 모른다. */
export const shortEnglish = (text: string): boolean => /[a-z]/i.test(text) && !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text.normalize("NFC")) && (nodOf(text) !== null || (text.match(/[a-z][a-z'’-]*/gi) ?? []).length <= 3);
/** 이 말을 듣고 대표에게 할 말의 언어. */
export const langFor = (store: Pick<Store, "reportLang">, said: string): TextLang => /[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(said) ? "ko" : writesEnglish(said) ? "en" : store.reportLang();
