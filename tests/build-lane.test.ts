/** 0.4.0(S3): 빌드 줄(server/build-lane.ts). 차례·상한·되찾기는 가짜 시계와 프로세스 목록으로, 서로 기다리는 경우는 실제 셸로 본다. 진짜 빌드 대신 이름만 같은 작은 스크립트를 쓴다. */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILD_LIMITS, BuildLane, installBuildLane, type BuildLanePort } from "../server/build-lane.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import type { MacLoad } from "../server/lane-rules.ts";
import { recordMacJob } from "../server/mac-jobs.ts";
import type { MacMeter } from "../server/mac-load.ts";
import type { Proc } from "../server/process-tree.ts";
import { saveBuildQueueSetting } from "../server/project-flow.ts";
import { Store } from "../server/store.ts";
import type { BuildTicket } from "../shared/types.ts";
import { capabilities } from "./fixtures/capabilities.ts";

const ready = capabilities();
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const GiB = 1024 ** 3;

function setup(options: { slots?: 1 | 2 | 3; auto?: boolean; meter?: MacMeter; hand?: boolean; on?: boolean; real?: boolean; limits?: BuildLanePort["limits"] } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-build-lane-"))), run = join(home, "run");
  mkdirSync(run);
  const db = openDb(join(home, "iamceo.db")), store = new Store(db, new Bus());
  const project = store.createProject({ name: "시범 앱", cwd: home });
  const [a, b, c] = ["하나", "둘", "셋"].map((name, i) => store.createMember({ projectId: project.id, handle: `m${i}`, name, kind: "worker", cwd: home }));
  saveBuildQueueSetting(store, { enabled: options.on !== false, ...(options.auto ? {} : { slots: options.slots ?? 1 }) });
  const world = { at: Date.now(), free: 100 * GiB as number | null, owner: new Set<string>(), ready: new Map<string, string[]>(), procs: [] as Proc[] | null, resumed: [] as string[] };
  const open = () => {
    const lane = installBuildLane(store, new BuildLane({ store, runDir: run, freeBytes: () => world.free, ownerTurn: id => world.owner.has(id), readyNow: id => world.ready.get(id) ?? [], resumed: id => { world.resumed.push(id); }, canHand: () => options.hand === true, meter: options.meter,
      now: () => options.real ? Date.now() : world.at, limits: { pollMs: 40, checkMs: 10, ...options.limits, ...(options.real ? {} : { sweepMs: 3_600_000 }) },
      ...(options.real ? {} : { table: { list: async pids => world.procs && world.procs.filter(p => !pids || pids.includes(p.pid)), listening: async () => [], folders: async () => new Map(), commands: async () => new Map(), signal: () => { throw new Error("신호를 보내면 안 된다"); } } }) }));
    store.setBuildWait(id => lane.waitOf(id));
    return lane;
  };
  const lane = open();
  cleanups.push(() => { lane.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
  let calls = 0;
  const ask = (member: { id: string }, command = "swift build", on = lane) => on.request(member, { command, cwd: home, toolUseId: `t${++calls}`, background: false });
  /** 셸이 자기 번호를 적었다. */
  const start = (ticket: BuildTicket, pid: number, startedAt = Date.now()) => {
    if (ticket.state !== "granted") throw new Error(`차례가 아닙니다: ${ticket.state}`);
    writeFileSync(/> '([^']+)'/.exec(ticket.prefix)![1]!, `${pid}\n`);
    world.procs!.push({ pid, ppid: 1, pgid: pid, uid: 501, tty: null, bytes: 0, started: `시작 ${pid} ${startedAt}`, startedAt, command: "sh" });
  };
  const end = (pid: number) => { world.procs = world.procs!.filter(p => p.pid !== pid); };
  const texts = (id: string) => store.listActivity(id, 50).map(row => row.textCode).filter(Boolean);
  return { home, run, store, lane, open, world, a: a!, b: b!, c: c!, ask, start, end, texts };
}
const ticketOf = (ticket: BuildTicket) => (ticket as { ticket: string }).ticket;

describe("줄", () => {
  test("빌드가 아니면 통과, 첫 빌드는 바로, 다음은 앞의 것이 끝난 뒤", async () => {
    const t = setup();
    expect(t.ask(t.a, "git status")).toEqual({ state: "pass" });
    const first = t.ask(t.a);
    expect(first.state).toBe("granted");
    expect((first as { prefix: string }).prefix).toBe(`echo $$ > '${t.run}/build/${ticketOf(first)}.pid'; renice -n 10 -p $$ >/dev/null 2>&1\n`);
    const second = t.ask(t.b, "xcodebuild test");
    expect(second).toMatchObject({ state: "queued", ahead: 1 });
    expect(t.store.getMember(t.b.id)?.buildWait).toEqual({ since: new Date(t.world.at).toISOString(), ahead: 1, label: "xcodebuild test" });
    expect(t.store.getMember(t.a.id)).not.toHaveProperty("buildWait");
    t.start(first, 900);
    await t.lane.sweep();
    expect(t.lane.state()).toMatchObject({ enabled: true, slots: 1, running: [{ memberId: t.a.id, label: "swift build" }], waiting: [{ memberId: t.b.id, ahead: 1 }] });
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "queued", ahead: 1 });
    t.end(900);
    await t.lane.sweep();
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "granted" });
    expect(t.store.getMember(t.b.id)).not.toHaveProperty("buildWait");
    expect(t.world.resumed).toContain(t.b.id);
    expect(readdirSync(join(t.run, "build")).filter(name => name.startsWith(ticketOf(first)))).toEqual([]);
  });

  test("기다리는 동안 자리가 나면 물음이 끝나기 전에 답한다", async () => {
    const t = setup({ limits: { pollMs: 5_000, checkMs: 5_000 } }), first = t.ask(t.a), second = t.ask(t.b);
    t.start(first, 900);
    await t.lane.sweep();
    const began = Date.now(), waiting = t.lane.wait(t.b, ticketOf(second));
    t.end(900);
    await t.lane.sweep();
    expect(await waiting).toMatchObject({ state: "granted" });
    expect(Date.now() - began).toBeLessThan(2_000);
  });

  test("대표의 요청을 실은 팀이 먼저, 나머지는 온 차례, 상한의 절반을 넘게 기다린 것은 맨 앞", () => {
    const t = setup();
    t.ask(t.c);
    const old = t.ask(t.a); t.world.at += 1_000;
    t.ask(t.b);
    const order = () => t.lane.state().waiting.map(one => one.memberId);
    expect(order()).toEqual([t.a.id, t.b.id]);
    t.world.owner.add(t.b.id);
    expect(order()).toEqual([t.b.id, t.a.id]);
    t.world.at += BUILD_LIMITS.waitMs / 2 - 1_000;
    expect(order()).toEqual([t.a.id, t.b.id]);
    expect(old.state).toBe("queued");
  });

  test("자리 수만큼 함께 돌고, 백그라운드 빌드도 자리를 쥔다", () => {
    const t = setup({ slots: 2 });
    expect(t.lane.request(t.a, { command: "swift build", cwd: t.home, toolUseId: "x", background: true }).state).toBe("granted");
    expect(t.ask(t.b).state).toBe("granted");
    expect(t.ask(t.c)).toMatchObject({ state: "queued", ahead: 2 });
  });

  test("같은 도구 호출이 두 번 물어도 자리는 하나다", () => {
    const t = setup(), body = { command: "swift build", cwd: t.home, toolUseId: "same", background: false };
    expect(ticketOf(t.lane.request(t.a, body))).toBe(ticketOf(t.lane.request(t.a, body)));
    expect(t.lane.state().running).toHaveLength(1);
  });

  test("먼저 하게 하기는 자리가 없어도 바로 시작하게 한다. 꺼져 있으면 거절한다", async () => {
    const t = setup();
    t.ask(t.a);
    const second = t.ask(t.b);
    expect(t.lane.skip(ticketOf(second)).waiting).toEqual([]);
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "granted" });
    expect(() => t.lane.skip("bt_none")).not.toThrow();
    saveBuildQueueSetting(t.store, { enabled: false });
    expect(() => t.lane.skip(ticketOf(second))).toThrow("꺼져");
  });
});

describe("빌드를 막지 않는다", () => {
  test("20분을 기다렸으면 차례가 아니어도 시작하고 활동에 남긴다. 짧게 기다린 것은 남기지 않는다", async () => {
    const t = setup(), first = t.ask(t.a), second = t.ask(t.b);
    t.start(first, 900); await t.lane.sweep();
    t.world.at += BUILD_LIMITS.waitMs - 1;
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "queued" });
    t.world.at += 1;
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "granted" });
    expect(t.texts(t.b.id)).toEqual(["activity.build_waited_out"]);
    const third = t.ask(t.c);
    t.end(900); t.start(await t.lane.wait(t.b, ticketOf(second)), 901);
    await t.lane.sweep(); t.end(901); t.world.at += 5_000; await t.lane.sweep();
    expect(await t.lane.wait(t.c, ticketOf(third))).toMatchObject({ state: "granted" });
    expect(t.texts(t.c.id)).toEqual([]);
  });

  test("40분이 지나면 자리만 놓고 신호는 보내지 않는다. swift run 은 10분이다", async () => {
    const t = setup(), first = t.ask(t.a);
    t.start(first, 900); await t.lane.sweep();
    t.world.at += 39 * 60_000; await t.lane.sweep();
    expect(t.lane.state().running).toHaveLength(1);
    t.world.at += 60_000; await t.lane.sweep();
    expect(t.lane.state().running).toHaveLength(0);
    t.start(t.ask(t.b, "swift run App"), 901); await t.lane.sweep();
    t.world.at += 10 * 60_000; await t.lane.sweep();
    expect(t.lane.state().running).toHaveLength(0);
    expect(t.world.procs!.map(p => p.pid)).toEqual([900, 901]);
  });

  test("자리를 받고 60초 안에 시작하지 않으면 놓는다. 늦게 시작하면 그때부터 센다", async () => {
    const t = setup({ limits: { pollMs: 5_000 } }), first = t.ask(t.a), waiting = t.lane.wait(t.b, ticketOf(t.ask(t.b)));
    t.world.at += 59_000; await t.lane.sweep();
    expect(t.lane.state().running.map(one => one.memberId)).toEqual([t.a.id]);
    t.world.at += 1_000; await t.lane.sweep();
    expect(await waiting).toMatchObject({ state: "granted" });
    t.start(first, 900); await t.lane.sweep();
    expect(t.lane.state().running.map(one => one.memberId).sort()).toEqual([t.a.id, t.b.id].sort());
  });

  test("다시 묻지 않는 훅과 끊긴 훅은 줄에서 빠진다", async () => {
    const t = setup(), stop = new AbortController();
    t.ask(t.a);
    const second = t.ask(t.b), third = t.ask(t.c);
    const waiting = t.lane.wait(t.b, ticketOf(second), stop.signal);
    stop.abort();
    expect(await waiting).toEqual({ state: "pass" });
    expect(t.lane.state().waiting.map(one => one.memberId)).toEqual([t.c.id]);
    t.world.at += 15_000; await t.lane.sweep();
    expect(t.lane.state().waiting).toEqual([]);
    expect(t.lane.wait(t.c, ticketOf(third))).rejects.toMatchObject({ status: 404, code: "build_ticket_gone" });
    expect(t.lane.wait(t.b, ticketOf(third))).rejects.toMatchObject({ status: 404 });
  });

  test("프로세스 목록을 읽지 못하면 자리를 놓지 않는다", async () => {
    const t = setup(), first = t.ask(t.a);
    t.start(first, 900); await t.lane.sweep();
    t.world.procs = null; await t.lane.sweep();
    expect(t.lane.state().running).toHaveLength(1);
  });
});

test("새 글이 왔을 때만 기다림을 끝내고 거절한다. 줄 수 없으면 계속 기다린다", async () => {
  const t = setup(), first = t.ask(t.a), second = t.ask(t.b);
  t.world.ready.set(t.a.id, ["d1"]);
  expect(first.state).toBe("granted");
  expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "queued" });
  t.world.ready.set(t.b.id, ["d2"]);
  expect(await t.lane.wait(t.b, ticketOf(second))).toEqual({ state: "deny", reason: "새 글이 왔습니다. 읽고 나서 필요하면 빌드를 다시 하세요." });
  expect(t.lane.state().waiting).toEqual([]);
  // 같은 글로는 다시 거절하지 않는다. 새 글이 더 오면 한 번 더 알린다.
  const again = t.ask(t.b);
  expect(await t.lane.wait(t.b, ticketOf(again))).toMatchObject({ state: "queued" });
  t.world.ready.set(t.b.id, ["d2", "d3"]);
  expect(await t.lane.wait(t.b, ticketOf(again))).toMatchObject({ state: "deny" });
});

test("서브에이전트의 빌드는 새 글이 와도 거절하지 않는다. 주 세션의 빌드는 그 뒤에도 거절한다", async () => {
  const t = setup(); t.ask(t.a);
  t.world.ready.set(t.b.id, ["d1"]);
  const sub = t.lane.request(t.b, { command: "swift build", cwd: t.home, toolUseId: "sub", background: false, subagent: true });
  expect(await t.lane.wait(t.b, ticketOf(sub))).toMatchObject({ state: "queued" });
  expect(await t.lane.wait(t.b, ticketOf(t.ask(t.b)))).toMatchObject({ state: "deny" });
});

test("끝났다고 적으면 셸이 살아 있어도 자리를 놓는다: 살피기 전에 끝난 짧은 빌드와 돌던 빌드", async () => {
  const t = setup({ slots: 2 }), short = t.ask(t.a), long = t.ask(t.b);
  const done = (ticket: BuildTicket) => writeFileSync(join(t.run, "build", `${ticketOf(ticket)}.pid`), "done\n");
  t.start(short, 900); done(short);
  t.start(long, 901);
  await t.lane.sweep();
  expect(t.lane.state().running.map(one => one.memberId)).toEqual([t.b.id]);
  done(long);
  await t.lane.sweep();
  expect(t.lane.state().running).toEqual([]);
  expect(t.world.procs!.map(p => p.pid)).toEqual([900, 901]);
  expect(readdirSync(join(t.run, "build"))).toEqual([]);
});

test("저장 공간이 3GB 아래면 거절하고, 모르면 막지 않는다", () => {
  const t = setup();
  t.world.free = 3 * GiB - 1;
  expect(t.ask(t.a)).toMatchObject({ state: "deny", reason: expect.stringContaining("3.0GB") });
  expect(t.ask(t.a, "git status")).toEqual({ state: "pass" });
  expect(t.lane.state().running).toEqual([]);
  t.world.free = null;
  expect(t.ask(t.a).state).toBe("granted");
});

describe("꺼진 서버", () => {
  test("설정이 꺼져 있거나 능력 값이 꺼져 있으면 늘 통과이고 파일도 남기지 않는다", () => {
    const t = setup({ on: false });
    t.world.free = 0;
    expect(t.ask(t.a)).toEqual({ state: "pass" });
    saveBuildQueueSetting(t.store, { enabled: true });
    ready.buildQueue = false;
    try { expect(t.ask(t.a)).toEqual({ state: "pass" }); } finally { ready.buildQueue = true; }
    expect(existsSync(join(t.run, "build"))).toBe(false);
    expect(t.lane.state()).toEqual({ enabled: true, slots: 1, running: [], waiting: [] });
  });
  test("기다리는 중에 끄면 기다리던 것이 바로 시작한다", async () => {
    const t = setup(), second = (t.ask(t.a), t.ask(t.b));
    saveBuildQueueSetting(t.store, { enabled: false });
    t.lane.changed();
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "granted" });
  });
});

describe("다시 켜진 뒤", () => {
  test("도는 자리는 되찾고, 기다리던 훅은 처음부터 다시 선다", async () => {
    const t = setup(), first = t.ask(t.a), second = t.ask(t.b);
    t.start(first, 900); await t.lane.sweep();
    t.lane.close();
    const next = t.open(); cleanups.push(() => next.close());
    await next.sweep();
    expect(next.state().running).toMatchObject([{ ticket: ticketOf(first), memberId: t.a.id, label: "swift build" }]);
    expect(next.wait(t.b, ticketOf(second))).rejects.toMatchObject({ status: 404 });
    expect(t.ask(t.b, "swift test", next)).toMatchObject({ state: "queued", ahead: 1 });
    t.end(900); await next.sweep();
    expect(next.state()).toMatchObject({ running: [{ memberId: t.b.id }], waiting: [] });
  });
  test("같은 번호를 다른 프로그램이 다시 쓰면 우리 자리로 보지 않는다", async () => {
    const t = setup(), first = t.ask(t.a);
    t.start(first, 900, Date.now() + 60_000);
    await t.lane.sweep();
    expect(t.lane.state().running).toEqual([]);
    const second = t.ask(t.b);
    t.start(second, 901); await t.lane.sweep();
    t.end(901); t.world.procs!.push({ ...t.world.procs![0]!, pid: 901, started: "다른 시작" });
    await t.lane.sweep();
    expect(t.lane.state().running).toEqual([]);
  });
  test("깨진 기록과 상한이 지난 자리는 버린다", async () => {
    const t = setup(), first = t.ask(t.a);
    t.start(first, 900); t.lane.close();
    writeFileSync(join(t.run, "build", "bt_0123456789abcdef.json"), "{");
    t.world.at += 41 * 60_000;
    const next = t.open(); cleanups.push(() => next.close());
    expect(next.state().running).toEqual([]);
    expect(readdirSync(join(t.run, "build"))).toEqual([]);
  });
});

describe("이 Mac 에 맞춘 차례(0.5.0)", () => {
  const MIN = 60_000, load: MacLoad = { cpuPct: 10, pressure: 1, freeMemory: 0.6, freeDisk: 0.4, saving: false };
  const meter = (over: Partial<MacLoad> = {}, cores = 12, gb = 64) => { const now = { ...load, ...over }; return { now, size: { cores, memoryBytes: gb * GiB }, read: () => now, sample: async () => {} }; };
  const past = (t: ReturnType<typeof setup>, label: string, minutes: number) => { for (let i = 0; i < 2; i++) recordMacJob(t.store, { projectId: t.store.getMember(t.a.id)!.projectId, memberId: t.a.id, label, kind: "heavy", source: "hook", queuedAt: t.world.at, startedAt: t.world.at - minutes * MIN, endedAt: t.world.at, exitCode: 0, overlapped: false }); };
  const job = (t: ReturnType<typeof setup>, member: { id: string }, kind: "heavy" | "alone", ran: string[] = [], command = "bench") => t.lane.enterJob({ memberId: member.id, label: "재기", kind, command, since: t.world.at, owner: false, onGrant: () => { ran.push(member.id); } });

  test("여유가 있으면 함께 돌고, 모자라면 까닭을 보인다", async () => {
    const mac = meter(), t = setup({ auto: true, meter: mac });
    expect(t.lane.state()).toMatchObject({ auto: true, slots: 3 });
    expect(t.ask(t.a).state).toBe("granted");
    t.world.at += 30_000;
    mac.now.pressure = 2;
    expect(t.ask(t.b).state).toBe("queued");
    expect(t.store.getMember(t.b.id)!.buildWait).toMatchObject({ reason: "memory" });
    mac.now.pressure = 1; await t.lane.sweep();
    expect(t.lane.state().running).toHaveLength(2);
  });
  test("코어가 남으면 넷째도 시작한다. 그래도 옛 앱에는 1~3 만 보이고 도는 목록에는 모두 있다", async () => {
    const mac = meter({ cpuPct: 30 }), t = setup({ auto: true, meter: mac });
    for (const member of [t.a, t.b, t.c, t.a]) { expect(t.ask(member).state).toBe("granted"); t.world.at += 60_000; }
    expect(t.lane.state().running).toHaveLength(4);
    expect([1, 2, 3]).toContain(t.lane.state().slots);
    mac.now.cpuPct = 100;
    expect(t.ask(t.b).state).toBe("queued");
    expect(t.lane.state().waiting[0]).toMatchObject({ ahead: 4, reason: "busy" });
  });
  test("한꺼번에 맡겨도 몰려 시작하지 않고, 몫이 드러나는 대로 하나씩 더 시작한다", async () => {
    const mac = meter(), t = setup({ auto: true, meter: mac }), ran: string[] = [];
    for (let i = 0; i < 6; i++) job(t, [t.a, t.b, t.c][i % 3]!, "heavy", ran, `bench ${i}`);
    await Promise.resolve();
    expect(ran).toHaveLength(2);
    mac.now.cpuPct = 40; t.world.at += 20_000; await t.lane.sweep(); await Promise.resolve();
    expect(ran).toHaveLength(2);
    t.world.at += 40_000; await t.lane.sweep(); await Promise.resolve();
    expect(ran.length).toBeGreaterThan(2); expect(ran.length).toBeLessThan(6);
  });
  test("기다리는 일이 없으면 명령을 돌리지 않고 CPU 표본만 뜬다", async () => {
    const asked: string[] = [], mac = { ...meter(), sample: async () => { asked.push("sample"); }, glance: () => { asked.push("glance"); } }, t = setup({ auto: true, meter: mac }), first = t.ask(t.a);
    t.start(first, 900); await t.lane.sweep();
    expect(asked).toEqual(["glance"]);
    mac.now.cpuPct = 100; t.ask(t.b); await t.lane.sweep();
    expect(asked).toEqual(["glance", "sample"]);
  });
  test("10분 넘게 기다리면 까닭을 활동에 남기고, 그 뒤에는 한 시간마다 남긴다", async () => {
    const mac = meter({ pressure: 2 }), t = setup({ auto: true, meter: mac }), ran: string[] = [], first = t.ask(t.a);
    t.start(first, 900); await t.lane.sweep();
    const ticket = job(t, t.b, "heavy", ran), told = () => t.texts(t.b.id).filter(code => code!.startsWith("activity.build_waiting_"));
    t.world.at += 9 * MIN; await t.lane.sweep(); expect(told()).toEqual([]);
    t.world.at += MIN; await t.lane.sweep(); await t.lane.sweep(); expect(told()).toEqual(["activity.build_waiting_memory"]);
    expect(t.lane.factsOf(ticket)).toMatchObject({ reason: "memory" });
    mac.now.pressure = null; mac.now.cpuPct = 100;
    t.world.at += 20 * MIN; await t.lane.sweep(); expect(told()).toHaveLength(1);
    // 도는 일이 끝나지 않아도 40분이 지나면 판정에서 빠지므로 그때는 시작한다.
    t.world.at += 11 * MIN; await t.lane.sweep(); await Promise.resolve(); expect(ran).toEqual([t.b.id]);
    expect(t.lane.factsOf(ticket)).toMatchObject({ reason: "busy" });
  });
  test("오래 기다릴 것을 기록으로 알 때만 45초 뒤 한 번 돌려보내고, 다시 오면 처음 선 때를 이어 준다", async () => {
    const t = setup({ hand: true });
    past(t, "swift build", 12);
    t.ask(t.a);
    const second = t.ask(t.b), since = t.world.at;
    expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "queued" });
    t.world.at += 45_000;
    const back = await t.lane.wait(t.b, ticketOf(second));
    expect(back).toMatchObject({ state: "deny", reason: expect.stringContaining('job: "heavy"') });
    const again = t.ask(t.b);
    expect(t.lane.state().waiting[0]!.since).toBe(new Date(since).toISOString());
    t.world.at += 60_000;
    expect(await t.lane.wait(t.b, ticketOf(again))).toMatchObject({ state: "queued" });
  });
  test("기록이 없어도 스무 개가 상한에서 한꺼번에 시작하지 않는다: 다 되기 전에 한 번 돌려보내고, 맡기면 선 자리를 이어 준다", async () => {
    const mac = meter(), t = setup({ auto: true, meter: mac, hand: true }), crew = [t.a, t.b, t.c], asked = Array.from({ length: 20 }, (_, i) => ({ member: crew[i % 3]!, command: `swift build --product p${i}` })).map(one => ({ ...one, ticket: t.ask(one.member, one.command) }));
    mac.now.cpuPct = 100;
    const waiting = asked.filter(one => one.ticket.state === "queued"), since = new Date(t.world.at).toISOString();
    expect(waiting).toHaveLength(18);
    // 도는 둘은 끝나지 않는다.
    asked.filter(one => one.ticket.state === "granted").forEach((one, i) => t.start(one.ticket, 900 + i)); await t.lane.sweep();
    t.world.at += 19.5 * MIN;
    const back = await Promise.all(waiting.map(one => t.lane.wait(one.member, ticketOf(one.ticket))));
    expect(back.filter(one => one.state === "granted").length).toBeLessThanOrEqual(1);
    const denied = waiting.filter((_, i) => back[i]!.state === "deny");
    expect(denied.length).toBeGreaterThanOrEqual(17);
    expect(back.find(one => one.state === "deny")).toMatchObject({ reason: expect.stringContaining('job: "heavy"') });
    const ran: string[] = [];
    for (const one of denied.slice(1)) job(t, one.member, "heavy", ran, one.command);
    t.world.at += 5 * MIN; await t.lane.sweep(); await Promise.resolve();
    expect(ran.length).toBeLessThanOrEqual(1);
    expect(t.lane.state().waiting[0]!.since).toBe(since);
    // 그래도 셸로 다시 부르면 막지 않는다.
    expect(t.ask(denied[0]!.member, denied[0]!.command).state).toBe("granted");
  });
  test("맡길 수 없는 셸(서브에이전트, run 이 없는 팀장)은 지금처럼 20분에 시작한다", async () => {
    const t = setup({ hand: true }), first = t.ask(t.a);
    t.start(first, 900); await t.lane.sweep();
    const sub = t.lane.request(t.b, { command: "swift build", cwd: t.home, toolUseId: "sub", background: false, subagent: true });
    t.world.at += 19.6 * MIN; expect((await t.lane.wait(t.b, ticketOf(sub))).state).toBe("queued");
    t.world.at += MIN; expect((await t.lane.wait(t.b, ticketOf(sub))).state).toBe("granted");
  });
  test("이어 준 '처음 선 때'는 한 번만 쓴다. 끝난 뒤 같은 명령을 다시 돌리면 새로 선다", async () => {
    const t = setup({ hand: true });
    past(t, "swift build", 12);
    const first = t.ask(t.a), second = t.ask(t.b);
    t.world.at += 45_000;
    expect((await t.lane.wait(t.b, ticketOf(second))).state).toBe("deny");
    t.lane.release(ticketOf(first));
    const again = t.ask(t.b);
    expect(again.state).toBe("granted");
    t.world.at += 60_000; t.lane.release(ticketOf(again));
    t.ask(t.a); t.ask(t.c); t.world.at += 1_000; t.ask(t.b);
    expect(t.lane.state().waiting.map(one => one.memberId)).toEqual([t.c.id, t.b.id]);
    expect(t.lane.state().waiting[1]!.since).toBe(new Date(t.world.at).toISOString());
  });
  test("기록이 없거나 짧게 끝날 일이면 돌려보내지 않는다. 너무 긴 명령도 그렇다", async () => {
    for (const minutes of [0, 3, 12]) {
      const t = setup({ hand: true });
      if (minutes) past(t, "swift build", minutes);
      t.ask(t.a);
      const second = t.ask(t.b, minutes === 12 ? `swift build # ${"가".repeat(2_000)}` : "swift build");
      t.world.at += 60_000;
      expect(await t.lane.wait(t.b, ticketOf(second))).toMatchObject({ state: "queued" });
    }
  });
  test("혼자 도는 일이 있는 동안에만 짧은 시험도 서고, 표시 파일이 생겼다 없어진다", async () => {
    const t = setup(), flag = join(t.run, "build", "alone"), ran: string[] = [];
    expect(t.ask(t.b, "npx tsc --noEmit")).toEqual({ state: "pass" });
    const ticket = job(t, t.a, "alone", ran);
    await Promise.resolve();
    expect(ran).toEqual([t.a.id]); expect(existsSync(flag)).toBe(true);
    const waiting = t.ask(t.b, "npx tsc --noEmit");
    expect(waiting.state).toBe("queued");
    expect(t.store.getMember(t.b.id)!.buildWait).toMatchObject({ reason: "alone", label: "tsc" });
    t.lane.finishJob(ticket, { exitCode: 0, turnRunId: null });
    expect(await t.lane.wait(t.b, ticketOf(waiting))).toMatchObject({ state: "granted", prefix: expect.not.stringContaining("renice") });
    expect(existsSync(flag)).toBe(false);
  });
  test("맡긴 일은 20분이 지나도 저절로 시작하지 않고, 최대 시간이 지난 일은 다른 일을 막지 않는다", async () => {
    const t = setup(), ran: string[] = [], first = t.ask(t.a);
    t.start(first, 900); await t.lane.sweep();
    job(t, t.b, "heavy", ran);
    t.world.at += 30 * MIN; await t.lane.sweep();
    expect(ran).toEqual([]);
    t.world.at += 10 * MIN; await t.lane.sweep(); await Promise.resolve();
    expect(ran).toEqual([t.b.id]);
  });
  test("고르지 않은 서버의 처음 값은 Mac 의 크기로 정한다", () => {
    for (const [mac, on] of [[meter({}, 8, 8), true], [meter(), false]] as const) {
      const t = setup({ auto: true, meter: mac });
      t.store.db.query("DELETE FROM settings WHERE key = 'buildQueue'").run();
      expect(t.lane.state().enabled).toBe(on);
    }
  });
});

describe("실제 셸", () => {
  const files = (t: ReturnType<typeof setup>) => {
    const log = join(t.home, "log");
    writeFileSync(join(t.home, "gradlew"), `#!/bin/sh\necho "start $1" >> '${log}'\nsleep 0.4\necho "end $1" >> '${log}'\nexit 7\n`); chmodSync(join(t.home, "gradlew"), 0o755);
    return { log: () => readFileSync(log, "utf8").trim().split("\n") };
  };
  /** 훅이 하는 일: 차례를 받아 앞줄을 붙여 돌린다. */
  const build = async (t: ReturnType<typeof setup>, member: { id: string }, command: string) => {
    let ticket = t.ask(member, command);
    while (ticket.state === "queued") ticket = await t.lane.wait(member, ticket.ticket);
    const child = Bun.spawn(["/bin/zsh", "-c", (ticket.state === "granted" ? ticket.prefix : "") + command], { cwd: t.home, stdout: "ignore", stderr: "pipe" });
    const [error, code] = [await new Response(child.stderr).text(), await child.exited];
    expect(error).toBe("");
    return { state: ticket.state, code };
  };
  test("셋이 함께 불러도 하나씩 돌고, 종료 코드는 원래 명령의 것이다", async () => {
    const t = setup({ real: true, limits: { sweepMs: 50 } }), { log } = files(t);
    expect(await Promise.all([build(t, t.a, "./gradlew assembleA"), build(t, t.b, "./gradlew assembleB"), build(t, t.c, "./gradlew assembleC")])).toEqual([{ state: "granted", code: 7 }, { state: "granted", code: 7 }, { state: "granted", code: 7 }]);
    const lines = log();
    expect(lines).toHaveLength(6);
    for (let i = 0; i < 6; i += 2) expect(lines[i + 1]).toBe(lines[i]!.replace("start", "end"));
  }, 30_000);

  test("앞의 빌드를 기다리는 스크립트는 자리를 쥐지 않아 서로 멈추지 않는다", async () => {
    const t = setup({ real: true, limits: { sweepMs: 50 } }), { log } = files(t);
    // 첫째 팀은 둘째 팀의 빌드가 끝나기를 기다렸다가 자기 것을 빌드한다. 자리를 쥔 채 기다리면 둘 다 멈춘다.
    writeFileSync(join(t.home, "after.sh"), "until [ -f done ]; do sleep 0.05; done\n./gradlew assembleA\n");
    const first = build(t, t.a, "bash after.sh");
    await Bun.sleep(100);
    const second = await build(t, t.b, "./gradlew assembleB; touch done; exit 3");
    expect(second).toEqual({ state: "granted", code: 3 });
    expect(await first).toEqual({ state: "pass", code: 7 });
    expect(log()).toEqual(["start assembleB", "end assembleB", "start assembleA", "end assembleA"]);
  }, 30_000);
});
