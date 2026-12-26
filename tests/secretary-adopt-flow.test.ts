// 0.4.0 옛 기본 모드 없애기: 옮기는 때와 그 뒤의 흐름(server/flows/adoption.ts, 오케스트레이터·도구·지침·이어받기). 옮기는 거래 자체는 secretary-adopt.test.ts 가 본다.
// T 번호는 설계의 출시 조건 표다. 실행기는 가짜이고 글은 모두 지어낸 것이다.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { startOpsRuntime } from "../bin/iamceo.ts";
import { listAgentTools } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { projectFlows } from "../server/project-flow.ts";
import { commitFreelyText, renderRole } from "../server/roles.ts";
import { adoptAll, adoptOne, waitingAdoption } from "../server/secretary-adopt.ts";
import { adoptionOf } from "../server/secretary-carry.ts";
import { carryText, type CarryOptions } from "../server/secretary-carry-text.ts";
import { boardDigest } from "../server/secretary-conversation.ts";
import { Store } from "../server/store.ts";
import type { Member } from "../shared/types.ts";
import { fillOldServer, insertRow, OLD_SHAPES } from "./old-server.ts";
import { FakeRunner, setup, started, until, withWorker } from "./secretary-fixture.ts";

const closers: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** 비서가 받는 이어받기 전부(앞붙임과 앞 대화). */
const handoverText = (store: Store, secretary: Member, options?: CarryOptions) => { const made = carryText(store, secretary, options); return made && `${made.lead}\n\n${made.talk}`; };
type Live = Awaited<ReturnType<typeof started>>;
/** 비서 없이 쓰던, 지금 떠 있는 프로젝트를 옮긴다(문지기는 그대로 꺼져 있다). */
const adopt = (t: Live) => {
  expect(adoptOne({ store: t.store, home: t.home, dbPath: t.config.dbPath, always: true }, t.project.id, "upgrade")).toBe(true);
  return t.store.getSecretary(t.project.id)!;
};
const tools = (t: Live, member: Member) => listAgentTools(t.store.requireMember(member.id), t.orch).map(tool => tool.name);
const asPm = (t: Live) => until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm", "PM 으로 다시 열기");
const opened = (t: Pick<Live, "runner">, member: Member) => t.runner.starts.filter(s => s.memberId === member.id);
const lastFrom = (t: Live, member: Member) => t.db.query("SELECT channel, kind, title FROM messages WHERE member_id = ? ORDER BY rowid DESC LIMIT 1").get(member.id);

describe("하던 일이 있는 채로 옮긴다", () => {
  test("T3·T4·T14·T26 하던 턴은 총괄의 도구로 끝까지 답하고 그 답은 대표 대화에 남는다. 줄 선 글은 비서만 받고, 총괄은 그 뒤 한 번만 다시 열린다", async () => {
    const t = await started();
    await t.orch.sendUserMessage(t.project.id, { text: "로고를 파랑으로 바꿔 줘" });
    await until(() => t.runner.isBusy(t.pm.id), "총괄이 받음");
    await t.orch.sendUserMessage(t.project.id, { text: "글씨도 키워 줘" });
    const secretary = adopt(t);
    expect(tools(t, t.pm)).toContain("rule");
    expect(tools(t, t.pm)).not.toContain("owner_notify");
    expect((await t.call(t.pm, "rule", { action: "add", text: "로고는 파랑", user_quote: "로고를 파랑으로 바꿔 줘" })).isError).toBeFalsy();
    await t.call(t.pm, "post", { kind: "완료", title: "로고를 바꿨습니다", body: "파랑입니다" });
    expect(lastFrom(t, t.pm)).toEqual({ channel: null, kind: "완료", title: "로고를 바꿨습니다" });

    void t.orch.pump(secretary.id);
    await until(() => t.runner.textsTo(secretary.id).some(text => text.includes("글씨도 키워 줘")), "비서가 받음");
    expect(t.runner.textsTo(t.pm.id).some(text => text.includes("글씨도 키워 줘"))).toBe(false);
    expect(opened(t, t.pm)).toHaveLength(1);

    t.runner.end(t.pm.id);
    await asPm(t);
    expect(adoptionOf(t.store, t.project.id)!.settledAt).toBeTruthy();
    expect(tools(t, t.pm)).toContain("owner_notify");
    expect(tools(t, t.pm)).not.toContain("rule");
    await Bun.sleep(80);
    expect(opened(t, t.pm)).toHaveLength(2);
    // 옮긴 뒤의 글은 팀 소식이다.
    await t.call(t.pm, "post", { kind: "진행", title: "정리했습니다" });
    expect(lastFrom(t, t.pm)).toMatchObject({ channel: "team" });
  });

  test("T14 쉬는 총괄은 한 번만 다시 열린다", async () => {
    const t = await started();
    adopt(t);
    void t.orch.pump(t.pm.id);
    await asPm(t);
    t.runner.end(t.pm.id);
    await Bun.sleep(80);
    await t.orch.pump(t.pm.id);
    expect(opened(t, t.pm)).toHaveLength(2);
  });

  test("T5 열려 있던 결재에 답하면 물은 팀장에게 한 번 간다. 비서도 그 결재를 안다", async () => {
    const t = await started(), worker = await withWorker(t);
    await t.call(worker, "ask", { title: "색을 고를까요", detail: "두 가지가 있습니다", options: [{ k: "A", label: "파랑" }, { k: "B", label: "빨강" }] });
    const secretary = adopt(t), [decision] = t.store.listOpenDecisions(t.project.id);
    expect(boardDigest(t.store, secretary).text).toContain("색을 고를까요");
    await t.orch.answerDecision(decision!.id, { choice: "A" });
    await until(() => t.runner.textsTo(worker.id).some(text => text.includes("[대표 답")), "팀장이 답을 받음");
    await Bun.sleep(50);
    expect(t.runner.textsTo(worker.id).filter(text => text.includes("[대표 답"))).toHaveLength(1);
  });

  /** 총괄이 팀장에게 일을 맡긴 뒤 옮기고, 팀장이 끝냈다고 보고해 PM 이 그 보고를 받은 때까지. */
  async function reported() {
    const t = await started(), worker = await withWorker(t);
    await t.orch.sendUserMessage(t.project.id, { text: "영수증 만들어 줘" });
    await until(() => t.runner.isBusy(t.pm.id), "총괄이 받음");
    await t.call(t.pm, "team_assign", { member: worker.handle, text: "영수증 화면 만들기", user_quote: "영수증 만들어 줘" });
    await t.call(t.pm, "post", { kind: "진행", title: "맡겼습니다" });
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(worker.id), "팀장이 받음");
    adopt(t);
    void t.orch.pump(t.pm.id);
    await asPm(t);
    await t.call(worker, "post", { kind: "완료", title: "영수증 화면을 만들었습니다", body: "시험 통과" });
    t.runner.end(worker.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).some(text => text.includes("영수증 화면을 만들었습니다")), "PM 이 보고를 받음");
    return t;
  }
  const asked = (t: Live) => t.runner.textsTo(t.pm.id).filter(text => text.includes("대표가 전에 맡긴 일의 결과"));

  test("T6 전환 앞에 맡긴 일이 끝났는데 PM 이 대표에게 알리지 않으면 한 번 묻고, 그래도 없으면 비서에게 알린다", async () => {
    const t = await reported();
    t.runner.end(t.pm.id);
    await until(() => asked(t).length === 1, "보완 요청");
    expect(asked(t)[0]).toContain("결제 연동 「영수증 화면을 만들었습니다」");
    t.runner.end(t.pm.id);
    const alerts = () => t.db.query<{ text: string }, []>("SELECT text FROM owner_digest_items WHERE kind = 'member_alert'").all().map(r => r.text);
    await until(() => alerts().length > 0, "비서에게 알림");
    expect(alerts()[0]).toContain("대표가 전에 맡긴 일의 결과");
    await Bun.sleep(50);
    expect(asked(t)).toHaveLength(1);
  });

  test("T6 요청 번호 없이라도 owner_notify 를 남겼으면 묻지 않는다", async () => {
    const t = await reported();
    await t.call(t.pm, "owner_notify", { kind: "완료", title: "영수증 화면이 됐습니다", body: "눌러 보실 수 있습니다" });
    t.runner.end(t.pm.id);
    await Bun.sleep(80);
    expect(asked(t)).toHaveLength(0);
  });
});

describe("옮기는 때", () => {
  test("대표가 글을 보내면 그 글부터 비서가 받는다", async () => {
    const t = await started({ secretaryAlways: true });
    const message = await t.orch.sendUserMessage(t.project.id, { text: "로고 바꿔 줘" }), secretary = t.store.getSecretary(t.project.id)!;
    expect(adoptionOf(t.store, t.project.id)).toMatchObject({ via: "upgrade", carried: [] });
    expect(t.store.listDeliveriesByRef("message", message.id, t.project.id).map(d => d.memberId)).toEqual([secretary.id]);
    await until(() => t.runner.textsTo(secretary.id).some(text => text.includes("로고 바꿔 줘")), "비서가 받음");
    await asPm(t);
  });

  test("30초 점검도 옮기고, 실패가 이어지면 간격을 벌린다", async () => {
    const t = await started({ secretaryAlways: true }), now = Date.now();
    const broken = t.store.createMember.bind(t.store);
    let tried = 0;
    t.store.createMember = (() => { tried++; throw new Error("막힘"); }) as typeof t.store.createMember;
    t.orch.adoption.tick(now);
    t.orch.adoption.tick(now + 10_000);
    expect(tried).toBe(1);
    t.orch.adoption.tick(now + 31_000);
    expect(tried).toBe(2);
    t.orch.adoption.tick(now + 62_000); // 두 번 실패했으니 1분을 기다린다
    expect(tried).toBe(2);
    t.orch.adoption.tick(now + 95_000);
    expect(tried).toBe(3);
    expect(t.store.secretaryModeOn(t.project.id)).toBe(false);
    t.store.createMember = broken;
    t.orch.adoption.tick(now + 400_000);
    expect(waitingAdoption(t.store, true)).toEqual([]);
    await asPm(t);
  });

  test("남은 프로젝트가 여럿이어도 점검 한 번, 대표 글 한 번에 사본 하나로 함께 옮긴다", async () => {
    for (const how of ["점검", "대표 글"]) {
      const t = await started({ secretaryAlways: true }), more = [1, 2, 3].map(n => t.store.createProject({ name: `가게 ${n}`, cwd: t.work }).id);
      const dir = realpathSync(join(t.config.dbPath, "..")), baks = () => readdirSync(dir).filter(name => name.includes("before-secretary"));
      expect(waitingAdoption(t.store, true)).toHaveLength(4);
      if (how === "점검") t.orch.adoption.tick(); else await t.orch.sendUserMessage(t.project.id, { text: "로고 바꿔 줘" });
      expect(waitingAdoption(t.store, true)).toEqual([]);
      expect(baks().length).toBeLessThanOrEqual(1);
      expect(new Set([t.project.id, ...more].map(id => adoptionOf(t.store, id)!.backup)).size).toBe(1);
      await asPm(t);
    }
  });

  test("보관함에서 꺼내면 옮긴다", async () => {
    const t = await started({ secretaryAlways: true });
    await t.orch.patchProject(t.project.id, { archived: true });
    expect(t.store.secretaryModeOn(t.project.id)).toBe(false);
    await t.orch.patchProject(t.project.id, { archived: false });
    expect(adoptionOf(t.store, t.project.id)).toMatchObject({ via: "unarchive" });
  });

  test("새 프로젝트는 처음부터 비서와 일하고, 총괄은 처음부터 PM 으로 뜬다. 옮긴 것이 없어 인사도 사본도 처음 값 바꾸기도 없다", async () => {
    const t = setup({ secretaryAlways: true });
    const { id } = await t.orch.createProject({ name: "새 가게", cwd: t.work, goal: "가게 만들기", startConductor: true, chiefCli: "codex" });
    expect(t.store.getSecretaryMode(id)).toMatchObject({ enabled: true, cli: "codex" });
    expect(adoptionOf(t.store, id)).toEqual({ at: expect.any(String), via: "create", before: null, leadId: null, carried: [], carriedDecisions: [], greetingId: null, backup: null });
    expect(waitingAdoption(t.store, true)).not.toContain(id);
    const lead = t.store.getConductor(id)!;
    await until(() => opened(t, lead).length === 1, "총괄 시작");
    expect(t.store.getAppliedConfig(lead.id)?.roleMode).toBe("pm");
    expect(t.store.requireProject(id).flow).toMatchObject({ briefing: true, suggestions: true });
    expect(t.store.requireProject(id).flow).not.toHaveProperty("commitWithoutAsking");
    await t.orch.sendUserMessage(id, { text: "안녕" });
    await until(() => { const secretary = t.store.getSecretary(id); return !!secretary && t.runner.textsTo(secretary.id).some(text => text.includes("안녕")); }, "첫 글에 비서가 뜸");
  });

  test("만들 때 고른 비서의 AI 로 처음부터 시작한다. 총괄의 AI 로 떴다가 바뀌지 않는다", async () => {
    const t = setup({ secretaryAlways: true });
    const { id } = await t.orch.createProject({ name: "새 가게", cwd: t.work, startConductor: true, chiefCli: "claude", secretaryCli: "codex" });
    expect(t.store.getSecretaryMode(id)).toMatchObject({ enabled: true, cli: "codex" });
    await t.orch.sendUserMessage(id, { text: "안녕" });
    await until(() => t.runner.starts.some(s => s.memberId === t.store.getSecretary(id)?.id), "비서 시작");
    expect(t.runner.starts.filter(s => s.memberId === t.store.getSecretary(id)!.id).map(s => s.cli)).toEqual(["codex"]);
    expect(t.store.getConductor(id)!.cli).toBe("claude");
  });

  test("옮기지 못한 프로젝트에서 '다시 시도'를 누르면 옛 켜기가 아니라 전환을 다시 한다. 또 못 하면 까닭 있는 503 이고 총괄이 계속 답한다", async () => {
    const t = await started({ secretaryAlways: true }), create = t.store.createMember.bind(t.store);
    t.store.createMember = (input => { if (input.kind === "secretary") throw new Error("디스크가 가득 참"); return create(input); }) as typeof t.store.createMember;
    await expect(t.orch.setSecretaryMode(t.project.id, { enabled: true })).rejects.toMatchObject({ status: 503, code: "secretary_adopt_failed" });
    expect(t.store.secretaryModeOn(t.project.id)).toBe(false);
    t.store.createMember = create;
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(adoptionOf(t.store, t.project.id)).toMatchObject({ via: "upgrade" });
    // 옛 켜기로 켜졌으면 처음 값이 다르다.
    expect(t.store.requireProject(t.project.id).flow).toMatchObject({ briefing: false, suggestions: false, commitWithoutAsking: false });
    await asPm(t);
  });

  test("옛 실행기에 멈춘 PM 은 비서의 판 요약에 보인다: 맡겼다고 말하고 시작되지 않는 일이 없게", async () => {
    const t = await started({ secretaryAlways: true }), secretary = adopt(t), line = () => boardDigest(t.store, secretary).text.split("\n").find(row => row.startsWith("- PM"))!;
    expect(line()).not.toContain("옛 세션");
    t.db.query("UPDATE members SET backend = 'headless' WHERE id = ?").run(t.pm.id);
    expect(line()).toContain("옛 세션이라 맡긴 일을 시작하지 못함");
  });

  test("문지기가 꺼져 있으면 어느 자리도 옮기지 않는다", async () => {
    const t = await started();
    const { id } = await t.orch.createProject({ name: "새 가게", cwd: t.work });
    await t.orch.sendUserMessage(t.project.id, { text: "로고 바꿔 줘" });
    t.orch.adoption.tick();
    await t.orch.patchProject(id, { archived: true });
    await t.orch.patchProject(id, { archived: false });
    expect(t.db.query("SELECT key FROM settings WHERE key IN ('secretaryMode','secretaryAdoption','secretaryAdoptionFailed')").all()).toEqual([]);
    expect(t.db.query("SELECT 1 FROM members WHERE kind = 'secretary'").all()).toEqual([]);
  });
});

/** 비서 없이 쓰던 서버의 DB(가게에는 하던 일, 그 밖의 곳은 대표 글 하나씩). 폴더는 실제로 있는 곳이다. */
function oldHome(more: (db: Database, at: (minutes: number) => string) => void = () => {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-adopt-flow-")));
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0", IAMCEO_HERDR_SOCKET: join(home, "no.sock"), IAMCEO_CORE_SOCKET: join(home, "no-core.sock"),
    IAMCEO_CORE_BIN: "/usr/bin/false", IAMCEO_CLAUDE_BIN: "/usr/bin/false", IAMCEO_CODEX_BIN: "/usr/bin/false", IAMCEO_GEMINI_BIN: "/usr/bin/false" };
  updateConfigFile({ hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), db = OLD_SHAPES[3]!.build(config.dbPath);
  fillOldServer(db);
  db.query("UPDATE projects SET cwd = ?").run(home);
  db.query("UPDATE members SET cwd = ?").run(home);
  more(db, minutes => new Date(Date.now() - minutes * 60_000).toISOString());
  db.close();
  return config;
}

test("T13 프로젝트 30개를 올려도 미리 띄우는 비서는 셋까지, 한 번에 하나다. 소식이 한꺼번에 와도 하나씩 뜬다", async () => {
  const ids = Array.from({ length: 30 }, (_, i) => `p${i}`);
  const config = oldHome((db, at) => ids.forEach((id, i) => {
    insertRow(db, "projects", { id, name: `곳 ${i}`, cwd: "/", backend: "core", permission_mode: "default", runner_enabled: 1, chief_cli: "claude", created_at: at(9_000), updated_at: at(60) });
    insertRow(db, "messages", { id: `m_${id}`, project_id: id, at: at(100 + i), mine: 1, who: "", kind: "나", title: "", body: "글", attachments: "[]" });
  }));
  const db = openDb(config.dbPath);
  db.query("UPDATE projects SET cwd = ?").run(config.home);
  db.close();
  const runner = new FakeRunner(), start = runner.start.bind(runner), order: string[] = [];
  let opening = 0, most = 0, orch!: Orchestrator;
  runner.start = async (member, opts) => {
    order.push(member.id);
    most = Math.max(most, ++opening);
    await Bun.sleep(10);
    try { return await start(member, opts); } finally { opening--; }
  };
  const runtime = await startOpsRuntime(config, { secretaryAlways: true, client: { send: async () => ({ state: "accepted", reason: "accepted", status: 200 }), status: () => [], close() {} },
    createOrchestrator: (settings, store, overrides) => {
      runner.store = store;
      expect(runner.starts).toEqual([]);
      return orch = new Orchestrator({ ...overrides?.orchestrator, config: settings, store, runners: new Map([["core" as const, runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, secretaryChat: { gatherMs: 0, prepTurn: false } } });
    } });
  closers.push(() => runtime.stop());
  const { store } = runtime, kinds = () => order.map(id => store.requireMember(id)).map(m => `${m.kind} ${m.projectId}`);
  expect(runtime.adoption.adopted).toHaveLength(33);
  expect(runtime.adoption.failed).toEqual([]);
  // 가게의 비서는 옮겨 받은 대표 글 때문에 뜬다. 나머지는 최근에 말한 곳부터 셋이다.
  await until(() => order.length >= 4, "미리 띄우기");
  await Bun.sleep(80);
  expect(kinds()).toEqual(["secretary shop", "secretary p0", "secretary p1", "secretary p2"]);
  expect(most).toBe(1);

  const some = ids.slice(10, 14).map(id => store.getSecretary(id)!);
  for (const m of some) store.enqueue({ projectId: m.projectId, memberId: m.id, kind: "system", text: "[시스템] 소식", wake: true });
  await Promise.all(some.map(m => orch.pump(m.id)));
  await until(() => some.every(m => runner.textsTo(m.id).length > 0), "넷 모두 받음", 15_000);
  expect(most).toBe(1);
}, 30_000);

describe("T7 이어받기", () => {
  function handed(noise: number) {
    const config = oldHome((db, at) => {
      for (let i = 0; i < noise; i++) insertRow(db, "messages", { id: `n${i}`, project_id: "shop", at: at(3 - i / noise), mine: 0, member_id: "maker", who: "결제 담당", kind: "진행", title: "", body: `진행 ${i}`, attachments: "[]" });
      insertRow(db, "messages", { id: "n_system", project_id: "shop", at: at(2), mine: 0, who: "시스템", kind: "시스템", title: "", body: "서버가 다시 떴습니다", attachments: "[]" });
    });
    const db = openDb(config.dbPath), store = new Store(db, new Bus());
    closers.push(() => db.close());
    adoptAll({ store, home: config.home, dbPath: config.dbPath, since: Date.now(), always: true });
    return { store, secretary: store.getSecretary("shop")! };
  }
  for (const noise of [70, 500]) test(`팀장 글 ${noise}개 뒤에도 대표의 지시, 총괄의 답, 할 일, 진행판, 끝나지 않은 글, 규칙이 있다`, () => {
    const { store, secretary } = handed(noise), text = handoverText(store, secretary)!;
    for (const part of ["대표: 「결제 화면을 새로 만들어 줘」", "총괄(PM): 「결제 담당에게 맡겼습니다」", "대표의 안 끝난 할 일 1:\n· 「사업자 번호 알려 주기」", "진행판의 진행 중 1:\n· 「영수증 만들기」",
      "「영수증은 어떻게 돼?」", "최근: 「글은 짧게 쓴다」"]) expect(text).toContain(part);
    expect(text).toContain("총괄이 먼저 받아 답하는 중인 대표 글");
    expect(text).not.toContain("「진행 ");
    expect(text).not.toContain("서버가 다시 떴습니다");
    expect(boardDigest(store, secretary).text).toContain("결재 대기 1");
  });

  test("할 일과 끝나지 않은 글은 비서가 한 번 말한 뒤와 압축 뒤에는 싣지 않는다", () => {
    const { store, secretary } = handed(1);
    expect(handoverText(store, secretary, { compacted: true })).not.toContain("안 끝난 할 일");
    store.createMessage({ projectId: "shop", memberId: secretary.id, who: secretary.name, kind: "답변", body: "네, 확인했어요" });
    expect(handoverText(store, secretary)).not.toContain("안 끝난 할 일");
  });

  test("긴 대화는 오래된 것부터 줄이고 할 일은 줄이지 않는다", () => {
    const { store, secretary } = handed(1);
    for (let i = 0; i < 38; i++) store.createTodo({ projectId: "shop", who: "총괄", title: `할 일 ${i} ${"가".repeat(60)}` });
    // 찾기를 켠 비서의 이어받기 글은 더 길게 담는다. 넘치도록 총괄과의 대화를 더 넣는다.
    for (let i = 0; i < 40; i++) store.createMessage({ projectId: "shop", mine: true, who: "나", kind: "지시", body: `더 한 말 ${i} ${"나".repeat(400)}` });
    const text = handoverText(store, secretary)!;
    for (let i = 0; i < 38; i++) expect(text).toContain(`할 일 ${i} `);
    expect(text).not.toContain("대표: 「결제 화면을 새로 만들어 줘」");
  });
});

describe("T19 커밋은 예전처럼 묻는다", () => {
  const vars = { PROJECT: "가게", NAME: "담당", ROLE: "", CONDUCTOR: "총괄", SECRETARY_MODE: true } as const, FREE = "- 커밋: 대표가 정한 대로, 이 프로젝트에서는";
  test("옮긴 프로젝트의 PM 과 팀장 지침에는 묻지 않고 커밋하라는 줄이 없고, 고르지 않은 곳은 그대로다", () => {
    for (const kind of ["pm", "worker"] as const) {
      expect(renderRole(kind, vars)).toContain(FREE);
      const asks = renderRole(kind, { ...vars, ASK_COMMIT: true });
      expect(asks).not.toContain(FREE);
      expect(asks.split("\n")).toHaveLength(renderRole(kind, vars).split("\n").length - 1);
    }
    expect(renderRole("pm", { ...vars, ASK_COMMIT: true })).toContain("발송·커밋·푸시·삭제·비용에 관한 질문은 답을 알 것 같아도 절대 대신 답하지 않는다");
    expect(renderRole("worker", { ...vars, ASK_COMMIT: true })).toContain("착수, 커밋·푸시, 삭제");
    // 제 작업본 안의 커밋은 비서 모드와 상관없이 허락돼 있다.
    const own = { ...vars, ASK_COMMIT: true as const, WORKTREE: { profile: "own" as const, path: "/w", branch: "b", base: "main", project: "/p", out: "/o", setup: "" } };
    expect(renderRole("worker", own)).toContain("네 브랜치에는 승인 없이 커밋한다");
  });

  test("깨어 있던 팀장의 안내에도 그 줄이 없고, 뒤에 스위치를 바꾸면 다음 글과 함께 한 번 알린다", async () => {
    const t = await started(), worker = await withWorker(t);
    adopt(t);
    void t.orch.pump(t.pm.id);
    await asPm(t);
    expect(opened(t, t.pm).at(-1)!.rules).not.toContain(FREE);
    const say = async (text: string) => {
      t.runner.end(worker.id);
      t.store.enqueue({ projectId: t.project.id, memberId: worker.id, kind: "system", text: `[시스템] ${text}`, wake: true });
      await t.orch.pump(worker.id);
      await until(() => t.runner.textsTo(worker.id).some(x => x.includes(text)), text);
      return t.runner.textsTo(worker.id).find(x => x.includes(text))!;
    };
    const first = await say("첫째");
    expect(first).toContain("비서 모드로 바뀌었습니다");
    expect(first).not.toContain(FREE);
    expect(t.store.requireProject(t.project.id).flow).toMatchObject({ commitWithoutAsking: false });
    await projectFlows(t.store).set(t.project.id, { commitWithoutAsking: true });
    expect(await say("둘째")).toContain(commitFreelyText());
    await projectFlows(t.store).set(t.project.id, { commitWithoutAsking: false });
    expect(await say("셋째")).toContain("커밋도 대표가 커밋하라고 했거나 승인한 때만 한다");
    expect(await say("넷째")).not.toContain("커밋 규칙을 바꿨습니다");
  });
});
