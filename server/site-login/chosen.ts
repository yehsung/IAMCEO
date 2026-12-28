// 0.5.0: 웹 일에 쓸 브라우저 고르기(Settings.webBrowser). 로그인 흐름(sessions.ts)은 이 포트 하나만 보고, 부를 때마다 지금 고른 브라우저에게 넘긴다.
// - own IAMCEO 브라우저(server/site-browser/) · aside 이 Mac 의 Aside(aside.ts) · custom 대표가 이름을 적은 것(서버는 그 브라우저를 모른다: 로그인은 대표가 Mac 에서 직접 하고 누름을 그대로 믿는다).
// - 고른 Aside 가 지워졌어도 저절로 바꾸지 않는다. 카드와 설정에 까닭을 보인다(prepare 의 no_aside).
import type { WebBrowserChoice } from "../../shared/types.ts";
import { WEB_BROWSER_NAME_MAX } from "../../shared/types.ts";
import { stripControls } from "../text.ts";
import { BrowserGone, type BrowserProblem, type BrowserReady, type SiteBrowser, type SiteTab } from "./port.ts";

export class ChosenBrowser implements SiteBrowser {
  constructor(private readonly port: { own: SiteBrowser; aside: SiteBrowser; choice(): WebBrowserChoice }) {}
  choice(): WebBrowserChoice { return this.port.choice(); }
  get own(): SiteBrowser { return this.port.own; }
  get aside(): SiteBrowser { return this.port.aside; }
  private get now(): SiteBrowser | null { const { kind } = this.port.choice(); return kind === "own" ? this.port.own : kind === "aside" ? this.port.aside : null; }
  /** 기능이 있는 Mac 인가. 고른 것이 무엇이든 같다: Aside 가 지워져도 카드가 까닭을 보여야 한다. */
  available(): boolean { return this.port.own.available(); }
  prepare(): BrowserReady { return this.now?.prepare?.() ?? { ready: true }; }
  onSettled(heard: (problem: BrowserProblem | null) => void): void { this.port.own.onSettled?.(heard); }
  get windowed(): boolean { return !!this.now?.windowed; }
  async session(): Promise<SiteTab> { const { now } = this; if (!now) throw new BrowserGone("서버가 다루지 않는 브라우저"); return now.session(); }
  async busy(): Promise<{ folder: string } | null> { return await this.now?.busy?.() ?? null; }
  async keep(): Promise<void> { await this.now?.keep?.(); }
}

/** 세션의 적용 기록에 적는 값. 사이트 로그인을 아는 세션에만 적으므로, 이 기능이 없던 판에서 떠 있던 세션도 쉴 때 한 번 다시 열려 도구를 받는다. */
export const choiceKey = (choice: WebBrowserChoice | undefined): string => !choice ? "own" : choice.kind === "custom" ? `custom:${choice.name}` : choice.kind;
export const sameChoice = (a: WebBrowserChoice | undefined, b: WebBrowserChoice | undefined): boolean => choiceKey(a) === choiceKey(b);
/** 대표가 브라우저를 바꾼 뒤, 바꾸기 전에 열린 세션이 browser 도구를 부르면 하는 말: 까닭과 이어서 할 일. */
export const WEB_BROWSER_CHANGED = ["대표가 웹 일에 쓸 브라우저를 바꿨다", "이 턴을 끝내면 새 방식으로 이어진다"] as const;
/** 지침과 카드에 들어가는 이름. 한 줄, 1~40자, 제어 글자 없음. 틀리면 null. */
export function browserName(raw: string): string | null {
  const name = raw.normalize("NFC").trim();
  return name && [...name].length <= WEB_BROWSER_NAME_MAX && !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}`{}\[\]<>]/u.test(name) && stripControls(name) === name ? name : null;
}
