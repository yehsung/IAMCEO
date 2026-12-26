// 0.5.0 비서의 AI 가 바뀌어도 대화가 이어지는가: 이어받기를 언제 싣고 언제 그치는지(server/secretary-handover.ts)와 바꾸기·되돌리기(server/secretary-switch.ts). 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { CliProvider } from "../shared/types.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { carried, carryWorld, LIMIT } from "./carry-world.ts";
import { ownerSays, until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });

const AIS: CliProvider[] = ["gemini", "claude", "codex"];
for (const from of AIS) for (const to of AIS) if (from !== to) test(`${from} 에서 ${to} 로: 새 AI 의 첫 봉투에 앞 대화가 있고, 둘째부터는 없다. 돌아오면 비운 동안의 말이 있다`, async () => {
  const w = await carryWorld(from);
  await w.talk("표지는 파랑으로"); await w.talk("글씨는 크게");
  const first = w.me().sessionId;
  await w.change({ cli: to });
  const a = await w.talk("그거 다시 보여 줘");
  expect(carried(a.env)).toBe(true); expect(a.env).toContain("표지는 파랑으로"); expect(a.env).toContain("글씨는 크게 알겠어요");
  expect(a.env.split("그거 다시 보여 줘")).toHaveLength(2);
  expect(carried((await w.talk("고마워")).env)).toBe(false);
  await w.change({ cli: from });
  expect(w.me().sessionId).toBe(first);
  const back = await w.talk("돌아왔네");
  expect(carried(back.env)).toBe(true); expect(back.env).toContain("부터는 이 대화에 없던 말이다"); expect(back.env).toContain("고마워 알겠어요");
  expect(carried((await w.talk("다음은?")).env)).toBe(false);
  // 비서에게 '설정 변경' 인계 글을 따로 주지 않는다.
  expect(w.system().filter(x => x.includes("설정 변경"))).toEqual([]);
});

describe("같은 대화", () => {
  test("모델만 바꾸면 다시 싣지 않는다", async () => {
    const w = await carryWorld("claude");
    await w.talk("표지는 파랑으로");
    await w.change({ modelOverride: "opus" });
    expect(w.runner.starts.at(-1)!.resume).toBe(true);
    expect(carried((await w.talk("이어서")).env)).toBe(false);
  });
  test("새 모델의 창이 지금 대화보다 작으면 새 대화로 열고 싣는다", async () => {
    const w = await carryWorld("claude");
    await w.talk("표지는 파랑으로");
    w.store.patchSettings({ contextWindows: { haiku: 200_000 } } as never);
    const state = w.store.ensureContextState(w.S);
    w.store.saveContextState({ ...state, measurement: { ...(state.measurement ?? {}), tokens: 400_000, sessionGeneration: state.generation } as never });
    await w.change({ modelOverride: "haiku" });
    expect(w.runner.starts.at(-1)!.resume).toBe(false);
    const next = await w.talk("이어서");
    expect(carried(next.env)).toBe(true); expect(next.env).toContain("표지는 파랑으로");
  });
});

describe("확인한 뒤에만 그친다", () => {
  test("이어받기를 실은 턴이 끊기고 대화에도 남지 않았으면 다시 싣고, 남았으면 싣지 않는다", async () => {
    for (const kept of [false, true]) {
      const w = await carryWorld("gemini");
      await w.talk("표지는 파랑으로"); await w.change({ cli: "claude" });
      await ownerSays(w, "끊길 말");
      if (!kept) (w.runner as never as { traceEnvelope: unknown }).traceEnvelope = () => ({ kept: false, compacted: false });
      w.runner.fail(w.S, "stream closed");
      await until(() => w.sent().filter(x => x.includes("끊길 말")).length > 1, "다시 넣음");
      expect(carried(w.sent().at(-1)!)).toBe(!kept);
    }
  });
  test("떠났다 돌아온 첫 턴이 끊긴 채 또 떠나도, 그 사이의 말이 빠지지 않는다", async () => {
    const w = await carryWorld("gemini");
    await w.talk("표지는 파랑으로"); await w.change({ cli: "claude" }); await w.talk("클로드에게 한 말");
    await w.change({ cli: "gemini" });
    await ownerSays(w, "끊길 말"); await w.limited();
    await w.change({ cli: "claude" });
    await until(() => w.runner.isBusy(w.S), "다시 넣음"); await w.act("post", { kind: "진행", title: "이제 답해요" }); await w.finish();
    await w.change({ cli: "gemini" });
    const back = await w.talk("돌아온 뒤");
    for (const part of ["클로드에게 한 말", "끊길 말", "이제 답해요"]) expect(back.env).toContain(part);
  });
  test("턴 도중에 스스로 압축했으면 다음 봉투에 한 번만 다시 싣는다", async () => {
    const w = await carryWorld("codex");
    await w.talk("표지는 파랑으로"); await w.talk("둘째"); w.squeeze();
    const next = await w.talk("셋째");
    expect(next.env).toContain("압축 뒤라"); w.squeeze();
    expect(carried((await w.talk("넷째")).env)).toBe(false);
  });
});

describe("세션을 잃음", () => {
  for (const cli of AIS) test(`${cli}: 새 대화의 첫 봉투에 통째로 싣고, 마지막 일을 적은 글은 넣지 않는다`, async () => {
    const w = await carryWorld(cli);
    await w.talk("표지는 파랑으로"); w.loseSession();
    w.store.patchMember(w.S, { status: "asleep", paneId: null });
    const next = await w.talk("무슨 색이었지");
    expect(carried(next.env)).toBe(true); expect(next.env).not.toContain("이전 세션을 찾지 못해");
    expect(carried((await w.talk("고마워")).env)).toBe(false);
  });
  test("Gemini 를 이어 연 줄 알았는데 새 대화였다: 답하기 전이면 이어받기를 붙여 다시 묻는다", async () => {
    const w = await carryWorld("gemini");
    await w.talk("표지는 파랑으로"); w.forgetOnResume();
    w.store.patchMember(w.S, { status: "asleep", paneId: null });
    const m = await ownerSays(w, "무슨 색이었지");
    await until(() => w.envelope(m.id).length === 2 && w.runner.isBusy(w.S), "다시 넣음");
    expect(carried(w.envelope(m.id)[0]!)).toBe(false); expect(carried(w.envelope(m.id)[1]!)).toBe(true);
    expect(w.knows()).toContain("표지는 파랑으로");
  });
});

describe("되돌릴 수 있게 바꾼다", () => {
  const until9 = new Date(Date.now() + 3_600_000).toISOString();
  test("한도로 바꾸면 끊긴 말을 이어받아 답하고, 뜬 뒤 한 줄만 남긴다. 돌아올 때는 활동에만 남긴다", async () => {
    const w = await carryWorld("gemini");
    await w.talk("표지는 파랑으로");
    const m = await ownerSays(w, "그건 언제 돼?"); await w.limited();
    expect(await w.move({ cli: "claude", reason: "quota", until: until9, limit: LIMIT })).toBe("switched");
    await until(() => w.envelope(m.id).length === 2, "이어받음");
    expect(carried(w.envelope(m.id)[1]!)).toBe(true);
    const told = w.lines().filter(x => x.includes("이어받았어요"));
    expect(told).toHaveLength(1); expect(told[0]).toMatch(/^Gemini 한도가 차서 .+까지 Claude로 이어서 답할게요\./);
    expect(w.lines().some(x => x.includes("실행 run_") || x.includes("중단 —"))).toBe(false);
    await w.act("post", { kind: "진행", title: "금요일이요" }); await w.finish();
    expect(await w.move({ cli: "gemini", reason: "return" })).toBe("switched");
    expect(w.me().cli).toBe("gemini");
    expect(w.lines().filter(x => x.includes("이어받았어요"))).toHaveLength(1);
  });
  test("일하는 중에는 바꾸지 않는다", async () => {
    const w = await carryWorld("gemini");
    await w.talk("표지는 파랑으로"); await ownerSays(w, "일하는 중");
    expect(await w.orch.switchSecretaryAi(w.S, { cli: "claude", reason: "quota" })).toBe("busy");
    expect(w.me().cli).toBe("gemini"); expect(w.runner.isBusy(w.S)).toBe(true);
  });
  test("새 AI 가 뜨지 않으면 원래 AI 와 한도 기다림으로 돌아오고, 글은 줄에 남는다", async () => {
    const w = await carryWorld("gemini");
    await w.talk("표지는 파랑으로");
    const session = w.me().sessionId, m = await ownerSays(w, "그건 언제 돼?"); await w.limited();
    w.dead("claude");
    expect(await w.move({ cli: "claude", reason: "quota", until: until9, limit: LIMIT })).toBe("reverted");
    expect(w.me()).toMatchObject({ cli: "gemini", sessionId: session });
    expect(w.store.getSecretaryMode(w.project.id).cli).toBe("gemini");
    await Bun.sleep(100);
    expect(w.orch.apiRecovery.usageLimited(w.S)).toBe(true);
    expect(w.envelope(m.id)).toHaveLength(1);
    expect(w.store.listPending(w.S).some(d => d.refId === m.id)).toBe(true);
    expect(w.lines().some(x => x.includes("이어받았어요"))).toBe(false);
  });
  test("띄우는 사이 서버가 꺼졌으면, 켜질 때 한 번 더 열어 보고 한 줄을 남긴다. 그래도 안 되면 되돌린다", async () => {
    for (const works of [true, false]) {
      const w = await carryWorld("gemini");
      await w.talk("표지는 파랑으로");
      const { cli, modelOverride, effortOverride } = w.me();
      await w.change({ cli: "claude" });
      w.store.db.query("DELETE FROM messages WHERE who = '시스템'").run();
      w.store.patchMember(w.S, { status: "offline", paneId: null });
      w.store.db.query("INSERT INTO settings (key, value) VALUES ('secretarySwitch', ?)").run(JSON.stringify({ [w.S]: { from: { cli, modelOverride, effortOverride }, ask: { cli: "claude", reason: "quota", until: until9, limit: LIMIT }, at: "" } }));
      if (!works) w.dead("claude");
      await (w.orch as never as { secretarySwitch: { settle(): Promise<void> } }).secretarySwitch.settle();
      expect(w.me().cli).toBe(works ? "claude" : "gemini");
      expect(w.lines().filter(x => x.includes("이어받았어요"))).toHaveLength(works ? 1 : 0);
    }
  });
  test("대표가 바꾸면 이제 누가 답하는지 한 줄. 나눈 이야기가 없으면 말하지 않는다", async () => {
    const w = await carryWorld("gemini");
    await w.change({ cli: "claude" }); expect(w.lines().filter(x => x.includes("이제 "))).toEqual([]);
    await w.talk("표지는 파랑으로"); await w.change({ cli: "codex" });
    expect(w.lines().filter(x => x.includes("이제 "))).toEqual(["이제 Codex로 답할게요. 나눈 이야기와 맡긴 일은 이어받았어요."]);
  });
});

test("준비 턴에 미리 싣고, 그 턴이 끝났으면 대표의 첫 말에는 싣지 않는다", async () => {
  const w = await carryWorld("claude", { timings: { secretaryChat: { prepTurn: true } } } as never);
  await w.talk("표지는 파랑으로");
  await w.change({ cli: "gemini" });
  await until(() => w.runner.isBusy(w.S), "준비 턴");
  const prep = w.sent().at(-1)!;
  expect(carried(prep)).toBe(true); expect(prep).toContain("아직 새 말은 없다"); expect(prep).toContain("표지는 파랑으로");
  // 되돌아온 Gemini 의 준비 턴 뒤에 남은 깨우지 않는 글을 '전달이 진행되지 않고 있습니다'로 알리지 않는다. 다음 봉투가 가져간다.
  w.store.enqueue({ projectId: w.project.id, memberId: w.S, kind: "system", text: "[시스템] 참고할 글", wake: false });
  expect(w.system().some(x => x.includes("설정 변경"))).toBe(false);
  await w.finish(); await Bun.sleep(50);
  expect(w.store.listPending(w.S).map(d => w.store.deliveryWait(d).waitReason)).toEqual(["next_turn"]);
  const next = await w.talk("이어서");
  expect(carried(next.env)).toBe(false); expect(next.env).toContain("참고할 글");
});

test("찾기를 끈 판은 예전 그대로다: 앞 대화를 따로 붙이지 않고 인계 글을 준다", async () => {
  ready.recall = false;
  const w = await carryWorld("gemini");
  await w.talk("표지는 파랑으로"); await w.change({ cli: "claude" });
  const next = await w.talk("이어서");
  expect(carried(next.env)).toBe(false); expect(next.env).toContain("표지는 파랑으로");
  expect(w.system().some(x => x.includes("CLI 설정 변경"))).toBe(true);
});

test("여러 번 바꾸고, 끊기고, 압축되고, 잃어도 지금 AI 의 대화에 모든 말이 있다", async () => {
  let seed = 7; const pick = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % n; };
  for (let round = 0; round < 6; round++) {
    const w = await carryWorld(AIS[pick(3)]!), said: string[] = [];
    for (let step = 0; step < 14; step++) {
      switch (pick(5)) {
        case 0: await w.change({ cli: AIS[pick(3)]! }).catch(() => {}); break;
        case 1: if (said.length) w.squeeze(); break;
        case 2: w.loseSession(); await until(() => !w.runner.isBusy(w.S), "쉼"); w.store.patchMember(w.S, { status: "asleep", paneId: null }); break;
        case 3: {
          await until(() => !w.runner.isBusy(w.S), "쉼");
          const text = `말${round}_${step}번`, m = await ownerSays(w, text);
          w.runner.fail(w.S, "stream closed");
          await until(() => w.envelope(m.id).length > 1 && w.runner.isBusy(w.S), "다시 넣음");
          await w.act("post", { kind: "진행", title: `${text} 알겠어요` }); await w.finish(); said.push(text); break;
        }
        default: { const text = `말${round}_${step}번`; await w.talk(text); said.push(text); }
      }
    }
    await w.talk("마지막 말");
    for (const text of said) expect(w.knows()).toContain(`${text} 알겠어요`.replace(" 알겠어요", ""));
  }
}, 120_000);
