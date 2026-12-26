// 0.3.0 비서 모드 2단계 S4: 요청 추적판(.pumasi/secretary/SPEC-0.3.0.md 5장 'request').
// - create: PM 에게 request 전달(깨움) + 팀 소식 기록 글 + 단계 received → accepted → assigned → in_progress → reported, owner_notify 완료 → done + 소식.
// - 막힘 → blocked + 급한 소식, cancel → dropped, 같은 첫 글로 다시 부르면 같은 요청. 비서 턴은 '맡김 = 답함'.
// - PM 의 요청 턴이 처리 없이 끝나면 '요청 처리' 보완, 한 턴의 요청이 여럿이면 request_id 로 고른다. GET /api/projects/:id/requests.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import type { OwnerRequestList } from "../shared/types.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { ApiError } from "../server/store.ts";
import { httpApi, ownerSays, secretaryOn, started, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const codeOf = async (run: () => Promise<unknown> | unknown): Promise<string | null> => {
  try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); }
};

describe("S4 요청 만들기", () => {
  test("create: PM 에게 request 전달 + 팀 소식 기록 글 + 받음 → 접수, 같은 첫 글이면 같은 요청, 비서 턴은 '맡김 = 답함'", async () => {
    const t = await secretaryOn();
    const message = await ownerSays(t, "결제 페이지에 환불 버튼을 넣어 주세요");
    const result = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [`#${message.id}`], note: "환불은 카드 결제만\n부분 환불은 다음에" });
    expect(result.created).toBe(true);
    const request = result.request;
    expect(request.id).toMatch(/^rq_/);
    expect(request).toMatchObject({ sourceMessageIds: [message.id], secretaryId: t.secretary.id, pmId: t.pm.id, quote: "결제 페이지에 환불 버튼을 넣어 주세요", summary: "환불은 카드 결제만", links: [] });
    // 팀 소식의 기록 글: 쓴 이는 비서(직원 칸 없음: 대표 글의 답으로 세지 않는다), 채널 team.
    const record = t.store.requireMessage(request.recordMessageId!);
    // 0.3.1(C5): 대표가 보는 기록 글에는 요청 번호가 없다(값 id 로 앱이 요청판의 줄과 잇는다).
    expect(record).toMatchObject({ channel: "team", who: t.secretary.name, kind: "지시", memberId: null, title: "비서 요청", body: "요청: 환불은 카드 결제만", textParams: { id: request.id } });
    // PM 에게 kind request(깨움, refType message = 기록 글).
    const delivery = t.store.getDelivery(result.deliveryId!)!;
    expect(delivery).toMatchObject({ kind: "request", memberId: t.pm.id, wake: true, refType: "message", refId: record.id });
    expect(delivery.text.split("\n")).toEqual([
      `[비서 요청 #${request.id}] 환불은 카드 결제만`,
      '사용자 요청(원문, 서버 확인): "결제 페이지에 환불 버튼을 넣어 주세요"',
      `#${message.id} ${message.at}`,
      "> 환불은 카드 결제만",
      "> 부분 환불은 다음에",
      "할 일: 환불은 카드 결제만",
    ]);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(`[비서 요청 #${request.id}]`)), "PM 이 받음");
    await until(() => t.orch.ownerRequest(t.project.id, request.id).stage === "accepted", "접수");
    // 같은 첫 글로 다시 부르면 같은 요청(새 전달 없음).
    const again = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    expect(again).toMatchObject({ created: false, deliveryId: result.deliveryId });
    expect(again.request.id).toBe(request.id);
    expect(t.store.listPending(t.pm.id).filter(d => d.kind === "request")).toHaveLength(0);
    // 비서 턴 끝: 대표 대화에 '비서가 PM 에게 요청을 넘겼습니다', 대표 글은 답함(맡김 = 답함).
    t.runner.end(t.secretary.id);
    await until(() => t.store.requireMessage(message.id).reply?.state === "replied", "맡김 = 답함");
    const ack = t.store.listMessagePage(t.project.id, { scope: { kind: "owner" } }).items.find(m => m.kind === "시스템" && m.textCode === "chat.request_handed");
    // 0.3.1(C5): 비서 모드의 PM 은 'PM' 이다. 이 확인 글이 그 요청의 답 글이다(요청 카드가 이 글 아래 붙는다).
    // 0.3.1(검토 talk-9): 해요체('PM에게 맡겼어요: …').
    expect(ack?.body).toBe("PM에게 맡겼어요: 환불은 카드 결제만");
    expect(t.orch.ownerRequest(t.project.id, request.id).replyMessageId).toBe(ack!.id);
    expect(ack?.channel).toBeUndefined();
  });

  test("0.3.5: 한 글의 두 일을 create 둘로 나누면 둘째는 거절하고 대표에게 말을 남기지 않는다. 같은 글로 amend 하면 남은 일이 PM 에게 간다", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "메뉴 페이지 만들고 예약 버그도 고쳐 줘");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], note: "메뉴 페이지 만들기", reply: "네, 메뉴 페이지 맡겼어요" });
    const spoken = () => t.store.listMessages(t.project.id, { limit: 200 }).filter(m => m.memberId === t.secretary.id).map(m => m.body);
    const before = spoken();
    const second = { sourceMessageIds: [said.id], note: "예약 버그", reply: "둘 다 맡겼어요" };
    await expect(t.orch.createOwnerRequest(t.secretary, second)).rejects.toMatchObject({ status: 409, code: "request_source_used", message: expect.stringContaining(`request_id ${request.id}`) });
    expect(spoken()).toEqual(before);
    // 같은 메모로 다시 부른 것(응답이 끊김)은 예전처럼 이미 있는 요청이다.
    expect(await t.orch.createOwnerRequest(t.secretary, { ...second, note: "메뉴 페이지 만들기", reply: null })).toMatchObject({ created: false });

    const amended = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, ...second });
    expect(amended.created).toBe(true);
    const wire = t.store.getDelivery(amended.deliveryId!)!;
    expect(wire).toMatchObject({ kind: "request", memberId: t.pm.id });
    expect(wire.text).toContain(`[비서 요청 덧붙임 #${request.id}]`);
    expect(wire.text).toContain("> 예약 버그");
    expect(wire.text).toContain(`#${said.id}`);
    expect(spoken().filter(x => x.includes("둘 다 맡겼어요"))).toHaveLength(1);
    // 같은 덧붙임을 다시 불러도 두 번 가지 않는다.
    expect(await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, ...second, reply: null })).toMatchObject({ created: false, deliveryId: null });
    expect(t.orch.ownerRequest(t.project.id, request.id).sourceMessageIds).toEqual([said.id]);
  });

  test("0.3.5: 하던 요청에 덧붙인 글로 새 요청도 넘기면, PM 에게 그 글의 다른 부분을 어느 요청에서 다루는지 알린다. 검사를 끄면 예전 글 그대로다", async () => {
    for (const items of ["watch", "off"] as const) {
      const t = await secretaryOn({ settingRows: { checks: { items, text: "off" } } });
      const first = await ownerSays(t, "메뉴 페이지를 만들어 줘");
      const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [first.id], note: "메뉴 페이지 만들기", reply: null });
      const mixed = await ownerSays(t, "아 그리고 가격도 넣어 줘. 예약 버그는 따로 고쳐 줘");
      await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [mixed.id], note: "가격 넣기", reply: null });
      const next = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [mixed.id], note: "예약 버그 고치기", reply: null });
      const text = t.store.getDelivery(next.deliveryId!)!.text, line = `같은 대표 글의 다른 부분은 요청 #${request.id}(메뉴 페이지 만들기) 에서 다룹니다. 이 요청으로는 할 일에 적은 것만 맡기세요\n할 일: `;
      if (items === "off") expect(text).not.toContain("다른 부분은"); else expect(text).toContain(line);
    }
  });

  test("0.5.0: 한 글로 진행 중인 요청 둘을 함께 손보면 요청마다 그 메모로 PM 에게 간다. 메모가 없으면 받지 않고, 같은 덧붙임은 두 번 가지 않는다", async () => {
    const t = await secretaryOn();
    const make = async (say: string, note: string) => (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [(await ownerSays(t, say)).id], note })).request;
    const mail = await make("입고 안내 메일 써 줘", "입고 안내 메일"), chart = await make("재고 차트 만들어 줘", "재고 차트");
    const both = await ownerSays(t, "메일은 반말 말고 존댓말로, 차트는 막대로");
    const wire = async (request: { id: string }, note: string) => t.store.getDelivery((await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [both.id], note, reply: null })).deliveryId!)!.text;
    const first = await wire(mail, "존댓말로");
    expect(first).not.toContain("다른 부분은");
    await expect(t.orch.amendOwnerRequest(t.secretary, { requestId: chart.id, sourceMessageIds: [both.id], reply: "둘 다 전했어요" })).rejects.toMatchObject({ status: 409, code: "request_source_used", message: expect.stringContaining("note") });
    expect(t.store.listMessages(t.project.id, { limit: 50 }).some(m => m.body.includes("둘 다 전했어요"))).toBe(false);
    const second = await wire(chart, "막대 차트로");
    expect(second).toContain(`[비서 요청 덧붙임 #${chart.id}]`);
    expect(second).toContain("> 막대 차트로");
    expect(second).toContain(`같은 대표 글의 다른 부분은 요청 #${mail.id}(입고 안내 메일) 에서 다룹니다. 이 요청에는 비서 메모에 적은 것만 반영하세요\n할 일: `);
    for (const request of [mail, chart]) expect(t.orch.ownerRequest(t.project.id, request.id).sourceMessageIds).toContain(both.id);
    expect(await t.orch.amendOwnerRequest(t.secretary, { requestId: chart.id, sourceMessageIds: [both.id], note: "막대 차트로", reply: null })).toMatchObject({ created: false, deliveryId: null });
  });

  test("0.3.5: 첫 메모가 둘째 일을 말하기만 했으면 넘긴 것이 아니다. 메모 전체가 같을 때만 다시 부른 것으로 본다(여러 줄 메모·인용이 든 대표 글도)", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "> 지난번 말\n메뉴 페이지 만들고 예약 버그도 고쳐 줘");
    const wires = () => t.store.listDeliveries(t.project.id).filter(d => d.kind === "request").length;
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], note: "메뉴 페이지 만들기. 예약 버그는 따로 넘김" });
    const second = { sourceMessageIds: [said.id], note: "예약 버그", reply: null };
    await expect(t.orch.createOwnerRequest(t.secretary, second)).rejects.toMatchObject({ status: 409, code: "request_source_used" });
    expect(await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, ...second })).toMatchObject({ created: true });
    const long = { requestId: request.id, sourceMessageIds: [said.id], note: "예약 버그\n\n> 날짜가 하루 밀린다\n- 아이폰에서만", reply: null };
    expect(await t.orch.amendOwnerRequest(t.secretary, long)).toMatchObject({ created: true });
    const count = wires();
    for (const again of [{ requestId: request.id, ...second }, long]) expect(await t.orch.amendOwnerRequest(t.secretary, again)).toMatchObject({ created: false, deliveryId: null });
    expect(wires()).toBe(count);
  });

  test("assign → 진행 → 팀장 완료(reported) → PM owner_notify 완료(done) + 비서 소식(request_done)", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const message = await ownerSays(t, "환불 버튼 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
    // 그 턴의 요청이 하나면 team_assign 이 저절로 잇는다. PM 이 실은 대표 원문은 지금처럼 대표 글에서 찾는다.
    const assigned = await t.orch.assign(t.project.id, worker.handle, { text: "환불 버튼 추가", userQuote: "환불 버튼 넣어 주세요" }, t.store.requireMember(t.pm.id));
    expect(assigned.requestIds).toEqual([request.id]);
    expect(assigned.verified).toBe(true);
    await until(() => t.orch.ownerRequest(t.project.id, request.id).stage === "in_progress", "진행");
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toEqual([expect.objectContaining({ memberId: worker.id, memberName: "결제 연동", delivered: true, reportedKind: null })]);
    t.runner.end(t.pm.id);
    // 팀장이 그 지시를 받은 턴에서 완료 보고 → reported(PM 이 그 보고를 받으므로 소식은 없다).
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 버튼 추가함" });
    const reported = t.orch.ownerRequest(t.project.id, request.id);
    expect(reported.stage).toBe("reported");
    expect(reported.links[0]).toMatchObject({ reportedKind: "완료" });
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();
    // PM 이 owner_notify(완료, request_id) → done, 팀 소식 기록 글, 비서 소식. 요청의 끝은 막힘처럼 급한 항목이라 120초 창을 기다리지 않고 바로 간다.
    const notified = await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "환불 버튼 준비 끝", body: "카드 결제만 됩니다", requestId: request.id });
    expect(notified.message).toMatchObject({ channel: "team", memberId: t.pm.id, kind: "완료", title: "환불 버튼 준비 끝" });
    expect(notified.request).toMatchObject({ stage: "done", closeNote: "환불 버튼 준비 끝 — 카드 결제만 됩니다" });
    expect(notified.request!.closedAt).not.toBeNull();
    await untilUrgent(t, () => t.store.listPending(t.secretary.id).some(d => d.kind === "news") || t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식] 1건")), "급한 소식");
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식] 1건")), "비서가 소식을 받음");
    const news = t.runner.textsTo(t.secretary.id).find(x => x.includes("[소식] 1건"))!;
    // 0.3.1(T19): 소식 줄의 값은 「」로 감싼다.
    expect(news).toContain(`요청 #${request.id} 「환불 버튼 넣어 주세요」 끝 — PM: 「환불 버튼 준비 끝」 / 「카드 결제만 됩니다」 #${notified.message.id}`);
  });

  test("팀장 막힘 → blocked + 급한 소식(곧바로 비서에게). PM 이 request_id 로 다시 맡기면 assigned", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const message = await ownerSays(t, "정산 화면 고쳐 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id), "PM 이 요청을 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "정산 화면 수정" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    const blocked = await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "막힘", title: "정산 API 키가 없습니다", body: "대표님이 키를 넣어 주셔야 합니다" });
    const after = t.orch.ownerRequest(t.project.id, request.id);
    expect(after).toMatchObject({ stage: "blocked", closeNote: "정산 API 키가 없습니다 — 대표님이 키를 넣어 주셔야 합니다", closedAt: null });
    expect(after.links[0]).toMatchObject({ reportedKind: "막힘", reportMessageId: blocked.id });
    // 급한 항목은 창을 바로 닫아 비서에게 보낸다(30초 틱을 기다리지 않는다).
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식] 1건") && x.includes(`요청 #${request.id}`) && x.includes("막힘")), "급한 소식");
    // 막힌 요청을 PM 이 나중 턴에서 request_id 로 다시 맡기면 assigned.
    const again = await t.orch.assign(t.project.id, worker.handle, { text: "키를 받았으니 다시", requestId: `#${request.id}` }, t.store.requireMember(t.pm.id));
    expect(again.requestIds).toEqual([request.id]);
    expect(["assigned", "in_progress"]).toContain(t.orch.ownerRequest(t.project.id, request.id).stage);
  });

  // 0.4.0: 뒤 작업(하위 에이전트·빌드)을 남긴 Claude 턴은 닫히고, 그 결과 보고는 작업 뒤에 Claude 가 스스로 연 턴에서 온다(열린 실행 없음).
  describe("뒤 작업을 남기고 닫힌 지시의 보고", () => {
    type T = Awaited<ReturnType<typeof secretaryOn>>;
    const leave = (t: T, memberId: string) => { t.runner.busy.delete(memberId); t.runner.cb({ type: "turn_end", memberId, finalText: "", isError: false, reason: "claude_background_task" }); };
    const idle = (t: T, memberId: string) => until(() => !t.store.listPendingExecutions().some(run => run.memberId === memberId), "실행 닫힘");
    /** 요청 하나를 만들어 팀장에게 맡긴다. 팀장은 그 지시로 일하는 중이다. */
    async function assigned(t: T, worker: { id: string; handle: string }, text: string) {
      const message = await t.orch.sendUserMessage(t.project.id, { text });
      await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(text)), "비서가 글을 받음");
      const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id], summary: text });
      t.runner.end(t.secretary.id);
      await t.orch.assign(t.project.id, worker.handle, { text: `할 일: ${text}`, requestId: request.id }, t.store.requireMember(t.pm.id));
      await until(() => t.runner.textsTo(worker.id).some(x => x.includes(`할 일: ${text}`)) && t.orch.ownerRequest(t.project.id, request.id).stage === "in_progress", "팀장이 일을 받음");
      return request;
    }
    const post = (t: T, id: string, kind: "완료" | "막힘", title: string) => t.orch.recordPost(t.store.requireMember(id), { kind, title });
    const stage = (t: T, id: string) => t.orch.ownerRequest(t.project.id, id).stage;

    test("완료는 그 요청에 적혀 보고됨이 되고, 이미 완료를 적은 요청은 다음 보고의 후보가 아니다", async () => {
      const t = await secretaryOn(), worker = await withWorker(t);
      const first = await assigned(t, worker, "환불 버튼");
      leave(t, worker.id); await idle(t, worker.id);
      const done = await post(t, worker.id, "완료", "환불 버튼 추가함");
      expect(t.orch.ownerRequest(t.project.id, first.id)).toMatchObject({ stage: "reported", links: [{ reportedKind: "완료", reportMessageId: done.id }] });
      const second = await assigned(t, worker, "정산 화면");
      leave(t, worker.id); await idle(t, worker.id);
      await post(t, worker.id, "완료", "정산 화면 고침");
      expect(stage(t, second.id)).toBe("reported");
    });
    test("막힘이면 요청이 막힘이 되고 급한 소식이 비서에게 간다", async () => {
      const t = await secretaryOn(), worker = await withWorker(t);
      const request = await assigned(t, worker, "정산 화면");
      leave(t, worker.id); await idle(t, worker.id);
      await post(t, worker.id, "막힘", "정산 키가 없습니다");
      expect(stage(t, request.id)).toBe("blocked");
      await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식]") && x.includes(`요청 #${request.id}`) && x.includes("막힘")), "급한 소식");
    });
    test("기다리는 실행 둘이 서로 다른 요청이면 정하지 않고 PM 에게 넘긴다", async () => {
      const t = await secretaryOn(), worker = await withWorker(t);
      const a = await assigned(t, worker, "환불 버튼");
      leave(t, worker.id); await idle(t, worker.id);
      const b = await assigned(t, worker, "정산 화면");
      leave(t, worker.id); await idle(t, worker.id);
      const report = await post(t, worker.id, "완료", "하나 끝냄");
      expect([stage(t, a.id), stage(t, b.id)]).toEqual(["in_progress", "in_progress"]);
      const text = t.store.listDeliveriesByRef("message", report.id, t.project.id).find(d => d.memberId === t.pm.id)!.text;
      expect(text).toContain(`#${a.id}`); expect(text).toContain(`#${b.id}`);
    });
    /** 이 보고를 전한 PM 의 글(서버가 정하지 못한 요청의 안내가 붙는 곳). */
    const toPm = (t: T, reportId: string) => t.store.listDeliveriesByRef("message", reportId, t.project.id).find(d => d.memberId === t.pm.id)!.text;
    const UNRESOLVED = "서버가 어느 요청의 결과인지 정하지 않았습니다";
    for (const kind of ["막힘", "완료"] as const) for (const closed of [false, true]) {
      test(`뒤에 받은 요청의 후속 보고(${kind})는 아직 도는 앞 요청에 적지 않고 PM 에게 넘긴다(뒤 요청은 ${closed ? "PM 이 끝냄" : "보고됨"})`, async () => {
        const t = await secretaryOn(), worker = await withWorker(t);
        const a = await assigned(t, worker, "환불 버튼");
        leave(t, worker.id); await idle(t, worker.id);
        const b = await assigned(t, worker, "정산 화면");
        await post(t, worker.id, "완료", "정산 화면 고침");
        leave(t, worker.id); await idle(t, worker.id);
        if (closed) await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "정산 화면을 고쳤습니다", requestId: b.id });
        const report = await post(t, worker.id, kind, kind === "막힘" ? "정산 화면 배포 실패" : "정산 화면 배포까지 끝");
        expect([stage(t, a.id), stage(t, b.id)]).toEqual(["in_progress", closed ? "done" : "reported"]);
        expect(t.orch.ownerRequest(t.project.id, a.id).closeNote ?? null).toBeNull();
        const line = toPm(t, report.id).split("\n").find(x => x.includes(UNRESOLVED)) ?? "";
        expect(line).toContain(`#${a.id}`);
        // 이미 끝난 요청은 정하라고 하지 않는다.
        expect(line.includes(`#${b.id}`)).toBe(!closed);
      });
    }
    for (const kind of ["막힘", "완료"] as const) for (const how of ["PM 이 끝낸", "취소된"] as const) {
      test(`${how} 앞 요청의 실행이 남아 있어도 다음 요청의 보고(${kind})는 그 요청에 적는다`, async () => {
        const t = await secretaryOn(), worker = await withWorker(t);
        const a = await assigned(t, worker, "환불 버튼");
        leave(t, worker.id); await idle(t, worker.id);
        if (how === "취소된") {
          const stop = await ownerSays(t, "환불 버튼은 취소할게요");
          await t.orch.cancelOwnerRequest(t.secretary, { requestId: a.id, sourceMessageIds: [stop.id] });
          t.runner.end(t.secretary.id);
          // 0.5.0: 뒤에서 돌던 그 일도 멈추라는 글을 받는다. 그 턴(과 보고 확인)을 마친 뒤 다음 일을 받는다.
          await until(() => t.runner.textsTo(worker.id).some(x => x.includes("뒤에서 돌고 있는 작업")), "멈추라는 글");
          await until(() => {
            if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
            return !t.runner.isBusy(worker.id) && !t.store.listPendingExecutions().some(run => run.memberId === worker.id) && !t.store.listPending(worker.id).some(d => d.wake);
          }, "멈춤 턴 끝");
        } else await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "환불 버튼을 넣었습니다", requestId: a.id });
        const b = await assigned(t, worker, "정산 화면");
        leave(t, worker.id); await idle(t, worker.id);
        const report = await post(t, worker.id, kind, "정산 화면 결과");
        expect([stage(t, a.id), stage(t, b.id)]).toEqual([how === "취소된" ? "dropped" : "done", kind === "막힘" ? "blocked" : "reported"]);
        expect(toPm(t, report.id)).not.toContain(UNRESOLVED);
      });
    }
    test("다른 실행이 열려 있으면 지금처럼 그 실행의 지시에만 적는다. 다른 터미널의 실행은 기다리는 일이 아니다", async () => {
      const t = await secretaryOn(), worker = await withWorker(t);
      const a = await assigned(t, worker, "환불 버튼");
      leave(t, worker.id); await idle(t, worker.id);
      const b = await assigned(t, worker, "정산 화면");
      await post(t, worker.id, "완료", "정산 화면 고침");
      expect([stage(t, a.id), stage(t, b.id)]).toEqual(["in_progress", "reported"]);
      leave(t, worker.id); await idle(t, worker.id);
      t.store.patchMember(worker.id, { paneId: "다른-터미널" });
      await post(t, worker.id, "완료", "늦은 보고");
      expect(stage(t, a.id)).toBe("in_progress");
    });
  });

  test("0.3.2 점검: 막힌 팀장이 결재 답을 받아 다시 일하면 진행으로 돌아가고, 다른 까닭으로 또 막히면 새로 알린다. 모드를 꺼도 끝난 단계는 맞춘다", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const worker = await withWorker(t);
    const message = await ownerSays(t, "정산 화면 고쳐 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id), "PM 이 요청을 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "정산 화면 수정" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    const self = () => t.store.requireMember(worker.id), stage = () => t.orch.ownerRequest(t.project.id, request.id);
    const { decision } = await t.orch.registerAsk(self(), { title: "색을 정해 주세요", options: [{ k: "a", label: "파랑" }, { k: "b", label: "빨강" }] });
    await t.orch.recordPost(self(), { kind: "막힘", title: "색 결정이 필요합니다" });
    expect(stage().stage).toBe("blocked");
    t.runner.end(worker.id);
    await until(() => !t.runner.isBusy(worker.id), "턴 끝");
    await t.orch.answerDecision(decision.id, { choice: "a" });
    await until(() => t.runner.isBusy(worker.id), "답을 받고 다시 일함");
    await until(() => stage().stage === "in_progress", "진행으로 돌아감");
    expect(stage().closeNote).toBeNull();
    await t.orch.recordPost(self(), { kind: "막힘", title: "서버 비밀번호가 없습니다" });
    expect(stage()).toMatchObject({ stage: "blocked", closeNote: "서버 비밀번호가 없습니다" });
    const news = () => t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.secretary.id && d.text.includes("서버 비밀번호가 없습니다")).length;
    await untilUrgent(t, () => news() > 0, "새 막힘 소식");
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await t.orch.recordPost(self(), { kind: "완료", title: "비밀번호를 찾아 끝냈습니다" });
    expect(stage().stage).toBe("reported");
  });

  test("cancel: dropped + PM 에게 취소 알림, 다시 취소하면 그대로, 끝난 요청은 409. PM 의 owner_notify(막힘)도 blocked + 급한 소식", async () => {
    const t = await secretaryOn();
    const first = await ownerSays(t, "로그인 화면 디자인 바꿔 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [first.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.orch.ownerRequest(t.project.id, request.id).stage === "accepted", "접수");
    t.runner.end(t.pm.id);
    const stop = await ownerSays(t, "아까 디자인 건은 취소할게요");
    const cancelled = await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    expect(cancelled.created).toBe(true);
    expect(cancelled.request).toMatchObject({ stage: "dropped", closeNote: "아까 디자인 건은 취소할게요" });
    expect(t.store.getDelivery(cancelled.deliveryId!)).toMatchObject({ kind: "request", memberId: t.pm.id, wake: true });
    expect(t.store.getDelivery(cancelled.deliveryId!)!.text).toStartWith(`[비서 요청 #${request.id} 취소] 로그인 화면 디자인 바꿔 주세요`);
    expect(t.store.requireMessage(t.store.getDelivery(cancelled.deliveryId!)!.refId!)).toMatchObject({ channel: "team", body: "요청 취소: 로그인 화면 디자인 바꿔 주세요" });
    expect(await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] })).toMatchObject({ created: false, deliveryId: null });
    t.runner.end(t.secretary.id);
    // 다른 요청: PM 이 owner_notify(막힘)로 정하면 blocked + 급한 소식.
    const other = await ownerSays(t, "알림 메일 문구 고쳐 주세요");
    const second = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [other.id] })).request;
    t.runner.end(t.secretary.id);
    const pm = t.store.requireMember(t.pm.id);
    await t.orch.ownerNotify(pm, { kind: "막힘", title: "메일 발송 계정이 없습니다", requestId: second.id });
    expect(t.orch.ownerRequest(t.project.id, second.id)).toMatchObject({ stage: "blocked", closeNote: "메일 발송 계정이 없습니다" });
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식]") && x.includes(`요청 #${second.id}`) && x.includes("막힘")), "급한 소식");
    // 끝난 요청은 취소하지 못한다.
    await t.orch.ownerNotify(pm, { kind: "완료", title: "계정 받아 고쳤습니다", requestId: second.id });
    expect(t.orch.ownerRequest(t.project.id, second.id).stage).toBe("done");
    expect(await codeOf(() => t.orch.cancelOwnerRequest(t.secretary, { requestId: second.id, sourceMessageIds: [other.id] }))).toBe("request_closed");
  });
});

describe("S4 PM 턴", () => {
  test("한 턴에 요청이 여럿이면 request_id 로 고르고, 없으면 그 턴의 모든 요청에 잇는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    // PM 을 다른 일로 바쁘게 해 두 요청이 한 봉투로 나가게 한다(비상구로 대표가 PM 에게 직접).
    await t.orch.sendUserMessage(t.project.id, { text: "PM 에게 직접: 배포 일정 알려 주세요", targetMemberId: t.pm.id });
    await until(() => t.runner.isBusy(t.pm.id), "PM 일하는 중");
    const a = await ownerSays(t, "첫째 일: 장바구니 고치기");
    const b = await t.orch.sendUserMessage(t.project.id, { text: "둘째 일: 쿠폰 넣기" });
    const ra = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [a.id] })).request;
    const rb = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [b.id] })).request;
    t.runner.end(t.pm.id);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(ra.id) && x.includes(rb.id)), "두 요청이 한 봉투로");
    const pm = t.store.requireMember(t.pm.id);
    expect((await t.orch.assign(t.project.id, worker.handle, { text: "쿠폰", requestId: rb.id }, pm)).requestIds).toEqual([rb.id]);
    expect(t.orch.ownerRequest(t.project.id, ra.id).links).toEqual([]);
    expect((await t.orch.assign(t.project.id, worker.handle, { text: "둘 다 확인" }, pm)).requestIds?.sort()).toEqual([ra.id, rb.id].sort());
    expect(t.orch.ownerRequest(t.project.id, ra.id).links).toHaveLength(1);
    expect(t.orch.ownerRequest(t.project.id, rb.id).links).toHaveLength(2);
  });

  test("PM 의 요청 턴이 team_assign·post·owner_notify 없이 끝나면 '요청 처리' 보완을 받는다", async () => {
    const t = await secretaryOn();
    const message = await ownerSays(t, "검색창 자동 완성 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
    t.runner.end(t.pm.id);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("보고 보완: 실행") && x.includes(`받은 비서 요청(#${request.id})을 처리한 흔적 없이`)), "요청 처리 보완");
    const text = t.runner.textsTo(t.pm.id).find(x => x.includes("받은 비서 요청"))!;
    expect(text).toContain("owner_notify(완료, request_id)");
  });

  test("비서 소식으로 깬 비서 턴과, 처리한 PM 턴에는 보완이 없다", async () => {
    const t = await secretaryOn();
    const message = await ownerSays(t, "문의 폼 고쳐 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id), "PM 이 요청을 받음");
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "알림", title: "내일 오전에 맡기겠습니다", requestId: request.id });
    const sent = t.runner.textsTo(t.pm.id).length;
    t.runner.end(t.pm.id);
    await Bun.sleep(50);
    expect(t.runner.textsTo(t.pm.id).slice(sent).some(x => x.includes("보고 보완"))).toBe(false);
    // 알림은 단계를 바꾸지 않는다(접수 그대로).
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("accepted");
  });
});

describe("S4 검사·읽기", () => {
  test("거절: 비서가 아닌 이·대표 글이 아닌 것·글 수·모드 꺼짐, owner_notify 는 PM 만, request_id 는 PM 만", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const message = await ownerSays(t, "요청 검사용 대표 글");
    expect(await codeOf(() => t.orch.createOwnerRequest(t.store.requireMember(t.pm.id), { sourceMessageIds: [message.id] }))).toBe("secretary_only");
    const reply = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "알림", title: "비서 글", body: "비서가 쓴 글" });
    expect(await codeOf(() => t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [reply.id] }))).toBe("request_source_not_owner");
    expect(await codeOf(() => t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [] }))).toBe("request_sources_invalid");
    expect(await codeOf(() => t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: ["a", "b", "c", "d", "e", "f"] }))).toBe("request_sources_invalid");
    expect(await codeOf(() => t.orch.ownerNotify(t.secretary, { kind: "알림", title: "비서는 못 쓴다" }))).toBe("pm_only");
    expect(await codeOf(() => t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "알림", title: "x", requestId: "rq_none" }))).toBe("request_not_found");
    expect(await codeOf(() => t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "알림", title: "  " }))).toBe("owner_notify_empty");
    expect(await codeOf(() => t.orch.cancelOwnerRequest(t.secretary, { requestId: "rq_none", sourceMessageIds: [message.id] }))).toBe("request_not_found");
    t.runner.end(t.secretary.id);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(await codeOf(() => t.orch.createOwnerRequest(t.store.requireMember(t.secretary.id), { sourceMessageIds: [message.id] }))).toBe("secretary_mode_off");
    // 모드가 꺼진 총괄은 owner_notify·request_id 를 쓰지 못한다(도구도 열리지 않는다, S8).
    expect(await codeOf(() => t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "알림", title: "x" }))).toBe("pm_only");
    const worker = (await t.orch.addMember(t.project.id, { name: "검사 팀장", handle: "chk" })).member;
    expect(await codeOf(() => t.orch.assign(t.project.id, worker.handle, { text: "x", requestId: "rq_x" }, t.store.requireMember(t.pm.id)))).toBe("pm_only");
  });

  test("모드가 꺼진 프로젝트: 지시·보고가 요청에 잇지 않고 요청 줄도 없다", async () => {
    const t = await started();
    const worker = (await t.orch.addMember(t.project.id, { name: "보통 팀장", handle: "plain" })).member;
    await t.orch.pump(worker.id);
    const assigned = await t.orch.assign(t.project.id, worker.handle, { text: "보통 지시" }, t.store.requireMember(t.pm.id));
    expect(assigned.requestIds).toBeUndefined();
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "보통 완료" });
    expect(t.orch.ownerRequests(t.project.id)).toEqual({ open: [], closed: [] });
    expect(t.store.db.query("SELECT COUNT(*) AS n FROM owner_requests").get()).toEqual({ n: 0 });
  });

  test("30분 지연 알림 대상에 비서 요청이 든다", async () => {
    const t = await secretaryOn();
    await t.orch.sendUserMessage(t.project.id, { text: "PM 에게 직접: 잠깐 이것부터", targetMemberId: t.pm.id });
    await until(() => t.runner.isBusy(t.pm.id), "PM 일하는 중");
    const message = await ownerSays(t, "지연 시험용 요청");
    const { request, deliveryId } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id] });
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("received");
    expect(t.store.listDelayedDeliveries(Date.now() + 31 * 60_000).map(d => d.id)).toContain(deliveryId!);
  });

  test("GET /api/projects/:id/requests: 열린 것 전부 + 끝난 것(최근 것부터), 모르는 쿼리·프로젝트는 거절", async () => {
    const t = await secretaryOn();
    const api = await httpApi(t);
    const m1 = await ownerSays(t, "첫 요청 글");
    const r1 = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [m1.id] })).request;
    const m2 = await t.orch.sendUserMessage(t.project.id, { text: "둘째 요청 글" });
    const r2 = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [m2.id] })).request;
    const m3 = await t.orch.sendUserMessage(t.project.id, { text: "셋째 요청 글" });
    const r3 = (await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [m3.id] })).request;
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: r2.id, sourceMessageIds: [m2.id] });
    await Bun.sleep(5);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "셋째 끝", requestId: r3.id });
    const response = await api("GET", `/api/projects/${t.project.id}/requests`);
    expect(response.status).toBe(200);
    const list = await response.json() as OwnerRequestList;
    expect(list.open.map(r => r.id)).toEqual([r1.id]);
    expect(list.closed.map(r => [r.id, r.stage])).toEqual([[r3.id, "done"], [r2.id, "dropped"]]);
    expect(list.open[0]).toMatchObject({ summary: "첫 요청 글", quote: "첫 요청 글", links: [] });
    expect((await api("GET", `/api/projects/${t.project.id}/requests?x=1`)).status).toBe(400);
    expect((await api("GET", `/api/projects/nope/requests`)).status).toBe(404);
  });
});
