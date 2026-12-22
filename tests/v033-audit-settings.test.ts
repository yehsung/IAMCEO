/** 0.3.2 점검: 직급 기본 모델 하나를 저장하면 쉬는 팀장 수십 명이 한꺼번에 닫혔다 열렸다. 두 개씩 차례로 열고, 끝내 모두 새 설정이 된다. */
import { afterEach, expect, test } from "bun:test";
import { coreSetup, type CoreEnv, type FakeCoreCall } from "./fixtures/core-harness.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

test("쉬는 팀장은 두 명씩 다시 열리고 모두 새 모델을 쓴다", async () => {
  const t: CoreEnv = await coreSetup({});
  cleanups.push(() => t.close());
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    const m = await t.orch.createMember(t.project.id, { name: `팀장 ${i}` });
    await t.orch.assign(t.project.id, m.handle, { text: "첫 일 @fake:post=첫일끝" });
    await t.idle(m.id);
    ids.push(m.id);
  }
  const reopening = (t.orch as unknown as { configReopening: Set<string> }).configReopening;
  let most = 0;
  t.core.intercept((_call: FakeCoreCall) => { most = Math.max(most, reopening.size); return undefined; });
  await t.orch.updateSettings({ ranks: { lead: { model: "sonnet" } } });
  await t.waitFor("모두 새 모델", () => ids.every(id => t.store.getAppliedConfig(id)?.model === "sonnet"));
  expect(most).toBeGreaterThan(0);
  expect(most).toBeLessThanOrEqual(2);
}, 30_000);
