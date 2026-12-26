// herdr-core protocol generation 1, plain NDJSON JSON-RPC. Each request has
// its own connection: disconnect/reconnect never replays a mutating request.
import { Socket } from "node:net";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ErrorCode } from "../../shared/error-codes.ts";

export interface CoreStatus { state: string; app?: string; msg?: string; title?: string; kind?: string | null; progress?: number | null }
export interface CoreTerminal {
  cols?: number; rows?: number;
  address: string; argv: string[]; cwd: string; labels: Record<string, string>; state: string;
  status?: CoreStatus | null; records?: Record<string, CoreStatus>; reported?: boolean;
  turn?: number; pid?: number | null; reason?: string | null; exit_code?: number | null;
}
export interface CoreHello { generation: number; version: string; methods: string[]; features: string[] }
export class CoreError extends Error {
  /** reason: 앱이 이 거절을 가를 때 쓰는 코드(shared/error-codes.ts). message 는 사람이 읽는 글이라 동작을 가르지 않는다. */
  constructor(readonly kind: string, message: string, readonly uncertain = false, readonly deliveryEffect: "not_written" | "rejected" | "unknown" = uncertain ? "unknown" : "rejected", readonly causeCode?: string, readonly reason?: ErrorCode) { super(message); this.name = "CoreError"; }
}

/**
 * 소켓 자리에서 아무도 듣지 않아 요청이 닿지 않았다: 소켓이 없거나(ENOENT), 강제로 죽은 엔진이 소켓만 남겼거나(ECONNREFUSED), 소켓이 아닌 파일이 있다(ENOTSOCK).
 * Bun 1.3 은 셋을 모두 ENOENT 로 알리고 1.4 부터 갈라 알린다. 살아 있는 엔진도 오래 멈춰 대기열이 차면 ECONNREFUSED 를 낸다.
 * 그때 'server start' 를 불러도 엔진이 제 잠금(core.lock)을 쥐고 있어 둘이 되지 않고 그 시작만 실패한다(0.1.18 로 확인).
 */
export function coreAbsent(error: unknown): boolean {
  return error instanceof CoreError && error.deliveryEffect === "not_written" && ["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(error.causeCode ?? "");
}

export function coreSocketPath(session = process.env.HC_SESSION || "default"): string {
  if (process.env.HC_SOCKET) return process.env.HC_SOCKET;
  if (!/^[a-zA-Z0-9_.-]+$/.test(session)) throw new CoreError("config", "Invalid herdr-core session name");
  const runtime = process.env.XDG_RUNTIME_DIR || (existsSync(`/run/user/${process.getuid?.()}`) ? `/run/user/${process.getuid?.()}` : null);
  return runtime ? join(runtime, "herdr-core", `${session}.sock`) : join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "herdr-core", session, `${session}.sock`);
}

let nextId = 0;
const MAX_RESPONSE = 16 * 1024 * 1024;
const SLICE_MS = 250, STALL_MS = 100;
export function coreRpc<T>(socketPath: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<T> {
  const id = `iamceo-core-${++nextId}`;
  return new Promise((resolve, reject) => {
    let sent = false;
    let settled = false;
    let bytes = 0;
    let buffer = "";
    const socket = new Socket();
    socket.setEncoding("utf8");
    const finish = (error?: Error, result?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(result as T);
    };
    const fail = (kind: string, message: string, causeCode?: string) => finish(new CoreError(kind, `${method}: ${message}`, sent, sent ? "unknown" : "not_written", causeCode));
    // Count the deadline in time the event loop actually ran. After a stall the expired timer runs before the
    // reply that already arrived, which reported a timeout (and "delivery may have occurred") for an answered request.
    let left = timeoutMs, armed = 0, armedAt = 0, graced = false;
    let timer: ReturnType<typeof setTimeout>;
    const arm = (ms: number) => { armed = ms; armedAt = performance.now(); timer = setTimeout(expire, ms); };
    const expire = () => {
      const stalled = performance.now() - armedAt > armed + STALL_MS;
      left -= armed;
      if (left > 0) return arm(Math.min(left, SLICE_MS));
      // Stalled during the last slice with the request already written: let the pending reply be read once.
      if (sent && stalled && !graced) { graced = true; return arm(SLICE_MS); }
      fail("timeout", `no reply within ${timeoutMs}ms`);
    };
    arm(Math.min(left, SLICE_MS));
    socket.on("connect", () => {
      // Once a write is attempted, transport failure is ambiguous. Never retry it.
      sent = true;
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
    socket.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_RESPONSE) return fail("protocol", "response exceeds 16 MiB");
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let message: { id?: unknown; jsonrpc?: string; result?: T; error?: { message?: string; data?: { kind?: string; hint?: string } } };
        try { message = JSON.parse(line); } catch { return fail("protocol", "invalid JSON response"); }
        if (!message || typeof message !== "object" || Array.isArray(message)) return fail("protocol", "invalid JSON-RPC response");
        if (message.id !== id) continue;
        if (message.jsonrpc !== "2.0") return fail("protocol", "invalid JSON-RPC version");
        if (message.error) {
          const { message: detail, data } = message.error;
          return finish(new CoreError(data?.kind || "rpc", [detail || "core rejected request", data?.hint].filter(Boolean).join(": ")));
        }
        if (!("result" in message)) return fail("protocol", "response has no result");
        return finish(undefined, message.result);
      }
    });
    socket.on("error", (error: NodeJS.ErrnoException) => fail("down", error.message, error.code));
    socket.on("close", () => { if (!settled) fail("closed", "connection closed without a reply"); });
    // Bun may report an unavailable Unix endpoint during connect itself.
    // Install all listeners before initiating that connection.
    try { socket.connect({ path: socketPath }); } catch (error) { fail("down", error instanceof Error ? error.message : String(error)); }
  });
}
