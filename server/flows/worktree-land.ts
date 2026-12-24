// 0.4.0: 작업본의 일이 본판에 이미 들어갔는가('반영됨')와, 폴더를 치울 때 잃을 것이 없게 남기는 일(끝 커밋의 ref, 본판에 없는 무시 파일).
// git 은 WorktreeGit 으로만 부른다. 쓰는 함수는 모두 부르는 쪽(flows/worktree.ts)이 프로젝트 잠금을 잡고 쓰기 서버인지 본 뒤에 부른다.
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { copyFile, readFile, utimes } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { Project, WorktreeRecord } from "../../shared/types.ts";
import type { Store } from "../store.ts";
import { WT_TIMEOUTS, isAncestor, isInside, outPath, realish, revParse, upstreamRef, type WorktreeGit } from "../worktrees.ts";

/** 치우기 전에 산출물 자리로 옮겨 둘 무시 파일의 합. 넘으면 그 폴더는 치우지 않는다. */
export const LEFT_MAX_BYTES = 200 * 1024 * 1024;
/** 합쳐진 끝을 남긴 ref 를 지우는 나이. refs/iamceo/archive/ 는 대표가 보관한 합치지 않은 일이라 지우지 않는다. */
export const MERGED_REF_DAYS = 90;
const LEFT_DIR = "left";

/** ancestor: 끝이 기준 브랜치나 그 원격에 들어 있다. content: 합쳐도 바뀔 것이 없다(squash). pr: 서버가 지켜본 PR 이 합쳐졌고 그 뒤 새 커밋이 없다. */
export type Landed = "ancestor" | "content" | "pr";

/** 기준 브랜치와 그 원격(받아 둔 것만). */
export async function baseTargets(git: WorktreeGit, cwd: string, base: string): Promise<string[]> {
  const up = await upstreamRef(git, cwd, base);
  return [`refs/heads/${base}`, ...(up ? [up] : [])];
}

/** 이 작업본 브랜치의 끝이 이미 반영됐는가. 아니면 null, 읽지 못했으면 "unknown". write 가 거짓이면 객체를 만드는 content 는 보지 않는다. */
export async function landedAs(git: WorktreeGit, store: Pick<Store, "db">, project: Pick<Project, "id" | "cwd">, wt: Pick<WorktreeRecord, "id" | "branch" | "baseRef">, write: boolean): Promise<Landed | null | "unknown"> {
  const branch = `refs/heads/${wt.branch}`, tip = await revParse(git, project.cwd, branch, WT_TIMEOUTS.read);
  if (!tip) return "unknown";
  const targets = await baseTargets(git, project.cwd, wt.baseRef);
  let read = false;
  for (const target of targets) {
    const inside = await isAncestor(git, project.cwd, tip, target);
    if (inside) return "ancestor";
    if (inside === false) read = true;
  }
  if (!read) return "unknown";
  for (const head of mergedHeads(store, project.id, wt.id)) if (head === tip || await isAncestor(git, project.cwd, tip, head)) return "pr";
  if (write) for (const target of targets) {
    const merged = await git.run(project.cwd, ["merge-tree", "--write-tree", "--no-messages", target, tip], { timeoutMs: WT_TIMEOUTS.mergeTree });
    if (merged.code !== 0) continue;
    const tree = await git.run(project.cwd, ["rev-parse", "--verify", "-q", `${target}^{tree}`], { timeoutMs: WT_TIMEOUTS.read });
    if (tree.code === 0 && tree.stdout.trim() && merged.stdout.trim() === tree.stdout.trim()) return "content";
  }
  return null;
}
/** 이 작업본에서 올려 합쳐진 PR 들의 마지막 커밋(github-watch.ts 의 github_targets). */
function mergedHeads(store: Pick<Store, "db">, projectId: string, worktreeId: string): string[] {
  try {
    return store.db.query<{ sha: string; checks_json: string | null }, [string, string]>("SELECT sha, checks_json FROM github_targets WHERE project_id = ? AND worktree_id = ? AND kind = 'pr' AND state = 'merged'").all(projectId, worktreeId)
      .map(row => { try { const head = (JSON.parse(row.checks_json ?? "{}") as { head?: unknown }).head; return typeof head === "string" ? head : row.sha; } catch { return row.sha; } }).filter(sha => /^[0-9a-f]{40,64}$/.test(sha));
  } catch { return []; }
}

/** 커밋을 `refs/iamceo/<kind>/<이름>-<YYYYMMDD-HHmm>` 으로 남긴다. 이미 같은 자리에 남긴 커밋이면 그 ref. 못 남기면 null. */
export async function saveRef(git: WorktreeGit, cwd: string, kind: "archive" | "merged", dir: string, commit: string, now: number): Promise<string | null> {
  if (kind === "merged") {
    const kept = await git.run(cwd, ["for-each-ref", "--count=1", `--points-at=${commit}`, "--format=%(refname)", "refs/iamceo/merged"], { timeoutMs: WT_TIMEOUTS.read });
    if (kept.code === 0 && kept.stdout.trim()) return kept.stdout.trim();
  }
  const stamp = new Date(now), pad = (n: number) => String(n).padStart(2, "0");
  const base = `refs/iamceo/${kind}/${dir}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}`;
  let ref = base;
  for (let n = 2; (await git.run(cwd, ["show-ref", "--verify", "-q", ref])).code === 0; n++) ref = `${base}-${n}`;
  const updated = await git.run(cwd, ["update-ref", ref, commit], { read: false });
  if (updated.code !== 0) { git.note("update-ref", updated); return null; }
  return ref;
}
/** 90일이 지난 refs/iamceo/merged/ 만 지운다. */
export async function pruneMergedRefs(git: WorktreeGit, cwd: string, now: number): Promise<void> {
  const refs = await git.run(cwd, ["for-each-ref", "--format=%(refname)", "refs/iamceo/merged"], { timeoutMs: WT_TIMEOUTS.read });
  if (refs.code !== 0) return;
  for (const ref of refs.stdout.split("\n").filter(Boolean)) {
    const at = /-(\d{4})(\d{2})(\d{2})-\d{4}(?:-\d+)?$/.exec(ref);
    if (at && ref.startsWith("refs/iamceo/merged/") && now - new Date(Number(at[1]), Number(at[2]) - 1, Number(at[3])).getTime() > MERGED_REF_DAYS * 86_400_000) await git.run(cwd, ["update-ref", "-d", ref], { read: false });
  }
}

// ---- 무시 파일 ----

/** 치우면 잃을 무시 파일만 고른다: 링크와, 본판의 같은 자리에 내용까지 같은 파일이 있는 것은 뺀다. 200MB 를 넘거나 읽지 못하면 null. */
export async function worthKeeping(projectCwd: string, wtPath: string, files: readonly string[]): Promise<string[] | null> {
  const keep: string[] = [];
  let bytes = 0;
  try {
    for (const rel of files) {
      const file = join(wtPath, rel), st = lstatSync(file, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink()) continue;
      if (!st.isFile()) return null;
      const twin = lstatSync(join(projectCwd, rel), { throwIfNoEntry: false });
      if (st.size > LEFT_MAX_BYTES) return null;
      if (twin?.isFile() && twin.size === st.size && (await readFile(file)).equals(await readFile(join(projectCwd, rel)))) continue;
      if ((bytes += st.size) > LEFT_MAX_BYTES) return null;
      keep.push(rel);
    }
    return keep;
  } catch { return null; }
}
const leftPath = (projectCwd: string, dir: string) => join(outPath(projectCwd, dir), LEFT_DIR);
/** 고른 파일을 산출물 자리의 left/ 로 복사한다. 수와 크기가 그대로인지 다시 세어 다르면 만든 것을 지우고 거짓. 원본은 건드리지 않는다. */
export async function parkFiles(projectCwd: string, wt: Pick<WorktreeRecord, "dir" | "path">, files: readonly string[], now: number): Promise<boolean> {
  if (!files.length) return true;
  const root = leftPath(projectCwd, wt.dir);
  let made = false;
  try {
    // 지난번에 되돌리지 못한 것은 덮어쓰지 않고 이름을 바꿔 둔다.
    if (lstatSync(root, { throwIfNoEntry: false })) renameSync(root, `${root}-${now.toString(36)}`);
    mkdirSync(root, { recursive: true, mode: 0o755 });
    made = true;
    for (const rel of files) {
      const from = join(wt.path, rel), to = join(root, rel), before = lstatSync(from);
      mkdirSync(dirname(to), { recursive: true });
      await copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      await utimes(to, before.atime, before.mtime);
      const after = lstatSync(from), copy = lstatSync(to);
      if (!copy.isFile() || copy.size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error(rel);
    }
    if (filesUnder(root).length !== files.length) throw new Error("count");
    return true;
  } catch { if (made) try { rmSync(root, { recursive: true, force: true }); } catch { /* 남은 사본은 산출물 자리에 있다 */ } return false; }
}
/** left/ 의 파일을 다시 만든 폴더의 제자리에 놓는다. 그 자리에 이미 무엇이 있으면 left/ 에 그대로 둔다. 되돌린 상대 경로. */
export function unparkFiles(projectCwd: string, wt: Pick<WorktreeRecord, "dir" | "path">): string[] {
  const root = leftPath(projectCwd, wt.dir), back: string[] = [];
  if (!existsSync(root)) return back;
  const home = realish(wt.path);
  for (const rel of filesUnder(root)) {
    const to = join(wt.path, rel);
    try {
      if (lstatSync(to, { throwIfNoEntry: false })) continue;
      mkdirSync(dirname(to), { recursive: true });
      // 새 폴더에서 그 위가 밖을 가리키는 링크가 됐으면 놓지 않는다.
      if (!isInside(join(realpathSync(dirname(to)), "x"), home)) continue;
      renameSync(join(root, rel), to);
      back.push(rel);
    } catch { /* 산출물 자리에 남는다 */ }
  }
  removeEmpty(root);
  return back;
}
function filesUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) walk(path); else out.push(relative(root, path)); } };
  walk(root);
  return out;
}
function removeEmpty(dir: string): void {
  try { for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) removeEmpty(join(dir, entry.name)); rmdirSync(dir); } catch { /* 남은 파일이 있다 */ }
}

/** 디스크가 모자랄 때 비울 수 있는 빌드 결과(상대 경로): 이름이 아래 다섯이고 git 이 무시하며 추적하는 파일이 하나도 없는 폴더만. */
const CLEARABLE = new Set([".build", "DerivedData", "node_modules", ".next", "target"]);
export async function clearableBuilds(git: WorktreeGit, wtPath: string): Promise<string[]> {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(join(wtPath, dir), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === ".git") continue;
      const rel = dir ? join(dir, entry.name) : entry.name;
      if (CLEARABLE.has(entry.name)) found.push(rel); else if (depth < 3) walk(rel, depth + 1);
    }
  };
  walk("", 1);
  const out: string[] = [];
  for (const rel of found) {
    const [ignored, tracked] = await Promise.all([git.run(wtPath, ["check-ignore", "-q", "--", rel], { timeoutMs: WT_TIMEOUTS.read }), git.run(wtPath, ["ls-files", "-z", "--", rel], { timeoutMs: WT_TIMEOUTS.read, env: { GIT_LITERAL_PATHSPECS: "1" } })]);
    if (ignored.code === 0 && tracked.code === 0 && tracked.stdout === "") out.push(rel);
  }
  return out;
}
