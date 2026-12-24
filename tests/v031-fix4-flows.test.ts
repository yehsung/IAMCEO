// 0.3.1 3차 실측(scratchpad v031/measure-031-r3.md §5) 흐름·문구 고침: N1·N10·N6(서버 쪽 저장소 줄)·사소 셋.
// - N1: 요청 단계 reported(팀장 보고 끝, PM 마무리 중)도 done 처럼 cancel 을 409 로 돌려 되돌릴지 묻게 한다. 판 요약 단계 이름은 '만들기 끝남(PM 정리 중)'.
// - N10: 짧은 확인 답 근거의 질문 자리는 질문 글의 title(옛 앱용 '고를 것: …' 줄이 아니라).
// - N6: 판 요약에 '저장소: 원격 …/원격 없음 · 배포처 …' 한 줄(git 을 부르지 않고 파일만, 폴더마다 캐시).
// - 사소: 다시 연 요청의 낡은 '끝' 소식을 거둘 때 맞는 활동 문구, 취소 뒤 PM 의 '맡겼습니다' 안 남김, 비서 post title 의 줄바꿈을 펴서 받기.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 글 견본은 3차 실측 시험 서버 기록(sec031c ev/scen-B owner-dump·ev/bench-A2)에서 옮겨 왔다.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member } from "../shared/types.ts";
import { renderServerText, textRef } from "../shared/server-text.ts";
import { DIGEST_WINDOW_MS } from "../server/secretary-book.ts";
import { confirmQuote } from "../server/secretary-asked.ts";
import { boardDigest, reportedUnmerged, STAGE_TEXT, STAGE_UNMERGED_TEXT } from "../server/secretary-conversation.ts";
import { clearRepoFactsCache, hostOf, remotesOf, REPO_FACTS_CACHE_MS, repoFactsLine } from "../server/repo-facts.ts";
import { foldTitleLines } from "../server/text.ts";
import { ownerSays, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;

const ownerChat = (t: On) => t.store.listMessagePage(t.project.id, { scope: { kind: "owner" } }).items;
const teamChat = (t: On) => t.store.listMessagePage(t.project.id, { scope: { kind: "team" } }).items;
const tool = (t: On, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
const stage = (t: On, id: string) => t.orch.ownerRequest(t.project.id, id).stage;

async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}
async function endUntil(t: On, memberId: string, cond: () => boolean, label: string) {
  const end = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${label} 시간 초과`);
    if (t.runner.isBusy(memberId)) t.runner.end(memberId);
    await Bun.sleep(30);
  }
}
async function endSecretary(t: On) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
}
/** 비서가 대표 글을 요청으로 넘기고, PM 이 그 요청을 받아 일하는 중이 될 때까지. */
async function handed(t: On, text: string, summary?: string) {
  const said = await say(t, text);
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], ...(summary ? { summary } : {}) });
  t.runner.end(t.secretary.id);
  await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes(request.id), "PM 이 요청을 받음");
  return { said, request };
}
/** PM 이 이 요청을 팀장에게 맡기고(request_id), 팀장이 그 지시를 받아 일하는 중이 될 때까지. */
async function assigned(t: On, worker: Member, requestId: string, text: string) {
  const result = await tool(t, t.pm, "team_assign", { member: worker.handle, text, request_id: requestId });
  expect(result.isError).toBeUndefined();
  await until(() => t.runner.isBusy(worker.id) && t.runner.textsTo(worker.id).some(x => x.includes(text)), "팀장이 지시를 받음");
}

describe("N1 팀장이 끝낸(reported) 요청의 취소", () => {
  test("팀장 완료 보고로 reported 가 된 요청에 cancel 하면 409, 되돌릴지 먼저 물으라고 이끈다. reply('멈추라고 전했어요')는 남지 않고 PM 에게 취소도 안 간다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요", "메뉴 페이지 신규 제작");
    await assigned(t, worker, request.id, "메뉴 페이지 만들기");
    t.runner.end(t.pm.id);
    // 실측(neon low r1)과 같은 모양: 팀장이 끝을 보고했고 PM 은 아직 정리 중.
    expect((await tool(t, worker, "post", { kind: "완료", title: "메뉴 페이지를 만들었습니다", body: "메뉴 페이지와 첫 화면 링크를 넣고 커밋했습니다" })).isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("reported");
    expect(STAGE_TEXT.reported).toBe("만들기 끝남(PM 정리 중)");
    expect(boardDigest(t.store, t.secretary).text).toContain(`- ${request.id} 「메뉴 페이지 신규 제작」 · 만들기 끝남(PM 정리 중)`);
    const stop = await say(t, "메뉴 페이지는 취소해");
    // 실측 원문(neon low r1)의 reply.
    const refused = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id], reply: "네, 메뉴 페이지 추가는 멈추라고 전했어요." });
    expect(refused.isError).toBe(true);
    // 검토 r4-3: 글은 요청 성격(조사·문서처럼 만든 것이 없는 일)과 상관없게 '끝난'.
    expect(refused.text).toContain("팀장 일이 이미 끝난 요청이에요");
    expect(refused.text).not.toContain("만들어 둔");
    expect(refused.text).toContain("되돌릴지 먼저 물으세요");
    expect(refused.text).toContain("\"되돌리기\"·\"그대로 두기\"");
    expect(refused.text).toContain("새 요청으로 넘기세요");
    expect(stage(t, request.id)).toBe("reported");
    expect(ownerChat(t).some(m => m.body.includes("멈추라고 전했어요"))).toBe(false);
    expect(t.store.db.query("SELECT 1 FROM deliveries WHERE member_id = ? AND text LIKE ?").get(t.pm.id, `[비서 요청 #${request.id} 취소]%`)).toBeNull();
    // 일하던 팀장에게 멈춤 알림도 넣지 않는다(멈출 것이 없다).
    expect(t.store.db.query("SELECT 1 FROM deliveries WHERE member_id = ? AND text LIKE '%대표가 이 일을 취소했습니다%'").get(worker.id)).toBeNull();
    // 덧붙임은 그대로 받는다(같은 요청에 보충 지시로 다시 맡긴다).
    const more = await say(t, "아 메뉴 사진도 넣어 주세요");
    expect((await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [more.id] })).isError).toBeUndefined();
  }, SLOW);

  /** 팀장이 끝을 보고한 요청에 대표가 사진을 덧붙였다. */
  async function finishedThenAmended(t: On, handOver: boolean) {
    const worker = await withWorker(t, "사이트 수정", "site");
    const { said, request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요", "메뉴 페이지 신규 제작");
    await assigned(t, worker, request.id, "메뉴 페이지 만들기");
    expect((await tool(t, worker, "post", { kind: "완료", title: "메뉴 페이지를 만들었습니다", body: "커밋했습니다" })).isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("reported");
    const more = await say(t, "아 그리고 메뉴 사진도 바꿔 줘");
    const amended = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id] });
    if (handOver) await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && t.runner.textsTo(t.pm.id).at(-1)!.includes("메뉴 사진도 바꿔 줘"), "PM 이 덧붙임을 받음");
    else expect(t.store.getDelivery(amended.deliveryId!)!.status).toBe("queued");
    return { worker, said, request, more, amendId: amended.deliveryId! };
  }
  const cancelled = (t: On, requestId: string) => t.store.db.query("SELECT id, text, urgent FROM deliveries WHERE member_id = ? AND text LIKE ?").all(t.pm.id, `[비서 요청%#${requestId} 취소]%`) as { id: string; text: string; urgent: number }[];

  test("0.4.0: 끝난 일에 덧붙인 것을 PM 이 받기 전에 취소하면 그 덧붙임만 거둔다. 요청은 끝난 그대로고 대표에게도 그렇게 답한다", async () => {
    const t = await secretaryOn();
    const { said, request, more, amendId } = await finishedThenAmended(t, false);
    expect(boardDigest(t.store, t.secretary).text).toContain("덧붙인 일만 취소된다");
    const stop = await say(t, "아니다, 취소해");
    const result = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id], reply: "네, 멈추라고 전했어요." });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("덧붙인 일만 취소했습니다");
    expect(t.store.getDelivery(amendId)!.status).toBe("failed");
    expect(cancelled(t, request.id)).toEqual([]);
    const now = t.orch.ownerRequest(t.project.id, request.id);
    expect(now).toMatchObject({ stage: "reported", sourceMessageIds: [said.id], quote: "메뉴 페이지를 새로 만들어 주세요" });
    expect(now.amendedAt).toBeUndefined();
    expect(ownerChat(t).some(m => m.body === "네, 덧붙인 일(「아 그리고 메뉴 사진도 바꿔 줘」)은 하지 않을게요. 앞서 끝난 일은 그대로 둘게요.")).toBe(true);
    expect(ownerChat(t).some(m => m.body.includes("멈추라고 전했어요"))).toBe(false);
    // 덧붙임이 없어졌으니 한 번 더 취소하라는 말은 예전처럼 되돌릴지 묻는다.
    const again = await say(t, "그것도 취소해");
    expect((await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [again.id] })).isError).toBe(true);
    // 마음을 바꿔 다시 하라고 하면 그 글로 다시 덧붙인다.
    const redo = await say(t, "역시 사진도 바꿔 줘");
    expect(await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id, redo.id] })).toMatchObject({ created: true });
  }, SLOW);

  test("0.4.0: PM 이 덧붙임을 이미 받았으면 급한 글로 덧붙인 일만 하지 말라고 전한다. 앞서 끝난 일은 되돌리게 하지 않는다", async () => {
    const t = await secretaryOn();
    const { request, worker, amendId } = await finishedThenAmended(t, true);
    const stop = await say(t, "아니다, 취소해");
    const result = await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    expect(result).toMatchObject({ created: true, amendmentOnly: true });
    expect(result.halt).toBeUndefined();
    const [notice, ...more] = cancelled(t, request.id);
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ id: result.deliveryId!, urgent: 1 });
    expect(notice!.text).toStartWith(`[비서 요청 덧붙임 #${request.id} 취소] 메뉴 페이지 신규 제작`);
    expect(notice!.text).toContain(`하지 않을 덧붙임(#${amendId}): "아 그리고 메뉴 사진도 바꿔 줘"`);
    expect(notice!.text).toContain("앞서 끝난 일은 되돌리지 말고");
    expect(stage(t, request.id)).toBe("reported");
    await endUntil(t, t.pm.id, () => t.runner.textsTo(t.pm.id).some(x => x.includes(`덧붙임 #${request.id} 취소]`)), "PM 이 취소를 받음");
    // 취소 글을 기다리는 덧붙임으로 치지 않는다: PM 은 앞서 끝난 일을 바로 완료로 알릴 수 있다.
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "메뉴 페이지를 만들었습니다", requestId: request.id });
    expect(stage(t, request.id)).toBe("done");
    expect(t.runner.textsTo(worker.id).some(x => x.includes("취소"))).toBe(false);
  }, SLOW);

  /** 끝난 일에 사진과 글씨를 차례로 덧붙였다. */
  async function amendedTwice(t: On, handOver: boolean) {
    const first = await finishedThenAmended(t, false), size = await say(t, "글씨도 키워 줘");
    const sizeId = (await t.orch.amendOwnerRequest(t.secretary, { requestId: first.request.id, sourceMessageIds: [size.id] })).deliveryId!;
    if (handOver) await endUntil(t, t.pm.id, () => [first.amendId, sizeId].every(id => t.store.getDelivery(id)!.status === "delivered") && t.runner.isBusy(t.pm.id), "PM 이 덧붙임을 모두 받음");
    return { ...first, size, sizeId };
  }
  const status = (t: On, id: string) => t.store.getDelivery(id)!.status;

  test("0.4.0: 덧붙임이 둘 기다리면 고르지 않은 취소는 아무것도 거두지 않고 둘을 보여 준다. 고른 것만 거두고 나머지는 PM 에게 간다", async () => {
    const t = await secretaryOn();
    const { said, request, more, amendId, size, sizeId } = await amendedTwice(t, false);
    const board = boardDigest(t.store, t.secretary).text;
    expect(board).toContain(`「아 그리고 메뉴 사진도 바꿔 줘」 #${more.id}`);
    expect(board).toContain(`「글씨도 키워 줘」 #${size.id} · 위 덧붙임 2건은 아직 맡기기 전`);
    const stop = await say(t, "글씨 키우는 건 취소해");
    const cancel = (ids: string[]) => tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: ids, reply: "네, 멈추라고 전했어요." });
    const unsure = await cancel([stop.id]);
    expect(unsure.isError).toBe(true);
    expect(unsure.text).toContain(`#${more.id} 「아 그리고 메뉴 사진도 바꿔 줘」, #${size.id} 「글씨도 키워 줘」`);
    expect([status(t, amendId), status(t, sizeId)]).toEqual(["queued", "queued"]);
    expect(ownerChat(t).some(m => /멈추라고|하지 않을게요/.test(m.body))).toBe(false);
    const done = await cancel([stop.id, size.id]);
    expect(done.isError).toBeUndefined();
    expect(done.text).toContain("덧붙인 일만 취소했습니다: 「글씨도 키워 줘」(PM 에게 가기 전에 거뒀습니다). 다른 덧붙임은 그대로 합니다: 「아 그리고 메뉴 사진도 바꿔 줘」");
    expect([status(t, amendId), status(t, sizeId)]).toEqual(["queued", "failed"]);
    const now = t.orch.ownerRequest(t.project.id, request.id);
    expect(now).toMatchObject({ stage: "reported", sourceMessageIds: [said.id, more.id], quote: "메뉴 페이지를 새로 만들어 주세요\n\n아 그리고 메뉴 사진도 바꿔 줘" });
    expect(now.amendedAt).toBeDefined();
    expect(ownerChat(t).some(m => m.body === "네, 덧붙인 일 가운데 「글씨도 키워 줘」만 하지 않을게요. 나머지는 그대로 할게요.")).toBe(true);
    await endUntil(t, t.pm.id, () => t.runner.textsTo(t.pm.id).some(x => x.includes("메뉴 사진도 바꿔 줘")), "PM 이 남은 덧붙임을 받음");
    expect(t.runner.textsTo(t.pm.id).some(x => x.includes("글씨도 키워 줘"))).toBe(false);
  }, SLOW);

  test("0.4.0: 먼저 덧붙인 것만 취소해도 원문에서 그 토막만 빠진다. 한 글로 하나를 취소하고 다른 것을 덧붙이면 덧붙인 것은 남는다", async () => {
    const t = await secretaryOn();
    const { said, request, more, amendId, size, sizeId } = await amendedTwice(t, false);
    const both = await say(t, "사진은 취소하고 색을 밝게 해 줘");
    const color = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [both.id], note: "색을 밝게" });
    const result = await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id, both.id] });
    expect(result.amendments).toEqual({ cancelled: ["아 그리고 메뉴 사진도 바꿔 줘"], left: ["글씨도 키워 줘", "사진은 취소하고 색을 밝게 해 줘"] });
    expect([amendId, sizeId, color.deliveryId!].map(id => status(t, id))).toEqual(["failed", "queued", "queued"]);
    expect(t.orch.ownerRequest(t.project.id, request.id)).toMatchObject({ sourceMessageIds: [said.id, size.id, both.id], quote: "메뉴 페이지를 새로 만들어 주세요\n\n글씨도 키워 줘\n\n사진은 취소하고 색을 밝게 해 줘" });
  }, SLOW);

  test("0.4.0: PM 이 덧붙임 둘을 이미 받았으면 취소 글이 하지 않을 것과 그대로 할 것을 가른다. 남은 것은 그 뒤에도 취소할 수 있다", async () => {
    const t = await secretaryOn();
    const { request, amendId, size, sizeId } = await amendedTwice(t, true);
    const stop = await say(t, "글씨 키우는 건 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id, size.id] });
    const [notice] = cancelled(t, request.id);
    expect(notice!.text).toContain(`하지 않을 덧붙임(#${sizeId}): "글씨도 키워 줘"`);
    expect(notice!.text).toContain('그대로 할 덧붙임: "아 그리고 메뉴 사진도 바꿔 줘"');
    // 고르느라 함께 넣은 덧붙임의 원문은 대표가 새로 시킨 말로 싣지 않는다.
    expect(notice!.text).toContain(`#${stop.id}`);
    expect(notice!.text).not.toContain(`#${size.id}`);
    // 남은 것은 아직 기다린다: 하나뿐이니 번호 없이 취소한다.
    const again = await say(t, "사진도 됐어, 취소해");
    expect((await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [again.id] })).amendments).toEqual({ cancelled: ["아 그리고 메뉴 사진도 바꿔 줘"], left: [] });
    expect(cancelled(t, request.id).at(-1)!.text).toContain(`하지 않을 덧붙임(#${amendId})`);
    expect(stage(t, request.id)).toBe("reported");
  }, SLOW);

  test("0.4.0: 이미 실린 글에 메모로만 덧붙인 일을 취소하면 그 메모를 PM 에게 알려 준다. 판 요약과 대표의 답에도 메모가 보인다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const { said, request } = await handed(t, "메뉴 페이지를 새로 만들고 사진도 새 것으로 바꿔 줘", "메뉴 페이지 신규 제작");
    await assigned(t, worker, request.id, "메뉴 페이지 만들기");
    expect((await tool(t, worker, "post", { kind: "완료", title: "메뉴 페이지를 만들었습니다", body: "커밋했습니다" })).isError).toBeUndefined();
    const { deliveryId } = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [said.id], note: "메뉴 사진도 새 것으로 바꾼다" });
    expect(boardDigest(t.store, t.secretary).text).toContain("「메뉴 사진도 새 것으로 바꾼다」 · 덧붙인 일은 아직 맡기기 전");
    await endUntil(t, t.pm.id, () => status(t, deliveryId!) === "delivered" && t.runner.isBusy(t.pm.id), "PM 이 덧붙임을 받음");
    const stop = await say(t, "아니다, 취소해");
    expect((await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id], reply: "네." })).isError).toBeUndefined();
    expect(cancelled(t, request.id).at(-1)!.text).toContain(`하지 않을 덧붙임(#${deliveryId}): 비서 메모 "메뉴 사진도 새 것으로 바꾼다"`);
    expect(ownerChat(t).some(m => m.body.startsWith("네, 덧붙인 일(「메뉴 사진도 새 것으로 바꾼다」)은 하지 않을게요."))).toBe(true);
    expect(t.orch.ownerRequest(t.project.id, request.id)).toMatchObject({ stage: "reported", sourceMessageIds: [said.id] });
  }, SLOW);

  test("0.4.0: 덧붙인 일을 PM 이 다시 맡긴 뒤의 취소는 예전처럼 요청 전체를 멈춘다", async () => {
    const t = await secretaryOn();
    const { request, worker } = await finishedThenAmended(t, true);
    if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
    await assigned(t, worker, request.id, "메뉴 사진 바꾸기");
    const stop = await say(t, "아니다, 취소해");
    const result = await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    expect(result.amendmentOnly).toBeUndefined();
    expect(stage(t, request.id)).toBe("dropped");
  }, SLOW);

  test("진행 중(in_progress)·막힘(blocked) 요청의 취소는 예전처럼 받는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요");
    await assigned(t, worker, request.id, "메뉴 페이지 만들기");
    expect(stage(t, request.id)).toBe("in_progress");
    const stop = await say(t, "메뉴 페이지는 취소해");
    const ok = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id], reply: "네, 멈추라고 전했어요." });
    expect(ok.isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("dropped");
    const other = (await handed(t, "소개 페이지 사진 바꿔 주세요")).request;
    t.runner.end(t.pm.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "막힘", title: "사진 파일이 없어 멈췄습니다", requestId: other.id });
    expect(stage(t, other.id)).toBe("blocked");
    const stop2 = await say(t, "소개 페이지는 그만해");
    expect((await tool(t, t.secretary, "request", { action: "cancel", request_id: other.id, source_message_ids: [stop2.id] })).isError).toBeUndefined();
    expect(stage(t, other.id)).toBe("dropped");
  }, SLOW);
});

describe("검토 r4-3 작업본 반영 전(reported)의 취소", () => {
  /** 그 팀장의 작업본 기록을 둔다(마지막으로 잰 앞섬 ahead, 반영 merged). git 은 부르지 않는다(판정은 기록만 본다). */
  function worktreeOf(t: On, worker: Member, ahead: number, merged: number | null = null) {
    const wt = t.store.createWorktree({ id: `wt_${worker.handle}`, projectId: t.project.id, memberId: worker.id, memberName: worker.name, handle: worker.handle, dir: worker.handle,
      path: join(t.home, "wt", worker.handle), branch: `iamceo/${worker.handle}`, baseRef: "main", baseSha: "0000000", state: "active", setup: null });
    // 운영에서는 작업본이 팀장을 띄울 때(지시보다 먼저) 생긴다. 시험은 지시 뒤에 기록을 두므로 만든 때를 앞으로 돌린다.
    t.store.db.run("UPDATE member_worktrees SET created_at = 0 WHERE id = ?", [wt.id]);
    return t.store.patchWorktree(wt.id, { lastAhead: ahead, lastDirty: 0, lastCheckedAt: Date.now() + 1, ...(merged !== null ? { mergedAt: merged } : {}) });
  }
  async function reportedRequest(t: On, worker: Member) {
    const { request } = await handed(t, "메뉴 페이지를 새로 만들어 주세요", "메뉴 페이지 신규 제작");
    await assigned(t, worker, request.id, "메뉴 페이지 만들기");
    t.runner.end(t.pm.id);
    expect((await tool(t, worker, "post", { kind: "완료", title: "메뉴 페이지를 만들었습니다", body: "작업본에 커밋했습니다" })).isError).toBeUndefined();
    expect(stage(t, request.id)).toBe("reported");
    return request;
  }

  test("작업본 팀장이 만들고 아직 본판에 넣지 않은 요청: 판 요약은 '아직 프로젝트에 합치지 않음', cancel 을 받고 PM 에게 반영하지 말라고 전하며 대표에게는 서버가 사실대로 답한다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const request = await reportedRequest(t, worker);
    worktreeOf(t, worker, 2);
    const live = t.orch.ownerRequest(t.project.id, request.id);
    expect(reportedUnmerged(t.store, live)).toBe(true);
    // '만들기 끝남'이라 하지 않는다(지침이 그 말을 끝난 일로 읽고 되돌릴지 물었다).
    const digest = boardDigest(t.store, t.secretary).text;
    expect(digest).toContain(`- ${request.id} 「메뉴 페이지 신규 제작」 · ${STAGE_UNMERGED_TEXT}`);
    expect(digest).not.toContain("만들기 끝남");
    expect(JSON.parse((await tool(t, t.secretary, "requests", {})).text).open[0].stageText).toBe(STAGE_UNMERGED_TEXT);
    // board 도 같은 단계 글과 판 요약의 저장소 줄을 싣는다(흐름 담당이 남긴 맞출 것).
    const board = JSON.parse((await tool(t, t.secretary, "board", {})).text);
    expect(board.requests[0].stageText).toBe(STAGE_UNMERGED_TEXT);
    expect(board.repo).toBe(repoFactsLine(t.project.cwd));
    const stop = await say(t, "메뉴 페이지는 취소해");
    const ok = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id], reply: "네, 메뉴 페이지 추가는 멈추라고 전했어요." });
    expect(ok.isError).toBeUndefined();
    expect(ok.text).toContain("사이트 수정의 작업본에 만든 것은 본판에 넣지 않게 PM 에게 전했습니다(대표에게도 서버가 그렇게 남겼습니다)");
    expect(stage(t, request.id)).toBe("dropped");
    // 대표에게는 '멈추라고 전했어요'가 아니라 서버 글(사실대로)이 남는다.
    expect(ownerChat(t).some(m => m.body.includes("멈추라고 전했어요"))).toBe(false);
    expect(ownerChat(t).find(m => m.memberId === t.secretary.id && m.replyTo === stop.id)?.body).toBe(renderServerText(textRef("chat.secretary_cancel_unmerged"), "ko")!);
    // PM 에게 가는 취소 글에 반영하지 말라는 줄이 실린다.
    const notice = t.store.db.query("SELECT text FROM deliveries WHERE member_id = ? AND text LIKE ?").get(t.pm.id, `[비서 요청 #${request.id} 취소]%`) as { text: string };
    expect(notice.text).toContain("이 일은 사이트 수정의 작업본에 만들어졌고 아직 본판에 반영되지 않았다. 반영(team_merge)하지 않는다");
  }, SLOW);

  test("이미 반영했거나(merged 뒤 앞섬 다시 안 잼) 작업본이 아니면 예전처럼 409. reply 없이 부르면 서버 답도 남기지 않는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const request = await reportedRequest(t, worker);
    // 반영한 때가 마지막으로 잰 때보다 뒤다(반영 뒤 새 커밋 없음).
    const wt = worktreeOf(t, worker, 2);
    t.store.patchWorktree(wt.id, { mergedAt: (wt.lastCheckedAt ?? Date.now()) + 1_000 });
    expect(reportedUnmerged(t.store, t.orch.ownerRequest(t.project.id, request.id))).toBe(false);
    expect(boardDigest(t.store, t.secretary).text).toContain(`· ${STAGE_TEXT.reported}`);
    const stop = await say(t, "메뉴 페이지는 취소해");
    const refused = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id], reply: "네, 멈추라고 전했어요." });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("팀장 일이 이미 끝난 요청이에요");
    expect(stage(t, request.id)).toBe("reported");
    // 앞섬이 0 이면(만든 커밋 없음) 반영 전이 아니다.
    t.store.patchWorktree(wt.id, { mergedAt: null, lastAhead: 0 });
    expect(reportedUnmerged(t.store, t.orch.ownerRequest(t.project.id, request.id))).toBe(false);
    // 반영 전이라도 reply 가 없으면 서버가 대표 칸에 답을 남기지 않는다(턴 끝 글이 답한다).
    t.store.patchWorktree(wt.id, { lastAhead: 1 });
    const silent = await tool(t, t.secretary, "request", { action: "cancel", request_id: request.id, source_message_ids: [stop.id] });
    expect(silent.isError).toBeUndefined();
    expect(ownerChat(t).some(m => m.body === renderServerText(textRef("chat.secretary_cancel_unmerged"), "ko"))).toBe(false);
  }, SLOW);
});

describe("N10 짧은 확인 답 근거의 질문 자리", () => {
  test("실제 질문 글(title 질문 + 본문 '고를 것: …' 줄): 근거에는 title 의 질문이 들어간다", async () => {
    const t = await secretaryOn();
    const first = await say(t, "아 오전 말고 오후로 바꿔");
    // 3차 실측 scen-B 20:27:20 비서 질문(질문에 단추 이름이 없어 서버가 '고를 것: …' 줄을 붙였다).
    const asked = await tool(t, t.secretary, "post", { kind: "진행", title: "아까 오후에는 손님이 많아서 오전에만 배포하자고 하셨는데, 평일 오후 배포로 바꿀까요?", choices: ["평일 오후로 바꿀게요", "그대로 오전에 할게요"] });
    expect(asked.isError).toBeUndefined();
    const question = ownerChat(t).find(m => m.choices?.length)!;
    expect(question.body).toBe("고를 것: 평일 오후로 바꿀게요 · 그대로 오전에 할게요");
    await endSecretary(t);
    const ok = await say(t, "ㅇㅇ ㄱㄱ");
    const quote = confirmQuote(t.store, ok)!;
    expect(quote).toBe("아 오전 말고 오후로 바꿔 → 확인 「아까 오후에는 손님이 많아서 오전에만 배포하자고 하셨는데, 평일 오후 배포로 바꿀까요?」: ㅇㅇ ㄱㄱ");
    expect(quote).not.toContain("고를 것");
    // 결정 기록의 근거 원문도 같다(rule add, source_message_id).
    expect((await tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "배포는 평일 오후에만 한다", source_message_id: ok.id })).isError).toBeUndefined();
  }, SLOW);

  test("title 이 빈 옛 질문 글이면 본문 첫 줄이되 '고를 것:'·'Options:' 줄은 뺀다. 그것뿐이면 단추 이름으로", async () => {
    const t = await secretaryOn();
    const first = await say(t, "금요일 배포도 막아");
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "질문", title: "", body: "고를 것: 기록하기 · 그만두기\n금요일에는 배포하지 않게 기록할까요?", replyTo: first.id, choices: ["기록하기", "그만두기"] });
    const yes = await say(t, "ㅇㅇ");
    expect(confirmQuote(t.store, yes)).toBe("금요일 배포도 막아 → 확인 「금요일에는 배포하지 않게 기록할까요?」: ㅇㅇ");
    const again = await say(t, "토요일도");
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "질문", title: "", body: "Options: 기록하기 · 그만두기", replyTo: again.id, choices: ["기록하기", "그만두기"] });
    const yes2 = await say(t, "기록하기");
    expect(confirmQuote(t.store, yes2)).toBe("토요일도 → 확인 「기록하기 · 그만두기」: 기록하기");
  }, SLOW);
});

describe("N6 판 요약의 저장소 한 줄", () => {
  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  };
  const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "iamceo-repo-facts-")));

  test("git 아님 · 원격 없음 · 원격(호스트만, 계정·토큰 없이) · 작업본은 공용 config · 배포 설정 파일", () => {
    clearRepoFactsCache();
    const root = temp();
    try {
      const plain = join(root, "plain");
      mkdirSync(plain);
      expect(repoFactsLine(plain)).toBe("저장소: git 저장소 아님 · 배포처: 모름(배포 설정 없음)");
      const repo = join(root, "repo");
      mkdirSync(repo);
      git(repo, "init", "-q");
      git(repo, "commit", "-q", "--allow-empty", "-m", "첫");
      clearRepoFactsCache();
      expect(repoFactsLine(repo)).toBe("저장소: 원격 없음(이 컴퓨터에만 있음) · 배포처: 모름(배포 설정 없음)");
      git(repo, "remote", "add", "origin", "https://someone:ghp_secretToken123@github.com/owner/cafe.git");
      git(repo, "remote", "add", "upstream", "git@gitlab.com:team/cafe.git");
      git(repo, "remote", "add", "backup", "/Volumes/backup/cafe.git");
      clearRepoFactsCache();
      const line = repoFactsLine(repo)!;
      expect(line).toBe("저장소: 원격 origin(github.com), upstream(gitlab.com), backup(이 컴퓨터의 다른 폴더) · 배포처: 모름(배포 설정 없음)");
      expect(line).not.toContain("secret");
      expect(line).not.toContain("someone");
      // 하위 폴더에서 불러도 같은 저장소(git 처럼 위로 올라가며 찾는다).
      mkdirSync(join(repo, "site"));
      expect(repoFactsLine(join(repo, "site"))).toBe(line);
      // 팀장별 작업본(linked worktree): .git 파일 → gitdir → commondir 의 공용 config.
      const wt = join(root, "wt");
      git(repo, "worktree", "add", "-q", "-b", "wt-branch", wt);
      expect(repoFactsLine(wt)).toBe(line);
      // 배포 설정 파일.
      writeFileSync(join(repo, "vercel.json"), "{}");
      mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
      writeFileSync(join(repo, ".github", "workflows", "deploy-pages.yml"), "on: push");
      clearRepoFactsCache();
      expect(repoFactsLine(repo)).toBe("저장소: 원격 origin(github.com), upstream(gitlab.com), backup(이 컴퓨터의 다른 폴더) · 배포 설정 있음: Vercel, GitHub Actions 배포 작업");
      // 없는 폴더·빈 값은 싣지 않는다.
      expect(repoFactsLine(join(root, "missing"))).toBeNull();
      expect(repoFactsLine("")).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("폴더마다 캐시: 캐시 시간 안에는 다시 읽지 않고, 지나면 새로 읽는다", () => {
    clearRepoFactsCache();
    const root = temp();
    try {
      mkdirSync(join(root, ".git"));
      writeFileSync(join(root, ".git", "config"), "[core]\n\tbare = false\n");
      const now = Date.now();
      expect(repoFactsLine(root, now)).toContain("원격 없음");
      writeFileSync(join(root, ".git", "config"), "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = https://github.com/o/r.git\n");
      expect(repoFactsLine(root, now + REPO_FACTS_CACHE_MS - 1)).toContain("원격 없음");
      expect(repoFactsLine(root, now + REPO_FACTS_CACHE_MS)).toContain("원격 origin(github.com)");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("config 읽기·호스트 뽑기", () => {
    expect(remotesOf("[remote \"origin\"]\n\turl = \"ssh://git@code.example.com:2222/a/b.git\"\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\n\tremote = origin\n[Remote \"x\"]\n")).toEqual([
      { name: "origin", host: "code.example.com" }, { name: "x", host: null },
    ]);
    expect(hostOf("file:///tmp/a.git")).toBe("local");
    expect(hostOf("../other")).toBe("local");
    expect(hostOf("https://[::1]/a.git")).toBeNull();
  });

  test("비서 봉투의 판 요약 둘째 줄에 실린다(머리 줄은 그대로)", async () => {
    const t = await secretaryOn();
    const text = boardDigest(t.store, t.secretary).text.split("\n");
    expect(text[0]).toMatch(/^\[판 요약 · 서버가 붙임, 대표 말 아님\] /);
    expect(text[1]).toBe("저장소: git 저장소 아님 · 배포처: 모름(배포 설정 없음)");
    expect(text).toContain("열린 결재·요청 없음.");
  }, SLOW);
});

describe("사소", () => {
  test("다시 연 요청의 낡은 '끝' 소식을 거두면 활동 문구가 '이미 전한 소식'이 아니라 '다시 연 요청의 지난 끝 소식'", async () => {
    const t = await secretaryOn();
    const { request } = await handed(t, "README 를 다듬어 주세요", "README 다듬기");
    t.runner.end(t.pm.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "README 를 다듬었습니다", requestId: request.id });
    const late = await say(t, "그리고 맨 아래 저작권 문구도 '오늘의 커피'로");
    expect((await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [late.id], reply: "네, 반영할게요." })).isError).toBeUndefined();
    const sent = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const news = sent.length ? sent : t.store.listPending(t.secretary.id).filter(d => d.kind === "news");
    expect(news).toHaveLength(1);
    await endSecretary(t);
    await until(() => t.store.getDelivery(news[0]!.id)?.status !== "queued", "소식 전달 처리");
    const codes = t.store.listActivity(t.secretary.id, 500).map(a => a.textCode);
    expect(codes).toContain("activity.news_reopened_skipped");
    expect(codes).not.toContain("activity.news_already_told");
    const line = t.store.listActivity(t.secretary.id, 500).find(a => a.textCode === "activity.news_reopened_skipped")!;
    expect(line.text).toBe("다시 연 요청의 지난 '끝' 소식 1건은 비서에게 넣지 않았습니다(덧붙인 일을 하는 중)");
    expect(t.store.getDelivery(news[0]!.id)?.lastError ?? "").toContain("다시 연 요청의 지난 '끝' 소식 1건을 뺐습니다");
    expect(renderServerText(textRef("activity.news_reopened_skipped", { count: "2" }), "en")).toBe("Did not pass 2 outdated 'done' updates for a reopened request to the assistant (the added work is still in progress)");
  }, SLOW);

  test("PM 이 맡긴 뒤 대표가 그 요청을 취소하면 PM 턴 끝의 '맡겼습니다'를 남기지 않는다. 취소 뒤의 정리 지시는 남긴다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t, "사이트 수정", "site");
    const { request } = await handed(t, "메인 페이지 맨 아래에 '매주 월요일은 쉽니다' 한 줄 넣어줘", "메인 페이지 맨 아래에 '매주 월요일은 쉽니다' 한 줄 추가");
    // 3차 실측 scen-B X7: PM 이 맡기고(36.04) 0.5초 뒤 취소(38.57) → PM 턴이 멈춰 끝나며 '맡겼습니다'가 찍혔다(39.82).
    await assigned(t, worker, request.id, "대표 요청: 메인 페이지 맨 아래에 '매주 월요일은 쉽니다' 한 줄을 넣는다.");
    const stop = await say(t, "아 방금 그거 취소해");
    await t.orch.cancelOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [stop.id] });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes(`[비서 요청 #${request.id} 취소]`)), "PM 이 취소를 받음");
    expect(teamChat(t).some(m => m.kind === "시스템" && m.body.includes("맡겼습니다"))).toBe(false);
    // 취소를 받은 PM 턴에서 맡긴 정리 지시는 확인 글이 남는다.
    expect((await tool(t, t.pm, "team_assign", { member: worker.handle, text: "정리: 취소된 '월요일 휴무' 줄 일을 멈추고 바뀐 것이 있으면 되돌리기", request_id: request.id })).isError).toBeUndefined();
    t.runner.end(t.pm.id);
    await until(() => teamChat(t).some(m => m.kind === "시스템" && m.body.includes("맡겼습니다")), "정리 지시 확인 글");
    const acks = teamChat(t).filter(m => m.kind === "시스템" && m.body.includes("맡겼습니다"));
    expect(acks).toHaveLength(1);
    expect(acks[0]!.body).toContain("정리:");
  }, SLOW);

  test("비서 post 의 title 줄바꿈: 목록이면 첫 줄만 title·나머지는 본문 앞, 끊긴 문장이면 빈칸으로. PM·팀장 post 는 예전처럼 거절", async () => {
    const t = await secretaryOn();
    await say(t, "가격 어떻게 할지 정해야 해?");
    // 3차 실측 bench-A2 r1(helium medium) 결재 카드 post 의 title 원문(서버가 거절해 3.1초 뒤 한 줄로 다시 보냈다).
    const raw = "아메리카노 가격을 4,000원에서 4,500원으로 올려 적을지 골라 주세요.\n- 1안(추천): 4,500원으로 바꾸기 (첫 화면·메뉴 페이지 모두 4,500원)\n- 2안: 4,000원 그대로 두기\n- 3안: 다른 가격으로 하기 (원하는 가격을 메모로 알려 주세요)";
    const posted = await tool(t, t.secretary, "post", { kind: "알림", title: raw });
    expect(posted.isError).toBeUndefined();
    const card = ownerChat(t).find(m => m.title.startsWith("아메리카노 가격을"))!;
    expect(card.title).toBe("아메리카노 가격을 4,000원에서 4,500원으로 올려 적을지 골라 주세요.");
    expect(card.body).toBe("- 1안(추천): 4,500원으로 바꾸기 (첫 화면·메뉴 페이지 모두 4,500원)\n- 2안: 4,000원 그대로 두기\n- 3안: 다른 가격으로 하기 (원하는 가격을 메모로 알려 주세요)");
    await endSecretary(t);
    await say(t, "제목 바꿨어?");
    expect((await tool(t, t.secretary, "post", { kind: "완료", title: "메인 제목을\r\n'오늘의 커피'로 바꿨어요.", body: "첫 화면에서 볼 수 있어요." })).isError).toBeUndefined();
    const done = ownerChat(t).find(m => m.title.startsWith("메인 제목을"))!;
    expect(done.title).toBe("메인 제목을 '오늘의 커피'로 바꿨어요.");
    expect(done.body).toBe("첫 화면에서 볼 수 있어요.");
    // 줄바꿈이 아닌 제어문자·길이는 예전처럼 거절한다.
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "가\u0007나" })).text).toContain("줄바꿈이나 제어문자");
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "가".repeat(301) })).text).toContain("300자를 넘을 수 없습니다");
    // PM·팀장(모드와 상관없이 같은 도구)은 그대로 거절한다.
    const pm = await tool(t, t.pm, "post", { kind: "알림", title: "첫 줄\n둘째 줄" });
    expect(pm.isError).toBe(true);
    expect(pm.text).toContain("줄바꿈이나 제어문자를 넣을 수 없습니다");
  }, SLOW);

  test("foldTitleLines", () => {
    expect(foldTitleLines("한 줄")).toEqual({ title: "한 줄", moved: null });
    expect(foldTitleLines("가\n\n나\t다")).toEqual({ title: "가 나 다", moved: null });
    expect(foldTitleLines("고르세요\n1. 갈색\n2) 초록")).toEqual({ title: "고르세요", moved: "1. 갈색\n2) 초록" });
    expect(foldTitleLines("고르세요\n1안: 갈색\n2안 초록")).toEqual({ title: "고르세요", moved: "1안: 갈색\n2안 초록" });
    expect(foldTitleLines("고르세요\u2028• 갈색")).toEqual({ title: "고르세요", moved: "• 갈색" });
  });
});

describe("4차 확인 새 문제 5: 그 사이 닫힌 결재", () => {
  test("결재가 비서에게 가기 전에 닫혔으면 '올라왔어요' 소식을 넣지 않고 활동에 따로 적는다", async () => {
    const t = await secretaryOn();
    await handed(t, "소개 페이지에 영업시간 넣어 줘", "영업시간 넣기");
    const asked = await t.orch.registerAsk(t.store.requireMember(t.pm.id), { title: "주말 영업시간도 넣을까요?", options: [{ k: "a", label: "넣기" }, { k: "b", label: "빼기" }], rec: "a" });
    const decisionId = asked.decision.id;
    t.runner.end(t.pm.id);
    // 비서는 대표의 다른 글에 답하는 중이라 소식은 줄에 선다.
    await say(t, "오늘 날씨 어때?");
    await until(() => t.runner.isBusy(t.secretary.id), "비서 답하는 중");
    const sent = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const news = sent.length ? sent : t.store.listPending(t.secretary.id).filter(d => d.kind === "news");
    expect(news.length).toBeGreaterThanOrEqual(1);
    // 지금 봉투의 판 요약에는 그때 열린 결재로 실려 있다(맞음). 닫힌 뒤의 봉투만 본다.
    const before = t.runner.textsTo(t.secretary.id).length;
    // 취소로 PM 이 그 결재를 '필요 없어짐'으로 닫았다(실측 A-s1: 소식이 붙잡힌 사이 15.4초에 닫힘).
    t.store.closeDecision(decisionId, { kind: "obsolete", reason: "요청이 취소되어 필요 없어졌습니다", by: t.pm.id });
    await endSecretary(t);
    await until(() => news.every(d => t.store.getDelivery(d.id)?.status !== "queued"), "소식 전달 처리");
    expect(t.runner.textsTo(t.secretary.id).slice(before).some(x => x.includes("주말 영업시간도 넣을까요?"))).toBe(false);
    const line = t.store.listActivity(t.secretary.id, 500).find(a => a.textCode === "activity.news_closed_decision_skipped");
    expect(line?.text).toBe("그 사이 닫힌 결재 소식 1건은 비서에게 넣지 않았습니다");
    expect(t.store.listActivity(t.secretary.id, 500).map(a => a.textCode)).not.toContain("activity.news_already_told");
  }, SLOW);
});
