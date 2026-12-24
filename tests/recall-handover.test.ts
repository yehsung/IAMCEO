// 0.4.0 찾기를 켠 판의 이어받기: 날짜 줄, 대표 말 200자, 최근 12줄과 앞선 대표의 말, 4,000자, 압축 뒤에도 한 번. 끈 판은 예전 글 그대로다. 시험 글은 지어낸 것이다.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { textRef } from "../shared/server-text.ts";
import { dayText } from "../server/delivery-text.ts";
import { LONG_HANDOVER } from "../server/long-handover.ts";
import { V040_READY } from "../server/project-flow.ts";
import { cutSaid, cutWhole } from "../server/recall-cuts.ts";
import { conductorHandoverText, HANDOVER_HEAD, handoverText } from "../server/secretary-conversation.ts";
import { ownerSays, secretaryOn, until } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = V040_READY as Record<string, boolean>;
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });
afterEach(() => { for (const key of ["ownerMemory", "recall"]) ready[key] = false; });

const HOUR = 3_600_000;
type World = Awaited<ReturnType<typeof secretaryOn>>;
/** 답하고 턴을 끝낸다. */
async function ended(t: World) {
  await t.call(t.secretary, "post", { kind: "알림", title: "네, 알겠어요" });
  t.runner.end(t.secretary.id);
  await until(() => !t.runner.isBusy(t.secretary.id), "턴 끝");
}
async function envelope(t: World, text: string) {
  const m = await ownerSays(t, text), of = () => t.runner.textsTo(t.secretary.id).find(x => x.includes(`#${m.id}`));
  await until(() => !!of(), "봉투");
  return of()!;
}
/** 서버가 넣은 압축이 끝났다는 실행기의 신호. */
async function compacted(t: World) {
  const state = t.store.ensureContextState(t.secretary.id);
  t.store.saveContextState({ ...state, compaction: { ...state.compaction, id: "cmp_1", trigger: "auto", phase: "succeeded" } as never });
  t.runner.cb({ type: "compacted", memberId: t.secretary.id, runId: "cmp_1" } as never);
  await Bun.sleep(50);
}
async function world(cli?: "claude" | "codex") {
  const t = await secretaryOn();
  if (cli) await t.orch.patchMemberConfig(t.secretary.id, { cli });
  const at = (id: string, hoursAgo: number) => t.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(new Date(Date.now() - hoursAgo * HOUR).toISOString(), id);
  const owner = (body: string, hoursAgo: number) => { const m = t.store.createMessage({ projectId: t.project.id, who: "대표", kind: "지시", mine: true, body }); at(m.id, hoursAgo); return m; };
  const answer = (body: string, hoursAgo: number) => { const m = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "답변", body }); at(m.id, hoursAgo); return m; };
  return { ...t, owner, answer, text: (compacted = false) => handoverText(t.store, t.secretary, new Set(), undefined, compacted)! };
}

describe("이어받기", () => {
  test("날짜가 바뀔 때 줄을 넣고, 대표의 말은 200자까지, 나머지는 120자까지 싣는다", async () => {
    const t = await world();
    t.owner("가".repeat(300), 50); t.answer("나".repeat(300), 49.9); t.owner("오늘 말", 0.1);
    const lines = t.text().split("\n");
    expect(lines[0]).toBe(`${HANDOVER_HEAD} 새로 이어받은 세션이라 서버가 앞 대화를 옮겨 붙였다(대표 말 아님). 이어받았다고 말하지 않는다. 여기 없는 지난 일은 추측하지 않고 \`recall\`로 찾는다.`);
    const day = dayText(Date.now() - 50 * HOUR), today = dayText(Date.now() - 0.1 * HOUR);
    expect(lines.filter(l => l === day)).toHaveLength(1);
    expect(lines.indexOf(today)).toBeGreaterThan(lines.indexOf(day));
    expect(t.text()).toContain(`대표: 「${"가".repeat(200)}…」`);
    expect(t.text()).toContain(`비서: 「${"나".repeat(120)}…」`);
  });

  test("최근 12줄 앞에는 대표의 말만 7일 전까지 더 싣고, 4,000자를 넘지 않는다", async () => {
    const t = await world();
    t.owner("여드레 전에 한 말", 8 * 24);
    for (let i = 0; i < 20; i++) { t.owner(`대표 말 ${i}번`, 100 - i); t.answer(`비서 답 ${i}번`, 99.9 - i); }
    const text = t.text();
    expect(text).toContain("비서 답 14번");
    expect(text).not.toContain("비서 답 13번");
    for (const i of [0, 7, 13, 19]) expect(text).toContain(`대표 말 ${i}번`);
    expect(text).not.toContain("여드레 전");
    expect(text.indexOf("대표 말 0번")).toBeLessThan(text.indexOf("대표 말 13번"));
    for (let i = 0; i < 60; i++) t.owner(`${i} ${"긴 말 ".repeat(80)}`, 90 - i);
    expect(t.text().length).toBeLessThanOrEqual(LONG_HANDOVER.max);
    expect(t.text().length).toBeGreaterThan(LONG_HANDOVER.max - 400);
    expect(t.text()).toEndWith("열린 요청·결재는 판 요약에 있다.");
  });

  test("잊은 말과 비밀 값은 싣지 않는다. 모드를 끈 총괄에게 주는 글도 같다", async () => {
    const t = await world(), a = t.owner("월요일마다 병원에 가. 색은 파랑으로", 3), b = t.answer("병원 다녀오세요", 2.9);
    t.owner("관리자 비밀번호는 hello1234야", 2);
    cutSaid(t.store, a.id, "월요일마다 병원에 가"); cutWhole(t.store, [b.id]);
    for (const text of [t.text(), conductorHandoverText(t.store, t.store.getConductor(t.project.id)!)!]) {
      expect(text).toContain("색은 파랑으로");
      expect(text).not.toContain("병원");
      expect(text).toContain("관리자 비밀번호는 ••••야");
    }
  });

  test("찾기를 끈 판은 예전 글 그대로다. 잊은 말은 그래도 뺀다", async () => {
    const t = await world();
    ready.recall = false;
    const a = t.owner("가".repeat(300), 50); t.answer("비밀번호는 hello1234야", 1);
    const before = t.text();
    expect(before.split("\n")[0]).toBe(`${HANDOVER_HEAD} 새로 이어받은 세션이라 서버가 앞 대화를 옮겨 붙였다(대표 말 아님). 이어받았다고 말하지 않는다. 여기 없는 지난 일은 추측하지 않는다.`);
    expect(before).toContain(`대표: 「${"가".repeat(120)}…」`);
    expect(before).toContain("hello1234");
    expect(before).not.toContain(dayText(Date.now() - 50 * HOUR));
    cutWhole(t.store, [a.id]);
    expect(t.text()).not.toContain("가가");
  });
});

describe("압축 뒤", () => {
  for (const cli of [undefined, "claude", "codex"] as const) for (const way of ["서버가 시킨 압축", "스스로 한 압축"] as const) {
    if (way === "스스로 한 압축" && cli !== "claude") continue;
    test(`${cli ?? "gemini"}: ${way} 뒤 다음 봉투에 한 번만 다시 싣는다`, async () => {
      const t = await world(cli);
      expect(t.store.requireMember(t.secretary.id).cli).toBe(cli ?? "gemini");
      await envelope(t, "색은 파랑으로 해 줘"); await ended(t);
      expect(await envelope(t, "고마워")).not.toContain(HANDOVER_HEAD); await ended(t);
      if (way === "서버가 시킨 압축") await compacted(t);
      else { t.runner.cb({ type: "activity", memberId: t.secretary.id, kind: "system", notice: true, text: textRef("activity.claude_idle_compacted") }); await Bun.sleep(50); }
      const after = await envelope(t, "이어서 하자"); await ended(t);
      expect(after.startsWith(`${HANDOVER_HEAD} 압축 뒤라`)).toBe(true);
      expect(after).toContain("색은 파랑으로 해 줘");
      expect(after.split("이어서 하자")).toHaveLength(2);
      expect(await envelope(t, "다음은?")).not.toContain(HANDOVER_HEAD);
    });
  }
  test("찾기를 끈 판은 판 요약만 다시 싣는다", async () => {
    ready.recall = false;
    const t = await world();
    await envelope(t, "안녕"); await ended(t);
    await compacted(t);
    const next = await envelope(t, "다음은?");
    expect(next).not.toContain(HANDOVER_HEAD);
    expect(next.split("\n")[0]).not.toMatch(/앞과 같음$/);
  });
});
