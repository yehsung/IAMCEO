// 0.5.1: 한도로 다른 AI 를 빌린 동안에도 비서는 평소와 똑같이 일한다. 남은 양이 얼마든, 5시간 한도든 주간 한도든 팀 소식을 미루거나 거르지 않는다.
// 그리고 터미널의 창이나 쓰던 글 때문에 못 옮기면, 일하는 중으로 보고 되풀이하지 않고 대표가 할 일을 말한다. 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { ApiError } from "../server/store.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { autoWorld, crash, DAY, FIVE, MINUTE, ON, returning, switched, waiting, WEEK, type AutoWorld } from "./auto-switch-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const lives: { stop: () => Promise<void> }[] = [];
afterEach(async () => { for (const one of lives.splice(0)) await one.stop(); });
const again = async (...args: Parameters<typeof crash>) => { const next = await crash(...args); lives.push(next); return next; };

const NEWS = "글꼴이 없습니다";
const flush = (w: AutoWorld) => w.orch.flushOwnerDigests(undefined, Date.now() + 200_000);
const news = async (w: AutoWorld, title = NEWS, kind: "완료" | "막힘" = "막힘") => { await w.news(kind, title); flush(w); await w.calm(); };
const times = (sent: string[], title = NEWS) => sent.filter(text => text.includes(title)).length;
/** 서버가 비서 대신 알린 소식. */
const told = (w: Pick<AutoWorld, "push">) => w.push.listEvents().filter(e => e.kind.startsWith("report_")).length;
/** 옮기는 중에는 calm 이 그 일이 끝나기를 기다리므로 쓰지 않는다. */
const arrives = async (w: AutoWorld) => { await w.news("막힘", NEWS); flush(w); await Bun.sleep(50); };
const settle = async (w: AutoWorld) => { await Bun.sleep(60); await w.calm(); };

describe("빌린 동안의 팀 소식", () => {
  for (const [what, home, lent] of [["5시간 한도", FIVE, {}], ["5시간 한도, 빌린 AI 15%", FIVE, { week: 15 }], ["5시간 한도, 빌린 AI 3%", FIVE, { five: 3 }], ["주간 한도, 빌린 AI 5%", WEEK, { week: 5 }]] as const)
    test(`${what}: 비서가 바로 한 번 전하고 서버는 따로 알리지 않는다`, async () => {
      const w = await switched({ left: { gemini: home } }); w.left("claude", lent); await w.tick(); expect(w.shape()).toBe("switched");
      for (const [title, kind] of [[NEWS, "막힘"], ["표지를 고쳤습니다", "완료"]] as const) {
        await news(w, title, kind); await until(() => times(w.sent(), title) === 1 && w.runner.isBusy(w.S), "비서가 받음"); expect(w.me().cli).toBe("claude"); await w.answers(`${title} 전해요`);
      }
      await w.pass(10 * MINUTE); await settle(w);
      expect([times(w.sent()), times(w.sent(), "표지를 고쳤습니다")]).toEqual([1, 1]); expect(told(w)).toBe(0); expect(w.shape()).toBe("switched"); expect(w.pushes()).toEqual(["switched"]);
    });
  test("소식만 전하다 5시간 한도에 걸려도 바로 다른 AI 로 바꿔 그 소식을 전한다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FIVE } }); await w.newsHits(NEWS, "막힘"); await w.is("switched");
    await until(() => times(w.sent()) === 2 && w.runner.isBusy(w.S), "빌린 AI 가 다시 받음"); expect(w.me().cli).toBe("claude"); expect(told(w)).toBe(0); await w.answers(); await settle(w); expect(times(w.sent())).toBe(2);
  });
  test("대표의 글이 들어갈 때 아직 안 들어간 소식을 함께 싣는다", async () => {
    const w = await switched({ busy: true, left: { gemini: FIVE } }); w.left("claude", { week: 12 });
    await news(w); expect(times(w.sent())).toBe(0);
    const m = await w.orch.sendUserMessage(w.project.id, { text: "답이 왔어요?" }); await w.calm(); if (!w.envelope(m.id).length) await w.answers();
    await until(() => w.envelope(m.id).length === 1, "대표의 글"); expect(w.envelope(m.id)[0]).toContain(NEWS); await w.answers(); await settle(w); expect(times(w.sent())).toBe(1); expect(told(w)).toBe(0);
  });
  test("남은 양만 보고 거두지 않는다. 정말 한도에 걸리면 지금처럼 거둔다", async () => {
    const w = await switched({ left: { gemini: FIVE } }); w.left("claude", { five: 1, week: 2 }); await w.pass(MINUTE); await w.pass(MINUTE); expect(w.shape()).toBe("switched"); expect(w.codes()).toEqual(["switched_at"]);
    await w.hears("하나만 더"); w.full(); await w.is("waiting/drained"); expect(w.me().cli).toBe("gemini"); expect(w.codes()).toEqual(["switched_at", "drained_at"]);
    await news(w); expect(told(w)).toBe(1); // 아예 답할 수 없는 때의 서버 알림은 그대로다.
  });
});

describe("옮기는 사이에 온 소식", () => {
  /** 새 AI 를 여는 중에 멈춘다. */
  const opening = async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FIVE } }), start = w.runner.start; let release!: () => void, reached = false; const gate = new Promise<void>(r => { release = r; });
    w.runner.start = async (m, o) => { if (m.id === w.S && m.cli === "claude") { reached = true; await gate; } return start(m, o); };
    const m = await w.ownerHits(); await until(() => reached, "여는 중"); return { w, m, release };
  };
  test("새 AI 를 여는 중에 오면 열린 뒤 비서가 바로 한 번 전한다. 서버는 따로 알리지 않는다", async () => {
    const { w, m, release } = await opening();
    await arrives(w); expect(times(w.sent())).toBe(0); release(); await w.is("switched");
    await until(() => w.envelope(m.id).length === 2, "못 답한 글"); if (!times(w.sent())) { await w.answers(); await until(() => times(w.sent()) === 1, "소식"); }
    await w.answers(); await settle(w); expect(times(w.sent())).toBe(1); expect(told(w)).toBe(0);
  });
  test("어디로 갈지 읽는 중에 와서 서버가 알렸으면, 비서도 그것을 알고 또 알리지는 않는다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: FIVE } }); await w.hears("전단지 봐 줘"); const release = w.hold(); w.full(); await until(() => !!w.rec()?.judge, "읽는 중"); await arrives(w); expect(told(w)).toBe(1); release(); await w.is("switched"); await w.answers();
    const { env } = await w.talk("글꼴은 어떻게 됐어요?"); expect(w.sent().join("\n")).toContain(NEWS); expect(times(w.sent())).toBe(1); expect(env.length).toBeGreaterThan(0); expect(told(w)).toBe(1);
  });
  test("돌아오는 중에 온 소식은 돌아간 뒤 원래 AI 가 한 번 전한다. 서버는 알리지 않는다", async () => {
    const w = await returning("reset", { left: { gemini: FIVE } }); await news(w); expect(times(w.sent())).toBe(0); await w.answers(); await until(() => times(w.sent()) === 1, "돌아간 뒤"); expect(w.me().cli).toBe("gemini"); await w.answers(); await settle(w); expect(times(w.sent())).toBe(1); expect(told(w)).toBe(0);
  });
});

describe("0.5.0 이 남긴 것", () => {
  test("미뤄 둔 소식은 새 서버가 켜지면 전해진다", async () => {
    const w = await switched({ left: { gemini: FIVE } }), orch = w.orch as unknown as { pump: (id: string) => Promise<void> }; orch.pump = async () => {};
    await news(w); await settle(w); expect(times(w.sent())).toBe(0); expect(w.store.listPending(w.S).filter(d => d.kind === "news").map(d => [d.wake, d.status])).toEqual([[true, "queued"]]);
    w.auto.book.put(w.project.id, { ...w.rec()!, low: true } as never);
    const next = await again(w); await until(() => times(next.runner.textsTo(w.S)) === 1, "새 서버가 전함"); expect(next.me().cli).toBe("claude"); await next.tick(); expect(times(next.runner.textsTo(w.S))).toBe(1);
  });
  test("5시간이라 옮기지 않고 기다리던 비서도 새 서버에서 바꾼다", async () => {
    const w = await autoWorld({ auto: { on: false, ais: [] }, left: { gemini: FIVE } }); await w.newsHits(NEWS, "막힘"); await w.is("waiting/off");
    w.set(ON); w.auto.book.put(w.project.id, { ...w.rec()!, why: "five_hour" }); const next = await again(w); await next.tick(); await next.is("switched"); expect(next.me().cli).toBe("claude");
  });
});

describe("0.5.0 이 미리 돌려놓은 비서", () => {
  test("빌린 AI 가 막히지 않았는데 돌려놓고 기다리던 것이면, 새 서버에서 그 AI 로 다시 답한다", async () => {
    const w = await waiting("drained"); w.left("claude", { week: 8 }); w.auto.book.put(w.project.id, { ...w.rec()!, spent: undefined });
    const next = await again(w); await next.tick(); await next.is("switched"); expect(next.me().cli).toBe("claude"); expect(next.codes().at(-1)).toMatch(/^relapsed/); expect(next.pushes()).toEqual(["switched", "stuck"]);
  });
  test("정말 막혀서 돌려놓은 것이면 그대로 기다린다", async () => {
    const w = await waiting("drained"); w.left("claude", {}); const next = await again(w); await next.tick(); expect(next.shape()).toBe("waiting/drained"); expect(next.me().cli).toBe("gemini");
  });
});

describe("입력칸을 쓸 수 없어 못 옮긴다", () => {
  /** 비서의 세션을 끝내려 하면 실행기가 이렇게 거절한다. open() 뒤에는 끝난다. */
  const refuse = (w: AutoWorld, reason: "close_screen_covered" | "close_draft_typed" | null) => {
    const stop = w.runner.stop.bind(w.runner); let shut = true, tries = 0;
    w.runner.stop = async m => { if (m.id === w.S && shut) { tries++; throw reason ? new CoreError("input_busy", "입력칸", false, "not_written", undefined, reason) : new CoreError("busy", "일하는 중", false, "not_written"); } return stop(m); };
    return { tries: () => tries, open: () => { shut = false; }, ready: () => w.runner.cb({ type: "input_ready", memberId: w.S }) };
  };
  for (const [reason, code, says] of [["close_screen_covered", "covered", "터미널에서 Esc를 눌러 주세요"], ["close_draft_typed", "typed", "보내지 않은 글이 있습니다"]] as const) {
    test(`다른 AI 로 갈 때 · ${code}: 카드와 대화에 할 일을 말하고 되풀이하지 않는다. 입력칸이 비면 바로 바꾼다`, async () => {
      const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }), wall = refuse(w, reason), m = await w.ownerHits(); await w.is("waiting/undefined");
      expect(w.notes()).toMatchObject([{ code, event: "stuck", alert: "ring", decisionId: w.cards()[0]!.id }]); expect(w.cards()[0]!.detail).toContain(says); expect(w.me().cli).toBe("gemini");
      const n = wall.tries(); await settle(w); await w.pass(MINUTE); await w.pass(MINUTE); expect(wall.tries()).toBe(n); await w.pass(4 * MINUTE); await w.is("waiting/undefined"); expect(wall.tries()).toBe(n + 1); expect(w.codes()).toEqual([code]); expect(w.pushes()).toEqual(["stuck"]);
      wall.open(); wall.ready(); await w.is("switched"); await until(() => w.envelope(m.id).length === 2, "이어 답함"); expect(w.cards()).toEqual([]); expect(w.codes()).toEqual([code, "switched_at"]);
    });
    test(`돌아올 때 · ${code}: 빌린 AI 에 머물며 한 번 말하고, 입력칸이 비면 바로 돌아온다`, async () => {
      const w = await switched(), wall = refuse(w, reason); w.left("gemini", {}); await w.pass(5 * DAY); await w.is("returning/reset"); expect(w.me().cli).toBe("claude"); expect(w.codes()).toEqual(["switched_at", code]);
      await w.pass(2 * MINUTE); await w.pass(2 * MINUTE); expect(w.codes()).toEqual(["switched_at", code]); wall.open(); wall.ready(); await w.is("none"); expect(w.me().cli).toBe("gemini"); expect(w.codes()).toEqual(["switched_at", code, "returned"]);
    });
  }
  test("쓰던 글이 있으면 대표가 돌아가라고 했어도 세션을 끝내지 않는다", async () => {
    const w = await switched(), wall = refuse(w, "close_draft_typed"); await w.press("return"); for (let i = 0; i < 5; i++) await w.pass(2 * MINUTE); expect(w.shape()).toBe("returning/owner"); expect(w.me().cli).toBe("claude"); expect(w.codes()).toEqual(["switched_at", "typed"]);
    wall.open(); wall.ready(); await w.is("waiting/declined"); expect(w.me().cli).toBe("gemini");
  });
  test("정말 일하는 중이면 지금처럼 말없이 다시 해 본다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }), wall = refuse(w, null); await w.ownerHits(); await until(() => wall.tries() >= 1, "해 봄"); await settle(w); expect(w.codes()).toEqual([]); expect(w.allCards()).toEqual([]);
    wall.open(); await w.pass(2 * MINUTE); await w.is("switched"); expect(w.codes()).toEqual(["switched_at"]);
  });
});

test("닫지 못한 까닭은 API 에도 실린다. 코드는 옛 앱이 아는 것 그대로다", async () => {
  const w = await autoWorld(), stop = w.runner.stop; w.runner.stop = async () => { throw new CoreError("input_busy", "입력칸", false, "not_written", undefined, "close_screen_covered"); };
  const error = await w.orch.patchMemberConfig(w.S, { cli: "claude" }).catch((e: unknown) => e); w.runner.stop = stop;
  expect(error).toBeInstanceOf(ApiError); expect(error).toMatchObject({ status: 409, code: "close_draft_present", reason: "close_screen_covered" });
});
