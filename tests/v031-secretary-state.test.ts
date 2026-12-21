// 0.3.1 S3(.pumasi/secretary/SPEC-0.3.1.md §4 R1·R5·R6): 비서가 받은 대표 글의 실시간 상태와 비서 글의 새 칸.
// - R1: 비서가 받은 대표 글의 reply 에 readAt(턴 시작)·replyId(답 글)·doing(모델 호출 신호 thinking, 도구 머리 checking·handing·deciding·recording)·
//   slow(오래 도구 호출도 글도 없음). 서버가 판정하고, 턴 끝 사건에서 지운다. 새 사건 종류 없이 기존 message 사건으로 나간다.
//   Gemini(agy)는 PreInvocation 훅 기록, Claude 는 턴 시작이 모델 호출 신호다. 모드가 꺼진 프로젝트(총괄이 받는 글)의 reply 는 0.3.0 과 같다.
// - R5: 비서 post 의 choices(2~3개, 각 20자) → Message.choices, 그 턴에 비서가 결정 기록을 남겼으면 그 턴 비서 답 글의 Message.memory.
// - R6: capabilities 의 세 표지(decisionRecord·decisionReanswer·secretaryChat).
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 비서의 도구는 운영처럼 Orchestrator.handleAgentTool 로 부른다(턴 상태가 적힌다).
// 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Member, Message, MessageReply, WsEvent } from "../shared/types.ts";
import { withSecretaryFields } from "../server/reply-state.ts";
import { httpApi, ownerSays, secretaryOn, started, until } from "./secretary-fixture.ts";

type On = Awaited<ReturnType<typeof secretaryOn>>;
type T = Awaited<ReturnType<typeof started>>;
const SLOW = 30_000;
/** 모으기를 끄고(0), 하는 일 사건을 바로 내고(0), agy 훅 기록을 자주 읽고, 오래 걸림을 짧게 본다. */
const FAST = { secretaryChat: { gatherMs: 0, tailCutMs: 0, doingEmitGapMs: 0, geminiHookPollMs: 20, slowMs: 400 } };

const tool = (t: T, member: Member, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(member.id), name, args);
/** 도구가 성공해야 한다(실패면 그 글로 던진다). */
async function ok(call: Promise<{ text: string; isError?: boolean }>) {
  const result = await call;
  if (result.isError) throw new Error(result.text);
  return result;
}
const replyOf = (t: T, id: string): MessageReply | undefined => t.store.getMessage(id)?.reply;
/**
 * 실행기가 '일하는 중'을 알린다(실행 기록이 running 이 되어 답 상태가 working 이 된다). 넣는 중(쓰기 결과 전)의 관측은 그 실행에 적지 않으므로,
 * messageId 를 주면 그 글이 넣어진(delivered) 뒤에 알린다.
 */
async function working(t: T, memberId: string, messageId?: string) {
  if (messageId) await until(() => !["queued", "behind", "waking", "checking"].includes(replyOf(t, messageId)?.state ?? "queued"), "넣음");
  t.runner.cb({ type: "status", memberId, status: "working" });
}
function endWith(t: T, memberId: string, finalText: string) {
  t.runner.busy.delete(memberId);
  t.runner.cb({ type: "turn_end", memberId, finalText, isError: false });
}
/** agy 훅 기록(run/gemini-events/<비서>.jsonl)에 모델 호출 한 줄을 덧붙인다(기록 스크립트가 쓰는 모양). */
function preInvocation(t: On, invocation = 0) {
  const dir = join(t.home, "run", "gemini-events");
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  appendFileSync(join(dir, `${t.secretary.id}.jsonl`), JSON.stringify({ v: 1, cli: "gemini", at: Date.now(), event: "PreInvocation", conversationId: "conv-test-1", invocation, markers: [] }) + "\n", { mode: 0o644 });
}
/** 비서의 앞 턴을 끝내고 대표가 새로 말한다. */
async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}
/** 대표 글 사건(message, mine)의 답 상태 기록. */
function replyEvents(t: T, messageId: string): MessageReply[] {
  const seen: MessageReply[] = [];
  t.bus.subscribe((e: WsEvent) => { if (e.type === "message" && e.message.id === messageId && e.message.reply) seen.push(e.message.reply); });
  return seen;
}
function messageEvents(t: T): Message[] {
  const seen: Message[] = [];
  t.bus.subscribe((e: WsEvent) => { if (e.type === "message") seen.push(e.message); });
  return seen;
}

describe("R1 읽는 중·하는 일(reply.readAt·replyId·doing·slow)", () => {
  test("withSecretaryFields: 턴 시작 뒤에만 readAt, replied 에만 replyId, working 에만 doing·slow", () => {
    const base = { memberId: "m_s", since: "2026-12-21T03:00:00.000Z" };
    const facts = { readAt: "2026-12-21T03:00:01.000Z", replyId: "msg_answer01", doing: "checking" as const, slow: true };
    expect(withSecretaryFields({ ...base, state: "delivered" }, facts)).toEqual({ ...base, state: "delivered" });
    expect(withSecretaryFields({ ...base, state: "queued", reason: "retry_wait" }, facts)).toEqual({ ...base, state: "queued", reason: "retry_wait" });
    expect(withSecretaryFields({ ...base, state: "working" }, facts)).toEqual({ ...base, state: "working", readAt: facts.readAt, doing: "checking", slow: true });
    expect(withSecretaryFields({ ...base, state: "replied" }, facts)).toEqual({ ...base, state: "replied", readAt: facts.readAt, replyId: "msg_answer01" });
    expect(withSecretaryFields({ ...base, state: "no_reply" }, facts)).toEqual({ ...base, state: "no_reply", readAt: facts.readAt });
    expect(withSecretaryFields({ ...base, state: "working" }, { readAt: null, doing: null, slow: false })).toEqual({ ...base, state: "working" });
    expect(withSecretaryFields(null, facts)).toBeNull();
  });

  test("Gemini 비서: 전달됨 → 읽는 중(readAt) → agy 모델 호출이면 thinking → 도구 머리마다 하는 일 → 오래 걸림 → post 로 답함(replyId, 하는 일 없음)", async () => {
    const t = await secretaryOn({ timings: FAST });
    const message = await ownerSays(t, "지금 진행 상황 좀 알려 줄래요");
    const events = replyEvents(t, message.id);
    // 넣었지만 턴 시작 전: 읽은 때·하는 일이 없다.
    await until(() => replyOf(t, message.id)?.state === "delivered", "넣음");
    expect(replyOf(t, message.id)).toMatchObject({ state: "delivered", memberId: t.secretary.id });
    expect(["readAt", "doing", "slow"].filter(key => key in replyOf(t, message.id)!)).toEqual([]);
    await working(t, t.secretary.id);
    await until(() => replyOf(t, message.id)?.state === "working", "읽는 중");
    const reading = replyOf(t, message.id)!;
    expect(reading.readAt).toBe(reading.since);
    // agy 는 PreInvocation 훅 기록을 보기 전에는 '읽는 중'(하는 일 없음)이다.
    expect(reading.doing).toBeUndefined();
    preInvocation(t);
    await until(() => replyOf(t, message.id)?.doing === "thinking", "생각하는 중");
    await ok(tool(t, t.secretary, "board", {}));
    await until(() => replyOf(t, message.id)?.doing === "checking", "진행판 보는 중");
    // 도구를 부른 뒤 모델 호출이 다시 와도 마지막 도구의 하는 일이 남는다(턴 안에서 무엇을 했는지).
    preInvocation(t, 1);
    await Bun.sleep(80);
    expect(replyOf(t, message.id)?.doing).toBe("checking");
    // 오래(시험 400ms) 도구 호출도 글도 모델 호출도 없으면 slow.
    // 앱은 사건으로 안다: 그때가 되면 서버가 대표 글 사건을 낸다(조회만으로 아는 것이 아니다).
    await until(() => events.some(r => r.slow === true), "오래 걸림 사건", 5_000);
    expect(replyOf(t, message.id)).toMatchObject({ state: "working", doing: "checking", slow: true });
    await ok(tool(t, t.secretary, "rule", { action: "list" }));
    await until(() => replyOf(t, message.id)?.slow === undefined, "오래 걸림 풀림");
    expect(replyOf(t, message.id)?.doing).toBe("checking");
    await ok(tool(t, t.secretary, "post", { kind: "진행", title: "지금 진행 중인 일은 없어요" }));
    const answer = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.secretary.id && m.title === "지금 진행 중인 일은 없어요")!;
    await until(() => replyOf(t, message.id)?.state === "replied", "답함");
    const replied = replyOf(t, message.id)!;
    expect(replied).toEqual({ state: "replied", memberId: t.secretary.id, since: answer.at, readAt: reading.readAt!, replyId: answer.id });
    // 실시간: 새 사건 종류 없이 대표 글 message 사건에 하는 일·오래 걸림이 실려 나갔다.
    expect(events.some(r => r.doing === "thinking")).toBe(true);
    expect(events.some(r => r.doing === "checking")).toBe(true);
    expect(events.some(r => r.slow === true)).toBe(true);
    expect(events.at(-1)).toMatchObject({ state: "replied", replyId: answer.id });
    endWith(t, t.secretary.id, "");
    await until(() => !(t.orch as unknown as { secretaryActivity: Map<string, unknown> }).secretaryActivity.has(t.secretary.id), "턴 끝에 지움");
  }, SLOW);

  test("도구 머리마다: request → handing, decision_answer → deciding, rule(add) → recording. 다음 턴은 처음부터(앞 턴의 하는 일이 남지 않는다)", async () => {
    const t = await secretaryOn({ timings: FAST });
    const first = await ownerSays(t, "결제 화면 오류 고쳐 줘. 앞으로 커밋 메시지는 한국어로 써 줘");
    await working(t, t.secretary.id, first.id);
    await until(() => replyOf(t, first.id)?.state === "working", "읽는 중");
    await ok(tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "커밋 메시지는 한국어로 쓴다", source_message_id: first.id }));
    await until(() => replyOf(t, first.id)?.doing === "recording", "결정 적는 중");
    await ok(tool(t, t.secretary, "request", { action: "create", source_message_ids: [first.id], note: "결제 화면 오류 고치기" }));
    // request 를 부르면 맡김으로 답함이 될 수 있다(답 글이 없으면 replyId 없음). 답함이 아니면 handing 이다.
    await until(() => { const r = replyOf(t, first.id); return r?.doing === "handing" || r?.state === "replied"; }, "넘기는 중 또는 답함");
    endWith(t, t.secretary.id, "");
    await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝");
    const decision = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: t.pm.name, title: "배포 시각", options: [{ k: "a", label: "오늘 저녁" }, { k: "b", label: "내일 아침" }], rec: "a" });
    const second = await say(t, "배포는 오늘 저녁으로 해 줘요");
    await working(t, t.secretary.id, second.id);
    await until(() => replyOf(t, second.id)?.state === "working", "두 번째 읽는 중");
    // 새 턴: agy 모델 호출 전이라 하는 일이 없다(앞 턴의 recording·handing 이 남지 않는다).
    expect(replyOf(t, second.id)?.doing).toBeUndefined();
    await ok(tool(t, t.secretary, "decision_answer", { decision_id: decision.id, choice: "a", source_message_id: second.id }));
    await until(() => replyOf(t, second.id)?.doing === "deciding", "결재 답하는 중");
  }, SLOW);

  test("Claude 비서: 턴 시작이 곧 모델 호출이라 working 이면 thinking. 같은 비서도 앞 턴의 활동은 다음 턴의 글에 싣지 않는다", async () => {
    const t = await secretaryOn({ timings: FAST });
    t.store.patchMember(t.secretary.id, { cli: "claude" });
    const message = await say(t, "오늘 할 일 뭐가 남았어요");
    await working(t, t.secretary.id, message.id);
    await until(() => replyOf(t, message.id)?.state === "working", "읽는 중");
    expect(replyOf(t, message.id)?.doing).toBe("thinking");
    endWith(t, t.secretary.id, "남은 일은 없어요.");
    await until(() => replyOf(t, message.id)?.state === "replied", "턴 끝 글로 답함");
    const replied = replyOf(t, message.id)!;
    const answer = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.secretary.id && m.kind === "답변")!;
    expect(replied.replyId).toBe(answer.id);
    expect(replied.readAt).toBeDefined();
    expect("doing" in replied).toBe(false);
  }, SLOW);

  test("모드가 꺼진 프로젝트: 총괄이 받은 대표 글의 reply 는 0.3.0 칸(state·memberId·since)뿐이다", async () => {
    const t = await started({ timings: FAST });
    const message = await t.orch.sendUserMessage(t.project.id, { text: "지금 진행 상황 알려 줘" });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("지금 진행 상황 알려 줘")), "총괄이 받음");
    await working(t, t.pm.id, message.id);
    await until(() => replyOf(t, message.id)?.state === "working", "읽는 중");
    expect(Object.keys(replyOf(t, message.id)!).sort()).toEqual(["memberId", "since", "state"]);
    await tool(t, t.pm, "post", { kind: "진행", title: "진행 중입니다" });
    await until(() => replyOf(t, message.id)?.state === "replied", "답함");
    expect(Object.keys(replyOf(t, message.id)!).sort()).toEqual(["memberId", "since", "state"]);
    expect((t.orch as unknown as { secretaryActivity: Map<string, unknown> }).secretaryActivity.size).toBe(0);
  }, SLOW);
});

describe("R5 빠른 답 단추(Message.choices)·기록함 칩(Message.memory)", () => {
  test("post.choices: 2~3개·각 20자·한 줄·겹치지 않음만 받고 Message.choices 로 싣는다. 조회(report_id)와 함께 줄 수 없다", async () => {
    const t = await secretaryOn({ timings: FAST });
    await ownerSays(t, "그거 좀 고쳐 줘");
    const bad = [
      { choices: ["결제 화면"] },
      { choices: ["가", "나", "다", "라"] },
      { choices: ["결제 화면", "가".repeat(21)] },
      { choices: ["결제\n화면", "로그인"] },
      { choices: ["결제 화면", "결제 화면"] },
    ];
    for (const extra of bad) expect(await tool(t, t.secretary, "post", { kind: "진행", title: "어느 쪽을 고칠까요?", ...extra })).toMatchObject({ isError: true });
    expect(await tool(t, t.secretary, "post", { report_id: "msg_x", choices: ["가", "나"] })).toMatchObject({ isError: true });
    await ok(tool(t, t.secretary, "post", { kind: "진행", title: "어느 쪽을 고칠까요?", choices: [" 결제 화면 ", "로그인 화면", "알아서 살펴보게 할게요"] }));
    const asked = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.secretary.id && m.title === "어느 쪽을 고칠까요?")!;
    expect(asked.choices).toEqual(["결제 화면", "로그인 화면", "알아서 살펴보게 할게요"]);
    expect(t.store.getMessage(asked.id)!.choices).toEqual(["결제 화면", "로그인 화면", "알아서 살펴보게 할게요"]);
    // 검토 compat-2: 질문에 고를 것의 이름이 하나도 없으면 옛 앱(choices 를 모름)을 위해 본문에 '고를 것: …' 한 줄을 함께 남긴다.
    expect(asked.body).toBe("고를 것: 결제 화면 · 로그인 화면 · 알아서 살펴보게 할게요");
    // 질문에 이름이 들어 있으면(지침대로) 덧붙이지 않는다.
    await ok(tool(t, t.secretary, "post", { kind: "진행", title: "결제 화면과 로그인 화면 중 어디요?", choices: ["결제 화면", "로그인 화면"] }));
    const named = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.secretary.id && m.title === "결제 화면과 로그인 화면 중 어디요?")!;
    expect(named.body).toBe("");
    // choices 없이 말한 글에는 칸이 없다.
    await tool(t, t.secretary, "post", { kind: "알림", title: "확인했어요" });
    const plain = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.secretary.id && m.title === "확인했어요")!;
    expect("choices" in plain).toBe(false);
  }, SLOW);

  test("memory: 기록을 남긴 뒤의 턴 끝 답·post 에 싣고, post 뒤에 남긴 기록은 그 글에 붙여 message 사건을 낸다. 한 기록에 칩 하나", async () => {
    const t = await secretaryOn({ timings: FAST });
    // (가) 기록 → 턴 끝 답 글.
    const first = await ownerSays(t, "앞으로 커밋 메시지는 한국어로 써 줘");
    await ok(tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "커밋 메시지는 한국어로 쓴다", source_message_id: first.id }));
    const rule = t.store.db.query<{ id: string }, []>("SELECT id FROM project_rules ORDER BY created_at DESC LIMIT 1").get()!;
    endWith(t, t.secretary.id, "네, 앞으로 커밋 메시지는 한국어로 쓰게 할게요.");
    await until(() => t.store.listMessages(t.project.id, { limit: 50 }).some(m => m.memberId === t.secretary.id && m.kind === "답변"), "턴 끝 답 글");
    const answer = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.secretary.id && m.kind === "답변")!;
    expect(answer.memory).toEqual({ ruleId: rule.id, text: "커밋 메시지는 한국어로 쓴다" });

    // (나) post 먼저, 기록은 뒤에: 그 post 에 칩이 붙고 그 글의 message 사건이 다시 나간다.
    const events = messageEvents(t);
    const second = await say(t, "그리고 금요일에는 배포하지 말아 줘");
    await tool(t, t.secretary, "post", { kind: "진행", title: "네, 금요일 배포는 하지 않을게요" });
    const said = t.store.listMessages(t.project.id, { limit: 80 }).find(m => m.memberId === t.secretary.id && m.title === "네, 금요일 배포는 하지 않을게요")!;
    expect(said.memory).toBeUndefined();
    await ok(tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "금요일에는 배포하지 않는다", source_message_id: second.id }));
    const friday = t.store.db.query<{ id: string }, []>("SELECT id FROM project_rules WHERE text = '금요일에는 배포하지 않는다'").get()!;
    expect(t.store.getMessage(said.id)!.memory).toEqual({ ruleId: friday.id, text: "금요일에는 배포하지 않는다" });
    await until(() => events.some(m => m.id === said.id && m.memory?.ruleId === friday.id), "칩 붙은 사건");
    // 같은 턴의 다음 비서 글은 같은 기록의 칩을 또 싣지 않는다.
    await tool(t, t.secretary, "post", { kind: "알림", title: "덧붙여 말씀드려요" });
    const more = t.store.listMessages(t.project.id, { limit: 80 }).find(m => m.memberId === t.secretary.id && m.title === "덧붙여 말씀드려요")!;
    expect(more.memory).toBeUndefined();

    // (다) 기록을 남기지 않은 턴의 답에는 칩이 없다.
    await say(t, "고마워요");
    endWith(t, t.secretary.id, "천만에요.");
    await until(() => t.store.listMessages(t.project.id, { limit: 80 }).some(m => m.memberId === t.secretary.id && m.body === "천만에요."), "턴 끝 답 글");
    const thanks = t.store.listMessages(t.project.id, { limit: 80 }).find(m => m.memberId === t.secretary.id && m.body === "천만에요.")!;
    expect("memory" in thanks).toBe(false);
  }, SLOW);

  test("모드가 꺼진 프로젝트: 총괄의 post 는 choices 를 받지 않고(모르는 칸), 총괄의 rule 은 칩을 만들지 않는다", async () => {
    const t = await started({ timings: FAST });
    const said = await t.orch.sendUserMessage(t.project.id, { text: "앞으로 커밋 메시지는 한국어로 써 줘" });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("커밋 메시지")), "총괄이 받음");
    expect(await tool(t, t.pm, "post", { kind: "진행", title: "어느 쪽?", choices: ["가", "나"] })).toMatchObject({ isError: true });
    await ok(tool(t, t.pm, "rule", { action: "add", text: "커밋 메시지는 한국어로 쓴다", user_quote: "앞으로 커밋 메시지는 한국어로 써 줘" }));
    await tool(t, t.pm, "post", { kind: "진행", title: "상시 규칙으로 남겼습니다" });
    const post = t.store.listMessages(t.project.id, { limit: 50 }).find(m => m.memberId === t.pm.id && m.title === "상시 규칙으로 남겼습니다")!;
    expect(["memory", "choices", "replyTo"].filter(key => key in post)).toEqual([]);
    expect(said.id).toBeTruthy();
  }, SLOW);
});

describe("R6 capabilities", () => {
  test("decisionRecord·decisionReanswer·secretaryChat 이 true 다", async () => {
    const t = await started();
    const api = await httpApi(t);
    const body = await (await api("GET", "/api/capabilities")).json() as { capabilities: Record<string, unknown> };
    expect(body.capabilities).toMatchObject({ decisionRecord: true, decisionReanswer: true, secretaryChat: true });
  }, SLOW);
});
