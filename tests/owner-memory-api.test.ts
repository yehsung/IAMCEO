// 0.4.0 기억의 앱 경로 셋과 설정, Message.ownerMemory. 모양은 앱과 함께 읽는 tests/fixtures/owner-memory.json 으로 본다.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { V040_READY } from "../server/project-flow.ts";
import { takeMemoryNotice } from "../server/project-rules.ts";
import type { MessageOwnerMemory } from "../shared/types.ts";
import shapes from "./fixtures/owner-memory.json";
import { httpApi, secretaryOn, setup } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = V040_READY as Record<string, boolean>;
beforeEach(() => { ready.ownerMemory = true; });
afterEach(() => { ready.ownerMemory = false; });
type T = ReturnType<typeof setup>;
async function api(t: T) {
  const request = await httpApi(t);
  return async (method: string, path: string, body?: unknown) => { const r = await request(method, path, body); return { status: r.status, body: await r.json() as any }; };
}
const fill = (t: T) => { for (const m of [...shapes.list.memories].reverse()) t.store.db.query("INSERT INTO owner_memories (id, text, quote, source_message_id, edited_by_owner, revision, state, created_at, updated_at) VALUES (?, ?, ?, 'msg_demo', ?, ?, 'active', ?, ?)").run(m.id, m.text, m.quote, "editedByOwner" in m ? 1 : 0, m.revision, Date.parse(m.createdAt), Date.parse(m.updatedAt)); };

test("목록은 공용 사례와 같고 새것부터다. 끄면 enabled 만 바뀌고 목록은 남는다", async () => {
  const t = setup(), call = await api(t);
  expect(await call("GET", "/api/owner/memories")).toEqual({ status: 200, body: { ...shapes.list, memories: [] } });
  fill(t);
  expect((await call("GET", "/api/owner/memories")).body).toEqual(shapes.list);
  expect((await call("GET", "/api/owner/memories?x=1")).status).toBe(400);
  expect((await call("PUT", "/api/settings", { ownerMemory: false })).body.ownerMemory).toBe(false);
  expect((await call("GET", "/api/owner/memories")).body).toEqual({ ...shapes.list, enabled: false });
});

test("설정에는 끈 때만 칸이 있다. 다시 켜면 줄까지 지운다", async () => {
  const t = setup(), call = await api(t), row = () => t.store.db.query("SELECT value FROM settings WHERE key = 'ownerMemory'").get();
  expect((await call("GET", "/api/settings")).body).not.toHaveProperty("ownerMemory");
  await call("PUT", "/api/settings", { ownerMemory: false });
  expect((await call("PUT", "/api/settings", { reportLanguage: "en" })).body.ownerMemory).toBe(false);
  expect((await call("PUT", "/api/settings", { ownerMemory: true })).body).not.toHaveProperty("ownerMemory");
  expect(row()).toBeNull();
  expect((await call("PUT", "/api/settings", { ownerMemory: "no" })).status).toBe(400);
});

test("고치기: 판이 맞아야 하고, 길이와 비밀 값만 본다. 비서에게는 다음 봉투로 알린다", async () => {
  const t = await secretaryOn(), call = await api(t), path = "/api/owner/memories/om_demo1";
  fill(t);
  const text = "월요일마다 병원에 간다";
  const edited = await call("PATCH", path, { expectedRevision: 1, text: `  ${text} ` });
  expect(edited).toMatchObject({ status: 200, body: { memory: { id: "om_demo1", text, revision: 2, editedByOwner: true, quote: "앞으로 보고는 짧게 해 줘" } } });
  expect(takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))?.text).toContain(`- ${text}`);
  expect(await call("PATCH", path, { expectedRevision: 1, text: "보고는 길게" })).toEqual({ status: 409, body: { error: "그 사이 바뀌었습니다. 다시 확인해 주세요", code: "memory_changed", memory: edited.body.memory } });
  for (const [body, status, code] of [[{ expectedRevision: 2, text: "가".repeat(51) }, 400, "memory_too_long"], [{ expectedRevision: 2, text: `토큰 ghp_${"a1B2".repeat(9)}` }, 400, "memory_secret"], [{ expectedRevision: 2, text: "  " }, 400, undefined], [{ text: "짧게" }, 400, undefined]] as const) {
    const answer = await call("PATCH", path, body);
    expect({ body, status: answer.status }).toEqual({ body, status });
    if (code) expect(answer.body.code).toBe(code);
  }
  expect((await call("PATCH", "/api/owner/memories/om_none", { expectedRevision: 1, text: "짧게" })).body.code).toBe("memory_not_found");
  // 바뀐 것이 없으면 판도 그대로고 알리지 않는다.
  expect((await call("PATCH", path, { expectedRevision: 2, text })).body.memory.revision).toBe(2);
  expect(takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))).toBeNull();
});

test("지우기: 글과 인용, 앞 글의 표시까지 비운다. 두 번 지워도 되고, 지운 것은 고칠 수 없다", async () => {
  const t = await secretaryOn(), call = await api(t), path = "/api/owner/memories/om_demo1";
  fill(t);
  const post = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body: "기억해 둘게요" });
  t.store.setMessageOwnerMemory([post.id], shapes.marks[0] as MessageOwnerMemory);
  const seen = async () => (await call("GET", `/api/messages/${post.id}`)).body.ownerMemory;
  expect(await seen()).toEqual(shapes.marks[0]);
  for (let n = 0; n < 2; n++) expect(await call("DELETE", path)).toMatchObject({ status: 200, body: { memory: { id: "om_demo1", text: "", quote: "" } } });
  expect(await seen()).toEqual({ ...shapes.marks[2], id: "om_demo1" });
  expect((await call("GET", "/api/owner/memories")).body.memories).toHaveLength(1);
  expect((await call("PATCH", path, { expectedRevision: 2, text: "짧게" })).status).toBe(404);
  expect((await call("DELETE", "/api/owner/memories/om_none")).status).toBe(404);
});

test("글의 표시: 공용 사례와 같고, 모르는 값은 싣지 않는다", () => {
  const t = setup(), message = t.store.createMessage({ projectId: t.project.id, who: "비서", kind: "답변", body: "네" });
  expect(t.store.requireMessage(message.id)).not.toHaveProperty("ownerMemory");
  for (const mark of shapes.marks as MessageOwnerMemory[]) { t.store.setMessageOwnerMemory([message.id], mark); expect(t.store.requireMessage(message.id).ownerMemory).toEqual(mark); }
  t.store.setMessageOwnerMemory([message.id], { id: "om_x", change: "removed", text: "남은 글" });
  expect(t.store.requireMessage(message.id).ownerMemory).toEqual({ id: "om_x", change: "removed" });
  for (const raw of ["{", "[]", '{"id":"om_x","change":"moved","text":"x"}', '{"id":"om_x","change":"added"}', '{"change":"removed"}']) {
    t.store.db.query("UPDATE messages SET owner_memory_json = ? WHERE id = ?").run(raw, message.id);
    expect(t.store.requireMessage(message.id)).not.toHaveProperty("ownerMemory");
  }
});
