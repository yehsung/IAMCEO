// 0.4.0: 승인 카드의 설명(explainText)이 닿는 곳. 0.4.0 앱에만 그 칸을 보내고, 옛 앱·머리글 없는 도구에는 예전 모양 그대로 보낸다. 비서 소식과 iPhone 알림에도 쓴다.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { APPROVAL_BODIES, buildAPNsPayload, PUSH_BODIES, type APNsNotification } from "../server/push/apns.ts";
import { relayPushBody } from "../server/push/relay.ts";
import { appKnows, SITE_LOGIN_APP_VERSION, stripExplain, stripNew, withoutExplain } from "../server/explain-compat.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { TOOL_PERMISSION_OPTIONS, toolPermissionCardTexts } from "../server/tool-permission.ts";
import { parsePushRequest } from "../relay/functions/src/push-request.ts";
import { parsePushRequest as parsePushRequestV025 } from "../relay/functions/test/fixtures/push-request-0.2.5.ts";
import { PUSH_APPROVALS } from "../shared/push.ts";
import { textRef } from "../shared/server-text.ts";
import type { Decision, Member, ToolPermissionInfo } from "../shared/types.ts";
import type { Store } from "../server/store.ts";
import { coreSetup } from "./fixtures/core-harness.ts";
import { secretaryOn, withWorker } from "./secretary-fixture.ts";
import { loginApi, loginFixture, until } from "./site-login-fixture.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const app = (version: string, platform = "ios") => ({ "X-IAMCEO-App-Version": version, "X-IAMCEO-App-Platform": platform, "X-IAMCEO-Api-Level": "1" });
const explainText = textRef("tool.explain.delete_file", { name: "a.txt" });
function openCard(store: Store, member: Member): Decision {
  const info: ToolPermissionInfo = { tool: "Bash", action: "명령 실행", target: "rm a.txt", cwd: null, expiresAt: null, source: "hook", command: "rm a.txt", deletes: true, explainText };
  return store.createToolPermissionDecision({ projectId: member.projectId, memberId: member.id, who: member.name, title: "", options: TOOL_PERMISSION_OPTIONS, toolPermission: info, texts: toolPermissionCardTexts(member, info, 60_000) });
}

describe("새 칸은 아는 앱에만", () => {
  async function server() {
    const t = await coreSetup();
    cleanups.push(() => t.close());
    const member = (await t.orch.addMember(t.project.id, { name: "자료 조사", handle: "research", role: "조사" })).member;
    const get = async (path: string, headers: Record<string, string> = {}) => await (await fetch(`${t.base}${path}`, { headers: { Authorization: "Bearer code", ...headers } })).json();
    return { t, member, get };
  }
  test("HTTP: 0.4.0 앱은 받고, 옛 앱과 머리글 없는 요청은 그 칸만 없는 같은 답을 받는다. 캐시가 섞이지 않는다", async () => {
    const { t, member, get } = await server();
    const card = openCard(t.store, member), old = withoutExplain(card);
    expect(old.toolPermission).not.toHaveProperty("explainText");
    expect({ ...old, toolPermission: { ...old.toolPermission, explainText } }).toEqual(card as never);
    const of = (value: unknown): Decision => {
      const list = Array.isArray(value) ? value : (value as { state?: { decisions: Decision[] }; decisions?: Decision[] }).state?.decisions ?? (value as { decisions?: Decision[] }).decisions ?? [value as Decision];
      return list.find(one => one.id === card.id)!;
    };
    const paths = [`/api/sync?projectId=${t.project.id}`, `/api/sync?projectId=${t.project.id}&lite=1`, `/api/projects/${t.project.id}/state`, `/api/projects/${t.project.id}/decisions?status=open`, `/api/decisions/${card.id}`];
    for (const path of paths) for (let round = 0; round < 2; round++) {
      expect([path, of(await get(path, app("0.4.0")))]).toEqual([path, JSON.parse(JSON.stringify(card))]);
      expect(of(await get(path, app("0.5.0", "macos"))).toolPermission!.explainText).toEqual(explainText);
      for (const headers of [app("0.3.5"), app("0.3.4", "macos"), app("dev"), {}]) expect([path, of(await get(path, headers))]).toEqual([path, JSON.parse(JSON.stringify(old))]);
    }
  });
  test("바뀐 칸만 주는 길(X-IAMCEO-Sync-Parts)에서도 가린다", async () => {
    const { t, member } = await server();
    openCard(t.store, member);
    const read = async (version: string) => await (await fetch(`${t.base}/api/sync?projectId=${t.project.id}`, { headers: { Authorization: "Bearer code", "X-IAMCEO-Sync-Parts": "1 ", ...app(version) } })).text();
    expect(await read("0.4.0")).toContain('"explainText"');
    expect(await read("0.3.5")).not.toContain('"explainText"');
  });
  test("실시간: 같은 사건을 앱마다 제 모양으로 한 번씩 받는다", async () => {
    const { t, member } = await server();
    const listen = async (query: string, headers: Record<string, string>) => {
      const got: { type: string; decision?: Decision; seq?: number }[] = [];
      const ws = new WebSocket(`${t.base.replace("http", "ws")}/ws${query}`, { headers: { Authorization: "Bearer code", ...headers } } as never);
      ws.onmessage = event => { got.push(JSON.parse(String(event.data))); };
      cleanups.push(() => ws.close());
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("연결 실패")); });
      return got;
    };
    const all = await Promise.all([listen("?v=2&lite=1&window=1", app("0.4.0")), listen("?v=2", app("0.4.0")), listen("?v=2&lite=1&window=1", app("0.3.5")), listen("?v=2&lite=1", app("0.3.4")), listen("", {})]);
    const card = openCard(t.store, member);
    await t.waitFor("사건", () => all.every(got => got.some(event => event.type === "decision")));
    t.store.setDecisionStatus(card.id, "closed");
    await t.waitFor("닫힘", () => all.every(got => got.filter(event => event.type === "decision").length === 2));
    all.forEach((got, i) => {
      const [opened] = got.filter(event => event.type === "decision");
      expect(opened!.decision).toEqual(JSON.parse(JSON.stringify(i < 2 ? card : withoutExplain(card))));
      const order = got.flatMap(event => event.seq === undefined ? [] : [event.seq]);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });
  });
  test("글 속에 같은 말이 적혀 있어도 건드리지 않는다", () => {
    const text = JSON.stringify({ body: '{"explainText":1}', toolPermission: null, explainText: 3 });
    expect(stripExplain(text)).toBe(text);
  });
});

describe("0.5.0: 사이트 로그인 카드도 아는 앱에만", () => {
  // 0.4.0 앱은 이 칸과 능력 값을 이미 읽지만 화면이 지금 서버와 맞지 않는다.
  test("0.5.0 과 개발 실행은 그대로, 0.4.0·옛 앱·머리글 없는 도구에는 보통 결재로 간다", async () => {
    const t = await loginFixture(), api = await loginApi(t); cleanups.push(() => api.stop());
    const card = await t.card(), at = (path: string, headers: Record<string, string>) => api.call("GET", path, undefined, headers).then(r => r.json() as Promise<any>);
    const project = t.project.id, paths = [`/api/sync?projectId=${project}`, `/api/sync?projectId=${project}&lite=1`, `/api/projects/${project}/state`, `/api/projects/${project}/decisions?status=open`, `/api/decisions/${card.id}`];
    const of = (v: any) => (Array.isArray(v) ? v : v.state?.decisions ?? v.decisions ?? [v]).find((d: Decision) => d.id === card.id);
    const { siteLogin, ...plain } = JSON.parse(JSON.stringify(card)); expect(siteLogin.host).toBe(card.siteLogin!.host);
    for (const path of paths) for (let round = 0; round < 2; round++) for (const [headers, knows] of [[app("0.5.0"), true], [app("0.5.1", "macos"), true], [app("dev"), true], [app("0.4.0"), false], [app("0.4.0", "macos"), false], [app("0.3.5"), false], [{}, false]] as const) {
      const got = of(await at(path, headers)); expect([path, headers, got]).toEqual([path, headers, knows ? { ...plain, siteLogin } : plain]);
    }
    expect(plain).toMatchObject({ options: [{ k: "done", label: "로그인했어요" }, { k: "skip", label: "이번엔 안 할래요" }] });
    // 0.4.0 앱의 사전에 있는 이름을 쓰면 그 앱이 옛 안내(Aside 에서 로그인)를 그린다.
    expect(JSON.stringify(plain)).not.toContain('"card.site_login"');
    const able = async (headers: Record<string, string>) => { const { capabilities: c } = await at("/api/capabilities", headers); return [c.siteLogin, c.siteLoginView, c.webBrowserChoice]; };
    expect(await able(app("0.5.0"))).toEqual([true, true, true]); expect(await able(app("dev"))).toEqual([true, true, true]); expect(await able(app("0.4.0"))).toEqual([false, false, false]); expect(await able({})).toEqual([false, false, false]);
  });
  test("실시간도 같다. 능력 값의 siteLogin 과 글 속의 같은 말은 건드리지 않는다", async () => {
    const t = await loginFixture(), api = await loginApi(t); cleanups.push(() => api.stop());
    const listen = async (query: string, headers: Record<string, string>) => {
      const got: any[] = [], ws = new WebSocket(`${api.base.replace("http", "ws")}/ws${query}`, { headers: { Authorization: "Bearer code", ...headers } } as never);
      ws.onmessage = event => { got.push(JSON.parse(String(event.data))); }; cleanups.push(() => ws.close());
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("연결 실패")); });
      return got;
    };
    const all = await Promise.all([listen("?v=2&lite=1&window=1", app("0.5.0")), listen("?v=2", app("dev")), listen("?v=2&lite=1&window=1", app("0.4.0")), listen("?v=2", app("0.3.5")), listen("", {})]), card = await t.card();
    const seen = (got: any[]) => got.filter(e => e.type === "decision" && e.decision.id === card.id); await until(() => all.every((got, i) => i < 2 ? seen(got).some(e => e.decision.siteLogin) : seen(got).length), "사건");
    const [knows, , ...old] = all; for (const got of old) { await until(() => seen(got).length === seen(knows!).length, "같은 수"); expect(seen(got).some(e => "siteLogin" in e.decision && e.decision.siteLogin)).toBe(false); expect(seen(got).at(-1).decision.title).toBe(card.title); }
    const text = JSON.stringify({ body: '{"siteLogin":{"a":1}}', siteLogin: true }); expect(stripNew(text, { explain: false, login: false })).toBe(text);
    expect(SITE_LOGIN_APP_VERSION).toBe("0.5.0"); expect(appKnows(new Headers(app("0.4.0")))).toEqual({ explain: true, login: false }); expect(appKnows(new Headers(app("dev")))).toEqual({ explain: false, login: true });
  });
});

describe("비서 소식", () => {
  test("승인 요청을 전할 때 무엇에 대한 승인인지 함께 준다", async () => {
    const t = await secretaryOn();
    const worker = t.store.requireMember((await withWorker(t)).id);
    const card = openCard(t.store, worker);
    const window = secretaryBook(t.store).openWindow(t.project.id)!;
    const line = secretaryBook(t.store).items(window.id).find(item => item.refId === card.id)!.text;
    expect(line).toContain("도구 승인 요청: 대표가 앱에서 직접 누른다");
    expect(line).toContain("a.txt 파일을 지우는 요청입니다");
  });
});

describe("iPhone 알림", () => {
  const base = (): APNsNotification => ({ environment: "production", deviceToken: "ab".repeat(32), deliveryId: randomUUID(), eventId: randomUUID(), serverId: randomUUID(), kind: "decision",
    target: { screen: "inbox", projectId: "p_1", decisionId: "d_1" }, occurredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() });
  test("갈래의 고정 문구만 싣고, 중계도 같은 글을 만든다. 옛 중계와 모르는 값은 예전 문구다", () => {
    for (const lang of ["ko", "en"] as const) for (const approval of PUSH_APPROVALS) {
      const notification = { ...base(), lang, approval }, body = relayPushBody(notification);
      const payload = buildAPNsPayload(notification);
      expect(payload.aps.alert.body).toBe(APPROVAL_BODIES[lang][approval]);
      const relayed = parsePushRequest(JSON.stringify(body), Date.now()), before = parsePushRequestV025(JSON.stringify(body), Date.now());
      expect(relayed.ok && JSON.parse(relayed.value.payload).aps.alert.body).toBe(APPROVAL_BODIES[lang][approval]);
      expect(before.ok && JSON.parse(before.value.payload).aps.alert.body).toBe(PUSH_BODIES.ko.decision);
    }
    const plain = relayPushBody(base());
    expect(plain).not.toHaveProperty("approval");
    for (const approval of ["constructor", "rm -rf build", 3, null]) {
      const got = parsePushRequest(JSON.stringify({ ...plain, approval }), Date.now());
      expect(got.ok && JSON.parse(got.value.payload).aps.alert.body).toBe(PUSH_BODIES.ko.decision);
    }
    expect(buildAPNsPayload({ ...base(), kind: "error", target: { screen: "team", projectId: "p_1", memberId: "m_1" }, approval: "delete" }).aps.alert.body).toBe(PUSH_BODIES.ko.error);
  });
});
