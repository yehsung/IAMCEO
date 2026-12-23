import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator, TIDY_HEAD, formatTidy } from "../server/orchestrator.ts";
import type { Runner, RunnerEvent, SendResult } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";
import type { Backend, Member } from "../shared/types.ts";

const DAY = 86_400_000;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
class HygieneRunner implements Runner {
  readonly kind: Backend = "core";
  /** 운영의 CoreRunner 와 같다: 돌고 있는 턴에 끼워 넣지 못한다. 급한 글도 턴이 끝난 뒤 나간다. */
  readonly interjects = false;
  sent: string[] = [];
  private listener: (event: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start() { return { sessionId: crypto.randomUUID(), paneId: null }; }
  async send(_member: { id: string }, text: string): Promise<SendResult> { this.sent.push(text); return { ok: true }; }
  isBusy() { return false; }
  async compact(): Promise<SendResult> { return { ok: true }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt() {}
  async stop() {}
  async screen() { return ""; }
  async shutdown() {}
  on(listener: (event: RunnerEvent) => void) { this.listener = listener; }
  end(memberId: string) { this.listener({ type: "turn_end", memberId, finalText: "", isError: false }); }
}
/** 고정 대기 대신 조건을 기다린다. 끝내 안 맞으면 무엇을 기다렸는지 말하고 떨어진다. */
const until = async (cond: () => boolean, label: string, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${label} 시간 초과`);
    await Bun.sleep(5);
  }
};
async function setup() {
  if (!process.env.IAMCEO_TEST || !process.env.IAMCEO_HOME) throw new Error("Use bun run test:server");
  const home = mkdtempSync(join(process.env.IAMCEO_HOME, "hygiene-"));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), bus = new Bus();
  const store = new Store(openDb(config.dbPath), bus), runner = new HygieneRunner();
  const orch = new Orchestrator({ config, store, runners: new Map<Backend, Runner>([["core", runner]]) });
  const server = await startServer({ config, store, bus, orch });
  const url = server.urls[0]!;
  orch.setServerUrl(url);
  cleanups.push(async () => { await orch.shutdown(); await server.stop(); });
  const project = store.createProject({ name: "hygiene", cwd: home });
  const lead = await orch.ensureConductor(project.id);
  // core 직원의 전달 펌프는 터미널 조작 임대 정리를 기다리는 구간이 있어 한 박자 늦게 끝난다. 띄운 직후의 펌프가 끝난 뒤에 시험을 시작한다.
  await orch.pump(lead.id);
  const worker = store.createMember({ projectId: project.id, handle: "worker", name: "직원", kind: "worker", backend: "core" });
  const oldTodo = (memberId: string | null = worker.id, age = 4 * DAY) => {
    const todo = store.createTodo({ projectId: project.id, memberId, title: "ASC 로그인" });
    store.db.query("UPDATE todos SET created_at = ? WHERE id = ?").run(new Date(Date.now() - age).toISOString(), todo.id);
    return store.requireTodo(todo.id);
  };
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) => fetch(`${url}${path}`, {
    method: "POST", headers: { Authorization: "Bearer code", "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
  });
  return { home, store, runner, orch, project, lead, worker, oldTodo, post };
}

test("stale reminders are passive, durable, and limited to once per 72 hours", async () => {
  const t = await setup();
  const old = t.oldTodo();
  const now = Date.now();
  t.oldTodo(t.worker.id, DAY);
  expect(t.orch.checkStaleTodos(now)).toEqual([old.id]);
  const notice = t.store.listPending(t.worker.id)[0]!;
  expect(notice).toMatchObject({ kind: "system", wake: false, memberId: t.worker.id });
  expect(notice.text).toContain(`#${old.id}`);
  expect(notice.text).toContain("4일째");
  expect(notice.text).toContain("todo_close");
  const sent = t.runner.sent.length;
  await t.orch.pump(t.worker.id);
  expect(t.runner.sent).toHaveLength(sent);
  expect(t.orch.checkStaleTodos(now + 3 * DAY - 1)).not.toContain(old.id);
  // A separate orchestrator over the same DB observes the persisted stamp.
  const restarted = new Orchestrator({ config: loadConfig({ IAMCEO_HOME: t.home, IAMCEO_PORT: "0" }), store: t.store, runners: new Map() });
  expect(restarted.checkStaleTodos(now + DAY)).not.toContain(old.id);
  expect(t.orch.checkStaleTodos(now + 3 * DAY)).toContain(old.id);
  // 0.3.5: 아직 넣지 않은 앞 안내는 새 안내로 대신한다(예전에는 쉬는 팀장에게 3일마다 쌓였다).
  const waiting = t.store.listPending(t.worker.id).filter(d => d.text.includes(`#${old.id}`));
  expect(waiting).toHaveLength(1);
  expect(waiting[0]!.id).not.toBe(notice.id);
  expect(t.store.getDelivery(notice.id)?.status).toBe("failed");
});

test("0.3.5: 새 지시와 함께 나가는 묵은 알림 — 닫힌 할 일·오래된 진행 소식은 빼고, 남긴 오래된 글은 오래됐다고 밝힌다", async () => {
  const t = await setup();
  const queue = (text: string, extra: Partial<Parameters<typeof t.store.enqueue>[0]> = {}, days = 0) => {
    const d = t.store.enqueue({ projectId: t.project.id, memberId: t.worker.id, kind: "system", text: `[시스템] ${text}`, wake: false, ...extra });
    if (days) t.store.db.query("UPDATE deliveries SET created_at = ? WHERE id = ?").run(new Date(Date.now() - days * DAY).toISOString(), d.id);
    return d.id;
  };
  const closed = t.oldTodo(), open = t.oldTodo();
  const reminder = (id: string, days: number) => `네가 부탁한 대표의 할 일 #${id} 'ASC 로그인' 이 ${days}일째 열려 있다. 다음에 그 일을 할 때 됐는지 직접 확인해라.`;
  const closedReminder = queue(reminder(closed.id, 4)), firstReminder = queue(reminder(open.id, 4), {}, 5), lastReminder = queue(reminder(open.id, 9));
  t.store.setTodoDone(closed.id, true);
  const oldReport = queue("진행: 옛 소식", { kind: "report" }, 20), newReport = queue("진행: 어제 소식", { kind: "report" }, 1);
  const firstConfig = queue("설정 변경. 같은 세션을 새 설정으로 이어 열었습니다.\n옛 설정", {}, 30), lastConfig = queue("설정 변경. 같은 세션을 새 설정으로 이어 열었습니다.\n새 설정", {}, 20);
  // 모르는 종류(대표 답 원문이 실릴 수 있다)는 오래됐어도 뺄 수 없다.
  const answer = queue("같은 안건의 결재는 대표가 답한 결재에 따라 닫혔습니다. 대표 답 원문: 그대로 진행", {}, 12);
  // 대표가 마친 할 일에는 대표가 적은 답이 실린다. 이 글 말고는 볼 곳이 없다.
  const finished = queue("대표 완료: ASC 로그인. 답: 새 계정으로 했어요", { kind: "todo_done", refType: "todo", refId: closed.id }, 15);
  const sent = t.runner.sent.length;
  await t.orch.pump(t.worker.id);
  expect(t.runner.sent).toHaveLength(sent); // 깨우지 않는 글만으로는 나가지 않고, 정리도 하지 않는다.
  expect(t.store.getDelivery(oldReport)?.status).toBe("queued");

  t.store.enqueue({ projectId: t.project.id, memberId: t.worker.id, kind: "instruction", text: "[총괄] 새 지시" });
  await t.orch.pump(t.worker.id);
  expect(t.runner.sent).toHaveLength(sent + 1);
  const wire = t.runner.sent.at(-1)!;
  expect([closedReminder, firstReminder, oldReport, firstConfig].map(id => t.store.getDelivery(id)?.status)).toEqual(["failed", "failed", "failed", "failed"]);
  expect([lastReminder, newReport, lastConfig, answer, finished].map(id => t.store.getDelivery(id)?.status)).not.toContain("failed");
  expect(wire).not.toContain(`#${closed.id} 'ASC`);
  expect(wire).not.toContain("옛 소식");
  expect(wire).not.toContain("옛 설정");
  for (const kept of [`#${open.id} 'ASC 로그인' 이 9일째`, "어제 소식", "새 설정", "대표 답 원문", "새 계정으로 했어요", "새 지시"]) expect(wire).toContain(kept);
  expect(wire).toContain("7일 넘게 기다린 진행 보고·할 일 알림 1건은 싣지 않았습니다");
  expect(wire).toContain("3건은 7일 넘게 기다린 것입니다");
  expect(wire.indexOf("기다리던 지난 알림")).toBeLessThan(wire.indexOf("어제 소식"));
  // 거둔 글은 '전달 확인 필요'로 뜨지 않고 활동에 한 줄로 남는다.
  expect(t.orch.deliveryRecovery.memberNotices(t.worker.id, { limit: 50 }).items).toEqual([]);
  expect(t.store.listActivity(t.worker.id).some(item => item.text.includes("지난 알림 4건"))).toBe(true);
});

test("strict three-day boundary, no recipient retry, and sleeping requester keep next-turn semantics", async () => {
  const t = await setup(), now = Date.now();
  const boundary = t.oldTodo();
  t.store.db.query("UPDATE todos SET created_at = ? WHERE id = ?").run(new Date(now - 3 * DAY).toISOString(), boundary.id);
  expect(t.orch.checkStaleTodos(now)).toEqual([]);
  expect(t.orch.checkStaleTodos(now + 1)).toEqual([boundary.id]);
  // 0.2.7 묶음 4(D3-9): 부탁한 이가 아예 없는 대표 본인의 할 일은 안내하지 않는다. 부탁한 팀장이 명부에서 빠진 할 일로 '받을 이 없음'을 본다.
  const unowned = t.oldTodo("m_gone");
  t.store.removeMember(t.lead.id);
  expect(t.orch.checkStaleTodos(now + 2)).toEqual([]);
  expect(t.store.db.query<{ stale_notified_at: string | null }, [string]>("SELECT stale_notified_at FROM todos WHERE id = ?").get(unowned.id)!.stale_notified_at).toBeNull();
  const lead = t.store.createMember({ projectId: t.project.id, handle: "replacement", name: "새 총괄", kind: "conductor" });
  expect(t.orch.checkStaleTodos(now + 3)).toEqual([unowned.id]);
  expect(t.store.listPending(lead.id)[0]).toMatchObject({ wake: false });
  const asleep = t.oldTodo();
  await t.orch.memberSleep(t.worker.id);
  expect(t.orch.checkStaleTodos(now + 4)).toEqual([asleep.id]);
  const sent = t.runner.sent.length;
  await t.orch.pump(t.worker.id);
  expect(t.store.requireMember(t.worker.id).status).toBe("asleep");
  expect(t.runner.sent).toHaveLength(sent);
});

test("missing/deleted/non-worker requesters fall back to lead; owner-only, archived and closed todos are excluded", async () => {
  const t = await setup();
  // 0.2.7 묶음 4(D3-9): 부탁한 이가 없는 대표 본인의 할 일(member_id·who 가 빔)은 총괄이 확인할 길이 없어 안내하지 않는다.
  const ownerOnly = t.oldTodo(null), leadMade = t.oldTodo(t.lead.id), deleted = t.oldTodo();
  t.store.db.query("DELETE FROM members WHERE id = ?").run(t.worker.id);
  const closed = t.oldTodo(null);
  t.store.closeTodo(closed.id, { outcome: "done", reason: "확인", by: "대표" });
  expect(t.orch.checkStaleTodos().sort()).toEqual([leadMade.id, deleted.id].sort());
  expect(t.store.listPending(t.lead.id).filter(d => d.text.includes("일째 열려"))).toHaveLength(2);
  expect(t.store.listPending(t.lead.id).some(d => d.text.includes(ownerOnly.id))).toBe(false);
  const archived = t.store.createProject({ name: "보관", cwd: t.home });
  const todo = t.store.createTodo({ projectId: archived.id, title: "보관 일" });
  t.store.db.query("UPDATE todos SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 5 * DAY).toISOString(), todo.id);
  t.store.db.query("UPDATE projects SET archived = 1 WHERE id = ?").run(archived.id);
  expect(t.orch.checkStaleTodos()).toEqual([]);
});

test("stale board review runs without changes, no more than daily, and keeps operational guards", async () => {
  const t = await setup(), now = Date.now();
  t.oldTodo();
  const revision = t.store.boardRevision(t.project.id);
  t.store.requestBoardReview(t.project.id, new Date(now).toISOString());
  t.store.completeBoardReview(t.project.id, revision, revision);
  // Unchanged and below the normal 6-hour interval, but stale work must be reviewed.
  expect(t.orch.checkBoardTidy(now)).toEqual([t.project.id]);
  await until(() => t.runner.sent.some(text => text.includes(TIDY_HEAD)), "판 정리 전달");
  t.runner.end(t.lead.id);
  // 턴 끝이 처리되고 그 끝에 도는 전달 펌프까지 끝난 뒤에 본다(펌프가 도는 총괄은 주기 판 정리가 건너뛴다).
  await until(() => t.store.listActivity(t.lead.id).some(a => a.kind === "turn_end"), "턴 끝 처리");
  await t.orch.pump(t.lead.id);
  expect(t.orch.checkBoardTidy(now + DAY - 1)).toEqual([]);
  expect(t.orch.checkBoardTidy(now + DAY)).toEqual([t.project.id]);
  expect(formatTidy("conductor", false)).toContain("대표 브라우저");
  expect(formatTidy("root", false)).toContain("3일 넘은");
});

test("disabled periodic tidy stays disabled even for old todos", async () => {
  const t = await setup(); t.oldTodo();
  t.store.patchSettings({ boardTidyHours: 0 });
  expect(t.orch.checkBoardTidy()).toEqual([]);
});

test("drop requires CEO authentication and v2 preconditions; sends existing wake-policy notifications exactly once", async () => {
  const t = await setup(), todo = t.oldTodo();
  const path = `/api/todos/${todo.id}/drop`, revision = t.store.todoRevision(todo.id);
  expect((await t.post(path, {}, { Authorization: "Bearer wrong" })).status).toBe(401);
  expect((await t.post(path, {}, { Authorization: `Bearer ${t.store.getMemberToken(t.worker.id)}` })).status).toBe(401);
  expect((await t.post(path, {}, { "X-IAMCEO-Contract": "2" })).status).toBe(400);
  expect((await t.post(path, {}, { "X-IAMCEO-Contract": "2", "If-Match": `"${revision + 1}"` })).status).toBe(409);
  expect((await t.post(path, { extra: true }, { "X-IAMCEO-Contract": "2", "If-Match": `"${revision}"` })).status).toBe(400);
  const response = await t.post(path, { reason: "  이미 필요 없음  " }, { "X-IAMCEO-Contract": "2", "If-Match": `"${revision}"` });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ revision: revision + 1, todo: { id: todo.id, done: true, outcome: "dropped", closedBy: "대표", closeReason: "이미 필요 없음" } });
  const notices = t.store.listDeliveries().filter(d => d.refId === todo.id);
  expect(notices.map(d => d.memberId).sort()).toEqual([t.worker.id, t.lead.id].sort());
  expect(notices.every(d => d.kind === "todo_done" && d.text.includes("필요 없음"))).toBe(true);
  // 0.2.7 묶음 1(점검 D1-5): 팀장 몫만 깨운다. 총괄 사본은 깨우지 않고, 서버가 그 팀장에게 따로 전한다는 것을 밝힌다.
  expect(notices.find(d => d.memberId === t.worker.id)!.wake).toBe(true);
  expect(notices.find(d => d.memberId === t.lead.id)).toMatchObject({ wake: false });
  expect(notices.find(d => d.memberId === t.lead.id)!.text).toContain("같은 소식을 다시 전하지 마세요");
  expect((await t.post(path)).status).toBe(200);
  expect(t.store.listDeliveries().filter(d => d.refId === todo.id)).toHaveLength(2);
  expect((await t.post(path, {}, { "X-IAMCEO-Contract": "2", "If-Match": `"${revision}"` })).status).toBe(409);
});

test("legacy drop defaults reason and existing web done/undo contracts survive", async () => {
  const t = await setup(), todo = t.oldTodo();
  const drop = await t.post(`/api/todos/${todo.id}/drop`, { reason: "  " });
  expect(await drop.json()).toMatchObject({ id: todo.id, outcome: "dropped", closeReason: "대표가 필요 없음으로 정리" });
  const undo = await t.post(`/api/todos/${todo.id}/done`, { done: false });
  expect(await undo.json()).toMatchObject({ id: todo.id, done: false, outcome: null, closeReason: null, closedBy: null });
  const done = await t.post(`/api/todos/${todo.id}/done`, { done: true });
  expect(await done.json()).toMatchObject({ id: todo.id, done: true, outcome: "done" });
  expect((await t.post(`/api/todos/${todo.id}/drop`)).status).toBe(409);
});

test("only passive notices allow sleep and survive resume without starting a turn, until a real wake", async () => {
  const t = await setup();
  const worker: Member = { ...t.worker, sessionId: "fixture-session", status: "idle" };
  t.store.patchMember(worker.id, { sessionId: worker.sessionId, status: "idle" });
  const todo = t.oldTodo();
  t.orch.checkStaleTodos();
  const passive = t.store.listPending(worker.id)[0]!;
  expect((await t.orch.memberSleep(worker.id)).status).toBe("asleep");
  expect(t.store.requireDelivery(passive.id)).toMatchObject({ wake: false, status: "held", holdReason: "asleep" });
  const sends = t.runner.sent.length;
  await t.orch.memberResume(worker.id);
  await t.orch.pump(worker.id);
  expect(t.runner.sent).toHaveLength(sends);
  expect(t.store.listPending(worker.id).map(d => d.id)).toContain(passive.id);
  t.store.enqueue({ projectId: t.project.id, memberId: worker.id, kind: "system", text: "실제 새 업무", wake: true });
  await expect(t.orch.memberSleep(worker.id)).rejects.toThrow("대기열이 남아");
  await t.orch.pump(worker.id);
  expect(t.runner.sent.at(-1)).toContain(`#${todo.id}`);
  expect(t.runner.sent.at(-1)).toContain("실제 새 업무");
});

test("unreceived decision answer still blocks sleep", async () => {
  const t = await setup();
  const decision = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: "직원", title: "결재", options: [{ k: "yes", label: "예" }] });
  t.store.answerDecision(decision.id, { choice: "yes" });
  await expect(t.orch.memberSleep(t.worker.id)).rejects.toThrow("대기열이 남아");
});

test("migration upgrades the previous schema with nullable durable stamps and increments version", async () => {
  const t = await setup(), path = join(t.home, "previous.sqlite");
  const previous = new Database(path);
  for (const migration of MIGRATIONS.slice(0, -1)) previous.exec(migration);
  previous.exec(`PRAGMA user_version = ${MIGRATIONS.length - 1}`);
  previous.close();
  const migrated = openDb(path);
  try {
    expect(migrated.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MIGRATIONS.length);
    expect(migrated.query<{ name: string }, []>("PRAGMA table_info(todos)").all().some(c => c.name === "stale_notified_at")).toBe(true);
    expect(migrated.query<{ name: string }, []>("PRAGMA table_info(projects)").all().some(c => c.name === "stale_review_at")).toBe(true);
  } finally { migrated.close(); }
});
