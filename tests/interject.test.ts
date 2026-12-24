// 0.4.0(S1): 일하는 중인 Claude 팀장에게 하던 일을 멈추지 않고 글을 전한다(server/interject.ts, runner/interject-hook.ts).
// 운영과 같은 틀(가짜 엔진 소켓 + 실제 CoreRunner + 실제 HTTP 서버)에서, 서버가 --settings 에 실은 훅 명령을 그대로 셸로 돌린다.
// 실제 CLI 가 기록에 남기는 줄은 12-24 실측(Claude Code 2.1.357)의 모양이다. 시험 글은 지어낸 것이다.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { formatRequestAmend } from "../server/delivery-text.ts";
import { stepDownBlockers } from "../server/db-v34.ts";
import { INTERJECT_BODY_MAX } from "../server/interject.ts";
import { projectFlows, V040_READY } from "../server/project-flow.ts";
import { transcriptPath } from "../server/runner/transcript.ts";
import type { Member } from "../shared/types.ts";
import { coreSetup, type CoreEnv, type CoreSetupOptions } from "./fixtures/core-harness.ts";

const ready = V040_READY as { interject: boolean };
beforeAll(() => { ready.interject = true; });
afterAll(() => { ready.interject = false; });
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { delete process.env.IAMCEO_INTERJECT; for (const close of cleanups.splice(0).reverse()) await close(); });

async function setup(opts: CoreSetupOptions = {}, on = true) {
  const t = await coreSetup({ agentTools: { listAgentTools, handleAgentTool }, ...opts });
  cleanups.push(async () => { await t.close(); rmSync(t.home, { recursive: true, force: true }); });
  if (on) await projectFlows(t.store).set(t.project.id, { interject: true });
  return t;
}
/** 훅이 닫힌 것으로 보는 시간을 줄인다(운영은 12초). */
const closeFast = (t: CoreEnv, ms = 150) => { (t.orch.deliveryRecovery as unknown as { options: { hookCloseMs: number } }).options.hookCloseMs = ms; };
const flag = (t: CoreEnv, id: string) => existsSync(join(t.home, "run", "interject", id));
const hooksOf = (t: CoreEnv, id: string) => {
  const argv = t.runs(id).at(-1)!.argv, at = argv.indexOf("--settings");
  return at < 0 ? {} : (JSON.parse(argv[at + 1]!) as { hooks?: Record<string, { hooks: { command: string }[] }[]> }).hooks ?? {};
};
/** 끼울 글의 표시 파일이 생긴 뒤에 도구가 끝난다. 다른 펌프가 돌고 있으면 표시가 잠깐 늦는다(그때 못 준 글은 다음 도구가 끝날 때 준다). */
const take = async (...args: Parameters<typeof batch>) => { await args[0].waitFor("표시 파일", () => flag(args[0], args[1])); return batch(...args); };
const rolesOf = (t: CoreEnv, id: string) => readFileSync(join(t.home, "run", `${id}.rules.md`), "utf8");
const line = (t: CoreEnv, m: Member, entry: Record<string, unknown>) => appendFileSync(transcriptPath(m.cwd, m.sessionId!, t.core.claudeHome),
  `${JSON.stringify({ uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: m.sessionId, cwd: m.cwd, isSidechain: false, ...entry })}\n`);

/** 도구 한 묶음이 끝났다: 실제 훅 명령을 돌린다. 받은 글을 돌려준다(없으면 null). record 가 거짓이면 CLI 가 그 글을 버린 것이다. */
async function batch(t: CoreEnv, id: string, input: { record?: boolean; stdin?: Record<string, unknown> } = {}): Promise<string | null> {
  const m = t.member(id), command = hooksOf(t, id).PostToolBatch![0]!.hooks[0]!.command;
  const child = Bun.spawn(["/bin/sh", "-c", command], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify({ hook_event_name: "PostToolBatch", session_id: m.sessionId, tool_calls: [], ...input.stdin })); child.stdin.end();
  const [out, code] = [await new Response(child.stdout).text(), await child.exited];
  expect(code).toBe(0);
  if (!out) return null;
  const answer = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  expect(answer.hookSpecificOutput.hookEventName).toBe("PostToolBatch");
  const text = answer.hookSpecificOutput.additionalContext;
  if (input.record === false) line(t, m, { type: "attachment", attachment: { type: "hook_cancelled", hookName: "PostToolBatch", hookEvent: "PostToolBatch", toolUseID: "hook-1", durationMs: 20, timedOut: false, timeoutMs: 10_000 } });
  else received(t, m, text, out);
  return text;
}
function received(t: CoreEnv, m: Member, text: string, stdout = "") {
  const base = { hookName: "PostToolBatch", hookEvent: "PostToolBatch", toolUseID: "hook-1" };
  line(t, m, { type: "attachment", attachment: { type: "hook_success", ...base, content: "", stdout, stderr: "", exitCode: 0, command: "…", durationMs: 20 } });
  line(t, m, { type: "attachment", attachment: { type: "hook_additional_context", ...base, content: [text] } });
}
/** 넣은 것을 확인했고 그 펌프까지 끝났다(돌고 있으면 다음 글의 표시 파일이 조금 늦게 생긴다). */
const settled = (t: CoreEnv, id: string) => t.waitFor("넣은 것 확인", () => t.store.listPhysicalDispatches(id).length === 0 && !(t.orch as unknown as { runtime(id: string): { pumping: unknown } }).runtime(id).pumping);
/** 도구를 부르며 오래 일하는 중인 팀장. */
async function busy(t: CoreEnv, name = "dev") {
  const member = (await t.orch.addMember(t.project.id, { name, handle: name, role: "개발" })).member;
  await t.orch.assign(t.project.id, name, { text: "큰 일 @fake:hold" });
  await t.waitFor("일하는 중", () => t.core.held(member.id) && t.member(member.id).status === "working");
  await settled(t, member.id);
  return member;
}
const say = async (t: CoreEnv, member: Member, text: string) => {
  const sent = await t.orch.sendUserMessage(t.project.id, { text, targetMemberId: member.id });
  return { id: sent.id, delivery: t.store.listDeliveriesByRef("message", sent.id, t.project.id).at(-1)! };
};
/** 33(0.3.5)으로 내리지 못하게 막는 까닭. 0.3.5 는 훅으로 준 봉투를 몰라 같은 글을 다시 넣을 수 있다. */
const blockers = (t: CoreEnv) => stepDownBlockers(t.db).map(b => b.code);
const now = (t: CoreEnv, id: string) => t.store.requireDelivery(id);

describe("바로 말 전하기", () => {
  test("대표가 직접 쓴 글은 하던 일을 멈추지 않고 들어가 도는 턴에 붙는다(새 턴 없음)", async () => {
    const t = await setup(), dev = await busy(t);
    const run = t.store.listPendingExecutions().find(r => r.memberId === dev.id)!;
    expect(await batch(t, dev.id)).toBeNull(); // 줄 글이 없으면 묻지도 않는다
    const said = await say(t, dev, "버튼 색을 파란색으로 바꿔 주세요");
    await t.waitFor("표시 파일", () => flag(t, dev.id));
    expect(t.store.deliveryWait(now(t, said.delivery.id))).toMatchObject({ waitReason: "member_busy", interject: true });
    const text = (await take(t, dev.id))!;
    const code = /^\[IAMCEO 중간 전달 ([a-z0-9]{8})\] 하던 일은 이어서 하면서 아래 글을 반영하세요\. 어긋나면 아래 글이 먼저입니다\.\n/.exec(text)?.[1];
    expect(code).toBeTruthy();
    expect(rolesOf(t, dev.id)).toContain(`[IAMCEO 중간 전달 ${code}]`);
    expect(text).toContain("버튼 색을 파란색으로 바꿔 주세요");
    expect(blockers(t)).toEqual(["interject_unconfirmed"]);
    expect(text).toMatch(/\n#iamceo_[A-Za-z0-9_-]{22}\n#iamceo_b_[A-Za-z0-9_-]{22}$/);
    await t.waitFor("받음", () => now(t, said.delivery.id).status === "delivered");
    expect(blockers(t)).toEqual([]);
    expect(flag(t, dev.id)).toBe(false);
    expect(t.core.held(dev.id)).toBe(true);
    const after = t.store.listPendingExecutions().find(r => r.memberId === dev.id)!;
    expect(after.runId).toBe(run.runId);
    expect(after.deliveryIds).toContain(said.delivery.id);
    expect(t.store.getMessage(said.id)!.reply).toMatchObject({ state: "working" });
    expect(await batch(t, dev.id)).toBeNull();
    await handleAgentTool(t.orch, t.member(dev.id), "post", { kind: "완료", title: "파란색으로 바꿨습니다", body: "버튼 색을 바꿨습니다" });
    expect(t.store.getMessage(said.id)!.reply).toMatchObject({ state: "replied" });
    const before = t.workTurns(dev.id).length;
    t.core.release(dev.id);
    await t.waitFor("턴 끝", () => !t.core.held(dev.id));
    await Bun.sleep(150);
    expect(t.workTurns(dev.id).length).toBe(before);
    expect(t.turns(dev.id).some(turn => turn.prompt.includes("버튼 색을"))).toBe(false);
  });

  test("완료를 보고한 뒤에 받은 글의 결과가 없으면 보고를 한 번 묻는다. 답 상태도 앞 보고를 이 글의 답으로 세지 않는다", async () => {
    const t = await setup(), dev = await busy(t);
    await handleAgentTool(t.orch, t.member(dev.id), "post", { kind: "완료", title: "큰 일 끝", body: "앞 일의 보고" });
    const said = await say(t, dev, "하나만 더 고쳐 주세요");
    expect(await take(t, dev.id)).toContain("하나만 더");
    await t.waitFor("받음", () => now(t, said.delivery.id).status === "delivered");
    expect(t.store.getMessage(said.id)!.reply).toMatchObject({ state: "working" });
    t.core.release(dev.id);
    await t.waitFor("보고 보완", () => t.turns(dev.id).some(turn => turn.prompt.startsWith("[시스템] 보고 보완:")));
  });

  test("요청 둘이 동시에 와도 한 번만 주고, 확인되기 전에는 더 주지 않는다", async () => {
    const t = await setup(), dev = await busy(t);
    await say(t, dev, "첫 글");
    await t.waitFor("표시 파일", () => flag(t, dev.id));
    const both = await Promise.all([batch(t, dev.id, { record: false }), batch(t, dev.id, { record: false })]);
    expect(both.filter(Boolean)).toHaveLength(1);
    await say(t, dev, "둘째 글");
    expect(await batch(t, dev.id)).toBeNull();
  });

  test("CLI 가 버린 글은 턴이 끝난 뒤 한 번만 들어간다", async () => {
    const t = await setup(), dev = await busy(t);
    closeFast(t);
    const said = await say(t, dev, "버려질 글");
    expect(await take(t, dev.id, { record: false })).toContain("버려질 글");
    await Bun.sleep(400);
    expect(now(t, said.delivery.id).status).not.toBe("delivered");
    expect(t.turns(dev.id).some(turn => turn.prompt.includes("버려질 글"))).toBe(false); // 도는 동안에는 다시 보내지 않는다
    expect(blockers(t)).toEqual(["interject_unconfirmed"]);
    t.core.release(dev.id);
    await t.waitFor("턴 끝에 들어감", () => now(t, said.delivery.id).status === "delivered", 15_000);
    expect(t.turns(dev.id).filter(turn => turn.prompt.includes("버려질 글"))).toHaveLength(1);
    expect(blockers(t)).toEqual([]); // 거절된 훅 봉투 뒤에 터미널로 보냈다: 0.3.5 도 안다
  }, 30_000);

  test("대표가 확인 중인 글을 '그만 보내기' 하면 다시 넣지 않는다", async () => {
    const t = await setup(), dev = await busy(t);
    closeFast(t);
    const said = await say(t, dev, "그만 보낼 글");
    expect(await take(t, dev.id, { record: false })).toContain("그만 보낼 글");
    await t.orch.recoverDelivery(said.delivery.id, { operationId: crypto.randomUUID(), expectedVersion: t.store.getDeliveryRecovery(said.delivery.id)!.version, action: "stop_retry" });
    t.core.release(dev.id);
    await t.waitFor("턴 끝", () => !t.core.held(dev.id));
    await say(t, dev, "그 다음 글");
    await t.waitFor("다음 글이 들어감", () => t.turns(dev.id).some(turn => turn.prompt.includes("그 다음 글")), 15_000);
    expect(t.turns(dev.id).some(turn => turn.prompt.includes("그만 보낼 글"))).toBe(false);
    expect(blockers(t)).toEqual([]);
  }, 30_000);

  for (const kept of [true, false]) test(`글을 준 직후 서버가 죽어도 한 번만 들어간다(CLI 는 ${kept ? "받음" : "못 받음"})`, async () => {
    const t = await setup(), dev = await busy(t);
    const said = await say(t, dev, "재시작 앞의 글");
    const text = (await take(t, dev.id, { record: false }))!;
    await t.stopServer();
    if (kept) received(t, dev.sessionId ? dev : { ...dev, sessionId: t.runs(dev.id).at(-1)!.sessionFlag! }, text);
    const next = await t.restart();
    cleanups.push(() => next.stopServer());
    closeFast(next);
    if (kept) await next.waitFor("받음", () => now(next, said.delivery.id).status === "delivered", 15_000);
    next.core.release(dev.id);
    await next.waitFor("들어감", () => now(next, said.delivery.id).status === "delivered", 20_000);
    expect(next.turns(dev.id).filter(turn => turn.prompt.includes("재시작 앞의 글"))).toHaveLength(kept ? 0 : 1);
  }, 45_000);

  test("끼우지 않는 글: 총괄 지시·보고·결재 답·미룬 사본", async () => {
    const t = await setup(), dev = await busy(t);
    const add = (kind: "system" | "report" | "answer" | "request", text: string, extra = {}) => t.store.enqueue({ projectId: t.project.id, memberId: dev.id, kind, text, wake: true, ...extra } as Parameters<typeof t.store.enqueue>[0]);
    add("system", "새 일"); add("system", "급한 총괄 지시", { urgent: true }); add("report", "보고");
    const owner = [add("answer", "결재 답"), add("request", "비서가 넘긴 새 일")];
    t.orch.interject.markInterject(dev.id);
    expect(flag(t, dev.id)).toBe(false);
    expect(t.orch.interject.readyNow(dev.id)).toBe(false);
    // 비서가 넘긴 고치기는 끼운다. 총괄의 새 일·보고는 앞질러도 그대로 줄에 남지만, 앞에 기다리는 대표의 말(결재 답·새 요청)은 앞지르지 않는다.
    const amend = add("request", formatRequestAmend("rq_amend0001", "버튼", [{ id: "msg_amend0001", body: "파란색으로", at: "2026-12-21T03:00:00.000Z" }], null, []));
    for (const d of owner) {
      t.orch.interject.markInterject(dev.id);
      expect(flag(t, dev.id)).toBe(false);
      expect(t.store.withdrawQueued(d.id, "시험")).toBeTruthy();
    }
    t.orch.interject.markInterject(dev.id);
    expect(t.orch.interject.readyNow(dev.id)).toBe(true);
    const text = (await take(t, dev.id))!;
    expect(text).toContain("파란색으로");
    expect(text).not.toContain("새 일");
    await t.waitFor("받음", () => now(t, amend.id).status === "delivered");
    expect(t.store.listPending(dev.id).map(d => d.text)).toContain("새 일");
  });

  test("비서가 넘긴 취소처럼 급한 글은 하던 턴을 멈추는 것이 먼저이고, 멈추지 못했을 때만 끼운다", async () => {
    const t = await setup(), dev = await busy(t);
    const cancel = t.store.enqueue({ projectId: t.project.id, memberId: dev.id, kind: "request", text: "[비서 요청 #rq_1 취소] 그만두기", wake: true, urgent: true } as Parameters<typeof t.store.enqueue>[0]);
    t.orch.interject.markInterject(dev.id);
    expect(await batch(t, dev.id)).toBeNull(); // 멈추는 중일 수 있다
    const age = (ms: number) => t.store.db.query("UPDATE deliveries SET created_at = ? WHERE id = ?").run(new Date(Date.now() - ms).toISOString(), cancel.id);
    const orch = t.orch as unknown as { runtime(id: string): { turn: { interrupted: boolean } }; turnStops: Map<string, { active: number; at: number }> };
    // 글이 얼마나 오래됐든, 멈춤 키를 보낸 때부터 잰다.
    orch.runtime(dev.id).turn.interrupted = true; age(600_000);
    const stop = { active: 1, at: Date.now() - 60_000 };
    expect(t.orch.interject.readyNow(dev.id)).toBe(false); // 언제 보냈는지 모른다
    orch.turnStops.set(dev.id, stop);
    expect(t.orch.interject.readyNow(dev.id)).toBe(false); // 멈추기가 아직 끝나지 않았다
    stop.active = 0; stop.at = Date.now() - 10_000;
    expect(t.orch.interject.readyNow(dev.id)).toBe(false);
    stop.at = Date.now() - 16_000; // 멈춤 키를 보낸 지 한참인데 도구가 또 돌았다
    expect(await take(t, dev.id)).toContain("그만두기");
  });

  test("비서와 Codex·Gemini 팀장에게는 쓰지 않는다", async () => {
    const t = await setup(), dev = await busy(t), m = t.member(dev.id);
    expect(t.orch.interject.on(m)).toBe(true);
    for (const other of [{ ...m, kind: "secretary" as const }, { ...m, cli: "codex" as const }, { ...m, cli: "gemini" as const }, { ...m, origin: "manual" as const }]) expect(t.orch.interject.on(other)).toBe(false);
  });

  test("총괄 지시는 amends 이고 대표 원문이 확인됐을 때만 끼운다", async () => {
    const t = await setup(), dev = await busy(t);
    const lead = await t.orch.startConductor(t.project.id);
    await t.orch.sendUserMessage(t.project.id, { text: "로그인 버튼을 위로 올려 주세요" });
    const call = async (args: Record<string, unknown>) => (await handleAgentTool(t.orch, t.member(lead.id), "team_assign", { member: "dev", ...args })).text;
    expect(listAgentTools(t.member(lead.id), t.orch).find(tool => tool.name === "team_assign")!.inputSchema).toHaveProperty("properties.amends");
    expect(await call({ text: "원문 없는 고치기", amends: true })).toContain("하던 턴이 끝나면 들어갑니다(대표 원문이 서버에서 확인된 지시만");
    expect(flag(t, dev.id)).toBe(false);
    expect(await call({ text: "지어낸 원문", amends: true, user_quote: "대표가 쓰지 않은 문장입니다" })).toContain("하던 턴이 끝나면 들어갑니다");
    expect(flag(t, dev.id)).toBe(false);
    const plain = await call({ text: "고친다는 말이 없는 지시", user_quote: "로그인 버튼을 위로 올려 주세요" });
    expect(plain).not.toContain("하던 턴이 끝나면 들어갑니다");
    expect(flag(t, dev.id)).toBe(false);
    expect(await call({ text: "버튼을 위로", amends: true, user_quote: "로그인 버튼을 위로 올려 주세요" })).toContain("하던 일을 멈추지 않고");
    expect(flag(t, dev.id)).toBe(true);
    const text = (await take(t, dev.id))!;
    expect(text).toContain("버튼을 위로");
    expect(text).not.toContain("원문 없는 고치기");
  });

  test("8,000자까지 끼우고, 넘는 글과 그 뒤의 글은 말한 차례대로 턴 끝을 기다린다", async () => {
    const t = await setup(), dev = await busy(t);
    const add = (length: number, mark: string) => {
      const m = t.store.createMessage({ projectId: t.project.id, memberId: dev.id, who: "대표", kind: "지시", title: mark, body: mark, mine: true, targetMemberId: dev.id } as Parameters<typeof t.store.createMessage>[0]);
      return t.store.enqueue({ projectId: t.project.id, memberId: dev.id, kind: "user_message", text: mark.padEnd(length, "가"), refType: "message", refId: m.id, wake: true } as Parameters<typeof t.store.enqueue>[0]);
    };
    const exact = add(INTERJECT_BODY_MAX, "꼭맞음");
    const long = add(INTERJECT_BODY_MAX + 1, "넘침"), after = add(10, "뒷글");
    t.orch.interject.markInterject(dev.id);
    const text = (await take(t, dev.id))!;
    expect(text.length).toBeLessThanOrEqual(10_000);
    expect(text).toContain("꼭맞음");
    expect(text).not.toContain("넘침");
    expect(text).not.toContain("뒷글");
    await t.waitFor("받음", () => now(t, exact.id).status === "delivered");
    expect(await batch(t, dev.id)).toBeNull();
    expect(flag(t, dev.id)).toBe(false);
    for (const d of [long, after]) expect(t.store.deliveryWait(now(t, d.id)).interject).toBeUndefined();
  });

  test("막는 조건마다 주지 않고 글은 줄에 남는다", async () => {
    const t = await setup(), dev = await busy(t);
    const said = await say(t, dev, "막힌 글");
    await t.waitFor("표시 파일", () => flag(t, dev.id));
    const claim = (sessionId = t.member(dev.id).sessionId!, hookEvent = "PostToolBatch") => t.orch.claimInterject(t.member(dev.id), { sessionId, hookEvent });
    const orch = t.orch as unknown as { runtime(id: string): { closing: boolean; turn: { interrupted: boolean } | null }; toolPermissions: { waiting(id: string): boolean }; apiRecovery: { holdReason(id: string): string | null } };
    expect(claim("다른-세션")).toBeNull();
    expect(claim(undefined, "PostToolUse")).toBeNull();
    expect(await batch(t, dev.id, { stdin: { agent_id: "sub-1" } })).toBeNull(); // 서브에이전트의 도구
    expect(await batch(t, dev.id, { stdin: { session_id: "다른-세션" } })).toBeNull();
    const blocked = async (set: () => () => void) => { const undo = set(); try { expect(claim()).toBeNull(); expect(t.orch.interject.readyNow(dev.id)).toBe(false); } finally { undo(); } };
    const swap = <O extends object, K extends keyof O>(object: O, key: K, value: O[K]) => () => { const own = Object.hasOwn(object, key), old = object[key]; object[key] = value; return () => { if (own) object[key] = old; else delete object[key]; }; };
    await blocked(swap(orch.runtime(dev.id), "closing", true));
    await blocked(swap(orch.runtime(dev.id).turn!, "interrupted", true));
    await blocked(swap(orch.toolPermissions, "waiting", () => true));
    await blocked(swap(orch.apiRecovery, "holdReason", () => "usage_limit"));
    await blocked(() => { t.store.setAppliedConfig(dev.id, { ...t.store.getAppliedConfig(dev.id)!, interject: undefined }); const code = /중간 전달 ([a-z0-9]{8})/.exec(rolesOf(t, dev.id))![1]!; return () => t.store.setAppliedConfig(dev.id, { ...t.store.getAppliedConfig(dev.id)!, interject: code }); });
    await blocked(() => { t.store.patchProject(t.project.id, { runnerEnabled: false }); return () => { t.store.patchProject(t.project.id, { runnerEnabled: true }); }; });
    expect(now(t, said.delivery.id).status).toBe("queued");
    expect(claim()).toContain("막힌 글");
  });

  test("끄면 바로 멈추고, 다음에 열린 세션에는 훅·지침이 없다. IAMCEO_INTERJECT=0 도 같다", async () => {
    const t = await setup(), dev = await busy(t);
    await say(t, dev, "끄기 앞의 글");
    await t.waitFor("표시 파일", () => flag(t, dev.id));
    process.env.IAMCEO_INTERJECT = "0";
    expect(t.orch.claimInterject(t.member(dev.id), { sessionId: t.member(dev.id).sessionId!, hookEvent: "PostToolBatch" })).toBeNull();
    delete process.env.IAMCEO_INTERJECT;
    expect((await t.api("PUT", `/api/projects/${t.project.id}/flow`, { interject: false })).status).toBe(200);
    expect(flag(t, dev.id)).toBe(false);
    expect(await batch(t, dev.id)).toBeNull();
    t.core.release(dev.id);
    await t.waitFor("턴 끝에 들어감", () => t.turns(dev.id).some(turn => turn.prompt.includes("끄기 앞의 글")));
    await t.idle(dev.id);
    await t.orch.sleepMember(dev.id, { force: true });
    await t.orch.resumeMember(dev.id);
    await t.waitFor("다시 뜸", () => t.runs(dev.id).length === 2);
    expect(hooksOf(t, dev.id).PostToolBatch).toBeUndefined();
    expect(rolesOf(t, dev.id)).not.toContain("중간 전달");
    expect(t.store.getAppliedConfig(dev.id)!.interject).toBeUndefined();
  }, 20_000);

  test("켜기 전에 뜬 세션과 끈 프로젝트에는 훅·표시 파일·지침·도구 칸이 없다", async () => {
    const t = await setup({}, false), dev = await busy(t);
    expect(hooksOf(t, dev.id).PostToolBatch).toBeUndefined();
    expect(rolesOf(t, dev.id)).not.toContain("중간 전달");
    expect(rolesOf(t, dev.id)).not.toContain("INTERJECT_CODE");
    const first = await say(t, dev, "끈 프로젝트의 글");
    expect(t.store.deliveryWait(now(t, first.delivery.id)).interject).toBeUndefined();
    expect((await t.api("POST", `/api/messages/${first.id}/interrupt`)).status).toBe(409);
    expect(t.core.held(dev.id)).toBe(true);
    await projectFlows(t.store).set(t.project.id, { interject: true });
    t.orch.interject.markInterject(dev.id);
    expect(existsSync(join(t.home, "run", "interject"))).toBe(false);
    expect(t.store.deliveryWait(now(t, first.delivery.id)).interject).toBeUndefined(); // 코드 없이 뜬 세션
  });

  test("서버가 없어도 훅은 0 으로 끝나고 아무것도 넣지 않는다", async () => {
    const t = await setup(), dev = await busy(t);
    await say(t, dev, "서버가 없는 동안의 글");
    await t.waitFor("표시 파일", () => flag(t, dev.id));
    await t.server.stop();
    expect(await batch(t, dev.id)).toBeNull();
  });

  test("멈추고 지금 보내기: 하던 턴을 한 번만 멈추고 그 글이 먼저 들어간다", async () => {
    const t = await setup(), dev = await busy(t);
    const said = await say(t, dev, "이걸 먼저 해 주세요");
    const path = `/api/messages/${said.id}/interrupt`;
    const answers = await Promise.all([t.api("POST", path), t.api("POST", path)]);
    expect(answers.map(r => r.status)).toEqual([200, 200]);
    await t.waitFor("들어감", () => now(t, said.delivery.id).status === "delivered");
    expect(t.core.count("terminal.interrupt")).toBe(1);
    expect(t.turns(dev.id).filter(turn => turn.prompt.includes("이걸 먼저 해 주세요"))).toHaveLength(1);
    expect((await t.api("POST", path)).status).toBe(200); // 이미 들어간 글
    expect(t.core.count("terminal.interrupt")).toBe(1);
    expect((await t.api("POST", "/api/messages/msg_none/interrupt")).status).toBe(404);
  });

  test("멈추고 지금 보내기: 넣은 것을 확인하는 중이면 멈추지 않는다", async () => {
    const t = await setup(), dev = await busy(t);
    const said = await say(t, dev, "확인 중인 글");
    expect(await take(t, dev.id, { record: false })).toContain("확인 중인 글");
    const answer = await t.api("POST", `/api/messages/${said.id}/interrupt`);
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({ code: "message_interrupt_checking" });
    expect(t.core.count("terminal.interrupt")).toBe(0);
  });
});
