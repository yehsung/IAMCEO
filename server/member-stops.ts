// 0.5.0: 팀장이 멈춘 까닭 가운데 '승인 창 앞'·'인터넷 끊김'이라는 넓은 이름에 묻히던 것을 가린다.
// 출시된 앱이 아는 값(waitReason approval·api_outage, blockedCode start_not_ready 등)은 그대로 두고 stopCause 칸으로 더한다.
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Member, StopCause } from "../shared/types.ts";

type Stopped = Pick<Member, "status" | "blockedCode" | "lastError"> & { statusObservation?: Member["statusObservation"] };

/** 띄웠지만 로그인하지 않아 시작하지 못한 세션(아직 한 턴도 돌지 않았다). */
export function loginStartStuck(member: Pick<Member, "status" | "blockedCode"> & { statusObservation?: Member["statusObservation"] }): boolean {
  return member.status === "blocked" && member.blockedCode === "start_not_ready" && member.statusObservation?.error?.note === ERROR_CODES.observation_start_login.ko;
}
/** 로그인이 필요해 멈췄는가: 하던 턴이 로그인 오류로 끝났거나, 로그인하지 않아 시작하지 못했거나, Gemini 의 로그인·첫 설정 화면이다. */
export function loginStopped(member: Stopped): boolean {
  return member.status === "blocked" && (member.blockedCode === "login_required" || member.blockedCode === "gemini_setup" || loginStartStuck(member));
}
/** 까닭마다 옛 앱이 아는 넓은 이름(waitReason·reason). 짝이 맞을 때만 stopCause 를 싣는다. */
export const STOP_WAIT: Record<StopCause, "approval" | "api_outage"> = { login: "approval", model: "approval", provider: "api_outage" };
export function stopCause(member: Stopped): StopCause | undefined {
  if (loginStopped(member)) return "login";
  if (member.lastError === ERROR_CODES.last_error_model_refused.ko) return "model";
  return member.lastError === ERROR_CODES.last_error_provider_outage.ko ? "provider" : undefined;
}
