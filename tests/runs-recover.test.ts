// 0.4.0 S9: 서버가 다시 켜진 뒤 켜 둔 프로그램을 이어받는 조건(server/runs.ts adopt)과 서버가 없을 때 끄기(stopRecordedPrograms).
// 가장 중요한 것: 우리가 띄운 것으로 확인되지 않으면 신호를 보내지 않는다.
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootTime, stopRecordedPrograms } from "../server/runs.ts";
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
    expect(await stopRecordedPrograms(path, f.home, { stop: STOP })).toEqual({ stopped: 1, failed: 0 });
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
