// IAMCEO 공유 계약: 서버·웹·MCP가 함께 쓰는 타입. 바꾸려면 docs/spec.md 와 같이 바꾼다.
import type { ErrorCode } from "./error-codes.ts";
import type { ServerTextParam, ServerTextRef, TextLang } from "./server-text.ts";
import type { BuildWaitReason, DecisionChange, DecisionProvisional, GithubConnectCard, HqSecretary, MessageOwnerMemory, MessageScheduled, MessageSource, ProjectFlow, ProjectSchedules, SiteLoginCard, WebBrowserChoice } from "./v040.ts";

/** 0.4.0 의 기능별 타입(shared/v040.ts). 쓰는 쪽은 이 파일에서 읽는다. */
export * from "./v040.ts";

/**
 * 실행기 종류. 지금 쓰는 것은 "core" 하나다. "herdr"·"headless" 는 지워진 옛 실행기의 값으로,
 * 저장된 팀장·설정 행과 출시된 앱(0.2.2)이 아는 값이라 목록에만 남긴다. 그 값이 남은 팀장은 legacy_session 으로 보류된다.
 */
export type Backend = "core" | "herdr" | "headless";
export type CliProvider = "claude" | "codex" | "gemini";
/** 지원하는 CLI 전부. 순서는 화면에 늘어놓는 순서다. */
export const CLI_PROVIDERS = ["claude", "codex", "gemini"] as const satisfies readonly CliProvider[];
/**
 * CLI 마다의 이름. short: 화면의 짧은 이름 · name: 긴 이름(제품 이름) · program: 띄우는 실행 파일의 기본 이름.
 * gemini 는 값과 실행 파일 이름이 다르다: 띄우는 것은 Google Antigravity CLI(`agy`)다.
 * 명령 이름이 필요한 곳은 cli 값을 그대로 쓰지 않고 반드시 program 을 쓴다("gemini" 를 명령으로 쓰면 옛 Gemini CLI 가 불린다).
 */
export const CLI_INFO: Record<CliProvider, { short: string; name: string; program: string }> = {
  claude: { short: "Claude", name: "Claude Code", program: "claude" },
  codex: { short: "Codex", name: "Codex", program: "codex" },
  gemini: { short: "Gemini", name: "Antigravity CLI", program: "agy" },
};
/** bypassPermissions 묻지 않음(기본) · auto 위험한 것만 멈춤 · default 전부 승인 필요(CLI 의 승인 창에서 멈춘다. 터미널에서 직접 답한다) */
export type PermissionMode = "bypassPermissions" | "auto" | "default";
export const PERMISSION_MODES = ["bypassPermissions", "auto", "default"] as const;
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"] as const;
/** Antigravity CLI(`agy --effort`)가 받는 값. 모델마다 고를 수 있는 값은 더 적을 수 있다(모델 목록의 efforts 가 기준). */
export const GEMINI_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** CLI catalogs may introduce new per-model effort names; writes validate catalog membership. */
export type Effort = string;
/** manager 부장(총괄·본사 AI) · lead 팀장(직원 세션) · staff 직원(서브에이전트) */
export type Rank = "manager" | "lead" | "staff";
/** null 이면 CLI 기본값 */
export interface RankConfig { model: string | null; effort: Effort | null }
export type Ranks = Record<Rank, RankConfig>;
/** CLI 마다의 직급표가 든 Settings 칸 이름(ranks 는 Claude). */
export type RanksKey = "ranks" | "codexRanks" | "geminiRanks";
/**
 * 0.3.0: secretary 는 비서 모드 프로젝트에서 대표와만 말하는 세션이다(kind 가 바뀌지 않는 한 그 프로젝트의 비서). 총괄(conductor)은 그 프로젝트에서 PM 이 된다.
 * 모르는 값은 출시 앱(0.2.14 아래)이 원문 그대로 보인다.
 */
export type MemberKind = "root" | "conductor" | "worker" | "secretary";
export type MemberOrigin = "runner" | "adopted" | "manual";
/** working 일하는 중 · waiting 내 답 기다림 · idle 대기 · blocked 승인·확인 창 앞 · asleep 잠듦 · offline 안 보임 · error 오류 */
export type MemberStatus = "working" | "waiting" | "idle" | "blocked" | "asleep" | "offline" | "error";

/**
 * 지금 대표의 말·결정을 받을 수 있는가. ok=false 면 화면은 입력을 막고 detail 을 보여 주고, 서버도 409 로 거부한다.
 * ok: 보관 아님 && ((runnerEnabled && 전역 실행기 쓸 수 있음) || 살아 있는 직접 띄운 세션 있음)
 */
export type ConnectionReason = "runner_off" | "backend_down" | "archived";
export interface ProjectConnection { ok: boolean; reason: ConnectionReason | null; detail: string | null }

export interface Project {
  id: string; // 'hq' 는 본사
  name: string;
  isHq: boolean;
  cwd: string;
  /** false 면 메시지를 저장만 하고 어떤 세션도 띄우거나 깨우지 않는다(가져온 프로젝트 기본값). */
  runnerEnabled: boolean;
  now: string; // '지금 상황' 한 줄~짧은 글
  /** 생성 때 대표가 쓴 목표 원문. 이후 수정하지 않으며 이전 프로젝트는 null. */
  readonly creationGoal: string | null;
  nowAt: string | null;
  herdrTabId: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  connection: ProjectConnection;
  /** 마지막으로 총괄에게 판 정리를 맡긴(또는 그 턴이 끝난) 시각. 한 번도 안 했으면 null. */
  tidiedAt: string | null;
  /**
   * 0.2.13: 이 프로젝트의 Claude 총괄·팀장에게 대표의 개인 도구를 싣는가. 없으면 옛 서버(앱은 칸을 그리지 않는다).
   * 끄면 호출마다 실리는 도구 이름·안내(Gmail·Higgsfield·Vercel 등 수백 개)가 빠져 토큰이 준다. 바꾸면 쉬는 때에 같은 대화로 다시 연다.
   */
  memberTools?: MemberTools;
  /**
   * 0.3.0: 비서 모드. 켠 프로젝트에만 싣는다(꺼졌거나 옛 서버면 없다: 앱은 지금 그대로 그린다).
   * 켜면 대표 글은 비서가 받고, 총괄은 PM 이 되어 '팀 소식' 칸(Message.channel 'team')에 쓴다.
   */
  secretary?: ProjectSecretary;
  /**
   * 0.3.0: 팀장별 작업본. 쓰는 중인 프로젝트(켜짐, 또는 끈 뒤에도 살아 있는 작업본 기록이 남음)에만 싣는다. 끈 뒤 기록이 남으면 enabled 는 false 로 실린다.
   * 없으면(켠 적 없음·옛 서버) 앱은 지금 그대로 그린다.
   */
  worktrees?: ProjectWorktrees;
  /** 0.4.0: 팀장마다 작업 폴더를 나누지 못하고 프로젝트 폴더를 함께 쓰는 까닭. 나누거나 아직 확인하지 못했으면 없다(옛 앱은 worktrees 칸이 있으면 '끈 뒤 남은 작업본'으로 읽어 따로 둔다). */
  worktreesOff?: { code: string; text: string };
  /** 0.4.0: 이 프로젝트에서 쓰는 새 기능(GET·PUT /api/projects/:id/flow). 하나라도 켜진 프로젝트에만 싣는다. */
  flow?: ProjectFlow;
  /** 0.4.0: 예약의 수와 판. 예약을 한 번이라도 만든 프로젝트에만 싣는다. */
  schedules?: ProjectSchedules;
  /** 0.4.0: 본사 비서. 켜진 본사에만 싣는다(secretary 는 본사에 싣지 않는다: 옛 앱이 비서 모드 화면을 그린다). */
  hqSecretary?: HqSecretary;
}

/** 0.3.0: Project.worktrees. writable 은 이 서버가 저장소에 쓸 수 있는가(라이브 홈의 서버만, server/worktrees.ts writesAllowed). */
export interface ProjectWorktrees {
  enabled: boolean;
  base: string;
  pmMayMerge: boolean;
  maxActive: number;
  maxWorktrees: number;
  writable: boolean;
  /** 0.4.0: 끝난 작은 일을 묻지 않고 합치는 프로젝트. 삭제·DB·배포 설정·비밀 값·큰 변경 등은 그래도 묻는다. 아니면 없다. */
  mergesWithoutAsking?: true;
}
/** 프로젝트의 작업본 설정. 0.4.0 부터 enabled 는 고르는 값이 아니라 서버가 저장소를 보고 정하고, maxActive·maxWorktrees 는 옛 앱이 읽을 값(4·8)일 뿐이다. pmMayMerge 만 저장한다. */
export interface WorktreeModeSetting { enabled: boolean; base: string; pmMayMerge: boolean; maxActive: number; maxWorktrees: number }
/** PUT /api/projects/:id/worktrees 몸(옛 앱). 0.4.0 부터 pmMayMerge 만 듣는다. 나머지는 받아도 바꾸지 않고, 답에 실제 값을 싣는다. */
export interface WorktreeModeReq { enabled: boolean; base?: string; pmMayMerge?: boolean; maxActive?: number; maxWorktrees?: number }
/** 0.3.0: 켜려 했는데 나눌 수 없을 때 응답에 싣는 까닭 한 줄. code 는 오류 코드(worktree_not_git 등, 0.4.0 전에는 worktree.warn_*), text 는 보고 언어로 그린 글. */
export interface WorktreeWarning { code: string; text: string }
/** PUT 응답. warnings 는 켜려 했지만 자격이 안 되는 프로젝트의 까닭(0.4.0). */
export interface WorktreeModeResult { mode: WorktreeModeSetting; project: Project; warnings: WorktreeWarning[] }

/**
 * 0.3.0 작업본 기록의 상태. active 쓰는 중 · removing 지우는 중 · removed 폴더·브랜치만 치움(팀장 살아 있음, 깨우면 다시 만든다) ·
 * closing 팀장 닫는 중 · kept 팀장 닫힘, 남김 · archived 보관 ref 를 남기고 치움 · gone 정리 끝. 살아 있는 기록 = active|removing|removed|closing|kept.
 */
export type WorktreeState = "active" | "removing" | "removed" | "closing" | "kept" | "archived" | "gone";
export const LIVE_WORKTREE_STATES: readonly WorktreeState[] = ["active", "removing", "removed", "closing", "kept"];
/** 무시 파일 지문(파일 단위): 상대 경로 → [크기, 수정 시각 ms]. 5000개를 넘으면 "uncountable"(셀 수 없음). */
export type WorktreeFingerprint = Record<string, [number, number]> | "uncountable";
/** 만들 때(또는 다시 만들 때) 준비한 결과(member_worktrees.setup_json). */
export interface WorktreeSetup {
  /** 복사한 무시 파일·폴더(프로젝트 기준 상대 경로). */
  copied: string[];
  /** 복제(clonefile)한 node_modules 폴더(상대 경로). */
  cloned: string[];
  /** 준비 직후 무시 파일 지문. 못 적었으면 null(그 작업본은 자동으로 지우지 않는다). */
  fingerprint: WorktreeFingerprint | null;
  /** 프로젝트의 CLAUDE.md 가 base 에서 추적 파일이었나(작업본 팀장의 claudeMdExcludes). */
  trackedClaudeMd: boolean;
  /** 준비 메모(R1 의 {{WT_SETUP}}, team_add 응답). 보고 언어로 그린 글. */
  note: string;
  /** 준비에 걸린 시간(ms). */
  ms: number;
  /** 0.4.0: 프로젝트 폴더에서 열린 팀장에게 폴더를 붙였을 때, 그때 맡고 있던 요청 가운데 가장 먼저 이어진 때(ms). 이 폴더의 일은 여기서부터 센다. */
  linkedSince?: number;
  /** 0.4.0: 저장 공간이 모자라 잠든 동안 비운 빌드 결과(상대 경로). 깨울 때 node_modules 를 다시 복제하고 팀장에게 알린 뒤 지운다. */
  cleared?: string[];
  /** 0.4.0: 폴더를 치울 때 이 일이 원격에만 들어가 있어 본판의 시작점에는 없었다. 다시 만들 때 여기(커밋)서 시작한다. */
  resumeAt?: string;
}
/** 0.3.0: member_worktrees 행 하나(서버 안). 시각은 모두 ms 정수다(ISO 와 섞지 않는다). */
export interface WorktreeRecord {
  id: string;
  projectId: string;
  /** 팀장 id. 닫힌 뒤에도 남는다(FK 없음). 기동 때 받아들인 기록은 null. */
  memberId: string | null;
  memberName: string;
  handle: string;
  /** .worktrees 아래 이름(보통 handle, 겹치면 -2…). */
  dir: string;
  path: string;
  branch: string;
  baseRef: string;
  baseSha: string;
  state: WorktreeState;
  setup: WorktreeSetup | null;
  lastAhead: number | null;
  lastBehind: number | null;
  lastDirty: number | null;
  lastCheckedAt: number | null;
  lastActiveAt: number | null;
  lastBuildKb: number | null;
  lastBuildAt: number | null;
  doneHead: string | null;
  ffPending: boolean;
  mergeStartedAt: number | null;
  mergeTarget: string | null;
  mergedAt: number | null;
  mergeCommit: string | null;
  mergeBaseBefore: string | null;
  archiveRef: string | null;
  createdAt: number;
  updatedAt: number;
  removedAt: number | null;
}
/** 0.3.0: Member.worktree. 작업본 기록(active|removing|removed)이 있는 팀장에게만 싣는다. ahead·dirty 는 마지막으로 잰 값(모르면 null). */
export interface MemberWorktree {
  id: string;
  branch: string;
  base: string;
  state: WorktreeState;
  ahead: number | null;
  dirty: number | null;
  /** 산출물 자리(<프로젝트>/.worktrees/.out/<dir>). */
  outDir: string;
}
/** 0.3.0: GET /api/projects/:id/worktrees 의 기록 한 줄. git 을 부르는 칸은 5초 상한, 넘으면 null. */
export interface WorktreeListItem {
  id: string;
  memberId: string | null;
  memberName: string;
  handle: string;
  path: string;
  branch: string;
  base: string;
  state: WorktreeState;
  ahead: number | null;
  dirty: number | null;
  buildKb: number | null;
  /** 마지막 활동(ISO). 모르면 null. */
  lastActiveAt: string | null;
  /** 정리 뒤 남은 산출물 파일 수(산출물 폴더는 비었을 때만 지운다). 없으면 0. */
  outFiles: number;
}
/** 0.3.0: IAMCEO 기록에 없는 git 작업본(읽기만, 서버는 건드리지 않는다). */
export interface WorktreeForeign { path: string; branch: string | null; prunable: boolean; lockReason: string | null }
/** 0.3.0: GET /api/projects/:id/worktrees 응답. eligible·reason 은 켜기 검사 결과(켤 수 없으면 오류 코드). */
export interface WorktreeListResult {
  worktrees: WorktreeListItem[];
  others: WorktreeForeign[];
  eligible: boolean;
  reason: string | null;
  /** 0.4.0: 닫은 팀장들이 남긴 산출물(`.worktrees/.out/`). 없으면 싣지 않는다. */
  outputs?: WorktreeOutputs;
}
/** 0.4.0: 닫은 팀장들의 산출물: 팀장 수(폴더), 파일 수, 크기. POST …/worktrees/outputs/clear 는 지운 것을 같은 모양으로 돌려준다. */
export interface WorktreeOutputs { folders: number; files: number; kb: number }
/** 0.3.0: POST …/worktrees/:wid/archive 의 409 worktree_ignored_changes 몸에 함께 싣는 칸. */
export interface WorktreeArchiveRefusal { ignored: string[]; largeFiles: string[]; outFiles: number }
/** 0.3.0: POST …/worktrees/:wid/archive 의 답. archiveRef 는 보관 ref(조상이면 그 커밋 sha). */
export interface WorktreeArchiveResult { id: string; state: WorktreeState; archiveRef: string | null; outFiles: number }

/** 0.3.0: 프로젝트의 비서 모드(Project.secretary). PUT /api/projects/:id/secretary 로 바꾼다. */
/**
 * 0.3.4: 비서의 모습(아잉이 종류). 프로젝트마다 하나를 고르고 앱은 그 그림으로 어느 프로젝트의 비서인지 구분해 보인다.
 * 순서는 앱의 고르기 화면 순서이고, 비서 모드를 처음 켤 때 다른 프로젝트가 쓰지 않는 앞의 것을 준다. 모르는 값이면 앱은 첫째(aing)로 그린다.
 */
export const SECRETARY_CHARACTERS = ["aing", "aing_gold", "aing_rainbow", "aing_ruby", "aing_busan", "aing_seoul", "aing_dev", "aing_cake_strawberry", "aing_cake_choco", "aing_hwoo", "aing_pepero", "aing_santa", "aing_reindeer"] as const;
export type SecretaryCharacter = (typeof SECRETARY_CHARACTERS)[number];
/** 0.3.4: PUT /api/projects/:id/secretary/character 몸. 응답은 SecretaryModeResult 다(비서 세션은 건드리지 않는다). */
export interface SecretaryCharacterReq { character: SecretaryCharacter }
export interface ProjectSecretary {
  enabled: boolean;
  /** 비서가 쓰는 AI 도구. 기본 gemini. */
  cli: CliProvider;
  /** 지금 비서(kind secretary). 아직 없으면 null. */
  memberId: string | null;
  /** PM(이 프로젝트의 총괄, kind conductor). 없으면 null. 앱의 '팀 소식' 칸에서 PM 에게 직접 말할 때(비상구) 이 id 를 targetMemberId 로 싣는다. */
  pmId: string | null;
  /**
   * 0.3.1(R2): 요청판 요약. 요청 표가 있는 0.3.1+ 서버만 싣는다(없으면 0.3.0 서버). 앱은 머리 상태 줄·요청판 단추의 수와
   * '요청판 목록을 다시 읽을 때'를 이것으로 안다. 요청 줄이 바뀌면 커밋 뒤 `project` 사건이 한 번 나간다(모드 켜진 프로젝트만).
   */
  requests?: OwnerRequestSummary;
  /**
   * 0.3.1(R3): 결정 기록의 판. 살아 있는 기록 수와 마지막으로 바뀐 때를 이은 글(예 `12|2026-12-21T…`). 값의 뜻은 보지 말고
   * 바뀌었는지만 본다(열린 '결정 기록' 화면이 다시 읽는 계기). 표가 없으면 칸이 없다.
   */
  recordRevision?: string;
  /** 0.3.4: 이 프로젝트 비서의 모습. 없으면(옛 서버) 앱은 aing 으로 그린다. */
  character?: SecretaryCharacter;
  /** 0.4.0: 비서가 아직 대표에게 답할 수 없는 까닭. 문제가 없으면 싣지 않는다. */
  setup?: SecretarySetup;
  /** 0.5.0: 비서가 사용 한도에 걸려 있거나 다른 AI 를 빌려 쓰는 동안만 싣는다. 그동안에도 위의 cli 는 원래 AI 다(실제로 도는 AI 는 Member.cli). */
  aiSwitch?: SecretaryAiSwitch;
}
/** 0.4.0: Project.secretary.setup. 어느 상태에서든 글은 보낼 수 있다: 비서 앞에 보류했다가 되는 순간 한 번 전한다. */
export interface SecretarySetup {
  /** starting 비서를 띄우는 중, needs_ai 비서가 쓸 AI 가 필요함, failed 세 번 띄우지 못함. */
  state: "starting" | "needs_ai" | "failed";
  /** 비서가 쓰기로 한 AI. */
  cli: CliProvider;
  /** needs_ai: 그 AI 를 쓸 수 없는 까닭. */
  reason?: "not_installed" | "login_needed";
  /** 이 프로젝트에서 써 본 다른 AI 가운데 지금 되는 것('다른 AI로 바꾸기'). */
  used?: CliProvider[];
  /** 이 프로젝트에서 쓴 적은 없지만 준비된 AI. 고르면 대화와 진행 상황이 그 회사로 가므로 대표가 눌러야만 시작한다. */
  offer?: CliProvider[];
  /** failed: 마지막으로 실패한 까닭. */
  error?: string;
}
/** 0.3.1(R2): Project.secretary.requests. 요청판 요약. */
export interface OwnerRequestSummary {
  /** 끝나지 않은 요청(done·dropped 아님) 수. blocked·reported 포함. */
  open: number;
  /** stage blocked 인 요청 수. */
  blocked: number;
  /** 이 프로젝트 요청 줄 가운데 가장 늦은 updated_at(ISO). 요청이 없으면 null. 링크·보고만 바뀌어도 오른다. */
  updatedAt: string | null;
  /** 0.5.1(capabilities.requestHolds): 열린 요청의 줄 수를 절마다(막힘·진행 중·보류). blocked 는 looseBlocks 도, going 은 tasksRest 줄도 센다. 세지 못했을 때만 없다(없으면 앱은 open·blocked 를 쓴다). */
  lines?: { blocked: number; going: number; held: number };
}
/**
 * 0.3.0: 저장된 비서 모드 설정(settings 표의 secretaryMode 키, 프로젝트 id 마다). 고른 적이 없으면 { enabled: false, cli: "gemini" }.
 * 0.3.1(C8): model·effort 는 비서 모델·생각 수준의 저장값이다. 고른 적이 없으면 칸이 없고(서버 기본, 지금은 agy 기본) null 도 '서버 기본'이다.
 * 비서를 띄울 때 넘긴다(Gemini 는 cache/gemini-models.json 에 이름이 있을 때만). 앱의 팀원 모델 고르기(PATCH /api/members/:id)로 바꾼 값이 여기 남는다.
 */
export interface SecretaryModeSetting { enabled: boolean; cli: CliProvider; model?: string | null; effort?: string | null }
/** 0.3.0: PUT /api/projects/:id/secretary 몸. cli 를 빼면 저장된 값 그대로다. 0.4.0: 고른 적이 없으면 서버가 지금 쓸 수 있는 AI 를 고른다(Gemini, Claude, Codex 차례). */
export interface SecretaryModeReq { enabled: boolean; cli?: CliProvider }
/** 0.4.0: 비서가 쓸 AI 하나의 상태. login_needed 는 로그인이나 첫 설정이 남은 것, unknown 은 아직 읽지 못한 것이다. */
export type SecretaryAiState = "ready" | "not_installed" | "login_needed" | "unknown";
/** 0.4.0: 고른 적이 없는 프로젝트에 서버가 고른 비서 AI 와 그 근거(states 는 확인한 AI 만). cli 가 null 이면 쓸 수 있는 AI 가 없다. */
export interface SecretaryAiPick { cli: CliProvider | null; states: Partial<Record<CliProvider, SecretaryAiState>> }
/**
 * 0.3.0: GET·PUT /api/projects/:id/secretary 응답. mode 는 저장된 값(꺼졌어도 고른 cli 가 있다), project 는 그 프로젝트(켰으면 secretary 칸이 있다).
 * 0.4.0: ai 는 대표가 아직 AI 를 고르지 않은 프로젝트에만 있다. GET 의 mode.cli 는 그때 서버가 고른 AI 다(저장하지는 않는다).
 */
export interface SecretaryModeResult { mode: SecretaryModeSetting; project: Project; ai?: SecretaryAiPick }

/**
 * 0.3.0 요청 추적판(S4)의 단계. 비서가 request 도구로 받음(received) → PM 에게 들어감(accepted) → PM 이 팀장에게 맡김(assigned) →
 * 그 지시가 팀장에게 들어감(in_progress) → 이어진 팀장 일이 모두 완료 보고(reported) → PM 이 owner_notify(완료)로 끝냄(done).
 * 이어진 팀장이 막힘을 보고했거나 PM 이 owner_notify(막힘)로 정하면 blocked(다시 맡기면 assigned), 비서가 대표 말로 취소하면 dropped.
 */
export type OwnerRequestStage = "received" | "accepted" | "assigned" | "in_progress" | "reported" | "done" | "blocked" | "dropped";
/** 0.3.0: 요청에 이어진 팀장 지시 하나(PM 의 team_assign 이 만든 instruction 전달)와 그 팀장의 완료·막힘 보고. */
export interface OwnerRequestLink {
  deliveryId: string;
  memberId: string;
  /** 그 팀장의 지금 화면 이름. 닫혀 명부에 없으면 null. */
  memberName: string | null;
  createdAt: string;
  /** 지시가 그 팀장에게 들어갔다(전달 delivered). */
  delivered: boolean;
  reportedKind: "완료" | "막힘" | null;
  reportedAt: string | null;
  reportMessageId: string | null;
}
/** 0.3.0: 요청 추적판의 한 줄(GET /api/projects/:id/requests, 비서의 requests 도구). */
export interface OwnerRequest {
  id: string;
  projectId: string;
  /** 근거인 대표 글(messages.id, mine). 첫 글이 요청의 열쇠다. */
  sourceMessageIds: string[];
  secretaryId: string | null;
  pmId: string | null;
  /** 비서의 요약(≤ 500자). */
  summary: string;
  /** 서버가 복사한 대표 원문(여러 글이면 이어 붙임, ≤ 8000자). */
  quote: string;
  /** 비서 메모. 없으면 null. */
  note: string | null;
  stage: OwnerRequestStage;
  /** 지금 단계가 된 때. */
  stageAt: string;
  createdAt: string;
  updatedAt: string;
  /** done·dropped 가 된 때. 열린 요청은 null. */
  closedAt: string | null;
  /** 막힌 까닭(blocked)·끝낸 말(done)·취소 까닭(dropped). */
  closeNote: string | null;
  /** 팀 소식의 요청 기록 글. */
  recordMessageId: string | null;
  links: OwnerRequestLink[];
  /**
   * 0.3.1(C3 request.reply): 비서가 request 도구의 reply 로 대표에게 남긴 한 줄(비서 글, 대표 대화). 앱은 이 글 아래에 요청 카드를 붙인다.
   * 있을 때만 싣는다(0.3.0 요청·reply 없이 만든 요청은 칸이 없다).
   */
  replyMessageId?: string;
  /** 0.3.1(R2): 끝냄·막힘을 알린 글(PM 의 owner_notify 기록 글, 또는 막힘을 보고한 팀장 글). 앱의 '결과 보기'. 있을 때만 싣는다. */
  resultMessageId?: string;
  /** 0.3.1(C2 덧붙이기): 비서가 request(action amend)로 조건을 덧붙인 마지막 때. 앱의 '조건 바뀜 hh:mm'. 있을 때만 싣는다. */
  amendedAt?: string;
  /**
   * 0.3.5: 대표가 시킨 일의 항목 수(앱의 '4가지 중 3 끝'). done 은 했음·답함, notDone 은 못 함, open 은 아직. 시킨 말이 아닌 것은 total 에서 뺀다.
   * 항목 검사(설정 checks.items)가 on 이고, 보일 항목이 둘 이상이거나 못 한 것이 있을 때만 싣는다(아래 두 칸도 같다).
   */
  itemCounts?: { total: number; done: number; notDone: number; open: number };
  /** 0.3.5: 아직 답이 없는 항목의 이름(셋까지). */
  openItemNames?: string[];
  /** 0.3.5: 못 한 항목의 이름과 까닭(셋까지). 앱의 '1가지는 못 했어요: …'. */
  notDoneItems?: { text: string; note: string }[];
  /** 0.3.5: 대표가 준 글과 다른 채 나간 곳의 수. 앱의 '보내신 글과 두 곳 달라요'. 다른 곳이 있을 때만 싣는다. */
  textDiffs?: number;
  /** 0.5.1: 시킨 일을 한 줄씩. 둘 이상일 때만, n 차례로 40개까지(넘으면 막힘 → 나머지 열린 일 → 보류 → 끝 → 취소됨 차례로 남긴다). 위의 수와 달리 checks.items 가 watch 여도 싣는다(off 면 없다). 있으면 앱은 수를 여기서 센다. */
  tasks?: RequestTask[];
  /** 0.5.1: 답 없는 일이 없거나 모두 보류인데도 아직 나누지 않은 말이 남은 수. 0 이면 싣지 않는다. */
  tasksRest?: number;
  /** 0.5.1: 막힌 일(stage blocked)을 바로 푸는 자리. 이 요청을 막고 있는 열린 카드가 딱 하나로 분명할 때만 싣는다(없으면 앱은 단추를 그리지 않는다). */
  unblock?: RequestUnblock;
  /** 0.5.1: 요청째 보류. tasks 가 없을 때만 싣는다(checks.items 가 off 여도). 앱은 stage blocked 보다 먼저 본다. */
  hold?: RequestHold;
  /** 0.5.1: 막혔다는 보고는 있는데 어느 일인지 모르는 것. 보고마다 하나이고 tasks 가 있을 때만 싣는다. */
  looseBlocks?: RequestBlock[];
  /** 0.5.1: 대표가 보류를 풀고 다시 시작한 때. tasks 가 없는 요청에만 싣는다. 있으면 앱은 걸린 시간을 createdAt 대신 여기부터 센다. */
  askedAt?: string;
}
/** 0.5.1: 막혔다는 보고 하나. 까닭과 때, 보고한 이. */
export interface RequestBlock {
  /** 막힌 까닭, ≤ 300자. */
  why: string;
  at: string;
  /** 막혔다고 알린 글. */
  messageId?: string;
  /** 막혔다고 한 이의 화면 이름. PM 이면 "PM". */
  by?: string;
  /** looseBlocks 에만: 이 중 하나가 막혔다(ri_…). 어느 일인지 전혀 모르면 없다. */
  taskIds?: string[];
}
/** 0.5.1: 나중에 하기로 했거나 때를 기다리는 까닭. owner 대표가 나중에 하라고 함 · after 앞사람의 일이 끝나면 · until 그때가 되면 · wait 그 밖의 기다림. 앱은 모르는 by 를 wait 로 본다. */
export interface RequestHold {
  by: "owner" | "after" | "until" | "wait";
  /** 이유 한 줄, ≤ 80자. */
  text?: string;
  /** 앞사람의 화면 이름. */
  after?: string;
  /** ISO 시각 또는 YYYY-MM-DD. */
  until?: string;
  since: string;
  /** 막힌 채 보류했으면 그 막힘. */
  blocked?: RequestBlock;
}
/** 0.5.1: 막힌 일의 단추가 여는 카드. decisionId 는 열린 결재(Decision.id)이고, kind 가 site_login 이면 그 카드에 siteLogin 이 있다(단추 이름만 다르다. 모르는 kind 는 decision 으로 본다). */
export interface RequestUnblock { kind: "decision" | "site_login"; decisionId: string }
/** 0.5.1: 대표가 시킨 일 하나를 화면에 한 줄로. 자세한 것은 RequestItem(GET …/items). */
export interface RequestTask {
  /** ri_… */
  id: string;
  /** 시킨 차례(1부터). 사이가 빌 수 있다. */
  n: number;
  /** 짧은 이름, ≤ 60자. */
  text: string;
  state: RequestItemState;
  /** 지금 도는 턴이 이 일을 들고 있는 직원. state 가 open 이고 있을 때만. 앱은 그 직원이 지금 일하는지도 본다. */
  doing?: { id: string; name: string }[];
  /** 못 한 까닭 한 줄, ≤ 80자. not_done 이고 까닭이 있을 때만. */
  why?: string;
  /** 처음 시킨 때(다시 맡겨도 같다). 덧붙인 일은 그 대표 글의 때, 대표가 보류를 풀고 다시 시작한 일은 그때. */
  askedAt?: string;
  /** 답이 적힌 때. 답 없이 닫힌 일은 요청이 닫힌 때. */
  endedAt?: string;
  /** 이 일의 단계. 답 없는 일에만. 뜻은 OwnerRequestStage 와 같다. */
  step?: "received" | "accepted" | "assigned" | "in_progress" | "reported";
  /** 맡은 직원. 누구의 일인지 모르면 없다. */
  members?: { id: string; name: string }[];
  /** 결과 한 줄, ≤ 80자. done·answered 에만. */
  note?: string;
  /** 그 답을 적은 보고 글(앱의 '결과 보기'). */
  reportMessageId?: string;
  /** 취소로 닫혔거나, 대표가 이 일만 빼라고 했다(남은 일이 하나일 때만 싣는다). */
  cancelled?: true;
  /** 이 일이 막혔다. hold 와 함께 싣지 않는다(막힌 채 보류한 일은 hold.blocked). */
  blocked?: RequestBlock;
  /** 이 일이 보류다. */
  hold?: RequestHold;
}
/** 0.3.0: 요청 추적판 읽기. open 은 열린 요청 전부(만든 차례), closed 는 끝난 요청(done·dropped) 최근 것부터 50개. */
export interface OwnerRequestList { open: OwnerRequest[]; closed: OwnerRequest[] }

/** 0.3.5: 항목 하나의 상태. open 아직 · done 끝 · answered 답함 · not_done 못 함. 시킨 말이 아닌 것은 RequestItemsResult.skipped 로 따로 준다. */
export type RequestItemState = "open" | "done" | "answered" | "not_done";
/** 0.3.5: 대표가 시킨 일 하나(GET /api/projects/:id/requests/:requestId/items). */
export interface RequestItem {
  id: string;
  /** 요청 안 차례(1부터). 다시 쓰지 않으므로 사이가 빌 수 있다. */
  n: number;
  /** 대표가 알아볼 짧은 이름. */
  text: string;
  /** 대표의 말(읽을 때 원문에서 자른다, ≤ 500자). 첨부 항목은 null. */
  quote: string | null;
  attachmentId?: string;
  /** message 는 대표 글, decision_note 는 대표가 결재에 쓴 메모. sourceId 는 그 글·결재의 id. */
  sourceKind: "message" | "decision_note";
  sourceId: string;
  state: RequestItemState;
  /** 못 한 까닭이나 답. */
  note?: string;
  /** 어디를 보면 되는지(자료 id·주소·커밋·화면 이름). */
  ref?: string;
  /** ref 가 이 프로젝트의 자료면 그 id(앱이 바로 연다). */
  refFileId?: string;
  /** 누가 채웠나. pm 이면 앱에 'PM이 확인'. */
  via?: "worker" | "pm" | "server";
  /** 맡은 직원의 화면 이름. */
  members: string[];
}
/** 0.3.5: 대표 글과 자료를 견주지 못한 까닭. no_file 자료 없음 · few_letters 글자가 거의 없음(장표 그림·pdf 등) · other_text 다른 글 · old_tools 옛 도구를 든 세션. */
export type TextNotComparedReason = "no_file" | "few_letters" | "other_text" | "old_tools";
/** 0.3.5: 대표가 그대로 쓰라고 준 글 하나와 결과를 견준 것. */
export interface RequestTextCheck {
  keepId: string;
  fileId: string | null;
  fileName: string | null;
  /** 견주지 못한 것은 same 이 아니라 not_compared 다. */
  compared: "same" | "different" | "not_compared";
  reason?: TextNotComparedReason;
  /** 다른 곳(50개까지, 글은 각 ≤ 500자). was 가 null 이면 대표 글에 없던 문장, now 가 null 이면 빠진 문장. ownerWords 는 바꾸라고 한 대표의 말. */
  diffs: { was: string | null; now: string | null; page?: number; ownerWords?: string }[];
}
/** 0.3.5: 요청 하나의 항목 목록(GET /api/projects/:id/requests/:requestId/items). 없는 요청은 404 request_not_found. 보관한 프로젝트도 읽는다. */
export interface RequestItemsResult {
  items: RequestItem[];
  /** 시킨 말이 아니라고 본 부분. 앱 이름은 '넘어간 말'. */
  skipped: { quote: string; note?: string }[];
  texts: RequestTextCheck[];
}

/**
 * 과정의 큰 마디. handed 비서가 PM 에게 맡김 · amended 조건을 더 전함 · assigned PM 이 팀장에게 맡김 · started 그 팀장이 시작함 · news 팀장의 중간 소식 ·
 * blocked 막힘 · unblocked 풀림 · reported 팀장의 완료 보고 · done 끝 · dropped 취소 · work 그 사이에 한 일의 묶음(잔 단계는 따로 읽는다).
 * 앱은 모르는 갈래를 지나친다.
 */
export type RequestStepKind = "handed" | "amended" | "assigned" | "started" | "news" | "blocked" | "unblocked" | "reported" | "done" | "dropped" | "work";
export interface RequestStep {
  id: string;
  kind: RequestStepKind;
  at: string;
  /** 그 마디의 직원. 닫혀 이름을 모르면 memberName 이 없다. */
  memberId?: string;
  memberName?: string;
  /** 그 직원이 PM 이다(저장된 이름 대신 'PM'으로 보인다). */
  pm?: true;
  /** assigned: 앞서 맡긴 팀장에게 이어서 맡겼다. */
  again?: true;
  /** 소식·막힌 까닭·끝낸 말(한 줄, 비밀은 가렸다). */
  text?: string;
  /** 그 글(원문을 여는 자리). */
  messageId?: string;
  /** work 만: 보이는 잔 단계의 수, 마지막으로 일한 때(지금 하는 중이면 null). */
  count?: number;
  until?: string | null;
}
/** 잔 단계의 갈래. read 파일 읽음 · edit 파일 고침 · run 명령 실행 · search 찾기 · web 웹에서 찾기 · delegate 일을 나눠 맡김 · ask 결재 올림 · file 자료 올림 · other 그 밖의 도구. */
export type RequestWorkKind = "read" | "edit" | "run" | "search" | "web" | "delegate" | "ask" | "file" | "other";
/** 잔 단계 하나. text 는 직원이 붙인 설명 그대로(비밀은 가렸다)이고, 없으면 앱이 갈래의 말을 보인다. count 는 설명 없이 잇따라 한 같은 갈래를 묶은 수(2 이상일 때만). */
export interface RequestWorkStep { id: string; at: string; kind: RequestWorkKind; text?: string; count?: number }
/** 지금 이 일을 하는 직원. text·last 는 이 일의 것이 분명할 때만 있다(다른 일과 함께 하는 턴이면 이름만). */
export interface RequestDoing { memberId: string; memberName: string; pm?: true; since: string; text?: string; last?: RequestWorkStep }
/**
 * 요청 하나의 과정(GET /api/projects/:id/requests/:rid/steps?before=). steps 는 오래된 것부터 최근 것까지 한 쪽(60개), earlier 는 그 앞에 남은 수다.
 * total 은 마디와 잔 단계를 더한 수(work 묶음 자신은 세지 않는다)이고, 아직 다 세지 못했으면 null 이다(앱이 곧 다시 읽는다).
 */
export interface RequestStepsResult { steps: RequestStep[]; earlier: number; total: number | null; doing: RequestDoing[] }
/** 묶음 하나의 잔 단계(GET …/steps/:step?from=). next 는 이어 읽을 자리, 끝이면 null. */
export interface RequestWorkResult { steps: RequestWorkStep[]; next: number | null }

/** 0.2.13: 팀장에게 싣는 대표의 개인 도구. 둘 다 기본 끔. 프로젝트 폴더의 .mcp.json 이나 그 폴더의 MCP 서버는 늘 그대로 싣는다. */
export interface MemberTools {
  /** claude.ai 에서 연결한 커넥터(Gmail·캘린더·Drive·Notion·Higgsfield 등). */
  connectors: boolean;
  /** MCP 서버를 함께 띄우는 Claude 플러그인(Vercel 등). 스킬만 있는 플러그인은 늘 그대로다. */
  plugins: boolean;
}
export type MemberToolsReq = Partial<MemberTools>;

export interface ProjectSummary extends Pick<Project, "id" | "name" | "isHq" | "cwd" | "now" | "runnerEnabled" | "connection"> {
  needsCount?: number; // 열린 결재 + 대표 할 일 + 승인·선택 대기 직원 + 오류 직원 + needs_owner 전달
  needsDanger?: boolean; // 오류 직원 포함
  decisionCount: number; // 열린 결재
  todoCount: number; // 안 한 내 할 일
  /** decisionCount + todoCount. 호환용으로 남겨 두었다. 새 화면은 위 둘을 쓴다. */
  inboxCount: number;
  workingCount: number;
  /**
   * 0.2.7(묶음 6): 턴은 끝났지만(쉬는 중) 서브에이전트가 돌고 있는 팀장 수(subagents > 0). workingCount 에는 들지 않는다.
   * 새 앱은 '일하는 중' 수에 더해 보인다. 없으면 0 으로 본다(구형 서버).
   */
  subagentWorkingCount?: number;
  /** 승인 창 앞에서 멈춘 세션. 대표가 풀어 줘야 움직인다. */
  blockedCount: number;
  errorCount: number;
  memberCount: number;
  /** 0.3.1(R3): 비서 모드가 켜진 프로젝트만 true(꺼진 프로젝트는 칸이 없다). 고른 프로젝트가 아니어도 메뉴 이름을 '결정 기록…'으로 맞추는 데만 쓴다. */
  secretaryMode?: true;
  /** 0.3.4: 비서 모드가 켜진 프로젝트만. 프로젝트 목록에서 비서의 모습으로 구분해 보인다. */
  secretaryCharacter?: SecretaryCharacter;
  /** 0.5.0: 비서가 다른 AI 를 빌려 쓰는(switched·returning) 프로젝트만. 스위치를 끌 때의 안내에 쓴다. */
  secretaryAiSwitch?: Pick<SecretaryAiSwitch, "from" | "resetsAt"> & { to: CliProvider };
  /** 0.4.0: 본사 비서가 켜진 본사만. */
  hqSecretary?: HqSecretary;
}

export type ContextWindowSource = "statusline" | "codex" | "headless" | "screen";

/** blocked는 입력 보류다. permission만 증거로 확인된 승인 대기로 집계한다. */
export type BlockedReason = "permission" | "selection" | "setup" | "usage_limit" | "status_unknown";
/**
 * 승인 창으로 확인하지 못한 막힘(status_unknown)의 까닭. 앱은 이 값이 있으면 '터미널 열어 직접 답하기'를 보인다.
 * trust_dialog_unrecognized: 폴더 신뢰 창으로 보이지만 정확히 읽지 못했다. start_not_ready: 띄운 뒤 60초 넘게 준비를 알리지 않았다.
 * login_required(11-16): Claude 의 턴이 로그인(계정) 오류로 끝났다(blockedReason setup). 터미널에서 /login 으로 다시 로그인해 다음 턴이 돌면 풀린다.
 * gemini_setup(0.2.10): Antigravity CLI 가 로그인·첫 설정(약관·데이터 수집 동의)에서 막혀 있다고 알렸다(blockedReason setup). 사람만 끝낼 수 있다: 서버는 그 화면에 키를 보내지 않는다.
 * gemini_folder_trust(0.2.10): Antigravity CLI 가 폴더 신뢰 창에서 기다린다(blockedReason setup, agy 1.5.14 는 도구 승인과 같은 permission 으로 알린다).
 *   IAMCEO 는 trustedWorkspaces 로 이 창을 피하지만, 뜨면 대표가 터미널에서 답한다: 서버는 그 창에 키(멈춤 Esc 포함)를 보내지 않는다.
 * 이 값을 모르는 출시 앱은 막힘을 예전처럼 보이고 설명에 관측 메모(statusObservation.error.note)를 쓴다.
 */
export type BlockedCode = "trust_dialog_unrecognized" | "start_not_ready" | "login_required" | "gemini_setup" | "gemini_folder_trust";
export const BLOCKED_CODES: readonly BlockedCode[] = ["trust_dialog_unrecognized", "start_not_ready", "login_required", "gemini_setup", "gemini_folder_trust"];
export interface StatusObservation {
  source: Backend | "manual";
  observedAt: string | null;
  freshness: "fresh" | "stale" | "unknown";
  ownership: "verified" | "conflict" | "unknown";
  consecutiveFailures: number;
  error: { code: string; note: string } | null;
}
/** 미수집/추정은 기존 subagents=0과 다르며 실제 자식 lifecycle 수집을 약속하지 않는다. */
/** 0.2.7: core 실행기가 CLI 자기 기록으로 잰다(server/runner/subagents.ts, docs/spec.md §5 넷째). unknown 이면 count 는 null 이다. */
export interface SubagentState {
  quality: "exact" | "estimated" | "unknown" | "unsupported";
  count: number | null;
  observedAt: string | null;
  sessionGeneration: number;
}
export interface MemberExecutionState {
  runId: string;
  sessionGeneration: number;
  turn: number | null;
  deliveryIds: string[];
  phase: "received" | "starting" | "running" | "ended" | "interrupted" | "unknown";
  inputReceivedAt: string | null;
  startedAt: string | null;
  lastProgressAt: string | null;
  endedAt: string | null;
  result: "success" | "error" | "interrupted" | null;
  /** 제한된 진단 code이며 원시 화면/프롬프트가 아니다. */
  reason: string | null;
  exitCode: number | null;
}
export interface MemberLifecycleState {
  operationId: string;
  sessionGeneration: number;
  /** journal의 confirmed만 확정 상태다. 기존 status는 종료/시작의 증거가 아니다. */
  phase: "starting" | "starting_unknown" | "stopping" | "stopping_unknown" | "closing" | "started_confirmed" | "stopped_confirmed" | "refused" | "reconnecting" | "quarantined";
  intent?: "start" | "sleep" | "close" | "archive" | "fresh_session";
  reason: string | null;
  exitCode?: number | null;
  updatedAt: string;
}
export interface ContextMeasurement {
  sessionId: string;
  sessionGeneration: number;
  turn: number | null;
  model: string | null;
  tokens: number | null;
  window: number | null;
  source: ContextWindowSource | "stored" | "model" | "default";
  quality: "exact" | "estimated";
  measuredAt: string;
  /** 같은 세션/세대/모델/완료 턴의 표본. 단순 경과시간으로 결정하지 않는다. */
  fresh: boolean;
}
export interface ContextCompaction {
  id: string;
  trigger: "auto" | "manual";
  phase: "queued" | "sending" | "running" | "succeeded" | "failed" | "uncertain";
  reason: "working" | "manual_control" | "draft" | "blocked" | "backend_down" | "measurement_pending" | "send_uncertain" | "completion_timeout" | "provider_error" | "interrupted" | "session_changed" | "user_resolved" | "nothing_to_compact" | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface CoreContextState {
  measurement: ContextMeasurement | null;
  compaction: ContextCompaction | null;
}

export interface Member {
  id: string;
  projectId: string;
  handle: string; // [a-z][a-z0-9_-]{0,31}, 프로젝트 안에서 유일
  name: string; // 화면 이름(한국어)
  role: string;
  kind: MemberKind;
  origin: MemberOrigin;
  /** 옛 herdr 실행기 시절 편입으로 들어온 세션이었다는 기록. 편입은 없어졌고, 출시된 앱이 읽는 칸이라 값만 내려간다. */
  wasAdopted: boolean;
  cli: CliProvider;
  /** 이 직원의 세션을 다루는 실행기. 띄울 때 기억한다. 세션이 없으면 null(다음에 띄울 때 전역 설정을 따른다). */
  backend: Backend | null;
  /** null 이면 직급 기본(Settings.ranks) */
  modelOverride: string | null;
  effortOverride: Effort | null;
  /** PATCH response only: saved overrides reset on a provider change. */
  resetOverrides?: ("modelOverride" | "effortOverride")[];
  /** 지금 세션에 실제로 들어간 값. null 은 CLI 기본이거나 모름(넘겨받은 세션). */
  appliedModel: string | null;
  appliedEffort: Effort | null;
  status: MemberStatus;
  now: string;
  next: string;
  cwd: string;
  sessionId: string | null; // CLI 세션 UUID
  paneId: string | null; // core 터미널 주소
  contextPct: number | null;
  /** 이 세션에서 실측하거나 상태줄로 추정한 문맥 창 크기(토큰). 모르면 null. 세션·CLI·모델이 바뀌면 지운다. */
  contextWindow: number | null;
  contextWindowSource: ContextWindowSource | null;
  subagents: number; // 지금 돌고 있는 서브에이전트 수
  parallel: boolean; // ultracode 켬
  queuedCount: number; // 전달 대기 중 입력 수
  lastError: string | null;
  /**
   * lastError 가 '자동 입력을 멈춘 보류'일 때 그 보류의 코드(shared/error-codes.ts). 보류가 아니면 싣지 않는다.
   * 서버는 이 코드로만 가르고, lastError 문장은 표시와 이전 판 서버를 위해 그대로 둔다.
   */
  fenceCode?: ErrorCode;
  /** 0.2.6 Y: lastError 가 정해진 문장일 때 그 코드(shared/error-codes.ts, 예: last_error_api_outage). 문장은 그대로 한국어다. 앱은 영어 화면에서 이 코드의 영어 문장을 쓴다. */
  lastErrorCode?: ErrorCode;
  /** CLI가 마지막으로 일한 시각(활동 turn_start/turn_end/tool/tool_result의 최신 ISO 시각). 기록이 없으면 null. */
  lastActiveAt: string | null;
  updatedAt: string;
  createdAt: string;
  /** 추가 메타데이터의 누락은 구형/미지원이다. 기존 status/문맥 창 필드는 유지한다. */
  statusObservation?: StatusObservation | null;
  blockedReason?: BlockedReason | null;
  /** 막힘(status=blocked)일 때만 싣는다. 없으면 구형 서버이거나 따로 알릴 까닭이 없다. */
  blockedCode?: BlockedCode;
  subagentState?: SubagentState | null;
  /** now는 마지막 자기 보고이며 일반 updatedAt과 별도로 기록한다. next 생략 시 보존한다. */
  nowAt?: string | null;
  manualActivityAt?: string | null;
  executionState?: MemberExecutionState | null;
  lifecycleState?: MemberLifecycleState | null;
  contextState?: CoreContextState | null;
  /** 0.3.0: 작업본 팀장이면 그 작업본(브랜치·상태·앞섬·미커밋·산출물 자리). 기록이 없으면 싣지 않는다(옛 앱·꺼진 프로젝트는 지금 그대로). */
  worktree?: MemberWorktree;
  /** 0.4.0: 빌드 차례를 기다리는 중(S3). ahead 는 앞에 선 빌드 수. 기다릴 때만 싣는다. */
  buildWait?: { since: string; ahead: number; label: string; /** 0.5.0: 앞의 일 말고 다른 까닭일 때만. */ reason?: BuildWaitReason };
}

/** 결재 답을 근거로 닫는 경우 후속 지시도 같은 검증된 답을 참조한다. */
export type DecisionCloseFollowUp = { kind: "none" }
  | { kind: "instruction"; memberId: string; text: string; sourceMessageId: string }
  | { kind: "instruction"; memberId: string; text: string; sourceDecisionId: string };

/**
 * 0.2.7 묶음 4: needsNote 가 true 면 이 선택지는 메모(또는 첨부)가 있어야 답이 된다('메모에 적음' 같은 선택지). ask 도구가 정하고,
 * 라벨에 '메모'가 들면 서버가 켠다. 새 앱은 메모가 비면 보내지 못하게 하고, 서버도 400(decision_note_required)으로 막는다. 출시 앱은 모르는 칸이다.
 */
export interface DecisionOption { k: string; label: string; desc?: string; needsNote?: boolean }
export type DecisionStatus = "open" | "answered" | "delivered" | "closed";
/**
 * 0.3.5 목록 결재: 카드 한 장에 담긴 결정 하나. 항목마다 선택지가 다르다. 옛 앱은 모르는 칸이라 detail(번호 붙은 목록이 든 글)과 options 로 답한다.
 */
export interface DecisionItem {
  /** 카드에 보이는 번호("1"부터). */
  id: string;
  title: string;
  desc?: string;
  options: DecisionOption[];
  /** 추천 선택지의 k 와 그 까닭. */
  rec: string;
  recReason: string;
  /** 되돌릴 수 없는 일(배포·삭제·돈). '추천대로 모두 고르기'가 건너뛴다. */
  irreversible?: boolean;
  /** 이미 보낸 답. 없으면 아직 답하지 않은 항목이다. */
  answer?: DecisionItemAnswer;
  /** 전달하지 못해 다시 열린 항목의 직전 답(카드의 lastChoice·lastNote 와 같은 몫). */
  last?: { choice: string | null; note: string | null };
}
export interface DecisionItemAnswer {
  choice: string | null;
  note: string | null;
  at: string;
  /** 비서가 대표 말로 답한 항목에만 있다: 근거인 대표 글의 id 와, 그 글에서 이 항목을 두고 한 말. */
  answeredBy?: "secretary";
  sourceMessageId?: string;
  quote?: string;
  /** 비서가 옮긴 답을 대표가 앱에서 다르게 답할 수 있는 마지막 때(서버가 읽을 때 셈한다). 없으면 바꿀 수 없다. 같은 답 경로에 다른 답을 보내면 바뀐다. */
  reanswerableUntil?: string;
  /** 대표가 바꾼 항목: 비서가 전했던 앞 답. */
  was?: { choice: string | null; note: string | null };
}
export interface DecisionItemReply { id: string; choice?: string | null; note?: string | null }
export interface UsageLimit { cli: CliProvider; resetsAt: string | null; memberIds: string[]; stillLimited: boolean }
/** 0.5.0: cause "provider" 면 인터넷이 아니라 AI 회사 서버(cli)의 장애다. retryAt: 다음에 다시 해 볼 때. 옛 앱은 이 칸들을 모른 채 예전처럼 보인다. */
export interface ApiOutageState { since: string; affectedMemberIds: string[]; lastProbeAt: string | null; cause?: "provider"; cli?: CliProvider; retryAt?: string }
/**
 * K(E2): 팀장의 CLI 가 도구 승인 창 앞에 서며 올린 요청(PermissionRequest 훅). kind "tool_permission" 결재 카드에 실린다.
 * 비밀로 보이는 값은 서버가 가린 뒤에만 싣고 저장한다. 훅 카드(source "hook")의 선택지는 늘 allow(허용, 이번 한 번만)·deny(거절) 둘이다.
 * 화면 카드(source "screen", 0.3.4)의 선택지는 창의 번호 선택지(opt1·opt2…) 또는 enter·esc 다. 출시된 앱은 모르는 칸을 버리고 보통 결재로 보여 주며, 같은 답 경로로 답한다.
 */
export interface ToolPermissionInfo {
  /** CLI 의 도구 이름 그대로(Bash, Edit, mcp__서버__도구 등). 화면 카드에서 모르면 빈 글. */
  tool: string;
  /** 무엇을 하는지 짧은 한국어(명령 실행, 파일 고치기 등). */
  action: string;
  /** 명령·파일 경로·주소의 요약. 비밀로 보이는 값은 가렸고 길면 잘랐다. */
  target: string;
  /** 팀장이 일하는 폴더. */
  cwd: string | null;
  /** 이때까지 답이 없으면 카드가 닫히고 터미널의 원래 승인 창에서 답해야 한다. 화면 카드는 정한 시간이 없어 null 이다. */
  expiresAt: string | null;
  /** 0.3.4: 어디서 온 카드인가. hook = CLI 의 훅이 올린 요청, screen = 서버가 터미널 화면을 읽은 것. 없으면 옛 카드(hook 과 같다). */
  source?: "hook" | "screen";
  /** 0.3.4: 명령 전문(비밀 값은 가림, 8000자까지). 명령을 돌리는 도구일 때만 있다. */
  command?: string;
  /** 0.3.4: 명령이 아닌 도구의 내용 전문(비밀 값은 가림, 8000자까지). 대상, 바뀌는 내용(빠지는 줄 '- ', 더하는 줄 '+ '), 나머지 입력. 훅 카드에만 있다. */
  body?: string;
  /** 0.3.4: command·body·screenText 에서 비밀로 보여 가린 곳의 수. 0 이면 가린 것이 없다. */
  masked?: number;
  /** 0.3.4: 길어서 보이지 않는 부분이 있다. 앱은 '허용'을 잠그고, 서버도 허용을 거절한다(거절은 된다). */
  truncated?: boolean;
  /** 0.3.4: 직원(AI)이 쓴 한 줄 설명. 서버가 확인한 사실이 아니다. */
  description?: string;
  /** 0.3.4: 왜 묻는지 쉬운 한 문장(보고 언어로 그린 글)과 그 글 코드. */
  reason?: string;
  reasonText?: ServerTextRef;
  /** 0.3.4: 명령에 지우는 낱말(rm, delete, git worktree remove 등)이 있는가. 명령이 아니면 없다. */
  deletes?: boolean;
  /** 0.3.4: deletes 의 까닭이 지우는 낱말이 아니라 되돌리기 어려운 명령(git reset --hard·clean·stash drop·checkout --)이다. 그럴 때만 true 로 있다. */
  irreversible?: boolean;
  /**
   * 0.4.0: 무엇에 대한 승인인지 한 문장(글 코드 tool.explain.*, server/permission-explain.ts). 서버가 도구 이름과 명령을 규칙으로 읽어 만들고 앱이 자기 언어로 그린다.
   * 이 칸을 아는 앱(0.4.0 부터)에만 간다(server/http.ts).
   */
  explainText?: ServerTextRef;
  /** 0.3.4: 화면 카드의 화면 아랫부분(비밀 값은 가림, 30줄까지). */
  screenText?: string;
  /** 0.3.4: 화면 카드에 글로 답할 수 있다(선택 없이 메모만 보내면 그 글을 터미널에 넣고 Enter 를 누른다). */
  acceptsText?: boolean;
  /** 0.3.4: 화면 카드가 가리키는 창의 지문. 서버가 다시 뜬 뒤 같은 창을 알아보는 데만 쓴다(앱은 쓰지 않는다). */
  fingerprint?: string;
}
export interface Decision {
  kind?: "usage_limit" | "tool_permission";
  usageLimit?: UsageLimit;
  /** kind 가 tool_permission 일 때만 있다. */
  toolPermission?: ToolPermissionInfo;
  id: string;
  projectId: string;
  memberId: string | null; // 물은 직원
  who: string; // 화면 이름
  title: string;
  detail: string; // 마크다운. 카드만 읽고 고를 수 있어야 한다
  options: DecisionOption[]; // 비어 있으면 자유 답
  rec: string | null;
  group: string | null;
  fileId: string | null;
  images: Attachment[];
  status: DecisionStatus;
  choice: string | null;
  note: string | null;
  batch: boolean;
  createdAt: string;
  answeredAt: string | null;
  deliveredAt: string | null;
  /** 상태가 바뀔 때마다 는다. 되돌아간 상태(다시 열림)와 늦게 온 응답을 가른다. */
  updatedAt: string;
  /** 전달되지 못하고 다시 열린 카드의 직전 답. 대표가 다시 쓰지 않아도 되게 카드로 돌려준다. 새 답이 오면 지운다. */
  lastChoice: string | null;
  lastNote: string | null;
  /** 왜 다시 열렸는지. 카드에 그대로 보인다. */
  reopenNote: string | null;
  /** AI 가 ask_close 로 닫았을 때만 있다. 대표는 이 카드를 다시 열 수 있다. 직원이 명부에서 빠져 함께 닫힌 카드는 null. */
  closeKind: DecisionCloseKind | null;
  /** 닫힌 이유(한 줄). 결재된 항목에 '닫힘 · 이유'로 보인다. */
  closeReason: string | null;
  /** decided 로 닫을 때 서버가 대표 글과 맞춰 본 인용. */
  closeQuote: string | null;
  /** 닫은 이(화면 이름) 또는 '시스템'. */
  closedBy: string | null;
  closedAt: string | null;
  /**
   * 0.3.0: 누가 답했는가. secretary 면 비서가 대표의 대화 글(answerSourceMessageId)을 근거로 decision_answer 도구로 답했다.
   * 없으면(대표가 앱에서 답했거나 옛 서버·옛 답) 대표가 답한 것이다. 있을 때만 싣는다.
   */
  answeredBy?: "owner" | "secretary";
  /** 0.3.0: 비서가 답한 근거인 대표 글(messages.id, mine). answeredBy 가 secretary 일 때만 있다. */
  answerSourceMessageId?: string;
  /** 0.3.0: 그 대표 글의 원문 사본(서버가 복사한 것, 비서가 고쳐 쓴 글이 아니다). answeredBy 가 secretary 일 때만 있다. */
  answerQuote?: string;
  /**
   * 0.3.5: 이 카드에 붙은 자료를 대표가 준 글과 견준 결과. diffs 는 다른 곳의 수, compared 가 false 면 견주지 못했다(앱은 아무 말도 하지 않는다).
   * requestId 가 있으면 앱의 '보기'가 그 요청의 항목 목록을 연다. 글자 비교(설정 checks.text)가 on 일 때만 싣는다.
   */
  textCheck?: { diffs: number; compared: boolean; requestId?: string };
  /**
   * 0.3.5 목록 결재: 있을 때만 싣는다. 일부만 답하면 status 는 open 그대로이고 답한 항목에 answer 가 붙는다. itemsLead 는 물은 이가 쓴 배경 글(번호 목록을
   * 붙이기 전)이라, 항목을 줄로 그리는 앱은 detail 대신 이것을 보인다.
   */
  items?: DecisionItem[];
  itemsLead?: string;
  /**
   * 0.2.6 Y: 서버가 만든 카드(도구 승인·사용 한도 등)의 글 코드(shared/server-text.ts). detail 의 코드이고, 제목은 `<코드>.title` 이 있으면 그것이다.
   * textLang 은 문장(title·detail·선택지·closeReason·reopenNote)을 그린 언어. 서버는 다시 그린 문장이 저장된 문장과 같을 때만 싣는다.
   * 새 앱은 화면 언어가 textLang 과 다르면 코드로 다시 그린다. 출시된 앱은 모르는 칸이라 문장을 그대로 보인다.
   */
  textCode?: string;
  textParams?: Record<string, ServerTextParam>;
  textLang?: TextLang;
  /** 선택지 키별 이름(label)·설명(desc)의 코드. */
  optionTexts?: Record<string, { label: ServerTextRef; desc?: ServerTextRef }>;
  closeReasonText?: ServerTextRef;
  reopenNoteText?: ServerTextRef;
  /** 0.2.7 묶음 4: 이 카드가 대신한 앞 카드(ask 도구 replaces). 그 카드는 같은 트랜잭션에서 obsolete 로 닫혔다. 있을 때만 싣는다. */
  replaces?: string;
  /** 0.2.7 묶음 4: 이 카드를 대신한 새 카드. 있을 때만 싣는다. */
  replacedBy?: string;
  /** 0.2.7 묶음 4: 대표가 결재 답에 붙인 첨부(AnswerReq.fileIds). 있을 때만 싣는다. 다시 열리면 lastAnswerAttachments 로 옮겨진다. */
  answerAttachments?: Attachment[];
  /** 0.2.7 묶음 4: 다시 열린 카드의 직전 답 첨부(lastChoice·lastNote 와 같은 몫). 새 앱은 답 첨부 초안이 비었으면 이것으로 채운다. 새 답이 오면 지운다. 있을 때만 싣는다. */
  lastAnswerAttachments?: Attachment[];
  /**
   * 0.3.1(R4): 대표가 이 카드를 '다르게 답하기'(POST /api/decisions/:id/reanswer)로 바꿀 수 있는 마지막 때(ISO). 서버가 조건(보통 결재·비서가 답함·
   * answered 또는 delivered·답한 지 24시간 안·한 번만)을 판정해 맞는 카드에만 싣는다. 앱은 기간을 따로 셈하지 않는다.
   */
  reanswerableUntil?: string;
  /** 0.3.1(R4): 대표가 다시 답해 바뀐 카드의 앞 답(비서가 대표 말로 전한 답). 바뀐 카드에만 싣는다(이때 answeredBy 칸은 없다: 대표의 답이다). */
  previousAnswer?: DecisionPreviousAnswer;
  /** 0.4.0: 답하면 서버가 실행하는 카드(반영·올리기·PR)가 가리키는 변경. server_cards 줄이 있는 그 카드에만 싣는다. */
  change?: DecisionChange;
  /** 0.4.0: 사이트 로그인 카드. 능력 값 siteLogin 을 모르는 앱은 이 칸을 버리고 선택지 둘의 보통 결재로 보인다. */
  siteLogin?: SiteLoginCard;
  /** 0.5.0: GitHub 연결 카드. 이 칸을 모르는 앱에는 싣지 않고, 선택지 둘의 보통 결재로 보인다. */
  githubConnect?: GithubConnectCard;
  /** 0.4.0: 답을 기다리는 동안 추천안으로 먼저 진행하는 상태(S2). 있을 때만 싣는다. */
  provisional?: DecisionProvisional;
  /** 0.4.0: 대표가 앱에서 이 답을 더는 따르지 않기로 한 때(POST /api/decisions/:id/retire). 답과 기록, 이미 끝난 일은 그대로다. 있을 때만 싣는다. */
  retiredAt?: string;
}
/** POST /api/decisions/:id/retire 의 답. 더는 따르지 않기로 한 답과 이어진 결정 기록이 아직 살아 있으면 keptRules 를 더한다(그 기록은 서버가 함께 끝내지 않는다). */
export interface DecisionRetireResult extends Decision { keptRules?: { id: string; text: string }[] }
/** 0.3.1(R4): 다시 답하기로 바뀐 카드의 앞 답. 서버는 decisions.previous_answer_json 에 이 모양(내부 칸을 더할 수 있다)으로 적는다. */
export interface DecisionPreviousAnswer {
  choice: string | null;
  note: string | null;
  answeredBy: "secretary";
  answeredAt: string;
  /** 비서가 근거로 든 대표 글(messages.id). */
  sourceMessageId?: string;
  /** 그 대표 글의 원문 사본. */
  quote?: string;
  attachments?: Attachment[];
}
/**
 * 0.3.1(R4): POST /api/decisions/:id/reanswer 몸(계약 머리와 상관없이 늘 엄격). expectedVersion 은 Decision.updatedAt.
 * 답은 Decision(바뀐 카드). 같은 답이면 그대로 돌려준다. 옛 서버는 404(앱은 capabilities.decisionReanswer 를 보고 단추를 숨긴다).
 */
export interface DecisionReanswerReq { expectedVersion: string; choice?: string | null; note?: string | null; fileIds?: string[] }
export type DecisionReanswerResult = Decision;
/** decided 대표가 대화 등으로 이미 정함(서버가 대표 글로 확인) · obsolete 상황이 바뀌어 필요 없어짐 */
export type DecisionCloseKind = "decided" | "obsolete";

/**
 * done 끝남 · dropped 필요 없어짐(홈에서 빠진다). 둘 다 done=true 다.
 * 0.2.7 묶음 4: delegated 대표가 하지 않고 부탁한 팀장(없으면 총괄)에게 맡김. 대표만 고른다(앱 할 일 닫기). done=true 이고 홈의 '완료'에 남는다.
 */
export type TodoOutcome = "done" | "dropped" | "delegated";
export interface Todo {
  completionNote?: string | null;
  completionFileIds?: string[];
  id: string;
  projectId: string;
  memberId: string | null;
  who: string; // 요청한 직원 이름
  title: string;
  detail: string;
  done: boolean;
  doneAt: string | null;
  createdAt: string;
  /** 안 끝났으면 null. 대표가 체크하면 done. */
  outcome: TodoOutcome | null;
  /** todo_close 또는 대표의 필요 없음으로 정리한 이유와 정리한 이. 대표가 체크했으면 null. */
  closeReason: string | null;
  closedBy: string | null;
}

/** 팀 화면 아래: 진행 중 · 예정(AI가 곧 할 일) · 보류 · 완료 */
export type WorkSec = "doing" | "next" | "hold" | "done";
export interface WorkItem {
  id: string;
  projectId: string;
  sec: WorkSec;
  title: string;
  detail: string;
  who: string;
  order: number;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MessageKind = "완료" | "진행" | "질문" | "막힘" | "알림" | "답변" | "지시" | "직접" | "나" | "시스템";
export interface Attachment {
  id: string; name: string; mime: string; size: number; url: string; path: string; isImage: boolean;
  /** 영상에서 뽑은 장면 그림. 영상 파일을 열지 못하는 AI 가 대신 본다. 화면은 그리지 않아도 된다(없으면: 영상이 아니거나 옛 앱이 올렸다). */
  scenes?: AttachmentScenes;
}
/** seconds 영상 길이, count 뽑은 장면 수, sheets 장면을 시각과 함께 모아 그린 그림(JPEG). */
export interface AttachmentScenes { seconds: number; count: number; sheets: Attachment[] }
/** 큰 영상 올리기(capabilities.videoUploads, /api/uploads/video): offset 까지 받았다. 다음 조각은 거기서부터 partBytes 까지. */
export interface VideoUploadStatus { id: string; offset: number; size: number; partBytes: number }
export interface Message {
  id: string;
  projectId: string;
  at: string;
  mine: boolean; // 대표가 쓴 말
  memberId: string | null;
  who: string;
  kind: MessageKind;
  title: string;
  body: string; // 마크다운
  /**
   * 0.2.6 Y: 서버가 만든 글(시스템 글 등)의 코드와 값(shared/server-text.ts). body 의 코드이고, 제목은 `<코드>.title` 이 있으면 그것이다.
   * textLang 은 title·body 를 그린 언어(만들 때의 보고 언어). 서버는 다시 그린 문장이 저장된 문장과 같을 때만 싣는다.
   * 새 앱은 화면 언어가 textLang 과 다르면 코드로 다시 그린다. Z 의 reply 와는 다른 칸이다.
   */
  textCode?: string;
  textParams?: Record<string, ServerTextParam>;
  textLang?: TextLang;
  targetMemberId: string | null; // @직원 지정
  targetName: string | null;
  decisionId: string | null;
  fileId: string | null;
  attachments: Attachment[];
  /** 대표 말의 전달 상태: sent 보냄 · queued 대기 · held 보류(사유) · delivered 받음 · failed 실패 */
  delivery: DeliveryStatus | null;
  /** Additive terminal disposition. v1 delivery remains held; native reads this as dismissed. */
  deliveryDisposition?: "dismissed";
  deliveryNote: string | null;
  /** deliveryNote 가 정해진 보류 문장일 때 그 코드(예: held_delivery_unknown). 없으면 옛 서버이거나 코드가 없는 글이다. 앱은 이 코드로 가른다. */
  deliveryCode?: ErrorCode;
  /** Persisted per-message delivery snapshot revision; increases on every setMessageDelivery, including retries. */
  deliveryRevision?: number;
  /**
   * Z(0.2.6): 대표 글(mine)에만, 받은 팀장이 이 글에 어떻게 하고 있는지(답 상태). 서버가 판정한다(server/reply-state.ts).
   * 받을 팀장이 정해지지 않았거나(받는 이 없음·보류만) 전달이 실패로 끝났으면 싣지 않는다. 출시 앱(0.2.5 이하)은 모르는 칸이라 무시한다.
   */
  reply?: MessageReply;
  /** 보고에 연결된 자료 전체. fileId는 첫 자료의 호환 필드다. */
  fileIds?: string[];
  supersedes?: string | null;
  supersededBy?: string | null;
  contextFileId?: string | null;
  /** 이 메시지의 아직 끝나지 않은 전달별 상태. 기존 delivery·deliveryNote는 유지한다. */
  deliveryInfo?: (DeliveryWaitInfo & { deliveryId: string; memberId: string })[];
  /**
   * 0.3.0 비서 모드: 'team' 이면 '팀 소식' 칸의 글이다(PM·팀장의 글, 팀 운영 시스템 글, 비서의 요청 기록, 그리고 대표가 PM·팀장을 골라 보낸
   * 비상구 글). 없으면 대표 대화의 글이다(대표가 비서에게 보낸 글(받는 이 없음·비서), 비서 글, 대표에게 하는 시스템 글, 그리고 모드가 꺼진 프로젝트의
   * 모든 글). 비서의 결재 답(decision_answer)·요청(request)의 근거는 channel 이 없는 대표 글만이다. 있을 때만 싣는다.
   */
  channel?: "team";
  /**
   * 0.3.1(C2): 비서 글이 답한 대표 글(그 턴 봉투의 마지막 대표 글 id). 서버가 잇는다. 비서 글에만, 있을 때만 싣는다.
   * 비서가 턴 끝 글로 답하면(kind '답변', 꼬리표 없음) 그 글에도 싣는다.
   */
  replyTo?: string;
  /** 0.5.1: 이 대표 글이 답장한 글의 요약. 답장한 대표 글에만 있다. 읽을 때마다 원글에서 만든다. 비서 글이 답한 대표 글은 replyTo 다(다른 뜻). */
  quote?: MessageQuote;
  /** 0.3.1(R5): 비서 글의 빠른 답 단추(2~3개, 각 20자 이하). 누르면 그 글이 대표 글로 보내진다. 있을 때만 싣는다. */
  choices?: string[];
  /** 0.3.1(R5): 그 턴에 비서가 결정 기록(rule)을 남겼으면 그 턴 비서 답 글에 싣는다(앱의 '기록함' 칩 → 결정 기록 화면). 있을 때만 싣는다. */
  memory?: MessageMemory;
  /**
   * 0.3.1(C4): 이 비서 글이 전한 요청 끝·막힘 소식의 요청(`rq_…`). 그 소식 한 건을 받은 턴의 비서 글에 서버가 잇는다.
   * 서버는 이것으로 이미 대표에게 전한 소식을 다시 넣지 않는다(겹침 막기). 비서 글에만, 있을 때만 싣는다.
   * request 의 reply 로 남긴 글에는 싣지 않는다(검토 뒤: 덧붙임·취소의 답이 같은 요청의 막힘 소식을 '전함'으로 지웠다). 그 글은 OwnerRequest.replyMessageId 가 가리킨다.
   */
  requestId?: string;
  /** 0.4.0: 예약한 시각에 서버가 넣은 대표 글. 앱이 '예약' 표시를 붙인다. 있을 때만 싣는다. */
  scheduled?: MessageScheduled;
  /** 0.4.0: 그 턴에 비서가 대표에 대한 기억을 적거나 고치거나 지웠다. 비서 글에만, 있을 때만 싣는다. */
  ownerMemory?: MessageOwnerMemory;
  /** 0.4.0: 비서가 지난 기록에서 찾아 이 답의 근거로 쓴 것. 누르면 그 기록을 연다. 비서 글에만, 있을 때만 싣는다. */
  sources?: MessageSource[];
  /** 0.5.0: 비서의 AI 가 바뀐 것을 알리는 글. 대표 글에 대한 답이 아니다. 비서 글에만, 있을 때만 싣는다. */
  secretaryAi?: MessageSecretaryAi;
}
/**
 * 0.5.1: 답장한 원글의 한 줄 요약. preview 는 꾸밈을 뺀 80자까지다. 글 없이 첨부만 있는 글이면 kind 가 첫 첨부의 종류이고, file 이면 preview 가 파일 이름,
 * photo·video 면 빈 글이다(앱이 말을 붙인다). gone 이면 원글이 없다(mine false, kind text, preview 빈 글).
 */
export interface MessageQuote { messageId: string; mine: boolean; kind: "text" | "photo" | "video" | "file"; preview: string; gone: boolean }
/** 0.3.1(R5): 비서 글의 '기록함' 칩. ruleId 는 결정 기록 id(`r_…`), text 는 그 기록 본문. */
export interface MessageMemory { ruleId: string; text: string }

/**
 * 대화 쪽 읽기의 범위. project 는 프로젝트의 모든 글, member 는 그 팀장이 쓰거나 그 팀장에게 쓴 글(총괄 id 면 project 로 바뀐다).
 * 0.3.0 비서 모드: owner 는 대표 대화(channel 없음), team 은 팀 소식(channel 'team'). 모드가 꺼진 프로젝트의 owner 는 project 와 같은 글이다.
 */
export type MessageScope = { kind: "project" } | { kind: "member"; memberId: string } | { kind: "owner" } | { kind: "team" };
export interface MessagePageOptions { scope?: MessageScope; cursor?: string; limit?: number }
/** items는(at BINARY,id BINARY) 오름차순. cursor는 불투명하며 hasOlder=false이면 null. */
export interface MessagePage {
  projectId: string;
  scope: MessageScope;
  items: Message[];
  nextCursor: string | null;
  hasOlder: boolean;
}

/** 자료의 모양. artifact 는 GET /api/files/:id/artifact 의 html 을 격리 칸에 그린다. table·code 는 body 에 원문이 있다(1MB 이하). */
export type FileKind = "document" | "artifact" | "image" | "pdf" | "table" | "code" | "video" | "audio" | "file";
/** metadata (title/path/summary) is reported as title; rank is 1-based, best first. */
export interface FileSearchResult {
  id: string;
  match: "title" | "body";
  excerpt: string;
  rank: number;
}
export interface FileDoc {
  id: string;
  kind: FileKind;
  projectId: string;
  title: string;
  who: string;
  memberId: string | null;
  summary: string;
  body: string; // 마크다운 전문(없을 수 있음)
  path: string | null; // 원본 위치
  attachments: Attachment[];
  createdAt: string;
  order: number;
  /** from-path 게시 응답에서만 있다. 같은 내용의 기존 판을 돌려주었는가. */
  reused?: boolean;
  /** 0.2.7 묶음 4: 이 판이 대신한 앞 판(file 도구 replaces). 있을 때만 싣는다. */
  replaces?: string;
  /** 0.2.7 묶음 4: 이 판을 대신한 새 판. 있으면 이 자료는 옛 판이다(새 앱은 자료 목록에서 감추고 '이전 판'으로 보인다. 출시 앱은 예전처럼 다 보인다). */
  replacedBy?: string;
  /** 0.2.7 묶음 4: 프로젝트 자료 목록에서, 판이 둘 이상인 자료의 최신 판에만 판 수(이 판 포함). 모든 판은 GET /api/files/:id/versions. */
  versions?: number;
}

/** 대기 중인 동안의 연속 대기 시작 시각. runLimit은 run_limit일 때만 있다. */
/** retry_wait: 거절이 이어져 다시 보낼 시각을 기다리는 중. 모르는 값은 앱이 '전달을 기다리는 중'으로 보여 준다. */
export type DeliveryWaitReason = "next_turn" | "run_limit" | "member_busy" | "waking" | "receipt_check" | "approval" | "manual_control" | "runner_off" | "archived" | "api_outage" | "usage_limit" | "retry_wait" | "unknown";
/**
 * 0.5.0: 넓은 까닭 안의 진짜 까닭. login 은 로그인이 필요해 멈춤(waitReason·reason 은 옛 앱이 아는 approval 그대로), provider 는 AI 회사 서버의 장애(api_outage 그대로),
 * model 은 지금 계정이 쓸 수 없는 모델이라 모델을 바꾸기를 기다림(approval 그대로).
 * 모르는 값이면 앱은 waitReason·reason 만 본다.
 */
export type StopCause = "login" | "provider" | "model";
export interface DeliveryWaitInfo {
  /** 0.5.0: waitReason 이 approval·api_outage 일 때 진짜 까닭(알 때만). */
  stopCause?: StopCause;
  waitReason: DeliveryWaitReason;
  waitingSince: string;
  /** 0.3.0: scope "worktree" 면 프로젝트의 작업본 팀장 동시 상한(W15)이다. 작업본 기록이 없는 세션에는 칸이 없다. */
  runLimit?: { used: number; limit: number; scope?: "worktree" };
  /** 0.4.0: 턴이 끝나기를 기다리지 않고 지금 하는 작업 하나가 끝나면 끼워 넣을 글이다(S1). 그럴 때만 싣는다. */
  interject?: true;
}

// ---- Z(0.2.6): 대표 글의 '답 상태'(채팅의 '답 쓰는 중' 표시) ----
/**
 * 대표 글 하나를 받은 팀장(총괄 포함)이 그 글에 어떻게 하고 있는가. 서버 한 곳(server/reply-state.ts)이 전달·펌프 판정·실행 기록·대화로 정한다.
 * 아직 그 팀장에게 넣지 못함: queued 보내는 중 · behind 그 팀장이 이 글과 무관한 앞 일을 마치는 중 · waking 깨우는 중 · checking 넣었는지 확인 중 ·
 * blocked 막힘(승인 창·사용 한도·인터넷·실행 꺼짐·직접 조작·보관, 또는 이 글을 받은 턴이 그런 까닭이나 오류로 멈춤).
 * 넣음: delivered CLI 가 받았고 턴 시작은 아직 · working 이 글을 실은 턴이 시작됨(답은 아직).
 * 끝: replied 이 글을 받은 뒤 그 팀장이 대화에 글을 썼다(질문 카드·다른 팀장에게 맡김 포함) · no_reply 그 턴이 끝났는데 답이 없다 ·
 * stopped 그 턴이 오류나 세션 종료로 끊겼고 답이 없다.
 */
export type ReplyState = "queued" | "behind" | "waking" | "checking" | "blocked" | "delivered" | "working" | "replied" | "no_reply" | "stopped";
export const REPLY_STATES = ["queued", "behind", "waking", "checking", "blocked", "delivered", "working", "replied", "no_reply", "stopped"] as const satisfies readonly ReplyState[];
/** 기다리거나 막힌 까닭: 아직 넣지 못한 글은 그 전달의 waitReason 그대로, 턴 도중에 막혔으면 approval·usage_limit·api_outage, 오류로 멈췄으면 error. */
export type ReplyReason = DeliveryWaitReason | "error";
export interface MessageReply {
  state: ReplyState;
  /** 이 글을 받는(받은) 팀장. */
  memberId: string;
  /** 이 상태의 기준 시각(ISO). 넣기 전은 보낸 시각, working 은 턴 시작, blocked 는 마지막 진전, 끝난 상태는 답·턴 끝 시각. */
  since: string;
  /** queued·behind·waking·checking·blocked 일 때만. */
  reason?: ReplyReason;
  /** 0.5.0: reason 이 approval·api_outage 일 때 진짜 까닭(알 때만). */
  stopCause?: StopCause;
  // 0.3.1(R1): 아래 칸은 받는 이가 비서(kind secretary)일 때만 싣는다. 모드가 꺼진 글의 reply 는 0.3.0 과 같다. 앱은 셈하지 않고 그린다.
  /** 이 글을 실은 턴이 시작한 때(서버 시각). working 의 since 와 같고, replied·no_reply 뒤에도 남는다('읽음 14:02'). */
  readAt?: string;
  /** replied 의 답 글 id. 맡김(request 만 하고 끝냄)으로 답함이면 없다. */
  replyId?: string;
  /** working 일 때 비서가 지금 하는 일(SecretaryDoing). 턴 끝 사건에서 지운다. */
  doing?: SecretaryDoing;
  /** working 인데 45초 넘게 도구 호출도 글도 없다(앱은 '오래 걸리고 있어요' + 멈추기). */
  slow?: boolean;
}
/**
 * 0.3.1(R1): 비서가 턴 안에서 하는 일. thinking 모델이 생각하는 중(agy PreInvocation 훅·Claude 턴 시작·도구 훅) · checking 진행판·요청 보기(board·requests) ·
 * handing PM 에게 넘기기(request) · deciding 결재에 답하기(decision_answer) · recording 결정 적기(rule). 모르는 값은 앱이 '읽는 중'으로 본다.
 */
export type SecretaryDoing = "thinking" | "checking" | "handing" | "deciding" | "recording";

/**
 * 0.3.0 비서 모드: request 는 비서가 request 도구로 PM 에게 넘긴 대표 요청, news 는 서버가 비서에게 보내는 소식 묶음([소식] n건).
 */
export type DeliveryKind = "user_message" | "answer" | "todo_done" | "instruction" | "report" | "system" | "compact" | "request" | "news";
export type DeliveryStatus = "queued" | "held" | "delivering" | "delivered" | "failed";
export interface Delivery {
  id: string;
  projectId: string;
  memberId: string;
  kind: DeliveryKind;
  text: string; // 서버가 접두어까지 붙인 최종 글
  wake: boolean; // false 면 다음 깨움에 묶어서만 전달
  urgent: boolean; // 급한 글. core 는 도는 턴에 끼워 넣지 못해 턴이 끝난 뒤 묶음으로 나간다
  status: DeliveryStatus;
  holdReason: string | null; // blocked · input_busy · asleep · offline · backend_down · runner_disabled · archived
  refType: "message" | "decision" | "todo" | null;
  refId: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
  /** 실제 재시도 큐의 예약 시각. 미지원/예약 없음은 누락 또는 null. */
  nextAttemptAt?: string | null;
}

export type EvidenceVerdict = "present" | "absent" | "unknown";
/** 공개 증거 요약. 원시 화면/프롬프트/로그 경로/lease ID는 포함하지 않는다. */
export interface DeliveryEvidence {
  /** gemini_log: Antigravity CLI 의 훅 기록(PreInvocation)에서 읽은 근거. 앱은 이 칸을 글로 풀고 모르는 값은 '전달 근거'로 보인다(0.2.2 부터). */
  source: "claude_log" | "codex_log" | "gemini_log" | "core_screen" | "herdr_screen" | "transport";
  verdict: EvidenceVerdict;
  location: "received_input" | "composer" | "history" | "none";
  code: string;
  complete: boolean;
  checkedAt: string;
}
export type DeliveryFinding = "received" | "not_received" | "draft_only" | "wait" | "unknown";
export type DeliveryRecoveryPhase = "none" | "checking" | "waiting" | "retry_wait" | "needs_owner" | "resolved" | "stopped";
export type UnassignedRecoveryAction = "send_to_conductor" | "dismiss";
export type DeliveryRecoveryAction = "recheck" | "retry_with_risk" | "stop_retry" | UnassignedRecoveryAction;
export interface MemberDeliverySummary {
  memberId: string;
  /** undelivered/unknown/delivering은 배타적. 나머지는 보조 집합이므로 더하지 않는다. */
  undeliveredCount: number;
  unknownCount: number;
  deliveringCount: number;
  checkingCount: number;
  needsOwnerCount: number;
  waitingBehindCount: number;
  oldestAt: string | null;
  reasons: { code: string; count: number; note: string }[];
  waitReason?: DeliveryWaitReason | null;
  waitingSince?: string | null;
  runLimit?: { used: number; limit: number; scope?: "worktree" };
  waitReasons?: (DeliveryWaitInfo & { count: number })[];
}
export interface MissingReportNotice {
  kind: "missing_report";
  runId: string;
  memberId: string;
  messageId: string;
  createdAt: string;
  title: "결과 보고 누락";
}
export interface DeliveryNotices {
  version: 2;
  /** 보고 보완 뒤에도 결과가 없는 실행. 원래 업무의 재실행을 뜻하지 않는다. */
  reportNotices?: MissingReportNotice[];
  /** state.members와 같은 순서, 0건도 포함. 최근 메시지가 아닌 전체 DB 집계. */
  members: MemberDeliverySummary[];
  unassignedItems?: DeliveryNoticeItem[];
  unassigned: { undeliveredCount: number; unknownCount: number; needsOwnerCount: number };
}
export interface DeliveryNoticeItem extends Partial<DeliveryWaitInfo> {
  id: string;
  deliveryId: string | null;
  messageId: string | null;
  memberId: string;
  projectId: string;
  kind: DeliveryKind;
  status: DeliveryStatus;
  phase: Exclude<DeliveryRecoveryPhase, "resolved" | "stopped">;
  holdReason: string | null;
  reason: string | null;
  note: string;
  /** 실제 recovery는 양의 안전 정수, 가상 message:<id> 항목은 0. */
  version: number;
  createdAt: string;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  autoAttempts: number;
  evidence: DeliveryEvidence[];
  recommendation: { code: string; text: string } | null;
  allowedActions: DeliveryRecoveryAction[];
  ref: { type: "message" | "decision" | "todo"; id: string } | null;
  preview: string;
}
export interface DeliveryNoticePage {
  memberId: string;
  summary: MemberDeliverySummary;
  items: DeliveryNoticeItem[];
  nextBefore: string | null;
}
export interface DeliveryNoticePageOptions { limit?: number; before?: string }
/** retry만 중복 위험 동의를 요구한다. 나머지 action에는 해당 키를 보내지 않는다. */
export type DeliveryRecoveryRequest = { operationId: string; expectedVersion: number } & (
  | { action: "retry_with_risk"; acceptDuplicateRisk: true }
  | { action: "recheck" | "stop_retry"; acceptDuplicateRisk?: never }
);
export interface UnassignedRecoveryRequest {
  operationId: string;
  /** Virtual legacy items use version 0. */
  expectedVersion: number;
  action: UnassignedRecoveryAction;
}
export interface UnassignedRecoveryResult {
  operationId: string;
  messageId: string;
  deliveryId: string | null;
  outcome: "send_scheduled" | "dismissed";
  committedVersion: number;
}
export interface DeliveryRecoveryResult {
  operationId: string;
  deliveryId: string;
  outcome: "check_scheduled" | "retry_scheduled" | "stopped";
  committedVersion: number;
}

export type ActivityKind = "text" | "tool" | "tool_result" | "turn_start" | "turn_end" | "compact" | "error" | "system";
export interface Activity {
  id: number; memberId: string; at: string; kind: ActivityKind; text: string;
  /** 0.2.6 Y: 서버가 만든 줄의 코드·값·그린 언어(Message 와 같은 규칙). 터미널·CLI 에서 온 줄에는 없다. */
  textCode?: string; textParams?: Record<string, ServerTextParam>; textLang?: TextLang;
}

/**
 * 실행기가 확인한 CLI 승인·설정 창. 선택지는 화면 원문 순서 그대로다.
 * fingerprint 는 창 근거의 해시다(core 폴더 신뢰: 경로·선택 위치를 포함한 평문 화면).
 * 누를 때 다시 읽어 같을 때만 누른다. 설정 창에는 앱의 사실 설명을 붙일 수 있다.
 */
export interface ApprovalOption { n: number; label: string; /** 거절(No) 선택지 */ reject: boolean }
export interface ApprovalPrompt {
  /** 예: "Bash command", "Create file". 창 윗부분이 화면 밖이면 빈 글 */
  title: string;
  /** 설명·명령·미리보기. 줄바꿈 포함 */
  body: string;
  /** 예: "Do you want to proceed?" */
  question: string;
  options: ApprovalOption[];
  fingerprint: string;
}
export interface AnswerApprovalReq { fingerprint: string; option: number; /** 거절할 때 직원에게 전할 말 */ note?: string }

/** 전체 설정 하나가 전부다. 프로젝트마다 따로 두지 않는다. */
export interface Settings {
  /** PUT response only: inherited efforts cleared by a rank model change. */
  resetEfforts?: (`${RanksKey}.${Rank}.effort`)[];
  /** null 이면 아직 첫 실행 선택 전 */
  backend: Backend | null;
  permissionMode: PermissionMode;
  ranks: Ranks;
  codexRanks: Ranks;
  /** Gemini(Antigravity CLI)의 직급표. 기본은 전부 null(= CLI 기본 모델). 이 칸을 모르는 출시 앱은 무시한다. */
  geminiRanks: Ranks;
  maxConcurrentTurns: number;
  /**
   * 0.2.13: 모델 전체 창 대비 %(1M 창에서 40 = 40만 토큰). 이 크기를 넘은 팀장은 하던 일이 끝나 쉬는 때에 압축한다(일 도중에 끊지 않는다).
   * 한 일이 길어 기준보다 10만 토큰 더 커지면 그때는 CLI 가 스스로 압축한다(Claude 의 자동 압축 크기를 서버가 정해 준다). 기본 40.
   * 0.2.12 까지는 CLI 가 보여 준 % 였고 기본 70 이었다(Claude 2.1.341 부터는 그 % 가 계정이 정한 자동 압축 크기 대비라 팀장마다 기준이 달랐다).
   */
  compactAtPct: number;
  /**
   * 문맥 창 크기(토큰)를 모를 때 쓰는 값. 기본 1000000. 상태줄이 잘려 % 가 안 보이고 아직 그 직원의 창 크기를 배우지 못했을 때
   * 토큰 수를 이것으로 나눠 문맥 %(와 자동 압축)를 정한다. 실측값·저장값·상태줄 추정·모델별 표가 이보다 먼저다.
   */
  contextWindowDefault: number;
  /** 모델 id → 문맥 창 크기(토큰). 기본 표와 병합하며 세션 실측값이 항상 우선한다. */
  contextWindows: Record<string, number>;
  maxAwakeWorkers: number; // 기본 8
  /** 결재·할 일이 올라오면 서버 컴퓨터(맥)에 알림을 띄운다. */
  notifyMac: boolean;
  macScriptNotifications?: boolean; // 기본 true; notifyMac 동의와 별개인 서버 알림 경로 스위치
  /** 총괄에게 판 정리(결재·내 할 일·진행판·지금 상황)를 맡기는 간격(시간). 0 이면 끈다. 기본 6. */
  boardTidyHours: number;
  /** 0.3.5: 이만큼(시간) 쉰 팀장을 스스로 재운다. 0 이면 끈다. 기본 24. */
  idleSleepHours: number;
  /**
   * 대표가 권한 방식(묻지 않고 실행 등)을 확인했는가. 새로 만든 빈 DB 는 false, 이미 쓰던 DB 는 true 로 시작한다.
   * true 로만 바꿀 수 있다. 없으면 구형 서버이며 앱은 true 로 읽는다.
   */
  permissionAcknowledged?: boolean;
  /**
   * B1: 총괄·팀장이 대표에게 쓰는 글(보고·결재 카드·할 일)의 언어. 없으면 ko 로 읽는다(구형 서버·구형 DB).
   * en 이면 역할 지침 끝에 영어로 쓰라는 줄이 붙는다. [대표]·[총괄] 같은 서버 머리말은 바뀌지 않는다.
   */
  reportLanguage?: ReportLanguage;
  /**
   * 0.2.11: AI 도구(CLI) 새 판 알림(설정 › 알림). 끄면 새 판의 iPhone 푸시·Mac 알림·앱 위쪽 띠를 내지 않는다(점검표의 '새 판 X'·업데이트 단추는 그대로).
   * 기본 켬. 늘 내려 보내 앱이 '이 서버는 이 칸을 안다'고 알게 한다(없으면 옛 서버: 앱은 칸을 그리지 않는다).
   */
  notifyCliUpdates?: boolean;
  /**
   * 0.3.5: 자동 검사 스위치(비서 모드인 프로젝트에서만 돈다). items 는 시킨 일의 항목, text 는 대표 글 그대로(글자 비교). 기본 둘 다 watch.
   * items 가 off 면 text 도 off 로 본다. 0.4.0 앱부터 설정 › 일반에서 고른다. 없으면 옛 서버다.
   */
  checks?: CheckSettings;
  /**
   * 0.4.0: 비서가 대표를 부르는 이름. 바꾼 서버에만 있다(없으면 '대표님'). PUT /api/settings 에 빈 글자를 보내면 처음 값으로 돌아간다.
   * 규칙은 server/owner-address.ts(12자, 이름에 쓰는 글자).
   */
  ownerAddress?: string;
  /** 0.4.0: 비서가 대표에 대해 기억하는가. 끈 서버에만 있다(없으면 켜짐). PUT /api/settings 에 true 를 보내면 칸이 없어진다. */
  ownerMemory?: false;
  /** 0.5.0: 비서 AI 자동 전환. 이 칸을 아는 서버는 늘 싣는다(없으면 옛 서버). */
  secretaryAutoSwitch?: SecretaryAutoSwitch;
  /** 0.5.0: Wi-Fi 연결이 나쁠 때 서버가 Wi-Fi 를 껐다 켠다(server/network-guard.ts). 기본 켬. 이 칸을 아는 서버는 늘 싣는다(없으면 옛 서버). */
  wifiReconnect?: boolean;
  /** 0.5.0: 웹 일에 쓸 브라우저(모든 프로젝트 공통). 고른 서버에만 있다(없으면 IAMCEO 브라우저). own 을 보내면 처음 값으로 돌아간다. */
  webBrowser?: WebBrowserChoice;
}

/** 0.5.0: 비서가 쓰는 AI 의 사용 한도가 차면 다른 AI 로 답하고, 풀리면 돌아온다. */
export interface SecretaryAutoSwitch {
  /** null 은 고른 적 없음(처음 한도가 찼을 때 비서가 묻는다). */
  on: boolean | null;
  /** 대표가 허락한 AI. 이 밖의 AI 로는 바꾸지 않는다. on 이 true 가 아니면 비어 있다. */
  ais: CliProvider[];
}

/**
 * 0.5.0: 비서가 사용 한도에 걸려 있거나 다른 AI 를 빌려 쓰는 동안의 상태. 자동 전환을 꺼 두었어도 한도에 걸린 동안에는 싣는다. 없으면 평소다.
 * from 은 대표가 비서에게 정해 둔 AI, to 는 한도 때문에 잠시 쓰는 AI 다.
 */
export interface SecretaryAiSwitch {
  state: "asking" | "switched" | "returning" | "waiting";
  /** 한 번의 한도. 뜻은 보지 않고 누를 때 그대로 싣는다. */
  episode: string;
  from: CliProvider;
  /** switched·returning 이면 늘 있다. */
  to: CliProvider | null;
  window: "five_hour" | "weekly" | "other";
  /** from 의 한도가 풀리는 때. 모르면 null. */
  resetsAt: string | null;
  /** 이 상태가 된 때. */
  since: string;
  /** 버튼을 붙일 비서 글. */
  messageId: string | null;
  /** asking: 고를 수 있는 AI(차례대로). */
  choices?: CliProvider[];
  /** asking·waiting: 사용 한도 카드가 이 프로젝트에 있을 때만. */
  decisionId?: string;
  /** returning 의 까닭. */
  cause?: "reset" | "owner" | "off";
  /** waiting 의 까닭. 앱은 이것으로 화면을 가르지 않는다. 없으면 비서 터미널의 창이나 쓰던 글 때문에 못 옮긴 것이다. five_hour 는 0.5.0 만 썼다. */
  why?: "soon" | "five_hour" | "all_limited" | "unavailable" | "drained" | "declined" | "off" | "no_other";
}
/** 0.5.0: POST /api/projects/:id/secretary/ai-switch. cli 는 use 에만 있다. */
export interface SecretaryAiSwitchReq { episode: string; action: "return" | "keep" | "use" | "wait"; cli?: CliProvider }
export interface SecretaryAiSwitchResult { project: Project }
/** 0.5.0: 비서의 AI 가 바뀐 것을 알리는 비서 글에만 붙는다. alert 는 이 글로 기기에 알릴지(ring 소리, quiet 소리 없이, none 알리지 않음). */
export interface MessageSecretaryAi {
  event: "switched" | "returned" | "ask" | "stuck" | "note";
  episode: string;
  from: CliProvider;
  to: CliProvider | null;
  alert: "ring" | "quiet" | "none";
}

/** 0.3.5: off 0.3.4 와 같다 · watch 적기만 하고 돌려보내지 않는다(앱·비서에게 보이지 않는다) · on 돌려보내고 앱과 비서 소식에 보인다. */
export type CheckMode = "off" | "watch" | "on";
export const CHECK_MODES = ["off", "watch", "on"] as const satisfies readonly CheckMode[];
export interface CheckSettings { items: CheckMode; text: CheckMode }
/** 저장된 값이 없을 때. 새로 설치한 곳도 처음에는 막지 않고 적기만 한다. */
export const DEFAULT_CHECKS: Readonly<CheckSettings> = { items: "watch", text: "watch" };

/** B1: 대표에게 쓰는 글의 언어. */
export type ReportLanguage = "ko" | "en";
export const REPORT_LANGUAGES = ["ko", "en"] as const satisfies readonly ReportLanguage[];

/** 실행 엔진(herdr-core) 상태. ok 가 아니면 앱이 안내 한 줄을 보인다. */
export interface EngineStatus {
  state: "ok" | "unresponsive" | "version_mismatch";
  /** 떠 있는 엔진이 알려 준 버전. 응답이 없으면 생략한다. */
  version?: string;
  /** 이 서버가 고정해 둔 버전(vendor/herdr-core/release-lock.json). */
  expectedVersion?: string;
}

/**
 * 이 Mac 의 Tailscale 상태. 서버가 Tailscale 주소를 스스로 찾는 설치이고 전에 그 주소를 연 적이 있을 때만 싣는다.
 * off: 확인된 Tailscale 주소가 60초 넘게 잡히지 않는다(iPhone 에서 닿지 못한다). Mac 앱이 안내 한 줄을 보인다.
 */
export interface TailnetStatus {
  state: "ok" | "off";
  /** 이 설치가 마지막으로 연 Tailscale 주소. */
  lastAddress?: string;
  /** off 일 때, 주소가 잡히지 않기 시작한 시각(ISO). 같은 꺼짐을 가리는 값이기도 하다. */
  since?: string;
  /** off 를 판정하면서 서버가 Mac 알림을 이미 띄웠다. 이때 Mac 앱은 자기 알림을 또 띄우지 않는다. */
  macNotified?: boolean;
}

// ---- HTTPS 연결(N, C8) ----
/** 켤 수 없거나 확인하지 못한 까닭. 이름과 문장은 shared/error-codes.ts 의 N 덩어리에 있다. */
export type TailnetHttpsProblemCode =
  | "tailscale_cli_missing" | "tailscale_not_running" | "tailscale_too_old"
  | "tailnet_https_disabled" | "tailnet_https_port_taken" | "tailnet_https_no_loopback" | "tailnet_https_cert_failed"
  | "tailnet_https_failed" | "tailnet_https_off_failed" | "tailnet_https_port_changed" | "tailnet_https_removed" | "tailnet_https_funnel";
export interface TailnetHttpsProblem {
  code: TailnetHttpsProblemCode;
  message: string;
  /** 대표가 열어 고칠 곳(Tailscale 관리 화면의 DNS 설정). */
  link?: string;
}
/**
 * GET·POST /api/tailnet/https 의 답(새 경로. 옛 서버는 404). 대표가 설정에서 켤 때만 서버가 `tailscale serve` 로
 * 이 Mac 의 서버를 tailnet 안의 https://<기기>.<tailnet>.ts.net 에 낸다. on 이면 연결 QR 주소의 맨 앞에 그 주소를 싣는다.
 * off: 꺼짐. on: 이 서버를 가리키는 HTTPS 설정이 있고 인증서를 쓸 수 있다.
 * pending: 켜고 끄는 중이거나, 켠 기록은 있지만 지금 확인되지 않는다(그동안 QR 에는 싣지 않는다).
 */
export interface TailnetHttpsStatus {
  state: "off" | "on" | "pending";
  url?: string;
  problem?: TailnetHttpsProblem;
  checkedAt: string;
}

/** providers.gemini 는 Antigravity CLI(agy)가 깔려 있을 때만 싣는다. 없으면 미설치다(agy 가 없는 Mac 에서는 이미 나간 앱이 받는 응답이 그대로다). */
export interface RuntimeInfo { backend: "core"; core: { installed: boolean; available: boolean; version: string | null; detail: string | null }; providers: Record<"claude" | "codex", ProviderRuntimeInfo> & Partial<Record<"gemini", ProviderRuntimeInfo>>;
  /** 0.5.0: AI 를 고르지 않으면 본사 AI·PM 이 시작할 AI(server/ai-pick.ts). 깔린 것이 하나도 없으면 null: 이때 프로젝트를 만들며 chiefCli 를 빼면 나중에 설치한 AI 로 시작한다. */
  leadCli?: CliProvider | null }
/**
 * login(0.4.0): 이 Mac 에 그 CLI 의 로그인 기록이 있는가. 확실할 때만 yes·no 이고, 없으면 옛 서버다. Gemini 는 남는 기록이 없어 늘 unknown 이다.
 * ready(0.4.0): 계정을 실제로 읽어 본 마지막 답(지금 쓸 수 있는가). 아직 읽지 않았으면 없다. 새 프로젝트 창의 비서 AI 처음 값과 안내 카드가 본다.
 */
export interface ProviderRuntimeInfo { installed: boolean; login?: "yes" | "no" | "unknown"; ready?: SecretaryAiState }

/** 옛 herdr 실행기의 상태 칸. 서버는 herdr 를 보지 않는다: 출시된 앱(0.2.2)이 풀어 읽는 칸이라 '쓰지 않음' 고정값으로만 내려간다. */
export interface HerdrInfo { installed: boolean; running: boolean; version: string | null; protocol: number | null; compatible: boolean; warning: string | null }

export interface Bootstrap {
  apiOutage?: ApiOutageState | null;
  version: string;
  runtime?: RuntimeInfo;
  settings: Settings;
  projects: ProjectSummary[];
  herdr: HerdrInfo;
  home: string;
  /** 서버가 실제로 듣고 있는 주소들. 다른 기기에서 들어올 주소를 안내한다. */
  urls: string[];
  /** 서버 컴퓨터의 터미널에서 이 CLI 를 부르는 명령. 설치돼 있으면 iamceo, 아니면 실행 파일 전체 경로. */
  cli: string;
  /** 직급 값 대신 자기 값을 쓰는 직원 수. 직급 값을 바꿔도 이들에게는 먹지 않는다. */
  rankOverrides: Record<Exclude<Rank, "staff">, number>;
  /** 없으면 구형 서버이거나 이 실행 방식에 엔진이 없다. */
  engine?: EngineStatus;
  /** 없으면 구형 서버이거나, Tailscale 주소를 연 적이 없는(또는 주소를 직접 정한) 설치다. */
  tailnet?: TailnetStatus;
  /** D9: 이 Mac 의 Claude Code·Codex 버전과 견본 확인 여부. 아직 읽지 못했으면 없다.
   * 이름이 cli 가 아닌 것은 위의 cli(문자열)를 출시된 앱이 문자열로 풀기 때문이다. */
  cliVersions?: CliVersionInfo[];
  /**
   * 0.2.11: 설치된 CLI 마다 지금 판·최신 판·업데이트 진행(server/cli-update.ts). 서버가 아직 아무것도 모르면 없다.
   * 진행이 바뀌면 서버가 projects 사건으로 스냅샷을 다시 읽게 한다(새 실시간 사건 종류를 만들지 않는다).
   */
  cliUpdates?: CliUpdateInfo[];
  /** D5: 이 서버의 버전과 API 단계. 버전 머리글(APP_HEADERS)을 보낸 앱에만 싣는다. 머리글이 없는 출시 앱(0.2.2·0.2.3)에는 없다. */
  server?: ServerVersionInfo;
  /** D5: 앱과 서버가 실제로 맞지 않을 때만 싣는다(업데이트 피로를 막는다). 버전 머리글이 없으면 싣지 않는다. */
  compat?: CompatNotice;
  /** 0.4.0: '이제 비서에게 말하면 돼요' 안내 카드를 보일 서버. 볼 것이 있을 때만 싣는다. 닫으면(POST /api/secretary-intro/seen) 모든 기기에서 사라진다. */
  secretaryIntro?: true;
  /** 0.4.0: 안내 카드에 '직접 고친 총괄 규칙(conductor.md)은 PM 에게 옮겨지지 않았다'는 줄을 더할 서버. secretaryIntro 와 함께만 싣는다. */
  secretaryIntroLeadRules?: true;
}

/** D9: 서버가 읽은 CLI 하나의 버전. known 은 그 버전의 화면·기록 견본이 tests/fixtures/cli 에 있어 시험을 거쳤다는 뜻이다. */
export interface CliVersionInfo { provider: CliProvider; installed: boolean; version: string | null; known: boolean; firstSeenAt?: string }

export interface ProjectState {
  project: Project;
  members: Member[];
  decisions: Decision[]; // 열린 것 + 최근 처리 50. 더 오래된 처리 건은 GET /api/projects/:id/decisions?status=done&before=&limit=
  doneDecisionCount: number; // 처리된 결재 전체 수
  todos: Todo[];
  work: WorkItem[];
  messages: Message[]; // 최근 200, 오래된 → 최신
  files: FileDoc[];
  deliveryNotices?: DeliveryNotices;
  /** 0.2.10: 창 묶음(`window=1`)을 요청했을 때만 싣는다. 있으면 todos·work·files 가 아래 규칙으로 줄어 있다. */
  window?: ProjectStateWindow;
}

/**
 * 0.2.10 창 묶음(`GET /api/sync?…&window=1`, `GET /api/projects/:id/state?window=1`). 새 앱만 보낸다(`capabilities.windowedState`).
 * - todos: 안 끝난 것 전부 + 끝난 것 가운데 최근 끝낸 순서로 50개(24시간 안에 끝낸 것이 더 많으면 그것 전부). 순서는 예전과 같다(만든 순).
 * - work: 끝나지 않은 칸 전부 + 완료 칸은 할 일과 같은 규칙. 순서는 예전과 같다(sort_order).
 * - files: 새 판이 같은 프로젝트에 있는 옛 판(replacedBy)을 뺀다. 옛 판은 `GET /api/files/:id/versions` 와 `GET /api/files/:id` 로 연다.
 * 더 오래 끝난 것은 `GET /api/projects/:id/todos/done`·`/work/done` 에 아래 cursor 를 넘겨 받는다.
 */
export interface ProjectStateWindow {
  /** 끝난 할 일 전체 수(창 밖 포함). */
  doneTodos: number;
  /** 완료 칸 업무 전체 수(창 밖 포함). */
  doneWork: number;
  /** 창에서 뺀 옛 판 자료 수. */
  olderFileVersions: number;
  /** 창 밖에 끝난 할 일이 더 있으면 그 다음 쪽 위치, 없으면 null. */
  todosCursor: string | null;
  /** 창 밖에 완료 업무가 더 있으면 그 다음 쪽 위치, 없으면 null. */
  workCursor: string | null;
}

/** 0.2.10: 끝난 할 일·업무를 최근 끝낸 순서로 이어 받는 쪽(`GET /api/projects/:id/todos/done`·`/work/done`). */
export interface DonePage<T> { items: T[]; nextCursor: string | null }
/**
 * 끝난 할 일 쪽(`GET /api/projects/:id/todos/done`). revisions 는 실린 할 일마다 같은 행에서 함께 읽은 쓰기 판 번호다
 * (`SyncRevisions.todos` 와 같은 값). 앱은 이 값이 지금 판 번호와 같을 때만 창 밖 할 일의 체크를 풀게 한다.
 */
export interface DoneTodosPage extends DonePage<Todo> { revisions: Record<string, import("./operations.ts").Revision> }

/** 보관함 GET 전용 DTO. 늦은 manual 기록이 가능하므로 불변 DB snapshot은 아니다. */
export interface ArchiveProjectState extends ProjectState { project: Project & { archived: true } }
/** B 묶음: DELETE /api/projects/:id 의 답. 보관한 프로젝트만 지운다(아니면 409 project_not_archived). */
/** 0.3.0: 프로젝트 삭제 때 정리한 작업본(ProjectDeleteResult.worktrees). */
export interface ProjectDeleteWorktrees { removed: number; left: number; note?: string }
export interface ProjectDeleteResult {
  id: string; deleted: true; removedAttachments: number;
  /**
   * 0.3.0: 작업본 기록이 있던 프로젝트만. 안전해 지운 작업본 수와, 지우지 않고 잠금만 풀어 보통 git 작업본으로 남긴 경로 수.
   * note 는 남긴 것이 있을 때만: 보고 언어로 그린 안내(server-text worktree.delete_left).
   */
  worktrees?: ProjectDeleteWorktrees;
}
/** 일반 page와 같은 strict query 4개/정렬. 없는/활성 프로젝트는 404. */
export type ArchiveMessagePage = MessagePage;

export interface SyncCursor { epoch: string; seq: number }
export interface SyncSnapshot {
  apiOutage?: ApiOutageState | null;
  protocol: 2;
  cursor: SyncCursor;
  requestedProjectId: string | null;
  projectStatus: "none" | "ok" | "not_found" | "archived";
  bootstrap: Omit<Bootstrap, "runtime">;
  state: ProjectState | null;
  /** state/cursor와 같은 동기 읽기 경계. 선택 프로젝트가 없으면 members/todos는 빈 map. */
  revisions: import("./operations.ts").SyncRevisions;
  /**
   * 0.3.5: 머리글 `X-IAMCEO-Sync-Parts` 를 보낸 앱에만 싣는다. marks 는 칸마다 보내는 JSON 글자의 지문, same 은 앱이 가진 것과 같아
   * 뺀 칸이다(그 칸은 이 답에 없다). 칸 이름은 `bootstrap`·`revisions`·`state.<칸>`.
   */
  parts?: { marks: Record<string, string>; same: string[] };
}

/** WebSocket 서버→화면. 화면은 받으면 해당 조각만 고치거나 state 를 다시 받는다. */
export type WsEvent =
  | { type: "hello"; seq: number }
  /** 소켓이 살아 있다는 신호. 화면은 한동안 아무것도 안 오면 소켓을 새로 잇는다. */
  | { type: "ping" }
  | { type: "projects"; projects: ProjectSummary[] }
  | { type: "project"; project: Project }
  | { type: "member"; member: Member }
  | { type: "member_removed"; projectId: string; memberId: string }
  | { type: "decision"; decision: Decision }
  | { type: "todo"; todo: Todo }
  /** 0.2.10: 창 묶음 소켓(`/ws?v=2&lite=1&window=1`)은 work 를 창 묶음 규칙으로 줄여 싣고 완료 칸 전체 수 doneWork 를 더한다. 다른 소켓은 예전처럼 전체 목록이다. */
  | { type: "work"; projectId: string; work: WorkItem[]; doneWork?: number }
  | { type: "message"; message: Message }
  | { type: "file"; file: FileDoc }
  | { type: "activity"; projectId: string; activity: Activity }
  | { type: "settings"; settings: Settings }
  /** 서버는 더 내지 않는다. 출시된 앱(0.2.2)이 풀 줄 아는 종류라 목록에만 남긴다. */
  | { type: "herdr"; herdr: HerdrInfo };

export type WsChangeEvent = Exclude<WsEvent, { type: "hello" } | { type: "ping" }>;
/** 별도 v2 wire. 기존 WsEvent를 수정하거나 v1 객체에 cursor를 덧붙이지 않는다. */
export type RealtimeEvent =
  | ({ type: "hello"; protocol: 2; heartbeatMs: 15000; staleAfterMs: 45000 } & SyncCursor)
  | ({ type: "ping" } & SyncCursor)
  | (WsChangeEvent & SyncCursor);

// ---- REST 요청 ----
export interface CreateProjectReq {
  name: string; cwd: string; goal?: string; startConductor?: boolean; chiefCli?: CliProvider;
  /** 대표가 이 폴더를 신뢰한다고 답했다. 이 프로젝트 폴더에서 뜬 '폴더 신뢰' 창을 정확히 알아봤을 때만 서버가 '신뢰'를 고른다. */
  trustFolder?: boolean;
  /** 0.4.0: 비서가 쓸 AI. 능력 값 secretaryAlways 가 참인 서버만 받는다. 없으면 총괄의 AI(chiefCli)로 시작한다. */
  secretaryCli?: CliProvider;
}
export interface CreateMemberReq { name: string; role?: string; cli?: CliProvider; modelOverride?: string | null }
export interface PatchProjectReq { name?: string; cwd?: string; runnerEnabled?: boolean; now?: string; archived?: boolean }
/** PUT /api/settings. ranks·codexRanks·geminiRanks 는 고친 칸만 보내도 된다(나머지 유지). */
export type SettingsPatch = Partial<Omit<Settings, RanksKey | "resetEfforts" | "checks" | "ownerMemory" | "secretaryAutoSwitch">> & {
  /** 0.5.0: ais 를 보내지 않으면 서버가 지금 로그인된 AI 로 채운다. on 이 null 이면 바꾸지 않는다. */
  secretaryAutoSwitch?: { on: boolean | null; ais?: CliProvider[] };
  /** 0.4.0: false 면 끄고, true 면 처음 값(켜짐)으로 되돌린다. */
  ownerMemory?: boolean;
  /** 0.3.5: 고친 칸만 보내도 된다(나머지 유지). */
  checks?: Partial<CheckSettings>;
  ranks?: Partial<Record<Rank, Partial<RankConfig>>>;
  codexRanks?: Partial<Record<Rank, Partial<RankConfig>>>;
  geminiRanks?: Partial<Record<Rank, Partial<RankConfig>>>;
};
/** PATCH /api/members/:id. null 이면 직급 기본으로 돌아간다. */
export interface PatchMemberReq { cli?: CliProvider; modelOverride?: string | null; effortOverride?: Effort | null }
export interface SendMessageReq { id?: string; text: string; targetMemberId?: string | null; attachmentIds?: string[]; contextFileId?: string | null;
  /** 0.5.1(capabilities.messageReplies): 답장한 글의 id. 같은 프로젝트의 대표 대화에 있는 대표 글이나 비서 글이어야 한다. 아니면 400 reply_unavailable 이고 글을 만들지 않는다. */
  replyToMessageId?: string | null }
/**
 * memberIds: 사용 한도 카드의 `model:<값>` 답에만 앱이 싣는다. 앱이 본 카드의 팀장(usageLimit.memberIds)이다. 지금 카드의 팀장과 다르면 409
 * (카드의 판은 푸시 알림에 묶여 팀장이 붙어도 오르지 않는다). 옛 앱은 보내지 않는다.
 */
export interface AnswerReq { expectedVersion?: string; choice?: string | null; note?: string | null; batch?: boolean; memberIds?: string[];
  /** 0.2.7 묶음 4: 결재 답에 붙인 첨부(POST /api/uploads 의 id, 할 일 완료의 fileIds 와 같은 한도). 없으면 지금처럼. */
  fileIds?: string[];
  /** 0.3.5: 목록 결재의 항목별 답(items 가 있는 카드만). 일부만 실어도 된다. 카드 전체의 choice·note·fileIds 와 함께 쓰지 않는다. */
  items?: DecisionItemReply[] }
/** POST /api/projects/:id/tidy. already: 이미 판 정리 지시가 기다리거나 도는 중이라 새로 넣지 않았다. */
export interface TidyResult { already: boolean }

// ---- 0.2.13: 대표 상시 규칙을 앱에서 보고 빼기 — GET·DELETE /api/projects/:id/rules(새 경로, 옛 서버는 404) ----
/** 살아 있는 상시 규칙 한 줄. 총괄(본사는 본사 AI)이 대화의 대표 원문을 근거로 `rule` 도구로 남긴 것이다(server/project-rules.ts). */
export interface OwnerRule {
  /** `r_…` */
  id: string;
  /** 규칙 한 줄(300자까지). */
  text: string;
  /** 근거가 된 대표 원문(한 줄로 편 것, 500자에서 잘림). */
  quote: string;
  /** 대조로 찾은 대표 글(메시지·결재·할 일·프로젝트 목표)의 id. 모르면 null. */
  sourceId: string | null;
  /** 대표가 그 글을 쓴(고른) 때. 모르면 null. */
  sourceAt: string | null;
  /** 남긴 세션의 화면 이름. */
  addedBy: string;
  createdAt: string;
  /**
   * 0.3.0 결정 기록(S9): 비서가 남긴 기록의 종류. rule 은 늘 지킬 규칙, decision 은 이번에 정한 결정. 비서가 종류를 정해 남긴 것에만 싣는다
   * (없으면 지금까지처럼 상시 규칙이다).
   */
  kind?: "rule" | "decision";
  /** 0.3.0: 대표가 그렇게 정한 까닭(비서가 적은 것). 있을 때만 싣는다. */
  reason?: string;
  /** 0.3.0: 이 기록이 대신한 앞 기록 id(`r_…`). 있을 때만 싣는다. */
  supersedes?: string;
  /** 0.3.0: 이 기록을 대신한 뒤 기록 id. 살아 있는 기록에는 없다(대신된 기록은 목록에서 빠진다). */
  supersededBy?: string;
  // 0.3.1(R3 결정 기록): 아래 칸은 모드가 켜진 프로젝트의 응답에만, 값이 있을 때만 싣는다(꺼진 프로젝트의 응답은 0.3.0 과 같다).
  /** 근거 글의 종류. message 대화 글 · decision 결재 답·메모 · todo 할 일 완료 메모 · goal 프로젝트 목표. 찾지 못하면 없다. */
  sourceKind?: "message" | "decision" | "todo" | "goal";
  /** 대표가 앱에서 직접 쓴 기록(원문 = 본문, project_rules.added_via 'owner_app'). */
  ownerWritten?: true;
  /** 0.3.1(T13): 이 결정이 묶인 요청(`rq_…`). 그 요청이 끝나면(done·dropped) 결정은 지난 기록으로 내려간다. */
  requestId?: string;
  /** 지난 기록(past)에만: 뺀 때·뺀 이. */
  removedAt?: string;
  removedBy?: string;
  /** 지난 기록(past)에만: 끝난 까닭. superseded 대신됨 · removed 뺌 · request_closed 묶인 요청이 끝나 내려감(T13). */
  endedAs?: "superseded" | "removed" | "request_closed";
  /** 지난 기록(past)에만: 대표가 앱에서 뺐다. */
  removedByOwner?: true;
}
/** GET /api/projects/:id/rules. rules 는 남긴 순서, limit 은 프로젝트마다 살아 있을 수 있는 규칙 수(30). */
export interface ProjectRulesList {
  rules: OwnerRule[];
  limit: number;
  /** 0.3.1(R3): 비서 모드가 켜진 프로젝트면 "decisions"(앱은 '결정 기록' 화면). 없으면 지금 '상시 규칙' 화면. */
  mode?: "decisions";
  /** 0.3.1(mode 일 때만): 지난 기록(대신됨·뺌) 전체 수. */
  pastCount?: number;
  /** 0.3.1: ?history=1 일 때만. 지난 기록, 최근에 끝난 것부터 최대 200. */
  past?: OwnerRule[];
}
/**
 * 0.3.1(R3): POST /api/projects/:id/rules 몸(모드가 켜진 프로젝트만). supersedes 가 있으면 그 기록을 대신한다(앱의 '고치기' = 대신하기).
 * 요청 자체가 대표의 뜻이라 원문을 대조하지 않는다.
 */
export interface OwnerRuleWriteReq { text: string; kind?: "rule" | "decision"; reason?: string; supersedes?: string }
/** 0.3.1(R3): POST /api/projects/:id/rules 의 201 답. replaced 는 대신한 앞 기록. notified·asleep 은 ProjectRuleRemoveResult 와 같은 뜻. */
export interface OwnerRuleWriteResult { added: OwnerRule; replaced?: OwnerRule; notified: number; asleep: number }
/**
 * DELETE /api/projects/:id/rules/:rule. 뺀 규칙과, 다음 입력과 함께 알릴 깨어 있는 세션 수(notified)·다음에 열 때 지침으로 받을 잠든 세션 수(asleep).
 */
export interface ProjectRuleRemoveResult { removed: OwnerRule; notified: number; asleep: number }

// ---- 직급 ----
export const DEFAULT_RANKS: Ranks = { manager: { model: null, effort: null }, lead: { model: null, effort: null }, staff: { model: null, effort: null } };
export const DEFAULT_CODEX_RANKS: Ranks = { manager: { model: null, effort: null }, lead: { model: null, effort: null }, staff: { model: null, effort: null } };
export const DEFAULT_GEMINI_RANKS: Ranks = { manager: { model: null, effort: null }, lead: { model: null, effort: null }, staff: { model: null, effort: null } };

/** 이 CLI 의 직급표가 든 Settings 칸. cli 가 없으면 Claude 다. */
export function ranksKey(cli: CliProvider | undefined): RanksKey {
  switch (cli) {
    case "codex": return "codexRanks";
    case "gemini": return "geminiRanks";
    case "claude": case undefined: return "ranks";
    // 타입 밖의 값(저장된 옛 행)은 지금까지처럼 Claude 직급표다. CLI 를 더하면 아래 줄이 컴파일 오류가 되어 여기를 고치게 한다.
    default: { const unlisted: never = cli; void unlisted; return "ranks"; }
  }
}

/** 이 CLI 의 직급표. CLI 마다 모델 이름이 달라 다른 CLI 의 표를 쓰면 안 된다(Claude 모델 이름이 agy --model 로 넘어간다). */
export function ranksFor(cli: CliProvider | undefined, s: Pick<Settings, RanksKey>): Ranks {
  return s[ranksKey(cli)];
}

/** 세션의 직급. 총괄·본사 AI·비서(0.3.0)는 부장, 직원 세션은 팀장. 서브에이전트(직원)는 세션이 없다. */
export function memberRank(kind: MemberKind): Exclude<Rank, "staff"> {
  switch (kind) {
    case "worker": return "lead";
    case "secretary": return "manager";
    default: return "manager";
  }
}

/** 이 직원이 써야 할 값. 직원별 지정이 직급 기본을 이긴다. */
export function memberConfig(m: Pick<Member, "kind" | "modelOverride" | "effortOverride"> & Partial<Pick<Member, "cli">>, ranks: Ranks, codexRanks: Ranks = DEFAULT_CODEX_RANKS, geminiRanks: Ranks = DEFAULT_GEMINI_RANKS): RankConfig {
  const rank = ranksFor(m.cli, { ranks, codexRanks, geminiRanks })[memberRank(m.kind)];
  return { model: m.modelOverride ?? rank.model, effort: m.effortOverride ?? rank.effort };
}

/**
 * Gemini(Antigravity CLI) 서브에이전트의 단계: invoke_subagent 의 Model 값 가운데 inherit 밖의 셋(실행 파일의 검사:
 * "must be one of 'inherit', 'flash', 'pro', 'flash_lite'"). 단계마다 실제 모델은 Antigravity 서버 설정이 정한다(1.5.14 실측 이 계정:
 * flash_lite → gemini-3.5-flash-lite, flash → gemini-4-hydrogen-tiered-high, pro → gemini-4-hydrogen-tiered-xhigh). 그래서 모델 이름이 아니라 단계를 고른다.
 * 값이 없으면(null) inherit: 서브에이전트가 팀장 모델을 쓴다(아무것도 덮어쓰지 않는다).
 */
export const GEMINI_SUBAGENT_TIERS = ["flash_lite", "flash", "pro"] as const;
export type GeminiSubagentTier = (typeof GEMINI_SUBAGENT_TIERS)[number];
export function isGeminiSubagentTier(value: unknown): value is GeminiSubagentTier {
  return typeof value === "string" && (GEMINI_SUBAGENT_TIERS as readonly string[]).includes(value);
}

/**
 * 그 CLI 의 세션에 넣는 서브에이전트(직원 직급) 값. Claude 는 모델·effort 둘 다, Codex 는 모델만 넣는다(effort 를 넘길 길이 없다).
 * Gemini(Antigravity CLI)는 모델 자리에 단계(GEMINI_SUBAGENT_TIERS)를 넣는다(도구 훅이 invoke_subagent 의 Model 을 바꿔 쓴다). 단계가 아닌 값
 * (0.2.10 이전의 미출시 빌드가 모델 이름을 저장했다)은 없는 것(inherit)으로 본다. effort 는 넘길 길이 없어 늘 null 이다.
 */
export function staffConfig(cli: CliProvider | undefined, s: Pick<Settings, RanksKey>): RankConfig {
  switch (cli) {
    case "codex": return { model: s.codexRanks.staff.model, effort: null };
    case "gemini": return { model: isGeminiSubagentTier(s.geminiRanks.staff.model) ? s.geminiRanks.staff.model : null, effort: null };
    case "claude": case undefined: return { model: s.ranks.staff.model, effort: s.ranks.staff.effort };
    // 타입 밖의 값(저장된 옛 행)은 지금까지처럼 Claude 값이다. CLI 를 더하면 아래 줄이 컴파일 오류가 되어 여기를 고치게 한다.
    default: { const unlisted: never = cli; void unlisted; return { model: s.ranks.staff.model, effort: s.ranks.staff.effort }; }
  }
}

/** 이름과 형식으로 자료의 모양을 정한다(서버·화면 공통). */
const TABLE_EXT = new Set(["csv", "tsv"]);
const CODE_EXT = new Set(["json", "jsonl", "ndjson", "txt", "log", "yaml", "yml", "toml", "xml", "ini", "conf", "sh", "bash", "zsh", "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "php", "sql", "css", "scss", "diff", "patch"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic", "heif", "tif", "tiff"]);
const VIDEO_EXT = new Set(["mp4", "mov", "webm", "m4v", "mkv", "avi"]);
const AUDIO_EXT = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"]);

export function fileKindOf(name: string, mime = ""): FileKind {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "md" || ext === "markdown") return "document";
  if (ext === "html" || ext === "htm") return "artifact";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (TABLE_EXT.has(ext)) return "table";
  if (CODE_EXT.has(ext)) return "code";
  if (IMAGE_EXT.has(ext) || mime.startsWith("image/")) return "image";
  if (VIDEO_EXT.has(ext) || mime.startsWith("video/")) return "video";
  if (AUDIO_EXT.has(ext) || mime.startsWith("audio/")) return "audio";
  if (mime === "text/html") return "artifact";
  if (mime === "text/csv" || mime === "text/tab-separated-values") return "table";
  if (mime.startsWith("text/") || mime === "application/json") return "code";
  return "file";
}

// ---- 에이전트 도구 이름 ----
/** ask_close·todo_close: 직원은 자기가 올린 결재·할 일만, 총괄·본사 AI 는 프로젝트 전체를 정리한다. */
/** todo_update(0.2.7 묶음 4): 열린 할 일의 제목·내용 고치기. 직원은 자기가 부탁한 것만. */
export const WORKER_TOOLS = ["status", "ask", "post", "file", "todo", "ask_close", "todo_close", "todo_update"] as const;
export const CONDUCTOR_TOOLS = ["withdraw", "team_add", "team_assign", "team_compact", "team_sleep", "team_resume", "team_close", "team_model", "roster", "project_now", "work_set", "work_list", "work_remove", "board", "rule"] as const;
export const ROOT_TOOLS = ["project_create", "project_list", "board", "rule"] as const;
export const MANUAL_TOOLS = ["wait"] as const;
/**
 * 0.3.0 비서 모드(S8). 비서는 WORKER_TOOLS 를 받지 않고 이것만 받는다(대표에게 말하기·판 읽기·PM 에게 요청 넘기기·요청 추적판·결정 기록·대표 말로 결재 답하기).
 * 비서의 post·board·rule 은 같은 이름의 비서용 판이다(server/agent-tools.ts SECRETARY_VARIANTS).
 */
export const SECRETARY_TOOLS = ["post", "board", "request", "requests", "rule", "decision_answer"] as const;
/** 0.3.0 비서 모드(S8): 모드가 켜진 프로젝트의 총괄(PM)은 CONDUCTOR_TOOLS 에서 rule 을 빼고 이것을 더 받는다. 0.3.5: request_items 는 자동 검사(항목)가 off 가 아닐 때만. */
export const PM_TOOLS = ["owner_notify", "request_items"] as const;
/**
 * 0.3.0 팀장별 작업본(W16): 작업본을 쓰는 중인 프로젝트(켜짐 또는 살아 있는 작업본 기록)의 총괄·PM 은 이것을 더 받는다(본판 반영).
 * 쓰지 않는 프로젝트의 총괄은 받지 않는다(도구 목록이 지금 그대로다).
 */
export const WORKTREE_LEAD_TOOLS = ["team_merge"] as const;
/** 0.4.0: 팀장마다 작업본을 나누는 프로젝트에서, 프로젝트 폴더에 세션이 열린 팀장이 자기 작업본을 받는 도구. */
export const WORKTREE_WORKER_TOOLS = ["workspace"] as const;

// ---- A: 점검·진단(B3·D8) ----
/** 점검 항목 id. 고정 목록이다(묶음 사이 약속 1). 앱·명령줄·문서가 이 이름으로 항목을 가리킨다. */
export const DOCTOR_CHECK_IDS = ["server", "engine", "claude", "codex", "cli_version", "tailscale", "service", "backup", "disk"] as const;
export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];
/** 3차 M(E10): 고정 목록 밖의 점검 id. 이 Mac 에서 역할 지침(~/.iamceo/roles)을 고쳐 둔 때만 점검표 끝에 붙는다. 앱은 다른 항목처럼 보인다. */
export const DOCTOR_ROLES_CHECK_ID = "roles";
/**
 * 0.2.13: 고정 목록 밖의 점검 id '개발 도구'(git·GitHub CLI·터미널과 다르게 잡히는 명령).
 * git 이나 gh 가 있거나, 알릴 차이·프로젝트가 있을 때만 고정 목록 뒤(`roles` 앞)에 붙는다. 옛 앱은 다른 항목처럼 글만 보인다.
 */
export const DOCTOR_DEVTOOLS_CHECK_ID = "devtools";
/** 0.4.0: IAMCEO 가 커밋 때의 자동 검사(git 훅)를 꺼 둔 채로 남은 프로젝트. 있을 때만 `devtools` 뒤에 붙는다(전에는 devtools 안에 있었다). */
export const DOCTOR_GIT_HOOKS_CHECK_ID = "git_hooks";
/** 0.4.0: 터미널에서는 되는데 팀장은 못 찾을 수 있는 도구. 있을 때만 그 뒤에 붙는다. 그대로 두어도 되는 참고라 늘 ok 다(전에는 devtools 안에 있었다). */
export const DOCTOR_TERMINAL_TOOLS_CHECK_ID = "terminal_tools";
/** 0.3.0(W13): 팀장별 작업본을 쓰는 프로젝트가 있을 때만 붙는 항목. */
export const DOCTOR_WORKTREES_CHECK_ID = "worktrees";
/** 0.4.0: 비서와 일하도록 바꾼 프로젝트가 있거나, 바꾸지 못했거나 비서가 뜨지 못하는 프로젝트가 있을 때만 붙는 항목. */
export const DOCTOR_SECRETARY_CHECK_ID = "secretary";
/**
 * 0.2.13: 점검 줄의 단추(DoctorCheck.actions). 앱은 확인 창을 거친 뒤 부른다. 옛 앱은 모르는 칸이라 읽지 않는다.
 * - git_hooks_restore: POST /api/devtools/git-hooks {projectId} → GitHooksRestoreResult. reinstall 은 그 저장소의 훅 설치 도구 표식(.husky 등).
 * - service_path_add: POST /api/devtools/service-path {dir} → ServicePathAddResult. commands 는 그 폴더에서 서버가 못 찾는 명령(앞 5개),
 *   pending 이면 이미 더해 두었고 다음 서버 재시작부터 적용된다(단추 대신 그 말을 보인다).
 */
export type DoctorAction =
  | { kind: "git_hooks_restore"; projectId: string; project: string; reinstall: string[] }
  | { kind: "service_path_add"; dir: string; commands: string[]; pending: boolean; /** 0.4.0: 화면에서 부르는 이름(Java·Android 에뮬레이터). 옛 서버에는 없다. */ label?: string };
export interface GitHooksRestoreResult { ok: true; reinstall: string[] }
export interface ServicePathAddResult { ok: true; extraPath: string[]; appliesAfterRestart: true }
/**
 * 점검 한 항목. ok 정상, warn 확인 필요(돌기는 한다), fail 문제(이대로는 안 된다), unknown 확인하지 못했거나 해당 없음(쓰지 않는 선택 기능).
 * title 은 항목 이름, detail 은 찾은 것, fix 는 일반 사용자가 할 수 있는 고치는 법 한 줄(앱 버튼 이름·설치 명령). 개발자 명령은 쓰지 않는다.
 */
export interface DoctorCheck { id: string; state: "ok" | "warn" | "fail" | "unknown"; title: string; detail?: string; fix?: string; /** 0.2.13: 단추. 없으면 없다. */ actions?: DoctorAction[];
  /** 0.4.0: 무엇이 안 되는지 한 문장(warn·fail 일 때만). 새 앱은 이것을 제목으로, fix 를 그 아래에, detail 과 more 는 '자세히' 안에 보인다. */
  problem?: string;
  /** 0.4.0: 기술 정보(폴더 경로·PATH·설정 이름). 줄마다 하나. 새 앱은 '자세히' 안에만 보인다. */
  more?: string;
  /** 0.4.0: 지금 꼭 할 일은 아닌 알림이다. 새 앱은 state 가 warn 이어도 앞에 띄우지 않고, ok 여도 '정상'이 아니라 '참고'로 접어 둔다. */
  advisory?: true;
  /** 0.4.0: 쓰지 않는 선택 기능이라 확인할 것이 없다(state 는 unknown 그대로). 새 앱은 '확인 못 함' 대신 '쓰지 않음'으로 보이고, 확인하지 못한 것으로 세지 않는다. */
  unused?: true }
/** GET /api/doctor 의 답이자 `iamceo doctor --json` 의 출력. */
export interface DoctorReport { checkedAt: string; serverVersion: string; checks: DoctorCheck[] }
/** POST /api/diagnose 의 답. path 는 만든 .zip 의 절대 경로(같은 이름의 폴더가 옆에 있다). */
export interface DiagnoseResult { path: string; sizeBytes: number; createdAt: string }

// ---- C: 버전·호환(D5·D1·D6) ----
/**
 * 이 서버가 지키는 앱 계약의 단계. 새 앱이 이 서버에만 있는 동작에 **기대게 될 때만** 1 올린다.
 * 선택 필드를 더하는 것처럼 옛 서버에서도 앱이 그대로 도는 변경은 올리지 않는다. 그래야 '서버가 옛 버전' 안내가
 * 실제로 안 맞을 때만 뜬다. 올릴 때는 앱의 AppVersion.apiLevel(native/Sources/IAMCEO/Services/AppVersion.swift)도 같이 올린다.
 */
export const API_LEVEL = 1;
/** 이 서버가 아직 맞춰 주는 가장 낮은 앱 단계. 옛 앱을 정말로 더 받을 수 없을 때만 올린다(올리면 그 앱에 '앱을 업데이트하세요'). */
export const MIN_APP_API_LEVEL = 1;
/** 앱이 모든 요청에 붙이는 머리글(묶음 사이 약속 4). 머리글이 없는 요청은 출시된 옛 앱으로 본다. */
export const APP_HEADERS = {
  version: "X-IAMCEO-App-Version",
  build: "X-IAMCEO-App-Build",
  platform: "X-IAMCEO-App-Platform",
  apiLevel: "X-IAMCEO-Api-Level",
} as const;
export type AppPlatform = "macos" | "ios";
/** 머리글에서 읽은 앱 하나. build 는 없을 수 있다. */
export interface AppClientInfo { version: string; build: string | null; platform: AppPlatform; apiLevel: number }
export interface ServerVersionInfo {
  version: string; apiLevel: number;
  /** V(0.2.5): 서버 신원. 서버가 처음 뜰 때 DB 에 만드는 무작위 ID(알림의 serverId 와 같다). `iamceo restore --clone` 은 새 ID,
   * 같은 곳 복원은 그대로다. 앱은 '연결되면 보낼 글'을 이 ID 에 묶어, 다른 서버에 붙은 동안 그 글을 보내지 않는다. 옛 서버는 없다. */
  id?: string;
}
/** app_outdated: 앱이 서버보다 낮은 단계라 업데이트해야 한다. server_outdated: 서버가 앱보다 낮은 단계다. */
export interface CompatNotice { state: "app_outdated" | "server_outdated"; message: string }
/** GET /api/readiness 의 apps: 이 서버 프로세스가 켜진 뒤 버전 머리글을 보낸 앱들(최근 것부터, 많아야 8개). */
export interface SeenAppClient extends AppClientInfo { lastSeenAt: string }

// ---- G(C3): 연결된 기기와 접속 기록(GET /api/devices, DELETE /api/devices/:id) ----
/**
 * 공용 접속 코드로 들어온 쪽의 갈래. 앱 머리글(APP_HEADERS)을 보낸 앱이면 그 플랫폼,
 * 머리글 없이 이 Mac 안에서 온 요청(명령줄·이전 Mac 앱)은 local, 그 밖(이전 iPhone 앱 등)은 other.
 */
export type AccessPlatform = AppPlatform | "local" | "other";
/** 짝 맺기(QR)로 받은 기기 열쇠 하나. 열쇠 값은 어디에도 싣지 않는다. */
export interface ConnectedDevice {
  id: string;
  /** 짝 맺을 때 앱이 보낸 기기 이름(예: iPhone 이름). */
  name: string;
  /** 머리글을 보낸 앱에서 배운 플랫폼. 이전 앱이면 null. */
  platform: AppPlatform | null;
  pairedAt: string;
  lastSeenAt: string | null;
  /** 이 목록을 부른 요청이 이 기기의 열쇠로 들어왔다. */
  current: boolean;
}
/** 공용 접속 코드로 붙은 접속 한 줄. 끊으려면 이 Mac 에서 접속 코드를 바꾼다(iamceo auth rotate). */
export interface SharedCodeAccess {
  lastSeenAt: string | null;
  platforms: { platform: AccessPlatform; lastSeenAt: string }[];
  /** 이 목록을 부른 요청이 공용 접속 코드로 들어왔다. */
  current: boolean;
  /** 마지막으로 접속 코드를 바꾼 때(기록이 남아 있는 동안만). */
  rotatedAt: string | null;
}
export type AccessEventKind = "auth_failed" | "pair_failed" | "paired" | "device_revoked" | "code_rotated";
/** 접속 기록 한 줄. 같은 주소의 실패는 몇 분씩 한 줄로 묶고 count 로 센다. 코드·열쇠 값은 없다. */
export interface AccessEvent {
  kind: AccessEventKind;
  at: string;
  lastAt: string;
  count: number;
  address: string | null;
  deviceName: string | null;
  /** auth_failed: wrong(틀린 코드·열쇠) | revoked(끊은 기기의 열쇠). device_revoked: owner | all(모두 끊기) | clone | unused. */
  reason: string | null;
}
export interface DeviceAccessList {
  shared: SharedCodeAccess;
  devices: ConnectedDevice[];
  /** 최근 days 일 동안 틀린 코드·열쇠, 끊은 기기의 열쇠, 맞지 않는 QR 로 들어오려 한 횟수. */
  failures: { count: number; days: number; lastAt: string | null };
  /** 최근 기록(새 것부터, 많아야 50줄). 기록은 90일·2,000줄까지 둔다. */
  events: AccessEvent[];
  /**
   * 0.2.5 X: 이 목록을 부른 요청이 서버가 도는 Mac 에서 왔다(실제 loopback 연결, 대리 전달 머리글 없음).
   * true 면 다른 기기도 끊을 수 있고, false 면 자기 기기(current)만 끊을 수 있다. 옛 서버는 싣지 않는다(그때는 어디서나 끊었다).
   */
  canRevokeOthers?: boolean;
}
export interface DeviceRevokeResult { ok: true; device: ConnectedDevice }
/** DELETE /api/devices(이 Mac 에서만): QR 로 받은 열쇠를 모두 끊었다. 공용 접속 코드는 그대로다. */
export interface DeviceRevokeAllResult { ok: true; revoked: number }
/** POST /api/auth/rotate. revokedDevices 는 { allDevices: true } 로 부를 때만 싣는다(함께 끊은 기기 열쇠 수). */
export interface AuthRotateResult { accessCode: string; version: string; revokedDevices?: number }

// ---- 4차 T(F6): 사용량 보기 — GET /api/usage(새 경로). 기존 응답에는 아무것도 더하지 않는다 ----
/** 한 번에 볼 수 있는 가장 긴 기간. 사용량은 안쪽 기록과 같은 90일 동안 둔다. */
export const USAGE_MAX_DAYS = 90;
/**
 * CLI 가 보고한 값의 합. 추정하지 않는다: Claude Code 는 비용과 토큰을, Codex 는 토큰만 보고한다.
 * 그 범위에서 그 값을 보고한 기록이 하나도 없으면 null 이다(0 과 다르다).
 */
export interface UsageAmounts {
  /** Claude Code 가 보고한 세션 누적 비용(미국 달러)의 늘어난 몫. 구독 요금제라면 실제 청구액과 다를 수 있다. */
  costUsd: number | null;
  /** 옛 앱을 위한 합: tokens 가 있으면 input + cacheWrite + cacheRead 와 같다. */
  inputTokens: number | null;
  /** tokens 가 있으면 tokens.output 과 같다. */
  outputTokens: number | null;
  /** 0.4.0: 네 갈래로 나눈 토큰. 합계는 네 값의 합이다. 갈래를 모르거나(옛 서버) 토큰을 보고한 기록이 없으면 칸이 없다. */
  tokens?: UsageTokens;
}
/** 0.4.0: 토큰의 네 갈래. input 은 캐시를 뺀 새 입력, cacheRead 는 앞 대화를 다시 읽은 몫(값이 싸고 보통 가장 크다). */
export interface UsageTokens { input: number; cacheWrite: number; cacheRead: number; output: number }
export interface UsageMemberRow extends UsageAmounts {
  memberId: string;
  projectId: string;
  /** 지금 이름. 팀장을 닫았으면 마지막으로 기록할 때의 이름. */
  name: string;
  kind: MemberKind;
  /** 그 기간에 쓴 CLI(도중에 CLI 를 바꾸면 둘). */
  providers: CliProvider[];
  /** 0.4.0: AI 를 둘 이상 쓴 팀장만, AI 별 몫(claude → codex → gemini). 더하면 이 줄의 값이다. */
  shares?: UsageDayProviderRow[];
  /** 팀장을 닫아 명부에 없다. */
  removed: boolean;
  /** 마지막으로 수치가 늘어난 때. */
  lastAt: string;
}
export interface UsageProjectRow extends UsageAmounts {
  projectId: string;
  name: string;
  archived: boolean;
  /** 그 기간에 수치가 있는 팀장 수(닫은 팀장 포함). */
  members: number;
}
export interface UsageDayRow extends UsageAmounts {
  /** 서버가 도는 Mac 의 날짜(YYYY-MM-DD, timeZone 기준). 수치가 있는 날만 싣는다. */
  day: string;
  /** 0.4.0: 그날의 AI 별 몫(claude → codex → gemini). 더하면 그날의 값이다. */
  providers?: UsageDayProviderRow[];
}
export interface UsageDayProviderRow extends UsageAmounts { provider: CliProvider }
/** 계정 한도의 마지막 사용률. 계정 전체의 값이라 팀장별로 나누지 않는다. limits 에는 초기화 시각이 지났거나 7일 넘게 못 본 값을 싣지 않는다. */
export interface UsageLimitWindow {
  provider: CliProvider;
  /** Claude: five_hour·seven_day(·seven_day_opus 등), Codex: primary·secondary, Gemini: 상태줄이 알려 준 한도 묶음 id 그대로. */
  window: string;
  /** 한도 창의 길이(분). 모르면 null. */
  windowMinutes: number | null;
  usedPct: number;
  resetsAt: string | null;
  observedAt: string;
}
export interface UsageReport {
  generatedAt: string;
  /** 날짜를 나눈 시간대(서버가 도는 Mac). */
  timeZone: string;
  days: number;
  /** 포함하는 첫날과 끝날(오늘). */
  from: string;
  to: string;
  projectId: string | null;
  retentionDays: number;
  totals: UsageAmounts;
  /** 비용 → 토큰 순으로 큰 것부터. */
  members: UsageMemberRow[];
  projects: UsageProjectRow[];
  /** 오래된 날부터. */
  daily: UsageDayRow[];
  limits: UsageLimitWindow[];
  /** 0.4.0: 화면에 보일 한도(HostStatus.limitWindows 와 같다). */
  limitWindows: UsageLimitWindow[];
  /** 0.4.0: 이 날짜(YYYY-MM-DD)부터 토큰을 센다. 그 앞의 날은 토큰이 없고 비용만 있다. 이 기간에 그런 날이 없으면 칸이 없다. */
  tokensFrom?: string;
  /** 0.4.0: 지난 기록에서 토큰을 다시 세는 중이다(끝나면 값이 커진다). */
  tokensPending?: boolean;
}

// ---- 0.2.8: AI 계정 로그인 — 폰에서도 Claude Code·Codex 계정을 바꾸거나 다시 로그인한다(GET /api/cli-accounts, /api/cli-login) ----
/**
 * 로그인을 다루는 CLI. 0.2.10 부터 gemini(Antigravity CLI, `agy acp --login`)도 다룬다.
 * 출시 앱(0.2.8·0.2.9)은 모르는 값의 계정 줄을 'Claude Code' 로 그리고 그 줄의 단추가 그 CLI 의 로그인을 시작한다:
 * 응답의 옛 칸(accounts·logins)에는 claude·codex 만 싣고, gemini 는 새 칸(allAccounts·allLogins)에만 싣는다(LEGACY_CLI_ACCOUNT_CLIS).
 */
export type CliAccountCli = "claude" | "codex" | "gemini";
/** 출시 앱(0.2.8·0.2.9)이 아는 CLI. GET /api/cli-accounts 의 accounts·logins 에는 이것만 싣는다. */
export const LEGACY_CLI_ACCOUNT_CLIS: readonly CliAccountCli[] = ["claude", "codex"];
/**
 * 이 Mac 의 CLI 가 지금 쓰는 계정. 서버가 CLI 의 기록(claude auth status, ~/.codex/auth.json)으로 읽는다.
 * loggedIn null: 읽지 못했다(problem 에 까닭). 메일·조직·요금제는 CLI 가 알려 준 그대로다(없으면 null).
 */
export interface CliAccount {
  cli: CliAccountCli;
  installed: boolean;
  loggedIn: boolean | null;
  email: string | null;
  organization: string | null;
  /** 요금제 이름(예: max, pro, prolite). CLI 가 준 값 그대로. */
  plan: string | null;
  /** 로그인 방식(예: claude.ai, api_key, chatgpt). */
  method: string | null;
  checkedAt: string;
  /** 읽지 못한 까닭(오류 코드). */
  problem?: string | null;
  /**
   * 0.2.10 Gemini 만: agy 의 첫 설정(색상·약관·데이터 수집 동의)이 이 Mac 에서 아직 끝나지 않았다(<geminiHome>/cache/onboarding.json 의 완료 표시가 모두 false).
   * 로그인과 따로다: 로그인해도 팀장의 agy 는 첫 설정 화면에서 멈춘다. 대표가 이 Mac 의 터미널에서 `agy` 를 한 번 실행해 끝내야 한다(서버는 누르지 않는다).
   * 모르면 칸이 없다. Claude·Codex 줄에는 싣지 않는다.
   */
  setupPending?: boolean;
}
/**
 * starting: CLI 를 띄우는 중 · waiting: 주소(·코드)가 나와 대표의 로그인을 기다린다 · verifying: 붙여넣은 코드를 CLI 가 확인하는 중 ·
 * succeeded·failed·cancelled·expired: 끝났다(서버는 끝난 로그인을 10분 동안 보인다).
 */
export type CliLoginPhase = "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled" | "expired";
/** 로그인 뒤 떠 있는 팀장에게 새 계정을 적용한 것: 바로 다시 연 팀장 수, 다음 일을 받기 전에 다시 열 팀장 수. */
export interface CliLoginApplied {
  reopenedNow: number;
  atNextTurn: number;
  /**
   * 0.2.10 Gemini 만: 로그인·첫 설정 화면에서 멈춘 Gemini 팀장 수(blockedCode gemini_setup). 서버는 그 화면에 키를 보내지도, 그 터미널을 끝내지도 않는다:
   * 대표가 그 화면을 끝내면(쉬는 중이 되면) 같은 대화를 새 계정으로 다시 연다. Claude·Codex 로그인에는 없다.
   */
  setupBlocked?: number;
}
export interface CliLogin {
  id: string;
  cli: CliAccountCli;
  /** paste_code: 주소에서 로그인한 뒤 나온 코드를 붙여넣는다(Claude·Gemini) · device_code: 열린 페이지에 userCode 를 넣는다(Codex). */
  flow: "paste_code" | "device_code";
  phase: CliLoginPhase;
  startedAt: string;
  expiresAt: string;
  endedAt: string | null;
  /** 어느 기기에서나 여는 로그인 페이지. */
  url: string | null;
  /** Claude: 서버가 도는 Mac 의 브라우저에서 열면 코드 없이 끝나는 주소(localhost 로 돌아온다). 다른 기기에서는 쓸 수 없다. */
  localUrl: string | null;
  /** Codex: 로그인 페이지에 넣는 일회용 코드. */
  userCode: string | null;
  error: { code: string; message: string } | null;
  /** 성공한 뒤 다시 읽은 계정. Gemini 는 CLI 가 끝에 알려 준 메일(`Logged in as …`)을 이 응답에만 싣는다(서버는 저장하지 않는다). */
  account: CliAccount | null;
  /** 로그인 전과 다른 계정인가. 전 계정을 몰랐으면 null. */
  accountChanged: boolean | null;
  applied: CliLoginApplied | null;
}
export interface CliAccountsResponse {
  /** 출시 앱이 아는 claude·codex 줄(LEGACY_CLI_ACCOUNT_CLIS). */
  accounts: CliAccount[];
  logins: CliLogin[];
  /** 0.2.10: Gemini(Antigravity CLI)까지 모든 줄. agy 가 이 Mac 에 깔려 있거나 Gemini 로그인이 남아 있을 때만 싣는다(아니면 응답이 예전 그대로다). */
  allAccounts?: CliAccount[];
  allLogins?: CliLogin[];
  /** 0.3.5: 마지막으로 읽은 값을 실었고 뒤에서 다시 읽는 중이다. 몇 초 뒤 다시 읽으면 새 값이 온다. 버전 머리글이 0.3.5 이상인 앱에만 싣는다. */
  refreshing?: true;
}
export interface StartCliLoginReq { cli: CliAccountCli; restart?: boolean }
export interface CliLoginCodeReq { code: string }
// ---- 끝 ----

// ---- 0.2.11: AI 도구(CLI) 새 판 알림과 원클릭 업데이트(server/cli-update.ts) ----
/**
 * CLI 를 깐 방식. 서버가 실제로 쓰는 실행 파일(server/config.ts resolveCliExecutable)의 실제 경로(realpath)로 가린다.
 * brew_cask: <prefix>/Caskroom/<cask>/… · brew_formula: <prefix>/Cellar/<formula>/… · npm_global: <prefix>/lib/node_modules/<패키지>/… ·
 * claude_native: ~/.local/share/claude/versions/… (`claude update`) · agy_self: Antigravity CLI 는 스스로 업데이트한다(`agy update`) · unknown: 모른다(직접 업데이트 안내만).
 */
export type CliInstallMethod = "brew_cask" | "brew_formula" | "npm_global" | "claude_native" | "agy_self" | "unknown";
export const CLI_INSTALL_METHODS = ["brew_cask", "brew_formula", "npm_global", "claude_native", "agy_self", "unknown"] as const satisfies readonly CliInstallMethod[];
/** downloading 내려받는 중 · installing 설치 중 · verifying 판을 다시 읽어 확인하는 중 · done 끝(새 판) · failed 실패(옛 판이 남는다). */
export type CliUpdatePhase = "downloading" | "installing" | "verifying" | "done" | "failed";
/** 대표가 누른 업데이트 한 번. 서버는 CLI 마다 마지막 한 번만 기억한다(서버를 다시 켜면 없다). */
export interface CliUpdateRun {
  id: string;
  cli: CliProvider;
  /** 누를 때의 판과 목표 판(그때 읽은 최신 판). */
  from: string | null;
  to: string | null;
  phase: CliUpdatePhase;
  startedAt: string;
  endedAt: string | null;
  /** 끝난 뒤 다시 읽은 판. 아직 없거나 읽지 못했으면 null. */
  installed: string | null;
  /** 실패 까닭(ERROR_CODES 의 코드와 문장). 실패가 아니면 null. */
  error: { code: string; message: string } | null;
  /** 실패했을 때 대표가 터미널에서 직접 할 명령. */
  manualCommand: string | null;
}
/** 서버가 쓰는 CLI 하나의 지금 판·최신 판·업데이트 상태. 설치된 CLI 만 싣는다. */
export interface CliUpdateInfo {
  cli: CliProvider;
  /** 지금 판(서버가 쓰는 실행 파일의 --version). 모르면 null. */
  current: string | null;
  /** 공개 주소에서 사용자 정보 없이 읽은 최신 판. 아직 읽지 못했으면 null. */
  latest: string | null;
  /** latest 가 current 보다 새 판이다. */
  available: boolean;
  /** latest 가 IAMCEO 가 화면·기록 견본으로 확인한 판(VERIFIED_CLI_VERSIONS)이다. 아니면 확인 창이 '아직 확인하지 않은 판'이라고 알린다. */
  latestVerified: boolean;
  method: CliInstallMethod;
  /** 서버가 이 설치 방식의 업데이트 명령을 돌릴 수 있다. false 면 manualCommand(없으면 직접 업데이트 안내)만 보인다. */
  oneClick: boolean;
  /** 터미널에서 직접 할 명령(예: brew upgrade --cask claude-code@latest). 설치 방식을 모르면 null. */
  manualCommand: string | null;
  /** 최신 판을 읽은 곳(사람이 읽는 짧은 이름, 예: Homebrew cask claude-code@latest). */
  source: string | null;
  /** 최신 판을 마지막으로 읽은 시각(ISO). */
  checkedAt: string | null;
  /** 진행 중이거나 마지막으로 끝난 업데이트. */
  run?: CliUpdateRun;
  /** 지금 이 CLI 로 떠 있는 총괄·팀장 수(업데이트 뒤 쉴 때 같은 대화로 다시 열리는 대상). 모르면 없다. */
  liveSessions?: number;
  /** 업데이트 뒤 새 판으로 다시 열기를 아직 기다리는 총괄·팀장 수('적용 중: N명 남음'). 기다리는 팀장이 없으면 없다. */
  pendingReopen?: number;
}
export interface CliUpdatesResponse { updates: CliUpdateInfo[] }
/** POST /api/cli-updates/:cli. to: 대표가 확인 창에서 본 목표 판. 지금 최신 판과 다르면 409 cli_update_changed(다시 확인하게 한다). */
export interface StartCliUpdateReq { to?: string }

// ---- 0.3.0: '메인 컴퓨터' 상태 카드(GET /api/host, capabilities.hostStatus). 서버는 숫자만 주고 글은 앱이 만든다 ----
/** CPU. 사용률은 요청과 요청 사이에만 잰다(상시 타이머가 없다). */
export interface HostCpu {
  /**
   * 0~100(소수 한 자리). 앞 요청의 표본과 이번 요청 사이 모든 코어의 평균 사용률. 앞 표본이 없거나 60초 넘게 묵었으면 0.5초 창을 새로 잰다.
   * 읽지 못하면 null.
   */
  usagePct: number | null;
  /** 1·5·15분 평균 부하(os.loadavg, 소수 두 자리). */
  load1: number;
  load5: number;
  load15: number;
  /** 논리 코어 수. */
  cores: number;
}
/** 메모리 압박(sysctl kern.memorystatus_vm_pressure_level 1·2·4). */
export type HostMemoryPressure = "normal" | "warn" | "critical";
export interface HostMemory {
  /** 실제 메모리 전체(바이트). */
  totalBytes: number;
  /**
   * 사용된 메모리(바이트). Activity Monitor 의 '사용된 메모리'와 같은 셈: vm_stat 의 (익명 − 제거 가능 + 고정 + 압축기가 차지한) 쪽 × 쪽 크기.
   * 그 칸들이 없으면 전체 − (free + inactive + speculative + purgeable) 쪽. vm_stat 을 읽지 못하면 null.
   */
  usedBytes: number | null;
  /** 읽지 못하거나 모르는 값이면 null. */
  pressure: HostMemoryPressure | null;
  /** 스왑에 쓴 크기(바이트, sysctl vm.swapusage 의 used). 읽지 못하면 null. */
  swapUsedBytes: number | null;
}
/** 홈 폴더가 든 볼륨(statfs). */
export interface HostDisk {
  totalBytes: number;
  /** 사용자가 쓸 수 있는 남은 공간(bavail). 제거 가능 공간(purgeable)은 넣지 않는다. */
  freeBytes: number;
  /** (전체 − 남은 것) / 전체 × 100, 소수 한 자리. */
  usedPct: number;
}
/** 배터리(pmset -g batt 의 InternalBattery 줄). 데스크톱이거나 읽지 못하면 HostStatus.battery 가 null. */
export interface HostBattery {
  /** 0~100. */
  percent: number;
  /** 충전 중(charging·finishing charge). 다 찼거나 '전원 연결됨, 충전 안 함'이면 false. */
  charging: boolean;
  /** 전원 어댑터로 돈다('AC Power'). */
  onAC: boolean;
}
/** IAMCEO 서버 자신. */
export interface HostServerInfo {
  version: string;
  /** 서버 프로세스가 뜬 시각(ISO). */
  startedAt: string;
  /** 서버 프로세스의 상주 메모리(MB, 소수 한 자리). */
  rssMb: number;
  /** DB 파일 크기(MB, 소수 한 자리, WAL 제외). */
  dbMb: number;
}
/** 서버가 이미 읽어 둔 CLI 계정(새로 읽지 않는다). 메일 주소·조직은 싣지 않는다. */
export interface HostAccount {
  cli: CliAccountCli;
  /** 모르면 null. */
  loggedIn: boolean | null;
  /** 요금제 이름(CLI 가 준 값 그대로, 예: max, pro). 모르면 null. */
  plan: string | null;
}
/** 0.5.0: 서버 Mac 의 인터넷 연결(server/network-guard.ts, 60초마다 잰다). */
export interface HostLink {
  /** 기본 경로가 Wi-Fi 인가 유선인가. VPN 이거나 경로가 없으면 unknown. */
  kind: "wifi" | "wired" | "unknown";
  /** Wi-Fi 의 손실(0~100, 소수 한 자리). Wi-Fi 가 아니거나 잴 수 없으면 null. */
  loss: number | null;
  /** good 정상, bad 공유기까지 손실이 크다, offline 인터넷이 안 된다, upstream 공유기까지는 멀쩡한데 인터넷만 안 된다. 연달아 확인된 뒤에 바뀐다. */
  state: "good" | "bad" | "offline" | "upstream";
  /** 그 상태가 시작된 때(ISO). 나쁜 상태가 bad 와 offline 을 오가면 처음 나빠진 때다. */
  since: string;
  /** 서버가 마지막으로 Wi-Fi 를 껐다 켠 때(ISO). 없으면 null. */
  lastReconnectAt: string | null;
  /** 그때 나아졌는가. 한 적이 없거나 아직 모르면 null. */
  lastReconnectWorked: boolean | null;
  /** 지금 나빠지면 서버가 껐다 켜는가(설정 wifiReconnect 가 켜져 있고, 이 서버가 할 수 있을 때만 true). */
  autoReconnect: boolean;
}
export interface HostStatus {
  /** 0.5.0: 인터넷 연결. 지켜보지 않는 서버(옛 서버 포함)와, 켜진 직후 아직 판정하기 전에는 없다. */
  link?: HostLink;
  /** 이 값들을 읽은 시각(ISO). 서버는 3초 동안 같은 값을 준다. */
  observedAt: string;
  /** 서버 Mac 의 이름(os.hostname 에서 끝의 .local 을 뺀 것). */
  hostName: string;
  /** Mac 이 켜진 뒤 지난 초. */
  uptimeSec: number;
  cpu: HostCpu;
  memory: HostMemory;
  /** 읽지 못하면 null. */
  disk: HostDisk | null;
  /** 배터리가 없거나(데스크톱) 읽지 못하면 null. */
  battery: HostBattery | null;
  server: HostServerInfo;
  /** `/api/usage` 의 limits 와 같은 값(provider·window 별 마지막 값, 7일 넘게 못 봤거나 초기화 시각이 지난 것은 뺀다). */
  limits: UsageLimitWindow[];
  /**
   * 0.4.0: 화면에 보일 한도(위젯과 같은 기준, server/usage.ts shownLimits). 초기화된 창도 지난 resetsAt 으로 싣는다:
   * 그 usedPct 는 지금 값이 아니므로 앱은 '초기화됨'으로 보인다. 이 칸이 없는 서버면 앱은 limits 를 쓴다.
   */
  limitWindows: UsageLimitWindow[];
  /** 읽어 둔 계정이 있는 CLI 만(깔려 있지 않은 CLI 는 뺀다). claude → codex → gemini 순. */
  accounts: HostAccount[];
}
// ---- 끝 ----
