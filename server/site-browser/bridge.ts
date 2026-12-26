// 0.5.0: agent-browser 가 IAMCEO 브라우저에 붙는 다리. 브라우저의 관은 이 서버만 쥐고, 다리는 직원마다 그 직원의 탭과 거기서 열린 것만 보이는 작은 브라우저인 척한다.
//
// 지키는 것
// - 127.0.0.1 의 아무 포트에서만 듣고, 직원마다 다른 비밀 값(헤더)이 맞아야 붙는다. 웹 화면이 보낸 것(Origin 이 있음)은 받지 않는다.
// - 로그인 탭과 다른 직원의 탭은 어떤 답에도 나오지 않고, 이름을 대도 없다고 답한다.
// - 적어 둔 명령만 지나간다. 쿠키 읽기, 브라우저 끄기, 내려받기 설정, 파일 올리기, 요청 가로채기, 응답의 몸 읽기는 목록에 없다.
// - 화면의 구조(접근성 나무)를 넘기기 전에 비밀번호·인증번호·카드 칸의 값을 지운다. 그런 칸에 쓰는 일도 여기서 막는다.
// - 명령과 화면의 글은 기록하지 않는다.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";
import { CdpError, type CdpEvent } from "./pipe.ts";
import { fieldMark, secretKind, type SecretKind, type SecretScene } from "./secret.ts";
import type { Tab } from "./tab.ts";

/** 다리가 브라우저에게 바라는 것(browser.ts). */
export interface BridgeHost {
  /** 이 직원의 탭: 첫 탭과 거기서 열린 새 창(연 차례대로). */
  teamAll(memberId: string): Tab[];
  openTeam(memberId: string): Promise<Tab>;
  dropTab(tab: Tab): Promise<void>;
  relay(method: string, params: unknown, sessionId: string | undefined, timeoutMs: number): Promise<string>;
  /** 이 직원이 열어도 되는 주소인가. */
  mayOpen(url: string): Promise<boolean>;
}

const HEADER = "x-iamceo-browser", RELAY_MS = 60_000;
/** 그대로 넘기는 명령. */
const PASS = new Set([
  "Page.enable", "Page.getFrameTree", "Page.getNavigationHistory", "Page.navigateToHistoryEntry", "Page.reload", "Page.stopLoading", "Page.getLayoutMetrics", "Page.createIsolatedWorld", "Page.handleJavaScriptDialog", "Page.setLifecycleEventsEnabled",
  "Runtime.enable", "Runtime.disable", "Runtime.evaluate", "Runtime.callFunctionOn", "Runtime.getProperties", "Runtime.releaseObject", "Runtime.releaseObjectGroup", "Runtime.runIfWaitingForDebugger",
  "DOM.enable", "DOM.getDocument", "DOM.describeNode", "DOM.getBoxModel", "DOM.getContentQuads", "DOM.getFrameOwner", "DOM.getNodeForLocation", "DOM.scrollIntoViewIfNeeded", "DOM.focus",
  "Accessibility.enable", "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText",
]);
/** 하지 않고 했다고 답하는 명령: 우리 쪽이 이미 하고 있거나, 하면 대표의 화면이나 다른 탭에 닿는다. */
const NOTHING = new Set(["Target.setDiscoverTargets", "Target.activateTarget", "Browser.setDownloadBehavior", "Page.bringToFront", "Emulation.setFocusEmulationEnabled", "Emulation.setDeviceMetricsOverride", "Browser.setContentsSize"]);
/** 이 탭의 사건 가운데 넘기는 것. Network 는 보낸 몸이 실리므로 agent-browser 가 기다리기에 쓰는 넷만, 필요한 칸만 넘긴다. */
const EVENTS = /^(?:Page\.(?:frame\w+|loadEventFired|domContentEventFired|lifecycleEvent|navigatedWithinDocument|javascriptDialog\w+)|Runtime\.(?:executionContext\w+|exceptionThrown)|Inspector\.\w+)$/;
const NETWORK = new Set(["requestWillBeSent", "responseReceived", "loadingFinished", "loadingFailed"]);
export const passedNetwork = (name: string): boolean => NETWORK.has(name);

type Message = { id: number; method: string; params?: Record<string, any>; sessionId?: string };
interface AxNode { nodeId: string; ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown }; value?: { value?: unknown }; childIds?: string[]; backendDOMNodeId?: number; properties?: { name: string; value?: { value?: unknown } }[] }
/** 비밀 칸의 자리에 넣는 글. 글로 옮길 때(page-text.ts) 알아본다. 사이트의 글에는 나올 수 없는 글자다. */
export const SECRET_MARK = "\u0001";
export const secretMark = (kind: SecretKind): string => `${SECRET_MARK}${kind}`;
/** 링크의 값 자리에 넣는 주소의 표시. agent-browser 에게 주소를 묻게 하면(urls) 링크마다 두 번씩 오간다. 구조에 이미 들어 있는 주소를 그대로 얹는다. */
export const URL_MARK = "\u0002";
/** agent-browser 가 읽는 속성. 나머지는 다리에서 뺀다. */
const PROPERTIES = new Set(["level", "checked", "expanded", "selected", "disabled", "required", "modal"]);

/** 직원 하나가 다리에 붙은 것. */
export class TeamLink {
  ws: ServerWebSocket<TeamLink> | null = null;
  readonly token = randomBytes(32).toString("base64url");
  /** 다리가 이 직원에게 준 세션 → 그 탭. */
  readonly sessions = new Map<string, Tab>();
  private readonly frames = new Map<string, { params: any; parent: string }>();
  /** 거절한 명령의 이름(시험과 스모크에서 본다). */
  readonly refused: string[] = [];
  /** 비밀 칸에 쓰려고 했다. 이 명령이 끝날 때까지 누르기와 치기를 모두 막는다. */
  secretHit = false;
  /** 화면의 구조가 너무 커서 넘기지 못했다. */
  tooBig = false;
  private typing = false;
  private secrets = new WeakMap<Tab, Promise<Map<string, SecretScene> | null>>();
  constructor(readonly memberId: string, private readonly host: BridgeHost) {}

  /** 명령 하나를 시작한다. typing 이면 칸에 쓰는 명령이다. */
  begin(typing: boolean): void { this.typing = typing; this.secretHit = false; this.tooBig = false; this.secrets = new WeakMap(); }
  send(text: string): void { this.ws?.send(text); }
  event(method: string, params: unknown, sessionId?: string): void { if (this.ws) this.send(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) })); }

  // ---- 브라우저에서 온 것 ----
  /** 이 직원의 세션에서 난 사건. */
  heard({ method, params, sessionId }: CdpEvent): void {
    if (method.startsWith("Network.")) {
      const name = method.slice(8), { requestId, loaderId, type, frameId, errorText, canceled } = params, request = params.request && { url: params.request.url, method: params.request.method, headers: {} }, response = params.response && { url: params.response.url, status: params.response.status, mimeType: params.response.mimeType, headers: {} };
      if (NETWORK.has(name)) this.event(method, { requestId, loaderId, type, frameId, timestamp: params.timestamp, ...(errorText === undefined ? {} : { errorText, canceled }), ...(request ? { request } : {}), ...(response ? { response } : {}) }, sessionId);
    } else if (EVENTS.test(method)) this.event(method, params, sessionId);
  }
  /** 다리가 준 세션에 다른 출처 프레임이 붙었다. */
  framed(params: any, parent: string): void { this.sessions.set(params.sessionId, this.sessions.get(parent)!); this.frames.set(params.sessionId, { params, parent }); this.event("Target.attachedToTarget", params, parent); }
  /** 다리가 준 세션이 맡은 다른 출처 프레임과 그 위의 세션. 탭 자체의 세션이면 없다. */
  frame(sessionId: string): { target: string; parent: string } | undefined { const one = this.frames.get(sessionId); return one && { target: one.params.targetInfo.targetId, parent: one.parent }; }
  dropped(sessionId: string): boolean { this.frames.delete(sessionId); return this.sessions.delete(sessionId); }
  /** 이미 뜬 화면에 데몬이 붙으면 agent-browser 는 붙는 동안 온 프레임 소식을 흘린다. 다 붙은 뒤 한 번 더 알려야 프레임 안을 읽는다. */
  again(): void { for (const { params, parent } of this.frames.values()) this.event("Target.attachedToTarget", { ...params, waitingForDebugger: false }, parent); }
  opened(tab: Tab, url: string): void { this.event("Target.targetCreated", { targetInfo: { ...info(tab, url), ...(tab.openerId ? { openerId: tab.openerId } : {}) } }); }
  closed(tab: Tab): void {
    for (const [sessionId, owner] of this.sessions) if (owner === tab) { this.dropped(sessionId); this.event("Target.detachedFromTarget", { sessionId, targetId: tab.targetId }); }
    this.event("Target.targetDestroyed", { targetId: tab.targetId });
  }

  // ---- agent-browser 가 보낸 것 ----
  async receive(text: string): Promise<void> {
    let message: Message;
    try { message = JSON.parse(text) as Message; } catch { return; }
    if (typeof message?.id !== "number" || typeof message.method !== "string") return;
    const { id, method, sessionId } = message, tail = sessionId ? `,"sessionId":${JSON.stringify(sessionId)}` : "";
    const answer = (rest: string) => this.send(`{"id":${id},${rest}`), ok = (result: unknown = {}) => answer(`"result":${JSON.stringify(result)}${tail}}`);
    const no = (why: string) => answer(`"error":${JSON.stringify({ code: -32000, message: why })}${tail}}`);
    const refuse = () => { this.refused.push(method); if (this.refused.length > 200) this.refused.shift(); no(`IAMCEO refuses ${method}`); };
    try {
      const params = message.params ?? {};
      if (NOTHING.has(method)) return ok();
      if (!sessionId) {
        const mine = () => this.host.teamAll(this.memberId), tab = typeof params.targetId === "string" ? mine().find(t => t.targetId === params.targetId) : undefined;
        switch (method) {
          case "Browser.getVersion": return answer(await this.host.relay(method, {}, undefined, 20_000));
          // 새 창과 프레임은 탭의 세션에서 알려 준다. 브라우저 전체에 붙는 일은 없다.
          case "Target.setAutoAttach": return ok();
          case "Target.getTargets": return ok({ targetInfos: await Promise.all(mine().map(async t => info(t, await t.url().catch(() => "")))) });
          case "Target.getTargetInfo": return tab ? ok({ targetInfo: info(tab, await tab.url().catch(() => "")) }) : no("No target with given id found");
          case "Target.attachToTarget": return tab ? answer(await this.host.relay(method, { targetId: tab.targetId, flatten: true }, undefined, 20_000)) : no("No target with given id found");
          case "Target.detachFromTarget": return this.sessions.has(params.sessionId) ? answer(await this.host.relay(method, { sessionId: params.sessionId }, undefined, 20_000)) : no("No session with given id");
          case "Target.createTarget": { if (params.url && params.url !== "about:blank" || mine().length) return refuse(); return ok({ targetId: (await this.host.openTeam(this.memberId)).targetId }); }
          case "Target.closeTarget": { if (!tab) return no("No target with given id found"); await this.host.dropTab(tab); return ok({ success: true }); }
        }
        return refuse();
      }
      const tab = this.sessions.get(sessionId);
      if (!tab) return no("Session with given id not found.");
      const pass = async (sent: Record<string, unknown> = params) => answer(await this.host.relay(method, sent, sessionId, RELAY_MS));
      if (method.startsWith("Input.") && this.secretHit) return no("IAMCEO: secret field");
      if (PASS.has(method)) return await pass();
      switch (method) {
        case "Page.navigate": return params.url === "about:blank" || typeof params.url === "string" && await this.host.mayOpen(params.url) ? await pass({ url: params.url }) : ok({ frameId: tab.targetId, errorText: "net::ERR_BLOCKED_BY_CLIENT" });
        case "Network.enable": return await pass({ maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 });
        // 새 프레임을 멈춰 두고 붙이는 것은 우리 세션만 한다(tab.ts). agent-browser 도 멈추면, 그쪽은 답을 하나씩 기다린 뒤에야 풀어 광고 프레임이 많은 화면이 36초까지 뜨지 않는다(재 봄).
        case "Target.setAutoAttach": return await pass({ autoAttach: params.autoAttach === true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe" }, { exclude: true }] });
        case "DOM.resolveNode": {
          if (this.typing && typeof params.backendNodeId === "number" && await this.isSecret(params.backendNodeId, sessionId)) { this.secretHit = true; return no("IAMCEO: secret field"); }
          return await pass();
        }
        case "Accessibility.getFullAXTree": {
          const big = (error: unknown) => { if (error instanceof CdpError && error.why === "big") this.tooBig = true; throw error; };
          const [rest, secrets] = await Promise.all([this.host.relay(method, params, sessionId, RELAY_MS).catch(big), this.secretsOf(tab, sessionId)]);
          return answer(rest.startsWith('"result"') ? await this.trimTree(rest, sessionId, secrets) : rest);
        }
      }
      refuse();
    } catch { no("Session with given id not found."); }
  }

  /** 이 세션이 맡은 화면(탭이나 다른 출처 프레임). 칸의 번호는 화면마다 따로 센 것이라 이것과 함께 본다. */
  private targetOf(sessionId: string): string { return this.frames.get(sessionId)?.params.targetInfo.targetId ?? this.sessions.get(sessionId)?.targetId ?? ""; }
  /** 이 세션의 비밀 칸. 이 명령 동안 한 번만 찾는다. 읽지 못했으면 null: 그때는 글을 쓰는 칸의 값을 모두 싣지 않는다. */
  private async secretsOf(tab: Tab, sessionId: string): Promise<SecretScene | null> {
    let found = this.secrets.get(tab);
    if (!found) this.secrets.set(tab, found = tab.secretNodes().catch(() => null));
    return (await found)?.get(this.targetOf(sessionId)) ?? null;
  }
  private async isSecret(backendNodeId: number, sessionId: string): Promise<boolean> {
    const tab = this.sessions.get(sessionId);
    if (!tab || (await this.secretsOf(tab, sessionId))?.nodes.has(backendNodeId)) return true;
    const rest = await this.host.relay("DOM.describeNode", { backendNodeId }, sessionId, 20_000);
    return rest.startsWith('"result"') && secretKind((JSON.parse(`{${rest}`) as { result: { node?: { attributes?: string[] } } }).result.node?.attributes ?? []) !== null;
  }
  /** 비밀 칸의 값을 지우고, 글자 자리만 적은 조각(InlineTextBox)과 agent-browser 가 읽지 않는 칸을 뺀다. 글은 하나도 빠지지 않는다: InlineTextBox 는 위의 StaticText 와 같은 글이다. */
  private async trimTree(rest: string, sessionId: string, secrets: SecretScene | null): Promise<string> {
    const got = JSON.parse(`{${rest}`) as { result: { nodes: AxNode[] } }, { nodes } = got.result, fields = nodes.filter(node => FIELDS.has(String(node.role?.value)));
    const byId = new Map(nodes.map(node => [node.nodeId, node])), gone = new Set<AxNode>(), kinds = new Map<AxNode, SecretKind>(), text = (one: AxNode["name"]) => typeof one?.value === "string" ? one.value : "";
    // 역할이 칸이 아니어도(글을 고칠 수 있는 묶음) 비밀 칸이면 값과 아래의 글을 지운다.
    if (secrets?.nodes.size) for (const node of nodes) { const kind = secrets.nodes.get(node.backendDOMNodeId ?? -1); if (kind) kinds.set(node, kind); }
    // 고립된 세계의 목록에 없어도 칸의 이름표를 한 번 더 본다(그사이 새로 생긴 칸).
    for (const node of fields) if (!kinds.has(node)) { const kind = secrets ? secretKind([], text(node.name)) : "secret"; if (kind) kinds.set(node, kind); }
    // 값이 있는데 우리가 센 칸에 그 값이 없다: 들어가지 못한 곳(닫힌 그림자)의 칸이다. 하나씩 확인한다.
    const counted = new Map(secrets?.counted), strange = secrets ? fields.filter(node => { const mark = kinds.has(node) ? 0 : fieldMark(text(node.value)), left = counted.get(mark) ?? 0; if (left) counted.set(mark, left - 1); return !!mark && !left && node.backendDOMNodeId !== undefined; }) : [], tab = this.sessions.get(sessionId);
    if (tab) await Promise.all(strange.map(async node => { const kind = await tab.kindOf(this.targetOf(sessionId), node.backendDOMNodeId!, text(node.name)); if (kind) kinds.set(node, kind); }));
    const said = (ids: string[] | undefined): string => (ids ?? []).map(id => byId.get(id)).map(node => node ? `${node.role?.value === "StaticText" ? text(node.name) : ""}${said(node.childIds)}` : "").join("");
    // 칸의 값이 다른 요소의 이름에 실리기도 한다(aria-labelledby, 바뀐 화면). 그 값과 같거나 품은 이름에서 지운다. 화면에 따로 적힌 글이면 그대로 둔다.
    const values = [...new Set([...kinds.keys()].flatMap(node => [text(node.value), said(node.childIds)]).map(value => value.trim()).filter(value => value.length >= 4 && !/^[•●*∙·]+$/.test(value)))];
    const drop = (ids: string[] | undefined) => { for (const id of ids ?? []) { const node = byId.get(id); if (node && !gone.has(node)) { gone.add(node); drop(node.childIds); } } };
    for (const [node, kind] of kinds) { drop(node.childIds); node.childIds = []; node.value = { value: secretMark(kind) }; if (!FIELDS.has(String(node.role?.value))) node.role = { value: "textbox" }; }
    if (values.length || secrets?.known.size) for (const node of nodes) {
      const name = text(node.name);
      if (!name || gone.has(node)) continue;
      if (name.replace(/\s+/g, "").length >= 6 && secrets?.known.has(fieldMark(name))) { node.name = { value: HIDDEN_NAME }; continue; }
      if (node.role?.value === "StaticText") continue;
      const held = values.filter(value => name.includes(value));
      if (held.length) { const own = said(node.childIds); for (const value of held) if (!own.includes(value)) node.name = { value: text(node.name).replaceAll(value, HIDDEN_NAME) }; }
    }
    const nodesOut = nodes.filter(node => !gone.has(node) && node.role?.value !== "InlineTextBox").map(node => ({
      nodeId: node.nodeId, ignored: node.ignored, role: node.role && { type: "role", value: node.role.value }, name: node.name && { type: "computedString", value: node.name.value },
      // 여러 줄로 쓴 값이 결과의 줄을 흉내 내지 못하게 한 줄로 만든다. 링크에는 값이 없으므로 그 자리에 주소를 얹는다.
      ...(node.role?.value === "link" ? linkUrl(node) : node.value ? { value: { type: "string", value: typeof node.value.value === "string" ? node.value.value.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " / ") : node.value.value } } : {}),
      ...(node.properties ? { properties: node.properties.filter(one => PROPERTIES.has(one.name)) } : {}), childIds: node.childIds, backendDOMNodeId: node.backendDOMNodeId,
    }));
    return `"result":${JSON.stringify({ nodes: nodesOut })},"sessionId":${JSON.stringify(sessionId)}}`;
  }
}
const linkUrl = (node: AxNode) => { const url = node.properties?.find(one => one.name === "url")?.value?.value; return typeof url === "string" && url ? { value: { type: "string", value: `${URL_MARK}${url.replace(/\s+/g, "%20").slice(0, 2_000)}` } } : {}; };
/** 비밀 칸의 값이 있던 자리. */
const HIDDEN_NAME = "(가린 값)";
const FIELDS = new Set(["textbox", "searchbox", "spinbutton", "combobox", "textField", "TextField", "TextArea", "SearchBox"]);
const info = (tab: Tab, url: string) => ({ targetId: tab.targetId, type: "page", title: "", url, attached: true, canAccessOpener: false });
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export class CdpBridge {
  private server: Server<TeamLink> | null = null;
  private readonly links = new Map<string, TeamLink>();
  constructor(private readonly host: BridgeHost) {}
  get port(): number | null { return this.server?.port ?? null; }
  link(memberId: string): TeamLink | undefined { return this.links.get(memberId); }

  /** 이 직원이 붙을 주소와 헤더. 부를 때마다 새 비밀 값이다. */
  open(memberId: string): { url: string; headers: Record<string, string>; link: TeamLink } {
    this.close(memberId);
    const link = new TeamLink(memberId, this.host);
    this.links.set(memberId, link);
    this.server ??= Bun.serve<TeamLink>({
      hostname: "127.0.0.1", port: 0,
      fetch: (req, server) => {
        const said = req.headers.get(HEADER), found = !req.headers.has("origin") && said ? [...this.links.values()].find(l => same(l.token, said)) : undefined;
        if (!found || found.ws) return new Response(null, { status: 404 });
        return server.upgrade(req, { data: found }) ? undefined : new Response(null, { status: 400 });
      },
      websocket: {
        data: undefined as unknown as TeamLink, idleTimeout: 0, maxPayloadLength: 4 * 1024 * 1024, backpressureLimit: 128 * 1024 * 1024, perMessageDeflate: false,
        open: ws => { ws.data.ws = ws; }, message: (ws, text) => { if (typeof text === "string") void ws.data.receive(text); },
        close: ws => { if (ws.data.ws === ws) ws.data.ws = null; },
      },
    });
    return { url: `ws://127.0.0.1:${this.server.port}/devtools/browser/iamceo`, headers: { [HEADER]: link.token }, link };
  }
  close(memberId: string): void {
    const link = this.links.get(memberId);
    this.links.delete(memberId);
    link?.ws?.close();
    if (!this.links.size) { void this.server?.stop(true); this.server = null; }
  }
  end(): void { for (const id of [...this.links.keys()]) this.close(id); }
}
