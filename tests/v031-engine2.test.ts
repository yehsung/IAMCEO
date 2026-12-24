// 0.3.1 재실측 고침 엔진 2(.pumasi/secretary/SPEC-0.3.1.md §2·§3, 평가 v031/measure-031.md §4 문제 2·8·9·12·14·18).
// - 문제 2: 비서 기본 모델(설정에 모델이 없고 Gemini 면 캐시에 있을 때 gemini-4-neon · low). 다른 CLI 의 저장 모델에 맞춘 effort 는 물려받지 않는다.
// - 문제 8: 대답 도구 전의 대표 글 턴에 새 대표 글이 오면 멈추고 앞 글 + 새 글을 한 봉투로(글 차례대로). 멈춘 턴의 끝 글은 남지 않는다. 대답했으면 멈추지 않는다.
// - 문제 9: PM ↔ 총괄 지침 바꾸기가 '지금 끝낼 수 없음'으로 거절되면 포기하지 않고 다시 해 본다.
// - 문제 12: 이어질 소식(결재 열림·PM 알림)을 낸 PM·팀장이 아직 일하는 중이면 소식 창을 잠깐 더 연다(끝 소식은 곧바로).
// - 문제 14: 준비 턴은 띄울 때마다 한 번, 도중에 대표 글이 오면 멈추고 대표 글을 넣는다. 준비 턴에는 대답 도구를 막는다.
// - 문제 18: 비서 앞에 쌓인 설정 바꾸기 인계 글은 마지막 하나만 남는다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 실제 agy·Claude 로 본 결과는 보고(v031/fix3-E2.md)에 있다. 시험 글은 지어낸 것이다.
import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Member } from "../shared/types.ts";
import { USAGE_RESUME_TEXT } from "../server/api-outage.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { BOARD_DIGEST_HEAD, newsHoldUntil, PREP_TURN_TEXT, SECRETARY_GEMINI_DEFAULT } from "../server/secretary-conversation.ts";
import { CoreError } from "../server/runner/core-client.ts";
import type { RunnerMember } from "../server/runner/types.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

type T = Awaited<ReturnType<typeof started>>;
type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;
const textsTo = (t: T, id: string) => t.runner.textsTo(id);
const secretaryMessages = (t: On) => t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.memberId === t.secretary.id);
const activity = (t: T, id: string) => t.store.listActivity(id, 300).map(a => a.text);
const tool = (t: T, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
function endWith(t: T, memberId: string, finalText: string) {
  t.runner.busy.delete(memberId);
  t.runner.cb({ type: "turn_end", memberId, finalText, isError: false });
}
/** 시험 홈에 `agy models` 캐시를 둔다(Gemini 모델 이름은 이 캐시에 있을 때만 쓴다). */
function geminiCache(t: T) {
  mkdirSync(join(t.home, "cache"), { recursive: true });
  writeFileSync(join(t.home, "cache", "gemini-models.json"), JSON.stringify({ v: 1, models: [
    { value: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "medium", "high"] },
    { value: "gemini-4-carbon", label: "Gemini Carbon", efforts: ["low", "medium", "high"] },
  ] }));
}

describe("문제 2: 비서 기본 모델", () => {
  test("설정에 모델이 없고 Gemini 면 캐시에 있을 때 gemini-4-neon · low 로 띄운다. 설정값은 남기지 않는다", async () => {
    const t = await started();
    geminiCache(t);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli: "gemini", modelOverride: SECRETARY_GEMINI_DEFAULT.model, effortOverride: SECRETARY_GEMINI_DEFAULT.effort });
    const mode = t.store.getSecretaryMode(t.project.id);
    expect(mode.model).toBeUndefined();
    expect(mode.effort).toBeUndefined();
  }, SLOW);

  test("저장된 effort 가 기본 모델에 맞으면 그것을 쓴다. 3차 실측 N5: 캐시가 없는 새 홈도 내장 목록의 기본(neon · low)으로 띄운다", async () => {
    const t = await started();
    geminiCache(t);
    t.store.setSecretaryMode(t.project.id, { effort: "medium" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ modelOverride: "gemini-4-neon", effortOverride: "medium" });

    const none = await started();
    await none.orch.setSecretaryMode(none.project.id, { enabled: true });
    expect(none.store.getSecretary(none.project.id)).toMatchObject({ cli: "gemini", modelOverride: SECRETARY_GEMINI_DEFAULT.model, effortOverride: SECRETARY_GEMINI_DEFAULT.effort });
    expect(none.runner.starts.at(-1)).toMatchObject({ cli: "gemini" });
  }, SLOW);

  test("3차 실측 N5·검토 r4-4: 캐시 없이 내장 목록의 기본으로 띄운 비서가 첫 턴 전에 끝나면 띄울 때만 그 이름을 빼고(CLI 기본) 저장된 지정은 그대로 둔다. 캐시가 생기면 다시 그 이름이다", async () => {
    const t = await started();
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    expect(secretary.modelOverride).toBe(SECRETARY_GEMINI_DEFAULT.model);
    expect(t.store.getAppliedConfig(secretary.id)?.model).toBe(SECRETARY_GEMINI_DEFAULT.model);
    await until(() => !t.runner.isBusy(secretary.id), "비서 쉼");
    // 준비 턴을 끝낸 뒤의 종료는 첫 턴 전이 아니라 세지 않는다(launchedAt 은 첫 턴 끝에 지운다). 띄우자마자 끝난 꼴을 만들려고 다시 띄운 셈 친다.
    (t.orch as unknown as { runtime(id: string): { launchedAt: number | null } }).runtime(secretary.id).launchedAt = Date.now();
    // 옛 agy 처럼 모르는 --model 로 시작 전에 끝났다.
    t.runner.cb({ type: "status", memberId: secretary.id, status: "gone" });
    await until(() => activity(t, secretary.id).some(x => x.includes("CLI 기본 모델로 다시 띄웁니다")), "활동");
    // 저장된 지정·설정은 그대로다(대표가 고른 값이 아니다. 예전에는 DB 지정을 비워 캐시가 생겨도 carbon 에 머물렀다).
    expect(t.store.requireMember(secretary.id)).toMatchObject({ modelOverride: SECRETARY_GEMINI_DEFAULT.model, status: "offline" });
    expect(t.store.getSecretaryMode(t.project.id).model).toBeUndefined();
    // 다음 대표 글이 CLI 기본(모델 지정 없음)으로 다시 연다.
    const launches = t.runner.starts.length;
    const spy = spyOn(t.runner, "start");
    await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요" });
    await until(() => t.runner.starts.length > launches, "CLI 기본으로 다시 띄움");
    expect(spy.mock.calls.at(-1)![0]).toMatchObject({ model: null, effort: null });
    await until(() => t.store.getAppliedConfig(secretary.id)?.model === null, "적용 기록(띄운 뒤 남는다)");
    expect(t.store.getAppliedConfig(secretary.id)).toMatchObject({ model: null, effort: null });
    // 같은 서버에서 새로 띄우는 다른 비서도 캐시가 생길 때까지 CLI 기본으로 뜬다(설정에는 기본 이름이 남는다).
    const overrides = (t.orch as unknown as { secretaryOverrides(mode: unknown, cli: string): { modelOverride: string | null } }).secretaryOverrides(t.store.getSecretaryMode(t.project.id), "gemini");
    expect(overrides.modelOverride).toBe(SECRETARY_GEMINI_DEFAULT.model);
    // 캐시가 생겨 그 이름을 확인하면 바라는 설정이 다시 기본 이름이다(쉬는 때 그 이름으로 다시 연다).
    geminiCache(t);
    const desired = (t.orch as unknown as { desiredConfig(m: Member): { model: string | null; effort: string | null } }).desiredConfig(t.store.requireMember(secretary.id));
    expect(desired).toMatchObject({ model: SECRETARY_GEMINI_DEFAULT.model, effort: SECRETARY_GEMINI_DEFAULT.effort });
    spy.mockRestore();

    // 캐시가 있으면(이름을 확인했다) 끝나도 건드리지 않는다.
    const cached = await started();
    geminiCache(cached);
    await cached.orch.setSecretaryMode(cached.project.id, { enabled: true });
    const other = cached.store.getSecretary(cached.project.id)!;
    await until(() => !cached.runner.isBusy(other.id), "비서 쉼");
    (cached.orch as unknown as { runtime(id: string): { launchedAt: number | null } }).runtime(other.id).launchedAt = Date.now();
    cached.runner.cb({ type: "status", memberId: other.id, status: "gone" });
    await until(() => cached.store.requireMember(other.id).status === "offline", "꺼짐");
    expect(cached.store.requireMember(other.id).modelOverride).toBe(SECRETARY_GEMINI_DEFAULT.model);
    expect(activity(cached, other.id).some(x => x.includes("CLI 기본 모델로 다시 띄웁니다"))).toBe(false);

  }, SLOW);

  test("엔진 1 보고 4: 다른 CLI 에서 고른 모델(gemini-4-neon · medium)이 저장돼 있으면 claude 비서는 그 effort 를 물려받지 않고 Claude 비서 기본으로 뜬다", async () => {
    const t = await started();
    geminiCache(t);
    t.store.setSecretaryMode(t.project.id, { cli: "claude", model: "gemini-4-neon", effort: "medium" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli: "claude", modelOverride: "sonnet", effortOverride: "low" });
  }, SLOW);

  test("앱에서 Gemini 비서의 모델을 '비서 기본값'(null)으로 되돌리면 지금 세션도 neon · low 로 열고, 설정에는 기본(null)으로 남긴다. 팀장은 그대로", async () => {
    const t = await started();
    geminiCache(t);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => !t.runner.isBusy(secretary.id), "비서 쉼");
    await t.orch.patchMemberConfig(secretary.id, { modelOverride: "gemini-4-carbon", effortOverride: "medium" });
    expect(t.store.getSecretaryMode(t.project.id)).toMatchObject({ model: "gemini-4-carbon", effort: "medium" });
    const back = await t.orch.patchMemberConfig(secretary.id, { modelOverride: null, effortOverride: null });
    expect(back).toMatchObject({ modelOverride: SECRETARY_GEMINI_DEFAULT.model, effortOverride: SECRETARY_GEMINI_DEFAULT.effort });
    const mode = t.store.getSecretaryMode(t.project.id);
    expect([mode.model ?? null, mode.effort ?? null]).toEqual([null, null]);
    // 모드 밖 팀장(PM)의 null 은 지금처럼 직급 기본이다.
    expect(await t.orch.patchMemberConfig(t.pm.id, { modelOverride: null })).toMatchObject({ modelOverride: null });
  }, SLOW);
});

describe("문제 8: 대답 전 대표 글 턴 다시 묶기", () => {
  test("대답 도구 전에 새 대표 글이 오면 그 턴을 멈추고 앞 글 + 새 글을 쓴 차례로 한 봉투에 다시 넣는다. 앞 글의 답 상태도 새 봉투를 본다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    const first = await ownerSays(t, "메뉴 페이지도 하나 만들어 줘");
    const before = textsTo(t, t.secretary.id).length;
    const second = await t.orch.sendUserMessage(t.project.id, { text: "아 가격은 아메리카노 4500원" });
    await until(() => textsTo(t, t.secretary.id).length > before && t.runner.isBusy(t.secretary.id), "다시 묶은 봉투");
    const envelope = textsTo(t, t.secretary.id).at(-1)!;
    expect(envelope.indexOf(`#${first.id}`)).toBeGreaterThan(-1);
    expect(envelope.indexOf(`#${first.id}`)).toBeLessThan(envelope.indexOf(`#${second.id}`));
    expect(activity(t, t.secretary.id).some(x => x.includes("답하기 전에 대표가 이어 쓴 글이 와서"))).toBe(true);
    // 앞 글의 답 상태는 멈춘 턴('멈춤')이 아니라 다시 넣은 봉투를 본다(가짜 실행기는 턴 시작을 알리지 않아 '전달됨'이다).
    await until(() => t.store.requireMessage(first.id).reply?.state === "delivered" && t.store.requireMessage(second.id).reply?.state === "delivered", "앞 글 답 상태");
    // 답 하나가 두 글의 답이다(replyTo 는 마지막 글).
    endWith(t, t.secretary.id, "네, 메뉴 페이지에 아메리카노 4500원으로 넣어 달라고 할게요.");
    await until(() => secretaryMessages(t).length === 1, "답 하나");
    expect(secretaryMessages(t)[0]!.replyTo).toBe(second.id);
    await until(() => t.store.requireMessage(first.id).reply?.state === "replied" && t.store.requireMessage(second.id).reply?.state === "replied", "둘 다 답함");
  }, SLOW);

  test("멈춘 턴의 끝 글은 대표 칸에 남지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    await ownerSays(t, "로고 색 바꿔 줘");
    t.runner.interrupt = async (m: RunnerMember) => { setTimeout(() => endWith(t, m.id, "네, 로고 색을 바꾸라고 전할"), 0); };
    const before = textsTo(t, t.secretary.id).length;
    const second = await t.orch.sendUserMessage(t.project.id, { text: "초록으로" });
    await until(() => textsTo(t, t.secretary.id).length > before && textsTo(t, t.secretary.id).at(-1)!.includes(`#${second.id}`), "다시 묶은 봉투");
    await Bun.sleep(50);
    expect(secretaryMessages(t)).toHaveLength(0);
  }, SLOW);

  test("이미 대답 도구를 불렀으면 멈추지 않고 새 글은 줄 선다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    await ownerSays(t, "지금 어디까지 됐어요?");
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "지금은 진행 중인 일이 없어요" })).isError).toBeUndefined();
    const before = textsTo(t, t.secretary.id).length;
    const next = await t.orch.sendUserMessage(t.project.id, { text: "알겠어요" });
    await Bun.sleep(150);
    expect(textsTo(t, t.secretary.id)).toHaveLength(before);
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === next.id)).toBe(true);
    expect(activity(t, t.secretary.id).some(x => x.includes("답하기 전에 대표가 이어 쓴 글이 와서"))).toBe(false);
  }, SLOW);

  test("한 대표 글은 restartOwnerMax 번까지만 다시 묶는다. 설정 상수로 끄면 묶지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, restartOwnerMax: 1 } } });
    const first = await ownerSays(t, "첫째 말");
    const before = textsTo(t, t.secretary.id).length;
    await t.orch.sendUserMessage(t.project.id, { text: "둘째 말" });
    await until(() => textsTo(t, t.secretary.id).length > before && t.runner.isBusy(t.secretary.id), "한 번 묶음");
    const count = textsTo(t, t.secretary.id).length;
    const third = await t.orch.sendUserMessage(t.project.id, { text: "셋째 말" });
    await Bun.sleep(150);
    expect(textsTo(t, t.secretary.id)).toHaveLength(count);
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === third.id)).toBe(true);
    expect(textsTo(t, t.secretary.id).at(-1)).toContain(`#${first.id}`);

    const off = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, restartOwnerTurn: false } } });
    await ownerSays(off, "첫째 말");
    const n = textsTo(off, off.secretary.id).length;
    await off.orch.sendUserMessage(off.project.id, { text: "둘째 말" });
    await Bun.sleep(150);
    expect(textsTo(off, off.secretary.id)).toHaveLength(n);
  }, SLOW);

  test("멈춤 RPC 를 기다리는 동안 비서의 post 가 닿으면 앞 대표 글 사본은 지워 같은 글에 두 번 답하지 않고, 앞 글의 '답함'은 그대로다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const first = await ownerSays(t, "영업시간 알려 줘");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    t.runner.interrupt = async (m: RunnerMember) => { await gate; setTimeout(() => t.runner.end(m.id), 0); };
    const second = await t.orch.sendUserMessage(t.project.id, { text: "주말도요" });
    await until(() => t.store.listPending(t.secretary.id).some(d => d.refId === first.id), "앞 글 사본");
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "평일 9시부터 6시까지예요" })).isError).toBeUndefined();
    release();
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${second.id}`)), "새 글이 들어감");
    const envelope = textsTo(t, t.secretary.id).find(x => x.includes(`#${second.id}`))!;
    expect(envelope).not.toContain(`#${first.id}`);
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === first.id)).toBe(false);
    expect(t.store.requireMessage(first.id).reply?.state).toBe("replied");
  }, SLOW);

  test("소식이 함께 실린 대표 글 턴도 소식과 함께 다시 묶는다(소식 창은 사본을 가리킨다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    const first = await t.orch.sendUserMessage(t.project.id, { text: "오늘 할 일 있어?" });
    // 비서가 바쁜 동안 대표 글과 소식이 같이 줄 서도록 앞 턴을 하나 둔다.
    await until(() => t.runner.isBusy(t.secretary.id), "첫 턴");
    t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" });
    const [news] = t.orch.flushOwnerDigests(undefined, Date.now() + 200_000);
    expect(news).toBeDefined();
    const second = await t.orch.sendUserMessage(t.project.id, { text: "고마워요" });
    // 첫 턴(대표 글 하나)이 새 글로 다시 묶인다. 그 봉투에 소식이 함께 실리고, 다시 들어간 봉투는 두 대표 글을 차례대로 싣는다.
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${first.id}`) && x.includes(`#${second.id}`)), "다시 묶은 봉투");
    const envelope = textsTo(t, t.secretary.id).find(x => x.includes(`#${second.id}`))!;
    expect(envelope.indexOf(`#${first.id}`)).toBeLessThan(envelope.indexOf(`#${second.id}`));
    expect(envelope).toContain("도메인 결제");
  }, SLOW);
});

describe("문제 9: PM ↔ 총괄 지침 바꾸기 다시 해 보기", () => {
  test("비서 모드를 켤 때 PM 다시 열기가 '지금 끝낼 수 없음'으로 거절되면 포기하지 않고 다시 해 PM 이 된다", async () => {
    const t = await started();
    const real = t.runner.stop.bind(t.runner);
    let refused = 0;
    t.runner.stop = async (m: RunnerMember) => {
      if (m.id === t.pm.id && refused < 2) { refused++; throw new CoreError("busy", "Resolve the current CLI turn/dialog before changing its provider or configuration", false, "not_written"); }
      return real(m);
    };
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm", "PM 으로 다시 열림");
    expect(refused).toBe(2);
    expect(t.store.deferredMemberConfig(t.pm.id)).toBeNull();
    expect(t.store.requireMember(t.pm.id).lastError ?? null).toBeNull();
  }, SLOW);
});

describe("문제 12: 같은 흐름의 소식 묶기", () => {
  const item = (over: Record<string, unknown>) => ({ seq: 1, kind: "decision_opened", wake: true, refType: "decision", refId: "d_1", requestId: null, text: "", createdAt: new Date(1_000).toISOString(), ...over }) as never;
  test("newsHoldUntil: 결재를 연 이의 턴이 아직 도는 중이면 한 걸음 더 연다(첫 항목부터 상한까지). 끝·막힘·멈춤 소식이 있거나 쉬면 곧바로", () => {
    let busy = true;
    const store = {
      getDecision: () => ({ memberId: "m_pm" }),
      getMessage: (id: string) => ({ memberId: "m_pm", kind: id === "msg_done" ? "완료" : "알림" }),
    } as never;
    const working = (id: string) => id === "m_pm" && busy;
    expect(newsHoldUntil(store, [item({})], working, 4_000, 15_000, 1_000)).toBe(5_000);
    expect(newsHoldUntil(store, [item({})], working, 15_500, 15_000, 1_000)).toBe(16_000);
    expect(newsHoldUntil(store, [item({})], working, 16_000, 15_000, 1_000)).toBeNull();
    expect(newsHoldUntil(store, [item({}), item({ seq: 2, kind: "request_done", refType: "message", refId: "msg_x", requestId: "rq_1" })], working, 4_000, 15_000, 1_000)).toBeNull();
    expect(newsHoldUntil(store, [item({ kind: "owner_notify", refType: "message", refId: "msg_done" })], working, 4_000, 15_000, 1_000)).toBeNull();
    expect(newsHoldUntil(store, [item({ kind: "owner_notify", refType: "message", refId: "msg_note" })], working, 4_000, 15_000, 1_000)).toBe(5_000);
    expect(newsHoldUntil(store, [item({ kind: "member_alert", refType: "member", refId: "m_pm" })], working, 4_000, 15_000, 1_000)).toBeNull();
    expect(newsHoldUntil(store, [item({})], working, 4_000, 0, 1_000)).toBeNull();
    busy = false;
    expect(newsHoldUntil(store, [item({})], working, 4_000, 15_000, 1_000)).toBeNull();
  });

  test("팀장 일이 끝난(보고됨) 요청을 마무리하는 PM 턴에서 연 결재는 같은 턴의 요청 끝 소식과 한 소식으로 간다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
    const said = await ownerSays(t, "로고 색 두 안 보여 줘");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes(request.id)), "PM 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "로고 두 안 만들기" }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.orch.ownerRequest(t.project.id, request.id).stage === "in_progress" && t.runner.isBusy(worker.id), "팀장이 일하는 중");
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "로고 두 안을 만들었습니다" });
    t.runner.end(worker.id);
    // PM 의 앞 턴(요청을 owner_notify 없이 끝낸 데 대한 보고 보완)을 끝내 가며 보고를 받을 때까지.
    for (let i = 0; i < 20 && !textsTo(t, t.pm.id).some(x => x.includes("로고 두 안을 만들었습니다")); i++) {
      if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
      await Bun.sleep(50);
    }
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes("로고 두 안을 만들었습니다")), "PM 이 보고를 받음");
    expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("reported");
    // 앞에서 끝낸 보고 보완 턴이 남긴 소식(시험 틀의 부산물)은 먼저 보낸다.
    t.orch.flushOwnerDigests(undefined, Date.now() + 10 * 60_000);
    const pm = t.store.requireMember(t.pm.id);
    const { decision } = await t.orch.registerAsk(pm, { title: "B안 로고를 지금 사이트에 넣을까요?", options: [{ k: "a", label: "넣기" }, { k: "b", label: "나중에" }], rec: "a" });
    // 급함 3초 창이 지났어도 결재를 연 PM 의 턴이 아직 그 요청을 마무리하는 중이라 보내지 않는다(결재를 열면 명부 상태는 '결재 기다림'이다).
    expect(t.store.requireMember(t.pm.id).status).toBe("waiting");
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 3_500)).toHaveLength(0);
    const held = secretaryBook(t.store).openWindow(t.project.id)!;
    expect(Date.parse(held.closesAt!)).toBeGreaterThan(Date.now() + 3_500);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "로고 파일 세 가지를 만들었습니다", requestId: request.id });
    const sent = t.orch.flushOwnerDigests(undefined, Date.now() + 3_500);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("[소식] 2건");
    expect(sent[0]!.text).toContain(decision.id);
    expect(sent[0]!.text).toContain(request.id);
  }, SLOW);

  test("3차 실측 N12: 끝 소식이 남을 근거가 없으면 붙잡지 않는다 — 새 요청을 받은 PM 턴의 결재, 일하는 팀장이 연 결재", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "로고 색 두 안 보여 줘");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes(request.id)), "PM 받음");
    await t.orch.registerAsk(t.store.requireMember(t.pm.id), { title: "가격도 함께 바꿀까요?", options: [{ k: "a", label: "바꾸기" }, { k: "b", label: "그대로" }], rec: "a" });
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 3_500)).toHaveLength(1);

    const worker = await withWorker(t, "로고 디자인", "logo");
    await t.orch.assign(t.project.id, worker.handle, { text: "로고 시안" });
    await until(() => t.runner.isBusy(worker.id), "팀장이 일하는 중");
    await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "로고 색", options: [{ k: "a", label: "초록" }, { k: "b", label: "파랑" }], rec: "a" });
    expect(t.runner.isBusy(worker.id)).toBe(true);
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 3_500)).toHaveLength(1);
  }, SLOW);

  test("결재를 연 팀장의 턴이 끝났으면(답을 기다림) 곧바로 보낸다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    if (t.runner.isBusy(worker.id)) t.runner.end(worker.id);
    await until(() => !t.runner.isBusy(worker.id), "팀장 턴 끝");
    await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액" }], rec: "a" });
    expect(t.orch.flushOwnerDigests(undefined, Date.now() + 3_500)).toHaveLength(1);
  }, SLOW);
});

describe("문제 14: 준비 턴", () => {
  test("띄울 때 준비 턴(짧은 글, 판 요약 없음)이 혼자 나가고, 도중에 대표 글이 오면 멈추고 대표 글을 넣는다. 대표 칸에 아무것도 남지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true } } });
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    const prep = textsTo(t, t.secretary.id).find(x => x.includes(PREP_TURN_TEXT))!;
    expect(prep.startsWith("[판 요약")).toBe(false);
    expect(PREP_TURN_TEXT.length).toBeLessThan(80);
    // 준비 턴에는 대답 도구를 서버가 막는다.
    const blocked = await tool(t, t.secretary, "post", { kind: "알림", title: "준비됐어요" });
    expect(blocked.isError).toBe(true);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`)), "대표 글");
    expect(activity(t, t.secretary.id).some(x => x.includes("준비 턴 도중 대표 글이 와서"))).toBe(true);
    expect(textsTo(t, t.secretary.id).filter(x => x.includes(PREP_TURN_TEXT))).toHaveLength(1);
    expect(textsTo(t, t.secretary.id).find(x => x.includes(`#${said.id}`))).not.toContain(PREP_TURN_TEXT);
    expect(secretaryMessages(t)).toHaveLength(0);
  }, SLOW);

  test("준비 턴이 끝나면 끝 글은 남기지 않는다. 다시 띄우면(모델 바꿈) 또 한 번", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true } } });
    geminiCache(t);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    endWith(t, t.secretary.id, "네");
    await until(() => !t.runner.isBusy(t.secretary.id), "준비 턴 끝");
    await Bun.sleep(50);
    expect(secretaryMessages(t)).toHaveLength(0);
    expect(textsTo(t, t.secretary.id).filter(x => x.includes(PREP_TURN_TEXT))).toHaveLength(1);
    await t.orch.patchMemberConfig(t.secretary.id, { modelOverride: "gemini-4-carbon", effortOverride: "low" });
    await until(() => textsTo(t, t.secretary.id).filter(x => x.includes(PREP_TURN_TEXT)).length === 2, "다시 띄운 뒤 준비 턴");
  }, SLOW);

  test("아직 넣지 않은 준비 턴 글 옆에 대표 글이 기다리면 준비 턴은 거두고 대표 글만 넣는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true, restartOwnerTurn: false } } });
    await until(() => t.runner.isBusy(t.secretary.id), "준비 턴");
    t.runner.end(t.secretary.id);
    await ownerSays(t, "첫 질문");
    const prep = t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", wake: true, text: PREP_TURN_TEXT });
    const next = await t.orch.sendUserMessage(t.project.id, { text: "둘째 질문" });
    t.runner.end(t.secretary.id);
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "둘째 질문");
    expect(textsTo(t, t.secretary.id).find(x => x.includes(`#${next.id}`))).not.toContain(PREP_TURN_TEXT);
    expect(t.store.getDelivery(prep.id)?.status).toBe("failed");
  }, SLOW);
});

describe("문제 14: 준비 턴과 끊긴 뒤 이어가기·새 세션", () => {
  test("준비 턴이 끊긴 뒤 이어가기 글(사용 한도)만 오면 그것도 준비 턴으로 넣는다(판 요약 없음, 끝 글·대답 도구 없음)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true } } });
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    endWith(t, t.secretary.id, "네");
    await until(() => !t.runner.isBusy(t.secretary.id), "준비 턴 끝");
    t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", wake: true, text: USAGE_RESUME_TEXT });
    await t.orch.pump(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).at(-1)!.includes(USAGE_RESUME_TEXT), "이어가기");
    expect(textsTo(t, t.secretary.id).at(-1)!.startsWith(BOARD_DIGEST_HEAD)).toBe(false);
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "이어서 할 일이 없어요" })).isError).toBe(true);
    endWith(t, t.secretary.id, "이어서 할 일이 없어요.");
    await until(() => !t.runner.isBusy(t.secretary.id), "이어가기 끝");
    await Bun.sleep(50);
    expect(secretaryMessages(t)).toHaveLength(0);
  }, SLOW);

  test("대표 글 턴이 끊긴 뒤의 이어가기는 지금처럼 보통 턴이다(판 요약을 싣는다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    await ownerSays(t, "오늘 일정 알려 줘");
    t.runner.end(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝");
    t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", wake: true, text: USAGE_RESUME_TEXT });
    await t.orch.pump(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).at(-1)!.includes(USAGE_RESUME_TEXT), "이어가기");
    expect(textsTo(t, t.secretary.id).at(-1)!.startsWith(BOARD_DIGEST_HEAD)).toBe(true);
  }, SLOW);

  test("문제 18: 준비 턴이 도는 중의 '새 세션'은 준비 턴을 멈추고 새 세션을 연다(409 아님)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true } } });
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    const generation = t.store.memberRevisions(t.secretary.id).sessionGeneration;
    await t.orch.freshMemberSession(t.secretary.id);
    expect(t.store.memberRevisions(t.secretary.id).sessionGeneration).toBeGreaterThan(generation);
    await until(() => textsTo(t, t.secretary.id).filter(x => x.includes(PREP_TURN_TEXT)).length === 2, "새 세션의 준비 턴");
    expect(secretaryMessages(t)).toHaveLength(0);
  }, SLOW);

  test("검토 srv-3: 준비 턴이 도는 중의 모델 바꾸기(PATCH)도 준비 턴을 멈추고 바꾼다(설정 잠금을 잡기 전에 기다린다, cli_switch_busy 아님)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, prepTurn: true, launchSettleMs: 2_000 } } });
    geminiCache(t);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    let interrupts = 0;
    const interrupt = t.runner.interrupt.bind(t.runner);
    t.runner.interrupt = async (m: Parameters<typeof interrupt>[0]) => { interrupts++; return interrupt(m); };
    const startedAt = Date.now();
    const member = await t.orch.patchMemberConfig(t.secretary.id, { modelOverride: "gemini-4-carbon", effortOverride: "low" });
    expect(member.modelOverride).toBe("gemini-4-carbon");
    expect(interrupts).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(secretaryMessages(t)).toHaveLength(0);
  }, SLOW);
});

describe("문제 18: 모델 바꾸기 알림", () => {
  test("비서 앞에 쌓인 설정 바꾸기 인계 글은 마지막 하나만 남는다(낡은 모델 이름이 실리지 않게)", async () => {
    const t = await started();
    geminiCache(t);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => !t.runner.isBusy(secretary.id) && t.store.listPending(secretary.id).every(d => !d.wake), "비서 쉼");
    await t.orch.patchMemberConfig(secretary.id, { modelOverride: "gemini-4-carbon", effortOverride: "low" });
    const firstNotice = t.store.listPending(secretary.id).filter(d => d.text.includes("모델 변경"));
    expect(firstNotice).toHaveLength(1);
    await t.orch.patchMemberConfig(secretary.id, { modelOverride: "gemini-4-neon", effortOverride: "medium" });
    const notices = t.store.listPending(secretary.id).filter(d => d.kind === "system" && !d.wake && /^\[시스템\] (?:모델|effort|CLI 설정|설정) 변경/.test(d.text));
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain("Gemini Neon");
    expect(t.store.getDelivery(firstNotice[0]!.id)?.status).toBe("failed");
  }, SLOW);

  test("팀장(모드 밖 직원)의 인계 글은 그대로 쌓인다", async () => {
    const t = await started();
    await t.orch.patchMemberConfig(t.pm.id, { modelOverride: "haiku" });
    await t.orch.patchMemberConfig(t.pm.id, { modelOverride: "sonnet" });
    expect(t.store.listPending(t.pm.id).filter(d => d.text.includes("모델 변경"))).toHaveLength(2);
  }, SLOW);
});
