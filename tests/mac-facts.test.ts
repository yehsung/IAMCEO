/** 0.5.0: PM 이 보는 이 Mac 의 사실(server/mac-facts.ts). 다른 프로젝트의 이름·명령·팀장이 새지 않는지와, 같은 줄을 거듭 싣지 않는지를 본다. */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuildLane, installBuildLane } from "../server/build-lane.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import type { MacLoad } from "../server/lane-rules.ts";
import { macJobOf, macRosterLine, takeMacNotice } from "../server/mac-facts.ts";
import { recordMacJob } from "../server/mac-jobs.ts";
import { saveBuildQueueSetting } from "../server/project-flow.ts";
import { Store } from "../server/store.ts";
import type { Delivery } from "../shared/types.ts";

const cleanups: (() => unknown)[] = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });
const GB = 1024 ** 3;

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-mac-facts-"))), db = openDb(join(home, "iamceo.db")), store = new Store(db, new Bus());
  mkdirSync(join(home, "run"));
  const mine = store.createProject({ name: "우리 앱", cwd: home }), theirs = store.createProject({ name: "비밀 프로젝트", cwd: home });
  const pm = store.createMember({ projectId: mine.id, handle: "pm", name: "PM", kind: "conductor", cwd: home }), dev = store.createMember({ projectId: mine.id, handle: "dev", name: "개발", kind: "worker", cwd: home });
  const other = store.createMember({ projectId: theirs.id, handle: "secret", name: "비밀 담당", kind: "worker", cwd: home });
  const world = { at: Date.now(), load: { cpuPct: 20, pressure: 1, freeMemory: 0.5, freeDisk: 0.4, saving: false } as MacLoad | null };
  saveBuildQueueSetting(store, { enabled: true });
  const lane = installBuildLane(store, new BuildLane({ store, runDir: join(home, "run"), freeBytes: () => null, ownerTurn: () => false, readyNow: () => [], resumed: () => {}, now: () => world.at, limits: { sweepMs: 3_600_000 },
    meter: { size: { cores: 12, memoryBytes: 64 * GB }, read: () => world.load, sample: async () => {} } }));
  cleanups.push(() => { lane.close(); db.close(); rmSync(home, { recursive: true, force: true }); });
  const job = (member: { id: string }, label: string, kind: "heavy" | "alone" = "heavy") => lane.enterJob({ memberId: member.id, label, kind, command: label, since: world.at, owner: false, onGrant: () => {} });
  const notice = (kind: Delivery["kind"] = "request", member = pm) => takeMacNotice(store, member, [{ kind, wake: true } as Delivery])?.text ?? null;
  return { store, lane, world, mine, theirs, pm, dev, other, job, notice };
}

test("한가하면 봉투에 아무것도 싣지 않고, roster 첫 줄은 60자 안이다", () => {
  const t = setup();
  expect(t.notice()).toBeNull();
  expect(macRosterLine(t.store)).toBe("이 Mac: 12코어·64GB · 여유 있음(CPU 20%) · 무거운 일은 한 번에 3개까지");
  t.world.load = { cpuPct: 100, pressure: 4, freeMemory: 0.01, freeDisk: 0.02, saving: false };
  expect([...macRosterLine(t.store)!].length).toBeLessThanOrEqual(60);
  expect(macRosterLine(t.store)).toBe("이 Mac: 12코어·64GB · 메모리 모자람·저장 공간 2% 남음 · 무거운 일은 한 번에 1개까지");
  // 줄이 꺼져 있어도 크기와 여유는 보인다. 무엇이 도는지는 모르므로 봉투에는 싣지 않는다.
  saveBuildQueueSetting(t.store, { enabled: false });
  expect(macRosterLine(t.store)).toContain("한 번에 1개까지"); expect(t.notice()).toBeNull();
  t.world.load = { ...t.world.load, pressure: 1, freeMemory: 0.5, freeDisk: 0.4 };
  expect(macRosterLine(t.store)).toContain("한 번에 3개까지");
});

test("첫 줄의 수는 지금 여유로 정한다. 모자라다고 적은 때는 늘 하나다", () => {
  const t = setup(), roomy = t.world.load!, many = (over: Partial<MacLoad>) => { t.world.load = { ...roomy, ...over }; const line = macRosterLine(t.store)!; return [Number(/한 번에 (\d)개까지$/.exec(line)![1]), /모자람|남음/.test(line)]; };
  expect(many({})).toEqual([3, false]);
  // 압박 단계가 보통이어도 남은 비율이 적으면 둘째가 시작하지 않는다.
  expect(many({ freeMemory: 0.1 })).toEqual([1, true]);
  expect(many({ pressure: 2 })).toEqual([1, true]);
  expect(many({ saving: true })).toEqual([1, false]);
  // 2TB 에서 40GB 가 남은 것은 모자란 것이 아니다. 10GB 는 모자라다.
  expect(many({ freeDisk: 0.02, freeDiskBytes: 40 * GB })).toEqual([3, false]);
  expect(many({ freeDisk: 0.005, freeDiskBytes: 10 * GB })).toEqual([1, true]);
  // 수를 고른 사람도 모자랄 때는 하나씩 나눈다. 배터리만으로는 고른 수를 바꾸지 않는다.
  saveBuildQueueSetting(t.store, { slots: 2 });
  expect(many({})).toEqual([2, false]);
  expect(many({ saving: true })).toEqual([2, false]);
  expect(many({ pressure: 4 })).toEqual([1, true]);
});

test("도는 일이 코어를 적게 쓰면 크기로 정한 수보다 많이 나눌 수 있다", () => {
  const t = setup();
  saveBuildQueueSetting(t.store, { auto: true });
  for (let i = 0; i < 4; i++) { t.job(t.dev, `시험 ${i}`); t.world.at += 6 * 60_000; }
  expect(Number(/한 번에 (\d)개까지$/.exec(macRosterLine(t.store)!)![1])).toBeGreaterThan(4);
});
test("10분 넘게 기다린 일이 있으면 가장 오래된 것의 시간과 까닭을 적는다. 분만 바뀌면 다시 싣지 않는다", () => {
  const t = setup();
  saveBuildQueueSetting(t.store, { auto: true });
  t.job(t.dev, "첫 빌드"); t.world.load!.pressure = 2; t.job(t.other, "비밀 빌드");
  t.world.at += 4 * 60_000; expect(t.notice()).toMatch(/기다림 1 · 메모리/);
  t.world.at += 8 * 60_000; expect(t.notice()).toContain("기다림 1(가장 오래 12분째, 메모리 모자람)");
  t.world.at += 60_000; expect(t.notice()).toBeNull();
});

test("다른 프로젝트의 일은 갈래와 분만 보인다", () => {
  const t = setup();
  t.job(t.other, "비밀 출시 빌드"); t.world.at += 6 * 60_000;
  t.job(t.other, "비밀 재기", "alone"); t.job(t.dev, "우리 전체 시험");
  const texts = [t.notice()!, macRosterLine(t.store)!, macJobOf(t.store, t.dev.id)!];
  expect(texts[0]).toContain("도는 무거운 일 1(다른 프로젝트 1 — 빌드 6분째) · 기다림 2");
  for (const text of texts) expect(text).not.toMatch(/비밀|secret/);
  expect(texts[2]).toContain("우리 전체 시험");
});

test("일을 나눌 글을 받는 PM 에게만, 내용이 바뀐 때만 싣고 깨우지 않는다", () => {
  const t = setup();
  t.job(t.dev, "전체 시험");
  expect(t.notice("system")).toBeNull();
  expect(t.notice("request", t.dev)).toBeNull();
  expect(t.notice("report")).toContain("전체 시험");
  t.world.at += 3 * 60_000;
  expect(t.notice()).toBeNull();
  t.job(t.dev, "둘째 시험");
  expect(t.notice()).toContain("둘째 시험");
  expect(t.store.listPending(t.pm.id).every(d => !d.wake)).toBe(true);
});

test("보통 걸리는 시간은 성공한 기록이 둘 넘게 있을 때만 적는다", () => {
  const t = setup(), past = (minutes: number, exitCode = 0) => recordMacJob(t.store, { projectId: t.mine.id, memberId: t.dev.id, label: "전체 시험", kind: "heavy", source: "run", queuedAt: t.world.at, startedAt: t.world.at - minutes * 60_000, endedAt: t.world.at, exitCode, overlapped: false });
  past(8); past(1, 1);
  t.job(t.dev, "전체 시험");
  expect(t.notice()).not.toContain("보통");
  past(8); past(9);
  t.world.at += 60_000;
  t.job(t.dev, "전체 시험");
  expect(t.notice()).toContain("보통 8분");
});
