/** 0.3.2 점검(12-22)에서 재현한 비서 요청 문제: 취소한 일을 다시 시킴, 되물음에 '하지마'. */
import { describe, expect, test } from "bun:test";
import { ownerSays, secretaryOn } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
const request = (t: On, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "request", { action: "create", ...args });
const idle = async (t: On) => { for (let i = 0; i < 15 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); } };
const stages = (t: On) => t.store.db.query<{ stage: string }, []>("SELECT stage FROM owner_requests ORDER BY rowid").all().map(r => r.stage);
const passed = (t: On) => t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.pm.id && d.kind === "request").length;
const lastSaid = (t: On) => t.store.listMessages(t.project.id).filter(m => !m.mine && m.channel !== "team").at(-1)?.body ?? "";

describe("0.3.2 점검: 비서 요청", () => {
  test("취소한 일을 다시 하라고 하면 처음 글을 첫 근거로 넘겨도 새 요청이 PM 에게 간다", async () => {
    const t = await secretaryOn();
    const first = await ownerSays(t, "메뉴 페이지를 새로 만들어 주세요");
    await request(t, { source_message_ids: [first.id], note: "메뉴 페이지 만들기", reply: "네, 맡겼어요." });
    await idle(t);
    await ownerSays(t, "취소해");
    expect(stages(t)).toEqual(["dropped"]);
    await idle(t);
    // 다시 하라는 글 없이 부르면 아무것도 만들지 않고, 대표에게 '맡겼어요'도 남기지 않는다.
    const before = passed(t);
    expect(await request(t, { source_message_ids: [first.id], reply: "네, 다시 맡겼어요." })).toMatchObject({ isError: true });
    expect(passed(t)).toBe(before);
    expect(lastSaid(t)).not.toContain("다시 맡겼어요");

    const again = await ownerSays(t, "아니다 그거 다시 해줘");
    expect((await request(t, { source_message_ids: [first.id, again.id], note: "메뉴 페이지 다시 만들기", reply: "네, 다시 맡겼어요." })).isError).toBeUndefined();
    expect(passed(t)).toBe(before + 1);
    expect(stages(t)).toHaveLength(2);
    expect(stages(t)[1]).not.toBe("dropped");
    const sent = t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.pm.id && d.kind === "request").at(-1)!;
    expect(sent.text.indexOf("메뉴 페이지를 새로")).toBeLessThan(sent.text.indexOf("그거 다시 해줘"));
    // 같은 글로 또 부르면 새로 만든 요청을 가리킨다(두 번 넘기지 않는다).
    await request(t, { source_message_ids: [again.id, first.id], reply: "네." });
    expect(passed(t)).toBe(before + 1);
  }, 30_000);

  test("비서의 되물음에 '하지마'라고 답한 것은 일 전체의 취소로 보지 않는다", async () => {
    for (const [reply, stopped] of [["네, 맡겼어요. 끝나면 배포까지 바로 할까요?", false], ["네, 맡겼어요.", true]] as const) {
      const t = await secretaryOn();
      const said = await ownerSays(t, "메뉴 페이지 만들어줘");
      await request(t, { source_message_ids: [said.id], note: "메뉴 페이지 만들기", reply });
      await idle(t);
      await ownerSays(t, "아니 하지마");
      expect(stages(t)[0] === "dropped").toBe(stopped);
    }
  }, 30_000);
});
