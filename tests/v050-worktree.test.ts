// 0.5.0 다지기: 팀장별 작업 폴더와 반영의 드문 길. 임시 저장소와 진짜 git, 가짜 실행기로 본다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Member, WorktreeRecord } from "../shared/types.ts";
import { recoverMerge } from "../server/flows/worktree-merge.ts";
import { ProgramRuns } from "../server/runs.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { serverCards } from "../server/server-cards.ts";
import { spawnGit, TRASH_DIR, type GitSpawn } from "../server/worktrees.ts";
import { commit, git, head, mergeWorld, ok, until, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(120_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const world = (opts: Parameters<typeof mergeWorld>[1] = {}) => mergeWorld(closers, opts);
const MIN = 60_000, DAY = 24 * 60 * MIN;
const rest = async (t: MergeWorld, m: Member) => { if (t.runner.isBusy(m.id)) await t.endTurn(m); };
const asleep = async (t: MergeWorld, m: Member) => { await rest(t, m); t.store.patchMember(m.id, { status: "asleep", paneId: null }); };
const record = (t: MergeWorld, wt: WorktreeRecord) => t.store.getWorktree(wt.id)!;
const branch = (t: MergeWorld, name: string) => git(t.work, "rev-parse", "--verify", "-q", `refs/heads/${name}`).code === 0;
/** 합치지 않은 커밋이 있는 팀장을 닫아 남은 폴더(kept)로 만든다. */
const kept = async (t: MergeWorld, name = "결제 연동", handle = "pay") => {
  const { member, wt } = await t.add(name, handle), tip = commit(wt.path, { [`${handle}.ts`]: "1\n" }, name);
  await rest(t, member);
  await t.orch.closeMember(member.id);
  await until(() => record(t, wt).state === "kept", "남은 폴더");
  return { wt: record(t, wt), tip };
};

describe("새 폴더의 이름", () => {
  const flaky = () => {
    const state = { fail: [] as string[], asked: [] as string[] };
    const spawn: GitSpawn = (argv, options) => {
      if (argv.includes("show-ref")) {
        const ref = argv.at(-1)!;
        state.asked.push(ref);
        const at = state.fail.findIndex(name => ref.endsWith(name));
        if (at >= 0) { state.fail.splice(at, 1); return Promise.resolve({ code: -1, stdout: "", stderr: "시간 초과", timedOut: true } as never); }
      }
      return spawnGit(argv, options);
    };
    return { state, spawn };
  };
  test("브랜치가 있는지 읽지 못하면 있는 것으로 보고 다음 이름을 쓴다. 남아 있던 브랜치와 그 커밋은 그대로다", async () => {
    const { state, spawn } = flaky(), t = await world({ spawn });
    ok(t.work, "checkout", "-q", "-b", "iamceo/pay");
    const old = commit(t.work, { "old.ts": "지난 일\n" }, "지난 일");
    ok(t.work, "checkout", "-q", "main");
    state.fail = ["iamceo/pay"];
    const { wt } = await t.add("결제 연동", "pay");
    expect(state.fail).toEqual([]);
    expect(wt.branch).toBe("iamceo/pay-2");
    expect(head(t.work, "iamceo/pay")).toBe(old);
  });
  test("만들기를 되돌릴 때 끝이 시작한 커밋과 다른 브랜치는 지우지 않는다. 방금 만든 것은 지운다", async () => {
    const t = await world(), base = head(t.work), flows = t.orch.worktrees, undo = (name: string) => flows.withLock(t.project.id, 5_000, () => flows.rollbackCreate(t.project, { path: join(t.work, ".worktrees", name), dir: name, branch: `iamceo/${name}`, baseSha: base }));
    ok(t.work, "branch", "iamceo/mine");
    ok(t.work, "checkout", "-q", "-b", "iamceo/other"); commit(t.work, { "o.ts": "1\n" }, "남의 일"); ok(t.work, "checkout", "-q", "main");
    await undo("mine"); await undo("other");
    expect([branch(t, "iamceo/mine"), branch(t, "iamceo/other")]).toEqual([false, true]);
  });
});

describe("남은 폴더의 할 일", () => {
  const todos = (t: MergeWorld) => t.store.listTodos(t.project.id).filter(todo => todo.title.includes("작업 폴더"));
  test("대표가 끝낸 할 일은 새로 남은 폴더가 생길 때만 다시 만든다. 예전 서버가 만든 할 일도 그렇다", async () => {
    const t = await world(), flows = t.orch.worktrees;
    await kept(t);
    const [first] = todos(t);
    expect(todos(t)).toHaveLength(1);
    // 예전 서버의 값: 할 일 id 만 있고 무엇을 알렸는지는 없다.
    t.store.saveApiRecovery("worktree_kept_seen", {});
    t.store.setTodoDone(first!.id, true);
    for (let day = 1; day <= 3; day++) await t.orch.sweepWorktrees({ now: Date.now() + day * DAY + MIN });
    await flows.recoverOnStartup();
    expect(todos(t).filter(todo => !todo.done)).toEqual([]);
    expect(todos(t)).toHaveLength(1);
    await kept(t, "검색", "find");
    expect(todos(t).filter(todo => !todo.done)).toHaveLength(1);
    expect(todos(t).find(todo => !todo.done)!.title).toContain("2");
  });
  test("폴더를 손으로 지웠어도 브랜치가 합쳐졌으면 기록과 할 일을 닫는다. 합치지 않았으면 그대로 둔다", async () => {
    const t = await world(), a = await kept(t), b = await kept(t, "검색", "find");
    for (const { wt } of [a, b]) rmSync(wt.path, { recursive: true, force: true });
    ok(t.work, "merge", "-q", "--no-ff", "-m", "반영", a.tip);
    // 프로젝트 폴더가 잠시 없으면(디스크 분리) 건너뛴다.
    renameSync(t.work, `${t.work}-off`);
    await t.orch.sweepWorktrees({ now: Date.now() + 2 * DAY });
    renameSync(`${t.work}-off`, t.work);
    expect([record(t, a.wt).state, record(t, b.wt).state]).toEqual(["kept", "kept"]);
    await t.orch.sweepWorktrees({ now: Date.now() + 4 * DAY });
    expect([record(t, a.wt).state, record(t, b.wt).state]).toEqual(["gone", "kept"]);
    expect(branch(t, b.wt.branch)).toBe(true);
    expect(todos(t).filter(todo => !todo.done)).toHaveLength(1);
  });
});

test("프로젝트를 지울 때 폴더는 없고 합치지 않은 브랜치만 남았으면 이름을 알린다. 지운 수와 남긴 수의 뜻은 그대로다", async () => {
  const t = await world(), a = await t.add("결제 연동", "pay"), b = await t.add("검색", "find");
  commit(a.wt.path, { "pay.ts": "1\n" }, "결제");
  for (const x of [a, b]) { await rest(t, x.member); rmSync(x.wt.path, { recursive: true, force: true }); }
  const result = await t.orch.worktrees.beforeProjectDelete(t.project.id);
  expect(result).toMatchObject({ removed: 2, left: 0 });
  expect(result!.note).toContain("브랜치 1개");
  expect(result!.note).toContain("iamceo/pay");
  expect(result!.note).not.toContain("iamceo/find");
  expect(branch(t, "iamceo/pay")).toBe(true);
});

test("치우지 못한 폴더는 활동에 한 번만 적고 점점 드물게 다시 해 본다. 치우게 되면 치운다", async () => {
  const t = await world(), { member, wt } = await t.add("결제 연동", "pay"), trash = join(t.work, ".worktrees", TRASH_DIR);
  await asleep(t, member);
  rmSync(trash, { recursive: true, force: true });
  writeFileSync(trash, "폴더가 아니다");
  const failed = () => t.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM activity WHERE member_id = ? AND text LIKE '%치우지 못%'").get(member.id)!.n;
  const tries: string[] = [];
  const flows = t.orch.worktrees, remove = flows.removeWorktree.bind(flows);
  flows.removeWorktree = async (...args) => { const outcome = await remove(...args); tries.push(outcome.removed ? "removed" : JSON.stringify([outcome.reason, outcome.judge])); return outcome; };
  const start = Date.now() + 80 * 60 * MIN;
  let clock = start;
  (flows as unknown as { now: () => number }).now = () => clock;
  for (let i = 0; i < 12; i++) { clock = start + i * 11 * MIN; await flows.sweep({ now: clock }); }
  expect(failed()).toBe(1);
  expect(tries).toHaveLength(4); // 0·11·33·77분
  rmSync(trash);
  clock = start + 2 * DAY;
  await t.orch.sweepWorktrees({ now: clock });
  expect(record(t, wt).state).toBe("removed");
});

describe("반영에 함께 세는 요청", () => {
  const request = (t: MergeWorld, summary: string, member: Member) => {
    const book = secretaryBook(t.store), at = new Date().toISOString();
    const source = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: `${summary} 만들어 줘` });
    const id = book.insertRequest({ projectId: t.project.id, sourceMessageIds: [source.id], secretaryId: null, pmId: t.lead.id, summary, quote: source.body, note: null, recordMessageId: null, deliveryId: null, at });
    const delivery = t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", wake: false, text: summary });
    book.addLink(id, delivery.id, member.id, at);
    return { id, deliveryId: delivery.id };
  };
  const done = async (t: MergeWorld, m: Member) => { await t.call(m, "post", { kind: "완료", title: "끝" }); await rest(t, m); };
  test("아직 들어가지 않은 지시의 요청은 세지 않는다. 그 일이 들어간 뒤 취소됐으면 근거 없이 반영하지 못한다", async () => {
    const t = await world();
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const { member, wt } = await t.add("결제 연동", "pay"), first = request(t, "결제 화면", member);
    t.store.setDeliveryStatus(first.deliveryId, "delivered");
    const second = request(t, "환불 화면", member);
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    const merged = await t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay" });
    expect(merged).toContain(first.id);
    expect(merged).not.toContain(second.id);
    await Bun.sleep(5);
    t.store.setDeliveryStatus(second.deliveryId, "delivered");
    commit(wt.path, { "refund.ts": "1\n" }, "환불");
    await done(t, member);
    secretaryBook(t.store).setStage(second.id, "dropped", "그만");
    const main = head(t.work), refused = await t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay" }).then(() => null, (e: { code?: string }) => e.code);
    expect(refused).toBe("merge_quote_required");
    expect(head(t.work)).toBe(main);
  });
  test("넣었는지 모르는 지시는 들어간 것으로, 거둔 지시는 들어가지 않은 것으로 본다", async () => {
    const t = await world(), { member } = await t.add("결제 연동", "pay"), sent = request(t, "하나", member), dropped = request(t, "둘", member), missing = request(t, "셋", member);
    t.store.setDeliveryStatus(sent.deliveryId, "delivering");
    t.store.setDeliveryAuthor(dropped.deliveryId, t.lead.id);
    t.store.withdrawInstruction(dropped.deliveryId, t.store.requireMember(t.lead.id));
    t.db.run("PRAGMA foreign_keys = OFF"); t.db.query("DELETE FROM deliveries WHERE id = ?").run(missing.deliveryId); t.db.run("PRAGMA foreign_keys = ON");
    const entered = new Map(secretaryBook(t.store).memberLinks(member.id).map(link => [link.requestId, link.entered]));
    expect([entered.get(sent.id), entered.get(dropped.id)]).toEqual([true, false]);
    expect(entered.get(missing.id) ?? true).toBe(true);
  });
});

describe("반영 도중 꺼진 뒤", () => {
  const interrupted = async () => {
    const t = await world(), { member, wt } = await t.add("결제 연동", "pay"), tip = commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await rest(t, member);
    const asked = await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제를 붙였어요" });
    expect(asked.isError).toBeFalsy();
    const card = t.store.listDecisions(t.project.id).find(d => d.status === "open")!, base = head(t.work);
    ok(t.work, "merge", "-q", "--no-ff", "-m", "반영", tip);
    t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeBaseBefore: base, mergeTarget: tip });
    const recover = () => t.orch.worktrees.withLock(t.project.id, 5_000, () => recoverMerge(t.ctx(), record(t, wt)));
    return { t, member, wt, tip, card, recover };
  };
  test("반영을 마저 적으면 그 폴더의 열린 반영 카드도 거둔다", async () => {
    const { t, wt, card, recover } = await interrupted();
    await recover();
    expect(record(t, wt).mergedAt).not.toBeNull();
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "closed", closeReason: expect.stringContaining("이미") });
  });
  test("답을 받아 도는 카드는 거두지 않는다", async () => {
    const { t, card, recover } = await interrupted();
    t.store.setDecisionStatus(card.id, "delivered");
    t.db.run("UPDATE server_cards SET state = 'running' WHERE decision_id = ?", [card.id]);
    await recover();
    expect(serverCards(t.store).get(card.id)!.state).toBe("running");
  });
  test("브랜치가 본판의 끝으로 옮겨 갔어도 카드의 커밋이 이미 들어 있고 새 커밋이 없으면 '이미 반영됨'으로 끝낸다. 새 커밋이 있으면 다시 묻는다", async () => {
    for (const more of [false, true]) {
      const { t, wt, card } = await interrupted();
      t.store.patchWorktree(wt.id, { mergeStartedAt: null, mergeTarget: null });
      ok(wt.path, "merge", "-q", "--ff-only", "main");
      if (more) commit(wt.path, { "more.ts": "1\n" }, "더 한 일");
      const main = head(t.work);
      await t.orch.answerDecision(card.id, { choice: card.options[0]!.k, expectedVersion: card.updatedAt });
      await serverCards(t.store).idle();
      expect(serverCards(t.store).get(card.id)).toMatchObject(more ? { state: "asked", errorCode: "server_card_changed" } : { state: "done", result: { already: true } });
      expect(head(t.work)).toBe(main);
    }
  });
});

test("붙여 받은 폴더를 다시 만들지 못해 프로젝트 폴더에서 일하는 팀장은 거기서 프로그램을 켠다. 서버를 다시 켠 뒤에도 그렇다", async () => {
  const t = await world(), added = await t.orch.addMember(t.project.id, { name: "검색 화면", handle: "find", cli: "claude", workspace: "shared" });
  await t.orch.pump(added.member.id);
  const member = t.store.requireMember(added.member.id);
  await t.call(member, "workspace", {});
  const wt = t.store.getWorktreeForMember(member.id)!, runs = new ProgramRuns(t.store, { home: t.home, sweepMs: 3_600_000 });
  const place = (command = "sleep 20") => { try { return (runs as unknown as { place(p: string, m: string, c: string): string }).place(t.project.id, member.id, command); } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  expect(place()).toBe(wt.path);
  await asleep(t, member);
  expect((await t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.removeWorktree(record(t, wt), "safe"))).removed).toBe(true);
  ok(t.work, "worktree", "add", "-q", "-b", "feature/mine", wt.path);
  await t.orch.assign(t.project.id, member.handle, { text: "이어서" }, t.lead);
  await until(() => t.runner.sent.some(s => s.memberId === member.id && s.text.includes("이어서")), "깨우기");
  expect(existsSync(wt.path)).toBe(true);
  expect(place()).toBe(t.work);
  // 프로젝트 폴더의 공용 규칙은 그대로 듣는다.
  expect(place("git stash")).toBe("run_command_blocked");
  // 다시 켜면 '공용으로 열림' 표시가 없다.
  t.store.worktreeShared = () => false;
  expect(place()).toBe(t.work);
  t.store.patchWorktree(wt.id, { state: "removing" });
  expect(place()).toBe("run_outside_folder");
});
