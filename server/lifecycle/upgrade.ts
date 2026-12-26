// `iamceo upgrade` 와 `iamceo rollback`.
// 설치판(앱 묶음 안의 실행 파일)은 릴리스 파일로, git 체크아웃에서 도는 서버(대표 라이브)는 커밋으로 바꾼다. 순서는 같다:
//   새 판으로 DB 사본 예행 → 직전 판 기록(plist·DB 사본·이전 앱 또는 커밋) → 서비스 내림 → 교체 → 올림 → 준비 확인.
// 정해진 시간 안에 준비되지 않으면 스스로 직전 판으로 되돌린다. 자동 되돌리기는 기동 실패 때만 한다
// (되돌리면 그 사이 쌓인 대화가 옆 사본으로 빠지므로, 이미 잘 돌고 있는 판을 나중에 되돌리는 것은 대표가 rollback 으로 정한다).
import { closeSync, constants, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { needsOlderDatabase, picturesMovedSince, plainSchemaVersion } from "../artifact-pictures.ts";
import { say } from "../cli-text.ts";
import { homeDir, loadConfig, type Config } from "../config.ts";
import { normalizeHome } from "../home-owner.ts";
import {
  detectInstallation, LifecycleError, readServicePlist, realLaunchctl, serviceDomain, serviceLoaded, servicePlistPath, startService, stopService,
  type Installation, type Launchctl, type ServiceControl,
} from "./launchd.ts";
import { adoptionLine, describeRehearsal, rehearseDatabase, type Rehearse } from "./rehearse.ts";
import { compareVersions, releaseSource, stageRelease, type ReleaseTools } from "./release.ts";
import { databaseSchema, keepLink, moveBundle, pendingWal, restoreDatabase, snapshotDatabase, waitHomeOwner, waitReady, type ReadinessCheck } from "./runtime.ts";
import { planStepDown, runningPrograms, stopRunningPrograms, schedulesLine, STEP_DOWN_TARGET, StepDownBlocked, stepDownDatabase, type ProgramProcesses, type StepDownPlan } from "./step-down.ts";
import { claimUpgrade, clearUnfinishedUpgrades, isRollingBack, keptAsideCopies, latestRollbackTarget, markRollingBack, newUpgradeId, pruneUpgradeRecords, saveUpgradeRecord, upgradeDir, type UpgradeRecord } from "./state.ts";
import { endStraySessions, sharedSocketNotice, usesOwnSocket } from "./stray-sessions.ts";
import { savedTailnetHttps, TAILNET_SERVE_OFF_COMMAND, turnOffTailnetHttps } from "./tailnet-off.ts";
import type { TailscaleRunner } from "../tailnet-https.ts";
import { defaultCoreControl, type CoreControl } from "./uninstall.ts";

export type CommandRunner = (command: string[], options?: { cwd?: string; timeoutMs?: number }) => { code: number; stdout: string; stderr: string };

/** 바깥 세계와 닿는 모든 것. 시험은 가짜 launchctl·준비 확인·예행·릴리스 도구를 넣는다. */
export interface LifecycleDeps {
  launchctl?: Launchctl;
  userHome?: string;
  uid?: number;
  env?: NodeJS.ProcessEnv;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => Date;
  log?: (line: string) => void;
  fetch?: typeof fetch;
  run?: CommandRunner;
  rehearse?: Rehearse;
  readiness?: ReadinessCheck;
  releaseTools?: ReleaseTools;
  appRunning?: () => boolean;
  brewCaskrooms?: string[];
  scratch?: string;
  stopTimeoutMs?: number;
  /** 서버가 답하지 않을 때 HTTPS 주소를 끄는 tailscale(시험은 가짜). */
  tailscale?: TailscaleRunner;
  /** 0.4.0 에서 켜 둔 프로그램을 보고 끄는 길(시험은 가짜). */
  processes?: ProgramProcesses;
  /** 실행 엔진과 말하는 길(시험은 가짜). DB 를 사본으로 되돌릴 때 그 DB 가 모르는 세션을 끝낸다. */
  core?: CoreControl;
}

export interface UpgradeOptions {
  /** git 판: 올릴 커밋. */
  target?: string;
  /** 설치판: 정한 버전(v0.2.4). 없으면 최신. */
  version?: string;
  /** 설치판: 릴리스 자산 폴더(https://, file://, 로컬 폴더). */
  from?: string;
  dryRun?: boolean;
  /** 같은 버전도 다시 깐다 / Homebrew 설치도 바꾼다. */
  force?: boolean;
  allowDowngrade?: boolean;
  skipRehearsal?: boolean;
  /** 새 판이 준비되기를 기다리는 시간. 기본 120초. */
  timeoutMs?: number;
}

export interface UpgradeOutcome { status: "upgraded" | "current" | "dry_run"; mode: "release" | "git"; from: string; to: string; id?: string }
export interface RollbackOutcome { status: "rolled_back" | "dry_run"; mode: "release" | "git"; from: string; to: string; id: string; databaseRestored: boolean;
  /** 0.4.0: 사본으로 돌아가지 않고 판 번호만 33 으로 내렸다(미리 보기면 그렇게 할 것이다). 그 뒤의 대화가 그대로 남는다. */
  steppedDown?: true }

const defaultRun: CommandRunner = (command, options = {}) => {
  try {
    const result = Bun.spawnSync(command, { cwd: options.cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: options.timeoutMs ?? 300_000 });
    return { code: result.exitCode ?? -1, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  } catch (error) {
    // 실행 파일이 없거나 실행할 수 없다(옮겨진 앱 등). 던지지 않고 실패로 돌려준다.
    return { code: -1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
  }
};

interface Context {
  env: NodeJS.ProcessEnv; userHome: string; control: ServiceControl; log: (line: string) => void; now: () => Date;
  run: CommandRunner; rehearse: Rehearse; readiness: ReadinessCheck; releaseTools?: ReleaseTools; fetch?: typeof fetch;
  appRunning: () => boolean; brewCaskrooms: string[]; scratch?: string; stopTimeoutMs: number; sleep: (ms: number) => Promise<unknown>;
  tailscale?: TailscaleRunner; processes?: ProgramProcesses; core?: CoreControl;
}

function context(deps: LifecycleDeps, dryRun: boolean): Context {
  const env = deps.env ?? process.env;
  // 시험 환경은 실제 launchd 를 절대 부르지 않는다. 미리 보기(--dry-run)만 된다.
  if (!dryRun && env.IAMCEO_TEST === "1" && !deps.launchctl) throw new LifecycleError(say("IAMCEO_TEST=1 에서는 실제 서비스를 바꾸지 않습니다. --dry-run 을 쓰세요.", "With IAMCEO_TEST=1 the real service is never changed. Use --dry-run."));
  if (!dryRun && process.platform !== "darwin" && !deps.launchctl) throw new LifecycleError(say("launchd 서비스는 macOS 에서만 됩니다", "The launchd service is macOS only"));
  const userHome = deps.userHome ?? homedir();
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  return {
    env, userHome, sleep, log: deps.log ?? (line => console.log(line)), now: deps.now ?? (() => new Date()),
    control: { launchctl: deps.launchctl ?? realLaunchctl, domain: serviceDomain(deps.uid), plistPath: servicePlistPath(userHome), sleep },
    run: deps.run ?? defaultRun, rehearse: deps.rehearse ?? (input => rehearseDatabase({ ...input, scratch: deps.scratch })),
    readiness: deps.readiness ?? ((config, expected, timeoutMs) => waitReady(config, expected, timeoutMs, { fetch: deps.fetch })),
    releaseTools: deps.releaseTools, fetch: deps.fetch, scratch: deps.scratch, stopTimeoutMs: deps.stopTimeoutMs ?? 30_000, tailscale: deps.tailscale, processes: deps.processes, core: deps.core,
    appRunning: deps.appRunning ?? (() => Bun.spawnSync(["/usr/bin/pgrep", "-x", "IAMCEO"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exitCode === 0),
    brewCaskrooms: deps.brewCaskrooms ?? ["/opt/homebrew/Caskroom/iamceo", "/usr/local/Caskroom/iamceo"],
  };
}

function loadInstallation(ctx: Context): Installation {
  const plist = readServicePlist(ctx.control.plistPath);
  if (!plist) throw new LifecycleError(say("등록된 IAMCEO 서비스가 없습니다. 앱에서 '이 Mac에서 시작'으로 먼저 시작하세요.", "No IAMCEO service is registered. Start it first with 'Start on this Mac' in the app."));
  const inst = detectInstallation(plist, ctx.userHome);
  // 다른 데이터 폴더를 쓰는 서비스를 이 명령의 홈으로 착각해 바꾸지 않는다(시험 홈으로 라이브를 건드리는 사고).
  if (normalizeHome(inst.home) !== normalizeHome(homeDir(ctx.env))) {
    throw new LifecycleError(say(`등록된 서비스는 다른 데이터 폴더(${inst.home})를 씁니다. IAMCEO_HOME 을 그 폴더로 맞춘 뒤 다시 실행하세요.`,
      `The registered service uses another data folder (${inst.home}). Set IAMCEO_HOME to that folder and run again.`));
  }
  return inst;
}

function serviceConfig(inst: Installation, ctx: Context): Config {
  return loadConfig({ ...ctx.env, ...inst.plist.env, IAMCEO_HOME: inst.home });
}

function probe(ctx: Context, command: string[], what: "build-id" | "version", cwd?: string): string {
  const result = ctx.run([...command, what], { cwd, timeoutMs: 60_000 });
  const value = result.stdout.trim();
  if (result.code !== 0 || (what === "build-id" ? !/^[a-f0-9]{64}$/.test(value) : !/^\d+\.\d+\.\d+$/.test(value))) {
    throw new LifecycleError(say(`실행 파일이 ${what === "build-id" ? "build ID 를" : "버전을"} 답하지 않습니다: ${command.at(-1)}`,
      `The executable did not report its ${what === "build-id" ? "build ID" : "version"}: ${command.at(-1)}`));
  }
  return value;
}

/** 예행에서 기동(이주 포함)이 오래 걸렸으면 실제 기동도 그만큼 기다린다. 큰 DB 의 첫 이주를 '안 뜸'으로 오인해 되돌리지 않게. */
export function readinessBudget(timeoutMs: number, rehearsedStartupMs: number | null): number {
  return rehearsedStartupMs === null ? timeoutMs : Math.max(timeoutMs, Math.ceil(rehearsedStartupMs * 3) + 30_000);
}

function stamp(ctx: Context): string { return ctx.now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); }

function save(record: UpgradeRecord, patch: Partial<UpgradeRecord>): void {
  Object.assign(record, patch);
  saveUpgradeRecord(record);
}

function git(ctx: Context, checkout: string, ...args: string[]): { code: number; out: string; err: string } {
  const result = ctx.run(["git", "-C", checkout, ...args], { timeoutMs: 120_000 });
  return { code: result.code, out: result.stdout.trim(), err: result.stderr.trim() };
}

function gitOrFail(ctx: Context, checkout: string, ...args: string[]): string {
  const result = git(ctx, checkout, ...args);
  if (result.code !== 0) throw new LifecycleError(say(`git ${args[0]} 실패: ${result.err || result.out}`, `git ${args[0]} failed: ${result.err || result.out}`));
  return result.out;
}

function bunInstall(ctx: Context, inst: Extract<Installation, { kind: "git" }>): void {
  const result = ctx.run([inst.bun, "install", "--frozen-lockfile"], { cwd: inst.checkout, timeoutMs: 600_000 });
  if (result.code !== 0) ctx.log(say("경고: bun install --frozen-lockfile 이 실패했습니다(계속합니다). 새 판이 뜨지 않으면 스스로 되돌립니다.",
    "Warning: bun install --frozen-lockfile failed (continuing). If the new build does not start it is rolled back automatically."));
}

/** 서버를 내린 뒤의 일관된 DB 사본. 홈 잠금으로 서버가 DB 를 놓았음을 확인하고 만든다. */
async function snapshotStopped(ctx: Context, inst: Installation, target: string): Promise<number | null> {
  const owner = await waitHomeOwner(inst.home, ctx.stopTimeoutMs, ctx.sleep);
  try {
    const live = join(owner.home, "iamceo.db");
    return existsSync(live) ? snapshotDatabase(live, target) : null;
  } finally { owner.release(); }
}

/**
 * 되돌리기가 아무것도 바꾸지 않았거나, 바꾼 것을 모두 원래대로(서비스가 떠 있었으면 다시 올려) 돌려놓았다.
 * 기록은 그대로라 원인을 고친 뒤 다시 되돌릴 수 있다.
 */
export class RollbackKept extends LifecycleError {}

/** 서비스를 내리기 전에, 되돌리기 도중 실패할 조건을 먼저 본다. 여기서 멈추면 아무것도 바뀌지 않았다. */
function rollbackPreflight(record: UpgradeRecord, inst: Installation, ctx: Context): void {
  if (inst.kind === "git" && record.from.rev) {
    const head = gitOrFail(ctx, inst.checkout, "rev-parse", "HEAD");
    if (head !== record.from.rev && gitOrFail(ctx, inst.checkout, "status", "--porcelain", "--untracked-files=no")) {
      throw new RollbackKept(say("체크아웃에 커밋하지 않은 변경이 있어 되돌리지 않았습니다. 아무것도 바꾸지 않았습니다. 정리한 뒤 다시 실행하세요.",
        "The checkout has uncommitted changes, so nothing was rolled back or changed. Clean it up and run again."));
    }
  }
  if (inst.kind === "release" && record.previousApp && existsSync(record.previousApp)) {
    const installed = record.installedApp ?? inst.app;
    if (!existsSync(dirname(installed))) throw new RollbackKept(say(`앱을 둘 폴더가 없어 되돌리지 않았습니다: ${dirname(installed)}`, `The folder for the app is missing, so nothing was rolled back: ${dirname(installed)}`));
  }
}

/** 이 기록의 되돌리기가 옆으로 빼 둔 마지막 DB. 홈에 DB 가 없는데 이것이 있으면 되돌리다 끊긴 것이다: 빈 DB 로 켜지기 전에 사본을 놓아야 한다. */
function setAsideDatabase(record: UpgradeRecord, inst: Installation): string | null {
  return keptAsideCopies(inst.home, record.id).filter(dir => basename(dir).startsWith("after-upgrade-")).sort().map(dir => join(dir, "iamceo.db")).filter(path => existsSync(path)).at(-1) ?? null;
}

function engineBin(inst: Installation, config: Config): string | null {
  const bin = inst.plist.env.IAMCEO_CORE_BIN ?? config.coreBin ?? Bun.which("herdr-core");
  return !bin || bin.includes("/") ? bin ?? null : Bun.which(bin);
}

/** 앱을 옮긴 직후 끊긴 업그레이드가 앱이 없는 채로 남았으면 보관한 직전 앱을 제자리에 돌려놓는다. */
function putBackMissingApp(inst: Extract<Installation, { kind: "release" }>, ctx: Context): void {
  if (existsSync(inst.app)) return;
  const record = latestRollbackTarget(inst.home), previous = record && (record.previousApp ?? join(upgradeDir(inst.home, record.id), "previous.app"));
  if (!previous || !existsSync(previous)) return;
  moveBundle(previous, inst.app);
  ctx.log(say(`지난 업그레이드가 도중에 끊겨 앱이 없었습니다. 보관해 둔 직전 앱을 제자리에 돌려놓았습니다: ${inst.app}`,
    `The last upgrade was interrupted and left no app. The previous app was put back: ${inst.app}`));
}

/** 이미 받으려던 판이다. 지난 업그레이드가 서버를 켜기 전에 끊겼으면 켜고, 준비를 확인한 뒤 기록을 마친다. 할 일이 없었으면 false. */
async function finishInterrupted(inst: Extract<Installation, { kind: "release" }>, ctx: Context, config: Config, version: string, timeoutMs: number): Promise<boolean> {
  const latest = latestRollbackTarget(inst.home);
  const record = latest && latest.phase !== "done" && latest.to.version === version ? latest : null, loaded = serviceLoaded(ctx.control);
  if (!record && loaded) return false;
  if (!loaded) await startService(ctx.control);
  await ctx.readiness(config, { buildId: probe(ctx, [inst.daemon], "build-id"), version }, timeoutMs);
  if (record) save(record, { phase: "done", finishedAt: ctx.now().toISOString() });
  // 되돌리다 앱을 바꾸기 전에 끊긴 것이면 이 판을 쓰기로 했다. 표시를 남기면 다음 rollback 이 새 되돌리기를 끊긴 것의 이어하기로 안다.
  if (latest?.to.version === version) markRollingBack(inst.home, latest.id, false);
  return true;
}

function fsyncDir(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** restoreDatabase 를 되돌린다: 되돌린 판이 쓴 DB 는 attempt 폴더로 빼고, aside 에 빼 두었던 DB 를 제자리로 돌린다. 서버가 꺼져 있어야 한다. */
async function putDatabaseBack(home: string, aside: string, attempt: string, ctx: Context): Promise<void> {
  const owner = await waitHomeOwner(home, ctx.stopTimeoutMs, ctx.sleep);
  try {
    const live = join(owner.home, "iamceo.db");
    mkdirSync(attempt, { recursive: true, mode: 0o700 });
    // restoreDatabase 와 같은 까닭으로, 할 수 있으면 DB 가 없는 순간을 만들지 않는다: 이름을 하나 더 붙여 두고 한 번에 덮는다.
    const linked = !pendingWal(live) && !pendingWal(join(aside, "iamceo.db")) && existsSync(join(aside, "iamceo.db")) && keepLink(live, join(attempt, "iamceo.db"));
    for (const suffix of linked ? ["-wal", "-shm"] : ["", "-wal", "-shm"]) if (existsSync(live + suffix)) renameSync(live + suffix, join(attempt, `iamceo.db${suffix}`));
    for (const suffix of ["", "-wal", "-shm"]) {
      const kept = join(aside, `iamceo.db${suffix}`);
      if (existsSync(kept)) renameSync(kept, live + suffix);
    }
    fsyncDir(owner.home);
    try { rmdirSync(aside); } catch { /* 비지 않았으면 남긴다 */ }
  } finally { owner.release(); }
}

/**
 * 0.4.0: 직전 판이 33 을 쓰고 지금 DB 가 34 면, 사본으로 돌아가지 않고 판 번호만 내려 쓸 수 있다(step-down.ts). 그 길이 아니면 null.
 * 자료 그림을 업그레이드 뒤에 파일로 옮겼으면 0.3.4 이하는 내린 DB(1033)도 열지 못한다: 그때는 예전처럼 사본으로 돌아간다.
 * 0.3.0 보다 낮은 판은 비서를 모른다. 비서가 있는 DB 를 물려주면 비서 앞 글이 묶이므로 이때도 사본으로 돌아간다.
 */
function stepDownFor(record: UpgradeRecord, live: string): StepDownPlan | null {
  const from = record.from.schemaVersion;
  if (from === null || plainSchemaVersion(from) !== STEP_DOWN_TARGET) return null;
  const plan = planStepDown(live);
  if (plan?.secretary && compareVersions(record.from.version, "0.3.0") < 0) return null;
  return plan && (!picturesMovedSince(from, plan.to) || compareVersions(record.from.version, "0.3.5") >= 0) ? plan : null;
}

/** 스키마가 올라간 DB 를 직전 판에 맞추는 방법. auto 는 자동 되돌리기: 막히면 사본으로 간다(새 서버가 한 번도 준비되지 않아 잃을 대화가 없다). */
interface RollBackDatabase { way: "step-down" | "auto" | "copy"; stopPrograms?: boolean }
interface RolledBack { databaseRestored: boolean; steppedDown: boolean; closedUploads: number;
  /** 사본으로 돌아가 이제 앱에서 끌 수 없는 채로 도는 프로그램의 이름. */
  leftPrograms: string[] }

/** 오류 글 뒤에 붙이는 문장. 되돌릴 수 없었던 것을 사람에게 알린다. */
const httpsOffNote = () => say(" HTTPS 주소는 꺼져 있습니다. 쓰려면 설정 → 연결 → HTTPS 주소에서 켜세요.", " The HTTPS address is off. Turn it on in Settings › Connection › HTTPS address to use it again.");
const programsOffNote = (count: number) => count ? say(` 켜 둔 프로그램 ${count}개는 꺼진 채입니다. 필요하면 앱에서 다시 켜세요.`, ` ${count} program(s) that were running stay stopped. Start them again in the app if you need them.`) : "";
const programsLeftLine = (names: readonly string[]) => say(`켜 둔 프로그램 ${names.length}개가 계속 돕니다: ${names.join(", ")}. 되돌린 판의 앱에는 보이지 않으니 필요 없으면 활성 상태 보기에서 끄세요.`,
  `${names.length} program(s) keep running: ${names.join(", ")}. The earlier version's app doesn't show them, so quit them in Activity Monitor if you don't need them.`);

/** 판을 바꾸다 새 판을 띄우기 전에 실패했다. 옮긴 것을 제자리로 돌리고, 기록을 쓰지 못하는 상태(디스크 가득 참)여도 서비스를 꼭 다시 올린다. */
async function abortUpgrade(record: UpgradeRecord, ctx: Context, error: unknown, putBack: () => void, note = ""): Promise<never> {
  const reason = error instanceof Error ? error.message : String(error), problems: string[] = [];
  const attempt = (what: () => void) => { try { what(); } catch (e) { problems.push(e instanceof Error ? e.message : String(e)); } };
  attempt(putBack);
  // 제자리로 돌리지 못했으면 끝난 것으로 적지 않는다: 다음 upgrade·rollback 이 이 기록으로 옮긴 앱을 찾는다.
  try { save(record, problems.length ? { error: reason } : { phase: "aborted", error: reason }); } catch { /* 기록을 못 남겨도 서버는 올린다 */ }
  try { await startService(ctx.control); }
  catch (e) {
    problems.push(e instanceof Error ? e.message : String(e));
    throw new LifecycleError(say(`업그레이드하지 못했고 서버가 꺼져 있습니다. IAMCEO 앱에서 ‘이 Mac에서 시작’을 누르거나 iamceo service install 을 실행하세요. 이유: ${reason} / ${problems.join(" / ")}`,
      `The upgrade failed and the server is off. Press 'Start on this Mac' in the IAMCEO app or run iamceo service install. Reason: ${reason} / ${problems.join(" / ")}`) + note);
  }
  if (!problems.length && !note) throw error;
  throw new LifecycleError([reason, ...problems].join(" / ") + note);
}

/**
 * 기록된 직전 판으로 돌린다(자동·수동 공용). 순서: 실패할 조건 확인 → 서비스 내림 → (34 → 33 이면 내릴 수 있는지 확인) → 앱 묶음 또는 커밋 되돌리기 →
 * (스키마가 올라갔으면) DB 를 33 으로 내리거나 사본으로 되돌리기(지금 DB 는 옆에 둔다) → 올려서 직전 판이 준비됐는지 확인.
 * 코드를 먼저 되돌리므로, 코드 되돌리기가 실패해도 DB 는 손대지 않은 채다(새 코드가 옛 DB 사본 위에서 뜨는 일이 없다).
 * 도중에 실패하면 바꾼 것을 거꾸로 되돌리고, 서비스가 떠 있었으면 다시 올린 뒤 RollbackKept 를 던진다.
 * 그 원상 복구마저 실패하면 일반 LifecycleError 다. 돌려주는 값은 DB 를 어떻게 했는가.
 */
async function rollBack(record: UpgradeRecord, inst: Installation, ctx: Context, config: Config, timeoutMs: number, database: RollBackDatabase): Promise<RolledBack> {
  const dir = upgradeDir(inst.home, record.id), when = stamp(ctx);
  rollbackPreflight(record, inst, ctx);
  const wasLoaded = serviceLoaded(ctx.control);
  try { await stopService(ctx.control, ctx.stopTimeoutMs); }
  catch (error) {
    if (wasLoaded) { try { await startService(ctx.control); } catch { /* 아래 오류로 알린다 */ } }
    throw new RollbackKept(say(`서비스를 내리지 못해 되돌리지 않았습니다: ${error instanceof Error ? error.message : String(error)}`,
      `Could not stop the service, so nothing was rolled back: ${error instanceof Error ? error.message : String(error)}`));
  }
  const resuming = isRollingBack(inst.home, record.id);
  markRollingBack(inst.home, record.id, true);
  const undo: (() => void | Promise<void>)[] = [];
  const done: RolledBack = { databaseRestored: false, steppedDown: false, closedUploads: 0, leftPrograms: [] };
  let stoppedPrograms = 0;
  const programDeps = { processes: ctx.processes, sleep: ctx.sleep, stopped: (count: number) => { stoppedPrograms = count; } };
  let way = database.way;
  try {
    // 0. 내릴 수 있는지. 막히면 코드를 바꾸기 전에 멈춘다(자동이면 사본으로 간다).
    if (way !== "copy") {
      const owner = await waitHomeOwner(inst.home, ctx.stopTimeoutMs, ctx.sleep);
      try {
        const plan = stepDownFor(record, join(owner.home, "iamceo.db"));
        const blockers = plan?.blockers.filter(blocker => blocker.code !== "program_running" || !database.stopPrograms) ?? [];
        if (!plan && way === "step-down") throw new LifecycleError(say("그사이 DB 의 판이 바뀌었습니다. 다시 실행하세요.", "The database version changed in the meantime. Run this again."));
        if (!plan) way = "copy";
        else if (blockers.length && way === "step-down") throw new StepDownBlocked(plan.blockers);
        else if (blockers.length) way = "copy";
      } finally { owner.release(); }
    }
    // 1. 코드
    if (inst.kind === "release") {
      const installed = record.installedApp ?? inst.app;
      const previous = record.previousApp;
      if (previous && existsSync(previous)) {
        const parked = join(dir, `rolled-back-${when}.app`);
        if (existsSync(installed)) { moveBundle(installed, parked); undo.push(() => moveBundle(parked, installed)); }
        moveBundle(previous, installed);
        undo.push(() => moveBundle(installed, previous));
      }
    } else if (record.from.rev) {
      const head = gitOrFail(ctx, inst.checkout, "rev-parse", "HEAD");
      if (head !== record.from.rev) {
        gitOrFail(ctx, inst.checkout, "reset", "--keep", record.from.rev);
        undo.push(() => { gitOrFail(ctx, inst.checkout, "reset", "--keep", head); bunInstall(ctx, inst); });
      }
      bunInstall(ctx, inst);
    }
    // 2. DB — 직전 판은 미래 스키마의 DB 를 바이트 하나 바꾸지 않고 거절한다. 그때만 DB 를 되돌린다.
    const owner = await waitHomeOwner(inst.home, ctx.stopTimeoutMs, ctx.sleep);
    try {
      const live = join(owner.home, "iamceo.db");
      const now = existsSync(live) ? databaseSchema(live) : null, setAside = setAsideDatabase(record, inst);
      // 되돌린 DB 에는 프로그램 기록이 없다. 옮기기 앞에 끄거나, 무엇이 도는지 적어 둔다.
      const settlePrograms = async (path: string) => {
        if (database.stopPrograms && runningPrograms(path, owner.home, ctx.processes).length) stoppedPrograms = await stopRunningPrograms(owner, programDeps, path);
        done.leftPrograms = runningPrograms(path, owner.home, ctx.processes);
      };
      if (way !== "copy") {
        const lowered = await stepDownDatabase(owner, { closeUploads: true, stopPrograms: database.stopPrograms }, programDeps);
        Object.assign(done, { steppedDown: true, closedUploads: lowered.closed });
        undo.push(async () => {
          const again = await waitHomeOwner(inst.home, ctx.stopTimeoutMs, ctx.sleep);
          try { lowered.undo(); } finally { again.release(); }
        });
      } else if (record.database && record.from.schemaVersion !== null && (now === null ? setAside : needsOlderDatabase(record.from.schemaVersion, now))) {
        await settlePrograms(now === null ? setAside! : live);
        const aside = join(dir, `after-upgrade-${when}`);
        restoreDatabase(owner, record.database, aside);
        done.databaseRestored = true;
        undo.push(() => putDatabaseBack(inst.home, aside, join(dir, `rollback-attempt-${when}`), ctx));
      }
      // 끊긴 되돌리기를 이으면 앞서 빼 둔 DB 만이 켜 둔 프로그램을 안다.
      else if (resuming && way === "copy" && setAside) await settlePrograms(setAside);
      if (done.databaseRestored || resuming && existsSync(live)) {
        const socket = config.coreSocket ?? join(inst.home, "run", "core.sock");
        if (usesOwnSocket(config)) await endStraySessions(ctx.core ?? defaultCoreControl(socket, engineBin(inst, config), inst.home), live, ctx.log);
        else ctx.log(sharedSocketNotice(socket));
      }
    } finally { owner.release(); }
    // 3. 올리고 확인
    await startService(ctx.control);
    await ctx.readiness(config, { buildId: record.from.buildId, version: record.from.version }, timeoutMs);
    markRollingBack(inst.home, record.id, false);
    return done;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await stopService(ctx.control, ctx.stopTimeoutMs);
      for (const step of undo.reverse()) await step();
      if (wasLoaded) await startService(ctx.control);
      if (!resuming) markRollingBack(inst.home, record.id, false);
    } catch (undoError) {
      throw new LifecycleError(`${reason} / ${say("원래대로 돌리지도 못했습니다", "putting things back failed too")}: ${undoError instanceof Error ? undoError.message : String(undoError)}`);
    }
    throw new RollbackKept(say(`되돌리기가 실패해 바꾼 것을 모두 원래대로 돌렸습니다${wasLoaded ? "(서비스도 다시 올렸습니다)" : ""}.${programsOffNote(stoppedPrograms)} 이유: ${reason}`,
      `The rollback failed, so everything it changed was put back${wasLoaded ? " (and the service was started again)" : ""}.${programsOffNote(stoppedPrograms)} Reason: ${reason}`));
  }
}

/**
 * 켜 둔 HTTPS 주소(tailscale serve)를 판을 바꾸기 전에 끈다. 되돌리는 판(rollback, 낮은 판으로의 upgrade)은 HTTPS 이전 판일 수 있고,
 * 그 판은 serve 를 거친 tailnet 기기의 요청을 이 Mac(127.0.0.1)의 요청으로 보아 접속 코드 교체·모두 끊기를 기기 열쇠로 받아 준다.
 * 끄지 못하면 바꾸지 않고 멈춘다. 앞으로 가는 upgrade 와 그 자동 되돌리기(켤 때 쓰던 판으로 돌아간다)는 끄지 않는다. 껐으면 true.
 */
async function turnOffHttpsBeforeGoingBack(ctx: Context, inst: Installation, config: Config, what: string): Promise<boolean> {
  const off = await turnOffTailnetHttps(config, inst.home, { fetch: ctx.fetch, ...(ctx.tailscale ? { run: ctx.tailscale } : {}), log: ctx.log });
  if (off.state === "failed") {
    throw new LifecycleError(say(`HTTPS 주소를 끄지 못해 ${what} 않았습니다(${off.detail ?? "?"}). 설정 → 연결 → HTTPS 주소에서 끄거나 터미널에서 ${TAILNET_SERVE_OFF_COMMAND} 로 끈 뒤 다시 실행하세요.`,
      `Could not turn off the HTTPS address (${off.detail ?? "?"}), so nothing was changed. Turn it off in Settings › Connection › HTTPS address or in Terminal with ${TAILNET_SERVE_OFF_COMMAND}, then run this again.`));
  }
  if (off.state === "off") ctx.log(say("HTTPS 주소(tailscale serve)를 껐습니다. 바꾼 뒤 다시 쓰려면 설정 → 연결 → HTTPS 주소에서 켜세요.",
    "Turned off the HTTPS address (tailscale serve). To use it again afterwards, turn it on in Settings › Connection › HTTPS address."));
  return off.state === "off";
}

/** 되돌리기 미리 보기·계획의 HTTPS 한 줄. 켠 기록이 있을 때만. */
function httpsPlanLine(inst: Installation): string | null {
  return savedTailnetHttps(inst.home) ? say("  · 켜 둔 HTTPS 주소(tailscale serve)는 바꾸기 전에 끕니다(되돌린 판이 그 주소로 온 요청을 이 Mac 의 요청으로 볼 수 있어서입니다). 다시 올린 뒤 설정 → 연결 → HTTPS 주소에서 켜세요.",
    "  · The HTTPS address (tailscale serve) is turned off before switching (the older build may treat requests through it as coming from this Mac). Turn it on again afterwards in Settings › Connection › HTTPS address.") : null;
}

/** 교체 뒤 새 판이 뜨지 않았다. 직전 판으로 돌리고 무엇을 했는지 오류로 알린다. */
async function autoRollback(record: UpgradeRecord, inst: Installation, ctx: Context, config: Config, timeoutMs: number, reason: string): Promise<never> {
  ctx.log(say(`새 판이 준비되지 않았습니다(${reason}). 직전 판 ${record.from.version} 으로 되돌립니다.`, `The new build was not ready (${reason}). Rolling back to ${record.from.version}.`));
  try {
    const { databaseRestored: restored, steppedDown, leftPrograms } = await rollBack(record, inst, ctx, config, timeoutMs, { way: "auto" });
    if (leftPrograms.length) ctx.log(programsLeftLine(leftPrograms));
    save(record, { phase: "rolled_back", rolledBackAt: ctx.now().toISOString(), error: reason });
    throw new LifecycleError(say(
      `업그레이드하지 못해 직전 판 ${record.from.version} 으로 되돌렸습니다${restored ? "(DB 도 업그레이드 전 사본으로 되돌렸습니다)" : steppedDown ? "(DB 는 대화를 그대로 둔 채 판 번호만 33 으로 내렸습니다)" : ""}. 이유: ${reason}. 기록: ${upgradeDir(inst.home, record.id)}`,
      `The upgrade failed and was rolled back to ${record.from.version}${restored ? " (the database was restored from the pre-upgrade copy)" : steppedDown ? " (the database was lowered to version 33 with every conversation kept)" : ""}. Reason: ${reason}. Record: ${upgradeDir(inst.home, record.id)}`));
  } catch (error) {
    if (error instanceof LifecycleError && record.phase === "rolled_back") throw error;
    const detail = error instanceof Error ? error.message : String(error);
    // 자동 되돌리기가 실패했지만 바꾼 것은 모두 원래대로다. 기록은 그대로라 iamceo rollback 으로 다시 되돌릴 수 있다.
    if (error instanceof RollbackKept) {
      throw new LifecycleError(say(
        `새 판이 준비되지 않았고(${reason}), 자동 되돌리기도 끝내지 못해 새 판을 그대로 두었습니다(${detail}). 원인을 고친 뒤 iamceo rollback 으로 다시 되돌릴 수 있습니다. 기록 ${upgradeDir(inst.home, record.id)}, 로그 ${join(inst.home, "logs")}`,
        `The new build was not ready (${reason}) and the automatic rollback did not finish either, so the new build was left in place (${detail}). Fix the cause, then iamceo rollback can try again. Record ${upgradeDir(inst.home, record.id)}, logs ${join(inst.home, "logs")}`));
    }
    try { save(record, { phase: "rollback_failed", error: `${reason} / ${detail}` }); } catch { /* 기록 실패는 아래 안내로 대신한다 */ }
    throw new LifecycleError(say(
      `업그레이드도, 자동 되돌리기도 끝내지 못했습니다(${detail}). 직접 확인할 것: 기록 ${upgradeDir(inst.home, record.id)}, 로그 ${join(inst.home, "logs")}`,
      `Both the upgrade and the automatic rollback failed (${detail}). Check the record ${upgradeDir(inst.home, record.id)} and the logs in ${join(inst.home, "logs")}`));
  }
}

async function upgradeRelease(inst: Extract<Installation, { kind: "release" }>, options: UpgradeOptions, ctx: Context): Promise<UpgradeOutcome> {
  if (options.target) throw new LifecycleError(say("설치판은 커밋이 아니라 --version 으로 올립니다", "An installed app is upgraded with --version, not a commit"));
  const cask = ctx.brewCaskrooms.find(path => existsSync(path));
  if (cask && !options.force) throw new LifecycleError(say("Homebrew 로 설치한 앱입니다. brew upgrade --cask iamceo 로 올리세요(그래야 Homebrew 기록과 맞습니다).",
    "This app was installed with Homebrew. Upgrade it with brew upgrade --cask iamceo so Homebrew stays in sync."));
  const source = releaseSource({ from: options.from, version: options.version, env: ctx.env });
  if (!options.dryRun) putBackMissingApp(inst, ctx);
  const current = probe(ctx, [inst.daemon], "version");
  let timeoutMs = options.timeoutMs ?? 120_000;
  if (options.dryRun) {
    for (const line of [
      say(`설치판 업그레이드 미리 보기 (지금 ${current})`, `Installed-app upgrade preview (now ${current})`),
      say(`  1. 받기·확인: ${source.base} 의 SHA256SUMS·DMG, 서명·공증 확인`, `  1. Download and verify: SHA256SUMS and DMG from ${source.base}, signature and notarization`),
      say(`  2. 새 판으로 DB 사본 미리 돌려 보기: ${join(inst.home, "iamceo.db")} (원본은 읽기만)`, `  2. Rehearse the new build on a copy of ${join(inst.home, "iamceo.db")} (the original is only read)`),
      say(`  3. 직전 판 기록: ${join(inst.home, "upgrades")}/<id>/ (plist·DB 사본·이전 앱)`, `  3. Record the previous build in ${join(inst.home, "upgrades")}/<id>/ (plist, database copy, previous app)`),
      say(`  4. 서비스 내림 → ${inst.app} 교체 → 올림 → ${Math.round(timeoutMs / 1000)}초 안에 준비 확인, 아니면 직전 판으로 되돌림`, `  4. Stop the service, replace ${inst.app}, start it, wait ${Math.round(timeoutMs / 1000)} s for readiness or roll back`),
      ...(options.allowDowngrade && savedTailnetHttps(inst.home) ? [say("  · 지금보다 낮은 판이면 켜 둔 HTTPS 주소(tailscale serve)를 바꾸기 전에 끕니다. 다시 올린 뒤 설정 → 연결 → HTTPS 주소에서 켜세요.",
        "  · If the build is older than the current one, the HTTPS address (tailscale serve) is turned off before switching. Turn it on again afterwards in Settings › Connection › HTTPS address.")] : []),
    ]) ctx.log(line);
    return { status: "dry_run", mode: "release", from: current, to: source.version ?? "latest" };
  }
  if (ctx.appRunning()) throw new LifecycleError(say("IAMCEO 앱을 종료한 뒤 다시 실행하세요. 실행 중인 앱은 바꾸지 않습니다.", "Quit the IAMCEO app and run this again. A running app is never replaced."));
  const config = serviceConfig(inst, ctx);
  const id = newUpgradeId(ctx.now()), dir = upgradeDir(inst.home, id);
  clearUnfinishedUpgrades(inst.home, dirname(inst.app));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  claimUpgrade(inst.home, id);
  const staged = await stageRelease(source, join(dirname(inst.app), `.iamceo-upgrade-${id}`), { tools: ctx.releaseTools, fetch: ctx.fetch, scratch: ctx.scratch, log: ctx.log })
    .catch(error => { rmSync(dir, { recursive: true, force: true }); throw error; });
  let record: UpgradeRecord | undefined, note = "";
  try {
    const order = compareVersions(staged.version, current);
    if (order === 0 && !options.force) {
      staged.cleanup(); rmSync(dir, { recursive: true, force: true });
      if (await finishInterrupted(inst, ctx, config, current, timeoutMs)) ctx.log(say(`이미 ${current} 입니다. 끝나지 않았던 업그레이드를 마치고 서버가 켜진 것을 확인했습니다.`,
        `Already ${current}. Finished the interrupted upgrade and checked that the server is running.`));
      else ctx.log(say(`이미 ${current} 입니다. 바꾸지 않았습니다.`, `Already ${current}. Nothing was changed.`));
      return { status: "current", mode: "release", from: current, to: current };
    }
    if (order < 0 && !options.allowDowngrade) throw new LifecycleError(say(`받은 판(${staged.version})이 지금 판(${current})보다 낮습니다. 직전 판으로 돌아가려면 iamceo rollback 을 쓰세요.`,
      `The downloaded build (${staged.version}) is older than the current one (${current}). Use iamceo rollback to return to the previous build.`));
    const daemon = join(staged.app, "Contents", "Resources", "runtime", "iamceo");
    if (probe(ctx, [daemon], "version") !== staged.version) throw new LifecycleError(say("받은 앱의 서버가 다른 버전을 답합니다", "The server inside the downloaded app reports a different version"));
    const newBuild = probe(ctx, [daemon], "build-id"), oldBuild = probe(ctx, [inst.daemon], "build-id");
    if (!options.skipRehearsal) {
      ctx.log(say("새 판으로 DB 사본을 미리 돌려 보는 중입니다(원본은 읽기만 합니다)", "Rehearsing the new build on a copy of the database (the original is only read)"));
      const result = await ctx.rehearse({ command: [daemon], source: join(inst.home, "iamceo.db"), timeoutMs: 600_000 });
      if (!result.ok) throw new LifecycleError(say(`미리 돌려 보기가 실패해 아무것도 바꾸지 않았습니다: ${describeRehearsal(result)}`, `The rehearsal failed, so nothing was changed: ${describeRehearsal(result)}`));
      ctx.log(say(`미리 돌려 보기 통과${result.startupMs !== null ? ` (기동 ${Math.round(result.startupMs)}ms)` : ""}`, `Rehearsal passed${result.startupMs !== null ? ` (startup ${Math.round(result.startupMs)} ms)` : ""}`));
      const adoption = adoptionLine(result);
      if (adoption) ctx.log(adoption);
      timeoutMs = readinessBudget(timeoutMs, result.startupMs);
    }
    record = {
      format: 1, id, mode: "release", phase: "prepared", startedAt: ctx.now().toISOString(), home: inst.home,
      from: { version: current, buildId: oldBuild, schemaVersion: null }, to: { version: staged.version, buildId: newBuild },
      plist: join(dir, "com.iamceo.server.plist"), database: null, installedApp: inst.app,
    };
    copyFileSync(inst.plist.path, record.plist);
    saveUpgradeRecord(record);
    // 낮은 판은 HTTPS 이전 판일 수 있다. 확인과 예행이 모두 끝난 뒤, 서버가 아직 떠 있을 때 켜 둔 HTTPS 주소를 끈다(끄지 못하면 바꾸지 않는다).
    if (order < 0) {
      try { if (await turnOffHttpsBeforeGoingBack(ctx, inst, config, say("낮은 판으로 바꾸지", "downgrade"))) note = httpsOffNote(); }
      catch (error) { record = undefined; throw error; }
    }
  } catch (error) {
    staged.cleanup();
    if (!record) rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  // 여기서부터 서비스를 바꾼다.
  ctx.log(say(`서비스를 내리고 ${current} → ${staged.version} 으로 바꿉니다`, `Stopping the service and replacing ${current} with ${staged.version}`));
  const previous = join(dir, "previous.app");
  try {
    await stopService(ctx.control, ctx.stopTimeoutMs);
    save(record, { phase: "stopped" });
    const schema = await snapshotStopped(ctx, inst, join(dir, "iamceo.db"));
    save(record, { database: schema === null ? null : join(dir, "iamceo.db"), from: { ...record.from, schemaVersion: schema } });
    save(record, { previousApp: previous }); // 옮기기 전에 적는다. 옮긴 직후 꺼져도 다음 upgrade·rollback 이 그 앱을 찾는다.
    moveBundle(inst.app, previous);
    moveBundle(staged.app, inst.app);
    save(record, { phase: "replaced" });
  } catch (error) {
    // 아직 새 판을 띄우지 않았다. 옮긴 앱을 제자리로 돌리고 원래 판을 다시 올린 뒤 멈춘다.
    const changing = record;
    return abortUpgrade(changing, ctx, error, () => {
      try {
        if (!existsSync(previous)) { changing.previousApp = undefined; return; }
        if (existsSync(inst.app)) moveBundle(inst.app, existsSync(staged.app) ? join(dir, "aborted.app") : staged.app);
        moveBundle(previous, inst.app);
        changing.previousApp = undefined;
      } finally { staged.cleanup(); }
    }, note);
  }
  staged.cleanup();
  try {
    await startService(ctx.control);
    save(record, { phase: "started" });
    await ctx.readiness(config, { buildId: record.to.buildId, version: record.to.version }, timeoutMs);
  } catch (error) {
    const failed = await autoRollback(record, inst, ctx, config, timeoutMs, error instanceof Error ? error.message : String(error)).catch(e => e as Error);
    throw note ? new LifecycleError(failed.message + note) : failed;
  }
  save(record, { phase: "done", finishedAt: ctx.now().toISOString() });
  pruneUpgradeRecords(inst.home);
  ctx.log(say(`업그레이드했습니다: ${current} → ${record.to.version}. 문제가 있으면 iamceo rollback 으로 직전 판으로 돌아갑니다.`,
    `Upgraded ${current} → ${record.to.version}. If something is wrong, iamceo rollback returns to the previous build.`));
  return { status: "upgraded", mode: "release", from: current, to: record.to.version, id };
}

async function upgradeGit(inst: Extract<Installation, { kind: "git" }>, options: UpgradeOptions, ctx: Context): Promise<UpgradeOutcome> {
  if (options.version || options.from) throw new LifecycleError(say("git 체크아웃에서 도는 서버는 커밋으로 올립니다: iamceo upgrade <커밋>", "A server running from a git checkout is upgraded to a commit: iamceo upgrade <commit>"));
  if (!options.target) throw new LifecycleError(say("올릴 커밋을 적어 주세요: iamceo upgrade <커밋>", "Name the commit to upgrade to: iamceo upgrade <commit>"));
  const top = gitOrFail(ctx, inst.checkout, "rev-parse", "--show-toplevel");
  if (realpathSync(top) !== realpathSync(inst.checkout)) throw new LifecycleError(say(`서비스가 실행하는 폴더가 git 체크아웃의 맨 위가 아닙니다: ${inst.checkout}`, `The service does not run from the top of a git checkout: ${inst.checkout}`));
  const target = gitOrFail(ctx, inst.checkout, "rev-parse", "--verify", "--end-of-options", `${options.target}^{commit}`);
  const old = gitOrFail(ctx, inst.checkout, "rev-parse", "HEAD");
  const current = JSON.parse(readFileSync(join(inst.checkout, "package.json"), "utf8")).version as string;
  if (target === old) {
    ctx.log(say(`이미 ${old.slice(0, 12)} 입니다. 바꾸지 않았습니다.`, `Already at ${old.slice(0, 12)}. Nothing was changed.`));
    return { status: "current", mode: "git", from: old, to: target };
  }
  if (git(ctx, inst.checkout, "merge-base", "--is-ancestor", old, target).code !== 0) {
    throw new LifecycleError(say(`${target.slice(0, 12)} 은 지금 커밋(${old.slice(0, 12)})에서 앞으로 가는 커밋이 아닙니다. 뒤로 돌아가려면 iamceo rollback 을 쓰세요.`,
      `${target.slice(0, 12)} is not ahead of the current commit (${old.slice(0, 12)}). To go back, use iamceo rollback.`));
  }
  if (gitOrFail(ctx, inst.checkout, "status", "--porcelain", "--untracked-files=no")) throw new LifecycleError(say("체크아웃에 커밋하지 않은 변경이 있습니다. 정리한 뒤 다시 실행하세요.", "The checkout has uncommitted changes. Clean it up and run again."));
  const next = JSON.parse(gitOrFail(ctx, inst.checkout, "show", `${target}:package.json`)).version as string;
  const command = [inst.bun, inst.entry];
  let timeoutMs = options.timeoutMs ?? 120_000;
  if (options.dryRun) {
    for (const line of [
      say(`git 체크아웃 업그레이드 미리 보기: ${inst.checkout} ${old.slice(0, 12)} → ${target.slice(0, 12)}`, `Git checkout upgrade preview: ${inst.checkout} ${old.slice(0, 12)} → ${target.slice(0, 12)}`),
      say(`  1. 직전 판 기록: ${join(inst.home, "upgrades")}/<id>/ (old-rev·plist·DB 사본)`, `  1. Record the previous build in ${join(inst.home, "upgrades")}/<id>/ (old rev, plist, database copy)`),
      say("  2. 서비스 내림 → DB 사본(무결성 검사) → git reset --keep → bun install --frozen-lockfile", "  2. Stop the service, copy the database (integrity checked), git reset --keep, bun install --frozen-lockfile"),
      say("  3. 새 코드로 DB 사본 미리 돌려 보기 → 실패하면 이전 커밋으로 되돌리고 다시 올림", "  3. Rehearse the new code on the database copy; on failure return to the old commit and restart"),
      say(`  4. 서비스 올림 → ${Math.round(timeoutMs / 1000)}초 안에 /api/readiness 확인, 아니면 직전 판으로 되돌림`, `  4. Start the service and wait ${Math.round(timeoutMs / 1000)} s for /api/readiness, or roll back`),
    ]) ctx.log(line);
    return { status: "dry_run", mode: "git", from: old, to: target };
  }
  const config = serviceConfig(inst, ctx);
  const oldBuild = probe(ctx, command, "build-id", inst.checkout);
  const id = newUpgradeId(ctx.now()), dir = upgradeDir(inst.home, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record: UpgradeRecord = {
    format: 1, id, mode: "git", phase: "prepared", startedAt: ctx.now().toISOString(), home: inst.home,
    from: { version: current, buildId: oldBuild, rev: old, schemaVersion: null }, to: { version: next, buildId: null, rev: target },
    plist: join(dir, "com.iamceo.server.plist"), database: null, checkout: inst.checkout,
  };
  copyFileSync(inst.plist.path, record.plist);
  saveUpgradeRecord(record);
  ctx.log(say(`서비스를 내리고 ${old.slice(0, 12)} → ${target.slice(0, 12)} 로 옮깁니다`, `Stopping the service and moving ${old.slice(0, 12)} → ${target.slice(0, 12)}`));
  try {
    await stopService(ctx.control, ctx.stopTimeoutMs);
    save(record, { phase: "stopped" });
    const schema = await snapshotStopped(ctx, inst, join(dir, "iamceo.db"));
    save(record, { database: schema === null ? null : join(dir, "iamceo.db"), from: { ...record.from, schemaVersion: schema } });
    gitOrFail(ctx, inst.checkout, "reset", "--keep", target);
    save(record, { phase: "replaced" });
  } catch (error) {
    return abortUpgrade(record, ctx, error, () => { if (gitOrFail(ctx, inst.checkout, "rev-parse", "HEAD") !== old) gitOrFail(ctx, inst.checkout, "reset", "--keep", old); });
  }
  let reason: string | null = null;
  try {
    bunInstall(ctx, inst);
    if (!options.skipRehearsal && record.database) {
      ctx.log(say("새 코드로 DB 사본을 미리 돌려 보는 중입니다", "Rehearsing the new code on the database copy"));
      const result = await ctx.rehearse({ command, cwd: inst.checkout, source: record.database, timeoutMs: 600_000 });
      if (!result.ok) reason = say(`미리 돌려 보기 실패: ${describeRehearsal(result)}`, `rehearsal failed: ${describeRehearsal(result)}`);
      else {
        timeoutMs = readinessBudget(timeoutMs, result.startupMs);
        const adoption = adoptionLine(result);
        if (adoption) ctx.log(adoption);
      }
    }
    if (reason === null) {
      save(record, { to: { ...record.to, buildId: probe(ctx, command, "build-id", inst.checkout) } });
      await startService(ctx.control);
      save(record, { phase: "started" });
      await ctx.readiness(config, { buildId: record.to.buildId, version: next }, timeoutMs);
    }
  } catch (error) { reason = error instanceof Error ? error.message : String(error); }
  if (reason !== null) return autoRollback(record, inst, ctx, config, timeoutMs, reason);
  save(record, { phase: "done", finishedAt: ctx.now().toISOString() });
  pruneUpgradeRecords(inst.home);
  ctx.log(say(`업그레이드했습니다: ${old.slice(0, 12)} → ${target.slice(0, 12)} (${next}). 되돌리려면 iamceo rollback.`,
    `Upgraded ${old.slice(0, 12)} → ${target.slice(0, 12)} (${next}). To go back: iamceo rollback.`));
  return { status: "upgraded", mode: "git", from: old, to: target, id };
}

export async function upgrade(options: UpgradeOptions, deps: LifecycleDeps = {}): Promise<UpgradeOutcome> {
  const ctx = context(deps, options.dryRun === true);
  const inst = loadInstallation(ctx);
  return inst.kind === "release" ? upgradeRelease(inst, options, ctx) : upgradeGit(inst, options, ctx);
}

/** 기록의 시각(끝난 시각, 없으면 시작 시각)을 사람이 읽는 모양으로. */
function recordTime(record: UpgradeRecord): string {
  const at = record.finishedAt ?? record.startedAt;
  return at.replace("T", " ").replace(/\.\d{3}Z$|Z$/, " UTC");
}

/**
 * 되돌리기 전에 지금 도는 판이 그 기록이 만든 판인지 대조한다. 기록 뒤에 다른 방법(DMG·설치 스크립트·직접 git)으로 판이 바뀌었으면
 * 그 기록으로 되돌리면 여러 판을 건너뛰고 오래된 DB 사본을 쓰게 되므로 거절한다. 돌려주는 값은 지금 판을 사람이 읽는 이름.
 * 도중에 멈춘 기록(stopped)은 교체 전이거나 교체 직후일 수 있어 두 판을 모두 받는다.
 */
function verifyRunningBuild(record: UpgradeRecord, inst: Installation, ctx: Context): string {
  const midway = record.phase === "stopped" || isRollingBack(inst.home, record.id);
  let label: string, matches: boolean;
  if (inst.kind === "git") {
    const head = gitOrFail(ctx, inst.checkout, "rev-parse", "HEAD");
    let version = "?";
    try { version = JSON.parse(readFileSync(join(inst.checkout, "package.json"), "utf8")).version ?? "?"; } catch { /* 이름에만 쓴다 */ }
    label = `${head.slice(0, 12)} (${version})`;
    matches = head === record.to.rev || (midway && head === record.from.rev);
  } else {
    const installed = record.installedApp ?? inst.app;
    const daemon = join(installed, "Contents", "Resources", "runtime", "iamceo");
    let build: string | null = null, version: string | null = null;
    if (existsSync(daemon)) {
      try { build = probe(ctx, [daemon], "build-id"); } catch { build = null; }
      try { version = probe(ctx, [daemon], "version"); } catch { version = null; }
    }
    label = version ?? (existsSync(installed) ? "?" : say("앱 없음", "no app"));
    matches = build !== null
      ? build === record.to.buildId || (midway && build === record.from.buildId)
      : midway && !existsSync(installed) && !!record.previousApp && existsSync(record.previousApp);
  }
  if (!matches) {
    throw new LifecycleError(say(
      `기록된 업그레이드(${recordTime(record)}, ${record.from.version} → ${record.to.version}) 뒤에 다른 방법으로 판이 바뀌었습니다. 지금 판: ${label}. 여러 판을 건너뛰어 되돌리거나 오래된 DB 사본을 쓰지 않도록 아무것도 바꾸지 않았습니다.`,
      `The build was changed some other way after the recorded upgrade (${recordTime(record)}, ${record.from.version} → ${record.to.version}). Running now: ${label}. Nothing was changed, so you do not skip several builds back or get an old database copy.`));
  }
  return label;
}

export interface RollbackOptions {
  dryRun?: boolean;
  yes?: boolean;
  timeoutMs?: number;
  /** 0.4.0: 34 → 33 에서도 업그레이드 앞의 DB 사본으로 돌아간다(yes 와 함께만). 그 뒤의 대화는 옆 사본으로 빠진다. */
  databaseCopy?: boolean;
  /** 0.4.0: 켜 둔 프로그램을 끄고 내린다. */
  stopPrograms?: boolean;
}

export async function rollback(options: RollbackOptions, deps: LifecycleDeps = {}): Promise<RollbackOutcome> {
  const ctx = context(deps, options.dryRun === true);
  const inst = loadInstallation(ctx);
  const record = latestRollbackTarget(inst.home);
  if (!record) throw new LifecycleError(say("되돌릴 업그레이드 기록이 없습니다", "There is no upgrade to roll back"));
  if (record.mode !== inst.kind) throw new LifecycleError(say("기록된 업그레이드와 지금 설치 방식이 달라 되돌리지 않았습니다", "The recorded upgrade does not match this installation; nothing was changed"));
  // 내리기만 하고 멈춘 기록(stopped)은 앱을 아직 바꾸지 않았다. 다시 올리기만 하면 된다.
  const resuming = isRollingBack(inst.home, record.id);
  if (inst.kind === "release" && record.phase !== "stopped" && !resuming && (!record.previousApp || !existsSync(record.previousApp))) {
    throw new LifecycleError(say(`직전 앱이 보관된 자리에 없습니다: ${record.previousApp ?? "(기록 없음)"}. 지난 되돌리기가 도중에 끊겼다면 iamceo upgrade 를 다시 실행하면 새 판으로 살아납니다(자료는 그대로입니다).`,
      `The previous app is missing from ${record.previousApp ?? "(not recorded)"}. If the last rollback was interrupted, run iamceo upgrade again to get back to the new build (your data is unchanged).`));
  }
  if (inst.kind === "git" && (!record.from.rev || git(ctx, inst.checkout, "cat-file", "-e", `${record.from.rev}^{commit}`).code !== 0)) {
    throw new LifecycleError(say("직전 커밋을 체크아웃에서 찾지 못했습니다", "The previous commit is not in the checkout"));
  }
  const running = verifyRunningBuild(record, inst, ctx);
  const live = join(inst.home, "iamceo.db");
  const schema = existsSync(live) ? databaseSchema(live) : null;
  const stepDown = options.databaseCopy || schema === null ? null : stepDownFor(record, live);
  const needsDatabase = !stepDown && !!record.database && record.from.schemaVersion !== null && schema !== null && needsOlderDatabase(record.from.schemaVersion, schema);
  const label = record.mode === "git" ? `${record.from.rev?.slice(0, 12)} (${record.from.version})` : record.from.version;
  ctx.log(say(`직전 판으로 되돌립니다: 지금 ${running} → ${label} (업그레이드 기록 ${recordTime(record)}${resuming ? ", 도중에 끊긴 되돌리기를 잇습니다" : ""})`, `Rolling back: now ${running} → ${label} (upgrade recorded ${recordTime(record)})`));
  if (stepDown) {
    ctx.log(say(`DB 는 사본으로 돌아가지 않고 판 번호만 ${schema} → ${stepDown.to} 로 내립니다. 업그레이드 뒤의 대화와 결재가 그대로 남습니다.`,
      `The database is lowered from ${schema} to ${stepDown.to} instead of restoring the copy. Conversations and decisions made after the upgrade are kept.`));
    if (stepDown.uploads.length) ctx.log(say(`답을 기다리는 'GitHub에 올리기' 결재 ${stepDown.uploads.length}건은 닫습니다(직전 판에서는 그 답이 다른 올리기의 허락으로 쓰일 수 있습니다).`,
      `${stepDown.uploads.length} open GitHub upload decision(s) will be closed (the previous build could take the answer as permission for another upload).`));
    const schedules = schedulesLine(stepDown.schedules);
    if (schedules) ctx.log(schedules);
    const blockers = stepDown.blockers.filter(blocker => blocker.code !== "program_running" || !options.stopPrograms);
    if (blockers.length) {
      const blocked = new StepDownBlocked(stepDown.blockers);
      const copy = !record.database || !existsSync(record.database) ? "" : "\n" + say("업그레이드 앞의 DB 사본으로 돌아가려면 --yes --database-copy 를 붙이세요. 업그레이드 뒤의 대화는 옆 사본으로만 남습니다.",
        "To go back to the pre-upgrade database copy instead, add --yes --database-copy. Conversations made after the upgrade are then only kept in the copy set aside.");
      if (!options.dryRun) throw new LifecycleError(`${blocked.message}${copy}`);
      ctx.log(`${blocked.message}${copy}`);
    }
  }
  // 사본이 없으면 서버를 내리기 전에 말한다. 예전에는 앱을 바꾼 뒤에야 알아 모두 되돌려 놓았다.
  if (needsDatabase && !existsSync(record.database!)) throw new LifecycleError(say(
    `업그레이드 직전의 DB 사본이 없어 ${label} 버전으로 돌아갈 수 없습니다(지워졌거나 옮겨졌습니다). 바꾼 것은 없으니 지금 버전을 그대로 쓰면 됩니다. 사본을 옮겨 두었다면 ${record.database} 에 다시 놓고 실행하세요.`,
    `The database copy from just before the upgrade is missing (deleted or moved), so going back to ${label} isn't possible. Nothing was changed, and you can keep using the current version. If you moved the copy, put it back at ${record.database} and run this again.`));
  if (needsDatabase && compareVersions(record.from.version, "0.3.0") < 0 && planStepDown(live)?.secretary) ctx.log(say(
    `${record.from.version} 에서는 비서를 쓸 수 없습니다. 되돌리면 올린 뒤 비서와 나눈 대화를 포함해 그동안의 대화가 앱에서 보이지 않습니다. 다시 올리면 업그레이드 앞의 상태에서 새로 비서로 바꿉니다.`,
    `${record.from.version} can't work with an assistant. After rolling back, conversations made since the upgrade, including those with the assistant, no longer show in the app. Upgrading again switches to the assistant from the pre-upgrade state.`));
  if (needsDatabase) ctx.log(say(
    `DB 스키마가 올라가 있어(${record.from.schemaVersion} → ${schema}) 업그레이드 전 DB 사본으로 되돌립니다. 업그레이드 뒤 쌓인 대화·결재는 지우지 않고 ${upgradeDir(inst.home, record.id)} 안에 옆 사본으로 남깁니다(오래된 업그레이드 기록을 정리할 때도 지우지 않습니다).`,
    `The database schema moved up (${record.from.schemaVersion} → ${schema}), so the pre-upgrade copy is restored. Conversations and decisions made after the upgrade are kept aside in ${upgradeDir(inst.home, record.id)} (old upgrade records are cleaned up without touching it).`));
  if (needsDatabase) ctx.log(say("업그레이드 뒤에 새로 연 팀장 세션은 되돌린 DB 와 맞지 않아 끝냅니다. 그 세션이 하던 일은 끊깁니다.",
    "Sessions opened after the upgrade do not match the restored database, so they are ended. Work they were doing is interrupted."));
  // 0.3.5: 업그레이드 뒤에 자료 그림을 파일로 옮긴 것뿐이면, 되돌려 놓고 내리면 그 사이의 대화를 그대로 가져갈 수 있다.
  if (needsDatabase && picturesMovedSince(record.from.schemaVersion!, schema!)) ctx.log(say(
    "업그레이드 뒤에 자료 그림을 파일로 옮겼습니다. 직전 판은 이 DB를 열지 못합니다. 먼저 iamceo files pictures put-back 으로 그림을 DB에 되돌려 놓으면 DB 사본으로 돌아가지 않아도 될 수 있습니다.",
    "Artifact pictures were moved to files after the upgrade, and the previous build cannot open this database. Run iamceo files pictures put-back first and the pre-upgrade copy may not be needed."));
  const programs = needsDatabase ? runningPrograms(live, inst.home, ctx.processes) : [];
  if (programs.length) ctx.log(options.stopPrograms ? say(`켜 둔 프로그램 ${programs.length}개를 끄고 되돌립니다: ${programs.join(", ")}`, `${programs.length} running program(s) are stopped first: ${programs.join(", ")}`)
    : `${programsLeftLine(programs)} ${say("--stop-programs 를 붙이면 끄고 되돌립니다.", "Add --stop-programs to stop them first.")}`);
  const httpsLine = httpsPlanLine(inst);
  if (httpsLine) ctx.log(httpsLine);
  if (options.dryRun) return { status: "dry_run", mode: inst.kind, from: record.to.version, to: record.from.version, id: record.id, databaseRestored: needsDatabase, ...(stepDown ? { steppedDown: true as const } : {}) };
  if (needsDatabase && !options.yes) throw new LifecycleError(say("DB 까지 되돌리려면 --yes 를 붙여 다시 실행하세요", "Run again with --yes to roll back the database as well"));
  if (inst.kind === "release" && ctx.appRunning()) throw new LifecycleError(say("IAMCEO 앱을 종료한 뒤 다시 실행하세요. 실행 중인 앱은 바꾸지 않습니다.", "Quit the IAMCEO app and run this again. A running app is never replaced."));
  const config = serviceConfig(inst, ctx);
  // 직전 판은 HTTPS 이전 판일 수 있다. 켜 둔 HTTPS 주소를 먼저 끈다(지금 도는 서버가 끈다. 끄지 못하면 되돌리지 않는다).
  const note = httpsLine && await turnOffHttpsBeforeGoingBack(ctx, inst, config, say("되돌리지", "roll back")) ? httpsOffNote() : "";
  let outcome: RolledBack;
  try { outcome = await rollBack(record, inst, ctx, config, options.timeoutMs ?? 120_000, { way: stepDown ? "step-down" : "copy", stopPrograms: options.stopPrograms }); }
  catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // 바꾼 것이 모두 원래대로라면 기록을 그대로 두어 다시 되돌릴 수 있게 한다.
    if (error instanceof RollbackKept) {
      throw new LifecycleError(say(`${detail}. 기록은 그대로라 원인을 고친 뒤 다시 iamceo rollback 할 수 있습니다. 로그: ${join(inst.home, "logs")}`,
        `${detail}. The record is unchanged, so you can run iamceo rollback again once the cause is fixed. Logs: ${join(inst.home, "logs")}`) + note);
    }
    try { save(record, { phase: "rollback_failed", error: detail }); } catch { /* 기록 실패는 아래 안내로 대신한다 */ }
    throw new LifecycleError(say(`되돌리기를 끝내지 못했습니다(${detail}). 직접 확인할 것: 기록 ${upgradeDir(inst.home, record.id)}, 로그 ${join(inst.home, "logs")}`,
      `The rollback did not finish (${detail}). Check the record ${upgradeDir(inst.home, record.id)} and the logs in ${join(inst.home, "logs")}`) + note);
  }
  if (outcome.leftPrograms.length) ctx.log(programsLeftLine(outcome.leftPrograms));
  const restored = outcome.databaseRestored;
  save(record, { phase: "rolled_back", rolledBackAt: ctx.now().toISOString() });
  const kept = keptAsideCopies(inst.home, record.id).filter(path => path.includes("after-upgrade-"));
  ctx.log(say(`되돌렸습니다: 지금 ${label}${restored && kept.length ? `. 업그레이드 뒤의 DB 사본: ${kept.at(-1)}` : ""}`,
    `Rolled back: now ${label}${restored && kept.length ? `. Database from after the upgrade: ${kept.at(-1)}` : ""}`));
  return { status: "rolled_back", mode: inst.kind, from: record.to.version, to: record.from.version, id: record.id, databaseRestored: restored, ...(outcome.steppedDown ? { steppedDown: true as const } : {}) };
}
