// 0.4.0: IAMCEO 브라우저의 탭 하나. 화면을 읽고, 누르고, 치고, 그림을 받는다. 로그인 탭(login-tab.ts)과 팀의 도구가 함께 쓴다.
//
// - 우리 코드는 사이트와 떨어진 세계(createIsolatedWorld)에서 돈다. 사이트의 스크립트가 보거나 바꾸지 못한다.
// - 로그인 탭에서는 Runtime.enable·Log.enable·Fetch.enable 을 부르지 않는다. 콘솔 글과 requestPaused 에 비밀번호가 실려 온다.
// - 새 창과 다른 출처 프레임은 멈춘 채로 붙는다. 필요한 명령을 한꺼번에 쓰고 끝에 runIfWaitingForDebugger 를 쓴다(답을 기다리면 영영 멈춘다).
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
/** load 가 오지 않는 화면에서, 글이 이만큼 그대로면 그만 기다린다. 남은 것이 그림뿐일 때, 화면이 스스로 부른 자료일 때(load 도 이것은 기다리지 않는다), 스크립트나 프레임일 때. */
const DRAWN = { light: 1_000, fetch: 2_000, heavy: 8_000 } as const;
const WORLD = "iamceo", SCALE = 2, KEYS = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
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
  /** 화면이 스스로 부른 자료(fetch·XHR) 가운데 받지 못한 수. 화면이 바뀌어도 이어 센다. */
  failed = 0;
  /** 취소로 끝난 자료 요청(XHR·fetch). 화면이 스스로 그만둔 것이 대부분이지만, 브라우저의 네트워크 프로세스가 죽어도 취소라고 온다(OwnBrowser.network 로 가린다). */
  dropped = 0;
  /** 맨 바깥 화면이 막힌 주소로 가려 해 보내지 않았다. */
  denied = false;
  /** 다른 앱을 여는 주소로 가려다 막혀 화면이 오류 화면이 됐다: 그 스킴. */
  lost = "";
  /** 이 화면이나 안의 프레임이 다른 앱을 열려다 막힌 스킴. */
  tried = "";
  /** 파일을 고르는 창을 열려 했다. */
  chooser = false;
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
  private readonly going = new Set<string>();
  /** 오가는 요청의 갈래. 다리를 거쳐 알게 된 것만 있다(browser.ts). */
  private readonly kinds = new Map<string, "light" | "fetch">();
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
  /** 지금 오가는 요청의 번호(그림과 글꼴은 뺀다). 어떤 동작이 새로 보낸 것인지 가를 때 앞뒤를 견준다. */
  pending(): ReadonlySet<string> { return new Set([...this.going].filter(id => this.kinds.get(id) !== "light")); }
  /** 아직 끝나지 않은 요청이 있는가. */
  get busy(): boolean { return this.going.size > 0; }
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
  network(name: string, requestId: string): void {
    if (name === "webSocketCreated") this.sockets.add(requestId); else if (name === "webSocketClosed") this.sockets.delete(requestId);
    if (requestId === this.asked && (name === "loadingFinished" || name === "loadingFailed")) { this.asked = null; this.wake(); }
    if (name === "requestWillBeSent") { this.going.add(requestId); this.requests++; } else if (name === "loadingFinished" || name === "loadingFailed") { this.going.delete(requestId); this.kinds.delete(requestId); }
  }
  /** 이 요청의 갈래(Image, Fetch …). */
  kind(requestId: string, type: string): void { if (LIGHT.test(type)) this.kinds.set(requestId, "light"); else if (FETCH.test(type)) this.kinds.set(requestId, "fetch"); }
  /** 받은 답의 상태(받지 못했으면 0). 목록을 더 불러오다 실패한 것을 끝으로 잘못 알지 않게 센다. */
  answered(type: string, status: number): void { if ((type === "XHR" || type === "Fetch") && (status < 100 || status >= 400)) this.failed++; }
  canceled(type: string): void { if (type === "XHR" || type === "Fetch") this.dropped++; }
  event({ method, params, sessionId }: CdpEvent): void {
    switch (method) {
      case "Page.lifecycleEvent":
        // 화면을 맡은 프로세스가 바뀌면 문서 요청이 끝났다는 소식이 오지 않는다. 문서 요청의 번호는 loaderId 다.
        this.going.delete(params.loaderId);
        if (params.name === "DOMContentLoaded" && params.frameId === this.targetId) { this.drawn = params.loaderId; this.wake(); }
        if (params.name === "load" && params.frameId === this.targetId) { this.loaded.push(params.loaderId); if (this.loaded.length > 20) this.loaded.shift(); this.wake(); }
        return;
      case "Page.frameAttached": this.frameIds.add(params.frameId); return;
      case "Page.frameNavigated":
        this.frameIds.add(params.frame.id);
        // 앞 화면이 보내던 요청은 끝났다는 소식이 오지 않기도 한다.
        if (params.frame.id === this.targetId) {
          this.going.clear(); this.kinds.clear(); this.lostFrames.clear(); this.sockets.clear(); this.asked = null; this.at = `${params.frame.url ?? ""}${params.frame.urlFragment ?? ""}`;
          // 앞 화면이 끝내 다 뜨지 않은 채였으면 새 화면이 뜨기 시작했다는 소식이 따로 오지 않는다.
          if (this.calmed) { this.calmed = false; this.turning = params.type !== "BackForwardCacheRestore"; }
          this.lost = appScheme(String(params.frame.unreachableUrl ?? "")); this.wake();
        }
        return;
      case "Page.frameDetached": if (params.reason !== "swap") this.lostFrames.delete(params.frameId); return;
      case "Page.navigatedWithinDocument": if (params.frameId === this.targetId) this.at = String(params.url ?? ""); return;
      case "Page.frameRequestedNavigation": this.tried ||= appScheme(String(params.url ?? "")); return;
      case "Page.frameStartedLoading": if (params.frameId === this.targetId) { this.turning = true; this.calmed = false; } return;
      case "Page.frameStoppedLoading": if (params.frameId === this.targetId) { this.turning = false; this.asked = null; this.wake(); } return;
      case "Page.javascriptDialogOpening": {
        const kind = params.type as string;
        if (kind !== "confirm" && kind !== "prompt") { void this.host.send("Page.handleJavaScriptDialog", { accept: true }, sessionId, { soft: true }).catch(() => undefined); return; }
        this.dialog = { text: String(params.message ?? "").slice(0, 300), kind };
        this.dialogSession = sessionId ?? this.sessionId;
        return this.wake();
      }
      case "Page.fileChooserOpened": this.chooser = true; return this.wake();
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
  /** 열고 다 뜰 때까지(ms 까지) 기다린다. early 면 다 떴다는 소식(load)이 없어도 글이 다 나와 그대로인 화면에서는 그만 기다린다. slow 는 다 뜨지 않은 채로 넘어왔다는 뜻이다. */
  async navigate(url: string, ms: number, early = false): Promise<"ok" | "slow" | "failed" | "download"> {
    const until = Date.now() + ms;
    let got: { loaderId?: string; errorText?: string; isDownload?: boolean };
    try { got = await this.send("Page.navigate", { url }, { timeoutMs: ms, soft: true }); } catch (error) { if (error instanceof CdpError && error.why !== "gone") return "failed"; throw error; }
    if (got.isDownload) return "download";
    if (got.errorText) return "failed";
    const { loaderId } = got, waiting = () => !!loaderId && !this.loaded.includes(loaderId) && !this.closed && !this.held;
    let mark = "", since = 0;
    while (waiting() && Date.now() < until) {
      if (!early || this.drawn !== loaderId) { await this.changed(until - Date.now()); continue; }
      const now = await this.mark(), at = Date.now();
      if (!now || now !== mark) { mark = now; since = at; }
      const rest = [...this.going].map(id => this.kinds.get(id)), need = rest.every(kind => kind === "light") ? DRAWN.light : rest.every(kind => kind) ? DRAWN.fetch : DRAWN.heavy;
      if (mark && at - since >= need) break;
      await this.changed(Math.min(250, until - at));
    }
    if (!waiting() || !early) return "ok";
    // 이 화면은 다 뜬 것으로 친다. 그러지 않으면 누를 때마다 다 뜨기를 다시 기다린다.
    this.calmed = true; this.turning = false; this.asked = null;
    return "slow";
  }
  private async mark(): Promise<string> {
    const send = (method: string, params: Record<string, unknown>) => this.host.send(method, params, this.sessionId, { soft: true, timeoutMs: 3_000 });
    try {
      const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: this.targetId, worldName: WORLD });
      return String((await send("Runtime.evaluate", { expression: inPage(drawnMark), contextId: executionContextId, returnByValue: true })).result?.value ?? "");
    } catch { return ""; }
  }
  /** 오가는 요청이 잠깐 멎을 때까지(ms 까지). 화면이 뜬 뒤에 스크립트가 칸을 그리거나 다른 주소로 넘기는 사이트가 많다. */
  async quiet(ms: number, still = 400): Promise<void> {
    const until = Date.now() + ms;
    for (let since = Date.now(); Date.now() < until && !this.closed && !this.held;) {
      const left = this.busy ? 25 : still - (Date.now() - since);
      if (this.busy) since = Date.now(); else if (left <= 0) return;
      await Bun.sleep(Math.min(25, left));
    }
  }
  /** 다른 화면으로 넘어가는 중이면 다 뜰 때까지(ms 까지). */
  async settled(ms: number): Promise<void> { for (const until = Date.now() + ms; this.moving && !this.closed && !this.held && Date.now() < until;) await this.changed(Math.min(250, until - Date.now())); }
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
  async answer(ok: boolean): Promise<void> {
    if (!this.dialog) return;
    const at = this.dialogSession;
    this.dialog = null;
    await this.host.send("Page.handleJavaScriptDialog", { accept: ok }, at, { soft: true }).catch(() => undefined);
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
