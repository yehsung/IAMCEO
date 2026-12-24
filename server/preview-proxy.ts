// 0.4.0(S10): 미리 보기 문. 앱의 웹 화면이 이 Mac 에서 켜 둔 화면(runs.ts)을 여는 HTTP CONNECT 프록시다. 이 서버와 다른 포트에서 듣는다.
//
// 지키는 것
// - loopback 과 확인된 Tailscale 주소에서만 듣는다. 설정에 LAN 주소나 0.0.0.0 이 있어도 LAN 에는 열지 않는다.
// - CONNECT 만 받는다. 표(접속 코드로 확인된 기기에만 준다)의 이름·암호가 맞고, 대상이 그 표의 host:port 와 글자까지 같고, 그 프로그램이 지금도 그 포트를 혼자 듣고 있을 때만 잇는다.
//   실제로 잇는 곳은 늘 이 Mac 의 loopback 이다. 표에 적힌 이름은 어디로도 풀지 않는다.
// - 이 서버·이 문의 포트로는 절대 잇지 않는다.
// - 기기를 끊거나 접속 코드를 바꾸거나 프로그램이 꺼지거나 12시간이 지나면 표를 버리고 열린 연결도 닫는다. 표는 메모리에만 있다.
// - 주소·암호·내용은 기록하지 않는다.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { PreviewTicket } from "../shared/types.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { isTailscaleV4, isTailscaleV6 } from "./config.ts";
import { safeEqual } from "./devices.ts";
import { RUN_LIMITS, type PreviewTarget } from "./runs.ts";
import { ApiError } from "./store.ts";

export const PREVIEW_LIMITS = { ticketMs: 12 * 3_600_000, perTicket: 64, total: 256, tickets: 64, helloMs: 10_000 } as const;
const PORT_TRIES = 20;

export interface PreviewRuns { previewTarget(id: string): Promise<PreviewTarget | null>; used(id: string): void }
export interface PreviewDoorDeps {
  runs: PreviewRuns;
  /** 이 서버의 포트. 문은 그다음 번호부터 찾는다. */
  serverPort: () => number;
  /** 들을 주소: loopback 과 확인된 Tailscale 주소만. */
  hosts: () => readonly string[];
  /** 켠 프로젝트가 있는가. 없으면 문을 닫아 둔다. */
  wanted: () => boolean;
  now?: () => number;
}
interface Ticket { runId: string; deviceId: string | undefined; user: string; password: string; names: ReadonlySet<string>; expiresAt: number;
  /** 앱 쪽 연결 → 프로그램 쪽 연결. 앱 쪽 하나를 연결 하나로 센다. */
  sockets: Map<Duplex, Duplex | null> }
interface Door { host: string; server: Server }

/** 이 문이 들어도 되는 주소인가. */
export function previewHost(host: string): boolean { return host === "127.0.0.1" || host === "::1" || isTailscaleV4(host) || isTailscaleV6(host); }
/** 받아도 되는 상대인가. Tailscale 대역은 그 주소에서 들은 연결만. */
function peerAllowed(peer: string | undefined, local: string | undefined): boolean {
  const plain = (ip: string | undefined) => (ip ?? "").toLowerCase().replace(/^::ffff:/, "");
  const from = plain(peer), at = plain(local);
  if (from === "::1" || /^127\./.test(from)) return true;
  return (isTailscaleV4(from) || isTailscaleV6(from)) && (isTailscaleV4(at) || isTailscaleV6(at));
}

/** 같은 프로그램은 늘 같은 이름이라 화면의 로그인·저장 값이 이어지고, 다른 프로그램과는 섞이지 않는다. */
export function previewNames(runId: string): { host: string; address: string } {
  const hash = createHash("sha256").update(`iamceo-preview:${runId}`).digest();
  // *.localhost 를 프록시로 보내지 않는 기기를 위한 다른 이름. 문 밖에서는 아무 데도 가지 않게 사설 주소를 쓴다(0 과 255 는 피한다).
  return { host: `r${hash.subarray(0, 8).toString("hex")}.localhost`, address: `10.${hash[8]! % 254 + 1}.${hash[9]! % 254 + 1}.${hash[10]! % 254 + 1}` };
}

export class PreviewDoor {
  private readonly tickets = new Map<string, Ticket>();
  private readonly now: () => number;
  private doors: Door[] = [];
  private port = 0;
  private syncing: Promise<void> | null = null;
  private again = false;
  private closed = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private readonly deps: PreviewDoorDeps) { this.now = deps.now ?? Date.now; }

  /** 열려고 했는데 한 주소에도 열지 못했다(능력 값 preview 가 false 가 되는 까닭). 여는 중은 아니다. */
  failed = false;
  get open(): boolean { return this.doors.length > 0; }
  get proxyPort(): number { return this.port; }
  get hosts(): string[] { return this.doors.map(door => door.host); }

  /** 들어야 할 주소와 지금 듣는 주소를 맞춘다. 켤 때, 주소가 바뀔 때, 기능을 켜고 끌 때 부른다. */
  sync(): Promise<void> {
    if (this.syncing) { this.again = true; return this.syncing; }
    return this.syncing = (async () => { do { this.again = false; await this.match(); } while (this.again && !this.closed); this.failed = !this.closed && this.deps.wanted() && !this.open; })().finally(() => { this.syncing = null; });
  }

  private async match(): Promise<void> {
    const want = this.closed || !this.deps.wanted() ? [] : [...new Set(this.deps.hosts().filter(previewHost))];
    for (const door of this.doors.filter(door => !want.includes(door.host))) { this.doors = this.doors.filter(other => other !== door); door.server.close(); }
    if (!want.length) { this.drop(() => true); this.port = 0; return; }
    const missing = want.filter(host => !this.doors.some(door => door.host === host));
    if (!missing.length) return;
    if (this.port) { for (const host of missing) { const server = await this.listen(host, this.port); if (server) this.doors.push({ host, server }); } return; }
    // 모든 주소가 같은 번호를 쓴다: 앱은 서버에 닿는 주소에 이 번호만 바꿔 붙인다.
    for (let port = this.deps.serverPort() + 1, tries = 0; tries < PORT_TRIES && port < 65_535; port++, tries++) {
      if (port >= RUN_LIMITS.portFrom && port <= RUN_LIMITS.portTo) port = RUN_LIMITS.portTo + 1;
      const first = await this.listen(missing[0]!, port);
      if (!first) continue;
      this.port = port;
      this.doors.push({ host: missing[0]!, server: first });
      for (const host of missing.slice(1)) { const server = await this.listen(host, port); if (server) this.doors.push({ host, server }); }
      return;
    }
  }

  private async listen(host: string, port: number): Promise<Server | null> {
    const server = createServer({ maxHeaderSize: 8 * 1024 }, (_req, res) => { res.writeHead(405, { Connection: "close", "Content-Length": "0" }).end(); });
    server.maxConnections = PREVIEW_LIMITS.total + 32;
    server.on("connection", socket => {
      // 아무 말 없이 붙어만 있는 연결은 끊는다. CONNECT 를 받으면 푼다.
      const timer = setTimeout(() => socket.destroy(), PREVIEW_LIMITS.helloMs);
      timer.unref?.();
      hello.set(socket, timer);
      socket.once("close", () => clearTimeout(timer));
      socket.on("error", () => undefined);
    });
    server.on("connect", (req, socket, head) => { void this.connect(req, socket as Socket, head).catch(() => socket.destroy()); });
    server.on("clientError", (_error, socket) => socket.destroy());
    return new Promise(done => {
      server.once("error", () => done(null));
      server.listen({ host, port, exclusive: true }, () => { server.on("error", () => undefined); server.unref(); done(server); });
    });
  }

  // ---- 표 ----
  /**
   * 그 프로그램만 여는 표를 준다. 부르는 쪽(routes/programs.ts)이 접속 코드를 확인했다. still 은 재는 사이에 그 자격이 끊기지 않았는지 다시 본다.
   * arrived 는 요청이 들어온 주소다: 문이 열리지 않은 주소(LAN)로 붙은 앱에는 표를 주지 않는다.
   */
  async issue(runId: string, deviceId: string | undefined, arrived: string, still: () => boolean): Promise<PreviewTicket> {
    const refuse = () => new ApiError(409, ERROR_CODES.preview_unavailable.ko, "preview_unavailable");
    await this.sync();
    if (!this.open || !this.reaches(arrived)) throw refuse();
    const target = await this.deps.runs.previewTarget(runId);
    if (!target || !this.portAllowed(target.port)) throw refuse();
    if (!still()) throw new ApiError(401, ERROR_CODES.auth_changed.ko, "auth_changed");
    if (!this.open) throw refuse();
    this.sweep();
    const { host, address } = previewNames(runId), expiresAt = this.now() + PREVIEW_LIMITS.ticketMs;
    const ticket: Ticket = { runId, deviceId, user: randomBytes(12).toString("hex"), password: randomBytes(32).toString("base64url"), names: new Set([`${host}:${target.port}`, `${address}:${target.port}`]), expiresAt, sockets: new Map() };
    while (this.tickets.size >= PREVIEW_LIMITS.tickets) this.discard(this.tickets.values().next().value!);
    this.tickets.set(ticket.user, ticket);
    this.timer ??= setInterval(() => this.sweep(), 60_000);
    this.timer.unref?.();
    return { host, address, port: target.port, proxyPort: this.port, username: ticket.user, password: ticket.password, expiresAt: new Date(expiresAt).toISOString() };
  }
  private reaches(host: string): boolean {
    const plain = host.toLowerCase().replace(/^\[|\]$/g, "");
    if (plain === "localhost") return this.hosts.some(h => h === "127.0.0.1" || h === "::1");
    if (/^[\d.]+$|:/.test(plain)) return this.hosts.includes(plain);
    // 이름이면 Tailscale 의 기기 이름으로 본다. 어느 주소로 풀리는지 모르므로 문이 Tailscale 주소에서도 듣고 있을 때만 준다. .local 은 늘 LAN 이다.
    return !/\.local\.?$/.test(plain) && this.hosts.some(h => isTailscaleV4(h) || isTailscaleV6(h));
  }
  private portAllowed(port: number): boolean { return port !== this.deps.serverPort() && port !== this.port; }

  /** 자격을 잃은 기기의 표를 버린다. deviceId 가 없으면 공용 접속 코드로 받은 표다. */
  drop(belongs: (deviceId: string | undefined) => boolean): void { for (const ticket of [...this.tickets.values()]) if (belongs(ticket.deviceId)) this.discard(ticket); }
  dropRun(runId: string): void { for (const ticket of [...this.tickets.values()]) if (ticket.runId === runId) this.discard(ticket); }
  private discard(ticket: Ticket): void {
    this.tickets.delete(ticket.user);
    for (const [socket, up] of ticket.sockets) { socket.destroy(); up?.destroy(); }
    ticket.sockets.clear();
  }
  private sweep(): void {
    for (const ticket of [...this.tickets.values()]) if (this.now() >= ticket.expiresAt) this.discard(ticket);
    if (!this.tickets.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }
  private valid(ticket: Ticket): boolean { return !this.closed && this.tickets.get(ticket.user) === ticket && this.now() < ticket.expiresAt; }

  // ---- 연결 ----
  private ticketOf(header: string | undefined): Ticket | null {
    const encoded = /^Basic ([A-Za-z0-9+/=]{1,512})$/i.exec(header ?? "")?.[1], [user = "", ...rest] = encoded ? Buffer.from(encoded, "base64").toString("utf8").split(":") : [];
    const ticket = this.tickets.get(user);
    // 모르는 이름도 같은 만큼 견준다.
    const same = safeEqual(rest.join(":"), ticket?.password ?? NO_PASSWORD);
    return ticket && same && this.valid(ticket) ? ticket : null;
  }

  private async connect(req: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    socket.on("error", () => undefined);
    const refuse = (status: string, extra = "") => { socket.end(`HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`); };
    if (!peerAllowed(socket.remoteAddress, socket.localAddress)) { socket.destroy(); return; }
    const ticket = this.ticketOf(req.headers["proxy-authorization"]);
    if (!ticket) { refuse("407 Proxy Authentication Required", "Proxy-Authenticate: Basic realm=\"IAMCEO\"\r\n"); return; }
    const name = req.url ?? "", port = Number(name.slice(name.lastIndexOf(":") + 1));
    if (!ticket.names.has(name) || !this.portAllowed(port)) { refuse("403 Forbidden"); return; }
    const total = [...this.tickets.values()].reduce((sum, t) => sum + t.sockets.size, 0);
    if (ticket.sockets.size >= PREVIEW_LIMITS.perTicket || total >= PREVIEW_LIMITS.total) { refuse("503 Service Unavailable"); return; }
    clearTimeout(hello.get(socket));
    ticket.sockets.set(socket, null);
    socket.once("close", () => ticket.sockets.delete(socket));
    const target = await this.deps.runs.previewTarget(ticket.runId);
    if (!target || target.port !== port) { if (this.valid(ticket)) refuse("502 Bad Gateway"); else socket.destroy(); return; }
    let upstream: Socket | null = null;
    for (const host of target.hosts) if (upstream = await reach(host, port)) break;
    // 잇는 사이에 표가 버려졌거나 앱이 끊었으면 잇지 않는다.
    if (!upstream || !this.valid(ticket) || socket.destroyed) { upstream?.destroy(); if (this.valid(ticket) && !socket.destroyed) refuse("502 Bad Gateway"); else socket.destroy(); return; }
    const up = upstream;
    ticket.sockets.set(socket, up);
    up.on("error", () => socket.destroy());
    up.once("close", () => socket.destroy());
    socket.once("close", () => up.destroy());
    this.deps.runs.used(ticket.runId);
    up.on("data", () => this.deps.runs.used(ticket.runId));
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.drop(() => true);
    await this.sync();
  }
}

const hello = new WeakMap<object, ReturnType<typeof setTimeout>>();
const NO_PASSWORD = randomBytes(32).toString("base64url");

function reach(host: string, port: number): Promise<Socket | null> {
  return new Promise(done => {
    const socket = connect({ host, port, noDelay: true });
    const fail = () => { socket.destroy(); done(null); };
    const timer = setTimeout(fail, 5_000);
    socket.once("error", fail).once("connect", () => { clearTimeout(timer); socket.off("error", fail); done(socket); });
  });
}
