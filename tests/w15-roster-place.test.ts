// 0.2.13(isolation-git-2 c): 총괄의 roster 가 '누가 어느 폴더·브랜치에서 일하는지' 싣는다.
// cwd 는 프로젝트 폴더와 다를 때만, branch 는 git 작업본일 때만. git 명령은 부르지 않고 HEAD 파일만 읽는다(server/git-branch.ts).
// 시험의 git 작업본은 git 이 디스크에 남기는 모양(.git 폴더, linked worktree 의 `.git` 파일, HEAD)을 손으로 만든 것이다.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { gitBranch } from "../server/git-branch.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { Store } from "../server/store.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const cleanups: (() => void | Promise<void>)[] = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

/** git 이 남기는 모양의 작업본들. app 은 보통 저장소, app-w2·app-w3 는 app 의 linked worktree(상대·절대 gitdir). */
function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-roster-git-")));
  const app = join(root, "app");
  mkdirSync(join(app, ".git", "worktrees", "app-w2"), { recursive: true });
  mkdirSync(join(app, ".git", "worktrees", "app-w3"), { recursive: true });
  mkdirSync(join(app, "packages", "web"), { recursive: true });
  writeFileSync(join(app, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(app, ".git", "worktrees", "app-w2", "HEAD"), "ref: refs/heads/feature/pay\n");
  writeFileSync(join(app, ".git", "worktrees", "app-w3", "HEAD"), `${SHA}\n`);
  const w2 = join(root, "app-w2"), w3 = join(root, "app-w3"), notes = join(root, "notes");
  for (const dir of [w2, w3, notes]) mkdirSync(dir);
  writeFileSync(join(w2, ".git"), "gitdir: ../app/.git/worktrees/app-w2\n");
  writeFileSync(join(w3, ".git"), `gitdir: ${join(app, ".git", "worktrees", "app-w3")}\n`);
  return { root, app, w2, w3, notes };
}

describe("git 브랜치 읽기", () => {
  test("보통 저장소·하위 폴더·linked worktree·떼어진 HEAD 를 git 과 같은 이름으로 읽는다", () => {
    const w = workspace();
    expect(gitBranch(w.app)).toBe("main");
    expect(gitBranch(join(w.app, "packages", "web"))).toBe("main");
    expect(gitBranch(w.w2)).toBe("feature/pay");
    expect(gitBranch(w.w3)).toBe(SHA.slice(0, 7));
    expect(gitBranch(w.notes)).toBeNull();
    // 없는 폴더(지워진 팀장 폴더)도 던지지 않는다.
    expect(gitBranch(join(w.root, "gone", "deeper"))).toBeNull();
  });

  test("읽지 못하거나 알 수 없는 HEAD 는 null 이다(reftable 자리표시·깨진 글·읽기 권한 없음·가리키는 곳 없음)", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-roster-git-bad-")));
    const repo = (name: string, head: string | null, dotGitFile?: string) => {
      const dir = join(root, name);
      if (dotGitFile !== undefined) { mkdirSync(dir); writeFileSync(join(dir, ".git"), dotGitFile); return dir; }
      mkdirSync(join(dir, ".git"), { recursive: true });
      if (head !== null) writeFileSync(join(dir, ".git", "HEAD"), head);
      return dir;
    };
    expect(gitBranch(repo("reftable", "ref: refs/heads/.invalid\n"))).toBeNull();
    expect(gitBranch(repo("garbage", "어디에도 없는 글\n"))).toBeNull();
    expect(gitBranch(repo("remote-ref", "ref: refs/remotes/origin/main\n"))).toBeNull();
    expect(gitBranch(repo("no-head", null))).toBeNull();
    expect(gitBranch(repo("broken-pointer", null, "gitdir: ../nowhere/.git\n"))).toBeNull();
    expect(gitBranch(repo("empty-pointer", null, "이건 gitdir 줄이 아니다\n"))).toBeNull();
    const locked = repo("locked", "ref: refs/heads/main\n");
    chmodSync(join(locked, ".git", "HEAD"), 0o000);
    cleanups.push(() => chmodSync(join(locked, ".git", "HEAD"), 0o644));
    expect(gitBranch(locked)).toBeNull();
    // 검토 뒤: FIFO 로 바꿔 둔 HEAD 에서 서버가 멈추지 않는다(막히지 않게 열고 일반 파일만 읽는다).
    const fifo = repo("fifo", null);
    expect(Bun.spawnSync(["mkfifo", join(fifo, ".git", "HEAD")]).exitCode).toBe(0);
    const started = Date.now();
    expect(gitBranch(fifo)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
    // `.git` 이 FIFO 여도 같다.
    const pipeDir = join(root, "pipe-dotgit"); mkdirSync(pipeDir);
    expect(Bun.spawnSync(["mkfifo", join(pipeDir, ".git")]).exitCode).toBe(0);
    expect(gitBranch(pipeDir)).toBeNull();
  });

  test("같은 폴더는 몇 초 동안 다시 읽지 않고, 지나면 바뀐 브랜치를 읽는다", () => {
    const w = workspace();
    const t0 = 1_000_000;
    expect(gitBranch(w.app, t0)).toBe("main");
    writeFileSync(join(w.app, ".git", "HEAD"), "ref: refs/heads/release\n");
    expect(gitBranch(w.app, t0 + 1_000)).toBe("main");
    expect(gitBranch(w.app, t0 + 6_000)).toBe("release");
  });
});

describe("roster 의 cwd·branch", () => {
  async function setup(projectDir: string) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-roster-home-")));
    const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
    updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"] }, env);
    const config = loadConfig(env);
    const store = new Store(openDb(config.dbPath), new Bus());
    const orch = new Orchestrator({ config, store, runners: new Map(), notifier: () => {} });
    cleanups.push(async () => { await orch.shutdown(); store.db.close(); });
    const project = store.createProject({ name: "결제", cwd: projectDir });
    const lead = store.createMember({ projectId: project.id, handle: "lead", name: "총괄", kind: "conductor" });
    return { store, orch, project, lead };
  }

  test("프로젝트 폴더의 팀장은 branch 만, 다른 폴더·worktree 의 팀장은 cwd 와 branch, git 이 아닌 폴더는 cwd 만", async () => {
    const w = workspace();
    const { store, orch, project, lead } = await setup(w.app);
    store.createMember({ projectId: project.id, handle: "pay", name: "결제 연동", kind: "worker", cwd: w.w2 });
    store.createMember({ projectId: project.id, handle: "web", name: "화면", kind: "worker", cwd: join(w.app, "packages", "web") });
    store.createMember({ projectId: project.id, handle: "fix", name: "긴급 수정", kind: "worker", cwd: w.w3 });
    store.createMember({ projectId: project.id, handle: "docs", name: "문서", kind: "worker", cwd: w.notes });
    store.createMember({ projectId: project.id, handle: "gone", name: "지운 폴더", kind: "worker", cwd: join(w.root, "gone") });
    const roster = new Map(orch.roster(project.id).map(entry => [entry.handle, entry]));
    expect(roster.get("lead")).toMatchObject({ kind: "conductor", branch: "main" });
    expect(roster.get("lead")).not.toHaveProperty("cwd");
    expect(roster.get("pay")).toMatchObject({ cwd: w.w2, branch: "feature/pay" });
    expect(roster.get("web")).toMatchObject({ cwd: join(w.app, "packages", "web"), branch: "main" });
    expect(roster.get("fix")).toMatchObject({ cwd: w.w3, branch: SHA.slice(0, 7) });
    expect(roster.get("docs")).toMatchObject({ cwd: w.notes });
    expect(roster.get("docs")).not.toHaveProperty("branch");
    expect(roster.get("gone")).toMatchObject({ cwd: join(w.root, "gone") });
    expect(roster.get("gone")).not.toHaveProperty("branch");
    // 예전 칸은 그대로다(칸을 더하기만 한다).
    expect(Object.keys(roster.get("pay")!)).toEqual(expect.arrayContaining(["handle", "name", "role", "kind", "status", "now", "next", "queued", "openDecisions",
      "contextPct", "subagents", "parallel", "updatedAt", "model", "effort", "subagentModel", "subagentEffort"]));

    // 총괄이 부르는 MCP 도구도 같은 칸을 싣는다.
    const result = await handleAgentTool(orch, lead, "roster", {});
    expect(result.isError).toBeUndefined();
    const listed = JSON.parse(result.text) as { handle: string; cwd?: string; branch?: string }[];
    expect(listed.find(entry => entry.handle === "pay")).toMatchObject({ cwd: w.w2, branch: "feature/pay" });
    expect(listed.find(entry => entry.handle === "lead")).not.toHaveProperty("cwd");
  });

  test("git 이 아닌 프로젝트는 예전 명부와 같다(cwd·branch 칸이 없다)", async () => {
    const w = workspace();
    const { orch, project } = await setup(w.notes);
    const roster = orch.roster(project.id);
    expect(roster).toHaveLength(1);
    expect(roster[0]).not.toHaveProperty("cwd");
    expect(roster[0]).not.toHaveProperty("branch");
  });
});
