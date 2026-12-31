// 0.3.5 자동 검사의 장부(server/checks/book.ts): 항목 만들기·나누기, 맡은 이와 답 합치기(T6), 지킬 글, 검사 기록과 횟수, 스위치, 90일 정리.
// 끝의 T5 는 실제 흐름(요청·덧붙임·결재 답)에서 항목이 생기는 자리다(틀은 tests/checks-fixture.ts). 대표 글은 모두 지어낸 문장이다.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { attemptHash, checksBook, CHECK_TOOL_SHAPE, projectChecks, RETURNS_PER_RUN, SKIPPED_NAME, textHash, type CheckItem, type ItemAnswer } from "../server/checks/book.ts";
import { Bus } from "../server/bus.ts";
import { ensureChecksSchema, MIGRATIONS, openDb } from "../server/db.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { Store } from "../server/store.ts";
import type { CheckSettings, Settings, WsEvent } from "../shared/types.ts";
import { assigned, checksOn, MOVE, ok, ONE, requested, rest, SPEED, TWO, type Checks } from "./checks-fixture.ts";
import { httpApi, ownerSays, setup, until } from "./secretary-fixture.ts";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });

const BODY = "첫 화면 글자를 키워 줘. 그리고 아래 단추는 왼쪽으로 옮겨 줘";
const at = (minute: number) => new Date(Date.parse("2026-12-01T00:00:00.000Z") + minute * 60_000).toISOString();

function book(opts: { checks?: CheckSettings; path?: string } = {}) {
  const db = openDb(opts.path ?? ":memory:"); closers.push(() => db.close());
  const bus = new Bus(), store = new Store(db, bus), events: WsEvent[] = [];
  bus.subscribe(e => { events.push(e); });
  store.patchSettings({ checks: opts.checks ?? { items: "on", text: "on" } });
  const project = store.createProject({ name: "시범 웹", cwd: "/private/tmp/iamceo-checks-work" });
  const pm = store.createMember({ projectId: project.id, handle: "lead", name: "총괄", kind: "conductor" });
  store.createMember({ projectId: project.id, handle: "secretary", name: "비서", kind: "secretary" });
  store.setSecretaryMode(project.id, { enabled: true });
  const checks = checksBook(store);
  const says = (body: string) => store.createMessage({ projectId: project.id, mine: true, kind: "지시", body }).id;
  const ask = (...ids: string[]) => secretaryBook(store).insertRequest({ projectId: project.id, sourceMessageIds: ids, secretaryId: null, pmId: pm.id, summary: "화면 고치기", quote: "", note: null, recordMessageId: null, deliveryId: null, at: at(0) });
  const worker = (handle: string, name: string) => store.createMember({ projectId: project.id, handle, name, kind: "worker" });
  /** 대표 글 하나로 요청을 만들고 통째 항목까지. */
  const request = (body = BODY, attachments: { id: string; isImage?: boolean }[] = []) => {
    const message = says(body), id = ask(message);
    checks.addSource({ projectId: project.id, requestId: id, sourceKind: "message", sourceId: message, body, attachments, at: at(0) });
    return { id, message };
  };
  const split = (r: { id: string; message: string }, quote: string, text: string, body = BODY) => {
    const start = body.indexOf(quote);
    return checks.split({ projectId: project.id, requestId: r.id, sourceKind: "message", sourceId: r.message, range: { start, end: start + quote.length }, text, at: at(1) })!.item;
  };
  let seq = 0;
  /** 지시 하나로 맡기고 그 지시 id 를 돌려준다. */
  const give = (item: CheckItem, memberId: string, minute: number) => { const deliveryId = `del_${++seq}`; checks.assign([item.id], { deliveryId, memberId }, at(minute)); return deliveryId; };
  const answer = (item: CheckItem, memberId: string, deliveryId: string, state: ItemAnswer, minute: number, more: { note?: string; ref?: string } = {}) =>
    checks.recordAnswers({ memberId, deliveryIds: [deliveryId], reportMessageId: null, answers: [{ itemId: item.id, state, ...more }], at: at(minute) });
  return { db, store, events, project, pm, checks, says, ask, worker, request, split, give, answer };
}

describe("표와 스위치", () => {
  test("판 번호를 올리지 않고 표를 만든다. 표가 하나라도 없으면 서버는 뜨고 검사는 off 다", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-checks-"))); closers.push(() => rmSync(home, { recursive: true, force: true }));
    const t = book({ path: join(home, "a.db") });
    expect(t.db.query("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
    expect(ensureChecksSchema(t.db)).toEqual([]);
    expect(t.checks.available()).toBe(true);
    // 같은 이름의 보기(view)가 있어 표를 만들지 못한 DB. 여는 것도, 직원 닫기·정리·읽기도 그대로 된다.
    const path = join(home, "b.db");
    openDb(path).close();
    const raw = new Database(path);
    raw.exec("DROP TABLE check_runs"); raw.exec("CREATE VIEW check_runs AS SELECT 1 AS x"); raw.close();
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    const broken = book({ path });
    expect(warned.mock.calls.flat().join("\n")).toContain("자동 검사 표");
    warned.mockRestore();
    expect(broken.checks.available()).toBe(false);
    expect(broken.checks.modes()).toEqual({ items: "off", text: "off" });
    const gone = broken.worker("gone", "닫을 직원");
    broken.store.removeMember(gone.id);
    broken.checks.noteToolShape(gone.id, CHECK_TOOL_SHAPE);
    expect([broken.checks.items("rq_x"), broken.checks.openItems(broken.project.id), broken.checks.keeps(broken.project.id), broken.checks.runs(broken.project.id)]).toEqual([[], [], [], []]);
    expect(broken.store.pruneInternalRecords()).toMatchObject({ checkRuns: 0, complete: true });
  });

  test("기본은 watch, 일부만 고치기, items 가 off 면 text 도 off, 비서 모드가 꺼진 프로젝트는 off", () => {
    const db = openDb(":memory:"); closers.push(() => db.close());
    const store = new Store(db, new Bus()), checks = checksBook(store);
    const project = store.createProject({ name: "꺼진 프로젝트", cwd: "/private/tmp/iamceo-checks-off" });
    expect(store.getSettings().checks).toEqual({ items: "watch", text: "watch" });
    expect(checks.modes()).toEqual({ items: "watch", text: "watch" });
    expect(projectChecks(store, project.id)).toEqual({ items: "off", text: "off" });
    store.setSecretaryMode(project.id, { enabled: true });
    expect(projectChecks(store, project.id)).toEqual({ items: "watch", text: "watch" });
    expect(store.patchSettings({ checks: { items: "on" } }).checks).toEqual({ items: "on", text: "watch" });
    expect(store.patchSettings({ checks: { items: "off", text: "on" } }).checks).toEqual({ items: "off", text: "on" });
    expect(checks.modes()).toEqual({ items: "off", text: "off" });
    // 모르는 값은 기본으로 읽는다.
    db.query("UPDATE settings SET value = ? WHERE key = 'checks'").run(JSON.stringify({ items: "세게", text: "on" }));
    expect(store.getSettings().checks).toEqual({ items: "watch", text: "on" });
    expect(checks.modes()).toEqual({ items: "watch", text: "on" });
  });

  test("GET·PATCH /api/settings 로 읽고 고친다", async () => {
    const t = setup(), api = await httpApi(t);
    const json = async (response: Response, status = 200) => { expect(response.status).toBe(status); return await response.json() as Settings; };
    expect((await json(await api("GET", "/api/settings"))).checks).toEqual({ items: "watch", text: "watch" });
    expect((await json(await api("PATCH", "/api/settings", { checks: { items: "on" } }))).checks).toEqual({ items: "on", text: "watch" });
    expect((await json(await api("GET", "/api/settings"))).checks).toEqual({ items: "on", text: "watch" });
    await json(await api("PATCH", "/api/settings", { checks: { items: "maybe" } }), 400);
    await json(await api("PATCH", "/api/settings", { checks: { other: "on" } }), 400);
    // 받은 설정을 통째로 돌려보내는 화면.
    expect((await json(await api("PUT", "/api/settings", await json(await api("GET", "/api/settings"))))).checks).toEqual({ items: "on", text: "watch" });
  });
});

describe("항목 만들기와 나누기", () => {
  test("글 하나에 통째 항목 하나, 첨부마다 하나. 같은 글을 두 번 넣어도 하나, 빈 글은 만들지 않는다", () => {
    const t = book(), r = t.request(`  ${BODY}\n`, [{ id: "att_1" }, { id: "att_2", isImage: false }]);
    const items = t.checks.items(r.id);
    expect(items.map(i => [i.n, i.whole, i.text, i.attachmentId, i.state])).toEqual([[1, true, null, null, "open"], [2, false, "첨부한 그림 1", "att_1", "open"], [3, false, "첨부한 파일 1", "att_2", "open"]]);
    expect(t.checks.quoteOf(items[0]!)).toBe(BODY);
    expect(t.checks.addSource({ projectId: t.project.id, requestId: r.id, sourceKind: "message", sourceId: r.message, body: `  ${BODY}\n`, attachments: [{ id: "att_1" }] })).toEqual({ created: [], replaced: [] });
    // 뒤에 덧붙인 글의 그림은 이름 번호가 이어진다. 글 없이 그림만 온 글도 항목이 된다.
    const more = t.says("");
    t.checks.addSource({ projectId: t.project.id, requestId: r.id, sourceKind: "message", sourceId: more, body: "", attachments: [{ id: "att_3" }] });
    expect(t.checks.items(r.id).at(-1)).toMatchObject({ n: 4, text: "첨부한 그림 2", range: null });
    const blank = t.says(" ");
    expect(t.checks.addSource({ projectId: t.project.id, requestId: r.id, sourceKind: "message", sourceId: blank, body: " " }).created).toEqual([]);
    // 이미 다른 요청의 항목인 글은 그 요청에 남는다.
    const other = t.ask(t.says("다른 일"));
    expect(t.checks.addSource({ projectId: t.project.id, requestId: other, sourceKind: "message", sourceId: r.message, body: `  ${BODY}\n` }).created).toEqual([]);
    expect(t.checks.items(other)).toEqual([]);
  });

  test("요청에 못 이은 결재 메모는 요청 없이 남고, 다시 답해 메모가 바뀌면 앞 항목을 내리고 새로 만든다", () => {
    const t = book(), d = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "총괄", title: "고를 것", options: [{ k: "a", label: "가" }] });
    const note = (text: string) => { t.db.query("UPDATE decisions SET note = ? WHERE id = ?").run(text, d.id); return t.checks.addSource({ projectId: t.project.id, requestId: null, sourceKind: "decision_note", sourceId: d.id, body: text }); };
    const first = note("이왕이면 글자도 키워 줘");
    expect(t.checks.item(first.created[0]!)).toMatchObject({ requestId: null, n: 1, whole: true, sourceKind: "decision_note" });
    expect(t.checks.openItems(t.project.id).map(o => o.item.id)).toEqual(first.created);
    const keep = t.checks.addKeep({ projectId: t.project.id, sourceKind: "decision_note", sourceId: d.id, body: "이왕이면 글자도 키워 줘", kind: "full", range: { start: 0, end: 13 }, addedBy: t.pm.id }).keep;
    const second = note("글자는 그대로 두고 색만 바꿔 줘");
    expect(second.replaced).toEqual(first.created);
    expect(t.checks.item(first.created[0]!)!.state).toBe("replaced");
    // 바뀐 원문의 자리는 자르지 않는다(엉뚱한 말이 나오지 않게).
    expect(t.checks.quoteOf(t.checks.item(first.created[0]!)!)).toBeNull();
    expect(t.checks.quoteOf(t.checks.item(second.created[0]!)!)).toBe("글자는 그대로 두고 색만 바꿔 줘");
    expect(t.checks.keep(keep.id)).toMatchObject({ on: false, offReason: "원문이 바뀜" });
    // 나중에 요청이 생기면 그 요청에 잇는다.
    const r = t.request();
    expect(t.checks.addSource({ projectId: t.project.id, requestId: r.id, sourceKind: "decision_note", sourceId: d.id, body: "글자는 그대로 두고 색만 바꿔 줘" }).created).toEqual([]);
    expect(t.checks.item(second.created[0]!)).toMatchObject({ requestId: r.id, n: 2 });
  });

  test("나누면 통째 항목이 내려가고 덮인 자리가 남는다. 같은 자리는 하나, 통째와 같은 자리면 이름만 붙는다", () => {
    const t = book(), r = t.request(), whole = t.checks.items(r.id)[0]!;
    const big = t.split(r, "첫 화면 글자를 키워 줘.", "글자 키우기");
    expect(t.checks.item(whole.id)!.state).toBe("replaced");
    expect(big).toMatchObject({ n: 2, text: "글자 키우기", state: "open", whole: false });
    expect(t.checks.sources(r.id)).toMatchObject([{ whole: null, body: BODY, covered: [{ start: 0, end: 14 }] }]);
    expect(t.split(r, "첫 화면 글자를 키워 줘.", "첫 화면 글자").id).toBe(big.id);
    expect(t.checks.item(big.id)!.text).toBe("첫 화면 글자");
    // 시킨 말이 아니라고 적은 자리도 덮인 것으로 친다. 다시 나누면 열린다.
    const from = BODY.indexOf("그리고"), range = { start: from, end: BODY.length };
    const skipped = t.checks.skip({ projectId: t.project.id, requestId: r.id, sourceKind: "message", sourceId: r.message, range, note: "곁말", by: t.pm.id });
    if (!skipped.ok) throw new Error(skipped.code);
    expect(skipped.item).toMatchObject({ state: "not_ask", via: "pm", text: SKIPPED_NAME, note: "곁말" });
    expect(t.checks.sources(r.id)[0]!.covered).toHaveLength(2);
    expect(t.checks.listing(r.id).skipped).toEqual([{ quote: BODY.slice(from), note: "곁말" }]);
    expect(t.split(r, BODY.slice(from), "단추 옮기기")).toMatchObject({ id: skipped.item.id, state: "open", via: null, note: null });
    const one = t.request("색을 파랗게 바꿔 줘"), only = t.checks.items(one.id)[0]!;
    expect(t.split(one, "색을 파랗게 바꿔 줘", "색 바꾸기", "색을 파랗게 바꿔 줘")).toMatchObject({ id: only.id, text: "색 바꾸기" });
    // 원문 밖의 자리·빈칸뿐인 자리·없는 글.
    const bad = (range: { start: number; end: number }, sourceId = r.message) => t.checks.split({ projectId: t.project.id, requestId: r.id, sourceKind: "message", sourceId, range, text: "이름" });
    expect([bad({ start: 0, end: 999 }), bad({ start: 3, end: 3 }), bad({ start: 0, end: 3 }, "msg_none")]).toEqual([null, null, null]);
  });

  test("통째 항목의 '못 함'과 돌려보낸 횟수는 나눠도 이어진다", () => {
    const t = book(), r = t.request(), whole = t.checks.items(r.id)[0]!, a = t.worker("pay", "결제 연동");
    t.answer(whole, a.id, t.give(whole, a.id, 1), "not_done", 2, { note: "자료가 아직 없습니다" });
    t.checks.noteReturned({ projectId: t.project.id, mode: "on", place: "post", runId: "run_1" }, { itemIds: [whole.id] });
    const first = t.split(r, "첫 화면 글자를 키워 줘.", "글자"), second = t.split(r, "아래 단추는 왼쪽으로 옮겨 줘", "단추");
    for (const item of [first, second]) {
      expect(item).toMatchObject({ state: "not_done", note: "자료가 아직 없습니다", returns: 1 });
      expect(t.checks.settleByPm(t.pm.id, { itemId: item.id, state: "done", ref: "첫 화면" })).toEqual({ ok: false, code: "item_worker_said_no" });
    }
  });
});

describe("T6 여러 직원의 답 합치기", () => {
  test("한 명이라도 아직이면 열려 있고, 한 명이라도 못 했으면 못 함(이름과 까닭), 모두 답하고 했음이 있으면 했음", () => {
    const t = book(), r = t.request("지금 다 공개해 줘"), item = t.checks.items(r.id)[0]!;
    const five = ["a", "b", "c", "d", "e"].map((h, i) => t.worker(h, `직원 ${i + 1}`));
    const given = five.map(w => t.give(item, w.id, 1));
    five.slice(0, 4).forEach((w, i) => t.answer(item, w.id, given[i]!, i === 0 ? "answered" : "done", 2 + i, { ref: `화면 ${i}` }));
    expect(t.checks.item(item.id)!.state).toBe("open");
    t.answer(item, five[4]!.id, given[4]!, "not_done", 9, { note: "심사 자료가 없습니다" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "not_done", note: "직원 5: 심사 자료가 없습니다", by: five[4]!.id, via: "worker" });
    // 이름 없는 통째 항목도 못 했으면 보인다.
    expect(t.checks.overview(r.id)).toEqual({ counts: { total: 1, done: 0, notDone: 1, open: 0 }, openNames: [], notDone: [{ text: "지금 다 공개해 줘", note: "직원 5: 심사 자료가 없습니다" }], shown: true });
    // 다시 맡긴 직원이 했다고 하면 바뀐다. 그 사이에는 열려 있고, PM 은 여전히 덮지 못한다.
    const again = t.give(item, five[4]!.id, 10);
    expect(t.checks.item(item.id)!.state).toBe("open");
    expect(t.checks.settleByPm(t.pm.id, { itemId: item.id, state: "done", ref: "화면" })).toEqual({ ok: false, code: "item_worker_said_no" });
    t.answer(item, five[4]!.id, again, "done", 11, { ref: "심사 화면" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "done", ref: "심사 화면" });
  });

  test("다른 직원에게 다시 맡겨 했음이면 앞 못 함은 세지 않는다. 처음부터 나눠 맡은 못 함은 남는다", () => {
    const t = book(), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가"), b = t.worker("b", "나"), c = t.worker("c", "다");
    const da = t.give(item, a.id, 1), db = t.give(item, b.id, 1);
    t.answer(item, a.id, da, "not_done", 2, { note: "권한이 없습니다" });
    t.answer(item, b.id, db, "done", 3, { ref: "첫 화면" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "not_done", note: "가: 권한이 없습니다" });
    t.answer(item, c.id, t.give(item, c.id, 4), "done", 5, { ref: "둘째 화면" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "done", ref: "둘째 화면" });
  });

  test("다시 맡긴 직원이 답 없이 닫히면 앞 답으로 끝난 것이 되지 않는다. 함께 맡은 직원의 답은 그대로 센다", () => {
    const t = book(), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가"), b = t.worker("b", "나"), c = t.worker("c", "다");
    t.answer(item, a.id, t.give(item, a.id, 1), "done", 2, { ref: "첫 화면" });
    t.give(item, b.id, 3);
    t.store.removeMember(b.id);
    expect(t.checks.item(item.id)!.state).toBe("open");
    // 같은 직원에게 다시 맡긴 채 닫혀도 같다.
    t.answer(item, c.id, t.give(item, c.id, 4), "done", 5, { ref: "둘째 화면" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "done", ref: "둘째 화면" });
    t.give(item, c.id, 6);
    t.store.removeMember(c.id);
    expect(t.checks.item(item.id)!.state).toBe("open");
    const other = t.checks.items(t.request().id)[0]!, d = t.worker("d", "라"), e = t.worker("e", "마"), dd = t.give(other, d.id, 1);
    t.give(other, e.id, 1);
    t.answer(other, d.id, dd, "done", 2, { ref: "첫 화면" });
    t.store.removeMember(e.id);
    expect(t.checks.item(other.id)!.state).toBe("done");
  });

  test("직원의 '못 함'은 '시킨 말이 아님'으로도 지우지 못한다. 까닭을 지닌 항목이 남아 있으면 곁말은 덜어 낼 수 있다", () => {
    const t = book(), r = t.request(), whole = t.checks.items(r.id)[0]!, a = t.worker("a", "가");
    t.answer(whole, a.id, t.give(whole, a.id, 1), "not_done", 2, { note: "자료가 아직 없습니다" });
    const skip = (quote: string) => { const start = BODY.indexOf(quote); return t.checks.skip({ projectId: t.project.id, requestId: r.id, sourceKind: "message", sourceId: r.message, range: { start, end: start + quote.length }, note: "곁말", by: t.pm.id }); };
    const refused = { ok: false, code: "item_worker_said_no" } as const;
    expect(t.checks.settleByPm(t.pm.id, { itemId: whole.id, state: "not_ask", note: "곁말" })).toEqual(refused);
    expect(skip(BODY)).toEqual(refused);
    // 거절하면 나눈 것도 남지 않는다.
    expect(skip("첫 화면 글자를 키워 줘.")).toEqual(refused);
    expect(t.checks.items(r.id)).toMatchObject([{ id: whole.id, state: "not_done" }]);
    const big = t.split(r, "첫 화면 글자를 키워 줘.", "글자 키우기");
    expect(skip("아래 단추는 왼쪽으로 옮겨 줘")).toMatchObject({ ok: true, item: { state: "not_ask" } });
    expect(skip("첫 화면 글자를 키워 줘.")).toEqual(refused);
    expect(t.checks.item(big.id)).toMatchObject({ state: "not_done", note: "자료가 아직 없습니다" });
  });

  test("했음이 없으면 답함, 그것도 없으면 시킨 말이 아님. 시키는 말투가 있으면 열어 둔다", () => {
    const t = book(), a = t.worker("a", "가"), b = t.worker("b", "나");
    const both = (body: string, one: ItemAnswer, two: ItemAnswer) => {
      const item = t.checks.items(t.request(body).id)[0]!, da = t.give(item, a.id, 1), db = t.give(item, b.id, 1);
      t.answer(item, a.id, da, one, 2, { note: "가의 답입니다" }); t.answer(item, b.id, db, two, 3, { note: "나의 답입니다" });
      return t.checks.item(item.id)!;
    };
    expect(both("이 표는 언제 것이야?", "answered", "not_ask")).toMatchObject({ state: "answered", note: "가의 답입니다" });
    expect(both("오늘 날씨가 참 좋네", "not_ask", "not_ask")).toMatchObject({ state: "not_ask", note: "나의 답입니다" });
    const asked = both("아래 단추는 파란색으로 바꿔 줘", "not_ask", "not_ask");
    expect(asked).toMatchObject({ state: "open", note: "나의 답입니다", via: "worker" });
    // 직원은 이미 답했으므로 다시 묻지 않고 PM 에게 보인다. 앱 목록에는 까닭을 싣지 않는다.
    expect(t.checks.openItems(t.project.id).find(o => o.item.id === asked.id)!.waiting).toEqual([]);
    expect(t.checks.settleByPm(t.pm.id, { itemId: asked.id, state: "not_ask", note: "앞 글의 되풀이" })).toMatchObject({ ok: true, item: { state: "not_ask", via: "pm" } });
  });

  test("닫힌 직원의 빈 답은 세지 않되, 답한 사람이 없으면 열려 있다", () => {
    const t = book(), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가"), b = t.worker("b", "나"), c = t.worker("c", "다");
    const da = t.give(item, a.id, 1); t.give(item, b.id, 1);
    t.answer(item, a.id, da, "done", 2, { ref: "첫 화면" });
    expect(t.checks.item(item.id)!.state).toBe("open");
    t.store.removeMember(b.id);
    expect(t.checks.item(item.id)).toMatchObject({ state: "done", ref: "첫 화면" });
    const alone = t.split(t.request("표를 지워 줘"), "표를 지워 줘", "표", "표를 지워 줘");
    t.give(alone, c.id, 3); t.store.removeMember(c.id);
    expect(t.checks.item(alone.id)!.state).toBe("open");
    expect(t.checks.openItems(t.project.id).find(o => o.item.id === alone.id)!.waiting).toEqual([]);
  });

  test("맡지 않은 항목의 답은 적지 않는다. 한 턴의 두 지시에 같은 항목이면 둘 다 적힌다", () => {
    const t = book(), r = t.request(), one = t.split(r, "첫 화면 글자를 키워 줘.", "글자"), two = t.split(r, "아래 단추는 왼쪽으로 옮겨 줘", "단추"), a = t.worker("a", "가"), b = t.worker("b", "나");
    const d1 = t.give(one, a.id, 1), d2 = t.give(one, a.id, 2), d3 = t.give(two, b.id, 2);
    expect(t.checks.unanswered([d1, d2, d3], a.id).map(i => i.id)).toEqual([one.id]);
    const result = t.checks.recordAnswers({ memberId: a.id, deliveryIds: [d1, d2, d3], reportMessageId: "msg_r", answers: [{ itemId: one.id, state: "done", ref: "첫 화면" }, { itemId: two.id, state: "done", ref: "x" }, { itemId: "ri_none", state: "done" }] });
    expect([result.items.map(i => i.id), result.unknown]).toEqual([[one.id], [two.id, "ri_none"]]);
    expect(t.checks.links(one.id).map(l => [l.deliveryId, l.state, l.reportMessageId])).toEqual([[d1, "done", "msg_r"], [d2, "done", "msg_r"]]);
    expect(t.checks.unanswered([d1, d2], a.id)).toEqual([]);
    expect(t.checks.assigned([d1, d2], a.id).map(x => x.answer)).toEqual(["done"]);
    expect(t.checks.item(two.id)!.state).toBe("open");
  });

  test("PM 이 채운 답은 남은 직원이 답할 때까지 지키고, 늦은 못 함은 이긴다. 다시 맡기면 열린다", () => {
    const t = book(), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가"), b = t.worker("b", "나"), c = t.worker("c", "다");
    const da = t.give(item, a.id, 1), db = t.give(item, b.id, 1); t.give(item, c.id, 1);
    expect(t.checks.settleByPm(t.pm.id, { itemId: `#${item.id}`, state: "done", ref: "첫 화면" })).toMatchObject({ ok: true, item: { state: "done", via: "pm", by: t.pm.id } });
    expect(t.checks.unanswered([da], a.id)).toEqual([]);
    t.answer(item, a.id, da, "done", 2, { ref: "다른 화면" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "done", via: "pm", ref: "첫 화면" });
    t.answer(item, b.id, db, "not_done", 3, { note: "아직 못 했습니다" });
    expect(t.checks.item(item.id)).toMatchObject({ state: "not_done", via: "worker", note: "나: 아직 못 했습니다" });
    t.give(item, b.id, 4);
    expect(t.checks.item(item.id)).toMatchObject({ state: "open", via: null, note: null });
    expect(t.checks.settleByPm(t.pm.id, { itemId: "ri_none", state: "done" })).toEqual({ ok: false, code: "item_not_found" });
  });
});

describe("직원에게 준 이름", () => {
  test("지시마다 적어 두고 그 직원의 가장 나중 이름을 준다. 장부의 이름과 다른 직원의 이름은 그대로다", () => {
    const t = book(), r = t.request(), item = t.split(r, "첫 화면 글자를 키워 줘", "웹 글자"), [a, b] = [t.worker("web", "웹 담당"), t.worker("app", "앱 담당")];
    const give = (id: string, memberId: string, minute: number, name?: string) => { t.checks.assign([item.id], { deliveryId: id, memberId }, at(minute), name ? new Map([[item.id, name]]) : undefined); return id; };
    give("del_a", a.id, 2, "웹 글자"); give("del_b", b.id, 3, "앱 글자"); give("del_c", b.id, 4, "앱 글자 다시"); give("del_d", b.id, 5);
    const names = (ids: string[], id: string) => t.checks.assigned(ids, id).map(x => [x.item.text, x.name]);
    expect(names(["del_a"], a.id)).toEqual([["웹 글자", "웹 글자"]]);
    expect(names(["del_b"], b.id)).toEqual([["웹 글자", "앱 글자"]]);
    expect(names(["del_b", "del_c", "del_d"], b.id)).toEqual([["웹 글자", "앱 글자 다시"]]);
    expect(names(["del_d"], b.id)).toEqual([["웹 글자", null]]);
  });

  test("이름 칸이 없는 DB 에서도 맡기고 답한다", () => {
    const t = book();
    t.db.exec("ALTER TABLE request_item_links DROP COLUMN text");
    const r = t.request(), item = t.split(r, "첫 화면 글자를 키워 줘", "글자"), a = t.worker("web", "웹 담당");
    t.checks.assign([item.id], { deliveryId: "del_a", memberId: a.id }, at(2), new Map([[item.id, "웹 글자"]]));
    expect(t.checks.assigned(["del_a"], a.id).map(x => [x.item.text, x.name])).toEqual([["글자", null]]);
    t.answer(item, a.id, "del_a", "done", 3, { ref: "첫 화면" });
    expect(t.checks.item(item.id)!.state).toBe("done");
  });
});

describe("요청에서 보는 수", () => {
  test("이름 붙인 항목만 세고 시킨 말이 아닌 것과 글에 딸린 첨부는 뺀다. 목록은 대표 말과 결과를 싣는다", () => {
    const t = book(), r = t.request(BODY, [{ id: "att_1" }]), a = t.worker("a", "가");
    expect(t.checks.overview(r.id)).toEqual({ counts: { total: 0, done: 0, notDone: 0, open: 0 }, openNames: [], notDone: [], shown: false });
    const one = t.split(r, "첫 화면 글자를 키워 줘.", "글자 키우기"), two = t.split(r, "아래 단추는 왼쪽으로 옮겨 줘", "단추 옮기기");
    const file = t.store.createFile({ projectId: t.project.id, title: "화면", body: "내용" });
    const da = t.give(one, a.id, 1);
    t.answer(one, a.id, da, "done", 2, { ref: `자료 #${file.id}` });
    t.checks.settleByPm(t.pm.id, { itemId: two.id, state: "not_done", note: "자리가 없습니다" });
    expect(t.checks.overview(r.id)).toEqual({ counts: { total: 2, done: 1, notDone: 1, open: 0 }, openNames: [], notDone: [{ text: "단추 옮기기", note: "자리가 없습니다" }], shown: true });
    expect(t.checks.listing(r.id).items).toEqual([
      { id: one.id, n: 3, text: "글자 키우기", quote: "첫 화면 글자를 키워 줘.", sourceKind: "message", sourceId: r.message, state: "done", ref: `자료 #${file.id}`, refFileId: file.id, via: "worker", members: ["가"] },
      { id: two.id, n: 4, text: "단추 옮기기", quote: "아래 단추는 왼쪽으로 옮겨 줘", sourceKind: "message", sourceId: r.message, state: "not_done", note: "자리가 없습니다", via: "pm", members: [] }]);
    // 다른 프로젝트의 자료는 잇지 않는다.
    const other = t.store.createProject({ name: "다른 곳", cwd: "/private/tmp/iamceo-checks-other" }), far = t.store.createFile({ projectId: other.id, title: "남의 것", body: "내용" });
    t.answer(one, a.id, da, "done", 3, { ref: far.id });
    expect(t.checks.listing(r.id).items[0]).not.toHaveProperty("refFileId");
    // PM 이 그림을 따로 맡기면 센다.
    t.give(t.checks.items(r.id).find(i => i.attachmentId)!, a.id, 4);
    expect(t.checks.listing(r.id).items[0]).toMatchObject({ text: "첨부한 그림 1", attachmentId: "att_1", state: "open", members: ["가"] });
  });

  test("기다리는 날까지 빈 항목 줄에서 빠지고, 끝난 요청의 것도 뺀다. 취소하면 열린 항목이 닫힌다", () => {
    const t = book(), r = t.request(), one = t.split(r, "첫 화면 글자를 키워 줘.", "글자"), a = t.worker("a", "가");
    const open = (today: string) => t.checks.openItems(t.project.id, today).map(o => [o.item.id, o.waiting.map(l => l.memberName)]);
    const d = t.give(one, a.id, 1);
    expect(open("2026-12-01")).toEqual([[one.id, ["가"]]]);
    expect(t.checks.wait(one.id, "심사 결과", "2026-12-05")).toBe(true);
    expect([open("2026-12-05"), open("2026-12-06")]).toEqual([[], [[one.id, ["가"]]]]);
    t.checks.wait(one.id, "심사 결과");
    expect(open("2026-12-01")).toHaveLength(1);
    // 모드를 끈 동안 온 보고는 '했음'이 아니라 까닭만 남는다.
    expect(t.checks.noteOffReport([d], a.id, "msg_off")).toBe(1);
    expect(t.checks.item(one.id)).toMatchObject({ state: "open", note: "모드를 끈 동안 온 보고 #msg_off" });
    t.checks.cancelRequest(r.id);
    expect(t.checks.item(one.id)).toMatchObject({ state: "not_ask", via: "server", note: "요청을 취소함" });
    t.answer(one, a.id, d, "done", 5, { ref: "늦은 답" });
    expect(t.checks.item(one.id)!.state).toBe("not_ask");
    const done = t.request("색을 바꿔 줘"), item = t.checks.items(done.id)[0]!;
    t.checks.settleByServer([item.id, one.id], "#msg_done");
    expect([t.checks.item(item.id)!, t.checks.item(one.id)!].map(i => [i.state, i.via, i.ref])).toEqual([["done", "server", "#msg_done"], ["not_ask", "server", null]]);
    const left = t.request("줄을 맞춰 줘");
    expect(open("2026-12-01")).toHaveLength(1);
    secretaryBook(t.store).setStage(left.id, "done");
    expect(open("2026-12-01")).toEqual([]);
  });

  test("항목이 바뀌면 요청판을 갱신한다. 0.5.1: 앱이 watch 에서도 일마다의 상태를 보이므로 watch 도 같다", () => {
    for (const mode of ["on", "watch"] as const) {
      const t = book({ checks: { items: mode, text: mode } }), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가"), d = t.give(item, a.id, 1);
      const before = secretaryBook(t.store).request(r.id)!.updatedAt;
      t.events.length = 0;
      t.answer(item, a.id, d, "done", 60, { ref: "첫 화면" });
      expect([mode, t.events.filter(e => e.type === "project").length, secretaryBook(t.store).request(r.id)!.updatedAt > before]).toEqual([mode, 1, true]);
      expect(t.checks.item(item.id)!.state).toBe("done");
    }
  });
});

describe("지킬 글", () => {
  test("같은 자리는 하나. 서버는 뺀 글을 다시 켜지 않고, PM 이 더하면 켜진다. 항목과 겹치는 것을 찾는다", () => {
    const t = book(), body = "3쪽: 손님을 -> 단골 손님을\n아래 단추는 왼쪽으로 옮겨 줘", r = t.request(body);
    const add = (kind: "full" | "swap", end: number, addedBy = "server") => t.checks.addKeep({ projectId: t.project.id, sourceKind: "message", sourceId: r.message, body, kind, range: { start: 0, end }, addedBy });
    const full = add("full", body.length), swap = add("swap", body.indexOf("\n"));
    expect([full.created, add("full", body.length)]).toEqual([true, { keep: full.keep, created: false }]);
    const line = t.split(r, "아래 단추는 왼쪽으로 옮겨 줘", "단추", body);
    expect(t.checks.keepsOf(line).map(k => k.id)).toEqual([full.keep.id]);
    expect(t.checks.keepsOf(t.split(r, "손님을 -> 단골 손님을", "말 바꾸기", body)).map(k => k.id)).toEqual([full.keep.id, swap.keep.id]);
    expect(t.checks.dropKeep(`#${full.keep.id}`, { reason: "새 전문" })).toBe(true);
    expect([t.checks.dropKeep(full.keep.id, { reason: "또" }), add("full", body.length).keep.on, t.checks.keeps(t.project.id).map(k => k.id)]).toEqual([false, false, [swap.keep.id]]);
    expect(add("full", body.length, t.pm.id).keep).toMatchObject({ id: full.keep.id, on: true, addedBy: t.pm.id, offReason: null });
  });

  test("처음 통과한 때, 낀 문장을 되물은 지시, 풀린 곳을 기억한다", () => {
    const t = book(), r = t.request(), { keep } = t.checks.addKeep({ projectId: t.project.id, sourceKind: "message", sourceId: r.message, body: BODY, kind: "full", range: { start: 0, end: BODY.length }, addedBy: "server" });
    t.checks.keepPassed(keep.id, at(1)); t.checks.keepPassed(keep.id, at(2));
    expect(t.checks.keep(keep.id)!.passedAt).toBe(at(1));
    expect(t.checks.extraAsked(keep.id, ["del_1"])).toBe(false);
    t.checks.noteExtraAsked(keep.id, ["del_1", "del_2"]); t.checks.noteExtraAsked(keep.id, ["del_2", "del_3"]);
    expect([t.checks.extraAsked(keep.id, ["del_9", "del_3"]), t.checks.extraAsked(keep.id, ["del_9"])]).toEqual([true, false]);
    const waiver = { keepId: keep.id, piece: { start: 0, end: 14 }, nowHash: textHash("바뀐 글"), sourceKind: "message" as const, sourceId: r.message, quote: { start: 0, end: 14 }, memberId: t.pm.id };
    t.checks.addWaiver(waiver, at(3)); t.checks.addWaiver(waiver, at(4));
    expect(t.checks.waivers(keep.id)).toEqual([{ ...waiver, createdAt: at(3) }]);
  });
});

describe("검사 기록과 횟수", () => {
  test("돌려보냄은 on 일 때만 횟수를 올리고, 거래 안에서는 적지 못한다", () => {
    const t = book(), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가");
    const hash = attemptHash({ body: "끝냈습니다", results: [{ item: item.id, state: "done" }] });
    expect(attemptHash({ results: [{ state: "done", item: item.id }], body: "끝냈습니다", fileIds: undefined })).toBe(hash);
    const back = (mode: "on" | "watch", runId: string) => t.checks.noteReturned({ projectId: t.project.id, mode, place: "post", memberId: a.id, runId, code: "items_unanswered", attemptHash: hash }, { itemIds: [item.id, item.id] });
    back("watch", "run_1");
    expect([t.checks.returnedCount({ place: "post", runId: "run_1" }), t.checks.item(item.id)!.returns, t.checks.returnedBefore(t.project.id, a.id, hash)]).toEqual([0, 0, false]);
    back("on", "run_1"); back("on", "run_1"); back("on", "run_2");
    expect([t.checks.returnedCount({ place: "post", runId: "run_1" }), t.checks.item(item.id)!.returns, t.checks.returnedBefore(t.project.id, a.id, hash)]).toEqual([RETURNS_PER_RUN, 3, true]);
    expect([t.checks.returnedCount({ place: "owner_notify", runId: "run_1" }), t.checks.returnedCount({ place: "post" }), t.checks.returnedBefore(t.project.id, a.id, "다른 지문")]).toEqual([0, 0, false]);
    expect(() => t.store.transaction(() => back("on", "run_3"))).toThrow("거래 밖");
    expect(t.checks.runs(t.project.id)).toHaveLength(4);
    expect(t.checks.runs(t.project.id)[0]).toMatchObject({ mode: "on", place: "post", runId: "run_2", result: "returned", code: "items_unanswered", detail: { itemIds: [item.id] } });
  });

  test("서버를 다시 켜도 횟수와 답이 이어진다", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-checks-"))); closers.push(() => rmSync(home, { recursive: true, force: true }));
    const path = join(home, "a.db"), t = book({ path }), r = t.request(), item = t.checks.items(r.id)[0]!, a = t.worker("a", "가");
    t.checks.noteReturned({ projectId: t.project.id, mode: "on", place: "post", runId: "run_1" }, { itemIds: [item.id] });
    t.answer(item, a.id, t.give(item, a.id, 1), "done", 2, { ref: "첫 화면" });
    const db = openDb(path); closers.push(() => db.close());
    const again = checksBook(new Store(db, new Bus()));
    expect(again.returnedCount({ place: "post", runId: "run_1" })).toBe(1);
    expect(again.item(item.id)).toMatchObject({ returns: 1, state: "done", ref: "첫 화면" });
  });

  test("기록은 90일 뒤 지우고 항목은 남긴다. 프로젝트를 지우면 모두 지워진다", () => {
    const t = book(), r = t.request(), a = t.worker("a", "가"), item = t.checks.items(r.id)[0]!;
    t.give(item, a.id, 1);
    const run = (when: string) => t.checks.record({ projectId: t.project.id, mode: "watch", place: "file", result: "pass" }, when);
    run(at(0)); run(at(1)); const kept = run(at(60 * 24 * 10));
    const now = Date.parse(at(60 * 24 * 95));
    expect(t.store.pruneInternalRecords({ now })).toMatchObject({ checkRuns: 2, complete: true });
    expect(t.checks.runs(t.project.id).map(x => x.id)).toEqual([kept]);
    expect(t.checks.items(r.id)).toHaveLength(1);
    t.checks.addKeep({ projectId: t.project.id, sourceKind: "message", sourceId: r.message, body: BODY, kind: "full", range: { start: 0, end: BODY.length }, addedBy: "server" });
    t.db.query("DELETE FROM projects WHERE id = ?").run(t.project.id);
    for (const table of ["request_items", "request_item_links", "keep_texts", "check_runs"]) expect([table, t.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()]).toEqual([table, { n: 0 }]);
  });

  test("새 도구 모양을 받아 간 세션만 안다. 다시 받아 가면 바뀌고, 직원을 닫으면 지워진다", () => {
    const t = book(), a = t.worker("a", "가");
    expect(t.checks.hasCheckTools(a.id)).toBe(false);
    t.checks.noteToolShape(a.id, CHECK_TOOL_SHAPE);
    expect(t.checks.hasCheckTools(a.id)).toBe(true);
    t.checks.noteToolShape(a.id, "plain");
    expect(t.checks.hasCheckTools(a.id)).toBe(false);
    t.checks.noteToolShape(a.id, CHECK_TOOL_SHAPE);
    t.store.removeMember(a.id);
    expect(t.db.query("SELECT COUNT(*) AS n FROM agent_tool_shapes").get()).toEqual({ n: 0 });
  });
});

describe("T5 말이 들어오는 자리(실제 흐름)", () => {
  const SLOW = 30_000;
  const OPTIONS = [{ k: "a", label: "파랑으로 해 주세요" }, { k: "b", label: "초록으로 해 주세요" }];
  const card = (t: Checks, title = "색 고르기") => t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title, options: OPTIONS, rec: "a" });
  const memos = (t: Checks, id: string) => t.book.itemsOfSource("decision_note", id);
  /** 팀장이 요청의 지시를 받아 일하는 중. 여기서 연 결재는 그 요청의 것이다. */
  const busy = async () => {
    const t = await checksOn();
    const { request, said } = await requested(t, TWO);
    await assigned(t, { text: "첫 화면 고치기", items: [SPEED, MOVE] });
    return { ...t, request, said };
  };
  const answerOf = (t: Checks, id: string) => t.store.listDeliveriesByRef("decision", id, t.project.id).filter(d => d.kind === "answer").at(-1)!;

  test("요청의 근거 글마다 하나, 첨부마다 하나. 같은 글로 다시 넘겨도 그대로다. 덧붙이면 새 글만 더한다", async () => {
    const t = await checksOn();
    const path = join(t.work, "시안.png");
    writeFileSync(path, "png");
    t.store.createAttachment({ id: "a_shot", name: "시안.png", mime: "image/png", size: 3, path });
    await rest(t, t.secretary);
    const said = await t.orch.sendUserMessage(t.project.id, { text: ONE, attachmentIds: ["a_shot"] });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(ONE)), "비서가 받음");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const items = t.book.items(request.id);
    expect(items.map(i => [i.whole, i.attachmentId ?? null])).toEqual([[true, null], [false, "a_shot"]]);
    await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    expect(t.book.items(request.id).map(i => i.id)).toEqual(items.map(i => i.id));
    const more = await ownerSays(t, "영수증 단추도 넣어 주세요");
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [said.id, more.id] });
    expect(t.book.items(request.id).map(i => i.sourceId)).toEqual([said.id, said.id, more.id]);
  }, SLOW);

  test("대표가 결재에 쓴 메모는 그 요청의 항목이 되고, 답 글에 [맡은 항목] 으로 붙어 물은 팀장에게 이어진다", async () => {
    const t = await busy(), decision = card(t);
    t.orch.answerDecision(decision.id, { choice: "a", note: "제목 글자도 함께 키워 줘" });
    const [item] = memos(t, decision.id);
    expect(item).toMatchObject({ requestId: t.request.id, whole: true, state: "open" });
    expect(answerOf(t, decision.id).text).toEndWith(`[맡은 항목] 완료 보고 때 post 의 results 에 하나씩 답한다. 막힘이면 blocked_items 에 막힌 항목 번호를 적는다.\n- ${item!.id} 통째 — 대표 말: "제목 글자도 함께 키워 줘"`);
    expect(t.book.links(item!.id)).toMatchObject([{ memberId: t.worker.id, deliveryId: answerOf(t, decision.id).id }]);
  }, SLOW);

  test("고른 답·단추 글과 같은 메모·글자 둘이 안 되는 메모는 항목이 아니다", async () => {
    const t = await busy();
    for (const [i, answer] of [{ choice: "a" }, { choice: "a", note: "파랑으로  해 주세요" }, { choice: "a", note: "ㅇ!" }].entries()) {
      const decision = card(t, `색 고르기 ${i}`);
      t.orch.answerDecision(decision.id, answer);
      expect(memos(t, decision.id)).toEqual([]);
      expect(answerOf(t, decision.id).text).not.toContain("맡은 항목");
    }
  }, SLOW);

  test("요청을 모르는 결재의 메모는 요청 없이 남아 PM 에게 보이고, PM 이 맡기면 그 요청의 것으로 나뉜다", async () => {
    const t = await checksOn();
    const decision = card(t);
    t.orch.answerDecision(decision.id, { choice: "a", note: "제목 글자도 함께 키워 줘" });
    const [item] = t.book.itemsOfSource("decision_note", decision.id);
    expect(item).toMatchObject({ requestId: null, state: "open" });
    expect(await ok(t.call(t.pm, "request_items", {}))).toContain(item!.id);
    await rest(t, t.worker);
    const { request } = await requested(t, ONE);
    await assigned(t, { text: "제목 글자 키우기", items: [{ quote: "제목 글자도 함께 키워 줘", text: "제목 글자" }] });
    expect(t.book.items(request.id).filter(i => !i.whole)).toMatchObject([{ text: "제목 글자", sourceKind: "decision_note", sourceId: decision.id, requestId: request.id }]);
  }, SLOW);

  test("비서가 대표 말로 답한 결재는 비서 메모가 아니라 근거 대표 글로 만든다. 그 글이 다른 요청의 것이면 만들지 않는다", async () => {
    const t = await busy();
    const relay = async (text: string, title: string, sourceId?: string) => {
      const decision = card(t, title);
      await rest(t, t.secretary);
      // 0.4.0: 결재보다 먼저 쓴 글로는 답하지 못하므로, 이미 있던 글을 대면 카드가 그보다 먼저 올라온 것으로 둔다.
      if (sourceId) t.store.db.query("UPDATE decisions SET created_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", decision.id);
      const said = sourceId ? { id: sourceId } : await ownerSays(t, text);
      await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, choice: "a", note: "비서가 옮긴 말", sourceMessageId: said.id });
      return { decision, said };
    };
    const first = await relay("파랑으로 하고 제목 글자도 키워 줘", "색 고르기");
    expect(memos(t, first.decision.id)).toEqual([]);
    expect(t.book.itemsOfSource("message", first.said.id)).toMatchObject([{ requestId: t.request.id, whole: true }]);
    const text = answerOf(t, first.decision.id).text;
    expect(text).toContain('통째 — 대표 말: "파랑으로 하고 제목 글자도 키워 줘"');
    const before = t.book.itemsOfSource("message", t.said.id).map(i => i.id);
    await relay("", "단추 색 고르기", t.said.id);
    expect(t.book.itemsOfSource("message", t.said.id).map(i => i.id)).toEqual(before);

    // 대표가 앱에서 다시 답하면 앞 답의 항목은 내려가고 새 메모가 항목이 된다.
    const now = t.store.requireDecision(first.decision.id);
    t.orch.reanswerDecision(now.id, { expectedVersion: now.updatedAt, choice: "b", note: "초록으로 하고 제목은 그대로 둬" } as never);
    expect(t.book.itemsOfSource("message", first.said.id)).toEqual([]);
    const [renewed] = memos(t, now.id);
    expect(renewed).toMatchObject({ requestId: t.request.id, state: "open" });
    expect(t.book.links(renewed!.id)).toMatchObject([{ deliveryId: answerOf(t, now.id).id }]);
    expect(answerOf(t, now.id).text).toContain(renewed!.id);
  }, SLOW);

  test("전하지 못해 다시 연 결재: 거둔 답의 메모 항목은 내려가고, 같은 메모로 다시 답해도 새 답 전달에 이어진다", async () => {
    const t = await busy(), note = "제목 글자도 함께 키워 줘";
    const [first, second] = [card(t), card(t, "단추 색 고르기")];
    for (const c of [first, second]) t.orch.answerDecision(c.id, { choice: "a", note });
    const [old] = memos(t, first.id);
    for (const c of [first, second]) { t.store.reopenDecision(c.id); expect(memos(t, c.id)).toEqual([]); }
    expect(t.book.item(old!.id)!.state).toBe("replaced");
    // 메모 없이 답하면 앞 메모는 묻지 않는다. 같은 메모면 새 항목이 새 답에 이어진다.
    t.orch.answerDecision(first.id, { choice: "a" });
    expect(memos(t, first.id)).toEqual([]);
    t.orch.answerDecision(second.id, { choice: "a", note });
    const [again] = memos(t, second.id);
    expect(again).toMatchObject({ requestId: t.request.id, state: "open" });
    const answers = t.store.listDeliveriesByRef("decision", second.id, t.project.id).filter(d => d.kind === "answer").map(d => d.id);
    expect(answers.at(-1)).toBe(t.book.links(again!.id)[0]!.deliveryId);
    expect(t.book.links(again!.id)).toHaveLength(1);
  }, SLOW);

  test("끝난 일을 같은 글로 다시 시키면 새 요청에서 새로 연다", async () => {
    const t = await checksOn();
    const { request, said } = await requested(t, ONE);
    await ok(t.call(t.pm, "owner_notify", { kind: "완료", title: "환불 버튼을 넣었습니다", request_id: request.id }));
    const again = await requested(t, "환불 버튼이 안 보여요 다시 넣어 주세요", [said.id]);
    expect(again.request.id).not.toBe(request.id);
    expect(t.book.items(again.request.id).map(i => [i.sourceId, i.state]).sort()).toEqual([[said.id, "open"], [again.said.id, "open"]].sort());
  }, SLOW);
});
