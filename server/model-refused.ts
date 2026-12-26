// 0.5.0: CLI 의 오류 글이 '이 계정은 그 모델을 쓸 수 없다'는 뜻인가. 실행기와 서버가 같은 판정을 쓴다.
//
// 실제 글(Codex 0.180.0): The 'gpt-…' model is not supported when using Codex with a ChatGPT account.
// Claude Code: There's an issue with the selected model (…). It may not exist or you may not have access to it. / model_not_found
// Gemini: models/… is not found for API version …, or is not supported for generateContent

const REFUSED = [
  /\bmodels?\b.{0,160}?(?:not supported|not found|not exist|not have access|not available|no longer available|been (?:retired|deprecated))/is,
  /\bmodel_not_(?:found|supported|available)\b/i,
  /(?:not have access to|not supported|not available).{0,40}\bmodels?\b/is,
  /\bmodels?\b.{0,80}requires a newer version of Codex/is,
  /\bnot_found_error\b.{0,80}\bmodel:/is,
  // Claude Code: Claude Opus is not available with the Claude Pro plan.
  /\b(?:opus|sonnet|haiku|fable|gpt-[\w.-]+|gemini-[\w.-]+)\b.{0,40}not available (?:with|on|for|in) .{0,40}\bplan\b/is,
];
/** 잠깐 뒤 다시 하면 되는 것(붐빔·용량)은 거절이 아니다. */
const PASSING = /temporar|capacity|overloaded|high demand|try again (?:later|shortly|in\b)/i;
/** 모델이 아니라 그 모델에 건 기능·값을 못 쓴다는 글(예: this model does not support image input). 모델을 바꿀 일이 아니다. */
const FEATURE = /\b(?:parameters?|tools?|images?|audio|video|files?|reasoning|effort|context|temperature|function|feature|beta)\b[^.]{0,60}(?:not supported|not available|not found)/i;

export function modelRefused(text: string | null | undefined): boolean {
  return !!text && !PASSING.test(text) && !FEATURE.test(text) && REFUSED.some(rule => rule.test(text));
}
