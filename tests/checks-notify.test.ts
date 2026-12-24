// 0.3.5 자동 검사 T10·T11: PM 의 owner_notify 와 요청의 빈 항목, 소식에 붙는 남은 수, PM 봉투의 [빈 항목] 한 줄, request_items
// (.pumasi/checks-035/SPEC-0.3.5.md 4-5 (나)·4-6·4-7·4-8). 틀은 tests/checks-fixture.ts. 대표 글은 지어낸 문장이다.
import { describe, expect, test } from "bun:test";
import { assigned, checksOn, itemOf, MOVE, news, ok, ONE, refused, requested, rest, SPEED, TWO, type Checks } from "./checks-fixture.ts";
import { httpApi, ownerSays, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
const finish = (t: Checks, requestId: string | undefined, more: Record<string, unknown> = {}) => t.call(t.pm, "owner_notify", { kind: "완료", title: "첫 화면을 고쳤습니다", ...(requestId ? { request_id: requestId } : {}), ...more });
const stage = (t: Checks, id: string) => t.orch.ownerRequest(t.project.id, id).stage;
const done = (id: string) => ({ item: id, state: "done", ref: "첫 화면" });
const openLines = (t: Checks) => t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.pm.id && d.text.startsWith("[시스템] [빈 항목]")).map(d => d.text);

describe("T10 요청을 끝내는 완료", () => {
  test("한 가지만 시킨 요청은 그냥 끝나고, 그 완료가 항목의 답이 된다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, ONE);
    expect(await ok(finish(t, request.id))).toMatch(/^비서에게 알렸습니다 #\S+ · 요청 #\S+: 끝남\. 대표에게 따로 post 하지 마세요$/);
    expect(stage(t, request.id)).toBe("done");
    expect(t.book.items(request.id)).toMatchObject([{ whole: true, state: "done", via: "server", ref: expect.stringMatching(/^#msg_/) }]);
    expect(news(t).at(-1)).not.toContain("가지 중");
  }, SLOW);

  test("나누지 않은 말이 둘 이상이면 돌려보낸다. 직접 확인한 답을 채우면 끝난다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    const back = await refused(finish(t, request.id));
    expect(back).toContain("요청을 끝내지 않았습니다. 2가지 중 답이 없는 것이 2가지입니다.");
    expect(back).toContain(`- 아직 나누지 않은 말: "${SPEED.quote}`);
    expect(stage(t, request.id)).not.toBe("done");
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, MOVE] }));
    const speed = itemOf(t, request.id, SPEED.text), move = itemOf(t, request.id, MOVE.text);
    const left = await refused(finish(t, request.id, { results: [done(speed.id)] }));
    expect(left).toContain("2가지 중 답이 없는 것이 1가지입니다.");
    expect(left).toContain(`- ${move.id} 단추 왼쪽으로 — 맡은 이 없음`);
    expect(left).toContain("이번에 준 results 는 적어 두었습니다");
    expect(t.book.item(speed.id)).toMatchObject({ state: "done", via: "pm" });
    // 채운 뒤에는 횟수와 상관없이 끝난다.
    await ok(finish(t, request.id, { results: [done(move.id)] }));
    expect(stage(t, request.id)).toBe("done");
    expect(news(t).at(-1)).toContain("이 요청 2가지 중 2 끝");
  }, SLOW);

  test("두 번 돌려보낸 뒤 세 번째는 '일부 끝'이다: 요청은 열려 있고 소식은 바로 가며, 푸시 때문에 완료로 남지 않는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, MOVE], settle: [] }));
    const speed = itemOf(t, request.id, SPEED.text);
    await ok(t.call(t.pm, "request_items", { settle: [done(speed.id)] }));
    for (const n of [1, 2]) await refused(finish(t, request.id, { title: `고쳤습니다 ${n}` }));
    const reply = await ok(finish(t, request.id, { title: "고쳤습니다 3" }));
    expect(reply).toMatch(/^일부 끝으로 비서에게 알렸습니다 #\S+ · 요청 #\S+ 은 닫지 않았습니다\. 남은 것: 단추 왼쪽으로\. 끝나면 완료로 다시 남기세요$/);
    expect(stage(t, request.id)).not.toBe("done");
    expect(t.store.listMessages(t.project.id).findLast(m => m.title === "고쳤습니다 3")!.kind).toBe("알림");
    expect(news(t).at(-1)).toContain("일부 끝 — 2가지 중 1 끝, 남은 것: 단추 왼쪽으로 — PM");
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes("일부 끝 — ")), "일부 끝 소식이 바로 감");
    // 남은 것을 채우면 닫힌다.
    await ok(finish(t, request.id, { results: [done(itemOf(t, request.id, MOVE.text).id)] }));
    expect(stage(t, request.id)).toBe("done");
  }, SLOW);

  test("두 번 돌려보낸 뒤 대표가 덧붙이면 횟수를 처음부터 센다. PM 이 나눈 것으로는 다시 세지 않는다", async () => {
    const t = await checksOn();
    const { request, said } = await requested(t, TWO);
    await refused(finish(t, request.id, { title: "고쳤습니다 1" }));
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, MOVE] }));
    await refused(finish(t, request.id, { title: "고쳤습니다 2" }));
    await Bun.sleep(3);
    const more = await ownerSays(t, "제목 글자는 조금만 키워 줘. 그리고 바닥글은 지워 줘");
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [said.id, more.id] });
    await rest(t, t.pm); // 덧붙임이 PM 에게 들어간다
    expect(await refused(finish(t, request.id, { title: "고쳤습니다 3" }))).toContain("요청을 끝내지 않았습니다. 4가지 중 답이 없는 것이 4가지입니다.");
    expect(t.book.returnedCount({ place: "owner_notify", requestId: request.id })).toBe(1);
  }, SLOW);

  test("못 한 것이 섞인 완료는 받고 소식에 까닭을 붙인다. 직원이 못 했다고 한 것을 PM 이 했음으로 바꾸지 못한다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    await assigned(t, { text: "첫 화면 고치기", items: [SPEED, MOVE] });
    const speed = itemOf(t, request.id, SPEED.text), move = itemOf(t, request.id, MOVE.text);
    await ok(t.call(t.worker, "post", { kind: "완료", title: "속도를 고쳤습니다", results: [done(speed.id), { item: move.id, state: "not_done", note: "디자인이 정해지지 않음" }] }));
    expect(await refused(finish(t, request.id, { results: [done(move.id)] }))).toContain("직원이 못 했다고 한 항목입니다");
    expect(await refused(t.call(t.pm, "request_items", { settle: [{ item: move.id, state: "not_ask", note: "곁말" }] }))).toContain("직원이 못 했다고 한 항목입니다");
    expect(await refused(t.call(t.pm, "request_items", { request_id: request.id, not_ask: [{ quote: MOVE.quote, note: "곁말" }] }))).toContain("직원이 못 했다고 한 말입니다");
    expect(t.book.item(move.id)!.state).toBe("not_done");
    expect(stage(t, request.id)).not.toBe("done");
    await ok(finish(t, request.id));
    expect(stage(t, request.id)).toBe("done");
    expect(news(t).at(-1)).toContain("2가지 중 1 끝");
    expect(news(t).at(-1)).toContain("1가지는 못 했어요: 단추 왼쪽으로(");
  }, SLOW);

  test("request_id 없는 완료는 막지 않고 도구 답에만 알린다. 요청이 없는 턴이면 아무것도 붙지 않는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, ONE);
    expect(await ok(finish(t, undefined))).toEndWith(`요청 #${request.id} 를 끝낸 것이면 request_id 를 넣어 다시 남기세요`);
    await ok(finish(t, request.id));
    await rest(t, t.pm);
    expect(await ok(finish(t, undefined, { title: "다른 소식입니다" }))).toMatch(/^비서에게 알렸습니다 #\S+\. 대표에게 따로 post 하지 마세요$/);
    expect(news(t).at(-1)).toMatch(/「다른 소식입니다」 #\S+$/);
  }, SLOW);

  test("취소한 요청의 열린 항목은 닫힌다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    const stop = await ownerSays(t, "그 일은 그만해 주세요");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    expect(t.book.items(request.id)).toMatchObject([{ state: "not_ask", via: "server", note: "요청을 취소함" }]);
  }, SLOW);
});

describe("무엇이 완료를 막나", () => {
  test("나누지 않고 여러 팀장에게 맡긴 한 마디는 모두 답하기 전에는 PM 의 완료로 끝나지 않는다", async () => {
    const t = await checksOn(), other = t.shaped(await withWorker(t, "결제 화면", "pay-screen"));
    const { request } = await requested(t, ONE), whole = t.book.items(request.id)[0]!;
    await assigned(t, { text: "웹 쪽 버튼", request_id: request.id, items: [{ item: whole.id }] });
    await assigned(t, { text: "앱 쪽 버튼", request_id: request.id, items: [{ item: whole.id }] }, other);
    const answer = (m: typeof other) => t.call(m, "post", { kind: "완료", title: "버튼을 넣었습니다", results: [{ item: whole.id, state: "done", ref: "첫 화면" }] });
    await ok(answer(t.worker));
    const text = await refused(finish(t, request.id));
    expect(text).toContain("1가지 중 답이 없는 것이 1가지입니다");
    expect(text).toContain(`${whole.id} 통째 "${ONE}" — ${other.name} 답 없음`);
    expect(t.book.item(whole.id)!.state).toBe("open");
    await ok(answer(other));
    await ok(finish(t, request.id));
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
  }, SLOW);

  test("설명·불평·감탄은 PM 의 도구 답에만 보이고 완료를 막지 않는다. 시킨 말과 물음은 막는다", async () => {
    const t = await checksOn();
    // 시킨 말이 하나뿐이면 나누지 않아도 완료가 답이다.
    const plain = await requested(t, "어제부터 첫 화면이 느립니다. 손님 두 분이 불편하다고 했습니다. 속도를 고쳐 줘");
    await ok(finish(t, plain.request.id));
    expect(t.book.items(plain.request.id)[0]).toMatchObject({ state: "done", via: "server" });
    const mixed = await requested(t, "오 진짜 괜찮은데 첫 화면 속도 조절 좀 해줘. 어제부터 손님들이 많이 불편해합니다. 언제쯤 끝날까요?");
    const text = await ok(t.call(t.pm, "request_items", { request_id: mixed.request.id, split: [SPEED] }));
    expect(text).toContain('아직 나누지 않은 말: "어제부터 손님들이 많이 불편해합니다.", "언제쯤 끝날까요?"');
    const refusal = await refused(finish(t, mixed.request.id, { results: [done(itemOf(t, mixed.request.id, SPEED.text).id)] }));
    expect(refusal).toContain('- 아직 나누지 않은 말: "언제쯤 끝날까요?"');
    expect(refusal).not.toContain("불편해합니다");
  }, SLOW);

  test("말에 딸린 캡처는 따로 세지 않는다. 그림만 보낸 글이나 PM 이 맡긴 그림은 센다", async () => {
    const t = await checksOn(), source = { projectId: t.project.id, sourceKind: "message" as const };
    const { request, said } = await requested(t, TWO);
    t.book.addSource({ ...source, requestId: request.id, sourceId: said.id, body: said.body, attachments: [{ id: "att_1" }] });
    const shot = t.book.items(request.id).find(i => i.attachmentId)!;
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, MOVE] }));
    expect(t.book.overview(request.id).counts.total).toBe(2);
    expect(t.book.openItems(t.project.id).map(o => o.item.id)).not.toContain(shot.id);
    await ok(finish(t, request.id, { results: [SPEED, MOVE].map(x => done(itemOf(t, request.id, x.text).id)) }));
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");

    const next = await requested(t, ONE);
    t.book.addSource({ ...source, requestId: next.request.id, sourceId: next.said.id, body: next.said.body, attachments: [{ id: "att_2" }] });
    const given = t.book.items(next.request.id).find(i => i.attachmentId)!;
    await assigned(t, { text: "그림대로 고치기", request_id: next.request.id, items: [{ item: given.id }] });
    expect(await refused(finish(t, next.request.id))).toContain(`${given.id} 첨부한 그림 1`);
  }, SLOW);
});

describe("T11 나가는 길의 남은 수", () => {
  test("알림·막힘 소식에 남은 수가 붙고 막지 않는다. request_id 가 없으면 이 턴에 이어진 요청을 적는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, MOVE], settle: [] }));
    await ok(t.call(t.pm, "request_items", { settle: [done(itemOf(t, request.id, SPEED.text).id)] }));
    const counts = "2가지 중 1 끝, 남은 것: 단추 왼쪽으로";
    await ok(t.call(t.pm, "owner_notify", { kind: "알림", title: "속도부터 고쳤습니다", request_id: request.id, urgent: true }));
    expect(news(t).at(-1)).toEndWith(` · 이 요청 ${counts}`);
    await ok(t.call(t.pm, "owner_notify", { kind: "알림", title: "참고하실 것이 있습니다", body: "긴 설명 ".repeat(200) }));
    expect(news(t).at(-1)).toEndWith(` · 요청 #${request.id} ${counts}`);
    await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "권한이 필요합니다", request_id: request.id }));
    expect(news(t).at(-1)).toEndWith(` · 이 요청 ${counts}`);
    // 닫을 때 남는 짧은 글(closeNote)에는 숫자를 넣지 않는다.
    expect(t.orch.ownerRequest(t.project.id, request.id).closeNote ?? "").not.toContain("가지 중");
  }, SLOW);

  test("나눈 것은 다 끝났지만 덧붙인 말이 남았으면 '2가지 중 2 끝'이라 하지 않는다", async () => {
    const t = await checksOn(), api = await httpApi(t);
    const { request, said } = await requested(t, TWO);
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, MOVE] }));
    const ids = [SPEED, MOVE].map(x => itemOf(t, request.id, x.text).id), row = async () => (await (await api("GET", `/api/projects/${t.project.id}/requests`)).json()) as Record<string, unknown>;
    const tell = async (title: string) => { await ok(t.call(t.pm, "owner_notify", { kind: "알림", title, request_id: request.id, urgent: true })); return news(t).at(-1)!; };
    await ok(t.call(t.pm, "request_items", { settle: [done(ids[0]!)] }));
    const more = await ownerSays(t, "제목 글자도 조금 키워 줘");
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [said.id, more.id] });
    expect(await tell("속도부터 고쳤습니다")).toEndWith(' · 이 요청 2가지 중 1 끝, 남은 것: 단추 왼쪽으로, 나누지 않은 말 있음: "제목 글자도 조금 키워 줘"');
    expect(JSON.stringify(await row())).toContain('"openItemNames":["단추 왼쪽으로"]');
    await ok(t.call(t.pm, "request_items", { settle: [done(ids[1]!)] }));
    expect(await tell("단추도 옮겼습니다")).toEndWith(' · 이 요청 나눈 2가지는 끝, 나누지 않은 말 있음: "제목 글자도 조금 키워 줘"');
    expect(JSON.stringify(await row())).not.toContain("itemCounts");
    // 한 마디뿐인 덧붙임은 PM 의 완료가 답이다.
    await rest(t, t.pm);
    await ok(finish(t, request.id));
    expect(news(t).at(-1)).toContain("이 요청 2가지 중 2 끝");
    expect(JSON.stringify(await row())).toContain("itemCounts");
  }, SLOW);

  test("[빈 항목] 은 PM 이 다음에 받는 봉투에 바뀐 때만 한 번 실리고, 그것 때문에 깨우지 않는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    // 막 받은 요청의 봉투에는 싣지 않는다.
    expect(openLines(t)).toEqual([]);
    await assigned(t, { text: "속도 고치기", items: [SPEED] });
    await ok(t.call(t.pm, "request_items", { request_id: request.id, split: [MOVE] }));
    const speed = itemOf(t, request.id, SPEED.text), move = itemOf(t, request.id, MOVE.text);
    expect(openLines(t)).toEqual([]);
    // PM 이 다음에 받는 봉투(여기서는 알림을 남기라는 안내)에 실린다. 하는 중인 항목은 빼고 맡은 이가 없는 것만.
    const line = `[시스템] [빈 항목] 1 — ${move.id} 단추 왼쪽으로(맡은 이 없음)`;
    await rest(t, t.pm);
    expect(openLines(t)).toEqual([line]);
    expect(t.store.listDeliveries(t.project.id).find(d => d.text === line)!.wake).toBe(false);
    expect(t.runner.textsTo(t.pm.id).filter(x => x.includes(line))).toHaveLength(1);
    expect(t.runner.textsTo(t.pm.id).some(x => x.trim() === line)).toBe(false);
    const report = async (title: string) => { await ok(t.call(t.worker, "post", { kind: "막힘", title })); await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(title)), "PM 이 보고를 받음"); const wire = t.runner.textsTo(t.pm.id).at(-1)!; await rest(t, t.pm); return wire; };
    expect(await report("권한이 필요합니다")).not.toContain("[빈 항목]");
    // 기다리는 것으로 적으면 빠진다.
    expect(await ok(t.call(t.pm, "request_items", { wait: [{ item: move.id, for: "대표 시안", until: "2099-01-01" }] }))).toContain("기다림: 대표 시안");
    await rest(t, t.worker);
    // 답 없이 턴이 끝난 항목은 그 팀장의 답 없음으로 보인다.
    await assigned(t, { text: "다른 일" });
    expect(await report("다른 일이 막혔습니다")).toContain(`[빈 항목] 1 — ${speed.id} 속도 조절(결제 연동 답 없음`);
  }, SLOW);

  test("직원·비서·검사를 끈 프로젝트의 봉투에는 [빈 항목] 이 없다", async () => {
    const t = await checksOn({ items: "off" });
    const { request } = await requested(t, TWO);
    await assigned(t, { text: "속도 고치기", request_id: request.id });
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "권한이 필요합니다" }));
    await rest(t, t.pm);
    expect(t.runner.sent.some(s => s.text.includes("[빈 항목]") || s.text.includes("[맡은 항목]"))).toBe(false);
    expect(t.book.items(request.id)).toEqual([]);
  }, SLOW);
});

describe("request_items", () => {
  test("빈 부름은 열린 항목과 나누지 않은 말, 답은 항목마다 한 줄. 하나라도 틀리면 모두 되돌린다", async () => {
    const t = await checksOn();
    const { request, said } = await requested(t, TWO);
    const whole = t.book.items(request.id)[0]!;
    const view = await ok(t.call(t.pm, "request_items", {}));
    expect(view).toContain(`${whole.id} · 통째 "`);
    expect(view.split("\n").at(-1)).toStartWith('아직 나누지 않은 말: "');
    expect(await refused(t.call(t.pm, "request_items", { request_id: request.id, split: [SPEED, { quote: "없는 문장입니다", text: "없음" }] }))).toContain("대표 글에 없는 문장입니다");
    expect(t.book.items(request.id).map(i => i.id)).toEqual([whole.id]);
    const text = await ok(t.call(t.pm, "request_items", { request_id: `#${request.id}`, split: [SPEED], not_ask: [{ quote: MOVE.quote, note: "다른 화면 이야기" }] }));
    const speed = itemOf(t, request.id, SPEED.text);
    expect(text).toContain(`${speed.id} · 속도 조절 · 아직(맡은 이 없음)`);
    expect(text).toContain("시킨 말이 아님(PM 확인) · 다른 화면 이야기");
    expect(text).not.toContain("아직 나누지 않은 말");
    expect(await ok(t.call(t.pm, "request_items", { settle: [done(speed.id)] }))).toContain(`${speed.id} · 속도 조절 · 했음(PM 확인) · 첫 화면`);
    expect(await refused(t.call(t.pm, "request_items", { settle: [{ item: speed.id, state: "done" }] }))).toContain("done 에는 ref");
    // 지킬 글은 대표 글만 더하고, 뺄 때는 그 뒤에 대표가 한 말이 있어야 한다.
    expect(await refused(t.call(t.pm, "request_items", { keep: [{ message_id: "msg_none" }] }))).toContain("대표가 쓴 글이 아닙니다");
    expect(await ok(t.call(t.pm, "request_items", { request_id: request.id, keep: [{ message_id: said.id }] }))).toContain(`전문(대표 글 #${said.id}`);
    const keep = t.book.keeps(t.project.id)[0]!;
    expect(await refused(t.call(t.pm, "request_items", { unkeep: [{ keep: keep.id, reason: "바꾸기로 함", quote: "짧은 말" }] }))).toContain("12자보다 짧습니다");
    expect(await refused(t.call(t.pm, "request_items", { unkeep: [{ keep: keep.id, reason: "바꾸기로 함", quote: "그 글은 알아서 다듬어 주세요" }] }))).toContain("대표 글에 없습니다");
    await rest(t, t.secretary);
    await t.orch.sendUserMessage(t.project.id, { text: "그 글은 알아서 다듬어 주세요" });
    expect(await ok(t.call(t.pm, "request_items", { unkeep: [{ keep: keep.id, reason: "바꾸기로 함", quote: "그 글은 알아서 다듬어 주세요" }] }))).toContain(`지킬 글에서 뺐습니다: ${keep.id}`);
    expect(t.book.keep(keep.id)!.on).toBe(false);
  }, SLOW);

  test("지킬 글은 자기 글을 근거로 뺄 수 없다. 그 글에 든 괄호 지시로는 된다", async () => {
    const t = await checksOn({ text: "on" }), order = "(이 글은 알아서 다듬어도 괜찮아요)";
    const { request, said } = await requested(t, `저희 앱은 문제를 풀며 배우는 앱입니다.\n하루에 다섯 문제면 충분합니다. ${order}`);
    await ok(t.call(t.pm, "request_items", { request_id: request.id, keep: [{ message_id: said.id }] }));
    const keep = t.book.keeps(t.project.id)[0]!, drop = (quote: string) => t.call(t.pm, "request_items", { unkeep: [{ keep: keep.id, reason: "바꾸기로 함", quote }] });
    expect(await refused(drop("저희 앱은 문제를 풀며 배우는 앱입니다"))).toContain("전문보다 앞서 한 말이거나 다른 쪽의 지시입니다");
    expect(t.book.keep(keep.id)!.on).toBe(true);
    await ok(drop("이 글은 알아서 다듬어도 괜찮아요"));
    expect(t.book.keep(keep.id)!.on).toBe(false);
  }, SLOW);

  test("한 대표 글이 두 요청의 근거면, 다른 요청의 항목이 된 말은 그 요청과 항목을 알려 준다", async () => {
    const t = await checksOn();
    const a = await requested(t, TWO);
    await ok(t.call(t.pm, "request_items", { request_id: a.request.id, split: [SPEED] }));
    // 비서가 같은 글을 둘째 요청의 근거로도 들었다.
    const b = await requested(t, ONE, [a.said.id]), speed = itemOf(t, a.request.id, SPEED.text);
    expect(b.request.id).not.toBe(a.request.id);
    const give = (quote: string) => t.call(t.pm, "team_assign", { member: t.worker.handle, text: "하기", request_id: b.request.id, items: [{ quote, text: "이름" }] });
    expect(await refused(give(SPEED.quote))).toContain(`이 말은 요청 #${a.request.id} 의 항목입니다: ${speed.id} 속도 조절. items 에 item 으로 그 id 를 넣으세요`);
    expect(await refused(give(MOVE.quote))).toContain(`이 말은 요청 #${a.request.id} 의 대표 글입니다: "${MOVE.quote}". request_id 를 #${a.request.id} 로 넣으세요`);
    expect(await refused(t.call(t.pm, "request_items", { request_id: b.request.id, not_ask: [{ quote: SPEED.quote, note: "곁말" }] }))).toContain(`request_id 를 #${a.request.id} 로 넣으세요`);
    expect(await refused(give("없는 문장입니다"))).toContain("대표 글에 없는 문장입니다");
    expect(await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "하기", request_id: b.request.id, items: [{ item: speed.id }] }))).toContain(`맡긴 항목: ${speed.id}`);
  }, SLOW);
});
