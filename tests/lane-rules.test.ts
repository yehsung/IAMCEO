/** 0.5.0: 무거운 일의 차례(server/lane-rules.ts)와, 다섯 사람의 흉내(scripts/lane-sim.ts)로 본 처음 값의 근거. */
import { describe, expect, test } from "bun:test";
import { average, PEOPLE, STRAINS } from "../scripts/lane-sim.ts";
import { LANE, laneDefaultOn, laneOrder, laneRoom, laneWidth, planLane, type LaneInput, type LaneItem, type MacLoad } from "../server/lane-rules.ts";

const MIN = 60_000, GB = 1024 ** 3, NOW = 1_000 * MIN;
const free: MacLoad = { cpuPct: 5, pressure: 1, freeMemory: 0.7, freeDisk: 0.4, saving: false };
const item = (id: string, over: Partial<LaneItem> = {}): LaneItem => ({ id, kind: "heavy", projectId: "p1", since: NOW, startedAt: null, maxMs: 40 * MIN, typicalMs: null, owner: false, shell: true, ...over });
const ran = (id: string, minutes: number, over: Partial<LaneItem> = {}) => item(id, { since: NOW - minutes * MIN, startedAt: NOW - minutes * MIN, ...over });
const plan = (items: LaneItem[], over: Partial<LaneInput> = {}) => {
  const { start, why } = planLane({ now: NOW, items, size: { cores: 12, memoryBytes: 64 * GB }, load: free, slots: null, lastStartAt: null, lastAlone: null, ...over });
  return { start: start.map(one => one.id), why: Object.fromEntries(why), raw: start };
};

describe("한 번에 돌릴 수", () => {
  test.each([[8, 8, 1], [8, 16, 2], [10, 16, 2], [10, 24, 2], [12, 64, 3], [32, 512, 3], [4, 64, 1]])("%d코어 %dGB → %d", (cores, gb, width) => expect(laneWidth({ cores, memoryBytes: gb * GB })).toBe(width as 1));
  test("크기를 모르거나 전기를 아낄 때는 하나", () => {
    expect(laneWidth(null)).toBe(1);
    expect(laneWidth({ cores: 12, memoryBytes: 64 * GB }, true)).toBe(1);
    expect(plan([ran("a", 5), item("b")], { load: { ...free, saving: true } }).start).toEqual([]);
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
  test("둘째부터는 한 몫의 여유가 있을 때만. 까닭을 준다", () => {
    const two = [ran("a", 5), item("b")];
    expect(plan(two).start).toEqual(["b"]);
    expect(plan(two, { load: { ...free, cpuPct: 100 } }).start).toEqual(["b"]);
    for (const [load, why] of [[{ pressure: null, freeMemory: null }, "busy"], [{ pressure: 2 }, "memory"], [{ freeMemory: 0.05 }, "memory"], [{ freeDisk: 0.02 }, "disk"]] as const)
      expect(plan(two, { load: { ...free, ...load } })).toMatchObject({ start: [], why: { b: why } });
  });
  test("방금 시작한 일이 얼마나 쓰는지 드러나기 전에는 하나 더 시작하지 않는다", () => {
    expect(plan([item("a"), item("b", { since: NOW + 1 })])).toMatchObject({ start: ["a"], why: { b: "busy" } });
    expect(plan([ran("a", 0), item("b")], { lastStartAt: NOW - LANE.settleMs }).start).toEqual(["b"]);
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
  });
  test("셸은 20분이 지나면 무엇이 돌든 시작한다. 맡긴 일은 저절로 시작하지 않는다", () => {
    const alone = ran("alone", 5, { kind: "alone", maxMs: 30 * MIN });
    expect(plan([alone, item("shell", { since: NOW - 20 * MIN })]).raw).toEqual([{ id: "shell", late: true }]);
    expect(plan([alone, item("handed", { since: NOW - 300 * MIN, shell: false })])).toMatchObject({ start: [], why: { handed: "alone" } });
  });
});

test("PM 에게 보이는 수(laneRoom)는 둘째 일을 실제로 시작하는지와 같다", () => {
  const sizes = [[8, 8], [10, 16], [12, 64]] as const, seen = new Set<number>();
  for (const [cores, gb] of sizes) for (const pressure of [null, 1, 2, 4]) for (const freeMemory of [null, 0.05, 0.1, 0.15, 0.3]) for (const [freeDisk, freeDiskBytes] of [[null, null], [0.4, 200 * GB], [0.04, 80 * GB], [0.04, 10 * GB]] as const) for (const saving of [false, true]) {
    const size = { cores, memoryBytes: gb * GB }, load: MacLoad = { cpuPct: 5, pressure, freeMemory, freeDisk, freeDiskBytes, saving }, room = laneRoom(load, laneWidth(size, saving));
    const second = plan([ran("a", 5), item("b")], { size, load }).start.length > 0;
    expect({ size, load, more: room > 1 }).toEqual({ size, load, more: second });
    seen.add(room);
  }
  expect([...seen].sort()).toEqual([1, 2, 3]);
});
test("저장 공간은 5% 아래이면서 25GB 도 남지 않았을 때 모자란 것으로 본다. 남은 크기를 모르면 비율만 본다", () => {
  const second = (over: Partial<MacLoad>) => plan([ran("a", 5), item("b")], { load: { ...free, ...over } });
  expect(second({ freeDisk: 0.04, freeDiskBytes: 80 * GB }).start).toEqual(["b"]);
  expect(second({ freeDisk: 0.01, freeDiskBytes: 24 * GB }).why).toEqual({ b: "disk" });
  expect(second({ freeDisk: 0.1, freeDiskBytes: 24 * GB }).start).toEqual(["b"]);
  expect(second({ freeDisk: 0.04 }).why).toEqual({ b: "disk" });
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

test("흉내: 처음부터 켜는 크기에서는 줄이 없을 때보다 늦게 끝나지 않는다. 문서 일에는 아무것도 더하지 않는다", () => {
  for (const person of PEOPLE) for (const { factor } of STRAINS) {
    const off = average(person, "off", factor, 40), next = average(person, "new", factor, 40);
    if (laneDefaultOn({ cores: person.cores, memoryBytes: person.gb * GB })) expect(next.endMin).toBeLessThanOrEqual(off.endMin * 1.01);
    if (person.key === "c") expect(next).toEqual(off);
  }
}, 120_000);
