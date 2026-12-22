/** 0.3.2: 되돌리기가 끝나면 원래 요청도 끝난다(4차 실측 새 문제 4: 원래 요청이 '만들기 끝남'으로 남음 1/2). */
import { describe, expect, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { ownerSays, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;
const tool = (t: On, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
const stage = (t: On, id: string) => t.orch.ownerRequest(t.project.id, id).stage;

async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}
async function pmGets(t: On, requestId: string) {
  await until(() => {
    if (t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(requestId)) return true;
    if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
    return false;
  }, "PM 이 요청을 받음");
}
async function made(t: On, worker: Member) {
  const said = await say(t, "메뉴 페이지를 새로 만들어 주세요");
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], summary: "메뉴 페이지 만들기" });
  t.runner.end(t.secretary.id);
  await pmGets(t, request.id);
  expect((await tool(t, t.pm, "team_assign", { member: worker.handle, text: "메뉴 페이지 만들기", request_id: request.id })).isError).toBeUndefined();
  await until(() => t.runner.isBusy(worker.id), "팀장이 지시를 받음");
  await tool(t, worker, "post", { kind: "완료", title: "메뉴 페이지를 만들었습니다", body: "커밋했습니다" });
  expect(stage(t, request.id)).toBe("reported");
  return request;
}
async function reverted(t: On, original: string) {
  const said = await say(t, "되돌리기");
  const result = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "「메뉴 페이지 만들기」 되돌리기", request_id: original });
  expect(result.isError).toBeUndefined();
  const id = /#(rq_[\w-]+)/.exec(result.text)![1]!;
  expect(id).not.toBe(original);
  t.runner.end(t.secretary.id);
  await pmGets(t, id);
  return id;
}
const doneNews = (t: On) => t.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM owner_digest_items WHERE kind = 'request_done'").get()!.n;

describe("0.3.2 되돌리기 요청", () => {
  test("되돌리기가 끝나면 PM 이 잊은 원래 요청도 끝나고, 소식은 하나다. 뒤늦은 완료도 소식을 더 만들지 않는다", async () => {
    const t = await secretaryOn();
    const original = await made(t, await withWorker(t, "사이트 수정", "site"));
    const id = await reverted(t, original.id);
    expect(stage(t, original.id)).toBe("reported");
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "메뉴 페이지를 되돌렸어요", requestId: id });
    expect(stage(t, id)).toBe("done");
    expect(stage(t, original.id)).toBe("done");
    expect(doneNews(t)).toBe(1);
    const late = await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "메뉴 페이지를 만들었어요", requestId: original.id });
    expect(late.alreadyClosed).toBe(true);
    expect(doneNews(t)).toBe(1);
  }, SLOW);

  test("되돌리기가 막히면 원래 요청은 그대로다", async () => {
    const t = await secretaryOn();
    const original = await made(t, await withWorker(t, "사이트 수정", "site"));
    const id = await reverted(t, original.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "막힘", title: "되돌리다 충돌이 났어요", requestId: id });
    expect(stage(t, id)).toBe("blocked");
    expect(stage(t, original.id)).toBe("reported");
  }, SLOW);

  test("되돌리기가 아닌 create 에 request_id 를 주면 거절하고, 모르는 번호의 되돌리기는 그대로 넘긴다", async () => {
    const t = await secretaryOn();
    const said = await say(t, "메뉴 가격도 바꿔 줘");
    const refused = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "메뉴 가격 바꾸기", request_id: "rq_x" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("되돌릴 때만");
    const ok = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "「메뉴」 되돌리기", request_id: "rq_없음" });
    expect(ok.isError).toBeUndefined();
  }, SLOW);
});
