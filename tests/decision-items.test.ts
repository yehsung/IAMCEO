// 0.3.5 목록 결재: 카드 한 장에 여러 항목을 담고 항목별로 답한다(server/decision-items.ts).
// - ask 의 items: 모양·검사·되돌릴 수 없는 일의 표시, 옛 앱이 보는 번호 목록과 '추천대로 모두'(되돌릴 수 없는 항목이 있으면 없다).
// - 답: 일부만 보내면 카드가 열린 채 그 답이 한 번에 가고, 남은 것을 다 보내면 닫힌다. 재전송·다른 답·동시에 온 답·전달 실패·직접 띄운 팀장.
// - 비서: 대표가 말한 항목만 옮긴다. 대표 원문 대조(인용·자동 검사)는 대표가 직접 고르고 쓴 것만 본다. 보통 결재는 그대로다.
// 틀은 tests/secretary-fixture.ts·checks-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import type { Decision, Member } from "../shared/types.ts";
import { formatItemsAnswer, isHold, itemNumbers, legacyShape, numberItems, partialAnswerOf, partialRef, riskyItem } from "../server/decision-items.ts";
import { ApiError } from "../server/store.ts";
import { checksOn, refused } from "./checks-fixture.ts";
import { httpApi, ownerSays, secretaryOn, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

const ITEMS = [
  { title: "첫 화면 색", options: [{ k: "a", label: "파랑" }, { k: "b", label: "초록", desc: "봄 느낌" }], rec: "a", rec_reason: "로고와 맞습니다" },
  { title: "문구 길이", desc: "버튼 아래 한 줄", options: [{ k: "s", label: "짧게" }, { k: "l", label: "길게" }], rec: "s", rec_reason: "폰에서 한 줄에 들어갑니다" },
  { title: "사진 순서", options: [{ k: "new", label: "최신순" }, { k: "old", label: "오래된순" }, { k: "memo", label: "직접 정함", needs_note: true }], rec: "new", rec_reason: "새 사진이 먼저 보입니다" },
];
const DEPLOY = { title: "오늘 배포", options: [{ k: "go", label: "올리기" }, { k: "wait", label: "내일" }], rec: "go", rec_reason: "시험이 끝났습니다", irreversible: true };
type Fixture = Awaited<ReturnType<typeof secretaryOn>>;

async function ask(t: Fixture, worker: Member, items: unknown[] = ITEMS, extra: Record<string, unknown> = {}): Promise<Decision> {
  const before = new Set(t.store.listOpenDecisions(t.project.id).map(d => d.id));
  const result = await t.call(worker, "ask", { title: "첫 화면 손보기", detail: "오늘 안에 정해야 내일 시작합니다", items, ...extra });
  if (result.isError) throw new Error(result.text);
  return t.store.listOpenDecisions(t.project.id).find(d => !before.has(d.id))!;
}
async function asked(items?: unknown[]) {
  const t = await secretaryOn(), worker = await withWorker(t), decision = await ask(t, worker, items);
  const api = await httpApi(t);
  const answer = async (body: Record<string, unknown>) => { const res = await api("POST", `/api/decisions/${decision.id}/answer`, body); return { status: res.status, body: await res.json() as any }; };
  const texts = () => [...t.runner.textsTo(worker.id), ...t.store.listPending(worker.id).map(d => d.text)];
  return { ...t, worker, decision, api, answer, texts, now: () => t.store.requireDecision(decision.id) };
}
const codeOf = async (run: () => Promise<unknown>): Promise<string | null> => { try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); } };

describe("ask 의 items", () => {
  test("항목이 번호와 함께 저장되고, 옛 앱이 볼 번호 목록과 '추천대로 모두'가 함께 적힌다. 대화의 질문 글도 같은 목록이다", async () => {
    const t = await asked();
    expect(t.decision.items!.map(i => [i.id, i.title, i.rec, i.recReason])).toEqual([["1", "첫 화면 색", "a", "로고와 맞습니다"], ["2", "문구 길이", "s", "폰에서 한 줄에 들어갑니다"], ["3", "사진 순서", "new", "새 사진이 먼저 보입니다"]]);
    expect(t.decision.items![2]!.options[2]).toEqual({ k: "memo", label: "직접 정함", needsNote: true });
    expect(t.decision.itemsLead).toBe("오늘 안에 정해야 내일 시작합니다");
    expect(t.decision.detail).toContain("오늘 안에 정해야 내일 시작합니다\n\n1. **첫 화면 색**\n   - 파랑\n   - 초록: 봄 느낌\n   - 추천: 파랑 (로고와 맞습니다)\n2. **문구 길이**\n   버튼 아래 한 줄");
    expect(t.decision.options).toEqual([{ k: "all_rec", label: "추천대로 모두", desc: "남은 3개를 모두 추천대로 정합니다" }]);
    expect(t.decision.rec).toBe("all_rec");
    expect(t.store.db.query("SELECT body FROM messages WHERE decision_id = ?").get(t.decision.id)).toEqual({ body: t.decision.detail });
    // 앱이 읽는 길에도 실린다.
    expect((await (await t.api("GET", `/api/decisions/${t.decision.id}`)).json() as any).items).toEqual(t.decision.items);
  });

  test("되돌릴 수 없는 항목이 있거나 추천에 메모가 필요하면 '추천대로 모두'를 만들지 않는다. 표시를 빠뜨린 배포·삭제는 낱말로 알아본다", async () => {
    const t = await asked([...ITEMS, DEPLOY]);
    expect(t.decision.items![3]!.irreversible).toBe(true);
    expect(t.decision.options).toEqual([]);
    expect(t.decision.rec).toBeNull();
    expect(t.decision.detail).toContain("4. **오늘 배포** (되돌리기 어려움)");
    const { irreversible: _, ...unmarked } = DEPLOY;
    expect((await ask(t, t.worker, [ITEMS[0], unmarked])).items![1]!.irreversible).toBe(true);
    // 올린 이가 아니라고 했으면 그대로 둔다.
    expect((await ask(t, t.worker, [ITEMS[0], { ...DEPLOY, title: "배포 안내 글", irreversible: false }])).options).toHaveLength(1);
    expect((await ask(t, t.worker, [ITEMS[0], { ...ITEMS[2], rec: "memo" }])).options).toEqual([]);
  });

  test("틀린 모양은 거절한다: 하나뿐·열셋·선택지 하나·없는 추천·겹친 k·까닭 없음·options 와 함께", async () => {
    const t = await secretaryOn(), worker = await withWorker(t);
    const refuse = (items: unknown[], extra = {}) => refused(t.call(worker, "ask", { title: "묶음", detail: "배경", items, ...extra }));
    await refuse([ITEMS[0]]);
    await refuse(Array.from({ length: 13 }, () => ITEMS[0]));
    await refuse([ITEMS[0], { ...ITEMS[1], options: [{ k: "s", label: "짧게" }] }]);
    expect(await refuse([ITEMS[0], { ...ITEMS[1], rec: "zz" }])).toContain("항목 2");
    expect(await refuse([ITEMS[0], { ...ITEMS[1], options: [{ k: "s", label: "짧게" }, { k: "s", label: "길게" }] }])).toContain("겹칩니다");
    await refuse([ITEMS[0], { ...ITEMS[1], rec_reason: undefined }]);
    await refuse(ITEMS, { options: [{ k: "a", label: "가" }] });
    expect(t.store.listOpenDecisions(t.project.id)).toEqual([]);
  });

  test("항목이 없는 보통 결재는 새 칸이 없고 답 글도 그대로다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "색", detail: "배경", options: [{ k: "a", label: "파랑" }], rec: "a" });
    expect(Object.keys(decision)).not.toContain("items");
    expect(Object.keys(decision)).not.toContain("itemsLead");
    expect(decision.detail).toBe("배경");
    const api = await httpApi(t);
    const refusedAnswer = await api("POST", `/api/decisions/${decision.id}/answer`, { items: [{ id: "1", choice: "a" }] });
    expect([refusedAnswer.status, (await refusedAnswer.json() as any).code]).toEqual([400, "decision_items_missing"]);
    expect((await api("POST", `/api/decisions/${decision.id}/answer`, { choice: "a" })).status).toBe(200);
    await until(() => t.runner.textsTo(worker.id).some(x => x.includes(`[대표 답(원문) '색'] "파랑" #${decision.id}`)), "보통 답");
  });
});

describe("항목별 답", () => {
  test("일부만 보내면 카드는 열린 채 그 답만 한 번에 가고, 남은 것을 보내면 닫히며 앞서 보낸 답도 함께 실린다", async () => {
    const t = await asked([...ITEMS, DEPLOY]);
    const first = await t.answer({ expectedVersion: t.decision.updatedAt, items: [{ id: "1", choice: "b" }, { id: "3", choice: "memo", note: "행사 사진 먼저" }] });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: "open", answeredAt: null, choice: null, note: null });
    expect(first.body.items.map((i: any) => i.answer?.choice ?? null)).toEqual(["b", null, "memo", null]);
    expect(first.body.updatedAt > t.decision.updatedAt).toBe(true);
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("항목별 답 2개")), "첫 답");
    const text = t.runner.textsTo(t.worker.id).find(x => x.includes("항목별 답 2개"))!;
    expect(text).toContain(`[대표 답(원문) '첫 화면 손보기'] 항목별 답 2개, 답하지 않은 항목 2개 #${t.decision.id}\n1. '첫 화면 색' → "초록"(봄 느낌)\n3. '사진 순서' → "직접 정함" 메모 "행사 사진 먼저"\n아직 답하지 않은 항목(답은 이 카드에서 따로 온다. 추측으로 정하지 않는다):\n2. '문구 길이'\n4. '오늘 배포'`);
    // 옛 앱이 보는 글에도 답한 것과 남은 것이 갈린다.
    expect(t.now().detail).toContain("1. **첫 화면 색**\n   - 답함: 초록");
    expect(t.now().detail).toContain("3. **사진 순서**\n   - 답함: 직접 정함 · 행사 사진 먼저");
    // PM 에게는 깨우지 않는 소식으로 간다.
    expect([...t.store.listPending(t.pm.id).map(d => d.text), ...t.runner.textsTo(t.pm.id)].some(x => x.includes("결재에 일부만 답했습니다"))).toBe(true);

    const rest = await t.answer({ expectedVersion: first.body.updatedAt, items: [{ id: "2", choice: "s" }, { id: "4", note: "다음 주에" }] });
    // 항목을 모르는 앱은 '답 없음'이 아니라 '항목별로 답함'으로 보인다.
    expect(rest.body).toMatchObject({ status: "answered", choice: "by_item", note: null, options: [{ k: "by_item", label: "항목별로 답함" }] });
    t.runner.end(t.worker.id);
    await until(() => t.now().status === "delivered", "모두 전달");
    const last = t.runner.textsTo(t.worker.id).find(x => x.includes("앞서 보낸 답:"))!;
    expect(last).toContain(`항목별 답 2개 #${t.decision.id}\n2. '문구 길이' → "짧게"\n4. '오늘 배포' → 메모만 "다음 주에"\n앞서 보낸 답:\n1. '첫 화면 색' → "초록"(봄 느낌)`);
    expect(last).not.toContain("답하지 않은 항목");
  });

  test("같은 답을 다시 보내면 그대로, 답한 항목에 다른 답이면 409, 화면이 낡았으면 409, 틀린 답은 400. 아무것도 더 보내지 않는다", async () => {
    const t = await asked();
    const one = { expectedVersion: t.decision.updatedAt, items: [{ id: "1", choice: "a" }] };
    expect((await t.answer(one)).status).toBe(200);
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("항목별 답 1개")), "첫 답");
    const version = t.now().updatedAt;
    expect((await t.answer(one)).status).toBe(200);
    expect(t.now().updatedAt).toBe(version);
    const fail = async (items: unknown[], extra = {}) => { const r = await t.answer({ expectedVersion: version, items, ...extra }); return [r.status, r.body.code]; };
    expect(await fail([{ id: "1", choice: "b" }])).toEqual([409, "decision_already_answered"]);
    expect((await t.answer({ expectedVersion: t.decision.updatedAt, items: [{ id: "2", choice: "s" }] })).body.code).toBe("decision_changed");
    expect(await fail([{ id: "9", choice: "a" }])).toEqual([400, "decision_item_unknown"]);
    expect(await fail([{ id: "2", choice: "s" }, { id: "2", choice: "l" }])).toEqual([400, "decision_item_repeated"]);
    expect(await fail([{ id: "2", choice: "zz" }])).toEqual([400, "decision_option_unknown"]);
    expect(await fail([{ id: "2" }])).toEqual([400, "decision_answer_empty"]);
    expect(await fail([{ id: "3", choice: "memo" }])).toEqual([400, "decision_note_required"]);
    expect(await fail([{ id: "2", choice: "s" }], { note: "전체 글" })).toEqual([400, "decision_items_alone"]);
    expect(t.now().updatedAt).toBe(version);
    expect(t.texts().filter(x => x.includes("항목별 답"))).toHaveLength(1);
  });

  test("서로 다른 항목의 답이 동시에 와도 한쪽이 다른 쪽의 결과를 받아 가지 않는다", async () => {
    const t = await asked();
    const results = await Promise.all([t.answer({ items: [{ id: "1", choice: "a" }] }), t.answer({ items: [{ id: "2", choice: "l" }] })]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(t.now().items!.map(i => i.answer?.choice ?? null)).toEqual(["a", "l", null]);
    expect(results[1]!.body.items[1].answer.choice).toBe("l");
  });

  test("옛 앱: '추천대로 모두'는 남은 항목을 추천으로 채우고, 글로만 답하면 항목을 짐작해 채우지 않는다", async () => {
    const t = await asked();
    await t.answer({ expectedVersion: t.decision.updatedAt, items: [{ id: "1", choice: "b" }] });
    expect(t.now().options[0]!.desc).toBe("남은 2개를 모두 추천대로 정합니다");
    const all = await t.answer({ choice: "all_rec", note: "금요일까지" });
    expect(all.body).toMatchObject({ status: "answered", choice: "all_rec" });
    expect(all.body.items.map((i: any) => i.answer.choice)).toEqual(["b", "s", "new"]);
    expect(t.texts().join("\n")).toContain(`2. '문구 길이' → "짧게"\n3. '사진 순서' → "최신순"\n카드 전체에 쓴 글: "금요일까지"\n앞서 보낸 답:\n1. '첫 화면 색' → "초록"(봄 느낌)`);

    const memo = await ask(t, t.worker, [...ITEMS, DEPLOY]);
    const res = await t.api("POST", `/api/decisions/${memo.id}/answer`, { note: "1번 2번은 추천대로, 4번은 보류" });
    expect(await res.json()).toMatchObject({ status: "answered", note: "1번 2번은 추천대로, 4번은 보류" });
    expect(t.store.requireDecision(memo.id).items!.every(i => !i.answer)).toBe(true);
    const text = t.texts().find(x => x.includes("4번은 보류"))!;
    expect(text).toContain("항목별 답 0개, 답하지 않은 항목 4개");
    expect(text).toContain("위 글에 없는 것은 추측으로 정하지 말고 다시 묻는다");
  });

  test("전달하지 못해 다시 열면 마지막에 보낸 항목만 직전 답으로 돌아가고, 앞서 보낸 답은 남는다", async () => {
    const t = await asked();
    await t.answer({ items: [{ id: "1", choice: "a" }] });
    await t.answer({ items: [{ id: "2", choice: "l", note: "두 줄까지" }, { id: "3", choice: "new" }] });
    expect(t.now().status).not.toBe("open");
    const reopened = t.store.reopenDecision(t.decision.id);
    expect(reopened.items!.map(i => [i.answer?.choice ?? null, i.last?.choice ?? null, i.last?.note ?? null])).toEqual([["a", null, null], [null, "l", "두 줄까지"], [null, "new", null]]);
    expect(reopened.detail).toContain("2. **문구 길이**\n   버튼 아래 한 줄\n   - 짧게");
    expect(reopened).toMatchObject({ choice: null, lastChoice: null, status: "open" });
    expect(reopened.options[0]!.k).toBe("all_rec");
    expect(reopened.reopenNote).toBeTruthy();
    const again = await t.answer({ expectedVersion: reopened.updatedAt, items: [{ id: "2", choice: "s" }] });
    expect(again.body).toMatchObject({ status: "open", reopenNote: null });
    expect(again.body.items[1].last).toBeUndefined();
    expect(again.body.items[2].last).toEqual({ choice: "new", note: null });
  });

  test("직접 띄운 팀장: 기다리던 ask 가 일부 답을 바로 받고, 남은 답은 수신함으로 한 번만 온다", async () => {
    const t = await secretaryOn(), added = await withWorker(t);
    t.store.db.query("UPDATE members SET origin = 'manual' WHERE id = ?").run(added.id);
    const manual = t.store.requireMember(added.id), decision = await ask(t, manual);
    const waiting = t.orch.askWait(manual, decision.id, 5_000);
    await t.orch.answerDecision(decision.id, { items: [{ id: "1", choice: "a" }] });
    const got = await waiting;
    if (!got.done) throw new Error("일부 답을 받지 못했습니다");
    expect(got.text).toContain(`1. '첫 화면 색' → "파랑"`);
    expect(got.text).toContain("그 답은 wait 로 받습니다");
    expect(await t.orch.askWait(manual, decision.id, 0)).toEqual({ done: false });
    await t.orch.answerDecision(decision.id, { items: [{ id: "2", choice: "s" }, { id: "3", choice: "new" }] });
    const text = await t.orch.waitInbox(manual, 0);
    expect(text).toContain(`2. '문구 길이' → "짧게"`);
    expect(await t.orch.waitInbox(manual, 0)).toBeNull();
    expect(t.store.requireDecision(decision.id).status).toBe("delivered");
  });
});

describe("비서가 대표 말을 항목별 답으로 옮기기", () => {
  test("'1번 3번은 …, 2번은 길게, 4번은 보류': 말한 항목만 답하고 미룬 항목은 남긴다. 팀장에게는 대표 원문과 함께 간다", async () => {
    const t = await asked([...ITEMS, DEPLOY]);
    const said = await ownerSays(t, "1번 3번은 ㅇㅇ, 2번은 두 줄 안으로, 4번은 보류");
    const args = (items: unknown[]) => ({ decision_id: t.decision.id, source_message_id: said.id, items });
    const reply = await t.call(t.secretary, "decision_answer", args([{ item: "1", choice: "a", quote: "1번 3번은 ㅇㅇ" }, { item: "3", choice: "new", quote: "1번 3번은 ㅇㅇ" }, { item: "2", note: "두 줄 안으로", quote: "2번은 두 줄 안으로" }]));
    expect(reply.isError).toBeFalsy();
    expect(reply.text).toContain("남은 항목: 4. 오늘 배포");
    expect(t.now()).toMatchObject({ status: "open" });
    expect(t.now().items![0]!.answer).toMatchObject({ choice: "a", answeredBy: "secretary", sourceMessageId: said.id, quote: "1번 3번은 ㅇㅇ" });
    expect(t.now().items![3]!.answer).toBeUndefined();
    await until(() => t.runner.textsTo(t.worker.id).some(x => x.includes("[대표 답(비서 전달)")), "팀장이 받음");
    expect(t.runner.textsTo(t.worker.id).find(x => x.includes("[대표 답(비서 전달)"))!).toContain(`2. '문구 길이' 대표 원문 "2번은 두 줄 안으로" #${said.id} → 비서 메모 "두 줄 안으로"`);
    // 보류는 답이 아니다: 적으면 항목이 닫히고 팀장은 답을 받은 줄 안다.
    const held = await t.call(t.secretary, "decision_answer", args([{ item: "4", note: "나중에 정할게요", quote: "4번은 보류" }]));
    expect(held.isError).toBe(true);
    expect(held.text).toContain("보류는 답이 아닙니다");
    expect(t.now().items![3]!.answer).toBeUndefined();
    // 비서가 다시 부르면 그대로다.
    expect((await t.call(t.secretary, "decision_answer", args([{ item: "1", choice: "a", quote: "1번 3번은 ㅇㅇ" }]))).isError).toBeFalsy();
  });

  test("대표가 하지 않은 말, 다른 번호를 두고 한 말, 짚지 않은 되돌릴 수 없는 항목, 카드 전체의 답은 거절한다", async () => {
    const t = await asked([...ITEMS, DEPLOY]);
    const said = await ownerSays(t, "1번은 초록으로 하고 나머지는 다 추천대로");
    const answer = (input: Record<string, unknown>) => codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: said.id, ...input }));
    expect(await answer({ items: [{ id: "2", choice: "s", quote: "2번은 짧게" }] })).toBe("decision_item_quote_missing");
    expect(await answer({ items: [{ id: "2", choice: "s", quote: "1번은 초록으로 하고" }] })).toBe("decision_item_quote_missing");
    expect(await answer({ items: [{ id: "4", choice: "go", quote: "나머지는 다 추천대로" }] })).toBe("decision_item_confirm");
    expect(await answer({ choice: "a" })).toBe("decision_items_required");
    expect(await answer({ note: "알아서" })).toBe("decision_items_required");
    expect(t.now().items!.every(i => !i.answer)).toBe(true);
    expect(await answer({ items: [{ id: "1", choice: "b", quote: "1번은 초록으로" }, { id: "2", choice: "s", quote: "나머지는 다 추천대로" }, { id: "3", choice: "new", quote: "나머지는 다 추천대로" }] })).toBeNull();
    const deploy = await ownerSays(t, "4번 배포도 해");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: deploy.id, items: [{ id: "4", choice: "go", quote: "4번 배포도 해" }] }))).toBeNull();
    expect(t.now()).toMatchObject({ status: expect.stringMatching(/answered|delivered/), answeredBy: "secretary", answerSourceMessageId: deploy.id });
    expect(t.now().reanswerableUntil).toBeUndefined();
  });

  test("비서가 보는 소식과 판에 항목 번호·선택지 키·추천이 실린다", async () => {
    const t = await asked([ITEMS[0]!, DEPLOY]);
    await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).some(x => x.includes(`결재 #${t.decision.id}`)), "비서 소식");
    const news = t.runner.textsTo(t.secretary.id).find(x => x.includes(`결재 #${t.decision.id}`))!;
    expect(news).toContain("항목 2개(decision_answer 의 items 로 항목마다 답한다): 1. 「첫 화면 색」 a 「파랑」(추천)/b 「초록」; 2. 「오늘 배포」 go 「올리기」(추천)/wait 「내일」 [되돌릴 수 없음");
    await t.answer({ items: [{ id: "1", choice: "b" }] });
    const board = JSON.parse((await t.call(t.secretary, "board", {})).text);
    expect(board.decisions[0].items).toEqual([{ item: "1", title: "첫 화면 색", answered: "초록" }, { item: "2", title: "오늘 배포", options: [{ k: "go", label: "올리기" }, { k: "wait", label: "내일" }], rec: "go", irreversible: true }]);
  });
});

describe("비서가 다른 항목의 말로 답하지 못한다", () => {
  const two = (rec = "go") => ({ options: [{ k: "go", label: "진행" }, { k: "wait", label: "다음 주" }], rec, rec_reason: "준비가 끝났습니다" });
  const RISKY = { title: "운영 서버 비우기", ...two(), irreversible: true };
  const relay = async (t: Awaited<ReturnType<typeof asked>>, said: string, item: string, quote = said, choice = "go") => {
    t.runner.end(t.secretary.id);
    const message = await ownerSays(t, said);
    return codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: message.id, items: [{ id: item, choice, quote }] }));
  };

  test("시각의 숫자는 항목 번호가 아니고, 제목 낱말이 겹쳐도 번호를 댄 항목에만 쓴다. 번호만 늘어놓은 말도 그 번호만이다", async () => {
    const t = await asked([{ title: "앱 배포", ...two(), irreversible: true }, { title: "서버 배포", ...two(), irreversible: true }, RISKY, { title: "문구", ...two() }]);
    expect(await relay(t, "1번은 추천대로, 나머지는 3시에 다시 볼게", "3", "나머지는 3시에 다시 볼게")).toBe("decision_item_confirm");
    expect(await relay(t, "1번 배포만 해", "2")).toBe("decision_item_quote_missing");
    expect(await relay(t, "1번 서버 배포만 해", "2", "서버 배포만 해")).toBe("decision_item_confirm");
    expect(await relay(t, "1번 비우기만 해", "3", "비우기만 해")).toBe("decision_item_confirm");
    expect(await relay(t, "1, 3 추천대로", "4")).toBe("decision_item_quote_missing");
    expect(await relay(t, "4번 빼고 다 추천대로", "4")).toBe("decision_item_quote_missing");
    expect(await relay(t, "운영 서버 비우기는 빼고 진행해", "3")).toBe("decision_item_confirm");
    expect(t.now().items!.every(i => !i.answer)).toBe(true);
    expect(await relay(t, "1번 배포만 해", "1")).toBeNull();
    expect(await relay(t, "운영 비우기 진행해", "3")).toBeNull();
    expect(t.now().items!.map(i => i.answer?.choice ?? null)).toEqual(["go", null, "go", null]);
  });

  const confirm = async (question: string, item: string, words = "네") => {
    const t = await asked([{ title: "첫 화면 색", ...two() }, RISKY, { title: "문구 길이", ...two() }]);
    await ownerSays(t, "결재 남은 거 뭐 있어");
    const post = await t.call(t.secretary, "post", { kind: "진행", title: question, choices: ["네", "아니요"] });
    expect(post.isError).toBeFalsy();
    t.runner.end(t.secretary.id);
    return relay(t, words, item);
  };
  test("짧은 '네'는 비서가 바로 앞에서 물은 보통 항목에만 쓴다. 되돌릴 수 없는 항목은 그 항목 하나만 물었고 무엇을 하라는지 말해야 한다", async () => {
    expect(await confirm("첫 화면 색은 추천대로 할까요? 남은 결재는 2개예요", "2")).not.toBeNull();
    expect(await confirm("첫 화면 색은 추천대로 할까요? 운영 서버 비우기는 따로 여쭐게요", "2")).toBe("decision_item_confirm");
    // 0.5.1: 그 항목 하나만 물었어도 '네'로는 승인하지 않는다(tests/risky-consent.test.ts).
    expect(await confirm("2번 운영 서버 비우기를 진행할까요?", "2")).toBe("decision_item_confirm");
    expect(await confirm("2번 운영 서버 비우기를 진행할까요?", "2", "비워도 돼")).toBeNull();
    // 보통 항목도 다른 항목을 물은 데 대한 '네'로 답하지 않는다.
    expect(await confirm("첫 화면 색은 추천대로 할까요?", "3")).toBe("decision_item_quote_missing");
    expect(await confirm("첫 화면 색은 추천대로 할까요?", "1")).toBeNull();
  });
});

describe("전달을 그만둔 일부 답", () => {
  const stop = async (t: Awaited<ReturnType<typeof asked>>, id: string) => {
    t.store.markFailed(id, "x");
    t.store.db.query("UPDATE delivery_recovery SET phase = 'needs_owner' WHERE delivery_id = ?").run(id);
    const { version } = t.store.db.query("SELECT version FROM delivery_recovery WHERE delivery_id = ?").get(id) as { version: number };
    await t.orch.recoverDelivery(id, { operationId: crypto.randomUUID(), action: "stop_retry", expectedVersion: version });
  };
  const sent = (t: Awaited<ReturnType<typeof asked>>) => t.store.db.query("SELECT id FROM deliveries WHERE member_id = ? AND kind = 'answer' ORDER BY rowid").all(t.worker.id) as { id: string }[];

  test("그 항목만 다시 열려 같은 답도 다른 답도 받는다. 직전 답은 남고 총괄에게 알린다", async () => {
    const t = await asked();
    t.runner.busy.add(t.worker.id);
    await t.answer({ items: [{ id: "1", choice: "b" }] });
    await stop(t, sent(t)[0]!.id);
    expect(t.now()).toMatchObject({ status: "open", reopenNote: expect.stringContaining(t.worker.name) });
    expect(t.now().items![0]).toMatchObject({ last: { choice: "b", note: null } });
    expect(t.now().items![0]!.answer).toBeUndefined();
    const news = (t.store.db.query("SELECT text FROM deliveries WHERE member_id = ? AND kind = 'system'").all(t.pm.id) as { text: string }[]).map(r => r.text);
    expect(news.some(x => x.includes(`결재 #${t.decision.id} 답 전달`) && x.includes("그 항목들은 다시 열려"))).toBe(true);
    expect((await t.answer({ items: [{ id: "1", choice: "a" }] })).status).toBe(200);
    expect(sent(t)).toHaveLength(2);
  });

  test("뒤에 보낸 답이 살아 있으면 그 글이 앞 답도 싣고 가므로 되돌리지 않는다. 뒤의 것까지 그만두면 둘 다 되돌린다", async () => {
    const t = await asked();
    t.runner.busy.add(t.worker.id);
    await t.answer({ items: [{ id: "1", choice: "b" }] });
    await t.answer({ items: [{ id: "2", choice: "l" }] });
    const [first, second] = sent(t);
    await stop(t, first!.id);
    expect(t.now().items!.map(i => i.answer?.choice ?? null)).toEqual(["b", "l", null]);
    await stop(t, second!.id);
    expect(t.now().items!.map(i => [i.answer?.choice ?? null, i.last?.choice ?? null])).toEqual([[null, "b"], [null, "l"], [null, null]]);
  });

  test("팀장을 닫아 일부 답이 전해지지 못하면 어느 결재의 답인지 총괄이 안다", async () => {
    const t = await asked();
    t.runner.busy.add(t.worker.id);
    await t.answer({ items: [{ id: "1", choice: "b" }] });
    await t.orch.closeMember(t.worker.id);
    const texts = [...t.runner.textsTo(t.pm.id), ...t.store.listPending(t.pm.id).map(d => d.text)];
    expect(texts.find(x => x.includes("답이 전해지지 못했습니다"))).toContain(`결재 #${t.decision.id}`);
  });
});

describe("비서가 옮긴 항목 답을 대표가 앱에서 바꾸기", () => {
  const relayed = async (items = ITEMS.slice(0, 2)) => {
    const t = await asked(items), said = await ownerSays(t, "1번은 초록으로 해");
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: said.id, items: [{ id: "1", choice: "a", quote: "1번은 초록으로 해" }] });
    return t;
  };

  test("열린 카드: 그 항목만 바뀌고 물은 이는 앞 답이 취소됐다는 글을, 비서와 대화는 소식을 받는다. 대표 자신의 답은 바꾸지 못한다", async () => {
    const t = await relayed();
    expect(Date.parse(t.now().items![0]!.answer!.reanswerableUntil!)).toBeGreaterThan(Date.now());
    const got = await t.answer({ items: [{ id: "1", choice: "b" }] });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ status: "open" });
    expect(got.body.items[0].answer).toMatchObject({ choice: "b", was: { choice: "a", note: null } });
    expect(got.body.items[0].answer.answeredBy).toBeUndefined();
    expect(got.body.items[0].answer.reanswerableUntil).toBeUndefined();
    await until(() => t.texts().some(x => x.includes("앞서 비서가 전한 답은 취소")), "팀장이 받음");
    expect(t.texts().find(x => x.includes("앞서 비서가 전한 답은 취소"))!).toContain(`"파랑"`);
    expect([...t.runner.textsTo(t.secretary.id), ...t.store.listPending(t.secretary.id).map(d => d.text)].some(x => x.includes("네가 전한 항목 답을 앱에서 바꿨습니다"))).toBe(true);
    expect((t.store.db.query("SELECT body FROM messages WHERE who = '시스템'").all() as { body: string }[]).some(m => m.body.includes("첫 화면 손보기 · 첫 화면 색"))).toBe(true);
    expect((await t.answer({ items: [{ id: "1", choice: "a" }] })).body.code).toBe("decision_already_answered");
  });

  test("다 답한 카드에서도 24시간 안이면 바뀌고, 새 답 글이 간다. 비서는 바꾸지 못하고 기한이 지나면 대표도 못 한다", async () => {
    const t = await relayed();
    // 열린 카드에서도 비서는 자기가 옮긴 답을 바꾸지 못한다(바꾸는 것은 대표의 몫이다).
    t.runner.end(t.secretary.id);
    const more = await ownerSays(t, "1번은 역시 초록");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: more.id, items: [{ id: "1", choice: "b", quote: "1번은 역시 초록" }] }))).toBe("decision_already_answered");
    await t.answer({ items: [{ id: "2", choice: "s" }] });
    // 저장된 글에는 읽을 때 셈하는 칸이 들어가지 않는다.
    expect((t.store.db.query("SELECT items_json FROM decisions WHERE id = ?").get(t.decision.id) as { items_json: string }).items_json).not.toContain("reanswerableUntil");
    await until(() => { t.runner.end(t.worker.id); return t.now().status === "delivered"; }, "다 전달됨", 4_000);
    t.runner.end(t.secretary.id);
    const again = await ownerSays(t, "1번은 초록이라니까");
    expect(await codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: again.id, items: [{ id: "1", choice: "b", quote: "1번은 초록이라니까" }] }))).toBe("decision_closed");
    const got = await t.answer({ items: [{ id: "1", choice: "b" }] });
    expect(got.status).toBe(200);
    await until(() => { t.runner.end(t.worker.id); return t.now().status === "delivered" && t.runner.textsTo(t.worker.id).some(x => x.includes("앞서 비서가 전한 답은 취소")); }, "새 답이 감", 4_000);
    expect(t.now().items!.map(i => i.answer!.choice)).toEqual(["b", "s"]);

    const late = await relayed();
    const stored = JSON.parse((late.store.db.query("SELECT items_json FROM decisions WHERE id = ?").get(late.decision.id) as { items_json: string }).items_json);
    stored.items[0].answer.at = new Date(Date.now() - 25 * 3_600_000).toISOString();
    late.store.db.query("UPDATE decisions SET items_json = ? WHERE id = ?").run(JSON.stringify(stored), late.decision.id);
    expect(late.now().items![0]!.answer!.reanswerableUntil).toBeUndefined();
    expect((await late.answer({ items: [{ id: "1", choice: "b" }] })).body.code).toBe("decision_already_answered");
  });
});

describe("대표가 한 말로 치는 것", () => {
  test("인용 대조: 대표가 앱에서 고른 버튼 글과 쓴 메모만 친다. 비서가 고른 것과 고르지 않은 선택지는 치지 않는다", async () => {
    const t = await asked();
    const said = await ownerSays(t, "문구는 긴 쪽으로 가자");
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.decision.id, sourceMessageId: said.id, items: [{ id: "2", choice: "l", quote: "문구는 긴 쪽으로 가자" }] });
    await t.answer({ items: [{ id: "1", choice: "b", note: "연한 초록으로 부탁해요" }] });
    expect(t.orch.findQuoteSource(t.project.id, "초록")).toMatchObject({ id: t.decision.id, card: "첫 화면 색" });
    expect(t.orch.findQuoteSource(t.project.id, "연한 초록으로 부탁해요")?.id).toBe(t.decision.id);
    expect(t.orch.findQuoteSource(t.project.id, "길게")).toBeNull();
    expect(t.orch.findQuoteSource(t.project.id, "최신순")).toBeNull();
    await t.answer({ items: [{ id: "3", choice: "old" }] });
    expect(t.orch.findQuoteSource(t.project.id, "항목별로 답함")).toBeNull();
    // 비서가 옮긴 항목은 대표 글에 '무엇을 고른 것인지'로 붙는다.
    expect(t.orch.findQuoteSource(t.project.id, "문구는 긴 쪽으로 가자")?.picked).toContain("2번 「문구 길이」에 비서가 대표 말로 답한 안: 「길게」");
  });

  test("다른 결재를 닫는 근거: 대표가 항목마다 직접 답한 카드는 되고, 비서가 옮긴 항목이 섞인 카드는 안 된다", async () => {
    const t = await asked([ITEMS[0]!, ITEMS[1]!]), mixed = await ask(t, t.worker, [ITEMS[0]!, ITEMS[1]!], { title: "둘째 화면 손보기" });
    const said = await ownerSays(t, "둘째 화면 문구는 길게 가자");
    await t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: mixed.id, sourceMessageId: said.id, items: [{ id: "2", choice: "l", quote: "문구는 길게 가자" }] });
    expect((await t.api("POST", `/api/decisions/${mixed.id}/answer`, { items: [{ id: "1", choice: "a" }] })).status).toBe(200);
    await t.answer({ items: [{ id: "1", choice: "a" }, { id: "2", choice: "s" }] });
    const other = await ask(t, t.worker, [ITEMS[0]!, ITEMS[2]!], { title: "셋째 화면 손보기" });
    const close = (answeredDecisionId: string) => codeOf(() => t.orch.closeAsk(t.pm, { id: other.id, kind: "decided", reason: "같은 색으로 정함", answeredDecisionId, sameIssue: "화면 색" }));
    expect(await close(mixed.id)).toBe("decision_close_evidence_invalid");
    expect(await close(t.decision.id)).toBeNull();
    expect(t.store.requireDecision(other.id)).toMatchObject({ status: "closed", closeQuote: expect.stringContaining("파랑") });
  });

  test("자동 검사: 항목마다 쓴 메모가 답 전달에 이어지고, 원문을 찾을 수 있으며, 다시 열면 그 항목의 것만 내려간다", async () => {
    const t = await checksOn(), decision = await ask(t, t.worker);
    const note = (n: string) => `${decision.id}/${n}`;
    await t.orch.answerDecision(decision.id, { items: [{ id: "1", choice: "a", note: "제목 글자도 함께 키워 줘" }] });
    await t.orch.answerDecision(decision.id, { items: [{ id: "2", choice: "s", note: "끝에 마침표는 빼 줘" }, { id: "3", choice: "new" }] });
    const [first] = t.book.itemsOfSource("decision_note", note("1")), [second] = t.book.itemsOfSource("decision_note", note("2"));
    expect(t.book.sourceText("decision_note", note("1"))).toBe("제목 글자도 함께 키워 줘");
    expect(t.book.quoteOf(first!)).toBe("제목 글자도 함께 키워 줘");
    const partial = t.store.db.query("SELECT text FROM deliveries WHERE member_id = ? AND ref_type IS NULL AND kind = 'answer'").get(t.worker.id) as { text: string };
    expect(partial.text).toContain(first!.id);
    expect(partial.text).not.toContain(second!.id);
    expect(t.book.links(second!.id)).toHaveLength(1);
    t.store.reopenDecision(decision.id);
    expect(t.book.item(first!.id)!.state).toBe("open");
    expect(t.book.item(second!.id)!.state).toBe("replaced");
  });
});

test("일부 답의 전달은 결재 id 와 보낸 때를 refId 로만 가리킨다(글에 든 번호는 보지 않는다)", () => {
  const ref = partialRef("d_real", "2026-01-01T00:00:00.000Z");
  expect(partialAnswerOf({ kind: "answer", refType: null, refId: ref })).toEqual({ decisionId: "d_real", at: "2026-01-01T00:00:00.000Z" });
  expect(partialAnswerOf({ kind: "answer", refType: "decision", refId: "d_real" })).toBeNull();
  expect(partialAnswerOf({ kind: "answer", refType: null, refId: null })).toBeNull();
  expect(partialAnswerOf({ kind: "system", refType: null, refId: ref })).toBeNull();
  const items = numberItems(ITEMS.map(({ rec_reason, ...i }) => ({ ...i, recReason: rec_reason })));
  items[0]!.answer = { choice: "a", note: null, at: "t1" };
  expect(legacyShape({ lead: "Why now", items }, "en").detail).toContain("Answered: 파랑");
});

test("말에 든 항목 번호: 늘어놓은 번호와 범위는 읽고, 시각·개수·판 번호는 항목 번호로 읽지 않는다", () => {
  const read = (words: string, count = 5) => { const { named, excluded } = itemNumbers(words, count); return [[...named].sort().join(""), [...excluded].sort().join("")]; };
  for (const [words, named, excluded = ""] of [
    ["1번 3번은 추천대로", "13"], ["1, 3 추천대로", "13"], ["1,3번 추천대로", "13"], ["1번과 2번 해", "12"], ["1~3번 추천대로", "123"], ["1번부터 3번까지 해", "123"], ["3번까지 해", "123"],
    ["2는 길게", "2"], ["2. 길게", "2"], ["2) 길게", "2"], ["항목 2 길게", "2"], ["item 2 as recommended", "2"], ["#4 go", "4"], ["1 and 3 as recommended", "13"], ["2", "2"],
    ["나머지는 3시에 다시 볼게", ""], ["남은 결재는 2개예요", ""], ["2, 3일 뒤에 하자", ""], ["1번 3시에 해", "1"], ["10% 올려", ""], ["v2.1 로 올려", ""], ["1,000원 결제", ""], ["12월 3일에 배포", ""], ["3 days later", ""], ["네", ""],
    ["3번 빼고 다 추천대로", "", "3"], ["1번은 하고 2번 말고 3번 해", "13", "2"], ["everything except 3", "", "3"],
  ] as [string, string, string?][]) expect([words, ...read(words)]).toEqual([words, named, excluded]);
});

test("미루는 말만 있는 메모는 답이 아니다. 조건이 붙은 말은 답이다", () => {
  for (const note of ["보류", "보류요", "나중에", "나중에 정할게요", "일단 보류해 줘", "hold", "Later."]) expect([note, isHold(note)]).toEqual([note, true]);
  for (const note of ["나중에 색만 바꾸고 지금은 파랑", "보류 표시를 화면에 넣어 줘", "길게", "later versions only"]) expect([note, isHold(note)]).toEqual([note, false]);
});

test("되돌릴 수 없는 항목의 짐작: 설명과 모든 선택지까지 보고, 되돌릴 수 있다고 적은 것은 빼고 본다", () => {
  const item = (title: string, desc?: string, second = "나중에") => ({ title, desc, options: [{ k: "a", label: "진행" }, { k: "b", label: second }] });
  for (const i of [item("고객 기록 정리", "정리한 기록은 영구히 없어집니다"), item("서버 요금제 구매"), item("Send the invoice emails to customers"), item("임시 자료 비우기"), item("정기 구독 해지"), item("기록", "되돌릴 수 없습니다"),
    item("오래된 사진", undefined, "모두 삭제"), item("Cancel the old subscription"), item("Archive", "This cannot be undone")]) expect([i.title, riskyItem(i)]).toEqual([i.title, true]);
  for (const i of [item("첫 화면 색"), item("글자 크기", "언제든 되돌릴 수 있습니다"), item("Font size", "This can be undone"), item("Payload format"), item("비공개로 시작")]) expect([i.title, riskyItem(i)]).toEqual([i.title, false]);
});
