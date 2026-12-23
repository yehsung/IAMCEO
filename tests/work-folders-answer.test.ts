// 0.3.5(디스크-1): 오래된 작업 폴더 카드의 답이 서버로 가는 길. 대표만 답하고, 메모가 있으면 보통 결재처럼 총괄에게 간다.
import { expect, test } from "bun:test";
import { ApiError } from "../server/store.ts";
import { httpApi, ownerSays, secretaryOn, setup } from "./secretary-fixture.ts";

/** 서버가 올린 정리 카드(재는 일은 tests/work-folders.test.ts). */
function card(t: ReturnType<typeof setup>) {
  const decision = t.store.createDecision({ projectId: t.project.id, who: "시스템", title: "오래된 작업 폴더", options: [{ k: "folders", label: "작업 폴더만 휴지통으로" }, { k: "keep", label: "그대로 두기" }], rec: null });
  t.store.saveApiRecovery("work_folders", { card: { decisionId: decision.id, folders: [{ path: "/nowhere/build", name: "예시 / build", bytes: 2e9, newest: 0 }], records: null } });
  return decision;
}

test("대표가 앱에서 고른 답은 서버가 맡는다: 실행기가 꺼져 있어도 받고, 총괄에게 보내지 않고, 다시 보내도 같다", async () => {
  const t = setup({ runnerEnabled: false }), api = await httpApi(t), decision = card(t);
  const before = t.store.requireDecision(decision.id);
  for (let i = 0; i < 2; i++) {
    const res = await api("POST", `/api/decisions/${decision.id}/answer`, { choice: "keep", expectedUpdatedAt: before.updatedAt });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "delivered", choice: "keep" });
  }
  expect(t.runner.sent).toEqual([]);
  expect(t.store.loadApiRecovery<{ card: unknown }>("work_folders")!.card).toBeNull();
});

test("비서는 대신 답하지 못하고, 메모를 적은 답은 총괄이 받는다", async () => {
  const t = await secretaryOn(), decision = card(t);
  const said = await ownerSays(t, "오래된 폴더는 지워 주세요");
  const refused = await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, choice: "folders", sourceMessageId: said.id }).then(() => null, error => error as ApiError);
  expect(refused?.code).toBe("storage_cleanup_owner_only");
  expect(t.store.requireDecision(decision.id).status).toBe("open");
  await t.orch.answerDecision(decision.id, { choice: "folders", note: "build 는 빼고" });
  const texts = [...t.store.listPending(t.pm.id).map(item => item.text), ...t.runner.textsTo(t.pm.id)];
  expect(texts.some(text => text.includes("build 는 빼고"))).toBe(true);
  expect(t.store.loadApiRecovery<{ card: { run?: string } }>("work_folders")!.card.run).toBeUndefined();
});
