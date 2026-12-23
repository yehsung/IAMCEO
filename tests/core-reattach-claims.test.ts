// 0.4.0(S13 B2): 붙어 있는 팀장을 다시 볼 때 전체 터미널 목록 대신 그 팀장·그 세션의 터미널만 받는다(CoreRunner.liveClaims).
// 판정은 하나도 달라지면 안 된다. 라벨로 거르지 않는 가짜 엔진(늘 전체 목록 = 예전 코드가 보던 것)과 거르는 가짜 엔진의 답을 견준다.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreTerminal } from "../server/runner/core-client.ts";
import { CoreRunner } from "../server/runner/core.ts";
import type { RunnerMember } from "../server/runner/types.ts";

const methods = ["terminal.run", "terminal.list", "terminal.get", "terminal.read", "terminal.send", "terminal.interrupt", "terminal.kill", "terminal.keys"];
const composer = `prior output\n${"─".repeat(30)}\n❯ \n${"─".repeat(30)}\n`;
const member = (extra: Partial<RunnerMember> = {}): RunnerMember => ({ id: "member-one", sessionGeneration: 1, projectId: "project-one", cli: "claude", handle: "worker", name: "Worker", cwd: "/tmp", sessionId: null, paneId: null, model: null, effort: null, subagentModel: null, permissionMode: "default", kind: "worker", ...extra });
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

type Filter = "labels" | "ignored" | "rejected";
async function engine(filter: Filter) {
  const dir = mkdtempSync(join(tmpdir(), "iamceo-claims-")), socketPath = join(dir, "c.sock");
  const terminals = new Map<string, CoreTerminal>(), lists: { labels: Record<string, string> | null; count: number }[] = [], sockets = new Set<Socket>();
  let onList: (() => void) | null = null;
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const { id, method, params } = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
        const reply = (body: object) => socket.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");
        let result: unknown;
        if (method === "hello") result = { generation: 1, version: "test", methods, features: [] };
        else if (method === "terminal.list") {
          if (params.labels && filter === "rejected") { reply({ error: { code: -32602, message: "unknown field labels", data: { kind: "invalid_params" } } }); continue; }
          onList?.();
          const found = [...terminals.values()].filter(t => t.state === "live" && (filter !== "labels" || Object.entries(params.labels ?? {}).every(([key, value]) => t.labels[key] === value)));
          lists.push({ labels: params.labels ?? null, count: found.length });
          result = { terminals: found };
        } else if (method === "terminal.run") {
          const terminal: CoreTerminal = { address: "t1", argv: params.argv, cwd: params.cwd, labels: params.labels, state: "live", cols: 160, rows: 50, turn: 0, status: { state: "idle", app: "claude-code" }, reported: true };
          terminals.set("t1", terminal); result = terminal;
        } else if (method === "terminal.get") result = terminals.get(params.terminal);
        else if (method === "terminal.read") result = { text: composer, complete: true, how: "screen" };
        reply(result === undefined ? { error: { code: -32000, message: "no terminal", data: { kind: "not_found" } } } : { result });
      }
    });
  });
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  const opts = { systemPromptFile: join(dir, "rules.md"), mcpConfigFile: join(dir, "mcp.json"), resume: false };
  writeFileSync(opts.systemPromptFile, "rules"); writeFileSync(opts.mcpConfigFile, "{\"mcpServers\":{}}");
  const runner = new CoreRunner({ socketPath, claudeBin: "/fake/claude", codexBin: "/fake/codex", claudeHome: join(dir, "claude-home"), codexHome: join(dir, "codex-home"), contextHome: dir }, { pollMs: 60_000, rpcTimeoutMs: 1_000 });
  cleanups.push(async () => { await runner.shutdown(); for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); });
  const started = await runner.start(member(), opts);
  lists.length = 0;
  return { runner, terminals, lists, sessionId: started.sessionId!, whenListed(value: (() => void) | null) { onList = value; } };
}
type Engine = Awaited<ReturnType<typeof engine>>;

/** 씨앗으로 정한 난수. 두 엔진에 같은 세계를 만든다. */
function random(seed: number) {
  let state = seed + 1;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  return { chance: (p: number) => next() < p, pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]! };
}
/** 엔진의 터미널과 서버가 아는 팀장을 흩뜨린다: 터미널이 사라짐·둘·남의 라벨·다른 세대·같은 세션을 쥔 남. */
function scramble(f: Engine, seed: number): RunnerMember {
  const r = random(seed), first = f.terminals.get("t1")!;
  const other = (address: string): CoreTerminal => ({ ...structuredClone(first), address, state: r.pick(["live", "live", "finished"]), labels: { ...first.labels,
    "iamceo.member": r.pick(["member-one", "member-two", "member-three"]), "iamceo.project": r.pick(["project-one", "project-one", "project-two"]),
    "iamceo.generation": r.pick(["1", "1", "2"]), "iamceo.session": r.pick([f.sessionId, "session-other", "session-third"]) } });
  if (r.chance(0.6)) for (const address of ["t2", "t3"]) if (r.chance(0.6)) f.terminals.set(address, other(address));
  if (r.chance(0.15)) f.terminals.delete("t1");
  else if (r.chance(0.15)) first.state = "finished";
  else if (r.chance(0.25)) first.labels = other("t1").labels;
  else if (r.chance(0.1)) first.cwd = "/elsewhere";
  return member({ paneId: r.pick(["t1", "t1", "t1", "t2", null]), sessionId: r.pick([f.sessionId, f.sessionId, f.sessionId, null, "session-other"]), sessionGeneration: r.pick([1, 1, 1, 1, 2]) });
}

describe("붙어 있는 팀장을 다시 보는 판정은 전체 목록을 볼 때와 같다", () => {
  test("흩뜨린 세계 200개에서 답과 그 뒤 붙어 있는 터미널이 같다", async () => {
    const seen = new Map<string, number>();
    for (let seed = 0; seed < 200; seed++) {
      const answers = await Promise.all((["ignored", "labels"] as const).map(async filter => {
        const f = await engine(filter), result = await f.runner.reattachOwned(scramble(f, seed));
        return JSON.stringify({ result, state: f.runner.observationState("member-one") }).replaceAll(f.sessionId, "<session>").replace(/"observedAt":"[^"]+"/g, "");
      }));
      expect(answers[1], `seed ${seed}`).toBe(answers[0]!);
      const { result } = JSON.parse(answers[0]!.replace(/\{,/g, "{").replace(/,,/g, ",")) as { result: { outcome: string; code?: string } };
      seen.set(`${result.outcome}:${result.code ?? ""}`, (seen.get(`${result.outcome}:${result.code ?? ""}`) ?? 0) + 1);
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    }
    // 갈래마다 실제로 지나갔는지: 다시 붙음, 없음, 소유가 바뀜, 터미널이 둘, 세션을 남이 쥠.
    for (const kind of ["rejoined:", "not_found:no_owned_terminal", "conflict:ownership_changed", "conflict:multiple_terminals", "conflict:session_owned"]) expect(seen.get(kind) ?? 0, kind).toBeGreaterThan(2);
  }, 60_000);

  test("그대로면 자기 것만 받는다. 달라졌으면 전체 목록으로 정하고, 보는 사이 생긴 둘째 터미널도 바로 안다", async () => {
    const f = await engine("labels"), known = member({ paneId: "t1", sessionId: f.sessionId });
    for (let i = 0; i < 30; i++) f.terminals.set(`o${i}`, { ...structuredClone(f.terminals.get("t1")!), address: `o${i}`, labels: { "iamceo.member": `other-${i}`, "iamceo.project": "project-one", "iamceo.session": `session-${i}` } });
    expect(await f.runner.reattachOwned(known)).toMatchObject({ outcome: "rejoined", started: { paneId: "t1" } });
    expect(f.lists).toEqual([{ labels: { "iamceo.member": "member-one" }, count: 1 }, { labels: { "iamceo.session": f.sessionId }, count: 1 }]);
    f.lists.length = 0;
    f.whenListed(() => { f.terminals.set("t2", { ...structuredClone(f.terminals.get("t1")!), address: "t2" }); });
    expect(await f.runner.reattachOwned(known)).toMatchObject({ outcome: "conflict", code: "multiple_terminals" });
    expect(f.lists.at(-1)).toEqual({ labels: null, count: 32 });
  });

  test("라벨로 거르는 것을 거절하는 엔진이면 예전처럼 전체 목록을 쓴다", async () => {
    const f = await engine("rejected");
    expect(await f.runner.reattachOwned(member({ paneId: "t1", sessionId: f.sessionId }))).toMatchObject({ outcome: "rejoined" });
    expect(f.lists).toEqual([{ labels: null, count: 1 }]);
  });
});
