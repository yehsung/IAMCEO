// 0.4.0: IAMCEO 브라우저의 탭 하나. 화면을 읽고, 누르고, 치고, 그림을 받는다. 로그인 탭(login-tab.ts)과 팀의 도구가 함께 쓴다.
//
// - 우리 코드는 사이트와 떨어진 세계(createIsolatedWorld)에서 돈다. 사이트의 스크립트가 보거나 바꾸지 못한다.
// - 로그인 탭에서는 Runtime.enable·Log.enable·Fetch.enable 을 부르지 않는다. 콘솔 글과 requestPaused 에 비밀번호가 실려 온다.
// - 새 창과 다른 출처 프레임은 멈춘 채로 붙는다. 필요한 명령을 한꺼번에 쓰고 끝에 runIfWaitingForDebugger 를 쓴다(답을 기다리면 영영 멈춘다).
import { hostOf, registrableDomain } from "../site-login/address.ts";
import { CdpError, PIPE_LIMITS, type CdpEvent, type SendOptions } from "./pipe.ts";
import { appScheme } from "./guard.ts";
import { fieldOf, listFields, pickFields, secretFields, secretKind, veilField, veilFields, type SecretKind, type SecretScene, type SiteField } from "./secret.ts";

/** 탭의 주인. 새 창은 연 탭의 주인을 물려받는다. */
export type TabOwner = "login" | `team:${string}`;
export interface TabHost {
  send(method: string, params: Record<string, unknown>, sessionId?: string, options?: SendOptions): Promise<any>;
  secret(sessionId: string, bytes: Uint8Array, to: { contextId: number; code: string; rest: readonly unknown[] }): Promise<any>;
  /** 이 탭이 여는 문서의 주소를 보내기 전에 본다(팀 탭만). */
  allowed(tab: Tab, url: string): Promise<boolean>;
}
/** 화면 하나 안의 프레임. 부를 때마다 새로 찾는다. */
export interface TabFrame { sessionId: string; frameId: string; contextId: number }
export interface TabDialog { text: string; kind: "confirm" | "prompt" }
/** 내려받는 파일. path 는 브라우저가 놓은 자리(guid 이름)이고 state 가 done 일 때 온전하다. */
export interface TabDownload { guid: string; name: string; bytes: number; state: "going" | "done" | "failed" | "too_big" | /** 작업 폴더로 옮겼거나 알렸다. */ "taken"; path: string }

/** 글이 다 나왔는지와 상관없는 요청. 이것만 남았으면 화면이 더 달라지지 않는다. */
const LIGHT = /^(?:Image|Media|Font|Ping|Manifest|Prefetch|TextTrack)$/, FETCH = /^(?:XHR|Fetch|EventSource|Preflight)$/;
/** 끝나지 않는 것이 정상인 답(서버가 계속 흘려보내는 것). 이것이 이어진다고 화면이 덜 뜬 것이 아니다. */
const STREAM = /event-stream|ndjson|jsonl|stream\+json|x-mixed-replace|grpc/i;
/** 오류와 방문 기록을 보내는 정해진 주소(Sentry, Google 애널리틱스). 광고 차단을 피하려고 제 사이트의 주소로 돌려 보내는 곳이 많아 사이트만으로는 가리지 못한다(다나와에서 봄). */
const LOGGING = /\/api\/\d+\/(?:envelope|store)\/?$|\/[gj]\/collect$/;
/** 다른 사이트가 붙이는 광고, 방문 기록, 쿠키 동의, 봇 확인. 받지 못하거나 늦어도 화면의 글은 그대로다. 공개 사이트 쉰다섯 곳을 열어 본 것 가운데 널리 쓰이는 것만 적었다. 여기에 없는 것은 모르는 것으로 친다(far). */
const OTHERS = /^(?:doubleclick\.net|google(?:syndication|adservices|tagmanager|tagservices|-analytics)\.com|adtrafficquality\.google|(?:amazon-adsystem|adnxs|rubiconproject|pubmatic|openx|casalemedia|criteo|taboola|outbrain|smartadserver|3lift|sharethrough|adsrvr|adsafeprotected|doubleverify|moatads|btloader|ad-delivery|intentiq|id5-sync|rlcdn|liadm|crwdcntrl|bouncex|widerplanet|admaru|mediacategory|creativecdn|scorecardresearch|quantserve|quantcount|chartbeat|parsely|permutive|amplitude|mixpanel|segment|hotjar|clarity|optimizely|sentry|nr-data|newrelic|datadoghq|browser-intake-datadoghq|braze|appboy|appsflyersdk|airbridge|cloudflareinsights|cookielaw|onetrust|awswaf|hightouch-events|onkakao)\.(?:com|net|org|io|ms|co\.kr))$/;
/** 누구나 가져다 쓰는 글꼴과 라이브러리. 화면의 모양을 주어도 그 화면을 만든 곳은 아니다. */
const PUBLIC = /^(?:googleapis|gstatic|fontawesome|jsdelivr|cloudflare|unpkg|bootstrapcdn|typekit|jquery)\.(?:com|net)$/;
/** HTML 이 스크립트를 이만큼 직접 넣은 사이트는 그 화면을 만드는 곳이다(공개 사이트에서 제 것은 6개부터, 남의 것은 4개까지였다). */
const MANY = 5;
/** 문서의 HTML 이 직접 넣은 것: 다른 사이트에서 온 모양(css)과 스크립트의 수, 제 사이트의 스크립트 수. */
interface Built { css: Set<string>; js: Map<string, number>; own: number }
/** 이 시간 넘게 그대로인 요청은 기다릴 것으로 치지 않는다(서버가 붙들고 있는 요청). 쉴 때 얼려도 되는지는 더 오래 본다: 느린 주문의 결과를 놓치지 않는다. */
const HANGING_MS = 10_000, HOLD_MS = 60_000;
/** 답을 이만큼 기다리다 화면이 그만둔 요청은 마음이 바뀐 것이 아니라 서버가 늦은 것이다(velog 는 글 목록을 5초까지만 기다리고 빈 채로 둔다). */
const GAVE_UP_MS = 3_000;
/** 이보다 빨리 취소한 것은 마음이 바뀐 것이다. 이만큼은 기다렸고 화면이 늘지도 않았으면 1~2초만 기다리는 화면일 수 있다. */
const CHANGED_MS = 900;
/** 몸을 다 받은 뒤 화면이 그것을 읽어 끝났다는 소식이 오기까지 기다리는 시간. */
const READ_MS = 300;
/** 답의 머리글이 말한 몸의 크기. 없으면 null. */
export const bodySize = (headers: unknown): number | null => { const got = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "content-length"), n = Number(got?.[1]); return got && Number.isInteger(n) && n > 0 ? n : null; };
/** 앞 화면의 스크립트가 답하는지 묻는 시간, 멈춘 스크립트를 끝낸 뒤 다시 묻는 시간. */
const ALIVE_MS = 2_000, REVIVE_MS = 3_000;
/** 받지 못한 자료의 갈래. again 은 다시 하면 될 수 있는 것(5xx, 끊김, 너무 잦음), never 는 사이트가 주지 않은 것(404 같은 답), quit 은 화면이 10초 넘게 붙들고 있다 그만둔 것(늦은 자료인지 소식 기다리기인지 알 수 없다), far 는 화면의 글이 될 것인지 알 수 없는 다른 주소의 것. */
export interface Losses { again: number; never: number; quit: number; far: number; /** 무엇인지 견줄 이름. 화면이나 기록에 내지 않는다. */ keys: string[] }
interface Lost { at: number; why: "again" | "never" | "quit" | "cut"; far: boolean; path: string; /** 그만둘 때까지 기다린 시간. */ waited: number }
interface About { type: string; /** 보낸 때(브라우저의 시계, 초). */ at: number; frame: string; loader: string; /** 물음표 앞까지의 주소. */ path: string; key: string; /** 화면과 같은 사이트의 것이거나, 그 사이트의 스크립트가 부른 것이거나, 그 화면을 만드는 다른 사이트(CDN)의 스크립트가 제 사이트에서 부른 것. */ near: boolean; /** 어느 쪽인지 모르는 것. */ far: boolean; /** 이 요청이 허락을 물으려고 먼저 보낸 것(preflight)이면 본 요청의 번호. */ asks: string; /** 프레임의 문서와 같은 사이트의 것. */ own: boolean; /** 답이 오기 시작했다. */ came: boolean; /** 서버가 말한 몸의 크기에서 받은 만큼을 뺀 것. 크기를 말하지 않았으면 null. */ left: number | null; /** 오는 중이라고 AI 에게 말했다. */ told: boolean }
const siteOf = (url: unknown): string => { const host = hostOf(String(url ?? "")); return host && registrableDomain(host); };
/** load 가 오지 않는 화면에서, 글이 이만큼 그대로면 그만 기다린다. 남은 것이 그림뿐일 때, 화면이 스스로 부른 자료일 때(load 도 이것은 기다리지 않는다), 스크립트나 프레임일 때. */
const DRAWN = { light: 1_000, fetch: 2_000, heavy: 8_000 } as const;
const WORLD = "iamceo", SCALE = 2, KEYS = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
} as const;
export type TabKey = keyof typeof KEYS;
/** 화면 안에서 돌 함수를 글로 만든다. */
export const inPage = (fn: (...args: any[]) => unknown, ...args: unknown[]): string => `(${String(fn)})(${args.map(arg => arg === undefined ? "undefined" : JSON.stringify(arg)).join(", ")})`;

/* eslint-disable */
/** 누를 자리가 정말 그 요소인가(다른 것이 덮고 있지 않은가). */
function uncovered(this: any): boolean {
  const box = this.getBoundingClientRect(), root = this.getRootNode(), at = (root.elementFromPoint ? root : document).elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return !!at && (at === this || this.contains(at));
}
/** 새 문서마다 떨어진 세계에서 먼저 돈다. 다른 앱을 여는 이동을 취소해 화면을 그대로 두고, 그 스킴을 적어 둔다. 여기서 못 막은 것은 브라우저의 허용 목록(launch.ts)이 막는다. */
function keepOut(): void {
  const world = globalThis as any;
  world.navigation?.addEventListener("navigate", (event: any) => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(String(event.destination?.url))?.[1]?.toLowerCase();
    if (!scheme || !event.cancelable || /^(?:https?|about|data|blob|javascript|file|chrome)$/.test(scheme)) return;
    event.preventDefault(); world.__iamceoApp = scheme.slice(0, 40);
  });
}
/** 앞의 keepOut 이 막은 스킴을 꺼낸다(비운다). */
/** 화면이 달라졌는지 견줄 표시. 글이 아직 없으면 빈 글. */
function drawnMark(): string { const doc = document as any, text = String(doc.body?.textContent ?? ""); return String(doc.body?.innerText ?? "").trim().length < 20 ? "" : `${doc.getElementsByTagName("*").length}:${text.length}`; }
export function takeApp(): string { const world = globalThis as any, app = String(world.__iamceoApp || ""); world.__iamceoApp = ""; return app; }
/* eslint-enable */

export class Tab {
  closed = false;
  dialog: TabDialog | null = null;
  usedAt = Date.now();
  /** 이 Mac 이나 집 안을 가리키는 주소여서 닫았다. */
  barred = false;
  /** 사이트나 우리가 부탁해서가 아니라 갑자기 닫혔다: 화면이 죽음, 답하지 않아 우리가 닫음, 브라우저가 끝남. */
  ended: "crashed" | "stuck" | "gone" | "" = "";
  /** 지금 주소(기다리지 않고 볼 때). 화면이 갑자기 닫혔을 때 다시 열 주소로만 쓴다. */
  at = "";
  /** 맨 바깥 화면이 새 문서로 넘어간 수. */
  page = 0;
  /** 자료를 받지 못할 때마다 하나씩 는다. 어느 때부터 센 것인지 가르는 눈금이다. */
  marks = 0;
  /** 지금 문서로 넘어간 순간의 눈금. 화면이 뜨면서 받지 못한 것도 이 뒤에 있다. */
  start = 0;
  /** 이 화면이 스스로 부른 자료(fetch·XHR) 가운데 받지 못한 것: 주소 → 눈금. 같은 요청을 다시 해서 받으면 지운다. cut 은 바로 취소된 것이다: 화면이 스스로 그만둔 것이 대부분이지만, 브라우저의 네트워크 프로세스가 죽어도 취소라고 온다(OwnBrowser.network 로 가린다). */
  private readonly lostData = new Map<string, Lost>();
  /** 앞 화면들에서 받지 못한 것(문서마다). 뒤로 가면 앞 화면이 빠진 채 그대로 돌아온다. */
  private readonly keptLosses = new Map<string, [string, Lost][]>();
  /** 문서(loaderId)마다 HTML 이 직접 넣은 것. 뒤로 가면 앞 문서가 그대로 돌아오므로 조금 남겨 둔다. */
  private readonly built = new Map<string, Built>();
  /** 서버가 실제로 준 오류 답. 규칙(CORS)에 막히면 화면과 responseReceived 는 이것을 알지 못한다. */
  private readonly refusals = new Map<string, number>();
  /** 큰 다른 출처 프레임(작은 것은 대개 광고다). 읽을 때 넓이를 보고 정한다(team.ts). */
  big: ReadonlySet<string> = new Set();
  /** 맨 바깥 화면이 막힌 주소로 가려 해 보내지 않았다. */
  denied = false;
  /** 다른 앱을 여는 주소로 가려다 막혀 화면이 오류 화면이 됐다: 그 스킴. */
  lost = "";
  /** 이 화면이나 안의 프레임이 다른 앱을 열려다 막힌 스킴. */
  tried = "";
  /** 파일을 고르는 창을 열려 했다: 그 칸. 창은 뜨지 않는다. */
  chooser: { sessionId: string; node: number; many: boolean } | null = null;
  /** 사이트가 알림창으로 한 말. 바로 닫히므로 적어 두었다가 알린다. */
  readonly alerts: string[] = [];
  /** 끌기 시작한 것(HTML 끌어다 놓기). */
  private dragged: unknown = null;
  /** 한도를 넘어 받지 않은 내려받기의 수. */
  skipped = 0;
  readonly downloads = new Map<string, TabDownload>();
  /** 문서를 하나 부탁했고 아직 답이 오지 않았다. */
  private asked: string | null = null;
  private turning = false;
  private readonly sockets = new Set<string>();
  /** 이 탭이 지금까지 보낸 요청 수. */
  requests = 0;
  private dialogSession = "";
  /** 오가는 요청: 번호 → 보낸 때와 세션. */
  private readonly going = new Map<string, { at: number; session: string }>();
  /** 오가는 요청의 갈래와 주소. 다리를 거쳐 알게 된 것만 있다(browser.ts). */
  private readonly about = new Map<string, About>();
  /** 계속 흘려보내는 요청(EventSource 등). */
  private readonly streams = new Set<string>();
  /** 이 화면에서 오래 붙들려 있던 요청의 주소. 화면이 같은 것을 되풀이해 부르면(소식 기다리기) 바로 알아본다. */
  private readonly hanging = new Set<string>();
  /** 오래 오지 않는다고 AI 에게 말한 주소. */
  private readonly given = new Set<string>();
  /** 지금 문서(loaderId). */
  private doc = "";
  /** 구조까지 다 온 문서(DOMContentLoaded). */
  private drawn = "";
  /** 다 뜨지 않은 화면을 그만 기다리기로 했다. */
  private calmed = false;
  /** 죽었거나 답하지 않아 떼어 낸 다른 출처 프레임. */
  private readonly lostFrames = new Set<string>();
  /** 맨 앞이 탭, 그 뒤가 다른 출처 프레임의 세션. */
  private readonly sessions: string[];
  /** 세션마다 맡은 화면(탭이나 다른 출처 프레임의 targetId). 같은 화면에 붙은 다른 세션(다리의 것)과 짝짓는 이름이다. */
  private readonly targets = new Map<string, string>();
  private readonly frameIds = new Set<string>();
  private readonly loaded: string[] = [];
  private readonly watchers = new Set<() => void>();
  constructor(private readonly host: TabHost, readonly targetId: string, readonly sessionId: string, readonly owner: TabOwner, public openerId?: string) {
    this.sessions = [sessionId]; this.targets.set(sessionId, targetId);
    this.frameIds.add(targetId);
    void this.prepare(sessionId, true);
  }
  get team(): boolean { return this.owner !== "login"; }
  /** 되묻는 창이 떠 있고 사람이 답해야 하는가. 팀의 탭은 도구가 곧 답하므로 그대로 기다린다(team.ts). */
  private get held(): boolean { return !!this.dialog && !this.team; }
  /** 지금 오가는 요청의 번호(그림과 글꼴, 계속 흘려보내는 것은 뺀다). 어떤 동작이 새로 보낸 것인지 가를 때 앞뒤를 견준다. */
  pending(): ReadonlySet<string> { return new Set([...this.going.keys()].filter(id => !LIGHT.test(this.about.get(id)?.type ?? "") && !this.streams.has(id))); }
  /** 계속 흘려보내는 요청이거나, 이 화면에서 오래 붙들려 있던 것과 같은 주소다. */
  private endless(id: string): boolean { return this.streams.has(id) || this.hanging.has(this.about.get(id)?.path ?? ""); }
  /** 끝나기를 기다릴 요청인가. 갈래를 모르는 로그인 탭에서는 모두 기다린다. */
  private awaited(id: string, at: number): boolean {
    if (!this.team) return true;
    if (this.endless(id)) return false;
    if (Date.now() - at < HANGING_MS) return true;
    const path = this.about.get(id)?.path;
    if (path) this.hanging.add(path);
    return false;
  }
  /** 아직 끝나지 않은 요청이 있는가. */
  get busy(): boolean { return this.waits(); }
  /** 지금 오가는 요청 모두. 이미 있던 것 말고 새로 생긴 것만 기다릴 때 쓴다. */
  underway(): Set<string> { return new Set(this.going.keys()); }
  /** except 말고 기다릴 요청이 있는가. */
  waits(except?: ReadonlySet<string>): boolean { for (const [id, { at }] of this.going) if (!except?.has(id) && this.awaited(id, at)) return true; return false; }
  /** 얼리면 놓칠 것이 있는가. 오래 걸리는 주문도 1분까지는 기다린다. 계속 흘려보내는 요청이 있는 화면은 소켓이 있는 화면처럼 둔다. */
  get holding(): boolean { return this.live || this.streams.size > 0 || [...this.going.values()].some(({ at }) => Date.now() - at < HOLD_MS); }
  /** 화면의 글이 될 자료 가운데 아직 오는 중인 것: 화면이 스스로 부른 것(XHR·fetch, 늦게 부른 스크립트, 안쪽 문서)이고 이 사이트의 것이거나 이 사이트의 스크립트가 부른 것. 작은 프레임(광고)의 것과 계속 흘려보내는 것은 뺀다. 다른 사이트의 스크립트는 10초까지만 본다: 그보다 오래 걸리는 것은 광고였다(CNN 에서 봄). 오래 오지 않는다고 이미 말한 것(told)과 같은 주소도 뺀다(all 이면 넣는다). */
  coming(all = false): { id: string; ms: number; told: boolean }[] {
    const out: { id: string; ms: number; told: boolean }[] = [], now = Date.now();
    for (const [id, { at }] of this.going) {
      const one = this.about.get(id);
      if (one && /^(?:XHR|Fetch|Script|Document)$/.test(one.type) && !this.streams.has(id) && (all || !this.given.has(one.path)) && (one.near || one.own && this.big.has(one.frame)) && (one.type !== "Script" || one.own || now - at < HANGING_MS)) out.push({ id, ms: now - at, told: one.told });
    }
    return out;
  }
  /** 화면의 글이 될지 알 수 없는 다른 주소의 자료 가운데 아직 오는 중인 것의 수. */
  get unsure(): number { return [...this.going.keys()].filter(id => { const one = this.about.get(id); return !!one?.far && FETCH.test(one.type) && this.shown(one) && !this.streams.has(id); }).length; }
  /** 맨 바깥 화면이나 큰 프레임의 것인가. */
  private shown(one: About): boolean { return one.frame === this.targetId || this.big.has(one.frame); }
  /** 오는 중이라고 AI 에게 말했다. last 면 오래 오지 않는다고 말한 것이라, 이 화면에서 같은 주소는 다시 말하지 않는다. */
  told(ids: readonly string[], last = false): void { for (const id of ids) { const one = this.about.get(id); if (one) { one.told = true; if (last) this.given.add(one.path); } } }
  /** 다른 화면으로 넘어가는 중인가(문서를 기다리거나 아직 다 뜨지 않음). */
  get moving(): boolean { return this.asked !== null || this.turning; }
  /** 소켓으로 갱신되는 화면인가. */
  get live(): boolean { return this.sockets.size > 0; }
  /** 읽지 못하는 프레임의 수. */
  get missing(): number { return this.lostFrames.size; }
  owns(sessionId: string): boolean { return this.sessions.includes(sessionId); }
  hasFrame(frameId: string): boolean { return this.frameIds.has(frameId); }

  // ---- 사건 ----
  private async prepare(sessionId: string, main: boolean): Promise<void> {
    const send = (method: string, params: Record<string, unknown> = {}) => this.host.send(method, params, sessionId, { soft: true }).catch(() => undefined);
    await Promise.all([
      // 화면을 맡은 프로세스가 죽은 것은 이것을 켜야 바로 안다. 켜지 않으면 다음 명령이 20초를 기다린 뒤에야 안다.
      send("Page.enable"), send("Inspector.enable"), send("Page.addScriptToEvaluateOnNewDocument", { source: inPage(keepOut), worldName: WORLD }), send("Page.setLifecycleEventsEnabled", { enabled: true }),
      send("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 }),
      send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }, { exclude: true }] }),
      ...(main ? [send("Emulation.setFocusEmulationEnabled", { enabled: true })] : []),
      ...(this.team ? [send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] }), ...(main ? [send("Page.setInterceptFileChooserDialog", { enabled: true })] : [])] : []),
      send("Runtime.runIfWaitingForDebugger"),
    ]);
  }
  /** 부탁한 문서가 파일이었다. 화면은 그대로 있다. */
  stayed(): void { this.asked = null; this.turning = false; this.wake(); }
  addFrame(sessionId: string, frameId: string): void { this.sessions.push(sessionId); this.targets.set(sessionId, frameId); this.frameIds.add(frameId); this.lostFrames.delete(frameId); void this.prepare(sessionId, false); }
  /** 프레임이 사라졌으면 true, 탭 자체면 false. */
  dropFrame(sessionId: string): boolean {
    const at = this.sessions.indexOf(sessionId);
    if (at <= 0) return false;
    this.sessions.splice(at, 1); this.targets.delete(sessionId);
    // 떨어진 프레임이 보내던 요청은 끝났다는 소식이 오지 않는다.
    for (const [id, one] of this.going) if (one.session === sessionId) this.over(id);
    return true;
  }
  /** 이 프레임만 죽었거나 답하지 않는다. 떼어 내고 화면은 그대로 쓴다. 떼어 낸 프레임을 주고, 탭 자체의 세션이면 null. */
  loseFrame(sessionId: string): string | null {
    const frame = this.targets.get(sessionId);
    if (!frame || !this.dropFrame(sessionId)) return null;
    this.lostFrames.add(frame);
    return frame;
  }
  /** 다음 일이 생길 때(화면이 뜸, 되묻는 창, 내려받기, 닫힘)나 ms 뒤에 끝난다. */
  changed(ms: number): Promise<void> {
    return new Promise(done => {
      const end = () => { clearTimeout(timer); this.watchers.delete(end); done(); }, timer = setTimeout(end, Math.max(0, ms));
      this.watchers.add(end);
    });
  }
  /** 되묻는 창이 뜨면 화면 안의 코드는 답하지 않는다. 그때는 기다리지 않고 null 을 준다(로그인 탭). 팀의 탭은 도구가 답한 뒤에 이어진다. */
  async unlessAsked<T>(start: () => Promise<T>): Promise<T | null> {
    if (this.held) return null;
    const work = start().then(value => ({ value }));
    work.catch(() => undefined);
    for (;;) {
      const got = await Promise.race([work, this.changed(PIPE_LIMITS.tabMs).then(() => null)]);
      if (got) return got.value;
      if (this.held) return null;
      if (this.closed) throw new CdpError("탭", "gone");
    }
  }
  wake(): void { for (const work of [...this.watchers]) work(); }
  end(): void { if (!this.closed) { this.closed = true; this.dialog = null; this.wake(); } }
  private over(id: string): void { this.going.delete(id); this.about.delete(id); this.streams.delete(id); this.refusals.delete(id); }
  /** 이 프레임이 보내던 요청을 잊는다. 끝났다는 소식이 오지 않는다. keep 은 새로 넘어간 문서다. */
  private left(frame: string, session?: string, keep?: string): void { for (const [id, one] of this.about) if (one.frame === frame && one.loader !== keep && (!session || this.going.get(id)?.session === session)) this.over(id); }
  network(name: string, requestId: string, sessionId = this.sessionId): void {
    if (name === "webSocketCreated") this.sockets.add(requestId); else if (name === "webSocketClosed") this.sockets.delete(requestId);
    if (requestId === this.asked && (name === "loadingFinished" || name === "loadingFailed")) { this.asked = null; this.wake(); }
    // 넘겨 준 주소로 다시 부를 때도 번호가 같다. 처음 보낸 때를 둔다.
    if (name === "requestWillBeSent") { if (!this.going.has(requestId)) this.going.set(requestId, { at: Date.now(), session: sessionId }); this.requests++; } else if (name === "loadingFinished" || name === "loadingFailed") this.over(requestId);
  }
  /** 다리의 세션에서 온 요청: 갈래(Image, Fetch …), 주소, 어느 프레임의 것인가. */
  sent(params: Record<string, any>): void {
    const url = String(params.request?.url ?? "").split("#")[0]!, type = String(params.type), id = String(params.requestId);
    if (type === "EventSource") this.streams.add(id);
    const here = siteOf(this.at), site = siteOf(url), frame = String(params.frameId ?? "");
    // 부른 스크립트는 맨 안쪽 것만 본다. 바깥까지 보면 화면이 부른 광고와 기록 도구의 요청이 모두 이 사이트의 것이 된다.
    const by = (params.initiator?.stack?.callFrames as { url?: string }[] | undefined)?.find(one => one.url)?.url ?? params.initiator?.url;
    // 문서 요청의 프레임이 맨 바깥 화면이면 화면이 넘어가는 것이다(moving 이 본다).
    const from = siteOf(params.documentURL), loader = String(params.loaderId ?? ""), other = site !== here && OTHERS.test(site), none = type === "Document" && frame === this.targetId || other || LOGGING.test(url.split("?")[0]!);
    if (frame === this.targetId && params.initiator?.type === "parser" && (type === "Script" || type === "Stylesheet") && !other) this.build(loader, type, site, from);
    const caller = siteOf(by), near = !none && !!here && (site === here || from === here && (caller === here || !!site && site === caller && this.builds(loader, site)));
    this.about.set(id, { type, at: Number(params.timestamp) || 0, frame, loader, path: url.split("?")[0]!, key: `${params.request?.method ?? "GET"} ${url} ${params.request?.postData === undefined ? "" : Bun.hash(String(params.request.postData))}`, near, far: !none && !near && !OTHERS.test(caller), own: !none && !!site && site === from, asks: params.initiator?.type === "preflight" ? String(params.initiator.requestId ?? "") : "", came: false, left: null, told: false });
  }
  private build(loader: string, type: string, site: string, from: string): void {
    let one = this.built.get(loader);
    if (!one) { this.built.set(loader, one = { css: new Set(), js: new Map(), own: 0 }); if (this.built.size > 10) this.built.delete(this.built.keys().next().value!); }
    if (site === from) { if (type === "Script") one.own++; } else if (site && !PUBLIC.test(site)) { if (type === "Stylesheet") one.css.add(site); else one.js.set(site, (one.js.get(site) ?? 0) + 1); }
  }
  /** 이 다른 사이트가 이 문서를 만드는 곳인가: 모양을 주거나, 스크립트를 여럿 주거나, 제 사이트의 스크립트도 모양을 주는 곳도 없는 화면에 스크립트를 준다. 광고와 기록 도구는 스크립트 하나로 들어온다. */
  private builds(loader: string, site: string): boolean { const one = this.built.get(loader); return !!one && (one.css.has(site) || (one.js.get(site) ?? 0) >= MANY || !one.own && !one.css.size && one.js.has(site)); }
  /** 받은 답(받지 못했으면 status 0). 목록을 더 불러오다 실패한 것을 끝으로 잘못 알지 않게 센다. 알게 되기 전에 끝난 요청일 수 있으므로 network() 보다 먼저 부른다. */
  answered(type: string, status: number, requestId: string, mime = "", size: number | null = null): void {
    if (STREAM.test(mime)) this.streams.add(requestId);
    const about = this.about.get(requestId);
    if (about) { about.came = true; about.left = size; }
    // 스크립트가 받아 온 영상과 그림은 글이 되지 않는다. 보다가 그만두면 끊긴 것으로 온다(유튜브에서 봄).
    if (about && /^(?:video|audio|image|font)\/|yt-ump/i.test(mime)) about.near = about.own = about.far = false;
    const key = about?.key ?? requestId, ok = status >= 100 && status < 400;
    if (ok) this.lostData.delete(key); else this.missedData(type, key, about, status < 100 || status >= 500 || status === 408 || status === 425 || status === 429 ? "again" : "never");
  }
  /** 몸이 조금 왔다. 화면이 답의 몸을 읽지 않으면(저장만 하고 결과를 보지 않는 화면) 다 받고도 끝났다는 소식이 십여 초 뒤에나 온다. 말한 크기만큼 다 왔으면 끝난 것으로 본다. */
  received(requestId: string, bytes: number): void {
    const about = this.about.get(requestId);
    if (!about?.left || this.streams.has(requestId) || (about.left = Math.max(0, about.left - bytes))) return;
    setTimeout(() => { if (this.about.get(requestId) === about) this.over(requestId); }, READ_MS);
  }
  /** at 은 브라우저의 시계(초). 바쁜 Mac 에서는 소식이 몰려 와 우리 시계로 재면 짧아진다. 답의 머리만 오고 몸이 늦어 그만둔 것도 받지 못한 것이다(velog 의 5초는 몸까지 다 받는 시간이다). 화면이 멈춰 있으면 5초만 기다리려던 것도 10초 뒤에 그만둔다. */
  canceled(type: string, requestId: string, at = 0): void {
    const about = this.about.get(requestId), waited = about && !this.streams.has(requestId) ? (at - about.at) * 1_000 : 0;
    this.missedData(type, about?.key ?? requestId, about, waited < GAVE_UP_MS ? "cut" : waited < HANGING_MS ? "again" : "quit", waited);
  }
  /** 서버가 오류를 줬다. 화면은 아직 모를 수 있다. */
  refused(requestId: string, status: number): void { const id = this.about.get(requestId)?.asks || requestId; if (this.going.has(id)) this.refusals.set(id, status); }
  /** 규칙(CORS)에 막혀 화면이 받지 못했다. 늘 거절되는 요청은 실패가 아니지만, 앞단 서버가 준 502 에 허락하는 머리글이 빠져서 막힌 것은 받지 못한 자료다. */
  walled(type: string, requestId: string): void { const status = this.refusals.get(requestId); if (status) this.answered(type, status, requestId); }
  private missedData(type: string, key: string, about: About | undefined, why: Lost["why"], waited = 0): void {
    // 광고와 방문 기록이 실패한 것은 화면의 글과 관계없다. 갈래를 아직 모르면 센다. 다른 주소의 것은 따로 센다: 글이 빠졌는지 알 수 없다.
    if (type !== "XHR" && type !== "Fetch") return;
    const sure = !about || about.near || about.own && this.big.has(about.frame);
    if (sure || about.far && this.shown(about)) this.lostData.set(key, { at: ++this.marks, why, far: !sure, path: about?.path ?? "", waited });
  }
  /** since 뒤에 받지 못하고 아직도 받지 못한 자료. cut 이면 취소된 것도 센다. 그만둔 것과 같은 주소를 다시 부르고 있으면 소식 기다리기다: 받지 못한 것으로 세지 않는다(오는 중인 것으로 남는다). */
  losses(since: number, cut: boolean): Losses {
    const asking = new Set([...this.going.keys()].map(id => this.about.get(id)?.path)), all = [...this.lostData].filter(([, one]) => one.at > since && (cut || one.why !== "cut" && !(one.why === "quit" && asking.has(one.path)))), near = all.filter(([, one]) => !one.far), found = near.filter(([, one]) => cut || one.why !== "quit");
    return { far: all.length - near.length, quit: near.length - found.length, again: found.filter(([, one]) => one.why !== "never").length, never: found.filter(([, one]) => one.why === "never").length, keys: found.map(([key]) => key) };
  }
  /** since 뒤에 화면이 1~3초 기다리다 그만두고 다시 받지 않은 이 화면의 자료의 수. 마음이 바뀐 것일 수도 있어 losses 에는 넣지 않는다. */
  cuts(since: number): number { return [...this.lostData.values()].filter(one => one.at > since && one.why === "cut" && !one.far && one.waited >= CHANGED_MS).length; }
  event({ method, params, sessionId }: CdpEvent): void {
    switch (method) {
      case "Page.lifecycleEvent":
        // 화면을 맡은 프로세스가 바뀌면 문서 요청이 끝났다는 소식이 오지 않는다. 문서 요청의 번호는 loaderId 다.
        this.over(params.loaderId);
        if (params.name === "DOMContentLoaded" && params.frameId === this.targetId) { this.drawn = params.loaderId; this.wake(); }
        if (params.name === "load" && params.frameId === this.targetId) { this.loaded.push(params.loaderId); if (this.loaded.length > 20) this.loaded.shift(); this.wake(); }
        return;
      case "Page.frameAttached": this.frameIds.add(params.frameId); return;
      case "Page.frameNavigated":
        this.frameIds.add(params.frame.id);
        // 앞 화면이 보내던 요청은 끝났다는 소식이 오지 않기도 한다.
        if (params.frame.id === this.targetId) {
          if (this.lostData.size) { this.keptLosses.set(this.doc, [...this.lostData]); if (this.keptLosses.size > 10) this.keptLosses.delete(this.keptLosses.keys().next().value!); }
          this.going.clear(); this.about.clear(); this.streams.clear(); this.hanging.clear(); this.given.clear(); this.refusals.clear(); this.lostData.clear(); this.lostFrames.clear(); this.sockets.clear(); this.big = new Set();
          this.page++; this.start = this.marks; this.doc = String(params.frame.loaderId ?? "");
          if (params.type === "BackForwardCacheRestore") { this.start = 0; for (const [key, one] of this.keptLosses.get(this.doc) ?? []) this.lostData.set(key, one); }
          this.asked = null; this.at = `${params.frame.url ?? ""}${params.frame.urlFragment ?? ""}`;
          // 앞 화면이 끝내 다 뜨지 않은 채였으면 새 화면이 뜨기 시작했다는 소식이 따로 오지 않는다.
          if (this.calmed) { this.calmed = false; this.turning = params.type !== "BackForwardCacheRestore"; }
          this.lost = appScheme(String(params.frame.unreachableUrl ?? "")); this.wake();
        } else this.left(params.frame.id, sessionId, String(params.frame.loaderId ?? ""));
        return;
      case "Page.frameDetached": if (params.reason !== "swap") this.lostFrames.delete(params.frameId); this.left(params.frameId, params.reason === "swap" ? sessionId : undefined); return;
      case "Page.navigatedWithinDocument": if (params.frameId === this.targetId) this.at = String(params.url ?? ""); return;
      case "Page.frameRequestedNavigation": this.tried ||= appScheme(String(params.url ?? "")); return;
      case "Page.frameStartedLoading": if (params.frameId === this.targetId) { this.turning = true; this.calmed = false; } return;
      case "Page.frameStoppedLoading": if (params.frameId === this.targetId) { this.turning = false; this.asked = null; this.wake(); } return;
      case "Page.javascriptDialogOpening": {
        const kind = params.type as string;
        if (kind === "alert" && this.team && this.alerts.length < 20) this.alerts.push(String(params.message ?? "").slice(0, 300));
        if (kind !== "confirm" && kind !== "prompt") { void this.host.send("Page.handleJavaScriptDialog", { accept: true }, sessionId, { soft: true }).catch(() => undefined); return; }
        this.dialog = { text: String(params.message ?? "").slice(0, 300), kind };
        this.dialogSession = sessionId ?? this.sessionId;
        return this.wake();
      }
      case "Page.fileChooserOpened": this.chooser = { sessionId: sessionId ?? this.sessionId, node: Number(params.backendNodeId ?? 0), many: params.mode === "selectMultiple" }; return this.wake();
      case "Input.dragIntercepted": this.dragged = params.data; return this.wake();
      case "Page.javascriptDialogClosed": this.dialog = null; return this.wake();
      case "Fetch.requestPaused":
        if (params.frameId === this.targetId) this.asked = String(params.networkId ?? "");
        void this.gate(params.requestId, String(params.request?.url ?? ""), sessionId!, params.frameId === this.targetId);
        return;
    }
  }
  private async gate(requestId: string, url: string, sessionId: string, main: boolean): Promise<void> {
    const ok = await this.host.allowed(this, url).catch(() => false);
    if (!ok && main) this.denied = true;
    await this.host.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId, ...(ok ? {} : { errorReason: "BlockedByClient" }) }, sessionId, { soft: true }).catch(() => undefined);
  }

  // ---- 화면 ----
  async send(method: string, params: Record<string, unknown> = {}, options?: SendOptions): Promise<any> {
    for (const until = Date.now() + 3_000; ;) {
      // 열리지 않은 주소에서는 이동의 답이 온 뒤에야 오류 화면으로 바뀐다. 그사이에는 아무 명령도 받지 않는다.
      try { return await this.host.send(method, params, this.sessionId, options); } catch (error) { if (!(error instanceof CdpError && error.away) || this.closed || Date.now() > until) throw error; }
      await Bun.sleep(50);
    }
  }
  /** 열고 다 뜰 때까지(ms 까지) 기다린다. early 면 다 떴다는 소식(load)이 없어도 글이 다 나와 그대로인 화면에서는 그만 기다린다. slow 는 새 화면으로 넘어갔지만 다 뜨지 않았다는 뜻이고, stuck 은 앞 화면이 멈춰 새 화면으로 넘어가지 못했다는 뜻이다. */
  async navigate(url: string, ms: number, early = false): Promise<"ok" | "slow" | "failed" | "download" | "stuck"> {
    const until = Date.now() + ms, was = this.page, landed = () => this.page !== was;
    let dead = false, asking = false;
    const ask = () => { if (asking) return; asking = true; void this.revive().then(ok => { asking = false; if (!ok && !landed()) { dead = true; this.wake(); } }); };
    // 앞 화면의 스크립트가 멈춰 있으면 같은 사이트의 새 화면으로 넘어가지 못한다. 이동이 시작된 뒤에는 Chrome 이 멈춘 스크립트를 끝내라는 말을 넘기지 않으므로 먼저 묻는다(보통 화면은 1ms 안에 답한다).
    if (early && siteOf(this.at) && siteOf(this.at) === siteOf(url) && !await this.revive()) return "stuck";
    let got: { loaderId?: string; errorText?: string; isDownload?: boolean };
    try { got = await this.send("Page.navigate", { url }, { timeoutMs: ms, soft: true }); } catch (error) { if (error instanceof CdpError && error.why !== "gone") return "failed"; throw error; }
    if (got.isDownload) return "download";
    if (got.errorText) return "failed";
    const { loaderId } = got;
    // 뜨자마자 다른 주소로 넘기는 화면은 넘어간 것을 본다. 앞의 것이 다 떴다는 소식은 오지 않는다.
    const waiting = () => !!loaderId && !this.loaded.includes(loaderId) && !(early && landed() && this.loaded.includes(this.doc)) && !this.closed && !this.held;
    if (!early) { while (waiting() && Date.now() < until) await this.changed(until - Date.now()); return "ok"; }
    while (waiting() && !landed() && Date.now() < until) {
      if (dead) return "stuck";
      const at = Date.now();
      await this.changed(Math.min(ALIVE_MS, until - at));
      if (Date.now() - at >= ALIVE_MS) ask();
    }
    if (waiting() && !landed()) return "stuck";
    return await this.drawnOut(waiting, landed, until) ? "slow" : "ok";
  }
  /** 화면의 스크립트가 답하는가. 답하지 않으면 멈춘 스크립트를 끝내고 다시 묻는다. 그래도 답하지 않으면 false. 새 문서로 넘어간 뒤에는 끝내지 않는다. */
  async revive(): Promise<boolean> {
    const was = this.page, answers = (ms: number) => this.host.send("Runtime.evaluate", { expression: "0" }, this.sessionId, { soft: true, timeoutMs: ms }).then(() => true, (error: unknown) => error instanceof CdpError && error.why !== "late" && !this.closed);
    if (await answers(ALIVE_MS) || this.page !== was) return true;
    if (this.closed) return false;
    void this.host.send("Runtime.terminateExecution", {}, this.sessionId, { soft: true, timeoutMs: REVIVE_MS }).catch(() => undefined);
    return await answers(REVIVE_MS) || this.page !== was;
  }
  /** waiting 이 끝나거나 until 까지 기다린다. 구조까지 온 새 문서에서 글이 다 나와 그대로면 그만 기다린다. 다 뜨지 않은 채로 그만뒀으면 true. */
  private async drawnOut(waiting: () => boolean, landed: () => boolean, until: number): Promise<boolean> {
    let mark = "", since = 0;
    while (waiting() && Date.now() < until) {
      if (!landed() || !this.doc || this.drawn !== this.doc) { await this.changed(Math.min(250, until - Date.now())); continue; }
      const now = await this.mark(), at = Date.now();
      // 글을 재는 사이에 다 떴다. 이것을 보지 않으면 소식을 놓치고 250ms 를 더 기다린다.
      if (!waiting()) break;
      // 재지 못한 것(null)은 달라진 것이 아니다. 바쁜 Mac 에서 한 번 늦었다고 처음부터 다시 세면 8초를 또 기다린다. 다음에 잰 글이 앞과 같으면 이어 센다.
      if (now !== null && (!now || now !== mark)) { mark = now; since = at; }
      const rest = [...this.going.keys()].filter(id => !this.streams.has(id)).map(id => this.about.get(id)?.type ?? ""), need = rest.every(type => LIGHT.test(type)) ? DRAWN.light : rest.every(type => LIGHT.test(type) || FETCH.test(type)) ? DRAWN.fetch : DRAWN.heavy;
      if (now && at - since >= need) break;
      await this.changed(Math.min(250, until - at));
    }
    if (!waiting()) return false;
    // 이 화면은 다 뜬 것으로 친다. 그러지 않으면 누를 때마다 다 뜨기를 다시 기다린다.
    if (landed()) { this.calmed = true; this.turning = false; this.asked = null; }
    return true;
  }
  /** 글의 양. 글이 거의 없으면 빈 글, 재지 못했으면 null. */
  private async mark(): Promise<string | null> {
    const send = (method: string, params: Record<string, unknown>) => this.host.send(method, params, this.sessionId, { soft: true, timeoutMs: 3_000 });
    try {
      const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: this.targetId, worldName: WORLD });
      const got = (await send("Runtime.evaluate", { expression: inPage(drawnMark), contextId: executionContextId, returnByValue: true })).result?.value;
      return typeof got === "string" ? got : null;
    } catch { return null; }
  }
  /** 오가는 요청이 잠깐 멎을 때까지(ms 까지). 화면이 뜬 뒤에 스크립트가 칸을 그리거나 다른 주소로 넘기는 사이트가 많다. except 는 이미 기다려 본 요청이다. */
  async quiet(ms: number, still = 400, except?: ReadonlySet<string>): Promise<void> {
    const until = Date.now() + ms;
    for (let since = Date.now(); Date.now() < until && !this.closed && !this.held;) {
      const busy = this.waits(except), left = busy ? 25 : still - (Date.now() - since);
      if (busy) since = Date.now(); else if (left <= 0) return;
      await Bun.sleep(Math.min(25, left));
    }
  }
  /** 다른 화면으로 넘어가는 중이면 다 뜰 때까지(ms 까지). */
  async settled(ms: number): Promise<void> { for (const until = Date.now() + ms; this.moving && !this.closed && !this.held && Date.now() < until;) await this.changed(Math.min(250, until - Date.now())); }
  /** settled 와 같되, 새 화면의 글이 다 나와 그대로면 그만 기다린다. 다 뜨지 않은 새 화면에서 그만뒀으면 slow. 아직 새 화면으로 넘어가지 못했으면 waiting. */
  async arrived(ms: number, was: number): Promise<"ok" | "slow" | "waiting"> {
    const landed = () => this.page !== was && this.asked === null;
    if (!await this.drawnOut(() => this.moving && !this.closed, landed, Date.now() + ms)) return "ok";
    return landed() ? "slow" : "waiting";
  }
  /** 프레임들. 첫째가 맨 바깥 화면이다. 넘어가는 중이라 맨 바깥 화면이 없으면 빈 목록. */
  async frames(): Promise<TabFrame[]> {
    type Tree = { frame: { id: string }; childFrames?: Tree[] };
    const ids = (tree: Tree): string[] => [tree.frame.id, ...(tree.childFrames ?? []).flatMap(ids)];
    const all = await Promise.all([...this.sessions].map(async (sessionId, i): Promise<(TabFrame | null)[]> => {
      try {
        const { frameTree } = await this.host.send("Page.getFrameTree", {}, sessionId) as { frameTree: Tree };
        return await Promise.all(ids(frameTree).map(frameId => this.host.send("Page.createIsolatedWorld", { frameId, worldName: WORLD }, sessionId).then(({ executionContextId }) => ({ sessionId, frameId, contextId: executionContextId as number }), () => null)));
      } catch (error) { if (!i && error instanceof CdpError && error.why !== "refused") throw error; return []; }
    }));
    return all[0]?.[0] ? all.flat().filter(frame => frame !== null) : [];
  }
  private async evaluate(frame: TabFrame, expression: string, returnByValue: boolean): Promise<any> {
    const got = await this.host.send("Runtime.evaluate", { expression, contextId: frame.contextId, returnByValue, awaitPromise: returnByValue }, frame.sessionId);
    // 오류의 글에는 화면의 글이 섞인다. 싣지 않는다.
    if (got.exceptionDetails) throw new CdpError("Runtime.evaluate", "refused");
    return returnByValue ? got.result?.value : got.result?.objectId;
  }
  run<T>(frame: TabFrame, fn: (...args: any[]) => T, ...args: unknown[]): Promise<Awaited<T>> { return this.evaluate(frame, inPage(fn, ...args), true); }
  /** 모든 프레임에서 부른다. 부르지 못한 프레임은 null. */
  each<T>(frames: readonly TabFrame[], fn: (...args: any[]) => T, ...args: unknown[]): Promise<(Awaited<T> | null)[]> { return Promise.all(frames.map(frame => this.run(frame, fn, ...args).catch(() => null))); }

  /** 비밀 칸(비밀번호·인증번호·카드)의 자리(backendNodeId)와 갈래를 화면(targetId)마다. 번호는 화면을 맡은 프로세스마다 따로 세므로 섞지 않는다. 값은 읽지 않는다. 읽지 못한 프레임이 있으면 던지고, 답하지 않은 화면은 싣지 않는다. */
  async secretNodes(): Promise<Map<string, SecretScene>> {
    const all = new Map<string, SecretScene>();
    await Promise.all((await this.frames()).map(async frame => {
      const { fields, rest, known } = await this.run(frame, listFields), found = secretFields(fields), target = this.targets.get(frame.sessionId) ?? "";
      let scene = all.get(target);
      if (!scene) all.set(target, scene = { nodes: new Map(), counted: new Map(), known: new Set() });
      const { nodes: out, counted } = scene;
      for (const mark of known) scene.known.add(mark);
      for (const mark of [...fields.map(field => field.mark), ...rest]) if (mark) counted.set(mark, (counted.get(mark) ?? 0) + 1);
      if (!found.length) return;
      const at = frame.sessionId, list = await this.evaluate(frame, inPage(pickFields, found.map(([i]) => i)), false) as string;
      const { result } = await this.host.send("Runtime.getProperties", { objectId: list, ownProperties: true }, at) as { result: { name: string; value?: { objectId?: string } }[] };
      await Promise.all(result.filter(item => /^\d+$/.test(item.name) && item.value?.objectId).map(async item => {
        const { node } = await this.host.send("DOM.describeNode", { objectId: item.value!.objectId }, at) as { node: { backendNodeId: number } };
        out.set(node.backendNodeId, found[Number(item.name)]![1]);
      }));
      void this.host.send("Runtime.releaseObject", { objectId: list }, at, { soft: true }).catch(() => undefined);
    }));
    return all;
  }
  /** 우리가 세지 못한 칸 하나(닫힌 그림자 안)의 갈래. 확인하지 못하면 비밀 칸으로 친다. */
  async kindOf(targetId: string, backendNodeId: number, label: string): Promise<SecretKind | null> {
    const at = [...this.targets].find(([, target]) => target === targetId)?.[0];
    try {
      const { object } = await this.host.send("DOM.resolveNode", { backendNodeId }, at) as { object: { objectId: string } }, { result } = await this.host.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: String(fieldOf), returnByValue: true }, at) as { result: { value?: SiteField } };
      void this.host.send("Runtime.releaseObject", { objectId: object.objectId }, at, { soft: true }).catch(() => undefined);
      return result.value ? secretKind(result.value.attrs, `${result.value.label} ${label}`) ?? (result.value.sure ? "secret" : null) : "secret";
    } catch { return "secret"; }
  }
  /** 닫힌 그림자 안의 비밀 칸들(그림을 찍을 때). 화면 안의 코드는 들어가지 못해 브라우저에게 구조를 받는다. */
  private async closedFields(sessionId: string): Promise<{ sessionId: string; objectId: string }[]> {
    type Dom = { backendNodeId: number; localName?: string; attributes?: string[]; shadowRootType?: string; children?: Dom[]; shadowRoots?: Dom[]; contentDocument?: Dom };
    // 너무 깊거나 큰 화면은 구조를 주지 않는다. 닫힌 그림자는 드물어 그림을 찍지 못하게 하지는 않는다.
    const got = await this.host.send("DOM.getDocument", { depth: -1, pierce: true }, sessionId).catch((error: unknown) => { if (error instanceof CdpError && (error.why === "refused" || error.why === "big")) return null; throw error; }) as { root: Dom } | null, found: number[] = [];
    if (!got) return [];
    const { root } = got;
    void this.host.send("DOM.disable", {}, sessionId, { soft: true }).catch(() => undefined);
    for (const todo: [Dom, boolean][] = [[root, false]]; todo.length;) {
      const [at, closed] = todo.pop()!;
      if (closed && (at.localName === "input" || at.localName === "textarea" || at.attributes?.includes("contenteditable")) && secretKind(at.attributes ?? [])) found.push(at.backendNodeId);
      for (const one of at.children ?? []) todo.push([one, closed]);
      if (at.contentDocument) todo.push([at.contentDocument, closed]);
      for (const one of at.shadowRoots ?? []) if (one.shadowRootType !== "user-agent") todo.push([one, closed || one.shadowRootType === "closed"]);
    }
    return Promise.all(found.map(async backendNodeId => ({ sessionId, objectId: (await this.host.send("DOM.resolveNode", { backendNodeId }, sessionId)).object.objectId as string })));
  }
  /** 비밀 칸의 글을 가린 그림. 가리지 못한 프레임이 있으면 던진다. */
  async veiledShot(quality: number, longest: number): Promise<string | null> {
    const frames = await this.frames(), veiled: TabFrame[] = [], closed = (await Promise.all([...new Set(frames.map(frame => frame.sessionId))].map(at => this.closedFields(at)))).flat();
    const veil = (on: boolean) => Promise.all(closed.map(({ sessionId, objectId }) => this.host.send("Runtime.callFunctionOn", { objectId, functionDeclaration: String(veilField), arguments: [{ value: on }] }, sessionId)));
    try {
      await veil(true);
      await Promise.all(frames.map(async frame => { const found = secretFields((await this.run(frame, listFields)).fields); if (found.length) { veiled.push(frame); await this.run(frame, veilFields, found.map(([i]) => i), true); } }));
      return await this.shot(quality, longest);
    } finally { await veil(false).catch(() => undefined); await Promise.all(veiled.map(frame => this.run(frame, veilFields, [], false).catch(() => undefined))); }
  }

  // ---- 누르고 치기 ----
  /** 요소를 돌려주는 함수로 찾아 가운데를 누른다. 없거나 다른 것에 덮여 있으면 false. */
  async click(frame: TabFrame, find: (...args: any[]) => unknown, ...args: unknown[]): Promise<boolean> {
    const objectId = await this.evaluate(frame, inPage(find, ...args), false) as string | undefined;
    if (!objectId) return false;
    const at = frame.sessionId;
    try {
      await this.host.send("DOM.scrollIntoViewIfNeeded", { objectId }, at);
      const { quads } = await this.host.send("DOM.getContentQuads", { objectId }, at) as { quads: number[][] };
      const quad = quads.find(q => Math.abs((q[2]! - q[0]!) * (q[5]! - q[1]!)) > 1), hit = await this.host.send("Runtime.callFunctionOn", { objectId, functionDeclaration: String(uncovered), returnByValue: true }, at);
      if (!quad || hit.result?.value !== true) return false;
      await this.press((quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4, (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4, at);
      return true;
    } catch (error) { if (error instanceof CdpError && error.why === "refused") return false; throw error; }
  }
  /** 답을 기다리되, 화면이 넘어가거나 되묻는 창이 뜨면 답이 오지 않으므로 그만 기다린다. */
  private async input(work: Promise<unknown>[]): Promise<void> {
    const all = Promise.allSettled(work);
    for (const until = Date.now() + 5_000; ;) {
      const done = await Promise.race([all.then(() => true), this.changed(until - Date.now()).then(() => false)]);
      if (done || this.dialog || this.closed || Date.now() >= until) return;
    }
  }
  async press(x: number, y: number, sessionId = this.sessionId): Promise<void> {
    const mouse = (type: string, more: Record<string, unknown> = {}) => this.host.send("Input.dispatchMouseEvent", { type, x, y, ...more }, sessionId, { soft: true });
    await this.input([mouse("mouseMoved"), mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 }), mouse("mouseReleased", { button: "left", clickCount: 1 })]);
  }
  /** 왼쪽 단추를 누른 채 움직이거나 놓는다. */
  async mouse(type: "mousePressed" | "mouseMoved" | "mouseReleased", { x, y }: { x: number; y: number }, held = true): Promise<void> {
    await this.input([this.host.send("Input.dispatchMouseEvent", { type, x, y, ...(held ? { button: "left", ...(type === "mouseReleased" ? {} : { buttons: 1 }), ...(type === "mouseMoved" ? {} : { clickCount: 1 }) } : {}) }, this.sessionId, { soft: true })]);
  }
  /** 끌어다 놓는다. 놓을 자리(place)는 잡은 뒤에 묻는다: 잡아야 나타나거나, 내려야 보이는 곳이 있다. 화면이 그 자리에서 받지 않으면(takes 가 false) 둘레(beside)를 차례로 본다. 놓지 못하면 도로 놓는다. */
  async drag(from: { x: number; y: number }, place: () => Promise<{ x: number; y: number } | null>, takes: (start: boolean) => Promise<boolean | null>, beside: (at: { x: number; y: number }) => Promise<{ x: number; y: number }[]>): Promise<"html" | "mouse" | "gone" | "refused"> {
    const drop = (type: string, at: { x: number; y: number }, data: unknown) => this.input([this.host.send("Input.dispatchDragEvent", { type, ...at, data, modifiers: 0 }, this.sessionId, { soft: true })]);
    this.dragged = null;
    // HTML 끌어다 놓기는 운영체제가 맡아 마우스 신호가 끊긴다. 가로채서 우리가 이어 준다.
    await this.send("Input.setInterceptDrags", { enabled: true });
    try {
      await this.mouse("mouseMoved", from, false); await this.mouse("mousePressed", from);
      for (const d of [2, 6, 12]) { await this.mouse("mouseMoved", { x: from.x + d, y: from.y + d }); await Bun.sleep(16); }
      for (const until = Date.now() + 200; !this.dragged && Date.now() < until;) await this.changed(until - Date.now());
      const spot = await place(), data = this.dragged;
      let to = spot && { x: spot.x, y: spot.y }, refused = false;
      if (data) {
        const over = async (at: { x: number; y: number }, first: boolean) => {
          await takes(true); if (first) await drop("dragEnter", at, data); await drop("dragOver", at, data);
          if (await takes(false) !== false) return true;
          // 들어온 것을 보고 나서야 받기 시작하는 화면이 있다.
          await Bun.sleep(40); await takes(true); await drop("dragOver", at, data); return await takes(false) !== false;
        };
        if (to && !await over(to, true)) { refused = true; for (const at of await beside(to)) if (await over(at, false)) { to = at; refused = false; break; } }
        if (to && !refused) await drop("drop", to, data); else await drop("dragCancel", from, data);
      } else for (let i = 1; i <= 12; i++) { const at = to ?? from; await this.mouse("mouseMoved", { x: from.x + (at.x - from.x) * i / 12, y: from.y + (at.y - from.y) * i / 12 }); await Bun.sleep(16); }
      await this.mouse("mouseReleased", refused ? from : to ?? from);
      return !to ? "gone" : refused ? "refused" : data ? "html" : "mouse";
    } finally { this.dragged = null; await this.host.send("Input.setInterceptDrags", { enabled: false }, this.sessionId, { soft: true }).catch(() => undefined); }
  }
  /** 고르는 창을 열려던 칸에 파일을 넣는다. */
  async choose(files: readonly string[]): Promise<void> {
    const at = this.chooser!;
    this.chooser = null;
    await this.host.send("DOM.setFileInputFiles", { files, backendNodeId: at.node }, at.sessionId);
  }
  async wheel(x: number, y: number, deltaY: number): Promise<void> { await this.input([this.host.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }, this.sessionId, { soft: true })]); }
  async key(name: TabKey, sessionId = this.sessionId): Promise<void> {
    const key = KEYS[name], send = (type: string, more: Record<string, unknown>) => this.host.send("Input.dispatchKeyEvent", { type, ...more }, sessionId, { soft: true });
    await this.input([send("text" in key ? "keyDown" : "rawKeyDown", key), send("keyUp", { key: key.key, code: key.code, windowsVirtualKeyCode: key.windowsVirtualKeyCode })]);
  }
  /** 비밀 값을 첫 인자로 주며 프레임에서 fn 을 부른다. 비밀 값은 이 길로만 간다. */
  async secret<T>(frame: TabFrame, bytes: Uint8Array, fn: (value: string, ...rest: any[]) => T, ...rest: unknown[]): Promise<T> {
    const got = await this.host.secret(frame.sessionId, bytes, { contextId: frame.contextId, code: String(fn), rest });
    if (got.exceptionDetails) throw new CdpError("Runtime.callFunctionOn", "refused");
    return got.result?.value;
  }

  // ---- 그 밖에 ----
  /** 화면이 다른 앱을 열려다 막힌 스킴(없으면 빈 글). 화면을 그대로 두고 막은 것은 한 번만 준다. */
  async triedApp(frames: readonly TabFrame[]): Promise<string> { return (await this.each(frames, takeApp)).find(Boolean) ?? (this.tried || this.lost); }
  /** 앞 화면으로 돌아간다. 돌아갈 곳이 없으면 false. */
  async goBack(): Promise<boolean> {
    const { currentIndex, entries } = await this.send("Page.getNavigationHistory") as { currentIndex: number; entries: { id: number; url: string }[] }, to = entries[currentIndex - 1];
    if (!to || to.url === "about:blank") return false;
    await this.send("Page.navigateToHistoryEntry", { entryId: to.id });
    return true;
  }
  /** 배율은 바꾸지 않는다(0). 바꾸면 다른 사이트의 프레임에서 누른 자리가 어긋난다(launch.ts). */
  async size(width: number, height: number): Promise<void> { await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false }); }
  /** 보이는 자리. x 와 y 는 문서에서 얼마나 내려와 있는가다. */
  async viewport(): Promise<{ x: number; y: number; width: number; height: number }> {
    const { cssLayoutViewport: v, cssVisualViewport: at = v } = await this.send("Page.getLayoutMetrics") as Record<"cssLayoutViewport" | "cssVisualViewport", { pageX?: number; pageY?: number; clientWidth: number; clientHeight: number }>;
    return { x: at.pageX ?? 0, y: at.pageY ?? 0, width: v.clientWidth, height: v.clientHeight };
  }
  /** jpeg 의 base64. 되묻는 창이 떠 있거나 그사이 뜨면 null: 그동안은 그림이 오지 않는다. longest 를 주면 긴 변이 그 픽셀을 넘지 않게 줄인다. */
  shot(quality = 60, longest?: number): Promise<string | null> {
    return this.unlessAsked(async () => {
      const size = longest ? await this.viewport() : null;
      // 화면은 두 배로 그려진다(launch.ts). clip 의 scale 은 그 위에 곱해진다. 자리는 문서의 맨 위에서 센다: 0 으로 두면 내려온 화면에서 빈 그림이 찍힌다.
      const clip = size && { clip: { x: size.x, y: size.y, width: size.width, height: size.height, scale: Math.min(1, longest! / (Math.max(size.width, size.height) * SCALE)) } };
      return (await this.send("Page.captureScreenshot", { format: "jpeg", quality, optimizeForSpeed: true, ...clip })).data as string;
    });
  }
  /** text 는 글을 적는 창에 적을 글. */
  async answer(ok: boolean, text?: string): Promise<void> {
    if (!this.dialog) return;
    const at = this.dialogSession;
    this.dialog = null;
    await this.host.send("Page.handleJavaScriptDialog", { accept: ok, ...(text === undefined ? {} : { promptText: text }) }, at, { soft: true }).catch(() => undefined);
  }
  /** 쉬는 탭을 얼린다. 얼리지 않으면 광고와 움직이는 그림이 CPU 를 계속 쓴다. 초점 흉내가 켜져 있으면 얼지 않는다(재 봄). */
  async freeze(on: boolean): Promise<void> {
    const focus = () => this.send("Emulation.setFocusEmulationEnabled", { enabled: !on });
    if (on) await focus();
    await this.send("Page.setWebLifecycleState", { state: on ? "frozen" : "active" });
    if (!on) await focus();
  }
  /** 브라우저가 다시 만들 수 있는 것(그림과 글꼴의 캐시, 쓰지 않는 스크립트 메모리)을 내놓게 한다. 화면과 칸의 값은 그대로고 이어 쓰기도 느려지지 않는다(재 봄). 브라우저 전체에 미친다. */
  async slim(): Promise<void> { await this.host.send("Memory.simulatePressureNotification", { level: "critical" }, this.sessionId, { soft: true }); }
  /** 지금 주소. 기록하거나 상태에 싣지 않는다(양식에 넣은 값이 ? 뒤에 있을 수 있다). */
  async url(): Promise<string> {
    const { currentIndex, entries } = await this.send("Page.getNavigationHistory") as { currentIndex: number; entries: { url: string }[] };
    return entries[currentIndex]?.url ?? "";
  }
}
