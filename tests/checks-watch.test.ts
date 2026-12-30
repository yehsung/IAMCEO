// 0.3.5 자동 검사 T13: 지켜보기(watch)는 아무것도 막지 않고 대표·비서에게 보이는 것이 0.3.4 와 같다. 검사가 스스로 고장 나도 보고는 저장된다
// (.pumasi/checks-035/SPEC-0.3.5.md 1-2·1-3). 틀은 tests/checks-fixture.ts. 대표 글은 지어낸 문장이다.
import { describe, expect, spyOn, test } from "bun:test";
import type { OwnerRequest } from "../shared/types.ts";
import { assigned, checksOn, itemOf, MOVE, news, ok, posts, reports, requested, SPEED, TWO } from "./checks-fixture.ts";
import { httpApi } from "./secretary-fixture.ts";

const SLOW = 30_000;
const DONE = { kind: "완료", title: "첫 화면을 고쳤습니다" };

describe("T13 지켜보기", () => {
  test("팀장·PM 의 완료를 막지 않고 check_runs 에만 적으며, 비서 소식은 끈 때와 같다. 앱의 응답에는 시킨 일(tasks)만 더해진다", async () => {
    /** 같은 일을 하고 비서 소식과 앱이 읽는 요청을 돌려준다(번호와 시각은 지운다). */
    const run = async (items: "off" | "watch") => {
      const t = await checksOn({ items }), api = await httpApi(t);
      const { request } = await requested(t, TWO);
      await assigned(t, { text: "첫 화면 고치기", request_id: request.id, ...(items === "watch" ? { items: [SPEED, MOVE] } : {}) });
      await ok(t.call(t.worker, "post", DONE));
      await ok(t.call(t.pm, "owner_notify", { kind: "알림", title: "속도부터 고쳤습니다", request_id: request.id, urgent: true }));
      const mid = await (await api("GET", `/api/projects/${t.project.id}/requests`)).json();
      await ok(t.call(t.pm, "owner_notify", { ...DONE, request_id: request.id }));
      const views: { open?: OwnerRequest[]; closed?: OwnerRequest[] }[] = [mid, await (await api("GET", `/api/projects/${t.project.id}/requests`)).json(), await (await api("GET", `/api/projects/${t.project.id}/requests/${request.id}/items`)).json()];
      // 0.5.1: 시킨 일은 watch 에서도 앱에 싣는다(보이기만 하고 막지 않는다).
      const listed = views.flatMap(v => [...(v.open ?? []), ...(v.closed ?? [])]), tasks = listed.map(r => r.tasks?.map(x => `${x.text}:${x.state}`));
      for (const r of listed) { delete r.tasks; delete r.tasksRest; }
      const plain = (x: unknown) => JSON.stringify(x).replace(/\b(rq|msg|dl|m|p|prj|mem|run)_[A-Za-z0-9_-]+/g, "$1_").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "시각");
      return { t, request, tasks, news: plain(news(t)), views: plain(views) };
    };
    const off = await run("off"), watch = await run("watch");
    expect(watch.news).toBe(off.news);
    expect(watch.views).toBe(off.views);
    const open = [`${SPEED.text}:open`, `${MOVE.text}:open`];
    expect([off.tasks, watch.tasks]).toEqual([[undefined, undefined], [open, open]]);
    const { t, request } = watch;
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
    expect(t.book.runs(t.project.id).map(r => [r.mode, r.place, r.result, r.code])).toEqual(expect.arrayContaining([["watch", "post", "returned", "items_unanswered"], ["watch", "owner_notify", "returned", "items_left"]]));
    expect(itemOf(t, request.id, SPEED.text)).toMatchObject({ state: "open", returns: 0 });
    expect(reports(t).at(-1)).not.toContain("[서버 검사]");
    expect(off.t.book.runs(off.t.project.id)).toEqual([]);
  }, SLOW);

  test("틀린 items 는 빼고 지시를 보낸다", async () => {
    const t = await checksOn({ items: "watch" });
    const { request } = await requested(t, TWO);
    const reply = await assigned(t, { text: "첫 화면 고치기", items: [SPEED, { quote: "글꼴도 바꿔 줘", text: "글꼴" }] });
    expect(reply).toContain("items 하나를 뺐습니다. 대표 글에 없는 문장입니다");
    expect(t.book.items(request.id).filter(i => !i.whole).map(i => i.text)).toEqual([SPEED.text]);
  }, SLOW);

  test("검사가 스스로 던져도 보고는 저장되고 broken 만 남는다(직원·PM, 앞 검사와 답 적기 모두)", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    await assigned(t, { text: "첫 화면 고치기", items: [SPEED, MOVE] });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const assignedSpy = spyOn(t.book, "assigned").mockImplementation(() => { throw new TypeError("시험 고장"); });
      expect(await ok(t.call(t.worker, "post", DONE))).toMatch(/^보고했습니다 #\S+$/);
      assignedSpy.mockRestore();
      const answers = spyOn(t.book, "recordAnswers").mockImplementation(() => { throw new TypeError("시험 고장"); });
      await ok(t.call(t.worker, "post", { ...DONE, title: "두 번째 보고", results: [{ item: itemOf(t, request.id, SPEED.text).id, state: "done", ref: "첫 화면" }] }));
      answers.mockRestore();
      expect(posts(t).map(m => m.title)).toEqual(expect.arrayContaining([DONE.title, "두 번째 보고"]));
      expect(reports(t)).toHaveLength(2);
      const sources = spyOn(t.book, "sources").mockImplementation(() => { throw new TypeError("시험 고장"); });
      await ok(t.call(t.pm, "owner_notify", { ...DONE, request_id: request.id }));
      sources.mockRestore();
      expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
      expect(t.book.runs(t.project.id).filter(r => r.result === "broken").map(r => [r.place, r.code]).sort()).toEqual([["owner_notify", "TypeError"], ["post", "TypeError"], ["post", "TypeError"]]);
    } finally { warn.mockRestore(); }
  }, SLOW);

  test("항목을 적다 고장 나도 요청·지시·결재 답은 그대로 간다", async () => {
    const t = await checksOn(), warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const spies = (["addSource", "split", "assign"] as const).map(name => spyOn(t.book, name).mockImplementation(() => { throw new TypeError("시험 고장"); }));
      const { request } = await requested(t, TWO);
      await assigned(t, { text: "첫 화면 고치기", request_id: request.id, items: [SPEED] });
      const card = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title: "색 고르기", options: [{ k: "a", label: "파랑" }], rec: "a" });
      t.orch.answerDecision(card.id, { choice: "a", note: "글자도 함께 키워 줘" });
      for (const spy of spies) spy.mockRestore();
      expect(t.store.requireDecision(card.id).status).toBe("answered");
      expect(t.store.listDeliveriesByRef("decision", card.id, t.project.id).some(d => d.kind === "answer")).toBe(true);
      expect(t.book.items(request.id)).toEqual([]);
    } finally { warn.mockRestore(); }
  }, SLOW);
});
