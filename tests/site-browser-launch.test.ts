// IAMCEO 브라우저를 띄우는 모양(server/site-browser/launch.ts), 관(pipe.ts), 남은 것 치우기(sweep.ts).
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Proc, ProcessTable } from "../server/process-tree.ts";
import { isTrace, launchArgs, launchCommand, launchEnv, mergePreferences, preferences, scrubProfile, userAgent, writePreferences } from "../server/site-browser/launch.ts";
import { CdpError, CdpPipe, PIPE_LIMITS, type CdpEvent, type CdpHooks } from "../server/site-browser/pipe.ts";
import { ownBrowsers, sweepBrowsers } from "../server/site-browser/sweep.ts";
import { FakePipe, quietTable } from "./site-browser-fixture.ts";

const dirs: string[] = [];
const temp = (name = "") => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `iamceo-browser-${name}`))); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("관과 전용 프로필로만 띄우고, 포트·기록·보호 끄기는 싣지 않는다", () => {
  for (const mode of ["headless", "window"] as const) {
    const args = launchArgs({ profile: "/집/browser/profile", mode, version: "159.0.8154.112" }), all = args.join("\n");
    for (const need of ["--user-data-dir=/집/browser/profile", "--remote-debugging-pipe", "--use-mock-keychain", "--disable-sync", "--no-first-run", "--disable-extensions", "--disable-breakpad", /* 없으면 얼렸다 깨운 탭이 가장 낮은 우선순위로 남는다 */ "--disable-renderer-backgrounding"]) expect(args, need).toContain(need);
    expect(all).not.toMatch(/remote-debugging-port|enable-logging|--v=|no-sandbox|disable-web-security/);
    expect(args.includes("--headless=new")).toBe(mode === "headless");
    expect(args.includes("--force-device-scale-factor=2")).toBe(mode === "headless");
    expect(all).toContain("WebRtcHideLocalIpsWithMdns"); expect(all).toContain("MAP 127.* ~NOTFOUND"); expect(all).toContain("MAP *.ts.net ~NOTFOUND");
    expect(all).not.toContain("iamceo.test");
    // 같은 사이트를 보는 두 직원의 탭이 한 프로세스를 나눠 쓰지 않는다: 하나가 멈추면 둘 다 멈춘다.
    expect(all.includes("ProcessPerSiteUpToMainFrameThreshold")).toBe(mode === "headless");
    // 주소창·새로고침 단추를 그리는 화면은 창이 없을 때만 끈다. 사이트의 화면에 영향이 있는 값은 어느 쪽에도 없다.
    for (const drawn of ["WebUIReloadButton", "WebUIOmniboxPopup", "WebUIOmniboxAimPopup", "--disable-component-extensions-with-background-pages"]) expect(all.includes(drawn), drawn).toBe(mode === "headless");
    expect(args.filter(a => a.startsWith("--disable-features="))).toHaveLength(1); expect(all).not.toMatch(/process-per-site|renderer-process-limit|js-flags|single-process/);
  }
  expect(userAgent("159.0.8154.112")).toContain("Chrome/159.0.0.0"); expect(userAgent("159.0.8154.112")).not.toContain("Headless");
});

test("경로의 빈칸·따옴표·한글·셸 글자가 그대로 가고, 관은 fd 3·4 로 오가며, 표준 입출력에는 아무것도 없다", async () => {
  const dir = temp("한글 '빈칸\" $HOME `x` "), bin = join(dir, "가짜 실행"), odd = `--user-data-dir=${dir}/프로필 "$(echo 나쁨)" 'x'`;
  writeFileSync(bin, `#!${process.execPath}\nimport { readSync, writeSync } from "node:fs"; const b = Buffer.alloc(100), n = readSync(3, b); writeSync(1, "표준 출력"); writeSync(4, JSON.stringify([b.toString("utf8", 0, n), process.argv.slice(2), readSync(0, Buffer.alloc(1)), Object.keys(process.env).sort()]));`);
  chmodSync(bin, 0o755);
  const child = Bun.spawn(launchCommand(bin, [odd, "--b"]), { cwd: dir, env: launchEnv({ HOME: "/집", USER: "사람", IAMCEO_CODE: "접속 코드", ANTHROPIC_API_KEY: "열쇠" }), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write("명령"); await child.stdin.flush();
  const [heard, args, stdin, env] = JSON.parse(await new Response(child.stdout).text()) as [string, string[], number, string[]];
  expect(heard).toBe("명령"); expect(args).toEqual([odd, "--b"]); expect(stdin).toBe(0);
  expect(env.filter(key => !["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"].includes(key))).toEqual(["HOME", "LANG", "LOGNAME", "PATH", "TMPDIR", "USER"]);
});

test("설정: 비밀번호 저장과 자동 채우기를 끄고, chrome: 은 막지 않으며, 있던 값은 둔다", () => {
  const p = preferences();
  expect(p).toMatchObject({ credentials_enable_service: false, profile: { password_manager_enabled: false }, autofill: { profile_enabled: false, credit_card_enabled: false }, signin: { allowed: false }, history: { saving_disabled: true } });
  // 넣으면 막힌 주소의 오류 화면에서 브라우저 전체가 죽는다(진짜로 재 봄).
  expect(p.policy.url_blocklist.filter(x => x.startsWith("chrome"))).toEqual([]);
  // 창 없이 켤 때는 모든 스킴을 막으므로(앱을 여는 주소) 허용 목록에 chrome: 이 있어야 한다.
  expect(p.policy).toMatchObject({ url_blocklist: expect.arrayContaining(["*", "localhost", "[::1]", "file://*"]), url_allowlist: expect.arrayContaining(["https://*", "chrome:*"]) }); expect(p.plugins.always_open_pdf_externally).toBe(true);
  expect(mergePreferences({ profile: { name: "둠", password_manager_enabled: true }, 다른: [1] }, { profile: { password_manager_enabled: false } })).toEqual({ profile: { name: "둠", password_manager_enabled: false }, 다른: [1] });
  const profile = temp(), path = join(profile, "Default/Preferences");
  writePreferences(profile);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  writeFileSync(path, "깨진 {"); writePreferences(profile);
  expect(JSON.parse(readFileSync(path, "utf8")).credentials_enable_service).toBe(false);
});

test("켜기 앞과 끈 뒤에 화면의 흔적만 지우고 로그인은 둔다", () => {
  const profile = temp(), main = join(profile, "Default"), sessions = join(main, "Sessions");
  mkdirSync(sessions, { recursive: true }); writeFileSync(join(sessions, "Session_1"), "양식에 넣은 값");
  for (const name of ["History", "History-journal", "Web Data", "Login Data", "Login Data For Account", "Favicons", "Cookies", "Cookies-journal", "Preferences"]) writeFileSync(join(main, name), "x");
  for (const name of ["Local Storage", "IndexedDB", "Cache"]) mkdirSync(join(main, name));
  for (let i = 0; i < 2; i++) { scrubProfile(profile); expect(statSync(sessions).isFile()).toBe(true); expect(statSync(sessions).size).toBe(0); }
  for (const name of ["History", "History-journal", "Web Data", "Login Data", "Login Data For Account", "Favicons", "Cache"]) expect(existsSync(join(main, name)), name).toBe(false);
  for (const name of ["Cookies", "Cookies-journal", "Local Storage", "IndexedDB", "Preferences"]) { expect(existsSync(join(main, name)), name).toBe(true); expect(isTrace(name), name).toBe(false); }
  expect(statSync(profile).mode & 0o777).toBe(0o700);
});

// ---- 관 ----
function pipe(more: Partial<CdpHooks> = {}) {
  const wrote: Uint8Array[] = [], events: CdpEvent[] = [], network: string[] = [];
  let gone = 0;
  const io = new FakePipe(bytes => wrote.push(bytes)), cdp = new CdpPipe(io, { event: e => { events.push(e); }, network: (...x) => { network.push(x.join(" ")); }, gone: () => { gone++; }, ...more });
  return { io, cdp, events, network, gone: () => gone, said: (i: number) => JSON.parse(new TextDecoder().decode(wrote[i]!).slice(0, -1)) };
}
const raw = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\0`);

test("관: 조각나고 붙어 온 답을 맞추고, Network 사건은 풀지 않고 번호만 세며, 읽은 버퍼를 지운다", async () => {
  const t = pipe(), one = t.cdp.send("A.one"), two = t.cdp.send("B.two", { x: 1 }, "S1");
  expect(t.said(1)).toEqual({ id: 2, method: "B.two", params: { x: 1 }, sessionId: "S1" });
  const all = Buffer.concat([raw({ id: 2, result: { 이름: "한글 답" }, sessionId: "S1" }), raw({ method: "Network.requestWillBeSent", params: { requestId: "R.1", request: { postData: "userPw=비밀-7731" } }, sessionId: "S1" }), raw({ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "S1" }), raw({ id: 1, result: {} })]);
  const pieces: Uint8Array[] = [];
  for (let i = 0; i < all.length; i += 7) { const piece = new Uint8Array(all.subarray(i, i + 7)); pieces.push(piece); t.io.give(piece); }
  expect(await one).toEqual({}); expect(await two).toEqual({ 이름: "한글 답" });
  expect(t.events.map(e => e.method)).toEqual(["Page.loadEventFired"]);
  expect(t.network).toEqual(["requestWillBeSent R.1 S1"]);
  expect(pieces.every(p => p.every(b => b === 0))).toBe(true);
  expect(Buffer.from((t.cdp as unknown as { held: Uint8Array }).held).every(b => b === 0)).toBe(true);
});

test("관: 답의 머리글은 풀지 않고 오류 답의 번호만 알린다", async () => {
  const got: unknown[][] = [], t = pipe({ refused: (...x) => { got.push(x); }, openNetwork: () => true }), say = (requestId: string, statusCode: number, headers: object) => t.io.say({ method: "Network.responseReceivedExtraInfo", params: { requestId, blockedCookies: [], headers, statusCode, headersText: 'x: {"statusCode":599}' }, sessionId: "S1" });
  say("R.1", 502, {}); say("R.2", 200, { "set-cookie": 'sid=비밀-7731; a={"statusCode":500}' }); say("R.3", 404, { "x-한글": '"statusCode":503' });
  await Bun.sleep(10); expect(got).toEqual([["R.1", 502, "S1"], ["R.3", 404, "S1"]]); expect([t.events, t.network]).toEqual([[], []]);
});

test("관: 답 하나가 너무 크면 그 답만 버리고, 뒤에 온 것과 다른 탭은 그대로 돈다", async () => {
  const io = new FakePipe(() => {}), events: string[] = []; let gone = 0;
  const cdp = new CdpPipe(io, { event: e => { events.push(e.method); }, gone: () => { gone++; } }, undefined, 1_000), big = cdp.send("Accessibility.getFullAXTree", {}, "S1").catch(e => (e as CdpError).why), next = cdp.send("B.two", {}, "S2");
  const all = Buffer.concat([raw({ id: 1, result: { nodes: "가".repeat(3_000) }, sessionId: "S1" }), raw({ id: 2, result: { ok: 1 }, sessionId: "S2" }), raw({ method: "Page.loadEventFired", params: {}, sessionId: "S2" })]);
  for (let i = 0; i < all.length; i += 300) io.give(new Uint8Array(all.subarray(i, i + 300)));
  expect([await big, await next, gone]).toEqual(["big", { ok: 1 }, 0]);
  // 기다리는 이가 없는 큰 사건도 버리고 이어 간다.
  io.give(raw({ method: "Page.frameNavigated", params: { url: "x".repeat(5_000) }, sessionId: "S2" })); const last = cdp.send("C.three"); io.give(raw({ id: 3, result: { ok: 3 } }));
  expect([await last, events, gone]).toEqual([{ ok: 3 }, ["Page.loadEventFired"], 0]);
  cdp.end();
});

test("관: 비밀 값의 따옴표·역슬래시·한글이 그대로 가고, 거절한 답의 글은 오류에 싣지 않는다", async () => {
  const t = pipe(), value = `지"어\\낸{}'\u{1F600}`;
  const sent = t.cdp.sendSecret("S1", new TextEncoder().encode(value), { contextId: 7, code: 'function put(value) { return "\\n" }', rest: ["https://a.kr", null, 1.5] });
  expect(t.said(0)).toEqual({ id: 1, method: "Runtime.callFunctionOn", sessionId: "S1", params: { functionDeclaration: 'function put(value) { return "\\n" }', executionContextId: 7, returnByValue: true, arguments: [{ value }, { value: "https://a.kr" }, { value: null }, { value: 1.5 }] } });
  t.io.say({ id: 1, error: { message: `넣지 못함 ${value}` }, sessionId: "S1" });
  const error = await sent.then(() => null, e => e as CdpError);
  expect(error?.why).toBe("refused"); expect(`${error!.stack}${JSON.stringify(error)}`).not.toContain("넣지 못함");
});

test("관: 끊기면 기다리던 것을 모두 놓고 한 번만 알린다. 탭의 늦은 답은 그 탭만, 브라우저의 늦은 답은 전체를 닫는다", async () => {
  const cut = pipe(), waiting = cut.cdp.send("A.one").catch(e => (e as CdpError).why);
  cut.io.end();
  expect(await waiting).toBe("gone"); cut.cdp.end(); expect(cut.gone()).toBe(1);
  expect(await cut.cdp.send("A.two").catch(e => (e as CdpError).why)).toBe("gone");

  let now = 0; const timers: { at: number; work: () => void }[] = [], stuck: string[] = [], asked = new Set<string>();
  const io = new FakePipe(() => {}); let gone = 0;
  const cdp = new CdpPipe(io, { event: () => {}, gone: () => { gone++; }, stuck: s => { stuck.push(s); }, paused: s => asked.has(s) }, { now: () => now, after: (ms, work) => { const timer = { at: now + ms, work }; timers.push(timer); return () => { timers.splice(timers.indexOf(timer), 1); }; } });
  const pass = (ms: number) => { now += ms; for (const timer of timers.filter(x => x.at <= now)) { timers.splice(timers.indexOf(timer), 1); timer.work(); } };
  const why = (p: Promise<unknown>) => p.then(() => "옴", e => (e as CdpError).why);
  const soft = why(cdp.send("X", {}, "S1", { soft: true })), tab = why(cdp.send("X", {}, "S1"));
  pass(PIPE_LIMITS.tabMs);
  expect([await soft, await tab, stuck, gone]).toEqual(["late", "late", ["S1"], 0]);
  // 되묻는 창이 떠 있으면 기다린다.
  asked.add("S2"); const held = why(cdp.send("X", {}, "S2")); pass(PIPE_LIMITS.tabMs); pass(PIPE_LIMITS.tabMs); expect(stuck).toEqual(["S1"]);
  asked.clear(); pass(PIPE_LIMITS.tabMs); expect(await held).toBe("late");
  // 답할 이가 없으면 그 명령만 놓는다. 탭은 닫지 않는다.
  asked.add("S3"); const left = why(cdp.send("X", {}, "S3")); for (let i = 0; i <= PIPE_LIMITS.pausedMs / PIPE_LIMITS.tabMs; i++) pass(PIPE_LIMITS.tabMs); expect(await left).toBe("late"); expect(stuck).not.toContain("S3"); asked.clear();
  // Mac 이 잠들었다 깨면 한 번 더 기다린다.
  const slept = why(cdp.send("Y")); pass(3_600_000); expect(gone).toBe(0); pass(PIPE_LIMITS.browserMs); expect(await slept).toBe("late"); expect(gone).toBe(1);
});

// ---- 치우기 ----
test("우리 폴더의 실행 파일이 우리 프로필로 뜬 것만 끝낸다", async () => {
  const root = "/Users/사람/.iamceo/browser/app", profile = "/Users/사람/.iamceo/browser/profile", bin = `${root}/159.0.1.2/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, uid = process.getuid!();
  const commands: [number, string, number?][] = [
    [101, `${bin} --user-data-dir=${profile} --remote-debugging-pipe`], [102, `${root}/159.0.1.2/Helper --type=gpu-process --user-data-dir=${profile} --x`],
    [103, `${bin} --user-data-dir=${profile}2`], [104, `${bin} --user-data-dir=/tmp/다른`], [105, `${bin} --user-data-dir=${profile}`, uid + 1],
    [106, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"], [107, `/Users/dev/.cache/puppeteer/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing --user-data-dir=${profile}`],
    [108, `/bin/zsh -c ps | grep ${bin} --user-data-dir=${profile} `], [109, `claude --append ${bin} --user-data-dir=${profile} 를 보라`], [110, `${root}2/x --user-data-dir=${profile}`],
  ];
  const killed: number[] = [];
  const alive = () => commands.filter(([pid]) => !killed.includes(pid)).map(([pid, command, owner = uid]) => ({ pid, ppid: 1, pgid: pid, uid: owner, started: `s${pid}`, command } as unknown as Proc));
  const table: ProcessTable = { ...quietTable, list: async pids => alive().filter(p => !pids || pids.includes(p.pid)), commands: async pids => new Map(commands.filter(([pid]) => pids.includes(pid)).map(([pid, command]) => [pid, command])), signal: pid => { killed.push(pid); } };
  expect((await ownBrowsers(table, [root], profile, uid)).map(p => p.pid)).toEqual([101, 102]);
  expect(await sweepBrowsers([root], profile, table, 50)).toBe(true); expect(killed.sort()).toEqual([101, 102]);
});
