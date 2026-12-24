// 0.4.0: 비서가 쓸 AI 를 고르는 판정(순수 함수). 설정 저장·세션 띄우기는 orchestrator.ts, 설치·로그인 읽기는 cli-login.ts 가 한다.
//
// - 기본은 Gemini 다. 대표가 아직 AI 를 고르지 않았고 Gemini 가 깔려 있지 않거나 로그인되지 않았을 때만 Claude, 그다음 Codex 로 고른다.
// - 모르는 것(unknown: 읽기가 늦거나 실패)은 못 쓰는 것으로 보지 않는다. Gemini 를 모르면 Gemini 그대로다.
// - 모델도 목록에서 고른다: Claude 는 별칭(늘 지금 판을 가리킨다), Codex 는 그 계정의 모델 목록에 적힌 설명을 본다.
import type { CliProvider, SecretaryAiPick, SecretaryAiState } from "../shared/types.ts";
import type { ModelList } from "./models.ts";
import { SECRETARY_GEMINI_DEFAULT } from "./secretary-conversation.ts";

/** 저절로 고르는 차례. */
export const SECRETARY_AI_ORDER: readonly CliProvider[] = ["gemini", "claude", "codex"];

/** 설정 화면이 비서 AI 를 물을 때와 비서를 켤 때 로그인 확인 하나를 기다리는 가장 긴 시간. */
export const SECRETARY_AI_WAIT_MS = 3_000;

/** 지금 쓸 수 없다고 아는 상태인가(모르면 아니다). */
export const secretaryAiBlocked = (state: SecretaryAiState | undefined): boolean => state === "not_installed" || state === "login_needed";

/**
 * 고른 적이 없는 프로젝트의 비서 AI. Gemini 를 쓸 수 있으면(또는 모르면) 다른 CLI 는 묻지 않는다(계정 확인 명령을 띄우지 않는다).
 * 아니면 Claude, Codex 차례로 쓸 수 있다고 아는 것, 그다음 모르는 것이다. 셋 다 못 쓴다고 알면 cli 는 null 이다.
 * allowed(secretary-setup.ts allowedSecretaryAis)를 주면 그 안에서만, 준 차례대로 고른다: 쓴 적도 고른 적도 없는 AI 는 상태를 몰라도, 되는 것을 알아도 고르지 않는다.
 */
export async function pickSecretaryAi(read: (cli: CliProvider) => Promise<SecretaryAiState>, allowed?: readonly CliProvider[]): Promise<SecretaryAiPick> {
  if (allowed) {
    const states: SecretaryAiPick["states"] = {};
    for (const cli of allowed) {
      states[cli] = await read(cli);
      if (!secretaryAiBlocked(states[cli])) return { cli, states };
    }
    return { cli: null, states };
  }
  const [first, ...others] = SECRETARY_AI_ORDER;
  const states: SecretaryAiPick["states"] = { [first!]: await read(first!) };
  if (!secretaryAiBlocked(states[first!])) return { cli: first!, states };
  await Promise.all(others.map(async cli => { states[cli] = await read(cli); }));
  return { cli: others.find(cli => states[cli] === "ready") ?? others.find(cli => states[cli] === "unknown") ?? null, states };
}

/**
 * 비서의 기본 모델·생각 깊이. 비서는 대표에게 바로 답하고 일은 PM 에게 넘기므로 가볍고 빠른 쪽이 맞지만, 위험한 일을 확인 없이 넘기지 않아야 한다.
 * - Gemini: 실측으로 고른 모델(SECRETARY_GEMINI_DEFAULT).
 * - Claude: 목록에 sonnet 별칭이 있으면 sonnet · low. 가장 가벼운 haiku 는 일을 가려 넘기는 판단을 재지 않아 쓰지 않는다.
 * - Codex: 계정마다 보이는 모델이 달라 이름을 정하지 않는다. 받은 목록(source cli)에서 설명이 균형형인 모델, 없으면 빠른 모델, 없으면 목록 첫째다(Legacy 는 뺀다).
 *   목록을 아직 받지 못했으면 모델은 CLI 기본에 맡기고 생각 깊이만 낮춘다.
 * Claude·Codex 의 값은 실제 CLI 로 속도와 판단을 재지 않았다(Gemini 를 고를 때 세운 기준을 옮긴 것이다).
 * 생각 깊이는 그 모델이 받을 때만 low 다. 고를 것이 없으면 둘 다 null(직급표·CLI 기본).
 */
export function secretaryDefaultModel(cli: CliProvider, list: ModelList): { model: string | null; effort: string | null } {
  if (cli === "codex" && list.source !== "cli") return { model: null, effort: SECRETARY_EFFORT };
  const found = cli === "gemini" ? list.models.find(m => m.value === SECRETARY_GEMINI_DEFAULT.model)
    : cli === "claude" ? list.models.find(m => m.value === "sonnet")
    : codexSecretaryModel(list);
  if (!found) return { model: null, effort: null };
  return { model: found.value, effort: found.efforts.includes(SECRETARY_EFFORT) ? SECRETARY_EFFORT : null };
}

const SECRETARY_EFFORT = SECRETARY_GEMINI_DEFAULT.effort;

function codexSecretaryModel(list: ModelList): ModelList["models"][number] | undefined {
  const current = list.models.filter(m => !/\blegacy\b/i.test(m.description ?? ""));
  const described = (word: RegExp) => current.find(m => word.test(m.description ?? ""));
  return described(/\bbalanced?\b/i) ?? described(/\bfast(?:er|est)?\b/i) ?? current[0] ?? list.models[0];
}
