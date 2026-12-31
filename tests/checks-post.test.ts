// 0.3.5 자동 검사 T7·T8: 팀장의 완료 보고(post)와 맡은 항목의 답(.pumasi/checks-035/SPEC-0.3.5.md 4-3·4-5 (가)·4-6).
// 틀은 tests/checks-fixture.ts. 대표 글은 지어낸 문장이다.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { checksBook, RETURNS_TOTAL } from "../server/checks/book.ts";
import { Store } from "../server/store.ts";
import { Bus } from "../server/bus.ts";
import { assigned, checksOn, itemOf, MOVE, ok, ONE, posts, refused, reports, requested, rest, SPEED, TWO, type Checks } from "./checks-fixture.ts";
import { until, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
const DONE = { kind: "완료", title: "첫 화면을 고쳤습니다", body: "두 가지를 바꿨습니다" };

/** 두 항목을 한 지시로 맡고 일하는 중인 팀장. */
async function working(opts: Parameters<typeof checksOn>[0] = {}, more: Record<string, unknown> = {}) {
  const t = await checksOn(opts);
  const { request } = await requested(t, TWO);
  const reply = await assigned(t, { text: "첫 화면 고치기", request_id: request.id, items: [SPEED, MOVE], ...more });
  return { ...t, request, reply, speed: itemOf(t, request.id, SPEED.text), move: itemOf(t, request.id, MOVE.text) };
}
const run = (t: Checks) => t.store.listPendingExecutions().find(r => r.memberId === t.worker.id)!.runId;

describe("맡은 항목", () => {
  test("지시 끝에 [맡은 항목] 이 붙고, PM 의 답에는 맡긴 항목이 적힌다. items 가 없으면 PM 에게만 알리고 지시 글은 그대로다", async () => {
    const t = await working();
    const wire = t.runner.textsTo(t.worker.id).at(-1)!;
    expect(wire).toContain(["[맡은 항목] 완료 보고 때 post 의 results 에 하나씩 답한다. 막힘이면 blocked_items 에 막힌 항목 번호를 적는다.",
      `- ${t.speed.id} 속도 조절 — 대표 말: "${SPEED.quote}"`, `- ${t.move.id} 단추 왼쪽으로 — 대표 말: "${MOVE.quote}"`].join("\n"));
    expect(t.reply).toContain(`맡긴 항목: ${t.speed.id} 속도 조절, ${t.move.id} 단추 왼쪽으로`);
    expect(t.reply).not.toContain("아직 나누지 않은 말");

    const other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    const plain = await assigned(t, { text: "참고 자료 모으기", request_id: t.request.id }, other);
    expect(plain).toEndWith("이 지시가 맡은 항목을 적지 않았습니다");
    expect(t.runner.textsTo(other.id).at(-1)!).not.toContain("맡은 항목");
  }, SLOW);

  test("같은 말을 여러 팀장에게 다른 이름으로 나눠 맡겨도 앞서 맡은 이의 이름을 덮지 않는다. 지시 글에는 그 팀장에게 준 이름이 보인다", async () => {
    const t = await checksOn(), other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    const { request } = await requested(t, ONE);
    await assigned(t, { text: "웹에 넣기", request_id: request.id, items: [{ quote: ONE, text: "웹 환불 버튼" }] });
    await assigned(t, { text: "앱에 넣기", request_id: request.id, items: [{ quote: ONE, text: "앱 환불 버튼" }] }, other);
    const [item, ...rest] = t.book.items(request.id);
    expect([item!.text, rest]).toEqual(["웹 환불 버튼", []]);
    expect(t.runner.textsTo(other.id).at(-1)!).toContain(`- ${item!.id} 앱 환불 버튼 — 대표 말: "${ONE}"`);
    expect(await ok(t.call(t.worker, "post", { ...DONE, results: [{ item: item!.id, state: "done", ref: "첫 화면" }] }))).toContain("항목 1개 모두 답함");
    expect(t.book.links(item!.id).map(l => l.state)).toEqual(["done", null]);
  }, SLOW);

  test("맡길 때 준 이름은 그 직원의 답을 다루는 글에만 쓴다. PM 의 목록은 처음 이름 그대로고, 항목 번호로 맡기면 장부의 이름이다", async () => {
    const t = await checksOn(), other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    const { request } = await requested(t, ONE), quote = ONE;
    await assigned(t, { text: "웹에 넣기", request_id: request.id, items: [{ quote, text: "웹 환불 버튼" }] });
    await assigned(t, { text: "앱에 넣기", request_id: request.id, items: [{ quote, text: "앱 환불 버튼" }] }, other);
    const item = t.book.items(request.id)[0]!;
    expect(await refused(t.call(t.worker, "post", DONE))).toContain(`- ${item.id} 웹 환불 버튼`);
    const back = await refused(t.call(other, "post", DONE));
    expect(back).toContain(`- ${item.id} 앱 환불 버튼`);
    expect(back).not.toContain("웹 환불 버튼");
    t.runner.busy.delete(other.id);
    t.runner.cb({ type: "turn_end", memberId: other.id, finalText: "일을 마쳤습니다", isError: false });
    await until(() => reports(t).some(x => x.includes("(자동)")), "자동 알림");
    expect(reports(t).at(-1)).toContain(`답하지 않은 항목: ${item.id} 앱 환불 버튼`);
    // 목록(PM 도구·앱)은 처음 이름 하나다.
    const list = await ok(t.call(t.pm, "request_items", { request_id: request.id }));
    expect(list).toContain("웹 환불 버튼");
    expect(list).not.toContain("앱 환불 버튼");
    expect(t.book.listing(request.id).items.map(i => i.text)).toEqual(["웹 환불 버튼"]);
    // 다음 지시에서는 번호로만 맡겼다: 그 지시에 보인 장부의 이름을 쓴다.
    await rest(t, other);
    await assigned(t, { text: "이어서 하기", items: [{ item: item.id }] }, other);
    expect(await refused(t.call(other, "post", { ...DONE, title: "이어서 했습니다" }))).toContain(`- ${item.id} 웹 환불 버튼`);
  }, SLOW);

  test("덮지 않은 말을 PM 에게 알린다. 대표 글에 없는 인용은 거절하고 아무것도 남기지 않는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    const before = t.store.listDeliveries(t.project.id).length;
    expect(await refused(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "하기", items: [SPEED, { quote: "글꼴도 바꿔 줘", text: "글꼴" }] }))).toContain('대표 글에 없는 문장입니다: "글꼴도 바꿔 줘"');
    expect(await refused(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "하기", items: [{ item: "ri_none" }] }))).toContain("항목을 찾을 수 없습니다: ri_none");
    expect(t.store.listDeliveries(t.project.id)).toHaveLength(before);
    expect(t.book.items(request.id).map(i => i.whole)).toEqual([true]);
    const reply = await assigned(t, { text: "속도부터", items: [SPEED] });
    expect(reply).toContain('아직 나누지 않은 말: "');
    expect(reply).toContain("왼쪽으로 옮겨 줘");
    // 이미 나눈 항목은 번호로 다른 팀장에게도 맡긴다.
    const other = t.shaped(await withWorker(t, "문서 정리", "docs")), speed = itemOf(t, request.id, SPEED.text);
    await assigned(t, { text: "속도 자료", items: [{ item: `#${speed.id}` }] }, other);
    expect(t.book.links(speed.id).map(l => l.memberId).sort()).toEqual([t.worker.id, other.id].sort());
  }, SLOW);

  test("이 턴의 요청이 여럿이면 어느 요청인지 정하게 한다. team_add·team_resume 의 첫 지시에도 항목이 붙는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    const added = await ok(t.call(t.pm, "team_add", { name: "화면 속도", role: "화면", handle: "speed", first_instruction: "속도 고치기", items: [SPEED] }));
    const speed = itemOf(t, request.id, SPEED.text);
    expect(added).toContain(`맡긴 항목: ${speed.id} 속도 조절`);
    const lead = t.store.getMemberByHandle(t.project.id, "speed")!;
    expect(t.store.listDeliveries(t.project.id).find(d => d.memberId === lead.id)!.text).toContain(`- ${speed.id} 속도 조절`);
    expect(t.book.links(speed.id)).toMatchObject([{ memberId: lead.id }]);
    expect(await refused(t.call(t.pm, "team_add", { name: "화면 글꼴", role: "화면", handle: "font", first_instruction: "글꼴", items: [{ quote: "글꼴을 바꿔 줘", text: "글꼴" }] }))).toContain("대표 글에 없는 문장입니다");
    expect(t.store.getMemberByHandle(t.project.id, "font")).toBeNull();
    const resumed = await ok(t.call(t.pm, "team_resume", { member: t.worker.handle, first_instruction: "단추 옮기기", items: [MOVE] }));
    expect(resumed).toContain("맡긴 항목: ");
    expect(t.book.links(itemOf(t, request.id, MOVE.text).id)).toMatchObject([{ memberId: t.worker.id }]);

    const second = await requested(t, ONE);
    // 두 요청이 한 턴에 실린 것처럼: 앞 요청을 맡긴 팀장의 보고와 새 요청이 함께 온 턴.
    const turn = t.store.listPendingExecutions().find(r => r.memberId === t.pm.id)!;
    t.db.query("UPDATE execution_journal SET delivery_ids_json = ? WHERE run_id = ?").run(JSON.stringify([...turn.deliveryIds, t.store.listDeliveries(t.project.id).find(d => d.kind === "request" && d.text.includes(request.id))!.id]), turn.runId);
    expect(await refused(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "하기", items: [{ quote: ONE, text: "환불 버튼" }] }))).toContain("어느 요청의 항목인지 정해 주세요");
    await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "하기", request_id: second.request.id, items: [{ quote: ONE, text: "환불 버튼" }] }));
  }, SLOW);
});

describe("T7 팀장의 완료", () => {
  test("하나도 답하지 않으면 저장하지 않고 돌려보낸다. 하나라도 답하면 받고 나머지는 '아직'으로 남긴다", async () => {
    const t = await working(), before = posts(t).length;
    const back = await refused(t.call(t.worker, "post", DONE));
    expect(back).toBe(["완료를 저장하지 않았습니다. 맡은 항목에 답이 없습니다.", `- ${t.speed.id} 속도 조절`, `- ${t.move.id} 단추 왼쪽으로`,
      "post 를 다시 부르며 results 에 답하세요. 했으면 done 과 ref(어디를 보면 되는지), 못 했으면 not_done 과 까닭입니다. 아직 하는 중인 항목은 적지 않아도 됩니다. 하나도 끝나지 않았으면 kind 를 진행으로 남기세요."].join("\n"));
    expect(posts(t)).toHaveLength(before);
    // 거절한 턴에도 횟수와 기록이 남는다.
    expect([t.speed, t.move].map(i => t.book.item(i.id)!.returns)).toEqual([1, 1]);
    expect(t.book.runs(t.project.id).filter(r => r.result === "returned")).toMatchObject([{ place: "post", code: "items_unanswered", mode: "on" }]);

    const text = await ok(t.call(t.worker, "post", { ...DONE, results: [{ item: `#${t.speed.id}`, state: "done", ref: "첫 화면" }] }));
    expect(text).toContain("항목 2개 중 1개 답함. 아직: 단추 왼쪽으로");
    expect(t.book.item(t.speed.id)).toMatchObject({ state: "done", ref: "첫 화면" });
    expect(t.book.item(t.move.id)!.state).toBe("open");
    expect(reports(t).at(-1)).toContain("[항목] 2개 중 1개 답함. 아직: 단추 왼쪽으로");
    // 같은 턴의 나머지 보고는 막히지 않고 마저 답한다.
    expect(await ok(t.call(t.worker, "post", { ...DONE, title: "단추도 옮겼습니다", results: [{ item: t.move.id, state: "not_done", note: "디자인이 정해지지 않음" }] }))).toContain("항목 2개 모두 답함");
    expect(t.book.item(t.move.id)).toMatchObject({ state: "not_done", note: expect.stringContaining("디자인이 정해지지 않음") });
  }, SLOW);

  test("맡지 않은 번호와 빠진 칸은 돌려보낸다. 진행·막힘·알림은 막지 않고 답을 받아 적는다", async () => {
    const t = await working();
    expect(await refused(t.call(t.worker, "post", { ...DONE, results: [{ item: "ri_other", state: "done", ref: "첫 화면" }, { item: t.speed.id, state: "done", ref: "첫 화면" }] }))).toContain("이 지시에서 맡은 항목이 아닙니다.\n- ri_other");
    expect(t.book.item(t.speed.id)!.state).toBe("open");
    const lacking = await refused(t.call(t.worker, "post", { ...DONE, results: [{ item: t.speed.id, state: "done" }, { item: t.move.id, state: "not_done", note: "못 함" }] }));
    expect(lacking).toContain(`${t.speed.id}: done 에는 ref`);
    expect(lacking).toContain(`${t.move.id}: not_done 에는 note`);
    expect(await ok(t.call(t.worker, "post", { kind: "진행", title: "하는 중입니다" }))).toMatch(/^보고했습니다 #\S+\n기다리느라 .*$/);
    expect(await ok(t.call(t.worker, "post", { kind: "막힘", title: "권한이 필요합니다", results: [{ item: t.speed.id, state: "answered", note: "원래 빠릅니다" }, { item: "ri_other", state: "done", ref: "여기" }] }))).toContain("적지 않은 답: ri_other");
    expect(t.book.item(t.speed.id)!.state).toBe("answered");
    // report_id 조회와 함께 줄 수 없다.
    expect(await refused(t.call(t.worker, "post", { report_id: "msg_x", results: [] }))).toContain("report_id 조회와");
  }, SLOW);

  test("직원은 시킨 말이 아니라고 했지만 시키는 말투면 열어 두고 PM 보고에 되보인다", async () => {
    const t = await working();
    await ok(t.call(t.worker, "post", { ...DONE, results: [{ item: t.speed.id, state: "not_ask", note: "설명으로 읽힘" }, { item: t.move.id, state: "done", ref: "첫 화면" }] }));
    expect(t.book.item(t.speed.id)!.state).toBe("open");
    expect(reports(t).at(-1)).toContain(`다시 보세요: ${t.speed.id} 속도 조절(`);
  }, SLOW);

  test("옛 도구를 든 팀장이 results 를 글자로 넣거나 틀리게 넣어도 보고를 받는다. 새 도구면 거절한다", async () => {
    const t = await working({ shaped: false }), results = [{ item: t.speed.id, state: "done", ref: "첫 화면" }];
    expect(await ok(t.call(t.worker, "post", { ...DONE, results: JSON.stringify(results) }))).toContain("보고했습니다");
    expect(t.book.item(t.speed.id)!.state).toBe("done");
    expect(await ok(t.call(t.worker, "post", { ...DONE, title: "나머지도 끝냈습니다", results: "단추 왼쪽으로: 했음", owner_words: "없음" }))).toContain("보고했습니다");
    expect(t.book.item(t.move.id)!.state).toBe("open");
    t.book.noteToolShape(t.worker.id, "checks1");
    expect(await refused(t.call(t.worker, "post", { ...DONE, results: JSON.stringify(results) }))).toContain("인자가 잘못되었습니다. results");
  }, SLOW);

  test("급한 지시의 완료는 막지 않고 표시만 한다", async () => {
    const t = await working({}, { urgent: true });
    expect(await ok(t.call(t.worker, "post", DONE))).toContain("아직: 속도 조절, 단추 왼쪽으로");
    expect(reports(t).at(-1)).toContain("[서버 검사] 걸린 채 온 보고입니다: 답하지 않은 항목 속도 조절, 단추 왼쪽으로");
    expect(t.book.runs(t.project.id).map(r => r.result)).toContain("sent_marked");
    expect(t.book.item(t.speed.id)!.returns).toBe(0);
  }, SLOW);

  test("항목을 맡지 않은 지시와 앞 지시의 항목으로는 막지 않는다. 앞서 맡은 항목이 비었으면 도구 답에서만 알린다", async () => {
    const t = await working();
    await rest(t, t.worker);
    const runs = t.book.runs(t.project.id).length;
    await assigned(t, { text: "다른 일 하나" });
    expect(await ok(t.call(t.worker, "post", { ...DONE, title: "다른 일을 끝냈습니다" }))).toMatch(new RegExp(`^보고했습니다 #\\S+\n앞서 맡은 항목에 아직 답이 없습니다: ${t.speed.id} 속도 조절, ${t.move.id} 단추 왼쪽으로\\. .*results 에 답하세요$`));
    expect(t.book.runs(t.project.id)).toHaveLength(runs);
    // 알려 준 대로 답하면 적히고, 남은 것만 다시 알린다. 다 답하면 아무 줄도 없다.
    const later = (id: string, kind = "진행") => t.call(t.worker, "post", { kind, title: "앞서 맡은 일의 답", results: [{ item: id, state: "done", ref: "첫 화면" }] });
    expect(await ok(later(t.speed.id))).not.toContain("아직 답이 없습니다");
    expect(await ok(t.call(t.worker, "post", { ...DONE, title: "하나 더 끝냈습니다" }))).toContain(`아직 답이 없습니다: ${t.move.id} 단추 왼쪽으로. `);
    expect(await ok(later(t.move.id, "완료"))).not.toContain("아직 답이 없습니다");
    expect(t.book.items(t.request.id).filter(i => i.state === "open")).toEqual([]);
  }, SLOW);

  test("앞 지시에서 '아직'으로 남긴 항목의 답을 다음 지시의 보고에서도 받는다. 이미 답한 항목은 막지 않고 적지 않은 까닭을 PM 에게도 알린다", async () => {
    const t = await working();
    await ok(t.call(t.worker, "post", { ...DONE, results: [{ item: t.speed.id, state: "done", ref: "첫 화면" }] }));
    await rest(t, t.worker);
    await assigned(t, { text: "다른 일 하나" });
    const reply = await ok(t.call(t.worker, "post", { ...DONE, title: "단추도 옮겼습니다", results: [{ item: t.move.id, state: "done", ref: "둘째 화면" }, { item: t.speed.id, state: "not_done", note: "다시 보니 못 했습니다" }] }));
    expect(reply).toContain("앞서 받은 지시의 항목에도 답을 적었습니다: 단추 왼쪽으로");
    expect(reply).toContain(`적지 않은 답: ${t.speed.id}: 앞선 보고에서 이미 답한 항목입니다`);
    expect(reports(t).at(-1)).toContain(`[항목] 적지 않은 답: ${t.speed.id}:`);
    expect(t.book.item(t.move.id)).toMatchObject({ state: "done", ref: "둘째 화면" });
    expect(t.book.item(t.speed.id)).toMatchObject({ state: "done", ref: "첫 화면" });
    // 남의 항목은 여전히 막는다.
    const other = t.shaped(await withWorker(t, "문서 정리", "docs"));
    await rest(t, t.pm);
    await assigned(t, { text: "자료 모으기" }, other);
    expect(await refused(t.call(other, "post", { ...DONE, results: [{ item: t.move.id, state: "done", ref: "여기" }] }))).toContain("이 지시에서 맡은 항목이 아닙니다");
  }, SLOW);

  test("돌려보낸 뒤 진행으로 남기고 턴을 끝내면 그 글로 PM 을 깨우고 보고 보완은 묻지 않는다", async () => {
    const t = await working();
    await refused(t.call(t.worker, "post", DONE));
    await ok(t.call(t.worker, "post", { kind: "진행", title: "속도는 아직 보는 중입니다" }));
    const mine = () => t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.pm.id && d.kind === "report" && d.text.includes("속도는 아직 보는 중입니다"));
    expect(mine().map(d => d.wake)).toEqual([false]);
    t.runner.end(t.worker.id);
    await until(() => mine().some(d => d.wake), "PM 을 깨우는 보고");
    expect(mine()).toHaveLength(1);
    expect(mine()[0]!.text).toEndWith(`서버가 완료를 돌려보낸 뒤 이 글로 턴을 끝냈습니다. 이어서 할 일을 정하세요.\n답하지 않은 항목: ${t.speed.id} 속도 조절, ${t.move.id} 단추 왼쪽으로`);
    await rest(t, t.worker);
    expect(t.store.listDeliveries(t.project.id).some(d => d.memberId === t.worker.id && d.text.includes("보고 보완"))).toBe(false);
  }, SLOW);

  test("돌려보낸 뒤 고쳐 완료했으면 PM 을 따로 깨우지 않는다", async () => {
    const t = await working();
    await refused(t.call(t.worker, "post", DONE));
    await ok(t.call(t.worker, "post", { kind: "진행", title: "답을 채우는 중입니다" }));
    await ok(t.call(t.worker, "post", { ...DONE, results: [{ item: t.speed.id, state: "done", ref: "첫 화면" }] }));
    const before = reports(t).length;
    await rest(t, t.worker);
    expect(reports(t)).toHaveLength(before);
    expect(reports(t).some(x => x.includes("서버가 완료를 돌려보낸 뒤"))).toBe(false);
  }, SLOW);

  test("보고 없이 끝난 턴의 자동 알림에 답하지 않은 항목을 적는다(PM 에게 가는 글에만)", async () => {
    const t = await working();
    t.runner.busy.delete(t.worker.id);
    t.runner.cb({ type: "turn_end", memberId: t.worker.id, finalText: "일을 마쳤습니다", isError: false });
    await until(() => reports(t).some(x => x.includes("(자동)")), "자동 알림");
    expect(reports(t).at(-1)).toEndWith(`답하지 않은 항목: ${t.speed.id} 속도 조절, ${t.move.id} 단추 왼쪽으로`);
    expect(posts(t).at(-1)!.body).toBe("일을 마쳤습니다");
  }, SLOW);
});

describe("T8 돌려보내는 횟수", () => {
  test("한 턴에 두 번까지. 세 번째는 받고 PM 글에 표시하며 '막힘'으로 바꾸지 않는다. 푸시도 없다", async () => {
    const t = await working(), pushes = () => (t.db.query("SELECT COUNT(*) AS n FROM push_events").get() as { n: number }).n;
    const before = pushes();
    for (const n of [1, 2]) expect(await refused(t.call(t.worker, "post", { ...DONE, title: `고쳤습니다 ${n}` }))).toContain("완료를 저장하지 않았습니다");
    expect(await ok(t.call(t.worker, "post", { ...DONE, title: "고쳤습니다 3" }))).toContain("항목 2개 중 0개 답함");
    expect(posts(t).at(-1)).toMatchObject({ kind: "완료", title: "고쳤습니다 3" });
    expect(reports(t).at(-1)).toContain("[서버 검사] 걸린 채 온 보고입니다: 답하지 않은 항목 속도 조절, 단추 왼쪽으로");
    expect(t.store.requireMember(t.worker.id).status).not.toBe("blocked");
    expect(t.orch.ownerRequest(t.project.id, t.request.id).stage).toBe("reported");
    expect(pushes()).toBe(before);
    expect(t.book.item(t.speed.id)).toMatchObject({ state: "open", returns: 2 });
    expect(t.book.runs(t.project.id).filter(r => r.place === "post").map(r => r.result).sort()).toEqual(["returned", "returned", "sent_marked"]);
  }, SLOW);

  test("고친 것 없이 같은 보고가 또 오면 바로 받는다", async () => {
    const t = await working();
    await refused(t.call(t.worker, "post", DONE));
    await ok(t.call(t.worker, "post", DONE));
    expect(t.book.item(t.speed.id)).toMatchObject({ state: "open", returns: 1 });
  }, SLOW);

  test("항목마다 통틀어 네 번을 넘기면 다음 턴에도 돌려보내지 않는다", async () => {
    const t = await working();
    for (let turn = 0; turn < 2; turn++) {
      if (turn) { await rest(t, t.worker); await assigned(t, { text: `다시 하기 ${turn}`, items: [{ item: t.speed.id }, { item: t.move.id }] }); }
      for (const n of [1, 2]) await refused(t.call(t.worker, "post", { ...DONE, title: `고쳤습니다 ${turn}-${n}` }));
    }
    expect(t.book.item(t.speed.id)!.returns).toBe(RETURNS_TOTAL);
    await rest(t, t.worker);
    await assigned(t, { text: "마지막으로 하기", items: [{ item: t.speed.id }, { item: t.move.id }] });
    await ok(t.call(t.worker, "post", { ...DONE, title: "고쳤습니다 끝" }));
    expect(t.book.runs(t.project.id).filter(r => r.result === "sent_marked")).toHaveLength(1);
  }, SLOW);

  test("서버를 다시 켜도 횟수가 이어진다", async () => {
    const t = await working();
    await refused(t.call(t.worker, "post", DONE));
    const db = new Database(t.config.dbPath, { readonly: true }), book = checksBook(new Store(db as never, new Bus()));
    expect(book.returnedCount({ place: "post", runId: run(t) })).toBe(1);
    expect(book.item(t.speed.id)!.returns).toBe(1);
    db.close();
  }, SLOW);

  test("맡지 않은 번호만 있는 보고도 두 번 뒤에는 받는다", async () => {
    const t = await working(), wrong = (n: number) => t.call(t.worker, "post", { ...DONE, title: `보고 ${n}`, results: [{ item: "ri_other", state: "done", ref: "첫 화면" }] });
    await refused(wrong(1)); await refused(wrong(2));
    expect(await ok(wrong(3))).toContain("적지 않은 답: ri_other");
  }, SLOW);
});
