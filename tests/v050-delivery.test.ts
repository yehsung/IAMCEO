// 0.5.0 다지기: 끊긴 일을 이어 갈 때의 전달. 가짜 실행기 + 진짜 저장소·펌프(tests/secretary-fixture.ts). 시험 글은 지어낸 것이다.
// - 이어가기 글이 혼자 나간 턴이 두고 간 안내 글은 '전달 확인 필요'가 아니다(장애·한도·재시작·비서 준비 턴).
// - 재운 팀장은 장애 복구나 실행 켜기가 스스로 깨우지 않는다.
// - 팀장의 실행이 끊긴 알림은 쉬는 총괄에게 바로 간다.
import { describe, expect, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { API_RESUME_TEXT, USAGE_RESUME_TEXT } from "../server/api-outage.ts";
import { RESTART_RESUME_TEXT } from "../server/restart-wake.ts";
import { secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
type T = Pick<Awaited<ReturnType<typeof started>>, "orch" | "store" | "runner" | "project">;
const team = async () => {
  const t = await started();
  const worker = await withWorker(t as never);
  if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
  await until(() => !t.runner.isBusy(worker.id) && t.store.requireMember(worker.id).status === "idle", "팀장 쉼");
  return { ...t, worker };
};
/** 연결 탐침 없이 열린 장애를 닫는다(탐침이 두 번 성공한 때와 같은 길). */
const closeOutage = (t: T, ids: string[]) => {
  const recovery = t.orch.apiRecovery, o = recovery["state"].outage!;
  recovery["transaction"](() => recovery["closeOutage"](o));
  for (const id of ids) void t.orch.pump(id);
};
const notice = (t: T, member: Member, text = "[시스템] 알아 둘 것이 있습니다.") => t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "system", text, wake: false });
/** 그 글이 혼자 나간 턴이 시작되고 끝날 때까지. */
async function aloneTurn(t: T, member: Member, text: string) {
  await until(() => t.runner.textsTo(member.id).some(x => x.startsWith(text)), "이어가기 글이 나감");
  const run = () => t.store.listPendingExecutions().find(r => r.memberId === member.id);
  await until(() => !!run()?.inputReceivedAt, "들어감");
  await until(() => { t.runner.cb({ type: "activity", memberId: member.id, kind: "text", text: "네" }); return !!run()?.startedAt; }, "턴 시작");
  // 보고하고 끝내 보고 보완 턴이 섞이지 않게 한다.
  if (member.kind === "worker") await t.orch.recordPost(t.store.requireMember(member.id), { kind: "완료", title: "끝냈습니다" });
  t.runner.end(member.id);
  await until(() => !t.runner.isBusy(member.id) && !run(), "턴 끝");
}
async function notStalled(t: T, id: string) {
  const kept = () => t.store.getDelivery(id)!;
  await until(() => t.store.deliveryWait(kept()).waitReason !== "receipt_check", "수신 확인 끝");
  expect(t.store.deliveryWait(kept()).waitReason).toBe("next_turn");
  for (const minutes of [2, 5, 60]) t.store.detectDeliveryStalls(Date.now() + minutes * 60_000);
  expect(t.store.listMessages(t.project.id).some(m => m.id.startsWith(`msg_delivery_stalled_${id}`))).toBe(false);
}

describe("이어가기 글이 혼자 나간 턴이 두고 간 안내 글", () => {
  test("인터넷 장애 뒤", async () => {
    const t = await team();
    t.orch.apiRecovery.networkFailure(t.store.requireMember(t.worker.id));
    const kept = notice(t, t.worker);
    closeOutage(t, [t.worker.id]);
    await aloneTurn(t, t.worker, API_RESUME_TEXT);
    expect(t.runner.textsTo(t.worker.id).some(x => x.includes("알아 둘 것이"))).toBe(false);
    await notStalled(t, kept.id);
    // 다음에 깨우는 글과 함께 간다.
    await t.orch.assign(t.project.id, t.worker.handle, { text: "다음 일" });
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("다음 일") && x.includes("알아 둘 것이")), "안내 글이 함께 감");
  }, SLOW);

  test("사용 한도 뒤와 재시작 뒤", async () => {
    const t = await team();
    const first = notice(t, t.worker);
    t.orch.apiRecovery.continueAfter(t.store.requireMember(t.worker.id), USAGE_RESUME_TEXT);
    void t.orch.pump(t.worker.id);
    await aloneTurn(t, t.worker, USAGE_RESUME_TEXT);
    await notStalled(t, first.id);

    const resume = t.store.enqueue({ projectId: t.project.id, memberId: t.worker.id, kind: "system", text: RESTART_RESUME_TEXT, wake: true });
    t.store.setRestartWake(t.worker.id, { generation: t.store.memberRevisions(t.worker.id).sessionGeneration, reason: "holder_lost", lostAt: new Date().toISOString(), state: "resumed", attempts: 1, runIds: [], resumeId: resume.id });
    void t.orch.pump(t.worker.id);
    await aloneTurn(t, t.worker, RESTART_RESUME_TEXT);
    await notStalled(t, first.id);
  }, SLOW);

  test("비서의 준비 턴이 장애로 끊긴 뒤", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { prepTurn: true } as never } });
    const id = t.secretary.id;
    await until(() => t.runner.textsTo(id).length > 0, "준비 턴");
    if (t.runner.isBusy(id)) t.runner.end(id);
    await until(() => !t.runner.isBusy(id) && !t.store.listPendingExecutions().some(r => r.memberId === id), "준비 턴 끝");
    t.orch.apiRecovery.networkFailure(t.store.requireMember(id));
    const kept = notice(t, t.secretary, "[시스템] 모델 변경: 새 모델로 이어 엽니다. board 도구로 확인하고 계속하세요.");
    closeOutage(t, [id]);
    await aloneTurn(t, t.secretary, API_RESUME_TEXT);
    await notStalled(t, kept.id);
  }, SLOW);

  test("보통 턴이 진짜로 빠뜨린 안내 글은 지금처럼 알린다", async () => {
    const t = await team();
    const kept = notice(t, t.worker);
    const spy = t.orch["sendablePending"].bind(t.orch);
    t.orch["sendablePending"] = id => spy(id).filter(d => d.id !== kept.id);
    await t.orch.assign(t.project.id, t.worker.handle, { text: "보통 일" });
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("보통 일")), "보통 일이 나감");
    const run = () => t.store.listPendingExecutions().find(r => r.memberId === t.worker.id);
    await until(() => { t.runner.cb({ type: "activity", memberId: t.worker.id, kind: "text", text: "네" }); return !!run()?.startedAt; }, "턴 시작");
    await t.orch.recordPost(t.store.requireMember(t.worker.id), { kind: "완료", title: "끝냈습니다" });
    t.runner.end(t.worker.id);
    await until(() => !run(), "턴 끝");
    expect(t.store.deliveryWait(t.store.getDelivery(kept.id)!).waitReason).not.toBe("next_turn");
  }, SLOW);
});

describe("재운 팀장은 스스로 깨우지 않는다", () => {
  const status = (t: T, id: string) => t.store.requireMember(id).status;

  test("장애 중에 재운 팀장은 복구 뒤에도 자고, 새 말이 오면 이어가기 글을 먼저 받는다", async () => {
    const t = await team(), id = t.worker.id;
    t.store.enqueue({ projectId: t.project.id, memberId: id, kind: "instruction", text: "[총괄 지시] 남은 일", wake: true });
    t.orch.apiRecovery.networkFailure(t.store.requireMember(id));
    await t.orch.sleepMember(id, { force: true });
    // 장애가 이어지는 동안 펌프가 돌아도 '잠들 때 보류' 까닭은 그대로다.
    await t.orch.pump(id);
    expect(t.store.listPending(id).map(d => d.holdReason)).toEqual(["asleep"]);
    const sent = t.runner.textsTo(id).length;
    closeOutage(t, [id]);
    await t.orch.pump(id);
    await Bun.sleep(100);
    expect(status(t, id)).toBe("asleep");
    expect(t.runner.textsTo(id)).toHaveLength(sent);
    expect(t.store.listPending(id).some(d => d.text === API_RESUME_TEXT)).toBe(false);
    // 서버를 다시 켜도 표시가 남는다(저장된 상태).
    expect(t.store.loadApiRecovery<{ outage: { affected: { slept?: boolean }[] } }>("api_recovery")!.outage.affected[0]!.slept).toBe(true);

    await t.orch.assign(t.project.id, t.worker.handle, { text: "새로 온 일" });
    await until(() => t.runner.textsTo(id).length > sent, "깨어나 받음");
    expect(t.runner.textsTo(id)[sent]).toStartWith(API_RESUME_TEXT);
    t.runner.end(id);
    await until(() => t.runner.textsTo(id).some(x => x.includes("새로 온 일") && x.includes("남은 일")), "그다음 남은 일과 새 일");
  }, SLOW);

  test("대표가 깨우기를 누르면 그때 이어간다", async () => {
    const t = await team(), id = t.worker.id;
    t.orch.apiRecovery.networkFailure(t.store.requireMember(id));
    await t.orch.sleepMember(id, { force: true });
    closeOutage(t, [id]);
    await t.orch.resumeMember(id);
    await until(() => t.runner.textsTo(id).some(x => x.startsWith(API_RESUME_TEXT)), "이어가기");
  }, SLOW);

  test("실행을 껐다 켜도 강제로 재운 팀장은 남은 일을 시작하지 않는다", async () => {
    const t = await team(), id = t.worker.id;
    await t.orch.assign(t.project.id, t.worker.handle, { text: "하던 일" });
    await until(() => t.runner.isBusy(id), "일하는 중");
    await t.orch.assign(t.project.id, t.worker.handle, { text: "남은 일" });
    await t.orch.sleepMember(id, { force: true });
    expect(t.store.listPending(id).map(d => [d.status, d.holdReason])).toEqual([["held", "asleep"]]);
    const sent = t.runner.textsTo(id).length;
    await t.orch.patchProject(t.project.id, { runnerEnabled: false });
    await t.orch.pump(id);
    expect(t.store.listPending(id).map(d => [d.status, d.holdReason])).toEqual([["held", "asleep"]]);
    await t.orch.patchProject(t.project.id, { runnerEnabled: true });
    await t.orch.pump(id);
    await Bun.sleep(100);
    expect(status(t, id)).toBe("asleep");
    expect(t.runner.textsTo(id)).toHaveLength(sent);
    // 꺼 둔 사이 새로 온 일은 예전처럼 켜면 깨운다.
    await t.orch.patchProject(t.project.id, { runnerEnabled: false });
    t.store.enqueue({ projectId: t.project.id, memberId: id, kind: "instruction", text: "[총괄 지시] 새 일", wake: true });
    await t.orch.pump(id);
    await t.orch.patchProject(t.project.id, { runnerEnabled: true });
    await until(() => t.runner.textsTo(id).some(x => x.includes("새 일")), "새 일로 깨움");
  }, SLOW);
});

test("일하던 팀장의 세션이 끊기면 쉬는 총괄이 다음 점검을 기다리지 않고 알림을 받는다", async () => {
  const t = await team(), id = t.worker.id;
  if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
  await t.orch.assign(t.project.id, t.worker.handle, { text: "하던 일" });
  await until(() => t.runner.isBusy(id) && t.store.listPendingExecutions().some(r => r.memberId === id && r.inputReceivedAt), "일하는 중");
  await until(() => !t.runner.isBusy(t.pm.id), "총괄 쉼");
  t.runner.busy.delete(id);
  t.runner.cb({ type: "status", memberId: id, status: "gone", exit: { reason: "exited", exitCode: 1 } } as never);
  await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("중단되었습니다")), "총괄이 받음", 3_000);
}, SLOW);
