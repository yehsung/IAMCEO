/** 0.5.0: 맡긴 일(server/run-jobs.ts). 줄·프로세스·git 폴더는 진짜이고, 도는 것은 임시 폴더의 작은 스크립트다. */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BuildLane, installBuildLane } from "../server/build-lane.ts";
import { jobTurnOf } from "../server/mac-jobs.ts";
import { projectFlows, saveBuildQueueSetting } from "../server/project-flow.ts";
import { runTool } from "../server/runs.ts";
import { alive, cleanup, fixture, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();

/** quick: 도구가 끝나기를 기다려 주는 시간. null 이면 실제 값. */
async function setup(options: { quick?: number | null; queue?: boolean; now?: () => number } = {}) {
  const woke: string[] = [], shared = { ...(options.quick === null ? { readyMs: 25_000 } : { jobMs: options.quick ?? 50 }), wake: (id: string) => { woke.push(id); }, ...(options.now ? { now: options.now } : {}) };
  const f = await fixture(shared);
  if (options.queue !== false) saveBuildQueueSetting(f.store, { enabled: true, slots: 1 });
  const openLane = () => { const lane = installBuildLane(f.store, new BuildLane({ store: f.store, runDir: join(f.home, "run"), freeBytes: () => null, ownerTurn: () => false, readyNow: () => [], resumed: () => {}, limits: { sweepMs: 100 } })); cleanup(() => lane.close()); return lane; };
  const world = { lane: openLane(), runs: f.runs };
  const ios = f.store.createMember({ projectId: f.project.id, handle: "ios", name: "앱 담당", kind: "worker", cwd: f.work });
  const git = (...args: string[]) => { const { exitCode } = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: f.work, stdout: "ignore", stderr: "ignore" }); if (exitCode) throw new Error(args.join(" ")); };
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "처음");
  const tool = (args: Record<string, unknown>, member = f.worker) => runTool(f.store, member, args as never);
  const hand = (name: string, command: string, job: "heavy" | "alone" = "heavy", member = f.worker) => tool({ action: "start", name, command, job }, member);
  /** 앞을 막는 빌드. */
  const block = () => { const ticket = world.lane.request(ios, { command: "swift build", cwd: f.work, toolUseId: crypto.randomUUID(), background: false }) as { ticket: string }; return () => world.lane.release(ticket.ticket); };
  const told = (member = f.worker) => f.store.listPending(member.id).filter(d => d.kind === "system").map(d => ({ id: d.id, text: d.text, wake: d.wake }));
  const row = (name: string) => f.store.db.query<{ id: string; state: string; pid: number | null; job: string; job_json: string }, [string]>("SELECT * FROM member_runs WHERE name = ?").get(name)!;
  const restart = async (extra = {}) => { await world.runs.close(); world.lane.close(); world.lane = openLane(); world.runs = f.reopen({ ...shared, ...extra }); await world.runs.sweep(); };
  return { ...f, world, ios, git, tool, hand, block, told, row, restart, woke, done: (n = 1) => until(() => told().length >= n, "알림") };
}

describe("맡기기", () => {
  test("금방 끝나면 결과를 바로 답하고 깨우지 않는다", async () => {
    const t = await setup({ quick: 15_000 });
    const text = await t.hand("빌드", "echo 다 됐다; exit 3");
    expect(text).toContain("맡긴 일이 끝났다: 빌드(종료 코드 3)");
    expect(text).toContain("다 됐다");
    expect(t.told()).toEqual([]);
    expect(t.world.lane.state()).toMatchObject({ running: [], waiting: [] });
  }, 30_000);

  test("차례를 기다리는 동안 프로세스가 없고, 끝나면 한 번 깨운다", async () => {
    const t = await setup(), open = t.block();
    expect(await t.hand("빌드", "touch started; sleep 0.3; echo 마지막 줄")).toContain("빌드: 차례를 기다린다(앞에 1개)");
    expect(t.row("빌드")).toMatchObject({ state: "starting", pid: null, job: "heavy" });
    expect(t.world.lane.state().waiting).toMatchObject([{ memberId: t.worker.id, label: "빌드" }]);
    expect(t.world.runs.jobs.pending(t.worker.id)).toHaveLength(1);
    await Bun.sleep(300);
    expect(existsSync(join(t.work, "started"))).toBe(false);
    open();
    await t.done();
    expect(t.told()).toEqual([{ id: expect.any(String), wake: true, text: expect.stringContaining("맡긴 일이 끝났다: 빌드(종료 코드 0)") }]);
    expect(t.told()[0]!.text).toContain("마지막 줄");
    await until(() => t.woke.length === 1, "깨움");
    await t.world.runs.sweep(); await t.restart();
    expect(t.told()).toHaveLength(1);
    expect(t.world.runs.jobs.pending(t.worker.id)).toEqual([]);
  }, 30_000);

  test("금방 끝나지 않으면 켜 두는 프로그램만큼 붙잡지 않고 바로 돌아오고, 끝나면 한 번 깨운다", async () => {
    const t = await setup({ quick: null }), at = Date.now();
    expect(await t.hand("빌드", "until [ -e go ]; do sleep 0.05; done; echo 다 됐다")).toContain("빌드: 돌고 있다");
    expect(Date.now() - at).toBeLessThan(12_000);
    expect(t.told()).toEqual([]);
    writeFileSync(join(t.work, "go"), "");
    await t.done(); await until(() => t.woke.length === 1, "깨움"); await Bun.sleep(100);
    expect(t.told()).toEqual([{ id: expect.any(String), wake: true, text: expect.stringContaining("다 됐다") }]);
    expect(t.woke).toHaveLength(1);
  }, 40_000);

  test("돌아오는 때와 끝나는 때가 겹쳐도 결과는 답과 깨우기 가운데 한 곳에만 간다", async () => {
    const t = await setup({ quick: 400 }), where = { answer: 0, wake: 0 };
    for (let i = 0; i < 12; i++) {
      const name = `일${i}`, answer = await t.hand(name, `sleep ${(0.1 + i * 0.04).toFixed(2)}`), here = answer.includes(`맡긴 일이 끝났다: ${name}(`);
      const lines = () => t.told().filter(one => one.text.includes(`: ${name}(`)).length;
      if (!here) await until(() => lines() > 0, `${name} 알림`);
      await until(() => t.row(name).state === "stopped" && JSON.parse(t.row(name).job_json).told, `${name} 끝`);
      expect([name, lines()]).toEqual([name, here ? 0 : 1]);
      where[here ? "answer" : "wake"]++;
    }
    expect(where.answer + where.wake).toBe(12);
    await until(() => t.woke.length === where.wake, "깨움");
  }, 60_000);

  test("끝난 것을 알릴 글을 만드는 사이 기다릴 시간이 다 되면, 턴을 하나 더 쓰지 않고 그 결과를 답한다", async () => {
    const t = await setup({ quick: 3_000 }), jobs = t.world.runs.jobs as unknown as { git: { run(...args: unknown[]): Promise<unknown> } }, real = jobs.git;
    let open = () => {}, slow = false;
    const gate = new Promise<void>(done => { open = done; });
    jobs.git = { run: async (...args) => { if (slow) await gate; return real.run(...args); } };
    const at = Date.now(), answer = t.hand("빌드", "until [ -e go ]; do sleep 0.05; done");
    await until(() => t.row("빌드")?.state === "running" && JSON.parse(t.row("빌드").job_json).mark, "지문");
    slow = true; writeFileSync(join(t.work, "go"), "");
    await until(() => t.row("빌드").state === "stopped", "끝");
    await Bun.sleep(Math.max(0, at + 3_300 - Date.now())); open();
    expect(await answer).toContain("맡긴 일이 끝났다: 빌드(종료 코드 0)");
    expect(t.told()).toEqual([]);
  }, 30_000);

  test("앞 결과를 알릴 글을 만드는 사이 같은 이름으로 다시 맡겨도, 새 부름에 앞 결과를 답하지 않는다", async () => {
    const t = await setup({ quick: 1_500 }), jobs = t.world.runs.jobs as unknown as { git: { run(...args: unknown[]): Promise<unknown> } }, real = jobs.git;
    let open = () => {}, slow = false;
    const gate = new Promise<void>(done => { open = done; });
    jobs.git = { run: async (...args) => { if (slow) await gate; return real.run(...args); } };
    expect(await t.hand("빌드", "until [ -e go ]; do sleep 0.05; done; echo 앞의 것; exit 3")).toContain("돌고 있다");
    await until(() => JSON.parse(t.row("빌드").job_json).mark, "지문");
    slow = true; writeFileSync(join(t.work, "go"), "");
    await until(() => t.row("빌드").state === "failed", "끝");
    const again = t.hand("빌드", "until [ -e go2 ]; do sleep 0.05; done; echo 뒤의 것");
    await until(() => t.row("빌드").state === "running", "다시 시작");
    open();
    expect(await again).toContain("돌고 있다");
    await t.done();
    expect(t.told()[0]!.text).toContain("종료 코드 3");
    writeFileSync(join(t.work, "go2"), "");
    await t.done(2);
    expect(t.told()).toHaveLength(2);
    expect(t.told()[1]!.text).toContain("종료 코드 0");
  }, 30_000);

  test("기다리던 도구 호출이 끊기면 결과는 깨워서 준다", async () => {
    const t = await setup({ quick: 20_000 }), stop = new AbortController();
    const answer = runTool(t.store, t.worker, { action: "start", name: "빌드", command: "until [ -e go ]; do sleep 0.05; done", job: "heavy" } as never, stop.signal);
    await until(() => t.row("빌드")?.state === "running", "시작");
    stop.abort();
    expect(await answer).toContain("돌고 있다");
    writeFileSync(join(t.work, "go"), "");
    await t.done();
    expect(t.told()).toHaveLength(1);
  }, 30_000);

  test("줄이 꺼진 서버에서는 바로 돌린다", async () => {
    const t = await setup({ quick: 15_000, queue: false });
    expect(await t.hand("빌드", "echo 됨")).toContain("종료 코드 0");
  }, 30_000);

  test("앱의 프로그램 목록에는 없고 run list 에는 있다", async () => {
    const t = await setup(); t.block();
    await t.hand("빌드", "true");
    expect(await t.world.runs.list(t.project.id)).toEqual([]);
    expect(await t.tool({ action: "list" })).toContain("빌드(맡긴 일): 차례를 기다림");
  }, 30_000);

  test("같은 이름이 남아 있거나 셋을 넘기면 거절하고, 대표에게 묻는 설정이면 셸로 돌리라고 한다", async () => {
    const t = await setup(); t.block();
    await t.hand("하나", "true");
    await expect(t.hand("하나", "true")).rejects.toMatchObject({ code: "run_limit" });
    await expect(t.tool({ action: "start", name: "하나", command: "sleep 60" })).rejects.toMatchObject({ code: "run_limit" });
    await t.hand("둘", "true"); await t.hand("셋", "true");
    await expect(t.hand("넷", "true")).rejects.toMatchObject({ code: "run_limit" });
    t.store.patchSettings({ permissionMode: "default" });
    await expect(t.hand("다섯", "true")).rejects.toMatchObject({ code: "run_command_blocked" });
  }, 30_000);

  test("빌드만 하는 명령은 혼자 돌게 해 달라고 해도 보통의 차례로 돌린다", async () => {
    const t = await setup(); t.block();
    expect(await t.hand("앱 빌드", "swift build -c release", "alone")).toContain("혼자 돌리지 않고");
    expect(t.row("앱 빌드").job).toBe("heavy");
  }, 30_000);
});

describe("끝", () => {
  test("도는 동안 파일이 바뀌면 적는다. 안 바뀌면 적지 않는다", async () => {
    const t = await setup();
    await t.hand("시험", "until [ -e go ]; do sleep 0.05; done; rm go");
    await until(() => JSON.parse(t.row("시험").job_json).mark, "지문");
    writeFileSync(join(t.work, "server.ts"), "// 고침\n"); writeFileSync(join(t.work, "go"), "");
    await t.done();
    expect(t.told()[0]!.text).toContain("파일이 바뀜");
    await t.hand("둘째", "sleep 0.8");
    await t.done(2);
    expect(t.told()[1]!.text).not.toContain("파일이 바뀜");
  }, 30_000);

  test("혼자 도는 일에 다른 일이 겹치면 적는다", async () => {
    const t = await setup();
    await t.hand("재기", "sleep 1", "alone");
    await until(() => t.row("재기").state === "running", "시작");
    const other = t.world.lane.request(t.ios, { command: "swift build", cwd: t.work, toolUseId: "x", background: false }) as { ticket: string; state: string };
    expect(other.state).toBe("queued");
    t.world.lane.skip(other.ticket);
    await t.done();
    expect(t.told()[0]!.text).toContain("겹침");
  }, 30_000);

  test("없는 폴더처럼 띄우지 못해도 자리를 놓고 한 번 알린다", async () => {
    const t = await setup(), open = t.block();
    await t.hand("빌드", "true");
    t.store.db.query("UPDATE member_runs SET cwd = ? WHERE name = '빌드'").run(join(t.work, "없음"));
    open();
    await t.done();
    expect(t.told()[0]!.text).toContain("시작하지 못했다");
    expect(t.world.lane.state()).toMatchObject({ running: [], waiting: [] });
  }, 30_000);

  test("팀장이 스스로 빼거나 끄면 알리지 않고, 자리가 바로 난다", async () => {
    const t = await setup(), open = t.block();
    await t.hand("하나", "sleep 60"); await t.hand("둘", "sleep 60");
    expect(await t.tool({ action: "stop", name: "둘" })).toContain("멈춤");
    expect(t.world.lane.state().waiting).toHaveLength(1);
    open();
    await until(() => t.row("하나").state === "running", "시작");
    const pid = t.row("하나").pid!;
    await t.tool({ action: "stop", name: "하나" });
    expect(alive(pid)).toBe(false);
    expect(t.world.lane.state()).toMatchObject({ running: [], waiting: [] });
    await Bun.sleep(100);
    expect(t.told()).toEqual([]);
  }, 30_000);

  test("요청 취소·급한 중단은 기다리는 것을 빼고 도는 것을 끈다. 급한 중단은 깨우지 않는 한 줄만 남긴다", async () => {
    const t = await setup();
    await t.hand("하나", "sleep 60"); await until(() => t.row("하나").state === "running", "시작");
    await t.hand("둘", "sleep 60");
    const pid = t.row("하나").pid!;
    expect(await t.world.runs.stopJobs([t.row("하나").id], "cancelled")).toBe(true);
    expect(alive(pid)).toBe(false);
    await until(() => t.row("둘").state === "running", "다음 차례");
    await t.world.runs.stopJobs([t.row("둘").id], "interrupted");
    expect(t.told()).toEqual([{ id: expect.any(String), wake: false, text: expect.stringContaining("맡긴 일도 멈췄다: 둘") }]);
    expect(t.world.lane.state()).toMatchObject({ running: [], waiting: [] });
  }, 30_000);

  test("프로그램 켜 두기를 끄면 기다리는 것과 도는 것을 모두 멈추고 알린다", async () => {
    const t = await setup();
    await t.hand("하나", "sleep 60"); await until(() => t.row("하나").state === "running", "시작");
    await t.hand("둘", "sleep 60");
    await projectFlows(t.store).set(t.project.id, { programs: false });
    await t.world.runs.sweep();
    await t.done(2);
    expect(t.world.runs.jobs.pending(t.worker.id)).toEqual([]);
    expect(t.world.lane.state()).toMatchObject({ running: [], waiting: [] });
  }, 30_000);

  test("6시간 동안 차례가 오지 않으면 돌리지 않고 알린다", async () => {
    let at = Date.now();
    const t = await setup({ now: () => at }); t.block();
    await t.hand("빌드", "touch started");
    // 살피기가 끊기면 Mac 이 잔 것으로 보므로 4분씩 흐르게 한다.
    for (let left = 6 * 60 - 4; left > 0; left -= 4) { at += 4 * 60_000; await t.world.runs.sweep(); }
    at += 4 * 60_000 - 1; await t.world.runs.sweep();
    expect(t.told()).toEqual([]);
    at += 1; await t.world.runs.sweep();
    await t.done();
    expect(t.told()[0]!.text).toContain("차례가 오지 않았다");
    expect(existsSync(join(t.work, "started"))).toBe(false);
  }, 30_000);
});

describe("서버가 다시 떠도", () => {
  test("기다리던 것은 처음 맡긴 때로 다시 서고, 차례가 되면 돈다", async () => {
    const t = await setup(); t.block();
    await t.hand("하나", "touch one"); await Bun.sleep(5); await t.hand("둘", "touch two");
    const since = t.world.lane.state().waiting.map(one => [one.label, one.since]);
    await t.restart();
    // 앞을 막던 셸은 시작하지 않아 다시 뜬 줄이 60초까지 자리로 본다.
    expect(t.world.lane.state().waiting.map(one => [one.label, one.since])).toEqual(since);
    for (const one of t.world.lane.state().running) t.world.lane.release(one.ticket);
    await t.done(2);
    expect(existsSync(join(t.work, "one")) && existsSync(join(t.work, "two"))).toBe(true);
  }, 30_000);

  test("도는 것은 되찾아 자리를 쥐고, 끝나면 종료 코드까지 알린다", async () => {
    const t = await setup();
    await t.hand("빌드", "until [ -e go ]; do sleep 0.05; done; rm go; exit 5"); await until(() => t.row("빌드").state === "running", "시작");
    const { pid } = t.row("빌드");
    await t.restart();
    expect(t.row("빌드").pid).toBe(pid);
    expect(t.world.lane.state().running).toMatchObject([{ label: "빌드" }]);
    writeFileSync(join(t.work, "go"), "");
    await until(async () => { await t.world.runs.sweep(); return t.told().length > 0; }, "알림");
    expect(t.told()).toHaveLength(1);
    expect(t.told()[0]!.text).toContain("종료 코드 5");
    expect(t.world.lane.state().running).toEqual([]);
  }, 30_000);

  test("꺼진 사이 끝난 것도 종료 코드를 알고 한 번만 알리며, 맡긴 턴에 이어진다", async () => {
    const t = await setup();
    await t.hand("빌드", "until [ -e go ]; do sleep 0.05; done; exit 4"); await until(() => t.row("빌드").state === "running", "시작");
    const { pid, id, job_json } = t.row("빌드");
    t.store.db.query("UPDATE member_runs SET job_json = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(job_json), turn: "run_first" }), id);
    await t.world.runs.close(); t.world.lane.close();
    writeFileSync(join(t.work, "go"), "");
    await until(() => !alive(pid!), "끝");
    await t.restart(); await t.done(); await t.restart();
    expect(t.told()).toHaveLength(1);
    expect(t.told()[0]!.text).toContain("종료 코드 4");
    expect(jobTurnOf(t.store, t.told()[0]!.id)).toBe("run_first");
    expect(t.world.runs.jobs.awaits(t.worker.id, "run_first")).toBe(true);
    expect(t.world.runs.jobs.awaits(t.worker.id, "run_other")).toBe(false);
  }, 30_000);
});

test("셋이 여러 순서로 맡기고 빼도 하나씩만 돌고 자리가 남지 않는다", async () => {
  const t = await setup(), log = join(t.work, "log"), job = (name: string) => `echo "+${name}" >> log; sleep 0.15; echo "-${name}" >> log`;
  for (const order of [["a", "b", "c"], ["c", "a", "b"], ["b", "c", "a"]]) {
    writeFileSync(log, "");
    const before = t.told().length;
    await Promise.all(order.map(name => t.hand(name, job(name))));
    const dropped = order[1]!;
    await t.tool({ action: "stop", name: dropped }).catch(() => undefined);
    await until(() => t.world.runs.jobs.pending(t.worker.id).length === 0, "모두 끝");
    await until(() => t.world.lane.state().running.length === 0, "자리");
    const lines = readFileSync(log, "utf8").trim().split("\n");
    for (let i = 0; i + 1 < lines.length; i++) if (lines[i]!.startsWith("+") && lines[i + 1]!.startsWith("+")) expect(lines[i]).toBe(`+${dropped}`);
    await until(() => t.told().length >= before + 2, "알림");
    expect(t.told().length).toBeLessThanOrEqual(before + 3);
  }
}, 60_000);
