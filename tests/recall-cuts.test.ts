// 0.4.0 지난 글을 비서에게 다시 실을 때의 안전 바닥: 잊으라고 한 말 가리기, 말로 적은 비밀번호 가리기, 옛말로 결정과 요청을 만들지 못하게 하기. 시험 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { removeOwnerMemory } from "../server/owner-memory.ts";
import { USAGE_RESUME_TEXT, usageModelResumeText } from "../server/api-outage.ts";
import { repeatedAsk } from "../server/opener-signals.ts";
import { projectRules, takeMemoryNotice } from "../server/project-rules.ts";
import { cutsOf, cutSaid, cutWhole, quoteStays, recallable } from "../server/recall-cuts.ts";
import { hasSecret, hideSecrets } from "../server/said-secrets.ts";
import { RESTART_RESUME_TEXT } from "../server/restart-wake.ts";
import type { Message } from "../shared/types.ts";
import { ownerSays, secretaryOn, started, until } from "./secretary-fixture.ts";
import { capabilities } from "./fixtures/capabilities.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });

async function world() {
  const t = await secretaryOn();
  const said = (body: string, extra: Record<string, unknown> = {}) => t.store.createMessage({ projectId: t.project.id, who: "대표", kind: "지시", mine: true, body, ...extra });
  const answer = (body: string, to: Message, extra: Record<string, unknown> = {}) => t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body, replyTo: to.id, ...extra } as never);
  const use = async (name: string, args: Record<string, unknown>) => { const r = await t.call(t.secretary, name, args); return r.isError ? { error: r.text } : JSON.parse(r.text) as Record<string, any>; };
  const shown = (m: Message) => recallable(t.store.db.query("SELECT title, body, recall_cuts_json FROM messages WHERE id = ?").get(m.id) as never)?.body.replace(/\s+/g, " ").trim() ?? null;
  const age = (m: Message, hours: number) => t.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(new Date(Date.now() - hours * 3_600_000).toISOString(), m.id);
  return { ...t, said, answer, use, shown, age };
}

describe("가리기", () => {
  test("문장째 가리고 나머지는 남긴다. 자리를 못 찾으면 글 전체다. 가릴 것이 없으면 원문 그대로다", async () => {
    const t = await world(), m = t.said("로그인 화면을 고쳐 줘. 월요일마다 병원에 가니까 오전엔 답이 늦어. 색은 파랑으로");
    expect(t.shown(m)).toBe(m.body);
    cutSaid(t.store, m.id, "월요일마다 병원에 가");
    expect(t.shown(m)).toBe("로그인 화면을 고쳐 줘. 색은 파랑으로");
    cutSaid(t.store, m.id, "색은 파랑");
    expect(t.shown(m)).toBe("로그인 화면을 고쳐 줘.");
    expect(cutsOf(t.store, m.id)).toHaveLength(1);
    expect([quoteStays(t.store, m.id, "로그인 화면을 고쳐 줘"), quoteStays(t.store, m.id, "병원에 가니까"), quoteStays(t.store, m.id, "없는 말")]).toEqual([true, false, false]);
    cutSaid(t.store, m.id, "여기에 없는 말");
    expect([t.shown(m), cutsOf(t.store, m.id)]).toEqual([null, "all"]);
    // 대화의 글은 그대로다.
    expect(t.store.requireMessage(m.id).body).toBe(m.body);
    // 깨진 값은 글 전체를 가린다.
    for (const raw of ["{", "[[0]]", '"x"']) expect(recallable({ body: "글", recall_cuts_json: raw })).toBeNull();
    cutWhole(t.store, []);
  });

  test("기억을 지우면 근거가 된 문장과 그 답을 가린다. 고치기 전의 말과 지우라고 한 문장도 함께다", async () => {
    const t = await world(), old = t.said("앞으로 보고는 아침에 해 줘");
    const made = await t.use("remember", { action: "add", text: "보고는 아침에", source_message_id: old.id, user_quote: old.body });
    const first = t.answer("기억해 둘게요: 보고는 아침에", old);
    t.store.setMessageOwnerMemory([first.id], { id: made.memory.id, change: "added", text: "보고는 아침에" });
    const now = t.said("첫 화면은 좋네. 아니다 앞으로 보고는 저녁에 해 줘");
    await t.use("remember", { action: "update", memory_id: made.memory.id, text: "보고는 저녁에", source_message_id: now.id, user_quote: "앞으로 보고는 저녁에 해 줘" });
    const second = t.answer("네, 저녁에 드릴게요", now), other = t.answer("다른 답이에요", t.said("다른 말"));
    const ask = t.said("보고 시간 얘기는 잊어 줘. 그리고 색은 파랑으로");
    expect(await t.use("remember", { action: "remove", memory_id: made.memory.id, source_message_id: ask.id, user_quote: "보고 시간 얘기는 잊어 줘" })).toHaveProperty("removed");
    expect([old, first, second].map(t.shown)).toEqual([null, null, null]);
    expect(t.shown(now)).toBe("첫 화면은 좋네.");
    expect(t.shown(ask)).toBe("그리고 색은 파랑으로");
    expect(t.shown(other)).toBe("다른 답이에요");
  });

  test("앱에서 지워도 같다. 300자에서 잘린 인용은 그 문장 끝까지 가린다", async () => {
    const t = await world(), long = `앞으로 보고는 ${"아주 ".repeat(120)}짧게 해 줘`, m = t.said(`${long}. 색은 파랑으로`);
    const made = await t.use("remember", { action: "add", text: "보고는 짧게", source_message_id: m.id, user_quote: long });
    expect(Array.from((t.store.db.query("SELECT quote FROM owner_memories").get() as { quote: string }).quote)).toHaveLength(300);
    removeOwnerMemory(t.store, made.memory.id);
    expect(t.shown(m)).toBe("색은 파랑으로");
  });

  test("잊으라고 한 글에 한 답도 가린다. 가린 자리가 없는 글의 답은 그대로다", async () => {
    const t = await world(), m = t.said("앞으로 보고는 짧게 해 줘"), made = await t.use("remember", { action: "add", text: "보고는 짧게", source_message_id: m.id, user_quote: m.body });
    const plain = await ownerSays(t, "오늘 뭐 했어?");
    await t.call(t.secretary, "post", { kind: "알림", title: "로그인을 고쳤어요" });
    t.runner.end(t.secretary.id);
    await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝");
    const ask = await ownerSays(t, "보고 길이 얘기는 잊어 줘");
    await t.use("remember", { action: "remove", memory_id: made.memory.id, source_message_id: ask.id, user_quote: ask.body });
    await t.call(t.secretary, "post", { kind: "알림", title: "보고를 짧게 하라는 말은 다시 꺼내지 않을게요" });
    const answers = (to: Message) => t.store.db.query("SELECT recall_cuts_json AS cuts FROM messages WHERE reply_to = ?").all(to.id);
    expect(answers(plain)).toEqual([{ cuts: null }]);
    expect(answers(ask)).toEqual([{ cuts: '"all"' }]);
  });

  test("전달이 끝난 기억 목록도 비운다. 줄과 다른 글은 남는다", async () => {
    const t = await world(), m = t.said("앞으로 보고는 짧게 해 줘"), made = await t.use("remember", { action: "add", text: "보고는 짧게", source_message_id: m.id, user_quote: m.body });
    t.store.db.query("INSERT INTO project_rule_notices (member_id, project_id, kind, created_at) VALUES (?, ?, 'memory', '')").run(t.secretary.id, t.project.id);
    const notice = takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))!, other = t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", text: "[시스템] 다른 글: 보고는 짧게", wake: false });
    for (const d of [notice, other]) t.store.db.query("UPDATE deliveries SET status = 'delivered' WHERE id = ?").run(d.id);
    removeOwnerMemory(t.store, made.memory.id);
    expect(t.store.getDelivery(notice.id)?.text).toBe("[시스템] 지난 기억 목록(비움)");
    expect(t.store.getDelivery(other.id)?.text).toContain("보고는 짧게");
  });
});

test("되풀이한 부탁을 제안할 때 잊으라고 한 글은 세지 않는다", async () => {
  const t = await world(), days = (body: string) => [2, 1, 0].map(day => { const m = t.said(body); t.age(m, day * 24); return m.id; });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, found = () => repeatedAsk({ store: t.store, busy: () => false }, t.project.id, Date.now(), zone)?.base.body;
  const ids = days("한빛상사 자리 났는지 확인해 줘");
  expect(found()).toBe("한빛상사 자리 났는지 확인해 줘");
  cutWhole(t.store, ids);
  expect(found()).toBeUndefined();
});

describe("비밀 값", () => {
  test("한국어로 말한 비밀번호의 값을 가린다. 자리만 남는다", () => {
    for (const [text, shown] of [
      ["관리자 비밀번호는 hello1234야", "관리자 비밀번호는 ••••야"],
      ["비번 qwer1234!", "비번 ••••"],
      ["인증번호 482913", "인증번호 ••••"],
      ["비번은 a1b2, 예전 것은 c3d4였어", "비번은 ••••, 예전 것은 ••••였어"],
      ["비밀번호는 sunflower고 아이디는 admin이야. 배포해 줘", "비밀번호는 ••••. 배포해 줘"],
      ["비번은 해바라기꽃이야", "비번은 ••••"],
      ["비밀번호를 sunflower로 바꿔 줘", "비밀번호를 ••••로 바꿔 줘"],
      ["와이파이 비번 hello-world", "와이파이 비번 ••••"],
      ["오늘 qwer1234!로 비번 바꿨어", "오늘 ••••로 비번 바꿨어"],
      ["PW: qwer1234", "PW: ••••"], ["pw qwer1234!", "pw ••••"], ["와이파이 PW는 sunflower야", "와이파이 PW는 ••••"],
      ["OTP 482913", "OTP ••••"], ["인증번호 482 913", "인증번호 ••••"], ["보안 코드는 48-29-13이야", "보안 코드는 ••••이야"], ["482913이 인증번호야", "••••이 인증번호야"],
      ["비 번 은 qwer1234", "비 번 은 ••••"], ["비 밀 번 호: hello1234", "비 밀 번 호: ••••"], ["비번은 q w e r 1 2 3 4", "비번은 ••••"],
      ["암호 해바라기", "암호 ••••"], ["비번 무지개야. 기억해 줘", "비번 ••••야. 기억해 줘"], ["password hunter", "password ••••"], ["wifi 비번 sunflower랑 같아", "wifi 비번 ••••랑 같아"],
      ["비밀번호: correct horse battery\n둘째 줄", "비밀번호: ••••\n둘째 줄"],
    ] as const) expect(hideSecrets(text)).toBe(shown);
  });
  test("전화번호, 계좌번호, 날짜, 토큰의 양과 비밀번호를 두고 한 말은 그대로다", () => {
    for (const text of ["전화번호는 010-0000-1234, 계좌는 110-222-333333", "비밀번호 규칙은 2026-12-24부터 8자 이상", "토큰 40000개 넘으면 압축해", "토큰이 모자라서 줄였어", "비밀번호는 채팅에 적지 마", "비번 reset 화면 어떻게 됐어?", "2026년 비밀번호 정책", "비밀번호 화면 고쳐 줘",
      "준비 번호 1234번", "비 번개 1234", "OTP 화면은 2026년에 만들자", "인증번호를 010-0000-1234로 보내 줘", "010-0000-1234로 인증번호 보내 줘", "비밀번호 바꾼 날은 2026-12-24 8시", "토큰 40 000개", "비밀번호 찾기", "비번 알려줘", "암호 초기화", "비번 바꿨어", "password reset", "please fix the password field.", "password reset이 안 돼"]) expect(hideSecrets(text)).toBe(text);
  });
  test("표에 적은 값도 가린다. 머리 줄에 이름이 있으면 그 아래 칸이고, 상태나 규칙을 적은 칸과 다른 칸은 그대로다", () => {
    for (const [text, shown] of [
      ["| 항목 | 값 |\n|---|---|\n| 관리자 비밀번호 | sunflower-moon |\n| 와이파이 암호 | 해바라기 꽃밭 |\n| 주소 | admin.example |", "| 항목 | 값 |\n|---|---|\n| 관리자 비밀번호 | •••• |\n| 와이파이 암호 | •••• |\n| 주소 | admin.example |"],
      ["| 계정 | **비밀번호** | 쓰는 곳 |\n|:--|:-:|--:|\n| a | mypassword | 창고 |\n| b | 4자리 1234 | 현관 |\n| c | 없음 | - |", "| 계정 | **비밀번호** | 쓰는 곳 |\n|:--|:-:|--:|\n| a | •••• | 창고 |\n| b | •••• | 현관 |\n| c | 없음 | - |"],
      ["계정 | 비밀번호\n--- | ---\nadmin | moonflower", "계정 | 비밀번호\n--- | ---\nadmin | ••••"], ["| 계정 | 비밀번호 |\n| admin | moonflower |", "| 계정 | 비밀번호 |\n| admin | •••• |"],
      ["| 받은 이 | 인증번호 |\n|---|---|\n| 가 | 482913 |\n| 나 | 문자로 보냄 |", "| 받은 이 | 인증번호 |\n|---|---|\n| 가 | •••• |\n| 나 | 문자로 보냄 |"],
      ["| 서비스 | 토큰 |\n|---|---|\n| 결제 | abcd-efgh |\n| 배송 | 40000 |\n| 알림 | 만료됨 |", "| 서비스 | 토큰 |\n|---|---|\n| 결제 | •••• |\n| 배송 | 40000 |\n| 알림 | 만료됨 |"],
    ] as const) { expect(hideSecrets(text)).toBe(shown); expect(hasSecret(text)).toBe(true); }
    for (const text of ["| 할 일 | 상태 | 맡은 이 |\n|---|---|---|\n| 비밀번호 찾기 화면 | 완료 | 화면 |\n| 비밀번호 | 진행 중 | - |", "| 이름 | 자료형 |\n|---|---|\n| password | string |", "| 규칙 | 내용 |\n|---|---|\n| 비밀번호 | 8자 이상 |", "cat list | grep password | head -3", "| 업체 | 한 상자 |\n|---|---|\n| 가람운송 | 3,100원 |"]) expect(hideSecrets(text)).toBe(text);
    const long = performance.now(); hideSecrets(`|비밀번호|\n|${"- ".repeat(30_000)}x`); hideSecrets(`비밀번호 ${"|".repeat(60_000)}`);
    expect(performance.now() - long).toBeLessThan(2_000);
  });
  test("가리는 값은 기억에도 적지 않는다", () => {
    for (const text of ["와이파이 PW는 qwer1234", "은행 OTP 482913", "은행 OTP 482 913", "금고 암호 해바라기", "와이파이 비번 sunflower", "비 번 은 qwer1234"]) expect({ text, secret: hasSecret(text) }).toEqual({ text, secret: true });
    for (const text of ["OTP 화면은 2026년에 만든다", "인증번호는 문자로 보낸다", "비밀번호 찾기 화면은 나중에 만든다", "준비 번호는 1234번"]) expect({ text, secret: hasSecret(text) }).toEqual({ text, secret: false });
  });
  test("찾기를 끈 판의 이어받기에서는 글자를 바꾸지 않는다", () => {
    expect(recallable({ body: "비번 qwer1234!" }, { secrets: false })).toEqual({ title: "", body: "비번 qwer1234!" });
  });
});

describe("옛말은 허락이 아니다", () => {
  test("비서의 결정: 12시간이 지난 말로는 더하지도 빼지도 못한다. 번호로든 인용으로든 같다", async () => {
    const t = await world(), body = "결제는 카드만 받는 것으로 하자", old = t.said(body), rules = () => projectRules(t.store).list(t.project.id);
    t.age(old, 13);
    for (const from of [{ source_message_id: old.id }, { user_quote: body }]) expect((await t.call(t.secretary, "rule", { action: "add", text: "카드만 받는다", ...from })).text).toContain("지난 말은 지금 하라는 말이 아닙니다");
    expect(rules()).toEqual([]);
    const now = t.said(body);
    expect((await t.call(t.secretary, "rule", { action: "add", text: "카드만 받는다", source_message_id: now.id })).isError).toBeFalsy();
    t.age(now, 13);
    expect((await t.call(t.secretary, "rule", { action: "remove", id: rules()[0]!.id, source_message_id: now.id })).isError).toBe(true);
    expect(rules()).toHaveLength(1);
  });

  test("끊긴 턴을 13시간 뒤에 이어 가면 그 턴에 받은 글은 지금 받은 말이다. 더 앞 턴의 글과 이어가기가 아닌 턴은 아니다", async () => {
    const t = await world(), ended = async () => { t.runner.end(t.secretary.id); await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝"); };
    const system = async (text: string) => { t.store.enqueue({ projectId: t.project.id, memberId: t.secretary.id, kind: "system", text, wake: true }); await t.orch.pump(t.secretary.id); await until(() => t.runner.isBusy(t.secretary.id), "새 턴"); };
    const ask = async (m: Message) => (await t.call(t.secretary, "request", { action: "create", source_message_ids: [m.id], reply: "네, 전할게요" })).text;
    const before = await ownerSays(t, "가입 화면 글씨를 키워 줘"); await ended();
    const cut = await ownerSays(t, "로그인 화면 색을 파랑으로 바꿔 줘"); await ended();
    t.age(before, 14); t.age(cut, 13);
    // 이어 가다 다시 한도에 걸리고, 모델을 바꿔 또 이었다.
    for (const text of [USAGE_RESUME_TEXT, RESTART_RESUME_TEXT]) { await system(text); await ended(); }
    await system("[시스템] 다른 알림");
    expect(await ask(cut)).toContain("지난 말은 지금 하라는 말이 아닙니다");
    await ended();
    const again = await ownerSays(t, "첫 화면 문구를 짧게 줄여 줘"); await ended(); t.age(again, 13);
    await system(USAGE_RESUME_TEXT); await ended(); await system(usageModelResumeText("다른 모델"));
    expect(await ask(before)).toContain("지난 말은 지금 하라는 말이 아닙니다");
    expect(await ask(again)).not.toContain("지난 말은");
    expect(t.store.db.query("SELECT COUNT(*) AS n FROM owner_requests").get()).toEqual({ n: 1 });
  });

  test("비서가 다시 묻고 대표가 좋다고 하면 그 물음과 답이 근거다", async () => {
    const t = await world(), old = t.said("결제는 카드만 받는 것으로 하자");
    t.age(old, 200);
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body: "카드만 받는 것으로 정할까요?", choices: ["네, 그렇게요", "아니요"] });
    await Bun.sleep(3);
    const yes = t.said("네, 그렇게요");
    expect((await t.call(t.secretary, "rule", { action: "add", text: "카드만 받는다", source_message_id: yes.id })).isError).toBeFalsy();
    expect(projectRules(t.store).list(t.project.id)[0]!.quote).toContain("카드만 받는 것으로 정할까요?");
  });

  test("요청 만들기·덧붙임·취소: 근거 가운데 하나는 새 말이어야 한다. 거절하면 대표에게 남긴 말도 없다", async () => {
    const t = await world(), old = t.said("서버에 배포해 줘"), count = () => t.store.db.query("SELECT COUNT(*) n FROM messages WHERE member_id = ?").get(t.secretary.id);
    t.age(old, 30);
    const ask = (args: Record<string, unknown>) => t.call(t.secretary, "request", { reply: "네, 전할게요", ...args }), before = count();
    expect((await ask({ action: "create", source_message_ids: [old.id] })).text).toContain("지난 말은");
    expect(count()).toEqual(before);
    const now = t.said("지난번 그 배포 지금 해 줘"), made = await ask({ action: "create", source_message_ids: [now.id, old.id] });
    expect(made.isError).toBeFalsy();
    const id = (t.store.db.query("SELECT id FROM owner_requests").get() as { id: string }).id, older = t.said("문구도 바꿔 줘");
    t.age(older, 30);
    expect((await ask({ action: "amend", request_id: id, source_message_ids: [older.id] })).text).toContain("지난 말은");
    expect((await ask({ action: "cancel", request_id: id, source_message_ids: [older.id] })).text).toContain("지난 말은");
    expect((await ask({ action: "cancel", request_id: id, source_message_ids: [t.said("그 배포 취소해 줘").id] })).isError).toBeFalsy();
  });

  test("오래 기다렸다가 이번 턴에 받은 글은 새 말이다", async () => {
    const t = await world(), m = await ownerSays(t, "앞으로 색은 파랑으로 해 줘");
    t.age(m, 40);
    expect((await t.call(t.secretary, "rule", { action: "add", text: "색은 파랑", source_message_id: m.id })).isError).toBeFalsy();
  });

  test("찾기를 끈 판과 총괄은 예전 그대로다", async () => {
    ready.recall = false;
    const t = await world(), old = t.said("결제는 카드만 받는 것으로 하자");
    t.age(old, 300);
    expect((await t.call(t.secretary, "rule", { action: "add", text: "카드만 받는다", source_message_id: old.id })).isError).toBeFalsy();
    ready.recall = true;
    const plain = await started(), body = "앞으로 색은 파랑으로 해 줘", said = plain.store.createMessage({ projectId: plain.project.id, who: "대표", kind: "지시", mine: true, body });
    plain.store.db.query("UPDATE messages SET at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(said.id);
    expect((await plain.call(plain.pm, "rule", { action: "add", text: "색은 파랑", user_quote: body })).isError).toBeFalsy();
  });
});
