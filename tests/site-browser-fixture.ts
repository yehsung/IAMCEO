// IAMCEO 브라우저 시험이 함께 쓰는 가짜 브라우저. 진짜를 띄우거나 받지 않고, 관으로 오는 명령에 정해진 답을 한다(진짜로 돌려 보는 것은 scripts/site-login-smoke.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProcessTable } from "../server/process-tree.ts";
import { BUNDLE_ID } from "../server/site-browser/install.ts";
import { OwnBrowser, type BrowserProcess, type OwnBrowserOptions, type SpawnBrowser } from "../server/site-browser/browser.ts";
import type { PipeIO } from "../server/site-browser/pipe.ts";

export const quietTable: ProcessTable = { list: async () => [], listening: async () => [], folders: async () => new Map(), commands: async () => new Map(), signal: () => {} };
type Message = { id: number; method: string; params: any; sessionId?: string };

/** 받은 바이트를 줄로 나눠 주고, 이쪽에서 보낸 것을 읽게 하는 관. */
export class FakePipe implements PipeIO {
  private queue: Uint8Array[] = [];
  private wake: (() => void) | null = null;
  private over = false;
  constructor(private readonly heard: (bytes: Uint8Array) => void) {}
  readonly readable: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]: () => ({ next: async () => { while (!this.queue.length && !this.over) await new Promise<void>(done => { this.wake = done; }); const value = this.queue.shift(); return value ? { value, done: false as const } : { value: undefined, done: true as const }; } }) };
  async write(bytes: Uint8Array) { this.heard(bytes.slice()); }
  give(bytes: Uint8Array) { this.queue.push(bytes); this.wake?.(); }
  say(message: unknown) { this.give(new TextEncoder().encode(`${JSON.stringify(message)}\0`)); }
  end() { this.over = true; this.wake?.(); }
}

export class FakeChrome {
  starts: { command: string[]; env: Record<string, string>; cwd: string }[] = [];
  /** 관으로 온 명령 그대로(글자). */
  lines: string[] = [];
  failInsert = false;
  /** 화면에서 돈 우리 함수(pageFacts·pageWords 등)의 답. 함수를 두면 부를 때마다 부른다. */
  page: Record<string, unknown> = {};
  /** 글은 다 나왔는데 다 떴다는 소식(load)이 오지 않는다. */
  /** 네트워크 프로세스. 죽으면 0, 다시 뜨면 다른 번호. */
  networkPid = 900;
  neverLoads = false;
  /** 화면이 내려와 있는 만큼. */
  scrolled = 0;
  /** 새 화면으로 넘어간 바로 뒤에 부른다. */
  landed: (sessionId: string) => void = () => {};
  /** 스크립트가 멈춘 탭의 세션 → 멈춘 스크립트를 끝내면 되살아나는가. 여는 명령에는 답하지만 새 화면으로 넘어가지 않는다. */
  hung = new Map<string, boolean>();
  private held: (() => void)[] = [];
  /** 답하지 않는 명령. */
  mute = new Set<string>();
  cookies: Record<string, unknown>[] = [];
  /** 세션마다 화면의 구조. */
  ax: Record<string, unknown[]> = {};
  /** 화면이 아니라 파일을 주는 주소와 그 이름. */
  files: Record<string, string> = {};
  /** 되묻는 창이 떠 있는 세션과, 답할 때까지 멈춘 명령. */
  private asking = new Map<string, Message[]>();
  /** 켜자마자 끝난다(남은 번). */
  dies: { code: number | null; signal: string | null; times: number } | null = null;
  tabs = new Map<string, { sessionId: string; url: string }>();
  private n = 0;
  private pipe: FakePipe | null = null;
  private quit: ((end: { code: number | null; signal: string | null }) => void) | null = null;
  readonly spawn: SpawnBrowser = (command, { cwd, env }): BrowserProcess => {
    this.starts.push({ command, env, cwd });
    this.tabs.clear();
    const pipe = this.pipe = new FakePipe(bytes => { for (const line of new TextDecoder().decode(bytes).split("\0")) if (line) { this.lines.push(line); this.answer(pipe, JSON.parse(line) as Message); } });
    const { promise, resolve } = Promise.withResolvers<{ code: number | null; signal: string | null }>();
    this.quit = end => { resolve(end); pipe.end(); };
    if (this.dies && this.dies.times-- > 0) { const { code, signal } = this.dies; queueMicrotask(() => this.exit(code, signal)); }
    return { pid: 900_000 + this.starts.length, io: pipe, exited: promise, closeInput: () => this.exit(0), kill: () => this.exit(null, "SIGKILL") };
  };
  exit(code: number | null, signal: string | null = null) { this.quit?.({ code, signal }); }
  event(method: string, params: unknown, sessionId?: string) { this.pipe!.say({ method, params, ...(sessionId ? { sessionId } : {}) }); }
  /** 이 이름의 명령에 실려 온 것들. */
  sent(method: string): Message[] { return this.lines.map(line => JSON.parse(line) as Message).filter(m => m.method === method); }
  /** 사이트가 새 창을 연 것처럼. */
  attach(openerId?: string): string {
    const targetId = `T${++this.n}`, sessionId = `S${this.n}`;
    this.tabs.set(targetId, { sessionId, url: "about:blank" });
    this.event("Target.attachedToTarget", { sessionId, waitingForDebugger: true, targetInfo: { targetId, type: "page", url: "about:blank", ...(openerId ? { openerId } : {}) } });
    return targetId;
  }
  /** 사이트가 되묻는 창을 띄웠다. 답할 때까지 화면의 코드와 그림은 답하지 않는다. */
  ask(message: string, targetId = [...this.tabs.keys()].at(-1)!) {
    const { sessionId } = this.tabs.get(targetId)!;
    this.asking.set(sessionId, this.asking.get(sessionId) ?? []);
    this.event("Page.javascriptDialogOpening", { type: "confirm", message }, sessionId);
  }
  /** 이 탭에 다른 출처 프레임이 붙었다. */
  frame(targetId = [...this.tabs.keys()].at(-1)!): string {
    const sessionId = `F${++this.n}`;
    this.event("Target.attachedToTarget", { sessionId, waitingForDebugger: false, targetInfo: { targetId: `frame-${sessionId}`, type: "iframe", url: "https://ads.example.com/" } }, this.tabs.get(targetId)!.sessionId);
    return sessionId;
  }
  /** 화면이 스스로 닫혔다(죽음). */
  crash(targetId = [...this.tabs.keys()].at(-1)!) { const { sessionId } = this.tabs.get(targetId)!; this.tabs.delete(targetId); this.event("Target.detachedFromTarget", { sessionId, targetId }); }
  /** 파일 하나를 받기 시작해 끝낸다. */
  download(name: string, frameId = [...this.tabs.keys()].at(-1)!, state = "completed"): string {
    const guid = `g${++this.n}`, { downloadPath } = this.sent("Browser.setDownloadBehavior").at(-1)!.params;
    this.event("Browser.downloadWillBegin", { frameId, guid, suggestedFilename: name, url: "https://x" });
    if (state === "completed") writeFileSync(join(downloadPath, guid), "내용");
    this.event("Browser.downloadProgress", { guid, receivedBytes: 6, totalBytes: 6, state });
    return guid;
  }
  private answer(pipe: FakePipe, message: Message): void {
    const { id, method, params, sessionId } = message, held = this.asking.get(sessionId ?? "");
    if (held && method === "Page.handleJavaScriptDialog") { this.asking.delete(sessionId!); pipe.say({ id, result: {}, sessionId }); this.event("Page.javascriptDialogClosed", {}, sessionId); for (const one of held) this.answer(pipe, one); return; }
    if (held && /^(?:Runtime\.|DOM\.|Page\.(?:captureScreenshot|createIsolatedWorld|getFrameTree))/.test(method)) { held.push(message); return; }
    const say = (result: unknown = {}) => pipe.say({ id, result, ...(sessionId ? { sessionId } : {}) });
    if (this.mute.has(method) || this.mute.has(`${method} ${sessionId}`)) return;
    const stopped = this.hung.has(sessionId ?? "");
    if (stopped && method === "Runtime.terminateExecution") { if (this.hung.get(sessionId!)) { this.hung.delete(sessionId!); say(); for (const go of this.held.splice(0)) go(); } return; }
    if (stopped && /^(?:Runtime\.|DOM\.|Accessibility\.|Emulation\.|Page\.(?:captureScreenshot|createIsolatedWorld|setWebLifecycleState))/.test(method)) { this.held.push(() => this.answer(pipe, message)); return; }
    const [targetId, tab] = [...this.tabs].find(([, t]) => t.sessionId === sessionId) ?? ["", null];
    switch (method) {
      case "Browser.getVersion": return say({ product: "Chrome/1.2.3.4" });
      case "SystemInfo.getProcessInfo": return say({ processInfo: [{ type: "browser", id: 1 }, ...(this.networkPid ? [{ type: "network.mojom.NetworkService", id: this.networkPid }] : [])] });
      case "Browser.close": say(); this.exit(0); return;
      case "Target.createTarget": { const made = this.starts.at(-1)!.command.includes("--headless=new") ? this.attach() : `W${++this.n}`; if (made.startsWith("W")) this.event("Target.targetCreated", { targetInfo: { targetId: made, type: "page" } }); return say({ targetId: made }); }
      case "Target.closeTarget": { const gone = this.tabs.get(params.targetId); this.tabs.delete(params.targetId); say({ success: true }); if (gone) this.event("Target.detachedFromTarget", { sessionId: gone.sessionId, targetId: params.targetId }); return; }
      case "Page.navigate": {
        const loaderId = `L${++this.n}`;
        if (this.files[params.url]) { say({ frameId: targetId, loaderId, isDownload: true, errorText: "net::ERR_ABORTED" }); this.download(this.files[params.url]!, targetId); return; }
        say({ frameId: targetId, loaderId });
        const go = () => {
          if (tab) tab.url = params.url;
          this.event("Page.frameNavigated", { frame: { id: targetId, loaderId, url: params.url }, type: "Navigation" }, sessionId);
          this.event("Page.lifecycleEvent", { frameId: targetId, loaderId, name: this.neverLoads ? "DOMContentLoaded" : "load" }, sessionId);
          this.landed(sessionId!);
        };
        if (stopped) this.held.push(go); else go();
        return;
      }
      case "Page.getFrameTree": return say({ frameTree: { frame: { id: targetId } } });
      case "Page.createIsolatedWorld": return say({ executionContextId: 7 });
      case "Page.getNavigationHistory": return say({ currentIndex: 0, entries: [{ url: tab?.url ?? "" }] });
      case "Page.captureScreenshot": return say({ data: "anBlZw==" });
      case "Page.getLayoutMetrics": return say({ cssLayoutViewport: { clientWidth: 1_200, clientHeight: 700, pageX: 0, pageY: this.scrolled }, cssVisualViewport: { clientWidth: 1_200, clientHeight: 700, pageX: 0, pageY: this.scrolled } });
      case "Accessibility.getFullAXTree": return say({ nodes: this.ax[sessionId!] ?? [] });
      case "DOM.getDocument": return say({ root: { backendNodeId: 1 } });
      case "Runtime.evaluate": return say({ result: { value: this.inPage(String(params.expression), tab?.url ?? "") } });
      // 비밀 값은 우리 함수(typeField)의 첫 인자로 온다.
      case "Runtime.callFunctionOn": {
        if (!/^function typeField\(/.test(params.functionDeclaration)) return say();
        if (this.failInsert) return pipe.say({ id, error: { message: `넣지 못함: ${params.arguments[0].value}` }, sessionId });
        const value = this.inPage(`(${params.functionDeclaration})`, tab?.url ?? ""); return value === "refused" ? pipe.say({ id, error: { message: "Cannot find context with specified id" }, sessionId }) : say({ result: { value } });
      }
      case "Storage.getCookies": return say({ cookies: this.cookies });
      default: return say();
    }
  }
  private inPage(code: string, url: string): unknown {
    const name = /^\((?:async )?function (\w+)/.exec(code)?.[1];
    if (name === "lookFrame") { const { origin, pathname: path } = new URL(url); return { origin, path, doc: 1, loaded: true, passwords: 1, id: true, code: false, codeBoxes: 0, change: false, logout: false, captcha: false, keypad: false, action: true, area: 100_000 }; }
    if (name && name in this.page) { const value = this.page[name]; return typeof value === "function" ? value() : value; }
    return name === "checkField" ? "ok" : name === "readyField" ? 0 : name === "filledField" ? { length: 5, focused: true } : name === "typeField" ? { doc: 1, put: true } : null;
  }
  /** 이 가짜를 띄우는 브라우저. 실행 파일 자리에는 빈 파일을 둔다. */
  browser(home: string, more: Partial<OwnBrowserOptions> = {}): OwnBrowser {
    const explicit = join(home, "Fake.app/Contents/MacOS/fake");
    mkdirSync(dirname(explicit), { recursive: true }); writeFileSync(explicit, "");
    return new OwnBrowser({ home, explicit, spawn: this.spawn, table: quietTable, ...more, install: { created: () => {}, plist: (_app, key) => key === "CFBundleIdentifier" ? BUNDLE_ID : "1.2.3.4", ...more.install } });
  }
}
