// 0.4.0: 작업본의 일이 본판에 이미 들어갔는가('반영됨')와, 폴더를 치울 때 잃을 것이 없게 남기는 일(끝 커밋의 ref, 본판에 없는 무시 파일).
// git 은 WorktreeGit 으로만 부른다. 쓰는 함수는 모두 부르는 쪽(flows/worktree.ts)이 프로젝트 잠금을 잡고 쓰기 서버인지 본 뒤에 부른다.
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { copyFile, readFile, utimes } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { Project, WorktreeRecord } from "../../shared/types.ts";
import type { Store } from "../store.ts";
import { BUILD_DIRS, WT_TIMEOUTS, isAncestor, isInside, outPath, realish, removeOutIfEmpty, revParse, upstreamRef, type WorktreeGit } from "../worktrees.ts";

/** 치우기 전에 산출물 자리로 옮겨 둘 무시 파일의 합. 넘으면 그 폴더는 치우지 않는다. */
export const LEFT_MAX_BYTES = 200 * 1024 * 1024;
/** 합쳐진 끝을 남긴 ref 를 지우는 나이. refs/iamceo/archive/ 는 대표가 보관한 합치지 않은 일이라 지우지 않는다. */
export const MERGED_REF_DAYS = 90;
/** 닫은 팀장의 옮겨 둔 무시 파일을 지우는 나이. */
export const LEFT_KEEP_DAYS = 30;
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
  for (const { head } of mergedPulls(store, project.id, wt.id)) if (head === tip || await isAncestor(git, project.cwd, tip, head)) return "pr";
  if (write) for (const target of targets) if (await addsNothing(git, project.cwd, target, tip)) return "content";
  return null;
}
/** 합쳐도 target 의 내용이 그대로인가(그 일이 다른 커밋으로 이미 들어 있다). */
async function addsNothing(git: WorktreeGit, cwd: string, target: string, tip: string): Promise<boolean> {
  const merged = await git.run(cwd, ["merge-tree", "--write-tree", "--no-messages", target, tip], { timeoutMs: WT_TIMEOUTS.mergeTree });
  if (merged.code !== 0) return false;
  const tree = await git.run(cwd, ["rev-parse", "--verify", "-q", `${target}^{tree}`], { timeoutMs: WT_TIMEOUTS.read });
  return tree.code === 0 && !!tree.stdout.trim() && merged.stdout.trim() === tree.stdout.trim();
}
/**
 * 새 시작점이 이 끝(tip)의 일을 담았는가. '반영됨'(landedAs)은 원격에만 들어가도 참이지만, 본판에 올리지 않은 커밋이 있어 원격과 갈라졌으면 시작점은 로컬 기준의 끝이고
 * 거기에는 그 일이 없다. 그때 폴더를 시작점으로 옮기면 팀장이 만든 코드가 자기 폴더에서 빠진다.
 */
export async function holdsWork(git: WorktreeGit, store: Pick<Store, "db">, project: Pick<Project, "id" | "cwd">, wt: Pick<WorktreeRecord, "id">, start: string, tip: string): Promise<boolean> {
  if (await isAncestor(git, project.cwd, tip, start)) return true;
  for (const pull of mergedPulls(store, project.id, wt.id)) if (pull.merged && (pull.head === tip || await isAncestor(git, project.cwd, tip, pull.head)) && await isAncestor(git, project.cwd, pull.merged, start)) return true;
  return addsNothing(git, project.cwd, start, tip);
}
/** 이 작업본에서 올려 합쳐진 PR 들의 마지막 커밋과 합친 커밋(github-watch.ts 의 github_targets). */
function mergedPulls(store: Pick<Store, "db">, projectId: string, worktreeId: string): { head: string; merged: string | null }[] {
  const sha = (value: unknown) => typeof value === "string" && /^[0-9a-f]{40,64}$/.test(value) ? value : null;
  try {
    return store.db.query<{ sha: string; checks_json: string | null }, [string, string]>("SELECT sha, checks_json FROM github_targets WHERE project_id = ? AND worktree_id = ? AND kind = 'pr' AND state = 'merged'").all(projectId, worktreeId).flatMap(row => {
      let seen: { head?: unknown; merged?: unknown } = {};
      try { seen = JSON.parse(row.checks_json ?? "{}") as typeof seen; } catch { /* 앞의 값만 쓴다 */ }
      const head = sha(typeof seen.head === "string" ? seen.head : row.sha);
      return head ? [{ head, merged: sha(seen.merged) }] : [];
    });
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

/** 빌드 결과 폴더 가운데 사람이 만든 것이 섞이는 넷. 지문은 빌드 폴더를 통째로 빼므로 여기서만 따로 본다. */
const MIXED_BUILDS = ["build", "dist", "target", "test-results"];
/** 다시 만들 수 없을 수 있는 것: 열쇠·인증서와 배포용으로 묶은 결과물. */
const PRECIOUS = /\.(?:keystore|jks|p12|pfx|pem|key|p8|mobileprovision|provisionprofile|cer|dmg|pkg|ipa|apk|aab|zip)$/i;
/** 빌드 도구가 스스로 만들어 두는 자리(안드로이드의 중간 결과와 디버그 앱, 시험 도구의 기록 묶음). */
const MADE_BY_TOOLS = /(?:^|\/)(?:intermediates|debug)\/|(?:^|\/)test-results\/.*\.zip$/i;
/** build·dist·target·test-results 안의 무시된 열쇠·인증서·묶음 파일(작업본 기준 상대 경로). 못 읽었으면 null. */
export async function madeInBuilds(git: WorktreeGit, wtPath: string): Promise<string[] | null> {
  const others = BUILD_DIRS.filter(name => !MIXED_BUILDS.includes(name) && !name.startsWith("*."));
  const listed = await git.run(wtPath, ["ls-files", "-o", "-i", "--exclude-standard", "-z", "--", ...MIXED_BUILDS.map(name => `:(glob)**/${name}/**`), ...others.map(name => `:(exclude,glob)**/${name}/**`)],
    { timeoutMs: WT_TIMEOUTS.mergeTree, keep: rel => PRECIOUS.test(rel) && !MADE_BY_TOOLS.test(rel) });
  return listed.code === 0 && !listed.truncated ? listed.stdout.split("\0").filter(Boolean) : null;
}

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
/** 닫은 팀장의 폴더에서 옮겨 둔 무시 파일(left, 되돌리지 못한 left-…)은 되돌릴 이가 없다. LEFT_KEEP_DAYS 가 지나면 지운다. 팀장이 직접 둔 산출물은 건드리지 않는다. */
export function pruneLeftFiles(projectCwd: string, dirs: readonly string[], now: number): void {
  for (const dir of dirs) {
    const out = outPath(projectCwd, dir);
    let names: string[] = [];
    try { names = readdirSync(out).filter(name => name === LEFT_DIR || name.startsWith(`${LEFT_DIR}-`)); } catch { continue; }
    for (const name of names) try { const st = lstatSync(join(out, name)); if (st.isDirectory() && now - st.ctimeMs > LEFT_KEEP_DAYS * 86_400_000) rmSync(join(out, name), { recursive: true, force: true }); } catch { /* 다음 날 다시 본다 */ }
    removeOutIfEmpty(out);
  }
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
/** 열쇠나 묶은 결과물이 든 폴더는 비우지 않는다. git 연결이 끊긴 작업본에서는 git 이 본판에서 답해 추적하던 소스까지 '무시됨'으로 보이므로, 이 폴더가 맨 위인지 먼저 확인한다. */
export async function clearableBuilds(git: WorktreeGit, wtPath: string): Promise<string[]> {
  const top = await git.run(wtPath, ["rev-parse", "--show-toplevel"], { timeoutMs: WT_TIMEOUTS.read });
  if (top.code !== 0 || realish(top.stdout.replace(/\n$/, "")) !== realish(wtPath)) return [];
  const made = await madeInBuilds(git, wtPath), found: string[] = [];
  if (!made) return [];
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
    if (ignored.code === 0 && tracked.code === 0 && tracked.stdout === "" && !made.some(file => file.startsWith(`${rel}/`))) out.push(rel);
  }
  return out;
}
