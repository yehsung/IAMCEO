import { join } from "node:path";
import type { ServerWebSocket, Subprocess, Terminal } from "bun";
import { defaultCoreBin, type Config } from "./config.ts";
import type { OrchestratorApi } from "./orchestrator-api.ts";
import { childEnv } from "./runner/env.ts";
import { ApiError, type Store } from "./store.ts";
import type { ErrorCode } from "../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";

export type TerminalMode = "observe" | "control";
export type TerminalSizePolicy = "core" | "fit";
/**
 * authGeneration: 공용 접속 코드로 연 연결의 코드 세대(코드를 바꾸면 닫는다).
 * deviceId(G): 기기 열쇠로 연 연결의 기기. 그 기기를 끊으면 닫고, 공용 코드를 바꿔도 그대로다.
 */
export interface TerminalSocketData { kind: "terminal"; authGeneration: number; deviceId?: string; stream: TerminalStream }
export interface RealtimeSocketData { kind: "realtime"; authGeneration: number; deviceId?: string; protocol: 1 | 2 }
export type SocketData = TerminalSocketData | RealtimeSocketData;
const MAX_BUFFER = 4 * 1024 * 1024;
/** 붙을 때 먼저 받는 지난 줄. 주 화면에 그리는 CLI(Codex 등)에만 있다. 대체 화면을 쓰는 CLI(전체 화면 Claude Code)는 0줄이다(엔진 실측). */
const HISTORY = ["--history", "300"];
/** 붙은 뒤 이만큼 첫 화면이 없으면 닫는다. 앱(0.3.4 포함)은 끊기면 스스로 다시 붙는다. 바쁜 컴퓨터에서 첫 화면이 3.6초까지 걸렸다. */
const FIRST_SCREEN_MS = 10_000;
/** 보는 중 크기가 연달아 바뀔 때 새 첫 화면을 한 번만 받도록 모으는 시간. */
const REPAINT_DEBOUNCE_MS = 150;
/** 앞 화면의 덜 끝난 글을 끊고(CAN) 지난 줄을 비운다. 엔진의 첫 화면은 보이는 화면만 지우고 지난 줄을 다시 보낸다. */
const CLEAR_HISTORY = Buffer.from("\x18\x1b[3J");
/** 지난 내용 보기(purpose=read)가 보낼 수 있는 것: 마우스 휠(SGR 64·65)과 '맨 아래로'(ctrl+End). 나머지는 버린다. */
const READING_INPUT = /\x1b\[<(64|65);\d{1,4};\d{1,4}M|\x1b\[1;5F/g;
const JUMP_TO_BOTTOM = "\x1b[1;5F";
/** 닫을 때 내릴 휠의 한도(약 25KB). ctrl+End 를 모르는 CLI 는 휠로만 내려간다. */
const RETURN_LINES = 2000;
/** 읽는 연결은 출력을 버려 붙을 때의 물음(ESC[c)에 답할 화면이 없다. 답이 없으면 엔진이 첫 입력을 0.6초 붙든다. */
const DEVICE_ATTRIBUTES = "\x1b[?62;22c";
/** 앱이 놓지 않은 읽기를 닫는 시간. 앱은 60초(VoiceOver 는 180초) 동안 손대지 않으면 스스로 끝낸다. */
const READING_IDLE_MS = 200_000;
export interface TerminalStreamsOptions {
  /** How long a dropped control socket may reattach with its lease before the server releases it. */
  orphanLeaseMs?: number;
  /** 지난 내용을 보던 연결이 끊겼을 때. 입력한 것이 없으니 지시 전달을 오래 막지 않는다. */
  readingOrphanLeaseMs?: number;
}

export function terminalSize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const integer = (raw: unknown, fallback: number) => {
    if (raw === null || raw === undefined) return fallback;
    if ((typeof raw !== "number" && typeof raw !== "string") || raw === "" || !Number.isSafeInteger(Number(raw))) {
      throw new ApiError(400, "터미널 크기는 정수여야 합니다", "terminal_size_invalid");
    }
    return Number(raw);
  };
  return { cols: Math.max(40, Math.min(320, integer(cols, 100))), rows: Math.max(10, Math.min(200, integer(rows, 30))) };
}

/** Owns both upgraded sockets and reservations, so concurrent handshakes share limits. */
export class TerminalStreams {
  private readonly streams = new Set<TerminalStream>();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly unsubscribe?: () => void;
  private readonly unsubscribeLease?: () => void;
  private stopped = false;
  private readonly restores = new Map<string, { paneId: string; cols: number; rows: number }>();
  private readonly orphans = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly orphanLeaseMs: number;
  private readonly readingOrphanLeaseMs: number;
  private lastTick = performance.now();
  async restore(memberId: string): Promise<void> {
    const target = this.restores.get(memberId);
    if (!target) return;
    const deadline = performance.now() + 2000;
    do {
      if (this.store.getMember(memberId)?.paneId !== target.paneId) { this.restores.delete(memberId); return; }
      try {
        const remaining = Math.max(1, deadline - performance.now());
        let timer: ReturnType<typeof setTimeout> | undefined;
        const size = await Promise.race([
          this.orch.terminalStreamInfo!(memberId),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Core size check timed out")), remaining); }),
        ]).finally(() => clearTimeout(timer));
        if (size.cols === target.cols && size.rows === target.rows) { this.restores.delete(memberId); return; }
      } catch (error) {
        if (error instanceof ApiError && error.code === "TERMINAL_GONE") { this.restores.delete(memberId); return; }
      }
      await Bun.sleep(25);
    } while (performance.now() < deadline);
    this.restores.delete(memberId);
    try { this.store.appendActivity(memberId, "system", textRef("activity.resize_unconfirmed")); }
    catch { /* member may have been removed */ }
  }
  detached(stream: TerminalStream, reason?: string): void {
    if (reason === "terminal_gone") {
      if (this.restores.get(stream.memberId)?.paneId === stream.paneId) this.restores.delete(stream.memberId);
    } else if (stream.restoreSize) this.restores.set(stream.memberId, { paneId: stream.paneId, ...stream.restoreSize });
    // Only a live control attach can create a restore target. Await detach first;
    // terminal disappearance or the bounded check ends the delivery fence.
    // A crashed app or a lost network never sends the HTTP release. Without this the lease
    // fences this member's deliveries until its five-minute expiry.
    if (reason !== "replaced" && reason !== "lease_ended" && reason !== "terminal_gone" && stream.leaseId && !this.stopped) {
      let seenExpiresAt: number | undefined;
      try { seenExpiresAt = this.orch.terminalStreamLease?.(stream.memberId)?.expiresAt; } catch { /* checked again when due */ }
      this.watchOrphan(stream.memberId, stream.leaseId, seenExpiresAt, stream.reading);
    }
  }
  private watchOrphan(memberId: string, leaseId: string, seenExpiresAt: number | undefined, reading: boolean, attempt = 0): void {
    const grace = reading ? this.readingOrphanLeaseMs : this.orphanLeaseMs;
    clearTimeout(this.orphans.get(memberId));
    const timer = setTimeout(() => {
      this.orphans.delete(memberId);
      void this.releaseOrphanLease(memberId, leaseId, seenExpiresAt, reading).then(outcome => {
        // Release is refused while a session operation runs. Try a few more times before the expiry does it.
        if (outcome === "retry" && attempt < 5 && !this.stopped && !this.orphans.has(memberId)) this.watchOrphan(memberId, leaseId, seenExpiresAt, reading, attempt + 1);
      });
    }, attempt === 0 ? grace : Math.min(grace, 5_000));
    timer.unref();
    this.orphans.set(memberId, timer);
  }
  /** Releases a lease whose control socket never came back. A reattached or otherwise renewed lease is left alone. */
  async releaseOrphanLease(memberId: string, leaseId: string, seenExpiresAt?: number, reading = false): Promise<"released" | "kept" | "retry"> {
    if (this.stopped) return "kept";
    if ([...this.streams].some(s => s.memberId === memberId && s.mode === "control" && s.leaseId === leaseId && !s.closed)) return "kept";
    let lease: ReturnType<NonNullable<OrchestratorApi["terminalStreamLease"]>>;
    try { lease = this.orch.terminalStreamLease?.(memberId) ?? null; } catch { return "retry"; }
    if (!lease || lease.leaseId !== leaseId) return "kept";
    // Renewed since the socket dropped: the holder is alive on another path (HTTP input).
    if (seenExpiresAt !== undefined && lease.expiresAt > seenExpiresAt) return "kept";
    if (!this.orch.terminalControl) return "kept";
    try { await this.orch.terminalControl(memberId, { action: "release", leaseId }); }
    catch { return "retry"; }
    if (!reading) try { this.store.appendActivity(memberId, "system", textRef("activity.control_dropped")); } catch { /* member may have been removed */ }
    return "released";
  }
  constructor(readonly config: Config, readonly store: Store, readonly orch: OrchestratorApi, options: TerminalStreamsOptions = {}) {
    this.orphanLeaseMs = Math.max(1, options.orphanLeaseMs ?? 20_000);
    this.readingOrphanLeaseMs = Math.max(1, options.readingOrphanLeaseMs ?? 3_000);
    this.timer = setInterval(() => {
      // While the loop was blocked no ping could leave and no pong could be read.
      const now = performance.now(), stalled = now - this.lastTick > 3000;
      this.lastTick = now;
      for (const stream of this.streams) stream.check(stalled);
    }, 1000);
    this.timer.unref();
    if ("onTerminalStreamShutdown" in orch) this.unsubscribe = orch.onTerminalStreamShutdown?.(() => this.close());
    if ("onTerminalLeaseEnded" in orch) this.unsubscribeLease = orch.onTerminalLeaseEnded?.(async (memberId, leaseId) => {
      await Promise.all([...this.streams].map(stream => stream.endLease(memberId, leaseId)));
      await this.restore(memberId);
    });
  }
  async prepare(memberId: string, url: URL): Promise<TerminalStream> {
    const mode = url.searchParams.get("mode") ?? "observe";
    if (mode !== "observe" && mode !== "control") throw new ApiError(400, "터미널 연결 방식이 잘못되었습니다", "terminal_mode_invalid");
    const sizePolicy = url.searchParams.get("size") ?? "fit";
    if (sizePolicy !== "core" && sizePolicy !== "fit") throw new ApiError(400, "터미널 크기 정책이 잘못되었습니다", "terminal_size_policy_invalid");
    // 0.4.0: 보기만 하던 앱이 전체 화면 CLI 의 지난 내용을 휠로 넘기는 연결. 터미널 크기를 바꾸지 않는다.
    const purpose = url.searchParams.get("purpose");
    if (purpose !== null && (purpose !== "read" || mode !== "control" || sizePolicy !== "core")) throw new ApiError(400, "터미널 연결 방식이 잘못되었습니다", "terminal_mode_invalid");
    const member = this.store.requireMember(memberId);
    const project = this.store.requireProject(member.projectId);
    if (this.stopped || member.backend !== "core" || !member.paneId || member.origin === "manual" || project.archived || !project.runnerEnabled) {
      throw new ApiError(409, "지금 터미널을 열 수 없습니다", "TERMINAL_REFUSED");
    }
    if (!this.orch.terminalStreamInfo) throw new ApiError(501, "터미널 스트림을 지원하지 않습니다", "terminal_stream_unsupported");
    const size = terminalSize(url.searchParams.get("cols"), url.searchParams.get("rows"));
    const stream = new TerminalStream(this, memberId, member.paneId, mode, size, url.searchParams.get("lease"), sizePolicy, purpose === "read");
    this.streams.add(stream);
    try {
      stream.requireLease(true);
      if (mode === "control") {
        // Only an authenticated current lease holder may replace an orphan.
        await Promise.all([...this.streams].filter(s => s !== stream && s.memberId === memberId && s.mode === "control").map(s => s.replace()));
        stream.requireLease(true);
        if (!stream.reading) this.orch.noteTerminalInputStarted?.(memberId);
      }
      await this.restore(memberId);
      const peers = [...this.streams].filter(s => s.memberId === memberId && s.mode === mode);
      if (this.streams.size > 12 || peers.length > (mode === "observe" ? 3 : 1)) throw new ApiError(429, "열린 터미널이 너무 많습니다", "terminal_stream_limit");
      const currentSize = await this.orch.terminalStreamInfo(memberId);
      if (this.stopped || this.store.requireMember(memberId).paneId !== member.paneId) throw new ApiError(409, "세션이 바뀌었습니다", "TERMINAL_REFUSED");
      stream.requireLease(true);
      if (mode === "observe" || sizePolicy === "core") stream.size = currentSize;
      if (mode === "control") stream.restoreSize = currentSize;
      return stream;
    } catch (error) { this.forget(stream); throw error; }
  }
  refreshObservers(memberId: string): void {
    for (const stream of this.streams) if (stream.memberId === memberId && stream.mode === "observe") void stream.refreshSize();
  }
  forget(stream: TerminalStream): void { this.streams.delete(stream); }
  async close(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    for (const timer of this.orphans.values()) clearTimeout(timer);
    this.orphans.clear();
    this.unsubscribe?.();
    this.unsubscribeLease?.();
    await Promise.all([...this.streams].map(s => s.close("terminal_gone")));
  }
}

export class TerminalStream {
  private ws?: ServerWebSocket<SocketData>;
  private proc?: Subprocess;
  private closing?: Promise<void>;
  private ended = false;
  private started = false;
  private lastRenew = -Infinity;
  private leaseCheckedAt = -Infinity;
  private expiresAt?: number;
  private terminal?: Terminal;
  private ready = false;
  private earlyOutput: Uint8Array[] = [];
  private pendingInput = Buffer.alloc(0);
  private queuedInput: Uint8Array[] = [];
  private inputScheduled = false;
  private sizeCheck = false;
  private sizeFailures = 0;
  private openedAt = 0;
  private repaintTimer?: ReturnType<typeof setTimeout>;
  /** 크기가 바뀐 뒤 새로 띄운 보기. 첫 글이 오면 앞의 것과 바꾼다. */
  private repainting?: Subprocess;
  private readonly retired = new Set<Subprocess>();
  /** 읽기: 앱이 올려 본 줄(맨 아래가 0)과 마지막 휠의 자리. 닫을 때 맨 아래로 돌린다. */
  private wheelAbove = 0;
  private wheelAt = "1;1";
  private wheeled = false;
  private answered = false;
  private lastReadInput = 0;
  restoreSize?: { cols: number; rows: number };
  private lastSizeCheck = 0;
  private lastPong = Date.now();
  private lastPing = Date.now();
  constructor(private readonly owner: TerminalStreams, readonly memberId: string, readonly paneId: string,
    readonly mode: TerminalMode, public size: { cols: number; rows: number }, readonly leaseId: string | null,
    readonly sizePolicy: TerminalSizePolicy = "fit", readonly reading = false) {}
  get closed(): boolean { return this.ended; }

  requireLease(force = false): void {
    if (this.ended) throw new LeaseEnded();
    if (this.mode !== "control") return;
    const now = Date.now();
    if (!force && now >= this.leaseCheckedAt && now - this.leaseCheckedAt < 1000 && this.expiresAt! > now) return;
    const lease = this.owner.orch.terminalStreamLease?.(this.memberId);
    if (!lease || lease.expiresAt <= now || lease.leaseId !== this.leaseId) throw new LeaseEnded();
    this.expiresAt = lease.expiresAt;
    this.leaseCheckedAt = now;
  }
  async endLease(memberId: string, leaseId: string | null): Promise<void> {
    if (this.mode !== "control" || this.memberId !== memberId) return;
    if (leaseId !== null && this.leaseId !== leaseId) return;
    if (leaseId === null && !this.ended) {
      try { this.requireLease(true); return; } catch { /* expired or replaced */ }
    }
    await this.close("lease_ended");
  }
  open(ws: ServerWebSocket<SocketData>): void {
    this.ws = ws;
    this.lastPong = this.lastPing = this.openedAt = this.lastReadInput = Date.now();
    if (this.ended) { ws.close(); return; }
    try {
      this.requireLease(true);
      if (this.mode === "control") {
        this.terminal = new Bun.Terminal({ ...this.size, data: (_terminal, bytes) => this.output(bytes) });
        // Bun 1.3.14 caches raw state by fd even after a PTY closes. A reused
        // fd must clear that cache before setting the new slave raw. No child
        // exists yet, so neither transition exposes a cooked input window.
        this.terminal.setRawMode(false);
        this.terminal.setRawMode(true);
        const { binary, env } = this.core();
        const proc = Bun.spawn([binary, "attach", ...HISTORY, this.paneId], { env, terminal: this.terminal });
        this.proc = proc;
        this.started = true;
        if (!this.reading) this.activity(textRef("activity.control_started"));
        const early = this.earlyOutput; this.earlyOutput = [];
        early.forEach(bytes => this.output(bytes));
        this.watchExit(proc, Promise.resolve());
      } else {
        this.proc = this.spawnObserver();
        this.started = true;
      }
    } catch (error) { this.fail(error); }
  }
  private core(): { binary: string; env: Record<string, string | undefined> } {
    const config = this.owner.config;
    return { binary: config.coreBin || defaultCoreBin(), env: { ...childEnv(), HC_SOCKET: config.coreSocket ?? join(config.home, "run", "core.sock"), HC_SESSION: "iamceo",
      XDG_STATE_HOME: join(config.home, "core-state"), XDG_CONFIG_HOME: join(config.home, "core-config") } };
  }
  private spawnObserver(): Subprocess {
    const { binary, env } = this.core();
    const proc = Bun.spawn([binary, "attach", "--observe", ...HISTORY, this.paneId], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env });
    const output = this.read(proc.stdout, bytes => this.observed(proc, bytes), () => {
      if (!this.ended && this.proc === proc) void this.close("error", "터미널 출력을 읽을 수 없습니다");
    });
    // Drain without retaining or exposing stderr (which can contain secrets).
    void this.read(proc.stderr);
    this.watchExit(proc, output);
    return proc;
  }
  /** 지금 화면을 보내는 프로세스가 끝났을 때만 닫는다. 크기가 바뀌어 물러난 것과 아직 첫 글이 없는 새 것은 연결을 끊지 않는다. */
  private watchExit(proc: Subprocess, output: Promise<void>): void {
    void proc.exited.then(async code => {
      await output;
      this.retired.delete(proc);
      if (this.repainting === proc) this.repainting = undefined;
      if (!this.ended && this.proc === proc) void this.close(code === 0 ? "terminal_gone" : "error", code === 0 ? undefined : "터미널 연결이 끝났습니다");
    }).catch(() => { if (this.proc === proc) void this.close("error", "터미널 연결이 끝났습니다"); });
  }
  private observed(proc: Subprocess, bytes: Uint8Array): void {
    if (this.ended) return; // 닫는 중에 새 보기로 바꾸면 close 가 잡아 둔 앞의 것만 끝나고 새것이 남는다.
    if (proc === this.repainting) {
      const old = this.proc;
      this.proc = proc; this.repainting = undefined;
      if (old) this.retire(old);
      // 한 묶음으로 보낸다. 나누면 0.3.4 앱은 비운 화면의 첫 줄을 보던 자리로 기억해, 위를 보던 사람이 가장 오래된 줄로 튄다.
      this.output(Buffer.concat([CLEAR_HISTORY, bytes]));
      return;
    } else if (this.proc && proc !== this.proc) return; // 물러난 보기의 늦은 글
    this.output(bytes);
  }
  private retire(proc: Subprocess): void {
    if (proc.exitCode !== null) return;
    this.retired.add(proc);
    proc.kill("SIGKILL");
  }
  /**
   * 크기가 바뀌면 CLI 가 다시 그린 글이 크기 알림보다 먼저 온다. 앱은 옛 격자에 그 글을 그리고, CLI 가 쉬는 동안 깨진 채 둔다.
   * 알림 뒤에 엔진의 온전한 첫 화면을 다시 받아 보낸다. 새 화면의 첫 글이 올 때까지는 앞의 보기를 그대로 둔다.
   */
  private repaint(): void {
    clearTimeout(this.repaintTimer);
    this.repaintTimer = setTimeout(() => {
      if (this.ended) return;
      if (this.repainting) { const waiting = this.repainting; this.repainting = undefined; this.retire(waiting); }
      try { this.repainting = this.spawnObserver(); }
      catch { /* 앞의 보기가 이어진다 */ }
    }, REPAINT_DEBOUNCE_MS);
  }
  private async read(pipe: ReadableStream<Uint8Array>, output?: (bytes: Uint8Array) => void, failed?: () => void): Promise<void> {
    const reader = pipe.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        output?.(value);
      }
    }
    catch { failed?.(); }
    finally { reader.releaseLock(); }
  }
  private sendText(event: object): void { this.ws?.send(JSON.stringify(event)); }
  output(bytes: Uint8Array): void {
    if (this.ended || !this.ws || !bytes.length) return;
    if (!this.started) { this.earlyOutput.push(bytes.slice()); return; }
    if (!this.ready) {
      this.ready = true;
      // prepare 가 크기를 읽은 뒤 첫 화면이 오기 전에 크기가 바뀌었을 수 있다. 다음 확인을 앞당긴다.
      this.lastSizeCheck = 0;
      this.sendText({ type: "ready", mode: this.mode, ...this.size, ...(this.mode === "control" ? { expiresAt: this.expiresAt } : {}) });
      if (this.mode === "control") {
        // 읽기 조작권은 짧게 받는다. 연결이 붙었으니 이어 간다.
        if (this.reading) try { this.renew(0); } catch (error) { this.fail(error); return; }
        this.owner.refreshObservers(this.memberId);
        const pending = this.pendingInput; this.pendingInput = Buffer.alloc(0);
        if (pending.length) this.queueInput(pending);
      }
    }
    if (this.reading) { this.answerCore(bytes); return; } // 화면은 앱의 보기 연결이 그린다.
    if (this.ws.getBufferedAmount() > MAX_BUFFER) { void this.close("slow_client"); return; }
    this.ws.sendBinary(bytes);
    if (this.ws.getBufferedAmount() > MAX_BUFFER) void this.close("slow_client");
  }
  private answerCore(bytes: Uint8Array): void {
    if (this.answered || !Buffer.from(bytes).includes("\x1b[c")) return;
    this.answered = true;
    this.terminal?.write(DEVICE_ATTRIBUTES);
  }
  pong(): void { this.lastPong = Date.now(); }
  private fail(error: unknown): void {
    // A renewal can cross the expiry boundary after the preceding lease check.
    let failure = error;
    try { this.requireLease(true); } catch (leaseError) { failure = leaseError; }
    const reason = failure instanceof LeaseEnded ? "lease_ended"
      : failure instanceof ApiError && failure.code === "TERMINAL_GONE" ? "terminal_gone"
      : failure instanceof ApiError && failure.code === "TERMINAL_REFUSED" ? "refused" : "error";
    // code: 거절의 좁은 사유(shared/error-codes.ts). 앱은 문장 대신 이것으로 가른다. 없으면 싣지 않는다.
    const code = reason === "refused" && failure instanceof ApiError ? failure.reason ?? failure.code : undefined;
    void this.close(reason, reason === "refused" && failure instanceof Error ? failure.message : "터미널에 연결할 수 없습니다", code);
  }
  async refreshSize(): Promise<void> {
    if (this.ended || (this.mode !== "observe" && this.sizePolicy !== "core") || this.sizeCheck) return;
    this.sizeCheck = true;
    try {
      const size = await this.owner.orch.terminalStreamInfo!(this.memberId);
      this.sizeFailures = 0;
      if (!this.ended && (size.cols !== this.size.cols || size.rows !== this.size.rows)) {
        this.size = size;
        if (this.mode === "control") this.resizePTY();
        if (this.ready) {
          this.sendText({ type: "resize", ...size });
          if (this.mode === "observe") this.repaint();
        }
      }
    } catch (error) {
      // One failed size check (a slow core call, a brief session operation) must not drop a healthy
      // screen and its scrollback. Only a gone terminal or about ten seconds of failures closes it.
      if ((error instanceof ApiError && error.code === "TERMINAL_GONE") || ++this.sizeFailures >= 5) this.fail(error);
    }
    finally { this.sizeCheck = false; }
  }
  check(stalled = false): void {
    if (this.ended) return;
    try { this.requireLease(true); } catch (error) { this.fail(error); return; }
    if (this.ws) {
      const now = Date.now();
      // A blocked event loop is not client silence: give the peer one ping interval after it resumes.
      if (stalled) { this.lastPong = Math.max(this.lastPong, now - 15_000); if (!this.ready) this.openedAt = now; }
      if (now - this.lastPong >= 30_000) { void this.close("timeout"); return; }
      if (this.started && !this.ready && now - this.openedAt >= FIRST_SCREEN_MS) { void this.close("error", "터미널 화면이 오지 않아 다시 연결합니다"); return; }
      if (this.reading && now - this.lastReadInput >= READING_IDLE_MS) { void this.close("timeout"); return; }
      if (now - this.lastPing >= 15_000) { this.lastPing = now; this.ws.ping(); }
      if (this.ws.getBufferedAmount() > MAX_BUFFER) void this.close("slow_client");
    }
    if (this.started && Date.now() - this.lastSizeCheck >= 2000) {
      this.lastSizeCheck = Date.now();
      // This attach shows the old terminal once the member moved to another one. Control is covered by its lease identity.
      if (this.mode === "observe" && this.owner.store.getMember(this.memberId)?.paneId !== this.paneId) { void this.close("terminal_gone"); return; }
      void this.refreshSize();
    }
  }
  message(message: string | Buffer): void {
    if (this.ended) return;
    if (typeof message === "string") {
      try {
        const event = JSON.parse(message);
        if (event.type === "ping") { this.pong(); this.sendText({ type: "pong" }); }
        if (event.type === "pong") this.pong();
        if (event.type === "activity" && this.mode === "control") {
          this.requireLease();
          // Core leases last five minutes; keep the renewal clock on reconnect.
          this.renew(60_000, this.expiresAt! - 5 * 60_000);
        }
        if (event.type === "resize" && this.mode === "control" && this.sizePolicy === "fit") {
          this.requireLease();
          const size = terminalSize(event.cols, event.rows);
          if (size.cols === this.size.cols && size.rows === this.size.rows) return;
          this.size = size;
          this.resizePTY();
          this.owner.refreshObservers(this.memberId);
        }
      } catch (error) { this.fail(error); }
      return;
    }
    if (this.mode !== "control") return;
    const bytes = this.reading ? this.readingInput(message) : message.filter(byte => byte !== 0x1c);
    if (!bytes.length) return;
    if (!this.ready) {
      try { this.requireLease(); } catch (error) { this.fail(error); return; }
      if (this.pendingInput.length + bytes.length > 4096) { void this.close("error", "입력 준비 버퍼를 초과했습니다"); return; }
      this.pendingInput = Buffer.concat([this.pendingInput, bytes]);
    } else this.queueInput(bytes);
  }
  /** 휠과 '맨 아래로'만 남기고 올려 본 줄을 센다. */
  private readingInput(message: Buffer): Buffer {
    const kept = message.toString("latin1").match(READING_INPUT) ?? [];
    for (const key of kept) {
      if (key === JUMP_TO_BOTTOM) { this.wheelAbove = 0; continue; }
      this.wheeled = true;
      this.wheelAbove = Math.max(0, this.wheelAbove + (key.startsWith("\x1b[<64") ? 1 : -1));
      this.wheelAt = key.slice(6, -1);
    }
    if (kept.length) this.lastReadInput = Date.now();
    return Buffer.from(kept.join(""), "latin1");
  }
  /** 읽던 연결이 어떤 까닭으로 닫혀도 CLI 화면을 맨 아래로 돌린다. 올라간 채 두면 입력칸이 가려져 지시가 들어가지 않는다. */
  private returnToBottom(): void {
    if (!this.reading || !this.wheeled) return;
    this.terminal?.write(`\x1b[<65;${this.wheelAt}M`.repeat(this.wheelAbove ? Math.min(this.wheelAbove + 20, RETURN_LINES) : 0) + JUMP_TO_BOTTOM);
  }
  private resizePTY(): void {
    this.terminal?.resize(this.size.cols, this.size.rows);
    // Pre-created Bun Terminals on macOS need an explicit SIGWINCH.
    if (this.proc?.exitCode === null) this.proc.kill("SIGWINCH");
  }
  private queueInput(bytes: Uint8Array): void {
    this.queuedInput.push(bytes);
    if (this.inputScheduled) return;
    this.inputScheduled = true;
    queueMicrotask(() => { void this.flushInput(); });
  }
  private renew(interval: number, since = -Infinity): void {
    const now = Date.now();
    if (now - Math.max(this.lastRenew, since) < interval) return;
    this.expiresAt = this.owner.orch.renewTerminalStreamLease!(this.memberId, this.leaseId!);
    this.lastRenew = now;
    this.leaseCheckedAt = now;
    this.sendText({ type: "lease", expiresAt: this.expiresAt });
  }
  private async flushInput(): Promise<void> {
    try {
      while (!this.ended && this.queuedInput.length) {
        this.renew(10_000);
        const write = () => {
          if (this.ended) throw new Error("Stream closed");
          this.requireLease();
          const bytes = Buffer.concat(this.queuedInput);
          this.queuedInput = [];
          this.terminal!.write(bytes);
        };
        // 휠은 입력이 아니다: 잰 문맥 사용량을 버리거나 압축을 사람이 끝낸 것으로 보지 않는다. 조작권은 write 가 확인한다.
        if (this.reading) write(); else await this.owner.orch.terminalStreamInput!(this.memberId, write);
      }
    } catch (error) { this.fail(error); }
    finally { this.inputScheduled = false; }
  }
  replace(): Promise<void> {
    try { this.requireLease(true); }
    catch (error) { this.fail(error); return this.close(); }
    return this.close("replaced");
  }
  private activity(text: ServerTextRef): void {
    try { this.owner.store.appendActivity(this.memberId, "system", text); } catch { /* member may have been removed */ }
  }
  close(reason?: string, message?: string, code?: ErrorCode): Promise<void> {
    if (this.closing) return this.closing;
    if (this.ended) return Promise.resolve(); // Bun may synchronously re-enter via websocket.close.
    this.ended = true;
    if (reason) this.sendText({ type: "closed", reason, ...(message ? { message } : {}), ...(code ? { code } : {}) });
    this.ws?.close(1000);
    clearTimeout(this.repaintTimer);
    if (this.started && this.mode === "control" && !this.reading) this.activity(textRef("activity.control_ended"));
    return this.closing = (async () => {
      const proc = this.proc;
      if (proc) {
        if (this.mode === "control" && proc.exitCode === null) {
          try { this.returnToBottom(); this.terminal?.write(new Uint8Array([0x1c])); } catch { /* already exited */ }
          await Promise.race([proc.exited, Bun.sleep(500)]);
        }
        if (proc.exitCode === null) proc.kill("SIGKILL");
        await proc.exited;
      }
      if (this.repainting) this.retire(this.repainting);
      await Promise.all([...this.retired].map(old => old.exited));
      try { this.terminal?.setRawMode(false); } catch { /* master already closed */ }
      this.terminal?.close();
      this.pendingInput = Buffer.alloc(0);
      this.queuedInput = [];
      if (this.started && this.mode === "control") this.owner.detached(this, reason);
      this.owner.forget(this);
      if (this.mode === "control") this.owner.refreshObservers(this.memberId);
    })();
  }
}

class LeaseEnded extends ApiError { constructor() { super(409, "조작권이 없습니다", "TERMINAL_REFUSED"); } }
