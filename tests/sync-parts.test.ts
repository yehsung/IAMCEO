// 0.3.5: GET /api/sync 에서 바뀐 칸만 보내기(server/sync-parts.ts). 앱이 하는 일(가진 칸과 합치기)을 그대로 흉내 내,
// 합친 결과가 언제나 전체 답과 같은지 본다. 머리글이 없는 앱(출시된 앱)의 답은 글자까지 예전과 같아야 한다.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { Store } from "../server/store.ts";
import { buildSyncParts, readSyncMarks, SYNC_PARTS_HEADER, syncMark, writeSyncParts } from "../server/sync-parts.ts";

const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const CODE = "sync-parts-code";
type Json = Record<string, any>;

async function server(home = mkdtempSync(join(tmpdir(), "iamceo-sync-parts-")), keep = false) {
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env);
  const bus = new Bus();
  const store = new Store(openDb(config.dbPath), bus);
  const orch = new Proxy({ cliCommand: () => "fixture-cli", engineStatus: () => null }, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      return () => { throw new Error(`Unexpected orchestrator call: ${String(key)}`); };
    },
  }) as unknown as OrchestratorApi;
  let running = await startServer({ config, store, bus, orch });
  while (running.port === 7878) { await running.stop(); running = await startServer({ config, store, bus, orch }); }
  const stop = async () => { await Bun.sleep(0); await running.stop(); store.db.close(); };
  if (!keep) closers.push(async () => { await stop(); rmSync(home, { recursive: true }); });
  const raw = async (projectId: string | null, header?: string) => {
    const response = await fetch(`http://127.0.0.1:${running.port}/api/sync?${projectId ? `projectId=${projectId}&` : ""}lite=1&window=1`,
      { headers: { Authorization: `Bearer ${CODE}`, ...(header === undefined ? {} : { [SYNC_PARTS_HEADER]: header }) } });
    expect(response.status).toBe(200);
    return response.text();
  };
  const full = async (projectId: string | null): Promise<Json> => JSON.parse(await raw(projectId));
  const get = async (path: string): Promise<Json> => (await fetch(`http://127.0.0.1:${running.port}${path}`, { headers: { Authorization: `Bearer ${CODE}` } })).json() as Promise<Json>;
  return { home, store, bus, raw, full, get, stop };
}

const header = (base: Json | null) => "1" + (base ? " " + Object.entries(base.parts.marks).map(([name, mark]) => `${name}=${mark}`).join(",") : "");

/** 앱의 합치기(SyncSnapshot.init)와 같은 규칙. */
function merge(base: Json | null, text: string): Json {
  const reply = JSON.parse(text) as Json;
  const result: Json = { ...reply, state: reply.state && { ...reply.state } };
  for (const name of Object.keys(reply.parts.marks)) {
    const [group, key] = name.startsWith("state.") ? ["state", name.slice(6)] : [null, name];
    const sent = group ? reply.state : reply;
    if (reply.parts.same.includes(name)) {
      expect(key in sent).toBe(false);
      expect(base!.parts.marks[name]).toBe(reply.parts.marks[name]);
      if (group) result.state[key] = base!.state[key]; else result[key] = base![key];
    } else expect(key in sent).toBe(true);
  }
  return result;
}
const withoutParts = ({ parts: _parts, ...rest }: Json): Json => rest;

function seed(store: Store) {
  const project = store.createProject({ name: "앱", cwd: "/private/tmp/iamceo-sync-parts" });
  const member = store.createMember({ projectId: project.id, handle: "screen", name: "화면", kind: "worker" });
  store.createFile({ projectId: project.id, title: "보고서", body: "본문 ".repeat(2000), summary: "요약" });
  store.createTodo({ projectId: project.id, title: "할 일" });
  store.upsertWork({ projectId: project.id, sec: "doing", title: "진행" });
  return { project, member };
}

describe("바뀐 칸만 받기", () => {
  test("머리글이 없거나 읽지 못하면 예전 답이고, 기능 표시로 알린다", async () => {
    const { store, raw, get } = await server();
    const { project } = seed(store);
    const legacy = await raw(project.id);
    expect(JSON.parse(legacy)).not.toHaveProperty("parts");
    expect(Object.keys(JSON.parse(legacy))).toEqual(["apiOutage", "protocol", "requestedProjectId", "projectStatus", "bootstrap", "state", "revisions", "cursor"]);
    for (const bad of ["2", "", "1 a=b c=d", "x", "1 " + "state.files=".padEnd(5000, "a")]) expect(await raw(project.id, bad)).toBe(legacy);
    expect((await get("/api/capabilities")).capabilities.syncParts).toBe(true);
  });

  test("처음에는 전체를 지문과 함께 주고, 직원만 바뀌면 직원 칸(과 함께 바뀐 작은 칸)만 준다", async () => {
    const { store, raw, full } = await server();
    const { project, member } = seed(store);
    const first = merge(null, await raw(project.id, header(null)));
    expect(first.parts.same).toEqual([]);
    expect(withoutParts(first)).toEqual(await full(project.id));
    // 바뀐 것이 없으면 칸을 하나도 싣지 않는다.
    const quiet = await raw(project.id, header(first));
    expect(JSON.parse(quiet).parts.same.sort()).toEqual(Object.keys(first.parts.marks).sort());
    expect(JSON.parse(quiet).state).toEqual({});
    expect(withoutParts(merge(first, quiet))).toEqual(await full(project.id));

    store.patchMember(member.id, { status: "working" });
    const text = await raw(project.id, header(first));
    const reply = JSON.parse(text);
    expect(Object.keys(reply.state)).toEqual(["members"]);
    for (const name of ["state.files", "state.messages", "state.todos", "state.work", "state.decisions"]) expect(reply.parts.same).toContain(name);
    const second = merge(first, text);
    expect(second.state.members.find((m: Json) => m.id === member.id).status).toBe("working");
    expect(withoutParts(second)).toEqual(await full(project.id));
    expect(text.length).toBeLessThan((await raw(project.id)).length);
  });

  test("칸마다: 무엇을 바꾸어도 가진 칸과 합친 답이 전체 답과 같다(순서가 뒤바뀐 답을 바탕으로 물어도)", async () => {
    const { store, raw, full } = await server();
    const { project, member } = seed(store);
    const changes: [string, () => void][] = [
      ["state.todos", () => { store.createTodo({ projectId: project.id, title: "새 할 일" }); }],
      ["state.work", () => { store.upsertWork({ projectId: project.id, sec: "next", title: "다음" }); }],
      ["state.files", () => { store.createFile({ projectId: project.id, title: "새 자료", body: "가" }); }],
      ["state.messages", () => { store.createMessage({ projectId: project.id, memberId: member.id, who: "화면", kind: "알림", body: "소식" }); }],
      ["state.members", () => { store.patchMember(member.id, { status: "idle", role: "정리" }); }],
      ["state.project", () => { store.patchProject(project.id, { name: "앱 2" }); }],
    ];
    const seen = [merge(null, await raw(project.id, header(null)))];
    for (const [name, change] of changes) {
      change();
      const expected = await full(project.id);
      // 바로 앞 것뿐 아니라 그동안 받은 어떤 것을 바탕으로 물어도 지금 상태가 된다(늦게 온 답이 바탕이 되어도 옛 값이 남지 않는다).
      for (const base of [...seen]) {
        const text = await raw(project.id, header(base));
        expect(JSON.parse(text).parts.same).not.toContain(name);
        expect(withoutParts(merge(base, text))).toEqual(expected);
      }
      seen.push(merge(seen.at(-1)!, await raw(project.id, header(seen.at(-1)!))));
    }
    // 바뀌었다가 같은 글자로 돌아온 칸은 다시 '같은 칸'이다.
    expect(new Set(seen.map(s => s.parts.marks["state.files"])).size).toBe(2);
  });

  test("다른 프로젝트의 지문이나 엉뚱한 지문을 보내면 그 칸을 모두 보낸다. 없는·보관한 프로젝트는 state 가 null 이다", async () => {
    const { store, raw, full } = await server();
    const { project } = seed(store);
    const other = store.createProject({ name: "다른 곳", cwd: "/private/tmp/iamceo-sync-parts-2" });
    store.createTodo({ projectId: other.id, title: "남의 할 일" });
    const base = merge(null, await raw(project.id, header(null)));
    const moved = merge(base, await raw(other.id, header(base)));
    expect(withoutParts(moved)).toEqual(await full(other.id));
    for (const name of ["state.project", "state.todos", "state.members"]) expect(moved.parts.same).not.toContain(name);
    const wrong = JSON.parse(await raw(project.id, `1 state.files=${"A".repeat(22)},state.unknown=${"B".repeat(22)},state.todos`));
    expect(wrong.parts.same).toEqual([]);
    expect(Object.keys(wrong.state)).toContain("files");
    store.db.query("UPDATE projects SET archived = 1 WHERE id = ?").run(project.id);
    store.createTodo({ projectId: other.id, title: "순번을 올린다" });
    const archived = merge(base, await raw(project.id, header(base)));
    expect(archived).toMatchObject({ projectStatus: "archived", state: null });
    expect(withoutParts(archived)).toEqual(await full(project.id));
    expect(withoutParts(merge(null, await raw(null, header(null))))).toEqual(await full(null));
  });

  test("서버를 다시 켜 순번이 새로 시작해도 같은 글자만 '같은 칸'이다", async () => {
    const first = await server(undefined, true);
    const { project, member } = seed(first.store);
    const base = merge(null, await first.raw(project.id, header(null)));
    first.store.patchMember(member.id, { role: "끊긴 사이 바뀐 일" });
    await first.stop();
    const second = await server(first.home);
    const text = await second.raw(project.id, header(base));
    const reply = JSON.parse(text);
    expect(reply.cursor.epoch).not.toBe(base.cursor.epoch);
    expect(reply.parts.same).toContain("state.files");
    expect(reply.parts.same).not.toContain("state.members");
    expect(withoutParts(merge(base, text))).toEqual(await second.full(project.id));
  });
});

test("지문은 보내는 글자에서 만든다: 칸 안에 처음 보는 값이 생겨도, 처음 보는 칸이 생겨도 빠지지 않는다", () => {
  const body = (state: object) => ({ protocol: 2, requestedProjectId: "p", projectStatus: "ok", bootstrap: { projects: [] }, revisions: { settings: 1, members: {}, todos: {} }, cursor: { epoch: "e", seq: 1 }, state }) as never;
  const before = buildSyncParts(body({ members: [{ id: "m" }], notices: undefined }));
  const marks = readSyncMarks(header({ parts: JSON.parse(writeSyncParts(before, new Map())).parts }))!;
  expect([...before.state!.keys()]).toEqual(["members"]);
  expect(before.state!.get("members")!.mark).toBe(syncMark('[{"id":"m"}]'));
  const after = JSON.parse(writeSyncParts(buildSyncParts(body({ members: [{ id: "m", brandNew: true }], brandNewPart: 3 })), marks));
  expect(after.state).toEqual({ members: [{ id: "m", brandNew: true }], brandNewPart: 3 });
  expect(after.parts.same.sort()).toEqual(["bootstrap", "revisions"]);
});
