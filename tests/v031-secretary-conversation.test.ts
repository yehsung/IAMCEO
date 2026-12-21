// 0.3.1 S2(.pumasi/secretary/SPEC-0.3.1.md §3 C2·C3·C4·C6·C8): 비서 대화 논리.
// - C2 모으기(1.8초·최대 6초)·봉투 순서(대표 글이 소식보다 앞)·소식만 있는 턴 멈추고 다시 묶기·request amend·replyTo.
// - C3 판 요약(상한·'앞과 같음')·대화 답 = 턴 끝 글(혼잣말 거름)·request.reply·post 뒤 꼬리 끊기·준비 턴(설정 상수)·팀장용 문장 빼기·Claude 도구 미리 싣기.
// - C4 소식 창(대화 중 10초·자리 비움 120초·급함 3초)·급함 종류·겹침 막기·결재/요청 잇기·T11 비서 턴 오류·T19 「」.
// - C6 이어받기(새 세션·모드를 다시 켬)·같은 CLI 로 돌아오면 옛 세션. C8 비서 모델·effort 저장과 띄울 때 넘기기.
// - 모드가 꺼진 프로젝트(총괄)는 그대로다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 비서의 도구는 운영처럼 Orchestrator.handleAgentTool 로 부른다(턴 상태가 적힌다).
// 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member } from "../shared/types.ts";
import { bracketed, formatRequestAmend } from "../server/delivery-text.ts";
import { DIGEST_ACTIVE_WINDOW_MS, DIGEST_URGENT_MS, DIGEST_WINDOW_MS, digestDue, noteDigest, secretaryBook } from "../server/secretary-book.ts";
import { BOARD_DIGEST_HEAD, boardDigest, gatherDeadline, HANDOVER_HEAD, PREP_TURN_TEXT, secretaryAnswerText } from "../server/secretary-conversation.ts";
import { codexExecutionPreference } from "../server/runner/core.ts";
import { providerLaunch } from "../server/runner/providers.ts";
import type { RunnerMember, StartOpts } from "../server/runner/types.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
type T = Awaited<ReturnType<typeof started>>;
const SLOW = 30_000;

const textsTo = (t: T, id: string) => t.runner.textsTo(id);
const messages = (t: T) => t.store.listMessages(t.project.id, { limit: 500 });
const secretaryMessages = (t: On) => messages(t).filter(m => m.memberId === t.secretary.id);
const activity = (t: T, id: string) => t.store.listActivity(id, 300).map(a => a.text);
/** 운영의 MCP 길처럼 Orchestrator 를 거쳐 도구를 부른다(비서 턴 상태가 적힌다). */
const tool = (t: T, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
/** 가짜 실행기의 턴을 끝 글과 함께 끝낸다. */
function endWith(t: T, memberId: string, finalText: string, isError = false) {
  t.runner.busy.delete(memberId);
  t.runner.cb({ type: "turn_end", memberId, finalText, isError, ...(isError ? { errorText: finalText } : {}) });
}
/** 비서의 앞 턴을 끝내고 대표가 새로 말한다(비서가 그 글을 받아 일하는 중이 될 때까지). */
async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}
/** 그 직원의 앞 턴(보고 보완 등)을 끝내 가며 기다린다. */
async function endUntil(t: T, memberId: string, cond: () => boolean, label: string) {
  const end = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${label} 시간 초과`);
    if (t.runner.isBusy(memberId)) t.runner.end(memberId);
    await Bun.sleep(30);
  }
}
/** [소식] 부분만(판 요약을 빼고). */
const newsPart = (envelope: string) => envelope.slice(envelope.indexOf("[소식]"));
/** 대표 할 일 하나로 소식 창을 열고 지금 닫아 비서에게 [소식] 을 보낸다. */
function newsNow(t: On, title: string) {
  t.store.createTodo({ projectId: t.project.id, title });
  return t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
}

describe("C2 모으기", () => {
  test("gatherDeadline: 마지막 대표 글 + 1.8초, 첫 글부터 최대 6초. 대표 글이 없거나 0초면 모으지 않는다", () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 11, 21, 3, 0, 0) + ms).toISOString();
    const base = Date.parse(at(0));
    const owner = (ms: number, id = `msg_${ms}`) => ({ kind: "user_message" as const, refType: "message" as const, refId: id, wake: true, createdAt: at(ms) });
    expect(gatherDeadline([])).toBeNull();
    expect(gatherDeadline([{ kind: "news", refType: null, refId: null, wake: true, createdAt: at(0) }])).toBeNull();
    expect(gatherDeadline([owner(0)])).toBe(base + 1_800);
    expect(gatherDeadline([owner(0), owner(1_000)])).toBe(base + 2_800);
    // 새 글이 계속 와도 첫 글부터 6초를 넘지 않는다.
    expect(gatherDeadline([owner(0), owner(5_000)])).toBe(base + 6_000);
    expect(gatherDeadline([owner(0)], 0)).toBeNull();
  });

  test("비서가 받는 대표 글: 잇달아 보낸 두 글이 한 봉투로 들어간다(모으는 동안 판정은 gathering)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 400, gatherMaxMs: 3_000 } } });
    const before = textsTo(t, t.secretary.id).length;
    const first = await t.orch.sendUserMessage(t.project.id, { text: "메뉴 페이지도 하나 만들어 줘" });
    await until(() => t.store.pumpVerdict(t.secretary.id)?.code === "gathering", "모으는 중");
    await Bun.sleep(100);
    const second = await t.orch.sendUserMessage(t.project.id, { text: "아 가격은 아메리카노 4500원" });
    await until(() => textsTo(t, t.secretary.id).length > before && t.runner.isBusy(t.secretary.id), "비서가 받음");
    const sent = textsTo(t, t.secretary.id).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`#${first.id}`);
    expect(sent[0]).toContain(`#${second.id}`);
  }, SLOW);

  test("모드가 꺼진 프로젝트의 총괄은 모으지 않는다(대표 글이 곧바로 간다)", async () => {
    const t = await started({ timings: { secretaryChat: { gatherMs: 5_000, gatherMaxMs: 6_000 } } });
    const startedAt = Date.now();
    await t.orch.sendUserMessage(t.project.id, { text: "로그인 화면 봐 줘" });
    await until(() => textsTo(t, t.pm.id).some(x => x.includes("로그인 화면 봐 줘")), "총괄이 받음");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    const envelope = textsTo(t, t.pm.id).find(x => x.includes("로그인 화면 봐 줘"))!;
    expect(envelope).not.toContain(BOARD_DIGEST_HEAD);
    expect(t.store.pumpVerdict(t.pm.id)?.code).not.toBe("gathering");
  }, SLOW);
});

describe("C2 봉투 순서·소식 턴 다시 묶기", () => {
  test("비서 봉투: 판 요약이 맨 앞, 대표 글이 소식보다 앞", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    await say(t, "첫 질문이에요");
    // 비서가 첫 글로 일하는 동안 소식과 대표 글이 줄 선다.
    newsNow(t, "도메인 결제");
    const second = await t.orch.sendUserMessage(t.project.id, { text: "둘째 질문이에요" });
    t.runner.end(t.secretary.id);
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${second.id}`)), "둘째 봉투");
    const envelope = textsTo(t, t.secretary.id).find(x => x.includes(`#${second.id}`))!;
    expect(envelope.startsWith(BOARD_DIGEST_HEAD)).toBe(true);
    expect(envelope).toContain("[소식] 1건");
    expect(envelope.indexOf('[대표] "둘째 질문이에요"')).toBeLessThan(envelope.indexOf("[소식] 1건"));
  }, SLOW);

  test("소식만 받은 턴에 대표 글이 오면(대답 도구 전) 그 턴을 멈추고 대표 글 + 그 소식을 한 봉투로 다시 넣는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const [news] = newsNow(t, "도메인 결제");
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "소식 턴");
    const before = textsTo(t, t.secretary.id).length;
    const said = await t.orch.sendUserMessage(t.project.id, { text: "지금 어디까지 됐어요?" });
    await until(() => textsTo(t, t.secretary.id).length > before && t.runner.isBusy(t.secretary.id), "다시 묶은 봉투");
    const again = textsTo(t, t.secretary.id).at(-1)!;
    expect(again).toContain(`#${said.id}`);
    expect(again).toContain("[소식] 1건");
    expect(again).toContain(bracketed("도메인 결제"));
    expect(again.indexOf("[대표]")).toBeLessThan(again.indexOf("[소식]"));
    expect(activity(t, t.secretary.id).some(x => x.includes("소식만 받은 턴에 대표 글이 와서"))).toBe(true);
    // 소식 창은 다시 넣은 사본을 가리킨다(겹침 막기·결재 잇기가 그 항목을 본다).
    expect(secretaryBook(t.store).windowByDelivery(news!.id)).toBeNull();
  }, SLOW);

  test("소식 턴에 이미 대답 도구를 불렀으면 멈추지 않고 대표 글은 줄 선다. 설정 상수로 끄면 멈추지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    newsNow(t, "앱 심사 서류");
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "소식 턴");
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "앱 심사 서류 할 일이 생겼어요" })).isError).toBeUndefined();
    const before = textsTo(t, t.secretary.id).length;
    const said = await t.orch.sendUserMessage(t.project.id, { text: "알겠어요" });
    await Bun.sleep(150);
    expect(textsTo(t, t.secretary.id).length).toBe(before);
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === said.id)).toBe(true);

    const off = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0, restartNewsTurn: false } } });
    newsNow(off, "도메인 결제");
    await until(() => off.runner.isBusy(off.secretary.id) && textsTo(off, off.secretary.id).some(x => x.includes("[소식] 1건")), "소식 턴");
    const count = textsTo(off, off.secretary.id).length;
    await off.orch.sendUserMessage(off.project.id, { text: "지금 상황은?" });
    await Bun.sleep(150);
    expect(textsTo(off, off.secretary.id).length).toBe(count);
    expect(activity(off, off.secretary.id).some(x => x.includes("소식만 받은 턴에"))).toBe(false);
  }, SLOW);
});

describe("C2 request amend", () => {
  test("덧붙이기: 새 요청 없이 같은 요청으로 PM 에게 [비서 요청 덧붙임], 조건 바뀜·근거 더함, PM 의 보충 지시도 그 요청에 잇는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const said = await say(t, "메뉴 페이지를 새로 만들어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes(request.id)), "PM 이 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "메뉴 페이지 화면", requestId: request.id }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => !t.runner.isBusy(t.pm.id) || textsTo(t, t.pm.id).length > 0, "PM 턴 끝");
    const extra = await say(t, "아 그리고 라떼는 5000원");
    const result = await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [extra.id], note: "라떼 가격" });
    expect(result.text).toMatch(new RegExp(`^요청 #${request.id} 에 덧붙인 조건을 PM에게 넘겼습니다\\(지금 단계: .+\\)\\. 대표에게 반영하겠다고 짧게 답하세요`));
    const after = t.orch.ownerRequest(t.project.id, request.id);
    expect(after.amendedAt).toBeString();
    expect(after.sourceMessageIds).toEqual([said.id, extra.id]);
    expect(after.quote).toContain("라떼는 5000원");
    expect(t.orch.ownerRequests(t.project.id).open).toHaveLength(1);
    // PM 에게 덧붙임 전달(원문 줄은 비서 요청과 같은 머리).
    await until(() => textsTo(t, t.pm.id).some(x => x.includes(`[비서 요청 덧붙임 #${request.id}]`)) || t.store.listPending(t.pm.id).some(d => d.text.includes("[비서 요청 덧붙임")), "PM 덧붙임");
    // 팀 소식 칸의 기록 글(번호 없는 문장, 값 id 는 앱 잇기용).
    const record = messages(t).find(m => m.textCode === "chat.request_amend_record")!;
    expect(record).toMatchObject({ channel: "team", body: "요청 덧붙임: 메뉴 페이지를 새로 만들어 주세요" });
    // 같은 글로 다시 부르면 다시 보내지 않는다. 다른 요청의 근거 글은 받지 않는다.
    expect((await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [extra.id] })).text).toContain("이미 실린 대표 글입니다");
    // PM 이 덧붙임 턴에 request_id 없이 맡겨도 그 요청에 잇는다.
    await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).at(-1)!.includes(`[비서 요청 덧붙임 #${request.id}]`), "PM 이 덧붙임을 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "라떼 가격 5000원 반영" }, t.store.requireMember(t.pm.id));
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toHaveLength(2);
    // 끝난 요청에는 덧붙이지 않는다(새 요청으로).
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "메뉴 페이지 끝", requestId: request.id });
    const late = await say(t, "아 모카도 넣어 줘");
    const closed = await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [late.id] });
    expect(closed).toMatchObject({ isError: true, text: expect.stringContaining("새 요청(create)") });
  }, SLOW);

  test("formatRequestAmend: 머리·원문 줄·할 일(같은 팀장에게 보충 지시)", () => {
    const text = formatRequestAmend("rq_amend0001", "메뉴 페이지", [{ id: "msg_amend0001", body: "라떼는 5000원", at: "2026-12-21T03:00:00.000Z" }], "가격만 바뀜", []);
    const lines = text.split("\n");
    expect(lines[0]).toBe("[비서 요청 덧붙임 #rq_amend0001] 메뉴 페이지");
    expect(lines[1]).toBe('사용자 요청(원문, 서버 확인): "라떼는 5000원"');
    expect(lines.at(-1)).toStartWith("할 일: 요청 #rq_amend0001(메뉴 페이지)에 대표가 덧붙인 조건. 새로 시작하지 말고");
  });
});

describe("C3 판 요약", () => {
  test("열린 결재(선택지·추천 까닭·메모)·열린 요청(단계·담당·경과·막힌 까닭)·24시간 안 끝난 요청·팀·지금 상황. 경과는 열쇠에서 뺀다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "결제 연동", "pay");
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", detail: "카드 결제만 먼저 환불할지 정합니다",
      options: [{ k: "a", label: "전액 환불", desc: "가장 단순" }, { k: "b", label: "메모에 적은 대로", needsNote: true }], rec: "a" });
    const book = secretaryBook(t.store);
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString(), dayAgo = new Date(Date.now() - 25 * 3_600_000).toISOString();
    const open = book.insertRequest({ projectId: t.project.id, sourceMessageIds: ["msg_open0001"], secretaryId: t.secretary.id, pmId: t.pm.id, summary: "로그인 오류 고치기", quote: "로그인 오류", note: null, recordMessageId: null, deliveryId: null, at: hourAgo });
    book.setStage(open, "blocked", "키가 없음");
    const done = book.insertRequest({ projectId: t.project.id, sourceMessageIds: ["msg_done0001"], secretaryId: t.secretary.id, pmId: t.pm.id, summary: "README 한 줄", quote: "README", note: null, recordMessageId: null, deliveryId: null, at: hourAgo });
    book.setStage(done, "done", "맨 아래에 한 줄 넣음", hourAgo);
    const old = book.insertRequest({ projectId: t.project.id, sourceMessageIds: ["msg_old00001"], secretaryId: t.secretary.id, pmId: t.pm.id, summary: "오래된 일", quote: "오래", note: null, recordMessageId: null, deliveryId: null, at: dayAgo });
    book.setStage(old, "done", "끝", dayAgo);
    t.orch.setProjectNow(t.project.id, "결제 붙이는 중");
    const now = Date.now();
    const digest = boardDigest(t.store, t.secretary, now);
    expect(digest.text.split("\n")[0]).toMatch(new RegExp(`^\\[판 요약 · 서버가 붙임, 대표 말 아님\\] \\d\\d:\\d\\d 기준$`));
    expect(digest.text).toContain(`- ${decision.id} 「환불 정책」 · 물은 이 결제 연동 · 선택지 a 「전액 환불」(추천: 가장 단순) / b 「메모에 적은 대로」 · 메모가 필요한 선택지 b · 내용 「카드 결제만 먼저 환불할지 정합니다」`);
    expect(digest.text).toContain(`- ${open} 「로그인 오류 고치기」 · 막힘 · 1시간 0분째 · 막힌 까닭 「키가 없음」`);
    expect(digest.text).toContain(`- ${done} 「README 한 줄」`);
    expect(digest.text).toContain("끝 · 「맨 아래에 한 줄 넣음」");
    expect(digest.text).not.toContain("오래된 일");
    expect(digest.text).toContain("- PM · ");
    expect(digest.text).toContain("- 결제 연동 · 결재 기다림");
    expect(digest.text).toContain("지금 상황: 결제 붙이는 중");
    expect(digest.text.length).toBeLessThanOrEqual(1_200);
    // 경과 시간이 바뀌어도 열쇠는 같다('앞과 같음'), 머리의 시각만 다르다.
    const later = boardDigest(t.store, t.secretary, now + 5 * 60_000);
    expect(later.key).toBe(digest.key);
    expect(later.same).toMatch(/기준: 앞과 같음$/);
  }, SLOW);

  test("상한 1,200자: 넘치면 뒤를 자르고 board 로 미룬다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    for (let i = 0; i < 12; i++) {
      await t.orch.registerAsk(t.store.requireMember(worker.id), { title: `시안 ${i + 1} 고르기 ${"가".repeat(60)}`, detail: "나".repeat(400), options: [{ k: "a", label: "그대로" }, { k: "b", label: "바꾸기" }], rec: "a" });
    }
    const digest = boardDigest(t.store, t.secretary);
    expect(digest.text.length).toBeLessThanOrEqual(1_200);
    expect(digest.text).toMatch(/\(더 있음 \d+줄: board\)$/);
  }, SLOW);

  test("봉투마다 맨 앞에 싣고, 판이 그대로면 다음 봉투는 '앞과 같음' 한 줄", async () => {
    const t = await secretaryOn();
    const first = await say(t, "안녕하세요");
    const envelope = textsTo(t, t.secretary.id).find(x => x.includes(`#${first.id}`))!;
    expect(envelope.startsWith(BOARD_DIGEST_HEAD)).toBe(true);
    expect(envelope).toContain("열린 결재·요청 없음.");
    const second = await say(t, "고마워요");
    const next = textsTo(t, t.secretary.id).find(x => x.includes(`#${second.id}`))!;
    expect(next.split("\n")[0]).toMatch(/기준: 앞과 같음$/);
    expect(next).not.toContain("열린 결재·요청 없음.");
  }, SLOW);
});

describe("C3 대화 답 = 턴 끝 글", () => {
  test("post 없이 끝난 턴의 끝 글이 비서 답(kind 답변, replyTo, 내부 번호 지움). 혼잣말뿐이면 활동에만", async () => {
    const t = await secretaryOn();
    const said = await say(t, "지금 몇 명 일해요?");
    endWith(t, t.secretary.id, "  지금 2명 일하고 있어요. (#msg_abcdefgh12)  ");
    await until(() => secretaryMessages(t).length > 0, "비서 답");
    const answer = secretaryMessages(t).at(-1)!;
    expect(answer).toMatchObject({ kind: "답변", body: "지금 2명 일하고 있어요.", replyTo: said.id, title: "" });
    await until(() => t.store.requireMessage(said.id).reply?.state === "replied", "답함");
    expect(activity(t, t.secretary.id).some(x => x.includes("내부 번호 1개를 지웠습니다"))).toBe(true);

    await say(t, "좋아요");
    const count = secretaryMessages(t).length;
    endWith(t, t.secretary.id, "대표님께 답변을 남겼습니다.");
    await until(() => activity(t, t.secretary.id).some(x => x.includes("대표에게 하는 말이 아니라 남기지 않았습니다")), "혼잣말 활동");
    expect(secretaryMessages(t)).toHaveLength(count);
    expect(secretaryAnswerText("I told the CEO the link is ready.")).toBeNull();
    expect(secretaryAnswerText("네, 맡겼어요.")).toBe("네, 맡겼어요.");
  }, SLOW);

  test("post 로 답한 턴의 끝 글은 버린다. request(reply 없음) 뒤 끝 글이 답이면 '넘겼습니다' 글 없이 그 답이 요청의 답 글", async () => {
    const t = await secretaryOn();
    await say(t, "안녕");
    expect((await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요" })).text).toBe("대표에게 전했어요. 더 할 일이 없으면 글 없이 바로 끝내세요");
    const count = secretaryMessages(t).length;
    endWith(t, t.secretary.id, "대표에게 인사했습니다");
    await Bun.sleep(60);
    expect(secretaryMessages(t)).toHaveLength(count);

    const said = await say(t, "README 맨 아래에 한 줄 추가해 주세요");
    const created = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id] });
    const id = /^요청 #(rq_\S+) 를/.exec(created.text)![1]!;
    endWith(t, t.secretary.id, "네, PM에게 맡겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "네, PM에게 맡겼어요."), "턴 끝 답");
    const answer = secretaryMessages(t).find(m => m.body === "네, PM에게 맡겼어요.")!;
    expect(t.orch.ownerRequest(t.project.id, id).replyMessageId).toBe(answer.id);
    expect(messages(t).some(m => m.textCode === "chat.request_handed" || m.textCode === "chat.request_handed_queued")).toBe(false);
  }, SLOW);

  test("request.reply: 같은 거래에서 비서 글(답변·requestId·replyTo)을 남기고 요청의 답 글로 잇는다. 그 뒤 끝 글은 버린다", async () => {
    const t = await secretaryOn();
    const said = await say(t, "로고 색 바꿔 주세요 #rq_bogus12345");
    const result = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "로고 색", reply: "네, PM에게 맡겼어요. (요청 #rq_abcdefgh12)" });
    expect(result.text).toMatch(/\. 대표에게 전했어요\. 더 할 일이 없으면 글 없이 바로 끝내세요\. 결과는 \[소식\]으로 옵니다$/);
    const id = /^요청 #(rq_\S+) 를/.exec(result.text)![1]!;
    const reply = secretaryMessages(t).at(-1)!;
    expect(reply).toMatchObject({ kind: "답변", body: "네, PM에게 맡겼어요.", replyTo: said.id, requestId: id });
    expect(t.orch.ownerRequest(t.project.id, id).replyMessageId).toBe(reply.id);
    endWith(t, t.secretary.id, "PM 에게 넘기고 대표에게 답했습니다. 끝.");
    await Bun.sleep(60);
    expect(secretaryMessages(t).at(-1)!.id).toBe(reply.id);
    expect(messages(t).some(m => m.textCode === "chat.request_handed" || m.textCode === "chat.request_handed_queued")).toBe(false);
    // 300자를 넘거나 줄이 바뀐 reply 는 받지 않는다.
    const next = await say(t, "다른 것도 해 주세요");
    expect(await tool(t, t.secretary, "request", { action: "create", source_message_ids: [next.id], reply: "첫 줄\n둘째 줄" })).toMatchObject({ isError: true });
  }, SLOW);
});

describe("C3 post 뒤 꼬리 끊기", () => {
  test("답한 뒤 tailCutMs 넘게 도구 호출이 없고 새 대표 글이 기다리면 그 턴을 멈추고 기다리던 글을 넣는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 150 } } });
    await say(t, "안녕하세요");
    await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요. 무엇을 도와드릴까요?" });
    const next = await t.orch.sendUserMessage(t.project.id, { text: "진행 상황 알려 줘" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "기다리던 글이 들어감", 5_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(true);
  }, SLOW);

  test("아직 답하지 않은 턴은 끊지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, restartNewsTurn: false } } });
    await say(t, "README 내용 알려 줘");
    const next = await t.orch.sendUserMessage(t.project.id, { text: "그리고 하나 더" });
    await Bun.sleep(400);
    expect(textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`))).toBe(false);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
  }, SLOW);
});

describe("C3 준비 턴·팀장용 문장·Claude 도구 미리 싣기", () => {
  test("준비 턴(설정 상수 prepTurn): Gemini 비서의 새 세션에 한 번, 끝 글은 대표에게 남기지 않고 대표 글은 그 뒤에 간다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true } } });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    const prep = textsTo(t, t.secretary.id).find(x => x.includes(PREP_TURN_TEXT))!;
    expect(prep).not.toContain(BOARD_DIGEST_HEAD);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요" });
    endWith(t, t.secretary.id, "도구 정의를 확인했습니다.");
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`)), "대표 글");
    expect(secretaryMessages(t)).toHaveLength(0);
    expect(textsTo(t, t.secretary.id).filter(x => x.includes(PREP_TURN_TEXT))).toHaveLength(1);
  }, SLOW);

  test("비서에게는 실행 선호 영어 단락·Gemini '작업 폴더' 절을 싣지 않고, Claude 비서는 도구 검색을 끈다(ENABLE_TOOL_SEARCH=false). 팀장은 그대로", () => {
    expect(codexExecutionPreference("secretary", false)).toBe("");
    expect(codexExecutionPreference("conductor", false)).toContain("Do not spawn native subagents yourself");
    const dir = mkdtempSync(join(tmpdir(), "iamceo-s2-launch-"));
    const opts: StartOpts = { systemPromptFile: join(dir, "rules.md"), mcpConfigFile: join(dir, "mcp.json"), resume: false };
    writeFileSync(opts.systemPromptFile, "비서 지침");
    writeFileSync(opts.mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { command: "/bin/echo", args: ["bridge"], env: { IAMCEO_TOKEN: "t" } } } }));
    const member = (extra: Partial<RunnerMember>): RunnerMember => ({ id: "m_s2launch", sessionGeneration: 1, projectId: "p", cli: "claude", handle: "secretary", name: "비서", cwd: dir, sessionId: null, paneId: null, model: null, effort: null, subagentModel: null, permissionMode: "default", kind: "secretary", ...extra });
    expect(providerLaunch(member({}), opts, { claudeBin: "/bin/echo" }).env.ENABLE_TOOL_SEARCH).toBe("false");
    expect(providerLaunch(member({ kind: "worker", handle: "pay" }), opts, { claudeBin: "/bin/echo" }).env.ENABLE_TOOL_SEARCH).toBeUndefined();
    const home = mkdtempSync(join(tmpdir(), "iamceo-s2-gemini-"));
    mkdirSync(join(home, "run"), { recursive: true });
    const rules = join(home, "run", "m_s2gem.rules.md"), mcp = join(home, "run", "m_s2gem.mcp.json");
    writeFileSync(rules, "비서 지침");
    writeFileSync(mcp, readFileSync(opts.mcpConfigFile, "utf8"));
    const read = (kind: Member["kind"]) => {
      providerLaunch(member({ id: "m_s2gem", cli: "gemini", kind }), { ...opts, systemPromptFile: rules, mcpConfigFile: mcp }, { geminiBin: "/fake/agy", contextHome: home });
      const ruleDir = join(home, "run", "agy", "m_s2gem", ".agents", "rules");
      return readdirSync(ruleDir).map(name => readFileSync(join(ruleDir, name), "utf8")).join("");
    };
    expect(read("secretary")).not.toContain("## 작업 폴더");
    expect(read("worker")).toContain("## 작업 폴더");
  });
});

describe("C4 소식 창·급함·겹침 막기·잇기", () => {
  test("창: 급함 3초, 대표가 5분 안에 비서 칸에 글을 썼으면 10초, 아니면 120초", async () => {
    const t = await secretaryOn();
    const now = Date.now();
    expect(digestDue(t.store, t.project.id, true, now)).toBe(now + DIGEST_URGENT_MS);
    expect(digestDue(t.store, t.project.id, false, now)).toBe(now + DIGEST_WINDOW_MS);
    await say(t, "안녕하세요");
    expect(digestDue(t.store, t.project.id, false, Date.now())).toBeLessThanOrEqual(Date.now() + DIGEST_ACTIVE_WINDOW_MS);
    t.store.createTodo({ projectId: t.project.id, title: "앱 심사 서류" });
    const window = secretaryBook(t.store).openWindow(t.project.id)!;
    expect(Date.parse(window.closesAt!) - Date.now()).toBeLessThanOrEqual(DIGEST_ACTIVE_WINDOW_MS);
    // 대화 중이 아니면 120초 창이다(대표 칸 글이 5분보다 오래됐다고 보는 시각).
    expect(digestDue(t.store, t.project.id, false, Date.now() + 6 * 60_000)).toBe(Date.now() + 6 * 60_000 + DIGEST_WINDOW_MS);
  }, SLOW);

  test("급함: PM 의 완료 알림(요청 없어도)·결재 단 알림은 3초 창, 그 밖의 알림은 대화 창. 닫는 때에 맞춘 타이머가 보낸다", async () => {
    const t = await secretaryOn();
    const book = secretaryBook(t.store);
    const pm = t.store.requireMember(t.pm.id);
    await t.orch.ownerNotify(pm, { kind: "알림", title: "디자인 시안 두 개를 비교 중입니다" });
    const calm = book.openWindow(t.project.id)!;
    expect(Date.parse(calm.closesAt!) - Date.now()).toBeGreaterThan(DIGEST_URGENT_MS + 1_000);
    await t.orch.ownerNotify(pm, { kind: "완료", title: "대표 직접 일 끝났습니다" });
    const urgent = book.openWindow(t.project.id)!;
    expect(Date.parse(urgent.closesAt!) - Date.now()).toBeLessThanOrEqual(DIGEST_URGENT_MS);
    // 30초 틱(시험 틀은 60초) 없이 닫는 때의 타이머가 보낸다.
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes("[소식] 2건")), "급한 소식", 8_000);
    const news = textsTo(t, t.secretary.id).find(x => x.includes("[소식] 2건"))!;
    expect(news).toContain("PM 알림(완료): 「대표 직접 일 끝났습니다」");
    expect(news).not.toContain("\\'");
  }, SLOW);

  test("결재 소식에 내용·추천 까닭·메모가 필요한 선택지, 소식 한 건의 결재는 비서 답 글에 서버가 decision_id 를 잇는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "로고 색", detail: "초록과 파랑 가운데 고릅니다. 대표님만 아시는 가게 색이 있으면 메모로",
      options: [{ k: "a", label: "초록", desc: "가게 간판과 같음" }, { k: "b", label: "메모에 적은 색", needsNote: true }], rec: "a" });
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "결재 소식");
    const news = textsTo(t, t.secretary.id).find(x => x.includes("[소식] 1건"))!;
    expect(news).toContain(`결재 #${decision.id} 「로고 색」 — 「결제 연동」 선택지: a 「초록」(추천: 「가게 간판과 같음」), b 「메모에 적은 색」 메모가 필요한 선택지: b 내용: 「초록과 파랑 가운데 고릅니다. 대표님만 아시는 가게 색이 있으면 메모로」`);
    endWith(t, t.secretary.id, "로고 색을 정해 주셔야 해요. 초록을 추천해요.");
    await until(() => secretaryMessages(t).length > 0, "비서 글");
    expect(secretaryMessages(t).at(-1)).toMatchObject({ kind: "답변", decisionId: decision.id });
  }, SLOW);

  test("겹침 막기: 비서가 이미 decision_id 로 전한 결재 소식은 다시 넣지 않는다(다 빠지면 전달을 거둔다, 일부면 그 줄만 뺀다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const worker = await withWorker(t);
    await say(t, "결재할 거 있어요?");
    // 비서가 일하는 동안 결재가 열리고(급한 소식 항목), 비서는 board 로 보고 그 결재를 대표에게 전한다.
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액" }, { k: "b", label: "부분" }], rec: "a" });
    await tool(t, t.secretary, "post", { kind: "알림", title: "환불 정책을 정해 주셔야 해요", decision_id: decision.id });
    const [news] = t.orch.flushOwnerDigests(undefined, Date.now() + 5_000);
    expect(news).toBeDefined();
    t.runner.end(t.secretary.id);
    await until(() => t.store.getDelivery(news!.id)?.status === "failed", "소식 거둠");
    await Bun.sleep(50);
    expect(textsTo(t, t.secretary.id).some(x => x.includes("[소식]"))).toBe(false);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 대표에게 전한 소식 1건"))).toBe(true);

    // 일부만 다뤘으면 그 줄만 뺀다.
    await say(t, "다른 건요?");
    const { decision: second } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "글자 크기", options: [{ k: "a", label: "크게" }], rec: "a" });
    t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" });
    await tool(t, t.secretary, "post", { kind: "알림", title: "글자 크기를 정해 주셔야 해요", decision_id: second.id });
    const [mixed] = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    t.runner.end(t.secretary.id);
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건") && x.includes("도메인 결제")), "남은 소식");
    const left = newsPart(textsTo(t, t.secretary.id).find(x => x.includes("도메인 결제"))!);
    expect(left).not.toContain("글자 크기");
    expect(t.store.getDelivery(mixed!.id)?.text).not.toContain("글자 크기");
  }, SLOW);

  test("요청 끝 소식 한 건은 비서 답 글에 requestId 를 잇는다. 그 뒤 같은 요청 끝 소식은 다시 넣지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const said = await say(t, "환불 버튼 넣어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id), "PM 받음");
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "환불 버튼 넣었습니다", requestId: request.id });
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건") && x.includes(request.id)), "끝 소식");
    endWith(t, t.secretary.id, "끝났어요. 환불 버튼을 넣었어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "끝났어요. 환불 버튼을 넣었어요."), "비서 글");
    expect(secretaryMessages(t).find(m => m.body === "끝났어요. 환불 버튼을 넣었어요.")).toMatchObject({ requestId: request.id });
  }, SLOW);
});

describe("T11 비서 턴 오류", () => {
  test("이미 답한 턴의 오류는 활동에만(대표 칸 글 없음, 오류 상태 아님)", async () => {
    const t = await secretaryOn();
    await say(t, "안녕하세요");
    await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요" });
    const count = messages(t).length;
    endWith(t, t.secretary.id, "agent executor error: Output retries exhausted after 4 attempts", true);
    await until(() => activity(t, t.secretary.id).some(x => x.includes("Output retries exhausted")), "활동");
    await Bun.sleep(50);
    expect(messages(t)).toHaveLength(count);
    expect(t.store.requireMember(t.secretary.id).status).not.toBe("error");
  }, SLOW);
});

describe("C6 이어받기", () => {
  test("모드가 꺼진 동안 대표↔총괄 대화를 새 비서의 첫 봉투에 싣는다. 모드를 다시 켜면(같은 세션) 다시 싣는다", async () => {
    const t = await started();
    await t.orch.sendUserMessage(t.project.id, { text: "로고 초록색 괜찮게 나왔어?" });
    await until(() => textsTo(t, t.pm.id).some(x => x.includes("로고 초록색")), "총괄이 받음");
    await t.orch.recordPost(t.store.requireMember(t.pm.id), { kind: "진행", title: "네, 초록 시안이 잘 나왔습니다" });
    t.runner.end(t.pm.id);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm" && !t.runner.isBusy(t.pm.id), "PM 다시 열기");
    await until(() => t.store.listPending(secretary.id).every(d => !d.wake), "비서 대기열 비움");
    const asked = await t.orch.sendUserMessage(t.project.id, { text: "방금 내가 총괄한테 뭐 물어봤는지 알아?" });
    await until(() => textsTo(t, secretary.id).some(x => x.includes(`#${asked.id}`)), "비서가 받음");
    const envelope = textsTo(t, secretary.id).find(x => x.includes(`#${asked.id}`))!;
    expect(envelope.startsWith(HANDOVER_HEAD)).toBe(true);
    expect(envelope).toContain("총괄(PM): 「네, 초록 시안이 잘 나왔습니다」");
    expect(envelope).toContain("대표: 「로고 초록색 괜찮게 나왔어?」");
    // 이 봉투의 대표 글은 이어받기에 겹쳐 싣지 않는다.
    expect(envelope.split("방금 내가 총괄한테").length).toBe(2);
    expect(envelope.indexOf(HANDOVER_HEAD)).toBeLessThan(envelope.indexOf(BOARD_DIGEST_HEAD));
    t.runner.end(secretary.id);
    const next = await t.orch.sendUserMessage(t.project.id, { text: "고마워" });
    await until(() => textsTo(t, secretary.id).some(x => x.includes(`#${next.id}`)), "다음 봉투");
    expect(textsTo(t, secretary.id).find(x => x.includes(`#${next.id}`))).not.toContain(HANDOVER_HEAD);
    t.runner.end(secretary.id);
    // 끄고 다시 켜면(잠든 비서를 같은 세션으로 깨움) 다음 봉투에 다시 싣는다.
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await until(() => t.store.requireMember(secretary.id).status !== "asleep" && !t.runner.isBusy(secretary.id), "비서 깨움");
    const back = await t.orch.sendUserMessage(t.project.id, { text: "다시 왔어요" });
    await until(() => textsTo(t, secretary.id).some(x => x.includes(`#${back.id}`)), "다시 켠 뒤 봉투", 15_000);
    expect(textsTo(t, secretary.id).find(x => x.includes(`#${back.id}`))!.startsWith(HANDOVER_HEAD)).toBe(true);
  }, SLOW);

  test("같은 CLI 로 돌아오면(gemini → claude → gemini) 그 CLI 의 옛 세션을 이어 연다", async () => {
    const t = await secretaryOn();
    const first = t.store.requireMember(t.secretary.id);
    expect(first.cli).toBe("gemini");
    await t.orch.patchMemberConfig(t.secretary.id, { cli: "claude" });
    const claude = t.store.requireMember(t.secretary.id);
    expect(claude.cli).toBe("claude");
    expect(claude.sessionId).not.toBe(first.sessionId);
    await t.orch.patchMemberConfig(t.secretary.id, { cli: "gemini" });
    const back = t.store.requireMember(t.secretary.id);
    expect(back.sessionId).toBe(first.sessionId);
    expect(t.runner.starts.at(-1)).toMatchObject({ memberId: t.secretary.id, cli: "gemini", resume: true });
    // 인계 글이 이어 열었다고 적는다.
    expect(t.store.listPending(t.secretary.id).some(d => d.text.includes("이 CLI 로 전에 쓰던 세션을 이어 열었습니다")) ||
      textsTo(t, t.secretary.id).some(x => x.includes("이 CLI 로 전에 쓰던 세션을 이어 열었습니다"))).toBe(true);
  }, SLOW);
});

describe("C8 비서 모델·effort", () => {
  test("설정의 모델·effort 로 비서를 띄우고, 팀원 모델 고르기(PATCH)로 바꾼 값이 설정에 남는다. Gemini 는 캐시에 있을 때만", async () => {
    const t = await started();
    t.store.setSecretaryMode(t.project.id, { cli: "claude", model: "sonnet", effort: "low" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    expect(secretary).toMatchObject({ cli: "claude", modelOverride: "sonnet", effortOverride: "low" });
    await until(() => !t.runner.isBusy(secretary.id) && t.store.listPending(secretary.id).every(d => !d.wake), "비서 쉼");
    await t.orch.patchMemberConfig(secretary.id, { modelOverride: "haiku" });
    expect(t.store.getSecretaryMode(t.project.id)).toMatchObject({ cli: "claude", model: "haiku", effort: "low" });

    const g = await started();
    g.store.setSecretaryMode(g.project.id, { model: "gemini-4-neon", effort: "low" });
    await g.orch.setSecretaryMode(g.project.id, { enabled: true });
    // 캐시(agy models)가 없으면 기본 목록의 이름이라도 넘기지 않는다(계정마다 다를 수 있다).
    expect(g.store.getSecretary(g.project.id)).toMatchObject({ cli: "gemini", modelOverride: null, effortOverride: null });
    const h = await started();
    mkdirSync(join(h.home, "cache"), { recursive: true });
    writeFileSync(join(h.home, "cache", "gemini-models.json"), JSON.stringify({ v: 1, models: [{ value: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium"] }] }));
    h.store.setSecretaryMode(h.project.id, { model: "gemini-4-neon", effort: "low" });
    await h.orch.setSecretaryMode(h.project.id, { enabled: true });
    expect(h.store.getSecretary(h.project.id)).toMatchObject({ cli: "gemini", modelOverride: "gemini-4-neon", effortOverride: "low" });
  }, SLOW);
});

describe("모드가 꺼진 프로젝트는 그대로", () => {
  test("총괄의 봉투에 판 요약·이어받기 없음, 끝 글은 예전처럼 답변(replyTo 없음), post 답은 '보고했습니다', 소식 항목 없음", async () => {
    const t = await started();
    const said = await t.orch.sendUserMessage(t.project.id, { text: "오늘 할 일 알려 줘" });
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes(`#${said.id}`)), "총괄이 받음");
    const envelope = textsTo(t, t.pm.id).find(x => x.includes(`#${said.id}`))!;
    expect(envelope).not.toContain(BOARD_DIGEST_HEAD);
    expect(envelope).not.toContain(HANDOVER_HEAD);
    expect(envelope.startsWith("[대표]")).toBe(true);
    endWith(t, t.pm.id, "  오늘은 결제 붙이기예요. #msg_abcdefgh12 ");
    await until(() => messages(t).some(m => m.memberId === t.pm.id && m.kind === "답변"), "총괄 답");
    const answer = messages(t).find(m => m.memberId === t.pm.id && m.kind === "답변")!;
    // 예전 그대로: 공백·번호를 손대지 않고 replyTo 도 없다.
    expect(answer.body).toBe("  오늘은 결제 붙이기예요. #msg_abcdefgh12 ");
    expect(answer.replyTo).toBeUndefined();
    const again = await t.orch.sendUserMessage(t.project.id, { text: "고마워" });
    // 모드가 꺼진 총괄은 예전처럼 끝 글 답 뒤에도 보고 보완을 받는다(그 턴을 끝내 가며 기다린다).
    await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).at(-1)!.includes(`#${again.id}`), "총괄이 받음");
    const posted = await tool(t, t.pm, "post", { kind: "진행", title: "네" });
    expect(posted.text).toStartWith("보고했습니다 #");
    noteDigest(t.store, t.project.id, { kind: "owner_notify", wake: true, urgent: true, text: "모드가 꺼진 프로젝트" });
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();
  }, SLOW);
});
