// 0.4.0(S1): PostToolBatch 훅 스크립트(server/runner/interject-hook.ts). 실제 셸로 돌리고, 서버 자리는 시험용 HTTP 서버다.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_CLOSE_MS } from "../server/delivery-recovery.ts";
import { INTERJECT_HOOK_TIMEOUT_S, INTERJECT_REQUEST_MS, interjectFlagPath, interjectHooks } from "../server/runner/interject-hook.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const close of cleanups.splice(0)) close(); });

function setup(answer: (req: Request) => Response | Promise<Response>, requestMs = 400) {
  const dir = mkdtempSync(join(tmpdir(), "iamceo 훅's-")), runDir = join(dir, "run");
  mkdirSync(runDir, { recursive: true });
  const seen: { auth: string | null; body: unknown }[] = [];
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) { seen.push({ auth: req.headers.get("authorization"), body: await req.clone().json() }); return answer(req); } });
  cleanups.push(() => { server.stop(true); rmSync(dir, { recursive: true, force: true }); });
  const mcpConfigFile = join(runDir, "m_1.mcp.json");
  writeFileSync(mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { env: { IAMCEO_URL: `http://127.0.0.1:${server.port}`, IAMCEO_TOKEN: "tk_test" } } } }));
  const hooks = interjectHooks({ runDir, memberId: "m_1", mcpConfigFile, requestMs }) as { PostToolBatch: { hooks: { command: string; timeout: number }[] }[] };
  const hook = hooks.PostToolBatch[0]!.hooks[0]!;
  const flag = interjectFlagPath(runDir, "m_1");
  const raise = () => { mkdirSync(join(runDir, "interject"), { recursive: true }); writeFileSync(flag, ""); };
  const run = async (input: unknown = { hook_event_name: "PostToolBatch", session_id: "s1" }, env: Record<string, string> = {}) => {
    const child = Bun.spawn(["/bin/sh", "-c", hook.command], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } as Record<string, string> });
    child.stdin.write(typeof input === "string" ? input : JSON.stringify(input)); child.stdin.end();
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { out, err, code: await child.exited };
  };
  return { runDir, hook, flag, raise, run, seen, server, mcpConfigFile };
}

describe("하던 턴에 글을 넣는 훅", () => {
  test("표시 파일이 없으면 Bun 을 띄우지도 서버에 묻지도 않는다", async () => {
    const t = setup(() => Response.json({ context: "글" }));
    rmSync(join(t.runDir, "iamceo-interject-hook.mjs")); // 띄웠다면 여기서 티가 난다
    expect(await t.run()).toEqual({ out: "", err: "", code: 0 });
    expect(t.seen).toEqual([]);
  });
  test("표시 파일이 있으면 자기 열쇠와 세션으로 묻고 받은 글을 훅 답으로 쓴다", async () => {
    const t = setup(() => Response.json({ context: "[IAMCEO 중간 전달 abcd2345]\n줄 '둘' \"셋\"" }));
    t.raise();
    const result = await t.run(undefined, { HTTP_PROXY: "http://127.0.0.1:1", http_proxy: "http://127.0.0.1:1" });
    expect(result).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(result.out)).toEqual({ hookSpecificOutput: { hookEventName: "PostToolBatch", additionalContext: "[IAMCEO 중간 전달 abcd2345]\n줄 '둘' \"셋\"" } });
    expect(t.seen).toEqual([{ auth: "Bearer tk_test", body: { sessionId: "s1", hookEvent: "PostToolBatch" } }]);
    expect(t.hook.command).not.toContain("tk_test");
    expect(t.hook.timeout).toBe(INTERJECT_HOOK_TIMEOUT_S);
  });
  test("서브에이전트·다른 사건·깨진 입력이면 묻지 않는다", async () => {
    const t = setup(() => Response.json({ context: "글" }));
    t.raise();
    for (const input of [{ hook_event_name: "PostToolBatch", session_id: "s1", agent_id: "a1" }, { hook_event_name: "PostToolUse", session_id: "s1" }, { hook_event_name: "PostToolBatch" }, "{", ""])
      expect(await t.run(input)).toEqual({ out: "", err: "", code: 0 });
    expect(t.seen).toEqual([]);
  });
  test("빈 답·오류·늦은 답·이상한 답이면 아무것도 쓰지 않고 0 으로 끝난다", async () => {
    let answer: () => Response | Promise<Response> = () => Response.json({ context: null });
    const t = setup(() => answer());
    t.raise();
    const answers: (typeof answer)[] = [() => Response.json({ context: null }), () => Response.json({ context: "" }), () => Response.json({ context: "글" }, { status: 409 }), () => new Response("<html>"),
      async () => { await Bun.sleep(900); return Response.json({ context: "늦은 글" }); }];
    for (const next of answers) { answer = next; expect(await t.run()).toEqual({ out: "", err: "", code: 0 }); }
    t.server.stop(true);
    expect(await t.run()).toEqual({ out: "", err: "", code: 0 });
    rmSync(t.mcpConfigFile);
    expect(await t.run()).toEqual({ out: "", err: "", code: 0 });
    rmSync(t.runDir, { recursive: true });
    expect(await t.run()).toEqual({ out: "", err: "", code: 0 });
  }, 20_000);
  test("스크립트는 본인만 읽고 임시 파일을 남기지 않는다. 이상한 팀장 id·상대 경로는 거절한다", () => {
    const t = setup(() => Response.json({}));
    const script = join(t.runDir, "iamceo-interject-hook.mjs");
    expect(existsSync(script)).toBe(true);
    expect(statSync(script).mode & 0o777).toBe(0o600);
    expect(readdirSync(t.runDir).filter(name => name.endsWith(".tmp"))).toEqual([]);
    for (const memberId of ["../x", "a b", ""]) expect(() => interjectHooks({ runDir: t.runDir, memberId, mcpConfigFile: t.mcpConfigFile })).toThrow();
    expect(() => interjectHooks({ runDir: "run", memberId: "m_1", mcpConfigFile: t.mcpConfigFile })).toThrow();
  });
  test("시간의 앞뒤: 서버 답 < 훅 제한 < 훅이 닫힌 것으로 보는 때", () => {
    expect(INTERJECT_REQUEST_MS + 3_000).toBeLessThan(INTERJECT_HOOK_TIMEOUT_S * 1000);
    expect(INTERJECT_HOOK_TIMEOUT_S * 1000).toBeLessThan(HOOK_CLOSE_MS);
  });
});
