// 지금 도우미(bin/mcp-bridge.ts)가 MCP SDK 로 돌던 0.3.5 의 도우미(fixtures/mcp-bridge-sdk.ts)와 밖에서 똑같이 보이는지 견준다.
// 같은 입력을 두 프로세스에 흘려 stdout 의 글자, stderr, 종료 코드, IAMCEO 서버가 받은 요청을 그대로 비교한다.
import { afterAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const runtime = createIsolatedRuntime();
const ROOT = resolve(import.meta.dir, "..");
const OLD = [process.execPath, resolve(import.meta.dir, "fixtures", "mcp-bridge-sdk.ts")];
const NOW = [process.execPath, join(ROOT, "bin", "mcp-bridge.ts")];
afterAll(() => runtime.stop());

type Json = Record<string, unknown>;
interface Seen { method: string; path: string; auth: string | null; contract: string | null; type: string | null; body: string }
type Reply = (path: string, body: Json, nth: number, req: Request) => Response | Promise<Response>;

const TOOLS = [
  { name: "post", description: "보고", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] }, annotations: { readOnlyHint: false } },
  { name: "wait", description: "기다림 😀 줄바꿈\n포함", inputSchema: { properties: {}, additionalProperties: false } },
];
/** 받은 것을 글로 되돌려 주는 IAMCEO 서버. args.ret 가 있으면 그것이 응답이다. */
const echo: Reply = (path, body) => {
  if (path === "/agent/tools") return Response.json(TOOLS);
  if (path === "/agent/ask/wait") return Response.json({ done: true, text: "답" });
  const args = body.args as Json;
  return Response.json(Object.hasOwn(args, "ret") ? args.ret : { text: JSON.stringify(args) });
};

class Bridge {
  out = ""; err = "";
  readonly seen: Seen[] = [];
  readonly url: string;
  readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly drained: Promise<unknown>;
  private readonly stdout: ReadableStreamDefaultReader<Uint8Array>;
  constructor(command: string[], reply: Reply, env: Record<string, string | undefined> = {}) {
    const counts = new Map<string, number>();
    const server = runtime.serve(async req => {
      const path = new URL(req.url).pathname, body = await req.text();
      this.seen.push({ method: req.method, path, auth: req.headers.get("authorization"), contract: req.headers.get("x-iamceo-contract"), type: req.headers.get("content-type"), body });
      const nth = (counts.get(path) ?? 0) + 1;
      counts.set(path, nth);
      return reply(path, body ? JSON.parse(body) as Json : {}, nth, req);
    });
    this.url = server.url;
    const vars: Record<string, string | undefined> = { ...runtime.childEnv(), IAMCEO_URL: this.url, IAMCEO_TOKEN: "tk_fixture", ...env };
    for (const key of Object.keys(vars)) if (vars[key] === undefined) delete vars[key];
    const proc = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: vars as Record<string, string> });
    const stdout = proc.stdout.getReader();
    const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>, add: (text: string) => void) => {
      const text = new TextDecoder();
      for (;;) {
        const next = await reader.read().catch(() => null);
        if (!next || next.done) return;
        add(text.decode(next.value, { stream: true }));
      }
    };
    this.proc = proc;
    this.stdout = stdout;
    this.drained = Promise.all([drain(stdout, text => { this.out += text; }), drain(proc.stderr.getReader(), text => { this.err += text; })]);
  }
  /** 글자는 그대로, 객체는 한 줄 JSON 으로 보낸다. */
  send(...items: (string | Uint8Array | object)[]): void {
    for (const item of items) this.proc.stdin.write(typeof item === "string" || item instanceof Uint8Array ? item : `${JSON.stringify(item)}\n`);
    this.proc.stdin.flush();
  }
  get lines(): string[] { return this.out.split("\n").slice(0, -1); }
  async until(what: string, ready: () => boolean, ms = 10_000): Promise<void> {
    const end = Date.now() + ms;
    while (!ready()) {
      if (Date.now() > end) throw new Error(`시간 초과: ${what}\nstdout: ${this.out}\nstderr: ${this.err}`);
      await Bun.sleep(5);
    }
  }
  /** 답이 n 줄 올 때까지. */
  replies(n: number, ms?: number): Promise<void> { return this.until(`답 ${n}줄`, () => this.lines.length >= n, ms); }
  requests(path: string, n: number, ms?: number): Promise<void> { return this.until(`${path} 요청 ${n}번`, () => this.seen.filter(s => s.path === path).length >= n, ms); }
  /** 앞서 보낸 줄이 모두 처리됐는지 ping 으로 확인한다. 답이 없는 줄(알림·잘못된 줄)을 셀 때 쓴다. */
  async sync(): Promise<void> {
    const id = `sync-${this.syncs++}`;
    this.send({ jsonrpc: "2.0", id, method: "ping" });
    await this.until("ping 답", () => this.out.includes(`"id":"${id}"`));
  }
  private syncs = 0;
  async stopReading(): Promise<void> { await this.stdout.cancel(); }
  async exit(ms = 5000): Promise<number | string> {
    const done = await Promise.race([this.proc.exited, Bun.sleep(ms).then(() => null)]);
    if (done === null) { this.proc.kill("SIGKILL"); await this.proc.exited; await this.drained; return "안 끝남"; }
    await this.drained;
    return this.proc.signalCode ?? done;
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
/** 매번 달라지는 것(서버 주소, 새로 만든 operationId)만 나온 차례대로 이름을 붙인다. 같은 ID 를 다시 쓴 것은 같은 이름으로 남는다. */
function plain(bridge: Bridge): (text: string) => string {
  const ids = new Map<string, string>();
  return text => text.replaceAll(bridge.url, "<URL>").replace(UUID, id => {
    if (!ids.has(id)) ids.set(id, `<ID${ids.size + 1}>`);
    return ids.get(id)!;
  });
}

interface Trace { out: string; err: string; code: number | string; seen: Seen[] }
async function trace(command: string[], play: (b: Bridge) => Promise<void>, reply: Reply, env?: Record<string, string | undefined>): Promise<Trace> {
  const bridge = new Bridge(command, reply, env);
  try {
    await play(bridge);
    if (bridge.proc.exitCode === null) { try { bridge.proc.stdin.end(); } catch { /* 이미 끝났다 */ } }
    const code = await bridge.exit();
    const swap = plain(bridge);
    const seen = bridge.seen.map(s => ({ ...s, body: swap(s.body) }));
    // Bun 이 스스로 죽으며 찍는 호출 자리(파일·줄)와 fd 번호는 코드가 바뀌면 당연히 다르다. 오류의 글만 견준다.
    const err = swap(bridge.err).replace(/^ +at .*\n/gm, "").replace(/^( +fd: )\d+/gm, "$1N");
    return { seen, out: swap(bridge.out), err, code };
  } finally { bridge.proc.kill("SIGKILL"); }
}
/** 두 도우미에 같은 일을 시켜 모두 같은지 보고, 그 한 벌을 돌려준다. */
async function both(play: (b: Bridge) => Promise<void>, reply: Reply = echo, env?: Record<string, string | undefined>, command = NOW): Promise<Trace> {
  const [old, now] = await Promise.all([trace(OLD, play, reply, env), trace(command, play, reply, env)]);
  expect(now).toEqual(old);
  return now;
}

const rpc = (id: unknown, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const note = (method: string, params?: unknown) => ({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
const tool = (id: unknown, name: string, args?: Json, more: Json = {}) => rpc(id, "tools/call", { name, ...(args ? { arguments: args } : {}), ...more });
const HELLO = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "시험", version: "1" } };
const VERSION = (await import("../package.json")).default.version;

describe("CLI 셋이 실제로 보내는 차례", () => {
  // 2026-12-24 에 이 Mac 의 CLI 와 도우미 사이에서 떠 온 줄이다(Claude Code 2.1.357, Codex 0.180.0). 셋 다 새 규격의 server/discover 를 먼저 물어보고
  // -32601 을 받으면 initialize 로 돌아온다.
  const meta = (client: Json, capabilities: Json) => ({ _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": client, "io.modelcontextprotocol/clientCapabilities": capabilities } });

  test("Claude Code: 글자 id 로 떠보고, initialized 와 tools/list 를 한 덩어리로 보내며, 호출에 progressToken 이 있다", async () => {
    const info = { name: "claude-code", title: "Claude Code", version: "2.1.357", description: "Anthropic's agentic coding tool", websiteUrl: "https://claude.com/claude-code" };
    const capabilities = { roots: { listChanged: true }, elicitation: { form: {}, url: {} } };
    const ran = await both(async b => {
      b.send(rpc("server-discover-probe-1", "server/discover", meta(info, capabilities)));
      await b.replies(1);
      b.send({ method: "initialize", params: { protocolVersion: "2025-11-25", capabilities, clientInfo: info }, jsonrpc: "2.0", id: 0 });
      await b.replies(2);
      b.send(`${JSON.stringify(note("notifications/initialized"))}\n${JSON.stringify({ method: "tools/list", jsonrpc: "2.0", id: 1 })}\n`);
      await b.replies(3);
      b.send({ method: "tools/call", params: { name: "post", arguments: { title: "시험" }, _meta: { "claudecode/toolUseId": "toolu_1", progressToken: 2 } }, jsonrpc: "2.0", id: 2 });
      await b.replies(4);
      b.proc.kill("SIGINT");
      await b.exit();
    });
    expect(ran.code).toBe("SIGINT");
    expect(ran.out).toBe([
      '{"jsonrpc":"2.0","id":"server-discover-probe-1","error":{"code":-32601,"message":"Method not found"}}',
      `{"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"iamceo","version":"${VERSION}"}},"jsonrpc":"2.0","id":0}`,
      '{"result":{"tools":[{"name":"post","description":"보고","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"operation_id":{"type":"string","format":"uuid","description":"응답 유실 재요청 때만 이전 operation ID를 넣는다. 새 호출은 생략한다. 같은 ID의 다른 인자는 거부된다."}},"required":["title"]},"annotations":{"readOnlyHint":false}},{"name":"wait","description":"기다림 😀 줄바꿈\\n포함","inputSchema":{"properties":{"operation_id":{"type":"string","format":"uuid","description":"응답 유실 재요청 때만 이전 operation ID를 넣는다. 새 호출은 생략한다. 같은 ID의 다른 인자는 거부된다."}},"additionalProperties":false,"type":"object"}}]},"jsonrpc":"2.0","id":1}',
      '{"result":{"content":[{"type":"text","text":"{\\"title\\":\\"시험\\"}"}]},"jsonrpc":"2.0","id":2}', "",
    ].join("\n"));
    expect(ran.seen).toEqual([
      { method: "GET", path: "/agent/tools", auth: "Bearer tk_fixture", contract: "2", type: null, body: "" },
      { method: "POST", path: "/agent/tool", auth: "Bearer tk_fixture", contract: "2", type: "application/json", body: '{"operationId":"<ID1>","name":"post","args":{"title":"시험"}}' },
    ]);
  }, 20_000);

  test("Codex: 숫자 0 부터 세고 tools/list 에도 progressToken 0 을 붙이며, 끝낼 때 SIGTERM 을 보낸다", async () => {
    const info = { name: "codex-mcp-client", title: "Codex", version: "0.180.0" };
    const capabilities = { experimental: { "codex/auth-change": {} }, extensions: { "codex/connection-lease": {} }, elicitation: { form: {}, url: {} } };
    const ran = await both(async b => {
      b.send(rpc(0, "server/discover", meta(info, capabilities)));
      await b.replies(1);
      b.send(rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities, clientInfo: info }));
      await b.replies(2);
      b.send(note("notifications/initialized"));
      b.send(rpc(2, "tools/list", { _meta: { progressToken: 0 } }));
      await b.replies(3);
      b.send(tool(3, "post", { title: "시험" }, { _meta: { progressToken: 1 } }));
      await b.replies(4);
      b.proc.kill("SIGTERM");
      await b.exit();
    });
    expect(ran.code).toBe("SIGTERM");
    expect(ran.out).toContain('{"jsonrpc":"2.0","id":0,"error":{"code":-32601,"message":"Method not found"}}\n{"result":{"protocolVersion":"2025-06-18"');
  }, 20_000);

  test("Antigravity CLI(go-sdk): 떠본 뒤 initialize, params 가 빈 initialized, 그리고 stdin 을 닫는다", async () => {
    const info = { name: "antigravity", version: "1.6.3" };
    const ran = await both(async b => {
      b.send(rpc(1, "server/discover", meta(info, { roots: { listChanged: true } })));
      await b.replies(1);
      b.send(rpc(2, "initialize", { capabilities: { roots: { listChanged: true } }, clientInfo: info, protocolVersion: "2025-11-25" }));
      await b.replies(2);
      b.send(note("notifications/initialized", {}), rpc(3, "tools/list", {}));
      await b.replies(3);
      b.send(tool(4, "post", {}), rpc(5, "ping", {}));
      await b.replies(5);
    });
    expect(ran.code).toBe(0);
    expect(ran.err).toBe("");
  }, 20_000);
});

describe("프로토콜", () => {
  test("버전 맞추기: 아는 버전은 그대로, 모르는 버전은 2025-11-25", async () => {
    const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07", "2026-07-28", "2023-01-01", "", "1.0"];
    const ran = await both(async b => {
      for (const [i, protocolVersion] of versions.entries()) { b.send(rpc(i, "initialize", { ...HELLO, protocolVersion })); await b.replies(i + 1); }
    });
    expect(ran.out.trim().split("\n").map(line => JSON.parse(line).result.protocolVersion))
      .toEqual([...versions.slice(0, 5), ...Array(4).fill("2025-11-25")]);
  }, 20_000);

  test("모르는 메서드는 -32601, 알림과 답·배치·깨진 줄에는 아무 말도 하지 않는다", async () => {
    const unknown = ["resources/list", "resources/templates/list", "resources/read", "prompts/list", "prompts/get", "logging/setLevel", "completion/complete", "roots/list", "sampling/createMessage", "tasks/list", "tasks/get", "server/discover", "notifications/initialized", "", "__proto__", "constructor", "toString"];
    const silent: (string | object)[] = [
      note("notifications/initialized"), note("notifications/roots/list_changed"), note("notifications/progress", { progressToken: 1, progress: 1 }), note("notifications/progress"),
      note("notifications/cancelled"), note("notifications/cancelled", {}), note("notifications/cancelled", { requestId: 999 }), note("notifications/cancelled", { requestId: {} }), note("tools/list"), note("없는/알림"), note("constructor"),
      { jsonrpc: "2.0", id: 1, result: {} }, { jsonrpc: "2.0", id: 1, error: { code: 1, message: "x" } }, { jsonrpc: "2.0", error: { code: 1, message: "x" } },
      [rpc(1, "ping")], [], "[]\n", "{깨진 줄\n", "\n", "   \n", "null\n", "1\n", '"ping"\n', "\ufeff{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n",
      { id: 1, method: "ping" }, { ...rpc(1, "ping"), jsonrpc: "1.0" }, { ...rpc(1, "ping"), more: 1 }, '{"jsonrpc":"2.0","id":1,"method":"ping","__proto__":{}}\n',
      rpc(null, "ping"), rpc(1.5, "ping"), rpc(1e20, "ping"), rpc(true, "ping"), rpc([], "ping"), rpc(1, 5 as never), rpc(1, "ping", null), rpc(1, "ping", []), rpc(1, "ping", "x"),
      rpc(1, "ping", { _meta: null }), rpc(1, "ping", { _meta: { progressToken: 1.5 } }), rpc(1, "ping", { _meta: { progressToken: null } }), rpc(1, "ping", { _meta: { "io.modelcontextprotocol/related-task": {} } }),
    ];
    const ran = await both(async b => {
      for (const [i, method] of unknown.entries()) { b.send(rpc(i, method, {})); await b.replies(i + 1); }
      for (const item of silent) { b.send(item); await b.sync(); }
    });
    const lines = ran.out.trim().split("\n");
    for (const [i] of unknown.entries()) expect(lines[i]).toBe(`{"jsonrpc":"2.0","id":${i},"error":{"code":-32601,"message":"Method not found"}}`);
    expect(lines).toHaveLength(unknown.length + silent.length);
    for (const line of lines.slice(unknown.length)) expect(line).toMatch(/^\{"result":\{\},"jsonrpc":"2\.0","id":"sync-\d+"\}$/);
    expect(ran.seen).toEqual([]);
  }, 40_000);

  test("받아들이는 id 와 뜻밖의 자리 값", async () => {
    await both(async b => {
      let n = 0;
      for (const item of [
        rpc("", "ping"), rpc("가 \u2028\"", "ping"), rpc(-1, "ping"), rpc(9007199254740991, "ping"), '{"jsonrpc":"2.0","id":1.0,"method":"ping"}\n', '{"jsonrpc":"2.0","id":1e2,"method":"ping"}\n', '{"jsonrpc":"2.0","id":-0,"method":"ping"}\n',
        rpc(1, "ping", {}), rpc(1, "ping", { _meta: { progressToken: "t", "io.modelcontextprotocol/related-task": { taskId: "x" } } }), rpc(1, "ping", { 아무거나: 1 }),
        // 끝에 \r 이 붙은 줄, 앞뒤 빈칸
        `${JSON.stringify(rpc(7, "ping"))}\r\n`, `  ${JSON.stringify(rpc(8, "ping"))}  \n`,
        // task 를 달라는 요청
        rpc(9, "ping", { task: {} }), rpc(9, "tools/list", { task: { ttl: 1 } }), rpc(9, "initialize", { ...HELLO, task: {} }), tool(9, "post", {}, { task: {} }), tool(9, "post", {}, { task: { ttl: "x" } }), rpc(9, "없음", { task: {} }),
        // 너무 큰 수
        '{"jsonrpc":"2.0","id":10,"method":"ping","params":{"task":{"ttl":1e400}}}\n', '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"post","task":{"ttl":1e400}}}\n',
        '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":1e400,"arguments":{"a":1e400}}}\n', '{"jsonrpc":"2.0","id":10,"method":"tools/list","params":{"cursor":-1e400}}\n',
      ]) { b.send(item); await b.replies(++n); }
    });
  }, 20_000);

  test("한 덩어리에 여러 줄, 여러 덩어리에 한 줄, 글자 가운데에서 잘린 덩어리", async () => {
    const ran = await both(async b => {
      b.send([rpc(1, "initialize", HELLO), note("notifications/initialized"), rpc(2, "없음"), rpc(3, "ping"), rpc(4, "없음"), tool(5, "post", { title: "가" })].map(m => `${JSON.stringify(m)}\n`).join(""));
      await b.replies(5);
      const bytes = new TextEncoder().encode(`${JSON.stringify(tool(6, "post", { title: "잘린 글자 😀 끝" }))}\n`);
      const cuts = [0, 10, 95, 96, 97, 103, 104, 105, bytes.length];
      for (const [i, at] of cuts.slice(1).entries()) { b.send(bytes.slice(cuts[i], at)); await Bun.sleep(15); }
      await b.replies(6);
      // 줄바꿈 없이 끝난 줄은 처리하지 않는다.
      b.send(JSON.stringify(rpc(7, "ping")));
      await Bun.sleep(50);
    }, echo);
    expect(ran.out).toContain("잘린 글자 😀 끝");
    expect(ran.out).not.toContain('"id":7');
  }, 20_000);
});

describe("한 덩어리로 온 요청들의 답 차례", () => {
  // 바로 던진 오류, 바로 나오는 답, 서버에 묻지 않고 만드는 도구 답은 끝나는 박자가 다르다. 그 차례까지 SDK 때와 같아야 한다.
  const KINDS: Record<string, (id: number) => object> = {
    ping: id => rpc(id, "ping"), 없음: id => rpc(id, "없음"), 연결: id => rpc(id, "initialize", HELLO), "틀린 연결": id => rpc(id, "initialize", {}),
    "틀린 목록": id => rpc(id, "tools/list", { cursor: 1 }), "틀린 호출": id => rpc(id, "tools/call", { name: 1 }), "틀린 ID": id => tool(id, "post", { operation_id: "x" }), task: id => tool(id, "post", {}, { task: {} }),
  };
  const chunk = (...items: object[]) => items.map(item => `${JSON.stringify(item)}\n`).join("");

  test("두 가지씩 앞뒤로 붙인 모든 짝", async () => {
    const pairs = Object.values(KINDS).flatMap(a => Object.values(KINDS).map(b => [a, b] as const));
    const ran = await both(async b => { for (const [i, [first, second]] of pairs.entries()) { b.send(chunk(first(i * 2), second(i * 2 + 1))); await b.replies(i * 2 + 2); } });
    expect(ran.out.trim().split("\n")).toHaveLength(pairs.length * 2);
    expect(ran.seen).toEqual([]);
  }, 20_000);

  test("모두 한 덩어리로, 같은 id 와 취소를 섞어서", async () => {
    const all = Object.values(KINDS), cancel = (requestId: number) => note("notifications/cancelled", { requestId, reason: "그만" });
    const ran = await both(async b => {
      b.send(chunk(...all.map((make, i) => make(i)))); await b.replies(all.length);
      b.send(chunk(...all.toReversed().map((make, i) => make(i)))); await b.replies(all.length * 2);
      // 같은 덩어리의 취소는 앞선 것에만 듣고, 같은 id 를 다시 썼으면 나중 것에만 듣는다.
      b.send(chunk(...all.flatMap((make, i) => [make(i + 100), cancel(i + 100)]))); await b.sync();
      b.send(chunk(...all.flatMap((make, i) => [cancel(i + 200), make(i + 200)]))); await b.sync();
      b.send(chunk(...all.flatMap(make => [make(300), make(300)]), cancel(300))); await b.sync();
    });
    expect(ran.seen).toEqual([]);
  }, 20_000);
});

describe("잘못된 params 의 오류 글", () => {
  const WRONG = [null, 1, 1.5, "글", true, [], [1], {}, { a: 1 }];
  /** 값 안의 모든 자리를 하나씩 틀린 값으로 바꾸거나 뺀 것들. */
  function mutate(value: unknown): unknown[] {
    const out: unknown[] = [...WRONG];
    if (Array.isArray(value)) for (const [i, item] of value.entries()) for (const changed of mutate(item)) out.push(value.with(i, changed));
    else if (value && typeof value === "object") for (const key of Object.keys(value)) {
      const { [key]: _gone, ...rest } = value as Json;
      out.push(rest);
      for (const changed of mutate((value as Json)[key])) out.push({ ...(value as Json), [key]: changed });
    }
    return out;
  }
  async function compare(method: string, params: unknown): Promise<string> {
    const cases = [undefined, ...mutate(params)];
    const ran = await both(async b => {
      for (const [i, item] of cases.entries()) {
        b.send(rpc(i, method, item));
        if (answers(item)) await b.until(`${i}번째 답: ${JSON.stringify(item)}`, () => new RegExp(`"id":${i}[,}]`).test(b.out.slice(-20_000)));
        else await b.sync();
      }
    }, echo, { IAMCEO_CONNECT_RETRY_MS: "0" });
    expect(cases.length).toBeGreaterThan(20);
    return ran.out;
  }
  /** 답이 오는 줄인가. params 와 _meta 의 모양이 틀린 줄은 통째로 버려진다. */
  function answers(params: unknown): boolean {
    if (params === undefined) return true;
    if (params === null || typeof params !== "object" || Array.isArray(params)) return false;
    const meta = (params as Json)._meta as Json | undefined;
    if (meta === undefined) return true;
    if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return false;
    const token = meta.progressToken;
    return token === undefined || typeof token === "string" || Number.isSafeInteger(token);
  }

  test("initialize", async () => {
    const out = await compare("initialize", { protocolVersion: "2025-11-25", _meta: { progressToken: 1 },
      capabilities: {
        experimental: { x: {} }, sampling: { context: {}, tools: {} }, elicitation: { form: { applyDefaults: true }, url: {} }, roots: { listChanged: true },
        tasks: { list: {}, cancel: {}, requests: { sampling: { createMessage: {} }, elicitation: { create: {} } } }, extensions: { y: {} },
      },
      clientInfo: { name: "n", title: "t", version: "1", websiteUrl: "w", description: "d", icons: [{ src: "s", mimeType: "m", sizes: ["1x1"], theme: "light" }] } });
    expect(out).toContain('"code":-32603,"message":"[\\n  {\\n    \\"expected\\": \\"object\\",\\n    \\"code\\": \\"invalid_type\\"');
  }, 60_000);
  test("tools/list", async () => { await compare("tools/list", { cursor: "c", _meta: { progressToken: 1 } }); }, 60_000);
  test("tools/call", async () => { await compare("tools/call", { name: "post", arguments: { title: "x" }, task: { ttl: 1 }, _meta: { progressToken: "p" } }); await compare("tools/call", { name: "post", arguments: { title: "x" } }); }, 60_000);
  test("ping", async () => { await compare("ping", { task: { ttl: 1 }, _meta: { progressToken: "p" } }); }, 60_000);
});

describe("도구 호출", () => {
  test("인자: operation_id 검사, wait 의 batch, 특별한 이름의 칸", async () => {
    const id = "0b5b0a53-7f7e-4a55-8a11-5f0a3f1c2d3e";
    const ran = await both(async b => {
      let n = 0;
      for (const args of [undefined, {}, { operation_id: id, title: "a" }, { operation_id: id.toUpperCase() }, { operation_id: "00000000-0000-0000-0000-000000000000" }, { operation_id: "ffffffff-ffff-ffff-ffff-ffffffffffff" }, { operation_id: "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF" },
        { operation_id: id.replace("-4a55", "-9a55") }, { operation_id: id.replace("-8a11", "-7a11") }, { operation_id: `${id}\n` }, { operation_id: ` ${id}` }, { operation_id: "" }, { operation_id: null }, { operation_id: 5 }, { operation_id: [id] },
        { z: 1, 3: 1, a: { operation_id: "x", b: [null, 1.5, "\u2028"] }, constructor: 1 }] as (Json | undefined)[]) { b.send(tool(++n, "post", args)); await b.replies(n); }
      b.send('{"jsonrpc":"2.0","id":90,"method":"tools/call","params":{"name":"post","arguments":{"__proto__":{"x":1},"a":{"__proto__":{"y":1}},"b":1}}}\n');
      await b.replies(++n);
      b.send(tool(91, "wait", { timeout_sec: 1, batch: false }), tool(92, "", {}));
      await b.replies(n + 2);
    });
    expect(ran.out).toContain("operation_id는 UUID여야 합니다");
    expect(ran.seen.some(s => s.body.includes('"name":"wait","args":{"timeout_sec":1,"batch":true}'))).toBe(true);
  }, 20_000);

  test("서버의 답: 오류 표시, 뜻밖의 모양", async () => {
    await both(async b => {
      let n = 0;
      for (const ret of [{ text: "" }, { text: "줄\n바꿈 \u2028 😀 \u0000" }, { text: "x", isError: true }, { text: "x", isError: 0 }, { text: "x", isError: "y" }, { text: "x", more: 1 },
        {}, { text: null }, { text: 5 }, { text: ["x"] }, { text: {} }, { text: true, isError: true }, null, 5, "글", [], { wait: { decisionId: "d_1" } }, { text: "t", wait: { decisionId: "d_1" }, isError: true }, { wait: true }]) {
        b.send(tool(++n, "post", { ret })); await b.replies(n);
      }
    });
  }, 20_000);

  test("서버가 거절하거나 이상한 답을 할 때의 글과 다시 보낸 횟수", async () => {
    const replies: (() => Response)[] = [
      () => Response.json({ error: "x" }, { status: 401 }), () => Response.json({ error: "거절한 까닭" }, { status: 400 }), () => Response.json({}, { status: 404 }), () => Response.json(null, { status: 500 }),
      () => new Response("글", { status: 500 }), () => new Response("<html>", { status: 200 }), () => new Response(null, { status: 204 }), () => Response.json({ error: "s", code: "STARTING" }, { status: 503 }),
      () => Response.json({ error: "s", code: "다른 것" }, { status: 503 }), () => Response.json({ error: 5 }, { status: 409 }), () => Response.json({ error: "" }, { status: 409 }),
    ];
    const at = async (path: string, send: (id: number) => object) => {
      for (const reply of replies) {
        const ran = await both(async b => { b.send(send(1)); await b.replies(1); }, (p) => p === path ? reply() : echo(p, {}, 1, undefined as never), { IAMCEO_CONNECT_RETRY_MS: "0" });
        expect(ran.out.trim().split("\n")).toHaveLength(1);
      }
    };
    await Promise.all([at("/agent/tool", id => tool(id, "post", { title: "x" })), at("/agent/tools", id => rpc(id, "tools/list"))]);
  }, 60_000);

  test("도구 목록이 목록이 아니어도 같은 -32603 으로 답한다", async () => {
    for (const list of [{}, [{ name: "a" }], [null], "글", [{ name: "a", inputSchema: null }]]) await both(async b => { b.send(rpc(1, "tools/list")); await b.replies(1); }, () => Response.json(list));
  }, 30_000);

  test("서버가 없으면 45초(시험에서는 0.9초) 안에서 같은 ID 로 다시 보내고, 돌아오면 그 답을 준다", async () => {
    const starting = () => Response.json({ error: "s", code: "STARTING" }, { status: 503 });
    const back = await both(async b => { b.send(tool(1, "post", { title: "재시작" })); await b.replies(1); }, (_p, _b, nth) => nth <= 2 ? starting() : Response.json({ text: "한 번만" }));
    expect(back.seen).toHaveLength(3);
    expect(new Set(back.seen.map(s => s.body)).size).toBe(1);
    const gone = await both(async b => { b.send(tool(1, "post", { title: "없음" }), rpc(2, "tools/list")); await b.replies(2); }, starting, { IAMCEO_CONNECT_RETRY_MS: "900" });
    expect(gone.out).toContain("다시 시작하는 중");
    expect(gone.seen.filter(s => s.path === "/agent/tool")).toHaveLength(3);
    const closed = await both(async b => { b.send(tool(1, "post", { title: "없음" })); await b.replies(1); b.send(rpc(2, "tools/list")); await b.replies(2); }, echo, { IAMCEO_URL: "http://127.0.0.1:9///", IAMCEO_CONNECT_RETRY_MS: "0" });
    expect(closed.out).toContain("IAMCEO 서버(http://127.0.0.1:9)에 연결할 수 없습니다");
  }, 30_000);
});

describe("긴 기다림과 취소", () => {
  /** 답이 오지 않는 요청. 끊기면 끝난다. */
  const never = (req: Request) => new Promise<Response>(done => req.signal.addEventListener("abort", () => done(new Response(null, { status: 499 }))));

  test("ask: 롱폴을 되풀이하고 끊기면 2초 뒤 잇는다. progress 는 progressToken 이 있을 때만", async () => {
    const reply: Reply = (path, _body, nth) => path === "/agent/tool" ? Response.json({ text: "등록", wait: { decisionId: "d_1" } })
      : nth === 1 ? Response.json({ done: false }) : nth === 2 ? new Response("{") : Response.json({ done: true, text: "고른 답" });
    const quiet = await both(async b => { b.send(tool(1, "ask", { title: "질문" })); await b.replies(1); }, reply, { IAMCEO_PROGRESS_MS: "300" });
    expect(quiet.out).toBe('{"result":{"content":[{"type":"text","text":"고른 답"}]},"jsonrpc":"2.0","id":1}\n');
    expect(quiet.seen.map(s => s.body)).toEqual(['{"operationId":"<ID1>","name":"ask","args":{"title":"질문"}}', ...Array(3).fill('{"decisionId":"d_1","timeoutMs":50000}')]);
    const loud = await both(async b => { b.send(tool(1, "ask", { title: "질문" }, { _meta: { progressToken: "표" } })); await b.replies(3); }, reply, { IAMCEO_PROGRESS_MS: "900" });
    expect(loud.out).toBe([1, 2].map(n => `{"method":"notifications/progress","params":{"progressToken":"표","progress":${n},"message":"기다리는 중"},"jsonrpc":"2.0"}\n`).join("") + quiet.out);
  }, 30_000);

  test("취소하면 서버로 가던 요청을 끊고 그 요청에는 답하지 않는다. id 0 의 취소는 듣지 않는다", async () => {
    let aborted = 0;
    const reply: Reply = async (path, body, _nth, req) => {
      if (path !== "/agent/tool" || (body.args as Json).title !== "오래") return echo(path, body, 1, req);
      const res = await never(req); aborted++; return res;
    };
    await both(async b => {
      b.send(tool("a", "post", { title: "오래" }, { _meta: { progressToken: 0 } }));
      await b.requests("/agent/tool", 1);
      b.send(note("notifications/cancelled", { requestId: "없는 것", reason: "x" }), note("notifications/cancelled", { requestId: "a", reason: 5 }), note("notifications/cancelled", { requestId: "a", 더: 1 }));
      await b.sync();
      // 같은 id 를 다시 써도 된다.
      b.send(tool("a", "post", { title: "다시" }));
      await b.replies(2);
      // 보내기도 전에 취소한 것은 서버에 가지 않는다.
      b.send(`${JSON.stringify(tool(5, "post", { title: "오래" }))}\n${JSON.stringify(note("notifications/cancelled", { requestId: 5 }))}\n`);
      await b.sync();
      b.send(tool(0, "post", { title: "영" }), note("notifications/cancelled", { requestId: 0 }));
      await b.replies(4);
      await Bun.sleep(100);
    }, reply).then(ran => expect(ran.seen.map(s => JSON.parse(s.body).args.title)).toEqual(["오래", "다시", "영"]));
    expect(aborted).toBe(2);
  }, 20_000);

  test("같은 id 로 두 번 불러 하나를 취소하면 나중 것만 끊고 앞선 것의 답은 나간다", async () => {
    const cut = new Map<string | null, () => void>();
    const ran = await both(async b => {
      b.send(tool(1, "post", { title: "앞" })); await b.requests("/agent/tool", 1);
      b.send(tool(1, "post", { title: "뒤" })); await b.requests("/agent/tool", 2);
      b.send(note("notifications/cancelled", { requestId: 1 })); await b.replies(1);
      await Bun.sleep(100);
    }, async (_path, body, _nth, req) => {
      const title = (body.args as Json).title;
      // 뒤의 것이 끊긴 다음에야 앞의 것에 답한다.
      if (title === "뒤") { const res = await never(req); cut.get(req.headers.get("host"))?.(); return res; }
      await new Promise<void>(done => cut.set(req.headers.get("host"), done));
      return Response.json({ text: "앞의 답" });
    });
    expect(ran.out).toBe('{"result":{"content":[{"type":"text","text":"앞의 답"}]},"jsonrpc":"2.0","id":1}\n');
  }, 20_000);

  test("지원하지 않는 task 에 딸린 요청의 progress 는 보내지 않고 stderr 에만 남긴다", async () => {
    const related = (taskId: string) => ({ _meta: { progressToken: 1, "io.modelcontextprotocol/related-task": { taskId } } });
    const slow: Reply = async () => { await Bun.sleep(1000); return Response.json({ text: "끝" }); };
    // stderr 의 코드 조각과 호출 자리는 파일이 달라 다르다. 글만 견준다.
    const play = (taskId: string) => async (command: string[]) => {
      const { err, ...rest } = await trace(command, async b => { b.send(tool(1, "post", {}, related(taskId))); await b.until("답", () => b.out.includes('"result"')); }, slow, { IAMCEO_PROGRESS_MS: "700" });
      return { ...rest, failed: err.match(/^progress 전송 실패:|^error: .*/gm) };
    };
    const [old, now] = await Promise.all([OLD, NOW].map(play("t")));
    expect(now).toEqual(old!);
    expect(now!.out.trim().split("\n")).toHaveLength(1);
    expect(now!.failed!.join("")).toContain("Cannot enqueue task message");
    // 빈 이름은 딸린 task 가 없는 것과 같다.
    const [oldEmpty, nowEmpty] = await Promise.all([OLD, NOW].map(play("")));
    expect(nowEmpty).toEqual(oldEmpty!);
    expect(nowEmpty!.out).toContain("notifications/progress");
  }, 20_000);

  test("여러 호출을 한꺼번에 받아 끝나는 차례로 답한다", async () => {
    const ran = await both(async b => {
      for (const [id, ms] of [[1, 300], [2, 30], [3, 150]] as const) b.send(tool(id, "post", { ms }));
      await b.replies(3);
    }, async (_path, body) => { await Bun.sleep(Number((body.args as Json).ms)); return Response.json({ text: "끝" }); });
    expect(ran.out.trim().split("\n").map(line => JSON.parse(line).id)).toEqual([2, 3, 1]);
  }, 20_000);
});

describe("끝나는 때", () => {
  test("기다리는 중에 stdin 이 닫히면 0 으로 바로 끝난다", async () => {
    const ran = await both(async b => {
      b.send(tool(1, "ask", { title: "질문" }, { _meta: { progressToken: 1 } }));
      await b.requests("/agent/ask/wait", 1);
      const from = Date.now();
      b.proc.stdin.end();
      await b.exit();
      expect(Date.now() - from).toBeLessThan(2000);
    }, async (path) => { if (path === "/agent/tool") return Response.json({ wait: { decisionId: "d_1" } }); await Bun.sleep(4000); return Response.json({ done: false }); });
    expect(ran).toMatchObject({ code: 0, out: "", err: "" });
  }, 20_000);

  test("주소나 열쇠가 없으면 stderr 로 알리고 1", async () => {
    for (const env of [{ IAMCEO_URL: undefined }, { IAMCEO_TOKEN: undefined }, { IAMCEO_TOKEN: "" }]) {
      const ran = await both(async b => { await b.exit(); }, echo, { ...env, IAMCEO_LANG: "ko" });
      expect(ran).toMatchObject({ code: 1, out: "", err: "IAMCEO_URL 과 IAMCEO_TOKEN 이 필요합니다. iamceo join 이 알려 주는 명령으로 등록하세요.\n" });
      // 0.5.0: 영어 터미널에는 영어로 알린다(0.3.5 의 도우미는 한국어뿐이었다).
      const english = await trace(NOW, async b => { await b.exit(); }, echo, { ...env, IAMCEO_LANG: "en" });
      expect(english).toMatchObject({ code: 1, out: "", err: "IAMCEO_URL and IAMCEO_TOKEN are required. Register with the command that iamceo join prints.\n" });
    }
  }, 20_000);

  test("10MB 까지의 줄은 받고, 넘으면 말없이 끝낸다", async () => {
    const big = await both(async b => { b.send(tool(1, "post", { title: "가".repeat(1_000_000) })); await b.replies(1); });
    expect(big.out.length).toBeGreaterThan(1_000_000);
    const over = await both(async b => {
      b.send(tool(1, "ask", { title: "오래" }));
      await b.requests("/agent/tool", 1);
      try { b.send("x".repeat(10 * 1024 * 1024 + 1)); } catch { /* 이미 닫혔다 */ }
      await b.exit(3000);
    }, async () => { await Bun.sleep(1000); return Response.json({ text: "늦은 답" }); });
    expect(over).toMatchObject({ code: 0, out: "", err: "" });
  }, 40_000);

  test("CLI 가 stdout 을 닫으면 다음 답을 쓰다가 EPIPE 로 끝난다", async () => {
    const ran = await both(async b => {
      b.send(rpc(1, "ping")); await b.replies(1);
      await b.stopReading();
      b.send(rpc(2, "ping"));
      await Bun.sleep(100);
      try { b.send(rpc(3, "ping")); } catch { /* 이미 끝났다 */ }
      await Bun.sleep(100);
    });
    expect(ran.code).toBe(1);
    expect(ran.err).toContain("EPIPE");
  }, 20_000);
});

describe("띄우는 길과 무게", () => {
  /** 떠보기, 연결, 목록, 호출, 기다림, 틀린 줄, stdin 닫기를 한 번에 거친다. */
  const walk = async (b: Bridge) => {
    b.send(rpc("p", "server/discover", {})); await b.replies(1);
    b.send(rpc(0, "initialize", HELLO)); await b.replies(2);
    b.send(note("notifications/initialized"), rpc(1, "tools/list")); await b.replies(3);
    b.send(tool(2, "post", { title: "가" })); await b.replies(4);
    b.send(tool(3, "ask", { ret: { text: "등록", wait: { decisionId: "d_1" } } })); await b.replies(5);
    b.send(tool(4, "post", { ret: {} })); await b.replies(6);
    b.send("{깨진 줄\n", rpc(5, "tools/call", {})); await b.replies(7);
  };

  test("서버가 실제로 적는 명령(bin/iamceo.ts mcp)으로 띄워도 같다", async () => {
    await both(walk, echo, {}, [process.execPath, join(ROOT, "bin", "iamceo.ts"), "mcp"]);
  }, 20_000);

  test("package.json 의 build 명령으로 묶은 실행 파일도 같다", async () => {
    const pkg = (await import("../package.json")).default;
    const binary = join(runtime.paths.bin, "iamceo-built");
    const args = pkg.scripts.build.split(" ");
    expect(args.splice(-2)).toEqual(["--outfile", "dist/iamceo"]);
    // 도우미만 따로 읽히게 나눠 담는다. 나누지 않으면 서버 코드까지 읽어 세션마다 12MB 를 더 쓴다.
    for (const place of [pkg.scripts.build, ...await Promise.all(["build-native.ts", "build-release.ts", "check.sh"].map(name => Bun.file(join(ROOT, "scripts", name)).text()))]) {
      for (const line of place.split("\n").filter(line => line.includes("--compile") && line.includes("bin/iamceo.ts"))) expect(line).toContain("--splitting");
    }
    const build = Bun.spawnSync([process.execPath, ...args.slice(1), "--outfile", binary], { cwd: ROOT, stdout: "ignore", stderr: "pipe" });
    expect(build.exitCode, build.stderr.toString()).toBe(0);
    await both(walk, echo, {}, [binary, "mcp"]);
  }, 60_000);

  test("도우미가 불러오는 파일은 셋뿐이다(서버 코드·MCP SDK·zod 를 다시 끌어오지 않게)", async () => {
    const built = await Bun.build({ entrypoints: [join(ROOT, "bin", "mcp-bridge.ts")], target: "bun", metafile: true });
    expect(Object.keys(built.metafile!.inputs).map(path => path.split("/").slice(-2).join("/")).sort()).toEqual(["bin/mcp-bridge.ts", "bin/mcp-stdio.ts", expect.stringMatching(/package\.json$/)]);
  });
});
