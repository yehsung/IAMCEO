// 0.5.0: 요청 하나의 과정(server/request-steps.ts, server/runner/session-steps.ts). 큰 마디는 이미 있는 기록에서, 잔 단계는 직원의 대화 기록 파일에서 읽는다.
// 이 요청의 것이 분명한 실행만 센다: 다른 일이 함께 실렸거나 끼어든 뒤의 줄은 넣지 않는다. 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RequestStepsResult, RequestWorkResult } from "../shared/types.ts";
import { readSteps, stepsIn, type SessionLog } from "../server/runner/session-steps.ts";
import { RequestSteps, STEPS_PAGE } from "../server/request-steps.ts";
import { httpApi, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

type T = Awaited<ReturnType<typeof secretaryOn>>;
const stamp = (at = Date.now()) => new Date(at).toISOString();
const use = (name: string, input: Record<string, unknown> = {}, at = Date.now()) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t", name, input }] }, uuid: "u", timestamp: stamp(at) });
const says = (text: string, at = Date.now()) => JSON.stringify({ type: "user", message: { role: "user", content: text }, uuid: "u", timestamp: stamp(at) });
/** 뒤로 돌린 일이 시작됐다는 도구 결과. */
const launched = (task: string, at = Date.now()) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] }, toolUseResult: { stdout: "", backgroundTaskId: task }, uuid: "u", timestamp: stamp(at) });
const notice = (task: string) => `<task-notification>\n<task-id>${task}</task-id>\n<status>completed</status>\n</task-notification>`;
/** 도는 턴에 들어온 글(뒤로 돌린 일의 끝 알림, 사람이 친 글). Claude 는 user 줄이 아니라 이 모양으로 적는다. */
const queued = (mode: "task-notification" | "prompt", prompt: string, at = Date.now()) => JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt, commandMode: mode, timestamp: stamp(at) }, uuid: "u", timestamp: stamp(at) });

describe("대화 기록 한 줄", () => {
  test("Claude: 갈래와 붙인 설명만 가져온다. 명령·경로·찾은 글은 가져오지 않고, 자기 정리와 이미 마디로 보이는 IAMCEO 도구는 세지 않는다", () => {
    const of = (name: string, input: Record<string, unknown> = {}) => stepsIn("claude", JSON.parse(use(name, input))).map(({ kind, text }) => [kind, text]);
    expect(of("Bash", { command: "cat /secret/path", description: "  Check\nrelease dates " })).toEqual([["run", "Check release dates"]]);
    expect(of("Bash", { command: "cat /secret/path" })).toEqual([["run", null]]);
    expect(of("Read", { file_path: "/secret/path" })).toEqual([["read", null]]);
    expect(of("Edit", { file_path: "/secret/path" })).toEqual([["edit", null]]);
    expect(of("Grep", { pattern: "secret" })).toEqual([["search", null]]);
    expect(of("WebSearch", { query: "secret" })).toEqual([["web", null]]);
    expect(of("Agent", { description: "문구 살펴보기", prompt: "secret" })).toEqual([["delegate", "문구 살펴보기"]]);
    expect(of("mcp__iamceo__ask")).toEqual([["ask", null]]);
    expect(of("mcp__other__thing", { description: "x" })).toEqual([["other", null]]);
    for (const quiet of ["ToolSearch", "TodoWrite", "mcp__iamceo__status", "mcp__iamceo__post", "mcp__iamceo_secretary_1f__board"]) expect(of(quiet)).toEqual([]);
    expect(stepsIn("claude", { ...JSON.parse(use("Read")), isSidechain: true })).toEqual([]);
    expect(stepsIn("claude", JSON.parse(says("안녕")))).toEqual([]);
  });

  test("Codex 와 Gemini 의 줄도 같은 갈래로 읽는다", () => {
    const codex = (payload: Record<string, unknown>) => stepsIn("codex", { timestamp: stamp(), type: "response_item", payload }).map(one => one.kind);
    expect(codex({ type: "function_call", name: "exec_command", arguments: "{\"cmd\":\"ls\"}" })).toEqual(["run"]);
    expect(codex({ type: "custom_tool_call", name: "apply_patch", input: "*** Begin" })).toEqual(["edit"]);
    expect(codex({ type: "custom_tool_call", name: "exec", input: "ALL_TOOLS.filter(x => /iamceo/i.test(x.name))" })).toEqual([]);
    expect(codex({ type: "web_search_call" })).toEqual(["web"]);
    expect(codex({ type: "custom_tool_call_output", output: [] })).toEqual([]);
    const gemini = (name: string, args: Record<string, unknown> = {}) => stepsIn("gemini", { created_at: stamp(), type: "PLANNER_RESPONSE", source: "MODEL", tool_calls: [{ name, args }] }).map(one => one.kind);
    expect(gemini("view_file")).toEqual(["read"]);
    expect(gemini("run_command", { CommandLine: "\"ls\"" })).toEqual(["run"]);
    expect(gemini("call_mcp_tool", { ServerName: "\"iamceo_secretary_1f\"", ToolName: "\"post\"" })).toEqual([]);
    expect(gemini("call_mcp_tool", { ServerName: "\"iamceo\"", ToolName: "\"ask\"" })).toEqual(["ask"]);
  });
});

describe("대화 기록 파일", () => {
  test("큰 파일에서 그 구간만 읽고, 덧붙은 줄만 이어 읽으며, 덜 쓴 줄은 다음에 마저 읽는다. 기록 폴더 밖의 파일은 읽지 않는다", async () => {
    const { work } = await secretaryOn();
    const root = join(work, "projects"), path = join(root, "s.jsonl"), base = Date.now() - 10_000_000;
    mkdirSync(root);
    // 20초마다 한 줄. 줄마다 6KB 를 채워 약 3MB: 앞에서부터 다 읽지 않고 시각으로 자리를 찾는다.
    const line = (n: number) => use("Bash", { description: `일 ${n}`, command: "x".repeat(6_000) }, base + n * 20_000);
    writeFileSync(path, Array.from({ length: 500 }, (_, n) => line(n)).join("\n") + "\n");
    const log: SessionLog = { cli: "claude", root, path }, from = base + 300 * 20_000, to = base + 305 * 20_000;
    const window = (await readSteps(log, from, to, null))!;
    expect(window.steps.filter(one => one.at <= to).map(one => one.text)).toEqual([300, 301, 302, 303, 304, 305].map(n => `일 ${n}`));
    expect(window.steps.length).toBeLessThan(12);

    const open = (await readSteps(log, base + 498 * 20_000, null, null))!;
    expect(open.steps.map(one => one.text)).toEqual(["일 498", "일 499"]);
    const next = line(500);
    appendFileSync(path, next.slice(0, 200));
    expect((await readSteps(log, base, null, open))!.steps).toHaveLength(2);
    appendFileSync(path, next.slice(200) + "\n");
    expect((await readSteps(log, base, null, open))!.steps.map(one => one.text)).toEqual(["일 498", "일 499", "일 500"]);
    expect(await readSteps({ cli: "claude", root: join(work, "elsewhere"), path }, base, null, null)).toBeNull();
  });

  test("사람이 터미널에 친 글만 들어온 글로 센다. Codex 와 Gemini 도 같다", async () => {
    const { work } = await secretaryOn(), root = join(work, "sessions"), at = Date.now();
    mkdirSync(root);
    const mark = `#iamceo_b_${"a".repeat(22)}`;
    const codex = (text: string) => JSON.stringify({ timestamp: stamp(at), type: "event_msg", payload: { type: "user_message", message: text } });
    const gemini = (text: string) => JSON.stringify({ step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: stamp(at), content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
    const claude = [says("[Request interrupted by user]"), JSON.stringify({ ...JSON.parse(says("요약")), isCompactSummary: true }), queued("prompt", `시킨 일\n${mark}`), says("딴 얘기"), queued("task-notification", notice("b1")), launched("b1")];
    for (const [cli, lines] of [["claude", claude], ["codex", [codex(`시킨 일\n${mark}`), codex("딴 얘기")]], ["gemini", [gemini(`시킨 일\n${mark}`), gemini("/compact"), gemini("딴 얘기")]]] as const) {
      const path = join(root, `${cli}.jsonl`);
      writeFileSync(path, lines.join("\n") + "\n");
      const read = (await readSteps({ cli, root, path }, at - 1_000, null, null))!;
      expect([cli, read.inputs.map(one => one.tasks ?? "사람"), read.launched.map(one => one.id)]).toEqual([cli, cli === "claude" ? ["사람", [["b1"]]] : ["사람"], cli === "claude" ? ["b1"] : []]);
    }
  });
});

/** agy 의 대화 기록 줄. 시각은 초까지만 있다(실측). */
const second = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
const agyInput = (text: string, at: number) => JSON.stringify({ step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: second(at), content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
const agyUse = (name: string, at: number, args: Record<string, unknown> = {}) => JSON.stringify({ step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: second(at), tool_calls: [{ name, args }] });

test("Gemini 가 IAMCEO 도구의 설명을 읽은 것은 단계로 세지 않는다. 프로젝트의 파일과 다른 도구의 설명을 읽은 것은 그대로 센다", async () => {
  const { work } = await secretaryOn(), home = join(work, "agy"), root = join(home, "brain"), path = join(root, "s.jsonl"), at = Date.now() - 60_000;
  mkdirSync(root, { recursive: true });
  const kinds = async (...calls: [string, Record<string, unknown>][]) => {
    writeFileSync(path, calls.map(([name, args]) => agyUse(name, at, args)).join("\n") + "\n");
    return (await readSteps({ cli: "gemini", root, path }, at - 5_000, null, null))!.steps.map(step => step.kind);
  };
  const quoted = (file: string) => JSON.stringify(file); // agy 는 인자의 글을 따옴표까지 적는다.
  expect(await kinds(["read_file", { Path: quoted(join(home, "mcp/iamceo/post.json")) }], ["read_file", { Path: quoted(join(home, "mcp/iamceo_secretary_1f2c8420/schedule.json")), StartLine: "1" }],
    ["view_file", { AbsolutePath: join(home, "mcp/iamceo/team_add.json") }])).toEqual([]);
  for (const file of [join(work, "mcp/iamceo/post.json"), "mcp/iamceo/post.json", join(home, "mcp/github/create_issue.json"), join(home, "mcp/iamceo_notes/a.json"), join(home, "mcp/iamceo/../../../secret.json"), join(home, "mcp/iamceo.json")])
    expect([file, await kinds(["read_file", { Path: quoted(file) }])]).toEqual([file, ["read"]]);
  expect(await kinds(["read_file", {}], ["edit_file", { Path: quoted(join(home, "mcp/iamceo/post.json")) }])).toEqual(["read", "edit"]);
});

describe("시각이 초까지만 있는 Gemini 의 기록", () => {
  const base = Date.parse("2026-12-30T01:00:14Z"), one = `#iamceo_b_${"a".repeat(22)}`, two = `#iamceo_b_${"b".repeat(22)}`;
  const kinds = async (cli: SessionLog["cli"], lines: string[], from: number, mark?: string | null) => {
    const { work } = await secretaryOn(), root = join(work, "brain"), path = join(root, "s.jsonl");
    mkdirSync(root);
    writeFileSync(path, lines.join("\n") + "\n");
    return (await readSteps({ cli, root, path }, from, null, null, mark))!;
  };

  test("같은 초에 적힌 첫 단계는 그 실행의 봉투 뒤에 있을 때만 센다", async () => {
    const lines = [agyInput(`앞 일\n${one}`, base + 100), agyUse("run_command", base + 200), agyInput("사람이 친 글", base + 250), agyInput(`뒤 일\n${two}`, base + 700), agyUse("read_file", base + 800), agyUse("edit_file", base + 5_000)];
    // 봉투의 표지를 알 때도, 기록이 지워져 모를 때(그 초에 마지막으로 들어온 봉투로 본다)도 같다.
    for (const mark of [two, null]) {
      const read = await kinds("gemini", lines, base + 644, mark);
      expect(read.steps.map(step => step.kind)).toEqual(["read", "edit"]);
      expect(read.inputs).toEqual([]);
    }
    // 봉투가 다음 초에 적혔으면 앞 초의 것은 앞 일이다.
    expect((await kinds("gemini", [agyUse("run_command", base + 900), agyInput(`뒤 일\n${two}`, base + 1_100), agyUse("read_file", base + 1_200)], base + 950, two)).steps.map(step => step.kind)).toEqual(["read"]);
  });

  test("덧붙은 줄을 이어 읽어도 같다. 시각이 천분의 일 초까지 있는 Claude 는 시작보다 앞선 줄을 세지 않는다", async () => {
    const { work } = await secretaryOn(), root = join(work, "brain"), path = join(root, "s.jsonl"), log: SessionLog = { cli: "gemini", root, path };
    mkdirSync(root);
    writeFileSync(path, agyUse("run_command", base) + "\n");
    const first = (await readSteps(log, base + 644, null, null, two))!;
    expect(first.steps).toEqual([]);
    appendFileSync(path, agyInput(`뒤 일\n${two}`, base) + "\n");
    await readSteps(log, base + 644, null, first, two);
    appendFileSync(path, agyUse("read_file", base) + "\n");
    expect((await readSteps(log, base + 644, null, first, two))!.steps.map(step => step.kind)).toEqual(["read"]);
    expect((await kinds("claude", [says(`뒤 일\n${two}`, base), use("Read", {}, base), use("Edit", {}, base + 700)], base + 644, two)).steps.map(step => step.kind)).toEqual(["edit"]);
  });
});

/** 팀장과 PM 의 대화 기록을 파일로 두는 틀. 진짜 CLI 처럼 세션마다 한 파일이다. */
function logs(t: T) {
  const root = join(t.work, "projects");
  mkdirSync(root, { recursive: true });
  const path = (memberId: string) => join(root, `${t.store.requireMember(memberId).sessionId}.jsonl`);
  Object.assign(t.runner, { sessionLog: (_m: unknown, sessionId: string): SessionLog => ({ cli: "claude", root, path: join(root, `${sessionId}.jsonl`) }) });
  return { did: (memberId: string, ...lines: string[]) => appendFileSync(path(memberId), lines.map(line => line + "\n").join("")) };
}
async function asked(t: T, text: string) {
  const message = await t.orch.sendUserMessage(t.project.id, { text });
  await until(() => t.runner.textsTo(t.secretary.id).some(x => x.includes(text)), "비서가 받음");
  const { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [message.id], summary: text });
  t.runner.end(t.secretary.id);
  // PM 이 앞 일로 일하는 중이면 그 턴을 끝내 준다(보고 보완 턴이 낄 수 있다).
  await until(() => {
    if (t.runner.textsTo(t.pm.id).some(x => x.includes(request.id))) return true;
    if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
    return false;
  }, "PM 이 받음");
  return request;
}
async function given(t: T, worker: { id: string; handle: string }, requestId: string, text: string) {
  await t.orch.assign(t.project.id, worker.handle, { text, requestId }, t.store.requireMember(t.pm.id));
}
const received = (t: T, id: string, text: string) => until(() => t.runner.textsTo(id).some(x => x.includes(text)), "팀장이 받음");
const view = async (t: T, requestId: string, steps = new RequestSteps(t.store, (m, s) => t.orch.sessionLog(m.id, s))) => {
  const request = () => t.orch.ownerRequest(t.project.id, requestId), list = (await steps.list(request(), null))!;
  const works = await Promise.all(list.steps.filter(step => step.kind === "work").map(async step => (await steps.work(request(), step.id, 0))!.steps));
  return { list, kinds: list.steps.map(step => step.kind), works: works.map(rows => rows.map(row => row.text ?? row.kind)) };
};
const tick = () => Bun.sleep(3);

describe("요청의 과정", () => {
  test("맡김 → 시작 → 한 일 → 중간 소식 → 한 일 → 보고 → 끝. 비밀은 가리고, 설명 없는 같은 갈래는 한 줄로 묶는다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "환불 버튼 넣어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "환불 버튼 추가");
    await received(t, worker.id, "환불 버튼 추가");
    await tick();
    log.did(worker.id, use("Read"), use("Read"), use("Bash", { description: "Log in with password=hunter2hunter2" }));
    await tick();
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "진행", title: "버튼 자리를 정했어요" });
    await tick();
    log.did(worker.id, use("Edit"));
    const now = await view(t, request.id);
    expect(now.kinds).toEqual(["handed", "assigned", "started", "work", "news", "work"]);
    expect(now.list.steps[1]).toMatchObject({ memberName: "결제 연동" });
    expect(now.list.steps[4]).toMatchObject({ text: "버튼 자리를 정했어요" });
    expect(now.works[0]![0]).toBe("read");
    expect(now.works[0]![1]).toStartWith("Log in with password=");
    expect(JSON.stringify(now)).not.toContain("hunter2");
    expect(now.works[1]).toEqual(["edit"]);
    expect(now.list.steps.at(-1)).toMatchObject({ kind: "work", count: 1, until: null });
    // 마디 넷 + 잔 단계 셋(파일 둘을 읽은 것은 한 줄).
    expect(now.list.total).toBe(7);
    expect(now.list.doing).toEqual([expect.objectContaining({ memberId: worker.id, memberName: "결제 연동", last: expect.objectContaining({ kind: "edit" }) })]);

    await tick();
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 버튼 추가함" });
    t.runner.end(worker.id);
    await t.orch.ownerNotify(t.store.requireMember(t.pm.id), { kind: "완료", title: "환불 버튼 준비 끝", requestId: request.id });
    const done = await view(t, request.id);
    expect(done.kinds).toEqual(["handed", "assigned", "started", "work", "news", "work", "reported", "done"]);
    expect(done.list.doing).toEqual([]);
    expect(done.list.steps.at(-1)).toMatchObject({ text: "환불 버튼 준비 끝" });
  });

  test("같은 팀장이 한 다른 요청과 요청이 아닌 일은 섞이지 않는다. 한 봉투에 함께 실렸으면 마디만 보이고 잔 단계는 없다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const first = await asked(t, "환불 버튼 넣어 주세요");
    await given(t, worker, first.id, "환불 일");
    const second = await asked(t, "정산 표 고쳐 주세요");
    await received(t, worker.id, "환불 일");
    await tick(); log.did(worker.id, use("Bash", { description: "환불 살펴봄" })); await tick();
    // 일하는 동안 다른 요청의 지시와 대표가 직접 한 말이 쌓여 다음 봉투에 함께 실린다.
    await given(t, worker, second.id, "정산 일");
    t.store.enqueue({ projectId: t.project.id, memberId: worker.id, kind: "user_message", text: "따로 시킨 일", wake: true });
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 끝" });
    t.runner.end(worker.id);
    await received(t, worker.id, "따로 시킨 일");
    await tick(); log.did(worker.id, use("Bash", { description: "섞인 일" }));
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "진행", title: "섞인 소식" });
    const one = await view(t, first.id), two = await view(t, second.id);
    expect(one.works).toEqual([["환불 살펴봄"]]);
    // 보고를 받은 PM 이 마무리하고 있다. 다른 일을 시작한 팀장은 첫 요청에 보이지 않는다.
    expect(one.list.doing.map(doing => doing.memberId)).not.toContain(worker.id);
    expect(two.kinds).toEqual(["handed", "assigned", "started"]);
    // 지금 누가 하는지는 맞지만, 무엇을 하는지는 어느 일의 것인지 몰라 비운다.
    expect(two.list.doing).toHaveLength(1);
    expect(two.list.doing[0]).not.toHaveProperty("last");
    expect(two.list.doing[0]).not.toHaveProperty("text");
    expect(JSON.stringify([one, two])).not.toContain("섞인");
  });

  test("도는 턴에 대표가 직접 다른 말을 끼워 넣으면 그때까지만 센다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "환불 버튼 넣어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "환불 일");
    await received(t, worker.id, "환불 일");
    await tick(); log.did(worker.id, use("Bash", { description: "앞의 일" })); await tick();
    const other = t.store.enqueue({ projectId: t.project.id, memberId: worker.id, kind: "user_message", text: "다른 것도 봐 줘", wake: true });
    const run = t.store.listPendingExecutions().find(one => one.memberId === worker.id)!;
    t.store.appendExecutionDeliveries(run.runId, [other]);
    t.store.db.query("UPDATE deliveries SET status = 'delivered', delivered_at = ? WHERE id = ?").run(stamp(), other.id);
    await tick(); log.did(worker.id, use("Bash", { description: "뒤의 일" }));
    expect((await view(t, request.id)).works).toEqual([["앞의 일"]]);
  });

  test("요청보다 먼저 시작한 턴에 지시가 끼어들어도 지금 하는 팀장의 이름이 보인다. 무엇을 하는지는 어느 일의 것인지 몰라 비운다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    t.store.enqueue({ projectId: t.project.id, memberId: worker.id, kind: "user_message", text: "앞에 시킨 일", wake: true });
    void t.orch.pump(worker.id);
    await received(t, worker.id, "앞에 시킨 일");
    await tick();
    const request = await asked(t, "환불 버튼 넣어 주세요");
    await given(t, worker, request.id, "환불 일");
    const order = t.store.listPending(worker.id).find(d => d.text.includes("환불 일"))!, run = t.store.listPendingExecutions().find(one => one.memberId === worker.id)!;
    t.store.appendExecutionDeliveries(run.runId, [order]);
    t.store.db.query("UPDATE deliveries SET status = 'delivered', delivered_at = ? WHERE id = ?").run(stamp(), order.id);
    await tick(); log.did(worker.id, use("Bash", { description: "섞인 일" }));
    const now = await view(t, request.id);
    expect(now.list.doing.map(one => one.memberId)).toEqual([worker.id]);
    expect(now.list.doing[0]).not.toHaveProperty("last");
    expect(JSON.stringify(now)).not.toContain("섞인");
  });

  test("Codex 와 Gemini 의 첫 턴처럼 세션 번호를 나중에 안 실행도 잔 단계를 읽는다. 끝난 뒤에 알았어도, 그 뒤 새 대화로 바뀌었어도 같다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "환불 버튼 넣어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "환불 일");
    await received(t, worker.id, "환불 일");
    await tick(); log.did(worker.id, use("Bash", { description: "첫 턴의 일" })); await tick();
    const session = t.store.requireMember(worker.id).sessionId!, steps = new RequestSteps(t.store, (m, s) => t.orch.sessionLog(m.id, s));
    t.store.db.query("UPDATE execution_journal SET terminal_identity_json = json_set(terminal_identity_json, '$.sessionId', NULL) WHERE member_id = ?").run(worker.id);
    t.store.db.query("UPDATE members SET session_id = NULL WHERE id = ?").run(worker.id);
    t.runner.end(worker.id);
    // 아직 번호를 모른다. 끝난 지 오래된 뒤에 물었어도 다 읽은 것으로 굳히지 않는다.
    expect((await steps.list(t.orch.ownerRequest(t.project.id, request.id), null, Date.now() + 200_000))!.steps.map(step => step.kind)).not.toContain("work");
    t.store.db.query("UPDATE members SET session_id = ? WHERE id = ?").run(session, worker.id);
    expect((await view(t, request.id, steps)).works).toEqual([["첫 턴의 일"]]);
    // 새 대화를 열면 직원의 번호는 바뀌고, 앞 번호는 지난 세션에 세대와 함께 남는다.
    t.store.db.query("INSERT INTO member_session_history (id, member_id, cli, backend, session_id, generation, archived_at, reason) SELECT 'hist_t', id, cli, backend, session_id, session_generation, ?, 'fresh_session' FROM members WHERE id = ?").run(stamp(), worker.id);
    t.store.db.query("UPDATE members SET session_id = 'other', session_generation = session_generation + 1 WHERE id = ?").run(worker.id);
    expect((await view(t, request.id)).works).toEqual([["첫 턴의 일"]]);
  });

  test("Gemini: 두 번째 일의 첫 단계도 빠지지 않고 '시작' 뒤에 보인다. 한 초 안에 끝나고 시작한 두 일의 단계는 서로 섞이지 않는다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), root = join(t.work, "brain"), path = join(root, "s.jsonl");
    mkdirSync(root);
    const runs = () => t.store.db.query<{ id: string }, [string]>("SELECT run_id AS id FROM execution_journal WHERE member_id = ? ORDER BY rowid").all(worker.id).map(row => row.id);
    const requests: string[] = [];
    for (const text of ["환불 버튼", "쿠폰 버튼"]) {
      const request = await asked(t, `${text} 넣어 주세요`);
      requests.push(request.id);
      t.runner.end(t.pm.id);
      await given(t, worker, request.id, `${text} 추가`);
      await received(t, worker.id, `${text} 추가`);
      if (requests.length === 1) { await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "완료", title: "환불 버튼을 넣었어요" }); t.runner.end(worker.id); }
    }
    const [first, second] = runs() as [string, string], base = Math.ceil(Date.now() / 1_000) * 1_000 + 2_000;
    expect(runs()).toHaveLength(2);
    // 첫 실행은 .100~.400, 둘째는 같은 초 .500 에 만들어지고 받았다는 확인은 다음 초에 왔다.
    const when = (run: string, created: number, started: number, ended: number | null) => t.store.db.query("UPDATE execution_journal SET created_at = ?, started_at = ?, ended_at = ? WHERE run_id = ?").run(stamp(base + created), stamp(base + started), ended === null ? null : stamp(base + ended), run);
    when(first, 100, 150, 600);
    when(second, 700, 1_300, null);
    const mark = (run: string) => t.store.getDispatch(run)!.bundleMarker;
    writeFileSync(path, [agyUse("search_web", base), agyInput(`환불\n${mark(first)}`, base), agyUse("read_file", base), agyUse("run_command", base),
      agyInput(`쿠폰\n${mark(second)}`, base), agyUse("grep_search", base), agyUse("edit_file", base + 4_000)].join("\n") + "\n");
    const steps = () => new RequestSteps(t.store, member => member.id === worker.id ? { cli: "gemini", root, path } : null);
    const one = await view(t, requests[0]!, steps()), two = await view(t, requests[1]!, steps());
    expect(one.works).toEqual([["read", "run"]]);
    expect(two.works).toEqual([["search", "edit"]]);
    expect(two.kinds).toEqual(["handed", "assigned", "started", "work"]);
    expect(two.list.steps.at(-1)!.at >= two.list.steps.at(-2)!.at).toBe(true);
  });

  test("이어진 실행이 아주 많은 요청도 최근에 한 일까지 다 보이고, 다시 물을 때 처음부터 읽지 않는다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "큰 일 해 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "큰 일");
    await received(t, worker.id, "큰 일");
    await tick();
    const run = t.store.listPendingExecutions().find(one => one.memberId === worker.id)!, base = Date.parse(run.createdAt), many = 620;
    // 첫 실행을 본떠 1초마다 하나씩 늘린다. 실행마다 한 일이 하나다.
    t.store.db.query("UPDATE execution_journal SET phase = 'ended', started_at = created_at, ended_at = ?, result = 'success' WHERE run_id = ?").run(stamp(base + 900), run.runId);
    const columns = t.store.db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('execution_journal')").all().map(one => one.name), own: Record<string, string> = { run_id: "?1", created_at: "?2", started_at: "?2", ended_at: "?3" };
    const copy = t.store.db.query(`INSERT INTO execution_journal (${columns.join(", ")}) SELECT ${columns.map(name => own[name] ?? name).join(", ")} FROM execution_journal WHERE run_id = ?4`);
    t.store.db.transaction(() => { for (let n = 1; n < many; n++) copy.run(`run_copy_${n}`, stamp(base + n * 1_000), stamp(base + n * 1_000 + 900), run.runId); })();
    log.did(worker.id, ...Array.from({ length: many }, (_, n) => use("Bash", { description: `일 ${n}` }, base + n * 1_000 + 500)));
    let opened = 0;
    const steps = new RequestSteps(t.store, (m, s) => { opened++; return t.orch.sessionLog(m.id, s); }), later = base + many * 1_000 + 60_000, now = t.orch.ownerRequest(t.project.id, request.id);
    let list = (await steps.list(now, null, later))!;
    // 느린 기계에서는 한 번에 다 읽지 못할 수 있다. 다음에 물으면 남은 것부터 이어 읽는다.
    for (let n = 0; n < 20 && list.total === null; n++) list = (await steps.list(now, null, later))!;
    const work = list.steps.find(step => step.kind === "work")!;
    expect(work.count).toBe(many);
    expect((await steps.work(now, work.id, many - 1, later))!.steps.map(one => one.text)).toEqual([`일 ${many - 1}`]);
    const before = opened;
    await steps.list(now, null, later);
    // 아직 도는 PM 의 턴만 다시 본다.
    expect(opened - before).toBeLessThan(3);
  }, 60_000);

  test("막힘 → 다시 맡김이면 풀림이 보인다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t);
    logs(t);
    const request = await asked(t, "정산 화면 고쳐 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "정산 일");
    await received(t, worker.id, "정산 일");
    await tick();
    await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "막힘", title: "연결 키가 없습니다" });
    const stuck = await view(t, request.id);
    expect(stuck.kinds).toEqual(["handed", "assigned", "started", "blocked"]);
    expect(stuck.list.steps.at(-1)).toMatchObject({ text: "연결 키가 없습니다", memberName: "결제 연동" });
    t.runner.end(worker.id);
    await tick();
    await given(t, worker, request.id, "키를 받았으니 다시");
    await received(t, worker.id, "키를 받았으니 다시");
    const free = await view(t, request.id);
    expect(free.kinds).toEqual(["handed", "assigned", "started", "blocked", "unblocked", "assigned", "started"]);
    expect(free.list.steps[5]).toMatchObject({ again: true });
  });

  test("뒤로 돌린 일을 남기고 닫은 턴은 그 일이 끝나 스스로 이어 간 것까지 센다. 사람이 직접 친 글 뒤는 세지 않는다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "앱 만들어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "앱 일");
    await received(t, worker.id, "앱 일");
    await tick(); log.did(worker.id, use("Bash", { description: "빌드 시작" }), launched("b1")); await tick();
    t.runner.busy.delete(worker.id);
    t.runner.cb({ type: "turn_end", memberId: worker.id, finalText: "", isError: false, reason: "claude_background_task" });
    await until(() => !t.store.listPendingExecutions().some(run => run.memberId === worker.id), "실행 닫힘");
    await tick(); log.did(worker.id, says("<task-notification><task-id>b1</task-id></task-notification>"), use("Bash", { description: "빌드 결과 봄" }));
    expect((await view(t, request.id)).works).toEqual([["빌드 시작", "빌드 결과 봄"]]);
    await tick(); log.did(worker.id, says("이건 딴 얘기인데")); await tick(); log.did(worker.id, use("Bash", { description: "딴 일" }));
    expect((await view(t, request.id)).works).toEqual([["빌드 시작", "빌드 결과 봄"]]);
  });

  test("앞 요청이 뒤로 돌려 둔 일이 다음 요청의 턴 가운데 끝나면 거기서 끊는다. 이 요청이 돌린 일의 끝은 끊지 않는다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const first = await asked(t, "앱 만들어 주세요");
    await given(t, worker, first.id, "앱 일");
    await received(t, worker.id, "앱 일");
    await tick(); log.did(worker.id, use("Bash", { description: "앱 빌드 시작" }), launched("b1")); await tick();
    t.runner.busy.delete(worker.id);
    t.runner.cb({ type: "turn_end", memberId: worker.id, finalText: "", isError: false, reason: "claude_background_task" });
    await until(() => !t.store.listPendingExecutions().some(run => run.memberId === worker.id), "실행 닫힘");
    const second = await asked(t, "정산 표 고쳐 주세요");
    await given(t, worker, second.id, "정산 일");
    await received(t, worker.id, "정산 일");
    await tick(); log.did(worker.id, use("Bash", { description: "정산 시험 시작" }), launched("b2")); await tick();
    log.did(worker.id, queued("task-notification", notice("b2")), use("Bash", { description: "정산 시험 봄" }));
    const own = await view(t, second.id);
    expect(own.works).toEqual([["정산 시험 시작", "정산 시험 봄"]]);
    expect(own.list.doing[0]).toMatchObject({ last: { text: "정산 시험 봄" } });
    await tick(); log.did(worker.id, queued("task-notification", notice("b1"))); await tick();
    log.did(worker.id, use("Bash", { description: "앱 빌드 결과 봄" }));
    const cut = await view(t, second.id);
    expect(cut.works).toEqual([["정산 시험 시작", "정산 시험 봄"]]);
    expect(cut.list.doing).toHaveLength(1);
    expect(cut.list.doing[0]).not.toHaveProperty("last");
    expect(JSON.stringify(await view(t, first.id))).not.toContain("정산");
  });

  test("도는 턴에 사람이 터미널에 직접 친 글 뒤는 세지 않는다. 서버가 넣은 글과 로컬 명령은 사람의 글이 아니다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "앱 만들어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "앱 일");
    await received(t, worker.id, "앱 일");
    const sent = t.runner.textsTo(worker.id).at(-1)!;
    expect(sent).toContain("#iamceo_b_");
    await tick(); log.did(worker.id, says(sent), says("<command-name>/model</command-name>"), use("Bash", { description: "앱 일 함" }));
    expect((await view(t, request.id)).works).toEqual([["앱 일 함"]]);
    await tick(); log.did(worker.id, queued("prompt", "잠깐 딴 것도 봐 줘")); await tick(); log.did(worker.id, use("Bash", { description: "딴 일" }));
    const cut = await view(t, request.id);
    expect(cut.works).toEqual([["앱 일 함"]]);
    expect(cut.list.doing[0]).not.toHaveProperty("last");
  });

  test("끝난 과정을 본 뒤 요청이 다시 열리면 그 뒤에 한 일도 이어 읽는다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "환불 버튼 넣어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "환불 일");
    await received(t, worker.id, "환불 일");
    await tick(); log.did(worker.id, use("Bash", { description: "첫 일" })); await tick();
    const steps = new RequestSteps(t.store, (m, s) => t.orch.sessionLog(m.id, s)), now = t.orch.ownerRequest(t.project.id, request.id);
    const closed = { ...now, stage: "done" as const, closedAt: stamp() };
    // 끝난 지 오래된 뒤에 보아 다 읽은 것으로 굳었다. 그 뒤의 줄 하나(1분 넘게 뒤)도 이미 지나쳤다.
    log.did(worker.id, use("Bash", { description: "다시 연 뒤 일" }, Date.now() + 90_000));
    expect((await steps.list(closed, null, Date.now() + 200_000))!.steps.at(-2)).toMatchObject({ kind: "work", count: 1 });
    const again = await view(t, request.id, steps);
    expect(again.works).toEqual([["첫 일", "다시 연 뒤 일"]]);
  });

  test("닫힌 팀장의 이름은 그 팀장이 쓴 글에서 찾는다. 글이 없으면 이름을 비운다", async () => {
    const t = await secretaryOn(), worker = await withWorker(t);
    logs(t);
    const request = await asked(t, "환불 버튼 넣어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "환불 일");
    await received(t, worker.id, "환불 일");
    t.store.db.query("DELETE FROM members WHERE id = ?").run(worker.id);
    const named = async () => (await view(t, request.id)).list.steps.find(step => step.kind === "assigned")!;
    expect(await named()).not.toHaveProperty("memberName");
    t.store.db.query("INSERT INTO messages (id, project_id, at, member_id, who, kind, title) VALUES ('msg_old', ?, ?, ?, '결제 연동', '답변', '네')").run(t.project.id, stamp(), worker.id);
    expect(await named()).toMatchObject({ memberName: "결제 연동" });
  });

  test("HTTP: 능력 값, 쪽 나누기, 없는 요청과 단계, 기록을 못 찾는 직원", async () => {
    const t = await secretaryOn(), worker = await withWorker(t), log = logs(t);
    const request = await asked(t, "환불 버튼 넣어 주세요");
    t.runner.end(t.pm.id);
    await given(t, worker, request.id, "환불 일");
    await received(t, worker.id, "환불 일");
    await tick(); log.did(worker.id, ...Array.from({ length: 130 }, (_, n) => use("Bash", { description: `일 ${n}` }))); await tick();
    for (let n = 0; n < 70; n++) await t.orch.recordPost(t.store.requireMember(worker.id), { kind: "진행", title: `소식 ${n}` });
    const api = await httpApi(t), path = `/api/projects/${t.project.id}/requests/${request.id}/steps`;
    const get = async <R>(url: string) => await (await api("GET", url)).json() as R;
    expect((await get<{ capabilities: Record<string, boolean> }>("/api/capabilities")).capabilities.requestSteps).toBe(true);
    const last = await get<RequestStepsResult>(path);
    expect(last.steps).toHaveLength(STEPS_PAGE);
    expect(last.steps.at(-1)).toMatchObject({ text: "소식 69" });
    expect(last.total).toBe(3 + 70 + 130);
    const before = await get<RequestStepsResult>(`${path}?before=${encodeURIComponent(last.steps[0]!.id)}`);
    expect(before.earlier).toBe(0);
    expect([...before.steps, ...last.steps]).toHaveLength(4 + 70);
    const work = before.steps.find(step => step.kind === "work")!;
    const one = await get<RequestWorkResult>(`${path}/${work.id}`), two = await get<RequestWorkResult>(`${path}/${work.id}?from=${one.next}`);
    expect([one.steps.length, one.next, two.steps.length, two.next]).toEqual([100, 100, 30, null]);
    expect(two.steps.at(-1)).toMatchObject({ text: "일 129" });
    expect((await api("GET", `${path}/work_x_0`)).status).toBe(404);
    expect((await api("GET", `${path}?before=x`)).status).toBe(404);
    expect((await api("GET", `${path}?limit=3`)).status).toBe(400);
    expect((await api("GET", `/api/projects/${t.project.id}/requests/rq_none/steps`)).status).toBe(404);
    // 기록을 찾지 못하면(지워진 세션) 마디만 보인다.
    const bare = await view(t, request.id, new RequestSteps(t.store, () => null));
    expect([bare.list.total, bare.list.earlier, bare.works]).toEqual([3 + 70, 3 + 70 - STEPS_PAGE, []]);
  });
});
