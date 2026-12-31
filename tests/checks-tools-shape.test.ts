// 0.3.5 자동 검사 T12: 도구의 새 칸과, 새 도구를 받아 간 세션만 돌려보내기(.pumasi/checks-035/SPEC-0.3.5.md 6절·6-1). 지침 조각도 여기서 본다(8절).
// 틀은 tests/checks-fixture.ts. 대표 글은 지어낸 문장이다.
import { describe, expect, test } from "bun:test";
import { agentApi, assigned, checksOn, itemOf, MOVE, ok, posts, refused, requested, SPEED, TWO } from "./checks-fixture.ts";
import { started } from "./secretary-fixture.ts";

const SLOW = 30_000;
const DONE = { kind: "완료", title: "첫 화면을 고쳤습니다" };
const props = (tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[], name: string) => Object.keys(tools.find(t => t.name === name)!.inputSchema.properties);

describe("T12 도구 모양", () => {
  test("/agent/tools 를 부르지 않은 세션은 막지 않고 old_tools 로 적는다. 부른 뒤에는 막는다", async () => {
    const t = await checksOn({ shaped: false }), api = await agentApi(t);
    const { request } = await requested(t, TWO);
    await assigned(t, { text: "첫 화면 고치기", items: [SPEED, MOVE] });
    expect((await ok(api.call(t.worker, "post", DONE))).split("\n").at(-1)).toBe("항목 2개 중 0개 답함. 아직: 속도 조절, 단추 왼쪽으로");
    expect(t.book.runs(t.project.id)).toMatchObject([{ place: "post", result: "not_compared", code: "old_tools" }]);
    expect(itemOf(t, request.id, SPEED.text)).toMatchObject({ state: "open", returns: 0 });
    // PM 도 같다: 옛 도구를 든 PM 의 완료는 그대로 요청을 끝낸다.
    expect(t.book.hasCheckTools(t.pm.id)).toBe(false);

    const tools = await api.tools(t.worker);
    expect(props(tools, "post").slice(-4)).toEqual(["results", "blocked_items", "owner_words", "wait"]);
    expect(t.book.hasCheckTools(t.worker.id)).toBe(true);
    const before = posts(t).length;
    expect(await refused(api.call(t.worker, "post", { ...DONE, title: "다시 고쳤습니다" }))).toContain("맡은 항목에 답이 없습니다");
    expect(posts(t)).toHaveLength(before);

    await ok(api.call(t.pm, "owner_notify", { ...DONE, request_id: request.id }));
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("done");
    expect(t.book.runs(t.project.id).filter(r => r.place === "owner_notify")).toMatchObject([{ result: "not_compared", code: "old_tools" }]);
  }, SLOW);

  test("적은 뒤에 새로 띄운 세션은 다시 받아 갈 때까지 옛 도구로 본다(앞 판으로 되돌렸다 올린 때)", async () => {
    const t = await checksOn();
    expect(t.book.hasCheckTools(t.worker.id)).toBe(true);
    t.db.query("UPDATE lifecycle_journal SET created_at = ? WHERE member_id = ? AND intent = 'start'").run(new Date(Date.now() + 5).toISOString(), t.worker.id);
    expect(t.book.hasCheckTools(t.worker.id)).toBe(false);
    await Bun.sleep(10);
    t.shaped(t.worker);
    expect(t.book.hasCheckTools(t.worker.id)).toBe(true);
  }, SLOW);

  test("직접 띄운 직원도 같다: 받아 간 지시와 결재 메모의 항목에 답해야 완료를 받고, 같은 보고가 또 오면 받는다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    const manual = t.shaped(t.store.createMember({ projectId: t.project.id, handle: "mine", name: "직접 띄운 일", kind: "worker", origin: "manual", status: "idle" }));
    const take = async () => {
      const batch = await t.orch.manualInbox(manual.id, 0);
      await t.orch.acknowledgeManualInbox(manual.id, { batchId: batch!.id });
      return batch!.items.map(i => i.text).join("\n");
    };
    await ok(t.call(t.pm, "team_assign", { member: manual.handle, text: "속도 고치기", items: [SPEED] }));
    // 아직 받아 가지 않은 지시로는 막지 않는다.
    await ok(t.call(manual, "post", { ...DONE, title: "앞 일을 끝냈습니다" }));
    const speed = itemOf(t, request.id, SPEED.text);
    expect(await take()).toContain(`- ${speed.id} 속도 조절`);
    expect(await refused(t.call(manual, "post", DONE))).toContain(`- ${speed.id} 속도 조절`);
    await ok(t.call(manual, "post", DONE));
    await ok(t.call(manual, "post", { ...DONE, title: "정말 끝냈습니다", results: [{ item: speed.id, state: "done", ref: "첫 화면" }] }));
    expect(t.book.item(speed.id)!.state).toBe("done");

    const card = t.store.createDecision({ projectId: t.project.id, memberId: manual.id, who: manual.name, title: "색 고르기", options: [{ k: "a", label: "파랑" }], rec: "a" });
    t.orch.answerDecision(card.id, { choice: "a", note: "제목 글자도 함께 키워 줘" });
    const memo = t.book.itemsOfSource("decision_note", card.id)[0]!;
    expect(await take()).toContain(`[맡은 항목] 완료 보고 때 post 의 results 에 하나씩 답한다. 막힘이면 blocked_items 에 막힌 항목 번호를 적는다.\n- ${memo.id} 통째`);
    expect(await refused(t.call(manual, "post", { ...DONE, title: "색을 바꿨습니다" }))).toContain(memo.id);
  }, SLOW);

  test("ask 의 owner_text 는 검사를 켠 팀장과 PM 에게만 있다. 켰을 때 받아 간 세션이 끈 뒤에 보내면 그 칸만 떼고 카드를 올린다", async () => {
    const t = await checksOn(), shape = async (id: string) => props(await t.orch.listAgentTools(t.store.requireMember(id)) as never, "ask");
    const before = ["title", "detail", "options", "items", "rec", "group", "file_id", "images", "replaces"];
    expect(await shape(t.worker.id)).toEqual([...before, "owner_text"]);
    expect(await shape(t.pm.id)).toEqual([...before, "owner_text"]);
    expect(await shape(t.secretary.id).catch(() => [])).not.toContain("owner_text");
    t.store.patchSettings({ checks: { items: "off" } });
    expect(await shape(t.worker.id)).toEqual(before);
    expect(await shape(t.pm.id)).toEqual(before);
    await ok(t.call(t.worker, "ask", { title: "색을 고를까요", detail: "두 가지가 있습니다", options: [{ k: "a", label: "파랑" }], rec: "a", owner_text: [{ piece: "kt_x:1", option: "a" }] }));
    expect(t.store.listOpenDecisions(t.project.id).map(d => d.detail)).toEqual(["두 가지가 있습니다"]);
  }, SLOW);

  test("PM 의 새 도구를 받아 가면 빈 요청의 완료를 돌려보낸다", async () => {
    const t = await checksOn({ shaped: false }), api = await agentApi(t);
    const { request } = await requested(t, TWO);
    const tools = await api.tools(t.pm);
    // 바로 말 전하기의 amends 는 항목 뒤에, 적어 둔 지시의 when 은 맨 뒤에 붙는다(server/interject.ts, waits.ts).
    expect(props(tools, "team_assign").slice(-3)).toEqual(["items", "amends", "when"]);
    for (const name of ["team_resume", "team_add"]) expect(props(tools, name).at(-1)).toBe("items");
    expect(props(tools, "owner_notify").slice(-2)).toEqual(["results", "blocked_items"]);
    expect(props(tools, "request_items")).toEqual(["request_id", "split", "settle", "not_ask", "wait", "keep", "unkeep"]);
    // PM 의 보고(post)에는 항목 칸이 없다.
    expect(props(tools, "post")).not.toContain("results");
    expect(await refused(api.call(t.pm, "owner_notify", { ...DONE, request_id: request.id }))).toContain("요청을 끝내지 않았습니다");
  }, SLOW);

  test("작업본을 켠 프로젝트의 team_add 에도 items 가 있다. 비서의 도구는 그대로다", async () => {
    const t = await checksOn();
    const worktree = t.orch.listAgentTools.bind(t.orch);
    const secretary = (await worktree(t.store.requireMember(t.secretary.id))).map(x => x.name);
    expect(secretary).not.toContain("request_items");
    expect(Object.keys((await worktree(t.store.requireMember(t.secretary.id))).find(x => x.name === "post")!.inputSchema.properties as object)).not.toContain("results");
    const original = t.store.worktreeModeOn.bind(t.store);
    t.store.worktreeModeOn = () => true;
    try {
      const add = (await worktree(t.store.requireMember(t.pm.id))).find(x => x.name === "team_add")!;
      expect(Object.keys(add.inputSchema.properties as object).slice(-3)).toEqual(["workspace", "request_id", "items"]);
    } finally { t.store.worktreeModeOn = original; }
  }, SLOW);

  test("지침: 팀장에게는 '맡은 항목', PM 에게는 '항목' 조각이 붙는다. 끄거나 비서 모드가 아니면 없다", async () => {
    const t = await checksOn({ items: "watch" });
    const rules = (id: string) => t.runner.starts.findLast(s => s.memberId === id)!.rules;
    expect(rules(t.worker.id)).toContain("## 맡은 항목\n");
    expect(rules(t.pm.id)).toContain("## 항목\n");
    expect(rules(t.pm.id)).not.toContain("## 맡은 항목");
    expect(rules(t.secretary.id)).not.toContain("## 항목");
    const plain = await started({ settingRows: { checks: { items: "on", text: "on" } } });
    expect(plain.runner.starts.at(-1)!.rules).not.toContain("## 항목");
  }, SLOW);
});
