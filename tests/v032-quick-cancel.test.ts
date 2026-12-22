/** 0.3.2(N3): 방금 맡긴 일의 '취소해'는 비서의 턴을 기다리지 않고 서버가 바로 멈춘다. 애매하면 예전처럼 비서가 정한다. */
import { describe, expect, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { quickCancelText } from "../server/flows/secretary.ts";
import { ownerSays, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;
const tool = (t: On, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
const stage = (t: On, id: string) => t.orch.ownerRequest(t.project.id, id).stage;
async function handOff(t: On, body = "메뉴 페이지를 새로 만들어 주세요", reply = "네, 맡겼어요.") {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  const said = await ownerSays(t, body);
  await until(() => t.runner.isBusy(t.secretary.id), "비서가 글을 받음");
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], summary: "메뉴 페이지 만들기", reply });
  t.runner.end(t.secretary.id);
  return request;
}

describe("0.3.2 맡기자마자 취소", () => {
  test("취소만 말한 글만 알아본다", () => {
    for (const text of ["취소", "취소해", "취소해줘", "아니다 취소해 줘", "아 잠깐만 취소!", "방금 거 취소해 주세요", "하지마", "하지 말아 줘", "그만해", "그만", "멈춰줘", "중단해 주세요", "Stop", "취소해라", "그만 하세요", "취소 부탁해요", "일단 멈춰", "스탑", "중지해"]) expect([text, quickCancelText(text)]).toEqual([text, true]);
    for (const text of ["취소 버튼 만들어 줘", "환불 취소해", "취소하지 마", "취소하고 로그인부터 해줘", "취소됐어?", "그만둘까?", "아니", "그거", "하지마라는 문구 넣어줘", "멈추면 알려줘", "일단 해줘", "중지 버튼 넣어줘", ""]) expect([text, quickCancelText(text)]).toEqual([text, false]);
  });

  test("비서 턴 전에 요청이 닫히고, 팀장에게 멈춤이 가고, 비서가 다시 취소해도 한 번만이다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const request = await handOff(t);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(request.id), "PM 이 요청을 받음");
    await tool(t, t.pm, "team_assign", { member: worker.handle, text: "메뉴 페이지 만들기", request_id: request.id });
    await until(() => t.runner.isBusy(worker.id), "팀장이 지시를 받음");
    const said = await ownerSays(t, "아니다 취소해줘");
    expect(stage(t, request.id)).toBe("dropped");
    const count = () => t.store.db.query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM deliveries WHERE member_id = ? AND text LIKE ?").get(t.pm.id, `[비서 요청 #${request.id} 취소]%`)!.n;
    expect(count()).toBe(1);
    expect(t.store.db.query("SELECT 1 FROM deliveries WHERE member_id = ? AND text LIKE '%대표가 이 일을 취소했습니다%'").get(worker.id)).not.toBeNull();
    await until(() => t.runner.textsTo(t.secretary.id).some(text => text.includes("아니다 취소해줘")), "비서도 그 글을 받음");
    expect(t.runner.textsTo(t.secretary.id).at(-1)!).toContain("취소(멈추라고 PM 에게 전함)");
    const again = await tool(t, t.secretary, "request", { action: "cancel", source_message_ids: [said.id], request_id: request.id, reply: "네, 멈추라고 전했어요." });
    expect(again.isError).toBeUndefined();
    expect(count()).toBe(1);
    expect(t.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM messages WHERE body LIKE '%멈추라고 전했어요%'").get()!.n).toBe(1);
  }, SLOW);

  test("열린 요청이 둘이거나, 그 사이 다른 말이 오갔거나, 오래됐으면 비서가 정한다", async () => {
    const two = await secretaryOn();
    const first = await handOff(two), second = await handOff(two, "로고도 바꿔 주세요");
    await ownerSays(two, "취소해");
    expect([stage(two, first.id), stage(two, second.id)]).not.toContain("dropped");

    const talked = await secretaryOn();
    const request = await handOff(talked);
    await ownerSays(talked, "결제 문자도 보낼 수 있어?");
    await ownerSays(talked, "취소해");
    expect(stage(talked, request.id)).not.toBe("dropped");

    const old = await secretaryOn();
    const late = await handOff(old);
    old.store.db.query("UPDATE owner_requests SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 10 * 60_000).toISOString(), late.id);
    await ownerSays(old, "취소해");
    expect(stage(old, late.id)).not.toBe("dropped");
  }, SLOW);
});
