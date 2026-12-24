// 0.4.0 S9: 권한 방식이 '모두 허용'이 아닐 때 프로그램 켜기 카드(run_start). 대표가 본 명령·폴더 그대로만 켠다.
import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { projectFlows } from "../server/project-flow.ts";
import { ProgramRuns } from "../server/runs.ts";
import { ProgramServices } from "../server/program-services.ts";
import { serverCards } from "../server/server-cards.ts";
import { cleanup, readyFor, STOP, useProgramCleanup } from "./programs-fixture.ts";
import { secretaryOn, until, withWorker } from "./secretary-fixture.ts";

useProgramCleanup();

const COMMAND = "sleep 300";
async function asked() {
  readyFor("programs");
  const t = await withPrograms(), worker = await withWorker(t);
  mkdirSync(join(t.work, "안"));
  const start = (command = COMMAND, extra: Record<string, unknown> = {}) => t.programs.runs.start(t.store.requireMember(worker.id), { name: "watch", command, screen: false, ...extra });
  const open = () => t.store.listOpenDecisions(t.project.id).filter(d => serverCards(t.store).get(d.id)?.kind === "run_start");
  const run = async () => (await t.programs.runs.list(t.project.id))[0]!;
  return { ...t, worker, start, open, run, cards: serverCards(t.store) };
}
async function withPrograms() {
  const t = await secretaryOn();
  t.store.patchSettings({ permissionMode: "default" });
  await projectFlows(t.store).set(t.project.id, { programs: true });
  const programs = new ProgramServices(t.store, t.config, { port: () => 0, hosts: () => [], detect: () => [] }, { runs: { readyMs: 5_000, sweepMs: 3_600_000, stop: STOP } });
  cleanup(async () => { await programs.runs.stopProject(t.project.id).catch(() => false); await programs.close(); });
  return { ...t, programs };
}

describe("프로그램 켜기 카드", () => {
  test("명령과 폴더를 보이고 묻는다. 켜기를 누르면 켜고, 같은 명령은 다시 묻지 않는다", async () => {
    const t = await asked();
    expect(await t.start("echo ```끝``` && sleep 300", { cwd: "안" })).toMatchObject({ run: { state: "waiting" } });
    const [card] = t.open();
    expect(card).toMatchObject({ memberId: t.worker.id, rec: null, title: expect.stringContaining("프로그램을 켜도 될까요"), options: [{ label: "켜기" }, { label: "켜지 않기" }] });
    // 명령 안의 울타리로 카드의 글을 흉내 낼 수 없다.
    expect(card!.detail).toContain("````\necho ```끝``` && sleep 300\n````");
    expect(card!.detail).toContain(realpathSync(join(t.work, "안")));
    expect(t.cards.ownerOnly(card!.id)).toBe(true);
    // 다시 불러도 카드는 하나다.
    await t.start("echo ```끝``` && sleep 300", { cwd: "안" });
    expect(t.open()).toHaveLength(1);
    await t.orch.answerDecision(card!.id, { choice: "on" });
    await t.cards.idle();
    expect(t.cards.get(card!.id)).toMatchObject({ state: "done" });
    expect(["starting", "running"]).toContain((await t.run()).state);
    // 답은 팀장에게도 간다.
    expect(t.store.listDeliveriesByRef("decision", card!.id, t.project.id).some(d => d.memberId === t.worker.id)).toBe(true);
    await t.programs.runs.stop((await t.run()).id, "member");
    expect((await t.start("echo ```끝``` && sleep 300", { cwd: "안" })).run.state).toBe("running");
    expect(t.open()).toHaveLength(0);
  }, 60_000);

  test("명령이나 폴더가 바뀌면 앞 카드를 거두고 다시 묻는다", async () => {
    const t = await asked();
    await t.start();
    const first = t.open()[0]!;
    await t.start("sleep 301");
    expect(t.store.requireDecision(first.id).status).toBe("closed");
    expect(t.open()).toHaveLength(1);
    await t.orch.answerDecision(t.open()[0]!.id, { choice: "on" }); await t.cards.idle();
    expect((await t.run()).command).toBe("sleep 301");
    await t.start("sleep 301", { cwd: "안" });
    expect([(await t.run()).state, t.open().length]).toEqual(["waiting", 1]);
  }, 60_000);

  test("카드를 올린 뒤 저장된 명령이 달라졌으면 켜지 않는다", async () => {
    const t = await asked();
    const { run } = await t.start(), card = t.open()[0]!;
    t.store.db.query("UPDATE member_runs SET command = 'sleep 999' WHERE id = ?").run(run.id);
    await t.orch.answerDecision(card.id, { choice: "on" }); await t.cards.idle();
    expect(t.cards.get(card.id)).toMatchObject({ state: "failed", errorCode: "server_card_changed" });
    await t.programs.runs.sweep();
    expect((await t.run()).state).toBe("stopped");
  }, 40_000);

  test("켜지 않기, 메모를 붙인 답, 닫힌 카드는 허락이 아니다", async () => {
    const t = await asked();
    for (const answer of [{ choice: "off" }, { choice: "on", note: "내일 켜 줘" }]) {
      await t.start();
      await t.orch.answerDecision(t.open()[0]!.id, answer); await t.cards.idle(); await t.programs.runs.sweep();
      expect(await t.run()).toMatchObject({ state: "stopped" });
    }
    await t.start();
    t.store.closeDecision(t.open()[0]!.id, { kind: "obsolete", reason: "그만", by: "시험" });
    await t.programs.runs.sweep();
    expect((await t.run()).state).toBe("stopped");
    expect(t.store.db.query<{ h: string | null }, []>("SELECT approved_hash h FROM member_runs").get()!.h).toBeNull();
  }, 40_000);

  test("대표의 켜기도 허락하지 않은 명령이면 묻는다. 끄거나 기능을 끄면 카드를 거둔다", async () => {
    const t = await asked();
    const { run } = await t.start();
    await t.programs.runs.stop(run.id, "owner");
    expect(t.open()).toHaveLength(0);
    expect((await t.programs.runs.startSaved(run.id)).state).toBe("waiting");
    expect((await t.programs.runs.startSaved(run.id)).state).toBe("waiting");
    expect(t.open()).toHaveLength(1);
    await projectFlows(t.store).set(t.project.id, { programs: false });
    await until(() => t.open().length === 0, "카드 거둠");
    expect((await t.run()).state).toBe("stopped");
  }, 40_000);

  test("허락했지만 켤 수 없으면 실패로 적고 까닭을 팀장에게 알린다", async () => {
    const t = await asked();
    await t.start(COMMAND, { cwd: "안" });
    const card = t.open()[0]!;
    (await import("node:fs")).rmdirSync(join(t.work, "안"));
    await t.orch.answerDecision(card.id, { choice: "on" }); await t.cards.idle();
    expect(t.cards.get(card.id)).toMatchObject({ state: "failed", errorCode: "run_outside_folder" });
    expect((await t.run()).state).toBe("stopped");
    expect(t.store.listPending(t.worker.id)).toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("허락했지만") })]));
  }, 40_000);

  test("켜던 중에 서버가 꺼졌으면 다시 켜지 않고 허락만 남긴다", async () => {
    const t = await asked();
    const { run } = await t.start(), card = t.open()[0]!;
    // 답은 적혔고 실행은 하지 못한 채 꺼졌다.
    t.store.answerDecision(card.id, { choice: "on" });
    t.store.db.query("UPDATE server_cards SET state = 'running' WHERE decision_id = ?").run(card.id);
    await t.programs.close();
    const next = new ProgramRuns(t.store, { home: t.config.home, readyMs: 5_000, sweepMs: 3_600_000, stop: STOP });
    cleanup(async () => { await next.stopProject(t.project.id); await next.close(); });
    const { runStartCardHandler } = await import("../server/cards/run-start.ts");
    t.cards.register(runStartCardHandler(next));
    t.cards.recover(); await t.cards.idle();
    expect(t.cards.get(card.id)!.state).toBe("failed");
    expect(await next.get(run.id)).toMatchObject({ state: "stopped" });
    expect((await next.start(t.store.requireMember(t.worker.id), { name: "watch", command: COMMAND, screen: false })).run.state).toBe("running");
  }, 40_000);
});
