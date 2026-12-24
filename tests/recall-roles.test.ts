// 0.4.0 찾기(recall)를 켠 판의 비서 지침과 도구. Gemini·Claude·Codex 비서가 같은 것을 받는다. 끈 판의 지침은 글자까지 그대로다.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listAgentTools } from "../server/agent-tools.ts";
import { V040_READY } from "../server/project-flow.ts";
import { RECALL_WORDING, withRecallWording } from "../server/recall-role.ts";
import { builtInRole, renderRole } from "../server/roles.ts";
import { ownerSays, secretaryOn, until } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = V040_READY as Record<string, boolean>;
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });
afterEach(() => { for (const key of ["ownerMemory", "recall"]) ready[key] = false; });
const VARS = { PROJECT: "가게", NAME: "비서", ROLE: "비서", CONDUCTOR: "pm" };

describe("지침", () => {
  test("켠 판은 못 봤다고 하기 전에 찾게 하고, '추측하지 않는다'는 남긴다. 켜지 않으면 글자까지 같다", () => {
    const off = renderRole("secretary", VARS), on = renderRole("secretary", { ...VARS, RECALL: true });
    expect(off).not.toContain("recall");
    for (const [from, to] of RECALL_WORDING) { expect(off).toContain(from); expect(on).toContain(to); }
    expect(on).toContain("추측하지 않고 `recall`로 찾는다. 그래도 없으면 \"못 찾았어요\"라고 한다.");
    expect(on).not.toContain("그건 제가 못 봤어요");
    expect(on).toContain("찾은 기억은 이번 일에 바로 맞을 때만 쓴다. 대표의 의견은 결정이지 사실의 근거가 아니다");
    expect(on).toContain("한 줄로 확인한다");
    for (const kind of ["conductor", "worker", "root", "pm"] as const) expect(renderRole(kind, { ...VARS, RECALL: true })).toBe(renderRole(kind, VARS));
  });
  test("크기: 찾기가 더하는 글은 1,100바이트를 넘지 않는다", () => {
    const size = (text: string) => Buffer.byteLength(text, "utf8");
    expect(size(renderRole("secretary", { ...VARS, RECALL: true })) - size(renderRole("secretary", VARS))).toBeLessThanOrEqual(1_100);
  });
  test("기본 지침에서 바꿀 문장이 없어지면 던진다. 고쳐 쓴 지침이면 있는 것만 바꾸고 없는 말은 끝에 붙인다", async () => {
    expect(() => withRecallWording("짧은 지침", true)).toThrow("비서 지침에서 바꿀 문장이 없습니다");
    const t = await secretaryOn(), dir = join(t.home, "roles");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "secretary.md"), "내가 고쳐 쓴 비서 지침\n");
    const text = renderRole("secretary", { ...VARS, RECALL: true }, dir);
    expect(text).toContain("내가 고쳐 쓴 비서 지침");
    expect(text).toContain("## 지난 기록 찾기\n- 지난 말·결정·결재·보고 → `recall`로 찾는다.");
    expect(builtInRole("secretary")).not.toContain("recall");
  });
});

describe("세 AI", () => {
  for (const cli of ["gemini", "claude", "codex"] as const) test(`${cli} 비서: 지침과 도구를 받고, 찾아서 근거를 붙여 답한다`, async () => {
    const t = await secretaryOn();
    if (cli !== "gemini") await t.orch.patchMemberConfig(t.secretary.id, { cli });
    const start = t.runner.starts.findLast(s => s.memberId === t.secretary.id)!;
    expect(start.cli).toBe(cli);
    expect(start.rules).toContain("추측하지 않고 `recall`로 찾는다");
    const tools = listAgentTools(t.store.requireMember(t.secretary.id), t.orch), recall = tools.find(tool => tool.name === "recall")!;
    expect(recall.description).toContain("되묻기 전에 먼저 찾는다");
    for (const part of ["못 찾았어요", "전에 정해 둔 것과 어긋나 보일 때", "저번에 말했잖아", "다른 말로 한 번 더 찾고"]) expect(recall.description).toContain(part);
    expect(tools.find(tool => tool.name === "rule")!.description).toContain("언제 쓰는 규칙인지로 시작한다");
    expect(tools.find(tool => tool.name === "remember")!.description).toContain("이번 일에서만 정한 것은");
    expect(Object.keys((recall.inputSchema as { properties: object }).properties)).toEqual(["words", "from", "to", "only", "open"]);
    const m = t.store.createMessage({ projectId: t.project.id, who: "대표", kind: "지시", mine: true, body: "환불은 7일 안에만 받자" });
    await ownerSays(t, "저번에 정한 환불 규정이 뭐였지?");
    const key = /k[0-9a-f]{8}/.exec((await t.call(t.secretary, "recall", { words: ["환불"] })).text)![0];
    expect((await t.call(t.secretary, "post", { kind: "진행", title: "7일 안에만 받기로 하셨어요", sources: [key] })).isError).toBeFalsy();
    await until(() => t.store.listMessages(t.project.id, { limit: 20 }).some(x => !!x.sources), "근거");
    expect(t.store.listMessages(t.project.id, { limit: 20 }).find(x => x.sources)!.sources).toEqual([{ kind: "message", id: m.id, at: m.at, by: "owner" }]);
  });
  test("찾기를 켜면 떠 있던 비서를 같은 대화로 다시 연다(말하는 법이 달라진다)", async () => {
    ready.recall = false;
    const t = await secretaryOn();
    expect(t.store.getAppliedConfig(t.secretary.id)?.talkRole).toBe("memory");
    const { talkRoleOf } = await import("../server/schedule-tool.ts");
    ready.recall = true;
    expect(talkRoleOf(t.store, t.store.requireMember(t.secretary.id))).toBe("memory+recall");
  });
});
