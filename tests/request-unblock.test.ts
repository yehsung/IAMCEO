// 0.5.1: 막힌 일에서 바로 열 카드(OwnerRequest.unblock, server/flows/request-unblock.ts). 분명할 때만 싣는다.
// 틀은 tests/site-login-fixture.ts(가짜 실행기·브라우저 + 진짜 저장소·카드). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import type { Member, OwnerRequestList } from "../shared/types.ts";
import { httpApi, ownerSays, until, withWorker } from "./secretary-fixture.ts";
import { loginFixture } from "./site-login-fixture.ts";

async function world() {
  const t = await loginFixture(), api = await httpApi(t);
  const list = async () => (await (await api("GET", `/api/projects/${t.project.id}/requests`)).json() as OwnerRequestList).open;
  const unblock = async (id: string) => (await list()).find(r => r.id === id)?.unblock ?? null;
  const stage = (id: string) => t.orch.ownerRequest(t.project.id, id).stage;
  const requested = async (text: string) => {
    if (t.runner.isBusy(t.secretary.id)) t.runner.end(t.secretary.id);
    const message = await ownerSays(t, text), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id], summary: text });
    t.runner.end(t.secretary.id);
    await until(() => {
      if (t.runner.textsTo(t.pm.id).some(x => x.includes(request.id))) return true;
      if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
      return false;
    }, "PM 이 요청을 받음");
    return request;
  };
  const given = async (text: string, member: Member = t.lead) => {
    const request = await requested(text);
    await t.orch.assign(t.project.id, member.handle, { text: `할 일: ${text}`, requestId: request.id }, t.store.requireMember(t.pm.id));
    await until(() => t.runner.textsTo(member.id).some(x => x.includes(`할 일: ${text}`)) && stage(request.id) === "in_progress", "팀장이 일을 받음");
    return request;
  };
  const post = (member: Member, kind: "막힘" | "진행", title: string) => t.orch.recordPost(t.store.requireMember(member.id), { kind, title });
  const ask = async (member: Member, title: string) => (await t.orch.registerAsk(t.store.requireMember(member.id), { title, options: [{ k: "a", label: "그대로" }, { k: "b", label: "바꾸기" }] })).decision;
  return { ...t, api, list, unblock, stage, requested, given, post, ask, askLogin: t.ask };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

describe("막힌 일에서 바로 열 카드", () => {
  test("막힘을 보고한 팀장이 그 턴에 올린 사이트 로그인 카드. 막히기 전에는 싣지 않고, 닫히면 사라진다", async () => {
    const t = await world(), request = await t.given("거래 자료 받기"), other = await t.given("첫 화면 고치기", await withWorker(t, "화면", "ui"));
    expect((await t.askLogin()).isError).toBeFalsy();
    const card = t.cards()[0]!;
    expect(await t.unblock(request.id)).toBeNull();
    await t.post(t.lead, "막힘", "로그인이 필요합니다");
    expect(t.stage(request.id)).toBe("blocked");
    expect(await t.unblock(request.id)).toEqual({ kind: "site_login", decisionId: card.id });
    expect(await t.unblock(other.id)).toBeNull();
    expect((await t.api("POST", `/api/decisions/${card.id}/answer`, { choice: "skip" })).status).toBe(200);
    await settle();
    expect(await t.unblock(request.id)).toBeNull();
  });

  test("막힘을 알린 뒤에 올린 결재도 실리고, 그때 목록의 '바뀐 때'가 올라가 앱이 다시 읽는다", async () => {
    const t = await world(), request = await t.given("정산 화면 고치기");
    await t.post(t.lead, "막힘", "어느 자료를 쓸지 정해 주셔야 합니다");
    expect(await t.unblock(request.id)).toBeNull();
    const before = t.orch.ownerRequest(t.project.id, request.id).updatedAt;
    await settle();
    const decision = await t.ask(t.lead, "어느 자료를 쓸까요?");
    await settle();
    expect(await t.unblock(request.id)).toEqual({ kind: "decision", decisionId: decision.id });
    expect(t.orch.ownerRequest(t.project.id, request.id).updatedAt > before).toBe(true);
  });

  test("같은 일로 연 카드가 둘이면, 또는 다른 팀장의 카드뿐이면 싣지 않는다", async () => {
    const t = await world(), ui = await withWorker(t, "화면", "ui"), request = await t.given("정산 화면 고치기");
    await t.given("첫 화면 고치기", ui);
    await t.ask(ui, "첫 화면 색");
    await t.post(t.lead, "막힘", "정해 주셔야 합니다");
    expect(await t.unblock(request.id)).toBeNull();
    const first = await t.ask(t.lead, "어느 자료를 쓸까요?");
    expect(await t.unblock(request.id)).toEqual({ kind: "decision", decisionId: first.id });
    await t.ask(t.lead, "표 순서는요?");
    expect(await t.unblock(request.id)).toBeNull();
  });

  test("PM 이 막힘을 알리며 결재를 달면 그 결재다. 옛 앱이 읽는 나머지 칸은 그대로다", async () => {
    const t = await world(), request = await t.given("정산 화면 고치기");
    const mine = await t.ask(t.lead, "어느 자료를 쓸까요?");
    await t.ask(t.lead, "표 순서는요?");
    const told = await t.call(t.pm, "owner_notify", { kind: "막힘", title: "자료를 정해 주셔야 합니다", request_id: request.id, decision_id: mine.id });
    expect(told.isError).toBeFalsy();
    expect(t.stage(request.id)).toBe("blocked");
    const listed = (await t.list()).find(r => r.id === request.id)!, { unblock, ...rest } = listed;
    expect(unblock).toEqual({ kind: "decision", decisionId: mine.id });
    expect(rest as object).toMatchObject(JSON.parse(JSON.stringify(t.orch.ownerRequest(t.project.id, request.id))));
  });
});
