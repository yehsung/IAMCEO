/** 0.5.0: 줄이 보는 이 Mac 의 여유(server/mac-load.ts). 명령의 답은 지어낸 것이다. */
import { expect, test } from "bun:test";
import { OsMacMeter, savingPower } from "../server/mac-load.ts";

const GB = 1024 ** 3;
const VM = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                              100000.
Pages active:                            200000.
Pages inactive:                          150000.
Pages speculative:                        10000.
Pages throttled:                              0.
Pages wired down:                        120000.
Pages purgeable:                           5000.
"Translation faults":                 123456789.
File-backed pages:                       140000.
Anonymous pages:                         220000.
Pages stored in compressor:              300000.
Pages occupied by compressor:            100000.
`;
function meter(over: { batt?: string | null; level?: string | null; vm?: string | null } = {}) {
  const world = { now: 1_000_000, busy: 0, total: 0, asked: [] as string[] };
  const one = new OsMacMeter({ size: { cores: 8, memoryBytes: 16 * GB }, now: () => world.now, pause: async ms => { world.now += ms; world.busy += 30; world.total += 40; }, cpuTimes: () => ({ busy: world.busy, total: world.total }) as never, disk: () => ({ freeBytes: 50 * GB, totalBytes: 500 * GB }) as never,
    run: async argv => { world.asked.push(argv.at(-1)!); return argv[0]!.endsWith("vm_stat") ? over.vm === undefined ? VM : over.vm : argv[0]!.endsWith("sysctl") ? over.level === undefined ? "2\n" : over.level : argv.at(-1) === "batt" ? over.batt ?? "Now drawing from 'AC Power'\n" : " lowpowermode         0\n"; } });
  return { one, world };
}

test("재기 전과 오래된 값은 null 이고, 메모리·압박·저장 공간을 비율과 단계로 준다", async () => {
  const { one, world } = meter();
  expect(one.read()).toBeNull();
  await one.sample();
  expect(one.read()).toMatchObject({ cpuPct: null, pressure: 2, freeDisk: 0.1, freeDiskBytes: 50 * GB, saving: false });
  expect(one.read()!.freeMemory).toBeGreaterThan(0); expect(one.read()!.freeMemory).toBeLessThan(1);
  world.now += 15_000;
  expect(one.read()).toBeNull();
});
test("roster 를 부를 때는 CPU 까지 한 번에 얻는다", async () => {
  const { one } = meter();
  await one.sample(true);
  expect(one.read()!.cpuPct).toBe(75);
});
test("CPU 만 볼 때는 명령을 돌리지 않는다. 그 표본이 있으면 다음 재기에서 바로 값이 나온다", async () => {
  const { one, world } = meter();
  one.glance(); expect(world.asked).toEqual([]);
  expect(one.read()).toBeNull();
  world.now += 5_000; world.busy += 300; world.total += 400;
  await one.sample();
  expect(one.read()).toMatchObject({ cpuPct: 75, pressure: 2 });
  // 잠깐의 값에 속지 않게 5초보다 짧은 사이로는 다시 셈하지 않는다.
  world.now += 2_000; world.total += 400; await one.sample();
  expect(one.read()!.cpuPct).toBe(75);
});
test("읽지 못한 것은 모른다고 둔다", async () => {
  const { one } = meter({ vm: null, level: null });
  await one.sample();
  expect(one.read()).toMatchObject({ freeMemory: null, pressure: null });
});
test("자주 불러도 명령은 정한 사이마다만 돌린다", async () => {
  const { one, world } = meter();
  for (let i = 0; i < 6; i++) { await one.sample(); world.now += 1_000; }
  expect(world.asked.filter(arg => arg === "batt")).toHaveLength(1);
  expect(world.asked.filter(arg => arg.endsWith("vm_stat"))).toHaveLength(2);
});
test("배터리와 저전력 모드", async () => {
  expect(savingPower("Now drawing from 'Battery Power'\n", null)).toBe(true);
  expect(savingPower("Now drawing from 'AC Power'\n", " lowpowermode         1\n")).toBe(true);
  expect(savingPower("Now drawing from 'AC Power'\n", " powermode            2\n lowpowermode 0\n")).toBe(false);
  expect(savingPower(null, null)).toBe(false);
  const { one } = meter({ batt: "Now drawing from 'Battery Power'\n" });
  await one.sample();
  expect(one.read()!.saving).toBe(true);
});
