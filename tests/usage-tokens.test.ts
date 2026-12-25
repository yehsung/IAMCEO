// 0.4.0 토큰 세기(server/usage-tokens.ts): 대화 기록에서 응답마다 네 갈래로 세고, 같은 응답을 두 번 세지 않으며, 늘어난 바이트만 읽는다.
// 대화 기록은 임시 폴더에 직접 쓴다. 사용자의 실제 기록은 읽지 않는다.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Bus } from "../server/bus.ts";
import { MIGRATIONS, openDb, USAGE_TOKEN_TABLES } from "../server/db.ts";
import { stepDownTo33 } from "../server/db-v34.ts";
import { Store } from "../server/store.ts";
import { localDay, UsageCollector, UsageLedger, usageReport } from "../server/usage.ts";
import { addTokens, readTokenState, TOKEN_BACKFILL_DAYS } from "../server/usage-tokens.ts";

const cleanups: (() => unknown)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

const DAY = 86_400_000;
const noon = (month: number, day: number) => new Date(2026, month - 1, day, 12).getTime();
const NOW = noon(11, 13);
const ISO = (ms: number) => new Date(ms).toISOString();

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-tokens-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "iamceo.db"), claudeHome = join(home, "claude"), codexHome = join(home, "codex"), geminiHome = join(home, "gemini");
  let db = openDb(path);
  cleanups.push(() => db.close());
  const store = new Store(db, new Bus());
  const project = store.createProject({ name: "결제 앱", cwd: home });
  const lead = store.createMember({ projectId: project.id, handle: "pay", name: "결제 연동", kind: "worker" });
  const codex = store.createMember({ projectId: project.id, handle: "cx", name: "정산 검토", kind: "worker", cli: "codex" });
  const gemini = store.createMember({ projectId: project.id, handle: "gm", name: "시장 조사", kind: "worker", cli: "gemini" });
  const setSession = (memberId: string, sessionId: string) => db.query("UPDATE members SET session_id = ? WHERE id = ?").run(sessionId, memberId);
  let now = NOW;
  const collector = () => {
    const made = new UsageCollector({ db, home, claudeHome, codexHome, geminiHome, now: () => now });
    cleanups.push(() => made.stop());
    return made;
  };
  const count = (c: UsageCollector) => { c.tick(now); c.tokens.drain(); };
  const tokens = (days = 30) => usageReport(db, { days, now }).totals.tokens;
  const write = (file: string, lines: unknown[]) => {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, lines.map(line => (typeof line === "string" ? line : JSON.stringify(line)) + "\n").join(""));
    return file;
  };
  const claudeFile = (sessionId: string, name = "", folder = "-work") => join(claudeHome, "projects", folder, name ? join(sessionId, name) : `${sessionId}.jsonl`);
  return { home, path, store, project, lead, codex, gemini, claudeHome, codexHome, geminiHome, setSession, collector, count, tokens, write, claudeFile,
    db: () => db, reopen: () => { db.close(); db = openDb(path); }, setNow: (at: number) => { now = at; } };
}
/** Claude 의 assistant 줄 하나. usage 는 [새 입력, 캐시 쓰기, 캐시 읽기, 출력]. */
const said = (id: string, at: number, usage: [number, number, number, number], extra: Record<string, unknown> = {}) => ({ parentUuid: null, isSidechain: false, type: "assistant", uuid: `u-${id}-${at}`, timestamp: ISO(at), requestId: `r-${id}`,
  message: { id, role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "답" }], usage: { input_tokens: usage[0], cache_creation_input_tokens: usage[1], cache_read_input_tokens: usage[2], output_tokens: usage[3] } }, ...extra });

describe("Claude", () => {
  test("응답마다 네 갈래를 센다: 같은 id 의 여러 줄은 마지막 값 한 번, 서브에이전트 기록까지, 날짜는 줄의 시각", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const main = f.claudeFile("s1");
    f.write(main, [
      { type: "user", timestamp: ISO(NOW - 5000), message: { role: "user", content: "일" }, toolUseResult: { type: "assistant", usage: { input_tokens: 999_999, output_tokens: 999_999 } } },
      said("m0", NOW - DAY, [5, 0, 700, 60]),
      said("m1", NOW - 4000, [3, 100, 5000, 1]), said("m1", NOW - 3990, [3, 100, 5000, 1]), said("m1", NOW - 3000, [3, 100, 5000, 40]),
      { ...said("x", NOW - 2500, [0, 0, 0, 0]), message: { id: "x", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 } } },
      "깨진 줄 \"usage\":{",
    ]);
    // 백그라운드 에이전트, 워크플로의 에이전트. 앞머리에 부모의 응답(m1)이 복사돼 있다. journal 은 대화가 아니다.
    f.write(f.claudeFile("s1", "subagents/agent-a.jsonl"), [said("m1", NOW - 4000, [3, 100, 5000, 40]), said("a1", NOW - 2000, [1, 10, 100, 7], { isSidechain: true })]);
    f.write(f.claudeFile("s1", "subagents/workflows/wf_1/agent-b.jsonl"), [said("b1", NOW - 1000, [2, 20, 200, 8], { isSidechain: true })]);
    f.write(f.claudeFile("s1", "subagents/workflows/wf_1/journal.jsonl"), [said("j", NOW - 1000, [9, 9, 9, 9])]);
    // IAMCEO 가 띄우지 않은 세션은 세지 않는다.
    f.write(f.claudeFile("other"), [said("o1", NOW - 1000, [7, 7, 7, 7])]);

    const c = f.collector();
    f.count(c);
    const report = usageReport(f.db(), { days: 7, now: NOW });
    expect(report.totals).toEqual({ costUsd: null, inputTokens: 5 + 700 + 5103 + 111 + 222, outputTokens: 60 + 40 + 7 + 8, tokens: { input: 5 + 3 + 1 + 2, cacheWrite: 130, cacheRead: 700 + 5000 + 300, output: 115 } });
    expect(report.daily.map(d => [d.day, d.outputTokens])).toEqual([[localDay(NOW - DAY), 60], [localDay(NOW), 55]]);
    expect(report.daily[1]!.providers).toEqual([{ provider: "claude", costUsd: null, inputTokens: 5436, outputTokens: 55, tokens: { input: 6, cacheWrite: 130, cacheRead: 5300, output: 55 } }]);
    expect(report.members.map(m => [m.name, m.providers, m.tokens?.output])).toEqual([["결제 연동", ["claude"], 115]]);
    expect(report.projects[0]!.tokens).toEqual(report.totals.tokens!);
    expect([report.tokensFrom, report.tokensPending]).toEqual([undefined, undefined]);

    // 그대로면 한 바이트도 읽지 않는다. 늘어나면 늘어난 만큼만.
    const before = c.tokens.stats.bytes;
    f.count(c);
    expect(c.tokens.stats.bytes).toBe(before);
    const size = statSync(main).size;
    f.write(main, [said("m2", NOW - 500, [1, 1, 1, 1])]);
    f.count(c);
    expect(c.tokens.stats.bytes - before).toBe(statSync(main).size - size);
    expect(f.tokens()!.output).toBe(116);
  });

  test("서버를 다시 띄워도 이어 세고, 도중값으로 센 응답은 마지막 값으로 고친다(자정을 넘으면 날짜도)", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const main = f.claudeFile("s1"), midnight = new Date(2026, 10, 13).getTime();
    f.write(main, [said("m0", midnight - 5000, [1, 0, 0, 5]), said("m1", midnight - 1000, [2, 10, 100, 1])]);
    f.count(f.collector());
    expect(f.tokens()).toEqual({ input: 3, cacheWrite: 10, cacheRead: 100, output: 6 });
    // 반쯤 쓴 줄은 다 쓰일 때까지 세지 않는다.
    const last = JSON.stringify(said("m1", midnight + 1000, [2, 10, 100, 900]));
    appendFileSync(main, last.slice(0, 200));
    f.reopen();
    const c = f.collector();
    f.count(c);
    expect(f.tokens()!.output).toBe(6);
    appendFileSync(main, last.slice(200) + "\n");
    f.count(c);
    expect(f.tokens()).toEqual({ input: 3, cacheWrite: 10, cacheRead: 100, output: 905 });
    expect(usageReport(f.db(), { days: 7, now: NOW }).daily.map(d => [d.day, d.tokens!.output])).toEqual([[localDay(midnight - 1000), 5], [localDay(midnight), 900]]);
    // 다시 띄운 뒤에 처음부터 읽지 않았다.
    expect(c.tokens.stats.bytes).toBeLessThan(statSync(main).size);
  });

  test("기록이 다른 폴더로 옮겨지거나 새로 써져도 두 번 세지 않고, 그 뒤에 붙은 응답은 센다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const main = f.claudeFile("s1"), sub = f.claudeFile("s1", "subagents/agent-a.jsonl");
    f.write(main, Array.from({ length: 30 }, (_, i) => said(`m${i}`, NOW - 60_000 + i, [1, 2, 3, 4])));
    f.write(sub, [said("a1", NOW - 50_000, [1, 2, 3, 4])]);
    const c = f.collector();
    f.count(c);
    expect(f.tokens()!.output).toBe(124);
    // 옮김: 작업 폴더가 바뀌면 CLI 가 기록을 새 폴더에 둔다.
    mkdirSync(join(f.claudeHome, "projects", "-moved"), { recursive: true });
    renameSync(main, f.claudeFile("s1", "", "-moved"));
    renameSync(join(f.claudeHome, "projects", "-work", "s1"), join(f.claudeHome, "projects", "-moved", "s1"));
    f.write(f.claudeFile("s1", "", "-moved"), [said("m30", NOW - 1000, [1, 2, 3, 4])]);
    f.write(f.claudeFile("s1", "subagents/agent-a.jsonl", "-moved"), [said("a2", NOW - 900, [1, 2, 3, 4])]);
    f.count(c);
    expect(f.tokens()!.output).toBe(132);
    // 새로 씀: 앞부분이 달라졌다(처음부터 다시 읽는다).
    const moved = f.claudeFile("s1", "", "-moved"), text = readFileSync(moved, "utf8");
    truncateSync(moved, 0);
    appendFileSync(moved, JSON.stringify({ type: "summary", text: "머리말" }) + "\n" + text);
    f.write(moved, [said("m31", NOW - 500, [1, 2, 3, 4])]);
    f.count(c);
    expect(f.tokens()).toEqual({ input: 34, cacheWrite: 68, cacheRead: 102, output: 136 });
  });

  test("기록이 아직 없는 세션이 있어 폴더를 다시 찾아도, 자리가 그대로인 세션의 파일은 다시 훑지 않는다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const waiting = f.store.createMember({ projectId: f.project.id, handle: "web", name: "화면 정리", kind: "worker" });
    f.setSession(waiting.id, "s2");
    f.write(f.claudeFile("s1"), [said("m1", NOW - 5 * 3_600_000, [1, 0, 0, 1])]);
    utimesSync(f.claudeFile("s1"), (NOW - 5 * 3_600_000) / 1000, (NOW - 5 * 3_600_000) / 1000);
    const sub = f.write(f.claudeFile("s1", "subagents/agent-a.jsonl"), [said("a1", NOW - 5 * 3_600_000, [1, 0, 0, 1])]);
    utimesSync(sub, (NOW - 5 * 3_600_000) / 1000, (NOW - 5 * 3_600_000) / 1000);
    const c = f.collector(), visited: string[] = [], inner = c.tokens as unknown as { visit(session: { sessionId: string }, ...rest: unknown[]): void }, visit = inner.visit.bind(c.tokens);
    inner.visit = (session, ...rest) => { visited.push(session.sessionId); visit(session, ...rest); };
    f.count(c);
    expect(visited).toContain("s1");
    // 첫 훑기 뒤의 정해진 다시 보기(세션마다 흩은 때, 30분 안)를 지나 보낸다.
    f.setNow(NOW + 31 * 60_000); c.tick(NOW + 31 * 60_000);
    visited.length = 0;
    f.setNow(NOW + 37 * 60_000); c.tick(NOW + 37 * 60_000);
    expect(visited).not.toContain("s1");
    // 뒤늦게 생긴 기록은 찾는다.
    f.write(f.claudeFile("s2", "", "-later"), [said("w1", NOW + 40 * 60_000, [1, 0, 0, 5])]);
    f.setNow(NOW + 43 * 60_000); c.tick(NOW + 43 * 60_000); c.tokens.drain();
    expect(f.tokens()!.output).toBe(7);
  });

  test("한 번에 읽는 양보다 긴 줄과 여러 덩이에 걸친 기록도 빠짐없이 센다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const big = { type: "user", timestamp: ISO(NOW - 1000), message: { role: "user", content: "x".repeat(5 * 1024 * 1024) } };
    const filler = { type: "user", timestamp: ISO(NOW - 1000), message: { role: "user", content: "y".repeat(300 * 1024) } };
    const lines: unknown[] = [said("m0", NOW - 900, [1, 0, 0, 1]), big, said("m1", NOW - 800, [1, 0, 0, 1])];
    for (let i = 2; i < 30; i++) lines.push(filler, said(`m${i}`, NOW - 700 + i, [1, 0, 0, 1]));
    f.write(f.claudeFile("s1"), lines);
    f.count(f.collector());
    expect(f.tokens()).toEqual({ input: 30, cacheWrite: 0, cacheRead: 0, output: 30 });
  });

  test("직접 띄운 세션은 IAMCEO 에 들어온 뒤의 응답만, 닫은 팀장의 세션은 이름과 함께 센다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "mine");
    f.db().query("UPDATE members SET origin = 'manual', created_at = ? WHERE id = ?").run(ISO(NOW - 10_000), f.lead.id);
    f.write(f.claudeFile("mine"), [said("m0", NOW - 20_000, [1, 0, 0, 500]), said("m1", NOW - 5000, [1, 0, 0, 3])]);
    const web = f.store.createMember({ projectId: f.project.id, handle: "web", name: "화면 정리", kind: "worker" });
    const ledger = new UsageLedger(f.db()), ref = { id: web.id, projectId: f.project.id, name: web.name, kind: web.kind };
    ledger.registerFreshSession("claude", "closed", ref, NOW - 9000);
    ledger.ingest({ provider: "claude", sessionId: "closed", at: NOW - 8000, costUsd: 2, inputTokens: null, outputTokens: null, limits: [] }, ref, NOW);
    f.store.removeMember(web.id);
    f.write(f.claudeFile("closed"), [said("c1", NOW - 8000, [1, 0, 0, 7])]);
    f.count(f.collector());
    expect(usageReport(f.db(), { days: 7, now: NOW }).members.map(m => [m.name, m.removed, m.costUsd, m.tokens])).toEqual([
      ["화면 정리", true, 2, { input: 1, cacheWrite: 0, cacheRead: 0, output: 7 }], ["결제 연동", false, null, { input: 1, cacheWrite: 0, cacheRead: 0, output: 3 }]]);
  });

  test("첫 비용이 잡히기 전에 닫은 팀장도 이름을 잃지 않는다", () => {
    const f = fixture(), c = f.collector();
    new UsageLedger(f.db()).registerFreshSession("claude", "short", { id: f.lead.id, projectId: f.project.id, name: f.lead.name, kind: f.lead.kind }, NOW - 9000);
    f.setSession(f.lead.id, "short");
    f.write(f.claudeFile("short"), [said("s1", NOW - 8000, [1, 0, 0, 3])]);
    f.count(c);
    f.write(f.claudeFile("short"), [said("s2", NOW - 7000, [1, 0, 0, 3])]);
    f.store.removeMember(f.lead.id);
    f.count(c);
    expect(usageReport(f.db(), { days: 7, now: NOW }).members.map(m => [m.name, m.removed, m.tokens?.output])).toEqual([["결제 연동", true, 6]]);
  });

  test("AI 를 둘 쓴 팀장은 AI 별 몫(shares)을 함께 준다. 하나만 썼으면 싣지 않는다", () => {
    const f = fixture(), day = "2026-12-24";
    const add = (provider: "claude" | "codex" | "gemini", id: string, name: string, output: number) =>
      addTokens(f.db(), day, provider, { id, projectId: f.project.id, name, kind: "worker" }, { input: 1, cacheWrite: 0, cacheRead: 9, output }, Date.parse(`${day}T03:00:00Z`));
    add("codex", f.lead.id, "결제 연동", 5); add("claude", f.lead.id, "결제 연동", 7); add("gemini", f.gemini.id, "시장 조사", 1);
    const [both, one] = usageReport(f.db(), { days: 30, now: Date.parse(`${day}T04:00:00Z`) }).members;
    expect(both!.shares?.map(share => [share.provider, share.tokens?.output, share.costUsd])).toEqual([["claude", 7, null], ["codex", 5, null]]);
    expect(both!.tokens).toEqual({ input: 2, cacheWrite: 0, cacheRead: 18, output: 12 });
    expect(one!.name).toBe("시장 조사");
    expect("shares" in one!).toBe(false);
  });
});

describe("Codex 와 Gemini", () => {
  const usage = (input: number, cached: number, written: number, output: number) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: output, reasoning_output_tokens: 1, total_tokens: input + output });
  const event = (at: number, total: ReturnType<typeof usage>, last?: ReturnType<typeof usage>) => ({ timestamp: ISO(at), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: total, ...(last ? { last_token_usage: last } : {}) } } });

  test("Codex: 누적의 늘어난 몫을 날짜대로, 캐시는 입력에서 갈라 센다. 서브에이전트를 더하고 부모에게서 복사된 사건은 뺀다", () => {
    const f = fixture();
    const id = "0199aaaa-bbbb-cccc-dddd-eeeeffff0001", child = "0199aaaa-bbbb-cccc-dddd-eeeeffff0002";
    f.setSession(f.codex.id, id);
    const dir = join(f.codexHome, "sessions", "2026", "11", "12"), file = join(dir, `rollout-2026-11-12T10-00-00-${id}.jsonl`);
    f.write(file, [{ timestamp: ISO(NOW - DAY - 9000), type: "session_meta", payload: { id, cwd: f.home, source: "cli" } },
      event(NOW - DAY, usage(1000, 600, 100, 50), usage(1000, 600, 100, 50)), event(NOW - DAY + 10, usage(1000, 600, 100, 50), usage(1000, 600, 100, 50)),
      event(NOW - 5000, usage(3000, 2400, 200, 80), usage(2000, 1800, 100, 30))]);
    f.write(join(dir, `rollout-2026-11-13T10-00-00-${child}.jsonl`), [
      { timestamp: ISO(NOW - 4000), type: "session_meta", payload: { id: child, cwd: f.home, forked_from_id: id, source: { subagent: { thread_spawn: { parent_thread_id: id } } } } },
      { timestamp: ISO(NOW - 4000), type: "session_meta", payload: { id, cwd: f.home, source: "cli" } },
      event(NOW - 3999, usage(1000, 600, 100, 50)), event(NOW - 3998, usage(3000, 2400, 200, 80)),
      event(NOW + 3000, usage(3500, 2700, 200, 90), usage(500, 300, 0, 10))]);
    f.write(join(dir, `rollout-2026-11-13T11-00-00-0199aaaa-bbbb-cccc-dddd-eeeeffff0009.jsonl`), [
      { timestamp: ISO(NOW - 4000), type: "session_meta", payload: { id: "0199aaaa-bbbb-cccc-dddd-eeeeffff0009", cwd: f.home, source: "cli" } }, event(NOW, usage(9, 0, 0, 9))]);
    f.setNow(NOW + 10_000);
    const c = f.collector();
    f.count(c);
    const report = usageReport(f.db(), { days: 7, now: NOW + 10_000 });
    expect(report.daily.map(d => d.tokens)).toEqual([{ input: 300, cacheWrite: 100, cacheRead: 600, output: 50 }, { input: 100 + 200, cacheWrite: 100, cacheRead: 1800 + 300, output: 30 + 10 }]);
    expect(report.totals).toMatchObject({ costUsd: null, inputTokens: 3500, outputTokens: 90 });
    f.write(file, [event(NOW + 5000, usage(3100, 2450, 200, 85), usage(100, 50, 0, 5))]);
    f.count(c);
    expect(f.tokens()).toEqual({ input: 650, cacheWrite: 200, cacheRead: 2750, output: 95 });
  });

  test("Gemini: 모델을 부른 줄마다 세고, 상태줄의 문맥 크기는 쓰지 않는다", () => {
    const f = fixture();
    const conversation = "6f0a6f0a-1111-2222-3333-444455556666";
    f.setSession(f.gemini.id, conversation);
    new UsageLedger(f.db()).registerFreshSession("gemini", conversation, { id: f.gemini.id, projectId: f.project.id, name: f.gemini.name, kind: f.gemini.kind }, NOW);
    const file = join(f.geminiHome, "brain", conversation, ".system_generated", "logs", "transcript.jsonl");
    const step = (index: number, at: number, extra: Record<string, unknown>) => ({ step_index: index, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: ISO(at), ...extra });
    f.write(file, [step(0, NOW - DAY, { source: "USER_EXPLICIT", type: "USER_INPUT", content: "조사" }), step(1, NOW - DAY, { input_tokens: 500, cache_read_tokens: 0, output_tokens: 20 }),
      step(2, NOW - 1000, { type: "GENERIC" }), step(3, NOW - 900, { input_tokens: 100, cache_read_tokens: 9000, output_tokens: 30, status: "CANCELED" }), step(4, NOW - 800, { source: "SYSTEM", type: "CHECKPOINT", input_tokens: 10, cache_read_tokens: 0, output_tokens: 5 })]);
    const c = f.collector();
    f.count(c);
    f.count(c);
    expect(usageReport(f.db(), { days: 7, now: NOW }).daily.map(d => [d.providers![0]!.provider, d.tokens])).toEqual([
      ["gemini", { input: 500, cacheWrite: 0, cacheRead: 0, output: 20 }], ["gemini", { input: 110, cacheWrite: 0, cacheRead: 9000, output: 35 }]]);
  });
});

describe("지난 기록과 DB", () => {
  test("처음 켜면 최근 30일만 다시 세고, 그 앞의 날은 비용만 남긴다. 다 셀 때까지 세는 중이라고 알린다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const ledger = new UsageLedger(f.db()), ref = { id: f.lead.id, projectId: f.project.id, name: f.lead.name, kind: f.lead.kind };
    ledger.registerFreshSession("claude", "s1", ref, NOW - 40 * DAY);
    ledger.ingest({ provider: "claude", sessionId: "s1", at: NOW - 40 * DAY, costUsd: 3, inputTokens: 111, outputTokens: 11, limits: [] }, ref, NOW);
    ledger.ingest({ provider: "claude", sessionId: "s1", at: NOW - 2 * DAY, costUsd: 5, inputTokens: 222, outputTokens: 22, limits: [] }, ref, NOW);
    f.write(f.claudeFile("s1"), [said("old", NOW - 40 * DAY, [1, 0, 0, 100]), said("new", NOW - 2 * DAY, [1, 0, 50, 7])]);
    // 큰 기록이 밀려 있으면 조각으로 나눈다: 첫 모으기가 끝나도 아직 세는 중이다.
    for (let i = 0; i < 40; i++) f.write(f.claudeFile("s1", `subagents/agent-${i}.jsonl`), [{ type: "user", content: "z".repeat(2 * 1024 * 1024) }, said(`s${i}`, NOW - DAY, [0, 0, 1, 0])]);
    const c = f.collector();
    c.tick(NOW);
    expect(usageReport(f.db(), { days: 90, now: NOW }).tokensPending).toBe(true);
    expect(readTokenState(f.db())).toEqual({ from: localDay(NOW - (TOKEN_BACKFILL_DAYS - 1) * DAY), done: false });
    c.tokens.drain();
    const report = usageReport(f.db(), { days: 90, now: NOW });
    expect(report.tokensPending).toBeUndefined();
    expect(report.tokensFrom).toBe(localDay(NOW - 29 * DAY));
    expect(report.daily.map(d => [d.day, d.costUsd, d.inputTokens, d.tokens])).toEqual([
      [localDay(NOW - 40 * DAY), 3, null, undefined], [localDay(NOW - 2 * DAY), 2, 51, { input: 1, cacheWrite: 0, cacheRead: 50, output: 7 }], [localDay(NOW - DAY), null, 40, { input: 0, cacheWrite: 0, cacheRead: 40, output: 0 }]]);
    // 기간에 그 앞의 날이 없으면 알릴 것이 없다.
    expect(usageReport(f.db(), { days: 7, now: NOW }).tokensFrom).toBeUndefined();
  });

  test("한 조각이 도중에 실패하면 통째로 되돌리고, 다음에 빠짐없이 센다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    f.write(f.claudeFile("s1"), [said("m1", NOW - 1000, [1, 2, 3, 4])]);
    f.db().exec("CREATE TRIGGER broken BEFORE INSERT ON usage_token_files BEGIN SELECT RAISE(ABORT, 'disk'); END");
    const c = f.collector();
    expect(() => c.tick(NOW)).toThrow("disk");
    expect(f.db().query("SELECT (SELECT count(*) FROM usage_tokens) AS a, (SELECT count(*) FROM usage_token_ids) AS b").get()).toEqual({ a: 0, b: 0 });
    f.db().exec("DROP TRIGGER broken");
    f.count(c);
    expect(f.tokens()).toEqual({ input: 1, cacheWrite: 2, cacheRead: 3, output: 4 });
  });

  test("기한이 지난 숫자·id·읽은 자리를 지우고, 오래된 기록을 처음부터 다시 읽어도 다시 세지 않는다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    const main = f.write(f.claudeFile("s1"), [said("m1", NOW - 1000, [1, 2, 3, 4])]);
    utimesSync(main, NOW / 1000, NOW / 1000);
    f.count(f.collector());
    const rows = (table: string) => (f.db().query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(["usage_tokens", "usage_token_files", "usage_token_ids"].map(rows)).toEqual([1, 1, 1]);
    f.setNow(NOW + 50 * DAY);
    const later = f.collector();
    f.count(later);
    expect(["usage_tokens", "usage_token_files", "usage_token_ids"].map(rows)).toEqual([1, 0, 0]);
    f.write(main, [said("m2", NOW + 50 * DAY - 1000, [1, 1, 1, 1])]);
    utimesSync(main, (NOW + 50 * DAY) / 1000, (NOW + 50 * DAY) / 1000);
    f.count(later);
    expect(f.tokens(90)).toEqual({ input: 2, cacheWrite: 3, cacheRead: 4, output: 5 });
    f.setNow(NOW + 95 * DAY);
    f.collector().tick(NOW + 95 * DAY);
    expect(rows("usage_tokens")).toBe(1);
  });

  test("33 으로 내려 옛 판이 쓰다가 다시 올려도 이어 센다. 표가 없는 34 의 DB 에는 열 때 더한다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    f.write(f.claudeFile("s1"), [said("m1", NOW - 3000, [1, 2, 3, 4])]);
    f.count(f.collector());
    stepDownTo33(f.db());
    expect(f.db().query("PRAGMA user_version").get()).toEqual({ user_version: 33 });
    // 옛 판은 상태줄 누적값을 예전 표에 이어 적는다.
    const ledger = new UsageLedger(f.db()), ref = { id: f.lead.id, projectId: f.project.id, name: f.lead.name, kind: f.lead.kind };
    ledger.registerFreshSession("claude", "s1", ref, NOW - 2500);
    ledger.ingest({ provider: "claude", sessionId: "s1", at: NOW - 2000, costUsd: 1, inputTokens: 900, outputTokens: 90, limits: [] }, ref, NOW);
    expect(f.db().query("SELECT cost_usd, input_tokens, output_tokens FROM usage_daily").all()).toEqual([{ cost_usd: 1, input_tokens: 900, output_tokens: 90 }]);
    f.write(f.claudeFile("s1"), [said("m2", NOW - 1000, [1, 2, 3, 4])]);
    f.reopen();
    expect(f.db().query("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
    f.count(f.collector());
    expect(usageReport(f.db(), { days: 7, now: NOW }).totals).toEqual({ costUsd: 1, inputTokens: 12, outputTokens: 8, tokens: { input: 2, cacheWrite: 4, cacheRead: 6, output: 8 } });

    for (const name of ["usage_tokens", "usage_token_files", "usage_token_ids"]) f.db().exec(`DROP TABLE ${name}`);
    expect(usageReport(f.db(), { days: 7, now: NOW }).totals).toEqual({ costUsd: 1, inputTokens: null, outputTokens: null });
    f.reopen();
    f.count(f.collector());
    expect(f.tokens()!.output).toBe(8);
    for (const sql of USAGE_TOKEN_TABLES) expect(sql).toMatch(/^\s*CREATE (TABLE|INDEX) IF NOT EXISTS/);
  });

  test("프로젝트를 지우면 센 토큰도 지워진다", () => {
    const f = fixture();
    f.setSession(f.lead.id, "s1");
    f.write(f.claudeFile("s1"), [said("m1", NOW - 3000, [1, 2, 3, 4])]);
    f.count(f.collector());
    f.db().query("UPDATE projects SET archived = 1 WHERE id = ?").run(f.project.id);
    f.store.deleteArchivedProject(f.project.id);
    expect(f.db().query("SELECT count(*) AS n FROM usage_tokens").get()).toEqual({ n: 0 });
  });

  test("세는 도중에 프로젝트를 지워도 나머지 프로젝트는 끝까지 센다", () => {
    const f = fixture();
    const other = f.store.createProject({ name: "블로그", cwd: f.home });
    const gone = f.store.createMember({ projectId: other.id, handle: "blog", name: "글 정리", kind: "worker" });
    f.setSession(f.lead.id, "s1");
    f.setSession(gone.id, "s2");
    for (let i = 0; i < 40; i++) f.write(f.claudeFile("s2", `subagents/agent-${i}.jsonl`), [{ type: "user", content: "z".repeat(2 * 1024 * 1024) }, said(`s${i}`, NOW - 1000, [0, 0, 1, 0])]);
    f.write(f.claudeFile("s1"), [said("m1", NOW - 3000, [1, 2, 3, 4])]);
    utimesSync(f.claudeFile("s1"), (NOW - 3000) / 1000, (NOW - 3000) / 1000);
    const c = f.collector();
    c.tick(NOW);
    f.db().query("UPDATE projects SET archived = 1 WHERE id = ?").run(other.id);
    f.store.deleteArchivedProject(other.id);
    f.count(c);
    expect(usageReport(f.db(), { days: 7, now: NOW })).toMatchObject({ totals: { tokens: { input: 1, cacheWrite: 2, cacheRead: 3, output: 4 } } });
  });
});
