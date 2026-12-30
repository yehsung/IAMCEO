// 0.5.0: 대화창에서 사이트 로그인. 팀장이 로그인 화면에서 막히면 대표에게 카드로 묻고, 대표가 넣은 값을 고른 브라우저(처음 값은 IAMCEO 브라우저)에 한 번 넣고, 됐는지 확인해 팀장을 깨운다.
// 브라우저는 server/site-browser/ 와 aside.ts(모양은 port.ts, 고르기는 chosen.ts), 됐는지 정하는 규칙은 judge.ts, 주소는 address.ts, 카드의 답은 cards/site-login.ts. 설계는 docs/spec.md 의 '사이트 로그인'.
//
// 지키는 것
// - 비밀 값(비밀번호·인증번호·화면 보기에서 넣는 글)은 바이트로만 받아 put 에 넘기고 바로 0 으로 덮는다. 글자로 바꾸지 않고, 상태·기록·DB·오류에 싣지 않는다.
//   아이디도 저장하지 않는다. 기록에는 결재 번호와 상태 이름만 적는다.
// - 넣는 것은 대표의 submit·text 한 번에 한 번뿐이다. 결과를 모르면 화면만 보고 정하고 다시 넣지 않는다.
// - 카드의 주소는 열린 화면에서 읽은 것이다. 넣기 바로 앞에서 다시 보고, 다르면 넣지 않고 새 주소를 보인다.
// - 상태는 메모리에만 둔다. 서버가 다시 켜지면 카드는 처음부터이고, 틀린 시각과 결과를 모르는 시각만 카드에 남아 24시간 동안 이어 센다.
// - 비밀번호를 넣기 바로 앞에 그 시각을 먼저 적고, 넣지 않은 것이 분명하거나 맞았을 때만 지운다. 결과를 듣지 못한 것도 틀린 것과 함께 센다.
// - 오류 화면(4xx·5xx 이고 로그인할 칸이 없음)으로는 카드를 올리지 않는다. 카드를 올린 뒤에 그렇게 됐으면 부탁한 팀장이 같은 origin 의 새 주소로 바꿀 수 있다. 대표가 로그인하는 중에는 바꾸지 않는다.
// - 사이트가 이 브라우저의 로그인을 막는 화면이면 카드를 닫고 그 origin 을 기억한다. 막는 것을 피하는 길(자동화 표시 숨기기, UA 바꾸기)은 만들지 않는다.
// - 살아 있는 로그인은 하나다. 카드가 닫히거나 시간이 지나면 탭을 닫는다.
// - 대표가 이름을 적은 브라우저(custom)는 서버가 모른다. 카드에 칸이 없고, 아무 값도 받지 않으며, 대표의 누름을 그대로 믿는다(owner_said).
// - 브라우저를 처음 받는 동안에도 카드는 바로 올린다(target.pending, 단계 preparing). 그때의 주소는 팀장이 준 것이라 칸을 그리지 않고 값도 받지 않는다(카드의 fields 도 비워 싣는다: preparing 을 모르는 0.4.0 앱이 칸을 그리지 않게). 다 받으면 열어 보고 실제 주소로 바꾼다.
import { createHash, randomBytes } from "node:crypto";
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { textRef } from "../../shared/server-text.ts";
import type { Decision, Member, SiteLoginBy, SiteLoginFields, SiteLoginFrame, SiteLoginInput, SiteLoginPhase, SiteLoginReason, SiteLoginState, SiteLoginSubmitHead, SiteLoginTextHead, SiteLoginToolArgs, SiteLoginViewStart, WebBrowserChoice } from "../../shared/types.ts";
import { formatSystem } from "../delivery-text.ts";
import { serverCards, type ServerCard, type ServerCardOutcome } from "../server-cards.ts";
import { ApiError, type Store } from "../store.ts";
import { askedTurns } from "../turn-chain.ts";
import { cleanReason, hostOf, registrableDomain, safeOrigin, siteUrl } from "./address.ts";
import { BrowserGone, PageFailed, type BrowserProblem, type BrowserReady, type PutResult, type Seen, type SiteBrowser, type SiteTab, type ViewShot } from "./port.ts";
import { alreadyIn, baselineOf, judge, verdict, type Baseline, type Proof } from "./judge.ts";
import { errorStatus, viewOnlyOf, type PageLook } from "./page-code.ts";

export const SITE_LOGIN_LIMITS = { codeMs: 5 * 60_000, viewMs: 10 * 60_000, totalMs: 20 * 60_000, watchMs: 14_000, pollMs: 500, frameMs: 1_000, againMs: 10 * 60_000, retryMs: 10 * 60_000, wrongMs: 24 * 3_600_000, warn: 2, stop: 3, codeStop: 3, skipMs: 12 * 3_600_000, awayMs: 15_000, secretMax: 4_096, idMax: 254 } as const;
export type SiteLoginTimings = { -readonly [K in "watchMs" | "pollMs" | "frameMs" | "codeMs" | "viewMs" | "totalMs" | "retryMs"]?: number };

/** 기능이 실제로 되는가. 화면 보며 로그인(view)만 따로 끌 수 있다. */
const READY = { card: true, view: true } as const;
/** 0.4.0 에는 꺼져 나갔고 0.5.0 부터 켠다. 비상 스위치: IAMCEO_SITE_LOGIN=0. */
export const siteLoginOff = (env: Record<string, string | undefined> = process.env): boolean => env.IAMCEO_SITE_LOGIN === "0";

type Card = ServerCard<"site_login">;
export interface SiteLoginPort {
  store: Store;
  browser: SiteBrowser;
  /** 웹 일에 쓰는 브라우저. 없으면 IAMCEO 브라우저. */
  choice?(): WebBrowserChoice;
  /** 다른 작업이 Aside 를 쓰는 폴더가 어느 프로젝트의 것인지(이름). */
  projectAt?(folder: string): string | null;
  now?: () => number;
  timings?: SiteLoginTimings;
  /** 시험에서만: 127.0.0.1 의 가짜 화면을 받는다. */
  allowLocal?: boolean;
  /** 카드를 올렸다(팀 소식 글, 팀장의 '답 기다림', 이 Mac 의 알림). */
  asked(member: Member, decision: Decision): void;
  /** 팀장에게 시스템 글을 넣고 깨운다. turns 는 그 팀장이 이 로그인을 부탁한 실행들. */
  tell(memberId: string, text: string, turns: readonly string[]): void;
}

/**
 * 카드 하나의 지금(메모리). origin·fields·newSite 는 이어지는 단계(인증번호, 아이디 다음의 비밀번호)의 것이다. trusted 는 대표가 주소를 확인한 곳, put 은 넣은 비밀번호의 결과를 아직 모른다는 표시다.
 */
interface Row { phase: SiteLoginPhase; reason?: SiteLoginReason; attempt: string; origin?: string; fields?: SiteLoginFields; newSite?: boolean; trusted: Set<string>; put?: boolean; /** 받는 동안의 카드: 지금 처음 열어 보는 중, 팀장에게 알린 까닭. */ looking?: boolean; told?: BrowserProblem; /** 오류 화면이라고 팀장에게 알린 주소. */ bad?: string; /** Aside 를 다른 작업이 쓰는 중. */ busy?: { project?: string }; busyAt?: number }
/** 살아 있는 브라우저 세션. held 는 대표가 그 화면을 직접 만진 적이 있다는 것이다: 아직 로그인되지 않았어도 닫지 않는다. */
interface Live { id: string; held?: boolean; /** 대표가 넣은 값이 이 화면에 들어갔다. */ typed?: boolean; /** 화면 보기에서 마지막으로 그림이나 누르기를 부탁한 때. */ seenAt?: number; tab: SiteTab; until: number; hardUntil: number; by: SiteLoginBy; key?: string; viewer?: string; seq: number; shown?: string; frame?: SiteLoginFrame; shooting?: Promise<ViewShot> }

/** 카드를 올릴 수 없는 때 팀장에게 줄 다른 길. */
const OTHER_WAY = " 이 주소는 카드로 로그인할 수 없다. 로그인 없이 되는 길을 찾고, 없으면 무엇을 못 하는지 보고한다. 비밀번호는 묻지 않는다";
/** 브라우저를 준비하지 못한 까닭(팀장에게). */
export const BROWSER_PROBLEM: Readonly<Record<BrowserProblem, string>> = {
  no_space: "Mac 의 빈 공간이 모자라 전용 브라우저를 받지 못했다(3GB 넘게 비워야 한다)",
  no_internet: "이 Mac 에서 쓸 전용 브라우저를 받지 못했다(인터넷이 끊겼거나 회사망이 막음)",
  browser_failed: "이 Mac 에서 전용 브라우저를 켜지 못했다",
  no_aside: "대표가 고른 Aside 를 이 Mac 에서 찾지 못했다(대표가 카드나 설정에서 IAMCEO 브라우저로 바꿀 수 있다)",
};
/** 준 주소가 오류 화면일 때 팀장에게 줄 말. */
const pageError = (host: string, status: number): string => `${host} 의 이 주소는 로그인 화면이 아니라 오류 화면(HTTP ${status})이다. 로그인 도중의 주소는 그때만 쓰는 값이 빠지거나 지나면 이렇게 된다. 로그인을 시작하는 주소나 로그인한 뒤 이어서 할 화면의 주소를 login_url 에 넣어 site_login 을 다시 부른다. 그래도 오류면 로그인 없이 되는 길을 찾고, 없으면 무엇을 못 하는지 보고한다. 비밀번호는 묻지 않는다`;
/** 사이트가 이 브라우저의 로그인을 막을 때 팀장에게 줄 말. */
const wall = (host: string, browser: WebBrowserChoice): string => `${host} 은 ${browser.kind === "aside" ? "Aside" : "IAMCEO 브라우저"}의 로그인을 받지 않는다(사이트가 막았다). 다시 해도 되지 않으니 같은 로그인을 또 부탁하지 않는다. 공식 API 나 명령줄 도구로 하는 길, 대표가 직접 하는 길을 찾아 보고한다. 막는 것을 피하는 방법은 쓰지 않고, 비밀번호는 묻지 않는다. 대표가 이 로그인을 다시 해 보라고 했을 때만 retry: true 로 부른다`;
const refuse = (status: number, code: ErrorCode): ApiError => new ApiError(status, ERROR_CODES[code].ko, code);
const noWay = (status: number, code: ErrorCode): ApiError => new ApiError(status, `${ERROR_CODES[code].ko}.${OTHER_WAY}`, code);
const token = (): string => randomBytes(12).toString("base64url");
const mark = (): string => randomBytes(9).toString("hex");
const wipe = (bytes: Uint8Array): void => { bytes.fill(0); };
/** 줄바꿈이나 제어 글자, 깨진 UTF-8 은 받지 않는다. 글자로 바꾸지 않고 바이트로 본다. */
function plain(secret: Uint8Array): boolean {
  if (!secret.length || secret.length > SITE_LOGIN_LIMITS.secretMax) return false;
  for (let i = 0; i < secret.length;) {
    const b = secret[i]!, more = b < 0x80 ? 0 : b >= 0xc2 && b < 0xe0 ? 1 : b >= 0xe0 && b < 0xf0 ? 2 : b >= 0xf0 && b < 0xf5 ? 3 : -1;
    if (more < 0 || b < 0x20 || b === 0x7f || b === 0xc2 && secret[i + 1]! < 0xa0) return false;
    for (let k = 1; k <= more; k++) if ((secret[i + k]! & 0xc0) !== 0x80) return false;
    i += more + 1;
  }
  return true;
}

export class SiteLogins {
  private readonly rows = new Map<string, Row>();
  private readonly tasks = new Set<Promise<void>>();
  /** 이미 로그인된 것 같아 카드를 올리지 않은 부탁(팀장·주소마다 한 번만 그렇게 답한다). */
  private readonly skipped = new Map<string, number>();
  private live: Live | null = null;
  private opening: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private again: ReturnType<typeof setTimeout> | undefined;
  /** 그림의 번호. 세션이 바뀌어도 이어 센다: 앱이 앞 화면의 번호를 싣고 물어도 새 그림이 간다. */
  private shots = 0;
  private readonly now: () => number;
  private readonly limits: Required<SiteLoginTimings>;
  constructor(private readonly port: SiteLoginPort) {
    this.now = port.now ?? Date.now;
    const { watchMs, pollMs, frameMs, codeMs, viewMs, totalMs, retryMs } = SITE_LOGIN_LIMITS;
    this.limits = { watchMs, pollMs, frameMs, codeMs, viewMs, totalMs, retryMs, ...port.timings };
    port.browser.onSettled?.(problem => this.settled(problem));
  }
  /** 도구·지침·능력 값이 모두 이것을 본다. */
  available(): boolean { return READY.card && !this.closed && this.port.browser.available(); }
  capability(): { siteLogin: boolean; siteLoginView: boolean; webBrowserChoice: boolean } { const siteLogin = this.available(); return { siteLogin, siteLoginView: siteLogin && READY.view, webBrowserChoice: siteLogin && !!this.port.choice }; }

  // ---- 고른 브라우저 ----
  private choice(): WebBrowserChoice { return this.port.choice?.() ?? { kind: "own" }; }
  /** 카드의 대상에 적는 칸. */
  private mine(): Pick<Card["target"], "browser"> { const choice = this.choice(); return { browser: choice.kind === "own" ? undefined : choice }; }
  /** 로그인한 뒤 팀장이 무엇으로 이어서 하는가. */
  private resume(): string { const choice = this.choice(); return choice.kind === "own" ? "browser 도구로 원래 주소를 열어" : `${choice.kind === "aside" ? "Aside" : choice.name} 에서 새 탭으로 원래 주소를 다시 열어`; }
  private words(card: Pick<Card["target"], "origin" | "reason" | "browser">) {
    const params = { host: hostOf(card.origin), reason: card.reason };
    return card.browser?.kind === "aside" ? textRef("card.site_login_aside", params) : card.browser?.kind === "custom" ? textRef("card.site_login_custom", { ...params, browser: card.browser.name }) : textRef("card.site_login_own", params);
  }
  /** 로그인하는 중이거나(값을 넣거나 확인하거나 화면을 보는 중) 대표가 로그인 창을 쓰는 중인가. 그동안은 브라우저를 바꾸거나 로그인 상태를 지우지 않는다. */
  get active(): boolean { return !!this.live || !!this.opening || !!this.port.browser.windowed || [...this.rows.values()].some(row => row.phase === "sending" || row.phase === "checking"); }
  /** 대표가 열어 보기만 하고 둔 로그인(아무 값도 넣지 않았고, 화면을 보고 있지도, Mac 의 창이 떠 있지도 않다)을 닫는다. 그대로 두면 최대 20분 동안 브라우저를 바꾸지 못하는데 까닭이 보이지 않는다. */
  async letGo(): Promise<void> {
    const { live } = this;
    if (!live || live.typed || this.opening || this.port.browser.windowed || live.key && this.now() - (live.seenAt ?? 0) < SITE_LOGIN_LIMITS.awayMs) return;
    await this.stop(live.id);
  }
  /** 로그인을 모두 지웠거나 브라우저를 바꿨다. 조금 전의 로그인은 없는 것이 되었으니, 같은 곳의 카드를 다시 올릴 수 있게 한다. 서버를 다시 켜도 남게 카드에 적는다. */
  forget(): void {
    this.skipped.clear();
    const { store } = this.port, since = this.now() - SITE_LOGIN_LIMITS.againMs;
    for (const { id } of store.db.query<{ id: string }, [number]>("SELECT decision_id AS id FROM server_cards WHERE kind = 'site_login' AND state = 'done' AND updated_at > ?").all(since)) serverCards(store).retarget(serverCards(store).get(id) as Card, { forgotten: true }, true);
  }
  /** 고른 브라우저가 바뀌었다. 열려 있는 카드를 새 방식으로 다시 그린다: 서버가 다루는 브라우저면 화면을 다시 열어 보고(그동안 preparing), 아니면 칸을 거둔다. */
  rechoose(): void {
    if (this.closed) return;
    this.forget();
    const { store } = this.port, cards = store.db.query<{ id: string }, []>("SELECT decision_id AS id FROM server_cards WHERE kind = 'site_login' AND state = 'asked'").all().map(row => serverCards(store).get(row.id) as Card).filter(card => !this.isOver(card));
    for (const card of cards) {
      const by = this.choice().kind, before = this.rows.get(card.decisionId);
      const patch: Partial<Card["target"]> = by === "custom" ? { ...this.mine(), fields: { id: false, password: false }, viewOnly: undefined, pending: undefined } : { ...this.mine(), fields: { id: false, password: false }, viewOnly: undefined, pending: true };
      this.rows.set(card.decisionId, { phase: "ready", attempt: token(), trusted: before?.trusted ?? new Set() });
      store.transaction(() => { serverCards(store).retarget(card, patch, true); store.rewriteDecisionText(card.decisionId, this.words({ ...card.target, ...patch })); });
    }
    this.boot();
  }
  private async checkBusy(row: Row): Promise<boolean> {
    const found = await this.port.browser.busy?.().catch(() => null) ?? null, project = found?.folder ? this.port.projectAt?.(found.folder) ?? null : null;
    row.busy = found ? project ? { project } : {} : undefined;
    row.busyAt = this.now();
    return !!found;
  }
  private byHand(card: Card): boolean { return card.target.browser?.kind === "custom"; }

  // ---- 팀장의 부탁(도구 site_login) ----
  async ask(member: Member, args: SiteLoginToolArgs): Promise<string> {
    const { store, browser } = this.port, options = { allowLocal: this.port.allowLocal };
    if (!this.available()) throw noWay(503, "site_login_no_browser");
    const loginUrl = siteUrl(args.login_url, options)?.href, returnUrl = args.return_url === undefined ? undefined : siteUrl(args.return_url, options)?.href;
    if (!loginUrl || args.return_url !== undefined && !returnUrl) throw noWay(400, "site_login_bad_address");
    const reason = cleanReason(args.reason);
    if (!reason) throw new ApiError(400, "reason 에는 주소 말고 대표가 읽을 까닭을 한 줄로 적으세요", "site_login_bad_address");
    const before = this.same(member, card => card.target.loginUrl === loginUrl);
    if (before) return before;
    if (browser.windowed) throw new ApiError(409, "대표가 Mac 에서 로그인 창을 쓰는 중이다. 다른 일을 먼저 하고 조금 뒤에 다시 부른다", "site_login_other");
    if (this.choice().kind === "custom") return this.hand(member, { loginUrl, returnUrl, reason });
    const ready = this.ready();
    if (!ready.ready) return this.early(member, { loginUrl, returnUrl, reason, retry: args.retry }, ready);
    const found = await this.first(loginUrl, returnUrl).catch(error => { throw error instanceof ApiError && error.code === "site_login_no_answer" ? noWay(503, error.code) : error; });
    const { look, proof, bounced } = found;
    if (!safeOrigin(look.origin, options) || !safeOrigin(look.top.origin, options)) throw noWay(400, "site_login_bad_address");
    const { origin } = look, host = hostOf(origin), status = errorStatus(look), bad = () => new ApiError(422, pageError(host, status), "site_login_page_error");
    if (look.refused) throw this.walled(origin);
    const mine = this.replaceable(member, origin);
    if (mine && mine.target.loginUrl !== found.loginUrl && await this.failing(mine.target.loginUrl)) {
      if (status) throw bad();
      if (!alreadyIn(proof) && this.replace(member, mine, { ...found, returnUrl })) return `${host} 로그인 카드의 주소가 오류 화면이라 새 주소로 바꿨다. 이 턴을 여기서 끝내고 기다린다. 로그인이 끝나거나 카드가 닫히면 [시스템] 글로 깨운다`;
    }
    const again = this.same(member, card => card.target.origin === origin) ?? this.declined(member.projectId, origin);
    if (again) return again;
    if (status) throw bad();
    if (this.refusedBefore(member.projectId, origin, args.retry)) throw this.walled(origin);
    const recent = serverCards(store).list("site_login", member.projectId).find(card => card.target.origin === origin && card.state === "done" && (card.result as { by?: SiteLoginBy } | null)?.by !== "owner_said");
    if (recent && !recent.target.forgotten && this.now() - recent.updatedAt < SITE_LOGIN_LIMITS.againMs) {
      return `${host} 은 조금 전에 로그인했다. 화면을 닫으면 풀리는 사이트일 수 있다. ${this.resume()} 보고, 그래도 로그인 화면이면 무엇이 막혔는지 보고한다. 같은 로그인을 또 부탁하지 않는다`;
    }
    const skip = `${member.id} ${origin}`, said = this.skipped.get(skip);
    if (alreadyIn(proof) && !(said && this.now() - said < SITE_LOGIN_LIMITS.againMs)) {
      this.skipped.set(skip, this.now());
      return `${host} 은 이미 로그인되어 있는 것으로 보인다. 카드를 올리지 않았다. ${this.resume()} 이어서 한다. 그래도 로그인 화면이면 이 도구를 한 번 더 부른다`;
    }
    this.skipped.delete(skip);
    this.raise(member, { loginUrl: found.loginUrl, returnUrl, reason, ...this.opened(look, proof, bounced) });
    return `대표에게 ${host} 로그인 카드를 올렸다. 이 턴을 여기서 끝낸다. 로그인이 끝나면 [시스템] 글로 깨운다. 아이디·비밀번호·인증번호를 ask·post·todo 로 묻지 않는다`;
  }
  /** 열린 화면에서 읽은 것(카드의 대상). */
  private opened(look: PageLook, proof: Proof, bounced?: string): Pick<Card["target"], "origin" | "domain" | "from" | "newSite" | "fields" | "viewOnly" | "before"> {
    const { origin } = look, host = hostOf(origin), domain = registrableDomain(host);
    return { origin, domain, from: bounced && bounced !== host && registrableDomain(bounced) === domain ? bounced : undefined, newSite: !this.known(origin), fields: { id: look.id, password: look.passwords > 0 }, viewOnly: viewOnlyOf(look), before: proof };
  }
  /** 서버가 모르는 브라우저다. 화면을 열어 보지 않고 카드를 올린다. 주소는 팀장이 준 것이고 카드에 칸이 없다. */
  private hand(member: Member, { loginUrl, returnUrl, reason }: { loginUrl: string; returnUrl?: string; reason: string }): string {
    const { origin, pathname: path } = new URL(loginUrl), host = hostOf(origin), again = this.same(member, card => card.target.origin === origin) ?? this.declined(member.projectId, origin);
    if (again) return again;
    this.raise(member, { loginUrl, returnUrl, reason, origin, domain: registrableDomain(host), newSite: !this.known(origin), fields: { id: false, password: false }, before: { login: { origin, path, form: false, code: false, logout: false, at: false } } });
    return `대표에게 ${host} 에 직접 로그인해 달라는 카드를 올렸다. 이 턴을 여기서 끝낸다. 대표가 로그인했다고 누르면 [시스템] 글로 깨운다. 아이디·비밀번호·인증번호를 ask·post·todo 로 묻지 않는다`;
  }
  private raise(member: Member, target: Omit<Card["target"], "memberId" | "wrongAt" | "asked" | "browser" | "turns">): void {
    const { store } = this.port, project = store.requireProject(member.projectId);
    if (project.archived || this.closed) throw refuse(409, "ask_project_archived");
    // name 은 글에 쓰지 않는다. 0.4.0 앱의 사전(chat.site_login_new)이 찾으므로 값은 계속 보낸다.
    const params = { host: hostOf(target.origin), name: member.name, reason: target.reason };
    const card = store.transaction(() => {
      const card = serverCards(store).ask({ kind: "site_login", target: { memberId: member.id, ...target, ...this.mine(), wrongAt: [], asked: 0, turns: this.asking(member) },
        decision: { projectId: member.projectId, memberId: member.id, who: member.name, title: "", detail: "",
          options: [{ k: "done", label: "" }, { k: "skip", label: "" }],
          texts: { text: this.words({ ...target, ...this.mine() }), options: { done: { label: textRef("card.site_login.option_done") }, skip: { label: textRef("card.site_login.option_skip") } } } } });
      // 비서가 이 소식을 받아 말할 때까지 기다리지 않는다. 비서 글이 결재를 이으면 소식은 '전한 것'으로 빠지고 결재 알림도 이 글의 알림이 대신한다. 그래서 결재 뒤에 만든다.
      const secretary = store.secretaryModeOn(member.projectId) ? store.getSecretary(member.projectId) : null;
      if (secretary) store.createMessage({ projectId: member.projectId, memberId: secretary.id, who: secretary.name, kind: "알림", text: textRef(target.newSite ? "chat.site_login_new" : "chat.site_login", params), decisionId: card.id });
      return card;
    });
    this.port.asked(member, card);
  }

  // ---- 브라우저를 받는 동안 ----
  private ready(): BrowserReady { return this.port.browser.prepare?.() ?? { ready: true }; }
  /** 아직 열어 볼 수 없다. 카드를 먼저 올리고(받는 모습이 카드에 보인다), 다 받으면 열어 본다. */
  private early(member: Member, { loginUrl, returnUrl, reason, retry }: { loginUrl: string; returnUrl?: string; reason: string; retry?: boolean }, ready: Exclude<BrowserReady, { ready: true }>): string {
    const { origin, pathname: path } = new URL(loginUrl), host = hostOf(origin), again = this.same(member, card => card.target.origin === origin) ?? this.declined(member.projectId, origin);
    if (again) return again;
    if (this.refusedBefore(member.projectId, origin, retry)) throw this.walled(origin);
    this.raise(member, { loginUrl, returnUrl, reason, origin, domain: registrableDomain(host), newSite: !this.known(origin), fields: { id: false, password: false }, before: { login: { origin, path, form: false, code: false, logout: false, at: false } }, pending: true });
    return `대표에게 ${host} 로그인 카드를 올렸다. ${ready.problem === "no_aside" ? `지금은 ${BROWSER_PROBLEM.no_aside}. 카드에도 그렇게 보이고, 바꾸면 저절로 이어진다. 그동안 로그인 없이 되는 일을 먼저 한다` : ready.problem ? `지금은 ${BROWSER_PROBLEM[ready.problem]}. 카드에도 그렇게 보이고, 되면 저절로 이어진다. 그동안 로그인 없이 되는 일을 먼저 한다` : "이 Mac 에서 쓸 전용 브라우저를 처음 한 번 받는 중이라 조금 걸린다. 이 턴을 여기서 끝낸다"}. 로그인이 끝나면 [시스템] 글로 깨운다. 아이디·비밀번호·인증번호를 ask·post·todo 로 묻지 않는다`;
  }
  /** 아직 열어 보지 않은 카드들. */
  private pending(): Card[] {
    return this.port.store.db.query<{ id: string }, []>("SELECT decision_id AS id FROM server_cards WHERE kind = 'site_login' AND state = 'asked' AND json_extract(target_json, '$.pending') = 1").all()
      .map(row => serverCards(this.port.store).get(row.id) as Card).filter(card => !this.isOver(card));
  }
  /** 서버가 떴다: 받는 동안의 카드가 있으면 이어 받는다. */
  boot(): void { if (this.available() && this.pending().length && this.ready().ready) this.settled(null); }
  /** 받는 일이 끝났다. 됐으면 카드의 주소를 열어 보고, 아니면 기다리는 팀장에게 까닭을 한 번 알린다(카드에는 까닭이 보이고 저절로 다시 받는다). */
  private settled(problem: BrowserProblem | null): void {
    if (this.closed) return;
    const cards = this.pending();
    clearTimeout(this.again);
    // 받지 못했으면 카드를 보는 이가 없어도 다시 해 본다.
    if (problem && cards.length) { this.again = setTimeout(() => this.boot(), this.limits.retryMs); this.again.unref?.(); }
    for (const card of cards) {
      if (!problem) { this.look(card); continue; }
      const row = this.row(card.decisionId);
      if (row.told === problem) continue;
      row.told = problem;
      for (const to of this.askers(card)) this.wake(card, to, formatSystem(`${hostOf(card.target.origin)} 로그인 카드가 기다리는 중이다. ${BROWSER_PROBLEM[problem]}. 대표의 카드에도 그렇게 보이고, 되면 저절로 이어진다. 그동안 로그인 없이 되는 일을 먼저 한다.`));
    }
  }
  /** 부탁한 팀장과 함께 기다리는 팀장. */
  private askers(card: Card): string[] {
    const { store } = this.port, { memberId, waiting = [] } = this.card(card.decisionId).target;
    return [...new Set([(store.getMember(memberId) ?? store.getConductor(card.projectId))?.id, ...waiting.filter(id => store.getMember(id))])].filter((id): id is string => !!id);
  }
  /** 이 팀장이 이 로그인을 부탁한 실행들에 지금 실행을 더한다. 기다리는 사이 다른 일의 턴에서 또 부탁할 수 있다. */
  private asking(member: Member, turns: Card["target"]["turns"] = {}): NonNullable<Card["target"]["turns"]> {
    return askedTurns(this.port.store, member.id, turns);
  }
  private wake(card: Card, to: string, text: string): void { this.port.tell(to, text, this.card(card.decisionId).target.turns?.[to] ?? []); }
  /** 받는 동안 올린 카드의 주소를 처음으로 열어 본다. */
  private look(card: Card): void {
    const id = card.decisionId, row = this.row(id), { loginUrl, returnUrl } = card.target;
    if (row.looking) return;
    row.looking = true;
    const task = (async () => {
      let found: Awaited<ReturnType<SiteLogins["first"]>>;
      try { found = await this.first(loginUrl, returnUrl); } catch {
        // 브라우저가 다시 꺼졌거나 새로 받는 중이면 기다린다. 화면이 열리지 않는 것이면 거둔다.
        if (!this.closed && this.ready().ready) this.withdraw(card, `${ERROR_CODES.site_login_no_answer.ko}.${OTHER_WAY}`);
        return;
      }
      if (this.closed || this.isOver(this.card(id))) return;
      const { look, proof, bounced } = found, status = errorStatus(look), options = { allowLocal: this.port.allowLocal }, { origin } = look;
      if (!safeOrigin(origin, options) || !safeOrigin(look.top.origin, options)) return this.withdraw(card, `${ERROR_CODES.site_login_bad_address.ko}.${OTHER_WAY}`);
      if (look.refused) return this.withdraw(card, wall(hostOf(origin), this.choice()), "card.site_login_refused");
      const declined = this.declined(card.projectId, origin, id);
      if (declined) return this.withdraw(card, declined);
      if (status) return this.withdraw(card, pageError(hostOf(origin), status));
      if (alreadyIn(proof)) return this.withdraw(card, `${hostOf(origin)} 은 이미 로그인되어 있는 것으로 보인다. ${this.resume()} 이어서 한다. 그래도 로그인 화면이면 site_login 을 한 번 더 부른다`);
      this.retarget(card, { loginUrl: found.loginUrl, ...this.opened(look, proof, bounced), pending: undefined });
      this.set(id, "ready");
    })().catch(error => { this.gone(error); }).finally(() => { row.looking = false; });
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }
  private withdraw(card: Card, why: string, reason: "card.site_login_gone" | "card.site_login_refused" = "card.site_login_gone"): void {
    this.port.store.transaction(() => {
      if (!serverCards(this.port.store).withdraw(card.decisionId, textRef(reason))) return;
      for (const to of this.askers(card)) this.wake(card, to, formatSystem(`${hostOf(card.target.origin)} 로그인 카드를 거두었다. ${why}.`));
      serverCards(this.port.store).retarget(card, { waiting: [] }, true);
    });
  }
  /** 이미 묻고 있는 카드가 있으면 그 답 글. 다른 팀장이 부르면 함께 깨울 이로 적어 둔다. */
  private same(member: Member, match: (card: Card) => boolean): string | null {
    const found = serverCards(this.port.store).list("site_login", member.projectId).find(card => match(card) && (card.state === "running" || card.state === "asked" && this.port.store.getDecision(card.decisionId)?.status === "open"));
    if (!found) return null;
    const { memberId, waiting = [], origin } = found.target, joins = member.id !== memberId && !waiting.includes(member.id), turns = this.asking(member, found.target.turns);
    if (joins || turns !== found.target.turns) serverCards(this.port.store).retarget(found, { ...(joins ? { waiting: [...waiting, member.id] } : {}), turns }, true);
    return `${hostOf(origin)} 로그인 카드가 이미 올라가 있다. 이 턴을 여기서 끝내고 기다린다. 로그인이 끝나거나 카드가 닫히면 [시스템] 글로 깨운다`;
  }
  // ---- 사이트가 이 브라우저를 막음 ----
  private walled(origin: string): ApiError { return new ApiError(422, wall(hostOf(origin), this.choice()), "site_login_refused"); }
  /** 카드의 사이트가 막았는가. 다른 사이트의 계정으로 로그인하다 그 사이트가 막은 것이면 이 카드에는 아직 다른 길이 있다. */
  private refused(card: Card, look: PageLook | null | undefined): boolean { return !!look?.refused && look.loaded && look.top.origin === this.card(card.decisionId).target.origin; }
  /** 막은 카드를 닫는다. 앱은 닫힌 까닭을 보이지 않으므로 비서가 대표에게 말한다. */
  private async shut(card: Card): Promise<void> {
    const id = card.decisionId, { store } = this.port, { origin } = this.card(id).target, host = hostOf(origin), secretary = store.secretaryModeOn(card.projectId) ? store.getSecretary(card.projectId) : null;
    await this.end();
    // 막힌 것은 비밀번호가 틀린 것이 아니다.
    if (this.row(id).put) this.settle(id, "cleared");
    store.transaction(() => {
      if (this.isOver(this.card(id))) return;
      serverCards(store).retarget(card, { refusedAt: this.now() }, true);
      this.withdraw(this.card(id), wall(host, this.choice()), "card.site_login_refused");
      if (secretary) store.createMessage({ projectId: card.projectId, memberId: secretary.id, who: secretary.name, kind: "알림", text: textRef(this.choice().kind === "aside" ? "chat.site_login_refused_aside" : "chat.site_login_refused", { host }) });
    });
    this.rows.delete(id);
    console.log(`[site-login] ${id} refused`);
  }
  /**
   * 전에 이 브라우저의 로그인을 막은 곳인가(프로젝트와 상관없다). 그 뒤에 로그인된 적이 있으면 아니다.
   * 팀장이 retry 라고 해도, 대표가 막힌 뒤에 이 프로젝트에 말한 것이 있어야 푼다.
   */
  private refusedBefore(projectId: string, origin: string, retry?: boolean): boolean {
    const { db } = this.port.store, { kind } = this.choice(), here = "FROM server_cards WHERE kind = 'site_login' AND json_extract(target_json, '$.origin') = ? AND COALESCE(json_extract(target_json, '$.browser.kind'), 'own') = ?";
    const at = db.query<{ at: number | null }, [string, string]>(`SELECT MAX(json_extract(target_json, '$.refusedAt')) AS at ${here}`).get(origin, kind)?.at;
    if (!at || db.query(`SELECT 1 ${here} AND state = 'done' AND updated_at > ? LIMIT 1`).get(origin, kind, at)) return false;
    return !(retry && db.query("SELECT 1 FROM messages WHERE project_id = ? AND mine = 1 AND at > ? LIMIT 1").get(projectId, new Date(at).toISOString()));
  }
  /** 주소를 바꿔도 되는 카드: 이 팀장이 부탁했고(그 팀장이 없어졌으면 PM), 같은 origin 이고, 대표가 아직 시작하지 않았다. */
  private replaceable(member: Member, origin: string): Card | null {
    return serverCards(this.port.store).list("site_login", member.projectId).find(card => {
      if (card.target.origin !== origin || this.isOver(card) || card.target.pending || this.byHand(card) || this.askers(card)[0] !== member.id) return false;
      const row = this.row(card.decisionId);
      return (row.phase === "ready" || row.phase === "ended") && !row.looking && this.live?.id !== card.decisionId && this.opening !== card.decisionId;
    }) ?? null;
  }
  /** 이 주소가 지금 오류 화면인가. 열지 못했으면 모르는 것이라 아니라고 한다. */
  private async failing(url: string): Promise<boolean> {
    let tab: SiteTab | null = null;
    try { tab = await this.port.browser.session(); return !!errorStatus(await tab.peek(url)); } catch { return false; } finally { await tab?.close().catch(() => undefined); }
  }
  /** 오류 화면이 된 카드의 주소를 바꾼다. 살펴보는 사이에 대표가 시작했거나 카드가 달라졌으면 그대로 둔다. */
  private replace(member: Member, card: Card, { loginUrl, returnUrl, look, proof, bounced }: Awaited<ReturnType<SiteLogins["first"]>> & { returnUrl?: string }): boolean {
    const now = this.replaceable(member, look.origin), id = card.decisionId;
    if (this.closed || now?.decisionId !== id || now.target.loginUrl !== card.target.loginUrl) return false;
    // 앱이 앞 화면을 보고 보낸 것은 받지 않는다.
    this.row(id).attempt = token();
    this.set(id, "ready");
    this.retarget(now, { loginUrl, returnUrl, ...this.opened(look, proof, bounced), turns: this.asking(member, now.target.turns) });
    return true;
  }
  /** 대표가 방금 '로그인하지 않기'를 고른 곳이면 그 답 글. 대표가 이 프로젝트에 새로 말하면 다시 물을 수 있다. */
  private declined(projectId: string, origin: string, but?: string): string | null {
    const cards = serverCards(this.port.store), last = cards.list("site_login", projectId).find(card => card.target.origin === origin && card.decisionId !== but);
    if (!last || !cards.declinedLately(last.decisionId, SITE_LOGIN_LIMITS.skipMs, this.now())) return null;
    return `대표가 ${hostOf(origin)} 로그인을 이번에는 하지 않겠다고 했다. 대표가 새로 말하기 전에는 카드를 올리지 않는다. 로그인 없이 되는 길을 찾고, 없으면 무엇을 못 하는지 보고한다`;
  }
  /**
   * 두 주소를 열어 처음 모습을 적는다. bounced 는 이어서 할 화면이 실제로 이 로그인 화면으로 넘어갔을 때 그 화면의 host.
   * loginUrl 은 카드가 열 주소다: 준 주소는 오류 화면인데 이어서 할 화면이 같은 곳의 로그인 화면으로 넘어가면 그 화면의 주소로 시작한다.
   */
  private async first(loginUrl: string, returnUrl?: string): Promise<{ loginUrl: string; look: PageLook; proof: Proof; bounced?: string }> {
    let tab: SiteTab | null = null;
    try {
      tab = await this.port.browser.session();
      // 둘을 함께 연다: 팀장의 도구가 1분쯤에서 끊는다.
      const [look, back] = await Promise.all([tab.open(loginUrl), returnUrl ? tab.peek(returnUrl) : null]);
      if (returnUrl && back && errorStatus(look) && this.leads(back, returnUrl, look.origin)) { const seen = baselineOf(back, returnUrl); return { loginUrl: returnUrl, look: back, proof: { login: seen, back: seen }, bounced: hostOf(new URL(returnUrl).origin) }; }
      return { loginUrl, look, proof: { login: baselineOf(look, loginUrl), ...(back ? { back: baselineOf(back, returnUrl!) } : {}) }, ...(back && back.origin === look.origin && (back.passwords || back.id) ? { bounced: hostOf(new URL(returnUrl!).origin) } : {}) };
    } catch (error) { throw this.gone(error); } finally { await tab?.close().catch(() => undefined); }
  }
  /** 이어서 할 화면(url)이 그 origin 의 로그인 화면으로 넘어갔는가. 넘어가지 않은 화면의 칸은 로그인 칸이 아닐 수 있다(소식 받기). */
  private leads(look: PageLook, url: string, origin: string): boolean { return look.origin === origin && safeOrigin(look.top.origin, { allowLocal: this.port.allowLocal }) && !errorStatus(look) && !baselineOf(look, url).at && (look.passwords > 0 || look.id); }
  /**
   * 전에 여기서 로그인한 것을 서버가 확인한 바로 그 주소인가. 등록 도메인으로 보지 않는다(여럿이 나눠 쓰는 도메인이 있다).
   * 대표의 글에 그 주소가 있다는 것도 치지 않는다: '거기는 가짜니 들어가지 마'나 붙여 넣은 메일 속 주소일 수 있다.
   */
  private known(origin: string): boolean {
    return !!this.port.store.db.query("SELECT 1 FROM server_cards WHERE kind = 'site_login' AND state = 'done' AND json_extract(target_json, '$.origin') = ? AND json_extract(result_json, '$.by') != 'owner_said' LIMIT 1").get(origin);
  }
  /** 로그인하다 닿은 주소인데, 처음 보는 곳이고 대표도 아직 확인하지 않았는가. 카드와 등록 도메인이 같으면 카드에서 이미 확인한 곳이다. */
  private strange(card: Card, origin: string): boolean {
    const { target } = card, { trusted } = this.row(card.decisionId);
    if (trusted.has(origin) || this.known(origin)) return false;
    return target.newSite && !trusted.has(target.origin) || registrableDomain(hostOf(origin)) !== target.domain;
  }

  // ---- 상태 ----
  private card(id: string): Card {
    const card = serverCards(this.port.store).get(id);
    if (card?.kind !== "site_login") throw new ApiError(404, "결재를 찾을 수 없습니다", "decision_not_found");
    return card as Card;
  }
  /** 아직 답을 기다리는 카드. */
  private open(id: string): Card {
    const card = this.card(id);
    if (this.isOver(card)) throw refuse(409, "site_login_closed");
    if (!this.available()) throw refuse(503, "site_login_no_browser");
    return card;
  }
  /** 값을 받거나 화면을 열어도 되는 카드. 비밀번호를 받아 든 채 내려받기를 기다리지 않는다. */
  private usable(id: string): Card {
    const card = this.open(id);
    if (this.byHand(card)) throw refuse(409, "site_login_by_hand");
    if (this.preparing(card)) throw refuse(409, "site_login_stale");
    return card;
  }
  /** 아직 열어 보지 않았거나, 브라우저가 없어졌거나 바꾸는 중이다. */
  private preparing(card: Card): Exclude<BrowserReady, { ready: true }> | null {
    const { phase } = this.row(card.decisionId);
    if (this.byHand(card)) return null;
    if (!card.target.pending && (this.live || phase !== "ready" && phase !== "ended" && phase !== "unsure")) return null;
    const ready = this.ready();
    if (!ready.ready) return ready;
    if (!card.target.pending) return null;
    this.look(card);
    return { ready: false, percent: 100 };
  }
  private isOver(card: Card): boolean { return card.state !== "asked" || this.port.store.getDecision(card.decisionId)?.status !== "open"; }
  private row(id: string): Row {
    let row = this.rows.get(id);
    if (!row) {
      // 넣던 중에 서버가 꺼졌다: 됐는지 모르므로 빈 칸부터 보이지 않고 확인하게 한다.
      const card = serverCards(this.port.store).get(id) as Card | null, unsure = !!card && this.recent(card.target.unsureAt).length > 0;
      this.rows.set(id, row = { phase: unsure ? "unsure" : "ready", ...(unsure ? { reason: "unclear" as const } : {}), attempt: token(), trusted: new Set() });
    }
    return row;
  }
  private set(id: string, phase: SiteLoginPhase, reason?: SiteLoginReason, more: Pick<Row, "origin" | "fields" | "newSite"> = {}): void {
    Object.assign(this.row(id), { phase, reason, origin: undefined, fields: undefined, newSite: undefined, ...more });
    console.log(`[site-login] ${id} ${phase}${reason ? ` ${reason}` : ""}`);
  }
  private recent(times: readonly number[] | undefined): number[] { const since = this.now() - SITE_LOGIN_LIMITS.wrongMs; return (times ?? []).filter(at => at > since); }
  /** 24시간 안에 이 주소에서 틀린 수, 결과를 모르는 것까지 더한 수, 인증번호가 틀린 수. */
  private counts(origin: string): { wrong: number; tries: number; codes: number } {
    const sum = { wrong: 0, tries: 0, codes: 0 };
    for (const target of this.cardsAt(origin)) {
      const wrong = this.recent(target.wrongAt).length;
      sum.wrong += wrong; sum.tries += wrong + this.recent(target.unsureAt).length; sum.codes += this.recent(target.codeAt).length;
    }
    return sum;
  }
  /** 비밀번호를 넣기 바로 앞에 적는다. 여기서 서버가 꺼져도 센 것이 남는다. */
  private trying(id: string): void {
    const card = this.card(id);
    serverCards(this.port.store).retarget(card, { unsureAt: [...this.recent(card.target.unsureAt), this.now()] }, true);
    this.row(id).put = true;
  }
  /** 넣은 것의 결과를 알았다. cleared 는 넣지 않았거나 비밀번호가 맞아 마지막 것을 지우고, wrong 은 모르던 것을 모두 틀린 것으로 옮긴다. */
  private settle(id: string, how: "cleared" | "wrong"): void {
    const card = this.card(id), left = this.recent(card.target.unsureAt);
    this.row(id).put = false;
    if (!left.length) return;
    if (how === "cleared") serverCards(this.port.store).retarget(card, { unsureAt: left.slice(0, -1) }, true);
    else this.retarget(card, { unsureAt: [], wrongAt: [...this.recent(card.target.wrongAt), ...left] });
  }
  private cardsAt(origin: string): (Card["target"] & { id: string })[] {
    return this.port.store.db.query<{ id: string; target: string }, [string]>("SELECT decision_id AS id, target_json AS target FROM server_cards WHERE kind = 'site_login' AND json_extract(target_json, '$.origin') = ?").all(origin)
      .map(row => ({ ...JSON.parse(row.target) as Card["target"], id: row.id }));
  }

  async state(id: string, viewer?: string): Promise<SiteLoginState> {
    const card = this.card(id), row = this.rows.get(id);
    if (row?.busy && !this.isOver(card) && this.now() - (row.busyAt ?? 0) > 4_000) { row.busyAt = this.now(); await this.checkBusy(row); }
    return this.view_(this.card(id), viewer);
  }
  private view_(card: Card, viewer?: string): SiteLoginState {
    const id = card.decisionId, row = this.row(id), { target } = card, over = this.isOver(card), wait = over || !this.available() ? null : this.preparing(card), live = this.live?.id === id ? this.live : null;
    const origin = row.origin ?? target.origin, host = hostOf(origin), { wrong, tries } = this.counts(target.origin), newSite = row.origin ? row.newSite : target.newSite;
    const phase: SiteLoginPhase = !over ? row.phase : card.state === "done" ? "done" : card.state === "running" ? "checking" : "closed";
    const browser = target.browser ? { browser: target.browser } : {};
    if (wait) return { id, ...browser, phase: "preparing", ...(wait.problem ? { reason: wait.problem } : {}), attempt: row.attempt, origin, host, domain: registrableDomain(host), ...(newSite ? { newSite: true as const } : {}), fields: { id: false, password: false }, wrong,
      progress: { ...(wait.percent === undefined ? {} : { percent: wait.percent }), ...(wait.updating ? { updating: true as const } : {}) } };
    const locked = (phase === "ready" || phase === "ended") && tries >= SITE_LOGIN_LIMITS.stop;
    return { id, ...browser, ...(row.busy && !over ? { busy: row.busy } : {}), phase: locked ? "ended" : phase, ...(over ? {} : locked ? { reason: "too_many" as const } : row.reason ? { reason: row.reason } : {}), attempt: row.attempt, origin, host, domain: registrableDomain(host),
      ...(newSite ? { newSite: true as const } : {}), fields: row.fields ?? target.fields, ...(target.viewOnly ? { viewOnly: target.viewOnly } : {}), wrong, ...(tries >= SITE_LOGIN_LIMITS.warn ? { lockWarning: true as const } : {}),
      ...(live && !over ? { expiresAt: new Date(Math.min(live.until, live.hardUntil)).toISOString() } : {}), ...(live?.key && !over ? { viewing: viewer === undefined || live.viewer === viewer } : {}) };
  }

  // ---- 카드의 칸으로 넣기 ----
  /** secret 은 어떻게 끝나든 여기서 지운다. 돌려준 뒤에도 일은 이어진다. */
  async submit(id: string, head: SiteLoginSubmitHead, secret: Uint8Array): Promise<SiteLoginState> {
    let handed = false;
    try {
      const card = this.usable(id), row = this.row(id), { target } = card, code = head.kind === "code", was = { ...row };
      if (head.attempt !== row.attempt || row.phase === "sending" || row.phase === "checking" || code !== (row.phase === "code")) throw refuse(409, "site_login_stale");
      if (head.origin !== (row.origin ?? target.origin)) throw refuse(409, "site_login_moved");
      const fields = row.fields ?? target.fields, next = row.reason === "password_next" && !!row.fields;
      if (!code) {
        if (this.counts(target.origin).tries >= SITE_LOGIN_LIMITS.stop) throw refuse(409, "site_login_too_many");
        if (target.viewOnly) throw refuse(409, "site_login_focus");
        if (head.kind !== (fields.password ? "password" : "id") || fields.id && !next && !head.id?.trim()) throw new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");
      }
      // 이어지는 단계에서 다른 주소로 넘어갔을 때도 묻는다.
      if ((row.origin ? row.newSite : target.newSite) && !head.confirmNew) throw refuse(409, "site_login_confirm_new");
      if (head.kind === "id" ? secret.length > 0 : !plain(secret)) throw new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");
      this.free(id);
      // 기다리기 전에 맡는다: 두 기기가 함께 눌러도 한 번만 넣는다.
      row.attempt = token(); row.phase = "sending"; row.reason = undefined; row.busy = undefined;
      if (this.port.browser.busy && await this.checkBusy(row)) {
        Object.assign(row, { attempt: was.attempt, phase: was.phase, reason: was.reason });
        throw refuse(409, "site_login_busy");
      }
      if (head.confirmNew) row.trusted.add(head.origin);
      handed = true;
      this.background(id, async () => {
        try { await this.send(this.open(id), head, secret, next); } finally { wipe(secret); }
      });
      return this.view_(card);
    } finally { if (!handed) wipe(secret); }
  }
  private free(id: string): void { if (this.live && this.live.id !== id || this.opening && this.opening !== id) throw refuse(409, "site_login_other"); }

  private async send(card: Card, head: SiteLoginSubmitHead, secret: Uint8Array, next: boolean): Promise<void> {
    const id = card.decisionId, code = head.kind === "code";
    // 인증번호와 '비밀번호 다음' 은 살아 있는 탭에 이어 넣는다. 그 밖에는 늘 새 탭이다: 누가 미리 붙어 있을 수 없다.
    if ((code || next) && !this.live) return this.set(id, "ended", "expired");
    if (!code && !next) { await this.end(); await this.start(card); card = this.card(id); }
    const live = this.live!, tag = mark(), first = await live.tab.look(tag);
    live.typed = true;
    if (!first) return this.fail(id);
    const { look } = first;
    if (this.refused(card, look)) return this.shut(card);
    if (code && !look.code) return this.judged(card, head.kind, "verify");
    // 칸이 없다: 그 사이 다른 길로 로그인됐을 수 있다(Mac 에서 직접, 다른 프로젝트의 카드, 확인하던 중에 꺼진 서버).
    if (!code && !look.passwords && !look.id && await this.verify(card, live.tab) === "in") return this.finish(card, live.by);
    if (!code && !next && errorStatus(look)) { await this.end(); this.complain(card, errorStatus(look)); this.retarget(card, { viewOnly: "no_form" }); return this.set(id, "ready"); }
    if (look.origin !== head.origin || !safeOrigin(look.origin, { allowLocal: this.port.allowLocal })) return this.moved(card, look);
    if (!code) {
      const blocked = viewOnlyOf(look);
      if (blocked) { await this.end(); this.retarget(card, { viewOnly: blocked }); return this.set(id, "ready"); }
      if ((look.passwords > 0) !== (head.kind === "password")) { await this.end(); this.retarget(card, { fields: { id: look.id, password: look.passwords > 0 } }); return this.set(id, "ready"); }
    }
    live.by = "form";
    let put: PutResult = "sent";
    // 여는 동안 다른 기기에서 '로그인하지 않기'를 눌렀으면 넣지 않는다.
    this.open(id);
    if (!code && look.id && head.id) put = await live.tab.fillId({ mark: tag, origin: head.origin, id: head.id.trim(), press: head.kind === "id" });
    if (put === "sent" && head.kind !== "id") {
      this.open(id);
      if (!code) this.trying(id);
      try { put = await live.tab.put({ field: code ? "code" : "pw", mark: tag, origin: head.origin, ...(code && look.codeBoxes ? { boxes: true } : {}) }, secret); } finally { wipe(secret); }
      if (!code && put !== "sent") this.settle(id, "cleared");
    }
    if (put === "moved" || put === "insecure") return this.moved(card, (await live.tab.look().catch(() => null))?.look ?? null);
    if (put !== "sent") { await live.tab.clear().catch(() => undefined); return this.fail(id); }
    this.set(id, "checking");
    await this.watch(card, head.kind, first);
  }
  /** 다시 연 화면이 카드를 만들 때와 다르면(그림 문자가 없어짐, 칸이 생김) 카드의 칸을 고친다. */
  private async reopen(card: Card): Promise<PageLook> {
    const look = await this.start(card), viewOnly = viewOnlyOf(look);
    if (!errorStatus(look) && look.origin === card.target.origin && card.target.viewOnly && viewOnly !== card.target.viewOnly) this.retarget(card, { viewOnly, fields: { id: look.id, password: look.passwords > 0 } });
    return look;
  }
  /** 대표가 볼 화면을 연다. 오류 화면이면 닫고, 무엇이 문제이고 무엇을 하면 되는지 알린다. */
  private async enter(card: Card): Promise<void> {
    const look = await this.reopen(card), status = errorStatus(look);
    if (this.refused(card, look)) { await this.shut(card); throw refuse(409, "site_login_refused"); }
    if (!status) return;
    await this.end();
    this.complain(card, status);
    throw refuse(409, "site_login_page_error");
  }
  /** 카드의 주소가 오류 화면이 됐다. 부탁한 팀장에게 새 주소를 달라고 한다(주소마다 한 번). */
  private complain(card: Card, status: number): void {
    const row = this.row(card.decisionId), { loginUrl, origin } = card.target, [to] = this.askers(card);
    if (row.bad === loginUrl || !to) return;
    row.bad = loginUrl;
    this.wake(card, to, formatSystem(`대표가 ${hostOf(origin)} 로그인 카드를 열었는데 로그인할 수 없었다. ${pageError(hostOf(origin), status)}. 새 주소를 주면 올라가 있는 카드의 주소가 바뀐다.`));
  }
  /** 카드의 주소를 연다. 값이 지나 오류 화면이 됐어도, 이어서 할 화면이 같은 곳의 로그인 화면으로 넘어가면 그 주소로 연다. */
  private async start(card: Card): Promise<PageLook> {
    const { loginUrl, returnUrl, origin, before } = card.target, look = await this.begin(card.decisionId, loginUrl), { tab } = this.live!;
    if (!returnUrl || returnUrl === loginUrl || !errorStatus(look)) return look;
    const back = await tab.peek(returnUrl).catch(() => null);
    if (!back || !this.leads(back, returnUrl, origin)) return look;
    const fresh = await tab.open(returnUrl);
    if (!this.leads(fresh, returnUrl, origin)) return fresh;
    serverCards(this.port.store).retarget(card, { loginUrl: returnUrl, before: { ...before, login: baselineOf(fresh, returnUrl) } }, true);
    return fresh;
  }
  private async begin(id: string, url: string): Promise<PageLook> {
    this.free(id);
    // 두 번 누른 것이 탭을 둘 열지 않게.
    if (this.opening) throw refuse(409, "site_login_stale");
    this.opening = id;
    let tab: SiteTab | null = null;
    try {
      tab = await this.port.browser.session();
      const look = await tab.open(url);
      if (this.closed) throw new BrowserGone("서버가 꺼짐");
      const at = this.now();
      this.live = { id, tab, until: at + this.limits.viewMs, hardUntil: at + this.limits.totalMs, by: "mac", seq: 0 };
      this.timer ??= setInterval(() => void this.sweep(), 5_000);
      this.timer.unref?.();
      return look;
    } catch (error) { await tab?.close().catch(() => undefined); throw error; } finally { this.opening = null; }
  }
  /** 실제로 열린 주소가 카드와 다르다. 넣지 않고 새 주소를 카드에 적는다. */
  private async moved(card: Card, look: PageLook | null): Promise<void> {
    await this.end();
    // 주소는 그대로인데 비밀번호를 암호화하지 않고 보내는 화면이다. 다시 눌러도 같으므로 칸을 거둔다.
    if (look?.origin === card.target.origin && !look.action) { this.retarget(card, { viewOnly: "insecure" }); return this.set(card.decisionId, "ready"); }
    if (look && safeOrigin(look.origin, { allowLocal: this.port.allowLocal }) && look.origin !== card.target.origin) {
      const domain = registrableDomain(hostOf(look.origin)), viewOnly = viewOnlyOf(look);
      this.retarget(card, { origin: look.origin, domain, ...(domain === card.target.domain ? {} : { from: undefined }), newSite: !this.known(look.origin), fields: { id: look.id, password: look.passwords > 0 }, viewOnly });
    }
    this.set(card.decisionId, "ready", "moved");
  }
  private retarget(card: Card, patch: Partial<Card["target"]>): void { serverCards(this.port.store).retarget(card, patch); }
  private async fail(id: string): Promise<void> { await this.end(); this.set(id, "ready", "failed"); }

  /** 누른 뒤의 화면을 보고 정한다. 다시 넣지 않는다. */
  private async watch(card: Card, sent: SiteLoginSubmitHead["kind"], before: Seen): Promise<void> {
    const started = this.now(), { tab } = this.live!;
    for (;;) {
      await Bun.sleep(this.limits.pollMs);
      if (this.live?.tab !== tab) throw new BrowserGone("닫힘");
      // 사이트가 되물으며 멈춰 있다('다른 곳의 접속을 끊을까요?'). 대표가 화면을 보며 답하게 탭을 둔다.
      if (tab.asking?.()) { this.live!.until = this.now() + this.limits.viewMs; return this.set(card.decisionId, "unsure", "unclear"); }
      const elapsed = this.now() - started, seen = await tab.look().catch(error => { if (this.live?.tab === tab && elapsed < this.limits.watchMs) return null; throw error; });
      if (this.refused(card, seen?.look)) return this.shut(card);
      const found = judge(sent, before, seen, elapsed);
      if (found !== "wait") return this.judged(card, sent, found, seen?.look);
      if (elapsed >= this.limits.watchMs) return this.judged(card, sent, "verify");
    }
  }
  private async judged(card: Card, sent: SiteLoginSubmitHead["kind"], found: Exclude<ReturnType<typeof judge>, "wait">, look?: PageLook): Promise<void> {
    const id = card.decisionId, live = this.live, at = this.now();
    if (!live) return this.set(id, "ended", "expired");
    const keep = (ms: number) => { live.until = at + ms; };
    const { target } = this.card(id);
    switch (found) {
      case "wrong":
        await live.tab.clear().catch(() => undefined);
        await this.end();
        // 아이디만 넣은 것은 세지 않는다: 비밀번호를 틀린 것이 아니라 계정이 잠기지 않는다.
        if (sent === "password") this.settle(id, "wrong");
        // 번호를 넣었더니 처음 화면으로 돌아왔다.
        if (sent === "code") this.retarget(card, { wrongAt: [...this.recent(target.wrongAt), at] });
        return this.set(id, "ready", "wrong");
      // 번호를 묻는 것은 비밀번호가 맞았다는 뜻이다.
      case "code": if (sent === "password") this.settle(id, "cleared"); return this.askCode(card, look!);
      case "wrong_code":
        await live.tab.clear().catch(() => undefined);
        serverCards(this.port.store).retarget(card, { codeAt: [...this.recent(target.codeAt), at] }, true);
        return this.askCode(card, look!, "wrong_code");
      case "password_next": keep(this.limits.codeMs); return this.set(id, "ready", "password_next", { ...this.step(card, look!), fields: { id: false, password: true } });
      case "unsent": await live.tab.clear().catch(() => undefined); if (sent === "password") this.settle(id, "cleared"); keep(this.limits.viewMs); return this.set(id, "unsure", "unclear");
      case "change_password": case "blocked": keep(this.limits.viewMs); return this.set(id, "unsure", found);
      case "verify": {
        const result = await this.verify(card, live.tab);
        if (result === "in") return this.finish(card, live.by);
        if (result === "out") {
          this.settle(id, "wrong");
          // 아직 로그인 화면이다. 대표가 만지던 화면이 아니면 닫고 칸을 다시 보인다.
          if (!live.held) { await this.end(); return this.set(id, "ready", "still_out"); }
        }
        keep(this.limits.viewMs);
        return this.set(id, "unsure", result === "out" ? "still_out" : "unclear");
      }
    }
  }
  /** 이어지는 단계의 주소. 카드에서 확인한 곳이 아니면 앱이 한 번 더 묻는다. */
  private step(card: Card, look: PageLook): Pick<Row, "origin" | "newSite"> { return { origin: look.origin, newSite: this.strange(card, look.origin) }; }
  /** 번호 칸을 보인다. 번호가 여러 번 틀렸으면 거두고 화면을 보며 하게 한다. */
  private askCode(card: Card, look: PageLook, reason?: "wrong_code"): void {
    const locked = this.counts(card.target.origin).codes >= SITE_LOGIN_LIMITS.codeStop;
    if (!reason || locked) this.live!.until = this.now() + (locked ? this.limits.viewMs : this.limits.codeMs);
    if (locked) this.set(card.decisionId, "unsure", "code_locked"); else this.set(card.decisionId, "code", reason, this.step(card, look));
  }
  /** 새 탭에서 다시 열어 처음과 견준다. 화면을 열지 못했으면(인터넷이 끊김) 모른다고 한다. */
  private async verify(card: Card, tab: SiteTab): Promise<ReturnType<typeof verdict>> {
    const { before, loginUrl, returnUrl } = card.target;
    let login: Baseline, back: Baseline | undefined;
    try {
      back = returnUrl && before.back ? baselineOf(await tab.peek(returnUrl), returnUrl) : undefined;
      login = baselineOf(await tab.peek(loginUrl), loginUrl);
    } catch (error) { if (error instanceof PageFailed) return "unclear"; throw error; }
    const here = await tab.look().catch(() => null);
    return verdict(before, { login, ...(back ? { back } : {}) }, here?.look);
  }
  private async finish(card: Card, by: SiteLoginBy): Promise<void> {
    await this.end();
    await this.port.browser.keep?.().catch(() => undefined);
    // 카드를 닫는 것과 팀장에게 줄 글을 함께 적는다. 사이에 서버가 꺼지면 팀장이 영영 깨지 않는다.
    const done = this.port.store.transaction(() => { const done = serverCards(this.port.store).complete(card.decisionId, { by }); if (done) this.done(card, by); return done; });
    if (done) { this.row(card.decisionId).put = false; this.set(card.decisionId, "done"); }
  }
  /** 된 뒤의 일: 틀린 수를 지우고 팀장과 함께 기다리던 이를 깨운다. */
  private done(card: Card, by: SiteLoginBy): void {
    const { origin } = this.card(card.decisionId).target, cards = serverCards(this.port.store);
    for (const { id, wrongAt, unsureAt, codeAt } of this.cardsAt(origin)) if (wrongAt.length || unsureAt?.length || codeAt?.length) cards.retarget(this.card(id), { wrongAt: [], unsureAt: [], codeAt: [] });
    for (const to of this.askers(card)) this.wake(card, to, formatSystem(`${hostOf(origin)} 로그인이 끝났다.${by === "owner_said" ? " 서버는 확인하지 못했고 대표가 됐다고 했다. 로그인 화면이 다시 나오면 또 부탁하지 말고 무엇이 보이는지 보고한다." : ""} ${this.resume()} 하던 일을 이어서 한다. 로그인 말고 다른 일의 허락은 아니다.`));
  }

  /** 카드가 로그인 없이 닫혔다. 카드를 올린 팀장에게는 보통 결재 길로 가고, 함께 기다리던 팀장에게는 여기서 알린다. */
  dropped(id: string): void {
    const card = serverCards(this.port.store).get(id) as Card | null, waiting = card?.kind === "site_login" ? card.target.waiting ?? [] : [];
    if (!card || !waiting.length || card.state === "done" || card.state === "running" || !this.isOver(card)) return;
    this.port.store.transaction(() => {
      serverCards(this.port.store).retarget(card, { waiting: [] }, true);
      for (const to of waiting) if (this.port.store.getMember(to)) this.wake(card, to, formatSystem(`기다리던 ${hostOf(card.target.origin)} 로그인 카드가 로그인하지 않고 닫혔다. 로그인 없이 되는 길을 찾고, 없으면 무엇을 못 하는지 보고한다.`));
    });
  }

  // ---- 로그인했어요 · Mac 에서 직접 ----
  async check(id: string, sure: boolean): Promise<SiteLoginState> {
    const hand = this.open(id);
    if (this.byHand(hand)) { await this.finish(hand, "owner_said"); return this.view_(this.card(id)); }
    const card = this.usable(id), row = this.row(id);
    if (row.phase === "sending" || row.phase === "checking") return this.view_(card);
    if (sure) {
      if (row.phase !== "unsure") throw refuse(409, "site_login_stale");
      await this.finish(card, "owner_said");
      return this.view_(this.card(id));
    }
    this.free(id);
    row.attempt = token();
    this.set(id, "checking");
    this.background(id, async () => {
      if (!this.live) await this.reopen(card);
      if (this.refused(card, (await this.live!.tab.look().catch(() => null))?.look)) return this.shut(card);
      await this.judged(this.card(id), "password", "verify");
    });
    return this.view_(card);
  }
  /** 옛 앱의 '로그인했어요'(cards/site-login.ts). 던지지 않는다: 확인하지 못하면 카드를 다시 연다. */
  async answered(card: Card): Promise<ServerCardOutcome<"site_login">> {
    const { target } = card, aside = target.browser?.kind === "aside";
    let found: ReturnType<typeof verdict> = "unclear", tab: SiteTab | null = null;
    if (this.byHand(card)) { this.rows.delete(card.decisionId); this.done(card, "owner_said"); return { state: "done", result: { by: "owner_said" } }; }
    if (this.live?.id === card.decisionId) await this.end();
    try { tab = await this.port.browser.session(); await tab.open(target.loginUrl); found = await this.verify(card, tab); } catch (error) { this.gone(error); } finally { await tab?.close().catch(() => undefined); }
    this.rows.delete(card.decisionId);
    if (found === "in") { await this.port.browser.keep?.().catch(() => undefined); this.done(card, "mac"); return { state: "done", result: { by: "mac" } }; }
    // Aside 는 대표가 평소 쓰는 브라우저라 카드 밖에서 로그인했을 수 있다. 확인하지 못하면 한 번 더 묻고, 다시 누르면 대표의 말로 받는다.
    if (aside && found === "unclear" && target.asked > 0 && this.port.browser.prepare?.().ready !== false) { this.done(card, "owner_said"); return { state: "done", result: { by: "owner_said" } }; }
    if (aside) return { state: "changed", reason: textRef(this.port.browser.prepare?.().ready === false ? "card.site_login_no_aside" : found === "out" ? "card.site_login_not_yet" : "card.site_login_unsure"), target: { ...this.card(card.decisionId).target, asked: target.asked + 1 } };
    // 옛 앱에는 값을 넣는 칸도 창을 여는 단추도 없다. 확인되지 않았으면 로그인했을 리가 없으므로 대표의 말로 받지 않는다.
    return { state: "changed", reason: textRef("card.site_login_update"), target: { ...this.card(card.decisionId).target, asked: target.asked + 1 } };
  }
  async show(id: string): Promise<SiteLoginState> {
    const card = this.usable(id), row = this.row(id);
    if (row.phase === "sending" || row.phase === "checking") throw refuse(409, "site_login_stale");
    await this.guard(id, async () => {
      if (this.live?.id !== id) await this.enter(card);
      const live = this.live!;
      live.held = true;
      // 대표가 그 탭을 쓰는 동안 닫지 않는다.
      live.until = live.hardUntil = this.now() + this.limits.totalMs;
      live.key = undefined;
      await live.tab.show();
      this.set(id, "ready");
    });
    return this.view_(card);
  }

  // ---- 화면 보며 로그인 ----
  async view(id: string, size: { width: number; height: number }, viewer: string): Promise<SiteLoginViewStart> {
    const card = this.usable(id), row = this.row(id);
    if (row.phase === "sending" || row.phase === "checking") throw refuse(409, "site_login_stale");
    await this.guard(id, async () => {
      if (this.live?.id !== id) await this.enter(card);
      const live = this.live!;
      await live.tab.size(size.width, size.height);
      Object.assign(live, { key: token(), viewer, by: "view", held: true, seenAt: this.now(), until: this.now() + this.limits.viewMs, shown: undefined, frame: undefined });
      row.attempt = token();
      this.set(id, "view");
    });
    return { state: this.view_(card, viewer), key: this.live!.key! };
  }
  private watching(id: string, key: string, viewer: string): Live {
    this.open(id);
    const live = this.live;
    if (live?.id !== id) throw refuse(409, "site_login_gone");
    if (!live.key || live.key !== key || live.viewer !== viewer) throw refuse(403, "site_login_not_viewing");
    live.seenAt = this.now();
    return live;
  }
  /** 바뀐 그림이 없으면 null. */
  async frame(id: string, key: string, viewer: string, after: number): Promise<SiteLoginFrame | null> {
    const until = Date.now() + this.limits.frameMs;
    for (;;) {
      const live = this.watching(id, key, viewer);
      if (live.frame && (live.seq > after || after > live.seq)) return live.frame;
      const shot = await this.guard(id, () => live.shooting ??= live.tab.shot().finally(() => { live.shooting = undefined; }));
      this.watching(id, key, viewer);
      const { image, look, popup, dialog, focus, origin, app } = shot, host = hostOf(origin);
      if (this.refused(this.card(id), look)) { await this.shut(this.card(id)); throw refuse(409, "site_login_refused"); }
      const shown = createHash("sha1").update(image).update(JSON.stringify([origin, focus, popup, dialog, app])).digest("base64");
      if (shown !== live.shown) {
        live.shown = shown;
        const form = !!look && !popup && look.passwords === 1 && look.id && !viewOnlyOf(look) && !card_(this.card(id)).viewOnly;
        live.frame = { seq: live.seq = ++this.shots, image, origin, host, domain: registrableDomain(host), secure: safeOrigin(origin, { allowLocal: this.port.allowLocal }), ...(focus ? { focus } : {}), ...(form ? { form: true as const } : {}), ...(popup ? { popup: true as const } : {}), ...(dialog ? { dialog: { text: dialog } } : {}), ...(app ? { app: true as const } : {}) };
      }
      if (live.frame && (live.seq > after || after > live.seq)) return live.frame;
      if (Date.now() >= until) return null;
      await Bun.sleep(Math.min(300, this.limits.frameMs));
    }
  }
  async input(id: string, key: string, viewer: string, input: SiteLoginInput): Promise<void> {
    const live = this.watching(id, key, viewer);
    live.until = this.now() + this.limits.viewMs;
    await this.guard(id, () => live.tab.input(input));
  }
  /** 초점이 있는 칸에 넣는다. 넣을 때마다 submit 과 같은 것을 본다. secret 은 어떻게 끝나든 지운다. */
  async text(id: string, key: string, viewer: string, head: SiteLoginTextHead, secret: Uint8Array): Promise<void> {
    try {
      const live = this.watching(id, key, viewer), row = this.row(id);
      if (!plain(secret)) throw new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");
      if (this.port.browser.busy && await this.checkBusy(this.row(id))) throw refuse(409, "site_login_busy");
      const tag = mark(), focus = await this.guard(id, () => live.tab.markFocus(tag));
      if (!focus || head.hidden && !focus.password) throw refuse(409, "site_login_focus");
      if (focus.origin !== head.origin) throw refuse(409, "site_login_moved");
      if (!safeOrigin(focus.origin, { allowLocal: this.port.allowLocal })) throw refuse(409, "site_login_insecure");
      // 가짜 화면이 칸을 숨겨 화면 보기로 이끌 수도 있다. 처음 보는 주소마다 한 번 묻는다.
      if (head.confirmNew) row.trusted.add(focus.origin);
      if (this.strange(this.card(id), focus.origin)) throw refuse(409, "site_login_confirm_new");
      this.watching(id, key, viewer);
      live.until = this.now() + this.limits.viewMs;
      live.typed = true;
      const put = await this.guard(id, () => live.tab.put({ field: "focus", mark: tag, origin: focus.origin, ...(head.hidden ? { onlyPassword: true } : {}) }, secret));
      if (put !== "sent") throw refuse(409, put === "moved" ? "site_login_moved" : put === "insecure" ? "site_login_insecure" : "site_login_focus");
    } finally { wipe(secret); }
  }

  // ---- 끝 ----
  async stop(id: string): Promise<SiteLoginState> {
    const card = this.card(id), row = this.row(id);
    // 넣는 중이면 결과를 본 뒤에 닫힌다.
    if ((this.live?.id === id || row.phase === "unsure") && row.phase !== "sending" && row.phase !== "checking") { if (this.live?.id === id) await this.end(); row.attempt = token(); this.set(id, "ready"); }
    return this.view_(card);
  }
  private async end(): Promise<void> {
    const live = this.live;
    this.live = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await live?.tab.close().catch(() => undefined);
  }
  /** 시간이 지났거나 카드가 닫혔으면 탭을 닫는다. */
  async sweep(): Promise<void> {
    const live = this.live;
    if (!live) return;
    const row = this.row(live.id), working = row.phase === "sending" || row.phase === "checking";
    let over = true;
    try { over = this.isOver(this.card(live.id)); } catch { /* 프로젝트가 지워짐 */ }
    if (over && !working) { this.rows.delete(live.id); return this.end(); }
    if (working || this.now() < Math.min(live.until, live.hardUntil)) return;
    await this.end();
    row.attempt = token();
    this.set(live.id, "ended", "expired");
  }
  private gone(error: unknown): Error {
    if (error instanceof ApiError) return error;
    console.warn(`[site-login] 브라우저를 쓰지 못했습니다${error instanceof BrowserGone ? `: ${error.message}` : ""}`);
    return refuse(503, "site_login_no_answer");
  }
  /** 브라우저가 답하지 않으면 세션을 닫고 대표가 읽을 오류로 바꾼다. 오류의 글은 싣지 않는다(화면의 글이 섞일 수 있다). */
  private async guard<T>(id: string, work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (error) {
      if (error instanceof ApiError) throw error;
      if (this.live?.id === id) await this.end();
      this.row(id).attempt = token();
      this.set(id, "ended", "failed");
      throw this.gone(error);
    }
  }
  private background(id: string, work: () => Promise<void>): void {
    const task = work().catch(async error => {
      if (this.live?.id === id) await this.end();
      if (this.closed) return;
      this.gone(error);
      // 카드가 그 사이 닫혔으면 적을 것이 없다.
      if (error instanceof ApiError && error.code === "site_login_closed") { this.rows.delete(id); return; }
      // 비밀번호를 넣은 뒤였으면 됐을 수도 있다. 다시 넣게 하지 않고 먼저 확인하게 한다.
      const row = this.row(id), put = row.put;
      row.put = false;
      this.set(id, put ? "unsure" : "ended", put ? "unclear" : "failed");
    });
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }
  /** 뒤에서 도는 일이 끝날 때까지(시험과 종료). */
  async idle(): Promise<void> { while (this.tasks.size) await Promise.all(this.tasks); }
  async close(): Promise<void> {
    clearTimeout(this.again);
    this.closed = true;
    await this.end();
    await Promise.race([this.idle(), Bun.sleep(3_000)]);
  }
}
const card_ = (card: Card): Card["target"] => card.target;
