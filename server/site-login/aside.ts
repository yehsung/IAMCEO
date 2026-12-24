// 0.4.0: 대화창에서 사이트 로그인 — 대표의 Mac 에 있는 Aside 브라우저를 부르는 곳은 여기뿐이다.
//
// 둘로 나눈다
// - 쥔 세션(`aside mcp`): 탭을 열고, 주소와 칸의 종류를 읽고, 아이디를 넣고, 그림을 받고, 누른다. 비밀번호와 인증번호는 받지 않는다.
// - 넣는 호출(`aside repl --secret v=-`): 비밀 값은 표준 입력으로만 받고 그 탭의 표시된 칸에 한 번 넣고 끝난다. 코드에는 그 값을 읽을 길이 없다(secret() 은 넣기만 된다).
//
// 지키는 것
// - 비밀 값은 인자·환경 변수·파일·기록에 넣지 않고 글자로 바꾸지 않는다. 자식의 출력은 `IAMCEO:` 한 줄만 읽고 나머지는 버린다(오류 글에 화면의 글이 섞일 수 있다).
// - `aside secret set`(다른 세션이 꺼낼 수 있다)과 display()(파일을 남긴다)는 쓰지 않는다.
// - 이 서버가 연 탭만 쓰고 닫는다. 대표의 탭 목록은 읽지 않는다. 대표가 누른 때(show)만 창을 앞으로 보인다.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { programEnv } from "../runner/env.ts";
import { systemProcesses, type ProcessTable } from "../process-tree.ts";
import type { SiteLoginInput } from "../../shared/types.ts";
import { checkField, clearSecrets, focusOf, holdDialogs, lookFrame, mergeLooks, takeDialog, type FrameLook, type PageLook } from "./page-code.ts";

/** 브라우저가 답하지 않거나 세션이 끝났다. 글에는 화면의 내용이 없다. */
export class BrowserGone extends Error { constructor(what: string) { super(`브라우저가 답하지 않았습니다: ${what}`); } }

/** 화면을 열지 못했다(인터넷이 끊김, 사이트가 답하지 않음). 세션은 살아 있다. 브라우저의 오류 화면을 사이트의 화면으로 읽으면 안 된다. */
export class PageFailed extends BrowserGone { constructor() { super("화면을 열지 못함"); } }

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
}

/** busy 는 아직 끝나지 않은 요청이 있는가, requests 는 이 탭이 지금까지 보낸 요청 수(주소도 몸도 읽지 않는다). */
export interface Seen { look: PageLook; busy: boolean; requests: number }

/** 탭을 쥔 세션 하나. close 하면 그 세션이 연 탭이 모두 닫힌다. */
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
  size(width: number, height: number): Promise<void>;
  shot(): Promise<ViewShot>;
  /** 초점이 있는 칸에 표시를 단다. */
  markFocus(mark: string): Promise<{ origin: string; password: boolean } | null>;
  input(input: SiteLoginInput): Promise<void>;
  /** 그 탭을 Aside 의 맨 앞에 보인다(대표가 눌렀을 때만). */
  show(): Promise<void>;
  close(): Promise<void>;
}
export interface SiteBrowser {
  /** 이 Mac 에 있는가. 띄우지 않고 본다. */
  available(): boolean;
  session(): Promise<SiteTab>;
  /** 다른 일이 브라우저를 쓰고 있으면 그 일의 폴더(모르면 빈 글), 아니면 null. */
  busy(): Promise<{ folder: string } | null>;
}

const MARK = "IAMCEO:";
const OUTPUT_MAX = 24 * 1024 * 1024;
/** 화면 하나를 여는 데 기다리는 시간. 부탁(site_login)은 둘을 여는데 팀장의 도구가 1분쯤에서 끊는다. */
const OPEN_MS = 25_000;
const fallback = () => [join(homedir(), ".local/bin/aside"), "/opt/homebrew/bin/aside", "/usr/local/bin/aside"];
export function findAside(path = process.env.PATH ?? ""): string | null { return Bun.which("aside", { PATH: path }) ?? fallback().find(existsSync) ?? null; }

/** 자식의 출력에서 우리가 찍은 마지막 한 줄만 꺼낸다. */
export function readMark(text: string): unknown {
  const at = text.lastIndexOf(MARK);
  if (at < 0) return undefined;
  const line = text.slice(at + MARK.length).split("\n", 1)[0]!;
  try { return JSON.parse(line); } catch { return undefined; }
}

/** 화면 안에서 돌 함수를 REPL 코드의 글로 만든다. */
const inPage = (fn: (...args: any[]) => unknown, ...args: unknown[]): string => `(${String(fn)})(${args.map(arg => arg === undefined ? "undefined" : JSON.stringify(arg)).join(", ")})`;
const evaluate = (target: string, fn: (...args: any[]) => unknown, ...args: unknown[]): string => `${target}.evaluate(${JSON.stringify(inPage(fn, ...args))})`;
const say = (value: string): string => `console.log(${JSON.stringify(MARK)} + JSON.stringify(${value}));`;

/** 넣는 호출의 코드. 비밀 값은 secret('v') 로만 가리킨다. 인자로 보이는 글이라 아이디도 넣지 않는다. */
export function putCode(targetId: string, input: PutInput, allowLocal: boolean): string {
  const name = `${input.field}-${input.mark}`, spot = JSON.stringify(`[data-iamceo="${name}"]`), go = JSON.stringify(`[data-iamceo="go-${input.mark}"]`);
  const check = evaluate("f", checkField, name, input.origin, !!input.onlyPassword, allowLocal);
  const write = input.field === "focus" || input.boxes ? `await box.pressSequentially(secret('v'), { timeout: 5000 });` : `await box.fill(secret('v'), { timeout: 4000 });`;
  // 넣은 뒤 누르지 못했으면 칸을 비운다. 눌렀는지 모르면(누르다 던짐) 결과를 보러 가야 하므로 sent 로 둔다.
  const press = input.field === "focus" ? "" : `
      const go = f.locator(${go}).first();
      let has = false; try { has = await go.count() > 0; } catch {}
      if (await ${check} !== 'ok') { try { await ${evaluate("f", clearSecrets)}; } catch {} r = 'moved'; break; }
      try { if (has) await go.click({ moveBeforeClick: false, delay: 0, waitAfter: false, timeout: 3000 }); else await box.press('Enter'); } catch {}`;
  return `const p = await attachBrowserTab(${JSON.stringify(targetId)});
let r = 'none';
for (const f of p.frames()) {
  let c = 'none'; try { c = await ${check}; } catch {}
  if (c === 'none') continue;
  r = c; if (c !== 'ok') break;
  const box = f.locator(${spot}).first();
  try { ${write} } catch { try { await ${evaluate("f", clearSecrets)}; } catch {} r = 'failed'; break; }
  r = 'sent';${press}
  break;
}
${say("{ r }")}`;
}

interface Pending { done(text: string): void; fail(error: Error): void }

class AsideTab implements SiteTab {
  private readonly child: Bun.Subprocess<"pipe", "pipe", "ignore">;
  private readonly waits = new Map<number, Pending>();
  private seq = 0;
  private over = false;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly bin: string, private readonly env: Record<string, string>, private readonly allowLocal: boolean, private readonly track: (pid: number, on: boolean) => void) {
    this.child = Bun.spawn([bin, "mcp"], { cwd: homedir(), env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    track(this.child.pid, true);
    void this.read().catch(() => undefined).finally(() => this.end());
    void this.child.exited.then(() => { track(this.child.pid, false); this.end(); });
  }
  async start(): Promise<this> {
    await this.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "iamceo", version: "1" } }, 15_000);
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return this;
  }

  // ---- 주고받기 ----
  private send(message: unknown): void {
    if (this.over) throw new BrowserGone("끝난 세션");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    this.child.stdin.flush();
  }
  private request(method: string, params: unknown, timeoutMs: number): Promise<any> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(() => reject(new BrowserGone("시간이 지남"))), timeoutMs);
      const finish = (work: () => void) => { clearTimeout(timer); this.waits.delete(id); work(); };
      this.waits.set(id, { done: text => finish(() => { try { resolve(JSON.parse(text)); } catch { reject(new BrowserGone("알 수 없는 답")); } }), fail: error => finish(() => reject(error)) });
      try { this.send({ jsonrpc: "2.0", id, method, params }); } catch (error) { finish(() => reject(error as Error)); }
    });
  }
  private async read(): Promise<void> {
    const decoder = new TextDecoder();
    let held = "";
    for await (const chunk of this.child.stdout as unknown as AsyncIterable<Uint8Array>) {
      held += decoder.decode(chunk, { stream: true });
      if (held.length > OUTPUT_MAX) { this.kill(); return; }
      for (let at; (at = held.indexOf("\n")) >= 0;) {
        const line = held.slice(0, at);
        held = held.slice(at + 1);
        const id = /"id":\s*(\d+)/.exec(line.slice(-40))?.[1] ?? /^\{"jsonrpc":"2\.0","id":(\d+)/.exec(line)?.[1] ?? (() => { try { return JSON.parse(line)?.id as number | undefined; } catch { return undefined; } })();
        if (id !== undefined) this.waits.get(Number(id))?.done(line);
      }
    }
  }
  /** REPL 코드 하나. 차례로 하나씩 돈다. 우리가 찍은 값만 돌려준다. */
  private run<T>(code: string, timeoutMs = 20_000): Promise<T> {
    const work = this.tail.then(async () => {
      const answer = await this.request("tools/call", { name: "repl", arguments: { title: "사이트 로그인", agent: "other", code: `{\n${code}\n}` } }, timeoutMs);
      const text = (answer?.result?.content ?? []).map((part: { text?: unknown }) => typeof part?.text === "string" ? part.text : "").join("\n"), value = readMark(text);
      if (value === undefined) throw new BrowserGone("결과를 읽지 못함");
      return value as T;
    });
    this.tail = work.catch(() => undefined);
    return work;
  }

  // ---- 화면 읽기 ----
  private static readonly looks = (page: string, mark?: string): string => `await Promise.all(${page}.frames().map(f => ${evaluate("f", lookFrame, mark)}.catch(() => null)))`;
  async open(url: string): Promise<PageLook> {
    const got = await this.run<{ frames: (FrameLook | null)[] }>(`
      const old = globalThis.iamTab;
      const t = await openTab(${JSON.stringify(url)});
      globalThis.iamTab = t; globalThis.iamPops = []; globalThis.iamOpen = 0; globalThis.iamAll = 0;
      const more = () => { globalThis.iamOpen++; globalThis.iamAll++; }, less = () => { globalThis.iamOpen = Math.max(0, globalThis.iamOpen - 1); };
      try { t.on('request', more); t.on('requestfinished', less); t.on('requestfailed', less); } catch {}
      try { t.on('popup', p => globalThis.iamPops.push(p)); } catch {}
      if (old) { try { await closeTab(old); } catch {} }
      ${say(`{ frames: ${AsideTab.looks("t")} }`)}`, OPEN_MS);
    return this.whole(got.frames);
  }
  async peek(url: string): Promise<PageLook> {
    const got = await this.run<{ frames: (FrameLook | null)[] }>(`
      const t = await openTab(${JSON.stringify(url)});
      let frames = []; try { frames = ${AsideTab.looks("t")}; } finally { try { await closeTab(t); } catch {} }
      ${say("{ frames }")}`, OPEN_MS);
    return this.whole(got.frames);
  }
  private whole(frames: (FrameLook | null)[]): PageLook {
    const look = mergeLooks(frames);
    if (!look) throw new BrowserGone("화면을 읽지 못함");
    // 오류 화면과 빈 화면의 origin 은 "null" 이다.
    if (!/^https?:/.test(look.top.origin)) throw new PageFailed();
    return look;
  }
  async look(mark?: string): Promise<Seen | null> {
    const got = await this.run<{ frames: (FrameLook | null)[]; open: number; all: number }>(say(`{ frames: ${AsideTab.looks("globalThis.iamTab", mark)}, open: globalThis.iamOpen, all: globalThis.iamAll }`));
    const look = mergeLooks(got.frames);
    return look && { look, busy: got.open > 0, requests: got.all };
  }

  // ---- 넣기 ----
  async fillId({ mark, origin, id, press }: { mark: string; origin: string; id: string; press: boolean }): Promise<PutResult> {
    const name = `id-${mark}`;
    return (await this.run<{ r: PutResult }>(`
      let r = 'none';
      for (const f of globalThis.iamTab.frames()) {
        let c = 'none'; try { c = await ${evaluate("f", checkField, name, origin, false, this.allowLocal)}; } catch {}
        if (c === 'none') continue;
        r = c; if (c !== 'ok') break;
        const box = f.locator(${JSON.stringify(`[data-iamceo="${name}"]`)}).first();
        try { await box.fill(${JSON.stringify(id)}, { timeout: 4000 }); r = 'sent'; } catch { r = 'failed'; break; }
        ${press ? `const go = f.locator(${JSON.stringify(`[data-iamceo="go-${mark}"]`)}).first();
        try { if (await go.count() > 0) await go.click({ moveBeforeClick: false, delay: 0, waitAfter: false, timeout: 3000 }); else await box.press('Enter'); } catch {}` : ""}
        break;
      }
      ${say("{ r }")}`)).r;
  }
  async put(input: PutInput, secret: Uint8Array): Promise<PutResult> {
    const { id } = await this.run<{ id: string }>(say(input.field === "focus" ? "{ id: globalThis.iamAt }" : "{ id: globalThis.iamTab.targetId }"));
    if (this.over) throw new BrowserGone("끝난 세션");
    let child: Bun.Subprocess<"pipe", "pipe", "ignore">;
    child = Bun.spawn([this.bin, "repl", "--agent", "other", "--title", "사이트 로그인", "--secret", "v=-", putCode(id, input, this.allowLocal)], { cwd: homedir(), env: this.env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    this.track(child.pid, true);
    const timer = setTimeout(() => child.kill("SIGKILL"), 25_000);
    try {
      child.stdin.write(secret);
      await child.stdin.end();
      const value = readMark(await new Response(child.stdout).text()) as { r?: PutResult } | undefined;
      await child.exited;
      // 답 없이 끝났으면 넣었는지 모른다. 다시 넣지 않고 화면을 보러 간다.
      return value?.r ?? "sent";
    } finally { clearTimeout(timer); this.track(child.pid, false); }
  }
  async clear(): Promise<void> { await this.run(`for (const f of globalThis.iamTab.frames()) try { await ${evaluate("f", clearSecrets)}; } catch {}\n${say("1")}`); }

  // ---- 화면 보며 로그인 ----
  /** 지금 보일 탭: 사이트가 연 새 창이 살아 있으면 그 창. */
  private static readonly NOW = `globalThis.iamPops = (globalThis.iamPops ?? []).filter(p => { try { return !p.isClosed(); } catch { return false; } });
      const now = globalThis.iamPops.at(-1) ?? globalThis.iamTab;`;
  async size(width: number, height: number): Promise<void> { await this.run(`globalThis.iamSize = ${JSON.stringify({ width, height })}; await globalThis.iamTab.setViewportSize(globalThis.iamSize);\n${say("1")}`); }
  private static focus(page: string, mark?: string): string {
    return `await (async () => { let top = null; try { top = await ${evaluate(`${page}.mainFrame()`, focusOf, mark)}; } catch {}
      if (top?.kind !== 'frame') return top;
      for (const f of ${page}.frames().slice(1)) { try { const g = await ${evaluate("f", focusOf, mark)}; if (g?.kind === 'field') return g; } catch {} }
      return null; })()`;
  }
  async shot(): Promise<ViewShot> {
    const got = await this.run<{ image: string; frames: (FrameLook | null)[]; focus: { kind: string; origin: string; password: boolean } | null; popup: boolean; dialog: string | null }>(`
      ${AsideTab.NOW}
      const popup = now !== globalThis.iamTab;
      if (popup && now.iamSized !== true && globalThis.iamSize) { try { await now.setViewportSize(globalThis.iamSize); now.iamSized = true; } catch {} }
      let dialog = null;
      try { await ${evaluate("now", holdDialogs)}; dialog = await ${evaluate("now", takeDialog, null)}; } catch {}
      const image = Buffer.from(await now.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
      ${say(`{ image, popup, dialog, frames: ${AsideTab.looks("now")}, focus: ${AsideTab.focus("now")} }`)}`);
    const look = mergeLooks(got.frames);
    return { image: got.image, origin: look?.top.origin ?? "", path: look?.top.path ?? "", focus: got.focus?.kind === "field" ? { origin: got.focus.origin, password: got.focus.password } : null, look, popup: got.popup, dialog: got.dialog };
  }
  async markFocus(mark: string): Promise<{ origin: string; password: boolean } | null> {
    // 넣는 호출이 붙을 탭의 번호를 적어 둔다. 새 창을 보이는 중이면 그 창이다.
    const got = await this.run<{ focus: { kind: string; origin: string; password: boolean } | null }>(`${AsideTab.NOW}\nglobalThis.iamAt = now.targetId;\n${say(`{ focus: ${AsideTab.focus("now", mark)} }`)}`);
    return got.focus?.kind === "field" ? { origin: got.focus.origin, password: got.focus.password } : null;
  }
  async input(input: SiteLoginInput): Promise<void> {
    const at = (x: number, y: number) => `const size = await now.evaluate("({ w: innerWidth, h: innerHeight })"); const x = size.w * ${Number(x)}, y = size.h * ${Number(y)};`;
    const hold = `try { await ${evaluate("now", holdDialogs)}; } catch {}`;
    const act = input.kind === "tap" ? `${at(input.x, input.y)} ${hold} globalThis.iamTap = { x, y }; await now.mouse.click(x, y);`
      : input.kind === "scroll" ? `${at(input.x, input.y)} await now.mouse.move(x, y); await now.mouse.wheel(0, size.h * ${Number(input.dy)});`
        : input.kind === "key" ? `await now.keyboard.press(${JSON.stringify({ enter: "Enter", backspace: "Backspace", tab: "Tab" }[input.key])});`
          // 처음에는 '취소'로 답해 두었다. 확인을 고르면 답을 정해 두고 같은 자리를 다시 누른다.
          : `try { await ${evaluate("now", takeDialog, input.ok)}; } catch {} ${input.ok ? "if (globalThis.iamTap) await now.mouse.click(globalThis.iamTap.x, globalThis.iamTap.y);" : ""}`;
    await this.run(`${AsideTab.NOW}\n${act}\n${say("1")}`);
  }
  async show(): Promise<void> { await this.run(`await focusTab(globalThis.iamTab);\n${say("1")}`); }

  // ---- 끝 ----
  private end(): void {
    if (this.over) return;
    this.over = true;
    for (const wait of [...this.waits.values()]) wait.fail(new BrowserGone("세션이 끝남"));
  }
  private kill(): void { try { this.child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } }
  async close(): Promise<void> {
    if (!this.over) {
      // 세션이 끝나면 그 세션이 연 탭도 닫힌다. 그래도 먼저 닫는다: 로그인한 화면을 남기지 않는다.
      await this.run(`for (const p of globalThis.iamPops ?? []) try { await closeTab(p); } catch {}\nif (globalThis.iamTab) try { await closeTab(globalThis.iamTab); } catch {}\nglobalThis.iamTab = null;\n${say("1")}`, 5_000).catch(() => undefined);
      this.end();
    }
    try { await this.child.stdin.end(); } catch { /* 이미 끝남 */ }
    const timer = setTimeout(() => this.kill(), 3_000);
    await this.child.exited;
    clearTimeout(timer);
  }
}

/** 브라우저가 없는 서버(시험, 끈 서버). */
export const NO_BROWSER: SiteBrowser = { available: () => false, session: () => Promise.reject(new BrowserGone("Aside 가 없음")), busy: () => Promise.resolve(null) };

export interface AsideOptions { bin?: string | null; env?: Record<string, string | undefined>; table?: ProcessTable; allowLocal?: boolean }

export class AsideBrowser implements SiteBrowser {
  private readonly bin: string | null;
  private readonly env: Record<string, string>;
  private readonly table: ProcessTable;
  /** 이 서버가 띄운 것. 스스로를 '다른 작업'으로 보지 않는다. */
  private readonly own = new Set<number>();
  constructor(private readonly options: AsideOptions = {}) {
    this.bin = options.bin === undefined ? findAside() : options.bin;
    this.env = programEnv(options.env);
    this.table = options.table ?? systemProcesses;
  }
  available(): boolean { return !!this.bin; }
  private readonly track = (pid: number, on: boolean): void => { if (on) this.own.add(pid); else this.own.delete(pid); };
  async session(): Promise<SiteTab> {
    if (!this.bin) throw new BrowserGone("Aside 가 없음");
    const tab = new AsideTab(this.bin, this.env, !!this.options.allowLocal, this.track);
    try { return await tab.start(); } catch (error) { await tab.close(); throw error; }
  }

  async busy(): Promise<{ folder: string } | null> {
    const [list, background] = await Promise.all([this.table.list(), this.running()]);
    const found = list?.find(proc => !this.own.has(proc.pid) && !this.own.has(proc.ppid) && isAsideWork(proc.command));
    if (found) return { folder: (await this.table.folders([found.pid]))?.get(found.pid) ?? "" };
    return background ? { folder: "" } : null;
  }
  /** 명령은 끝났지만 뒤에서 도는 작업이 있는가. 상태만 읽는다(제목은 대표의 일이라 읽지 않는다). 알 수 없으면 없다고 본다. */
  private async running(): Promise<boolean> {
    if (!this.bin) return false;
    try {
      const child = Bun.spawn([this.bin, "session", "list", "--json", "-n", "30"], { cwd: homedir(), env: this.env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      this.track(child.pid, true);
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      try {
        const text = await new Response(child.stdout).text();
        await child.exited;
        return [...text.matchAll(/"status":\s*"([a-z_]+)"/g)].some(m => m[1] === "running" || m[1] === "working" || m[1] === "streaming");
      } finally { clearTimeout(timer); this.track(child.pid, false); }
    } catch { return false; }
  }
}

/** 떠 있기만 하거나 브라우저를 쓰지 않는 명령과 그 뒤에 올 수 있는 말. 할 일의 첫 낱말이 우연히 같으면(`aside update 된 자료 찾기`) 일로 본다. */
const NO_MORE = /^$/, READS = /^[a-z-]*$/;
const QUIET: Readonly<Record<string, RegExp>> = { mcp: NO_MORE, login: NO_MORE, logout: NO_MORE, usage: NO_MORE, update: NO_MORE,
  session: /^(?:list|inspect|stop|archive|delete)?$/, secret: /^(?:set|list|clear)?$/, host: /^(?:list|profiles|use|status)?$/, account: /^(?:list|status|use)?$/,
  guide: READS, skills: READS, memory: READS, history: READS, settings: READS, help: NO_MORE };
/** `aside repl …`, `aside exec …`, `aside "할 일"`. 떠 있기만 하는 `aside mcp` 와 읽기만 하는 명령은 아니다. */
export function isAsideWork(command: string): boolean {
  // 진짜 실행 파일은 이름에 빈칸이 있는 폴더(…/Aside CLI.app/Contents/MacOS/aside)에 있다.
  command = command.trim().replace(/^\/.*?\/Aside CLI\.app\/Contents\/MacOS\/aside(?=\s|$)/, "aside");
  const m = /^(?:\S*\/)?(?:(?:node|bun|sh|bash|zsh)\s+)?(?:\S*\/)?aside(?:\s+(.*))?$/s.exec(command);
  if (!m) return false;
  const [word = "", next = ""] = (m[1] ?? "").trim().split(/\s+/);
  if (!word || /^(?:--help|-h|--version|-V|--update)$/.test(word)) return false;
  const quiet = Object.hasOwn(QUIET, word) ? QUIET[word] : undefined;
  return !quiet || !(next.startsWith("-") || quiet.test(next));
}
