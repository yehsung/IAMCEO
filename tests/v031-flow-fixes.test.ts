// 0.3.1 재실측(scratchpad v031/measure-031.md §4) 흐름 고침: 문제 3·5·6·7·13·15·16·19.
// - 3: 비서 턴의 덧붙임·취소 확인 글은 요청 요약으로 만든 전용 문구('「…」에 덧붙인 조건을 PM에게 전했어요', 검토 뒤 talk-9), '(앞 일 끝나면 시작)'·#rq_·PM 지시문 없음. 이어받기도.
// - 5: 덧붙임이 PM 에게 아직 안 들어갔으면 owner_notify(완료)로 닫지 않는다. 끝난 지 10분 안의 요청에 덧붙이면 다시 연다.
// - 6: 비서가 choices 로 물은 바로 뒤 짧은 답('ㅇㅇ ㄱㄱ')이 근거면 그 질문과 원래 지시 글을 근거 원문에. 결재 답에서 나온 팀장 지시엔 '결재 「…」에 비서가 대표 말로 답한 안'(검토 뒤 talk-11: 되돌리기 어려운 결재는 '문맥 확인 필요' 그대로).
// - 7: 취소 전달은 급함(그 요청을 다루는 PM 턴을 멈춘다). 취소한 요청엔 정리·되돌리기 지시만, 'request_id 없이 다시'로 살리지 않는다.
// - 13: 비서가 되물은 앞 글은 빼지 않고 PM 원문에 '되물은 글' 표시(검토 뒤). 15: 팀 소식 칸 PM 글의 자료 id 는 이름·칩으로. 16: .iamceo/ 를 공용 info/exclude 에. 19: 판 요약.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 글 견본(요청·덧붙임 전달 글, 팀원 '지금' 칸, 되묻기 질문·단추)은 실제 Gemini 재실측
// 시험 DB(sec031b homeA·homeB)에서 옮겨 왔다.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member } from "../shared/types.ts";
import { formatInstruction, isCleanupTask, REQUEST_ACK_HEAD } from "../server/delivery-text.ts";
import { projectRules } from "../server/project-rules.ts";
import { finishedWork, labelFileIds } from "../server/secretary.ts";
import { boardDigest, handoverText, newsAnswerKind } from "../server/secretary-conversation.ts";
import { DIGEST_WINDOW_MS } from "../server/secretary-book.ts";
import { REQUEST_REOPEN_MS } from "../server/flows/secretary.ts";
import { ensureScratchExcluded, WorktreeGit } from "../server/worktrees.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
type T = Awaited<ReturnType<typeof started>>;
const SLOW = 30_000;

const messages = (t: T) => t.store.listMessages(t.project.id, { limit: 500 });
const ownerChat = (t: On) => t.store.listMessagePage(t.project.id, { scope: { kind: "owner" } }).items;
/** 운영의 MCP 길처럼 Orchestrator 를 거쳐 도구를 부른다(그 턴의 상태가 적힌다). */
const tool = (t: T, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
const stage = (t: On, id: string) => t.orch.ownerRequest(t.project.id, id).stage;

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
/** 비서가 대표 글을 요청으로 넘기고 턴을 끝낸 뒤, PM 이 그 요청을 받아 일하는 중이 될 때까지(PM 의 앞 턴은 끝내 가며). */
async function handed(t: On, text: string, summary?: string) {
  const said = await say(t, text);
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], ...(summary ? { summary } : {}) });
  t.runner.end(t.secretary.id);
  await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(request.id), "PM 이 요청을 받음");
  return { said, request };
}
/** 비서 턴을 끝내고 그 턴의 확인 글이 생길 때까지. */
async function endSecretary(t: On) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
}
/** 비서가 빠른 답 단추(choices)로 되묻는 글(그 대표 글에 답함). 실제 비서 post 의 저장 모양(replyTo·choices)과 같다. */
/** PM 에게 간 마지막 요청 전달 글(kind request). */
function lastRequestText(t: On): string {
  return (t.store.db.query("SELECT text FROM deliveries WHERE member_id = ? AND kind = 'request' ORDER BY rowid DESC LIMIT 1").get(t.pm.id) as { text: string }).text;
}
function asks(t: On, replyTo: string | null, text: string, choices: string[]) {
  return t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "질문", title: text, body: "", replyTo, choices });
}

// ---- 실제 재실측 DB 의 글 견본(homeB deliveries·homeA members·messages) ----
const REAL_AMEND = `[비서 요청 덧붙임 #rq_xFy6Gur97rrV] 메뉴 페이지 신규 제작
사용자 요청(원문, 서버 확인): "아 가격은 아메리카노 4500원"
#msg_5tNbGcuf1Lxg 2026-12-21T06:09:42.438Z
> 아메리카노 4500원
할 일: 요청 #rq_xFy6Gur97rrV(메뉴 페이지 신규 제작)에 대표가 덧붙인 조건. 새로 시작하지 말고, 이 요청을 맡은 팀장에게 보충 지시(team_assign, 같은 request_id, 위 대표 원문을 user_quote 로)로 반영하세요. 아직 안 나간 지시가 있으면 거두고 합쳐 다시 맡기세요`;
const REAL_CANCEL_HEAD = "[비서 요청 #rq_iTEw1WNQDxkS 취소] 메뉴 페이지 신규 제작";
const REAL_OLD_CANCEL_ACK = "비서가 PM에게 요청을 넘겼습니다: 요청 #rq_iTEw1WNQDxkS 취소(메뉴 페이지 신규 제작). 이 요청으로 맡긴 일이 있으면 멈추게 하";
const REAL_NOW = {
  idle: "소개 페이지 휴무일을 '매주 화요일 휴무'로 고치는 중",
  stopped: "메뉴 페이지 만들기는 대표 지시로 멈췄습니다",
  waiting: "바뀐 제목을 올릴 GitHub 저장소가 이미 있는지 확인하는 중",
};
const REAL_ASK = { text: "사이트에서 어느 부분을 어떻게 손볼까요?", choices: ["디자인·화면 정리", "오류·문구 수정", "알아서 살펴보게 할게요"] };

describe("문제 3 넘김 확인 글", () => {
  test("실제 덧붙임·취소 전달 글의 첫 줄에서 요청 요약과 종류를 읽는다(PM 지시문 '할 일:' 줄이 아니라)", () => {
    const amend = REQUEST_ACK_HEAD.exec(REAL_AMEND.split("\n")[0]!)!;
    expect(amend[1]).toBe("덧붙임 ");
    expect(amend[2]).toBe("rq_xFy6Gur97rrV");
    expect(amend[4]).toBe("메뉴 페이지 신규 제작");
    const cancel = REQUEST_ACK_HEAD.exec(REAL_CANCEL_HEAD)!;
    expect(cancel[3]).toBe(" 취소");
    expect(cancel[4]).toBe("메뉴 페이지 신규 제작");
    expect(REQUEST_ACK_HEAD.exec("[비서 요청 #rq_abcDEF123456] 결제 페이지 환불 버튼")![4]).toBe("결제 페이지 환불 버튼");
  });

  test("덧붙임·취소를 비서가 말없이 넘긴 턴: '「요약」에 덧붙인 조건을 PM에게 전했어요'·'「요약」 취소를 PM에게 전했어요'. PM 이 바빠도 '(앞 일 끝나면 시작)' 없음, #rq_·지시문 없음", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요", "메뉴 페이지 신규 제작");
    expect(t.runner.isBusy(t.pm.id)).toBe(true);
    const more = await say(t, "아 가격은 아메리카노 4500원");
    expect((await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [more.id] })).isError).toBeUndefined();
    await endSecretary(t);
    await until(() => ownerChat(t).some(m => m.textCode === "chat.request_amend_handed"), "덧붙임 확인 글");
    const amendAck = ownerChat(t).find(m => m.textCode === "chat.request_amend_handed")!;
    expect(amendAck.body).toBe("「메뉴 페이지 신규 제작」에 추가한 조건을 PM에게 전했어요");
    const stop = await say(t, "메뉴 페이지는 취소해");
    expect((await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id] })).isError).toBeUndefined();
    await endSecretary(t);
    await until(() => ownerChat(t).some(m => m.textCode === "chat.request_cancel_handed"), "취소 확인 글");
    expect(ownerChat(t).find(m => m.textCode === "chat.request_cancel_handed")!.body).toBe("「메뉴 페이지 신규 제작」 취소를 PM에게 전했어요");
    for (const m of ownerChat(t).filter(m => m.kind === "시스템")) {
      expect(m.body).not.toMatch(/rq_|새로 시작하지|앞 일 끝나면 시작|할 일/);
    }
  }, SLOW);

  test("새 요청도 PM 이 바쁠 때 '(앞 일 끝나면 시작)' 없이, 요약의 내부 번호는 지운다", async () => {
    const t = await secretaryOn();
    await handed(t, "결제 페이지에 환불 버튼을 넣어 주세요");
    const next = await say(t, "로그인 화면 문구도 다듬어 주세요");
    await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [next.id], summary: "rq_AbCdEf123456 이어서 로그인 화면 문구 다듬기" });
    await endSecretary(t);
    await until(() => ownerChat(t).filter(m => m.textCode === "chat.request_handed").length >= 2, "두 번째 확인 글");
    const acks = ownerChat(t).filter(m => m.textCode === "chat.request_handed").map(m => m.body);
    expect(acks.at(-1)).toBe("PM에게 맡겼어요: 이어서 로그인 화면 문구 다듬기");
    expect(messages(t).some(m => m.textCode === "chat.request_handed_queued")).toBe(false);
    // 검토 뒤(talk-9): 60자에서 자른 요약은 '…'를 붙인다.
    const long = await say(t, "소개 페이지도 손봐 주세요");
    await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [long.id], summary: "소개 페이지의 가게 소개 문단과 영업시간 표와 찾아오는 길 지도와 주차 안내와 사진 여섯 장을 모두 새로 정리하기" });
    await endSecretary(t);
    await until(() => ownerChat(t).filter(m => m.textCode === "chat.request_handed").length >= 3, "세 번째 확인 글");
    const clipped = ownerChat(t).filter(m => m.textCode === "chat.request_handed").at(-1)!.body;
    expect(clipped.endsWith("…")).toBe(true);
    expect(Array.from(clipped.replace("PM에게 맡겼어요: ", "")).length).toBe(61);
  }, SLOW);

  test("이어받기: 예전 서버가 남긴 잘린 확인 글도 내부 번호를 지우고 싣는다", async () => {
    const t = await secretaryOn();
    t.store.createMessage({ projectId: t.project.id, who: "시스템", kind: "시스템", body: REAL_OLD_CANCEL_ACK });
    const text = handoverText(t.store, t.secretary)!;
    expect(text).toContain("요청 취소(메뉴 페이지 신규 제작)");
    expect(text).not.toContain("rq_iTEw1WNQDxkS");
  }, SLOW);
});

describe("문제 5 덧붙임과 요청 끝", () => {
  test("덧붙임이 PM 에게 아직 안 들어갔으면 owner_notify(완료)를 거절하고 요청은 열린 채, 보고 보완도 묻지 않는다. 들어간 뒤 완료는 받는다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요", "README 다듬기");
    const more = await say(t, "그리고 맨 아래 저작권 문구도 '오늘의 커피'로");
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id] });
    // PM 은 아직 앞 턴(요청 처리)이라 덧붙임은 줄에 있다.
    expect(t.store.listPending(t.pm.id).some(d => d.text.startsWith(`[비서 요청 덧붙임 #${request.id}]`))).toBe(true);
    const refused = await tool(t, t.pm, "owner_notify", { kind: "완료", title: "README 를 다듬었습니다", request_id: request.id });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("덧붙인 조건이 기다려요");
    expect(refused.text).toContain("반영한 뒤 완료로 알리세요");
    expect(stage(t, request.id)).not.toBe("done");
    expect(messages(t).some(m => m.memberId === t.pm.id && m.title === "README 를 다듬었습니다")).toBe(false);
    // 그 턴이 끝나면 덧붙임이 들어가고, 보고 보완은 붙지 않는다.
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(`[비서 요청 덧붙임 #${request.id}]`), "덧붙임이 들어감");
    expect(t.runner.textsTo(t.pm.id).at(-1)).not.toContain("보고 보완");
    const done = await tool(t, t.pm, "owner_notify", { kind: "완료", title: "README 와 저작권 문구를 고쳤습니다", request_id: request.id });
    expect(done.isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("done");
  }, SLOW);

  test("백업에서 되살려 격리한 덧붙임은 스스로 들어가지 않으므로 완료를 막지 않는다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요", "README 다듬기");
    const more = await say(t, "그리고 맨 아래 저작권 문구도 '오늘의 커피'로");
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id] });
    const amend = t.store.listPending(t.pm.id).find(d => d.text.startsWith(`[비서 요청 덧붙임 #${request.id}]`))!;
    // 복원이 남기는 모양(server/restore.ts quarantineOutbound).
    t.store.markHeld(amend.id, "delivery_unknown");
    t.store.updateDeliveryRecovery(amend.id, t.store.getDeliveryRecovery(amend.id)!.version, { phase: "stopped", reason: "restore_reconciliation_required", nextCheckAt: null } as never);
    const done = await tool(t, t.pm, "owner_notify", { kind: "완료", title: "README 를 다듬었습니다", request_id: request.id });
    expect(done.isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("done");
  }, SLOW);

  test("끝난 지 10분 안의 요청에 덧붙이면 409 대신 다시 연다(PM 접수·조건 바뀜·끝난 때 비움), PM 에게 '다시 열었습니다', 묶인 한 번짜리 결정도 되살린다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요", "README 다듬기");
    t.runner.end(t.pm.id);
    const told = await say(t, "README 첫 줄은 영어로 써 주세요");
    expect((await tool(t, t.secretary, "rule", { action: "add", kind: "decision", text: "README 첫 줄은 영어", request_id: request.id, source_message_id: told.id })).isError).toBeUndefined();
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "README 를 다듬었습니다", requestId: request.id });
    expect(stage(t, request.id)).toBe("done");
    expect(projectRules(t.store).list(t.project.id)).toEqual([]);
    const late = await say(t, "그리고 맨 아래 저작권 문구도 '오늘의 커피'로");
    const result = await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [late.id] });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("다시 열어 덧붙였습니다");
    const reopened = t.orch.ownerRequest(t.project.id, request.id);
    expect(reopened).toMatchObject({ stage: "accepted", closedAt: null, closeNote: null });
    expect(reopened.amendedAt).toBeTruthy();
    expect(reopened.resultMessageId).toBeUndefined();
    expect(reopened.sourceMessageIds).toContain(late.id);
    expect(projectRules(t.store).list(t.project.id).map(r => r.text)).toEqual(["README 첫 줄은 영어"]);
    await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(`[비서 요청 덧붙임 #${request.id}]`), "PM 이 덧붙임을 받음");
    const amend = t.runner.textsTo(t.pm.id).find(x => x.includes(`[비서 요청 덧붙임 #${request.id}]`))!;
    expect(amend).toContain("서버가 다시 열었습니다");
    // 다시 끝내면 끝난다(같은 알림 되풀이로 치지 않는다).
    const again = await tool(t, t.pm, "owner_notify", { kind: "완료", title: "저작권 문구도 고쳤습니다", request_id: request.id });
    expect(again.text).not.toContain("이미 끝난 요청");
    expect(stage(t, request.id)).toBe("done");
    expect(REQUEST_REOPEN_MS).toBe(10 * 60_000);
  }, SLOW);

  test("검토 srv-4: 끝난 직후 덧붙여 다시 연 요청의 '끝' 소식은 비서에게 가지 않고, 완료 글 종류로도 치지 않는다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요", "README 다듬기");
    t.runner.end(t.pm.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "README 를 다듬었습니다", requestId: request.id });
    const late = await say(t, "그리고 맨 아래 저작권 문구도 '오늘의 커피'로");
    expect((await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [late.id], reply: "네, 반영할게요." })).isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("accepted");
    // 급함 창이 닫혀 소식 전달이 줄 선다(비서는 아직 대표 글 턴).
    const sent = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const news = sent.length ? sent : t.store.listPending(t.secretary.id).filter(d => d.kind === "news");
    expect(news).toHaveLength(1);
    expect(newsAnswerKind(t.store, news)).toBe("답변");
    await endSecretary(t);
    await until(() => t.store.getDelivery(news[0]!.id)?.status !== "queued", "소식 전달 처리");
    expect(t.store.getDelivery(news[0]!.id)?.status).toBe("failed");
    expect(t.runner.textsTo(t.secretary.id).some(x => x.includes("[소식]") && x.includes("README 다듬기"))).toBe(false);
  }, SLOW);

  test("검토 talk-14: 끝난 요청을 취소하려 하면 도구 오류 글이 되돌릴지 먼저 물으라고 이끈다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요");
    t.runner.end(t.pm.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "끝", requestId: request.id });
    const stop = await say(t, "그거 취소해");
    const refused = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("대표에게 되돌릴지 먼저 물으세요");
    expect(refused.text).not.toContain("새 일이면 새 요청으로 넘기세요");
  }, SLOW);

  test("취소한 요청·10분 넘게 지난 요청은 다시 열지 않는다(409)", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요");
    t.runner.end(t.pm.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "끝", requestId: request.id });
    t.db.query("UPDATE owner_requests SET closed_at = ? WHERE id = ?").run(new Date(Date.now() - REQUEST_REOPEN_MS - 60_000).toISOString(), request.id);
    const late = await say(t, "그리고 저작권 문구도");
    expect(await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [late.id] })).toMatchObject({ isError: true });
    const other = (await handed(t, "소개 페이지도 손봐 주세요")).request;
    const stop = await say(t, "소개 페이지는 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: other.id, sourceMessageIds: [stop.id] });
    const more = await say(t, "아 소개 페이지 사진도");
    const refused = await tool(t, t.secretary, "request", { action: "amend", request_id: other.id, source_message_ids: [more.id] });
    expect(refused.isError).toBe(true);
    expect(stage(t, other.id)).toBe("dropped");
  }, SLOW);
});

describe("문제 7 취소는 PM 을 앞지르고 취소된 일을 살리지 않는다", () => {
  test("PM 이 그 요청을 처리하는 턴이면 그 턴을 멈추고 취소 전달(급함)을 먼저 넣는다", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요");
    const before = t.runner.textsTo(t.pm.id).length;
    const stop = await say(t, "메뉴 페이지는 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    const cancel = t.store.db.query("SELECT urgent FROM deliveries WHERE member_id = ? AND kind = 'request' AND text LIKE ?").get(t.pm.id, `[비서 요청 #${request.id} 취소]%`) as { urgent: number };
    expect(cancel.urgent).toBe(1);
    // 하던 턴이 멈추고 다음 봉투에 취소가 들어간다(멈춤 안내와 함께).
    await until(() => t.runner.textsTo(t.pm.id).length > before && t.runner.textsTo(t.pm.id).at(-1)!.includes(`[비서 요청 #${request.id} 취소]`), "취소가 먼저 들어감");
    expect(t.runner.textsTo(t.pm.id).at(-1)).toContain("하던 턴을 멈추게 했습니다");
  }, SLOW);

  test("이 요청과 상관없는 PM 턴은 멈추지 않는다(취소는 급함으로 그 턴 끝에 맨 먼저)", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요");
    const pm = t.store.requireMember(t.pm.id);
    const worker = await withWorker(t);
    await t.orch.assign(t.project.id, worker.handle, { text: "메뉴 페이지 화면", requestId: request.id }, pm);
    t.runner.end(t.pm.id);
    // PM 은 다른 일(대표가 PM 에게 직접 보낸 글)로 일하는 중이다.
    await t.orch.sendUserMessage(t.project.id, { text: "PM 님, 팀 구성을 한 번 정리해 주세요", targetMemberId: t.pm.id });
    await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes("팀 구성을"), "PM 이 다른 일을 함");
    const sent = t.runner.textsTo(t.pm.id).length;
    const stop = await say(t, "메뉴 페이지는 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    await Bun.sleep(100);
    expect(t.runner.isBusy(t.pm.id)).toBe(true);
    expect(t.runner.textsTo(t.pm.id)).toHaveLength(sent);
    expect(t.store.listPending(t.pm.id).find(d => d.text.startsWith(`[비서 요청 #${request.id} 취소]`))).toMatchObject({ urgent: true, wake: true });
  }, SLOW);

  test("취소한 요청 id 의 team_assign 은 '정리:' 지시만 받는다. 취소 글은 'request_id 없이'가 아니라 '정리:' 와 같은 request_id 를 말한다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요");
    t.runner.end(t.pm.id);
    const stop = await say(t, "메뉴 페이지는 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(`[비서 요청 #${request.id} 취소]`)), "PM 이 취소를 받음");
    const cancel = t.runner.textsTo(t.pm.id).find(x => x.includes(`[비서 요청 #${request.id} 취소]`))!;
    expect(cancel).toContain("이 요청의 일은 새로 맡기지 않습니다");
    expect(cancel).toContain("'정리:'로 시작해 같은 request_id 로");
    const revive = await tool(t, t.pm, "team_assign", { member: worker.handle, text: "메뉴 페이지 화면 마저 만들기", request_id: request.id });
    expect(revive.isError).toBe(true);
    expect(revive.text).toContain("이 요청의 일은 더 맡기지 않습니다");
    expect(revive.text).not.toContain("request_id 없이 다시 부르세요");
    const cleanup = await tool(t, t.pm, "team_assign", { member: worker.handle, text: "정리: 취소된 메뉴 페이지 커밋을 git revert 로 되돌리기", request_id: request.id });
    expect(cleanup.isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("dropped");
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toHaveLength(1);
  }, SLOW);

  test("request_id 없이 맡겨도 그 PM 턴의 일이 취소한 요청뿐이면 정리 지시만 받는다. 다른 일이 있는 턴은 막지 않는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요");
    const stop = await say(t, "메뉴 페이지는 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    // 그 요청을 처리하던 PM 턴이 멈추고 취소 전달로 새 턴이 시작된다.
    await until(() => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(`[비서 요청 #${request.id} 취소]`), "취소 턴");
    const revive = await tool(t, t.pm, "team_assign", { member: worker.handle, text: "메뉴 페이지 만들기" });
    expect(revive.isError).toBe(true);
    expect(revive.text).toContain(`#${request.id}`);
    expect(revive.text).toContain("'정리:'");
    expect(t.store.listPending(worker.id).some(d => d.text.includes("메뉴 페이지 만들기"))).toBe(false);
    expect((await tool(t, t.pm, "team_assign", { member: worker.handle, text: "[정리] 메뉴 페이지 파일을 .iamceo/trash 로 옮기기" })).isError).toBeUndefined();
    // 다른 일(대표 직접 글)이 함께 있는 턴은 막지 않는다.
    t.runner.end(t.pm.id);
    await t.orch.sendUserMessage(t.project.id, { text: "PM 님, 로고 정리도 맡겨 주세요", targetMemberId: t.pm.id });
    await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes("로고 정리"), "다른 일");
    expect((await tool(t, t.pm, "team_assign", { member: worker.handle, text: "로고 정리" })).isError).toBeUndefined();
  }, SLOW);

  test("정리 지시 머리: '정리:'·'[정리]'·'되돌리기:' 만", () => {
    for (const text of ["정리: 커밋 되돌리기", "  [정리] 파일 치우기", "되돌리기: git revert", "정리 : 남은 파일", "[되돌리기] 메뉴"]) expect(isCleanupTask(text)).toBe(true);
    for (const text of ["메뉴 페이지 정리", "정리하기", "이 일 정리해 줘", "", null]) expect(isCleanupTask(text)).toBe(false);
  });
});

describe("문제 13 되물은 앞 글(검토 뒤 srv-1·talk-3: 빼지 않고 표시)", () => {
  test("'사이트 좀 손봐줘' → 비서가 단추로 되물음 → 대표가 새 글: 두 글 다 원문에 남고, PM 글에 앞 글이 되물은 글이라고 적힌다", async () => {
    const t = await secretaryOn();
    const vague = await say(t, "사이트 좀 손봐줘");
    asks(t, vague.id, REAL_ASK.text, REAL_ASK.choices);
    const clear = await say(t, "메인 페이지 제목을 '오늘의 커피'로 바꿔 줘");
    const result = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [vague.id, clear.id] });
    expect(result.isError).toBeUndefined();
    expect(result.text).not.toContain("뺐습니다");
    const request = t.orch.ownerRequests(t.project.id, 0).open.at(-1)!;
    expect(request.sourceMessageIds).toEqual([vague.id, clear.id]);
    const pm = lastRequestText(t);
    expect(pm).toContain(`#${vague.id} ${vague.at} (비서가 이 글에 되물었고, 아래 대표 글이 그 답이다)`);
    expect(pm).toContain(`#${clear.id} ${clear.at}\n`);
  }, SLOW);

  test("배포처를 되물은 뒤 대표가 단추 대신 길게 답해도 실제 일을 말한 앞 글이 PM 원문에 남는다(srv-1)", async () => {
    const t = await secretaryOn();
    const first = await say(t, "메인 페이지 제목을 '오늘의 커피'로 바꾸고 배포해줘");
    asks(t, first.id, "어디에 배포할까요?", ["깃허브 페이지", "그냥 두기"]);
    const where = await say(t, "깃허브 페이지에 올려주고 끝나면 알려줘");
    const result = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [first.id, where.id], reply: "네, PM에게 맡겼어요" });
    expect(result.isError).toBeUndefined();
    const request = t.orch.ownerRequests(t.project.id, 0).open.at(-1)!;
    expect(request.sourceMessageIds).toEqual([first.id, where.id]);
    expect(lastRequestText(t)).toContain("오늘의 커피");
  }, SLOW);

  test("가격을 되물은 뒤의 보충 답(talk-3)·단추 답·되묻지 않은 두 글: 모두 그대로 남고, 되묻지 않았으면 표시도 없다", async () => {
    const t = await secretaryOn();
    const menu = await say(t, "메뉴 페이지에 가격 넣어줘");
    asks(t, menu.id, "어떤 가격으로 넣을까요?", ["지금 가게 가격 그대로", "알아서 정하게 할게요"]);
    const prices = await say(t, "아메리카노 4500원, 라떼 5000원");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [menu.id, prices.id] });
    expect(request.sourceMessageIds).toEqual([menu.id, prices.id]);
    expect(request.quote).toBe("메뉴 페이지에 가격 넣어줘\n\n아메리카노 4500원, 라떼 5000원");
    t.runner.end(t.secretary.id);
    const vague = await say(t, "사이트 좀 손봐줘");
    asks(t, vague.id, REAL_ASK.text, REAL_ASK.choices);
    const pick = await say(t, "오류·문구 수정");
    const { request: picked } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [vague.id, pick.id] });
    expect(picked.sourceMessageIds).toEqual([vague.id, pick.id]);
    const a = await say(t, "결제 페이지 버튼 색 바꿔 줘");
    const b = await say(t, "초록색으로");
    const { request: second } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [a.id, b.id] });
    expect(second.sourceMessageIds).toEqual([a.id, b.id]);
    expect(lastRequestText(t)).toContain(b.body);
    expect(lastRequestText(t)).not.toContain("되물었고");
  }, SLOW);
});

describe("문제 6 짧은 확인 답의 뜻을 남긴다", () => {
  test("rule: 비서가 단추로 물은 바로 뒤 'ㅇㅇ ㄱㄱ'·'ㅇㅇ'가 근거면 원래 지시와 질문을 근거 원문에 함께 싣는다(짧은 글 거절 없음)", async () => {
    const t = await secretaryOn();
    const first = await say(t, "아 오전 말고 오후로 바꿔");
    asks(t, first.id, "앞서 '배포는 오전에만'이라 하셨는데, 오후로 바꿀까요?", ["바꾸기", "그대로 두기"]);
    const ok = await say(t, "ㅇㅇ ㄱㄱ");
    const added = await tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "배포는 오후에만", source_message_id: ok.id });
    expect(added.isError).toBeUndefined();
    const rule = projectRules(t.store).list(t.project.id).find(r => r.text === "배포는 오후에만")!;
    expect(rule.quote).toBe("아 오전 말고 오후로 바꿔 → 확인 「앞서 '배포는 오전에만'이라 하셨는데, 오후로 바꿀까요?」: ㅇㅇ ㄱㄱ");
    // 두 글자 답도 문맥이 있으면 받는다(예전에는 rule_quote_weak).
    const second = await say(t, "금요일 배포도 막아");
    asks(t, second.id, "금요일에는 배포하지 않게 기록할까요?", ["기록하기", "그만두기"]);
    const yes = await say(t, "ㅇㅇ");
    expect((await tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "금요일에는 배포하지 않는다", source_message_id: yes.id })).isError).toBeUndefined();
    // 원문(user_quote)으로 줘도 같다(그 짧은 답 글 전체일 때).
    const third = await say(t, "토요일 배포도 막아");
    asks(t, third.id, "토요일에도 배포하지 않게 기록할까요?", ["기록하기", "그만두기"]);
    await say(t, "ㅇㅇ 해줘");
    expect((await tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "토요일에는 배포하지 않는다", user_quote: "ㅇㅇ 해줘" })).isError).toBeUndefined();
    expect(projectRules(t.store).list(t.project.id).find(r => r.text === "토요일에는 배포하지 않는다")!.quote).toBe("토요일 배포도 막아 → 확인 「토요일에도 배포하지 않게 기록할까요?」: ㅇㅇ 해줘");
    // 되묻지 않은 짧은 글은 예전처럼 거절한다.
    const bare = await say(t, "ㅇㅇ");
    expect(await tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "아무 규칙", source_message_id: bare.id })).toMatchObject({ isError: true });
  }, SLOW);

  test("decision_answer: 짧은 확인 답이면 결재 답 원문(answerQuote)과 팀장에게 가는 답에 질문이 함께 실린다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "로고 색을 두 가지 안 중 어느 것으로 할지 골라 주세요", options: [{ k: "a", label: "갈색" }, { k: "b", label: "깊은 초록" }] });
    await say(t, "로고 어떻게 돼 가?");
    asks(t, null, "로고는 갈색과 깊은 초록 두 안이 있어요. 추천인 깊은 초록으로 할까요?", ["깊은 초록", "갈색"]);
    const ok = await say(t, "ㅇㅇ ㄱㄱ");
    await tool(t, t.secretary, "decision_answer", { decision_id: decision.id, choice: "b", source_message_id: ok.id });
    const answered = t.store.requireDecision(decision.id);
    expect(answered.answerQuote).toBe("확인 「로고는 갈색과 깊은 초록 두 안이 있어요. 추천인 깊은 초록으로 할까요?」: ㅇㅇ ㄱㄱ");
    await until(() => t.runner.textsTo(worker.id).some(x => x.includes("[대표 답(비서 전달)")), "팀장이 답을 받음");
    expect(t.runner.textsTo(worker.id).find(x => x.includes("[대표 답(비서 전달)"))).toContain("확인 「로고는 갈색과");
  }, SLOW);

  test("결재 답에서 나온 팀장 지시: 원문 칸에 '결재 「…」에 비서가 대표 말로 답한 안: 「…」 — 대표 말 \"ㅇㅇ 되돌려\"'. 되돌리기 결재는 '문맥 확인 필요' 그대로(talk-11)", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const pm = t.store.requireMember(t.pm.id);
    const { decision } = await t.orch.registerAsk(pm, { title: "취소한 메뉴 페이지를 이미 저장해 둔 상태인데, 되돌릴지 그대로 둘지 정해 주세요", options: [{ k: "revert", label: "메뉴 페이지와 링크를 모두 되돌린다" }, { k: "keep", label: "그대로 둔다" }] });
    // 0.5.1: 'ㅇㅇ ㄱㄱ'만으로는 되돌리기를 승인하지 않는다(tests/risky-consent.test.ts).
    const nod = await say(t, "ㅇㅇ ㄱㄱ");
    expect((await t.call(t.secretary, "decision_answer", { decision_id: decision.id, choice: "revert", source_message_id: nod.id })).isError).toBe(true);
    const ok = await say(t, "ㅇㅇ 되돌려");
    await tool(t, t.secretary, "decision_answer", { decision_id: decision.id, choice: "revert", source_message_id: ok.id });
    t.runner.end(t.pm.id);
    await t.orch.assign(t.project.id, worker.handle, { text: "정리: 메뉴 페이지를 git revert 로 되돌리기", userQuote: "ㅇㅇ 되돌려" }, t.store.requireMember(t.pm.id));
    await until(() => t.runner.textsTo(worker.id).some(x => x.includes("메뉴 페이지를 git revert")) || t.store.listPending(worker.id).some(d => d.text.includes("메뉴 페이지를 git revert")), "지시");
    const text = [...t.runner.textsTo(worker.id), ...t.store.listPending(worker.id).map(d => d.text)].find(x => x.includes("메뉴 페이지를 git revert"))!;
    expect(text).toContain(`사용자 요청(문맥 확인 필요): 결재 「취소한 메뉴 페이지를 이미 저장해 둔 상태인데, 되돌릴지 그대로 둘지 정해 주세요」에 비서가 대표 말로 답한 안: 「메뉴 페이지와 링크를 모두 되돌린다」 — 대표 말 "ㅇㅇ 되돌려" #${ok.id}`);
    // 되돌리기 어렵지 않은 결재(글꼴 고르기)는 고른 안이 문맥이라 '서버 확인'으로 간다.
    const { decision: font } = await t.orch.registerAsk(pm, { title: "예약 화면 글꼴을 골라 주세요", options: [{ k: "a", label: "둥근 글꼴" }, { k: "b", label: "각진 글꼴" }] });
    const yes = await say(t, "ㅇㅇ 그걸로");
    await tool(t, t.secretary, "decision_answer", { decision_id: font.id, choice: "a", source_message_id: yes.id });
    for (let i = 0; i < 10 && t.runner.isBusy(t.pm.id); i++) { t.runner.end(t.pm.id); await Bun.sleep(30); }
    await t.orch.assign(t.project.id, worker.handle, { text: "예약 화면 글꼴을 둥근 글꼴로 바꾸기", userQuote: "ㅇㅇ 그걸로" }, t.store.requireMember(t.pm.id));
    await until(() => [...t.runner.textsTo(worker.id), ...t.store.listPending(worker.id).map(d => d.text)].some(x => x.includes("둥근 글꼴로 바꾸기")), "글꼴 지시");
    const fontText = [...t.runner.textsTo(worker.id), ...t.store.listPending(worker.id).map(d => d.text)].find(x => x.includes("둥근 글꼴로 바꾸기"))!;
    expect(fontText).toContain(`사용자 요청(원문, 서버 확인): 결재 「예약 화면 글꼴을 골라 주세요」에 비서가 대표 말로 답한 안: 「둥근 글꼴」 — 대표 말 "ㅇㅇ 그걸로" #${yes.id}`);
  }, SLOW);

  test("모드 꺼진 프로젝트의 지시 원문 칸은 글자 그대로(고른 안 없음)", () => {
    const quote = { text: "ㅇㅇ ㄱㄱ", verified: true, source: { id: "msg_aaaaaaaaaaaa", text: "ㅇㅇ ㄱㄱ", at: "2026-12-21T07:55:54.333Z" } };
    expect(formatInstruction("사이트 화면", "되돌리기", quote)).toBe('[총괄] 사이트 화면에게\n사용자 요청(원문, 서버 확인): "ㅇㅇ ㄱㄱ" #msg_aaaaaaaaaaaa 2026-12-21T07:55:54.333Z\n할 일: 되돌리기');
  });
});

describe("문제 15 팀 소식 칸 PM 글의 자료 id", () => {
  test("PM owner_notify·post: 자료 id 는 자료 이름 「…」과 칩, 다른 내부 번호는 지운다. 비서에게 가는 소식은 원문 그대로", async () => {
    const t = await secretaryOn();
    const file = t.store.createFile({ projectId: t.project.id, title: "로고 두 안 비교", who: "PM", body: "비교" });
    const body = `- 두 안을 비교한 시안은 ${file.id} 입니다.\n- 요청 rq_AbCdEf123456 은 끝났습니다.`;
    const { message } = await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "알림", title: "로고 시안을 올렸습니다", body });
    const stored = t.store.requireMessage(message.id);
    expect(stored.body).toBe("- 두 안을 비교한 시안은 「로고 두 안 비교」 입니다.\n- 요청 은 끝났습니다.");
    expect(stored.fileId).toBe(file.id);
    const item = t.db.query("SELECT text FROM owner_digest_items WHERE ref_id = ?").get(message.id) as { text: string };
    expect(item.text).toContain(file.id);
    const posted = await tool(t, t.pm, "post", { kind: "알림", title: `캡처 ${file.id} 확인`, body: "끝" });
    expect(posted.isError).toBeUndefined();
    const post = messages(t).filter(m => m.memberId === t.pm.id).at(-1)!;
    expect(post.title).toBe("캡처 「로고 두 안 비교」 확인");
  }, SLOW);

  test("모드 꺼진 총괄의 글은 글자 그대로. 모르는 자료 id·백틱 안은 이름으로 바꾸지 않는다", async () => {
    const t = await started();
    const file = t.store.createFile({ projectId: t.project.id, title: "시안", who: "총괄", body: "x" });
    await tool(t, t.pm, "post", { kind: "알림", title: `캡처 ${file.id} 확인`, body: "끝" });
    const post = messages(t).filter(m => m.memberId === t.pm.id).at(-1)!;
    expect(post.title).toBe(`캡처 ${file.id} 확인`);
    expect(post.fileId ?? null).toBeNull();
    expect(labelFileIds("`f_AbCdEf123456` 와 f_ZzZzZz999999", () => "이름")).toBe("`f_AbCdEf123456` 와 「이름」");
    expect(labelFileIds("f_AbCdEf123456", () => null)).toBe("f_AbCdEf123456");
  }, SLOW);
});

describe("문제 19 판 요약", () => {
  test("쉬는 팀원의 진행형 '마지막 일'은 끝난 꼴로, 이미 끝난 말·결재 기다림은 그대로", () => {
    expect(finishedWork(REAL_NOW.idle)).toBe("소개 페이지 휴무일을 '매주 화요일 휴무'로 고치는 일");
    expect(finishedWork("메인 페이지 제목을 '오늘의 커피 1'로 바꾸는 중")).toBe("메인 페이지 제목을 '오늘의 커피 1'로 바꾸는 일");
    expect(finishedWork("버튼 색을 바꾸고 있어요")).toBe("버튼 색을 바꾸는 일");
    // 0.3.5: 어간 끝의 ㄹ 은 '는' 앞에서 빠진다. 겹받침은 그대로다.
    for (const [now, done] of [["소개 페이지를 만들고 있어요", "소개 페이지를 만드는 일"], ["여백을 늘리고 있습니다", "여백을 늘리는 일"], ["문을 열고 있다", "문을 여는 일"], ["글을 읽고 있어요", "글을 읽는 일"]]) expect(finishedWork(now!)).toBe(done!);
    expect(finishedWork("로고 확인 중")).toBe("로고 확인");
    expect(finishedWork(REAL_NOW.stopped)).toBeNull();
  });

  test("열린 요청 줄 아래 '덧붙임 hh:mm 「내용」', 팀 줄의 쉬는 팀원은 '마지막 일 「…일」 끝남'", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 화면", "site");
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요", "메뉴 페이지 신규 제작");
    const more = await say(t, "아 가격은 아메리카노 4500원");
    await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id] });
    const stopped = await withWorker(t, "페이지 제작", "page");
    t.db.query("UPDATE members SET now = ?, status = 'idle' WHERE id = ?").run(REAL_NOW.idle, worker.id);
    t.db.query("UPDATE members SET now = ?, status = 'asleep' WHERE id = ?").run(REAL_NOW.stopped, stopped.id);
    const text = boardDigest(t.store, t.secretary, Date.now(), 10_000).text;
    const lines = text.split("\n");
    const at = lines.findIndex(line => line.startsWith(`- ${request.id} `));
    expect(lines[at]).not.toContain("조건 바뀜");
    expect(lines[at + 1]).toMatch(/^ {2}덧붙임 \d\d:\d\d 「아 가격은 아메리카노 4500원」$/);
    expect(text).toContain("- 사이트 화면 · 쉬는 중 · 마지막 일 「소개 페이지 휴무일을 '매주 화요일 휴무'로 고치는 일」 끝남");
    expect(text).toContain(`- 페이지 제작 · 잠듦 · 마지막 일 「${REAL_NOW.stopped}」`);
  }, SLOW);
});

describe("문제 16 .iamceo/ 를 저장소가 무시하게", () => {
  const sh = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd, env: { PATH: "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" } });
    return { code: r.exitCode, out: r.stdout.toString().trim() };
  };
  const git = new WorktreeGit({ env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" } });

  test("공용 .git/info/exclude 에 '.iamceo/' 한 줄(두 번 불러도 한 줄), .gitignore 는 만들지 않는다. 하위 폴더·작업본에서 불러도 공용 폴더에 쓴다. 저장소가 아니면 false", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-scratch-")));
    try {
      sh(repo, "init", "-q", "-b", "main");
      sh(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
      mkdirSync(join(repo, "site"));
      expect(await ensureScratchExcluded(git, join(repo, "site"))).toBe(true);
      expect(await ensureScratchExcluded(git, repo)).toBe(true);
      const exclude = readFileSync(join(repo, ".git", "info", "exclude"), "utf8");
      expect(exclude.split("\n").filter(line => line === ".iamceo/")).toHaveLength(1);
      expect(existsSync(join(repo, ".gitignore"))).toBe(false);
      mkdirSync(join(repo, ".iamceo", "captures"), { recursive: true });
      await Bun.write(join(repo, ".iamceo", "captures", "a.png"), "x");
      await Bun.write(join(repo, "site", "index.html"), "x");
      expect(sh(repo, "status", "--porcelain").out).toBe("?? site/");
      // 작업본에서 불러도 공용 info/exclude 를 본다(이미 있으니 그대로 true).
      sh(repo, "worktree", "add", "-q", join(repo, ".wt"), "-b", "side");
      expect(await ensureScratchExcluded(git, join(repo, ".wt"))).toBe(true);
      expect(sh(join(repo, ".wt"), "check-ignore", "-q", ".iamceo/tmp/chrome").code).toBe(0);
      const plain = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-scratch-plain-")));
      try { expect(await ensureScratchExcluded(git, plain)).toBe(false); } finally { rmSync(plain, { recursive: true, force: true }); }
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test("서버: 비서 모드·작업본을 켠 프로젝트이고 쓰기 서버일 때만(라이브 DB 사본 시험 서버·꺼진 프로젝트는 하지 않는다)", async () => {
    const t = await started();
    sh(t.work, "init", "-q", "-b", "main");
    const before = process.env.IAMCEO_WORKTREE_WRITES;
    try {
      process.env.IAMCEO_WORKTREE_WRITES = "1";
      expect(await t.orch.worktrees.ensureScratchExcluded(t.project)).toBe(false);
      expect(readFileSync(join(t.work, ".git", "info", "exclude"), "utf8")).not.toContain(".iamceo/");
      t.store.setSecretaryMode(t.project.id, { enabled: true });
      process.env.IAMCEO_WORKTREE_WRITES = "0";
      expect(await t.orch.worktrees.ensureScratchExcluded(t.project)).toBe(false);
      process.env.IAMCEO_WORKTREE_WRITES = "1";
      expect(await t.orch.worktrees.ensureScratchExcluded(t.project)).toBe(true);
      expect(readFileSync(join(t.work, ".git", "info", "exclude"), "utf8")).toContain(".iamceo/");
    } finally {
      if (before === undefined) delete process.env.IAMCEO_WORKTREE_WRITES; else process.env.IAMCEO_WORKTREE_WRITES = before;
    }
  }, SLOW);
});
