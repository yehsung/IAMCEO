/** 0.5.0: 맡긴 일과 팀의 흐름(보고 재촉·요청 취소·급한 중단·닫기·잠재우기·PM 의 봉투). 저장소·펌프·도구·줄·프로세스는 진짜이고 실행기만 가짜다. 시험 글은 지어낸 것이다. */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildLane } from "../server/build-lane.ts";
import { projectFlows, saveBuildQueueSetting } from "../server/project-flow.ts";
import { installProgramRuns, ProgramRuns } from "../server/runs.ts";
import { boardDigest } from "../server/secretary-conversation.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { ownerSays, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

const SLOW = 30_000;
type T = Awaited<ReturnType<typeof setup>>;
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

async function setup() {
  const t = await secretaryOn(), dev = await withWorker(t), other = await withWorker(t, "화면", "screen");
  t.store.patchSettings({ permissionMode: "bypassPermissions" });
  await projectFlows(t.store).set(t.project.id, { programs: true });
  saveBuildQueueSetting(t.store, { enabled: true, slots: 1 });
  const runs = new ProgramRuns(t.store, { home: t.home, readyMs: 50, jobMs: 50, sweepMs: 3_600_000, stop: { graceMs: 1_500, pollMs: 60 }, wake: id => { void t.orch.pump(id); } });
  installProgramRuns(t.store, runs);
  closers.push(async () => { await runs.stopProject(t.project.id).catch(() => false); await runs.close(); installProgramRuns(t.store, null); });
  const finish = async (id: string) => { await until(() => { if (t.runner.isBusy(id)) t.runner.end(id); return !t.runner.isBusy(id) && !t.store.listPendingExecutions().some(run => run.memberId === id); }, "턴 끝"); };
  const request = async (text: string) => {
    const said = await ownerSays(t, text), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id], summary: text });
    await finish(t.secretary.id);
    await until(() => { if (t.runner.textsTo(t.pm.id).some(x => x.includes(text))) return true; if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id); return false; }, "PM 이 받음");
    return request;
  };
  const assign = async (text: string, requestId?: string) => {
    await t.orch.assign(t.project.id, dev.handle, { text, ...(requestId ? { requestId } : {}) }, t.store.requireMember(t.pm.id));
    await until(() => t.runner.textsTo(dev.id).some(x => x.includes(text)), "지시를 받음");
  };
  const hand = async (name: string, command: string, job = "heavy") => (await t.call(dev, "run", { action: "start", name, command, job })).text;
  const pending = () => runs.jobs.pending(dev.id).map(job => job.name);
  return { ...t, dev, other, runs, finish, request, assign, hand, pending, texts: () => t.runner.textsTo(dev.id) };
}
const board = (t: T, id: string) => t.orch.ownerRequest(t.project.id, id);

describe("맡기고 턴을 끝내면", () => {
  test("보고를 재촉하지 않고, 끝난 뒤 깨운 턴의 완료 보고가 처음 요청에 붙는다", async () => {
    const t = await setup(), r = await t.request("정산 화면을 고쳐 주세요");
    await t.assign("정산 화면 수정", r.id);
    expect(await t.hand("전체시험", "until [ -e go ]; do sleep 0.05; done; echo 모두 통과")).toContain("돌고 있다");
    await t.finish(t.dev.id); await Bun.sleep(80);
    expect(t.texts().some(x => x.includes("보고 보완"))).toBe(false);
    expect(t.orch.roster(t.project.id).find(m => m.handle === t.dev.handle)?.mac).toContain("맡긴 일 도는 중");
    expect(boardDigest(t.store, t.secretary).text).toContain("맡긴 빌드·시험이 도는 중");
    writeFileSync(join(t.work, "go"), "");
    await until(() => t.texts().some(x => x.includes("맡긴 일이 끝났다: 전체시험(종료 코드 0)")), "깨움");
    await t.orch.recordPost(t.store.requireMember(t.dev.id), { kind: "완료", title: "정산 화면 고침" });
    expect(board(t, r.id).stage).toBe("reported");
    await t.finish(t.dev.id); await Bun.sleep(80);
    expect(t.texts().filter(x => x.includes("보고 보완"))).toEqual([]);
  }, SLOW);

  test("대표가 팀장에게 바로 쓴 글은 맡긴 일이 도는 동안 '답 없이 끝남'이 되지 않고, 깨운 턴의 글이 그 답이 된다", async () => {
    const t = await setup(), said = await t.orch.sendUserMessage(t.project.id, { text: "시험을 돌려 결과를 알려 주세요", targetMemberId: t.dev.id }), reply = () => t.store.getMessage(said.id)?.reply;
    await until(() => t.texts().some(x => x.includes("시험을 돌려 결과를")), "글을 받음");
    await t.hand("전체시험", "until [ -e go ]; do sleep 0.05; done");
    await t.finish(t.dev.id);
    expect(reply()?.state).toBe("working");
    // 그사이 들어온 다른 지시의 글은 이 글의 답이 아니고, 답을 기다리는 것도 끝내지 않는다.
    await t.assign("다른 일"); await t.orch.recordPost(t.store.requireMember(t.dev.id), { kind: "완료", title: "다른 일 끝" }); await t.finish(t.dev.id);
    expect(reply()?.state).toBe("working");
    writeFileSync(join(t.work, "go"), "");
    await until(() => t.texts().some(x => x.includes("맡긴 일이 끝났다: 전체시험")), "깨움");
    expect(reply()?.state).toBe("working");
    await Bun.sleep(5); await t.orch.recordPost(t.store.requireMember(t.dev.id), { kind: "완료", title: "시험은 모두 통과했습니다" });
    expect(reply()?.state).toBe("replied");
    await t.finish(t.dev.id);
    expect(reply()?.state).toBe("replied");
  }, SLOW);

  test("오래 돈다고 깨운 턴에서 일을 끄고 보고해도 처음 요청에 붙는다", async () => {
    const t = await setup(), r = await t.request("정산 화면을 고쳐 주세요");
    await t.assign("정산 화면 수정", r.id);
    await t.hand("전체시험", "sleep 60"); await t.finish(t.dev.id);
    const row = t.store.db.query<{ id: string }, []>("SELECT id FROM member_runs WHERE job IS NOT NULL").get()!, jobs = t.runs.jobs as unknown as { host: { now(): number }; checkQuiet(row: unknown, at: number): void }, now = jobs.host.now;
    jobs.host.now = () => now() + 3 * 3_600_000;
    jobs.checkQuiet(t.store.db.query("SELECT * FROM member_runs WHERE id = ?").get(row.id), 0); jobs.host.now = now;
    await until(() => t.texts().some(x => x.includes("멈춘 것일 수 있다")), "깨움");
    await t.call(t.dev, "run", { action: "stop", name: "전체시험" });
    await t.orch.recordPost(t.store.requireMember(t.dev.id), { kind: "완료", title: "멈춘 시험을 끄고 화면만 고쳤습니다" });
    expect(board(t, r.id).stage).toBe("reported");
  }, SLOW);

  test("그사이 대표가 나중으로 미룬 일이면 깨우는 글 끝에 이어서 하지 말라고 적는다", async () => {
    const t = await setup(), r = await t.request("정산 화면을 고쳐 주세요");
    await t.assign("정산 화면 수정", r.id);
    await t.hand("전체시험", "until [ -e go ]; do sleep 0.05; done");
    await t.finish(t.dev.id);
    const said = await ownerSays(t, "그건 나중에 해 주세요");
    expect((await t.call(t.secretary, "request", { action: "hold", request_id: r.id, source_message_ids: [said.id], reply: "네, 미뤄 둘게요." })).text).toContain("보류했습니다");
    writeFileSync(join(t.work, "go"), "");
    await until(() => t.texts().some(x => x.includes("맡긴 일이 끝났다: 전체시험")), "깨움");
    expect(t.texts().find(x => x.includes("맡긴 일이 끝났다: 전체시험"))).toMatch(/이 일은 대표가 나중으로 미뤘습니다: .+\. 이어서 하지 말고 결과만 적으세요/);
  }, SLOW);

  test("깨운 턴에서도 보고하지 않으면 그때 한 번 묻는다", async () => {
    const t = await setup(); await t.assign("정산 화면 수정");
    await t.hand("전체시험", "sleep 0.2");
    await t.finish(t.dev.id);
    await until(() => t.texts().some(x => x.includes("맡긴 일이 끝났다")), "깨움");
    t.runner.end(t.dev.id);
    await until(() => t.texts().some(x => x.includes("보고 보완")), "재촉");
  }, SLOW);
});

describe("멈춤", () => {
  test("요청을 취소하면 맡긴 일도 멈추고 팀장에게 알린다. 다른 요청의 취소는 건드리지 않는다", async () => {
    const t = await setup(), r = await t.request("영상을 바꿔 주세요");
    await t.assign("영상 변환", r.id); await t.hand("변환", "touch started; sleep 60");
    await t.finish(t.dev.id);
    await t.finish(t.pm.id);
    const other = await t.request("글자를 키워 주세요"), no = await ownerSays(t, "글자는 그만둬 주세요");
    await t.call(t.secretary, "request", { action: "cancel", request_id: other.id, source_message_ids: [no.id] });
    await t.finish(t.secretary.id);
    expect(t.pending()).toEqual(["변환"]);
    const said = await ownerSays(t, "영상은 그만둬 주세요");
    await t.call(t.secretary, "request", { action: "cancel", request_id: r.id, source_message_ids: [said.id] });
    await until(() => t.pending().length === 0, "멈춤");
    await until(() => t.texts().some(x => x.includes("서버에 맡긴 것(변환)은 서버가 멈췄다")), "팀장에게");
    expect(t.texts().some(x => x.includes("맡긴 일이 끝났다") || x.includes("맡긴 일을 멈췄다"))).toBe(false);
    expect(buildLane(t.store)!.state()).toMatchObject({ running: [], waiting: [] });
    expect(secretaryBook(t.store).request(r.id)?.stage).toBe("dropped");
  }, SLOW);

  test("하던 턴을 중단하면 그 턴이 맡긴 일도 멈춘다. 앞 턴에 맡긴 일은 그대로 둔다", async () => {
    const t = await setup(); await t.assign("정산 화면 수정");
    await t.hand("앞일", "sleep 60"); await t.finish(t.dev.id);
    await t.assign("둘째 일"); await t.hand("뒷일", "sleep 60");
    await t.orch.memberInterrupt(t.dev.id);
    await until(() => t.pending().length === 1, "멈춤");
    expect(t.pending()).toEqual(["앞일"]);
    expect(t.store.listPending(t.dev.id).some(d => d.text.includes("맡긴 일도 멈췄다: 뒷일")) || t.texts().some(x => x.includes("맡긴 일도 멈췄다: 뒷일"))).toBe(true);
  }, SLOW);

  test("팀장을 닫으면 기다리는 것과 도는 것을 모두 멈춘다", async () => {
    const t = await setup(); await t.assign("정산 화면 수정");
    await t.hand("하나", "sleep 60"); await t.hand("둘", "touch second");
    expect(t.pending().sort()).toEqual(["둘", "하나"].sort());
    await t.orch.closeMember(t.dev.id);
    expect(t.pending()).toEqual([]);
    expect(buildLane(t.store)!.state()).toMatchObject({ running: [], waiting: [] });
    await Bun.sleep(100);
    expect(existsSync(join(t.work, "second"))).toBe(false);
  }, SLOW);
});

test("PM 이 일을 나눌 글을 받을 때 이 Mac 이 바쁘면 같은 봉투에 한 줄이 실린다. 한가하면 없다", async () => {
  const t = await setup();
  await t.request("첫 일을 해 주세요");
  expect(t.runner.textsTo(t.pm.id).some(x => x.includes("이 Mac("))).toBe(false);
  await t.assign("첫 일"); await t.hand("전체시험", "sleep 60"); await t.finish(t.pm.id);
  const text = "둘째 일을 해 주세요"; await t.request(text);
  expect(t.runner.textsTo(t.pm.id).find(x => x.includes(text))).toMatch(/이 Mac\(\d\d:\d\d\): 도는 무거운 일 1\(전체시험/);
}, SLOW);
