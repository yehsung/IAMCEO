// 0.4.0(S4): 바뀐 파일 보기. 저장소를 읽기만 한다. 명세는 0.4.0 의 2-4.
//
// - git 은 WorktreeGit 의 읽기 모드로만 부른다. 요청 하나에 10초(CHANGES_TIMEOUT_MS)이고, 넘으면 일부만 보이지 않고 changes_timeout 이다.
// - 반영·올리기·PR 카드의 변경(mergeBrief, 범위 merge:<갈라진 곳>-<반영할 커밋>)은 커밋끼리 견준다. 작업 폴더에 다른 것이 checkout 돼 있어도 반영할 것을 보인다.
// - 저장소 설정에 적힌 외부 명령(fsmonitor·외부 diff·textconv·필터)이 서버 권한으로 돌지 않게 readDiffArgs 와 DIFF_FLAGS 를 늘 함께 쓴다.
//   필터가 걸린 파일(LFS 등)은 내용을 싣지 않고 binary 로 보인다.
// - 추적하지 않는 파일은 서버가 직접 읽는다. `git add` 를 쓰지 않는다. 링크·하드 링크·특수 파일·인증 정보 자리는 열지 않는다(local-files.ts 와 같은 규칙).
// - 목록에 없는 경로는 열 수 없다(404). 목록의 key 가 지금과 다르면 409 changes_stale.
// - 비밀로 보이는 값은 줄마다 가리고, 인증 정보 파일은 줄 수만 준다. '비밀 값으로 보이는 글'(SECRET_TEXT)에 걸린 값은 반드시 가려진다.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import { textRef } from "../shared/server-text.ts";
import type { ChangeFile, ChangeRisk, ChangeScope, ChangeSet, ChangeSource, DiffLine, FileDiff, Project, ReviewItemState, ReviewReq, WorktreeRecord } from "../shared/types.ts";
import { reviewRows, type ReviewLine } from "./review-notes.ts";
import { maskSecrets, MASK } from "./secret-mask.ts";
import { isInside, isSecretPath } from "./secret-paths.ts";
import { serverCards } from "./server-cards.ts";
import { ApiError, type Store } from "./store.ts";
import { worktreeOverlaps } from "./worktree-overlap.ts";
import { headBranch, revParse, WORKTREES_DIR, type GitResult, type WorktreeGit } from "./worktrees.ts";

export const CHANGES_TIMEOUT_MS = 10_000;
export const CHANGES_FILES_MAX = 500;
/** 올릴 커밋을 하나씩 훑는 일(secretInHistory)은 카드를 만들 때 한 번이라 더 기다린다. */
const HISTORY_TIMEOUT_MS = 60_000;
const PAGE_LINES = 3_000, PAGE_BYTES = 256 * 1024, LINE_MAX = 2_000;
const IMAGE_MAX = 20 * 1024 * 1024, TEXT_MAX = 4 * 1024 * 1024, COUNT_MAX = 1024 * 1024, COUNT_TOTAL_MAX = 32 * 1024 * 1024;
/** 글인지 볼 때 읽는 앞쪽(git 과 같다). */
const SNIFF = 8_000;
const LARGE = 5 * 1024 * 1024, COMMITS_MAX = 20, CACHE_MAX = 20;
/** 가리기 전에 읽는 한 줄의 길이. 보이는 길이(LINE_MAX)보다 넉넉해야 끝에 걸친 비밀 값도 알아본다. */
const LINE_SCAN = 8_000;
const REVIEW_MESSAGES = 50, REVIEW_ITEMS = 200;

// ---- 외부 명령을 돌리지 않는 부르기 ----

/** diff 를 부를 때마다 붙인다. 대표의 git 설정에 따라 모양이 달라지는 것도 여기서 정한다. 서브모듈은 가리키는 커밋만 본다(안쪽 저장소의 설정을 듣지 않게). */
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--ignore-submodules=dirty", "--submodule=short", "--relative"];
/** 없는 객체를 원격에서 받아 오지 않는다(일부만 받은 저장소). fsmonitor 는 index 를 읽는 명령이면(check-attr 등) 무엇이든 부르므로 환경으로도 끈다. */
export const READ_ENV = { GIT_NO_LAZY_FETCH: "1", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" };

/**
 * 이 저장소의 파일 내용을 읽는 git 명령 앞에 붙일 `-c …`. fsmonitor 와 필터(clean·process)를 끈다. 필터 이름은 저장소 설정에서 찾는다.
 * 이름에 `=` 이 들어 끌 수 없는 필터가 있거나 설정을 읽지 못하면 던진다: 외부 명령이 도는 것보다 보이지 않는 편이 낫다.
 */
export async function readDiffArgs(git: WorktreeGit, dir: string, timeoutMs = CHANGES_TIMEOUT_MS): Promise<string[]> {
  const found = await git.run(dir, ["config", "-z", "--get-regexp", "^filter\\."], { timeoutMs });
  if (found.timedOut) throw refused(504, "changes_timeout");
  // 1 은 맞는 설정이 없다는 뜻이다.
  if ((found.code !== 0 && found.code !== 1) || found.truncated) throw refused(409, "changes_unreadable");
  const names = new Set<string>();
  for (const record of found.stdout.split("\0")) {
    const name = /^filter\.([\s\S]+)\.[^.\n]+$/.exec(record.split("\n")[0]!)?.[1];
    if (name) names.add(name);
  }
  if ([...names].some(name => name.includes("="))) throw refused(409, "changes_unreadable");
  return ["-c", "core.fsmonitor=false", ...[...names].flatMap(name => ["-c", `filter.${name}.clean=`, "-c", `filter.${name}.process=`, "-c", `filter.${name}.required=false`])];
}

function refused(status: number, code: ErrorCode): ApiError { return new ApiError(status, ERROR_CODES[code].ko, code); }

// ---- 경로로 정하는 것 ----

const IMAGES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic" };
const ENV_SAMPLE = /^\.env\.(?:.+\.)?(?:example|sample|template)$/i;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Podfile\.lock|Package\.resolved|Gemfile\.lock|poetry\.lock|uv\.lock|Cargo\.lock|composer\.lock|go\.sum|flake\.lock|pubspec\.lock|gradle\.lockfile)$/i;
const GENERATED = /(?:^|\/)(?:dist|__generated__|generated)\/|\.(?:generated|gen|g)\.[^/]+$|\.min\.(?:js|css)$|\.(?:js|css)\.map$|\.snap$|_pb2\.py$|\.pb\.go$|(?:^|\/)next-env\.d\.ts$/i;
/** 잠금 파일이나 도구가 만드는 파일인가. */
export function isGeneratedPath(path: string): boolean { return LOCKFILE.test(path) || GENERATED.test(path); }

/** 이름과 글인지로 정하는 종류(내용을 읽지 않는 목록에 쓴다). */
export function fileKind(path: string, text: boolean): "text" | "image" | "binary" | "generated" { return IMAGES[extname(path).toLowerCase()] ? "image" : !text ? "binary" : isGeneratedPath(path) ? "generated" : "text"; }

/**
 * '확인할 것'을 경로로 가른다. 반영을 묻지 않고 하는 프로젝트에서는 여기에 걸리지 않은 것이 그냥 들어가므로(flows/worktree-merge.ts autoCheck) 넓게 잡는다: 더 걸리면 한 번 더 물을 뿐이다.
 * AI 도구 설정(.claude/settings.json, .mcp.json 등)과 지침(CLAUDE.md, 스킬 등)은 환경으로 본다. 다음에 뜨는 팀장이 무엇을 묻지 않고 하는지, 어떤 명령이 저절로 도는지가 바뀐다.
 * 설치·빌드·실행에서 저절로 읽는 설정(Makefile, bunfig.toml 등)은 의존성과 같다: 묻지 않고 넣되 대표에게 알린다.
 */
const RISKS: [ChangeRisk, RegExp][] = [
  ["database", /(?:^|\/)(?:migrations?|db\/migrate|alembic\/versions|drizzle)\/|(?:^|\/)migrat(?:e|ions?)\.[^/]+$|\.sql$|\.prisma$|(?:^|\/)schema\.rb$|(?:^|\/)(?:db|database|convex)\/(?:[^/]+\/)*schemas?(?:\/[^/]+)?\.[cm]?[jt]s$|\.xcdatamodeld?(?:\/|$)/i],
  ["env", /(?:^|\/)(?:\.env[^/]*|\.envrc|Dockerfile[^/]*|[^/]+\.Dockerfile|(?:docker-)?compose[^/]*\.ya?ml|vercel\.(?:json|[cm]?[jt]s)|netlify\.toml|fly(?:\.[^/]+)?\.toml|wrangler\.(?:toml|jsonc?)|Procfile|firebase\.json|serverless(?:\.[^/]+)?\.(?:ya?ml|json|[jt]s)|render\.ya?ml|railway\.(?:toml|json)|app\.ya?ml|(?:amplify|appspec|skaffold|kustomization|Chart|Pulumi[^/]*)\.ya?ml|samconfig\.toml|ecosystem\.config\.[cm]?js|nginx[^/]*\.conf|Caddyfile|crontab|deploy[^/]*\.(?:sh|ya?ml)|[^/]*Info\.plist|AndroidManifest\.xml|[^/]+\.(?:entitlements|xcconfig|tf|tfvars))$/i],
  ["env", /(?:^|\/)(?:k8s|kubernetes|helm|charts?|infra|terraform|ansible|manifests?|deploy(?:ments?)?|\.ebextensions|\.platform)\/(?:[^/]+\/)*[^/]+\.(?:ya?ml|tpl|toml|conf|sh)$|(?:^|\/)fastlane\//i],
  ["env", /(?:^|\/)(?:\.mcp\.json|\.claude\/(?:settings[^/]*\.json|hooks\/.+)|\.codex\/.+|\.gemini\/settings\.json|\.cursor\/(?:mcp|hooks)\.json)$/i],
  ["env", /(?:^|\/)(?:\.agents|\.gemini\/hooks|\.claude\/(?:agents|commands|skills|rules|plugins)|\.cursor\/rules)\/|(?:^|\/)(?:CLAUDE(?:\.local)?\.md|AGENTS(?:\.override)?\.md|GEMINI\.md|\.cursorrules)$/i],
  ["dependency", /(?:^|\/)(?:package\.json|Package\.swift|Podfile|Gemfile|requirements[^/]*\.txt|pyproject\.toml|Pipfile(?:\.lock)?|Cargo\.toml|go\.mod|build\.gradle(?:\.kts)?|libs\.versions\.toml|pom\.xml|composer\.json|pubspec\.yaml|bunfig\.toml|\.yarnrc(?:\.ya?ml)?|\.npmrc|\.pnpmfile\.[cm]?js|(?:GNU)?makefile|justfile|\.vscode\/(?:tasks|settings|launch)\.json)$/i],
  ["ci", /(?:^|\/)(?:\.(?:github|gitea|forgejo)\/(?:workflows|actions)|\.circleci|\.husky|\.githooks|\.buildkite|\.woodpecker|\.teamcity|\.semaphore|ci_scripts)\/|(?:^|\/)\.gitlab\/.+\.ya?ml$|(?:^|\/)(?:CODEOWNERS|dependabot\.ya?ml|Jenkinsfile[^/]*|(?:\.gitlab-ci|azure-pipelines[^/]*|bitbucket-pipelines|\.travis|\.drone|\.woodpecker|\.cirrus|\.?appveyor|codemagic|bitrise|cloudbuild[^/]*|buildspec[^/]*|\.?lefthook(?:-local)?|\.pre-commit-config)\.ya?ml)$/i],
  ["secret", /(?:^|\/)(?:secrets?\.(?:ya?ml|json|toml)|(?:[^/]+[-_.])?service[-_]?account[^/]*\.json|[^/]+\.(?:jks|keystore|mobileprovision|ovpn|kdbx))$/i],
];
const SECRET_PATH = RISKS.find(([risk]) => risk === "secret")![1];
/** 바뀐 줄에 있으면 DB 구조를 바꾸는 코드로 친다(마이그레이션 폴더 없이 코드에서 표를 고치는 저장소). 글 파일의 예시는 뺀다. */
const TABLE_TEXT = "(CREATE|ALTER|DROP|TRUNCATE|create|alter|drop|truncate) (TEMP |TEMPORARY |VIRTUAL |temp |temporary |virtual )?(TABLE|table) [A-Za-z_\"`$\\[]", PROSE = /\.(?:mdx?|txt|rst|adoc)$/i;
/** 이름을 바꾼 파일에 남은 내용이 이 비율(%)보다 적으면 지운 파일로도 본다. git 은 절반만 같아도 이름 바꿈이라고 한다. */
const RENAME_KEPT = 75;
/**
 * 바뀐 줄에 있으면 '비밀 값으로 보이는 글'로 친다. 이름만 비밀 같은 코드(token: string)는 넣지 않는다. git 의 -G 와 서버가 함께 쓰므로 둘 다 아는 문법만 쓴다.
 * 주소에 든 비밀번호는 10자부터다: 개발용으로 흔한 postgres·password 는 걸지 않는다.
 */
const SECRET_TEXT = "-----BEGIN [A-Z ]*PRIVATE KEY|(sk|pk|rk)[-_](live|proj|ant|test)[-_][A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|(AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|npm_[A-Za-z0-9]{30,}|whsec_[A-Za-z0-9+/]{16,}"
  + "|sk-[A-Za-z0-9]{40,}|hf_[A-Za-z0-9]{30,}|SG\\.[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{20,}|[a-z]://[^/:@ \"'<>{}$]+:[^/@ \"'<>{}$()]{10,}@[A-Za-z0-9]";
const SECRET_RE = new RegExp(SECRET_TEXT), SECRET_ALL = new RegExp(SECRET_TEXT, "g");

// ---- 읽은 것 ----

interface Entry {
  path: string; oldPath?: string; status: ChangeFile["status"];
  /** 앞 내용의 객체(없으면 null)와 뒤 내용의 객체(작업 폴더의 것이면 null). */
  oldSha: string | null; newSha: string | null;
  submodule: boolean;
  /** 이름을 바꾼 파일이면 앞 내용과 같은 비율(%). */
  kept?: number;
  /** 앞 내용은 추적하던 파일, 뒤 내용은 추적하지 않는 파일이다. */
  untracked: boolean;
  /** 작업 폴더의 크기와 수정 시각. */
  size: number | null; mtime: number | null;
}
interface Scan {
  source: ChangeSource; scope: ChangeScope; key: string;
  /** git 을 부르는 폴더. */
  dir: string;
  args: string[];
  /** 견주는 앞(커밋이나 빈 트리)과 뒤(커밋. 작업 폴더와 견주면 null). */
  base: string; to: string | null;
  entries: Map<string, Entry>;
  truncated: boolean;
}
type Snapshot = Scan & { files: Map<string, ChangeFile>; set: Omit<ChangeSet, "source" | "reviews"> };
type Side = "old" | "new";

const TURN_SCOPE = /^turn:(ck_[0-9a-f]{32})$/;
/** 지난 지시의 범위인가(checkpoints.ts 가 저장한 앞뒤 트리끼리 견준다). */
export function isTurnScope(scope: string): scope is ChangeScope { return TURN_SCOPE.test(scope); }
const MERGE_SCOPE = /^merge:([0-9a-f]{40,64})-([0-9a-f]{40,64})$/;
/** 반영 카드의 범위인가. 커밋 둘을 견주므로 작업 폴더에 무엇이 checkout 돼 있든 같은 내용이다. */
export function isMergeScope(scope: string): scope is ChangeScope { return MERGE_SCOPE.test(scope); }
/** 빈 트리(처음 올리는 저장소의 앞). SHA-1 과 SHA-256. */
const EMPTY_TREES = ["4b825dc642cb6eb9a060e54bf8d69288fbee4904", "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"] as const;

/** 요청 하나의 시간. 남은 시간만큼만 git 을 기다린다. */
class Budget {
  private readonly end: number;
  constructor(private readonly git: WorktreeGit, ms: number) { this.end = Date.now() + ms; }
  left(): number {
    const ms = this.end - Date.now();
    if (ms <= 0) throw refused(504, "changes_timeout");
    return ms;
  }
  async run(dir: string, args: string[], options: { input?: string; allow?: number[] } = {}): Promise<GitResult> {
    return this.checked(await this.git.run(dir, args, { timeoutMs: this.left(), env: READ_ENV, ...(options.input !== undefined ? { input: options.input } : {}) }), args, options.allow);
  }
  /** 파일 내용을 견주는 diff. 팀장의 index 를 건드리지 않는다. */
  async diff(dir: string, args: string[]): Promise<GitResult> { return this.checked(await this.git.diff(dir, args, { timeoutMs: this.left(), env: READ_ENV }), args); }
  private checked(result: GitResult, args: string[], allow?: number[]): GitResult {
    if (result.timedOut) throw refused(504, "changes_timeout");
    if (result.code !== 0 && !allow?.includes(result.code)) { this.git.note(`changes ${args.find(arg => /^[a-z-]+$/.test(arg) && !arg.startsWith("-")) ?? ""}`, result); throw refused(409, "changes_unreadable"); }
    return result;
  }
}

/** 카드에 적거나 묻지 않고 반영해도 되는지 볼 변경의 요약. lines 는 더하고 뺀 줄(자동 생성 파일은 빼고), submodules 는 하위 모듈이 가리키는 커밋이 바뀌었는가. */
export interface ChangeBrief { key: string; files: number; risks: ChangeRisk[]; lines: number; submodules: boolean }

export interface ChangesDeps {
  store: Store;
  git: WorktreeGit;
  userHome?: string;
  /** 인증 정보가 있는 자리(secret-paths.ts configuredSecretRoots). */
  secretRoots?: readonly string[];
  timeoutMs?: number;
  /** 그 폴더에서 한 지난 지시의 앞뒤 트리. 없으면 null. */
  turnTrees?: (id: string, cwd: string) => { base: string; to: string } | null;
}

export class Changes {
  private readonly store: Store;
  private readonly git: WorktreeGit;
  private readonly home: string;
  /** key → 마지막에 만든 목록. */
  private readonly cache = new Map<string, Snapshot>();
  private readonly running = new Map<string, Promise<Snapshot>>();

  constructor(private readonly deps: ChangesDeps) {
    this.store = deps.store;
    this.git = deps.git;
    const home = deps.userHome ?? homedir();
    try { this.home = realpathSync(home); } catch { this.home = home; }
  }

  /** 볼 수 있는 폴더: 프로젝트 폴더(git 저장소일 때)와 팀장별 작업본. */
  async sources(projectId: string): Promise<ChangeSource[]> {
    const project = this.store.requireProject(projectId);
    if (!project.cwd || !(await this.git.gitReady())) return [];
    const budget = this.budget();
    const all = await Promise.all([this.shared(project, budget), ...this.store.listWorktrees(projectId, ["active", "kept", "removed"]).map(wt => this.worktree(project, wt, budget))]);
    return all.filter((source): source is ChangeSource => !!source && source.scopes.length > 0);
  }

  async set(projectId: string, sourceId: string, scope?: ChangeScope): Promise<ChangeSet> {
    const project = this.store.requireProject(projectId), budget = this.budget();
    const source = await this.source(project, sourceId, budget);
    const chosen = scope ?? source.scopes[0]!;
    if (!this.allows(projectId, source, chosen)) throw refused(404, "not_found");
    const id = `${sourceId}\0${chosen}`;
    let work = this.running.get(id);
    if (!work) {
      work = this.snapshot(project, source, chosen, budget).finally(() => { if (this.running.get(id) === work) this.running.delete(id); });
      this.running.set(id, work);
    }
    const snap = await work;
    return { source, ...snap.set, reviews: await this.reviews(project, snap, budget) };
  }

  /**
   * 이 폴더에서 볼 수 있는 범위인가. 카드의 범위(커밋 둘)는 목록(scopes)에 싣지 않는다: 카드가 준 key 로만 연다. 프로젝트 폴더에서는 올리기 카드에 적힌 범위만이다.
   */
  private allows(projectId: string, source: ChangeSource, scope: ChangeScope): boolean {
    if (source.scopes.includes(scope) || isTurnScope(scope)) return true;
    return isMergeScope(scope) && (source.kind === "worktree" || this.asking.has(scope) || serverCards(this.store).list("push", projectId).some(card => card.change?.key.startsWith(`${scope}.`)));
  }
  /** 올리기 카드를 만들려고 읽는 범위(카드가 아직 없다). */
  private readonly asking = new Set<string>();

  /** 카드에 적을 변경: 목록의 key·파일 수·확인할 것. 읽지 못하면 null. */
  async brief(projectId: string, sourceId: string, scope: ChangeScope): Promise<ChangeBrief | null> {
    if (sourceId === "project") this.asking.add(scope);
    try {
      const { key, total, files } = await this.set(projectId, sourceId, scope);
      return { key, files: total, risks: [...new Set(files.flatMap(file => file.risks))], submodules: files.some(file => file.kind === "submodule"),
        lines: files.reduce((n, file) => file.kind === "generated" ? n : n + (file.added ?? 0) + (file.removed ?? 0), 0) };
    } catch (error) { if (error instanceof ApiError) return null; throw error; } finally { this.asking.delete(scope); }
  }

  /** 반영 카드에 적을 변경: 본판(base)에 넣을 커밋(target)이 갈라진 뒤 바꾼 것. 작업 폴더는 보지 않는다. 읽지 못하면 null. */
  async mergeBrief(projectId: string, worktreeId: string, base: string, target: string): Promise<ChangeBrief | null> {
    const from = await this.git.run(this.store.requireProject(projectId).cwd, ["merge-base", base, target], { timeoutMs: this.deps.timeoutMs ?? CHANGES_TIMEOUT_MS, env: READ_ENV });
    const scope = `merge:${from.stdout.trim().split("\n")[0]}-${target}`;
    return from.code === 0 && isMergeScope(scope) ? this.brief(projectId, worktreeId, scope) : null;
  }

  /** GitHub 에 아무것도 올린 적이 없을 때의 변경: 커밋(target)에 든 파일 모두. */
  firstBrief(projectId: string, sourceId: string, target: string): Promise<ChangeBrief | null> {
    return this.brief(projectId, sourceId, `merge:${EMPTY_TREES[target.length === 40 ? 0 : 1]}-${target}` as ChangeScope);
  }

  /**
   * 올릴 커밋들(base 뒤부터 target 까지) 가운데 어디서든 비밀 값으로 보이는 글이나 인증 정보 파일이 들어온 적이 있는가. 뒤의 커밋에서 지웠어도 올리면 기록에 남는다.
   * 커밋 메시지도 본다. 합치기 커밋은 어느 부모에도 없던 것(충돌을 풀며 넣은 것)만 본다: 부모에서 온 것은 그 커밋을 볼 때 걸리고, 이미 올라간 것은 새것이 아니다.
   * all 이면 git 이 글이 아니라고 보는 파일의 내용도 본다(반영할 때만: 저장소를 처음 올릴 때 모든 그림을 훑으면 시간을 넘긴다).
   * 읽지 못하면 null.
   */
  async secretInHistory(projectId: string, base: string | null, target: string, all = false): Promise<boolean | null> {
    const dir = this.store.requireProject(projectId).cwd, budget = new Budget(this.git, HISTORY_TIMEOUT_MS), range = [target, ...(base ? [`^${base}`] : [])];
    try {
      const log = [...await readDiffArgs(this.git, dir, budget.left()), "-c", "log.showSignature=false", "-c", "log.showRoot=true", "log", "--format=", "--diff-merges=combined", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--diff-filter=AMT", "--name-only", "-z"];
      const names = await budget.run(dir, [...log, ...range]);
      if (records(names.stdout, !!names.truncated).some(name => this.isHidden(dir, name.trim()) || SECRET_PATH.test(name.trim()))) return true;
      if ((await budget.run(dir, ["rev-list", "--max-count=1", "--extended-regexp", `--grep=${SECRET_TEXT}`, ...range])).stdout.trim()) return true;
      return (await budget.run(dir, [...log, ...(all ? ["--text"] : []), "-G", SECRET_TEXT, ...range])).stdout.replace(/\0/g, "").trim() !== "";
    } catch (error) { if (error instanceof ApiError) return null; throw error; }
  }

  /** 넣을 커밋들 가운데 큰 파일이 들어온 적이 있는가. 뒤의 커밋에서 지웠어도 합치면 기록에 남고, GitHub 은 100MB 를 넘는 것이 기록에만 있어도 받지 않는다. 읽지 못하면 null. */
  async largeInHistory(projectId: string, base: string, target: string): Promise<boolean | null> {
    try {
      const out = await this.budget().run(this.store.requireProject(projectId).cwd, ["rev-list", "--objects", "--no-object-names", `--filter=blob:limit=${LARGE + 1}`, "--filter-print-omitted", target, `^${base}`]);
      return out.truncated ? null : /^~/m.test(out.stdout);
    } catch (error) { if (error instanceof ApiError) return null; throw error; }
  }

  async file(projectId: string, sourceId: string, key: string, path: string, from = 0): Promise<FileDiff> {
    const budget = this.budget(), scan = await this.current(projectId, sourceId, key, budget), entry = requireEntry(scan, path);
    const info = await this.info(scan, entry, budget);
    const none: FileDiff = { path, key, hunks: [], next: null, masked: 0 };
    if (info.kind !== "text" && info.kind !== "generated") return none;
    if (!entry.untracked) {
      const out = await budget.diff(scan.dir, [...scan.args, "--literal-pathspecs", "diff", ...DIFF_FLAGS, "-U3", scan.base, ...(scan.to ? [scan.to] : []), "--", ...(entry.oldPath ? [entry.oldPath] : []), path]);
      return page(none, parseDiff(out.stdout), from, !!out.truncated);
    }
    const now = this.readWorking(scan.dir, entry, TEXT_MAX, true), before = entry.oldSha ? await this.blobText(scan, entry.oldSha, budget) : null;
    if (now === null) return none;
    // 너무 큰 파일은 앞쪽만 보이고 끝까지 못 읽었다고 알린다. 중간에서 끊긴 마지막 줄은 뺀다.
    const short = (entry.size ?? 0) > now.length, gone = lines(before ?? ""), come = lines((short ? now.subarray(0, now.lastIndexOf(10) + 1 || now.length) : now).toString("utf8"));
    return page(none, [{ header: `@@ -${gone.length ? 1 : 0},${gone.length} +${come.length ? 1 : 0},${come.length} @@`,
      lines: [...gone.map((s, i): DiffLine => ({ t: "-", o: i + 1, s })), ...come.map((s, i): DiffLine => ({ t: "+", n: i + 1, s }))] }], from, short || (!!entry.oldSha && before === null));
  }

  /** 그림의 바이트. 목록에 그림으로 보인 것만. */
  async blob(projectId: string, sourceId: string, key: string, path: string, side: Side): Promise<{ mime: string; bytes: Uint8Array<ArrayBuffer> }> {
    const budget = this.budget(), scan = await this.current(projectId, sourceId, key, budget), entry = requireEntry(scan, path);
    const name = side === "old" ? entry.oldPath ?? path : path, mime = IMAGES[extname(name).toLowerCase()];
    if (!mime || (await this.info(scan, entry, budget)).kind !== "image") throw refused(404, "not_found");
    const sha = side === "old" ? entry.oldSha : entry.newSha;
    const bytes = sha ? await this.git.bytes(scan.dir, ["cat-file", "blob", sha], { timeoutMs: budget.left(), limit: IMAGE_MAX, env: READ_ENV })
      : side === "new" && !scan.to && entry.status !== "deleted" ? this.readWorking(scan.dir, entry, IMAGE_MAX) : null;
    if (!bytes) throw refused(404, "not_found");
    return { mime, bytes: new Uint8Array(bytes) };
  }

  /**
   * 대표가 의견을 단 줄: 그 줄과 앞뒤 3줄, 나중에 견줄 해시. 목록에 없는 파일이나 내용을 보이지 않는 파일이면 404.
   * 대표가 읽는 사이 다른 파일만 바뀌었으면 받는다(일하는 중에도 의견을 보낼 수 있게). 의견을 단 파일이 바뀌었으면 409 changes_stale: 줄이 밀렸을 수 있다.
   */
  async reviewLines(projectId: string, req: Pick<ReviewReq, "source" | "scope" | "key" | "items">): Promise<ReviewLine[]> {
    const project = this.store.requireProject(projectId), budget = this.budget(), source = await this.source(project, req.source, budget);
    if (!this.allows(projectId, source, req.scope)) throw refused(404, "not_found");
    const scan = await this.scan(project, source, req.scope, budget), seen = scan.key === req.key ? scan : this.cache.get(req.key);
    if (!seen || seen.source.id !== source.id || seen.scope !== req.scope) throw refused(409, "changes_stale");
    const texts = new Map<string, { text: string[]; hide: boolean[] } | null>(), out: ReviewLine[] = [];
    for (const item of req.items) {
      requireEntry(seen, item.path);
      const entry = scan.entries.get(item.path);
      if (!entry || fingerprint(entry) !== fingerprint(seen.entries.get(item.path)!) || (item.side === "old" && scan.base !== seen.base)) throw refused(409, "changes_stale");
      const id = `${item.side}\0${item.path}`;
      if (!texts.has(id)) {
        const { kind } = await this.info(scan, entry, budget);
        const text = kind === "text" || kind === "generated" ? await this.sideText(scan, entry, item.side, budget) : null;
        texts.set(id, text && { text, hide: keyLines(text).hide });
      }
      const read = texts.get(id);
      if (!read) throw refused(404, "not_found");
      const { text, hide } = read;
      if (item.line > text.length) throw refused(409, "changes_stale");
      const first = Math.max(1, item.line - 3), near = text.slice(first - 1, item.line + 3);
      out.push({ path: item.path, side: item.side, line: item.line, text: item.text, hash: hashLines(near), at: item.line - first,
        code: near.map((s, i) => ({ n: first + i, s: maskLine(s, hide[first - 1 + i]!, 300).s })) });
    }
    return out;
  }

  // ---- 폴더와 범위 ----
  private budget(): Budget { return new Budget(this.git, this.deps.timeoutMs ?? CHANGES_TIMEOUT_MS); }

  private async source(project: Project, id: string, budget: Budget): Promise<ChangeSource> {
    let source: ChangeSource | null = null;
    if (project.cwd && await this.git.gitReady()) {
      if (id === "project") source = await this.shared(project, budget);
      else {
        const wt = this.store.getWorktree(id);
        if (wt && wt.projectId === project.id && ["active", "kept", "removed"].includes(wt.state)) source = await this.worktree(project, wt, budget);
      }
    }
    if (!source?.scopes.length) throw refused(404, "not_found");
    return source;
  }

  private async shared(project: Project, budget: Budget): Promise<ChangeSource | null> {
    const inside = await this.git.run(project.cwd, ["rev-parse", "--is-inside-work-tree"], { timeoutMs: budget.left() });
    if (inside.timedOut) throw refused(504, "changes_timeout");
    if (inside.code !== 0 || inside.stdout.trim() !== "true") return null;
    const branch = await this.git.run(project.cwd, ["symbolic-ref", "-q", "--short", "HEAD"], { timeoutMs: budget.left() });
    const upstream = await this.git.run(project.cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { timeoutMs: budget.left() });
    const pushed = upstream.code === 0 && !!(await revParse(this.git, project.cwd, "@{u}", budget.left())) && !!(await revParse(this.git, project.cwd, "HEAD", budget.left()));
    const working = this.store.listMembers(project.id).filter(m => m.kind === "worker" && m.status === "working" && !this.store.getWorktreeForMember(m.id));
    return { id: "project", kind: "shared", memberId: null, title: this.store.renderText(textRef("changes.shared_title")), scopes: ["open", ...(pushed ? ["unpushed" as const] : [])],
      branch: branch.stdout.trim() || null, base: pushed ? upstream.stdout.trim() : null, workingMembers: working.map(m => m.id) };
  }

  private async worktree(project: Project, wt: WorktreeRecord, budget: Budget): Promise<ChangeSource> {
    const member = wt.memberId ? this.store.getMember(wt.memberId) : null, scopes: ChangeScope[] = [];
    if (wt.state !== "removed" && isFolder(wt.path)) {
      const [base, head, upstream] = await Promise.all([revParse(this.git, project.cwd, `refs/heads/${wt.baseRef}`, budget.left()),
        revParse(this.git, project.cwd, `refs/heads/${wt.branch}`, budget.left()), revParse(this.git, wt.path, "@{u}", budget.left())]);
      if (base && head) scopes.push("all");
      scopes.push("open");
      if (upstream) scopes.push("unpushed");
    }
    if (wt.mergeCommit && wt.mergeBaseBefore) scopes.push("last_merge");
    const overlaps = worktreeOverlaps(this.store).of(wt.id);
    return { id: wt.id, kind: "worktree", memberId: member?.id ?? null, title: member?.name ?? wt.memberName, scopes, branch: headBranch(wt.path) ?? wt.branch, base: wt.baseRef,
      workingMembers: member?.status === "working" ? [member.id] : [], ...(overlaps.length ? { overlaps } : {}) };
  }

  // ---- 목록 ----
  /** 바뀐 파일의 이름과 상태만 읽고 key 를 만든다(파일 요청마다 다시 본다). */
  private async scan(project: Project, source: ChangeSource, scope: ChangeScope, budget: Budget): Promise<Scan> {
    const wt = source.id === "project" ? null : this.store.getWorktree(source.id)!;
    const fixed = MERGE_SCOPE.exec(scope), turnId = TURN_SCOPE.exec(scope)?.[1], turn = turnId ? this.deps.turnTrees?.(turnId, wt?.path ?? project.cwd) : null;
    if (turnId && !turn) throw refused(404, "not_found");
    const dir = scope === "last_merge" || fixed || !wt ? project.cwd : wt.path;
    const args = await readDiffArgs(this.git, dir, budget.left()), head = await revParse(this.git, dir, "HEAD", budget.left());
    const mergeBase = async (a: string, b: string) => (await budget.run(dir, ["merge-base", a, b])).stdout.trim().split("\n")[0]!;
    let base: string, to: string | null = null;
    if (fixed) { base = fixed[1]!; to = fixed[2]!; }
    else if (turn) ({ base, to } = turn);
    else if (scope === "last_merge") { base = wt!.mergeBaseBefore!; to = wt!.mergeCommit!; }
    else if (scope === "all") base = await mergeBase(`refs/heads/${wt!.baseRef}`, `refs/heads/${wt!.branch}`);
    else if (scope === "unpushed") base = await mergeBase("@{u}", "HEAD");
    // 커밋이 아직 없는 저장소는 빈 트리와 견준다.
    else base = head ?? (await budget.run(dir, ["hash-object", "-t", "tree", "--stdin"], { input: "" })).stdout.trim();

    const [raw, others] = await Promise.all([
      budget.diff(dir, [...args, "diff", ...DIFF_FLAGS, "--raw", "--no-abbrev", "-z", base, ...(to ? [to] : []), "--", "."]),
      to ? null : budget.run(dir, ["ls-files", "-o", "--exclude-standard", "-z", "--", ".", `:(exclude)${WORKTREES_DIR}`]),
    ]);
    const entries = parseRaw(raw.stdout, !!raw.truncated);
    for (const path of records(others?.stdout ?? "", !!others?.truncated)) {
      // 안쪽 저장소는 폴더 이름으로 나온다.
      if (path.endsWith("/")) continue;
      const before = entries.get(path);
      entries.set(path, before ? { ...before, status: "modified", untracked: true, newSha: null } : { path, status: "added", oldSha: null, newSha: null, submodule: false, untracked: true, size: null, mtime: null });
    }
    const hash = createHash("sha256").update(JSON.stringify([source.id, scope, base, to, to ? null : head]));
    for (const entry of [...entries.values()].sort((a, b) => a.path < b.path ? -1 : 1)) {
      if (!to && entry.status !== "deleted") try { const stat = lstatSync(join(dir, entry.path)); entry.size = stat.size; entry.mtime = stat.mtimeMs; } catch { /* 그사이 지워졌다 */ }
      hash.update(`\0${fingerprint(entry)}`);
    }
    return { source, scope, key: `${scope}.${hash.digest("hex").slice(0, 32)}`, dir, args, base, to, entries, truncated: !!raw.truncated || !!others?.truncated };
  }

  private async snapshot(project: Project, source: ChangeSource, scope: ChangeScope, budget: Budget): Promise<Snapshot> {
    const scan = await this.scan(project, source, scope, budget), all = [...scan.entries.values()];
    // 너무 많으면 확인할 것이 있는 파일을 먼저 남긴다.
    const shown = all.length <= CHANGES_FILES_MAX ? all : all.map(entry => ({ entry, risky: pathRisks(entry).length > 0 })).sort((a, b) => Number(b.risky) - Number(a.risky)).slice(0, CHANGES_FILES_MAX).map(one => one.entry);
    const files = await this.describe(scan, shown, budget);
    let sum: { added: number; removed: number } | null = null;
    if (all.length > shown.length || scan.truncated) {
      const stat = (await budget.diff(scan.dir, [...scan.args, "diff", ...DIFF_FLAGS, "--shortstat", scan.base, ...(scan.to ? [scan.to] : []), "--", "."])).stdout;
      sum = { added: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0), removed: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0) };
      for (const file of files.values()) if (scan.entries.get(file.path)!.untracked) sum.added += file.added ?? 0;
    }
    const list = [...files.values()].sort((a, b) => a.path < b.path ? -1 : 1);
    if (!scan.to) await this.markUncommitted(scan, list, budget);
    const snap: Snapshot = { ...scan, files, set: { scope, key: scan.key, files: list, total: all.length,
      added: sum?.added ?? list.reduce((n, f) => n + (f.added ?? 0), 0), removed: sum?.removed ?? list.reduce((n, f) => n + (f.removed ?? 0), 0),
      truncated: scan.truncated || all.length > shown.length, commits: await this.commits(scan, budget) } };
    this.cache.delete(scan.key);
    this.cache.set(scan.key, snap);
    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    return snap;
  }

  /** 줄 수·종류·확인할 것·크기를 채운다. */
  private async describe(scan: Scan, entries: Entry[], budget: Budget): Promise<Map<string, ChangeFile>> {
    if (!entries.length) return new Map();
    const { dir, args, base, to } = scan, input = entries.flatMap(e => [e.path, ...(e.oldPath ? [e.oldPath] : [])]).join("\0") + "\0";
    const range = [base, ...(to ? [to] : []), "--", ...(entries.length === 1 ? [entries[0]!.oldPath ?? entries[0]!.path, entries[0]!.path] : ["."])];
    const literal = entries.length === 1 ? ["--literal-pathspecs"] : [];
    const tracked = entries.some(e => !e.untracked), shas = [...new Set(entries.filter(e => !e.submodule).flatMap(e => [e.oldSha, e.newSha]).filter((sha): sha is string => !!sha))];
    const [stat, secret, tables, filters, sizes] = await Promise.all([
      tracked ? budget.diff(dir, [...args, ...literal, "diff", ...DIFF_FLAGS, "--numstat", "-z", ...range]) : null,
      tracked ? budget.diff(dir, [...args, ...literal, "diff", ...DIFF_FLAGS, "--name-only", "-z", "-G", SECRET_TEXT, ...range]) : null,
      tracked ? budget.diff(dir, [...args, ...literal, "diff", ...DIFF_FLAGS, "--name-only", "-z", "-G", TABLE_TEXT, ...range]) : null,
      budget.run(dir, ["check-attr", "-z", "--stdin", "filter"], { input }),
      shas.length ? budget.run(dir, ["cat-file", "--batch-check=%(objectname) %(objectsize)"], { input: `${shas.join("\n")}\n` }) : null,
    ]);
    const counts = parseNumstat(stat?.stdout ?? "", !!stat?.truncated), secrets = new Set(records(secret?.stdout ?? "", !!secret?.truncated)), ddl = new Set(records(tables?.stdout ?? "", !!tables?.truncated));
    const filtered = new Set<string>(), attrs = filters.stdout.split("\0");
    for (let i = 0; i + 2 < attrs.length; i += 3) if (!["unspecified", "unset"].includes(attrs[i + 2]!)) filtered.add(attrs[i]!);
    const bytes = new Map((sizes?.stdout ?? "").split("\n").map(line => line.split(" ")).filter(p => /^\d+$/.test(p[1] ?? "")).map(p => [p[0]!, Number(p[1])] as const));

    const out = new Map<string, ChangeFile>();
    let budgeted = COUNT_TOTAL_MAX;
    for (const entry of entries) {
      const names = [entry.path, ...(entry.oldPath ? [entry.oldPath] : [])];
      let count = counts.get(entry.path) ?? { added: null, removed: null, binary: false }, leak = secrets.has(entry.path);
      const hidden = names.some(name => this.isHidden(dir, name)), filter = names.some(name => filtered.has(name));
      if (entry.untracked) {
        // 큰 파일은 앞쪽만 읽어 글인지와 비밀 값을 본다. 줄 수는 세지 않는다.
        const content = entry.size !== null ? this.readWorking(dir, entry, Math.max(SNIFF, Math.min(COUNT_MAX, budgeted)), true) : undefined;
        budgeted -= content?.length ?? 0;
        // 열 수 없는 파일(링크·하드 링크·특수 파일)은 내용이 없는 것으로 보인다.
        if (content === null) count = { added: null, removed: null, binary: true };
        else if (content) {
          const binary = content.subarray(0, SNIFF).includes(0);
          count = { added: binary || content.length < entry.size! ? null : lines(content.toString("utf8")).length, removed: count.removed, binary };
          leak ||= !binary && SECRET_RE.test(content.toString("utf8"));
        } else count = { added: null, removed: null, binary: IMAGES[extname(entry.path).toLowerCase()] !== undefined };
      }
      const oldBytes = entry.oldSha ? bytes.get(entry.oldSha) : undefined, newBytes = to ? entry.newSha ? bytes.get(entry.newSha) : undefined : entry.size ?? undefined;
      const image = IMAGES[extname(entry.path).toLowerCase()] !== undefined;
      const kind: ChangeFile["kind"] = hidden ? "hidden" : entry.submodule ? "submodule" : filter ? "binary" : image ? "image" : count.binary ? "binary" : isGeneratedPath(entry.path) ? "generated" : "text";
      const risks = pathRisks(entry);
      // 파일은 남았는데 내용이 사라졌다: 비웠거나, 링크로 바꿨거나, 이름을 바꾸며 많이 덜어냈다.
      if (oldBytes && newBytes === 0 || entry.status === "type" || (entry.kept ?? 100) < RENAME_KEPT) risks.unshift("deleted");
      if (ddl.has(entry.path) && !PROSE.test(entry.path)) risks.push("database");
      if (hidden && !risks.includes("secret") || leak) risks.push("secret");
      if (Math.max(oldBytes ?? 0, newBytes ?? 0) > LARGE) risks.push("large");
      const noLines = entry.submodule || filter;
      out.set(entry.path, { path: entry.path, ...(entry.oldPath ? { oldPath: entry.oldPath } : {}), status: entry.status, added: noLines ? null : count.added, removed: noLines ? null : count.removed,
        kind, risks: [...new Set(risks)], ...(oldBytes !== undefined ? { oldBytes } : {}), ...(newBytes !== undefined && entry.status !== "deleted" ? { newBytes } : {}) });
    }
    return out;
  }

  /** 아직 커밋하지 않은 파일을 표시한다. */
  private async markUncommitted(scan: Scan, files: ChangeFile[], budget: Budget): Promise<void> {
    if (scan.scope === "open") { for (const file of files) file.uncommitted = true; return; }
    const out = await budget.diff(scan.dir, [...scan.args, "diff", ...DIFF_FLAGS, "--no-renames", "--name-only", "-z", "HEAD", "--", "."]);
    const names = new Set(records(out.stdout, !!out.truncated));
    for (const file of files) if (names.has(file.path) || (file.oldPath && names.has(file.oldPath)) || scan.entries.get(file.path)!.untracked) file.uncommitted = true;
  }

  private async commits(scan: Scan, budget: Budget): Promise<ChangeSet["commits"]> {
    if (scan.scope === "open" || isTurnScope(scan.scope)) return [];
    const out = await budget.run(scan.dir, ["-c", "log.showSignature=false", "log", "--no-color", "--no-merges", `--max-count=${COMMITS_MAX}`, "--format=%H%x1f%cI%x1f%s", "-z", (EMPTY_TREES as readonly string[]).includes(scan.base) ? scan.to ?? "HEAD" : `${scan.base}..${scan.to ?? "HEAD"}`, "--", "."]);
    return records(out.stdout + "\0", false).map(record => record.split("\x1f")).filter(p => p.length >= 3).map(([sha, at, ...subject]) => ({ sha: sha!, subject: hideSecrets(subject.join(" ")).text.slice(0, 300), at: at! }));
  }

  // ---- 파일 하나 ----
  /** key 가 지금과 같은지 보고 그 목록을 준다. key 앞머리가 범위다. */
  private async current(projectId: string, sourceId: string, key: string, budget: Budget): Promise<Scan> {
    const project = this.store.requireProject(projectId), source = await this.source(project, sourceId, budget), scope = key.slice(0, key.lastIndexOf(".")) as ChangeScope;
    if (!this.allows(projectId, source, scope)) throw refused(409, "changes_stale");
    const scan = await this.scan(project, source, scope, budget);
    if (scan.key !== key) throw refused(409, "changes_stale");
    return scan;
  }

  private async info(scan: Scan, entry: Entry, budget: Budget): Promise<ChangeFile> {
    return this.cache.get(scan.key)?.files.get(entry.path) ?? (await this.describe(scan, [entry], budget)).get(entry.path)!;
  }

  private isHidden(dir: string, path: string): boolean {
    return !ENV_SAMPLE.test(basename(path)) && isSecretPath(join(dir, path), this.home, this.deps.secretRoots);
  }

  /** 작업 폴더의 파일. 링크·하드 링크·특수 파일·인증 정보 자리·limit 를 넘는 파일이면 null(cut 이면 앞의 limit 까지). 추적하는 파일은 하드 링크여도 읽는다(git 도 읽는다). */
  private readWorking(dir: string, entry: Entry, limit: number, cut = false): Buffer | null {
    const path = join(dir, entry.path);
    let fd: number | null = null;
    try {
      const real = realpathSync(path);
      if (real !== join(realpathSync(dirname(path)), basename(path)) || !isInside(real, realpathSync(dir)) || this.isHidden(dirname(real), basename(real))) return null;
      fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || (stat.size > limit && !cut) || (entry.untracked && stat.nlink > 1)) return null;
      const bytes = Buffer.alloc(Math.min(stat.size, limit));
      let count = 0, n = 0;
      while (count < bytes.length && (n = readSync(fd, bytes, count, bytes.length - count, null)) > 0) count += n;
      // 앞쪽만 읽는 큰 파일은 읽는 사이에 늘어도(기록 파일) 괜찮다.
      if (bytes.length < stat.size && count === bytes.length) return bytes;
      const after = fstatSync(fd);
      if (count !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw refused(409, "changes_stale");
      return bytes;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      return null;
    } finally { if (fd !== null) closeSync(fd); }
  }

  private async blobText(scan: Scan, sha: string, budget: Budget): Promise<string | null> {
    const out = await budget.run(scan.dir, ["cat-file", "blob", sha], { allow: [128] });
    return out.code === 0 && !out.truncated ? out.stdout : null;
  }

  private async sideText(scan: Scan, entry: Entry, side: Side, budget: Budget): Promise<string[] | null> {
    const sha = side === "old" ? entry.oldSha : entry.newSha;
    if (sha) { const text = await this.blobText(scan, sha, budget); return text === null ? null : lines(text); }
    if (side === "old" || scan.to || entry.status === "deleted") return null;
    const bytes = this.readWorking(scan.dir, entry, TEXT_MAX);
    return bytes && lines(bytes.toString("utf8"));
  }

  // ---- 보낸 의견 ----
  /** 이 폴더에 보낸 의견과 그 줄의 지금 상태. 자리가 밀렸으면 지금 줄 번호를 준다. */
  private async reviews(project: Project, snap: Snapshot, budget: Budget): Promise<ReviewItemState[]> {
    const texts = new Map<string, Promise<string[] | null>>(), out: ReviewItemState[] = [];
    const now = (path: string, side: Side) => {
      const id = `${side}\0${path}`;
      let text = texts.get(id);
      if (!text) texts.set(id, text = this.sideNow(snap, path, side, budget));
      return text;
    };
    for (const { messageId, at, review } of reviewRows(this.store.db, project.id, REVIEW_MESSAGES)) {
      if (review.source !== snap.source.id || (review.scope === "last_merge") !== (snap.scope === "last_merge") || (snap.scope === "last_merge" && review.key !== snap.key)) continue;
      for (const item of review.items) {
        if (out.length >= REVIEW_ITEMS) return out;
        const text = await now(item.path, item.side), found = text ? findLines(text, item) : null;
        out.push({ path: item.path, side: item.side, line: found ?? item.line, text: item.text, messageId, at, state: !text ? "gone" : found === null ? "changed" : "same" });
      }
    }
    return out;
  }

  /** 의견을 단 파일의 지금 내용. 목록에서 빠진 파일(커밋하거나 되돌림)도 찾는다. */
  private async sideNow(snap: Snapshot, path: string, side: Side, budget: Budget): Promise<string[] | null> {
    const entry = snap.entries.get(path);
    if (entry) return this.sideText(snap, entry, side, budget);
    if (side === "old" || snap.to) { const text = await this.blobText(snap, `${side === "old" ? snap.base : snap.to}:./${path}`, budget); return text === null ? null : lines(text); }
    const bytes = this.readWorking(snap.dir, { path, status: "modified", oldSha: null, newSha: null, submodule: false, untracked: false, size: null, mtime: null }, TEXT_MAX);
    return bytes && lines(bytes.toString("utf8"));
  }
}

// ---- 도움 ----

function isFolder(path: string): boolean { try { return lstatSync(path).isDirectory(); } catch { return false; } }
function requireEntry(scan: Scan, path: string): Entry {
  const entry = scan.entries.get(path);
  if (!entry) throw refused(404, "not_found");
  return entry;
}
function fingerprint(entry: Entry): string { return JSON.stringify([entry.path, entry.oldPath ?? null, entry.status, entry.oldSha, entry.newSha, entry.size, entry.mtime]); }
function pathRisks(entry: Entry): ChangeRisk[] {
  const names = [entry.path, ...(entry.oldPath ? [entry.oldPath] : [])];
  return [...(entry.status === "deleted" ? ["deleted" as const] : []), ...RISKS.filter(([risk, re]) => names.some(name => re.test(name) || (risk === "dependency" && LOCKFILE.test(name)))).map(([risk]) => risk)];
}

/** NUL 로 나눈 기록. 출력이 잘렸으면 끝의 반 토막은 버린다. */
function records(text: string, cut: boolean): string[] {
  const parts = text.split("\0");
  if (cut) parts.pop();
  return parts.filter(Boolean);
}
function parseRaw(text: string, cut: boolean): Map<string, Entry> {
  const parts = text.split("\0"), out = new Map<string, Entry>();
  if (cut) parts.pop();
  for (let i = 0; i < parts.length;) {
    const head = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])(\d*)$/.exec(parts[i++]!);
    if (!head) continue;
    const letter = head[5]!, first = parts[i++], second = letter === "R" || letter === "C" ? parts[i++] : undefined, path = second ?? first;
    if (!path) break;
    const sha = (value: string) => /^0+$/.test(value) ? null : value;
    // 합치다 멈춘 파일은 U 로 한 번 더 나온다.
    if (letter === "U" && out.has(path)) continue;
    out.set(path, { path, ...(letter === "R" ? { oldPath: first!, kept: Number(head[6]) } : {}), status: ({ A: "added", C: "added", D: "deleted", R: "renamed", T: "type" } as const)[letter] ?? "modified",
      oldSha: letter === "C" ? null : sha(head[3]!), newSha: sha(head[4]!), submodule: head[1] === "160000" || head[2] === "160000", untracked: false, size: null, mtime: null });
  }
  return out;
}
function parseNumstat(text: string, cut: boolean): Map<string, { added: number | null; removed: number | null; binary: boolean }> {
  const parts = text.split("\0"), out = new Map<string, { added: number | null; removed: number | null; binary: boolean }>();
  if (cut) parts.pop();
  for (let i = 0; i < parts.length;) {
    const head = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i++]!);
    if (!head) continue;
    let path = head[3]!;
    if (!path) { i++; path = parts[i++] ?? ""; }
    const count = (value: string) => value === "-" ? null : Number(value);
    out.set(path, { added: count(head[1]!), removed: count(head[2]!), binary: head[1] === "-" });
  }
  return out;
}

type Hunk = FileDiff["hunks"][number];
function parseDiff(text: string): Hunk[] {
  const out: Hunk[] = [];
  let old = 0, now = 0, oldLeft = 0, newLeft = 0;
  for (const line of text.split("\n")) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!head) continue;
      old = Number(head[1]); now = Number(head[3]); oldLeft = Number(head[2] ?? 1); newLeft = Number(head[4] ?? 1);
      // @@ 뒤에 git 이 붙이는 앞쪽 줄은 버린다: 개인 키의 한 줄이 올 수 있다.
      out.push({ header: head[0], lines: [] });
      continue;
    }
    const mark = line[0] ?? " ", s = line.slice(1).replace(/\r$/, "");
    if (mark === "\\") continue;
    if (mark === "-") { out.at(-1)!.lines.push({ t: "-", o: old++, s }); oldLeft--; }
    else if (mark === "+") { out.at(-1)!.lines.push({ t: "+", n: now++, s }); newLeft--; }
    else { out.at(-1)!.lines.push({ t: " ", o: old++, n: now++, s }); oldLeft--; newLeft--; }
  }
  return out;
}

/** 비밀로 보이는 값을 가린다. maskSecrets 는 셸로 이어지는 값을 남기지만(승인 카드용) 여기서는 '확인할 것'에 걸린 값이면 모두 가린다. */
function hideSecrets(text: string): { text: string; masked: number } {
  let { text: out, masked } = maskSecrets(text);
  out = out.replace(SECRET_ALL, () => { masked++; return MASK; });
  return { text: out, masked };
}

const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/g, KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY/g;
/** base64 만 있는 줄(소스 안의 따옴표·\n·이어 붙이기는 있어도 된다)의 base64. */
const BASE64_LINE = /^(?:\+\s*)?["'`]?([A-Za-z0-9+/]+={0,2})(?:\\[rn]){0,4}["'`]?\s*[+,;)\\]?$/;
/**
 * 개인 키에 든 줄. 시작과 끝 사이를 모두 가리고, 시작이 보이지 않는 끝이면 처음부터 가린다. 둘 다 보이지 않아도 긴 base64 줄과 그에 이어진 base64 줄은 가린다.
 * open 은 앞 묶음에서 시작한 키가 아직 끝나지 않았는가.
 */
function keyLines(list: string[], open = false): { hide: boolean[]; open: boolean } {
  const hide = list.map(() => false);
  let from = open ? 0 : -1, marked = open;
  list.forEach((raw, i) => {
    const text = raw.slice(0, LINE_SCAN);
    if (!text.includes("PRIVATE KEY")) return;
    const last = (re: RegExp) => [...text.matchAll(re)].at(-1)?.index ?? -1, begin = last(KEY_BEGIN), end = last(KEY_END);
    if (begin < 0 && end < 0) return;
    hide[i] = true;
    if (from < 0) from = marked || begin >= 0 ? i : 0;
    marked = true;
    if (end > begin) { hide.fill(true, from, i + 1); from = -1; }
  });
  if (from >= 0) hide.fill(true, from);
  for (let i = 0; i < list.length;) {
    let end = i, long = false;
    for (; end < list.length; end++) {
      const found = BASE64_LINE.exec(list[end]!.slice(0, LINE_SCAN).trim());
      if (!found) break;
      long ||= found[1]!.replace(/=+$/, "").length >= 60;
    }
    if (long) hide.fill(true, i, end);
    i = Math.max(end, i + 1);
  }
  return { hide, open: from >= 0 };
}
function maskLine(raw: string, hide: boolean, max: number): { s: string; cut: boolean; masked: number } {
  if (hide) return { s: MASK, cut: false, masked: 1 };
  const { text, masked } = hideSecrets(raw.slice(0, LINE_SCAN));
  return { s: text.slice(0, max), cut: raw.length > LINE_SCAN || text.length > max, masked };
}

/** from 번째 줄부터 한 쪽. 앞 묶음에서 시작한 개인 키도 가리도록 처음부터 훑는다. 같은 줄이 고치기 전과 뒤에 모두 있으면 어느 쪽에서든 키에 들면 가린다. */
function page(base: FileDiff, hunks: Hunk[], from: number, cut: boolean): FileDiff {
  const out: Hunk[] = [], open = { "-": false, "+": false };
  let at = 0, shown = 0, bytes = 0, masked = 0;
  for (const hunk of hunks) {
    const hide = new Set<DiffLine>();
    for (const side of ["-", "+"] as const) {
      const list = hunk.lines.filter(line => line.t === side || line.t === " "), keys = keyLines(list.map(line => line.s), open[side]);
      open[side] = keys.open;
      list.forEach((line, i) => { if (keys.hide[i]) hide.add(line); });
    }
    let last: Hunk | null = null;
    for (const line of hunk.lines) {
      if (at++ < from) continue;
      if (shown >= PAGE_LINES || bytes >= PAGE_BYTES) return { ...base, hunks: out, next: at - 1, masked };
      const one = maskLine(line.s, hide.has(line), LINE_MAX);
      if (!last) out.push(last = { header: hunk.header, lines: [] });
      last.lines.push({ ...line, s: one.s, ...(one.cut ? { cut: true as const } : {}) });
      masked += one.masked; shown++; bytes += Buffer.byteLength(one.s);
    }
  }
  return { ...base, hunks: out, next: null, masked, ...(cut ? { truncated: true as const } : {}) };
}

function lines(text: string): string[] {
  const out = text.split("\n");
  if (out.at(-1) === "") out.pop();
  return out.map(line => line.replace(/\r$/, ""));
}
function hashLines(list: string[]): string { return createHash("sha256").update(list.join("\n")).digest("hex").slice(0, 24); }
/** 의견을 단 줄과 그 앞뒤가 지금 어디에 있나(원래 자리에서 가까운 곳부터). 없으면 null. */
function findLines(text: string[], item: ReviewLine): number | null {
  const size = item.code.length, near = item.line - 1 - item.at, starts = Array.from({ length: Math.max(0, text.length - size + 1) }, (_, i) => i).sort((a, b) => Math.abs(a - near) - Math.abs(b - near));
  for (const start of starts) if (hashLines(text.slice(start, start + size)) === item.hash) return start + item.at + 1;
  return null;
}
