/** 0.5.0: 무거운 일의 줄에 두 프로젝트가 한꺼번에 스무 개를 맡기고, 일이 갑자기 죽고, 끝나지 않고, 재는 값이 틀리고, 서버가 도중에 여러 번 다시 뜰 때. 시계·일·Mac 은 가짜이고 줄(server/build-lane.ts)은 진짜다. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuildLane, installBuildLane } from "../server/build-lane.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import type { MacLoad } from "../server/lane-rules.ts";
import { saveBuildQueueSetting } from "../server/project-flow.ts";
import { Store } from "../server/store.ts";

const SEC = 1_000, MIN = 60_000, GB = 1024 ** 3;
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const random = (seed: number) => () => { seed = seed * 1_103_515_245 + 12_345 & 0x7fffffff; return seed / 0x7fffffff; };

interface Job { id: number; project: number; kind: "heavy" | "alone"; ms: number; cores: number; gb: number; askedAt: number; startedAt: number | null; endedAt: number | null; ticket: string }
interface Way { seed: number; jobs: number; mac?: [cores: number, gb: number, baseGb: number]; /** 몇 분마다 서버를 kill -9 하는가. */ crashEvery?: number; die?: number; hang?: number[]; alone?: number; lie?: (load: MacLoad, now: number) => MacLoad | null; hours?: number }
async function storm(way: Way) {
  const [cores, gb, baseGb] = way.mac ?? [12, 64, 40], rand = random(way.seed), home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-lane-stress-"))), runDir = join(home, "run");
  mkdirSync(runDir);
  const db = openDb(join(home, "iamceo.db")), store = new Store(db, new Bus());
  const members = ["가", "나"].map((name, i) => { const project = store.createProject({ name, cwd: home }); return store.createMember({ projectId: project.id, handle: `m${i}`, name, kind: "worker", cwd: home }); });
  saveBuildQueueSetting(store, { enabled: true });
  const t0 = Date.now(), jobs: Job[] = [], out = { most: 0, peakCores: 0, overMemory: 0, idleWait: 0, aloneBroken: 0, order: [] as number[], crashes: 0 };
  let now = t0, lane: BuildLane, down = false;
  const live = () => jobs.filter(job => job.startedAt !== null && job.endedAt === null);
  const load = (): MacLoad => { const wanted = live().reduce((sum, job) => sum + job.cores * Math.min(1, (now - job.startedAt!) / 30_000), 1), used = baseGb + live().reduce((sum, job) => sum + job.gb * Math.min(1, (now - job.startedAt!) / 180_000), 0); return { cpuPct: Math.min(100, 100 * wanted / cores), freeMemory: Math.max(0, 1 - used / gb), pressure: used > gb ? 4 : used > gb * 0.92 ? 2 : 1, freeDisk: 0.4, saving: false }; };
  const open = () => { lane = installBuildLane(store, new BuildLane({ store, runDir, freeBytes: () => 100 * GB, ownerTurn: () => false, readyNow: () => [], resumed: () => {}, now: () => now, limits: { sweepMs: 3_600_000 }, meter: { size: { cores, memoryBytes: gb * GB }, read: () => (way.lie ?? (one => one))(load(), now), sample: async () => {} } })); };
  const enter = (job: Job) => { const mine = lane; job.ticket = lane.enterJob({ memberId: members[job.project]!.id, label: `일 ${job.id}`, kind: job.kind, command: `job ${job.id}`, since: job.askedAt, owner: false, startedAt: job.startedAt, onGrant: () => { if (mine !== lane || down) return; if (job.startedAt !== null) throw new Error("두 번 시작함"); job.startedAt = now; out.order.push(job.id); } }); };
  open();
  cleanups.push(() => { lane.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
  for (let id = 0; id < way.jobs; id++) jobs.push({ id, project: id % 2, kind: (way.alone ?? 0) > rand() ? "alone" : "heavy", ms: (4 + rand() * 12) * MIN, cores: 2 + rand() * (cores - 3), gb: 1 + rand() * 4, askedAt: now + id, startedAt: null, endedAt: null, ticket: "" });
  for (const job of jobs) enter(job);
  const done = () => jobs.every(job => job.endedAt !== null || way.hang?.includes(job.id) && job.startedAt !== null);
  for (; now - t0 < (way.hours ?? 24) * 60 * MIN && !done(); now += 5 * SEC) {
    if (way.crashEvery && now > t0 && (now - t0) % (way.crashEvery * MIN) === 0) {
      // 정리할 틈 없이 죽었다가 20초 뒤 다시 뜬다. 그 사이 끝난 일은 되찾을 때 놓는다.
      out.crashes++; down = true; lane!.close(); now += 20 * SEC; down = false; open();
      for (const job of jobs) if (job.startedAt !== null && job.endedAt === null) enter(job);
      for (const job of live()) if (now - job.startedAt! >= job.ms && !way.hang?.includes(job.id)) { job.endedAt = now; lane!.abandonJob(job.ticket); }
      for (const job of jobs) if (job.startedAt === null) enter(job);
    }
    for (const job of live()) if (!way.hang?.includes(job.id) && (now - job.startedAt! >= job.ms || (way.die ?? 0) > rand() * 720)) { job.endedAt = now; lane!.finishJob(job.ticket, { exitCode: now - job.startedAt! >= job.ms ? 0 : 137, turnRunId: null }); }
    await lane!.sweep(); await Promise.resolve();
    const on = live();
    out.most = Math.max(out.most, on.length); out.peakCores = Math.max(out.peakCores, on.reduce((sum, job) => sum + job.cores, 0));
    if (load().freeMemory === 0) out.overMemory += 5 / 60;
    if (!on.length && jobs.some(job => job.startedAt === null)) out.idleWait += 5 / 60;
    if (on.length > 1 && on.some(job => job.kind === "alone" && now - job.startedAt! < 30 * MIN) && !way.hang) out.aloneBroken++;
  }
  const wait = Math.max(...jobs.map(job => ((job.startedAt ?? now) - job.askedAt) / MIN));
  return { ...out, jobs, wait, minutes: (now - t0) / MIN, left: lane!.state(), finished: jobs.filter(job => job.endedAt !== null).length, files: readdirSync(join(runDir)).flatMap(name => name === "build" ? readdirSync(join(runDir, name)) : []) };
}
/** 두 프로젝트의 일이 번갈아 온 차례대로 시작했는가: 먼저 온 것이 이만큼 넘게 밀리지 않았다. */
const slip = (order: number[]) => Math.max(...order.map((id, at) => at - id));

describe("두 프로젝트가 한꺼번에 스무 개를 맡겨도", () => {
  test("온 차례대로 모두 끝나고, Mac 이 놀거나 넘치지 않으며, 자리가 남지 않는다", async () => {
    for (const seed of [1, 2, 3]) {
      const r = await storm({ seed, jobs: 20 });
      expect(r.finished).toBe(20); expect(r.order).toEqual([...r.order].sort((a, b) => a - b));
      expect(r.idleWait).toBeLessThan(1); expect(r.peakCores).toBeLessThan(12 * 4); expect(r.overMemory).toBeLessThan(2);
      expect(r.left).toMatchObject({ running: [], waiting: [] }); expect(r.files).toEqual([]);
      // 한 줄로 서는 것보다 훨씬 먼저 끝난다.
      expect(r.minutes).toBeLessThan(0.6 * r.jobs.reduce((sum, job) => sum + job.ms / MIN, 0));
    }
  }, 60_000);
  test("8GB Mac 에서는 하나씩 돌고, 메모리가 넘치지 않는다", async () => {
    const r = await storm({ seed: 4, jobs: 20, mac: [8, 8, 4.5] });
    expect(r).toMatchObject({ finished: 20, most: 1 });
  }, 60_000);
  test("일이 갑자기 죽어도 자리가 바로 난다", async () => {
    const r = await storm({ seed: 5, jobs: 20, die: 5 });
    expect(r.finished).toBe(20); expect(r.idleWait).toBeLessThan(1); expect(r.left).toMatchObject({ running: [], waiting: [] });
  }, 60_000);
  test("끝나지 않는 일이 셋 있어도 나머지는 모두 끝난다", async () => {
    const r = await storm({ seed: 6, jobs: 20, hang: [0, 1, 2] });
    expect(r.finished).toBe(17); expect(r.wait).toBeLessThan(360);
  }, 60_000);
  test("서버가 7분마다 kill -9 돼도 두 번 돌거나 차례가 바뀌지 않는다", async () => {
    const r = await storm({ seed: 7, jobs: 20, crashEvery: 7 });
    expect(r.crashes).toBeGreaterThan(5); expect(r.finished).toBe(20); expect(r.order).toHaveLength(20); expect(slip(r.order)).toBeLessThanOrEqual(1);
    expect(r.most).toBeLessThanOrEqual(6); expect(r.left).toMatchObject({ running: [], waiting: [] });
  }, 60_000);
  test("혼자 도는 일이 섞이고 서버가 다시 떠도, 그 일은 혼자 돈다", async () => {
    for (const seed of [8, 9]) { const r = await storm({ seed, jobs: 20, alone: 0.3, crashEvery: 11 }); expect(r).toMatchObject({ finished: 20, aloneBroken: 0 }); }
  }, 60_000);
});

describe("재는 값이 틀려도", () => {
  const ways: [string, (load: MacLoad, now: number) => MacLoad | null][] = [
    ["늘 비었다고", load => ({ ...load, cpuPct: 0, freeMemory: 0.9, pressure: 1 })], ["CPU 가 늘 찼다고", load => ({ ...load, cpuPct: 100 })], ["메모리가 늘 없다고", load => ({ ...load, freeMemory: 0.01, pressure: 1 })],
    ["아무것도 읽지 못한다고", () => null], ["읽혔다 안 읽혔다", (load, now) => Math.floor(now / 40_000) % 2 ? null : load],
  ];
  test.each(ways)("%s 읽어도 모두 끝나고, 한 줄로 굳거나 한꺼번에 몰리지 않는다", async (_, lie) => {
    const r = await storm({ seed: 10, jobs: 20, lie }), oneByOne = r.jobs.reduce((sum, job) => sum + job.ms / MIN, 0);
    expect(r.finished).toBe(20); expect(r.minutes).toBeLessThan(0.8 * oneByOne); expect(r.most).toBeLessThanOrEqual(8);
  }, 60_000);
});
