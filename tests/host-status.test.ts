// 0.3.0 '메인 컴퓨터' 상태(server/host-status.ts, GET /api/host).
// 명령 출력(vm_stat·sysctl·pmset)은 이 Mac 에서 실제로 받은 꼴을 고정 예시로 둔다. 진짜 명령은 돌리지 않는다(가짜 run 을 넣는다).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import type { CliLogins } from "../server/cli-login.ts";
import { loadConfig, updateConfigFile, VERSION, type Config } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import {
  CPU_COLD_WINDOW_MS, CPU_SAMPLE_STALE_MS, cpuUsagePct, diskStatus, HOST_STATUS_CACHE_MS, hostAccounts, HostStatusReader, memoryUsedBytes,
  parseBattery, parsePressure, parseSwapUsed, parseVmStat, type CpuTimes, type HostStatusDeps,
} from "../server/host-status.ts";
import { startServer, type RunningServer, type ServerContext } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { Store } from "../server/store.ts";
import { UsageLedger } from "../server/usage.ts";
import type { CliAccount, HostStatus } from "../shared/types.ts";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

// ---- 이 Mac(Mac mini, M4 Pro, 64GB, macOS 27)에서 12-20 에 받은 출력 ----
const VM_STAT_NOW = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   682404.
Pages active:                                 992956.
Pages inactive:                              1098909.
Pages speculative:                              8254.
Pages throttled:                                   0.
Pages wired down:                             384673.
Pages purgeable:                               35366.
"Translation faults":                    13491205651.
Pages copy-on-write:                       850739670.
Pages zero filled:                        8183550350.
Pages reactivated:                         549404221.
Pages purged:                               30619544.
File-backed pages:                           1096913.
Anonymous pages:                             1003206.
Pages stored in compressor:                  2073385.
Pages occupied by compressor:                 980469.
Decompressions:                            446758173.
Compressions:                              533536594.
Pageins:                                   230456907.
Pageouts:                                      14871.
Swapins:                                      779840.
Swapouts:                                    1909677.
`;
const TOTAL_64G = 68_719_476_736;
const SWAP_NOW = "total = 14336.00M  used = 12819.44M  free = 1516.56M  (encrypted)\n";
const BATT_DESKTOP = "Now drawing from 'AC Power'\n";
// 노트북 꼴(pmset -g batt). 탭 뒤에 '퍼센트; 상태; 남은 시간' 이 온다.
const BATT_DISCHARGING = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4653155)\t62%; discharging; 3:45 remaining present: true\n";
const BATT_CHARGING = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t55%; charging; 1:02 remaining present: true\n";
const BATT_CHARGED = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t100%; charged; 0:00 remaining present: true\n";
const BATT_HELD = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t80%; AC attached; not charging present: true\n";
const BATT_FINISHING = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t97%; finishing charge; 0:12 remaining present: true\n";

describe("명령 출력 해석", () => {
  test("vm_stat: 쪽 크기와 칸을 읽고, 사용된 메모리는 Activity Monitor 셈(익명 − 제거 가능 + 고정 + 압축기)", () => {
    const vm = parseVmStat(VM_STAT_NOW)!;
    expect(vm.pageSize).toBe(16384);
    expect(vm.pages["pages free"]).toBe(682404);
    expect(vm.pages["translation faults"]).toBe(13491205651);
    expect(vm.pages["anonymous pages"]).toBe(1003206);
    expect(memoryUsedBytes(vm, TOTAL_64G)).toBe((1003206 - 35366 + 384673 + 980469) * 16384);
  });

  test("vm_stat: 익명·압축기 칸이 없는 옛 꼴이면 전체 − (free + inactive + speculative + purgeable)", () => {
    const old = "Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 1000.\nPages active: 5000.\nPages inactive: 2000.\nPages speculative: 500.\nPages wired down: 3000.\nPages purgeable: 100.\n";
    const vm = parseVmStat(old)!;
    expect(memoryUsedBytes(vm, 16_000 * 4096)).toBe(16_000 * 4096 - (1000 + 2000 + 500 + 100) * 4096);
    // 전체를 모르면(0) 옛 셈은 할 수 없다.
    expect(memoryUsedBytes(vm, 0)).toBeNull();
    // 쪽 크기 머리줄이 없거나 칸이 모자라면 모른다.
    expect(parseVmStat("Pages free: 10.\n")).toBeNull();
    expect(parseVmStat("")).toBeNull();
    expect(memoryUsedBytes(parseVmStat("Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages active: 5.\n")!, 1 << 30)).toBeNull();
  });

  test("vm_stat: 셈이 전체를 넘거나 0 아래로 가면 그 안으로 자른다", () => {
    const huge = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nAnonymous pages: 99999999.\nPages wired down: 1.\nPages occupied by compressor: 1.\n";
    expect(memoryUsedBytes(parseVmStat(huge)!, TOTAL_64G)).toBe(TOTAL_64G);
    const negative = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nAnonymous pages: 1.\nPages purgeable: 50.\nPages wired down: 1.\nPages occupied by compressor: 1.\n";
    expect(memoryUsedBytes(parseVmStat(negative)!, TOTAL_64G)).toBe(0);
  });

  test("메모리 압박: 1 보통 · 2 주의 · 4 위험, 그 밖은 null", () => {
    expect(parsePressure("1\n")).toBe("normal");
    expect(parsePressure("2")).toBe("warn");
    expect(parsePressure(" 4 \n")).toBe("critical");
    for (const odd of ["", "0", "3", "abc", "sysctl: unknown oid"]) expect(parsePressure(odd)).toBeNull();
  });

  test("스왑: used 값을 바이트로(M·G·K), 읽을 수 없으면 null", () => {
    expect(parseSwapUsed(SWAP_NOW)).toBe(Math.round(12819.44 * 1024 ** 2));
    expect(parseSwapUsed("total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)")).toBe(0);
    expect(parseSwapUsed("total = 4.00G  used = 1.50G  free = 2.50G")).toBe(Math.round(1.5 * 1024 ** 3));
    expect(parseSwapUsed("total = 1024.00K  used = 512.00K  free = 512.00K")).toBe(512 * 1024);
    expect(parseSwapUsed("")).toBeNull();
    expect(parseSwapUsed("used = lots")).toBeNull();
  });

  test("배터리: 데스크톱(InternalBattery 줄 없음)은 null, 노트북은 퍼센트·충전 중·전원 연결", () => {
    expect(parseBattery(BATT_DESKTOP)).toBeNull();
    expect(parseBattery("")).toBeNull();
    expect(parseBattery(BATT_DISCHARGING)).toEqual({ percent: 62, charging: false, onAC: false });
    expect(parseBattery(BATT_CHARGING)).toEqual({ percent: 55, charging: true, onAC: true });
    expect(parseBattery(BATT_CHARGED)).toEqual({ percent: 100, charging: false, onAC: true });
    expect(parseBattery(BATT_HELD)).toEqual({ percent: 80, charging: false, onAC: true });
    expect(parseBattery(BATT_FINISHING)).toEqual({ percent: 97, charging: true, onAC: true });
    expect(parseBattery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t(no estimate)\n")).toBeNull();
  });

  test("CPU 사용률: 두 표본 사이 바쁜 몫 / 전체 몫, 시간이 흐르지 않았으면 null", () => {
    expect(cpuUsagePct({ busy: 100, total: 1000 }, { busy: 350, total: 2000 })).toBe(25);
    expect(cpuUsagePct({ busy: 0, total: 0 }, { busy: 1, total: 3 })).toBe(33.3);
    expect(cpuUsagePct({ busy: 5, total: 10 }, { busy: 5, total: 10 })).toBeNull();
    expect(cpuUsagePct({ busy: 5, total: 10 }, { busy: 1, total: 5 })).toBeNull();
  });

  test("디스크: 쓴 비율은 (전체 − 남은 것)/전체, 전체를 모르면 null", () => {
    expect(diskStatus({ totalBytes: 994_662_584_320, freeBytes: 30_520_995_840 })).toEqual({ totalBytes: 994_662_584_320, freeBytes: 30_520_995_840, usedPct: 96.9 });
    expect(diskStatus({ totalBytes: 0, freeBytes: 0 })).toBeNull();
    expect(diskStatus(null)).toBeNull();
  });

  test("계정: 깔린 CLI 만, 메일·조직·로그인 방식은 싣지 않고 claude → codex → gemini 순", () => {
    const account = (cli: CliAccount["cli"], extra: Partial<CliAccount> = {}): CliAccount =>
      ({ cli, installed: true, loggedIn: true, email: `${cli}@example.com`, organization: "조직", plan: "max", method: "claude.ai", checkedAt: "2026-12-20T00:00:00.000Z", ...extra });
    const rows = hostAccounts([account("gemini", { plan: null, loggedIn: null }), account("codex", { installed: false }), account("claude")]);
    expect(rows).toEqual([{ cli: "claude", loggedIn: true, plan: "max" }, { cli: "gemini", loggedIn: null, plan: null }]);
    expect(JSON.stringify(rows)).not.toContain("@");
  });
});

/** 시계·명령·CPU 표본을 손으로 움직이는 의존. */
function fakeDeps(extra: Partial<HostStatusDeps> = {}) {
  const clock = { now: Date.parse("2026-12-20T09:00:00.000Z") };
  const calls: string[] = [];
  const sleeps: number[] = [];
  const outputs: Record<string, string | null> = {
    "/usr/bin/vm_stat": VM_STAT_NOW,
    "/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level": "1\n",
    "/usr/sbin/sysctl -n vm.swapusage": SWAP_NOW,
    "/usr/bin/pmset -g batt": BATT_DESKTOP,
  };
  let cpu: CpuTimes = { busy: 1_000, total: 10_000 };
  const deps: HostStatusDeps = {
    run: async argv => { const key = argv.join(" "); calls.push(key); return key in outputs ? outputs[key]! : null; },
    now: () => clock.now,
    // 짧은 창을 재는 동안 시간이 흐르고 CPU 가 반쯤 바빴다.
    sleep: async ms => { sleeps.push(ms); clock.now += ms; cpu = { busy: cpu.busy + 600, total: cpu.total + 1_200 }; },
    cpuTimes: () => cpu,
    loadavg: () => [10.0, 29.644, 36.41],
    cores: () => 12,
    totalMemory: () => TOTAL_64G,
    uptimeSec: () => 805_095.4,
    hostName: () => "Mac-mini.local",
    diskPath: "/Users/someone",
    disk: () => ({ totalBytes: 994_662_584_320, freeBytes: 30_520_995_840 }),
    server: () => ({ version: "9.9.9", startedAt: "2026-12-20T08:00:00.000Z", rssMb: 312.4, dbMb: 88.1 }),
    limits: () => [],
    limitWindows: () => [],
    accounts: () => [],
    ...extra,
  };
  const advance = (ms: number, busy: number) => { clock.now += ms; cpu = { busy: cpu.busy + busy, total: cpu.total + ms }; };
  return { deps, clock, calls, sleeps, outputs, advance };
}

describe("HostStatusReader", () => {
  test("모든 칸을 숫자로 모은다(Mac 이름의 .local 은 뺀다)", async () => {
    const f = fakeDeps();
    const status = await new HostStatusReader(f.deps).read();
    expect(status).toEqual({
      observedAt: "2026-12-20T09:00:00.500Z",
      hostName: "Mac-mini",
      uptimeSec: 805_095,
      cpu: { usagePct: 50, load1: 10, load5: 29.64, load15: 36.41, cores: 12 },
      memory: { totalBytes: TOTAL_64G, usedBytes: (1003206 - 35366 + 384673 + 980469) * 16384, pressure: "normal", swapUsedBytes: Math.round(12819.44 * 1024 ** 2) },
      disk: { totalBytes: 994_662_584_320, freeBytes: 30_520_995_840, usedPct: 96.9 },
      battery: null,
      server: { version: "9.9.9", startedAt: "2026-12-20T08:00:00.000Z", rssMb: 312.4, dbMb: 88.1 },
      limits: [],
      limitWindows: [],
      accounts: [],
    } satisfies HostStatus);
    expect(f.calls.sort()).toEqual(["/usr/bin/pmset -g batt", "/usr/bin/vm_stat", "/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level", "/usr/sbin/sysctl -n vm.swapusage"]);
  });

  test("실패한 명령(null)·깨진 출력은 그 칸만 null 이고 나머지는 그대로", async () => {
    const f = fakeDeps();
    f.outputs["/usr/bin/vm_stat"] = null;
    f.outputs["/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level"] = "garbage";
    f.outputs["/usr/sbin/sysctl -n vm.swapusage"] = null;
    f.outputs["/usr/bin/pmset -g batt"] = null;
    const status = await new HostStatusReader({ ...f.deps, disk: () => null, cpuTimes: () => null }).read();
    expect(status.memory).toEqual({ totalBytes: TOTAL_64G, usedBytes: null, pressure: null, swapUsedBytes: null });
    expect(status.battery).toBeNull();
    expect(status.disk).toBeNull();
    expect(status.cpu).toEqual({ usagePct: null, load1: 10, load5: 29.64, load15: 36.41, cores: 12 });
    expect(status.hostName).toBe("Mac-mini");
    // CPU 표본을 못 뜨면 짧은 창도 기다리지 않는다.
    expect(f.sleeps).toEqual([]);
  });

  test("의존이 던져도 그 칸만 비운다(한도·계정·디스크·부하)", async () => {
    const boom = () => { throw new Error("boom"); };
    const f = fakeDeps({ limits: boom, limitWindows: boom, accounts: boom, disk: boom, loadavg: boom });
    const status = await new HostStatusReader(f.deps).read();
    expect(status.limits).toEqual([]);
    expect(status.limitWindows).toEqual([]);
    expect(status.accounts).toEqual([]);
    expect(status.disk).toBeNull();
    expect(status.cpu).toMatchObject({ load1: 0, load5: 0, load15: 0 });
  });

  test("3초 동안 같은 값을 주고 명령을 다시 돌리지 않는다. 겹친 요청은 한 번 읽은 것을 나눈다", async () => {
    const f = fakeDeps();
    const reader = new HostStatusReader(f.deps);
    const [a, b] = await Promise.all([reader.read(), reader.read()]);
    expect(a).toBe(b);
    expect(f.calls.length).toBe(4);
    f.advance(HOST_STATUS_CACHE_MS - 1, 0);
    expect(await reader.read()).toBe(a);
    expect(f.calls.length).toBe(4);
    f.advance(1, 0);
    const c = await reader.read();
    expect(c).not.toBe(a);
    expect(f.calls.length).toBe(8);
  });

  test("CPU: 처음과 60초 넘게 쉰 뒤에는 0.5초 창을, 그 사이에는 앞 요청과의 사이를 잰다(상시 표본 없음)", async () => {
    const f = fakeDeps();
    const reader = new HostStatusReader(f.deps);
    expect((await reader.read()).cpu.usagePct).toBe(50);
    expect(f.sleeps).toEqual([CPU_COLD_WINDOW_MS]);
    // 앱이 10초마다 부른다: 그 10초 동안 CPU 가 20% 바빴다.
    f.advance(10_000, 2_000);
    expect((await reader.read()).cpu.usagePct).toBe(20);
    expect(f.sleeps).toEqual([CPU_COLD_WINDOW_MS]);
    // 60초 넘게 부르지 않았다(앱이 홈을 떠났다): 그 긴 평균은 쓰지 않고 짧은 창을 다시 잰다.
    f.advance(CPU_SAMPLE_STALE_MS + 1, 0);
    expect((await reader.read()).cpu.usagePct).toBe(50);
    expect(f.sleeps).toEqual([CPU_COLD_WINDOW_MS, CPU_COLD_WINDOW_MS]);
  });
});

// ---- HTTP ----

async function boot(extra: Partial<ServerContext> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-host-status-")));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code" }, env);
  const config: Config = { ...loadConfig(env), hosts: ["127.0.0.1"] };
  const bus = new Bus(), store = new Store(openDb(config.dbPath), bus);
  const orch = new Orchestrator({ config, store, runners: new Map(), notifier: () => undefined });
  const context: ServerContext = { config, store, bus, orch, detectHosts: () => [], ...extra };
  let server: RunningServer = await startServer(context);
  while (server.port === 7878) { await server.stop(); server = await startServer(context); }
  cleanups.push(async () => { await server.stop(); await orch.shutdown(); store.db.close(); });
  const call = async (path: string, auth = true) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: auth ? { Authorization: "Bearer code" } : {} });
    return { status: response.status, body: await response.json() as any, headers: response.headers };
  };
  return { call, store, config };
}

describe("GET /api/host", () => {
  test("인증한 요청에만, no-store 로 준다. 모르는 조회 조건은 400. capabilities.hostStatus 를 알린다", async () => {
    const f = fakeDeps();
    const known: CliAccount[] = [{ cli: "claude", installed: true, loggedIn: true, email: "owner@example.com", organization: "조직", plan: "max", method: "claude.ai", checkedAt: "2026-12-20T00:00:00.000Z" }];
    const { call, store } = await boot({
      // 서버가 만드는 기본값(판·시작 시각·메모리·DB 크기, 한도, 계정)을 쓰도록 server·limits·accounts 는 넣지 않는다.
      hostStatus: { run: f.deps.run, now: f.deps.now, sleep: f.deps.sleep, cpuTimes: f.deps.cpuTimes, disk: f.deps.disk, hostName: f.deps.hostName },
      cliLogins: { knownAccounts: () => known } as unknown as CliLogins,
    });
    const now = Date.now();
    const ledger = new UsageLedger(store.db);
    ledger.recordLimits("claude", [{ window: "five_hour", windowMinutes: 300, usedPct: 42, resetsAt: new Date(now + 3_600_000).toISOString() },
      { window: "seven_day", windowMinutes: 10_080, usedPct: 81, resetsAt: new Date(now + 86_400_000).toISOString() }], now - 60_000, now);
    // 7일 넘게 못 본 값과 초기화 시각이 지난 값은 싣지 않는다(/api/usage 와 같다).
    ledger.recordLimits("codex", [{ window: "secondary", windowMinutes: 10_080, usedPct: 99, resetsAt: null }], now - 8 * 86_400_000, now);
    ledger.recordLimits("gemini", [{ window: "gemini-weekly", windowMinutes: null, usedPct: 96.1, resetsAt: new Date(now - 1000).toISOString() },
      { window: "gemini-5h", windowMinutes: null, usedPct: 9.8, resetsAt: new Date(now + 3_600_000).toISOString() }], now - 60_000, now);

    expect((await call("/api/host", false)).status).toBe(401);
    expect((await call("/api/host?x=1")).status).toBe(400);
    const res = await call("/api/host");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = res.body as HostStatus;
    expect(body.hostName).toBe("Mac-mini");
    expect(body.memory.pressure).toBe("normal");
    expect(body.disk?.usedPct).toBe(96.9);
    expect(body.cpu.usagePct).toBe(50);
    expect(body.server.version).toBe(VERSION);
    expect(Number.isFinite(Date.parse(body.server.startedAt))).toBe(true);
    expect(body.server.rssMb).toBeGreaterThan(0);
    // WAL 방식이라 새 DB 의 본 파일은 거의 비어 있을 수 있다(0MB 로 반올림).
    expect(body.server.dbMb).toBeGreaterThanOrEqual(0);
    expect(body.limits.map(limit => [limit.provider, limit.window, limit.usedPct])).toEqual([["claude", "five_hour", 42], ["claude", "seven_day", 81], ["gemini", "gemini-5h", 9.8]]);
    // 초기화된 창은 새 칸에만, 지난 시각 그대로 싣는다. 출시된 앱이 읽는 limits 에는 넣지 않는다.
    expect(body.limitWindows.map(limit => [limit.window, limit.usedPct, Date.parse(limit.resetsAt!) > now])).toEqual([
      ["five_hour", 42, true], ["seven_day", 81, true], ["gemini-5h", 9.8, true], ["gemini-weekly", 96.1, false]]);
    expect(body.accounts).toEqual([{ cli: "claude", loggedIn: true, plan: "max" }]);
    expect(JSON.stringify(body)).not.toContain("owner@example.com");
    expect(Object.keys(body).sort()).toEqual(["accounts", "battery", "cpu", "disk", "hostName", "limitWindows", "limits", "memory", "observedAt", "server", "uptimeSec"]);

    const capabilities = (await call("/api/capabilities")).body as { capabilities: Record<string, unknown> };
    expect(capabilities.capabilities.hostStatus).toBe(true);
  });

  test("시험 환경에서 run 을 넣지 않으면 외부 명령을 돌리지 않는다(그 칸이 null). 계정 서비스가 없으면 계정은 빈 목록", async () => {
    // 기본 run 은 시험 환경(IAMCEO_TEST=1)에서 명령을 띄우지 않고 null 을 준다.
    const { call } = await boot({ hostStatus: { sleep: async () => undefined } });
    const body = (await call("/api/host")).body as HostStatus;
    expect(body.memory.usedBytes).toBeNull();
    expect(body.memory.pressure).toBeNull();
    expect(body.memory.swapUsedBytes).toBeNull();
    expect(body.battery).toBeNull();
    expect(body.accounts).toEqual([]);
    expect(body.limits).toEqual([]);
    expect(body.memory.totalBytes).toBeGreaterThan(0);
  });
});

