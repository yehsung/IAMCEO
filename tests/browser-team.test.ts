// 0.5.0: AI 팀의 browser 도구와 웹 일에 쓸 브라우저 고르기. 브라우저와 agent-browser 는 가짜고, 저장소·도구·카드·설정은 진짜다(진짜로 돌려 보는 것은 scripts/browser-team-smoke.ts).
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { AGENT_VERSION, AgentInstall } from "../server/site-browser/agent.ts";
import { SECRET_MARK } from "../server/site-browser/bridge.ts";
import { fieldMark } from "../server/site-browser/secret.ts";
import { browserName } from "../server/site-login/chosen.ts";
import type { AgentToolResult } from "../server/orchestrator-api.ts";
import type { Member, SettingsPatch, WebBrowserInfo } from "../shared/types.ts";
import { FakeChrome } from "./site-browser-fixture.ts";
import { bytes, codeOf, FakeSite, HOST, loginApi, loginFixture, ORIGIN, PASSWORD, until } from "./site-login-fixture.ts";

setDefaultTimeout(20_000);
const cleanup: (() => unknown)[] = [];
const quiet = spyOn(console, "warn").mockImplementation(() => {}), silent = spyOn(console, "log").mockImplementation(() => {});
afterEach(async () => { for (const work of cleanup.splice(0)) await work(); quiet.mockClear(); silent.mockClear(); });
const temp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-team-"))); cleanup.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

describe("다리", () => {
  const setup = async () => {
    const home = temp(), chrome = new FakeChrome(), browser = chrome.browser(home); cleanup.push(() => browser.close());
    const mine = await browser.openTeam("a"), other = await browser.openTeam("b"), login = await browser.loginTab(), { url, headers, link } = browser.bridge.open("a");
    const ws = new WebSocket(url, { headers } as never), heard: any[] = []; ws.onmessage = e => { heard.push(JSON.parse(String(e.data))); };
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }); cleanup.push(() => ws.close());
    let n = 0; const ask = async (method: string, params: unknown = {}, sessionId?: string) => { const id = ++n; ws.send(JSON.stringify({ id, method, params, sessionId })); await until(() => heard.some(m => m.id === id), method); return heard.find(m => m.id === id); };
    return { chrome, browser, mine, other, login, url, headers, link, ask, heard };
  };
  test("그 직원의 탭만 보이고, 로그인 탭과 다른 직원의 탭은 이름을 대도 없다고 한다", async () => {
    const t = await setup();
    expect((await t.ask("Target.getTargets")).result.targetInfos.map((x: any) => x.targetId)).toEqual([t.mine.targetId]);
    for (const tab of [t.other, t.login]) for (const method of ["Target.getTargetInfo", "Target.attachToTarget", "Target.closeTarget"]) expect((await t.ask(method, { targetId: tab.targetId })).error.message).toContain("No target");
    expect((await t.ask("Page.getFrameTree", {}, t.chrome.tabs.get(t.login.targetId)!.sessionId)).error.message).toContain("not found");
    expect(t.login.closed).toBe(false);
  });
  test("쿠키·끄기·내려받기 설정·가로채기·몸 읽기는 거절하고, 우리가 맡은 것은 하지 않고 했다고 한다", async () => {
    const t = await setup(), sent = t.chrome.lines.length;
    for (const method of ["Storage.getCookies", "Network.getAllCookies", "Browser.close", "Target.exposeDevToolsProtocol", "Target.createBrowserContext", "Storage.clearDataForOrigin"]) expect([method, !!(await t.ask(method)).error]).toEqual([method, true]);
    expect((await t.ask("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: "/" })).result).toEqual({});
    expect(t.chrome.lines.slice(sent)).toEqual([]);
    t.chrome.lines.length = 0;
    void t.ask("Target.attachToTarget", { targetId: t.mine.targetId, flatten: true });
    await until(() => t.chrome.sent("Target.attachToTarget").length > 0, "붙기");
    // 가짜 브라우저가 같은 탭에 두 번째 세션을 알린다.
    t.chrome.event("Target.attachedToTarget", { sessionId: "L1", targetInfo: { targetId: t.mine.targetId, type: "page", url: "" } });
    await until(() => t.link.sessions.has("L1"), "다리의 세션");
    for (const method of ["Network.getCookies", "Network.getResponseBody", "Fetch.enable", "DOM.setFileInputFiles", "Page.printToPDF", "Page.captureScreenshot", "Network.setCookie", "Page.setDownloadBehavior"]) expect([method, !!(await t.ask(method, {}, "L1")).error]).toEqual([method, true]);
    // 프레임을 멈춰 두는 것은 우리 세션만 한다. 둘이 멈추면 화면이 뜨지 않는 때가 있다.
    t.chrome.lines.length = 0; await t.ask("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, "L1");
    expect(t.chrome.sent("Target.setAutoAttach").map(m => [m.sessionId, m.params.waitForDebuggerOnStart])).toEqual([["L1", false]]);
    expect((await t.ask("Page.navigate", { url: "http://192.168.0.1/" }, "L1")).result.errorText).toContain("BLOCKED");
    expect(t.chrome.sent("Page.navigate").some(m => m.params.url.includes("192.168"))).toBe(false);
  });
  test("다른 출처 프레임을 다 붙은 뒤에 한 번 더 알리고, 떨어진 것은 알리지 않는다", async () => {
    const t = await setup(), told = () => t.heard.filter(m => m.method === "Target.attachedToTarget" && m.params.targetInfo.type === "iframe").map(m => [m.params.sessionId, m.sessionId]);
    void t.ask("Target.attachToTarget", { targetId: t.mine.targetId, flatten: true }); await until(() => t.chrome.sent("Target.attachToTarget").length > 0, "붙기");
    t.chrome.event("Target.attachedToTarget", { sessionId: "L1", targetInfo: { targetId: t.mine.targetId, type: "page", url: "" } });
    for (const id of ["F1", "F2"]) t.chrome.event("Target.attachedToTarget", { sessionId: id, waitingForDebugger: false, targetInfo: { targetId: `frame-${id}`, type: "iframe", url: "" } }, "L1");
    await until(() => told().length === 2, "처음 소식");
    t.chrome.event("Target.detachedFromTarget", { sessionId: "F1", targetId: "frame-F1" }, "L1"); await until(() => !t.link.sessions.has("F1"), "떨어짐");
    t.link.again(); await until(() => told().length === 3, "다시 알림"); expect(told()).toEqual([["F1", "L1"], ["F2", "L1"], ["F2", "L1"]]);
  });
  test("비밀 칸은 화면마다 따로 본다: 번호가 겹친 다른 프레임의 보통 칸은 그대로고, 이름·묶음·세지 못한 칸으로 새지 않는다", async () => {
    const t = await setup(); void t.ask("Target.attachToTarget", { targetId: t.mine.targetId, flatten: true }); await until(() => t.chrome.sent("Target.attachToTarget").length > 0, "붙기");
    t.chrome.event("Target.attachedToTarget", { sessionId: "L1", targetInfo: { targetId: t.mine.targetId, type: "page", url: "" } }); t.chrome.event("Target.attachedToTarget", { sessionId: "F1", targetInfo: { targetId: "frame-F1", type: "iframe", url: "" } }, "L1"); await until(() => t.link.sessions.has("F1"), "프레임");
    const node = (id: number, role: string, name: string, value?: string, childIds: string[] = []) => ({ nodeId: String(id), role: { value: role }, name: { value: name }, ...(value === undefined ? {} : { value: { value } }), childIds, backendDOMNodeId: id });
    t.chrome.ax = { L1: [node(1, "textbox", "내용", "비밀-값-7731"), node(2, "button", "비밀-값-7731"), node(3, "group", "비밀번호", undefined, ["4"]), node(4, "StaticText", "묶음의-비밀"), node(5, "textbox", "쪽지", "닫힌-곳-비밀"), node(6, "textbox", "메모", "보통 값"), node(7, "button", "예전-비밀-55")], F1: [node(1, "textbox", "메모", "프레임의 보통 값"), node(3, "textbox", "제목", "둘째 값")] };
    const scene = (nodes: [number, "password"][], values: string[], known: string[] = []) => ({ nodes: new Map(nodes), counted: new Map(values.map(v => [fieldMark(v), 1])), known: new Set(known.map(fieldMark)) }), looked: unknown[] = [];
    Object.assign(t.mine, { secretNodes: async () => new Map([[t.mine.targetId, scene([[1, "password"], [3, "password"]], ["비밀-값-7731", "묶음의-비밀", "보통 값"], ["예전-비밀-55"])], ["frame-F1", scene([], ["프레임의 보통 값", "둘째 값"])]]), kindOf: async (targetId: string, id: number) => { looked.push([targetId, id]); return "code"; } });
    const top = JSON.stringify((await t.ask("Accessibility.getFullAXTree", {}, "L1")).result), inner = JSON.stringify((await t.ask("Accessibility.getFullAXTree", {}, "F1")).result);
    expect(top).not.toMatch(/비밀-값-7731|묶음의-비밀|닫힌-곳-비밀|예전-비밀-55/); expect(top).toContain("보통 값"); expect(looked).toEqual([[t.mine.targetId, 5]]);
    expect(inner).toContain("프레임의 보통 값"); expect(inner).toContain("둘째 값"); expect(inner).not.toContain(SECRET_MARK);
    // 읽지 못한 화면이면 칸의 값을 모두 싣지 않는다.
    Object.assign(t.mine, { secretNodes: async () => { throw new Error("못 읽음"); } }); t.link.begin(false); expect(JSON.stringify((await t.ask("Accessibility.getFullAXTree", {}, "F1")).result)).not.toMatch(/프레임의 보통 값|둘째 값/);
  });
  test("비밀 값이 없거나 틀리거나 웹 화면이 보낸 것이면 붙지 못하고, 하나만 붙는다", async () => {
    const t = await setup(), to = t.url.replace("ws:", "http:");
    for (const headers of [{}, { ...t.headers, "x-iamceo-browser": "x" }, { ...t.headers, origin: "https://a.example" }, t.headers]) expect((await fetch(to, { headers })).status).toBe(404);
  });
});

describe("agent-browser 받기", () => {
  const body = new TextEncoder().encode("가짜 실행 파일"), sha256 = createHash("sha256").update(body).digest("hex");
  const at = (answers: (url: string) => Response, sha = sha256) => { const dir = temp(), asked: string[] = [], one = new AgentInstall({ dir, sha256: sha, platform: () => "mac-arm64", fetch: async url => { asked.push(url); return answers(url); } }); return { dir, asked, one }; };
  const moved = (to: string) => new Response(null, { status: 302, headers: { location: to } });
  test("못박은 판을 GitHub 에서만 받아 해시가 맞을 때만 두고, 두 번 받지 않는다", async () => {
    const t = at(url => url.startsWith("https://github.com/") ? moved("https://release-assets.githubusercontent.com/x") : new Response(body)), settled: unknown[] = [];
    t.one.onSettled(p => settled.push(p));
    expect(t.one.prepare()).toEqual({ ready: false });
    expect(await t.one.settle(5_000)).toEqual({ ready: true });
    expect(t.asked[0]).toBe(`https://github.com/vercel-labs/agent-browser/releases/download/v${AGENT_VERSION}/agent-browser-darwin-arm64`);
    expect([statSync(t.one.current()!).mode & 0o777, settled, t.asked.length]).toEqual([0o700, [null], 2]);
  });
  test("다른 곳으로 돌리거나 해시가 다르면 두지 않고 까닭을 준다", async () => {
    const away = at(() => moved("https://evil.example/x")); expect(await away.one.settle(5_000)).toEqual({ ready: false, problem: "no_internet" }); expect(away.asked).toHaveLength(1);
    const wrong = at(url => url.includes("github.com/") ? moved("https://objects.githubusercontent.com/x") : new Response("다른 것")); expect(await wrong.one.settle(5_000)).toEqual({ ready: false, problem: "browser_failed" });
    expect([wrong.one.current(), existsSync(join(wrong.dir, "agent", `agent-browser-${AGENT_VERSION}`))]).toEqual([null, false]);
  });
});

/** browser 도구가 있는 서버처럼. 진짜 도구 대신 부른 것을 적는다. */
const withTeam = (t: Awaited<ReturnType<typeof loginFixture>>, answer = (_args: unknown): AgentToolResult => ({ text: "화면 글: 잔액 1,204,500원" })) => {
  const calls: unknown[] = []; let cleared = 0;
  Object.assign(t.orch, { browserTeam: { run: async (_m: Member, args: unknown) => { calls.push(args); return answer(args); }, clear: async () => { cleared++; }, stop: async () => {} } });
  return { calls, cleared: () => cleared };
};
const tools = (t: Awaited<ReturnType<typeof loginFixture>>, member = t.lead) => listAgentTools(t.store.requireMember(member.id), t.orch).map(x => x.name);

describe("도구", () => {
  test("site_login 을 받는 직원만 받고, 인자를 살피고, 설명은 700자 안쪽이다", async () => {
    const t = await loginFixture(), team = withTeam(t);
    expect(tools(t)).toContain("browser"); expect(tools(t, t.secretary)).not.toContain("browser");
    const def = listAgentTools(t.store.requireMember(t.lead.id), t.orch).find(x => x.name === "browser")!; expect(def.description.length).toBeLessThan(700);
    for (const args of [{}, { action: "open" }, { action: "click" }, { action: "type", n: "e1" }, { action: "read", steps: [{ action: "back" }] }, { steps: [{ action: "click" }] }, { action: "eval" }]) expect([args, (await t.call(t.lead, "browser", args)).isError]).toEqual([args, true]);
    expect(team.calls).toEqual([]);
    expect((await t.call(t.lead, "browser", { action: "read" })).isError).toBeUndefined();
  });
  test("영수증에는 동작의 이름만 남고, 같은 부름은 한 번만 하며, 다른 인자로 되풀이하면 거절한다", async () => {
    const t = await loginFixture(), team = withTeam(t), member = t.store.requireMember(t.lead.id), args = { action: "type", n: "e3", text: "지어낸-개인-글" };
    const call = (a: Record<string, unknown>, operationId = "op-1") => t.orch.handleAgentOperation(member, "browser", a, { operationId } as never);
    const [one, two] = await Promise.all([call(args), call(args)]); expect([one, two, team.calls.length]).toEqual([one, one, 1]);
    expect(one.text).toContain("1,204,500");
    expect(await codeOf(() => call({ ...args, text: "다른 글" }))).toBe("OPERATION_CONFLICT");
    const rows = t.store.db.query("SELECT * FROM agent_operation_receipts WHERE tool_name = 'browser'").all(); expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/지어낸-개인-글|1,204,500/);
  });
});

describe("웹 일에 쓸 브라우저 고르기", () => {
  const setup = async () => { const aside = new FakeSite(), t = await loginFixture({ aside }), team = withTeam(t); return { ...t, aside, team, choose: (webBrowser: SettingsPatch["webBrowser"]) => t.orch.updateSettings({ webBrowser }), guide: () => (t.orch as any).flowVars(t.project.id, true) as { FLOW: Record<string, boolean>; WEB_BROWSER?: string } }; };
  test("처음 값이면 설정에 칸이 없고, 고르면 남고, 되돌리면 다시 없어진다. 화면에서만 바꾼다", async () => {
    const t = await setup(), api = await loginApi(t); cleanup.push(() => api.stop());
    expect(t.store.getSettings()).not.toHaveProperty("webBrowser");
    expect(await (await api.call("GET", "/api/site-browser")).json()).toEqual({ choice: { kind: "own" }, aside: true, logins: false } satisfies WebBrowserInfo);
    const put = async (webBrowser: unknown) => { const res = await api.call("PUT", "/api/settings", { webBrowser }); return [res.status, await res.json()] as [number, any]; };
    expect((await put({ kind: "custom", name: "  내 Chrome(확장) " }))[1].webBrowser).toEqual({ kind: "custom", name: "내 Chrome(확장)" });
    expect((await put({ kind: "own" }))[1]).not.toHaveProperty("webBrowser");
    for (const name of ["", "  ", "가".repeat(41), "a\nb", "a\u202eb"]) expect([name, (await put({ kind: "custom", name }))[1].code]).toEqual([name, "web_browser_name"]);
    expect((await put({ kind: "chrome" }))[0]).toBe(400);
    expect([browserName("가".repeat(40)), browserName("`x`"), browserName("👩‍💻 브라우저")]).toEqual(["가".repeat(40), null, "👩‍💻 브라우저"]);
  });
  test("고른 것에 따라 도구와 지침이 달라지고, 세션은 쉴 때 다시 열린다", async () => {
    const t = await setup(), want = () => (t.orch as any).desiredConfig(t.store.requireMember(t.lead.id)).webBrowser;
    expect([tools(t).includes("browser"), t.guide().FLOW.siteLoginOwn, want()]).toEqual([true, true, "own"]);
    await t.choose({ kind: "aside" }); expect([tools(t).includes("browser"), tools(t).includes("site_login"), t.guide().FLOW.siteLoginAside, t.guide().FLOW.siteLoginOwn, want()]).toEqual([false, true, true, undefined, "aside"]);
    expect(t.team.cleared()).toBe(1);
    await t.choose({ kind: "custom", name: "내 Chrome" }); expect([tools(t).includes("browser"), t.guide().FLOW.siteLoginCustom, t.guide().WEB_BROWSER, want()]).toEqual([false, true, "내 Chrome", "custom:내 Chrome"]);
    await t.choose({ kind: "custom", name: "내 Chrome" }); expect(t.team.cleared()).toBe(2);
  });
  test("Aside 를 고르면 Aside 에 넣고, 카드에 그렇게 적고, 쓰는 중이면 넣지 않는다", async () => {
    const t = await setup(); await t.choose({ kind: "aside" });
    const card = await t.card(); expect(card.siteLogin?.browser).toEqual({ kind: "aside" }); expect(card.title).toBe(`${HOST} 로그인이 필요해요`);
    t.aside.busyAt = { folder: "/어딘가" };
    expect(await codeOf(() => t.submit(card.id, PASSWORD))).toBe("site_login_busy"); expect((await t.logins.state(card.id)).busy).toEqual({});
    t.aside.busyAt = null;
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    expect([t.aside.puts.length, t.site.puts.length]).toEqual([1, 0]);
    expect(JSON.stringify(t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.lead.id))).toContain("Aside 에서 새 탭으로 원래 주소를 다시 열어");
  });
  test("직접 정한 브라우저: 칸 없는 카드, 값은 받지 않고, 누름을 그대로 믿는다", async () => {
    const t = await setup(); await t.choose({ kind: "custom", name: "내 Chrome" });
    const card = await t.card(); expect(card.siteLogin).toMatchObject({ browser: { kind: "custom", name: "내 Chrome" }, fields: { id: false, password: false }, host: HOST }); expect(card.title).toBe(`${HOST} 로그인이 필요해요`);
    expect([t.site.opened.length, t.aside.opened.length, card.detail.includes("내 Chrome")]).toEqual([0, 0, true]);
    for (const work of [() => t.submit(card.id, PASSWORD), () => t.logins.view(card.id, { width: 390, height: 700 }, "a"), () => t.logins.show(card.id)]) expect(await codeOf(work)).toBe("site_login_by_hand");
    expect((await t.logins.check(card.id, false)).phase).toBe("done");
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ state: "done", doneBy: "owner_said" });
  });
  test("열려 있는 카드는 새로 고른 방식으로 다시 그린다", async () => {
    const t = await setup(), card = await t.card(); expect(card.siteLogin).not.toHaveProperty("browser");
    await t.choose({ kind: "custom", name: "내 Chrome" });
    let now = t.store.requireDecision(card.id); expect(now.siteLogin).toMatchObject({ browser: { kind: "custom", name: "내 Chrome" }, fields: { id: false, password: false } }); expect(now.detail).toContain("내 Chrome");
    await t.choose({ kind: "own" }); await until(() => !(t.store.requireDecision(card.id).siteLogin as any).browser && t.logins.idle() !== undefined, "다시 그림"); await t.logins.idle();
    now = t.store.requireDecision(card.id); expect(now.siteLogin).toMatchObject({ fields: { id: true, password: true } }); expect(now.detail).not.toContain("내 Chrome");
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
  });
  test("로그인하는 중에는 바꾸지 못한다. Aside 가 없으면 고르지 못하고, 지워져도 저절로 바꾸지 않고 까닭을 보인다", async () => {
    const t = await setup(), card = await t.card(), { promise, resolve } = Promise.withResolvers<void>(); t.site.hold = promise;
    await t.submit(card.id, PASSWORD); expect(await codeOf(() => t.choose({ kind: "aside" }))).toBe("web_browser_busy"); expect(await codeOf(() => t.orch.clearWebLogins())).toBe("web_browser_busy");
    resolve(); await t.settle(card.id);
    t.aside.here = false; expect(await codeOf(() => t.choose({ kind: "aside" }))).toBe("web_browser_no_aside");
    t.aside.here = true; await t.choose({ kind: "aside" });
    t.aside.here = false; t.aside.ready = { ready: false, problem: "no_aside" };
    t.site.signed = false; const said = JSON.stringify(await t.ask({ login_url: "https://other.example.net/login", return_url: undefined })); expect(said).toContain("Aside 를 이 Mac 에서 찾지 못했다");
    const gone = t.cards()[0]!; expect(await t.logins.state(gone.id)).toMatchObject({ phase: "preparing", reason: "no_aside", browser: { kind: "aside" } });
    expect(t.orch.webBrowserInfo()).toMatchObject({ choice: { kind: "aside" }, aside: false });
    // 카드에서 IAMCEO 브라우저로 바꾸면 이어진다.
    await t.choose({ kind: "own" }); await until(() => !!t.site.opened.length, "이어 엶"); await t.logins.idle(); expect((await t.logins.state(gone.id)).phase).toBe("ready");
  });
  test("열어만 두고 떠난 로그인은 닫고 바꾼다. 보고 있거나 값을 넣은 것은 막는다", async () => {
    const t = await setup(), card = await t.card(), view = () => t.logins.view(card.id, { width: 390, height: 700 }, "폰"), live = () => (t.logins as any).live;
    const { key } = await view(); expect(await codeOf(() => t.choose({ kind: "aside" }))).toBe("web_browser_busy");
    live().seenAt -= 60_000; await t.choose({ kind: "aside" }); expect([t.site.live, live()]).toEqual([0, null]); expect(await codeOf(() => t.logins.frame(card.id, key, "폰", 0))).toBe("site_login_gone");
    await t.choose({ kind: "own" }); await t.logins.idle(); const again = await view(); t.site.focus = { origin: ORIGIN, password: true };
    await t.logins.text(card.id, again.key, "폰", { origin: ORIGIN, hidden: true, confirmNew: true }, bytes("지어낸 값")); live().seenAt -= 60_000; expect(await codeOf(() => t.orch.clearWebLogins())).toBe("web_browser_busy");
  });
  test("방금 로그인했어도, 로그인을 지우거나 브라우저를 바꾼 뒤에는 카드를 다시 올린다. 서버를 다시 켜도 그렇다", async () => {
    for (const change of [(t: Awaited<ReturnType<typeof setup>>) => t.choose({ kind: "aside" }), (t: Awaited<ReturnType<typeof setup>>) => t.orch.clearWebLogins()]) {
      const t = await setup(), card = await t.card(); expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
      t.site.signed = false; expect(JSON.stringify(await t.ask())).toContain("조금 전에 로그인했다");
      await change(t); (t.logins as any).skipped.clear(); const again = await t.ask(); expect(JSON.stringify(again)).toContain("카드를 올렸다");
      // 끝난 카드의 기록은 그대로다.
      expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ state: "done", doneBy: "form" });
    }
  });
  test("브라우저를 바꾼 뒤 아직 이어지지 않은 세션이 browser 를 부르면 까닭과 할 일을 말한다", async () => {
    const t = await setup(), call = async () => (await handleAgentTool(t.orch, t.store.requireMember(t.lead.id), "browser", { action: "read" })) as { text: string; isError?: boolean };
    await t.choose({ kind: "aside" }); expect(await call()).toEqual({ text: "대표가 웹 일에 쓸 브라우저를 바꿨다. 이 턴을 끝내면 새 방식으로 이어진다", isError: true });
    t.site.here = false; expect((await call()).text).toBe("쓸 수 없는 도구입니다: browser");
  });
  test("남은 로그인 지우기: 끄고 프로필을 없앤다. 받아 둔 브라우저는 그대로다", async () => {
    const home = temp(), chrome = new FakeChrome(), browser = chrome.browser(home); cleanup.push(() => browser.close());
    await browser.openTeam("a"); expect(browser.hasProfile).toBe(true);
    await browser.clearLogins(); expect([browser.hasProfile, chrome.sent("Browser.close").length, existsSync(join(home, "Fake.app/Contents/MacOS/fake"))]).toEqual([false, 1, true]);
    await browser.openTeam("a"); expect(chrome.starts).toHaveLength(2);
  });
});
