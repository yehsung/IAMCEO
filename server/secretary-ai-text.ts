// 비서 AI 자동 전환이 대표 대화에 올리는 비서의 글과, 사용 한도 카드의 선택지 글. 언제 올릴지는 secretary-auto-switch.ts 가 정한다.
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import { CLI_INFO, type CliProvider, type MessageSecretaryAi } from "../shared/types.ts";

/** 비서가 대표에게 말한 글만 고르는 SQL 조각. 자동 전환의 글은 서버가 비서의 이름으로 올린 안내라 답도 소식도 아니다. */
export const NOT_AI_NOTICE = "secretary_ai_json IS NULL";

const COMPANY: Record<CliProvider, string> = { claude: "Anthropic", codex: "OpenAI", gemini: "Google" };

export type AiNotice = "switched" | "returned" | "extended" | "went_back" | "kept" | "ask" | "waited" | "soon" | "all_limited" | "unavailable" | "unopened" | "drained" | "relapsed" | "covered" | "typed";
/** 앞은 풀리는 때를 알 때, 뒤는 모를 때. */
const CODES = {
  switched: ["chat.secretary_ai_switched_at", "chat.secretary_ai_switched"],
  returned: ["chat.secretary_ai_returned", "chat.secretary_ai_returned"],
  extended: ["chat.secretary_ai_extended_at", "chat.secretary_ai_extended"],
  went_back: ["chat.secretary_ai_went_back_at", "chat.secretary_ai_went_back"],
  kept: ["chat.secretary_ai_kept", "chat.secretary_ai_kept"],
  ask: ["chat.secretary_ai_ask_at", "chat.secretary_ai_ask"],
  ask_many: ["chat.secretary_ai_ask_many_at", "chat.secretary_ai_ask_many"],
  waited: ["chat.secretary_ai_waited_at", "chat.secretary_ai_waited"],
  soon: ["chat.secretary_ai_soon", "chat.secretary_ai_soon"],
  all_limited: ["chat.secretary_ai_all_limited_at", "chat.secretary_ai_all_limited"],
  unavailable: ["chat.secretary_ai_unavailable_at", "chat.secretary_ai_unavailable"],
  unopened: ["chat.secretary_ai_unopened_at", "chat.secretary_ai_unopened"],
  drained: ["chat.secretary_ai_drained_at", "chat.secretary_ai_drained"],
  relapsed: ["chat.secretary_ai_relapsed_at", "chat.secretary_ai_relapsed"],
  covered: ["chat.secretary_ai_covered", "chat.secretary_ai_covered"],
  typed: ["chat.secretary_ai_typed", "chat.secretary_ai_typed"],
} as const;

/** 알림이 가를 때 쓰는 이름. note 는 어느 기기에도 알리지 않는 글이다. */
export const NOTICE_EVENT: Record<AiNotice, MessageSecretaryAi["event"]> = {
  switched: "switched", returned: "returned", ask: "ask", all_limited: "stuck", unavailable: "stuck", unopened: "stuck", drained: "stuck", covered: "stuck", typed: "stuck", relapsed: "switched",
  extended: "note", went_back: "note", kept: "note", waited: "note", soon: "note",
};

export function aiNoticeText(notice: AiNotice, about: { from: CliProvider; to: CliProvider | null; resetsAt: string | null; choices?: readonly CliProvider[] }): ServerTextRef {
  const { from, resetsAt } = about, to = about.to ?? about.choices?.[0] ?? null;
  const [known, unknown] = CODES[notice === "ask" && (about.choices?.length ?? 0) > 1 ? "ask_many" : notice];
  const timed = resetsAt !== null && Number.isFinite(Date.parse(resetsAt));
  return textRef(timed ? known : unknown, {
    from: CLI_INFO[from].short,
    ...(to ? { to: CLI_INFO[to].short, company: COMPANY[to] } : {}),
    ...(timed ? { at: { at: resetsAt } } : {}),
  });
}

/** 사용 한도 카드에서 비서만 다른 AI 로 답하게 하는 선택지. 뒤가 @ 로 시작해 진짜 모델 이름과 섞이지 않는다. 옛 앱도 `model:` 로 시작하는 선택지는 그리고 보낸다. */
export const ANSWER_PREFIX = "model:@";
export const WAIT_CHOICE = "model:@wait";
export const answerChoices = (choices: readonly CliProvider[]): { k: string; label: ServerTextRef }[] => [
  ...choices.map(cli => ({ k: `${ANSWER_PREFIX}${cli}`, label: textRef("card.usage_limit.option_answer", { cli: CLI_INFO[cli].short }) })),
  { k: WAIT_CHOICE, label: textRef("card.usage_limit.option_wait") },
];
