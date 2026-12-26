// 0.3.1 3차 실측 고침 — 엔진(v031/measure-031-r3.md §5 N2·N3·N9·N11). 꼬리 끊기(N4·N7)·소식 끝 글 kind(N8)는 v031-secretary-conversation,
// 비서 기본 모델(N5)·소식 붙잡기(N12)는 v031-engine2 에 있다.
// - N2: 비서 모드 PM 의 결재 직후 미루기(ask_hold)는 그 결재를 연 턴의 요청 보고만 미룬다. 다른 깨우는 전달로 턴이 열리면 미룬 보고도 함께 싣는다. 모드가 꺼지면 그대로.
// - N3: 취소 멈춤이 팀원의 턴이 막 시작되는 중이라 미뤄졌으면, 그 턴이 시작될 때(일하는 중 알림) 한 번 더 멈춘다.
// - N9: 다시 묶은 대표 글 사본이 줄에 서는 동안에도 앞 글의 답 상태는 '읽는 중'이고 읽은 때는 처음 그대로다.
// - N11: 설정 바꾸기 인계 글은 준비 턴 봉투에 싣지 않고 다음 대표 글 봉투로 간다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PREP_TURN_TEXT } from "../server/secretary-conversation.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;
const textsTo = (t: On, id: string) => t.runner.textsTo(id);
const activity = (t: On, id: string) => t.store.listActivity(id, 300).map(a => a.text);
const stage = (t: On, id: string) => t.orch.ownerRequest(t.project.id, id).stage;

async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}

/** 비서가 대표 글을 요청으로 넘기고 턴을 끝낸 뒤, PM 이 그 요청을 받아 일하는 중이 될 때까지. */
async function handed(t: On, text: string) {
  const said = await say(t, text);
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
  t.runner.end(t.secretary.id);
  await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
  return { said, request };
}

/** PM 의 지금 턴(과 뒤따르는 보고 보완 턴)을 끝내 쉬게 한다. */
async function pmIdle(t: On) {
  for (let i = 0; i < 20; i++) {
    if (!t.runner.isBusy(t.pm.id) && !t.store.listPending(t.pm.id).some(d => d.wake)) { await Bun.sleep(30); if (!t.runner.isBusy(t.pm.id)) return; }
    if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
    await Bun.sleep(40);
  }
}

describe("N2: 비서 모드 PM 의 결재 직후 미루기", () => {
  test("결재를 연 턴의 요청 보고는 미루고, 다른 요청의 팀장 완료 보고는 곧바로 넣으며 미룬 보고도 그 봉투에 함께 싣는다", async () => {
    const t = await secretaryOn();
    const title = await withWorker(t, "제목 수정", "title");
    const menu = await withWorker(t, "메뉴 페이지", "menu");
    for (const w of [title, menu]) if (t.runner.isBusy(w.id)) t.runner.end(w.id);
    // 요청 X: 제목 바꾸기 → 제목 팀장.
    const x = (await handed(t, "메인 제목을 오늘의 커피로 바꿔 줘")).request;
    await t.orch.assign(t.project.id, title.handle, { text: "메인 제목 바꾸기" }, t.store.requireMember(t.pm.id));
    await pmIdle(t);
    await until(() => stage(t, x.id) === "in_progress" && t.runner.isBusy(title.id), "제목 팀장 일하는 중");
    // 요청 Y: 메뉴 페이지 → 메뉴 팀장. 그 턴에서 PM 이 결재를 연다.
    const y = (await handed(t, "메뉴 페이지도 만들어 줘")).request;
    await t.orch.assign(t.project.id, menu.handle, { text: "메뉴 페이지 만들기" }, t.store.requireMember(t.pm.id));
    await t.orch.registerAsk(t.store.requireMember(t.pm.id), { title: "메인의 아메리카노 가격도 4,500원으로 바꿀까요?", options: [{ k: "a", label: "바꾸기" }, { k: "b", label: "그대로" }], rec: "a" });
    t.runner.end(t.pm.id);
    await until(() => !t.runner.isBusy(t.pm.id) && stage(t, y.id) === "in_progress" && t.runner.isBusy(menu.id), "PM 쉼·메뉴 팀장 일하는 중");

    // 같은 요청(Y)의 완료 보고는 결재 답을 기다리며 미룬다(0.2.7 그대로).
    await t.orch.recordPost(t.store.requireMember(menu.id), { kind: "완료", title: "메뉴 페이지를 만들었습니다" });
    t.runner.end(menu.id);
    await until(() => t.store.pumpVerdict(t.pm.id)?.code === "ask_hold", "같은 요청의 보고는 미룸");
    await Bun.sleep(200);
    expect(textsTo(t, t.pm.id).some(x => x.includes("메뉴 페이지를 만들었습니다"))).toBe(false);

    // 다른 요청(X)의 완료 보고는 곧바로 들어간다(예전에는 결재 답을 3분까지 기다려 대표 소식이 1.5~2.5분 늦었다). 턴이 열리니 미룬 Y 보고도 함께 간다.
    await t.orch.recordPost(t.store.requireMember(title.id), { kind: "완료", title: "메인 제목을 바꿨습니다" });
    t.runner.end(title.id);
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes("메인 제목을 바꿨습니다")), "다른 요청의 보고는 곧바로", 3_000);
    const envelope = textsTo(t, t.pm.id).find(x => x.includes("메인 제목을 바꿨습니다"))!;
    expect(envelope).toContain("메뉴 페이지를 만들었습니다");
  }, SLOW);

  test("모드가 꺼진 프로젝트의 총괄은 0.2.7 그대로 결재 답을 기다리는 동안 팀장 보고를 미룬다", async () => {
    const t = await started();
    const worker = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" })).member;
    await t.orch.pump(worker.id);
    if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
    await t.orch.assign(t.project.id, worker.handle, { text: "결제 버튼 달기" });
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    // 총괄이 결재를 올리고 턴을 끝낸다.
    await t.orch.sendUserMessage(t.project.id, { text: "결제 수단은 뭐로 할까?" });
    await until(() => t.runner.isBusy(t.pm.id), "총괄 일하는 중");
    await t.orch.registerAsk(t.store.requireMember(t.pm.id), { title: "결제 수단", options: [{ k: "a", label: "카드" }, { k: "b", label: "계좌" }], rec: "a" });
    t.runner.end(t.pm.id);
    await until(() => !t.runner.isBusy(t.pm.id), "총괄 쉼");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "결제 버튼을 달았습니다" });
    t.runner.end(worker.id);
    await until(() => t.store.pumpVerdict(t.pm.id)?.code === "ask_hold", "보고 미룸");
    await Bun.sleep(200);
    expect(textsTo(t as unknown as On, t.pm.id).some(x => x.includes("결제 버튼을 달았습니다"))).toBe(false);
  }, SLOW);
});

describe("N3: 턴이 막 시작되는 중에 온 취소", () => {
  test("멈춤이 '수신 확인 중'으로 미뤄졌으면 그 팀장이 일하는 중을 알릴 때 한 번 더 멈춰 취소 알림이 곧바로 들어간다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 화면", "site");
    if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
    const { request } = await handed(t, "메뉴 페이지에 디저트 칸 추가해 줘");
    await t.orch.assign(t.project.id, worker.handle, { text: "디저트 칸 추가" }, t.store.requireMember(t.pm.id));
    await pmIdle(t);
    await until(() => t.runner.isBusy(worker.id) && textsTo(t, worker.id).some(x => x.includes("디저트 칸 추가")), "팀장이 지시를 받음");
    // 대표가 취소한 순간 그 팀장의 봉투는 아직 수신 확인 중이었다(실측 B2 Q9x).
    const blocker = spyOn(t.orch, "urgentBlocker").mockImplementationOnce(() => "receipt_check");
    const stop = await say(t, "아 디저트는 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    blocker.mockRestore();
    expect(stage(t, request.id)).toBe("dropped");
    expect(t.runner.isBusy(worker.id)).toBe(true);
    expect(textsTo(t, worker.id).some(x => x.includes("대표가 이 일을 취소했습니다"))).toBe(false);
    // 턴이 시작돼 CLI 가 일하는 중을 알린다: 한 번 더 멈춘다.
    t.runner.cb({ type: "status", memberId: worker.id, status: "working" });
    await until(() => textsTo(t, worker.id).some(x => x.includes("대표가 이 일을 취소했습니다")), "취소 알림이 곧바로 들어감", 3_000);
    expect(activity(t as On, worker.id).some(x => x.includes("하던 턴을 멈췄습니다"))).toBe(true);
  }, SLOW);

  test("다시 멈추기는 취소된 요청의 일을 실은 턴만이다(취소 알림이 이미 들어갔거나 다른 일의 턴이면 멈추지 않는다)", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 화면", "site");
    if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
    const { request } = await handed(t, "메뉴 페이지에 디저트 칸 추가해 줘");
    await t.orch.assign(t.project.id, worker.handle, { text: "디저트 칸 추가" }, t.store.requireMember(t.pm.id));
    await pmIdle(t);
    await until(() => t.runner.isBusy(worker.id), "팀장이 지시를 받음");
    const blocker = spyOn(t.orch, "urgentBlocker").mockImplementationOnce(() => "busy_unconfirmed");
    const stop = await say(t, "디저트는 취소할게");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    blocker.mockRestore();
    // 그 턴이 스스로 끝나 취소 알림이 들어갔다. 뒤에 오는 일하는 중 알림은 아무것도 멈추지 않는다.
    t.runner.end(worker.id);
    await until(() => t.runner.isBusy(worker.id) && textsTo(t, worker.id).some(x => x.includes("대표가 이 일을 취소했습니다")), "취소 알림 들어감");
    const interrupts = spyOn(t.runner, "interrupt");
    t.runner.cb({ type: "status", memberId: worker.id, status: "working" });
    await Bun.sleep(100);
    expect(interrupts).not.toHaveBeenCalled();
    interrupts.mockRestore();
  }, SLOW);
});

describe("N9: 다시 묶기 동안의 '읽는 중'", () => {
  test("다시 묶은 사본이 줄에 서는 동안 앞 글은 '읽는 중'(working)이고, 사본이 들어간 뒤에도 읽은 때는 처음 그대로다", async () => {
    const t = await secretaryOn();
    for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
    // 멈춤을 늦게 끝낸다(멈춘 턴이 끝나기 전에 사본이 줄에 서 있는 동안을 본다).
    let release: (() => void) | null = null;
    const interrupt = spyOn(t.runner, "interrupt").mockImplementation(async m => { release = () => t.runner.end(m.id); });
    const first = await ownerSays(t, "메뉴 페이지 만들어 줘");
    const reply = () => t.store.getMessage(first.id)!.reply!;
    // 실행기가 '일하는 중'을 알린다(실행 기록이 running 이 되어 답 상태가 working·readAt).
    await until(() => !["queued", "behind", "waking", "checking"].includes(reply()?.state ?? "queued"), "넣음");
    t.runner.cb({ type: "status", memberId: t.secretary.id, status: "working" });
    await until(() => reply().state === "working" && !!reply().readAt, "첫 글 읽는 중");
    const readAt = reply().readAt!;
    await Bun.sleep(20);
    const second = await t.orch.sendUserMessage(t.project.id, { text: "아메리카노 4500원" });
    await until(() => !!release, "다시 묶기 멈춤");
    // 사본이 줄에 서 있다: '읽는 중' 그대로, 읽은 때도 그대로.
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === first.id)).toBe(true);
    expect(reply()).toMatchObject({ state: "working", readAt });
    release!();
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${first.id}`) && x.includes(`#${second.id}`)), "두 글이 한 봉투로");
    await until(() => reply().state === "working", "다시 읽는 중");
    expect(reply().readAt).toBe(readAt);
    interrupt.mockRestore();
  }, SLOW);
});

describe("N11: 준비 턴 봉투와 설정 인계 글", () => {
  test("모델을 바꿔도 비서에게 인계 글을 주지 않는다. 준비 턴이 두고 간 안내 글은 정체 알림 없이 다음 대표 글 봉투에 실린다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true } } });
    mkdirSync(join(t.home, "cache"), { recursive: true });
    writeFileSync(join(t.home, "cache", "gemini-models.json"), JSON.stringify({ v: 1, models: [
      { value: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "medium", "high"] },
      { value: "gemini-4-carbon", label: "Gemini Carbon", efforts: ["low", "medium", "high"] },
    ] }));
    const preps = () => textsTo(t, t.secretary.id).filter(x => x.includes(PREP_TURN_TEXT));
    await until(() => t.runner.isBusy(t.secretary.id) && preps().length === 1, "첫 준비 턴");
    t.runner.end(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "준비 턴 끝");
    await t.orch.patchMemberConfig(t.secretary.id, { modelOverride: "gemini-4-carbon", effortOverride: "low" });
    t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", wake: false, text: "[시스템] 참고할 안내 글" });
    await until(() => preps().length === 2, "다시 띄운 뒤 준비 턴");
    const prep = preps()[1]!;
    expect(prep).not.toMatch(/모델 변경|effort 변경|board 도구로|참고할 안내 글/);
    expect(t.store.listPending(t.secretary.id).map(d => d.text)).toEqual(["[시스템] 참고할 안내 글"]);
    // 실제 CLI 처럼 턴이 시작했다는 관측을 준다(실행 기록에 시작 시각이 남는다).
    const turn = () => t.store.listPendingExecutions().find(run => run.memberId === t.secretary.id);
    await until(() => !!turn()?.inputReceivedAt, "준비 턴 글이 들어감");
    await until(() => { t.runner.cb({ type: "activity", memberId: t.secretary.id, kind: "text", text: "네" }); return !!turn()?.startedAt; }, "준비 턴 시작");
    t.runner.end(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "준비 턴 끝");
    // 일부러 남긴 글이다: 대표가 한동안 말하지 않아도 '전달 확인 필요'가 아니라 '다음 턴에 함께'다.
    const kept = t.store.listPending(t.secretary.id).find(d => !d.wake && d.text.includes("참고할 안내 글"))!;
    await until(() => t.store.deliveryWait(kept).waitReason !== "receipt_check", "준비 턴의 수신 확인 끝");
    expect(t.store.deliveryWait(kept).waitReason).toBe("next_turn");
    for (const minutes of [2, 5, 60]) t.store.detectDeliveryStalls(Date.now() + minutes * 60_000);
    expect(t.store.listMessages(t.project.id).some(m => m.id === `msg_delivery_stalled_${kept.id}`)).toBe(false);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`)), "대표 글 봉투");
    expect(textsTo(t, t.secretary.id).find(x => x.includes(`#${said.id}`))).toContain("참고할 안내 글");
  }, SLOW);
});

describe("4차 확인 새 문제 2: 비서 모드 팀장의 결재 직후 미루기", () => {
  test("팀장이 결재를 연 뒤 PM 이 다른 요청 일을 같은 팀장에게 맡기면 그 지시는 미루지 않는다", async () => {
    const t = await secretaryOn();
    const site = await withWorker(t, "웹페이지 제작", "site");
    if (t.runner.isBusy(site.id)) t.runner.end(site.id);
    // 요청 X: 메인 가격 → 팀장. 팀장이 그 일에서 결재를 열고 턴을 끝낸다.
    const x = (await handed(t, "메인의 아메리카노 값을 바꿔 줘")).request;
    await t.orch.assign(t.project.id, site.handle, { text: "아메리카노 값 바꾸기" }, t.store.requireMember(t.pm.id));
    await pmIdle(t);
    await until(() => stage(t, x.id) === "in_progress" && t.runner.isBusy(site.id), "팀장 일하는 중");
    await t.orch.registerAsk(t.store.requireMember(site.id), { title: "아메리카노 값을 4,500원으로 할까요?", options: [{ k: "a", label: "4,500원" }, { k: "b", label: "그대로" }], rec: "a" });
    t.runner.end(site.id);
    await until(() => !t.runner.isBusy(site.id), "팀장 쉼(결재 기다림)");
    // 요청 Y: 소개 페이지 전화번호 → PM 이 같은 팀장에게 맡긴다. 예전에는 ask_hold 로 3분 미뤄졌다(실측 168.9초).
    const y = (await handed(t, "소개 페이지 옛 전화번호 빼 줘")).request;
    await t.orch.assign(t.project.id, site.handle, { text: "옛 전화번호 빼기" }, t.store.requireMember(t.pm.id));
    await until(() => t.runner.isBusy(site.id) && textsTo(t, site.id).some(x => x.includes("옛 전화번호 빼기")), "다른 요청의 지시는 곧바로", 3_000);
    expect(t.store.pumpVerdict(site.id)?.code).not.toBe("ask_hold");
    expect(stage(t, y.id)).toBe("in_progress");
  }, SLOW);
});
