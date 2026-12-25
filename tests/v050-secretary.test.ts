// 0.5.0 다지기: 비서의 요청판과 비서 턴. 가짜 실행기 + 진짜 저장소·펌프·도구(tests/secretary-fixture.ts). 시험 글은 지어낸 것이다.
// - 막혔다가 다시 맡긴 요청, 지시 하나를 거둔 요청도 남은 일이 모두 끝나면 '보고됨'이다.
// - 취소한 일의 뒤 작업도 멈추게 한다. 뒤 작업이 도는 요청은 '소식 없음'이 아니다.
// - 다른 일의 결재에 답해도 막힌 요청은 그대로다.
// - 비서 턴이 오류로 끝나면 답하지 않은 대표 글과 전하지 않은 소식만 다시 넣는다.
import { describe, expect, test } from "bun:test";
import type { SignalPort } from "../server/opener-signals.ts";
import { quietFor } from "../server/opener-signals.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { recordSecretaryAnswer } from "../server/flows/secretary.ts";
import { ownerSays, secretaryOn, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
type T = Awaited<ReturnType<typeof secretaryOn>>;
type W = { id: string; handle: string };
const board = (t: T, id: string) => t.orch.ownerRequest(t.project.id, id);
const post = (t: T, w: W, kind: "완료" | "막힘", title: string) => t.orch.recordPost(t.store.requireMember(w.id), { kind, title });
const pm = (t: T) => t.store.requireMember(t.pm.id);
async function idle(t: T, id: string) {
  // 끝난 뒤에 오는 확인 턴(보고 보완 등)도 끝낸다.
  await until(() => {
    if (t.store.listPendingExecutions().some(run => run.memberId === id && run.inputReceivedAt) && t.runner.isBusy(id)) t.runner.end(id);
    return !t.runner.isBusy(id) && !t.store.listPendingExecutions().some(run => run.memberId === id) && !t.store.listPending(id).some(d => d.wake);
  }, "턴 끝");
}
/** 뒤 작업을 남기고 턴을 끝낸다. */
async function leave(t: T, w: W) {
  t.runner.busy.delete(w.id);
  t.runner.cb({ type: "turn_end", memberId: w.id, finalText: "", isError: false, reason: "claude_background_task" });
  await until(() => t.store.backgroundAwaitingRuns(w.id).length > 0, "뒤 작업을 남김");
}
async function request(t: T, text: string) {
  const said = await ownerSays(t, text);
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], summary: text });
  await idle(t, t.secretary.id);
  // PM 이 앞 보고를 받아 일하는 중이면 그 턴부터 끝낸다.
  await until(() => { if (t.runner.textsTo(t.pm.id).some(x => x.includes(text))) return true; if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id); return false; }, "PM 이 받음");
  await idle(t, t.pm.id);
  return request;
}
async function assign(t: T, w: W, text: string, requestId?: string) {
  const { delivery } = await t.orch.assign(t.project.id, w.handle, { text, ...(requestId ? { requestId } : {}) }, pm(t));
  return delivery;
}
const received = (t: T, w: W, text: string) => until(() => t.runner.textsTo(w.id).some(x => x.includes(text)), `${text} 받음`);

describe("맡긴 일이 모두 끝난 요청", () => {
  for (const other of [false, true]) test(`막힘을 보고한 뒤 ${other ? "다른" : "같은"} 팀장에게 다시 맡긴 일이 끝나면 보고됨이다. 그 뒤의 취소는 끝난 일이라고 거절한다`, async () => {
    const t = await secretaryOn(), a = await withWorker(t), b = other ? await withWorker(t, "화면", "screen") : a;
    const r = await request(t, "정산 화면 고쳐 주세요");
    await assign(t, a, "정산 화면 수정", r.id); await received(t, a, "정산 화면 수정");
    await post(t, a, "막힘", "정산 키가 없습니다"); await idle(t, a.id);
    expect(board(t, r.id)).toMatchObject({ stage: "blocked", closeNote: "정산 키가 없습니다" });
    await assign(t, b, "키를 받았으니 이어서", r.id); await received(t, b, "키를 받았으니");
    expect(board(t, r.id).closeNote).toBeNull();
    await post(t, b, "완료", "정산 화면 고침");
    expect(board(t, r.id).stage).toBe("reported");
  }, SLOW);

  test("둘 가운데 하나만 막혔고 새 지시가 없으면 아직이다", async () => {
    const t = await secretaryOn(), a = await withWorker(t), b = await withWorker(t, "화면", "screen");
    const r = await request(t, "정산 화면 고쳐 주세요");
    await assign(t, a, "정산 계산", r.id); await received(t, a, "정산 계산");
    await assign(t, b, "정산 그림", r.id); await received(t, b, "정산 그림");
    await post(t, a, "막힘", "정산 키가 없습니다");
    await post(t, b, "완료", "그림 끝");
    expect(board(t, r.id).stage).not.toBe("reported");
  }, SLOW);

  for (const first of ["거둔 뒤 완료", "완료 뒤 거둠"]) test(`들어가기 전에 거둔 지시는 세지 않는다(${first}). 넣지 못한 지시는 센다`, async () => {
    const t = await secretaryOn(), a = await withWorker(t);
    const r = await request(t, "정산 화면 고쳐 주세요");
    await assign(t, a, "정산 계산", r.id); await received(t, a, "정산 계산");
    const more = await assign(t, a, "보태는 지시", r.id), lost = await assign(t, a, "넣지 못할 지시", r.id);
    const drop = async () => expect(await t.call(pm(t), "withdraw", { deliveryId: more.id })).not.toMatchObject({ isError: true });
    if (first === "거둔 뒤 완료") await drop();
    t.store.markFailed(lost.id, "시험: 넣지 못함");
    await post(t, a, "완료", "계산 끝");
    if (first !== "거둔 뒤 완료") await drop();
    expect(board(t, r.id).stage).toBe("in_progress");
    t.store.db.query("DELETE FROM owner_request_links WHERE delivery_id = ?").run(lost.id);
    if (first === "거둔 뒤 완료") { await post(t, a, "완료", "계산 끝"); expect(board(t, r.id).stage).toBe("reported"); }
  }, SLOW);

  test("먼저 완료를 보고한 뒤 남은 지시를 거두면 그때 보고됨이 된다", async () => {
    const t = await secretaryOn(), a = await withWorker(t), r = await request(t, "정산 화면 고쳐 주세요");
    await assign(t, a, "정산 계산", r.id); await received(t, a, "정산 계산");
    const more = await assign(t, a, "보태는 지시", r.id);
    await post(t, a, "완료", "계산 끝");
    expect(board(t, r.id).stage).toBe("in_progress");
    await t.call(pm(t), "withdraw", { deliveryId: more.id });
    expect(board(t, r.id).stage).toBe("reported");
  }, SLOW);
});

test("다른 일을 하다 올린 결재에 답해도 막힌 요청은 막힌 채다. 그 일의 결재에 답하면 풀린다", async () => {
  const t = await secretaryOn(), a = await withWorker(t), OPTIONS = [{ k: "a", label: "파랑" }, { k: "b", label: "초록" }];
  const first = await request(t, "정산 화면 고쳐 주세요");
  await assign(t, a, "정산 화면 수정", first.id); await received(t, a, "정산 화면 수정");
  const own = await t.orch.registerAsk(t.store.requireMember(a.id), { title: "정산 키를 어디서 받나요", options: OPTIONS });
  await Bun.sleep(5);
  await post(t, a, "막힘", "정산 키가 없습니다"); await idle(t, a.id);
  const second = await request(t, "버튼을 바꿔 주세요");
  await assign(t, a, "버튼 바꾸기", second.id); await received(t, a, "버튼 바꾸기");
  await Bun.sleep(5);
  const color = await t.orch.registerAsk(t.store.requireMember(a.id), { title: "버튼 색", options: OPTIONS });
  await idle(t, a.id);
  await t.orch.answerDecision(color.decision.id, { choice: "a" });
  await until(() => t.runner.textsTo(a.id).some(x => x.includes(color.decision.id)), "색 답");
  expect(board(t, first.id)).toMatchObject({ stage: "blocked", closeNote: "정산 키가 없습니다" });
  await idle(t, a.id);
  await t.orch.answerDecision(own.decision.id, { choice: "a" });
  await until(() => t.runner.textsTo(a.id).some(x => x.includes(own.decision.id)), "키 답");
  await until(() => board(t, first.id).stage === "in_progress", "다시 진행");
}, SLOW);

describe("뒤 작업", () => {
  const started = async () => {
    const t = await secretaryOn(), a = await withWorker(t), r = await request(t, "영상을 바꿔 주세요");
    await assign(t, a, "영상 변환", r.id); await received(t, a, "영상 변환");
    await leave(t, a);
    return { t, a, r };
  };
  test("취소하면 뒤에서 돌리던 팀장에게도 멈추라고 전하고, 그렇게 했다고 비서와 PM 에게 알린다", async () => {
    const { t, a, r } = await started();
    const said = await ownerSays(t, "영상 바꾸는 건 그만둬 주세요");
    const answer = await t.call(t.secretary, "request", { action: "cancel", request_id: r.id, source_message_ids: [said.id] });
    expect(answer.text).toContain("결제 연동에게 그 작업도 멈추라고 전했습니다");
    await received(t, a, "뒤에서 돌고 있는 작업");
    await idle(t, t.secretary.id);
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("이 일의 뒤 작업을 돌려 둔 결제 연동")), "PM 에게");
  }, SLOW);

  test("다른 일의 뒤 작업이면 취소가 그 팀장을 건드리지 않는다", async () => {
    const { t, a } = await started(), other = await request(t, "글자를 키워 주세요");
    const before = t.runner.textsTo(a.id).length, said = await ownerSays(t, "글자 키우는 건 그만둬 주세요");
    await t.call(t.secretary, "request", { action: "cancel", request_id: other.id, source_message_ids: [said.id] });
    await Bun.sleep(50);
    expect(t.runner.textsTo(a.id)).toHaveLength(before);
    expect(t.store.listPending(a.id).filter(d => d.wake)).toEqual([]);
  }, SLOW);

  test("뒤 작업이 도는 동안은 소식 없는 요청이 아니다. 하루가 지나도 돌고 있으면 센다", async () => {
    const { t, a, r } = await started(), orch = t.orch as unknown as { openers: { port: SignalPort }; claudeLingering(member: { id: string }): boolean };
    const quiet = () => quietFor(orch.openers.port, board(t, r.id), 0, Date.now() + 5 * 3_600_000);
    expect(quiet()).not.toBeNull(); // 실행기가 뒤 작업이 없다고 한다
    orch.claudeLingering = member => member.id === a.id;
    expect(quiet()).toBeNull();
    t.store.db.query("UPDATE execution_journal SET ended_at = ? WHERE member_id = ?").run(new Date(Date.now() - 25 * 3_600_000).toISOString(), a.id);
    expect(quiet()).not.toBeNull();
  }, SLOW);
});

describe("오류로 끝난 비서 턴", () => {
  const OPTIONS = [{ k: "a", label: "하루 전" }, { k: "b", label: "세 시간 전" }];
  /** 대표 질문과 결재 소식을 한 봉투로 받은 비서 턴. */
  const both = async () => {
    const t = await secretaryOn(), a = await withWorker(t);
    // 둘 다 줄에 선 뒤에 넣는다.
    t.runner.busy.add(t.secretary.id);
    const asked = await t.orch.sendUserMessage(t.project.id, { text: "환불은 언제 되나요?" });
    const { decision } = await t.orch.registerAsk(t.store.requireMember(a.id), { title: "문자 시각", options: OPTIONS, rec: "a" });
    t.orch.flushOwnerDigests(undefined, Date.now() + 600_000);
    await until(() => t.store.listPending(t.secretary.id).filter(d => d.wake).length === 2, "둘 다 기다림");
    t.runner.busy.delete(t.secretary.id);
    void t.orch.pump(t.secretary.id);
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("환불은 언제") && x.includes(decision.id)), "함께 받음").catch(e => { throw new Error(`${e.message} ${JSON.stringify(t.runner.textsTo(t.secretary.id).slice(-3))}`); });
    const turn = () => t.store.listPendingExecutions().find(run => run.memberId === t.secretary.id);
    await until(() => { t.runner.cb({ type: "activity", memberId: t.secretary.id, kind: "text", text: "네" }); return !!turn()?.startedAt; }, "턴 시작");
    const sent = t.runner.textsTo(t.secretary.id).length, last = t.store.db.query<{ n: number }, []>("SELECT MAX(rowid) AS n FROM deliveries").get()!.n;
    const again = () => t.store.db.query<{ kind: string }, [string, number]>("SELECT kind FROM deliveries WHERE member_id = ? AND rowid > ?").all(t.secretary.id, last).map(d => d.kind);
    return { t, asked, decision, sent, again, fail: () => t.runner.fail(t.secretary.id, "agent executor error"), state: () => { const m = t.store.requireMember(t.secretary.id); return { status: m.status, pending: t.store.listPending(m.id).map(d => [d.kind, d.status]), activity: t.store.listActivity(m.id, 8).map(a => a.text) }; }, after: () => t.runner.textsTo(t.secretary.id).slice(sent).join("\n") };
  };
  test("결재 소식만 전했으면 대표 글만, 대표 글에만 답했으면 소식만 다시 넣는다. 둘 다 했으면 넣지 않는다", async () => {
    for (const told of ["news", "owner", "both"]) {
      const s = await both(), { t, decision } = s;
      if (told !== "owner") await t.call(t.secretary, "post", { kind: "알림", title: "문자 시각을 정해 주세요", decision_id: decision.id });
      // 대표 글의 답은 제목 없는 글(턴 끝 글·request.reply)이다. post 는 봉투에 하나뿐인 결재에 이어진다.
      if (told !== "news") recordSecretaryAnswer(t.store, t.store.requireMember(t.secretary.id), "환불은 7일 안에 돼요", { news: false });
      s.fail();
      if (told === "both") {
        await until(() => t.store.requireMember(t.secretary.id).status === "idle", "쉼");
        await Bun.sleep(50);
        expect(s.after()).toBe("");
        continue;
      }
      await until(() => t.runner.textsTo(t.secretary.id).length > s.sent, `${told}: 다시 넣음`).catch(e => { throw new Error(`${e.message} ${JSON.stringify(s.state())}`); });
      expect({ told, again: s.again(), text: s.after() }).toEqual({ told, again: [told === "news" ? "user_message" : "news"], text: expect.stringContaining(told === "news" ? "환불은 언제" : "문자 시각") });
      // 다시 넣은 턴도 그대로 멈추면 안내를 남긴다.
      if (told === "news") {
        s.fail();
        await until(() => t.store.listMessages(t.project.id).some(m => m.body.includes("비서가 답을 만들다 멈췄어요")), "안내");
      }
    }
  }, 60_000);

  test("그 턴에 이미 맡긴 일은 다시 넣은 턴에서 또 맡기지 않는다", async () => {
    const s = await both(), { t, asked, decision } = s;
    await t.call(t.secretary, "post", { kind: "알림", title: "문자 시각을 정해 주세요", decision_id: decision.id });
    const make = () => t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [asked.id] });
    const first = await make();
    s.fail();
    await until(() => t.runner.textsTo(t.secretary.id).length > s.sent, "다시 넣음");
    expect(await make()).toMatchObject({ created: false, request: { id: first.request.id } });
  }, SLOW);
});

test("고쳐 올린 같은 결재에 '답이 없으면 먼저 시작'이 새로 붙으면 비서에게 알린다. 앞 카드도 그랬으면 되풀이하지 않는다", async () => {
  const t = await secretaryOn(), a = await withWorker(t), options = [{ k: "a", label: "하루 전" }, { k: "b", label: "세 시간 전" }];
  const waiting = JSON.stringify({ state: "waiting", choice: "a", undo: "되돌립니다", startsAt: new Date(Date.now() + 1_800_000).toISOString(), worktreeId: "wt" });
  const card = (replaces: string | null, provisional: boolean) => t.store.createDecision({ projectId: t.project.id, memberId: a.id, who: a.name, title: "문자 시각", detail: "", options, rec: "a", ...(replaces ? { replaces } : {}),
    ...(provisional ? { prepare: d => { t.store.db.query("UPDATE decisions SET provisional_json = ? WHERE id = ?").run(waiting, d.id); } } : {}) });
  const news = () => { const w = secretaryBook(t.store).openWindow(t.project.id); return w ? secretaryBook(t.store).items(w.id).filter(i => i.kind === "decision_opened").map(i => i.refId) : []; };
  const tell = async (id: string) => {
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(id)), "소식");
    await t.call(t.secretary, "post", { kind: "알림", title: "문자 시각을 정해 주세요", decision_id: id });
    await idle(t, t.secretary.id);
  };
  const first = card(null, false); await tell(first.id);
  const second = card(first.id, true);
  expect(news()).toEqual([second.id]);
  await tell(second.id);
  card(second.id, true);
  expect(news()).toEqual([]);
}, SLOW);
