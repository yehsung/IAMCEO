/** 0.4.0(S3): 빌드 줄 훅(server/runner/build-hook.ts). 운영과 같은 틀(가짜 엔진 + 실제 HTTP 서버)에서 서버가 --settings 에 실은 명령을 그대로 셸로 돌린다. 진짜 빌드는 하지 않는다. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLane } from "../server/build-lane.ts";
import { projectFlows, saveBuildQueueSetting } from "../server/project-flow.ts";
import { BUILD_HOOK_MARKER, BUILD_HOOK_TIMEOUT_S, buildHooks } from "../server/runner/build-hook.ts";
import { geminiToolHookConfigFile, geminiToolHookSet } from "../server/runner/gemini-tool-hook.ts";
import { transcriptPath } from "../server/runner/transcript.ts";
import { mergeHooks } from "../server/runner/hooks.ts";
import { claudeGitGuardHooks, guardTexts } from "../server/git-guard.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { coreSetup, type CoreEnv, type CoreSetupOptions } from "./fixtures/core-harness.ts";

const ready = capabilities();
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

async function setup(on = true, options: CoreSetupOptions = {}) {
  const t = await coreSetup(options);
  cleanups.push(async () => { await t.close(); rmSync(t.home, { recursive: true, force: true }); });
  if (on) saveBuildQueueSetting(t.store, { enabled: true });
  return t;
}
const argvOf = (t: CoreEnv, id: string) => t.runs(id).at(-1)!.argv;
const hooksOf = (t: CoreEnv, id: string) => {
  const argv = argvOf(t, id), at = argv.indexOf("--settings");
  return at < 0 ? {} : (JSON.parse(argv[at + 1]!) as { hooks?: Record<string, { matcher?: string; hooks: { command: string; timeout?: number }[] }[]> }).hooks ?? {};
};
const buildHookOf = (t: CoreEnv, id: string) => (hooksOf(t, id).PreToolUse ?? []).find(group => group.hooks[0]!.command.includes(BUILD_HOOK_MARKER));
const worker = async (t: CoreEnv, name: string, extra: { cli?: "codex" } = {}) => (await t.orch.addMember(t.project.id, { name, handle: name, role: "개발", ...extra })).member;
const temp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-build-hook-"))); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

async function run(command: string, input: unknown) {
  const child = Bun.spawn(["/bin/sh", "-c", command], { stdin: new Blob([typeof input === "string" ? input : JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(code).toBe(0); expect(error).toBe("");
  return out ? (JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; updatedInput?: Record<string, unknown>; permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput : null;
}
const call = (cwd: string, tool_input: Record<string, unknown>, id: string = crypto.randomUUID()) => ({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Bash", tool_use_id: id, cwd, tool_input });
/** 서버가 준 명령을 도구가 하듯 돌린다. */
const shell = async (command: string, cwd: string) => {
  const child = Bun.spawn(["/bin/zsh", "-c", command], { cwd, stdout: "pipe", stderr: "pipe" });
  return { out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text(), code: await child.exited };
};
function fakeGradle(dir: string, body: string) { writeFileSync(join(dir, "gradlew"), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, "gradlew"), 0o755); }

describe("Claude", () => {
  test("줄을 켠 서버의 '모두 허용' 세션에만 실린다", async () => {
    const t = await setup(false), before = await worker(t, "before");
    expect(argvOf(t, before.id).join(" ")).not.toContain(BUILD_HOOK_MARKER);
    saveBuildQueueSetting(t.store, { enabled: true });
    const on = await worker(t, "on"), codex = await worker(t, "codex", { cli: "codex" });
    t.store.patchSettings({ permissionMode: "default" });
    const asks = await worker(t, "asks");
    t.store.patchSettings({ permissionMode: "bypassPermissions" });
    expect(buildHookOf(t, on.id)).toMatchObject({ matcher: "Bash", hooks: [{ timeout: BUILD_HOOK_TIMEOUT_S }] });
    for (const id of [asks.id, codex.id]) expect(argvOf(t, id).join(" ")).not.toContain(BUILD_HOOK_MARKER);
    ready.buildQueue = false;
    try { expect(argvOf(t, (await worker(t, "off")).id).join(" ")).not.toContain(BUILD_HOOK_MARKER); } finally { ready.buildQueue = true; }
    // 열쇠는 명령 줄에 없다.
    expect(argvOf(t, on.id).join(" ")).not.toContain(t.store.getMemberToken(on.id)!);
  });

  test("받은 칸은 모두 그대로 두고 command 앞에 두 줄만 붙인다. 허용 판정은 주지 않는다", async () => {
    const t = await setup(), dev = await worker(t, "dev"), dir = temp(), hook = buildHookOf(t, dev.id)!.hooks[0]!.command;
    fakeGradle(dir, "echo 진짜 출력; exit 7");
    const command = "./gradlew assembleDebug # 마지막 말 '따옴표'";
    const input = { command, description: "앱 빌드", timeout: 600_000, run_in_background: true, dangerouslyDisableSandbox: false };
    const out = (await run(hook, call(dir, input)))!;
    expect(Object.keys(out).sort()).toEqual(["hookEventName", "updatedInput"]);
    const { command: changed, ...rest } = out.updatedInput! as { command: string };
    expect(rest).toEqual({ description: "앱 빌드", timeout: 600_000, run_in_background: true, dangerouslyDisableSandbox: false } as never);
    expect(changed.endsWith(`\n${command}`)).toBe(true);
    expect(changed.split("\n")).toHaveLength(2);
    expect(await shell(changed, dir)).toEqual({ out: "진짜 출력\n", err: "", code: 7 });
    const running = buildLane(t.store)!.state().running;
    expect(running).toMatchObject([{ memberId: dev.id }]);
    // 셸이 끝났으니 다음 점검에서 자리를 놓는다.
    await buildLane(t.store)!.sweep();
    expect(buildLane(t.store)!.state().running).toEqual([]);
  });

  test("빌드가 아니거나 다른 도구·깨진 입력이면 아무것도 쓰지 않는다", async () => {
    const t = await setup(), dev = await worker(t, "dev"), dir = temp(), hook = buildHookOf(t, dev.id)!.hooks[0]!.command;
    expect(await run(hook, call(dir, { command: "git status" }))).toBeNull();
    expect(await run(hook, call(dir, { command: "bash missing.sh" }))).toBeNull();
    expect(await run(hook, { ...call(dir, { command: "swift build" }), tool_name: "Read" })).toBeNull();
    expect(await run(hook, "{")).toBeNull();
    expect(buildLane(t.store)!.state().running).toEqual([]);
  });

  test("앞의 빌드가 끝날 때까지 기다렸다가 시작하고, 그동안 팀장에 buildWait 이 보인다", async () => {
    const t = await setup(), first = await worker(t, "first"), second = await worker(t, "second"), dir = temp();
    fakeGradle(dir, "sleep 30");
    const one = (await run(buildHookOf(t, first.id)!.hooks[0]!.command, call(dir, { command: "./gradlew assembleDebug" })))!;
    const child = Bun.spawn(["/bin/zsh", "-c", String(one.updatedInput!.command)], { cwd: dir, detached: true, stdout: "ignore", stderr: "ignore" });
    cleanups.push(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } });
    const waiting = run(buildHookOf(t, second.id)!.hooks[0]!.command, call(dir, { command: "swift test" }));
    await t.waitFor("줄", () => !!t.member(second.id).buildWait);
    expect(t.member(second.id).buildWait).toMatchObject({ ahead: 1, label: "swift test" });
    const seen = await (await t.api("GET", "/api/build-queue")).json() as { running: unknown[]; waiting: { ticket: string }[] };
    expect(seen).toMatchObject({ enabled: true, slots: 1, running: [{ memberId: first.id }], waiting: [{ memberId: second.id, ahead: 1 }] });
    process.kill(-child.pid, "SIGKILL"); await child.exited;
    expect(String((await waiting)!.updatedInput!.command)).toContain("swift test");
    expect(t.member(second.id)).not.toHaveProperty("buildWait");
  }, 30_000);

  test("기다리는 동안 줄 수 있는 새 글이 오면 거절로 답한다", async () => {
    const t = await setup();
    await projectFlows(t.store).set(t.project.id, { interject: true });
    const first = await worker(t, "first"), second = await worker(t, "second"), dir = temp();
    await t.orch.assign(t.project.id, "second", { text: "큰 일 @fake:hold" });
    await t.waitFor("일하는 중", () => t.member(second.id).status === "working");
    await run(buildHookOf(t, first.id)!.hooks[0]!.command, call(dir, { command: "swift build" }));
    const waiting = run(buildHookOf(t, second.id)!.hooks[0]!.command, call(dir, { command: "swift build" }));
    await t.waitFor("줄", () => !!t.member(second.id).buildWait);
    await t.orch.sendUserMessage(t.project.id, { text: "버튼 색부터 바꿔 주세요", targetMemberId: second.id });
    expect(await waiting).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "새 글이 왔습니다. 읽고 나서 필요하면 빌드를 다시 하세요." });
  }, 30_000);

  test("서브에이전트의 명령이면 그렇다고 알린다. 주 세션의 요청은 예전 칸 그대로다", async () => {
    const t = await setup(), dev = await worker(t, "dev"), dir = temp(), hook = buildHookOf(t, dev.id)!.hooks[0]!.command, lane = buildLane(t.store)!;
    const asked = spyOn(lane, "request");
    expect((await run(hook, { ...call(dir, { command: "swift build" }, "a"), agent_id: "agent-1", agent_type: "builder" }))!.updatedInput).toBeTruthy();
    await run(hook, call(dir, { command: "git status; ./x.sh" }, "b"));
    expect(asked.mock.calls.map(c => c[1])).toEqual([{ command: "swift build", cwd: dir, toolUseId: "a", background: false, subagent: true }, { command: "git status; ./x.sh", cwd: dir, toolUseId: "b", background: false }]);
  }, 30_000);

  test("먼저 하게 하기(API)로 기다리던 빌드가 바로 시작한다", async () => {
    const t = await setup(), first = await worker(t, "first"), second = await worker(t, "second"), dir = temp();
    await run(buildHookOf(t, first.id)!.hooks[0]!.command, call(dir, { command: "swift build" }));
    saveBuildQueueSetting(t.store, { slots: 1 });
    const waiting = run(buildHookOf(t, second.id)!.hooks[0]!.command, call(dir, { command: "swift build" }));
    await t.waitFor("줄", () => buildLane(t.store)!.state().waiting.length === 1);
    const res = await t.api("POST", `/api/build-queue/${buildLane(t.store)!.state().waiting[0]!.ticket}/skip`);
    // auto 칸은 모든 답에 있다. 없으면 앱이 옛 서버로 본다.
    expect(await res.clone().json()).toMatchObject({ auto: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ waiting: [] });
    expect((await waiting)!.updatedInput).toBeTruthy();
    saveBuildQueueSetting(t.store, { enabled: false });
    expect(await (await t.api("POST", "/api/build-queue/bt_x/skip")).json()).toMatchObject({ code: "build_queue_off" });
  }, 30_000);

  test("차례를 기다리는 동안은 '진전 없음'으로 보지 않고, 끝나면 그때부터 다시 센다", async () => {
    const t = await setup(true, { directives: "@fake:hold", timings: { healthMs: 50 } }), first = await worker(t, "first"), dev = await worker(t, "dev"), lane = buildLane(t.store)!;
    const ask = (id: string) => lane.request({ id }, { command: "swift build", cwd: t.home, toolUseId: id, background: false }) as { state: string; ticket: string };
    ask(first.id); const queued = ask(dev.id);
    await t.orch.assign(t.project.id, "dev", { text: "오래 걸리는 일" });
    await t.waitFor("턴 시작", () => t.core.held(dev.id) && t.store.listPendingExecutions().find(r => r.memberId === dev.id && r.startedAt));
    const member = t.member(dev.id), log = transcriptPath(member.cwd, member.sessionId!, join(t.home, "claude-home"));
    await t.waitFor("세션 기록", () => existsSync(log));
    await Bun.sleep(300);
    const run = t.store.listPendingExecutions().find(r => r.memberId === dev.id)!, minute = new Date(Date.now() - 60_000).toISOString(), stale = (Date.now() - 120_000) / 1000;
    utimesSync(log, stale, stale);
    t.store.saveExecutionJournal({ ...run, startedAt: minute, lastProgressAt: minute, updatedAt: minute });
    const code = () => t.member(dev.id).statusObservation?.error?.code;
    for (let i = 0; i < 6; i++) { lane.wait({ id: dev.id }, queued.ticket, AbortSignal.timeout(20_000)).catch(() => {}); await Bun.sleep(50); expect(code()).not.toBe("progress_stalled"); }
    lane.skip(queued.ticket);
    expect(Date.parse(t.store.getExecutionJournal(run.runId)!.lastProgressAt!)).toBeGreaterThan(Date.now() - 5_000);
    t.store.saveExecutionJournal({ ...run, startedAt: minute, lastProgressAt: minute, updatedAt: minute });
    await t.waitFor("진전 없음", () => code() === "progress_stalled");
    t.core.release(dev.id);
  }, 30_000);
});

describe("서버가 없거나 이상할 때", () => {
  const hookFor = (url: string, options = {}) => {
    const dir = temp(), config = join(dir, "m.mcp.json");
    writeFileSync(config, JSON.stringify({ mcpServers: { iamceo: { env: { IAMCEO_URL: url, IAMCEO_TOKEN: "t" } } } }));
    return (buildHooks({ runDir: join(dir, "run"), mcpConfigFile: config, ...options }).PreToolUse as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command;
  };
  const serve = (answer: (path: string, body: { ticket?: string }) => Response | Promise<Response>) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async req => answer(new URL(req.url).pathname, await req.json() as never) });
    cleanups.push(() => server.stop(true));
    return `http://127.0.0.1:${server.port}`;
  };
  const build = () => call("/", { command: "swift build" });
  test("서버가 없으면 잠깐 다시 해 보고 그냥 시작한다", async () => {
    expect(await run(hookFor("http://127.0.0.1:9", { lostMs: 1 }), build())).toBeNull();
  });
  test("모르는 답·거절된 열쇠면 바로 시작한다", async () => {
    expect(await run(hookFor(serve(() => Response.json({ state: "새 상태" }))), build())).toBeNull();
    expect(await run(hookFor(serve(() => new Response("", { status: 401 }))), build())).toBeNull();
  });
  test("다시 뜬 서버가 표를 모르면 처음부터 다시 선다", async () => {
    let asked = 0;
    const url = serve(path => path.endsWith("/wait") ? new Response("{}", { status: 404 }) : ++asked === 1 ? Response.json({ state: "queued", ticket: "bt_old", ahead: 1 }) : Response.json({ state: "granted", ticket: "bt_new", prefix: "echo 앞줄\n" }));
    expect((await run(hookFor(url), build()))!.updatedInput).toEqual({ command: "echo 앞줄\nswift build" });
    expect(asked).toBe(2);
  });
  test("상한이 지나면 차례가 아니어도 시작한다", async () => {
    const url = serve(async () => { await Bun.sleep(50); return Response.json({ state: "queued", ticket: "bt_a", ahead: 1 }); });
    expect(await run(hookFor(url, { totalMs: 400 }), build())).toBeNull();
  });
  test("상대 경로는 던진다", () => { expect(() => buildHooks({ runDir: "run", mcpConfigFile: "/a" })).toThrow(); });
});

describe("셸 거름(0.5.0)", () => {
  /** 서버에 묻는지만 본다. 진짜 판정은 서버가 한다. */
  const setupFilter = () => {
    const dir = temp(), config = join(dir, "m.json"), runDir = join(dir, "run"), asked: string[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async req => { asked.push(((await req.json()) as { command: string }).command); return Response.json({ state: "pass" }); } });
    cleanups.push(() => server.stop(true));
    writeFileSync(config, JSON.stringify({ mcpServers: { iamceo: { env: { IAMCEO_URL: `http://127.0.0.1:${server.port}`, IAMCEO_TOKEN: "t" } } } }));
    const hook = (buildHooks({ runDir, mcpConfigFile: config }).PreToolUse as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command;
    return { runDir, asks: async (command: string, extra = {}) => { const before = asked.length; expect(await run(hook, call("/", { command, ...extra }))).toBeNull(); return asked.length > before; } };
  };
  test("빌드일 수 있는 것은 모두 묻고, 흔한 명령은 bun 을 띄우지 않고 끝낸다", async () => {
    const t = setupFilter();
    for (const command of ["swift build", "cd a && ./gradlew x", "/opt/build", "cd x && /opt/build", "a; /opt/build", "ls\n/opt/build", '"/opt/my build"', "A=1 /opt/build", "sleep 1 & /opt/build", "$HOME/go", "bash x", "sh x", ". x", "nice ./go", "if true; then /opt/build; fi", "x=$(./go)", "cd /a && scripts/build", "cd /a\nscripts/build x", "cd /a && FOO=1 tools/ios release", "cd /a; '/opt/build'", "bun test a.test.ts && cd /a && scripts/build"]) expect([command, await t.asks(command)]).toEqual([command, true]);
    for (const command of ["git status", "ls -la /Users/me", "cat /etc/hosts | head -3", "rg 'foo' src", "cd /a/b && git log --oneline -5", "bun test tests/a.test.ts", "npx tsc --noEmit", "echo 한글", "cd /a && cat src/a.ts", "git add src/a.ts && git commit -m 'a/b'"]) expect([command, await t.asks(command)]).toEqual([command, false]);
  }, 60_000);
  test("짧은 시험은 혼자 도는 일의 표시가 있을 때만 묻는다", async () => {
    const t = setupFilter();
    expect(await t.asks("npx tsc --noEmit")).toBe(false);
    mkdirSync(join(t.runDir, "build"), { recursive: true }); writeFileSync(join(t.runDir, "build", "alone"), "");
    expect(await t.asks("npx tsc --noEmit")).toBe(true);
    expect(await t.asks("git status")).toBe(false);
  });
});

test("작업본 막기 훅과 함께 실려도 둘 다 남는다", () => {
  const dir = temp(), config = join(dir, "m.json");
  const guard = { v: 1 as const, texts: guardTexts("ko"), ctx: { profile: "own" as const, project: dir, commonDir: join(dir, ".git"), worktree: dir, branch: "iamceo/m", base: "main", remotes: [] } };
  const merged = mergeHooks(claudeGitGuardHooks({ runDir: dir, memberId: "m_a", config: guard, timeoutSec: 10 }), buildHooks({ runDir: dir, mcpConfigFile: config }));
  expect((merged.PreToolUse as unknown[]).length).toBe(2);
});

describe("Gemini(agy)", () => {
  const layout = (answer: unknown) => {
    const root = temp(), run = join(root, "run"), project = join(root, "proj"), injectDir = join(run, "m.gemini", "agy", "m"), config = join(root, "m.mcp.json"), asked: Record<string, unknown>[] = [];
    mkdirSync(injectDir, { recursive: true }); mkdirSync(project);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async req => { asked.push(await req.json() as never); return Response.json(answer); } });
    cleanups.push(() => server.stop(true));
    writeFileSync(config, JSON.stringify({ mcpServers: { iamceo: { env: { IAMCEO_URL: `http://127.0.0.1:${server.port}`, IAMCEO_TOKEN: "t" } } } }));
    const hook = geminiToolHookSet({ runDir: run, cwd: project, injectDir, build: { mcpConfigFile: config } }).PreToolUse![0]!.hooks[0]!;
    const ask = async (args: Record<string, unknown>) => {
      const child = Bun.spawn(["/bin/sh", "-c", hook.command], { stdin: new Blob([JSON.stringify({ hookEventName: "PreToolUse", cwd: injectDir, workspacePaths: [injectDir, project], toolCall: { id: "c", name: "run_command", args } })]), stdout: "pipe", stderr: "pipe" });
      const out = await new Response(child.stdout).text(); expect(await child.exited).toBe(0);
      return out ? JSON.parse(out) as { decision: string; reason?: string; overwrite?: Record<string, unknown> } : null;
    };
    return { root, run, project, injectDir, asked, hook, ask };
  };
  test("차례를 받은 뒤 두 줄을 cd 묶음 안에 넣고, 끝나면 자리 파일에 끝났다고 적으며 종료 코드는 그대로다", async () => {
    const root = temp(), pid = join(root, "bt_1.pid");
    const t = layout({ state: "granted", ticket: "bt_1", prefix: `echo $$ > '${pid}'; renice -n 10 -p $$ >/dev/null 2>&1\n` });
    fakeGradle(t.project, `[ -s '${pid}' ] && echo 적힘; exit 5`);
    const answer = (await t.ask({ CommandLine: "./gradlew assembleDebug", WaitMsBeforeAsync: 5000 }))!;
    expect(answer.decision).toBe("allow");
    expect(t.asked).toEqual([{ command: "./gradlew assembleDebug", cwd: t.project, toolUseId: "c", background: false }]);
    expect(await shell(String(answer.overwrite!.CommandLine), "/")).toEqual({ out: "적힘\n", err: "", code: 5 });
    expect(readFileSync(pid, "utf8")).toBe("done\n");
    // 서버가 이미 자리를 놓았으면 파일을 다시 만들지 않는다.
    fakeGradle(t.project, `rm -f '${pid}'`);
    expect((await shell(String(answer.overwrite!.CommandLine), "/")).code).toBe(0);
    expect(existsSync(pid)).toBe(false);
    expect(t.hook.timeout).toBe(BUILD_HOOK_TIMEOUT_S);
    expect(JSON.parse(readFileSync(geminiToolHookConfigFile(t.injectDir), "utf8")).build).toBeTruthy();
  });
  test("거절은 막고, 통과·빌드 아님은 예전처럼 cd 만 붙인다", async () => {
    expect(await layout({ state: "deny", reason: "저장 공간" }).ask({ CommandLine: "swift build" })).toEqual({ decision: "deny", reason: "저장 공간" });
    const t = layout({ state: "pass" }), plain = (command: string) => `cd '${t.project}' && {\n${command}\n\n}`;
    expect((await t.ask({ CommandLine: "swift build" }))!.overwrite!.CommandLine).toBe(plain("swift build"));
    expect((await t.ask({ CommandLine: "git status" }))!.overwrite!.CommandLine).toBe(plain("git status"));
    expect(t.asked).toHaveLength(1);
  });
});
