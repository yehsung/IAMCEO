// IAMCEO 브라우저(server/site-browser/browser.ts): 켜고 끄기, 탭의 주인, 창 모드, 내려받기. 브라우저는 가짜다.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BROWSER_LIMITS, type OwnBrowserOptions } from "../server/site-browser/browser.ts";
import { teamUrl } from "../server/site-browser/guard.ts";
import { FakeChrome } from "./site-browser-fixture.ts";

setDefaultTimeout(20_000);
const cleanup: (() => unknown)[] = [];
const quiet = spyOn(console, "warn").mockImplementation(() => {});
afterEach(async () => { for (const work of cleanup.splice(0)) await work(); quiet.mockClear(); });
function setup(more: Partial<OwnBrowserOptions> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-own-"))), chrome = new FakeChrome(), browser = chrome.browser(home, more);
  cleanup.push(async () => { await browser.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, chrome, browser };
}
const until = async (ok: () => boolean, what: string) => { for (const end = Date.now() + 5_000; !ok(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`기다림: ${what}`); };
const why = (work: Promise<unknown>) => work.then(() => "됨", e => (e as Error).message);

test("만들고 기동을 살피는 것만으로는 켜지 않고 폴더도 만들지 않는다", async () => {
  const { home, chrome, browser } = setup();
  await browser.boot();
  expect(browser.prepare()).toEqual({ ready: true });
  expect([chrome.starts.length, existsSync(join(home, "browser"))]).toEqual([0, false]);
});

test("함께 불러도 하나만 켜고, 아무도 쓰지 않으면 끄고, 다시 부르면 다시 켠다", async () => {
  const { home, chrome, browser } = setup({ limits: { restMs: 30 } });
  const [a, b] = await Promise.all([browser.openTeam("a"), browser.session()]);
  expect(chrome.starts).toHaveLength(1);
  expect(statSync(join(home, "browser/profile")).mode & 0o777).toBe(0o700);
  await browser.dropTab(a); await Bun.sleep(80); expect(chrome.sent("Browser.close")).toHaveLength(0);
  await b.close(); await until(() => chrome.sent("Browser.close").length === 1, "쉬면 끔");
  await browser.openTeam("a"); expect(chrome.starts).toHaveLength(2);
});

test("팀장마다 자기 탭만 가리키고, 로그인 탭은 어느 길로도 나오지 않는다. 새 창은 주인을 물려받고 주인 없는 탭은 닫는다", async () => {
  const { chrome, browser } = setup(), a = await browser.openTeam("a"), b = await browser.openTeam("b"), login = await browser.loginTab();
  expect([browser.teamTab("a") === a, browser.teamTab("b") === b, browser.teamTab("login"), browser.teamTab("c")]).toEqual([true, true, null, null]);
  expect(browser.teamTabs().map(t => t.memberId)).toEqual(["a", "b"]);
  const popup = chrome.attach(a.targetId), hidden = chrome.attach(login.targetId), stray = chrome.attach();
  await until(() => browser.teamTab("a")?.targetId === popup, "새 창");
  expect(browser.popups(login).map(t => t.targetId)).toEqual([hidden]);
  expect([...browser.teamTabs()].some(t => t.tab === login || t.tab.targetId === hidden)).toBe(false);
  await until(() => !chrome.tabs.has(stray), "주인 없는 탭");
  // 팀 탭만 문서의 주소를 문에서 본다. 로그인 탭에서 켜면 양식에 실린 비밀번호가 온다.
  const session = (id: string) => chrome.tabs.get(id)!.sessionId, gated = chrome.sent("Fetch.enable").map(m => m.sessionId);
  expect(gated).toContain(session(a.targetId)); expect(gated).toContain(session(popup)); expect(gated).not.toContain(session(login.targetId)); expect(gated).not.toContain(session(hidden));
  expect(chrome.sent("Runtime.enable").length + chrome.sent("Log.enable").length).toBe(0);
  // 다시 열면 앞 탭과 거기서 열린 창이 함께 닫힌다.
  const again = await browser.openTeam("a"); expect(browser.teamTab("a")).toBe(again); expect([a.closed, chrome.tabs.has(popup), b.closed, login.closed]).toEqual([true, false, false, false]);
});

test("사이트가 새 창을 쏟아 내면 셋까지만 둔다", async () => {
  const { chrome, browser } = setup(), a = await browser.openTeam("a");
  for (let i = 0; i < 8; i++) chrome.attach(a.targetId);
  await until(() => browser.popups(a).length === BROWSER_LIMITS.popups && chrome.tabs.size === 1 + BROWSER_LIMITS.popups, "셋만 남음");
});

test("팀의 탭은 이 Mac 과 집 안의 주소를 열지 못한다. 보내기 바로 앞에서 막는다", async () => {
  for (const no of ["file:///etc/hosts", "http://localhost/", "http://127.0.0.1:7878/", "http://192.168.0.1/", "http://[::1]/", "http://printer.local/", "https://mac.tail1.ts.net/", "chrome://settings", "javascript:alert(1)", "data:text/html,x", "http://0x7f.1/"]) expect(teamUrl(no), no).toBeNull();
  for (const ok of ["https://www.example.co.kr/a", "http://news.example.co.kr/"]) expect(teamUrl(ok)?.href, ok).toBe(ok);
  const { chrome, browser } = setup({ allow: async url => url.hostname !== "rebind.example.com" }), a = await browser.openTeam("a"), at = chrome.tabs.get(a.targetId)!.sessionId;
  for (const [requestId, url] of [["1", "http://127.0.0.1:7878/api"], ["2", "https://www.example.co.kr/"], ["3", "https://rebind.example.com/"]] as const) chrome.event("Fetch.requestPaused", { requestId, request: { url } }, at);
  await until(() => chrome.sent("Fetch.failRequest").length === 2 && chrome.sent("Fetch.continueRequest").length === 1, "문");
  expect(chrome.sent("Fetch.failRequest").map(m => m.params.requestId).sort()).toEqual(["1", "3"]);
});

test("나뉜 번호 칸: 글자마다 하나씩 치고, 그사이 다른 화면으로 넘어가면 남은 글자를 치지 않는다", async () => {
  const { chrome, browser } = setup(), tab = await browser.session(), origin = "https://login.example.co.kr", typed = () => chrome.sent("Runtime.callFunctionOn").map(m => m.params.arguments.map((a: any) => a.value)); await tab.open(`${origin}/`);
  const put = () => { chrome.lines.length = 0; return tab.put({ field: "code", mark: "k", origin, boxes: true }, new TextEncoder().encode("4한8")); };
  expect(await put()).toBe("sent"); expect(typed()).toEqual([["4", origin, "code-k", 0], ["한", origin, null, 1], ["8", origin, null, 1]]);
  // 주소가 달라졌다고 답하거나, 그 화면의 우리 자리가 없어졌다.
  for (const gone of ["moved", "refused"]) { let n = 0; chrome.page.typeField = () => n++ ? gone : { doc: 1, put: true }; expect([gone, await put()]).toEqual([gone, "moved"]); expect(typed()).toHaveLength(2); }
  await tab.close();
});

test("아이디도 넣은 뒤에 들어갔는지 본다", async () => {
  const { chrome, browser } = setup(), tab = await browser.session(), origin = "https://login.example.co.kr"; await tab.open(`${origin}/`);
  const fill = () => tab.fillId({ mark: "k", origin, id: "who", press: false }); expect(await fill()).toBe("sent");
  chrome.page.typeField = { doc: 1, put: false }; expect(await fill()).toBe("failed"); chrome.page.typeField = "moved"; expect(await fill()).toBe("moved"); await tab.close();
});

test("로그인 화면도 공개 이름이 집 안을 가리키면 열지 않는다. 다른 탭처럼 요청을 가로채지는 않는다", async () => {
  const { chrome, browser } = setup({ allow: async url => url.hostname !== "rebind.example.com" }), tab = await browser.session();
  for (const work of [tab.open("https://rebind.example.com/"), tab.peek("https://rebind.example.com/")]) expect(await work.then(() => "열림", e => e.constructor.name)).toBe("PageFailed");
  expect(chrome.sent("Page.navigate")).toEqual([]); expect(chrome.tabs.size).toBe(0);
  await tab.open("https://login.example.co.kr/"); expect(chrome.sent("Fetch.enable")).toEqual([]); await tab.close();
});

test("멈춘 탭은 그 탭만 닫히고, 브라우저가 죽으면 모두 닫힌 뒤 다시 켜지며, 되풀이해 죽으면 쉰다", async () => {
  const { chrome, browser } = setup(), a = await browser.openTeam("a"), b = await browser.openTeam("b");
  chrome.mute.add(`Page.getLayoutMetrics ${chrome.tabs.get(a.targetId)!.sessionId}`);
  expect(await why(a.send("Page.getLayoutMetrics", {}, { timeoutMs: 20 }))).toContain("late");
  expect([a.closed, b.closed, browser.teamTab("a")]).toEqual([true, false, null]);
  for (let i = 0; i < BROWSER_LIMITS.crashes; i++) {
    const tab = await browser.openTeam("b"); expect(chrome.starts).toHaveLength(i + 1);
    chrome.exit(null, "SIGTRAP"); await until(() => tab.closed, "죽음");
  }
  await until(() => !browser.prepare().ready, "쉼");
  expect(browser.prepare()).toEqual({ ready: false, problem: "browser_failed" });
  expect(await why(browser.openTeam("b"))).toContain("쉬는 중"); expect(chrome.starts).toHaveLength(BROWSER_LIMITS.crashes);
});

test("켜자마자 관이 끊기면 한 번만 다시 켠다", async () => {
  const { chrome, browser } = setup();
  chrome.dies = { code: 0, signal: null, times: 1 };
  await browser.openTeam("a"); expect(chrome.starts).toHaveLength(2);
  const two = setup(); two.chrome.dies = { code: 21, signal: null, times: 9 };
  expect(await why(two.browser.openTeam("a"))).toContain("켜지 못함"); expect(two.chrome.starts).toHaveLength(2);
});

test("로그인 상태 남기기: 세션 쿠키의 만료만 바꿔 넣고, 정해진 만료가 있는 것은 건드리지 않는다", async () => {
  const { chrome, browser } = setup(), a = await browser.openTeam("a");
  chrome.cookies = [{ name: "sid", value: "v1", domain: "www.example.co.kr", path: "/", secure: true, httpOnly: true, session: true, expires: -1, priority: "Medium", sameSite: "Lax" }, { name: "wide", value: "v2", domain: ".example.co.kr", path: "/", secure: false, session: true }, { name: "long", value: "v3", domain: ".example.co.kr", path: "/", session: false, expires: 9 }];
  await browser.keep();
  const set = chrome.sent("Storage.setCookies").map(m => m.params.cookies[0]);
  expect(set.map(c => c.name)).toEqual(["sid", "wide"]);
  // 그 주소에만 쓰는 쿠키를 하위 주소로 넓히지 않는다.
  expect(set[0]).toMatchObject({ url: "https://www.example.co.kr/", value: "v1", httpOnly: true, sameSite: "Lax" }); expect(set[0]).not.toHaveProperty("domain"); expect(set[1]).toMatchObject({ domain: ".example.co.kr" });
  expect(set[0].expires * 1_000 - Date.now()).toBeGreaterThan(29 * 86_400_000);
  // 끌 때는 화면을 먼저 닫고 남긴다.
  await browser.close();
  const order = chrome.lines.map(line => JSON.parse(line).method as string);
  expect(order.lastIndexOf("Target.closeTarget")).toBeLessThan(order.lastIndexOf("Storage.getCookies")); expect(order.at(-1)).toBe("Browser.close");
  expect(a.closed).toBe(true); expect(await why(browser.openTeam("a"))).toContain("서버가 꺼짐"); expect(browser.available()).toBe(false);
});

test("Mac 에서 직접: 창으로 다시 띄우는 동안 팀과 다른 로그인은 기다리고, 창을 모두 닫으면 풀린다", async () => {
  const front: number[] = [], { chrome, browser } = setup({ activate: pid => { front.push(pid); } }), a = await browser.openTeam("a");
  await a.navigate("https://www.example.co.kr/list", 1_000);
  const login = await browser.session(); await login.open("https://login.example.co.kr/");
  // 배율을 흉내 내면 다른 사이트의 프레임에서 누른 자리가 어긋난다(진짜로 재 봄).
  await login.size(390, 700); expect(chrome.sent("Emulation.setDeviceMetricsOverride").at(-1)!.params.deviceScaleFactor).toBe(0);
  await login.show();
  expect(browser.windowed).toBe(true);
  expect(chrome.starts.at(-1)!.command).not.toContain("--headless=new"); expect(chrome.starts.at(-1)!.command.find(x => x.startsWith("--user-data-dir="))).toBe(chrome.starts[0]!.command.find(x => x.startsWith("--user-data-dir="))!);
  expect(front).toEqual([900_002]);
  expect(browser.enterTeam()).toBeNull(); expect(await why(browser.openTeam("a"))).toContain("로그인 창"); expect(await why(browser.session())).toContain("로그인 창");
  // 창에서는 화면을 읽지도 조종하지도 않는다.
  const sent = chrome.lines.slice(chrome.lines.findLastIndex(line => line.includes("Browser.getVersion"))).map(line => JSON.parse(line).method as string);
  expect(sent.filter(m => /^(Page|Runtime|Network|Input|DOM|Fetch)\./.test(m))).toEqual([]);
  const shown = chrome.sent("Target.activateTarget").at(-1)!.params.targetId as string;
  chrome.event("Target.targetDestroyed", { targetId: shown });
  await until(() => !browser.windowed, "창을 닫음");
  const done = browser.enterTeam(); expect(done).not.toBeNull(); done!();
  expect([browser.takeLastUrl("a"), browser.takeLastUrl("a")]).toEqual(["https://www.example.co.kr/list", null]);
  // 돌아와 확인하면 로그인 화면을 다시 연다.
  expect((await login.look())?.look.origin).toBe("https://login.example.co.kr"); await login.close();
});

test("내려받기는 그 탭의 팀장에게만 붙고, 로그인 화면의 것과 200MB 가 넘는 것은 끊는다", async () => {
  const { home, chrome, browser } = setup(), a = await browser.openTeam("a"), b = await browser.openTeam("b"), login = await browser.loginTab();
  const begin = (frameId: string, guid: string) => chrome.event("Browser.downloadWillBegin", { frameId, guid, suggestedFilename: "거래 내역.csv", url: "https://x" });
  begin(login.targetId, "g0"); begin(a.targetId, "g1"); begin(a.targetId, "g2");
  chrome.event("Browser.downloadProgress", { guid: "g1", receivedBytes: 10, totalBytes: 10, state: "completed" });
  chrome.event("Browser.downloadProgress", { guid: "g2", receivedBytes: 10, totalBytes: BROWSER_LIMITS.download + 1, state: "inProgress" });
  await until(() => chrome.sent("Browser.cancelDownload").length === 2, "끊기");
  expect(chrome.sent("Browser.cancelDownload").map(m => m.params.guid)).toEqual(["g0", "g2"]);
  expect([...a.downloads.values()].map(d => [d.guid, d.name, d.state])).toEqual([["g1", "거래 내역.csv", "done"], ["g2", "거래 내역.csv", "too_big"]]);
  expect(a.downloads.get("g1")!.path).toBe(join(home, "browser/incoming/g1")); expect([b.downloads.size, login.downloads.size]).toEqual([0, 0]);
});

test("새 창이 또 새 창을 열고 자기는 닫히거나 첫 탭이 먼저 닫혀도, 남은 창은 주인에게 이어져 있고 함께 닫힌다", async () => {
  const { chrome, browser } = setup({ limits: { restMs: 30 } }), login = await browser.session(); await login.open("https://login.example.co.kr/");
  const main = [...chrome.tabs.keys()].at(-1)!, p1 = chrome.attach(main); await until(() => chrome.sent("Page.enable").length >= 2, "p1"); const p2 = chrome.attach(p1); await until(() => chrome.sent("Page.enable").length >= 3, "p2");
  const tab = [...(browser as any).live.tabs.values()][0]; expect(browser.popups(tab)).toHaveLength(2);
  chrome.crash(p1); await until(() => browser.popups(tab).length === 1, "p1 닫힘"); expect(browser.popups(tab)[0]!.targetId).toBe(p2);
  // 첫 탭이 스스로 닫혀 남은 창만 있어도, 로그인이 끝나면 모두 닫히고 브라우저가 쉰다.
  chrome.crash(main); await until(() => (browser as any).live.tabs.size === 1, "첫 탭 닫힘"); await login.close();
  await until(() => chrome.sent("Browser.close").length === 1, "끔"); expect(chrome.sent("Target.closeTarget").map(m => m.params.targetId)).toContain(p2);
  const a = await browser.openTeam("a"), q1 = chrome.attach(a.targetId); await until(() => browser.popups(a).length === 1, "q1"); const q2 = chrome.attach(q1); await until(() => browser.popups(a).length === 2, "q2");
  chrome.crash(q1); chrome.crash(a.targetId); await until(() => browser.teamTab("a")?.targetId === q2, "이어짐"); await browser.closeTeam("a"); expect(browser.teamTab("a")).toBeNull();
});

test("창 없이 띄울 때는 웹 주소만 열게 하고, 창으로 띄울 때는 앱을 부르는 주소도 열리게 한다", async () => {
  const { home, chrome, browser } = setup(), policy = () => JSON.parse(readFileSync(join(home, "browser/profile/Default/Preferences"), "utf8")).policy as { url_blocklist: string[]; url_allowlist: string[] };
  const login = await browser.session(); await login.open("https://login.example.co.kr/"); expect(policy().url_blocklist).toContain("*"); expect(policy().url_allowlist).toEqual(expect.arrayContaining(["http://*", "https://*"])); expect(policy().url_blocklist).toEqual(expect.arrayContaining(["localhost", "[::1]"]));
  await login.show(); expect(policy().url_blocklist).not.toContain("*"); expect(policy().url_allowlist).toEqual([]); await login.close(); expect(chrome.starts.length).toBe(2);
});
