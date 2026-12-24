// 0.4.0 지난 기록 찾기와 알아 둘 것의 앱 쪽 모양: 경로, Message.sources, 능력 값. 모양은 앱과 함께 읽는 tests/fixtures/recall.json 으로 본다. 시험 글은 지어낸 것이다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { V040_READY, v040Capabilities, v040On } from "../server/project-flow.ts";
import { projectRules } from "../server/project-rules.ts";
import { MESSAGE_SOURCE_PATHS, type MessageOwnerMemory, type MessageSource } from "../shared/types.ts";
import shapes from "./fixtures/recall.json";
import { httpApi, ownerSays, secretaryOn, setup } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = V040_READY as Record<string, boolean>;
afterEach(() => { for (const key of ["ownerMemory", "recall", "projectMemory"]) ready[key] = false; });
type T = ReturnType<typeof setup>;
async function api(t: T) {
  const request = await httpApi(t);
  return async (method: string, path: string, body?: unknown) => { const r = await request(method, path, body); return { status: r.status, body: await r.json() as any }; };
}
const fill = (t: T) => { for (const n of [...shapes.notes.notes].reverse()) t.store.db.query("INSERT INTO project_notes (id, project_id, text, words, quote, source_message_id, state, created_at, updated_at) VALUES (?, ?, ?, '인쇄 업체', ?, ?, 'active', ?, ?)").run(n.id, t.project.id, n.text, n.quote, n.messageId, Date.parse(n.createdAt), Date.parse(n.updatedAt)); };

test("알아 둘 것: 목록은 공용 사례와 같고 새것부터다. 하나를 열고 지운다. 다른 프로젝트의 것은 없는 것이다", async () => {
  const t = setup(), call = await api(t), path = `/api/projects/${t.project.id}/notes`, other = t.store.createProject({ name: "둘째 시범", cwd: t.work });
  expect(await call("GET", path)).toEqual({ status: 200, body: { limit: 100, notes: [] } });
  fill(t);
  expect((await call("GET", path)).body).toEqual(shapes.notes);
  expect((await call("GET", `${path}?x=1`)).status).toBe(400);
  expect((await call("GET", `${path}/pn_demo1`)).body).toEqual({ note: shapes.notes.notes[1] });
  for (const method of ["GET", "DELETE"]) expect((await call(method, `/api/projects/${other.id}/notes/pn_demo1`)).body.code).toBe("memory_not_found");
  const removed = await call("DELETE", `${path}/pn_demo1`);
  expect({ ...removed.body.note, updatedAt: "" }).toEqual({ ...shapes.removed.note, updatedAt: "" });
  expect(await call("DELETE", `${path}/pn_demo1`)).toEqual(removed);
  expect((await call("GET", `${path}/pn_demo1`)).status).toBe(404);
  expect((await call("GET", path)).body.notes).toEqual([shapes.notes.notes[0]]);
  // 찾을 말까지 비운다.
  expect(t.store.db.query("SELECT text, words, quote, source_message_id FROM project_notes WHERE id = 'pn_demo1'").get()).toEqual({ text: "", words: "", quote: "", source_message_id: null });
});

test("비서 글의 근거와 '기억했다' 표시는 있을 때만 싣고, 모르는 종류는 뺀다", async () => {
  const t = setup(), message = t.store.createMessage({ projectId: t.project.id, who: "비서", kind: "답변", body: "그때 카드만 받기로 하셨어요" }), read = () => t.store.requireMessage(message.id);
  expect(read()).not.toHaveProperty("sources");
  t.store.setMessageSources(message.id, shapes.sources as MessageSource[]);
  expect(read().sources).toEqual(shapes.sources as MessageSource[]);
  t.store.setMessageSources(message.id, [{ kind: "later", id: "x", at: "" } as never]);
  expect(read()).not.toHaveProperty("sources");
  for (const mark of shapes.marks as MessageOwnerMemory[]) { t.store.setMessageOwnerMemory([message.id], mark); expect(read().ownerMemory).toEqual(mark); }
});

test("근거가 가리키는 기록은 종류마다 그 경로로 하나씩 열린다", async () => {
  const t = await secretaryOn(), call = await api(t), said = await ownerSays(t, "카드만 받자"), at = new Date().toISOString();
  const rule = (text: string, supersedes?: string) => projectRules(t.store).add({ projectId: t.project.id, text, quote: "카드만 받자", source: { id: said.id, text: "카드만 받자", at }, addedBy: "비서", decision: { kind: "rule", addedById: t.secretary.id, ...(supersedes ? { supersedes } : {}) } as never });
  const old = rule("카드만 받는다"), now = rule("카드와 간편 결제만 받는다", old.id);
  await t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id], reply: "네, 전할게요" });
  const decision = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "총괄", title: "결제 수단", options: [{ k: "a", label: "카드만" }, { k: "b", label: "모두" }] });
  const file = t.store.createFile({ projectId: t.project.id, title: "인쇄 견적 비교", who: "총괄", memberId: t.pm.id, body: "# 견적" } as never);
  const request = (await call("GET", `/api/projects/${t.project.id}/requests`)).body.open[0];
  fill(t);
  const ids = { message: said.id, decision: decision.id, file: file.id, rule: now.id, request: request.id, note: "pn_demo1" };
  for (const [kind, path] of Object.entries(MESSAGE_SOURCE_PATHS)) {
    const id = ids[kind as keyof typeof ids], { status, body } = await call("GET", path.replace(":project", t.project.id).replace(":id", id));
    expect({ kind, status, id: (body.rule ?? body.request ?? body.note ?? body).id }).toEqual({ kind, status: 200, id });
  }
  expect((await call("GET", `/api/projects/${t.project.id}/requests/${request.id}`)).body.request).toEqual(request);
  // 지난 결정도 열린다.
  expect((await call("GET", `/api/projects/${t.project.id}/rules/${old.id}`)).body.rule).toMatchObject({ id: old.id, endedAs: "superseded", supersededBy: now.id });
  const other = t.store.createProject({ name: "둘째 시범", cwd: t.work });
  expect((await call("GET", `/api/projects/${other.id}/rules/${now.id}`)).body.code).toBe("rule_not_found");
  expect((await call("GET", `/api/projects/${other.id}/requests/${request.id}`)).body.code).toBe("request_not_found");
});

test("능력 값: 가릴 칸이 없으면 찾기를 열지 않고, 찾기와 기억이 없으면 알아 둘 것도 열지 않는다", () => {
  const all = Object.fromEntries(Object.keys(V040_READY).map(key => [key, true])) as Record<keyof typeof V040_READY, boolean>;
  const t = setup(), able = (off: Partial<typeof all> = {}) => { const { recall, projectMemory } = v040Capabilities(t.store.db, { ...all, ...off }); return [recall, projectMemory]; };
  expect(able()).toEqual([true, true]);
  expect(able({ recall: false })).toEqual([false, false]);
  expect(able({ ownerMemory: false })).toEqual([true, false]);
  expect(v040On(t.store.db, "recall")).toBe(false);
  ready.projectMemory = true; ready.recall = true;
  expect([v040On(t.store.db, "recall"), v040On(t.store.db, "projectMemory")]).toEqual([true, false]);
  t.store.db.exec("ALTER TABLE messages DROP COLUMN recall_cuts_json");
  expect(able()).toEqual([false, false]);
});
