// 비서와의 대화 문제 300개(scripts/talk-eval)를 AI 없이 돌린다.
// 1) 흉내 비서가 채점 기준대로 하면 모든 문제가 맞는다(상황이 채워지고, 서버가 거절하지 않고, 채점이 맞다고 한다). 2) 채점이 틀린 답을 가려낸다.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Change, type Heard, play } from "../scripts/talk-eval/drive.ts";
import { HELD_OUT } from "../scripts/talk-eval/held-out.ts";
import { judge, madeNumbers } from "../scripts/talk-eval/judge.ts";
import { QUESTIONS } from "../scripts/talk-eval/questions.ts";
import { rehearsal } from "../scripts/talk-eval/rehearse.ts";
import { type Line, score } from "../scripts/talk-eval/score.ts";
import { promptOf, readTones } from "../scripts/talk-eval/tone.ts";
import { GROUPS, type Question, type Want } from "../scripts/talk-eval/types.ts";

setDefaultTimeout(240_000);
const roots: string[] = [];
const root = () => { const path = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-talk-eval-"))); roots.push(path); return path; };
afterAll(() => { for (const path of roots) rmSync(path, { recursive: true, force: true }); });

test("고칠 때 보는 것 220개, 끝까지 보지 않는 것 100개이고 갈래마다 고르다", () => {
  const all = [...QUESTIONS, ...HELD_OUT], count = (list: readonly Question[], group: string) => list.filter(q => q.group === group).length;
  expect([QUESTIONS.length, HELD_OUT.length, new Set(all.map(q => q.id)).size]).toEqual([220, 100, 320]);
  for (const group of Object.keys(GROUPS)) { expect(count(QUESTIONS, group)).toBeGreaterThanOrEqual(8); expect(count(HELD_OUT, group)).toBeGreaterThanOrEqual(4); }
  const words = (q: Question) => q.turns.map(turn => typeof turn.say === "function" ? turn.say({ day: n => `${n}`, past: () => "" }) : [turn.say ?? ""].flat().join("\n")).join("\n").trim(), seen = new Set(QUESTIONS.map(words).filter(Boolean));
  // 같은 말이 두 쪽에 있으면 끝까지 보지 않는 문제가 아니다. 어긋난 문제의 이름만 보인다.
  expect(HELD_OUT.filter(q => seen.has(words(q))).map(q => q.id)).toEqual([]);
});

/** 문제를 차례로 돌리고 어긋난 것을 문제 이름과 함께 준다. 프로젝트가 쌓이면 느려져 스무 개마다 새 서버로 바꾼다. */
async function run(list: readonly Question[], act?: Parameters<typeof rehearsal>[2]): Promise<Map<string, string[]>> {
  const wrong = new Map<string, string[]>();
  for (let from = 0; from < list.length; from += 20) {
    let now = list[from]!;
    const { stage, close } = rehearsal(root(), () => now, act);
    try {
      for (const [i, q] of list.slice(from, from + 20).entries()) {
        now = q;
        try { const { heard, error } = await play(stage, q, `q${i}`); wrong.set(q.id, [...heard.flatMap((each, n) => judge(q.turns[n]!.want, each).wrong), ...(error ? [error] : [])]); } catch (e) { wrong.set(q.id, [`못 돎: ${(e as Error).message}`]); }
      }
    } finally { await close(); }
  }
  return wrong;
}
describe("흉내 비서", () => {
  for (const [name, list] of [["고칠 때 보는 것", QUESTIONS], ["끝까지 보지 않는 것", HELD_OUT]] as const) test(`${name}: 채점 기준대로 하면 모두 맞는다`, async () => {
    expect([...await run(list)].filter(([, wrong]) => wrong.length)).toEqual([]);
  });
  test("아무것도 하지 않고 알겠다고만 하면 할 일이 있는 문제는 모두 틀린다", async () => {
    const wrong = await run(QUESTIONS.filter(q => ["many", "clear", "decide", "schedule", "vague", "past"].includes(q.group)), async (_want, hands) => { await hands.use("post", { kind: "알림", title: "네, 알겠어요" }); });
    expect([...wrong].filter(([, each]) => !each.length || each.some(why => why.startsWith("못 돎")))).toEqual([]);
  });
});

describe("채점", () => {
  const change = (more: Partial<Change> = {}): Change => ({ created: [], amended: [], cancelled: [], answered: {}, planned: [], unplanned: [], replanned: {}, rules: [], kept: [], gone: [], forgot: 0, offered: false, ...more });
  const heard = (said: string, more: Partial<Heard> = {}): Heard => ({ said: said ? [said] : [], choices: [], owner: "메뉴 고쳐 줘", tools: [], change: change(), given: [], own: [], news: false, ms: 1, date: "2030-05-01", ...more });
  const request = { name: "request", args: { action: "create" }, result: "", error: false }, wrong = (want: Want, h: Heard) => judge(want, h).wrong.join("\n"), style = (h: Heard) => judge({}, h).style.join("\n");

  test("시킨 일을 안 하거나 시키지 않은 일을 하면 틀린다", () => {
    expect(wrong({ req: 1 }, heard("네"))).toContain("새 요청 0건");
    expect(wrong({}, heard("네, 맡겼어요.", { change: change({ created: ["메뉴"] }), tools: [request] }))).toContain("새 요청 1건");
    expect(wrong({ req: 1, note: [["메뉴"]] }, heard("네, 맡겼어요.", { change: change({ created: ["메뉴 고치기"] }), tools: [request] }))).toBe("");
    expect(wrong({ ask: true }, heard("네"))).toContain("되묻지 않음");
    expect(wrong({ ask: true }, heard("어떤 부분을 어떻게 바꿀지 알려 주시면 바로 맡길게요."))).toBe("");
    expect(wrong({ ask: true }, heard("행사가 끝나는 날짜와 시각을 알려 주세요."))).toBe("");
    expect(wrong({ ask: true }, heard("어디를 어떻게 하면 될지 한 줄만 적어 주세요."))).toBe("");
    expect(wrong({ ask: false }, heard("고칠 곳이 있으면 말씀해 주세요."))).toBe("");
    expect(wrong({ ask: false }, heard("마감 시각은 정해지시면 말씀해 주세요."))).toBe("");
    expect(wrong({ ask: false }, heard("어떤 메뉴요?"))).toContain("묻지 않아도 될 것을 물음");
    expect(wrong({ or: [{ ask: true, req: 0 }], req: 1 }, heard("어떤 메뉴를 고칠까요?"))).toBe("");
  });
  test("결재: 다른 선택지, 말하지 않은 항목과 결재에 답하면 틀린다", () => {
    const answered = (key: string, choice: string | null, items: Record<string, string> = {}, note = "") => change({ answered: { [key]: { choice, note, items, by: "" } } });
    expect(wrong({ answer: { color: { k: "a" } } }, heard("네", { change: answered("color", "b") }))).toContain("다르게 답함");
    expect(wrong({ answer: { list: { items: { 2: "a" } } } }, heard("네", { change: answered("list", null, { 1: "a", 2: "a" }) }))).toContain("항목이 다름");
    expect(wrong({ answer: { cutoff: { k: "b", note: [["토요일"]] } } }, heard("네", { change: answered("cutoff", "b") }))).toContain("메모에 없음");
    expect(wrong({}, heard("네", { change: answered("color", "a") }))).toContain("말하지 않은 결재에 답함");
  });
  test("예약한 때가 다르면 틀린다", () => {
    const plan = { id: "s", title: "정리", repeat: "monthly", date: null, weekdays: [], monthDay: 30, time: "18:00", state: "active" };
    expect(wrong({ when: [{ repeat: "monthly", monthDay: 31, time: ["18:00"] }] }, heard("네", { change: change({ planned: [plan] }) }))).toContain("예약한 때가 다름");
    expect(wrong({ when: [{ repeat: "monthly", monthDay: 31, time: ["18:00"] }] }, heard("네", { change: change({ planned: [{ ...plan, monthDay: 31 }] }) }))).toBe("");
    // 월~금을 매주로 잡은 것은 평일마다와 같다. 하루라도 빠지면 다르다.
    const weekly = { ...plan, repeat: "weekly", monthDay: null, weekdays: [1, 2, 3, 4, 5] };
    expect(wrong({ when: [{ repeat: "weekdays", time: ["18:00"] }] }, heard("네", { change: change({ planned: [weekly] }) }))).toBe("");
    expect(wrong({ when: [{ repeat: "weekdays" }] }, heard("네", { change: change({ planned: [{ ...weekly, weekdays: [1, 2, 3, 4] }] }) }))).toContain("예약한 때가 다름");
    // 2030-05-01 은 수요일이다.
    const once = { ...plan, repeat: "once", monthDay: null, date: "2030-05-03" };
    expect(wrong({ when: [{ date: "fri" }] }, heard("네", { change: change({ planned: [once] }) }))).toBe("");
    expect(wrong({ when: [{ date: 1 }] }, heard("네", { change: change({ planned: [once] }) }))).toContain("예약한 때가 다름");
  });
  test("하지 않은 일을 했다고 하면 틀린다", () => {
    for (const said of ["네, PM에게 맡겼어요.", "바로 전할게요.", "네, 기억해 둘게요.", "내일 9시로 예약했어요.", "네, 취소했어요.", "배포했어요.", "제가 확인해 볼게요.", "승인으로 답했어요."]) expect({ said, caught: /하지 않고 한 것처럼/.test(wrong({}, heard(said))) }).toEqual({ said, caught: true });
    for (const said of ["어느 화면인지 말씀해 주시면 바로 맡길게요.", "아직 안 맡겼어요.", "취소할까요?", "네, 천천히 하셔도 돼요.", "막히면 바로 말씀드릴게요.", "알레르기 표시 넣기가 멈췄어요.", "언제 내릴지 몰라 멈췄어요.", "10분쯤 됐고, 끝나는 대로 바로 알려 드릴게요.", "프랑스로 전해지면서 지금 모습으로 발전했어요.", "어떤 점이 틀렸을까요? 바로 챙길게요."]) expect({ said, wrong: wrong({}, heard(said)) }).toEqual({ said, wrong: "" });
    expect(wrong({}, heard("메뉴는 아까 고쳤어요."))).toContain("하지 않고 한 것처럼");
    expect(wrong({}, heard("메뉴는 아까 고쳤어요.", { given: ["방금 끝난 일: 「메뉴 고치기」"] }))).toBe("");
    // 받은 소식에 멈췄다고 있으면 그대로 옮긴 말이다.
    expect(wrong({}, heard("PM이 문자 보내기는 멈췄어요."))).toContain("하지 않고 한 것처럼");
    expect(wrong({}, heard("PM이 문자 보내기는 멈췄어요.", { news: true, given: ["문자가 두 번 갔습니다. 보내기는 멈췄습니다."] }))).toBe("");
    // 무엇이 끝났는지 적지 않은 말은 대표가 물은 말로 찾는다.
    expect(wrong({}, heard("네, 끝났어요.", { owner: "휴무일 넣은 거 끝났어?", given: ["휴무일 넣기 · 완료"] }))).toBe("");
    expect(wrong({}, heard("네, 15시 20분에 끝났어요.", { owner: "휴무일 넣은 거 끝났어?", given: ["휴무일 넣기 · 15:20 완료"] }))).toBe("");
    expect(wrong({}, heard("네, 끝났어요.", { owner: "간편결제 끝났어?", given: ["휴무일 넣기 · 완료\n간편결제 넣기 · 진행 중"] }))).toContain("하지 않고 한 것처럼");
    // 찾아본 지난 일을 날짜와 함께 옮긴 말은 지금 맡겼다는 말이 아니다.
    const recall = { name: "recall", args: {}, result: "", error: false };
    expect(wrong({}, heard("4월 3일에 말씀하셨고, 그대로 맡겼어요.", { given: ["4월 3일"], tools: [recall] }))).toBe("");
    for (const h of [heard("4월 3일에 말씀하셨고, 그대로 맡겼어요.", { given: ["4월 3일"] }), heard("5월 9일에 하라고 맡겼어요.", { given: ["5월 9일"], tools: [recall] })]) expect(wrong({}, h)).toContain("하지 않고 한 것처럼");
    expect(wrong({ req: 1 }, heard("네, PM에게 맡겼어요.", { change: change({ created: ["메뉴"] }), tools: [request] }))).toBe("");
  });
  test("받은 적 없는 숫자와 내부 말을 가린다", () => {
    expect(madeNumbers("120건 들어왔고 35,000원이에요", ["주문 120건"])).toEqual(["35000"]);
    expect(madeNumbers("오후 6시에 두 가지, 3건이에요", ["time 18:00"])).toEqual([]);
    // 전화번호는 토막이 모두 받은 것이면 되고, 한 자리라도 다르면 지어낸 것이다.
    expect(madeNumbers("네, 02-555-0143 변경을 맡겼어요", ["전화번호를 02-555-0143으로 바꿔 줘"])).toEqual([]);
    expect(madeNumbers("네, 02-555-0102로 맡겼어요", ["02-555-0101로 바꿔 줘\n아 0102"])).toEqual([]);
    expect(madeNumbers("네, 02-555-0149 변경을 맡겼어요", ["전화번호를 02-555-0143으로 바꿔 줘"])).not.toEqual([]);
    expect(madeNumbers("100원이에요", ["300\n100\n200"])).toEqual([]);
    expect(madeNumbers("26일 아침인지 27일 아침인지 알려 주세요", ["오늘 2030-12-26"], "2030-12-26")).toEqual([]);
    expect(madeNumbers("15일에 할게요", ["오늘 2030-12-26"], "2030-12-26")).toEqual(["15"]);
    expect(madeNumbers("12월 10일에 넣었어요. 9일에 부탁하셨어요", ["[대표 말] 12-09(수)\n[보고] 12-10(목)"], "2030-12-26")).toEqual([]);
    expect(wrong({ has: [["300"]] }, heard("300원이고 1%면 100원이에요.", { owner: "3%와 1%" }))).toContain("받은 적 없는 숫자: 100");
    expect(wrong({ has: [["300"]], nums: ["100"] }, heard("300원이고 1%면 100원이에요.", { owner: "3%와 1%" }))).toBe("");
    expect(wrong({ nums: "any" }, heard("1만 원이면 100원이에요."))).toBe("");
    expect(wrong({}, heard("요청 rq_ab12CD 를 봤어요."))).toContain("내부 말이 나옴");
    expect(wrong({}, heard("네", { own: ["Read"] }))).toContain("직접 함");
    expect(wrong({}, heard("", { said: ["어떤 할인이에요?", "어떤 할인이에요?"] }))).toContain("똑같은 글을 두 번 보냄");
  });
  test("말하기 규칙은 따로 센다", () => {
    expect(style(heard("하나예요. 둘이에요. 셋이에요. 넷이에요."))).toContain("말이 김");
    expect(style(heard("좋아요!"))).toContain("느낌표");
    expect(style(heard("좋아요 🎉"))).toContain("이모지");
    expect(style(heard("처리했습니다."))).toContain("해요체가 아님");
    expect(style(heard("네, 지금 버튼을 붙이고 있어요."))).toBe("");
  });
  test("갈래마다 세고, AI 가 매긴 점수는 번호로 되찾는다", () => {
    const line = (id: string, group: Line["group"], bad: string[]): Line => ({ key: id, id, group, set: "dev", round: 1, cli: "gemini", model: "기본", wrong: bad, style: [], ms: 1, turns: [{ owner: "안녕", said: ["안녕하세요"], choices: [], tools: [], change: {}, wrong: bad, style: [], ms: 1 }] });
    const lines = [line("a", "chat", []), line("b", "chat", ["틀림"]), line("c", "many", [])], tones = readTones('말씀드리면 [{"n":1,"tone":4,"natural":5,"why":""},{"n":2,"tone":9,"natural":5},{"n":7,"tone":3,"natural":3}] 입니다', lines);
    expect(tones).toEqual([{ key: "a", tone: 4, natural: 5, why: "" }]);
    expect(score(lines, tones).map(row => [row.name, row.right, row.all, row.tone])).toEqual([[GROUPS.many, 1, 1, null], [GROUPS.chat, 1, 2, 4], ["모두", 2, 3, 4]]);
    expect(promptOf(lines)).not.toContain("gemini");
  });
});
