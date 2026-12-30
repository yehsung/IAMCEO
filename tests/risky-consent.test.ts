// 0.5.1: 배포·삭제·결제처럼 되돌리기 어려운 결재는 '응', '좋아' 같은 짧은 말로 승인되지 않는다(server/risky-consent.ts).
// - 비서가 대표 말을 옮기는 길(한 건, 목록 결재, 비서 글이나 카드 글에 단 답장)에서만 막는다. 앱의 버튼은 그대로다.
// - 거절·보류·안전한 선택지와 보통 결재는 짧은 말로도 된다.
// 틀은 tests/secretary-fixture.ts(가짜 실행기 + 진짜 저장소·펌프). 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../shared/types.ts";
import { approvesRisky, namesApproval, pointsHere, settlesRisky, turnsDown, type ConsentCard } from "../server/risky-consent.ts";
import { ApiError } from "../server/store.ts";
import { httpApi, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

const card = (title: string, go: string, no = "나중에", more: Partial<{ detail: string }> = {}): ConsentCard => ({ title, options: [{ k: "go", label: go }, { k: "no", label: no }], ...more });
const DEPLOY = card("새 첫 화면을 배포할까요?", "배포하기"), DELETE = card("쓰지 않는 사진 폴더를 삭제할까요?", "삭제하기", "그대로 두기"), PAY = card("도메인 1년 이용료를 결제할까요?", "결제하기");
const GO = { choice: "go" };
const said = (words: string, one: ConsentCard) => ({ words, ok: namesApproval(words, one, GO) });

describe("되돌리기 어려운 일의 승인인가", () => {
  test("하라는 선택지만 그렇다. 거절·보류·안전한 선택지, 그 일의 이름만 든 보통 결재는 아니다", () => {
    for (const one of [DEPLOY, DELETE, PAY]) expect([approvesRisky(one, GO), approvesRisky(one, { choice: "no" })]).toEqual([true, false]);
    for (const no of ["배포하지 않기", "배포 안 함", "보류", "하지 않기", "내일", "취소", "아니요", "Not now", "Keep it"]) expect({ no, risky: approvesRisky(card("새 첫 화면을 배포할까요?", "배포하기", no), { choice: "no" }) }).toEqual({ no, risky: false });
    for (const title of ["결제 버튼 색을 정해 주세요", "환불 정책", "푸시 알림 문구를 바꿀까요?", "배포 노트를 다듬을까요?", "첫 화면 색", "Payment button color"]) expect({ title, risky: approvesRisky(card(title, "파랑"), GO) }).toEqual({ title, risky: false });
    // 정책을 정하는 카드의 '전액 환불'은 지금 환불하는 것이 아니다.
    expect(approvesRisky(card("환불 정책", "전액 환불"), GO)).toBe(false);
    // 구독 취소를 묻는 카드의 '취소하기'는 하라는 쪽이다.
    expect(approvesRisky(card("구독을 해지하고 취소할까요?", "취소하기", "계속 쓰기"), GO)).toBe(true);
    // 무엇을 하는지 본문에만 있는 카드. 제목에 있는 카드의 본문에 지나가는 말은 보지 않는다.
    expect(approvesRisky(card("이대로 진행할까요?", "진행", "보류", { detail: "운영 자료를 모두 삭제합니다" }), GO)).toBe(true);
    expect(approvesRisky(card("첫 화면 색", "파랑", "초록", { detail: "이 색은 배포 전에 바꿀 수 있습니다" }), GO)).toBe(false);
    // 없는 선택지와 빈 답은 답을 받는 쪽이 거절한다.
    expect([approvesRisky(DEPLOY, { choice: "zz" }), approvesRisky(DEPLOY, {})]).toEqual([false, false]);
    expect([approvesRisky(DEPLOY, { note: "배포해 주세요" }), approvesRisky(DEPLOY, { note: "아니요" }), approvesRisky(DEPLOY, { note: "나중에 할게" }), approvesRisky(DEPLOY, { note: "배포하지 말고 기다려" })]).toEqual([true, false, false, false]);
  });

  test("이름이나 앞뒤의 때로만 든 보통 결재는 아니고, 스토어 제출·운영 반영·요금제는 그렇다", () => {
    for (const [title, go] of [["삭제 확인 창을 넣을까요?", "넣기"], ["배포 자동화를 붙일까요?", "붙이기"], ["결제 방식을 정해 주세요", "카드 결제만"], ["결제 서비스는 무엇을 쓸까요?", "가나페이"], ["공개 범위는 어떻게 할까요?", "나만 보기"],
      ["출시 준비를 시작할까요?", "시작"], ["배포 전에 시험을 한 번 더 돌릴까요?", "돌리기"], ["배포 뒤에 할 일을 정할까요?", "정하기"], ["삭제한 글은 며칠 보관할까요?", "30일"], ["메일 보내는 시각", "아침"], ["구매하기 버튼 위치", "아래"], ["Delete confirmation dialog", "Add it"], ["Which payment provider?", "First one"]] as const)
      expect({ title, risky: approvesRisky(card(title, go), GO) }).toEqual({ title, risky: false });
    for (const [title, go] of [["앱스토어에 올릴까요?", "올리기"], ["심사에 제출할까요?", "제출"], ["운영 서버에 올릴까요?", "올리기"], ["라이브로 전환할까요?", "전환하기"], ["글을 게시할까요?", "게시"], ["구독을 취소할까요?", "취소하기"], ["요금제를 올릴까요?", "올리기"], ["계정을 없앨까요?", "없애기"],
      ["배포 방법을 정해 주세요", "지금 바로 배포"], ["배포 전에 자료를 초기화할까요?", "초기화"], ["배포 확인해 주세요", "확인"], ["Submit to the App Store?", "Submit"]] as const)
      expect({ title, risky: approvesRisky(card(title, go), GO), nod: namesApproval("응", card(title, go), GO) }).toEqual({ title, risky: true, nod: false });
    const live = card("라이브로 전환할까요?", "전환하기");
    for (const words of ["전환해", "응 전환해 줘", "라이브 전환 승인"]) expect(said(words, live)).toEqual({ words, ok: true });
    for (const words of ["전환하면 어떻게 돼?", "전환은 나중에", "전환 안 해"]) expect(said(words, live)).toEqual({ words, ok: false });
  });

  test("하지 말라거나 미루는 말을 알아보고, '아니 그냥 해'는 거절로 치지 않는다", () => {
    for (const words of ["아니", "아니요", "하지 마", "나중에", "보류", "취소해", "기다려", "no", "not now"]) expect({ words, no: turnsDown(words, DEPLOY.title) }).toEqual({ words, no: true });
    for (const words of ["아니 그냥 해", "응", "배포해", "좋아"]) expect({ words, no: turnsDown(words, DEPLOY.title) }).toEqual({ words, no: false });
  });
});

describe("무엇을 승인하는지 드러난 말", () => {
  test("짧은 답, 추천을 받는 말, 다른 일을 시키거나 되묻는 말로는 드러나지 않는다", () => {
    for (const words of ["응", "ㅇㅇ", "그래", "좋아", "네", "ㅇㅋ", "ㄱㄱ", "해", "진행해", "승인", "승인할게요", "그렇게 해 줘", "추천대로 해", "ok", "OK!", "yes", "Yes, go ahead", "sure", "👍",
      "응, 그리고 버튼 색도 바꿔 줘", "좋아. 그리고 문구는 짧게 해 줘", "응 근데 색은 파랑으로 해", "yes, and make the button blue",
      "응, 배포 전에 색만 바꿔 줘", "배포하면 어떻게 돼?", "배포해도 괜찮을까?", "배포는 아직 하지 마", "배포 말고 색부터 바꿔", "배포는 내일 정할게", "배포 전에 확인 해", "배포 버튼 색 좋아", "the deploy failed", "don't deploy yet", "deploy later"])
      expect(said(words, DEPLOY)).toEqual({ words, ok: false });
    for (const words of ["응 다 좋아", "버튼도 없애 줘", "지우면 어떻게 돼?", "안 지워도 돼", "사진은 지우지 마"]) expect(said(words, DELETE)).toEqual({ words, ok: false });
    for (const words of ["좋아", "결제 화면도 고쳐 줘", "얼마를 결제해?"]) expect(said(words, PAY)).toEqual({ words, ok: false });
  });

  test("그 일을 하라는 말이면 말투와 섞인 말에 상관없이 드러난다", () => {
    for (const words of ["배포 승인해", "배포해", "배포해 줘", "배포하기", "배포", "배포 ㄱㄱ", "그거 배포해도 돼", "응, 배포해", "ㅇㅇ 배포하자", "네 지금 바로 배포해 주세요", "응, 배포 진행해. 그리고 버튼 색도 바꿔 줘", "배포하고 결과 알려 줘", "색 바꾸고 배포해",
      "배포는 오늘 저녁으로 해 주세요", "첫 화면 올려 줘", "출시해", "배포해 줄래?", "deploy it", "yes, deploy it", "Go ahead and ship it", "please deploy", "Approved, deploy to production", "can you deploy it?"])
      expect(said(words, DEPLOY)).toEqual({ words, ok: true });
    for (const words of ["지워도 돼", "지워", "응 지워 줘", "삭제해", "그거 삭제해도 됩니다", "사진 폴더 비워 줘", "삭제 승인합니다", "delete it"]) expect(said(words, DELETE)).toEqual({ words, ok: true });
    for (const words of ["그 결제 진행해", "결제해 주세요", "결제하세요", "결제 승인", "pay for it"]) expect(said(words, PAY)).toEqual({ words, ok: true });
  });

  test("단추에 그 일의 이름이 있어도, 하지 않는다거나 미루거나 묻는 말은 아니다", () => {
    for (const words of ["배포 안 해도 돼", "배포는 나중에 해", "배포 언제 해", "배포 준비만 해", "배포해도 되나", "배포해도 되는지", "응 좋은데 배포는 내가 할게", "배포되면 알려줘", "배포했어?"]) expect(said(words, DEPLOY)).toEqual({ words, ok: false });
    const start = card("배포를 시작할까요?", "시작");
    expect([namesApproval("시작해", start, GO), namesApproval("배포 시작해", start, GO)]).toEqual([false, true]);
  });

  test("오늘이 아닌 날에 하라는 말은 지금 하라는 승인이 아니다. 카드가 그날을 물었으면 승인이다", () => {
    for (const words of ["배포는 내일 해", "내일 배포해", "배포 모레 하자", "다음 주에 배포해 줘", "월요일에 배포해", "배포는 주말에 해 주세요", "deploy it tomorrow", "ship it on Monday"]) expect(said(words, DEPLOY)).toEqual({ words, ok: false });
    for (const words of ["오늘 배포해", "지금 배포하고 내일 결과 알려 줘", "내일 발표니까 배포해", "배포는 오늘 저녁으로 해 주세요"]) expect(said(words, DEPLOY)).toEqual({ words, ok: true });
    expect(namesApproval("응 내일 배포해", card("새 첫 화면을 내일 아침에 배포할까요?", "배포하기"), GO)).toBe(true);
    expect(namesApproval("내일 아침으로 해 줘", card("배포 시각", "내일 아침", "오늘 저녁"), GO)).toBe(true);
    expect(namesApproval("내일 해", { title: "언제 배포할까요?", options: [] }, { note: "내일 해" })).toBe(true);
  });

  test("높임말, 줄인 말, '될 것 같아'로 끝나는 승인도 드러난다", () => {
    for (const words of ["배포하셔도 됩니다", "배포해도 될 것 같아", "배포하면 될 듯", "배포해주셔도 돼요", "배포하는 걸로 하자", "배포하도록 해", "배포 고고", "배포 ㄱ", "배포 네", "배포까지 다 해", "배포 먼저 해"]) expect(said(words, DEPLOY)).toEqual({ words, ok: true });
    for (const words of ["싹 지워", "그래 지워버려", "지워도 됨", "지우셔도 돼요", "지웁시다", "삭제해도 무방해"]) expect(said(words, DELETE)).toEqual({ words, ok: true });
    for (const words of ["사도 돼", "사 줘", "결제하시면 됩니다"]) expect(said(words, PAY)).toEqual({ words, ok: true });
  });

  test("고른 선택지를 말해도 된다. 글로 답하는 카드는 대표가 쓴 말 그대로면 된다", () => {
    const when = card("배포 시각", "오늘 저녁", "내일 아침");
    expect([namesApproval("오늘 저녁으로 해 줘", when, GO), namesApproval("오늘 저녁", when, GO), namesApproval("응 그렇게 해", when, GO)]).toEqual([true, true, false]);
    const open: ConsentCard = { title: "언제 배포할까요?", options: [] };
    expect(namesApproval("모레 오전 10시에", open, { note: "모레 오전 10시에" })).toBe(true);
    expect(namesApproval("응 좋아", open, { note: "모레 오전 10시에" })).toBe(false);
    expect(namesApproval("응", open, { note: "응" })).toBe(false);
    // 선택지 없이 할지 묻는 카드에 '추천대로 해 주세요'를 그대로 옮겨도 무엇을 승인하는지는 없다.
    const plain: ConsentCard = { title: "운영 자료를 초기화할까요?", options: [] };
    for (const words of ["추천대로 해 주세요", "그렇게 진행해 주시면 됩니다", "빨리 해 줘"]) expect({ words, ok: namesApproval(words, plain, { note: words }) }).toEqual({ words, ok: false });
    expect(namesApproval("회원 표만 비우고 나머지는 남겨", plain, { note: "회원 표만 비우고 나머지는 남겨" })).toBe(true);
  });

  test("정해졌다고 닫는 말(ask_close)도 무엇을 승인하는지 있어야 한다", () => {
    const words = (text: string) => settlesRisky(text, DEPLOY as Decision);
    expect(["추천대로 진행해 줘", "좋아 그렇게 하자", "응 그리고 색도 바꿔 줘"].map(words)).toEqual([false, false, false]);
    expect(["배포까지 다 해", "아니 하지 마", "배포는 나중에 하자", "보류하자"].map(words)).toEqual([true, true, true, true]);
    expect(settlesRisky("좋아 그렇게 하자", card("첫 화면 색", "파랑", "초록") as Decision)).toBe(true);
    const items = [{ id: "1", title: "첫 화면 색", options: [{ k: "go", label: "파랑" }], rec: "go", recReason: "" }, { id: "2", title: "오래된 백업 정리", options: [{ k: "go", label: "삭제" }, { k: "no", label: "그대로 두기" }], rec: "go", recReason: "", irreversible: true }];
    expect([settlesRisky("추천대로 진행해 줘", { title: "마무리", options: [], items }), settlesRisky("백업은 삭제해 줘", { title: "마무리", options: [], items })]).toEqual([false, true]);
  });

  test("같은 말로 승인될 다른 결재가 있으면 이 결재를 가리켜야 한다", () => {
    const shop = card("상점 화면을 배포할까요?", "배포하기"), first = card("로그인 화면을 배포할까요?", "배포하기");
    expect([pointsHere("배포해", shop, [], false), pointsHere("배포해", shop, [first], false), pointsHere("배포해", shop, [first], true)]).toEqual([true, false, true]);
    expect([pointsHere("상점 배포해", shop, [first], false), pointsHere("로그인 배포해", shop, [first], true), pointsHere("둘 다 배포해", shop, [first], false)]).toEqual([true, false, true]);
  });
});

const codeOf = async (run: () => Promise<unknown>): Promise<string | null> => { try { await run(); return null; } catch (e) { return e instanceof ApiError ? e.code ?? null : String(e); } };
/** 대표가 말하고 비서가 그 글을 받는다. 비서가 앞 턴이나 소식 턴에 있으면 끝낸다. */
async function says(t: Awaited<ReturnType<typeof secretaryOn>>, text: string, replyToMessageId?: string) {
  const message = await t.orch.sendUserMessage(t.project.id, { text, ...(replyToMessageId ? { replyToMessageId } : {}) });
  await until(() => {
    if (t.runner.textsTo(t.secretary.id).some(x => x.includes(message.id))) return true;
    if (t.runner.isBusy(t.secretary.id)) t.runner.end(t.secretary.id);
    return false;
  }, "비서가 받음");
  return message;
}
async function world(cards: { title: string; go: string; no?: string }[] = [{ title: "새 첫 화면을 배포할까요?", go: "배포하기" }]) {
  const t = await secretaryOn(), worker = await withWorker(t);
  const open: Decision[] = [];
  for (const { title, go, no } of cards) open.push((await t.orch.registerAsk(t.store.requireMember(worker.id), { title, options: [{ k: "go", label: go }, { k: "no", label: no ?? "나중에" }], rec: "go" })).decision);
  const now = (i = 0) => t.store.requireDecision(open[i]!.id);
  const rest = () => { if (t.runner.isBusy(t.secretary.id)) t.runner.end(t.secretary.id); };
  /** 대표가 말하고 비서가 그 글로 답한다. */
  const relay = async (words: string, input: Record<string, unknown> = { choice: "go" }, i = 0) => {
    rest();
    const message = await says(t, words);
    return codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: open[i]!.id, sourceMessageId: message.id, ...input }));
  };
  /** 비서가 그 결재를 달아 묻는다. */
  const asks = async (title: string, choices: string[], i = 0) => {
    if (!t.runner.isBusy(t.secretary.id)) await says(t, "결재 남은 거 뭐 있어");
    const post = await t.call(t.secretary, "post", { kind: "진행", title, choices, decision_id: open[i]!.id });
    if (post.isError) throw new Error(post.text);
    rest();
    return t.store.listMessages(t.project.id).findLast(m => m.memberId === t.secretary.id && m.title === title)!;
  };
  return { ...t, worker, open, now, relay, asks, rest };
}

describe("비서가 옮기는 한 건의 답", () => {
  test("짧은 말로는 카드가 열린 채 남고 되묻는 방법을 받는다. 무엇을 승인하는지 말하면 닫힌다", async () => {
    const t = await world();
    for (const words of ["응", "ㅇㅇ", "좋아", "ok", "응, 그리고 버튼 색도 바꿔 줘"]) expect({ words, code: await t.relay(words) }).toEqual({ words, code: "decision_item_confirm" });
    expect(t.now().status).toBe("open");
    t.rest();
    const message = await says(t, "그래"), refused = await t.call(t.secretary, "decision_answer", { decision_id: t.open[0]!.id, choice: "go", source_message_id: message.id });
    expect(refused.isError).toBe(true);
    for (const part of ["무엇을 승인하는지 한 문장으로", `decision_id(${t.open[0]!.id})`, "카드의 버튼"]) expect(refused.text).toContain(part);
    expect(await t.relay("배포 승인해")).toBeNull();
    expect(t.now()).toMatchObject({ choice: "go", answeredBy: "secretary", answerQuote: "배포 승인해" });
  });

  test("거절과 안전한 선택지, 보통 결재는 짧은 말로 닫힌다", async () => {
    const t = await world([{ title: "새 첫 화면을 배포할까요?", go: "배포하기" }, { title: "쓰지 않는 사진을 삭제할까요?", go: "삭제하기", no: "그대로 두기" }, { title: "결제 버튼 색", go: "파랑", no: "초록" }]);
    expect(await t.relay("아니", { choice: "no" })).toBeNull();
    expect(await t.relay("응 그냥 둬", { choice: "no" }, 1)).toBeNull();
    expect(await t.relay("응", {}, 2)).toBe("decision_answer_empty");
    expect(await t.relay("응", { choice: "go" }, 2)).toBeNull();
    const notes = await world();
    expect(await notes.relay("아니 하지 마", { note: "하지 않습니다" })).toBeNull();
  });

  test("비서가 그 결재를 달아 물었어도 '네'로는 안 되고, 그 일이 적힌 단추를 누르거나 말하면 된다", async () => {
    const t = await world();
    await t.asks("새 첫 화면을 지금 배포할까요?", ["네", "아니요"]);
    expect(await t.relay("네")).toBe("decision_item_confirm");
    await t.asks("새 첫 화면을 운영에 올리는 것을 승인하시나요?", ["배포하기", "나중에"]);
    expect(await t.relay("배포하기")).toBeNull();
  });

  test("PM 이 '정해졌다'로 닫는 길도 같다", async () => {
    const t = await world([{ title: "새 첫 화면을 배포할까요?", go: "배포하기" }]);
    t.rest();
    await says(t, "추천대로 진행해 줘");
    const close = (quote: string) => codeOf(() => t.orch.closeAsk(t.store.requireMember(t.worker.id), { id: t.open[0]!.id, kind: "decided", reason: "대표가 정함", userQuote: quote }));
    expect(await close("추천대로 진행해 줘")).toBe("decision_item_confirm");
    expect(t.now().status).toBe("open");
    await says(t, "새 첫 화면 배포해 줘");
    expect(await close("새 첫 화면 배포해 줘")).toBeNull();
    expect(t.now().status).toBe("closed");
  });

  test("거절한 말로 '배포하기'라고 적어 닫지 못한다", async () => {
    const t = await world();
    expect(await t.relay("아니 하지 마", { note: "배포해 주세요" })).toBe("decision_item_confirm");
    expect(t.now().status).toBe("open");
  });

  test("비서 글에 단 답장도 같다", async () => {
    const t = await world(), question = await t.asks("새 첫 화면을 배포할까요?", ["배포하기", "나중에"]);
    const reply = async (text: string) => {
      t.rest();
      const message = await says(t, text, question.id);
      return codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: t.open[0]!.id, choice: "go", sourceMessageId: message.id }));
    };
    expect(await reply("좋아요")).toBe("decision_item_confirm");
    expect(await reply("배포해도 돼요")).toBeNull();
  });

  test("배포 결재 둘이 열려 있으면 어느 것인지 말해야 한다. '둘 다'는 둘 다이고, 하나만 남으면 '배포해'로 된다", async () => {
    const two = [{ title: "상점 화면을 배포할까요?", go: "배포하기" }, { title: "로그인 화면을 배포할까요?", go: "배포하기" }, { title: "첫 화면 색", go: "파랑", no: "초록" }];
    const t = await world(two);
    expect(await t.relay("배포해")).toBe("decision_item_confirm");
    expect(await t.relay("상점 화면 배포해", { choice: "go" }, 1)).toBe("decision_item_confirm");
    expect(await t.relay("상점 화면 배포해")).toBeNull();
    expect(await t.relay("배포해", { choice: "go" }, 1)).toBeNull();
    const both = await world(two);
    both.rest();
    const message = await says(both, "둘 다 배포해 줘");
    for (const i of [0, 1]) expect(await codeOf(() => both.orch.answerDecisionAsSecretary(both.secretary, { decisionId: both.open[i]!.id, choice: "go", sourceMessageId: message.id }))).toBeNull();
    // 보통 결재는 다른 결재가 몇 개 열려 있든 그대로다.
    expect(await both.relay("좋아", { choice: "go" }, 2)).toBeNull();
  });

  test("앱에서 누르는 답은 그대로 된다", async () => {
    const t = await world(), api = await httpApi(t);
    expect((await api("POST", `/api/decisions/${t.open[0]!.id}/answer`, { choice: "go" })).status).toBe(200);
    expect(t.now()).toMatchObject({ choice: "go" });
    expect(t.now().answeredBy ?? "owner").not.toBe("secretary");
  });
});

describe("비서가 옮기는 목록 결재의 답", () => {
  const items = [{ title: "첫 화면 색", options: [{ k: "go", label: "파랑" }, { k: "no", label: "초록" }], rec: "go", rec_reason: "로고와 맞습니다" },
    { title: "오래된 백업 정리", options: [{ k: "go", label: "삭제" }, { k: "no", label: "그대로 두기" }], rec: "go", rec_reason: "석 달 넘게 쓰지 않았습니다", irreversible: true }];
  async function list() {
    const t = await secretaryOn(), worker = await withWorker(t);
    const made = await t.call(worker, "ask", { title: "마무리", detail: "두 가지를 정해야 합니다", items });
    if (made.isError) throw new Error(made.text);
    const decision = t.store.listOpenDecisions(t.project.id)[0]!;
    const rest = () => { if (t.runner.isBusy(t.secretary.id)) t.runner.end(t.secretary.id); };
    const relay = async (words: string, id: string, choice = "go", quote = words) => {
      rest();
      const message = await says(t, words);
      return codeOf(() => t.orch.answerDecisionAsSecretary(t.secretary, { decisionId: decision.id, sourceMessageId: message.id, items: [{ id, choice, quote }] }));
    };
    const asks = async (title: string, choices: string[]) => {
      if (!t.runner.isBusy(t.secretary.id)) await says(t, "뭐 남았어");
      const post = await t.call(t.secretary, "post", { kind: "진행", title, choices });
      if (post.isError) throw new Error(post.text);
      rest();
    };
    return { ...t, relay, asks, answers: () => t.store.requireDecision(decision.id).items!.map(i => i.answer?.choice ?? null) };
  }

  test("되돌릴 수 없는 항목은 그 항목 하나를 물었어도 '응'으로는 안 되고, '지워도 돼'면 된다", async () => {
    const t = await list();
    await t.asks("2번 오래된 백업 정리를 할까요?", ["네", "아니요"]);
    expect(await t.relay("응", "2")).toBe("decision_item_confirm");
    await t.asks("2번 오래된 백업 정리를 할까요?", ["네", "아니요"]);
    expect(await t.relay("지워도 돼", "2")).toBeNull();
    expect(t.answers()).toEqual([null, "go"]);
  });

  test("항목 이름이 나와도 되묻거나 다른 일을 시킨 말이면 안 된다. 번호를 대고 정하면 된다", async () => {
    const t = await list();
    expect(await t.relay("백업 정리하면 어떻게 돼?", "2")).toBe("decision_item_confirm");
    expect(await t.relay("백업 정리 전에 목록부터 보여 줘", "2")).toBe("decision_item_confirm");
    expect(await t.relay("2번은 추천대로", "2")).toBeNull();
  });

  test("그대로 두는 쪽과 보통 항목은 짧은 말로 된다", async () => {
    const t = await list();
    await t.asks("2번 오래된 백업 정리를 할까요?", ["네", "아니요"]);
    expect(await t.relay("아니", "2", "no")).toBeNull();
    await t.asks("1번 첫 화면 색은 파랑으로 할까요?", ["네", "아니요"]);
    expect(await t.relay("응", "1")).toBeNull();
    expect(t.answers()).toEqual(["go", "no"]);
  });
});
