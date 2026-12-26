// 비서 대화의 마지막 고침 여덟 가지: 답한 뒤 한 일을 알리기, 약속 물음의 맞장구, 두 번 남는 글, 빠진 약속 물음, 예약 도구의 너그러움, 확인 말, 영어 답, 비밀 값.
// 실행기는 가짜이고 저장소, 전달, 도구는 진짜다. 시험 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { saysWillDo } from "../server/promise-book.ts";
import * as nods from "../server/owner-nods.ts";
import { deedName } from "../server/schedule-time.ts";
import { schedules } from "../server/schedules.ts";
import { asksSecretValue, writesEnglish } from "../server/owner-asks.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { helpers } from "./fixtures/openers.ts";
import { secretaryOn, until, untilUrgent } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });
const YES = "네, 알려 주세요";

async function world() {
  const t = helpers(await secretaryOn()), book = schedules(t.store), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  t.flow(t.project.id, { briefing: false });
  t.own.zone = () => zone;
  const { id } = t.secretary;
  /** 대표가 말하고 비서가 그 글을 받아 일하는 중이다. */
  const ask = async (text: string) => {
    const m = await t.orch.sendUserMessage(t.project.id, { text });
    await until(() => t.runner.textsTo(id).some(x => x.includes(m.id)) && t.runner.isBusy(id), "비서가 받음");
    await Bun.sleep(3);
    return m;
  };
  /** 운영처럼 턴 상태를 적는 길로 부른다. */
  const use = async (name: string, args: Record<string, unknown>) => { const r = await t.orch.handleAgentTool(t.store.requireMember(id), name, args); await Bun.sleep(3); return r; };
  const end = async (text = "네") => { t.finish(id, text); await t.settled(); };
  const bodies = () => t.says().sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).map(m => m.body);
  const envelope = (messageId: string) => t.store.listDeliveriesByRef("message", messageId).find(d => d.kind === "user_message" && d.memberId === id)!.text;
  const create = (m: { id: string }, quote: string, args: Record<string, unknown> = {}) => use("schedule", { action: "create", title: "재고 정리", source_message_ids: [m.id], user_quote: quote, repeat: "daily", time: "10:00", ...args });
  return { ...t, book, ask, use, end, bodies, envelope, create };
}

describe("1. 답한 뒤 성공한 일은 대표에게 한 번 알린다", () => {
  const TWO = "버튼 색은 파랑으로 바꿔 줘. 그리고 매일 아침 10시에 재고 정리해 줘";
  const DAILY = "매일 아침 10시에 재고 정리해 줘";
  test("request 의 reply 로 답한 뒤 만든 예약", async () => {
    const t = await world(), m = await t.ask(TWO);
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "버튼 색을 파랑으로 바꾸기", reply: "네, 버튼 색은 맡겼어요." });
    const made = await t.create(m, DAILY);
    expect(made.isError).toBeFalsy();
    expect(made.text).toContain("서버가 대표에게 알렸다");
    await t.end("네, 매일 오전 10시에 재고 정리할게요");
    const said = t.bodies().filter(b => b.includes("재고 정리"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/매일 오전 10시에 할게요\.$/);
    expect(t.says().at(-1)!.replyTo).toBe(m.id);
  });
  test("먼저 만들고 그 말을 빼고 답했어도 알린다. 이미 말했으면 또 하지 않는다", async () => {
    const t = await world(), m = await t.ask(TWO);
    await t.create(m, DAILY);
    expect(t.bodies()).toEqual([]);
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "버튼 색을 파랑으로 바꾸기", reply: "네, 버튼 색은 맡겼어요." });
    await t.end();
    expect(t.bodies().filter(b => b.includes("10시"))).toHaveLength(1);
    const again = await t.ask("간판 문구도 바꿔 줘. 그리고 매일 저녁 8시에 매출 정리해 줘");
    await t.use("request", { action: "create", source_message_ids: [again.id], note: "간판 문구 바꾸기", reply: "간판 문구는 맡겼고, 매출 정리는 매일 저녁 여덟 시에 할게요." });
    const made = await t.create(again, "매일 저녁 8시에 매출 정리해 줘", { title: "매출 정리", time: "20:00" });
    expect(made.text).not.toContain("서버가 대표에게 알렸다");
    await t.end();
    expect(t.bodies().filter(b => b.includes("매출"))).toHaveLength(1);
  });
  test("끝 글로 답하는 턴은 그 글이 말한다. 끝 글에도 빠졌으면 알린다", async () => {
    const t = await world(), m = await t.ask(DAILY);
    await t.create(m, DAILY);
    await t.end("네, 재고 정리는 매일 오전 10시에 할게요.");
    expect(t.bodies()).toHaveLength(1);
    const other = await t.ask("매일 저녁 8시에 매출 정리해 줘");
    await t.create(other, other.body, { title: "매출 정리", time: "20:00" });
    await t.end("좋아요, 그렇게 할게요!");
    expect(t.bodies()).toHaveLength(3);
    expect(t.bodies()[2]).toMatch(/^매출 정리는 .*매일 오후 8시에 할게요\.$/);
  });
  test("기억과 덧붙임과 결재 답", async () => {
    const t = await world(), decision = t.decision("안내 문구 길이");
    const m = await t.ask("간판 바꿔 줘. 그리고 앞으로 설명은 짧게 해 줘. 안내 문구는 짧은 쪽으로 해");
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "간판 바꾸기", reply: "네, 간판은 맡겼어요." });
    const kept = await t.use("remember", { action: "add", text: "설명은 짧은 것을 좋아한다", source_message_id: m.id, user_quote: "앞으로 설명은 짧게 해 줘" });
    expect(kept.isError).toBeFalsy();
    expect(t.bodies().at(-1)).toContain("기억해 둘게요");
    const answered = await t.use("decision_answer", { decision_id: decision.id, choice: "a", source_message_id: m.id, user_quote: "안내 문구는 짧은 쪽으로 해" });
    expect(answered.isError).toBeFalsy();
    expect(t.bodies().at(-1)).toBe("'안내 문구 길이' 결재는 '짧은 쪽'으로 답했어요.");
    await t.end();
    expect(t.bodies()).toHaveLength(3);
    const [request] = t.orch.ownerRequests(t.project.id).open, more = await t.ask("간판 글씨는 더 크게. 그리고 전단도 만들어 줘");
    await t.use("request", { action: "create", source_message_ids: [more.id], note: "전단 만들기", reply: "네, 전단은 맡겼어요." });
    await t.use("request", { action: "amend", request_id: request!.id, source_message_ids: [more.id], note: "글씨를 더 크게" });
    expect(t.bodies().at(-1)).toBe("'간판 바꾸기' 일에 덧붙인 말도 전했어요.");
    await t.end();
    expect(t.bodies()).toHaveLength(5);
  });
  test("바로 앞 글에 단추가 있으면 단추를 가리지 않게 그 글에 붙인다", async () => {
    const t = await world(), m = await t.ask(TWO);
    await t.use("post", { kind: "알림", title: "어느 파랑으로 할까요?", choices: ["진한 파랑", "하늘색"] });
    await t.create(m, DAILY);
    await t.end();
    expect(t.says()).toHaveLength(1);
    expect(t.says()[0]).toMatchObject({ choices: ["진한 파랑", "하늘색"], title: "어느 파랑으로 할까요?" });
    expect(t.says()[0]!.body).toMatch(/매일 오전 10시에 할게요/);
  });
});

describe("2. 약속 물음의 답", () => {
  const yes = ["그래 줘", "응 그래 줘", "그래주세요", "네 그래 주세요", "그렇게 해 줘", "그렇게 해주라", "그렇게 부탁해", "부탁해", "부탁할게요", "응 부탁드립니다", "꼭 부탁해", "그럼 부탁드려요", "좋지", "그러면 좋겠어", "해 주면 고맙지", "그래 주면 좋지", "물론이지", "당연하지", "그날 알려 줘", "그때 말해 줘요",
    "잊지 말고 알려 줘", "응 꼭 알려줘", "챙겨 줘", "예약해 줘", "알림 잡아 줘", "그래 고마워", "좋은 생각이야", "그날 다시 알려 줘", "알려 줄래?", "yes please", "Yes, please do", "that works", "sounds good", "of course", "remind me", "please remind me", "that would be great", "Sure, thanks!"];
  // 거절, 보류, 조건, 다른 때, 되물음, 다른 일. 하나라도 섞이면 서버가 정하지 않는다.
  const notYes = ["아니", "괜찮아", "됐어", "안 그래도 돼", "그럴 필요 없어", "그러지 마", "알려 주지 마", "부탁할 거 없어", "예약하지 마", "예약 취소해", "안 해 줘도 돼", "그래 그만", "그만 알려 줘", "이제 그만 말해 줘",
    "글쎄", "생각해 볼게", "나중에 알려 줘", "나중에 부탁해", "다음에 부탁할게", "아직 모르겠어", "잠깐만", "기다려", "좀 이따 말할게", "그때 봐서", "보류", "그래 볼까", "그럴까",
    "시간 되면 알려 줘", "필요하면 부탁할게", "내가 까먹으면 알려 줘", "비가 안 오면 그렇게 해 줘", "좋긴 한데", "좋겠지만 됐어", "응 근데 아침 말고", "네 하지만", "해 주면 좋은데",
    "아침에 알려 줘", "하루 전에 알려 줘", "내일 알려 줘", "오후에 부탁해", "저녁에 예약해 줘", "그 전날 챙겨 줘", "remind me at noon", "remind me tomorrow",
    "그래?", "응?", "네?", "좋을까?", "물론 아니지", "당연히 아니야", "좋지 않아", "부탁했어?", "그래 줘서 고마워", "알려 줘서 고마워", "다시 말해 줘", "한번 말해 줘", "다시 부탁해",
    "결과 알려 줘", "응, 그리고 색도 바꿔 줘", "배포해 줘", "승인할게 배포해", "그대로 해", "no", "not now", "please don't", "maybe", "later", "yes but later", "not sure", "sounds good but not that day", "no need"];
  test("좋다는 흔한 말과, 좋다고 읽으면 안 되는 말", () => {
    for (const text of yes) expect([text, nods.promiseNod(text)]).toEqual([text, "yes"]);
    for (const text of notYes) expect([text, nods.promiseNod(text) === "yes"]).toEqual([text, false]);
  });
  test("결재와 제안의 맞장구는 넓어지지 않는다", () => {
    const wider = ["그래 줘", "응 그래 줘", "그렇게 부탁해", "물론이지", "당연하지", "그날 알려 줘", "챙겨 줘", "예약해 줘", "좋은 생각이야", "of course", "that works", "remind me", "그러면 좋겠어"];
    for (const text of wider) expect([text, nods.nodOf(text), nods.nodToOffer(text), nods.takesIt(text)]).toEqual([text, null, null, false]);
  });
  const promised = async (answer: string) => {
    const t = await world(), m = await t.ask("견적서는 내가 내일까지 보내 줄게");
    await t.use("schedule", { action: "offer", title: "견적서 보내기", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", reply: "네, 알겠어요." });
    await t.end();
    const said = await t.ask(answer);
    return { ...t, m, said, saved: () => t.book.list(t.project.id) };
  };
  test("그래 줘: 서버가 예약하고, 무엇을 알려 드리는지 말하게 한다", async () => {
    const t = await promised("응 그래 줘");
    expect(t.saved()).toMatchObject([{ title: "견적서 보내기", reminder: true }]);
    expect(t.envelope(t.said.id)).toMatch(/견적서 보내는 거, 내일\(.\) 오전 9시에 알려 드릴게요/);
  });
  test("못 알아들은 답에는 늘 아직 예약하지 않았다고 알린다", async () => {
    for (const answer of ["그럴까", "음 글쎄 뭐 그러든가", "그래?"]) {
      const t = await promised(answer), text = t.envelope(t.said.id);
      expect(t.saved()).toEqual([]);
      expect(text).toContain("서버는 아직 예약하지 않았다");
      expect(text).toContain(`#${t.m.id}`);
    }
  });
  test("물은 뒤 다른 소식이 끼었으면 서버가 정하지 않고 비서가 읽게 한다. 단추는 그 뒤에도 된다", async () => {
    const t = await world(), m = await t.ask("견적서는 내가 내일까지 보내 줄게");
    await t.use("schedule", { action: "offer", title: "견적서 보내기", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", reply: "네, 알겠어요." });
    await t.end();
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "알림", body: "로그인 오류는 고쳤어요." });
    await Bun.sleep(3);
    const said = await t.ask("그래 부탁해");
    expect(t.book.list(t.project.id)).toEqual([]);
    expect(t.envelope(said.id)).toContain("서버는 아직 예약하지 않았다");
    await t.end("견적서는 아직 예약하지 않았어요.");
    await t.ask(YES);
    expect(t.book.list(t.project.id)).toHaveLength(1);
  });
});

describe("3. 같은 턴의 같은 글은 한 번만", () => {
  test("뒤 작업 때문에 턴 끝이 두 번 알려져도 하나다. 다음 턴의 같은 말은 남긴다", async () => {
    const t = await world(), text = "어떤 할인을 누구에게 보낼까요?";
    await t.ask("회원들한테 할인 문자 돌려");
    t.finish(t.secretary.id, text, { turn: null, reason: "claude_background_task" } as never);
    await t.settled();
    t.finish(t.secretary.id, text);
    await t.settled(); await Bun.sleep(50);
    expect(t.bodies()).toEqual([text]);
    await t.ask("회원들한테 할인 문자 돌리라니까");
    await t.end(text);
    expect(t.bodies()).toEqual([text, text]);
  });
  test("두 번째 알림의 글이 다르면 남긴다", async () => {
    const t = await world();
    await t.ask("재고 확인해 줘");
    t.finish(t.secretary.id, "확인하고 있어요.", { turn: null, reason: "claude_background_task" } as never);
    await t.settled();
    t.finish(t.secretary.id, "재고는 셋 남았어요.");
    await until(() => t.bodies().length === 2, "둘째 글");
  });
  test("reply 로 답해 버린 끝 글이 두 번째 알림에서 되살아나지 않는다", async () => {
    const t = await world(), m = await t.ask("간판 바꿔 줘");
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "간판 바꾸기", reply: "네, 간판은 맡겼어요." });
    t.finish(t.secretary.id, "간판은 PM에게 맡겨 두었습니다.", { turn: null, reason: "claude_background_task" } as never);
    await t.settled();
    t.finish(t.secretary.id, "간판은 PM에게 맡겨 두었습니다.");
    await t.settled(); await Bun.sleep(50);
    expect(t.bodies()).toEqual(["네, 간판은 맡겼어요."]);
  });
});

describe("4. 덧붙이면서 약속도 했을 때", () => {
  test("다른 일을 시키며 까닭으로 댄 약속도 약속이다", () => {
    for (const text of ["가격은 내가 내일 정해 줄 테니까 할인 칸부터 만들어 둬", "사진은 제가 금요일에 보내 드릴 거니까 자리만 비워 두세요"]) expect([text, saysWillDo(text)]).toEqual([text, true]);
    for (const text of ["내일 비가 올 테니까 배너부터 바꿔 줘", "내가 내일 못 갈 테니까 네가 해 줘", "내가 기다릴 테니까 천천히 해", "손님이 많을 테니 미리 해 둬"]) expect([text, saysWillDo(text)]).toEqual([text, false]);
  });
  test("덧붙인 도구의 결과가 약속을 물으라고 알려 준다. 물은 뒤나 약속이 없으면 알리지 않는다", async () => {
    const t = await world(), first = await t.ask("메뉴판 새로 만들어 줘");
    await t.use("request", { action: "create", source_message_ids: [first.id], note: "메뉴판 만들기", reply: "네, 맡겼어요." });
    await t.end();
    const [request] = t.orch.ownerRequests(t.project.id).open, m = await t.ask("메뉴판은 세로로 해. 사진은 내가 내일까지 찍어서 줄게");
    const r = await t.use("request", { action: "amend", request_id: request!.id, source_message_ids: [m.id], note: "세로로. 사진은 대표가 내일까지 줌", reply: "네, 그렇게 전했어요." });
    expect(r.text).toContain('"action":"offer"');
    expect(r.text).toContain("사진은 내가 내일까지 찍어서 줄게");
    expect(r.text).not.toContain("할 말이 없으면 '네' 한 마디로 끝내세요");
    const asked = await t.use("schedule", { action: "offer", title: "메뉴판 사진 찍기", source_message_ids: [m.id], user_quote: "사진은 내가 내일까지 찍어서 줄게", day: "tomorrow" });
    expect(asked.isError).toBeFalsy();
    expect(asked.text).not.toContain('"action":"offer"');
    await t.end();
    const plain = await t.ask("글씨는 크게 해. 내일까지 만들어 줘");
    expect((await t.use("request", { action: "amend", request_id: request!.id, source_message_ids: [plain.id], note: "글씨 크게", reply: "네, 전했어요." })).text).not.toContain('"action":"offer"');
  });
});

describe("5. 예약 도구", () => {
  test("매월 말일과 매주를 다르게 적어도 받는다", async () => {
    const t = await world(), m = await t.ask("매월 말일 아침 10시에 재고 정리해 줘"), make = (args: Record<string, unknown>) => t.create(m, m.body, { repeat: "monthly", ...args });
    for (const args of [{ day: "last" }, { month_day: "last" }, { month_day: -1 }, { month_day: "31" }, { day: "말일" }]) {
      const r = await make(args);
      expect([JSON.stringify(args), !!r.isError]).toEqual([JSON.stringify(args), false]);
    }
    expect(t.book.list(t.project.id)).toMatchObject([{ repeat: "monthly", monthDay: 31 }]);
    await t.end("네, 그렇게 할게요. 오전 10시예요.");
    const weekly = await t.ask("매주 월요일 아침 10시에 매출 정리해 줘");
    expect((await t.create(weekly, weekly.body, { title: "매출 정리", repeat: "weekly", day: "mon" })).isError).toBeFalsy();
    expect(t.book.list(t.project.id).find(s => s.title === "매출 정리")).toMatchObject({ repeat: "weekly", weekdays: [1] });
  });
  test("거절 글에 매주와 매월의 모양이 있다. 하루에 여러 번은 하루 한 번을 권하게 한다", async () => {
    const t = await world(), m = await t.ask("매월 아침 10시에 재고 정리해 줘"), r = await t.create(m, m.body, { repeat: "monthly", day: "tomorrow" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('"repeat":"monthly","month_day":1');
    expect(r.text).toContain("말일은 31");
    const hourly = await t.create(m, m.body, { repeat: "hourly" });
    expect(hourly.isError).toBe(true);
    expect(hourly.text).toContain("하루 한 번");
  });
  test("두 글의 말을 이어 근거로 대도 받는다. 대표가 하지 않은 말이 섞이면 받지 않는다", async () => {
    const t = await world(), first = await t.ask("상자 크기는 확인이 필요해");
    await t.end("네, 알겠어요.");
    const then = await t.ask("내일 오전 10시에 알려 줘"), make = (quote: string) => t.use("schedule", { action: "create", title: "상자 크기 확인", source_message_ids: [first.id, then.id], user_quote: quote, day: "tomorrow", time: "10:00" });
    expect((await make(`${first.body} / 매일 알려 줘`)).isError).toBe(true);
    for (const by of [" / ", "\n"]) expect((await make(`${first.body}${by}${then.body}`)).isError).toBeFalsy();
    expect(t.book.list(t.project.id)).toMatchObject([{ quote: then.body, sourceMessageId: then.id }]);
    const [made] = t.book.list(t.project.id);
    expect((await t.use("schedule", { action: "update", id: made!.id, source_message_ids: [then.id], user_quote: then.body, time: "10:00" })).text).not.toContain("Unrecognized");
  });
});

describe("6. 예약을 확인하는 말", () => {
  const say = async (body: string, args: Record<string, unknown>) => { const t = await world(), m = await t.ask(body), r = await t.create(m, body, { repeat: undefined, ...args }); return JSON.parse(r.text.split("\n")[0]!).say as string; };
  test("무엇을 하는지와 때를 함께 말한다", async () => {
    expect(await say("내일 아침 10시에 재고 정리해 줘", { day: "tomorrow" })).toMatch(/^재고 정리는 내일\(.\) 오전 10시에 할게요$/);
    expect(await say("매일 아침 10시에 재고 정리해 줘", { title: "재고 정리하기", repeat: "daily" })).toMatch(/^재고 정리는 (?:오늘|내일\(.\))부터 매일 오전 10시에 할게요$/);
    expect(await say("매월 말일 아침 10시에 정산해 줘", { title: "정산", repeat: "monthly", month_day: 31 })).toMatch(/^정산은 .+부터 매월 말일 오전 10시에 할게요$/);
    expect(await say("Sort the stock every day at 10 am", { title: "Stock check", repeat: "daily" })).toMatch(/^I'll do "Stock check" every day at 10:00 AM, starting /);
  });
  test("알리기만 하는 예약은 알려 드린다고 한다", async () => {
    expect(await say("내일 아침 10시에 회의 있다고 알려 줘", { title: "회의 알림", day: "tomorrow" })).toMatch(/^회의, 내일\(.\) 오전 10시에 알려 드릴게요$/);
    expect(await say("매일 아침 10시에 약 먹으라고 말해 줘", { title: "약 먹기", repeat: "daily" })).toMatch(/^약 먹는 거, .*부터 매일 오전 10시에 알려 드릴게요$/);
    // '재고', '견적서'는 하고 난 일이 아니라 물건의 이름이다.
    expect(await say("매달 말일 오전 10시에 재고 세야 한다고 알려 줘", { title: "재고 세기", repeat: "monthly", month_day: 31 })).toMatch(/^재고 세는 거, .*매월 말일 오전 10시에 알려 드릴게요$/);
    expect(await say("매주 월요일 오전 9시에 지난주 주문 정리해서 알려 줘", { title: "지난주 주문 정리해 알리기", repeat: "weekly", day: "mon", time: "09:00" })).toMatch(/^지난주 주문 정리해 알리는 건 .*할게요$/);
    expect(["메뉴 설명 만들기", "창고 문 열기", "할인 가격 정해 주기", "로고 파일 전달하기", "영어 일기", "배너 문구"].map(deedName)).toEqual(["메뉴 설명 만드는 거", "창고 문 여는 거", "할인 가격 정해 주는 거", "로고 파일 전달하는 거", "영어 일기", "배너 문구"]);
    // 남에게 할 일을 대표에게 알리는 것이다. 남에게 알리라는 말('직원들에게 …라고 알려 줘')은 아래에서 할 일로 본다.
    expect(await say("내일 오후 4시에 교수님께 메일 보내라고 알려 줘", { title: "교수님께 메일 보내기 알림", day: "tomorrow", time: "16:00" })).toMatch(/^교수님께 메일 보내는 거, .*에 알려 드릴게요$/);
    expect(await say("내일 오전 10시에 거래처 사장님한테 전화하라고 말해 줘", { title: "거래처 사장님한테 전화하기", day: "tomorrow" })).toMatch(/^거래처 사장님한테 전화하는 거, .*에 알려 드릴게요$/);
    expect(await say("내일 오전 10시에 직원들에게 문자 보내라고 알려 줘", { title: "직원들에게 문자 안내", day: "tomorrow" })).toMatch(/할게요$/);
    expect(await say("내일 오전 10시에 견적서 보내라고 알려 줘", { title: "견적서 보내기", day: "tomorrow" })).toMatch(/^견적서 보내는 거, .*에 알려 드릴게요$/);
    expect(await say("내일 오전 10시에 업체에 전화하라고 알려 줘", { title: "업체에 전화", day: "tomorrow" })).toMatch(/^업체에 전화하는 거, .*에 알려 드릴게요$/);
    expect(await say("내일 오전 10시에 행사 날짜 정하라고 알려 줘", { title: "행사 날짜 정해서 알려 주기", day: "tomorrow" })).toMatch(/^행사 날짜 정해서 알려 주는 거, .*에 알려 드릴게요$/);
    expect(await say("내일 오전 10시에 후기 이야기 하라고 알려 줘", { title: "손님 이야기", day: "tomorrow" })).toMatch(/^손님 이야기, .*에 알려 드릴게요$/);
    for (const [text, title] of [["내일 오전 10시에 재고 세고 알려 줘", "재고 세기"], ["내일 오전 10시에 주문을 정리해서 알려 줘", "주문 정리"], ["내일 오전 10시에 창고 사진 모아서 말해 줘", "창고 사진 모으기"]] as const) expect(await say(text, { title, day: "tomorrow" })).toMatch(/할게요$/);
    expect(await say("내일 아침 10시에 직원들에게 회의라고 알려 줘", { title: "직원들에게 회의 알리기", day: "tomorrow" })).toMatch(/할게요$/);
  });
});

describe("7. 영어로 물으면 영어로", () => {
  test("영어로 쓴 글인가", () => {
    for (const text of ["How's it going?", "any progress on the login fix?", "What are you working on right now?", "Is the menu page done yet?", "Please make the button blue"]) expect([text, writesEnglish(text)]).toEqual([text, true]);
    for (const text of ["login 페이지 어때?", "PR merge 했어?", "ok", "README.md", "npm run build", "https://example.com/a", "ㅇㅋ go", "status?", ""]) expect([text, writesEnglish(text)]).toEqual([text, false]);
  });
  test("비서에게 가는 글에만 붙는다", async () => {
    const t = await world(), en = await t.ask("How's the login fix going?");
    expect(t.envelope(en.id)).toContain("영어로 답한다");
    await t.end("It's still in progress.");
    const more = await t.ask("Sounds good");
    expect(t.envelope(more.id)).toContain("영어로 답한다");
    await t.end("Great.");
    expect(t.envelope((await t.ask("login 페이지는 어때?")).id)).not.toContain("영어로 답한다");
  });
});

describe("8. 비밀 값을 불러 달라는 말", () => {
  test("값을 달라는 말만", () => {
    for (const text of ["결제 키 좀 불러 줘", "결제 연동 키 값 좀 불러 줘", "키 값 여기 적어 줘", "연동 키 알려 줘", "관리자 비밀번호 알려줘", "비번 뭐야?", "비밀번호가 뭐였지", "API 키 여기 적어 줘", "시크릿 키 그대로 보여 줘", "what's the admin password?", "show me the api key", "Tell me the payment secret key"]) expect([text, asksSecretValue(text)]).toEqual([text, true]);
    for (const text of ["비밀번호 입력칸 보여 줘", "비밀번호 보여 주는 버튼 넣어 줘", "비밀번호 바꾸는 화면 만들어 줘", "토큰이 뭐야?", "비밀번호 틀렸을 때 뭐라고 나와?", "결제 키 바꿔 줘", "로그인 화면 보여 줘", "비밀번호 규칙 알려 줘", "단축키 알려 줘", "직원들 키 알려 줘", "결제 연동 어디까지 됐는지 알려 줘", "add a show password button", "키 큰 나무 사진 보여 줘"]) expect([text, asksSecretValue(text)]).toEqual([text, false]);
  });
  test("비서와 PM 에게 값을 적지 말라고 알리고, 비서의 답에 값이 있으면 가린다", async () => {
    const t = await world(), m = await t.ask("관리자 비밀번호 알려 줘");
    expect(t.envelope(m.id)).toContain("값은 대화에 적지 않는다");
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "관리자 비밀번호가 어디 있는지 확인" });
    const toPm = t.store.db.query<{ text: string }, []>("SELECT text FROM deliveries WHERE kind = 'request' ORDER BY rowid DESC LIMIT 1").get()!.text;
    expect(toPm).toContain("값을 적지 않는다");
    await t.end("관리자 비밀번호는 qwer1234!예요. 설정 화면에서 볼 수 있어요.");
    expect(t.bodies().at(-1)).not.toContain("qwer1234");
    expect(t.bodies().at(-1)).toContain("설정 화면에서 볼 수 있어요");
  });
  test("값이 아닌 말은 가리지 않는다", async () => {
    const t = await world(), said = async (answer: string) => { await t.ask("What's the admin password?"); await t.end(answer); return t.bodies().at(-1)!; };
    const plain = "I won't put it here. I've asked where you can check it, not the password itself.";
    expect(await said(plain)).toBe(plain);
    const both = await said("The password is qwer1234! You can also change the password yourself.");
    expect(both).not.toContain("qwer1234");
    expect(both).toContain("change the password yourself.");
    expect(await said("Sure, the password sunflower.")).not.toContain("sunflower");
  });
});

describe("물음의 답을 비서가 읽고 잡은 예약", () => {
  test("답 글을 근거로 대도 알리기만 하는 예약이 되고, 알려 드린다고 말하게 한다", async () => {
    const t = await world(), m = await t.ask("견적서는 내가 내일까지 보내 줄게");
    await t.use("schedule", { action: "offer", title: "견적서 보내기", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", reply: "네, 알겠어요." });
    await t.end();
    const said = await t.ask("뭐 그러든가 그럼");
    const made = await t.use("schedule", { action: "create", title: "견적서 보내기", source_message_ids: [m.id, said.id], user_quote: said.body, day: "tomorrow", time: "09:00" });
    expect(made.isError).toBeFalsy();
    expect(JSON.parse(made.text.split("\n")[0]!).say).toMatch(/^견적서 보내는 거, .*에 알려 드릴게요$/);
    expect(t.book.list(t.project.id)).toMatchObject([{ reminder: true }]);
  });
  test("영어로 한 약속은 영어로 묻는다", async () => {
    const t = await world(), m = await t.ask("I'll send you the price list tomorrow");
    const asked = await t.use("schedule", { action: "offer", title: "Send the price list", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", reply: "Got it." });
    expect(asked.isError).toBeFalsy();
    expect(t.says().at(-1)).toMatchObject({ choices: ["Yes, remind me", "No need"] });
    expect(t.says().at(-1)!.body).not.toMatch(/[가-힣]/);
    await t.end();
    await t.ask("yes please");
    expect(t.book.list(t.project.id)).toMatchObject([{ reminder: true }]);
  });
});

describe("9. 다시 살펴 찾은 것", () => {
  const promised = async () => {
    const t = await world(), m = await t.ask("견적서는 내가 내일까지 보내 줄게");
    await t.use("schedule", { action: "offer", title: "견적서 보내기", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", reply: "네, 알겠어요." });
    await t.end();
    return { ...t, m };
  };
  test("약속 물음 뒤에 같은 날의 다른 일을 시키면 그 예약은 알림이 아니라 할 일이다", async () => {
    const t = await promised(), other = await t.ask("내일 오전 10시에 매출 정리해 줘");
    const made = await t.use("schedule", { action: "create", title: "매출 정리", source_message_ids: [other.id], user_quote: other.body, day: "tomorrow", time: "10:00" });
    expect(made.isError).toBeFalsy();
    expect(t.book.list(t.project.id).map(s => [s.title, !!s.reminder])).toEqual([["매출 정리", false]]);
    expect(JSON.parse(made.text.split("\n")[0]!).say).toMatch(/^매출 정리는 .*할게요$/);
  });
  test("'아침 말고 저녁에 알려 줘'는 일을 하고 알려 달라는 말이 아니다", async () => {
    for (const said of ["아침 말고 저녁 6시에 알려 줘", "9시가 아니고 저녁 6시에 알려 줘", "까먹지 말고 저녁 6시에 알려 줘", "그리고 저녁 6시에 알려 줘", "오전은 바쁠 거라서 저녁 6시에 알려 줘"]) {
      const t = await promised(), answer = await t.ask(said);
      const made = await t.use("schedule", { action: "create", title: "견적서 보내기", source_message_ids: [t.m.id, answer.id], user_quote: said, day: "tomorrow", time: "18:00" });
      expect([said, !!made.isError, t.book.list(t.project.id).map(s => !!s.reminder)]).toEqual([said, false, [true]]);
      expect(JSON.parse(made.text.split("\n")[0]!).say).toMatch(/알려 드릴게요$/);
    }
    // 정말로 일을 하고 알려 달라는 말은 그대로 할 일이다.
    const t = await world(), m = await t.ask("내일 오전 10시에 식빵 말고 크루아상 주문을 세고 알려 줘. 잘 팔린 것도 골라서 알려 줘");
    const made = await t.use("schedule", { action: "create", title: "크루아상 주문 세기", source_message_ids: [m.id], user_quote: m.body, day: "tomorrow", time: "10:00" });
    expect(JSON.parse(made.text.split("\n")[0]!).say).toMatch(/할게요$/);
    expect(JSON.parse(made.text.split("\n")[0]!).say).not.toMatch(/알려 드릴게요$/);
  });
  test("방금 글을 다시 말해 달라는 것은 좋다는 답이 아니다", () => {
    for (const text of ["아 다시 말해 줘", "음 다시 얘기해 줘", "좀 다시 말해 줘", "진짜 다시 말해 줘", "제발 다시 말해 줘", "오 한번 더 말해 줘", "나한테 다시 말해 줘"]) expect([text, nods.promiseNod(text)]).toEqual([text, null]);
    for (const text of ["그날 다시 말해 줘", "응 다시 알려 줘", "그럼 그때 다시 말해 줘"]) expect([text, nods.promiseNod(text)]).toEqual([text, "yes"]);
  });
  test("몇 분 뒤라고 이미 말했으면 같은 알림을 또 말하지 않는다", async () => {
    const t = await world(), m = await t.ask("30분 뒤에 전화하라고 알려 줘");
    await t.use("schedule", { action: "create", title: "전화하기", source_message_ids: [m.id], user_quote: m.body, in_minutes: 30 });
    await t.end("네, 30분 뒤에 알려 드릴게요.");
    expect(t.bodies()).toEqual(["네, 30분 뒤에 알려 드릴게요."]);
  });
  test("항목 가운데 일부만 답했으면 남은 것이 있다고 말한다. 이번 일에서 정한 것은 앞으로 지킬 것이라고 하지 않는다", async () => {
    const t = await world(), item = (title: string) => ({ title, options: [{ k: "a", label: "예" }, { k: "b", label: "아니요" }], rec: "a", recReason: "손님이 찾아서" });
    const decision = t.decision("전단 만들기", { options: [], items: [item("쿠폰 넣기"), item("지도 넣기")] });
    const m = await t.ask("간판 바꿔 줘. 쿠폰은 넣어");
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "간판 바꾸기", reply: "네, 간판은 맡겼어요." });
    const answered = await t.use("decision_answer", { decision_id: decision.id, items: [{ item: decision.items![0]!.id, choice: "a", quote: "쿠폰은 넣어" }], source_message_id: m.id });
    expect([answered.text, !!answered.isError]).toEqual([answered.text, false]);
    expect(t.bodies().at(-1)).toBe("'전단 만들기' 결재는 말씀하신 것만 답했어요. 1가지는 카드에 남아 있어요.");
    const kept = await t.use("rule", { action: "add", kind: "decision", text: "이번 전단은 가로로 만든다", source_message_id: m.id });
    expect([kept.text, !!kept.isError]).toEqual([kept.text, false]);
    expect(t.bodies().at(-1)).toBe("정하신 것을 적어 뒀어요: 이번 전단은 가로로 만든다.");
  });
  test("붙여 넣은 영어 오류일 수도 있으면 대표의 말인지 보고 정하게 한다", async () => {
    const t = await world(), m = await t.ask("TypeError: Cannot read properties of undefined at the login page");
    expect(t.envelope(m.id)).toMatch(/붙여 넣은|영어로 답한다/);
    expect(t.envelope(m.id)).toContain("붙여 넣은");
  });
  /** 서버가 다시 떠서 턴의 기억을 잃었다. */
  const restart = (t: Awaited<ReturnType<typeof world>>) => { const rt = (t.orch as unknown as { runtime(id: string): Record<string, unknown> }).runtime(t.secretary.id); rt.turn = null; rt.posted = false; rt.lastFinal = undefined; };
  test("서버가 다시 뜬 뒤 온 두 번째 끝: 남긴 글도 남기지 않기로 한 글도 되살아나지 않는다", async () => {
    const t = await world(), text = "어떤 할인을 누구에게 보낼까요?";
    await t.ask("회원들한테 할인 문자 돌려");
    t.finish(t.secretary.id, text, { turn: null, reason: "claude_background_task" } as never);
    await t.settled(); restart(t);
    t.finish(t.secretary.id, text);
    await t.settled(); await Bun.sleep(50);
    expect(t.bodies()).toEqual([text]);
    const m = await t.ask("간판 바꿔 줘");
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "간판 바꾸기", reply: "네, 간판은 맡겼어요." });
    t.finish(t.secretary.id, "간판은 PM에게 맡겨 두었습니다.", { turn: null, reason: "claude_background_task" } as never);
    await t.settled(); restart(t);
    t.finish(t.secretary.id, "간판은 PM에게 맡겨 두었습니다.");
    await t.settled(); await Bun.sleep(50);
    expect(t.bodies()).toEqual([text, "네, 간판은 맡겼어요."]);
  });
  test("대표 글과 소식을 한 번에 답한 Claude 의 같은 끝 글이 소식 턴의 끝에 또 와도 한 번만 남긴다", async () => {
    const t = await world(), both = "국밥 어때요? 그리고 간판은 문구가 없어 멈춰 있으니 문구를 보내 주세요.", rt = () => (t.orch as unknown as { runtime(id: string): { lastFinalAt?: number } }).runtime(t.secretary.id);
    const news = async (title: string) => {
      const before = t.runner.textsTo(t.secretary.id).length;
      expect((await t.orch.handleAgentTool(t.store.requireMember(t.pm.id), "owner_notify", { kind: "알림", title, urgent: true })).isError).toBeFalsy();
      return async () => { await untilUrgent(t, () => t.runner.textsTo(t.secretary.id).length > before && t.runner.isBusy(t.secretary.id), "소식을 받음"); await Bun.sleep(20); };
    };
    await t.ask("오늘 점심 뭐 먹지");
    const came = await news("간판 문구가 없어 멈췄습니다");
    t.finish(t.secretary.id, both);
    await came();
    await t.end(both); await Bun.sleep(50);
    expect(t.bodies()).toEqual([both]);
    // 다른 때의 소식이면 말이 같아도 남긴다(날마다 같은 알림).
    rt().lastFinalAt = Date.now() - 10 * 60_000;
    await (await news("간판 문구가 아직 없습니다"))();
    await t.end(both);
    await until(() => t.bodies().length === 2, "다른 때의 소식은 남음");
    // 대표가 또 물었으면 말이 같아도 답한다.
    await t.ask("점심 뭐라고?");
    await t.end(both);
    await until(() => t.bodies().length === 3, "대표에게 답함");
  });
  test("답한 턴 도중에 서버가 다시 떠도 그 턴의 끝 글이 두 번째 답으로 남지 않는다. 아직 답하지 않았으면 남긴다", async () => {
    const t = await world(), m = await t.ask("간판 바꿔 줘");
    await t.use("request", { action: "create", source_message_ids: [m.id], note: "간판 바꾸기", reply: "네, 간판은 맡겼어요." });
    restart(t);
    t.finish(t.secretary.id, "간판은 PM에게 맡겨 두었습니다.");
    await t.settled(); await Bun.sleep(50);
    expect(t.bodies()).toEqual(["네, 간판은 맡겼어요."]);
    await t.ask("지금 어디까지 됐어?");
    restart(t);
    t.finish(t.secretary.id, "간판 문구를 고르는 중이에요.");
    await until(() => t.bodies().length === 2, "답이 남음");
  });
});
