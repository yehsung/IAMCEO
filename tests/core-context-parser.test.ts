import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createIsolatedRuntime, type IsolatedRuntime } from "./fixtures/isolated-runtime.ts";
import { readCodexContext, readCodexContextFile, parseCodexTokenCount } from "../server/runner/codex-context.ts";
import { codexBindingMarker, COMPACT_BOUNDARY_RULES, coreContextMeasurement, discoverCodexSession, observeCompactBoundary, type CompactBoundaryBaseline } from "../server/runner/core-context.ts";
import { readDeliveryEvidence, readJsonlRange } from "../server/runner/delivery-evidence.ts";

let runtime: IsolatedRuntime;
beforeEach(() => { runtime = createIsolatedRuntime(); });
afterEach(async () => { await runtime.stop(); });
const nonce = "abcdefghijklmnopqrstuv";
function line(value: unknown) { return JSON.stringify(value) + "\n"; }
function meta(id = "session", extra: Record<string, unknown> = {}) { return { type: "session_meta", payload: { id, cwd: runtime.paths.work, source: "cli", ...extra } }; }
function user(text = codexBindingMarker(nonce)) { return { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } }; }
function token(usage: unknown = { total_tokens: 49_096 }, window: unknown = 258_400) {
  return { type: "event_msg", timestamp: "2026-11-07T01:02:03Z", payload: { type: "token_count", info: { model_context_window: window, last_token_usage: usage, total_token_usage: { total_tokens: 9_999_999 } } } };
}
function rollout(id = "session", rows: unknown[] = [], date = "2026/11/07") {
  const path = join(runtime.paths.codexHome, "sessions", date, `${/^\d{4}-/.test(id) ? "rollout-" : "rollout-time-"}${id}.jsonl`);
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, rows.map(line).join("")); return path;
}
function binding(cursor?: ReturnType<typeof discoverCodexSession>["cursor"]) { return discoverCodexSession({ home: runtime.paths.codexHome, cwd: runtime.paths.work, generation: 4, nonce, cursor }); }

describe("Codex context reuse", () => {
  test("current usage, exact nonstandard windows, null and zero remain distinct", () => {
    const path = rollout("session", [meta(), { type: "turn_context", payload: { model: "gpt-fixture" } }, token()]);
    expect(readCodexContext(runtime.paths.codexHome, "session")).toMatchObject({ tokens: 49_096, model: "gpt-fixture", exact: { window: 258_400, source: "codex" } });
    appendFileSync(path, line(token({ input_tokens: 10, cached_input_tokens: 500, output_tokens: 2 }, 475_001)));
    expect(readCodexContext(runtime.paths.codexHome, "session")).toMatchObject({ tokens: 12, exact: { window: 475_001 } });
    appendFileSync(path, line(token(null, 1_000_000)));
    expect(readCodexContext(runtime.paths.codexHome, "session")?.tokens).toBeNull();
    appendFileSync(path, line(token({ total_tokens: 0 })));
    expect(readCodexContext(runtime.paths.codexHome, "session")?.tokens).toBe(0);
    for (const usage of [{ total_tokens: -1 }, { total_tokens: null, input_tokens: 10, output_tokens: 2 }, { total_tokens: "100" }, { input_tokens: 1 }]) expect(parseCodexTokenCount(token(usage), "session")?.tokens).toBeNull();
    expect(parseCodexTokenCount(token({}, 0), "session")?.exact).toBeNull();
  });
  test("partial UTF-8/JSON is retained; model change and compact invalidate old usage", () => {
    const path = rollout("session", [meta(), token()]);
    const first = readCodexContextFile(runtime.paths.codexHome, path, "session");
    const bytes = Buffer.from(line({ type: "turn_context", payload: { model: "모델🙂" } }));
    const split = bytes.indexOf(Buffer.from("🙂")) + 1;
    appendFileSync(path, bytes.subarray(0, split));
    const second = readCodexContextFile(runtime.paths.codexHome, path, "session", first.cursor);
    expect(second.reading?.tokens).toBe(49_096); expect(second.complete).toBe(false);
    appendFileSync(path, bytes.subarray(split));
    const third = readCodexContextFile(runtime.paths.codexHome, path, "session", JSON.parse(JSON.stringify(second.cursor)));
    expect(third.reading).toBeNull(); expect(third.cursor?.model).toBe("모델🙂");
    appendFileSync(path, line(token()) + line({ type: "compacted", payload: {} }));
    expect(readCodexContextFile(runtime.paths.codexHome, path, "session", third.cursor).reading).toBeNull();
  });
  test("W0 fixture with large metadata, whitespace and partial trailing line remains supported", () => {
    const path = rollout("session", [meta("session", { base_instructions: "fixture".repeat(10000) })]);
    appendFileSync(path, " ".repeat(150_000) + "\n" + line(token({ total_tokens: 190_000 }, 475_000)) + '{"partial":');
    expect(readCodexContext(runtime.paths.codexHome, "session")).toMatchObject({ tokens: 190_000, exact: { window: 475_000 } });
    appendFileSync(path, "\n" + line(token(null, 272_000)));
    expect(readCodexContext(runtime.paths.codexHome, "session")).toMatchObject({ tokens: null, exact: { window: 272_000 } });
  });
  test("new same-model turn/user input and missing token info never reuse previous request usage", () => {
    const path = rollout("session", [meta(), token()]);
    const first = readCodexContextFile(runtime.paths.codexHome, path, "session");
    appendFileSync(path, line(user("new work")));
    const second = readCodexContextFile(runtime.paths.codexHome, path, "session", first.cursor);
    expect(second.reading).toBeNull();
    appendFileSync(path, line(token()) + line({ type: "event_msg", payload: { type: "token_count", info: null } }));
    expect(readCodexContextFile(runtime.paths.codexHome, path, "session", second.cursor).reading).toMatchObject({ tokens: null, exact: null });
  });
  test("tail approximation does not hide early delivery evidence", () => {
    const marker = "#iamceo_abcdefghijklmnopqrstuv";
    const path = rollout("session", [meta(), user(marker), token()]);
    appendFileSync(path, line({ type: "event_msg", payload: { type: "unknown", text: "x".repeat(60_000) } }).repeat(23));
    expect(readCodexContext(runtime.paths.codexHome, "session")).toBeNull();
    expect(readDeliveryEvidence({ cli: "codex", home: runtime.paths.codexHome, path, cwd: runtime.paths.work, sessionId: "session", sessionGeneration: 4, markers: [{ deliveryId: "d", marker }] }).receivedDeliveryIds).toEqual(["d"]);
  });
  test("filename, duplicate native ID, subagent and symlink cannot select a session", () => {
    rollout("wrong", [meta("session"), token()]);
    expect(readCodexContext(runtime.paths.codexHome, "wrong")).toBeNull();
    rollout("session", [meta(), token()]);
    rollout("session", [meta(), token()], "2026/11/08");
    expect(readCodexContext(runtime.paths.codexHome, "session")).toBeNull();
    rollout("child", [meta("child", { source: { subagent: "parent" } }), token()]);
    expect(readCodexContext(runtime.paths.codexHome, "child")).toBeNull();
    const outside = join(runtime.paths.work, "outside.jsonl"); writeFileSync(outside, line(meta("escape")) + line(token()));
    symlinkSync(outside, join(dirname(rollout("placeholder")), "rollout-time-escape.jsonl"));
    expect(readCodexContext(runtime.paths.codexHome, "escape")).toBeNull();
    expect(readCodexContext(runtime.paths.codexHome, "../escape")).toBeNull();
  });
  test("rotation/rewrite revalidates metadata and clears prior tokens", () => {
    const path = rollout("session", [meta(), token()]);
    expect(readCodexContext(runtime.paths.codexHome, "session")?.tokens).toBe(49_096);
    renameSync(path, path + ".old"); writeFileSync(path, line(meta("other")) + line(token({ total_tokens: 1 })));
    expect(readCodexContext(runtime.paths.codexHome, "session")).toBeNull();
    writeFileSync(path, line(meta()) + line(token({ total_tokens: 2 })));
    expect(readCodexContext(runtime.paths.codexHome, "session")?.tokens).toBe(2);
  });
});

describe("one nonce binding port", () => {
  test("same cwd concurrency and date boundary bind only the full user nonce", () => {
    rollout("wrong", [meta("wrong"), user("similar " + codexBindingMarker(nonce) + " suffix")], "2026/11/06");
    rollout("right", [meta("right"), user("real work\n" + codexBindingMarker(nonce))], "2026/11/07");
    rollout("child", [meta("child", { source: { subagent: "right" } }), user()]);
    expect(binding()).toMatchObject({ outcome: "bound", sessionId: "right" });
  });
  test("assistant/system/tool nonce and partial nonce are not bindings", () => {
    const response = user();
    rollout("session", [meta(), { ...response, payload: { ...response.payload, role: "assistant" } },
      { type: "response_item", payload: { type: "function_call_output", output: codexBindingMarker(nonce) } }, user(codexBindingMarker(nonce).slice(0, -1))]);
    expect(binding().sessionId).toBeNull();
    expect(() => codexBindingMarker("bad\nnonce")).toThrow();
  });
  test("8-file budget must finish all candidates before uniqueness; ninth conflict is found", () => {
    for (let i = 0; i < 9; i++) rollout(`s${i}`, [meta(`s${i}`), user(i === 0 || i === 8 ? codexBindingMarker(nonce) : "unrelated")]);
    const first = binding(); expect(first.outcome).toBe("pending"); expect(first.cursor.next).toBe(8);
    const second = binding(JSON.parse(JSON.stringify(first.cursor)));
    expect(second.outcome).toBe("conflict"); expect(second.sessionId).toBeNull();
  });
  test("large file advances at most 1MiB per tick; partial records resume", () => {
    const path = rollout("session", [meta()]);
    appendFileSync(path, line({ type: "event_msg", payload: { type: "unknown", text: "x".repeat(60_000) } }).repeat(23));
    const text = line(user()); appendFileSync(path, text.slice(0, -1));
    const first = binding(); expect(first.outcome).toBe("pending"); expect(first.cursor.files[0]!.log!.readOffset).toBe(1024 * 1024);
    const second = binding(first.cursor); expect(second.sessionId).toBeNull();
    appendFileSync(path, "\n");
    expect(binding(JSON.parse(JSON.stringify(second.cursor)))).toMatchObject({ outcome: "bound", sessionId: "session" });
  });
  test("generation changes and replaced candidates never retain a cached binding", () => {
    const path = rollout("session", [meta(), user()]), first = binding();
    expect(first.outcome).toBe("bound");
    expect(discoverCodexSession({ home: runtime.paths.codexHome, cwd: runtime.paths.work, generation: 5, nonce, cursor: first.cursor }).outcome).toBe("unknown");
    renameSync(path, path + ".old"); writeFileSync(path, line(meta()) + line(user("unrelated")));
    const second = binding(first.cursor); expect(second.outcome).toBe("pending");
    expect(binding(second.cursor).sessionId).toBeNull();
  });
  test("empty/partial candidate prevents uniqueness and a later appended conflict is discovered", () => {
    const firstPath = rollout("a", [meta("a"), user()]);
    rollout("b", []);
    expect(binding().outcome).toBe("unknown");
    writeFileSync(firstPath, line(meta("a")) + line(user()));
    rollout("b", [meta("b"), user("unrelated")]);
    const bound = binding(); expect(bound.outcome).toBe("bound");
    appendFileSync(rollout("c", [meta("c")]), line(user()));
    expect(binding(bound.cursor).outcome).toBe("conflict");
  });
});

const identity = { sessionId: "session", generation: 4, terminalId: "t1", turn: 2, model: "model" };
describe("measurement identity and quality", () => {
  const hints = { learned: null, fallback: 1_000_000 };
  test("190k/1M is exact 19%; null/overflow is never fresh auto evidence", () => {
    const reading = { sessionId: "session", model: "model", tokens: 190_000, shownPct: null, exact: { window: 1_000_000, source: "codex" as const } };
    const opts = { complete: true, fresh: true, measuredAt: "2026-11-07T00:00:00Z" };
    expect(coreContextMeasurement(reading, identity, identity, hints, opts)).toMatchObject({ tokens: 190_000, window: 1_000_000, quality: "exact", fresh: true });
    expect(coreContextMeasurement({ ...reading, tokens: null }, identity, identity, hints, opts)?.fresh).toBe(false);
    expect(coreContextMeasurement({ ...reading, tokens: 2_000_000 }, identity, identity, hints, opts)).toMatchObject({ quality: "estimated", fresh: false });
    expect(coreContextMeasurement(reading, identity, identity, hints, { ...opts, complete: false })?.fresh).toBe(false);
    expect(coreContextMeasurement({ ...reading, model: null }, { ...identity, model: null }, { ...identity, model: null }, hints, opts)?.fresh).toBe(false);
    expect(coreContextMeasurement(reading, { ...identity, turn: null }, { ...identity, turn: null }, hints, opts)?.fresh).toBe(false);
  });
  test("late generation, model, terminal, session and completed-turn samples are rejected", () => {
    const reading = { sessionId: "session", model: "model", tokens: 0, shownPct: null, exact: { window: 1_000_000, source: "codex" as const } };
    for (const patch of [{ generation: 5 }, { sessionId: "other" }, { terminalId: "t2" }, { model: "new" }, { turn: 3 }]) expect(coreContextMeasurement(reading, identity, { ...identity, ...patch }, hints, { complete: true, fresh: true, measuredAt: "now" })).toBeNull();
    expect(coreContextMeasurement(reading, identity, identity, hints, { complete: true, fresh: true, measuredAt: "now" })).toMatchObject({ tokens: 0, fresh: true });
  });
  test("estimated measurements retain the shared fallback denominator", () => {
    expect(coreContextMeasurement({ tokens: 190_000, shownPct: null, model: "model" }, identity, identity, hints, { complete: true, fresh: true, measuredAt: "now" })).toMatchObject({ window: 1_000_000, source: "default", quality: "estimated", fresh: false });
  });
});

describe("compact boundary observation", () => {
  function setup(cli: "claude" | "codex") {
    const home = cli === "claude" ? runtime.paths.claudeHome : runtime.paths.codexHome;
    const path = cli === "codex" ? rollout("session", [meta(), { type: "compacted", payload: {} }]) : join(home, "projects", "cwd", "session.jsonl");
    if (cli === "claude") { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, line({ type: "system", subtype: "compact_boundary", sessionId: "session", cwd: runtime.paths.work })); }
    const log = readJsonlRange(home, path).cursor!;
    const baseline: CompactBoundaryBaseline = { ...identity, path, fileIdentity: log.fileIdentity, offset: log.offset };
    return { cli, home, cwd: runtime.paths.work, baseline, current: { ...identity, turn: 3 }, settled: false, providerError: false };
  }
  test("old boundary, token decrease and OSC settling alone cannot succeed", () => {
    const opts = setup("codex");
    appendFileSync(opts.baseline.path, line(token({ total_tokens: 1 })));
    expect(observeCompactBoundary({ ...opts, settled: true }).outcome).toBe("pending");
  });
  test("Claude and Codex require new complete boundary plus same-owner settled return", () => {
    for (const cli of ["claude", "codex"] as const) {
      const opts = setup(cli);
      const boundary = cli === "codex" ? { type: "compacted", payload: {} } : { type: "system", subtype: "compact_boundary", sessionId: "session", cwd: runtime.paths.work };
      appendFileSync(opts.baseline.path, line(boundary).slice(0, -1));
      const partial = observeCompactBoundary(opts); expect(partial.outcome).toBe("unknown");
      appendFileSync(opts.baseline.path, "\n");
      const pending = observeCompactBoundary({ ...opts, cursor: partial.cursor }); expect(pending.outcome).toBe("pending");
      expect(observeCompactBoundary({ ...opts, cursor: pending.cursor, settled: true }).outcome).toBe("succeeded");
      expect(observeCompactBoundary({ ...opts, cursor: pending.cursor, settled: true, providerError: true }).outcome).toBe("unknown");
      expect(observeCompactBoundary({ ...opts, current: { ...opts.current, generation: 5 }, settled: true }).outcome).toBe("unknown");
      expect(observeCompactBoundary({ ...opts, cwd: "/other", cursor: pending.cursor, settled: true }).outcome).toBe("unknown");
    }
  });
  // 2026-11-15 라이브: Bash 로 하위 폴더에 들어가 있던 팀장의 경계 줄은 cwd 가 그 하위 폴더다. 줄의 cwd 는 세션의 증거가 아니다.
  test("Claude boundary written from a subfolder or any other folder (Bash cd) is this session's boundary", () => {
    for (const cwd of [join(runtime.paths.work, "drafts", "chapter-2"), "/somewhere/else"]) {
      const opts = setup("claude");
      appendFileSync(opts.baseline.path, line({ type: "system", subtype: "compact_boundary", sessionId: "session", cwd, isSidechain: false }));
      const pending = observeCompactBoundary(opts);
      expect(pending).toMatchObject({ outcome: "pending", code: "awaiting_settled" });
      expect(observeCompactBoundary({ ...opts, cursor: pending.cursor, settled: true })).toMatchObject({ outcome: "succeeded", code: "boundary_and_settled" });
    }
  });
  test("a cursor saved under the old cwd rule is dropped and the baseline is read again in one check, without session_changed", () => {
    const opts = setup("claude");
    const sub = join(runtime.paths.work, "drafts");
    // Claude Code 2.1.323 이 남긴 바이트 순서: 경계, 압축 요약, 그 뒤에 더 앞선 시각의 /compact 명령 줄, 명령 출력. 글은 지어낸 것이다.
    appendFileSync(opts.baseline.path, line({ type: "system", subtype: "compact_boundary", sessionId: "session", cwd: sub, isSidechain: false, parentUuid: null, timestamp: "2026-11-15T14:44:17.484Z", compactMetadata: { trigger: "manual" } }) +
      line({ type: "user", isCompactSummary: true, sessionId: "session", cwd: sub, timestamp: "2026-11-15T14:44:16.904Z", message: { role: "user", content: "가짜 요약" } }) +
      line({ type: "user", isMeta: true, sessionId: "session", cwd: sub, timestamp: "2026-11-15T14:42:11.730Z", message: { role: "user", content: "<local-command-caveat>가짜</local-command-caveat>" } }) +
      line({ type: "user", sessionId: "session", cwd: sub, timestamp: "2026-11-15T14:42:11.730Z", message: { role: "user", content: "<command-name>/compact</command-name>" } }) +
      line({ type: "user", sessionId: "session", cwd: sub, timestamp: "2026-11-15T14:44:17.600Z", message: { role: "user", content: "<local-command-stdout>가짜 출력</local-command-stdout>" } }));
    // 옛 규칙의 커서: 파일 끝까지 읽었고 경계는 못 봤다(규칙 판 없음).
    const read = readJsonlRange(join(opts.home, "projects"), opts.baseline.path, null, { startOffset: opts.baseline.offset, fileIdentity: opts.baseline.fileIdentity });
    expect(read.complete).toBe(true);
    const old = { baseline: opts.baseline, queryKey: JSON.stringify([opts.cli, opts.home, opts.cwd, opts.baseline]), log: read.cursor, boundary: false, invalid: false };
    const result = observeCompactBoundary({ ...opts, settled: true, cursor: old });
    expect(result).toMatchObject({ outcome: "succeeded", code: "boundary_and_settled", cursor: { boundary: true, rules: COMPACT_BOUNDARY_RULES } });
    expect(result.cursor!.log!.offset).toBe(read.cursor!.offset);
    // 옛 커서는 queryKey 가 달라도 버려진다(session_changed 로 빠지지 않는다). 지금 규칙의 커서는 예전처럼 queryKey 로 묶인다.
    expect(observeCompactBoundary({ ...opts, settled: true, cursor: { ...old, queryKey: "old-shape" } }).outcome).toBe("succeeded");
    expect(observeCompactBoundary({ ...opts, settled: true, cursor: { ...result.cursor!, queryKey: "other" } })).toMatchObject({ outcome: "unknown", code: "session_changed" });
    // 지금 규칙의 커서는 이어 읽는다: 경계를 본 커서는 다시 읽지 않아도 성공이다.
    expect(observeCompactBoundary({ ...opts, settled: true, cursor: result.cursor })).toMatchObject({ outcome: "succeeded" });
  });
  // 0.4.0: 압축이 끝나자마자 쌓인 뒤 작업 알림·다른 세션의 글로 Claude 가 새 턴을 열면 CLI 는 쉬지 않는다. 라이브 기록의 줄 차례·시각 관계를 흉내 냈다(글은 지어낸 것).
  const T = (ms: number) => new Date(Date.parse("2026-12-20T05:20:30.514Z") + ms).toISOString();
  const row = (extra: Record<string, unknown>) => line({ sessionId: "session", isSidechain: false, ...extra });
  const user = (at: number, content: string, extra: Record<string, unknown> = {}) => row({ type: "user", timestamp: T(at), message: { role: "user", content }, ...extra });
  const reply = (at: number, extra: Record<string, unknown> = {}) => row({ type: "assistant", timestamp: T(at), message: { role: "assistant", content: [{ type: "text", text: "가짜 답" }] }, ...extra });
  const compacted = () => row({ type: "system", subtype: "compact_boundary", timestamp: T(0), compactMetadata: { trigger: "manual" } }) +
    user(-82, "가짜 요약", { isCompactSummary: true, isVisibleInTranscriptOnly: true }) + user(-64_942, "<local-command-caveat>가짜</local-command-caveat>", { isMeta: true }) +
    user(-64_942, "<command-name>/compact</command-name>") + user(99, "<local-command-stdout>가짜 출력</local-command-stdout>");
  test("0.4.0: 경계 뒤에 Claude 가 새 턴을 열었으면 CLI 가 쉬지 않아도 압축은 끝났다(뒤 작업 알림, 다른 세션의 글)", () => {
    for (const next of [user(500, "<task-notification>\n<task-id>bfake</task-id>\n</task-notification>", { origin: { kind: "task-notification" } }),
      user(30, "가짜 다른 세션의 글", { isMeta: true, origin: { kind: "peer" } }) + reply(1_900)]) {
      const opts = setup("claude");
      appendFileSync(opts.baseline.path, compacted());
      const waiting = observeCompactBoundary(opts);
      expect(waiting).toMatchObject({ outcome: "pending", code: "awaiting_settled" });
      // 새 턴이 도는 동안 기록 끝은 덜 쓴 줄일 때가 많다. 증거를 읽었으면 기다리지 않는다.
      appendFileSync(opts.baseline.path, next + '{"type":"assist');
      expect(observeCompactBoundary({ ...opts, cursor: waiting.cursor })).toMatchObject({ outcome: "succeeded", code: "boundary_and_new_turn" });
    }
  });
  test("0.4.0: 경계만 있고 아직 도는 압축, 경계 전의 줄·오류, 압축이 다시 적은 앞 대화의 줄, 시각 없는 줄은 새 턴의 증거가 아니다", () => {
    const plain = setup("claude");
    appendFileSync(plain.baseline.path, user(-70_000, "앞 글") + reply(-69_000, { isApiErrorMessage: true, error: "overloaded" }) + compacted());
    expect(observeCompactBoundary(plain)).toMatchObject({ outcome: "pending", code: "awaiting_settled" });
    const noBoundary = setup("claude");
    appendFileSync(noBoundary.baseline.path, reply(-1_000, { isApiErrorMessage: true, error: "overloaded" }) + reply(500));
    expect(observeCompactBoundary(noBoundary)).toMatchObject({ outcome: "pending", code: "awaiting_boundary" });
    for (const other of [reply(-130_000), user(-130_000, "앞 대화의 글"), reply(500, { timestamp: undefined }), reply(500, { isSidechain: true }), reply(500, { sessionId: "other" }), user(500, "가짜 요약", { repeatsCompactSummary: true })]) {
      const opts = setup("claude");
      appendFileSync(opts.baseline.path, compacted() + other);
      expect(observeCompactBoundary(opts)).toMatchObject({ outcome: "pending", code: "awaiting_settled" });
    }
    // 오류로 끝난 CLI 는 지금처럼 부르는 쪽이 실패로 닫는다.
    const failed = setup("claude");
    appendFileSync(failed.baseline.path, compacted() + reply(500));
    expect(observeCompactBoundary({ ...failed, providerError: true })).toMatchObject({ outcome: "unknown", code: "provider_error" });
  });
  test("0.4.0: 새 턴을 보지 않던 판의 커서(이미 다 읽음)는 버리고 기준선부터 다시 읽는다", () => {
    const opts = setup("claude");
    appendFileSync(opts.baseline.path, compacted() + reply(1_900));
    const read = observeCompactBoundary(opts).cursor!;
    const { turnAfter: _turn, boundaryAt: _at, ...old } = read;
    expect(observeCompactBoundary({ ...opts, cursor: { ...old, rules: 2 } })).toMatchObject({ outcome: "succeeded", code: "boundary_and_new_turn" });
  });
  test("wrong Claude session, sidechain, compatibility compact text and replaced file are not success", () => {
    const opts = setup("claude");
    appendFileSync(opts.baseline.path, line({ type: "system", subtype: "compact_boundary", sessionId: "other", cwd: runtime.paths.work }) + line({ type: "system", subtype: "compact_boundary", sessionId: "session", cwd: runtime.paths.work, isSidechain: true }));
    expect(observeCompactBoundary({ ...opts, settled: true }).outcome).toBe("pending");
    renameSync(opts.baseline.path, opts.baseline.path + ".old"); writeFileSync(opts.baseline.path, "\n");
    expect(observeCompactBoundary({ ...opts, settled: true }).outcome).toBe("unknown");
    const codex = setup("codex"); appendFileSync(codex.baseline.path, line({ type: "event_msg", payload: { type: "context_compacted" } }));
    expect(observeCompactBoundary({ ...codex, settled: true }).outcome).toBe("pending");
  });
});


describe("Codex 0.166 scoped binding", () => {
  const since = "2026-11-07T01:00:00Z";
  function scoped() { return discoverCodexSession({ home: runtime.paths.codexHome, cwd: runtime.paths.work, generation: 4, nonce, since }); }
  function recent(id: string, rows: unknown[]) { return rollout(`2026-11-07T01-00-01-${id}`, rows); }
  test("과거 형식 수십 개는 후보에서 제외하고 현재 nonce 하나에 연결한다", () => {
    for (let i = 0; i < 25; i++) rollout(`2025-01-01T00-00-00-old${i}`, [{ old_format: true }]);
    // Nonstandard filename can still be excluded by metadata timestamp.
    rollout("old-meta", [meta("old", { timestamp: "2025-01-01T00:00:00Z" }), user()]);
    recent("new", [meta("new", { session_id: "new", timestamp: since, context_window: 258400, cli_version: "0.166.0" }), { type: "world_state", payload: {} }, user()]);
    expect(scoped()).toMatchObject({ outcome: "bound", sessionId: "new" });
  });
  test("현재 두 nonce는 conflict, 현재 손상 metadata는 unknown", () => {
    recent("one", [meta("one"), user()]); recent("two", [meta("two"), user()]);
    expect(scoped().outcome).toBe("conflict");
    recent("two", [{ type: "session_meta", payload: { broken: true } }]);
    expect(scoped()).toMatchObject({ outcome: "unknown", code: "incomplete_candidates" });
  });
  test("0.166 metadata window는 요청 window가 없을 때 실측 근거이며 요청 window가 우선한다", () => {
    const path = rollout("session", [meta("session", { session_id: "session", context_window: 258400, cli_version: "0.166.0" }),
      { type: "world_state" }, { type: "token_usage_record" }, { type: "turn_context", payload: { model: "gpt-fixture" } },
      { type: "event_msg", payload: { type: "thread_settings_applied" } }, token({ total_tokens: 1234 }, undefined)]);
    // helper default supplies a window; explicitly omit it in the actual event.
    appendFileSync(path, line({ type: "event_msg", timestamp: since, payload: { type: "token_count", info: { last_token_usage: { total_tokens: 2222 } } } }));
    expect(readCodexContextFile(runtime.paths.codexHome, path, "session").reading).toMatchObject({ tokens: 2222, exact: { window: 258400, source: "codex" } });
    appendFileSync(path, line(token({ total_tokens: 3333 }, 475000)));
    expect(readCodexContextFile(runtime.paths.codexHome, path, "session").reading).toMatchObject({ tokens: 3333, exact: { window: 475000 } });
  });
});
