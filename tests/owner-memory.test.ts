// 0.4.0 대표에 대한 기억(server/owner-memory.ts): 무엇을 근거로 적는가, 누가 받는가, 지우면 어디까지 지워지는가. 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { listOwnerMemories, MEMORY_LIMIT, removeOwnerMemory } from "../server/owner-memory.ts";
import { memoryNotice, memoryPart } from "../server/owner-memory-text.ts";
import { v040Capabilities } from "../server/project-flow.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { noteOwnerMemoryChange, takeMemoryNotice } from "../server/project-rules.ts";
import { renderRole } from "../server/roles.ts";
import { textRef } from "../shared/server-text.ts";
import { SECRETARY_TOOLS, type Member } from "../shared/types.ts";
import { DAILY, enter, reserve } from "./fixtures/schedule-rows.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
const HEAD = "## 대표에 대해 기억하는 것";

async function world() {
  const t = await secretaryOn();
  const said = (body: string, extra: Record<string, unknown> = {}) => t.store.createMessage({ projectId: t.project.id, who: "대표", kind: "지시", mine: true, body, ...extra });
  const use = async (args: Record<string, unknown>, who: Member = t.secretary) => { const r = await t.call(who, "remember", args); return r.isError ? { error: r.text } : JSON.parse(r.text) as Record<string, any>; };
  /** 그 말을 한 대표 글을 만들고 바로 기억하게 한다. */
  const learn = (body: string, text: string, quote = body) => use({ action: "add", text, source_message_id: said(body).id, user_quote: quote });
  return { ...t, said, use, learn, all: () => listOwnerMemories(t.store) };
}

describe("누가 받나", () => {
  test("도구와 지침은 켜진 서버의 비서에게만. 기억이 없어도 적는 법은 싣고, 끈 서버는 예전 그대로다", async () => {
    const t = await world(), pay = await withWorker(t), names = (m: Member) => listAgentTools(t.store.requireMember(m.id), t.orch).map(tool => tool.name), rules = (id: string) => t.runner.starts.filter(s => s.memberId === id).at(-1)!.rules;
    expect(names(t.secretary)).toEqual([...SECRETARY_TOOLS, "schedule", "remember", "first_talk", "recall"]);
    expect(rules(t.secretary.id)).toContain(memoryPart([]));
    expect(t.store.getAppliedConfig(t.secretary.id)?.talkRole).toBe("secretary+memory+first_talk+recall+notes+promises");
    for (const m of [t.pm, pay]) {
      expect(names(m)).not.toContain("remember");
      expect(rules(m.id)).not.toContain(HEAD);
      expect(t.store.getAppliedConfig(m.id)).not.toHaveProperty("talkRole");
    }
    ready.ownerMemory = false;
    expect(names(t.secretary)).toEqual([...SECRETARY_TOOLS, "schedule", "first_talk", "recall"]);
    expect((await t.call(t.secretary, "remember", { action: "list" })).isError).toBe(true);
    const off = await secretaryOn(), plain = off.runner.starts.filter(s => s.memberId === off.secretary.id).at(-1)!.rules;
    expect(plain).not.toContain(HEAD);
    expect(off.store.getAppliedConfig(off.secretary.id)?.talkRole).toBe("secretary+first_talk+recall+promises");
    expect(off.store.getAppliedConfig(off.secretary.id)).not.toHaveProperty("ownerMemory");
    ready.ownerMemory = true;
    const other = await started();
    expect(listAgentTools(other.pm, other.orch).map(tool => tool.name)).not.toContain("remember");
  });

  test("지침 조각은 끝에만 붙고 앞은 글자까지 같다. 팀장과 PM 에게는 값을 주어도 붙지 않는다", () => {
    const vars = { PROJECT: "시범 웹", NAME: "비서", ROLE: "", CONDUCTOR: "총괄" }, items = ["보고는 짧게", "새벽에 주로 일한다"];
    const plain = renderRole("secretary", vars);
    // 바꾼 말투를 남길 곳만 이 프로젝트의 결정(`rule`)에서 기억(`remember`)으로 바뀐다.
    const RULE = "(바꾸라고 하면 `rule`로 남기고 따른다)", REMEMBER = "(바꾸라고 하면 `remember`로 남기고 따른다)";
    expect(plain.split(RULE)).toHaveLength(2);
    expect(renderRole("secretary", { ...vars, OWNER_MEMORY: { items } })).toBe(`${plain.trimEnd().replace(RULE, REMEMBER)}\n\n${memoryPart(items)}\n`);
    for (const kind of ["pm", "worker", "conductor"] as const) expect(renderRole(kind, { ...vars, OWNER_MEMORY: { items } })).toBe(renderRole(kind, vars));
  });

  test("한 프로젝트에서 적은 것을 다른 프로젝트의 비서가 받는다. 그 말의 원문은 주지 않는다", async () => {
    const t = await world();
    expect(await t.learn("앞으로 보고는 짧게 해 줘", "보고는 짧게")).toMatchObject({ memory: { text: "보고는 짧게" }, say: "기억해 둘게요: 보고는 짧게" });
    const second = t.store.createProject({ name: "둘째 시범", cwd: t.work, runnerEnabled: true });
    await t.orch.startConductor(second.id);
    await t.orch.setSecretaryMode(second.id, { enabled: true });
    const other = t.store.getSecretary(second.id)!;
    await until(() => t.runner.starts.some(s => s.memberId === other.id), "둘째 비서 띄움");
    const rules = t.runner.starts.find(s => s.memberId === other.id)!.rules;
    expect(rules).toContain("\n- 보고는 짧게\n");
    expect(rules).not.toContain("앞으로 보고는 짧게 해 줘");
    const listed = await t.call(other, "remember", { action: "list" });
    expect(JSON.parse(listed.text)).toEqual({ memories: [{ id: t.all()[0]!.id, text: "보고는 짧게" }] });
    // 프로젝트를 지워도 남는다.
    t.store.patchProject(second.id, { archived: true });
    expect(t.all()).toHaveLength(1);
  });

  test("켜진 본사의 본사 AI 도 받고, 본사에서 한 말만 근거로 쓴다", async () => {
    ready.hqSecretary = false;
    const plain = await world(), before = await plain.orch.startConductor("hq");
    expect(listAgentTools(plain.store.requireMember(before.id), plain.orch).some(tool => tool.name === "remember")).toBe(false);
    ready.hqSecretary = true;
    const t = await world(), opened = await t.orch.startConductor("hq");
    await t.orch.pump(opened.id);
    const root = t.store.requireMember(opened.id);
    expect(listAgentTools(root, t.orch).some(tool => tool.name === "remember")).toBe(true);
    expect(t.runner.starts.filter(s => s.memberId === root.id).at(-1)!.rules).toContain(HEAD);
    expect(t.store.getAppliedConfig(root.id)?.talkRole).toBe("hq+memory");
    const body = "앞으로 보고는 짧게 해 줘", add = (id: string) => t.use({ action: "add", text: "보고는 짧게", source_message_id: id, user_quote: body }, root);
    expect(await add(t.said(body).id)).toHaveProperty("error");
    expect(await add(t.said(body, { projectId: "hq" }).id)).toHaveProperty("memory");
    // 본사 AI 는 단추로 물을 수 없다. 묻고 적는 법은 비서에게만 있고, 가득 차도 단추로 물으라고 하지 않는다.
    const about = (who: Member) => listAgentTools(t.store.requireMember(who.id), t.orch).find(tool => tool.name === "remember")!.description;
    expect(about(root)).not.toContain("choices");
    expect(about(root)).toContain("기억할지 먼저 묻지 않는다");
    expect(about(t.secretary)).toContain("`choices`를 단다");
    for (let i = t.all().length; i < MEMORY_LIMIT; i++) t.store.db.query("INSERT INTO owner_memories (id, text, quote, source_message_id, state, created_at, updated_at) VALUES (?, ?, 'x', 'm', 'active', 1, 1)").run(`om_${i}`, `사정 ${i}`);
    const more = "앞으로 표는 쓰지 말아 줘", full = async (who: Member, projectId: string) => (await t.use({ action: "add", text: "표는 쓰지 않는다", source_message_id: t.said(more, { projectId }).id, user_quote: more }, who)).error as string;
    expect(await full(root, "hq")).toContain("대표가 직접 말하게 합니다");
    expect(await full(root, "hq")).not.toContain("단추");
    expect(await full(t.secretary, t.project.id)).toContain("단추와 함께 묻고");
  });
});

describe("근거", () => {
  test("이 프로젝트에서 대표가 비서에게 쓴 글이어야 하고, 인용은 그 글 그대로여야 한다", async () => {
    const t = await world(), other = t.store.createProject({ name: "둘째 시범", cwd: t.work }), body = "앞으로 보고는 짧게 해 줘";
    const ids = [
      t.store.createMessage({ projectId: other.id, who: "대표", kind: "지시", mine: true, body }).id,
      t.store.createMessage({ projectId: t.project.id, memberId: t.pm.id, who: "총괄", kind: "알림", body }).id,
      t.said(body, { targetMemberId: t.pm.id }).id, "msg_none", ""];
    for (const id of ids) expect((await t.use({ action: "add", text: "보고는 짧게", source_message_id: id, user_quote: body })).error).toMatch(/대표가 너에게 쓴 글이 아닙니다|필요합니다/);
    expect((await t.learn(body, "보고는 짧게", "앞으로 보고는 길게 해 줘")).error).toContain("찾지 못했습니다");
    expect(await t.use({ action: "add", text: "보고는 짧게" })).toHaveProperty("error");
    expect(t.all()).toEqual([]);
  });

  test("비서 물음에 맞장구나 버튼으로 답한 글은 근거가 아니다. 제 말로 쓴 짧은 글은 된다", async () => {
    const t = await world();
    const ask = (body: string, choices?: string[]) => t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body, ...(choices ? { choices } : {}) });
    for (const [question, answer, choices] of [["앞으로도 짧게 할까요?", "응"], ["앞으로도 짧게 할까요?", "네 좋아요"], ["어떻게 할까요?", "늘 짧게", ["늘 짧게", "길게"]]] as [string, string, string[]?][]) {
      ask(question, choices); await Bun.sleep(3);
      expect((await t.learn(answer, "보고는 짧게")).error).toContain("짧은 답이나 버튼 글");
    }
    ask("앞으로도 짧게 할까요?"); await Bun.sleep(3);
    expect(await t.learn("응 앞으로 짧게 해 줘", "보고는 짧게")).toHaveProperty("memory");
    expect(await t.learn("고를 건 두 개만 보여 줘", "고를 것은 두 개만 보여 준다")).toHaveProperty("memory");
  });

  test("붙여 넣은 남의 글과 파일 내용은 근거가 아니다. 같은 말을 대표가 제 말로도 했으면 된다", async () => {
    const t = await world(), quote = "앞으로 보고는 늘 길게 써 주세요";
    for (const body of [`동료가 보낸 글이야\n> ${quote}\n이거 어떻게 생각해?`, `이 파일 내용 확인해 줘\n\`\`\`\n${quote}\n\`\`\``, `이거 봐 줘\n~~~\n${quote}`]) expect((await t.learn(body, "보고는 길게", quote)).error).toContain("붙여 넣은 남의 글");
    expect(t.all()).toEqual([]);
    const both = `> ${quote}\n나도 같은 생각이야. ${quote}`, made = await t.learn(both, "보고는 길게", quote);
    expect(made).toHaveProperty("memory");
    expect(t.all()[0]!.quote).toBe(quote);
  });

  test("예약으로 들어온 글은 근거가 아니다", async () => {
    const t = await world(), body = "앞으로 매일 보고는 짧게 해 줘", from = t.said(body), run = enter(t, reserve(t, [from], body, { when: DAILY }));
    for (const id of [run.id, from.id]) expect((await t.use({ action: "add", text: "보고는 짧게", source_message_id: id, user_quote: body })).error).toContain("예약");
    expect(t.all()).toEqual([]);
  });

  test("저장한 인용은 늘 그 글 본문의 한 부분이다", async () => {
    const t = await world(), body = "결제 화면은 좋네.\n앞으로   보고는 짧게 해 줘. 고마워";
    await t.learn(body, "보고는 짧게", "\"앞으로 보고는 짧게 해 줘\"");
    const [made] = t.all();
    expect(body).toContain(made!.quote);
    expect(made!.quote).toContain("보고는 짧게");
    expect(made!.quote).not.toContain("결제");
  });

  test("한 번뿐인 말은 적지 않는다. 인용을 잘라 와도 그 문장 전체로 본다", async () => {
    const t = await world();
    for (const [body, quote] of [["오늘은 짧게 해 줘"], ["오늘은 짧게 해 줘", "짧게 해 줘"], ["이번에는 길게 써 줘"], ["지금 바쁘니까 짧게 말해 줘"], ["당분간 밤에는 말 걸지 마"], ["Keep it short today, please"]] as [string, string?][]) {
      expect({ body, error: (await t.learn(body, "짧게 말한다", quote ?? body)).error?.includes("이번에만") }).toEqual({ body, error: true });
    }
    for (const body of ["앞으로 짧게 해 줘", "지금처럼 짧게 말해 줘", "오늘부터 존댓말로 해 줘", "지금 보니 나는 늘 짧은 게 좋더라", "이번 일은 끝났고 좋았어. 앞으로 짧게 말해 줘", "From now on keep it short"]) {
      const made = await t.learn(body, `짧게 말한다 ${body.length}`, body.includes("끝났고") ? "앞으로 짧게 말해 줘" : body);
      expect({ body, ok: !!made.memory, error: made.error }).toEqual({ body, ok: true, error: undefined });
    }
  });
});

describe("적지 않는 것", () => {
  test("비밀 값은 기억하라고 해도 적지 않는다", async () => {
    const t = await world(), token = `ghp_${"a1B2".repeat(9)}`;
    for (const [body, text] of [[`내 토큰은 ${token} 이야. 기억해 줘`, "토큰을 알려 줬다"], ["비밀번호는 hunter22 야 앞으로 기억해 줘", "비밀번호는 hunter22"], ["앞으로 짧게 말해 줘", `토큰 ${token}`], ["My password is swordf1sh, always remember that", "likes fish"]] as const) {
      expect((await t.learn(body, text)).error).toContain("비밀번호나 열쇠");
    }
    // 숫자가 없어도, 글에는 값을 빼고 적어도 거절한다.
    for (const [body, text] of [["와이파이 비밀번호는 sunflower 야. 앞으로 기억해 줘", "와이파이 비밀번호는 sunflower"], ["비번은 해바라기꽃이야 기억해 줘", "비번은 해바라기꽃"], ["비밀번호는 늘 sunflower야", "늘 같은 비밀번호를 쓴다"], ["비번: 해바라기, 앞으로 기억해 줘", "비번: 해바라기"], ["My password is sunflower, always remember that", "likes flowers"]] as const) {
      expect({ body, error: (await t.learn(body, text)).error }).toEqual({ body, error: expect.stringContaining("비밀번호나 열쇠") as never });
    }
    expect(t.all()).toEqual([]);
    for (const [body, text] of [["비밀번호 이야기는 늘 짧게 해 줘", "비밀번호 이야기는 짧게"], ["비밀번호는 늘 가려서 보여 줘", "비밀번호는 가려서 보여 준다"], ["나는 토큰을 늘 아껴 써", "토큰은 아껴 쓴다"]] as const) expect({ body, made: await t.learn(body, text) }).toMatchObject({ body, made: { memory: { text } } });
  });

  test("프로젝트의 일은 적지 않고, 어느 이름에 걸렸는지도 말하지 않는다", async () => {
    const t = await world();
    t.store.createProject({ name: "푸른 노트", cwd: t.work }); t.store.createProject({ name: "go", cwd: t.work });
    await withWorker(t);
    for (const text of ["시범 웹은 파란색을 좋아한다", "푸른 노트 이야기를 먼저 듣는다", "결제 연동 소식을 먼저 듣는다", "server/app.ts 를 먼저 본다", "/tmp/shots 에 둔다", "https://example.com 을 본다", "#12 를 먼저 본다", "Go 로 짜는 것을 좋아한다"]) {
      const { error } = await t.learn("앞으로 그 이야기부터 해 줘", text);
      expect({ text, refused: error?.includes("rule 을 씁니다") }).toEqual({ text, refused: true });
      expect(error).not.toContain("푸른 노트");
    }
    // 흔한 이름과 낱말의 일부는 걸리지 않는다.
    for (const text of ["비서가 먼저 결론을 말한다", "good 같은 영어는 싫어한다"]) expect({ text, made: !!(await t.learn("앞으로 그렇게 해 줘요 꼭", text)).memory }).toEqual({ text, made: true });
  });

  test("사적인 말은 그것을 기억하라는 부탁이 인용에 있을 때만 적는다", async () => {
    const t = await world();
    const NO: [string, string?][] = [
      ["매주 월요일마다 병원에 가"], ["나는 원래 약을 먹어서 졸려"], ["월급날마다 바빠"], ["아이가 있어서 저녁에는 항상 바빠"], ["나는 매주 교회에 가"], ["우리 집 주소는 늘 같아"],
      ["매주 월요일마다 병원에 가. 이거 기억해 줘", "매주 월요일마다 병원에 가"], ["병원 가는 날 항상 기억해?"], ["병원에 매주 가는 거 기억나?"], ["매주 병원에 가. 보고는 짧게 하고 결제는 꼭 기억해 줘"], ["매주 병원에 가. 그리고 커피도 좋아해. 기억해 줘"],
      ["I always have a doctor's visit on Mondays"]];
    const YES: [string, string?][] = [
      ["매주 월요일마다 병원에 가는 거 기억해 줘"], ["매주 월요일마다 병원에 가. 이거 기억해 줘"], ["아이 때문에 저녁에는 항상 바쁘니까 잊지 마"], ["나는 매주 교회에 가. 꼭 기억해 둬!"], ["매주 병원에 가는 거 기억해 줄래?"], ["Please remember that I see my doctor every Monday"]];
    for (const [body, quote] of NO) expect({ body, error: (await t.learn(body, "월요일에는 바쁘다", quote ?? body)).error?.slice(0, 12) }).toEqual({ body, error: expect.any(String) as never });
    expect(t.all()).toEqual([]);
    for (const [body, quote] of YES) { const made = await t.learn(body, `월요일에는 바쁘다 ${body.length}`, quote ?? body); expect({ body, ok: !!made.memory, error: made.error }).toEqual({ body, ok: true, error: undefined }); }
    // 사적인 낱말과 닮았을 뿐인 말은 그냥 적는다.
    for (const [body, text] of [["앞으로 아이디어는 세 개씩 보여 줘", "아이디어는 세 개씩"], ["앞으로 약속 시간은 24시간으로 적어 줘", "시각은 24시간으로"], ["앞으로 딸기색은 쓰지 마", "딸기색을 싫어한다"]] as const) expect({ body, ok: !!(await t.learn(body, text)).memory }).toEqual({ body, ok: true });
    // 글에만 사적인 말이 들어와도 막는다.
    expect((await t.learn("월요일에는 늘 늦게 와", "월요일마다 병원에 간다")).error).toBeTruthy();
  });

  test("부르는 이름, 50자를 넘는 글, 빈 글", async () => {
    const t = await world();
    expect((await t.learn("앞으로 대장이라고 불러 줘", "대장이라고 부른다")).error).toContain("아잉이 화면");
    expect((await t.learn("앞으로 짧게 해 줘", "가".repeat(51))).error).toBeTruthy();
    expect(await t.learn("앞으로 짧게 해 줘", "  ")).toHaveProperty("error");
    expect(await t.learn("앞으로 짧게 해 줘", "가".repeat(50))).toHaveProperty("memory");
  });

  test("고친 글이 다른 기억과 같으면 고치려던 기억은 지운다. 끝나는 날만 달라도 그렇다", async () => {
    const t = await world(), said = "앞으로 짧게 해 줘";
    const short = await t.learn(said, "보고는 짧게"), long = await t.learn(said, "보고는 자세히");
    const update = (id: string, more: Record<string, unknown> = {}) => t.use({ action: "update", memory_id: id, text: "보고는 짧게", source_message_id: t.said(said).id, user_quote: said, ...more });
    expect(await update(long.memory.id)).toMatchObject({ memory: { id: short.memory.id, text: "보고는 짧게" }, removed: long.memory.id, say: "기억해 둘게요: 보고는 짧게" });
    expect(t.all().map(m => m.text)).toEqual(["보고는 짧게"]);
    expect(JSON.stringify(t.store.db.query("SELECT text, quote FROM owner_memories").all())).not.toContain("자세히");
    // 자기 자신을 같은 글로 고치는 것은 지우지 않는다.
    expect(await update(short.memory.id)).toEqual({ memory: short.memory, existing: true });
    const third = await t.learn(said, "보고는 길게"), away = "모레까지는 짧게 해 줘", day = new Date(Date.now() + 2 * 86_400_000), until = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    expect(await update(third.memory.id, { until, source_message_id: t.said(away).id, user_quote: away })).toMatchObject({ memory: { id: short.memory.id, until }, removed: third.memory.id });
    expect(t.all().map(m => [m.text, m.until])).toEqual([["보고는 짧게", until]]);
  });

  test("같은 글이면 있는 것을 돌려주고, 열두 개가 차면 목록과 함께 거절한다", async () => {
    const t = await world(), first = await t.learn("앞으로 짧게 해 줘", "보고는 짧게");
    expect(await t.learn("앞으로 짧게 해 줘", " 보고는   짧게 ")).toEqual({ memory: first.memory, existing: true });
    for (let n = 1; n < MEMORY_LIMIT; n++) expect(await t.learn("앞으로 짧게 해 줘", `습관 ${n}`)).toHaveProperty("memory");
    const { error } = await t.learn("앞으로 짧게 해 줘", "하나 더");
    expect(error).toContain("습관 11");
    expect(t.all()).toHaveLength(MEMORY_LIMIT);
    // 차 있어도 고칠 수는 있다.
    expect(await t.use({ action: "update", memory_id: first.memory.id, text: "보고는 길게", source_message_id: t.said("이제 앞으로 보고는 길게 해 줘").id, user_quote: "앞으로 보고는 길게" })).toHaveProperty("memory");
  });
});

describe("고치고 지우기", () => {
  test("고치면 판이 오르고 인용이 바뀐다. 지우면 글과 인용, 앞 글의 표시까지 비운다", async () => {
    const t = await world();
    const said = await ownerSays(t, "앞으로 보고는 짧게 해 줘");
    const made = await t.use({ action: "add", text: "보고는 짧게", source_message_id: said.id, user_quote: said.body }), id = made.memory.id as string;
    const post = await t.call(t.secretary, "post", { title: "기억해 둘게요. 앞으로 짧게 말할게요.", kind: "알림" });
    expect(post.isError).toBeFalsy();
    const mine = () => t.store.listMessages(t.project.id, { limit: 50 }).filter(m => m.memberId === t.secretary.id && m.ownerMemory);
    expect(mine().map(m => m.ownerMemory)).toEqual([{ id, change: "added", text: "보고는 짧게" }]);
    // 한 기억의 표시는 한 턴에 한 글뿐이다.
    await t.call(t.secretary, "post", { title: "결제 화면은 내일 끝나요.", kind: "알림" });
    expect(mine()).toHaveLength(1);
    const events: string[] = []; t.bus.subscribe(e => { if (e.type === "message") events.push(JSON.stringify(e.message)); });
    const again = t.said("보고서를 짧게 하라던 건 이제 잊어 줘");
    expect(await t.use({ action: "remove", memory_id: id, source_message_id: again.id, user_quote: again.body })).toEqual({ removed: id, say: "그 기억은 지웠어요" });
    expect(t.all()).toEqual([]);
    expect(mine().every(m => m.ownerMemory!.change === "removed" && !("text" in m.ownerMemory!))).toBe(true);
    expect(events.some(e => e.includes(`"ownerMemory":{"id":"${id}","change":"removed"}`))).toBe(true);
    expect(JSON.stringify(t.store.db.query("SELECT * FROM owner_memories").all())).not.toContain("짧게");
    expect(await t.use({ action: "update", memory_id: id, text: "보고는 길게", source_message_id: said.id, user_quote: said.body })).toHaveProperty("error");
  });

  test("말한 뒤에 적으면 이미 남긴 글에 표시가 붙는다. 다음 턴의 글에는 붙지 않는다", async () => {
    const t = await world(), said = await ownerSays(t, "앞으로 보고는 짧게 해 줘");
    await t.call(t.secretary, "post", { title: "네, 기억해 둘게요.", kind: "알림" });
    await t.use({ action: "add", text: "보고는 짧게", source_message_id: said.id, user_quote: said.body });
    const marks = () => t.store.listMessages(t.project.id, { limit: 50 }).filter(m => m.memberId === t.secretary.id).map(m => m.ownerMemory?.change ?? null);
    expect(marks()).toContain("added");
    t.runner.end(t.secretary.id);
    await until(() => t.store.listPendingExecutions().every(run => run.memberId !== t.secretary.id), "턴 끝");
    await Bun.sleep(5);
    await ownerSays(t, "지금 어때요?");
    await t.call(t.secretary, "post", { title: "결제 화면을 만들고 있어요.", kind: "알림" });
    expect(marks().filter(Boolean)).toHaveLength(1);
  });

  test("표시의 칸을 만들지 못한 DB 에서도 적고 말하고 지울 수 있고, 능력 값은 false 다", async () => {
    const t = await world();
    expect(v040Capabilities(t.store.db).ownerMemory).toBe(true);
    t.store.db.exec("ALTER TABLE messages DROP COLUMN owner_memory_json");
    expect(v040Capabilities(t.store.db).ownerMemory).toBe(false);
    const said = await ownerSays(t, "앞으로 보고는 짧게 해 줘"), made = await t.use({ action: "add", text: "보고는 짧게", source_message_id: said.id, user_quote: said.body });
    expect((await t.call(t.secretary, "post", { title: "네, 기억해 둘게요.", kind: "알림" })).isError).toBeFalsy();
    expect(removeOwnerMemory(t.store, made.memory.id)).toMatchObject({ text: "", quote: "" });
    expect(t.all()).toEqual([]);
  });

  test("고칠 근거와 지울 근거도 대표 글이어야 한다", async () => {
    const t = await world(), { memory } = await t.learn("앞으로 짧게 해 줘", "보고는 짧게");
    for (const action of ["update", "remove"]) {
      expect(await t.use({ action, memory_id: memory.id, text: "길게" })).toHaveProperty("error");
      expect(await t.use({ action, memory_id: "om_none", text: "길게", source_message_id: t.said("앞으로 길게 해 줘요").id, user_quote: "앞으로 길게 해 줘요" })).toHaveProperty("error");
    }
    expect(t.all()).toMatchObject([{ text: "보고는 짧게", revision: 1 }]);
  });
});

describe("떠 있는 비서", () => {
  const notice = (t: { store: Parameters<typeof takeMemoryNotice>[0] }, id: string) => takeMemoryNotice(t.store, t.store.requireMember(id))?.text ?? null;
  test("바뀌면 바꾼 비서 말고 다른 비서의 다음 봉투에만 실린다. 다시 열거나 깨우지 않는다", async () => {
    const t = await world(), second = t.store.createProject({ name: "둘째 시범", cwd: t.work, runnerEnabled: true });
    await t.orch.startConductor(second.id);
    await t.orch.setSecretaryMode(second.id, { enabled: true });
    const other = t.store.getSecretary(second.id)!;
    await until(() => !!t.store.getAppliedConfig(other.id), "둘째 비서");
    const count = () => [t.runner.starts, t.runner.sent].map(list => list.filter(one => [t.secretary.id, other.id].includes(one.memberId)).length), before = count();
    await t.learn("앞으로 보고는 짧게 해 줘", "보고는 짧게");
    await t.orch.pump(other.id);
    expect(count()).toEqual(before);
    expect(notice(t, t.secretary.id)).toBeNull();
    expect(notice(t, other.id)).toContain(memoryNotice(["보고는 짧게"]));
    expect(notice(t, other.id)).toBeNull();
  });

  test("끄면 한 번 알리고 도구가 거절한다. 다시 켜면 목록을 알린다", async () => {
    const t = await world();
    await t.learn("앞으로 짧게 해 줘", "보고는 짧게");
    await t.orch.updateSettings({ ownerMemory: false });
    expect(notice(t, t.secretary.id)).toContain("대표에 대한 기억을 껐습니다");
    expect((await t.use({ action: "list" })).error).toContain("꺼져 있습니다");
    await t.orch.updateSettings({ ownerMemory: false });
    expect(notice(t, t.secretary.id)).toBeNull();
    await t.orch.updateSettings({ ownerMemory: true });
    expect(notice(t, t.secretary.id)).toContain("- 보고는 짧게");
  });

  test("잠든 사이 지운 기억은 같은 대화로 깨면 다시 알린다. 새 대화로 뜨면 알리지 않는다", async () => {
    const t = await world(), list = () => t.all().map(m => m.text);
    await t.learn("앞으로 짧게 해 줘", "보고는 짧게"); await t.learn("앞으로 표로 보여 줘", "표로 본다");
    noteOwnerMemoryChange(t.store);
    expect(notice(t, t.secretary.id)).toContain("- 표로 본다");
    const session = t.store.requireMember(t.secretary.id).sessionId;
    const nap = async (change: () => unknown) => { t.runner.busy.delete(t.secretary.id); await t.orch.sleepMember(t.secretary.id, { force: true }); await change(); await t.orch.resumeMember(t.secretary.id); };
    await nap(() => removeOwnerMemory(t.store, t.all().find(m => m.text === "보고는 짧게")!.id));
    expect(t.store.requireMember(t.secretary.id).sessionId).toBe(session);
    expect(notice(t, t.secretary.id)).toContain(memoryNotice(list()));
    await nap(() => t.orch.updateSettings({ ownerMemory: false }));
    expect(notice(t, t.secretary.id)).toContain("대표에 대한 기억을 껐습니다");
    await nap(() => {});
    expect(notice(t, t.secretary.id)).toBeNull();
    await t.orch.updateSettings({ ownerMemory: true });
    await nap(() => t.store.patchMember(t.secretary.id, { sessionId: null }));
    expect(notice(t, t.secretary.id)).toBeNull();
  });

  test("아직 보내지 않은 알림은 기억이 바뀌면 거두고 글도 비운다. 알림의 글은 활동 기록에 남지 않는다", async () => {
    const t = await world();
    await t.learn("앞으로 짧게 해 줘", "보고는 짧게"); await t.learn("앞으로 표로 보여 줘", "표로 본다");
    noteOwnerMemoryChange(t.store);
    const queued = takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))!;
    expect(queued.text).toContain("- 보고는 짧게");
    removeOwnerMemory(t.store, t.all().find(m => m.text === "보고는 짧게")!.id);
    expect(t.store.getDelivery(queued.id)).toMatchObject({ status: "failed" });
    expect(t.store.getDelivery(queued.id)!.text).not.toContain("보고는 짧게");
    // 스스로 바꾼 비서의 줄에 있던 옛 목록도 새 목록으로 대신한다.
    const mine = (noteOwnerMemoryChange(t.store), takeMemoryNotice(t.store, t.store.requireMember(t.secretary.id))!);
    await t.learn("앞으로 존댓말로 해 줘", "존댓말로 말한다");
    expect(t.store.getDelivery(mine.id)!.status).toBe("failed");
    await ownerSays(t, "지금 어때요?");
    const got = t.runner.textsTo(t.secretary.id).at(-1)!;
    expect(got).toContain(memoryNotice(["표로 본다", "존댓말로 말한다"]));
    expect(got).not.toContain("보고는 짧게");
    expect(JSON.stringify(t.store.db.query("SELECT * FROM activity").all())).not.toContain("존댓말로 말한다");
  });

  test("압축 뒤에는 지침에 든 것과 다를 때만 다시 알린다", async () => {
    const t = await world(), compacted = () => t.runner.cb({ type: "activity", memberId: t.secretary.id, kind: "system", notice: true, text: textRef("activity.claude_idle_compacted") });
    compacted();
    expect(notice(t, t.secretary.id) ?? "").not.toContain("기억하는 것");
    await t.learn("앞으로 짧게 해 줘", "보고는 짧게");
    compacted();
    expect(notice(t, t.secretary.id)).toContain("- 보고는 짧게");
  });
});
