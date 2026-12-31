// 0.3.0 비서 모드 3단계 S8: 도구(.pumasi/secretary/SPEC-0.3.0.md 5장 '도구 목록').
// - 도구 목록: 비서는 SECRETARY_TOOLS 만, 모드 켜진 프로젝트의 PM 은 CONDUCTOR_TOOLS − rule + owner_notify, 꺼진 프로젝트의 총괄은 지금 그대로(스키마까지).
// - 권한 경계: 목록 밖 도구는 쓸 수 없다. 팀 도구(team_assign·team_sleep·team_resume·team_close·team_model·team_compact·ask_close 후속)는 비서를 고르지 못하고,
//   명부(roster)에는 비서가 없다.
// - 비서 post(대표 대화, PM 보고 없음)·비서 board(결재 선택지·요청·팀·팀 소식)·request·requests·decision_answer·owner_notify·team_assign 의 request_id.
// - PM 에게 가는 급한 지시 응답의 '대표에게 이대로 알리세요'는 owner_notify 로 바뀐다(꺼진 총괄은 그대로).
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { CONDUCTOR_TOOLS, PM_TOOLS, SECRETARY_TOOLS, WORKER_TOOLS, type Member } from "../shared/types.ts";
import { listAgentTools } from "../server/agent-tools.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { withoutNewFeatures } from "./fixtures/capabilities.ts";
import { ownerSays, secretaryOn, started, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const props = (tools: { name: string; inputSchema: unknown }[], name: string) =>
  Object.keys((tools.find(t => t.name === name)!.inputSchema as { properties: Record<string, unknown> }).properties);

const refused = (name: string) => ({ text: `쓸 수 없는 도구입니다: ${name}`, isError: true });

describe("S8 도구 목록", () => {
  test("비서는 SECRETARY_TOOLS 만, PM 은 −rule +owner_notify, 팀장은 그대로, 꺼진 프로젝트의 총괄은 스키마까지 지금 그대로", async () => {
    // 0.3.5: 자동 검사를 끈 모양이다(켰을 때의 칸과 request_items 는 tests/checks-tools-shape.test.ts).
    const t = await secretaryOn({ settingRows: { checks: { items: "off", text: "off" } } });
    const worker = await withWorker(t);
    const tools = async (m: Member) => t.orch.listAgentTools(t.store.requireMember(m.id));
    expect((await tools(t.secretary)).map(x => x.name)).toEqual([...SECRETARY_TOOLS, "schedule", "remember", "first_talk", "recall"]);
    expect(await withoutNewFeatures(async () => (await tools(t.secretary)).map(x => x.name))).toEqual([...SECRETARY_TOOLS]);
    expect(SECRETARY_TOOLS).toEqual(["post", "board", "request", "requests", "rule", "decision_answer"]);
    expect((await tools(t.pm)).map(x => x.name)).toEqual([...WORKER_TOOLS, ...CONDUCTOR_TOOLS.filter(n => n !== "rule"), "owner_notify"]);
    expect(PM_TOOLS).toEqual(["owner_notify", "request_items"]);
    expect((await tools(worker)).map(x => x.name)).toEqual([...WORKER_TOOLS, "run"]);
    // PM 의 team_assign 은 request_id 를 받는다. 비서의 rule·post 는 비서 판이다.
    expect(props(await tools(t.pm), "team_assign")).toEqual(["member", "text", "user_quote", "parallel", "urgent", "attachments", "request_id", "amends", "when"]);
    expect(props(await tools(t.pm), "owner_notify")).toEqual(["kind", "title", "body", "request_id", "decision_id", "urgent"]);
    // 0.3.1(T13): 비서의 rule 은 kind decision 을 요청에 묶는 request_id 를 받는다.
    expect(props(await tools(t.secretary), "rule")).toEqual(["action", "kind", "text", "reason", "supersedes", "request_id", "id", "source_message_id", "user_quote"]);
    // 0.3.1(T06): PM 의 team_add·team_resume 도 첫 지시를 요청에 잇는 request_id 를 받는다.
    expect(props(await tools(t.pm), "team_add").at(-1)).toBe("request_id");
    expect(props(await tools(t.pm), "team_resume")).toEqual(["member", "first_instruction", "request_id"]);
    // 0.3.1(R5): 비서 post 에 빠른 답 단추(choices).
    expect(props(await tools(t.secretary), "post")).toEqual(["report_id", "kind", "title", "body", "decision_id", "file_ids", "choices", "sources"]);
    // 0.3.1(C2·C3): request 는 reply(대표에게 할 한 줄)를 받고 action 에 amend 가 있다. 0.5.1: 시킨 일을 나누는 items, 미루거나 다시 시작할 일을 고르는 tasks.
    expect(props(await tools(t.secretary), "request")).toEqual(["action", "source_message_ids", "note", "items", "tasks", "request_id", "user_quote", "reply"]);
    expect(props(await tools(t.secretary), "requests")).toEqual(["request_id"]);
    expect(props(await tools(t.secretary), "decision_answer")).toEqual(["decision_id", "choice", "note", "items", "source_message_id", "user_quote"]);

    const off = await started();
    const lead = off.store.requireMember(off.pm.id);
    const offTools = await off.orch.listAgentTools(lead);
    expect(offTools.map(x => x.name)).toEqual([...WORKER_TOOLS, ...CONDUCTOR_TOOLS]);
    // 저장소 없이 만든 목록(모드를 모르는 예전 길)과 설명·스키마까지 같다.
    expect(offTools).toEqual(listAgentTools(lead));
    expect(props(offTools, "team_assign")).toEqual(["member", "text", "user_quote", "parallel", "urgent", "attachments"]);
    expect(props(offTools, "rule")).toEqual(["action", "text", "id", "user_quote"]);
    expect(props(offTools, "team_add")).not.toContain("request_id");
    expect(props(offTools, "team_resume")).toEqual(["member", "first_instruction"]);
    expect(props(offTools, "post")).toEqual(["report_id", "kind", "title", "body", "file_ids", "decision_id", "group", "supersedes", "corrects_message_id"]);
    // 모드 켜진 프로젝트의 PM 도 공통 도구(post·board 등)는 꺼진 총괄과 같은 판이다(team_add·team_resume 은 0.3.1 부터 request_id 만 더한 판).
    for (const name of ["post", "board", "ask", "roster"]) expect((await tools(t.pm)).find(x => x.name === name)).toEqual(offTools.find(x => x.name === name));
    for (const name of ["team_add", "team_resume"]) {
      const pmTool = (await tools(t.pm)).find(x => x.name === name)!, offTool = offTools.find(x => x.name === name)!;
      expect(pmTool.description).toBe(offTool.description);
      const { request_id: _, ...rest } = (pmTool.inputSchema as { properties: Record<string, unknown> }).properties;
      const off = (offTool.inputSchema as { properties: Record<string, unknown> }).properties;
      // 0.5.0: PM 은 팀장 이름을 이번 일이 아니라 담당 분야로 짓는다. 이름 칸의 설명만 다르다.
      if (name === "team_add") expect(rest.name).toEqual({ ...(off.name as object), description: expect.stringContaining("앞으로 계속 맡을 담당 분야") });
      expect({ ...rest, name: off.name }).toEqual({ ...off, name: off.name });
    }
  });

  test("권한 경계: 비서는 팀 도구·팀장 도구를, PM 은 rule 을, 꺼진 총괄과 팀장은 비서·PM 도구를 쓰지 못한다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    for (const [name, args] of [["status", { now: "확인 중" }], ["ask", { title: "x", detail: "y" }], ["team_assign", { member: worker.handle, text: "x" }], ["todo", { title: "x" }], ["owner_notify", { kind: "알림", title: "x" }]] as const) {
      expect(await t.call(t.secretary, name, args)).toEqual(refused(name));
    }
    expect(await t.call(t.pm, "rule", { action: "list" })).toEqual(refused("rule"));
    for (const name of ["request", "requests", "decision_answer"]) expect(await t.call(t.pm, name, {})).toEqual(refused(name));
    for (const name of ["request", "decision_answer", "owner_notify", "rule"]) expect(await t.call(worker, name, {})).toEqual(refused(name));
    const off = await started();
    for (const name of ["owner_notify", "request", "requests", "decision_answer"]) expect(await off.call(off.pm, name, {})).toEqual(refused(name));
  });

  test("팀 도구로 비서를 고르면 거절하고, 명부에는 비서가 없다(모드를 끈 뒤 잠든 비서도)", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const worker = await withWorker(t);
    const calls: [string, Record<string, unknown>][] = [
      ["team_assign", { member: "secretary", text: "일" }], ["team_sleep", { member: "secretary" }], ["team_resume", { member: "secretary" }],
      ["team_close", { member: t.secretary.name }], ["team_model", { member: "secretary", model: null }], ["team_compact", { member: "secretary" }],
      ["ask_close", { id: "d_none", kind: "obsolete", reason: "필요 없음", follow_up: { kind: "instruction", member_id: t.secretary.id, text: "이어서", source_message_id: "msg_x" } }],
    ];
    for (const [name, args] of calls) {
      expect({ name, result: await t.call(t.pm, name, args) }).toEqual({ name, result: { text: `${t.secretary.name}는 비서라 팀 도구로 고를 수 없습니다. 비서는 대표와만 말합니다`, isError: true } });
    }
    const roster = JSON.parse((await t.call(t.pm, "roster", {})).text) as { name: string; kind: string }[];
    expect(roster.map(m => m.name)).toEqual([t.pm.name, worker.name]);
    expect(t.store.getSecretary(t.project.id)?.status).not.toBe("asleep");

    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await until(() => t.store.requireMember(t.secretary.id).status === "asleep", "비서 잠듦");
    expect(await t.call(t.pm, "team_resume", { member: "secretary" })).toMatchObject({ isError: true, text: expect.stringContaining("비서라 팀 도구로 고를 수 없습니다") });
    expect(JSON.parse((await t.call(t.pm, "roster", {})).text).map((m: { name: string }) => m.name)).toEqual([t.pm.name, worker.name]);
  });
});

describe("S8 비서 도구", () => {
  test("비서 post: 대표 대화(채널 없음)에 남고 PM 에게 보고를 만들지 않으며, 결재 카드를 올리라는 안내도 없다", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "배포는 언제 되나요?");
    const result = await t.call(t.secretary, "post", { kind: "진행", title: "배포는 대표님 승인 뒤 진행됩니다", body: "카드가 올라오면 알려 드릴게요" });
    expect(result.isError).toBeUndefined();
    // 0.3.1(C3): 답은 이미 대표에게 갔다. 더 쓰지 말고 끝내라고 한다(꼬리 줄이기). 글은 그 턴 봉투의 대표 글에 답한 것으로 잇는다(replyTo).
    // 재실측 문제 11: agy 는 글 없는 끝을 빈 출력 오류로 보고 모델을 다시 부른다. '네' 한 마디로 끝내게 한다(서버가 그 끝 글을 버린다).
    expect(result.text).toBe("대표에게 전했어요. 할 말이 없으면 '네' 한 마디로 끝내세요");
    const message = t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id).at(-1)!;
    expect(message).toMatchObject({ memberId: t.secretary.id, who: t.secretary.name, kind: "진행", title: "배포는 대표님 승인 뒤 진행됩니다", replyTo: said.id });
    expect(message.channel).toBeUndefined();
    expect(t.store.listPending(t.pm.id).filter(d => d.kind === "report")).toEqual([]);
    expect(t.runner.textsTo(t.pm.id).some(x => x.includes("배포는 대표님 승인 뒤"))).toBe(false);
    t.runner.end(t.secretary.id);
    await until(() => t.store.requireMessage(said.id).reply?.state === "replied", "대표 글에 답함");
    // 비서 판은 보고 묶음·정정 인자를 받지 않는다.
    expect(await t.call(t.secretary, "post", { kind: "진행", title: "x", group: "g" })).toMatchObject({ isError: true });
    expect(await t.call(t.secretary, "post", { kind: "진행" })).toMatchObject({ isError: true, text: expect.stringContaining("title이 필요합니다") });
    // 0.5.0: kind 를 빼면 진행이다(되묻는 말이 거절돼 답이 한 번 더 늦었다).
    expect((await t.call(t.secretary, "post", { title: "어느 화면을 고칠까요? 메뉴와 지도가 있어요", choices: ["메뉴", "지도"] })).isError).toBeUndefined();
    expect(t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id && !m.channel).at(-1)).toMatchObject({ kind: "진행", choices: ["메뉴", "지도"] });
    // report_id 로 팀 소식 글의 원본을 본다.
    const worker = await withWorker(t);
    const report = await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 버튼을 넣었습니다" });
    expect(JSON.parse((await t.call(t.secretary, "post", { report_id: report.id })).text)).toMatchObject({ sourceMessageId: report.id, source: { title: "환불 버튼을 넣었습니다", channel: "team" } });
  });

  test("비서 board: 결재의 선택지·추천·물은 이, 열린 요청, 팀(PM·팀장), 최근 팀 소식. PM 의 board 는 지금 모양", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", detail: "카드 결제만 환불할지 정해야 합니다", group: "환불",
      options: [{ k: "a", label: "전액 환불", desc: "바로 돌려준다" }, { k: "b", label: "부분 환불" }], rec: "a" });
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${decision.id}`)), "비서가 결재 소식을 받음");
    t.runner.end(t.secretary.id);
    const said = await ownerSays(t, "결제 페이지에 환불 버튼을 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], note: "환불 버튼 추가" });
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "진행", title: "환불 화면을 살펴보는 중입니다" });
    const board = JSON.parse((await t.call(t.secretary, "board", {})).text);
    expect(board.decisions).toEqual([{ id: decision.id, title: "환불 정책", asked: "결제 연동", createdAt: decision.createdAt, group: "환불", detail: "카드 결제만 환불할지 정해야 합니다",
      options: [{ k: "a", label: "전액 환불", desc: "바로 돌려준다" }, { k: "b", label: "부분 환불" }], rec: "a" }]);
    // 0.3.1(C5): 비서가 읽는 판에서 PM 은 'PM'(저장된 이름 'X 총괄' 을 대표에게 옮기지 않게).
    expect(board.requests).toEqual([expect.objectContaining({ id: request.id, summary: "환불 버튼 추가", pm: "PM", members: [], sources: [said.id], elapsed: "0분" })]);
    expect(board.requests[0].stageText).toBe(({ received: "받음", accepted: "PM 접수" } as Record<string, string>)[board.requests[0].stage]);
    expect(board.team).toEqual([expect.objectContaining({ name: "PM", role: "PM" }), expect.objectContaining({ name: "결제 연동", role: worker.role })]);
    expect(board.news.map((n: { title: string }) => n.title)).toEqual(expect.arrayContaining(["비서 요청", "환불 화면을 살펴보는 중입니다"]));
    expect(board.news.find((n: { title: string }) => n.title === "환불 화면을 살펴보는 중입니다")).toMatchObject({ who: "결제 연동", kind: "진행" });
    expect(board).toHaveProperty("todos");
    expect(board).toHaveProperty("work");
    // PM(과 꺼진 총괄)의 board 는 예전 모양 그대로다(선택지·요청·팀 소식이 없다).
    const pmBoard = JSON.parse((await t.call(t.pm, "board", {})).text);
    expect(Object.keys(pmBoard.decisions[0]).sort()).toEqual(["createdAt", "group", "id", "title", "who"]);
    expect(pmBoard.requests).toBeUndefined();
    expect(pmBoard.news).toBeUndefined();
  });

  test("request 도구: create(PM 에게 넘김)·같은 글은 같은 요청·cancel, 인자와 근거 검사. requests 로 단계를 본다", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "결제 페이지에 환불 버튼을 넣어 주세요");
    const created = await t.call(t.secretary, "request", { action: "create", source_message_ids: [`#${said.id}`], note: "카드 결제만 먼저\n부분 환불은 다음에" });
    expect(created.isError).toBeUndefined();
    const id = /^요청 #(rq_\S+) 를 /.exec(created.text)![1]!;
    // 단계는 PM 이 바로 받았는지에 따라 받음 또는 PM 접수다(쉬는 PM 이면 넣자마자 접수).
    // 0.3.1(C3): 대화 답은 턴 끝 글이다(post 를 시키지 않는다).
    expect(created.text).toMatch(new RegExp(`^요청 #${id} 를 PM에게 넘겼습니다\\((받음|PM 접수)\\)\\. 기다리지 말고 대표에게 맡겼다고 짧게 답하세요\\(턴 끝 글이 대표에게 갑니다\\)\\. 결과는 \\[소식\\]으로 옵니다$`));
    expect(t.orch.ownerRequest(t.project.id, id)).toMatchObject({ summary: "카드 결제만 먼저", sourceMessageIds: [said.id], quote: "결제 페이지에 환불 버튼을 넣어 주세요" });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(`[비서 요청 #${id}]`)), "PM 이 받음");
    expect((await t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id] })).text).toMatch(new RegExp(`^이미 넘긴 요청입니다 #${id} \\(지금 단계: .+\\)\\. 다시 넘기지 않았습니다\\. 대표에게 이미 맡겨 두었다고 짧게 답하세요\\(턴 끝 글이 대표에게 갑니다\\)$`));
    // 인자·근거 검사.
    expect(await t.call(t.secretary, "request", { action: "create" })).toMatchObject({ isError: true, text: expect.stringContaining("source_message_ids") });
    expect(await t.call(t.secretary, "request", { action: "cancel", source_message_ids: [said.id] })).toMatchObject({ isError: true, text: expect.stringContaining("cancel 에는 request_id") });
    expect(await t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id], request_id: id })).toMatchObject({ isError: true, text: expect.stringContaining("create 의 request_id 는 끝난 일을 되돌릴 때만") });
    expect(await t.call(t.secretary, "request", { action: "create", source_message_ids: ["msg_none"] })).toMatchObject({ isError: true, text: expect.stringContaining("대표가 쓴 글이 아닙니다") });
    expect(await t.call(t.secretary, "request", { action: "create", source_message_ids: ["a", "b", "c", "d", "e", "f"] })).toMatchObject({ isError: true });
    // requests: 목록은 요약, request_id 는 자세히(대표 원문·비서 메모).
    const list = JSON.parse((await t.call(t.secretary, "requests", {})).text);
    expect(list.open).toEqual([expect.objectContaining({ id, summary: "카드 결제만 먼저", members: [], sources: [said.id], pm: "PM" })]);
    expect(list.open[0].quote).toBeUndefined();
    expect(list.closed).toEqual([]);
    expect(JSON.parse((await t.call(t.secretary, "requests", { request_id: `#${id}` })).text)).toMatchObject({ id, quote: "결제 페이지에 환불 버튼을 넣어 주세요", memo: "카드 결제만 먼저\n부분 환불은 다음에" });
    expect(await t.call(t.secretary, "requests", { request_id: "rq_none" })).toMatchObject({ isError: true, text: expect.stringContaining("요청을 찾을 수 없습니다") });
    // cancel: 그만두라고 한 대표 글이 근거다.
    t.runner.end(t.secretary.id);
    const stop = await ownerSays(t, "환불 버튼은 그만둬요");
    expect((await t.call(t.secretary, "request", { action: "cancel", request_id: id, source_message_ids: [stop.id] })).text).toBe(`요청 #${id} 를 취소했습니다. PM 에게 알렸습니다. 대표에게 짧게 답하세요`);
    expect((await t.call(t.secretary, "request", { action: "cancel", request_id: id, source_message_ids: [stop.id] })).text).toBe(`요청 #${id} 는 이미 취소한 요청입니다. 대표에게 이미 취소돼 있다고 짧게 답하세요(턴 끝 글이 대표에게 갑니다)`);
    const after = JSON.parse((await t.call(t.secretary, "requests", {})).text);
    expect(after.open).toEqual([]);
    expect(after.closed).toEqual([expect.objectContaining({ id, stage: "dropped", stageText: "취소", closeNote: "환불 버튼은 그만둬요" })]);
    expect(after.closed[0].closedAt).toBeString();
  });

  test("decision_answer 도구: 대표 글로 답하고 물은 팀장에게 '(비서 전달)'로 간다. 근거 없는 호출은 스키마가 막는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액 환불" }, { k: "b", label: "부분 환불" }], rec: "a" });
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${decision.id}`)), "비서가 결재 소식을 받음");
    t.runner.end(t.secretary.id);
    const said = await ownerSays(t, "전액 환불로 해 주세요");
    expect(await t.call(t.secretary, "decision_answer", { decision_id: decision.id, choice: "a" })).toMatchObject({ isError: true, text: expect.stringContaining("source_message_id") });
    expect(await t.call(t.secretary, "decision_answer", { decision_id: decision.id, choice: "z", source_message_id: said.id })).toMatchObject({ isError: true });
    const answered = await t.call(t.secretary, "decision_answer", { decision_id: `#${decision.id}`, choice: "a", source_message_id: `#${said.id}` });
    expect(answered).toEqual({ text: `결재 #${decision.id} 에 대표 말로 답했습니다 → "전액 환불". 물은 팀장(결제 연동)에게 대표 원문과 함께 전합니다. 대표에게 말하듯 짧게 답하세요(예: "네, 그 색으로 해 달라고 전했어요." '그 색으로 전했어요'는 어색합니다)` });
    expect(t.store.requireDecision(decision.id)).toMatchObject({ choice: "a", answeredBy: "secretary", answerSourceMessageId: said.id });
    await until(() => t.runner.textsTo(worker.id).some(x => x.includes(`[대표 답(비서 전달) '환불 정책'] 대표 원문 "전액 환불로 해 주세요" #${said.id}`)), "팀장이 답을 받음");
  });

  test("PM: team_assign 의 request_id 로 요청에 잇고, owner_notify 로 요청을 끝내 비서 소식을 남긴다. 꺼진 총괄의 team_assign 은 request_id 를 모른다", async () => {
    // 0.3.5: 답 글의 끝까지 본다. 자동 검사가 붙이는 항목 줄은 tests/checks-*.test.ts 가 본다.
    const t = await secretaryOn({ settingRows: { checks: { items: "off", text: "off" } } });
    const worker = await withWorker(t);
    const said = await ownerSays(t, "환불 버튼 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(request.id)), "PM 이 요청을 받음");
    const assigned = await t.call(t.pm, "team_assign", { member: worker.handle, text: "환불 버튼 추가", user_quote: "환불 버튼 넣어 주세요", request_id: `#${request.id}` });
    expect(assigned.isError).toBeUndefined();
    expect(assigned.text).toEndWith(` · 요청 #${request.id} 에 이었습니다`);
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toEqual([expect.objectContaining({ memberId: worker.id })]);
    expect(await t.call(t.pm, "team_assign", { member: worker.handle, text: "다른 일", request_id: "rq_none" })).toMatchObject({ isError: true, text: expect.stringContaining("요청을 찾을 수 없습니다") });
    // owner_notify: 인자 검사, 그다음 요청 끝.
    expect(await t.call(t.pm, "owner_notify", { kind: "완료" })).toMatchObject({ isError: true });
    expect(await t.call(t.pm, "owner_notify", { kind: "끝", title: "x" })).toMatchObject({ isError: true });
    const done = await t.call(t.pm, "owner_notify", { kind: "완료", title: "환불 버튼을 넣었습니다", body: "카드 결제만 됩니다", request_id: request.id });
    expect(done.text).toMatch(new RegExp(`^비서에게 알렸습니다 #\\S+ · 요청 #${request.id}: 끝남\\. 대표에게 따로 post 하지 마세요$`));
    const messageId = /#(\S+) ·/.exec(done.text)![1]!;
    expect(t.store.requireMessage(messageId)).toMatchObject({ channel: "team", memberId: t.pm.id, kind: "완료", title: "환불 버튼을 넣었습니다" });
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
    // 요청의 끝은 급한 소식이라 창을 기다리지 않고 곧바로 비서에게 간다.
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식] 1건") && x.includes(`요청 #${request.id}`) && x.includes(" 끝 — ")), "완료 소식이 바로 감");
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();

    const off = await started();
    const offWorker = (await off.orch.addMember(off.project.id, { name: "결제 연동", handle: "pay" })).member;
    expect(await off.call(off.pm, "team_assign", { member: offWorker.handle, text: "일", request_id: "rq_x" })).toMatchObject({ isError: true, text: expect.stringContaining("request_id") });
  });

  test("PM 에게 가는 급한 지시 응답은 '이대로 owner_notify 로 남기세요'다(꺼진 총괄은 '이대로 알리세요' 그대로)", async () => {
    const run = async (t: Awaited<ReturnType<typeof started>>, worker: Member) => {
      await t.orch.assign(t.project.id, worker.handle, { text: "먼저 할 일" });
      await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
      return (await t.call(t.pm, "team_assign", { member: worker.handle, text: "급한 일", urgent: true })).text;
    };
    const on = await secretaryOn();
    const onText = await run(on, await withWorker(on));
    expect(onText).toContain("대표에게 알릴 때는 '바로 넣었다'고 하지 말고 이대로 owner_notify 로 남기세요");
    expect(onText).not.toContain("이대로 알리세요");
    const off = await started();
    const offWorker = (await off.orch.addMember(off.project.id, { name: "결제 연동", handle: "pay" })).member;
    await off.orch.pump(offWorker.id);
    const offText = await run(off, offWorker);
    expect(offText).toContain("대표에게 '바로 넣었다'고 하지 말고 이대로 알리세요");
    expect(offText).not.toContain("owner_notify");
  });
});
