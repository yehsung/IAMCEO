// 0.4.0 S9: 프로그램 켜기·끄기·살피기(server/runs.ts). 진짜 프로세스를 임시 폴더에서 띄운다.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { projectFlows } from "../server/project-flow.ts";
import { provisionalBook } from "../server/provisional-book.ts";
import { portBusy, RUN_LIMITS } from "../server/runs.ts";
import { renderRole } from "../server/roles.ts";
import type { Orchestrator } from "../server/orchestrator.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { alive, cleanup, fixture, until, useProgramCleanup } from "./programs-fixture.ts";

useProgramCleanup();
const ready = capabilities();

const codeOf = async (work: Promise<unknown>) => { try { await work; return null; } catch (error) { return (error as { code?: string }).code ?? (error as Error).message; } };
const freePort = async () => { const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }); const { port } = s; await s.stop(true); return port!; };

describe("켜기", () => {
  test("빈 포트를 골라 켜고 준비되면 주소를 준다. 서버의 비밀 환경은 넘기지 않고, 같은 이름은 지금 것을 돌려준다", async () => {
    const f = await fixture();
    const first = await f.runs.start(f.worker, { name: "web", command: f.serve });
    expect(first).toMatchObject({ already: false, open: false, tail: "", run: { name: "web", state: "running", screen: true, memberId: f.worker.id, memberName: "화면 담당", projectId: f.project.id } });
    const { id, port } = first.run;
    expect(port).toBeGreaterThanOrEqual(RUN_LIMITS.portFrom); expect(port).toBeLessThanOrEqual(RUN_LIMITS.portTo);
    expect(await (await fetch(`http://127.0.0.1:${port}/a`)).text()).toBe("화면 /a");
    const log = await f.runs.logs(id);
    expect(log).toEqual({ text: expect.stringMatching(/ env= browser=none$/), cut: false });
    const path = join(f.home, "runs", `${id}.log`);
    expect([statSync(path).mode & 0o777, statSync(join(f.home, "runs")).mode & 0o777]).toEqual([0o600, 0o700]);

    const pid = f.pidOf(id)!;
    expect(await f.runs.start(f.worker, { name: "web" })).toMatchObject({ already: true, run: { id, port } });
    expect(f.pidOf(id)).toBe(pid);
    // 명령이 바뀌면 끄고 같은 번호로 새로 켠다.
    const changed = await f.runs.start(f.worker, { name: "web", command: `${f.serve} --다시` });
    expect(changed).toMatchObject({ already: false, run: { id, port, state: "running" } });
    expect(alive(pid)).toBe(false);
    const [listed] = await f.runs.list(f.project.id);
    expect(listed!.bytes).toBeGreaterThan(1_000_000);
    expect((await f.runs.managed()).has(f.pidOf(id)!)).toBe(true);

    const last = f.pidOf(id)!;
    expect(await f.runs.stop(id, "owner")).toMatchObject({ state: "stopped", stopReason: "owner" });
    expect([alive(last), f.pidOf(id), f.lines()]).toEqual([false, null, []]);
    // 대표의 켜기: 저장된 명령을 그대로.
    await f.runs.startSaved(id);
    await until(async () => { await f.runs.sweep(); return (await f.runs.get(id)).state === "running"; }, "다시 켜짐");
    expect((await f.runs.get(id)).port).toBe(port);
  }, 60_000);

  test("명령이 정한 다른 포트를 열면 그 번호로 적고, 모든 주소에 열리면 알린다", async () => {
    const f = await fixture(), other = await freePort();
    const { run, open } = await f.runs.start(f.worker, { name: "web", command: `HOST=0.0.0.0 OTHER=${other} ${f.serve}` });
    expect([run.state, run.port, open]).toEqual(["running", other, true]);
  }, 40_000);

  test("작업 폴더 밖, 쓰는 중인 포트, 보이지 않는 글자, 꺼진 기능은 거절한다", async () => {
    const f = await fixture();
    symlinkSync(f.root, join(f.work, "link"));
    for (const cwd of ["..", "/", "link", "없는 폴더", "server.ts"]) expect(await codeOf(f.runs.start(f.worker, { name: "web", command: "sleep 9", cwd }))).toBe("run_outside_folder");
    const taken = createServer(); await new Promise<void>(done => taken.listen(0, "127.0.0.1", done)); cleanup(() => { taken.close(); });
    const port = (taken.address() as { port: number }).port;
    expect(await codeOf(f.runs.start(f.worker, { name: "web", command: f.serve, port }))).toBe("run_port_busy");
    expect(await codeOf(f.runs.start(f.worker, { name: "web", command: "echo \u202e숨김" }))).toBe("run_command_blocked");
    expect(await codeOf(f.runs.start(f.worker, { name: "web" }))).toBe("run_not_found");
    expect(await f.runs.list(f.project.id)).toEqual([]);
    await projectFlows(f.store).set(f.project.id, { programs: false });
    expect(await codeOf(f.runs.start(f.worker, { name: "web", command: "sleep 9" }))).toBe("run_off");
  });

  test("포트가 쓰는 중인지는 ::1 과 모든 주소까지 본다", async () => {
    for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) {
      const taken = createServer(); await new Promise<void>(done => taken.listen(0, host, done));
      const { port } = taken.address() as { port: number };
      expect([host, await portBusy(port)]).toEqual([host, true]);
      await new Promise(done => taken.close(done));
      expect([host, await portBusy(port)]).toEqual([host, false]);
    }
  });

  test("팀장 하나는 셋, 서버 전체는 여덟까지다. 같은 이름을 바꿔 켜는 것은 세지 않는다", async () => {
    const f = await fixture({ readyMs: 10 }), command = "sleep 60", screen = false;
    const others = ["b", "c"].map(handle => f.store.createMember({ projectId: f.project.id, handle, name: handle, kind: "worker", cwd: f.work }));
    for (const name of ["1", "2", "3"]) await f.runs.start(f.worker, { name, command, screen });
    expect(await codeOf(f.runs.start(f.worker, { name: "4", command, screen }))).toBe("run_limit");
    expect((await f.runs.start(f.worker, { name: "3", command: "sleep 61", screen })).run.state).toBe("starting");
    for (const name of ["1", "2", "3"]) await f.runs.start(others[0]!, { name, command, screen });
    for (const name of ["1", "2"]) await f.runs.start(others[1]!, { name, command, screen });
    expect(await codeOf(f.runs.start(others[1]!, { name: "3", command, screen }))).toBe("run_limit");
    expect(await f.runs.stopProject(f.project.id)).toBe(true);
    expect((await f.runs.list(f.project.id)).every(run => run.state === "stopped")).toBe(true);
  }, 40_000);
});

describe("작업본", () => {
  test("작업본 팀장은 작업본 안에서만, 셸 명령과 같은 막기를 거쳐 켠다. 지우기 전에 끈다", async () => {
    const f = await fixture(), path = join(f.work, ".worktrees", "pay");
    mkdirSync(path, { recursive: true });
    Bun.spawnSync(["git", "init", "-q", "-b", "main", f.work]);
    const wt = f.store.createWorktree({ id: "wt_1", projectId: f.project.id, memberId: f.worker.id, memberName: f.worker.name, handle: "web", path, dir: "pay", branch: "iamceo/pay", baseRef: "main", baseSha: "a".repeat(40), state: "active", setup: null });
    const member = f.store.requireMember(f.worker.id);
    expect(await codeOf(f.runs.start(member, { name: "web", command: "sleep 60", cwd: f.work }))).toBe("run_outside_folder");
    expect(await codeOf(f.runs.start(member, { name: "web", command: `cd '${f.work}' && git merge iamceo/pay` }))).toBe("run_command_blocked");
    const { run } = await f.runs.start(member, { name: "watch", command: "sleep 60", screen: false });
    const pid = f.pidOf(run.id)!;
    expect(await f.runs.stopInside(join(f.work, ".worktrees", "other"))).toBe(true);
    expect(alive(pid)).toBe(true);
    expect(await f.runs.stopInside(path)).toBe(true);
    expect([alive(pid), await f.runs.get(run.id)]).toMatchObject([false, { state: "stopped", stopReason: "worktree_removed" }]);
    f.store.patchWorktree(wt.id, { state: "removing" });
    expect(await codeOf(f.runs.startSaved(run.id))).toBe("run_outside_folder");
    // 팀장이 없어져도 치우는 중인 작업본에서는 켜지 않는다. 다 쓰고 남은 기록은 막지 않는다.
    f.store.removeMember(f.worker.id);
    for (const state of ["removing", "closing", "kept", "removed"] as const) {
      f.store.patchWorktree(wt.id, { state });
      expect([state, await codeOf(f.runs.startSaved(run.id))]).toEqual([state, "run_outside_folder"]);
    }
    expect((await f.runs.get(run.id)).state).toBe("stopped");
    f.store.patchWorktree(wt.id, { state: "gone" });
    expect(await codeOf(f.runs.startSaved(run.id))).toBe(null);
  }, 40_000);
});

describe("추천안으로 먼저 하는 동안", () => {
  test("팀장의 올리기와 배포는 프로그램으로도 켜지 못하고, 보통 프로그램은 켠다. 대표가 추천안으로 답하면 풀린다", async () => {
    const f = await fixture(), path = join(f.work, ".worktrees", "pay");
    mkdirSync(path, { recursive: true });
    Bun.spawnSync(["git", "init", "-q", "-b", "main", f.work]);
    const wt = f.store.createWorktree({ id: "wt_1", projectId: f.project.id, memberId: f.worker.id, memberName: f.worker.name, handle: "web", path, dir: "pay", branch: "iamceo/pay", baseRef: "main", baseSha: "a".repeat(40), state: "active", setup: null });
    const member = f.store.requireMember(f.worker.id), at = new Date().toISOString();
    // 배포 도구는 이 PATH 에서 찾지 못하므로 막기가 풀려도 실제로 돌지 않는다.
    const release = "PATH=/없는-폴더 vercel --prod", start = (command: string, name = "web") => codeOf(f.runs.start(member, { name, command, screen: false }));
    const card = f.store.createDecision({ projectId: f.project.id, memberId: member.id, who: member.name, title: "정렬 순서", options: [{ k: "a", label: "최신순" }, { k: "b", label: "이름순" }], rec: "a" });
    const book = provisionalBook(f.store), record = { choice: "a", undo: "커밋을 되돌립니다", startsAt: at, startedAt: at, worktreeId: wt.id };
    book.write(card.id, { ...record, state: "running", block: true });
    for (const command of [release, "git push origin iamceo/pay", `bash -c "${release}"`]) expect([command, await start(command)]).toEqual([command, "run_command_blocked"]);
    expect(await start("sleep 60", "watch")).toBeNull();
    book.write(card.id, { ...record, state: "confirmed" });
    expect(await start(release)).toBeNull();
  }, 40_000);
});

describe("꺼짐", () => {
  test("스스로 죽으면 까닭과 함께 적고 팀장에게 깨우지 않는 한 줄만 준다. 다시 켜지 않는다", async () => {
    const f = await fixture();
    const { run } = await f.runs.start(f.worker, { name: "web", command: f.serve });
    process.kill(f.pidOf(run.id)!, "SIGKILL");
    await until(async () => (await f.runs.get(run.id)).state === "failed", "죽음");
    expect(await f.runs.get(run.id)).toMatchObject({ state: "failed", stopReason: "crashed", exitCode: 137 });
    expect(f.lines()).toEqual([{ text: expect.stringContaining("web(종료 코드 137)"), wake: false }]);
    await f.runs.sweep(); await Bun.sleep(100);
    expect((await f.runs.get(run.id)).state).toBe("failed");
  }, 40_000);

  test("켜자마자 죽으면 도구의 답에 기록 끝부분을 주고 따로 알리지 않는다. 비밀은 가린다", async () => {
    const f = await fixture();
    const { run, tail } = await f.runs.start(f.worker, { name: "web", command: "echo '\u001b'; echo OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789; echo 설정 없음 >&2; exit 3".replace("\u001b", "\\e[31m빨강\\e[0m") });
    expect(run).toMatchObject({ state: "failed", exitCode: 3 });
    expect(tail).toContain("설정 없음");
    expect(tail).not.toContain("abcdefghijklmnop");
    expect(f.lines()).toEqual([]);
  }, 40_000);

  test("앞 프로세스만 끝나고 뒤에 남긴 것도 함께 끈다", async () => {
    const f = await fixture();
    const { run } = await f.runs.start(f.worker, { name: "web", command: "sleep 300 & echo $! > child; exit 0" });
    expect(run).toMatchObject({ state: "failed", stopReason: "crashed", exitCode: 0 });
    expect(alive(Number(readFileSync(join(f.work, "child"), "utf8")))).toBe(false);
  }, 40_000);

  test("화면이 없는 프로그램이 0 으로 끝난 것은 죽은 것이 아니다", async () => {
    const f = await fixture();
    const { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 1.6", screen: false });
    expect(run).toMatchObject({ state: "running", port: null });
    await until(async () => (await f.runs.get(run.id)).state === "stopped", "끝남");
    expect(await f.runs.get(run.id)).toMatchObject({ exitCode: 0 });
    expect(f.lines()[0]!.text).toContain("일을 마치고");
  }, 40_000);

  test("24시간 쓰지 않으면 끈다. 새 기록이나 화면 연결이 있으면 이어 간다", async () => {
    let skew = 0;
    const f = await fixture({ now: () => Date.now() + skew });
    const { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 300", screen: false });
    skew = 23 * 3_600_000; f.runs.used(run.id);
    skew = 30 * 3_600_000; await f.runs.sweep();
    expect((await f.runs.get(run.id)).state).toBe("running");
    skew = 48 * 3_600_000; await f.runs.sweep();
    expect(await f.runs.get(run.id)).toMatchObject({ state: "stopped", stopReason: "idle" });
    expect(f.lines()).toEqual([{ text: expect.stringContaining("24시간"), wake: false }]);
  }, 40_000);

  test("기능을 끄거나 프로젝트를 보관하면 모두 끄고, 지울 때는 기록도 지운다", async () => {
    const f = await fixture();
    const start = async () => { const { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 300", screen: false }); return { id: run.id, pid: f.pidOf(run.id)! }; };
    const a = await start();
    await projectFlows(f.store).set(f.project.id, { programs: false });
    await until(() => !alive(a.pid), "기능 끔");
    await projectFlows(f.store).set(f.project.id, { programs: true });
    const b = await start();
    f.store.patchProject(f.project.id, { archived: true }); await f.runs.sweep();
    expect([alive(b.pid), (await f.runs.get(b.id)).state]).toEqual([false, "stopped"]);
    f.store.patchProject(f.project.id, { archived: false });
    const c = await start(), log = join(f.home, "runs", `${c.id}.log`);
    await f.runs.forgetProject(f.project.id);
    expect(alive(c.pid)).toBe(false);
    expect(() => statSync(log)).toThrow();
  }, 40_000);

  test("끄지 못하면 꺼졌다고 적지 않는다", async () => {
    const f = await fixture({ stop: { graceMs: 300, pollMs: 20 } });
    const { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 300", screen: false });
    const { systemProcesses } = await import("../server/process-tree.ts"), signal = systemProcesses.signal;
    systemProcesses.signal = () => { throw new Error("EPERM"); };
    try {
      expect(await codeOf(f.runs.stop(run.id, "owner"))).toBe("run_stop_failed");
      expect(await f.runs.stopInside(f.work)).toBe(false);
      expect(await codeOf(f.runs.forgetProject(f.project.id))).toBe("run_stop_failed");
    } finally { systemProcesses.signal = signal; }
    expect((await f.runs.get(run.id)).state).toBe("running");
    expect((await f.runs.stop(run.id, "owner")).state).toBe("stopped");
  }, 40_000);

  test("켤 때 시작 시각을 읽지 못했으면 다음에 읽어 적고, 읽기 전에는 껐다고 답하지 않는다", async () => {
    const { systemProcesses } = await import("../server/process-tree.ts");
    let blind = true;
    const f = await fixture({ readyMs: 10, table: { ...systemProcesses, list: pids => blind ? Promise.resolve(null) : systemProcesses.list(pids) } });
    const { run } = await f.runs.start(f.worker, { name: "watch", command: "sleep 300", screen: false });
    const pid = f.pidOf(run.id)!;
    expect(await codeOf(f.runs.stop(run.id, "owner"))).toBe("run_stop_failed");
    expect([alive(pid), (await f.runs.get(run.id)).state]).toEqual([true, "starting"]);
    blind = false;
    expect((await f.runs.stop(run.id, "owner")).state).toBe("stopped");
    expect(alive(pid)).toBe(false);
  }, 40_000);

  test("기록은 2MB 를 넘으면 끝 512KB 만 남고, 프로그램은 이어서 쓴다", async () => {
    const f = await fixture();
    const { run } = await f.runs.start(f.worker, { name: "watch", command: "yes 가나다라마바사 | head -c 3000000; echo 여기까지; while true; do sleep 0.2; [ -f go ] && echo 이어서 && rm go; done", screen: false });
    const path = join(f.home, "runs", `${run.id}.log`);
    await until(() => statSync(path).size >= 3_000_000, "큰 기록");
    await f.runs.sweep();
    expect(statSync(path).size).toBeLessThanOrEqual(RUN_LIMITS.logKeep);
    writeFileSync(join(f.work, "go"), "");
    await until(() => readFileSync(path, "utf8").trimEnd().endsWith("이어서"), "이어 쓰기");
    const log = await f.runs.logs(run.id, 3);
    expect([log.cut, log.text.split("\n").at(-1), log.text.split("\n")]).toMatchObject([true, "이어서", { length: 3 }]);
  }, 40_000);
});

describe("run 도구와 지침", () => {
  test("켠 프로젝트의 팀장에게만 있고, 끈 프로젝트는 목록과 지침이 글자까지 그대로다", async () => {
    const f = await fixture(), host = { store: f.store }, names = (id: string) => listAgentTools(f.store.requireMember(id), host).map(t => t.name);
    const lead = f.store.createMember({ projectId: f.project.id, handle: "lead2", name: "총괄", kind: "conductor", cwd: f.work });
    expect(names(f.worker.id)).toContain("run");
    expect(names(lead.id)).not.toContain("run");
    await projectFlows(f.store).set(f.project.id, { programs: false });
    const off = JSON.stringify(listAgentTools(f.worker, host));
    ready.programs = false;
    await projectFlows(f.store).set(f.project.id, { programs: true });
    expect(JSON.stringify(listAgentTools(f.worker, host))).toBe(off);
    const vars = { PROJECT: "예시", NAME: "이름", ROLE: "", CONDUCTOR: "총괄" };
    const text = renderRole("worker", { ...vars, FLOW: { programs: true } });
    expect(text).toContain("## 켜 두는 프로그램");
    expect(text.replace(/\n*## 켜 두는 프로그램[\s\S]*?(?=\n+## |$)/, "").trim()).toBe(renderRole("worker", vars).trim());
    for (const kind of ["conductor", "pm", "secretary", "root"] as const) expect(renderRole(kind, { ...vars, FLOW: { programs: true } })).toBe(renderRole(kind, vars));
  });

  test("답은 짧고, 이름을 빼면 하나뿐일 때 그것을 쓴다. 자기 것만 다룬다", async () => {
    const f = await fixture(), orch = { store: f.store } as unknown as Orchestrator;
    const call = async (args: Record<string, unknown>, member = f.worker) => { const r = await handleAgentTool(orch, member, "run", args); return (r.isError ? "오류 " : "") + r.text; };
    expect(await call({ action: "list" })).toBe("켜 둔 프로그램이 없다");
    expect(await call({ action: "start", command: "sleep 1" })).toContain("name 이 필요하다");
    expect(await call({ action: "start", name: "a b", command: "sleep 1" })).toStartWith("오류 인자가 잘못되었습니다");
    const started = await call({ action: "start", name: "web", command: f.serve });
    expect(started).toMatch(/^web: 켜짐 · http:\/\/localhost:43\d{3}$/);
    expect(await call({ action: "start", name: "web" })).toBe(`${started} · 이미 켜져 있던 것이다`);
    expect(await call({ action: "list" })).toBe(started);
    expect(await call({ action: "logs", lines: 1 })).toContain("pid=");
    const other = f.store.createMember({ projectId: f.project.id, handle: "b", name: "다른 팀장", kind: "worker", cwd: f.work });
    expect(await call({ action: "stop", name: "web" }, other)).toContain("오류");
    const pid = f.pidOf((await f.runs.list(f.project.id))[0]!.id)!;
    expect(await call({ action: "restart" })).toBe(started);
    expect(alive(pid)).toBe(false);
    expect(await call({ action: "stop" })).toBe("web: 꺼짐");
    expect(realpathSync(f.work)).toBe(f.work);
  }, 60_000);
});
