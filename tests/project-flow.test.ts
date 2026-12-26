// 0.4.0 1-3~1-5: 프로젝트마다 고르는 새 기능과 빌드 줄 설정. 기능이 없는 서버(V040_READY 가 꺼진 것)에서는 켜도 응답·도구가 그대로다.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { listAgentTools, withFlowArgs, withoutFlowArgs } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { buildQueueSetting, flowOn, flowRoles, FlowRefused, projectFlowField, projectFlows, saveBuildQueueSetting, savedFlow, setBuildQueueDefault, V040_READY, v040Capabilities } from "../server/project-flow.ts";
import { flowPartsText, renderRole } from "../server/roles.ts";
import { Store } from "../server/store.ts";
import { withoutNewFeatures } from "./fixtures/capabilities.ts";
import { removeTree } from "./preload-tmp.ts";

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const ALL = Object.fromEntries(Object.keys(V040_READY).map(key => [key, true])) as Record<keyof typeof V040_READY, boolean>;
const NONE = Object.fromEntries(Object.keys(V040_READY).map(key => [key, false])) as typeof ALL;
const OFF = { interject: false, provisional: false, provisionalWaitMinutes: 30, checkpoints: false, github: false, programs: false,
  briefing: false, briefingTime: "10:00", suggestions: false };

function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-flow-")));
  closers.push(() => removeTree(cwd));
  const db = openDb(":memory:"); closers.push(() => db.close());
  const bus = new Bus(), store = new Store(db, bus);
  store.worktreeWritable = () => true;
  const project = store.createProject({ name: "예시", cwd });
  const raw = (key: string) => store.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
  const put = (key: string, value: string) => store.db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, value);
  const worktrees = (enabled: boolean) => store.setWorktreeAuto(project.id, { ok: enabled, code: enabled ? null : "worktree_not_git", base: "main", at: 1 });
  return { cwd, db, bus, store, project, raw, put, worktrees };
}

describe("처음 값과 저장", () => {
  test("고르지 않은 칸은 비서 모드와 작업본을 따른다. 고른 칸만 저장하고, 직접 켠 것은 비서 모드를 꺼도 남는다", async () => {
    const f = fixture(), id = f.project.id, flows = projectFlows(f.store);
    expect(flows.get(id)).toEqual(OFF);
    f.worktrees(true);
    expect(flows.get(id)).toEqual({ ...OFF, checkpoints: true, programs: true });
    f.worktrees(false);
    f.store.setSecretaryMode(id, { enabled: true });
    expect(flows.get(id)).toEqual({ ...OFF, interject: true, checkpoints: true, programs: true, briefing: true, suggestions: true });
    expect(f.raw("projectFlow")).toBeNull();

    await flows.set(id, { interject: true, programs: false, provisionalWaitMinutes: 45 });
    expect(JSON.parse(f.raw("projectFlow")!)).toEqual({ [id]: { interject: true, programs: false, provisionalWaitMinutes: 45 } });
    f.store.setSecretaryMode(id, { enabled: false });
    expect(flows.get(id)).toEqual({ ...OFF, interject: true, provisionalWaitMinutes: 45 });
    // 다른 프로젝트에는 번지지 않는다.
    const other = f.store.createProject({ name: "다른 예시", cwd: f.cwd });
    expect(flows.get(other.id)).toEqual(OFF);
  });

  test("먼저 말 걸기는 비서 모드에서만 듣는다. 끄고 고른 값은 비서 모드를 껐다 켜도 남고, 틀린 시각은 처음 값(오전 10시)이다", async () => {
    const f = fixture(), id = f.project.id, flows = projectFlows(f.store), first = () => { const { briefing, briefingTime, suggestions } = flows.get(id); return [briefing, briefingTime, suggestions]; };
    await flows.set(id, { briefing: true, briefingTime: "08:30", suggestions: true });
    expect(first()).toEqual([false, "08:30", false]);
    f.store.setSecretaryMode(id, { enabled: true });
    expect(first()).toEqual([true, "08:30", true]);
    await flows.set(id, { suggestions: false });
    f.store.setSecretaryMode(id, { enabled: false });
    f.store.setSecretaryMode(id, { enabled: true });
    expect(first()).toEqual([true, "08:30", false]);
    for (const bad of ["24:00", "8:30", "", 830, null]) {
      f.put("projectFlow", JSON.stringify({ [id]: { briefingTime: bad } }));
      expect(first()).toEqual([true, "10:00", true]);
    }
  });

  test("깨진 글과 모르는 값은 처음 값으로 읽고, 다시 저장하면 바로잡힌다", async () => {
    const f = fixture(), id = f.project.id;
    for (const broken of ["{", "[]", "null", "3", JSON.stringify({ [id]: "x" }), JSON.stringify({ [id]: { interject: "yes", provisional: 1, provisionalWaitMinutes: 5, programs: null, githubRepo: "a/b" } })]) {
      f.put("projectFlow", broken);
      expect(savedFlow(f.store, id)).toEqual(OFF);
    }
    await projectFlows(f.store).set(id, { provisional: true });
    expect(savedFlow(f.store, id).provisional).toBe(true);
    for (const broken of ["{", "[]", JSON.stringify({ enabled: "yes", slots: 9 })]) {
      f.put("buildQueue", broken);
      expect(buildQueueSetting(f.store)).toEqual({ enabled: false, slots: 1, auto: true });
    }
  });

  test("본사는 저장된 값이 있어도 모두 false 이고 켤 수 없다", async () => {
    const f = fixture(), hq = f.store.requireProject("hq");
    f.put("projectFlow", JSON.stringify({ [hq.id]: { interject: true, programs: true } }));
    expect(savedFlow(f.store, hq.id)).toEqual(OFF);
    await expect(projectFlows(f.store).set(hq.id, { programs: true })).rejects.toMatchObject({ code: "flow_hq_unsupported" });
  });

  test("github 는 검사를 지나야 켜지고 저장소는 서버가 적는다. 끄면 지운다", async () => {
    const f = fixture(), id = f.project.id, flows = projectFlows(f.store);
    await expect(flows.set(id, { github: true })).rejects.toBeInstanceOf(FlowRefused);
    flows.checkGitHub = async () => { throw new FlowRefused("github_not_ready", "로그인이 필요합니다"); };
    await expect(flows.set(id, { github: true, programs: true })).rejects.toThrow("로그인이 필요합니다");
    expect(f.raw("projectFlow")).toBeNull();
    let checks = 0;
    flows.checkGitHub = async () => { checks++; return "someone/example"; };
    expect(await flows.set(id, { github: true })).toMatchObject({ github: true, githubRepo: "someone/example" });
    await flows.set(id, { github: true });
    expect(checks).toBe(1);
    expect(await flows.set(id, { github: false })).toEqual(OFF);
    expect(f.raw("projectFlow")).not.toContain("someone");
  });

  test("바뀌었을 때만 화면과 듣는 쪽에 알린다. 듣는 쪽 하나가 실패해도 저장과 나머지는 그대로다", async () => {
    const f = fixture(), id = f.project.id, flows = projectFlows(f.store), events: string[] = [], seen: string[] = [];
    f.bus.subscribe(event => { if (event.type === "project") events.push(event.project.id); });
    flows.onChange(() => { throw new Error("고장"); });
    flows.onChange((projectId, before, after) => { seen.push(`${projectId === id} ${before.programs} ${after.programs}`); });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await flows.set(id, { programs: true });
      await flows.set(id, { programs: true });
      await flows.set(id, {});
    } finally { warn.mockRestore(); }
    expect(seen).toEqual(["true false true"]);
    expect(events).toHaveLength(1);
  });

  test("프로젝트를 지우면 그 줄도 지워진다", async () => {
    const f = fixture(), keep = f.store.createProject({ name: "남는 예시", cwd: f.cwd }), flows = projectFlows(f.store);
    await flows.set(f.project.id, { programs: true });
    await flows.set(keep.id, { programs: true });
    f.store.patchProject(f.project.id, { archived: true });
    f.store.deleteArchivedProject(f.project.id);
    expect(JSON.parse(f.raw("projectFlow")!)).toEqual({ [keep.id]: { programs: true } });
  });
});

describe("기능이 되기 전과 뒤", () => {
  test("안 되는 기능은 켜 두어도 듣지 않고 Project 응답도 그대로다", () => withoutNewFeatures(async () => {
    const f = fixture(), id = f.project.id;
    f.store.setSecretaryMode(id, { enabled: true });
    await projectFlows(f.store).set(id, { programs: true, provisional: true });
    expect(f.store.requireProject(id)).not.toHaveProperty("flow");
    for (const feature of ["interject", "provisional", "checkpoints", "github", "programs"] as const) expect(flowOn(f.store, id, feature)).toBe(false);
    expect(v040Capabilities(f.store.db)).toEqual({ ...NONE, ownerAddress: true });
  }));

  // 기록 찾기 둘은 실제 AI 로 재기를 통과한 뒤 켠다.
  test("이 판은 기록 찾기 말고는 모든 기능이 된다", () => { expect(V040_READY).toEqual({ ...ALL, recall: true, projectMemory: true }); });

  test("되는 기능만 듣고, 하나라도 켜진 프로젝트에만 싣는다", () => {
    const f = fixture(), id = f.project.id;
    expect(projectFlowField(f.store, id, ALL)).toEqual({});
    f.store.setSecretaryMode(id, { enabled: true });
    expect(projectFlowField(f.store, id, ALL).flow).toEqual({ ...OFF, interject: true, checkpoints: true, programs: true, briefing: true, suggestions: true });
    expect(projectFlowField(f.store, id, { ...NONE, programs: true }).flow).toEqual({ ...OFF, programs: true });
    expect(projectFlowField(f.store, id, { ...NONE, github: true })).toEqual({});
    expect(flowOn(f.store, id, "programs", ALL)).toBe(true);
    expect(flowOn(f.store, id, "provisional", ALL)).toBe(false);
  });

  test("능력 값은 그 표와 칸이 있을 때만 true 다", () => {
    const f = fixture();
    expect(v040Capabilities(f.db, ALL)).toEqual(ALL);
    f.db.exec("DROP TABLE server_cards; DROP TABLE member_runs; ALTER TABLE decisions DROP COLUMN provisional_json");
    expect(v040Capabilities(f.db, ALL)).toEqual({ ...ALL, mergeCards: false, programs: false, provisionalDecisions: false });
  });
});

describe("도구와 지침의 자리", () => {
  const flags = (on: Partial<Record<"interject" | "provisional" | "github" | "programs", boolean>> = {}) => ({ interject: false, provisional: false, github: false, programs: false, ...on });
  const table = { interject: { assign: { shape: { amends: z.boolean().optional().describe("고침") }, describe: "고치는 말이면 amends." } }, provisional: { assign: { shape: { undo: z.string().max(5).optional() } } }, github: {}, programs: {} } as never;
  const base = { description: "맡긴다.", schema: z.strictObject({ to: z.string() }).superRefine((value, ctx) => { if (value.to === "me") ctx.addIssue({ code: "custom", message: "자기에게는 못 맡긴다" }); }), run: () => 1 };

  test("켜진 기능의 칸만 더하고 원래 검사(엄격함·superRefine)는 남는다. 꺼지면 받은 도구 그대로다", () => {
    expect(withFlowArgs(base, "assign", flags(), table)).toBe(base);
    expect(withFlowArgs(base, "other", flags({ interject: true }), table)).toBe(base);
    const both = withFlowArgs(base, "assign", flags({ interject: true, provisional: true }), table);
    expect(both.description).toBe("맡긴다. 고치는 말이면 amends.");
    expect(both.run).toBe(base.run);
    expect(both.schema.safeParse({ to: "a", amends: true, undo: "지움" }).data as unknown).toEqual({ to: "a", amends: true, undo: "지움" });
    for (const bad of [{ to: "me" }, { to: "a", undo: "너무 긴 글" }, { to: "a", other: 1 }]) expect(both.schema.safeParse(bad).success).toBe(false);
    expect(withFlowArgs(base, "assign", flags({ provisional: true }), table).schema.safeParse({ to: "a", amends: true }).success).toBe(false);
  });

  test("깃발을 끈 뒤 옛 모양으로 오면 그 칸만 뗀다", () => {
    const args = { to: "a", amends: true, undo: "x", other: 1 };
    expect(withoutFlowArgs("assign", flags({ provisional: true }), args, table)).toEqual({ to: "a", undo: "x", other: 1 });
    expect(withoutFlowArgs("assign", flags({ interject: true, provisional: true }), args, table)).toBe(args);
    expect(withoutFlowArgs("other", flags(), args, table)).toBe(args);
  });

  test("안 되는 기능은 설정을 켜도 도구와 지침이 글자까지 그대로다", () => withoutNewFeatures(async () => {
    const f = fixture(), id = f.project.id;
    f.store.setSecretaryMode(id, { enabled: true });
    f.worktrees(true);
    const members = (["conductor", "worker", "secretary"] as const).map(kind => f.store.createMember({ projectId: id, handle: kind, name: kind, kind }));
    const tools = () => JSON.stringify(members.map(member => listAgentTools(member, { store: f.store })));
    const before = tools();
    await projectFlows(f.store).set(id, { provisional: true, programs: false, interject: false });
    expect(tools()).toBe(before);
    await projectFlows(f.store).set(id, { programs: true, interject: true });
    expect(tools()).toBe(before);
    expect(flowRoles(f.store, id)).toEqual({});
    expect(flowRoles(f.store, id, ALL)).toEqual({ FLOW: { interject: true, provisional: true, programs: true, macFlow: true } });
    const vars = { PROJECT: "예시", NAME: "이름", ROLE: "", CONDUCTOR: "총괄" };
    for (const kind of ["conductor", "pm", "worker", "secretary", "root"] as const) expect(renderRole(kind, { ...vars, FLOW: { interject: true, provisional: false } })).toBe(renderRole(kind, vars));
    // provisional 조각도 채워졌다(S2). 총괄·PM·팀장에게만 한 덩어리가 더 붙고, 비서와 뿌리 지침은 켜도 그대로다.
    for (const kind of ["secretary", "root"] as const) expect(renderRole(kind, { ...vars, FLOW: { provisional: true } })).toBe(renderRole(kind, vars));
    for (const kind of ["conductor", "pm", "worker"] as const) expect(renderRole(kind, { ...vars, FLOW: { provisional: true } })).toContain("## 추천안으로 먼저 하기");
    // programs·github 조각은 채워졌다(S9·S7). 받는 역할(팀장 / 총괄·PM) 말고는 켜도 그대로이고, 끈 프로젝트에서는 모두 그대로다(위 flowRoles 가 {} 인 것과 함께).
    for (const kind of ["worker", "secretary", "root"] as const) expect(renderRole(kind, { ...vars, FLOW: { github: true } })).toBe(renderRole(kind, vars));
    for (const kind of ["conductor", "pm"] as const) expect(renderRole(kind, { ...vars, FLOW: { github: false } })).toBe(renderRole(kind, vars));
    for (const kind of ["conductor", "pm", "secretary", "root"] as const) expect(renderRole(kind, { ...vars, FLOW: { programs: true } })).toBe(renderRole(kind, vars));
    expect(renderRole("worker", { ...vars, FLOW: { programs: false } })).toBe(renderRole("worker", vars));
  }));

  test("조각은 켜진 기능 것만, 받는 역할에게만, 비어 있지 않을 때만 붙는다", () => {
    const parts = { interject: { text: "끼움\n", kinds: ["pm"] }, provisional: { text: "\n", kinds: ["pm", "worker"] }, programs: { text: "실행", kinds: ["worker"] }, github: { text: "올림", kinds: ["pm"] } } as const;
    expect(flowPartsText("pm", { interject: true, provisional: true, programs: true, github: true }, parts)).toBe("끼움\n\n올림");
    expect(flowPartsText("pm", { github: false }, parts)).toBe("");
    expect(flowPartsText("secretary", { interject: true, programs: true }, parts)).toBe("");
    expect(flowPartsText("worker", undefined, parts)).toBe("");
  });
});

describe("경로", () => {
  async function serve() {
    const f = fixture();
    const env = { IAMCEO_HOME: join(f.cwd, "home"), IAMCEO_PORT: "0" };
    updateConfigFile({ accessCode: "flow-code", hosts: ["127.0.0.1"] }, env);
    const orch = { cliCommand: () => "fixture-cli", engineStatus: () => null } as unknown as OrchestratorApi;
    const server = await startServer({ config: loadConfig(env), store: f.store, bus: f.bus, orch, detectHosts: () => [] });
    closers.push(() => server.stop());
    const call = async (path: string, method = "GET", body?: unknown, auth = true) => {
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { ...(auth ? { Authorization: `Bearer flow-code` } : {}), "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) as any : null };
    };
    return { ...f, call };
  }

  test("flow: 읽고 보낸 칸만 바꾼다. 모르는 칸·범위 밖·저장소 이름은 거절한다", async () => {
    const f = await serve(), path = `/api/projects/${f.project.id}/flow`;
    expect((await f.call(path, "GET", undefined, false)).status).toBe(401);
    const before = await f.call(path);
    expect(before).toMatchObject({ status: 200, body: { flow: OFF, project: { id: f.project.id } } });
    // 아무것도 켜지 않은 프로젝트의 응답에는 새 칸이 없다.
    expect(before.body.project).not.toHaveProperty("flow");
    expect(await f.call(path, "PUT", { provisional: true, provisionalWaitMinutes: 240 })).toMatchObject({ status: 200, body: { flow: { ...OFF, provisional: true, provisionalWaitMinutes: 240 } } });
    expect((await f.call(path)).body.flow.provisionalWaitMinutes).toBe(240);
    expect((await f.call(path)).body.project.flow).toEqual({ ...OFF, provisional: true, provisionalWaitMinutes: 240 });
    for (const bad of [{ provisionalWaitMinutes: 9 }, { provisionalWaitMinutes: 241 }, { provisionalWaitMinutes: 10.5 }, { githubRepo: "a/b" }, { other: true }, { programs: "yes" }]) {
      expect(await f.call(path, "PUT", bad)).toMatchObject({ status: 400, body: { code: "invalid_body" } });
    }
    expect(await f.call(path, "PUT", { github: true })).toMatchObject({ status: 409, body: { code: "github_not_ready" } });
    expect(await f.call("/api/projects/hq/flow", "PUT", { programs: true })).toMatchObject({ status: 400, body: { code: "flow_hq_unsupported" } });
    expect(await f.call("/api/projects/none/flow")).toMatchObject({ status: 404 });
    expect(await f.call(`${path}?x=1`)).toMatchObject({ status: 400, body: { code: "invalid_query" } });
    f.store.patchProject(f.project.id, { archived: true });
    expect(await f.call(path)).toMatchObject({ status: 404, body: { code: "project_not_found" } });
  });

  test("build-queue: 설정만 읽고 쓴다", async () => {
    const f = await serve(), path = "/api/build-queue";
    expect((await f.call(path, "GET", undefined, false)).status).toBe(401);
    expect(await f.call(path)).toEqual({ status: 200, body: { enabled: false, slots: 1, auto: true, running: [], waiting: [] } });
    expect((await f.call(path, "PUT", { enabled: true })).body).toEqual({ enabled: true, slots: 1, auto: true, running: [], waiting: [] });
    // 수를 고르면 자동이 풀린다(옛 앱은 auto 를 모른다). auto 칸은 늘 있어 앱이 '자동'을 아는 서버인지 안다.
    expect((await f.call(path, "PUT", { slots: 3 })).body).toMatchObject({ enabled: true, slots: 3, auto: false });
    expect((await f.call(path, "PUT", { auto: true })).body).toMatchObject({ enabled: true, slots: 1, auto: true });
    expect((await f.call(path, "PUT", { slots: 3 })).body).toMatchObject({ slots: 3, auto: false });
    for (const bad of [{ slots: 4 }, { slots: 0 }, { enabled: 1 }, { auto: "yes" }, { waiting: [] }]) expect(await f.call(path, "PUT", bad)).toMatchObject({ status: 400, body: { code: "invalid_body" } });
    expect(buildQueueSetting(f.store)).toEqual({ enabled: true, slots: 3 });
  });

  test("build-queue: 0.4.0 이 켜며 적은 1은 고른 수가 아니라 자동으로 읽고, 고른 적 없는 스위치는 처음 값을 따른다", () => {
    const f = fixture();
    f.put("buildQueue", JSON.stringify({ enabled: true, slots: 1 }));
    expect(buildQueueSetting(f.store)).toEqual({ enabled: true, slots: 1, auto: true });
    f.put("buildQueue", JSON.stringify({ enabled: true, slots: 2 }));
    expect(buildQueueSetting(f.store)).toEqual({ enabled: true, slots: 2 });
    f.put("buildQueue", JSON.stringify({}));
    setBuildQueueDefault(f.store, true);
    expect(buildQueueSetting(f.store).enabled).toBe(true);
    saveBuildQueueSetting(f.store, { enabled: false });
    expect(buildQueueSetting(f.store).enabled).toBe(false);
  });
});
