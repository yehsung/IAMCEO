// 0.3.0 비서 모드 검토 지적 고침(.pumasi/secretary/SPEC-0.3.0.md).
// - 비서를 띄우지 못해도 30초 점검(retryOrphans)이 끊기지 않고(뒤 차례의 모드가 꺼진 프로젝트도 넘긴다), 대표 글은 붙잡아 둔 비서 앞에 남는다. 총괄 시작도 막지 않는다.
// - 켜기가 실패하면 설정을 되돌리고, 그 사이 보낸 대표 글은 총괄(PM)이 받는다.
// - 끌 때 비서가 처리하던 대표 글은 총괄에게 다시 간다(이미 요청으로 넘긴 글은 빼고).
// - 한 턴에 서로 다른 요청의 지시가 함께 실린 팀장 보고는 요청 단계를 정하지 않는다(PM 이 owner_notify 로 정한다).
// - PM 의 요청 턴은 post 가 아니라 owner_notify 로 처리한 것으로 친다. '보고됨' 요청을 알리지 않은 PM 턴에도 보완, 끝내 없으면 비서 소식.
// - 비서가 답한 결재는 ask_close 의 '대표가 답한 결재' 근거가 되지 못한다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerMember, StartOpts } from "../server/runner/types.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { ApiError } from "../server/store.ts";
import { ownerSays, secretaryOn, setup, started, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const codeOf = async (run: () => Promise<unknown> | unknown): Promise<string | null> => {
  try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); }
};

type Fixture = ReturnType<typeof setup>;

/** 가짜 실행기가 Gemini(비서 기본 CLI) 시작을 거절하게 한다(agy 가 없거나 로그인하지 않은 Mac). delayMs 뒤에 거절한다. 시도 횟수를 돌려준다. */
function failGemini(t: Fixture, delayMs = 0): { attempts: () => number } {
  const start = t.runner.start.bind(t.runner);
  let attempts = 0;
  t.runner.start = async (m: RunnerMember, o: StartOpts) => {
    if (m.cli === "gemini") {
      attempts++;
      if (delayMs) await Bun.sleep(delayMs);
      throw new CoreError("rejected", "agy 없음");
    }
    return start(m, o);
  };
  return { attempts: () => attempts };
}

const retryOrphans = (t: Fixture) => (t.orch as unknown as { ownerFlows: { retryOrphans(): Promise<void> } }).ownerFlows.retryOrphans();
/** 받는 이 없이 멈춘 대표 글(고아): 실행이 꺼졌을 때 보냈거나, 띄우다 실패한 받는 이와 함께 전달이 사라진 글. */
const orphan = (t: Fixture, projectId: string, body: string) => t.store.createMessage({ projectId, mine: true, who: "나", kind: "나", body, delivery: "held" });
const deliveriesOf = (t: Fixture, messageId: string, projectId: string) => t.store.listDeliveriesByRef("message", messageId, projectId);

describe("비서를 띄우지 못할 때", () => {
  test("30초 점검: 모드 프로젝트의 비서가 뜨지 않아도 던지지 않고 뒤 차례(모드 꺼짐) 프로젝트를 넘긴다. 고아 대표 글은 붙잡아 둔 비서 앞에 남고 틱마다 새 비서를 만들지 않는다", async () => {
    const t = await started();
    const other = t.store.createProject({ name: "다른 웹", cwd: realpathSync(mkdtempSync(join(tmpdir(), "iamceo-sec-fix-"))), runnerEnabled: true });
    const lead = await t.orch.startConductor(other.id);
    // 시범 웹은 모드가 켜졌는데 비서가 없다(띄우다 실패해 명부에서 빠진 뒤와 같다).
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const gemini = failGemini(t);
    const mine = orphan(t, t.project.id, "시범 웹: 오늘 배포 되나요");
    const theirs = orphan(t, other.id, "다른 웹: 로그인 화면 봐 주세요");
    await retryOrphans(t);
    // 뒤 차례의 모드가 꺼진 프로젝트는 예전처럼 총괄에게 넘어간다.
    expect(deliveriesOf(t, theirs.id, other.id)).toEqual([expect.objectContaining({ memberId: lead.id, kind: "user_message" })]);
    await until(() => t.runner.textsTo(lead.id).some(x => x.includes("다른 웹: 로그인 화면 봐 주세요")), "다른 웹 총괄이 받음");
    // 시범 웹의 대표 글은 비서(띄우지 못해 offline 으로 남음) 앞에 보류된다. PM 에게 가지 않는다.
    const secretary = t.store.getSecretary(t.project.id)!;
    expect(secretary).not.toBeNull();
    await until(() => t.store.requireMember(secretary.id).status === "offline", "비서 띄우기 실패");
    expect(deliveriesOf(t, mine.id, t.project.id)).toEqual([expect.objectContaining({ memberId: secretary.id, kind: "user_message", status: "held" })]);
    expect(t.runner.textsTo(t.pm.id).some(x => x.includes("시범 웹: 오늘 배포 되나요"))).toBe(false);
    // 다음 틱도 던지지 않고, 비서를 새로 만들었다 지우지 않는다(같은 비서 앞에 같은 글).
    const tried = gemini.attempts();
    await retryOrphans(t);
    await Bun.sleep(30);
    expect(t.store.listMembers(t.project.id).filter(m => m.kind === "secretary").map(m => m.id)).toEqual([secretary.id]);
    expect(deliveriesOf(t, mine.id, t.project.id).map(d => d.memberId)).toEqual([secretary.id]);
    expect(gemini.attempts()).toBeGreaterThanOrEqual(tried);
  });

  test("총괄 시작: 비서를 띄우지 못해도 PM 은 뜨고 멈춘 대표 글은 비서 앞에 붙잡힌다(예전에는 session_start_failed 로 시작 전체가 실패)", async () => {
    const t = setup({ runnerEnabled: false });
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    // 실행이 꺼진 동안 보낸 대표 글은 받는 이 없이 보류된다.
    const held = await t.orch.sendUserMessage(t.project.id, { text: "실행 켜면 견적서 정리해 주세요" });
    expect(deliveriesOf(t, held.id, t.project.id)).toEqual([]);
    failGemini(t);
    const pm = await t.orch.startConductor(t.project.id);
    expect(pm.kind).toBe("conductor");
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => deliveriesOf(t, held.id, t.project.id).some(d => d.memberId === secretary.id), "비서 앞에 붙잡힘");
    expect(t.runner.textsTo(pm.id).some(x => x.includes("견적서 정리"))).toBe(false);
  });

  test("켜기 실패: 설정을 되돌리고(session_start_failed), 켜는 사이 보낸 대표 글은 총괄이 받는다. 그 뒤 글도 총괄에게 간다", async () => {
    const t = await started();
    failGemini(t, 80);
    const turning = t.orch.setSecretaryMode(t.project.id, { enabled: true }).then(() => null, (e: unknown) => e);
    await until(() => !!t.store.getSecretary(t.project.id), "비서 명부");
    const during = await t.orch.sendUserMessage(t.project.id, { text: "오늘 배포 되나요" });
    const error = await turning;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("session_start_failed");
    expect(t.store.getSecretaryMode(t.project.id).enabled).toBe(false);
    expect(t.store.requireProject(t.project.id).secretary).toBeUndefined();
    expect(t.store.getSecretary(t.project.id)).toBeNull();
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("오늘 배포 되나요")), "켜는 사이 보낸 글을 총괄이 받음");
    expect(deliveriesOf(t, during.id, t.project.id).filter(d => d.memberId === t.pm.id)).toHaveLength(1);
    t.runner.end(t.pm.id);
    const after = await t.orch.sendUserMessage(t.project.id, { text: "그럼 내일은요" });
    expect(deliveriesOf(t, after.id, t.project.id).map(d => d.memberId)).toEqual([t.pm.id]);
  });
});

describe("모드를 끌 때 비서가 처리하던 대표 글", () => {
  test("비서가 받아 일하던 대표 글은 잠재운 뒤 총괄에게 다시 간다", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const message = await ownerSays(t, "결제 오류 원인 찾아 주세요");
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(t.store.requireMember(t.secretary.id).status).toBe("asleep");
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("결제 오류 원인 찾아 주세요")), "총괄이 받음");
    expect(deliveriesOf(t, message.id, t.project.id).filter(d => d.memberId === t.pm.id && d.kind === "user_message")).toHaveLength(1);
  });

  test("이미 요청으로 넘긴 대표 글은 다시 보내지 않는다(PM 은 요청으로 받았다)", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const message = await ownerSays(t, "검색창 자동 완성 넣어 주세요");
    await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    // 비서는 아직 그 턴 안이다(요청을 넘기고 대표에게 답하는 중).
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await Bun.sleep(50);
    expect(deliveriesOf(t, message.id, t.project.id).filter(d => d.memberId === t.pm.id)).toEqual([]);
  });
});

describe("팀장 보고와 요청 단계", () => {
  test("한 턴에 서로 다른 요청의 지시가 함께 실렸으면 팀장의 막힘·완료가 요청 단계를 바꾸지 않고, PM 에게 가는 보고에 정하라는 안내가 붙는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const a = await ownerSays(t, "장바구니 고쳐 주세요");
    const ra = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [a.id], summary: "장바구니" })).request;
    t.runner.end(t.secretary.id);
    const b = await t.orch.sendUserMessage(t.project.id, { text: "쿠폰 넣어 주세요" });
    await until(() => t.runner.isBusy(t.secretary.id) && t.runner.textsTo(t.secretary.id).some(x => x.includes("쿠폰 넣어 주세요")), "비서가 둘째 글을 받음");
    const rb = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [b.id], summary: "쿠폰" })).request;
    t.runner.end(t.secretary.id);
    // 팀장을 다른 일(대표 직접 글)로 바쁘게 해 두 지시가 한 봉투로 들어가게 한다.
    await t.orch.sendUserMessage(t.project.id, { text: "팀장에게 직접: 로그 먼저 봐 주세요", targetMemberId: worker.id });
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    const pm = t.store.requireMember(t.pm.id);
    await t.orch.assign(t.project.id, worker.handle, { text: "장바구니 수정", requestId: ra.id }, pm);
    await t.orch.assign(t.project.id, worker.handle, { text: "쿠폰 추가", requestId: rb.id }, pm);
    t.runner.end(worker.id);
    await until(() => t.runner.textsTo(worker.id).some(x => x.includes("장바구니 수정") && x.includes("쿠폰 추가")), "두 지시가 한 봉투로");
    await until(() => [ra, rb].every(r => t.orch.ownerRequest(t.project.id, r.id).stage === "in_progress"), "두 요청 진행");
    const blocked = await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "막힘", title: "쿠폰 API 키가 없습니다" });
    for (const r of [ra, rb]) {
      const now = t.orch.ownerRequest(t.project.id, r.id);
      expect(now.stage).toBe("in_progress");
      expect(now.links.every(link => link.reportedKind === null)).toBe(true);
    }
    // 비서에게 막힘 소식이 가지 않는다(어느 요청이 막혔는지 모른다).
    const window = secretaryBook(t.store).openWindow(t.project.id);
    expect(window ? secretaryBook(t.store).items(window.id).filter(i => i.kind === "request_blocked") : []).toEqual([]);
    // PM 에게 가는 보고 글에는 요청마다 owner_notify 로 정하라는 안내가 붙는다.
    const report = t.store.listDeliveriesByRef("message", blocked.id, t.project.id).find(d => d.memberId === t.pm.id)!;
    expect(report.text).toContain(`비서 요청 #${ra.id}, #${rb.id} 의 지시가 다른 일과 함께 들어 있어`);
    expect(report.text).toContain("owner_notify(완료·막힘, request_id)");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "장바구니 고침" });
    expect([ra, rb].map(r => t.orch.ownerRequest(t.project.id, r.id).stage)).toEqual(["in_progress", "in_progress"]);
    // PM 이 owner_notify 로 요청마다 정한다.
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "막힘", title: "쿠폰 API 키가 필요합니다", requestId: rb.id });
    expect([ra, rb].map(r => t.orch.ownerRequest(t.project.id, r.id).stage)).toEqual(["in_progress", "blocked"]);
  });
});

describe("PM 이 owner_notify 를 빠뜨렸을 때", () => {
  test("요청 턴의 post(완료)는 처리로 세지 않는다: owner_notify 보완, 보완 턴에도 없으면 최종 누락 + 비서 소식(member_alert)", async () => {
    const t = await secretaryOn();
    const message = await ownerSays(t, "검색창 자동 완성 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
    await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "완료", title: "자동 완성 넣었습니다" });
    t.runner.end(t.pm.id);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("의 결과를 owner_notify로 남겨 주세요.")), "owner_notify 보완");
    const supplement = t.runner.textsTo(t.pm.id).find(x => x.includes("의 결과를 owner_notify로 남겨 주세요."))!;
    expect(supplement).toMatch(/^\[시스템\] 보고 보완: 실행 \S+의 결과를 owner_notify로 남겨 주세요\. /);
    expect(supplement).toContain(`받은 비서 요청(#${request.id})을 처리한 흔적 없이`);
    expect(supplement).toContain("post 는 팀 소식에만 남고 대표에게 가지 않습니다");
    expect(supplement).not.toContain("결과만 post로");
    // 보완 턴에서도 post 만 하면 최종 누락: 예전 누락 글 + 비서 소식(member_alert).
    await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "완료", title: "다시: 자동 완성 넣었습니다" });
    t.runner.end(t.pm.id);
    await until(() => t.store.listMessagePage(t.project.id, { scope: { kind: "team" } }).items.some(m => m.id.startsWith("msg_missing_report_")), "최종 누락 글");
    const [news] = t.orch.flushOwnerDigests(t.project.id, Date.now() + 121_000);
    expect(news?.memberId).toBe(t.secretary.id);
    expect(news!.text).toContain(`요청 #${request.id} 의 결과를 보완 요청 뒤에도 owner_notify 로 남기지 않았습니다`);
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("accepted");
  });

  test("요청 턴에 owner_notify 를 남기면 보완이 없다(post 와 함께여도)", async () => {
    const t = await secretaryOn();
    const message = await ownerSays(t, "문의 폼 고쳐 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id), "PM 이 요청을 받음");
    const pm = t.store.requireMember(t.pm.id);
    await t.orch.recordPost(pm, { kind: "진행", title: "문의 폼 보는 중" });
    await t.orch.ownerNotify(pm, { kind: "완료", title: "문의 폼 고쳤습니다", requestId: request.id });
    const sent = t.runner.textsTo(t.pm.id).length;
    t.runner.end(t.pm.id);
    await Bun.sleep(50);
    expect(t.runner.textsTo(t.pm.id).slice(sent).some(x => x.includes("보고 보완"))).toBe(false);
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
  });

  test("팀장 완료로 '보고됨'이 된 요청의 보고를 받은 PM 턴이 owner_notify 없이 끝나면 보완, 보완 턴에 owner_notify(완료)면 끝", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const message = await ownerSays(t, "환불 버튼 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
    // PM 이 team_assign 도구로 맡긴다(서버 도구 길: 그 턴은 '맡김'으로 적혀 보완을 받지 않는다).
    expect((await t.orch.handleAgentTool(t.store.requireMember(t.pm.id), "team_assign", { member: worker.handle, text: "환불 버튼 추가" })).isError ?? false).toBe(false);
    t.runner.end(t.pm.id);
    await until(() => t.orch.ownerRequest(t.project.id, request.id).stage === "in_progress" && t.runner.isBusy(worker.id), "팀장 진행");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 버튼 추가함" });
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("reported");
    t.runner.end(worker.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes("환불 버튼 추가함")), "PM 이 보고를 받음");
    // 보고를 확인만 하고(팀 소식 post) 대표에게 알리지 않았다.
    await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "알림", title: "보고 확인" });
    t.runner.end(t.pm.id);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(`요청 #${request.id} 에 이은 팀장 일이 모두 완료로 보고됐는데`)), "보고됨 보완");
    expect(t.runner.textsTo(t.pm.id).find(x => x.includes("모두 완료로 보고됐는데"))).toMatch(/^\[시스템\] 보고 보완: 실행 \S+의 결과를 owner_notify로 남겨 주세요\. /);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "환불 버튼 준비 끝", requestId: request.id });
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
    t.runner.end(t.pm.id);
    await Bun.sleep(50);
    expect(t.store.listMessagePage(t.project.id, { scope: { kind: "team" } }).items.some(m => m.id.startsWith("msg_missing_report_"))).toBe(false);
  });
});

describe("비서가 답한 결재와 ask_close", () => {
  test("비서가 대표 말로 답한 결재는 answered_decision_id 근거가 되지 못한다(decision_close_evidence_invalid). 대표가 앱에서 답한 결재는 그대로 된다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const w2 = await withWorker(t, "디자인 정리", "design");
    const { decision: first } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", group: "환불", options: [{ k: "a", label: "전액 환불" }, { k: "b", label: "부분 환불" }] });
    const { decision: second } = await t.orch.registerAsk(t.store.requireMember(w2.id), { title: "환불 화면", group: "환불", options: [{ k: "x", label: "만든다" }] });
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${first.id}`)), "결재 소식");
    t.runner.end(t.secretary.id);
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "환불 건은 좀 더 생각해 볼게요" });
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: first.id, choice: "a", note: "배포까지 진행하라고 하셨습니다", sourceMessageId: said.id });
    const pm = t.store.requireMember(t.pm.id);
    expect(await codeOf(() => t.orch.closeAsk(pm, { id: second.id, kind: "decided", reason: "같은 안건", answeredDecisionId: first.id,
      followUp: { kind: "instruction", memberId: w2.id, text: "환불 화면 만들고 배포", sourceDecisionId: first.id } }))).toBe("decision_close_evidence_invalid");
    expect(t.store.requireDecision(second.id).status).toBe("open");
    expect([...t.store.listPending(w2.id).map(d => d.text), ...t.runner.textsTo(w2.id)].some(x => x.includes("환불 화면 만들고 배포"))).toBe(false);
    // 도구로 불러도 같다(오류로 돌아간다).
    const viaTool = await t.call(pm, "ask_close", { id: second.id, kind: "decided", reason: "같은 안건", answered_decision_id: first.id, follow_up: { kind: "none" } });
    expect(viaTool.isError).toBe(true);
    expect(t.store.requireDecision(second.id).status).toBe("open");
    // 대표가 앱에서 답한 결재는 예전처럼 근거가 된다.
    const { decision: third } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "배송 정책", group: "배송", options: [{ k: "a", label: "무료" }] });
    const { decision: fourth } = await t.orch.registerAsk(t.store.requireMember(w2.id), { title: "배송 화면", group: "배송", options: [{ k: "x", label: "만든다" }] });
    await t.orch.answerDecision(third.id, { choice: "a", note: "무료 배송으로 갑니다" });
    const closed = await t.orch.closeAsk(pm, { id: fourth.id, kind: "decided", reason: "같은 안건", answeredDecisionId: third.id, followUp: { kind: "none" } });
    expect(closed.status).toBe("closed");
  });
});
