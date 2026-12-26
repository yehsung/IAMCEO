// 0.5.0: 어떤 AI 로 시작할지 고르는 규칙 한곳. 본사·PM(lead-ai.ts), 비서(secretary-ai.ts), 앱의 처음 값(GET /api/runtime 의 leadCli)이 함께 쓴다.
//
// 대표가 정해 둔 값이 있으면 이 파일을 부르지 않는다. 없으면 설치되고 로그인된 AI, 그다음 설치된 AI 다. 여럿이면 아래 차례의 앞이다.
// 모르는 것(unknown: 읽기가 늦거나 실패)은 못 쓰는 것으로 보지 않는다: 첫째를 모르면 첫째 그대로다.
import type { CliProvider, SecretaryAiPick, SecretaryAiState } from "../shared/types.ts";

/** 본사 AI·PM(과 PM 이 없는 프로젝트의 새 팀장)의 차례. */
export const LEAD_AI_ORDER: readonly CliProvider[] = ["claude", "codex", "gemini"];
/** 비서의 차례. */
export const SECRETARY_AI_ORDER: readonly CliProvider[] = ["gemini", "claude", "codex"];

/** 지금 쓸 수 없다고 아는 상태인가(모르면 아니다). */
export const aiBlocked = (state: SecretaryAiState | undefined): boolean => state === "not_installed" || state === "login_needed";

/** 막힌 첫째 대신 쓸 것: 된다고 아는 것, 그다음 모르는 것. 없으면 null. */
const open = (order: readonly CliProvider[], states: SecretaryAiPick["states"]): CliProvider | null =>
  order.find(cli => states[cli] === "ready") ?? order.find(cli => !aiBlocked(states[cli])) ?? null;

/** 첫째를 쓸 수 있으면(또는 모르면) 나머지는 묻지 않는다(계정 확인 명령을 띄우지 않는다). 쓸 것이 없으면 cli 는 null 이다. */
export async function pickAi(order: readonly CliProvider[], read: (cli: CliProvider) => Promise<SecretaryAiState>): Promise<SecretaryAiPick> {
  const [first, ...others] = order as readonly [CliProvider, ...CliProvider[]];
  const states: SecretaryAiPick["states"] = { [first]: await read(first) };
  if (!aiBlocked(states[first])) return { cli: first, states };
  await Promise.all(others.map(async cli => { states[cli] = await read(cli); }));
  return { cli: open(others, states), states };
}

/** 깔려 있기만 한 AI(로그인이 남았다). 하나도 깔려 있지 않으면 null. */
export const installedAi = (order: readonly CliProvider[], states: SecretaryAiPick["states"]): CliProvider | null =>
  order.find(cli => states[cli] !== undefined && states[cli] !== "not_installed") ?? null;

/** 이미 아는 것만으로 고른다(기다리지 않는다). 하나도 깔려 있지 않으면 null. */
export function knownAi(order: readonly CliProvider[], state: (cli: CliProvider) => SecretaryAiState): CliProvider | null {
  const states = Object.fromEntries(order.map(cli => [cli, state(cli)])) as SecretaryAiPick["states"];
  return !aiBlocked(states[order[0]!]) ? order[0]! : open(order, states) ?? installedAi(order, states);
}
