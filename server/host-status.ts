// 0.3.0: '메인 컴퓨터' 상태 카드(GET /api/host). 대표가 밖에서 폰으로 일할 때도 서버 Mac 의 CPU·램·SSD·배터리와 AI 계정 한도를 본다.
//
// 읽기만 한다. 외부 명령(vm_stat·sysctl·pmset)은 하나에 2초까지만 기다리고, 실패하면 그 칸만 null 이다.
// 같은 값을 3초 동안 다시 쓰고(겹친 요청은 한 번 읽은 것을 나눈다), CPU 표본은 요청이 올 때만 뜬다. 상시 타이머를 두지 않는다.
// 서버는 숫자만 준다. 사람이 읽는 글(단위·경고 문장)은 앱이 만든다.
import { cpus, homedir, hostname, loadavg, totalmem, uptime } from "node:os";
import type { CliAccount, HostAccount, HostBattery, HostDisk, HostLink, HostMemory, HostMemoryPressure, HostServerInfo, HostStatus, UsageLimitWindow } from "../shared/types.ts";
import { CLI_PROVIDERS } from "../shared/types.ts";
import type { DiskFacts } from "./doctor.ts";
import { probeDisk } from "./doctor.ts";

/** 같은 값을 다시 주는 시간. 앱은 10초마다 부르고, 여러 기기가 같이 불러도 명령은 3초에 한 번이다. */
export const HOST_STATUS_CACHE_MS = 3_000;
/** 외부 명령 하나의 제한 시간. */
export const HOST_COMMAND_TIMEOUT_MS = 2_000;
/** 앞 CPU 표본이 이보다 묵었으면 그 사이 평균은 '지금'이 아니다. 버리고 짧은 창을 새로 잰다. */
export const CPU_SAMPLE_STALE_MS = 60_000;
/** 앞 표본이 없거나 묵었을 때 새로 잴 창. 외부 명령과 같이 돌아 응답을 거의 늦추지 않는다. */
export const CPU_COLD_WINDOW_MS = 500;

const VM_STAT = ["/usr/bin/vm_stat"];
export const MEMORY_PRESSURE = ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"];
const SWAP = ["/usr/sbin/sysctl", "-n", "vm.swapusage"];
const BATTERY = ["/usr/bin/pmset", "-g", "batt"];

/** 모든 코어를 더한 CPU 시간(밀리초). busy 는 idle 을 뺀 몫. */
export interface CpuTimes { busy: number; total: number }

export interface HostStatusDeps {
  /** 명령 하나를 돌려 표준 출력을 준다. 실패·시간 초과·0 아닌 종료는 null. */
  run: (argv: string[]) => Promise<string | null>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  cpuTimes: () => CpuTimes | null;
  loadavg: () => number[];
  cores: () => number;
  totalMemory: () => number;
  uptimeSec: () => number;
  hostName: () => string;
  /** 지켜볼 볼륨의 경로(홈 폴더). */
  diskPath: string;
  disk: (path: string) => DiskFacts | null;
  /** 서버 자신(판·시작 시각·메모리·DB 크기). */
  server: () => HostServerInfo;
  /** 계정 한도(`/api/usage` 와 같은 수집). */
  limits: () => UsageLimitWindow[];
  limitWindows: () => UsageLimitWindow[];
  /** 서버가 이미 읽어 둔 계정(새로 읽지 않는다). */
  accounts: () => CliAccount[];
  /** 0.5.0: 인터넷 연결(network-guard.ts 가 이미 재 둔 값). 지켜보지 않는 서버에는 없다. */
  link?: () => HostLink | null;
}

// ---- 명령 출력 해석(고정 예시로 시험한다) ----

/** vm_stat 출력: 쪽 크기와 '이름: 쪽 수.' 줄들. 머리줄의 쪽 크기가 없으면 null. 이름은 소문자로, 따옴표를 뗀다. */
export function parseVmStat(text: string): { pageSize: number; pages: Record<string, number> } | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) return null;
  const pages: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*"?([^":]+?)"?\s*:\s*(\d+)\.?\s*$/.exec(line);
    if (match) pages[match[1]!.trim().toLowerCase()] = Number(match[2]);
  }
  return { pageSize, pages };
}

/**
 * 사용된 메모리(바이트). Activity Monitor 의 '사용된 메모리' = 앱 메모리(익명 쪽 − 제거 가능 쪽) + 고정 쪽 + 압축기가 차지한 쪽.
 * 그 칸이 없는 출력이면 전체 − (free + inactive + speculative + purgeable). os.freemem 은 캐시까지 '사용'으로 쳐서 쓰지 않는다.
 */
export function memoryUsedBytes(vm: { pageSize: number; pages: Record<string, number> }, totalBytes: number): number | null {
  const page = (name: string) => vm.pages[name];
  const purgeable = page("pages purgeable") ?? 0;
  const anonymous = page("anonymous pages"), wired = page("pages wired down"), compressed = page("pages occupied by compressor");
  let used: number;
  if (anonymous !== undefined && wired !== undefined && compressed !== undefined) {
    used = (anonymous - purgeable + wired + compressed) * vm.pageSize;
  } else {
    const free = page("pages free"), inactive = page("pages inactive");
    if (free === undefined || inactive === undefined || !(totalBytes > 0)) return null;
    used = totalBytes - (free + inactive + (page("pages speculative") ?? 0) + purgeable) * vm.pageSize;
  }
  if (!Number.isFinite(used)) return null;
  return Math.round(totalBytes > 0 ? Math.min(Math.max(used, 0), totalBytes) : Math.max(used, 0));
}

/** sysctl kern.memorystatus_vm_pressure_level: 1 보통 · 2 주의 · 4 위험. 그 밖은 모름(null). */
export function parsePressure(text: string): HostMemoryPressure | null {
  switch (text.trim()) {
    case "1": return "normal";
    case "2": return "warn";
    case "4": return "critical";
    default: return null;
  }
}

const UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
/** sysctl vm.swapusage(`total = 14336.00M  used = 12819.44M  free = 1516.56M  (encrypted)`)의 used(바이트). */
export function parseSwapUsed(text: string): number | null {
  const match = /used\s*=\s*([\d.]+)\s*([BKMGT])/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.round(value * UNIT[match[2]!.toUpperCase()]!) : null;
}

/**
 * pmset -g batt. 첫 줄 `Now drawing from 'AC Power'|'Battery Power'`, 배터리가 있으면
 * ` -InternalBattery-0 (id=…)\t85%; discharging; 4:12 remaining present: true` 꼴의 줄이 있다. 그 줄이 없으면(데스크톱) null.
 */
export function parseBattery(text: string): HostBattery | null {
  const line = text.split("\n").find(row => /InternalBattery/.test(row));
  if (!line) return null;
  const match = /(\d{1,3})%\s*;\s*([^;]+?)\s*(?:;|$)/.exec(line);
  if (!match) return null;
  const percent = Number(match[1]);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  const state = match[2]!.trim().toLowerCase();
  return { percent, charging: state === "charging" || state === "finishing charge", onAC: /'AC Power'/i.test(text) };
}

/** 두 CPU 표본 사이의 사용률(0~100, 소수 한 자리). 시간이 흐르지 않았거나 거꾸로면 null. */
export function cpuUsagePct(before: CpuTimes, after: CpuTimes): number | null {
  const total = after.total - before.total, busy = after.busy - before.busy;
  if (!(total > 0) || !Number.isFinite(busy)) return null;
  return round1(Math.min(Math.max(busy / total * 100, 0), 100));
}

export function diskStatus(facts: DiskFacts | null): HostDisk | null {
  if (!facts || !(facts.totalBytes > 0) || !Number.isFinite(facts.freeBytes)) return null;
  const free = Math.min(Math.max(facts.freeBytes, 0), facts.totalBytes);
  return { totalBytes: facts.totalBytes, freeBytes: free, usedPct: round1((facts.totalBytes - free) / facts.totalBytes * 100) };
}

/** 계정 줄: 깔려 있는 CLI 만, 메일 주소·조직·로그인 방식은 뺀다. */
export function hostAccounts(accounts: readonly CliAccount[]): HostAccount[] {
  const order = (cli: string) => { const at = (CLI_PROVIDERS as readonly string[]).indexOf(cli); return at < 0 ? CLI_PROVIDERS.length : at; };
  return accounts.filter(account => account.installed)
    .map(account => ({ cli: account.cli, loggedIn: account.loggedIn, plan: account.plan }))
    .sort((a, b) => order(a.cli) - order(b.cli));
}

const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

// ---- 실제 값 읽기 ----

/** 명령 하나. 손주 프로세스가 출력 관을 쥐고 있어도 제한 시간에 끝난다. 실패하면 null. */
export async function runHostCommand(argv: string[], timeoutMs = HOST_COMMAND_TIMEOUT_MS): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝났다 */ } resolve(null); }, Math.max(1, timeoutMs));
    });
    const read = (async () => {
      const output = await new Response(child.stdout).text();
      return await child.exited === 0 ? output.slice(0, 64 * 1024) : null;
    })().catch(() => null);
    return await Promise.race([read, deadline]);
  } catch { return null; }
  finally { if (timer) clearTimeout(timer); }
}

export function osCpuTimes(): CpuTimes | null {
  const list = cpus();
  if (!list.length) return null;
  let busy = 0, total = 0;
  for (const { times } of list) {
    const all = times.user + times.nice + times.sys + times.idle + times.irq;
    total += all; busy += all - times.idle;
  }
  return { busy, total };
}

/** 서버가 쓰는 기본 의존. 시험(IAMCEO_TEST)에서는 외부 명령을 돌리지 않는다(넣은 run 만 쓴다). */
export function defaultHostStatusDeps(server: () => HostServerInfo, limits: () => UsageLimitWindow[], limitWindows: () => UsageLimitWindow[], accounts: () => CliAccount[]): HostStatusDeps {
  return {
    run: process.env.IAMCEO_TEST === "1" ? async () => null : argv => runHostCommand(argv),
    now: Date.now,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    cpuTimes: osCpuTimes,
    loadavg,
    cores: () => cpus().length,
    totalMemory: totalmem,
    uptimeSec: uptime,
    hostName: hostname,
    diskPath: homedir(),
    disk: probeDisk,
    server, limits, limitWindows, accounts,
  };
}

export class HostStatusReader {
  private cached: { at: number; value: HostStatus } | null = null;
  private reading: Promise<HostStatus> | null = null;
  private lastCpu: { at: number; times: CpuTimes } | null = null;

  constructor(private readonly deps: HostStatusDeps) {}

  /** 3초 안이면 마지막 값을, 아니면 새로 읽는다. 겹친 요청은 같은 읽기를 기다린다. */
  read(): Promise<HostStatus> {
    const now = this.deps.now();
    if (this.cached && now - this.cached.at >= 0 && now - this.cached.at < HOST_STATUS_CACHE_MS) return Promise.resolve(this.cached.value);
    this.reading ??= this.collect().then(value => {
      this.cached = { at: this.deps.now(), value };
      return value;
    }).finally(() => { this.reading = null; });
    return this.reading;
  }

  private async collect(): Promise<HostStatus> {
    const { deps } = this;
    const [usagePct, vmStat, pressure, swap, battery] = await Promise.all([
      this.cpuUsage(),
      deps.run(VM_STAT),
      deps.run(MEMORY_PRESSURE),
      deps.run(SWAP),
      deps.run(BATTERY),
    ]);
    const totalBytes = safe(() => deps.totalMemory(), 0);
    const vm = vmStat === null ? null : parseVmStat(vmStat);
    const memory: HostMemory = {
      totalBytes,
      usedBytes: vm ? memoryUsedBytes(vm, totalBytes) : null,
      pressure: pressure === null ? null : parsePressure(pressure),
      swapUsedBytes: swap === null ? null : parseSwapUsed(swap),
    };
    const [load1 = 0, load5 = 0, load15 = 0] = safe(() => deps.loadavg(), []);
    const link = safe(() => deps.link?.() ?? null, null);
    return {
      observedAt: new Date(deps.now()).toISOString(),
      hostName: safe(() => deps.hostName(), "").replace(/\.local\.?$/i, ""),
      uptimeSec: Math.max(0, Math.round(safe(() => deps.uptimeSec(), 0))),
      cpu: { usagePct, load1: round2(load1), load5: round2(load5), load15: round2(load15), cores: safe(() => deps.cores(), 0) },
      memory,
      disk: diskStatus(safe(() => deps.disk(deps.diskPath), null)),
      battery: battery === null ? null : parseBattery(battery),
      server: deps.server(),
      limits: safe(() => deps.limits(), []),
      limitWindows: safe(() => deps.limitWindows(), []),
      accounts: hostAccounts(safe(() => deps.accounts(), [])),
      ...(link ? { link } : {}),
    };
  }

  /**
   * 앞 요청의 표본과 지금 표본 사이의 사용률. 앞 표본이 없거나 60초 넘게 묵었으면 0.5초 창을 새로 잰다.
   * 표본은 요청이 올 때만 뜬다(앱이 멈추면 표본도 멈춘다).
   */
  private async cpuUsage(): Promise<number | null> {
    const { deps } = this;
    let current = safe(() => deps.cpuTimes(), null);
    if (!current) return null;
    let at = deps.now();
    let base = this.lastCpu;
    if (!base || at - base.at > CPU_SAMPLE_STALE_MS || at - base.at <= 0) {
      base = { at, times: current };
      await deps.sleep(CPU_COLD_WINDOW_MS);
      current = safe(() => deps.cpuTimes(), null);
      if (!current) return null;
      at = deps.now();
    }
    this.lastCpu = { at, times: current };
    return cpuUsagePct(base.times, current);
  }
}

function safe<T>(read: () => T, fallback: T): T {
  try { return read(); } catch { return fallback; }
}
