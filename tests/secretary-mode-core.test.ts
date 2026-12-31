// 0.3.0 비서 모드 1단계(.pumasi/secretary/SPEC-0.3.0.md S1·S2·S3·S6).
// - S1: 모드 켜기·끄기(비서 생성·잠재움, PM roleMode 로 같은 대화 다시 열기, chief_cli 안 덮임, 본사 거절, 비서 닫기 거절, 동시 실행 상한 밖).
// - S2: 대표 글은 비서가 받는다(targetMemberId null 저장), 비상구(PM·팀장 직접), 비서가 없으면 띄우기, 고아 대표 글·send_to_conductor 복구도 비서로.
// - S3: 채널(PM·팀장 글은 팀 소식, 대표·비서 글은 대표 대화, 모드 꺼짐은 늘 대표 대화), 쪽 읽기 scope owner·team, 팀 소식의 완료·막힘 푸시 안 남.
// - S6: 비서가 당한 사건은 PM 에게 보내지 않고 대표 대화에 남는다. 팀장이 당한 것은 지금처럼 PM 에게. PM 에게는 '대표에게 알려라' 대신 owner_notify.
// 실행기는 가짜(core 처럼 도는 턴에 끼워 넣지 못한다), 저장소·전달 펌프·도구는 진짜다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_HEADERS, type Backend, type Member, type SecretaryModeResult } from "../shared/types.ts";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { DeliveryRecovery } from "../server/delivery-recovery.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator, restartWakeOrder, type OrchestratorTimings } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { changeProjectRule } from "../server/project-rules.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { isPm, PM_TELL_OWNER, tellOwnerLine } from "../server/secretary.ts";
import { ApiError, Store } from "../server/store.ts";

/** 운영의 CoreRunner 처럼 돌고 있는 턴에 끼워 넣지 못하는 가짜 실행기. 띄울 때의 CLI·이어 열기·지침 파일을 적어 둔다. */
class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  starts: { memberId: string; cli: string; resume: boolean; rules: string }[] = [];
  stops: string[] = [];
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, o: StartOpts) {
    this.starts.push({ memberId: m.id, cli: m.cli ?? "claude", resume: o.resume, rules: readFileSync(o.systemPromptFile, "utf8") });
    return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${this.starts.length}` };
  }
  sessionExists() { return true; }
  /** 있기만 하면 된다: 서버는 설정이 바뀐 core 세션을 같은 대화로 다시 연다(switchProvider). */
  async applyConfig(): Promise<SendResult> { throw new Error("core 는 같은 대화로 다시 연다"); }
  async send(m: RunnerMember, text: string): Promise<SendResult> {
    this.sent.push({ memberId: m.id, text });
    this.busy.add(m.id);
    const dispatch = this.store?.listDispatches(m.id).find(d => d.wireText === text && d.transportState === "write_started");
    return { ok: true, ...(dispatch ? { receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" as const } } : {}) };
  }
  isBusy(id: string) { return this.busy.has(id); }
  async compact(): Promise<SendResult> { return { ok: true, started: false }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt(m: RunnerMember) { setTimeout(() => this.end(m.id), 0); }
  async stop(m: RunnerMember) { this.busy.delete(m.id); this.stops.push(m.id); }
  async screen() { return ""; }
  on(cb: (e: RunnerEvent) => void) { this.cb = cb; }
  async shutdown() {}
  end(memberId: string) {
    this.busy.delete(memberId);
    this.cb({ type: "turn_end", memberId, finalText: "", isError: false });
  }
  fail(memberId: string, errorText: string) {
    this.busy.delete(memberId);
    this.cb({ type: "turn_end", memberId, finalText: "", isError: true, errorText });
  }
  textsTo(memberId: string) { return this.sent.filter(s => s.memberId === memberId).map(s => s.text); }
}

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const until = async (cond: () => boolean, label: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${label} 시간 초과`);
    await Bun.sleep(5);
  }
};

/**
 * 0.4.0: 서버가 어느 쪽인지 분명히 고른다. setup·started 는 비서가 없는 프로젝트에서 비서를 켜고 끄는 길을 보므로 서버가 저절로 옮기지 않는다.
 * secretaryOn 은 운영의 새 프로젝트처럼 만들 때부터 비서와 일한다(born). 끄기를 보는 시험은 secretaryAlways: false 를 넘긴다: 이제 서버는 끄기를 거절한다.
 */
function setup(opts: { timings?: Partial<OrchestratorTimings>; runnerEnabled?: boolean; secretaryAlways?: boolean; born?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-sec-")));
  const work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-sec-work-")));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/false" }, env);
  const config = loadConfig(env);
  const db = openDb(config.dbPath);
  const push = new PushStore(db);
  const bus = new Bus();
  const store = new Store(db, bus, new PushEventRecorder(push));
  const runner = new FakeRunner();
  runner.store = store;
  store.patchSettings({ backend: "core" });
  // 0.3.1(C2): 비서가 받는 대표 글 모으기(1.8초)는 이 틀에서 끈다(모으기는 tests/v031-secretary-conversation.test.ts 가 본다).
  // 재실측 문제 14: 띄울 때의 준비 턴(운영 기본 켬)도 끈다(준비 턴은 tests/v031-engine2.test.ts 가 본다).
  const orch = new Orchestrator({ config, store, secretaryAlways: opts.secretaryAlways ?? false, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, secretaryChat: { gatherMs: 0, prepTurn: false }, ...opts.timings } });
  closers.push(() => orch.shutdown());
  const project = store.createProject({ name: "시범 웹", cwd: work, runnerEnabled: opts.runnerEnabled ?? true });
  if (opts.born) orch.adoption.created(project.id, "gemini");
  const call = (member: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(member.id), name, args);
  return { home, work, config, db, bus, push, store, runner, orch, project, call };
}

/** 총괄을 시작하고(진짜 띄우기) 첫 펌프까지 끝낸 프로젝트. */
async function started(opts: Parameters<typeof setup>[0] = {}) {
  const t = setup(opts);
  const pm = await t.orch.startConductor(t.project.id);
  await t.orch.pump(pm.id);
  return { ...t, pm: t.store.requireMember(pm.id) };
}

/** 비서 모드를 켠 프로젝트. 총괄(PM)이 roleMode pm 으로 다시 열릴 때까지 기다린다. */
async function secretaryOn(opts: Parameters<typeof setup>[0] = {}) {
  const always = opts.secretaryAlways ?? true, t = await started({ ...opts, secretaryAlways: always, born: always });
  const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true });
  const secretary = t.store.getSecretary(t.project.id)!;
  await until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm" && !t.runner.isBusy(t.pm.id), "PM 다시 열기");
  await until(() => t.store.listPending(t.pm.id).every(d => !d.wake) && t.store.listPending(secretary.id).every(d => !d.wake), "대기열 비움");
  return { ...t, result, secretary };
}

const channelOf = (store: Store, id: string) => store.requireMessage(id).channel ?? null;

describe("S1 비서 모드 켜기·끄기", () => {
  test("켜면 비서(종류 secretary·핸들 secretary·이름 '<프로젝트> 비서'·기본 Gemini, 프로젝트 폴더)를 띄우고 Project.secretary 를 싣는다. 총괄 CLI 는 그대로다", async () => {
    const t = await started();
    expect(t.store.getSecretaryMode(t.project.id)).toEqual({ enabled: false, cli: "gemini" });
    expect(t.store.requireProject(t.project.id).secretary).toBeUndefined();
    const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    expect(secretary).toMatchObject({ kind: "secretary", handle: "secretary", name: "시범 웹 비서", cli: "gemini", cwd: t.work, origin: "runner" });
    expect(result.mode).toEqual({ enabled: true, cli: "gemini" });
    // 0.3.1(R2·R3): 요청판 요약과 결정 기록의 판(살아 있는 수|마지막 바뀐 때)도 싣는다.
    expect(result.project.secretary).toEqual({ enabled: true, cli: "gemini", memberId: secretary.id, pmId: t.pm.id, requests: { open: 0, blocked: 0, updatedAt: null, lines: { blocked: 0, going: 0, held: 0 } }, recordRevision: "0|", character: "aing" });
    expect(t.store.chiefCli(t.project.id)).toBe("claude");
    // 대표 글을 받는 쪽은 비서, getConductor 는 그대로 PM 이다.
    expect(t.store.getOwnerFacing(t.project.id)?.id).toBe(secretary.id);
    expect(t.store.getConductor(t.project.id)?.id).toBe(t.pm.id);
    // 비서는 비서 지침(자리표시가 남지 않은)으로 뜬다.
    const launch = t.runner.starts.find(s => s.memberId === secretary.id)!;
    expect(launch.cli).toBe("gemini");
    expect(launch.rules).toContain("비서");
    expect(launch.rules).not.toMatch(/\{\{[^}]*\}\}/);
  });

  test("본사는 켤 수 없다(secretary_hq_unsupported). 끌 때는 막지 않는다", async () => {
    const t = setup();
    try { t.store.setSecretaryMode("hq", { enabled: true }); throw new Error("거절되어야 한다"); }
    catch (e) { expect(e).toBeInstanceOf(ApiError); expect((e as ApiError).code).toBe("secretary_hq_unsupported"); }
    // 본사 AI(root)가 있는 프로젝트도 본사로 본다.
    const other = t.store.createProject({ name: "본사 같은 곳", cwd: t.work });
    t.store.createMember({ projectId: other.id, handle: "root", name: "본사 AI", kind: "root" });
    expect(() => t.store.setSecretaryMode(other.id, { enabled: true })).toThrow(ApiError);
    await expect(t.orch.setSecretaryMode("hq", { enabled: true })).rejects.toMatchObject({ code: "secretary_hq_unsupported" });
    expect(t.store.getSecretaryMode("hq").enabled).toBe(false);
    expect(t.store.setSecretaryMode("hq", { enabled: false }).enabled).toBe(false);
  });

  test("켜면 총괄(PM)이 쉬는 때 roleMode pm 으로 같은 대화로 다시 열리고, 끄면 비서는 잠들고(명부에 남는다) 총괄은 roleMode 없이 다시 열린다", async () => {
    const t = await started();
    const session = t.pm.sessionId;
    expect(t.store.getAppliedConfig(t.pm.id)).not.toHaveProperty("roleMode");
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm", "PM 으로 다시 열기");
    expect(t.store.requireMember(t.pm.id).sessionId).toBe(session);
    expect(t.runner.starts.filter(s => s.memberId === t.pm.id).at(-1)!.resume).toBe(true);
    // 인계 글에 역할 변경이 적힌다(깨우지 않는 시스템 글).
    expect(t.store.listPending(t.pm.id).some(d => d.kind === "system" && !d.wake && d.text.includes("역할 변경: 비서 모드가 켜져 PM 이"))).toBe(true);
    const secretary = t.store.getSecretary(t.project.id)!;
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(t.store.requireMember(secretary.id).status).toBe("asleep");
    expect(t.store.getSecretary(t.project.id)?.id).toBe(secretary.id);
    expect(t.store.requireProject(t.project.id).secretary).toBeUndefined();
    await until(() => !!t.store.getAppliedConfig(t.pm.id) && !("roleMode" in t.store.getAppliedConfig(t.pm.id)!), "총괄로 되돌려 다시 열기");
    expect(t.store.requireMember(t.pm.id).sessionId).toBe(session);
    // 다시 켜면 잠든 비서를 같은 세션으로 깨운다(새 비서를 만들지 않는다).
    const before = t.store.requireMember(secretary.id).sessionId;
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.listMembers(t.project.id).filter(m => m.kind === "secretary")).toHaveLength(1);
    expect(t.store.requireMember(secretary.id)).toMatchObject({ status: "idle", sessionId: before });
  });

  test("모드가 꺼진 프로젝트의 총괄 적용 기록에는 roleMode 칸이 없고, 다른 프로젝트의 모드에 흔들리지 않는다", async () => {
    const t = await started();
    const other = t.store.createProject({ name: "다른 곳", cwd: t.work });
    t.store.setSecretaryMode(other.id, { enabled: true });
    expect(Object.keys(t.store.getAppliedConfig(t.pm.id)!)).not.toContain("roleMode");
    expect(t.store.messageChannelFor(t.project.id, t.pm.id)).toBeNull();
  });

  test("켜진 채 cli 만 바꾸면 비서의 CLI 만 바뀐다(projects.chief_cli 는 그대로). 꺼진 채 바꾸면 저장만 하고, 켤 때 잠든 비서를 새 CLI 로 연다", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    const result = await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "codex" });
    expect(result.mode).toEqual({ enabled: true, cli: "codex" });
    expect(t.store.requireMember(t.secretary.id).cli).toBe("codex");
    expect(t.store.chiefCli(t.project.id)).toBe("claude");
    expect(t.store.requireMember(t.pm.id).cli).toBe("claude");
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect((await t.orch.setSecretaryMode(t.project.id, { enabled: false, cli: "claude" })).mode).toEqual({ enabled: false, cli: "claude" });
    expect(t.store.requireMember(t.secretary.id)).toMatchObject({ cli: "codex", status: "asleep" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.requireMember(t.secretary.id)).toMatchObject({ cli: "claude", status: "idle" });
    expect(t.runner.starts.filter(s => s.memberId === t.secretary.id).at(-1)).toMatchObject({ cli: "claude", resume: false });
    expect(t.store.chiefCli(t.project.id)).toBe("claude");
  });

  test("비서는 닫을 수 없다(secretary_close_refused). 총괄 닫기 거절은 그대로다", async () => {
    const t = await secretaryOn();
    await expect(t.orch.closeMember(t.secretary.id)).rejects.toMatchObject({ code: "secretary_close_refused" });
    await expect(t.orch.closeMember(t.pm.id)).rejects.toMatchObject({ code: "lead_close_refused" });
  });

  test("끄면 비서 앞에 남은 대표 글(아직 넣지 않은 것)을 총괄에게 옮긴다", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    await t.orch.sendUserMessage(t.project.id, { text: "첫 말: 지금 무엇을 하나요" });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("첫 말")), "비서가 첫 말을 받음");
    // 비서가 일하는 중이라 둘째 말은 대기열에 남는다.
    const second = await t.orch.sendUserMessage(t.project.id, { text: "둘째 말: 회원가입 화면도 봐 주세요" });
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === second.id)).toBe(true);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === second.id)).toBe(false);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("둘째 말: 회원가입 화면도 봐 주세요")), "총괄이 둘째 말을 받음");
    expect(t.runner.textsTo(t.pm.id).find(x => x.includes("둘째 말"))).toContain('[대표] "둘째 말');
    expect(t.store.requireMember(t.secretary.id).status).toBe("asleep");
  });

  test("동시 실행 상한이 다 차도 대표 글은 비서에게 바로 들어간다(비서는 상한 밖)", async () => {
    const t = await secretaryOn();
    t.store.patchSettings({ maxConcurrentTurns: 1 });
    const w = (await t.orch.addMember(t.project.id, { name: "화면 담당", handle: "ui" })).member;
    await t.orch.assign(t.project.id, w.handle, { text: "앞 일" });
    await until(() => t.store.requireMember(w.id).status === "working", "팀장 일하는 중");
    await t.orch.sendUserMessage(t.project.id, { text: "상한과 상관없이 바로 답해 주세요" });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("상한과 상관없이")), "비서가 바로 받음");
  });

  test("서버 재시작 때 다시 여는 차례는 비서 → PM → 팀장이다(비서가 없으면 예전 차례 그대로)", () => {
    const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 0, 0, n)).toISOString();
    const members = [
      { id: "w1", kind: "worker" as const, createdAt: at(1) },
      { id: "sec", kind: "secretary" as const, createdAt: at(3) },
      { id: "pm", kind: "conductor" as const, createdAt: at(2) },
      { id: "w0", kind: "worker" as const, createdAt: at(0) },
    ];
    expect(restartWakeOrder(members).map(m => m.id)).toEqual(["sec", "pm", "w0", "w1"]);
    expect(restartWakeOrder(members.filter(m => m.kind !== "secretary")).map(m => m.id)).toEqual(["pm", "w0", "w1"]);
  });
});

describe("S2 대표 글 받는 길", () => {
  test("대표 글은 비서가 받고(targetMemberId null 저장), PM 에게는 사본이 가지 않는다. 비서를 골라 보내도 같다", async () => {
    const t = await secretaryOn();
    const pmBefore = t.runner.textsTo(t.pm.id).length;
    const message = await t.orch.sendUserMessage(t.project.id, { text: "로그인 화면이 깨져요" });
    expect(message.targetMemberId).toBeNull();
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("로그인 화면이 깨져요")), "비서가 받음");
    expect(t.runner.textsTo(t.secretary.id).find(x => x.includes("로그인 화면이 깨져요"))).toContain('[대표] "로그인 화면이 깨져요"');
    t.runner.end(t.secretary.id);
    const chosen = await t.orch.sendUserMessage(t.project.id, { text: "비서를 골라 쓴 말", targetMemberId: t.secretary.id });
    expect(chosen.targetMemberId).toBeNull();
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("비서를 골라 쓴 말")), "비서가 받음");
    expect(t.runner.textsTo(t.secretary.id).find(x => x.includes("비서를 골라 쓴 말"))).not.toContain("[대표 직접]");
    expect(t.runner.textsTo(t.pm.id).slice(pmBefore).some(x => x.includes("로그인 화면") || x.includes("비서를 골라"))).toBe(false);
    expect(t.store.listPending(t.pm.id).some(d => d.text.includes("로그인 화면") || d.text.includes("비서를 골라"))).toBe(false);
  });

  test("비상구: PM 을 고르면 PM 에게 직접, 팀장을 고르면 그 팀장에게 직접(PM 에게는 깨우지 않는 사본). 비서에게는 가지 않는다", async () => {
    const t = await secretaryOn();
    const w = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" })).member;
    await t.orch.pump(w.id);
    const toPm = await t.orch.sendUserMessage(t.project.id, { text: "PM 에게 직접: 배포 멈춰", targetMemberId: t.pm.id });
    expect(toPm.targetMemberId).toBe(t.pm.id);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("PM 에게 직접: 배포 멈춰")), "PM 이 받음");
    expect(t.runner.textsTo(t.pm.id).find(x => x.includes("배포 멈춰"))).toContain("[대표 직접]");
    const toWorker = await t.orch.sendUserMessage(t.project.id, { text: "결제 팀장에게 직접: 환불 먼저", targetMemberId: w.id });
    expect(toWorker.targetMemberId).toBe(w.id);
    await until(() => t.runner.textsTo(w.id).some(x => x.includes("환불 먼저")), "팀장이 받음");
    // PM 에게는 깨우지 않는 사본(지금 그대로). PM 이 아직 일하는 중이면 대기열에, 아니면 다음 봉투에 실려 있다.
    const copied = () => t.store.listPending(t.pm.id).some(d => d.kind === "system" && !d.wake && d.text.includes(`#${toWorker.id}`))
      || t.runner.textsTo(t.pm.id).some(x => x.includes(`직접 지시했습니다 #${toWorker.id}`));
    expect(copied()).toBe(true);
    expect(t.runner.textsTo(t.secretary.id).some(x => x.includes("배포 멈춰") || x.includes("환불 먼저"))).toBe(false);
  });

  test("모드가 켜졌는데 비서가 없으면 대표 글을 받을 비서를 띄운다", async () => {
    const t = await started();
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.getSecretary(t.project.id)).toBeNull();
    const message = await t.orch.sendUserMessage(t.project.id, { text: "비서 없는 때의 첫 말" });
    const secretary = t.store.getSecretary(t.project.id)!;
    expect(secretary.kind).toBe("secretary");
    await until(() => t.runner.textsTo(secretary.id).some(x => x.includes("비서 없는 때의 첫 말")), "띄운 비서가 받음");
    expect(message.targetMemberId).toBeNull();
    expect(t.runner.textsTo(t.pm.id).some(x => x.includes("비서 없는 때의 첫 말"))).toBe(false);
  });

  test("실행이 꺼진 때 멈춘 대표 글(고아)은 총괄을 시작하면 비서에게 넘어간다", async () => {
    const t = setup({ runnerEnabled: false });
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const held = await t.orch.sendUserMessage(t.project.id, { text: "실행 꺼진 때 남긴 말" });
    expect(held.delivery).toBe("held");
    const pm = await t.orch.startConductor(t.project.id);
    const secretary = t.store.getSecretary(t.project.id)!;
    expect(secretary).not.toBeNull();
    await until(() => t.runner.textsTo(secretary.id).some(x => x.includes("실행 꺼진 때 남긴 말")), "비서가 고아 글을 받음");
    expect(t.runner.textsTo(pm.id).some(x => x.includes("실행 꺼진 때 남긴 말"))).toBe(false);
  });

  test("받는 이 없이 실패한 옛 대표 글의 '총괄에게 보내기'(send_to_conductor)는 비서 모드면 비서에게 넣는다", () => {
    const db = openDb(":memory:");
    closers.push(() => db.close());
    const store = new Store(db, new Bus());
    const project = store.createProject({ name: "복구 시험", cwd: "/private/tmp/iamceo-sec-recover" });
    const pm = store.createMember({ projectId: project.id, handle: "lead", name: "복구 시험 총괄", kind: "conductor" });
    const secretary = store.createMember({ projectId: project.id, handle: "secretary", name: "비서", kind: "secretary" });
    const message = store.createMessage({ projectId: project.id, mine: true, kind: "나", body: "옛날에 실패한 말", delivery: "failed" });
    const recovery = new DeliveryRecovery({ store, runner: () => { throw new Error("실행기에 쓰지 않는다"); } });
    const send = () => recovery.recoverUnassignedMessage(message.id, { operationId: randomUUID(), expectedVersion: 0, action: "send_to_conductor" });
    store.setSecretaryMode(project.id, { enabled: true });
    const result = send();
    expect(result.outcome).toBe("send_scheduled");
    expect(store.requireDelivery(result.deliveryId!).memberId).toBe(secretary.id);
    expect(store.requireDelivery(result.deliveryId!).memberId).not.toBe(pm.id);
  });
});

describe("S3 채널(대표 대화 / 팀 소식)", () => {
  test("모드 켜진 프로젝트: PM·팀장 글은 팀 소식, 비서 글·대표 글·직원 없는 시스템 글은 대표 대화", async () => {
    const t = await secretaryOn();
    const w = (await t.orch.addMember(t.project.id, { name: "화면 문구", handle: "copy" })).member;
    const pmPost = await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "진행", title: "화면 문구 팀장에게 맡겼습니다" });
    const workerPost = await t.orch.recordPost(t.store.requireMember(w.id), { kind: "완료", title: "문구를 고쳤습니다" });
    const secretaryPost = await t.orch.recordPost(t.store.requireMember(t.secretary.id), { kind: "알림", title: "맡겼습니다" });
    const owner = await t.orch.sendUserMessage(t.project.id, { text: "고마워요" });
    const system = t.store.createMessage({ projectId: t.project.id, who: "시스템", kind: "시스템", body: "프로젝트 알림" });
    const aboutWorker = t.store.createMessage({ projectId: t.project.id, who: "시스템", kind: "시스템", body: "팀장 알림", about: w.id });
    const aboutSecretary = t.store.createMessage({ projectId: t.project.id, who: "시스템", kind: "시스템", body: "비서 알림", about: t.secretary.id });
    // 뒤 단계(S4)의 비서 요청 기록 글처럼 채널을 밝혀 쓰면 그대로 따른다(대표 글은 밝혀도 늘 대표 대화).
    const record = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "알림", title: "요청 #rq_test: 로그인 화면 고치기", channel: "team" });
    const ownerTeam = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "대표 글", channel: "team" });
    expect(channelOf(t.store, record.id)).toBe("team");
    expect(channelOf(t.store, ownerTeam.id)).toBeNull();
    expect(channelOf(t.store, pmPost.id)).toBe("team");
    expect(channelOf(t.store, workerPost.id)).toBe("team");
    expect(channelOf(t.store, secretaryPost.id)).toBeNull();
    expect(channelOf(t.store, owner.id)).toBeNull();
    expect(channelOf(t.store, system.id)).toBeNull();
    expect(channelOf(t.store, aboutWorker.id)).toBe("team");
    expect(channelOf(t.store, aboutSecretary.id)).toBeNull();
    // Message 에는 팀 소식일 때만 칸이 있다(대표 대화 글은 출시 앱이 받던 모양 그대로).
    expect(t.store.requireMessage(pmPost.id).channel).toBe("team");
    expect("channel" in t.store.requireMessage(owner.id)).toBe(false);
    // 쪽 읽기: owner 는 채널 없는 글, team 은 팀 소식. project·member 는 지금 그대로(전부).
    const ids = (scope: Parameters<Store["listMessagePage"]>[1]) => t.store.listMessagePage(t.project.id, { ...scope, limit: 500 }).items.map(m => m.id);
    const ownerIds = ids({ scope: { kind: "owner" } }), teamIds = ids({ scope: { kind: "team" } }), all = ids({ scope: { kind: "project" } });
    expect(ownerIds).toEqual(expect.arrayContaining([secretaryPost.id, owner.id, system.id, aboutSecretary.id]));
    expect(ownerIds).not.toContain(pmPost.id);
    expect(ownerIds).not.toContain(workerPost.id);
    expect(teamIds).toEqual(expect.arrayContaining([pmPost.id, workerPost.id, aboutWorker.id, record.id]));
    expect(teamIds.some(id => ownerIds.includes(id))).toBe(false);
    expect(all).toEqual(expect.arrayContaining([...ownerIds, ...teamIds]));
    expect(all.length).toBe(new Set([...ownerIds, ...teamIds]).size);
    expect(ids({ scope: { kind: "member", memberId: w.id } })).toContain(workerPost.id);
    // 쪽 이어 읽기 위치는 그 범위에 묶인다.
    const page = t.store.listMessagePage(t.project.id, { scope: { kind: "team" }, limit: 1 });
    expect(page.scope).toEqual({ kind: "team" });
    expect(page.hasOlder).toBe(true);
    const older = t.store.listMessagePage(t.project.id, { scope: { kind: "team" }, limit: 500, cursor: page.nextCursor! });
    expect(older.items.every(m => m.channel === "team")).toBe(true);
    expect(() => t.store.listMessagePage(t.project.id, { scope: { kind: "owner" }, cursor: page.nextCursor! })).toThrow();
  });

  test("모드가 꺼진 프로젝트의 글은 늘 대표 대화다(채널 칸 없음), owner 범위는 모든 글, team 범위는 비었다", async () => {
    const t = await started();
    const w = (await t.orch.addMember(t.project.id, { name: "자료 정리", handle: "docs" })).member;
    const posts = [
      await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "진행", title: "맡겼습니다" }),
      await t.orch.recordPost(t.store.requireMember(w.id), { kind: "완료", title: "정리했습니다" }),
      t.store.createMessage({ projectId: t.project.id, who: "시스템", kind: "시스템", body: "팀장 알림", about: w.id, channel: "team" }),
    ];
    for (const post of posts) expect("channel" in t.store.requireMessage(post.id)).toBe(false);
    const all = t.store.listMessagePage(t.project.id, { limit: 500 }).items.map(m => m.id);
    expect(t.store.listMessagePage(t.project.id, { scope: { kind: "owner" }, limit: 500 }).items.map(m => m.id)).toEqual(all);
    expect(t.store.listMessagePage(t.project.id, { scope: { kind: "team" }, limit: 500 }).items).toEqual([]);
  });

  test("팀 소식 칸의 완료·막힘은 푸시하지 않는다. 비서 글의 완료·막힘은 글마다 푸시한다(0.3.4)", async () => {
    const t = await secretaryOn();
    const w = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" })).member;
    const grouped = () => t.db.query<{ message_id: string }, []>("SELECT message_id FROM push_report_group_reports").all().map(r => r.message_id);
    const events = () => t.push.listEvents().map(e => e.sourceKey);
    const workerDone = await t.orch.recordPost(t.store.requireMember(w.id), { kind: "완료", title: "결제 연동 끝" });
    const pmBlocked = await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "막힘", title: "키가 없어 멈춤" });
    const secretaryDone = await t.orch.recordPost(t.store.requireMember(t.secretary.id), { kind: "완료", title: "결제 연동이 끝났습니다" });
    const secretaryBlocked = await t.orch.recordPost(t.store.requireMember(t.secretary.id), { kind: "막힘", title: "키가 필요합니다" });
    expect(grouped()).not.toContain(workerDone.id);
    expect(events()).not.toContain(`report-blocked:${pmBlocked.id}`);
    expect(grouped()).not.toContain(secretaryDone.id);
    expect(events()).toEqual([`secretary:${secretaryDone.id}`, `secretary:${secretaryBlocked.id}`]);
  });

  test("PM 턴의 배정 확인 글은 팀 소식이다", async () => {
    const t = await secretaryOn();
    const w = (await t.orch.addMember(t.project.id, { name: "자료 정리", handle: "docs" })).member;
    // 비상구로 PM 에게 직접 보낸 글로 깬 턴에서 PM 이 맡긴다(대표 글로 깬 턴만 배정 확인 대상).
    const toPm = await t.orch.sendUserMessage(t.project.id, { text: "자료 정리 팀장에게 표를 다시 만들게 해 주세요", targetMemberId: t.pm.id });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(`#${toPm.id}`)), "PM 이 받음");
    await t.call(t.pm, "team_assign", { member: w.handle, text: "할 일: 표를 다시 만든다", user_quote: "자료 정리 팀장에게 표를 다시 만들게 해 주세요" });
    t.runner.end(t.pm.id);
    await until(() => t.store.listMessagePage(t.project.id, { limit: 500 }).items.some(m => m.id.startsWith("msg_delegation_ack_")), "배정 확인 글");
    const ack = t.store.listMessagePage(t.project.id, { limit: 500 }).items.find(m => m.id.startsWith("msg_delegation_ack_"))!;
    expect(ack.channel).toBe("team");
  });
});

describe("S6 비서 자신의 사건은 대표 쪽으로", () => {
  test("비서의 턴 오류는 대표 대화의 시스템 글로 남고 PM 에게 보내지 않는다. 팀장의 턴 오류는 지금처럼 PM 에게 보고되고 팀 소식에 남는다", async () => {
    const t = await secretaryOn();
    await t.orch.sendUserMessage(t.project.id, { text: "오늘 할 일 알려 주세요" });
    await until(() => t.runner.isBusy(t.secretary.id), "비서 일하는 중");
    const pmPending = t.store.listPending(t.pm.id).length;
    // 0.3.1(T11): 답 전 오류는 같은 글을 한 번 다시 넣고, 다시 넣은 턴도 오류면 대표 칸에 비서 말투의 안내 한 줄(CLI 원문은 비서 활동에만).
    const sent = t.runner.textsTo(t.secretary.id).filter(x => x.includes("오늘 할 일 알려 주세요")).length;
    t.runner.fail(t.secretary.id, "agy 가 멈췄습니다");
    await until(() => t.runner.textsTo(t.secretary.id).filter(x => x.includes("오늘 할 일 알려 주세요")).length === sent + 1 && t.runner.isBusy(t.secretary.id), "같은 글을 한 번 다시 넣음");
    t.runner.fail(t.secretary.id, "agy 가 멈췄습니다");
    await until(() => t.store.requireMember(t.secretary.id).status === "error", "비서 오류");
    const items = () => t.store.listMessagePage(t.project.id, { limit: 500 }).items;
    const secretaryError = items().find(m => m.body.includes("비서가 답을 만들다 멈췄어요"))!;
    expect(secretaryError.channel).toBeUndefined();
    expect(items().some(m => m.body.includes("agy 가 멈췄습니다"))).toBe(false);
    expect(t.store.listActivity(t.secretary.id, 50).some(a => a.text.includes("agy 가 멈췄습니다"))).toBe(true);
    expect(t.store.listPending(t.pm.id).length).toBe(pmPending);
    expect(t.runner.textsTo(t.pm.id).some(x => x.includes("agy 가 멈췄습니다"))).toBe(false);

    const w = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" })).member;
    await t.orch.assign(t.project.id, w.handle, { text: "결제 붙이기" });
    await until(() => t.runner.isBusy(w.id), "팀장 일하는 중");
    t.runner.fail(w.id, "빌드 도구가 없습니다");
    await until(() => items().some(m => m.body.includes("빌드 도구가 없습니다") && m.who === "시스템"), "팀장 오류 글");
    expect(items().find(m => m.body.includes("빌드 도구가 없습니다") && m.who === "시스템")!.channel).toBe("team");
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("빌드 도구가 없습니다")) || t.store.listPending(t.pm.id).some(d => d.kind === "report" && d.text.includes("빌드 도구가 없습니다")), "PM 에게 보고");
  });

  test("끊긴 실행 알림: 비서면 PM 을 깨우지 않고 활동에만 적고, 팀장이면 PM 을 깨우고 팀 소식에 남는다", async () => {
    const t = await secretaryOn();
    const w = (await t.orch.addMember(t.project.id, { name: "자료 정리", handle: "docs" })).member;
    const notice = (t.orch as unknown as { noticeInterrupted(member: Member, run: { runId: string; deliveryIds: string[] }, why: string): void }).noticeInterrupted.bind(t.orch);
    // 쉬는 PM 에게는 바로 나가므로(0.5.0) 줄이 아니라 전달 기록에서 본다.
    const pmSystem = () => t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.pm.id && d.kind === "system" && d.text.includes("이 중단되었습니다"));
    t.store.transaction(() => notice(t.store.requireMember(t.secretary.id), { runId: "run_sec", deliveryIds: ["dl_a"] }, "시험으로 끊음"));
    expect(pmSystem()).toHaveLength(0);
    const items = () => t.store.listMessagePage(t.project.id, { limit: 500 }).items;
    // 0.5.0: 실행 번호는 대표가 읽을 말이 아니다. 끊긴 말은 서버가 다시 묻는다(secretary-cut.test.ts).
    expect(items().some(m => m.body.includes("run_sec"))).toBe(false);
    expect(JSON.stringify(t.store.listActivity(t.secretary.id))).toContain("run_sec");
    t.store.transaction(() => notice(t.store.requireMember(w.id), { runId: "run_worker", deliveryIds: ["dl_b"] }, "시험으로 끊음"));
    expect(pmSystem().some(d => d.wake && d.text.includes("run_worker"))).toBe(true);
    expect(items().find(m => m.body.includes("run_worker"))!.channel).toBe("team");
  });

  test("PM 에게는 '대표에게 알려라' 대신 owner_notify 로 남기게 한다(모드가 꺼진 총괄은 예전 글 그대로)", async () => {
    const t = await secretaryOn();
    expect(isPm(t.store, t.pm)).toBe(true);
    expect(isPm(t.store, t.secretary)).toBe(false);
    expect(tellOwnerLine(t.store, t.pm, "대표에게 이대로 알리세요.")).toBe(PM_TELL_OWNER);
    t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "앞으로 배포 전에는 꼭 나한테 물어봐", delivery: "delivered" });
    // 3단계(S8): 모드 켜진 프로젝트의 PM 은 rule 도구를 받지 않는다(결정 기록은 비서가 남긴다). 다른 길로 남겨도 응답 글은 owner_notify 다.
    expect(await t.call(t.pm, "rule", { action: "add", text: "배포 전에는 대표에게 묻는다", user_quote: "앞으로 배포 전에는 꼭 나한테 물어봐" })).toEqual({ text: "쓸 수 없는 도구입니다: rule", isError: true });
    const asPm = changeProjectRule(t.orch, t.store.requireMember(t.pm.id), { action: "add", text: "배포 전에는 대표에게 묻는다", userQuote: "앞으로 배포 전에는 꼭 나한테 물어봐" });
    expect(asPm).toContain("owner_notify");
    expect(asPm).not.toContain("대표에게 상시 규칙으로 남겼다고 한 줄 알리세요");

    const off = await started();
    expect(isPm(off.store, off.pm)).toBe(false);
    expect(tellOwnerLine(off.store, off.pm, "대표에게 이대로 알리세요.")).toBe("대표에게 이대로 알리세요.");
    off.store.createMessage({ projectId: off.project.id, mine: true, who: "나", kind: "나", body: "앞으로 배포 전에는 꼭 나한테 물어봐", delivery: "delivered" });
    const asLead = await off.call(off.pm, "rule", { action: "add", text: "배포 전에는 대표에게 묻는다", user_quote: "앞으로 배포 전에는 꼭 나한테 물어봐" });
    expect(asLead.text).toContain("대표에게 상시 규칙으로 남겼다고 한 줄 알리세요");
  });
});

describe("HTTP: 비서 모드 경로와 표지", () => {
  test("GET·PUT /api/projects/:id/secretary, capabilities.secretaryMode, 쪽 읽기 scope=owner·team", async () => {
    const t = setup();
    const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
    closers.push(async () => { await server.stop(); });
    const base = `http://127.0.0.1:${server.port}`;
    const api = (method: string, path: string, body?: unknown) => fetch(base + path, { method, headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    expect(((await (await api("GET", "/api/capabilities")).json()) as { capabilities: Record<string, unknown> }).capabilities.secretaryMode).toBe(true);
    await t.orch.startConductor(t.project.id);
    const read = await api("GET", `/api/projects/${t.project.id}/secretary`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as SecretaryModeResult).mode).toEqual({ enabled: false, cli: "gemini" });
    const bad = await api("PUT", `/api/projects/${t.project.id}/secretary`, { enabled: true, cli: "other" });
    expect(bad.status).toBe(400);
    const on = await api("PUT", `/api/projects/${t.project.id}/secretary`, { enabled: true });
    expect(on.status).toBe(200);
    const body = (await on.json()) as SecretaryModeResult;
    expect(body.project.secretary).toMatchObject({ enabled: true, cli: "gemini" });
    expect(body.project.secretary!.memberId).toBe(t.store.getSecretary(t.project.id)!.id);
    const hq = await api("PUT", "/api/projects/hq/secretary", { enabled: true });
    expect(hq.status).toBe(400);
    expect(((await hq.json()) as { code: string }).code).toBe("secretary_hq_unsupported");
    for (const scope of ["owner", "team"]) {
      const page = await api("GET", `/api/projects/${t.project.id}/messages/page?scope=${scope}`);
      expect(page.status).toBe(200);
      expect(((await page.json()) as { scope: unknown }).scope).toEqual({ kind: scope });
    }
    expect((await api("GET", `/api/projects/${t.project.id}/messages/page?scope=team&memberId=x`)).status).toBe(400);
    expect((await api("GET", `/api/projects/${t.project.id}/messages/page?scope=nope`)).status).toBe(400);
  });
});

describe("0.3.4: 프로젝트마다 비서의 모습", () => {
  test("처음 켤 때 다른 프로젝트가 쓰지 않는 모습을 주고, 고른 것은 모드를 껐다 켜도 남는다", async () => {
    const t = setup();
    const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
    closers.push(async () => { await server.stop(); });
    const put = (id: string, body: unknown) => fetch(`http://127.0.0.1:${server.port}/api/projects/${id}/secretary/character`,
      { method: "PUT", headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const other = t.store.createProject({ name: "둘째", cwd: t.work, runnerEnabled: false });
    const summary = (id: string) => t.store.projectSummaries().find(p => p.id === id)!;
    // 꺼진 프로젝트의 줄은 0.3.0 과 같다(칸이 없다).
    expect("secretaryCharacter" in summary(other.id)).toBe(false);
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    t.store.setSecretaryMode(other.id, { enabled: true });
    expect(summary(t.project.id).secretaryCharacter).toBe("aing");
    expect(summary(other.id).secretaryCharacter).toBe("aing_gold");
    const picked = await put(other.id, { character: "aing_rainbow" });
    expect(picked.status).toBe(200);
    expect(((await picked.json()) as SecretaryModeResult).project.secretary!.character).toBe("aing_rainbow");
    expect((await put(other.id, { character: "nobody" })).status).toBe(400);
    t.store.setSecretaryMode(other.id, { enabled: false });
    expect("secretaryCharacter" in summary(other.id)).toBe(false);
    t.store.setSecretaryMode(other.id, { enabled: true });
    expect(t.store.requireProject(other.id).secretary!.character).toBe("aing_rainbow");
  });
});
