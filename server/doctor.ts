// B3: 스스로 점검. 서버·실행 엔진·Claude·Codex(설치와 로그인)·CLI 버전·Tailscale·자동 시작·백업·저장 공간을 항목별로 보고
// 고치는 법을 한 줄씩 붙인다. Gemini(Antigravity CLI)는 깔려 있거나 쓰는 총괄·팀장이 있을 때만 Codex 다음 줄에 붙는다. 같은 결과를 GET /api/doctor(앱의 설정 '실행 환경')와 `iamceo doctor`(서버가 꺼져 있어도)가 낸다.
// 고치는 법은 일반 사용자가 할 수 있는 동작(앱 버튼 이름, 설치 명령)만 가리킨다. 개발자 명령(bun run …)은 쓰지 않는다.
// 사실 모으기(probe)와 판정(doctorChecks)을 나눠, 판정은 주입한 사실만으로 시험한다.
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, realpathSync, statfsSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { CLI_INFO, DOCTOR_CHECK_IDS, DOCTOR_DEVTOOLS_CHECK_ID, DOCTOR_GIT_HOOKS_CHECK_ID, DOCTOR_ROLES_CHECK_ID, DOCTOR_SECRETARY_CHECK_ID, DOCTOR_TERMINAL_TOOLS_CHECK_ID, DOCTOR_WORKTREES_CHECK_ID, type CliProvider, type CliUpdateInfo, type CliVersionInfo, type DoctorCheck, type DoctorReport, type EngineStatus, type RuntimeInfo, type TailnetHttpsStatus, type TailnetStatus } from "../shared/types.ts";
import { englishOf } from "../shared/error-codes.ts";
import { LEAD_AI_ORDER } from "./ai-pick.ts";
import { codexOtherSignIn } from "./cli-login.ts";
import { readCliVersions, type CliBins } from "./cli-version.ts";
import { codexAccountModels, codexConfigModel } from "./codex-model.ts";
import { CORE_VERSION, defaultCoreBin, detectTailscaleIp, VERSION, type Config } from "./config.ts";
import type { WorktreeDoctorFacts } from "./flows/worktree.ts";
import { secretaryDoctorFacts, type SecretaryDoctorFacts } from "./secretary-report.ts";
import type { DevtoolsFacts } from "./devtools.ts";
import { configuredModels, modelRefusalFacts, type ModelRefusalFacts } from "./model-refusal.ts";
import { ModelCatalogReader } from "./models.ts";
import { roleCustomizations, type RoleCustomization } from "./roles.ts";
import { readGeminiStatus } from "./runner/gemini-status.ts";

export type DoctorLang = "ko" | "en";
const t = (lang: DoctorLang, ko: string, en: string): string => (lang === "ko" ? ko : en);

/** 서버 자신의 상태. 명령줄이 서버에 닿지 못했으면 down, 데이터 폴더가 아직 없으면 missing_home. */
export type ServerFacts =
  | { state: "running"; ready: boolean; version: string; /** 점검을 모르는 옛 서버(GET /api/doctor 가 404) */ legacy?: boolean }
  | { state: "starting" }
  | { state: "auth" }
  | { state: "down" }
  /** 켜져 있는데 점검이 제한 시간 안에 끝나지 않았다. */
  | { state: "slow" }
  | { state: "missing_home" };

export interface EngineFacts {
  installed: boolean;
  /** 서버가 실행 엔진에 붙어 있는가. 서버가 꺼져 있으면 알 수 없어 null. */
  available: boolean | null;
  version: string | null;
  detail: string | null;
  status: EngineStatus | null;
}

export type LoginState = "yes" | "no" | "unknown";
export interface ProviderFacts { installed: boolean; login: LoginState }

export interface TailscaleFacts {
  /** config.json 에 hosts 를 적지 않아 서버가 Tailscale 주소를 스스로 찾는 설치. */
  auto: boolean;
  /** 지금 확인된 Tailscale 주소. */
  address: string | null;
  /** 이 설치가 전에 Tailscale 주소를 연 적이 있다(iPhone 을 쓰던 설치). */
  everOpened: boolean;
  /** 서버의 꺼짐 판정(60초 유예 뒤 off). 서버가 꺼져 있으면 null. */
  status: TailnetStatus | null;
  /** N(C8): 대표가 켠 HTTPS 주소(tailscale serve)의 상태. 서버가 꺼져 있거나 모르면 없다. 켠 적이 없으면 off 라 점검표에 아무것도 더하지 않는다. */
  https?: TailnetHttpsStatus | null;
}

export type ServiceFacts =
  | { state: "running"; pid?: number }
  | { state: "loaded"; lastExitCode?: number }
  | { state: "not_loaded" }
  | { state: "missing" }
  | { state: "other_home" }
  | { state: "unknown" };

export interface BackupFacts {
  /** 마지막으로 성공한 백업 시각(ISO). 없으면 null. */
  lastSuccessAt: string | null;
  failing: boolean;
  failures: number;
  cause: string | null;
  /** 0.3.5: 마지막 백업에 담지 못한 자료 그림과 그것을 쓰는 자료 id. 백업에도 없어 되살릴 수 없는 것이다. */
  missingPictures?: { count: number; files: string[] };
  /** 0.4.0: 파일이 라이브에도 앞선 백업에도 없어 마지막 백업에서 뺀 첨부. */
  missingAttachments?: { count: number; names: string[] };
  intervalMs: number;
  /** 데이터베이스가 생긴 지 얼마나 됐나(ms). 막 설치한 곳에 백업이 아직 없는 것은 문제가 아니다. */
  homeAgeMs: number | null;
}

export interface DiskFacts { freeBytes: number; totalBytes: number }

export interface DoctorFacts {
  now: Date;
  server: ServerFacts;
  engine: EngineFacts;
  /** gemini(Antigravity CLI)는 선택 칸이다. 없으면 깔려 있지 않은 것으로 본다. */
  providers: Record<"claude" | "codex", ProviderFacts> & Partial<Record<"gemini", ProviderFacts>>;
  /** 0.5.0: Claude 로 대화한 적이 있는 총괄·팀장이 있다(처음 값만 Claude 이고 연 적이 없는 세션은 세지 않는다). 모르면 null 이거나 없다. */
  claudeInUse?: boolean | null;
  /** Codex 를 쓰는 총괄·팀장이 있다. 모르면 null(선택 기능으로 본다). */
  codexInUse: boolean | null;
  /** Gemini 를 쓰는 총괄·팀장이 있다. 모르면 null 이거나 없다(쓰지 않는 것으로 본다). */
  geminiInUse?: boolean | null;
  /** Gemini 팀장의 상태줄 기록에서 본, 대화가 돌던 마지막 시각(ISO). 본 적이 없으면 null 이거나 없다. */
  geminiActiveAt?: string | null;
  cliVersions: CliVersionInfo[] | null;
  /** 0.2.11: 서버가 읽은 CLI 마다의 최신 판(server/cli-update.ts). 새 판이 있으면 그 CLI 줄에 '새 판 X'. 모르면 없다. */
  cliUpdates?: CliUpdateInfo[] | null;
  tailscale: TailscaleFacts;
  service: ServiceFacts;
  backup: BackupFacts | null;
  disk: DiskFacts | null;
  /** E10: 이 Mac 에서 고쳐 둔 역할 지침(~/.iamceo/roles). 고친 것이 없거나 모르면 비거나 없다. 있을 때만 `roles` 항목이 붙는다. */
  roles?: RoleCustomization[] | null;
  /** 0.3.5: 비서 모드를 켠 프로젝트가 있다. 그 프로젝트의 총괄은 PM 이라 conductor 지침 파일 대신 pm 것을 읽는다(rolesCheck). 모르면 없다(알리지 않는다). */
  secretaryModeInUse?: boolean;
  /** 0.2.13: 개발 도구(server/devtools.ts). 서버 안에서만 모은다. 없으면 `devtools` 항목이 없다. */
  devtools?: DevtoolsFacts | null;
  /** 0.3.0(W13): 팀장별 작업본(server/flows/worktree.ts doctorFacts). 작업본을 쓰는 프로젝트가 없으면 없다(항목도 없다). */
  worktrees?: WorktreeDoctorFacts | null;
  /** 0.5.0: Codex 설정에 적힌 모델로 띄울 팀원이 있는데 그 모델이 지금 계정의 목록에 없다(codex-model.ts). use 는 IAMCEO 가 대신 쓰는 모델. */
  codexModel?: { model: string; use: string | null } | null;
  /** 0.5.0: 모델을 바꿔 쓰는 중이거나 모델 때문에 멈춘 세션(model-refusal.ts). 없으면 비거나 없다. */
  modelRefusals?: ModelRefusalFacts | null;
  /** 0.4.0: 비서로 바꾼 결과와 멈춘 비서(secretary-report.ts). 알릴 것이 없으면 없다(항목도 없다). */
  secretary?: SecretaryDoctorFacts | null;
}

// ---- 판정 ----

const GiB = 1024 ** 3;
const DISK_FAIL_BYTES = 1 * GiB;
const DISK_WARN_BYTES = 5 * GiB;
const OPEN_APP_FIX = (lang: DoctorLang) => t(lang,
  "Mac 앱의 연결 화면에서 '이 Mac에서 시작'을 누르세요. 명령줄로 쓴다면 iamceo service install.",
  "In the IAMCEO Mac app, press 'Start on this Mac' on the connection screen. From the command line: iamceo service install.");

/** 영어의 수와 낱말: 1 time, 3 times. */
function counted(n: number, word: string): string { return `${n} ${word}${n === 1 ? "" : "s"}`; }

function gb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes >= 100e9 ? 0 : 1)} GB`;
}

function ago(ms: number, lang: DoctorLang): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return t(lang, `${minutes}분 전`, `${minutes} min ago`);
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t(lang, `${hours}시간 전`, `${hours} h ago`);
  return t(lang, `${Math.round(hours / 24)}일 전`, `${Math.round(hours / 24)} days ago`);
}

/** problem(0.4.0): 새 앱이 앞에 크게 보이는 한 문장(무엇이 안 되는가). 확인 필요·문제일 때만 싣고, 그때 detail 은 '자세히' 안으로 들어간다. */
function check(id: (typeof DOCTOR_CHECK_IDS)[number], state: DoctorCheck["state"], title: string, detail?: string, fix?: string, problem?: string): DoctorCheck {
  return { id, state, title, ...(detail ? { detail } : {}), ...(fix ? { fix } : {}), ...(problem && (state === "warn" || state === "fail") ? { problem } : {}) };
}

function serverCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const title = t(lang, "서버", "Server");
  const s = f.server;
  switch (s.state) {
    case "running":
      if (!s.ready) return check("server", "warn", title, t(lang, `시작하는 중 · ${s.version}`, `Starting · ${s.version}`), t(lang, "잠시 뒤 다시 확인하세요.", "Check again in a moment."), t(lang, "서버가 시작하는 중입니다", "The server is starting"));
      return check("server", "ok", title, s.legacy
        ? t(lang, `실행 중 · ${s.version} (점검을 모르는 이전 버전이라 이 Mac에서 직접 확인했습니다)`, `Running · ${s.version} (an older server; checked locally)`)
        : t(lang, `실행 중 · ${s.version}`, `Running · ${s.version}`));
    case "starting":
      return check("server", "warn", title, t(lang, "시작하는 중입니다", "Starting"), t(lang, "잠시 뒤 다시 확인하세요.", "Check again in a moment."), t(lang, "서버가 시작하는 중입니다", "The server is starting"));
    case "auth":
      return check("server", "fail", title, t(lang, "서버가 이 Mac 설정의 접속 코드를 받지 않습니다", "The server rejected this Mac's access code"),
        t(lang, "Mac을 다시 시작하면 서버가 설정을 다시 읽습니다.", "Restart the Mac so the server reloads its settings."));
    case "down":
      return check("server", "fail", title, t(lang, "서버에 연결하지 못했습니다(꺼져 있음)", "Could not reach the server (not running)"), OPEN_APP_FIX(lang));
    case "slow":
      return check("server", "warn", title, t(lang, "서버는 켜져 있지만 점검이 늦습니다. 이 Mac에서 직접 확인했습니다", "The server is running, but its check is taking too long; checked locally"),
        t(lang, "잠시 뒤 다시 실행하세요.", "Run it again in a moment."), t(lang, "서버의 점검이 늦습니다", "The server's check is slow"));
    case "missing_home":
      return check("server", "fail", title, t(lang, "이 Mac에서 IAMCEO를 아직 시작한 적이 없습니다", "IAMCEO has not been started on this Mac yet"), OPEN_APP_FIX(lang));
  }
}

function engineCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const title = t(lang, "실행 엔진", "Engine (herdr-core)");
  const e = f.engine;
  // Homebrew 의 다시 설치는 서버를 내리고 로그인 항목을 지운다. 끝난 뒤 앱에서 다시 등록해야 서버가 뜬다.
  const reinstall = t(lang, "IAMCEO 앱을 다시 설치하세요. Homebrew로 설치했다면 brew reinstall --cask yehsung/tap/iamceo 뒤 앱에서 ‘이 Mac에서 시작’을 한 번 누르세요.",
    "Reinstall the IAMCEO app. With Homebrew: brew reinstall --cask yehsung/tap/iamceo, then press 'Start on this Mac' in the app once.");
  if (!e.installed) return check("engine", "fail", title, t(lang, "실행 엔진(herdr-core)을 찾지 못했습니다", "herdr-core was not found"), reinstall,
    t(lang, "실행 엔진이 없어 팀장이 일할 수 없습니다", "Sessions can't work because the engine is missing"));
  if (e.status?.state === "unresponsive") {
    return check("engine", "fail", title, t(lang, "실행 엔진이 60초 넘게 답하지 않습니다", "The engine has not answered for over 60 seconds"),
      t(lang, "잠시 기다려도 그대로면 Mac을 다시 시작하세요. 팀장 세션은 서버가 다시 엽니다.", "If it stays this way, restart the Mac. The server reopens the sessions."),
      t(lang, "실행 엔진이 응답하지 않아 팀장이 멈춰 있습니다", "Sessions are stuck because the engine isn't responding"));
  }
  if (e.status?.state === "version_mismatch") {
    return check("engine", "warn", title,
      t(lang, `떠 있는 실행 엔진(${e.status.version ?? "버전 모름"})이 이 서버의 버전(${e.status.expectedVersion ?? CORE_VERSION})과 다릅니다`,
        `The running engine (${e.status.version ?? "unknown"}) differs from this server's (${e.status.expectedVersion ?? CORE_VERSION})`),
      t(lang, "IAMCEO를 최신 버전으로 다시 설치해 주세요.", "Reinstall the latest IAMCEO."),
      t(lang, "실행 엔진의 버전이 IAMCEO와 맞지 않습니다", "The engine version doesn't match IAMCEO"));
  }
  if (e.available === true) return check("engine", "ok", title, e.version ? t(lang, `사용 가능 · ${e.version}`, `Available · ${e.version}`) : t(lang, "사용 가능", "Available"));
  if (e.available === null) {
    return check("engine", "unknown", title, t(lang, `설치됨${e.version ? ` · ${e.version}` : ""} · 서버가 꺼져 있어 동작은 확인하지 못했습니다`,
      `Installed${e.version ? ` · ${e.version}` : ""} · not checked while the server is down`));
  }
  return check("engine", "fail", title, e.detail ? t(lang, `사용할 수 없음 · ${e.detail}`, `Unavailable · ${englishOf(e.detail) ?? e.detail}`) : t(lang, "실행 엔진에 연결하지 못했습니다", "Could not connect to the engine"),
    t(lang, "잠시 뒤 다시 확인하세요. 그대로면 Mac을 다시 시작하세요.", "Check again in a moment. If it stays, restart the Mac."),
    t(lang, "실행 엔진에 연결하지 못해 팀장이 일할 수 없습니다", "Sessions can't work because the engine can't be reached"));
}

function versionOf(f: DoctorFacts, provider: CliProvider): string | null {
  return f.cliVersions?.find(info => info.provider === provider)?.version ?? null;
}

/** 0.2.11: 그 CLI 에 새 판이 있으면 판 뒤에 붙일 ' · 새 판 X'. 앱(옛 앱 포함)과 iamceo doctor 가 그대로 보인다. */
function newVersionNote(f: DoctorFacts, provider: CliProvider, lang: DoctorLang): string {
  const update = f.cliUpdates?.find(info => info.cli === provider);
  return update?.available && update.latest ? t(lang, ` · 새 판 ${update.latest}`, ` · new version ${update.latest}`) : "";
}

/** 서버는 못 찾지만 터미널(로그인 셸)의 PATH 에는 있는 CLI 의 폴더. nvm·fnm·mise 로 깐 것이 이렇다. 없거나 셸을 읽지 못했으면 undefined. */
function terminalFolder(f: DoctorFacts, command: string): { dir: string; pending: boolean } | undefined {
  return f.devtools?.path?.missing.find(item => item.commands.includes(command));
}

/** 폴더 경로에서 사람이 아는 이름을 찾는다. 앞의 것이 먼저다. */
const FOLDER_NAMES: [RegExp, string, string][] = [
  [/openjdk|\/(jdk|java|jre)[^/]*\/|JavaVirtualMachines|\.jenv/i, "Java", "Java"],
  [/anaconda|miniconda|miniforge|mambaforge/i, "Anaconda(Python)", "Anaconda (Python)"],
  [/\/Android\/sdk\/emulator/i, "Android 에뮬레이터", "Android emulator"],
  [/\/Android\/sdk|\/android-sdk/i, "Android 개발 도구", "Android SDK"],
  [/\/\.cargo\//, "Rust", "Rust"],
  [/\/\.maestro\//, "Maestro", "Maestro"],
  [/\/flutter\//i, "Flutter", "Flutter"],
  [/google-cloud-sdk/, "Google Cloud", "Google Cloud"],
  [/\/\.pyenv\/|\/Python(\.framework|\/)/, "Python", "Python"],
  [/\/\.(rbenv|rvm)\/|\/ruby[^/]*\//, "Ruby", "Ruby"],
  [/\/\.(nvm|fnm|volta|nodenv)\/|fnm_multishells/, "Node.js", "Node.js"],
  [/\/\.npm-global\/|\/node_modules\/\.bin$/, "npm으로 설치한 도구", "tools installed with npm"],
  [/\/go\/bin$/, "Go로 설치한 도구", "tools installed with Go"],
  [/\/(homebrew|local|Homebrew)\/sbin$/, "Homebrew 관리 명령", "Homebrew admin commands"],
];
/** 사람이 부를 만한 명령만(숨은 파일·설치 뒤 스크립트·확장자가 붙은 파일을 뺀다). 하나도 없으면 받은 그대로. */
function callableCommands(commands: readonly string[]): string[] {
  const plain = commands.filter(name => /^[A-Za-z][A-Za-z0-9+_-]*$/.test(name));
  return plain.length ? plain : [...commands];
}
/** 0.4.0: 터미널에만 있는 폴더를 화면에서 부르는 이름. 아는 자리면 도구 이름(Java·Android 에뮬레이터), 모르면 그 안의 명령 셋까지. */
export function toolFolderLabel(dir: string, commands: readonly string[], lang: DoctorLang = "ko"): string {
  const known = FOLDER_NAMES.find(([pattern]) => pattern.test(dir));
  if (known) return t(lang, known[1], known[2]);
  const names = callableCommands(commands);
  return `${names.slice(0, 3).join(", ")}${names.length > 3 ? t(lang, " 등", " and more") : ""}` || dir;
}

/** '설치하지 않음'이 아니라 '터미널에는 있다'. 다시 깔 일이 아니므로 폴더를 서비스 PATH 에 더하는 단추를 그 줄에 바로 단다. */
function terminalOnlyCheck(f: DoctorFacts, lang: DoctorLang, found: { dir: string; pending: boolean }, line: { id: string; title: string; name: string; command: string; state: DoctorCheck["state"] }): DoctorCheck {
  const home = f.devtools?.home, dir = home && found.dir.startsWith(`${home}/`) ? `~${found.dir.slice(home.length)}` : found.dir;
  return { id: line.id, state: line.state, title: line.title,
    detail: t(lang, `터미널에는 ${line.name}가 있지만 서버가 찾지 못합니다 · ${dir}`, `${line.name} is available in Terminal, but the server can't find it · ${dir}`),
    // 단추 이름은 부르지 않는다(앱의 버전마다 다르다). 단추가 없는 자리(명령줄, 다른 기기)에서 다시 시작하는 법은 more 에 둔다.
    fix: found.pending ? t(lang, "추가해 두었습니다. 서버나 Mac을 다시 시작하면 적용됩니다.", "It has been added. It takes effect once the server or the Mac restarts.")
      : t(lang, "다시 설치하지 않아도 됩니다. 추가한 뒤 서버나 Mac을 다시 시작하면 됩니다.", "You don't need to reinstall it. Add it, then restart the server or the Mac."),
    more: t(lang, "터미널에서 서버 다시 시작: iamceo service install --restart", "Restart the server in Terminal: iamceo service install --restart"),
    ...(line.state === "fail" || line.state === "warn" ? { problem: found.pending ? t(lang, `서버를 다시 시작하면 ${line.name}를 쓸 수 있습니다`, `Restart the server to start using ${line.name}`)
      : t(lang, `이 Mac에 있는 ${line.name}를 IAMCEO가 찾지 못합니다`, `IAMCEO can't find ${line.name} on this Mac`) } : {}),
    actions: [{ kind: "service_path_add", dir: found.dir, commands: [line.command], pending: found.pending, label: line.name }] };
}

/** 0.5.0: 셋 중 하나만 쓸 수 있으면 된다. 깔려 있고 '로그인 안 됨'으로 확인되지 않은 것을 쓸 수 있는 것으로 본다. */
const usableAi = (f: DoctorFacts): boolean => LEAD_AI_ORDER.some(cli => f.providers[cli]?.installed && f.providers[cli]?.login !== "no");
/**
 * 쓸 수 있는 AI 가 하나도 없을 때 그것을 문제로 알릴 줄 하나. 있으면 null 이고, 이때 나머지 AI 의 줄은 문제가 되지 않는다.
 * 깔려 있는 것(로그인만 남았다), 터미널에만 있는 것(폴더만 더하면 된다), 아무것도 없으면 Claude 줄 차례다.
 */
function blockedAi(f: DoctorFacts): CliProvider | null {
  if (usableAi(f)) return null;
  return LEAD_AI_ORDER.find(cli => f.providers[cli]?.installed) ?? LEAD_AI_ORDER.find(cli => terminalFolder(f, CLI_INFO[cli].program)) ?? "claude";
}
/** 깔려 있지 않은 AI 의 판정: 그것이 까닭이면 문제, 쓰던 팀장이 있으면 확인 필요(다른 AI 도 없으면 문제), 아니면 선택. */
function missingAiState(f: DoctorFacts, cli: CliProvider, inUse: boolean): DoctorCheck["state"] {
  const blocked = blockedAi(f);
  return blocked === cli || (blocked && inUse) ? "fail" : inUse ? "warn" : "unknown";
}
const notInstalled = (lang: DoctorLang) => t(lang, "설치하지 않았습니다 · 쓰지 않으면 괜찮습니다", "Not installed · optional");

/** 0.5.0: 쓸 수 있는 CLI 인데 정해진 모델을 지금 계정이 못 쓴다. 문제가 없으면 받은 줄 그대로다. */
function modelIssue(f: DoctorFacts, lang: DoctorLang, line: DoctorCheck, cli: CliProvider): DoctorCheck {
  const now = f.modelRefusals?.[cli], listed = cli === "codex" ? f.codexModel : null;
  if (!f.providers[cli]?.installed || line.state === "fail" || line.state === "warn" || !now && !listed) return line;
  const model = listed?.model ?? now?.model ?? null, use = now?.use ?? listed?.use ?? null, held = now?.held ?? 0;
  const named = model ? t(lang, `정해진 모델(${model})을 이 계정에서 쓸 수 없습니다`, `The selected model (${model}) isn't available to this account`)
    : t(lang, "기본 모델을 이 계정에서 쓸 수 없습니다", "The default model isn't available to this account");
  const effect = held ? t(lang, `${held}개 세션이 모델을 바꾸기를 기다립니다`, `${counted(held, "session")} ${held === 1 ? "is" : "are"} waiting for a different model`)
    : use ? t(lang, `대신 ${use} 모델로 시작합니다`, `${use} is used instead`) : null;
  return { ...line, state: "warn", detail: [line.detail, named, effect].filter(Boolean).join(" · "),
    fix: (held ? t(lang, "설정 → AI 모델이나 팀 화면에서 쓸 수 있는 모델로 바꾸면 기다리던 일을 이어서 합니다.", "Pick an available model under Settings → AI models or in Team, and the waiting work will continue.")
      : t(lang, "지금도 일할 수 있습니다. 모델을 직접 정하려면 설정 → AI 모델에서 고르세요.", "Work can continue as is. To choose the model yourself, pick one under Settings → AI models."))
      + (listed ? t(lang, " Codex 설정 파일(~/.codex/config.toml)의 model을 고쳐도 됩니다.", " You can also change model in the Codex settings file (~/.codex/config.toml).") : ""),
    problem: t(lang, `${CLI_INFO[cli].short}에 정해진 모델을 이 계정에서 쓸 수 없습니다`, `The model set for ${CLI_INFO[cli].short} isn't available to this account`) };
}

/** 모델 사실 둘(codexModel·modelRefusals). 서버와 명령줄이 같이 쓴다. 읽지 못하면 비운다. */
function modelFacts(db: Database | null, homes: { claudeHome?: string; codexHome?: string }, cliVersions: CliVersionInfo[] | null, now: Date, env?: NodeJS.ProcessEnv): Pick<DoctorFacts, "codexModel" | "modelRefusals"> {
  try {
    const models = new ModelCatalogReader(homes, env),
      // 설정 파일의 모델로 띄울 Codex 팀원이 없으면(Codex 를 쓰지 않거나 모델을 모두 골라 두었으면) 그 파일에 무엇이 적혀 있든 알릴 일이 아니다.
      wanted = db && configuredModels({ db }).some(member => member.cli === "codex" && member.model === null) ? codexConfigModel(models.codexHome).model : null;
    const listed = wanted ? codexAccountModels({ home: models.codexHome, version: cliVersions?.find(info => info.provider === "codex")?.version ?? null, env, now: now.getTime() }) : null;
    return { codexModel: wanted && listed && !listed.has(wanted) ? { model: wanted, use: models.read().codex.models.find(m => listed.has(m.value))?.value ?? null } : null,
      modelRefusals: db ? modelRefusalFacts({ db }) : null };
  } catch { return {}; }
}

function claudeCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const p = f.providers.claude;
  const version = versionOf(f, "claude");
  const installed = t(lang, `설치됨${version ? ` · ${version}` : ""}`, `Installed${version ? ` · ${version}` : ""}`) + newVersionNote(f, "claude", lang);
  if (!p.installed) {
    const terminal = terminalFolder(f, CLI_INFO.claude.program), inUse = f.claudeInUse === true, state = missingAiState(f, "claude", inUse);
    if (terminal) return terminalOnlyCheck(f, lang, terminal, { id: "claude", title: "Claude Code", name: "Claude Code", command: CLI_INFO.claude.program, state });
    if (blockedAi(f) === "claude") return check("claude", "fail", "Claude Code", t(lang, "Claude Code, Codex CLI, Antigravity CLI(Gemini)를 모두 찾지 못했습니다", "None of Claude Code, the Codex CLI or the Antigravity CLI (Gemini) was found"),
      t(lang, "셋 중 하나만 설치하고 로그인하면 됩니다. Claude Code(claude.com/claude-code)라면 터미널에서 claude를, Codex CLI(npm install -g @openai/codex)라면 codex를, Antigravity CLI(antigravity.google)라면 agy를 한 번 실행해 로그인하세요.",
        "You only need one of the three, signed in. Install Claude Code (claude.com/claude-code) and run claude, the Codex CLI (npm install -g @openai/codex) and run codex, or the Antigravity CLI (antigravity.google) and run agy once in Terminal to sign in."),
      t(lang, "이 Mac에 쓸 수 있는 AI가 없습니다", "This Mac has no AI to work with"));
    if (inUse) return check("claude", state, "Claude Code", t(lang, "Claude Code를 쓰는 세션이 있는데 Claude Code를 찾지 못했습니다", "Some sessions use Claude Code, but it was not found"),
      t(lang, "Claude Code를 설치하고(claude.com/claude-code) 터미널에서 claude를 한 번 실행해 로그인하세요.",
        "Install Claude Code (claude.com/claude-code), then run claude once in Terminal and sign in."),
      t(lang, "Claude Code가 설치되어 있지 않아 Claude 팀장이 일할 수 없습니다", "Claude sessions can't work because Claude Code isn't installed"));
    return { ...check("claude", "unknown", "Claude Code", notInstalled(lang)), unused: true };
  }
  if (p.login === "yes") return check("claude", "ok", "Claude Code", `${installed} · ${t(lang, "로그인됨", "signed in")}`);
  if (p.login === "no") {
    const optional = f.claudeInUse === false && usableAi(f);
    return { ...check("claude", blockedAi(f) === "claude" ? "fail" : optional ? "unknown" : "warn", "Claude Code", `${installed} · ${t(lang, "로그인 기록을 찾지 못했습니다", "no sign-in found")}`,
      t(lang, "로그인하지 않으면 팀장이 시작하지 못하고 멈춥니다. 앱의 설정 → AI 모델 → AI 계정에서 로그인하거나, 터미널에서 claude를 실행해 로그인하세요.",
        "Without it, sessions stop right after starting. Sign in under Settings → AI models → AI accounts in the app, or run claude in Terminal."),
      t(lang, "Claude Code에 로그인해야 합니다", "Sign in to Claude Code")), ...(optional ? { unused: true as const } : {}) };
  }
  return check("claude", "unknown", "Claude Code", `${installed} · ${t(lang, "로그인은 세션을 열 때 확인합니다", "sign-in is checked when a session starts")}`);
}

function codexCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const p = f.providers.codex;
  const version = versionOf(f, "codex");
  const installed = t(lang, `설치됨${version ? ` · ${version}` : ""}`, `Installed${version ? ` · ${version}` : ""}`) + newVersionNote(f, "codex", lang);
  if (!p.installed) {
    const terminal = terminalFolder(f, CLI_INFO.codex.program), state = missingAiState(f, "codex", f.codexInUse === true);
    if (terminal) return terminalOnlyCheck(f, lang, terminal, { id: "codex", title: "Codex", name: "Codex", command: CLI_INFO.codex.program, state });
    if (f.codexInUse) {
      return check("codex", state, "Codex", t(lang, "Codex를 쓰는 세션이 있는데 Codex를 찾지 못했습니다", "Some sessions use Codex, but Codex was not found"),
        t(lang, "Codex CLI를 설치하고(npm install -g @openai/codex) 터미널에서 codex를 한 번 실행해 로그인하세요.",
          "Install the Codex CLI (npm install -g @openai/codex), then run codex once in Terminal and sign in."),
        t(lang, "Codex가 설치되어 있지 않아 Codex 팀장이 일할 수 없습니다", "Codex sessions can't work because Codex isn't installed"));
    }
    return { ...check("codex", "unknown", "Codex", notInstalled(lang)), unused: true };
  }
  if (p.login === "yes") return check("codex", "ok", "Codex", `${installed} · ${t(lang, "로그인됨", "signed in")}`);
  if (p.login === "no") {
    // 다른 AI 도 쓸 수 없으면 '쓰지 않는 것'이 아니다: 여기에 로그인하면 시작할 수 있다.
    const optional = f.codexInUse === false && usableAi(f);
    return { ...check("codex", blockedAi(f) === "codex" ? "fail" : optional ? "unknown" : "warn", "Codex", `${installed} · ${t(lang, "로그인 기록을 찾지 못했습니다", "no sign-in found")}`,
      t(lang, "Codex를 쓰려면 앱의 설정 → AI 모델 → AI 계정에서 로그인하거나, 터미널에서 codex를 실행해 로그인하세요.", "To use Codex, sign in under Settings → AI models → AI accounts in the app, or run codex in Terminal."),
      t(lang, "Codex에 로그인해야 합니다", "Sign in to Codex")), ...(optional ? { unused: true as const } : {}) };
  }
  return check("codex", "unknown", "Codex", `${installed} · ${t(lang, "로그인은 세션을 열 때 확인합니다", "sign-in is checked when a session starts")}`);
}

/** 고정 목록(DOCTOR_CHECK_IDS) 밖의 점검 id. Antigravity CLI(agy)가 깔려 있거나 Gemini 를 쓰는 총괄·팀장이 있을 때만 Codex 다음에 붙는다. */
export const DOCTOR_GEMINI_CHECK_ID = "gemini";
/** 이 안에 대화가 돌았으면 '최근에 동작했다'고 적는다. */
const GEMINI_ACTIVE_RECENT_MS = 7 * 86_400_000;

/**
 * Gemini(Antigravity CLI, `agy`). 깔려 있지 않고 쓰는 팀장도 없으면 항목을 만들지 않는다(쓰지 않는 사람에게는 보이지 않는다).
 * 로그인은 판정하지 않는다: agy 는 브라우저로 로그인하고, 로그인 상태를 읽을 명령이나 확인된 기록이 없다(Codex 기준으로 보지 않는다).
 * Gemini 팀장의 상태줄 기록에 최근 대화가 돌던 흔적이 있으면 그것만 '정상'의 근거로 삼는다.
 */
function geminiCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck | null {
  const p = f.providers.gemini;
  const inUse = f.geminiInUse === true, blocked = blockedAi(f) === "gemini";
  if (!p?.installed && !inUse && !blocked) return null;
  const id = DOCTOR_GEMINI_CHECK_ID, title = CLI_INFO.gemini.short;
  const firstRun = t(lang, "이 Mac의 터미널에서 agy를 한 번 실행해 로그인과 첫 설정(약관 동의)을 끝내세요.",
    "run agy once in Terminal on this Mac to sign in and finish the first-run setup (terms).");
  if (!p?.installed) {
    const terminal = terminalFolder(f, CLI_INFO.gemini.program), state = missingAiState(f, "gemini", inUse);
    if (terminal) return terminalOnlyCheck(f, lang, terminal, { id, title, name: "Antigravity CLI", command: CLI_INFO.gemini.program, state });
    return { id, state, title, problem: t(lang, "Antigravity CLI가 설치되어 있지 않아 Gemini 팀장이 일할 수 없습니다", "Gemini sessions can't work because the Antigravity CLI isn't installed"),
      detail: t(lang, "Gemini를 쓰는 세션이 있는데 Antigravity CLI(agy)를 찾지 못했습니다", "Some sessions use Gemini, but the Antigravity CLI (agy) was not found"),
      fix: t(lang, `Antigravity CLI를 설치한 뒤(curl -fsSL https://antigravity.google/cli/install.sh | bash) ${firstRun}`,
        `Install the Antigravity CLI (curl -fsSL https://antigravity.google/cli/install.sh | bash), then ${firstRun}`) };
  }
  const version = versionOf(f, "gemini");
  const installed = t(lang, `Antigravity CLI 설치됨${version ? ` · ${version}` : ""}`, `Antigravity CLI installed${version ? ` · ${version}` : ""}`) + newVersionNote(f, "gemini", lang);
  // 0.5.0: 서버가 계정을 읽어 로그인이나 첫 설정이 남은 것을 확인했을 때만 "no" 다(serverDoctorFacts). 쓰지 않으면 예전처럼 권하지 않는다.
  if (p.login === "no" && (blocked || inUse)) return { id, state: blocked ? "fail" : "warn", title, detail: `${installed} · ${t(lang, "로그인이나 첫 설정이 남았습니다", "sign-in or first-run setup is not finished")}`,
    fix: t(lang, `앱의 설정 → AI 모델 → AI 계정에서 로그인하거나, ${firstRun}`, `Sign in under Settings → AI models → AI accounts in the app, or ${firstRun}`),
    problem: t(lang, "Gemini에 로그인해야 합니다", "Sign in to Gemini") };
  const activeAt = f.geminiActiveAt ? Date.parse(f.geminiActiveAt) : NaN;
  const age = f.now.getTime() - activeAt;
  if (Number.isFinite(age) && age <= GEMINI_ACTIVE_RECENT_MS) {
    return { id, state: "ok", title, detail: `${installed} · ${t(lang, `마지막 대화 ${ago(age, lang)}`, `last conversation ${ago(age, lang)}`)}` };
  }
  const detail = `${installed} · ${t(lang, "로그인은 세션을 열 때 확인합니다", "sign-in is checked when a session starts")}`;
  // 쓰는 팀장이 있을 때만 첫 설정 안내를 붙인다. 깔려만 있고 쓰지 않으면 아무것도 권하지 않는다.
  return inUse
    ? { id, state: "unknown", title, detail, fix: t(lang, `Gemini 팀장이 시작하지 못하고 멈추면 ${firstRun}`, `If a Gemini session stops right after starting, ${firstRun}`) }
    : { id, state: "unknown", title, detail, unused: true };
}

function cliVersionCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const title = t(lang, "CLI 버전", "CLI versions");
  if (!f.cliVersions) return check("cli_version", "unknown", title, t(lang, "확인하지 못했습니다", "Not checked"));
  const name = (provider: CliProvider) => CLI_INFO[provider].name;
  const installed = f.cliVersions.filter(info => info.installed);
  if (!installed.length) return check("cli_version", "unknown", title, t(lang, "설치된 CLI가 없습니다", "No CLI installed"));
  // Antigravity CLI 는 Gemini 를 쓰는 총괄·팀장이 있을 때만 '확인되지 않은 버전'으로 알린다. 깔려만 있고 IAMCEO 에서 쓰지 않으면 알리지 않는다.
  const unverified = installed.filter(info => info.version && !info.known && (info.provider !== "gemini" || f.geminiInUse === true));
  if (unverified.length) {
    const list = unverified.map(info => `${name(info.provider)} ${info.version}`).join(", ");
    // 대표가 지금 할 일이 없는 알림이다. 새 앱은 앞에 띄우지 않고 '참고'로 접어 둔다(advisory). 옛 앱에는 예전처럼 확인 필요로 보인다.
    return { ...check("cli_version", "warn", title, t(lang, `확인되지 않은 CLI 버전: ${list}`, `Unverified CLI version: ${list}`),
      t(lang, "IAMCEO 새 버전이 나오면 올려 주세요. 그 전에 팀장이 확인 창 앞에서 멈추면 터미널을 열어 직접 답하세요.",
        "Update IAMCEO when a new version is out. Until then, if a session stops at a prompt, open its terminal and answer it yourself."),
      t(lang, "IAMCEO가 아직 확인하지 않은 새 버전을 쓰고 있습니다", "You're using a newer version that IAMCEO hasn't verified yet")), advisory: true };
  }
  const verified = installed.filter(info => info.version && info.known);
  if (!verified.length) return check("cli_version", "unknown", title, t(lang, "버전을 읽지 못했습니다", "Could not read the versions"));
  const list = verified.map(info => `${name(info.provider)} ${info.version}`).join(" · ");
  return check("cli_version", "ok", title, t(lang, `${list} (확인된 버전)`, `${list} (verified)`));
}

/**
 * N(C8) 합치기: HTTPS 주소를 켜 두었을 때만 tailscale 항목의 설명 끝에 붙인다(켠 적이 없으면 아무것도 붙이지 않는다).
 * 확인이 안 되면 설정의 HTTPS 주소 줄과 같은 문장을 그대로 보인다. 주소(이 Mac 의 이름)는 싣지 않는다(진단 파일에도 들어간다).
 */
function httpsNote(ts: TailscaleFacts, lang: DoctorLang): string {
  const https = ts.https;
  if (!https) return "";
  if (https.state === "on") return t(lang, " · HTTPS 주소 켜짐", " · HTTPS address on");
  if (!https.problem) return https.state === "pending" ? t(lang, " · HTTPS 주소 확인 중", " · HTTPS address being checked") : "";
  return t(lang, ` · HTTPS 주소 확인 필요: ${https.problem.message}`, " · HTTPS address needs attention (see the HTTPS address row in Settings › Connection)");
}

function tailscaleCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const ts = f.tailscale;
  const turnOn = t(lang, "메뉴 막대에서 Tailscale을 켜세요.", "Turn on Tailscale from the menu bar.");
  if (ts.status?.state === "off") {
    return check("tailscale", "fail", "Tailscale", t(lang, "꺼져 있습니다 · iPhone에서 연결할 수 없습니다", "Off · the iPhone cannot connect"), turnOn, t(lang, "iPhone에서 이 Mac에 연결할 수 없습니다", "The iPhone can't connect to this Mac"));
  }
  // 이 서버를 가리키는 HTTPS 주소가 Tailscale Funnel 로 인터넷에 열려 있다. 정상(ok)으로 두지 않고 끄는 법을 낸다.
  if (ts.https?.problem?.code === "tailnet_https_funnel" && (ts.address || !ts.auto)) {
    return check("tailscale", "warn", "Tailscale", (ts.address ? t(lang, `켜짐 · ${ts.address}`, `On · ${ts.address}`) : t(lang, "접속 주소를 직접 정해 둔 설치", "Addresses are set by hand")) + httpsNote(ts, lang),
      t(lang, "터미널에서 tailscale funnel --https=443 off 로 인터넷 공개를 끄세요. IAMCEO는 인터넷 공개를 켜지 않습니다.",
        "Turn off the internet exposure in Terminal: tailscale funnel --https=443 off. IAMCEO never opens the server to the internet."),
      t(lang, "이 서버가 인터넷에 공개되어 있습니다", "This server is open to the internet"));
  }
  // Tailscale 자체는 정상이어도 켜 둔 HTTPS 주소를 확인해야 하면 앱이 '참고'로 센다(정상 속에 묻히지 않게).
  if (ts.address) return { ...check("tailscale", "ok", "Tailscale", t(lang, `켜짐 · ${ts.address}`, `On · ${ts.address}`) + httpsNote(ts, lang)), ...(ts.https?.problem ? { advisory: true as const } : {}) };
  if (!ts.auto) return check("tailscale", "unknown", "Tailscale", t(lang, "접속 주소를 직접 정해 둔 설치라 확인하지 않습니다", "Addresses are set by hand; not checked") + httpsNote(ts, lang));
  if (ts.everOpened) {
    return check("tailscale", "fail", "Tailscale", t(lang, "Tailscale 주소를 찾지 못했습니다 · iPhone에서 연결할 수 없습니다", "No Tailscale address · the iPhone cannot connect"), turnOn, t(lang, "iPhone에서 이 Mac에 연결할 수 없습니다", "The iPhone can't connect to this Mac"));
  }
  return { ...check("tailscale", "unknown", "Tailscale", t(lang, "이 Mac에서 Tailscale을 찾지 못했습니다 · iPhone을 쓰지 않으면 괜찮습니다", "Tailscale not found on this Mac · fine without an iPhone"),
    t(lang, "iPhone에서 쓰려면 Mac과 iPhone에 Tailscale을 설치하고 같은 계정으로 켜세요.", "To use the iPhone, install Tailscale on both and sign in with the same account.")), unused: true };
}

function serviceCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const title = t(lang, "자동 시작", "Start at login");
  const autoStart = t(lang, "Mac을 다시 시작하면 IAMCEO가 자동으로 켜지지 않습니다", "IAMCEO won't start by itself after the Mac restarts");
  const autoOff = t(lang, "자동 시작에 등록된 서버가 꺼져 있습니다", "The server registered to start by itself isn't running");
  const s = f.service;
  switch (s.state) {
    case "running": return check("service", "ok", title, t(lang, "로그인 항목으로 등록됨 · 실행 중", "Registered as a login item · running"));
    case "loaded":
      return check("service", "warn", title, t(lang, "등록됨 · 지금은 꺼져 있습니다", "Registered · not running now"), OPEN_APP_FIX(lang), autoOff);
    case "not_loaded":
      return check("service", "warn", title, t(lang, "등록 파일은 있지만 켜져 있지 않습니다", "Registered but not loaded"), OPEN_APP_FIX(lang), autoOff);
    case "missing":
      return check("service", f.server.state === "running" ? "warn" : "fail", title,
        t(lang, "로그인 항목으로 등록되지 않았습니다 · Mac을 다시 시작하면 서버가 뜨지 않습니다", "Not registered · the server will not start after a restart"), OPEN_APP_FIX(lang), autoStart);
    case "other_home":
      return check("service", "warn", title, t(lang, "다른 데이터 폴더를 쓰는 서버가 등록돼 있습니다", "A server for another data folder is registered"), undefined,
        t(lang, "Mac을 다시 시작하면 다른 데이터 폴더의 서버가 켜집니다", "After the Mac restarts, a server for another data folder will start"));
    case "unknown":
      return check("service", "unknown", title, t(lang, "확인하지 못했습니다", "Not checked"));
  }
}

/** 저장 공간이 모자라 실패했는가(BackupManager.status 의 cause: 분류한 이름이나 오류 코드). */
export const isSpaceCause = (cause: string | null): boolean => !!cause && ["storage_full", "ENOSPC", "EDQUOT", "SQLITE_FULL"].includes(cause);

function backupCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const title = t(lang, "백업", "Backup");
  const b = f.backup;
  if (!b) return check("backup", "unknown", title, t(lang, "확인하지 못했습니다", "Not checked"));
  const keepOn = t(lang, "Mac과 서버를 켜 두면 하루에 한 번 만듭니다.", "Keep the Mac and server on; a backup is made once a day.");
  if (b.failing) {
    return check("backup", "fail", title,
      t(lang, `정기 백업이 ${b.failures}번 이어서 실패했습니다${b.cause ? ` (${b.cause})` : ""}`, `The daily backup failed ${counted(b.failures, "time")} in a row${b.cause ? ` (${b.cause})` : ""}`),
      isSpaceCause(b.cause) ? t(lang, "Mac의 저장 공간을 확인하세요. 서버가 스스로 다시 시도합니다.", "Check the Mac's free space. The server retries by itself.")
        : t(lang, "서버 로그(~/.iamceo/logs/server.err.log)에서 [backup]이 적힌 줄의 원인을 확인하세요. 서버가 스스로 다시 시도합니다.", "Check the lines marked [backup] in the server log (~/.iamceo/logs/server.err.log). The server retries by itself."),
      t(lang, "백업이 계속 실패하고 있습니다", "Backups keep failing"));
  }
  if (!b.lastSuccessAt) {
    if (b.homeAgeMs !== null && b.homeAgeMs < 2 * b.intervalMs) {
      return check("backup", "unknown", title, t(lang, "아직 백업이 없습니다 · 서버가 하루에 한 번 만듭니다", "No backup yet · made once a day"));
    }
    return check("backup", "warn", title, t(lang, "백업을 찾지 못했습니다", "No backup found"), keepOn, t(lang, "아직 백업이 하나도 없습니다", "There is no backup yet"));
  }
  const age = f.now.getTime() - Date.parse(b.lastSuccessAt);
  if (age > 2 * b.intervalMs) return check("backup", "warn", title, t(lang, `마지막 백업이 ${ago(age, lang)}입니다`, `Last backup ${ago(age, lang)}`), keepOn, t(lang, `마지막 백업이 ${ago(age, lang)}입니다`, `The last backup was ${ago(age, lang)}`));
  if (b.missingAttachments) {
    const { count, names } = b.missingAttachments, some = `${names.slice(0, 3).join(", ")}${count > 3 ? " …" : ""}`, pictures = b.missingPictures?.count ?? 0;
    const one = count + pictures === 1;
    return check("backup", "warn", title,
      t(lang, `마지막 백업 ${ago(age, lang)} · 첨부 파일 ${count}개${pictures ? `와 자료 그림 ${pictures}개` : ""}가 없어 빼고 백업했습니다. 없는 첨부: ${some}`,
        `Last backup ${ago(age, lang)} · ${counted(count, "attachment")}${pictures ? ` and ${counted(pictures, "artifact picture")}` : ""} ${one ? "is missing and was" : "are missing and were"} left out. Missing attachments: ${some}`),
      t(lang, `휴지통에 이 파일이 있으면 '되돌려 놓기'를 누르세요. 다음 백업부터 함께 담습니다. 일부러 지운 파일이면 그대로 두어도 됩니다.${pictures ? " 자료 그림은 데이터 폴더의 artifact-media 폴더를 제자리에 돌려놓아야 합니다." : ""}`,
        `If these files are in the Trash, choose Put Back; the next backup will include them. If you deleted them on purpose, you can leave this as it is.${pictures ? " For artifact pictures, put the data folder's artifact-media folder back." : ""}`),
      t(lang, `첨부 파일 ${count}개${pictures ? `와 자료 그림 ${pictures}개` : ""}가 없어 백업에 담지 못했습니다`, `${counted(count, "attachment")}${pictures ? ` and ${counted(pictures, "artifact picture")}` : ""} ${one ? "is" : "are"} missing from the backup`));
  }
  if (b.missingPictures) {
    const { count, files } = b.missingPictures, ids = `${files.slice(0, 3).join(", ")}${files.length > 3 ? " …" : ""}`;
    return check("backup", "warn", title,
      t(lang, `마지막 백업 ${ago(age, lang)} · 자료 그림 ${count}개가 없어 빼고 백업했습니다. 열리지 않는 자료: ${ids}`, `Last backup ${ago(age, lang)} · ${counted(count, "artifact picture")} ${count === 1 ? "is missing and was" : "are missing and were"} left out. Artifacts that cannot be opened: ${ids}`),
      t(lang, "휴지통이나 다른 백업에 데이터 폴더의 artifact-media 폴더가 있으면 제자리에 돌려놓으세요. 어디에도 없으면 iamceo files pictures put-back --allow-missing 을 실행하세요. 파일로 옮긴 그림을 모두 데이터베이스로 되돌리면서 없는 그림만 비워, 자료가 다시 열립니다.",
        "If the Trash or another backup has the data folder's artifact-media folder, put it back. If not, run iamceo files pictures put-back --allow-missing: it moves all pictures back into the database and leaves only the lost ones blank, so the artifacts open again."),
      t(lang, `자료 그림 ${count}개가 없어 백업에 담지 못했습니다`, `${counted(count, "artifact picture")} ${count === 1 ? "is" : "are"} missing from the backup`));
  }
  return check("backup", "ok", title, t(lang, `마지막 백업 ${ago(age, lang)}`, `Last backup ${ago(age, lang)}`));
}

function diskCheck(f: DoctorFacts, lang: DoctorLang): DoctorCheck {
  const title = t(lang, "저장 공간", "Disk space");
  if (!f.disk) return check("disk", "unknown", title, t(lang, "확인하지 못했습니다", "Not checked"));
  const free = t(lang, `남은 공간 ${gb(f.disk.freeBytes)}`, `${gb(f.disk.freeBytes)} free`);
  const fix = t(lang, "Mac의 저장 공간을 비워 주세요(시스템 설정 > 일반 > 저장 공간). 공간이 모자라면 대화와 자료를 저장하지 못합니다.",
    "Free up space (System Settings > General > Storage). Without space, messages and files cannot be saved.");
  const low = t(lang, `Mac의 저장 공간이 부족합니다(${gb(f.disk.freeBytes)} 남음)`, `The Mac is low on space (${gb(f.disk.freeBytes)} left)`);
  // 찾은 것과 제목이 같은 글이면 앱은 '자세히'를 두지 않는다.
  if (f.disk.freeBytes < DISK_FAIL_BYTES) return check("disk", "fail", title, low, fix, low);
  if (f.disk.freeBytes < DISK_WARN_BYTES) return check("disk", "warn", title, low, fix, low);
  return check("disk", "ok", title, free);
}

/**
 * E10: 고쳐 둔 역할 지침. 고친 것이 있을 때만 붙는다(고정 목록 밖의 `roles`). 통째 교체 파일에 기준판 표지가 없거나 옛것이면,
 * 또는 승인 규칙이 빠졌으면, 또는 덧붙임 파일을 읽지 못하면 확인 필요. 읽을 수 있는 덧붙임(<kind>.extra.md)은 기본 규칙 개선을 그대로 받으므로 정상이다.
 */
function rolesCheck(roles: RoleCustomization[], lang: DoctorLang, secretaryModeInUse = false, readsLeadExtra = false): DoctorCheck {
  const names: Record<RoleCustomization["kind"], string> = {
    conductor: t(lang, "총괄", "lead"), worker: t(lang, "팀장", "staff"), root: t(lang, "본사 AI", "HQ AI"), pm: "PM", secretary: t(lang, "비서", "assistant"),
  };
  const name = (kind: RoleCustomization["kind"]) => names[kind];
  const base: Record<string, string> = {
    current: "",
    stale: t(lang, "이전 기본 지침 기준", "based on older defaults"),
    unmarked: t(lang, "기준판 표지 없음", "no base marker"),
    other_kind: t(lang, "다른 역할의 기본 지침 기준", "based on another role's defaults"),
  };
  // 문제마다 고치는 법이 다르다: 기준판(옛 표지·표지 없음·다른 역할) → 새 기본 지침으로 옮기기, 승인 규칙 없음 → 승인 절 남기기,
  // 읽지 못하는 덧붙임 → 파일로 고치거나 지우기. 승인만 빠졌으면 표지를 바꾸라는 말은 하지 않는다(그래도 경고가 남는다).
  const staleBase: RoleCustomization["kind"][] = [], noApproval: RoleCustomization["kind"][] = [], unreadable: string[] = [];
  const parts = roles.map(role => {
    const notes: string[] = [];
    if (role.replacement) {
      notes.push(t(lang, "통째 교체", "replaced"));
      if (base[role.replacement.base]) { notes.push(base[role.replacement.base]!); staleBase.push(role.kind); }
      if (!role.replacement.approval) { notes.push(t(lang, "승인 규칙 없음", "no approval rule")); noApproval.push(role.kind); }
    }
    if (role.extra?.unreadable) { notes.push(t(lang, "덧붙임을 읽지 못함", "additions unreadable")); unreadable.push(`${role.kind}.extra.md`); }
    else if (role.extra) notes.push(t(lang, "덧붙임", "additions"));
    return `${name(role.kind)}: ${notes.join(", ")}`;
  });
  const fixes: string[] = [];
  if (staleBase.length) {
    const extra = staleBase.map(kind => `${kind}.extra.md`).join(", ");
    const replaced = staleBase.map(kind => `${kind}.md`).join(", ");
    fixes.push(t(lang,
      `새 기본 지침을 꺼내(iamceo roles export) 고친 부분을 옮기고, 첫 줄의 기준판 표지를 새 파일의 것으로 바꾸세요. 규칙을 더하기만 했다면 더한 부분만 ${extra} 로 옮기면 ${replaced} 는 필요 없습니다.`,
      `Export the new defaults (iamceo roles export), carry your edits over, and replace the base marker on the first line with the new file's. If you only added rules, move just those to ${extra}; then ${replaced} is not needed.`));
  }
  if (noApproval.length) {
    const files = noApproval.map(kind => `${kind}.md`).join(", ");
    fixes.push(t(lang,
      `통째로 바꾼 지침(${files})에 기본 지침의 승인 절을 그대로 남기세요(iamceo roles export 로 꺼낸 파일에 있습니다). 승인 규칙이 없으면 팀원이 승인 없이 일할 수 있습니다.`,
      `Keep the approval section of the default rules in ${files} (it is in the file iamceo roles export writes). Without it, sessions may act without your approval.`));
  }
  if (unreadable.length) {
    const files = unreadable.join(", ");
    fixes.push(t(lang, `${files} 를 읽을 수 없어 넣지 않았습니다(폴더이거나 읽기 권한이 없음). 글 파일로 고치거나 지우세요.`,
      `${files} could not be read, so it was left out (it is a folder or not readable). Make it a plain text file or delete it.`));
  }
  // 0.3.5: 비서 모드를 켜면 총괄이 PM 이 되어, 총괄 지침에 더하거나 고친 글이 그 프로젝트에서 말없이 빠진다. pm 쪽에 무엇이든 두었으면 아는 것으로 본다.
  const lead = roles.find(role => role.kind === "conductor");
  if (secretaryModeInUse && readsLeadExtra) {
    // 0.4.0: PM 이 conductor.extra.md 는 이어 읽는다. 통째로 바꾼 conductor.md 만 쓰이지 않는다.
    if (lead?.replacement && !roles.some(role => role.kind === "pm")) fixes.push(t(lang,
      "직접 고쳐 둔 예전 총괄 규칙(conductor.md)은 이제 쓰지 않습니다. 지금은 PM이 그 일을 합니다. 그대로 지킬 규칙은 pm.extra.md 에 적으세요.",
      "Your edited rules for the former lead (conductor.md) are no longer used, because the PM now does that work. Put the rules you still want in pm.extra.md."));
  } else if (secretaryModeInUse && lead && !roles.some(role => role.kind === "pm")) {
    const files = [...(lead.replacement ? ["conductor.md"] : []), ...(lead.extra ? ["conductor.extra.md"] : [])].join(", ");
    fixes.push(t(lang, `비서 모드를 켠 프로젝트에는 총괄 지침에 고쳐 둔 글(${files})이 들어가지 않습니다. 그 프로젝트의 총괄은 PM으로 일하며 pm.extra.md를 읽습니다. 그대로 지킬 규칙은 pm.extra.md 에도 적으세요.`,
      `Projects that work with the assistant don't use your edits to the lead's rules (${files}). The lead works as the PM there and reads pm.extra.md. Copy the rules you still want into pm.extra.md.`));
  }
  const fix = fixes.length ? fixes.join(" ") : undefined;
  return { id: DOCTOR_ROLES_CHECK_ID, state: fixes.length ? "warn" : "ok", title: t(lang, "고쳐 쓴 역할 지침", "Edited role instructions"), detail: parts.join(" · "),
    ...(fix ? { fix, problem: t(lang, "직접 고친 역할 지침을 확인해 주세요", "Check the role instructions you edited") } : {}) };
}

/** 터미널에만 있는 폴더를 이만큼까지 글에 적고 단추를 단다. */
const DEVTOOLS_DIRS_SHOWN = 6, DEVTOOLS_DIR_ACTIONS = 8;

/**
 * 0.2.13 '개발 도구'(고정 목록 밖). git·gh 가 없고 알릴 것도 없으면(바이브코딩만 하는 Mac) 항목을 만들지 않는다.
 * 0.4.0: 한 항목에 한 가지 이야기만 담게 셋으로 나눴다. 앞의 글(detail·fix·problem)은 개발을 모르는 사람이 읽는다: 폴더 경로·PATH·저장소 설정 이름은 more('자세히')에 둔다.
 * fix 는 단추 이름을 부르지 않는다: 앱과 서버의 버전이 다르면 이름이 어긋난다.
 * - devtools: git·GitHub CLI 와 로그인, 터미널과 다르게 잡히는 명령. gh 는 있는데 git 이 없을 때만 확인 필요다(gh 로그아웃은 개발자 Mac 에 흔해 안내만).
 * - git_hooks: 가져오기가 자동 검사를 꺼 둔 채로 남은 프로젝트. 확인 필요(문제 있음은 아니다: 서버가 도는 데는 지장이 없다).
 * - terminal_tools: 터미널에만 있는 도구. openjdk·Android SDK·anaconda 처럼 개발자 Mac 에 흔하고 그대로 두어도 되어 정상 그대로 안내와 단추만 붙는다.
 * 단추(actions)는 앱이 확인 창을 거쳐 부른다: 훅 되돌리기, 서비스 PATH 에 폴더 더하기(다음 서버 재시작부터).
 */
function devtoolsChecks(d: DevtoolsFacts, lang: DoctorLang): DoctorCheck[] {
  const missing = d.path?.missing ?? [], differs = d.path?.differs ?? [];
  if (!d.git.installed && !d.gh.installed && !d.hooksOff.length && !missing.length && !differs.length) return [];
  return [toolVersionsCheck(d, differs, lang), ...(d.hooksOff.length ? [gitHooksCheck(d.hooksOff, lang)] : []), ...(missing.length ? [terminalToolsCheck(missing, shortPath(d.home), lang)] : [])];
}

const shortPath = (home: string | null | undefined) => (path: string) => home && home !== "/" && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;

function toolVersionsCheck(d: DevtoolsFacts, differs: NonNullable<DevtoolsFacts["path"]>["differs"], lang: DoctorLang): DoctorCheck {
  const short = shortPath(d.home), more: string[] = [];
  const tools = [d.git.installed ? `git${d.git.version ? ` ${d.git.version}` : ""}` : t(lang, "git 없음", "no git")];
  if (d.gh.installed) {
    const login = d.gh.login === "yes" ? t(lang, "로그인됨", "signed in") : d.gh.login === "no" ? t(lang, "로그인 안 됨", "not signed in") : t(lang, "로그인 확인 못 함", "sign-in not checked");
    tools.push(`GitHub CLI${d.gh.version ? ` ${d.gh.version}` : ""} ${login}`);
  }
  // 다르게 잡히는 명령은 안내로만 둔다. macOS 의 /usr/bin 에는 python3·java·ruby 껍데기가 늘 있어, 터미널에서 anaconda·openjdk·pyenv 를
  // 앞에 둔 Mac 이면 늘 노랗고, 끝에 더하는 단추로는 고칠 수도 없다(전체 경로로 적는 안내가 맞다).
  if (differs.length) {
    more.push(t(lang, "터미널과 팀장이 서로 다른 버전을 쓰는 명령(꼭 터미널의 것을 써야 하면 훅·MCP 설정에 아래 전체 경로를 적으세요):",
      "Commands where Terminal and staff use different copies (if you need the Terminal one, write its full path below in your hook or MCP settings):"));
    for (const item of differs) more.push(t(lang, `${item.name}: 터미널 ${short(item.terminal)} · 팀장 ${short(item.server)}`, `${item.name}: Terminal ${short(item.terminal)} · staff ${short(item.server)}`));
  }
  if (!d.path) more.push(t(lang, "터미널의 설정을 제때 읽지 못해, 터미널에만 있는 도구는 확인하지 못했습니다.", "Couldn't read the Terminal settings in time, so tools that only Terminal has were not checked."));
  if (d.gh.installed && d.gh.login === "yes") {
    const scopes = ["repo", "workflow"].filter(scope => d.gh.scopes?.includes(scope));
    if (scopes.length) more.push(t(lang, `GitHub CLI 권한 범위: ${scopes.join(", ")}`, `GitHub CLI scopes: ${scopes.join(", ")}`));
  }
  const noGit = !d.git.installed && d.gh.installed;
  const fix = noGit ? t(lang, "터미널에서 xcode-select --install 로 git을 설치하세요.", "Install git in Terminal with xcode-select --install.")
    : d.gh.installed && d.gh.login === "no" ? t(lang, "GitHub에서 가져오기를 쓰려면 새 프로젝트의 'GitHub에서 가져오기' 화면에서 연결하거나, 터미널에서 gh auth login 으로 로그인하세요.", "To import from GitHub, connect it on the Import from GitHub screen when you create a project, or sign in with gh auth login in Terminal.") : undefined;
  return { id: DOCTOR_DEVTOOLS_CHECK_ID, state: noGit ? "warn" : "ok", title: t(lang, "개발 도구", "Developer tools"), detail: tools.join(" · "), ...(fix ? { fix } : {}),
    ...(noGit ? { problem: t(lang, "git이 없어 GitHub에서 프로젝트를 가져올 수 없습니다", "Projects can't be imported from GitHub because git is missing") } : {}), ...(more.length ? { more: more.join("\n") } : {}) };
}

function gitHooksCheck(hooksOff: DevtoolsFacts["hooksOff"], lang: DoctorLang): DoctorCheck {
  return { id: DOCTOR_GIT_HOOKS_CHECK_ID, state: "warn", title: t(lang, "커밋할 때 도는 자동 검사", "Commit checks"),
    detail: t(lang, `꺼진 프로젝트: ${hooksOff.map(item => item.name).join(", ")}`, `Turned off in: ${hooksOff.map(item => item.name).join(", ")}`),
    fix: t(lang, "GitHub에서 가져올 때 IAMCEO가 꺼 둔 채로 남았습니다. 다시 켜면 커밋할 때마다 검사가 돕니다.",
      "IAMCEO turned them off while importing from GitHub and left them off. Turn them back on to run them at every commit."),
    problem: t(lang, "커밋할 때 도는 자동 검사가 꺼진 프로젝트가 있습니다", "Some projects have their commit checks turned off"),
    more: t(lang, `git 훅(pre-commit 등)을 끈 설정이 저장소에 남아 있습니다: core.hooksPath=/dev/null, protocol.file.allow=never. 다시 켜면 이 두 값만 지웁니다.`,
      `The settings that turn git hooks (such as pre-commit) off are still in the repository: core.hooksPath=/dev/null, protocol.file.allow=never. Turning them back on removes only these two values.`),
    actions: hooksOff.map(item => ({ kind: "git_hooks_restore" as const, projectId: item.projectId, project: item.name, reinstall: item.reinstall })) };
}

function terminalToolsCheck(missing: NonNullable<DevtoolsFacts["path"]>["missing"], short: (path: string) => string, lang: DoctorLang): DoctorCheck {
  // 같은 이름(폴더 둘이 다 Java)은 한 번만.
  const labels = [...new Set(missing.map(item => toolFolderLabel(item.dir, item.commands, lang)))], hidden = labels.length - DEVTOOLS_DIRS_SHOWN;
  const more = [t(lang, "터미널의 PATH에만 있는 폴더(추가하면 서버 설정 config.json 의 extraPath 끝에 적습니다):", "Folders only in the Terminal PATH (adding one writes it to the end of extraPath in the server's config.json):")];
  for (const item of missing) {
    const commands = callableCommands(item.commands);
    more.push(`${short(item.dir)} (${commands.slice(0, 3).join(", ")}${commands.length > 3 ? "…" : ""})`);
  }
  // 모두 더해 두었으면 남은 것은 다시 시작뿐이다(앱은 단추 자리에 그 말을 보인다).
  const fix = missing.every(item => item.pending) ? t(lang, "추가해 두었습니다. 서버를 다시 시작하면 팀장도 쓸 수 있습니다.", "Added. Staff can use them once the server restarts.")
    : t(lang, "그대로 두어도 괜찮습니다. 팀장에게 이 도구가 필요한 일을 맡길 때만 추가하세요.", "You can leave this as it is. Add a tool only when staff need it for their work.");
  return { id: DOCTOR_TERMINAL_TOOLS_CHECK_ID, state: "ok", title: t(lang, "터미널에서만 되는 도구", "Tools that only work in Terminal"),
    detail: `${labels.slice(0, DEVTOOLS_DIRS_SHOWN).join(", ")}${hidden > 0 ? t(lang, ` 외 ${hidden}개`, ` and ${hidden} more`) : ""}`, fix, more: more.join("\n"),
    actions: missing.slice(0, DEVTOOLS_DIR_ACTIONS).map(item => ({ kind: "service_path_add" as const, dir: item.dir, commands: callableCommands(item.commands).slice(0, 5), pending: item.pending, label: toolFolderLabel(item.dir, item.commands, lang) })) };
}

/**
 * 사실에서 점검표를 만든다. 항목 순서는 DOCTOR_CHECK_IDS 그대로이고, 고친 역할 지침이 있으면 끝에 `roles` 가 붙는다.
 * 0.2.13: 개발 도구 사실이 있고 알릴 것이 있으면 고정 목록 뒤(`roles` 앞)에 `devtools`·`git_hooks`·`terminal_tools` 가 붙는다.
 * Antigravity CLI 가 깔려 있거나 Gemini 를 쓰는 총괄·팀장이 있으면 `codex` 다음에 `gemini` 가 붙는다(없으면 목록은 예전 그대로다).
 */
export function doctorChecks(facts: DoctorFacts, lang: DoctorLang = "ko"): DoctorCheck[] {
  const builders: Record<(typeof DOCTOR_CHECK_IDS)[number], (f: DoctorFacts, lang: DoctorLang) => DoctorCheck> = {
    server: serverCheck, engine: engineCheck, claude: (f, l) => modelIssue(f, l, claudeCheck(f, l), "claude"), codex: (f, l) => modelIssue(f, l, codexCheck(f, l), "codex"), cli_version: cliVersionCheck,
    tailscale: tailscaleCheck, service: serviceCheck, backup: backupCheck, disk: diskCheck,
  };
  const checks: DoctorCheck[] = [];
  for (const id of DOCTOR_CHECK_IDS) {
    checks.push(builders[id](facts, lang));
    if (id === "codex") {
      const gemini = geminiCheck(facts, lang);
      if (gemini) checks.push(modelIssue(facts, lang, gemini, "gemini"));
    }
  }
  if (facts.devtools) checks.push(...devtoolsChecks(facts.devtools, lang));
  if (facts.worktrees?.projects.length) checks.push(worktreesCheck(facts.worktrees, lang));
  if (facts.secretary) checks.push(secretaryCheck(facts.secretary, lang));
  return facts.roles?.length ? [...checks, rolesCheck(facts.roles, lang, facts.secretaryModeInUse, facts.secretary?.readsLeadExtra)] : checks;
}

/** 0.4.0: 비서. 바꾸지 못한 프로젝트와 까닭, AI 가 없어 멈춘 비서, 바꾸기 앞의 DB 사본 이름. */
function secretaryCheck(s: SecretaryDoctorFacts, lang: DoctorLang): DoctorCheck {
  const lines = [
    ...(s.adopted ? [t(lang, `비서와 일하도록 바꾼 프로젝트 ${s.adopted}개`, `Projects switched to working with an assistant: ${s.adopted}`)] : []),
    ...(s.backupError ? [t(lang, `바꾸기 전 DB 사본을 만들지 못함 (${s.backupError})`, `Could not make a database copy before the switch (${s.backupError})`)] : []),
    ...s.failures.map(p => t(lang, `${p.name}: 비서로 바꾸지 못함 (${p.error})`, `${p.name}: could not switch to the assistant (${p.error})`)),
    ...s.needsAi.map(p => p.installed ? t(lang, `${p.name}: 비서가 쓸 ${CLI_INFO[p.cli].short}에 로그인이 필요함`, `${p.name}: the assistant needs you to sign in to ${CLI_INFO[p.cli].short}`)
      : t(lang, `${p.name}: 비서가 쓸 ${CLI_INFO[p.cli].short}가 설치되어 있지 않음`, `${p.name}: ${CLI_INFO[p.cli].short}, which the assistant uses, is not installed`)),
    ...s.stuck.map(p => t(lang, `${p.name}: 비서를 시작하지 못함 (${p.error})`, `${p.name}: the assistant could not start (${p.error})`)),
    ...(s.backups.length ? [t(lang, `바꾸기 전 DB 사본: ${s.backups.join(", ")}`, `Database copy from before the switch: ${s.backups.join(", ")}`)] : []),
  ];
  const fixes = [
    ...(s.failures.length || s.backupError ? [t(lang, "바꾸지 못한 프로젝트는 예전처럼 총괄과 일하고, 서버가 잠시 뒤 다시 해 봅니다. 저장 공간이 넉넉한지 확인하세요.", "Projects that didn't switch keep working with the lead, and the server tries again shortly. Check that there is enough free disk space.")] : []),
    ...(s.needsAi.length ? [t(lang, "설정의 AI 계정에서 로그인하면(없으면 먼저 설치) 비서가 바로 시작하고, 기다리던 글도 전합니다.", "Sign in under AI accounts in Settings (install the AI first if it is missing). The assistant then starts right away and receives the waiting messages.")] : []),
    ...(s.stuck.length ? [t(lang, "앱의 비서 대화에서 '다시 시도'를 누르거나 다른 AI로 바꾸세요.", "In the assistant's chat, choose Try again or switch to another AI.")] : []),
  ];
  // 어느 프로젝트인지가 먼저 보이게 이름까지 적는다(앞 셋).
  const stopped = [...new Set([...s.needsAi, ...s.stuck].map(p => p.name))], names = `${stopped.slice(0, 3).join(", ")}${stopped.length > 3 ? " …" : ""}`;
  const problem = stopped.length ? t(lang, `비서가 시작하지 못한 프로젝트가 있습니다: ${names}`, `The assistant couldn't start in: ${names}`)
    : t(lang, "비서로 바꾸지 못한 프로젝트가 있습니다", "Some projects couldn't switch to the assistant");
  return { id: DOCTOR_SECRETARY_CHECK_ID, state: fixes.length ? "warn" : "ok", title: t(lang, "비서", "Assistant"), detail: lines.join("\n"), ...(fixes.length ? { fix: fixes.join(" "), problem } : {}) };
}

/**
 * 0.3.0(W13): 팀장별 작업본. 쓰는 프로젝트마다 켜짐·상태별 수·지우는 중·반영 일지·prunable·IAMCEO 가 만들지 않은 iamceo/ 브랜치 작업본·빌드 폴더 합·
 * 남은 산출물. 쓰기 서버가 아니거나 git 이 2.38 아래면 확인 필요. 작업본 전체 크기는 du 로 재지 않는다(APFS 복제를 원래 크기로 센다).
 */
function worktreesCheck(w: WorktreeDoctorFacts, lang: DoctorLang): DoctorCheck {
  const lines = w.projects.map(p => {
    const parts = [
      p.enabled ? t(lang, "켜짐", "on") : t(lang, "꺼짐(기록 남음)", "off (records left)"),
      t(lang, `일하는 ${p.active} · 치움 ${p.removed} · 닫는 중 ${p.closing} · 남음 ${p.kept}`, `active ${p.active} · cleared ${p.removed} · closing ${p.closing} · kept ${p.kept}`),
      ...(p.removing ? [t(lang, `지우는 중 ${p.removing}`, `removing ${p.removing}`)] : []),
      ...(p.merging ? [t(lang, `반영 일지 ${p.merging}`, `merge journal ${p.merging}`)] : []),
      ...(p.prunable ? [`prunable ${p.prunable}`] : []),
      ...(p.others ? [t(lang, `IAMCEO 가 만들지 않은 작업본 ${p.others}(건드리지 않습니다)`, `worktrees not made by IAMCEO ${p.others} (left alone)`)] : []),
      ...(p.othersIamceo ? [t(lang, `IAMCEO 가 만들지 않은 iamceo/ 작업본 ${p.othersIamceo}`, `iamceo/ worktrees not made by IAMCEO ${p.othersIamceo}`)] : []),
      ...(p.buildKb ? [t(lang, `빌드 폴더 ${gb(p.buildKb * 1024)}`, `build folders ${gb(p.buildKb * 1024)}`)] : []),
      ...(p.outFiles ? [t(lang, `산출물 ${p.outFiles}개`, `${p.outFiles} output files`)] : []),
    ];
    return `${p.name}: ${parts.join(" · ")}`;
  });
  const fixes: string[] = [];
  if (!w.writable) fixes.push(t(lang, "이 서버는 작업본을 다루는 서버(라이브 홈)가 아니라 저장소를 바꾸지 않습니다.", "This server doesn't use the live data folder, so it doesn't change repositories."));
  if (!w.gitReady) fixes.push(t(lang, "git(명령줄 도구, 2.38 이상)을 쓸 수 없습니다. 터미널에서 xcode-select --install 로 설치하세요.", "git (command line tools, 2.38 or later) isn't available. Install it in Terminal with xcode-select --install."));
  const removing = w.projects.some(p => p.removing || p.merging);
  // 읽기만 하는 서버는 다시 켜도 마저 하지 않는다(쓰기 서버가 한다). 그 서버에서는 앞 줄(라이브 홈이 아님)만 보인다.
  if (removing && w.writable) fixes.push(t(lang,"지우는 중이거나 반영 중에 멈춘 작업본이 있습니다. 서버를 다시 켜면 마저 합니다.", "Some worktrees stopped while being removed or merged. Restarting the server finishes them."));
  const lead = [t(lang, `git ${w.gitVersion ?? "?"}`, `git ${w.gitVersion ?? "?"}`), w.writable ? t(lang, "쓰기 서버", "can change repositories") : t(lang, "읽기만", "read-only")].join(" · ");
  return { id: DOCTOR_WORKTREES_CHECK_ID, state: fixes.length ? "warn" : "ok", title: t(lang, "팀장별 작업본", "Staff work folders"), detail: [lead, ...lines].join("\n"),
    ...(fixes.length ? { fix: fixes.join(" "), problem: t(lang, "팀장별 작업 폴더를 정리하지 못하고 있습니다", "Staff work folders can't be tidied up right now") } : {}) };
}

/** 고친 역할 지침을 읽는다. 읽다 실패해도 점검 전체를 막지 않는다. */
function readRoles(home: string): RoleCustomization[] | null {
  try { return roleCustomizations(join(home, "roles")); } catch { return null; }
}

export function doctorReport(facts: DoctorFacts, lang: DoctorLang = "ko", serverVersion = VERSION): DoctorReport {
  return { checkedAt: facts.now.toISOString(), serverVersion, checks: doctorChecks(facts, lang) };
}

// ---- 사실 모으기 ----

export interface ProviderHomes { claudeHome?: string; codexHome?: string; userHome?: string }

function readText(path: string): string | null {
  try { return readFileSync(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw error;
  }
}

/** 로그인 없이 Claude Code 를 쓰는 길(API 키·게이트웨이·클라우드)의 환경 변수. */
const CLAUDE_AUTH_ENV = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/**
 * CLI 가 남긴 로그인 기록을 본다. 내용(토큰·계정)은 읽어 두지 않고 있는지만 본다. 키체인은 건드리지 않는다.
 * Claude Code: 설정 폴더의 .claude.json 에 oauthAccount 가 있거나 .credentials.json 이 있거나, API 키·클라우드 사용 환경 변수(settings.json 의 env 에 적은 것도)나
 * apiKeyHelper 가 있으면 로그인된 것으로 본다.
 * Codex: CODEX_HOME(기본 ~/.codex)의 auth.json 이 있거나 OPENAI_API_KEY 가 있으면 로그인된 것으로 본다. 키체인에 두거나 다른 공급자를 쓰는 설정이면 모른다.
 * Gemini(Antigravity CLI): 판정하지 않는다(unknown). 브라우저로 로그인하고, 로그인 여부를 알려 주는 명령이나 확인된 기록 파일이 없다.
 * ~/.gemini 는 읽지 않는다.
 */
export function probeLogin(provider: CliProvider, homes: ProviderHomes = {}, env: NodeJS.ProcessEnv = process.env): LoginState {
  const userHome = homes.userHome ?? homedir();
  try {
    if (provider === "claude") {
      if (CLAUDE_AUTH_ENV.some(name => !!env[name]?.trim())) return "yes";
      const configDir = homes.claudeHome ?? env.CLAUDE_CONFIG_DIR;
      const state = readText(configDir ? join(configDir, ".claude.json") : join(userHome, ".claude.json"));
      if (state && /"oauthAccount"\s*:\s*\{/.test(state)) return "yes";
      const dir = configDir ?? join(userHome, ".claude");
      if (existsSync(join(dir, ".credentials.json"))) return "yes";
      const settings = readText(join(dir, "settings.json"));
      if (settings && /"apiKeyHelper"\s*:\s*"[^"]+"/.test(settings)) return "yes";
      const given = settings ? (JSON.parse(settings) as { env?: Record<string, unknown> } | null)?.env : null;
      if (CLAUDE_AUTH_ENV.some(name => !!String(given?.[name] ?? "").trim())) return "yes";
      return "no";
    }
    if (provider === "gemini") return "unknown";
    // 여기부터는 Codex 의 기준이다. CLI 를 더하면 아래 줄이 컴파일 오류가 된다(새 CLI 를 Codex 기준으로 판정하지 않게).
    provider satisfies "codex";
    const dir = homes.codexHome ?? env.CODEX_HOME ?? join(userHome, ".codex"), other = codexOtherSignIn(dir, env);
    if (other === "api_key") return "yes";
    try { if (statSync(join(dir, "auth.json")).size > 2) return "yes"; } catch { /* 없다 */ }
    if (other) return "unknown";
    const config = readText(join(dir, "config.toml"));
    if (config && /^\s*cli_auth_credentials_store\s*=\s*"(keyring|auto)"/m.test(config)) return "unknown";
    return "no";
  } catch { return "unknown"; }
}

export const SERVICE_LABEL = "com.iamceo.server";

export interface ServiceProbeOptions {
  uid?: number;
  userHome?: string;
  platform?: string;
  /** 명령 하나를 돌려 종료 코드와 표준 출력을 준다. 시험은 이것을 바꿔 진짜 launchctl 을 부르지 않는다. */
  run?: (command: string[]) => Promise<{ code: number; stdout: string }>;
}

async function runQuiet(command: string[], timeoutMs = 2_000): Promise<{ code: number; stdout: string }> {
  try {
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝났다 */ } }, timeoutMs);
    try {
      const stdout = await new Response(child.stdout).text();
      return { code: await child.exited, stdout: stdout.slice(0, 64 * 1024) };
    } finally { clearTimeout(timer); }
  } catch { return { code: -1, stdout: "" }; }
}

function sameHome(a: string, b: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  return real(a) === real(b);
}

/**
 * launchd 서비스(com.iamceo.server)가 등록돼 돌고 있는지 읽기만 한다(launchctl print, plutil). 불러오거나 내리지 않는다.
 * 시험 환경(IAMCEO_TEST=1)에서 run 을 주지 않으면 진짜 launchctl 을 부르지 않고 unknown 이다.
 */
export async function probeService(dataHome: string, options: ServiceProbeOptions = {}): Promise<ServiceFacts> {
  if ((options.platform ?? process.platform) !== "darwin") return { state: "unknown" };
  if (!options.run && process.env.IAMCEO_TEST === "1") return { state: "unknown" };
  const run = options.run ?? (command => runQuiet(command));
  const userHome = options.userHome ?? homedir();
  const plistPath = join(userHome, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
  const plistExists = existsSync(plistPath);
  if (plistExists) {
    const converted = await run(["/usr/bin/plutil", "-convert", "json", "-o", "-", plistPath]);
    if (converted.code === 0) {
      try {
        const plist = JSON.parse(converted.stdout) as { EnvironmentVariables?: Record<string, string> };
        const owner = plist.EnvironmentVariables?.IAMCEO_HOME ?? join(userHome, ".iamceo");
        if (!sameHome(owner, dataHome)) return { state: "other_home" };
      } catch { /* 소유를 모르면 아래 판정만 한다 */ }
    }
  }
  const printed = await run(["/bin/launchctl", "print", `gui/${options.uid ?? userInfo().uid}/${SERVICE_LABEL}`]);
  if (printed.code === -1) return { state: "unknown" };
  if (printed.code !== 0) return plistExists ? { state: "not_loaded" } : { state: "missing" };
  const pid = /^\s*pid\s*=\s*(\d+)/m.exec(printed.stdout)?.[1];
  const running = /^\s*state\s*=\s*running/m.test(printed.stdout) || pid !== undefined;
  if (running) return { state: "running", ...(pid ? { pid: Number(pid) } : {}) };
  const exit = /^\s*last exit code\s*=\s*(-?\d+)/m.exec(printed.stdout)?.[1];
  return { state: "loaded", ...(exit !== undefined ? { lastExitCode: Number(exit) } : {}) };
}

export function probeDisk(path: string): DiskFacts | null {
  try {
    const stat = statfsSync(path);
    return { freeBytes: Number(stat.bavail) * Number(stat.bsize), totalBytes: Number(stat.blocks) * Number(stat.bsize) };
  } catch { return null; }
}

const SNAPSHOT_NAME = /^snapshot-(\d{13})-[a-f0-9-]{36}$/;

/** 백업 폴더에서 다 만든(manifest.json 이 있는) 가장 새 백업의 시각. 내용 검증은 하지 않는다(서버의 정기 백업이 한다). */
export function newestBackupAt(backupDir: string): string | null {
  let newest = -1;
  try {
    for (const entry of readdirSync(backupDir, { withFileTypes: true })) {
      const match = entry.isDirectory() ? SNAPSHOT_NAME.exec(entry.name) : null;
      if (!match || !existsSync(join(backupDir, entry.name, "manifest.json"))) continue;
      newest = Math.max(newest, Number(match[1]));
    }
  } catch { return null; }
  return newest >= 0 ? new Date(newest).toISOString() : null;
}

function homeAgeMs(dbPath: string, now: Date): number | null {
  try {
    const stat = statSync(dbPath);
    const born = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.ctimeMs;
    return Math.max(0, now.getTime() - born);
  } catch { return null; }
}

/** 실행 엔진 실행 파일의 --version(2초 제한). 서버가 꺼져 있을 때만 쓴다. */
async function coreVersion(binary: string, run: (command: string[]) => Promise<{ code: number; stdout: string }>): Promise<string | null> {
  const path = binary.includes("/") ? (existsSync(binary) ? binary : null) : Bun.which(binary);
  if (!path) return null;
  const result = await run([path, "--version"]);
  return result.code === 0 ? result.stdout.trim().slice(0, 200) || null : null;
}

export interface DoctorProbes {
  service: (dataHome: string) => Promise<ServiceFacts>;
  disk: (path: string) => DiskFacts | null;
  login: (provider: CliProvider, homes: ProviderHomes) => LoginState;
  cliVersions: (bins: CliBins) => Promise<CliVersionInfo[] | null>;
  tailscaleAddress: () => string | null;
  /** 명령 하나(실행 엔진 --version 등)를 돌린다. */
  run: (command: string[]) => Promise<{ code: number; stdout: string }>;
  installed: (binary: string) => boolean;
}

export function defaultDoctorProbes(): DoctorProbes {
  return {
    service: home => probeService(home),
    disk: probeDisk,
    login: (provider, homes) => probeLogin(provider, homes),
    cliVersions: async bins => { try { return await readCliVersions({ ...bins }); } catch { return null; } },
    tailscaleAddress: () => detectTailscaleIp(),
    run: command => runQuiet(command),
    installed: binary => (binary.includes("/") ? existsSync(binary) : !!Bun.which(binary)),
  };
}

type DoctorConfig = Pick<Config, "home" | "dbPath" | "claudeBin" | "codexBin" | "geminiBin" | "claudeHome" | "codexHome" | "coreBin"> & { hostsAuto?: boolean };
type BackupStatusLike = { lastSuccessAt: string | null; failing: boolean; failures: number; cause: string | null; missingPictures?: { count: number; files: string[] }; missingAttachments?: { count: number; names: string[] } };

/** 서버 안에서 모은다(GET /api/doctor). 실행 엔진·Tailscale 꺼짐·백업 상태는 서버가 이미 아는 값을 쓴다. */
export interface ServerDoctorInput {
  /** 0.5.0: 모델 거절 기록을 읽을 DB. 없으면 그 사실만 빠진다. */
  db?: Database;
  config: DoctorConfig;
  ready: boolean;
  runtime: (RuntimeInfo & { backup?: BackupStatusLike }) | null;
  engine: EngineStatus | null;
  tailnet: TailnetStatus | null;
  /** N(C8): HTTPS 주소의 상태(TailnetHttps.status()). 모르면 없다. */
  /** 읽는 중이면 다른 확인과 함께 기다린다. */
  tailnetHttps?: TailnetHttpsStatus | null | Promise<TailnetHttpsStatus | null>;
  /** 이 설치가 Tailscale 주소를 연 적이 있다(settings 의 tailnetSeen). */
  tailnetSeen: boolean;
  /** 지금 확인된 Tailscale 주소(서버의 주소 감지). */
  detectedTailnet: string[];
  claudeInUse?: boolean | null;
  codexInUse: boolean | null;
  /**
   * Gemini 를 쓰는 총괄·팀장(보관하지 않은 프로젝트)의 id. 하나라도 있으면 쓰는 것으로 본다. 없거나 모르면 비우거나 뺀다.
   * 이 팀장들의 상태줄 기록(<홈>/context/gemini/<id>.json)에서 마지막으로 대화가 돌던 시각을 읽는다.
   */
  geminiMemberIds?: readonly string[] | null;
  backupIntervalMs?: number;
  probes?: Partial<DoctorProbes>;
  /** 0.2.11: 서버가 읽은 최신 판. */
  cliUpdates?: CliUpdateInfo[] | null;
  /** 0.2.13: 개발 도구 사실(http.ts 가 DevtoolsProbe 로 모은다). 없으면 항목이 없다. */
  devtools?: DevtoolsFacts | null;
  now?: Date;
}

export async function serverDoctorFacts(input: ServerDoctorInput): Promise<DoctorFacts> {
  const probes = { ...defaultDoctorProbes(), ...input.probes };
  const now = input.now ?? new Date();
  const { config } = input;
  const homes = { claudeHome: config.claudeHome, codexHome: config.codexHome };
  const [service, cliVersions, https] = await Promise.all([
    probes.service(config.home).catch((): ServiceFacts => ({ state: "unknown" })),
    probes.cliVersions({ claudeBin: config.claudeBin, codexBin: config.codexBin, geminiBin: config.geminiBin }).catch(() => null),
    Promise.resolve(input.tailnetHttps ?? null).catch(() => null),
  ]);
  const runtime = input.runtime;
  // 서버가 아는 값(runtime)에는 Antigravity CLI 가 깔려 있을 때만 gemini 가 실린다. 서버 값이 없을 때만 설정이 찾아 둔 실행 파일을 본다.
  const geminiInstalled = runtime ? runtime.providers.gemini?.installed === true : !!config.geminiBin && probes.installed(config.geminiBin);
  const geminiMemberIds = input.geminiMemberIds ?? null;
  const backupStatus = runtime?.backup;
  const lastSuccessAt = backupStatus?.lastSuccessAt ?? newestBackupAt(join(config.home, "backups"));
  return {
    now,
    server: { state: "running", ready: input.ready, version: VERSION },
    engine: {
      installed: runtime?.core.installed ?? probes.installed(config.coreBin ?? "herdr-core"),
      available: runtime ? runtime.core.available : null,
      version: runtime?.core.version ?? null,
      detail: runtime?.core.detail ?? null,
      status: input.engine,
    },
    providers: {
      claude: { installed: runtime?.providers.claude.installed ?? probes.installed(config.claudeBin), login: probes.login("claude", homes) },
      codex: { installed: runtime?.providers.codex.installed ?? probes.installed(config.codexBin ?? "codex"), login: probes.login("codex", homes) },
      ...(geminiInstalled ? { gemini: { installed: true, login: runtime?.providers.gemini?.ready === "login_needed" ? "no" as const : probes.login("gemini", homes) } } : {}),
    },
    claudeInUse: input.claudeInUse ?? null,
    codexInUse: input.codexInUse,
    geminiInUse: geminiMemberIds ? geminiMemberIds.length > 0 : null,
    geminiActiveAt: geminiMemberIds ? geminiLastActiveAt(config.home, geminiMemberIds) : null,
    cliVersions,
    cliUpdates: input.cliUpdates ?? null,
    tailscale: {
      auto: input.config.hostsAuto !== false,
      address: input.detectedTailnet[0] ?? null,
      everOpened: input.tailnetSeen,
      status: input.tailnet,
      https,
    },
    service,
    backup: {
      lastSuccessAt, failing: backupStatus?.failing ?? false, failures: backupStatus?.failures ?? 0, cause: backupStatus?.cause ?? null,
      ...(backupStatus?.missingPictures ? { missingPictures: backupStatus.missingPictures } : {}),
      ...(backupStatus?.missingAttachments ? { missingAttachments: backupStatus.missingAttachments } : {}),
      intervalMs: input.backupIntervalMs ?? 86_400_000, homeAgeMs: homeAgeMs(config.dbPath, now),
    },
    disk: probes.disk(config.home),
    roles: readRoles(config.home),
    secretaryModeInUse: readSecretaryModeInUse(config.dbPath),
    ...modelFacts(input.db ?? null, homes, cliVersions, now),
    devtools: input.devtools ?? null,
  };
}

/** 명령줄에서 서버 없이 모은다(`iamceo doctor`, 서버가 꺼졌거나 옛 버전일 때). */
export interface LocalDoctorInput {
  home: string;
  /** 설정 파일이 없으면(아직 시작한 적 없음) null. 실행 파일 이름은 환경 변수·기본값을 쓴다. */
  config: (DoctorConfig & { hostsAuto?: boolean }) | null;
  server: ServerFacts;
  env?: NodeJS.ProcessEnv;
  probes?: Partial<DoctorProbes>;
  now?: Date;
}

export async function localDoctorFacts(input: LocalDoctorInput): Promise<DoctorFacts> {
  const probes = { ...defaultDoctorProbes(), ...input.probes };
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const config = input.config;
  const claudeBin = config?.claudeBin ?? env.IAMCEO_CLAUDE_BIN ?? "claude";
  const codexBin = config?.codexBin ?? env.IAMCEO_CODEX_BIN ?? "codex";
  // provider 값("gemini")이 아니라 실행 파일 이름(agy)이다. `gemini` 는 다른 프로그램(옛 Gemini CLI)이다.
  const geminiBin = config?.geminiBin ?? env.IAMCEO_GEMINI_BIN ?? CLI_INFO.gemini.program;
  // 설정 파일이 아직 없어도 앱 묶음 안의 엔진(runtime/Herdr Core.app)을 먼저 본다.
  const coreBin = config?.coreBin ?? env.IAMCEO_CORE_BIN ?? defaultCoreBin();
  const homes = { claudeHome: config?.claudeHome ?? env.CLAUDE_CONFIG_DIR, codexHome: config?.codexHome ?? env.CODEX_HOME };
  const coreInstalled = probes.installed(coreBin);
  const [service, cliVersions, version] = await Promise.all([
    probes.service(input.home).catch((): ServiceFacts => ({ state: "unknown" })),
    probes.cliVersions({ claudeBin, codexBin, geminiBin }).catch(() => null),
    coreInstalled ? coreVersion(coreBin, probes.run).catch(() => null) : Promise.resolve(null),
  ]);
  const geminiMemberIds = config ? readGeminiMemberIds(config.dbPath) : null;
  let tailnetSeen = false;
  let address: string | null = null;
  try { address = probes.tailscaleAddress(); } catch { address = null; }
  if (config) tailnetSeen = readTailnetSeen(config.dbPath);
  const status: EngineStatus | null = version && !version.includes(CORE_VERSION)
    ? { state: "version_mismatch", version, expectedVersion: CORE_VERSION } : null;
  return {
    now,
    server: input.server,
    engine: { installed: coreInstalled, available: null, version, detail: null, status },
    providers: {
      claude: { installed: probes.installed(claudeBin), login: probes.login("claude", homes) },
      codex: { installed: probes.installed(codexBin), login: probes.login("codex", homes) },
      ...(probes.installed(geminiBin) ? { gemini: { installed: true, login: probes.login("gemini", homes) } } : {}),
    },
    claudeInUse: config ? readClaudeInUse(config.dbPath) : null,
    codexInUse: config ? readCodexInUse(config.dbPath) : null,
    geminiInUse: geminiMemberIds ? geminiMemberIds.length > 0 : null,
    geminiActiveAt: geminiMemberIds ? geminiLastActiveAt(input.home, geminiMemberIds) : null,
    cliVersions,
    tailscale: { auto: config?.hostsAuto !== false, address, everOpened: tailnetSeen, status: null },
    service,
    backup: config ? {
      lastSuccessAt: newestBackupAt(join(input.home, "backups")), failing: false, failures: 0, cause: null,
      intervalMs: 86_400_000, homeAgeMs: homeAgeMs(config.dbPath, now),
    } : null,
    disk: probes.disk(existsSync(input.home) ? input.home : homedir()),
    roles: existsSync(input.home) ? readRoles(input.home) : null,
    ...(config ? readDb(config.dbPath, db => modelFacts(db, homes, cliVersions, now, env), modelFacts(null, homes, cliVersions, now, env)) : {}),
    ...(config ? { secretaryModeInUse: readSecretaryModeInUse(config.dbPath), secretary: readDb(config.dbPath, db => secretaryDoctorFacts({ db }, input.home), null) } : {}),
  };
}

/** 서버가 꺼져 있을 때 DB 를 읽기 전용으로 잠깐 연다. 열지 못하면 모르는 것으로 둔다. */
function readDb<T>(dbPath: string, read: (db: Database) => T, fallback: T): T {
  if (!existsSync(dbPath)) return fallback;
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    return read(db);
  } catch { return fallback; }
  finally { try { db?.close(); } catch { /* 읽기만 했다 */ } }
}

function readTailnetSeen(dbPath: string): boolean {
  return readDb(dbPath, db => !!db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'tailnetSeen'").get(), false);
}

function readCodexInUse(dbPath: string): boolean | null {
  return readDb<boolean | null>(dbPath, db => !!db.query("SELECT 1 FROM members m JOIN projects p ON p.id = m.project_id WHERE m.cli = 'codex' AND p.archived = 0 LIMIT 1").get(), null);
}

/** Claude 는 고르기 전의 처음 값이기도 해서, 대화를 시작한 적이 있는 세션만 센다. */
function readClaudeInUse(dbPath: string): boolean | null {
  return readDb<boolean | null>(dbPath, db => !!db.query("SELECT 1 FROM members m JOIN projects p ON p.id = m.project_id WHERE m.cli = 'claude' AND m.session_id IS NOT NULL AND p.archived = 0 LIMIT 1").get(), null);
}

/** 비서 모드를 켠(보관하지 않은) 프로젝트가 하나라도 있는가. settings 의 secretaryMode 는 프로젝트 id → 설정이다(store.ts). */
function readSecretaryModeInUse(dbPath: string): boolean {
  return readDb(dbPath, db => {
    const saved = db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'secretaryMode'").get();
    const map = saved ? JSON.parse(saved.value) as Record<string, { enabled?: unknown }> : {};
    return db.query<{ id: string }, []>("SELECT id FROM projects WHERE archived = 0").all().some(row => map[row.id]?.enabled === true);
  }, false);
}

/** 상태줄 기록을 읽어 볼 Gemini 팀장 수의 위. */
const GEMINI_MEMBER_LIMIT = 200;
/** 이 상태로 남은 기록은 대화가 돌았다는 근거로 치지 않는다(로그인 대기·시작하는 중·오류). */
const GEMINI_NOT_ACTIVE = new Set(["authenticating", "initializing", "error"]);

/** Gemini 를 쓰는 총괄·팀장(보관하지 않은 프로젝트)의 id. DB 를 읽지 못하면 null(모름). */
function readGeminiMemberIds(dbPath: string): string[] | null {
  return readDb<string[] | null>(dbPath, db => db.query<{ id: string }, []>(
    `SELECT m.id FROM members m JOIN projects p ON p.id = m.project_id WHERE m.cli = 'gemini' AND p.archived = 0 LIMIT ${GEMINI_MEMBER_LIMIT}`).all().map(row => row.id), null);
}

/**
 * Gemini 팀장들의 상태줄 기록(<IAMCEO 홈>/context/gemini/<팀장>.json) 가운데 대화가 돌던 가장 새 시각(ISO). 없으면 null.
 * agy 가 대화 id 를 알려 줬고(대화가 열렸다) 로그인 대기·오류 상태가 아니던 기록만 센다. 기록이 없거나 깨졌으면 건너뛴다. 읽기만 한다.
 */
export function geminiLastActiveAt(contextHome: string, memberIds: readonly string[]): string | null {
  let newest: string | null = null;
  for (const id of memberIds.slice(0, GEMINI_MEMBER_LIMIT)) {
    const record = readGeminiStatus(contextHome, id);
    if (!record || record.conversationId === null || (record.agentState !== null && GEMINI_NOT_ACTIVE.has(record.agentState))) continue;
    if (newest === null || record.at > newest) newest = record.at;
  }
  return newest;
}

// ---- 명령줄에서 서버에 묻기 ----

export type ServerDoctorAnswer =
  | { kind: "report"; report: DoctorReport }
  | { kind: "legacy"; version: string }
  | { kind: "starting" }
  | { kind: "auth" }
  | { kind: "slow" }
  | { kind: "down" };

function isReport(value: unknown): value is DoctorReport {
  const v = value as DoctorReport | null;
  return !!v && typeof v.checkedAt === "string" && typeof v.serverVersion === "string" && Array.isArray(v.checks)
    && v.checks.every(c => !!c && typeof c.id === "string" && typeof c.title === "string" && ["ok", "warn", "fail", "unknown"].includes(c.state));
}

/** 이 Mac 의 서버에 GET /api/doctor 를 묻는다. 옛 서버(404)면 /api/health 의 버전만 받아 둔다. */
export async function askServerDoctor(baseUrl: string, accessCode: string, lang: DoctorLang, request: typeof fetch = fetch, timeoutMs = 10_000): Promise<ServerDoctorAnswer> {
  const headers = { Authorization: `Bearer ${accessCode}` };
  let response: Response;
  try {
    response = await request(`${baseUrl}/api/doctor?lang=${lang}`, { headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    // 점검이 늦은 것과 꺼진 것은 다르다. 시간이 다 됐을 때만 살아 있는지 한 번 더 묻는다.
    if ((error as Error | null)?.name !== "TimeoutError") return { kind: "down" };
    const alive = await request(`${baseUrl}/api/health`, { redirect: "error", signal: AbortSignal.timeout(3_000) }).catch(() => null);
    return alive?.ok ? { kind: "slow" } : alive?.status === 503 ? { kind: "starting" } : { kind: "down" };
  }
  if (response.status === 401 || response.status === 403) return { kind: "auth" };
  if (response.status === 503) return { kind: "starting" };
  if (response.ok) {
    const body = await response.json().catch(() => null);
    if (isReport(body)) return { kind: "report", report: body };
  }
  // 점검을 모르는 옛 서버이거나 답이 깨졌다. 살아 있는지와 버전만 확인하고 나머지는 이 Mac 에서 본다.
  try {
    const health = await request(`${baseUrl}/api/health`, { redirect: "error", signal: AbortSignal.timeout(Math.min(timeoutMs, 3_000)) });
    const body = await health.json().catch(() => null) as { version?: unknown } | null;
    if (health.ok) return { kind: "legacy", version: typeof body?.version === "string" ? body.version : "?" };
    if (health.status === 503) return { kind: "starting" };
  } catch { /* 아래 */ }
  return { kind: "down" };
}

// ---- 명령줄 출력 ----

const MARK: Record<DoctorCheck["state"], string> = { ok: "✓", warn: "!", fail: "✗", unknown: "·" };

/** `iamceo doctor` 의 사람용 출력. */
export function formatDoctorReport(report: DoctorReport, lang: DoctorLang): string {
  const lines = [t(lang, `IAMCEO 점검 · 서버 ${report.serverVersion} · ${report.checkedAt}`, `IAMCEO check · server ${report.serverVersion} · ${report.checkedAt}`)];
  for (const c of report.checks) {
    // 여러 줄 설명(개발 도구)은 이어지는 줄을 들여 쓴다.
    lines.push(`${MARK[c.state] ?? "?"} ${c.title}${c.detail ? ` — ${c.detail.replace(/\n/g, "\n    ")}` : ""}`);
    if (c.fix) lines.push(`    ${c.state === "ok" ? t(lang, "안내", "Note") : t(lang, "고치는 법", "Fix")}: ${c.fix.replace(/\n/g, "\n    ")}`);
    // 앱에서는 그 줄에 단추가 있다. 명령줄에서는 단추가 어디 있는지 알려 준다.
    if (c.actions?.length) lines.push(`    ${t(lang, "버튼은 앱의 설정 → AI 모델 → 실행 환경에 있습니다.", "The buttons are in the app under Settings → AI models → Runtime.")}`);
    if (c.more) lines.push(`    ${c.more.replace(/\n/g, "\n    ")}`);
  }
  const fails = report.checks.filter(c => c.state === "fail").length;
  const warns = report.checks.filter(c => c.state === "warn").length;
  lines.push("");
  lines.push(fails || warns
    ? t(lang, `문제 ${fails} · 확인 필요 ${warns}`, `${counted(fails, "problem")} · ${counted(warns, "warning")}`)
    : t(lang, "모두 정상입니다.", "All good."));
  return lines.join("\n");
}
