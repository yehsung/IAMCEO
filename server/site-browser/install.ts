// 0.4.0: IAMCEO 브라우저의 본체(Chrome for Testing)를 받고 새 판으로 바꾼다. 대표가 쓰는 Chrome·Edge·Whale 의 실행 파일은 쓰지도 고치지도 않는다.
//
// 지키는 것
// - 처음 필요할 때 받는다. 서버를 켰다고 받지 않는다(받다가 서버가 다시 켜졌고 기다리는 이가 있을 때만 이어 받는다).
// - https 의 두 호스트만 부르고 리다이렉트는 따르지 않는다. 받을 주소는 답에 적힌 것이 아니라 버전으로 만든다.
// - 길이와 해시가 맞고, 풀어서 정말 켜지는 것을 본 뒤에만 제자리로 이름을 바꾼다. 판마다 폴더가 따로라 켜져 있는 것을 갈아 끼우지 않는다.
// - 앱에는 서명이 없는 것과 같다(ad-hoc). 구글의 것임을 보장하는 것은 https 뿐이고, 해시는 끊김과 깨짐을 잡을 뿐이다.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open, rename, stat, statfs } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import type { BrowserProblem, BrowserReady } from "../site-login/port.ts";

export type Platform = "mac-arm64" | "mac-x64";
export const VERSIONS_URL = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
export const zipUrlOf = (version: string, platform: Platform): string => `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`;
export const APP = "Google Chrome for Testing.app";
export const BUNDLE_ID = "com.google.chrome.for.testing";
/** 직접 준 실행 파일로 받을 수 있는 앱. 대표의 Chrome 을 가리키면, 창 없이 떠 있는 우리 것 때문에 Chrome 을 눌러도 열리지 않는다. */
const EXPLICIT_IDS: readonly string[] = [BUNDLE_ID, "org.chromium.Chromium"];
const HOUR = 3_600_000, DAY = 24 * HOUR;
export const INSTALL_LIMITS = { freeBytes: 3 * 1024 ** 3, zipBytes: 1024 ** 3, stallMs: 30_000, retryMs: [5_000, 30_000, 120_000], againMs: 60_000, dailyMs: DAY, staleMs: 14 * DAY, pieceMs: 3 * DAY } as const;

/** <home>/browser/state.json. 비밀 값과 주소는 없다. */
export interface InstallState { version?: string; checkedAt?: number; /** 새 판이 있는 것을 안 때. */ newerSince?: number; /** 이 Mac 에서 켜지지 않은 판. */ bad: string[]; /** 다 받으면 깨울 팀장. */ waiting: string[]; /** 깨울 팀장마다 브라우저를 부른 실행. */ turns?: Record<string, string[]> }
export interface InstallOptions {
  /** <home>/browser. */
  dir: string;
  /** IAMCEO_BROWSER_PATH. 있으면 받지도 새 판을 묻지도 않는다. */
  explicit?: string | null;
  /** 켜 본다. crashed 는 신호로 죽음(다시 받지 않는다). */
  tryRun(bin: string, version: string): Promise<"ok" | "crashed" | "failed">;
  /** 받는 일이 끝났다. 됐으면 null. */
  settled?(problem: BrowserProblem | null): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  versionsUrl?: string;
  zipUrl?: (version: string, platform: Platform) => string;
  unpack?: (zip: string, to: string) => Promise<boolean>;
  plist?: (app: string, key: string) => string | null;
  platform?: () => Platform;
  macos?: () => string;
  freeBytes?: (dir: string) => Promise<number>;
  /** 폴더를 처음 만들었다(Time Machine 에서 빼기). */
  created?: (dir: string) => void;
  now?: () => number;
  limits?: Partial<{ stallMs: number; retryMs: readonly number[]; againMs: number }>;
}

const VERSION = /^\d{1,4}\.\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export function higher(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

// CRC-32C(Castagnoli). Bun.hash.crc32 는 다른 다항식이다. 200MB 를 1초 안에 보려고 여덟 바이트씩 센다.
const CRC = (() => {
  const tables = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1; tables[0]![n] = c >>> 0; }
  for (let n = 0; n < 256; n++) for (let t = 1; t < 8; t++) { const c = tables[t - 1]![n]!; tables[t]![n] = tables[0]![c & 0xff]! ^ (c >>> 8); }
  return tables as [Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array, Uint32Array];
})();
export function crc32c(bytes: Uint8Array, before = 0): number {
  const [t0, t1, t2, t3, t4, t5, t6, t7] = CRC;
  let c = ~before, i = 0;
  for (const end = bytes.length - 7; i < end; i += 8) {
    c ^= bytes[i]! | bytes[i + 1]! << 8 | bytes[i + 2]! << 16 | bytes[i + 3]! << 24;
    c = t7[c & 0xff]! ^ t6[c >>> 8 & 0xff]! ^ t5[c >>> 16 & 0xff]! ^ t4[c >>> 24]! ^ t3[bytes[i + 4]!]! ^ t2[bytes[i + 5]!]! ^ t1[bytes[i + 6]!]! ^ t0[bytes[i + 7]!]!;
  }
  for (; i < bytes.length; i++) c = t0[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}
/** GCS 가 적는 꼴(큰 끝 네 바이트의 base64). */
export const crcText = (value: number): string => Buffer.from([value >>> 24, value >>> 16 & 0xff, value >>> 8 & 0xff, value & 0xff]).toString("base64");

class Failed extends Error { constructor(readonly why: BrowserProblem, what: string) { super(what); } }
/** 처음부터 다시 받아야 한다. */
class Changed extends Error {}
const full = (error: unknown): boolean => (error as { code?: string })?.code === "ENOSPC";
const run = (cmd: string[]): string | null => {
  try { const done = Bun.spawnSync(cmd, { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "en_US.UTF-8" }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000 }); return done.exitCode === 0 ? done.stdout.toString().trim() : null; } catch { return null; }
};
const readPlist = (app: string, key: string): string | null => run(["/usr/bin/plutil", "-extract", key, "raw", "-o", "-", join(app, "Contents/Info.plist")]);

/** 받는 파일의 길이와 해시. 받는 곳은 x-goog-hash 를 두 줄(crc32c, md5)로 주는데 Bun 의 fetch 는 한 줄만 남긴다. 그래서 하나만 있어도 되고, 같은 파일인지는 판 번호(generation)로 본다. */
interface Piece { total: number; hash: { crc32c?: string; md5?: string }; generation: string }

export class BrowserInstall {
  private readonly now: () => number;
  private readonly limits: { stallMs: number; retryMs: readonly number[]; againMs: number };
  private state: InstallState;
  private job: Promise<void> | null = null;
  /** 지금 받는 일을 기다려야 켤 수 있는가. 뒤에서 새 판을 받는 동안은 있는 것으로 켠다. */
  private blocking = false;
  private percent: number | undefined;
  private failed: { why: BrowserProblem; at: number } | null = null;
  private triedAt = 0;
  private readonly stopper = new AbortController();
  private explicitOk: boolean | null = null;

  constructor(private readonly options: InstallOptions) {
    this.now = options.now ?? Date.now;
    this.limits = { stallMs: INSTALL_LIMITS.stallMs, retryMs: INSTALL_LIMITS.retryMs, againMs: INSTALL_LIMITS.againMs, ...options.limits };
    this.state = this.load();
  }

  // ---- 적어 둔 것 ----
  private load(): InstallState {
    let got: Partial<InstallState> = {};
    try { got = JSON.parse(readFileSync(join(this.options.dir, "state.json"), "utf8")) as Partial<InstallState>; } catch { /* 처음 */ }
    const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [], time = (value: unknown) => typeof value === "number" ? value : undefined;
    return { version: typeof got.version === "string" && VERSION.test(got.version) ? got.version : undefined, checkedAt: time(got.checkedAt), newerSince: time(got.newerSince), bad: strings(got.bad), waiting: strings(got.waiting),
      turns: Object.fromEntries(Object.entries(got.turns ?? {}).map(([id, runs]) => [id, strings(runs)])) };
  }
  private save(patch: Partial<InstallState>): void {
    this.state = { ...this.state, ...patch };
    this.folder();
    const path = join(this.options.dir, "state.json"), temp = `${path}.tmp`;
    try { writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 }); renameSync(temp, path); } catch (error) { console.warn("[browser] 상태를 적지 못했습니다:", (error as NodeJS.ErrnoException).code ?? "오류"); }
  }
  /** 브라우저의 폴더를 만든다(0700). */
  folder(): string {
    const { dir } = this.options;
    if (!existsSync(dir)) { mkdirSync(dir, { recursive: true, mode: 0o700 }); this.options.created?.(dir); }
    return dir;
  }
  /** 다 받으면 깨울 이로 적어 둔다. 서버가 다시 켜져도 남는다. */
  wait(memberId: string, turn: string | null = null): void {
    const { waiting, turns = {} } = this.state, had = turns[memberId] ?? [], more = !!turn && !had.includes(turn), known = waiting.includes(memberId);
    if (known && !more) return;
    this.save({ waiting: known ? waiting : [...waiting, memberId].slice(-50), ...(more ? { turns: { ...turns, [memberId]: [...had, turn].slice(-20) } } : {}) });
  }
  /** 기다리던 이와 그가 브라우저를 부른 실행을 꺼낸다(비운다). */
  takeWaiting(): { memberId: string; turns: string[] }[] {
    const { waiting, turns = {} } = this.state;
    if (waiting.length) this.save({ waiting: [], turns: {} });
    return waiting.map(memberId => ({ memberId, turns: turns[memberId] ?? [] }));
  }
  get waiting(): readonly string[] { return this.state.waiting; }

  // ---- 지금 쓸 것 ----
  /** 켤 실행 파일. 아직 없으면 null. root 는 이 실행 파일과 도우미들이 든 폴더(치울 때 본다). */
  current(): { bin: string; version: string; root: string } | null {
    if (this.options.explicit) {
      if (!this.explicit()) return null;
      const bin = this.options.explicit, root = bin.slice(0, bin.indexOf(".app/") + 4);
      return { bin, root, version: (this.options.plist ?? readPlist)(root, "CFBundleShortVersionString") ?? "0" };
    }
    const { version } = this.state;
    if (!version) return null;
    const root = join(this.options.dir, "app", version, APP), bin = join(root, "Contents/MacOS", APP.slice(0, -4));
    return existsSync(bin) ? { bin, version, root } : null;
  }
  private explicit(): boolean {
    if (this.explicitOk !== null) return this.explicitOk;
    const path = this.options.explicit!, at = path.indexOf(".app/"), id = at > 0 && path.startsWith("/") && existsSync(path) ? (this.options.plist ?? readPlist)(path.slice(0, at + 4), "CFBundleIdentifier") : null;
    this.explicitOk = !!id && EXPLICIT_IDS.includes(id);
    if (!this.explicitOk) console.warn("[browser] IAMCEO_BROWSER_PATH 를 쓸 수 없습니다. Chrome for Testing 이나 Chromium 앱의 실행 파일(….app/Contents/MacOS/…)을 온전한 경로로 적어야 합니다");
    return this.explicitOk;
  }

  /** 켤 수 있는가. 받을 것이 있으면 받기 시작하고 지금 모습을 준다. running 은 브라우저가 켜져 있는가(켜져 있으면 바꾸려고 기다리지 않는다). */
  prepare(running = false): BrowserReady {
    if (this.options.explicit) return this.explicit() ? { ready: true } : { ready: false, problem: "browser_failed" };
    const have = !!this.current(), now = this.now(), { checkedAt = 0, newerSince } = this.state;
    if (have && running) return { ready: true };
    const stale = have && (now - checkedAt > INSTALL_LIMITS.staleMs || newerSince !== undefined && now - newerSince > INSTALL_LIMITS.staleMs);
    if (this.job) {
      if (!have || stale) this.blocking = true;
      return this.blocking ? { ready: false, ...(this.percent === undefined ? {} : { percent: this.percent }), ...(have ? { updating: true as const } : {}) } : { ready: true };
    }
    // 오래됐는데 바꾸지 못했으면 기록만 남기고 있는 것으로 켠다. 한 시간에 한 번만 다시 해 본다.
    if (have && !(stale && now - this.triedAt > HOUR)) return { ready: true };
    if (!have && this.failed && now - this.failed.at < this.limits.againMs) return { ready: false, problem: this.failed.why };
    this.begin(true);
    return { ready: false, ...(have ? { updating: true as const } : {}) };
  }
  /** 받는 일이 끝나거나 ms 가 지날 때까지 기다린 뒤의 모습. */
  async settle(ms: number, running = false): Promise<BrowserReady> {
    const until = Date.now() + ms;
    for (;;) {
      const now = this.prepare(running), left = until - Date.now();
      if (now.ready || now.problem || !this.job || left <= 0) return now;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.job, new Promise<void>(done => { timer = setTimeout(done, left); })]);
      clearTimeout(timer);
    }
  }
  /** 브라우저가 켜졌다: 그 판이 아닌 것을 지우고, 하루가 지났으면 뒤에서 새 판을 본다. */
  launched(version: string): void {
    if (this.options.explicit) return;
    const apps = join(this.options.dir, "app");
    try { for (const name of readdirSync(apps)) if (name !== version && name !== this.state.version) rmSync(join(apps, name), { recursive: true, force: true }); } catch { /* 다음에 */ }
    const now = this.now();
    if (!this.job && now - (this.state.checkedAt ?? 0) > INSTALL_LIMITS.dailyMs && now - this.triedAt > HOUR) this.begin(false);
  }
  /** 서버가 떴다: 반쯤 받은 것을 치우고, 받다 만 것을 기다리는 이가 있으면 이어 받는다. */
  boot(): void {
    if (this.options.explicit || !existsSync(this.options.dir)) return;
    this.clean();
    if (this.state.waiting.length) this.prepare();
  }
  stop(): void { this.stopper.abort(); }
  /** 받는 일이 끝날 때까지(시험과 종료). */
  async idle(): Promise<void> { await this.job; }

  // ---- 받기 ----
  private begin(blocking: boolean): void {
    this.blocking = blocking; this.percent = undefined; this.triedAt = this.now();
    this.job = this.work().then(() => { this.failed = null; }, (error: unknown) => {
      if (this.stopper.signal.aborted) return;
      const why: BrowserProblem = error instanceof Failed ? error.why : full(error) ? "no_space" : "browser_failed";
      this.failed = { why, at: this.now() };
      console.warn(`[browser] 준비하지 못했습니다(${why}): ${error instanceof Failed ? error.message : (error as { code?: string })?.code ?? "오류"}`);
    }).then(() => {
      this.job = null; this.blocking = false; this.percent = undefined;
      if (!this.stopper.signal.aborted) this.options.settled?.(this.current() ? null : this.failed?.why ?? null);
    }).catch(error => { console.warn("[browser] 알리지 못했습니다:", (error as Error).message); });
  }
  private async work(): Promise<void> {
    this.folder();
    const version = await this.latest(), have = this.current(), platform = (this.options.platform ?? hostPlatform)();
    if (have && !higher(version, have.version)) { this.save({ checkedAt: this.now(), newerSince: undefined }); return; }
    if (this.state.bad.includes(version)) {
      this.save({ checkedAt: this.now(), newerSince: undefined });
      if (have) return;
      throw new Failed("browser_failed", `이 Mac 에서 켜지지 않은 판(${version})`);
    }
    this.save({ checkedAt: this.now(), ...(have ? { newerSince: this.state.newerSince ?? this.now() } : {}) });
    if (await (this.options.freeBytes ?? freeBytes)(this.options.dir) < INSTALL_LIMITS.freeBytes) throw new Failed("no_space", "빈 공간이 3GB 아래");
    console.log(`[browser] Chrome for Testing ${version} 을 받습니다`);
    this.clean(version);
    const dir = join(this.options.dir, "fetch");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const zip = await this.download(version, platform, dir), into = join(dir, `unpack-${crypto.randomUUID().slice(0, 8)}`);
    this.percent = 99;
    try {
      mkdirSync(into, { mode: 0o700 });
      if (!await (this.options.unpack ?? unpackZip)(zip, into)) throw new Failed(await (this.options.freeBytes ?? freeBytes)(this.options.dir) < 1024 ** 3 ? "no_space" : "browser_failed", "풀지 못함");
      const folder = join(into, `chrome-${platform}`), app = join(folder, APP), bin = join(app, "Contents/MacOS", APP.slice(0, -4)), plist = this.options.plist ?? readPlist;
      const least = plist(app, "LSMinimumSystemVersion"), bad = (what: string): Failed => { this.save({ bad: [...this.state.bad, version].slice(-20), newerSince: undefined }); return new Failed("browser_failed", what); };
      if (!existsSync(bin) || plist(app, "CFBundleIdentifier") !== BUNDLE_ID || plist(app, "CFBundleShortVersionString") !== version) throw bad("앱이 받은 판과 다름");
      if (least && higher(least, (this.options.macos ?? macosVersion)())) throw bad(`macOS ${least} 부터 되는 판`);
      const tried = await this.options.tryRun(bin, version);
      if (this.stopper.signal.aborted) throw new Error("멈춤");
      if (tried !== "ok") throw tried === "crashed" ? bad("켜자 죽음") : new Failed("browser_failed", "켜지지 않음");
      mkdirSync(join(this.options.dir, "app"), { recursive: true, mode: 0o700 });
      const place = join(this.options.dir, "app", version);
      rmSync(place, { recursive: true, force: true });
      await rename(folder, place);
      this.save({ version, newerSince: undefined });
      rmSync(zip, { force: true }); rmSync(`${zip}.json`, { force: true });
      console.log(`[browser] Chrome for Testing ${version} 을 넣었습니다`);
    } finally { rmSync(into, { recursive: true, force: true }); }
  }
  /** 지금 받는 판의 조각만 남긴다. 판을 모르면(서버가 뜸) 3일이 안 된 조각은 둔다. */
  private clean(version?: string): void {
    const dir = join(this.options.dir, "fetch");
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const path = join(dir, name), piece = /^([\d.]+)\.zip\.part(?:\.json)?$/.exec(name);
      try { if (piece && (version ? piece[1] === version : this.now() - statSync(path).mtimeMs < INSTALL_LIMITS.pieceMs)) continue; rmSync(path, { recursive: true, force: true }); } catch { /* 다음에 */ }
    }
  }

  private async get(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
    try { return await (this.options.fetch ?? fetch)(url, { redirect: "manual", headers: { "accept-encoding": "identity", ...headers }, signal }); } catch { throw new Failed("no_internet", "연결하지 못함"); }
  }
  private async latest(): Promise<string> {
    const signal = AbortSignal.any([this.stopper.signal, AbortSignal.timeout(this.limits.stallMs)]), res = await this.get(this.options.versionsUrl ?? VERSIONS_URL, {}, signal);
    // 두 곳 모두 리다이렉트를 쓰지 않는다. 와이파이 로그인 화면이나 회사망이 다른 곳으로 돌린 것이다.
    if (res.status !== 200) { void res.body?.cancel().catch(() => undefined); throw new Failed("no_internet", `새 판을 묻는 곳의 답이 ${res.status}`); }
    let version: unknown;
    try { version = (await res.json() as { channels?: { Stable?: { version?: unknown } } })?.channels?.Stable?.version; } catch { /* 아래에서 거른다 */ }
    if (typeof version !== "string" || !VERSION.test(version)) throw new Failed("no_internet", "새 판을 묻는 곳의 답을 읽지 못함");
    return version;
  }
  private async download(version: string, platform: Platform, dir: string): Promise<string> {
    const part = join(dir, `${version}.zip.part`), url = (this.options.zipUrl ?? zipUrlOf)(version, platform);
    for (let tries = 0, restarts = 0; ;) {
      try {
        const piece = await this.pull(url, part);
        await this.verify(part, piece);
        return part;
      } catch (error) {
        if (this.stopper.signal.aborted || full(error)) throw error;
        if (error instanceof Changed) { rmSync(part, { force: true }); rmSync(`${part}.json`, { force: true }); if (++restarts <= 2) continue; }
        const wait = this.limits.retryMs[tries++];
        if (wait === undefined) throw error instanceof Failed ? error : new Failed("no_internet", error instanceof Changed ? "받은 파일이 깨짐" : "받다가 끊김");
        await new Promise<void>(done => { const timer = setTimeout(done, wait); this.stopper.signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true }); });
        if (this.stopper.signal.aborted) throw error;
      }
    }
  }
  /** 이어서 끝까지 받는다. */
  private async pull(url: string, part: string): Promise<Piece> {
    let piece: Piece | null = null, have = 0;
    try { piece = JSON.parse(readFileSync(`${part}.json`, "utf8")) as Piece; have = (await stat(part)).size; } catch { piece = null; have = 0; }
    if (piece && have > piece.total) throw new Changed();
    if (piece && have === piece.total) return piece;
    const stall = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), this.limits.stallMs); };
    const stopped = new Promise<never>((_, reject) => { const no = () => reject(new Failed("no_internet", "받다가 멈춤")); stall.signal.addEventListener("abort", no, { once: true }); this.stopper.signal.addEventListener("abort", no, { once: true }); });
    stopped.catch(() => undefined);
    alive();
    let res: Response | null = null;
    try {
      res = await this.get(url, have ? { range: `bytes=${have}-` } : {}, AbortSignal.any([stall.signal, this.stopper.signal]));
      if (res.status !== 200 && res.status !== 206) throw res.status === 416 ? new Changed() : new Failed("no_internet", `받는 곳의 답이 ${res.status}`);
      const said = res.headers.get("x-goog-hash") ?? "", crc = /crc32c=([A-Za-z0-9+/]+=*)/.exec(said)?.[1], md5 = /md5=([A-Za-z0-9+/]+=*)/.exec(said)?.[1];
      const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? ""), total = Number(res.status === 206 ? range?.[2] : res.headers.get("content-length"));
      if (!crc && !md5 || !Number.isSafeInteger(total) || total <= 0 || total > INSTALL_LIMITS.zipBytes) throw new Failed("no_internet", "받는 곳의 답에 길이나 해시가 없음");
      const fresh: Piece = { total, hash: { ...(crc ? { crc32c: crc } : {}), ...(md5 ? { md5 } : {}) }, generation: res.headers.get("x-goog-generation") ?? "" };
      if (res.status === 206) {
        // 받는 곳은 If-Range 를 무시한다: 다른 파일이어도 206 이 온다. 전체 길이와 판 번호가 처음과 같고 해시가 어긋나지 않을 때만 잇는다.
        if (!piece || Number(range?.[1]) !== have || piece.total !== total || piece.generation !== fresh.generation || crc && piece.hash.crc32c && piece.hash.crc32c !== crc || md5 && piece.hash.md5 && piece.hash.md5 !== md5) throw new Changed();
        piece = { ...piece, hash: { ...fresh.hash, ...piece.hash } };
      } else { have = 0; piece = fresh; writeFileSync(`${part}.json`, JSON.stringify(fresh), { mode: 0o600 }); }
      const file = await open(part, have ? "a" : "w", 0o600), reader = res.body!.getReader();
      try {
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), stopped]);
          if (done) break;
          alive();
          if ((have += value.length) > total) throw new Changed();
          await file.writeFile(value);
          this.percent = Math.min(98, Math.floor(have / total * 98));
        }
      } finally { await file.close(); void reader.cancel().catch(() => undefined); }
      if (have !== total) throw new Failed("no_internet", "받다가 끊김");
      return piece!;
    } finally { clearTimeout(timer); }
  }
  private async verify(part: string, { total, hash }: Piece): Promise<void> {
    const md5 = createHash("md5"), file = await open(part, "r");
    let crc = 0, size = 0;
    try {
      const buffer = new Uint8Array(4 * 1024 * 1024);
      for (;;) {
        const { bytesRead } = await file.read(buffer, 0, buffer.length);
        if (!bytesRead) break;
        const bytes = buffer.subarray(0, bytesRead);
        size += bytesRead; crc = crc32c(bytes, crc); md5.update(bytes);
      }
    } finally { await file.close(); }
    if (size !== total || hash.crc32c && crcText(crc) !== hash.crc32c || !hash.crc32c && !hash.md5 || hash.md5 && md5.digest("base64") !== hash.md5) throw new Changed();
  }
}

/** process.arch 는 Rosetta 로 도는 서버에서 틀린다. */
export const hostPlatform = (): Platform => run(["/usr/sbin/sysctl", "-n", "hw.optional.arm64"]) === "1" ? "mac-arm64" : "mac-x64";
const macosVersion = (): string => run(["/usr/bin/sw_vers", "-productVersion"]) ?? `${Number(release().split(".")[0]) - 9}`;
const freeBytes = (dir: string): Promise<number> => statfs(dir).then(s => s.bavail * s.bsize);
async function unpackZip(zip: string, to: string): Promise<boolean> {
  const child = Bun.spawn(["/usr/bin/ditto", "-xk", zip, to], { env: { PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }), timer = setTimeout(() => child.kill("SIGKILL"), 5 * 60_000);
  try { return await child.exited === 0; } finally { clearTimeout(timer); }
}
