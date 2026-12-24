// 반영의 고침: 끝난 뒤 훅이 시간을 넘겨도 반영은 성공이고, 충돌 파일의 한글 이름은 그대로 보인다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

/** 이 Mac 이 바쁘면 ps 가 3초를 넘겨 '아직 도는지 모름'이 된다. 그 git 은 끝난 것으로 답한다. */
const quietPs: GitSpawn = async (argv, o) => argv[0] === "/bin/ps" ? { code: 0, stdout: "launchd\n", stderr: "", timedOut: false } : impatient(argv, o);
/** merge.autostash: 대표가 고치던 README.md 를 git 이 치워 둔 채 훅에서 멈춘다. */
async function autostash(name: "post-merge" | "pre-merge-commit", during = "") {
  const t = await mergeWorld(closers, { pmMayMerge: true, spawn: quietPs, files: { "b.txt": "처음\n" } }), { wt } = await t.add("결제 연동", "pay");
  commit(t.work, { "main.txt": "본판\n" }, "본판 고침");
  ok(t.work, "config", "merge.autostash", "true");
  const base = head(t.work), target = commit(wt.path, { "pay.ts": "1\n" }, "결제");
  writeFileSync(join(t.work, "README.md"), "# 고치던 중\n");
  hook(t.work, name, `${during}\n${SLOW}`);
  const readme = () => readFileSync(join(t.work, "README.md"), "utf8"), left = () => ["MERGE_HEAD", "MERGE_AUTOSTASH"].filter(file => existsSync(join(t.work, ".git", file)));
  return { ...t, wt, base, target, readme, left, stash: () => ok(t.work, "stash", "list"), todos: () => t.store.listTodos(t.project.id) };
}

test("merge.autostash: 훅이 시간을 넘겨도 대표가 고치던 글을 폴더에 되돌린다. 반영이 끝난 뒤든 끝나기 전이든 같다", async () => {
  const late = await autostash("post-merge");
  expect(await late.orch.teamMerge(late.lead, { member: "pay" })).toContain("반영했습니다");
  expect([late.readme(), late.stash(), late.left(), late.todos()]).toEqual(["# 고치던 중\n", "", [], []]);
  expect(git(late.work, "status", "--porcelain").out).toBe("M README.md");
  const early = await autostash("pre-merge-commit");
  await expect(early.orch.teamMerge(early.lead, { member: "pay" })).rejects.toMatchObject({ code: "merge_failed" });
  expect([head(early.work), early.readme(), early.stash(), early.left(), early.todos()]).toEqual([early.base, "# 고치던 중\n", "", [], []]);
});

for (const [how, add] of [["", ""], [" stage 까지 했어도 같다", " && git add README.md"]]) test(`merge.autostash: 그사이 같은 파일을 또 고쳐 되돌릴 수 없으면 덮지 않고 stash 에 둔 채 대표 할 일로 알린다.${how}`, async () => {
  const t = await autostash("post-merge", `case "$PWD" in */.worktrees/*) ;; *) echo "# 새로 쓴 글" > README.md${add};; esac`);
  expect(await t.orch.teamMerge(t.lead, { member: "pay" })).toContain("반영했습니다");
  expect([t.readme(), t.left(), git(t.work, "status", "--porcelain").out.slice(-9)]).toEqual(["# 새로 쓴 글\n", [], "README.md"]);
  expect(ok(t.work, "show", "stash@{0}:README.md")).toBe("# 고치던 중");
  expect(t.todos()).toHaveLength(1);
  expect(t.todos()[0]!.title).toContain("git stash");
  expect(t.todos()[0]!.detail).toContain(head(t.work, "refs/stash").slice(0, 9));
  expect(t.notes(t.lead).some(n => n.text.includes("git stash("))).toBe(true);
});

test("merge.autostash: 훅 도중에 서버가 꺼졌다 켜져도 되돌린다. 훅 동안 대표가 stage 한 것은 그대로다", async () => {
  const t = await autostash("post-merge");
  // 서버가 없는 사이 git 만 훅에서 멈춘 모습을 만든다.
  await impatient(["/usr/bin/git", "-C", t.work, "merge", "--no-ff", "--no-edit", t.target], { env: { ...process.env, HOME: t.home, GIT_CONFIG_NOSYSTEM: "1" }, timeoutMs: 60_000 });
  expect([t.left(), t.readme()]).toEqual([["MERGE_HEAD", "MERGE_AUTOSTASH"], "# 시험\n"]);
  writeFileSync(join(t.work, "b.txt"), "그사이 stage\n");
  ok(t.work, "add", "b.txt");
  t.store.patchWorktree(t.wt.id, { mergeStartedAt: Date.now(), mergeTarget: t.target, mergeBaseBefore: t.base });
  await t.orch.worktrees.withLock(t.project.id, 1_000, () => recoverMerge(t.ctx(), t.store.getWorktree(t.wt.id)!));
  expect(t.store.getWorktree(t.wt.id)).toMatchObject({ mergeCommit: head(t.work), mergeStartedAt: null });
  expect([t.readme(), t.stash(), t.left(), t.todos()]).toEqual(["# 고치던 중\n", "", [], []]);
  expect(git(t.work, "show", ":b.txt").out).toBe("그사이 stage");
});
