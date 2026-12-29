// 0.5.0: 서버 Mac 의 인터넷 연결을 지켜보다가, Wi-Fi 가 나쁘면 껐다 켜서 되살린다.
//
// 까닭: Wi-Fi 가 '연결됨'이고 신호도 강한데 공유기까지 오가는 글이 절반쯤 사라지는 일이 있다. 그 Mac 앞에서 Wi-Fi 를 껐다 켜면 낫지만,
// 밖에서 폰으로 쓰는 대표는 할 수 없다. 드문드문 통하는 탓에 장애 판정(api-outage.ts)도 하루에 수십 번 뒤집혔다.
//
// 가장 중요한 것은 반드시 다시 켜지는 것이다. 끄기와 켜기는 서버와 떨어진 셸 하나(RECONNECT_SCRIPT)가 끝까지 하고, 켜진 것을 확인한 뒤에만
// 표시 파일을 지운다. 표시가 남아 있으면(셸까지 죽었거나 Mac 이 꺼졌다) 서버가 뜰 때와 잴 때마다 다시 켠다. 사람이 꺼 둔 Wi-Fi 에는 표시가 없어 켜지 않는다.
//
// 진짜 명령(systemNetworkCommands)은 bin/iamceo.ts 의 serve 만 붙인다. 시험과 시험 서버에는 이 감시가 아예 없다.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostLink } from "../shared/types.ts";
import type { Store } from "./store.ts";

const ROUTE = ["/sbin/route", "-n", "get", "default"];
const NETWORKSETUP = "/usr/sbin/networksetup";
const PORTS = [NETWORKSETUP, "-listallhardwareports"];
const PING_COUNT = 20;
const pingArgs = (host: string) => ["/sbin/ping", "-n", "-q", "-c", String(PING_COUNT), "-i", "0.2", "-W", "1000", "-t", "12", host];
/**
 * 공유기까지만 가는 ping. 공유기에 바로 보내지 않는다: macOS 는 백그라운드 서비스가 집 안 기기에 보내는 것을 막고(No route to host),
 * 허용을 묻는 창까지 띄운다(12-29 확인). 바깥 주소로 한 칸만 가게 보내면 공유기가 '여기서 끝났다'고 답하고, 이것은 막지 않는다.
 */
const nearArgs = (host: string) => ["/sbin/ping", "-n", "-m", "1", "-c", String(PING_COUNT), "-i", "0.2", "-W", "1000", "-t", "12", host];
/** 손실을 잴 바깥 주소. 회사가 다른 둘이라 한 곳만 느린 것은 Wi-Fi 탓으로 보지 않는다. */
const LOSS_HOSTS = ["1.1.1.1", "8.8.8.8"] as const;
/** 인터넷이 되는지 볼 곳. 서로 다른 회사의 주소라 한 곳이 막히거나 멈춰도 된다. 하나라도 붙으면 되는 것이다. 붙기만 하고 아무것도 보내지 않는다. */
export const INTERNET_HOSTS = ["1.1.1.1", "8.8.8.8", "www.apple.com"] as const;

const INTERVAL_MS = 60_000;
/** 오가는 것이 이만큼(%) 사라지면 나쁘다. */
export const BAD_LOSS = 20;
/** 나쁘다고 보기까지 이어진 수. */
const BAD_RUN = 3;
/** 좋아졌다고 보기까지 이어진 수. 나쁜 연결도 한 번쯤은 멀쩡하게 재어진다. */
const GOOD_RUN = 2;
/** 이보다 오래 재지 못했으면(Mac 이 잤다) 앞의 것과 이어 세지 않는다. */
const GAP_MS = 5 * 60_000;
/** 이보다 묵은 판정으로는 장애를 붙잡지 않는다. */
const FRESH_MS = 3 * 60_000;
/** 껐다 켠 뒤 IP 를 기다리는 가장 긴 시간. */
const IP_WAIT_MS = 45_000;
/** 껐다 켠 뒤 이 안에 좋아졌으면 그 덕이다. */
const CREDIT_MS = 5 * 60_000;
const MINUTE = 60_000, DAY = 86_400_000;
/** 나아지지 않을 때 다음에 또 해 보기까지(이어진 실패 수로 고른다). 여섯 번 모두 소용없었으면 껐다 켜서 나을 일이 아니다: 하루에 한 번만 해 본다. */
const RETRY_MS = [10 * MINUTE, 10 * MINUTE, 30 * MINUTE, 60 * MINUTE, 60 * MINUTE, 60 * MINUTE, DAY];
const DAILY_MAX = 6;
/** 표시가 남아 있을 때 다시 켜 보는 간격. 켜는 셸 하나가 도는 시간보다 길다. */
const RESTORE_MS = 3 * MINUTE;
const STATE_KEY = "network_guard";

/**
 * 껐다 켜기. 부른 서버가 죽거나 신호를 받아도 끝까지 간다(부르는 쪽이 새 세션으로 띄우고, 여기서 신호를 무시한다).
 * 디스크가 가득 차 기록을 못 써도 켜기는 한다: 켜는 명령은 파일에 기대지 않는다. 명령 하나가 멈춰 버려도 20초 뒤 끝내고 다음으로 간다.
 * $1 networksetup, $2 장치, $3 표시 파일, $4 결과 파일, $5 cycle|on, $6 기다림의 1초, $7 멈춘 명령을 재는 1초(둘은 시험이 줄인다)
 */
export const RECONNECT_SCRIPT = `
trap '' HUP INT TERM PIPE
ns=$1 dev=$2 mark=$3 out=$4 mode=$5 unit=$6 beat=$7
limit() {
  "$@" & job=$!
  ( n=0; while [ $n -lt 20 ]; do sleep "$beat"; n=$((n+1)); done; kill -9 $job ) >/dev/null 2>&1 & dog=$!
  wait $job; code=$?
  kill -9 $dog >/dev/null 2>&1
  return $code
}
pause() { n=0; while [ $n -lt "$1" ]; do sleep "$unit"; n=$((n+1)); done; }
turn_on() { limit "$ns" -setairportpower "$dev" on >/dev/null 2>&1; }
if [ "$mode" = cycle ]; then
  said=$(limit "$ns" -setairportpower "$dev" off 2>&1); code=$?
  pause 1
  seen=$(limit "$ns" -getairportpower "$dev" 2>&1)
  ( printf 'off=%s\\nseen=%s\\n%s\\n' "$code" "$seen" "$said" > "$out" ) 2>/dev/null
  pause 2
fi
turn_on
pause 2
turn_on
tries=0
while [ $tries -lt 24 ]; do
  case "$(limit "$ns" -getairportpower "$dev" 2>&1)" in *": On"*) rm -f "$mark"; exit 0;; esac
  pause 5
  turn_on
  tries=$((tries+1))
done
exit 1
`;

export interface NetworkCommands {
  /** 읽기만 하는 명령 하나. 띄우지 못했거나 시간을 넘기면 code 가 null. */
  read(argv: string[], timeoutMs: number): Promise<{ code: number | null; out: string }>;
  /** TCP 로 붙어 보기만 한다. */
  connect(host: string, port: number, timeoutMs: number): Promise<boolean>;
  /** 서버가 죽어도 끝까지 도는 프로세스로 띄운다. 없으면 재기만 하고 Wi-Fi 를 건드리지 않는다. 띄우지 못하면 던진다. */
  detach?(argv: string[]): void;
}

/** 진짜 명령. 부르는 곳은 bin/iamceo.ts 의 serve 하나다. 시험에서는 만들지 못한다. */
export function systemNetworkCommands(mayReconnect: boolean): NetworkCommands {
  if (process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test") throw new Error("시험에서는 진짜 네트워크 명령을 쓰지 않습니다");
  return {
    async read(argv, timeoutMs) {
      if (argv.includes("-setairportpower")) throw new Error("Wi-Fi 를 바꾸는 명령은 여기서 돌리지 않습니다");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" } });
        const late = new Promise<{ code: null; out: string }>(resolve => { timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 이미 끝났다 */ } resolve({ code: null, out: "" }); }, timeoutMs); });
        const done = (async () => { const out = await new Response(child.stdout).text(); return { code: await child.exited, out: out.slice(0, 64 * 1024) }; })();
        return await Promise.race([done, late]);
      } catch { return { code: null, out: "" }; }
      finally { clearTimeout(timer); }
    },
    connect: tcpConnect,
    ...(mayReconnect ? { detach(argv: string[]) {
      Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true, cwd: "/", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" } }).unref();
    } } : {}),
  };
}

export function tcpConnect(hostname: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    let over = false;
    const finish = (ok: boolean) => { if (over) return; over = true; clearTimeout(timer); resolve(ok); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    Bun.connect({ hostname, port, socket: {
      open(socket) { finish(true); socket.end(); },
      data() {}, error() { finish(false); }, connectError() { finish(false); }, close() { finish(false); },
    } }).catch(() => finish(false));
  });
}

// ---- 명령 출력 해석 ----

export function parseRoute(out: string): { dev: string } | null {
  const dev = /^\s*interface:\s*(\S+)/m.exec(out)?.[1];
  return dev ? { dev } : null;
}
/** networksetup -listallhardwareports: 장치 → Wi-Fi 인가. */
export function parsePorts(out: string): Map<string, boolean> {
  const ports = new Map<string, boolean>();
  for (const match of out.matchAll(/^Hardware Port: (.*)\nDevice: (\S+)/gm)) ports.set(match[2]!, /^(?:Wi-?Fi|AirPort)\b/i.test(match[1]!));
  return ports;
}
export function parseLoss(out: string): number | null {
  const value = Number(/([\d.]+)% packet loss/.exec(out)?.[1] ?? NaN);
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}
/** 한 칸짜리 ping 에 공유기가 답하지 않은 몫(%). 한 번도 답하지 않으면 그런 공유기이거나 아예 끊긴 것이라 null. */
export function parseNear(out: string): number | null {
  const replies = out.match(/Time to live exceeded/g)?.length ?? 0;
  return replies ? Math.max(0, Math.round((1 - replies / PING_COUNT) * 1000) / 10) : null;
}
/**
 * Wi-Fi 의 손실. near 는 공유기까지, far 는 바깥 주소마다의 손실이다.
 * 공유기까지 멀쩡하면 바깥이 나빠도 Wi-Fi 탓이 아니다. 공유기는 이런 답을 일부러 드물게 하기도 해서, near 만 나쁘면 믿지 않고 바깥 것과 함께 본다.
 */
export function wifiLoss(near: number | null, far: (number | null)[], online: boolean): number | null {
  if (near !== null && near < BAD_LOSS) return near;
  // 바깥이 ping 을 아예 막는 곳이 있다. 100% 는 셈하지 않는다.
  const seen = far.filter((loss): loss is number => loss !== null && loss < 100);
  if (!seen.length) return online ? null : near;
  const best = Math.min(...seen);
  return near === null ? best : Math.min(near, best);
}
const parseLatency = (out: string): number | null => { const ms = Number(/= [\d.]+\/([\d.]+)\//.exec(out)?.[1] ?? NaN); return Number.isFinite(ms) ? ms : null; };
/** 끄지 못했으면 그 까닭(명령이 남긴 마지막 줄). 껐거나 알 수 없으면 null. */
export function offFailure(result: string): string | null {
  const [off = "", seen = "", ...said] = result.split("\n");
  if (!off.startsWith("off=") || /: Off\b/.test(seen) || off === "off=0" && !/: On\b/.test(seen)) return null;
  return said.map(line => line.replace(/^\*+\s*Error:\s*/i, "").trim()).filter(Boolean).at(-1)?.slice(0, 160) || `networksetup ${off}`;
}

export interface Reading { at: number; kind: HostLink["kind"]; dev: string | null; loss: number | null; latencyMs: number | null; online: boolean }
type Trouble = "bad" | "offline";
/** 한 번 잰 것의 판정. 손실을 재지 못했으면 인터넷이 되는지만 본다. */
export function judge(r: Pick<Reading, "kind" | "loss" | "online">): HostLink["state"] {
  if (r.kind !== "wifi" || r.loss === null || r.loss >= 100) return r.online ? "good" : "offline";
  return r.loss >= BAD_LOSS ? "bad" : r.online ? "good" : "upstream";
}
const troubled = (state: HostLink["state"] | null): state is Trouble => state === "bad" || state === "offline";

interface GuardState {
  state: HostLink["state"] | null; since: string;
  /** 지금 고장이 처음 보인 때. 좋아지면 지운다. */
  badFrom: string | null;
  /** 마지막으로 껐다 켠 장치. */
  dev: string | null;
  /** 좋아지지 않은 채 이어진 껐다 켜기 수와, 하루 안의 껐다 켠 때들. */
  failures: number; attempts: string[];
  lastReconnectAt: string | null; lastReconnectWorked: boolean | null;
  /** 껐다 켜지 못한 것을 마지막으로 알린 때. */
  toldAt: string | null;
}

export interface NetworkGuardOptions {
  store: Pick<Store, "loadApiRecovery" | "saveApiRecovery">;
  /** 표시 파일을 둘 IAMCEO 자료 폴더. */
  home: string;
  commands: NetworkCommands;
  /** 설정 wifiReconnect. */
  enabled: () => boolean;
  /** 나빴다가 좋아졌다. 서버가 껐다 켠 덕이면 나빠진 때와 다시 연결한 때를 준다. */
  recovered: (reconnected: { from: string; to: string } | null) => unknown;
  /** 껐다 켜지 못했다(하루에 한 번만 부른다). */
  failed: (from: string, error: string) => unknown;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class NetworkGuard {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly startedAt: number;
  private readonly marker: string;
  private state: GuardState;
  private last: Reading | null = null;
  /** 같은 갈래(좋음·나쁨·바깥)로 이어진 수와 그 처음. */
  private run = { group: "", count: 0, from: 0 };
  private ports = new Map<string, boolean>();
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private restoredAt = 0;
  private closed = false;

  constructor(private readonly options: NetworkGuardOptions) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); }));
    this.startedAt = this.now();
    this.marker = join(options.home, "wifi-reconnect");
    this.state = { state: null, since: "", badFrom: null, dev: null, failures: 0, attempts: [], lastReconnectAt: null, lastReconnectWorked: null, toldAt: null, ...options.store.loadApiRecovery<Partial<GuardState>>(STATE_KEY) };
  }

  /** 껐다 켜다 만 Wi-Fi 를 켠다. 서버가 뜨자마자, 네트워크를 쓰는 다른 일보다 먼저 부른다. */
  restorePower(): void {
    const { detach } = this.options.commands;
    if (!detach || !existsSync(this.marker) || this.now() - this.restoredAt < RESTORE_MS) return;
    let dev = "";
    try { dev = readFileSync(this.marker, "utf8").trim(); } catch { /* 아래에서 거른다 */ }
    if (!/^[a-z]+\d+$/.test(dev)) return;
    this.restoredAt = this.now();
    try { detach(this.script("on", dev)); console.warn("[network] Wi-Fi를 껐다 켜다 멈춘 표시가 있어 다시 켭니다"); }
    catch (error) { this.restoredAt = 0; console.error("[network] Wi-Fi를 다시 켜지 못했습니다:", (error as Error).message); }
  }

  start(): void {
    if (this.timer || this.closed) return;
    const next = (ms: number) => { this.timer = setTimeout(() => { void this.tick().finally(() => { if (!this.closed) next(INTERVAL_MS); }); }, ms); this.timer.unref?.(); };
    next(5_000);
  }
  /** 껐다 켜는 중이어도 기다리지 않는다. 켜기는 떨어진 셸이 마저 한다. */
  stop(): void { this.closed = true; if (this.timer) clearTimeout(this.timer); }

  link(): HostLink | null {
    if (!this.last || !this.state.state) return null;
    return { kind: this.last.kind, loss: this.last.loss, state: this.state.state, since: this.state.since, lastReconnectAt: this.state.lastReconnectAt,
      lastReconnectWorked: this.state.lastReconnectWorked, autoReconnect: !!this.options.commands.detach && this.options.enabled() };
  }
  /** 지금 Wi-Fi 가 드문드문 통하는가. 막 다시 켠 서버는 앞 서버의 판정을 잠깐 잇는다. 오래 재지 못한 판정은 쓰지 않는다. */
  bad(): boolean { return this.state.state === "bad" && this.now() - (this.last?.at ?? this.startedAt) < FRESH_MS; }

  tick(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.running ??= this.check().catch(error => { if (!this.closed) console.warn("[network] 인터넷 연결을 재지 못했습니다:", (error as Error).message); }).finally(() => { this.running = null; });
  }

  private async check(): Promise<void> {
    this.restorePower();
    const reading = await this.measure();
    if (this.closed) return;
    this.apply(reading);
    if (this.due(reading)) await this.reconnect(reading.dev!);
  }

  private async route(): Promise<{ dev: string } | null> {
    return parseRoute((await this.options.commands.read(ROUTE, 5_000)).out);
  }

  private async measure(): Promise<Reading> {
    const { commands } = this.options, route = await this.route();
    if (route && !this.ports.has(route.dev)) this.ports = parsePorts((await commands.read(PORTS, 10_000)).out);
    const wifi = route ? this.ports.get(route.dev) : undefined;
    const online = Promise.all(INTERNET_HOSTS.map(host => commands.connect(host, 443, 5_000))).then(all => all.some(Boolean));
    const [near = "", ...far] = wifi ? await Promise.all([nearArgs(LOSS_HOSTS[0]), ...LOSS_HOSTS.map(pingArgs)].map(async args => (await commands.read(args, 20_000)).out)) : [];
    const reached = await online, loss = wifi ? wifiLoss(parseNear(near), far.map(parseLoss), reached) : null;
    const reading: Reading = { at: this.now(), kind: wifi === undefined ? "unknown" : wifi ? "wifi" : "wired", dev: route?.dev ?? null, loss, latencyMs: far.map(parseLatency).find(ms => ms !== null) ?? null, online: reached };
    // 쓰던 Wi-Fi 가 아예 끊겼거나, 껐다 켰는데 IP 를 받지 못했다. 경로가 없다고 모르는 연결로 치면 다시 해 보지 못한다.
    // 사람이 꺼 둔 것과는 전원으로 가린다(reconnect).
    const lost = !this.last ? this.state.failures > 0 ? this.state.dev : null : this.last.kind === "wifi" ? this.last.dev : null;
    if (!route && !reading.online && lost) { reading.kind = "wifi"; reading.dev = lost; }
    return reading;
  }

  private apply(reading: Reading, reconnected = false): void {
    const s = this.state, verdict = judge(reading), group = troubled(verdict) ? "trouble" : verdict;
    if (this.run.group !== group || this.last && reading.at - this.last.at > GAP_MS) this.run = { group, count: 0, from: reading.at };
    this.run.count++;
    this.last = reading;
    // 며칠씩 나쁜 채여도 기록을 채우지 않게 처음 셋과 그 뒤 열 번에 한 번만 적는다.
    if (verdict !== "good" && (this.run.count <= BAD_RUN || this.run.count % 10 === 0)) console.warn(`[network] ${verdict} loss=${reading.loss ?? "-"}% latency=${reading.latencyMs ?? "-"}ms internet=${reading.online ? "ok" : "fail"} run=${this.run.count}`);
    if (verdict === "good") {
      if (s.state === "good" || s.state !== null && this.run.count < GOOD_RUN && !reconnected) return;
      const before = s.state, from = s.badFrom, to = s.lastReconnectAt;
      const ours = !!from && !!to && to >= from && reading.at - Date.parse(to) <= CREDIT_MS;
      Object.assign(s, { state: "good", since: new Date(this.run.from).toISOString(), badFrom: null, failures: 0, ...(ours ? { lastReconnectWorked: true } : {}) });
      this.save();
      if (!before) return;
      console.info(`[network] 인터넷 연결이 좋아졌습니다${ours ? "(Wi-Fi를 껐다 켠 뒤)" : ""}`);
      void Promise.resolve(this.options.recovered(ours ? { from, to } : null)).catch(error => console.warn("[network] 되살아난 뒤 처리 실패:", (error as Error).message));
      return;
    }
    if (this.run.count < BAD_RUN || s.state === verdict) return;
    const from = new Date(this.run.from).toISOString();
    if (!(troubled(s.state) && troubled(verdict))) s.since = from;
    s.state = verdict;
    if (troubled(verdict)) s.badFrom ??= from;
    this.save();
    console.warn(verdict === "upstream" ? "[network] 공유기까지는 정상인데 인터넷이 되지 않습니다. Wi-Fi 탓이 아니라 껐다 켜지 않습니다" : `[network] 인터넷 연결이 나쁩니다(${verdict}, ${reading.kind})`);
  }

  /** 지금 껐다 켤 때인가. */
  private due(reading: Reading): boolean {
    const s = this.state, now = this.now();
    if (!this.options.commands.detach || !this.options.enabled() || reading.kind !== "wifi" || !reading.dev) return false;
    if (!troubled(s.state) || this.run.group !== "trouble" || this.run.count < BAD_RUN || existsSync(this.marker)) return false;
    // Mac 의 시계가 뒤로 갔을 때 앞날의 기록에 묶이지 않는다.
    const attempts = s.attempts.map(at => Date.parse(at)).filter(at => at <= now && now - at < DAY);
    return attempts.length < DAILY_MAX && now - (attempts.at(-1) ?? -Infinity) >= RETRY_MS[Math.min(s.failures, RETRY_MS.length - 1)]!;
  }

  private script(mode: "cycle" | "on", dev: string): string[] {
    return ["/bin/sh", "-c", RECONNECT_SCRIPT, "iamceo-wifi", NETWORKSETUP, dev, this.marker, `${this.marker}.log`, mode, "1", "1"];
  }

  private async reconnect(dev: string): Promise<void> {
    const s = this.state, { commands } = this.options;
    // 사람이 꺼 둔 Wi-Fi 는 켜지 않는다. 켜져 있다고 확인될 때만 한다.
    const power = await commands.read([NETWORKSETUP, "-getairportpower", dev], 10_000);
    if (this.closed || !/: On\b/.test(power.out)) return;
    const at = new Date(this.now()).toISOString(), before = s.lastReconnectAt, worked = s.lastReconnectWorked;
    // 먼저 적는다. 도중에 서버가 죽어도 간격과 하루 횟수를 지킨다.
    s.attempts = [...s.attempts.filter(old => this.now() - Date.parse(old) < DAY), at];
    s.failures++;
    s.dev = dev;
    s.lastReconnectAt = at; s.lastReconnectWorked = null;
    this.save();
    const fail = (error: string) => {
      s.lastReconnectAt = before; s.lastReconnectWorked = worked;
      const tell = !s.toldAt || this.now() - Date.parse(s.toldAt) >= DAY;
      if (tell) s.toldAt = at;
      this.save();
      console.error(`[network] Wi-Fi를 껐다 켜지 못했습니다: ${error}`);
      if (tell) this.options.failed(s.badFrom ?? at, error);
    };
    // 표시를 남기지 못하면(디스크가 가득 참) 끄지 않는다. 셸이 죽었을 때 켜 줄 근거가 없다.
    try { rmSync(`${this.marker}.log`, { force: true }); writeFileSync(this.marker, dev, { mode: 0o600, flush: true }); }
    catch (error) { rmSync(this.marker, { force: true }); return fail((error as NodeJS.ErrnoException).code ?? "marker"); }
    console.warn("[network] Wi-Fi가 나빠 껐다 켭니다");
    try { commands.detach!(this.script("cycle", dev)); }
    catch (error) { rmSync(this.marker, { force: true }); return fail((error as Error).message); }
    this.restoredAt = this.now();
    // 셸이 켜진 것을 확인하면 표시를 지운다. 그 뒤 IP(기본 경로)를 기다린다.
    for (const until = this.now() + IP_WAIT_MS; this.now() < until;) {
      await this.sleep(1_000);
      if (this.closed) return;
      if (existsSync(this.marker)) continue;
      if ((await this.route())?.dev === dev) break;
    }
    if (this.closed) return;
    let error: string | null = null;
    try { error = offFailure(readFileSync(`${this.marker}.log`, "utf8")); } catch { /* 기록을 못 썼다. 재어 보면 안다 */ }
    if (error) return fail(error);
    const reading = await this.measure();
    if (this.closed) return;
    this.apply(reading, true);
    if (judge(reading) !== "good") {
      s.lastReconnectWorked = false;
      this.save();
      console.warn("[network] Wi-Fi를 껐다 켰지만 나아지지 않았습니다");
    }
  }

  private save(): void { this.options.store.saveApiRecovery(STATE_KEY, this.state); }
}
