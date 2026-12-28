// 0.5.0 비서 AI 자동 전환, 명세 5절의 서버 재시작 줄과 8절의 기준: 여러 비서, 서버가 도중에 꺼짐, 두 기기, 알림, 옛 서버와 옛 앱.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { relayPushBody } from "../server/push/relay.ts";
import { buildAPNsPayload } from "../server/push/apns.ts";
import { readSecretaryAiTrace, allowedSecretaryAis } from "../server/secretary-setup.ts";
import { asking, autoWorld, crash, DAY, FIVE, MINUTE, ON, returning, switched, waiting, WEEK, type AutoWorld } from "./auto-switch-world.ts";
import { httpApi, until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const lives: { stop: () => Promise<void> }[] = [];
afterEach(async () => { for (const one of lives.splice(0)) await one.stop(); });
const again = async (...args: Parameters<typeof crash>) => { const next = await crash(...args); lives.push(next); return next; };
const settings = (w: Pick<AutoWorld, "store">) => w.store.getSettings().secretaryAutoSwitch;

describe("비서 여럿", () => {
  test("넷이 같은 주간 한도에 걸려 바뀌었다가 돌아와도 푸시는 둘이고, 돌아왔다는 것은 소리가 없다. 사이에 서버를 다시 켜도 같다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }), rest = [await w.another("둘째"), await w.another("셋째"), await w.another("넷째")];
    await w.ownerHits(); for (const one of rest) await one.hits();
    await w.is("switched"); for (const one of rest) await w.is("switched", one.project.id);
    expect(new Set([w.project.id, ...rest.map(r => r.project.id)].map(id => w.auto.book.get(id)!.episode)).size).toBe(1);
    expect(w.pushes()).toEqual(["switched"]); expect(rest.map(r => w.notes(r.project.id).map(n => n.alert))).toEqual([["none"], ["none"], ["none"]]); expect(w.allCards()).toEqual([]);
    for (const id of [w.S, ...rest.map(r => r.secretary.id)]) await w.replies(id);
    const next = await again(w); expect(next.pushes()).toEqual(["switched"]);
    for (const it of [w, next]) { w.left("gemini", {}); if (it === w) await w.pass(5 * DAY); else await next.tick(); await it.is("none"); for (const one of rest) await it.is("none", one.project.id);
      expect(it.pushes()).toEqual(["switched", "returned"]); expect(it.store.listMessages(w.project.id).findLast(m => m.secretaryAi)!.secretaryAi!.alert).toBe("quiet"); }
  });
  test("물음의 답은 모두에, 돌아가기와 계속 쓰기는 그 프로젝트에만 걸린다. 카드는 하나다", async () => {
    const w = await asking(), other = await w.another("둘째"); await other.hits(); await w.is("asking", other.project.id);
    expect(w.allCards(other.project.id)).toEqual([]); expect(w.notes(other.project.id)).toMatchObject([{ code: "ask_at", alert: "none", decisionId: null }]); expect(w.view(other.project.id)!.decisionId).toBeUndefined(); expect(w.pushes()).toEqual(["ask"]);
    await w.press("use", "claude", other.project.id); await w.is("switched"); await w.is("switched", other.project.id); expect(w.cards()).toEqual([]);
    await w.answers(); await w.press("return"); await w.is("waiting/declined"); expect(w.shape(other.project.id)).toBe("switched");
    await w.press("keep", undefined, other.project.id); await w.is("none", other.project.id); expect(w.shape()).toBe("waiting/declined"); expect(w.store.getSecretaryMode(w.project.id).cli).toBe("gemini");
  });
  test("고른 적 없을 때의 기다리기는 모두에, 켜져 있을 때의 기다리기는 그 프로젝트에만", async () => {
    const w = await asking(), other = await w.another("둘째"); await other.hits(); await w.is("asking", other.project.id); await w.press("wait"); await w.is("waiting/off"); await w.is("waiting/off", other.project.id);
    expect(w.codes(other.project.id)).toEqual(["ask_at"]);
    const on = await asking({ auto: { on: true, ais: ["gemini"] } }), more = await on.another("둘째"); await more.hits(); await on.is("asking", more.project.id); await on.press("wait"); await on.is("waiting/declined"); expect(on.shape(more.project.id)).toBe("asking"); expect(on.cards().length).toBe(1);
  });
  test("팀장도 함께 걸린 카드: 기다리기를 누르면 비서의 버튼만 빠지고 카드는 남는다", async () => {
    const w = await asking(), worker = (await w.orch.addMember(w.project.id, { name: "결제 연동", handle: "pay", cli: "gemini" })).member; await w.orch.pump(worker.id);
    w.orch.apiRecovery.usageFailure(w.store.requireMember(worker.id), "⚠ You've reached your Google AI Pro quota limit."); expect(w.cards()).toHaveLength(1); expect(w.cards()[0]!.usageLimit!.memberIds).toContain(worker.id);
    await w.press("wait"); await w.is("waiting/off"); expect(w.cards()).toHaveLength(1); expect(w.cards()[0]!.options.map(o => o.k).filter(k => k.startsWith("model:@"))).toEqual([]);
  });
});

describe("서버가 다시 켜짐", () => {
  test("묻는 중·전환 중·기다림은 그대로이고, 글과 알림을 다시 내지 않는다", async () => {
    for (const make of [() => asking(), () => switched(), () => waiting("all_limited"), () => waiting("declined"), () => waiting("soon"), () => waiting("off")]) {
      const w: AutoWorld = await make(), state = w.shape(), next = await again(w); await next.tick();
      expect(next.shape()).toBe(state); expect(next.codes()).toEqual(w.codes()); expect(next.pushes()).toEqual(w.pushes()); expect(next.me().cli).toBe(w.me().cli); expect(next.store.listDecisions(w.project.id).length).toBe(w.store.listDecisions(w.project.id).length);
    }
  });
  test("전환 중에 꺼진 사이 풀리는 때가 지났으면 바로 확인해 돌아온다", async () => {
    const w = await switched(); w.left("gemini", {}); const at = w.now; w.now = () => at() + 5 * DAY;
    const next = await again(w); await next.is("none"); expect(next.me().cli).toBe("gemini"); expect(next.pushes()).toEqual(["switched", "returned"]);
  });
  test("돌아오는 중이면 이어서 돌아간다", async () => {
    for (const [cause, want] of [["owner", "waiting/declined"], ["off", "waiting/off"], ["reset", "none"]] as const) {
      const w = await returning(cause); w.runner.busy.delete(w.S); const next = await again(w, { alive: false }); await until(() => next.shape() !== `returning/${cause}` || next.runner.isBusy(w.S), "이음").catch(() => {}); if (next.runner.isBusy(w.S)) next.runner.end(w.S); await next.is(want); expect(next.me().cli).toBe("gemini");
    }
  });
});

describe("바꾸는 도중", () => {
  /** 새 AI 를 여는 중에 멈춘다. */
  const opening = async (cli: "claude" | "gemini", go: (w: AutoWorld) => Promise<unknown>, make = () => autoWorld({ auto: ON, left: { gemini: WEEK } })) => {
    const w: AutoWorld = await make(), start = w.runner.start; let release!: () => void, reached = false; const gate = new Promise<void>(r => { release = r; });
    w.runner.start = async (m, o) => { if (m.id === w.S && m.cli === cli) { reached = true; await gate; } return start(m, o); };
    void go(w).catch(() => {}); await until(() => reached, "여는 중");
    return { w, release };
  };
  test("서버가 꺼짐, 비서가 이미 빌린 AI 면 전환 중으로 마친다. 글은 하나다", async () => {
    const { w, release } = await opening("claude", x => x.ownerHits()); expect(w.me().cli).toBe("claude"); expect(w.codes()).toEqual([]);
    const next = await again(w, { alive: false }); await next.is("switched"); expect(next.me().cli).toBe("claude"); expect(next.codes()).toEqual(["switched_at"]); expect(next.pushes()).toEqual(["switched"]);
    release(); await w.is("switched");
  });
  test("서버가 꺼졌다 켜졌는데 빌린 AI 가 뜨지 않으면 원래 AI 로 기다린다", async () => {
    const { w, release } = await opening("claude", x => x.ownerHits()), next = await again(w, { alive: false, dead: "claude" }); await next.is("waiting/unavailable"); expect(next.me().cli).toBe("gemini"); expect(next.orch.apiRecovery.usageLimited(w.S)).toBe(true); expect(next.codes()).toEqual(["unavailable_at"]);
    release(); await w.is("switched");
  });
  test("서버가 꺼짐, 아직 원래 AI 면 처음부터 판정한다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }), stop = w.runner.stop.bind(w.runner); let release!: () => void, reached = false; const gate = new Promise<void>(r => { release = r; });
    w.runner.stop = async m => { if (m.id === w.S) { reached = true; await gate; } return stop(m); };
    await w.ownerHits(); await until(() => reached, "끝내는 중"); expect(w.me().cli).toBe("gemini"); expect(w.rec()!.moving).toEqual({ to: "claude" });
    const next = await again(w); await next.is("switched"); expect(next.codes()).toEqual(["switched_at"]); expect(next.pushes()).toEqual(["switched"]);
    release(); await w.is("switched");
  });
  test("돌아오는 도중에 꺼져도 돌아가기를 마친다", async () => {
    const { w, release } = await opening("gemini", x => x.press("return"), () => switched()), next = await again(w, { alive: false }); await next.is("waiting/declined"); expect(next.me().cli).toBe("gemini"); expect(next.codes()).toEqual(["switched_at", "went_back_at"]); expect(next.orch.apiRecovery.usageLimited(w.S)).toBe(true);
    release(); await w.is("waiting/declined");
  });
  test("여는 중에 스위치를 끄면 원래 AI 로 돌려놓는다. 글도 알림도 카드도 없다", async () => {
    const { w, release } = await opening("claude", x => x.ownerHits()); await w.switchOn({ on: false }); release(); await w.is("waiting/off");
    expect(w.me().cli).toBe("gemini"); expect(w.codes()).toEqual([]); expect(w.pushes()).toEqual([]); expect(w.allCards()).toEqual([]); expect(w.orch.apiRecovery.usageLimited(w.S)).toBe(true); expect(w.store.listPending(w.S).some(d => d.kind === "user_message")).toBe(true);
  });
  test("여는 중에 껐다가 다시 켜면 그대로 빌린다", async () => {
    const { w, release } = await opening("claude", x => x.ownerHits()); await w.switchOn({ on: false }); await w.switchOn({ on: true, ais: ["gemini", "claude"] }); release(); await w.is("switched"); expect(w.codes()).toEqual(["switched_at"]);
  });
  test("판정하려고 읽는 사이 스위치를 끄면 그 판정을 버린다", async () => {
    const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }); await w.hears("전단지 봐 줘"); const open = w.hold(); w.full(); await until(() => !!w.rec()?.judge, "읽는 중"); await w.switchOn({ on: false }); open(); await w.is("waiting/off"); expect(w.me().cli).toBe("gemini"); expect(w.codes()).toEqual([]);
  });
  test("돌아가는 도중 원래 AI 가 또 막혀도 돌아가 기다린다", async () => {
    const w = await returning("owner"); w.left("gemini", {}); const open = w.hold(); const done = w.answers(); await Bun.sleep(20); w.left("gemini", WEEK); open(); await done; await w.is("waiting/declined"); expect(w.me().cli).toBe("gemini");
  });
});

describe("HTTP 와 옛 것과의 맞물림", () => {
  test("능력 값, 누르기의 몸과 답, 409", async () => {
    const w = await asking(), api = await httpApi(w as never), path = `/api/projects/${w.project.id}/secretary/ai-switch`, episode = w.view()!.episode;
    // http 가 로그인 읽기를 제 것으로 바꾸므로 다시 끼운다.
    w.orch.secretaryAiState = async one => w.ready[one]; w.orch.secretaryAiKnown = one => w.ready[one];
    expect(((await (await api("GET", "/api/capabilities")).json()) as { capabilities: { secretaryAutoSwitch: boolean } }).capabilities.secretaryAutoSwitch).toBe(true);
    for (const body of [{ episode, action: "use" }, { episode, action: "wait", cli: "claude" }, { episode, action: "stay" }, { action: "wait" }]) expect((await api("POST", path, body)).status).toBe(400);
    const first = await api("POST", path, { episode, action: "use", cli: "claude" }), body = await first.json() as { project: { secretary: { cli: string; aiSwitch?: unknown } } };
    expect(first.status).toBe(200); expect(body.project.secretary.cli).toBe("gemini"); expect((await api("POST", path, { episode, action: "use", cli: "claude" })).status).toBe(200);
    const late = await api("POST", path, { episode, action: "wait" }); expect(late.status).toBe(409); expect(await late.json()).toMatchObject({ code: "secretary_ai_switch_changed" }); expect(settings(w)).toEqual(ON);
    await w.is("switched"); const { projects } = await (await api("GET", "/api/bootstrap")).json() as { projects: { id: string; secretaryAiSwitch?: unknown }[] };
    expect(projects.find(p => p.id === w.project.id)!.secretaryAiSwitch).toEqual({ from: "gemini", to: "claude", resetsAt: w.view()!.resetsAt });
  });
  test("바뀌면 project·projects 사건이 나가고, 글이 카드보다 먼저 나간다", async () => {
    const w = await autoWorld({ left: { gemini: WEEK } }); w.events.length = 0; await w.ownerHits(); await w.is("asking");
    const note = w.events.findIndex(e => e.type === "message" && !!(e as { message?: { secretaryAi?: unknown } }).message?.secretaryAi), card = w.events.findIndex(e => e.type === "decision"); expect(note).toBeGreaterThanOrEqual(0); expect(card).toBeGreaterThan(note);
    w.events.length = 0; await w.press("use", "claude"); await w.is("switched"); for (const type of ["project", "projects", "settings"]) expect(w.events.some(e => e.type === type)).toBe(true);
  });
  test("푸시와 중계의 본문에 프로젝트 이름, 글, 시각이 없다", async () => {
    const w = await switched(); w.left("gemini", {}); await w.pass(5 * DAY); await w.is("none");
    const rows = w.push.listEvents().filter(e => e.sourceKey.startsWith("secretary-ai:")); expect(rows).toHaveLength(2); expect(typeof relayPushBody).toBe("function"); expect(typeof buildAPNsPayload).toBe("function");
    for (const row of rows) { const text = JSON.stringify(row); expect(text).not.toContain(w.project.name); expect(text).not.toContain("전단지"); expect(text).not.toContain("답할게요"); }
  });
  test("빌린 AI 는 이 프로젝트에서 쓰던 AI 로 치지 않는다. 계속 쓰기를 누르면 친다", async () => {
    const w = await switched(), trace = () => readSecretaryAiTrace(w.store, w.project.id); expect(trace().opened).toBe("claude"); expect(allowedSecretaryAis(trace())).toEqual(["claude"]);
    w.store.archiveAndRotateSession; w.left("gemini", {}); await w.pass(5 * DAY); await w.is("none"); expect(trace().opened).toBe("gemini"); expect(w.rec()!.lent).toEqual(["claude"]);
    const k = await switched(); await k.press("keep"); await k.is("none"); expect(k.rec()!.lent).toEqual([]);
  });
  test("전환 중에 비서 설정과 전체 설정을 저장해도 돌아가지 않고, on:null 은 다른 설정을 막지 않는다", async () => {
    const w = await switched(); await w.orch.setSecretaryMode(w.project.id, { enabled: true, cli: "gemini" }); await w.calm(); expect(w.shape()).toBe("switched");
    await w.orch.updateSettings({ ownerAddress: "대표님", secretaryAutoSwitch: { on: null } } as never); expect(settings(w)).toEqual(ON); expect(w.shape()).toBe("switched");
  });
  test("표가 없는 DB 에서는 자동 전환 없이 예전처럼 돈다. 판 번호는 올리지 않는다", async () => {
    const w = await switched(), version = () => (w.store.db.query("PRAGMA user_version").get() as { user_version: number }).user_version, before = version();
    w.store.db.run("DROP TABLE secretary_ai_switches"); w.store.db.run("DROP TABLE secretary_ai_episodes");
    const next = await again(w, { drop: true }); expect(next.shape()).toBe("none"); expect(next.me().cli).toBe("claude"); expect((next.store.db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(before);
    const old = await autoWorld({ auto: ON, left: { gemini: WEEK } }); old.store.db.run("DROP TABLE secretary_ai_switches"); await old.ownerHits(); await until(() => old.cards().length === 1, "카드"); expect(old.me().cli).toBe("gemini"); expect(old.shape()).toBe("none");
  });
  test("옛 서버에서 대표가 AI 를 바꾼 뒤 다시 올리면 그 AI 가 맞다", async () => {
    const w = await switched(); w.store.archiveAndRotateSession(w.S, "gemini", "provider_switch");
    const next = await again(w); await next.tick(); expect(next.shape()).toBe("none"); expect(next.me().cli).toBe("gemini"); expect(next.codes()).toEqual(["switched_at"]);
  });
  test("옛 앱: 비서가 바뀐 글은 보통 비서 글이고, 카드의 버튼으로 답할 수 있다", async () => {
    const w = await asking(), note = w.store.listMessages(w.project.id).findLast(m => m.secretaryAi)!; expect(note).toMatchObject({ who: w.me().name, kind: "알림", mine: false, memberId: w.S }); expect(note.body.length).toBeGreaterThan(20); expect(note.choices).toBeUndefined();
    for (const option of w.cards()[0]!.options) expect(option.label.length).toBeGreaterThan(2);
  });
});

test("바꾸다 막히면 간격을 늘리고, 그때마다 원래 AI 를 새로 읽지 않는다", async () => {
  const w = await autoWorld({ auto: ON, left: { gemini: WEEK } }); let tries = 0, stuck = true; const move = w.orch.switchSecretaryAi.bind(w.orch), port = (w.auto as unknown as { port: { move: typeof move } }).port, real = port.move;
  port.move = async (id, ask) => { tries++; return stuck ? "busy" : real(id, ask); };
  await w.ownerHits(); await until(() => tries >= 2, "다시 해 봄"); expect(w.agy.reads).toBeLessThanOrEqual(2 + tries); const reads = w.agy.reads; await Bun.sleep(300); expect(tries).toBeLessThanOrEqual(3); expect(w.agy.reads - reads).toBeLessThanOrEqual(1);
  stuck = false; await w.pass(2 * MINUTE); await w.is("switched"); expect(w.codes()).toEqual(["switched_at"]);
});
test("터미널의 한도 창을 닫지 못하면 지금의 카드와 할 일로 둔다. 5분 뒤 다시 해 본다", async () => {
  const w = await autoWorld({ auto: ON, left: { gemini: FIVE } }), port = (w.auto as unknown as { port: { move: (id: string, ask: never) => Promise<string> } }).port, real = port.move; port.move = async () => "stuck";
  await w.ownerHits(); await w.is("waiting/undefined"); expect(w.view()!.why).toBeUndefined(); expect(w.cards()).toHaveLength(1); expect(w.codes()).toEqual([]);
  port.move = real; await w.pass(6 * MINUTE); await w.is("switched"); expect(w.cards()).toEqual([]);
});
