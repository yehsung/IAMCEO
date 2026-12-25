// 0.3.5 자동 검사 T1: 비서 모드가 꺼졌거나 검사(settings 의 checks)가 off 인 프로젝트는 도구 목록·설명·스키마, 지침, 지시 글과 봉투,
// post·file·ask·owner_notify 등의 답 글, 비서 소식, 요청·결재의 모양이 0.3.4 와 글자까지 같다(.pumasi/checks-035/SPEC-0.3.5.md 1-2 의 6).
// 고정본은 tests/fixtures/checks-off-snapshot.json(만드는 법은 checks-off-snapshot.ts 머리말).
// 검사와 상관없는 변경으로 글이 바뀌었으면 IAMCEO_WRITE_CHECKS_OFF=1 로 이 파일을 한 번 돌려 다시 쓰고, 바뀐 칸이 그 변경의 것인지 git diff 로 본다.
import { describe, expect, test } from "bun:test";
import { assigned, checksOn, itemOf, MOVE, ok, reports, requested, rest, SPEED, TWO } from "./checks-fixture.ts";
import { listAgentTools } from "../server/agent-tools.ts";
import { without, withoutNewFeatures } from "./fixtures/capabilities.ts";
import { withoutLaterLines } from "./fixtures/later-secretary-lines.ts";
import { started, until } from "./secretary-fixture.ts";
import { capturePlain, captureSecretary, readChecksOff, withWorktrees, writeChecksOff, type ChecksOffCase, type ChecksRow } from "./fixtures/checks-off-snapshot.ts";

if (process.env.IAMCEO_WRITE_CHECKS_OFF === "1") {
  test("고정본을 다시 쓴다", async () => {
    writeChecksOff({ plain: await capturePlain({ items: "off", text: "off" }), secretary: await secretaryBase({ items: "off", text: "off" }) });
  }, 60_000);
}

/** 비서 모드 쪽: 0.4.0 의 새 도구가 없는 서버에서 뜨고, 뒤에 더한 지침 줄을 뺀다. 견줄 때와 다시 쓸 때가 같다. */
async function secretaryBase(checks: ChecksRow): Promise<ChecksOffCase> {
  const now = await withoutNewFeatures(() => captureSecretary(checks));
  return { ...now, rules: { ...now.rules, pm: withoutLaterLines("pm", now.rules.pm!), worker: withoutLaterLines("worker", now.rules.worker!) } };
}

/** 칸마다 견준다. 통째로 견주면 어디가 다른지 읽기 어렵다. */
function same(now: ChecksOffCase, base: ChecksOffCase): void {
  for (const role of Object.keys(base.tools)) {
    expect(now.tools[role]!.map(tool => tool.name), `${role} 도구 목록`).toEqual(base.tools[role]!.map(tool => tool.name));
    // 글자까지: 스키마는 칸의 차례도 본다(모델에게 가는 JSON 이다).
    for (const [i, tool] of base.tools[role]!.entries()) expect(JSON.stringify(now.tools[role]![i], null, 1), `${role} 의 ${tool.name}`).toBe(JSON.stringify(tool, null, 1));
  }
  for (const role of Object.keys(base.rules)) expect(now.rules[role], `${role} 지침`).toBe(base.rules[role]!);
  for (const step of Object.keys(base.replies)) expect(now.replies[step], `도구 답: ${step}`).toBe(base.replies[step]!);
  for (const key of ["deliveries", "wires"] as const) for (const who of Object.keys(base[key])) expect(now[key][who], `${key} → ${who}`).toEqual(base[key][who]!);
  // 새 칸이 undefined 로 끼어도 드러나게 toStrictEqual 로 본다(앱에 가는 JSON 의 모양).
  expect(now.views).toStrictEqual(base.views);
  expect(now).toStrictEqual(base);
}

describe("T2 켰다 끈 뒤", () => {
  test("새 칸을 든 보고와 지시가 그대로 저장되고, 다시 켜면 PM 의 [빈 항목] 에 그 보고가 보인다", async () => {
    const t = await checksOn();
    const { request } = await requested(t, TWO);
    await assigned(t, { text: "첫 화면 고치기", items: [SPEED, MOVE] });
    const speed = itemOf(t, request.id, SPEED.text), runs = t.book.runs(t.project.id).length;
    t.store.patchSettings({ checks: { items: "off", text: "off" } });
    // 도구를 이미 받아 간 세션이 새 칸을 보낸다. 떼어 내고 0.3.4 처럼 저장한다.
    const text = await ok(t.call(t.worker, "post", { kind: "완료", title: "첫 화면을 고쳤습니다", results: [{ item: speed.id, state: "done", ref: "첫 화면" }], owner_words: [{ piece: "kt_x:1", quote: "아무 말" }] }));
    expect(text).toMatch(/^보고했습니다 #\S+$/);
    const report = /#(\S+)/.exec(text)![1]!;
    expect(reports(t).at(-1)).not.toContain("항목");
    expect((await ok(t.call(t.pm, "team_assign", { member: t.worker.handle, text: "마저 고치기", items: [{ item: speed.id }] })))).not.toContain("항목");
    expect(await t.call(t.pm, "request_items", {})).toEqual({ text: "쓸 수 없는 도구입니다: request_items", isError: true });
    // 검사 칸이 아닌 모르는 칸은 예전처럼 거절한다.
    expect((await t.call(t.worker, "post", { kind: "완료", title: "고쳤습니다", extra: 1 })).isError).toBe(true);
    expect(t.book.runs(t.project.id)).toHaveLength(runs);
    expect(t.book.item(speed.id)).toMatchObject({ state: "open", note: `모드를 끈 동안 온 보고 #${report}` });
    await rest(t, t.worker); await rest(t, t.pm);

    t.store.patchSettings({ checks: { items: "on", text: "off" } });
    await assigned(t, { text: "다른 일" });
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "권한이 필요합니다" }));
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("[빈 항목] 2 — ") && x.includes(`모드를 끈 동안 온 보고 #${report}`)), "빈 항목에 보임");
  }, 30_000);
});

const label = (checks: ChecksRow) => checks ? `items ${checks.items}, text ${checks.text}` : "줄 없음";

describe("T1 꺼짐 = 0.3.4 그대로", () => {
  // 0.4.0 기능을 모두 켠 서버 그대로 견준다. 비서 모드를 끈 프로젝트에는 아무것도 번지지 않는다.
  for (const checks of [undefined, { items: "off", text: "off" }, { items: "on", text: "on" }] as const satisfies readonly ChecksRow[]) {
    test(`비서 모드 끔 · checks ${label(checks)}`, async () => { same(await capturePlain(checks), readChecksOff("plain")); }, 30_000);
  }
  // items 가 off 면 text 도 off 로 본다. 비서 모드에는 0.4.0 의 새 도구가 실리므로(tests/v040-together.test.ts) 그 기능이 없는 서버로 견준다.
  for (const checks of [{ items: "off", text: "off" }, { items: "off", text: "on" }] as const satisfies readonly ChecksRow[]) {
    test(`비서 모드 켬 · checks ${label(checks)}`, async () => { same(await secretaryBase(checks), readChecksOff("secretary")); }, 30_000);
  }
});

test("T3 작업본을 켠 총괄에게 0.4.0 이 바꾸는 것은 team_merge 하나뿐이다(반영 카드)", async () => {
  const t = await started(), store = withWorktrees(t.store), tools = () => listAgentTools(t.store.requireMember(t.pm.id), { store }).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  const cards = tools(), before = without(["mergeCards"], tools);
  expect(cards.map(tool => tool.name)).toEqual(before.map(tool => tool.name));
  expect(cards.filter((tool, i) => JSON.stringify(tool) !== JSON.stringify(before[i])).map(tool => tool.name)).toEqual(["team_merge"]);
});
