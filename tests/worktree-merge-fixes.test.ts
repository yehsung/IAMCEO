// 반영의 고침: 끝난 뒤 훅이 시간을 넘겨도 반영은 성공이고, 충돌 파일의 한글 이름은 그대로 보인다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recoverMerge } from "../server/flows/worktree-merge.ts";
import { spawnGit, type GitSpawn } from "../server/worktrees.ts";
import { commit, git, head, hook, mergeWorld, ok } from "./merge-fixture.ts";

setDefaultTimeout(60_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
/** 본판의 merge 만 짧게 끊는다(120초를 기다리지 않게). */
const impatient: GitSpawn = (argv, o) => spawnGit(argv, argv.includes("--no-ff") ? { ...o, timeoutMs: 1_500 } : o);
/** 본판에서만 오래 걸린다(작업본을 맞출 때도 같은 훅이 돈다). */
const SLOW = 'case "$PWD" in */.worktrees/*) exit 0;; esac\nsleep 20';
const mergeHead = (dir: string) => existsSync(join(dir, ".git", "MERGE_HEAD"));

test("post-merge 훅이 시간 상한을 넘겨도 커밋이 생겼으면 반영한 것으로 적고, 남은 MERGE_HEAD 만 정리한다", async () => {
  const t = await mergeWorld(closers, { pmMayMerge: true, spawn: impatient });
  const { member, wt } = await t.add("결제 연동", "pay");
  commit(t.work, { "main.txt": "본판\n" }, "본판 고침");
  const base = head(t.work), target = commit(wt.path, { "pay.ts": "1\n" }, "결제");
  // 대표가 본판에 저장하지 않은 글은 그대로 남아야 한다.
  writeFileSync(join(t.work, "README.md"), "# 고치던 중\n");
  hook(t.work, "post-merge", SLOW);
  const text = await t.orch.teamMerge(t.lead, { member: "pay" });
  expect(text).toContain(head(t.work).slice(0, 9));
  expect(ok(t.work, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").slice(1)).toEqual([base, target]);
  expect(mergeHead(t.work)).toBe(false);
  expect(git(t.work, "status", "--porcelain").out).toBe("M README.md");
  expect(t.store.getWorktree(wt.id)).toMatchObject({ mergeCommit: head(t.work), mergeStartedAt: null, mergeTarget: null });
  expect(t.store.listTodos(t.project.id)).toEqual([]);
  expect(t.store.getMember(member.id)).not.toBeNull();
});

test("다른 합치기가 남긴 MERGE_HEAD 는 이 반영의 것으로 보지 않는다", async () => {
  const other: { sha: string } = { sha: "" };
  const t = await mergeWorld(closers, { pmMayMerge: true, spawn: async (argv, o) => {
    const done = await impatient(argv, o);
    if (argv.includes("--no-ff")) writeFileSync(join(t.work, ".git", "MERGE_HEAD"), `${other.sha}\n`);
    return done;
  } });
  const { wt } = await t.add("결제 연동", "pay");
  other.sha = head(t.work);
  commit(wt.path, { "pay.ts": "1\n" }, "결제");
  hook(t.work, "post-merge", SLOW);
  await expect(t.orch.teamMerge(t.lead, { member: "pay" })).rejects.toMatchObject({ code: "merge_left_dirty" });
});

test("훅이 도는 동안 서버가 꺼졌다 켜져도 같다: 도는 중이면 기다리고, 끝났으면 반영한 것으로 적는다", async () => {
  let running = true;
  const t = await mergeWorld(closers, { pmMayMerge: true, spawn: async (argv, o) => argv[0] === "/bin/ps"
    ? { code: 0, stdout: running ? `git -C ${t.work} merge --no-ff ${target}\n` : "launchd\n", stderr: "", timedOut: false } : spawnGit(argv, o) });
  const { wt } = await t.add("결제 연동", "pay");
  commit(t.work, { "main.txt": "본판\n" }, "본판 고침");
  const base = head(t.work), target = commit(wt.path, { "pay.ts": "1\n" }, "결제");
  ok(t.work, "merge", "-q", "--no-ff", "-m", "반영", target);
  writeFileSync(join(t.work, ".git", "MERGE_HEAD"), `${target}\n`);
  t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeTarget: target, mergeBaseBefore: base });
  const recover = () => t.orch.worktrees.withLock(t.project.id, 1_000, () => recoverMerge(t.ctx(), t.store.getWorktree(wt.id)!));
  await recover();
  expect(t.store.getWorktree(wt.id)!.mergeStartedAt).not.toBeNull();
  expect(mergeHead(t.work)).toBe(true);
  running = false;
  await recover();
  expect(t.store.getWorktree(wt.id)).toMatchObject({ mergeCommit: head(t.work), mergeStartedAt: null });
  expect(mergeHead(t.work)).toBe(false);
  expect(t.store.listTodos(t.project.id)).toEqual([]);
});

test("충돌 파일의 한글 이름과 빈칸을 그대로 알린다", async () => {
  const t = await mergeWorld(closers, { pmMayMerge: true });
  const { wt } = await t.add("결제 연동", "pay");
  commit(t.work, { "문서/환불 안내.md": "본판\n" }, "본판");
  commit(wt.path, { "문서/환불 안내.md": "작업본\n" }, "작업본");
  const text = await t.orch.teamMerge(t.lead, { member: "pay" });
  expect(text).toContain("문서/환불 안내.md");
  expect(text).not.toMatch(/\\\d{3}/);
});
