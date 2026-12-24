// 0.4.0: 대화창에서 사이트 로그인 — 화면 요약을 보고 정하는 규칙(순수 함수). 추측으로 됐다고 하지 않는다: 처음과 견준 것이 없으면 모른다고 한다.
import type { Seen } from "./aside.ts";
import type { PageLook } from "./page-code.ts";

/** 카드를 만들 때 본 화면. server_cards.target_json 에 남는다(값은 없다). at 은 연 주소(origin 과 path)에 그대로 머물렀는가, code 는 인증번호 칸이 있는가. */
export interface Baseline { origin: string; path: string; form: boolean; code: boolean; logout: boolean; at: boolean }
const plainPath = (path: string): string => path.replace(/\/+$/, "") || "/";
export function baselineOf(look: PageLook, opened: string): Baseline {
  const { origin, path } = look.top;
  let at = false;
  try { const url = new URL(opened); at = url.origin === origin && plainPath(url.pathname) === plainPath(path); } catch { /* 견줄 주소가 아님 */ }
  return { origin, path, form: look.passwords > 0 || look.id, code: look.code, logout: look.logout, at };
}

/** 화면을 바꾸지 않는 사이트에서 틀렸다고 보기까지. */
export const SAME_PAGE_MS = 4_000;
/** 끝나지 않는 요청(실시간 연결 등)이 있어도 이만큼 지나면 그대로인 것으로 본다. */
export const BUSY_PAGE_MS = 9_000;

export type Next = "wait" | "wrong" | "wrong_code" | "unsent" | "code" | "password_next" | "change_password" | "blocked" | "verify";

/** 넣고 누른 뒤의 화면. sent 는 넣은 것, before 는 넣기 바로 앞의 화면. */
export function judge(sent: "id" | "password" | "code", before: Seen, now: Seen | null, elapsedMs: number): Next {
  if (!now || !now.look.loaded) return "wait";
  const { look, busy } = now, fresh = look.doc !== before.look.doc || look.origin !== before.look.origin;
  const settled = fresh ? !busy || elapsedMs >= BUSY_PAGE_MS : elapsedMs >= (busy ? BUSY_PAGE_MS : SAME_PAGE_MS);
  // 화면도 그대로이고 보낸 요청도 없다: 사이트가 칸을 보고 막았거나 단추가 눌리지 않았다. 틀린 것이 아니다.
  if (settled && !fresh && now.requests === before.requests && (look.passwords || look.id || look.code)) return "unsent";
  if (look.code && !look.passwords) return sent !== "code" ? "code" : settled ? "wrong_code" : "wait";
  if (look.passwords) {
    if (look.passwords > 1 || look.change) return settled ? "change_password" : "wait";
    if (sent === "id") return "password_next";
    return settled ? look.captcha && !before.look.captcha ? "blocked" : "wrong" : "wait";
  }
  if (!settled) return "wait";
  if (sent === "id" && look.id) return look.captcha && !before.look.captcha ? "blocked" : "wrong";
  if (look.captcha && !before.look.captcha) return "blocked";
  return "verify";
}

export interface Proof { login: Baseline; back?: Baseline }
/** 로그인이 덜 끝난 화면의 주소. 이런 곳에도 로그아웃 단추가 있어, 그 단추만으로 됐다고 하지 않는다. */
const HALFWAY = /otp|mfa|2fa|two-?(?:factor|step)|challenge|verif|locked|lockout|blocked|suspend/i;
/**
 * 새 탭에서 다시 열어 본 것과 처음을 견준다. tab 은 방금 넣은 탭의 화면.
 * 로그인 주소가 다른 화면으로 넘어간 것만으로는 됐다고 하지 않는다: 인증 방법 고르기, 잠긴 계정, 점검 안내, 연결 오류도 그렇게 보인다.
 */
export function verdict(before: Proof, now: Proof, tab?: PageLook | null): "in" | "out" | "unclear" {
  const opened = (b: Baseline) => /^https?:/.test(b.origin), halfway = (b: Baseline) => b.code || !b.at && HALFWAY.test(b.path);
  const pages = now.back ? [now.back, now.login] : [now.login];
  // 번호를 아직 묻고 있거나 화면을 열지 못했으면 정하지 않는다.
  if (!pages.every(opened) || pages.some(halfway) || tab?.code) return "unclear";
  const { back } = now, first = before.back;
  // 이어서 할 화면이 처음에는 다른 곳(로그인 화면)으로 갔는데 이제 그 주소 그대로 열린다.
  if (first && back && !first.at && back.at && !back.form) return "in";
  if (back?.logout && !back.form && !first?.logout || now.login.logout && !now.login.form && !before.login.logout) return "in";
  if (tab?.logout && !tab.passwords && !HALFWAY.test(tab.path) && !before.login.logout) return "in";
  if (first?.form && back) return back.form ? "out" : "unclear";
  return now.login.form ? "out" : "unclear";
}

/** 카드를 올릴 까닭이 없다: 이미 로그인되어 있다. */
export const alreadyIn = (first: Proof): boolean => [first.back ?? first.login].every(b => b.logout && !b.form && !b.code);
