// 0.5.1 시킨 일을 하나씩: 비서가 요청을 넘기며 나눈 일(request 의 items), PM 이 다시 나눌 때 겹치지 않기, 앱에 싣는 OwnerRequest.tasks 와 잠금 화면의 남은 일.
// 틀은 tests/checks-fixture.ts. 대표 글은 모두 지어낸 문장이다.
import { describe, expect, spyOn, test } from "bun:test";
import type { OwnerRequest, RequestTask } from "../shared/types.ts";
import { looseRequestItems } from "../server/agent-tools.ts";
import { textHash } from "../server/checks/book.ts";
import { nearlySame, sameTask, uncovered } from "../server/checks/pieces.ts";
import { formatRequest, formatRequestAmend, handedTaskIds } from "../server/delivery-text.ts";
import { skipScheduled } from "../server/flows/checks.ts";
import { glanceTasks, withTasks } from "../server/flows/request-tasks.ts";
import { summarizeWork } from "../server/glance.ts";
import { withItemCounts } from "../server/flows/text-checks.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { assigned, checksOn, type Checks, itemOf, ok, refused, rest } from "./checks-fixture.ts";
import { reserve, setState } from "./fixtures/schedule-rows.ts";
import { httpApi, ownerSays, until, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
const THREE = "로그인 단추 색을 바꿔 줘. 그리고 결제 오류를 고쳐 줘. 그리고 안내 메일을 보내 줘";
const COLOR = { text: "로그인 단추 색 바꾸기", quote: "로그인 단추 색을 바꿔 줘" };
const PAY = { text: "결제 오류 고치기", quote: "결제 오류를 고쳐 줘" };
const MAIL = { text: "안내 메일 보내기", quote: "안내 메일을 보내 줘" };

const current = (t: Checks, id: string) => secretaryBook(t.store).request(id)!;
const seen = (t: Checks, id: string): OwnerRequest => withTasks(t.store, withItemCounts(t.store, current(t, id)));
const rows = (t: Checks, id: string): RequestTask[] => seen(t, id).tasks ?? [];
const names = (t: Checks, id: string) => rows(t, id).map(r => `${r.text}:${r.state}`);
const handed = (t: Checks, id: string) => t.store.listDeliveries(t.project.id).filter(d => d.kind === "request" && d.text.includes(id)).map(d => d.text);

/** 비서가 도구로 넘기고 PM 이 받을 때까지 기다린다. */
async function asked(t: Checks, body: string, args: Record<string, unknown> = {}) {
  await rest(t, t.secretary); await rest(t, t.pm);
  const said = await ownerSays(t, body);
  const reply = await ok(t.call(t.secretary, "request", { action: "create", source_message_ids: [`#${said.id}`], note: "화면 손보기", reply: "네, 맡겼어요.", ...args }));
  const id = /#(rq_\S+)/.exec(reply)![1]!;
  await rest(t, t.secretary);
  await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(id)), "PM 이 요청을 받음");
  return { id, said };
}
async function amended(t: Checks, id: string, body: string, args: Record<string, unknown> = {}) {
  await rest(t, t.secretary); await rest(t, t.pm);
  const said = await ownerSays(t, body), before = handed(t, id).length;
  await ok(t.call(t.secretary, "request", { action: "amend", request_id: id, source_message_ids: [said.id], reply: "네, 전했어요.", ...args }));
  await rest(t, t.secretary);
  await until(() => handed(t, id).length > before && t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(x => x.includes(said.id)), "PM 이 덧붙임을 받음");
  return said;
}
const split = (t: Checks, id: string, ...items: { quote: string; text: string }[]) => ok(t.call(t.pm, "request_items", { request_id: id, split: items }));

describe("비서가 나눠 넘기기", () => {
  test("시킨 일마다 한 줄이 바로 생기고, PM 은 같은 id 를 받는다. 앱의 응답은 약속한 모양이다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [PAY, COLOR, MAIL] });
    // 비서가 뒤섞어 줘도 대표가 말한 차례다.
    expect(names(t, id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:open`, `${MAIL.text}:open`]);
    const text = handed(t, id)[0]!, lines = text.split("\n"), head = lines.findIndex(l => l.startsWith("시킨 일(비서가 나눔)"));
    expect(lines.slice(head + 1, head + 4)).toEqual(rows(t, id).map(r => `- ${r.id} ${r.text}`));
    expect(lines[head + 4]).toStartWith("할 일: ");
    const list = await (await (await httpApi(t))("GET", `/api/projects/${t.project.id}/requests`)).json() as { open: OwnerRequest[] };
    expect(list.open[0]!.tasks).toEqual(rows(t, id));
    expect(Object.keys(rows(t, id)[0]!)).toEqual(["id", "n", "text", "state"]);
    expect(list.open[0]!.itemCounts!.total).toBe(3);
    // 이미 넘긴 요청을 다시 부르면 items 는 쓰지 않는다.
    const said = current(t, id).sourceMessageIds[0]!;
    await ok(t.call(t.secretary, "request", { action: "create", source_message_ids: [said], items: [COLOR, PAY] }));
    expect(rows(t, id)).toHaveLength(3);
  }, SLOW);

  test("글에 없는 인용과 겹치는 일은 그것만 빠지고, 하나만 남으면 나누지 않는다", async () => {
    const t = await checksOn();
    const one = await asked(t, THREE, { items: [COLOR, { text: "없는 일", quote: "글꼴을 키워 줘" }, PAY, { text: "결제", quote: "결제 오류를 고쳐" }] });
    expect(names(t, one.id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:open`]);
    const two = await asked(t, "표지 사진을 바꿔 줘. 지금 것은 흐려서 그래", { items: [{ text: "표지 사진 바꾸기", quote: "표지 사진을 바꿔 줘" }, { text: "없는 일", quote: "없는 말" }] });
    expect(seen(t, two.id).tasks).toBeUndefined();
    expect(t.book.items(two.id).map(i => i.whole)).toEqual([true]);
    expect(handed(t, two.id)[0]).not.toContain("시킨 일(");
  }, SLOW);

  test("모양이 틀린 items 는 어느 것도 요청을 막지 않는다", async () => {
    const loose = (items: unknown, action = "create") => looseRequestItems({ action, note: "가", items }).items;
    expect(loose(JSON.stringify([COLOR, PAY]))).toEqual([COLOR, PAY]);
    expect(loose([JSON.stringify(COLOR), { ...PAY, why: "모르는 칸" }, { text: " ", quote: "가" }, { text: "가" }, null, 3])).toEqual([COLOR, PAY]);
    for (const bad of [[], "글자", 3, null, { text: "가", quote: "나" }]) expect(loose(bad)).toBeUndefined();
    expect(loose(Array.from({ length: 21 }, () => COLOR))).toHaveLength(20);
    expect(loose([COLOR, PAY], "cancel")).toBeUndefined();
    const t = await checksOn();
    expect(names(t, (await asked(t, THREE, { items: JSON.stringify([COLOR, PAY, MAIL]) })).id)).toHaveLength(3);
    expect(seen(t, (await asked(t, `${THREE}.`, { items: "모두" })).id).tasks).toBeUndefined();
  }, SLOW);

  test("items 없이 넘기면 항목과 PM 에게 가는 글이 예전과 글자까지 같다", async () => {
    const t = await checksOn(), { id, said } = await asked(t, THREE);
    expect(t.book.items(id).map(i => [i.whole, i.via])).toEqual([[true, null]]);
    expect(handed(t, id)[0]).toBe(formatRequest(id, "화면 손보기", [{ id: said.id, body: THREE, at: said.at }], "화면 손보기", []));
    expect(seen(t, id)).toEqual(withItemCounts(t.store, current(t, id)));
    expect(formatRequestAmend("rq_1", "가", [], null, [], null, [], [{ id: "ri_1", text: "나\n할 일: \"다\"" }]).split("\n").slice(-2)[0]).toBe("- ri_1 나 할 일: \\\"다\\\"");
  }, SLOW);

  test("덧붙인 일은 하나여도 받는다. 한 가지만 시킨 요청이면 처음 일도 한 줄로 남는다(이름은 요약)", async () => {
    const t = await checksOn(), { id } = await asked(t, "환불 버튼을 넣어 주세요", { note: "환불 버튼 넣기" });
    expect(seen(t, id).tasks).toBeUndefined();
    await amended(t, id, "아 그리고 안내 메일을 보내 줘", { items: [MAIL] });
    expect(names(t, id)).toEqual(["환불 버튼 넣기:open", `${MAIL.text}:open`]);
    expect(handed(t, id).at(-1)).toContain(`- ${rows(t, id)[1]!.id} ${MAIL.text}\n할 일: `);
    // 처음 글에 시킨 말이 여럿인데 나누지 않았으면 한 줄로 꾸미지 않는다.
    const many = await asked(t, "표지를 바꿔 줘. 그리고 글꼴을 키워 줘");
    await amended(t, many.id, "안내 메일도 하나 보내 줘", { items: [{ text: MAIL.text, quote: "안내 메일도 하나 보내 줘" }] });
    expect(seen(t, many.id).tasks).toBeUndefined();
  }, SLOW);

  test("나누지 않고 덧붙인 일 하나도 줄로 보이고, 직원이 하는 동안 '하는 중'이다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] });
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: rows(t, id).map(r => ({ item: r.id, state: "done", ref: "첫 화면" })) }));
    await amended(t, id, "아 그리고 약관도 다듬어 줘.");
    expect(names(t, id)).toEqual([...[COLOR, PAY, MAIL].map(x => `${x.text}:done`), "약관도 다듬어 줘:open"]);
    expect([seen(t, id).tasksRest, glanceTasks(t.store, [t.project])!.left]).toEqual([undefined, 1]);
    const whole = t.book.items(id).find(i => i.whole)!;
    await assigned(t, { text: "약관 다듬기", request_id: id, items: [{ item: whole.id }] });
    expect(rows(t, id).at(-1)).toMatchObject({ id: whole.id, doing: [{ id: t.worker.id, name: t.worker.name }] });
    expect([...glanceTasks(t.store, [t.project])!.byMember]).toEqual([[t.worker.id, "약관도 다듬어 줘"]]);
    // 시키는 말이 아닌 덧붙임은 맡기지 않았으면 줄이 아니다.
    await amended(t, id, "참고로 약관은 작년에 쓴 글이야");
    expect(names(t, id)).toHaveLength(4);
  }, SLOW);

  test("띄어쓰기가 다른 인용도 찾고, 목록에 들지 않은 시킨 말은 PM 에게 알린다. 다 나뉘었으면 그 줄이 없다", async () => {
    const t = await checksOn(), one = await asked(t, THREE, { items: [COLOR, { text: PAY.text, quote: "결제 오류를 고쳐줘!" }, MAIL] });
    expect(names(t, one.id)).toEqual([COLOR, PAY, MAIL].map(x => `${x.text}:open`));
    expect(t.book.quoteOf(itemOf(t, one.id, PAY.text))).toBe(PAY.quote);
    expect(handed(t, one.id)[0]).not.toContain("이 목록에 없는 말");
    const two = await asked(t, `${THREE}.`, { items: [COLOR, { text: PAY.text, quote: "결제가 안 되는 것" }, MAIL] });
    const lines = handed(t, two.id)[0]!.split("\n"), at = lines.findIndex(l => l.startsWith("이 목록에 없는 말"));
    expect(lines[at]).toBe('이 목록에 없는 말(시킨 일이면 나눠 맡긴다): "그리고 결제 오류를 고쳐 줘."');
    expect(lines[at + 1]).toStartWith("할 일: ");
  }, SLOW);

  test("뜻 없는 짧은 인용은 그 일만 버린다", async () => {
    const t = await checksOn(), body = "결제 오류를 고쳐 줘... 그리고 안내 메일을 보내 줘. 그리고 로그인 단추 색을 바꿔 줘";
    const { id } = await asked(t, body, { items: [{ text: "가", quote: "…" }, { text: "나", quote: "줘" }, MAIL, COLOR] });
    expect(names(t, id)).toEqual([`${MAIL.text}:open`, `${COLOR.text}:open`]);
    expect(handed(t, id)[0]).toContain('없는 말(시킨 일이면 나눠 맡긴다): "결제 오류를 고쳐 줘..."');
  }, SLOW);

  test("한 글이 두 요청에 실렸으면 앞 요청의 글에서는 나누지 않는다: PM 글에 장부에 없는 id 가 없다", async () => {
    const t = await checksOn(), one = await asked(t, THREE, { items: [COLOR, PAY] });
    const two = await asked(t, "표지를 바꿔 줘", { note: "표지 바꾸기" });
    await rest(t, t.secretary); await rest(t, t.pm);
    await ownerSays(t, "메일은 표지 쪽 일이야");
    const amend = (args: Record<string, unknown>) => ok(t.call(t.secretary, "request", { action: "amend", request_id: two.id, source_message_ids: [one.said.id], reply: "네.", ...args }));
    await amend({ note: "표지에 맞춰서" });
    await ok(t.call(t.pm, "request_items", { request_id: one.id, settle: rows(t, one.id).map(r => ({ item: r.id, state: "done", ref: "첫 화면" })), not_ask: [{ quote: MAIL.quote, note: "표지 쪽 일" }] }));
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝", request_id: one.id }));
    expect(current(t, one.id).stage).toBe("done");
    await amend({ note: "안내 메일도", items: [MAIL] });
    const ids = handed(t, two.id).flatMap(handedTaskIds);
    expect(ids.filter(x => !t.book.item(x))).toEqual([]);
  }, SLOW);

  test("예약으로 따로 잡은 말은 먼저 잡았든 나중에 잡았든 줄이 아니다", async () => {
    const t = await checksOn();
    await rest(t, t.secretary); await rest(t, t.pm);
    const said = await ownerSays(t, THREE);
    reserve(t, [said], MAIL.quote);
    const reply = await ok(t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "화면", reply: "네.", items: [COLOR, PAY, MAIL] })), id = /#(rq_\S+)/.exec(reply)![1]!;
    expect(names(t, id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:open`]);
    expect(handed(t, id)[0]).not.toContain("이 목록에 없는 말");
    const later = await asked(t, `${THREE}.`, { items: [COLOR, PAY, MAIL] });
    reserve(t, [later.said], MAIL.quote);
    skipScheduled(t.store, later.said.id);
    expect(names(t, later.id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:open`]);
  }, SLOW);

  test("놓친 예약을 지금 하라고 덧붙이면 그 일이 다시 줄이 된다", async () => {
    const t = await checksOn();
    await rest(t, t.secretary); await rest(t, t.pm);
    const said = await ownerSays(t, THREE), schedule = reserve(t, [said], MAIL.quote, { title: "메일 예약" });
    const reply = await ok(t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "화면", reply: "네.", items: [COLOR, PAY] })), id = /#(rq_\S+)/.exec(reply)![1]!;
    setState(t, schedule, "missed");
    const at = Date.now();
    t.store.db.query("INSERT INTO schedule_runs (id, schedule_id, project_id, due_at, repeat, outcome, message_id, created_at) VALUES ('sr_1',?,?,?,'once','missed',NULL,?)").run(schedule.id, t.project.id, at, at);
    await Bun.sleep(5);
    await rest(t, t.secretary); await rest(t, t.pm);
    const now = await ownerSays(t, "놓친 메일은 지금 보내 줘");
    await ok(t.call(t.secretary, "request", { action: "amend", request_id: id, source_message_ids: [now.id, said.id], reply: "네.", items: [MAIL] }));
    // 이름은 예약의 제목이고, 비서가 준 이름은 쓰지 않는다. PM 은 원문과 지금 하라는 말을 함께 받는다.
    expect(names(t, id)).toContain("메일 예약:open");
    expect(handed(t, id).at(-1)).toContain(`「${MAIL.quote}」는 놓친 예약이고, 대표가 뒤의 글로 지금 하라고 했다`);
  }, SLOW);

  test("결재 답과 새 일이 섞인 글: 고르기만 했으면 새 일이 줄로 나온다. 메모까지 옮겼으면 글 전체가 결재의 것이라 줄이 없다(알려진 한계)", async () => {
    const body = "가 결제로 해. 그리고 로그인 단추 색을 바꿔 줘. 그리고 안내 메일을 보내 줘";
    for (const note of [undefined, "가 결제로, 색과 메일도"]) {
      const t = await checksOn(), { id: before } = await asked(t, "결제를 붙여 줘");
      await assigned(t, { text: "결제 붙이기", request_id: before });
      await ok(t.call(t.worker, "ask", { title: "어느 결제사로 할까요?", options: [{ k: "a", label: "가 결제" }, { k: "b", label: "나 결제" }], rec: "a", detail: "수수료가 다릅니다" }));
      await rest(t, t.secretary); await rest(t, t.pm);
      const said = await ownerSays(t, body);
      await ok(t.call(t.secretary, "decision_answer", { decision_id: t.store.listOpenDecisions(t.project.id)[0]!.id, choice: "a", source_message_id: said.id, ...(note ? { note } : {}) }));
      const reply = await ok(t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "색과 메일", reply: "네.", items: [COLOR, MAIL] })), id = /#(rq_\S+)/.exec(reply)![1]!;
      expect(names(t, id)).toEqual(note ? [] : [`${COLOR.text}:open`, `${MAIL.text}:open`]);
      expect(handed(t, id).flatMap(handedTaskIds)).toHaveLength(note ? 0 : 2);
    }
  }, SLOW);

  test("끝난 하나짜리 요청에 덧붙이면 끝난 일과 새 일이 두 줄이고, 새 일에 답해야 끝난다", async () => {
    const t = await checksOn(), { id } = await asked(t, "환불 버튼을 넣어 주세요", { note: "환불 버튼 넣기" });
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "넣었습니다", request_id: id }));
    expect([current(t, id).stage, seen(t, id).tasks]).toEqual(["done", undefined]);
    await amended(t, id, "아 그리고 안내 메일을 보내 줘", { items: [MAIL] });
    expect(names(t, id)).toEqual(["환불 버튼 넣기:done", `${MAIL.text}:open`]);
    expect(await refused(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝", request_id: id }))).toContain(MAIL.text);
  }, SLOW);

  test("이미 있는 일과 겹치는 덧붙임은 버린다: 초안도, 맡긴 일도, 답한 일도 비서가 바꾸지 못한다", async () => {
    const t = await checksOn(), { id, said } = await asked(t, THREE, { items: [COLOR, PAY] });
    const [color, pay] = rows(t, id);
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color!.id }] });
    await rest(t, t.secretary); await rest(t, t.pm);
    await ownerSays(t, "메일도 잊지 말고 해 줘");
    await ok(t.call(t.secretary, "request", { action: "amend", request_id: id, source_message_ids: [said.id], note: "안내 메일도", reply: "네.",
      items: [{ text: "색", quote: COLOR.quote }, { text: "결제", quote: PAY.quote }, MAIL] }));
    expect(rows(t, id).map(r => [r.id, r.text])).toEqual([[color!.id, COLOR.text], [pay!.id, PAY.text], [expect.any(String), MAIL.text]]);
    // 그 덧붙임만 취소하면 거기서 나눈 일만 닫히고, 다시 시키면 새로 연다.
    const mail = rows(t, id)[2]!.id;
    t.book.withdrawDrafts(id, [mail, color!.id]);
    expect(names(t, id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:open`]);
    const start = THREE.indexOf(MAIL.quote);
    expect(t.book.draft({ id: "ri_again", sourceKind: "message", sourceId: said.id, range: { start, end: start + MAIL.quote.length }, text: MAIL.text, projectId: t.project.id, requestId: id })).toBe(true);
    expect(rows(t, id).at(-1)!.id).toBe("ri_again");
  }, SLOW);

  test("이미 실린 글의 남은 일을 덧붙였다가 취소하면 그때 나눈 일이 닫힌다", async () => {
    const t = await checksOn(), { id, said } = await asked(t, THREE, { items: [COLOR, PAY] });
    await assigned(t, { text: "모두 하기", request_id: id, items: rows(t, id).map(r => ({ item: r.id })) });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "끝냈습니다", results: rows(t, id).map(r => ({ item: r.id, state: "done", ref: "첫 화면" })) }));
    await rest(t, t.worker); await rest(t, t.pm); await rest(t, t.secretary);
    await ownerSays(t, "메일도 해 줘");
    await ok(t.call(t.secretary, "request", { action: "amend", request_id: id, source_message_ids: [said.id], note: "안내 메일도", reply: "네.", items: [MAIL] }));
    expect(names(t, id).at(-1)).toBe(`${MAIL.text}:open`);
    await rest(t, t.secretary);
    const stop = await ownerSays(t, "메일은 하지 마");
    const reply = await ok(t.call(t.secretary, "request", { action: "cancel", request_id: id, source_message_ids: [stop.id], reply: "네." }));
    expect(reply).toContain("덧붙인 일만 취소했습니다");
    expect(names(t, id)).toEqual([`${COLOR.text}:done`, `${PAY.text}:done`]);
  }, SLOW);
});

describe("PM 이 다시 나누기", () => {
  test("겹치면 한 줄이다: 하나를 둘로, 둘을 하나로, 똑같은 자리면 id 그대로 이름만", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), before = rows(t, id);
    await split(t, id, { quote: PAY.quote, text: "결제 고치기" });
    expect(rows(t, id).map(r => [r.id, r.text])).toEqual([[before[0]!.id, COLOR.text], [before[1]!.id, "결제 고치기"], [before[2]!.id, MAIL.text]]);
    await split(t, id, { quote: "로그인 단추 색을 바꿔 줘. 그리고 결제 오류를 고쳐 줘", text: "색과 결제" });
    expect(names(t, id)).toEqual(["색과 결제:open", `${MAIL.text}:open`]);
    const other = await asked(t, "첫 화면 제목과 아래쪽 문구를 짧게 고쳐 줘. 그리고 사진을 바꿔 줘", { items: [{ text: "글 줄이기", quote: "첫 화면 제목과 아래쪽 문구를 짧게 고쳐 줘" }, { text: "사진 바꾸기", quote: "사진을 바꿔 줘" }] });
    await split(t, other.id, { quote: "첫 화면 제목", text: "제목 줄이기" }, { quote: "아래쪽 문구를 짧게 고쳐 줘", text: "문구 줄이기" });
    // 둘째 조각도 대표가 말한 자리에 온다(번호도 그 차례다: 앱이 번호로 다시 놓는다).
    expect(names(t, other.id)).toEqual(["제목 줄이기:open", "문구 줄이기:open", "사진 바꾸기:open"]);
    expect(rows(t, other.id).map(r => r.n)).toEqual(rows(t, other.id).map(r => r.n).sort((a, b) => a - b));
    expect(t.book.listing(other.id).items.map(i => i.id)).toEqual(rows(t, other.id).map(r => r.id));
  }, SLOW);

  test("일의 일부만 다시 나누면 남은 말이 드러나고, 그 말에 답할 때까지 요청이 끝나지 않는다", async () => {
    const body = "로그인 단추 색이랑 본문 글꼴을 바꿔 줘. 그리고 결제 오류를 고쳐 줘";
    const t = await checksOn(), { id } = await asked(t, body, { items: [{ text: "단추 색과 글꼴 바꾸기", quote: "로그인 단추 색이랑 본문 글꼴을 바꿔 줘" }, PAY] });
    const reply = await split(t, id, { quote: "본문 글꼴을 바꿔 줘", text: "글꼴 바꾸기" });
    expect(reply).toContain('비서가 나눈 "단추 색과 글꼴 바꾸기" 대신 "글꼴 바꾸기"');
    expect(reply).toContain('아직 나누지 않은 말: "로그인 단추 색이랑"');
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: rows(t, id).map(r => ({ item: r.id, state: "done", ref: "첫 화면" })) }));
    expect(seen(t, id).tasksRest).toBe(1);
    expect(glanceTasks(t.store, [t.project])!.left).toBe(1);
    expect(await refused(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝", request_id: id }))).toContain("로그인 단추 색이랑");
    await split(t, id, { quote: "로그인 단추 색", text: "단추 색 바꾸기" });
    expect(names(t, id)).toEqual(["단추 색 바꾸기:open", "글꼴 바꾸기:done", `${PAY.text}:done`]);
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [{ item: rows(t, id)[0]!.id, state: "done", ref: "첫 화면" }] }));
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝", request_id: id }));
    expect(current(t, id).stage).toBe("done");
  }, SLOW);

  test("인용 하나가 나눈 일 여럿을 삼키면 그 이름을 되보인다. 맡기는 도구도 같다", async () => {
    const t = await checksOn(), one = await asked(t, THREE, { items: [COLOR, PAY, MAIL] });
    const reply = await split(t, one.id, { quote: THREE, text: PAY.text });
    expect(reply).toContain(`비서가 나눈 3가지("${COLOR.text}", "${PAY.text}", "${MAIL.text}")가 ${t.book.items(one.id)[0]!.id} ${PAY.text} 하나가 됐습니다. 따로 할 일이면 하나씩 다시 나누세요`);
    const two = await asked(t, `${THREE}.`, { items: [COLOR, PAY, MAIL] });
    const sent = await assigned(t, { text: "색과 결제", request_id: two.id, items: [{ quote: "로그인 단추 색을 바꿔 줘. 그리고 결제 오류를 고쳐 줘", text: "색과 결제" }] });
    expect(sent).toContain(`비서가 나눈 2가지("${COLOR.text}", "${PAY.text}")가`);
    // 나눈 것이 물러나지 않았으면 그 줄이 없다.
    expect(await split(t, two.id, { quote: MAIL.quote, text: "메일" })).not.toContain("비서가 나눈");
  }, SLOW);

  test("맡긴 일을 조금 다르게 인용해 다시 맡기면 새 줄이 아니라 그 일이다: 이름은 그대로, 지시만 잇는다", async () => {
    expect([["결제 오류를 고쳐 줘", "그리고 결제 오류를 고쳐 줘."], ["로그인 단추 색을 바꿔 줘", "단추 색을 바꿔 줘"], ["결제 오류를 고쳐 줘", "안내 메일을 보내 줘"]].map(([a, b]) => {
      const at = (q: string) => ({ start: `${THREE}.`.indexOf(q), end: `${THREE}.`.indexOf(q) + q.length });
      return nearlySame(`${THREE}.`, at(a!), at(b!));
    })).toEqual([true, false, false]);
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), before = rows(t, id), pay = before[1]!;
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay.id }] });
    await rest(t, t.worker);
    await assigned(t, { text: "결제 이어서", request_id: id, items: [{ quote: "그리고 결제 오류를 고쳐 줘.", text: "결제 마저 고치기" }] });
    expect(rows(t, id).map(r => [r.id, r.text])).toEqual(before.map(r => [r.id, r.text]));
    expect(t.book.links(pay.id)).toHaveLength(2);
    expect(t.runner.textsTo(t.worker.id).at(-1)).toContain(`- ${pay.id} 결제 마저 고치기`);
  }, SLOW);

  test("맡기며 다시 나눠도 두 줄이 되지 않고, 함께 고른 일은 물러나지 않는다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), [color] = rows(t, id);
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color!.id }, { quote: "그리고 결제 오류를 고쳐 줘.", text: "결제 손보기" }, { quote: "단추 색을 바꿔 줘", text: "단추 색" }] });
    // 고른 색 일은 남고, 겹친 결제 초안만 새 일로 바뀐다.
    expect(rows(t, id).map(r => r.text)).toEqual([COLOR.text, "단추 색", "결제 손보기", MAIL.text]);
    expect(t.book.links(color!.id)).toHaveLength(1);
    expect(t.book.links(itemOf(t, id, "결제 손보기").id)).toHaveLength(1);
    // 맡긴 뒤에는 초안이 아니다: 겹치게 나눠도 맡은 일은 남는다.
    await split(t, id, { quote: "로그인 단추 색", text: "로그인 색" });
    expect(t.book.item(color!.id)!.state).toBe("open");
  }, SLOW);

  test("몇 글자만 물린 이웃은 다른 일이다", async () => {
    expect([sameTask({ start: 0, end: 10 }, { start: 8, end: 20 }), sameTask({ start: 0, end: 10 }, { start: 5, end: 20 }), sameTask({ start: 0, end: 10 }, { start: 10, end: 20 })]).toEqual([false, true, false]);
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, MAIL] });
    await split(t, id, { quote: "줘. 그리고 결제 오류를 고쳐 줘", text: PAY.text });
    expect(names(t, id)).toEqual([COLOR, PAY, MAIL].map(x => `${x.text}:open`));
  }, SLOW);

  test("겹치지 않는 일은 '아직'으로 남고, PM 은 그 답 없이 요청을 끝내지 못한다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] });
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ quote: PAY.quote, text: PAY.text }] });
    await ok(t.call(t.worker, "post", { kind: "완료", title: "고쳤습니다", results: [{ item: itemOf(t, id, PAY.text).id, state: "done", ref: "결제 화면" }] }));
    expect(names(t, id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:done`, `${MAIL.text}:open`]);
    const back = await refused(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝", request_id: id }));
    expect(back).toContain("답이 없는 것이 2가지");
    expect(back).toContain(COLOR.text);
  }, SLOW);

  test("같은 말이 두 번 나오면 PM 의 인용은 첫 자리의 초안을 갈음한다", async () => {
    const body = "첫 화면은 글자를 키워 줘. 둘째 화면도 글자를 키워 줘";
    const t = await checksOn(), { id } = await asked(t, body, { items: [{ text: "첫 화면 글자", quote: "첫 화면은 글자를 키워 줘" }, { text: "둘째 화면 글자", quote: "둘째 화면도 글자를 키워 줘" }] });
    await split(t, id, { quote: "글자를 키워 줘", text: "첫 글자 키우기" });
    expect(names(t, id)).toEqual(["첫 글자 키우기:open", "둘째 화면 글자:open"]);
    expect(t.book.quoteOf(itemOf(t, id, "첫 글자 키우기"))).toBe("글자를 키워 줘");
    expect(itemOf(t, id, "첫 글자 키우기").range!.start).toBe(body.indexOf("글자를"));
  }, SLOW);

  test("뒤에 덧붙인 글을 먼저 나눠도 앞선 글의 일이 앞이다. 나누지 않은 덧붙임도 말한 차례에 온다", async () => {
    const t = await checksOn(), { id } = await asked(t, "표지를 바꿔 줘. 그리고 글꼴을 키워 줘");
    await amended(t, id, "안내 메일도 하나 보내 줘", { items: [{ text: MAIL.text, quote: "안내 메일도 하나 보내 줘" }] });
    await split(t, id, { quote: "글꼴을 키워 줘", text: "글꼴 키우기" });
    expect(names(t, id)).toEqual(["글꼴 키우기:open", `${MAIL.text}:open`]);
    await amended(t, id, "약관도 다듬어 줘");
    await split(t, id, { quote: "표지를 바꿔 줘", text: "표지 바꾸기" });
    expect(names(t, id)).toEqual(["표지 바꾸기:open", "글꼴 키우기:open", `${MAIL.text}:open`, "약관도 다듬어 줘:open"]);
    const n = rows(t, id).map(r => r.n);
    expect(n).toEqual([...new Set(n)].sort((a, b) => a - b));
  }, SLOW);

  test("나눈 일에서 남은 짧은 말도 드러난다. 이음말이나 풀이말만 남은 것은 아니다", async () => {
    const left = (body: string, ...taken: string[]) => {
      const at = (q: string) => ({ start: body.indexOf(q), end: body.indexOf(q) + q.length });
      return uncovered(body, taken.map(at), [{ start: 0, end: body.length }]).map(r => body.slice(r.start, r.end));
    };
    expect(left("단추 색이랑 글꼴 크기 고쳐 줘", "글꼴 크기 고쳐 줘")).toEqual(["단추 색이랑"]);
    expect(left("로고 키워 줘, 글꼴 크기 고쳐 줘", "글꼴 크기 고쳐 줘")).toEqual(["로고 키워 줘"]);
    expect(left("아 그리고 글꼴 크기 고쳐 줘", "글꼴 크기 고쳐 줘")).toEqual([]);
    expect(left("단추 색이랑 글꼴 바꿔 주세요", "단추 색", "글꼴")).toEqual([]);
    expect(left("좀 글꼴 크기 고쳐 줘", "글꼴 크기 고쳐 줘")).toEqual([]);
  });

  test("시킨 말이 아니라고 하면 그 일은 빠지고, 일 안의 군말만 짚은 것이면 일은 남는다", async () => {
    const body = "결제 오류를 고쳐 줘 어제 손님이 말했어. 그리고 급하니까 서둘러 줘. 그리고 약관을 다듬어 줘";
    const t = await checksOn(), { id } = await asked(t, body, { items: [{ text: PAY.text, quote: "결제 오류를 고쳐 줘 어제 손님이 말했어" }, { text: "서두르기", quote: "급하니까 서둘러 줘" }, { text: "약관 다듬기", quote: "약관을 다듬어 줘" }] });
    await ok(t.call(t.pm, "request_items", { request_id: id, not_ask: [{ quote: "그리고 급하니까 서둘러 줘.", note: "때를 말한 것" }, { quote: "손님이 말했어", note: "배경" }] }));
    expect(names(t, id)).toEqual([`${PAY.text}:open`, "약관 다듬기:open"]);
  }, SLOW);
});

describe("앱에 싣는 상태", () => {
  test("하는 중은 지시가 들어가 도는 동안만이다: 결재를 기다리면 없고, 답이 들어가면 돌아오고, 답을 적으면 없다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), pay = rows(t, id)[1]!.id;
    const doing = () => rows(t, id).find(r => r.id === pay)!.doing;
    // 다른 일을 하는 동안 줄에 선 지시는 '하는 중'이 아니다.
    await assigned(t, { text: "다른 일부터" });
    await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "결제 고치기", request_id: id, items: [{ item: pay }] }));
    expect(doing()).toBeUndefined();
    await ok(t.call(t.worker, "post", { kind: "완료", title: "다른 일 끝" }));
    t.runner.end(t.worker.id);
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("결제 고치기")), "지시가 들어감");
    expect(doing()).toEqual([{ id: t.worker.id, name: t.worker.name }]);
    expect(rows(t, id).filter(r => r.doing)).toHaveLength(1);
    const card = await ok(t.call(t.worker, "ask", { title: "어느 결제사로 할까요?", options: [{ k: "a", label: "가 결제" }, { k: "b", label: "나 결제" }], rec: "a", detail: "수수료가 다릅니다" }));
    await rest(t, t.worker);
    expect(doing()).toBeUndefined();
    const before = current(t, id).updatedAt;
    await Bun.sleep(5);
    const asks = t.store.listOpenDecisions(t.project.id);
    expect([card.length > 0, asks.length]).toEqual([true, 1]);
    await t.orch.answerDecision(asks[0]!.id, { choice: "a" });
    await until(() => t.runner.isBusy(t.worker.id) && !!doing(), "답을 받고 다시 시작함");
    expect(current(t, id).updatedAt > before).toBe(true);
    await ok(t.call(t.worker, "post", { kind: "완료", title: "고쳤습니다", results: [{ item: pay, state: "done", ref: "결제 화면" }] }));
    expect(rows(t, id).find(r => r.id === pay)).toMatchObject({ state: "done" });
    expect(doing()).toBeUndefined();
  }, SLOW);

  test("답 없이 쉬면 요청의 '바뀐 때'가 올라 앱이 다시 읽는다. 그 직원이 다른 물음에 답하는 동안 '하는 중'이 되살아나지 않는다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), pay = rows(t, id)[1]!.id;
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] });
    await ok(t.call(t.worker, "post", { kind: "알림", title: "잠시 멈춥니다" }));
    const before = current(t, id).updatedAt;
    expect(rows(t, id)[1]!.doing).toHaveLength(1);
    await Bun.sleep(5);
    await rest(t, t.worker);
    expect([current(t, id).updatedAt > before, rows(t, id)[1]!.doing]).toEqual([true, undefined]);
    await t.orch.sendUserMessage(t.project.id, { text: "로고 파일 어디 있어?", targetMemberId: t.worker.id });
    await until(() => t.runner.isBusy(t.worker.id), "직접 물은 글을 받음");
    expect(rows(t, id)[1]!.doing).toBeUndefined();
  }, SLOW);

  test("못 함과 까닭, 답함, 시킨 말이 아닌 것. 줄 수는 itemCounts 와 같다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), [color, pay, mail] = rows(t, id).map(r => r.id);
    const long = "메일 계정이 연결돼 있지 않아 보낼 수 없습니다. ".repeat(4).trim();
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [{ item: color, state: "answered", note: "이미 바뀌어 있음" }, { item: mail, state: "not_done", note: long }] }));
    const [a, b, c] = rows(t, id);
    expect([a, b]).toEqual([{ id: color!, n: a!.n, text: COLOR.text, state: "answered" }, { id: pay!, n: b!.n, text: PAY.text, state: "open" }]);
    expect(c).toMatchObject({ state: "not_done", why: expect.stringMatching(/^메일 계정이 연결돼 있지 않아 보낼 수 없습니다\. .*…$/) });
    expect(Array.from(c!.why!).length).toBeLessThanOrEqual(80);
    expect(seen(t, id).itemCounts!.total).toBe(3);
    await ok(t.call(t.pm, "request_items", { request_id: id, not_ask: [{ quote: PAY.quote, note: "예를 든 말" }] }));
    expect(rows(t, id)).toHaveLength(seen(t, id).itemCounts!.total);
    // 이름이 길면 60자까지다.
    await split(t, id, { quote: "그리고", text: "아주 긴 이름 ".repeat(12).trim() });
    expect(Math.max(...rows(t, id).map(r => Array.from(r.text).length))).toBe(60);
  }, SLOW);

  test("글에 딸린 그림은 세지 않는다. 나눈 일이 다 끝났는데 나누지 않은 말이 남으면 tasksRest", async () => {
    const t = await checksOn(), { id, said } = await asked(t, THREE, { items: [COLOR, PAY] });
    t.book.addSource({ projectId: t.project.id, requestId: id, sourceKind: "message", sourceId: said.id, body: THREE, attachments: [{ id: "att_1" }] });
    expect([t.book.items(id).length, rows(t, id).length, seen(t, id).tasksRest]).toEqual([3, 2, undefined]);
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: rows(t, id).map(r => ({ item: r.id, state: "done", ref: "첫 화면" })) }));
    expect(seen(t, id)).toMatchObject({ tasksRest: 1, tasks: [{ state: "done" }, { state: "done" }] });
  }, SLOW);

  test("off 면 칸이 없고 watch 면 있다. watch 에서는 답 없는 일이 '아직'으로 남은 채 끝난다", async () => {
    const off = await checksOn({ items: "off" }), none = await asked(off, THREE, { items: [COLOR, PAY] });
    expect([seen(off, none.id).tasks, handed(off, none.id)[0]!.includes("시킨 일("), glanceTasks(off.store, [off.project])]).toEqual([undefined, false, undefined]);
    const t = await checksOn({ items: "watch" }), { id } = await asked(t, THREE, { items: [COLOR, PAY] });
    expect(names(t, id)).toHaveLength(2);
    expect(seen(t, id).itemCounts).toBeUndefined();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: rows(t, id)[0]!.id }] });
    const before = current(t, id).updatedAt;
    await Bun.sleep(5);
    await ok(t.call(t.worker, "post", { kind: "완료", title: "바꿨습니다", results: [{ item: rows(t, id)[0]!.id, state: "done", ref: "첫 화면" }] }));
    expect(current(t, id).updatedAt > before).toBe(true);
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "끝", request_id: id }));
    expect([current(t, id).stage, names(t, id)]).toEqual(["done", [`${COLOR.text}:done`, `${PAY.text}:open`]]);
    expect(rows(t, id).some(r => r.doing)).toBe(false);
  }, SLOW);

  test("취소한 요청에는 끝난 일만 남고, 읽다 고장 나도 요청 목록은 온다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), [color, pay] = rows(t, id);
    const spy = spyOn(t.book, "visible").mockImplementation(() => { throw new TypeError("시험 고장"); }), warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(withTasks(t.store, current(t, id))).toEqual(current(t, id));
      expect(glanceTasks(t.store, [t.project])).toBeUndefined();
    } finally { spy.mockRestore(); warn.mockRestore(); }
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [color, pay].map(r => ({ item: r!.id, state: "done", ref: "첫 화면" })) }));
    await rest(t, t.secretary);
    const stop = await ownerSays(t, "나머지는 그만해 줘");
    await ok(t.call(t.secretary, "request", { action: "cancel", request_id: id, source_message_ids: [stop.id], items: [MAIL] }));
    expect([current(t, id).stage, names(t, id)]).toEqual(["dropped", [`${COLOR.text}:done`, `${PAY.text}:done`]]);
  }, SLOW);

  test("비서 표시가 없는, 이미 나뉜 요청도 바로 줄로 보인다", async () => {
    const t = await checksOn(), { id, said } = await asked(t, THREE);
    const add = (n: number, x: typeof COLOR) => { const start = THREE.indexOf(x.quote); t.db.query("INSERT INTO request_items (id, project_id, request_id, n, source_kind, source_id, start_at, end_at, source_hash, text, created_at, updated_at) VALUES (?, ?, ?, ?, 'message', ?, ?, ?, ?, ?, '2026-12-01', '2026-12-01')")
      .run(`ri_old${n}`, t.project.id, id, n, said.id, start, start + x.quote.length, textHash(THREE), x.text); };
    t.db.query("UPDATE request_items SET state = 'replaced' WHERE request_id = ?").run(id);
    add(2, COLOR); add(3, PAY);
    expect(names(t, id)).toEqual([`${COLOR.text}:open`, `${PAY.text}:open`]);
  }, SLOW);

  test("일이 마흔을 넘으면 끝난 일부터 뺀다: 남은 일이 있는데 다 끝난 것처럼 보이지 않는다", async () => {
    const lines = Array.from({ length: 45 }, (_, i) => `화면 ${i + 101}번을 고쳐 줘`), t = await checksOn(), { id } = await asked(t, lines.join("\n"));
    await split(t, id, ...lines.map((quote, i) => ({ quote, text: `${i + 1}번` })));
    const all = t.book.visible(id).map(i => i.id);
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [...all.slice(0, 41).map(item => ({ item, state: "done", ref: "첫 화면" })), { item: all[41]!, state: "not_done", note: "올릴 권한이 없음" }] }));
    const shown = rows(t, id);
    expect([shown.length, shown.filter(r => r.state === "open").length, shown.filter(r => r.state === "not_done").length]).toEqual([40, 3, 1]);
    expect(shown.map(r => r.n)).toEqual(shown.map(r => r.n).sort((a, b) => a - b));
    expect(glanceTasks(t.store, [t.project])!.left).toBe(3);
  }, SLOW);
});

describe("잠금 화면의 남은 일", () => {
  test("하나씩만 시켰으면 요청이 여럿이어도 없고, 여럿을 시킨 요청이 있으면 끝난 것을 뺀 수와 직원이 하는 일을 센다", async () => {
    const t = await checksOn(), single = await asked(t, "환불 버튼을 넣어 주세요");
    expect(glanceTasks(t.store, [t.project])).toBeUndefined();
    const second = await asked(t, "표지 사진을 바꿔 주세요");
    expect(glanceTasks(t.store, [t.project])).toBeUndefined();
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "바꿨습니다", request_id: second.id }));
    const { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] }), [color, pay] = rows(t, id), other = await withWorker(t, "문서 정리", "docs");
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay!.id }] });
    await assigned(t, { text: "환불 버튼 넣기", request_id: single.id }, other);
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: [{ item: color!.id, state: "done", ref: "첫 화면" }] }));
    const tasks = glanceTasks(t.store, [t.project])!;
    expect({ left: tasks.left, names: Object.fromEntries(tasks.byMember), counted: Object.fromEntries(tasks.counted) }).toEqual({ left: 3, names: { [t.worker.id]: PAY.text }, counted: { [t.worker.id]: pay!.id, [other.id]: single.id } });
    expect(glanceTasks(t.store, [])).toBeUndefined();
    const work = (await (await (await httpApi(t))("GET", "/api/glance")).json()).work as { more?: number; items: { id: string; doing: string }[] };
    expect(work.items.find(i => i.id === t.worker.id)!.doing).toBe(PAY.text);
    expect(work.more).toBeGreaterThanOrEqual(1);
    // 답을 적은 직원은 아직 턴 안이어도 남은 일을 하는 직원이 아니다.
    await ok(t.call(t.worker, "post", { kind: "진행", title: "고쳤습니다", results: [{ item: pay!.id, state: "done", ref: "결제 화면" }] }));
    expect([t.runner.isBusy(t.worker.id), glanceTasks(t.store, [t.project])!.left, [...glanceTasks(t.store, [t.project])!.counted.keys()]]).toEqual([true, 2, [other.id]]);
    // 막힌 요청은 답이 다 있어도 하나로 센다.
    await ok(t.call(t.pm, "request_items", { request_id: id, settle: rows(t, id).filter(r => r.state === "open").map(r => ({ item: r.id, state: "answered", note: "확인함" })) }));
    expect(glanceTasks(t.store, [t.project])!.left).toBe(1);
    secretaryBook(t.store).setStage(id, "blocked", "계정이 없음");
    expect(glanceTasks(t.store, [t.project])!.left).toBe(2);
  }, SLOW);

  test("한 일을 둘이 맡아도 일 하나로 센다: 아직 아무도 맡지 않은 일이 남은 수에서 빠지지 않는다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY] }), pay = rows(t, id)[1]!.id, other = await withWorker(t, "문서 정리", "docs");
    for (const worker of [t.worker, other]) await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, worker);
    const tasks = glanceTasks(t.store, [t.project])!, members = [t.worker, other].map(w => t.store.getMember(w.id)!);
    expect([tasks.left, tasks.byMember.size]).toEqual([2, 2]);
    expect(summarizeWork({ projects: [t.project], decisions: [], members, tasks }).work.more).toBe(1);
  }, SLOW);

  test("대표 말을 그대로 이름으로 쓴 일에 비밀번호가 있으면 잠금 화면에 싣지 않는다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, MAIL] });
    await amended(t, id, "비밀번호 Abcd1234!로 로그인해서 설정도 확인해 줘");
    const whole = t.book.items(id).find(i => i.whole)!;
    await assigned(t, { text: "설정 확인", request_id: id, items: [{ item: whole.id }] });
    const tasks = glanceTasks(t.store, [t.project])!;
    expect([rows(t, id).at(-1)!.doing?.length, [...tasks.byMember], [...tasks.counted.keys()]]).toEqual([1, [], [t.worker.id]]);
  }, SLOW);
});
