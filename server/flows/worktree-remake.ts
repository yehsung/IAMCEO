// 0.4.0: 치운 폴더를 다시 만들다 서버가 꺼지거나 git 이 시간 초과로 멈춘 자리. 그대로 두면 같은 `git worktree add` 가 부를 때마다 '이미 있음'으로 끝나
// 그 팀장을 다시 열 수 없다. 여기서 남은 것이 무엇인지 가리고, 덜 풀린 것만 치운다. 부르는 쪽(flows/worktree.ts)이 잠금을 잡고 쓰기 서버인지 본 뒤에 부른다.
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { Project, WorktreeRecord } from "../../shared/types.ts";
import { WT_TIMEOUTS, adminDir, branchExists, gitEnv, headBranch, listGitWorktrees, lockOwner, moveToTrash, realish, worktreePresence, type WorktreeGit } from "../worktrees.ts";

/**
 * none: 아무것도 없다. ready: 이 기록이 만든 폴더이고 파일이 다 풀렸다(준비만 남았다). half: 이 기록이 만들다 만 것이고 사람이 만든 파일이 없다.
 * busy: 앞 서버가 부른 git 이 아직 만드는 중이다. foreign: 이 기록의 것이 아니거나 모르는 파일이 있다. unknown: 읽지 못했다. 뒤의 둘은 손대지 않는다.
 */
export type Leftover = "none" | "ready" | "half" | "busy" | "foreign" | "unknown";

/** git 은 `worktree add` 에서 파일을 모두 푼 뒤에 index 를 쓴다. 없으면 만들다 만 폴더다. */
export function neverCheckedOut(wtPath: string): boolean { const admin = adminDir(wtPath); return !!admin && existsSync(admin) && !existsSync(join(admin, "index")); }

export async function leftoverOf(git: WorktreeGit, project: Pick<Project, "cwd">, wt: Pick<WorktreeRecord, "id" | "path" | "branch" | "baseRef">): Promise<Leftover> {
  const entries = await listGitWorktrees(git, project.cwd, WT_TIMEOUTS.read);
  if (!entries) return "unknown";
  const self = entries.find(entry => realish(entry.path) === realish(wt.path)), presence = worktreePresence(wt.path);
  if (!self) return presence === "gone" ? "none" : "foreign";
  if (lockOwner(self.lockReason) !== wt.id) return "foreign";
  const making = await stillAdding(git, project.cwd, wt.path);
  if (making !== false) return making ? "busy" : "unknown";
  if (presence === "gone") return "half";
  const admin = presence === "linked" ? adminDir(wt.path) : null;
  if (admin && existsSync(join(admin, "index")) && !existsSync(join(admin, "index.lock"))) return headBranch(wt.path) === wt.branch ? "ready" : "foreign";
  return await onlyTracked(git, project.cwd, wt) ? "half" : "foreign";
}

/** 만들다 만 것(half)을 치운다: 폴더는 휴지 자리로, 그 경로의 git 기록은 지운다. 옮긴 휴지 자리 항목(없으면 빈 목록), 실패하면 null. */
export async function clearHalf(git: WorktreeGit, project: Pick<Project, "cwd">, wt: Pick<WorktreeRecord, "id" | "dir" | "path">, now: number): Promise<string[] | null> {
  const trashed: string[] = [];
  if (worktreePresence(wt.path) !== "gone") {
    const moved = moveToTrash(project.cwd, wt.path, `${wt.dir}-${wt.id}`, now);
    if (!moved) return null;
    trashed.push(moved);
  }
  await git.run(project.cwd, ["worktree", "unlock", wt.path], { read: false });
  const removed = await git.run(project.cwd, ["worktree", "remove", "--force", wt.path], { read: false, timeoutMs: WT_TIMEOUTS.add });
  if (removed.code !== 0) git.note("worktree remove (half made)", removed);
  return trashed;
}

/** 그 경로를 만드는 git 이 아직 도는가(서버만 꺼지면 git 은 마저 돈다). ps 를 못 읽으면 null. */
async function stillAdding(git: WorktreeGit, projectCwd: string, path: string): Promise<boolean | null> {
  const seen = await git.spawn(["/bin/ps", "-axww", "-o", "command="], { timeoutMs: WT_TIMEOUTS.quick, env: gitEnv(git.env, true) });
  if (seen.code !== 0 || !seen.stdout) return null;
  return seen.stdout.split("\n").some(line => line.includes(` -C ${projectCwd} `) && /\sworktree add\s/.test(line) && line.includes(` ${path}`));
}

/** 폴더에 있는 파일이 모두 그 브랜치가 추적하는 이름인가(사람이 만든 파일이 없다). 못 읽으면 거짓. */
async function onlyTracked(git: WorktreeGit, projectCwd: string, wt: Pick<WorktreeRecord, "path" | "branch" | "baseRef">): Promise<boolean> {
  const left = new Set<string>();
  try {
    const walk = (dir: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name), rel = relative(wt.path, path);
      if (rel === ".git") continue;
      if (entry.isDirectory()) walk(path); else left.add(rel.normalize("NFC"));
    } };
    walk(wt.path);
  } catch { return false; }
  if (!left.size) return true;
  const ref = await branchExists(git, projectCwd, wt.branch) ? wt.branch : wt.baseRef;
  const tracked = await git.run(projectCwd, ["ls-tree", "-r", "--name-only", "--full-tree", "-z", `refs/heads/${ref}`], { timeoutMs: WT_TIMEOUTS.mergeTree, keep: name => { left.delete(name.normalize("NFC")); return false; } });
  return tracked.code === 0 && !left.size;
}
