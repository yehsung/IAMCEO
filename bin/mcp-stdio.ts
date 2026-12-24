// 표준 입출력으로 도는 작은 MCP 서버 틀. 한 줄이 JSON-RPC 하나다. MCP SDK 와 zod 는 세션마다 20MB 넘게 써서 필요한 것만 직접 다룬다.
// 밖에서 보이는 것은 SDK(1.32.2)로 돌던 때와 글자까지 같다. tests/bridge-parity.test.ts 가 옛 도우미와 나란히 돌려 견준다.
// 예외 하나: 상대가 답을 받기 전에 stdin(소켓)을 닫으면, SDK 는 바로 낼 수 있는 답도 못 쓰고 끝날 때가 많았지만 지금은 그 답이 나간다. 종료 코드는 똑같이 0 이다.

/** 아는 규격 버전. 첫 값이 가장 새 것이고, 모르는 버전을 부르면 이것으로 답한다. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
const MAX_BUFFER = 10 * 1024 * 1024;
const RELATED_TASK = "io.modelcontextprotocol/related-task";

type Obj = Record<string, unknown>;
export interface RequestContext {
  /** 상대가 이 요청을 취소하면 울린다. 취소된 요청에는 답을 보내지 않는다. */
  signal: AbortSignal;
  progressToken?: string | number;
  progress(progress: number, message: string): void;
}
export interface McpHandlers {
  listTools(ctx: RequestContext): Promise<{ tools: unknown[] }>;
  callTool(name: string, args: Obj, ctx: RequestContext): Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;
}

const isObject = (value: unknown): value is Obj => value !== null && typeof value === "object" && !Array.isArray(value);
const isId = (value: unknown): value is string | number => typeof value === "string" || Number.isSafeInteger(value);

// --- params 검사. 오류 글은 zod 가 내던 모양 그대로다. ---
type Path = (string | number)[];
type Shape = (value: unknown, path: Path, issues: Obj[]) => void;

const typeName = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" && !Number.isFinite(value) ? String(value) : typeof value;
const wrongType = (expected: string, value: unknown, path: Path): Obj =>
  ({ expected, code: "invalid_type", path, message: `Invalid input: expected ${expected}, received ${typeName(value)}` });
const primitive = (expected: "string" | "boolean"): Shape => (value, path, issues) => { if (typeof value !== expected) issues.push(wrongType(expected, value, path)); };
const text = primitive("string"), flag = primitive("boolean");
/** 유한한 수. 1e400 처럼 넘친 수는 까닭을 한 칸 더 적는다. */
const number: Shape = (value, path, issues) => {
  if (Number.isFinite(value)) return;
  const issue = wrongType("number", value, path);
  issues.push(typeof value === "number" ? { expected: issue.expected, code: issue.code, received: typeName(value), path, message: issue.message } : issue);
};
const optional = (shape: Shape): Shape => (value, path, issues) => { if (value !== undefined) shape(value, path, issues); };
const object = (fields: Record<string, Shape>): Shape => (value, path, issues) => {
  if (!isObject(value)) issues.push(wrongType("object", value, path));
  else for (const [key, shape] of Object.entries(fields)) shape(value[key], [...path, key], issues);
};
const record = (item: Shape = () => {}): Shape => (value, path, issues) => {
  if (!isObject(value)) issues.push(wrongType("record", value, path));
  else for (const key of Object.keys(value)) if (key !== "__proto__") item(value[key], [...path, key], issues);
};
const list = (item: Shape): Shape => (value, path, issues) => {
  if (!Array.isArray(value)) issues.push(wrongType("array", value, path));
  else for (const [i, one] of value.entries()) item(one, [...path, i], issues);
};
const oneOf = (values: string[]): Shape => (value, path, issues) => {
  if (!values.includes(value as string)) issues.push({ code: "invalid_value", values, path, message: `Invalid option: expected one of ${values.map(v => JSON.stringify(v)).join("|")}` });
};
/** 객체나 배열이면 된다. */
const structure: Shape = (value, path, issues) => { if (value === null || typeof value !== "object") issues.push({ code: "custom", path, message: "Invalid input" }); };
const objectAndRecord = (fields: Record<string, Shape>): Shape => (value, path, issues) => { object(fields)(value, path, issues); record()(value, path, issues); };

const INITIALIZE = object({
  protocolVersion: text,
  capabilities: object({
    experimental: optional(record(structure)),
    sampling: optional(object({ context: optional(structure), tools: optional(structure) })),
    elicitation: optional(objectAndRecord({ form: optional(objectAndRecord({ applyDefaults: optional(flag) })), url: optional(structure) })),
    roots: optional(object({ listChanged: optional(flag) })),
    tasks: optional(object({
      list: optional(structure), cancel: optional(structure),
      requests: optional(object({ sampling: optional(object({ createMessage: optional(structure) })), elicitation: optional(object({ create: optional(structure) })) })),
    })),
    extensions: optional(record(structure)),
  }),
  clientInfo: object({
    name: text, title: optional(text),
    icons: optional(list(object({ src: text, mimeType: optional(text), sizes: optional(list(text)), theme: optional(oneOf(["light", "dark"])) }))),
    version: text, websiteUrl: optional(text), description: optional(text),
  }),
});
const LIST_TOOLS = optional(object({ cursor: optional(text) }));
const CALL_TOOL = object({ task: optional(object({ ttl: optional(number) })), name: text, arguments: optional(record()) });

function check(shape: Shape, params: unknown): void {
  const issues: Obj[] = [];
  shape(params, ["params"], issues);
  if (issues.length) throw new Error(JSON.stringify(issues, null, 2));
}

/** 도구의 답에 글이 없을 때(서버가 약속과 다른 것을 돌려줬을 때). SDK 는 답이 될 수 있는 다섯 가지와 하나씩 견준 결과를 모두 적었다. */
function checkResult(content: { text: unknown }[]): void {
  const issues = content.flatMap(({ text }, i) => {
    if (typeof text === "string") return [];
    const missing = (key: string) => wrongType("string", undefined, [key]);
    const kind = (type: string) => ({ code: "invalid_value", values: [type], path: ["type"], message: `Invalid input: expected ${JSON.stringify(type)}` });
    const union = (errors: Obj[][], path: Path) => ({ code: "invalid_union", errors, path, message: "Invalid input" });
    const noResource = [wrongType("object", undefined, [])];
    return [union([
      [wrongType("string", text, ["text"])],
      [kind("image"), missing("data"), missing("mimeType")],
      [kind("audio"), missing("data"), missing("mimeType")],
      [missing("name"), missing("uri"), kind("resource_link")],
      [kind("resource"), union([noResource, noResource], ["resource"])],
    ], ["content", i])];
  });
  if (issues.length) throw Object.assign(new Error(`MCP error -32602: Invalid tools/call result: ${JSON.stringify(issues, null, 2)}`), { code: -32602 });
}

/** 요청이나 알림의 봉투가 규격에 맞는가. 다른 칸이 섞여 있어도 안 된다. 틀린 줄에는 답하지 않는다. */
function validEnvelope(message: unknown): message is Obj & { method: string; params?: Obj } {
  if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return false;
  if (Object.keys(message).some(key => key !== "jsonrpc" && key !== "id" && key !== "method" && key !== "params")) return false;
  if (Object.hasOwn(message, "id") && !isId(message.id)) return false;
  const { params } = message;
  if (params === undefined) return true;
  if (!isObject(params)) return false;
  const meta = params._meta;
  if (meta === undefined) return true;
  if (!isObject(meta) || (meta.progressToken !== undefined && !isId(meta.progressToken))) return false;
  const related = meta[RELATED_TASK];
  return related === undefined || (isObject(related) && typeof related.taskId === "string");
}

/** 표준 입력을 읽기 시작한다. 표준 출력에는 JSON-RPC 줄만 쓴다. */
export function serveStdio(serverInfo: { name: string; version: string }, handlers: McpHandlers): void {
  const running = new Map<unknown, AbortController>();
  let reading = true;
  const send = (message: object) => { process.stdout.write(`${JSON.stringify(message)}\n`); };

  async function callTool(params: Obj, ctx: RequestContext) {
    const { ["__proto__"]: _ignored, ...args } = (params.arguments ?? {}) as Obj;
    const result = await handlers.callTool(params.name as string, args, ctx);
    checkResult(result.content);
    return result;
  }

  // 틀린 params 는 바로 던지고 답은 Promise 로 돌려준다. 한 덩어리로 온 요청들의 답이 SDK 때와 같은 차례로 나가게 하려는 것이다
  // (Promise 를 거친 답은 몇 박자 늦어, 바로 던진 오류가 먼저 나간다).
  const methods = new Map<string, (params: Obj | undefined, ctx: RequestContext) => Promise<unknown>>([
    ["ping", () => Promise.resolve({})],
    ["initialize", params => {
      check(INITIALIZE, params);
      const asked = params!.protocolVersion as string;
      return Promise.resolve({ protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: {} }, serverInfo });
    }],
    ["tools/list", (params, ctx) => { check(LIST_TOOLS, params); return handlers.listTools(ctx); }],
    ["tools/call", (params, ctx) => { check(CALL_TOOL, params); return callTool(params!, ctx); }],
  ]);

  function onRequest(id: unknown, method: string, params: Obj | undefined): void {
    const handler = methods.get(method);
    if (!handler) return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    const abort = new AbortController();
    running.set(id, abort);
    const ctx: RequestContext = {
      signal: abort.signal,
      progressToken: (params?._meta as { progressToken?: string | number } | undefined)?.progressToken,
      progress(progress, message) {
        if (abort.signal.aborted) return;
        // SDK 때처럼, 읽기를 멈춘 뒤이거나 우리가 지원하지 않는 task 에 딸린 요청이면 보내지 않고 까닭만 stderr 에 남긴다.
        const taskId = (params?._meta as Record<string, { taskId: string } | undefined> | undefined)?.[RELATED_TASK]?.taskId;
        const refused = !reading ? "Not connected" : taskId ? "Cannot enqueue task message: taskStore and taskMessageQueue are not configured" : undefined;
        if (refused) console.error("progress 전송 실패:", new Error(refused));
        else send({ method: "notifications/progress", params: { progressToken: ctx.progressToken, progress, message }, jsonrpc: "2.0" });
      },
    };
    // 두 번 넘긴 뒤에 시작한다: 같은 덩어리에 취소가 함께 왔으면 서버로 요청을 보내지 않는다.
    Promise.resolve()
      .then(() => {
        const task = params?.task;
        if (isObject(task) && (task.ttl === undefined || Number.isFinite(task.ttl))) throw new Error(`Server does not support task creation (required for ${method})`);
      })
      .then(() => handler(params, ctx))
      .then(
        result => { if (!abort.signal.aborted) send({ result, jsonrpc: "2.0", id }); },
        (error: { code?: unknown; message?: string; data?: unknown }) => {
          if (abort.signal.aborted) return;
          send({ jsonrpc: "2.0", id, error: { code: Number.isSafeInteger(error.code) ? error.code : -32603, message: error.message ?? "Internal error", ...(error.data !== undefined && { data: error.data }) } });
        },
      )
      .finally(() => { if (running.get(id) === abort) running.delete(id); });
  }

  function onCancel(params: Obj | undefined): void {
    const id = params?.requestId;
    // 0 도 SDK 처럼 듣지 않는다.
    if (!id || !isId(id) || (params.reason !== undefined && typeof params.reason !== "string")) return;
    running.get(id)?.abort(params.reason);
  }

  function onLine(line: string): void {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    if (!validEnvelope(message)) return;
    const { id, method, params } = message;
    if (id !== undefined) onRequest(id, method, params);
    else if (method === "notifications/cancelled") void Promise.resolve().then(() => onCancel(params));
  }

  let buffer: Buffer | undefined;
  function onData(chunk: Buffer): void {
    if ((buffer?.length ?? 0) + chunk.length > MAX_BUFFER) {
      // 줄이 끝없이 길면 그만 읽는다. 하던 요청을 모두 끊고, 남은 일이 없으니 프로세스가 끝난다.
      buffer = undefined;
      reading = false;
      process.stdin.off("data", onData);
      process.stdin.pause();
      for (const abort of running.values()) abort.abort();
      running.clear();
      return;
    }
    buffer = buffer ? Buffer.concat([buffer, chunk]) : chunk;
    for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
      const line = buffer.toString("utf8", 0, end).replace(/\r$/, "");
      buffer = buffer.subarray(end + 1);
      onLine(line);
    }
  }
  process.stdin.on("data", onData);
  process.stdin.on("error", () => {});
}
