// 사이트 로그인 시험이 함께 쓰는 가짜 사이트와 가짜 브라우저. 진짜 브라우저는 띄우지 않는다(진짜로 돌려 보는 것은 scripts/site-login-smoke.ts).
import { createHash } from "node:crypto";
import type { Member, SiteLoginInput, SiteLoginState, SiteLoginSubmitHead } from "../shared/types.ts";
import { startServer } from "../server/http.ts";
import { ApiError } from "../server/store.ts";
import { PageFailed, type BrowserProblem, type BrowserReady, type PutInput, type PutResult, type Seen, type SiteBrowser, type SiteTab, type ViewShot } from "../server/site-login/port.ts";
import type { SiteLoginTimings } from "../server/site-login/sessions.ts";
import type { PageLook } from "../server/site-login/page-code.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

export const LOGIN = "https://login.example.co.kr/sign?next=%2Fdata", DATA = "https://www.example.co.kr/data";
export const ORIGIN = "https://login.example.co.kr", HOST = "login.example.co.kr";
export const WHO = "tester-marker-01", PASSWORD = "Mk-지어낸-7731!pw", CODE = "918273";
export const bytes = (text: string) => new TextEncoder().encode(text);
const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

let docs = 1_000;
export const page = (url: string, more: Partial<PageLook> = {}): PageLook => {
  const { origin, pathname: path } = new URL(url);
  return { top: { origin, path }, origin, path, doc: ++docs, loaded: true, passwords: 0, id: false, code: false, codeBoxes: 0, change: false, logout: false, captcha: false, keypad: false, action: true, ...more };
};
export const signIn = (more: Partial<PageLook> = {}) => page(LOGIN, { passwords: 1, id: true, ...more });

/** 지어낸 사이트. 받은 비밀 값은 지문만 남긴다. */
export class FakeSite implements SiteBrowser {
  here = true;
  signed = false;
  needsCode = false;
  /** 넣고 누른 뒤의 화면(없으면 보통 사이트처럼). */
  after: (() => PageLook) | null = null;
  login = (): PageLook => this.signed ? page(DATA, { logout: true }) : signIn();
  data = (): PageLook => this.signed ? page(DATA, { logout: true }) : signIn();
  /** 브라우저의 준비. 받는 중이면 done(problem) 으로 끝난 것을 알린다. */
  ready: BrowserReady = { ready: true };
  private heard: ((problem: BrowserProblem | null) => void)[] = [];
  /** 로그인 상태를 남기라고 한 번 수, 그때 살아 있던 탭 수. */
  kept: number[] = [];
  windowed = false;
  /** 사이트가 되묻는 창을 띄워 멈춰 있다. */
  asking = false;
  puts: { input: PutInput; digest: string }[] = [];
  /** 넣는 호출에 건네진 바이트. 끝난 뒤 0 인지 본다. */
  handed: Uint8Array[] = [];
  ids: string[] = [];
  opened: string[] = [];
  inputs: SiteLoginInput[] = [];
  shown = 0;
  live = 0;
  focus: { origin: string; password: boolean } | null = null;
  view: Partial<ViewShot> = {};
  breaks: "put" | "look" | null = null;
  /** 넣는 호출이 줄 답(없으면 보통대로). */
  answer: PutResult | null = null;
  hold: Promise<void> | null = null;
  /** 탭을 여는 일을 붙잡는다. */
  opening: Promise<void> | null = null;
  /** Mac 의 인터넷이 끊겼다. */
  offline = false;
  /** 다른 작업이 쓰는 중(Aside). */
  busyAt: { folder: string } | null = null;
  async busy() { return this.busyAt; }
  available() { return this.here; }
  prepare() { this.prepared++; return this.ready; }
  prepared = 0;
  onSettled(heard: (problem: BrowserProblem | null) => void) { this.heard.push(heard); }
  done(problem: BrowserProblem | null = null) { this.ready = problem ? { ready: false, problem } : { ready: true }; for (const heard of this.heard) heard(problem); }
  async keep() { this.kept.push(this.live); }
  visit(url: string): PageLook { if (this.offline) throw new PageFailed(); this.opened.push(url); return url === DATA ? this.data() : this.login(); }
  async session(): Promise<SiteTab> { await this.opening; this.live++; return new FakeTab(this); }
}
class FakeTab implements SiteTab {
  private now: PageLook | null = null;
  private requests = 0;
  private closed = false;
  constructor(private readonly site: FakeSite) {}
  async open(url: string) { return this.now = this.site.visit(url); }
  async peek(url: string) { return this.site.visit(url); }
  async look(): Promise<Seen | null> { if (this.site.breaks === "look") throw new Error(`화면 오류 ${PASSWORD}`); return { look: this.now!, busy: false, requests: this.requests }; }
  async fillId({ origin, id, press }: { origin: string; id: string; press: boolean }): Promise<PutResult> {
    if (this.now!.origin !== origin) return "moved";
    this.site.ids.push(id);
    if (press) { this.requests++; this.now = this.site.after?.() ?? signIn({ id: false }); }
    return "sent";
  }
  async put(input: PutInput, secret: Uint8Array): Promise<PutResult> {
    this.site.puts.push({ input, digest: digest(secret) });
    this.site.handed.push(secret);
    await this.site.hold;
    // 브라우저 쪽 오류의 글에 비밀 값이 섞여 와도 새지 않아야 한다.
    if (this.site.breaks === "put") throw new Error(`브라우저 오류: ${PASSWORD} ${WHO}`);
    if (this.site.answer) return this.site.answer;
    if (this.now!.origin !== input.origin && input.field !== "focus") return "moved";
    if (input.field === "focus") return "sent";
    this.requests++;
    if (this.site.after) { this.now = this.site.after(); return "sent"; }
    if (input.field === "code") { this.site.signed = digest(secret) === digest(CODE); this.now = this.site.signed ? page(DATA, { logout: true }) : page("https://login.example.co.kr/code", { code: true }); return "sent"; }
    if (digest(secret) !== digest(PASSWORD)) this.now = signIn();
    else if (this.site.needsCode) this.now = page("https://login.example.co.kr/code", { code: true });
    else { this.site.signed = true; this.now = page(DATA, { logout: true }); }
    return "sent";
  }
  async clear() {}
  asking() { return this.site.asking; }
  async size() {}
  async shot(): Promise<ViewShot> { return { image: "anBlZw==", origin: this.now!.origin, path: this.now!.path, focus: this.site.focus, look: this.now, popup: false, dialog: null, ...this.site.view }; }
  async markFocus() { return this.site.focus; }
  async input(input: SiteLoginInput) { this.site.inputs.push(input); }
  async show() { this.site.shown++; }
  async close() { if (!this.closed) { this.closed = true; this.site.live--; } }
}

export const codeOf = async (work: () => unknown): Promise<string | null> => { try { await work(); return null; } catch (e) { return (e as ApiError).code ?? `던짐: ${(e as Error).message}`; } };

/** 비서 모드 프로젝트에 팀장 하나. 브라우저는 가짜, 저장소·전달·도구·카드는 진짜다. */
export async function loginFixture(opts: { site?: FakeSite; aside?: FakeSite; now?: () => number; timings?: SiteLoginTimings } = {}) {
  const site = opts.site ?? new FakeSite();
  /** 이 Mac 의 알림(제목·본문). */
  const notices: { title: string; body: string }[] = [];
  const t = await secretaryOn({ notifier: (title, body) => { notices.push({ title, body }); }, siteLogin: { browser: site, ...(opts.aside ? { aside: opts.aside } : {}), now: opts.now, timings: { pollMs: 1, frameMs: 1, ...opts.timings } } });
  t.store.patchSettings({ notifyMac: true });
  const lead = await withWorker(t, "자료 정리", "data"), logins = t.orch.siteLogins;
  const ask = (args: Record<string, unknown> = {}, member: Member = lead) => t.call(member, "site_login", { login_url: LOGIN, return_url: DATA, reason: "거래 자료 내려받기", ...args });
  const cards = () => t.store.listOpenDecisions(t.project.id).filter(d => d.siteLogin);
  const card = async (args: Record<string, unknown> = {}) => { const said = await ask(args), found = cards()[0]; if (!found) throw new Error(JSON.stringify(said)); return found; };
  const settle = async (id: string): Promise<SiteLoginState> => { await logins.idle(); return logins.state(id); };
  const submit = async (id: string, value: string, more: Partial<SiteLoginSubmitHead> = {}) => { const s = await logins.state(id); return logins.submit(id, { attempt: s.attempt, origin: s.origin, kind: "password", id: WHO, confirmNew: true, ...more }, bytes(value)); };
  const send = async (id: string, value: string, more: Partial<SiteLoginSubmitHead> = {}) => { await submit(id, value, more); return settle(id); };
  return { ...t, notices, site, lead, logins, ask, cards, card, settle, submit, send };
}
export type LoginFixture = Awaited<ReturnType<typeof loginFixture>>;

/** HTTP 로 부른다. 비밀 몸은 raw 로. */
export async function loginApi(t: Pick<LoginFixture, "config" | "store" | "bus" | "orch">) {
  const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
  const base = `http://127.0.0.1:${server.port}`, auth = { Authorization: "Bearer code" };
  return {
    base,
    stop: () => server.stop(),
    call: (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method, headers: { ...auth, ...headers, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    raw: (path: string, head: unknown, secret: string, headers: Record<string, string> = {}) => fetch(base + path, { method: "POST", headers: { ...auth, "content-type": "application/octet-stream", ...headers }, body: bytes(`${typeof head === "string" ? head : JSON.stringify(head)}\n${secret}`) }),
  };
}
export { until };
