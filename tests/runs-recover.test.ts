// 0.4.0 S9: 서버가 다시 켜진 뒤 켜 둔 프로그램을 이어받는 조건(server/runs.ts adopt)과 서버가 없을 때 끄기(stopRecordedPrograms).
// 가장 중요한 것: 우리가 띄운 것으로 확인되지 않으면 신호를 보내지 않는다.
import { describe, expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootTime, stopRecordedPrograms } from "../server/runs.ts";
import { processStartedAt } from "../server/lifecycle/step-down.ts";
import { systemProcesses } from "../server/process-tree.ts";
import { alive, cleanup, fixture, STOP, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();

async function running() {
  const f = await fixture();
  const { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 300 & sleep 300; true", screen: false });
  const pid = f.pidOf(run.id)!;
  await f.runs.close();
  cleanup(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } });
  const set = (sql: string, ...values: (string | number | null)[]) => f.store.db.query(`UPDATE member_runs SET ${sql} WHERE id = ?`).run(...values, run.id);
  return { ...f, id: run.id, pid, set };
}

const codeOf = async (work: Promise<unknown>) => { try { await work; return null; } catch (error) { return (error as { code?: string }).code; } };
const childrenOf = (pid: number) => Bun.spawnSync(["/usr/bin/pgrep", "-P", String(pid)]).stdout.toString().trim().split("\n").map(Number);
/** 목록이나 부팅 시각을 읽지 못하는 서버. */
function blindTable() {
  const state = { blind: true };
  return { state, table: { ...systemProcesses, list: (pids?: readonly number[]) => state.blind ? Promise.resolve(null) : systemProcesses.list(pids) } };
}
/** Mac 의 시간대를 바꾼 것처럼, 시간대를 스스로 정하지 않고 부른 명령에 이 시간대를 준다. */
function systemZone() {
  const state = { zone: "Asia/Seoul" }, spawnAsync = Bun.spawn, spawnNow = Bun.spawnSync;
  const zoned = (options: unknown) => { const { env, ...rest } = (options ?? {}) as { env?: Record<string, string> }; return { ...rest, env: { TZ: state.zone, ...(env ?? process.env) } }; };
  const spies = [spyOn(Bun, "spawn").mockImplementation(((cmd: string[], options: unknown) => spawnAsync(cmd, zoned(options) as never)) as never), spyOn(Bun, "spawnSync").mockImplementation(((cmd: string[], options: unknown) => spawnNow(cmd, zoned(options) as never)) as never)];
  cleanup(() => { for (const spy of spies) spy.mockRestore(); });
  return state;
}

describe("Mac 의 시간대가 바뀜", () => {
  test("켜 둔 서버와 다시 켜진 서버 모두 같은 프로그램으로 알아보고 끈다", async () => {
    const mac = systemZone();
    for (const again of [false, true]) {
      mac.zone = "Asia/Seoul";
      const f = await fixture(), { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 300", screen: false }), pid = f.pidOf(run.id)!;
      const recorded = f.store.db.query<{ s: string }, []>("SELECT proc_started s FROM member_runs").get()!.s;
      if (again) await f.runs.close();
      mac.zone = "America/Los_Angeles";
      // step-down 이 견주는 글도 같다.
      expect(processStartedAt(pid)).toBe(recorded);
      const runs = again ? f.reopen() : f.runs;
      expect((await runs.get(run.id)).state).toBe("running");
      await runs.sweep();
      expect((await runs.get(run.id)).state).toBe("running");
      expect([await runs.stopInside(f.work), alive(pid)]).toEqual([true, false]);
    }
  }, 60_000);

  test("서버 없이 끌 때도 알아본다", async () => {
    const mac = systemZone(), f = await running();
    mac.zone = "America/Los_Angeles";
    expect(await stopRecordedPrograms(join(f.home, "iamceo.db"), f.home, { stop: STOP })).toEqual({ stopped: 1, failed: 0 });
    expect(alive(f.pid)).toBe(false);
  }, 40_000);
});

describe("확인하지 못한 프로그램", () => {
  for (const what of ["프로세스 목록", "부팅 시각"]) test(`${what}을 읽지 못하면 꺼졌다고 적지 않고, 읽게 되면 이어받는다`, async () => {
    const f = await running(), { state, table } = blindTable(), stamp = bootTime();
    const next = f.reopen(what === "부팅 시각" ? { bootAt: () => state.blind ? null : stamp } : { table });
    expect((await next.get(f.id)).state).toBe("running");
    expect(await codeOf(next.stop(f.id, "owner"))).toBe("run_stop_failed");
    expect(await next.stopInside(f.work)).toBe(false);
    expect(await codeOf(next.forgetProject(f.project.id))).toBe("run_stop_failed");
    // 남은 프로그램 목록에 켜 둔 것으로 남는다.
    expect((await next.managed()).has(f.pid)).toBe(true);
    await next.sweep();
    expect([(await next.get(f.id)).state, alive(f.pid)]).toEqual(["running", true]);
    state.blind = false;
    await next.sweep();
    expect([await next.stopInside(f.work), alive(f.pid)]).toEqual([true, false]);
    expect(await next.get(f.id)).toMatchObject({ state: "stopped", stopReason: "worktree_removed" });
  }, 60_000);

  test("우리가 띄운 것일 수 있는 프로세스가 남아 있으면 신호는 보내지 않되, 그 폴더를 지워도 된다고 답하지 않는다", async () => {
    const cases: [string, (f: Awaited<ReturnType<typeof running>>) => void][] = [
      ["시작 시각을 적기 전에 서버가 꺼짐", f => f.set("proc_started = NULL")],
      ["시작 시각의 글만 다름", f => f.set("proc_started = ?", "Thu Dec  4 09:05:03 2025")],
      ["서버가 꺼진 사이 맨 앞만 끝남", f => { process.kill(f.pid, "SIGKILL"); }],
    ];
    for (const [name, change] of cases) {
      const f = await running(), pids = [f.pid, ...childrenOf(f.pid)];
      change(f);
      await until(() => name !== cases[2]![0] || !alive(f.pid), "맨 앞 끝남");
      const next = f.reopen();
      expect([name, await next.get(f.id)]).toMatchObject([name, { state: "stopped", stopReason: "unknown" }]);
      expect([name, await next.stopInside(f.work), await codeOf(next.forgetProject(f.project.id))]).toEqual([name, false, "run_stop_failed"]);
      expect(await next.stopInside(join(f.root, "다른 폴더"))).toBe(true);
      expect([name, alive(pids[1]!)]).toEqual([name, true]);
      process.kill(-f.pid, "SIGKILL");
      await until(() => !pids.some(alive), "모두 끝남");
      expect([name, await next.stopInside(f.work)]).toEqual([name, true]);
    }
  }, 60_000);

  test("켠 때와 시작한 때가 다르면 번호만 다시 쓰인 것이라 지우기를 막지 않는다", async () => {
    const f = await running();
    f.set("proc_started = ?, started_at = ?", "Thu Dec  4 09:05:03 2025", Date.now() - 3_600_000);
    const next = f.reopen();
    expect([await next.stopInside(f.work), alive(f.pid)]).toEqual([true, true]);
  }, 40_000);
});

describe("다시 켜진 서버", () => {
  test("서버가 꺼져도 프로그램은 남고, pid·시작 시각·묶음이 모두 같으면 이어받아 끌 수 있다", async () => {
    const f = await running();
    expect(alive(f.pid)).toBe(true);
    const next = f.reopen();
    expect(await next.get(f.id)).toMatchObject({ state: "running" });
    expect((await next.managed()).has(f.pid)).toBe(true);
    expect(await next.stop(f.id, "owner")).toMatchObject({ state: "stopped", stopReason: "owner" });
    expect(alive(f.pid)).toBe(false);
  }, 40_000);

  test("이어받은 것이 스스로 끝난 것도 알아챈다", async () => {
    const f = await running(), next = f.reopen();
    await next.ready;
    process.kill(-f.pid, "SIGKILL");
    await until(() => !alive(f.pid), "끝남");
    await next.sweep();
    expect(await next.get(f.id)).toMatchObject({ state: "failed", stopReason: "crashed" });
    expect(f.lines()).toEqual([{ text: expect.stringContaining("종료 코드 ?"), wake: false }]);
  }, 40_000);

  test("이어받은 것의 맨 앞만 끝나도 남은 자손까지 끈다", async () => {
    const f = await running(), next = f.reopen();
    await next.ready;
    const children = childrenOf(f.pid);
    expect(children).toHaveLength(2);
    process.kill(f.pid, "SIGKILL");
    await until(() => !alive(f.pid), "맨 앞 끝남");
    expect(children.map(alive)).toEqual([true, true]);
    await next.sweep();
    expect(await next.get(f.id)).toMatchObject({ state: "failed", stopReason: "crashed" });
    expect(children.map(alive)).toEqual([false, false]);
  }, 40_000);

  test("이어받은 뒤에 생긴 자손도 살피며 적어 둔다", async () => {
    const f = await fixture(), { run } = await f.runs.start(f.worker, { name: "watch", command: "while [ ! -f go ]; do sleep 0.1; done; sleep 300 & echo $! > child; wait", screen: false }), pid = f.pidOf(run.id)!;
    await f.runs.close();
    cleanup(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } });
    const next = f.reopen();
    await next.ready;
    writeFileSync(join(f.work, "go"), "");
    await until(() => existsSync(join(f.work, "child")) && readFileSync(join(f.work, "child"), "utf8").trim() !== "", "자손");
    const child = Number(readFileSync(join(f.work, "child"), "utf8"));
    await next.sweep();
    process.kill(pid, "SIGKILL");
    await until(() => !alive(pid), "맨 앞 끝남");
    expect(alive(child)).toBe(true);
    await next.sweep();
    expect(alive(child)).toBe(false);
  }, 40_000);

  test("하나라도 다르면 꺼진 것으로만 적고 건드리지 않는다", async () => {
    const f = await running(), boot = bootTime()!;
    const started = f.store.db.query<{ s: string }, []>("SELECT proc_started s FROM member_runs").get()!.s;
    const cases: [string, () => void, string][] = [
      ["다시 쓰인 번호(시작 시각이 다름)", () => f.set("proc_started = ?", "Thu Dec  4 09:05:03 2025"), "unknown"],
      ["시작 시각을 적기 전에 꺼짐", () => f.set("proc_started = NULL"), "unknown"],
      ["번호를 적기 전에 꺼짐", () => f.set("pid = NULL, state = 'starting'"), "unknown"],
      ["묶음의 맨 앞이 아님", () => { const child = Bun.spawnSync(["/usr/bin/pgrep", "-P", String(f.pid)]).stdout.toString().trim().split("\n")[0]!; f.set("pid = ?, proc_started = ?", Number(child), Bun.spawnSync(["/bin/ps", "-o", "lstart=", "-p", child], { env: { LC_ALL: "C" } }).stdout.toString().trim()); }, "unknown"],
      ["다른 홈에서 켬(DB 사본)", () => f.set("home = ?", join(f.root, "다른 홈")), "unknown"],
      ["Mac 을 다시 켬", () => f.set("boot_at = ?", boot - 3_600_000), "reboot"],
    ];
    for (const [name, change, reason] of cases) {
      f.set("pid = ?, proc_started = ?, home = ?, boot_at = ?, state = 'running', stop_reason = NULL", f.pid, started, f.home, boot);
      change();
      const next = f.reopen();
      expect([name, await next.get(f.id)]).toMatchObject([name, { state: "stopped", stopReason: reason }]);
      await next.stop(f.id, "owner"); await next.stopInside(f.work); await next.close();
      expect([name, alive(f.pid)]).toEqual([name, true]);
    }
    expect(f.lines()).toEqual([]);
  }, 60_000);

  test("DB 사본으로 뜬 서버는 원래 서버의 프로그램을 끄지 않는다", async () => {
    const f = await running(), copy = join(f.root, "사본");
    mkdirSync(copy);
    const next = f.reopen({ home: copy });
    expect((await next.get(f.id)).state).toBe("stopped");
    expect(await next.stopProject(f.project.id)).toBe(true);
    expect(alive(f.pid)).toBe(true);
  }, 40_000);
});

describe("서버 없이 끄기(uninstall)", () => {
  test("그 홈에서 켠 것으로 확인되는 것만 끄고, 나머지는 줄도 프로세스도 그대로 둔다", async () => {
    const f = await running(), path = join(f.home, "iamceo.db");
    const stranger = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
    cleanup(() => { try { stranger.kill("SIGKILL"); } catch { /* 이미 끝났다 */ } });
    f.store.db.query("INSERT INTO member_runs (id, project_id, member_id, member_name, name, command, cwd, state, home, pid, proc_started, updated_at) VALUES ('run_x', ?, 'm_x', 'x', 'x', 'sleep', ?, 'running', ?, ?, 'Thu Dec  4 09:05:03 2025', 1)").run(f.project.id, f.work, f.home, stranger.pid!);
    expect(await stopRecordedPrograms(path, join(f.root, "다른 홈"), { stop: STOP })).toEqual({ stopped: 0, failed: 0 });
    expect(alive(f.pid)).toBe(true);
    // 목록을 읽지 못하면 아무것도 끄지 않고, 둘 다 확인하지 못한 것으로 알린다.
    expect(await stopRecordedPrograms(path, f.home, { stop: STOP, table: blindTable().table })).toEqual({ stopped: 0, failed: 0, unsure: [`watch(pid ${f.pid})`, `x(pid ${stranger.pid})`] });
    expect(await stopRecordedPrograms(path, f.home, { stop: STOP })).toEqual({ stopped: 1, failed: 0, unsure: [`x(pid ${stranger.pid})`] });
    expect([alive(f.pid), alive(stranger.pid!)]).toEqual([false, true]);
    expect(f.store.db.query("SELECT id, state FROM member_runs ORDER BY id").all()).toEqual([{ id: f.id, state: "stopped" }, { id: "run_x", state: "running" }].sort((a, b) => a.id < b.id ? -1 : 1));
    f.store.db.query("DELETE FROM member_runs WHERE id = 'run_x'").run();
  }, 40_000);

  test("이 표가 없는 옛 DB 는 그대로 둔다", async () => {
    const root = mkdtempSync(join(tmpdir(), "iamceo-olddb-")), path = join(root, "iamceo.db");
    cleanup(() => rmSync(root, { recursive: true, force: true }));
    new Database(path, { create: true }).close();
    expect(await stopRecordedPrograms(path, root)).toEqual({ stopped: 0, failed: 0 });
  });
});
