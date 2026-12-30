// 0.4.0: 팀장별 작업본이 설정이 아니라 기본 동작이다. 저장소와 원격은 모두 임시 폴더에 지어낸 것이고, 실행기는 가짜다. fetch 는 시험이 직접 한다(서버는 하지 않는다).
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Member, Project, WorktreeRecord } from "../shared/types.ts";
import { MERGE_RULES } from "../server/flows/worktree-merge.ts";
import { projectFlows } from "../server/project-flow.ts";
import { saveReview } from "../server/review-notes.ts";
import { judgeTool, writeGitGuardConfig, type GitGuardConfig } from "../server/git-guard.ts";
import { ROLE_PARTS } from "../server/roles.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { unmergedWorktrees } from "../server/secretary-conversation.ts";
import { ApiError } from "../server/store.ts";
import { WORKTREE_LINES, outPath, upstreamRefOf } from "../server/worktrees.ts";
import { api, commit, git, head, mergeWorld, ok, repo, until, write, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(120_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const codeOf = async (work: Promise<unknown>) => { try { await work; return "ok"; } catch (e) { return e instanceof ApiError ? e.code : (e as Error).message; } };
const world = (opts: Parameters<typeof mergeWorld>[1] = {}) => mergeWorld(closers, opts);

/** 본판이 따라가는 원격을 만든다. push 는 원격에 새 커밋을 올리고 본판에는 받아만 둔다(본판이 뒤처진다). */
function remote(work: string) {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-always-remote-"))), other = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-always-other-")));
  closers.push(() => rmSync(bare, { recursive: true, force: true }), () => rmSync(other, { recursive: true, force: true }));
  ok(bare, "init", "-q", "--bare", "-b", "main");
  ok(work, "remote", "add", "origin", bare);
  ok(work, "push", "-q", "-u", "origin", "main");
  ok(other, "clone", "-q", bare, ".");
  for (const [key, value] of [["user.name", "다른 이"], ["user.email", "other@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(other, "config", key, value);
  return {
    push: (files: Record<string, string>, subject: string) => { ok(other, "pull", "-q", "--ff-only"); const sha = commit(other, files, subject); ok(other, "push", "-q"); ok(work, "fetch", "-q"); return sha; },
    /** 작업본 브랜치를 원격에서 squash 로 합친다. */
    squash: (branch: string) => { ok(work, "push", "-q", "-f", "origin", branch); ok(other, "fetch", "-q"); ok(other, "pull", "-q", "--ff-only"); ok(other, "merge", "-q", "--squash", `origin/${branch}`); ok(other, "commit", "-q", "-m", "합침"); ok(other, "push", "-q"); ok(work, "fetch", "-q"); return head(other); },
  };
}
const removeOf = (t: MergeWorld, wt: WorktreeRecord) => t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.removeWorktree(t.store.getWorktree(wt.id)!, "safe"));
const sleep = async (t: MergeWorld, member: Member) => { if (t.runner.isBusy(member.id)) await t.endTurn(member); t.store.patchMember(member.id, { status: "asleep", paneId: null }); };
const done = async (t: MergeWorld, member: Member) => { const said = await t.call(member, "post", { kind: "완료", title: "끝" }); if (said.isError) throw new Error(said.text); await t.endTurn(member); };
/** 폴더를 늘 만드는 총괄의 팀장이 아니라, 전부터 프로젝트 폴더에서 일하던 팀장. */
const shared = async (t: MergeWorld, name = "검색 화면", handle = "find", cli: "claude" | "codex" = "claude") => {
  const { member } = await t.orch.addMember(t.project.id, { name, handle, cli, workspace: "shared" });
  await t.orch.pump(member.id);
  return t.store.requireMember(member.id);
};
const request = (t: MergeWorld, summary: string, member: Member) => {
  const book = secretaryBook(t.store), at = new Date().toISOString();
  const source = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: `${summary}을 만들어 줘` });
  const id = book.insertRequest({ projectId: t.project.id, sourceMessageIds: [source.id], secretaryId: null, pmId: t.lead.id, summary, quote: source.body, note: null, recordMessageId: null, deliveryId: null, at });
  const delivery = t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", wake: false, text: summary });
  book.addLink(id, delivery.id, member.id, at);
  // 팀장에게 들어간 지시다. 들어가지 않은 지시의 요청은 반영에 세지 않는다(tests/v050-worktree.test.ts).
  t.store.setDeliveryStatus(delivery.id, "delivered");
  return id;
};

describe("설정 없이 나눈다", () => {
  test("켠 적 없는 프로젝트의 새 팀장이 자기 폴더에서 뜬다. 소식은 프로젝트마다 한 번이다", async () => {
    const t = await world({ worktrees: "auto", files: { "tsconfig.json": "{}\n" } });
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const said = await t.call(t.lead, "team_add", { name: "결제 연동", role: "결제", handle: "pay" });
    expect(said.text).toContain(".worktrees/pay");
    const { wt } = await t.add("둘째", "second");
    expect(wt).toMatchObject({ state: "active", baseRef: "main", path: join(t.work, ".worktrees", "second") });
    const news = t.store.listMessages(t.project.id).filter(m => JSON.stringify(m).includes("작업 폴더를 따로 써요"));
    expect(news.length).toBe(1);
    // 합치는 방법까지 사실대로 적는다. 앱에도 같은 값을 준다.
    expect(JSON.stringify(news)).toContain("끝난 일은 묻지 않고 프로젝트에 합친 뒤 알려 드릴게요");
    expect(t.store.requireProject(t.project.id).worktrees?.mergesWithoutAsking).toBe(true);
    expect(t.notes(t.lead).filter(n => n.text.includes("tsconfig.json")).length).toBe(1);
  });

  test("안 되는 저장소는 오류 없이 프로젝트 폴더에서 함께 일하고, 까닭을 답과 활동과 프로젝트에 적는다", async () => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-always-plain-")));
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-always-empty-")));
    closers.push(() => rmSync(plain, { recursive: true, force: true }), () => rmSync(empty, { recursive: true, force: true }));
    ok(empty, "init", "-q", "-b", "main");
    const t = await world({ worktrees: "auto" }), modules = repo(closers), inner = repo(closers);
    write(t.work, { "sub/a.txt": "1\n" });
    ok(modules, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner, "lib");
    ok(modules, "commit", "-q", "-m", "서브모듈");
    for (const [cwd, code, why] of [[plain, "worktree_not_git", "git 저장소가 아니에요"], [join(t.work, "sub"), "worktree_not_repo_root", "최상위 폴더가 아니에요"], [empty, "worktree_no_commits", "아직 커밋이 없어요"], [modules, "worktree_submodules", "서브모듈"]] as const) {
      const project = await t.orch.createProject({ name: `프로젝트 ${code}`, cwd });
      t.store.patchProject(project.id, { runnerEnabled: true });
      const { member, worktree, worktreeOff } = await t.orch.addMember(project.id, { name: "결제 연동", handle: "pay" });
      expect(worktree).toBeUndefined();
      expect(t.store.renderText({ code: "worktree.add_shared", params: { reason: worktreeOff! } } as never)).toContain(why);
      expect(member.cwd).toBe(project.cwd);
      expect(t.store.requireProject(project.id).worktreesOff).toMatchObject({ code });
      expect(JSON.stringify(t.store.listActivity(member.id))).toContain("worktree.shared_fallback");
    }
  });

  test("다른 작업 폴더를 정하면 거기서 뜬다. 떼어진 HEAD 나 디스크 부족도 공용으로 비킨다. IAMCEO_WORKTREES=0 은 새로 만드는 것만 멈춘다", async () => {
    const t = await world();
    write(t.work, { "docs/a.md": "글\n" });
    const elsewhere = await t.orch.addMember(t.project.id, { name: "문서", handle: "docs", cwd: join(t.work, "docs") });
    expect(elsewhere.member.cwd).toBe(join(t.work, "docs"));
    expect(JSON.stringify(elsewhere.worktreeOff)).toContain("따로 정했어요");
    ok(t.work, "checkout", "-q", "--detach");
    expect(JSON.stringify((await t.orch.addMember(t.project.id, { name: "하나", handle: "one" })).worktreeOff)).toContain("어느 브랜치에도 있지 않아요");
    ok(t.work, "checkout", "-q", "main");
    const env = (t.orch.worktrees as unknown as { host: { env: NodeJS.ProcessEnv } }).host.env;
    env.IAMCEO_WORKTREES = "0";
    expect((await t.orch.addMember(t.project.id, { name: "둘", handle: "two" })).worktree).toBeUndefined();
    delete env.IAMCEO_WORKTREES;
    expect((await t.orch.addMember(t.project.id, { name: "셋", handle: "three" })).worktree).toBeDefined();
  });

  test("본판이 잠깐 브랜치를 벗어나도 자격이 떨어지지 않는다. 기준 브랜치 이름이 바뀌면 기록이 따라간다", async () => {
    const t = await world(), { wt } = await t.add("결제 연동", "pay");
    ok(t.work, "checkout", "-q", "--detach");
    await t.orch.worktrees.refreshEligibility(t.project.id);
    expect(t.store.worktreeModeOn(t.project.id)).toBe(true);
    ok(t.work, "checkout", "-q", "main");
    ok(t.work, "branch", "-m", "main", "trunk");
    await t.orch.worktrees.refreshEligibility(t.project.id);
    expect(t.store.getWorktree(wt.id)!.baseRef).toBe("trunk");
    expect(t.store.getWorktreeMode(t.project.id).base).toBe("trunk");
    // 폴더를 옮기면 앞 저장소의 자격을 쓰지 않는다.
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-always-moved-"))), other = await t.orch.createProject({ name: "다른 것", cwd: repo(closers) });
    closers.push(() => rmSync(plain, { recursive: true, force: true }));
    expect(t.store.worktreeModeOn(other.id)).toBe(true);
    await t.orch.patchProject(other.id, { cwd: plain });
    expect(t.store.worktreeModeOn(other.id)).toBe(false);
  });

  test("옛 앱의 끄기는 200 이고 실제 값을 돌려준다. 끄면서 딸려 온 '총괄이 자동 반영'은 허락으로 보지 않는다. 새 앱에는 늘 나눈다고 알린다", async () => {
    const t = await world(), call = await api(closers, t);
    const off = await call("PUT", "worktrees", { enabled: false, pmMayMerge: true });
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ mode: { enabled: true, pmMayMerge: false }, warnings: [] });
    expect(await (await call("GET", "/api/capabilities")).json()).toMatchObject({ capabilities: { worktrees: true, worktreesAlways: true } });
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-always-put-")));
    closers.push(() => rmSync(plain, { recursive: true, force: true }));
    const project = await t.orch.createProject({ name: "글", cwd: plain });
    const on = await call("PUT", `/api/projects/${project.id}/worktrees`, { enabled: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ mode: { enabled: false }, warnings: [{ code: "worktree_not_git" }] });
  });
});

describe("시작점과 반영됨", () => {
  test("본판이 뒤처지기만 했으면 받아 둔 원격 끝에서 시작하고 앞섬은 0 이다. 본판에 자기 커밋이 있으면 본판에서 시작한다", async () => {
    const t = await world(), far = remote(t.work), theirs = far.push({ "remote.ts": "1\n" }, "원격");
    const { member, wt } = await t.add("결제 연동", "pay");
    expect(head(wt.path)).toBe(theirs);
    expect(await t.orch.worktrees.summaryOf(wt)).toMatchObject({ ahead: 0, dirty: 0 });
    await sleep(t, member);
    expect((await removeOf(t, wt)).removed).toBe(true);
    const mine = commit(t.work, { "mine.ts": "1\n" }, "본판");
    expect(head((await t.add("둘째", "second")).wt.path)).toBe(mine);
    expect(upstreamRefOf(join(t.work, ".git"), "main")).toBe("origin/main");
  });

  test("squash 로 합쳐진 폴더는 끝을 ref 로 남기고 치운다. 새 커밋이 있으면 남긴다. 이어 일하기 전에는 최신 코드로 맞춘다", async () => {
    const t = await world(), far = remote(t.work), { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    const tip = commit(wt.path, { "pay.ts": "2\n" }, "결제 둘");
    if (t.runner.isBusy(member.id)) await t.endTurn(member);
    const merged = far.squash(wt.branch);
    expect(await t.orch.worktrees.summaryOf(wt)).toMatchObject({ ahead: 0 });
    await t.orch.worktrees.freshen(t.store.requireMember(member.id));
    expect(head(wt.path)).toBe(merged);
    const kept = () => ok(t.work, "for-each-ref", "--format=%(objectname)", "refs/iamceo/merged").split("\n").filter(Boolean);
    expect(kept()).toEqual([tip]);
    // 이어 한 일은 충돌 없이 들어간다.
    const next = commit(wt.path, { "pay.ts": "3\n" }, "이어서");
    await sleep(t, member);
    expect((await removeOf(t, wt)).judge?.reasons).toEqual(["unmerged"]);
    far.squash(wt.branch);
    expect((await removeOf(t, wt)).removed).toBe(true);
    expect(existsSync(wt.path)).toBe(false);
    expect(kept()).toContain(next);
    await t.orch.assign(t.project.id, "pay", { text: "한 번 더" }, t.lead);
    await until(() => existsSync(join(wt.path, ".git")), "다시 만들기");
    expect(readFileSync(join(wt.path, "pay.ts"), "utf8")).toBe("3\n");
  });

  test("서버가 지켜본 PR 이 합쳐졌으면 본판이 그 줄을 또 고쳤어도 반영된 것이다", async () => {
    const t = await world(), { member, wt } = await t.add("결제 연동", "pay"), tip = commit(wt.path, { "pay.ts": "1\n" }, "결제");
    commit(t.work, { "pay.ts": "본판에서 다시\n" }, "본판");
    await sleep(t, member);
    expect((await removeOf(t, wt)).judge?.reasons).toEqual(["unmerged"]);
    t.db.query("INSERT INTO github_targets (id, project_id, kind, repo, sha, branch, number, worktree_id, state, checks_json, created_at, updated_at) VALUES ('gt_1', ?, 'pr', 'a/b', ?, ?, 1, ?, 'merged', ?, 1, 1)").run(t.project.id, tip, wt.branch, wt.id, JSON.stringify({ head: tip }));
    expect((await removeOf(t, wt)).removed).toBe(true);
  });
});

describe("상한과 치우기", () => {
  test("저절로 치운 기록은 자리를 차지하지 않는다. 무른 선에 닿으면 쉬는 깨끗한 폴더부터 치우고, 일이 남은 폴더는 두고, 단단한 선을 넘으면 공용이다", async () => {
    const lines = { ...WORKTREE_LINES };
    closers.push(() => Object.assign(WORKTREE_LINES, lines));
    Object.assign(WORKTREE_LINES, { soft: 2, project: 3 });
    const t = await world(), a = await t.add("하나", "one"), b = await t.add("둘", "two");
    await sleep(t, a.member);
    const c = await t.add("셋", "three");
    expect([a, b, c].map(x => existsSync(x.wt.path))).toEqual([false, true, true]);
    expect(t.store.getWorktree(a.wt.id)!.state).toBe("removed");
    // 합치지 않은 폴더는 쉬어도 치우지 않는다.
    for (const x of [b, c]) { commit(x.wt.path, { [`${x.member.handle}.ts`]: "1\n" }, "일"); await sleep(t, x.member); }
    const d = await t.add("넷", "four");
    expect(d.wt).toBeDefined();
    commit(d.wt.path, { "four.ts": "1\n" }, "일");
    const e = await t.orch.addMember(t.project.id, { name: "다섯", handle: "five" });
    expect(e.worktree).toBeUndefined();
    expect(JSON.stringify(e.worktreeOff)).toContain("많아요");
    expect([b, c, d].every(x => existsSync(x.wt.path))).toBe(true);
    expect(t.notes(t.lead).filter(n => n.text.includes("합치지 않은 작업본이") && !n.wake).length).toBe(1);
    // 폴더에서 열린 팀장은 선을 넘어도 깨운다.
    await t.orch.assign(t.project.id, "one", { text: "이어서" }, t.lead);
    await until(() => existsSync(join(a.wt.path, ".git")), "깨우기");
  });

  test("치우기 전에 본판에 없는 무시 파일을 옮겨 두고 깨울 때 되돌린다. 본판과 같은 것은 그냥 치운다. 되풀이해도 잃지 않는다", async () => {
    const t = await world({ files: { ".gitignore": ".env\nlocal.*\nout/\n" } });
    write(t.work, { ".env": "A=1\n" });
    const { member, wt } = await t.add("결제 연동", "pay"), left = join(outPath(t.work, wt.dir), "left");
    write(wt.path, { "local.properties": "sdk=1\n", "app/local.config.ts": "export {}\n" });
    write(t.work, { "local.same": "같음\n" });
    write(wt.path, { "local.same": "같음\n" });
    const old = new Date("2026-01-02T03:04:05Z");
    utimesSync(join(wt.path, "local.properties"), old, old);
    await sleep(t, member);
    for (let turn = 0; turn < 2; turn++) {
      expect((await removeOf(t, wt)).removed).toBe(true);
      expect(readFileSync(join(left, "local.properties"), "utf8")).toBe("sdk=1\n");
      expect(existsSync(join(left, "local.same"))).toBe(false);
      expect(existsSync(join(left, ".env"))).toBe(false);
      await t.orch.worktrees.ensureReady(t.store.requireMember(member.id));
      t.orch.worktrees.mergeCtx().host.setHold(member.id, false);
      expect(readFileSync(join(wt.path, "local.properties"), "utf8")).toBe("sdk=1\n");
      expect(readFileSync(join(wt.path, "app/local.config.ts"), "utf8")).toBe("export {}\n");
      expect(readFileSync(join(wt.path, ".env"), "utf8")).toBe("A=1\n");
      expect(existsSync(left)).toBe(false);
    }
    // 200MB 를 넘으면 남긴다(자리만 큰 파일).
    write(wt.path, { "out/big.bin": "" });
    const { truncateSync } = await import("node:fs");
    truncateSync(join(wt.path, "out/big.bin"), 201 * 1024 * 1024);
    expect((await removeOf(t, wt)).judge?.reasons).toEqual(["ignored"]);
    expect(existsSync(join(wt.path, "local.properties"))).toBe(true);
  });

  test("닫은 팀장의 남은 폴더도 나중에 합쳐지면 치운다. 90일 지난 merged ref 만 지우고 archive ref 는 남긴다", async () => {
    const t = await world(), far = remote(t.work), { member, wt } = await t.add("결제 연동", "pay"), tip = commit(wt.path, { "pay.ts": "1\n" }, "결제");
    if (t.runner.isBusy(member.id)) await t.endTurn(member);
    await t.orch.closeMember(member.id);
    await until(() => t.store.getWorktree(wt.id)?.state === "kept", "남은 폴더");
    far.squash(wt.branch);
    await t.orch.sweepWorktrees({ ignoreAge: true });
    expect(t.store.getWorktree(wt.id)!.state).toBe("gone");
    expect(ok(t.work, "for-each-ref", "--format=%(objectname)", "refs/iamceo/merged")).toBe(tip);
    ok(t.work, "update-ref", "refs/iamceo/merged/old-20200101-0000", tip);
    ok(t.work, "update-ref", "refs/iamceo/archive/old-20200101-0000", tip);
    await t.orch.sweepWorktrees({ ignoreAge: true });
    const refs = ok(t.work, "for-each-ref", "--format=%(refname)", "refs/iamceo");
    expect(refs).not.toContain("merged/old");
    expect(refs).toContain("archive/old");
    expect(refs.split("\n").filter(ref => ref.includes("/merged/")).length).toBe(1);
  });

  test("보관 ref 가 있는 채 지우다 꺼져도 살아 있는 팀장은 다시 깨어난다", async () => {
    const t = await world(), { member, wt } = await t.add("결제 연동", "pay");
    await sleep(t, member);
    ok(t.work, "update-ref", "refs/iamceo/archive/pay-20260101-0000", head(wt.path));
    t.store.patchWorktree(wt.id, { state: "removing", archiveRef: "refs/iamceo/archive/pay-20260101-0000" });
    rmSync(wt.path, { recursive: true, force: true });
    ok(t.work, "worktree", "remove", "--force", "--force", wt.path);
    await t.orch.worktrees.recoverOnStartup();
    expect(t.store.getWorktree(wt.id)!.state).toBe("removed");
    await t.orch.assign(t.project.id, "pay", { text: "이어서" }, t.lead);
    await until(() => t.store.getWorktree(wt.id)!.state === "active", "다시 만들기");
    expect(t.store.getWorktree(wt.id)!.archiveRef).toBeNull();
  });

  test("디스크가 모자라면 잠든 팀장의 합치지 않은 폴더에서 빌드 결과만 비운다", async () => {
    const t = await world({ files: { ".gitignore": "node_modules/\ntarget/\n" } }), { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    ok(wt.path, "config", "core.excludesFile", "/dev/null");
    write(wt.path, { "node_modules/a/i.js": "1\n", "target/o.bin": "1\n" });
    commit(wt.path, { "lib/target/keep.txt": "추적\n" }, "추적하는 target");
    await sleep(t, member);
    await t.orch.worktrees.onDiskLow();
    expect(existsSync(wt.path)).toBe(true);
    expect(existsSync(join(wt.path, "node_modules"))).toBe(false);
    expect(existsSync(join(wt.path, "target"))).toBe(false);
    expect(existsSync(join(wt.path, "lib/target/keep.txt"))).toBe(true);
    expect(readFileSync(join(wt.path, "pay.ts"), "utf8")).toBe("1\n");
  });
});

describe("이미 있는 팀장", () => {
  test("workspace: 세션과 작업 폴더는 그대로이고 막기만 새 폴더의 것으로 바뀐다. 두 번 불러도 하나다", async () => {
    const t = await world(), member = await shared(t), run = join(t.home, "run");
    const launch = () => (t.orch as unknown as { worktreeLaunch(m: Member, p: unknown): { guard: GitGuardConfig } | null }).worktreeLaunch(t.store.requireMember(member.id), t.project)!.guard;
    writeGitGuardConfig(run, member.id, launch());
    expect(launch().ctx).toMatchObject({ profile: "shared" });
    write(t.work, { "draft.ts": "하던 것\n" });
    const asked = await t.call(member, "workspace", {});
    expect(asked.text).toContain("draft.ts");
    expect(asked.text).toContain("ready: true");
    expect(t.store.getWorktreeForMember(member.id)).toBeNull();
    const given = await t.call(member, "workspace", { ready: true }), wt = t.store.getWorktreeForMember(member.id)!;
    expect(given.text).toContain(wt.path);
    expect(given.text).toContain(`cd ${wt.path} && `);
    expect(t.store.requireMember(member.id)).toMatchObject({ sessionId: member.sessionId, cwd: t.work });
    expect(JSON.parse(readFileSync(join(run, `${member.id}.git-guard.json`), "utf8")).ctx).toMatchObject({ profile: "own", attached: true, worktree: wt.path, branch: wt.branch });
    expect((await t.call(member, "workspace", {})).text).toContain(wt.path);
    expect(t.store.listWorktrees(t.project.id).length).toBe(1);
    // 새 세션으로 시작하면 처음부터 그 폴더다.
    expect(await codeOf((async () => t.store.patchMember(member.id, { cwd: join(t.work, "sub") }))())).toBe("worktree_cwd_locked");
    expect(t.store.patchMember(member.id, { cwd: wt.path }).cwd).toBe(wt.path);
    expect((await t.call(member, "workspace", {})).isError).toBe(true);
  });

  test("Codex 는 다시 열린 뒤 잇는다. 폴더를 주지 못하면 프로젝트 폴더에서 이어서 일하라고 답한다", async () => {
    const t = await world();
    // 샌드박스 없이 돌면 다시 열 것이 없다. 하던 턴에서 바로 잇는다.
    const free = await shared(t, "검색 개선", "free", "codex");
    expect((await t.call(free, "workspace", {})).text).not.toContain("이번 턴은 여기서 끝낸다");
    t.store.patchSettings({ permissionMode: "default" });
    const codex = await shared(t, "결제 연동", "pay", "codex");
    await t.orch.assign(t.project.id, codex.handle, { text: "결제 화면을 고친다" }, t.lead);
    await until(() => t.runner.isBusy(codex.id), "지시를 받음");
    expect((await t.call(codex, "workspace", {})).text).toContain("이번 턴은 여기서 끝낸다");
    // 진행 글만 남기고 턴을 끝내도 그 폴더에서 이어서 하라고 깨운다.
    await t.call(codex, "post", { kind: "진행", title: "작업 폴더를 받았습니다", body: "" });
    await t.endTurn(codex);
    const path = t.store.getWorktreeForMember(codex.id)!.path;
    await until(() => t.notes(codex).some(n => n.wake === 1 && n.text.includes(`이제 ${path} 에서 이어서 끝까지 하고`)), "이어서 하라는 글");
    // 이어받은 턴은 일을 하는 턴이다: 진행 글만 남기고 끝내면 결과를 한 번 묻는다.
    await until(() => t.runner.isBusy(codex.id), "이어서 일함");
    await t.call(codex, "post", { kind: "진행", title: "작업 폴더에서 이어서 고칩니다", body: "" });
    await t.endTurn(codex);
    await until(() => t.notes(codex).filter(n => n.text.includes("보고 보완")).length === 2, "결과를 묻는 글");
    expect(t.notes(codex).at(-1)!.text).toContain("기존 업무를 다시 실행하지 마세요");
    const lines = { ...WORKTREE_LINES };
    closers.push(() => Object.assign(WORKTREE_LINES, lines));
    Object.assign(WORKTREE_LINES, { project: 1 });
    const other = await shared(t), said = await t.call(other, "workspace", {});
    expect(said.isError).toBeFalsy();
    expect(said.text).toContain("프로젝트 폴더에서 이어서 일한다");
    expect(t.store.getWorktreeForMember(other.id)).toBeNull();
  });

  test("폴더를 받은 턴에 대표에게 물었으면 답이 올 때까지 깨우지 않는다", async () => {
    const t = await world();
    t.store.patchSettings({ permissionMode: "default" });
    const codex = await shared(t, "결제 연동", "pay", "codex");
    await t.orch.assign(t.project.id, codex.handle, { text: "결제 화면을 고친다" }, t.lead);
    await until(() => t.runner.isBusy(codex.id), "지시를 받음");
    expect((await t.call(codex, "workspace", {})).text).toContain("이번 턴은 여기서 끝낸다");
    const asked = await t.call(codex, "ask", { title: "버튼을 어디에 둘까요?", detail: "위와 아래 가운데 고릅니다", options: [{ k: "a", label: "위" }, { k: "b", label: "아래" }] });
    expect([asked.isError ?? false, asked.text]).toEqual([false, expect.any(String)]);
    await t.endTurn(codex);
    await Bun.sleep(300);
    expect(t.notes(codex).filter(n => n.text.includes("이어서 끝까지 하고"))).toEqual([]);
  });

  test("붙인 폴더를 다시 만들지 못하면 붙잡지 않고 프로젝트 폴더에서 깨우고, 일이 남은 브랜치를 알린다", async () => {
    const t = await world(), member = await shared(t);
    await t.call(member, "workspace", {});
    const wt = t.store.getWorktreeForMember(member.id)!;
    await sleep(t, member);
    expect((await removeOf(t, wt)).removed).toBe(true);
    ok(t.work, "worktree", "add", "-q", "-b", wt.branch, wt.path);
    await t.orch.assign(t.project.id, member.handle, { text: "이어서" }, t.lead);
    await until(() => t.runner.sent.some(s => s.memberId === member.id && s.text.includes("이어서")), "깨우기");
    expect(t.notes(member).some(n => n.text.includes(wt.branch) && n.text.includes("프로젝트 폴더에서 연다"))).toBe(true);
    expect(t.orch.worktrees.sharedFor(member.id)).toBe(true);
  });

  test("붙인 뒤 취소한 요청이 있으면 묻지 않는 반영이 거절되고, 그 폴더를 '아직 반영 안 함'으로 센다", async () => {
    const t = await world();
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const member = await shared(t), id = request(t, "검색 화면", member);
    await Bun.sleep(5);
    await t.call(member, "workspace", {});
    const wt = t.store.getWorktreeForMember(member.id)!;
    commit(wt.path, { "find.ts": "1\n" }, "검색");
    await done(t, member);
    expect(unmergedWorktrees(t.store, secretaryBook(t.store).request(id)!).map(w => w.id)).toEqual([wt.id]);
    secretaryBook(t.store).setStage(id, "dropped", "그만");
    expect(await codeOf(t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: member.handle }))).toBe("merge_quote_required");
  });

  test("스스로 만든 폴더에서는 예전처럼 일할 수 있고, IAMCEO 가 만든 폴더에서는 막힌다", async () => {
    const t = await world(), { wt } = await t.add("결제 연동", "pay"), member = await shared(t), own = join(t.work, ".worktrees", "mine");
    ok(t.work, "worktree", "add", "-q", "-b", "feature/mine", own);
    const guardOf = () => (t.orch as unknown as { worktreeLaunch(m: Member, p: unknown): { guard: GitGuardConfig } | null }).worktreeLaunch(t.store.requireMember(member.id), t.project)!.guard;
    const verdicts = (config: GitGuardConfig, dir: string) => {
      return [judgeTool("Edit", { file_path: join(dir, "a.ts") }, dir, config.ctx), judgeTool("Bash", { command: "git commit -m x" }, dir, config.ctx), judgeTool("Bash", { command: "git push origin HEAD" }, dir, config.ctx)].map(v => !v || v.ok !== false);
    };
    expect(verdicts(guardOf(), own)).toEqual([true, true, true]);
    expect(verdicts(guardOf(), wt.path)).toEqual([false, false, false]);
    await t.call(member, "workspace", {});
    expect(guardOf().ctx).toMatchObject({ profile: "own", attached: true });
    expect(verdicts(guardOf(), own)).toEqual([true, true, true]);
    expect(verdicts(guardOf(), wt.path)).toEqual([false, false, false]);
  });
});

describe("합치기", () => {
  /** 묻지 않고 합치는 프로젝트의 팀장이 일 하나를 끝내 완료로 보고했다. */
  async function finished(files: Record<string, string> = { "pay.ts": "1\n" }, seed: Record<string, string> = {}) {
    const t = await world({ files: seed });
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const { member, wt } = await t.add("결제 연동", "pay"), lead = () => t.store.requireMember(t.lead.id);
    const merge = (userQuote?: string) => t.orch.teamMerge(lead(), { member: "pay", ...(userQuote ? { userQuote } : {}) });
    const refused = async (word: string, code = "merge_needs_card", quote?: string) => {
      const before = head(t.work), e = await merge(quote).catch((e: ApiError) => e) as ApiError;
      expect([e.code, e.message]).toEqual([code, expect.stringContaining(word)]);
      expect(head(t.work)).toBe(before);
    };
    const again = async () => { await t.orch.assign(t.project.id, "pay", { text: "마저" }, lead()); await until(() => t.runner.isBusy(member.id), "턴"); await done(t, member); };
    const owner = async (text: string) => { await Bun.sleep(5); const m = await t.orch.sendUserMessage(t.project.id, { text }); await Bun.sleep(5); return m; };
    if (Object.keys(files).length) { commit(wt.path, files, "결제"); await done(t, member); }
    return { ...t, member, wt, merge, refused, again, owner, pm: lead };
  }

  test("커밋을 묻기로 한 프로젝트와 '묻지 않고 합치기'를 켰다가 끈 프로젝트는 늘 묻고, 지침·프로젝트 값·첫 소식도 그렇게 말한다", async () => {
    expect(MERGE_RULES.withoutAsking).toBe(true);
    const t = await finished(), rules = () => (t.orch as unknown as { rulesFor(m: Member, p: Project): string }).rulesFor(t.pm(), t.store.requireProject(t.project.id));
    const auto = ROLE_PARTS["worktree-merge-auto"]!.trim(), card = ROLE_PARTS["worktree-merge-card"]!.trim();
    expect(rules()).toContain(auto);
    projectFlows(t.store).save(t.project.id, { commitWithoutAsking: false });
    await t.refused("", "merge_quote_required");
    expect(t.store.requireProject(t.project.id).worktrees).not.toHaveProperty("mergesWithoutAsking");
    expect([rules().includes(auto), rules().includes(card)]).toEqual([false, true]);
    projectFlows(t.store).save(t.project.id, { commitWithoutAsking: true });
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, pmMayMerge: true });
    // 서버가 그쪽으로 보므로 지침도 예전에 켠 쪽이다.
    expect([rules().includes(auto), rules().includes(ROLE_PARTS["worktree-merge-pm"]!.trim())]).toEqual([false, true]);
    await t.orch.setWorktreeMode(t.project.id, { enabled: true, pmMayMerge: false });
    await t.refused("", "merge_quote_required");
    expect(t.store.requireProject(t.project.id).worktrees).not.toHaveProperty("mergesWithoutAsking");

    const asks = await world();
    asks.store.setSecretaryMode(asks.project.id, { enabled: true });
    projectFlows(asks.store).save(asks.project.id, { commitWithoutAsking: false });
    await asks.add("결제 연동", "pay");
    expect(JSON.stringify(asks.store.listMessages(asks.project.id))).toContain("작업 폴더를 따로 써요");
    expect(JSON.stringify(asks.store.listMessages(asks.project.id))).not.toContain("묻지 않고 프로젝트에 합친");
  });

  test("묻지 않고 넣으면 한 번 알리고 되돌리는 법을 PM 에게 준다. 의존성은 묻지 않되 그 알림에 적게 한다", async () => {
    const t = await finished({ "pay.ts": "1\n" }), plain = await t.merge(), sha = head(t.work);
    expect(plain).toContain("대표에게 묻지 않고 반영했다. owner_notify");
    expect(plain).toContain(`git revert -m 1 ${sha.slice(0, 9)}`);
    expect(plain).not.toContain("의존성이 바뀌었다");
    commit(t.wt.path, { "package.json": '{"dependencies":{"pay":"1.0.0"}}\n' }, "결제 꾸러미");
    await t.again();
    expect(await t.merge()).toContain("의존성이 바뀌었다");
    // 적어 준 대로 작업본에서 되돌려 다시 넣는다. 파일이 지워지는 되돌리기는 다른 삭제처럼 카드로 묻는다.
    ok(t.wt.path, "revert", "--no-edit", "-m", "1", sha);
    await t.again();
    await t.refused("지운 파일");
  });

  test("대표의 답을 기다리는 카드나 그 팀장의 결재가 있으면 답 전에 넣지 않는다. 고칠 게 있다고 한 일은 고친 뒤에도 카드로 묻는다", async () => {
    const t = await finished();
    const asked = t.store.createDecision({ projectId: t.project.id, memberId: t.member.id, who: t.member.name, title: "버튼 색", text: "파랑으로 할까요?", options: [{ k: "a", label: "네" }, { k: "b", label: "아니요" }] } as never);
    await t.refused(`#${asked.id}`, "merge_owner_waiting");
    t.store.closeDecision(asked.id, { kind: "obsolete", reason: "", by: "시험" } as never);
    expect((await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제를 붙였어요" })).isError).toBeFalsy();
    const card = t.store.listDecisions(t.project.id).find(d => d.status === "open")!;
    await t.refused(`#${card.id}`, "merge_owner_waiting");
    await t.orch.answerDecision(card.id, { choice: "fix", note: "글자를 키워 주세요" } as never);
    commit(t.wt.path, { "pay.ts": "2\n" }, "글자");
    if (t.runner.isBusy(t.member.id)) await t.endTurn(t.member);
    await t.again();
    await t.refused("아직 좋다고 하지 않음");
    // 고친 것을 본 대표의 말이면 카드 없이도 된다.
    await t.owner("이제 좋아요, 결제는 프로젝트에 합쳐 주세요");
    expect(await t.merge("이제 좋아요, 결제는 프로젝트에 합쳐 주세요")).toContain("반영했습니다");
  });

  test("일을 시킨 말로는 삭제를 넣지 못한다. 끝난 것을 알린 뒤의 말이면 된다", async () => {
    const t = await finished({}, { "old.ts": "1\n" });
    await t.owner("옛 결제 화면은 정리해 주세요");
    ok(t.wt.path, "rm", "-q", "old.ts"); ok(t.wt.path, "commit", "-q", "-m", "정리");
    await done(t, t.member);
    await t.refused("지운 파일", "merge_needs_card", "옛 결제 화면은 정리해 주세요");
    await t.owner("지워진 것 확인했어요, 합쳐 주세요");
    expect(await t.merge("지워진 것 확인했어요, 합쳐 주세요")).toContain("반영했습니다");
  });

  test("넣었다 지운 비밀 값, 그사이 옮긴 브랜치, 닫은 팀장의 남은 폴더는 카드로 묻는다", async () => {
    const t = await finished({});
    commit(t.wt.path, { "pay.ts": `const key = "${["sk", "live", "a1B2c3D4e5F6g7H8i9J0k1L2"].join("_")}";\n` }, "열쇠");
    commit(t.wt.path, { "pay.ts": "const key = process.env.PAY;\n" }, "열쇠 뺌");
    await done(t, t.member);
    await t.refused("중간 커밋에 비밀 값");
    expect((await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제를 붙였어요" })).isError).toBeFalsy();
    expect(JSON.stringify(t.store.listDecisions(t.project.id))).toContain("합칠 커밋에 민감한 정보로 보이는 값이 있습니다");

    const moved = await finished();
    ok(moved.work, "checkout", "-q", "-b", "next");
    await moved.refused("다른 브랜치로 옮겨 감");

    const kept = await finished();
    kept.store.patchWorktree(kept.wt.id, { state: "kept" });
    const e = await kept.orch.teamMerge(kept.pm(), { worktree: kept.wt.id }).catch((e: ApiError) => e) as ApiError;
    expect([e.code, e.message]).toEqual(["merge_needs_card", expect.stringContaining("닫은 팀장")]);
  });

  test("하위 모듈, 5천 줄을 넘는 변경, 넣었다 지운 큰 파일, 글이 아닌 파일에 든 비밀 값도 카드로 묻고, 카드에 그렇다고 적는다", async () => {
    const t = await finished({}), key = ["sk", "live", "a1B2c3D4e5F6g7H8i9J0k1L2"].join("_");
    const body = async () => {
      const said = await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제를 붙였어요" });
      expect(said.isError).toBeFalsy();
      const card = t.store.listDecisions(t.project.id).find(d => d.status === "open")!;
      await t.orch.answerDecision(card.id, { choice: "fix", note: "다시" } as never);
      if (t.runner.isBusy(t.member.id)) await t.endTurn(t.member);
      return card.detail;
    };
    const again = async (make: () => void) => { ok(t.wt.path, "reset", "-q", "--hard", "main"); make(); await t.again(); };
    await again(() => { ok(t.wt.path, "update-index", "--add", "--cacheinfo", `160000,${head(t.work)},vendor/lib`); mkdirSync(join(t.wt.path, "vendor/lib"), { recursive: true }); ok(t.wt.path, "commit", "-q", "-m", "모듈"); });
    await t.refused("하위 모듈이 가리키는 커밋이 바뀜");
    expect(await body()).toContain("서브모듈이 다른 커밋을 가리키게 됩니다");
    await again(() => { commit(t.wt.path, { "big.ts": "1\n".repeat(5_001), "bun.lock": "1\n".repeat(100) }, "많음"); });
    await t.refused("5,000줄을 넘음");
    expect(await body()).toContain("바뀐 줄이 5,001줄로 많습니다");
    await again(() => { commit(t.wt.path, { "movie.mp4": new Uint8Array(5 * 1024 * 1024 + 1).fill(7) }, "영상"); ok(t.wt.path, "rm", "-q", "movie.mp4"); commit(t.wt.path, { "m.ts": "1\n" }, "뺌"); });
    await t.refused("5MB가 넘는 파일");
    expect(await body()).toContain("앞선 커밋에 5MB가 넘는 파일이 있습니다");
    await again(() => { commit(t.wt.path, { "k.bin": `\0\0${key}\n` }, "묶음"); });
    await t.refused("비밀 값으로 보이는 글");
    expect(await body()).toContain("합칠 커밋에 민감한 정보로 보이는 값이 있습니다");
  });

  test("다른 팀장의 아직 합치지 않은 커밋을 받아 왔으면 묻는다. 그것이 본판에 들어간 뒤에는 묻지 않는다. 같은 파일의 다른 곳을 고친 두 팀장의 일은 둘 다 남는다", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `줄 ${i}`), page = (at: number, word: string) => rows.map((row, i) => i === at ? word : row).join("\n") + "\n";
    const t = await finished({}, { "page.txt": rows.join("\n") + "\n" }), two = await t.add("검색 화면", "find");
    commit(two.wt.path, { "page.txt": page(2, "검색") }, "검색 하는 중");
    ok(t.wt.path, "merge", "-q", "--no-edit", two.wt.branch);
    commit(t.wt.path, { "page.txt": page(2, "검색").replace("줄 27\n", "결제\n") }, "결제");
    await done(t, t.member);
    await t.refused("다른 팀장의 커밋이 섞여 있음");
    await done(t, two.member);
    // 검색의 것도 결제가 받아 갔으므로 묻는다. 끝난 것을 본 대표의 말로 넣는다.
    await t.owner("검색은 프로젝트에 합쳐 주세요");
    expect(await t.orch.teamMerge(t.pm(), { member: "find", userQuote: "검색은 프로젝트에 합쳐 주세요" })).toContain("반영했습니다");
    expect(await t.merge()).toContain("대표에게 묻지 않고 반영했다");
    const text = readFileSync(join(t.work, "page.txt"), "utf8");
    expect([text.includes("검색\n"), text.includes("결제\n")]).toEqual([true, true]);
  });

  test("본판과 원격이 갈라졌으면 뒤처진 때처럼 묻고 카드에 적는다", async () => {
    const t = await finished({}), far = remote(t.work);
    commit(t.work, { "mine.ts": "1\n" }, "대표의 커밋");
    commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, t.member);
    far.push({ "remote.ts": "1\n" }, "원격");
    await t.refused("갈라져 있음");
    expect((await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제를 붙였어요" })).isError).toBeFalsy();
    expect(t.store.listDecisions(t.project.id).find(d => d.status === "open")!.detail).toContain("서로 없는 커밋이 있습니다");
  });

  test("완료 보고 뒤 대표가 코드에 의견을 달았으면 고쳐서 다시 완료로 보고할 때까지, 다른 브랜치에 서 있으면 돌아올 때까지 넣지 않는다", async () => {
    const t = await finished();
    await Bun.sleep(5);
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", title: "", body: "이름을 바꿔 주세요" });
    saveReview(t.store.db, said.id, t.project.id, { source: t.wt.id, scope: "all", key: "all.x", items: [] });
    await t.refused("코드에 의견을 달았음");
    await Bun.sleep(5);
    commit(t.wt.path, { "pay.ts": "2\n" }, "이름");
    await t.again();
    ok(t.wt.path, "checkout", "-q", "-b", "side");
    await t.refused("side", "merge_head_moved");
    ok(t.wt.path, "checkout", "-q", t.wt.branch);
    expect(await t.merge()).toContain("반영했습니다");
  });

  test("대표가 고치던 파일은 merge.autostash 를 켠 저장소에서도 건드리지 않는다. 겹치지 않으면 저장 안 된 채로 두고 합친다", async () => {
    const t = await finished({ "README.md": "# 결제\n" }), readme = () => readFileSync(join(t.work, "README.md"), "utf8");
    ok(t.work, "config", "merge.autostash", "true");
    write(t.work, { "README.md": "# 고치던 중\n" });
    await t.refused("README.md", "merge_local_changes");
    expect([readme(), ok(t.work, "stash", "list"), ok(t.work, "status", "--porcelain", "--untracked-files=no")]).toEqual(["# 고치던 중\n", "", "M README.md"]);
    ok(t.work, "checkout", "-q", "README.md");
    write(t.work, { ".gitignore": ".env\nnode_modules/\n*.log\n" });
    expect(await t.merge()).toContain("반영했습니다");
    expect([readme(), readFileSync(join(t.work, ".gitignore"), "utf8")]).toEqual(["# 결제\n", ".env\nnode_modules/\n*.log\n"]);
  });

  test("대표의 답을 기다리느라 막힌 반영은 답이 끝나면 PM 을 한 번 깨운다", async () => {
    const t = await finished(), woken = () => t.notes(t.lead).filter(n => n.text.includes("막혔던 반영을") && n.wake).length;
    const asked = t.store.createDecision({ projectId: t.project.id, memberId: t.member.id, who: t.member.name, title: "다음 일", text: "다음은 환불을 할까요?", options: [{ k: "a", label: "네" }, { k: "b", label: "아니요" }] } as never);
    await t.refused(`#${asked.id}`, "merge_owner_waiting");
    await t.orch.sweepWorktrees({ ignoreAge: true });
    expect(woken()).toBe(0);
    t.store.closeDecision(asked.id, { kind: "obsolete", reason: "", by: "시험" } as never);
    await t.orch.sweepWorktrees({ ignoreAge: true });
    await t.orch.sweepWorktrees({ ignoreAge: true });
    expect(woken()).toBe(1);
  });

  test("저장 안 된 변경과 충돌은 묻지 않는 길에서도 그대로 막고, 본판은 앞 그대로다", async () => {
    const t = await finished({ "README.md": "# 결제\n" });
    write(t.wt.path, { "rest.ts": "하던 것\n" });
    await t.refused("", "merge_dirty");
    rmSync(join(t.wt.path, "rest.ts"));
    const before = commit(t.work, { "README.md": "# 다른 고침\n" }, "본판 고침");
    // 충돌은 오류가 아니라 그 팀장에게 풀게 하라는 답이다. 반영한 것처럼 알리라고 하지 않는다.
    const conflict = await t.merge();
    expect(conflict).toContain("README.md");
    expect(conflict).not.toContain("반영했다");
    expect(t.store.getWorktree(t.wt.id)!.mergedAt).toBeNull();
    expect(head(t.work)).toBe(before);
    expect(ok(t.work, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  test("묻지 않는 반영은 끝난 안전한 일만 들어간다. 완료 뒤 새 커밋·삭제·DB 는 카드, 뒤처진 본판은 PR 이나 카드다", async () => {
    const t = await world({ files: { "old.ts": "1\n" } }), merge = () => t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay" });
    const { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    // 커밋을 묻기로 한 프로젝트(지금은 비서 모드를 끈 프로젝트)는 반영도 묻는다.
    expect(await codeOf(merge())).toBe("merge_quote_required");
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    commit(wt.path, { "pay.ts": "2\n" }, "완료 뒤");
    const late = await merge().catch((e: ApiError) => e);
    expect(late).toMatchObject({ code: "merge_needs_card" });
    await t.orch.assign(t.project.id, "pay", { text: "마저" }, t.lead);
    await until(() => t.runner.isBusy(member.id), "턴");
    await done(t, member);
    expect(await merge()).toContain("반영했습니다");
    ok(wt.path, "rm", "-q", "old.ts");
    commit(wt.path, { "migrations/001.sql": "create table a(id int);\n" }, "표");
    await t.orch.assign(t.project.id, "pay", { text: "표" }, t.lead);
    await until(() => t.runner.isBusy(member.id), "턴");
    await done(t, member);
    const risky = await merge().catch((e: ApiError) => e) as ApiError;
    expect(risky.code).toBe("merge_needs_card");
    expect(risky.message).toContain("지운 파일");
    expect(risky.message).toContain("DB 구조");
    const far = remote(t.work);
    far.push({ "remote.ts": "1\n" }, "원격");
    expect(await codeOf(merge())).toBe("merge_base_behind");
  });

  test("뒤처진 본판의 큰 일도 카드로 넣을 수 있다. 원격의 커밋은 남의 것으로 세고 함께 들어온다고 적는다", async () => {
    const t = await world(), far = remote(t.work);
    far.push(Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`far/${i}.txt`, `${i}\n`])), "원격의 큰 변경");
    const { member, wt } = await t.add("결제 연동", "pay");
    for (let i = 0; i < 101; i++) ok(wt.path, "commit", "-q", "--allow-empty", "-m", `커밋 ${i}`);
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    if (t.runner.isBusy(member.id)) await t.endTurn(member);
    const said = await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제를 붙였어요" });
    expect(said.isError).toBeFalsy();
    const card = t.store.listDecisions(t.project.id).find(d => d.status === "open")!, body = JSON.stringify(card);
    expect(body).toContain("바뀐 파일 1개, 커밋 102개");
    expect(body).toContain("변경이 많습니다");
    expect(body).toContain("먼저 올라가 있던 다른 변경 1개도");
    await t.orch.answerDecision(card.id, { choice: "merge" } as never);
    await until(() => git(t.work, "merge-base", "--is-ancestor", head(wt.path), "HEAD").code === 0 || t.store.getWorktree(wt.id)!.mergedAt !== null, "반영");
    expect(existsSync(join(t.work, "far", "300.txt"))).toBe(true);
  });

  test("본판이 다른 브랜치로 옮겨 갔으면 기준이 그 안에 있을 때만 따라가고, 아니면 카드가 어디에 넣는지 밝힌다", async () => {
    const t = await world({ pmMayMerge: true }), { member, wt } = await t.add("결제 연동", "pay");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    if (t.runner.isBusy(member.id)) await t.endTurn(member);
    ok(t.work, "checkout", "-q", "-b", "next");
    expect(await t.orch.teamMerge(t.lead, { member: "pay" })).toContain("next ←");
    commit(wt.path, { "pay.ts": "2\n" }, "결제 둘");
    ok(t.work, "checkout", "-q", "-b", "side", "main");
    commit(t.work, { "side.ts": "1\n" }, "다른 줄기");
    expect(await codeOf(t.orch.teamMerge(t.lead, { member: "pay" }))).toBe("merge_base_not_checked_out");
    expect((await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제 둘" })).isError).toBeFalsy();
    const card = t.store.listDecisions(t.project.id).find(d => d.status === "open")!;
    expect(JSON.stringify(card)).toContain("프로젝트 폴더는 지금 side에 있습니다");
    expect(t.store.getWorktree(wt.id)!.baseRef).toBe("next");
    await t.orch.answerDecision(card.id, { choice: "merge" } as never);
    await until(() => t.store.getWorktree(wt.id)!.baseRef === "side", "반영");
    expect(readFileSync(join(t.work, "pay.ts"), "utf8")).toBe("2\n");
  });

  test("끝난 일이 남은 채 PM 의 턴이 끝나면 완료한 커밋마다 한 번 묻고, 막혔던 까닭이 풀리면 한 번 더 묻는다", async () => {
    const t = await world();
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const { member, wt } = await t.add("결제 연동", "pay"), asked = (word: string) => t.notes(t.lead).filter(n => n.text.includes(word) && n.wake).length;
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    // 완료 보고로 깬 PM 의 턴.
    await until(() => t.runner.isBusy(t.lead.id), "PM 턴");
    write(t.work, { "pay.ts": "본판에서 고치던 것\n" });
    expect(await codeOf(t.orch.teamMerge(t.store.requireMember(t.lead.id), { member: "pay" }))).toBe("merge_local_changes");
    await t.endTurn(t.lead);
    expect(asked("끝난 일이 아직 본판에 없다")).toBe(0);
    await t.orch.sweepWorktrees({ ignoreAge: true });
    expect(asked("막혔던 반영을")).toBe(0);
    rmSync(join(t.work, "pay.ts"));
    await t.orch.sweepWorktrees({ ignoreAge: true });
    expect(asked("막혔던 반영을")).toBe(1);
    await t.orch.sweepWorktrees({ ignoreAge: true });
    expect(asked("막혔던 반영을")).toBe(1);
  });

  test("완료했는데 PM 이 아무것도 하지 않고 턴을 끝내면 한 번 묻는다. 끝맺지 않은 채 잠들면 깨우지 않는 글을 남긴다", async () => {
    const t = await world();
    t.store.setSecretaryMode(t.project.id, { enabled: true });
    const { member, wt } = await t.add("결제 연동", "pay"), other = await t.add("검색", "find");
    commit(wt.path, { "pay.ts": "1\n" }, "결제");
    await done(t, member);
    await until(() => t.runner.isBusy(t.lead.id), "PM 턴");
    // 턴이 끝나면 묻는 글이 바로 다음 턴을 연다.
    t.runner.end(t.lead.id);
    const asks = () => t.notes(t.lead).filter(n => n.text.includes("끝난 일이 아직 본판에 없다"));
    await until(() => asks().length === 1, "묻기");
    expect(asks()[0]!.text).toContain("결제 연동");
    await until(() => t.runner.isBusy(t.lead.id), "PM 둘째 턴");
    await t.endTurn(t.lead);
    expect(asks().length).toBe(1);
    write(other.wt.path, { "find.ts": "하던 것\n" });
    if (t.runner.isBusy(other.member.id)) await t.endTurn(other.member);
    await t.orch.sleepMember(other.member.id, { force: true });
    await until(() => t.notes(t.lead).some(n => n.text.includes("끝맺지 않은 일을") && !n.wake), "남은 일 알림");
  });
});
