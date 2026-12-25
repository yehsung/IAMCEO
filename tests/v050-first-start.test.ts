// 0.5.0 첫 사용 점검: 쓸 AI 나 작업 폴더가 없어 띄우지 못했을 때.
// - 엔진의 영어 오류 대신 무엇이 없는지 말한다. 대표의 글에도 할 일을 적는다.
// - 프로젝트를 만든 뒤에도 PM 의 AI 를 바꿔 다시 시작할 수 있다.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { coreSetup, type CoreEnv } from "./fixtures/core-harness.ts";
import { rejection } from "./fixtures/settle.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close().catch(() => {}); });

/** Claude 는 없고 Codex·Gemini 만 있는 Mac. */
async function withoutClaude(): Promise<CoreEnv> {
  const t = await coreSetup({ timings: { tickMs: 100, healthMs: 40, retryMs: 30 }, fake: { checksStart: true } });
  cleanups.push(() => t.close());
  const missing = join(t.home, "bin", "claude");
  t.config.claudeBin = missing;
  (t.runner as unknown as { options: { claudeBin?: string } }).options.claudeBin = missing;
  return t;
}

describe("쓸 AI 가 이 Mac 에 없다", () => {
  test("새 프로젝트: 무엇이 없는지 말하고, 다른 AI 로 다시 시작하면 뜬다", async () => {
    const t = await withoutClaude(), cwd = join(t.home, "새 일");
    mkdirSync(cwd);
    const failed = await t.api("POST", "/api/projects", { name: "새 일", cwd, startConductor: true, chiefCli: "claude" });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ code: "session_start_failed", reason: "claude_not_installed", error: ERROR_CODES.claude_not_installed.ko });
    const project = t.store.listProjects().find(p => p.name === "새 일")!;
    const again = await t.api("POST", `/api/projects/${project.id}/conductor/start`);
    expect(again.status).toBe(502);
    const started = await t.api("POST", `/api/projects/${project.id}/conductor/start`, { cli: "codex" });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ cli: "codex", kind: "conductor" });
    expect(t.runs().at(-1)).toMatchObject({ cli: "codex", projectId: project.id });
  }, 30_000);

  test("본사: 대표의 글에 '실행기에 연결할 수 없음' 대신 할 일을 적는다", async () => {
    const t = await withoutClaude(), hq = t.store.listProjects().find(p => p.isHq)!;
    if (!hq.runnerEnabled) t.store.patchProject(hq.id, { runnerEnabled: true });
    const sent = await t.orch.sendUserMessage(hq.id, { text: "안녕하세요" });
    await t.waitFor("보류", () => t.store.getMessage(sent.id)?.delivery === "held");
    expect(t.store.getMessage(sent.id)).toMatchObject({ deliveryNote: ERROR_CODES.held_claude_missing.ko, deliveryCode: "held_claude_missing" });
    // 적은 대로 설치하면 앱에서 아무것도 누르지 않아도 전달된다.
    mkdirSync(join(t.home, "bin"), { recursive: true });
    writeFileSync(join(t.home, "bin", "claude"), "", { mode: 0o755 });
    await t.waitFor("설치한 뒤 전달", () => t.store.getMessage(sent.id)?.delivery === "delivered", 20_000);
  }, 40_000);
});

test("작업 폴더가 없으면 그 폴더를 말한다", async () => {
  const t = await coreSetup({ timings: { tickMs: 100, healthMs: 40, retryMs: 30 }, fake: { checksStart: true } });
  cleanups.push(() => t.close());
  const cwd = join(t.home, "옮긴 폴더");
  mkdirSync(cwd);
  const project = await t.orch.createProject({ name: "폴더 시험", cwd });
  rmSync(cwd, { recursive: true });
  expect(await rejection(t.orch.createMember(project.id, { name: "문서 정리" }))).toMatchObject({ code: "session_start_failed", reason: "launch_cwd_missing", message: `작업 폴더가 없습니다: ${cwd}` });
}, 30_000);
