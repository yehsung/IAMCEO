// 0.5.0 다지기: 백업에서 되살린 홈. 못 보냈거나 실패한 옛 전달이 있어도 새 글은 나가고, 옛 글은 스스로 나가지 않으며, 대표가 보고 고를 수 있다.
// 진짜 백업·복원·조정·재개 + 진짜 CoreRunner(가짜 엔진 소켓). 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup } from "../server/backup.ts";
import { reconcileRestoredHome, restoreBackup, resumeRestoredHome } from "../server/restore.ts";
import { ScheduleRunner } from "../server/schedule-runs.ts";
import { schedules } from "../server/schedules.ts";
import type { Store } from "../server/store.ts";
import { coreSetup, type CoreEnv } from "./fixtures/core-harness.ts";

const SLOW = 60_000;
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const until = async (cond: () => boolean, label: string, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${label} 시간 초과`); await Bun.sleep(10); }
};

type Seeded = { memberId: string; failed: string; queued: string; cut: string; passive: string };
async function original(seed: (t: CoreEnv) => Promise<void> | void, secretary = false) {
  const t = await coreSetup({ secretaryAlways: secretary });
  await seed(t);
  await t.stopServer();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-v050-restore-")));
  cleanups.push(() => { rmSync(root, { recursive: true, force: true }); rmSync(t.home, { recursive: true, force: true }); }, () => t.core.stop());
  return { t, root };
}
/** 백업 → 복원 → 조정 → 재개까지 한 새 홈. */
function restored(from: { t: CoreEnv; root: string }, mode: "same-host" | "clone" = "same-host") {
  const snapshot = createBackup({ home: from.t.home, backupDir: join(from.root, "backups") });
  const home = join(from.root, "new-home");
  restoreBackup({ snapshotDir: snapshot.directory, destinationHome: home, mode });
  reconcileRestoredHome(home);
  return { home, resumed: resumeRestoredHome(home) };
}
async function reopen(home: string, projectId: string, secretary = false) {
  const t = await coreSetup({ home, projectId, secretaryAlways: secretary });
  cleanups.push(() => t.core.stop(), () => t.stopServer());
  return t;
}
/** 받는 이 앞에 옛 실패·줄에 선 글·넣다 만 글·안내 글을 하나씩 둔다. */
function seedOld(store: Store, projectId: string, memberId: string): Seeded {
  const mine = (body: string, delivery: "failed" | "queued" | "delivered") => store.createMessage({ projectId, mine: true, who: "대표", kind: "나", body, delivery });
  const put = (body: string, status: "failed" | "queued" | "delivered") => {
    const m = mine(body, status);
    return store.enqueue({ projectId, memberId, kind: "user_message", text: `[대표]\n(옛 줄) ${body}`, refType: "message", refId: m.id, wake: true, status: status === "delivered" ? "queued" : status } as never).id;
  };
  return { memberId, failed: put("석 달 전에 실패한 글", "failed"), queued: put("백업 때 줄에 있던 글", "queued"), cut: put("넣다 만 글", "queued"),
    passive: store.enqueue({ projectId, memberId, kind: "system", text: "[시스템] 옛 안내", wake: false }).id };
}
const texts = (t: CoreEnv) => t.turns().map(turn => turn.prompt);

describe("옛 전달이 있는 백업", () => {
  test.each([["총괄", false], ["비서", true]] as const)("%s에게 새 글 하나가 나가고 옛 글은 스스로 나가지 않는다. 대표가 다시 보내거나 그만둘 수 있다", async (_who, secretary) => {
    let old!: Seeded, projectId = "";
    const from = await original(async t => {
      projectId = t.project.id;
      await t.orch.startConductor(projectId);
      await until(() => t.store.listMembers(projectId).every(m => m.status === "idle"), "다 쉼");
      const receiver = t.store.getOwnerFacing(projectId)!;
      expect(receiver.kind).toBe(secretary ? "secretary" : "conductor");
      t.store.patchProject(projectId, { runnerEnabled: false });
      old = seedOld(t.store, projectId, receiver.id);
      t.store.patchProject(projectId, { runnerEnabled: true });
      // 넣다가 서버가 꺼진 글: 봉투는 쓰기를 시작했고 결과를 모른다.
      const m = t.store.requireMember(receiver.id), generation = t.store.memberRevisions(m.id).sessionGeneration;
      t.orch.deliveryRecovery.prepareDispatch([old.cut], { terminalId: m.paneId, sessionId: m.sessionId, sessionGeneration: generation, process: null } as never,
        { serverEpoch: "옛 서버", turn: null, inputEpoch: null, capturedAt: new Date().toISOString(), logs: [] });
      const dispatch = t.store.latestDispatchFor(m.id, old.cut)!;
      t.store.updateDispatch(dispatch.dispatchId, dispatch.transportState, "write_started");
    }, secretary);
    const { home } = restored(from);
    const t = await reopen(home, projectId, secretary);
    // 줄에는 아무것도 없다: 재우기도 '깨우는 대기'로 막히지 않는다.
    expect(t.store.listPending(old.memberId).filter(d => [old.queued, old.cut, old.failed, old.passive].includes(d.id))).toEqual([]);
    const said = await t.orch.sendUserMessage(projectId, { text: "새로 보낸 글" });
    await until(() => texts(t).some(x => x.includes("새로 보낸 글")), "새 글이 나감");
    await until(() => t.store.requireMessage(said.id).delivery === "delivered", "새 글 전달");
    expect(texts(t).filter(x => /\(옛 줄\)|옛 안내/.test(x))).toEqual([]);

    // 끝난 실패는 실패 그대로이고 다시 묻지 않는다. 줄에 있던 글과 넣다 만 글은 대표에게 보인다.
    expect(t.store.requireDelivery(old.failed).status).toBe("failed");
    const items = t.orch.deliveryRecovery.memberNotices(old.memberId).items.filter(item => item.phase === "needs_owner");
    expect(items.map(item => item.deliveryId).sort()).toEqual([old.queued, old.cut].sort());
    for (const item of items) {
      expect(item).toMatchObject({ phase: "needs_owner", allowedActions: ["retry_with_risk", "stop_retry"] });
      expect(item.note).toContain("백업에서 되살린 글");
    }
    expect(t.store.projectSummaries().find(p => p.id === projectId)).toMatchObject({ needsCount: 2 });
    const act = (id: string, action: "retry_with_risk" | "stop_retry") => t.orch.deliveryRecovery.recover(id, { operationId: randomUUID(), expectedVersion: items.find(i => i.deliveryId === id)!.version,
      action, ...(action === "retry_with_risk" ? { acceptDuplicateRisk: true } : {}) } as never);
    expect(await act(old.queued, "stop_retry")).toMatchObject({ outcome: "stopped" });
    expect(t.store.requireMessage(t.store.requireDelivery(old.queued).refId!).delivery).toBe("failed");
    expect(await act(old.cut, "retry_with_risk")).toMatchObject({ outcome: "retry_scheduled" });
    await until(() => texts(t).some(x => x.includes("(옛 줄) 넣다 만 글")), "다시 보낸 글이 나감");
    await until(() => t.store.requireDelivery(old.cut).status === "delivered", "다시 보낸 글 전달");
    expect(texts(t).filter(x => x.includes("(옛 줄) 백업"))).toEqual([]);
    expect(t.orch.deliveryRecovery.memberNotices(old.memberId).items.filter(item => item.phase === "needs_owner")).toEqual([]);
  }, SLOW);

  test("거둔 지시의 까닭은 되살려도 남고, 격리한 글은 '늦어진다'고 알리지 않는다", async () => {
    let old!: Seeded, projectId = "", withdrawn = "";
    const hours = 3 * 3_600_000;
    const from = await original(async t => {
      projectId = t.project.id;
      const lead = await t.orch.startConductor(projectId);
      await until(() => t.store.listMembers(projectId).every(m => m.status === "idle"), "다 쉼");
      t.store.patchProject(projectId, { runnerEnabled: false });
      old = seedOld(t.store, projectId, lead.id);
      withdrawn = t.store.enqueue({ projectId, memberId: lead.id, kind: "instruction", text: "[총괄 지시] 거둘 일", wake: true }).id;
      expect(t.store.withdrawQueued(withdrawn, "요청이 취소됨")).toBe(true);
      expect(t.store.getDeliveryRecovery(withdrawn)).toMatchObject({ phase: "stopped", reason: "withdrawn" });
      t.store.patchProject(projectId, { runnerEnabled: true });
    });
    const { home } = restored(from);
    const t = await coreSetup({ home, projectId, live: false });
    cleanups.push(() => t.core.stop(), () => t.stopServer());
    expect(t.store.requireDelivery(withdrawn).status).toBe("failed");
    expect(t.store.getDeliveryRecovery(withdrawn)).toMatchObject({ phase: "stopped", reason: "withdrawn" });
    expect(t.store.getDeliveryRecovery(old.failed)).toMatchObject({ phase: "stopped" });

    expect(t.store.requireDelivery(old.queued)).toMatchObject({ status: "held", holdReason: "delivery_unknown", lastError: "restore_reconciliation_required" });
    const late = () => t.store.listDelayedDeliveries(Date.now() + hours).map(d => d.id);
    expect(late()).toEqual([]);
    // 그 뒤에 온 글은 예전처럼 늦어지면 알린다.
    const fresh = t.store.enqueue({ projectId, memberId: old.memberId, kind: "user_message", text: "[대표]\n새 글", wake: true }).id;
    expect(late()).toEqual([fresh]);
  }, SLOW);
});

describe("예약", () => {
  const daily = (store: Store, projectId: string, memberId: string) => {
    const said = store.createMessage({ projectId, mine: true, who: "대표", kind: "나", body: "매일 9시에 보고서를 써 줘" });
    return schedules(store).insert({ projectId, title: "보고서", quote: said.body, sourceIds: [said.id], when: { repeat: "daily", time: "09:00" }, timeZone: "Asia/Seoul", createKey: randomUUID(), createdBy: memberId }).id;
  };

  test.each(["failed", "queued"] as const)("되풀이 예약의 마지막 글이 %s 로 남은 백업을 되살려도 다음 차례가 돈다", async (status) => {
    let id = "", projectId = "";
    const from = await original(async t => {
      projectId = t.project.id;
      const lead = await t.orch.startConductor(projectId);
      id = daily(t.store, projectId, lead.id);
      const last = t.store.createMessage({ projectId, mine: true, who: "대표", kind: "나", body: "매일 9시에 보고서를 써 줘", delivery: status });
      t.store.patchProject(projectId, { runnerEnabled: false });
      t.store.enqueue({ projectId, memberId: lead.id, kind: "user_message", text: "보고서", refType: "message", refId: last.id, wake: true, status } as never);
      t.store.patchProject(projectId, { runnerEnabled: true });
      schedules(t.store).record(schedules(t.store).get(id), Date.now() - 86_400_000, "sent", last.id);
    }, true);
    const { home, resumed } = restored(from);
    expect(resumed.pausedSchedules).toBeUndefined();
    const t = await coreSetup({ home, projectId, live: false, secretaryAlways: true });
    cleanups.push(() => t.core.stop(), () => t.stopServer());
    expect(schedules(t.store).get(id).state).toBe("active");
    const due = Date.parse(schedules(t.store).get(id).nextAt!);
    schedules(t.store).now = () => due + 1_000;
    const sent: string[] = [];
    await new ScheduleRunner({ store: t.store, paused: () => false, pump: async () => {}, send: async (_p, req, record) => {
      const m = t.store.createMessage({ projectId, mine: true, who: "대표", kind: "나", body: req.text! }); sent.push(m.id); record(m.id); } }).tick();
    expect(sent).toHaveLength(1);
  }, SLOW);

  test("복제본은 켜진 예약을 멈춰 두고 몇 개인지 알린다. 원본과 같은 곳 복원은 그대로다", async () => {
    let id = "", projectId = "";
    const from = await original(async t => {
      projectId = t.project.id;
      id = daily(t.store, projectId, (await t.orch.startConductor(projectId)).id);
    }, true);
    const { home, resumed } = restored(from, "clone");
    expect(resumed.pausedSchedules).toBe(1);
    const t = await coreSetup({ home, projectId, live: false, secretaryAlways: true });
    cleanups.push(() => t.core.stop(), () => t.stopServer());
    const paused = schedules(t.store).get(id);
    expect(paused).toMatchObject({ state: "paused" });
    expect(paused.nextAt).not.toBeNull();
    // 앱에서 다시 켤 수 있다.
    expect(schedules(t.store).change(id, { expectedRevision: paused.revision, state: "active" }).schedule.state).toBe("active");
  }, SLOW);
});
