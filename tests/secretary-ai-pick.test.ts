// 0.4.0: 비서 AI 를 저절로 고르기와 비서의 기본 모델. 고른 적이 없는 프로젝트에서만 고르고, 대표가 고른 AI 는 바꾸지 않는다. 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliLogins } from "../server/cli-login.ts";
import type { ModelList } from "../server/models.ts";
import { pickSecretaryAi, secretaryDefaultModel } from "../server/secretary-ai.ts";
import { ApiError } from "../server/store.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { CliAccount, CliProvider, SecretaryAiState } from "../shared/types.ts";
import { httpApi, secretaryOn, started, until } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
type States = Record<CliProvider, SecretaryAiState>;
const states = (gemini: SecretaryAiState, claude: SecretaryAiState, codex: SecretaryAiState): States => ({ gemini, claude, codex });
const codeOf = async (run: () => Promise<unknown>) => { try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); } };

describe("고르는 차례", () => {
  const cases: [States, CliProvider | null][] = [
    [states("ready", "ready", "ready"), "gemini"],
    [states("unknown", "ready", "ready"), "gemini"],
    [states("not_installed", "ready", "ready"), "claude"],
    [states("login_needed", "ready", "ready"), "claude"],
    [states("login_needed", "login_needed", "ready"), "codex"],
    [states("not_installed", "unknown", "ready"), "codex"],
    [states("not_installed", "unknown", "not_installed"), "claude"],
    [states("not_installed", "login_needed", "not_installed"), null],
  ];
  test.each(cases)("%j → %s", async (given, cli) => {
    expect((await pickSecretaryAi(async one => given[one])).cli).toBe(cli);
  });

  test("Gemini 를 쓸 수 있으면 다른 AI 의 계정은 묻지 않는다", async () => {
    const asked: CliProvider[] = [];
    expect(await pickSecretaryAi(async cli => { asked.push(cli); return "ready"; })).toEqual({ cli: "gemini", states: { gemini: "ready" } });
    expect(asked).toEqual(["gemini"]);
  });

  test("CLI 의 상태: 깔려 있지 않음은 계정을 읽지 않고, 로그인·첫 설정이 남은 것과 모르는 것을 가른다", async () => {
    const read: string[] = [];
    let answer: Partial<CliAccount> = {}, slow = false;
    const logins = new CliLogins({ claudeBin: "/no/such/claude", codexBin: "/bin/sh", geminiBin: "/bin/sh", runDir: "/unused", readAccount: async (cli: string) => {
      read.push(cli);
      if (slow) await Bun.sleep(300);
      return { account: { cli, installed: true, loggedIn: true, email: null, organization: null, plan: null, method: null, checkedAt: "", ...answer } as CliAccount, identity: null };
    }, now: () => clock += 120_000 } as unknown as ConstructorParameters<typeof CliLogins>[0]);
    let clock = 0;
    try {
      expect(await logins.readiness("claude", 1000)).toBe("not_installed");
      expect(read).toEqual([]);
      slow = true;
      expect(await logins.readiness("codex", 20)).toBe("unknown");
      slow = false;
      expect(await logins.readiness("codex", 1000)).toBe("ready");
      answer = { loggedIn: false };
      expect(await logins.readiness("codex", 1000)).toBe("login_needed");
      answer = { loggedIn: null };
      expect(await logins.readiness("codex", 1000)).toBe("unknown");
      answer = { loggedIn: true, setupPending: true };
      expect(await logins.readiness("gemini", 1000)).toBe("login_needed");
    } finally { await logins.close?.(); }
  });

  test("새로 읽으라고 하면 1분 안이라도 방금 끝낸 로그인을 안다. 갓 시작했거나 아직 도는 읽기는 겹쳐 띄우지 않는다", async () => {
    let clock = 1_000_000, reads = 0, loggedIn = false, hold: Promise<void> | null = null;
    const logins = new CliLogins({ claudeBin: "/bin/sh", codexBin: "/no/such/codex", geminiBin: "/no/such/agy", runDir: "/unused", now: () => clock, readAccount: async (cli: string) => {
      reads++;
      const seen = loggedIn;
      await hold;
      return { account: { cli, installed: true, loggedIn: seen, email: null, organization: null, plan: null, method: null, checkedAt: "" } as CliAccount, identity: null };
    } } as unknown as ConstructorParameters<typeof CliLogins>[0]);
    try {
      expect(await logins.readiness("claude", 1000)).toBe("login_needed");
      expect(await logins.readiness("claude", 1000, true)).toBe("login_needed");
      expect(reads).toBe(1);
      loggedIn = true; clock += 30_000;
      expect(await logins.readiness("claude", 1000)).toBe("login_needed");
      expect(reads).toBe(1);
      expect(await logins.readiness("claude", 1000, true)).toBe("ready");
      expect(reads).toBe(2);
      const gate = Promise.withResolvers<void>();
      hold = gate.promise; clock += 30_000;
      const slow = logins.readiness("claude", 1000, true);
      clock += 5_000;
      const joined = logins.readiness("claude", 1000, true);
      gate.resolve();
      expect(await Promise.all([slow, joined])).toEqual(["ready", "ready"]);
      expect(reads).toBe(3);
    } finally { await logins.close?.(); }
  });
});

describe("비서를 처음 켤 때", () => {
  async function world(given: States) { const t = await started(); let now = given; t.orch.secretaryAiState = async cli => now[cli]; return { ...t, now: (next: States) => { now = next; } }; }

  test("Gemini 가 없으면 Claude 로 켜고, 무엇을 골랐는지 답에 싣는다. 그 뒤로는 고른 것이라 바꾸지 않는다", async () => {
    const t = await world(states("not_installed", "ready", "ready"));
    const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(result.ai).toEqual({ cli: "claude", states: states("not_installed", "ready", "ready") });
    expect(result.mode).toEqual({ enabled: true, cli: "claude" });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli: "claude" });
    t.now(states("ready", "login_needed", "ready"));
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    const again = await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(again.ai).toBeUndefined();
    expect(again.mode).toEqual({ enabled: true, cli: "claude" });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli: "claude" });
  });

  test("대표가 고른 AI 는 쓸 수 없어도 바꾸지 않는다: 저장된 것도, 켜면서 적은 것도", async () => {
    const t = await world(states("ready", "ready", "login_needed"));
    await t.orch.setSecretaryMode(t.project.id, { enabled: false, cli: "codex" });
    expect(await t.orch.secretaryAi(t.project.id)).toBeNull();
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode.cli).toBe("codex");
    const other = await world(states("login_needed", "ready", "ready"));
    const asked = await other.orch.setSecretaryMode(other.project.id, { enabled: true, cli: "gemini" });
    expect(asked).toMatchObject({ mode: { cli: "gemini" } });
    expect(asked.ai).toBeUndefined();
  });

  test("쓸 수 있는 AI 가 없으면 켜지 않고 무엇을 할지 알린다. 로그인한 뒤 다시 켜면 그때 고른다", async () => {
    const t = await world(states("not_installed", "login_needed", "not_installed"));
    for (const cli of [undefined, "gemini"] as const) expect(await codeOf(() => t.orch.setSecretaryMode(t.project.id, { enabled: true, ...(cli ? { cli } : {}) }))).toBe("secretary_no_ai");
    for (const word of ["AI 계정", "설치", "로그인"]) expect(ERROR_CODES.secretary_no_ai.ko).toContain(word);
    expect(t.store.getSecretary(t.project.id)).toBeNull();
    expect(t.store.secretaryModeSaved(t.project.id)).toBe(false);
    t.now(states("not_installed", "ready", "not_installed"));
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode.cli).toBe("claude");
  });

  test("띄우다 실패하면 고른 적이 없던 때로 돌아가고, 켠 적 없이 끄기만 한 것은 고른 것이 아니다", async () => {
    const t = await world(states("not_installed", "ready", "ready")), start = t.runner.start.bind(t.runner);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(t.store.secretaryModeSaved(t.project.id)).toBe(false);
    t.runner.start = async () => { throw new Error("띄우지 못함"); };
    expect(await codeOf(() => t.orch.setSecretaryMode(t.project.id, { enabled: true }))).not.toBeNull();
    expect(t.store.secretaryModeSaved(t.project.id)).toBe(false);
    expect(t.store.getSecretaryMode(t.project.id)).toEqual({ enabled: false, cli: "gemini" });
    t.runner.start = start;
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode.cli).toBe("claude");
  });

  test("API: 고른 적이 없으면 GET 이 고른 AI 와 근거를 주되 저장하지 않는다. 고른 뒤에는 ai 칸이 없다", async () => {
    const t = await world(states("login_needed", "not_installed", "ready")), api = await httpApi(t), path = `/api/projects/${t.project.id}/secretary`;
    const read = async () => await (await api("GET", path)).json();
    expect(await read()).toMatchObject({ mode: { enabled: false, cli: "codex" }, ai: { cli: "codex", states: { gemini: "login_needed", claude: "not_installed", codex: "ready" } } });
    expect(t.store.secretaryModeSaved(t.project.id)).toBe(false);
    t.now(states("login_needed", "not_installed", "login_needed"));
    expect(await read()).toMatchObject({ mode: { enabled: false, cli: "gemini" }, ai: { cli: null } });
    const refused = await api("PUT", path, { enabled: true, cli: "gemini" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "secretary_no_ai" });
    t.now(states("ready", "ready", "ready"));
    expect((await api("PUT", path, { enabled: true, cli: "claude" })).status).toBe(200);
    const after = await read();
    expect(after.mode).toEqual({ enabled: true, cli: "claude" });
    expect(after).not.toHaveProperty("ai");
  });

  test("로그인 확인이 늦어 모른 채 Gemini 를 보였어도, 켤 때 로그인되지 않은 것을 알면 다른 AI 를 고른다(앱은 이때 AI 를 비워 보낸다)", async () => {
    const t = await world(states("unknown", "ready", "ready")), api = await httpApi(t), path = `/api/projects/${t.project.id}/secretary`;
    expect(await (await api("GET", path)).json()).toMatchObject({ mode: { cli: "gemini" }, ai: { cli: "gemini", states: { gemini: "unknown" } } });
    t.now(states("login_needed", "ready", "ready"));
    expect(await (await api("PUT", path, { enabled: true })).json()).toMatchObject({ mode: { enabled: true, cli: "claude" }, ai: { cli: "claude" } });
  });

  test("API: 셋 다 못 쓰던 화면에서 로그인한 뒤 그대로 켜면(앱은 자리만 채운 AI 를 보내지 않는다) 로그인한 AI 로 켜고, 껐다 켜도 그 AI 다", async () => {
    const t = await world(states("not_installed", "login_needed", "not_installed")), api = await httpApi(t), path = `/api/projects/${t.project.id}/secretary`;
    expect(await (await api("GET", path)).json()).toMatchObject({ mode: { cli: "gemini" }, ai: { cli: null } });
    expect((await api("PUT", path, { enabled: true })).status).toBe(409);
    t.now(states("not_installed", "ready", "not_installed"));
    expect(await (await api("PUT", path, { enabled: true })).json()).toMatchObject({ mode: { enabled: true, cli: "claude" }, ai: { cli: "claude" } });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli: "claude" });
    await api("PUT", path, { enabled: false });
    expect(await (await api("PUT", path, { enabled: true })).json()).toMatchObject({ mode: { enabled: true, cli: "claude" } });
  });

  test("켤 때는 못 쓴다고 나온 AI 만 새로 한 번 더 읽는다. 화면을 여는 GET 은 담아 둔 값을 쓴다", async () => {
    const t = await started(), api = await httpApi(t), path = `/api/projects/${t.project.id}/secretary`, asked: string[] = [];
    // 담아 둔 값은 로그인 전이고, 새로 읽으면 Gemini 는 방금 로그인돼 있다.
    const old = states("login_needed", "ready", "login_needed");
    t.orch.secretaryAiState = async (cli, fresh) => { asked.push(`${cli}${fresh ? "!" : ""}`); return fresh && cli === "gemini" ? "ready" : old[cli]; };
    expect(await (await api("GET", path)).json()).toMatchObject({ mode: { cli: "claude" } });
    expect(asked.sort()).toEqual(["claude", "codex", "gemini"]);
    asked.length = 0;
    expect(await (await api("PUT", path, { enabled: true })).json()).toMatchObject({ mode: { enabled: true, cli: "gemini" } });
    expect(asked).toEqual(["gemini", "gemini!"]);
  });

  test("새로 읽어도 셋 다 못 쓰면 거절하고, AI 마다 두 번까지만 묻는다", async () => {
    const t = await started(), asked: string[] = [];
    t.orch.secretaryAiState = async (cli, fresh) => { asked.push(`${cli}${fresh ? "!" : ""}`); return "login_needed"; };
    expect(await codeOf(() => t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "gemini" }))).toBe("secretary_no_ai");
    expect(asked.sort()).toEqual(["claude", "claude!", "codex", "codex!", "gemini", "gemini!"]);
  });

  test("팀원 화면에서 바꾼 비서의 AI 는 설정에도 남아, 껐다 켜도 옛 AI 로 돌아가지 않는다", async () => {
    const t = await secretaryOn({ secretaryAlways: false, cli: "gemini" }), api = await httpApi(t), path = `/api/projects/${t.project.id}/secretary`;
    await until(() => !t.runner.isBusy(t.secretary.id), "비서 쉼");
    expect((await api("PATCH", `/api/members/${t.secretary.id}`, { cli: "claude", modelOverride: "opus" })).status).toBe(200);
    // 모델은 설정에 굳히지 않는다(AI 를 바꾸며 고른 값).
    expect((await (await api("GET", path)).json()).mode).toEqual({ enabled: true, cli: "claude" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode.cli).toBe("claude");
    expect(t.store.requireMember(t.secretary.id)).toMatchObject({ cli: "claude", modelOverride: "opus" });
    // 비서가 아닌 팀원의 AI 는 이 설정과 상관없다.
    const lead = t.store.getConductor(t.project.id)!;
    await until(() => !t.runner.isBusy(lead.id), "총괄 쉼");
    await t.orch.patchMemberConfig(lead.id, { cli: lead.cli === "codex" ? "claude" : "codex" });
    expect(t.store.getSecretaryMode(t.project.id).cli).toBe("claude");
  });

  test("비서의 AI 를 바꾸다 오류가 나도 설정은 명부의 AI 와 같다: 새 AI 를 띄우지 못한 것은 새 AI, 바꾸기 전에 거절된 것은 옛 AI", async () => {
    const t = await secretaryOn({ cli: "gemini" });
    await until(() => !t.runner.isBusy(t.secretary.id), "비서 쉼");
    t.runner.start = async () => { throw new Error("띄우지 못함"); };
    expect(await codeOf(() => t.orch.patchMemberConfig(t.secretary.id, { cli: "claude" }))).not.toBeNull();
    const clis = () => [t.store.requireMember(t.secretary.id).cli, t.store.getSecretaryMode(t.project.id).cli];
    expect(clis()).toEqual(["claude", "claude"]);
    const other = await secretaryOn({ cli: "gemini" });
    await until(() => !other.runner.isBusy(other.secretary.id), "비서 쉼");
    other.orch["runtime"](other.secretary.id).closing = true;
    expect(await codeOf(() => other.orch.patchMemberConfig(other.secretary.id, { cli: "claude" }))).toBe("session_busy");
    other.orch["runtime"](other.secretary.id).closing = false;
    expect([other.store.requireMember(other.secretary.id).cli, other.store.getSecretaryMode(other.project.id).cli]).toEqual(["gemini", "gemini"]);
  });

  test("상태를 물을 길이 없는 서버는 예전 그대로 Gemini 다", async () => {
    const t = await started();
    expect(await t.orch.secretaryAi(t.project.id)).toBeNull();
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode).toEqual({ enabled: true, cli: "gemini" });
  });
});

describe("비서의 기본 모델", () => {
  const model = (value: string, description?: string, efforts = ["low", "medium", "high"]) => ({ value, label: value, efforts, ...(description ? { description } : {}) });
  const list = (source: "cli" | "default", ...models: ModelList["models"]): ModelList => ({ source, models });

  test("Codex 는 이름이 아니라 받은 목록의 설명으로 고른다: 균형형, 빠른 것, 목록 첫째. Legacy 는 뺀다", () => {
    const old = model("a-old", "Legacy balanced model."), big = model("b-big", "Frontier model for complex work."), mid = model("c-mid", "Balanced model for everyday work."), quick = model("d-quick", "Fast and affordable model for easier tasks.");
    const pick = (...models: ModelList["models"]) => secretaryDefaultModel("codex", list("cli", ...models));
    expect(pick(old, big, quick, mid)).toEqual({ model: "c-mid", effort: "low" });
    expect(pick(old, big, quick)).toEqual({ model: "d-quick", effort: "low" });
    expect(pick(old, big)).toEqual({ model: "b-big", effort: "low" });
    expect(pick(old)).toEqual({ model: "a-old", effort: "low" });
    expect(pick(model("e", undefined, ["high"]))).toEqual({ model: "e", effort: null });
    // 목록을 받지 못했으면 내장 이름을 쓰지 않는다.
    expect(secretaryDefaultModel("codex", list("default", mid))).toEqual({ model: null, effort: "low" });
  });

  test("Claude 는 sonnet 별칭이 목록에 있을 때만, Gemini 는 정해 둔 모델이 목록에 있을 때만", () => {
    expect(secretaryDefaultModel("claude", list("default", model("opus"), model("sonnet")))).toEqual({ model: "sonnet", effort: "low" });
    expect(secretaryDefaultModel("claude", list("default", model("opus")))).toEqual({ model: null, effort: null });
    expect(secretaryDefaultModel("gemini", list("cli", model("다른 모델")))).toEqual({ model: null, effort: null });
  });

  test("띄울 때와 AI 를 바꿀 때 그 AI 의 비서 기본을 쓰고, 설정에는 굳히지 않는다", async () => {
    const t = await secretaryOn({ cli: "claude" });
    const now = () => t.store.requireMember(t.secretary.id);
    expect(now()).toMatchObject({ modelOverride: "sonnet", effortOverride: "low" });
    expect(t.store.getSecretaryMode(t.project.id)).toEqual({ enabled: true, cli: "claude" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "codex" });
    expect(now()).toMatchObject({ cli: "codex", modelOverride: null, effortOverride: "low" });
    // 팀원 화면에서 AI 만 바꿔도(모델을 적지 않은 패치) 같다.
    await t.orch.patchMemberConfig(t.secretary.id, { cli: "claude" });
    expect(now()).toMatchObject({ cli: "claude", modelOverride: "sonnet", effortOverride: "low" });
  });

  test("대표가 고른 모델은 그대로 쓰고, 기본으로 되돌리면 비서 기본으로 연다", async () => {
    const t = await secretaryOn({ secretaryAlways: false, cli: "claude" }), now = () => t.store.requireMember(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "비서 쉼");
    await t.orch.patchMemberConfig(t.secretary.id, { modelOverride: "opus", effortOverride: "high" });
    expect(now()).toMatchObject({ modelOverride: "opus", effortOverride: "high" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(now()).toMatchObject({ modelOverride: "opus", effortOverride: "high" });
    await t.orch.patchMemberConfig(t.secretary.id, { modelOverride: null, effortOverride: null });
    expect(now()).toMatchObject({ modelOverride: "sonnet", effortOverride: "low" });
  });

  test("비서 기본이 생기기 전부터 모델 없이 쓰던 Claude 비서는 껐다 켜거나 생각 깊이만 바꿔도 모델이 바뀌지 않는다", async () => {
    const t = await secretaryOn({ secretaryAlways: false, cli: "claude" }), now = () => t.store.requireMember(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "비서 쉼");
    t.store.patchMember(t.secretary.id, { modelOverride: null, effortOverride: null });
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(now()).toMatchObject({ modelOverride: null, effortOverride: null });
    await t.orch.patchMemberConfig(t.secretary.id, { modelOverride: null, effortOverride: "high" });
    expect(now()).toMatchObject({ modelOverride: null, effortOverride: "high" });
  });

  test("Codex 가 받아 둔 모델 목록이 있으면 거기서 고른 이름으로 띄운다", async () => {
    const dir = process.env.CODEX_HOME!;
    mkdirSync(dir, { recursive: true });
    const levels = ["low", "medium"].map(effort => ({ effort }));
    writeFileSync(join(dir, "models_cache.json"), JSON.stringify({ models: [
      { slug: "test-big", visibility: "list", priority: 1, description: "Frontier model.", supported_reasoning_levels: levels },
      { slug: "test-quick", visibility: "list", priority: 2, description: "Fast and affordable model.", supported_reasoning_levels: levels },
      { slug: "test-hidden", visibility: "hide", priority: 0, description: "Balanced model.", supported_reasoning_levels: levels },
    ] }));
    try {
      const t = await secretaryOn({ cli: "codex" });
      expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli: "codex", modelOverride: "test-quick", effortOverride: "low" });
    } finally { unlinkSync(join(dir, "models_cache.json")); }
  });
});
