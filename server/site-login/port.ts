// 0.4.0: 대화창에서 사이트 로그인 — 브라우저에 바라는 것(타입과 오류). 진짜는 server/site-browser/(처음 값)와 aside.ts(대표가 고른 때), 무엇을 쓸지는 chosen.ts, 시험은 tests/site-login-fixture.ts 의 가짜다.
import type { SiteLoginInput } from "../../shared/types.ts";
import type { PageLook } from "./page-code.ts";

/** 브라우저가 답하지 않거나 세션이 끝났다. 글에는 화면의 내용이 없다. */
export class BrowserGone extends Error { constructor(what: string) { super(`브라우저가 답하지 않았습니다: ${what}`); } }
/** 화면을 열지 못했다(인터넷이 끊김, 사이트가 답하지 않음). 세션은 살아 있다. 브라우저의 오류 화면을 사이트의 화면으로 읽으면 안 된다. */
export class PageFailed extends BrowserGone { constructor() { super("화면을 열지 못함"); } }

/** 브라우저를 쓸 수 없는 까닭: Mac 의 빈 공간이 모자람, 받는 곳에 닿지 못함, 이 Mac 에서 켜지지 않음, 고른 Aside 가 이 Mac 에 없음. */
export type BrowserProblem = "no_space" | "no_internet" | "browser_failed" | "no_aside";
/** updating 은 있는 것을 새 판으로 바꾸는 중. percent 는 받은 만큼(아직 모르면 없다). problem 이 있으면 지금은 받고 있지 않다. */
export type BrowserReady = { ready: true } | { ready: false; percent?: number; updating?: true; problem?: BrowserProblem };

export type PutResult = "sent" | "none" | "moved" | "insecure" | "not_password" | "many" | "failed";
export interface PutInput {
  /** pw·code 는 칸을 찾아 넣고 로그인 단추까지 누른다. focus 는 초점이 있는 칸에 쓰기만 한다. */
  field: "pw" | "code" | "focus";
  mark: string;
  origin: string;
  onlyPassword?: boolean;
  /** 한 자리씩 나뉜 칸이면 이어서 친다. */
  boxes?: boolean;
}
export interface ViewShot {
  image: string; origin: string; path: string;
  focus: { origin: string; password: boolean } | null;
  look: PageLook | null; popup: boolean; dialog: string | null;
  /** 화면이 다른 앱을 열려 했고 막았다(간편 인증 앱). 다음에 누를 때까지 남는다. */
  app?: boolean;
}

/** busy 는 아직 끝나지 않은 요청이 있는가, requests 는 이 탭이 지금까지 보낸 요청 수(주소도 몸도 읽지 않는다). */
export interface Seen { look: PageLook; busy: boolean; requests: number }

/** 로그인 하나가 쓰는 탭. close 하면 그 탭과 거기서 열린 새 창이 모두 닫힌다. */
export interface SiteTab {
  /** 새 탭에 열고 그 탭을 지금 탭으로 삼는다. */
  open(url: string): Promise<PageLook>;
  /** 새 탭에 열어 보고 닫는다. 지금 탭은 그대로다. */
  peek(url: string): Promise<PageLook>;
  /** 지금 탭. 넘어가는 중이면 null. */
  look(mark?: string): Promise<Seen | null>;
  /** 표시된 아이디 칸에 넣는다. press 면 '다음'까지 누른다. */
  fillId(input: { mark: string; origin: string; id: string; press: boolean }): Promise<PutResult>;
  /** 비밀 값을 넣는다. 부른 쪽이 secret 을 지운다. */
  put(input: PutInput, secret: Uint8Array): Promise<PutResult>;
  /** 남은 비밀 칸을 비운다. */
  clear(): Promise<void>;
  /** 사이트가 되묻는 창(confirm)을 띄워 멈춰 있는가. */
  asking?(): boolean;
  size(width: number, height: number): Promise<void>;
  shot(): Promise<ViewShot>;
  /** 초점이 있는 칸에 표시를 단다. */
  markFocus(mark: string): Promise<{ origin: string; password: boolean } | null>;
  input(input: SiteLoginInput): Promise<void>;
  /** 로그인 화면을 Mac 에 보통 창으로 연다(대표가 눌렀을 때만). 다시 다른 일을 부르면 창을 닫고 창 없이 이어 한다. */
  show(): Promise<void>;
  close(): Promise<void>;
}
export interface SiteBrowser {
  /** 이 기능을 쓸 수 있는 Mac 인가. 브라우저를 아직 받지 않았어도 true 다. */
  available(): boolean;
  /** 켤 수 있는가. 받을 것이 있으면 받기 시작한다. 없으면 늘 켤 수 있는 것으로 본다. */
  prepare?(): BrowserReady;
  /** 받는 일이 끝날 때마다 부를 것(됐으면 null). */
  onSettled?(heard: (problem: BrowserProblem | null) => void): void;
  /** 대표가 Mac 에 연 로그인 창을 쓰는 중인가. 그동안은 session 을 줄 수 없다. */
  readonly windowed?: boolean;
  session(): Promise<SiteTab>;
  /** 다른 작업이 같은 브라우저를 쓰고 있으면 그 작업의 폴더(모르면 빈 글). 겹치지 않는 브라우저에는 없다. */
  busy?(): Promise<{ folder: string } | null>;
  /** 로그인이 됐다. 브라우저를 껐다 켜도 남게 한다. */
  keep?(): Promise<void>;
}
/** 브라우저가 없는 서버(시험, 끈 서버). */
export const NO_BROWSER: SiteBrowser = { available: () => false, session: () => Promise.reject(new BrowserGone("브라우저가 없음")) };
