// 0.4.0: 대화창에서 사이트 로그인 — 로그인 하나가 쓰는 탭(SiteTab). 아이디와 비밀번호를 넣는 곳은 여기뿐이다.
//
// 비밀 값의 길: 바이트 그대로 Tab.secret → CdpPipe.sendSecret 으로 한 번 가고, 부른 쪽(sessions.ts)이 덮는다. 화면에서는 사이트와 떨어진 세계의 우리 함수(typeField)만 받는다.
// 넣기 바로 앞에 주소·https·칸의 종류를 다시 보고, 초점을 주는 것과 넣는 것을 그 문서 안에서 한 번에 한다: 로그인 화면에 끼워진 다른 사이트의 틀이 초점을 뺏어도 값이 그리로 가지 않는다.
import type { SiteLoginInput } from "../../shared/types.ts";
import { checkField, clearSecrets, filledField, focusOf, lookFrame, markedField, mergeLooks, readyField, typeField, type PageLook } from "../site-login/page-code.ts";
import { BrowserGone, PageFailed, type PutInput, type PutResult, type Seen, type SiteTab, type ViewShot } from "../site-login/port.ts";
import type { OwnBrowser } from "./browser.ts";
import { CdpError } from "./pipe.ts";
import type { Tab, TabFrame } from "./tab.ts";

/** 화면 하나를 여는 데 기다리는 시간. 부탁(site_login)은 둘을 여는데 팀장의 도구가 1분쯤에서 끊는다. */
const OPEN_MS = 20_000, SETTLE_MS = 4_000;
/** 되묻는 창 때문에 첫 그림을 받지 못했을 때의 빈 그림(1×1 회색 jpeg). */
const BLANK = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AR//Z";
const plain = (error: unknown): Error => error instanceof BrowserGone ? error : new BrowserGone(error instanceof CdpError ? error.message : "알 수 없는 답");

export class LoginTab implements SiteTab {
  private tab: Tab | null = null;
  private address = "";
  private window = false;
  private over = false;
  private viewSize: { width: number; height: number } | null = null;
  private readonly sized = new WeakSet<Tab>();
  /** markFocus 가 표시를 단 탭. */
  private at: Tab | null = null;
  /** 마지막으로 누른 뒤 화면이 다른 앱을 열려다 막혔다. */
  private app = false;
  private last: { image: string; origin: string; path: string } | null = null;
  constructor(private readonly browser: OwnBrowser, private readonly done: () => void, private readonly allowLocal: boolean) {}

  // ---- 열기 ----
  private async visit(url: string): Promise<{ tab: Tab; look: PageLook }> {
    const until = Date.now() + OPEN_MS, [tab, may] = await Promise.all([this.browser.loginTab(), this.browser.mayOpen(url)]);
    try {
      // 이름은 공개인데 이 Mac 이나 집 안을 가리킨다. 넘어간 뒤의 주소까지는 보지 않는다: 요청을 가로채면 비밀번호가 실려 온다(docs/security.md).
      if (!may) throw new PageFailed();
      // 둘을 함께 열다 하나가 실패해 닫힌 뒤에 뜬 것이다.
      if (this.over) throw new BrowserGone("끝난 세션");
      if (await tab.navigate(url, OPEN_MS) !== "ok") throw new PageFailed();
      // 뜬 뒤에 스크립트가 칸을 그리거나 다른 주소로 넘기는 사이트가 많다.
      const settled = Math.min(Date.now() + SETTLE_MS, until);
      for (;;) {
        await tab.quiet(settled - Date.now());
        const look = await this.lookAt(tab);
        if (look && (look.loaded || Date.now() >= settled)) {
          // 오류 화면과 빈 화면의 origin 은 "null" 이다.
          if (!/^https?:/.test(look.top.origin)) throw new PageFailed();
          return { tab, look };
        }
        if (this.over || tab.closed || Date.now() >= until) throw new BrowserGone("화면을 읽지 못함");
        await Bun.sleep(100);
      }
    } catch (error) { await this.browser.dropTab(tab); throw plain(error); }
  }
  async open(url: string): Promise<PageLook> {
    await this.back();
    const old = this.tab, { tab, look } = await this.visit(url);
    if (this.over) { await this.browser.dropTab(tab); throw new BrowserGone("끝난 세션"); }
    this.tab = tab; this.address = url;
    if (old) await this.browser.dropTab(old);
    if (this.viewSize) await this.fit(tab);
    return look;
  }
  async peek(url: string): Promise<PageLook> {
    await this.back();
    const { tab, look } = await this.visit(url);
    await this.browser.dropTab(tab);
    return look;
  }
  /** 창 모드였으면 창을 닫고 돌아온다. */
  private async back(): Promise<void> { if (this.window) { await this.browser.leaveWindow(); this.window = false; } }
  /** 쥐고 있는 탭. 창 모드에서 돌아왔으면 로그인 화면을 다시 연다. */
  private async main(): Promise<Tab> {
    if (this.window) await this.open(this.address);
    if (!this.tab || this.tab.closed) throw new BrowserGone("탭이 닫힘");
    return this.tab;
  }

  // ---- 읽기 ----
  private async lookAt(tab: Tab, mark?: string): Promise<PageLook | null> {
    try { return await tab.unlessAsked(async () => mergeLooks(await tab.each(await tab.frames(), lookFrame, mark))); } catch (error) { throw plain(error); }
  }
  asking(): boolean { return !!this.tab?.dialog; }
  async look(mark?: string): Promise<Seen | null> {
    const tab = await this.main(), look = await this.lookAt(tab, mark);
    return look && { look, busy: tab.busy, requests: tab.requests };
  }

  // ---- 넣기 ----
  /** 표시된 칸을 찾아 넣어도 되는지 보고 초점을 준다. */
  private async ready(tab: Tab, name: string, origin: string, onlyPassword: boolean): Promise<TabFrame | PutResult> {
    for (const frame of await tab.frames()) {
      const check = await tab.run(frame, checkField, name, origin, onlyPassword, this.allowLocal).catch(() => "none" as const);
      if (check === "none") continue;
      if (check !== "ok") return check;
      return await tab.run(frame, readyField, name, !name.startsWith("focus-")) >= 0 ? frame : "failed";
    }
    return "none";
  }
  /** 표시된 단추를 누른다. 없거나 다른 것에 덮여 있으면 칸에서 엔터를 친다. 눌렀는지 모르면 다시 하지 않는다. */
  private async go(tab: Tab, frame: TabFrame, mark: string, field: string): Promise<void> {
    try { if (await tab.click(frame, markedField, `go-${mark}`)) return; if (await tab.run(frame, readyField, field, false) >= 0) await tab.key("enter", frame.sessionId); } catch (error) { if (tab.closed) throw plain(error); }
  }
  async fillId({ mark, origin, id, press }: { mark: string; origin: string; id: string; press: boolean }): Promise<PutResult> {
    const tab = await this.main(), name = `id-${mark}`;
    try {
      const frame = await this.ready(tab, name, origin, false);
      if (typeof frame === "string") return frame;
      const got = await tab.run(frame, typeField, id, origin, name, 0).catch(() => "failed" as const);
      if (typeof got === "string") return got;
      if (!got.put) return "failed";
      if (press) await this.go(tab, frame, mark, name);
      return "sent";
    } catch (error) { throw plain(error); }
  }
  async put(input: PutInput, secret: Uint8Array): Promise<PutResult> {
    const main = await this.main(), tab = input.field === "focus" ? this.at && !this.at.closed ? this.at : null : main, name = `${input.field}-${input.mark}`;
    if (!tab) return "none";
    try {
      const frame = await this.ready(tab, name, input.origin, !!input.onlyPassword);
      if (typeof frame === "string") return frame;
      let got = await tab.secret(frame, input.boxes ? secret.subarray(0, letter(secret, 0)) : secret, typeField, input.origin, name, 0);
      // 한 자리씩 나뉜 칸은 사이트가 글자마다 다음 칸으로 옮긴다. 그사이 다른 화면으로 넘어갔으면(그 화면의 우리 자리가 없어졌으면) 남은 글자를 치지 않는다.
      if (input.boxes) for (let i = letter(secret, 0); typeof got !== "string"; i = letter(secret, i)) {
        await Bun.sleep(30);
        if (i >= secret.length) break;
        got = await tab.secret(frame, secret.subarray(i, letter(secret, i)), typeField, input.origin, null, got.doc).catch((error: unknown) => { if (error instanceof CdpError && error.why === "refused") return "moved" as const; throw error; });
      }
      if (typeof got === "string") { await this.clearIn(tab); return got; }
      const after = await tab.run(frame, checkField, name, input.origin, false, this.allowLocal).catch(() => "none" as const);
      // 다 치자 스스로 넘어가는 화면이 있다. 넣은 것은 분명하므로 결과를 보러 간다.
      if (after === "none") return "sent";
      if (after === "moved" || after === "insecure") { await this.clearIn(tab); return "moved"; }
      const filled = await tab.run(frame, filledField, name).catch(() => null);
      // 다 채우면 다음 칸으로 옮기는 화면은 괜찮다: 그 칸의 글자 수가 달라졌다(put). 그대로면 사이트가 받지 않은 것이다.
      if (!input.boxes && filled && !(filled.length > 0 && got.put)) { await tab.run(frame, clearFocused).catch(() => undefined); await this.clearIn(tab); return "failed"; }
      if (input.field !== "focus") await this.go(tab, frame, input.mark, name);
      return "sent";
    } catch (error) { throw plain(error); }
  }
  private async clearIn(tab: Tab): Promise<void> { await tab.unlessAsked(async () => tab.each(await tab.frames(), clearSecrets)).catch(() => undefined); }
  async clear(): Promise<void> { if (this.tab && !this.tab.closed) await this.clearIn(this.tab); }

  // ---- 화면 보며 로그인 ----
  /** 지금 보일 탭: 사이트가 연 새 창이 살아 있으면 그 창. */
  private async now(): Promise<Tab> { const main = await this.main(); return this.browser.popups(main).at(-1) ?? main; }
  private async fit(tab: Tab): Promise<void> {
    if (!this.viewSize || this.sized.has(tab) || tab.dialog) return;
    await tab.size(this.viewSize.width, this.viewSize.height);
    this.sized.add(tab);
  }
  async size(width: number, height: number): Promise<void> {
    const tab = await this.main();
    this.viewSize = { width, height };
    this.sized.delete(tab);
    try { await this.fit(tab); } catch (error) { throw plain(error); }
  }
  private async focus(tab: Tab, mark?: string): Promise<{ origin: string; password: boolean } | null> {
    const [top, ...rest] = await tab.frames();
    if (!top) return null;
    const at = await tab.run(top, focusOf, mark);
    if (at?.kind === "field") return { origin: at.origin, password: at.password };
    if (at?.kind === "frame") for (const frame of rest) { const inner = await tab.run(frame, focusOf, mark).catch(() => null); if (inner?.kind === "field") return { origin: inner.origin, password: inner.password }; }
    return null;
  }
  async shot(): Promise<ViewShot> {
    let tab = await this.now();
    try {
      // 앱을 여는 새 창은 오류 화면만 남는다. 닫고 앞 화면을 보인다. 화면이 통째로 넘어갔으면 앞 화면으로 돌린다.
      if (tab.lost) { this.app = true; tab.lost = ""; if (tab !== this.tab) { await this.browser.dropTab(tab); tab = await this.now(); } else if (await tab.goBack()) await tab.settled(3_000); }
      const popup = tab !== this.tab;
      await this.fit(tab);
      const image = await tab.shot(), look = image ? await this.lookAt(tab) : null, at = tab, focus = image ? await tab.unlessAsked(() => this.focus(at)).catch(() => null) : null;
      if (image && await tab.unlessAsked(async () => at.triedApp(await at.frames())).catch(() => "")) { this.app = true; tab.tried = ""; }
      if (image) this.last = { image, origin: look?.top.origin ?? "", path: look?.top.path ?? "" };
      // 되묻는 창이 떠 있는 동안에는 그림이 오지 않는다. 앞 그림 위에 물음을 보인다.
      return { ...(this.last ?? { image: BLANK, origin: "", path: "" }), focus, look, popup, dialog: tab.dialog?.text ?? null, ...(this.app ? { app: true } : {}) };
    } catch (error) { throw plain(error); }
  }
  async markFocus(mark: string): Promise<{ origin: string; password: boolean } | null> {
    const tab = this.at = await this.now();
    try { return await tab.unlessAsked(() => this.focus(tab, mark)); } catch (error) { throw plain(error); }
  }
  async input(input: SiteLoginInput): Promise<void> {
    const tab = await this.now();
    try {
      if (input.kind === "answer") return await tab.answer(input.ok);
      if (tab.dialog) return;
      if (input.kind !== "scroll") this.app = false;
      if (input.kind === "key") return await tab.key(input.key);
      const { width, height } = await tab.viewport(), x = Math.min(width - 1, width * input.x), y = Math.min(height - 1, height * input.y);
      if (input.kind === "tap") await tab.press(x, y); else await tab.wheel(x, y, height * input.dy);
    } catch (error) { throw plain(error); }
  }
  async show(): Promise<void> {
    if (!this.address) throw new BrowserGone("연 화면이 없음");
    this.window = true;
    try { await this.browser.showWindow(this.address); } catch (error) { this.window = false; throw plain(error); }
  }

  // ---- 끝 ----
  async close(): Promise<void> {
    this.over = true;
    try { await this.back(); if (this.tab) await this.browser.dropTab(this.tab); } finally { this.tab = null; this.done(); }
  }
}

/** i 에서 시작하는 글자(UTF-8) 다음의 자리. */
const letter = (bytes: Uint8Array, i: number): number => { do i++; while (i < bytes.length && (bytes[i]! & 0xc0) === 0x80); return i; };

/* eslint-disable */
/** 초점이 있는 칸을 비운다(비밀 값이 엉뚱한 칸에 들어갔을 수 있다). */
function clearFocused(): void {
  let el = document.activeElement as any;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (el && "value" in el) { el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); } else if (el?.isContentEditable) el.textContent = "";
}
/* eslint-enable */
