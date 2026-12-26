// 0.5.0: CLI 의 오류 글이 '이 계정은 그 모델을 쓸 수 없다'는 뜻인가. 실행기와 서버가 같은 판정을 쓴다.
//
// 실제 글(Codex 0.180.0): The 'gpt-…' model is not supported when using Codex with a ChatGPT account.
// Claude Code: There's an issue with the selected model (…). It may not exist or you may not have access to it. / model_not_found
// Gemini: models/… is not found for API version …, or is not supported for generateContent
//
// '쓸 수 없다'의 주어가 모델일 때만이다. 모델에 건 값·기능(생각 깊이, 그림 넣기 등)을 못 쓴다는 글, 다른 것이 없다는 글에 model 이라는 말이 든 것은
// 모델을 바꿀 일이 아니다. 놓치면 예전처럼 오류를 알리고 멈추지만, 잘못 읽으면 멀쩡한 모델을 바꾼다.

/** model 바로 뒤에 오는 이름: 따옴표나 괄호로 싼 것, models/ 나 model: 에 붙은 것, 숫자·-·/ 가 든 낱말, 아는 이름으로 시작하는 표시 이름. 보통 낱말(model provider, model file)은 이름이 아니다. */
const NAME = String.raw`(?:(?<=[/:]\s?)[^\s"',]+|["'\x60(][^"'\x60()\n]{1,80}["'\x60)]|(?=[\w.:/@-]*[\d/-])[\w.:/@-]+|(?:claude|gemini|gpt|opus|sonnet|haiku|fable)\b[\w. -]{0,40}?)`;
const GONE = String.raw`(?:(?:is|was|are|does|do|has|could)?\s*(?:currently\s+)?(?:not|n['’]t)\s+(?:yet\s+|been\s+|be\s+)?(?:supported|found|exist|available)|(?:is\s+|are\s+)?no longer (?:available|supported|exists?)|(?:has|have)\s+been (?:retired|deprecated))`;
const REFUSED = [
  new RegExp(String.raw`\bmodels?\b["'\x60]?[\s:/,]*${NAME}?[\s,]*${GONE}\b(?! (?:with|for) (?:the |this |your )?(?:\w+ )?(?:images?|audio|video|files?|tools?|functions?|reasoning|effort|thinking|parameters?)\b)`, "i"),
  /\bissue with the selected model\b/i,
  /\bmodel_not_(?:found|supported|available)\b/i,
  /(?:not|n['’]t) have access to (?:the |this )?(?:\S+ )?models?\b/i,
  /\bmodels?\b.{0,80}requires a newer version of Codex/is,
  /\bnot_found_error\b.{0,80}\bmodel:/is,
  // Claude Code: Claude Opus is not available with the Claude Pro plan.
  /\b(?:opus|sonnet|haiku|fable|gpt-[\w.-]+|gemini-[\w.-]+)\b.{0,40}not available (?:with|on|for|in) .{0,40}\bplan\b/is,
];
/** 잠깐 뒤 다시 하면 되는 것(붐빔·용량)은 거절이 아니다. */
const PASSING = /temporar|capacity|overloaded|high demand|try again (?:later|shortly|in\b)/i;

export function modelRefused(text: string | null | undefined): boolean {
  return !!text && !PASSING.test(text) && REFUSED.some(rule => rule.test(text));
}

/** 거절한 글에 적힌 모델 이름(따옴표로 싼 것만). 없으면 null. */
export function refusedModelName(text: string): string | null {
  const found = /["'`]([\w.:/@-]+)["'`]\s+model\b|\bmodel\s+["'`]([\w.:/@-]+)["'`]/i.exec(text);
  return found?.[1] ?? found?.[2] ?? null;
}
