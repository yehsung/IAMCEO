/** 0.5.0: 맡긴 일과 무거운 일의 줄을 깨뜨려 보는 시험. 서버를 kill -9 로 죽이고, 자리를 오래 쥐고, 저장 공간·설정이 바뀌는 때를 본다. 프로세스와 파일은 진짜다. */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BuildLane, installBuildLane, type BuildLanePort } from "../server/build-lane.ts";
import { macBoardNote, macJobOf } from "../server/mac-facts.ts";
import { recordMacJob, typicalMs } from "../server/mac-jobs.ts";
import { saveBuildQueueSetting } from "../server/project-flow.ts";
import { runTool } from "../server/runs.ts";
import { alive, cleanup, fixture, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();
const SLOW = 40_000, MIN = 60_000, GiB = 1024 ** 3;

async function setup(options: { quick?: number; now?: () => number } = {}) {
  const shared = { jobMs: options.quick ?? 50, wake: () => {}, ...(options.now ? { now: options.now } : {}) }, f = await fixture(shared), disk = { free: 100 * GiB as number | null };
  saveBuildQueueSetting(f.store, { enabled: true, slots: 1 });
  const openLane = (extra: Partial<BuildLanePort> = {}) => {
    const lane = installBuildLane(f.store, new BuildLane({ store: f.store, runDir: join(f.home, "run"), freeBytes: () => disk.free, ownerTurn: () => false, readyNow: () => [], resumed: () => {}, limits: { sweepMs: 100 }, ...(options.now ? { now: options.now } : {}), ...extra }));
    cleanup(() => lane.close());
    return lane;
  };
  const world = { lane: openLane(), runs: f.runs };
  const ios = f.store.createMember({ projectId: f.project.id, handle: "ios", name: "앱 담당", kind: "worker", cwd: f.work });
  const hand = (name: string, command: string, job: "heavy" | "alone" = "heavy") => runTool(f.store, f.worker, { action: "start", name, command, job } as never);
  const ask = (command = "swift build") => world.lane.request(ios, { command, cwd: f.work, toolUseId: crypto.randomUUID(), background: false });
  const told = () => f.store.listPending(f.worker.id).filter(d => d.kind === "system").map(d => d.text);
  const row = (name: string) => f.store.db.query<{ id: string; state: string; pid: number | null; proc_started: string | null; job_json: string }, [string]>("SELECT * FROM member_runs WHERE name = ?").get(name)!;
  /** 서버가 정리할 틈 없이 죽은 것과 같게 한다: 줄과 살피기를 버리고 같은 폴더로 새로 연다. ready 를 기다리지 않는다. */
  const crash = () => { void world.runs.close(); world.lane.close(); world.lane = openLane(); world.runs = f.reopen(shared); };
  return { ...f, world, disk, ios, hand, ask, told, row, crash, /* 시작 시각까지 적힌 뒤다. 그 전에 죽으면 제 것인지 확인할 수 없어 '결과를 알 수 없다'로 끝난다(runs.ts recorded). Mac 이 바쁘면 그 사이가 길다. */ running: (name: string) => until(() => row(name).state === "running" && row(name).proc_started !== null, `${name} 시작`), go: (name: string) => writeFileSync(join(f.work, name), "") };
}
const wait = (file: string, after = "") => `until [ -e ${file} ]; do sleep 0.05; done${after && `; ${after}`}`;

describe("서버를 kill -9 로 죽인 뒤", () => {
  test("진짜 서버 프로세스를 죽여도, 도는 일이 끝나기 전에는 기다리던 일이 시작하지 않는다", async () => {
    const t = await setup(), root = join(import.meta.dir, "..", "server");
    // 다른 프로세스가 같은 DB 로 줄과 맡긴 일을 돌린다. 이 시험의 것은 잠시 치운다.
    await t.world.runs.close(); t.world.lane.close();
    const script = join(t.root, "server-process.ts");
    writeFileSync(script, `
import { Bus } from "${root}/bus.ts"; import { openDb } from "${root}/db.ts"; import { Store } from "${root}/store.ts";
import { BuildLane, installBuildLane } from "${root}/build-lane.ts"; import { installProgramRuns, ProgramRuns, runTool } from "${root}/runs.ts";
const home = ${JSON.stringify(t.home)}, store = new Store(openDb(home + "/iamceo.db"), new Bus()), member = store.requireMember(${JSON.stringify(t.worker.id)});
installBuildLane(store, new BuildLane({ store, runDir: home + "/run", freeBytes: () => null, ownerTurn: () => false, readyNow: () => [], resumed: () => {}, limits: { sweepMs: 100 } }));
installProgramRuns(store, new ProgramRuns(store, { home, jobMs: 50 }));
await runTool(store, member, { action: "start", name: "앞", command: ${JSON.stringify(wait("go", "echo end >> log; exit 7"))}, job: "heavy" });
await runTool(store, member, { action: "start", name: "뒤", command: "[ -e go ] && echo after >> log || echo OVERLAP >> log", job: "heavy" });
console.log("ready"); setInterval(() => {}, 1000);`);
    const server = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "inherit", env: { ...process.env, IAMCEO_TEST: "1" } });
    cleanup(() => { server.kill("SIGKILL"); });
    await until(() => t.row("뒤")?.state === "starting" && t.row("앞").state === "running", "두 일");
    const pid = t.row("앞").pid!;
    server.kill("SIGKILL"); await server.exited;
    expect(alive(pid)).toBe(true);
    t.crash(); await t.world.runs.ready; await Bun.sleep(400);
    expect(existsSync(join(t.work, "log"))).toBe(false);
    expect(t.world.lane.state()).toMatchObject({ running: [{ label: "앞" }], waiting: [{ label: "뒤" }] });
    t.go("go");
    await until(async () => { await t.world.runs.sweep(); return t.told().length >= 2; }, "알림");
    expect(await Bun.file(join(t.work, "log")).text()).toBe("end\nafter\n");
    expect(t.told().filter(text => text.includes("종료 코드 7"))).toHaveLength(1);
  }, SLOW);

  test("되찾기가 끝나기 전에 온 빌드도 도는 일을 본다", async () => {
    const t = await setup();
    await t.hand("빌드", wait("go")); await t.running("빌드");
    t.crash(); await Promise.resolve();
    expect(t.ask().state).toBe("queued");
    await t.world.runs.ready;
    expect(t.world.lane.state().running).toMatchObject([{ label: "빌드" }]);
    t.go("go");
    await until(async () => { await t.world.runs.sweep(); return t.told().length === 1; }, "알림");
    expect(t.world.lane.state().running).toMatchObject([{ label: "swift build" }]);
  }, SLOW);

  test("재기가 도는 사이 서버가 다시 떴으면, 겹쳤는지 다 보지 못했다고 적는다", async () => {
    const t = await setup();
    await t.hand("재기", wait("go"), "alone"); await t.running("재기");
    t.crash(); await t.world.runs.ready; t.go("go");
    await until(async () => { await t.world.runs.sweep(); return t.told().length === 1; }, "알림");
    expect(t.told()[0]).toContain("서버가 다시 떠");
    await t.hand("빌드", wait("go2")); await t.running("빌드");
    t.crash(); await t.world.runs.ready; t.go("go2");
    await until(async () => { await t.world.runs.sweep(); return t.told().length === 2; }, "알림");
    expect(t.told()[1]).not.toContain("서버가 다시 떠");
  }, SLOW);

  test("서버가 없는 사이 끝나며 남긴 데몬은 폴더 정리와 프로젝트 지우기를 막지 않는다", async () => {
    const t = await setup();
    await t.hand("빌드", `${wait("go")}; sleep 20 & exit 0`); await t.running("빌드");
    const { pid } = t.row("빌드");
    await t.world.runs.close(); t.go("go");
    await until(() => !alive(pid!), "끝");
    t.crash(); await t.world.runs.ready;
    const left = Bun.spawnSync(["/usr/bin/pgrep", "-g", String(pid)]).stdout.toString().trim();
    cleanup(() => { for (const one of left.split("\n").filter(Boolean)) try { process.kill(Number(one)); } catch { /* 이미 끝남 */ } });
    expect(left).not.toBe("");
    expect(await t.world.runs.stopInside(t.work)).toBe(true);
  }, SLOW);
});

describe("오래 쥐기", () => {
  test("40분을 넘겨 도는 맡긴 일도 명부와 판 요약에 도는 것으로 보인다", async () => {
    let at = Date.now();
    const t = await setup({ now: () => at });
    await t.hand("전체 시험", wait("go")); await t.running("전체 시험");
    at += 50 * MIN; await t.world.lane.sweep();
    // 다른 일을 막지는 않는다.
    expect(t.ask().state).toBe("granted");
    expect(macJobOf(t.store, t.worker.id)).toBe("맡긴 일 도는 중 50분째: 전체 시험");
    expect(macBoardNote(t.store, t.worker.id)).toBe("맡긴 빌드·시험이 도는 중");
    t.go("go");
  }, SLOW);

  test("한 시간 넘게 돌며 30분 동안 기록이 없으면 멈춘 것일 수 있다고 한 번만 깨운다", async () => {
    let at = Date.now();
    const t = await setup({ now: () => at });
    await t.hand("시험", wait("go")); await t.running("시험");
    for (let i = 0; i < 14; i++) { at += 4 * MIN; await t.world.runs.sweep(); }
    expect(t.told()).toEqual([]);
    at += 4 * MIN; await t.world.runs.sweep(); await t.world.runs.sweep();
    expect(t.told()).toHaveLength(1);
    expect(t.told()[0]).toContain("멈춘 것일 수 있다");
    expect(t.row("시험").state).toBe("running");
    t.go("go"); await until(() => t.told().length === 2, "끝");
    expect(t.told()[1]).toContain("종료 코드 0");
  }, SLOW);

  test("Mac 이 자는 동안은 기다린 시간으로 세지 않는다. 깨어나자마자 6시간이 지났다고 버리지 않는다", async () => {
    let at = Date.now();
    const t = await setup({ now: () => at }); t.ask();
    await t.hand("빌드", "true"); await t.world.runs.sweep();
    at += 8 * 60 * MIN; await t.world.runs.sweep(); await t.world.runs.sweep();
    expect(t.told()).toEqual([]);
    expect(t.row("빌드").state).toBe("starting");
  }, SLOW);
});

describe("차례가 왔을 때의 사정", () => {
  test("저장 공간이 위험하면 셸의 빌드처럼 맡긴 일도 받지 않고, 기다리는 사이 모자라졌으면 돌리지 않고 까닭을 알린다", async () => {
    const t = await setup();
    t.disk.free = 2 * GiB;
    await expect(t.hand("빌드", "touch started")).rejects.toThrow("저장 공간");
    t.disk.free = 100 * GiB;
    const first = t.ask() as { ticket: string };
    await t.hand("빌드", "touch started");
    t.disk.free = 2 * GiB; t.world.lane.release(first.ticket);
    await until(() => t.told().length === 1, "알림");
    expect(t.told()[0]).toContain("저장 공간");
    expect(existsSync(join(t.work, "started"))).toBe(false);
    expect(t.world.lane.state()).toMatchObject({ running: [], waiting: [] });
  }, SLOW);

  test("기다리는 사이 대표가 명령마다 묻는 설정으로 바꿨으면 묻지 않은 명령을 돌리지 않는다", async () => {
    const t = await setup(), first = t.ask() as { ticket: string };
    await t.hand("빌드", "touch started");
    t.store.patchSettings({ permissionMode: "default" }); t.world.lane.release(first.ticket);
    await until(() => t.told().length === 1, "알림");
    expect(t.told()[0]).toContain("명령마다 대표에게 묻는");
    expect(existsSync(join(t.work, "started"))).toBe(false);
  }, SLOW);

  test("프로젝트를 지우면 기다리는 것과 도는 것이 멈추고, 다른 프로젝트의 차례가 바로 온다. 기록 파일도 남지 않는다", async () => {
    const t = await setup(), other = t.store.createProject({ name: "둘째", cwd: t.home }), lead = t.store.createMember({ projectId: other.id, handle: "x", name: "다른 담당", kind: "worker", cwd: t.home });
    await t.hand("하나", "sleep 60"); await t.running("하나"); await t.hand("둘", "touch second");
    const { pid } = t.row("하나"), asked = t.world.lane.request(lead, { command: "swift build", cwd: t.home, toolUseId: "z", background: false });
    expect(asked.state).toBe("queued");
    await t.world.runs.forgetProject(t.project.id);
    t.store.patchProject(t.project.id, { archived: true }); t.store.deleteArchivedProject(t.project.id);
    expect(alive(pid!)).toBe(false);
    expect(t.world.lane.state()).toMatchObject({ running: [{ memberId: lead.id }], waiting: [] });
    await Bun.sleep(150);
    expect(existsSync(join(t.work, "second"))).toBe(false);
    expect(readdirSync(join(t.home, "runs"))).toEqual([]);
  }, SLOW);
});

test("멈춘 일의 짧은 시간은 '보통 걸린 시간'에 들어가지 않는다", async () => {
  const t = await setup(), at = Date.now(), add = (ranMs: number, exitCode: number | null, source: "run" | "hook" = "run") => recordMacJob(t.store, { projectId: t.project.id, memberId: null, label: "시험", kind: "heavy", source, queuedAt: at - ranMs, startedAt: at - ranMs, endedAt: at, exitCode, overlapped: false });
  add(12 * MIN, 0); add(12 * MIN, 0);
  for (let i = 0; i < 2; i++) { await t.hand("시험", "sleep 60"); await t.running("시험"); await runTool(t.store, t.worker, { action: "stop", name: "시험" } as never); }
  add(1, null); add(1, null);
  expect(typicalMs(t.store, t.project.id, "시험")).toBe(12 * MIN);
}, SLOW);
