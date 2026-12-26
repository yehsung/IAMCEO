// 0.3.0 팀장별 작업본(명세 W8): 위험한 git 명령·파일 쓰기 판정과, 그 판정을 CLI 안에서 돌리는 훅 스크립트.
//
// - 판정은 의존 없는 함수 묶음 하나(gitGuardFactory)다. 서버도 훅 스크립트도 이 함수의 글(toString())을 그대로 쓴다:
//   Claude 훅(run/iamceo-git-guard.mjs), agy 도구 훅(gemini-tool-hook.ts 의 guard 판), Codex git shim(run/gitshim/git → run/iamceo-git-shim.mjs).
//   그래서 함수 안에서 바깥 이름(가져온 모듈·이 파일의 상수)을 쓰지 않는다. 경로 실제화(realpath)·홈·파일 읽기는 deps 로 받는다.
// - 막을 때의 까닭 글은 shared/server-text.ts 의 worktree.guard_* 틀이다. 훅 설정 파일에 그 세션의 보고 언어 글을 박는다(guardTexts).
// - 완전한 격리가 아니라 실수 막기다(D11). 해석하지 못한 조각($( )·백틱·eval·bash -c)은 통과시킨다(오탐보다 놓침을 고른다).
//   추천안으로 먼저 하는 동안(provisional)의 올리기·배포만은 그 안까지 본다(outgoing).
//   훅이 보지 못하는 본판 쓰기는 턴 끝 점검(W9 본판 변경 감지)이 알아차린다.
// - 훅 스크립트는 어떤 경우에도 0 으로 끝난다. 스크립트 오류·설정 없음·시간 초과는 통과(아무것도 내지 않음)다.
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { SERVER_TEXTS, type ServerTextCode, type TextLang } from "../shared/server-text.ts";
import { bunScriptCommand, shellQuote } from "./runner/bun-script.ts";

/** own: 자기 작업본 팀장. shared: 켜진 프로젝트의 공용 팀장·총괄·PM(비서는 없음). */
export type GuardProfile = "own" | "shared";

/** 판정의 문맥. 경로는 실제 경로(realpath)로 준다(판정도 한 번 더 실제화한다). */
export interface GitGuardCtx {
  profile: GuardProfile;
  /** 프로젝트 폴더(본판). */
  project: string;
  /** 공용 git 폴더(`<프로젝트>/.git`). */
  commonDir: string;
  /** own: 자기 작업본 경로. */
  worktree?: string;
  /** own: 자기 산출물 자리(`<프로젝트>/.worktrees/.out/<dir>`). */
  outDir?: string;
  /** own: 자기 브랜치(`iamceo/<dir>`). */
  branch?: string;
  /** 기준 브랜치 이름(보통 main). */
  base: string;
  /** own, 0.4.0: 기준 브랜치가 따라가는 원격 브랜치(`origin/main`). 작업 폴더는 그 끝에서 갈라지므로 이것 하나만 merge 로 받을 수 있다. */
  upstream?: string;
  /** own, 0.4.0: 세션은 프로젝트 폴더에서 열렸고 폴더를 나중에 붙여 받았다. 하던 일이 스스로 만든 폴더에 있을 수 있어 그 폴더들을 예전처럼 열어 둔다. */
  attached?: boolean;
  /** `git remote` 이름들(띄울 때 .git/config 에서 읽는다). */
  remotes: string[];
  /** own, 0.4.0: 추천안으로 먼저 하고 있거나 바로잡는 중인 결재 번호. 있는 동안 모든 push 와 알려진 배포 명령을 막는다. 없으면 판정은 예전 그대로다. */
  provisional?: string;
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string };

/** 막는 까닭의 종류. 글은 server-text 의 `worktree.guard_<code>`. */
export const GUARD_REASONS = [
  "stash", "worktree", "worktree_remove", "agent_isolation", "agent_cwd_own", "agent_cwd_shared", "clone", "clean", "push_force", "push_base", "refs",
  "config_own", "config_shared", "dash_c", "repo_env_own", "repo_env_shared", "branch_own", "branch_shared", "pull", "remote_ref", "add_force",
  "outside_own", "rm_repo", "write_base", "write_other", "write_shared", "write_git", "provisional",
] as const;
export type GuardReason = (typeof GUARD_REASONS)[number];
/** 까닭 틀(+ 앞머리 prefix). 틀 안의 {worktree}·{branch}·{base}·{cmd}·{target}·{suggest} 는 판정이 채운다. */
export type GuardTexts = Record<GuardReason | "prefix", string>;

/** 훅 설정 파일(run/<팀장>.git-guard.json, agy 도구 훅 설정의 gitGuard 칸)의 모양. */
export interface GitGuardConfig { v: 1; ctx: GitGuardCtx; texts: GuardTexts }

export interface GitGuardDeps {
  /** 실제 경로. 없는 경로면 던진다. */
  realpath(path: string): string;
  /** `~` 를 풀 홈. */
  home: string;
  /** 파일 읽기(공용 git 폴더의 HEAD). 없으면 그 판정만 보수적으로 한다. */
  readFile?(path: string): string;
}

export interface GitGuard {
  judgeArgv(argv: string[], dir: string, ctx: GitGuardCtx, env?: Record<string, string | undefined>): GuardVerdict;
  judgeShell(command: string, cwd: string, ctx: GitGuardCtx): GuardVerdict;
  judgeWrite(path: string, ctx: GitGuardCtx, cwd?: string): GuardVerdict;
  judgeAgent(input: { isolation?: unknown; cwd?: unknown }, ctx: GitGuardCtx, cwd?: string): GuardVerdict;
  /** Claude PreToolUse 의 도구 이름·입력으로 판정한다(Bash·Edit·Write·MultiEdit·NotebookEdit·Agent·Task·EnterWorktree·ExitWorktree). */
  judgeTool(name: string, input: Record<string, unknown>, cwd: string, ctx: GitGuardCtx): GuardVerdict;
}

/**
 * 판정 묶음을 만든다. **이 함수는 혼자서 돈다**(바깥 이름을 쓰지 않는다): 훅 스크립트가 이 글을 그대로 넣는다(시험이 서버 결과와 스크립트 결과를 대조한다).
 */
export function gitGuardFactory(deps: GitGuardDeps, texts: Record<string, string>): GitGuard {
  const ok: GuardVerdict = { ok: true };
  const fill = (code: string, vars: Record<string, string>): string => {
    let out = String(texts[code] ?? code);
    for (const key of Object.keys(vars)) out = out.split("{" + key + "}").join(String(vars[key]));
    return String(texts.prefix ?? "") + out;
  };
  const no = (code: string, vars: Record<string, string> = {}): GuardVerdict => ({ ok: false, reason: fill(code, vars) });

  // ---- 경로 ----
  const norm = (path: string): string => {
    const parts: string[] = [];
    for (const part of path.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") { parts.pop(); continue; }
      parts.push(part);
    }
    return "/" + parts.join("/");
  };
  const expand = (path: string): string => (path === "~" ? deps.home : path.startsWith("~/") ? deps.home + path.slice(1) : path);
  const resolve = (base: string, path: string): string => {
    const p = expand(path);
    return norm(p.startsWith("/") ? p : base + "/" + p);
  };
  // 없는 경로는 있는 가장 가까운 부모의 실제 경로에 나머지를 잇는다(/tmp → /private/tmp 같은 것을 맞춘다).
  const real = (path: string): string => {
    let probe = norm(path), tail = "";
    for (let i = 0; i < 128; i++) {
      try {
        const found = deps.realpath(probe);
        return tail ? norm(found + "/" + tail) : norm(found);
      } catch { /* 부모로 */ }
      if (probe === "/") break;
      const cut = probe.lastIndexOf("/");
      const name = probe.slice(cut + 1);
      tail = tail ? name + "/" + tail : name;
      probe = cut <= 0 ? "/" : probe.slice(0, cut);
    }
    return norm(path);
  };
  const within = (path: string, root: string | null | undefined): boolean => !!root && (path === root || path.startsWith(root === "/" ? "/" : root + "/"));
  const parentOf = (path: string): string => { const cut = path.lastIndexOf("/"); return cut <= 0 ? "/" : path.slice(0, cut); };
  const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  /** 풀지 못한 폴더(변수·명령 치환). 실제로 없는 절대 경로라 어떤 프로젝트에도 들지 않는다. 이 판정은 통째로 글이 되어 CLI 안에서 돌므로 여기 안에 둔다. */
  const UNKNOWN_DIR = "/.iamceo-unknown-dir";
  const places = (ctx: GitGuardCtx) => {
    const project = real(ctx.project);
    return {
      project, common: real(ctx.commonDir), trees: project + "/.worktrees",
      own: ctx.profile === "own" && ctx.worktree ? real(ctx.worktree) : null,
      out: ctx.profile === "own" && ctx.outDir ? real(ctx.outDir) : null,
    };
  };
  /**
   * 0.4.0: 팀장이 스스로 만든 작업 폴더(IAMCEO 의 잠금 표시가 없는 git worktree)의 맨 위 경로. 아니면 null.
   * 공용 팀장과 폴더를 붙여 받은 팀장은 전부터 그 안에서 일하던 중일 수 있어 막지 않는다. 읽지 못하면 IAMCEO 폴더로 보고 막는다.
   */
  const selfMade = (path: string, ctx: GitGuardCtx, P: { project: string; common: string; own: string | null }): string | null => {
    if (!deps.readFile || (ctx.profile === "own" && !ctx.attached) || within(path, P.own) || within(path, P.common)) return null;
    let found: string | null = null;
    for (let dir = path; dir !== P.project && dir !== "/"; dir = parentOf(dir)) {
      let link = "";
      try { link = deps.readFile(dir + "/.git").trim(); } catch { continue; }
      if (!link.startsWith("gitdir: ")) return null;
      const admin = real(resolve(dir, link.slice(8)));
      if (parentOf(admin) !== P.common + "/worktrees") return null;
      let lock = "";
      try { lock = deps.readFile(admin + "/locked"); } catch { /* 잠금 없음 */ }
      if (lock.startsWith("IAMCEO ")) return null;
      found ??= dir;
    }
    return found;
  };
  const branchName = (ref: string): string => (ref.startsWith("refs/heads/") ? ref.slice(11) : ref);
  /** refspec 의 목적지가 이 브랜치에 닿는가. 목적지는 refs/ 를 뺀 `heads/x` 로도 적고, `*` 는 앞이 맞는 것 모두다. */
  const specHits = (dst: string, branch: string): boolean => {
    const name = branchName(dst.startsWith("heads/") ? "refs/" + dst : dst), star = name.indexOf("*");
    return star < 0 ? name === branch : branch.startsWith(name.slice(0, star));
  };
  const specTarget = (spec: string): string => spec.slice(spec.lastIndexOf(":") + 1);

  // ---- git 명령 ----
  const READ = new Set(["status", "log", "diff", "show", "blame", "annotate", "grep", "ls-files", "ls-tree", "ls-remote", "rev-parse", "rev-list", "merge-base", "merge-tree", "describe",
    "cat-file", "shortlog", "show-ref", "for-each-ref", "name-rev", "check-ignore", "check-attr", "diff-tree", "diff-files", "diff-index", "range-diff", "whatchanged", "count-objects",
    "var", "help", "version", "fetch", "cherry", "verify-commit", "verify-tag", "show-branch", "fsck", "check-ref-format", "column", "bugreport"]);
  const shortCluster = (arg: string): string => (arg.length > 1 && arg[0] === "-" && arg[1] !== "-" ? arg.slice(1) : "");
  /** 옵션이 아닌 인자. valued 는 값을 다음 칸에 받는 옵션. `--` 뒤는 모두 인자(after 로 따로). */
  const split = (args: string[], valued: string[]): { flags: string[]; values: Record<string, string[]>; positional: string[]; after: string[] | null } => {
    const flags: string[] = [], positional: string[] = [], values: Record<string, string[]> = {};
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--") return { flags, values, positional, after: args.slice(i + 1) };
      if (a.startsWith("-") && a !== "-") {
        const eq = a.indexOf("=");
        const name = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
        flags.push(name);
        if (a.startsWith("--") && eq > 0) { (values[name] ??= []).push(a.slice(eq + 1)); continue; }
        if (valued.includes(a)) { (values[a] ??= []).push(args[i + 1] ?? ""); i++; }
        continue;
      }
      positional.push(a);
    }
    return { flags, values, positional, after: null };
  };
  // `--` 뒤도 인자로 합친다. `--` 뒤가 경로인 명령(checkout·reset·restore)에는 쓰지 않는다:
  // branch·switch·merge·rebase·cherry-pick·push·config·symbolic-ref 는 `git branch -D -- iamceo/x`·`git push origin -- main` 꼴을 그대로 받는다(실측).
  const operands = (s: { positional: string[]; after: string[] | null }): string[] => [...s.positional, ...(s.after ?? [])];
  // git 은 긴 옵션을 겹치지 않는 데까지 줄여 적어도 받는다(--del → --delete).
  const hasFlag = (flags: string[], longs: string[], letters: string): boolean =>
    flags.some((f) => (f.startsWith("--") && f.length > 2 && longs.some((long) => long.startsWith(f))) || (!!letters && [...shortCluster(f)].some((c) => letters.includes(c))));

  interface Parsed { cwd: string; configs: string[]; repo: { name: string; value: string }[]; cmd: string; args: string[] }
  const parseGit = (argv: string[], dir: string, env: Record<string, string | undefined>): Parsed | null => {
    if (!argv.length || nameOf(argv[0]!) !== "git") return null;
    let cwd = dir;
    const configs: string[] = [], repo: { name: string; value: string }[] = [];
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) {
      const value = env[name];
      if (typeof value === "string" && value !== "") repo.push({ name, value });
    }
    let i = 1;
    for (; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "-C") { cwd = moved(cwd, argv[i + 1] ?? "."); i++; continue; }
      if (a === "-c") { configs.push(argv[i + 1] ?? ""); i++; continue; }
      if (a.startsWith("-c") && !a.startsWith("--") && a.length > 2) { configs.push(a.slice(2)); continue; }
      if (a.startsWith("--config-env=")) { configs.push(a.slice(13)); continue; }
      if (a === "--config-env") { configs.push(argv[i + 1] ?? ""); i++; continue; }
      if (a === "--git-dir" || a === "--work-tree") { repo.push({ name: a, value: argv[i + 1] ?? "" }); i++; continue; }
      if (a.startsWith("--git-dir=") || a.startsWith("--work-tree=")) { const eq = a.indexOf("="); repo.push({ name: a.slice(0, eq), value: a.slice(eq + 1) }); continue; }
      if (["--namespace", "--super-prefix", "--list-cmds", "--attr-source"].includes(a)) { i++; continue; }
      if (a.startsWith("-")) continue;
      break;
    }
    return { cwd, configs, repo, cmd: argv[i] ?? "", args: argv.slice(i + 1) };
  };

  const configForm = (args: string[]): { write: boolean; scoped: boolean; key: string; file: string | null } => {
    const s = split(args, ["-f", "--file", "--blob", "--type", "--default", "--comment", "--value"]);
    const scoped = hasFlag(s.flags, ["--global", "--system"], "");
    const file = (s.values["--file"] ?? s.values["-f"] ?? [])[0] ?? null;
    const words = operands(s);
    const sub = words[0] ?? "";
    if (["get", "list"].includes(sub)) return { write: false, scoped, key: words[1] ?? "", file };
    if (["set", "unset", "rename-section", "remove-section", "edit"].includes(sub)) return { write: true, scoped, key: words[1] ?? "", file };
    const writes = ["--unset", "--unset-all", "--add", "--replace-all", "--rename-section", "--remove-section", "-e", "--edit"];
    const reads = ["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--get-color", "--get-colorbool", "-l", "--list"];
    if (hasFlag(s.flags, writes, "e")) return { write: true, scoped, key: words[0] ?? "", file };
    if (s.flags.some((f) => reads.includes(f))) return { write: false, scoped, key: words[0] ?? "", file };
    return { write: words.length >= 2, scoped, key: words[0] ?? "", file };
  };
  const SHARED_CONFIG_KEYS = ["core.", "extensions.", "alias.", "merge.", "commit.", "user.", "branch.", "remote.", "gpg.", "worktree."];

  const isRead = (cmd: string, args: string[]): boolean => {
    if (READ.has(cmd)) return true;
    const first = args[0] ?? "";
    switch (cmd) {
      case "stash": return first === "list" || first === "show";
      case "worktree": return first === "list";
      case "remote": return args.length === 0 || ["-v", "--verbose", "show", "get-url"].includes(first);
      case "config": return !configForm(args).write;
      case "branch": return branchList(args);
      case "tag": return args.every((a) => a.startsWith("-")) && !args.some((a) => ["-d", "--delete", "-f", "--force", "-a", "-s", "-m", "-F", "-u"].includes(a));
      case "reflog": return !["expire", "delete"].includes(first);
      case "symbolic-ref": { const s = split(args, ["-m"]); return !s.flags.includes("-d") && !s.flags.includes("--delete") && operands(s).length < 2; }
      case "notes": return ["list", "show", ""].includes(first);
      case "submodule": return ["status", "summary"].includes(first);
      default: return false;
    }
  };
  const BRANCH_VALUED = ["-u", "--set-upstream-to", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--sort", "--format", "--column"];
  const branchList = (args: string[]): boolean => {
    const s = split(args, BRANCH_VALUED);
    if (hasFlag(s.flags, ["--delete", "--move", "--copy", "--force", "--set-upstream-to", "--unset-upstream", "--edit-description", "--track", "--no-track", "--create-reflog"], "dDmMcCfut")) return false;
    return operands(s).length === 0 || s.flags.includes("-l") || s.flags.includes("--list");
  };
  // 원격 추적 ref: `<원격>/…`·`refs/remotes/…`·`remotes/…`(git 이 refs/remotes/ 로 푼다)·FETCH_HEAD·@{u}. 범위(`A..B`·`A...B`)는 두 끝을 따로 본다.
  const remoteTarget = (target: string, ctx: GitGuardCtx): boolean =>
    target.split(/\.{2,3}/).some((end) => /^FETCH_HEAD([~^@]|$)/.test(end) || end.startsWith("refs/remotes/") || end.startsWith("remotes/") || /@\{(u|upstream|push)\}/i.test(end)
      || ctx.remotes.some((remote) => remote !== "" && (end === remote || end.startsWith(remote + "/"))));
  const currentBranch = (common: string): string | null => {
    if (!deps.readFile) return null;
    try {
      const head = deps.readFile(common + "/HEAD").trim();
      return head.startsWith("ref: refs/heads/") ? head.slice(16) : null;
    } catch { return null; }
  };

  /** 밖의 저장소로 보내는 git 명령인가. */
  const sendsOut = (cmd: string, args: string[]): boolean => cmd === "push" || cmd === "send-pack" || (["subtree", "lfs"].includes(cmd) && args.includes("push"));
  const judgeArgv = (argv: string[], dir: string, ctx: GitGuardCtx, env: Record<string, string | undefined> = {}): GuardVerdict => {
    const g = parseGit(argv, dir, env);
    if (!g) return ok;
    const P = places(ctx);
    const at = real(g.cwd);
    const free = selfMade(at, ctx, P) !== null;
    const own = ctx.profile === "own" && !free;
    const vars = { worktree: P.own ?? P.project, branch: ctx.branch ?? "", base: ctx.base, cmd: g.cmd };
    // 0) 추천안으로 먼저 하는 동안에는 어느 저장소로도 올리지 않는다(밖으로 나간 것은 되돌릴 수 없다).
    if (ctx.provisional && sendsOut(g.cmd, g.args)) return no("provisional", { ...vars, cmd: "git " + g.cmd, decision: ctx.provisional });
    // 1) 저장소 지정 변수·인자. GIT_INDEX_FILE 이 프로젝트 밖(임시 index)이면 그것만으로는 막지 않는다(Codex 같은 도구 자신의 git 호출도 shim 을 지난다).
    let elsewhere = false;
    for (const v of g.repo) {
      if (!own && v.value.includes("$")) continue;
      const target = real(resolve(at, v.value));
      if (v.name === "GIT_INDEX_FILE" && !within(target, P.project)) continue;
      if (own || within(target, P.project)) return no(own ? "repo_env_own" : "repo_env_shared", vars);
      if (["GIT_DIR", "--git-dir", "GIT_COMMON_DIR"].includes(v.name)) elsewhere = true;
    }
    if (elsewhere) return ok;
    const cmd = g.cmd, args = g.args;
    // 2) 저장소 밖: clone 원본·전역 설정만 본다.
    if (cmd === "clone") {
      const s = split(args, ["-o", "--origin", "-b", "--branch", "-u", "--upload-pack", "--template", "-c", "--config", "--depth", "--reference", "--reference-if-able", "--separate-git-dir", "-j", "--jobs", "--filter", "--shallow-since", "--shallow-exclude", "--server-option", "--bundle-uri", "--ref-format"]);
      const source = (s.after && !s.positional.length ? s.after : s.positional)[0];
      if (source) {
        const path = source.startsWith("file://") ? source.slice(7) : source;
        if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path) && !/^[^/]+@[^/]+:/.test(path) && within(real(resolve(at, path)), P.project)) return no("clone", vars);
      }
      return ok;
    }
    if (cmd === "config") {
      const form = configForm(args);
      if (form.write && form.scoped) return no("config_shared", vars);
      // -f·--file 은 부른 폴더와 상관없이 그 파일을 쓴다: 홈의 전역 설정이면 --global 과 같고, 공용 git 폴더(작업본 관리 폴더 `.git/worktrees/<이름>` 포함) 안이면
      // 이 프로젝트 저장소 설정 쓰기다(`git -C /tmp config -f <프로젝트>/.git/config core.hooksPath …` 를 막는다).
      if (form.write && form.file !== null) {
        const file = real(resolve(at, form.file));
        const xdg = typeof env.XDG_CONFIG_HOME === "string" && env.XDG_CONFIG_HOME.startsWith("/") ? env.XDG_CONFIG_HOME : deps.home + "/.config";
        if ([deps.home + "/.gitconfig", deps.home + "/.config/git/config", xdg + "/git/config"].some((path) => real(path) === file)) return no("config_shared", vars);
        if (within(file, P.common)) {
          if (own) return no("config_own", vars);
          if (SHARED_CONFIG_KEYS.some((prefix) => form.key.toLowerCase().startsWith(prefix))) return no("config_shared", vars);
        }
      }
    }
    if (!within(at, P.project)) return ok;
    // 3) 이 프로젝트 저장소.
    // 그 호출 한 번의 편집기·페이저 설정(`-c core.editor=true rebase --continue` 꼴)은 저장소를 바꾸지 않아 막지 않는다.
    for (const c of g.configs) {
      const key = c.split("=")[0]!.toLowerCase();
      if (key.startsWith("alias.") || (key.startsWith("core.") && !["core.editor", "core.pager", "core.quotepath"].includes(key))) return no("dash_c", vars);
    }
    const first = args[0] ?? "";
    // 읽는 명령도 --output 이 있으면 그 파일을 쓴다.
    if (["diff", "log", "show", "whatchanged", "diff-tree", "diff-files", "diff-index", "range-diff"].includes(cmd)) {
      for (const file of split(args, ["--output"]).values["--output"] ?? []) { const verdict = judgeWrite(moved(at, file), ctx); if (!verdict.ok) return verdict; }
    }
    if (cmd === "stash" && !["list", "show"].includes(first)) return no("stash", vars);
    if (cmd === "worktree" && first !== "list") {
      // 스스로 만든 폴더를 치우는 것도 막고 까닭을 따로 알린다: --force 가 없어도 git 은 무시된 파일과 떼어진 HEAD 의 커밋을 말없이 지우고, 여기서는 그 안을 다 볼 수 없다.
      const s = split(args.slice(1), []), target = operands(s)[0];
      if (first === "remove" && !s.flags.length && target !== undefined) { const p = real(moved(at, target)); if (selfMade(p, ctx, P) === p) return no("worktree_remove", vars); }
      return no("worktree", vars);
    }
    if (cmd === "clean") {
      const s = split(args, ["-e", "--exclude"]);
      let force = 0, wide = false;
      for (const f of s.flags) {
        if (hasFlag([f], ["--force"], "")) force++;
        for (const c of shortCluster(f)) { if (c === "f") force++; if (c === "x" || c === "X") wide = true; }
      }
      if (force >= 2 || wide) return no("clean", vars);
    }
    if (cmd === "push") {
      const s = split(args, ["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
      if (hasFlag(s.flags, ["--force", "--force-with-lease", "--force-if-includes", "--mirror", "--all", "--branches", "--delete", "--prune"], "fd")) return no("push_force", vars);
      const specs = operands(s).slice(1);
      if (specs.some((spec) => spec.startsWith("+") || spec.startsWith(":"))) return no("push_force", vars);
      if (own && specs.some((spec) => specHits(specTarget(spec), ctx.base))) return no("push_base", vars);
    }
    // 받아 오면서 이 저장소의 브랜치를 옮기는 꼴(`<원격> 가:나`). 원격 추적 ref 와 태그로 받는 것은 그대로 둔다.
    if (cmd === "fetch" || cmd === "pull") {
      const s = split(args.map((a) => a.replace(/^--refma?(?==|$)/, "--refmap")), ["--depth", "--deepen", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "--upload-pack", "--refmap", "-o", "--server-option", "--negotiation-tip", "--filter", ...(cmd === "pull" ? ["-s", "-X", "--strategy", "--strategy-option"] : [])]);
      const targets = [...operands(s).slice(1), ...(s.values["--refmap"] ?? [])].filter((spec) => spec.includes(":")).map(specTarget).filter((dst) => dst !== "");
      const moves = own ? targets.some((dst) => !/^(?:refs\/)?(?:remotes|tags)\//.test(dst)) || (cmd === "fetch" && hasFlag(s.flags, ["--update-head-ok"], "u"))
        : targets.some((dst) => specHits(dst, ctx.base) || specHits(dst, "iamceo/") || /^(?:(?:refs\/)?heads\/|refs\/)?iamceo\//.test(dst));
      if (moves) return no("refs", vars);
    }
    if (["update-ref", "filter-branch", "filter-repo", "prune"].includes(cmd)) return no("refs", vars);
    if (cmd === "replace" && !(args.length === 0 || args.includes("-l") || args.includes("--list"))) return no("refs", vars);
    if (cmd === "gc" && args.some((a) => a.startsWith("--prune"))) return no("refs", vars);
    if (cmd === "reflog" && ["expire", "delete"].includes(first)) return no("refs", vars);
    if (cmd === "symbolic-ref" && !isRead(cmd, args)) return no("refs", vars);
    if (cmd === "config") {
      const form = configForm(args);
      if (form.write && own) return no("config_own", vars);
      if (form.write && SHARED_CONFIG_KEYS.some((prefix) => form.key.toLowerCase().startsWith(prefix))) return no("config_shared", vars);
    }
    if (cmd === "remote" && !isRead(cmd, args)) return no(own ? "config_own" : "config_shared", vars);
    if (cmd === "branch" && !branchList(args)) {
      if (own) return no("branch_own", vars);
      const s = split(args, BRANCH_VALUED);
      if (hasFlag(s.flags, ["--delete", "--move", "--copy", "--force"], "dDmMcCf")) {
        const targets = operands(s);
        const moving = hasFlag(s.flags, ["--move", "--copy"], "mMcC");
        if (moving && targets.length < 2) targets.push(within(at, P.trees) ? "" : (currentBranch(P.common) ?? ctx.base));
        if (targets.some((t) => branchName(t).startsWith("iamceo/") || branchName(t) === ctx.base)) return no("branch_shared", vars);
      }
    }
    if (own) {
      if (cmd === "switch") {
        const s = split(args, ["-c", "-C", "--create", "--force-create", "--orphan"]);
        const creating = hasFlag(s.flags, ["--create", "--force-create", "--orphan", "--detach"], "cCd");
        const names = operands(s);
        if (creating || names.length > 1 || (names.length === 1 && names[0] !== ctx.branch)) return no("branch_own", vars);
      }
      if (cmd === "checkout") {
        const s = split(args, ["-b", "-B", "--orphan", "--conflict", "--pathspec-from-file"]);
        if (hasFlag(s.flags, ["--orphan", "--detach"], "bB")) return no("branch_own", vars);
        if (s.after === null && s.positional.length > 0 && !(s.positional.length === 1 && s.positional[0] === ctx.branch)) return no("branch_own", vars);
      }
      if (cmd === "pull") return no("pull", vars);
      if (["merge", "rebase", "cherry-pick", "reset"].includes(cmd)) {
        const valued = cmd === "merge" ? ["-m", "-F", "-s", "-X", "--strategy", "--strategy-option", "--into-name", "--file", "--message", "--cleanup"]
          : cmd === "rebase" ? ["-s", "-X", "--strategy", "--strategy-option", "--onto", "-x", "--exec"]
          : cmd === "cherry-pick" ? ["-m", "--mainline", "-s", "-X", "--strategy", "--strategy-option", "--cleanup"] : ["--pathspec-from-file"];
        const s = split(args, valued);
        // reset 의 `--` 뒤는 경로다(`git reset -- a.txt`). merge·rebase·cherry-pick 의 `--` 뒤는 대상이다(`git merge -- origin/main`).
        const targets = [...(cmd === "reset" ? s.positional : operands(s)), ...(s.values["--onto"] ?? [])];
        const fromBase = (t: string): boolean => cmd === "merge" && !!ctx.upstream && [ctx.upstream, "remotes/" + ctx.upstream, "refs/remotes/" + ctx.upstream].includes(t);
        if (targets.some((t) => remoteTarget(t, ctx) && !fromBase(t))) return no("remote_ref", vars);
      }
      if (cmd === "add" && hasFlag(split(args, ["--chmod", "--pathspec-from-file"]).flags, ["--force"], "f")) return no("add_force", vars);
      if (!within(at, P.own) && !isRead(cmd, args)) return no("outside_own", vars);
    } else if (!free && within(at, P.trees) && !isRead(cmd, args)) return no("write_shared", vars);
    return ok;
  };

  // ---- rm ----
  /**
   * dir 에서 target 으로 갈 자리. `$PWD`·`$HOME` 은 풀고, 그 밖의 변수·명령 치환이 든 경로는 어디인지 모르는 폴더(UNKNOWN_DIR)로 본다:
   * 그 아래의 상대 경로 판정은 프로젝트 밖이라 통과한다(오탐보다 놓침, 머리말). 절대 경로로 가면 다시 안다.
   */
  const moved = (dir: string, target: string): string => {
    const path = target.replace(/^\$(?:PWD|\{PWD\})(?=\/|$)/, dir).replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, deps.home);
    return /[$`]/.test(path) ? UNKNOWN_DIR : resolve(dir, path);
  };
  const judgeRm = (words: string[], dir: string, ctx: GitGuardCtx): GuardVerdict => {
    const s = split(words.slice(1), []);
    const P = places(ctx);
    // 자기 작업본의 .git 은 파일이라 -r 없이도 지워지고 옮겨진다. 연결이 끊기면 그 안의 git 명령이 본판을 본다.
    const own = P.own === null ? undefined : [...s.positional, ...(s.after ?? [])].find((t) => real(moved(dir, t)) === P.own + "/.git");
    if (own !== undefined) return no("rm_repo", { target: own });
    // trash(macOS 의 /usr/bin/trash)는 옵션 없이도 폴더를 통째로 휴지통에 옮기므로 rm -r 과 같게 본다.
    const name = nameOf(words[0]!);
    if (name === "mv" || (name !== "trash" && !hasFlag(s.flags, ["--recursive"], "rR"))) return ok;
    for (const target of [...s.positional, ...(s.after ?? [])]) {
      const p = real(moved(dir, target));
      const parent = parentOf(p);
      const protectedPath = within(P.common, p) || within(p, P.common) || p === P.trees
        || (parent === P.trees && nameOf(p) !== ".out") || (!!P.own && p === P.own + "/.git");
      // 본판의 소스를 통째로 지우는 것도 막는다(own 은 Edit·Write 로도 본판을 고치지 못한다). `<본판>/*` 는 본판 자체로 본다.
      const made = selfMade(p, ctx, P);
      const base = P.own !== null && ctx.profile === "own" && within(p.replace(/\/\*+$/, ""), P.project) && !within(p, P.own) && !within(p, P.out) && (made === null || made === p);
      if (protectedPath || base) return no("rm_repo", { target });
    }
    return ok;
  };

  // ---- 셸 명령 글 ----
  interface Piece {
    words?: string[]; bad?: boolean; paren?: string;
    /** deep 으로 읽을 때만: 명령 치환 안의 글과, 이 조각에 준 here-document 의 글. */
    subs?: string[]; docs?: string[];
  }
  const skipHeredocs = (text: string, start: number, delims: string[], docs?: string[][]): number => {
    let i = start;
    for (let n = 0; n < delims.length; n++) {
      const strip = delims[n]![0] === "-", word = delims[n]!.slice(1), from = i;
      for (;;) {
        if (docs) docs[n]![0] = text.slice(from, i);
        if (i >= text.length) return text.length;
        const nl = text.indexOf("\n", i);
        const line = text.slice(i, nl < 0 ? text.length : nl);
        i = nl < 0 ? text.length : nl + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === word) break;
      }
    }
    return i;
  };
  /** `$(` 의 여는 괄호 자리와 짝인 닫는 괄호. 인용부호와 here-document 안은 세지 않는다. 없으면 -1. */
  const closeOf = (text: string, open: number): number => {
    let depth = 0, docs: string[] = [];
    for (let i = open; i < text.length; i++) {
      const c = text[i]!;
      if (c === "\\") { i++; continue; }
      if (c === "'") { const end = text.indexOf("'", i + 1); if (end < 0) return -1; i = end; continue; }
      if (c === "\"") {
        for (i++; i < text.length && text[i] !== "\""; i++) {
          if (text[i] === "\\") i++;
          else if (text[i] === "$" && text[i + 1] === "(") { const end = closeOf(text, i + 1); if (end < 0) return -1; i = end; }
        }
        continue;
      }
      const doc = c === "<" && text[i + 1] === "<" && text[i + 2] !== "<" ? /^<<(-?)[ \t]*(['"\\]?)([^\s;&|<>()'"]+)\2/.exec(text.slice(i, i + 200)) : null;
      if (doc) { docs.push((doc[1] ? "-" : "+") + doc[3]); i += doc[0].length - 1; continue; }
      if (c === "\n" && docs.length) { i = skipHeredocs(text, i + 1, docs) - 1; docs = []; continue; }
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return i;
    }
    return -1;
  };
  /** deep: 명령 치환과 here-document 의 글을 조각에 담고, 치환을 통째로 한 낱말로 읽는다(추천안으로 먼저 하는 동안의 판정만 쓴다). 아니면 예전 그대로다. */
  const lex = (text: string, deep = false): Piece[] => {
    const out: Piece[] = [];
    let words: string[] = [], word = "", has = false, bad = false, skipNext = false;
    let heredocs: string[] = [], bodies: string[][] = [], subs: string[] = [], docs: string[] = [];
    /** 이 자리의 명령 치환을 담고 그 끝 다음 자리를 준다. 치환이 아니거나 끝을 못 찾으면 -1. */
    const taken = (i: number): number => {
      if (!deep) return -1;
      const open = text[i] === "`" ? i + 1 : text[i] === "$" && text[i + 1] === "(" ? i + 2 : -1;
      if (open < 0) return -1;
      const close = text[i] === "`" ? text.indexOf("`", open) : closeOf(text, open - 1);
      if (close < 0) return -1;
      subs.push(text.slice(open, close));
      return close + 1;
    };
    const pushWord = () => {
      if (has) { if (skipNext) skipNext = false; else words.push(word); }
      word = ""; has = false;
    };
    const end = () => {
      pushWord();
      if (words.length || bad) out.push(deep ? { words, bad, subs, docs } : { words, bad });
      words = []; bad = false; skipNext = false; subs = []; docs = [];
    };
    let i = 0;
    while (i < text.length) {
      const c = text[i]!;
      if (c === "\\") {
        if (text[i + 1] === "\n") { i += 2; continue; }
        word += text[i + 1] ?? ""; has = true; i += 2; continue;
      }
      if (c === "'") {
        const close = text.indexOf("'", i + 1);
        if (close < 0) { bad = true; word += text.slice(i + 1); has = true; i = text.length; continue; }
        word += text.slice(i + 1, close); has = true; i = close + 1; continue;
      }
      if (c === "\"") {
        let j = i + 1, s = "";
        while (j < text.length && text[j] !== "\"") {
          if (text[j] === "\\" && j + 1 < text.length && "\"\\$`\n".includes(text[j + 1]!)) { if (text[j + 1] !== "\n") s += text[j + 1]; j += 2; continue; }
          if (text[j] === "`" || (text[j] === "$" && text[j + 1] === "(")) {
            bad = true;
            const next = taken(j);
            if (next > 0) { s += "$()"; j = next; continue; }
          }
          s += text[j]; j++;
        }
        if (j >= text.length) bad = true;
        word += s; has = true; i = j + 1; continue;
      }
      if (c === "`" || (c === "$" && text[i + 1] === "(")) {
        bad = true; has = true;
        const next = taken(i);
        if (next > 0) { word += "$()"; i = next; continue; }
        word += c; i++; continue;
      }
      if (c === "#" && !has) { const nl = text.indexOf("\n", i); i = nl < 0 ? text.length : nl; continue; }
      if (c === "\n") {
        end(); i++;
        if (heredocs.length) { i = skipHeredocs(text, i, heredocs, deep ? bodies : undefined); heredocs = []; bodies = []; }
        continue;
      }
      if (c === " " || c === "\t" || c === "\r") { pushWord(); i++; continue; }
      if (c === "&" && text[i + 1] === ">") { pushWord(); i += 2; if (text[i] === ">") i++; skipNext = true; continue; }
      if (c === ";" || c === "&" || c === "|") { end(); i += text[i + 1] === c ? 2 : 1; if (c === "|" && text[i] === "&") i++; continue; }
      if (c === "(" || c === ")") { end(); out.push({ paren: c }); i++; continue; }
      if (c === ">" || c === "<") {
        if (has && /^\d+$/.test(word)) { word = ""; has = false; } else pushWord();
        if (c === "<" && text[i + 1] === "<" && text[i + 2] === "<") { i += 3; skipNext = true; continue; }
        if (c === "<" && text[i + 1] === "<") {
          let j = i + 2;
          const strip = text[j] === "-";
          if (strip) j++;
          while (text[j] === " " || text[j] === "\t") j++;
          let delim = "";
          while (j < text.length && !/[\s;&|<>()]/.test(text[j]!)) { if (!"'\"\\".includes(text[j]!)) delim += text[j]; j++; }
          heredocs.push((strip ? "-" : "+") + delim);
          bodies.push(docs);
          i = j; continue;
        }
        i++;
        if (text[i] === ">" || text[i] === "&" || text[i] === "|") i++;
        skipNext = true; continue;
      }
      if ((c === "{" || c === "}") && !has && /^[\s;]?$/.test(text[i + 1] ?? "")) { i++; continue; }
      word += c; has = true; i++;
    }
    end();
    return out;
  };
  const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
  const assign = (word: string, into: Record<string, string | undefined>): void => {
    const eq = word.indexOf("=");
    into[word.slice(0, eq)] = word.slice(eq + 1);
  };
  // 조각 첫머리에서 벗기는 셸 예약어(`if …; then git stash; fi`·`! git stash`·`for …; do git branch -D …; done` 의 git 을 git 으로 본다).
  const KEYWORDS = ["then", "do", "else", "elif", "if", "while", "until", "!"];
  // xargs 가 표준 입력에서 붙이는 인자 자리(무엇이 올지 모르므로 작업본 브랜치일 수 있다고 본다: `… | xargs git branch -D`).
  const STDIN_ARG = "iamceo/<stdin>";
  // xargs 의 값 받는 옵션(BSD·GNU). 값이 붙은 꼴(-n1·-I{})은 그 칸 하나로 끝난다.
  const XARGS_VALUED = ["-E", "-I", "-J", "-L", "-n", "-P", "-R", "-S", "-s", "-a", "-d"];
  /** xargs 와 그 옵션을 벗긴다. 바꿀 글(-I·-J·-i·--replace)이 있으면 그 자리를, 없으면 끝에 표준 입력 인자 자리를 둔다. */
  const stripXargs = (words: string[]): void => {
    words.shift();
    let replace: string | null = null;
    while (words.length && words[0]!.startsWith("-") && words[0] !== "-") {
      const flag = words.shift()!;
      if (flag === "--") break;
      if (flag.startsWith("--")) {
        if (flag === "--replace" || flag.startsWith("--replace=")) replace = flag.includes("=") ? flag.slice(flag.indexOf("=") + 1) : "{}";
        else if (!flag.includes("=") && ["--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-chars", "--max-lines", "--eof", "--process-slot-var"].includes(flag)) words.shift();
        continue;
      }
      const letter = flag.slice(0, 2);
      if (letter === "-i") { replace = flag.length > 2 ? flag.slice(2) : "{}"; continue; }
      if (!XARGS_VALUED.includes(letter)) continue;
      const value = flag.length > 2 ? flag.slice(2) : (words.shift() ?? "");
      if (letter === "-I" || letter === "-J") replace = value;
    }
    if (!words.length) return;
    if (replace) {
      for (let i = 1; i < words.length; i++) words[i] = words[i]!.split(replace).join(STDIN_ARG);
    } else words.push(STDIN_ARG);
  };
  /** timeout·gtimeout 과 그 옵션, 시간 인자 하나를 벗긴다. */
  const stripTimeout = (words: string[]): void => {
    words.shift();
    while (words.length && words[0]!.startsWith("-") && words[0] !== "-") {
      const flag = words.shift()!;
      if (flag === "--") break;
      if (flag === "-s" || flag === "-k" || flag === "--signal" || flag === "--kill-after") words.shift();
    }
    words.shift();
  };
  /** 뒤에 실제 명령이 오는 것과, 저마다 값을 따로 받는 옵션(짧은 글자, 긴 이름). */
  const PREFIXES: Record<string, { short: string; long: string[] } | undefined> = {
    command: { short: "", long: [] }, nohup: { short: "", long: [] }, exec: { short: "a", long: [] }, nice: { short: "n", long: ["--adjustment"] },
    time: { short: "of", long: ["--output", "--format"] }, gtime: { short: "of", long: ["--output", "--format"] }, caffeinate: { short: "tw", long: [] },
    xcrun: { short: "", long: ["-sdk", "--sdk", "-toolchain", "--toolchain"] },
    sudo: { short: "ughpCDRTUrt", long: ["--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--chroot", "--command-timeout", "--other-user", "--role", "--type"] },
  };
  /** 조각 첫머리의 셸 예약어와, 뒤에 실제 명령이 오는 것(env·nice·timeout·xargs…)을 벗긴다. 앞붙인 변수는 local 에 담고, env -u 는 env 에서도 뺀다. env -C 로 옮긴 폴더들을 돌려준다. */
  const peel = (words: string[], local: Record<string, string | undefined>, env: Record<string, string | undefined>): string[] => {
    const hops: string[] = [];
    for (let loops = 0; words.length && loops < 8; loops++) {
      const head = nameOf(words[0]!);
      if (KEYWORDS.includes(words[0]!)) {
        words.shift();
        while (words.length && ASSIGN.test(words[0]!)) assign(words.shift()!, local);
        continue;
      }
      if (head === "timeout" || head === "gtimeout") { stripTimeout(words); continue; }
      if (head === "xargs") { stripXargs(words); continue; }
      if (head === "env") {
        words.shift();
        while (words.length) {
          const w = words[0]!;
          if (w === "-u" || w === "--unset") { delete local[words[1] ?? ""]; delete env[words[1] ?? ""]; words.splice(0, 2); continue; }
          const hop = /^(?:-[i0v]*C|--chdir=?)(.*)$/.exec(w);
          if (hop) { hops.push(hop[1] || (words[1] ?? ".")); words.splice(0, hop[1] ? 1 : 2); continue; }
          if (w === "-P") { words.splice(0, 2); continue; }
          if (w.startsWith("-")) { words.shift(); continue; }
          if (ASSIGN.test(w)) { assign(words.shift()!, local); continue; }
          break;
        }
        continue;
      }
      const valued = Object.hasOwn(PREFIXES, head) ? PREFIXES[head] : undefined;
      if (valued) {
        words.shift();
        while (words.length && words[0]!.startsWith("-") && words[0] !== "-") {
          const flag = words.shift()!;
          if (flag === "--") break;
          // 값이 붙어 있지 않은 옵션이면 다음 낱말은 명령이 아니라 값이다. 묶어 쓴 짧은 옵션(-lo 파일)은 값을 받는 글자가 마지막일 때만 그렇다.
          if (valued.long.includes(flag) || (!flag.startsWith("--") && [...flag.slice(1)].findIndex(letter => valued.short.includes(letter)) === flag.length - 2)) words.shift();
        }
        continue;
      }
      break;
    }
    return hops;
  };
  // 알려진 배포·공개 명령. 도구 이름과 옵션이 아닌 낱말을 한 칸씩 띄워 이은 글의 앞머리로 본다.
  const RELEASES = [
    /^(?:vercel|fastlane|altool|notarytool|surge|semantic-release|release-it)(?= |$)/,
    /^gh release(?! (?:list|ls|view|download|verify|verify-asset)(?: |$))(?= |$)/, /^gh (?:pr merge|workflow run)(?= |$)/,
    /^(?:npm|pnpm|yarn|bun) (?:npm publish|(?:run |run-script )?(?:publish|deploy|release)(?::\S*)?)(?= |$)/, /^make (?:deploy|publish)(?= |$)/,
    /^(?:lerna|changeset|cargo|poetry|uv|twine|gem|vsce|ovsx|jsr|clasp|amplify) (?:publish|upload|push|deploy)(?= |$)/, /^(?:flutter|dart) pub publish(?= |$)/, /^pod trunk push(?= |$)/,
    /^firebase(?:-tools)? (?:deploy|hosting:(?:channel:deploy|clone)|appdistribution:distribute)(?= |$)/, /^wrangler (?:\S+ )?(?:deploy|publish|rollback)(?= |$)/,
    /^supabase (?:db push|functions deploy|config push|secrets set)(?= |$)/, /^eas(?:-cli)? (?:submit|update|deploy)(?= |$)/,
    /^(?:netlify|netlify-cli|ntl|fly|flyctl|cdk|aws-cdk|sam|serverless|sls|sst|railway) (?:deploy|up|redeploy)(?= |$)/, /^heroku (?:container:release|releases:rollback|pipelines:promote)(?= |$)/,
    /^gcloud (?:\S+ ){0,2}(?:deploy|submit)(?= |$)/, /^aws (?:s3 (?:sync|cp|mv)(?= \S+ s3:)|s3 rm|cloudformation deploy|lambda update-function-code|deploy create-deployment)(?= |$)/,
    /^(?:docker|podman) (?:image )?push(?= |$)/, /^(?:terraform|tofu) (?:apply|destroy)(?= |$)/, /^pulumi (?:up|destroy)(?= |$)/, /^helm (?:install|upgrade|uninstall|rollback)(?= |$)/,
    /^kubectl (?:apply|rollout (?:restart|undo)|set image)(?= |$)/, /^prisma migrate deploy(?= |$)/, /^goreleaser release(?= |$)/, /^mvnw? (?:\S+ )*deploy(?= |$)/,
    /^gradlew? (?:\S+ )*\S*(?:publish(?!ToMavenLocal)|appDistributionUpload)\w*(?= |$)/,
  ];
  // 값을 다음 칸에 받는 옵션. 여기 없는 옵션의 값은 낱말로 남는다(놓칠 수 있다).
  const RELEASE_VALUED = ["-R", "--repo", "--prefix", "-w", "--workspace", "--registry", "--tag", "-C", "--dir", "--cwd", "--filter", "-F", "--access", "--otp", "--project", "-P", "--profile", "--region", "-c", "--config", "--env", "-e", "-n", "--namespace", "--context"];
  /** 알려진 배포·공개 명령이면 그 이름. npx·pnpm dlx·yarn·bun run·bundle exec 처럼 도구를 대신 돌리는 것은 벗기고 본다. */
  const releaseOf = (words: string[]): string | null => {
    let plain: string[] = [];
    for (let i = 0; i < words.length; i++) { const w = words[i]!; if (i && RELEASE_VALUED.includes(w) && !(w === "-w" && nameOf(words[0]!) === "pnpm")) i++; else if (!w.startsWith("-")) plain.push(w); }
    for (let i = 0; i < 4 && plain.length; i++) {
      const program = nameOf(plain[0]!).replace(/@[^@/]*$/, ""), line = [program, ...plain.slice(1)].join(" ");
      for (const release of RELEASES) { const found = release.exec(line); if (found) return found[0]; }
      if (program === "wrangler" && plain[1] === "d1" && words.includes("--remote")) return "wrangler d1 --remote";
      if (/^eas(?:-cli)?$/.test(program) && words.some((w) => w.startsWith("--auto-submit"))) return "eas --auto-submit";
      const next = plain[1] ?? "";
      if (["npx", "bunx", "pnpx"].includes(program)) plain = plain.slice(1);
      else if (program === "bundle" && next === "exec") plain = plain.slice(2);
      else if (["npm", "pnpm", "yarn", "bun"].includes(program)) plain = next === "workspace" ? [program, ...plain.slice(3)] : plain.slice(["run", "run-script", "exec", "dlx", "x"].includes(next) ? 2 : 1);
      else return null;
    }
    return null;
  };
  /**
   * 추천안으로 먼저 하는 동안 밖으로 내보내는 명령(git push·알려진 배포)이면 그 이름. 이때만은 놓침보다 오탐을 고른다: 인자를 풀지 못한 조각도 앞 낱말로 보고,
   * 명령 치환·셸에 글로 준 명령(sh -c·here-document)·eval 안도 읽는다. 스크립트·Makefile·package.json 안에 숨은 것은 알아보지 못한다.
   */
  const outgoing = (text: string, depth = 0): string | null => {
    if (depth > 6) return null;
    for (const piece of lex(text, true)) {
      for (const sub of piece.subs ?? []) { const found = outgoing(sub, depth + 1); if (found) return found; }
      const words = (piece.words ?? []).slice(), local: Record<string, string | undefined> = {};
      while (words.length && ASSIGN.test(words[0]!)) words.shift();
      // 어디 있는지만 묻는다: command -v vercel, xcrun --find altool.
      if (["command", "xcrun"].includes(words[0] ?? "") && /^(?:-[vVfh]|--(?:find|show|help))/.test(words[1] ?? "")) continue;
      peel(words, local, {});
      if (!words.length) continue;
      const name = nameOf(words[0]!);
      const git = parseGit(words, UNKNOWN_DIR, {});
      if (git && sendsOut(git.cmd, git.args)) return "git " + git.cmd;
      let inner: (string | undefined)[] = [];
      if (name === "eval") inner = [words.slice(1).join(" ")];
      else if (["sh", "bash", "zsh", "dash", "ksh"].includes(name)) {
        const at = words.findIndex((w, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
        inner = at > 0 ? [words.slice(at + 1).find((w) => !w.startsWith("-"))] : piece.docs ?? [];
      }
      for (const one of inner) { const found = one ? outgoing(one, depth + 1) : null; if (found) return found; }
      const release = releaseOf(words);
      if (release) return release;
    }
    return null;
  };
  const judgeShell = (command: string, cwd: string, ctx: GitGuardCtx): GuardVerdict => {
    if (typeof command !== "string" || !command) return ok;
    if (ctx.provisional) {
      const cmd = outgoing(command);
      if (cmd) return no("provisional", { worktree: "", branch: ctx.branch ?? "", base: ctx.base, cmd, decision: ctx.provisional });
    }
    let dir = cwd;
    // 이전 폴더(OLDPWD, `cd -`)와 pushd 쌓기(지금 폴더는 빼고 위가 앞). 이 명령 글 앞의 것은 모른다(null·빈 쌓기): 그때 `cd -`·popd 는 폴더를 그대로 둔다.
    let prev: string | null = null;
    let dirs: string[] = [];
    let env: Record<string, string | undefined> = {};
    const stack: { dir: string; prev: string | null; dirs: string[]; env: Record<string, string | undefined> }[] = [];
    const go = (next: string): void => { prev = dir; dir = next; };
    for (const piece of lex(command)) {
      if (piece.paren === "(") { stack.push({ dir, prev, dirs: dirs.slice(), env: { ...env } }); continue; }
      if (piece.paren === ")") { const back = stack.pop(); if (back) { dir = back.dir; prev = back.prev; dirs = back.dirs; env = back.env; } continue; }
      if (piece.bad || !piece.words) {
        // `cd $(mktemp -d)` 처럼 풀지 못한 폴더로 갔다. 그 뒤의 상대 경로 명령은 어디인지 모른다.
        const head = piece.words?.find((w) => !ASSIGN.test(w) && !KEYWORDS.includes(w));
        if (head === "cd" || head === "pushd") go(UNKNOWN_DIR);
        continue;
      }
      const words = piece.words.slice();
      const local: Record<string, string | undefined> = {};
      while (words.length && ASSIGN.test(words[0]!)) assign(words.shift()!, local);
      if (!words.length) { Object.assign(env, local); continue; }
      const here = peel(words, local, env).reduce(moved, dir);
      if (!words.length) continue;
      const name = nameOf(words[0]!);
      if (name === "export") { for (const w of words.slice(1)) if (ASSIGN.test(w)) assign(w, env); continue; }
      if (name === "unset") { for (const w of words.slice(1)) delete env[w]; continue; }
      if (name === "cd") {
        const target = words.slice(1).find((w) => w === "-" || !w.startsWith("-"));
        if (target === "-") { if (prev !== null) go(prev); continue; }
        go(target === undefined ? deps.home : moved(dir, target));
        continue;
      }
      if (name === "dirs") { if (words.includes("-c")) dirs = []; continue; }
      if (name === "pushd" || name === "popd") {
        const rest = words.slice(1).filter((w) => w !== "--");
        const noCd = rest.includes("-n");
        const arg = rest.find((w) => w !== "-n");
        const full = [dir, ...dirs];
        // +N·-N: 쌓기(지금 폴더가 0)에서 왼쪽·오른쪽으로 센 자리.
        const at = arg !== undefined && /^[+-]\d+$/.test(arg) ? (arg[0] === "+" ? Number(arg.slice(1)) : full.length - 1 - Number(arg.slice(1))) : null;
        if (name === "pushd") {
          if (at !== null) {
            if (at >= 0 && at < full.length) { const turned = full.slice(at).concat(full.slice(0, at)); if (turned[0] !== dir) go(turned[0]!); dirs = turned.slice(1); }
            continue;
          }
          if (arg === undefined) { if (dirs.length) { const top = dirs[0]!; dirs = [dir, ...dirs.slice(1)]; go(top); } continue; }
          const next = arg === "-" ? prev : moved(dir, arg);
          if (next === null) continue;
          if (noCd) { dirs = [next, ...dirs]; continue; }
          dirs = [dir, ...dirs];
          go(next);
          continue;
        }
        if (at !== null && at !== 0) {
          if (at > 0 && at < full.length) { full.splice(at, 1); dirs = full.slice(1); }
          continue;
        }
        if (!dirs.length) continue;
        const top = dirs[0]!;
        dirs = dirs.slice(1);
        if (!noCd) go(top);
        continue;
      }
      if (name === "git") { const verdict = judgeArgv(words, here, ctx, { ...env, ...local }); if (!verdict.ok) return verdict; continue; }
      if (name === "rm" || name === "mv" || name === "trash") { const verdict = judgeRm(words, here, ctx); if (!verdict.ok) return verdict; continue; }
    }
    return ok;
  };

  // ---- 파일 쓰기·하위 에이전트 ----
  const judgeWrite = (path: string, ctx: GitGuardCtx, cwd?: string): GuardVerdict => {
    if (typeof path !== "string" || !path) return ok;
    const P = places(ctx);
    const p = real(resolve(cwd || P.own || P.project, path));
    if (within(p, P.common)) return no("write_git", {});
    if (ctx.profile === "own") {
      if (P.own && p === P.own + "/.git") return no("write_git", {});
      if (within(p, P.own) || within(p, P.out) || selfMade(p, ctx, P)) return ok;
      if (within(p, P.trees)) return no("write_other", {});
      if (within(p, P.project)) return no("write_base", { suggest: (P.own ?? P.project) + p.slice(P.project.length) });
      return ok;
    }
    return within(p, P.trees) && !selfMade(p, ctx, P) ? no("write_shared", {}) : ok;
  };
  const judgeAgent = (input: { isolation?: unknown; cwd?: unknown }, ctx: GitGuardCtx, cwd?: string): GuardVerdict => {
    const P = places(ctx);
    if (input && (input.isolation === "worktree" || input.isolation === "remote")) return no("agent_isolation", {});
    if (input && typeof input.cwd === "string" && input.cwd) {
      const p = real(resolve(cwd || P.own || P.project, input.cwd));
      if (ctx.profile === "own" && !within(p, P.own) && !selfMade(p, ctx, P)) return no("agent_cwd_own", { worktree: P.own ?? P.project });
      if (ctx.profile === "shared" && within(p, P.trees) && !selfMade(p, ctx, P)) return no("agent_cwd_shared", {});
    }
    return ok;
  };
  const judgeTool = (name: string, input: Record<string, unknown>, cwd: string, ctx: GitGuardCtx): GuardVerdict => {
    const value = input && typeof input === "object" ? input : {};
    switch (name) {
      case "Bash": return typeof value.command === "string" ? judgeShell(value.command, cwd, ctx) : ok;
      case "Edit": case "Write": case "MultiEdit": return judgeWrite(value.file_path as string, ctx, cwd);
      case "NotebookEdit": return judgeWrite(value.notebook_path as string, ctx, cwd);
      case "Agent": case "Task": return judgeAgent(value, ctx, cwd);
      case "EnterWorktree": case "ExitWorktree": return no("worktree", { worktree: "", branch: "", base: ctx.base, cmd: "" });
      default: return ok;
    }
  };
  return { judgeArgv, judgeShell, judgeWrite, judgeAgent, judgeTool };
}

// ---- 서버 쪽 ----

/** 까닭 → 문구 코드(server-text). */
const GUARD_TEXT_CODES: Record<GuardReason | "prefix", ServerTextCode> = {
  prefix: "worktree.guard_prefix", stash: "worktree.guard_stash", worktree: "worktree.guard_worktree", worktree_remove: "worktree.guard_worktree_remove", agent_isolation: "worktree.guard_agent_isolation",
  agent_cwd_own: "worktree.guard_agent_cwd_own", agent_cwd_shared: "worktree.guard_agent_cwd_shared", clone: "worktree.guard_clone", clean: "worktree.guard_clean",
  push_force: "worktree.guard_push_force", push_base: "worktree.guard_push_base", refs: "worktree.guard_refs", config_own: "worktree.guard_config_own",
  config_shared: "worktree.guard_config_shared", dash_c: "worktree.guard_dash_c", repo_env_own: "worktree.guard_repo_env_own", repo_env_shared: "worktree.guard_repo_env_shared",
  branch_own: "worktree.guard_branch_own", branch_shared: "worktree.guard_branch_shared", pull: "worktree.guard_pull", remote_ref: "worktree.guard_remote_ref",
  add_force: "worktree.guard_add_force", outside_own: "worktree.guard_outside_own", rm_repo: "worktree.guard_rm_repo", write_base: "worktree.guard_write_base",
  write_other: "worktree.guard_write_other", write_shared: "worktree.guard_write_shared", write_git: "worktree.guard_write_git",
  provisional: "worktree.guard_provisional",
};

/** 그 언어의 까닭 틀(server-text 의 worktree.guard_*). 훅 설정 파일에 박는다(틀 안의 {…} 는 판정이 채운다). */
export function guardTexts(lang: TextLang): GuardTexts {
  const out = {} as GuardTexts;
  for (const [code, key] of Object.entries(GUARD_TEXT_CODES)) out[code as GuardReason | "prefix"] = SERVER_TEXTS[key][lang];
  return out;
}

const guards = new Map<TextLang, GitGuard>();
const serverDeps: GitGuardDeps = { realpath: (path) => realpathSync(path), home: homedir(), readFile: (path) => readFileSync(path, "utf8") };
function serverGuard(lang: TextLang): GitGuard {
  let guard = guards.get(lang);
  if (!guard) { guard = gitGuardFactory(serverDeps, guardTexts(lang)); guards.set(lang, guard); }
  return guard;
}

/** git argv(argv[0] 이 git) 판정. dir 은 명령을 부른 폴더, env 는 그 명령이 받는 환경(앞붙인 변수 포함). */
export function judgeArgv(argv: string[], dir: string, ctx: GitGuardCtx, env: Record<string, string | undefined> = {}, lang: TextLang = "ko"): GuardVerdict {
  return serverGuard(lang).judgeArgv(argv, dir, ctx, env);
}
/** 셸 명령 글 판정(`&&`·`;`·`|`·줄바꿈으로 나누고, cd·`cd -`·pushd·popd·export·앞붙인 변수를 따라간다. `( … )` 안의 것은 닫을 때 되돌린다). */
export function judgeShell(command: string, cwd: string, ctx: GitGuardCtx, lang: TextLang = "ko"): GuardVerdict {
  return serverGuard(lang).judgeShell(command, cwd, ctx);
}
/** 파일 쓰기 도구의 경로 판정. */
export function judgeWrite(path: string, ctx: GitGuardCtx, cwd?: string, lang: TextLang = "ko"): GuardVerdict {
  return serverGuard(lang).judgeWrite(path, ctx, cwd);
}
/** Claude 하위 에이전트(Agent·Task) 입력 판정. */
export function judgeAgent(input: { isolation?: unknown; cwd?: unknown }, ctx: GitGuardCtx, cwd?: string, lang: TextLang = "ko"): GuardVerdict {
  return serverGuard(lang).judgeAgent(input, ctx, cwd);
}
/** Claude PreToolUse 도구 판정(훅 스크립트와 같은 길). */
export function judgeTool(name: string, input: Record<string, unknown>, cwd: string, ctx: GitGuardCtx, lang: TextLang = "ko"): GuardVerdict {
  return serverGuard(lang).judgeTool(name, input, cwd, ctx);
}

let selfChecked: boolean | null = null;
/**
 * 판정 함수의 글(toString())이 혼자서 도는가. 묶음·줄이기로 바깥 이름을 쓰게 바뀌었으면 스크립트가 판정하지 못한다.
 * 그때는 스크립트를 만들지 않는다(부르는 쪽이 막기 없이 띄우고 서버 기록에 남긴다).
 */
export function guardStandalone(): boolean {
  if (selfChecked !== null) return selfChecked;
  try {
    const standalone = new Function(`return (${gitGuardFactory.toString()});`)() as typeof gitGuardFactory;
    const deps: GitGuardDeps = { realpath: (path) => path, home: "/home/x" };
    const ctx: GitGuardCtx = { profile: "own", project: "/p", commonDir: "/p/.git", worktree: "/p/.worktrees/a", outDir: "/p/.worktrees/.out/a", branch: "iamceo/a", base: "main", remotes: ["origin"] };
    const texts = { prefix: "", stash: "s", write_base: "w {suggest}", remote_ref: "r" } as Record<string, string>;
    const probe = (guard: GitGuard) => JSON.stringify([guard.judgeShell("cd /p/.worktrees/a && git stash; git merge origin/main", "/p", ctx), guard.judgeShell("bash -c \"echo $(npx vercel)\"", "/p", { ...ctx, provisional: "d" }), guard.judgeWrite("/p/a.txt", ctx), guard.judgeTool("Bash", { command: "git status" }, "/p/.worktrees/a", ctx)]);
    selfChecked = probe(standalone(deps, texts)) === probe(gitGuardFactory(deps, texts));
  } catch { selfChecked = false; }
  return selfChecked;
}

/** 내용이 다를 때만 임시 파일 → rename 으로 바꾼다. */
function writePrivate(path: string, content: string, mode = 0o600): void {
  let same = false;
  try { same = readFileSync(path, "utf8") === content; } catch { /* 처음 */ }
  if (!same) {
    const tmp = `${path}.${crypto.randomUUID()}.tmp`;
    try { writeFileSync(tmp, content, { mode }); renameSync(tmp, path); }
    finally { try { unlinkSync(tmp); } catch { /* rename 성공 */ } }
  }
  chmodSync(path, mode);
}

export const GIT_GUARD_MARKER = "iamceo-git-guard";
export const GIT_SHIM_MARKER = "iamceo-git-shim";
/** Claude 훅 matcher(명세 W8). */
export const CLAUDE_GUARD_MATCHER = "Bash|Edit|Write|MultiEdit|NotebookEdit|Agent|Task|EnterWorktree|ExitWorktree";
/** 훅 스크립트가 스스로 끝나는 시간(ms). CLI 의 훅 제한(HOOK_TIMEOUT_SEC 5초)보다 짧다. */
const GUARD_SAFETY_MS = 3000;
const MAX_INPUT = 4 * 1024 * 1024;

/** 팀장별 설정 파일 `run/<팀장>.git-guard.json`. */
export function gitGuardConfigFile(runDir: string, memberId: string): string { return join(runDir, `${memberId}.git-guard.json`); }

/** 팀장별 설정 파일을 쓴다(0600). 경로를 돌려준다. */
export function writeGitGuardConfig(runDir: string, memberId: string, config: GitGuardConfig): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(memberId)) throw new Error("Invalid member id for git guard");
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const path = gitGuardConfigFile(runDir, memberId);
  writePrivate(path, `${JSON.stringify(config)}\n`);
  return path;
}

/** Claude PreToolUse 훅 스크립트(독립 JS). 막으면 deny JSON, 그 밖에는 출력 없이 0. 오류·시간 초과는 통과. */
const CLAUDE_SCRIPT = String.raw`
import { readFileSync, realpathSync, writeSync } from 'node:fs';
let finished = false;
const finish = (out) => {
  if (finished) return;
  finished = true;
  try { if (out) writeSync(1, out); } catch {}
  try { process.exit(0); } catch {}
};
process.on('uncaughtException', () => finish());
process.on('unhandledRejection', () => finish());
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGPIPE']) { try { process.on(signal, () => finish()); } catch {} }
setTimeout(() => finish(), SAFETY_MS);
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT) finish();
    chunks.push(Buffer.from(chunk));
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const name = input && typeof input.tool_name === 'string' ? input.tool_name : '';
  const toolInput = input && input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  // git·rm·mv·trash 가 없는 셸 명령은 판정하지 않는다(judgeShell 이 막는 낱말과 같아야 한다). 추천안으로 먼저 하는 동안에는 모두 본다(배포 명령).
  const usual = name !== 'Bash' || /(^|[^A-Za-z0-9_.-])(git|rm|mv|trash)([^A-Za-z0-9_-]|$)/.test(String(toolInput.command || ''));
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  if (!config || config.v !== 1 || !config.ctx || (!usual && !config.ctx.provisional)) finish();
  const guard = FACTORY({ realpath: (p) => realpathSync(p), home: process.env.HOME || '/', readFile: (p) => readFileSync(p, 'utf8') }, config.texts || {});
  const cwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : config.ctx.worktree || config.ctx.project;
  const verdict = guard.judgeTool(name, toolInput, cwd, config.ctx);
  if (verdict && verdict.ok === false) finish(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: String(verdict.reason).slice(0, 2000) } }));
} catch {}
finish();
`;

/** Codex git shim 의 판정 스크립트. 막으면 까닭 한 줄을 표준 출력에, 아니면 아무것도. 늘 0. */
const SHIM_SCRIPT = String.raw`
import { readFileSync, realpathSync, writeSync } from 'node:fs';
setTimeout(() => process.exit(0), SAFETY_MS);
try {
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  if (config && config.v === 1 && config.ctx) {
    const guard = FACTORY({ realpath: (p) => realpathSync(p), home: process.env.HOME || '/', readFile: (p) => readFileSync(p, 'utf8') }, config.texts || {});
    const env = {};
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) if (process.env[key]) env[key] = process.env[key];
    const verdict = guard.judgeArgv(['git', ...process.argv.slice(4)], process.argv[3] || process.cwd(), config.ctx, env);
    if (verdict && verdict.ok === false) writeSync(1, String(verdict.reason).replace(/\s+/g, ' ') + '\n');
  }
} catch {}
process.exit(0);
`;

export interface GuardScriptOptions {
  execPath?: string;
  /** 시험에서만 바꾼다. */
  safetyMs?: number;
}

function scriptContent(body: string, options: GuardScriptOptions): string {
  const safety = options.safetyMs ?? GUARD_SAFETY_MS;
  if (!Number.isSafeInteger(safety) || safety <= 0) throw new Error("Invalid git guard safety timeout");
  if (!guardStandalone()) throw new Error("git guard: judge function is not self-contained in this build");
  return `const SAFETY_MS = ${safety};\nconst MAX_INPUT = ${MAX_INPUT};\nconst FACTORY = ${gitGuardFactory.toString()};\n${body}`;
}

/** run/iamceo-git-guard.mjs(Claude 훅)를 쓴다. 경로를 돌려준다. */
export function writeGitGuardHook(runDir: string, options: GuardScriptOptions = {}): string {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const path = join(runDir, `${GIT_GUARD_MARKER}.mjs`);
  writePrivate(path, scriptContent(CLAUDE_SCRIPT, options));
  return path;
}

/**
 * Claude 의 --settings 에 합칠 PreToolUse 훅. 명령은
 * `cd <run> 2>/dev/null && BUN_BE_BUN=1 <실행 파일> --config=<빈 설정> --no-env-file <스크립트> <설정 파일> 2>/dev/null; exit 0` 이다.
 * 작업 폴더의 bunfig.toml·.env 를 읽지 않는다(bun-script.ts). 상대 경로면 던진다(부르는 쪽은 막기 없이 띄운다).
 */
export function claudeGitGuardHooks(input: { runDir: string; memberId: string; config: GitGuardConfig; timeoutSec: number } & GuardScriptOptions): Record<string, unknown> {
  if (!isAbsolute(input.runDir)) throw new Error("Git guard run directory must be absolute");
  const script = writeGitGuardHook(input.runDir, input);
  const configFile = writeGitGuardConfig(input.runDir, input.memberId, input.config);
  const command = `cd ${shellQuote(input.runDir)} 2>/dev/null && ${bunScriptCommand(input.execPath ?? process.execPath, input.runDir, script)} ${shellQuote(configFile)} 2>/dev/null; exit 0`;
  return { PreToolUse: [{ matcher: CLAUDE_GUARD_MATCHER, hooks: [{ type: "command", command, timeout: input.timeoutSec }] }] };
}

/**
 * Codex git shim: `run/gitshim/git`(셸 스크립트)과 판정 스크립트를 쓰고 shim 폴더를 돌려준다. 실행 환경의 PATH 앞에 이 폴더를 두고
 * IAMCEO_GIT_GUARD 에 설정 파일을 준다. shim 은 판정이 막으면 까닭을 표준 오류에 쓰고 1 로 끝나고, 아니면 PATH 에서 자기 폴더를 뺀 첫 git 을 exec 한다.
 * 판정 스크립트가 돌지 못하면(실행 파일이 사라짐 등) 막지 않는다.
 */
export function writeGitShim(runDir: string, options: GuardScriptOptions = {}): string {
  if (!isAbsolute(runDir)) throw new Error("Git shim run directory must be absolute");
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const script = join(runDir, `${GIT_SHIM_MARKER}.mjs`);
  writePrivate(script, scriptContent(SHIM_SCRIPT, options));
  const shimDir = join(runDir, "gitshim");
  mkdirSync(shimDir, { recursive: true, mode: 0o700 });
  const judge = bunScriptCommand(options.execPath ?? process.execPath, runDir, script);
  const shell = [
    "#!/bin/sh",
    "if [ -n \"${IAMCEO_GIT_GUARD:-}\" ] && [ -r \"$IAMCEO_GIT_GUARD\" ]; then",
    "  iamceo_pwd=$PWD",
    `  iamceo_reason=$(cd ${shellQuote(runDir)} 2>/dev/null && ${judge} "$IAMCEO_GIT_GUARD" "$iamceo_pwd" "$@" </dev/null 2>/dev/null)`,
    "  if [ -n \"$iamceo_reason\" ]; then",
    "    printf '%s\\n' \"$iamceo_reason\" >&2",
    "    exit 1",
    "  fi",
    "fi",
    `iamceo_self=${shellQuote(shimDir)}`,
    "set -f",
    "iamceo_ifs=$IFS",
    "IFS=:",
    "for iamceo_dir in $PATH; do",
    "  if [ -n \"$iamceo_dir\" ] && [ \"$iamceo_dir\" != \"$iamceo_self\" ] && [ -f \"$iamceo_dir/git\" ] && [ -x \"$iamceo_dir/git\" ]; then",
    "    IFS=$iamceo_ifs",
    "    exec \"$iamceo_dir/git\" \"$@\"",
    "  fi",
    "done",
    "IFS=$iamceo_ifs",
    "exec /usr/bin/git \"$@\"",
    "",
  ].join("\n");
  writePrivate(join(shimDir, "git"), shell, 0o700);
  return shimDir;
}
