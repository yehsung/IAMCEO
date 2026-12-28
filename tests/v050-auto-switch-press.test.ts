// 0.5.0 비서 AI 자동 전환, 명세 5절 나의 앞쪽: 대표가 무엇을 했을 때. 줄과 칸마다 시험 하나다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { asking, autoWorld, ON, returning, switched, waiting, WEEK, type AutoWorld } from "./auto-switch-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const refuses = async (work: Promise<unknown>) => { expect(await work.then(() => null, e => ({ status: e.status, code: e.code }))).toEqual({ status: 409, code: "secretary_ai_switch_changed" }); };
const settings = (w: AutoWorld) => w.store.getSettings().secretaryAutoSwitch;
const mode = (w: AutoWorld) => w.store.getSecretaryMode(w.project.id);
/** 다시 붙잡힌 채 원래 AI 에 있고, 대표의 말이 남아 있다. */
const waitsAtHome = (w: AutoWorld) => { expect(w.me().cli).toBe("gemini"); expect(w.orch.apiRecovery.usageLimited(w.S)).toBe(true); };

describe("스위치를 켬", () => {
  test("묻는 중: 바로 전환. 새 카드도 알림도 없다", async () => {
    const w = await asking(), before = w.pushes(), cards = w.allCards().length;
    await w.switchOn({ on: true, ais: ["gemini", "claude"] }); await w.is("switched");
    expect(w.pushes()).toEqual(before); expect(w.notes().at(-1)).toMatchObject({ code: "switched_at", alert: "none" });
    expect(w.cards()).toEqual([]); expect(w.allCards()).toHaveLength(cards);
    await until(() => w.envelope(w.m.id).length === 2, "받음");
  });
  test("전환 중: 그대로", async () => {
    const w = await switched(), before = w.view();
    await w.switchOn({ on: true }); await w.calm(); expect(w.view()).toEqual(before!); expect(settings(w)).toEqual(ON);
  });
  test("돌아오는 중: off 면 전환 중으로, 아니면 그대로", async () => {
    const off = await returning("off"); await off.switchOn({ on: true, ais: ["gemini", "claude"] }); await off.is("switched");
    await off.answers(); await off.is("switched"); expect(off.me().cli).toBe("claude"); expect(off.codes()).toEqual(["switched_at"]);
    const owner = await returning("owner"); await owner.switchOn({ on: true, ais: ["gemini", "claude", "codex"] }); await owner.calm(); expect(owner.shape()).toBe("returning/owner");
    const reset = await returning("reset"); await reset.switchOn({ on: true, ais: ["gemini", "claude", "codex"] }); await reset.calm(); expect(reset.shape()).toBe("returning/reset");
  });
  test("기다림: 다시 판정한다. declined 는 그대로", async () => {
    const off = await waiting("off"), pushes = off.pushes();
    await off.switchOn({ on: true }); await off.is("switched"); expect(off.pushes()).toEqual(pushes); expect(off.cards()).toEqual([]);
    const declined = await waiting("declined"); await declined.switchOn({ on: true, ais: ["gemini", "claude", "codex"] }); await declined.calm(); expect(declined.shape()).toBe("waiting/declined");
  });
});

describe("스위치를 끔", () => {
  test("묻는 중: 물음을 거두고 비서만 걸린 카드를 닫는다", async () => {
    const w = await asking(), n = w.notes().length;
    await w.switchOn({ on: false }); await w.is("waiting/off");
    expect(w.cards()).toEqual([]); expect(w.notes()).toHaveLength(n); expect(w.pushes()).toEqual(["ask"]); expect(w.view()!.choices).toBeUndefined();
  });
  test("전환 중: 쉬고 있으면 바로 돌아가 기다린다. 카드도 알림도 없다", async () => {
    const w = await switched();
    await w.switchOn({ on: false }); await w.is("waiting/off"); waitsAtHome(w);
    expect(w.codes()).toEqual(["switched_at", "went_back_at"]); expect(w.notes().at(-1)!.alert).toBe("none"); expect(w.allCards()).toEqual([]); expect(w.pushes()).toEqual(["switched"]);
  });
  test("전환 중: 답하는 중이면 마친 뒤에 돌아간다", async () => {
    const w = await returning("off"); expect(w.me().cli).toBe("claude");
    await w.answers(); await w.is("waiting/off"); waitsAtHome(w); expect(w.store.replyOf(w.m.id)?.state).toBe("replied");
  });
  test("허락에서 빌린 AI 만 빼도 돌아간다", async () => {
    const w = await switched(); await w.switchOn({ on: true, ais: ["gemini", "codex"] }); await w.is("waiting/off"); waitsAtHome(w);
  });
  test("돌아오는 중: 그대로", async () => {
    for (const cause of ["owner", "reset"] as const) { const w = await returning(cause); await w.switchOn({ on: false }); await w.calm(); expect(w.shape()).toBe(`returning/${cause}`); }
  });
  test("기다림: waiting/off", async () => {
    for (const why of ["all_limited", "five_hour"] as const) { const w = await waiting(why); await w.switchOn({ on: false }); await w.is("waiting/off"); expect(w.pushes()).toEqual(why === "all_limited" ? ["stuck"] : []); }
  });
});

describe("물음에 답한다", () => {
  test("Claude 로 답하기: 켜지고, 앞서 허락한 AI 는 남고, 바로 바뀐다", async () => {
    const w = await asking();
    await w.press("use", "claude"); await w.is("switched");
    expect(settings(w)).toEqual({ on: true, ais: ["claude"] }); expect(w.pushes()).toEqual(["ask"]); expect(w.cards()).toEqual([]); expect(w.notes().at(-1)).toMatchObject({ code: "switched_at", alert: "none" });
    const wider = await asking({ auto: { on: true, ais: ["gemini", "codex"] }, ready: { codex: "login_needed" } });
    await wider.press("use", "claude"); await wider.is("switched"); expect(settings(wider)).toEqual({ on: true, ais: ["gemini", "claude", "codex"] });
  });
  test("기다리기: 고른 적이 없었으면 끔", async () => {
    const w = await asking();
    await w.press("wait"); await w.is("waiting/off");
    expect(settings(w)).toEqual({ on: false, ais: [] }); expect(w.codes()).toEqual(["ask_at", "waited_at"]); expect(w.cards()).toEqual([]); expect(w.pushes()).toEqual(["ask"]);
  });
  test("기다리기: 켜져 있었으면 이 한도만 기다린다", async () => {
    const w = await asking({ auto: { on: true, ais: ["gemini", "codex"] } });
    await w.press("wait"); await w.is("waiting/declined"); expect(settings(w)).toEqual({ on: true, ais: ["gemini", "codex"] });
  });
  test("전환 중·돌아오는 중·기다림에서 기다리기는 409, 방금 같은 것을 눌렀으면 그대로", async () => {
    const w = await switched(); await refuses(w.press("wait")); await refuses(w.press("use", "claude"));
    const r = await returning("owner"); await refuses(r.press("wait"));
    const q = await waiting("all_limited"); await refuses(q.press("wait"));
    const a = await asking(); await a.press("wait"); await a.is("waiting/off"); await a.press("wait"); expect(a.codes()).toEqual(["ask_at", "waited_at"]); await refuses(a.press("use", "claude"));
  });
  test("카드의 답은 대화의 버튼과 같은 일을 한다. 같은 답이 또 와도 된다", async () => {
    const w = await asking(), card = w.cards()[0]!;
    expect((await w.orch.answerDecision(card.id, { choice: "model:@claude" })).status).toBe("closed"); await w.is("switched"); expect(settings(w)).toEqual({ on: true, ais: ["claude"] });
    expect((await w.orch.answerDecision(card.id, { choice: "model:@claude" })).id).toBe(card.id);
    expect(await w.orch.answerDecision(card.id, { choice: "model:@wait" }).then(() => 200, e => e.status)).toBe(409); expect(settings(w)).toEqual({ on: true, ais: ["claude"] });
    const b = await asking(); await b.orch.answerDecision(b.cards()[0]!.id, { choice: "model:@wait" }); await b.is("waiting/off"); expect(settings(b)).toEqual({ on: false, ais: [] });
  });
  test("카드의 이어가기: 풀렸으면 평소, 아니면 그대로", async () => {
    for (const make of [() => asking(), () => waiting("all_limited")]) {
      const w: AutoWorld = await make(), state = w.shape(), card = w.cards()[0]!, before = w.notes().length;
      await w.orch.answerDecision(card.id, { choice: "resume" }); await until(() => w.runner.isBusy(w.S), "이어 봄");
      w.full(); await w.is(state); expect(w.notes()).toHaveLength(before);
      w.left("gemini", {}); await w.orch.answerDecision(w.cards()[0]!.id, { choice: "resume" }); await w.answers(); await w.is("none"); expect(w.me().cli).toBe("gemini"); expect(settings(w)?.on).toBe(state === "asking" ? null : true);
    }
  });
});

describe("돌아가기와 계속 쓰기", () => {
  test("묻는 중과 기다림에서는 409", async () => {
    for (const make of [() => asking(), () => waiting("all_limited")]) { const w: AutoWorld = await make(); await refuses(w.press("return")); await refuses(w.press("keep")); }
  });
  test("전환 중 돌아가기: 원래 대화로 돌아가 기다리고, 같은 한도 안에서는 다시 바뀌지 않는다", async () => {
    const w = await switched(), first = w.runner.starts.find(s => s.memberId === w.S)!;
    await w.press("return"); await w.is("waiting/declined"); waitsAtHome(w); expect(first.cli).toBe("gemini"); expect(w.runner.starts.at(-1)).toMatchObject({ cli: "gemini", resume: true });
    expect(w.codes()).toEqual(["switched_at", "went_back_at"]); expect(w.allCards()).toEqual([]); expect(settings(w)).toEqual(ON);
    await w.orch.sendUserMessage(w.project.id, { text: "아직이야?" }); await w.calm(); await w.pass(6 * 60_000); expect(w.shape()).toBe("waiting/declined"); expect(w.me().cli).toBe("gemini");
  });
  test("돌아가기를 누른 뒤 새 말이 와도 하던 답은 끊지 않는다. 새 말만 원래 AI 에서 기다린다", async () => {
    for (const cause of ["owner", "off"] as const) {
      const w = await returning(cause), next = await w.orch.sendUserMessage(w.project.id, { text: "이것도 봐 줘" });
      await w.calm(); expect(w.shape()).toBe(`returning/${cause}`); expect(w.runner.isBusy(w.S)).toBe(true); expect(w.envelope(w.m.id).length).toBe(2); expect(w.envelope(next.id).length).toBe(0);
      await w.answers(); await w.is(cause === "owner" ? "waiting/declined" : "waiting/off");
      expect(w.store.getMessage(w.m.id)!.delivery).toBe("delivered"); expect(w.envelope(w.m.id).length).toBe(2);
    }
  });
  test("돌아오는 중 돌아가기: 그대로(200)", async () => { const w = await returning("reset"); await w.press("return"); expect(w.shape()).toBe("returning/reset"); });
  test("이미 풀렸는데 돌아가기를 누르면 평소다", async () => {
    const w = await switched(); w.left("gemini", {}); await w.press("return"); await w.is("none"); expect(w.me().cli).toBe("gemini"); expect(w.notes().at(-1)).toMatchObject({ code: "returned", alert: "none" }); expect(w.pushes()).toEqual(["switched"]);
  });
  test("계속 쓰기: 이 AI 가 새 원래 AI 다. 돌아오는 중에도 된다", async () => {
    for (const make of [() => switched(), () => returning("owner"), () => returning("reset")]) {
      const w: AutoWorld = await make(); await w.press("keep"); await w.is("none");
      expect(mode(w).cli).toBe("claude"); expect(w.me().cli).toBe("claude"); expect(w.notes().at(-1)).toMatchObject({ code: "kept", alert: "none" });
      w.left("gemini", {}); if (w.runner.isBusy(w.S)) await w.answers(); await w.pass(5 * 86_400_000); expect(w.shape()).toBe("none"); expect(w.me().cli).toBe("claude");
      expect((await w.orch.secretaryAi?.(w.project.id)) ?? null).toBeNull();
    }
  });
  test("두 기기: 같은 버튼은 둘 다 되고, 묵은 다른 버튼과 다른 한도는 409", async () => {
    const w = await asking(), episode = w.view()!.episode;
    await Promise.all([w.press("use", "claude"), w.press("use", "claude")]); await w.is("switched"); await w.press("use", "claude", undefined, episode);
    await refuses(w.press("wait", undefined, undefined, episode)); expect(settings(w)?.on).toBe(true); expect(w.codes()).toEqual(["ask_at", "switched_at"]);
    await refuses(w.press("return", undefined, undefined, "lim_other"));
    await w.press("return"); await w.press("return"); await refuses(w.press("keep").then(() => w.calm()).then(() => w.press("return")).then(() => w.press("keep")));
  });
});

describe("대표가 직접 고른다", () => {
  test("팀원 상세에서 원래 AI: 묻는 중·돌아오는 중·기다림은 그대로, 전환 중은 돌아가기", async () => {
    const a = await asking(); await a.orch.patchMemberConfig(a.S, { cli: "gemini" }); await a.is("asking");
    const q = await waiting("all_limited"); await q.orch.patchMemberConfig(q.S, { cli: "gemini" }); await q.is("waiting/all_limited");
    const r = await returning("reset"); await r.orch.patchMemberConfig(r.S, { cli: "gemini" }); await r.is("returning/reset");
    const w = await switched(); await w.orch.patchMemberConfig(w.S, { cli: "gemini" }); await w.is("waiting/declined"); waitsAtHome(w); expect(mode(w).cli).toBe("gemini");
  });
  test("프로젝트 설정에서 원래 AI 가 그대로 실려 와도 고른 것이 아니다", async () => {
    for (const make of [() => asking(), () => switched(), () => returning("owner"), () => waiting("all_limited")]) {
      const w: AutoWorld = await make(), before = w.shape(), at = w.me().cli;
      await w.orch.setSecretaryMode(w.project.id, { enabled: true, cli: "gemini" }); await w.calm();
      expect(w.shape()).toBe(before); expect(w.me().cli).toBe(at); expect(w.store.requireProject(w.project.id).secretary?.cli).toBe("gemini");
    }
  });
  test("빌린 AI 를 고르면 계속 쓰기: 팀원 상세와 프로젝트 설정", async () => {
    for (const make of [() => switched(), () => returning("owner")]) for (const pick of [(w: AutoWorld) => w.orch.patchMemberConfig(w.S, { cli: "claude" }), (w: AutoWorld) => w.orch.setSecretaryMode(w.project.id, { enabled: true, cli: "claude" })]) {
      const w: AutoWorld = await make(); await pick(w); await w.is("none"); expect(mode(w).cli).toBe("claude"); expect(w.codes().at(-1)).toBe("kept");
    }
  });
  test("또 다른 AI 를 고르면 평소이고 스위치는 그대로다", async () => {
    for (const make of [() => asking({ ready: { codex: "ready" } }), () => switched({ ready: { codex: "ready" } }), () => waiting("all_limited", { ready: { codex: "ready" }, left: { gemini: WEEK, claude: { week: 5 }, codex: { week: 5 } } })])
      for (const pick of [(w: AutoWorld) => w.change({ cli: "codex" }), (w: AutoWorld) => w.orch.setSecretaryMode(w.project.id, { enabled: true, cli: "codex" })]) {
        const w: AutoWorld = await make(), on = settings(w); await pick(w); await w.is("none");
        expect(w.me().cli).toBe("codex"); expect(mode(w).cli).toBe("codex"); expect(settings(w)).toEqual(on); expect(w.orch.apiRecovery.usageLimited(w.S)).toBe(false); expect(w.cards()).toEqual([]);
      }
  });
  test("돌아오는 중에 또 다른 AI 를 고른다", async () => {
    const w = await returning("owner", { ready: { codex: "ready" } });
    const pick = w.change({ cli: "codex" }); await Bun.sleep(30);
    await w.act("post", { kind: "진행", title: "네, 봤어요" }); w.runner.end(w.S); await pick; await w.is("none"); expect(w.me().cli).toBe("codex"); expect(mode(w).cli).toBe("codex");
  });
  test("모델만 바꾼다: 묻는 중과 기다림은 원래 AI 의 설정으로, 전환 중과 돌아오는 중은 빌린 동안만", async () => {
    for (const make of [() => asking(), () => waiting("declined")]) {
      const w: AutoWorld = await make(), state = w.shape(), notes = w.codes(), pushes = w.pushes();
      await w.change({ modelOverride: "gemini-4-argon" }); expect(mode(w)).toMatchObject({ cli: "gemini", model: "gemini-4-argon" });
      // 고른 모델로 다시 해 보고, 그것도 막히면 있던 자리로 돌아온다. 또 알리지 않는다.
      if (state === "waiting/declined") { await w.is("none"); await w.hears("이제 돼?"); }
      await until(() => w.runner.isBusy(w.S), "다시 해 봄"); w.full(); await w.is(state); expect(w.codes()).toEqual(notes); expect(w.pushes()).toEqual(pushes);
    }
    for (const make of [() => switched(), () => returning("owner")]) {
      const w: AutoWorld = await make(), before = mode(w), state = w.shape(), origin = w.rec()!.origin;
      // 일하는 중에는 지금 규칙대로 거절한다. 마치면 돌아가므로 원래 설정이 덮일 일이 없다.
      if (state === "switched") await w.change({ modelOverride: "opus", effortOverride: "high" });
      else expect(await w.orch.patchMemberConfig(w.S, { modelOverride: "opus" }).catch(e => e.code)).toBe("cli_switch_busy");
      await w.calm(); expect(mode(w)).toEqual(before);
      if (state !== "switched") continue;
      expect(w.me()).toMatchObject({ cli: "claude", modelOverride: "opus" }); expect(w.shape()).toBe("switched");
      await w.press("return"); await w.is("waiting/declined"); expect(w.me()).toMatchObject({ cli: "gemini", ...origin });
    }
  });
  test("빌린 동안 고른 모델로 계속 쓴다", async () => {
    const w = await switched(); await w.change({ modelOverride: "opus" }); await w.press("keep"); await w.is("none"); expect(mode(w)).toMatchObject({ cli: "claude", model: "opus" });
  });
});

test("AI 하나만 쓰는 사람: 물음도 새 글도 없이 지금의 카드로 기다렸다가 저절로 잇는다", async () => {
  const w = await autoWorld({ cli: "claude", ready: { gemini: "not_installed", claude: "ready", codex: "not_installed" }, left: { claude: WEEK } }), m = await w.ownerHits();
  await w.is("waiting/no_other"); expect(w.cards()).toHaveLength(1); expect(w.notes()).toEqual([]);
  w.left("claude", {}); await w.pass(5 * 86_400_000); await until(() => w.envelope(m.id).length === 2, "이음"); await w.answers(); await w.is("none"); expect(w.cards()).toEqual([]);
});
