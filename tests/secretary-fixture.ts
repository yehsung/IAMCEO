// 0.3.0 비서 모드 2단계 시험(요청 추적판·소식 묶음·비서의 결재 답)이 함께 쓰는 틀. tests/secretary-mode-core.test.ts 의 틀과 같다:
// 실행기는 가짜(core 처럼 도는 턴에 끼워 넣지 못한다), 저장소·전달 펌프·도구는 진짜다. 시험 글은 지어낸 것이다.
import { afterEach } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_HEADERS, type Backend, type CliProvider, type Member } from "../shared/types.ts";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator, type OrchestratorDeps, type OrchestratorTimings } from "../server/orchestrator.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { DIGEST_URGENT_MS } from "../server/secretary-book.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";

/** 운영의 CoreRunner 처럼 돌고 있는 턴에 끼워 넣지 못하는 가짜 실행기. */
export class FakeRunner implements Runner {
  store: Store | null = null;
  kind: Backend = "core";
  readonly interjects = false;
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  starts: { memberId: string; cli: string; resume: boolean; rules: string }[] = [];
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, o: StartOpts) {
    this.starts.push({ memberId: m.id, cli: m.cli ?? "claude", resume: o.resume, rules: readFileSync(o.systemPromptFile, "utf8") });
    return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${this.starts.length}` };
  }
  sessionExists() { return true; }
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
  async stop(m: RunnerMember) { this.busy.delete(m.id); }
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

export const until = async (cond: () => boolean, label: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${label} 시간 초과`);
    await Bun.sleep(5);
  }
};

/**
 * 급한 소식(3초 모으기)을 기다린다. 3초 안에 닫힐 창을 그때의 시각으로 바로 닫으므로 시험이 3초를 기다리지 않는다. 더 늦게 닫힐 창(10초·120초)은
 * 그대로라, 급하지 않게 들어온 소식이면 여기서 시간이 다 된다: 당겨 보는 시각이 기다리기 시작한 때부터 5초를 넘지 않으므로 오래 기다려도 10초 창에
 * 닿지 않는다. 진짜 타이머가 3초 뒤에 보내는 것은 secretary-digest·v031-secretary-conversation 이 본다.
 */
export const untilUrgent = (t: { orch: Orchestrator }, cond: () => boolean, label: string, ms = 9_000) => {
  const last = Date.now() + 2_000 + DIGEST_URGENT_MS;
  return until(() => { t.orch.flushOwnerDigests(undefined, Math.min(Date.now() + DIGEST_URGENT_MS, last)); return cond(); }, label, ms);
};

/** settingRows(0.3.5): 서버를 띄우기 전에 설정 표에 적어 둘 줄(예: { checks: { items: "off", text: "off" } }). 값은 JSON 으로 적는다. secretaryAlways(0.4.0): 모든 프로젝트가 비서와 일하는 서버인가.
 *
 * 0.4.0: 운영은 이제 모든 프로젝트가 비서와 일한다(SECRETARY_ALWAYS). 이 틀은 어느 쪽을 보는지 분명히 고른다. 상수를 따르지 않는다.
 * - setup·started: 비서가 없는 프로젝트. 서버도 옮기지 않는다(비서로 옮기지 못한 프로젝트가 이렇게 돈다). secretaryAlways: true 를 넘기면 새 판으로 올린
 *   서버의 옛 프로젝트다: 전환은 시험이 부른다.
 * - secretaryOn: 운영의 새 프로젝트. 만들 때부터 비서와 일한다(born). secretaryAlways: false 를 넘기면 0.3.x 처럼 비서를 켠 프로젝트다.
 */
export function setup(opts: { /** 그 밖에 바꿔 끼울 것. */ deps?: Partial<OrchestratorDeps>; /** 만들 때부터 비서와 일하는 프로젝트의 비서 AI. */ born?: CliProvider; timings?: Partial<OrchestratorTimings>; runnerEnabled?: boolean; settingRows?: Record<string, unknown>; siteLogin?: OrchestratorDeps["siteLogin"]; notifier?: OrchestratorDeps["notifier"]; secretaryAlways?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-sec2-")));
  const work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-sec2-work-")));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/false" }, env);
  const config = loadConfig(env);
  const db = openDb(config.dbPath);
  const push = new PushStore(db);
  const bus = new Bus();
  const store = new Store(db, bus, new PushEventRecorder(push));
  // 0.3.4: 결재를 1분 모으기는 끈다(그 시험은 tests/v034-news.test.ts 가 값을 되돌려 본다).
  store.decisionGatherMs = 0;
  const runner = new FakeRunner();
  runner.store = store;
  store.patchSettings({ backend: "core" });
  for (const [key, value] of Object.entries(opts.settingRows ?? {})) store.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  // 0.3.1(C2): 비서가 받는 대표 글 모으기(0.6초)는 이 틀에서 끈다(모으기 시험은 secretaryChat 을 넘겨 켠다). 나머지 비서 대화 동작은 기본값이다.
  // 재실측 문제 14: 준비 턴(prepTurn, 운영 기본 켬)도 이 틀에서는 끈다(띄울 때마다 보이지 않는 턴이 하나 더 돈다). 준비 턴 시험은 prepTurn: true 를 넘긴다.
  // 시험이 넘긴 secretaryChat 은 이 기본 위에 얹는다.
  const orch = new Orchestrator({ config, store, runners: new Map<Backend, Runner>([["core", runner]]), siteLogin: opts.siteLogin, notifier: opts.notifier, ...opts.deps, secretaryAlways: opts.secretaryAlways ?? false, timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, ...opts.timings, secretaryChat: { gatherMs: 0, prepTurn: false, ...opts.timings?.secretaryChat } } });
  closers.push(() => orch.shutdown());
  const project = store.createProject({ name: "시범 웹", cwd: work, runnerEnabled: opts.runnerEnabled ?? true });
  if (opts.born) orch.adoption.created(project.id, opts.born);
  const call = (member: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(member.id), name, args);
  return { home, work, config, db, bus, push, store, runner, orch, project, call };
}

/** 총괄을 시작하고(진짜 띄우기) 첫 펌프까지 끝낸 프로젝트. */
export async function started(opts: Parameters<typeof setup>[0] = {}) {
  const t = setup(opts);
  const pm = await t.orch.startConductor(t.project.id);
  await t.orch.pump(pm.id);
  return { ...t, pm: t.store.requireMember(pm.id) };
}

/** 비서 모드를 켠 프로젝트(cli 는 비서가 쓸 AI, 없으면 기본). 총괄(PM)이 roleMode pm 으로 다시 열릴 때까지 기다린다. */
export async function secretaryOn(opts: Parameters<typeof setup>[0] & { cli?: CliProvider } = {}) {
  const always = opts.secretaryAlways ?? true;
  const t = await started({ ...opts, secretaryAlways: always, ...(always ? { born: opts.cli ?? "gemini" } : {}) });
  await t.orch.setSecretaryMode(t.project.id, { enabled: true, ...(opts.cli ? { cli: opts.cli } : {}) });
  const secretary = t.store.getSecretary(t.project.id)!;
  await until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm" && !t.runner.isBusy(t.pm.id), "PM 다시 열기");
  await until(() => t.store.listPending(t.pm.id).every(d => !d.wake) && t.store.listPending(secretary.id).every(d => !d.wake), "대기열 비움");
  return { ...t, secretary };
}

/** 비서 모드 프로젝트에 팀장 하나를 띄우고 첫 펌프까지 끝낸다. */
export async function withWorker(t: Pick<Awaited<ReturnType<typeof secretaryOn>>, "orch" | "project">, name = "결제 연동", handle = "pay") {
  const worker = (await t.orch.addMember(t.project.id, { name, handle })).member;
  await t.orch.pump(worker.id);
  return worker;
}

/** 대표가 비서에게 말하고, 비서가 그 글을 받아 일하는 중이 될 때까지 기다린다. */
export async function ownerSays<T extends Awaited<ReturnType<typeof secretaryOn>>>(t: T, text: string) {
  const message = await t.orch.sendUserMessage(t.project.id, { text });
  await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(text)) && t.runner.isBusy(t.secretary.id), "비서가 받음");
  return message;
}

/** 시험 HTTP 서버(기기 인증 Bearer code). */
export async function httpApi(t: ReturnType<typeof setup>) {
  const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
  closers.push(async () => { await server.stop(); });
  const base = `http://127.0.0.1:${server.port}`;
  return (method: string, path: string, body?: unknown) => fetch(base + path, { method, headers: { Authorization: "Bearer code", [APP_HEADERS.platform]: "ios", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
