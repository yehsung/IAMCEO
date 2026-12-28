// Provider CLIs remain interactive and load their ordinary user/project settings.
// IAMCEO additions are invocation-scoped; no global CLI configuration is changed.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CLI_INFO, isGeminiSubagentTier, type CliProvider } from "../../shared/types.ts";
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import type { RunnerMember, StartOpts } from "./types.ts";
import { CoreError } from "./core-client.ts";
import { writeStatuslineWrapper } from "./statusline.ts";
import { HOOK_TIMEOUT_SEC, hookEventsDir, hookSettings, mergeHooks } from "./hooks.ts";
import { claudeGitGuardHooks, gitGuardConfigFile, writeGitGuardConfig, writeGitShim } from "../git-guard.ts";
import { buildHooks } from "./build-hook.ts";
import { interjectHooks } from "./interject-hook.ts";
import { permissionHook } from "./permission-hook.ts";
import { subagentEnv } from "./env.ts";
import { geminiHookEventsDir, geminiHooksFile, geminiRecorderHookSet, type GeminiHookSet } from "./gemini-hooks.ts";
import { geminiToolHookSet } from "./gemini-tool-hook.ts";
import { geminiInjectDir, geminiMcpServerName, geminiOwnMcpServers, geminiSettings, writeGeminiInjectDir } from "./gemini-inject.ts";
import { geminiStatusLine } from "./gemini-statusline.ts";

/** core 가 띄우는 CLI. "gemini" 는 Antigravity CLI 다: 띄우는 실행 파일은 `agy`(CLI_INFO.gemini.program)이고 값 이름과 다르다. */
export type CoreProvider = CliProvider;
/** CLI 실행 파일을 찾지 못했다는 거절의 코드. 문장이 CLI 마다 고정이라 앱이 영어로 온전히 바꿀 수 있다. */
export const CLI_NOT_INSTALLED = { claude: "claude_not_installed", codex: "codex_not_installed", gemini: "gemini_not_installed" } as const satisfies Record<CliProvider, ErrorCode>;
export interface ProviderLaunch {
  argv: string[]; env: Record<string, string>; sessionId: string | null;
  /** 이 띄우기에만 붙는 터미널 라벨. 실행기가 terminal.run 의 라벨에 더한다(지금은 Antigravity CLI 의 GEMINI_LAUNCH_LABEL 뿐이다). */
  labels?: Record<string, string>;
}
/**
 * 0.5.0: Claude 비서에게서 빼는 CLI 기본 도구. 비서는 파일을 고치거나 명령을 실행하지 않고 일을 PM 에게 넘긴다(지침으로만 막아 왔다). CLI 의 예약 도구가 있으면 IAMCEO 예약 대신
 * 불릴 수 있고, 도구 정의도 턴마다 실린다. 대표가 붙인 그림을 보는 Read 와 웹 검색은 남긴다. 이 CLI 판에 없는 이름은 그냥 지나간다.
 */
const SECRETARY_OFF_TOOLS = "Bash,Edit,Write,NotebookEdit,Agent,Task,CronCreate,ScheduleWakeup,RemoteTrigger,EnterWorktree";
/**
 * Antigravity CLI 터미널의 라벨: 띄울 때마다 새로 만드는 임의 값. 같은 값을 상태줄 명령의 인자로 실어 상태줄 기록의 launch 칸에 적히게 한다
 * (gemini-statusline.ts). 실행기는 그 값이 이 라벨과 같은 기록만 이 터미널의 것으로 믿는다(CoreRunner.geminiStatus).
 * Codex 의 iamceo.binding 과는 다른 라벨이다: 그 값은 입력 앞에 붙는 표지이고 Antigravity CLI 터미널에는 없다.
 */
export const GEMINI_LAUNCH_LABEL = "iamceo.launch";
export interface ProviderBins {
  claudeBin?: string; codexBin?: string;
  /** Antigravity CLI 실행 파일. 없으면 `agy`. */
  geminiBin?: string;
  contextHome?: string;
  /** E1 사건 기록 훅. 없으면 IAMCEO_HOOK_EVENTS=0 일 때만 끈다. contextHome 이 있을 때만 넣는다. */
  hookEvents?: boolean;
  /**
   * K(E2) 도구 승인 훅. 서버가 띄우는 실행기(createOrchestrator)만 true 로 켠다: 받을 서버(/agent/permission)가 있어야 뜻이 있다.
   * IAMCEO_TOOL_PERMISSION=0 이면 끈다. contextHome 이 있을 때만 넣는다. 0.3.4: Claude 는 묻지 않기 팀장에게도 넣는다(Gemini 는 그대로 넣지 않는다).
   */
  toolPermission?: boolean;
}
const toml = (value: unknown) => JSON.stringify(value);

/** 만들지 못한 훅은 빼고 띄우되 서버 기록에 한 줄 남긴다. 까닭은 오류 종류만 적는다(경로·열쇠는 적지 않는다). */
function withoutHook(member: RunnerMember, what: string, error: unknown): void {
  console.warn(`[cli] ${member.id}: ${what}을 만들지 못해 빼고 띄웁니다 (${(error as NodeJS.ErrnoException)?.code ?? (error as Error)?.name ?? "error"})`);
}

/**
 * 이 팀장의 Claude 훅(--settings 의 hooks 값). 만들지 못하면 null: 훅 때문에 CLI 를 못 띄우는 일은 없게 한다(서버 기록에 한 줄).
 * K(도구 승인)는 아래 hookSettings 호출에 permissionHook 만 더한다.
 */
function claudeHooks(member: RunnerMember, home: string, bins: ProviderBins, mcpConfigFile: string): Record<string, unknown> | null {
  const events = bins.hookEvents ?? process.env.IAMCEO_HOOK_EVENTS !== "0";
  const eventsDir = hookEventsDir(home);
  // 합치기: 사건 기록과 도구 승인을 따로 만든다. 한쪽을 만들지 못해도(잘못된 팀장 ID, 잘못된 승인 명령) 다른 쪽은 그대로 넣는다.
  const hooks: Record<string, unknown> = {};
  if (events) { try { Object.assign(hooks, hookSettings({ memberId: member.id, eventsDir })); } catch (error) { withoutHook(member, "사건 기록 훅", error); } }
  const permission = toolPermissionHook(member, home, bins, mcpConfigFile);
  if (permission) { try { Object.assign(hooks, hookSettings({ memberId: member.id, eventsDir, events: false, permissionHook: permission })); } catch (error) { withoutHook(member, "결재함 승인 훅", error); } }
  return Object.keys(hooks).length ? hooks : null;
}

/**
 * K(E2): 도구 승인 창을 결재함에서 답하게 하는 PermissionRequest 훅. 0.3.4: 묻지 않기(bypassPermissions) 팀장에게도 넣는다: Claude 2.1.356 은 그
 * 모드에서도 삭제일 수 있는 명령 앞에서 창을 띄우고(실측), 훅은 그 창이 뜰 때만 돈다. 평소 명령에는 돌지 않는다.
 * 만들지 못하면 넣지 않는다: 그때는 지금처럼 터미널의 원래 승인 창만 뜬다.
 */
function toolPermissionHook(member: RunnerMember, home: string, bins: ProviderBins, mcpConfigFile: string): { command: string; timeoutSec: number } | undefined {
  if (bins.toolPermission !== true || process.env.IAMCEO_TOOL_PERMISSION === "0") return undefined;
  try { return permissionHook({ runDir: join(home, "run"), mcpConfigFile }); }
  catch (error) { withoutHook(member, "결재함 승인 훅", error); return undefined; }
}

/**
 * 0.3.0(W8): 작업본을 켠 프로젝트 세션의 Claude PreToolUse 막기 훅(git-guard.ts). 만들지 못하면 null: 막기 때문에 CLI 를 못 띄우는 일은 없게 한다
 * (서버 기록에 한 줄). 칸이 없는 세션(꺼진 프로젝트·비서)에는 아무것도 하지 않는다.
 */
function claudeGuardHooks(member: RunnerMember, home: string): Record<string, unknown> | null {
  if (!member.worktreeLaunch) return null;
  try { return claudeGitGuardHooks({ runDir: join(home, "run"), memberId: member.id, config: member.worktreeLaunch.guard, timeoutSec: HOOK_TIMEOUT_SEC }); }
  catch (error) { console.warn(`[worktree] ${member.id}: git 막기 훅을 만들지 못해 빼고 띄웁니다 (${(error as Error).name})`); return null; }
}

/** 0.4.0(S1): 하던 턴에 글을 넣는 PostToolBatch 훅. 칸이 없는 세션(끈 프로젝트·비서)에는 아무것도 하지 않는다. 만들지 못하면 null(훅 없이 띄운다). */
function claudeInterjectHooks(member: RunnerMember, home: string, mcpConfigFile: string): Record<string, unknown> | null {
  if (!member.interject) return null;
  try { return interjectHooks({ runDir: join(home, "run"), memberId: member.id, mcpConfigFile }); }
  catch (error) { console.warn(`[interject] ${member.id}: 바로 말 전하기 훅을 만들지 못해 빼고 띄웁니다 (${(error as Error).name})`); return null; }
}

/** 0.4.0(S3): 무거운 빌드가 차례를 기다리게 하는 PreToolUse 훅. 칸이 없는 세션에는 아무것도 하지 않는다. 만들지 못하면 null(훅 없이 띄운다). */
function claudeBuildHooks(member: RunnerMember, home: string, mcpConfigFile: string): Record<string, unknown> | null {
  if (!member.buildQueue || member.permissionMode !== "bypassPermissions") return null;
  try { return buildHooks({ runDir: join(home, "run"), mcpConfigFile }); }
  catch (error) { console.warn(`[build] ${member.id}: 빌드 줄 훅을 만들지 못해 빼고 띄웁니다 (${(error as Error).name})`); return null; }
}

export function providerFor(member: RunnerMember): CoreProvider { return member.cli ?? "claude"; }

/** 이 CLI 로 띄울 실행 파일(설정값, 없으면 기본 이름). gemini 의 기본은 `agy` 다: 값 이름("gemini")을 명령으로 쓰면 옛 Gemini CLI 가 불린다. */
export function providerBin(provider: CoreProvider, bins: ProviderBins): string {
  switch (provider) {
    case "claude": return bins.claudeBin || CLI_INFO.claude.program;
    case "codex": return bins.codexBin || CLI_INFO.codex.program;
    case "gemini": return bins.geminiBin || CLI_INFO.gemini.program;
    default: { const unlisted: never = provider; throw new CoreError("config", `Unknown CLI provider: ${String(unlisted)}`); }
  }
}

/**
 * Antigravity CLI(`agy`) 명령줄. 지침·MCP·훅은 팀장의 주입 폴더(--add-dir)에 쓰고, 나머지는 --settings 한 줄로 넘긴다(gemini-inject.ts).
 * `agy [--conversation <id>] --add-dir <주입 폴더> --settings '<JSON>' [--model <id> [--effort <e>]] [권한 플래그]`
 * - 새 대화의 id 는 agy 가 정한다(미리 줄 수 없다). 그래서 새 세션은 sessionId null 이고, id 는 상태줄 기록(없으면 훅 기록)으로 알아낸다(CoreRunner).
 * - effort 는 모델을 정했을 때만 넘긴다. 모델 없이 --effort 만 주면 agy 가 사용자의 기본 모델로 판정하고, 그 모델이 그 값을 받지 않으면 뜨지 못한다
 *   (1.5.14 실측: `--effort max` → exit 1 `gemini-4-neon has no "max" effort`. 기본 모델은 사용자마다 다르다).
 * - 띄울 때마다 임의 값을 만들어 상태줄 명령의 인자와 터미널 라벨(GEMINI_LAUNCH_LABEL)에 함께 싣는다.
 * - 서브에이전트 모델 자리(subagentModel)에는 단계(flash_lite·flash·pro)가 온다: 도구 훅이 invoke_subagent 의 Model 을 바꿔 쓴다(gemini-tool-hook.ts).
 *   agy 에는 그 밖에 서브에이전트 모델을 넘길 길(옵션·환경 변수)이 없다. Claude 용 설정 파일(opts.settingsFile)은 쓰지 않는다.
 * - 상태 보고(OSC 7501)는 AGY_CLI_OSC7501=on 으로 늘 켠다. 머리줄의 계정 메일·요금제는 AGY_CLI_HIDE_ACCOUNT_INFO=1 로 숨긴다(폰에 비치는 팀장 화면에 메일이 나오지 않게). MCP 서버의 열쇠는 프로세스 환경·명령줄이 아니라 주입 폴더 옆의 환경 파일(0600)에 둔다(gemini-inject.ts).
 */
function geminiLaunch(member: RunnerMember, opts: StartOpts, bins: ProviderBins, bin: string): ProviderLaunch {
  // agy 도 대화 id 를 스스로 정한다. 모르는 채로 '이어 열기'를 하면 조용히 새 대화가 된다.
  if (opts.resume && !member.sessionId) throw new CoreError("session_unknown", "Antigravity conversation id is unknown; reattach the existing core terminal or explicitly start a fresh session");
  const events = bins.hookEvents ?? process.env.IAMCEO_HOOK_EVENTS !== "0";
  // 경로로 쓸 수 없는 팀장 id·상대 경로면 여기서 던진다(띄우지 않는다). 아래의 '빼고 띄웁니다' 줄이 띄우지도 않을 것에 남지 않게 먼저 본다.
  const plannedInjectDir = geminiInjectDir(opts.systemPromptFile, member.id);
  // 훅·상태줄을 만들지 못해도 CLI 는 띄운다(기록이 없을 뿐이다). 지침·MCP 를 쓰지 못하면 띄우지 않는다.
  // 훅은 장치마다 따로 만든다(gemini-hooks.ts geminiHooksFile): 한 장치를 만들지 못해도 나머지는 그대로 싣는다.
  const hookSets: GeminiHookSet[] = [];
  // 만들지 못한 것은 서버 기록에 한 줄 남긴다: 그 세션은 뜨지만 대화 id·문맥 %·전달 수신 확인의 근거가 줄어든다. 까닭은 오류 종류만 적는다(경로·열쇠는 적지 않는다).
  const why = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.name : "error");
  if (bins.contextHome && events) {
    try { hookSets.push(geminiRecorderHookSet({ memberId: member.id, eventsDir: geminiHookEventsDir(bins.contextHome) })); }
    catch (error) { console.warn(`[gemini] ${member.id}: 훅 기록을 만들지 못해 훅 없이 띄웁니다. 전달 수신 확인과 대화 id 의 둘째 근거(훅 기록)가 없습니다 (${why(error)})`); }
  }
  // 도구 호출 직전 판정(작업 폴더 바로잡기, 결재함 승인). 사건 기록과 따로다: IAMCEO_HOOK_EVENTS=0 이어도 싣는다(산출물이 주입 폴더에 생기지 않게).
  // 승인은 받을 서버가 있고(bins.toolPermission), 묻지 않기 팀장이 아니고, IAMCEO_TOOL_PERMISSION=0 이 아닐 때.
  if (bins.contextHome) {
    const permission = member.permissionMode !== "bypassPermissions" && bins.toolPermission === true && process.env.IAMCEO_TOOL_PERMISSION !== "0" ? { mcpConfigFile: opts.mcpConfigFile } : null;
    // 서브에이전트 단계(shared/types.ts staffConfig 가 단계만 넘긴다): invoke_subagent 의 Model 을 바꿔 쓴다. 없으면 inherit(팀장 모델).
    const tier = isGeminiSubagentTier(member.subagentModel) ? member.subagentModel : null;
    // 0.3.1(C9): 도구 훅은 이 홈의 비서 서버 이름(라이브 홈이 아니면 홈 해시가 붙는다)도 IAMCEO 의 것으로 안다.
    try { hookSets.push(geminiToolHookSet({ runDir: join(bins.contextHome, "run"), cwd: member.cwd, injectDir: plannedInjectDir, permission, tier, ownServers: geminiOwnMcpServers(bins.contextHome), ...(member.worktreeLaunch ? { gitGuard: member.worktreeLaunch.guard } : {}),
      ...(member.buildQueue && member.permissionMode === "bypassPermissions" ? { build: { mcpConfigFile: opts.mcpConfigFile } } : {}) })); }
    catch (error) { console.warn(`[gemini] ${member.id}: 도구 훅을 만들지 못해 빼고 띄웁니다. 작업 폴더 바로잡기가 없습니다 (${why(error)})`); }
  }
  // 0.3.0: 비서만 MCP 서버 이름이 'iamceo_secretary' 다(agy 의 전역 도구 정의 폴더 <agy 홈>/mcp/<서버>/ 가 팀장 것과 섞이지 않게, gemini-inject.ts).
  // 0.3.1(C9): 라이브 홈이 아닌 서버의 비서는 홈 해시가 붙는다(판이 다른 IAMCEO 가 서로의 도구 정의를 덮지 않게).
  const mcpServerName = geminiMcpServerName(member.kind, bins.contextHome);
  // 0.3.1(C3): 비서에게는 규칙 첫 조각의 '작업 폴더·run_command' 절을 싣지 않는다(비서는 파일을 만지지 않는다. 그 절이 작업 폴더 살피기를 부추겼다).
  const injectDir = writeGeminiInjectDir({ memberId: member.id, systemPromptFile: opts.systemPromptFile, mcpConfigFile: opts.mcpConfigFile, cwd: member.kind === "secretary" ? undefined : member.cwd, hooks: geminiHooksFile(...hookSets), mcpServerName });
  // 이 띄우기의 값. 상태줄 명령이 기록마다 적고, 실행기는 터미널 라벨의 같은 값으로 이 터미널의 기록을 가려낸다.
  const launchId = crypto.randomUUID().replaceAll("-", "");
  let statusLine: { type: "command"; command: string } | null = null;
  if (bins.contextHome) {
    try { statusLine = geminiStatusLine(bins.contextHome, member.id, { launch: launchId }); }
    catch (error) { console.warn(`[gemini] ${member.id}: 상태줄 명령을 만들지 못해 상태줄 없이 띄웁니다. 대화 id·문맥 %·한도를 상태줄 기록으로 알 수 없습니다 (${why(error)})`); }
  }
  const args: string[] = [];
  if (opts.resume && member.sessionId) args.push("--conversation", member.sessionId);
  args.push("--add-dir", injectDir);
  // 0.3.0(W8): 작업본 팀장의 산출물 자리. 주입 폴더 뒤에 넘긴다(agy 의 첫 작업 공간은 정렬로 정해지고 주입 폴더가 앞선다).
  for (const dir of member.worktreeLaunch?.addDirs ?? []) args.push("--add-dir", dir);
  args.push("--settings", JSON.stringify(geminiSettings({ cwd: member.cwd, injectDir, permissionMode: member.permissionMode, autoFallback: member.geminiAutoFallback === true, statusLine, mcpServerName })));
  // 모델을 정하지 않았으면 effort 도 넘기지 않는다(위 설명): agy 의 기본 모델·기본 effort 로 뜬다.
  if (member.model) {
    args.push("--model", member.model);
    if (member.effort) args.push("--effort", member.effort);
  }
  // default(전부 묻기)·auto 는 플래그가 없다: 위 설정의 agentMode("" · "auto", 대신하는 모드면 "accept-edits")가 그 뜻이다.
  if (member.permissionMode === "bypassPermissions") args.push("--dangerously-skip-permissions");
  return { argv: [bin, ...args], env: { AGY_CLI_OSC7501: "on", AGY_CLI_HIDE_ACCOUNT_INFO: "1", IAMCEO_MEMBER_ID: member.id }, sessionId: opts.resume ? member.sessionId : null, labels: { [GEMINI_LAUNCH_LABEL]: launchId } };
}

export function providerLaunch(member: RunnerMember, opts: StartOpts, bins: ProviderBins = {}): ProviderLaunch {
  const provider = providerFor(member);
  if (member.sessionId && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(member.sessionId)) throw new CoreError("invalid_session", "Invalid CLI session id");
  const configured = providerBin(provider, bins);
  const bin = configured.includes("/") ? configured : Bun.which(configured);
  if (!bin) {
    const code = CLI_NOT_INSTALLED[provider];
    throw new CoreError("unavailable", ERROR_CODES[code].ko, false, "rejected", undefined, code);
  }
  const args: string[] = [];
  const env: Record<string, string> = {};
  if (provider === "claude") {
    const sessionId = member.sessionId || crypto.randomUUID();
    args.push(opts.resume && member.sessionId ? "--resume" : "--session-id", sessionId,
      "--append-system-prompt-file", opts.systemPromptFile, "--mcp-config", opts.mcpConfigFile,
      "--permission-mode", member.permissionMode, "--allowedTools", "mcp__iamceo", ...(member.kind === "secretary" ? ["--strict-mcp-config", "--disallowedTools", SECRETARY_OFF_TOOLS] : []), "-n", member.name);
    if (member.model) args.push("--model", member.model);
    if (member.effort) args.push("--effort", member.effort);
    // 0.3.0(W8): 작업본 팀장의 산출물 자리(작업본 밖이라 묻기 창·샌드박스에 막히지 않게 '추가 폴더'로 넘긴다).
    for (const dir of member.worktreeLaunch?.addDirs ?? []) args.push("--add-dir", dir);
    // 0.5.0: 비서는 IAMCEO 도구만 싣는다. 사용자 설정과 프로젝트의 .mcp.json 에 적힌 MCP 서버도 뺀다(--strict-mcp-config): 도구 설명을 모두 싣고 떠서,
    // 다른 AI 로 바뀐 비서가 첫 답부터 느려지거나 프로젝트의 서버를 허락하는 창에서 멈출 수 있다.
    // 0.2.13: 대표의 개인 도구 중 MCP 서버를 띄우는 플러그인은 끄고 띄운다(--settings 는 사용자 설정보다 앞선다). 이름이 이상한 것은 넘기지 않는다.
    const offPlugins = (member.claudeTools?.disablePlugins ?? []).filter((id) => /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(id));
    const withPlugins = (settings: Record<string, unknown>) => offPlugins.length
      ? { ...settings, enabledPlugins: { ...(settings.enabledPlugins && typeof settings.enabledPlugins === "object" ? settings.enabledPlugins as Record<string, unknown> : {}), ...Object.fromEntries(offPlugins.map((id) => [id, false])) } }
      : settings;
    if (bins.contextHome) {
      const settings = opts.settingsFile ? JSON.parse(readFileSync(opts.settingsFile, "utf8")) : {};
      // E1: 훅은 statusLine 과 같은 --settings 하나에 합친다. 사용자가 넘긴 설정의 hooks 는 덮지 않고 잇는다.
      // 0.3.0(W8): 작업본을 켠 프로젝트의 세션이면 막기 훅(PreToolUse)을 더한다(묻지 않기 모드에서도. 승인 훅과 다르다).
      const guard = claudeGuardHooks(member, bins.contextHome);
      const own = claudeHooks(member, bins.contextHome, bins, opts.mcpConfigFile);
      const interject = claudeInterjectHooks(member, bins.contextHome, opts.mcpConfigFile);
      const guarded = guard ? mergeHooks(own ?? {}, guard) : own;
      const talking = interject ? mergeHooks(guarded ?? {}, interject) : guarded;
      const build = claudeBuildHooks(member, bins.contextHome, opts.mcpConfigFile);
      const hooks = build ? mergeHooks(talking ?? {}, build) : talking;
      // 0.3.4: 승인 훅을 실제로 넣은 세션은 삭제 확인 창의 2분 자동 거절을 끈다(2.1.356). 대표가 카드에 답하기 전에 거절로 끝나지 않게.
      if (own && "PermissionRequest" in own) env.CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT = "1";
      args.push("--settings", JSON.stringify(withPlugins({ ...settings, statusLine: writeStatuslineWrapper(bins.contextHome), ...(hooks ? { hooks: mergeHooks(settings.hooks, hooks) } : {}) })));
    } else if (offPlugins.length) args.push("--settings", JSON.stringify(withPlugins(opts.settingsFile ? JSON.parse(readFileSync(opts.settingsFile, "utf8")) : {})));
    else if (opts.settingsFile) args.push("--settings", opts.settingsFile);
    // claude.ai 커넥터(Gmail·Higgsfield 등)는 이 프로세스에서만 끈다. 2.1.341 실측: 도구 602 → 26, 스킬 80 → 40(Vercel 도 끈 때).
    if (member.claudeTools && !member.claudeTools.connectors) env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
    // 서버가 정한 자동 압축 크기. CLI 는 이 크기에서 약 3만 3천 토큰 앞에서 압축한다(창 40만에서 실측 중앙값 36.7만).
    if (member.compactWindow && Number.isSafeInteger(member.compactWindow) && member.compactWindow >= 100_000) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(member.compactWindow);
    Object.assign(env, subagentEnv(member.subagentModel));
    // Claude Code 2.1.3xx shows a dim follow-up suggestion inside an empty composer. core's terminal.read is plain
    // text, so the suggestion reads exactly like a half-typed draft and blocks safe input. Off for this process only.
    env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = "false";
    // 0.3.1(C3, T17): 비서는 IAMCEO 도구를 처음부터 싣는다. Claude Code 2.1.353 은 MCP 도구를 도구 검색(ToolSearch) 뒤로 미뤄, 새 세션마다 도구를 하나씩
    // 불러오느라 0.9~2.5초를 썼다. ENABLE_TOOL_SEARCH=false 는 그 CLI 의 설정 이름이다(실행 파일에서 확인: 'ENABLE_TOOL_SEARCH=false', managed settings 의 env).
    // 비서는 도구가 6개뿐이라 다 실어도 작다. 팀장·총괄은 그대로다.
    if (member.kind === "secretary") env.ENABLE_TOOL_SEARCH = "false";
    // 0.2.13 검토: 이 터미널이 IAMCEO 가 띄운 AI 세션임을 그 안에서 도는 명령(bin/owner-commands.ts 의 send·inbox answer)이 알게 한다.
    env.IAMCEO_MEMBER_ID = member.id;
    return { argv: [bin, ...args], env, sessionId };
  }
  if (provider === "gemini") return geminiLaunch(member, opts, bins, bin);
  // 여기부터는 Codex 뿐이다. CLI 를 더하면 이 줄이 컴파일 오류가 되어 가지를 따로 만들게 한다.
  provider satisfies "codex";
  // Codex owns its native id; inventing one would make resume silently wrong.
  if (opts.resume && !member.sessionId) throw new CoreError("session_unknown", "Codex session id is unknown; reattach the existing core terminal or explicitly start a fresh session");
  if (member.subagentModel) args.push("-c", `agents.default_subagent_model=${toml(member.subagentModel)}`);
  args.push("-c", "features.multi_agent=true");
  // Codex 0.166 opens an "Update available" menu on start whose default item runs `npm install -g @openai/codex`.
  // Under IAMCEO that menu only stalls the member (and one stray Enter would upgrade a global CLI). Off per process.
  args.push("-c", "check_for_update_on_startup=false");
  if (member.permissionMode === "bypassPermissions") args.push("--dangerously-bypass-approvals-and-sandbox");
  else if (member.permissionMode === "auto") args.push("--approve-for-me");
  else args.push("--ask-for-approval", "on-request");
  if (member.model) args.push("--model", member.model);
  if (member.effort) {
    args.push("-c", `model_reasoning_effort=${toml(member.effort)}`);
  }
  args.push("-c", `developer_instructions=${toml(readFileSync(opts.systemPromptFile, "utf8"))}`);
  const config = JSON.parse(readFileSync(opts.mcpConfigFile, "utf8")) as { mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }> };
  const bridge = config.mcpServers?.iamceo;
  if (!bridge?.command || !Array.isArray(bridge.args) || bridge.args.some((arg) => typeof arg !== "string")) throw new CoreError("config", "IAMCEO MCP bridge must use a stdio command and args");
  args.push("-c", `mcp_servers.iamceo.command=${toml(bridge.command)}`, "-c", `mcp_servers.iamceo.args=[${bridge.args.map(toml).join(",")}]`);
  // Codex 0.172 실측: '매번 묻기'(on-request)에서 IAMCEO 연결 도구(status·post …)를 부를 때마다 'Allow the iamceo MCP server to run tool …?' 창이 떠
  // 보고 한 줄마다 팀장이 멈췄다. Claude 의 --allowedTools mcp__iamceo 와 같게 IAMCEO 도구만 묻지 않고 돌린다(다른 MCP 서버·명령 승인은 그대로).
  // 이 설정 이름과 값(approve)은 0.166 실행 파일에도 있다.
  args.push("-c", `mcp_servers.iamceo.default_tools_approval_mode=${toml("approve")}`);
  // 0.3.0(W4·W8): 작업본을 켠 프로젝트의 Codex 총괄·PM 은 team_add·team_merge(작업본 만들기·반영)가 IAMCEO 도구 기본 상한(60초)을 넘을 수 있다.
  if (member.worktreeLaunch && (member.worktreeLaunch.role === "lead" || member.worktreeLaunch.role === "lead-merge")) args.push("-c", "mcp_servers.iamceo.tool_timeout_sec=300");
  // 0.5.0: browser 부름 하나는 150초 안에 끝난다(site-browser/team.ts cutMs). 그보다 길어야 한다.
  else if (member.webTools) args.push("-c", "mcp_servers.iamceo.tool_timeout_sec=180");
  for (const name of member.codexOffServers ?? []) args.push("-c", `mcp_servers.${name}.enabled=false`);
  const bridgeEnvironment = Object.entries(bridge.env || {});
  for (const [key, value] of bridgeEnvironment) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string") throw new CoreError("config", `Invalid MCP environment value: ${key}`);
    env[key] = value;
  }
  // Forward named environment variables instead of exposing bearer tokens in
  // the CLI argv/process list. Codex's MCP env_vars is invocation-scoped.
  args.push("-c", `mcp_servers.iamceo.env_vars=[${bridgeEnvironment.map(([key]) => toml(key)).join(",")}]`);
  // 0.3.0(W8): 작업본 팀장의 '추가 폴더'(산출물 자리, 커밋이 쓰는 공용 git 폴더).
  // Codex 0.180 실측(2026-12-25): 이어 열 때 --add-dir 를 주면 'Cannot confirm --add-dir in the current workspace before resuming.' 로 바로 꺼진다(코드 1).
  // 그래서 이어 열 때는 같은 폴더를 샌드박스의 쓰기 자리로 준다. 샌드박스 없이 띄우면 필요 없다.
  const addDirs = member.worktreeLaunch?.addDirs ?? [], resuming = opts.resume && !!member.sessionId;
  if (!resuming) for (const dir of addDirs) args.push("--add-dir", dir);
  else if (addDirs.length && member.permissionMode !== "bypassPermissions") args.push("-c", `sandbox_workspace_write.writable_roots=[${addDirs.map(toml).join(",")}]`);
  if (resuming) args.push("resume", member.sessionId!);
  env.IAMCEO_MEMBER_ID = member.id; // Claude 와 같다(대표 명령을 막는 표지).
  // 0.3.0(W8): 작업본을 켠 프로젝트의 Codex 세션은 git shim 을 PATH 앞에 둔다(Codex 0.179 훅 주입은 출시 전 실측 §8-5 뒤에 정한다).
  // 로그인 셸의 path_helper 가 PATH 순서를 바꾸면 shim 을 지나지 않는다(알려진 한계. 본판 쓰기는 턴 끝 점검이 알아차린다). 만들지 못하면 shim 없이 띄운다.
  if (member.worktreeLaunch && bins.contextHome) {
    try {
      const runDir = join(bins.contextHome, "run");
      writeGitGuardConfig(runDir, member.id, member.worktreeLaunch.guard);
      env.PATH = `${writeGitShim(runDir)}:${process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin"}`;
      env.IAMCEO_GIT_GUARD = gitGuardConfigFile(runDir, member.id);
    } catch (error) { console.warn(`[worktree] ${member.id}: git shim 을 만들지 못해 빼고 띄웁니다 (${(error as Error).name})`); }
  }
  return { argv: [bin, ...args], env, sessionId: opts.resume ? member.sessionId : null };
}

/**
 * 이 터미널의 프로그램이 그 CLI 인가. 실행 파일 이름(CLI_INFO 의 program: claude·codex·agy)이거나 설정한 실행 파일과 같아야 한다.
 * gemini 는 값 이름과 실행 파일 이름이 달라 값 이름으로 견주면 늘 어긋난다.
 */
export function isProviderArgv(argv: string[], provider: CoreProvider, bin?: string): boolean {
  return argv.length > 0 && (basename(argv[0]) === CLI_INFO[provider].program || (!!bin && argv[0] === bin));
}
