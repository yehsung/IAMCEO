// 0.3.1 S2(.pumasi/secretary/SPEC-0.3.1.md §3 C2·C3·C4·C6·C8): 비서 대화 논리.
// - C2 모으기(1.8초·최대 6초)·봉투 순서(대표 글이 소식보다 앞)·소식만 있는 턴 멈추고 다시 묶기·request amend·replyTo.
// - C3 판 요약(상한·'앞과 같음')·대화 답 = 턴 끝 글(혼잣말 거름)·request.reply·post 뒤 꼬리 끊기·준비 턴(설정 상수)·팀장용 문장 빼기·Claude 도구 미리 싣기.
// - C4 소식 창(대화 중 10초·자리 비움 120초·급함 3초)·급함 종류·겹침 막기·결재/요청 잇기·T11 비서 턴 오류·T19 「」.
// - C6 이어받기(새 세션·모드를 다시 켬)·같은 CLI 로 돌아오면 옛 세션. C8 비서 모델·effort 저장과 띄울 때 넘기기.
// - 모드가 꺼진 프로젝트(총괄)는 그대로다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 비서의 도구는 운영처럼 Orchestrator.handleAgentTool 로 부른다(턴 상태가 적힌다).
// 시험 글은 지어낸 것이다.
import { describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member } from "../shared/types.ts";
import { textRef } from "../shared/server-text.ts";
import { bracketed, formatRequestAmend } from "../server/delivery-text.ts";
import { DIGEST_ACTIVE_WINDOW_MS, DIGEST_URGENT_MS, DIGEST_WINDOW_MS, digestDue, noteDigest, secretaryBook } from "../server/secretary-book.ts";
import { BOARD_DIGEST_HEAD, boardDigest, gatherDeadline, HANDOVER_HEAD, PREP_TURN_TEXT, SECRETARY_CHAT, secretaryAnswerText } from "../server/secretary-conversation.ts";
import { codexExecutionPreference } from "../server/runner/core.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { projectRules } from "../server/project-rules.ts";
import { providerLaunch } from "../server/runner/providers.ts";
import type { RunnerMember, StartOpts } from "../server/runner/types.ts";
import { ownerSays, secretaryOn, started, until, untilUrgent, withWorker } from "./secretary-fixture.ts";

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
/** agy 훅 기록(run/gemini-events/<비서>.jsonl)에 모델 호출 한 줄을 덧붙인다(기록 스크립트가 쓰는 모양, tests/v031-secretary-state.test.ts 와 같다). */
function preInvocation(t: On, invocation = 0) {
  const dir = join(t.home, "run", "gemini-events");
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  appendFileSync(join(dir, `${t.secretary.id}.jsonl`), JSON.stringify({ v: 1, cli: "gemini", at: Date.now(), event: "PreInvocation", conversationId: "conv-test-1", invocation, markers: [] }) + "\n", { mode: 0o644 });
}
/** [소식] 부분만(판 요약을 빼고). */
const newsPart = (envelope: string) => envelope.slice(envelope.indexOf("[소식]"));
/** 대표 할 일 하나로 소식 창을 열고 지금 닫아 비서에게 [소식] 을 보낸다. */
function newsNow(t: On, title: string) {
  t.store.createTodo({ projectId: t.project.id, title });
  return t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1000);
}

describe("C2 모으기", () => {
  test("gatherDeadline: 마지막 대표 글 + 0.6초, 첫 글부터 최대 6초. 대표 글이 없거나 0초면 모으지 않는다", () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 11, 21, 3, 0, 0) + ms).toISOString();
    const base = Date.parse(at(0));
    const owner = (ms: number, id = `msg_${ms}`) => ({ kind: "user_message" as const, refType: "message" as const, refId: id, wake: true, createdAt: at(ms) });
    expect(gatherDeadline([])).toBeNull();
    expect(gatherDeadline([{ kind: "news", refType: null, refId: null, wake: true, createdAt: at(0) }])).toBeNull();
    expect(gatherDeadline([owner(0)])).toBe(base + 600);
    expect(gatherDeadline([owner(0), owner(300)])).toBe(base + 900);
    // 새 글이 계속 와도 첫 글부터 6초를 넘지 않는다.
    expect(gatherDeadline([owner(0), owner(5_700)])).toBe(base + 6_000);
    expect(gatherDeadline([owner(0)], 0)).toBeNull();
  });

  test("비서가 받는 대표 글: 잇달아 보낸 두 글이 한 봉투로 들어간다(모으는 동안 판정은 gathering)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 400, gatherMaxMs: 3_000 } } });
    const before = textsTo(t, t.secretary.id).length;
    const first = await t.orch.sendUserMessage(t.project.id, { text: "메뉴 페이지도 하나 만들어 줘" });
    await until(() => t.store.pumpVerdict(t.secretary.id)?.code === "gathering", "모으는 중");
    // 검토 engine-5·compat-1: 모으는 동안 대표 글의 답 상태는 사유 없는 queued('비서에게 보내는 중')다. retry_wait 사유면 앱이 '다시 보내는 중'으로 그린다.
    // 대기열 화면의 대기 사유는 retry_wait 그대로다(정체 감시 밖).
    const gathering = t.store.requireMessage(first.id).reply;
    expect(gathering?.state).toBe("queued");
    expect(gathering?.reason).toBeUndefined();
    expect(t.store.deliveryWait(t.store.listPending(t.secretary.id).find(d => d.refId === first.id)!).waitReason).toBe("retry_wait");
    await Bun.sleep(100);
    const second = await t.orch.sendUserMessage(t.project.id, { text: "아 가격은 아메리카노 4500원" });
    await until(() => textsTo(t, t.secretary.id).length > before && t.runner.isBusy(t.secretary.id), "비서가 받음");
    const sent = textsTo(t, t.secretary.id).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`#${first.id}`);
    expect(sent[0]).toContain(`#${second.id}`);
  }, SLOW);

  // 0.3.5: 모으기(1.8초 → 0.6초)와 꼬리 끊기를 운영 값 그대로 함께 본다. 가짜 실행기의 멈춤은 실측(약 0.9초)만큼 늦춘다.
  describe("0.3.5 운영 값의 기다림", () => {
    const live = () => secretaryOn({ timings: { secretaryChat: { gatherMs: SECRETARY_CHAT.gatherMs, gatherMaxMs: SECRETARY_CHAT.gatherMaxMs } } });
    /** 비서의 앞 턴을 끝내 쉬는 중으로 두고, 그 뒤 비서에게 들어간 봉투만 모은다. */
    async function quiet(t: On) {
      await endUntil(t, t.secretary.id, () => !t.runner.isBusy(t.secretary.id) && !t.store.listPending(t.secretary.id).some(d => d.wake), "비서가 쉼");
      const before = textsTo(t, t.secretary.id).length;
      return () => textsTo(t, t.secretary.id).slice(before);
    }

    test("글 하나: 0.6초 뒤에 들어간다(예전 1.8초)", async () => {
      const t = await live(), sent = await quiet(t);
      const at = Date.now(), said = await t.orch.sendUserMessage(t.project.id, { text: "지금 뭐 하고 있어?" });
      await until(() => sent().some(x => x.includes(`#${said.id}`)), "비서가 받음");
      expect(Date.now() - at).toBeGreaterThanOrEqual(550);
      expect(Date.now() - at).toBeLessThan(1_500);
    }, SLOW);

    test("0.3초 사이로 보낸 두 글은 한 봉투로 들어간다", async () => {
      const t = await live(), sent = await quiet(t);
      const first = await t.orch.sendUserMessage(t.project.id, { text: "예약 화면 고쳐 줘" });
      await Bun.sleep(300);
      const second = await t.orch.sendUserMessage(t.project.id, { text: "아 날짜 고르는 쪽만" });
      await until(() => sent().length > 0, "비서가 받음");
      expect(sent()).toHaveLength(1);
      expect(sent()[0]).toContain(`#${first.id}`);
      expect(sent()[0]).toContain(`#${second.id}`);
    }, SLOW);

    test("1.2초 간격으로 이어 쓴 네 글: 한 번 다시 묶은 뒤에는 1.8초 모아, 앞 셋이 버려지거나 마지막 글만 따로 가지 않는다", async () => {
      const t = await live(), sent = await quiet(t);
      t.runner.interrupt = async member => { setTimeout(() => t.runner.end(member.id), 900); };
      const said: string[] = [];
      for (const text of ["예약 화면에서", "날짜 고르는 데가", "하루씩 밀려", "아이폰에서만 그래"]) {
        if (said.length) await Bun.sleep(1_200);
        said.push((await t.orch.sendUserMessage(t.project.id, { text })).id);
      }
      await until(() => sent().some(x => x.includes(`#${said[3]}`)), "마지막 글을 받음");
      expect(sent()).toHaveLength(2);
      for (const id of said) expect(sent()[1]).toContain(`#${id}`);
    }, SLOW);

    test("비서가 막 답한 뒤 온 글: 꼬리를 0.4초에 끊어, 멈춤 0.9초를 더해도 예전(1.9초)보다 먼저 들어간다", async () => {
      const t = await live();
      await quiet(t);
      // 멈춤에 실제로 걸린 시간은 빼고 0.9초로 친다: 부하가 걸리면 가짜 멈춤의 타이머가 늦어 몇 밀리초 차이로 떨어졌다.
      let stopping = 0, stopMs = 0;
      t.runner.interrupt = async member => { const from = Date.now(); stopping++; setTimeout(() => { stopMs += Date.now() - from; t.runner.end(member.id); }, 900); };
      const asked = await t.orch.sendUserMessage(t.project.id, { text: "안녕하세요" });
      await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${asked.id}`)) && t.runner.isBusy(t.secretary.id), "비서가 받음");
      await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요. 무엇을 도와드릴까요?" });
      const at = Date.now(), next = await t.orch.sendUserMessage(t.project.id, { text: "진행 상황 알려 줘" });
      await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "다음 글을 받음", 5_000);
      const waited = Date.now() - at;
      expect(waited).toBeGreaterThanOrEqual(1_200);
      expect(stopping).toBe(1);
      expect(waited - stopMs + 900).toBeLessThan(1_850);
      expect(secretaryMessages(t).filter(m => m.replyTo === asked.id)).toHaveLength(1);
    }, SLOW);
  });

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
    // 검토 engine-10: 턴 시작 활동 줄에는 서버 머리(판 요약·이어받기)를 싣지 않는다(어느 대표 글로 돈 턴인지 보이게).
    await until(() => t.store.listActivity(t.secretary.id, 300).some(a => a.kind === "turn_start" && a.text.includes("둘째 질문이에요")), "턴 시작 활동");
    const starts = t.store.listActivity(t.secretary.id, 300).filter(a => a.kind === "turn_start").map(a => a.text);
    for (const line of starts) expect([line.startsWith(BOARD_DIGEST_HEAD), line.startsWith(HANDOVER_HEAD)]).toEqual([false, false]);
    expect(starts.find(line => line.includes("둘째 질문이에요"))!.startsWith("[대표]")).toBe(true);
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

describe("검토 engine-2·engine-6: 소식 턴 다시 묶기의 경합", () => {
  test("engine-2: 멈춤 RPC 를 기다리는 동안 턴 끝(멈춤 표시로 끝 글을 버림)이 먼저 오고 RPC 가 no_turn 이어도 소식 사본은 대표 글과 함께 들어간다", async () => {
    // 대표 글을 모으는 동안(사본이 아직 줄에 있을 때) 멈춤 RPC 가 실패로 돌아온다(검토 시나리오: 1.8초 모으기).
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 300, gatherMaxMs: 1_000, tailCutMs: 0 } } });
    newsNow(t, "도메인 결제");
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "소식 턴");
    // core 가 소식 답(끝 글)으로 턴을 먼저 끝내고, 멈춤 RPC 는 그 뒤 '멈출 턴 없음'으로 돌아온다.
    t.runner.interrupt = async (m: RunnerMember) => {
      endWith(t, m.id, "도메인 결제 할 일이 생겼어요.");
      await Bun.sleep(40);
      throw new CoreError("no_turn", "no turn to interrupt");
    };
    const said = await t.orch.sendUserMessage(t.project.id, { text: "지금 어디까지 됐어요?" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`)), "대표 글이 들어감");
    const envelope = textsTo(t, t.secretary.id).find(x => x.includes(`#${said.id}`))!;
    expect(envelope).toContain("[소식] 1건");
    expect(envelope).toContain(bracketed("도메인 결제"));
    // 버려진 끝 글은 대표에게 남지 않았다(그래서 소식이 다시 가야 한다).
    expect(secretaryMessages(t).some(m => m.body.includes("도메인 결제 할 일이 생겼어요"))).toBe(false);
  }, SLOW);

  test("engine-6: 멈춤 RPC 를 기다리는 동안 비서의 소식 post 가 서버에 닿으면 사본을 거둬 같은 소식을 다시 넣지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    newsNow(t, "앱 심사 서류");
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "소식 턴");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    t.runner.interrupt = async (m: RunnerMember) => { await gate; setTimeout(() => t.runner.end(m.id), 0); };
    const said = await t.orch.sendUserMessage(t.project.id, { text: "지금 상황은요?" });
    await until(() => t.store.listPending(t.secretary.id).some(d => d.kind === "news"), "소식 사본");
    const copy = t.store.listPending(t.secretary.id).find(d => d.kind === "news")!;
    expect((await tool(t, t.secretary, "post", { kind: "알림", title: "앱 심사 서류 할 일이 생겼어요" })).isError).toBeUndefined();
    release();
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`)), "대표 글이 들어감");
    const envelope = textsTo(t, t.secretary.id).find(x => x.includes(`#${said.id}`))!;
    expect(envelope).not.toContain("[소식]");
    expect(t.store.getDelivery(copy.id)?.status).toBe("failed");
  }, SLOW);

  test("engine-6: 대답 도구가 도는 동안에는 소식 턴을 멈추지 않는다(도구가 끝나 대답했으면 대표 글은 줄 선다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    newsNow(t, "사업자 등록");
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "소식 턴");
    const before = textsTo(t, t.secretary.id).length;
    // post 가 도는 중(PM 깨우기를 기다리는 동안)에 대표 글이 온다.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const original = t.orch.recordPost.bind(t.orch);
    const spy = spyOn(t.orch, "recordPost").mockImplementation(async (member, input) => { const out = await original(member, input); await gate; return out; });
    const posting = tool(t, t.secretary, "post", { kind: "알림", title: "사업자 등록 할 일이 생겼어요" });
    await until(() => secretaryMessages(t).some(m => m.title === "사업자 등록 할 일이 생겼어요"), "글은 만들어짐");
    const said = await t.orch.sendUserMessage(t.project.id, { text: "고마워요" });
    await Bun.sleep(150);
    expect(t.store.listPending(t.secretary.id).some(d => d.kind === "news")).toBe(false);
    expect(textsTo(t, t.secretary.id)).toHaveLength(before);
    release();
    await posting;
    spy.mockRestore();
    await Bun.sleep(100);
    expect(textsTo(t, t.secretary.id)).toHaveLength(before);
    expect(t.store.listPending(t.secretary.id).some(d => d.refId === said.id)).toBe(true);
    expect(activity(t, t.secretary.id).some(x => x.includes("소식만 받은 턴에"))).toBe(false);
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
    expect(record).toMatchObject({ channel: "team", body: "요청 내용 추가: 메뉴 페이지를 새로 만들어 주세요" });
    // 같은 글로 다시 부르면 다시 보내지 않는다. 다른 요청의 근거 글은 받지 않는다.
    expect((await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [extra.id] })).text).toContain("이미 실린 대표 글입니다");
    // PM 이 덧붙임 턴에 request_id 없이 맡겨도 그 요청에 잇는다.
    await endUntil(t, t.pm.id, () => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).at(-1)!.includes(`[비서 요청 덧붙임 #${request.id}]`), "PM 이 덧붙임을 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "라떼 가격 5000원 반영" }, t.store.requireMember(t.pm.id));
    expect(t.orch.ownerRequest(t.project.id, request.id).links).toHaveLength(2);
    // 끝난 지 오래된(재실측 문제 5: 10분 넘은) 요청에는 덧붙이지 않는다(새 요청으로). 10분 안이면 다시 연다(tests/v031-flow-fixes.test.ts).
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "메뉴 페이지 끝", requestId: request.id });
    t.db.query("UPDATE owner_requests SET closed_at = ? WHERE id = ?").run(new Date(Date.now() - 11 * 60_000).toISOString(), request.id);
    const late = await say(t, "아 모카도 넣어 줘");
    const closed = await tool(t, t.secretary, "request", { action: "amend", request_id: request.id, source_message_ids: [late.id] });
    expect(closed).toMatchObject({ isError: true, text: expect.stringContaining("새 요청(create)") });
  }, SLOW);

  test("검토 flows-2: 덧붙임의 reply('네, 전할게요')가 같은 요청의 막힘 소식을 '이미 전함'으로 지우지 않는다(요청 답 글에는 소식 표지 requestId 가 없다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const worker = await withWorker(t);
    const said = await say(t, "메뉴 페이지를 새로 만들어 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.pm.id) && textsTo(t, t.pm.id).some(x => x.includes(request.id)), "PM 이 받음");
    await t.orch.assign(t.project.id, worker.handle, { text: "메뉴 페이지 화면", requestId: request.id }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await until(() => t.runner.isBusy(worker.id) && t.orch.ownerRequest(t.project.id, request.id).stage === "in_progress", "진행");
    const more = await say(t, "그리고 메뉴에 로고도 넣어 줘");
    // 비서가 대표 글을 받아 일하는 동안 팀장이 막힘을 보고한다(급한 소식 항목), 그 뒤 비서가 덧붙임에 답을 단다.
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "막힘", title: "디자인 파일이 없어 멈췄습니다" });
    await Bun.sleep(5);
    const amended = await t.orch.amendOwnerRequest(t.secretary, { requestId: request.id, sourceMessageIds: [more.id], reply: "네, 로고도 같이 전할게요" });
    expect(t.store.requireMessage(amended.replyMessageId!).requestId).toBeUndefined();
    t.orch.flushOwnerDigests(undefined, Date.now() + 5_000);
    t.runner.end(t.secretary.id);
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes("[소식]") && x.includes("디자인 파일이 없어 멈췄습니다")), "막힘 소식이 비서에게 감");
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 대표에게 전한 소식"))).toBe(false);
  }, SLOW);

  test("검토 flows-8: 아무것도 바꾸지 않은 request(이미 넘김·이미 취소·이미 실린 덧붙임)도 reply 는 대표에게 남기고, reply 가 없으면 턴 끝 글로 답하라고 한다", async () => {
    const t = await secretaryOn();
    const said = await say(t, "가격표를 다시 만들어 주세요");
    const created = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id] });
    const id = /^요청 #(rq_\S+) 를/.exec(created.text)![1]!;
    // 같은 대표 글로 다시: 다시 넘기지 않지만 reply 는 남는다.
    const again = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], reply: "네, 이미 PM에게 맡겨 뒀어요." });
    expect(again.text).toContain("다시 넘기지 않았습니다. 대표에게 전했어요");
    expect(secretaryMessages(t).some(m => m.body === "네, 이미 PM에게 맡겨 뒀어요." && m.replyTo === said.id)).toBe(true);
    // reply 없이 부르면 턴 끝 글로 답하라고 한다.
    expect((await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id] })).text).toContain("턴 끝 글이 대표에게 갑니다");
    // 이미 실린 덧붙임.
    const amend = await tool(t, t.secretary, "request", { action: "amend", request_id: id, source_message_ids: [said.id], reply: "그 말씀은 이미 전해 뒀어요." });
    expect(amend.text).toContain("다시 보내지 않았습니다. 대표에게 전했어요");
    expect(secretaryMessages(t).some(m => m.body === "그 말씀은 이미 전해 뒀어요.")).toBe(true);
    // 이미 취소한 요청.
    const stop = await say(t, "가격표 건은 취소해 주세요");
    await tool(t, t.secretary, "request", { action: "cancel", request_id: id, source_message_ids: [stop.id] });
    const twice = await say(t, "가격표 건 취소한 거 맞죠? 취소해 주세요");
    const cancelled = await tool(t, t.secretary, "request", { action: "cancel", request_id: id, source_message_ids: [twice.id], reply: "네, 취소돼 있어요." });
    expect(cancelled.text).toContain("이미 취소한 요청입니다. 대표에게 전했어요");
    const answer = secretaryMessages(t).find(m => m.body === "네, 취소돼 있어요.")!;
    expect(answer.replyTo).toBe(twice.id);
    // 답한 턴이라 끝 글은 대표에게 남지 않는다(보고 보완도 묻지 않는다).
    const count = secretaryMessages(t).length;
    endWith(t, t.secretary.id, "취소돼 있다고 말씀드렸어요.");
    await until(() => t.store.requireMessage(twice.id).reply?.state === "replied", "답함");
    expect(secretaryMessages(t)).toHaveLength(count);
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
    // 검토 뒤(talk-12): 날짜·요일까지('12-21(월) 14:00 기준').
    expect(digest.text.split("\n")[0]).toMatch(new RegExp(`^\\[판 요약 · 서버가 붙임, 대표 말 아님\\] \\d\\d-\\d\\d\\([일월화수목금토]\\) \\d\\d:\\d\\d 기준$`));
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
    const said = await say(t, "정산 화면 고쳐 주세요");
    await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    const digest = boardDigest(t.store, t.secretary);
    expect(digest.text.length).toBeLessThanOrEqual(1_200);
    // 0.3.2 점검: 결재에 밀려 요청 묶음이 빠져도 진행 중인 요청이 있다는 것은 알린다.
    expect(digest.text).toContain("요청 진행 1(내용은 board)");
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
    // 검토 engine-4: 압축(같은 세션·같은 세대) 뒤에는 판이 그대로여도 판 요약을 다 싣는다(앞 요약은 압축 요약 속에 흐려졌다).
    // Claude 가 쉬는 동안 스스로 한 압축(활동 claude_idle_compacted)과 서버가 넣은 압축(afterCompacted) 모두.
    t.runner.end(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "쉬는 중");
    t.runner.cb({ type: "activity", memberId: t.secretary.id, kind: "system", notice: true, text: textRef("activity.claude_idle_compacted") });
    await until(() => activity(t, t.secretary.id).some(x => x.includes("스스로 대화를 압축했습니다")), "압축 활동");
    const third = await say(t, "지금 상황은요?");
    const afterCompact = textsTo(t, t.secretary.id).find(x => x.includes(`#${third.id}`))!;
    expect(afterCompact.split("\n")[0]).not.toMatch(/앞과 같음$/);
    expect(afterCompact).toContain("열린 결재·요청 없음.");
    const fourth = await say(t, "알겠어요");
    expect(textsTo(t, t.secretary.id).find(x => x.includes(`#${fourth.id}`))!.split("\n")[0]).toMatch(/기준: 앞과 같음$/);
  }, SLOW);
});

describe("C3 대화 답 = 턴 끝 글", () => {
  test("post 없이 끝난 턴의 끝 글이 비서 답(kind 답변, replyTo, 내부 번호 지움). 혼잣말뿐이면 활동에만", async () => {
    const t = await secretaryOn();
    const said = await say(t, "지금 몇 명 일해요?");
    endWith(t, t.secretary.id, "  지금 2명 일하고 있어요. (#msg_abcdefgh1234)  ");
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

  test("혼잣말 거름(검토 engine-8): 도구 결과를 설명하는 줄만 거르고, 해요체 답은 남긴다. 혼잣말 줄과 답 줄이 섞이면 답 줄만", () => {
    // 대표에게 하는 해요체 답('말씀드린 대로 PM에게 전했어요')은 혼잣말이 아니다.
    expect(secretaryAnswerText("대표님께 말씀드린 대로 PM에게 전했어요.")).toBe("대표님께 말씀드린 대로 PM에게 전했어요.");
    // 도구 결과 설명은 동사가 무엇이든('답변했'·'올렸'·'인사했') 거른다.
    for (const line of ["대표님에게 답변했습니다.", "대표님께 결재 카드를 올렸습니다", "이미 대표님께 PM 완료 소식을 전했습니다.", "대표에게 인사했습니다"]) expect(secretaryAnswerText(line)).toBeNull();
    // 첫 줄 혼잣말 + 둘째 줄 답이면 답 줄만 대표에게 간다.
    expect(secretaryAnswerText("대표님께 답을 남겼습니다.\n결제 화면 고치는 중이에요.")).toBe("결제 화면 고치는 중이에요.");
  });

  test("post 로 답한 턴의 끝 글은 버린다. request(reply 없음) 뒤 끝 글이 답이면 '넘겼습니다' 글 없이 그 답이 요청의 답 글", async () => {
    const t = await secretaryOn();
    await say(t, "안녕");
    expect((await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요" })).text).toBe("대표에게 전했어요. 할 말이 없으면 '네' 한 마디로 끝내세요");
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

  test("request.reply: 같은 거래에서 비서 글(답변·replyTo)을 남기고 요청의 답 글로 잇는다(그 글의 requestId 는 없다: 소식 표지). 그 뒤 끝 글은 버린다", async () => {
    const t = await secretaryOn();
    const said = await say(t, "로고 색 바꿔 주세요 #rq_bogus1234567");
    const result = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "로고 색", reply: "네, PM에게 맡겼어요. (요청 #rq_abcdefgh1234)" });
    expect(result.text).toMatch(/\. 대표에게 전했어요\. 할 말이 없으면 '네' 한 마디로 끝내세요\. 결과는 \[소식\]으로 옵니다$/);
    const id = /^요청 #(rq_\S+) 를/.exec(result.text)![1]!;
    const reply = secretaryMessages(t).at(-1)!;
    expect(reply).toMatchObject({ kind: "답변", body: "네, PM에게 맡겼어요.", replyTo: said.id });
    expect(reply.requestId).toBeUndefined();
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

describe("검토 engine-7·engine-9·flows-6: 결재 카드·소식 post 와 대표 질문의 답", () => {
  /** 비서가 앞 턴을 하는 동안 소식과 대표 글이 줄 서고, 그 턴이 끝나면 한 봉투로 들어간다. */
  async function newsWithOwner(t: On, text: string, news: () => void) {
    await say(t, "안녕하세요");
    news();
    t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const asked = await t.orch.sendUserMessage(t.project.id, { text });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(`#${asked.id}`) && x.includes("[소식]")), "대표 글 + 소식 봉투");
    return asked;
  }

  test("engine-7: 결재 카드 post 만 한 턴의 끝 글은 대표 질문의 답으로 남는다. 답 글이 이미 있는 턴의 끝 글은 활동에만 남긴다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const worker = await withWorker(t);
    let decisionId = "";
    const asked = await newsWithOwner(t, "지금 어때요?", () => {
      void t.orch.registerAsk(t.store.requireMember(worker.id), { title: "로고 색", options: [{ k: "a", label: "초록" }, { k: "b", label: "파랑" }], rec: "a" }).then(r => { decisionId = r.decision.id; });
    });
    await until(() => !!decisionId, "결재");
    await tool(t, t.secretary, "post", { kind: "알림", title: "로고 색을 정해 주셔야 해요", decision_id: decisionId });
    endWith(t, t.secretary.id, "PM이 결제 화면을 고치는 중이에요.");
    await until(() => secretaryMessages(t).some(m => m.body === "PM이 결제 화면을 고치는 중이에요."), "끝 글 답");
    expect(secretaryMessages(t).find(m => m.body === "PM이 결제 화면을 고치는 중이에요.")).toMatchObject({ kind: "답변", replyTo: asked.id });
    // 같은 말이면(앞 post 에 다 들어 있으면) 다시 남기지 않는다.
    const again = await say(t, "결재 뭐였죠?");
    await tool(t, t.secretary, "post", { kind: "알림", title: "로고 색을 정해 주셔야 해요. 초록을 추천해요", decision_id: decisionId });
    let count = secretaryMessages(t).length;
    endWith(t, t.secretary.id, "로고 색을 정해 주셔야 해요.");
    await until(() => activity(t, t.secretary.id).some(x => x.includes("이미 대표에게 답해 턴 끝 글은 남기지 않았습니다: 로고 색을")), "같은 말 활동");
    expect(secretaryMessages(t)).toHaveLength(count);
    void again;
    // 답 글(진행 post)이 있는 턴의 끝 글은 예전처럼 대표에게 남기지 않고, 흔적은 활동에 남긴다.
    await say(t, "고마워요");
    await tool(t, t.secretary, "post", { kind: "진행", title: "네, 언제든 말씀하세요" });
    count = secretaryMessages(t).length;
    endWith(t, t.secretary.id, "인사에 답하고 끝냈습니다.");
    await until(() => activity(t, t.secretary.id).some(x => x.includes("턴 끝 글은 남기지 않았습니다: 인사에 답하고 끝냈습니다.")), "버린 끝 글 활동");
    expect(secretaryMessages(t)).toHaveLength(count);
  }, SLOW);

  test("engine-9·flows-6: 요청 카드는 소식 post 가 아니라 그 턴의 답 글(턴 끝 답) 아래에 붙는다. request 를 소식 post 앞에 불러도 같다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    // 소식 post 먼저, 그다음 request(reply 없음), 끝 글 답.
    const first = await newsWithOwner(t, "메뉴 페이지 하나 만들어 줘", () => { t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" }); });
    await tool(t, t.secretary, "post", { kind: "알림", title: "도메인 결제 할 일이 생겼어요" });
    const created = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [first.id] });
    const id = /^요청 #(rq_\S+) 를/.exec(created.text)![1]!;
    endWith(t, t.secretary.id, "메뉴 페이지는 PM에게 맡겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "메뉴 페이지는 PM에게 맡겼어요."), "끝 글 답");
    expect(t.orch.ownerRequest(t.project.id, id).replyMessageId).toBe(secretaryMessages(t).find(m => m.body === "메뉴 페이지는 PM에게 맡겼어요.")!.id);
    // request 먼저, 소식 post 나중.
    const second = await newsWithOwner(t, "가격표도 만들어 줘", () => { t.store.createTodo({ projectId: t.project.id, title: "사업자 등록" }); });
    const made = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [second.id] });
    const other = /^요청 #(rq_\S+) 를/.exec(made.text)![1]!;
    await tool(t, t.secretary, "post", { kind: "알림", title: "사업자 등록 할 일이 생겼어요" });
    expect(t.orch.ownerRequest(t.project.id, other).replyMessageId ?? null).toBeNull();
    endWith(t, t.secretary.id, "가격표도 PM에게 맡겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "가격표도 PM에게 맡겼어요."), "끝 글 답");
    expect(t.orch.ownerRequest(t.project.id, other).replyMessageId).toBe(secretaryMessages(t).find(m => m.body === "가격표도 PM에게 맡겼어요.")!.id);
  }, SLOW);

  test("검토 srv-2: 결재 카드 post 뒤(대표 글엔 아직 답 전) 새 대표 글이 와도 기본 tailCutMs(1초)에 끊지 않고 턴 끝 답을 남긴다", async () => {
    // 기본 tailCutMs·tailModelMs 그대로(engine-7 시험은 tailCutMs 0 이라 이 경우를 보지 않는다).
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0 } } });
    const worker = await withWorker(t);
    let decisionId = "";
    const asked = await newsWithOwner(t, "지금 어때요?", () => {
      void t.orch.registerAsk(t.store.requireMember(worker.id), { title: "로고 색", options: [{ k: "a", label: "초록" }, { k: "b", label: "파랑" }], rec: "a" }).then(r => { decisionId = r.decision.id; });
    });
    await until(() => !!decisionId, "결재");
    await tool(t, t.secretary, "post", { kind: "알림", title: "로고 색을 정해 주셔야 해요", decision_id: decisionId });
    // 3차 실측 N7: 기다리는 글이 없어도(꼬리 끊기 tailCutIdle) 대표 글에 아직 답하지 않은 턴은 끊지 않는다.
    await Bun.sleep(1_200);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    const more = await t.orch.sendUserMessage(t.project.id, { text: "아 그리고 결제 화면은?" });
    await Bun.sleep(1_600);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(false);
    endWith(t, t.secretary.id, "PM이 결제 화면을 고치는 중이에요.");
    await until(() => secretaryMessages(t).some(m => m.body === "PM이 결제 화면을 고치는 중이에요."), "끝 글 답");
    expect(secretaryMessages(t).find(m => m.body === "PM이 결제 화면을 고치는 중이에요.")).toMatchObject({ kind: "답변", replyTo: asked.id });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${more.id}`)), "다음 대표 글은 턴 뒤에 들어감");
  }, SLOW);
});

describe("C3 post 뒤 꼬리 끊기", () => {
  test("답한 뒤 tailCutMs 넘게 도구 호출이 없고 새 대표 글이 기다리면 그 턴을 멈추고 기다리던 글을 넣는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 150, tailModelMs: 150 } } });
    await say(t, "안녕하세요");
    await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요. 무엇을 도와드릴까요?" });
    const next = await t.orch.sendUserMessage(t.project.id, { text: "진행 상황 알려 줘" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "기다리던 글이 들어감", 5_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(true);
  }, SLOW);

  test("검토 engine-1: request.reply 로 답했고 모델 호출 신호가 없으면(훅 기록 없음·Claude) 기다리는 것이 소식뿐일 때 마지막 도구 뒤 tailModelMs 까지는 끊지 않는다(다음 도구를 준비하는 왕복)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 900 } } });
    const said = await say(t, "README 맨 아래에 한 줄 추가해 주세요");
    await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "README 한 줄", reply: "네, PM에게 맡겼어요." });
    newsNow(t, "사업자 등록");
    await Bun.sleep(400);
    expect(textsTo(t, t.secretary.id).some(x => x.includes("[소식]"))).toBe(false);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes("[소식]")), "모델 왕복 창 뒤 끊고 넣음", 5_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(true);
  }, SLOW);

  test("3차 실측 N4: request.reply 로 답한 턴이라도 대표 글이 기다리면 모델 왕복 창 없이 tailCutMs 에 끊는다(대표 글이 rule 보다 먼저)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 5_000, geminiHookPollMs: 20 } } });
    const said = await say(t, "README 맨 아래에 한 줄 추가해 주세요");
    preInvocation(t, 0);
    await Bun.sleep(40);
    await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "README 한 줄", reply: "네, PM에게 맡겼어요." });
    // 도구 결과 뒤 새 모델 호출이 시작됐어도(창 5초) 대표 글이 기다리면 곧 끊는다.
    preInvocation(t, 1);
    const startedAt = Date.now();
    const next = await t.orch.sendUserMessage(t.project.id, { text: "그거 얼마나 걸려?" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "창 없이 끊고 넣음", 3_000);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(true);
    // 끊은 턴은 대표 칸에 아무것도 더 남기지 않는다('맡겼어요' 하나뿐).
    expect(secretaryMessages(t).filter(m => m.replyTo === said.id).map(m => m.body)).toEqual(["네, PM에게 맡겼어요."]);
  }, SLOW);

  test("검토 engine-1: Gemini 가 request.reply 뒤 새 모델 호출을 시작했으면 끊지 않아 그 호출이 부른 rule(decision)이 남는다. 새 호출이 없으면 tailCutMs 에 끊는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 900, geminiHookPollMs: 20 } } });
    const said = await say(t, "사이트 손봐줘, 이번엔 오류만");
    preInvocation(t, 0);
    await Bun.sleep(80);
    const created = await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "사이트 오류 고치기", reply: "네, PM에게 맡겼어요." });
    const id = /^요청 #(rq_\S+) 를/.exec(created.text)![1]!;
    // 도구 결과를 받은 모델이 다음 호출(그 요청 id 로 rule)을 만드는 중이다. 그 사이 소식이 줄 선다(대표 글이 아니라 창을 지킨다, N4).
    preInvocation(t, 1);
    newsNow(t, "도메인 결제");
    await Bun.sleep(450);
    expect(textsTo(t, t.secretary.id).some(x => x.includes("[소식]"))).toBe(false);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    const ruled = await tool(t, t.secretary, "rule", { action: "add", kind: "decision", text: "이번 사이트 손보기는 오류만 고친다", request_id: id, source_message_id: said.id });
    expect(ruled.isError).toBeUndefined();
    expect(projectRules(t.store).list(t.project.id)).toEqual([expect.objectContaining({ kind: "decision", requestId: id })]);
    // 그 뒤 새 모델 호출이 없으면 tailCutMs 에 끊고 기다리던 소식을 넣는다.
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes("[소식]")), "끊고 넣음", 3_000);
  }, SLOW);

  test("3차 실측 N7: 답한 턴은 기다리는 글이 없어도 끊는다(훅 기록이 없으면 마지막 도구 뒤 모델 왕복 창 뒤, 검토 r4-2). 끊은 턴의 끝 글은 대표 칸에 남지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 600 } } });
    const hello = await say(t, "안녕하세요");
    await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요. 무엇을 도와드릴까요?", choices: ["진행 상황", "새 일 맡기기"] });
    await until(() => !t.runner.isBusy(t.secretary.id), "post 턴 끊김", 3_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("마무리를 기다리지 않고 멈췄습니다"))).toBe(true);
    expect(secretaryMessages(t).filter(m => m.replyTo === hello.id)).toHaveLength(1);
    // request.reply 턴: 창(600ms) 안에서는 끊지 않고, 지나면 끊는다.
    const said = await say(t, "README 맨 아래에 한 줄 추가해 주세요");
    const startedAt = Date.now();
    await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "README 한 줄", reply: "네, PM에게 맡겼어요." });
    await Bun.sleep(300);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    await until(() => !t.runner.isBusy(t.secretary.id), "request.reply 턴 끊김", 3_000);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(550);
    expect(secretaryMessages(t).filter(m => m.replyTo === said.id).map(m => m.body)).toEqual(["네, PM에게 맡겼어요."]);
    // 끊긴 턴들은 보고 보완을 묻지 않는다.
    expect(textsTo(t, t.secretary.id).some(x => x.includes("보고 보완"))).toBe(false);
  }, SLOW);

  test("3차 실측 N7: 답한 뒤 다른 도구를 부른 턴은 기다리는 글이 없으면 모델 왕복 창 뒤에 끊는다(답 뒤 확인·덧붙임을 1초에 끊지 않는다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 700 } } });
    await say(t, "지금 진행중인거 있어?");
    await tool(t, t.secretary, "post", { kind: "진행", title: "잠깐 확인해 볼게요" });
    const board = await tool(t, t.secretary, "board", {});
    expect(board.isError).toBeUndefined();
    await Bun.sleep(350);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    await until(() => !t.runner.isBusy(t.secretary.id), "창 뒤 끊김", 3_000);
  }, SLOW);

  test("3차 실측 N7: 함께 온 소식을 아직 전하지 않은 턴은 기다리는 글이 없어도 끊지 않는다(끝 글이 그 소식, talk-8)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 100 } } });
    // 대표 글 + 소식 봉투에서 request.reply 로 대표에게만 답했다: 끝 글이 그 소식이다(talk-8).
    // 비서가 앞 턴을 하는 동안 소식과 대표 글이 줄 서고, 그 턴이 끝나면 한 봉투로 들어간다.
    await say(t, "안녕하세요");
    t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" });
    t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "메뉴 페이지 만들어 줘" });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`) && x.includes("[소식]")), "대표 글 + 소식 봉투");
    await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], reply: "네, PM에게 맡겼어요." });
    await Bun.sleep(500);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    endWith(t, t.secretary.id, "그리고 도메인 결제 할 일이 생겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "그리고 도메인 결제 할 일이 생겼어요."), "소식 끝 글");
  }, SLOW);

  test("검토 r4-1: 소식이 둘인 턴은 첫 소식 post 뒤 기다리는 글이 없어도 끊지 않는다(둘째 소식이 사라졌다). 둘 다 전하면 끊는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 100 } } });
    await say(t, "안녕하세요");
    // 비서가 앞 턴을 하는 동안 소식 둘과 대표 글이 줄 서고, 그 턴이 끝나면 한 봉투로 들어간다(실측 bench-A r3 Q7: 진행 + 완료 + 완료).
    t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" });
    t.store.createTodo({ projectId: t.project.id, title: "사업자 등록" });
    t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "지금 진행중인거 있어?" });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`) && x.includes("[소식] 2건")), "대표 글 + 소식 둘 봉투");
    await tool(t, t.secretary, "post", { kind: "진행", title: "지금 진행 중인 일은 없어요" });
    await tool(t, t.secretary, "post", { kind: "알림", title: "도메인 결제 할 일이 생겼어요" });
    // 둘째 소식을 만드는 모델 호출이 길어도(창 100ms 를 넘어도) 끊지 않는다.
    await Bun.sleep(600);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    expect(activity(t, t.secretary.id).some(x => x.includes("마무리를 기다리지 않고 멈췄습니다"))).toBe(false);
    await tool(t, t.secretary, "post", { kind: "알림", title: "사업자 등록 할 일도 생겼어요" });
    await until(() => !t.runner.isBusy(t.secretary.id), "둘 다 전한 뒤 끊김", 3_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("마무리를 기다리지 않고 멈췄습니다"))).toBe(true);
    expect(secretaryMessages(t).filter(m => m.kind === "알림").map(m => m.title)).toEqual(["도메인 결제 할 일이 생겼어요", "사업자 등록 할 일도 생겼어요"]);
  }, SLOW);

  test("검토 r4-1: 소식 둘 가운데 하나만 post 한 턴의 끝 글은 남은 소식으로 대표에게 남긴다(예전에는 버렸다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 100 } } });
    await say(t, "안녕하세요");
    t.store.createTodo({ projectId: t.project.id, title: "도메인 결제" });
    t.store.createTodo({ projectId: t.project.id, title: "사업자 등록" });
    t.orch.flushOwnerDigests(undefined, Date.now() + DIGEST_WINDOW_MS + 1_000);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "지금 진행중인거 있어?" });
    t.runner.end(t.secretary.id);
    await until(() => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes(`#${said.id}`) && x.includes("[소식] 2건")), "대표 글 + 소식 둘 봉투");
    await tool(t, t.secretary, "post", { kind: "진행", title: "지금 진행 중인 일은 없어요" });
    await tool(t, t.secretary, "post", { kind: "알림", title: "도메인 결제 할 일이 생겼어요" });
    endWith(t, t.secretary.id, "사업자 등록 할 일도 생겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "사업자 등록 할 일도 생겼어요."), "남은 소식 끝 글");
  }, SLOW);

  test("검토 r4-2: 기다리는 글이 없으면 post 로 답한 턴도 답 뒤 새 모델 호출의 왕복 창을 지킨다(그 호출이 부른 board 가 같은 턴에 돈다). 새 호출이 없으면 tailCutMs 에 끊는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 900, geminiHookPollMs: 20 } } });
    await say(t, "지금 진행중인거 있어?");
    preInvocation(t, 0);
    await Bun.sleep(60);
    await tool(t, t.secretary, "post", { kind: "진행", title: "잠깐 확인해 볼게요" });
    // agy 가 다음 도구(board)를 만들려고 모델을 다시 부른다(실측 3초 넘게 걸린다). 그 사이 1초 끊기는 없다.
    preInvocation(t, 1);
    await Bun.sleep(500);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    expect((await tool(t, t.secretary, "board", {})).isError).toBeUndefined();
    await until(() => !t.runner.isBusy(t.secretary.id), "창 뒤 끊김", 3_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("마무리를 기다리지 않고 멈췄습니다"))).toBe(true);
    // 답 뒤 새 모델 호출이 보이지 않으면(앞 호출뿐) 창 없이 tailCutMs 에 끊는다.
    await say(t, "고마워요");
    preInvocation(t, 2);
    await Bun.sleep(60);
    const startedAt = Date.now();
    await tool(t, t.secretary, "post", { kind: "진행", title: "네, 언제든 불러 주세요" });
    await until(() => !t.runner.isBusy(t.secretary.id), "tailCutMs 끊김", 3_000);
    expect(Date.now() - startedAt).toBeLessThan(800);
  }, SLOW);

  test("0.5.0: 답한 뒤 대답 도구가 거절되면 고쳐 부를 때까지 모델 왕복 창보다 오래 기다린다. 거절 글은 이미 답했다고 알리고, 고쳐 부르면 예전 창으로 끊는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 200, tailFixMs: 5_000 } } });
    const said = await say(t, "소개 글 고쳐 줘. 앞으로 문서는 존댓말로 써");
    const source_message_id = said.id;
    const early = await tool(t, t.secretary, "rule", { action: "add", kind: "없는 종류", text: "문서는 존댓말로", source_message_id });
    expect(early.isError).toBe(true);
    expect(early.text).not.toContain("이미 답했습니다");
    await tool(t, t.secretary, "request", { action: "create", source_message_ids: [said.id], note: "소개 글", reply: "네, 맡겼고 존댓말로 쓰라고 적어 둘게요." });
    const late = await tool(t, t.secretary, "rule", { action: "add", kind: "없는 종류", text: "문서는 존댓말로", source_message_id });
    expect(late.text).toContain("대표에게는 이미 답했습니다");
    await Bun.sleep(700);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    expect((await tool(t, t.secretary, "rule", { action: "add", kind: "rule", text: "문서는 존댓말로", source_message_id })).isError).toBeUndefined();
    await until(() => !t.runner.isBusy(t.secretary.id), "고쳐 부른 뒤 끊김", 3_000);
  }, SLOW);

  test("검토 r4-5: Claude 비서는 기다리는 글이 없으면 답한 턴을 끊지 않는다(멈출 때마다 중단 기록이 남는다). 대표 글이 기다리면 예전처럼 끊는다", async () => {
    const base = await started({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 100 } } });
    await base.orch.setSecretaryMode(base.project.id, { enabled: true, cli: "claude" });
    const secretary = base.store.getSecretary(base.project.id)!;
    expect(secretary.cli).toBe("claude");
    await until(() => base.store.getAppliedConfig(base.pm.id)?.roleMode === "pm" && !base.runner.isBusy(base.pm.id), "PM 다시 열기");
    await until(() => base.store.listPending(secretary.id).every(d => !d.wake), "대기열 비움");
    const t = { ...base, secretary };
    await say(t, "안녕하세요");
    await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요. 무엇을 도와드릴까요?" });
    await Bun.sleep(600);
    expect(t.runner.isBusy(t.secretary.id)).toBe(true);
    expect(activity(t, t.secretary.id).some(x => x.includes("마무리를 기다리지 않고 멈췄습니다"))).toBe(false);
    const next = await t.orch.sendUserMessage(t.project.id, { text: "진행 상황 알려 줘" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "기다리던 글이 들어감", 5_000);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(true);
  }, SLOW);

  test("재실측 문제 11: post 로 답한 턴은 새 모델 호출이 시작됐어도 모델 왕복 창 없이 tailCutMs 에 끊는다(agy 는 post 0.05초 뒤 다음 호출을 시작한다)", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, tailModelMs: 5_000, geminiHookPollMs: 20 } } });
    await say(t, "안녕하세요");
    preInvocation(t, 0);
    await Bun.sleep(40);
    await tool(t, t.secretary, "post", { kind: "진행", title: "안녕하세요. 무엇을 도와드릴까요?" });
    preInvocation(t, 1);
    const startedAt = Date.now();
    const next = await t.orch.sendUserMessage(t.project.id, { text: "진행 상황 알려 줘" });
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes(`#${next.id}`)), "창 없이 끊고 넣음", 3_000);
    expect(Date.now() - startedAt).toBeLessThan(2_500);
    expect(activity(t, t.secretary.id).some(x => x.includes("이미 답한 턴의 꼬리를 멈추고"))).toBe(true);
  }, SLOW);

  test("아직 답하지 않은 턴은 끊지 않는다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 100, restartNewsTurn: false, restartOwnerTurn: false } } });
    // 재실측 문제 8: 대답 전 대표 글 턴 다시 묶기(restartOwnerTurn)는 따로 시험한다(tests/v031-engine2.test.ts). 여기서는 꼬리 끊기만 본다.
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
    // 0.5.0: 비서는 명령 실행과 파일 고치기 도구 없이 뜬다. 다른 직원의 인자는 그대로다.
    const off = (extra: Partial<RunnerMember>) => { const { argv } = providerLaunch(member(extra), opts, { claudeBin: "/bin/echo" }), at = argv.indexOf("--disallowedTools"); return at < 0 ? null : argv[at + 1]!.split(","); };
    expect(off({})).toEqual(expect.arrayContaining(["Bash", "Edit", "Write", "Agent", "CronCreate"]));
    expect(off({})).not.toContain("Read");
    for (const kind of ["worker", "conductor"] as const) expect(off({ kind })).toBeNull();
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
    const later = Date.now() + 6 * 60_000;
    expect(digestDue(t.store, t.project.id, false, later)).toBe(later + DIGEST_WINDOW_MS);
  }, SLOW);

  test("급함: PM 의 완료 알림(요청 없어도)·결재 단 알림은 3초 창, 그 밖의 알림은 모아 둔다(0.3.4). 닫는 때에 맞춘 타이머가 보낸다", async () => {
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
    await until(() => textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "급한 소식", 8_000);
    const news = textsTo(t, t.secretary.id).find(x => x.includes("[소식] 1건"))!;
    expect(news).toContain("PM 알림(완료): 「대표 직접 일 끝났습니다」");
    expect(news).not.toContain("디자인 시안");
    expect(news).not.toContain("\\'");
  }, SLOW);

  test("결재 소식에 내용·추천 까닭·메모가 필요한 선택지, 소식 한 건의 결재는 비서 답 글에 서버가 decision_id 를 잇는다", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const { decision } = await t.orch.registerAsk(t.store.requireMember(worker.id), { title: "로고 색", detail: "초록과 파랑 가운데 고릅니다. 대표님만 아시는 가게 색이 있으면 메모로",
      options: [{ k: "a", label: "초록", desc: "가게 간판과 같음" }, { k: "b", label: "메모에 적은 색", needsNote: true }], rec: "a" });
    await untilUrgent(t, () => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건")), "결재 소식");
    const news = textsTo(t, t.secretary.id).find(x => x.includes("[소식] 1건"))!;
    expect(news).toContain(`결재 #${decision.id} 「로고 색」 — 「결제 연동」 선택지: a 「초록」(추천: 「가게 간판과 같음」), b 「메모에 적은 색」 메모가 필요한 선택지: b 내용: 「초록과 파랑 가운데 고릅니다. 대표님만 아시는 가게 색이 있으면 메모로」`);
    endWith(t, t.secretary.id, "로고 색을 정해 주셔야 해요. 초록을 추천해요.");
    await until(() => secretaryMessages(t).length > 0, "비서 글");
    // 3차 실측 N8: 대표 글 없이 소식만 받은 턴의 끝 글은 '답변'이 아니라 '알림'(replyTo 없음).
    expect(secretaryMessages(t).at(-1)).toMatchObject({ kind: "알림", decisionId: decision.id });
    expect(secretaryMessages(t).at(-1)!.replyTo).toBeUndefined();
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
    await untilUrgent(t, () => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식] 1건") && x.includes(request.id)), "끝 소식");
    endWith(t, t.secretary.id, "끝났어요. 환불 버튼을 넣었어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "끝났어요. 환불 버튼을 넣었어요."), "비서 글");
    const answer = secretaryMessages(t).find(m => m.body === "끝났어요. 환불 버튼을 넣었어요.")!;
    expect(answer).toMatchObject({ requestId: request.id });
    // 검토 compat-3: 요청 끝 소식을 턴 끝 글로 전하면 그 글은 '완료'라 iPhone 완료 푸시가 난다(PM 의 완료 글은 팀 소식이라 푸시가 없다).
    expect(answer.kind).toBe("완료");
    // 0.3.4: 비서 글은 2분씩 묶지 않고 글마다 바로 한 번 알린다.
    expect(t.push.listEvents().filter(e => e.kind === "report_complete").map(e => (e.target as { messageId?: string }).messageId)).toEqual([answer.id]);
  }, SLOW);

  test("검토 compat-3: 요청 막힘 소식을 턴 끝 글로 전하면 '막힘'(막힘 푸시), 소식이 없는 대답은 '답변' 그대로", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { gatherMs: 0, tailCutMs: 0 } } });
    const said = await say(t, "로그인 화면 고쳐 주세요");
    const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    endWith(t, t.secretary.id, "네, 맡겼어요.");
    await until(() => secretaryMessages(t).some(m => m.body === "네, 맡겼어요."), "답");
    expect(secretaryMessages(t).find(m => m.body === "네, 맡겼어요.")!.kind).toBe("답변");
    await until(() => t.runner.isBusy(t.pm.id), "PM 받음");
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "막힘", title: "로그인 서버 열쇠가 없어 멈췄습니다", requestId: request.id });
    await untilUrgent(t, () => t.runner.isBusy(t.secretary.id) && textsTo(t, t.secretary.id).some(x => x.includes("[소식]") && x.includes("열쇠가 없어")), "막힘 소식");
    endWith(t, t.secretary.id, "로그인 서버 열쇠가 없어 멈췄어요. 열쇠를 주시면 이어 갈게요.");
    await until(() => secretaryMessages(t).some(m => m.body.startsWith("로그인 서버 열쇠가 없어")), "막힘 답");
    const blocked = secretaryMessages(t).find(m => m.body.startsWith("로그인 서버 열쇠가 없어"))!;
    expect(blocked.kind).toBe("막힘");
    expect(t.push.listEvents().some(e => e.kind === "report_blocked" && (e.target as { messageId?: string }).messageId === blocked.id)).toBe(true);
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

describe("T11 비서 턴 오류: 쓸 수 없는 모델", () => {
  test("계정이 그 모델을 못 쓰면 다시 보내라고 하지 않고 모델을 바꾸라고 한다", async () => {
    const t = await secretaryOn(), error = "The 'gpt-6' model is not supported when using Codex with a ChatGPT account.";
    await say(t, "안녕하세요");
    const sent = textsTo(t, t.secretary.id).length;
    endWith(t, t.secretary.id, error, true);
    await until(() => textsTo(t, t.secretary.id).length > sent && t.runner.isBusy(t.secretary.id), "한 번 다시 넣음");
    endWith(t, t.secretary.id, error, true);
    await until(() => messages(t).some(m => m.textCode === "chat.secretary_model_refused"), "모델 안내");
    expect(messages(t).some(m => m.textCode === "chat.secretary_turn_failed")).toBe(false);
    expect(messages(t).some(m => m.body.includes("gpt-6"))).toBe(false);
  }, SLOW);
});

describe("T11 비서 턴 오류: 로그인(인증) 오류", () => {
  test("검토 engine-3: Gemini 비서의 인증 오류는 다시 넣지 않고 0.3.0 처럼 오류 글(로그인 단서)을 대표 칸에 남기고 오류 상태로 둔다", async () => {
    const t = await secretaryOn();
    expect(t.store.requireMember(t.secretary.id).cli).toBe("gemini");
    const said = await say(t, "지금 상황 알려 줘");
    const sent = textsTo(t, t.secretary.id).length;
    endWith(t, t.secretary.id, "API Error: UNAUTHENTICATED (401) token has expired", true);
    await until(() => t.store.requireMember(t.secretary.id).status === "error", "오류 상태");
    await Bun.sleep(100);
    // 같은 봉투를 다시 넣지 않았다('다시 보내 주세요' 안내도 없다).
    expect(textsTo(t, t.secretary.id)).toHaveLength(sent);
    expect(activity(t, t.secretary.id).some(x => x.includes("같은 글을 한 번 다시 넣었습니다"))).toBe(false);
    const errors = messages(t).filter(m => m.textCode === "chat.member_error");
    expect(errors).toHaveLength(1);
    // 0.5.0: 영어 원문 대신 어디서 로그인하는지 알린다.
    expect(errors[0]!.body).toContain("AI 계정에서 Gemini에 로그인하면 이어 갑니다");
    expect(errors[0]!.body).not.toContain("UNAUTHENTICATED");
    expect(messages(t).some(m => m.textCode === "chat.secretary_turn_failed")).toBe(false);
    expect(t.store.listPending(t.secretary.id).filter(d => d.refId === said.id)).toHaveLength(0);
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
    endWith(t, t.pm.id, "  오늘은 결제 붙이기예요. #msg_abcdefgh1234 ");
    await until(() => messages(t).some(m => m.memberId === t.pm.id && m.kind === "답변"), "총괄 답");
    const answer = messages(t).find(m => m.memberId === t.pm.id && m.kind === "답변")!;
    // 예전 그대로: 공백·번호를 손대지 않고 replyTo 도 없다.
    expect(answer.body).toBe("  오늘은 결제 붙이기예요. #msg_abcdefgh1234 ");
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
