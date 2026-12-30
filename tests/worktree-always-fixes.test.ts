// 0.4.0: 팀장별 작업본이 기본이 되면서 자주 지나게 된 드문 길들. 다시 만들다 꺼짐, 카드 뒤에 옮겨 간 본판, 옛 설정의 허락, 폴더 옮기기, 산출물 치우기.
// 저장소와 원격은 모두 임시 폴더에 지어낸 것이고 실행기는 가짜다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Member, WorktreeRecord } from "../shared/types.ts";
import { clearableBuilds, LEFT_KEEP_DAYS, madeInBuilds, pruneLeftFiles } from "../server/flows/worktree-land.ts";
import { recoverMerge } from "../server/flows/worktree-merge.ts";
import { judgeTool, type GitGuardConfig } from "../server/git-guard.ts";
import { ApiError } from "../server/store.ts";
import { ProjectLocks, WORKTREE_LINES, adminDir, outPath, workFolder } from "../server/worktrees.ts";
import { api, commit, git, head, mergeWorld, ok, repo, until, write, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(120_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const world = (opts: Parameters<typeof mergeWorld>[1] = {}) => mergeWorld(closers, opts);
const temp = (name: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `iamceo-fixes-${name}-`))); closers.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const sleep = async (t: MergeWorld, member: Member) => { if (t.runner.isBusy(member.id)) await t.endTurn(member); t.store.patchMember(member.id, { status: "asleep", paneId: null }); };
const removeOf = (t: MergeWorld, wt: WorktreeRecord) => t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.removeWorktree(t.store.getWorktree(wt.id)!, "safe"));
const clear = async (t: MergeWorld, wt: WorktreeRecord) => expect((await removeOf(t, wt)).removed).toBe(true);
const wake = async (t: MergeWorld, member: Member) => { try { await t.orch.worktrees.ensureReady(t.store.requireMember(member.id)); } finally { t.orch.worktrees.mergeCtx().host.setHold(member.id, false); } };
const done = async (t: MergeWorld, member: Member) => { const said = await t.call(member, "post", { kind: "완료", title: "끝" }); if (said.isError) throw new Error(said.text); await t.endTurn(member); };
const shared = async (t: MergeWorld, name = "검색 화면", handle = "find") => {
  const { member } = await t.orch.addMember(t.project.id, { name, handle, cli: "claude", workspace: "shared" });
  await t.orch.pump(member.id);
  return t.store.requireMember(member.id);
};
const failure = async (work: Promise<unknown>) => { try { await work; return null; } catch (e) { return e as ApiError; } };
const openCard = (t: MergeWorld) => t.store.listDecisions(t.project.id).find(d => d.status === "open");
const ask = async (t: MergeWorld, handle: string) => { const said = await t.call(t.lead, "team_merge", { member: handle, ask: true, summary: "결제를 붙였어요" }); if (said.isError) throw new Error(said.text); return openCard(t)!; };
const lines = (values: { soft?: number; project?: number; total?: number }) => { const before = { ...WORKTREE_LINES }; closers.push(() => Object.assign(WORKTREE_LINES, before)); Object.assign(WORKTREE_LINES, values); };
/** 서버가 부르는 것과 같은 `worktree add`. half 면 파일을 풀다 멈춘 모양(index 가 없다)으로 만든다. */
function add(t: MergeWorld, wt: WorktreeRecord, half: boolean) {
  ok(t.work, "worktree", "add", "-q", ...(half ? ["--no-checkout"] : []), "--lock", "--reason", `IAMCEO ${wt.id}`, "--no-track", "-b", wt.branch, wt.path, "main");
  if (half) { rmSync(join(adminDir(wt.path)!, "index"), { force: true }); write(wt.path, { "README.md": "# 시" }); }
}

describe("다시 만들다 멈춘 폴더", () => {
  test("덜 풀린 것은 치우고 다시 만들고, 다 풀린 것은 받아서 준비를 마저 한다. 몇 번을 멈춰도 다시 열린다", async () => {
    const t = await world({ files: { ".gitignore": ".env\nlocal.*\n" } }), { member, wt } = await t.add("결제 연동", "pay");
    write(t.work, { ".env": "A=1\n" });
    write(wt.path, { "local.key": "내 것\n" });
    await sleep(t, member);
    for (const half of [true, false, true]) {
      await clear(t, wt);
      add(t, wt, half);
      expect(t.store.getWorktree(wt.id)!.state).toBe("removed");
      await wake(t, member);
      expect(t.store.getWorktree(wt.id)!.state).toBe("active");
      expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("# 시험\n");
      expect(readFileSync(join(wt.path, ".env"), "utf8")).toBe("A=1\n");
      expect(readFileSync(join(wt.path, "local.key"), "utf8")).toBe("내 것\n");
      expect(ok(wt.path, "status", "--porcelain")).toBe("");
    }
  });

  test("서버를 다시 켜도 풀린다. 사람이 만든 파일이 섞였거나 남이 만든 폴더면 건드리지 않는다", async () => {
    const t = await world(), a = await t.add("결제 연동", "pay"), b = await t.add("검색", "find"), c = await t.add("화면", "ui");
    for (const x of [a, b, c]) { await sleep(t, x.member); await clear(t, x.wt); }
    add(t, a.wt, true);
    add(t, b.wt, true);
    write(b.wt.path, { "사람이 만든 것.txt": "1\n" });
    ok(t.work, "worktree", "add", "-q", "-b", "feature/mine", c.wt.path);
    await t.orch.worktrees.recoverOnStartup();
    await wake(t, a.member);
    expect(ok(a.wt.path, "status", "--porcelain")).toBe("");
    for (const x of [b, c]) expect((await failure(wake(t, x.member)))?.code).toBe("worktree_missing");
    expect(existsSync(join(b.wt.path, "사람이 만든 것.txt"))).toBe(true);
    expect(git(c.wt.path, "branch", "--show-current").out).toBe("feature/mine");
  });
});

describe("시작점과 치우기", () => {
  test("원격에만 squash 로 들어간 일이 새 시작점에 없으면 폴더를 되돌리지 않는다. 치웠다 깨워도 그 일이 있는 끝에서 시작한다", async () => {
    const t = await world(), bare = temp("bare"), other = temp("other");
    ok(bare, "init", "-q", "--bare", "-b", "main");
    ok(t.work, "remote", "add", "origin", bare);
    ok(t.work, "push", "-q", "-u", "origin", "main");
    ok(other, "clone", "-q", bare, ".");
    for (const [key, value] of [["user.name", "다른 이"], ["user.email", "other@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(other, "config", key, value);
    const { member, wt } = await t.add("결제 연동", "pay"), tip = commit(wt.path, { "pay.ts": "1\n" }, "결제");
    if (t.runner.isBusy(member.id)) await t.endTurn(member);
    ok(t.work, "push", "-q", "origin", wt.branch);
    ok(other, "fetch", "-q"); ok(other, "merge", "-q", "--squash", `origin/${wt.branch}`); ok(other, "commit", "-q", "-m", "합침"); ok(other, "push", "-q");
    ok(t.work, "fetch", "-q");
    commit(t.work, { "mine.ts": "1\n" }, "아직 올리지 않은 것");
    expect(await t.orch.worktrees.summaryOf(wt)).toMatchObject({ ahead: 0 });
    await t.orch.worktrees.freshen(t.store.requireMember(member.id));
    expect(head(wt.path)).toBe(tip);
    expect(readFileSync(join(wt.path, "pay.ts"), "utf8")).toBe("1\n");
    await sleep(t, member);
    await clear(t, wt);
    await wake(t, member);
    expect(readFileSync(join(wt.path, "pay.ts"), "utf8")).toBe("1\n");
  });

  test("빌드 폴더에 둔 열쇠와 묶음 파일은 옮겨 두고 깨울 때 되돌린다. 도구가 만든 것은 그냥 치운다", async () => {
    const t = await world({ files: { ".gitignore": "build/\ndist/\ntest-results/\nnode_modules/\ntarget/\n" } }), { member, wt } = await t.add("결제 연동", "pay");
    write(wt.path, { "dist/앱.dmg": "묶음\n", "build/release.keystore": "열쇠\n", "build/intermediates/a.apk": "x\n", "dist/main.js": "x\n", "node_modules/a/dist/a.zip": "x\n" });
    expect((await madeInBuilds(t.git, wt.path))!.sort()).toEqual(["build/release.keystore", "dist/앱.dmg"]);
    await sleep(t, member);
    await clear(t, wt);
    expect(existsSync(wt.path)).toBe(false);
    await wake(t, member);
    expect(readFileSync(join(wt.path, "dist/앱.dmg"), "utf8")).toBe("묶음\n");
    expect(readFileSync(join(wt.path, "build/release.keystore"), "utf8")).toBe("열쇠\n");
    expect(existsSync(join(wt.path, "dist/main.js"))).toBe(false);
    // 디스크를 비울 때도 그런 파일이 든 폴더는 두고, git 연결이 끊겼으면 아무것도 비우지 않는다.
    write(wt.path, { "target/a.o": "x\n", "node_modules/a/i.js": "x\n" });
    expect((await clearableBuilds(t.git, wt.path)).sort()).toEqual(["node_modules", "target"]);
    write(wt.path, { "target/서명.p12": "x\n" });
    expect(await clearableBuilds(t.git, wt.path)).toEqual(["node_modules"]);
    unlinkSync(join(wt.path, ".git"));
    expect(await clearableBuilds(t.git, wt.path)).toEqual([]);
  });

  test("저장 공간 때문에 비운 것은 깨울 때 알리고, 본판에 있는 node_modules 는 다시 넣는다. 본판에서 복제한 것은 비우지 않는다", async () => {
    const t = await world({ files: { ".gitignore": "node_modules/\ntarget/\n", "web/package-lock.json": "{}\n", "package-lock.json": "{}\n" } });
    write(t.work, { "node_modules/a/i.js": "1\n" });
    const { member, wt } = await t.add("결제 연동", "pay");
    expect(existsSync(join(wt.path, "node_modules/a/i.js"))).toBe(true);
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    write(wt.path, { "web/node_modules/b/i.js": "1\n", "target/o.bin": "1\n" });
    write(t.work, { "web/node_modules/b/i.js": "1\n" });
    await sleep(t, member);
    await t.orch.worktrees.onDiskLow();
    expect(["node_modules", "web/node_modules", "target"].map(dir => existsSync(join(wt.path, dir)))).toEqual([true, false, false]);
    expect(t.store.getWorktree(wt.id)!.setup!.cleared!.sort()).toEqual(["target", "web/node_modules"]);
    await wake(t, member);
    expect(existsSync(join(wt.path, "web/node_modules/b/i.js"))).toBe(true);
    expect(t.store.getWorktree(wt.id)!.setup!.cleared).toBeUndefined();
    const told = t.notes(member).filter(n => n.text.includes("빌드 결과를 비웠다"));
    expect(told.map(n => [n.text.includes("target"), n.text.includes("node_modules"), n.wake])).toEqual([[true, false, 0]]);
  });

  test("닫은 팀장이 남긴 산출물은 한 번에 지울 수 있고, 옮겨 둔 무시 파일은 30일 뒤 지운다. 살아 있는 팀장의 것은 그대로다", async () => {
    const t = await world(), a = await t.add("결제 연동", "pay"), b = await t.add("검색", "find"), call = await api(closers, t);
    for (const x of [a, b]) write(outPath(t.work, x.wt.dir), { "보고.md": "내용\n", "left/local.key": "1\n" });
    if (t.runner.isBusy(a.member.id)) await t.endTurn(a.member);
    await t.orch.closeMember(a.member.id);
    await until(() => t.store.getWorktree(a.wt.id)!.state === "gone", "닫기");
    const out = (x: typeof a, name: string) => existsSync(join(outPath(t.work, x.wt.dir), name));
    pruneLeftFiles(t.work, [a.wt.dir], Date.now() + (LEFT_KEEP_DAYS - 1) * 86_400_000);
    expect(out(a, "left")).toBe(true);
    await t.orch.worktrees.sweep({ now: Date.now() + (LEFT_KEEP_DAYS + 1) * 86_400_000, force: true });
    expect([out(a, "left"), out(a, "보고.md"), out(b, "left")]).toEqual([false, true, true]);
    expect(await (await call("GET", "worktrees")).json()).toMatchObject({ outputs: { folders: 1, files: 1 } });
    const cleared = await call("POST", "worktrees/outputs/clear", {});
    expect([cleared.status, await cleared.json()]).toMatchObject([200, { folders: 1, files: 1 }]);
    expect([out(a, "보고.md"), out(b, "보고.md")]).toEqual([false, true]);
    expect((await (await call("GET", "worktrees")).json()).outputs).toBeUndefined();
  });

  test("이 Mac 전체의 선에 걸리면 다른 프로젝트의 쉬는 깨끗한 폴더를 치운다. 그래도 차 있으면 까닭을 따로 적는다", async () => {
    lines({ total: 1 });
    const t = await world(), a = await t.add("결제 연동", "pay"), other = await t.orch.createProject({ name: "다른 것", cwd: repo(closers) });
    t.store.patchProject(other.id, { runnerEnabled: true });
    commit(a.wt.path, { "pay.ts": "1\n" }, "결제");
    await sleep(t, a.member);
    const refused = await t.orch.addMember(other.id, { name: "하나", handle: "one" });
    expect(refused.worktree).toBeUndefined();
    expect(JSON.stringify(refused.worktreeOff)).toContain("다른 프로젝트까지 합쳐 작업 폴더 1개");
    ok(t.work, "merge", "-q", a.wt.branch);
    const given = await t.orch.addMember(other.id, { name: "둘", handle: "two" });
    expect(given.worktree).toBeDefined();
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("removed");
  });

  test("잡힌 잠금은 기다리지 않는다", async () => {
    const locks = new ProjectLocks();
    let free = () => {};
    const held = locks.with("a", 0, () => new Promise<void>(done => { free = done; }));
    expect(await locks.tryWith("a", async () => 1)).toBeNull();
    expect(await locks.tryWith("b", async () => 1)).toBe(1);
    free();
    await held;
    expect(await locks.tryWith("a", async () => 1)).toBe(1);
  });

  test("합치지 않은 일이 없으면 쌓였다고 알리지 않는다. 알릴 때는 누구의 일인지 적고, 까닭도 가려 적는다", async () => {
    lines({ soft: 1, project: 2 });
    const t = await world(), a = await t.add("결제 연동", "pay"), b = await t.add("검색", "find");
    const piled = () => t.notes(t.lead).filter(n => n.text.includes("합치지 않은 작업본이"));
    expect(JSON.stringify((await t.orch.addMember(t.project.id, { name: "셋", handle: "three" })).worktreeOff)).toContain("작업 폴더 2개를 모두 쓰고 있어요");
    expect(piled()).toEqual([]);
    commit(b.wt.path, { "find.ts": "1\n" }, "검색");
    await t.endTurn(b.member).catch(() => {});
    expect(JSON.stringify((await t.orch.addMember(t.project.id, { name: "넷", handle: "four" })).worktreeOff)).toContain("많아요");
    expect(piled().map(n => [n.text.includes("검색"), n.text.includes(a.member.name), n.text.includes("닫는다")])).toEqual([[true, false, false]]);
  });
});

describe("프로젝트 폴더를 옮길 때", () => {
  test("쉬는 깨끗한 폴더는 치우고 옮긴다. 합치지 않은 것이 있을 때만 이름과 함께 거절한다", async () => {
    const t = await world(), a = await t.add("결제 연동", "pay"), b = await t.add("검색", "find"), moved = join(temp("moved"), "web");
    await sleep(t, a.member);
    commit(b.wt.path, { "find.ts": "1\n" }, "검색");
    await sleep(t, b.member);
    ok(temp("x"), "clone", "-q", t.work, moved);
    const refused = await failure(t.orch.patchProject(t.project.id, { cwd: moved }));
    expect(refused?.code).toBe("worktree_project_move_unsupported");
    expect(refused?.message).toContain("검색");
    expect(refused?.message).not.toContain("결제 연동");
    expect(t.store.requireProject(t.project.id).cwd).toBe(t.work);
    ok(t.work, "merge", "-q", b.wt.branch);
    await t.orch.patchProject(t.project.id, { cwd: moved });
    for (const x of [a, b]) {
      expect(t.store.getWorktree(x.wt.id)).toMatchObject({ state: "removed", path: join(moved, ".worktrees", x.wt.dir) });
      expect(t.store.requireMember(x.member.id).cwd).toBe(join(moved, ".worktrees", x.wt.dir));
    }
    await wake(t, a.member);
    expect(existsSync(join(moved, ".worktrees", a.wt.dir, "README.md"))).toBe(true);
    // 나눌 수 없는 폴더로 옮기면 기록을 끝내고 프로젝트 폴더에서 연다.
    await sleep(t, a.member);
    const plain = temp("plain");
    await t.orch.patchProject(t.project.id, { cwd: plain });
    expect(t.store.getWorktreeForMember(a.member.id)).toBeNull();
    expect(t.store.requireMember(a.member.id).cwd).toBe(plain);
  });
});

describe("이미 있는 팀장", () => {
  test("본판의 상태를 읽지 못하면 폴더를 만들지 않고 다시 부르게 한다. 붙인 기록은 옛 서버도 본판 CLAUDE.md 를 빼지 않게 적는다", async () => {
    const t = await world({ files: { "CLAUDE.md": "규칙\n" } }), member = await shared(t), index = join(t.work, ".git", "index");
    chmodSync(index, 0o000);
    try {
      expect((await t.call(member, "workspace", {})).text).toContain("git 상태를 지금 읽지 못해");
      expect(t.store.getWorktreeForMember(member.id)).toBeNull();
    } finally { chmodSync(index, 0o644); }
    await t.call(member, "workspace", {});
    expect(t.store.getWorktreeForMember(member.id)!.setup!.trackedClaudeMd).toBe(false);
    const own = await t.add("결제 연동", "pay");
    expect(own.wt.setup!.trackedClaudeMd).toBe(true);
  });

  test("프로젝트 폴더에서 열린 동안은 프로젝트 폴더에서 일하는 사람으로 본다", async () => {
    const t = await world(), member = await shared(t);
    await t.call(member, "workspace", {});
    const wt = t.store.getWorktreeForMember(member.id)!;
    expect(workFolder(t.store, member)).toBe(wt.path);
    await sleep(t, member);
    await clear(t, wt);
    expect(workFolder(t.store, member)).toBe(t.work);
    ok(t.work, "worktree", "add", "-q", "-b", "feature/mine", wt.path);
    await t.orch.assign(t.project.id, member.handle, { text: "이어서" }, t.lead);
    await until(() => t.orch.worktrees.sharedFor(member.id), "프로젝트 폴더에서 깨우기");
    expect(workFolder(t.store, t.store.requireMember(member.id))).toBe(t.work);
  });

  test("나눌 수 없던 프로젝트가 git 저장소가 되면 10분 정리가 알아본다", async () => {
    const t = await world(), plain = temp("later"), project = await t.orch.createProject({ name: "글", cwd: plain });
    expect(t.store.worktreeModeOn(project.id)).toBe(false);
    ok(plain, "init", "-q", "-b", "main");
    for (const [key, value] of [["user.name", "시험"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(plain, "config", key, value);
    commit(plain, { "a.md": "1\n" }, "처음");
    await t.orch.worktrees.sweep({ force: true });
    expect(t.store.worktreeModeOn(project.id)).toBe(true);
  });

  test("스스로 만든 폴더를 지우는 것은 막고 까닭을 알린다", async () => {
    const t = await world(), member = await shared(t), own = join(t.work, ".worktrees", "mine");
    ok(t.work, "worktree", "add", "-q", "--detach", own);
    const guard = (t.orch as unknown as { worktreeLaunch(m: Member, p: unknown): { guard: GitGuardConfig } | null }).worktreeLaunch(member, t.project)!.guard;
    for (const command of [`git worktree remove ${own}`, `git worktree remove --force ${own}`]) expect(judgeTool("Bash", { command }, t.work, guard.ctx)).toMatchObject({ ok: false });
    expect(judgeTool("Bash", { command: `git worktree remove ${own}` }, t.work, guard.ctx)).toMatchObject({ reason: expect.stringContaining("대표가 정하게") });
  });
});

describe("합치기", () => {
  test("카드에 넣을 브랜치를 적고, 그 뒤 본판이 다른 브랜치로 옮겨 갔으면 넣지 않고 다시 묻게 한다. 묻기만 해서는 기준이 바뀌지 않는다", async () => {
    const t = await world(), { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    const card = await ask(t, "pay");
    expect(JSON.stringify(card)).toContain("넣을 브랜치: main");
    ok(t.work, "checkout", "-q", "-b", "feature");
    await t.orch.answerDecision(card.id, { choice: "merge" } as never);
    await until(() => t.notes(t.lead).some(n => n.text.includes("카드에 적힌 브랜치 main")), "다시 묻기");
    expect(existsSync(join(t.work, "pay.ts"))).toBe(false);
    expect(t.store.getWorktree(wt.id)!.baseRef).toBe("main");
    // 새 카드는 지금 브랜치를 적고, 누르면 거기에 들어가며 기준도 그때 옮긴다.
    const again = await ask(t, "pay");
    expect(JSON.stringify(again)).toContain("넣을 브랜치: feature");
    expect(t.store.getWorktree(wt.id)!.baseRef).toBe("main");
    const tip = head(wt.path);
    await t.orch.answerDecision(again.id, { choice: "merge" } as never);
    await until(() => t.store.getWorktree(wt.id)!.mergedAt !== null, "반영");
    expect(t.store.getWorktree(wt.id)!.baseRef).toBe("feature");
    expect(ok(t.work, "for-each-ref", "--format=%(objectname)", "refs/iamceo/merged")).toContain(tip);
  });

  test("다른 브랜치에 넣다 꺼지면: 들어갔으면 기준도 옮기고, 들어가지 않았으면 앞의 기준 그대로다", async () => {
    const t = await world(), { member, wt } = await t.add("결제 연동", "pay"), tip = commit(wt.path, { "pay.ts": "1\n" }, "결제");
    if (t.runner.isBusy(member.id)) await t.endTurn(member);
    ok(t.work, "checkout", "-q", "-b", "feature");
    const base = head(t.work), journal = () => t.store.patchWorktree(wt.id, { mergeStartedAt: Date.now(), mergeBaseBefore: base, mergeTarget: tip });
    const recover = () => t.orch.worktrees.withLock(t.project.id, 5_000, () => recoverMerge(t.ctx(), t.store.getWorktree(wt.id)!));
    journal();
    await recover();
    expect(t.store.getWorktree(wt.id)).toMatchObject({ baseRef: "main", mergeStartedAt: null, mergedAt: null });
    ok(t.work, "merge", "-q", "--no-ff", "-m", "반영", tip);
    journal();
    await recover();
    expect(t.store.getWorktree(wt.id)).toMatchObject({ baseRef: "feature", mergeStartedAt: null, doneHead: null });
    expect(t.store.getWorktree(wt.id)!.mergedAt).not.toBeNull();
    expect(ok(t.work, "for-each-ref", "--format=%(objectname)", "refs/iamceo/merged")).toContain(tip);
  });

  test("합친 뒤 다음 일을 하다 만 커밋은 끝난 일로 세지 않는다. 그대로 카드를 올리면 아직 끝나지 않았다고 적는다", async () => {
    const t = await world({ pmMayMerge: true });
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const { member, wt } = await t.add("결제 연동", "pay"), asks = () => t.notes(t.lead).filter(n => n.text.includes("끝난 일이 아직 본판에 없다"));
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    await until(() => t.runner.isBusy(t.lead.id), "PM 턴");
    expect(await t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay" })).toContain("반영했습니다");
    expect(t.store.getWorktree(wt.id)!.doneHead).toBeNull();
    commit(wt.path, { "pay.ts": "2\n" }, "하다 만 것");
    await t.orch.worktrees.summaryOf(t.store.getWorktree(wt.id)!);
    await t.endTurn(t.lead);
    await Bun.sleep(200);
    expect(asks()).toEqual([]);
    expect(JSON.stringify(await ask(t, "pay"))).toContain("아직 끝났다고 보고하지 않은 작업입니다");
  });

  test("완료 보고 뒤에 더한 커밋이 있으면 카드에 수를 적는다", async () => {
    const t = await world(), { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    commit(wt.path, { "pay.ts": "2\n" }, "더함");
    commit(wt.path, { "pay.ts": "3\n" }, "또 더함");
    expect(JSON.stringify(await ask(t, "pay"))).toContain("끝났다고 보고한 뒤에 추가된 커밋 2개");
  });

  test("작업본을 꺼 두었던 프로젝트에 남은 '묻지 않고 합치기'는 되살아나지 않는다. 켜 둔 것과 0.4.0 에서 고른 것은 듣는다", async () => {
    const t = await world({ worktrees: "auto" }), call = await api(closers, t);
    const old = (value: Record<string, unknown>) => t.db.query("INSERT OR REPLACE INTO settings (key, value) VALUES ('worktreeMode', ?)").run(JSON.stringify({ [t.project.id]: value }));
    const may = () => t.store.getWorktreeMode(t.project.id).pmMayMerge;
    old({ enabled: false, base: "main", pmMayMerge: true });
    expect(may()).toBe(false);
    old({ enabled: true, base: "main", pmMayMerge: true });
    expect(may()).toBe(true);
    old({ enabled: false, base: "main", pmMayMerge: true });
    expect(await (await call("PUT", "worktrees", { enabled: false, pmMayMerge: true })).json()).toMatchObject({ mode: { pmMayMerge: false } });
    expect(await (await call("PUT", "worktrees", { enabled: true, pmMayMerge: true })).json()).toMatchObject({ mode: { pmMayMerge: true } });
    expect(await (await call("PUT", "worktrees", { enabled: true, pmMayMerge: false })).json()).toMatchObject({ mode: { pmMayMerge: false } });
  });
});
