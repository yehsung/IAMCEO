// 0.3.1 S1(.pumasi/secretary/SPEC-0.3.1.md §3 C1·C5·C9, §4 R2 서버): 요청 흐름을 바르게, 내부 말 숨기기·PM 이름, 요청판 요약·사건, Gemini 비서 서버 이름.
// - T06 PM 의 team_add·team_resume 첫 지시도 요청에 잇는다. 결재 답 턴의 완료 보고도 그 결재를 연 지시의 요청으로 센다.
// - T07 취소하면 실제로 멈춘다(안 나간 지시 거두기·하던 턴 멈춤·그 일로 연 결재 닫기). 취소한 요청 id 의 team_assign 은 'request_id 없이'.
// - T12 한 대표 글로 여러 결재에 답한다. T13 한 번짜리 결정은 묶인 요청이 끝나면 '지난 결정'으로 내려간다. 팀장 알림은 종류에 맞는 낱말.
// - T15 비서 board 의 대기 수는 대표에게 뜻 있는 전달만(종류와 함께). 인계 글의 빈 칸·마침표. T22 모드를 끌 때 '이제 post 로 답한다'.
// - C5 비서 글의 내부 번호 지우기, 서버 글의 요청·전달 번호 빼기, PM 이름 'PM'(조사 'PM이'). 모드가 꺼진 프로젝트는 글자 그대로.
// - R2 Project.secretary.requests 요약, 요청 줄이 바뀐 거래마다 project 사건 한 번(모드 켜진 프로젝트만), resultMessageId·replyMessageId·amendedAt.
// - C9 라이브 홈이 아닌 서버의 Gemini 비서 MCP 서버 이름에 홈 해시, 도구 훅이 그 이름을 안다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, spyOn, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import type { WsEvent } from "../shared/types.ts";
import type { ApiError } from "../server/store.ts";
import type { CreatedWorktree } from "../server/flows/worktree.ts";
import { josaKo, renderServerText, textRef } from "../shared/server-text.ts";
import { projectRules, REQUEST_CLOSED_BY, takeRuleNotice, writeOwnerRule } from "../server/project-rules.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { nameInternalIds, pmLabelRef, stripInternalIds } from "../server/secretary.ts";
import { GEMINI_OWN_MCP_SERVERS, geminiMcpServerName, geminiOwnMcpServers, geminiSecretaryMcpServer } from "../server/runner/gemini-inject.ts";
import { writeGeminiToolHook } from "../server/runner/gemini-tool-hook.ts";
import { readFileSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { ownerSays, secretaryOn, started, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;

/** 비서가 대표 글을 요청으로 넘기고 턴을 끝낸 뒤, PM 이 그 요청을 받아 일하는 중이 될 때까지. */
async function handed(t: On, text: string) {
  const said = await say(t, text);
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
  t.runner.end(t.secretary.id);
  await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
  return { said, request };
}

const stage = (t: On, id: string) => t.orch.ownerRequest(t.project.id, id).stage;

/** 시험이 무거워 bun 기본 5초를 넘을 수 있다. */
const SLOW = 30_000;

/** 비서의 앞 턴(대표 글·소식)을 끝내고 대표가 새로 말한다(ownerSays 는 비서가 그 글을 받아 일하는 중이 될 때까지 기다린다). */
async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}

describe("T06 PM 의 team_add·team_resume 도 요청에 잇는다", () => {
  test("비서 요청 → PM team_add(첫 지시) → 맡김·진행 → 팀장 완료 → 보고됨", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "결제 페이지에 환불 버튼을 넣어 주세요");
    const added = await t.call(t.pm, "team_add", { name: "환불 처리", role: "결제 환불 화면", first_instruction: "환불 버튼을 넣는다. 끝나면 완료 보고" });
    expect(added.isError).toBeUndefined();
    expect(added.text).toContain(`요청 #${request.id} 에 이었습니다`);
    const worker = t.store.listMembers(t.project.id).find(m => m.name === "환불 처리")!;
    await until(() => stage(t, request.id) === "in_progress", "진행");
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toEqual([expect.objectContaining({ memberId: worker.id, delivered: true, reportedKind: null })]);
    t.runner.end(t.pm.id);
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 버튼을 넣었습니다" });
    expect(stage(t, request.id)).toBe("reported");
  }, SLOW);

  test("team_add·team_resume 의 request_id: 그 요청에만 잇고, 끝났거나 취소한 요청이면 띄우기 전에 거절(취소한 요청은 '정리:' 지시만, 끝난 요청은 'request_id 없이')", async () => {
    const t = await secretaryOn();
    const sleeper = await withWorker(t, "정산 화면", "settle");
    await t.orch.sleepMember(sleeper.id);
    const { request } = await handed(t, "정산 화면 숫자 정렬을 고쳐 주세요");
    // 다른 요청 하나는 취소해 둔다(같은 PM 턴에 실려 있지 않다).
    const other = await say(t, "알림 메일 문구도 바꿔 주세요");
    const second = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [other.id] })).request;
    const stop = await say(t, "메일 문구 건은 취소할게요");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: second.id, sourceMessageIds: [stop.id] });
    t.runner.end(t.secretary.id);
    const refused = await t.call(t.pm, "team_add", { name: "메일 문구", role: "문구", first_instruction: "메일 문구 정리", request_id: second.id });
    // 0.3.1(재실측 문제 7): 취소한 요청의 일은 'request_id 없이 다시'로 살리지 않는다. 정리·되돌리기만 '정리:' 머리로 받는다.
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("이 요청의 일은 더 맡기지 않습니다");
    expect(refused.text).not.toContain("request_id 없이 다시 부르세요");
    expect(refused.text).toContain("'정리:'로 시작해 같은 request_id 로");
    expect(t.store.listMembers(t.project.id).some(m => m.name === "메일 문구")).toBe(false);
    const reopened = await t.call(t.pm, "team_resume", { member: sleeper.handle, first_instruction: "정산 화면 숫자를 오른쪽 정렬", request_id: request.id });
    expect(reopened.isError).toBeUndefined();
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toEqual([expect.objectContaining({ memberId: sleeper.id })]);
    expect(["assigned", "in_progress"]).toContain(stage(t, request.id));
    // 끝난 요청 id 의 team_assign 도 같은 안내(이어지는 일이면 request_id 없이).
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "정산 화면 숫자 정렬 끝", requestId: request.id });
    const late = await t.call(t.pm, "team_assign", { member: sleeper.handle, text: "한 번 더 확인", request_id: request.id });
    expect(late).toMatchObject({ isError: true, text: expect.stringContaining("request_id 없이 다시 부르세요") });
  }, SLOW);

  test("검토 flows-3: 작업본 팀장을 띄우는 동안(작업본 만들기 await) 요청이 취소되면 명부에 올리지 않고 request_closed, 만든 작업본은 되돌린다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "결제 화면 문구를 고쳐 주세요");
    const stop = await say(t, "결제 문구 일은 취소할게요");
    const pm = t.store.requireMember(t.pm.id);
    // 작업본을 켠 프로젝트처럼(띄우는 팀장이 자기 작업본을 받는다). 작업본 만들기(git)는 가짜이고, 그 사이 대표가 요청을 취소한다.
    const mode = spyOn(t.store, "worktreeModeOn").mockReturnValue(true), writes = spyOn(t.orch.worktrees, "writesAllowed").mockReturnValue(true);
    const created = { id: "wt_flows3", dir: "flows3", path: t.work, branch: "iamceo/flows3", baseRef: "main", baseSha: "0".repeat(40), setup: null } as unknown as CreatedWorktree;
    let rolledBack = 0;
    const lock = spyOn(t.orch.worktrees, "withLock").mockImplementation(async (_project, _wait, fn) => fn());
    const make = spyOn(t.orch.worktrees, "create").mockImplementation(async () => {
      await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
      return created;
    });
    const undo = spyOn(t.orch.worktrees, "rollbackCreate").mockImplementation(async () => { rolledBack++; });
    const error = await t.orch.addMember(t.project.id, { name: "결제 문구", handle: "copy", firstInstruction: "결제 화면 문구 수정", requestId: request.id }, pm).then(() => null, e => e as ApiError);
    for (const spy of [mode, writes, lock, make, undo]) spy.mockRestore();
    expect(error?.code).toBe("request_closed");
    expect(rolledBack).toBe(1);
    expect(t.store.listMembers(t.project.id).some(m => m.name === "결제 문구")).toBe(false);
    expect(t.orch.ownerRequest(t.project.id, request.id)).toMatchObject({ stage: "dropped", links: [] });
  }, SLOW);

  test("결재를 낀 일: 팀장 완료 보고가 결재 답 턴에서 나와도 그 결재를 연 지시의 요청을 '보고됨'으로 센다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { request } = await handed(t, "환불 버튼 색을 정해서 넣어 주세요");
    await t.orch.assign(t.project.id, worker.handle, { text: "환불 버튼 추가(색은 대표에게 물어 정한다)" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => stage(t, request.id) === "in_progress" && t.runner.isBusy(worker.id), "팀장이 일하는 중");
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 버튼 색", options: [{ k: "a", label: "빨강" }, { k: "b", label: "회색" }] });
    t.runner.end(worker.id);
    await t.orch.answerDecision(decision.id, { choice: "b" });
    await until(() => t.runner.isBusy(worker.id) && t.runner.textsTo(worker.id).some(x => x.includes(decision.id)), "결재 답 턴");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "회색 환불 버튼을 넣었습니다" });
    const after = t.orch.ownerRequest(t.project.id, request.id);
    expect(after.stage).toBe("reported");
    expect(after.links[0]).toMatchObject({ reportedKind: "완료" });
  }, SLOW);
});

describe("T07 취소하면 실제로 멈춘다", () => {
  test("안 나간 지시는 거두고, 하던 팀장은 멈추게 하고, 그 일로 연 결재는 '취소됨'으로 닫는다. PM 에게 서버가 한 일을 적는다", async () => {
    const t = await secretaryOn();
    const busy = await withWorker(t, "결제 연동", "pay");
    const queuedOne = await withWorker(t, "메뉴 화면", "menu");
    // 메뉴 화면 팀장은 다른 일(요청과 상관없는 지시)을 하는 중이다.
    await t.orch.assign(t.project.id, queuedOne.handle, { text: "다른 일: 로고 정리" });
    await until(() => t.runner.isBusy(queuedOne.id), "메뉴 팀장이 다른 일을 하는 중");
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요");
    const pm = t.store.requireMember(t.pm.id);
    await t.orch.assign(t.project.id, busy.handle, { text: "메뉴 페이지 화면" }, pm);
    const waiting = await t.orch.assign(t.project.id, queuedOne.handle, { text: "메뉴 페이지 문구" }, pm);
    expect(waiting.delivery.status).not.toBe("delivered");
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(busy.id) && stage(t, request.id) === "in_progress", "결제 팀장이 메뉴 일을 하는 중");
    const { decision } = await t.orch.registerAsk(t.store.requireMember(busy.id), { title: "메뉴 페이지를 원본에 합칠까요", options: [{ k: "a", label: "합치기" }] });
    const stop = await say(t, "메뉴 페이지는 취소해");
    const result = await t.call(t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id] });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("일하던 결제 연동에게 멈추라고 전했습니다");
    expect(result.text).toContain("안 나간 지시 1건을 거뒀습니다");
    expect(result.text).toContain("그 일로 열린 결재 1건을 닫았습니다");
    expect(result.text).toContain("'멈추라고 전했어요'");
    expect(stage(t, request.id)).toBe("dropped");
    // (1) 거둔 지시
    expect(t.store.getDelivery(waiting.delivery.id)!.status).toBe("failed");
    // (3) 닫힌 결재
    expect(t.store.requireDecision(decision.id)).toMatchObject({ status: "closed", closeReason: "대표가 이 일을 취소해 함께 닫혔습니다" });
    // (2) 하던 턴을 멈추고 취소 알림이 맨 먼저 들어간다.
    await until(() => t.runner.textsTo(busy.id).some(x => x.includes("대표가 이 일을 취소했습니다")), "취소 알림이 들어감");
    const notice = t.runner.textsTo(busy.id).find(x => x.includes("대표가 이 일을 취소했습니다"))!;
    expect(notice).toContain('대표 원문: "메뉴 페이지는 취소해"');
    expect(notice).toContain("하던 일을 지금 멈추고");
    // PM 에게 가는 취소 글: 서버가 한 일.
    // 0.3.1(재실측 문제 7): PM 의 보고 보완 턴이 이 요청을 다루는 중이라 그 턴을 멈추고 취소가 들어간다(봉투 안, 결재 질문·멈춤 안내 뒤).
    const cancel = t.store.listUndelivered(t.project.id).concat(t.runner.textsTo(t.pm.id).map(text => ({ text }) as never))
      .map(d => (d as { text: string }).text).find(text => text.includes(`[비서 요청 #${request.id} 취소]`))!;
    expect(cancel).toContain("서버가 한 일: 이 요청에 이은 안 나간 지시 1건을 거뒀다 · 이 일을 하던 결제 연동에게 하던 턴을 멈추고 그만두라고 전했다");
    expect(cancel).toContain("같은 팀장에게 다시 멈추라고 지시하지 않는다");
  }, SLOW);

  test("검토 flows-1: 두 요청(A·B)의 지시를 한 봉투로 받은 팀장은 A 를 취소해도 턴을 멈추지 않고 'A 만 그만두라'만 넣는다. 그 턴의 결재는 닫지 않고 PM 에게 알린다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "결제 연동", "pay");
    await t.orch.assign(t.project.id, worker.handle, { text: "다른 일: 로고 정리" });
    await until(() => t.runner.isBusy(worker.id), "팀장이 다른 일을 하는 중");
    const a = await say(t, "메뉴 페이지를 새로 만들어 주세요");
    const ra = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [a.id] })).request;
    const b = await say(t, "결제 페이지에 환불 버튼도 넣어 주세요");
    const rb = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [b.id] })).request;
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id), "PM 일함");
    const pm = t.store.requireMember(t.pm.id);
    await t.orch.assign(t.project.id, worker.handle, { text: "메뉴 페이지 화면", requestId: ra.id }, pm);
    await t.orch.assign(t.project.id, worker.handle, { text: "환불 버튼", requestId: rb.id }, pm);
    t.runner.end(t.pm.id);
    // 로고 일이 끝나면 A·B 지시가 한 봉투로 들어간다.
    t.runner.end(worker.id);
    await until(() => t.runner.isBusy(worker.id) && t.runner.textsTo(worker.id).some(x => x.includes("메뉴 페이지 화면") && x.includes("환불 버튼")), "A+B 한 봉투");
    const sentBefore = t.runner.textsTo(worker.id).length;
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 버튼을 결제 화면 위에 둘까요", options: [{ k: "a", label: "위" }] });
    const stop = await say(t, "메뉴 페이지는 취소해");
    const result = await t.call(t.secretary, "request", { action: "cancel", request_id: ra.id, source_message_ids: [stop.id] });
    expect(result.text).toContain("다른 일과 함께 하던 결제 연동에게 이 일만 그만두라고 전했습니다");
    expect(result.text).toContain("'멈추라고 전했어요'");
    expect(stage(t, ra.id)).toBe("dropped");
    expect(stage(t, rb.id)).not.toBe("dropped");
    // B 의 결재는 열린 채, 팀장의 턴은 멈추지 않았다(같은 턴의 B 일이 계속된다).
    expect(t.store.requireDecision(decision.id).status).toBe("open");
    await Bun.sleep(100);
    expect(t.runner.isBusy(worker.id)).toBe(true);
    expect(t.runner.textsTo(worker.id)).toHaveLength(sentBefore);
    // 'A 만 그만두라'는 급한 알림이 줄 서 있다가 그 턴 끝에 맨 먼저 들어간다.
    const notice = t.store.listPending(worker.id).find(d => d.text.includes("대표가 이 일을 취소했습니다"))!;
    expect(notice).toMatchObject({ urgent: true, wake: true });
    expect(notice.text).toContain("이 요청의 일만 그만둔다. 같은 턴에 함께 받은 다른 일은 계속한다");
    expect(notice.text).not.toContain("하던 일을 지금 멈추고");
    const cancel = t.store.listUndelivered(t.project.id).map(d => d.text).concat(t.runner.textsTo(t.pm.id)).find(text => text.includes(`[비서 요청 #${ra.id} 취소]`))!;
    expect(cancel).toContain("이 일과 다른 일을 한 턴에 함께 하던 결제 연동에게는 턴을 멈추지 않고 이 일만 그만두라고 전했다");
    expect(cancel).toContain("열린 결재 1건은 닫지 않았다");
  }, SLOW);

  test("그 요청 일을 끝내고 다른 일을 하는 팀장은 멈추지 않고, 다른 일로 연 결재도 닫지 않는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    // 3차 실측 N1 뒤: 팀장 모두가 끝낸(reported) 요청은 취소를 409 로 돌린다(되돌릴지 묻는다). 그래서 같은 요청을 다른 팀장이 아직 하는 중인 판으로 본다.
    const other = await withWorker(t, "배너 문구", "copy");
    const { request } = await handed(t, "공지 배너를 바꿔 주세요");
    await t.orch.assign(t.project.id, worker.handle, { text: "공지 배너 교체" }, t.store.requireMember(t.pm.id));
    await t.orch.assign(t.project.id, other.handle, { text: "공지 배너 문구 다듬기" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(worker.id) && t.runner.isBusy(other.id) && stage(t, request.id) === "in_progress", "배너 일");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "배너 바꿈" });
    t.runner.end(worker.id);
    expect(stage(t, request.id)).toBe("in_progress");
    // 요청과 상관없는 다른 일(PM 턴 밖의 지시)을 하며 결재를 연다.
    await until(() => !t.runner.isBusy(worker.id), "팀장 쉼");
    await t.orch.assign(t.project.id, worker.handle, { text: "다른 일: 푸터 정리" });
    await until(() => t.runner.isBusy(worker.id) && t.runner.textsTo(worker.id).some(x => x.includes("푸터 정리")), "다른 일");
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "푸터 연락처를 뺄까요", options: [{ k: "a", label: "빼기" }] });
    const stop = await say(t, "공지 배너 건은 취소해 주세요");
    const result = await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    // 아직 그 요청 일을 하는 팀장만 멈춘다.
    expect(result.halt).toEqual({ withdrawn: 0, stopping: [t.store.requireMember(other.id).name], continuing: [], closedDecisions: 0, keptDecisions: 0 });
    expect(t.store.requireDecision(decision.id).status).toBe("open");
    expect(t.runner.textsTo(worker.id).some(x => x.includes("대표가 이 일을 취소했습니다"))).toBe(false);
  }, SLOW);

  test("아무도 일하지 않으면 예전 답 그대로. 취소 뒤 PM 의 정리 알림은 급한 소식으로 바로 간다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "로그인 화면 디자인 바꿔 주세요");
    t.runner.end(t.pm.id);
    const stop = await say(t, "아까 디자인 건은 취소할게요");
    const result = await t.call(t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id] });
    expect(result.text).toBe(`요청 #${request.id} 를 취소했습니다. PM 에게 알렸습니다. 대표에게 짧게 답하세요`);
    t.runner.end(t.secretary.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "알림", title: "디자인 작업을 멈췄습니다", requestId: request.id });
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식]") && x.includes("디자인 작업을 멈췄습니다")), "급한 소식");
    const news = t.runner.textsTo(t.secretary.id).find(x => x.includes("디자인 작업을 멈췄습니다"))!;
    // 0.3.1(T19, S2): 소식 줄의 값은 「」로 감싼다.
    expect(news).toContain(`PM 알림(알림): 「디자인 작업을 멈췄습니다」 (요청 #${request.id}, 취소한 요청의 정리)`);
    expect(stage(t, request.id)).toBe("dropped");
  }, SLOW);
});

describe("T12 한 대표 글로 여러 결재에 답한다", () => {
  test("'둘 다 추천대로' 한 글을 두 결재의 근거로 쓴다. 같은 결재에 다른 답은 막는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision: first } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액" }, { k: "b", label: "부분" }], rec: "a" });
    const { decision: second } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "글자 크기", options: [{ k: "a", label: "크게" }, { k: "b", label: "그대로" }], rec: "a" });
    const said = await say(t, "둘 다 추천대로 ㄱㄱ");
    for (const d of [first, second]) {
      const answered = await t.call(t.secretary, "decision_answer", { decision_id: d.id, choice: "a", source_message_id: said.id });
      expect(answered.isError).toBeUndefined();
    }
    for (const d of [first, second]) expect(t.store.requireDecision(d.id)).toMatchObject({ answeredBy: "secretary", answerSourceMessageId: said.id, choice: "a" });
    expect(await t.call(t.secretary, "decision_answer", { decision_id: first.id, choice: "b", source_message_id: said.id })).toMatchObject({ isError: true });
  }, SLOW);
});

describe("T13 한 번짜리 결정은 요청이 끝나면 내려간다", () => {
  test("rule add(kind decision, request_id) → 요청 끝 → '지난 결정'(removed_by 요청 끝남), 세션 알림. rule 에는 묶지 못하고 끝난 요청에도 못 묶는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { request } = await handed(t, "사이트 오류만 고쳐 주세요");
    t.runner.end(t.pm.id);
    const said = await say(t, "이번 사이트 손보기는 오류만 바로잡아 주세요");
    const wrongKind = await t.call(t.secretary, "rule", { action: "add", kind: "rule", text: "오류만 고친다", request_id: request.id, source_message_id: said.id });
    expect(wrongKind).toMatchObject({ isError: true, text: expect.stringContaining("kind decision") });
    const added = await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "이번 사이트 손보기는 오류만 바로잡는다", request_id: request.id, source_message_id: said.id });
    expect(added.text).toContain(`요청 #${request.id} 에 묶었습니다`);
    const [rule] = projectRules(t.store).list(t.project.id);
    expect(rule).toMatchObject({ kind: "decision", requestId: request.id });
    expect(JSON.parse((await t.call(t.secretary, "rule", { action: "list" })).text)[0]).toMatchObject({ requestId: request.id });
    // 팀장 알림 문구는 종류에 맞게('대표 결정').
    const workerNotice = takeRuleNotice(t.store, t.store.requireMember(worker.id))!.text;
    expect(workerNotice).toStartWith(`[시스템] 대표 결정이 바뀌었습니다:\n- 더함 #${rule!.id}`);
    takeRuleNotice(t.store, t.store.requireMember(t.pm.id));
    // 요청이 끝나면 내려간다.
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "오류 3건 고침", requestId: request.id });
    expect(projectRules(t.store).list(t.project.id)).toEqual([]);
    const row = t.store.db.query("SELECT removed_by, remove_quote, removed_at FROM project_rules WHERE id = ?").get(rule!.id) as { removed_by: string; remove_quote: string | null; removed_at: string | null };
    expect(row).toMatchObject({ removed_by: REQUEST_CLOSED_BY, remove_quote: null });
    expect(row.removed_at).not.toBeNull();
    const pmNotice = takeRuleNotice(t.store, t.store.requireMember(t.pm.id))!.text;
    expect(pmNotice).toContain(`- 뺌 #${rule!.id}: "이번 사이트 손보기는 오류만 바로잡는다" (묶인 요청이 끝나 지난 결정으로 내려감)`);
    // 끝난 요청에는 묶지 못한다.
    const again = await say(t, "다음엔 문구도 같이 봐 주세요");
    expect(await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "문구도 본다", request_id: request.id, source_message_id: again.id }))
      .toMatchObject({ isError: true, text: expect.stringContaining("이미 끝났거나 취소한 요청") });
  }, SLOW);

  test("요청을 취소해도 묶인 결정이 내려간다. 묶지 않은 결정·규칙은 그대로다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "가격표를 다시 만들어 주세요");
    t.runner.end(t.pm.id);
    const said = await say(t, "가격표는 부가세 포함으로만 보여 주세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "가격표는 부가세 포함으로 보인다", request_id: request.id, source_message_id: said.id });
    const keep = await say(t, "앞으로 금요일에는 배포하지 마세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "rule", text: "금요일에는 배포하지 않는다", source_message_id: keep.id });
    const stop = await say(t, "가격표 건은 취소해 주세요");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    expect(projectRules(t.store).list(t.project.id).map(r => r.text)).toEqual(["금요일에는 배포하지 않는다"]);
  }, SLOW);

  test("검토 flows-4: 요청에 묶인 한 번짜리 결정을 앱에서 고치거나 비서가 대신해도 묶음을 물려받아 요청이 끝나면 함께 내려간다. 상시 규칙으로 바꾸면 묶지 않는다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "이번 배포 준비해 주세요");
    t.runner.end(t.pm.id);
    const said = await say(t, "이번 배포는 금요일 오후에 해 주세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "이번 배포는 금요일 오후에 한다", request_id: request.id, source_message_id: said.id });
    const [first] = projectRules(t.store).list(t.project.id);
    // 대표가 앱 결정 기록 화면에서 글자를 고친다(대신하기, 종류를 주지 않으면 앞 기록의 종류).
    const edited = writeOwnerRule(t.store, t.project.id, { text: "이번 배포는 금요일 저녁에 한다", supersedes: first!.id }, "macos");
    expect(projectRules(t.store).list(t.project.id)).toEqual([expect.objectContaining({ id: edited.added.id, kind: "decision", requestId: request.id })]);
    // 비서가 그 기록을 다시 대신해도(request_id 를 빠뜨려도) 묶음이 이어진다.
    const again = await say(t, "아니 토요일 오전으로 바꿔 주세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "이번 배포는 토요일 오전에 한다", supersedes: edited.added.id, source_message_id: again.id });
    const [third] = projectRules(t.store).list(t.project.id);
    expect(third).toMatchObject({ text: "이번 배포는 토요일 오전에 한다", requestId: request.id });
    // 상시 규칙으로 바꾸면 요청에 묶지 않는다(대표가 앞으로도 지킬 것으로 정했다).
    const asked = await say(t, "알림 문구도 고쳐 주세요");
    const other = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [asked.id] })).request;
    const bound = await say(t, "알림 문구는 이번엔 존댓말로만");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "알림 문구는 이번엔 존댓말로 쓴다", request_id: other.id, source_message_id: bound.id });
    const boundRule = projectRules(t.store).list(t.project.id).find(r => r.requestId === other.id)!;
    const asRule = writeOwnerRule(t.store, t.project.id, { text: "알림 문구는 늘 존댓말로 쓴다", kind: "rule", supersedes: boundRule.id }, "ios");
    expect(projectRules(t.store).list(t.project.id).find(r => r.id === asRule.added.id)?.requestId ?? null).toBeNull();
    // 요청이 끝나면 물려받은 결정도 내려간다(T13).
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "배포 준비 끝", requestId: request.id });
    expect(projectRules(t.store).list(t.project.id).map(r => r.id)).toEqual([asRule.added.id]);
    expect(t.store.db.query("SELECT removed_by FROM project_rules WHERE id = ?").get(third!.id)).toEqual({ removed_by: REQUEST_CLOSED_BY });
  }, SLOW);
});

describe("T15·T22 board 대기 수와 인계 글", () => {
  test("비서 board: 깨우지 않는 시스템 글은 대기로 세지 않고, 대표에게 뜻 있는 전달만 종류와 함께. 쉬는 팀원의 '지금' 칸은 마지막 일(last)", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    t.store.enqueue({ projectId: t.project.id, memberId: t.pm.id, kind: "system", wake: false, text: "[시스템] 역할 변경 알림(시험)" });
    await t.orch.assign(t.project.id, worker.handle, { text: "첫 일" });
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    await t.orch.assign(t.project.id, worker.handle, { text: "둘째 일" });
    await t.orch.setMemberStatus(t.store.requireMember(t.pm.id), "판 정리 중");
    const board = JSON.parse((await t.call(t.secretary, "board", {})).text) as { team: Record<string, unknown>[] };
    const pm = board.team.find(m => m.role === "PM")!;
    expect(pm).not.toHaveProperty("queued");
    expect(pm.name).toBe("PM");
    const lead = board.team.find(m => m.name === "결제 연동")!;
    expect(lead).toMatchObject({ queued: 1, queuedKinds: "지시 1" });
    // PM 은 쉬는 중이라 '지금' 칸이 아니라 마지막 일이다.
    if (pm.status !== "working") expect(pm).toMatchObject({ last: "판 정리 중" });
  }, SLOW);

  test("비서 CLI 를 바꾸면 인계 글 대신 다음 봉투에 프로젝트 상황이 실리고 빈 칸('현재 상황: .')·겹친 마침표가 없다. 모드를 끄면 총괄 인계 글에 '이제 대표 글에는 post 로 직접 답합니다'", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    t.orch.setProjectNow(t.project.id, "출시 준비 중입니다.");
    await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "codex" });
    // 0.5.0: 비서에게는 설정 인계 글을 주지 않는다. 프로젝트 상황은 다음 봉투의 판 요약에 실린다(앞 대화가 없어 이어받기는 없다).
    expect(t.store.listPending(t.secretary.id).some(d => d.text.includes("CLI 설정 변경"))).toBe(false);
    await t.orch.sendUserMessage(t.project.id, { text: "지금 어디까지 됐어?" });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("지금 어디까지 됐어?")), "비서가 받음");
    const envelope = t.runner.textsTo(t.secretary.id).find(x => x.includes("지금 어디까지 됐어?"))!;
    expect(envelope).toContain("지금 상황: 출시 준비 중입니다.\n");
    expect(envelope).not.toContain(": .");
    t.runner.end(t.secretary.id);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await until(() => t.store.listPending(t.pm.id).some(d => d.kind === "system" && d.text.includes("비서 모드가 꺼져")), "총괄 인계 글");
    const lead = t.store.listPending(t.pm.id).find(d => d.text.includes("비서 모드가 꺼져"))!.text;
    expect(lead).toContain("역할 변경: 비서 모드가 꺼져 다시 대표와 직접 대화하는 총괄입니다. 이제 대표 글에는 post 로 직접 답합니다");
    expect(lead).not.toContain(": .");
  }, SLOW);

  test("켤 때 PM 인계 글의 역할은 'PM' 이다", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const handoff = t.store.listPending(t.pm.id).find(d => d.kind === "system" && d.text.includes("역할 변경: 비서 모드가 켜져"))?.text
      ?? t.runner.textsTo(t.pm.id).find(x => x.includes("역할 변경: 비서 모드가 켜져"));
    expect(handoff).toContain("역할: PM");
    expect(handoff).not.toContain("역할: 총괄");
  }, SLOW);
});

describe("C5 내부 말 숨기기·PM 이름", () => {
  test("stripInternalIds: 괄호째·번호만 지우고 빈칸·구두점을 다듬는다. 경로·다른 낱말 안의 것·번호 없는 줄은 그대로", () => {
    expect(stripInternalIds("직접 말씀하신(#msg_Crlp5Fh0WqPn) 대로 했어요")).toEqual({ text: "직접 말씀하신 대로 했어요", removed: 1 });
    expect(stripInternalIds("요청 #rq_F1wgGfsWe4jR: 메인 페이지 제목 변경").text).toBe("요청: 메인 페이지 제목 변경");
    expect(stripInternalIds("결재 두 건(d_5UTn3x2Jamcx, d_QcdBqxHMFLDZ)을 열었어요").text).toBe("결재 두 건을 열었어요");
    expect(stripInternalIds("자료(f_abcdefgh1234, 첫 화면 시안)를 올렸어요").text).toBe("자료(첫 화면 시안)를 올렸어요");
    expect(stripInternalIds("링크 #/p/x/files/f_abcdefgh1234 와 build_d_abcdefgh1234 는 그대로").removed).toBe(0);
    expect(stripInternalIds("다음과 같습니다:\n- 하나 #dl_abcdefgh1234\n- 둘").text).toBe("다음과 같습니다:\n- 하나\n- 둘");
    expect(stripInternalIds("번호 없는 글.  두 칸 그대로").text).toBe("번호 없는 글.  두 칸 그대로");
  });

  test("0.5.0: 이름처럼 쓴 요청·결재 번호는 그 이름으로 바꾸고 조사를 맞춘다. 번호만 지우면 '요청 번호는 이에요'가 남았다", async () => {
    const names: Record<string, string> = { rq_AbCdEfGh1234: "지도 넣기", d_AbCdEfGh1234: "버튼 색" }, named = (text: string) => stripInternalIds(nameInternalIds(text, id => names[id] ?? null)).text;
    expect(named("요청 번호는 `rq_AbCdEfGh1234`예요")).toBe("요청 번호는 「지도 넣기」예요");
    expect(named("d_AbCdEfGh1234예요")).toBe("「버튼 색」이에요");
    expect(named("#rq_AbCdEfGh1234은 끝났고 d_AbCdEfGh1234를 골라 주세요")).toBe("「지도 넣기」는 끝났고 「버튼 색」을 골라 주세요");
    expect(named("d_AbCdEfGh1234로 물어봤어요")).toBe("「버튼 색」으로 물어봤어요");
    // 이름 옆에 덧붙인 번호와 이름을 모르는 번호, 코드는 예전 그대로다.
    for (const text of ["요청 #rq_AbCdEfGh1234: 지도 넣기", "지도(rq_AbCdEfGh1234)를 넣어요", "rq_Zz11Zz11Zz11은 없어요", "`d_AbCdEfGh1234` 를 찾으세요"]) expect(named(text)).toBe(stripInternalIds(text).text);
    const t = await secretaryOn(), said = await ownerSays(t, "가게 지도 넣어 줘");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], note: "지도 넣기" });
    await t.call(t.secretary, "post", { title: `요청 번호는 \`${request.id}\`예요` });
    expect(t.store.listMessages(t.project.id, { limit: 20 }).findLast(m => m.memberId === t.secretary.id && !m.channel)).toMatchObject({ kind: "진행", title: "요청 번호는 「지도 넣기」예요" });
  });

  test("stripInternalIds(검토 flows-5): 번호는 정확히 12자(대문자·숫자 하나 이상)만. 코드 이름·백틱 코드·URL 안은 그대로, 원래 글머리표는 남긴다", () => {
    // 코드 이름·낱말(8~11자, 12자 소문자)은 번호가 아니다.
    for (const line of ["`msg_template` 파일을 고쳤어요", "dl_firmware 폴더와 rq_handlers 모듈", "d_installation 단계", "r_comments1 과 d_overview2"]) {
      expect(stripInternalIds(line)).toEqual({ text: line, removed: 0 });
    }
    // 백틱 코드·URL 안의 번호 모양은 코드·주소의 일부다.
    for (const line of ["https://example.com/admin?tab=d_AbCdEfGh1234 에서", "https://site.com/page#r_Comments1234", "`d_AbCdEfGh1234` 를 찾으세요"]) {
      expect(stripInternalIds(line)).toEqual({ text: line, removed: 0 });
    }
    expect(stripInternalIds("`rq_AbCdEfGh1234` 와 결재(d_AbCdEfGh1234)")).toEqual({ text: "`rq_AbCdEfGh1234` 와 결재", removed: 1 });
    // 원래 있던 줄머리 글머리표는 남기고, 번호를 지운 자리에서 생긴 쉼표만 지운다.
    expect(stripInternalIds("· 결재 d_AbCdEfGh1234 확인했어요").text).toBe("· 결재 확인했어요");
    expect(stripInternalIds("rq_AbCdEfGh1234, 메인 페이지").text).toBe("메인 페이지");
  });

  test("비서 post 의 내부 번호를 지우고 활동에 센다. 그 턴의 요청 답 글로 잇는다(replyMessageId)", async () => {
    const t = await secretaryOn();
    const said = await say(t, "첫 화면 문구를 바꿔 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const posted = await t.call(t.secretary, "post", { kind: "진행", title: `네, PM에게 맡겼어요(#${request.id})`, body: `말씀(#${said.id})대로 진행할게요` });
    expect(posted.isError).toBeUndefined();
    const message = t.store.listMessagePage(t.project.id, { scope: { kind: "owner" } }).items.find(m => m.memberId === t.secretary.id)!;
    expect(message.title).toBe("네, PM에게 맡겼어요");
    expect(message.body).toBe("말씀대로 진행할게요");
    expect(t.store.listActivity(t.secretary.id).some(a => a.text === "대표에게 보낸 글에서 내부 번호 2개를 지웠습니다")).toBe(true);
    expect(t.orch.ownerRequest(t.project.id, request.id).replyMessageId).toBe(message.id);
    // 비서가 말했으니 턴 끝의 '넘겼습니다' 확인 글은 없다(답 글은 위 글 그대로).
    t.runner.end(t.secretary.id);
    await until(() => t.store.requireMessage(said.id).reply?.state === "replied", "답함");
    expect(t.orch.ownerRequest(t.project.id, request.id).replyMessageId).toBe(message.id);
  }, SLOW);

  test("대표가 보는 서버 글: 요청 기록 글에 번호 없음, PM 턴의 배정 확인은 'PM이 …에게 맡겼습니다', PM 이름 값은 'PM'", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { request } = await handed(t, "회원가입 화면을 다듬어 주세요");
    const record = t.store.requireMessage(t.orch.ownerRequest(t.project.id, request.id).recordMessageId!);
    expect(record.body).toBe("요청: 회원가입 화면을 다듬어 주세요");
    expect(record.body).not.toContain("rq_");
    await t.orch.assign(t.project.id, worker.handle, { text: "회원가입 화면 다듬기" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.store.listMessagePage(t.project.id, { scope: { kind: "team" } }).items.some(m => m.kind === "시스템" && m.body.includes("맡겼습니다")), "배정 확인");
    const ack = t.store.listMessagePage(t.project.id, { scope: { kind: "team" } }).items.find(m => m.kind === "시스템" && m.body.includes("맡겼습니다"))!;
    expect(ack.body).toBe("PM이 결제 연동에게 맡겼습니다: 회원가입 화면 다듬기");
    expect(ack.textCode).toBe("chat.pm_assigned");
    // createMessage 가 PM 의 저장된 이름 값을 'PM' 으로 바꾼다(오류·지연 글).
    const pm = t.store.requireMember(t.pm.id);
    const error = t.store.createMessage({ projectId: t.project.id, memberId: pm.id, who: "시스템", kind: "막힘", text: textRef("chat.member_error", { name: pm.name, error: "exit 1" }) });
    expect(error.body).toBe("PM 오류: exit 1");
    expect(error.textParams).toMatchObject({ name: "PM" });
  }, SLOW);

  test("비서 board(검토 flows-7): PM 이 연 결재의 '물은 이'와 PM 의 팀 소식 글은 'PM'(저장된 이름 아님). 팀장이 연 결재는 팀장 이름 그대로", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const pm = t.store.requireMember(t.pm.id);
    const { decision: byPm } = await t.orch.registerAsk(pm, { title: "배포 날짜", options: [{ k: "a", label: "금요일" }, { k: "b", label: "월요일" }], rec: "a" });
    const { decision: byWorker } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액" }], rec: "a" });
    await t.orch.recordPost(pm, { kind: "진행", title: "배포 준비를 살펴보는 중입니다" });
    type Board = { decisions: { id: string; asked: string }[]; news: { title: string; who: string }[] };
    const board = JSON.parse((await t.call(t.secretary, "board", {})).text) as Board;
    expect(pm.name).not.toBe("PM");
    expect(board.decisions.find(d => d.id === byPm.id)?.asked).toBe("PM");
    expect(board.decisions.find(d => d.id === byWorker.id)?.asked).toBe("결제 연동");
    expect(board.news.find(n => n.title === "배포 준비를 살펴보는 중입니다")?.who).toBe("PM");
    expect(JSON.stringify(board)).not.toContain(pm.name);
  }, SLOW);

  test("조사: 정확히 'PM' 이면 '이·을·은', 'PM' 으로 끝나는 다른 이름·영문 이름은 예전 그대로. pmLabelRef 는 중첩 값도 바꾼다", () => {
    expect(josaKo("PM", "이")).toBe("PM이");
    expect(josaKo("PM", "을")).toBe("PM을");
    expect(josaKo("결제 PM", "이")).toBe("결제 PM가");
    expect(josaKo("API", "이")).toBe("API가");
    expect(renderServerText(textRef("chat.owner_delivery_behind", { name: "PM", since: "오후 3시", what: textRef("word.owner_pm_instruction") }), "ko"))
      .toBe("PM이 오후 3시부터 하던 일을 마치는 중입니다. 그 일이 끝나면 대표 요청을 옮긴 PM 지시가 전달됩니다.");
    const nested = pmLabelRef(textRef("chat.run_interrupted", { name: "시범 웹 총괄", run: "r1", why: textRef("chat.member_error", { name: "시범 웹 총괄", error: "x" }) }), "시범 웹 총괄");
    expect(renderServerText(nested, "ko")).toBe("PM: 실행 r1 중단 — PM 오류: x");
    expect(renderServerText(nested, "en")).toBe("PM: run r1 stopped — PM error: x");
  });

  test("비서 모드의 30분 지연 알림: 대표 글·지시는 전달 번호 없는 글, PM 지시는 'PM 지시'", () => {
    expect(renderServerText(textRef("chat.owner_message_late_plain", { name: "비서" }), "ko")).toBe("비서에게 보낸 대표님 메시지가 30분 넘게 전달되지 않았습니다. 팀 화면에서 비서의 상태를 확인해 주세요.");
    expect(renderServerText(textRef("chat.owner_pm_instruction_late", { name: "결제 연동" }), "ko")).toBe("결제 연동에게 넘긴 대표님 요청(PM 지시)이 30분 넘게 전달되지 않았습니다. 팀 화면에서 결제 연동의 상태를 확인해 주세요.");
    expect(renderServerText(textRef("chat.pm_assigned_queued", { name: "결제 연동", summary: "환불" }), "en")).toBe("The PM handed 결제 연동 a task: 환불 (starts after the current work)");
  });
});

describe("모드 꺼진 프로젝트는 글자 그대로", () => {
  test("총괄의 배정 확인은 '총괄이 …에게 맡겼습니다', 지연 글은 전달 번호가 든 예전 글, 저장된 총괄 이름 그대로, project 사건 없음", async () => {
    const t = await started();
    const worker = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" })).member;
    await t.orch.pump(worker.id);
    const events: WsEvent[] = [];
    const off = t.bus.subscribe(event => events.push(event));
    const said = await t.orch.sendUserMessage(t.project.id, { text: "결제 화면 고쳐 주세요" });
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes("결제 화면")), "총괄이 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "결제 화면 수정" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.store.listMessagePage(t.project.id, { scope: { kind: "owner" } }).items.some(m => m.kind === "시스템" && m.body.includes("맡겼습니다")), "배정 확인");
    const ack = t.store.listMessagePage(t.project.id, { scope: { kind: "owner" } }).items.find(m => m.kind === "시스템" && m.body.includes("맡겼습니다"))!;
    expect(ack.body).toBe("총괄이 결제 연동에게 맡겼습니다: 결제 화면 수정");
    expect(ack.textCode).toBe("chat.assigned");
    const pm = t.store.requireMember(t.pm.id);
    const error = t.store.createMessage({ projectId: t.project.id, memberId: pm.id, who: "시스템", kind: "막힘", text: textRef("chat.member_error", { name: pm.name, error: "exit 1" }) });
    expect(error.body).toBe(`${pm.name} 오류: exit 1`);
    expect(renderServerText(textRef("chat.owner_message_late", { name: pm.name, id: "dl_1" }), "ko")).toBe(`${pm.name}에게 보낸 대표님 메시지가 30분 넘게 전달되지 않았습니다. 전달 #dl_1를 확인해 주세요.`);
    // 꺼진 프로젝트의 요청 표 쓰기(예전에 이은 줄)는 project 사건을 내지 않는다.
    t.store.transaction(() => { secretaryBook(t.store).insertRequest({ projectId: t.project.id, sourceMessageIds: [said.id], secretaryId: null, pmId: pm.id, summary: "예전 요청", quote: said.body, note: null, recordMessageId: null, deliveryId: null }); });
    off();
    expect(events.filter(e => e.type === "project")).toEqual([]);
    expect(t.store.requireProject(t.project.id).secretary).toBeUndefined();
  }, SLOW);
});

describe("R2 요청판 요약·사건·결과 글", () => {
  test("Project.secretary.requests: 열린·막힌 수와 바뀐 때. 한 거래의 여러 바뀜은 project 사건 한 번", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    expect(t.store.requireProject(t.project.id).secretary?.requests).toEqual({ open: 0, blocked: 0, updatedAt: null, lines: { blocked: 0, going: 0, held: 0 } });
    const { request } = await handed(t, "정산 화면 고쳐 주세요");
    expect(t.store.requireProject(t.project.id).secretary?.requests).toMatchObject({ open: 1, blocked: 0 });
    await t.orch.assign(t.project.id, worker.handle, { text: "정산 화면 수정" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(worker.id) && stage(t, request.id) === "in_progress", "팀장 일하는 중");
    const blocked = await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "막힘", title: "정산 API 키가 없습니다" });
    const summary = t.store.requireProject(t.project.id).secretary!.requests!;
    expect(summary).toMatchObject({ open: 1, blocked: 1 });
    // 막힘 결과 글은 막힘을 보고한 팀장 글이다.
    expect(t.orch.ownerRequest(t.project.id, request.id).resultMessageId).toBe(blocked.id);
    // 한 거래에서 여러 번 바뀌어도 사건은 한 번.
    const events: WsEvent[] = [];
    const off = t.bus.subscribe(event => events.push(event));
    t.store.transaction(() => {
      secretaryBook(t.store).markAmended(request.id);
      secretaryBook(t.store).setStage(request.id, "assigned");
      secretaryBook(t.store).setReplyMessage(request.id, blocked.id);
    });
    off();
    const projectEvents = events.filter(e => e.type === "project" && e.project.id === t.project.id) as Extract<WsEvent, { type: "project" }>[];
    expect(projectEvents).toHaveLength(1);
    expect(projectEvents[0]!.project.secretary?.requests).toMatchObject({ open: 1, blocked: 0 });
    const amended = t.orch.ownerRequest(t.project.id, request.id);
    expect(amended.amendedAt).toBeString();
    // 다시 열린(맡김) 요청은 결과 글을 싣지 않는다.
    expect(amended).not.toHaveProperty("resultMessageId");
    // PM 완료 → 결과 글은 PM 의 owner_notify 기록 글, 열린 수 0.
    const done = await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "정산 화면 고침", requestId: request.id });
    expect(t.orch.ownerRequest(t.project.id, request.id).resultMessageId).toBe(done.message.id);
    const closed = t.store.requireProject(t.project.id).secretary!.requests!;
    expect(closed).toMatchObject({ open: 0, blocked: 0 });
    expect(closed.updatedAt! >= summary.updatedAt!).toBe(true);
  }, SLOW);

  test("0.3.0 요청 줄(결과 글 열이 빈 줄)은 소식 항목에서 결과 글을 찾는다. 취소한 요청은 없다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "알림 메일 문구 고쳐 주세요");
    const done = await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "문구 고침", requestId: request.id });
    t.store.db.query("UPDATE owner_requests SET result_message_id = NULL WHERE id = ?").run(request.id);
    expect(t.orch.ownerRequest(t.project.id, request.id).resultMessageId).toBe(done.message.id);
    t.store.db.query("UPDATE owner_requests SET stage = 'dropped' WHERE id = ?").run(request.id);
    expect(t.orch.ownerRequest(t.project.id, request.id)).not.toHaveProperty("resultMessageId");
  }, SLOW);
});

describe("C9 Gemini 비서 MCP 서버 이름", () => {
  test("라이브 홈(~/.iamceo)·홈을 모름이면 iamceo_secretary, 다른 홈이면 홈 해시 8자. 팀장·총괄은 iamceo 그대로. 도구 훅이 그 이름을 안다", () => {
    expect(geminiSecretaryMcpServer(join(homedir(), ".iamceo"))).toBe("iamceo_secretary");
    expect(geminiSecretaryMcpServer(undefined)).toBe("iamceo_secretary");
    const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-c9-")));
    const name = geminiSecretaryMcpServer(home);
    expect(name).toMatch(/^iamceo_secretary_[0-9a-f]{8}$/);
    expect(geminiSecretaryMcpServer(home)).toBe(name);
    expect(geminiSecretaryMcpServer(realpathSync(mkdtempSync(join(tmpdir(), "iamceo-c9b-"))))).not.toBe(name);
    expect(geminiMcpServerName("secretary", home)).toBe(name);
    expect(geminiMcpServerName("worker", home)).toBe("iamceo");
    expect(geminiOwnMcpServers(join(homedir(), ".iamceo"))).toEqual(GEMINI_OWN_MCP_SERVERS);
    expect(geminiOwnMcpServers(home)).toEqual(["iamceo", "iamceo_secretary", name]);
    const script = readFileSync(writeGeminiToolHook(join(home, "run"), { ownServers: geminiOwnMcpServers(home) }), "utf8");
    expect(script).toContain(`const OWN_SERVERS = ${JSON.stringify(["iamceo", "iamceo_secretary", name])};`);
    // 이름을 주지 않으면(라이브 홈과 같은 글자) 예전 스크립트 그대로다.
    const plain = readFileSync(writeGeminiToolHook(join(realpathSync(mkdtempSync(join(tmpdir(), "iamceo-c9c-"))), "run")), "utf8");
    expect(plain).toContain(`const OWN_SERVERS = ${JSON.stringify(GEMINI_OWN_MCP_SERVERS)};`);
  });
});
