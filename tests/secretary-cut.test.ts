// 0.5.0 끊긴 비서 턴(server/secretary-cut.ts): 말을 잃지도, 두 번 답하지도, 두 번 맡기지도 않는다. 실행기는 가짜, 도구 영수증과 저장소는 진짜다. 글은 지어낸 것이다.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { CUT_RESUME_HEAD, isResumeText } from "../server/api-outage.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { carryWorld, LIMIT } from "./carry-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });
type World = Awaited<ReturnType<typeof carryWorld>>;
const toClaude = (w: World) => w.move({ cli: "claude", reason: "quota", limit: LIMIT });
const requests = (w: World) => (w.store.db.query("SELECT COUNT(*) AS n FROM owner_requests WHERE project_id = ?").get(w.project.id) as { n: number }).n;
/** 비서가 진짜 도구로 일을 맡긴다. */
async function asks(w: World, id: string) {
  const done = await w.act("request", { action: "create", source_message_ids: [`#${id}`], note: "전단지 만들기" });
  if (done.isError) throw new Error(done.text);
}

for (const way of ["다른 AI 로 바꿈", "같은 AI 의 한도가 풀림"] as const) describe(way, () => {
  const go = async (w: World) => { if (way === "다른 AI 로 바꿈") expect(await toClaude(w)).toBe("switched"); else await w.reset(); };
  test("답도 한 일도 없이 끊긴 말은 그대로 다시 묻는다. 기다리던 말도 같은 봉투다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
    const m = await w.hears("전단지는 언제 돼?"); await w.limited();
    const n = await w.orch.sendUserMessage(w.project.id, { text: "아, 그리고 글씨도" });
    await go(w);
    await until(() => w.envelope(m.id).length === 2 && w.runner.isBusy(w.S), "다시 물음");
    const env = w.sent().at(-1)!;
    expect(env).toContain(`#${m.id}`); expect(env).toContain(`#${n.id}`);
    expect(env).not.toContain("사용 한도로 하던 일이"); expect(w.envelope(n.id)).toHaveLength(1);
  });

  test("일만 맡기고 끊겼으면 그 일을 적어 답만 하게 한다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
    const m = await w.hears("전단지 만들어 줘"); await asks(w, m.id); await w.limited();
    await go(w);
    await until(() => w.envelope(m.id).length === 2, "다시 물음");
    const env = w.sent().at(-1)!;
    expect(env).toContain(CUT_RESUME_HEAD); expect(env).toContain("이 말로 이미 한 일"); expect(env).toContain("전단지 만들기"); expect(env).toContain("이 일은 다시 하지 않는다");
    expect(env.indexOf(CUT_RESUME_HEAD)).toBeLessThan(env.indexOf(`#${m.id}`));
    expect(requests(w)).toBe(1);
    // 다시 물은 턴이 또 끊겨도 처음 턴에서 한 일을 잊지 않는다.
    await until(() => w.store.listPending(w.S).every(d => !d.wake), "받음"); await w.limited(); await w.reset();
    await until(() => w.sent().filter(x => x.includes("이 말로 이미 한 일")).length === 2, "또 물음");
    expect(w.sent().at(-1)!.split("이 말로 이미 한 일")).toHaveLength(2); expect(w.sent().at(-1)!).toContain("전단지 만들기");
  });

  test("이미 답한 말은 다시 묻지 않고, 남은 일이 있을 때만 잇게 한다. '네'는 대표 칸에 남지 않는다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
    const m = await w.hears("전단지 만들고 글씨도 키워 줘"); await asks(w, m.id);
    await w.act("post", { kind: "진행", title: "둘 다 할게요" }); await w.limited();
    await go(w);
    await until(() => w.sent().at(-1)!.includes("이미 이렇게 답했고"), "이음");
    const env = w.sent().at(-1)!;
    expect(env).toContain("「둘 다 할게요」"); expect(env).toContain("전단지 만들기"); expect(env).toContain("남은 일이 있을 때만");
    expect(w.store.db.query("SELECT COUNT(*) AS n FROM deliveries WHERE ref_id = ?").get(m.id)).toEqual({ n: 1 });
    const before = w.store.db.query("SELECT COUNT(*) AS n FROM messages WHERE member_id = ?").get(w.S);
    w.runner.busy.delete(w.S); w.runner.cb({ type: "turn_end", memberId: w.S, finalText: "네", isError: false }); await Bun.sleep(100);
    expect(w.store.db.query("SELECT COUNT(*) AS n FROM messages WHERE member_id = ?").get(w.S)).toEqual(before);
    expect(w.store.replyOf(m.id)?.state).toBe("replied");
  });

  test("이미 답한 말 뒤에 새 물음이 기다리면 한 봉투로 싣는다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
    await w.hears("전단지 봐 줘"); await w.act("post", { kind: "알림", title: "봤어요" }); await w.limited();
    const n = await w.orch.sendUserMessage(w.project.id, { text: "그럼 인쇄는?" }), before = w.sent().length;
    await go(w);
    await until(() => w.envelope(n.id).length === 1, "새 물음");
    expect(w.sent()).toHaveLength(before + 1); expect(w.sent().at(-1)!).toContain("「봤어요」");
    await w.act("post", { kind: "진행", title: "내일이요" }); await w.finish(); await Bun.sleep(100);
    expect(w.sent()).toHaveLength(before + 1);
    expect(w.store.listPending(w.S).filter(d => isResumeText(d.text))).toEqual([]);
  });

  test("한 봉투의 두 말에 한 번 답했으면 앞말도 답한 것이다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
    w.runner.busy.add(w.S); // 줄에 둘을 모은다.
    const a = await w.orch.sendUserMessage(w.project.id, { text: "하나" }), b = await w.orch.sendUserMessage(w.project.id, { text: "둘" });
    w.runner.busy.delete(w.S); await w.orch.pump(w.S);
    await until(() => w.envelope(b.id).length === 1, "받음"); expect(w.sent().at(-1)!).toContain(`#${a.id}`);
    await w.act("post", { kind: "진행", title: "둘 다 알겠어요" }); await w.limited(); await go(w);
    await until(() => w.sent().at(-1)!.includes("이미 이렇게 답했고"), "이음");
    expect(w.envelope(a.id)).toHaveLength(1); expect(w.envelope(b.id)).toHaveLength(1);
  });

  test("다시 물은 턴이 또 끊겨도 원래 말을 찾아 잇고, 같은 끊김을 두 번 잇지 않는다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
    await w.hears("전단지 봐 줘"); await w.act("post", { kind: "진행", title: "봤어요" }); await w.limited(); await go(w);
    await until(() => w.sent().at(-1)!.includes("이미 이렇게 답했고"), "이음");
    await w.limited(); await w.reset(); await until(() => w.sent().filter(x => x.includes("이미 이렇게 답했고")).length === 2 && w.runner.isBusy(w.S), "또 이음");
    expect(w.sent().at(-1)!).toContain("「봤어요」"); expect(w.sent().at(-1)!).toContain("「전단지 봐 줘」");
    await w.finish(); await Bun.sleep(80);
    expect(w.store.listPending(w.S).filter(d => d.wake)).toEqual([]);
  });
});

test("까닭 모를 오류로 끊겨 같은 말을 다시 물을 때도, 이미 맡긴 일을 적어 두 번 하지 않게 한다", async () => {
  const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
  const m = await w.hears("전단지 만들어 줘"); await asks(w, m.id);
  w.runner.fail(w.S, "stream closed");
  await until(() => w.envelope(m.id).length === 2, "다시 물음");
  const env = w.sent().at(-1)!;
  expect(env).toContain("이 말로 이미 한 일"); expect(env).toContain("전단지 만들기");
  expect(env.indexOf(CUT_RESUME_HEAD)).toBeLessThan(env.indexOf(`#${m.id}`));
  expect(requests(w)).toBe(1);
  // 한 일이 없었으면 말만 다시 묻는다.
  await w.act("post", { kind: "진행", title: "맡겼어요" }); await w.finish();
  const n = await w.hears("언제 돼?"); w.runner.fail(w.S, "stream closed");
  await until(() => w.envelope(n.id).length === 2, "다시 물음 2"); expect(w.sent().at(-1)!).not.toContain(CUT_RESUME_HEAD);
});

test("세션이 까닭 없이 사라지면 끊긴 말을 새 대화에 다시 묻고, 대표 대화에 실행 번호를 적지 않는다", async () => {
  const w = await carryWorld("gemini"); await w.talk("표지는 파랑으로");
  const m = await w.hears("전단지는 언제 돼?");
  w.runner.busy.delete(w.S); w.loseSession();
  w.runner.cb({ type: "status", memberId: w.S, status: "gone" } as never);
  await until(() => w.envelope(m.id).length === 2, "다시 물음");
  expect(w.knows()).toContain("표지는 파랑으로");
  expect(w.lines().join("\n")).not.toMatch(/실행 run|중단 —/);
});

test("Mac 이 다시 켜져 같은 대화를 이어 열면 끊긴 말을 다시 묻고, 대표가 재운 턴은 다시 묻지 않는다", async () => {
  const w = await carryWorld("claude"); await w.talk("표지는 파랑으로");
  const m = await w.hears("전단지는 언제 돼?"), run = w.store.listPendingExecutions().find(r => r.memberId === w.S)!;
  const orch = w.orch as never as { endExecution: (member: unknown, result: string, why: unknown, code?: null, turn?: null, lost?: boolean) => void; restartReopen: { settleRestartWake: (id: string, how: string) => void }; runtime: (id: string) => { turn: unknown } };
  w.store.setRestartWake(w.S, { generation: run.identity.sessionGeneration, state: "opening", runIds: [], resumeId: null } as never);
  w.runner.busy.delete(w.S); orch.endExecution(w.me(), "interrupted", { code: "why.restart_session_off" }, null, null, true); orch.runtime(w.S).turn = null;
  orch.restartReopen.settleRestartWake(w.S, "resumed"); await w.orch.pump(w.S);
  await until(() => w.envelope(m.id).length === 2 && w.runner.isBusy(w.S), "다시 물음");
  expect(w.lines()).toEqual([]);
  w.runner.busy.delete(w.S); orch.endExecution(w.me(), "interrupted", { code: "why.slept" }); orch.runtime(w.S).turn = null; await w.orch.pump(w.S); await Bun.sleep(100);
  expect(w.envelope(m.id)).toHaveLength(2);
});

test("그 말을 받으면 꺼지는 일이 되풀이되면 네 번에서 그만두고 대표에게 말한다", async () => {
  const w = await carryWorld("claude"); await w.talk("표지는 파랑으로");
  const m = await w.hears("전단지는 언제 돼?");
  const orch = w.orch as never as { endExecution: (member: unknown, result: string, why: unknown) => void };
  for (let i = 1; i <= 4; i++) {
    await until(() => w.envelope(m.id).length === i && w.runner.isBusy(w.S), `${i}번째`);
    w.runner.busy.delete(w.S); orch.endExecution(w.me(), "interrupted", { code: "why.terminal_ended" });
    (w.orch as never as { runtime: (id: string) => { turn: unknown } }).runtime(w.S).turn = null; await w.orch.pump(w.S); await Bun.sleep(30);
  }
  await Bun.sleep(100);
  expect(w.envelope(m.id)).toHaveLength(4);
  expect(w.lines().some(x => x.startsWith("비서가 답을 만들다 멈췄어요"))).toBe(true);
});

test("이어가기 글은 머리로 알아본다", () => {
  expect(isResumeText(`${CUT_RESUME_HEAD} 무엇이든`)).toBe(true);
  expect(isResumeText("[시스템] 다른 글")).toBe(false);
});
