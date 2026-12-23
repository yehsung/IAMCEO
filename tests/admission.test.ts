import { afterEach, expect, test } from "bun:test";
import { Bus } from "../server/bus.ts";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { Store } from "../server/store.ts";
import type { Backend, Member } from "../shared/types.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult } from "../server/runner/types.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

class FakeRunner implements Runner {
  readonly kind: Backend = "core";
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  sendResult: (m: RunnerMember) => Promise<SendResult> = async () => ({ ok: true, started: false, turn: 0 });
  callback: (event: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember) { return { sessionId: m.sessionId ?? `session-${m.id}`, paneId: `pane-${m.id}` }; }
  async send(m: RunnerMember, text: string): Promise<SendResult> {
    this.sent.push({ memberId: m.id, text });
    this.busy.add(m.id);
    const result = await this.sendResult(m);
    if (!result.ok) this.busy.delete(m.id);
    return result;
  }
  isBusy(id: string) { return this.busy.has(id); }
  async compact(): Promise<SendResult> { return { ok: true }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt() {}
  async stop(m: RunnerMember) { this.busy.delete(m.id); }
  async screen() { return ""; }
  on(callback: (event: RunnerEvent) => void) { this.callback = callback; }
  async shutdown() {}
  end(member: Member, turn = 1, errorText?: string) {
    this.busy.delete(member.id);
    this.callback({ type: "turn_end", memberId: member.id, terminalId: member.paneId, sessionGeneration: 0, turn, isError: !!errorText, finalText: "", ...(errorText ? { errorText } : {}) });
  }
}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}
function fixture(maxConcurrentTurns = 2) {
  const isolated = createIsolatedRuntime();
  const config = loadConfig({ IAMCEO_HOME: isolated.paths.iamceoHome, IAMCEO_PORT: "0", IAMCEO_CORE_SOCKET: isolated.socketPath, IAMCEO_CORE_BIN: isolated.bins.coreBin, IAMCEO_CLAUDE_BIN: isolated.bins.claudeBin, IAMCEO_CODEX_BIN: isolated.bins.codexBin, IAMCEO_GEMINI_BIN: isolated.bins.geminiBin });
  const db = openDb(config.dbPath);
  const store = new Store(db, new Bus());
  store.patchSettings({ maxConcurrentTurns, boardTidyHours: 0 });
  const project = store.createProject({ name: "Workflow", cwd: isolated.paths.work });
  const runner = new FakeRunner();
  const orchestrators: Orchestrator[] = [];
  function orchestrator() {
    const orch = new Orchestrator({ config, store, runners: new Map([["core", runner]]), timings: { tickMs: 60_000, healthMs: 60_000, turnErrorRetryMs: 1000, storageRetryMs: 20 } });
    orchestrators.push(orch);
    return orch;
  }
  const orch = orchestrator();
  let memberSequence = 0;
  function member(kind: Member["kind"] = "worker", origin: Member["origin"] = "runner") {
    const i = ++memberSequence;
    return store.createMember({ projectId: project.id, handle: kind === "conductor" ? "lead" : `worker${i}`, name: `Member ${i}`, kind, origin, backend: "core", status: "idle", cwd: isolated.paths.work, paneId: `pane${i}`, sessionId: `session${i}` });
  }
  cleanups.push(async () => { for (const current of orchestrators) await current.shutdown(); db.close(); await isolated.stop(); });
  return { isolated, config, store, project, runner, orch, orchestrator, member, db };
}

test("core reserves two slots synchronously before awaited sends and returns one per terminal end", async () => {
  const f = fixture(); const members = Array.from({ length: 5 }, () => f.member());
  const resolvers: Array<(result: SendResult) => void> = [];
  f.runner.sendResult = () => new Promise(resolve => resolvers.push(resolve));
  for (const member of members) f.store.enqueue({ projectId: f.project.id, memberId: member.id, kind: "instruction", text: "Do one task" });
  const pumping = members.map(member => f.orch.pump(member.id));
  expect(f.runner.sent).toHaveLength(2);
  for (const resolve of resolvers.splice(0)) resolve({ ok: true, started: false, turn: 0 });
  await Promise.all(pumping);
  f.runner.sendResult = async () => ({ ok: true, started: false, turn: 0 });
  f.runner.end(members[0], 1, "failed");
  await until(() => f.runner.sent.length === 3);
  f.runner.end(members[0], 1, "duplicate");
  await Bun.sleep(10);
  expect(f.runner.sent).toHaveLength(3);
  expect(f.store.listPendingExecutions()).toHaveLength(2);
  f.runner.end(members[1], 1, "failed");
  await until(() => f.runner.sent.length === 4);
  expect(f.store.listPendingExecutions()).toHaveLength(2);
});

test("0.2.14: 총괄은 동시 실행 상한에 걸리지도 세지도 않는다(팀장이 상한을 다 써도 대표 글이 바로 들어간다)", async () => {
  const f = fixture(1); const lead = f.member("conductor"); const worker = f.member(); const other = f.member();
  await f.orch.assign(f.project.id, worker.handle, { text: "Long task" });
  expect(f.runner.sent.map(s => s.memberId)).toEqual([worker.id]);
  f.store.enqueue({ projectId: f.project.id, memberId: other.id, kind: "instruction", text: "Waits for a slot" });
  await f.orch.pump(other.id);
  expect(f.runner.sent).toHaveLength(1);
  f.store.enqueue({ projectId: f.project.id, memberId: lead.id, kind: "user_message", text: "[대표] \"지금 어때?\"" });
  await f.orch.pump(lead.id);
  expect(f.runner.sent.map(s => s.memberId)).toEqual([worker.id, lead.id]);
});

test("0.2.14: 일하는 총괄은 팀장 자리를 차지하지 않는다", async () => {
  const f = fixture(1); const lead = f.member("conductor"); const worker = f.member();
  f.store.enqueue({ projectId: f.project.id, memberId: lead.id, kind: "user_message", text: "[대표] \"계획 세워\"" });
  await f.orch.pump(lead.id);
  expect(f.runner.busy.has(lead.id)).toBe(true);
  await f.orch.assign(f.project.id, worker.handle, { text: "Task" });
  expect(f.runner.sent.map(s => s.memberId)).toEqual([lead.id, worker.id]);
});

test("a definite pre-write failure releases admission while an ambiguous write retains its persistent slot", async () => {
  const f = fixture(1); const first = f.member(); const second = f.member(); const third = f.member();
  f.runner.sendResult = async m => m.id === first.id ? { ok: false, reason: "down", retryable: true, deliveryEffect: "not_written" } : m.id === second.id ? { ok: false, reason: "error", retryable: true, deliveryEffect: "unknown" } : { ok: true };
  for (const member of [first, second, third]) {
    f.store.enqueue({ projectId: f.project.id, memberId: member.id, kind: "instruction", text: "One instruction" });
    await f.orch.pump(member.id);
  }
  expect(f.runner.sent.map(s => s.memberId)).toEqual([first.id, second.id]);
  expect(f.store.listPendingExecutions()).toHaveLength(1);
  expect(f.store.listPendingExecutions()[0].phase).toBe("unknown");
});

test("restart rebuilds slots from received executions before admitting queued members", async () => {
  const f = fixture(1); const first = f.member(); const second = f.member();
  await f.orch.assign(f.project.id, first.handle, { text: "Running before restart" });
  f.store.enqueue({ projectId: f.project.id, memberId: second.id, kind: "instruction", text: "Wait" });
  await f.orch.shutdown();
  f.runner.busy.clear(); // journal alone must retain the received slot
  const next = f.orchestrator(); await next.recover();
  expect(f.runner.sent).toHaveLength(1);
  f.runner.end(first, 1, "ended after restart");
  await until(() => f.runner.sent.length === 2);
  expect(f.runner.sent[1].memberId).toBe(second.id);
});

test("lowering the limit keeps existing turns and increasing it resumes the waiting pump", async () => {
  const f = fixture(2); const members = Array.from({ length: 4 }, () => f.member());
  await Promise.all(members.map(member => f.orch.assign(f.project.id, member.handle, { text: "Task" })));
  expect(f.runner.sent).toHaveLength(2);
  await f.orch.updateSettings({ maxConcurrentTurns: 1 });
  expect(f.runner.busy.size).toBe(2);
  f.runner.end(members[0], 1, "ended");
  await Bun.sleep(10);
  expect(f.runner.sent).toHaveLength(2);
  await f.orch.updateSettingsV2({ maxConcurrentTurns: 3 }, { expectedRevision: f.store.settingsRevision() });
  await until(() => f.runner.sent.length === 4);
  expect(f.runner.busy.size).toBe(3);
});

test("persisted due times survive restart and delay the whole member queue without delaying another member", async () => {
  const f = fixture(); const first = f.member(); const second = f.member();
  const delivery = f.store.enqueue({ projectId: f.project.id, memberId: first.id, kind: "instruction", text: "Delayed" });
  const due = new Date(Date.now() + 60_000).toISOString();
  f.store.patchDeliveryRetry(delivery.id, { nextAttemptAt: due, retryScope: `member:${first.id}`, retryReason: "control_retry" });
  f.store.enqueue({ projectId: f.project.id, memberId: first.id, kind: "instruction", text: "New instruction also waits" });
  await f.orch.shutdown(); const next = f.orchestrator(); await next.recover();
  await next.assign(f.project.id, second.handle, { text: "Independent" });
  expect(f.runner.sent.map(s => s.memberId)).toEqual([second.id]);
  expect(f.store.getDeliveryRetry(delivery.id).nextAttemptAt).toBe(due);
  f.store.patchDeliveryRetry(delivery.id, { nextAttemptAt: new Date(Date.now() - 1).toISOString() });
  await next.pump(first.id);
  expect(f.runner.sent).toHaveLength(2);
  expect(f.runner.sent[1].text).toContain("New instruction also waits");
});

test("quota processing failure preserves received input and delays only its proven member scope", async () => {
  const f = fixture(); const first = f.member(); const second = f.member();
  await f.orch.assign(f.project.id, first.handle, { text: "Received once" });
  const run = f.store.listPendingExecutions()[0];
  f.runner.end(first, 1, "quota limit reached");
  await until(() => f.store.getExecutionJournal(run.runId)?.result === "error");
  expect(f.store.requireDelivery(run.deliveryIds[0]).status).toBe("delivered");
  expect(f.store.getDeliveryRetry(run.deliveryIds[0])).toMatchObject({ retryScope: `member:${first.id}`, retryReason: "processing_quota", nextAttemptAt: expect.any(String) });
  await f.orch.assign(f.project.id, first.handle, { text: "New work waits" });
  await f.orch.assign(f.project.id, second.handle, { text: "Independent account is not guessed" });
  expect(f.runner.sent).toHaveLength(2);
  expect(f.runner.sent[1].memberId).toBe(second.id);
});

test("recovery writes use the same reserved capacity and persist their execution linkage", async () => {
  const f = fixture(1); const first = f.member(); const second = f.member();
  await f.orch.assign(f.project.id, first.handle, { text: "Already occupies the slot" });
  const delivery = f.store.enqueue({ projectId: f.project.id, memberId: second.id, kind: "instruction", text: "Recovery task" });
  const identity = { terminalId: second.paneId, sessionId: second.sessionId, sessionGeneration: 0, process: null };
  const dispatch = f.orch.deliveryRecovery.prepareDispatch([delivery.id], identity, { serverEpoch: "test", turn: 0, inputEpoch: 0, logs: [], capturedAt: new Date().toISOString() });
  let repairs = 0;
  const repairRunner: Runner = f.runner;
  repairRunner.repairDelivery = async () => {
    repairs++;
    f.runner.busy.add(second.id);
    return { ok: true, started: false, turn: 0, receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" } };
  };
  const request = { action: "resend" as const, dispatchId: dispatch.dispatchId, expectedRecoveryVersion: 1, expectedSessionGeneration: 0, expectedSessionId: second.sessionId, expectedTerminalId: second.paneId!, expectedInputEpoch: 0 };
  const member: RunnerMember = { ...second, model: null, effort: null, subagentModel: null, permissionMode: "default", sessionGeneration: 0 };
  expect(await f.orch.recoveryRunner(second)!.repairDelivery!(member, request)).toMatchObject({ ok: false, reason: "busy" });
  expect(repairs).toBe(0);
  f.runner.end(first, 1, "finished");
  await until(() => f.store.listPendingExecutions().length === 0);
  expect((await f.orch.recoveryRunner(second)!.repairDelivery!(member, request)).ok).toBe(true);
  expect(repairs).toBe(1);
  expect(f.store.listPendingExecutions()).toHaveLength(1);
  expect(f.store.listPendingExecutions()[0]).toMatchObject({ runId: dispatch.dispatchId, deliveryIds: [delivery.id], phase: "received" });
});

test("0.3.5(platform-7): 디스크가 가득 차 턴 끝을 적지 못하면, 적을 수 있게 된 뒤 그 턴 끝을 다시 처리한다", async () => {
  const f = fixture(1); const worker = f.member();
  await f.orch.assign(f.project.id, worker.handle, { text: "Task" });
  const [first] = f.store.listPendingExecutions();
  const save = f.store.saveExecutionJournal.bind(f.store);
  let failures = 0;
  f.store.saveExecutionJournal = run => { if (run.phase === "ended" && failures < 2) { failures++; throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL", errno: 13 }); } return save(run); };
  const ends = () => f.store.listActivity(worker.id).filter(a => a.kind === "turn_end").length;
  f.runner.end(worker, 1);
  await until(() => failures === 1);
  expect(ends()).toBe(0);
  await until(() => f.store.listPendingExecutions().every(run => run.runId !== first!.runId) && ends() === 1);
  // 같은 끝이 또 와도 한 번만 처리한다.
  f.runner.end(worker, 1);
  await Bun.sleep(30);
  expect([failures, ends()]).toEqual([2, 1]);
});

test("0.3.5(platform-7): 한도 오류로 끝난 턴도, 실행을 닫기 전 단계(다시 보낼 때 적기)에서 디스크가 차면 다시 처리한다", async () => {
  const f = fixture(1); const worker = f.member();
  await f.orch.assign(f.project.id, worker.handle, { text: "Task" });
  const [first] = f.store.listPendingExecutions();
  const patch = f.store.patchDeliveryRetry.bind(f.store);
  let failures = 0;
  f.store.patchDeliveryRetry = (...args) => { if (failures < 2) { failures++; throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL", errno: 13 }); } return patch(...args); };
  f.runner.end(worker, 1, "usage limit reached");
  await until(() => failures === 1);
  expect(f.store.getExecutionJournal(first!.runId)!.phase).not.toBe("ended");
  await until(() => f.store.getExecutionJournal(first!.runId)!.phase === "ended");
  expect(failures).toBe(2);
});
