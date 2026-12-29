// 0.5.0(12-29): 서버를 새 판으로 올리자 쉬는 세션들이 새 설정으로 다시 열리면서, 그 세션이 뒤에서 돌리던 명령이 함께 죽었다. 명령이 끝난 뒤로 미룬다.
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentToolsImpl, PostInput } from "../server/orchestrator.ts";
import { cliCommands, type Proc } from "../server/process-tree.ts";
import type { Member } from "../shared/types.ts";
import { coreSetup, type CoreEnv } from "./fixtures/core-harness.ts";

const TOOLS: AgentToolsImpl = {
  listAgentTools: () => [],
  async handleAgentTool(orch, member, name, args) {
    if (name === "post") return { text: `보고함 ${(await orch.recordPost(member, args as unknown as PostInput)).id}` };
    return { text: "모르는 도구", isError: true };
  },
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close().catch(() => {}); });

const proc = (ppid: number, command: string, tty: string | null = null): Proc => ({ pid: 90_000 + command.length, ppid, pgid: 1, uid: 501, tty, bytes: 1, started: "x", startedAt: 0, command });
const SHELL = "/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-a.sh 2>/dev/null && eval 'bash watch.sh'";
const TIMINGS = { tickMs: 150, healthMs: 40, retryMs: 30, inputBusyRetryMs: 30, writeSettleMs: 40, startGraceMs: 200, blockedNoticeMs: 60, commandsHoldMs: 120 };
const QUIET_MS = 700;

async function worker(t: CoreEnv, name: string, handle: string): Promise<Member> {
  const w = (await t.orch.addMember(t.project.id, { name, handle, role: name })).member;
  await t.orch.assign(t.project.id, w.handle, { text: `준비 @fake:post=${handle}준비` });
  await t.waitFor("첫 보고", () => t.texts().some(m => m.title === `${handle}준비`));
  await t.idle(w.id);
  return t.member(w.id);
}

test("CLI 의 명령만 센다: 도구 서버·잠자기 막기·변경 확인·IAMCEO 의 것과 손자는 빼고", () => {
  const list = [
    proc(7, SHELL), proc(7, "bash send.sh"), proc(8, SHELL),
    proc(7, "/Users/x/.bun/bin/bun --config=/x/iamceo-empty-bunfig.toml --no-env-file bridge.ts", "ttys001"), proc(7, "/x/python /x/blender-mcp", "ttys001"),
    proc(7, "caffeinate -i -t 300"), proc(7, `/bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper sh git status`),
    proc(7, "/bin/sh -c cd '/Users/x/.iamceo/run' 2>/dev/null && BUN_BE_BUN=1 '/Users/x/.bun/bin/bun' hook.ts"),
  ];
  expect(cliCommands(list, 7).map(p => p.command)).toEqual([SHELL, "bash send.sh"]);
});

describe("돌리는 명령이 있는 세션", () => {
  test("명령이 끝날 때까지 다시 열지 않고, 그동안 온 일은 받는다. 서버를 다시 띄워도 같다", async () => {
    // 가짜 core 의 어느 터미널이든 명령 하나를 돌리고 있다.
    let running = true;
    const processes = { list: async () => running ? Array.from({ length: 200 }, (_, i) => proc(40_000 + i, SHELL)) : [] };
    let t = await coreSetup({ agentTools: TOOLS, timings: TIMINGS, processes });
    cleanups.push(() => t.close());
    const w = await worker(t, "서버 관리", "ops"), runs = t.runs(w.id).length;
    await t.orch.cliUpdated("claude");
    await Bun.sleep(QUIET_MS);
    expect(t.runs(w.id)).toHaveLength(runs);
    await t.orch.assign(t.project.id, w.handle, { text: "다음 일 @fake:post=다음일" });
    await t.waitFor("미루는 동안에도 일을 받음", () => t.texts().some(m => m.title === "다음일"));
    await t.idle(w.id);
    expect(t.runs(w.id)).toHaveLength(runs);

    const first = t;
    t = await first.restart();
    cleanups.push(() => first.close());
    await Bun.sleep(QUIET_MS);
    expect(t.runs(w.id)).toHaveLength(runs);
    expect(t.orch.cliUpdateStatus("claude").pending).toBeGreaterThanOrEqual(1);

    running = false;
    await t.waitFor("명령이 끝난 뒤 같은 대화로 다시 열림", () => t.runs(w.id).length === runs + 1, 20_000);
    expect(t.runs(w.id).at(-1)!.resumeFlag).toBe(w.sessionId);
  }, 60_000);

  test("프로세스 목록을 읽지 못하면 예전처럼 다시 연다", async () => {
    const t = await coreSetup({ agentTools: TOOLS, timings: TIMINGS, processes: { list: async () => null } });
    cleanups.push(() => t.close());
    const w = await worker(t, "문서 정리", "docs"), runs = t.runs(w.id).length;
    await t.orch.cliUpdated("claude");
    await t.waitFor("다시 열림", () => t.runs(w.id).length === runs + 1);
  }, 60_000);
});
