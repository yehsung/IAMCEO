// 0.4.0 본사 비서(server/hq-secretary.ts): 비서 모드를 쓰는 서버에서만 켜지고 켜진 채로 있는다. 달라지는 것은 말투·읽음 표시·예약 도구뿐이고 알림은 그대로다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { hqSecretaryOn, talksAsSecretary, turnOnHqSecretary } from "../server/hq-secretary.ts";
import { memoryPart } from "../server/owner-memory-text.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { renderRole } from "../server/roles.ts";
import { ApiError, Store } from "../server/store.ts";
import { ROOT_TOOLS, SECRETARY_CHARACTERS, WORKER_TOOLS, type Member } from "../shared/types.ts";
import { secretaryOn, setup, started, until } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();

type T = ReturnType<typeof setup>;
const hqOf = (t: T) => t.store.requireProject("hq");
const summaryOf = (t: T) => t.store.listProjects().find(p => p.isHq)!;
async function openRoot(t: T): Promise<Member> { const root = await t.orch.startConductor("hq"); await t.orch.pump(root.id); return t.store.requireMember(root.id); }
const rulesOf = (t: T, id: string) => t.runner.starts.filter(s => s.memberId === id).at(-1)!.rules;

describe("켜짐", () => {
  test("비서 모드를 켜면 켜지고, 모두 꺼도 켜진 채로 있는다", async () => {
    const t = await started();
    expect(hqOf(t)).not.toHaveProperty("hqSecretary");
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(hqOf(t).hqSecretary).toEqual({ character: "aing_gold" });
    expect(summaryOf(t).hqSecretary).toEqual({ character: "aing_gold" });
    const root = await openRoot(t);
    expect(hqOf(t).hqSecretary).toEqual({ memberId: root.id, character: "aing_gold" });
    // 옛 앱은 이 칸들을 보고 비서 모드 화면을 그린다.
    expect(hqOf(t)).not.toHaveProperty("secretary");
    expect(summaryOf(t)).not.toHaveProperty("secretaryMode");
    expect(summaryOf(t)).not.toHaveProperty("secretaryCharacter");
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(hqSecretaryOn(t.store)).toBe(true);
    expect(JSON.stringify(t.store.getSettings())).not.toContain("hqSecretary");
    await expect(t.orch.setSecretaryMode("hq", { enabled: true })).rejects.toMatchObject({ code: "secretary_hq_unsupported" });
  });

  test("이미 비서 모드를 쓰던 서버는 뜰 때 켜진다. 비서 모드를 쓰지 않으면 켜지지 않는다", async () => {
    ready.hqSecretary = false;
    const t = await secretaryOn(), plain = await started();
    expect(hqSecretaryOn(t.store)).toBe(false);
    ready.hqSecretary = true;
    await t.orch.recover(); await plain.orch.recover();
    expect([hqSecretaryOn(t.store), hqSecretaryOn(plain.store)]).toEqual([true, false]);
    expect(turnOnHqSecretary(t.store)).toBe(false);
    ready.hqSecretary = false;
    expect(hqOf(t)).not.toHaveProperty("hqSecretary");
  });

  test("비서 모드가 켜진 프로젝트를 보관했으면 켜지 않는다", async () => {
    ready.hqSecretary = false;
    const t = await secretaryOn();
    ready.hqSecretary = true;
    t.store.db.query("UPDATE projects SET archived = 1 WHERE id = ?").run(t.project.id);
    expect(turnOnHqSecretary(t.store)).toBe(false);
  });

  test("처음 모습은 황금, 겹치면 쓰지 않는 앞의 것. 고른 것은 그대로 두고, 새 프로젝트는 본사와 겹치지 않는다", async () => {
    ready.hqSecretary = false;
    const t = await secretaryOn();
    t.store.setSecretaryCharacter(t.project.id, "aing_gold");
    ready.hqSecretary = true;
    turnOnHqSecretary(t.store);
    expect(hqOf(t).hqSecretary!.character).toBe(SECRETARY_CHARACTERS[0]);
    t.store.setSecretaryCharacter("hq", "aing_ruby");
    expect(hqOf(t).hqSecretary!.character).toBe("aing_ruby");
    const other = await secretaryOn(), two = other.store.createProject({ name: "다른 웹", cwd: other.work, runnerEnabled: false });
    other.store.setSecretaryMode(two.id, { enabled: true });
    expect([other.project.id, "hq", two.id].map(id => other.store.secretaryCharacter(id))).toEqual(["aing", "aing_gold", "aing_rainbow"]);
  });
});

describe("지침과 도구", () => {
  test("켜진 본사 AI 에게만 말하는 법과 예약 도구가 더해진다. 꺼진 서버의 본사는 글자까지 그대로다", async () => {
    const plain = await started(), before = await openRoot(plain), names = (t: T, m: Member) => listAgentTools(t.store.requireMember(m.id), t.orch).map(tool => tool.name);
    expect(names(plain, before)).toEqual([...WORKER_TOOLS, ...ROOT_TOOLS]);
    expect(plain.store.getAppliedConfig(before.id)).not.toHaveProperty("talkRole");
    const t = await secretaryOn(), root = await openRoot(t);
    expect(names(t, root)).toEqual([...WORKER_TOOLS, ...ROOT_TOOLS, "schedule", "remember"]);
    expect(t.store.getAppliedConfig(root.id)?.talkRole).toBe("hq+memory");
    const base = rulesOf(plain, before.id), added = rulesOf(t, root.id);
    expect(added.startsWith(base.trimEnd())).toBe(true);
    expect(added).toContain("## 대표와 말하는 법");
    expect(added.endsWith(`\n\n${memoryPart([])}\n`)).toBe(true);
    expect(Buffer.byteLength(added) - Buffer.byteLength(`\n${memoryPart([])}`) - Buffer.byteLength(base)).toBeLessThanOrEqual(900);
    expect(rulesOf(t, t.pm.id)).not.toContain("## 대표와 말하는 법");
  });

  test("예약이 준비되지 않은 서버면 예약 도구도, 그 줄도 없다", async () => {
    ready.schedules = false;
    const t = await secretaryOn(), root = await openRoot(t);
    expect(listAgentTools(root, t.orch).map(tool => tool.name)).toEqual([...WORKER_TOOLS, ...ROOT_TOOLS, "remember"]);
    expect(rulesOf(t, root.id)).toContain("해요체");
    expect(rulesOf(t, root.id)).not.toContain("`schedule`");
    expect(t.store.getAppliedConfig(root.id)?.talkRole).toBe("hq_only+memory");
    const vars = { PROJECT: "본사", NAME: "본사 AI", ROLE: "", CONDUCTOR: "총괄" };
    expect(renderRole("conductor", { ...vars, HQ_SECRETARY: true })).toBe(renderRole("conductor", vars));
  });

  test("떠 있던 본사는 쉬는 때 같은 대화로 한 번 다시 열린다. 입력칸 글로 거절돼도 다음에 다시 한다", async () => {
    const t = await started(), root = await openRoot(t), session = root.sessionId;
    const lifecycle = t.orch as unknown as { switchProvider(...args: unknown[]): Promise<unknown> }, real = lifecycle.switchProvider.bind(t.orch);
    let refused = 0;
    lifecycle.switchProvider = async (...args) => {
      if ((args[0] as Member | string) === root.id || (args[0] as Member).id === root.id) if (refused++ < 2) throw new ApiError(409, "입력칸에 보내지 않은 글이 있습니다", "close_draft_present");
      return real(...args);
    };
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await until(() => t.store.getAppliedConfig(root.id)?.talkRole === "hq+memory", "본사 다시 열기");
    expect(refused).toBeGreaterThanOrEqual(3);
    expect(t.runner.starts.filter(s => s.memberId === root.id).map(s => s.resume)).toEqual([false, true]);
    expect(t.store.requireMember(root.id).sessionId).toBe(session);
    expect(rulesOf(t, root.id)).toContain("## 대표와 말하는 법");
  });

  test("직접 붙인 본사 세션은 다시 열지 않는다", async () => {
    const t = await started(), root = await openRoot(t);
    t.store.db.query("UPDATE members SET origin = 'manual' WHERE id = ?").run(root.id);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    await t.orch.pump(root.id); await Bun.sleep(50);
    expect(t.runner.starts.filter(s => s.memberId === root.id)).toHaveLength(1);
  });

  test("바꾼 이름은 켜진 본사 AI 에게도 간다", async () => {
    const t = await secretaryOn(), root = await openRoot(t);
    await t.orch.updateSettings({ ownerAddress: "대장님" });
    const kinds = () => t.store.db.query<{ member_id: string }, []>("SELECT member_id FROM project_rule_notices WHERE kind = 'address'").all().map(r => r.member_id).sort();
    expect(kinds()).toEqual([root.id, t.secretary.id].sort());
    const plain = await started(), old = await openRoot(plain);
    await plain.orch.updateSettings({ ownerAddress: "대장님" });
    expect(plain.store.db.query("SELECT 1 FROM project_rule_notices WHERE member_id = ? AND kind = 'address'").get(old.id)).toBeNull();
  });
});

describe("대화", () => {
  async function talk(t: T, root: Member) {
    const said = await t.orch.sendUserMessage("hq", { text: "새 프로젝트 하나 만들어 줘" });
    await until(() => t.runner.isBusy(root.id), "본사가 받음");
    await until(() => !["queued", "behind", "waking", "checking"].includes(t.store.getMessage(said.id)?.reply?.state ?? "queued"), "넣음");
    t.runner.cb({ type: "status", memberId: root.id, status: "working" });
    await until(() => t.store.getMessage(said.id)?.reply?.state === "working", "읽는 중");
    return said;
  }

  test("읽은 때와 하는 일, 답 글이 대표 글에 보인다. 끈 본사의 답 상태에는 그 칸들이 없다", async () => {
    const t = await secretaryOn({ timings: { secretaryChat: { slowMs: 300, doingEmitGapMs: 0 } } }), root = await openRoot(t), said = await talk(t, root), reply = () => t.store.getMessage(said.id)!.reply!;
    expect(reply()).toMatchObject({ state: "working", readAt: expect.any(String), doing: "thinking" });
    await t.orch.handleAgentTool(t.store.requireMember(root.id), "board", {});
    expect(reply().doing).toBe("checking");
    // 비서와 달리 일을 직접 한다. 도구 밖에서 일한 것도 활동으로 센다.
    await until(() => reply().slow === true, "오래 걸림");
    t.runner.cb({ type: "activity", memberId: root.id, kind: "tool", text: "bun test" });
    expect(reply().slow).toBeUndefined();
    await t.orch.handleAgentTool(t.store.requireMember(root.id), "post", { kind: "완료", title: "만들었어요 #msg_Ab3defghijkl", body: "" });
    const post = t.store.listMessages("hq").findLast(m => m.memberId === root.id)!;
    expect(post).toMatchObject({ replyTo: said.id, title: "만들었어요", kind: "완료" });
    expect(reply()).toMatchObject({ state: "replied", replyId: post.id });
    t.runner.end(root.id);

    const plain = await started(), old = await openRoot(plain), asked = await talk(plain, old);
    expect(Object.keys(plain.store.getMessage(asked.id)!.reply!).sort()).toEqual(["memberId", "since", "state"]);
    await plain.orch.handleAgentTool(plain.store.requireMember(old.id), "post", { kind: "완료", title: "만들었습니다 #msg_Ab3defghijkl", body: "" });
    const kept = plain.store.listMessages("hq").findLast(m => m.memberId === old.id)!;
    expect(kept.title).toBe("만들었습니다 #msg_Ab3defghijkl");
    expect(kept).not.toHaveProperty("replyTo");
  });

  test("알림의 종류와 묶음은 끈 본사와 같다", async () => {
    const events = async (t: T) => {
      const root = await openRoot(t);
      for (const kind of ["진행", "완료", "막힘", "알림"] as const) await t.orch.handleAgentTool(t.store.requireMember(root.id), "post", { kind, title: `${kind} 글이에요`, body: "" });
      return t.store.db.query<{ kind: string }, [string]>("SELECT kind FROM push_events WHERE member_id = ? ORDER BY rowid").all(root.id).map(e => e.kind);
    };
    const on = await secretaryOn(), off = await started();
    const seen = await events(on);
    expect(seen).toEqual(await events(off));
    expect(seen).not.toContain("secretary_reply");
  });

  test("비서로서 말하는 이는 비서와 켜진 본사 AI 뿐이다", async () => {
    const t = await secretaryOn(), off = await started(), said = (s: Store, kind: Member["kind"]) => talksAsSecretary(s, { kind });
    expect((["secretary", "root", "conductor", "worker"] as const).map(kind => said(t.store, kind))).toEqual([true, true, false, false]);
    expect((["secretary", "root"] as const).map(kind => said(off.store, kind))).toEqual([true, false]);
  });
});
