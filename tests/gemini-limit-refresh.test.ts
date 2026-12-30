// 0.5.1: 상태 화면이 한도를 읽을 때 Gemini 기록이 묵었으면 `agy -p /usage` 를 한 번 읽어 usage_limits 에 적는다(server/gemini-limit-refresh.ts).
// 진짜 agy 는 띄우지 않는다: GeminiQuotaReader 에 가짜 실행기를 끼운다.
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GeminiLimitRefresh } from "../server/gemini-limit-refresh.ts";
import { GeminiQuotaReader, type AgyUsageRun } from "../server/gemini-quota.ts";
import { readLimitWindows, UsageLedger } from "../server/usage.ts";
import { httpApi, setup, until } from "./secretary-fixture.ts";

const MIN = 60_000;
const usage = (left: number, resetAt: string): AgyUsageRun => ({ exitCode: 0, stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [
  { name: "Gemini Models", description: "Models within this group: Gemini 4 Neon.", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: left, reset_time: resetAt }] }] } } }) });

/** agy 가 깔린 것처럼 보이는 빈 실행 파일과, 부른 수를 세는 가짜 실행기. */
function world(opts: { cli?: "gemini" | "claude"; installed?: boolean } = {}) {
  const clock = { now: Date.now() }, calls: string[] = [], reply = { value: async (): Promise<AgyUsageRun> => usage(0.25, new Date(clock.now + 60 * MIN).toISOString()) };
  const box: { reader: GeminiQuotaReader | null } = { reader: null };
  // Orchestrator 는 만들 때 받은 읽기를 쓴다. 실행 파일 자리는 홈이 정해진 뒤에 채운다.
  const lazy = { read: (force?: boolean) => box.reader!.read(force), latest: () => box.reader!.latest(), stop: () => {} } as unknown as GeminiQuotaReader;
  const t = setup({ deps: { geminiQuota: lazy } });
  const bin = join(t.home, "bin", "agy");
  mkdirSync(join(t.home, "bin"), { recursive: true });
  if (opts.installed ?? true) writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  box.reader = new GeminiQuotaReader({ bin, cwd: join(t.home, "run", "gemini-usage"), now: () => clock.now, spawn: async path => { calls.push(path); return reply.value(); } });
  t.store.createMember({ projectId: t.project.id, name: "자료 정리", handle: "data", role: "", kind: "worker", origin: "runner", cwd: t.work, cli: opts.cli ?? "gemini" });
  const ledger = new UsageLedger(t.db), seen = (ago: number, usedPct = 10) => ledger.recordLimits("gemini", [{ window: "gemini-5h", windowMinutes: null, usedPct, resetsAt: new Date(clock.now + 60 * MIN).toISOString() }], clock.now - ago, clock.now);
  const pct = () => readLimitWindows(t.db, clock.now).find(w => w.provider === "gemini")?.usedPct ?? null;
  return { ...t, clock, calls, reply, seen, pct, refresh: new GeminiLimitRefresh(t.db, () => box.reader, () => clock.now) };
}

describe("묵은 Gemini 한도를 새로 읽기", () => {
  test("5분이 넘은 기록이면 한 번 읽어 적고, 새 기록이면 읽지 않는다. 기록이 없으면 읽는다", async () => {
    const t = world();
    t.seen(4 * MIN);
    expect(t.refresh.request()).toBeNull();
    t.clock.now += 2 * MIN;
    expect(await t.refresh.request()).toBe(1);
    expect(t.pct()).toBe(75);
    expect(t.calls).toHaveLength(1);
    // 10초마다 다시 부르는 화면이 떠 있어도 5분에 한 번이다.
    for (let i = 0; i < 29; i++) { t.clock.now += 10_000; expect(t.refresh.request()).toBeNull(); }
    t.clock.now += 11_000;
    expect(await t.refresh.request()).not.toBeNull();
    expect(t.calls).toHaveLength(2);
    const fresh = world();
    expect(await fresh.refresh.request()).toBe(1);
    expect(fresh.pct()).toBe(75);
  });

  test("Gemini 를 쓰는 직원이 없거나(보관한 프로젝트 포함) agy 가 없으면 아무 일도 하지 않는다", async () => {
    const other = world({ cli: "claude" });
    expect(other.refresh.request()).toBeNull();
    const archived = world();
    archived.store.db.query("UPDATE projects SET archived = 1").run();
    expect(archived.refresh.request()).toBeNull();
    const missing = world({ installed: false });
    expect(await missing.refresh.request()).toBe(0);
    expect(missing.pct()).toBeNull();
    expect([other.calls, archived.calls, missing.calls]).toEqual([[], [], []]);
    expect(new GeminiLimitRefresh(archived.db, () => null).request()).toBeNull();
  });

  test("Gemini 한도가 차서 비서가 다른 AI 를 빌린 동안에도 읽는다. 돌아왔으면 직원의 AI 만 본다", async () => {
    const t = world({ cli: "claude" }), record = (state: string) => t.db.query("INSERT INTO secretary_ai_switches (project_id, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET state_json = excluded.state_json")
      .run(t.project.id, JSON.stringify({ state, from: "gemini", to: "claude" }), new Date(t.clock.now).toISOString());
    record("idle");
    expect(t.refresh.request()).toBeNull();
    record("switched");
    expect(await t.refresh.request()).toBe(1);
    expect(t.pct()).toBe(75);
  });

  test("읽지 못하면 옛 값을 두고 5분 뒤에야 다시 해 본다", async () => {
    const t = world();
    t.seen(10 * MIN, 40);
    t.reply.value = async () => ({ exitCode: 1, stdout: "" });
    expect(await t.refresh.request()).toBe(0);
    expect(t.pct()).toBe(40);
    t.clock.now += MIN;
    expect(t.refresh.request()).toBeNull();
    t.clock.now += 4 * MIN;
    expect(await t.refresh.request()).toBe(0);
    expect(t.calls).toHaveLength(2);
  });

  test("GET /api/host 와 /api/usage 는 agy 를 기다리지 않고 옛 값을 주고, 다음 요청이 새 값을 준다", async () => {
    const t = world(), api = await httpApi(t);
    t.seen(10 * MIN, 40);
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; }), answer = t.reply.value;
    t.reply.value = async () => { await gate; return answer(); };
    const shown = async (path: string) => (await (await api("GET", path)).json() as { limitWindows: { provider: string; usedPct: number }[] }).limitWindows.find(w => w.provider === "gemini")!.usedPct;
    expect(await shown("/api/usage")).toBe(40);
    expect(await shown("/api/host")).toBe(40);
    expect(t.calls).toHaveLength(1);
    open();
    await until(() => t.pct() === 75, "새 값이 적힘");
    expect(await shown("/api/usage")).toBe(75);
    expect(t.calls).toHaveLength(1);
  });
});
