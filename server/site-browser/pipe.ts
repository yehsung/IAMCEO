// 0.4.0: IAMCEO 브라우저를 조종하는 관(--remote-debugging-pipe). 메시지는 JSON 한 덩이와 끝의 0 바이트다.
//
// 지키는 것
// - 비밀 값은 sendSecret 하나로만 간다. 글자로 바꾸지 않고 바이트로 이어 붙여 쓴 뒤 덮는다.
// - `Network.*` 사건에는 사이트로 보낸 비밀번호가 그대로 실려 온다. 글자로 풀지 않고 이름과 번호만 찾은 뒤 덮는다. 풀어야 하는 것은 부른 쪽이 openNetwork 로 고른 것뿐이다.
// - 오류에는 CDP 메서드 이름만 싣는다. 브라우저가 준 오류 글과 화면의 글은 싣지도 적지도 않는다.

export interface PipeIO {
  readable: AsyncIterable<Uint8Array>;
  /** 다 내보낸 뒤에 끝난다. */
  write(bytes: Uint8Array): Promise<void>;
}
/** late 답이 늦음, refused 브라우저가 거절함, gone 관이나 탭이 닫힘, big 답이 너무 커서 버림. */
export type CdpFailure = "late" | "refused" | "gone" | "big";
/** away 는 화면을 맡은 프로세스가 바뀌는 중이라 거절한 것. 곧 다시 하면 된다. */
export class CdpError extends Error { constructor(readonly method: string, readonly why: CdpFailure, readonly away = false) { super(`${method} ${why}`); } }

export interface CdpEvent { method: string; params: any; sessionId?: string }
export interface CdpHooks {
  event(event: CdpEvent): void;
  /** 풀지 않은 Network 사건. */
  network?(name: string, requestId: string, sessionId: string): void;
  /** 서버가 준 답이 4xx·5xx 다. 규칙(CORS)에 막혀 화면이 알지 못하는 답에도 온다. */
  refused?(requestId: string, status: number, sessionId: string): void;
  /** 이 Network 사건은 풀어 event 로 준다(보낸 몸이 실리지 않는 것만 고른다). */
  openNetwork?(name: string, sessionId: string): boolean;
  /** 탭이 되묻는 창을 띄워 멈춰 있는가. 그동안은 늦은 것으로 치지 않는다(PIPE_LIMITS.pausedMs 까지. 넘으면 그 명령만 놓고 탭은 둔다). */
  paused?(sessionId: string): boolean;
  /** 탭에 보낸 명령이 늦었다. 그 탭만 닫는다. */
  stuck?(sessionId: string, method: string): void;
  /** 관이 끊겼거나 브라우저에 보낸 명령이 늦었다. 한 번만 부른다. */
  gone(): void;
}
/** 시험이 바꿔 넣는 시계. */
export interface PipeClock { now(): number; after(ms: number, work: () => void): () => void }
const realClock: PipeClock = { now: Date.now, after: (ms, work) => { const timer = setTimeout(work, ms); return () => clearTimeout(timer); } };

export const PIPE_LIMITS = { message: 64 * 1024 * 1024, tabMs: 20_000, browserMs: 20_000, overslept: 5_000, pausedMs: 5 * 60_000 } as const;
export interface SendOptions { timeoutMs?: number; /** 늦어도 탭을 닫지 않는다(오지 않을 수 있는 답). */ soft?: boolean }

/** 모으는 자리의 처음 크기와, 다 읽은 뒤에도 쥐고 있을 크기. */
const FIRST = 64 * 1024, KEEP = 4 * 1024 * 1024;
const encoder = new TextEncoder(), decoder = new TextDecoder();
const HEAD = encoder.encode('{"method":"Network.');
const latin = (bytes: Uint8Array): string => String.fromCharCode(...bytes);
/** 사건 글 속의 4xx·5xx 번호. 없으면 0. 머리글 속의 따옴표는 \" 로 적혀 있어 섞이지 않는다. */
function errorStatus(bytes: Uint8Array): number {
  const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  for (const mark of ['"statusCode":4', '"statusCode":5']) { const at = all.indexOf(mark); if (at >= 0) return Number(latin(bytes.subarray(at + 13, at + 16))); }
  return 0;
}

interface Wait { method: string; sessionId?: string; raw?: boolean; resolve(value: any): void; reject(error: CdpError): void; cancel(): void }

export class CdpPipe {
  private seq = 0;
  private over = false;
  private readonly waits = new Map<number, Wait>();
  private held = new Uint8Array(FIRST);
  private used = 0;
  /** 너무 큰 메시지를 버리는 중이다. 끝(0 바이트)이 올 때까지 모으지 않는다. */
  private skipping = false;
  constructor(private readonly io: PipeIO, private readonly hooks: CdpHooks, private readonly clock: PipeClock = realClock, private readonly most: number = PIPE_LIMITS.message) {
    void this.read().catch(() => undefined).finally(() => this.end());
  }
  get closed(): boolean { return this.over; }

  // ---- 쓰기 ----
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, options: SendOptions = {}): Promise<any> {
    const { id, answer } = this.expect(method, sessionId, options);
    if (!this.over) this.write(encoder.encode(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`)).catch(() => this.end());
    return answer;
  }
  /** 다리(bridge.ts)가 agent-browser 의 명령을 그대로 넘길 때만 쓴다. 답에서 번호만 뗀 글(`"result":…`이나 `"error":…`, 끝의 } 포함)을 준다: 큰 답을 풀었다 다시 묶지 않는다. 브라우저의 오류 글이 들어 있으니 기록하지 않는다. */
  relay(method: string, params: unknown, sessionId: string | undefined, timeoutMs: number): Promise<string> {
    const { id, answer } = this.expect(method, sessionId, { timeoutMs, soft: true }, true);
    if (!this.over) this.write(encoder.encode(`${JSON.stringify({ id, method, params: params ?? {}, ...(sessionId ? { sessionId } : {}) })}\0`)).catch(() => this.end());
    return answer;
  }
  /**
   * 비밀 값을 화면 하나(to.contextId)에서 도는 우리 함수의 첫 인자로 준다. secret 은 부른 쪽이 지운다. 줄바꿈과 제어 글자는 부르기 전에 걸러져 있어야 한다.
   * '초점이 있는 곳에 치라'(Input.insertText)로 보내지 않는다: 그 순간 초점을 가진 다른 사이트의 틀에 써진다(재 봄).
   */
  async sendSecret(sessionId: string, secret: Uint8Array, to: { contextId: number; code: string; rest: readonly unknown[] }): Promise<any> {
    const { id, answer } = this.expect("Runtime.callFunctionOn", sessionId, {});
    if (this.over) return answer;
    const head = encoder.encode(`{"id":${id},"method":"Runtime.callFunctionOn","sessionId":${JSON.stringify(sessionId)},"params":{"functionDeclaration":${JSON.stringify(to.code)},"executionContextId":${to.contextId},"returnByValue":true,"arguments":[{"value":"`);
    const tail = encoder.encode(`"}${to.rest.map(value => `,{"value":${JSON.stringify(value)}}`).join("")}]}}\0`);
    let extra = 0;
    for (const b of secret) if (b === 0x22 || b === 0x5c) extra++;
    const bytes = new Uint8Array(head.length + secret.length + extra + tail.length);
    bytes.set(head);
    let at = head.length;
    for (const b of secret) { if (b === 0x22 || b === 0x5c) bytes[at++] = 0x5c; bytes[at++] = b; }
    bytes.set(tail, at);
    try { await this.write(bytes); } catch { this.end(); } finally { bytes.fill(0); }
    return answer;
  }
  private async write(bytes: Uint8Array): Promise<void> { await this.io.write(bytes); }

  private expect(method: string, sessionId: string | undefined, options: SendOptions, raw?: boolean): { id: number; answer: Promise<any> } {
    const id = ++this.seq, ms = options.timeoutMs ?? (sessionId ? PIPE_LIMITS.tabMs : PIPE_LIMITS.browserMs);
    const answer = new Promise<any>((resolve, reject) => {
      if (this.over) return reject(new CdpError(method, "gone"));
      let stop = () => {}, again = false, paused = 0;
      const arm = () => {
        const due = this.clock.now() + ms;
        stop = this.clock.after(ms, () => {
          if (!this.waits.has(id)) return;
          // Mac 이 잠들었다 깨면 시간이 한꺼번에 지난다. 한 번 더 기다린다.
          if (!again && this.clock.now() - due > PIPE_LIMITS.overslept) { again = true; return arm(); }
          const asking = !!sessionId && !!this.hooks.paused?.(sessionId);
          if (asking && (paused += ms) < PIPE_LIMITS.pausedMs) return arm();
          this.waits.delete(id);
          reject(new CdpError(method, "late"));
          if (options.soft || asking) return;
          if (sessionId) this.hooks.stuck?.(sessionId, method); else this.end();
        });
      };
      this.waits.set(id, { method, sessionId, raw, resolve, reject, cancel: () => stop() });
      arm();
    });
    // 기다리지 않는 명령의 실패가 서버의 '처리되지 않은 오류'가 되지 않게 한다. 기다리는 쪽에는 그대로 간다.
    answer.catch(() => undefined);
    return { id, answer };
  }

  /** 탭이 닫혔다: 그 탭의 답을 기다리는 것을 모두 놓는다. */
  drop(sessionId: string): void {
    for (const [id, wait] of this.waits) if (wait.sessionId === sessionId) { this.waits.delete(id); wait.cancel(); wait.reject(new CdpError(wait.method, "gone")); }
  }
  end(): void {
    if (this.over) return;
    this.over = true;
    for (const wait of this.waits.values()) { wait.cancel(); wait.reject(new CdpError(wait.method, "gone")); }
    this.waits.clear();
    this.held.fill(0);
    this.hooks.gone();
  }

  // ---- 읽기 ----
  private async read(): Promise<void> {
    for await (let chunk of this.io.readable) {
      if (this.over) { chunk.fill(0); return; }
      if (!this.skipping && this.used + chunk.length > this.most) this.skip(chunk);
      if (this.skipping) {
        const end = chunk.indexOf(0);
        if (end < 0) { chunk.fill(0); continue; }
        this.skipping = false;
        chunk.fill(0, 0, end);
        chunk = chunk.subarray(end + 1);
      }
      if (this.used + chunk.length > this.held.length) {
        const more = new Uint8Array(Math.max(this.held.length * 2, this.used + chunk.length));
        more.set(this.held.subarray(0, this.used));
        this.held.fill(0);
        this.held = more;
      }
      this.held.set(chunk, this.used);
      let from = this.used, start = 0;
      this.used += chunk.length;
      chunk.fill(0);
      for (let end; (end = this.held.subarray(0, this.used).indexOf(0, from)) >= 0; from = start = end + 1) {
        const piece = this.held.subarray(start, end);
        try { this.message(piece); } finally { piece.fill(0); }
        if (this.over) return;
      }
      if (start) {
        this.held.copyWithin(0, start, this.used);
        this.held.fill(0, this.used - start, this.used);
        this.used -= start;
        // 큰 화면을 한 번 읽었다고 그만한 자리를 계속 쥐고 있지 않는다.
        if (this.held.length > KEEP && this.used <= FIRST) { const less = new Uint8Array(FIRST); less.set(this.held.subarray(0, this.used)); this.held = less; }
      }
    }
  }
  /** 화면 하나가 너무 크다고 브라우저를 통째로 끄지 않는다: 그 답 하나만 버리고 기다리던 쪽에 알린다. */
  private skip(chunk: Uint8Array): void {
    const id = Number(/^\{"id":(\d+),/.exec(latin((this.used ? this.held.subarray(0, this.used) : chunk).subarray(0, 40)))?.[1]), wait = this.waits.get(id);
    this.held.fill(0);
    this.held = new Uint8Array(FIRST);
    this.used = 0; this.skipping = true;
    if (wait) { this.waits.delete(id); wait.cancel(); wait.reject(new CdpError(wait.method, "big")); }
  }
  private message(bytes: Uint8Array): void {
    if (bytes.length > HEAD.length && HEAD.every((b, i) => bytes[i] === b)) {
      const front = latin(bytes.subarray(0, 160)), name = /^\{"method":"Network\.(\w+)"/.exec(front)?.[1] ?? "", sessionId = /"sessionId":"([^"\\]+)"\}$/.exec(latin(bytes.subarray(-80)))?.[1];
      if (!sessionId) return;
      // 답의 머리글에는 쿠키가 있다. 풀지 않고 오류 답의 번호만 찾는다.
      if (name === "responseReceivedExtraInfo") { const status = errorStatus(bytes), requestId = /"params":\{"requestId":"([^"\\]+)"/.exec(front)?.[1]; if (status && requestId) this.hooks.refused?.(requestId, status, sessionId); return; }
      if (!this.hooks.openNetwork?.(name, sessionId)) {
        const requestId = /"params":\{"requestId":"([^"\\]+)"/.exec(front)?.[1];
        if (requestId) this.hooks.network?.(name, requestId, sessionId);
        return;
      }
    }
    const text = decoder.decode(bytes), relayed = Number(/^\{"id":(\d+),/.exec(text)?.[1]), raw = this.waits.get(relayed);
    if (raw?.raw) { this.waits.delete(relayed); raw.cancel(); raw.resolve(text.slice(text.indexOf(",") + 1)); return; }
    let got: { id?: number; method?: string; params?: any; sessionId?: string; result?: any; error?: { message?: string } };
    try { got = JSON.parse(text); } catch { return; }
    if (got.id !== undefined) {
      const wait = this.waits.get(got.id);
      if (!wait) return;
      this.waits.delete(got.id);
      wait.cancel();
      if (got.error) wait.reject(new CdpError(wait.method, "refused", got.error.message === "Not attached to an active page")); else wait.resolve(got.result ?? {});
    } else if (got.method) this.hooks.event({ method: got.method, params: got.params ?? {}, ...(got.sessionId ? { sessionId: got.sessionId } : {}) });
  }
}
