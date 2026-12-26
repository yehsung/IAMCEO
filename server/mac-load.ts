// 0.5.0: 무거운 일의 차례를 정할 때 보는 이 Mac 의 크기와 여유. 읽는 법은 host-status.ts 의 것을 다시 쓴다.
// 상시 타이머를 두지 않는다. 줄(build-lane.ts)에서 기다리는 일이 있는 동안과 roster 를 부른 때만 잰다. CPU 표본은 홈 화면의 것과 따로 갖는다(그쪽의 재는 간격을 바꾸지 않는다).
import { cpus, totalmem } from "node:os";
import type { DiskFacts } from "./doctor.ts";
import { cpuUsagePct, memoryUsedBytes, osCpuTimes, parsePressure, parseVmStat, runHostCommand, type CpuTimes } from "./host-status.ts";
import type { MacLoad, MacSize } from "./lane-rules.ts";

export interface MacMeter {
  readonly size: MacSize | null;
  /** 방금 잰 값. 오래됐거나 아직 없으면 null. */
  read(): MacLoad | null;
  /** 한 번 잰다. 자주 불러도 정해 둔 사이보다 잦게 재지 않는다. CPU 는 두 번 재야 나온다: whole 이면 0.4초를 더 써서 그 값까지 얻는다. */
  sample(whole?: boolean): Promise<void>;
  /** CPU 표본만 뜬다. 명령을 돌리지 않아 거의 공짜다(잰 값 12µs). */
  glance?(): void;
}
export interface MacMeterDeps {
  size?: MacSize | null;
  run?: (argv: string[]) => Promise<string | null>;
  cpuTimes?: () => CpuTimes | null;
  disk?: () => DiskFacts | null;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}
/** CPU 는 이만큼의 평균으로 본다. 더 짧으면 컴파일 사이의 잠깐 빈 때에 속는다. */
const CPU_MS = 5_000, QUICK_MS = 400, MEMORY_MS = 5_000, POWER_MS = 60_000, STALE_MS = 15_000;
const PRESSURE_LEVEL = { normal: 1, warn: 2, critical: 4 } as const;

export function macSize(): MacSize { return { cores: cpus().length, memoryBytes: totalmem() }; }
/** 배터리로 쓰거나 저전력 모드인가. 읽지 못하면 전원에 이어진 것으로 본다. */
export function savingPower(batt: string | null, settings: string | null): boolean {
  return /Now drawing from 'Battery Power'/.test(batt ?? "") || /^\s*(?:lowpowermode|powermode)\s+1\b/m.test(settings ?? "");
}

export class OsMacMeter implements MacMeter {
  readonly size: MacSize | null;
  private readonly now: () => number;
  private cpu: { at: number; times: CpuTimes } | null = null;
  private load: MacLoad = { cpuPct: null, pressure: null, freeMemory: null, freeDisk: null, saving: false };
  private at = 0; private memoryAt = 0; private powerAt = 0;
  private sampling: Promise<void> | null = null;

  constructor(private readonly deps: MacMeterDeps = {}) {
    this.size = deps.size === undefined ? macSize() : deps.size;
    this.now = deps.now ?? Date.now;
  }
  read(): MacLoad | null { return this.at && this.now() - this.at < STALE_MS ? this.load : null; }
  async sample(whole = false): Promise<void> {
    await this.once();
    if (!whole || this.read()?.cpuPct !== null) return;
    await (this.deps.pause ?? Bun.sleep)(QUICK_MS);
    await this.once(QUICK_MS / 2);
  }
  glance(): void { this.load = { ...this.load, cpuPct: this.busy(this.now(), CPU_MS) }; }
  /** 앞 표본과 지금 사이의 평균. 사이가 짧으면 앞의 값 그대로, 앞 표본이 묵었거나 읽지 못하면 null. */
  private busy(now: number, cpuMs: number): number | null {
    const times = (this.deps.cpuTimes ?? osCpuTimes)(), before = this.cpu;
    if (before && now - before.at < cpuMs) return this.load.cpuPct;
    this.cpu = times && { at: now, times };
    return before && times && now - before.at < STALE_MS ? cpuUsagePct(before.times, times) : null;
  }
  private once(cpuMs: number = CPU_MS): Promise<void> { return this.sampling ??= this.measure(cpuMs).catch(() => undefined).finally(() => { this.sampling = null; }); }
  private async measure(cpuMs: number): Promise<void> {
    const now = this.now(), run = this.deps.run ?? runHostCommand, next = { ...this.load };
    next.cpuPct = this.busy(now, cpuMs);
    if (now - this.memoryAt >= MEMORY_MS) {
      this.memoryAt = now;
      const [vm, level] = await Promise.all([run(["/usr/bin/vm_stat"]), run(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"])]);
      const total = this.size?.memoryBytes ?? 0, parsed = vm === null ? null : parseVmStat(vm), used = parsed && total ? memoryUsedBytes(parsed, total) : null, pressure = level === null ? null : parsePressure(level);
      next.freeMemory = used === null ? null : 1 - used / total;
      next.pressure = pressure && PRESSURE_LEVEL[pressure];
      const disk = this.deps.disk?.() ?? null;
      next.freeDisk = disk && disk.totalBytes > 0 ? disk.freeBytes / disk.totalBytes : null;
      next.freeDiskBytes = disk && disk.freeBytes;
    }
    if (now - this.powerAt >= POWER_MS) {
      this.powerAt = now;
      const [batt, settings] = await Promise.all([run(["/usr/bin/pmset", "-g", "batt"]), run(["/usr/bin/pmset", "-g"])]);
      next.saving = savingPower(batt, settings);
    }
    this.load = next;
    this.at = now;
  }
}
