import { configuredSecretRoots } from "./secret-paths.ts";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { detectTailscaleIp, generateAccessCode, isTailscaleV4, isTailscaleV6, updateConfigFile } from "./config.ts";
import { JsonCompressor } from "./compress.ts";
import { MIGRATIONS } from "./db.ts";
import { ArtifactPicturesBusyError, plainSchemaVersion } from "./artifact-pictures.ts";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { z } from "zod";
import { fileKindOf, memberRank, PERMISSION_MODES, type Bootstrap, type EngineStatus, type HerdrInfo, type TailnetStatus, type Member, type MessagePageOptions, type SyncSnapshot, type SyncCursor, type FileDoc, type WorkItem, type WsEvent } from "../shared/types.ts";
import { CHECK_MODES, CLI_PROVIDERS, REPORT_LANGUAGES, SECRETARY_CHARACTERS } from "../shared/types.ts";
import type { OperationReceipt, ServerCapabilities } from "../shared/operations.ts";
import type { DeliveryRecoveryService } from "./service-contracts.ts";
import { ARTIFACT_CSP, buildArtifactSrcdoc } from "../shared/artifact-kit.ts";
import type { Bus } from "./bus.ts";
import { defaultGeminiHome, VERSION, type Config } from "./config.ts";
import { FilePublication, imageThumbnail, prepareImport, MAX_ARTIFACT_BYTES, MAX_UPLOAD_BYTES, resolveInside, sanitizeName, saveUpload, type SavedFile } from "./files.ts";
import type { OrchestratorApi } from "./orchestrator-api.ts";
import { ITEMS_MAX } from "./decision-items.ts";
import { ApiError, DONE_PAGE_MAX, STATE_WINDOW_DONE, STATE_WINDOW_RECENT_MS, type Store } from "./store.ts";
import type { ErrorCode } from "../shared/error-codes.ts";
import { classifyStorageError } from "./storage-errors.ts";
import { hasMessageQuotes } from "./db-v34.ts";
import { oneLineProblem, SESSION_ID_RE, stripControls } from "./text.ts";
import { Pairing, PAIR_CODE_TTL_MS, tailnetUrls, withMagicDnsNames } from "./pairing.ts";
import { readSmallBody } from "./read-body.ts";
import { LOCAL_PROOF_NONCE, LOCAL_PROOF_PATH, localProof } from "./local-proof.ts";
import { createPushHandler, requestLanguage, type PushRoutesContext } from "./push/routes.ts";
import { TerminalStreams, type SocketData as TerminalSocketData } from "./terminal-stream.ts";
type SocketData = TerminalSocketData & { lite?: boolean; window?: boolean; /** 이 앱이 아는 새 칸(explain-compat.ts). */ knows?: AppKnows };
import { ModelCatalogReader } from "./models.ts";
import { Folders } from "./folders.ts";
import { checkLocalImportPath, readLocalFile } from "./local-files.ts";
import { createStorageReferences } from "./storage-maintenance.ts";
import { GitHub } from "./github.ts";
import { LoopMonitor } from "./loop-monitor.ts";
import { TailnetWatch } from "./tailnet.ts";
import { TailnetHttps, type TailnetHttpsDeps } from "./tailnet-https.ts";
import { doctorReport, serverDoctorFacts, type DoctorLang, type DoctorProbes } from "./doctor.ts";
import { DevtoolsProbe, restoreGitHooks, servicePathDirState, type DevtoolsDeps } from "./devtools.ts";
import { isServicePathDir, savedServicePath, SERVICE_EXTRA_PATH_LIMIT } from "./config.ts";
import type { GitHooksRestoreResult, ServicePathAddResult } from "../shared/types.ts";
import { createDiagnostics, type DiagnoseInput } from "./diagnose.ts";
import { readSizeVitals, readVitals } from "./vitals.ts";
import { defaultHostStatusDeps, HostStatusReader, type HostStatusDeps } from "./host-status.ts";
import { GlanceReader } from "./glance.ts";
import { GlancePusher, type GlancePusherDeps } from "./push/glance.ts";
import { GlanceSubscriptions } from "./push/glance-store.ts";
import { NoticePreview, secretaryPreview } from "./push/preview.ts";
import { GLANCE_PUSH_KINDS, type GlancePushRemoveResult } from "../shared/glance.ts";
import type { MessagePreview } from "../shared/push.ts";
import type { CliAccountsResponse, CliLogin, CliProvider, CliUpdateInfo, CliUpdatesResponse, DiagnoseResult } from "../shared/types.ts";
import { CLI_INFO } from "../shared/types.ts";
import { appVersionAtLeast, compatFields, readAppClient, SeenApps } from "./app-version.ts";
import { type AppKnows, appKnows, explainFor, hasNew, stripNew, withoutNew } from "./explain-compat.ts";
import { serverIdentity } from "./server-identity.ts";
import { SECRETARY_ALWAYS } from "./secretary-adopt.ts";
import { leadRulesUnused, secretaryDoctorFacts } from "./secretary-report.ts";
import { secretaryIntroField, seeSecretaryIntro } from "./secretary-setup.ts";
import { CliVersionMonitor, type CliVersionInfo, type CliVersionSource } from "./cli-version.ts";
import { CliUpdateError, CliUpdates, isCliVersion, type CliUpdateSource } from "./cli-update.ts";
import { retireDecision } from "./decision-retire.ts";
import { exportProjectZip, removeDeletedProjectFiles } from "./lifecycle/project-data.ts";
import type { OwnerRequest, OwnerRequestList, ProjectDeleteResult, RequestItemsResult, SecretaryAiSwitchResult, SecretaryModeResult, WorktreeArchiveResult, WorktreeListResult, WorktreeModeResult, WorktreeOutputs } from "../shared/types.ts";
import { WorktreeArchiveRefused } from "./flows/worktree.ts";
import { noteAgentTools } from "./flows/checks.ts";
import { noteWaitTool } from "./waits.ts";
import { buildSyncParts, readSyncMarks, SYNC_PARTS_HEADER, writeSyncParts, type SyncPartsBuild } from "./sync-parts.ts";
import { boardReader, glanceTasks, withTasks } from "./flows/request-tasks.ts";
import { withUnblock } from "./flows/request-unblock.ts";
import { requestItems, withItemCounts } from "./flows/text-checks.ts";
import { checksBook } from "./checks/book.ts";
import { SECRETARY_AI_WAIT_MS } from "./secretary-ai.ts";
import { secretaryBook } from "./secretary-book.ts";
import { ACCESS_LOG_LIMITS, authenticate, DeviceKeys, principalKey, safeEqual, type AuthOutcome, type Principal } from "./devices.ts";
import type { AccessPlatform, AuthRotateResult, DeviceAccessList, DeviceRevokeAllResult, DeviceRevokeResult } from "../shared/types.ts";
import { ERROR_CODES, errorText } from "../shared/error-codes.ts";
import { USAGE_MAX_DAYS } from "../shared/types.ts";
import { readLimitWindows, readUsageLimits, UsageCollector, usageReport, type UsageSource } from "./usage.ts";
import { v040Capabilities } from "./project-flow.ts";
import { Changes } from "./changes.ts";
import { hasCheckpoints } from "./checkpoints.ts";
import { checkpointRoutes } from "./routes/checkpoints.ts";
import { githubRoutes } from "./routes/github.ts";
import { changeRoutes } from "./routes/changes.ts";
import { flowRoutes } from "./routes/flow.ts";
import { agentBuildRoutes, buildQueueRoutes } from "./routes/build-queue.ts";
import { VideoUploads, type VideoUploadOptions } from "./video-uploads.ts";
import { WorktreeGit } from "./worktrees.ts";
import { programRoutes } from "./routes/programs.ts";
import { siteBrowserRoutes, siteLoginRoutes } from "./routes/site-logins.ts";
import { ProgramServices, type ProgramServiceDeps } from "./program-services.ts";
import type { Route, RouteHandler, RouteKit } from "./routes/kit.ts";
import { projectNoteRoutes } from "./routes/project-notes.ts";
import { requestStepRoutes } from "./routes/request-steps.ts";
import { RequestSteps } from "./request-steps.ts";
import { ownerMemoryRoutes } from "./routes/owner-memories.ts";
import { scheduleRoutes } from "./routes/schedules.ts";
import { ownerRulesList, projectRules, removeOwnerRule, RULE_REASON_MAX, RULE_TEXT_MAX, writeOwnerRule } from "./project-rules.ts";
import { CLI_LOGIN_CLIS, CliLoginError, CliLogins, isLegacyLoginCli } from "./cli-login.ts";
import { readGeminiStatus } from "./runner/gemini-status.ts";
import { defaultClaudeHome } from "./runner/session-files.ts";
export { safeEqual };

export interface ServerContext {
  config: Config;
  store: Store;
  bus: Bus;
  orch: OrchestratorApi;
  /** 읽기 전용 notice와 복구 예약 포트. 호스트가 소유한 엔진만 주입한다. */
  delivery?: Pick<DeliveryRecoveryService, "notices" | "memberNotices" | "recover" | "recoverUnassignedMessage">;
  push?: PushRoutesContext;
  /** 시험용. 기본은 Tailscale 주소 감지. */
  detectHosts?: () => string[];
  /** 시험용. Tailscale 꺼짐 판정의 시계와 유예 시간. 기본은 Date.now 와 60초. */
  tailnetWatch?: { now?: () => number; graceMs?: number; phoneGraceMs?: number };
  /** Isolated folder/API tests use a fake user home; production uses homedir(). */
  folderHome?: string;
  /** Isolated fake-clone tests need not depend on host disk availability. */
  githubFreeBytes?: (path: string) => Promise<number>;
  /** 시험용: 큰 영상 받기의 남은 자리와 시계. */
  videoUploads?: Pick<VideoUploadOptions, "freeBytes" | "now">;
  daemon?: () => { ready: boolean; buildId: string; version: string };
  loopMonitor?: LoopMonitor;
  /** B3 점검(GET /api/doctor)의 사실 모으기. 시험이 launchctl·디스크·로그인 기록 대신 넣는다. */
  doctorProbes?: Partial<DoctorProbes>;
  /**
   * 0.2.13 점검표의 '개발 도구'(server/devtools.ts): 로그인 셸 PATH 읽기·명령 실행(git·gh)·실행 파일 찾기·서버 PATH.
   * 없으면 서버가 만든다. 시험(IAMCEO_TEST)에서는 넣은 것만 쓴다: 넣지 않으면 항목이 없고 진짜 셸·git·gh 를 부르지 않는다.
   */
  devtools?: Partial<DevtoolsDeps>;
  /** D8 진단 파일(POST /api/diagnose). 시험이 서비스 요약·로그 폴더·충돌 보고 폴더·시계를 넣는다. */
  diagnose?: Partial<Pick<DiagnoseInput, "service" | "logDir" | "crashReportsDir" | "now" | "keep">>;
  /** D9: CLI 버전 캐시. 없으면 서버가 만든다. 시험(IAMCEO_TEST)에서는 넣은 것만 쓴다: 진짜 CLI 를 부르지 않는다. */
  cliVersions?: CliVersionSource;
  /** N(C8): HTTPS 주소(tailscale serve)의 명령 실행기·시계. 시험이 가짜 tailscale 을 넣는다. */
  tailnetHttps?: Partial<Pick<TailnetHttpsDeps, "run" | "now" | "log">>;
  /** 시험만: QR 교환 본문을 기다리는 시간. */
  pairBodyTimeoutMs?: number;
  /** T(F6): 사용량 모으기. 없으면 서버가 만들어 1분마다 모은다. 시험(IAMCEO_TEST)에서는 넣은 것만 쓴다(진짜 Codex 기록을 읽지 않는다). */
  usage?: UsageSource;
  /** 0.2.8: AI 계정 로그인(server/cli-login.ts). 없으면 서버가 만든다. 시험(IAMCEO_TEST)에서는 넣은 것만 쓴다: 진짜 CLI 로 로그인하지 않는다. */
  cliLogins?: CliLogins;
  /**
   * 0.2.11: CLI 새 판 확인·원클릭 업데이트(server/cli-update.ts). 없으면 서버가 만든다. 시험(IAMCEO_TEST)에서는 넣은 것만 쓴다:
   * 공개 주소를 읽지 않고 진짜 업데이트 명령을 돌리지 않는다.
   */
  cliUpdates?: CliUpdateSource;
  /**
   * 0.3.0: '메인 컴퓨터' 상태(GET /api/host, server/host-status.ts)의 의존 일부. 시험이 명령 실행기·시계·CPU 표본·디스크를 넣는다.
   * 시험(IAMCEO_TEST)에서 run 을 넣지 않으면 vm_stat·sysctl·pmset 을 돌리지 않는다(그 칸이 null).
   */
  hostStatus?: Partial<HostStatusDeps>;
  /** 0.3.4: 위젯·실시간 표시의 보내기(server/push/glance-sender.ts). 이 Mac 의 APNs 키를 쓴다. 없으면 토큰을 받지 않는다. */
  glanceSender?: GlancePusherDeps["sender"];
  /** 시험용. 실시간 표시의 시계와 타이머. */
  glanceClock?: Pick<GlancePusherDeps, "now" | "setTimer" | "clearTimer">;
  /** 시험용. 0.4.0 켜 둔 프로그램·남은 프로그램의 프로세스 목록·시계·포트. */
  programs?: ProgramServiceDeps;
}

/**
 * 0.2.11: 새 판을 처음 보았다(판마다 한 번, server/cli-update.ts 가 부른다). iPhone 푸시 사건(cli_update, 판마다 sourceKey 하나)과
 * Mac 알림 한 줄(스크립트 알림을 켠 설치만. 앱이 Mac 알림을 맡으면 앱이 bootstrap.cliUpdates 로 스스로 띄운다). 앱 안의 띠는 bootstrap.cliUpdates 로 그린다.
 */
export function announceCliUpdate(ctx: Pick<ServerContext, "store" | "push" | "orch">, info: CliUpdateInfo): void {
  if (!info.available || !isCliVersion(info.latest)) return;
  const name = CLI_INFO[info.cli].name;
  let en = false, quiet = false;
  try { const settings = ctx.store.getSettings(); en = settings.reportLanguage === "en"; quiet = settings.notifyCliUpdates === false; } catch { en = false; }
  // 대표가 설정 › 알림에서 'AI 도구 새 판 알림'을 껐다. 그 판은 알린 것으로 친다(켜도 이 판을 뒤늦게 알리지 않는다). 점검표·업데이트는 그대로.
  if (quiet) { console.info(`[cli-update] ${name} ${info.latest} 새 판 — 알림을 꺼 두어 알리지 않습니다`); return; }
  try {
    ctx.orch.notifyOperations?.(en ? `IAMCEO · New ${name} version` : `IAMCEO · ${name} 새 판`,
      en ? `${name} ${info.latest} is available. Update it in Settings › AI models.` : `${name} ${info.latest} 업데이트가 있습니다. 설정 › AI 모델에서 업데이트할 수 있습니다.`);
  } catch (error) { console.warn("[cli-update] Mac 알림을 띄우지 못했습니다:", (error as Error).message); }
  if (!ctx.push) return;
  try {
    // 같은 판의 사건이 이미 있으면 recordEvent 는 새로 적지 않는다. 그때는 깨우지 않는다.
    const sourceKey = `cli-update:${info.cli}:${info.latest}`, known = ctx.push.store.eventBySource(sourceKey) !== null;
    ctx.push.store.recordEvent({ sourceKey, kind: "cli_update", projectId: null, memberId: null,
      target: { screen: "home", cli: info.cli, version: info.latest }, occurredAt: ctx.push.store.timestamp() });
    if (!known) void Promise.resolve(ctx.push.wake?.()).catch(() => undefined);
  } catch (error) { console.warn("[cli-update] iPhone 알림을 남기지 못했습니다:", (error as Error).message); }
}

/**
 * 0.2.11: 서버가 쥐는 CLI 업데이트 서비스(startServer 가 시험 환경이 아닐 때 만든다). 진행이 바뀌면 앱이 스냅샷을 다시 읽게 하고(projects 사건),
 * 새 판은 announceCliUpdate 로 알리고, 깔리면 cliUpdateInstalled 로 적용한다. extra 는 시험이 읽기·사용자 홈을 넣는 자리다.
 */
export function serverCliUpdates(ctx: ServerContext, versions: CliVersionSource, extra: Partial<ConstructorParameters<typeof CliUpdates>[0]> = {}): CliUpdates {
  const { config, store } = ctx;
  // bun test(NODE_ENV=test)를 격리 환경 없이 돌렸을 때 이 Mac 의 진짜 agy 로 풀리지 않게(CliVersionMonitor 와 같은 기준).
  const geminiBin = process.env.NODE_ENV === "test" ? null : config.geminiBin;
  return new CliUpdates({ home: config.home, versions, state: store, claudeHome: config.claudeHome,
    bins: () => ({ claudeBin: config.claudeBin, codexBin: config.codexBin, geminiBin }),
    onChange: () => store.touchSnapshot(),
    onNotice: info => announceCliUpdate(ctx, info),
    onInstalled: (cli, version) => cliUpdateInstalled(ctx, cli, version),
    reopen: cli => ctx.orch.cliUpdateStatus?.(cli) ?? null,
    ...extra });
}

/** 0.2.11: 대표가 누른 업데이트로 새 판이 깔렸다. 떠 있는 팀장에게 새 판을 적용하고(쉬는 때에 같은 대화로 다시 연다), 그 판의 아직 안 나간 알림을 거둔다. */
export async function cliUpdateInstalled(ctx: Pick<ServerContext, "push" | "orch">, cli: CliProvider, version: string): Promise<void> {
  try { ctx.push?.store.cancelSource(`cli-update:${cli}:${version}`); } catch { /* 이미 나갔거나 사건이 없다 */ }
  await ctx.orch.cliUpdated?.(cli);
}

export interface HostBinding {
  host: string;
  state: "bound" | "failed";
  attempts: number;
  lastAttemptAt: string;
  error: string | null;
}

export interface RunningServer {
  port: number;
  hosts: string[];
  urls: string[];
  readonly hostBindings?: HostBinding[];
  /** 지금 잡히는 주소 중 아직 안 연 것을 연다(로그인 직후 Tailscale 이 늦게 올라오는 경우). */
  syncHosts(): void;
  stop(): Promise<void>;
}

const HOST_SYNC_MS = 30_000;
/** GET /api/runtime 이 한 번도 읽지 못한 Gemini 의 로그인 확인을 기다리는 가장 긴 시간. 늦으면 ready 없이 답하고, 다시 물으면 실린다. */
const GEMINI_READY_WAIT_MS = 2_000;
const WS_PING_MS = 15_000;

// ---- 접근 제어 ----
export interface IpRule {
  subnets: { base: number; mask: number }[];
  exact: Set<string>;
  /**
   * Tailscale 대역(100.64.0.0/10, fd7a:115c:a1e0::/48)에서 온 상대를 받는가. 이 서버가 확인된(또는 대표가 hosts 에 직접 적은)
   * Tailscale 주소에서 듣고 있을 때만 참이다. 대역만 같은 다른 망(통신사·공유기)의 상대를 Tailscale 로 여기지 않는다.
   */
  tailnet: boolean;
}

function v4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    n = n * 256 + Number(part);
  }
  return n;
}

function inSubnet(ip: number, base: number, mask: number): boolean {
  return ((ip & mask) >>> 0) === ((base & mask) >>> 0);
}

const LOOPBACK_V4 = { base: v4ToInt("127.0.0.0")!, mask: 0xff000000 };
const TAILSCALE_V4 = { base: v4ToInt("100.64.0.0")!, mask: 0xffc00000 };

/** 듣는 주소 가운데 Tailscale 대역이 있는가. 자동 감지는 확인된 주소만 돌려주고, 나머지는 대표가 hosts 에 직접 적은 주소다. */
export function listensOnTailnet(hosts: string[]): boolean {
  return hosts.some(host => isTailscaleV4(host) || isTailscaleV6(host));
}

/** `hosts` 에 넣은 LAN 주소의 대역을 허용 목록으로 바꾼다. 와일드카드 주소는 대역을 넓히지 않는다. */
export function buildIpRule(hosts: string[]): IpRule {
  const rule: IpRule = { subnets: [], exact: new Set(), tailnet: listensOnTailnet(hosts) };
  const interfaces = Object.values(networkInterfaces()).flat();
  for (const host of hosts) {
    if (host === "0.0.0.0" || host === "::" || host === "localhost") continue;
    const ip = v4ToInt(host);
    if (ip === null) {
      rule.exact.add(host.toLowerCase());
      continue;
    }
    const netmask = interfaces.find((a) => a?.address === host)?.netmask;
    rule.subnets.push({ base: ip, mask: (netmask ? v4ToInt(netmask) : null) ?? 0xffffff00 });
  }
  return rule;
}

export function isIpAllowed(rawIp: string | null | undefined, rule: IpRule): boolean {
  if (!rawIp) return false;
  const ip = rawIp.toLowerCase().replace(/^::ffff:/, "");
  const v4 = v4ToInt(ip);
  if (v4 !== null) {
    if (inSubnet(v4, LOOPBACK_V4.base, LOOPBACK_V4.mask) || (rule.tailnet && inSubnet(v4, TAILSCALE_V4.base, TAILSCALE_V4.mask))) return true;
    return rule.subnets.some((s) => inSubnet(v4, s.base, s.mask));
  }
  return ip === "::1" || (rule.tailnet && isTailscaleV6(ip)) || rule.exact.has(ip);
}

/** QR 교환 본문의 한도. 출시된 앱은 코드와 기기 이름만 보낸다. */
const PAIR_BODY_BYTES = 8 * 1024;
const PAIR_BODY_TIMEOUT_MS = 10_000;
/** 프록시가 대신 전한 요청에 붙는 헤더. 하나라도 있으면 이 Mac 안에서 온 요청으로 보지 않는다(tailscale serve 같은 대리 연결). */
const FORWARDED_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "tailscale-user-login"];
let ownAddresses: { at: number; set: Set<string> } | null = null;
function isOwnAddress(ip: string): boolean {
  const now = Date.now();
  if (!ownAddresses || now - ownAddresses.at >= 5000) {
    ownAddresses = { at: now, set: new Set(Object.values(networkInterfaces()).flat().flatMap(a => a ? [a.address.toLowerCase().replace(/%.*$/, "")] : [])) };
  }
  return ownAddresses.set.has(ip);
}

/**
 * 이 Mac 안에서 온 요청인가. 실제 상대 주소만 본다: loopback 이거나 이 컴퓨터 자신의 주소에서 온 연결이다
 * (hosts 에 loopback 을 빼고 적은 설치는 자기 주소로 자기에게 붙는다). 대리 전달 헤더가 있으면 거부한다.
 */
export function isLocalRequest(rawIp: string | null | undefined, headers: Headers): boolean {
  if (!rawIp || FORWARDED_HEADERS.some(name => headers.has(name))) return false;
  const ip = rawIp.toLowerCase().replace(/^::ffff:/, "").replace(/%.*$/, "");
  const v4 = v4ToInt(ip);
  if (ip === "::1" || (v4 !== null && inSubnet(v4, LOOPBACK_V4.base, LOOPBACK_V4.mask))) return true;
  return isOwnAddress(ip);
}

/** 저장 예외 뒤 rename 여부만 읽는다. loadConfig처럼 누락된 설정을 만들지는 않는다. */
function rotationWasSaved(config: Config, accessCode: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(config.configPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!()) return false;
    const saved = z.object({ accessCode: z.string() }).safeParse(JSON.parse(readFileSync(fd, "utf8")));
    return saved.success && safeEqual(saved.data.accessCode, accessCode);
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function originMatchesHost(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  const host = req.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * DNS 리바인딩 막기. 바깥 도메인을 이 서버 주소로 돌려도 그 이름이 Host 로 오므로 여기서 끊는다.
 * 주소 그대로(IP)·localhost·설정한 hosts·바깥에서 다시 묶을 수 없는 이름(점 없는 이름, .local, Tailscale 의 .ts.net)만 받는다.
 */
export function isHostAllowed(rawHost: string | null, configured: string[]): boolean {
  if (!rawHost) return false;
  const host = rawHost.trim().toLowerCase();
  if (host.startsWith("[")) return /^\[[0-9a-f:.]+\](:\d+)?$/.test(host);
  const name = host.replace(/:\d+$/, "");
  if (!name || name.includes(":")) return false;
  if (v4ToInt(name) !== null || name === "localhost") return true;
  if (!name.includes(".") || name.endsWith(".local") || name.endsWith(".ts.net")) return true;
  return configured.some((h) => h.toLowerCase() === name);
}

/** 0.2.5 리뷰 lang-5: 요청이 한국어가 아닌 언어를 바라는가(Accept-Language 의 첫 언어). URLSession 은 앱 화면 언어로 이 머리글을
 *  붙인다. 머리글이 없거나 비었거나 `*` 이면(명령줄, 옛 클라이언트) 예전처럼 한국어로 본다. 코드마다 영어 문장을 모르는 출시 앱이
 *  받은 문장을 그대로 보일 때 쓴다. */
export function prefersEnglish(req: Request): boolean {
  const first = req.headers.get("accept-language")?.split(",")[0]?.split(";")[0]?.trim().toLowerCase() ?? "";
  return first !== "" && first !== "*" && first.split(/[-_]/)[0] !== "ko";
}

function bearer(req: Request): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1]!.trim() : null;
}

/**
 * bootstrap.herdr 의 고정값. 옛 herdr 실행기는 없고 서버는 herdr 소켓을 열지 않는다.
 * 출시된 앱(0.2.2)이 이 칸을 풀어 읽으므로 같은 모양으로 계속 싣는다.
 */
const HERDR_UNUSED: HerdrInfo = Object.freeze({ installed: false, running: false, version: null, protocol: null, compatible: false, warning: null });

/** Gemini(Antigravity CLI) 줄·로그인을 아는 첫 앱 버전. 이보다 낮다고 머리글로 밝힌 앱에는 계정 목록이 Gemini 줄을 기다리지 않는다. */
const GEMINI_APP_VERSION = "0.2.10";
/** 계정 목록의 refreshing 을 읽고 잠시 뒤 다시 부르는 첫 앱 버전. 버전을 모르거나 이보다 낮으면 예전처럼 새로 읽은 값을 기다려 준다(옛 값에 머물지 않게). */
const ACCOUNTS_REFRESHING_APP_VERSION = "0.3.5";

/** 옛 herdr 실행기 전용이던 주소와 그 자리에 답할 안내. */
const GONE_ROUTES: [method: string, path: string, message: string][] = [
  ["GET", "/api/herdr/agents", "herdr 세션 목록은 없어졌습니다. 서버는 herdr 를 보지 않고, 팀장은 모두 herdr-core 에서 띄웁니다"],
  ["GET", "/api/projects/:id/adopt/preview", "기존 터미널 세션 편입은 없어졌습니다. 팀 화면에서 팀장을 새로 만들거나, 직접 띄운 세션에서 iamceo join 으로 붙이세요"],
  ["POST", "/api/projects/:id/adopt", "기존 터미널 세션 편입은 없어졌습니다. 팀 화면에서 팀장을 새로 만들거나, 직접 띄운 세션에서 iamceo join 으로 붙이세요"],
  ["POST", "/api/members/:id/release", "편입 해제는 없어졌습니다. 이전 실행기의 세션이 남은 팀장은 팀 화면의 '새 세션으로 이어가기'로 옮겨 계속 쓸 수 있습니다. 팀원 목록에서 빼려면 대화에서 그 팀장을 닫아 달라고 하세요"],
  ["POST", "/api/members/:id/reopen-with-tools", "'도구 붙여 다시 열기'는 없어졌습니다. 이전 실행기의 세션은 그 터미널에서 확인하고, 이어서 맡기려면 팀장을 새로 만드세요"],
];

/** 오케스트레이터가 저장한 지금 Gemini 계정 세대(api_recovery_state 의 cli_accounts.gemini.epoch, Orchestrator.cliLoggedIn). 없거나 모양이 다르면 0. */
function geminiAccountEpoch(store: Store): number {
  try {
    const epoch = store.loadApiRecovery<{ gemini?: { epoch?: unknown } }>("cli_accounts")?.gemini?.epoch;
    return typeof epoch === "number" && Number.isInteger(epoch) && epoch > 0 ? epoch : 0;
  } catch { return 0; }
}

/**
 * 0.2.10 AI 계정의 Gemini 줄에 보일 요금제: 떠 있는 Gemini 팀장들의 상태줄 기록(<홈>/context/gemini/<팀장>.json) 가운데 since(ms) 뒤에 쓰인 것의
 * 최신 plan_tier. 지금 Gemini 계정 세대로 띄운(다시 연) 팀장의 기록만 본다: 다른 계정으로 바꾼 뒤에도 턴을 마칠 때까지 옛 세션(옛 계정)으로 도는 팀장의
 * 요금제를 섞지 않는다. 기록에는 계정 메일이 없다(상태줄 래퍼가 옮기지 않는다). 없으면 null.
 */
export function latestGeminiPlan(store: Store, home: string, since: number): string | null {
  let best: { at: number; plan: string } | null = null;
  const epoch = geminiAccountEpoch(store);
  for (const member of store.listAllMembers()) {
    if (member.cli !== "gemini") continue;
    if ((store.getAppliedConfig(member.id)?.account ?? 0) !== epoch) continue;
    const record = readGeminiStatus(home, member.id);
    const at = record ? Date.parse(record.at) : NaN;
    if (!record?.planTier || !Number.isFinite(at) || at <= since) continue;
    if (!best || at > best.at) best = { at, plan: record.planTier };
  }
  return best?.plan ?? null;
}

// ---- 요청 검증 ----
const nonEmpty = z.string().trim().min(1);
const backend = z.enum(["core", "herdr", "headless"]);
// 총괄(chiefCli)·팀장(cli)이 쓸 CLI. gemini 는 Antigravity CLI(agy)다. 로그인(/api/cli-login)이 받는 CLI 는 따로다(CLI_LOGIN_CLIS).
const cliProvider = z.enum(CLI_PROVIDERS);
const permissionMode = z.enum(PERMISSION_MODES);
const effort = z.string().min(1); // Membership comes from the selected model's catalog, including new CLI names.
// 그대로 --model 뒤에 들어간다. '--플래그' 나 공백이 들어오면 안 된다. 별칭(haiku)·전체 이름·[1m] 을 받는다.
const modelName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,127}$/, "모델 이름이 잘못되었습니다");
const listedModel = z.string().trim(); // Membership validation supplies the same 400 reason for every unlisted string.
const codexEffort = effort;
const rankPatch = z.object({ model: listedModel.nullable(), effort: effort.nullable() }).partial().strict();
const codexRankPatch = rankPatch.extend({ effort: codexEffort.nullable().optional() });
// Gemini 직급표. 모델·effort 가 목록에 있는지는 Claude·Codex 와 같이 모델 목록(ModelCatalog.gemini)으로 본다.
const geminiRankPatch = rankPatch;
const handle = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);

// 실행 방식·권한·모델은 전체 설정 하나다. 옛 화면이 보낸 값을 조용히 버리지 않고 거부한다.
const CreateProjectSchema = z.strictObject({
  name: nonEmpty,
  cwd: nonEmpty,
  goal: z.string().optional(),
  startConductor: z.boolean().optional(),
  chiefCli: cliProvider.optional(),
  trustFolder: z.boolean().optional(),
  secretaryCli: cliProvider.optional(),
});
const PatchProjectSchema = z.strictObject({
  name: nonEmpty.optional(),
  cwd: nonEmpty.optional(),
  runnerEnabled: z.boolean().optional(),
  now: z.string().optional(),
  archived: z.boolean().optional(),
});
const AnswerApprovalSchema = z.strictObject({
  fingerprint: z.string().regex(/^[0-9a-f]{8,64}$/),
  option: z.number().int().min(1).max(9),
  note: z.string().max(4000).optional(),
});
const CreateMemberSchema = z.strictObject({ name: nonEmpty, role: z.string().optional(), cli: cliProvider.optional(), modelOverride: modelName.nullable().optional() });
const PatchMemberSchema = z.strictObject({ cli: cliProvider.optional(), modelOverride: listedModel.nullable().optional(), effortOverride: z.union([effort, codexEffort]).nullable().optional() });
const TerminalControlSchema = z.strictObject({
  action: z.enum(["claim", "release", "input", "key"]),
  leaseId: nonEmpty.max(256).optional(),
  text: z.string().min(1).max(131072).optional(),
  key: z.enum(["enter", "up", "down", "esc", "tab", "ctrl+c", "backspace"]).optional(),
}).superRefine((value, ctx) => {
  if (value.action !== "claim" && !value.leaseId) ctx.addIssue({ code: "custom", message: "leaseId가 필요합니다" });
  if (value.action === "input" && !value.text) ctx.addIssue({ code: "custom", message: "text가 필요합니다" });
  if (value.action === "key" && !value.key) ctx.addIssue({ code: "custom", message: "key가 필요합니다" });
});
const StartConductorSchema = z.object({ cli: cliProvider.optional() });
const SendMessageSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  text: z.string(),
  targetMemberId: z.string().nullable().optional(),
  attachmentIds: z.array(z.string()).max(50).optional(),
  contextFileId: z.string().nullable().optional(),
  replyToMessageId: z.string().min(1).max(256).nullable().optional(),
});
const AnswerSchema = z.object({
  expectedVersion: nonEmpty.optional(),
  choice: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  batch: z.boolean().optional(),
  // 사용 한도 카드의 모델 답에 앱이 본 카드의 팀장을 싣는다(AnswerReq.memberIds).
  memberIds: z.array(z.string().min(1).max(200)).max(500).optional(),
  // 0.2.7 묶음 4(D3-4): 결재 답 첨부. 할 일 완료(TodoDoneSchema.fileIds)와 같은 한도.
  fileIds: z.array(z.string().min(1)).max(50).optional(),
  // 0.3.5: 목록 결재의 항목별 답(AnswerReq.items). 항목·선택지 검사는 Store.checkAnswer 가 한다.
  items: z.array(z.object({ id: z.string().min(1).max(10), choice: z.string().nullable().optional(), note: z.string().nullable().optional() })).min(1).max(ITEMS_MAX).optional(),
});
// 0.3.1(R4): 결재 다시 답하기. 계약 머리와 상관없이 늘 엄격하다(모르는 칸 400).
const RetireSchema = z.strictObject({ retired: z.boolean() });
const ProvisionalSchema = z.strictObject({ action: z.enum(["hold", "resume", "start_now"]) });
const ReanswerSchema = z.strictObject({
  expectedVersion: nonEmpty,
  choice: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  fileIds: z.array(z.string().min(1)).max(50).optional(),
});
// 0.3.1(R3): 대표가 앱에서 결정 기록을 더하거나 고친다(supersedes = 대신하기). 본문·까닭은 한 줄 300자(도구 스키마와 같다).
const ruleLine = (max: number, required: boolean) => z.string().trim().superRefine((value, ctx) => {
  if (required && !value) { ctx.addIssue({ code: "custom", message: "비어 있을 수 없습니다" }); return; }
  const problem = oneLineProblem(value, max);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});
const OwnerRuleWriteSchema = z.strictObject({
  text: ruleLine(RULE_TEXT_MAX, true),
  kind: z.enum(["rule", "decision"]).optional(),
  reason: ruleLine(RULE_REASON_MAX, false).optional(),
  supersedes: nonEmpty.max(64).optional(),
});
const TodoDropSchema = z.object({ reason: z.string().max(100_000).optional() });
// outcome(0.2.7 묶음 4): 했음(done)·필요 없음(dropped)·팀장에게 맡김(delegated). 없으면 했음.
const TodoDoneSchema = z.object({ done: z.boolean(), note: z.string().max(100_000).optional(), fileIds: z.array(z.string().min(1)).max(50).optional(), outcome: z.enum(["done", "dropped", "delegated"]).optional() });
const SleepSchema = z.object({ force: z.boolean().optional() });
// 0.3.5: 자동 검사 스위치(운영용). 고친 칸만 보내도 된다.
const checksPatch = z.strictObject({ items: z.enum(CHECK_MODES).optional(), text: z.enum(CHECK_MODES).optional() });
const SettingsSchema = z
  .object({
    backend,
    permissionMode,
    ranks: z.object({ manager: rankPatch, lead: rankPatch, staff: rankPatch }).partial().strict(),
    codexRanks: z.object({ manager: codexRankPatch, lead: codexRankPatch, staff: codexRankPatch }).partial().strict(),
    geminiRanks: z.object({ manager: geminiRankPatch, lead: geminiRankPatch, staff: geminiRankPatch }).partial().strict(),
    maxConcurrentTurns: z.number().int().min(1).max(64),
    compactAtPct: z.number().int().min(1).max(100),
    // 창 크기(토큰)를 모를 때의 값. 1k~10M.
    contextWindowDefault: z.number().int().min(1_000).max(10_000_000),
    contextWindows: z.record(z.string().min(1).max(200), z.number().int().min(1_000).max(10_000_000)),
    maxAwakeWorkers: z.number().int().min(1).max(256),
    notifyMac: z.boolean(),
    macScriptNotifications: z.boolean(),
    // 0 이면 끈다. 화면은 끔·3·6·12·24 를 고르게 한다.
    boardTidyHours: z.number().int().min(0).max(168),
    // 0 이면 끈다. 화면은 끔·12시간·1일·3일·7일을 고르게 한다.
    idleSleepHours: z.number().int().min(0).max(720),
    // 확인은 되돌리지 않는다. 받은 설정을 통째로 돌려보내는 화면이 있어 false 도 받되, 바꾸지는 않는다(acknowledged).
    permissionAcknowledged: z.boolean(),
    // B1: 대표에게 쓰는 글의 언어. 서버 머리말([대표]·[총괄])은 언어와 상관없이 그대로다.
    reportLanguage: z.enum(REPORT_LANGUAGES),
    // 0.2.11: AI 도구 새 판 알림(끄면 새 판 푸시·Mac 알림·앱 띠를 내지 않는다).
    notifyCliUpdates: z.boolean(),
    // 0.3.5: 자동 검사 스위치. 받은 설정을 통째로 돌려보내는 화면이 있어 PUT 도 받는다.
    checks: checksPatch,
    // 0.4.0: 비서가 대표를 부르는 이름. 빈 글자면 처음 값으로 되돌린다. 규칙은 저장할 때 본다(owner_address_invalid).
    ownerAddress: z.string().max(200),
    // 0.4.0: 대표에 대한 기억. false 면 끄고, true 면 저장한 줄을 지운다(처음 값이 켜짐이다).
    ownerMemory: z.boolean(),
    // 0.5.0: 비서 AI 자동 전환. ais 를 비우면 서버가 채운다. on:null 은 거절하지 않고 무시한다(받은 설정을 통째로 돌려보내는 화면).
    secretaryAutoSwitch: z.strictObject({ on: z.boolean().nullable(), ais: z.array(z.enum(["claude", "codex", "gemini"])).max(10).optional() }),
    // 0.5.0: Wi-Fi 가 나쁠 때 껐다 켜기.
    wifiReconnect: z.boolean(),
    // 0.5.0: 웹 일에 쓸 브라우저. 이름의 규칙과 바꿔도 되는 때는 저장할 때 본다(web_browser_name·web_browser_busy·web_browser_no_aside).
    webBrowser: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("own") }), z.strictObject({ kind: z.literal("aside") }), z.strictObject({ kind: z.literal("custom"), name: z.string().max(400) })]),
  })
  .partial()
  .strict();
const AgentToolSchema = z.object({ name: nonEmpty, args: z.record(z.string(), z.unknown()).optional() });
const AskWaitSchema = z.object({ decisionId: nonEmpty, timeoutMs: z.number().int().positive().optional() });
// K(E2): 도구 승인 훅(server/runner/permission-hook.ts)이 올리는 요청. 도구 입력은 훅이 줄여 보내고 서버가 가리고 요약한다.
const optionalText = (max: number) => z.string().max(max).nullable().optional();
const ToolPermissionRequestSchema = z.object({
  toolName: z.string().min(1).max(200),
  toolInput: z.unknown().optional(),
  sessionId: optionalText(128),
  cwd: optionalText(4096),
  permissionMode: optionalText(64),
  agentId: optionalText(128),
  // 0.2.10: Gemini(Antigravity CLI) 도구 훅(runner/gemini-tool-hook.ts)이 더 싣는 선택 칸. 옛 훅은 보내지 않고, 옛 서버는 모르는 칸을 버린다(z.object).
  cli: optionalText(16),
  geminiKind: optionalText(32),
  toolCallId: optionalText(128),
});
const ToolPermissionWaitSchema = z.strictObject({ id: z.string().min(1).max(64) });
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const operationIdSchema = z.uuid();
const FreshSessionSchema = z.strictObject({ operationId: operationIdSchema, expectedSessionGeneration: revision });
const terminalIdentity = { operationId: operationIdSchema, expectedSessionGeneration: revision, claimId: z.string().min(1).max(256) };
const terminalKey = z.enum(["enter", "up", "down", "esc", "tab", "ctrl+c", "backspace"]);
const TerminalControlV2Schema = z.discriminatedUnion("action", [
  z.strictObject({ ...terminalIdentity, action: z.literal("claim"), purpose: z.literal("read").optional() }),
  z.strictObject({ ...terminalIdentity, action: z.literal("release") }),
  z.strictObject({ ...terminalIdentity, action: z.literal("input"), inputSequence: revision, text: z.string().min(1).max(131072) }),
  z.strictObject({ ...terminalIdentity, action: z.literal("key"), inputSequence: revision, key: terminalKey }),
]);
const RecoverySchema = z.discriminatedUnion("action", [
  z.strictObject({ operationId: operationIdSchema, expectedVersion: revision.min(1), action: z.literal("recheck") }),
  z.strictObject({ operationId: operationIdSchema, expectedVersion: revision.min(1), action: z.literal("stop_retry") }),
  z.strictObject({ operationId: operationIdSchema, expectedVersion: revision.min(1), action: z.literal("retry_with_risk"), acceptDuplicateRisk: z.literal(true) }),
]);
const AgentOperationSchema = AgentToolSchema.extend({ operationId: operationIdSchema }).strict();
const ManualInboxSchema = z.strictObject({ timeoutMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional() });
const ManualAckSchema = z.strictObject({ batchId: z.string().min(1).max(256) });
const AnswerV2Schema = AnswerSchema.extend({ expectedVersion: nonEmpty }).strict();
const JoinSchema = z.object({
  project: z.string().optional(),
  cwd: z.string().optional(),
  name: z.string().optional(),
  role: z.string().optional(),
  handle: handle.optional(),
  // --resume 뒤에 그대로 들어가고 복사 명령·기록 경로에도 쓰인다. '--플래그' 나 셸 글자가 들어오면 안 된다.
  sessionId: z.string().regex(SESSION_ID_RE, "세션 ID 는 UUID 여야 합니다").optional(),
});

const ASK_WAIT_MAX_MS = 50_000;

function contractV2(req: Request): boolean {
  const contract = req.headers.get("X-IAMCEO-Contract");
  if (contract !== null && contract !== "1" && contract !== "2") throw new ApiError(400, "쓰기 계약 버전이 잘못되었습니다", "INVALID_CONTRACT");
  return contract === "2";
}

function precondition(req: Request): { expectedRevision: number } {
  const value = req.headers.get("If-Match");
  if (!value || !/^"[0-9]+"$/.test(value) || !Number.isSafeInteger(Number(value.slice(1, -1)))) {
    throw new ApiError(400, "If-Match에 검토한 정수 revision이 필요합니다", "INVALID_REVISION");
  }
  return { expectedRevision: Number(value.slice(1, -1)) };
}

function publicFields<T extends object>(value: T, keys: readonly (keyof T)[]): object {
  return Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
}

function receiptMember(member: Member): object {
  return publicFields({ ...member, lastActiveAt: member.lastActiveAt ?? null }, ["id", "projectId", "handle", "name", "role", "kind", "origin", "wasAdopted", "cli", "backend",
    "modelOverride", "effortOverride", "appliedModel", "appliedEffort", "status", "now", "next", "cwd", "sessionId", "paneId",
    "contextPct", "contextWindow", "contextWindowSource", "subagents", "parallel", "queuedCount", "lastError", "lastActiveAt", "updatedAt", "createdAt",
    "statusObservation", "blockedReason", "blockedCode", "subagentState", "nowAt", "manualActivityAt", "executionState", "lifecycleState", "contextState"]);
}

/** receipt의 내부 request/token 등 임의 필드를 직렬화하지 않는다. */
function operationResponse(receipt: OperationReceipt): Response {
  const { operationId, kind, projectId, memberId, createdAt, updatedAt, status } = receipt;
  const base = { operationId, kind, projectId, memberId, createdAt, updatedAt, status };
  if (receipt.status === "pending") return Response.json(base);
  if (receipt.status !== "applied") return Response.json({ ...base, code: receipt.code, error: receipt.error, ...(receipt.reason ? { reason: receipt.reason } : {}) });
  let result;
  switch (receipt.kind) {
    case "fresh_session": result = { member: receiptMember(receipt.result.member), sessionGeneration: receipt.result.sessionGeneration }; break;
    case "terminal_control": {
      const { memberId, action, claimId, sessionGeneration, inputSequence, leaseId, expiresAt } = receipt.result;
      result = { memberId, action, claimId, sessionGeneration, inputSequence, leaseId, expiresAt }; break;
    }
    case "settings": result = { settings: publicFields(receipt.result.settings, ["backend", "permissionMode", "ranks", "codexRanks", "geminiRanks", "maxConcurrentTurns", "compactAtPct", "contextWindowDefault", "contextWindows", "maxAwakeWorkers", "notifyMac", "macScriptNotifications", "boardTidyHours", "idleSleepHours", "permissionAcknowledged", "reportLanguage", "notifyCliUpdates", "checks", "secretaryAutoSwitch", "wifiReconnect"]), revision: receipt.result.revision }; break;
    case "member_config": result = { member: receiptMember(receipt.result.member), configRevision: receipt.result.configRevision, sessionGeneration: receipt.result.sessionGeneration }; break;
    case "todo_done": result = { todo: publicFields(receipt.result.todo, ["id", "projectId", "memberId", "who", "title", "detail", "done", "doneAt", "createdAt", "outcome", "closeReason", "closedBy"]), revision: receipt.result.revision }; break;
  }
  return Response.json({ ...base, result });
}

async function parseBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "JSON 본문이 필요합니다", "invalid_json");
  }
  return validateBody(raw, schema);
}

const glanceDeviceId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform(value => value.toLowerCase());
const glanceActivityId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
/** 0.3.4: 위젯·실시간 표시의 토큰 등록. 활동의 ID·시작 시각은 activity 에만, 그때는 꼭 있어야 한다. */
const GlancePushSchema = z.strictObject({ deviceId: glanceDeviceId, kind: z.enum(GLANCE_PUSH_KINDS), token: z.string().max(1024).regex(/^(?:[0-9a-f]{2})+$/i),
  environment: z.enum(["sandbox", "production"]), activityId: glanceActivityId.optional(), activityStartedAt: z.number().int().min(1_500_000_000).max(10_000_000_000).optional() })
  .refine(body => (body.kind === "activity") === (body.activityId !== undefined) && (body.kind === "activity") === (body.activityStartedAt !== undefined), { path: ["activityId"], message: "activity 일 때만 activityStartedAt 과 함께 보냅니다" });
const GlancePushRemoveSchema = z.strictObject({ deviceId: glanceDeviceId, kind: z.enum([...GLANCE_PUSH_KINDS, "live"]).optional(), activityId: glanceActivityId.optional() });

function validateBody<S extends z.ZodType>(raw: unknown, schema: S): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ApiError(400, `요청이 잘못되었습니다: ${issue?.path.join(".") || "본문"} ${issue?.message ?? ""}`.trim(), "invalid_body");
}

function parseLimit(url: URL): number | undefined {
  const raw = url.searchParams.get("limit");
  if (raw === null) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new ApiError(400, "limit 값이 잘못되었습니다", "invalid_limit");
  return n;
}

/** 0.2.10 끝난 항목 쪽 받기의 개수(1~200). 없으면 store 의 기본값(50). */
function doneLimit(url: URL): number | undefined {
  const raw = url.searchParams.get("limit");
  if (raw === null) return undefined;
  if (!/^[0-9]{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > DONE_PAGE_MAX) throw new ApiError(400, "조회 개수가 올바르지 않습니다", "invalid_limit");
  return Number(raw);
}

function strictQuery(url: URL, allowed: string[], code: ErrorCode = "invalid_query"): void {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || seen.has(key)) throw new ApiError(400, "조회 조건이 잘못되었습니다", code);
    seen.add(key);
  }
}

function strictLimit(raw: string | null, fallback: number, max: number): number {
  if (raw === null) return fallback;
  if (!/^[0-9]+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new ApiError(400, "대화 조회 조건이 잘못되었습니다", "INVALID_MESSAGE_PAGE_QUERY");
  return Number(raw);
}

function messagePageQuery(url: URL): MessagePageOptions {
  strictQuery(url, ["scope", "memberId", "limit", "cursor"], "INVALID_MESSAGE_PAGE_QUERY");
  const scope = url.searchParams.get("scope") ?? "project";
  const memberId = url.searchParams.get("memberId");
  // 0.3.0: owner(대표 대화)·team(팀 소식). memberId 없이 온다. 옛 서버는 400 이라 새 앱은 capabilities.secretaryMode 를 보고 보낸다.
  const whole = scope === "project" || scope === "owner" || scope === "team";
  if ((!whole && scope !== "member") || (whole && memberId !== null) ||
      (scope === "member" && (!memberId || Buffer.byteLength(memberId) > 256))) {
    throw new ApiError(400, "대화 조회 조건이 잘못되었습니다", "INVALID_MESSAGE_PAGE_QUERY");
  }
  return { scope: scope === "project" || scope === "owner" || scope === "team" ? { kind: scope } : { kind: "member", memberId: memberId! },
    limit: strictLimit(url.searchParams.get("limit"), 200, 500), cursor: url.searchParams.get("cursor") ?? undefined };
}

function expandDir(raw: string): string {
  const path = raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  if (!isAbsolute(path)) throw new ApiError(400, "폴더는 절대 경로여야 합니다", "folder_path_not_absolute");
  const full = resolve(path);
  let isDir = false;
  try {
    isDir = statSync(full).isDirectory();
  } catch {
    // 없는 경로는 아래에서 같은 오류로 처리한다.
  }
  if (!isDir) throw new ApiError(400, `폴더가 없습니다: ${full}`, "folder_missing");
  return full;
}

/** cwd 를 품는 프로젝트 중 가장 깊은 것. 본사(cwd=홈)는 거의 모든 경로를 품으므로 뺀다. */
function projectForCwd(store: Store, cwd: string): string | null {
  let best: { id: string; depth: number } | null = null;
  for (const p of store.listProjects()) {
    if (p.isHq) continue;
    const rel = relative(p.cwd, cwd);
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) continue;
    if (!best || p.cwd.length > best.depth) best = { id: p.id, depth: p.cwd.length };
  }
  return best?.id ?? null;
}

// ---- 라우팅 ----
type Handler = RouteHandler;

/**
 * 오류 응답 몸 `{ error, code, reason? }`. 동작을 가르는 것은 code·reason 이고 error 는 표시용 문장이다(출시된 앱이 읽으므로 이름은 그대로).
 * code 는 필수다: 코드 없이 나가는 오류가 다시 생기지 않게.
 */
function fail(status: number, message: string, code: ErrorCode, reason?: ErrorCode): Response {
  return Response.json({ error: message, code, ...(reason ? { reason } : {}) }, { status });
}

function decodeParams(match: RegExpExecArray): string[] {
  try {
    return match.slice(1).map(decodeURIComponent);
  } catch {
    throw new ApiError(400, "경로가 잘못되었습니다", "invalid_path");
  }
}

function dispatch(routes: Route[], req: Request, url: URL): Response | Promise<Response> {
  let pathMatched = false;
  for (const route of routes) {
    const match = route.pattern.exec(url.pathname);
    if (!match) continue;
    pathMatched = true;
    if (route.method === req.method) return route.handler(req, url, decodeParams(match));
  }
  return pathMatched ? fail(405, "허용되지 않는 메서드입니다", "method_not_allowed") : fail(404, "없는 경로입니다", "route_not_found");
}

/** 다른 기기에서 들어올 주소. 와일드카드로 들으면 실제 인터페이스 주소를 보여 준다. */
function reachableUrls(hosts: string[], port: number): string[] {
  const expanded = hosts.flatMap((h) => {
    if (h !== "0.0.0.0" && h !== "::") return [h];
    return Object.values(networkInterfaces())
      .flat()
      .filter((a) => a && a.family === "IPv4")
      .map((a) => a!.address);
  });
  return [...new Set(expanded)].map((h) => `http://${h.includes(":") ? `[${h}]` : h}:${port}`);
}

/** 아티팩트 원본. 새 자료는 표에 있고, 예전 자료는 첨부로 올라간 .html 이다. */
async function artifactHtml({ config, store }: ServerContext, id: string): Promise<string> {
  const file = store.getFile(id);
  if (!file) throw new ApiError(404, "자료를 찾을 수 없습니다", "file_not_found");
  if (file.kind !== "artifact") throw new ApiError(404, "아티팩트 자료가 아닙니다", "not_artifact");
  const html = store.getFileHtml(id);
  if (html !== null) return html;
  const attachment = file.attachments.find((a) => fileKindOf(a.name, a.mime) === "artifact");
  const path = attachment ? resolveInside(config.uploadsDir, attachment.path) : null;
  if (!path) throw new ApiError(404, "원본을 찾을 수 없습니다", "file_source_missing");
  const source = Bun.file(path);
  if (source.size > MAX_ARTIFACT_BYTES) throw new ApiError(413, "아티팩트가 2MB 를 넘습니다. 첨부로 내려받아 보세요", "artifact_too_large");
  return source.text();
}

/** Wire-only projection: never mutate the cached/persisted full document. */
export function liteFile(file: FileDoc): Omit<FileDoc, "body"> {
  const { body: _body, ...metadata } = file;
  return metadata;
}
export function liteEvent(event: WsEvent): unknown {
  return event.type === "file" ? { ...event, file: liteFile(event.file) } : event;
}
function wantsLite(url: URL): boolean {
  const value = url.searchParams.get("lite");
  if (value !== null && value !== "1" && value !== "0") throw new ApiError(400, "lite 값이 잘못되었습니다", "invalid_lite");
  return value === "1";
}
/** 0.2.10: 창 묶음(ProjectState.window). 없거나 0 이면 예전 묶음이다. */
function wantsWindow(url: URL): boolean {
  const value = url.searchParams.get("window");
  if (value !== null && value !== "1" && value !== "0") throw new ApiError(400, "조회 조건이 잘못되었습니다", "invalid_query");
  return value === "1";
}
/**
 * 0.2.10 창 묶음 소켓(`/ws?v=2&lite=1&window=1`)의 work 사건: 업무 목록을 창 묶음과 같은 규칙으로 줄인다(끝나지 않은 칸 전부 +
 * 완료 칸은 최근 끝낸 순서로 STATE_WINDOW_DONE 개, 24시간 안에 끝낸 것이 더 많으면 그것 전부). 순서는 받은 그대로(sort_order).
 * Store 의 workWindow 와 같은 정렬(끝낸 시각 내림차순, 같으면 id 내림차순)을 메모리에서 한다.
 */
export function windowWorkEvent(event: Extract<WsEvent, { type: "work" }>, now = Date.now()): Extract<WsEvent, { type: "work" }> & { doneWork: number } {
  const key = (item: WorkItem) => item.doneAt ?? item.updatedAt ?? item.createdAt;
  const done = event.work.filter(item => item.sec === "done")
    .sort((a, b) => key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const cutoff = new Date(now - STATE_WINDOW_RECENT_MS).toISOString();
  const limit = Math.max(STATE_WINDOW_DONE, done.filter(item => key(item) >= cutoff).length);
  const kept = new Set(done.slice(0, limit).map(item => item.id));
  return { ...event, work: event.work.filter(item => item.sec !== "done" || kept.has(item.id)), doneWork: done.length };
}

/** 권한 방식 확인은 true 로만 바뀐다. 통째로 돌아온 설정의 false 는 '바꾸지 않음'으로 읽는다. */
function acknowledged<T extends { permissionAcknowledged?: boolean }>(body: T): T {
  if (body.permissionAcknowledged === true) return body;
  const { permissionAcknowledged: _unchanged, ...rest } = body;
  return rest as T;
}

/** 실행 엔진 상태. 엔진이 없는 실행 방식이나 구형 조립에서는 싣지 않는다. */
function engineField(orch: OrchestratorApi): { engine?: EngineStatus } {
  const engine = orch.engineStatus?.() ?? null;
  return engine ? { engine } : {};
}

/** 0.2.11: 설치된 CLI 마다의 지금 판·최신 판·업데이트 진행. 서비스가 없거나 아무것도 모르면 싣지 않는다. 기다리지 않는다. */
function cliUpdatesField(ctx: ServerContext): { cliUpdates?: CliUpdateInfo[] } {
  try {
    const infos = ctx.cliUpdates?.list();
    return infos?.length ? { cliUpdates: infos } : {};
  } catch { return {}; }
}

/** D9: 마지막으로 읽은 CLI 버전. 아직 못 읽었으면 싣지 않는다. 기다리지 않는다(낡았으면 뒤에서 다시 읽는다). */
function cliVersionsField(ctx: ServerContext): { cliVersions?: CliVersionInfo[] } {
  try {
    const infos = ctx.cliVersions?.snapshot();
    return infos ? { cliVersions: infos } : {};
  } catch { return {}; }
}

/** Tailscale 상태. 그 주소를 연 적이 없거나 주소를 직접 정한 설치에서는 싣지 않는다. */
type TailnetField = () => { tailnet?: TailnetStatus };

/** G: 요청의 자격(공용 접속 코드·기기 열쇠)이 지금도 통하는가. 기다리는 사이 코드가 바뀌었거나 그 기기를 끊었으면 거짓. */
type StillAuthorized = (req: Request) => boolean;
/** G: 인증을 통과한 요청의 자격. 인증 전 요청이면 null. */
type PrincipalOf = (req: Request) => Principal | null;

/** N(C8): 연결 QR 주소의 맨 앞에 실을 HTTPS 주소. 대표가 켜고 지금 확인될 때만. */
type PairHttpsUrl = () => Promise<string | null>;

/** '메인 컴퓨터' 상태. 서버 시작 시각은 이 프로세스가 뜬 때(한 번만 센다). 계정은 서버가 이미 읽어 둔 것만(새로 읽지 않는다). */
function serverHostStatus(ctx: ServerContext): HostStatusReader {
  const { config, store } = ctx;
  const processStartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  return new HostStatusReader({
    ...defaultHostStatusDeps(
      () => { const size = readSizeVitals(config.dbPath); return { version: VERSION, startedAt: processStartedAt, rssMb: size.rssMb, dbMb: size.dbMb }; },
      () => readUsageLimits(store.db),
      () => readLimitWindows(store.db),
      () => ctx.cliLogins?.knownAccounts() ?? []),
    ...ctx.hostStatus,
  });
}
/** 재는 값은 하나를 같이 쓴다: 홈의 카드·위젯·실시간 표시가 겹쳐 불러도 명령은 3초에 한 번이다. */
interface GlanceServices { host: HostStatusReader; reader: GlanceReader; pusher: GlancePusher | null }

function apiRoutes(ctx: ServerContext, urls: () => string[], pairing: Pairing, monitor: LoopMonitor, tailnetField: TailnetField, stillAuthorized: StillAuthorized, principalOf: PrincipalOf, glance: GlanceServices, programs: ProgramServices, videoUploads: VideoUploads, pairHttpsUrl: PairHttpsUrl = async () => null, refreshHosts: () => void = () => {}): Route[] {
  const { config, store, orch, bus } = ctx;
  /** 0.4.0: 모든 프로젝트가 비서와 일하는 서버인가. */
  const secretaryAlways = (): boolean => orch.secretaryAlways ?? SECRETARY_ALWAYS;
  const models = new ModelCatalogReader(config);
  const folders = new Folders(ctx.folderHome);
  const github = new GitHub(folders, { ...process.env }, 600_000, { stateHome: config.home, freeBytes: ctx.githubFreeBytes });
  orch.github?.connect?.onConnected(() => github.forget());
  const legacyProjectPatches = new Set<string>();
  let syncGeneration = "";
  const syncCache = new Map<string, string>();
  const syncPartsCache = new Map<string, SyncPartsBuild>();
  const notices = (id: string) => monitor.run("delivery:notices", () => ctx.delivery!.notices(id));
  // 스냅샷의 전달 알림은 선택 장식이다. 전달 행 하나가 어긋났다고 대화·결재까지 못 읽게 두지 않는다.
  // 전용 조회(/delivery-notices)는 오류를 그대로 돌려줘 문제를 숨기지 않는다.
  const noticeFailureLoggedAt = new Map<string, number>();
  const snapshotNotices = (id: string): { deliveryNotices?: ReturnType<typeof notices> } => {
    if (!ctx.delivery) return {};
    try { return { deliveryNotices: notices(id) }; }
    catch (error) {
      // 스냅샷은 이벤트마다 다시 만든다. 같은 원인을 프로젝트당 1분에 한 줄만 남긴다.
      const at = Date.now();
      if (at - (noticeFailureLoggedAt.get(id) ?? -Infinity) >= 60_000) {
        noticeFailureLoggedAt.set(id, at);
        console.error(`전달 알림 계산 실패(${id}): ${error instanceof ApiError ? `${error.status} ${error.message}` : error instanceof Error ? error.name : "unknown"}`);
      }
      return {};
    }
  };
  // 재전송이 앞 요청의 orch 처리가 끝나기 전에 와도 두 번 전달되지 않게 한다.
  const inFlight = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const running = inFlight.get(key);
    if (running) return running as Promise<T>;
    const started = run().finally(() => inFlight.delete(key));
    inFlight.set(key, started);
    return started;
  };

  // 0.2.8: AI 계정 로그인. 로그인 서비스의 거절은 같은 코드의 ApiError 로 바꾼다.
  const requireLogins = (): CliLogins => {
    if (!ctx.cliLogins) throw new ApiError(501, "AI 계정 로그인을 지원하지 않습니다", "not_found");
    return ctx.cliLogins;
  };
  // 0.2.11: CLI 새 판·원클릭 업데이트.
  const requireUpdates = (): CliUpdateSource => {
    if (!ctx.cliUpdates) throw new ApiError(501, "CLI 업데이트를 지원하지 않습니다", "not_found");
    return ctx.cliUpdates;
  };
  const updateCli = (value: string): CliProvider => {
    if (!(CLI_PROVIDERS as readonly string[]).includes(value)) throw new ApiError(404, ERROR_CODES.cli_update_unknown_cli.ko, "cli_update_unknown_cli");
    return value as CliProvider;
  };
  const loginResponse = async (run: () => Promise<CliLogin>): Promise<Response> => {
    try { return Response.json(await run(), { headers: { "Cache-Control": "no-store" } }); }
    catch (e) { if (e instanceof CliLoginError) throw new ApiError(e.status, e.message, e.code); throw e; }
  };
  const route = (method: string, path: string, handler: Handler): Route => ({
    method,
    pattern: new RegExp(`^${path.replace(/:[a-z]+/g, "([^/]+)")}$`),
    handler: (req, url, params) => monitor.runAsync(`${method} ${path}`, async () => handler(req, url, params)),
  });

  /** 연결되어 있지 않으면 409. 화면도 입력을 막지만 다른 기기·늦게 온 요청이 있다. */
  const requireReachable = async (projectId: string, targetId: string | null): Promise<void> => {
    await (orch.refreshHealth ?? orch.refreshConnection)?.call(orch);
    store.requireReachable(projectId, targetId ? store.getMember(targetId) : null);
  };

  const memberAction = (run: (id: string) => Promise<Member | void>): Handler => {
    return async (_req, _url, [id]) => {
      store.requireMember(id!);
      await run(id!);
      return Response.json(store.getMember(id!) ?? { ok: true });
    };
  };
  const activeProject = (id: string): void => {
    if (store.requireProject(id).archived) throw new ApiError(404, "프로젝트를 찾을 수 없습니다", "project_not_found");
  };
  const kit: RouteKit = { store, route, parseBody, strictQuery, activeProject };
  const archivedProject = (id: string): void => {
    if (!store.requireProject(id).archived) throw new ApiError(404, "프로젝트를 찾을 수 없습니다", "project_not_found");
  };
  /** 비서 모드·작업본·보관을 바꾸면 '프로그램 켜기'를 쓰는 프로젝트가 있는지가 달라진다: 미리 보기 문을 다시 맞춘다. 바꾸다 실패해도 맞춘다. */
  const thenPreview = async <T>(change: Promise<T>): Promise<T> => { try { return await change; } finally { void programs.sync(); } };
  const fileSearch = (archived: boolean): Handler => (req, url, [id]) => {
    contractV2(req);
    strictQuery(url, ["q", "limit"], "INVALID_FILE_SEARCH_QUERY");
    const query = url.searchParams.get("q"), limit = url.searchParams.get("limit");
    if (query === null || (limit !== null && (!/^[0-9]+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200))) {
      throw new ApiError(400, "자료 검색 조건이 잘못되었습니다", "INVALID_FILE_SEARCH_QUERY");
    }
    return Response.json(store.searchFiles(id!, query, limit === null ? 50 : Number(limit), archived), { headers: { "Cache-Control": "no-store" } });
  };
  const messages: Handler = (_req, url, [id]) => {
    if (url.searchParams.has("around")) {
      strictQuery(url, ["around", "limit"], "INVALID_MESSAGE_PAGE_QUERY");
      const around = url.searchParams.get("around")!;
      if (!around || Buffer.byteLength(around) > 256) throw new ApiError(400, "대화 조회 조건이 잘못되었습니다", "INVALID_MESSAGE_PAGE_QUERY");
      return Response.json(store.listMessagesAround(id!, around, strictLimit(url.searchParams.get("limit"), 41, 100)));
    }
    return Response.json(store.listMessages(id!, { before: url.searchParams.get("before") ?? undefined, limit: parseLimit(url) }));
  };

  return [
    route("GET", "/api/projects/:id/files/search", fileSearch(false)),
    route("GET", "/api/projects/:id/archive/files/search", fileSearch(true)),
    route("GET", "/api/projects/:id/local-file", (_req, url, [id]) => {
      // member(0.2.13, 선택): 그 링크가 든 글을 쓴 팀장. 상대 경로를 그 팀장의 cwd 에서 먼저 찾는다(local-files.ts localFileRoots).
      const file = readLocalFile(store, id!, url.searchParams.get("path") ?? "", ctx.folderHome, configuredSecretRoots(config, process.env, ctx.folderHome), undefined, url.searchParams.get("member") ?? undefined);
      const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": `sandbox allow-scripts; ${ARTIFACT_CSP}`, "Referrer-Policy": "no-referrer" };
      if (file.info.kind === "html" && url.searchParams.get("render") === "1") return new Response(buildArtifactSrcdoc(file.info.content ?? "", { title: file.info.name }), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
      if (file.bytes) return new Response(new Uint8Array(file.bytes), { headers: { ...headers, "Content-Type": file.info.mime,
        "X-Local-File-Metadata": Buffer.from(JSON.stringify(file.info)).toString("base64") } });
      return Response.json(file.info, { headers });
    }),
    route("POST", "/api/projects/:id/files/from-path", async (req, _url, [id]) => {
      activeProject(id!);
      const body = await parseBody(req, z.strictObject({ path: z.string().min(1), title: z.string().trim().min(1).max(500).optional() }));
      const local = readLocalFile(store, id!, body.path, ctx.folderHome, configuredSecretRoots(config, process.env, ctx.folderHome));
      return Response.json(await once(`local-file:${id}:${local.info.path}`, async () => {
        activeProject(id!);
        const existing = store.listFiles(id!).find(file => file.path === local.info.path);
        let publication: FilePublication | undefined;
        try {
          const attachments: SavedFile[] = [];
          const detectedKind = fileKindOf(local.info.name, local.info.mime);
          if (!["text", "html", "csv"].includes(local.info.kind) || detectedKind === "image") {
            if (local.info.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "파일은 50MB 까지 올릴 수 있습니다", "file_too_large");
            const input = prepareImport(local.info.path);
            checkLocalImportPath(input.source, ctx.folderHome, configuredSecretRoots(config, process.env, ctx.folderHome));
            // stagePath must copy the inode/contents that passed our security and size checks.
            Object.assign(input, local.identity, { size: local.info.size });
            publication = new FilePublication(config.uploadsDir);
            attachments.push(await publication.stagePath(input));
            publication.publish();
          }
          const kind = local.info.kind === "text" && detectedKind === "file" ? "code" : detectedKind;
          const bodyText = kind === "artifact" || attachments.length ? "" : local.info.content ?? "";
          const html = kind === "artifact" ? local.info.content ?? null : null;
          const sameBytes = async () => {
            // 그림 파일이 깨진 옛 자료는 '같은 자료'로 치지 않는다: 원본에서 새로 올릴 수 있어야 한다.
            const storedHtml = () => { try { return store.getFileHtml(existing!.id); } catch (error) { if (error instanceof ApiError && error.code === "artifact_picture_missing") return undefined; throw error; } };
            if (!existing || existing.kind !== kind || existing.body !== bodyText || storedHtml() !== html || existing.attachments.length !== attachments.length) return false;
            for (let i = 0; i < attachments.length; i++) {
              const oldPath = resolveInside(config.uploadsDir, existing.attachments[i]!.path);
              const newPath = resolveInside(config.uploadsDir, attachments[i]!.path);
              if (!oldPath || !newPath || !await Bun.file(oldPath).exists()) return false;
              const oldHash = createHash("sha256").update(new Uint8Array(await Bun.file(oldPath).arrayBuffer())).digest("hex");
              if (oldHash !== createHash("sha256").update(new Uint8Array(await Bun.file(newPath).arrayBuffer())).digest("hex")) return false;
            }
            return true;
          };
          if (await sameBytes()) {
            publication?.fail(createStorageReferences(store, join(config.home, "inbox")));
            return { ...existing!, reused: true };
          }
          const file = store.transaction(() => {
            activeProject(id!);
            return store.createFile({ projectId: id!, title: body.title ?? local.info.name, who: "대표", path: local.info.path,
              body: bodyText, kind, html,
              attachments: attachments.map(saved => store.createAttachment(saved)) });
          });
          publication?.complete();
          return { ...file, reused: false };
        } catch (error) {
          try { publication?.fail(createStorageReferences(store, join(config.home, "inbox"))); } catch { /* Retain uncertain publication. */ }
          throw error;
        }
      }));
    }),
    route("GET", "/api/folders", async (_req, url) => Response.json(await folders.list(url.searchParams.get("path") ?? undefined))),
    route("POST", "/api/folders", async req => {
      const { parent, name } = await parseBody(req, z.strictObject({ parent: z.string(), name: z.string() }));
      return Response.json(await folders.create(parent, name));
    }),
    route("GET", "/api/github/repos", async (_req, url) => Response.json(await github.repos(url.searchParams.get("query") ?? ""))),
    route("POST", "/api/github/clone", async req => Response.json(await github.clone(await parseBody(req, z.strictObject({ repo: z.string(), parent: z.string(), name: z.string().optional() }))), { status: 202 })),
    route("GET", "/api/github/clone/:id", (_req, _url, [id]) => Response.json(github.job(id!))),
    route("GET", "/api/operations/:id", async (_req, url, [id]) => {
      strictQuery(url, []);
      if (!operationIdSchema.safeParse(id).success) throw new ApiError(400, "operationId가 잘못되었습니다", "invalid_operation_id");
      if (!orch.operation) throw new ApiError(501, "작업 결과 조회를 지원하지 않습니다", "operation_lookup_unsupported");
      const receipt = await orch.operation(id!);
      if (receipt.projectId !== null) store.requireProject(receipt.projectId);
      if (receipt.memberId !== null && store.requireMember(receipt.memberId).projectId !== receipt.projectId) throw new ApiError(404, "작업을 찾을 수 없습니다", "operation_not_found");
      return operationResponse(receipt);
    }),
    route("GET", "/api/members/:id/delivery-notices", (_req, url, [id]) => {
      activeProject(store.requireMember(id!).projectId);
      strictQuery(url, ["limit", "before"]);
      const rawLimit = url.searchParams.get("limit");
      if (rawLimit !== null && (!/^[0-9]+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100)) throw new ApiError(400, "조회 개수가 올바르지 않습니다", "invalid_limit");
      const before = url.searchParams.get("before");
      if (before !== null && (!before || before.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(before))) throw new ApiError(400, "전달 조회 위치가 올바르지 않습니다", "invalid_delivery_cursor");
      if (!ctx.delivery) throw new ApiError(501, "전달 조회를 지원하지 않습니다", "delivery_lookup_unsupported");
      return Response.json(monitor.run("delivery:memberNotices", () => ctx.delivery!.memberNotices(id!, { limit: rawLimit === null ? 50 : Number(rawLimit), before: before ?? undefined })));
    }),
    route("GET", "/api/projects/:id/delivery-notices", (_req, url, [id]) => {
      strictQuery(url, []);
      if (!ctx.delivery) throw new ApiError(501, "전달 조회를 지원하지 않습니다", "delivery_lookup_unsupported");
      return Response.json(notices(id!));
    }),
    // 0.4.0(S1): 이미 쓴 대표 글을 '멈추고 지금 보내기'. 몸은 없다. 같은 글로 여러 번 눌러도 한 번만 멈춘다.
    route("POST", "/api/messages/:id/interrupt", async (_req, url, [id]) => {
      strictQuery(url, []);
      if (!orch.interruptForMessage) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      return Response.json(await orch.interruptForMessage(id!));
    }),
    route("POST", "/api/messages/:id/recovery", async (req, url, [id]) => {
      contractV2(req);
      strictQuery(url, []);
      const body = await parseBody(req, z.strictObject({ operationId: operationIdSchema, expectedVersion: revision,
        action: z.enum(["send_to_conductor", "dismiss"]) }));
      if (!ctx.delivery) throw new ApiError(501, "메시지 정리를 지원하지 않습니다", "message_cleanup_unsupported");
      const result = ctx.delivery.recoverUnassignedMessage(id!, body);
      return Response.json(result, { status: result.outcome === "dismissed" ? 200 : 202 });
    }),
    route("POST", "/api/deliveries/:id/recovery", async (req, url, [id]) => {
      activeProject(store.requireDelivery(id!).projectId);
      strictQuery(url, []);
      const body = await parseBody(req, RecoverySchema);
      const result = orch.recoverDelivery ? await orch.recoverDelivery(id!, body) : ctx.delivery ? await ctx.delivery.recover(id!, body) : null;
      if (!result) throw new ApiError(501, "전달 복구를 지원하지 않습니다", "delivery_recovery_unsupported");
      return Response.json(result, { status: result.outcome === "stopped" ? 200 : 202 });
    }),
    route("GET", "/api/capabilities", (req, url) => {
      strictQuery(url, []);
      const body: ServerCapabilities = { contractVersion: 2, capabilities: {
        paging: true, archive: true, realtime: true, delivery: !!ctx.delivery, push: !!ctx.push,
        // 네이티브는 이 값으로 엄격 쓰기를 켠다. 결과 조회와 모든 쓰기 포트가 있어야 한다.
        operations: (["operation", "updateSettingsV2", "patchMemberConfigV2", "setTodoDoneV2", "freshMemberSessionV2", "terminalControlV2"] as const)
          .every(port => port in orch && !!orch[port]),
        // 0.2.7 묶음 4: 결재 답 첨부·할 일 닫기 결과를 받는다(새 앱은 이 값이 있을 때만 그 단추를 보인다).
        revisions: true,
        // 0.2.10: 창 묶음(window=1, 끝난 항목 쪽 받기, 창 묶음 소켓)과 보관 상태 lite. 새 앱은 이 값이 있을 때만 보낸다(옛 서버는 400).
        windowedState: true,
        archiveLite: true,
        // 0.3.0: 비서 모드(PUT /api/projects/:id/secretary, Project.secretary, Message.channel, 쪽 읽기 scope=owner·team).
        secretaryMode: true,
        // 0.3.0: '메인 컴퓨터' 상태(GET /api/host). 새 앱은 이 값이 있을 때만 홈에 그 카드를 그린다(옛 서버는 404).
        hostStatus: true,
        // 0.3.0: 팀장별 작업본(PUT·GET /api/projects/:id/worktrees, Project.worktrees, Member.worktree, …/worktrees/:wid/archive).
        worktrees: true,
        // 0.4.0: 설정 없이 늘 나눈다(PUT 은 pmMayMerge 만 듣는다. Project.worktreesOff 가 안 되는 까닭).
        worktreesAlways: true,
        // 0.3.1: 결정 기록 쓰기·지난 기록(R3: POST·?history=1·mode), 결재 다시 답하기(R4: POST /api/decisions/:id/reanswer·reanswerableUntil),
        // 비서 대화 칸의 새 칸(R1·R2·R5: reply.doing·readAt·replyId·slow, Message.choices·replyTo·memory, 요청 카드). 새 앱은 이 값이 있을 때만 그 단추·칸을 쓴다.
        decisionRecord: true,
        decisionReanswer: true,
        secretaryChat: true,
        // 0.3.4: 프로젝트마다 비서의 모습 고르기(PUT /api/projects/:id/secretary/character).
        secretaryCharacters: true,
        // 0.4.0: 모든 프로젝트가 비서와 일한다. 새 앱은 이 값이 참이면 비서를 켜고 끄는 스위치를 보이지 않는다.
        secretaryAlways: secretaryAlways(),
        // 0.5.0: 비서 AI 자동 전환(Settings.secretaryAutoSwitch, Project.secretary.aiSwitch, POST …/secretary/ai-switch, Message.secretaryAi).
        secretaryAutoSwitch: !!orch.pressSecretaryAiSwitch,
        // 0.3.4: 위젯이 읽는 한 묶음(GET /api/glance)과, 이 Mac 의 APNs 키로 위젯·실시간 표시를 갱신할 수 있는가(PUT /api/glance/push).
        glance: true,
        glancePush: glance.pusher?.available() ?? false,
        // 0.3.5: 요청의 항목 목록(GET /api/projects/:id/requests/:requestId/items)과 요청·결재의 새 칸. 항목 표를 만들지 못한 서버는 false.
        requestItems: checksBook(store).available(),
        // 0.5.0: 요청 하나의 과정(GET /api/projects/:id/requests/:requestId/steps). 요청 표가 없는 서버는 false.
        requestSteps: secretaryBook(store).available(),
        // 0.3.5: 상태 동기화에서 바뀐 칸만 받기(머리글 X-IAMCEO-Sync-Parts, sync-parts.ts).
        syncParts: true,
        // 0.4.0: 터미널의 지난 내용 보기 연결(…/terminal/stream?mode=control&size=core&purpose=read). 옛 서버는 모르는 조회 이름을 400 으로 거절한다.
        terminalReading: true,
        // 0.4.0: 알림에 보일 비서 글의 앞부분(GET /api/messages/:id/preview, 푸시를 쓰면 PUT·DELETE /api/push/devices/:id/preview).
        noticePreview: true,
        // 0.4.0: 새 기능 열 가지. 그 기능이 실제로 될 때 project-flow.ts 의 V040_READY 에서 연다.
        ...v040Capabilities(store.db),
        ...programs.capability(),
        // 0.4.0: 대화창에서 사이트 로그인. 끄지 않았을 때(IAMCEO_SITE_LOGIN=0). 브라우저를 아직 받지 않았어도 켠다.
        // 0.5.0 이 아닌 앱에는 끈 것으로 답한다: 그 앱의 로그인 화면은 지금 서버와 맞지 않는다(explain-compat.ts).
        ...(appKnows(req.headers).login ? orch.siteLogins?.capability?.() : undefined) ?? { siteLogin: false, siteLoginView: false, webBrowserChoice: false },
        // 0.5.0: 앱에서 GitHub 계정 연결. 카드와 같은 판의 앱부터 켠다.
        githubConnect: appKnows(req.headers).login && !!orch.github,
        // 큰 영상을 조각으로 받는다(POST /api/uploads/video, Attachment.scenes).
        videoUploads: true,
        // 0.5.1: 막힌 요청에서 바로 열 카드(OwnerRequest.unblock).
        requestUnblock: true,
        requestHolds: true,
        // 0.5.1: 대화의 글 하나를 골라 답장한다(SendMessageReq.replyToMessageId, Message.quote).
        messageReplies: hasMessageQuotes(store.db),
      } };
      return Response.json(body);
    }),
    route("GET", "/api/models", (_req, url) => {
      strictQuery(url, []);
      return Response.json(models.read());
    }),
    // ---- 0.2.8: AI 계정 로그인. 새 경로라 옛 앱은 부르지 않고, 옛 서버는 404 를 준다(앱은 그 묶음을 숨긴다) ----
    // 0.2.10: Gemini(Antigravity CLI)의 줄·로그인은 새 칸 allAccounts·allLogins 에만 싣는다(agy 가 깔려 있거나 Gemini 로그인이 남아 있을 때만).
    // 옛 칸(accounts·logins)은 claude·codex 그대로다: 출시 앱(0.2.8·0.2.9)은 모르는 CLI 의 줄을 'Claude Code' 로 그린다.
    // 옛 칸은 Gemini 줄 읽기(`agy models`, 느리면 15초)를 기다리지 않는다(CliLogins.geminiRow). 버전 머리글로 Gemini 를 모르는 출시 앱(0.2.10 아래)이면
    // 기다리지 않고 마지막으로 읽은 값만 싣는다(그 앱은 새 칸을 읽지 않는다. 읽은 적이 없으면 새 칸 없이 0.2.9 와 같은 모양). 그 밖(새 앱·버전을 모르는 요청)은
    // 처음 한 번만 끝까지 기다리고, 그 뒤로는 다시 읽기를 2초까지만 기다린 뒤 마지막 값을 싣는다.
    // 0.3.5: refreshing 을 아는 앱(0.3.5 부터)이면, 새로 고침(refresh=1)이 아닐 때 Claude·Codex 줄까지 0.5초까지만 기다리고 마지막 값을 싣는다. 뒤에서 아직 읽는 중이면 refreshing 을 함께 싣는다.
    route("GET", "/api/cli-accounts", async (req, url) => {
      strictQuery(url, ["refresh"]);
      const logins = requireLogins();
      const force = url.searchParams.get("refresh") === "1";
      const client = readAppClient(req.headers), quick = appVersionAtLeast(client, ACCOUNTS_REFRESHING_APP_VERSION) === true;
      const geminiMode = appVersionAtLeast(client, GEMINI_APP_VERSION) === false ? "cached" : "wait";
      const [accounts, gemini] = await Promise.all([logins.accounts(force, quick), logins.geminiRow(force, geminiMode, quick)]);
      const all = logins.list();
      const body: CliAccountsResponse = { accounts, logins: all.filter(login => isLegacyLoginCli(login.cli)), ...(gemini ? { allAccounts: [...accounts, gemini], allLogins: all } : {}), ...(quick && logins.refreshing() ? { refreshing: true as const } : {}) };
      return Response.json(body, { headers: { "Cache-Control": "no-store" } });
    }),
    route("POST", "/api/cli-login", async (req, url) => {
      strictQuery(url, []);
      const body = await parseBody(req, z.strictObject({ cli: z.enum(CLI_LOGIN_CLIS as unknown as ["claude", "codex", "gemini"]), restart: z.boolean().optional() }));
      return loginResponse(() => requireLogins().start(body.cli, body.restart === true));
    }),
    route("GET", "/api/cli-login/:id", (_req, url, [id]) => {
      strictQuery(url, []);
      return loginResponse(async () => requireLogins().get(id!));
    }),
    route("POST", "/api/cli-login/:id/code", async (req, url, [id]) => {
      strictQuery(url, []);
      const body = await parseBody(req, z.strictObject({ code: z.string().min(1).max(4096) }));
      return loginResponse(() => requireLogins().submitCode(id!, body.code));
    }),
    route("DELETE", "/api/cli-login/:id", (_req, url, [id]) => {
      strictQuery(url, []);
      return loginResponse(() => requireLogins().cancel(id!));
    }),
    // ---- 0.2.11: AI 도구(CLI) 새 판과 원클릭 업데이트. 새 경로라 옛 앱은 부르지 않고, 옛 서버는 404 를 준다(앱은 그 묶음을 숨긴다) ----
    route("GET", "/api/cli-updates", async (_req, url) => {
      strictQuery(url, ["refresh"]);
      const updates = requireUpdates();
      const refresh = url.searchParams.get("refresh");
      if (refresh !== null && refresh !== "1" && refresh !== "0") throw new ApiError(400, "조회 조건이 잘못되었습니다", "invalid_query");
      // 앱의 '다시 확인': 최신 판을 다시 읽는다(같은 출처는 1분에 한 번까지, 한 주소에 10초 제한).
      const body: CliUpdatesResponse = { updates: refresh === "1" ? await updates.check(true) : updates.list() };
      return Response.json(body, { headers: { "Cache-Control": "no-store" } });
    }),
    route("GET", "/api/cli-updates/:cli", (_req, url, [cli]) => {
      strictQuery(url, []);
      return Response.json(requireUpdates().info(updateCli(cli!)), { headers: { "Cache-Control": "no-store" } });
    }),
    route("POST", "/api/cli-updates/:cli", async (req, url, [cli]) => {
      strictQuery(url, []);
      const provider = updateCli(cli!);
      const body = req.body === null ? {} : await parseBody(req, z.strictObject({ to: z.string().refine(isCliVersion).optional() }));
      try { return Response.json(requireUpdates().update(provider, body.to), { status: 202, headers: { "Cache-Control": "no-store" } }); }
      catch (e) { if (e instanceof CliUpdateError) throw new ApiError(e.status, e.message, e.code); throw e; }
    }),
    // T(F6): 팀장·프로젝트·날짜별 사용량(CLI 가 보고한 값 그대로). 새 경로라 옛 앱은 부르지 않고, 옛 서버는 404 를 준다(앱은 그 묶음을 숨긴다).
    route("GET", "/api/usage", (_req, url) => {
      strictQuery(url, ["days", "projectId"]);
      const rawDays = url.searchParams.get("days");
      if (rawDays !== null && (!/^[0-9]{1,3}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > USAGE_MAX_DAYS)) throw new ApiError(400, `조회 기간은 1~${USAGE_MAX_DAYS}일입니다`, "invalid_query");
      const projectId = url.searchParams.get("projectId");
      if (projectId !== null) store.requireProject(projectId);
      // 열 때 한 번 모은다(5초 안에 다시 모으지는 않는다). 모으다 실패해도 이미 모은 것은 보인다.
      try { ctx.usage?.refresh(); } catch { /* 다음 정기 모으기 때 다시 한다 */ }
      orch.refreshGeminiLimits?.();
      return Response.json(usageReport(store.db, { days: rawDays === null ? 7 : Number(rawDays), projectId }), { headers: { "Cache-Control": "no-store" } });
    }),
    // 0.3.0: '메인 컴퓨터' 상태 카드(server/host-status.ts). 새 경로라 출시 앱은 부르지 않고, 옛 서버는 404(앱은 capabilities.hostStatus 를 보고 카드를 숨긴다).
    // 읽기만 한다. 3초 안의 요청은 같은 값을 받고, 외부 명령이 실패하면 그 칸만 null 이다.
    route("GET", "/api/host", async (_req, url) => {
      strictQuery(url, []);
      orch.refreshGeminiLimits?.();
      return Response.json(await glance.host.read(), { headers: { "Cache-Control": "no-store" } });
    }),
    // ---- 0.3.4: 위젯과 잠금화면 실시간 표시(shared/glance.ts). 새 경로라 출시 앱은 부르지 않고, 옛 서버는 404 ----
    route("GET", "/api/glance", async (_req, url) => {
      strictQuery(url, []);
      return Response.json(await glance.reader.read(), { headers: { "Cache-Control": "no-store" } });
    }),
    route("PUT", "/api/glance/push", async (req, url) => {
      strictQuery(url, []);
      const body = await parseBody(req, GlancePushSchema);
      // 본문을 기다리는 사이 끊긴 기기의 토큰을 남기지 않는다.
      if (!stillAuthorized(req)) throw new ApiError(401, ERROR_CODES.auth_changed.ko, "auth_changed");
      if (!glance.pusher?.available(body.environment)) throw new ApiError(409, ERROR_CODES.glance_push_unavailable.ko, "glance_push_unavailable");
      const principal = principalOf(req);
      return Response.json(glance.pusher.register(body, requestLanguage(req), principal?.kind === "device" ? principal.id : null));
    }),
    route("DELETE", "/api/glance/push", (_req, url) => {
      strictQuery(url, ["deviceId", "kind", "activityId"]);
      const query = validateBody(Object.fromEntries(url.searchParams), GlancePushRemoveSchema);
      const result: GlancePushRemoveResult = { ok: true, removed: glance.pusher?.remove(query.deviceId, query.kind ?? null, query.activityId ?? null) ?? 0 };
      return Response.json(result);
    }),
    // 0.4.0: Mac 앱의 알림에 보일 비서 글의 앞부분. 보이지 않을 글이면 text 가 null 이다(iPhone 과 같은 규칙).
    route("GET", "/api/messages/:id/preview", (_req, url, [id]) => {
      strictQuery(url, []);
      const body: MessagePreview = { text: secretaryPreview(store, id!, config.accessCode) };
      return Response.json(body, { headers: { "Cache-Control": "no-store" } });
    }),
    route("GET", "/api/sync", async (req, url) => {
      strictQuery(url, ["projectId", "lite", "window"]);
      const lite = wantsLite(url), window = wantsWindow(url);
      const requestedProjectId = url.searchParams.get("projectId");
      if (requestedProjectId !== null && (!requestedProjectId.trim() || Buffer.byteLength(requestedProjectId) > 256)) throw new ApiError(400, "프로젝트 ID가 잘못되었습니다", "invalid_project_id");
      // D5: 버전 머리글을 보낸 앱에만 server·compat 을 싣는다. 앱마다 답이 다르니 캐시 열쇠에도 넣는다.
      const versionFields = compatFields(readAppClient(req.headers), VERSION, { serverId: serverIdentity(ctx) });
      // 0.3.5: 가진 칸의 지문을 보낸 앱에는 바뀐 칸만 준다(sync-parts.ts). 머리글이 없는 앱에는 예전 답 그대로다.
      const have = readSyncMarks(req.headers.get(SYNC_PARTS_HEADER)), knows = appKnows(req.headers);
      return monitor.run("GET /api/sync build", () => {
        // No await from the generation check through serialization. Concurrent readers share these bytes.
        const generation = JSON.stringify([bus.epoch, bus.seq, urls(), tailnetField()]);
        if (syncGeneration !== generation) { syncCache.clear(); syncPartsCache.clear(); syncGeneration = generation; }
        const key = JSON.stringify([requestedProjectId, lite, window, versionFields, knows]);
        const reply = (json: string) => new Response(json, { headers: { "Content-Type": "application/json" } });
        const cached = have ? undefined : syncCache.get(key);
        if (cached !== undefined) return reply(cached);
        const built = have ? syncPartsCache.get(key) : undefined;
        if (have && built) return reply(writeSyncParts(built, have));
        // 이 뒤 직렬화까지 await가 없다. 도메인 쓰기는 이 데몬의 Store가 소유한다.
        const project = requestedProjectId === null ? null : store.getProject(requestedProjectId);
        const projectStatus = requestedProjectId === null ? "none" : !project ? "not_found" : project.archived ? "archived" : "ok";
        const rankOverrides = { manager: 0, lead: 0 };
        for (const m of store.listAllMembers()) if (m.origin !== "manual" && (m.modelOverride || m.effortOverride)) rankOverrides[memberRank(m.kind)]++;
        const body: SyncSnapshot = {
          apiOutage: store.apiOutage(),
          protocol: 2, requestedProjectId, projectStatus,
          bootstrap: { apiOutage: store.apiOutage(), version: VERSION, settings: store.getSettings(), projects: store.projectSummaries(), herdr: HERDR_UNUSED,
            home: config.home, urls: urls(), cli: orch.cliCommand?.() ?? "iamceo", rankOverrides, ...engineField(orch), ...tailnetField(), ...versionFields,
            ...cliVersionsField(ctx), ...cliUpdatesField(ctx) },
          // lite 면 자료 본문을 DB 에서 읽지도 않는다(아래 liteFile 이 빈 본문 칸을 뺀다). window 는 0.2.10 창 묶음.
          state: projectStatus === "ok" ? { ...store.projectState(requestedProjectId!, { lite, window }), ...snapshotNotices(requestedProjectId!) } : null,
          revisions: projectStatus === "ok" ? store.syncRevisions(requestedProjectId!) : { settings: store.settingsRevision(), members: {}, todos: {} },
          cursor: bus.cursor,
        };
        const slim = lite && body.state ? { ...body, state: { ...body.state, files: body.state.files.map(liteFile) } } : body;
        const sent = slim.state?.decisions.some(one => hasNew(one, knows)) ? { ...slim, state: { ...slim.state, decisions: slim.state.decisions.map(one => hasNew(one, knows) ? withoutNew(one, knows) : one) } } : slim;
        // Bound arbitrary not-found project IDs and old project selections within this generation.
        const remember = <T>(cache: Map<string, T>, value: T): T => {
          if (cache.size >= 32) cache.delete(cache.keys().next().value!);
          cache.set(key, value);
          return value;
        };
        if (have) return reply(writeSyncParts(remember(syncPartsCache, buildSyncParts(sent)), have));
        return reply(remember(syncCache, JSON.stringify(sent)));
      });
    }),
    route("GET", "/api/bootstrap", async (req) => {
      // 앱의 첫 연결 확인(제한 3초)이다. 실행기 정리나 느린 조회를 기다리지 않고 마지막으로 아는 값으로 답한다.
      const runtime = await Promise.resolve((orch.refreshHealth ?? orch.refreshConnection)?.call(orch)).then(() => orch.runtimeInfo?.());
      const rankOverrides = { manager: 0, lead: 0 };
      for (const m of store.listAllMembers()) if (m.origin !== "manual" && (m.modelOverride || m.effortOverride)) rankOverrides[memberRank(m.kind)]++;
      const body: Bootstrap = {
        apiOutage: store.apiOutage(),
        version: VERSION,
        runtime,
        settings: store.getSettings(),
        projects: store.projectSummaries(),
        herdr: HERDR_UNUSED,
        home: config.home,
        urls: urls(),
        cli: orch.cliCommand?.() ?? "iamceo",
        rankOverrides,
        ...engineField(orch),
        ...tailnetField(),
        // D5: 버전 머리글을 보낸 앱에만. 머리글 없는 출시 앱의 응답은 그대로다.
        // V: 같은 머리글을 보낸 앱에만 서버 신원(server.id)도 싣는다.
        ...compatFields(readAppClient(req.headers), VERSION, { serverId: serverIdentity(ctx) }),
        // D9: 선택 필드. 출시된 앱은 모르는 칸을 건너뛴다.
        ...cliVersionsField(ctx), ...cliUpdatesField(ctx),
        // 0.4.0: 비서를 처음 만나는 서버의 안내 카드. 볼 것이 있을 때만.
        ...secretaryIntroField(store, () => leadRulesUnused(store, config.home)),
      };
      return Response.json(body);
    }),
    // 폰 짝 맺기: Mac 화면이 QR 로 보여 줄 일회용 코드와 폰이 닿을 Tailscale 주소.
    route("POST", "/api/pair/start", async (req) => {
      // G: QR 은 공용 접속 코드(이 Mac 의 앱)로만 만든다. 기기 열쇠로도 만들 수 있으면 그 열쇠를 쥔 쪽이 새 열쇠를 스스로 만들어 두어
      // 그 기기를 끊거나 코드를 바꿔도 쫓아낼 수 없다. QR 만들기 화면은 Mac 앱에만 있고(출시된 0.2.2·0.2.3 도 같다) Mac 앱은 공용 코드를 쓴다.
      const principal = principalOf(req);
      if (principal?.kind !== "shared") throw new ApiError(403, ERROR_CODES.pair_start_shared_only.ko, "pair_start_shared_only");
      // Tailscale 을 막 켠 Mac 은 30초마다 도는 주소 확인을 기다리지 않게, QR 을 만들 때 한 번 바로 확인한다. 실패해도 QR 만들기는 막지 않는다.
      try { refreshHosts(); } catch (error) { console.warn(`[pair] 주소 확인 실패: ${(error as Error).message}`); }
      // N(C8): HTTPS 주소를 켜 두었으면 맨 앞에 싣는다. 앱은 QR 의 주소를 차례로 시도하므로(출시된 앱도 같다) 새 연결은 https 로 붙는다.
      // 확인이 늦으면 기다리지 않고 지금까지처럼 Tailscale 주소만 싣는다.
      let httpsWait: ReturnType<typeof setTimeout> | undefined;
      const httpsUrl = await Promise.race([pairHttpsUrl().catch(() => null), new Promise<null>(resolve => { httpsWait = setTimeout(() => resolve(null), 6_000); })])
        .finally(() => clearTimeout(httpsWait));
      const availableUrls = [...(httpsUrl ? [httpsUrl] : []), ...await withMagicDnsNames(tailnetUrls(urls()))];
      // 이름을 찾는 사이 코드가 바뀌었거나 이 기기를 끊었으면 QR 을 만들지 않는다.
      if (!stillAuthorized(req)) throw new ApiError(401, "접속 코드가 바뀌었습니다. 다시 연결하세요", "auth_changed");
      const { code, expiresAt } = pairing.start(principalKey(principal));
      return Response.json({ code, expiresAt: new Date(expiresAt).toISOString(), ttlSeconds: PAIR_CODE_TTL_MS / 1000, urls: availableUrls, version: VERSION,
        // 주소가 없을 때 'Tailscale 이 꺼졌다'와 '설치한 적이 없다'를 가르는 데 쓴다.
        tailnetSeen: store.tailnetSeen() !== null });
    }),
    route("GET", "/api/pair/status", (_req, url) => {
      strictQuery(url, ["code"]);
      const code = url.searchParams.get("code");
      if (!code || code.length > 64) throw new ApiError(400, "짝 맺기 코드가 필요합니다", "pair_code_missing");
      return Response.json(pairing.status(code));
    }),
    route("POST", "/api/pair/ack", async (req, url) => {
      strictQuery(url, []);
      const body = await parseBody(req, z.object({ code: z.string().min(1).max(64), confirmationToken: z.string().length(64) }).strict());
      if (!pairing.acknowledge(body.code, body.confirmationToken)) throw new ApiError(409, "연결 확인 시간이 지났습니다. Mac에서 새 QR을 만들어 주세요", "pair_confirm_expired");
      return Response.json(pairing.status(body.code));
    }),
    route("GET", "/api/runtime", async () => {
      if (!orch.runtimeInfo) throw new ApiError(501, "실행기 진단을 지원하지 않습니다", "runner_diagnostics_unsupported");
      // 0.4.0: 새 프로젝트 창과 안내 카드가 Gemini 를 바로 쓸 수 있는지 묻는다(ready). 읽어 둔 답이 있으면 기다리지 않고 뒤에서 새로 읽는다.
      await orch.secretaryAiState?.("gemini", false, orch.secretaryAiKnown?.("gemini") === undefined ? GEMINI_READY_WAIT_MS : 0).catch(() => undefined);
      return Response.json(await orch.runtimeInfo());
    }),
    route("POST", "/api/projects/:id/members", async (req, _url, [id]) => {
      store.requireProject(id!);
      if (!orch.createMember) throw new ApiError(501, "팀장 만들기를 지원하지 않습니다", "member_create_unsupported");
      return Response.json(await orch.createMember(id!, await parseBody(req, CreateMemberSchema)));
    }),
    route("GET", "/api/projects/:id/state", (_req, url, [id]) => {
      // 보관한 프로젝트는 없는 것으로 친다. 화면이 본사로 돌아간다.
      if (store.requireProject(id!).archived) throw new ApiError(404, "보관된 프로젝트입니다", "project_archived");
      const lite = wantsLite(url);
      const state = store.projectState(id!, { lite, window: wantsWindow(url) });
      const snapshot = { ...state, ...snapshotNotices(id!) };
      return Response.json(lite ? { ...snapshot, files: state.files.map(liteFile) } : snapshot);
    }),
    route("GET", "/api/projects/:id/messages", (req, url, params) => {
      // Legacy read-only lookups also serve archived history; state/page use the archive boundary.
      store.requireProject(params[0]!);
      return messages(req, url, params);
    }),
    route("GET", "/api/projects/:id/messages/page", (_req, url, [id]) => Response.json(store.listMessagePage(id!, messagePageQuery(url)))),
    route("GET", "/api/projects/:id/archive/state", (_req, url, [id]) => {
      // 0.2.10: lite=1 이면 자료 본문을 읽지도 싣지도 않는다(capabilities.archiveLite). 본문은 GET /api/files/:id 로 읽는다.
      strictQuery(url, ["lite"]);
      const lite = wantsLite(url);
      const state = store.archiveState(id!, { lite });
      return Response.json(lite ? { ...state, files: state.files.map(liteFile) } : state);
    }),
    // 0.2.10 창 묶음의 '더 보기': 끝난 할 일·완료 업무를 최근 끝낸 순서로 이어 받는다. 새 경로라 출시 앱은 부르지 않는다.
    route("GET", "/api/projects/:id/todos/done", (_req, url, [id]) => {
      strictQuery(url, ["cursor", "limit"]);
      return Response.json(store.listDoneTodosPage(id!, { cursor: url.searchParams.get("cursor") ?? undefined, limit: doneLimit(url) }));
    }),
    route("GET", "/api/projects/:id/work/done", (_req, url, [id]) => {
      strictQuery(url, ["cursor", "limit"]);
      return Response.json(store.listDoneWorkPage(id!, { cursor: url.searchParams.get("cursor") ?? undefined, limit: doneLimit(url) }));
    }),
    route("GET", "/api/projects/:id/archive/messages/page", (_req, url, [id]) => Response.json(store.listArchiveMessagePage(id!, messagePageQuery(url)))),
    route("GET", "/api/projects/:id/archive/messages", (req, url, params) => {
      archivedProject(params[0]!);
      return messages(req, url, params);
    }),
    route("GET", "/api/projects/:id/archive/messages/:message", (_req, url, [id, messageId]) => {
      strictQuery(url, []);
      archivedProject(id!);
      const message = store.requireMessage(messageId!);
      if (message.projectId !== id) throw new ApiError(404, "메시지를 찾을 수 없습니다", "message_not_found");
      return Response.json(message);
    }),
    route("GET", "/api/messages/:id", (_req, url, [id]) => {
      strictQuery(url, []);
      return Response.json(store.requireMessage(id!));
    }),
    route("POST", "/api/projects", async (req) => {
      const body = await parseBody(req, CreateProjectSchema);
      return Response.json(await orch.createProject({ ...body, cwd: expandDir(body.cwd) }));
    }),
    route("GET", "/api/projects/archived", () => Response.json(store.listArchivedProjects())),
    // B 묶음(설치 수명): 보관한 프로젝트 지우기와 프로젝트 내보내기. 내보내기의 '이 Mac 에서만' 판정은 startServer 의 경로 앞에서 한다.
    route("DELETE", "/api/projects/:id", async (_req, url, [id]) => {
      strictQuery(url, []);
      // 0.3.0(W12-5): IAMCEO 데이터를 지우기 전에 작업본을 정리한다(안전한 것만 지우고 나머지는 잠금만 풀어 보통 git 작업본으로 남긴다).
      // 기록이 없거나 지울 수 없는 프로젝트(보관 안 됨·본사)면 아무것도 하지 않고 응답도 지금과 같다.
      const before = store.requireProject(id!);
      // 0.4.0(S9): 켜 둔 프로그램을 먼저 끈다. 끄지 못하면 지우지 않는다(run_stop_failed).
      if (before.archived && !before.isHq) await programs.runs.forgetProject(id!);
      // 0.4.0(S6): 저장소에 남긴 되돌리기용 ref 를 지운다. 못 지워도 프로젝트는 지운다(남은 ref 는 파일을 바꾸지 않는다).
      if (before.archived && !before.isHq && hasCheckpoints(store, id!)) await orch.checkpoints?.forgetProject(id!).catch(e => console.warn("[checkpoints] ref 를 지우지 못했습니다:", (e as Error).message));
      const worktrees = before.archived && !before.isHq && store.liveWorktreeCount(id!) > 0 && orch.beforeProjectDelete ? await orch.beforeProjectDelete(id!) : null;
      const deleted = store.deleteArchivedProject(id!);
      const removed = removeDeletedProjectFiles(config, deleted);
      const body: ProjectDeleteResult = { id: deleted.project.id, deleted: true, removedAttachments: removed.attachments, ...(worktrees ? { worktrees } : {}) };
      return Response.json(body);
    }),
    route("GET", "/api/projects/:id/export", async (_req, url, [id]) => {
      strictQuery(url, []);
      const exported = await exportProjectZip(store, config, id!);
      return new Response(exported.stream, { headers: {
        "Content-Type": "application/zip", "Content-Length": String(exported.size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `attachment; filename="iamceo-export.zip"; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
      } });
    }),
    route("GET", "/api/projects/:id/decisions", (_req, url, [id]) => {
      store.requireProject(id!);
      const status = url.searchParams.get("status") ?? "done";
      if (status === "open") return Response.json(store.listOpenDecisions(id!));
      if (status !== "done") throw new ApiError(400, "status 는 open 또는 done 입니다", "invalid_status_filter");
      return Response.json(store.listDoneDecisions(id!, { before: url.searchParams.get("before") ?? undefined, limit: parseLimit(url) }));
    }),
    route("GET", "/api/decisions/:id", (_req, _url, [id]) => Response.json(store.requireDecision(id!))),
    // ---- 0.2.13: 대표 상시 규칙을 앱에서 보고 빼기(server/project-rules.ts). 새 경로라 출시 앱은 부르지 않고, 옛 서버는 404(앱은 그 줄을 숨긴다) ----
    // 0.3.1(R3): 비서 모드가 켜진 프로젝트는 '결정 기록'(mode·pastCount·sourceKind, ?history=1 이면 지난 기록)이고 앱에서 더하고 고칠 수 있다(POST).
    // 꺼진 프로젝트의 GET 응답은 0.3.0 과 같고 쓰기는 409 secretary_mode_off(지금처럼 대화로 총괄이 남긴다). 에이전트 도구에는 더하지 않는다.
    route("GET", "/api/projects/:id/rules", (_req, url, [id]) => {
      strictQuery(url, ["history"]);
      const history = url.searchParams.get("history");
      if (history !== null && history !== "1") throw new ApiError(400, "조회 조건이 잘못되었습니다", "invalid_query");
      store.requireProject(id!);
      return Response.json(ownerRulesList(store, id!, { history: history === "1" }));
    }),
    route("POST", "/api/projects/:id/rules", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, OwnerRuleWriteSchema);
      return Response.json(writeOwnerRule(store, id!, body, readAppClient(req.headers)?.platform ?? null), { status: 201 });
    }),
    // 대표 화면에서 뺀 것은 요청 자체가 근거라 원문을 대조하지 않는다. 세션 알림·활동 줄은 removeOwnerRule 이 같은 트랜잭션에서 한다.
    route("DELETE", "/api/projects/:id/rules/:rule", (req, url, [id, rule]) => {
      strictQuery(url, []);
      activeProject(id!);
      return Response.json(removeOwnerRule(store, id!, rule!, readAppClient(req.headers)?.platform ?? null));
    }),
    // ---- 0.2.13: 팀장에게 싣는 대표의 개인 도구(claude.ai 커넥터·MCP 플러그인). 새 경로라 출시 앱은 부르지 않고, 옛 서버는 404 ----
    route("PUT", "/api/projects/:id/member-tools", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, z.strictObject({ connectors: z.boolean().optional(), plugins: z.boolean().optional() }));
      if (!orch.setMemberTools) return Response.json({ memberTools: store.setMemberTools(id!, body), atNextTurn: 0 });
      return Response.json(orch.setMemberTools(id!, body));
    }),
    // ---- 0.3.0: 비서 모드. 새 경로라 출시 앱은 부르지 않고, 옛 서버는 404(앱은 capabilities.secretaryMode 를 보고 그 줄을 숨긴다) ----
    // 켜면 비서를 띄우고 총괄을 PM 으로 쉬는 때 다시 연다. 끄면 비서를 잠재우고 총괄을 되돌린다. cli 만 바꾸면 비서의 AI 도구를 바꾼다.
    // 0.4.0: 고른 적이 없으면 mode.cli 는 지금 쓸 수 있는 AI 다(출시 앱은 이 값을 고른 칸에 보이고 켤 때 그대로 보낸다).
    route("GET", "/api/projects/:id/secretary", async (_req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const ai = await orch.secretaryAi?.(id!) ?? null, mode = store.getSecretaryMode(id!);
      return Response.json({ mode: ai?.cli ? { ...mode, cli: ai.cli } : mode, project: store.requireProject(id!), ...(ai ? { ai } : {}) } satisfies SecretaryModeResult);
    }),
    // 0.3.0(S4): 요청 추적판 읽기(열린 요청 전부 + 끝난 요청 최근 50개, 단계·시각·이어진 팀장 이름). 앱 화면은 0.3.1 이다. 보관한 프로젝트도 읽는다.
    route("GET", "/api/projects/:id/requests", (_req, url, [id]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      const { open, closed } = secretaryBook(store).list(id!), board = boardReader(store), unblock = withUnblock(store, id!, open), counted = (r: OwnerRequest) => unblock(withTasks(store, withItemCounts(store, r), board));
      return Response.json({ open: open.map(counted), closed: closed.map(counted) } satisfies OwnerRequestList);
    }),
    // 0.3.5: 요청 하나의 항목 목록과 대표 글을 견준 결과. 검사가 on 이 아니면 비어 있다. 보관한 프로젝트도 읽는다.
    route("GET", "/api/projects/:id/requests/:rid/items", async (_req, url, [id, requestId]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      const request = secretaryBook(store).request(requestId!);
      if (request?.projectId !== id) throw new ApiError(404, "요청을 찾을 수 없습니다", "request_not_found");
      return Response.json(await requestItems(store, request!) satisfies RequestItemsResult);
    }),
    route("PUT", "/api/projects/:id/secretary", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, z.strictObject({ enabled: z.boolean(), cli: z.enum(["claude", "codex", "gemini"]).optional() }));
      if (!body.enabled && secretaryAlways()) return fail(409, ERROR_CODES.secretary_always_on[prefersEnglish(req) ? "en" : "ko"], "secretary_always_on");
      if (!orch.setSecretaryMode) throw new ApiError(501, "비서를 지원하지 않습니다", "secretary_mode_unsupported");
      return Response.json(await thenPreview(orch.setSecretaryMode(id!, body)));
    }),
    // 0.5.0: 비서 AI 자동 전환의 버튼. 돌아가기·계속 쓰기(switched·returning), …로 답하기·기다리기(asking). 결재함 카드의 `model:@…` 답과 같은 일이다.
    // 그사이 다른 것이 골라졌거나 다른 한도면 409 secretary_ai_switch_changed. 방금 받은 것과 같은 요청이면 그대로 200 이다(응답을 잃은 앱, 다른 기기의 같은 버튼).
    route("POST", "/api/projects/:id/secretary/ai-switch", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const episode = z.string().min(1).max(200);
      const body = await parseBody(req, z.union([z.strictObject({ episode, action: z.enum(["return", "keep", "wait"]) }), z.strictObject({ episode, action: z.literal("use"), cli: z.enum(CLI_PROVIDERS) })]));
      if (!orch.pressSecretaryAiSwitch) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      return Response.json({ project: await orch.pressSecretaryAiSwitch(id!, body) } satisfies SecretaryAiSwitchResult);
    }),
    // 0.4.0: 비서를 처음 만나는 안내 카드를 닫는다. 어느 기기에서 닫아도 이 서버에서는 다시 나오지 않는다.
    route("POST", "/api/secretary-intro/seen", (_req, url) => {
      strictQuery(url, []);
      seeSecretaryIntro(store);
      return Response.json({ ok: true });
    }),
    // 0.3.4: 비서의 모습(아잉이 종류)만 바꾼다. 비서 세션·모드는 건드리지 않아 일하는 중에도 된다.
    route("PUT", "/api/projects/:id/secretary/character", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, z.strictObject({ character: z.enum(SECRETARY_CHARACTERS) }));
      store.setSecretaryCharacter(id!, body.character);
      return Response.json({ mode: store.getSecretaryMode(id!), project: store.requireProject(id!) } satisfies SecretaryModeResult);
    }),
    // ---- 0.3.0: 팀장별 작업본. 새 경로라 출시 앱은 부르지 않고, 옛 서버는 404(앱은 capabilities.worktrees 를 보고 그 줄을 숨긴다) ----
    // 쓰기 서버(라이브 홈)가 아니면 PUT·보관은 worktree_writes_disabled. 목록은 읽기만이라 어느 서버에서나 된다.
    route("GET", "/api/projects/:id/worktrees", async (_req, url, [id]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      if (!orch.worktreeList) throw new ApiError(501, "팀장별 작업 폴더를 지원하지 않습니다", "worktree_unsupported");
      return Response.json(await orch.worktreeList(id!) satisfies WorktreeListResult);
    }),
    route("PUT", "/api/projects/:id/worktrees", async (req, url, [id]) => {
      strictQuery(url, []);
      activeProject(id!);
      const body = await parseBody(req, z.strictObject({
        enabled: z.boolean(), base: z.string().max(200).optional(), pmMayMerge: z.boolean().optional(),
        maxActive: z.number().int().min(1).max(4).optional(), maxWorktrees: z.number().int().min(1).max(8).optional(),
      }));
      if (!orch.setWorktreeMode) throw new ApiError(501, "팀장별 작업 폴더를 지원하지 않습니다", "worktree_unsupported");
      return Response.json(await thenPreview(orch.setWorktreeMode(id!, body)) satisfies WorktreeModeResult);
    }),
    route("POST", "/api/projects/:id/worktrees/:wid/archive", async (req, url, [id, wid]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      const body = await parseBody(req, z.strictObject({ confirm: z.boolean().optional() }));
      if (!orch.archiveWorktree) throw new ApiError(501, "팀장별 작업 폴더를 지원하지 않습니다", "worktree_unsupported");
      try { return Response.json(await orch.archiveWorktree(id!, wid!, body.confirm === true) satisfies WorktreeArchiveResult); }
      catch (error) {
        // 지워질 무시 파일·큰 파일이 있으면 그 이름을 몸에 함께 싣는다(앱이 보이고 한 번 더 확인한다).
        if (error instanceof WorktreeArchiveRefused) return Response.json({ error: error.message, code: error.code, ...error.detail }, { status: 409 });
        throw error;
      }
    }),
    route("POST", "/api/projects/:id/worktrees/outputs/clear", async (req, url, [id]) => {
      strictQuery(url, []);
      store.requireProject(id!);
      await parseBody(req, z.strictObject({}));
      if (!orch.clearWorktreeOutputs) throw new ApiError(501, "팀장별 작업 폴더를 지원하지 않습니다", "worktree_unsupported");
      return Response.json(await orch.clearWorktreeOutputs(id!) satisfies WorktreeOutputs);
    }),
    // ---- 0.4.0: 새 기능의 경로는 server/routes/*.ts 에 두고 여기서 펼친다. 새 경로라 출시 앱은 부르지 않는다 ----
    ...flowRoutes(kit),
    ...buildQueueRoutes(kit),
    ...scheduleRoutes(kit),
    ...ownerMemoryRoutes(kit),
    ...projectNoteRoutes(kit),
    ...requestStepRoutes(kit, new RequestSteps(store, (member, sessionId) => orch.sessionLog?.(member.id, sessionId) ?? null)),
    ...changeRoutes(kit, {
      changes: new Changes({ store, git: orch.worktrees?.git ?? new WorktreeGit(), userHome: ctx.folderHome, secretRoots: configuredSecretRoots(config, process.env, ctx.folderHome),
        turnTrees: (id, cwd) => orch.checkpoints?.trees(id, cwd) ?? null }),
      once, sendReview: orch.sendReview && ((id, req, lines) => orch.sendReview!(id, req, lines)),
      resend: async (id, existing) => { if (!orch.resendMessage) return existing; await requireReachable(id, existing.targetMemberId); return orch.resendMessage(existing); },
    }),
    ...checkpointRoutes(kit, orch.checkpoints),
    ...githubRoutes(kit, { github: orch.github, once,
      resend: async (id, existing) => { if (!orch.resendMessage) return existing; await requireReachable(id, existing.targetMemberId); return orch.resendMessage(existing); } }),
    ...programRoutes(kit, { runs: programs.runs, leftovers: programs.leftovers, preview: programs.preview, stillAuthorized,
      deviceOf: req => { const principal = principalOf(req); return principal?.kind === "device" ? principal.id : undefined; } }),
    ...siteBrowserRoutes(kit, { info: () => orch.webBrowserInfo?.(), clear: async () => orch.clearWebLogins?.() }),
    ...siteLoginRoutes(kit, { logins: orch.siteLogins, viewerOf: req => { const principal = principalOf(req); return principal?.kind === "device" ? `device:${principal.id}` : "shared"; } }),
    route("PATCH", "/api/projects/:id", async (req, _url, [id]) => {
      store.requireProject(id!);
      const v2 = contractV2(req);
      const body = await parseBody(req, PatchProjectSchema);
      const patch = body.cwd === undefined ? body : { ...body, cwd: expandDir(body.cwd) };
      // 연결된 구현은 종료·commit·후속 hook까지 단일 진입점이 소유한다.
      if (orch.patchProject) return Response.json(await thenPreview(orch.patchProject(id!, patch)));
      // 구형 v1 포트의 활성 프로젝트 메타데이터만 호환한다.
      // 보관 전환/보관된 세션과 v2는 새 진입점의 장벽 없이 처리하지 않는다.
      const project = store.requireProject(id!);
      const validated = store.validateProjectPatch(id!, patch);
      if (v2 || patch.archived !== undefined || project.archived) throw new ApiError(501, "프로젝트 변경을 지원하지 않습니다", "project_update_unsupported");
      if (legacyProjectPatches.has(id!)) throw new ApiError(409, "프로젝트 변경을 처리하는 중입니다. 잠시 뒤 다시 하세요", "project_busy");
      legacyProjectPatches.add(id!);
      try {
        if (Object.entries(validated).every(([key, value]) => project[key as keyof typeof project] === value)) return Response.json(project);
        await orch.beforeProjectPatch?.(project, validated);
        const saved = store.patchProject(id!, validated);
        await orch.onProjectPatched(saved, validated);
        return Response.json(store.requireProject(id!));
      } finally { legacyProjectPatches.delete(id!); }
    }),
    route("POST", "/api/projects/:id/conductor/start", async (req, _url, [id]) => {
      store.requireProject(id!);
      // 옛 앱은 본문 없이 부른다.
      const body = validateBody(await req.json().catch(() => ({})) ?? {}, StartConductorSchema);
      return Response.json(await orch.startConductor(id!, body.cli));
    }),
    route("POST", "/api/projects/:id/messages", async (req, _url, [id]) => {
      store.requireProject(id!);
      const body = await parseBody(req, SendMessageSchema);
      if (body.id) {
        const existing = store.getMessage(body.id);
        if (existing) {
          if (existing.projectId !== id) throw new ApiError(409, "다른 프로젝트에서 쓴 메시지 id 입니다", "message_id_conflict");
          // 끝내 실패한 글을 같은 id 로 다시 보내면 그 글을 다시 넣는다. 새 글을 만들면 대화에 실패 줄이 남아 지시가 늘어난다.
          if (existing.delivery === "failed" && existing.mine && orch.resendMessage) {
            await requireReachable(id!, existing.targetMemberId);
            return Response.json(await once(`msg:${body.id}`, () => orch.resendMessage!(existing)));
          }
          return Response.json(existing);
        }
      }
      // D5-10: 대표 글에 섞인 제어문자(백스페이스 등)는 저장 전에 지운다. 제어문자뿐인 글은 빈 글이다.
      body.text = stripControls(body.text);
      if (!body.text.trim() && !body.attachmentIds?.length) throw new ApiError(400, "글이나 첨부가 필요합니다", "message_empty");
      if (body.targetMemberId && store.getMember(body.targetMemberId)?.projectId !== id) {
        throw new ApiError(400, "이 프로젝트의 팀원이 아닙니다", "member_not_in_project");
      }
      store.requireReachable(id!, body.targetMemberId ? store.getMember(body.targetMemberId) : null);
      for (const attachmentId of body.attachmentIds ?? []) {
        if (!store.getAttachment(attachmentId)) throw new ApiError(400, `없는 첨부입니다: ${attachmentId}`, "attachment_not_found");
      }
      const send = () => orch.sendUserMessage(id!, body);
      return Response.json(await (body.id ? once(`message:${body.id}`, send) : send()));
    }),
    route("POST", "/api/uploads", async (req, url) => {
      // 첨부를 끝까지 올린 뒤 보내기에서 거부당하지 않게, 화면은 ?project= 를 붙여 먼저 묻는다.
      const projectId = url.searchParams.get("project");
      if (projectId) await requireReachable(projectId, url.searchParams.get("target"));
      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        throw new ApiError(400, "multipart 본문이 필요합니다", "multipart_required");
      }
      const file = form.get("file");
      if (!(file instanceof File)) throw new ApiError(400, "file 필드가 필요합니다", "upload_file_missing");
      if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "파일은 50MB 까지 올릴 수 있습니다", "file_too_large");
      // 키 파일은 백업에 담지 않는다(server/backup.ts). 첨부로 들어오면 그 뒤 정기 백업이 통째로 실패하므로, 저장할 이름으로 보고 받지 않는다.
      if (/\.p8$/i.test(sanitizeName(file.name))) throw new ApiError(400, ERROR_CODES.upload_key_file.ko, "upload_key_file");
      return Response.json(store.createAttachment(await saveUpload(config.uploadsDir, file)));
    }),
    // 큰 영상(capabilities.videoUploads, server/video-uploads.ts). 조각마다 요청 하나라 요청 본문의 상한은 그대로다.
    route("POST", "/api/uploads/video", async (req, url) => {
      strictQuery(url, ["project", "target"]);
      const projectId = url.searchParams.get("project");
      if (projectId) await requireReachable(projectId, url.searchParams.get("target"));
      const body = await parseBody(req, z.strictObject({ name: z.string().min(1).max(1000), type: z.string().max(200).optional(), size: z.number().int().positive() }));
      return Response.json(await videoUploads.start(body), { status: 201 });
    }),
    route("GET", "/api/uploads/video/:id", async (_req, url, [id]) => {
      strictQuery(url, []);
      return Response.json(await videoUploads.status(id!));
    }),
    route("PUT", "/api/uploads/video/:id", async (req, url, [id]) => {
      strictQuery(url, ["offset"]);
      const offset = url.searchParams.get("offset") ?? "";
      if (!/^\d{1,12}$/.test(offset)) throw new ApiError(400, "조회 조건이 잘못되었습니다", "invalid_query");
      return Response.json(await videoUploads.write(id!, Number(offset), req));
    }),
    route("PUT", "/api/uploads/video/:id/scenes/:index", async (req, url, [id, index]) => {
      strictQuery(url, []);
      return Response.json(await videoUploads.sheet(id!, /^\d$/.test(index!) ? Number(index) : NaN, req));
    }),
    route("POST", "/api/uploads/video/:id/finish", async (req, url, [id]) => {
      strictQuery(url, []);
      const body = await parseBody(req, z.strictObject({ scenes: z.strictObject({ seconds: z.number().nonnegative().max(1e6), count: z.number().int().positive().max(1000) }).optional() }));
      return Response.json(await videoUploads.finish(id!, body.scenes ?? null));
    }),
    route("DELETE", "/api/uploads/video/:id", async (_req, url, [id]) => {
      strictQuery(url, []);
      await videoUploads.cancel(id!);
      return Response.json({ ok: true });
    }),
    route("POST", "/api/decisions/:id/answer", async (req, _url, [id]) => {
      store.requireDecision(id!);
      const body = await parseBody(req, contractV2(req) ? AnswerV2Schema : AnswerSchema);
      // D3-4: 결재 답 첨부는 올린 첨부여야 한다(할 일 완료와 같은 검사).
      for (const fileId of body.fileIds ?? []) if (!store.getAttachment(fileId)) throw new ApiError(400, "업로드된 첨부를 찾을 수 없습니다", "upload_not_found");
      if (body.fileIds?.length && store.requireDecision(id!).kind) throw new ApiError(400, "이 카드의 답에는 첨부를 붙일 수 없습니다", "decision_attachment_unsupported");
      if (store.requireDecision(id!).kind === "usage_limit") {
        // 같은 답의 재전송만 앞 요청의 결과를 함께 받는다. 다른 답은 총괄이 판정한다(도는 답이 있으면 409): 결재 id 하나로만 묶으면
        // 모델을 바꾸는 동안 온 다른 선택이 앞 답의 결과를 200 으로 받아 갔다.
        return Response.json(await once(`decision:${id}:${body.choice ?? ""}`, () => orch.answerDecision(id!, body)));
      }
      if (store.requireDecision(id!).kind === "tool_permission") {
        // K(E2): 도구 승인 카드의 답은 기다리는 훅에 바로 간다. 실행 엔진 연결과 상관없어 도달 검사를 하지 않는다. 같은 답의 재전송은 그 카드를 돌려준다.
        // 글로 답한 화면 카드는 글을 저장하지 않으므로 같은 글인지를 카드 쪽이 안다(sameTypedAnswer).
        const check = () => orch.sameTypedAnswer?.(id!, body) ? store.requireDecision(id!) : store.checkAnswer(id!, body);
        const repeated = check();
        if (repeated) return Response.json(repeated);
        const answered = await once(`decision:${id}`, () => orch.answerDecision(id!, body));
        // 동시에 온 다른 답이 앞 요청의 결과를 받아 가면 안 된다.
        check();
        return Response.json(answered);
      }
      const duplicate = store.checkAnswer(id!, body);
      if (duplicate) return Response.json(duplicate);
      const decision = store.requireDecision(id!);
      if (!orch.handlesAnswer?.(id!, body)) store.requireReachable(decision.projectId, decision.memberId ? store.getMember(decision.memberId) : null);
      // 목록 결재(0.3.5)는 일부만 답해도 카드가 열려 있다: 서로 다른 항목의 답이 한 답으로 묶이지 않게 항목별 답을 열쇠에 넣는다.
      const answered = await once(`decision:${id}${body.items ? `:${JSON.stringify(body.items)}` : ""}`, () => orch.answerDecision(id!, body));
      // 동시에 온 다른 답이 앞 요청의 결과를 받아 가면 안 된다.
      if (!store.checkAnswer(id!, body)) throw new ApiError(409, "결재가 변경되었습니다. 새로 불러온 뒤 다시 답하세요", "decision_changed");
      return Response.json(answered);
    }),
    // 0.3.1(R4): 비서가 대표 말로 답한 결재를 다르게 다시 답하기. 옛 서버는 404(앱은 capabilities.decisionReanswer 를 보고 단추를 숨긴다).
    // critic B1: once 는 줄 세우기가 아니라 '도는 약속 돌려주기'다. 같은 답의 재전송만 같은 열쇠로 묶고, 끝난 뒤 카드의 답이 이 요청과 같은지 다시 본다
    // (다른 답이 앞 결과를 200 으로 받아 가지 않게. 서로 다른 두 요청은 저장소 거래 안의 판·비서 답 검사가 가른다).
    route("POST", "/api/decisions/:id/reanswer", async (req, url, [id]) => {
      strictQuery(url, []);
      const card = store.requireDecision(id!);
      const body = await parseBody(req, ReanswerSchema);
      if (!orch.reanswerDecision) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      activeProject(card.projectId);
      store.requireReachable(card.projectId, card.memberId ? store.getMember(card.memberId) : null);
      const choice = body.choice?.trim() || null;
      const note = body.note == null ? null : stripControls(body.note).trim() || null;
      const files = [...new Set(body.fileIds ?? [])].sort();
      const answered = await once(`reanswer:${id}:${JSON.stringify([choice, note, files])}`, () => orch.reanswerDecision!(id!, body));
      const got = [...new Set((answered.answerAttachments ?? []).map(f => f.id))].sort();
      if (answered.choice !== choice || answered.note !== note || got.join("\n") !== files.join("\n")) throw new ApiError(409, "결재가 변경되었습니다. 새로 불러온 뒤 다시 답하세요", "decision_changed");
      return Response.json(answered);
    }),
    route("POST", "/api/decisions/:id/close", (_req, _url, [id]) => {
      const decision = store.requireDecision(id!);
      if (decision.kind !== "usage_limit") throw new ApiError(400, "사용 한도 알림만 닫을 수 있습니다", "usage_notice_only");
      return Response.json(decision.status === "closed" ? decision : store.setDecisionStatus(decision.id, "closed"));
    }),
    route("POST", "/api/decisions/:id/provisional", async (req, url, [id]) => {
      strictQuery(url, []);
      store.requireDecision(id!);
      const { action } = await parseBody(req, ProvisionalSchema);
      if (!orch.setProvisional) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      return Response.json(orch.setProvisional(id!, action));
    }),
    // 0.4.0: 끝난 결재의 답을 더는 따르지 않는다(기록과 끝난 일은 그대로). retired: false 면 다시 따른다.
    route("POST", "/api/decisions/:id/retire", async (req, url, [id]) => {
      strictQuery(url, []);
      const card = store.requireDecision(id!), { retired } = await parseBody(req, RetireSchema);
      activeProject(card.projectId);
      return Response.json(retireDecision(store, id!, retired));
    }),
    route("POST", "/api/decisions/:id/reopen", async (_req, _url, [id]) => {
      store.requireDecision(id!);
      if (!orch.reopenDecision) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      return Response.json(await once(`reopen:${id}`, () => orch.reopenDecision!(id!)));
    }),
    route("POST", "/api/projects/:id/tidy", async (_req, _url, [id]) => {
      store.requireProject(id!);
      if (!orch.tidyBoard) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      // 대표의 말처럼 총괄에게 가는 입력이다. 연결이 없으면 409.
      await requireReachable(id!, null);
      return Response.json(await once(`tidy:${id}`, () => orch.tidyBoard!(id!)));
    }),
    route("POST", "/api/todos/:id/drop", async (req, _url, [id]) => {
      store.requireTodo(id!);
      if (contractV2(req)) {
        const expected = precondition(req);
        const body = await parseBody(req, TodoDropSchema.strict());
        if (!orch.dropTodoV2) throw new ApiError(501, "검토 버전이 있는 업무 변경을 지원하지 않습니다", "revisioned_todo_unsupported");
        return Response.json(await orch.dropTodoV2(id!, body, expected));
      }
      const body = await parseBody(req, TodoDropSchema);
      if (!orch.dropTodo) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      return Response.json(await orch.dropTodo(id!, body.reason));
    }),
    route("POST", "/api/todos/:id/done", async (req, _url, [id]) => {
      const todo = store.requireTodo(id!);
      if (contractV2(req)) {
        const expected = precondition(req);
        const body = await parseBody(req, TodoDoneSchema.strict());
        if (!orch.setTodoDoneV2) throw new ApiError(501, "검토 버전이 있는 업무 변경을 지원하지 않습니다", "revisioned_todo_unsupported");
        return Response.json(await orch.setTodoDoneV2(id!, body, expected));
      }
      const body = await parseBody(req, TodoDoneSchema);
      if (!body.done && (body.note !== undefined || body.fileIds?.length || body.outcome !== undefined)) throw new ApiError(400, "완료할 때만 답과 첨부를 붙일 수 있습니다", "todo_answer_requires_done");
      for (const fileId of body.fileIds ?? []) if (!store.getAttachment(fileId)) throw new ApiError(400, "업로드된 첨부를 찾을 수 없습니다", "upload_not_found");
      if (todo.done === body.done) return Response.json(todo);
      return Response.json(await orch.setTodoDone(id!, body.done, body));
    }),
    // 0.2.10 iamceo files tidy: 판 정리 계획(바꾸지 않음, 제목은 titles=1 일 때만)·적용(확인한 계획 번호가 지금 계획과 같을 때만)·되돌리기. 이 Mac 에서 온 요청만.
    route("GET", "/api/file-tidy", (_req, url) => {
      strictQuery(url, ["projectId", "titles"]);
      const titles = url.searchParams.get("titles");
      if (titles !== null && titles !== "1" && titles !== "0") throw new ApiError(400, "titles 값이 잘못되었습니다", "invalid_query");
      return Response.json(store.fileTidyReport(url.searchParams.get("projectId") ?? undefined, titles === "1"), { headers: { "Cache-Control": "no-store" } });
    }),
    route("POST", "/api/file-tidy", async (req) => {
      const body = await parseBody(req, z.strictObject({ planId: z.string().regex(/^[0-9a-f]{12}$/), projectId: z.string().min(1).optional() }));
      return Response.json(store.applyFileTidyReport(body.planId, body.projectId));
    }),
    route("POST", "/api/file-tidy/undo", async (req) => {
      const body = await parseBody(req, z.strictObject({ batchId: z.string().regex(/^tb_[A-Za-z0-9]+$/) }));
      return Response.json(store.undoFileTidy(body.batchId));
    }),
    // 0.3.5 iamceo files pictures: 자료 그림을 파일로 옮기기·되돌리기(부를 때마다 1.5초쯤의 한 묶음만 하고 다음 자리를 돌려준다)·상태·정리. 이 Mac 에서 온 요청만.
    route("POST", "/api/artifact-pictures", async (req) => {
      const cursor = z.string().max(100).optional(), dryRun = z.boolean().optional();
      const body = await parseBody(req, z.discriminatedUnion("action", [
        z.strictObject({ action: z.literal("status") }),
        z.strictObject({ action: z.literal("move"), all: z.boolean().optional(), dryRun, cursor }),
        z.strictObject({ action: z.literal("put-back"), dryRun, allowMissing: z.boolean().optional(), cursor }),
        z.strictObject({ action: z.literal("new-files"), on: z.boolean() }),
        z.strictObject({ action: z.literal("sweep"), apply: z.boolean().optional() }),
      ]));
      try { return Response.json(await store.artifactPictures(body), { headers: { "Cache-Control": "no-store" } }); }
      catch (error) {
        if (error instanceof ArtifactPicturesBusyError) throw new ApiError(409, errorText("artifact_pictures_busy"), "artifact_pictures_busy");
        throw error;
      }
    }),
    route("GET", "/api/files/:id", (_req, url, [id]) => {
      strictQuery(url, []);
      const file = store.getFile(id!);
      if (!file) throw new ApiError(404, "자료를 찾을 수 없습니다", "file_not_found");
      return Response.json(file, { headers: { "Cache-Control": "no-store" } });
    }),
    // 0.2.7 묶음 4(D5-7): 한 자료의 모든 판(최신 판이 먼저). 프로젝트 자료 목록도 모든 판을 싣고(출시 앱이 옛 판 링크를 그 목록에서 찾는다)
    // 옛 판에 replacedBy, 최신 판에 versions 를 단다. 새 앱이 목록에서 옛 판을 감추고 판 보기에서 이 길을 쓴다.
    route("GET", "/api/files/:id/versions", (_req, url, [id]) => {
      strictQuery(url, ["lite"]);
      const versions = store.listFileVersions(id!);
      return Response.json(wantsLite(url) ? versions.map(liteFile) : versions, { headers: { "Cache-Control": "no-store" } });
    }),
    route("GET", "/api/files/:id/artifact", async (_req, url, [id]) => {
      // 원본은 JSON, 네이티브 render는 sandbox CSP를 보존한 격리 WKWebView에서 연다.
      const html = await artifactHtml(ctx, id!);
      if (url.searchParams.get("render") === "1") return new Response(buildArtifactSrcdoc(html, { title: store.getFile(id!)!.title }), { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": `sandbox allow-scripts; ${ARTIFACT_CSP}`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
      return Response.json({ html }, { headers: { "Cache-Control": "no-store", "Content-Security-Policy": `sandbox allow-scripts; ${ARTIFACT_CSP}`, "X-Content-Type-Options": "nosniff" } });
    }),
    route("POST", "/api/members/:id/terminal/control", async (req, _url, [id]) => {
      store.requireMember(id!);
      if (contractV2(req)) {
        const body = await parseBody(req, TerminalControlV2Schema);
        if (!orch.terminalControlV2) throw new ApiError(501, "작업 ID가 있는 터미널 조작을 지원하지 않습니다", "terminal_operation_unsupported");
        return operationResponse(await orch.terminalControlV2(id!, body));
      }
      if (!orch.terminalControl) throw new ApiError(501, "터미널 조작을 지원하지 않습니다", "terminal_control_unsupported");
      return Response.json(await orch.terminalControl(id!, await parseBody(req, TerminalControlSchema)));
    }),
    route("GET", "/api/members/:id", (_req, _url, [id]) => Response.json(store.requireMember(id!))),
    route("PATCH", "/api/members/:id", async (req, _url, [id]) => {
      store.requireMember(id!);
      if (contractV2(req)) {
        const expected = precondition(req);
        const body = await parseBody(req, PatchMemberSchema);
        models.memberPatch(store.requireMember(id!), body, store.getSettings());
        if (!orch.patchMemberConfigV2) throw new ApiError(501, "검토 버전이 있는 팀원 설정을 지원하지 않습니다", "revisioned_member_config_unsupported");
        return Response.json(await orch.patchMemberConfigV2(id!, body, expected));
      }
      const body = await parseBody(req, PatchMemberSchema);
      models.memberPatch(store.requireMember(id!), body, store.getSettings());
      return Response.json(await orch.patchMemberConfig(id!, body));
    }),
    route("GET", "/api/members/:id/activity", (_req, url, [id]) => {
      store.requireMember(id!);
      return Response.json(store.listActivity(id!, parseLimit(url)));
    }),
    route("GET", "/api/members/:id/screen", async (_req, _url, [id]) => {
      store.requireMember(id!);
      return Response.json({ text: await orch.memberScreen(id!) });
    }),
    route("GET", "/api/members/:id/approval", async (_req, _url, [id]) => {
      store.requireMember(id!);
      return Response.json({ approval: orch.memberApproval ? await orch.memberApproval(id!) : null });
    }),
    // 대표만 누른다. agentRoutes 에는 없다(AI 가 자기 일을 스스로 승인하지 못하게).
    route("POST", "/api/members/:id/approval", async (req, _url, [id]) => {
      store.requireMember(id!);
      if (!orch.answerApproval) throw new ApiError(501, "이 실행 방식에는 승인 창이 없습니다", "approval_unsupported");
      await orch.answerApproval(id!, await parseBody(req, AnswerApprovalSchema));
      return Response.json({ ok: true });
    }),
    route("POST", "/api/members/:id/sleep", async (req, url, params) => {
      // 본문은 '그래도 재우기'를 눌렀을 때만 온다. 빈 본문은 force 없음이다.
      const body = (await req.clone().text()).trim() ? await parseBody(req, SleepSchema) : {};
      return memberAction((id) => orch.memberSleep(id, { force: body.force }))(req, url, params);
    }),
    route("POST", "/api/members/:id/fresh-session", async (req, url, params) => {
      const id = params[0]!;
      store.requireMember(id);
      if (contractV2(req)) {
        const body = await parseBody(req, FreshSessionSchema);
        if (!orch.freshMemberSessionV2) throw new ApiError(501, "작업 ID가 있는 새 세션을 지원하지 않습니다", "fresh_session_operation_unsupported");
        return operationResponse(await orch.freshMemberSessionV2(id, body));
      }
      return memberAction(async (id) => {
        if (!orch.freshMemberSession) throw new ApiError(501, "새 세션 시작을 지원하지 않습니다", "fresh_session_unsupported");
        return orch.freshMemberSession(id);
      })(req, url, params);
    }),
    route("POST", "/api/members/:id/resume", memberAction((id) => orch.memberResume(id))),
    route("POST", "/api/members/:id/compact", memberAction((id) => orch.memberCompact(id))),
    route("POST", "/api/members/:id/interrupt", memberAction((id) => orch.memberInterrupt(id))),
    route("POST", "/api/members/:id/close", memberAction(async (id) => {
      if (!orch.memberClose) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      await orch.memberClose(id);
    })),
    // 옛 herdr 실행기와 함께 없앤 기능의 주소. 출시된 앱(0.2.2)은 부르지 않지만, 옛 화면·스크립트가 불러도 404(없는 주소)가 아니라
    // 410(없어진 기능)과 다음에 할 일을 받게 한다. 무엇도 읽거나 바꾸지 않는다.
    ...GONE_ROUTES.map(([method, path, message]) => route(method, path, async () => { throw new ApiError(410, message, "feature_removed"); })),
    // 0.3.5: 지금 설정(자동 검사 스위치를 볼 자리). bootstrap 의 settings 와 같다.
    route("GET", "/api/settings", async () => Response.json(store.getSettings())),
    route("PATCH", "/api/settings", async req => {
      const expected = contractV2(req) ? precondition(req) : null;
      const body = await parseBody(req, z.strictObject({ macScriptNotifications: z.boolean().optional(), permissionAcknowledged: z.literal(true).optional(), checks: checksPatch.optional() })
        .refine(value => value.macScriptNotifications !== undefined || value.permissionAcknowledged !== undefined || value.checks !== undefined, "바꿀 설정이 필요합니다"));
      if (expected) {
        if (!orch.updateSettingsV2) throw new ApiError(501, "검토 버전이 있는 설정 변경을 지원하지 않습니다", "revisioned_settings_unsupported");
        return Response.json(await orch.updateSettingsV2(body, expected));
      }
      return Response.json(await orch.updateSettings(body));
    }),
    route("PUT", "/api/settings", async (req) => {
      if (contractV2(req)) {
        const expected = precondition(req);
        const body = acknowledged(await parseBody(req, SettingsSchema));
        const normalized = models.settingsPatch(body, store.getSettings());
        if (!orch.updateSettingsV2) throw new ApiError(501, "검토 버전이 있는 설정 변경을 지원하지 않습니다", "revisioned_settings_unsupported");
        const result = await orch.updateSettingsV2(normalized.patch, expected);
        if (normalized.resetEfforts.length) result.settings = { ...result.settings, resetEfforts: normalized.resetEfforts };
        return Response.json(result);
      }
      const body = acknowledged(await parseBody(req, SettingsSchema));
      const normalized = models.settingsPatch(body, store.getSettings());
      const settings = await orch.updateSettings(normalized.patch);
      return Response.json(normalized.resetEfforts.length ? { ...settings, resetEfforts: normalized.resetEfforts } : settings);
    }),
  ];
}

function agentRoutes({ store, orch }: ServerContext, member: Member): Route[] {
  const route = (method: string, path: string, handler: Handler): Route => ({ method, pattern: new RegExp(`^${path}$`), handler });
  const requireManualInbox = (): void => {
    if (member.origin !== "manual") throw new ApiError(403, "직접 실행한 직원만 수신함을 사용할 수 있습니다", "manual_inbox_only");
    if (store.requireProject(member.projectId).archived) throw new ApiError(404, "프로젝트를 찾을 수 없습니다", "project_not_found");
  };
  return [
    route("GET", "/agent/tools", async () => {
      const tools = await orch.listAgentTools(member);
      // 0.3.5: 이 세션이 어떤 모양의 도구를 받아 갔는지 적는다. 항목에 답할 칸이 없는 옛 도구를 든 세션의 보고는 돌려보내지 않는다.
      noteAgentTools(store, member, tools);
      noteWaitTool(store, member, tools);
      return Response.json(tools);
    }),
    route("POST", "/agent/tool", async (req) => {
      const body = await parseBody(req, contractV2(req) ? AgentOperationSchema : AgentToolSchema.extend({ operationId: operationIdSchema.optional() }).passthrough());
      const { name, args, operationId } = body.operationId ? validateBody(body, AgentOperationSchema) : body;
      if (operationId) {
        if (!orch.handleAgentOperation) throw new ApiError(501, "작업 ID가 있는 도구 호출을 지원하지 않습니다", "agent_operation_unsupported");
        store.touchMember(member.id);
        orch.noteManualCall?.(member, name);
        return Response.json(await orch.handleAgentOperation(member, name, args ?? {}, { operationId }, req.signal));
      }
      store.touchMember(member.id);
      orch.noteManualCall?.(member, name);
      return Response.json(await orch.handleAgentTool(member, name, args ?? {}, req.signal));
    }),
    route("POST", "/agent/inbox/wait", async (req, url) => {
      requireManualInbox();
      strictQuery(url, []);
      const { timeoutMs } = await parseBody(req, ManualInboxSchema);
      if (!orch.manualInbox) throw new ApiError(501, "수신함 batch 조회를 지원하지 않습니다", "inbox_batch_unsupported");
      store.touchMember(member.id);
      orch.noteManualCall?.(member, "inbox_wait");
      return Response.json(await orch.manualInbox(member.id, Math.min(timeoutMs ?? ASK_WAIT_MAX_MS, ASK_WAIT_MAX_MS), req.signal));
    }),
    route("POST", "/agent/inbox/ack", async (req, url) => {
      requireManualInbox();
      strictQuery(url, []);
      const body = await parseBody(req, ManualAckSchema);
      if (!orch.acknowledgeManualInbox) throw new ApiError(501, "수신함 ACK를 지원하지 않습니다", "inbox_ack_unsupported");
      return Response.json(await orch.acknowledgeManualInbox(member.id, body));
    }),
    route("POST", "/agent/ask/wait", async (req) => {
      const { decisionId, timeoutMs } = await parseBody(req, AskWaitSchema);
      const decision = store.getDecision(decisionId);
      if (!decision || decision.projectId !== member.projectId) throw new ApiError(404, "결재를 찾을 수 없습니다", "decision_not_found");
      if (decision.memberId !== member.id) throw new ApiError(403, "다른 직원의 결재입니다", "decision_not_own");
      // 롱폴을 다시 거는 것이 답을 기다리는 세션의 유일한 생존 신호다.
      store.touchMember(member.id);
      orch.noteManualCall?.(member, "ask_wait");
      return Response.json(await orch.askWait(member, decisionId, Math.min(timeoutMs ?? ASK_WAIT_MAX_MS, ASK_WAIT_MAX_MS), req.signal));
    }),
    // K(E2): 팀장의 CLI 가 도구 승인 창 앞에 섰다(PermissionRequest 훅). 결재 카드를 띄우고 대표의 답을 한 번(50초까지) 기다린다.
    // pending 이면 훅이 /agent/permission/wait 로 다시 기다린다. 연결이 끊기면 카드를 닫는다(CLI 는 터미널의 원래 승인 창).
    route("POST", "/agent/permission", async (req, url) => {
      strictQuery(url, []);
      const body = await parseBody(req, ToolPermissionRequestSchema);
      if (!orch.requestToolPermission) throw new ApiError(501, "도구 승인 요청을 지원하지 않습니다", "tool_permission_unsupported");
      return Response.json(await orch.requestToolPermission(member, body, req.signal));
    }),
    // 0.4.0(S1): 팀장의 CLI 가 도구를 마쳤다(PostToolBatch 훅, 줄 글이 있을 때만 묻는다). 하던 턴에 넣을 글을 준다. 훅은 3초만 기다린다.
    route("POST", "/agent/interject", async (req, url) => {
      strictQuery(url, []);
      const body = await parseBody(req, z.strictObject({ sessionId: z.string().min(1).max(128), hookEvent: z.string().min(1).max(64) }));
      return Response.json({ context: orch.claimInterject?.(member, body) ?? null });
    }),
    // 0.4.0(S3): 팀장의 CLI 가 명령을 돌리기 바로 전에 묻는다. 무거운 빌드면 차례가 될 때까지 50초씩 기다린다.
    ...agentBuildRoutes(store, member, { route, parseBody, strictQuery }),
    route("POST", "/agent/permission/wait", async (req, url) => {
      strictQuery(url, []);
      const { id } = await parseBody(req, ToolPermissionWaitSchema);
      if (!orch.waitToolPermission) throw new ApiError(501, "도구 승인 요청을 지원하지 않습니다", "tool_permission_unsupported");
      return Response.json(await orch.waitToolPermission(member, id, req.signal));
    }),
  ];
}

/**
 * G: 사용자 인증 실패 응답. 상태 코드와 몸의 문장은 그대로 두고 코드만 더한다(묶음 사이 약속 2).
 * 끊은 기기의 열쇠는 device_revoked. 그 문장도 '인증이 필요'로 시작해 출시된 앱이 같은 안내(새 QR 로 다시 연결)를 고른다.
 */
function refuseAuth(outcome: AuthOutcome): Response {
  if (outcome.ok) return fail(500, "서버 오류", "internal_error");
  if (outcome.reason === "revoked") return fail(401, ERROR_CODES.device_revoked.ko, "device_revoked");
  // 열쇠를 읽다가 저장소 오류가 났다. 401 이면 출시된 앱이 저장한 열쇠를 지우므로, 다시 시도하는 503 으로 답한다.
  if (outcome.reason === "error") return fail(503, ERROR_CODES.storage_io.ko, "storage_io");
  return fail(401, "인증이 필요합니다", "unauthorized");
}

/** 직접 띄운 CLI 의 합류. 멤버 토큰이면 이어 붙이고, 접속 코드(또는 기기 열쇠)면 origin=manual 직원으로 등록한다. */
async function handleJoin(req: Request, { store }: ServerContext, authorizeUser: (req: Request) => AuthOutcome): Promise<Response> {
  if (req.method !== "POST") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
  const token = bearer(req);
  const byToken = token ? store.getMemberByToken(token) : null;
  if (!byToken) {
    const outcome = authorizeUser(req);
    if (!outcome.ok) return refuseAuth(outcome);
  }

  const body = await parseBody(req, JoinSchema);
  if (byToken) {
    // 실행기가 띄운 세션의 id 를 바꾸면 다른 세션을 이어받게 된다.
    if (body.sessionId && byToken.origin !== "manual" && body.sessionId !== byToken.sessionId) throw new ApiError(409, "실행기가 관리하는 세션은 합류로 바꿀 수 없습니다", "adopt_runner_session");
    const revive = byToken.origin === "manual" && (byToken.status === "offline" || byToken.status === "asleep" || byToken.status === "error");
    const member = store.patchMember(byToken.id, {
      ...(body.sessionId ? { sessionId: body.sessionId } : {}),
      ...(revive ? { status: "idle" as const, lastError: null } : {}),
    });
    store.touchMember(member.id);
    return Response.json({ member, token, project: store.requireProject(member.projectId), ...joinedRules(store, member.projectId) });
  }

  const cwd = body.cwd ? resolve(body.cwd) : null;
  const projectId = body.project
    ? (store.listProjects().find((p) => p.id === body.project || p.name === body.project)?.id ?? null)
    : cwd
      ? projectForCwd(store, cwd)
      : null;
  if (!projectId) throw new ApiError(404, "합류할 프로젝트를 찾지 못했습니다", "project_not_found");

  const existing = store.findMember(projectId, body.handle ?? body.name ?? "");
  if (existing) {
    if (existing.origin !== "manual") throw new ApiError(409, `이미 실행기가 관리하는 팀원입니다: ${existing.name}`, "adopt_already_managed");
    const member = store.patchMember(existing.id, {
      status: "idle",
      lastError: null,
      ...(body.sessionId ? { sessionId: body.sessionId } : {}),
      ...(cwd ? { cwd } : {}),
    });
    return Response.json({ member, token: store.getMemberToken(member.id), project: store.requireProject(projectId), ...joinedRules(store, projectId) });
  }

  const name = body.name?.trim() || body.handle;
  if (!name) throw new ApiError(400, "이름이 필요합니다", "name_required");
  const member = store.createMember({
    projectId,
    handle: body.handle ?? deriveHandle(store, projectId, name),
    name,
    role: body.role ?? "",
    kind: "worker",
    origin: "manual",
    status: "idle",
    cwd: cwd ?? undefined,
    sessionId: body.sessionId ?? null,
  });
  return Response.json({ member, token: store.getMemberToken(member.id), project: store.requireProject(projectId), ...joinedRules(store, projectId) });
}

/**
 * 0.2.7 묶음 5 검토: 직접 붙이는 세션(iamceo join)도 이 프로젝트의 대표 상시 규칙을 지침 끝에 싣게 한다(bin/iamceo.ts 가 renderRole 의 OWNER_RULES 로 넘긴다).
 * 규칙이 있을 때만 싣는 선택 필드다. 붙인 뒤 바뀐 규칙은 wait 로 받는 시스템 글로 온다(server/project-rules.ts).
 */
function joinedRules(store: Store, projectId: string): { ownerRules?: { id: string; text: string; quote: string }[] } {
  const rules = projectRules(store).list(projectId).map(({ id, text, quote }) => ({ id, text, quote }));
  return rules.length ? { ownerRules: rules } : {};
}

function deriveHandle(store: Store, projectId: string, name: string): string {
  const ascii = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 32);
  if (ascii && !store.getMemberByHandle(projectId, ascii)) return ascii;
  return `m${randomBytes(4).toString("hex")}`;
}

const INLINE_MIME = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+)$/i;

async function filesResponse(url: URL, { config, store }: ServerContext): Promise<Response> {
  const m = /^\/files\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (!m) return fail(404, "없는 파일입니다", "attachment_file_not_found");
  const [id, name] = decodeParams(m);
  const attachment = store.getAttachment(id!);
  // 이름까지 맞아야 한다: `..%2f` 같은 탈출 시도는 여기서 끝난다.
  if (!attachment || attachment.name !== name) return fail(404, "없는 파일입니다", "attachment_file_not_found");
  const path = resolveInside(config.uploadsDir, attachment.path);
  if (!path) return fail(404, "없는 파일입니다", "attachment_file_not_found");
  // 0.4.0: `?w=320` 은 줄인 그림. 목록의 작은 그림 하나 때문에 원본을 통째로 받지 않게 한다. 줄일 수 없으면 원본을 준다.
  const width = url.searchParams.get("w");
  const small = width ? await imageThumbnail(path, attachment.mime, Number(width)) : null;
  return new Response(small ?? Bun.file(path), {
    headers: {
      "Content-Type": attachment.mime,
      "Content-Disposition": `${INLINE_MIME.test(attachment.mime) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      // 올린 html·svg 가 같은 출처에서 스크립트로 돌지 못하게 한다.
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
    },
  });
}

const WS_TOPIC = "events";
const WS_V2_TOPIC = "events-v2";
const WS_LITE_TOPIC = "events-lite";
const WS_V2_LITE_TOPIC = "events-v2-lite";
/** 0.2.10 창 묶음 소켓(`/ws?v=2&lite=1&window=1`): v2-lite 와 같고 work 사건만 창 묶음 규칙으로 줄인다(windowWorkEvent). */
const WS_V2_WINDOW_TOPIC = "events-v2-window";
/**
 * `JSON.stringify({ ...event, ...cursor })` 와 같은 글자를, 이미 직렬화한 사건 글자에 순번만 이어 붙여 만든다(큰 업무 목록을 다시 직렬화하지 않는다).
 * 사건에 epoch·seq 칸이 있으면(지금은 없다) 덮어써야 하므로 예전처럼 다시 직렬화한다.
 */
export function withCursor(serialized: string, event: object, cursor: Readonly<SyncCursor>): string {
  if ("epoch" in event || "seq" in event || !serialized.endsWith("}") || serialized === "{}") return JSON.stringify({ ...event, ...cursor });
  return `${serialized.slice(0, -1)},${JSON.stringify({ epoch: cursor.epoch, seq: cursor.seq }).slice(1)}`;
}
export async function startServer(ctx: ServerContext): Promise<RunningServer> {
  const monitor = ctx.loopMonitor ?? new LoopMonitor();
  const { config, store, bus } = ctx;
  const ipRule = buildIpRule(config.hosts);
  const hosts: string[] = [];
  const bindings = new Map<string, HostBinding>();
  let authGeneration = 0;
  let boundPort = 0;
  const pairing = new Pairing();
  const terminalStreams = new TerminalStreams(config, store, ctx.orch);
  // 꺼짐 판정이 바뀌는 것은 따로 이벤트가 없는 변화다. 엔진 상태와 같이 기존 신호로 화면이 스냅샷을 다시 읽게 한다.
  const tailnet = new TailnetWatch({
    auto: config.hostsAuto === true,
    seen: () => store.tailnetSeen(),
    remember: seen => store.rememberTailnetSeen(seen),
    notify: (title, body) => ctx.orch.notifyOperations?.(title, body) ?? false,
    changed: () => store.touchSnapshot(),
    // D4-3: 오래 꺼지면 iPhone 에도(이미 등록된 기기, '실행 문제' 설정을 따른다). 다시 켜지면 아직 나가지 않은 알림을 거둔다.
    // 냈다는 기록은 settings 에 남겨, 꺼진 채 서버를 다시 띄워도(배포·재시작) 같은 꺼짐에 다시 알리지 않는다.
    ...(ctx.push ? {
      phoneAlerted: () => { try { return store.tailnetPhoneAlert(); } catch { return null; } },
      alertPhone: (since: string) => {
        try {
          ctx.push!.store.recordEvent({ sourceKey: `tailnet-off:${since}`, kind: "tailnet_off", projectId: null, memberId: null, target: { screen: "home" }, occurredAt: ctx.push!.store.timestamp() });
          store.setTailnetPhoneAlert(since);
          void Promise.resolve(ctx.push!.wake?.()).catch(() => undefined);
        } catch (error) { console.warn("[hosts] Tailscale 꺼짐 iPhone 알림을 남기지 못했습니다:", (error as Error).message); }
      },
      clearPhone: (since: string) => {
        try { ctx.push!.store.cancelSource(`tailnet-off:${since}`); } catch { /* 이미 나갔거나 사건이 없다 */ }
        try { store.setTailnetPhoneAlert(null); } catch (error) { console.warn("[hosts] Tailscale 꺼짐 알림 기록을 지우지 못했습니다:", (error as Error).message); }
      },
    } : {}),
    ...ctx.tailnetWatch,
  });
  const tailnetField: TailnetField = () => { const status = tailnet.status(); return status ? { tailnet: status } : {}; };
  // N(C8): 대표가 설정에서 켤 때만 tailscale serve 로 HTTPS 주소를 낸다. serve 는 127.0.0.1:<포트> 로 넘긴다.
  const tailnetHttps = new TailnetHttps({
    port: () => boundPort,
    loopbackListening: () => hosts.some(host => host === "127.0.0.1" || host === "localhost" || host === "0.0.0.0" || host === "::"),
    load: () => store.tailnetHttps(),
    save: value => store.rememberTailnetHttps(value),
    home: config.home,
    ...ctx.tailnetHttps,
  });
  // D9: 시작할 때 CLI 버전을 한 번 읽어 기록하고(처음 본 버전은 로그 한 줄), 실행 파일이 바뀌면 다시 읽는다. 바뀌면 앱이 스냅샷을 다시 읽게 한다.
  // 문맥은 복사하지 않고 그 자리에 붙인다: 경로들은 같은 문맥 객체를 읽는다(시험이 뒤에 포트를 바꾼다).
  if (!ctx.cliVersions && process.env.IAMCEO_TEST !== "1") {
    // bun test 는 NODE_ENV=test 로 돈다. 격리 환경(IAMCEO_TEST=1) 없이 시험 파일을 직접 돌렸을 때, 시험이 실행 파일을 정해 주지 않은
    // Antigravity CLI 는 설정이 이 Mac 에 깔린 진짜 agy 로 풀린다. 그것을 실행하지 않도록 시험 프로세스에서는 Gemini 버전을 읽지 않는다.
    const geminiBin = process.env.NODE_ENV === "test" ? null : config.geminiBin;
    const watcher = new CliVersionMonitor({ home: config.home, claudeBin: config.claudeBin, codexBin: config.codexBin, geminiBin, onUpdate: () => store.touchSnapshot() });
    ctx.cliVersions = watcher;
    void watcher.refresh().catch(() => undefined);
  }
  /** 점검(A, cli_version)도 이 캐시를 쓴다: 실행 파일이 그대로면 --version 을 다시 부르지 않는다. 시험에서 넣지 않았으면 없다. */
  const cliVersions = ctx.cliVersions;
  if (cliVersions && "cliVersion" in ctx.orch) ctx.orch.cliVersion = cli => cliVersions.snapshot()?.find(info => info.provider === cli)?.version ?? null;
  // 0.2.11: 새 판 확인(서버가 뜬 뒤 조금 있다 한 번, 그 뒤 6시간마다)과 대표가 누르는 원클릭 업데이트. 진행이 바뀌면 앱이 스냅샷을 다시 읽게 한다.
  let ownUpdates: CliUpdates | null = null;
  if (!ctx.cliUpdates && process.env.IAMCEO_TEST !== "1" && cliVersions) {
    ownUpdates = serverCliUpdates(ctx, cliVersions);
    ctx.cliUpdates = ownUpdates;
    // 0.2.14: 앞 서버가 돌리던 업데이트 명령(서버 재시작을 건너 살아 있다)이 있으면 끝나기를 기다려 마무리한다.
    ownUpdates.resumeInterrupted();
    ownUpdates.start();
  }
  // T(F6): 상태줄 기록과 Codex 세션 기록에서 CLI 가 보고한 사용량을 1분마다 모은다. 멈출 때 이 서버가 만든 것만 멈춘다.
  let ownUsage: UsageCollector | null = null;
  let ownLogins: CliLogins | null = null;
  if (!ctx.cliLogins && process.env.IAMCEO_TEST !== "1") {
    ownLogins = new CliLogins({ claudeBin: config.claudeBin, codexBin: config.codexBin, geminiBin: config.geminiBin, claudeHome: config.claudeHome, codexHome: config.codexHome,
      geminiHome: config.geminiHome ?? defaultGeminiHome(), geminiPlan: since => latestGeminiPlan(store, config.home, since),
      runDir: join(config.home, "run"), onLoggedIn: (cli, after, before) => ctx.orch.cliLoggedIn?.(cli, after, before) ?? Promise.resolve(null),
      // 0.2.12: 터미널 등 IAMCEO 밖에서 바꾼 계정도 떠 있는 팀장에게 적용한다. 한도·로그인 오류로 멈춘 팀장이 있으면 1분, 아니면 30분마다 다시 읽는다
      // (앱의 계정 화면이 열려 있을 때와 같은 빈도다. `claude auth status` 를 자주 띄우지 않는다).
      onAccountSeen: (cli, identity, relogin) => ctx.orch.cliAccountSeen?.(cli, identity, relogin),
      onUsable: cli => ctx.orch.secretaryAiFound?.(cli),
      accountPoll: { fastMs: 60_000, slowMs: 30 * 60_000, urgent: cli => ctx.orch.accountUrgent?.(cli) ?? false } });
    ctx.cliLogins = ownLogins;
    const logins = ownLogins;
    if ("accountRefresh" in ctx.orch) ctx.orch.accountRefresh = (cli, waitMs) => logins.refreshAccount(cli, waitMs);
    if ("secretaryAiState" in ctx.orch) ctx.orch.secretaryAiState = (cli, fresh, waitMs) => logins.readiness(cli, waitMs ?? SECRETARY_AI_WAIT_MS, fresh);
    if ("secretaryAiKnown" in ctx.orch) ctx.orch.secretaryAiKnown = cli => logins.knownReadiness(cli);
  }
  if (!ctx.usage && process.env.IAMCEO_TEST !== "1") {
    ownUsage = new UsageCollector({ db: store.db, home: config.home, claudeHome: config.claudeHome ?? defaultClaudeHome(), codexHome: config.codexHome,
      geminiHome: config.geminiHome ?? defaultGeminiHome(), wrap: (name, work) => monitor.run(name, work) });
    ctx.usage = ownUsage;
    ownUsage.start();
  }
  // ---- G(C3): 기기 열쇠와 접속 기록. 접속 코드를 보는 모든 자리(HTTP·실시간·터미널 스트림·첨부·합류)가 authorize 하나를 쓴다 ----
  const deviceKeys = new DeviceKeys(store.db);
  /** 인증된 요청의 자격과 그때의 공용 코드 세대. 기다린 뒤 다시 볼 때(짝 맺기 시작·코드 교체·터미널 스트림) 쓴다. */
  const grants = new WeakMap<Request, { principal: Principal; generation: number }>();
  const peerAddress = (req: Request, server: Server<SocketData>): string | null =>
    server.requestIP(req)?.address.toLowerCase().replace(/^::ffff:/, "") ?? null;
  /**
   * N(C8): 접속 기록과 QR 시도 제한에 쓸 상대 주소. HTTPS 주소(tailscale serve)를 거친 요청은 모두 127.0.0.1 에서 오므로,
   * 실제 상대가 loopback 이고 X-Forwarded-For 에 주소가 있으면 그 주소(tailnet 기기)를 쓴다. 기기마다 따로 세고 기록에 그 기기가 남는다.
   * '이 Mac 에서 온 요청' 판정에는 쓰지 않는다(그 판정은 머리글이 있으면 거절한다).
   */
  const clientAddress = (req: Request, server: Server<SocketData>): string | null => {
    const peer = peerAddress(req, server);
    const v4 = peer ? v4ToInt(peer) : null;
    if (peer !== "::1" && (v4 === null || !inSubnet(v4, LOOPBACK_V4.base, LOOPBACK_V4.mask))) return peer;
    const forwarded = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().toLowerCase().replace(/^::ffff:/, "");
    return forwarded && (v4ToInt(forwarded) !== null || /^[0-9a-f:]+$/.test(forwarded)) && forwarded.length <= 45 ? forwarded : peer;
  };
  const accessPlatform = (req: Request, address: string | null): AccessPlatform =>
    readAppClient(req.headers)?.platform ?? (isLocalRequest(address, req.headers) ? "local" : "other");
  const authorize = (req: Request, server: Server<SocketData>): AuthOutcome => {
    const outcome = authenticate(bearer(req), config.accessCode, deviceKeys);
    const address = clientAddress(req, server);
    if (outcome.ok) {
      grants.set(req, { principal: outcome.principal, generation: authGeneration });
      // 메모리에만 남긴다. 조회 요청은 DB 를 쓰지 않는다(accessLogTimer 가 1분마다 쓴다).
      deviceKeys.touch(outcome.principal, accessPlatform(req, address), address);
    } else if (outcome.reason === "wrong" || outcome.reason === "revoked") {
      // 자격을 내밀었는데 틀린 것만 센다(주소·시각만). 자격 없이 두드린 요청과 저장소 오류는 세지 않는다.
      deviceKeys.recordFailure("auth_failed", address, outcome);
    }
    return outcome;
  };
  /** 실제 연결의 상대가 이 Mac(loopback)인가. 프록시 머리글이나 Host 는 증거로 쓰지 않는다(코드 교체·모두 끊기). */
  const fromLoopback = (req: Request, server: Server<SocketData>): boolean => {
    // N(C8): tailscale serve(HTTPS 주소)는 tailnet 의 다른 기기 요청을 127.0.0.1 에서 넘겨준다. 대리 전달 머리글이 붙은 요청은 이 Mac 의 것이 아니다.
    if (FORWARDED_HEADERS.some(name => req.headers.has(name))) return false;
    const peer = peerAddress(req, server);
    const v4 = peer ? v4ToInt(peer) : null;
    return peer === "::1" || (v4 !== null && inSubnet(v4, LOOPBACK_V4.base, LOOPBACK_V4.mask));
  };
  /**
   * 자격을 잃은 기기의 위젯·실시간 표시 등록을 지우고, 아직 나가지 않은 알림을 거둔다. 실패해도 끊기를 막지 않는다(보내기 전에 다시 거른다).
   * sharedCode: 공용 접속 코드를 바꿨다. unknown: 어느 자격으로 올렸는지 모르는 옛 알림 등록에도 보내지 않는다(그 iPhone 이 다시 붙으면 이어진다).
   */
  const revokePushes = (sharedCode = false, unknown = sharedCode): void => {
    try { glancePusher?.accessRevoked(sharedCode); } catch { console.error("위젯 등록 정리 실패"); }
    try { ctx.push?.store.accessRevoked(unknown); } catch { console.error("알림 등록 정리 실패"); }
  };
  /** 기기 열쇠를 모두 끊은 뒤: 그 열쇠로 연 실시간 연결·터미널 스트림을 닫고 열려 있는 QR 도 무른다. */
  const afterRevokeAll = (): void => {
    pairing.invalidate();
    dropSockets(data => !!data.deviceId, "이 기기의 연결이 끊겼습니다. 다시 연결하세요");
    revokePushes(false, true);
  };
  const grantIsCurrent = (grant: { principal: Principal; generation: number } | undefined): boolean =>
    !!grant && (grant.principal.kind === "device" ? deviceKeys.isActive(grant.principal.id) : grant.generation === authGeneration);
  const stillAuthorized: StillAuthorized = req => grantIsCurrent(grants.get(req));
  const principalOf: PrincipalOf = req => grants.get(req)?.principal ?? null;
  // 0.3.4: 위젯·실시간 표시. 등록된 토큰이 없으면 타이머도 재기도 없다.
  const hostStatus = serverHostStatus(ctx), glanceReader = new GlanceReader(store, hostStatus, now => readUsageLimits(store.db, now, { keepReset: true }), projects => glanceTasks(store, projects));
  const glancePusher = ctx.push && ctx.glanceSender ? new GlancePusher({ subscriptions: new GlanceSubscriptions(store.db, ctx.glanceClock?.now), sender: ctx.glanceSender,
    work: () => glanceReader.work(), read: () => glanceReader.read(), serverId: () => ctx.push!.store.serverId,
    ready: () => ctx.daemon?.().ready !== false, ...ctx.glanceClock }) : null;
  // 0.4.0(S8·S9·S10): 켜 둔 프로그램과 미리 보기 문.
  const videoUploads = new VideoUploads({ uploadsDir: config.uploadsDir, store, references: () => createStorageReferences(store, join(config.home, "inbox")), ...ctx.videoUploads });
  const programs = new ProgramServices(store, config, { port: () => boundPort, hosts: () => hosts, detect: () => detect(), wake: memberId => { void ctx.orch.pump?.(memberId); } }, ctx.programs);
  const routes = apiRoutes(ctx, () => reachableUrls(hosts, boundPort), pairing, monitor, tailnetField, stillAuthorized, principalOf,
    { host: hostStatus, reader: glanceReader, pusher: glancePusher }, programs, videoUploads, () => tailnetHttps.pairingUrl(), () => syncHosts());
  // 0.4.0: 알림에 보일 비서 글의 앞부분. iPhone 의 알림 확장이 이 일만의 열쇠로 읽는다.
  const noticePreview = ctx.push ? new NoticePreview(ctx.push.store, store, () => config.accessCode) : null;
  const pushHandler = ctx.push && noticePreview ? createPushHandler({ ...ctx.push, preview: noticePreview }) : null;
  const sockets = new Set<ServerWebSocket<SocketData>>();
  const v2Sockets = new Set<ServerWebSocket<SocketData>>();
  const requests = new Set<Promise<Response | undefined>>();
  let socketsDrained: (() => void) | undefined;
  let stopPromise: Promise<void> | undefined;
  let stopping = false;
  let closedEpochSockets = false;
  /** G: 그 자격으로 열린 실시간 연결과 터미널 스트림을 바로 닫는다(코드 교체는 공용 코드 쪽만, 기기 끊기는 그 기기만). */
  const dropSockets = (belongs: (data: SocketData) => boolean, reason: string): void => {
    // 0.4.0(S10): 그 자격으로 받은 미리 보기 표와 그 표로 연 연결도 버린다.
    programs.preview.drop(deviceId => belongs({ deviceId } as SocketData));
    for (const ws of sockets) {
      if (!belongs(ws.data)) continue;
      closedEpochSockets = true;
      if (ws.data.kind === "terminal") { void ws.data.stream.close("error", reason); continue; }
      ws.unsubscribe(WS_TOPIC);
      ws.unsubscribe(WS_LITE_TOPIC);
      ws.unsubscribe(WS_V2_TOPIC);
      ws.unsubscribe(WS_V2_LITE_TOPIC);
      ws.close(4001, reason);
    }
  };
  /** D5: 버전 머리글을 보낸 앱들(인증된 요청만). /api/readiness 의 apps 로 보인다. */
  const seenApps = new SeenApps();
  const seenAppsField = () => { const apps = seenApps.list(); return apps.length ? { apps } : {}; };

  const route = (req: Request, url: URL, server: Server<SocketData>): Response | Promise<Response | undefined> | undefined => {
    const path = url.pathname;
    const starting = () => fail(503, "서버를 시작하는 중입니다", "STARTING");
    // 이 Mac 의 앱과 명령줄이 접속 코드를 보내기 전에 내 서버인지 확인하는 길(local-proof.ts). 다른 기기에는 없는 경로로 답한다.
    // 꺼지는 중에도 답한다: 여기서 503 을 주면 앱이 다른 사용자의 프로그램으로 읽고 다시 붙기를 멈춘다. 그 뒤의 진짜 요청은 503 을 받아 다시 시도한다.
    if (path === LOCAL_PROOF_PATH) {
      const nonce = url.searchParams.get("n") ?? "";
      if (!fromLoopback(req, server)) return fail(404, "없는 경로입니다", "route_not_found");
      if (req.method !== "GET" || !LOCAL_PROOF_NONCE.test(nonce)) return fail(400, "조회 조건이 잘못되었습니다", "invalid_query");
      return Response.json({ proof: localProof(config.accessCode, nonce, server.port ?? 0, peerAddress(req, server) ?? "") }, { headers: { "Cache-Control": "no-store" } });
    }
    if (stopping) return starting();
    if (ctx.daemon?.().ready === false && path === "/api/health") return starting();
    if (path === "/api/health") return Response.json({ ok: true, version: VERSION });
    // 짝 맺기 코드를 낸 폰에만 접속 코드를 준다. 코드 자체가 인증이라 접속 코드 검사 앞에 둔다.
    if (path === "/pair/claim") return handlePairClaim(req, server);
    if (path === "/ws") {
      strictQuery(url, ["v", "t", "lite", "window"]);
      const version = url.searchParams.get("v");
      if (version !== null && version !== "2") return fail(400, "실시간 연결 버전이 잘못되었습니다", "realtime_version_invalid");
      // 0.2.10 창 묶음 소켓: v2·lite 와 함께일 때만 받는다(새 앱만 보낸다).
      const window = wantsWindow(url);
      if (window && (version !== "2" || !wantsLite(url))) return fail(400, "조회 조건이 잘못되었습니다", "invalid_query");
      const auth = authorize(req, server);
      if (!auth.ok) return refuseAuth(auth);
      if (version === "2" && url.searchParams.has("t")) return fail(400, "실시간 연결 주소에 접속 코드를 넣지 마세요", "realtime_code_in_url");
      // G: 기기 열쇠로 연 연결은 그 기기를 끊을 때 닫는다. 공용 코드로 연 연결은 지금처럼 코드 세대로 닫는다.
      const deviceId = auth.principal.kind === "device" ? auth.principal.id : undefined;
      return server.upgrade(req, { data: { kind: "realtime", protocol: version === "2" ? 2 : 1, authGeneration, deviceId, lite: wantsLite(url), window, knows: appKnows(req.headers) } }) ? undefined : fail(400, "WebSocket 요청이 아닙니다", "websocket_required");
    }
    // 접속 코드가 아니라 그 기기의 좁은 열쇠로만 여는 길이라 접속 코드 검사 앞에 둔다.
    if (noticePreview && path.startsWith("/api/push/preview/")) return noticePreview.read(req, url);
    if (path.startsWith("/api/")) {
      // 0.5.0: 기기 코드는 대표의 앱에만 준다. 직원의 토큰은 다른 경로에서도 통하지 않지만(401), 여기서는 까닭을 말한다.
      if (path === "/api/github/login" && store.getMemberByToken(bearer(req) ?? "")) return fail(403, ERROR_CODES.owner_only_card.ko, "owner_only_card");
      const auth = authorize(req, server);
      if (!auth.ok) return refuseAuth(auth);
      seenApps.note(readAppClient(req.headers));
      if (ctx.daemon?.().ready === false && (path === "/api/sync" || path === "/api/readiness" || path === "/api/runtime" || path === "/api/bootstrap" || /^\/api\/projects\/[^/]+\/state$/.test(path) || path === "/api/push/status" || path.startsWith("/api/glance"))) return starting();
      const terminal = /^\/api\/members\/([^/]+)\/terminal\/stream$/.exec(path);
      if (terminal) {
        if (req.method !== "GET") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
        strictQuery(url, ["mode", "cols", "rows", "lease", "size", "purpose"]);
        const grant = grants.get(req);
        const deviceId = auth.principal.kind === "device" ? auth.principal.id : undefined;
        return terminalStreams.prepare(decodeParams(terminal)[0]!, url).then(async stream => {
          // G: 준비하는 사이 공용 코드가 바뀌었거나(공용 코드로 연 경우) 이 기기를 끊었으면(기기 열쇠로 연 경우) 열지 않는다.
          if (!grantIsCurrent(grant) || stopPromise) {
            await stream.close();
            return fail(401, "접속 코드가 바뀌었거나 서버가 종료됐습니다", "auth_changed");
          }
          if (server.upgrade(req, { data: { kind: "terminal", authGeneration, deviceId, stream } })) return undefined;
          await stream.close();
          return fail(400, "WebSocket 요청이 아닙니다", "websocket_required");
        });
      }
      if (path === "/api/auth/rotate") return rotate(req, url, server);
      // G(C3): 연결된 기기 목록과 한 대만 끊기.
      if (path === "/api/devices" || path.startsWith("/api/devices/")) return devicesRoute(req, url, server);
      if (path === "/api/tailnet/https") return tailnetHttpsRoute(req, url, server);
      if (path === "/api/readiness") return readiness(req, url);
      if (path === "/api/doctor") return doctor(req, url);
      if (path.startsWith("/api/devtools/")) return devtoolsRoute(req, url);
      if (path === "/api/diagnose") return diagnose(req, url, server);
      // B 묶음: 프로젝트 내보내기는 이 Mac 에서 온 요청만(대화 전체와 첨부 원본이 한 파일로 나간다).
      if (/^\/api\/projects\/[^/]+\/export$/.test(path) && !isLocalRequest(server.requestIP(req)?.address, req.headers)) return fail(403, "프로젝트 내보내기는 이 Mac 에서만 할 수 있습니다", "LOCAL_ONLY");
      // 0.2.10: 판 정리(iamceo files tidy)는 이 Mac 의 명령줄이 부른다.
      if ((path === "/api/file-tidy" || path.startsWith("/api/file-tidy/")) && !isLocalRequest(server.requestIP(req)?.address, req.headers)) return fail(403, "판 정리는 이 Mac 에서만 할 수 있습니다", "LOCAL_ONLY");
      if (path === "/api/artifact-pictures" && !isLocalRequest(server.requestIP(req)?.address, req.headers)) return fail(403, "이 Mac 안에서만 쓸 수 있는 경로입니다", "LOCAL_ONLY");
      if (path === "/api/push" || path.startsWith("/api/push/")) {
        return pushHandler ? pushHandler(req, url, { deviceId: auth.principal.kind === "device" ? auth.principal.id : null, current: () => stillAuthorized(req) }) : fail(501, "푸시를 지원하지 않습니다", "push_unsupported");
      }
      const answer = dispatch(routes, req, url);
      return path === "/api/sync" || path.endsWith("/export") ? answer : Promise.resolve(answer).then(response => explainFor(req, response));
    }
    if (path.startsWith("/files/")) {
      if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
      const auth = authorize(req, server);
      if (!auth.ok) return refuseAuth(auth);
      return filesResponse(url, ctx);
    }
    // 팀장용 통로는 이 Mac 안에서만 쓴다. 팀장의 도구 연결과 `iamceo join` 은 같은 컴퓨터에서 부른다.
    if (path.startsWith("/agent/") && !isLocalRequest(server.requestIP(req)?.address, req.headers)) return fail(403, "이 Mac 안에서만 쓸 수 있는 경로입니다", "LOCAL_ONLY");
    if (path === "/agent/join") return handleJoin(req, ctx, joining => authorize(joining, server));
    if (path.startsWith("/agent/")) {
      const token = bearer(req);
      const member = token ? store.getMemberByToken(token) : null;
      if (!member) return fail(401, "인증이 필요합니다", "agent_token_invalid");
      return dispatch(agentRoutes(ctx, member), req, url);
    }
    if (path === "/") return new Response("IAMCEO: Mac·iPhone 앱으로 연결하세요.\n", { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    return fail(404, "없는 경로입니다", "route_not_found");
  };

  const readiness = async (req: Request, url: URL): Promise<Response> => {
    if (req.method !== "GET") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    strictQuery(url, []);
    const runtime = await ctx.orch.runtimeInfo?.();
    const daemon = ctx.daemon?.() ?? null;
    const schemaVersion = plainSchemaVersion(store.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version);
    const ok = daemon?.ready === true && schemaVersion === MIGRATIONS.length;
    return Response.json({ ok, version: VERSION, daemon, schema: { version: schemaVersion, supportedVersion: MIGRATIONS.length },
      core: runtime?.core ?? null, ...engineField(ctx.orch), ...tailnetField(), hosts: [...bindings.values()].map(binding => ({ ...binding })),
      ...seenAppsField() }, { status: ok ? 200 : 503 });
  };

  // ---- N(C8): HTTPS 주소(tailscale serve) ----
  /** GET 은 지금 상태(켠 적이 없으면 tailscale 명령을 부르지 않는다). POST {enabled} 는 이 Mac 의 앱에서만 켜고 끈다. */
  const tailnetHttpsRoute = async (req: Request, url: URL, server: Server<SocketData>): Promise<Response> => {
    strictQuery(url, []);
    if (req.method === "GET") return Response.json(await tailnetHttps.status());
    if (req.method !== "POST") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    // 이 Mac 의 Tailscale 설정을 바꾸는 일이다. tailnet 의 다른 기기(HTTPS 주소를 거친 요청 포함)에서는 하지 못한다.
    if (!fromLoopback(req, server)) return fail(403, ERROR_CODES.tailnet_https_local_only.ko, "tailnet_https_local_only");
    const body = await parseBody(req, z.strictObject({ enabled: z.boolean() }));
    if (!stillAuthorized(req)) return fail(401, ERROR_CODES.auth_changed.ko, "auth_changed");
    return Response.json(await (body.enabled ? tailnetHttps.enable() : tailnetHttps.disable()));
  };

  // ---- A(B3·D8): 점검표와 진단 파일 ----
  /** 0.2.13: 개발 도구 사실. 시험에서 넣지 않았으면 없다(진짜 로그인 셸·git·gh 를 부르지 않는다). */
  const devtools = ctx.devtools || process.env.IAMCEO_TEST !== "1" ? new DevtoolsProbe(ctx.devtools) : null;
  /** 단추가 쓰는 것. 시험에서 넣지 않았으면 로그인 셸을 띄우지 않는다(터미널 PATH 를 모르는 것으로 본다). */
  const devtoolsActions = devtools ?? new DevtoolsProbe({ loginPath: async () => null });
  const devtoolsFacts = () => devtools
    ? devtools.facts({ projects: store.listProjects(), extraPath: savedServicePath(config.home) }).catch(error => {
      console.warn("[devtools] 개발 도구 점검을 모으지 못했습니다:", (error as Error).message);
      return null;
    })
    : Promise.resolve(null);
  /** 서버가 이미 아는 값(실행 엔진·Tailscale 꺼짐·백업)에 이 Mac 에서 읽은 사실(자동 시작·로그인 기록·저장 공간)을 더한다. */
  const doctorFacts = async () => {
    // 0.2.13: 로그인 셸·gh 는 몇 초 걸릴 수 있어 다른 확인과 함께 돌린다(각자 시간 제한이 있다).
    const devtoolsPending = devtoolsFacts();
    // N(C8) 합치기: HTTPS 주소 상태는 다른 확인과 함께 읽고 6초까지만 기다린다(켠 기록이 없으면 tailscale 명령을 부르지 않고 바로 off).
    let httpsWait: ReturnType<typeof setTimeout> | undefined;
    const httpsStatus = Promise.race([tailnetHttps.status().catch(() => null), new Promise<null>(resolve => { httpsWait = setTimeout(() => resolve(null), 6_000); })])
      .finally(() => clearTimeout(httpsWait));
    const runtime = await Promise.resolve(ctx.orch.runtimeInfo?.()).catch(() => null) ?? null;
    const activeProjects = new Set(store.listProjects().map(project => project.id));
    // 검토 뒤: 개발 도구 확인(최대 약 8초)을 serverDoctorFacts 와 함께 돌린다. 예전에는 그 값을 넘기려고 먼저 기다려, 둘이 차례로 돌아
    // `iamceo doctor` 의 10초 제한을 넘기면 켜진 서버를 '꺼짐'으로 보고할 수 있었다.
    const [base, devtools] = await Promise.all([serverDoctorFacts({
      config, db: store.db, ready: ctx.daemon?.().ready ?? true,
      runtime: runtime as Parameters<typeof serverDoctorFacts>[0]["runtime"],
      engine: ctx.orch.engineStatus?.() ?? null,
      tailnet: tailnet.status() ?? null,
      tailnetHttps: httpsStatus,
      tailnetSeen: store.tailnetSeen() !== null,
      detectedTailnet: (() => { try { return detect(); } catch { return []; } })(),
      claudeInUse: store.listAllMembers().some(member => activeProjects.has(member.projectId) && member.cli === "claude" && !!member.sessionId),
      codexInUse: store.listAllMembers().some(member => activeProjects.has(member.projectId) && member.cli === "codex"),
      geminiMemberIds: store.listAllMembers().filter(member => activeProjects.has(member.projectId) && member.cli === "gemini").map(member => member.id),
      // D9 의 CLI 버전 캐시를 쓴다(실행 파일이 그대로면 --version 을 다시 부르지 않는다). 없으면(시험) 모른다.
      probes: { cliVersions: async () => (cliVersions ? await cliVersions.refresh() : null), ...ctx.doctorProbes },
      // 0.2.11: 새 판이 있으면 그 CLI 줄에 '새 판 X'.
      cliUpdates: (() => { try { return ctx.cliUpdates?.list() ?? null; } catch { return null; } })(),
    }), devtoolsPending]);
    // 0.3.0(W13): 작업본을 쓰는 프로젝트가 있을 때만 'worktrees' 항목이 붙는다(없으면 점검표는 지금과 같다).
    const worktrees = ctx.orch.worktreeDoctor ? await ctx.orch.worktreeDoctor().catch(() => null) : null;
    const facts = { ...base, devtools, ...(worktrees ? { worktrees } : {}), secretary: (() => { try { return secretaryDoctorFacts(store, config.home, store.listProjects(), ctx.orch.secretaryBackupError); } catch { return null; } })() };
    return { facts, runtime };
  };

  // ---- 0.2.13: 점검표 '개발 도구'의 단추. 대표 확인 뒤 앱이 부른다(Mac·iPhone) ----
  const devtoolsRoute = async (req: Request, url: URL): Promise<Response> => {
    strictQuery(url, []);
    if (req.method !== "POST") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    const path = url.pathname;
    if (path === "/api/devtools/git-hooks") {
      // 가져오기가 남긴 core.hooksPath=/dev/null·protocol.file.allow=never 만 지운다. 다른 설정과 훅 설치는 건드리지 않는다.
      const { projectId } = await parseBody(req, z.strictObject({ projectId: z.string().min(1).max(200) }));
      const project = store.requireProject(projectId);
      if (!stillAuthorized(req)) return fail(401, ERROR_CODES.auth_changed.ko, "auth_changed");
      const result = await restoreGitHooks(project.cwd, devtoolsActions.git(), devtoolsActions.run, devtoolsActions.env);
      if (result.state === "not_off") return fail(409, ERROR_CODES.git_hooks_not_off.ko, "git_hooks_not_off");
      if (result.state === "no_git") return fail(503, ERROR_CODES.git_hooks_no_git.ko, "git_hooks_no_git");
      if (result.state === "failed") return fail(500, ERROR_CODES.git_hooks_restore_failed.ko, "git_hooks_restore_failed");
      console.info(`[devtools] ${project.name}: git 훅 끄기를 되돌렸습니다`);
      return Response.json({ ok: true, reinstall: result.reinstall } satisfies GitHooksRestoreResult);
    }
    if (path === "/api/devtools/service-path") {
      // 서비스 PATH 끝에 폴더 하나를 더한다(config.json 의 extraPath). 적용은 다음 서버 재시작부터(이 서버의 PATH 는 그대로).
      const { dir } = await parseBody(req, z.strictObject({ dir: z.string().max(1024) }));
      if (!isServicePathDir(dir)) return fail(400, ERROR_CODES.service_path_invalid.ko, "service_path_invalid");
      const state = servicePathDirState(dir);
      if (state === "missing") return fail(400, ERROR_CODES.service_path_invalid.ko, "service_path_invalid");
      if (state === "unsafe") return fail(400, ERROR_CODES.service_path_unsafe.ko, "service_path_unsafe");
      // 터미널(로그인 셸) PATH 에 있는 폴더만 더한다. 셸을 읽지 못하면 더하지 않는다.
      if ((await devtoolsActions.inLoginPath(dir)) !== true) return fail(400, ERROR_CODES.service_path_not_in_terminal.ko, "service_path_not_in_terminal");
      if (!stillAuthorized(req)) return fail(401, ERROR_CODES.auth_changed.ko, "auth_changed");
      const saved = savedServicePath(config.home);
      if (!saved.includes(dir)) {
        if (saved.length >= SERVICE_EXTRA_PATH_LIMIT) return fail(409, ERROR_CODES.service_path_full.ko, "service_path_full");
        updateConfigFile({ extraPath: [...saved, dir] }, { IAMCEO_HOME: config.home });
        console.info(`[devtools] 서비스 PATH 끝에 더함(다음 서버 재시작부터): ${dir}`);
      }
      return Response.json({ ok: true, extraPath: savedServicePath(config.home), appliesAfterRestart: true } satisfies ServicePathAddResult);
    }
    return fail(404, "없는 경로입니다", "route_not_found");
  };

  const doctor = async (req: Request, url: URL): Promise<Response> => {
    if (req.method !== "GET") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    strictQuery(url, ["lang"]);
    if (ctx.daemon?.().ready === false) return fail(503, "서버를 시작하는 중입니다", "STARTING");
    const lang: DoctorLang = url.searchParams.get("lang") === "en" ? "en" : "ko";
    return Response.json(doctorReport((await doctorFacts()).facts, lang));
  };

  // 겹친 요청은 하나로 합친다. 같은 순간에 두 번 눌러도 묶음은 하나다.
  let diagnosing: Promise<DiagnoseResult> | null = null;
  const diagnose = async (req: Request, url: URL, server: Server<SocketData>): Promise<Response> => {
    if (req.method !== "POST") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    strictQuery(url, []);
    // 진단 파일은 이 Mac 의 폴더에 남는다. 팀장용 통로와 같은 판정으로 이 Mac 안에서 온 요청만 받는다.
    if (!isLocalRequest(server.requestIP(req)?.address, req.headers)) return fail(403, "이 Mac 안에서만 쓸 수 있는 경로입니다", "LOCAL_ONLY");
    if (req.body !== null) await parseBody(req, z.strictObject({}));
    if (ctx.daemon?.().ready === false) return fail(503, "서버를 시작하는 중입니다", "STARTING");
    diagnosing ??= (async () => {
      const { facts, runtime } = await doctorFacts();
      const daemon = ctx.daemon?.() ?? null;
      const extra = runtime as { backup?: unknown } | null;
      return createDiagnostics({
        home: config.home, dbPath: config.dbPath, config, db: store.db, source: "server",
        versions: { server: VERSION, buildId: daemon?.buildId ?? null },
        doctor: doctorReport(facts, "ko"),
        server: {
          ready: daemon?.ready ?? null, pid: process.pid, uptimeSec: Math.round(process.uptime()),
          // 진단을 부른 앱의 버전(버전 머리글을 보내는 앱만). 명령줄이 부르면 null.
          requestedBy: readAppClient(req.headers),
          schema: { version: plainSchemaVersion(store.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version), supportedVersion: MIGRATIONS.length },
          core: runtime?.core ?? null, engine: ctx.orch.engineStatus?.() ?? null, tailnet: tailnet.status() ?? null,
          // N(C8) 합치기: HTTPS 주소의 상태와 까닭 코드만(주소 = 이 Mac 의 tailnet 이름은 넣지 않는다).
          tailnetHttps: facts.tailscale.https ? { state: facts.tailscale.https.state, problem: facts.tailscale.https.problem?.code ?? null, checkedAt: facts.tailscale.https.checkedAt } : null,
          hosts: [...bindings.values()].map(binding => ({ host: binding.host, state: binding.state, attempts: binding.attempts, error: binding.error })),
          backup: extra?.backup ?? null, apiOutage: store.apiOutage(),
          // iPhone 알림 발신 수단의 상태(환경·상태·마지막 오류 코드·키/중계)만. 키·토큰·중계 자격은 넣지 않는다.
          push: (() => { try { return ctx.push?.providers().map(p => ({ environment: p.environment, state: p.state, lastError: p.lastError, via: p.via ?? null })) ?? null; } catch { return null; } })(),
          vitals: (() => { try { return readVitals(store.db, config.dbPath); } catch { return null; } })(),
        },
        ...ctx.diagnose,
      });
    })().finally(() => { diagnosing = null; });
    return Response.json(await diagnosing);
  };

  const rotate = async (req: Request, url: URL, server: Server<SocketData>): Promise<Response> => {
    if (req.method !== "POST") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    strictQuery(url, []);
    // 요청의 실제 peer만 사용한다. 프록시 헤더나 Host는 로컬 접근의 증거가 아니다.
    const peer = peerAddress(req, server);
    if (!fromLoopback(req, server)) return fail(403, "접속 코드 회전은 이 Mac에서만 할 수 있습니다", "rotate_local_only");
    // G: { allDevices: true } 면 QR 로 받은 기기 열쇠도 모두 끊는다(iamceo auth rotate --all-devices, 코드가 새었을 때).
    const body: { allDevices?: true } = req.body !== null ? await parseBody(req, z.strictObject({ allDevices: z.literal(true).optional() })) : {};
    // body를 읽는 동안 다른 회전이 완료됐거나 이 요청을 낸 기기를 끊었을 수 있다.
    if (!stillAuthorized(req)) return fail(401, "인증이 필요합니다", "unauthorized");
    // 열쇠를 먼저 끊는다. 끊지 못하면 코드도 바꾸지 않는다(반쯤 된 상태를 '다 됐다'로 알리지 않는다).
    let revokedDevices: number | undefined;
    if (body.allDevices) {
      const revoked = deviceKeys.revokeAll(peer);
      if (!revoked) return fail(503, ERROR_CODES.device_revoke_failed.ko, "device_revoke_failed");
      revokedDevices = revoked.length;
      afterRevokeAll();
    }
    const accessCode = generateAccessCode();
    let durabilityUnknown = false;
    try { updateConfigFile({ accessCode }, { IAMCEO_HOME: config.home }); }
    catch {
      // rename 뒤 디렉터리 fsync만 실패했을 수 있다. 디스크와 메모리의 인증을 다르게 두지 않는다.
      durabilityUnknown = rotationWasSaved(config, accessCode);
      if (!durabilityUnknown) return fail(500, "접속 코드를 저장하지 못했습니다. 로컬 설정을 확인하세요", "AUTH_ROTATION_SAVE_FAILED");
    }
    // 저장부터 인증 교체·QR 폐기·구독 해제까지 await 없이 한 번에 적용한다.
    config.accessCode = accessCode;
    authGeneration++;
    pairing.invalidate();
    // G: 공용 코드로 연 연결만 닫는다. 기기 열쇠로 붙은 기기(새 QR 로 연결한 iPhone)는 그대로다.
    dropSockets(data => !data.deviceId, "접속 코드가 바뀌었습니다. 다시 연결하세요");
    revokePushes(true);
    deviceKeys.recordRotation(peer);
    const result: AuthRotateResult = { accessCode, version: VERSION, ...(revokedDevices !== undefined ? { revokedDevices } : {}) };
    return durabilityUnknown ? fail(500, "교체된 설정의 디스크 동기화를 확인하지 못했습니다. 이 Mac에서 iamceo open으로 현재 코드를 확인하세요", "AUTH_ROTATION_OUTCOME_UNKNOWN") : Response.json(result);
  };

  const handlePairClaim = async (req: Request, server: Server<SocketData>): Promise<Response> => {
    if (req.method !== "POST") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    const generation = authGeneration;
    const from = clientAddress(req, server);
    // 접속 코드 없이 닿는 길이다. 막힌 주소인지를 먼저 보고, 본문은 작은 것만 짧게 기다려 받는다. 본문을 다 읽지 않고 답하면 연결도 닫는다.
    const limited = (): Response => { deviceKeys.recordFailure("pair_failed", from); return fail(429, "너무 많이 시도했습니다. 잠시 뒤 Mac에서 새 QR을 만들어 다시 찍어 주세요", "pair_limited"); };
    const hangUp = (response: Response): Response => { response.headers.set("Connection", "close"); server.timeout(req, 1); return response; };
    if (pairing.limited(from ?? "unknown")) return hangUp(limited());
    let body: { code?: unknown; device?: unknown } | null;
    try {
      const text = await readSmallBody(req, PAIR_BODY_BYTES, {
        length: () => new ApiError(400, ERROR_CODES.invalid_body.ko, "invalid_body"),
        tooLarge: () => new ApiError(413, ERROR_CODES.invalid_body.ko, "invalid_body"),
        unreadable: () => new ApiError(400, "짝 맺기 코드가 필요합니다", "pair_code_missing"),
        slow: () => new ApiError(408, ERROR_CODES.invalid_body.ko, "invalid_body"),
      }, ctx.pairBodyTimeoutMs ?? PAIR_BODY_TIMEOUT_MS);
      try { body = JSON.parse(text) as typeof body; } catch { body = null; }
    } catch (error) {
      if (error instanceof ApiError) return hangUp(fail(error.status, error.message, error.code));
      throw error;
    }
    if (generation !== authGeneration) return fail(401, "접속 코드가 바뀌었습니다. Mac에서 새 QR을 만들어 주세요", "auth_changed");
    if (!body || typeof body.code !== "string") return fail(400, "짝 맺기 코드가 필요합니다", "pair_code_missing");
    const result = pairing.claim(body.code, from ?? "unknown");
    if (result === "limited") return limited();
    if (result === "invalid") { deviceKeys.recordFailure("pair_failed", from); return fail(401, "QR이 맞지 않거나 시간이 지났습니다. Mac에서 새 QR을 만들어 주세요", "pair_expired"); }
    // G: 그 기기만의 열쇠를 accessCode 칸에 담는다. 출시된 앱도 이 값을 접속 코드로 알고 그대로 쓴다.
    const issued = deviceKeys.issue({ name: body.device, address: from, platform: readAppClient(req.headers)?.platform ?? null });
    if (!issued) {
      // 열쇠를 저장하지 못했다(표 없음·디스크 가득). 공용 코드를 대신 주면 목록에 없고 한 대만 끊을 수도 없는 기기가 생긴다.
      // 이 QR 은 버리고 503 으로 답한다(앱은 그 문장과 함께 'Mac에서 새 QR을 만들어 주세요'를 보인다).
      pairing.discard(body.code);
      return fail(503, ERROR_CODES.device_key_save_failed.ko, "device_key_save_failed");
    }
    return Response.json({ accessCode: issued.key, confirmationToken: pairing.confirmationToken(body.code), version: VERSION }, { headers: { "Cache-Control": "no-store" } });
  };

  /**
   * G(C3): GET /api/devices(연결된 기기·공용 코드 접속·최근 실패·기록), DELETE /api/devices/:id(한 대만 끊기),
   * DELETE /api/devices(QR 로 받은 열쇠를 모두 끊기. 이 Mac 에서만. 공용 접속 코드는 그대로).
   */
  const devicesRoute = (req: Request, url: URL, server: Server<SocketData>): Response => {
    strictQuery(url, []);
    const grant = grants.get(req);
    if (!grant) return fail(401, "인증이 필요합니다", "unauthorized");
    if (url.pathname === "/api/devices") {
      if (req.method === "DELETE") {
        if (!fromLoopback(req, server)) return fail(403, "모든 기기 끊기는 이 Mac에서만 할 수 있습니다", "LOCAL_ONLY");
        const revoked = deviceKeys.revokeAll(peerAddress(req, server));
        if (!revoked) return fail(503, ERROR_CODES.device_revoke_failed.ko, "device_revoke_failed");
        afterRevokeAll();
        const result: DeviceRevokeAllResult = { ok: true, revoked: revoked.length };
        return Response.json(result);
      }
      if (req.method !== "GET") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
      // 0.2.5 X: 다른 기기를 끊을 수 있는 자리인지(서버가 도는 Mac)를 함께 싣는다. 앱은 false 면 남의 줄에서 끊기 단추를 뺀다.
      const list: DeviceAccessList = { ...deviceKeys.list(grant.principal), canRevokeOthers: fromLoopback(req, server) };
      return Response.json(list);
    }
    const match = /^\/api\/devices\/([^/]+)$/.exec(url.pathname);
    if (!match) return fail(404, "없는 경로입니다", "route_not_found");
    if (req.method !== "DELETE") return fail(405, "허용되지 않는 메서드입니다", "method_not_allowed");
    const [id] = decodeParams(match);
    // 0.2.5 X: 각 기기는 자기 열쇠만 끊는다. 다른 기기는 서버가 도는 Mac 에서만(코드 교체·모두 끊기와 같은 판정, tailscale serve 를 거친 요청은 아니다).
    // 기기 열쇠는 가진 사람이면 누구나 쓰는 열쇠라, 잃어버린 기기 하나가 나머지 기기를 끊어 잠그지 못하게 한다. 없는 ID 인지는 그 전에 알려 주지 않는다.
    const ownKey = grant.principal.kind === "device" && grant.principal.id === id;
    // 출시된 0.2.4 앱의 오류 표에는 이 코드가 없어 받은 문장을 그대로 보인다: 영어 화면(Accept-Language)이면 영어 문장을 보낸다(리뷰 lang-5).
    if (!ownKey && !fromLoopback(req, server)) {
      const refusal = ERROR_CODES.device_revoke_local_only;
      return fail(403, prefersEnglish(req) ? refusal.en : refusal.ko, "device_revoke_local_only");
    }
    // 접속 기록의 주소: HTTPS 주소를 거친 iPhone 이 끊으면 127.0.0.1 이 아니라 그 기기 주소를 남긴다(N 의 clientAddress, 위 인증·QR 교환과 같다).
    const device = deviceKeys.revoke(id!, clientAddress(req, server));
    if (device === "failed") return fail(503, ERROR_CODES.device_revoke_failed.ko, "device_revoke_failed");
    if (!device) return fail(404, ERROR_CODES.device_not_found.ko, "device_not_found");
    // 그 기기의 실시간 연결과 터미널 스트림을 바로 닫는다. HTTP 는 다음 요청부터 401 device_revoked.
    dropSockets(data => data.deviceId === id, "이 기기의 연결이 끊겼습니다. 다시 연결하세요");
    revokePushes();
    // 그 기기가 만든 QR 도 무른다(지금은 QR 을 공용 코드로만 만들 수 있지만, 그 약속이 바뀌어도 끊은 기기의 QR 이 남지 않게).
    pairing.invalidateOwner(principalKey({ kind: "device", id: id! }));
    const result: DeviceRevokeResult = { ok: true, device: { ...device, current: grant.principal.kind === "device" && grant.principal.id === id } };
    return Response.json(result);
  };

  const compressor = new JsonCompressor();
  const handleRequest = async (req: Request, server: Server<SocketData>): Promise<Response | undefined> => {
    // 주소·Host·출처 검사를 먼저 한다. 풀지 못하는 주소는 기록 없이 400 으로 답한다(되풀이된 요청이 서버 기록을 밀어내지 않게).
    const refuse = (response: Response): Response => { response.headers.set("Cache-Control", "no-store"); return response; };
    if (!isIpAllowed(server.requestIP(req)?.address, ipRule)) return refuse(fail(403, "허용되지 않은 주소입니다", "address_not_allowed"));
    if (!isHostAllowed(req.headers.get("host"), config.hosts)) return refuse(fail(403, "허용되지 않은 주소입니다", "address_not_allowed"));
    if (!originMatchesHost(req)) return refuse(fail(403, "허용되지 않은 출처입니다", "origin_not_allowed"));
    let url: URL;
    try { url = new URL(req.url); } catch { return refuse(fail(400, ERROR_CODES.invalid_path.ko, "invalid_path")); }
    // 인증 실패와 검증 오류도 사용자 데이터처럼 캐시에 남기지 않는다.
    const noStore = (response: Response | undefined): Response | undefined => {
      if (response && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/agent/") || url.pathname.startsWith("/pair/") || url.pathname === "/ws")) response.headers.set("Cache-Control", "no-store");
      return response;
    };
    try {
      const response = await route(req, url, server);
      // 0.2.9: 큰 JSON 답은 gzip 으로 보낸다(server/compress.ts). 이 Mac 안에서 온 요청은 줄여도 얻는 것이 없어 그대로 둔다.
      if (response && url.pathname.startsWith("/api/") && !fromLoopback(req, server)) return noStore(await compressor.apply(req, response));
      return noStore(response);
    } catch (e) {
      if (e instanceof ApiError) return noStore(fail(e.status, e.message, e.code, e.reason));
      // 디스크 가득·읽기 쓰기 오류는 앱이 알아볼 수 있게 분류해 답한다. SQLite 원문은 로그에만 남긴다.
      const storage = classifyStorageError(e);
      // 오류 객체도 요청 URL/헤더를 품을 수 있다. 경로와 오류 종류만 남긴다.
      console.error("요청 처리 오류:", req.method, url.pathname, e instanceof Error ? e.name : "unknown", ...(storage ? [storage] : []));
      if (storage === "storage_full") return noStore(fail(507, "저장 공간이 부족해 처리하지 못했습니다. Mac 의 디스크 공간을 확보한 뒤 다시 시도해 주세요", storage));
      if (storage === "storage_io") return noStore(fail(500, "저장소를 읽거나 쓰는 중 오류가 나 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요", storage));
      return noStore(fail(500, e instanceof Error ? e.message : "서버 오류", "internal_error"));
    }
  };

  const handle = (req: Request, server: Server<SocketData>): Promise<Response | undefined> => {
    const pending = handleRequest(req, server);
    requests.add(pending);
    void pending.then(() => requests.delete(pending), () => requests.delete(pending));
    return pending;
  };

  const serve = (hostname: string, port: number): Server<SocketData> =>
    Bun.serve({
      hostname,
      port,
      development: false,
      // 롱폴(/agent/ask/wait, wait 도구)이 끊기지 않게 최대로 둔다. 기본 10초.
      idleTimeout: 255,
      maxRequestBodySize: MAX_UPLOAD_BYTES + 1024 * 1024,
      routes: {
        "/api/*": handle,
        "/agent/*": handle,
        "/files/*": handle,
        "/pair/*": handle,
        "/ws": handle,
      },
      fetch: handle as (req: Request, server: Server<SocketData>) => Promise<Response>,
      websocket: {
        backpressureLimit: 16 * 1024 * 1024,
        closeOnBackpressureLimit: true,
        open(ws) {
          sockets.add(ws);
          if (stopping) {
            closedEpochSockets = true;
            if (ws.data.kind === "realtime") ws.send(JSON.stringify({ type: "restarting" }));
            ws.close(1012, "restarting");
            return;
          }
          // G: 기기 열쇠로 연 연결은 그 기기가 아직 연결돼 있는지, 공용 코드로 연 연결은 코드 세대가 그대로인지 본다.
          if (ws.data.deviceId ? !deviceKeys.isActive(ws.data.deviceId) : ws.data.authGeneration !== authGeneration) {
            closedEpochSockets = true;
            ws.close(4001, ws.data.deviceId ? "이 기기의 연결이 끊겼습니다. 다시 연결하세요" : "접속 코드가 바뀌었습니다. 다시 연결하세요");
            return;
          }
          if (ws.data.kind === "terminal") { closedEpochSockets = true; ws.data.stream.open(ws); return; }
          ws.subscribe(ws.data.window ? WS_V2_WINDOW_TOPIC : ws.data.lite ? (ws.data.protocol === 2 ? WS_V2_LITE_TOPIC : WS_LITE_TOPIC) : (ws.data.protocol === 2 ? WS_V2_TOPIC : WS_TOPIC));
          if (ws.data.protocol === 2) {
            v2Sockets.add(ws);
            ws.send(JSON.stringify({ type: "hello", protocol: 2, ...bus.cursor, heartbeatMs: WS_PING_MS, staleAfterMs: 45_000 }));
          } else {
            ws.send(JSON.stringify({ type: "hello", seq: bus.seq }));
          }
        },
        close(ws) {
          if (ws.data.kind === "terminal") void ws.data.stream.close();
          sockets.delete(ws);
          v2Sockets.delete(ws);
          if (sockets.size === 0) socketsDrained?.();
        },
        pong(ws) { if (ws.data.kind === "terminal") ws.data.stream.pong(); },
        // Realtime은 단방향이고 터미널 소켓만 입력을 받는다.
        message(ws, message) { if (ws.data.kind === "terminal") ws.data.stream.message(message); },
      },
    });

  const [firstHost, ...otherHosts] = config.hosts;
  const servers: Server<SocketData>[] = [];
  try {
    if (!firstHost) throw new Error("listen 할 주소가 없습니다");
    servers.push(serve(firstHost, config.port));
  } catch (error) {
    if (!ctx.loopMonitor) monitor.stop();
    await Promise.allSettled([terminalStreams.close(), programs.close()]);
    throw error;
  }
  const port = servers[0]!.port!;
  boundPort = port;
  hosts.push(firstHost);
  bindings.set(firstHost, { host: firstHost, state: "bound", attempts: 1, lastAttemptAt: new Date().toISOString(), error: null });
  // 실제로 듣고 있는 주소로 다시 정한다. 묶지 못한 주소 때문에 그 대역의 상대를 받지 않는다.
  // 모든 주소(0.0.0.0 등)로 듣는 설치는 Tailscale 이 확인될 때만 그 대역을 받는다.
  const refreshTailnet = () => {
    ipRule.tailnet = listensOnTailnet(hosts) || (hosts.some(host => host === "0.0.0.0" || host === "::") && (ctx.detectHosts ? listensOnTailnet(ctx.detectHosts()) : detectTailscaleIp() !== null));
  };
  refreshTailnet();
  const open = (host: string) => {
    const attempts = (bindings.get(host)?.attempts ?? 0) + 1;
    const lastAttemptAt = new Date().toISOString();
    try {
      servers.push(serve(host, port));
      hosts.push(host);
      bindings.set(host, { host, state: "bound", attempts, lastAttemptAt, error: null });
      refreshTailnet();
    } catch {
      // Tailscale 이 꺼져 주소가 사라졌어도 로컬은 떠야 한다.
      bindings.set(host, { host, state: "failed", attempts, lastAttemptAt, error: "HOST_BIND_FAILED" });
    }
  };
  for (const host of otherHosts) if (!hosts.includes(host)) open(host);

  // 로그인 직후 launchd 로 뜨면 Tailscale 이 아직 안 올라왔을 수 있다. 다시 켜지 않아도 폰에서 닿아야 한다.
  const detect = ctx.detectHosts ?? (() => {
    const ip = detectTailscaleIp();
    return ip ? [ip] : [];
  });
  const syncHosts = () => {
    if (stopPromise) return;
    const detected = config.hostsAuto ? detect() : [];
    const desired = [...new Set([...otherHosts, ...detected])];
    for (const host of desired) if (!hosts.includes(host)) open(host);
    if (hosts.some(host => host === "0.0.0.0" || host === "::")) refreshTailnet();
    tailnet.observe(detected, hosts);
    void programs.sync();
  };
  void programs.sync();
  // 켜진 채로 뜬 서버는 여기서 '연 적 있음'을 남긴다. 꺼진 채로 뜬 서버는 이때부터 유예 시간을 센다.
  if (config.hostsAuto) tailnet.observe(detect(), hosts);
  // N(C8): 켠 기록이 있으면 시작할 때 한 번 맞춰 본다(누가 지웠으면 기록을 지우고 로그 한 줄). 기다리지 않는다.
  if (store.tailnetHttps()) void tailnetHttps.status().catch(() => undefined);
  const hostTimer = setInterval(() => monitor.run("timer:syncHosts", syncHosts), HOST_SYNC_MS);
  hostTimer.unref?.();
  // 화면이 조용히 죽은 소켓을 알아채는 신호. 망이 바뀌면 소켓은 닫히지 않고 그냥 멈춘다.
  // G: 메모리에 모은 마지막 접속 시각과 묶인 실패 수를 1분마다 DB 에 쓴다(요청 안에서는 쓰지 않는다). 멈출 때도 쓴다.
  const accessLogTimer = setInterval(() => monitor.run("timer:accessLog", () => deviceKeys.flush()), ACCESS_LOG_LIMITS.touchEveryMs);
  accessLogTimer.unref?.();
  const pingTimer = setInterval(() => monitor.run("timer:wsPing", () => {
    const payload = JSON.stringify({ type: "ping" });
    const v2Payload = JSON.stringify({ type: "ping", ...bus.cursor });
    for (const server of servers) {
      server.publish(WS_TOPIC, payload);
      server.publish(WS_V2_TOPIC, v2Payload);
      server.publish(WS_LITE_TOPIC, payload);
      server.publish(WS_V2_LITE_TOPIC, v2Payload);
      server.publish(WS_V2_WINDOW_TOPIC, v2Payload);
    }
  }), WS_PING_MS);
  pingTimer.unref?.();
  glancePusher?.start(bus);

  let publishedEpoch = bus.epoch;
  const unsubscribe = bus.subscribe((event, cursor) => {
    const epochChanged = publishedEpoch !== bus.epoch;
    if (epochChanged) {
      publishedEpoch = bus.epoch;
      closedEpochSockets ||= v2Sockets.size > 0;
      for (const ws of v2Sockets) {
        ws.unsubscribe(WS_V2_TOPIC);
        ws.unsubscribe(WS_V2_LITE_TOPIC);
        ws.unsubscribe(WS_V2_WINDOW_TOPIC);
        ws.close(1012, "실시간 동기화를 다시 시작하세요");
      }
    }
    // 0.2.10: 사건마다 한 번만 직렬화한다(예전에는 듣는 주소마다 lite 판을 다시 만들어 업무 목록 전체를 주소 수×2번 더 직렬화했다).
    // 본문이 실린 file 사건만 lite 판이 다르고, v2 판은 직렬화한 글자에 순번만 이어 붙인다. 보내는 글자는 예전과 같다.
    const payload = JSON.stringify(event);
    const lite = event.type === "file" ? liteEvent(event) as object : event;
    const litePayload = lite === event ? payload : JSON.stringify(lite);
    const v2 = !(epochChanged || event.type === "hello" || event.type === "ping");
    const v2Payload = v2 ? withCursor(payload, event, cursor) : null;
    const v2LitePayload = v2 ? (lite === event ? v2Payload : withCursor(litePayload, lite, cursor)) : null;
    const windowPayload = v2 && event.type === "work" ? JSON.stringify({ ...windowWorkEvent(event), ...cursor }) : v2LitePayload;
    // 새 칸(승인 카드의 설명, 로그인 카드)이 든 사건은 그 칸을 아는 앱에만 그대로 보내고, 모르는 앱에는 뺀 것을 보낸다. 드문 사건이라 소켓마다 보낸다.
    if (event.type === "decision" && stripNew(payload, { explain: false, login: false }) !== payload) {
      const made = new Map<string, { plain: string; plainV2: string | null }>(), shape = (knows: AppKnows = { explain: false, login: false }) => {
        const key = `${knows.explain}${knows.login}`;
        let one = made.get(key);
        if (!one) { const plain = stripNew(payload, knows); made.set(key, one = { plain, plainV2: v2 ? withCursor(plain, event, cursor) : null }); }
        return one;
      };
      for (const ws of sockets) {
        if (ws.data.kind === "terminal" || ws.readyState !== WebSocket.OPEN) continue;
        const { plain, plainV2 } = shape(ws.data.knows), text = ws.data.protocol === 2 ? plainV2 : plain;
        if (text) ws.send(text);
      }
      return;
    }
    for (const server of servers) {
      server.publish(WS_TOPIC, payload);
      if (v2Payload) server.publish(WS_V2_TOPIC, v2Payload);
      server.publish(WS_LITE_TOPIC, litePayload);
      if (v2LitePayload) server.publish(WS_V2_LITE_TOPIC, v2LitePayload);
      if (windowPayload) server.publish(WS_V2_WINDOW_TOPIC, windowPayload);
    }
  });

  return {
    port,
    hosts,
    get urls() { return reachableUrls(hosts, port); },
    get hostBindings() { return [...bindings.values()].map(binding => ({ ...binding })); },
    syncHosts,
    stop() {
      return stopPromise ??= (async () => {
        stopping = true;
        clearInterval(hostTimer);
        clearInterval(pingTimer);
        clearInterval(accessLogTimer);
        // 재던 중이면 몇 초 걸릴 수 있다. 아래의 연결 닫기를 늦추지 않고 끝에서 기다린다.
        const glanceStopped = glancePusher?.stop().catch(() => undefined);
        if (ownUsage) { ownUsage.stop(); if (ctx.usage === ownUsage) ctx.usage = undefined; }
        if (ownLogins) { await ownLogins.close().catch(() => undefined); if (ctx.cliLogins === ownLogins) ctx.cliLogins = undefined; }
        if (ownUpdates) { await ownUpdates.stop(); if (ctx.cliUpdates === ownUpdates) ctx.cliUpdates = undefined; }
        const programsClosed = programs.close().catch(() => undefined);
        // 받던 영상은 이어 받을 수 없으므로 멈추고 지운다.
        const uploadsClosed = videoUploads.close().catch(() => undefined);
        unsubscribe();
        // Queue notice before the close frame, including legacy and lite realtime sockets.
        closedEpochSockets ||= sockets.size > 0;
        for (const ws of sockets) {
          if (ws.data.kind === "realtime") ws.send(JSON.stringify({ type: "restarting" }));
          ws.close(1012, "restarting");
        }
        const drained = sockets.size === 0 ? Promise.resolve() : new Promise<void>((resolve) => { socketsDrained = resolve; });
        let closeDeadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.all([terminalStreams.close(), Promise.race([drained, new Promise<void>(resolve => { closeDeadline = setTimeout(resolve, 1_000); })])]);
        } finally { clearTimeout(closeDeadline); }
        const stopped = servers.map((s) => s.stop(true));
        // Bun 1.3.14는 서버가 먼저 닫은 WS를 pendingWebSockets에 남긴다.
        // force stop은 한 번만 호출하고 실제 요청/소켓의 종료를 직접 기다린다.
        await (closedEpochSockets ? Promise.all([...requests]) : Promise.all(stopped));
        await glanceStopped;
        await programsClosed;
        await uploadsClosed;
        // 남은 요청까지 끝난 뒤 모아 둔 접속 기록을 쓴다(DB 는 부르는 쪽이 이 뒤에 닫는다. 이미 닫혔으면 조용히 넘어간다).
        deviceKeys.flush();
        if (!ctx.loopMonitor) monitor.stop();
      })();
    },
  };
}
