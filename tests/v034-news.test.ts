// 0.3.4: 비서가 너무 자주 말하지 않게(12-23 대표 첫 실사용: 8시간에 비서 글 44개, 같은 결재를 판마다 다시 알림).
// - PM 의 급하지 않은 알림은 모아 두었다가 한 글로(맡긴 요청 30분, 그 밖 2시간). 결재·막힘·완료·급한 알림은 그대로 바로.
// - 물음·추천·선택지가 그대로인 채 고쳐 올린 결재는 새 글 대신 앞 비서 글이 새 카드를 가리킨다. 같은 전달 지연 경고는 1시간 안에 되풀이하지 않는다.
import { describe, expect, test } from "bun:test";
import { DIGEST_DECISION_AWAY_MS, DIGEST_QUIET_MS, DIGEST_QUIET_REQUEST_MS, DIGEST_URGENT_MS, secretaryBook } from "../server/secretary-book.ts";
import { ownerSays, secretaryOn as fixture, withWorker } from "./secretary-fixture.ts";

const secretaryOn = async () => { const t = await fixture(); t.store.decisionGatherMs = DIGEST_DECISION_AWAY_MS; return t; };
type T = Awaited<ReturnType<typeof secretaryOn>>;
const open = (t: T) => secretaryBook(t.store).openWindow(t.project.id);
const items = (t: T) => { const w = open(t); return w ? secretaryBook(t.store).items(w.id) : []; };
const closesIn = (t: T) => Date.parse(open(t)!.closesAt!) - Date.now();
const flush = (t: T, inMs: number) => t.orch.flushOwnerDigests(undefined, Date.now() + inMs);
const near = (value: number, target: number) => { expect(value).toBeGreaterThan(target - 5_000); expect(value).toBeLessThanOrEqual(target); };
const OPTIONS = [{ k: "a", label: "하루 전" }, { k: "b", label: "세 시간 전" }];

describe("모아 두는 알림", () => {
  test("요청과 이어지지 않은 알림은 2시간, 요청과 이어진 알림은 30분 뒤에 모인 것을 한 글로 전한다", async () => {
    const t = await secretaryOn();
    expect(await t.orch.ownerNotify(t.pm, { kind: "알림", title: "시험을 돌리는 중입니다" })).toMatchObject({ gathered: true });
    expect(items(t)).toEqual([expect.objectContaining({ kind: "owner_quiet", wake: true })]);
    near(closesIn(t), DIGEST_QUIET_MS);
    const source = await ownerSays(t, "예약 문자 문구 바꿔 줘");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [source.id], summary: "예약 문자 문구 바꾸기" });
    await t.orch.ownerNotify(t.pm, { kind: "알림", title: "문구 초안을 만들었습니다", requestId: request.id });
    near(closesIn(t), DIGEST_QUIET_REQUEST_MS);
    expect(flush(t, DIGEST_QUIET_REQUEST_MS - 60_000)).toEqual([]);
    const sent = flush(t, DIGEST_QUIET_REQUEST_MS + 1000);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("[소식] 2건");
    expect(sent[0]!.text.match(/\(모음\)/g)!.length).toBeGreaterThanOrEqual(2);
    expect(open(t)).toBeNull();
  });

  test("먼저 나가는 급한 소식에 얹지 않고 새 창으로 옮긴다(잃지 않는다, 때도 그대로)", async () => {
    const t = await secretaryOn();
    await t.orch.ownerNotify(t.pm, { kind: "알림", title: "진행 소식 하나" });
    await t.orch.ownerNotify(t.pm, { kind: "막힘", title: "문자 발송 계정이 없습니다" });
    near(closesIn(t), DIGEST_URGENT_MS);
    const [first] = flush(t, 60_000);
    expect(first!.text).toContain("[소식] 1건");
    expect(first!.text).toContain("문자 발송 계정이 없습니다");
    expect(first!.text).not.toContain("진행 소식 하나");
    expect(items(t).map(i => i.kind)).toEqual(["owner_quiet"]);
    near(closesIn(t), DIGEST_QUIET_MS);
    const [second] = flush(t, DIGEST_QUIET_MS + 1000);
    expect(second!.text).toContain("진행 소식 하나");
  });

  test("urgent 를 준 알림, 완료·막힘, 답이 끝난 결재의 결과는 모으지 않는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    expect((await t.orch.ownerNotify(t.pm, { kind: "알림", title: "지금 단추를 누르지 말아 주세요", urgent: true })).gathered).toBeUndefined();
    near(closesIn(t), DIGEST_URGENT_MS);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "문자 시각", options: OPTIONS, rec: "a" });
    await t.orch.answerDecision(decision.id, { choice: "a" });
    await t.orch.ownerNotify(t.pm, { kind: "알림", title: "하루 전으로 맞췄습니다", decisionId: decision.id });
    await t.orch.ownerNotify(t.pm, { kind: "완료", title: "문자 설정이 끝났습니다" });
    expect(items(t).some(i => i.kind === "owner_quiet")).toBe(false);
  });

  test("아직 열린 결재에 붙인 PM 의 덧말은 모으고, 그 사이 결재가 닫히면 비서에게 줄 때 뺀다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "문자 시각", options: OPTIONS, rec: "a" });
    await t.orch.ownerNotify(t.pm, { kind: "결재", title: "저는 하루 전을 권합니다", decisionId: decision.id });
    expect(items(t).filter(i => i.kind === "owner_quiet")).toHaveLength(1);
    const { closedDecisionNews } = await import("../server/secretary-conversation.ts");
    const note = items(t).find(i => i.kind === "owner_quiet")!;
    expect(closedDecisionNews(t.store, note)).toBe(false);
    await t.orch.answerDecision(decision.id, { choice: "a" });
    expect(closedDecisionNews(t.store, note)).toBe(true);
  });
});

describe("결재", () => {
  test("자리를 비웠으면 1분 모으고, 대화 중이면 3초다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "첫 결재", options: OPTIONS });
    near(closesIn(t), DIGEST_DECISION_AWAY_MS);
    await ownerSays(t, "지금 뭐 하고 있어?");
    await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "둘째 결재", options: OPTIONS });
    near(closesIn(t), DIGEST_URGENT_MS);
  });

  test("같은 제목·추천·선택지로 고쳐 올리면 비서의 앞 글이 새 카드를 가리키고 소식은 다시 만들지 않는다. 제목이 다르거나 아직 전하지 않았으면 예전처럼 전한다", async () => {
    const t = await secretaryOn();
    const worker = t.store.requireMember((await withWorker(t)).id);
    const { decision: first } = await t.orch.registerAsk(worker, { title: "문자 시각", options: OPTIONS });
    flush(t, DIGEST_DECISION_AWAY_MS + 1000);
    const told = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "알림", title: "문자 시각을 골라 주세요", body: "", decisionId: first.id });
    const events: string[] = [];
    t.bus.subscribe((e) => { if (e.type === "message" && e.message?.id === told.id) events.push(e.message.decisionId ?? ""); });
    const { decision: second } = await t.orch.registerAsk(worker, { title: "문자 시각", options: OPTIONS, detail: "문구를 다듬었습니다", replaces: first.id });
    expect(t.store.getMessage(told.id)!.decisionId).toBe(second.id);
    expect(events).toContain(second.id);
    expect(items(t).filter(i => i.kind === "decision_opened")).toEqual([]);
    // 그 뒤 대표가 말을 했으면 앞 글은 위로 밀려났다: 같은 제목이어도 새로 전한다.
    await ownerSays(t, "다른 얘기인데 오늘 뭐 했어?");
    const { decision: again } = await t.orch.registerAsk(worker, { title: "문자 시각", options: OPTIONS, rec: "a", replaces: second.id });
    expect(t.store.getMessage(told.id)!.decisionId).toBe(second.id);
    expect(items(t).filter(i => i.kind === "decision_opened").map(i => i.refId)).toEqual([again.id]);
    const { decision: third } = await t.orch.registerAsk(worker, { title: "문자를 몇 번 보낼까요", options: OPTIONS, replaces: again.id });
    expect(items(t).filter(i => i.kind === "decision_opened").map(i => i.refId)).toEqual([again.id, third.id]);
    // 아직 전하지 않은 카드를 고쳐 올렸다: 새 카드를 전한다(앞 카드 줄은 줄 때 뺀다).
    const { decision: fourth } = await t.orch.registerAsk(worker, { title: "문자를 몇 번 보낼까요", options: OPTIONS, replaces: third.id });
    expect(items(t).filter(i => i.kind === "decision_opened").map(i => i.refId)).toEqual([again.id, third.id, fourth.id]);
  });
});

describe("0.3.4 배포 전 검토", () => {
  const tell = (t: T, decisionId: string) => t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "알림", title: "하루 전을 추천해요", body: "", decisionId });

  test("제목이 같아도 추천이나 선택지가 바뀌면 새로 전하고 앞 글은 옛 카드에 둔다", async () => {
    for (const change of [{ options: OPTIONS, rec: "b" }, { options: [{ k: "a", label: "이틀 전" }, OPTIONS[1]!], rec: "a" }]) {
      const t = await secretaryOn();
      const worker = t.store.requireMember((await withWorker(t)).id);
      const { decision: first } = await t.orch.registerAsk(worker, { title: "문자 시각", options: OPTIONS, rec: "a" });
      flush(t, DIGEST_DECISION_AWAY_MS + 1000);
      const told = tell(t, first.id);
      const { decision: second } = await t.orch.registerAsk(worker, { title: "문자 시각", replaces: first.id, ...change });
      expect(t.store.getMessage(told.id)!.decisionId).toBe(first.id);
      expect(items(t).filter(i => i.kind === "decision_opened").map(i => i.refId)).toEqual([second.id]);
    }
  });

  test("모으는 1분 안에 고쳐 올린 결재는 닫힌 앞 카드를 세지 않고 새 카드를 비서 글에 잇는다. 열린 결재가 둘이면 잇지 않는다", async () => {
    const { newsLinks } = await import("../server/secretary-conversation.ts");
    const t = await secretaryOn();
    const worker = t.store.requireMember((await withWorker(t)).id);
    const { decision: first } = await t.orch.registerAsk(worker, { title: "문자 시각", options: OPTIONS, rec: "a" });
    const { decision: second } = await t.orch.registerAsk(worker, { title: "문자 시각", options: OPTIONS, rec: "b", replaces: first.id });
    const [sent] = flush(t, DIGEST_DECISION_AWAY_MS + 1000);
    expect(newsLinks(t.store, t.secretary, [sent!], {}, null)).toEqual({ decisionId: second.id });
    await t.orch.registerAsk(worker, { title: "색", options: OPTIONS });
    await t.orch.registerAsk(worker, { title: "크기", options: OPTIONS });
    const [two] = flush(t, DIGEST_DECISION_AWAY_MS + 1000);
    expect(newsLinks(t.store, t.secretary, [two!], {}, null)).toEqual({});
    expect(two!.text).toContain("결재마다 post에 decision_id를 넣어");
  });

  test("모습을 바꾸면 다른 프로젝트를 보는 기기의 목록(projects)도 받는다", async () => {
    const t = await secretaryOn();
    const types: string[] = [];
    t.bus.subscribe((e) => { types.push(e.type); });
    t.store.setSecretaryCharacter(t.project.id, "aing_gold");
    expect(types).toContain("project"); expect(types).toContain("projects");
  });

  test("같은 오류로 또 멈춘 것은 거르지 않고, 전달마다 되풀이되는 경고만 1시간에 한 번이다", async () => {
    const t = await secretaryOn();
    const note = (text: string, repeats?: boolean) => (t.orch as unknown as { noteMemberAlert(m: unknown, text: string, repeats?: boolean): void }).noteMemberAlert(t.pm, text, repeats);
    note("오류: 로그인이 풀렸습니다"); note("오류: 로그인이 풀렸습니다");
    note("30분 넘게 전달되지 않았습니다", true); note("30분 넘게 전달되지 않았습니다", true);
    expect(items(t).filter(i => i.kind === "member_alert").map(i => i.text)).toEqual(["오류: 로그인이 풀렸습니다", "오류: 로그인이 풀렸습니다", "30분 넘게 전달되지 않았습니다"]);
  });
});

test("같은 글의 소식이 이미 있었는지 시각으로 가린다", async () => {
  const t = await secretaryOn();
  const book = secretaryBook(t.store);
  const window = book.ensureWindow(t.project.id, t.secretary.id, new Date().toISOString());
  const at = new Date(Date.now() - 30 * 60_000).toISOString();
  book.addItem(window.id, { kind: "member_alert", wake: true, text: "일이 30분 넘게 전달되지 않았습니다" }, at);
  const since = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  expect(book.hasRecent(t.project.id, "member_alert", "일이 30분 넘게 전달되지 않았습니다", since(60))).toBe(true);
  expect(book.hasRecent(t.project.id, "member_alert", "일이 30분 넘게 전달되지 않았습니다", since(20))).toBe(false);
  expect(book.hasRecent(t.project.id, "member_alert", "다른 경고", since(60))).toBe(false);
});
