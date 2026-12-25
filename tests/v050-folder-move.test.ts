// 0.5.0 올리는 사람 점검: 프로젝트 폴더를 바꾸면(새 Mac, 폴더 이름 바꾸기) 그 폴더에서 일하던 총괄·팀장도 따라간다.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { join } from "node:path";
import { coreSetup, type CoreEnv } from "./fixtures/core-harness.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close().catch(() => {}); });
const timings = { tickMs: 100, healthMs: 40, retryMs: 30, restartWakeGapMs: 0, restartWakePollMs: 15 };
const fake = { checksStart: true };

async function team() {
  const t = await coreSetup({ timings, fake });
  cleanups.push(() => t.close());
  const root = realpathSync(t.home), from = join(root, "가게"), to = join(root, "새자리", "가게");
  mkdirSync(from); mkdirSync(join(root, "새자리"));
  const project = await t.orch.createProject({ name: "가게", cwd: from });
  const lead = await t.orch.startConductor(project.id);
  const worker = await t.orch.createMember(project.id, { name: "결제 연동" });
  return { t, project, lead, worker, from, to };
}
const talk = async (t: CoreEnv, projectId: string, memberId: string, text: string) => {
  const sent = await t.orch.sendUserMessage(projectId, { text, targetMemberId: memberId });
  await t.waitFor(`${text} 전달`, () => t.store.getMessage(sent.id)?.delivery === "delivered" && t.member(memberId).status === "idle", 15_000);
};
/** 방금 끝난 턴의 뒷정리가 남아 '일하는 중'이라고 하면 잠깐 뒤 다시 재운다. */
const sleep = async (t: CoreEnv, memberId: string) => {
  for (let n = 0; ; n++) try { await t.orch.sleepMember(memberId, { force: true }); return; }
  catch (e) { if (n >= 50 || (e as { code?: string }).code !== "close_busy") throw e; await Bun.sleep(100); }
};
const last = (t: CoreEnv, memberId: string) => t.runs().filter(run => run.memberId === memberId).at(-1)!;

test("떠 있는 총괄은 쉴 때 같은 대화로 새 폴더에서 다시 열리고, 잠든 팀장은 깨울 때 새 폴더에서 열린다", async () => {
  const { t, project, lead, worker, from, to } = await team();
  await talk(t, project.id, lead.id, "첫 글");
  await talk(t, project.id, worker.id, "팀장에게 첫 글");
  const apart = join(realpathSync(t.home), "따로"); mkdirSync(apart);
  const placed = await t.orch.createMember(project.id, { name: "문서 정리" });
  await sleep(t, placed.id);
  t.store.patchMember(placed.id, { cwd: apart });
  await sleep(t, worker.id);
  const session = t.member(lead.id).sessionId;
  renameSync(from, to);
  await t.orch.patchProject(project.id, { cwd: to });
  expect(t.member(worker.id).cwd).toBe(to);
  await t.waitFor("총괄이 새 폴더에서", () => last(t, lead.id).cwd === to && t.member(lead.id).status === "idle");
  expect(last(t, lead.id)).toMatchObject({ cwd: to, resumeFlag: session });
  await talk(t, project.id, lead.id, "옮긴 뒤 글");
  await talk(t, project.id, worker.id, "팀장도 옮긴 뒤 글");
  expect(last(t, worker.id).cwd).toBe(to);
  // 다른 폴더를 정해 준 팀장은 그대로다.
  expect(t.member(placed.id).cwd).toBe(apart);
  expect(existsSync(from)).toBe(false);
}, 60_000);

test("Codex 팀장은 앞 폴더의 기록을 이어 열 수 없어 새 세션으로 연다", async () => {
  const { t, project, from, to } = await team();
  const codex = await t.orch.createMember(project.id, { name: "검색 색인", cli: "codex" });
  t.store.patchMember(codex.id, { sessionId: "0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee", paneId: null, status: "asleep" });
  renameSync(from, to);
  await t.orch.patchProject(project.id, { cwd: to });
  expect(t.member(codex.id)).toMatchObject({ cwd: to, sessionId: null });
}, 60_000);

test("예전 판에서 이미 어긋난 팀도 서버를 켤 때 고친다", async () => {
  const { t, project, lead, worker, from, to } = await team();
  await talk(t, project.id, lead.id, "첫 글");
  await sleep(t, lead.id); await sleep(t, worker.id);
  renameSync(from, to);
  t.store.patchProject(project.id, { cwd: to }); // 0.4.0 은 프로젝트의 폴더만 바꿨다.
  const next = await t.restart({ timings, fake });
  cleanups.push(() => next.close());
  expect([next.member(lead.id).cwd, next.member(worker.id).cwd]).toEqual([to, to]);
  await talk(next, project.id, lead.id, "다시 켠 뒤 글");
  expect(last(next, lead.id).cwd).toBe(to);
}, 60_000);
