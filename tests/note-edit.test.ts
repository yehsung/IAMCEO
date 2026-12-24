// 0.4.0 앱에서 알아 둘 것 고치기: 길이·비밀 값·먼저 고친 것이 있을 때, 고친 뒤 비서가 찾는 모양. 시험 글은 지어낸 것이다.
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { turnChange } from "../server/owner-memory.ts";
import { NOTE_TEXT_MAX } from "../server/project-notes.ts";
import { httpApi, secretaryOn } from "./secretary-fixture.ts";
import { capabilities } from "./fixtures/capabilities.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; ready.projectMemory = true; });

async function world() {
  const t = await secretaryOn(), request = await httpApi(t), base = `/api/projects/${t.project.id}/notes`;
  const call = async (method: string, path: string, body?: unknown) => { const r = await request(method, path, body); return { status: r.status, body: await r.json() as any }; };
  const use = async (args: Record<string, unknown>) => JSON.parse((await t.call(t.secretary, "remember", args)).text);
  const said = (body: string) => t.store.createMessage({ projectId: t.project.id, who: "대표", kind: "지시", mine: true, body });
  const note = async (body: string, text: string, more: Record<string, unknown> = {}) => (await use({ action: "add", about: "project", text, source_message_id: said(body).id, user_quote: body, ...more })).memory.id as string;
  const recall = async (args: Record<string, unknown>) => (await t.call(t.secretary, "recall", args)).text;
  const notices = () => t.store.listPending(t.secretary.id).filter(d => d.text.includes("알아 둘 것을 고치거나 지웠습니다"));
  return { ...t, call, base, use, said, note, recall, notices };
}

test("그 줄을 고치고 판을 올린다. 처음 한 말은 남지만 비서에게는 고친 글이 맞다고 알린다", async () => {
  const t = await world(), id = await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장", { words: "프린트 업체" });
  const { status, body } = await t.call("PATCH", `${t.base}/${id}`, { expectedRevision: 1, text: " 인쇄소 담당자는  박 대리 " });
  expect(status).toBe(200);
  expect(body.note).toMatchObject({ id, text: "인쇄소 담당자는 박 대리", quote: "인쇄소 담당자는 김 과장이야. 기억해 줘", revision: 2, editedByOwner: true });
  expect((await t.call("GET", t.base)).body.notes).toEqual([body.note]);
  // 찾을 말은 그대로라 비슷한 말로도 나온다.
  const found = await t.recall({ words: ["프린트"] });
  expect(found).toContain("인쇄소 담당자는 박 대리");
  // 열지 않아도 어느 쪽이 지금 것인지 안다.
  expect(found).toMatch(/\[알아 둘 것, .*에 대표가 고침\]/);
  expect((await t.recall({ words: ["김 과장"] })).split("\n").find(line => line.includes("[대표 말]"))).toContain("(이 말로 적은 알아 둘 것은 뒤에 고침. 지금은 '인쇄소 담당자는 박 대리')");
  const opened = await t.recall({ open: /k[0-9a-f]{8}/.exec(found)![0] });
  expect(opened).toContain("대표가 앱에서 이 글로 직접 고쳤다");
  expect(opened).not.toContain("대표 원문");
  // 바뀐 것이 없으면 판도 그대로다.
  expect((await t.call("PATCH", `${t.base}/${id}`, { expectedRevision: 2, text: "인쇄소 담당자는 박 대리" })).body.note.revision).toBe(2);
});

test("앱에서 고치거나 지우면 비서에게 깨우지 않는 알림이 한 번만 가고, 바뀐 말은 싣지 않는다", async () => {
  const t = await world(), a = await t.note("창고 사다리는 경비실에 있어. 기억해 줘", "창고 사다리는 경비실에 있다"), b = await t.note("명함은 500장씩 찍어. 적어 둬", "명함은 500장씩 찍는다");
  await t.call("PATCH", `${t.base}/${a}`, { expectedRevision: 1, text: "창고 사다리는 안내 데스크에 있다" });
  await t.call("DELETE", `${t.base}/${b}`);
  await t.call("DELETE", `${t.base}/${b}`);
  expect(t.notices()).toHaveLength(1);
  expect(t.notices()[0]).toMatchObject({ wake: false });
  expect(t.notices()[0]!.text).not.toMatch(/사다리|명함/);
  // 앱에서 고친 것은 비서가 이 턴에 적은 것으로 치지 않는다.
  expect(turnChange(t.store, t.project.id, new Date(Date.now() - 60_000).toISOString())).toBeNull();
});

test("먼저 고친 것이 있으면 409 에 지금 줄이 온다. 비서가 새 줄로 바꿨으면 새 줄이다", async () => {
  const t = await world(), id = await t.note("납품은 매주 화요일이야. 기억해 줘", "납품은 매주 화요일");
  await t.call("PATCH", `${t.base}/${id}`, { expectedRevision: 1, text: "납품은 매주 수요일" });
  const late = await t.call("PATCH", `${t.base}/${id}`, { expectedRevision: 1, text: "납품은 매주 목요일" });
  expect(late).toMatchObject({ status: 409, body: { code: "memory_changed", note: { id, text: "납품은 매주 수요일", revision: 2 } } });
  const body = "납품은 이제 금요일이야. 기억해 줘", next = (await t.use({ action: "update", about: "project", memory_id: id, text: "납품은 금요일", source_message_id: t.said(body).id, user_quote: body })).memory.id;
  expect(await t.call("PATCH", `${t.base}/${id}`, { expectedRevision: 2, text: "납품은 매주 목요일" })).toMatchObject({ status: 409, body: { code: "memory_changed", note: { id: next, text: "납품은 금요일", revision: 1 } } });
  // 옛 줄을 지우려 해도 새 줄이 있다고 알리고 아무것도 지우지 않는다.
  expect(await t.call("DELETE", `${t.base}/${id}`)).toMatchObject({ status: 409, body: { code: "memory_changed", note: { id: next, text: "납품은 금요일" } } });
  expect((await t.call("GET", t.base)).body.notes).toMatchObject([{ id: next }]);
  // 옛 줄을 열면 새것이 무엇인지 안다. 새 줄에는 고친 표시가 없다.
  expect((await t.call("GET", `${t.base}/${id}`)).body.note).toMatchObject({ replacedBy: next });
  expect((await t.call("GET", `${t.base}/${next}`)).body.note).not.toHaveProperty("editedByOwner");
  expect((await t.call("GET", `${t.base}/${next}`)).body.note).not.toHaveProperty("replacedBy");
});

test("너무 긴 글, 비밀 값, 없는 줄, 다른 프로젝트의 줄, 꺼진 서버는 고치지 않는다", async () => {
  const t = await world(), id = await t.note("행사장은 3층이야. 기억해 줘", "행사장은 3층"), path = `${t.base}/${id}`, other = t.store.createProject({ name: "둘째 시범", cwd: t.work });
  const code = async (url: string, text: string, expectedRevision = 1) => (await t.call("PATCH", url, { expectedRevision, text })).body.code;
  expect(await code(path, "가".repeat(NOTE_TEXT_MAX + 1))).toBe("note_too_long");
  expect((await t.call("PATCH", path, { expectedRevision: 1, text: "가".repeat(NOTE_TEXT_MAX) })).status).toBe(200);
  expect(await code(path, "비밀번호는 qwer1234!", 2)).toBe("memory_secret");
  expect((await t.call("PATCH", path, { expectedRevision: 2, text: "  " })).status).toBe(400);
  expect(await code(`${t.base}/pn_none`, "없는 줄")).toBe("memory_not_found");
  expect(await code(`/api/projects/${other.id}/notes/${id}`, "남의 줄")).toBe("memory_not_found");
  await t.call("DELETE", path);
  expect(await code(path, "지운 줄", 3)).toBe("memory_not_found");
  ready.projectMemory = false;
  expect(await code(path, "꺼진 서버")).toBe("note_edit_off");
});
