// 0.4.0 기억해 줘: 이 프로젝트에서 알아 둘 것(remember-project.ts), 비서의 물음에 '응'이라고 한 답(owner-words.ts), 끝나는 날(memory-until.ts), 대화에서 한 말 잊기(remember-tool.ts).
// 시험 글과 이름은 지어낸 것이다.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { emptyPromises, promisesToRemember } from "../server/empty-promises.ts";
import { asksToForget, promisesToForget } from "../server/forget-follow.ts";
import { dateOf, requireUntil, saysPeriod } from "../server/memory-until.ts";
import { listOwnerMemories, MEMORY_LIMIT } from "../server/owner-memory.ts";
import { memoriesFor } from "../server/owner-memory-read.ts";
import { activeNotes, NOTE_LIMIT } from "../server/project-notes.ts";
import { takeMemoryNotice } from "../server/project-rules.ts";
import { cutsOf } from "../server/recall-cuts.ts";
import { RECALL_READ } from "../server/recall-search.ts";
import { copiedRight } from "../server/remember-project.ts";
import { rememberDef } from "../server/remember-tool.ts";
import { ownerSays, secretaryOn, until } from "./secretary-fixture.ts";
import { capabilities } from "./fixtures/capabilities.ts";

setDefaultTimeout(30_000);
const ready = capabilities(), KEYS = ["ownerMemory", "recall", "projectMemory"] as const, budget = RECALL_READ.budgetMs;
beforeEach(() => { for (const key of KEYS) ready[key] = true; RECALL_READ.budgetMs = 60_000; });
afterEach(() => { RECALL_READ.budgetMs = budget; });
const DAY = 86_400_000, inDays = (days: number) => dateOf(Date.now() + days * DAY);

async function world() {
  const t = await secretaryOn(), project = t.project.id;
  const said = (body: string, extra: Record<string, unknown> = {}) => t.store.createMessage({ projectId: project, who: "대표", kind: "지시", mine: true, body, ...extra });
  const tool = async (name: string, args: Record<string, unknown>) => { const r = await t.call(t.secretary, name, args); return r.isError ? { error: r.text } as Record<string, any> : JSON.parse(r.text) as Record<string, any>; };
  const use = (args: Record<string, unknown>) => tool("remember", args);
  /** 그 말을 한 대표 글을 만들고 바로 알아 둘 것으로 적는다. */
  const note = (body: string, text: string, more: Record<string, unknown> = {}) => use({ action: "add", about: "project", text, source_message_id: said(body).id, user_quote: body, ...more });
  const learn = (body: string, text: string, more: Record<string, unknown> = {}) => use({ action: "add", text, source_message_id: said(body).id, user_quote: body, ...more });
  const recall = async (...words: string[]) => (await t.call(t.secretary, "recall", { words })).text;
  /** 비서가 단추와 함께 묻고 대표가 답한다. 답 글을 돌려준다. */
  const asked = async (title: string, reply: string, choices = ["네, 기억해 주세요", "아니요"], body = "") => {
    t.store.createMessage({ projectId: project, memberId: t.secretary.id, who: "비서", kind: "답변", title, body, choices } as never);
    await Bun.sleep(3);
    return said(reply);
  };
  const agree = async (title: string, reply: string, args: Record<string, unknown>, choices?: string[]) => { const m = await asked(title, reply, choices); return use({ action: "add", source_message_id: m.id, user_quote: reply, ...args }); };
  const notes = () => activeNotes(t.store, project).map(row => row.text);
  return { ...t, said, use, tool, note, learn, recall, asked, agree, notes };
}
const keyIn = (text: string, part: string) => text.split("\n").find(line => line.includes(part))!.match(/k[0-9a-f]{8}/)![0];

describe("도구의 칸과 설명", () => {
  const shape = () => rememberDef({ notes: true, forget: true, asks: true });
  test("알아 둘 것과 잊기의 칸은 켜진 만큼만 있다", async () => {
    const t = await world(), tool = () => listAgentTools(t.store.requireMember(t.secretary.id), t.orch).find(each => each.name === "remember")!;
    const keys = () => { const { inputSchema } = tool() as unknown as { inputSchema: { properties: Record<string, { enum?: string[] }> } }; return { keys: Object.keys(inputSchema.properties), actions: inputSchema.properties.action!.enum }; };
    expect(keys().keys).toEqual(expect.arrayContaining(["about", "words", "records", "until"]));
    expect(keys().actions).toContain("forget");
    ready.projectMemory = false;
    expect(keys().keys).toEqual(expect.arrayContaining(["records", "until"]));
    expect(keys().keys).not.toContain("about");
    expect(tool().description).toContain("대화에 남아 있어서 물으시면 찾아볼게요");
    ready.recall = false;
    expect(keys().keys).not.toContain("records");
    expect(keys().actions).not.toContain("forget");
    expect(tool().description).toContain("따로 적어 두지는 못한다");
    expect((await t.call(t.secretary, "remember", { action: "forget", records: ["k1"] })).isError).toBe(true);
    expect((await t.call(t.secretary, "remember", { action: "list", about: "project" })).isError).toBe(true);
  });
  test("지침에는 알아 둘 것까지 적는 비서에게만 그 줄이 있다", async () => {
    const t = await world(), rules = () => t.runner.starts.filter(s => s.memberId === t.secretary.id).at(-1)!.rules;
    expect(rules()).toContain("`about` project로 남긴다");
    ready.projectMemory = false;
    const other = await secretaryOn();
    const plain = other.runner.starts.filter(s => s.memberId === other.secretary.id).at(-1)!.rules;
    expect(plain).toContain("## 대표에 대해 기억하는 것");
    expect(plain).not.toContain("`about` project로 남긴다");
  });
  test("세 AI 의 비서가 같은 칸과 같은 지침을 받고, 적고 찾는 것이 똑같이 된다", async () => {
    const seen = new Set<string>();
    for (const cli of ["gemini", "claude", "codex"] as const) {
      const t = await world();
      if (cli !== "gemini") await t.orch.patchMemberConfig(t.secretary.id, { cli });
      const me = t.store.requireMember(t.secretary.id), start = t.runner.starts.filter(s => s.memberId === me.id).at(-1)!;
      expect([me.cli, start.cli]).toEqual([cli, cli]);
      expect(start.rules).toContain("`about` project로 남긴다");
      seen.add(JSON.stringify(listAgentTools(me, t.orch).find(tool => tool.name === "remember")));
      expect(await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장")).toHaveProperty("memory");
      expect(await t.recall("인쇄소")).toContain("[알아 둘 것]");
    }
    expect(seen.size).toBe(1);
  });
  test("지우기와 잊기를 가르고, 완전히 지웠다고 하지 않게 한다", () => {
    expect(shape().description).toContain("완전히 지웠다고 하지 않는다");
    expect(shape().description).toContain("거듭했을 때만");
    expect(shape().description).not.toContain("근거가 되지 않는다");
  });
});

describe("알아 둘 것", () => {
  test("기억하라고 한 사실을 적고, 그 프로젝트의 비서가 비슷한 말로도 찾는다", async () => {
    const t = await world();
    expect(await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장", { words: "인쇄 업체 거래처" })).toMatchObject({ memory: { text: "인쇄소 담당자는 김 과장" }, say: "기억해 둘게요: 인쇄소 담당자는 김 과장" });
    expect(await t.recall("거래처")).toContain("인쇄소 담당자는 김 과장");
    // 대표에 대한 기억에는 섞이지 않고 지침에도 싣지 않는다.
    expect(listOwnerMemories(t.store)).toEqual([]);
    expect(memoriesFor(t.store, t.secretary)).toEqual([]);
    expect(await t.use({ action: "list", about: "project" })).toMatchObject({ notes: [{ text: "인쇄소 담당자는 김 과장" }] });
    // 같은 말을 또 하면 새 줄을 만들지 않는다.
    expect(await t.note("인쇄소 담당자는 김 과장이라고 기억해 둬", "인쇄소 담당자는 김 과장")).toMatchObject({ existing: true });
    expect(t.notes()).toHaveLength(1);
  });
  test("기억하라고 하지 않은 사실, 묻는 말, 붙여 넣은 글은 적지 않는다", async () => {
    const t = await world();
    for (const body of ["인쇄소 담당자는 김 과장이야", "인쇄소 담당자는 김 과장인 거 기억해?"]) expect((await t.note(body, "인쇄소 담당자는 김 과장")).error).toContain("기억하라고 한 말이 아닙니다");
    const pasted = t.said("이 글 좀 봐 줘\n> 인쇄소 담당자는 김 과장이다. 기억해 줘");
    expect((await t.use({ action: "add", about: "project", text: "인쇄소 담당자는 김 과장", source_message_id: pasted.id, user_quote: "인쇄소 담당자는 김 과장이다. 기억해 줘" })).error).toContain("남의 글");
    expect(t.notes()).toEqual([]);
  });
  test("'기억만 해 둬'처럼 기억만 시키는 말도 부탁이다. 묻는 말과 지난 일, 모자란다는 말은 아니다", async () => {
    const t = await world(), fact = "봄 전시회 이름은 바람길이야";
    const asks = ["기억만 해 둬", "기억만 해", "지금은 기억만 해", "기억만 해줘", "기억만 해 줘요", "기억만 해 주세요!", "기억만 해놔", "기억만 해 둬라", "기억만 해 두면 돼", "기억만 하면 돼요", "기억만 하세요", "일단 기억만 해 두자", "기억해두기만 해", "기억해 두기만 하면 돼",
      "기억하기만 해 줘", "맡기지는 말고 기억만 해 둬", "이것도 기억만", "알아만 둬", "적어만 주세요", "맡기진 말고 알고만 있어", "기억만 해 줄래?", "기억만 해 둬, 나중에 다시 말할게"];
    for (const ask of asks) for (const body of [`${fact}. ${ask}`, `${fact} ${ask}`]) expect({ body, asked: !!(await t.note(body, "봄 전시회 이름은 바람길")).memory }).toEqual({ body, asked: true });
    const not = ["기억나?", "기억해?", "기억하지?", "기억만 해?", "기억만 해 둬?", "기억만 해 둬도 돼?", "기억만 해 둘까?", "기억만 하면 돼?", "기억만으로는 부족해", "기억만 나", "기억만 해서는 안 돼", "기억만 하지 말고 바로 만들어 줘", "기억만 해 두지 말고 바로 해", "기억만 했어", "기억만 해 놓고 왜 안 해", "기억만 해 줘서 고마워",
      "'기억만 해 둬'라고 했는데 왜 맡겼어", "나는 기억만 해", "나도 알고만 있어", "알고만 있었어"];
    for (const words of not) for (const body of [`${fact}. ${words}`, `${fact} ${words}`]) expect({ body, error: (await t.note(body, "여름 전시회 이름은 바람길")).error }).toEqual({ body, error: expect.stringContaining("기억하라고 한 말이 아닙니다") as never });
    expect(t.notes()).toEqual(["봄 전시회 이름은 바람길"]);
    // '지금은 기억만 해'의 '지금'은 한 번뿐이라는 말이 아니다. 한 번뿐인 일은 그대로 적지 않는다.
    expect(await t.learn("보고는 결론부터 듣는 게 좋아. 지금은 기억만 해", "보고는 결론부터")).toHaveProperty("memory");
    expect((await t.learn("오늘은 피곤하니까 짧게 말해. 기억만 해", "짧게 말한다")).error).toContain("이번 한 번의 말");
    // 사적인 말은 그 말에 붙은 부탁이 있을 때만이다.
    expect(await t.learn("월요일 아침마다 병원에 가. 맡기지는 말고 기억만 해 둬", "월요일 아침마다 병원에 간다")).toHaveProperty("memory");
    expect((await t.learn("화요일 아침마다 병원에 가. 회의실 이야기는 기억만 해 둬", "화요일 아침마다 병원에 간다")).error).toContain("사적인 내용");
  });
  test("적어 둔 것을 바꿔 달라고 하면 기억하라는 말이 없어도 그 줄을 고친다. 대표 말에 없는 것으로는 고치지 않는다", async () => {
    const t = await world(), first = await t.note("가르치는 분은 윤 선생님이야. 기억해 줘", "가르치는 분은 윤 선생님");
    let id = first.memory.id as string;
    const change = (body: string, text: string, more: Record<string, unknown> = {}) => t.use({ action: "update", memory_id: id, text, source_message_id: t.said(body).id, user_quote: body, ...more });
    for (const [body, name] of [["가르치는 분이 윤 선생님에서 조 선생님으로 바뀌었어. 기억만 해 둬", "조"], ["적어 둔 선생님 이름은 한 선생님으로 바꿔 줘", "한"], ["가르치는 분 문 선생님으로 고쳐 줄래?", "문"], ["가르치는 분은 배 선생님으로 바뀌었어", "배"], ["선생님은 서 선생님으로 변경할게요", "서"]] as const) {
      const done = await change(body, `가르치는 분은 ${name} 선생님이다`);
      expect({ body, notes: t.notes(), error: done.error }).toEqual({ body, notes: [`가르치는 분은 ${name} 선생님이다`], error: undefined });
      id = done.memory.id;
    }
    // 바꾸라는 말이 아니거나, 묻는 말이거나, 그 말에 없는 이름이거나, 새로 적는 것이면 받지 않는다.
    for (const [body, text] of [["가르치는 분은 조 선생님이 더 나았어", "가르치는 분은 조 선생님이다"], ["조 선생님으로 바뀌었어?", "가르치는 분은 조 선생님이다"], ["조 선생님으로 바꿔도 돼?", "가르치는 분은 조 선생님이다"], ["조 선생님으로 바뀌었다고 들었는데 확인해 줘", "가르치는 분은 조 선생님이다"],
      ["조 선생님으로 바꾸지 마", "가르치는 분은 조 선생님이다"], ["조 선생님으로 바꿔 줘", "가르치는 분은 황 선생님이다"], ["조 선생님으로 바꿔 줘", "가르치는 분은 조 선생님이고 아침에만 나온다"], ["조 선생님으로 바꿔 줘", "가르치는 분은 조 선생님이고 매주 병원에 간다"]] as const) {
      expect({ body, text, error: (await change(body, text)).error }).toEqual({ body, text, error: expect.any(String) as never });
    }
    const body = "수강반 이름은 첫 물레로 바꿔 줘";
    expect((await t.note(body, "수강반 이름은 첫 물레")).error).toContain("기억하라고 한 말이 아닙니다");
    expect(t.notes()).toEqual(["가르치는 분은 서 선생님이다"]);
  });
  test("'기억해'도 부탁이다. 남이나 기능이 기억한다는 말, 불평, 옮긴 말은 '기억만'이든 '알고만'이든 아니다", async () => {
    const t = await world(), fact = "봄 전시회 이름은 바람길이야";
    const asks = ["기억해", "기억해!", "기억해라", "기억하세요", "이거 기억해", "꼭 기억해", "기억하자", "기억만 부탁해", "기억 좀 해 줘", "메모만 해 둬", "메모해 둬", "알고만 계세요", "알고만 있으면 돼", "팀에는 알리지 말고 알고만 있어", "Can you remember this?", "Could you please make a note of this?", "make a note of this", "Please make a note of that."];
    for (const ask of asks) expect({ ask, asked: !!(await t.note(`${fact}. ${ask}`, "봄 전시회 이름은 바람길")).memory }).toEqual({ ask, asked: true });
    for (const body of [`${fact} 기억해`, `${fact}, 기억해`, "봄 전시회는 5월에 열려요 기억하세요", "봄 전시회는 3층에서 합니다 알고만 계세요", "봄 전시회 이름은 바람길, 기억만 해", "봄 전시회 이름은 바람길로 정했어 지금은 기억만 해", "봄 전시회 이름은 바람길인 거 기억만 해 둬"]) expect({ body, asked: !!(await t.note(body, "봄 전시회 이름은 바람길")).memory }).toEqual({ body, asked: true });
    const not = ["담당자는 기억만 해", "김 과장은 알고만 있어", "고객이 기억만 해요", "이 기능은 고른 색을 기억만 해", "앱은 위치를 기억만 해요", "팀장도 알고만 있어요", "직원들은 기억만 하면 돼요", "손님은 번호를 기억만 하면 됩니다", "너 왜 기억만 해", "왜 자꾸 기억만 해!", "맨날 기억만 해",
      "기억만 해 둬 라고 했잖아", "기억만 해 둬 했잖아", "기억만 해 둬, 라고 하더라", "고객이 기억만 해 줘요", "고객이 기억만 해 둬", "고객은 이 번호를 기억만 부탁해요", "사장님은 알고만 계세요", "담당자는 다 기억해", "나는 다 기억해", "고객이 기억해요", "앱이 기억해", "어머니는 그날을 기억하세요", "김 과장도 알아. 알고만 있어",
      "How can you remember this?", "Did you make a note of this?", "I make a note of this", "Can you remember this place?"];
    for (const words of not) for (const body of [`${fact}. ${words}`, `${fact} ${words}`]) expect({ body, error: (await t.note(body, "여름 전시회 이름은 바람길")).error }).toEqual({ body, error: expect.stringContaining("기억하라고 한 말이 아닙니다") as never });
    expect(t.notes()).toEqual(["봄 전시회 이름은 바람길"]);
  });
  test("가족이나 남이 알고만 있다는 말로는 사적인 것을 적지 않는다. 대표가 기억하라고 하면 적는다", async () => {
    const t = await world();
    for (const body of ["아내는 내 병원 가는 날이 월요일마다인 걸 알고만 있어", "엄마는 내가 우울증인 걸 알고만 있어", "회사 사람들은 내가 당뇨인 걸 알고만 있어요", "의사는 내 혈압을 기억만 해", "아들은 아빠 생일을 기억만 해요", "남편은 내 월급을 알고만 있어요. 신경은 안 써", "엄마는 내가 우울증인 걸 알아. 알고만 있어", "엄마는 내 생일을 늘 기억해", "나는 매주 병원에 가. 엄마는 기억만 해", "나는 매주 병원에 가. 엄마는 기억해"]) {
      expect({ body, error: (await t.learn(body, "사적인 것 하나")).error }).toEqual({ body, error: expect.stringContaining("사적인 내용") as never });
    }
    expect((await t.note("엄마가 내 병원 예약을 알고만 있어", "병원 예약이 있다")).error).toContain("기억하라고 한 말이 아닙니다");
    expect(listOwnerMemories(t.store)).toEqual([]);
    for (const [body, text] of [["매주 월요일마다 병원에 가. 기억해", "월요일마다 병원에 간다"], ["나는 매주 교회에 가요. 일단 알고만 계세요", "매주 교회에 간다"], ["나는 매주 화요일 진료가 있어 기억만 해", "화요일마다 진료가 있다"]] as const) expect({ body, ok: !!(await t.learn(body, text)).memory }).toEqual({ body, ok: true });
  });
  test("바꾸지 않았다거나 바꾸지 말라는 말, 옮긴 말, 거둔 말로는 적어 둔 것을 고치지 않는다", async () => {
    const t = await world(), kim = (await t.note("담당자는 김 과장이야. 기억해 줘", "담당자는 김 과장")).memory.id as string, en = (await t.note("contact Kim. remember this", "contact Kim")).memory.id as string;
    const change = (memory_id: string, body: string, text: string) => t.use({ action: "update", memory_id, text, source_message_id: t.said(body).id, user_quote: body });
    for (const body of ["담당자는 박 과장으로 안 바꿨어", "담당자는 박 과장으로 못 바꿨어", "담당자는 박 과장으로 안 바뀌었어요. 그대로야", "박 과장으로 안 바꿀게", "박 과장으로 바꿔 줘 라고 고객이 우겨", "누가 박 과장으로 바꿨어! 김 과장 맞아", "박 과장으로 바꿨다 치고 일정 짜 봐", "박 과장으로 바꿔 줘. 아니다 취소", "박 과장으로 바꿔 줘 아니다 취소", "박 과장으로 아직 바꿨어", "만약 박 과장으로 바뀌었고 김 과장이 없으면 어떡해", "왜 박 과장으로 바꿨어", "박 과장으로 바꿔 줘 했는데 안 하더라"]) {
      expect({ body, error: (await change(kim, body, "담당자는 박 과장")).error }).toEqual({ body, error: expect.stringContaining("기억하라고 한 말이 아닙니다") as never });
    }
    for (const body of ["Don't change the contact to Park", "I wouldn't change the contact to Park yet", "Please do not change the contact to Park", "Did they change the contact to Park", "If Kim leaves, change the contact to Park", "Change the contact to Park. Never mind"]) expect({ body, error: (await change(en, body, "contact Park")).error }).toEqual({ body, error: expect.any(String) as never });
    // 거둔 말이 인용 밖에 있어도 본다.
    const taken = t.said("박 과장으로 바꿔 줘. 아니다 취소");
    expect((await t.use({ action: "update", memory_id: kim, text: "담당자는 박 과장", source_message_id: taken.id, user_quote: "박 과장으로 바꿔 줘" })).error).toContain("기억하라고 한 말이 아닙니다");
    expect(t.notes().sort()).toEqual(["contact Kim", "담당자는 김 과장"]);
    let id = kim;
    for (const [body, name] of [["박 과장으로 담당자를 바꿔 줘", "박"], ["담당자는 최 과장으로 다시 바꿨어", "최"], ["담당자가 문 과장으로 바뀌었거든", "문"], ["담당자는 이제 한 과장으로 바꿔 줘. 전화번호는 그대로야", "한"]] as const) {
      const done = await change(id, body, `담당자는 ${name} 과장`);
      expect({ body, error: done.error }).toEqual({ body, error: undefined });
      id = done.memory.id;
    }
    expect(await change(en, "Please change the contact to Park", "contact Park")).toHaveProperty("memory");
  });
  test("적어 둔 것에 사적인 말이 있어도, 다른 사적인 것으로는 기억하라고 할 때만 바꾼다", async () => {
    const t = await world(), made = await t.note("소장 전화번호는 큰 수첩에 있어. 기억해 줘", "소장 전화번호는 큰 수첩에 있다");
    const change = (id: string, body: string, text: string) => t.use({ action: "update", memory_id: id, text, source_message_id: t.said(body).id, user_quote: body });
    for (const [body, text] of [["소장이 병원에 있어서 담당은 박 대리로 바뀌었어", "소장은 병원에 있어서 담당은 박 대리"], ["소장 얘기는 우울증으로 바꿔 줘", "소장은 우울증"]] as const) expect({ body, error: (await change(made.memory.id, body, text)).error }).toEqual({ body, error: expect.any(String) as never });
    expect(t.notes()).toEqual(["소장 전화번호는 큰 수첩에 있다"]);
    // 같은 것(전화번호)을 바꾸는 것은 된다. 기억하라고 하면 다른 것도 된다.
    const next = await change(made.memory.id, "소장 전화번호는 010-5555-0123으로 바꿔 줘", "소장 전화번호는 010-5555-0123");
    expect(next).toHaveProperty("memory");
    expect(await change(next.memory.id, "소장이 병원에 있어서 담당은 박 대리로 바뀌었어. 기억해 줘", "소장은 병원에 있어서 담당은 박 대리")).toHaveProperty("memory");
  });
  test("빈칸이나 같은 말이 길게 이어진 글에서도 바로 끝난다", async () => {
    const t = await world(), gap = " ".repeat(20_000);
    for (const part of [`인쇄소는 바람길이야 지금은${gap}끝이다`, `인쇄소는 바람길이야 ${`오늘은${" ".repeat(300)}`.repeat(60)}끝이다`, `박 과장으로${gap}끝이다`, "기억만 해 둬도 ".repeat(3_000), "일단 ".repeat(5_000) + "기억만 해도", `기억만${gap}좀${gap}해${gap}끝`, "이거 그거 ".repeat(3_000) + "기억만", `으로 ${"가".repeat(20_000)}`, `change ${"a ".repeat(10_000)}`]) {
      const body = `인쇄소 이름은 ${part}`;
      const from = performance.now();
      // 인용은 짧아도 그 문장 전체를 본다.
      const done = await t.note(body, "인쇄소는 바람길", { user_quote: "인쇄소 이름은" });
      expect(done.error).toContain("기억하라고 한 말이 아닙니다");
      expect({ part: part.slice(0, 20), slow: performance.now() - from > 1_000 }).toEqual({ part: part.slice(0, 20), slow: false });
    }
    const wide = " ".repeat(600);
    // 빈칸이 길어도 앞말은 그대로 본다.
    expect((await t.note(`담당자는${wide}기억만 해`, "담당자는 기억한다")).error).toContain("기억하라고 한 말이 아닙니다");
    expect(await t.note(`인쇄소는 바람길이야.${wide}지금은${wide}기억만 해`, "인쇄소는 바람길")).toHaveProperty("memory");
  });
  test("기억이나 바꾸라는 말 같은데 적지 못했으면, 알겠다고만 하지 않고 기억할지 묻게 한다", async () => {
    const t = await world(), only = '"네, 알겠어요"', ask = "기억해 둘까요?";
    expect((await t.note("쉬는 날은 화요일이야", "쉬는 날은 화요일")).error).toContain(only);
    const unclear = (await t.note("쉬는 날이 화요일이니까 알고만 있어", "쉬는 날은 화요일")).error;
    expect(unclear).toContain(ask);
    expect(unclear).not.toContain(only);
    expect(await t.agree("「쉬는 날은 화요일」로 기억해 둘까요?", "응", { about: "project", text: "쉬는 날은 화요일" })).toHaveProperty("memory");
    const id = (await t.note("쉬는 날은 화요일이야. 기억해 줘", "쉬는 날은 화요일")).memory.id, body = "쉬는 날은 수요일로 바꿨다 치고 짜 봐";
    expect((await t.use({ action: "update", memory_id: id, text: "쉬는 날은 수요일", source_message_id: t.said(body).id, user_quote: body })).error).toContain(ask);
    // 사적인 것은 물어서 적지 않으므로, 적지 못했다고 말하게 한다.
    const secret = (await t.note("소장이 병원에 있는 거 알고만 있어", "소장은 병원에 있다")).error;
    expect(secret).not.toContain(ask);
    expect(secret).not.toContain(only);
    expect(secret).toContain("적어 두지 못했다고");
  });
  test("적지 못했으면 저장되지 않았다는 것과 '기억해 둘게요'라고 하지 말라는 것을 알려 준다. 지우기와 보기에는 붙지 않는다", async () => {
    const t = await world(), told = "저장되지 않았습니다";
    const plain = await t.note("쉬는 날은 화요일이야", "쉬는 날은 화요일");
    expect(plain.error).toContain(told);
    expect(plain.error).toContain('"기억해 둘게요"라고 하지 않습니다');
    expect(plain.error).toContain('"네, 알겠어요"');
    expect((await t.learn("오늘은 짧게 말해 줘", "짧게 말한다")).error).toContain(told);
    expect((await t.note("관리자 비밀번호는 hello1234야. 기억만 해 둬", "관리자 비밀번호는 hello1234")).error).toContain(told);
    expect((await t.use({ action: "update", memory_id: "pn_none", about: "project", text: "x", source_message_id: t.said("바꿔 줘").id, user_quote: "바꿔 줘" })).error).toContain(told);
    expect((await t.use({ action: "remove", memory_id: "pn_none", about: "project", source_message_id: t.said("잊어 줘").id, user_quote: "잊어 줘" })).error).not.toContain(told);
    expect(await t.note("쉬는 날은 화요일이야. 기억해 줘", "쉬는 날은 화요일")).toMatchObject({ say: "기억해 둘게요: 쉬는 날은 화요일" });
  });
  test("숫자와 영문 이름은 대표가 쓴 그대로여야 한다", async () => {
    const t = await world(), body = "인쇄소 번호는 02-555-0134야. 기억해 줘";
    expect((await t.note(body, "인쇄소 번호는 02-555-0143")).error).toContain("그대로 옮기세요");
    expect(await t.note(body, "인쇄소 번호는 02-555-0134")).toHaveProperty("memory");
    for (const [text, said, ok] of [["부가세 포함 50,000원", "부가세 포함해서 50000원", true], ["서버는 seoul-2", "서버는 Seoul 2번이야", true], ["서버는 tokyo", "서버는 seoul", false], ["직원 12명", "직원 2명, 알바 1명", false], ["3월 2일", "3월 2일에 해", true]] as const) expect({ text, ok: copiedRight(text, said) }).toEqual({ text, ok });
  });
  test("비밀번호는 기억하라고 해도 적지 않고, 전화번호와 가족은 기억하라고 했으면 적는다", async () => {
    const t = await world();
    expect((await t.note("관리자 비밀번호는 hello1234야. 기억해 줘", "관리자 비밀번호는 hello1234")).error).toContain("비밀번호나 열쇠");
    expect(await t.note("현장 소장 전화번호는 010-5555-0123이야 기억해 줘", "현장 소장 전화번호는 010-5555-0123")).toHaveProperty("memory");
    expect(JSON.stringify(t.store.db.query("SELECT * FROM project_notes").all())).not.toContain("hello1234");
  });
  test("바뀌면 앞줄을 대신하고, 지우면 앞줄까지 비우고 그 말도 다시 싣지 않는다", async () => {
    const t = await world(), first = await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장");
    const key = keyIn(await t.recall("인쇄소"), "[알아 둘 것]"), body = "인쇄소 담당자 이 대리로 바뀌었어. 기억해 줘";
    const second = await t.use({ action: "update", memory_id: key, text: "인쇄소 담당자는 이 대리", source_message_id: t.said(body).id, user_quote: body });
    expect(second.memory.text).toBe("인쇄소 담당자는 이 대리");
    expect(t.notes()).toEqual(["인쇄소 담당자는 이 대리"]);
    expect(t.store.db.query("SELECT state, replaced_by FROM project_notes WHERE id = ?").get(first.memory.id)).toEqual({ state: "replaced", replaced_by: second.memory.id });
    const ask = t.said("인쇄소 담당자 이제 잊어 줘");
    expect(await t.use({ action: "remove", memory_id: second.memory.id, source_message_id: ask.id, user_quote: ask.body })).toMatchObject({ removed: second.memory.id, say: "그 기억은 지웠어요" });
    expect(JSON.stringify(t.store.db.query("SELECT * FROM project_notes").all())).not.toMatch(/과장|대리/);
    expect(await t.recall("담당자")).not.toMatch(/과장|대리/);
  });
  test("고친 글이 다른 줄과 같으면 고치려던 줄은 그 줄로 바뀐 것이다", async () => {
    const t = await world(), old = await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장"), now = await t.note("인쇄소 담당자는 이 대리야. 기억해 줘", "인쇄소 담당자는 이 대리");
    const body = "인쇄소 담당자는 이제 이 대리야. 기억해 줘";
    expect(await t.use({ action: "update", memory_id: old.memory.id, text: "인쇄소 담당자는 이 대리", source_message_id: t.said(body).id, user_quote: body })).toMatchObject({ memory: { id: now.memory.id }, removed: old.memory.id });
    expect(t.notes()).toEqual(["인쇄소 담당자는 이 대리"]);
    expect(t.store.db.query("SELECT state, replaced_by FROM project_notes WHERE id = ?").get(old.memory.id)).toEqual({ state: "replaced", replaced_by: now.memory.id });
  });
  test("다른 프로젝트의 줄은 고치거나 지우지 못하고, 100개가 차면 스스로 지우지 않는다", async () => {
    const t = await world(), other = t.store.createProject({ name: "가상 서점", cwd: t.work }), now = Date.now();
    const put = (project: string, id: string, text: string) => t.store.db.query("INSERT INTO project_notes (id, project_id, text, words, quote, state, created_at, updated_at) VALUES (?, ?, ?, '', '', 'active', ?, ?)").run(id, project, text, now, now);
    put(other.id, "pn_other", "서점 문은 9시에 연다");
    const ask = t.said("서점 문 여는 때는 잊어 줘");
    expect((await t.use({ action: "remove", memory_id: "pn_other", source_message_id: ask.id, user_quote: ask.body })).error).toBeString();
    expect(JSON.stringify(await t.use({ action: "list", about: "project" }))).not.toContain("서점");
    for (let i = 0; i < NOTE_LIMIT; i++) put(t.project.id, `pn_${i}`, `창고 ${i}번 칸`);
    expect((await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장")).error).toContain("100개");
    expect(t.notes()).toHaveLength(NOTE_LIMIT);
  });
  test("설정에서 기억을 끄면 적지도 찾지도 않지만 지우고 보는 것은 된다", async () => {
    const t = await world(), made = await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장");
    t.store.patchSettings({ ownerMemory: false });
    expect((await t.note("창고 열쇠는 관리실에 있어. 기억해 줘", "창고 열쇠는 관리실에 있다")).error).toContain("꺼져 있습니다");
    expect(await t.recall("인쇄소")).not.toContain("[알아 둘 것]");
    expect((await t.use({ action: "list", about: "project" })).notes).toHaveLength(1);
    const ask = t.said("그건 이제 잊어 줘");
    expect(await t.use({ action: "remove", memory_id: made.memory.id, source_message_id: ask.id, user_quote: ask.body })).toHaveProperty("removed");
  });
  test("PW, OTP 처럼 부른 비밀 값도 적지 않고, 대표 말로 찾아도 값은 가려진다", async () => {
    const t = await world();
    for (const [body, text] of [["와이파이 PW는 qwer1234야. 기억해 줘", "와이파이 PW는 qwer1234"], ["은행 OTP 482913 기억해 줘", "은행 OTP 482913"], ["금고 암호 해바라기 기억해 줘", "금고 암호 해바라기"]] as const) expect((await t.note(body, text)).error).toContain("비밀번호나 열쇠");
    expect((await t.use({ action: "list", about: "project" })).notes).toEqual([]);
    const found = [await t.recall("와이파이"), await t.recall("은행"), await t.recall("금고")].join("\n");
    expect(found.match(/••••/g)).toHaveLength(3);
    expect(found).not.toMatch(/qwer1234|482913|해바라기/);
  });
  test("그 턴의 비서 글에 무엇을 적었는지 표시가 붙는다", async () => {
    const t = await world(), body = "인쇄소 담당자는 김 과장이야. 기억해 줘", m = await ownerSays(t, body);
    const made = await t.use({ action: "add", about: "project", text: "인쇄소 담당자는 김 과장", source_message_id: m.id, user_quote: body });
    await t.call(t.secretary, "post", { kind: "알림", title: "기억해 둘게요. 인쇄소 담당자는 김 과장님" });
    const marks = () => t.store.listMessages(t.project.id).flatMap(each => each.ownerMemory ? [each.ownerMemory] : []);
    expect(marks()).toEqual([{ id: made.memory.id, change: "added", text: "인쇄소 담당자는 김 과장", about: "project" }]);
  });
});

describe("비서가 묻고 대표가 좋다고 한 답", () => {
  const ASK = "「보고는 짧게」로 기억해 둘까요?";
  test("「」의 말 그대로면 '응'과 좋다는 단추를 받고, 근거에 물음을 함께 남긴다", async () => {
    for (const reply of ["응", "네, 기억해 주세요"]) {
      const t = await world();
      expect(await t.agree(ASK, reply, { text: "보고는 짧게" })).toMatchObject({ memory: { text: "보고는 짧게" } });
      expect(listOwnerMemories(t.store)[0]!.quote).toContain(ASK);
    }
    const t = await world();
    expect(await t.agree("「인쇄소 담당자는 김 과장」으로 기억해 둘까요?", "응", { about: "project", text: "인쇄소 담당자는 김 과장" })).toMatchObject({ memory: { text: "인쇄소 담당자는 김 과장" } });
  });
  test("다른 말, 아니라는 답, 고맙다는 답, 기억과 상관없는 물음은 받지 않는다", async () => {
    const t = await world(), text = "보고는 짧게";
    for (const [title, reply, args] of [[ASK, "응", { text: "보고는 표로" }], [ASK, "아니요", { text }], [ASK, "됐어", { text }], [ASK, "고마워", { text }], ["보고는 짧게 할까요?", "응", { text }]] as const)
      expect({ title, reply, error: (await t.agree(title, reply, args)).error }).toMatchObject({ error: expect.stringContaining("짧은 답이나 버튼 글") });
    expect((await t.agree("「배포할 때 묻지 않는다」 이렇게요?", "나중에요", { text: "배포할 때 묻지 않는다" }, ["네", "나중에요"])).error).toBeString();
    expect(listOwnerMemories(t.store)).toEqual([]);
  });
  test("「」가 든 다른 물음에 한 '네'로는 적지 않는다. 물은 글의 꼴이 달라도 기억할지 물은 것이면 받는다", async () => {
    const t = await world(), text = "봄맞이 세일";
    for (const title of ["첫 화면 제목을 「봄맞이 세일」로 바꿀까요?", "「봄맞이 세일」로 바꿀까요? 지난번 것은 기억해 둘까요?", "「봄맞이 세일」 말고 「여름 세일」로 기억해 둘까요?", "Change the title to 「봄맞이 세일」?"])
      for (const about of ["owner", "project"]) expect({ title, about, error: (await t.agree(title, "네", { about, text })).error }).toMatchObject({ error: expect.stringContaining("짧은 답이나 버튼 글") });
    expect([listOwnerMemories(t.store), (await t.use({ action: "list", about: "project" })).notes]).toEqual([[], []]);
    for (const [title, body] of [["「봄맞이 세일」을 이 프로젝트에 적어 둘까요?"], ["이렇게 기억해 둘까요? 「봄맞이 세일」"], ["Shall I remember 「봄맞이 세일」?"], ["이렇게 기억할까요?", "행사 이름은 「봄맞이 세일」"]] as const) {
      const each = await world(), m = await each.asked(title, "네", undefined, body);
      expect({ title, made: await each.use({ action: "add", about: "project", text, source_message_id: m.id, user_quote: "네" }) }).toMatchObject({ title, made: { memory: { text } } });
    }
  });
  test("묻지 않았거나 30분이 지난 '응'은 받지 않는다", async () => {
    const t = await world(), m = await t.asked(ASK, "응");
    t.store.db.query("UPDATE messages SET at = ? WHERE title = ?").run(new Date(Date.now() - 31 * 60_000).toISOString(), ASK);
    expect((await t.use({ action: "add", text: "보고는 짧게", source_message_id: m.id, user_quote: "응" })).error).toContain("짧은 답이나 버튼 글");
  });
  test("사적인 말과 비밀번호는 묻고 받은 답으로도 적지 않는다", async () => {
    const t = await world();
    expect((await t.agree("「월요일마다 병원에 간다」로 기억해 둘까요?", "응", { text: "월요일마다 병원에 간다" })).error).toContain("사적인");
    expect((await t.agree("「딸 생일은 5월 1일」로 기억해 둘까요?", "응", { about: "project", text: "딸 생일은 5월 1일" })).error).toContain("사적인");
    expect((await t.agree("「관리자 비밀번호는 hello1234」로 기억해 둘까요?", "응", { about: "project", text: "관리자 비밀번호는 hello1234" })).error).toContain("비밀번호나 열쇠");
  });
  test("꽉 차면 둘을 합친 말로 묻고, 좋다고 하면 고친다", async () => {
    const t = await world();
    for (let i = 0; i < MEMORY_LIMIT; i++) await t.learn(`앞으로 습관 ${i}번대로 해 줘`, `습관 ${i}`);
    expect((await t.learn("앞으로 보고는 짧게 해 줘", "보고는 짧게")).error).toContain("합칠까요?");
    const id = listOwnerMemories(t.store).at(-1)!.id;
    expect(await t.agree("「습관 0과 1을 함께 지킨다」로 합칠까요?", "그렇게 합치기", { action: "update", memory_id: id, text: "습관 0과 1을 함께 지킨다" }, ["그렇게 합치기", "그대로 두기"])).toMatchObject({ memory: { id, text: "습관 0과 1을 함께 지킨다" } });
  });
  test("그렇게 적은 기억을 지우면 물은 말까지 다시 싣지 않는다", async () => {
    const t = await world(), made = await t.agree(ASK, "응", { text: "보고는 짧게" }), ask = t.said("그건 잊어 줘");
    expect(await t.recall("보고")).toContain("보고는 짧게");
    await t.use({ action: "remove", memory_id: made.memory.id, source_message_id: ask.id, user_quote: ask.body });
    expect(await t.recall("보고")).not.toContain("보고는 짧게");
  });
});

describe("끝나는 날", () => {
  test("기간을 말했으면 끝나는 날을 달라고 하고, 그날이 지나면 싣지도 세지도 않는다", async () => {
    const t = await world(), body = "다음 주는 출장이라 답이 늦어", text = "출장이라 답이 늦다";
    expect((await t.learn(body, text)).error).toContain("until");
    expect(await t.learn(body, text, { until: inDays(7) })).toMatchObject({ memory: { text, until: inDays(7) } });
    // 날만 바뀌면 그 줄을 고친다.
    expect(await t.learn("출장이 길어져서 다음 주에도 답이 늦어", text, { until: inDays(9) })).toMatchObject({ memory: { until: inDays(9) } });
    expect(listOwnerMemories(t.store)).toMatchObject([{ text, until: inDays(9), revision: 2 }]);
    expect(memoriesFor(t.store, t.secretary)![0]).toMatch(/^출장이라 답이 늦다 \(.+까지\)$/);
    t.store.db.query("UPDATE owner_memories SET until_date = ?").run(inDays(-1));
    expect(memoriesFor(t.store, t.secretary)).toEqual([]);
    // 물으면 끝난 것과 그 날을 안다. 지금 것과는 따로 준다.
    const listed = await t.use({ action: "list" });
    expect(listed).toMatchObject({ memories: [], ended: [{ text, until: inDays(-1) }] });
    expect(listed.ended_note).toContain("지금은 따르지 않고");
    // 앱에는 지난 것으로 보이고, 대표가 지울 수 있다.
    expect(listOwnerMemories(t.store)).toMatchObject([{ text, until: inDays(-1), ended: true }]);
  });
  test("끝난 기억은 늦게 끝난 것부터 다섯까지만 알려 주고, 지운 것은 전혀 나오지 않는다", async () => {
    const t = await world(), ids: string[] = [];
    expect(await t.use({ action: "list" })).toEqual({ memories: [] });
    for (let i = 0; i < 7; i++) ids.push((await t.learn("다음 주는 출장이라 답이 늦어", `출장 ${i}이라 답이 늦다`, { until: inDays(7) })).memory.id);
    ids.forEach((id, i) => t.store.db.query("UPDATE owner_memories SET until_date = ? WHERE id = ?").run(inDays(-1 - i), id));
    await t.learn("앞으로 보고는 짧게 해 줘", "보고는 짧게");
    const list = async () => { const got = await t.use({ action: "list" }); return [got.memories.map((m: any) => m.text), got.ended?.map((m: any) => m.text)]; };
    expect(await list()).toEqual([["보고는 짧게"], [0, 1, 2, 3, 4].map(i => `출장 ${i}이라 답이 늦다`)]);
    const ask = t.said("출장 얘기는 다 지워 줘");
    for (const id of ids) expect(await t.use({ action: "remove", memory_id: id, source_message_id: ask.id, user_quote: ask.body })).toMatchObject({ removed: id });
    expect(await t.use({ action: "list" })).toEqual({ memories: [{ id: expect.any(String), text: "보고는 짧게" }] });
  });
  test("끝난 기억을 고쳐 다시 살리는 것도 한 줄로 센다", async () => {
    const t = await world(), body = "다음 주는 출장이라 답이 늦어", { memory } = await t.learn(body, "출장이라 답이 늦다", { until: inDays(7) });
    t.store.db.query("UPDATE owner_memories SET until_date = ?").run(inDays(-1));
    for (let i = 0; i < MEMORY_LIMIT; i++) await t.learn(`앞으로 습관 ${i}번대로 해 줘`, `습관 ${i}`);
    const again = { action: "update", memory_id: memory.id, until: inDays(7) };
    expect((await t.learn(body, "출장이라 답이 늦다", again)).error).toContain("지금 목록");
    t.store.db.query("UPDATE owner_memories SET until_date = ? WHERE text = '습관 0'").run(inDays(-1));
    expect(await t.learn(body, "출장이라 답이 늦다", again)).toMatchObject({ memory: { id: memory.id, until: inDays(7) } });
  });
  test("끝난 기억과 같은 말을 다시 적으면 그 줄이 살아난다. 지금 것과 끝난 것이 함께 나오지 않고, 한 번 지우면 모두 사라진다", async () => {
    const t = await world(), body = "다음 주는 출장이라 답이 늦어", { memory } = await t.learn(body, "출장이라 답이 늦다", { until: inDays(7) });
    t.store.db.query("UPDATE owner_memories SET until_date = ?").run(inDays(-1));
    expect(await t.learn(body, "출장이라 답이 늦다", { until: inDays(7) })).toMatchObject({ memory: { id: memory.id, until: inDays(7) } });
    expect(await t.use({ action: "list" })).toEqual({ memories: [{ id: memory.id, text: "출장이라 답이 늦다", until: inDays(7) }] });
    const ask = t.said("출장 기억은 지워 줘");
    await t.use({ action: "remove", memory_id: memory.id, source_message_id: ask.id, user_quote: ask.body });
    expect(await t.use({ action: "list" })).toEqual({ memories: [] });
  });
  test("날이 바뀌어 끝나면 깨어 있는 비서에게 다음 봉투로 한 번 알린다", async () => {
    const t = await world();
    await t.learn("다음 주는 출장이라 답이 늦어", "출장이라 답이 늦다", { until: inDays(7) });
    await ownerSays(t, "지금 어때?");
    await until(() => !!t.store.lastWrittenExecution(t.secretary.id, t.store.memberRevisions(t.secretary.id).sessionGeneration), "받았다는 기록");
    takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id));
    expect(takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))).toBeNull();
    t.store.db.query("UPDATE owner_memories SET until_date = ?").run(inDays(-1));
    t.store.db.query("UPDATE execution_journal SET created_at = ?").run(new Date(Date.now() - 2 * DAY).toISOString());
    expect(takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))?.text).not.toContain("출장");
    t.store.db.query("UPDATE execution_journal SET created_at = ?").run(new Date().toISOString());
    expect(takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))).toBeNull();
  });
  test("기간을 말했는지 가리고, 틀린 날짜를 받지 않는다", () => {
    for (const [words, yes] of [["금요일까지는 아침에 보고해", true], ["이번 달은 바빠", true], ["9월 3일까지 휴가야", true], ["다음 주부터는 표로 보여 줘", false], ["매달 5일까지 정리해 줘", false], ["내 생일은 5월 1일이야", false], ["지금까지처럼 해 줘", false], ["보고는 짧게 해 줘", false],
      ["앞으로 주간 보고는 금요일까지 보내 줘", false], ["나는 평소에 늦게까지 일해. 주말까지 일하는 편이야", false], ["보통 월말까지 정리해", false], ["앞으로 보고서는 25일까지 보내 줘", false], ["25일까지 휴가야", true], ["앞으로 1월 3일까지는 아침에 보고해", true], ["평소처럼 해 줘. 금요일까지는 답이 늦어", true], ["앞으로 다음 주까지는 표로 보여 줘", true]] as const) expect({ words, yes: saysPeriod(words) }).toEqual({ words, yes });
    for (const until of ["2026-02-30", "내일", inDays(0), inDays(-3), inDays(500)]) expect(() => requireUntil("다음 주는 출장이야", until, false)).toThrow();
    expect(() => requireUntil("보고는 짧게 해 줘", inDays(3), false)).toThrow("until 을 빼고");
    // 글자로 가릴 수 없는 말은 끝나는 날을 달라고 하지 않고, 주면 받는다.
    expect([requireUntil("앞으로 금요일까지는 답이 늦어", undefined, false), requireUntil("앞으로 금요일까지는 답이 늦어", inDays(3), false)]).toEqual([null, inDays(3)]);
    const day = new Date(Date.now() + 10 * DAY), said = `${day.getMonth() + 1}월 ${day.getDate()}일까지 휴가야`;
    expect(requireUntil(said, inDays(10), false)).toBe(inDays(10));
    expect(() => requireUntil(said, inDays(11), false)).toThrow("다릅니다");
    expect(requireUntil("이번에는 아침에 보고해", inDays(2), true)).toBe(inDays(2));
  });
});

describe("대화에서 한 말 잊기", () => {
  test("찾은 열쇠로 그 말과 바로 이은 답을 다시 싣지 않는다. 대화에는 남는다", async () => {
    const t = await world(), old = t.said("새 사무실은 푸른빌딩으로 보고 있어"); await Bun.sleep(3);
    const reply = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", title: "", body: "푸른빌딩으로 알아볼게요" } as never);
    await ownerSays(t, "사무실 얘기 찾아봐");
    const key = keyIn(await t.recall("푸른빌딩"), "대표 말"), ask = t.said("푸른빌딩 얘기는 잊어 줘");
    expect(await t.use({ action: "forget", records: [key], source_message_id: ask.id, user_quote: ask.body })).toEqual({ forgotten: 1, say: "그 말은 다시 꺼내지 않을게요. 대화에는 남아 있어요." });
    expect([old.id, reply.id].map(id => cutsOf(t.store, id))).toEqual(["all", "all"]);
    expect(await t.recall("푸른빌딩")).not.toContain("푸른빌딩으로");
    expect(t.store.getMessage(old.id)!.body).toContain("푸른빌딩");
  });
  test("잊으라는 말이 아니면, 대화 글이 아니면, 다른 프로젝트 글이면 가리지 않는다", async () => {
    const t = await world(), old = t.said("새 사무실은 푸른빌딩으로 보고 있어"), no = t.said("푸른빌딩 얘기 다시 해 보자"), yes = t.said("그 얘기는 잊어 줘");
    expect((await t.use({ action: "forget", records: [old.id], source_message_id: no.id, user_quote: no.body })).error).toContain("잊으라고 한 말이 아닙니다");
    const other = t.store.createProject({ name: "가상 서점", cwd: t.work }), away = t.store.createMessage({ projectId: other.id, who: "대표", kind: "지시", mine: true, body: "서점 이야기" });
    for (const id of [away.id, "msg_none", "k00000000"]) expect((await t.use({ action: "forget", records: [old.id, id], source_message_id: yes.id, user_quote: yes.body })).error).toBeString();
    expect([old.id, away.id].map(id => cutsOf(t.store, id))).toEqual([null, null]);
    expect((await t.call(t.secretary, "remember", { action: "forget", records: Array(6).fill(old.id), source_message_id: yes.id, user_quote: yes.body })).isError).toBe(true);
  });
  test("잊을지 물은 말에는 좋다고 한 답만 받는다", async () => {
    for (const [reply, ok] of [["응", true], ["네, 잊어 주세요", true], ["아니", false], ["아니요, 그대로 둬요", false], ["고마워", false]] as const) {
      const t = await world(), old = t.said("새 사무실은 푸른빌딩으로 보고 있어"); await Bun.sleep(3);
      const m = await t.asked("사무실 얘기를 잊을까요?", reply, ["네, 잊어 주세요", "아니요, 그대로 둬요"]);
      expect({ reply, ok: "forgotten" in await t.use({ action: "forget", records: [old.id], source_message_id: m.id, user_quote: reply }) }).toEqual({ reply, ok });
      expect(cutsOf(t.store, old.id)).toEqual(ok ? "all" : null);
    }
    const t = await world(), old = t.said("새 사무실은 푸른빌딩으로 보고 있어"), lapse = t.said("사무실 얘기를 잊어버렸네. 다시 말해 줘");
    expect(await t.use({ action: "forget", records: [old.id], source_message_id: lapse.id, user_quote: lapse.body })).toHaveProperty("error");
  });
  test("기억을 지울지 물은 말에 아니라고 하면 지우지 않는다", async () => {
    const t = await world(), kept = await t.note("인쇄소 담당자는 김 과장이야. 기억해 줘", "인쇄소 담당자는 김 과장"), mine = await t.learn("앞으로 보고는 짧게 해 줘", "보고는 짧게");
    for (const [reply, ok] of [["아니", false], ["응", true]] as const) for (const { memory } of [kept, mine]) {
      const m = await t.asked("그 기억을 지울까요?", reply, ["네, 지워 주세요", "아니요"]);
      expect({ reply, ok: "removed" in await t.use({ action: "remove", memory_id: memory.id, source_message_id: m.id, user_quote: reply }) }).toEqual({ reply, ok });
    }
  });
  test("그 말에서 적어 둔 기억이 있으면 남아 있다고 알려 준다", async () => {
    const t = await world(), body = "인쇄소 담당자는 김 과장이야. 기억해 줘", m = t.said(body);
    const made = await t.use({ action: "add", about: "project", text: "인쇄소 담당자는 김 과장", source_message_id: m.id, user_quote: body }), ask = t.said("아까 그 말은 잊어 줘");
    expect(await t.use({ action: "forget", records: [m.id], source_message_id: ask.id, user_quote: ask.body })).toMatchObject({ still_remembered: [{ id: made.memory.id }] });
  });
});

test("기억하겠다고 말만 하고 적지 않은 턴을 센다", async () => {
  for (const [text, yes] of [["기억해 둘게요. 보고는 짧게", true], ["적어 둘게요", true], ["「보고는 짧게」로 기억해 둘까요?", false], ["이미 기억하고 있어요", false], ["그 말은 다시 꺼내지 않을게요", false]] as const) expect({ text, yes: promisesToRemember(text) }).toEqual({ text, yes });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const t = await world(), end = async () => { t.runner.end(t.secretary.id); await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝"); await Bun.sleep(20); };
    await ownerSays(t, "보고는 늘 짧게 해 줘");
    await t.call(t.secretary, "post", { kind: "알림", title: "기억해 둘게요" });
    await end();
    expect(emptyPromises(t.store, t.project.id)).toBe(1);
    const m = await ownerSays(t, "앞으로 표로 보여 줘");
    await t.use({ action: "add", text: "표로 본다", source_message_id: m.id, user_quote: m.body });
    await t.call(t.secretary, "post", { kind: "알림", title: "기억해 둘게요: 표로 본다" });
    await end();
    expect(emptyPromises(t.store, t.project.id)).toBe(1);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("짧게");
  } finally { warn.mockRestore(); }
});

describe("잊겠다고 말만 하지 않게", () => {
  test("잊으라는 말과 잊겠다는 말을 가린다", () => {
    for (const [text, yes] of [["푸른빌딩 사무실 얘기는 잊어 줘", true], ["그건 잊어", true], ["아까 말은 없던 걸로 해", true], ["Forget about the office", true],
      ["사무실 얘기를 잊어버렸네", false], ["보고 잊지 마", false], ["첫 화면 문구 지워 줘", false], ["Don't forget the report", false],
      ["그 얘기는 잊어버려", true], ["아까 건 잊어버리세요", true], ["그 얘기는 잊어주면 안 돼?", true], ["그 말은 잊으세요", true], ["Can you forget that?", true], ["Don't worry, just forget it", true],
      ["저번에 정한 색은 절대 잊으시면 안 돼요", false], ["제가 부탁한 걸 잊으시면 어떡해요", false], ["그건 잊어 주지 마", false], ["잊어버리자마자 또 물어보네", false], ["내가 잊어버리고 안 보냈어", false], ["요즘 자꾸 잊어버려", false],
      ["Did you forget the pricing page?", false], ["Don't let me forget the meeting on Friday", false], ["지난번 그 배너 건은 없던 일로 해 줘", false], ["주말 이벤트는 없던 일로 하자", false]] as const) expect({ text, yes: asksToForget(text) }).toEqual({ text, yes });
    for (const [text, yes] of [["네, 그 얘기는 잊을게요", true], ["앞으로 참고하지 않을게요", true], ["그 말은 다시 꺼내지 않을게요", true], ["어느 얘기를 말씀하세요?", false], ["네, 잊어버릴게요", true], ["I won't forget it again", false], ["I won't let you forget", false], ["잊지 않을게요", false]] as const) expect({ text, yes: promisesToForget(text) }).toEqual({ text, yes });
  });
  test("찾은 결과에 가리는 법을 싣고, 말만 하고 끝내면 한 번 다시 시킨다", async () => {
    const t = await world(), end = async () => { t.runner.end(t.secretary.id); await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝"); await Bun.sleep(20); };
    const nudges = () => t.runner.textsTo(t.secretary.id).filter(text => text.includes("아직 가려지지 않았습니다"));
    t.said("새 사무실은 푸른빌딩으로 보고 있어"); await Bun.sleep(3);
    await ownerSays(t, "사무실 어디였지?");
    expect(await t.recall("푸른빌딩")).not.toContain("찾기만 해서는");
    await t.call(t.secretary, "post", { kind: "알림", title: "푸른빌딩으로 보고 계셨어요" }); await end();
    const ask = await ownerSays(t, "푸른빌딩 얘기는 잊어 줘"), found = await t.recall("푸른빌딩");
    expect(found.split("\n").at(-1)).toContain(`source_message_id 에 ${ask.id}`);
    await t.call(t.secretary, "post", { kind: "알림", title: "네, 푸른빌딩 얘기는 잊을게요" }); t.runner.end(t.secretary.id);
    await until(() => nudges().length === 1, "다시 시킴");
    expect(nudges()[0]).toContain(ask.id);
    expect(await t.use({ action: "forget", records: [keyIn(await t.recall("푸른빌딩"), "새 사무실은")], source_message_id: ask.id, user_quote: ask.body })).toHaveProperty("forgotten");
    await end(); await Bun.sleep(50);
    expect(nudges()).toHaveLength(1);
    expect(cutsOf(t.store, ask.id)).not.toBeNull();
  });
  test("바로 가렸거나, 되물었거나, 기억을 지웠으면 다시 시키지 않는다", async () => {
    const t = await world(), end = async () => { t.runner.end(t.secretary.id); await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝"); await Bun.sleep(50); };
    const old = t.said("새 사무실은 푸른빌딩으로 보고 있어"), { memory } = await t.learn("앞으로 보고는 짧게 해 줘", "보고는 짧게"); await Bun.sleep(3);
    const a = await ownerSays(t, "푸른빌딩 얘기는 잊어 줘");
    await t.use({ action: "forget", records: [old.id], source_message_id: a.id, user_quote: a.body });
    await t.call(t.secretary, "post", { kind: "알림", title: "그 말은 다시 꺼내지 않을게요" }); await end();
    await ownerSays(t, "그 얘기도 잊어 줘");
    await t.call(t.secretary, "post", { kind: "알림", title: "어느 얘기를 말씀하세요?" }); await end();
    const c = await ownerSays(t, "보고 짧게 하라는 건 잊어 줘");
    await t.use({ action: "remove", memory_id: memory.id, source_message_id: c.id, user_quote: c.body });
    await t.call(t.secretary, "post", { kind: "알림", title: "그건 잊을게요" }); await end();
    // 규칙을 빼는 것으로 들어주었다.
    await ownerSays(t, "할인 문구 규칙은 잊어 줘");
    const at = new Date().toISOString();
    t.store.db.query("INSERT INTO project_rules (id, project_id, text, quote, added_by, created_at, removed_at) VALUES ('rule_x', ?, '할인 문구를 쓴다', '할인 문구를 쓰자', '비서', ?, ?)").run(t.project.id, at, at);
    await t.call(t.secretary, "post", { kind: "알림", title: "네, 할인 문구는 이제 쓰지 않을게요" }); await end();
    expect(t.runner.textsTo(t.secretary.id).filter(text => text.includes("아직 가려지지 않았습니다"))).toEqual([]);
  });
});
