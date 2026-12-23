// 0.3.1 S3(.pumasi/secretary/SPEC-0.3.1.md §4 R4, plan-reading-reanswer (2), critic 3·4): 비서가 대표 말로 답한 결재를 대표가 앱에서 다르게 다시 답하기.
// - POST /api/decisions/:id/reanswer(늘 엄격한 몸). 보통 결재(kind 없음)·비서가 답함·answered/delivered·답한 지 24시간 안·한 번만.
//   카드에는 그 기한(reanswerableUntil)을 싣고, 바꾼 카드는 previousAnswer 를 싣고 answeredBy 를 뺀다(대표의 답).
// - 전달 전이면 앞 답 전달을 거두고 새 답(보통 답 글)만, 들어갔으면(넣는 중·복구 중 포함) '[대표 답 바꿈 …]' + 새 답 + 바로잡기 줄(하던 턴은 멈추지 않는다).
//   확정되지 않은 앞 답 전달은 stopped(superseded_answer)·실패로 닫는다(카드를 다시 열지 않고 '전달 확인 필요'도 띄우지 않는다).
// - PM·비서에게 깨우지 않는 시스템 글, 대표 대화에 '답을 바꿨습니다'(chat.decision_reanswered).
// - critic B1: once 는 같은 답의 재전송만 묶고, 끝난 뒤 결과가 요청과 같은지 다시 본다. 다른 두 답이 같이 오면 하나만 바뀐다.
// - critic A4: kind 가 있는 카드(사용 한도·도구 승인)는 거절. 모드가 꺼진 프로젝트의 카드는 비서가 답한 적이 없어 거절된다(꺼진 쪽 동작 그대로).
// 틀은 tests/secretary-fixture.ts. 견본 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../shared/types.ts";
import { DECISION_REANSWER_WINDOW_MS } from "../server/store.ts";
import { httpApi, ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;
const OPTIONS = [{ k: "a", label: "오늘 저녁" }, { k: "b", label: "내일 아침" }, { k: "c", label: "메모에 적음", needsNote: true }];

async function ok(call: Promise<{ text: string; isError?: boolean }>) {
  const result = await call;
  if (result.isError) throw new Error(result.text);
  return result;
}
async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}
const answers = (t: On, decisionId: string) => t.store.listDeliveriesByRef("decision", decisionId, t.project.id).filter(d => d.kind === "answer");
const pendingSystem = (t: On, memberId: string) => t.store.listPending(memberId).filter(d => d.kind === "system").map(d => d.text);

/**
 * 비서 모드 프로젝트: 팀장이 결재를 올리고, 대표가 비서에게 말로 답해 비서가 decision_answer 로 'a'(오늘 저녁)를 전했다.
 * hold 면 팀장이 일하는 중이라 답 전달이 아직 대기열에 있다(전달 전). 아니면 들어갈 때까지 기다린다(전달 뒤).
 */
async function relayed(opts: { hold: boolean }) {
  const t = await secretaryOn();
  const worker = await withWorker(t);
  const card = t.store.createDecision({ projectId: t.project.id, memberId: worker.id, who: worker.name, title: "배포 시각", options: OPTIONS, rec: "a" });
  if (opts.hold) t.runner.busy.add(worker.id);
  const said = await say(t, "배포는 오늘 저녁으로 해 주세요");
  await ok(t.orch.handleAgentTool(t.store.requireMember(t.secretary.id), "decision_answer", { decision_id: card.id, choice: "a", source_message_id: said.id }));
  if (!opts.hold) await until(() => t.store.requireDecision(card.id).status === "delivered", "앞 답 전달");
  else await until(() => answers(t, card.id).length === 1, "앞 답 대기");
  const api = await httpApi(t);
  return { ...t, worker, card: t.store.requireDecision(card.id), said, api };
}
async function reanswer(t: { api: Awaited<ReturnType<typeof httpApi>> }, card: Decision, body: Record<string, unknown>) {
  const res = await t.api("POST", `/api/decisions/${card.id}/reanswer`, { expectedVersion: card.updatedAt, ...body });
  return { status: res.status, body: await res.json() as Decision & { code?: string } };
}

describe("R4 결재 다시 답하기", () => {
  test("비서가 답한 카드에만 reanswerableUntil(답한 때 + 24시간), 대표가 답한 카드·열린 카드에는 없다", async () => {
    const t = await relayed({ hold: true });
    expect(t.card).toMatchObject({ status: "answered", answeredBy: "secretary", choice: "a" });
    expect(t.card.reanswerableUntil).toBe(new Date(Date.parse(t.card.answeredAt!) + DECISION_REANSWER_WINDOW_MS).toISOString());
    const open = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title: "시안 고르기", options: OPTIONS, rec: "a" });
    expect(t.store.requireDecision(open.id)).not.toHaveProperty("reanswerableUntil");
    await t.orch.answerDecision(open.id, { choice: "b" });
    expect(t.store.requireDecision(open.id)).not.toHaveProperty("reanswerableUntil");
  }, SLOW);

  test("전달 전: 앞 답 전달을 거두고 새 답(보통 답 글)만 넣는다. 카드는 대표의 답(previousAnswer, answeredBy 없음)·PM·비서 시스템 글·대표 대화 글", async () => {
    const t = await relayed({ hold: true });
    const old = answers(t, t.card.id);
    expect(old).toHaveLength(1);
    expect(old[0]!.text).toContain("[대표 답(비서 전달) '배포 시각']");
    const { status, body } = await reanswer(t, t.card, { choice: "b" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "answered", choice: "b", note: null, deliveredAt: null });
    expect(body).not.toHaveProperty("answeredBy");
    expect(body).not.toHaveProperty("reanswerableUntil");
    expect(body.previousAnswer).toEqual({ choice: "a", note: null, answeredBy: "secretary", answeredAt: t.card.answeredAt!, sourceMessageId: t.said.id, quote: "배포는 오늘 저녁으로 해 주세요" });
    const now = answers(t, t.card.id);
    expect(now.map(d => d.id)).not.toContain(old[0]!.id);
    expect(now).toHaveLength(1);
    expect(now[0]!.text.startsWith("[대표 답(원문) '배포 시각'] \"내일 아침\"")).toBe(true);
    expect(now[0]!.text).not.toContain("[대표 답 바꿈");
    expect(pendingSystem(t, t.pm.id).some(x => x.includes(`결재 #${t.card.id}`) && x.includes(`비서가 전한 답 "오늘 저녁" → 대표 답 "내일 아침"`))).toBe(true);
    expect(pendingSystem(t, t.secretary.id).some(x => x.includes(`#${t.said.id}`) && x.includes("supersedes"))).toBe(true);
    const chat = t.store.listMessages(t.project.id, { limit: 80 }).find(m => m.kind === "시스템" && m.body.includes("결재 응답을 바꿨습니다"))!;
    expect(chat.body).toBe("대표님이 '배포 시각' 결재 응답을 바꿨습니다: 오늘 저녁 → 내일 아침");
    expect(chat.channel).toBeUndefined();
    // 새 답 전달이 들어가면 카드는 전달됨이다.
    t.runner.end(t.worker.id);
    await until(() => t.store.requireDecision(t.card.id).status === "delivered", "새 답 전달");
    // 다시 열면 바꾼 기록도 지운다.
    t.store.reopenDecision(t.card.id);
    expect(t.store.requireDecision(t.card.id)).not.toHaveProperty("previousAnswer");
    expect(t.store.db.query<{ p: string | null; r: string | null }, [string]>("SELECT previous_answer_json AS p, reanswered_at AS r FROM decisions WHERE id = ?").get(t.card.id)).toEqual({ p: null, r: null });
  }, SLOW);

  test("전달 뒤: '[대표 답 바꿈]' + 새 답 글 + 바로잡기 줄을 넣는다(하던 턴은 멈추지 않는다). 버튼 글이 이제 대표의 말로 인용된다", async () => {
    const t = await relayed({ hold: false });
    expect(answers(t, t.card.id)[0]!.status).toBe("delivered");
    t.runner.busy.add(t.worker.id);
    const interrupts: string[] = [];
    const interrupt = t.runner.interrupt.bind(t.runner);
    t.runner.interrupt = async (m) => { interrupts.push(m.id); return interrupt(m); };
    const { status, body } = await reanswer(t, t.card, { choice: "c", note: "모레 오전 10시에" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: "answered", choice: "c", note: "모레 오전 10시에" });
    const change = answers(t, t.card.id).filter(d => d.status !== "delivered");
    expect(change).toHaveLength(1);
    const lines = change[0]!.text.split("\n");
    expect(lines[0]).toBe("[대표 답 바꿈 '배포 시각'] 앞서 비서가 대표 말로 전한 답(\"오늘 저녁\")은 취소합니다. 대표가 앱에서 직접 고른 새 답은 다음 줄입니다.");
    expect(lines[1]).toBe(`[대표 답(원문) '배포 시각'] "메모에 적음" 메모 "모레 오전 10시에" #${t.card.id}`);
    expect(lines.at(-1)).toContain("하던 일은 멈추지 않아도 됩니다");
    expect(change[0]!.wake).toBe(true);
    await Bun.sleep(60);
    expect(interrupts).toEqual([]);
    // 대표가 답을 바꾼 카드의 버튼 글은 대표의 말이다(findQuoteSource).
    expect(t.orch.findQuoteSource(t.project.id, "모레 오전 10시에")?.id).toBe(t.card.id);
    t.runner.end(t.worker.id);
    await until(() => t.store.requireDecision(t.card.id).status === "delivered", "바꾼 답 전달");
  }, SLOW);

  test("넣는 중이던 앞 답 전달은 stopped(superseded_answer)·실패로 닫고 카드를 다시 열지 않으며 '전달 확인 필요'를 띄우지 않는다", async () => {
    const t = await relayed({ hold: true });
    const old = answers(t, t.card.id)[0]!;
    t.store.setDeliveryStatus(old.id, "delivering");
    const { status } = await reanswer(t, t.card, { choice: "b" });
    expect(status).toBe(200);
    expect(t.store.requireDelivery(old.id).status).toBe("failed");
    expect(t.store.getDeliveryRecovery(old.id)).toMatchObject({ phase: "stopped", reason: "superseded_answer" });
    expect(t.store.requireDecision(t.card.id).status).toBe("answered");
    const fresh = answers(t, t.card.id).filter(d => d.id !== old.id);
    expect(fresh).toHaveLength(1);
    // 들어갔을 수 있으니 바꿈 글이다.
    expect(fresh[0]!.text.startsWith("[대표 답 바꿈 '배포 시각']")).toBe(true);
    const notices = (t.orch as unknown as { deliveryRecovery: { notices(projectId: string): unknown } }).deliveryRecovery.notices(t.project.id);
    expect(JSON.stringify(notices)).not.toContain(old.id);
  }, SLOW);

  test("같은 답 → 그대로(전달 없음). 같은 답 재전송은 바꾼 뒤에도 200. 한 번만(두 번째 다른 답은 409). 서로 다른 두 답이 같이 오면 하나만 바뀐다", async () => {
    const t = await relayed({ hold: true });
    const same = await reanswer(t, t.card, { choice: "a" });
    expect(same.status).toBe(200);
    expect(same.body.updatedAt).toBe(t.card.updatedAt);
    expect(answers(t, t.card.id)).toHaveLength(1);
    // 서로 다른 두 답을 같이 보낸다: 하나는 200, 다른 하나는 409(비서 답이 아니게 되었다).
    const [one, two] = await Promise.all([reanswer(t, t.card, { choice: "b" }), reanswer(t, t.card, { choice: "c", note: "모레" })]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    const winner = one.status === 200 ? one.body : two.body;
    expect(t.store.requireDecision(t.card.id).choice).toBe(winner.choice);
    expect(answers(t, t.card.id)).toHaveLength(1);
    // 응답을 잃은 앱의 재시도(같은 답, 옛 판): 그대로 200.
    const retry = await reanswer(t, t.card, winner.choice === "b" ? { choice: "b" } : { choice: "c", note: "모레" });
    expect(retry.status).toBe(200);
    expect(retry.body.updatedAt).toBe(winner.updatedAt);
    // 다른 답으로 또 바꾸기는 409.
    const again = await reanswer(t, t.store.requireDecision(t.card.id), { choice: "a" });
    expect(again).toMatchObject({ status: 409, body: { code: "decision_reanswer_not_secretary" } });
  }, SLOW);

  test("거절: 열림·대표가 답함·닫힘·판 다름·24시간 지남·없는 선택지·빈 답·메모 필요·모르는 칸·kind 있는 카드·보관한 프로젝트", async () => {
    const t = await relayed({ hold: true });
    const open = t.store.createDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title: "시안 고르기", options: OPTIONS, rec: "a" });
    expect(await reanswer(t, open, { choice: "b" })).toMatchObject({ status: 409, body: { code: "decision_reanswer_open" } });
    await t.orch.answerDecision(open.id, { choice: "a" });
    expect(await reanswer(t, t.store.requireDecision(open.id), { choice: "b" })).toMatchObject({ status: 409, body: { code: "decision_reanswer_not_secretary" } });
    expect(await reanswer(t, { ...t.card, updatedAt: "2026-01-01T00:00:00.000Z" }, { choice: "b" })).toMatchObject({ status: 409, body: { code: "decision_changed" } });
    expect(await reanswer(t, t.card, { choice: "z" })).toMatchObject({ status: 400, body: { code: "decision_option_unknown" } });
    expect(await reanswer(t, t.card, {})).toMatchObject({ status: 400, body: { code: "decision_answer_empty" } });
    expect(await reanswer(t, t.card, { choice: "c" })).toMatchObject({ status: 400, body: { code: "decision_note_required" } });
    expect(await reanswer(t, t.card, { choice: "b", batch: true })).toMatchObject({ status: 400, body: { code: "invalid_body" } });
    expect((await t.api("POST", `/api/decisions/${t.card.id}/reanswer`, { choice: "b" })).status).toBe(400);
    expect((await t.api("POST", "/api/decisions/d_nothing00001/reanswer", { expectedVersion: "x", choice: "b" })).status).toBe(404);
    // 도구 승인 카드(kind 있음)는 비서 답이 아니어도 kind 로 먼저 거절한다.
    const permission = t.store.createToolPermissionDecision({ projectId: t.project.id, memberId: t.worker.id, who: t.worker.name, title: "명령 실행 승인", options: [{ k: "allow", label: "허용" }, { k: "deny", label: "거절" }],
      toolPermission: { tool: "Bash", action: "명령 실행", target: "ls", cwd: null, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    expect(await reanswer(t, permission, { choice: "allow" })).toMatchObject({ status: 409, body: { code: "decision_reanswer_not_secretary" } });
    // 24시간이 지나면 기한이 빠지고 409 expired.
    t.store.db.query("UPDATE decisions SET answered_at = ? WHERE id = ?").run(new Date(Date.now() - DECISION_REANSWER_WINDOW_MS - 60_000).toISOString(), t.card.id);
    const stale = t.store.requireDecision(t.card.id);
    expect(stale).not.toHaveProperty("reanswerableUntil");
    expect(await reanswer(t, stale, { choice: "b" })).toMatchObject({ status: 409, body: { code: "decision_reanswer_expired" } });
    // 닫힌 카드는 decision_closed.
    t.store.db.query("UPDATE decisions SET answered_at = ? WHERE id = ?").run(new Date().toISOString(), t.card.id);
    t.store.setDecisionStatus(t.card.id, "closed");
    expect(await reanswer(t, t.store.requireDecision(t.card.id), { choice: "b" })).toMatchObject({ status: 409, body: { code: "decision_closed" } });
    // 보관한 프로젝트는 404.
    t.store.patchProject(t.project.id, { archived: true });
    expect((await reanswer(t, t.store.requireDecision(open.id), { choice: "b" })).status).toBe(404);
  }, SLOW);

  test("모드가 꺼진 프로젝트: 총괄이 받은 카드의 대표 답은 다시 답하기를 받지 않는다(not_secretary), 답 라우트·카드 모양은 그대로", async () => {
    const t = await started();
    const api = await httpApi(t);
    const card = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: t.pm.name, title: "배포 시각", options: OPTIONS, rec: "a" });
    const answered = await (await api("POST", `/api/decisions/${card.id}/answer`, { choice: "a" })).json() as Decision;
    expect(["answeredBy", "reanswerableUntil", "previousAnswer"].filter(key => key in answered)).toEqual([]);
    const res = await api("POST", `/api/decisions/${card.id}/reanswer`, { expectedVersion: answered.updatedAt, choice: "b" });
    expect(res.status).toBe(409);
    expect((await res.json() as { code: string }).code).toBe("decision_reanswer_not_secretary");
    expect(t.store.requireDecision(card.id).choice).toBe("a");
  }, SLOW);
});
