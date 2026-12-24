// 0.4.0 비서 AI 와 막힘 상태(server/secretary-gate.ts): 비서의 세션을 띄우기 바로 앞의 문, 'AI 가 필요해요'·'시작하지 못했어요', 그동안의 알림,
// 비서가 있는 서버의 HTTP 약속, 점검표와 되돌리기. T 번호는 설계의 출시 조건 표다. 전환 자체는 tests/secretary-adopt.test.ts 가 본다. 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliLogins } from "../server/cli-login.ts";
import { doctorChecks, type DoctorFacts } from "../server/doctor.ts";
import { hqSecretaryOn, turnOnHqSecretary } from "../server/hq-secretary.ts";
import { adoptionLine } from "../server/lifecycle/rehearse.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { renderRole } from "../server/roles.ts";
import { geminiRunDir } from "../server/orchestrator.ts";
import { pickSecretaryAi } from "../server/secretary-ai.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { ADOPTION_KEY, saveSetting } from "../server/secretary-carry.ts";
import { adoptionTally, secretaryDoctorFacts, type SecretaryDoctorFacts } from "../server/secretary-report.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { DEFAULT_PUSH_BUNDLE_ID } from "../shared/push.ts";
import { APP_HEADERS, type CliAccount, type CliProvider, type Message, type SecretaryAiState } from "../shared/types.ts";
import { httpApi, ownerSays, secretaryOn, setup, started, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
type States = Record<CliProvider, SecretaryAiState>;
const states = (gemini: SecretaryAiState, claude: SecretaryAiState, codex: SecretaryAiState): States => ({ gemini, claude, codex });
const codeOf = async (run: () => Promise<unknown>) => { try { await run(); return null; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

/** 모든 프로젝트가 비서와 일하는 서버. 총괄은 Claude 로 일해 왔고, AI 의 상태는 시험이 바꾼다. */
async function always(given: States) {
  const t = await started({ secretaryAlways: true }), ai = { ...given }, asked: CliProvider[] = [];
  t.orch.secretaryAiState = async cli => { asked.push(cli); return ai[cli]; };
  const setupOf = () => t.store.requireProject(t.project.id).secretary?.setup;
  const secretary = () => t.store.getSecretary(t.project.id)!;
  const secretaryStarts = () => t.runner.starts.filter(s => s.memberId === t.store.getSecretary(t.project.id)?.id);
  /** 간격이 지난 것으로 본다. */
  const later = () => { t.orch.secretaryGate.retryNow(t.project.id); };
  return { ...t, ai, asked, setupOf, secretary, secretaryStarts, later };
}
type T = Awaited<ReturnType<typeof always>>;
/** 켠 적이 있고 자고 있는 비서. 대표 글이 오면 같은 세션으로 깬다. */
async function asleep(given: States) {
  const t = await always(given);
  await t.orch.setSecretaryMode(t.project.id, { enabled: true });
  await until(() => !!t.secretary().paneId && t.store.listPending(t.secretary().id).every(d => !d.wake) && !t.runner.isBusy(t.pm.id), "비서 준비");
  await t.orch.sleepMember(t.secretary().id);
  expect(t.secretary().status).toBe("asleep");
  return t;
}
const deliveryOf = (t: T, id: string) => t.store.getMessage(id)!;
const wakesTo = (t: T, text: string) => t.runner.textsTo(t.secretary().id).filter(sent => sent.includes(text)).length;

describe("문지기를 끈 서버", () => {
  test("띄우기 앞에 묻지 않고, setup 도 싣지 않으며, 실패하면 예전처럼 거절하고 되돌린다", async () => {
    const t = await started(), asked: string[] = [];
    t.orch.secretaryAiState = async cli => { asked.push(cli); return "login_needed"; };
    expect(t.orch.secretaryAlways).toBe(false);
    expect(await codeOf(() => t.orch.setSecretaryMode(t.project.id, { enabled: true }))).toBe("secretary_no_ai");
    expect(t.store.getSecretary(t.project.id)).toBeNull();
    asked.length = 0;
    // 고른 AI 는 묻지 않고 그대로 띄운다.
    t.store.setSecretaryMode(t.project.id, { cli: "codex" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(asked).toEqual([]);
    expect(t.store.getSecretary(t.project.id)?.cli).toBe("codex");
    expect(t.store.requireProject(t.project.id).secretary).not.toHaveProperty("setup");
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(t.store.requireProject(t.project.id).secretary ?? null).toBeNull();
  });
});

describe("쓰던 AI 로만 띄운다(T8·T9)", () => {
  test.each([states("ready", "ready", "ready"), states("unknown", "ready", "not_installed"), states("ready", "unknown", "ready")])("Claude 만 쓰던 프로젝트는 Gemini 가 어떻든 Claude 로 시작한다: %j", async given => {
    const t = await always(given);
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode).toMatchObject({ enabled: true, cli: "claude" });
    expect(t.secretaryStarts().map(s => s.cli)).toEqual(["claude"]);
    expect(t.setupOf()).toBeUndefined();
  });

  test("Claude 가 안 되면 다른 AI 로 넘어가지 않고 AI 가 필요하다고 알린다. 대표 글·미리 띄우기·소식·점검·재시작 어느 길로도 뜨지 않는다", async () => {
    const t = await always(states("ready", "login_needed", "unknown"));
    const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(result.mode.enabled).toBe(true);
    expect(result.project.secretary?.setup).toEqual({ state: "needs_ai", cli: "claude", reason: "login_needed", offer: ["gemini"] });
    const message = await t.orch.sendUserMessage(t.project.id, { text: "소개 화면을 고쳐 주세요" });
    await until(() => deliveryOf(t, message.id).delivery === "held", "보류");
    expect(await codeOf(() => t.orch.ensureSecretary(t.project.id))).toBe("held_secretary_ai");
    t.later(); await t.orch.pump(t.secretary().id);
    t.store.enqueue({ projectId: t.project.id, memberId: t.secretary().id, kind: "news", text: "[팀 소식] 시범", wake: true });
    t.later(); await t.orch.pump(t.secretary().id);
    t.orch.secretaryGate.tick();
    await t.orch.recover();
    expect(t.secretaryStarts()).toEqual([]);
    expect(t.setupOf()?.state).toBe("needs_ai");
    expect(t.secretary().lastError).toBeNull();
  });

  test("떠 있는 비서를 같은 AI 의 새 모델로 다시 열 때도(사용 한도) 로그인을 먼저 보고, 안 되면 세션을 그대로 둔다", async () => {
    const t = await always(states("ready", "ready", "ready"));
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await until(() => !!t.secretary().paneId && !t.runner.isBusy(t.secretary().id), "비서 준비");
    const before = t.secretary();
    t.ai.claude = "login_needed";
    expect(await codeOf(() => t.orch.patchMemberConfig(before.id, { cli: "codex" }))).toBeNull();
    expect(t.secretary().cli).toBe("codex");
    // 되돌아가려는 Claude 는 로그인이 풀려 있다: 거절하고 Codex 세션을 끝내지 않는다.
    const codex = t.secretary();
    expect(await codeOf(() => t.orch.patchMemberConfig(before.id, { cli: "claude" }))).toBe("secretary_ai_not_ready");
    expect(t.secretary()).toMatchObject({ cli: "codex", paneId: codex.paneId, sessionId: codex.sessionId });
    expect(t.setupOf()).toBeUndefined();
  });

  test("비서 AI 를 저절로 고를 때도 허용한 것 안에서만, 준 차례대로 본다", async () => {
    const asked: CliProvider[] = [], given = states("unknown", "login_needed", "ready");
    expect(await pickSecretaryAi(async cli => { asked.push(cli); return given[cli]; }, ["claude", "codex"])).toEqual({ cli: "codex", states: { claude: "login_needed", codex: "ready" } });
    expect(asked).toEqual(["claude", "codex"]);
    expect((await pickSecretaryAi(async cli => given[cli], ["claude"])).cli).toBeNull();
  });
});

describe("AI 가 필요해요", () => {
  test("글 셋은 까닭과 함께 보류되고, 로그인을 확인하면 차례대로 한 번씩 간다(T10)", async () => {
    const t = await asleep(states("not_installed", "ready", "not_installed"));
    t.ai.claude = "login_needed";
    const texts = ["첫째 부탁", "둘째 부탁", "셋째 부탁"], sent: Message[] = [];
    for (const text of texts) sent.push(await t.orch.sendUserMessage(t.project.id, { text }));
    await until(() => sent.every(m => deliveryOf(t, m.id).delivery === "held"), "보류");
    for (const m of sent) expect(deliveryOf(t, m.id)).toMatchObject({ deliveryNote: ERROR_CODES.held_secretary_ai.ko, deliveryCode: "held_secretary_ai" });
    expect(t.setupOf()).toEqual({ state: "needs_ai", cli: "claude", reason: "login_needed" });
    const starts = t.secretaryStarts().length;
    t.ai.claude = "ready";
    t.orch.secretaryAiFound();
    await until(() => texts.every(text => wakesTo(t, text) > 0), "전달");
    expect(t.secretaryStarts().length).toBe(starts + 1);
    for (const text of texts) expect(wakesTo(t, text)).toBe(1);
    const all = t.runner.textsTo(t.secretary().id).join("\n");
    expect(all.indexOf(texts[0]!)).toBeLessThan(all.indexOf(texts[1]!)); expect(all.indexOf(texts[1]!)).toBeLessThan(all.indexOf(texts[2]!));
    expect(t.setupOf()).toBeUndefined();
  });

  test("간격이 지나기 전에는 다시 묻지 않는다", async () => {
    const t = await asleep(states("not_installed", "ready", "not_installed"));
    t.ai.claude = "login_needed";
    const first = await t.orch.sendUserMessage(t.project.id, { text: "첫째 부탁" });
    await until(() => deliveryOf(t, first.id).delivery === "held", "보류");
    t.asked.length = 0;
    for (let i = 0; i < 5; i++) await t.orch.pump(t.secretary().id);
    expect(t.asked).toEqual([]);
  });

  test("'Gemini로 시작'을 누르면 그때 Gemini 로 시작하고 밀린 글을 전한다", async () => {
    const t = await always(states("ready", "login_needed", "not_installed"));
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await t.orch.sendUserMessage(t.project.id, { text: "소개 화면을 고쳐 주세요" });
    expect(t.setupOf()?.offer).toEqual(["gemini"]);
    const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "gemini" });
    expect(result.mode.cli).toBe("gemini");
    await until(() => wakesTo(t, "소개 화면을 고쳐 주세요") === 1, "전달");
    expect(t.secretaryStarts().map(s => s.cli)).toEqual(["gemini"]);
    expect(t.setupOf()).toBeUndefined();
  });

  test("자고 있는 비서의 AI 도 켤 때 한 번 살펴, 글이 오기 전에 안다", async () => {
    const t = await asleep(states("not_installed", "ready", "not_installed"));
    t.ai.claude = "not_installed";
    t.orch.secretaryGate.tick();
    await until(() => t.setupOf()?.state === "needs_ai", "살피기");
    expect(t.setupOf()).toEqual({ state: "needs_ai", cli: "claude", reason: "not_installed" });
    t.ai.claude = "ready";
    t.orch.secretaryAiFound();
    await until(() => !t.setupOf(), "풀림");
    expect(t.secretary().status).toBe("asleep");
  });

  test("로그인을 확인하면 알린다: Gemini 도, 첫 설정이 남았으면 아니다", async () => {
    const seen: string[] = [];
    let clock = 0, answer: Partial<CliAccount> = { loggedIn: false };
    const logins = new CliLogins({ claudeBin: "/bin/sh", codexBin: "/bin/sh", geminiBin: "/bin/sh", runDir: "/unused", now: () => clock += 120_000, onUsable: (cli: string) => { seen.push(cli); },
      readAccount: async (cli: string) => ({ account: { cli, installed: true, loggedIn: true, email: null, organization: null, plan: null, method: null, checkedAt: "", ...answer } as CliAccount, identity: null }) } as unknown as ConstructorParameters<typeof CliLogins>[0]);
    try {
      await logins.readiness("gemini", 1000);
      answer = { loggedIn: true, setupPending: true };
      await logins.readiness("gemini", 1000);
      expect(seen).toEqual([]);
      answer = {};
      await logins.readiness("gemini", 1000);
      await logins.readiness("claude", 1000);
      expect(seen).toEqual(["gemini", "claude"]);
    } finally { await logins.close?.(); }
  });
});

test("로그인 기록이 없어도 API 키나 다른 공급자로 Codex 를 쓰는 설정이면 막지 않고 모른다고 답한다", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-codex-")));
  const ask = async (env: Record<string, string>, config = "") => {
    writeFileSync(join(home, "config.toml"), config);
    const logins = new CliLogins({ claudeBin: "/bin/sh", codexBin: "/bin/sh", geminiBin: "/bin/sh", runDir: "/unused", codexHome: home, env,
      readAccount: async (cli: string) => ({ account: { cli, installed: true, loggedIn: false, email: null, organization: null, plan: null, method: null, checkedAt: "" } as CliAccount, identity: null }) } as unknown as ConstructorParameters<typeof CliLogins>[0]);
    try {
      expect(logins.knownReadiness("codex")).toBeUndefined();
      const states = [await logins.readiness("codex", 1000), await logins.readiness("claude", 1000)];
      expect([logins.knownReadiness("codex"), logins.knownReadiness("claude")]).toEqual(states);
      return states;
    } finally { await logins.close?.(); }
  };
  try {
    expect(await ask({})).toEqual(["login_needed", "login_needed"]);
    expect(await ask({}, 'model = "gpt"\nmodel_provider = "openai"\n')).toEqual(["login_needed", "login_needed"]);
    expect(await ask({}, '[profiles.work]\nmodel_provider = "azure"\n')).toEqual(["login_needed", "login_needed"]);
    expect(await ask({}, 'profile = "work"\n[profiles.work]\nmodel_provider = "azure"\n')).toEqual(["unknown", "login_needed"]);
    expect(await ask({}, 'model_provider = "azure"\n')).toEqual(["unknown", "login_needed"]);
    expect(await ask({ OPENAI_API_KEY: "k" })).toEqual(["unknown", "login_needed"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

describe("시작하지 못했어요", () => {
  test("세 번 뜨지 못하면 까닭을 보이고, 다시 시도를 누르면 바로 연다", async () => {
    const t = await asleep(states("not_installed", "ready", "not_installed"));
    const start = t.runner.start.bind(t.runner), id = t.secretary().id;
    t.runner.start = async (m, o) => { if (m.id === id) throw new CoreError("rejected", "터미널을 열지 못했습니다"); return start(m, o); };
    await t.orch.sendUserMessage(t.project.id, { text: "첫째 부탁" });
    for (let i = 0; i < 3; i++) { await until(() => t.setupOf()?.state !== "starting", "띄우기 끝"); t.later(); await t.orch.pump(id); }
    await until(() => t.setupOf()?.state === "failed", "실패 세 번");
    expect(t.setupOf()).toEqual({ state: "failed", cli: "claude", error: expect.stringContaining("터미널을 열지 못했습니다") });
    t.runner.start = start;
    const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "claude" });
    expect(result.project.secretary?.setup).toBeUndefined();
    await until(() => wakesTo(t, "첫째 부탁") === 1, "전달");
  });

  test("처음 켤 때 뜨지 못해도 비서는 남고 켜진 채다", async () => {
    const t = await always(states("not_installed", "ready", "not_installed"));
    const start = t.runner.start.bind(t.runner);
    t.runner.start = async (m, o) => { if (m.id !== t.pm.id) throw new CoreError("rejected", "터미널을 열지 못했습니다"); return start(m, o); };
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: true })).mode.enabled).toBe(true);
    expect(t.secretary()).toBeTruthy();
    expect(t.store.secretaryModeOn(t.project.id)).toBe(true);
  });
});

describe("비서가 말하지 못하는 동안의 알림(T25)", () => {
  function device(t: T) {
    const push = new PushStore(t.store.db, { providers: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }] });
    (t.store as unknown as { recorder: PushEventRecorder }).recorder = new PushEventRecorder(push);
    const phone = push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "sandbox", deviceToken: "ab", authorization: "authorized" });
    push.patchDevice(phone.id, { expectedRevision: phone.revision, enabled: true });
    return { push, kinds: () => push.listEvents().map(e => e.kind) };
  }

  test("팀장의 막힘은 비서가 없던 때처럼 바로 알리고, 결재 알림도 미루지 않는다. 비서가 돌아와 그 소식을 전하는 글은 다시 울리지 않는다", async () => {
    const t = await asleep(states("not_installed", "ready", "not_installed"));
    const worker = await withWorker(t);
    const { push, kinds } = device(t);
    const say = (memberId: string, kind: "막힘" | "답변") => t.store.createMessage({ projectId: t.project.id, memberId, who: "시험", kind, title: "", body: "시험 계정이 필요합니다" });
    say(worker.id, "막힘");
    expect(kinds()).toEqual([]);
    t.ai.claude = "login_needed";
    t.orch.secretaryGate.tick();
    // 뒤늦게 안 순간, 비서가 전하지 못한 앞의 막힘도 알린다.
    await until(() => t.setupOf()?.state === "needs_ai" && kinds().length === 1, "밀린 막힘");
    say(worker.id, "막힘");
    expect(kinds()).toEqual(["report_blocked", "report_blocked"]);
    t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "PM", title: "시범 결재", options: [] });
    const decision = push.listEvents().find(e => e.kind === "decision")!;
    expect(Date.parse(push.listDeliveries(decision.id)[0]!.nextAttemptAt)).toBeLessThan(Date.now() + 5_000);
    const told = kinds().length;
    t.store.enqueue({ projectId: t.project.id, memberId: t.secretary().id, kind: "news", text: "[팀 소식] 결제 연동이 막혔습니다", wake: true });
    await Bun.sleep(5);
    t.ai.claude = "ready";
    t.orch.secretaryAiFound();
    await until(() => wakesTo(t, "결제 연동이 막혔습니다") === 1 && t.runner.isBusy(t.secretary().id), "소식 전달");
    await until(() => !!t.store.lastWrittenExecution(t.secretary().id, t.store.memberRevisions(t.secretary().id).sessionGeneration)?.deliveryIds.length, "실행 기록");
    say(t.secretary().id, "답변");
    expect(kinds().length).toBe(told);
    t.runner.end(t.secretary().id);
    // 그 뒤의 말은 예전처럼 알리고, 팀 소식은 다시 비서가 전한다.
    await until(() => !t.runner.isBusy(t.secretary().id), "턴 끝");
    await t.orch.sendUserMessage(t.project.id, { text: "지금 어떤가요" });
    await until(() => wakesTo(t, "지금 어떤가요") === 1, "대표 글");
    // 어느 글에 답하는 턴인지는 실행 기록으로 안다. 앞 턴(팀 소식)의 기록을 보고 판단하지 않게 새 기록을 기다린다.
    const asked = t.store.listMessages(t.project.id).find(m => m.body === "지금 어떤가요")!.id;
    await until(() => !!t.store.lastWrittenExecution(t.secretary().id, t.store.memberRevisions(t.secretary().id).sessionGeneration)?.deliveryIds.some(d => t.store.getDelivery(d)?.refId === asked), "대표 글의 실행 기록");
    say(t.secretary().id, "답변"); say(worker.id, "막힘");
    expect(kinds().length).toBe(told + 1);
    expect(kinds().at(-1)).toBe("secretary_reply");
  });

  test("실행을 꺼 둔 프로젝트에서 직접 붙인 팀장의 완료와 막힘은 비서를 기다리지 않고 바로 알린다", async () => {
    const t = await asleep(states("not_installed", "ready", "not_installed")), worker = await withWorker(t), { kinds } = device(t);
    const say = (kind: "막힘" | "완료") => t.store.createMessage({ projectId: t.project.id, memberId: worker.id, who: "시험", kind, title: "", body: "시험 계정이 필요합니다" });
    say("막힘");
    expect(kinds()).toEqual([]);
    t.db.query("UPDATE members SET origin = 'manual' WHERE id = ?").run(worker.id);
    await t.orch.patchProject(t.project.id, { runnerEnabled: false });
    say("막힘"); say("완료");
    expect(kinds()).toEqual(["report_blocked", "report_complete"]);
    await t.orch.patchProject(t.project.id, { runnerEnabled: true });
    say("막힘");
    expect(kinds()).toHaveLength(2);
  });
});

test("다시 띄워 보는 동안에도 앞의 까닭이 풀리기 전에는 그대로 보인다. AI 를 바꿔 고르면 띄우는 중이다", async () => {
  const t = await asleep(states("not_installed", "ready", "ready")), id = t.secretary().id, seen: (string | undefined)[] = [];
  t.ai.claude = "login_needed";
  await t.orch.sendUserMessage(t.project.id, { text: "첫째 부탁" });
  await until(() => t.setupOf()?.state === "needs_ai", "AI 가 필요함");
  const ask = t.orch.secretaryAiState!;
  t.orch.secretaryAiState = async (cli, fresh, wait) => { seen.push(t.setupOf()?.state); return ask(cli, fresh, wait); };
  t.later();
  await t.orch.pump(id);
  await until(() => seen.length > 0, "다시 물음");
  expect(seen.every(state => state === "needs_ai")).toBe(true);
  const start = t.runner.start.bind(t.runner), during: (string | undefined)[] = [];
  t.runner.start = async (m, o) => { if (m.id === id) during.push(t.setupOf()?.state); return start(m, o); };
  await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "codex" });
  await until(() => wakesTo(t, "첫째 부탁") === 1, "전달");
  expect(during[0]).toBe("starting");
  expect(t.setupOf()).toBeUndefined();
});

describe("처음 띄우기", () => {
  test("전환이 AI 를 바꾼 비서는 기본 모델로 띄우고, 남은 Gemini 실행 폴더를 지운다", async () => {
    const t = await always(states("ready", "ready", "ready"));
    // 전환이 하는 일: 명부에만 올리고, AI 와 모델은 비워 둔다.
    saveSetting(t.store, ADOPTION_KEY, { [t.project.id]: { at: new Date().toISOString(), via: "upgrade", before: null, leadId: t.pm.id, carried: [], carriedDecisions: [], greetingId: null, backup: null } });
    t.store.setSecretaryMode(t.project.id, { enabled: true, cli: "claude", model: "opus", effort: "high" });
    const seat = t.store.createMember({ projectId: t.project.id, kind: "secretary", name: "시범 웹 비서", handle: "secretary", role: "비서", cli: "claude", cwd: t.work, backend: "core" } as Parameters<typeof t.store.createMember>[0]);
    const left = geminiRunDir(t.home, seat.id);
    mkdirSync(left, { recursive: true });
    await t.orch.sendUserMessage(t.project.id, { text: "소개 화면을 고쳐 주세요" });
    await until(() => wakesTo(t, "소개 화면을 고쳐 주세요") === 1, "전달");
    expect(t.secretary()).toMatchObject({ id: seat.id, cli: "claude", modelOverride: "opus", effortOverride: "high" });
    expect(t.store.getAppliedConfig(seat.id)).toMatchObject({ model: "opus", effort: "high" });
    expect(existsSync(left)).toBe(false);
  });

  test("PM 은 pm.extra.md 가 없을 때만, 옮겨 온 프로젝트에서만 conductor.extra.md 를 이어 읽는다(T19)", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-roles-")));
    try {
      const vars = { PROJECT: "시범 웹", NAME: "총괄", ROLE: "총괄", CONDUCTOR: "총괄" }, plain = renderRole("pm", vars, dir);
      writeFileSync(join(dir, "conductor.extra.md"), "- 금요일에는 배포하지 않는다.\n");
      expect(renderRole("pm", vars, dir)).toBe(plain);
      expect(renderRole("pm", { ...vars, LEAD_EXTRA: true }, dir)).toContain("- 금요일에는 배포하지 않는다.");
      expect(renderRole("worker", { ...vars, LEAD_EXTRA: true }, dir)).not.toContain("금요일");
      writeFileSync(join(dir, "pm.extra.md"), "");
      expect(renderRole("pm", { ...vars, LEAD_EXTRA: true }, dir)).toBe(plain);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("본사는 프로젝트가 하나도 없어도 켤 수 있다. 문지기를 끈 서버의 조건은 그대로다", () => {
    const t = setup({ runnerEnabled: false });
    expect(turnOnHqSecretary(t.store)).toBe(false);
    expect(hqSecretaryOn(t.store)).toBe(false);
    turnOnHqSecretary(t.store, true);
    expect(hqSecretaryOn(t.store)).toBe(true);
    expect(turnOnHqSecretary(t.store, true)).toBe(false);
  });
});

describe("HTTP", () => {
  const english = async (t: ReturnType<typeof setup>, api: Awaited<ReturnType<typeof httpApi>>) => {
    const base = (await api("GET", "/api/health")).url.replace("/api/health", "");
    return fetch(`${base}/api/projects/${t.project.id}/secretary`, { method: "PUT", body: JSON.stringify({ enabled: false }),
      headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", "Content-Type": "application/json", "Accept-Language": "en-US,en;q=0.9" } });
  };

  test("끄기는 까닭과 함께 거절하고 아무것도 바꾸지 않는다. AI 바꾸기는 받는다(T21)", async () => {
    const t = await always(states("ready", "ready", "ready")), api = await httpApi(t), path = `/api/projects/${t.project.id}/secretary`;
    expect((await (await api("GET", "/api/capabilities")).json() as { capabilities: Record<string, unknown> }).capabilities.secretaryAlways).toBe(true);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const before = t.store.requireProject(t.project.id).secretary;
    const off = await api("PUT", path, { enabled: false });
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({ code: "secretary_always_on", error: ERROR_CODES.secretary_always_on.ko });
    expect(await (await english(t, api)).json()).toMatchObject({ code: "secretary_always_on", error: ERROR_CODES.secretary_always_on.en });
    expect(t.store.requireProject(t.project.id).secretary).toEqual(before);
    await until(() => !t.runner.isBusy(t.secretary().id), "비서 쉼");
    expect((await api("PUT", path, { enabled: true, cli: "codex" })).status).toBe(200);
    expect(t.secretary().cli).toBe("codex");
  });

  test("문지기를 끈 서버는 능력 값이 거짓이고 끄기를 받는다", async () => {
    const t = await secretaryOn({ secretaryAlways: false }), api = await httpApi(t);
    expect((await (await api("GET", "/api/capabilities")).json() as { capabilities: Record<string, unknown> }).capabilities.secretaryAlways).toBe(false);
    expect(await (await api("GET", "/api/bootstrap")).json()).not.toHaveProperty("secretaryIntro");
    expect((await api("PUT", `/api/projects/${t.project.id}/secretary`, { enabled: false })).status).toBe(200);
    expect(t.store.secretaryModeOn(t.project.id)).toBe(false);
  });

  test("GET /api/runtime 의 ready: 로그인 기록으로는 알 수 없는 Gemini 도 계정을 읽어 본 답을 준다. 읽지 못했으면 싣지 않는다", async () => {
    const t = setup({ runnerEnabled: false }), api = await httpApi(t), known = new Map<CliProvider, SecretaryAiState>(), asked: string[] = [];
    t.orch.secretaryAiKnown = cli => known.get(cli);
    let answer: SecretaryAiState = "unknown";
    t.orch.secretaryAiState = async cli => { asked.push(cli); if (answer !== "unknown") known.set(cli, answer); return answer; };
    const gemini = async () => (await (await api("GET", "/api/runtime")).json() as { providers: { gemini: { login?: string; ready?: string } } }).providers.gemini;
    expect(await gemini()).not.toHaveProperty("ready");
    answer = "ready";
    expect((await gemini()).ready).toBe("ready");
    expect(new Set(asked)).toEqual(new Set(["gemini"]));
  });

  test("안내 카드는 한 번 닫으면 다시 나오지 않는다(T15)", async () => {
    const t = setup({ runnerEnabled: false, settingRows: { secretaryIntro: { due: true, seenAt: null } } }), api = await httpApi(t);
    const intro = async () => (await (await api("GET", "/api/bootstrap")).json() as { secretaryIntro?: boolean }).secretaryIntro;
    expect(await intro()).toBe(true);
    for (let i = 0; i < 2; i++) expect((await api("POST", "/api/secretary-intro/seen")).status).toBe(200);
    expect(await intro()).toBeUndefined();
  });

  test("직접 고친 총괄 규칙이 PM 에게 옮겨지지 않았으면 안내 카드에 그 표지를 함께 싣는다. PM 규칙을 두었거나 옮긴 프로젝트가 없으면 싣지 않는다", async () => {
    const t = setup({ runnerEnabled: false, settingRows: { secretaryIntro: { due: true, seenAt: null } } }), api = await httpApi(t), roles = join(t.home, "roles");
    const flag = async () => (await (await api("GET", "/api/bootstrap")).json() as { secretaryIntroLeadRules?: boolean }).secretaryIntroLeadRules;
    mkdirSync(roles, { recursive: true });
    writeFileSync(join(roles, "conductor.md"), "직접 고친 규칙");
    expect(await flag()).toBeUndefined();
    saveSetting(t.store, "secretaryAdoption", { [t.project.id]: { via: "upgrade", backup: null } });
    expect(await flag()).toBe(true);
    writeFileSync(join(roles, "pm.md"), "PM 규칙");
    expect(await flag()).toBeUndefined();
  });
});

describe("점검표와 예행", () => {
  const facts = (secretary: SecretaryDoctorFacts | null, more: Partial<DoctorFacts> = {}): DoctorFacts => ({ now: new Date(0), server: { state: "running", ready: true, version: "0.4.0" },
    engine: { installed: true, available: true, version: null, detail: null, status: null }, providers: { claude: { installed: true, login: "yes" }, codex: { installed: true, login: "yes" } }, codexInUse: false, cliVersions: null,
    tailscale: { auto: true, address: null, everOpened: false, status: null }, service: { state: "running", pid: 1 }, backup: null, disk: null, secretary, ...more });
  const none: SecretaryDoctorFacts = { adopted: 0, failures: [], needsAi: [], stuck: [], backups: [], readsLeadExtra: false };
  const row = (secretary: SecretaryDoctorFacts | null, lang: "ko" | "en" = "ko") => doctorChecks(facts(secretary), lang).find(c => c.id === "secretary");

  test("바꾼 적이 없으면 줄이 없고, 바꾸지 못한 프로젝트·AI·사본을 보인다", () => {
    const t = setup({ runnerEnabled: false });
    expect(secretaryDoctorFacts(t.store, t.home, t.store.listProjects())).toBeNull();
    expect(row(null)).toBeUndefined();
    const copy = "iamceo.db.before-secretary-1.bak";
    writeFileSync(join(t.home, copy), "");
    saveSetting(t.store, "secretaryAdoptionFailed", { [t.project.id]: { count: 2, at: "2026-12-25T00:00:00.000Z", error: "디스크가 가득 찼습니다", backup: copy }, gone: { count: 1, at: "2026-12-25T00:00:00.000Z", error: "지운 프로젝트", backup: "없는 사본" } });
    const read = secretaryDoctorFacts(t.store, t.home, t.store.listProjects())!;
    expect(read).toEqual({ ...none, failures: [{ name: "시범 웹", error: "디스크가 가득 찼습니다" }], backups: [copy] });
    expect(adoptionTally(t.store, "2026-12-24T00:00:00.000Z")).toEqual({ adopted: 0, failed: 2 });
    expect(adoptionTally(t.store, "2026-12-26T00:00:00.000Z")).toEqual({ adopted: 0, failed: 0 });
    const shown = row(read)!;
    expect(shown.state).toBe("warn");
    expect(shown.detail).toBe(`시범 웹: 비서로 바꾸지 못함 (디스크가 가득 찼습니다)\n바꾸기 전 DB 사본: ${copy}`);
    // 디스크가 가득 차면 실패 기록도 DB 에 남지 않는다: 메모리에 둔 까닭이라도 보인다.
    const noCopy = secretaryDoctorFacts(setup({ runnerEnabled: false }).store, t.home, [], "ENOSPC")!;
    expect(noCopy).toEqual({ ...none, backupError: "ENOSPC" });
    expect(row(noCopy)).toMatchObject({ state: "warn", detail: "바꾸기 전 DB 사본을 만들지 못함 (ENOSPC)" });
    expect(row({ ...none, adopted: 3 })).toMatchObject({ state: "ok", detail: "비서와 일하도록 바꾼 프로젝트 3개" });
    expect(row({ ...none, needsAi: [{ name: "시범 웹", cli: "claude", installed: true }] })?.detail).toContain("로그인이 필요함");
    expect(JSON.stringify(row({ ...none, adopted: 1, failures: [{ name: "Shop", error: "x" }], needsAi: [{ name: "Shop", cli: "codex", installed: false }], stuck: [{ name: "Shop", error: "y" }] }, "en"))).not.toMatch(/[가-힣]/);
  });

  test("쓰이지 않는 conductor.md 는 알리고, 이어 읽는 conductor.extra.md 는 알리지 않는다", () => {
    const roles = (replaced: boolean) => [{ kind: "conductor" as const, replacement: replaced ? { path: "/r/conductor.md", base: "current" as const, baseKind: "conductor" as const, approval: true } : null, extra: { path: "/r/conductor.extra.md" } }];
    const fix = (replaced: boolean, readsLeadExtra: boolean) => doctorChecks(facts({ ...none, adopted: 1, readsLeadExtra }, { roles: roles(replaced), secretaryModeInUse: true }), "ko").find(c => c.id === "roles")!.fix;
    expect(fix(false, true)).toBeUndefined();
    expect(fix(true, true)).toContain("conductor.md");
    expect(fix(true, true)).not.toContain("conductor.extra.md");
    expect(fix(false, false)).toContain("conductor.extra.md");
  });

  test("예행의 보고 한 줄. 바꿀 것이 없었으면 없다", () => {
    const result = (detail: string | null) => ({ ok: true, startupMs: 1, exitCode: 0, rows: [{ step: "copy", ok: true, ms: 1, detail: "" }, ...(detail ? [{ step: "secretary adoption", ok: true, ms: 0, detail }] : [])] });
    expect(adoptionLine(result(null))).toBeNull();
    expect(adoptionLine(result("adopted=4 failed=1"))).toMatch(/4.*1/);
  });
});
