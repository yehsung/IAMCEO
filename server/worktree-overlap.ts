// 0.4.0(S5): 작업본끼리 같은 파일을 고쳤는지 본다. 막지 않는다. 명세는 0.4.0 의 2-5.
//
// - 작업본 팀장의 턴이 끝날 때와 반영 뒤에 잰다(flows/worktree.ts checkOverlaps). 읽기만 하고, 3초 안에 못 읽으면 조용히 건너뛴다.
// - 활성 작업본마다 바뀐 파일(본판에서 갈라진 뒤의 커밋 + 커밋 안 한 변경 + 새 파일)을 읽어 둘씩 견준다. 잠금 파일·자동 생성 파일만 겹치면 넘어간다.
// - 겹치면 두 브랜치 끝을 merge-tree 로 합쳐 보고 '충돌 예상'을 가른다. 커밋 안 한 변경은 충돌까지는 알 수 없어 '겹침'이다. 본판이 앞서 나간 작업본은 본판과도 견준다.
// - PM 에게 깨우지 않는 시스템 글 하나. 같은 짝은 새 파일이 늘거나 '충돌 예상'이 될 때만 다시 알린다. 대표에게는 ChangeSource.overlaps 로만 보인다. 기록은 메모리에만 있다.
import type { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { ChangeSource, WorktreeRecord } from "../shared/types.ts";
import { isGeneratedPath, READ_ENV, readDiffArgs } from "./changes.ts";
import { mergeCardsOn } from "./project-flow.ts";
import type { Store } from "./store.ts";
import { revParse, type GitResult, type WorktreeGit } from "./worktrees.ts";

export const OVERLAP_TIMEOUT_MS = 3_000;
const NAMES_MAX = 8;
/** id 는 작업본 기록 id. 본판과의 충돌이면 b 는 null 이고 with 는 기준 브랜치 이름이다. */
interface Pair { a: string; b: string | null; names: [string, string]; files: string[]; conflict: boolean }
interface Seen { wt: WorktreeRecord; files: Set<string>; head: string; base: string }

class GaveUp extends Error {}

export class WorktreeOverlaps {
  private readonly pairs = new Map<string, Pair[]>();
  /** 프로젝트 → 짝 → 마지막에 알린 것. */
  private readonly told = new Map<string, Map<string, { files: Set<string>; conflict: boolean }>>();
  constructor(private readonly store: Store) {}

  /** 이 작업본과 겹치는 것(대표 화면의 '자세히'). */
  of(worktreeId: string): NonNullable<ChangeSource["overlaps"]> {
    const wt = this.store.getWorktree(worktreeId);
    // 작업본을 끈 뒤에는 다시 재지 않으므로 앞의 기록도 보이지 않는다.
    if (!wt || !mergeCardsOn(this.store, wt.projectId)) return [];
    // 잰 뒤에 치웠거나 닫은 상대는 뺀다.
    const live = (id: string | null) => id === null || this.store.getWorktree(id)?.state === "active";
    return (this.pairs.get(wt.projectId) ?? []).filter(pair => (pair.a === worktreeId || pair.b === worktreeId) && live(pair.a) && live(pair.b))
      .map(pair => ({ with: pair.a === worktreeId ? pair.names[1] : pair.names[0], files: pair.files, conflict: pair.conflict }));
  }

  /** 다시 재고, 새로 알릴 것이 있으면 notify 로 넘긴다. 못 읽으면 앞의 기록을 그대로 둔다. */
  async check(git: WorktreeGit, projectId: string, notify: (ref: ServerTextRef) => void, timeoutMs = OVERLAP_TIMEOUT_MS): Promise<void> {
    const project = this.store.getProject(projectId);
    if (!project || project.archived) return;
    const records = this.store.listWorktrees(projectId, ["active"]).filter(wt => isFolder(wt.path));
    if (!records.length) { this.pairs.delete(projectId); this.told.delete(projectId); return; }
    let found: Pair[];
    try { found = await this.measure(git, project.cwd, records, Date.now() + timeoutMs); }
    catch (error) { if (error instanceof GaveUp || (error as { code?: unknown }).code !== undefined) return; throw error; }
    this.pairs.set(projectId, found);
    const before = this.told.get(projectId) ?? new Map(), after: typeof before = new Map();
    for (const pair of found) {
      const key = `${pair.a}\0${pair.b ?? ""}`, last = before.get(key);
      const fresh = !last || (pair.conflict && !last.conflict) || pair.files.some(file => !last.files.has(file));
      // 한 번 알린 파일은 잠깐 빠졌다 다시 겹쳐도 새것으로 치지 않는다.
      after.set(key, { files: new Set([...(last?.files ?? []), ...pair.files]), conflict: pair.conflict || !!last?.conflict });
      if (!fresh) continue;
      const files = pair.files.slice(0, NAMES_MAX).map(file => file.replace(/[\s\u0000-\u001f\u007f]+/g, " ")).join(", ") + (pair.files.length > NAMES_MAX ? ` (+${pair.files.length - NAMES_MAX})` : "");
      notify(textRef(pair.b === null ? "worktree.overlap_base" : pair.conflict ? "worktree.overlap_conflict" : "worktree.overlap", { a: pair.names[0], b: pair.names[1], files }));
    }
    this.told.set(projectId, after);
  }

  private async measure(git: WorktreeGit, cwd: string, records: WorktreeRecord[], end: number): Promise<Pair[]> {
    const run = async (dir: string, args: string[], allow: number[] = []): Promise<GitResult> => {
      const left = end - Date.now(), result = left > 0 ? await (args.includes("diff") ? git.diff(dir, args, { timeoutMs: left, env: READ_ENV }) : git.run(dir, args, { timeoutMs: left, env: READ_ENV })) : null;
      if (!result || result.timedOut || result.truncated || (result.code !== 0 && !allow.includes(result.code))) throw new GaveUp();
      return result;
    };
    const names = (text: string) => text.split("\0").filter(name => name && !name.endsWith("/"));
    const safe = await readDiffArgs(git, cwd, Math.max(1, end - Date.now()));
    const seen = (await Promise.all(records.map(async (wt): Promise<Seen | null> => {
      const left = Math.max(1, end - Date.now());
      const [base, head] = await Promise.all([revParse(git, cwd, `refs/heads/${wt.baseRef}`, left), revParse(git, cwd, `refs/heads/${wt.branch}`, left)]);
      if (!base || !head) return null;
      const from = (await run(cwd, ["merge-base", base, head])).stdout.trim().split("\n")[0]!;
      const [changed, fresh] = await Promise.all([
        run(wt.path, [...safe, "diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--no-renames", "--name-only", "-z", from]),
        run(wt.path, ["ls-files", "-o", "--exclude-standard", "-z"]),
      ]);
      return { wt, head, base, files: new Set([...names(changed.stdout), ...names(fresh.stdout)]) };
    }))).filter((one): one is Seen => !!one && one.files.size > 0);
    /** 두 커밋을 합치면 충돌하는 파일(자동 생성 파일은 뺀다). */
    const conflicts = async (a: string, b: string): Promise<string[]> => {
      const out = await run(cwd, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b], [1]);
      return out.code === 1 ? names(out.stdout).slice(1).filter(file => !isGeneratedPath(file)) : [];
    };
    const found: Pair[] = [];
    for (const [i, a] of seen.entries()) {
      if (a.base !== a.head && (await run(cwd, ["merge-base", "--is-ancestor", a.base, a.head], [1])).code === 1) {
        const files = await conflicts(a.base, a.head);
        if (files.length) found.push({ a: a.wt.id, b: null, names: [this.nameOf(a.wt), a.wt.baseRef], files, conflict: true });
      }
      for (const b of seen.slice(i + 1)) {
        const shared = [...a.files].filter(file => b.files.has(file) && !isGeneratedPath(file)).sort();
        if (!shared.length) continue;
        const clash = new Set(await conflicts(a.head, b.head));
        // 충돌하는 파일을 앞에 둔다.
        found.push({ a: a.wt.id, b: b.wt.id, names: [this.nameOf(a.wt), this.nameOf(b.wt)], files: [...shared.filter(file => clash.has(file)), ...shared.filter(file => !clash.has(file))], conflict: shared.some(file => clash.has(file)) });
      }
    }
    return found;
  }

  private nameOf(wt: WorktreeRecord): string { return (wt.memberId && this.store.getMember(wt.memberId)?.name) || wt.memberName; }
}

function isFolder(path: string): boolean { try { return lstatSync(path).isDirectory(); } catch { return false; } }

const books = new WeakMap<Database, WorktreeOverlaps>();
/** 이 저장소의 겹침 기록(같은 DB 면 같은 것). */
export function worktreeOverlaps(store: Store): WorktreeOverlaps {
  let found = books.get(store.db);
  if (!found) { found = new WorktreeOverlaps(store); books.set(store.db, found); }
  return found;
}
