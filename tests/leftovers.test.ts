// 0.4.0 S8: 팀이 남긴 프로그램의 조건과 끄기(server/leftovers.ts·process-tree.ts).
import { describe, expect, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { Leftovers, programLabel, type LeftoverDeps } from "../server/leftovers.ts";
import { liveTree, parseListening, parseProcesses, stopTrees, systemProcesses, unescapeLsof, type Proc } from "../server/process-tree.ts";
import { alive, cleanup, fakeTable, STOP, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();

const STARTED = "Thu Dec 24 01:00:00 2026", NOW = Date.parse("2026-12-24T02:00:00Z");
function folder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-left-")));
  cleanup(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "시범 앱"), inner = join(app, "안쪽"), wt = join(app, ".worktrees", "pay");
  for (const dir of [inner, wt]) mkdirSync(dir, { recursive: true });
  return { root, app, inner, wt };
}
function measure(list: Partial<Proc>[], folders: Record<number, string>, extra: Partial<LeftoverDeps> & { ports?: { pid: number; host: string; port: number }[]; stubborn?: number[]; onSignal?: (pid: number) => void } = {}) {
  const dirs = folder(), { ports, stubborn, onSignal, ...deps } = extra;
  const fake = fakeTable(list, { folders: Object.fromEntries(Object.entries(folders).map(([pid, path]) => [pid, path.replace(/^app/, dirs.app).replace(/^inner/, dirs.inner).replace(/^wt/, dirs.wt)])), ports, stubborn, onSignal });
  const left = new Leftovers({ listProjects: () => [{ id: "p_app", cwd: dirs.app }], listFolders: () => [{ path: dirs.wt, memberId: "m_pay" }], table: fake.table, launchd: async () => new Set(), now: () => NOW, stop: { ...STOP, sleep: async () => {} }, ...deps });
  return { ...dirs, ...fake, left, pids: async () => (await left.list()).items.map(i => Number(i.id.split("-")[0])).sort((a, b) => a - b) };
}

describe("목록", () => {
  test("프로젝트 폴더에서 떠돌고 있는 것만 자손까지 묶어 싣는다", async () => {
    const f = measure([
      { pid: 100, command: "npm exec vite --config vite.config.ts", bytes: 10 }, { pid: 101, ppid: 100, command: "node /x/node_modules/.bin/vite", bytes: 20 },
      { pid: 200, command: "java -cp x org.gradle.launcher.daemon.bootstrap.GradleDaemon 9", bytes: 500 },
      { pid: 300, command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=9333", bytes: 90 },
      { pid: 400, command: "node build.js --token=ghp_abcdefghijklmnopqrstuvwxyz0123456789", bytes: 5 },
    ], { 100: "app", 200: "inner", 300: "app", 400: "wt" }, { ports: [{ pid: 101, host: "::1", port: 5173 }, { pid: 101, host: "127.0.0.1", port: 5173 }] });
    const { items, observedAt } = await f.left.list();
    expect(observedAt).toBe(new Date(NOW).toISOString());
    expect(items.map(i => [i.kind, i.label, i.processes, i.bytes, i.ports, i.memberId])).toEqual([
      ["java", "java (GradleDaemon)", 1, 500, [], null], ["browser", "Google Chrome", 1, 90, [], null], ["dev_server", "vite", 2, 30, [5173], null], ["other", "node build.js", 1, 5, [], "m_pay"]]);
    expect(items[3]!.command).not.toContain("abcdefghijklmnop");
    expect(items.every(i => i.projectId === "p_app")).toBe(true);
  });

  test("한 가지 조건이라도 어긋나면 싣지 않는다", async () => {
    const ok = { command: "node x.js" };
    const cases: [string, Partial<Proc>[], string?, Partial<LeftoverDeps>?][] = [
      ["부모가 살아 있음", [{ pid: 9, ppid: 1, command: "launcher" }, { pid: 10, ppid: 9, ...ok }]],
      ["30분이 안 됨", [{ pid: 10, ...ok, startedAt: NOW - 20 * 60_000 }]],
      ["다른 사용자", [{ pid: 10, ...ok, uid: 0 }]],
      ["터미널에 붙음", [{ pid: 10, ...ok, tty: "ttys001" }]],
      ["자손이 터미널에 붙음", [{ pid: 10, ...ok }, { pid: 11, ppid: 10, tty: "ttys002", command: "zsh" }]],
      ["tmux", [{ pid: 10, command: "tmux new -s a" }]],
      ["실행 엔진", [{ pid: 10, command: "/a/Herdr Core.app/Contents/MacOS/herdr-core --hc-launchd" }]],
      ["자손에 엔진", [{ pid: 10, ...ok }, { pid: 11, ppid: 10, command: "/opt/homebrew/bin/herdr server" }]],
      ["IAMCEO 서버", [{ pid: 10, command: "bun /x/bin/iamceo.ts serve" }]],
      ["일하는 AI 도구", [{ pid: 10, command: "/x/bin/claude -p 일" }]],
      ["창이 있는 브라우저", [{ pid: 10, command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" }]],
      ["앱", [{ pid: 10, command: "/Applications/Example.app/Contents/MacOS/Example" }]],
      ["프로젝트 밖 폴더", [{ pid: 10, ...ok }], "/usr"],
      ["launchd 가 맡음", [{ pid: 10, ...ok }], "app", { launchd: async () => new Set([10]) }],
      ["켜 둔 프로그램(S9)", [{ pid: 10, ...ok }], "app", { managed: async () => new Set([10]) }],
      ["본사", [{ pid: 10, ...ok }], homedir(), { listProjects: () => [{ id: "hq", cwd: homedir(), isHq: true }] }],
      ["홈 폴더를 쓰는 프로젝트", [{ pid: 10, ...ok }], homedir(), { listProjects: () => [{ id: "p", cwd: homedir() }] }],
      ["홈을 품는 폴더", [{ pid: 10, ...ok }], homedir(), { listProjects: () => [{ id: "p", cwd: dirname(homedir()) }] }],
    ];
    expect(await measure([{ pid: 10, ...ok }], { 10: "app" }).pids()).toEqual([10]);
    for (const [name, list, where = "app", deps = {}] of cases) expect([name, await measure(list, { 9: "/usr", 10: where, 11: where }, deps).pids()]).toEqual([name, []]);
  });

  test("열 때만 재고 30초 동안은 앞의 값이다. 읽지 못하면 빈 목록이 아니라 오류다", async () => {
    let now = NOW, reads = 0;
    const f = measure([{ pid: 10, command: "node x.js" }], { 10: "app" }, { now: () => now });
    const list = f.table.list; f.table.list = async pids => { reads++; return list(pids); };
    expect(reads).toBe(0);
    await Promise.all([f.left.list(), f.left.list()]); await f.left.list();
    expect(reads).toBe(1);
    now += 30_000; await f.left.list();
    expect(reads).toBe(2);
    now += 30_000; f.state.fail = true;
    await expect(f.left.list()).rejects.toMatchObject({ code: "leftovers_unavailable" });
    await expect(measure([{ pid: 10, command: "node x.js" }], { 10: "app" }, { launchd: async () => null }).left.list()).rejects.toMatchObject({ code: "leftovers_unavailable" });
  });

  test("이름", () => {
    expect([programLabel("npm exec next dev"), programLabel("/usr/bin/java -Xmx1g -jar /a/b/tool.jar x"), programLabel("python3 -u serve_docs.py"), programLabel("adb -L tcp:1"), programLabel("")]).toEqual(["next", "java (tool.jar)", "python3 serve_docs.py", "adb", "?"]);
  });

  test("이름에도 비밀 값을 싣지 않는다", async () => {
    const cases: [string, string][] = [
      ["/bin/zsh -c API_KEY=sk-ant-abcdefghijklmnopqrstuvwx npm run worker; echo x", "zsh npm"],
      ["bash -c DB_PASSWORD=hunter2 ./run.sh && x", "bash run.sh"],
      ["bash -c DB_PASSWORD=\"hunter2 hunter3\" A='b c' D=e\\ hunter4 ./run.sh", "bash run.sh"],
      ["/bin/sh -c 'PIN=hunter2 ./run.sh'", "sh run.sh"],
      ["node --password hunter2 worker.js", "node ••••"],
      ["sh ghp_abcdefghijklmnopqrstuvwxyz0123456789", "sh ••••"],
    ];
    for (const [command, label] of cases) {
      const [item] = (await measure([{ pid: 10, command }], { 10: "app" }).left.list()).items;
      expect([command, item!.label]).toEqual([command, label]);
    }
  });
});

describe("끄기", () => {
  test("고른 것만 자손까지 끈다. 끝난 것과 모르는 id 는 건드리지 않고 skipped 다", async () => {
    const f = measure([{ pid: 10, command: "vite" }, { pid: 11, ppid: 10 }, { pid: 20, command: "vite" }], { 10: "app", 20: "app" }, { stubborn: [11] });
    const id = (await f.left.list()).items.find(i => i.id.startsWith("10-"))!.id;
    expect(await f.left.stop([id, id, "99-zz", "x"])).toEqual({ stopped: [id], skipped: ["99-zz", "x"] });
    expect(f.state.signals).toEqual(["SIGTERM 10", "SIGTERM 11", "SIGKILL 11"]);
    expect(await f.pids()).toEqual([20]);
  });

  test("목록을 본 뒤 그 번호를 다른 프로세스가 쓰면 끄지 않는다", async () => {
    const f = measure([{ pid: 10, command: "vite" }], { 10: "app" });
    const id = (await f.left.list()).items[0]!.id;
    f.state.list[0]!.started = "Thu Dec 24 01:10:00 2026";
    expect(await f.left.stop([id])).toEqual({ stopped: [], skipped: [id] });
    expect(f.state.signals).toEqual([]);
  });

  test("끄는 사이에 번호가 남에게 넘어가면 그것에는 보내지 않고, 새로 생긴 자손은 찾아 끈다", async () => {
    const fake = fakeTable([{ pid: 10 }, { pid: 11, ppid: 10 }], { stubborn: [11], onSignal: pid => {
      if (pid === 10) fake.state.list.push({ ...fake.state.list[0]!, pid: 12, ppid: 11, pgid: 12 }, { ...fake.state.list[0]!, pid: 10, ppid: 1, started: "Thu Dec 24 02:00:00 2026" });
    } });
    // 가짜는 신호를 받은 번호를 지우므로, 다시 쓰인 10 은 신호 뒤에 한 번 더 넣는다.
    const signal = fake.table.signal; fake.table.signal = (pid, name) => { signal(pid, name); if (pid === 10) fake.state.list.push({ ...fake.state.list[0]!, pid: 10, ppid: 1, pgid: 10, started: "Thu Dec 24 02:00:00 2026" }); };
    expect(await stopTrees(fake.table, [{ root: { pid: 10, started: STARTED } }], { ...STOP, sleep: async () => {} })).toEqual([true]);
    expect(fake.state.signals.filter(s => s.endsWith(" 10"))).toHaveLength(1);
    expect(fake.state.signals).toContain("SIGTERM 12");
    expect(fake.state.list.map(p => p.pid)).toEqual([10]);
  });

  test("목록을 읽지 못하면 아무것도 끄지 않는다. 끝내 남으면 끄지 못했다고 답한다", async () => {
    const fake = fakeTable([{ pid: 10 }]);
    fake.state.fail = true;
    expect(await stopTrees(fake.table, [{ root: { pid: 10, started: STARTED } }], STOP)).toEqual([false]);
    expect(fake.state.signals).toEqual([]);
    const stuck = fakeTable([{ pid: 10 }]); stuck.table.signal = () => { throw new Error("EPERM"); };
    expect(await stopTrees(stuck.table, [{ root: { pid: 10, started: STARTED } }], { ...STOP, sleep: async () => {} })).toEqual([false]);
  });

  test("처음 볼 때부터 시작 시각이 다르면 끝난 것으로 답하지 않는다. 신호도 보내지 않는다", async () => {
    const root = { pid: 10, started: STARTED }, other = { pid: 10, started: "Thu Dec 24 02:00:00 2026" }, options = { ...STOP, sleep: async () => {} };
    const fake = fakeTable([other, { pid: 20 }]);
    expect(await stopTrees(fake.table, [{ root }, { root: { pid: 20, started: STARTED } }, { root: { pid: 30, started: STARTED } }], options)).toEqual([false, true, true]);
    expect(fake.state.signals).toEqual(["SIGTERM 20"]);
    // 끝난 것을 직접 받았으면 그 번호는 남의 것이다.
    expect(await stopTrees(fakeTable([other]).table, [{ root, ended: true }], options)).toEqual([true]);
  });

  test("묶음은 우리 뿌리의 것일 때만 자손으로 본다", () => {
    const base = fakeTable([{ pid: 10 }, { pid: 30, ppid: 1, pgid: 10 }]).state.list, root = { pid: 10, started: STARTED };
    const pids = (list: Proc[], group?: "leader" | "held") => liveTree(list, { root, group, startedAt: Date.parse("2026-12-24T01:00:00Z") }).map(p => p.pid).sort();
    expect([pids(base), pids(base, "leader"), pids(base.slice(1), "leader"), pids(base.slice(1), "held")]).toEqual([[10], [10, 30], [], [30]]);
    // 그 묶음의 우리 것이 하나라도 살아 있으면 뿌리가 끝난 뒤에도 그 묶음은 우리 것이다.
    const list = [...base.slice(1), { ...base[1]!, pid: 31 }], since = Date.parse("2026-12-24T01:00:00Z");
    expect(liveTree(list, { root, known: [{ pid: 30, started: STARTED }], group: "leader", startedAt: since }).map(p => p.pid).sort()).toEqual([30, 31]);
    expect(liveTree(list, { root, known: [{ pid: 30, started: "x" }], group: "leader", startedAt: since })).toEqual([]);
    // 같은 번호를 다른 프로세스가 쓰면 그 묶음은 남의 것이다.
    expect(pids(base.map(p => p.pid === 10 ? { ...p, started: "Thu Dec 24 03:00:00 2026" } : p), "held")).toEqual([]);
    expect(liveTree([{ ...base[0]!, pid: process.pid }], { root: { pid: process.pid, started: STARTED } })).toEqual([]);
  });

  test("진짜 떠돌이 프로세스를 한글 폴더에서 찾아 자손까지 끈다", async () => {
    const { app } = folder();
    Bun.spawnSync(["/bin/zsh", "-c", "nohup /bin/zsh -c 'sleep 300 & sleep 300; true' >/dev/null 2>&1 &"], { cwd: app });
    const left = new Leftovers({ listProjects: () => [{ id: "p", cwd: app }], minAgeMs: -60_000, stop: STOP });
    let item: Awaited<ReturnType<typeof left.list>>["items"][number] | undefined;
    await until(async () => { (left as unknown as { cached: null }).cached = null; item = (await left.list()).items[0]; return item?.processes === 3; }, "떠돌이 프로세스");
    const pid = Number(item!.id.split("-")[0]);
    expect(await left.stop([item!.id])).toEqual({ stopped: [item!.id], skipped: [] });
    expect(alive(pid)).toBe(false);
    expect((await left.list()).items).toEqual([]);
  }, 30_000);
});

describe("ps·lsof 읽기", () => {
  test("줄 모양", async () => {
    const [p] = parseProcesses("  12   1    12   501 ??       Ss    2048 02-03:04:05 Thu Dec  4 09:05:03 2026     node a\\012b c\n 13 12 12 501 ttys003 Z+ 0 00:01 Thu Dec 24 09:05:03 2026 (node)\n쓰레기\n", 1_000_000_000);
    expect(p).toEqual({ pid: 12, ppid: 1, pgid: 12, uid: 501, tty: null, bytes: 2048 * 1024, started: "Thu Dec  4 09:05:03 2026", startedAt: 1_000_000_000 - (51 * 3600 + 245) * 1000, command: "node a\\012b c" });
    expect(parseListening("p7\nf1\nn*:80\nf2\nn[::1]:81\np8\nf3\nn127.0.0.1:82\n")).toEqual([{ pid: 7, host: "*", port: 80 }, { pid: 7, host: "::1", port: 81 }, { pid: 8, host: "127.0.0.1", port: 82 }]);
    expect([unescapeLsof("/a/\\xed\\x95\\x9c b"), unescapeLsof("/a/한\\\\n"), unescapeLsof("/plain")]).toEqual(["/a/한 b", "/a/한\\n", "/plain"]);
    const me = (await systemProcesses.list([process.pid]))![0]!;
    // 시간대가 바뀌어도 같은 글이도록 UTC 로 적는다.
    expect(Math.abs(Date.parse(`${me.started} UTC`) - me.startedAt)).toBeLessThan(3_000);
    // step-down 이 견주는 글과 같아야 한다.
    expect(me.started).toBe((await import("../server/lifecycle/step-down.ts")).processStartedAt(process.pid)!);
  });
});
