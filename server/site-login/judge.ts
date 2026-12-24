// 0.4.0: 대화창에서 사이트 로그인 — 화면 요약을 보고 정하는 규칙(순수 함수). 추측으로 됐다고 하지 않는다: 처음과 견준 것이 없으면 모른다고 한다.
import type { Seen } from "./aside.ts";
import type { PageLook } from "./page-code.ts";

/** 카드를 만들 때 본 화면. server_cards.target_json 에 남는다(값은 없다). */
export interface Baseline { origin: string; path: string; form: boolean; logout: boolean }
export const baselineOf = (look: PageLook): Baseline => ({ origin: look.top.origin, path: look.top.path, form: look.passwords > 0 || look.id, logout: look.logout });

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
/** 새 탭에서 다시 열어 본 것과 처음을 견준다. tab 은 방금 넣은 탭의 화면. */
export function verdict(before: Proof, now: Proof, tab?: PageLook | null): "in" | "out" | "unclear" {
  const same = (a: Baseline, b: Baseline) => a.origin === b.origin && a.path === b.path;
  if (before.back && now.back) {
    // 로그인 화면으로 갔다가(또는 그 자리에 칸이 있다가) 이제 그렇지 않다.
    if (before.back.form && !now.back.form && (!same(before.back, now.back) || now.back.logout)) return "in";
    if (now.back.logout && !before.back.logout) return "in";
    if (before.back.form && now.back.form) return "out";
  }
  if (now.login.logout && !before.login.logout || tab?.logout && !before.login.logout && !tab.passwords) return "in";
  // 같은 화면에서 칸만 없어진 것은 '계정이 잠겼습니다' 일 수 있다. 다른 화면으로 넘어갈 때만 친다.
  if (before.login.form && !now.login.form && !same(before.login, now.login)) return "in";
  return now.login.form ? "out" : "unclear";
}

/** 카드를 올릴 까닭이 없다: 이미 로그인되어 있다. */
export const alreadyIn = (first: Proof): boolean => first.back ? first.back.logout && !first.back.form : first.login.logout && !first.login.form;
