// 0.3.0 비서 모드 2단계 S5: 소식 묶음(.pumasi/secretary/SPEC-0.3.0.md 5장 '소식 묶음').
// - 깨우는 항목이 들어오면 120초 창을 열고, 지나면 비서에게 news 전달 한 건([소식] n건). 급한 항목(결재가 열림·막힘)은 곧바로.
// - 깨우지 않는 항목(대표가 비상구로 PM·팀장에게 직접 보낸 글)은 창을 열지 않고 다음 창에 얹힌다.
// - 보관·모드 꺼짐이면 보내지 않고 열린 채 둔다(다시 켜면 나간다). 모드가 꺼진 프로젝트에는 항목이 남지 않는다.
// - 팀장 오류는 member_alert, 보낸 창은 recordMs 뒤 정리.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { DIGEST_WINDOW_MS, secretaryBook } from "../server/secretary-book.ts";
import { secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

const newsTo = (t: Awaited<ReturnType<typeof secretaryOn>>) => t.runner.textsTo(t.secretary.id).filter(x => x.includes("[소식]"));

describe("S5 소식 창", () => {
  test("깨우는 항목(할 일)은 지금 + 120초 창을 열고, 그 전에는 보내지 않다가 지나면 비서에게 [소식] 1건", async () => {
    const t = await secretaryOn();
    const before = Date.now();
    const todo = t.store.createTodo({ projectId: t.project.id, memberId: t.pm.id, who: t.pm.name, title: "도메인 결제" });
    const window = secretaryBook(t.store).openWindow(t.project.id)!;
    expect(window).toMatchObject({ state: "open", secretaryId: t.secretary.id });
    expect(Date.parse(window.closesAt!) - before).toBeGreaterThanOrEqual(DIGEST_WINDOW_MS - 1000);
    expect(Date.parse(window.closesAt!) - Date.now()).toBeLessThanOrEqual(DIGEST_WINDOW_MS);
    expect(secretaryBook(t.store).items(window.id)).toEqual([expect.objectContaining({ kind: "todo_created", wake: true, refType: "todo", refId: todo.id })]);
    // 틱이 지금 돌아도 아직 보내지 않는다.
    expect(t.orch.flushOwnerDigests()).toEqual([]);
    const sent = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
    expect(sent).toHaveLength(1);
    // 0.3.1(T19): 소식 줄의 값은 「」로 감싼다.
    expect(sent[0]!.text.split("\n").slice(0, 2)).toEqual(["[소식] 1건", `- 할 일 #${todo.id} 「도메인 결제」 — 「${t.pm.name}」 부탁`]);
    expect(secretaryBook(t.store).window(window.id)).toMatchObject({ state: "sent", deliveryId: sent[0]!.id });
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();
    await until(() => newsTo(t).length === 1, "비서가 소식을 받음");
    // 한 번 보낸 창은 다시 보내지 않는다.
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 10 * DIGEST_WINDOW_MS)).toEqual([]);
  });

  test("급한 항목: 팀장이 결재를 올리면 120초 창을 기다리지 않고 곧(0.3.1: 3초 모아) 비서에게 간다(선택지·추천을 싣는다)", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액 환불" }, { k: "b", label: "부분 환불" }], rec: "a" });
    await until(() => newsTo(t).length === 1, "급한 소식");
    const news = newsTo(t)[0]!;
    expect(news).toContain("[소식] 1건");
    expect(news).toContain(`- 결재 #${decision.id} 「환불 정책」 — 「결제 연동」 선택지: a 「전액 환불」(추천), b 「부분 환불」`);
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();
  });

  test("깨우지 않는 항목(비상구 글)은 창을 열지 않고 다음 깨우는 항목과 함께 간다('(참고)')", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const direct = await t.orch.sendUserMessage(t.project.id, { text: "결제 팀장에게 직접: 환불부터", targetMemberId: worker.id });
    const window = secretaryBook(t.store).openWindow(t.project.id)!;
    expect(window.closesAt).toBeNull();
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 3_600_000)).toEqual([]);
    t.store.createTodo({ projectId: t.project.id, title: "앱 심사 서류" });
    expect(secretaryBook(t.store).openWindow(t.project.id)!.closesAt).not.toBeNull();
    const [news] = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
    const lines = news!.text.split("\n");
    expect(lines[0]).toBe("[소식] 2건");
    expect(lines[1]).toBe(`- (참고) 대표가 「결제 연동」에게 직접: 「결제 팀장에게 직접: 환불부터」 #${direct.id}`);
    expect(lines[2]).toStartWith("- 할 일 #");
  });

  test("모드 꺼짐·보관이면 보내지 않고 열린 채 둔다(다시 켜면 나간다). 꺼진 동안의 사건은 남지 않는다", async () => {
    const t = await secretaryOn({ secretaryAlways: false });
    t.store.createTodo({ projectId: t.project.id, title: "꺼지기 전 할 일" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    const later = Date.now() + DIGEST_WINDOW_MS + 1000;
    expect(t.orch.flushOwnerDigests(undefined, later)).toEqual([]);
    expect(secretaryBook(t.store).openWindow(t.project.id)?.state).toBe("open");
    // 꺼진 동안의 할 일은 소식에 얹지 않는다.
    t.store.createTodo({ projectId: t.project.id, title: "꺼진 동안의 할 일" });
    expect(secretaryBook(t.store).items(secretaryBook(t.store).openWindow(t.project.id)!.id)).toHaveLength(1);
    // 보관 중에도 보내지 않는다.
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    t.store.patchProject(t.project.id, { archived: true });
    expect(t.orch.flushOwnerDigests(undefined, later)).toEqual([]);
    t.store.patchProject(t.project.id, { archived: false });
    const [news] = t.orch.flushOwnerDigests(undefined, later);
    expect(news!.text).toContain("[소식] 1건");
    expect(news!.text).toContain("꺼지기 전 할 일");
    expect(news!.text).not.toContain("꺼진 동안의 할 일");
  });

  test("모드가 꺼진 프로젝트: 결재·할 일·비상구 글이 소식을 남기지 않는다", async () => {
    const t = await started();
    const worker = (await t.orch.addMember(t.project.id, { name: "보통 팀장", handle: "plain" })).member;
    await t.orch.pump(worker.id);
    await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "보통 결재" });
    t.store.createTodo({ projectId: t.project.id, title: "보통 할 일" });
    await t.orch.sendUserMessage(t.project.id, { text: "직접 지시", targetMemberId: worker.id });
    expect(t.store.db.query("SELECT COUNT(*) AS n FROM owner_digest_items").get()).toEqual({ n: 0 });
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 10 * DIGEST_WINDOW_MS)).toEqual([]);
  });
});

describe("S5 항목·정리", () => {
  test("팀장이 오류로 멈추면 member_alert(깨움·급하지 않음). 비서 자신의 오류는 소식에 얹지 않는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    await t.orch.assign(t.project.id, worker.handle, { text: "오류 날 일" });
    await until(() => t.runner.isBusy(worker.id), "팀장 일하는 중");
    t.runner.fail(worker.id, "시험용 오류: 디스크를 읽지 못했습니다");
    await until(() => !!secretaryBook(t.store).openWindow(t.project.id), "소식 항목");
    const window = secretaryBook(t.store).openWindow(t.project.id)!;
    const items = secretaryBook(t.store).items(window.id);
    expect(items).toEqual([expect.objectContaining({ kind: "member_alert", wake: true, refType: "member", refId: worker.id })]);
    expect(items[0]!.text).toContain("결제 연동");
    expect(window.closesAt).not.toBeNull();
    // 비서가 오류로 멈춘 것은 대표 대화의 시스템 글로 남고 소식에는 얹지 않는다.
    t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
    await until(() => t.runner.isBusy(t.secretary.id), "비서가 소식을 받음");
    t.runner.fail(t.secretary.id, "시험용 오류: 비서 쪽");
    await Bun.sleep(50);
    expect(secretaryBook(t.store).openWindow(t.project.id)).toBeNull();
  });

  test("보낸 창은 recordMs 뒤 정리되고(항목도 함께), 열린 창은 남는다", async () => {
    const t = await secretaryOn();
    t.store.createTodo({ projectId: t.project.id, title: "정리 시험 할 일" });
    const [news] = t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
    const sentId = (t.store.db.query("SELECT id FROM owner_digests WHERE delivery_id = ?").get(news!.id) as { id: string }).id;
    t.store.createTodo({ projectId: t.project.id, title: "아직 열린 창" });
    const open = secretaryBook(t.store).openWindow(t.project.id)!;
    const result = t.store.pruneInternalRecords({ now: Date.now() + 91 * 86_400_000 });
    // 지운 창의 수다. 함께 지워진 항목(CASCADE)은 세지 않는다.
    expect(result.digests).toBe(1);
    expect(secretaryBook(t.store).window(sentId)).toBeNull();
    expect(t.store.db.query("SELECT COUNT(*) AS n FROM owner_digest_items WHERE digest_id = ?").get(sentId)).toEqual({ n: 0 });
    expect(secretaryBook(t.store).window(open.id)?.state).toBe("open");
  });
});
