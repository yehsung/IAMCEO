// 0.4.0: 비서는 Gemini·Claude·Codex 어느 것으로도 같은 일을 한다. 주요 흐름을 세 AI 각각으로 돈다.
// 실행기는 저장소의 가짜(tests/secretary-fixture.ts, 끝에서는 가짜 core 위의 진짜 CoreRunner)라 AI 의 판단·속도는 여기서 재지 않는다. 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOGIN_RESUME_TEXT, USAGE_RESUME_TEXT } from "../server/api-outage.ts";
import type { Runner } from "../server/runner/types.ts";
import { schedules } from "../server/schedules.ts";
import { listOwnerMemories } from "../server/owner-memory.ts";
import { PREP_TURN_TEXT } from "../server/secretary-conversation.ts";
import { parseCodexTurnFinal } from "../server/runner/codex-turn.ts";
import type { CliProvider } from "../shared/types.ts";
import { coreSetup } from "./fixtures/core-harness.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { helpers } from "./fixtures/openers.ts";
import { ownerSays, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
capabilities();
const ALL: CliProvider[] = ["gemini", "claude", "codex"];
type T = Awaited<ReturnType<typeof secretaryOn>>;
const says = (t: T) => t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.memberId === t.secretary.id && !m.mine);
const endWith = (t: T, finalText: string) => { t.runner.busy.delete(t.secretary.id); t.runner.cb({ type: "turn_end", memberId: t.secretary.id, finalText, isError: false }); };
const supplements = (t: T) => t.runner.textsTo(t.secretary.id).filter(x => x.includes("보고 보완"));
const starts = (t: T) => t.runner.starts.filter(s => s.memberId === t.secretary.id);

for (const cli of ALL) describe(`${cli} 비서`, () => {
  test("답하기: 고른 AI 로 뜨고, 턴 끝 글이 대표 글의 답으로 남고, 다시 묻는 턴이 붙지 않는다", async () => {
    const t = await secretaryOn({ cli });
    expect(t.store.getSecretary(t.project.id)).toMatchObject({ cli });
    expect(starts(t)[0]).toMatchObject({ cli, resume: false });
    const said = await ownerSays(t, "안녕하세요");
    endWith(t, "안녕하세요. 무엇을 도와드릴까요?");
    await until(() => says(t).length === 1, "답 글");
    expect(says(t)[0]).toMatchObject({ kind: "답변", replyTo: said.id, body: "안녕하세요. 무엇을 도와드릴까요?" });
    expect(t.store.requireMessage(said.id).reply?.state).toBe("replied");
    await Bun.sleep(100);
    expect(supplements(t)).toEqual([]);
  });

  test("일 맡기기: 대표 말이 원문과 함께 PM 에게 가고, 끝 글이 그 답이다", async () => {
    const t = await secretaryOn({ cli }), said = await ownerSays(t, "첫 화면 제목을 바꿔 주세요");
    const made = await t.call(t.secretary, "request", { action: "create", source_message_ids: [said.id] });
    expect(made.isError).toBeUndefined();
    endWith(t, "네, 첫 화면 제목 바꾸는 일을 맡겼어요.");
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("첫 화면 제목을 바꿔 주세요") && x.includes(said.id)), "PM 이 받음");
    await until(() => says(t).some(m => m.body.includes("맡겼어요")), "답 글");
  });

  test("결재 답 전하기: 대표가 비서에게 한 말이 팀장에게 답으로 간다", async () => {
    const t = await secretaryOn({ cli }), worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "환불 정책", options: [{ k: "a", label: "전액 환불" }, { k: "b", label: "부분 환불" }], rec: "a" });
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(decision.id)), "비서가 결재 소식을 받음");
    t.runner.end(t.secretary.id);
    const said = await ownerSays(t, "부분 환불로 해 주세요");
    const answered = await t.call(t.secretary, "decision_answer", { decision_id: decision.id, choice: "b", source_message_id: said.id });
    expect(answered.isError).toBeUndefined();
    expect(t.store.requireDecision(decision.id)).toMatchObject({ choice: "b", answeredBy: "secretary", answerQuote: "부분 환불로 해 주세요" });
    await until(() => t.runner.textsTo(worker.id).some(x => x.includes("[대표 답(비서 전달)") && x.includes("부분 환불로 해 주세요")), "팀장이 답을 받음");
  });

  test("예약과 기억: 도구와 지침을 받고, 대표 말을 근거로 남긴다", async () => {
    const t = await secretaryOn({ cli });
    for (const head of ["## 예약\n", "## 대표에 대해 기억하는 것"]) expect(starts(t).at(-1)!.rules).toContain(head);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "내일 아침 9시에 매출 정리해 줘" });
    const made = await t.call(t.secretary, "schedule", { action: "create", title: "매출 정리", source_message_ids: [said.id], user_quote: said.body, day: "tomorrow", time: "09:00" });
    expect(made.isError).toBeUndefined();
    expect(schedules(t.store).list(t.project.id)).toHaveLength(1);
    const habit = await t.orch.sendUserMessage(t.project.id, { text: "앞으로 보고는 짧게 해 줘" });
    const kept = await t.call(t.secretary, "remember", { action: "add", text: "보고는 짧게", source_message_id: habit.id, user_quote: habit.body });
    expect(kept.isError).toBeUndefined();
    expect(listOwnerMemories(t.store).map(m => m.text)).toEqual(["보고는 짧게"]);
  });

  test("아침 브리핑: 끝난 일을 받아 비서의 글로 전한다", async () => {
    const t = helpers(await secretaryOn({ cli }));
    t.request("배너 넣기", "done");
    await t.brief();
    expect(t.sent().at(-1)).toContain("배너 넣기");
    t.finish(t.secretary.id, "좋은 아침이에요. 어제 배너 넣는 일이 끝났어요.");
    await until(() => t.says().some(m => m.body.includes("배너 넣는 일이 끝났어요")), "브리핑 글");
  });

  test("사용 한도: 하던 말을 잃지 않고 보류하고, 그 AI 이름의 한도 카드를 연다. 비서의 AI 는 바꾸지 않는다", async () => {
    const t = await secretaryOn({ cli }), said = await ownerSays(t, "지금 진행 상황 알려 주세요");
    t.runner.fail(t.secretary.id, cli === "gemini" ? "You have exhausted your quota on this model." : "You've hit your usage limit");
    await until(() => t.orch.apiRecovery.usageLimited(t.secretary.id), "한도 보류");
    expect(t.store.listDecisions(t.project.id).find(d => d.usageLimit)?.usageLimit).toMatchObject({ cli, memberIds: [t.secretary.id] });
    expect(t.store.getSecretaryMode(t.project.id)).toEqual({ enabled: true, cli });
    expect(t.store.requireMember(t.secretary.id)).toMatchObject({ cli, status: "error", blockedReason: "usage_limit" });
    expect(t.store.requireMessage(said.id).body).toBe("지금 진행 상황 알려 주세요");
    // 한도 중에 한 말도 보류된다(실패로 사라지지 않는다).
    const later = await t.orch.sendUserMessage(t.project.id, { text: "이것도 봐 주세요" });
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === later.id)).toBe(true);
    // 한도가 풀리면(카드의 '이어가기') 같은 AI 의 같은 대화가 멈춘 일과 기다리던 말을 받아 답한다.
    const launched = starts(t).length;
    (t.runner as Runner).usageLimitSnapshot = async () => ({ menu: null, state: "idle" });
    await t.orch.apiRecovery.resumeUsage(t.store.listDecisions(t.project.id).find(d => d.usageLimit)!.id);
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(USAGE_RESUME_TEXT)), "이어가기");
    if (!t.runner.textsTo(t.secretary.id).some(x => x.includes("이것도 봐 주세요"))) endWith(t, "멈췄던 것부터 말씀드릴게요. 절반쯤 됐어요.");
    await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes("이것도 봐 주세요")), "보류된 말이 감");
    endWith(t, "둘 다 봤어요. 순조로워요.");
    await until(() => says(t).some(m => m.body.includes("순조로워요")), "답 글");
    expect(starts(t)).toHaveLength(launched);
    expect(t.orch.apiRecovery.usageLimited(t.secretary.id)).toBe(false);
    expect(t.store.requireMember(t.secretary.id)).toMatchObject({ cli, blockedReason: null });
  });

  test("로그인 오류: 되풀이해 넣지 않고, 로그인 글을 대표 칸에 한 번 남긴다", async () => {
    const t = await secretaryOn({ cli });
    await ownerSays(t, "지금 진행 상황 알려 주세요");
    const sent = t.runner.textsTo(t.secretary.id).length;
    const error = cli === "gemini" ? "Verification required. Please complete verification in your browser to continue." : cli === "claude" ? "Invalid API key · Please run /login (authentication_failed)" : "unexpected status 401 Unauthorized";
    t.runner.fail(t.secretary.id, error);
    await until(() => t.store.requireMember(t.secretary.id).status === "error", "비서 오류");
    expect(t.orch.apiRecovery.usageLimited(t.secretary.id)).toBe(false);
    await Bun.sleep(100);
    expect(t.runner.textsTo(t.secretary.id)).toHaveLength(sent);
    expect(t.store.listMessages(t.project.id, { limit: 100 }).filter(m => m.textCode === "chat.member_error").map(m => m.body).join("\n"))
      .toContain(cli === "claude" ? error : `${cli === "gemini" ? "Gemini" : "Codex"}에 로그인하면 이어 갑니다`);
    // 0.5.0: 로그인이 풀린 것은 대화에 할 일로 적고 원문은 활동에 남긴다(API 키 문제는 로그인으로 풀리지 않아 원문 그대로다).
    if (cli !== "claude") expect(t.store.listActivity(t.secretary.id).map(a => a.text).join("\n")).toContain(error);
    expect(t.store.getSecretaryMode(t.project.id).cli).toBe(cli);
    // 앱에서 다시 로그인하면(계정이 바뀐 때) 같은 AI 의 같은 대화로 다시 열리고, 다시 한 말에 답한다.
    const launched = starts(t).length;
    await t.orch.cliLoggedIn(cli, "새 계정", "옛 계정");
    await until(() => starts(t).length > launched, "다시 열림");
    expect(starts(t).at(-1)).toMatchObject({ cli, resume: true });
    // Gemini 는 멈춘 일을 이어 가라는 글이 먼저 간다(Claude 의 같은 길은 진짜 실행기의 막힘 코드가 있어야 해 cli-account-reopen 시험이 본다).
    if (cli === "gemini") {
      await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(LOGIN_RESUME_TEXT)) && t.runner.isBusy(t.secretary.id), "이어가기");
      endWith(t, "멈췄던 것부터 말씀드릴게요. 절반쯤 됐어요.");
    }
    const again = await ownerSays(t, "이제 다시 알려 주세요");
    endWith(t, "네, 다시 연결됐어요.");
    await until(() => says(t).some(m => m.replyTo === again.id), "답 글");
    expect(t.store.requireMember(t.secretary.id).status).not.toBe("error");
  });

  test("다시 열기: 잠들었다가 대표 글이 오면 같은 AI 의 같은 대화로 깨어나 이어 답한다", async () => {
    const t = await secretaryOn({ cli }), before = t.store.requireMember(t.secretary.id);
    await t.orch.sleepMember(t.secretary.id);
    expect(t.store.requireMember(t.secretary.id).status).toBe("asleep");
    const said = await ownerSays(t, "다시 왔어요");
    expect(t.store.requireMember(t.secretary.id)).toMatchObject({ id: before.id, cli, sessionId: before.sessionId });
    expect(starts(t).at(-1)).toMatchObject({ cli, resume: true });
    endWith(t, "네, 이어서 도와드릴게요.");
    await until(() => says(t).some(m => m.replyTo === said.id), "답 글");
  });

  test("준비 턴은 Gemini 에만 넣는다(다른 AI 에서는 사용량만 쓴다). 세션은 켤 때 미리 떠 있다", async () => {
    const t = await secretaryOn({ cli, timings: { secretaryChat: { prepTurn: true } } });
    expect(starts(t)).toHaveLength(1);
    if (cli === "gemini") await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(PREP_TURN_TEXT)), "준비 턴");
    else {
      await Bun.sleep(150);
      expect(t.runner.textsTo(t.secretary.id)).toEqual([]);
    }
  });
});

describe("Codex 의 턴 끝 글", () => {
  const log = readFileSync(join(import.meta.dir, "fixtures", "cli", "codex", "0.172.0", "rollout-received.jsonl"), "utf8");
  const lines = log.trim().split("\n"), MARK = "#iamceo_b_ABCDEFGHIJKLMNOPQRSTUV";
  const row = (type: string, payload: unknown) => JSON.stringify({ type, payload });
  const user = (text: string) => row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });
  const said = (text: string, phase?: string) => row("response_item", { type: "message", role: "assistant", ...(phase ? { phase } : {}), content: [{ type: "output_text", text }] });
  const call = row("response_item", { type: "function_call", name: "post" });
  const end = (last?: string | null) => row("event_msg", { type: "task_complete", turn_id: "t", ...(last === undefined ? {} : { last_agent_message: last }) });
  const read = (...rows: string[]) => parseCodexTurnFinal(rows.join("\n"), [MARK]);

  test("실제 기록의 모양: 끝난 턴은 last_agent_message, 끝 줄이 아직 없으면 기다린다", () => {
    const last = lines.map(l => JSON.parse(l)).find(e => e.payload?.type === "task_complete").payload.last_agent_message as string;
    expect(last.length).toBeGreaterThan(0);
    expect(parseCodexTurnFinal(log, [MARK])).toEqual({ state: "done", text: last });
    expect(parseCodexTurnFinal(lines.slice(0, -1).join("\n"), [MARK])).toEqual({ state: "pending", text: "" });
    expect(parseCodexTurnFinal(log, ["#iamceo_b_ZZZZZZZZZZZZZZZZZZZZZZ"])).toEqual({ state: "pending", text: "" });
    expect(parseCodexTurnFinal(log, [])).toEqual({ state: "none", text: "" });
  });

  test("멈춘 턴·글 없이 끝난 턴은 빈 글이고, 다음 봉투의 답을 앞 턴의 답으로 읽지 않는다", () => {
    expect(read(user(`글 ${MARK}`), said("쓰다 만"), row("event_msg", { type: "turn_aborted" }))).toEqual({ state: "done", text: "" });
    expect(read(user(`글 ${MARK}`), said("앞 글"), call, end(null))).toEqual({ state: "done", text: "" });
    expect(read(user(`글 ${MARK}`), user("다음 #iamceo_b_CCCCCCCCCCCCCCCCCCCCCC"), end("다음 답"))).toEqual({ state: "pending", text: "" });
    // 끝 글 칸이 없는 기록: 도구 호출 앞의 글과 '하는 중' 글은 답이 아니다.
    expect(read(user(`글 ${MARK}`), said("찾아볼게요", "commentary"), call, said("찾았어요"), end())).toEqual({ state: "done", text: "찾았어요" });
    expect(read(user(`글 ${MARK}`), said("찾아볼게요"), call, end())).toEqual({ state: "done", text: "" });
  });

  // early: 넣은 봉투를 저장소가 '받아들임'으로 적기 전에 턴이 끝난다(아주 빠른 턴, 바쁜 Mac). 예전에는 어느 글의 답인지 몰라 답을 버리고 다시 물었다.
  test.each([["", false], [" (봉투를 적기 전에 끝난 턴)", true]] as const)("진짜 실행기: Codex 비서가 글로만 답하면 그 글이 대표에게 가고, 다시 묻는 턴이 붙지 않는다%s", async (_name, early) => {
    let home = "", secretaryId = "", secretaryTurns = 0;
    const id = "01a20fab-29ba-7253-950e-33ad2bc48712", rollout = () => join(home, "codex-home", "sessions", "2026", "11", "24", `rollout-test-${id}.jsonl`);
    const t = await coreSetup({ timings: { secretaryChat: { gatherMs: 0 } }, onTurn: ctx => {
      if (ctx.memberId !== secretaryId) return true;
      // Codex 처럼 자기 기록을 남긴다(가짜 core 는 Codex 기록을 만들지 않는다).
      const file = rollout(), first = !secretaryTurns++;
      mkdirSync(join(file, ".."), { recursive: true });
      const answer = ctx.prompt.includes("안녕하세요") ? "안녕하세요. 무엇을 도와드릴까요?" : null;
      const rows = [...(first ? [row("session_meta", { id, session_id: id, cwd: home, source: "cli", cli_version: "0.172.0" })] : []),
        row("event_msg", { type: "task_started", turn_id: `t${secretaryTurns}` }), user(ctx.prompt), ...(answer ? [said(answer, "final_answer")] : []),
        row("event_msg", { type: "task_complete", turn_id: `t${secretaryTurns}`, last_agent_message: answer })];
      writeFileSync(file, rows.join("\n") + "\n", { flag: "a" });
      return true;
    } });
    try {
      home = t.home;
      await t.orch.startConductor(t.project.id);
      await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli: "codex" });
      secretaryId = t.store.getSecretary(t.project.id)!.id;
      t.core.setScreen(secretaryId, "\n› Ask Codex to do anything\n\n  GPT-6-Luna low · ~/workspace/sample-app\n  ? for shortcuts\n");
      if (early) t.store.lastWrittenRun = () => null;
      const asked = await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요" });
      const answer = await t.waitFor("답 글", () => t.store.listMessages(t.project.id, { limit: 100 }).find(m => m.memberId === secretaryId && !m.mine));
      expect(answer).toMatchObject({ kind: "답변", body: "안녕하세요. 무엇을 도와드릴까요?", replyTo: asked.id });
      await Bun.sleep(200);
      expect(t.core.turns(secretaryId).filter(turn => turn.prompt.includes("보고 보완"))).toEqual([]);
    } finally { await t.close(); }
  });
});
