// 0.4.0(S7): 프로젝트를 GitHub 저장소와 잇는다. 올리기·PR 은 대표가 누른 카드(cards/push.ts·cards/pr.ts)로만 한다. 명세는 0.4.0 의 2-7.
// 로그인되어 있지 않으면 대표에게 연결 카드를 올린다(github-connect.ts).
//
// - 로그인은 gh 의 것을 그대로 쓴다. `gh auth token` 을 부르지 않고 토큰을 읽거나 적지 않는다.
// - 올리는 주소는 서버가 만든다. git 설정(url.*.insteadOf·pushInsteadOf)이 다른 곳으로 바꾸면 멈춘다.
// - 올리는 것은 카드에 적힌 커밋 하나다. 강제로 올리지 않는다: GitHub 에 먼저 올라온 것이 있으면 git 이 거절한다.
// - 끝났는지는 git 의 말이 아니라 `gh api` 로 다시 본다(저장소의 git 설정을 타지 않는 다른 길).
// - 카드를 만들기 전에는 저장소에 refs/iamceo/remote/<브랜치> 만 적는다. 누가 만든 브랜치도 움직이지 않는다.
// - 표준 오류는 그대로 보이지 않는다(gitFailureLine·pushFailureLine 이 비밀 값과 경로를 가린다).
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import { langsParam, renderServerText, textRef, type ServerTextCode, type ServerTextRef } from "../shared/server-text.ts";
import type { ChangeRisk, Decision, GitHubIssue, GitHubStatus, GitHubThread, Member, Message, Project, WorktreeRecord } from "../shared/types.ts";
import { Changes } from "./changes.ts";
import { prCardHandler } from "./cards/pr.ts";
import { pushCardHandler } from "./cards/push.ts";
import { bracketed } from "./delivery-text.ts";
import { awaitDoneTurnEnd, BUSY_MARKERS, changedPaths, clip, countOf, ignoredOnDisk, inspectMerge, linkedRequests, RISK_NAMES, type MergeCtx } from "./flows/worktree-merge.ts";
import { captureGh, ghExecutable, type GhResult } from "./gh-run.ts";
import { GithubConnect, type GithubConnectTimings, tokenVariable } from "./github-connect.ts";
import type { GitHubNote } from "./github-context.ts";
import { GitHubWatch, type TargetRow } from "./github-watch.ts";
import { flowOn, FlowRefused, projectFlows, savedFlow, V040_READY } from "./project-flow.ts";
import { redactSecrets } from "./secret-mask.ts";
import { isPm } from "./secretary.ts";
import { serverCards, type ServerCard, type ServerCardTargets } from "./server-cards.ts";
import { ApiError, type Store } from "./store.ts";
import { stripControls } from "./text.ts";
import { gitFailureLine, headBranch, inProgress, LOCK_WAIT, porcelainPaths, pushFailureLine, revParse, WT_TIMEOUTS } from "./worktrees.ts";

const API_TIMEOUT_MS = 20_000, PUSH_TIMEOUT_MS = 120_000, HEALTH_MS = 60_000, VERIFY_TRIES = 3, REREAD_MS = 10 * 60_000, LOG_LIMIT = 1024 * 1024;
const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})$/;
const PASSING_TIP = /^[0-9a-f]{40,64}$/;

// ---- 주소 ----

/** 주소가 github.com 의 저장소면 owner/name. https 와 ssh 만. */
export function repoOfUrl(url: string): string | null {
  let path: string;
  const scp = /^(?:[A-Za-z0-9_.-]+@)?github\.com:(?!\/\/)\/?(.+)$/i.exec(url);
  if (scp) path = scp[1]!;
  else {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return null; }
    const port = parsed.protocol === "ssh:" ? ["", "22"] : [""];
    if (!["https:", "ssh:"].includes(parsed.protocol) || parsed.hostname.toLowerCase() !== "github.com" || !port.includes(parsed.port) || parsed.search || parsed.hash) return null;
    path = parsed.pathname.slice(1);
  }
  const repo = path.replace(/\/$/, "").replace(/\.git$/, "");
  return REPO.test(repo) && !/\/\.{1,2}$/.test(repo) ? repo : null;
}
const sameRepo = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** `git config -z --get-regexp` 의 출력. */
export function configEntries(text: string): [key: string, value: string][] {
  return text.split("\0").filter(Boolean).map(item => { const cut = item.indexOf("\n"); return cut < 0 ? [item, ""] : [item.slice(0, cut), item.slice(cut + 1)]; });
}
/**
 * git 이 실제로 쓰는 주소(remote.c alias_url 과 같은 규칙): 맞는 앞머리 가운데 가장 긴 것을 바꾸고, 길이가 같으면 먼저 적힌 것이다. 올릴 때는 pushInsteadOf 를 먼저 보고,
 * 맞는 것이 없을 때만 insteadOf 를 본다. `git ls-remote --get-url` 은 pushInsteadOf 를 보이지 않아 쓸 수 없다.
 */
export function rewriteUrl(url: string, config: readonly (readonly [string, string])[], push: boolean): string {
  const pick = (name: string): string | null => {
    let best: { base: string; from: string } | null = null;
    for (const [key, from] of config) {
      const match = /^url\.([\s\S]*)\.([^.]+)$/i.exec(key);
      if (match?.[2]!.toLowerCase() === name && url.startsWith(from) && (!best || from.length > best.from.length)) best = { base: match[1]!, from };
    }
    return best && best.base + url.slice(best.from.length);
  };
  return (push ? pick("pushinsteadof") : null) ?? pick("insteadof") ?? url;
}

// ---- 이음 ----

type Problem = NonNullable<GitHubStatus["problem"]>;
const PROBLEMS: Record<Problem, ServerTextCode> = { not_installed: "github.not_installed", signed_out: "github.signed_out", no_permission: "github.no_permission", offline: "github.offline", repo_changed: "github.repo_changed" };
interface Health { problem: Problem | null; public: boolean | null; name: string | null }
export interface ApiAnswer { ok: boolean; status: number; body: any }
/** 올린 결과. offline 은 GitHub 를 볼 수 없어 올라갔는지 모르는 것이다. */
export type Upload = { state: "done"; already?: true } | { state: "moved" } | { state: "offline" } | { state: "failed"; line: string };

export interface GitHubHost {
  store: Store;
  env: NodeJS.ProcessEnv;
  /** 반영과 같은 검사·잠금(flows/worktree-merge.ts). */
  merge(): MergeCtx;
  /** 이 서버가 저장소와 GitHub 에 손대도 되는가(DB 사본으로 뜬 시험 서버는 거짓). */
  writable(): boolean;
  closed(): boolean;
  wakeLead(projectId: string, text: string): void;
  /** 시스템 글 하나. */
  tell(memberId: string, text: string, wake: boolean): void;
  asked(lead: Member, decision: Decision): void;
  /** 0.5.0: GitHub 연결 카드를 올렸다. inTurn 이 거짓이면 직원의 턴이 아니라 대표가 누른 일이 막힌 것이다. */
  askedConnect(member: Member, decision: Decision, inTurn: boolean): void;
  /** 0.5.0: 기다리던 직원을 깨운다. turns 는 그 직원이 부탁한 실행들. */
  wake(memberId: string, text: string, turns: readonly string[]): void;
  loginTimings?: GithubConnectTimings;
  requireInProject(projectId: string, ref: string): Member;
  sendOwner(projectId: string, req: { id: string; text: string; targetMemberId: string | null; note?: string }, note: GitHubNote): Promise<Message>;
  now?: () => number;
  verifyWaitMs?: number;
}

/** GitHub 의 PR 하나. head 는 PR 의 마지막 커밋, merged 는 합친 커밋(합쳐진 것만). */
export interface Pull { number: number; state: "open" | "merged" | "closed"; head?: string; merged?: string }
/** PR 만들기의 결과. unknown 은 답을 듣지 못해 만들어졌는지 모르는 것, refused 는 GitHub 이 거절하며 한 말이다. */
export type MadePr = { number: number } | { refused: string } | "unknown";
/** 맞추기의 결과. note 는 작업본을 맞추지 못한 까닭 한 줄이다. */
type Synced = { base: boolean; worktree: boolean; note?: string };
export interface GitHubToolArgs { action: "push" | "pr" | "status"; member?: string; title?: string; summary?: string; issue?: number }
const refuse = (code: ErrorCode, text: string = ERROR_CODES[code].ko, status = 409) => new ApiError(status, text, code);
/** 이 Mac 의 gh 가 로그인되어 있지 않아 못 한 것. 직원의 도구와 카드에서는 대표에게 연결 카드를 올린다. */
class SignedOut extends ApiError {}
const encodeRef = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");
export const pullUrl = (repo: string, number: number) => `https://github.com/${repo}/pull/${number}`;

export class GitHubLink {
  readonly watch: GitHubWatch;
  /** 0.5.0: 이 Mac 의 GitHub 로그인과 연결 카드. */
  readonly connect: GithubConnect;
  private readonly store: Store;
  /** 그만 지켜보는 PR 을 마지막으로 다시 읽은 때. */
  private readonly reread = new Map<string, number>();
  private readonly health = new Map<string, { at: number; value: Promise<Health> }>();

  constructor(readonly host: GitHubHost) {
    this.store = host.store;
    this.watch = new GitHubWatch(this);
    this.connect = new GithubConnect({ store: host.store, env: host.env, gh: () => this.gh(), writable: () => host.writable(), asked: host.askedConnect, tell: host.wake,
      account: async () => { const { ok, status, body } = await this.api(["user"]); return { login: ok && typeof body?.login === "string" ? body.login : null, out: status === 401 }; },
      now: () => this.now(), ...(host.loginTimings ? { timings: host.loginTimings } : {}) });
    this.connect.onConnected(() => this.health.clear());
    const flows = projectFlows(this.store), cards = serverCards(this.store);
    flows.checkGitHub = project => this.check(project);
    flows.onChange((projectId, before, after) => {
      if (before.github === after.github) return;
      if (after.github) { this.watch.resume(projectId); return; }
      this.watch.pause(projectId);
      for (const kind of ["push", "pr"] as const) for (const card of cards.list(kind, projectId)) cards.withdraw(card.decisionId, textRef("card.github_off"));
      this.connect.withdraw(projectId);
    });
    // 기능이 안 되는 서버에는 카드도 없다.
    if (!V040_READY.github) return;
    cards.register(pushCardHandler(this));
    cards.register(prCardHandler(this));
  }

  now(): number { return (this.host.now ?? Date.now)(); }
  say(ref: ServerTextRef): string { return this.store.renderText(ref); }

  // ---- 부르기 ----
  private gh(): string | null { return this.tool("gh"); }
  private tool(name: "gh" | "git"): string | null {
    return ghExecutable(name, process.env.IAMCEO_TEST ? { ...this.host.env, IAMCEO_TEST: "1" } : this.host.env);
  }
  /** gh api 하나. 던지지 않는다. status 0 은 GitHub 에 닿지 못한 것, 401 은 로그인하지 않은 것, 429 는 요청 한도를 넘은 것이다(GitHub 은 403 으로도 답한다). */
  async api(args: string[], timeoutMs = API_TIMEOUT_MS): Promise<ApiAnswer> {
    const gh = this.gh();
    if (!gh) return { ok: false, status: 0, body: null };
    const result = await captureGh([gh, "api", ...args], { env: this.host.env, timeoutMs });
    let body: any = null;
    try { body = JSON.parse(result.stdout); } catch { /* 글이거나 비었다 */ }
    if (result.code === 0) return { ok: true, status: 200, body };
    const status = result.timedOut ? 0 : Number(body?.status) || Number(/HTTP (\d{3})/.exec(result.stderr)?.[1]) || (result.code === 4 || /gh auth login/.test(result.stderr) ? 401 : 0);
    return { ok: false, status: status === 403 && /rate limit/i.test(String(body?.message ?? result.stderr)) ? 429 : status, body };
  }
  /** 검사 기록의 끝부분. 없으면 null. */
  async logTail(repo: string, jobId: number): Promise<string | null> {
    const gh = this.gh();
    if (!gh) return null;
    const result = await captureGh([gh, "api", `repos/${repo}/actions/jobs/${jobId}/logs`], { env: this.host.env, timeoutMs: 60_000, limit: LOG_LIMIT, keep: "tail" });
    return result.code === 0 && result.stdout.trim() ? result.stdout : null;
  }
  /** 원격과 이야기하는 git. 로그인은 gh 가 준다: 저장소나 사용자 설정의 다른 도우미는 비운다. */
  private network(cwd: string, args: string[]): Promise<GhResult> {
    const git = this.tool("git"), gh = this.gh();
    if (!git || !gh) return Promise.resolve({ code: -1, stdout: "", stderr: "", timedOut: false });
    return captureGh([git, "-C", cwd, "-c", "credential.helper=", "-c", `credential.helper=!'${gh.replaceAll("'", "'\\''")}' auth git-credential`,
      "-c", "http.sslVerify=true", "-c", "http.https://github.com/.sslVerify=true", ...args], { env: this.host.env, timeoutMs: PUSH_TIMEOUT_MS });
  }
  /** 올릴 때와 같은 환경으로 git 설정을 읽는다. */
  private async config(cwd: string, pattern: string): Promise<[string, string][]> {
    const git = this.tool("git");
    const result = git ? await captureGh([git, "-C", cwd, "config", "-z", "--get-regexp", pattern], { env: this.host.env, timeoutMs: WT_TIMEOUTS.read }) : null;
    // 1 은 맞는 것이 없다는 뜻이다. 그 밖에는 주소가 바뀌는지 알 수 없다.
    if (!result || (result.code !== 0 && result.code !== 1)) throw refuse("github_not_ready", this.say(textRef("github.git_config")));
    return configEntries(result.stdout);
  }

  // ---- 연결 확인 ----
  /** 프로젝트의 origin 이 가리키는 GitHub 저장소. 아니면 null. written 은 git 설정이 바꾸기 전에 적힌 그대로의 것이다. */
  private async origin(project: Project): Promise<{ repo: string | null; written: string | null }> {
    const entries = await this.config(project.cwd, "^(url\\.|remote\\.origin\\.url$)"), url = entries.find(([key]) => key.toLowerCase() === "remote.origin.url")?.[1];
    return { repo: url ? repoOfUrl(rewriteUrl(url, entries, false)) : null, written: url ? repoOfUrl(url) : null };
  }
  private look(repo: string, fresh = false): Promise<Health> {
    const key = repo.toLowerCase(), held = this.health.get(key);
    if (!fresh && held && this.now() - held.at < HEALTH_MS) return held.value;
    const value = (async (): Promise<Health> => {
      if (!this.gh() || !this.tool("git")) return { problem: "not_installed", public: null, name: null };
      const { ok, status, body } = await this.api([`repos/${repo}`]);
      if (ok) this.connect.noticed();
      if (ok && typeof body?.full_name === "string") return { problem: body.permissions?.push === true && !body.archived ? null : "no_permission", public: body.private === false, name: body.full_name };
      return { problem: status === 401 ? "signed_out" : status === 403 || status === 404 || status === 451 ? "no_permission" : "offline", public: null, name: null };
    })();
    this.health.set(key, { at: this.now(), value });
    return value;
  }
  private problem(health: Health): ApiError | null {
    if (health.problem === "signed_out") return new SignedOut(409, this.signedOut(), "github_not_ready");
    return health.problem ? refuse("github_not_ready", this.say(textRef(PROBLEMS[health.problem]))) : null;
  }
  /** 환경 값의 토큰이 맞지 않는 것이면 앱에서 연결해도 풀리지 않는다. 그 까닭까지 말한다. */
  private signedOut(): string {
    const name = tokenVariable(this.host.env);
    return name ? `${this.say(textRef("github.signed_out_env"))} ${this.say(textRef("github.login_env", { name }))}` : this.say(textRef("github.signed_out"));
  }
  /** 대표가 누른 카드가 GitHub 에 닿지 못했다. 로그인이 풀린 것이면 연결 카드도 올린다. 카드에 적을 까닭을 준다. */
  async lost(projectId: string, repo: string): Promise<ServerTextRef> {
    const lead = this.store.getConductor(projectId), out = (await this.look(repo, true)).problem === "signed_out";
    return textRef(out && lead && this.connect.ask(lead, false) !== null ? "card.github_signed_out" : "card.github_offline");
  }

  /** 설정을 켤 때의 검사(project-flow.ts). 저장소 이름을 준다. */
  private async check(project: Project): Promise<string> {
    if (!V040_READY.github) throw new FlowRefused("github_not_ready");
    const no = (ref: ServerTextRef) => new FlowRefused("github_not_ready", this.say(ref));
    if (!this.gh() || !this.tool("git")) throw no(textRef("github.not_installed"));
    const top = await this.host.merge().git.run(project.cwd, ["rev-parse", "--show-toplevel"], { timeoutMs: WT_TIMEOUTS.read });
    // 저장소의 안쪽 폴더면 카드에 보이지 않는 바깥 파일까지 올라간다.
    if (top.code !== 0 || !sameFolder(top.stdout.replace(/\n$/, ""), project.cwd)) throw no(textRef("github.not_top"));
    let repo: string | null;
    try { ({ repo } = await this.origin(project)); } catch (error) { throw new FlowRefused("github_not_ready", (error as Error).message); }
    if (!repo) throw no(textRef("github.no_origin"));
    const health = await this.look(repo, true);
    const problem = this.problem(health);
    if (problem) throw new FlowRefused("github_not_ready", problem.message);
    if (!sameRepo(health.name, repo)) throw no(textRef("github.renamed", { repo: health.name! }));
    return health.name!;
  }

  /** 켜져 있고 origin 이 켤 때와 같은 저장소인지 본다. */
  async linked(projectId: string): Promise<{ project: Project; repo: string }> {
    const project = this.store.requireProject(projectId), repo = savedFlow(this.store, projectId).githubRepo;
    if (!flowOn(this.store, projectId, "github") || !repo) throw refuse("github_not_ready", this.say(textRef("github.off")));
    if (!this.host.writable()) throw refuse("worktree_writes_disabled");
    const origin = await this.origin(project);
    if (!sameRepo(origin.repo, repo)) throw refuse(sameRepo(origin.written, repo) ? "github_url_rewritten" : "github_repo_changed");
    return { project, repo };
  }
  private async ready(projectId: string): Promise<{ project: Project; repo: string; public: boolean }> {
    const link = await this.linked(projectId), health = await this.look(link.repo, true), problem = this.problem(health);
    if (problem) throw problem;
    return { ...link, public: health.public === true };
  }
  async isPublic(repo: string): Promise<boolean | null> { return (await this.look(repo, true)).public; }

  // ---- 원격의 끝 ----
  /** GitHub 의 브랜치 끝. 없으면 null, 볼 수 없으면 "offline". */
  async ref(repo: string, branch: string): Promise<string | null | "offline"> {
    const { ok, status, body } = await this.api([`repos/${repo}/git/ref/heads/${encodeRef(branch)}`]);
    if (ok) return typeof body?.object?.sha === "string" && body.ref === `refs/heads/${branch}` && PASSING_TIP.test(body.object.sha) ? body.object.sha : null;
    // 409 는 빈 저장소다.
    return status === 404 || status === 409 ? null : "offline";
  }
  /** 원격의 끝을 읽어 refs/iamceo/remote/<브랜치> 로 남긴다(커밋과 파일을 세려고). */
  private async remoteTip(project: Project, repo: string, branch: string): Promise<string | null> {
    const sha = await this.ref(repo, branch);
    if (sha === "offline") throw refuse("github_not_ready", this.say(textRef("github.offline")));
    if (!sha) return null;
    const failed = await this.bring(project, repo, sha, `refs/heads/${branch}`);
    if (failed) throw refuse("github_not_ready", failed);
    await this.host.merge().git.run(project.cwd, ["update-ref", `refs/iamceo/remote/${branch}`, sha], { read: false });
    return sha;
  }
  /** 커밋이 이 저장소에 없으면 GitHub 의 ref 에서 받는다. 받지 못했으면 까닭, 있으면 null. */
  private async bring(project: Project, repo: string, sha: string, ref: string): Promise<string | null> {
    const { git } = this.host.merge(), here = () => git.run(project.cwd, ["cat-file", "-e", `${sha}^{commit}`], { timeoutMs: WT_TIMEOUTS.read, env: { GIT_NO_LAZY_FETCH: "1" } }).then(r => r.code === 0);
    if (await here()) return null;
    const url = await this.address(project, repo, false);
    const got = await this.network(project.cwd, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--no-auto-maintenance", url, ref]);
    return got.code === 0 && await here() ? null : `${this.say(textRef("github.fetch_failed"))}${got.code !== 0 ? ` (${gitFailureLine(got)})` : ""}`;
  }
  /** 프로젝트 폴더가 서 있는 브랜치. */
  private async current(project: Project): Promise<string | null> {
    const at = await this.host.merge().git.run(project.cwd, ["symbolic-ref", "-q", "HEAD"], { timeoutMs: WT_TIMEOUTS.read });
    return at.code === 0 && at.stdout.startsWith("refs/heads/") ? at.stdout.trim().slice(11) : null;
  }
  private async contains(project: Project, inside: string, tip: string): Promise<boolean> {
    const { code } = await this.host.merge().git.run(project.cwd, ["merge-base", "--is-ancestor", inside, tip], { timeoutMs: WT_TIMEOUTS.read });
    return code === 0;
  }

  /** 서버가 만든 주소. git 설정이 다른 저장소로 바꾸면 거절한다. */
  private async address(project: Project, repo: string, push: boolean): Promise<string> {
    const url = `https://github.com/${repo}.git`, entries = await this.config(project.cwd, "^(url|remote)\\.");
    // 주소와 같은 이름의 원격이 있으면 git 은 주소가 아니라 그 원격의 설정을 쓴다.
    if (entries.some(([key]) => key.startsWith(`remote.${url}.`)) || !sameRepo(repoOfUrl(rewriteUrl(url, entries, push)), repo)) throw refuse("github_url_rewritten");
    return url;
  }

  // ---- 올리기 ----
  /** 카드에 적힌 커밋 하나를 올리고 GitHub 에서 확인한다. 이미 올라가 있으면 다시 올리지 않는다. */
  async upload(project: Project, { repo, branch, sha, remoteSha }: { repo: string; branch: string; sha: string; remoteSha: string | null }): Promise<Upload> {
    const before = await this.ref(repo, branch);
    if (before === "offline") return { state: "offline" };
    if (before === sha) return { state: "done", already: true };
    if (before !== remoteSha) return { state: "moved" };
    const url = await this.address(project, repo, true);
    const pushed = await this.network(project.cwd, ["push", "--no-follow-tags", "--recurse-submodules=no", url, `${sha}:refs/heads/${branch}`]);
    let after: string | null | "offline" = "offline";
    for (let i = 0; i < VERIFY_TRIES; i++) {
      if (i) await Bun.sleep(this.host.verifyWaitMs ?? 1_500);
      after = await this.ref(repo, branch);
      if (after === sha) return { state: "done" };
    }
    if (after === "offline") return { state: "offline" };
    return after === remoteSha ? { state: "failed", line: pushFailureLine(pushed) } : { state: "moved" };
  }
  /** 카드의 커밋이 아직 그 브랜치에 있는가. 뒤에 커밋이 늘어난 것은 괜찮다(카드의 커밋만 올린다). 되감겼으면 올리면 안 된다. */
  async stillThere(project: Project, branch: string, sha: string): Promise<boolean> {
    const tip = await revParse(this.host.merge().git, project.cwd, `refs/heads/${branch}`);
    return !!tip && await this.contains(project, sha, tip);
  }

  // ---- 도구 ----
  /** github 도구(총괄·PM). */
  async run(lead: Member, input: GitHubToolArgs): Promise<string> {
    try { return await this.act(lead, input); } catch (error) {
      const asked = error instanceof SignedOut ? this.connect.ask(lead) : null;
      if (asked === null) throw error;
      return asked;
    }
  }
  private async act(lead: Member, input: GitHubToolArgs): Promise<string> {
    if (input.action === "status") return this.statusText(lead);
    if (this.store.requireProject(lead.projectId).archived) throw refuse("ask_project_archived");
    const clean = (text: string | undefined) => stripControls(text ?? "").trim();
    const args = { ...input, title: clean(input.title).replace(/\s+/g, " "), summary: clean(input.summary) };
    return args.action === "push" ? this.askPush(lead, args) : this.askPr(lead, args);
  }

  private async askPush(lead: Member, input: GitHubToolArgs & { summary: string }): Promise<string> {
    const { project, repo, public: open } = await this.ready(lead.projectId), { git } = this.host.merge();
    const member = input.member ? this.host.requireInProject(lead.projectId, input.member) : null;
    const branch = await this.current(project), sha = branch && await revParse(git, project.cwd, `refs/heads/${branch}`);
    if (!branch || !sha) throw refuse("merge_base_not_checked_out", this.say(textRef("github.no_branch")));
    await this.address(project, repo, true);
    const remoteSha = await this.remoteTip(project, repo, branch);
    if (remoteSha === sha) return this.say(textRef("github.nothing", { branch }));
    if (remoteSha && !await this.contains(project, remoteSha, sha)) throw refuse("github_remote_ahead", `${ERROR_CODES.github_remote_ahead.ko}. ${this.say(textRef("github.remote_ahead", { branch }))}`);
    const base = remoteSha ?? await this.shared(project, repo, branch, sha), brief = await this.brief(project, "project", base, sha), { summary } = input;
    const cards = serverCards(this.store), extra = this.extra(brief.risks, brief.history, open);
    return this.post(lead, () => cards.list("push", project.id).filter(card => card.target.branch === branch), before => cards.ask({ kind: "push",
      target: { repo, branch, sha, remoteSha, public: open, memberId: member?.id ?? null }, change: { source: "project", key: brief.key, files: brief.files, risks: brief.risks },
      decision: { projectId: project.id, memberId: lead.id, who: lead.name, title: "", replaces: before, options: [{ k: "push", label: "" }, { k: "fix", label: "", needsNote: true }],
        texts: { text: textRef("card.push", { top: extra.top, summary: redactSecrets(summary), files: String(brief.files), commits: String(brief.commits), repo, branch, extra: langsParam(extra.rest("ko"), extra.rest("en")) }),
          options: { push: { label: textRef("card.push.option_push") }, fix: { label: textRef("card.merge.option_fix") } } } } }), brief);
  }

  private async askPr(lead: Member, input: GitHubToolArgs & { title: string; summary: string }): Promise<string> {
    const { project, repo, public: open } = await this.ready(lead.projectId), ctx = this.host.merge(), { store } = this;
    this.publicText(project.id, input.title, input.summary);
    const waited = await awaitDoneTurnEnd(ctx, lead, { member: input.member });
    const found = await ctx.flows.withLock(project.id, Math.max(1_000, LOCK_WAIT.tool - waited), () => inspectMerge(ctx, lead, { member: input.member }, { basis: "skip", onWorking: id => ctx.flows.noteMergeWaiting(id, lead.id) }));
    if (!found.ok) { if (found.conflict) return found.text; throw found.error; }
    const { wt, target: sha, commits: own } = found.plan, base = wt.baseRef;
    await this.address(project, repo, true);
    const cards = serverCards(store), same = () => cards.list("pr", project.id).filter(card => card.target.worktreeId === wt.id);
    let row = this.watch.openPr(project.id, wt.id, repo);
    if (row?.number) {
      const pull = await this.pull(repo, row.number);
      if (pull === "offline") throw refuse("github_not_ready", this.say(textRef("github.offline")));
      // GitHub 에서 닫혔거나 이미 합쳐졌다. 새 PR 로 올린다.
      if (pull.state !== "open") { this.watch.ended(project.id, repo, pull); row = null; }
    }
    const baseTip = await this.remoteTip(project, repo, base);
    if (!baseTip) throw refuse("github_not_ready", this.say(textRef("github.base_missing", { branch: base })));
    if (!row) {
      await this.mergedFirst(project, repo, wt.id, baseTip, sha);
      // 팀장이 기준 브랜치를 작업본에 합쳤으면 앞 PR 은 더 맞출 것이 없다. '맞추기'를 남겨 두지 않는다.
      for (const old of this.watch.unsynced(project.id, wt.id, repo)) {
        const commit = this.watch.mergeCommit(old);
        if (commit && await this.contains(project, commit, sha) && await this.contains(project, commit, `refs/heads/${base}`)) this.watch.synced(old);
      }
    }
    const { branch, remoteSha } = row ? { branch: row.branch, remoteSha: await this.remoteTip(project, repo, row.branch) } : await this.newBranch(project, repo, wt, sha, same());
    if (row && remoteSha === sha) return this.say(textRef("github.nothing", { branch: `PR #${row.number}` }));
    if (remoteSha && !await this.contains(project, remoteSha, sha)) throw refuse("github_remote_ahead", `${ERROR_CODES.github_remote_ahead.ko}. ${this.say(textRef("github.pr_ahead", { number: String(row?.number ?? "?") }))}`);
    const brief = await this.brief(project, wt.id, baseTip, sha), extra = this.extra(brief.risks, brief.history, open);
    const dropped = isPm(store, lead) ? linkedRequests(store, wt).filter(r => r.stage === "dropped") : [], others = Math.max(0, brief.commits - own);
    const lines: ServerTextRef[] = [...(others ? [textRef("card.pr.others", { count: String(others) })] : []), ...(dropped.length ? [textRef("card.merge.dropped", { list: dropped.map(r => clip(r.summary, 60)).join(" / ") })] : [])];
    const more = (lang: "ko" | "en") => extra.rest(lang) + lines.map(ref => `\n${renderServerText(ref, lang)}`).join("");
    const name = (wt.memberId && store.getMember(wt.memberId)?.name) || wt.memberName, title = redactSecrets(input.title), summary = redactSecrets(input.summary);
    return this.post(lead, same, before => cards.ask({ kind: "pr",
      target: { repo, branch, sha, worktreeId: wt.id, title, issue: input.issue ?? null, body: summary, base, remoteSha, number: row?.number ?? null, files: brief.files, public: open },
      change: { source: wt.id, key: brief.key, files: brief.files, risks: brief.risks },
      decision: { projectId: project.id, memberId: lead.id, who: lead.name, title: "", replaces: before, options: [{ k: "pr", label: "" }, { k: "fix", label: "", needsNote: true }],
        texts: { text: textRef(row ? "card.pr_again" : "card.pr", { name, number: String(row?.number ?? ""), top: extra.top, title, summary, files: String(brief.files), commits: String(brief.commits), repo, extra: langsParam(more("ko"), more("en")) }),
          options: { pr: { label: textRef(row ? "card.pr_again.option_pr" : "card.pr.option_pr") }, fix: { label: textRef("card.merge.option_fix") } } } } }), brief);
  }

  /**
   * 이 작업본의 앞 PR 이 squash 나 rebase 로 합쳐졌으면 작업본의 커밋은 기준 브랜치에 없는 것으로 보인다. 그대로 올리면 이미 합쳐진 커밋까지 새 PR 에 들어가므로,
   * 합쳐진 커밋이 작업본에 들어온 뒤에 올리게 한다(대표가 맞추기를 누르거나, 팀장이 기준 브랜치를 합친다).
   */
  private async mergedFirst(project: Project, repo: string, worktreeId: string, baseTip: string, sha: string): Promise<void> {
    const row = this.watch.lastMerged(project.id, worktreeId, repo), commit = row && this.watch.mergeCommit(row);
    if (!row || !commit || !await this.contains(project, commit, baseTip)) return;
    if (await this.contains(project, commit, sha) || await this.contains(project, this.watch.head(row) ?? row.sha, baseTip)) return;
    throw refuse("github_sync_blocked", this.say(textRef("github.merged_first", { number: String(row.number) })));
  }

  /** 공개될 수 있는 글에 대표 원문이나 IAMCEO 안의 번호가 들어가지 않게 한다. */
  private publicText(projectId: string, title: string, summary: string): void {
    const inner = /(?<![A-Za-z0-9_])(?:msg|r|d|m|t|w|p)_[A-Za-z0-9]{12}(?![A-Za-z0-9_])/;
    // 설명에 섞인 것도 알아보게 줄과 문장으로도 나눈다. 짧은 말은 대표가 쓴 말과 우연히 같을 수 있다.
    const parts = summary.split(/\n+|(?<=[.!?。…])\s+/).map(part => part.replace(/^\s*(?:[-*•>]|\d+[.)])\s+/, "").replace(/[\s.!?。…]+$/, ""));
    const owner = [...new Set([title, summary, ...parts])].some(text => text.length >= 20 && this.host.merge().host.findQuoteSource?.(projectId, text));
    if (inner.test(title) || inner.test(summary) || owner) throw new ApiError(400, this.say(textRef("github.private_text")), "invalid_body");
  }
  /** 처음 올리는 브랜치면 GitHub 의 기본 브랜치와 갈라진 곳부터 센다. 아무것도 없는 저장소면 null. */
  private async shared(project: Project, repo: string, branch: string, sha: string): Promise<string | null> {
    const main = (await this.api([`repos/${repo}`])).body?.default_branch;
    if (typeof main !== "string" || !main || main === branch) return null;
    const tip = await this.remoteTip(project, repo, main), from = tip ? await this.host.merge().git.run(project.cwd, ["merge-base", tip, sha], { timeoutMs: WT_TIMEOUTS.read }) : null;
    return from?.code === 0 ? from.stdout.trim().split("\n")[0]! : null;
  }
  /** PR 마다 새 브랜치 `iamceo/<작업본>-<차례>`. 앞 카드가 올리다 만 브랜치는 이어 쓴다. */
  private async newBranch(project: Project, repo: string, wt: WorktreeRecord, sha: string, cards: ServerCard<"pr">[]): Promise<{ branch: string; remoteSha: string | null }> {
    // 같은 이름으로 올린 PR 이 GitHub 에 이미 있으면(다른 프로젝트나 지운 프로젝트의 것) 그 이름을 다시 쓰지 않는다.
    const pulls = async (branch: string) => { const found = await this.pullsOf(repo, branch); if (found === "offline") throw refuse("github_not_ready", this.say(textRef("github.offline"))); return found; };
    const used = this.watch.branches(project.id), half = cards.find(card => card.target.number == null && !used.has(card.target.branch) && card.target.repo === repo);
    if (half) {
      const remoteSha = await this.remoteTip(project, repo, half.target.branch);
      if ((!remoteSha || (remoteSha === half.target.sha && await this.contains(project, remoteSha, sha))) && (await pulls(half.target.branch)).every(pull => pull.state === "open" && pull.head === remoteSha)) return { branch: half.target.branch, remoteSha };
    }
    for (let n = 1; n <= 200; n++) {
      const branch = `${wt.branch}-${n}`;
      if (used.has(branch)) continue;
      const tip = await this.ref(repo, branch);
      if (tip === "offline") throw refuse("github_not_ready", this.say(textRef("github.offline")));
      if (!tip && !(await pulls(branch)).length) return { branch, remoteSha: null };
    }
    throw refuse("merge_unknown");
  }

  /** 카드에 보일 것. 하나라도 읽지 못하면 카드를 올리지 않는다. */
  private async brief(project: Project, source: string, base: string | null, sha: string): Promise<{ key: string; files: number; risks: ChangeRisk[]; commits: number; history: boolean }> {
    const { git } = this.host.merge(), changes = new Changes({ store: this.store, git });
    const [brief, history, commits] = await Promise.all([base ? changes.mergeBrief(project.id, source, base, sha) : changes.firstBrief(project.id, source, sha), changes.secretInHistory(project.id, base, sha),
      countOf(git, project.cwd, ["rev-list", "--count", sha, ...(base ? [`^${base}`] : [])])]);
    if (!brief || history === null || commits === null) throw refuse("changes_unreadable", `${ERROR_CODES.changes_unreadable.ko}. ${this.say(textRef("github.unreadable"))}`);
    const now = brief.risks.includes("secret");
    return { ...brief, commits, history: history && !now, risks: history && !now ? [...brief.risks, "secret"] : brief.risks };
  }
  /** 맨 위의 비밀 값 알림과, 아래의 공개 여부·확인할 것. 옛 앱도 글로 본다. */
  private extra(risks: ChangeRisk[], history: boolean, open: boolean): { top: ReturnType<typeof langsParam>; rest: (lang: "ko" | "en") => string } {
    const top = risks.includes("secret") ? textRef(history ? "card.push.secret_history" : "card.push.secret") : null, others = risks.filter(risk => risk !== "secret");
    const rest = (lang: "ko" | "en") => [textRef(open ? "card.push.public" : "card.push.private"),
      ...(others.length ? [textRef("card.merge.risks", { list: others.map(risk => renderServerText(textRef(RISK_NAMES[risk]), lang)).join(", ") })] : [])].map(ref => `\n${renderServerText(ref, lang)}`).join("");
    return { top: langsParam(...(["ko", "en"] as const).map(lang => top ? `${renderServerText(top, lang)}\n\n` : "") as [string, string]), rest };
  }
  /** 같은 것을 묻는 앞 카드를 닫고 새 카드를 올린다. */
  private post(lead: Member, same: () => ServerCard[], ask: (before: string | null) => Decision, brief: { files: number; commits: number }): string {
    const { store } = this, cards = serverCards(store);
    const decision = store.transaction(() => {
      if (store.requireProject(lead.projectId).archived) throw refuse("ask_project_archived");
      if (!flowOn(store, lead.projectId, "github")) throw refuse("github_not_ready", this.say(textRef("github.off")));
      const found = same();
      if (found.some(card => card.state === "running")) throw refuse("github_uploading");
      const before = found.filter(card => card.state === "asked" && store.getDecision(card.decisionId)?.status === "open"), decision = ask(before[0]?.decisionId ?? null);
      for (const card of before) { store.setDecisionReplacedBy(card.decisionId, decision.id); cards.withdraw(card.decisionId, textRef("card.replaced")); }
      return decision;
    });
    this.host.asked(lead, decision);
    return this.say(textRef("github.card_asked", { id: decision.id, files: String(brief.files), commits: String(brief.commits) }));
  }

  // ---- PR 만들기 ----
  /** 그 브랜치로 만든 PR 들(닫힌 것도). 볼 수 없으면 "offline". */
  async pullsOf(repo: string, branch: string): Promise<Pull[] | "offline"> {
    const { ok, body } = await this.api([`repos/${repo}/pulls?state=all&per_page=30&head=${encodeURIComponent(`${repo.split("/")[0]}:${branch}`)}`]);
    return ok && Array.isArray(body) ? body.map(readPull).filter(pull => pull !== null) : "offline";
  }
  /** 번호로 읽은 PR. 없어졌으면 닫힌 것으로 본다. */
  async pull(repo: string, number: number): Promise<Pull | "offline"> {
    const { ok, status, body } = await this.api([`repos/${repo}/pulls/${number}`]);
    return ok ? readPull(body) ?? "offline" : status === 404 ? { number, state: "closed" } : "offline";
  }
  /** 본문은 PM 의 설명, 파일 수, 닫을 이슈뿐이다. 카드의 커밋으로 열려 있는 PR 이 이미 있으면 그것을 준다. */
  async createPr(target: ServerCardTargets["pr"]): Promise<MadePr> {
    const ours = async () => { const all = await this.pullsOf(target.repo, target.branch); return all === "offline" ? all : all.find(pull => pull.state === "open" && pull.head === target.sha)?.number ?? null; };
    const found = await ours();
    if (found === "offline") return "unknown";
    if (found) return { number: found };
    const body = [target.body ?? "", this.say(textRef("github.pr_files", { files: String(target.files ?? 0) })), ...(target.issue ? [`Closes #${target.issue}`] : [])].filter(Boolean).join("\n\n");
    const made = await this.api(["-X", "POST", `repos/${target.repo}/pulls`, "-f", `title=${target.title}`, "-f", `body=${body}`, "-f", `head=${target.branch}`, "-f", `base=${target.base}`]);
    if (made.ok && Number.isSafeInteger(made.body?.number)) return { number: made.body.number };
    // 답을 듣지 못했어도 만들어졌을 수 있다. GitHub 이 거절한 것이 분명할 때만 만들지 못했다고 한다.
    let again: Awaited<ReturnType<typeof ours>> = null;
    for (let i = 0; i < VERIFY_TRIES && !again; i++) {
      // 앞서 만든 PR 은 방금 올린 커밋을 1~2초 뒤에야 보인다.
      if (i) await Bun.sleep(this.host.verifyWaitMs ?? 1_500);
      again = await ours();
    }
    if (again === "offline") return "unknown";
    if (again) return { number: again };
    const why = made.status === 401 ? this.say(textRef("github.signed_out")) : refusal(made.body);
    return made.status >= 400 && made.status < 500 && made.status !== 429 && !/already exists/i.test(why) ? { refused: why } : "unknown";
  }

  // ---- 앱 ----
  async status(projectId: string): Promise<GitHubStatus> {
    const project = this.store.requireProject(projectId), repo = savedFlow(this.store, projectId).githubRepo;
    if (!flowOn(this.store, projectId, "github") || !repo) return { enabled: false, repo: null, public: null, problem: null, targets: [] };
    const [origin, health] = await Promise.all([this.origin(project).catch(() => null), this.look(repo), this.lateMerges(projectId, repo)]);
    return { enabled: true, repo, public: health.public, problem: sameRepo(origin?.repo ?? null, repo) ? health.problem : "repo_changed", targets: this.watch.list(projectId, repo) };
  }
  /** 그만 지켜보는 PR(7일 동안 변화 없음)도 그 뒤에 합쳐졌을 수 있다. 상태를 볼 때 가끔 다시 읽는다. */
  private async lateMerges(projectId: string, repo: string): Promise<void> {
    if (!this.host.writable()) return;
    await Promise.all(this.watch.stoppedPulls(projectId, repo).map(async number => {
      const key = `${repo.toLowerCase()}#${number}`;
      if (this.now() - (this.reread.get(key) ?? 0) < REREAD_MS) return;
      this.reread.set(key, this.now());
      const pull = await this.pull(repo, number);
      if (pull !== "offline" && pull.state !== "open") this.watch.ended(projectId, repo, pull);
    }));
  }
  private async statusText(lead: Member): Promise<string> {
    const { projectId } = lead;
    const { repo, public: open, problem, targets } = await this.status(projectId);
    if (!repo) throw refuse("github_not_ready", this.say(textRef("github.off")));
    const asked = problem === "signed_out" ? this.connect.ask(lead) : null;
    if (asked !== null) return `${repo} · ${asked}`;
    const head = `${repo} (${open === null ? "?" : open ? "public" : "private"})${problem ? ` · ${problem === "signed_out" ? this.signedOut() : this.say(textRef(PROBLEMS[problem]))}` : ""}`;
    // 검사 이름과 PR 제목은 GitHub 에서 온 글이라 한 줄로 묶어 싣는다.
    return [head, ...targets.map(t => `- ${t.kind === "pr" ? `PR #${t.number}` : t.branch}: ${t.noChecks ? "no checks" : t.state}${t.failed.length ? ` (${t.failed.map(f => bracketed(f.name)).join(", ")})` : ""}${t.threads ? `, threads ${t.threads}` : ""}${t.url ? ` ${t.url}` : ""}`),
      ...(targets.length ? [] : [this.say(textRef("github.no_targets"))])].join("\n");
  }

  /** 열린 이슈(PR 은 뺀다). 글은 GitHub 의 것이라 앱이 보여 주기만 한다. */
  async issues(projectId: string): Promise<GitHubIssue[]> {
    const { repo } = await this.ready(projectId), { ok, body } = await this.api([`repos/${repo}/issues?state=open&per_page=50`]);
    if (!ok || !Array.isArray(body)) throw refuse("github_not_ready", this.say(textRef("github.offline")));
    return body.filter(item => Number.isSafeInteger(item?.number) && !item.pull_request).map(item => ({ number: item.number, title: short(item.title, 300), url: `https://github.com/${repo}/issues/${item.number}`,
      author: short(item.user?.login, 60), labels: (Array.isArray(item.labels) ? item.labels : []).map((label: any) => short(label?.name ?? label, 60)).filter(Boolean).slice(0, 10), updatedAt: String(item.updated_at ?? "") }));
  }
  /** 이슈를 일로 맡긴다. 대표 글에는 번호와 주소, 대표가 쓴 메모만 있고 이슈의 글은 자료로 붙는다. */
  async assignIssue(projectId: string, number: number, req: { id: string; note: string }): Promise<Message> {
    const { repo } = await this.ready(projectId), { ok, body, status } = await this.api([`repos/${repo}/issues/${number}`]);
    if (!ok || body?.number !== number || body.pull_request) throw status === 404 || ok ? refuse("not_found", undefined, 404) : refuse("github_not_ready", this.say(textRef("github.offline")));
    const url = `https://github.com/${repo}/issues/${number}`, said = this.say(textRef("github.assign_issue", { issue: langsParam(`#${number}${/[013678]$/.test(String(number)) ? "을" : "를"}`, `#${number}`) }));
    // 비서 모드면 비서가 아니라 PM 이 받는다: 비서는 붙은 자료를 PM 에게 그대로 넘기지 못한다(sendReview 와 같다).
    return this.host.sendOwner(projectId, { id: req.id, text: [`${said} ${url}`, req.note].filter(Boolean).join("\n\n"), targetMemberId: null, note: req.note },
      { kind: "issue", said, note: req.note, items: [{ head: `#${number} ${short(body.title, 300)}`, by: short(body.user?.login, 60), text: String(body.body ?? "") }] });
  }

  async threads(projectId: string, targetId: string): Promise<GitHubThread[]> {
    const row = this.watch.require(projectId, targetId);
    await this.linked(projectId);
    const [owner, name] = row.repo.split("/");
    const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequest(number:${row.number ?? 0}){reviewThreads(last:50){nodes{id isResolved isOutdated path line originalLine comments(first:10){nodes{author{login} body url}}}}}}}`;
    const { ok, body } = row.number ? await this.api(["graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=${query}`]) : { ok: false, body: null };
    const nodes = body?.data?.repository?.pullRequest?.reviewThreads?.nodes;
    if (!ok || !Array.isArray(nodes)) throw refuse("github_not_ready", this.say(textRef("github.offline")));
    const sent = this.watch.sent(row);
    return nodes.filter(node => typeof node?.id === "string" && !node.isResolved).map(node => {
      const comments = (node.comments?.nodes ?? []).map((c: any) => ({ author: short(c?.author?.login, 60), text: redactSecrets(stripControls(String(c?.body ?? ""))).slice(0, 4_000) }));
      const link = String(node.comments?.nodes?.[0]?.url ?? "");
      // 그 줄이 뒤의 커밋에서 바뀌면 GitHub 은 line 을 비운다.
      const line = [node.line, node.originalLine].find(Number.isSafeInteger) ?? null;
      return { id: node.id, path: short(node.path, 1_000) || null, line, ...(node.isOutdated === true ? { outdated: true as const } : {}), comments, url: link.startsWith(`https://github.com/`) ? link : null, ...(sent.has(node.id) ? { sent: true as const } : {}) };
    });
  }
  /** 대표가 고른 리뷰 의견을 맡은 팀장에게 보낸다. 저절로 보내지 않는다: 공개 저장소에는 누구나 글을 달 수 있다. */
  async assignThreads(projectId: string, targetId: string, req: { id: string; threads: string[]; note: string }): Promise<Message> {
    const row = this.watch.require(projectId, targetId), chosen = (await this.threads(projectId, targetId)).filter(thread => req.threads.includes(thread.id));
    if (chosen.length !== new Set(req.threads).size) throw refuse("changes_stale");
    const said = this.say(textRef("github.assign_threads", { number: String(row.number), count: String(chosen.length) }));
    const message = await this.host.sendOwner(projectId, { id: req.id, text: [`${said} ${pullUrl(row.repo, row.number!)}`, req.note].filter(Boolean).join("\n\n"), targetMemberId: this.watch.lead(row)?.id ?? null, note: req.note },
      { kind: "github_thread", said, note: req.note, items: chosen.map(thread => ({ head: `${thread.path ?? "PR"}${thread.line ? `:${thread.line}` : ""}${thread.outdated ? " (지난 의견: 그 뒤 바뀐 줄)" : ""}`, by: "", text: thread.comments.map(c => `${c.author}: ${c.text}`).join("\n") })) });
    this.watch.markSent(row, chosen.map(thread => thread.id));
    return message;
  }

  // ---- 합쳐진 뒤 맞추기 ----
  /** PR 이 GitHub 에서 합쳐진 뒤 프로젝트 폴더와 그 작업본을 맞춘다. 앞으로만 옮기고, 커밋 안 한 것이 있으면 하지 않는다. */
  async syncBase(projectId: string, targetId: string): Promise<Synced> {
    let row = this.watch.require(projectId, targetId);
    const { project, repo } = await this.ready(projectId).catch(error => {
      const lead = error instanceof SignedOut ? this.store.getConductor(projectId) : null;
      if (lead) this.connect.ask(lead, false);
      throw error;
    }), early = () => refuse("github_sync_blocked", this.say(textRef("github.sync_not_merged")));
    if (row.kind !== "pr" || !row.number) throw early();
    if (row.state !== "merged" && row.repo === repo) {
      // 지켜보기가 아직 보지 못했을 수 있다.
      const pull = await this.pull(repo, row.number);
      if (pull === "offline") throw refuse("github_not_ready", this.say(textRef("github.offline")));
      if (pull.state !== "open") { this.watch.ended(projectId, repo, pull); row = this.watch.require(projectId, targetId); }
    }
    if (row.state !== "merged") throw early();
    const ctx = this.host.merge(), wt = row.worktree_id ? this.store.getWorktree(row.worktree_id) : null, base = this.watch.base(row) ?? wt?.baseRef;
    if (!base || row.repo !== repo) throw refuse("github_repo_changed");
    const tip = await this.remoteTip(project, repo, base);
    if (!tip) throw refuse("github_not_ready", this.say(textRef("github.base_missing", { branch: base })));
    // PR 의 끝이 작업본에 없는 커밋일 수 있다(GitHub 의 Update branch, 리뷰어의 커밋).
    const missing = wt?.state === "active" ? await this.bring(project, repo, this.watch.head(row) ?? row.sha, `refs/pull/${row.number}/head`) : null;
    const result = await ctx.flows.withLock(projectId, LOCK_WAIT.other, async (): Promise<Synced> => {
      const now = await this.syncProject(project, base, tip);
      return { base: true, ...(wt ? await this.syncWorktree(project, this.store.getWorktree(wt.id), row, now, missing) : { worktree: false }) };
    });
    if (result.worktree || !wt || this.store.getWorktree(wt.id)?.state !== "active") this.watch.synced(row);
    return result;
  }
  /** 맞춘 뒤의 끝. 이미 들어 있으면 지금 끝 그대로다. */
  private async syncProject(project: Project, base: string, tip: string): Promise<string> {
    const { git } = this.host.merge(), blocked = (ref: ServerTextRef) => refuse("github_sync_blocked", this.say(ref));
    const dir = (await git.run(project.cwd, ["rev-parse", "--absolute-git-dir"], { timeoutMs: WT_TIMEOUTS.read })).stdout.replace(/\n$/, "");
    if (!dir || await this.current(project) !== base || BUSY_MARKERS.some(name => existsSync(join(dir, name)))) throw blocked(textRef("github.sync_branch", { branch: base }));
    const head = await revParse(git, project.cwd, "HEAD");
    if (!head) throw refuse("merge_unknown");
    if (await this.contains(project, tip, head)) return head;
    const status = await git.run(project.cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=no"], { timeoutMs: WT_TIMEOUTS.read });
    if (status.code !== 0 || porcelainPaths(status.stdout).length) throw blocked(textRef("github.sync_dirty"));
    if (!await this.contains(project, head, tip)) throw blocked(textRef("github.sync_ahead"));
    const paths = await changedPaths(git, project.cwd, head, tip), ignored = paths && await ignoredOnDisk(git, project.cwd, paths);
    if (!ignored || ignored.length) throw blocked(textRef("github.sync_ignored", { files: (ignored ?? ["?"]).slice(0, 5).join(", ") }));
    const merged = await git.run(project.cwd, ["merge", "--ff-only", "--no-overwrite-ignore", tip], { read: false, timeoutMs: WT_TIMEOUTS.merge });
    if (merged.code !== 0 && await revParse(git, project.cwd, "HEAD") !== tip) throw refuse("github_sync_blocked", `${this.say(textRef("github.sync_failed"))} (${gitFailureLine(merged)})`);
    return tip;
  }
  /**
   * 작업본을 맞춘다. 합친 커밋이 기준 브랜치에 들어왔고, 작업본의 끝이 PR 의 마지막 커밋에 들어 있고(잃을 커밋이 없다), 깨끗하고, 팀장이 쉴 때만 옮긴다.
   * squash 로 합쳐져 앞으로 갈 수 없으면 지금 끝을 refs/iamceo/archive/… 로 남긴 뒤 옮긴다. 합친 커밋이 이미 작업본에 있으면 옮기지 않아도 맞은 것이다.
   */
  private async syncWorktree(project: Project, wt: WorktreeRecord | null, row: TargetRow, tip: string, missing: string | null): Promise<Omit<Synced, "base">> {
    if (!wt || wt.state !== "active") return { worktree: false };
    const { git, host, flows } = this.host.merge(), head = this.watch.head(row) ?? row.sha, member = wt.memberId ? this.store.getMember(wt.memberId) : null, commit = this.watch.mergeCommit(row);
    const name = member?.name ?? wt.memberName, no = (code: "github.sync_wt_failed" | "github.sync_wt_busy" | "github.sync_wt_dirty" | "github.sync_wt_ahead", why = "") => ({ worktree: false, note: `${this.say(textRef(code, { name }))}${why && ` (${why})`}` });
    if (!commit || !await this.contains(project, commit, tip)) return no("github.sync_wt_failed");
    const now = await flows.branchHead(wt);
    if (now && await this.contains(project, commit, now)) return { worktree: true };
    if (!member || !existsSync(wt.path)) return no("github.sync_wt_failed");
    if (member.status === "working" || host.sessionBusy(member.id) || host.wakeQueued(member.id)) return no("github.sync_wt_busy");
    host.setHold(member.id, true);
    try {
      const at = await flows.branchHead(wt), status = await git.run(wt.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { timeoutMs: WT_TIMEOUTS.read });
      if (!at || headBranch(wt.path) !== wt.branch || inProgress(wt.path).length || status.code !== 0 || porcelainPaths(status.stdout).length) return no("github.sync_wt_dirty");
      if (at !== head && missing) return no("github.sync_wt_failed", missing);
      if (at !== head && !await this.contains(project, at, head)) return no("github.sync_wt_ahead");
      const paths = await changedPaths(git, wt.path, at, tip), ignored = paths && await ignoredOnDisk(git, wt.path, paths);
      if (!ignored || ignored.length) return no("github.sync_wt_dirty", ignored?.slice(0, 5).join(", "));
      const straight = await this.contains(project, at, tip);
      if (!straight) {
        const kept = await git.run(project.cwd, ["update-ref", `refs/iamceo/archive/${wt.dir}-pr${row.number}`, at], { read: false });
        if (kept.code !== 0) { git.note("update-ref archive", kept); return no("github.sync_wt_failed"); }
      }
      const moved = await git.run(wt.path, straight ? ["merge", "--ff-only", "--no-overwrite-ignore", tip] : ["reset", "--keep", tip], { read: false, timeoutMs: WT_TIMEOUTS.merge });
      if (await revParse(git, wt.path, "HEAD") !== tip) { git.note("sync worktree", moved); return no("github.sync_wt_failed", moved.code === 0 ? "" : gitFailureLine(moved)); }
      const before = missing ? null : await this.beforeMerge(project, commit, head), done = this.now();
      this.store.patchWorktree(wt.id, { mergedAt: done, mergeCommit: commit, mergeBaseBefore: before, lastAhead: 0, lastCheckedAt: done, ffPending: false });
      return { worktree: true };
    } finally { host.setHold(member.id, false); }
  }
  /**
   * PR 을 합치기 직전의 기준 브랜치 끝('마지막 반영' 보기의 앞). squash 와 merge 는 합친 커밋의 첫 부모다. rebase 는 PR 의 커밋을 하나씩 옮기므로 그 수만큼 거슬러 올라간다.
   * GitHub 은 어느 방식인지 알려 주지 않는다. 옮긴 커밋은 쓴 때와 사람, 글이 원래와 같은 것으로 가린다. 일부만 같으면 알 수 없으므로 null(보기가 없다).
   */
  private async beforeMerge(project: Project, commit: string, head: string): Promise<string | null> {
    const { git } = this.host.merge(), parent = (back: string) => revParse(git, project.cwd, `${commit}${back}`);
    if (await parent("^2")) return parent("^1");
    const log = async (...args: string[]): Promise<string[] | null> => {
      const read = await git.run(project.cwd, ["-c", "log.showSignature=false", "log", "-z", "--topo-order", "--format=%at%n%an%n%B", ...args], { timeoutMs: WT_TIMEOUTS.read });
      return read.code === 0 && !read.truncated ? read.stdout.split("\0").map(text => text.trim()).filter(Boolean) : null;
    };
    const own = await log("--no-merges", "--max-count=1000", head, `^${commit}`), made = own?.length ? await log("--first-parent", `--max-count=${own.length}`, commit) : null;
    if (!own || !made) return null;
    if (!made.some(text => own.includes(text))) return parent("^1");
    return own.length < 1_000 && made.length === own.length && made.every((text, i) => text === own[i]) ? parent(`~${own.length}`) : null;
  }
}

/** GitHub 이 거절하며 한 말. 까닭은 message 보다 errors 에 있을 때가 많다. */
function refusal(body: any): string {
  const errors = (Array.isArray(body?.errors) ? body.errors : []).map((error: any) => typeof error === "string" ? error : error?.message ?? [error?.field, error?.code].filter(Boolean).join(": "));
  return short([body?.message, ...errors].filter(text => typeof text === "string" && text).join(" / ").replace(/\s+/g, " "), 400);
}
function readPull(body: any): Pull | null {
  if (!Number.isSafeInteger(body?.number)) return null;
  const sha = (value: unknown) => typeof value === "string" && PASSING_TIP.test(value) ? value : undefined, head = sha(body.head?.sha), state = body.state === "open" ? "open" : body.merged_at || body.merged === true ? "merged" : "closed";
  // merge_commit_sha 는 합쳐지기 전에는 GitHub 이 시험으로 만든 커밋이다.
  const merged = state === "merged" ? sha(body.merge_commit_sha) : undefined;
  return { number: body.number, state, ...(head ? { head } : {}), ...(merged ? { merged } : {}) };
}
function sameFolder(a: string, b: string): boolean { try { return realpathSync(a) === realpathSync(b); } catch { return false; } }
/** GitHub 에서 온 짧은 글 한 줄. */
function short(value: unknown, max: number): string { return typeof value === "string" ? clip(redactSecrets(stripControls(value)), max) : ""; }
