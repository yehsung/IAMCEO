/** 0.5.0: 무거운 일의 차례(server/lane-rules.ts)와, 다섯 사람의 흉내(scripts/lane-sim.ts)로 본 처음 값의 근거. */
import { describe, expect, test } from "bun:test";
import { compare, MACS, WORKS, WORLD } from "../scripts/lane-sim.ts";
import { LANE, laneDefaultOn, laneOrder, laneRoom, laneWidth, planLane, type LaneInput, type LaneItem, type MacLoad } from "../server/lane-rules.ts";

const MIN = 60_000, GB = 1024 ** 3, NOW = 1_000 * MIN;
const free: MacLoad = { cpuPct: 5, pressure: 1, freeMemory: 0.7, freeDisk: 0.4, saving: false };
const item = (id: string, over: Partial<LaneItem> = {}): LaneItem => ({ id, kind: "heavy", projectId: "p1", since: NOW, startedAt: null, maxMs: 40 * MIN, typicalMs: null, owner: false, shell: true, ...over });
const ran = (id: string, minutes: number, over: Partial<LaneItem> = {}) => item(id, { since: NOW - minutes * MIN, startedAt: NOW - minutes * MIN, ...over });
const plan = (items: LaneItem[], over: Partial<LaneInput> = {}) => {
  const { start, why } = planLane({ now: NOW, items, size: { cores: 12, memoryBytes: 64 * GB }, load: free, slots: null, lastAlone: null, ...over });
  return { start: start.map(one => one.id), why: Object.fromEntries(why), raw: start };
};

describe("크기로 정한 수", () => {
  test.each([[8, 8, 1], [8, 16, 2], [10, 16, 2], [10, 24, 2], [12, 64, 3], [32, 512, 3], [4, 64, 1]])("%d코어 %dGB → %d", (cores, gb, width) => expect(laneWidth({ cores, memoryBytes: gb * GB })).toBe(width as 1));
  test("크기를 모르거나 전기를 아낄 때는 하나", () => {
    expect(laneWidth(null)).toBe(1);
    expect(laneWidth({ cores: 12, memoryBytes: 64 * GB }, true)).toBe(1);
    expect(plan([ran("a", 5), item("b")], { load: { ...free, saving: true } })).toMatchObject({ start: [], why: { b: "ahead" } });
  });
});

test("처음부터 켜는 것은 두 일이 함께 들어가지 않는 메모리뿐이다", () => {
  expect([8, 16, 24, 64].map(gb => laneDefaultOn({ cores: 10, memoryBytes: gb * GB }))).toEqual([true, false, false, false]);
});

describe("시작", () => {
  test("도는 것이 없으면 여유가 없어도 바로 시작한다", () => {
    expect(plan([item("a")], { load: { ...free, cpuPct: 99, pressure: 4, freeMemory: 0.01, freeDisk: 0.01 } }).start).toEqual(["a"]);
    expect(plan([item("a")], { load: null, size: null }).start).toEqual(["a"]);
  });
  test("둘째부터는 개수가 아니라 남은 코어와 메모리로 정한다. 까닭을 준다", () => {
    const two = [ran("a", 9), item("b")];
    expect(plan(two).start).toEqual(["b"]);
    for (const [load, why] of [[{ cpuPct: 97 }, "busy"], [{ pressure: 2 }, "memory"], [{ freeMemory: 0.05 }, "memory"], [{ freeDisk: 0.02 }, "disk"]] as const)
      expect(plan(two, { load: { ...free, ...load } })).toMatchObject({ start: [], why: { b: why } });
    // 큰 일 여섯이 코어를 셋밖에 쓰지 않으면 일곱째도 시작한다.
    expect(plan([...[1, 2, 3, 4, 5, 6].map(i => ran(`r${i}`, 6 + i)), item("b")], { load: { ...free, cpuPct: 25 } }).start).toEqual(["b"]);
  });
  test("한꺼번에 와도 몰려 시작하지 않는다: 시작한 일의 몫을 잡아 두고, 1분에 걸쳐 재는 값으로 바꾼다", () => {
    const six = [1, 2, 3, 4, 5, 6].map(i => item(`j${i}`, { since: NOW - 10 + i }));
    expect(plan(six)).toMatchObject({ start: ["j1", "j2"], why: { j3: "busy", j6: "busy" } });
    // 막 시작해 아직 코어를 쓰지 않는다. 비어 보여도 셋째는 기다린다.
    const young = (seconds: number) => ["a", "c"].map(id => item(id, { since: NOW - seconds * 1000, startedAt: NOW - seconds * 1000 }));
    expect(plan([...young(5), item("b")]).start).toEqual([]);
    expect(plan([...young(60), item("b")]).start).toEqual(["b"]);
    expect(plan([...young(60), item("b")], { load: { ...free, cpuPct: 96 } }).start).toEqual([]);
  });
  test("메모리는 더 오래, 링크에서 다시 늘 몫까지 잡아 둔다", () => {
    const small = { size: { cores: 10, memoryBytes: 16 * GB } };
    expect(plan([ran("a", 1), item("b")], { ...small, load: { ...free, freeMemory: 0.35 } })).toMatchObject({ start: [], why: { b: "memory" } });
    expect(plan([ran("a", 6), item("b")], { ...small, load: { ...free, freeMemory: 0.35 } }).start).toEqual(["b"]);
    expect(plan([ran("a", 6), item("b")], { ...small, load: { ...free, freeMemory: 0.25 } }).start).toEqual([]);
  });
  test("여유를 읽지 못하면 10초는 다시 재기를 기다리고, 그 뒤에는 크기로 정한 수만큼만 사이를 두고 시작한다", () => {
    for (const load of [null, { ...free, cpuPct: null }, { ...free, freeMemory: null }]) {
      expect(plan([ran("a", 5), item("b")], { load })).toMatchObject({ start: [], why: { b: "busy" } });
      const old = (id: string) => item(id, { since: NOW - LANE.readMs });
      expect(plan([ran("a", 5), old("b"), old("c")], { load })).toMatchObject({ start: ["b"], why: { c: "busy" } });
      expect(plan([ran("a", 5), ran("c", 5), ran("d", 5), old("b")], { load })).toMatchObject({ start: [], why: { b: "ahead" } });
    }
  });
  test("10분을 기다려도 여유가 나지 않으면, 메모리 압박이 없을 때 크기로 정한 수까지는 시작한다. 종일 한 줄로 서지 않는다", () => {
    const old = item("b", { since: NOW - LANE.relaxMs });
    for (const load of [{ cpuPct: 100 }, { freeMemory: 0.02 }]) {
      expect(plan([ran("a", 20), item("b", { since: NOW - LANE.relaxMs + 1 })], { load: { ...free, ...load } }).start).toEqual([]);
      expect(plan([ran("a", 20), old], { load: { ...free, ...load } }).start).toEqual(["b"]);
      expect(plan([ran("a", 20), ran("c", 20), ran("d", 20), old], { load: { ...free, ...load } }).start).toEqual([]);
      // macOS 가 모자란다고 하거나 압박을 모르면 풀지 않는다. 하나만 들어가는 크기의 Mac 도 그대로다.
      for (const pressure of [2, 4, null]) expect(plan([ran("a", 20), old], { load: { ...free, ...load, pressure } }).start).toEqual([]);
      expect(plan([ran("a", 20), old], { load: { ...free, ...load }, size: { cores: 8, memoryBytes: 8 * GB } }).start).toEqual([]);
    }
    // 방금 시작한 일이 얼마나 쓰는지 드러난 뒤에 하나씩 더한다.
    expect(plan([ran("a", 4), old], { load: { ...free, freeMemory: 0.02 } }).start).toEqual([]);
    expect(plan([ran("a", 20), old, item("c", { since: NOW - LANE.relaxMs })], { load: { ...free, cpuPct: 100 } }).start).toEqual(["b"]);
  });
  test("정한 수가 있으면 여유를 보지 않고 그 수만큼", () => {
    expect(plan([item("a"), item("b"), item("c")], { slots: 2, load: { ...free, cpuPct: 99 } }).start).toEqual(["a", "b"]);
  });
  test("오래 도는 일은 최대 시간이 지나면 자리로 세지 않는다", () => {
    expect(plan([ran("a", 41), item("b")], { slots: 1 }).start).toEqual(["b"]);
    expect(plan([ran("a", 39), item("b")], { slots: 1 }).start).toEqual([]);
  });
});

describe("차례", () => {
  const order = (items: LaneItem[], lastAlone: string | null = null) => laneOrder({ now: NOW, items, lastAlone }).map(one => one.id);
  test("절반을 넘게 기다린 것, 대표가 직접 시킨 것, 온 차례", () => {
    expect(order([item("new", { since: NOW - MIN }), item("owner", { owner: true }), item("old", { since: NOW - 11 * MIN }), item("first", { since: NOW - 2 * MIN })])).toEqual(["old", "owner", "first", "new"]);
  });
  test("한 프로젝트가 혼자 도는 일을 이어서 하면 다른 프로젝트가 먼저다", () => {
    const again = item("again", { kind: "alone", since: NOW - 3 * MIN }), other = item("other", { projectId: "p2" });
    expect(order([again, other], "p1")).toEqual(["other", "again"]);
    expect(order([again], "p1")).toEqual(["again"]);
    // 다른 프로젝트의 일이 끊이지 않아도 10분이 지나면 온 차례로 선다.
    expect(order([{ ...again, since: NOW - 10 * MIN }, other], "p1")).toEqual(["again", "other"]);
  });
  test("셸은 20분이 지나면 무엇이 돌든 시작한다. 맡긴 일은 저절로 시작하지 않는다", () => {
    const alone = ran("alone", 5, { kind: "alone", maxMs: 30 * MIN });
    expect(plan([alone, item("shell", { since: NOW - 20 * MIN })]).raw).toEqual([{ id: "shell", late: true }]);
    expect(plan([alone, item("handed", { since: NOW - 300 * MIN, shell: false })])).toMatchObject({ start: [], why: { handed: "alone" } });
  });
});

describe("PM 에게 보이는 수(laneRoom)", () => {
  const room = (over: Partial<MacLoad> = {}, started: number[] = [], cores = 12, gb = 64, slots: number | null = null) => laneRoom({ now: NOW, size: { cores, memoryBytes: gb * GB }, load: { ...free, ...over }, slots, started });
  test("한가하면 크기로 정한 수, 도는 일이 코어를 적게 쓰면 그보다 많다", () => {
    expect([room(), room({ freeMemory: 0.44 }, [], 8, 8), room({ freeMemory: 0.5 }, [], 10, 16)].map(one => one.count)).toEqual([3, 1, 2]);
    expect(room({ cpuPct: 40 }, [1, 2, 3, 4].map(i => NOW - (5 + i) * MIN)).count).toBeGreaterThan(4);
    expect(room({ cpuPct: 100 }, [NOW - 5 * MIN, NOW - 6 * MIN]).count).toBe(3);
  });
  test("모자라거나 전기를 아끼면 하나다. 모자란 까닭을 준다", () => {
    expect(room({ pressure: 2 })).toEqual({ count: 1, short: "memory" });
    expect(room({ freeMemory: 0.05 })).toEqual({ count: 1, short: "memory" });
    expect(room({ freeDisk: 0.02 })).toEqual({ count: 1, short: "disk" });
    expect(room({ saving: true })).toEqual({ count: 1, short: null });
    expect(room({ freeMemory: 0.3 }, [], 8, 8)).toEqual({ count: 1, short: null });
    expect(room({ cpuPct: null })).toEqual({ count: 3, short: null });
    expect([room({}, [], 12, 64, 2).count, room({ pressure: 4 }, [], 12, 64, 2).count]).toEqual([2, 1]);
  });
});
test("저장 공간은 5% 아래이면서 25GB 도 남지 않았을 때 모자란 것으로 본다. 남은 크기를 모르면 비율만 본다", () => {
  const second = (over: Partial<MacLoad>) => plan([ran("a", 5), item("b")], { load: { ...free, ...over } });
  expect(second({ freeDisk: 0.04, freeDiskBytes: 80 * GB }).start).toEqual(["b"]);
  expect(second({ freeDisk: 0.01, freeDiskBytes: 24 * GB }).why).toEqual({ b: "disk" });
  expect(second({ freeDisk: 0.1, freeDiskBytes: 24 * GB }).start).toEqual(["b"]);
  expect(second({ freeDisk: 0.04 }).why).toEqual({ b: "disk" });
});

test("맨 앞의 무거운 일이 기다리면 뒤의 것도 지나가지 못하고, 도는 일이 다 끝나면 Mac 이 바빠도 시작한다. 끝없이 밀리지 않는다", () => {
  // 압박을 모르면 10분이 지나도 여유 없이 더 시작하지 않는다.
  const busy = { load: { ...free, cpuPct: 100, pressure: null } }, head = item("head", { since: NOW - 60 * MIN, shell: false }), next = [1, 2, 3].map(i => item(`n${i}`, { since: NOW - i }));
  expect(plan([ran("a", 5), head, ...next], busy)).toMatchObject({ start: [], why: { head: "busy", n1: "busy" } });
  expect(plan([head, ...next], busy).start).toEqual(["head"]);
  // 새 일이 1분마다 오고 도는 일이 늘 Mac 을 채워도, 먼저 온 것부터 하나씩 시작한다.
  let items: LaneItem[] = [ran("r", 5)], started: string[] = [];
  for (let minute = 0; minute < 240; minute++) {
    const now = NOW + minute * MIN;
    items = items.filter(one => one.startedAt === null || now - one.startedAt < 10 * MIN);
    items.push(item(`w${minute}`, { since: now, shell: false, owner: minute % 2 === 0 }));
    for (const { id } of planLane({ now, items, size: { cores: 12, memoryBytes: 64 * GB }, load: { ...free, cpuPct: 100, pressure: null }, slots: null, lastAlone: null }).start) { items = items.map(one => one.id === id ? { ...one, startedAt: now } : one); started.push(id); }
  }
  expect(started.length).toBeGreaterThan(20);
  // 대표가 시킨 일이 앞설 수 있는 것은 처음 10분뿐이다.
  const numbers = started.map(id => Number(id.slice(1)));
  for (let i = 1; i < numbers.length; i++) expect(numbers[i]!).toBeGreaterThan(numbers[i - 1]! - 11);
});

describe("혼자 도는 일", () => {
  const alone = (over: Partial<LaneItem> = {}) => item("alone", { kind: "alone", maxMs: 30 * MIN, shell: false, ...over });
  test("도는 동안 무거운 일도 짧은 시험도 시작하지 않는다", () => {
    expect(plan([ran("alone", 1, { kind: "alone" }), item("b"), item("m", { kind: "mid" })])).toMatchObject({ start: [], why: { b: "alone", m: "alone" } });
  });
  test("앞의 일이 곧 끝나면 새 일을 막고 비운다", () => {
    expect(plan([ran("a", 3, { typicalMs: 8 * MIN }), alone({ since: NOW - MIN }), item("b")])).toMatchObject({ start: [], why: { alone: "ahead", b: "alone" } });
  });
  test("앞의 일이 오래 남았으면 막지 않는다", () => {
    expect(plan([ran("a", 3, { typicalMs: 30 * MIN }), alone({ since: NOW - MIN }), item("b")])).toMatchObject({ start: ["b"], why: { alone: "ahead" } });
  });
  test("남은 시간을 모르면 10분만 막는다", () => {
    expect(plan([ran("a", 20), alone({ since: NOW - 9 * MIN }), item("b")]).start).toEqual([]);
    expect(plan([ran("a", 20), alone({ since: NOW - 10 * MIN }), item("b")]).start).toEqual(["b"]);
  });
  test("30분을 기다렸으면 앞의 일이 오래 남았어도 비운다. 긴 빌드가 엇갈려 이어져도 재기가 끝없이 밀리지 않는다", () => {
    const long = [ran("a", 3, { typicalMs: 30 * MIN }), ran("c", 20)];
    expect(plan([...long, alone({ since: NOW - 29 * MIN }), item("b")]).start).toEqual(["b"]);
    expect(plan([...long, alone({ since: NOW - 30 * MIN }), item("b")])).toMatchObject({ start: [], why: { alone: "ahead", b: "alone" } });
  });
  test("비우는 동안에도 앞의 무거운 일이 도는 사이의 짧은 시험은 보낸다. 무거운 일이 끝나면 막는다", () => {
    const wait = alone({ since: NOW - MIN }), short = item("m", { kind: "mid" });
    expect(plan([ran("a", 3, { typicalMs: 8 * MIN }), wait, short, item("b")])).toMatchObject({ start: ["m"], why: { b: "alone" } });
    expect(plan([ran("n", 1, { kind: "mid" }), wait, short])).toMatchObject({ start: [], why: { m: "alone" } });
  });
  test("전에 30분을 넘긴 일은 비워 주지 않는다", () => {
    expect(plan([ran("a", 3, { typicalMs: 8 * MIN }), alone({ since: NOW - MIN, typicalMs: 31 * MIN }), item("b")]).start).toEqual(["b"]);
    expect(plan([ran("alone", 1, { kind: "alone", typicalMs: 31 * MIN }), item("b")]).start).toEqual(["b"]);
  });
  test("최대 시간을 넘겨 도는 일이 있으면 비우지 않고 보통의 차례로 돈다", () => {
    const long = ran("long", 50);
    expect(plan([long, alone(), item("b")], { slots: 2 }).start).toEqual(["alone", "b"]);
    expect(plan([long, ran("a", 3), alone()], { slots: 1 })).toMatchObject({ start: [], why: { alone: "ahead" } });
  });
  test("앱 밖의 프로그램이 바쁘면 5분까지 기다리고, 그동안 다른 일은 시작한다. 그 뒤에는 시작하고 적는다", () => {
    const busy = { load: { ...free, cpuPct: 40 } };
    expect(plan([alone(), item("b", { since: NOW + 1 })], busy)).toMatchObject({ start: ["b"], why: { alone: "busy" } });
    expect(plan([alone({ since: NOW - 5 * MIN })], busy).raw).toEqual([{ id: "alone", late: false, crowdedPct: 40 }]);
    expect(plan([alone()]).raw).toEqual([{ id: "alone", late: false }]);
  });
});

describe("흉내", () => {
  const work = (key: string) => WORKS.find(one => one.key === key)!, big = MACS.find(one => one.gb === 64)!;
  test("처음부터 켜는 크기에서는 줄이 없을 때보다 늦게 끝나지 않는다. 문서 일에는 아무것도 더하지 않는다", () => {
    for (const strain of [4, 12]) for (const one of WORKS) if (laneDefaultOn({ cores: one.mac.cores, memoryBytes: one.mac.gb * GB })) {
      const row = compare(one, { ...WORLD, strain }, one.mac, 40);
      expect(row.late.minutes).toBeLessThanOrEqual(row.off.endMin * 0.01);
      if (one.key === "c") expect(row.new).toEqual(row.off);
    }
  }, 120_000);
  test("큰 일 여섯이 한꺼번에 와도 한 줄로 서지 않는다: 줄이 없을 때만큼 빨리 끝나고, 가장 오래 기다린 일도 한 시간을 넘지 않는다", () => {
    const row = compare(work("f"), WORLD, big, 40);
    expect(row.late.minutes).toBeLessThanOrEqual(row.off.endMin * 0.02);
    expect(row.new.worstWaitMin).toBeLessThan(60);
    expect(row.new.memoryShort).toBeLessThan(row.off.memoryShort);
  }, 120_000);
  test("셸의 빌드 스무 개가 한꺼번에 와도 20분 뒤에 몰려 시작하지 않는다", () => {
    const row = compare(work("i"), WORLD, big, 40);
    expect(row.new.peakLoad).toBeLessThan(big.cores * 4);
    expect(row.new.endMin).toBeLessThan(row.off.endMin / 2);
  }, 120_000);
  test("여유를 늘 모자라게 읽어도 한 줄로 굳지 않는다", () => {
    const blindTo = (load: Partial<MacLoad>) => ((input: LaneInput) => planLane({ ...input, load: { ...input.load!, ...load } })) as never;
    for (const load of [{ cpuPct: 100 }, { freeMemory: 0.02 }]) expect(compare(work("f"), WORLD, big, 20, blindTo(load)).before!.endMin).toBeLessThan(300);
  }, 120_000);
});
