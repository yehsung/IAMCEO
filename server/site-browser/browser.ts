// 0.4.0: IAMCEO 브라우저. 이 서버가 직접 띄우는 창 없는 Chrome for Testing 하나이고, 관(fd 3·4)으로만 조종한다. 같은 Mac 의 다른 프로그램이나 AI 세션이 붙을 자리가 없다.
// 받기는 install.ts, 띄우는 모양은 launch.ts, 관은 pipe.ts, 탭은 tab.ts, 로그인에 쓰는 탭은 login-tab.ts. 설계는 docs/spec.md 의 '사이트 로그인'.
//
// 지키는 것
// - 전용 프로필(<home>/browser/profile)만 쓴다. 대표의 브라우저는 실행 파일도 프로필도 창도 건드리지 않는다.
// - 탭의 주인은 login 과 team:<팀장> 이다. 새 창은 연 탭의 주인을 물려받고, 주인을 모르는 탭은 닫는다. 팀에게 내보이는 것(team…)으로는 로그인 탭을 가리킬 길이 없다.
// - 멈춘 탭 하나는 그 탭만 닫는다. 브라우저가 답하지 않거나 관이 끊기면 모두 닫고 다음에 다시 켠다.
// - 대표가 'Mac 에서 직접'을 누르면 같은 프로필을 보통 창으로 다시 띄운다. 그동안 팀의 도구는 기다린다(windowed).
// - 기록에는 주소도 화면의 글도 적지 않는다.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { systemProcesses, type ProcessTable } from "../process-tree.ts";
import { BrowserGone, type BrowserProblem, type BrowserReady, type SiteBrowser, type SiteTab } from "../site-login/port.ts";
import { CdpBridge, passedNetwork, type TeamLink } from "./bridge.ts";
import { teamUrl } from "./guard.ts";
import { BrowserInstall, type InstallOptions } from "./install.ts";
import { launchArgs, launchCommand, launchEnv, scrubProfile, writePreferences } from "./launch.ts";
import { LoginTab } from "./login-tab.ts";
import { CdpPipe, type CdpEvent, type CdpHooks, type PipeIO } from "./pipe.ts";
import { sweepBrowsers } from "./sweep.ts";
import { bodySize, Tab, type TabDownload, type TabOwner } from "./tab.ts";

export const BROWSER_LIMITS = { restMs: 3 * 60_000, keepMs: 60_000, windowKeepMs: 5_000, cookieMs: 30 * 86_400_000, crashes: 3, crashMs: 10 * 60_000, download: 200 * 1024 * 1024, downloads: 20, downloadAll: 1024 * 1024 * 1024, popups: 3, startMs: 40_000, closeMs: 10_000, aliveMs: 3_000 } as const;

/** 띄운 프로세스. signal 은 신호로 죽었을 때. */
export interface BrowserProcess { pid: number; io: PipeIO; exited: Promise<{ code: number | null; signal: string | null }>; closeInput(): void; kill(): void }
export type SpawnBrowser = (command: string[], options: { cwd: string; env: Record<string, string> }) => BrowserProcess;
const spawnBrowser: SpawnBrowser = (command, options) => {
  const child = Bun.spawn(command, { ...options, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  return {
    pid: child.pid, exited: child.exited.then(() => ({ code: child.exitCode, signal: child.signalCode === null ? null : String(child.signalCode) })),
    io: { readable: child.stdout as unknown as AsyncIterable<Uint8Array>, write: async bytes => { child.stdin.write(bytes); await child.stdin.flush(); } },
    closeInput: () => { void Promise.resolve(child.stdin.end()).catch(() => undefined); }, kill: () => { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } },
  };
};

export interface OwnBrowserOptions {
  /** IAMCEO 의 홈. 브라우저는 <home>/browser 만 쓴다. */
  home: string;
  /** IAMCEO_BROWSER_PATH. */
  explicit?: string | null;
  /** 사이트에 알리는 언어. 켤 때마다 묻는다. */
  lang?: () => string;
  /** 시험과 스모크에서만: 127.0.0.1 을 연다. */
  allowLocal?: boolean;
  /** 팀의 탭이 여는 문서의 주소를 보내기 전에 하나 더 본다(teamUrl 을 지난 것만 온다). */
  allow?: (url: URL) => Promise<boolean>;
  /** 팀의 탭이 받은 문서가 온 IP. false 면 그 탭을 닫는다. 없으면 보지 않는다. */
  peer?: (ip: string) => boolean;
  spawn?: SpawnBrowser;
  table?: ProcessTable;
  install?: Partial<InstallOptions>;
  env?: Record<string, string | undefined>;
  limits?: Partial<{ restMs: number; keepMs: number; windowKeepMs: number }>;
  /** pid 의 창을 앞으로 보인다. */
  activate?: (pid: number) => void;
}

interface Live {
  process: BrowserProcess; cdp: CdpPipe; mode: "headless" | "window"; root: string;
  tabs: Map<string, Tab>; sessions: Map<string, Tab>;
  /** 붙었지만 아직 주인을 모르는 탭. */
  fresh: Map<string, string>;
  creating: number; steady: boolean; dead: boolean;
  /** 우리가 끄는 중이다. */
  asked: boolean;
  /** 창 모드에서 열려 있는 화면들. */
  windows: Set<string>;
  /** 다리가 팀에게 준 세션. 우리 탭의 세션과 따로다. */
  linked: Map<string, TeamLink>;
}

export class OwnBrowser implements SiteBrowser {
  readonly install: BrowserInstall;
  /** 팀의 agent-browser 가 붙는 자리. 부르기 전에는 포트를 열지 않는다. */
  readonly bridge = new CdpBridge({
    teamAll: memberId => { const main = this.teamMain(memberId); return main ? [main, ...this.popups(main)] : []; }, openTeam: memberId => this.openTeam(memberId), dropTab: tab => this.dropTab(tab),
    relay: (method, params, sessionId, ms) => this.live && !this.live.dead ? this.live.cdp.relay(method, params, sessionId, ms) : Promise.reject(new BrowserGone("꺼짐")),
    mayOpen: raw => this.mayOpen(raw),
  });
  readonly dir: string;
  private readonly profile: string;
  private readonly incoming: string;
  private readonly limits: { restMs: number; keepMs: number; windowKeepMs: number };
  private live: Live | null = null;
  private starting: Promise<Live> | null = null;
  private stopping: Promise<void> | null = null;
  private crashes: number[] = [];
  private logins = 0;
  private working = 0;
  /** 창 모드에 들어가는 중이거나 들어가 있다. */
  private window = false;
  private leaving: Promise<void> | null = null;
  /** 답하지 않는 탭이 있어 브라우저가 살아 있는지 묻는 중이다. 끝날 때까지 새 탭을 열지 않는다. */
  private asking: Promise<void> | null = null;
  private readonly lastUrls = new Map<string, string>();
  private readonly settled: ((problem: BrowserProblem | null) => void)[] = [];
  private restTimer: ReturnType<typeof setTimeout> | null = null;
  private keepTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(private readonly options: OwnBrowserOptions) {
    this.dir = join(options.home, "browser");
    this.profile = join(this.dir, "profile");
    this.incoming = join(this.dir, "incoming");
    this.limits = { restMs: BROWSER_LIMITS.restMs, keepMs: BROWSER_LIMITS.keepMs, windowKeepMs: BROWSER_LIMITS.windowKeepMs, ...options.limits };
    this.install = new BrowserInstall({
      dir: this.dir, explicit: options.explicit, tryRun: (bin, version) => this.tryRun(bin, version),
      // 로그인 상태가 Time Machine 으로 퍼지지 않게 한다. 관리자 권한 없이 된다.
      created: dir => { try { Bun.spawn(["/usr/bin/tmutil", "addexclusion", dir], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref(); } catch { /* 없으면 넘어간다 */ } },
      ...options.install, settled: problem => { options.install?.settled?.(problem); for (const heard of this.settled) heard(problem); },
    });
  }

  get allowLocal(): boolean { return !!this.options.allowLocal; }
  /** 팀의 탭이 열어도 되는 주소인가. 문서를 부탁할 때마다(넘겨 줄 때도) 본다. */
  async mayOpen(raw: string): Promise<boolean> { const url = teamUrl(raw, { allowLocal: this.options.allowLocal }); return !!url && (!this.options.allow || await this.options.allow(url)); }

  // ---- 쓸 수 있는가 ----
  available(): boolean { return !this.closed && process.platform === "darwin"; }
  private get resting(): boolean { const since = Date.now() - BROWSER_LIMITS.crashMs; this.crashes = this.crashes.filter(at => at > since); return this.crashes.length >= BROWSER_LIMITS.crashes; }
  prepare(): BrowserReady { return this.resting ? { ready: false, problem: "browser_failed" } : this.install.prepare(!!this.live || !!this.starting); }
  /** 준비될 때까지 ms 만큼 기다린다. */
  async settle(ms: number): Promise<BrowserReady> { const now = this.prepare(); return now.ready || now.problem ? now : this.install.settle(ms, !!this.live); }
  onSettled(heard: (problem: BrowserProblem | null) => void): void { this.settled.push(heard); }
  /** 서버가 떴다: 앞 서버가 남긴 것을 치운다. 받다 만 것을 기다리는 이가 있을 때만 이어 받는다. */
  async boot(): Promise<void> {
    if (!existsSync(this.dir)) return;
    this.install.boot();
    if (!this.live && !this.starting) await this.sweep();
  }

  // ---- 켜기 ----
  private get table(): ProcessTable { return this.options.table ?? systemProcesses; }
  private roots(): string[] {
    const current = this.options.explicit ? this.install.current()?.root : undefined;
    return [join(this.dir, "app"), ...(current ? [current] : [])];
  }
  private async sweep(): Promise<boolean> { return existsSync(this.profile) ? sweepBrowsers(this.roots(), this.profile, this.table) : true; }

  private async ensure(): Promise<Live> {
    for (;;) {
      await this.asking;
      if (this.closed) throw new BrowserGone("서버가 꺼짐");
      if (this.window) throw new BrowserGone("대표가 로그인 창을 쓰는 중");
      if (this.stopping) { await this.stopping; continue; }
      if (this.live && !this.live.dead) return this.live;
      return this.starting ??= this.start("headless").finally(() => { this.starting = null; });
    }
  }
  private open(command: string[], hooks: CdpHooks): { process: BrowserProcess; cdp: CdpPipe } {
    const process = (this.options.spawn ?? spawnBrowser)(command, { cwd: this.dir, env: launchEnv(this.options.env) });
    return { process, cdp: new CdpPipe(process.io, hooks) };
  }
  private async start(mode: Live["mode"]): Promise<Live> {
    const now = this.install.current();
    if (!now) throw new BrowserGone("아직 받지 않음");
    if (this.resting) throw new BrowserGone("되풀이해 죽어 쉬는 중");
    const { allowLocal } = this.options, lang = this.options.lang?.();
    for (let again = 0; ; again++) {
      if (!await this.sweep()) throw new BrowserGone("앞서 켠 것이 끝나지 않음");
      mkdirSync(this.profile, { recursive: true, mode: 0o700 });
      scrubProfile(this.profile);
      writePreferences(this.profile, allowLocal, mode);
      rmSync(this.incoming, { recursive: true, force: true });
      mkdirSync(this.incoming, { recursive: true, mode: 0o700 });
      const live: Live = { mode, root: now.root, tabs: new Map(), sessions: new Map(), fresh: new Map(), creating: 0, steady: false, asked: false, dead: false, windows: new Set(), linked: new Map() } as unknown as Live;
      Object.assign(live, this.open(launchCommand(now.bin, launchArgs({ profile: this.profile, mode, version: now.version, lang, allowLocal })), {
        event: event => this.event(live, event),
        network: (name, requestId, sessionId) => live.sessions.get(sessionId)?.network(name, requestId, sessionId),
        refused: (requestId, status, sessionId) => live.sessions.get(sessionId)?.refused(requestId, status),
        openNetwork: (name, sessionId) => passedNetwork(name) && live.linked.has(sessionId) || (name === "responseReceived" || name === "dataReceived" || name === "loadingFailed") && !!live.sessions.get(sessionId)?.team,
        paused: sessionId => !!live.sessions.get(sessionId)?.dialog,
        stuck: (sessionId, method) => this.stuck(live, sessionId, method),
        gone: () => this.gone(live),
      }));
      void live.process.exited.then(end => this.exited(live, end));
      try {
        await live.cdp.send("Browser.getVersion", {}, undefined, { timeoutMs: BROWSER_LIMITS.startMs });
        if (mode === "headless") {
          await live.cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: this.incoming, eventsEnabled: true });
          await live.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }, { exclude: true }] });
        } else {
          await live.cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
          await live.cdp.send("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }, { exclude: true }] });
        }
        live.steady = true;
        this.live = live;
        this.install.launched(now.version);
        if (this.keepTimer) clearInterval(this.keepTimer);
        this.keepTimer = setInterval(() => { if (mode === "window" || [...live.tabs.values()].every(tab => !tab.busy)) void this.keepCookies(live).catch(() => undefined); }, mode === "window" ? this.limits.windowKeepMs : this.limits.keepMs);
        this.keepTimer.unref?.();
        this.rest();
        return live;
      } catch {
        const end = await Promise.race([live.process.exited, Bun.sleep(2_000).then(() => null)]);
        await this.reap(live, 0);
        // 앞서 켠 것이 프로필을 쥐고 있었거나(21) 관이 일찍 끊겼다(0). 한 번만 다시 켠다.
        if (!again && !this.closed && (end?.code === 0 || end?.code === 21)) continue;
        throw new BrowserGone("켜지 못함");
      }
    }
  }
  private exited(live: Live, end: { code: number | null; signal: string | null }): void {
    if (!live.asked && end.signal && end.signal !== "SIGKILL") this.crashes.push(Date.now());
    if (!live.asked && live.mode === "headless") console.warn(`[browser] 브라우저가 스스로 끝났습니다(${end.signal ?? end.code})`);
    live.dead = true;
    live.cdp.end();
  }
  /** 탭에 보낸 명령이 늦었다. 다른 출처 프레임이면 그 프레임만 떼고, 아니면 탭을 닫는다. 브라우저가 통째로 멈춘 것이면 탭을 닫으라는 말에도 답하지 않으므로 바로 끝낸다. */
  private stuck(live: Live, sessionId: string, method: string): void {
    const tab = live.sessions.get(sessionId);
    if (!tab) return;
    if (!this.loseFrame(live, tab, sessionId)) { console.warn(`[browser] 답하지 않는 화면을 닫습니다(${method})`); tab.ended = "stuck"; void this.closeTab(live, tab); }
    if (this.asking) return;
    const asking = live.cdp.send("Browser.getVersion", {}, undefined, { timeoutMs: BROWSER_LIMITS.aliveMs, soft: true }).then(() => undefined, () => {
      if (live.dead) return;
      console.warn("[browser] 브라우저가 답하지 않아 끝냅니다");
      live.cdp.end();
    }).finally(() => { if (this.asking === asking) this.asking = null; });
    this.asking = asking;
  }
  /** 죽었거나 답하지 않는 다른 출처 프레임 하나만 뗀다. 우리 세션과, 다리가 직원의 데몬에게 준 세션 둘 다다. 탭 자체의 세션이면 false. */
  private loseFrame(live: Live, tab: Tab, sessionId: string): boolean {
    const frame = tab.loseFrame(sessionId);
    if (!frame) return false;
    live.sessions.delete(sessionId); live.cdp.drop(sessionId);
    for (const [at, link] of [...live.linked]) { const one = link.frame(at); if (one?.target === frame) this.unlink(live, at, frame, one.parent); }
    console.warn("[browser] 죽었거나 답하지 않는 프레임 하나를 뗍니다");
    return true;
  }
  /** 갑자기 닫힌 화면의 주소를 적어 둔다: 팀장이 다시 열 수 있게 한 번 알려 준다. */
  private remember(memberId: string, tab: Tab): void { if (!tab.barred && /^https?:/.test(tab.at)) this.lastUrls.set(memberId, tab.at); }
  /** 관이 끊겼거나 브라우저가 답하지 않는다. */
  private gone(live: Live): void {
    live.dead = true;
    for (const tab of live.tabs.values()) { if (tab.team && !tab.openerId) this.remember(tab.owner.slice(5), opened(live, tab).at(-1) ?? tab); tab.ended ||= "gone"; }
    for (const tab of live.tabs.values()) tab.end();
    live.tabs.clear(); live.sessions.clear(); live.fresh.clear(); live.linked.clear();
    this.bridge.end();
    if (this.live !== live) return;
    this.live = null;
    if (live.asked) return;
    this.stopping ??= this.reap(live, 1_000).finally(() => { this.stopping = null; });
    if (live.mode === "window") void this.leaveWindow();
  }
  /** 끝난 것을 확인하고 흔적을 지운다. */
  private async reap(live: Live, graceMs: number): Promise<void> {
    live.cdp.end();
    live.process.closeInput();
    if (await Promise.race([live.process.exited.then(() => true), Bun.sleep(graceMs).then(() => false)]) === false) { live.process.kill(); await Promise.race([live.process.exited, Bun.sleep(2_000)]); }
    await this.sweep().catch(() => false);
    try { scrubProfile(this.profile); } catch (error) { console.warn("[browser] 프로필을 치우지 못했습니다:", (error as NodeJS.ErrnoException).code ?? "오류"); }
  }
  private async stop(graceMs: number = BROWSER_LIMITS.closeMs): Promise<void> {
    await this.starting?.catch(() => undefined);
    if (this.stopping) return this.stopping;
    const { live } = this;
    if (!live) return;
    return this.stopping = (async () => {
      live.asked = true;
      if (this.keepTimer) { clearInterval(this.keepTimer); this.keepTimer = null; }
      // 화면을 먼저 닫는다: 쿠키를 다시 넣는 사이 사이트가 값을 바꾸지 않게 한다.
      await Promise.race([Promise.all([...live.tabs.values()].filter(tab => !tab.openerId).map(tab => this.closeTab(live, tab))), Bun.sleep(1_000)]);
      await Promise.race([this.keepCookies(live).catch(() => undefined), Bun.sleep(1_000)]);
      this.live = null;
      if (!live.dead) void live.cdp.send("Browser.close", {}, undefined, { soft: true }).catch(() => undefined);
      await Promise.race([live.process.exited, Bun.sleep(graceMs)]);
      await this.reap(live, 2_000);
    })().finally(() => { this.stopping = null; });
  }
  /** 아무도 쓰지 않은 지 3분이면 끈다. */
  private rest(): void {
    if (this.restTimer) clearTimeout(this.restTimer);
    this.restTimer = null;
    if (!this.live || this.window || this.logins || this.working || this.live.tabs.size) return;
    this.restTimer = setTimeout(() => { if (this.live && !this.window && !this.logins && !this.working && !this.live.tabs.size) void this.stop(); }, this.limits.restMs);
    this.restTimer.unref?.();
  }
  /** 네트워크 프로세스의 pid(없으면 0). 앞서 본 것과 다르면 그사이 죽어서, 오가던 요청이 모두 취소로 끝났다. */
  async network(): Promise<number> {
    const got = await this.live?.cdp.send("SystemInfo.getProcessInfo", {}, undefined, { soft: true }).catch(() => null);
    return (got?.processInfo as { type: string; id: number }[] | undefined)?.find(p => p.type.startsWith("network."))?.id ?? 0;
  }
  /** 지울 로그인 상태가 있을 수 있는가. */
  get hasProfile(): boolean { return existsSync(this.profile); }
  /** 남은 로그인 상태를 모두 지운다: 끄고 프로필을 통째로 없앤다. 받아 둔 브라우저는 그대로다. */
  async clearLogins(): Promise<void> {
    if (this.window || this.logins) throw new BrowserGone("로그인하는 중");
    await this.stop();
    while (this.stopping) await this.stopping;
    const work = (async () => {
      if (!await this.sweep()) throw new BrowserGone("브라우저가 끝나지 않음");
      rmSync(this.profile, { recursive: true, force: true });
      this.lastUrls.clear();
    })();
    // 지우는 동안에는 켜지 않는다.
    const held = work.catch(() => undefined).finally(() => { if (this.stopping === held) this.stopping = null; });
    this.stopping = held;
    await work;
  }
  /** 서버가 꺼진다. 받는 중이면 끊는다(받은 조각은 남는다). */
  async close(): Promise<void> {
    this.closed = true;
    this.bridge.end();
    this.install.stop();
    if (this.restTimer) clearTimeout(this.restTimer);
    await this.stop(3_000);
    await Promise.race([this.install.idle(), Bun.sleep(1_000)]);
  }

  /** 새로 받은 판을 임시 프로필로 켜 본다. 실제로 쓰는 설정을 모두 싣는다: --version 만으로는 설정이 어울리지 않아 죽는 것을 알 수 없다. */
  private async tryRun(bin: string, version: string): Promise<"ok" | "crashed" | "failed"> {
    const profile = mkdtempSync(join(this.dir, "fetch", "try-")), root = join(this.dir, "fetch");
    try {
      scrubProfile(profile); writePreferences(profile);
      const { process, cdp } = this.open(launchCommand(bin, launchArgs({ profile, mode: "headless", version, lang: this.options.lang?.() })), { event: () => {}, gone: () => {} });
      let ok = false;
      try {
        const { product } = await cdp.send("Browser.getVersion", {}, undefined, { timeoutMs: 60_000 });
        const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true }), { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
        ok = String(product).endsWith(`/${version}`) && !!(await cdp.send("Page.captureScreenshot", { format: "jpeg" }, sessionId)).data;
      } catch { /* 아래에서 정한다 */ }
      const early = await Promise.race([process.exited, Bun.sleep(100).then(() => null)]);
      if (!early) void cdp.send("Browser.close", {}, undefined, { soft: true }).catch(() => undefined);
      const end = early ?? await Promise.race([process.exited, Bun.sleep(5_000).then(() => null)]);
      cdp.end(); process.closeInput();
      if (!end) { process.kill(); await process.exited; }
      if (end?.signal && end.signal !== "SIGKILL") return "crashed";
      return ok ? "ok" : "failed";
    } finally { await sweepBrowsers([root], profile, this.table).catch(() => false); rmSync(profile, { recursive: true, force: true }); }
  }

  // ---- 탭 ----
  private event(live: Live, event: CdpEvent): void {
    const { method, params, sessionId } = event, link = sessionId ? live.linked.get(sessionId) : undefined;
    if (link) {
      // 다리가 붙인 세션에서 붙은 프레임도 그 직원의 것이다.
      if (method === "Target.attachedToTarget") { live.linked.set(params.sessionId, link); link.framed(params, sessionId!); }
      else if (method === "Target.detachedFromTarget") this.unlink(live, params.sessionId, params.targetId, sessionId);
      else { if (method === "Network.requestWillBeSent") link.sessions.get(sessionId!)?.sent(params); link.heard(event); }
      return;
    }
    switch (method) {
      case "Target.attachedToTarget": {
        const again = sessionId ? undefined : live.tabs.get(params.targetInfo.targetId);
        // 이미 우리 탭인 것에 또 붙었다: 다리가 그 직원에게 준 세션이다.
        if (again) {
          const to = again.team ? this.bridge.link(again.owner.slice(5)) : undefined;
          if (!to) { void live.cdp.send("Target.detachFromTarget", { sessionId: params.sessionId }).catch(() => undefined); return; }
          live.linked.set(params.sessionId, to); to.sessions.set(params.sessionId, again); to.event(method, params);
          return;
        }
        const { targetInfo, sessionId: at } = params, parent = sessionId ? live.sessions.get(sessionId) : undefined;
        if (targetInfo.type === "iframe") {
          if (parent) { live.sessions.set(at, parent); parent.addFrame(at, targetInfo.targetId); } else void live.cdp.send("Runtime.runIfWaitingForDebugger", {}, at, { soft: true }).catch(() => undefined);
          return;
        }
        if (targetInfo.type !== "page" || !live.steady) return;
        const opener = targetInfo.openerId ? live.tabs.get(targetInfo.openerId) : undefined;
        if (opener) {
          const tab = this.adopt(live, targetInfo.targetId, at, opener.owner, opener.targetId);
          if ([...live.tabs.values()].filter(x => x.owner === opener.owner && x.openerId).length > BROWSER_LIMITS.popups) void this.closeTab(live, tab);
          else { opener.wake(); if (tab.team) this.bridge.link(tab.owner.slice(5))?.opened(tab, String(targetInfo.url ?? "")); }
        } else if (live.creating) { live.fresh.set(targetInfo.targetId, at); }
        // 주인을 모르는 탭은 두지 않는다.
        else void live.cdp.send("Target.closeTarget", { targetId: targetInfo.targetId }).catch(() => undefined);
        return;
      }
      case "Target.detachedFromTarget": {
        if (this.unlink(live, params.sessionId, params.targetId)) return;
        const tab = live.sessions.get(params.sessionId);
        live.sessions.delete(params.sessionId);
        live.cdp.drop(params.sessionId);
        if (tab && !tab.dropFrame(params.sessionId)) this.forget(live, tab);
        return;
      }
      case "Target.targetCreated": if (live.mode === "window") live.windows.add(params.targetInfo.targetId); return;
      case "Target.targetDestroyed":
        // 대표가 창을 모두 닫았다: 창을 닫고 잊어도 팀이 20분을 기다리지 않게 바로 돌아온다.
        if (live.mode === "window" && live.windows.delete(params.targetId) && !live.windows.size && this.live === live) void this.leaveWindow();
        return;
      case "Browser.downloadWillBegin": return this.downloading(live, params);
      case "Browser.downloadProgress": return this.progress(live, params);
    }
    const tab = sessionId ? live.sessions.get(sessionId) : undefined;
    if (method === "Network.responseReceived") {
      if (tab && params.type === "Document" && this.options.peer?.(String(params.response?.remoteIPAddress ?? "")) === false) { console.warn("[browser] 이 Mac 이나 집 안을 가리키는 주소라 탭을 닫습니다"); tab.barred = true; void this.closeTab(live, tab); } else tab?.answered(String(params.type), Number(params.response?.status), String(params.requestId), String(params.response?.mimeType ?? ""), bodySize(params.response?.headers));
      return;
    }
    if (method === "Network.dataReceived") { tab?.received(String(params.requestId), Number(params.encodedDataLength) || 0); return; }
    if (method === "Network.loadingFailed") {
      const id = String(params.requestId);
      // 화면이 넘어가며 그만둔 것과 규칙(CORS, 막힌 주소)으로 늘 거절되는 것은 실패가 아니다.
      if (params.canceled) tab?.canceled(String(params.type), id, Number(params.timestamp) || 0); else if (params.corsErrorStatus) tab?.walled(String(params.type), id); else if (!params.blockedReason) tab?.answered(String(params.type), 0, id);
      tab?.network("loadingFailed", id, sessionId);
      return;
    }
    if (method === "Inspector.targetCrashed") {
      if (!tab || this.loseFrame(live, tab, sessionId!)) return;
      console.warn("[browser] 화면이 죽어 탭을 닫습니다");
      tab.ended = "crashed"; void this.closeTab(live, tab);
      return;
    }
    tab?.event(event);
  }
  /** 다리가 준 세션이 떨어졌다. 다리의 것이 아니면 false. */
  private unlink(live: Live, sessionId: string, targetId: string, parent?: string): boolean {
    const link = live.linked.get(sessionId);
    if (!link) return false;
    live.linked.delete(sessionId); live.cdp.drop(sessionId);
    if (link.dropped(sessionId)) link.event("Target.detachedFromTarget", { sessionId, targetId }, parent);
    return true;
  }
  private adopt(live: Live, targetId: string, sessionId: string, owner: TabOwner, openerId?: string): Tab {
    const tab = new Tab({
      send: (method, params, at, options) => live.cdp.send(method, params, at, options),
      secret: (at, bytes, to) => live.cdp.sendSecret(at, bytes, to),
      allowed: (_tab, raw) => this.mayOpen(raw),
    }, targetId, sessionId, owner, openerId);
    live.tabs.set(targetId, tab); live.sessions.set(sessionId, tab);
    return tab;
  }
  private forget(live: Live, tab: Tab): void {
    live.tabs.delete(tab.targetId);
    // 새 창이 또 새 창을 열고 자기는 닫히면, 남은 창은 그 앞의 탭에 잇는다. 첫 탭이 닫혔으면 가장 먼저 열린 것이 첫 탭이 된다. 끊어 두면 아무도 닫지 못한다.
    const kids = [...live.tabs.values()].filter(one => one.openerId === tab.targetId), to = tab.openerId ?? kids[0]?.targetId;
    for (const kid of kids) kid.openerId = kid.targetId === to ? undefined : to;
    const heir = to && !tab.openerId ? live.tabs.get(to) : undefined;
    if (heir) { for (const [guid, item] of tab.downloads) heir.downloads.set(guid, item); heir.skipped += tab.skipped; }
    if (!tab.openerId && !heir) for (const item of tab.downloads.values()) { if (item.state === "going") void live.cdp.send("Browser.cancelDownload", { guid: item.guid }).catch(() => undefined); if (item.state !== "taken") rmSync(item.path, { force: true }); }
    if (tab.team && !tab.openerId && !heir) this.remember(tab.owner.slice(5), tab);
    if (tab.team) this.bridge.link(tab.owner.slice(5))?.closed(tab);
    for (const [sessionId, owner] of live.sessions) if (owner === tab) { live.sessions.delete(sessionId); live.cdp.drop(sessionId); }
    tab.end();
    this.rest();
  }
  /** 빈 새 탭. */
  private async create(owner: TabOwner): Promise<Tab> {
    const live = await this.ensure();
    live.creating++;
    try {
      const { targetId } = await live.cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
      for (const until = Date.now() + 15_000; !live.fresh.has(targetId); await Bun.sleep(10)) if (live.dead || Date.now() > until) throw new BrowserGone("탭을 열지 못함");
      const sessionId = live.fresh.get(targetId)!;
      live.fresh.delete(targetId);
      return this.adopt(live, targetId, sessionId, owner);
    } catch (error) { throw error instanceof BrowserGone ? error : new BrowserGone("탭을 열지 못함"); } finally {
      if (!--live.creating) { for (const targetId of live.fresh.keys()) void live.cdp.send("Target.closeTarget", { targetId }).catch(() => undefined); live.fresh.clear(); }
    }
  }
  /** 탭과 거기서 열린 새 창을 모두 닫는다. */
  private async closeTab(live: Live, tab: Tab): Promise<void> {
    const all = [tab, ...opened(live, tab)];
    for (const one of all) this.forget(live, one);
    await Promise.all(all.map(one => live.cdp.send("Target.closeTarget", { targetId: one.targetId }).catch(() => undefined)));
  }
  /** 로그인 탭이 쓴다. */
  loginTab(): Promise<Tab> { return this.create("login"); }
  async dropTab(tab: Tab): Promise<void> { if (this.live?.tabs.get(tab.targetId) === tab) await this.closeTab(this.live, tab); }
  /** 이 탭에서 열려 아직 살아 있는 새 창(연 차례대로). */
  popups(tab: Tab): Tab[] { return this.live ? opened(this.live, tab) : []; }

  // ---- 로그인 ----
  async session(): Promise<SiteTab> {
    if (this.windowed) throw new BrowserGone("대표가 로그인 창을 쓰는 중");
    this.logins++;
    let over = false;
    const done = () => { if (!over) { over = true; if (!--this.logins && this.live) for (const tab of this.live.tabs.values()) if (!tab.team) void this.closeTab(this.live, tab); this.rest(); } };
    try { await this.ensure(); return new LoginTab(this, done, !!this.options.allowLocal); } catch (error) { done(); throw error; }
  }
  /** 세션 쿠키의 만료만 30일 뒤로 바꿔 다시 넣는다: 브라우저를 껐다 켜도 로그인이 남는다. 값은 프로필 밖에 두지 않고, 개수도 이름도 기록하지 않는다. */
  async keep(): Promise<void> { if (this.live && !this.live.dead) await this.keepCookies(this.live); }
  private async keepCookies(live: Live): Promise<void> {
    const { cookies } = await live.cdp.send("Storage.getCookies", {}, undefined, { soft: true }) as { cookies: Record<string, any>[] }, expires = Math.floor((Date.now() + BROWSER_LIMITS.cookieMs) / 1_000);
    await Promise.all(cookies.filter(cookie => cookie.session).map(cookie => {
      const { name, value, path, secure, httpOnly, sameSite, priority, sourceScheme, sourcePort, partitionKey, domain } = cookie;
      // host 쿠키는 domain 을 주면 하위 주소로 넓어진다. 주소로 준다.
      const where = domain.startsWith(".") ? { domain } : { url: `http${secure ? "s" : ""}://${domain}${path}` };
      return live.cdp.send("Storage.setCookies", { cookies: [{ name, value, path, secure, httpOnly, priority, sourceScheme, sourcePort, expires, ...where, ...(sameSite ? { sameSite } : {}), ...(partitionKey ? { partitionKey } : {}) }] }, undefined, { soft: true }).catch(() => undefined);
    }));
  }

  // ---- Mac 에서 직접 ----
  /** 대표가 로그인 창을 쓰는 중이다. 팀의 도구와 다른 로그인은 기다린다. */
  get windowed(): boolean { return this.window; }
  /** 같은 프로필을 보통 창으로 다시 띄워 url 을 보인다. 대표가 눌렀을 때만 부른다. */
  async showWindow(url: string): Promise<void> {
    this.window = true;
    try {
      for (const until = Date.now() + 5_000; this.working && Date.now() < until;) await Bun.sleep(50);
      for (const tab of this.live?.tabs.values() ?? []) if (tab.team && !tab.openerId) { const at = await Promise.race([tab.url().catch(() => ""), Bun.sleep(1_000).then(() => "")]); if (at) this.lastUrls.set(tab.owner.slice(5), at); }
      await this.stop();
      const live = await (this.starting ??= this.start("window").finally(() => { this.starting = null; })), { targetId } = await live.cdp.send("Target.createTarget", { url, newWindow: true });
      live.windows.add(targetId);
      await live.cdp.send("Target.activateTarget", { targetId }).catch(() => undefined);
      (this.options.activate ?? bringToFront)(live.process.pid);
    } catch (error) { await this.leaveWindow(); throw error instanceof BrowserGone ? error : new BrowserGone("창을 열지 못함"); }
  }
  /** 창을 닫고 창 없는 쪽으로 돌아온다. 다시 켜는 것은 다음에 쓸 때다. */
  async leaveWindow(): Promise<void> {
    if (!this.window) return;
    await (this.leaving ??= this.stop().finally(() => { this.window = false; this.leaving = null; }));
  }

  // ---- 팀의 도구가 쓰는 것(로그인 탭은 여기서 가리킬 수 없다) ----
  /** 팀의 일 하나를 시작한다. 끝나면 돌려받은 것을 부른다. 창 모드면 null: 대표가 로그인 창을 쓰는 중이라 기다려야 한다. */
  enterTeam(): (() => void) | null {
    if (this.windowed) return null;
    this.working++;
    let over = false;
    return () => { if (!over) { over = true; this.working--; this.rest(); } };
  }
  /** 이 팀장의 지금 화면: 새 창이 열려 있으면 그 창. 없으면 null. */
  teamTab(memberId: string): Tab | null { const main = this.teamMain(memberId); return main && (this.popups(main).at(-1) ?? main); }
  private teamMain(memberId: string): Tab | null { return [...this.live?.tabs.values() ?? []].find(tab => tab.owner === `team:${memberId}` && !tab.openerId) ?? null; }
  /** 이 팀장의 새 탭. 앞 탭은 닫는다. */
  async openTeam(memberId: string): Promise<Tab> {
    if (this.windowed) throw new BrowserGone("대표가 로그인 창을 쓰는 중");
    const old = this.teamMain(memberId), tab = await this.create(`team:${memberId}`);
    if (old) await this.dropTab(old);
    this.lastUrls.delete(memberId);
    return tab;
  }
  /** keep 이면 보던 주소를 남긴다(오래 쉬었거나 자리가 모자라 우리가 닫을 때). */
  async closeTeam(memberId: string, keep = false): Promise<void> { const main = this.teamMain(memberId); if (main) await this.dropTab(main); if (!keep) this.lastUrls.delete(memberId); }
  /** 팀장마다 열어 둔 탭(새 창은 빼고). 오래 쉰 것을 닫거나 얼릴 때 본다. */
  teamTabs(): { memberId: string; tab: Tab }[] { return [...this.live?.tabs.values() ?? []].filter(tab => tab.team && !tab.openerId).map(tab => ({ memberId: tab.owner.slice(5), tab })); }
  /** 이 팀장이 닫지 않았는데 닫힌 화면의 주소(창 모드로 바꿈, 오래 쉼, 화면이나 브라우저가 죽음). 한 번만 준다. */
  takeLastUrl(memberId: string): string | null { const url = this.lastUrls.get(memberId) ?? null; this.lastUrls.delete(memberId); return url; }

  // ---- 내려받기 ----
  private downloading(live: Live, { frameId, guid, suggestedFilename }: { frameId: string; guid: string; suggestedFilename: string }): void {
    const tab = [...live.tabs.values()].find(one => one.hasFrame(frameId));
    // 로그인 화면이나 주인을 모르는 화면의 내려받기는 받지 않는다.
    if (!tab?.team) { void live.cdp.send("Browser.cancelDownload", { guid }).catch(() => undefined); return; }
    if (tab.downloads.has(guid)) return;
    const waiting = new Map([...live.tabs.values()].filter(one => one.owner === tab.owner).flatMap(one => [...one.downloads.values()]).filter(item => item.state === "going" || item.state === "done").map(item => [item.guid, item]));
    if (waiting.size >= BROWSER_LIMITS.downloads || [...waiting.values()].reduce((sum, item) => sum + item.bytes, 0) >= BROWSER_LIMITS.downloadAll) {
      void live.cdp.send("Browser.cancelDownload", { guid }).catch(() => undefined);
      let root = tab;
      for (let at: Tab | undefined = tab; at; at = at.openerId ? live.tabs.get(at.openerId) : undefined) root = at;
      root.skipped++; tab.stayed(); root.wake();
      return;
    }
    const item: TabDownload = { guid, name: String(suggestedFilename ?? ""), bytes: 0, state: "going", path: join(this.incoming, guid) };
    tab.downloads.set(guid, item);
    if (frameId === tab.targetId) tab.stayed();
    for (let at = tab; at.openerId;) { const opener = live.tabs.get(at.openerId); if (!opener) break; opener.downloads.set(guid, item); opener.wake(); at = opener; }
    tab.wake();
  }
  private progress(live: Live, { guid, receivedBytes, totalBytes, state }: { guid: string; receivedBytes: number; totalBytes: number; state: string }): void {
    const held = [...live.tabs.values()].filter(tab => tab.downloads.has(guid));
    // 받지 않기로 했거나 화면이 닫힌 뒤에 끝난 파일은 아무도 가져가지 않는다.
    if (!held.length && state !== "inProgress" && /^[\w-]+$/.test(guid)) rmSync(join(this.incoming, guid), { force: true });
    for (const tab of held) {
      const item = tab.downloads.get(guid);
      if (!item || item.state === "too_big" || item.state === "taken") continue;
      item.bytes = receivedBytes;
      if (Math.max(receivedBytes, totalBytes) > BROWSER_LIMITS.download) { item.state = "too_big"; void live.cdp.send("Browser.cancelDownload", { guid }).catch(() => undefined); }
      else if (state === "completed") item.state = "done"; else if (state === "canceled") item.state = "failed";
      if (item.state !== "going") tab.wake();
    }
  }
}

const opened = (live: Live, tab: Tab): Tab[] => [...live.tabs.values()].filter(other => {
  for (let at: Tab | undefined = other; at?.openerId; at = live.tabs.get(at.openerId)) if (at.openerId === tab.targetId) return true;
  return false;
});
/** 번들 ID 가 같은 다른 Chrome for Testing(개발자의 puppeteer 등)이 앞으로 오지 않게 pid 로 고른다. */
function bringToFront(pid: number): void {
  try { Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}).activateWithOptions(3)`], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref(); } catch { /* 창은 떠 있다 */ }
}
