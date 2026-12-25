import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { DeliveryRecovery } from "../server/delivery-recovery.ts";
import { ApiError, Store } from "../server/store.ts";
import type { DeliveryDispatch } from "../server/service-contracts.ts";
import type { DeliveryInspection, DeliveryProbe, DeliveryRepair, RunnerMember, SendResult } from "../server/runner/types.ts";
import type { Delivery, WsEvent } from "../shared/types.ts";

// Memory SQLite + fake adapter: no config/provider homes, sockets, processes or live HTTP.
const cleanup: (() => void)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) close(); });

function setup() {
  const db = openDb(":memory:");
  cleanup.push(() => db.close());
  const bus = new Bus();
  const events: WsEvent[] = [];
  bus.subscribe(event => events.push(event));
  const store = new Store(db, bus);
  const project = store.createProject({ name: "복구 시험", cwd: "/private/tmp/iamceo-fake-work" });
  let time = Date.now();
  let random = 0;
  const makeMember = (handle = "worker") => store.createMember({ projectId: project.id, handle, name: handle, kind: "worker", backend: "core", paneId: `terminal-${handle}`, sessionId: `session-${handle}` });
  const member = makeMember();
  const r = (id: string) => store.getDeliveryRecovery(id)!;
  const calls: string[] = [];
  const writes: DeliveryRepair[] = [];
  let service: DeliveryRecovery;
  let finalHook = (_request: DeliveryRepair) => {};
  let admit = true;
  let inspect = async (_member: RunnerMember, query: DeliveryProbe): Promise<DeliveryInspection> => observation(query);
  let result: SendResult = { ok: false, reason: "error", retryable: false, deliveryEffect: "unknown" };
  function observation(query: DeliveryProbe, patch: Partial<DeliveryInspection> = {}): DeliveryInspection {
    return { finding: "unknown", evidence: [{ source: "claude_log", verdict: "unknown", location: "none", code: "partial_log", complete: false, checkedAt: new Date(time).toISOString() }], receivedDeliveryIds: [], quiescence: "unresolved",
      snapshot: { identity: query.identity, observedAt: new Date(time).toISOString(), turn: 1, inputEpoch: 1, ownership: "verified", status: "idle", blockedReason: null, leaseActive: false, mutation: "none", composer: "empty", originalWrite: "unresolved", externalInput: false }, ...patch };
  }
  function absent(query: DeliveryProbe): DeliveryInspection {
    const value = observation(query, { finding: "not_received", quiescence: "settled", evidence: [{ source: "transport", verdict: "absent", location: "none", code: "not_written", complete: true, checkedAt: new Date(time).toISOString() }] });
    value.snapshot!.originalWrite = "settled";
    return value;
  }
  /** 엔진이 사라졌다고 확정해 답한 터미널. 여기 없는 터미널은 살아 있거나 답이 없는 것이다. */
  const gone = new Set<string>();
  const probes: string[] = [];
  const goneReads: string[] = [];
  let inspectGone = (_member: RunnerMember, query: DeliveryProbe): DeliveryInspection => ({ ...observation(query, { snapshot: null }) });
  let writing = false;
  const runner = {
    terminalGone: async (terminalId: string) => { probes.push(terminalId); return gone.has(terminalId); },
    inspectGoneDelivery: (member: RunnerMember, query: DeliveryProbe) => { goneReads.push(query.dispatchId); return inspectGone(member, query); },
    inspectDelivery: async (member: RunnerMember, query: DeliveryProbe) => { calls.push(member.id); return inspect(member, query); },
    repairDelivery: async (member: RunnerMember, request: DeliveryRepair): Promise<SendResult> => {
      const dispatch = service.repair.load(member.id, request);
      if (!dispatch) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      // Model the adapter's mandatory final read under the same input mutex.
      const final = await inspect(member, dispatch);
      if (final.receivedDeliveryIds.length || final.snapshot?.leaseActive || final.snapshot?.composer === "different") return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      finalHook(request);
      if (!service.repair.prepare(member.id, request, dispatch)) return { ok: false, reason: "busy", retryable: true, deliveryEffect: "not_written" };
      writes.push(request);
      return result.ok ? { ...result, receipt: { dispatchId: request.dispatchId, receivedAt: new Date(time).toISOString(), source: "transport" } } : result;
    },
  };
  function restart() { service = new DeliveryRecovery({ store, runner: () => runner, admit: () => admit, writing: () => writing, now: () => time, random: () => random }); return service; }
  restart();
  function enqueue(target = member, text = "지시"): Delivery {
    return store.enqueue({ projectId: project.id, memberId: target.id, kind: "instruction", text });
  }
  function envelope(ds: Delivery[], effect: "unknown" | "not_written" = "unknown"): DeliveryDispatch {
    const target = store.requireMember(ds[0].memberId);
    const dispatch = service.prepareDispatch(ds.map(d => d.id), { terminalId: target.paneId, sessionId: target.sessionId, sessionGeneration: store.memberRevisions(target.id).sessionGeneration, process: null }, { serverEpoch: "test-epoch", turn: 0, inputEpoch: 0, logs: [], capturedAt: new Date(time).toISOString() });
    service.recordResult(dispatch.dispatchId, { ok: false, reason: "error", retryable: false, deliveryEffect: effect });
    return dispatch;
  }
  async function due(id: string) { time = Date.parse(r(id).nextCheckAt!); await service.tick(); }
  /** 세션 기록만 읽은 결과(터미널 없음). 판정 범위를 끝까지 읽었고 표지가 없다. */
  function goneAbsent(query: DeliveryProbe): DeliveryInspection {
    return { finding: "not_received", receivedDeliveryIds: [], snapshot: null, quiescence: "settled", evidence: [{ source: "claude_log", verdict: "absent", location: "none", code: "complete_range_without_marker", complete: true, checkedAt: new Date(time).toISOString() }] };
  }
  function goneReceived(query: DeliveryProbe): DeliveryInspection {
    return { finding: "received", receivedDeliveryIds: query.markers.map(m => m.deliveryId), snapshot: null, quiescence: "settled", evidence: [{ source: "claude_log", verdict: "present", location: "received_input", code: "marker_in_user_input", complete: true, checkedAt: new Date(time).toISOString() }] };
  }
  return { db, store, bus, project, member, makeMember, enqueue, envelope, r, calls, writes, events, observation, absent, due, restart, gone, probes, goneReads, goneAbsent, goneReceived,
    set inspectGone(value: typeof inspectGone) { inspectGone = value; }, set writing(value: boolean) { writing = value; },
    get service() { return service; }, get now() { return time; }, set now(value: number) { time = value; },
    set inspect(value: typeof inspect) { inspect = value; }, set result(value: SendResult) { result = value; },
    set finalHook(value: typeof finalHook) { finalHook = value; }, set random(value: number) { random = value; }, set admit(value: boolean) { admit = value; } };
}

async function errorStatus(work: Promise<unknown>, status: number) {
  try { await work; throw new Error("expected ApiError"); }
  catch (error) { expect(error).toBeInstanceOf(ApiError); expect((error as ApiError).status).toBe(status); }
}

describe("영속 확인과 안전 fence", () => {
  test.each([["api_outage", "인터넷 연결이 돌아오면 보냅니다"], ["usage_limit", "사용 한도가 풀리면 보냅니다"]] as const)("사고 보류 %s는 대기 이유와 설명을 유지한다", (reason, note) => {
    const f = setup(), d = f.enqueue();
    f.store.patchMember(f.member.id, { status: "blocked", blockedReason: "usage_limit" });
    f.store.markHeld(d.id, reason);
    // 대기 사유는 펌프의 판정이다(E3). 펌프가 장애·한도로 보류하며 남기는 판정을 그대로 적는다.
    f.store.recordPumpVerdict(f.member.id, { code: reason });
    expect(f.store.deliveryWait(f.store.requireDelivery(d.id))).toMatchObject({ waitReason: reason, waitingSince: d.createdAt });
    const page = f.service.memberNotices(f.member.id);
    expect(page.items.find(item => item.id === d.id)).toMatchObject({ holdReason: reason, waitReason: reason, note });
    expect(f.service.notices(f.project.id).members.find(member => member.memberId === f.member.id)).toMatchObject({ waitReason: reason });
  });
  test("주 세션 수신은 실패 표시와 메시지만 원자 정정하고 활동은 한 번이다", async () => {
    const f = setup();
    const message = f.store.createMessage({ projectId: f.project.id, mine: true, kind: "나", body: "대표 지시", targetMemberId: f.member.id, delivery: "failed" });
    const d = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "user_message", text: message.body, refType: "message", refId: message.id });
    const dispatch = f.envelope([d]);
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [d.id], quiescence: "settled" });
    await f.service.tick();
    expect(f.store.requireDelivery(d.id).status).toBe("delivered");
    expect(f.store.requireMessage(message.id).delivery).toBe("delivered");
    expect(f.r(d.id).phase).toBe("resolved");
    f.service.recordResult(dispatch.dispatchId, { ok: false, reason: "error", retryable: false, deliveryEffect: "unknown" });
    await f.service.tick();
    expect(f.store.requireDelivery(d.id).status).toBe("delivered");
    expect(f.store.listActivity(f.member.id)).toHaveLength(1);
    expect(f.writes).toHaveLength(0);
  });

  // 0.5.0: 세션 기록 파일이 바뀌거나 읽히지 않은 까닭의 코드는 앱이 모르는 말이다. 훅 전달과 같은 두 사유로 옮겨 안내와 다시 보내기가 나오게 한다.
  test.each([
    ["path_unavailable", "log_missing"], ["file_unreadable", "log_missing"],
    ["file_changed", "log_incomplete"], ["path_changed", "log_incomplete"], ["invalid_offset", "log_incomplete"], ["invalid_baseline", "log_incomplete"], ["corrupt_log", "log_incomplete"],
  ] as const)("세션 기록을 읽지 못한 까닭 %s 는 아는 사유 %s 로 묻는다", async (code, reason) => {
    const f = setup(), d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => f.observation(q, { evidence: [{ source: "claude_log", verdict: "unknown", location: "none", code, complete: false, checkedAt: new Date(f.now).toISOString() }] });
    for (let i = 0; i < 8 && f.r(d.id).phase !== "needs_owner"; i++) await f.due(d.id);
    expect(f.r(d.id)).toMatchObject({ phase: "needs_owner", reason });
    expect(f.r(d.id).evidence[0]).toMatchObject({ code });
    const asked = f.service.memberNotices(f.member.id).items.find(item => item.id === d.id)!;
    expect(asked.allowedActions).toEqual(["recheck", "retry_with_risk", "stop_retry"]);
    expect(f.writes).toHaveLength(0);
    // 기록이 아니라 전송에서 온 같은 코드는 그대로 둔다.
    const g = setup(), other = g.enqueue(); g.envelope([other]);
    g.inspect = async (_m, q) => g.observation(q, { evidence: [{ source: "transport", verdict: "unknown", location: "none", code, complete: false, checkedAt: new Date(g.now).toISOString() }] });
    await g.due(other.id);
    expect(g.r(other.id).reason).toBe(code);
  });
  test.each(["identity_changed", "session_unbound", "unsupported_schema"] as const)("신원·형식 사유 %s 는 기록 사유로 바꾸지 않는다", async code => {
    const f = setup(), d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => f.observation(q, { evidence: [{ source: "claude_log", verdict: "unknown", location: "none", code, complete: false, checkedAt: new Date(f.now).toISOString() }] });
    await f.due(d.id);
    expect(f.r(d.id).reason).toBe(code);
  });

  test("확인 간격 1/3/10/30/60초와 2분 예산은 재시작에도 남는다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    for (const delay of [1_000, 3_000, 10_000, 30_000, 60_000, 60_000]) {
      await f.service.tick();
      expect(Date.parse(f.r(d.id).nextCheckAt!) - f.now).toBe(delay);
      f.now += delay;
    }
    f.restart(); await f.service.tick();
    expect(f.r(d.id).activeCheckMs).toBe(120_000);
    expect(f.r(d.id).phase).toBe("needs_owner");
    expect(f.writes).toHaveLength(0);
    const op = { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "recheck" as const };
    await f.service.recover(d.id, op);
    expect(f.r(d.id).activeCheckMs).toBe(120_000);
    expect(f.r(d.id).phase).toBe("needs_owner");
  });

  test("시계 역행은 예산을 줄이지 않고 큰 진행은 상한으로 제한한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]); await f.service.tick(); await f.due(d.id);
    const active = f.r(d.id).activeCheckMs;
    f.now -= 60_000;
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "recheck" });
    await f.service.tick(); expect(f.r(d.id).activeCheckMs).toBe(active);
    f.now += 10_000_000; await f.service.tick();
    expect(f.r(d.id).activeCheckMs).toBe(120_000);
    expect(f.r(d.id).phase).toBe("needs_owner");
  });

  test.each(["working", "blocked"] as const)("%s 대기는 예산에서 제외하고 후속 urgent도 막는다", async status => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    // 결과를 모르는 봉투를 남긴 펌프는 그 팀장을 '수신 확인 중'으로 판정한다(E3). 뒤에 줄 선 전달도 그 판정을 읽는다.
    f.store.recordPumpVerdict(f.member.id, { code: "receipt_check" });
    const later = f.enqueue(); f.store.setDeliveryStatus(later.id, "queued");
    f.inspect = async (_m, q) => { const x = f.observation(q, { finding: "wait" }); x.snapshot!.status = status; return x; };
    await f.service.tick(); f.now += 1_000_000; await f.service.tick();
    expect(f.r(d.id).activeCheckMs).toBe(0);
    expect(f.r(d.id).phase).toBe("waiting");
    expect(f.service.fenced(f.member.id)).toBe(true);
    expect(f.service.notices(f.project.id).members[0].waitingBehindCount).toBe(1);
    f.inspect = async (_m, q) => f.observation(q);
    await f.due(d.id); expect(f.r(d.id).activeCheckMs).toBe(0);
  });

  test("유효 lease는 기록 스캔 0회이며 만료/해제 뒤 예산을 소모하지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]);
    f.store.saveLease({ memberId: f.member.id, claimId: "claim", leaseId: "lease", identity: dispatch.identity, expiresAt: Date.now() + 60_000, lastInputSequence: 0 });
    await f.service.tick(); f.now += 1_000_000; await f.service.tick();
    expect(f.calls).toHaveLength(0); expect(f.r(d.id).activeCheckMs).toBe(0);
    f.store.removeLease(f.member.id, "claim"); await f.due(d.id);
    expect(f.calls).toHaveLength(1); expect(f.r(d.id).activeCheckMs).toBe(0);
  });

  test("중복 tick은 합치며 다른 직원은 느린 기록 조회와 독립적으로 진행한다", async () => {
    const f = setup(); const a = f.enqueue(); f.envelope([a]); const other = f.makeMember("other"); const b = f.enqueue(other); f.envelope([b]);
    let release!: () => void; const blocked = new Promise<void>(resolve => { release = resolve; });
    f.inspect = async (m, q) => { if (m.id === f.member.id) await blocked; return f.observation(q, { finding: "received", receivedDeliveryIds: q.markers.map(x => x.deliveryId) }); };
    const first = f.service.tick(); const second = f.service.tick(); expect(first).toBe(second);
    // 한 번 쉬는 것 대신 다른 직원 몫이 끝날 때까지 기다린다(첫 직원은 그동안 느린 조회에 묶여 있다).
    for (const end = Date.now() + 5_000; f.store.requireDelivery(b.id).status !== "delivered" && Date.now() < end;) await Bun.sleep(1);
    expect(f.store.requireDelivery(b.id).status).toBe("delivered");
    expect(f.store.requireDelivery(a.id).status).toBe("held");
    release(); await first; expect(f.calls).toHaveLength(2);
  });

  test("수신 기록과 같은 중복 초안은 delivered와 별도 fence를 유지한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => { const x = f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] }); x.snapshot!.composer = "matches"; return x; };
    await f.service.tick();
    const summary = f.service.notices(f.project.id).members[0];
    expect(summary).toMatchObject({ unknownCount: 0, undeliveredCount: 0, needsOwnerCount: 1 });
    expect(f.r(d.id).reason).toBe("duplicate_draft"); expect(f.service.fenced(f.member.id)).toBe(true);
    expect(f.service.memberNotices(f.member.id).items[0].allowedActions).toContain("stop_retry");
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "stop_retry" });
    expect(f.store.requireDelivery(d.id).status).toBe("delivered");
    expect(f.r(d.id).phase).toBe("stopped");
    expect(f.writes).toHaveLength(0);
  });

  test("unknown은 빈 화면과 시간 경과만으로 재전송하지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => { const x = f.absent(q); x.snapshot!.originalWrite = "unresolved"; x.quiescence = "unresolved"; return x; };
    await f.service.tick(); f.now += 200_000; await f.service.tick();
    expect(f.writes).toHaveLength(0); expect(f.service.fenced(f.member.id)).toBe(true);
  });
});

describe("자동 재전송과 제출 복구", () => {
  test("같은 delivery/표식으로 2/10/30초 backoff, 최초 외 최대 3회, 재시작 상한", async () => {
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]);
    f.inspect = async (_m, q) => f.absent(q);
    for (const delay of [2_000, 10_000, 30_000]) {
      await f.service.tick(); expect(Date.parse(f.r(d.id).nextCheckAt!) - f.now).toBe(delay);
      f.restart(); f.now += delay - 1; await f.service.tick();
      const count = f.writes.length; f.now++; await f.service.tick(); expect(f.writes).toHaveLength(count + 1);
    }
    await f.service.tick();
    expect(f.r(d.id)).toMatchObject({ autoAttempts: 3, phase: "needs_owner", reason: "retry_exhausted" });
    expect(f.store.listDeliveries()).toHaveLength(1);
    expect(f.store.getDispatch(dispatch.dispatchId)!.markers).toEqual(dispatch.markers);
    expect(f.writes.every(w => w.dispatchId !== dispatch.dispatchId && w.action === "resend")).toBe(true);
    expect(new Set(f.writes.map(w => w.dispatchId)).size).toBe(3);
    for (const write of f.writes) expect(f.store.getDispatch(write.dispatchId)!.markers).toEqual(dispatch.markers);
    f.restart(); f.now += 120_000; await f.service.tick(); expect(f.writes).toHaveLength(3);
  });

  test("jitter는 0~20%이고 GET이 재시도 예약을 바꾸지 않는다", async () => {
    const f = setup(); f.random = 1; const d = f.enqueue(); f.envelope([d]); f.inspect = async (_m, q) => f.absent(q);
    await f.service.tick(); expect(Date.parse(f.r(d.id).nextCheckAt!) - f.now).toBe(2_400);
    const before = f.r(d.id); const count = f.events.length;
    f.service.notices(f.project.id); f.service.memberNotices(f.member.id);
    expect(f.r(d.id)).toEqual(before); expect(f.events).toHaveLength(count);
  });

  // review orchestrator-1: 자리(동시 턴 상한·보류·재시도 간격)가 없어 재전송이 미뤄지는 동안 확인할 때마다 쓰지 못한 봉투가 하나씩 쌓였다.
  test("넣을 자리가 없어 재전송이 미뤄지는 동안 새 봉투는 쌓이지 않고, 자리가 나면 한 번만 보낸다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => f.absent(q); f.admit = false;
    await f.service.tick();
    for (let i = 0; i < 6; i++) {
      await f.due(d.id);
      expect(f.r(d.id)).toMatchObject({ phase: "waiting", reason: "busy", autoAttempts: 0 });
      expect(f.store.listDispatches(f.member.id)).toHaveLength(1);
    }
    expect(f.writes).toHaveLength(0);
    f.admit = true; f.result = { ok: true, started: true };
    await f.due(d.id);
    expect(f.writes.map(w => w.action)).toEqual(["resend"]);
    expect(f.store.listDispatches(f.member.id).map(x => x.transportState)).toEqual(["accepted", "accepted"]);
    expect(f.store.requireDelivery(d.id).status).toBe("delivered");
  });

  test("복구 쓰기를 넘길 수 없는 상태(실행 꺼짐)에서도 쓰지 못한 봉투를 남기지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => f.absent(q);
    await f.service.tick();
    f.store.patchProject(f.project.id, { runnerEnabled: false });
    for (let i = 0; i < 4; i++) await f.due(d.id);
    expect(f.store.listDispatches(f.member.id)).toHaveLength(1);
    expect(f.writes).toHaveLength(0);
    f.store.patchProject(f.project.id, { runnerEnabled: true }); f.result = { ok: true, started: true };
    await f.due(d.id);
    expect(f.writes).toHaveLength(1);
    expect(f.store.listDispatches(f.member.id)).toHaveLength(2);
  });

  // review runner-recovery-1: 항목마다 재시도 시각을 따로 흔들어 묶음이 갈라져 검사됐다.
  test("묶음의 재시도 시각은 봉투 하나에 하나다: 따로 확인된 항목도 같은 때에 함께 다시 나간다", async () => {
    const f = setup(); const a = f.enqueue(), b = f.enqueue(f.member, "둘째 지시"); f.envelope([a, b]);
    f.inspect = async (_m, q) => f.absent(q);
    const start = f.now;
    // 둘째 항목의 확인 시각만 0.5초 늦다. 첫 확인은 첫 항목만 본다.
    f.store.updateDeliveryRecovery(b.id, f.r(b.id).version, { nextCheckAt: new Date(start + 500).toISOString() });
    await f.service.tick();
    expect(f.r(a.id).phase).toBe("retry_wait"); expect(f.r(b.id).phase).toBe("checking");
    f.random = 1; f.now = start + 500; await f.service.tick();
    expect(f.r(b.id).phase).toBe("retry_wait");
    expect(f.store.getDeliveryRetry(b.id).nextAttemptAt).toBe(f.store.getDeliveryRetry(a.id).nextAttemptAt);
    expect(f.r(b.id).nextCheckAt).toBe(f.r(a.id).nextCheckAt);
    f.result = { ok: true, started: true };
    await f.due(a.id);
    expect(f.writes).toHaveLength(1);
    expect(f.store.getDispatch(f.writes[0]!.dispatchId)!.items.map(item => item.deliveryId)).toEqual([a.id, b.id]);
  });

  // review orchestrator-3: 확인이 건너뛰는 행(보관된 프로젝트)의 지난 확인 시각 때문에 전달 확인이 1초마다 영원히 다시 돌았다.
  test("확인이 건너뛴 행의 지난 확인 시각은 다음 확인 시각으로 다시 세지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    const at = Date.parse(f.r(d.id).nextCheckAt!);
    expect(f.service.lastRunAt).toBeNull();
    expect(f.store.nextDeliveryCheckAt(f.service.lastRunAt).active).toBe(at);
    f.store.patchProject(f.project.id, { archived: true });
    f.now += 1_000; await f.service.tick();
    expect(f.calls).toHaveLength(0);
    expect(f.r(d.id)).toMatchObject({ phase: "checking", nextCheckAt: new Date(at).toISOString() });
    expect(f.service.lastRunAt).toBe(f.now);
    expect(f.store.nextDeliveryCheckAt(f.service.lastRunAt)).toEqual({ active: null, waiting: null });
    // 그 확인이 시작된 뒤에 생긴 확인 시각은 그대로 센다.
    const other = f.makeMember("other"); const later = f.enqueue(other); f.now += 10;
    f.store.patchProject(f.project.id, { archived: false }); f.envelope([later]); f.store.patchProject(f.project.id, { archived: true });
    expect(f.store.nextDeliveryCheckAt(f.service.lastRunAt).active).toBe(f.now);
    // 보관을 풀면 다음 틱이 그 행을 다시 본다.
    f.store.patchProject(f.project.id, { archived: false });
    await f.service.tick();
    expect(f.calls.length).toBeGreaterThan(0);
    expect(Date.parse(f.r(d.id).nextCheckAt!)).toBeGreaterThan(f.now);
  });

  test("옛 시도의 늦은 실패는 새 봉투의 unknown 물리 입력 fence를 해제하지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); const original = f.envelope([d]);
    f.inspect = async (_m, q) => f.absent(q); f.result = { ok: false, reason: "error", retryable: false, deliveryEffect: "unknown" };
    await f.service.tick(); await f.due(d.id);
    const attempt = f.store.getDispatch(f.writes[0].dispatchId)!;
    expect(attempt.dispatchId).not.toBe(original.dispatchId); expect(attempt.transportState).toBe("unknown");
    const version = f.r(d.id).version;
    f.service.recordResult(original.dispatchId, { ok: false, reason: "down", retryable: true, deliveryEffect: "not_written" });
    expect(f.store.getDispatch(attempt.dispatchId)!.transportState).toBe("unknown"); expect(f.r(d.id).version).toBe(version);
    f.inspect = async (_m, q) => f.observation(q); await f.service.tick();
    expect(f.service.fenced(f.member.id)).toBe(true); expect(f.writes).toHaveLength(1);
  });

  test("재전송 직전 수신을 발견하면 입력하지 않고 다음 확인에서 정정한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    let scans = 0;
    f.inspect = async (_m, q) => ++scans >= 3 ? f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] }) : f.absent(q);
    await f.service.tick(); await f.due(d.id); expect(f.writes).toHaveLength(0);
    await f.due(d.id); expect(f.store.requireDelivery(d.id).status).toBe("delivered");
  });

  test("봉투의 전체 일치 초안은 Enter 1회만 하고 응답 유실에도 반복하지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]);
    f.inspect = async (_m, q) => { const x = f.absent(q); x.finding = "draft_only"; x.snapshot!.composer = "matches"; x.snapshot!.originalWrite = "settled"; return x; };
    f.result = { ok: false, reason: "error", retryable: false, deliveryEffect: "unknown" };
    await f.service.tick();
    expect(f.writes.map(x => x.action)).toEqual(["submit_only"]);
    expect(f.store.getDispatch(dispatch.dispatchId)!.submitAttempts).toBe(1);
    expect(f.store.requireDelivery(d.id).status).toBe("held");
    f.restart(); await f.service.tick(); f.now += 120_000; await f.service.tick();
    expect(f.writes).toHaveLength(1); expect(f.r(d.id).autoAttempts).toBe(0);
  });

  test.each(["different", "unknown"] as const)("잘림/수정/placeholder composer=%s에는 Enter가 없다", async composer => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => { const x = f.absent(q); x.finding = "draft_only"; x.snapshot!.composer = composer; return x; };
    await f.service.tick(); expect(f.writes).toHaveLength(0);
  });

  test("CLI 기록으로 모든 항목의 제출이 확인된 write_started 봉투는 수락으로 확정해 대기열 fence 를 푼다", async () => {
    // Real 2026-11-07 run: kill -9 mid-send left write_started; the log proved receipt, yet the envelope fenced the member forever.
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]);
    const logReceipt = [{ source: "claude_log" as const, verdict: "present" as const, location: "received_input" as const, code: "marker_in_user_input", complete: true, checkedAt: new Date(f.now).toISOString() }];
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [d.id], evidence: logReceipt });
    await f.service.tick();
    expect(f.r(d.id).phase).toBe("resolved");
    expect(f.service.fenced(f.member.id)).toBe(false);
    expect(f.store.getDispatch(dispatch.dispatchId)?.transportState).toBe("accepted");
    expect(f.writes).toHaveLength(0);
  });

  test("기록 증거 없이 수신만 표시된 write_started 봉투는 그대로 fence 로 남는다", async () => {
    const f = setup(); const a = f.enqueue(); const b = f.enqueue(); const dispatch = f.envelope([a, b]);
    const logReceipt = [{ source: "claude_log" as const, verdict: "present" as const, location: "received_input" as const, code: "marker_in_user_input", complete: true, checkedAt: new Date(f.now).toISOString() }];
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [a.id], evidence: logReceipt });
    await f.service.tick();
    expect(f.service.fenced(f.member.id)).toBe(true);
    expect(f.store.getDispatch(dispatch.dispatchId)?.transportState).not.toBe("accepted");
  });

  test("부분 묶음 수신은 나머지만 새 봉투로 보내고 개별 표식은 보존한다", async () => {
    const f = setup(); const a = f.enqueue(); const b = f.enqueue(); const original = f.envelope([a, b]);
    let first = true;
    f.inspect = async (_m, q) => { if (first) { first = false; return f.observation(q, { finding: "received", receivedDeliveryIds: [a.id] }); } return f.absent(q); };
    await f.service.tick(); expect(f.r(a.id).phase).toBe("resolved"); expect(f.service.fenced(f.member.id)).toBe(true);
    f.result = { ok: true, started: false };
    await f.due(b.id); await f.due(b.id);
    expect(f.writes).toHaveLength(1);
    const retry = f.store.getDispatch(f.writes[0].dispatchId)!;
    expect(retry.items.map(x => x.deliveryId)).toEqual([b.id]);
    expect(retry.markers[0]).toEqual(original.markers[1]);
    expect(retry.wireText).not.toContain(original.markers[0].marker);
    expect(f.store.requireDelivery(b.id).status).toBe("delivered");
  });

  test("원본 취소가 최종 prepare 직전에 발생해도 쓰기는 0회다", async () => {
    const f = setup(); const todo = f.store.createTodo({ projectId: f.project.id, title: "할 일" }); f.store.setTodoDone(todo.id, true);
    const d = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "todo_done", text: "완료", refType: "todo", refId: todo.id }); f.envelope([d]);
    f.inspect = async (_m, q) => f.absent(q); await f.service.tick();
    f.finalHook = () => { f.store.setTodoDone(todo.id, false); };
    await f.due(d.id); expect(f.writes).toHaveLength(0);
    await f.due(d.id); expect(f.r(d.id).reason).toBe("source_changed");
    expect(f.store.requireTodo(todo.id).done).toBe(false);
  });

  test("lease claim/보관이 최종 prepare 직전에 생기면 입력을 차단한다", async () => {
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]); f.inspect = async (_m, q) => f.absent(q); await f.service.tick();
    f.finalHook = () => f.store.saveLease({ memberId: f.member.id, claimId: "late", leaseId: "lease", identity: dispatch.identity, expiresAt: Date.now() + 60_000, lastInputSequence: 0 });
    await f.due(d.id); expect(f.writes).toHaveLength(0); expect(f.r(d.id).autoAttempts).toBe(0);
  });

  test("서로 다른 복수 unknown 중 하나의 repair는 다른 fence를 우회하지 않는다", async () => {
    const f = setup(); const a = f.enqueue(); const b = f.enqueue(); const first = f.envelope([a]);
    // Simulate an inherited second in-flight envelope, which the new admission would refuse.
    const second: DeliveryDispatch = { ...first, dispatchId: randomUUID(), bundleMarker: "#iamceo_b_second", markers: [{ deliveryId: b.id, marker: "#iamceo_second" }], items: [{ deliveryId: b.id, ordinal: 0, sourceRevision: f.service.sourceRevision(b) }], transportState: "unknown" };
    f.store.saveDispatch(second); f.service.beginRecovery(b.id);
    f.inspect = async (_m, q) => f.absent(q); await f.service.tick(); f.now += 2_000; await f.service.tick();
    expect(f.writes).toHaveLength(0); expect(f.service.fenced(f.member.id)).toBe(true);
  });
});

describe("원본 판, operation과 읽기 집계", () => {
  test("쓰기 전 봉투 저장 뒤 crash는 prepared를 미전달로 추정하지 않는다", async () => {
    const f = setup(); const d = f.enqueue();
    f.service.prepareDispatch([d.id], { terminalId: f.member.paneId, sessionId: f.member.sessionId, sessionGeneration: f.store.memberRevisions(f.member.id).sessionGeneration, process: null }, { serverEpoch: "epoch", turn: 0, inputEpoch: 0, logs: [], capturedAt: new Date(f.now).toISOString() });
    f.restart(); await f.service.tick();
    expect(f.calls).toHaveLength(1); expect(f.r(d.id).phase).toBe("checking");
    expect(f.service.fenced(f.member.id)).toBe(true); expect(f.writes).toHaveLength(0);
  });

  test("started:false의 검증된 ACK는 받음이며 receipt 없는 ok는 unknown이다", async () => {
    const f = setup(); const a = f.enqueue(); const dispatch = f.envelope([a]);
    f.service.recordResult(dispatch.dispatchId, { ok: true, started: false, receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date(f.now).toISOString(), source: "transport" } });
    expect(f.r(a.id).phase).toBe("resolved"); expect(f.service.fenced(f.member.id)).toBe(false);
    const b = f.enqueue(); const unverified = f.envelope([b]);
    f.service.recordResult(unverified.dispatchId, { ok: true });
    expect(f.r(b.id).phase).toBe("checking"); expect(f.store.requireDelivery(b.id).status).toBe("held");
  });

  test("중지 뒤에도 원래 RPC의 settled 관측만으로 물리 fence를 해제한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    await f.service.tick(); f.now += 120_000; await f.service.tick();
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "stop_retry" });
    expect(f.service.fenced(f.member.id)).toBe(true);
    f.inspect = async (_m, q) => { const x = f.observation(q, { quiescence: "settled" }); x.snapshot!.originalWrite = "settled"; return x; };
    f.now += 60_000; await f.service.tick();
    expect(f.service.fenced(f.member.id)).toBe(false); expect(f.r(d.id).phase).toBe("stopped");
    expect(f.store.requireDelivery(d.id).status).toBe("failed"); expect(f.writes).toHaveLength(0);
  });

  test("같은 delivery의 옛 unknown은 나중 봉투의 확정 미전달로 덮지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); const old = f.envelope([d]);
    const later: DeliveryDispatch = { ...old, dispatchId: randomUUID(), bundleMarker: "#iamceo_b_later", transportState: "rejected" };
    f.store.saveDispatch(later);
    f.inspect = async (_m, q) => q.dispatchId === old.dispatchId ? f.observation(q) : f.absent(q);
    await f.service.tick();
    expect(f.r(d.id)).toMatchObject({ phase: "resolved", reason: "not_received" });
    expect(f.writes).toHaveLength(0); expect(f.service.fenced(f.member.id)).toBe(true);
    f.inspect = async (_m, q) => f.absent(q);
    f.now += 60_000; await f.service.tick();
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("accepted");
  });

  test("위험 동의도 원래 쓰기 미종료는 우회하지 않고 안전한 unknown만 1회 요청한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "needs_owner", reason: "log_missing" });
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "retry_with_risk", acceptDuplicateRisk: true });
    await f.service.tick(); expect(f.writes).toHaveLength(0);
    f.inspect = async (_m, q) => { const x = f.absent(q); x.finding = "unknown"; x.snapshot!.originalWrite = "settled"; return x; };
    await f.due(d.id); expect(f.writes).toHaveLength(1);
    await f.service.tick(); expect(f.writes).toHaveLength(1);
  });

  test("현재 답의 수신은 decision/delivery/recovery/활동을 같은 commit에서 정정한다", async () => {
    const f = setup();
    const decision = f.store.createDecision({ projectId: f.project.id, memberId: f.member.id, who: "직원", title: "질문" });
    f.store.answerDecision(decision.id, { note: "답" });
    const d = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "answer", text: "답", refType: "decision", refId: decision.id });
    f.envelope([d]);
    let consistent = true;
    f.bus.subscribe(() => {
      consistent &&= f.store.requireDecision(decision.id).status === "delivered" && f.store.requireDelivery(d.id).status === "delivered" && f.r(d.id).phase === "resolved" && f.store.listActivity(f.member.id).length === 1;
    });
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] });
    await f.service.tick();
    expect(f.store.requireDecision(decision.id).status).toBe("delivered");
    expect(consistent).toBe(true); expect(f.store.listActivity(f.member.id)).toHaveLength(1);
  });

  test("기록 정정 transaction이 실패하면 DB/활동/방송 모두 rollback한다", () => {
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]); const before = f.r(d.id); const count = f.events.length;
    const service = new DeliveryRecovery({ store: new Proxy(f.store, { get(target, key) { if (key === "appendActivity") return () => { throw new Error("storage full"); }; const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } }), runner: () => null });
    expect(() => service.recordResult(dispatch.dispatchId, { ok: true, receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date(f.now).toISOString(), source: "transport" } })).toThrow("storage full");
    expect(f.r(d.id)).toEqual(before); expect(f.store.requireDelivery(d.id).status).toBe("held"); expect(f.store.listActivity(f.member.id)).toHaveLength(0); expect(f.events).toHaveLength(count);
  });

  test("수신자 생략 대표 메시지도 실제 delivery 대상과 불변 원문으로 봉투를 만든다", () => {
    const f = setup(); const m = f.store.createMessage({ projectId: f.project.id, mine: true, kind: "나", body: "총괄에게", delivery: "queued" });
    const d = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "user_message", text: "총괄에게", refType: "message", refId: m.id });
    expect(f.envelope([d]).items[0].sourceRevision).not.toBeNull();
  });

  test("중지 operation은 version 검사 전에 멱등 응답하며 물리 fence는 보존한다", async () => {
    const f = setup(); const d = f.enqueue(); const dispatch = f.envelope([d]);
    f.now += 1_000; await f.service.tick(); f.now += 120_000; await f.service.tick();
    const request = { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "stop_retry" as const };
    const result = await f.service.recover(d.id, request);
    expect(await f.service.recover(d.id, request)).toEqual(result);
    expect(f.r(d.id).phase).toBe("stopped"); expect(f.service.notices(f.project.id).members[0].unknownCount).toBe(0);
    expect(f.service.fenced(f.member.id)).toBe(true); expect(f.store.getDispatch(dispatch.dispatchId)!.transportState).toBe("unknown");
    await errorStatus(f.service.recover(d.id, { ...request, action: "recheck" }), 409);
    f.service.recordResult(dispatch.dispatchId, { ok: false, reason: "down", retryable: false, deliveryEffect: "not_written" });
    expect(f.service.fenced(f.member.id)).toBe(false);
    expect(f.r(d.id).phase).toBe("stopped");
  });

  test("위험 동의는 상한을 초기화하지 않고 새 쓰기 한 번만 허용한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "needs_owner", reason: "retry_exhausted", autoAttempts: 3 });
    const request = { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "retry_with_risk" as const, acceptDuplicateRisk: true as const };
    const result = await f.service.recover(d.id, request); expect(await f.service.recover(d.id, request)).toEqual(result);
    f.inspect = async (_m, q) => f.absent(q); await f.service.tick();
    expect(f.writes).toHaveLength(1); expect(f.r(d.id).autoAttempts).toBe(4);
    await f.service.tick(); expect(f.r(d.id).phase).toBe("needs_owner"); expect(f.writes).toHaveLength(1);
    expect(await f.service.recover(d.id, request)).toEqual(result);
  });

  test("실제 schema는 잘못된 operation/version/위험 동의와 추가 키를 거절한다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    for (const request of [
      { operationId: "bad", expectedVersion: 1, action: "recheck" },
      { operationId: randomUUID(), expectedVersion: 0, action: "recheck" },
      { operationId: randomUUID(), expectedVersion: 1, action: "retry_with_risk" },
      { operationId: randomUUID(), expectedVersion: 1, action: "recheck", acceptDuplicateRisk: true },
      { operationId: randomUUID(), expectedVersion: 1, action: "confirm_received" },
    ]) await errorStatus(f.service.recover(d.id, request as never), 400);
    await errorStatus(f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version - 1, action: "recheck" }), 409);
  });

  test("오래된 결재 수신은 새 답/닫힘 판을 덮지 않고 delivery만 정정한다", async () => {
    const f = setup(); const decision = f.store.createDecision({ projectId: f.project.id, memberId: f.member.id, who: "직원", title: "질문" });
    f.store.answerDecision(decision.id, { note: "답" });
    const d = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "answer", text: "답", refType: "decision", refId: decision.id }); f.envelope([d]);
    f.store.setDecisionStatus(decision.id, "closed"); const closed = f.store.requireDecision(decision.id);
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] }); await f.service.tick();
    expect(f.store.requireDecision(decision.id)).toEqual(closed); expect(f.store.requireDelivery(d.id).status).toBe("delivered");
  });

  test("보관/세대 변경이 조회 도중 발생하면 옛 관측을 적용하지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => { f.store.patchProject(f.project.id, { archived: true }); return f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] }); };
    await f.service.tick(); expect(f.store.requireDelivery(d.id).status).toBe("held");
    expect(() => f.service.notices(f.project.id)).toThrow(ApiError);
    await errorStatus(f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "recheck" }), 404);
  });

  test("세션 기록을 아직 읽는 중인 확인은 '대표 확인 필요'로 넘어가는 시간에 세지 않고 곧 다시 본다", async () => {
    const f = setup(), d = f.enqueue(); f.envelope([d]);
    const scanning = (q: DeliveryProbe) => f.observation(q, { evidence: [{ source: "claude_log", verdict: "unknown", location: "none", code: "scan_pending", complete: false, checkedAt: new Date(f.now).toISOString() }] });
    f.inspect = async (_m, q) => scanning(q);
    for (let i = 0; i < 8; i++) { f.now += 30_000; await f.service.tick(); }
    expect(f.r(d.id)).toMatchObject({ phase: "checking", activeCheckMs: 0 });
    expect(Date.parse(f.r(d.id).nextCheckAt!) - f.now).toBe(1_000);
    // 다 읽고도 판단할 수 없으면 예전처럼 2분 뒤 대표에게 넘긴다.
    f.inspect = async (_m, q) => f.observation(q);
    for (let i = 0; i < 6; i++) { f.now += 30_000; await f.service.tick(); }
    expect(f.r(d.id).phase).toBe("needs_owner");
  });

  test("프로젝트 attention 빠른 집계는 일반 대기를 건너뛰고 실제 알림 집계와 일치한다", () => {
    const f = setup(), d = f.enqueue();
    const count = () => f.store.projectSummaries().find(p => p.id === f.project.id)!.needsCount;
    const noticeCount = () => {
      const notices = f.service.notices(f.project.id);
      return notices.unassigned.needsOwnerCount + notices.members.reduce((sum, member) => sum + member.needsOwnerCount, 0);
    };
    const previews = f.store.deliveryNoticePreviews.bind(f.store);
    f.store.deliveryNoticePreviews = () => { throw new Error("summary must not load previews"); };
    expect(count()).toBe(0);
    f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "needs_owner", reason: "log_missing" });
    expect(count()).toBe(1); expect(count()).toBe(noticeCount());
    f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "none", reason: null });
    expect(count()).toBe(0);
    // 전달의 createdAt 은 실제 시계로 찍힌다. setup 때 잡은 f.now 가 아니라 그 시각에서 잰다.
    f.store.detectDeliveryStalls(Date.parse(d.createdAt) + 120_001);
    expect(count()).toBe(1); expect(count()).toBe(noticeCount());
    // 펌프가 '일하는 중'으로 판정하면(E3) 이유가 붙은 대기라 알림 집계에서 빠진다.
    f.store.recordPumpVerdict(f.member.id, { code: "busy" });
    expect(count()).toBe(0); expect(count()).toBe(noticeCount());
    f.store.createMessage({ projectId: f.project.id, mine: true, kind: "나", body: "수신자 없는 실패", delivery: "failed" });
    expect(count()).toBe(1); expect(count()).toBe(noticeCount());
    f.store.deliveryNoticePreviews = previews;
  });

  test("500건 밖 virtual failed도 집계하며 수신자 null을 총괄에게 추측 배정하지 않는다", () => {
    const f = setup();
    const old = f.store.createMessage({ id: "old-가", projectId: f.project.id, mine: true, kind: "나", body: "a".repeat(200), targetMemberId: f.member.id, delivery: "failed" });
    f.store.createMessage({ id: "unassigned", projectId: f.project.id, mine: true, kind: "나", body: "누구에게", delivery: "failed" });
    for (let i = 0; i < 510; i++) f.store.createMessage({ projectId: f.project.id, kind: "진행", body: "tail" });
    const snapshots = f.events.length;
    const result = f.service.notices(f.project.id); expect(result.members[0]).toMatchObject({ unknownCount: 1, needsOwnerCount: 1 });
    expect(result.unassigned).toEqual({ undeliveredCount: 0, unknownCount: 1, needsOwnerCount: 1 });
    const item = f.service.memberNotices(f.member.id).items[0];
    expect(item).toMatchObject({ id: `message:${old.id}`, version: 0, deliveryId: null, allowedActions: ["dismiss"] }); expect(item.preview).toHaveLength(160);
    expect(f.calls).toHaveLength(0); expect(f.events).toHaveLength(snapshots);
    const actual = f.service.materializeLegacyMessage(old.id); expect(f.service.materializeLegacyMessage(old.id).id).toBe(actual.id);
    expect(f.r(actual.id).marker).toBeNull(); expect(f.r(actual.id).phase).toBe("checking");
    expect(f.service.memberNotices(f.member.id).items).toHaveLength(1);
    expect(() => f.service.materializeLegacyMessage("unassigned")).toThrow(ApiError);
  });

  test("같은 원본 판의 옛 확정 failed만 합치고 unknown과 새 operation은 독립이다", () => {
    const f = setup(); const m = f.store.createMessage({ projectId: f.project.id, mine: true, kind: "나", body: "원본", targetMemberId: f.member.id, delivery: "failed" });
    const make = () => f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "user_message", text: "원본", refType: "message", refId: m.id, sourceRevision: "same" });
    const old = make(); f.store.markFailed(old.id, "실패"); f.store.updateDeliveryRecovery(old.id, f.r(old.id).version, { phase: "needs_owner", reason: "retry_exhausted" });
    const unknown = make(); f.store.markHeld(unknown.id, "delivery_unknown"); f.service.beginRecovery(unknown.id);
    const success = make(); f.store.markDelivered(success.id); f.store.updateDeliveryRecovery(success.id, f.r(success.id).version, { phase: "resolved" });
    expect(f.service.memberNotices(f.member.id).items.map(x => x.id)).toEqual([unknown.id]);
  });

  test("상세 cursor는 BINARY keyset, 같은 시각/Unicode/경계 삭제에도 summary는 전체다", () => {
    const f = setup();
    for (const id of ["é", "z", "가", "a", "😀"]) f.store.createMessage({ id, at: "2026-01-01T00:00:00.000Z", projectId: f.project.id, mine: true, kind: "나", body: id, targetMemberId: f.member.id, delivery: "failed" });
    const seen: string[] = []; let before: string | undefined;
    do {
      const page = f.service.memberNotices(f.member.id, { limit: 2, before }); expect(page.summary.unknownCount).toBe(5);
      seen.push(...page.items.map(x => x.id)); before = page.nextBefore ?? undefined;
    } while (before);
    const expected = ["é", "z", "가", "a", "😀"].map(id => `message:${id}`).sort((a, b) => Buffer.compare(Buffer.from(b), Buffer.from(a)));
    expect(seen).toEqual(expected); expect(new Set(seen).size).toBe(5);
    const other = f.makeMember("other"); const cursor = f.service.memberNotices(f.member.id, { limit: 1 }).nextBefore!;
    expect(() => f.service.memberNotices(other.id, { before: cursor })).toThrow(ApiError);
    for (const limit of [0, -1, 101, 1.5, NaN]) expect(() => f.service.memberNotices(f.member.id, { limit })).toThrow(ApiError);
    for (const before of ["", "!", "e30", "e30="]) expect(() => f.service.memberNotices(f.member.id, { before })).toThrow(ApiError);
  });

  test("shutdown은 진행 조회를 기다리고 늦은 관측/후속 입력을 적용하지 않는다", async () => {
    const f = setup(); const d = f.enqueue(); f.envelope([d]); let release!: () => void;
    f.inspect = async (_m, q) => { await new Promise<void>(resolve => { release = resolve; }); return f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] }); };
    const tick = f.service.tick(); const closing = f.service.shutdown(); release(); await tick; await closing;
    expect(f.store.requireDelivery(d.id).status).toBe("held"); await f.service.tick(); expect(f.calls).toHaveLength(1); expect(f.writes).toHaveLength(0);
  });
});

test.each(["claude", "codex"] as const)("%s delivery recovery resolves provider ranks and subagent model", async cli => {
  const f = setup();
  f.store.patchMember(f.member.id, { cli });
  f.store.patchSettings({ ranks: { lead: { model: "sonnet", effort: "high" }, staff: { model: "haiku" } }, codexRanks: { lead: { model: "gpt-6-luna", effort: "low" }, staff: { model: "gpt-6.1-terra", effort: "minimal" } } });
  const d = f.enqueue(); f.envelope([d]);
  let observed: RunnerMember | undefined;
  f.inspect = async (m, q) => { observed = m; return f.observation(q); };
  await f.service.tick();
  expect(observed).toMatchObject(cli === "codex" ? { model: "gpt-6-luna", effort: "low", subagentModel: "gpt-6.1-terra" } : { model: "sonnet", effort: "high", subagentModel: "haiku" });
});


describe("확정 미기록은 불확실 복구와 분리", () => {
  test.each(["not_written", "rejected"] as const)("%s는 같은 delivery/marker의 일반 봉투로 다시 시도한다", effect => {
    const f = setup(), d = f.enqueue(), old = f.envelope([d]);
    f.service.recordResult(old.dispatchId, { ok: false, reason: "busy", retryable: true, deliveryEffect: effect });
    expect(f.r(d.id)).toMatchObject({ phase: "resolved", reason: "not_received" });
    expect(f.store.requireDelivery(d.id).status).toBe("queued");
    expect(f.service.fenced(f.member.id)).toBe(false);
    const next = f.service.prepareDispatch([d.id], old.identity, old.baseline);
    expect(next.dispatchId).not.toBe(old.dispatchId); expect(next.markers).toEqual(old.markers);
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("rejected");
    expect(f.calls).toHaveLength(0);
  });
  test("identity_changed needs_owner와 재시작도 rejected면 기록 조회 없이 닫는다", async () => {
    const f = setup(), d = f.enqueue(), old = f.envelope([d]);
    f.store.updateDispatch(old.dispatchId, "unknown", "rejected");
    f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "needs_owner", reason: "identity_changed", nextCheckAt: new Date(f.now + 60000).toISOString() });
    f.store.patchMember(f.member.id, { paneId: "new-terminal", sessionId: "new-native" });
    f.restart(); await f.service.tick();
    expect(f.r(d.id)).toMatchObject({ phase: "resolved", reason: "not_received" });
    expect(f.store.requireDelivery(d.id).status).toBe("queued"); expect(f.calls).toHaveLength(0);
    expect(f.service.fenced(f.member.id)).toBe(false);
  });
  test("연속 거절 5회도 대기 상태로 재시도하며 후속 전달 fence를 만들지 않는다", () => {
    const f = setup(), d = f.enqueue(); let old = f.envelope([d]);
    for (let i = 0; i < 5; i++) {
      f.service.recordResult(old.dispatchId, { ok: false, reason: "busy", retryable: true, deliveryEffect: "rejected" });
      f.restart();
      if (i < 4) old = f.service.prepareDispatch([d.id], old.identity, old.baseline);
    }
    expect(f.store.requireDelivery(d.id)).toMatchObject({ status: "held", holdReason: "input_busy" });
    expect(f.service.memberNotices(f.member.id).items[0]).toMatchObject({ phase: "waiting", allowedActions: ["recheck", "stop_retry"] });
    expect(f.service.memberNotices(f.member.id).items[0].note).toContain("입력칸");
    expect(f.store.getDeliveryRetry(d.id).nextAttemptAt).not.toBeNull();
    expect(f.service.fenced(f.member.id)).toBe(false);
    expect(f.service.prepareDispatch([d.id], old.identity, old.baseline)).toBeDefined();
  });
  test("부재 확정+다른 초안에는 사실을 안내하고 위험 동의 행동을 제공한다", async () => {
    const f = setup(), d = f.enqueue(); f.envelope([d]);
    f.inspect = async (_m, q) => { const x = f.observation(q); x.snapshot!.composer = "different";
      x.evidence = [{ source: "claude_log", verdict: "absent", complete: true, code: "complete_range_without_marker", location: "none", checkedAt: new Date(f.now).toISOString() },
        { source: "core_screen", verdict: "present", complete: true, code: "different", location: "composer", checkedAt: new Date(f.now).toISOString() }]; return x; };
    await f.service.tick(); f.now += 120000; await f.service.tick();
    const item = f.service.memberNotices(f.member.id).items[0];
    expect(item.allowedActions).toContain("retry_with_risk"); expect(item.note).toContain("입력칸에 다른 글");
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: item.version, action: "retry_with_risk", acceptDuplicateRisk: true });
    await f.service.tick(); expect(f.writes).toHaveLength(0); // A consent never bypasses an unresolved write/draft.
  });
});

test("same native resume can reconcile log receipt after generation change while preserving the old physical fence", async () => {
  const f = setup(), d = f.enqueue(), old = f.envelope([d]);
  // Reopen to the same native session but a different owned terminal/generation.
  f.store.patchMember(f.member.id, { paneId: "resumed-terminal", sessionId: old.identity.sessionId });
  f.inspect = async (_m, q) => {
    const x = f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] });
    x.snapshot!.identity = { ...q.identity, terminalId: "resumed-terminal" }; return x;
  };
  await f.service.tick();
  expect(f.store.requireDelivery(d.id).status).toBe("delivered");
  // 옛 터미널이 살아 있을 수 있는 동안(엔진이 사라졌다고 확정하지 않음)은 그 터미널에 한 쓰기의 보류가 그대로 남는다.
  expect(f.probes).toContain(old.identity.terminalId!);
  expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
  expect(f.service.fenced(f.member.id)).toBe(true); expect(f.writes).toHaveLength(0);
  // 옛 터미널의 사라짐이 확정되면 그 쓰기는 더 들어갈 곳이 없다: 보류가 풀린다.
  f.gone.add(old.identity.terminalId!);
  expect(f.service.settleGoneTerminal(f.member.id, old.identity.terminalId!)).toEqual({ received: [], requeued: [], undecided: [] });
  expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("accepted");
  expect(f.service.fenced(f.member.id)).toBe(false); expect(f.writes).toHaveLength(0);
});

test("different native session records identity_changed for owner review instead of silently skipping checks", async () => {
  const f = setup(), d = f.enqueue(); f.envelope([d]);
  f.store.patchMember(f.member.id, { paneId: "other", sessionId: "other" });
  f.inspect = async (_m, q) => f.observation(q, { snapshot: null, evidence: [{ source: "transport", verdict: "unknown", location: "none", complete: false, code: "identity_changed", checkedAt: new Date(f.now).toISOString() }] });
  await f.service.tick(); f.now += 120000; await f.service.tick();
  expect(f.r(d.id)).toMatchObject({ phase: "needs_owner", reason: "identity_changed" });
  expect(f.service.memberNotices(f.member.id).items[0].note).toContain("세션이 다시 열려");
  expect(f.writes).toHaveLength(0);
  // 옛 터미널의 사라짐이 확정돼도 다른 대화(세션이 바뀜)의 기록으로는 판정하지 않는다: 스스로 다시 넣지 않고 대표 확인으로 남는다.
  const old = f.store.listDispatches(f.member.id)[0]!;
  f.gone.add(old.identity.terminalId!);
  f.inspectGone = (_m, q) => ({ ...f.observation(q, { snapshot: null }), evidence: [{ source: "claude_log", verdict: "unknown", location: "none", complete: false, code: "identity_changed", checkedAt: new Date(f.now).toISOString() }] });
  f.now += 60_000; await f.service.tick();
  expect(f.goneReads).toEqual([old.dispatchId]);
  expect(f.r(d.id)).toMatchObject({ phase: "needs_owner", reason: "identity_changed" });
  expect(f.store.requireDelivery(d.id)).toMatchObject({ status: "held", holdReason: "delivery_unknown" });
  expect(f.service.memberNotices(f.member.id).items[0].allowedActions).toEqual(["recheck", "stop_retry"]);
  expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
});

describe("봉투가 묶인 터미널이 바뀐 뒤", () => {
  /** 받았는지 모르는 봉투를 남기고, 같은 대화를 다른 터미널로 다시 연 모양을 만든다. */
  function reopened() {
    const f = setup(), d = f.enqueue(), old = f.envelope([d]);
    f.store.patchMember(f.member.id, { paneId: "reopened-terminal" });
    return { f, d, old, terminal: old.identity.terminalId! };
  }

  test("옛 터미널이 살아 있을 수 있는 동안은 기록에 없어도 다시 넣지 않는다(엔진이 사라졌다고 확정하지 않음)", async () => {
    const { f, d, old, terminal } = reopened();
    // 지금 터미널의 관측: 기록 범위를 끝까지 읽었고 표지가 없으며 입력칸도 비었다. 그래도 봉투는 다른 터미널의 것이다.
    f.inspect = async (_m, q) => { const x = f.absent(q); x.snapshot!.identity = { ...q.identity, terminalId: "reopened-terminal" }; return x; };
    for (let i = 0; i < 8; i++) { await f.service.tick(); f.now += 60_000; }
    expect(f.probes.length).toBeGreaterThan(0); expect(new Set(f.probes)).toEqual(new Set([terminal]));
    expect(f.goneReads).toHaveLength(0);
    expect(f.r(d.id)).toMatchObject({ phase: "needs_owner", reason: "session_lost" });
    expect(f.store.requireDelivery(d.id)).toMatchObject({ status: "held", holdReason: "delivery_unknown" });
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
    expect(f.service.fenced(f.member.id)).toBe(true);
    expect(f.writes).toHaveLength(0);
    // 대표의 중복 위험 동의 재전송도 이때는 다른 터미널에 넣지 않는다.
    expect(f.service.memberNotices(f.member.id).items[0].allowedActions).toEqual(["recheck", "stop_retry"]);
  });

  test("옛 터미널의 사라짐이 확정되고 기록에 수신 표지가 있으면 전달됨으로 확정한다", async () => {
    const { f, d, old, terminal } = reopened();
    f.gone.add(terminal); f.inspectGone = (_m, q) => f.goneReceived(q);
    await f.service.tick();
    expect(f.store.requireDelivery(d.id).status).toBe("delivered");
    expect(f.r(d.id)).toMatchObject({ phase: "resolved" });
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("accepted");
    expect(f.service.fenced(f.member.id)).toBe(false);
    expect(f.calls).toHaveLength(0); expect(f.writes).toHaveLength(0);
  });

  test("옛 터미널의 사라짐이 확정되고 판정 범위를 끝까지 읽어 표지가 없으면, 봉투를 거절로 닫고 새 봉투로 다시 넣게 대기열로 돌린다", async () => {
    const { f, d, old, terminal } = reopened();
    f.gone.add(terminal); f.inspectGone = (_m, q) => f.goneAbsent(q);
    await f.service.tick();
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("rejected");
    expect(f.r(d.id)).toMatchObject({ phase: "resolved", reason: "not_received", autoAttempts: 1 });
    expect(f.store.requireDelivery(d.id).status).toBe("queued");
    expect(f.service.fenced(f.member.id)).toBe(false);
    // 옛 터미널에는 아무것도 쓰지 않는다. 다음 전달이 지금 터미널의 새 봉투를 만든다.
    expect(f.calls).toHaveLength(0); expect(f.writes).toHaveLength(0);
    const next = f.service.prepareDispatch([d.id], { ...old.identity, terminalId: "reopened-terminal" }, old.baseline);
    expect(next.dispatchId).not.toBe(old.dispatchId); expect(next.markers).toEqual(old.markers);
    expect(f.store.listActivity(f.member.id).map(a => a.text)).toEqual([expect.stringContaining("세션 기록에 받은 흔적이 없습니다")]);
  });

  test("사라짐이 확정돼도 기록을 끝까지 읽지 못하면 대표에게 묻고, 중복 위험 동의 재전송은 지금 터미널의 새 봉투로 나간다", async () => {
    const { f, d, old, terminal } = reopened();
    f.gone.add(terminal); // inspectGone 기본값: 기록을 끝까지 읽지 못함(partial_log)
    await f.service.tick();
    expect(f.r(d.id)).toMatchObject({ phase: "needs_owner", reason: "log_incomplete" });
    expect(f.store.requireDelivery(d.id)).toMatchObject({ status: "held", holdReason: "delivery_unknown" });
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
    expect(f.service.fenced(f.member.id)).toBe(true);
    const item = f.service.memberNotices(f.member.id).items[0];
    expect(item.allowedActions).toEqual(["recheck", "retry_with_risk", "stop_retry"]);
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: item.version, action: "retry_with_risk", acceptDuplicateRisk: true });
    await f.service.tick();
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("rejected");
    expect(f.store.requireDelivery(d.id).status).toBe("queued");
    expect(f.r(d.id)).toMatchObject({ phase: "resolved", reason: "not_received" });
    expect(f.store.getDeliveryRetry(d.id).retryReason).toBeNull();
    expect(f.service.fenced(f.member.id)).toBe(false);
    expect(f.writes).toHaveLength(0);
  });

  test("이미 대표에게 묻고 있던 전달은 사라짐이 확정되고 기록에 없어도 스스로 다시 넣지 않고, 중복 위험 동의를 연다", async () => {
    const { f, d, old, terminal } = reopened();
    f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "needs_owner", reason: "session_lost", nextCheckAt: new Date(f.now).toISOString() });
    f.gone.add(terminal); f.inspectGone = (_m, q) => f.goneAbsent(q);
    await f.service.tick();
    expect(f.r(d.id)).toMatchObject({ phase: "needs_owner", reason: "complete_range_without_marker" });
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
    expect(f.store.requireDelivery(d.id).status).toBe("held");
    expect(f.service.memberNotices(f.member.id).items[0].allowedActions).toEqual(["recheck", "retry_with_risk", "stop_retry"]);
  });

  test("이 프로세스의 전송 호출이 아직 돌고 있는 봉투는 호출이 끝난 뒤에 판정한다", async () => {
    const { f, d, old, terminal } = reopened();
    f.gone.add(terminal); f.inspectGone = (_m, q) => f.goneAbsent(q); f.writing = true;
    expect(f.service.settleGoneTerminal(f.member.id, terminal)).toEqual({ received: [], requeued: [], undecided: [d.id] });
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
    expect(f.goneReads).toHaveLength(0);
    f.writing = false;
    expect(f.service.settleGoneTerminal(f.member.id, terminal)).toEqual({ received: [], requeued: [d.id], undecided: [] });
  });

  test("잠든 팀장의 봉투는 사라짐이 확정돼도 건드리지 않는다(깨어난 뒤에 판정한다)", async () => {
    const { f, d, old, terminal } = reopened();
    f.store.patchMember(f.member.id, { status: "asleep", paneId: null });
    f.gone.add(terminal); f.inspectGone = (_m, q) => f.goneAbsent(q);
    await f.service.tick();
    expect(f.service.settleGoneTerminal(f.member.id, terminal)).toEqual({ received: [], requeued: [], undecided: [] });
    expect(f.store.getDispatch(old.dispatchId)!.transportState).toBe("unknown");
    expect(f.store.requireDelivery(d.id).status).toBe("held");
    expect(f.goneReads).toHaveLength(0);
  });
});


describe("미전달 항목의 수동 제어와 일회성 정리", () => {
  test("stalled가 아니어도 queued와 rejected의 recheck·stop_retry는 409 없이 동작한다", async () => {
    const f = setup(), d = f.enqueue();
    let calls = 0; f.store.setDeliveryHooks({ recheck: () => { calls++; } });
    expect(f.service.memberNotices(f.member.id).items[0].allowedActions).toEqual(["recheck", "stop_retry"]);
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "recheck" });
    expect(calls).toBe(1);
    f.envelope([d], "not_written");
    await f.service.recover(d.id, { operationId: randomUUID(), expectedVersion: f.r(d.id).version, action: "stop_retry" });
    expect(f.r(d.id).phase).toBe("stopped");
    expect(f.store.requireDelivery(d.id).status).toBe("failed");
  });
  test("5회 이후 백오프는 30초·1분·2분·5분 상한이며 재시작 후에도 다시 보낼 수 있다", () => {
    const f = setup(), d = f.enqueue();
    for (let i = 1; i <= 10; i++) {
      f.envelope([f.store.requireDelivery(d.id)], "not_written");
      f.restart();
      expect(f.service.fenced(f.member.id)).toBe(false);
      if (i >= 5) expect(Date.parse(f.store.getDeliveryRetry(d.id).nextAttemptAt!) - f.now).toBe([30000, 60000, 120000, 300000][Math.min(i - 5, 3)]!);
    }
  });
  test("rejected_limit 옛 답은 살리고 한 시간 지난 지시는 needs_owner로 두며 정리는 멱등", async () => {
    const f = setup(), instruction = f.enqueue();
    const answer = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "answer", text: "대표 답" });
    for (const d of [instruction, answer]) {
      f.store.markHeld(d.id, "input_busy"); f.store.patchDeliveryRetry(d.id, { retryReason: "rejected_limit" });
      f.db.query("UPDATE deliveries SET created_at = ? WHERE id = ?").run(new Date(f.now - 7_200_000).toISOString(), d.id);
    }
    f.store.repairRejectedLimit(f.now);
    expect(f.r(instruction.id)).toMatchObject({ phase: "needs_owner", reason: "stale_instruction" });
    expect(f.store.requireDelivery(answer.id).status).toBe("queued");
    const version = f.r(instruction.id).version;
    f.store.repairRejectedLimit(f.now); expect(f.r(instruction.id).version).toBe(version);
    await f.service.recover(instruction.id, { operationId: randomUUID(), expectedVersion: version, action: "recheck" });
    expect(f.r(instruction.id).phase).toBe("none");
  });
  test("withdraw는 총괄 자신의 지시만 허용하며 쓰기 시작 뒤에는 거부한다", () => {
    const f = setup();
    const actor = f.store.createMember({ projectId: f.project.id, handle: "lead", name: "총괄", kind: "conductor" });
    const other = f.store.createMember({ projectId: f.project.id, handle: "other-lead", name: "다른 총괄", kind: "conductor" });
    const d = f.enqueue(); f.store.setDeliveryAuthor(d.id, actor.id);
    expect(() => f.store.withdrawInstruction(d.id, other)).toThrow();
    expect(() => f.store.withdrawInstruction(d.id, f.member)).toThrow();
    f.store.withdrawInstruction(d.id, actor);
    expect(f.r(d.id).phase).toBe("stopped"); expect(f.store.requireDelivery(d.id).status).toBe("failed");
    const written = f.enqueue(); f.store.setDeliveryAuthor(written.id, actor.id); const envelope = f.envelope([written]);
    expect(() => f.store.withdrawInstruction(written.id, actor)).toThrow();
    expect(f.store.getDispatch(envelope.dispatchId)?.transportState).toBe("unknown");
    const answer = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "answer", text: "답" }); f.store.setDeliveryAuthor(answer.id, actor.id);
    expect(() => f.store.withdrawInstruction(answer.id, actor)).toThrow();
  });
});

describe("0.2.7 D1-7 '표시를 바로잡았습니다' 활동", () => {
  test("넣는 중(delivering)의 평소 수신 확정은 활동을 남기지 않는다. 확인 중(held)이던 것이 받은 것으로 확인되면 한 번 남긴다", async () => {
    const f = setup();
    const a = f.enqueue();
    const dispatch = f.service.prepareDispatch([a.id], { terminalId: f.member.paneId, sessionId: f.member.sessionId, sessionGeneration: f.store.memberRevisions(f.member.id).sessionGeneration, process: null },
      { serverEpoch: "test-epoch", turn: 0, inputEpoch: 0, logs: [], capturedAt: new Date(f.now).toISOString() });
    // 펌프(orchestrator sendEnvelope)는 쓰기 직전에 넣는 중으로 둔다.
    f.store.setDeliveryStatus(a.id, "delivering", { attempt: true });
    f.service.recordResult(dispatch.dispatchId, { ok: true, started: true, receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date(f.now).toISOString(), source: "transport" } });
    expect(f.store.requireDelivery(a.id).status).toBe("delivered");
    expect(f.r(a.id).phase).toBe("resolved");
    expect(f.store.listActivity(f.member.id)).toEqual([]);
    // 결과를 모른 채 확인 중으로 보이던 것은 진짜 정정이다.
    const b = f.enqueue();
    f.envelope([b]);
    expect(f.store.requireDelivery(b.id).status).toBe("held");
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [b.id], quiescence: "settled" });
    await f.service.tick();
    expect(f.store.requireDelivery(b.id).status).toBe("delivered");
    expect(f.store.listActivity(f.member.id).map(item => item.text)).toEqual([`전달 기록에서 수신을 확인해 표시를 바로잡았습니다 (${b.id})`]);
  });
});

describe("0.4.0 하던 턴에 훅으로 준 봉투", () => {
  /** 훅으로 준 봉투(interject.ts claimInterject 와 같은 순서). */
  function given(f: ReturnType<typeof setup>, ds: Delivery[]): DeliveryDispatch {
    const dispatch = f.service.prepareDispatch(ds.map(d => d.id), { terminalId: f.member.paneId, sessionId: f.member.sessionId, sessionGeneration: f.store.memberRevisions(f.member.id).sessionGeneration, process: null },
      { serverEpoch: "test-epoch", turn: 0, inputEpoch: 0, logs: [], capturedAt: new Date(f.now).toISOString() }, "[IAMCEO 중간 전달 abcd2345]", "hook");
    f.store.updateDispatch(dispatch.dispatchId, "prepared", "write_started");
    for (const d of ds) { f.store.setDeliveryStatus(d.id, "delivering", { attempt: true }); f.store.updateDeliveryRecovery(d.id, f.r(d.id).version, { phase: "checking", reason: "inflight_unsettled", nextCheckAt: new Date(f.now + 1000).toISOString() }); }
    return f.store.getDispatch(dispatch.dispatchId)!;
  }
  type F = ReturnType<typeof setup>;
  const log = (f: F, q: DeliveryProbe, status: "idle" | "working", patch: Record<string, unknown> = {}) => {
    const value = f.observation(q, { finding: "not_received", quiescence: "settled", evidence: [{ source: "claude_log", verdict: "absent", location: "none", code: "complete_range_without_marker", complete: true, checkedAt: new Date(f.now).toISOString(), ...patch }] });
    value.snapshot!.status = status;
    return value;
  };
  const state = (f: F, d: DeliveryDispatch) => f.store.getDispatch(d.dispatchId)!.transportState;

  test("네 가지(턴 끝·훅 닫힘·빈틈없이 읽음·표지 없음)를 모두 볼 때만 줄로 돌린다", async () => {
    const f = setup(), d = f.enqueue(), dispatch = given(f, [d]);
    expect(f.store.getDispatch(dispatch.dispatchId)!.channel).toBe("hook");
    f.inspect = async (_m, q) => log(f, q, "working");
    for (let i = 0; i < 12; i++) await f.due(d.id); // 오래 일하는 중: 몇 분이 지나도 묻지도 다시 보내지도 않는다
    expect(state(f, dispatch)).toBe("write_started");
    expect(["checking", "waiting"]).toContain(f.r(d.id).phase);
    f.inspect = async (_m, q) => log(f, q, "idle", { verdict: "unknown", complete: false, code: "partial_log" });
    await f.due(d.id);
    expect(state(f, dispatch)).toBe("write_started");
    f.inspect = async (_m, q) => log(f, q, "idle");
    await f.due(d.id);
    expect(state(f, dispatch)).toBe("rejected");
    expect(f.store.requireDelivery(d.id).status).toBe("queued");
    expect(f.writes).toEqual([]); // 터미널에 그 봉투를 다시 쓰지 않는다
  });
  test("훅이 아직 끝나지 않았을 수 있으면 턴이 끝났어도 기다린다", async () => {
    const f = setup(), d = f.enqueue(), dispatch = given(f, [d]), at = f.now;
    f.inspect = async (_m, q) => log(f, q, "idle");
    while (f.now - at < 11_000 && Date.parse(f.r(d.id).nextCheckAt!) - at < 12_000) { await f.due(d.id); expect(state(f, dispatch)).toBe("write_started"); }
    await f.due(d.id);
    expect(state(f, dispatch)).toBe("rejected");
  });
  test("기록을 끝내 읽지 못하면 대표에게 묻고, 그 뒤에 '없음'이 보여도 스스로 다시 넣지 않는다", async () => {
    const f = setup(), d = f.enqueue(), dispatch = given(f, [d]);
    f.inspect = async (_m, q) => log(f, q, "idle", { verdict: "unknown", complete: false, code: "partial_log" });
    for (let i = 0; i < 40 && f.r(d.id).phase !== "needs_owner"; i++) await f.due(d.id);
    expect(f.r(d.id).phase).toBe("needs_owner");
    f.inspect = async (_m, q) => log(f, q, "idle");
    await f.due(d.id);
    expect(state(f, dispatch)).toBe("write_started");
    expect(f.store.requireDelivery(d.id).status).toBe("held");
    // 뒤늦게 받은 것이 보이면 그때 닫는다.
    f.inspect = async (_m, q) => f.observation(q, { finding: "received", receivedDeliveryIds: [d.id] });
    await f.due(d.id);
    expect(f.store.requireDelivery(d.id).status).toBe("delivered");
    expect(state(f, dispatch)).toBe("accepted");
  });
  test("한 봉투의 글 하나만 받은 것으로 보이면 통째로 그대로 둔다", async () => {
    const f = setup(), a = f.enqueue(), b = f.enqueue(), dispatch = given(f, [a, b]);
    f.inspect = async (_m, q) => ({ ...log(f, q, "idle"), receivedDeliveryIds: [a.id] });
    for (let i = 0; i < 20; i++) await f.due(b.id);
    expect(state(f, dispatch)).toBe("write_started");
    expect(f.store.listPending(f.member.id).filter(x => x.status === "queued")).toEqual([]);
  });
});
