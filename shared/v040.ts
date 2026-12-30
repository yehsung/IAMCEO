// 0.4.0 의 새 계약 타입. shared/types.ts 가 모두 다시 내보내므로 쓰는 쪽은 types.ts 에서 읽는다.
//
// 뒤 갈래가 자기 칸을 채우는 법
// - 자기 구역에만 더한다. 있던 타입(Decision·Member·Project·DeliveryWaitInfo·ServerCapabilities)에 붙는 칸은 types.ts·operations.ts 에 이미 있다.
// - 응답의 칸은 값이 있을 때만 싣는다(출시된 앱이 받던 모양을 지킨다).
// - 기능이 실제로 될 때 server/http.ts 의 능력 값을 true 로 바꾼다. 그 전에는 새 앱도 단추를 보이지 않는다.
import type { OwnerRequest, OwnerRule, Project, SecretaryCharacter } from "./types.ts";

// ---- 공통: 프로젝트마다 고르는 0.4.0 기능(server/project-flow.ts) ----
/** 본사(HQ)는 모두 false. 고른 칸만 저장하고 나머지는 처음 값으로 읽는다. */
export interface ProjectFlow {
  /** 일하는 팀장에게 바로 말 전하기(S1). */
  interject: boolean;
  /** 답을 기다리는 동안 추천안으로 먼저 진행(S2). */
  provisional: boolean;
  /** 추천안으로 시작하기 전에 기다리는 시간(10~240분). */
  provisionalWaitMinutes: number;
  /** 턴마다 되돌릴 자리 남기기(S6). */
  checkpoints: boolean;
  /** GitHub 에 올리기(S7). */
  github: boolean;
  /** 켤 때 서버가 적는 저장소(owner/name). 읽기만 한다. */
  githubRepo?: string;
  /** 팀장이 프로그램을 켜 두기(S9). */
  programs: boolean;
  /** 아침 브리핑. 비서 모드가 꺼진 프로젝트에서는 저장된 값과 상관없이 false. */
  briefing: boolean;
  /** 아침 브리핑을 보내는 시각(HH:MM, Mac 의 시간대). */
  briefingTime: string;
  /** 비서가 먼저 제안하기. 비서 모드가 꺼진 프로젝트에서는 false. */
  suggestions: boolean;
  /** 팀장이 맡은 일 안의 커밋을 묻지 않고 한다. 없으면 참이다. 비서 없던 때에서 옮겨 온 프로젝트에는 서버가 거짓으로 적는다(승인 범위가 말없이 넓어지지 않게).
   * 거짓이면 작업본의 끝난 일을 프로젝트에 합칠 때도 늘 먼저 묻는다(server/flows/worktree-merge.ts mergesWithoutAsking). */
  commitWithoutAsking?: boolean;
}
/** PUT /api/projects/:id/flow 몸. 보낸 칸만 바꾼다. githubRepo 는 받지 않는다. */
export type ProjectFlowPatch = Partial<Omit<ProjectFlow, "githubRepo">>;
/** GET·PUT /api/projects/:id/flow. flow 는 저장된 설정(고르지 않은 칸은 처음 값)이고, 지금 듣는 것은 project.flow 다. */
export interface ProjectFlowResult { flow: ProjectFlow; project: Project }

// ---- S1 바로 말 전하기 ---- (새 타입 없음: DeliveryWaitInfo.interject)

// ---- S2 추천안으로 먼저 진행 ----
export interface DecisionProvisional {
  /**
   * waiting 시작 전, running 하는 중, done 마치고 답을 기다림, held 답할 때까지 시작하지 않음, confirmed 대표의 답이 추천안이다,
   * changed 추천안과 다른 답이거나 버튼 없이 메모로 답했다(그 답에 맞추는 중이거나 맞췄다), ended 답 없이 닫혔다.
   */
  state: "waiting" | "running" | "done" | "held" | "confirmed" | "changed" | "ended";
  choice: string;
  itemIds?: string[];
  undo: string;
  startsAt: string;
  startedAt?: string;
}

// ---- S3 빌드 줄 세우기 ----
/** settings 의 buildQueue. */
/** auto(0.5.0): 함께 돌릴 수를 Mac 의 크기와 여유로 정한다. 옛 앱에는 slots 에 지금 폭이 간다. */
export interface BuildQueueSetting { enabled: boolean; slots: 1 | 2 | 3; auto?: boolean }
/** 차례가 오지 않은 까닭. 앞의 일을 기다리면 없다. */
export type BuildWaitReason = "alone" | "memory" | "disk" | "busy";
export type BuildTicket =
  | { state: "pass" } | { state: "granted"; ticket: string; prefix: string }
  | { state: "queued"; ticket: string; ahead: number } | { state: "deny"; reason: string };
export interface BuildQueueState {
  enabled: boolean;
  slots: number;
  auto?: boolean;
  running: { ticket: string; memberId: string; label: string; since: string }[];
  waiting: { ticket: string; memberId: string; label: string; since: string; ahead: number; reason?: BuildWaitReason }[];
}

// ---- S4 바뀐 파일 보기 · S5 반영 카드 ----
/** merge: 는 반영 카드의 변경이다(갈라진 커밋-반영할 커밋). ChangeSource.scopes 에는 없고 DecisionChange.key 의 마지막 점 앞에 있다. */
export type ChangeScope = "open" | "unpushed" | "all" | "last_merge" | `turn:${string}` | `merge:${string}`;
export type ChangeRisk = "deleted" | "database" | "env" | "dependency" | "ci" | "secret" | "large";
export interface ChangeSource {
  id: string;
  kind: "shared" | "worktree";
  memberId: string | null;
  title: string;
  scopes: ChangeScope[];
  branch: string | null;
  base: string | null;
  workingMembers: string[];
  overlaps?: { with: string; files: string[]; conflict: boolean }[];
}
export interface ChangeFile {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed" | "type";
  added: number | null;
  removed: number | null;
  kind: "text" | "image" | "binary" | "submodule" | "generated" | "hidden";
  risks: ChangeRisk[];
  uncommitted?: true;
  shared?: true;
  oldBytes?: number;
  newBytes?: number;
}
export interface ChangeSet {
  source: ChangeSource;
  scope: ChangeScope;
  key: string;
  files: ChangeFile[];
  total: number;
  added: number;
  removed: number;
  truncated: boolean;
  commits: { sha: string; subject: string; at: string }[];
  reviews: ReviewItemState[];
}
export interface DiffLine { t: " " | "+" | "-"; o?: number; n?: number; s: string; cut?: true }
/** next 는 이어서 읽을 자리(from=). truncated 면 너무 커서 그 뒤는 읽지 못한다. */
export interface FileDiff { path: string; key: string; hunks: { header: string; lines: DiffLine[] }[]; next: number | null; masked: number; truncated?: true }
/** text 는 1000자까지. */
export interface ReviewItem { path: string; side: "old" | "new"; line: number; text: string }
/** items 는 1~30개. */
export interface ReviewReq { id: string; source: string; scope: ChangeScope; key: string; to?: string; note?: string; items: ReviewItem[] }
export interface ReviewItemState extends ReviewItem { messageId: string; at: string; state: "same" | "changed" | "gone" }
/** Decision.change: 서버가 실행하는 카드(merge·push·pr)가 가리키는 변경. */
export interface DecisionChange {
  kind: "merge" | "push" | "pr";
  source: string;
  key: string;
  files: number;
  risks: ChangeRisk[];
  state: "asked" | "running" | "done" | "failed";
}

// ---- S6 되돌리기 ----
export type RestoreWhy = "together" | "changed_later" | "large" | "missing" | "folder" | "link" | "converted" | "expired";
export interface CheckpointItem { id: string; label: string; startedAt: string; endedAt: string; files: number; canRestore: boolean; why?: RestoreWhy; /** 저장하지 못한 이유를 따로 알릴 때(저장 공간 부족). */ note?: string }
export interface RestorePlan { key: string; restore: ChangeFile[]; keep: { path: string; why: RestoreWhy }[]; merged: boolean; committed: boolean; busy: string[] }
export interface RestoreResult { id: string; restored: number; canUndo: boolean }

// ---- S7 GitHub ----
export interface GitHubStatus {
  enabled: boolean;
  repo: string | null;
  public: boolean | null;
  /** repo_changed: origin 이 켤 때와 다른 저장소를 가리킨다(설정에서 다시 켜야 한다). */
  problem: "not_installed" | "signed_out" | "no_permission" | "offline" | "repo_changed" | null;
  targets: GitHubTarget[];
}
export interface GitHubTarget {
  id: string;
  kind: "push" | "pr";
  branch: string;
  number?: number;
  url?: string;
  title?: string;
  memberId?: string;
  state: "watching" | "passed" | "failed" | "merged" | "closed" | "stopped";
  failed: { name: string; url: string | null }[];
  threads: number;
  updatedAt: string;
  canSyncBase?: true;
  /** GitHub 에 도는 검사가 하나도 없다. state 를 '검사 중'으로 보이지 않는다. */
  noChecks?: true;
}
/** GET /api/projects/:id/github/issues. 제목과 라벨은 GitHub 에서 온 글이다. */
export interface GitHubIssue { number: number; title: string; url: string; author: string; labels: string[]; updatedAt: string }
/** GET /api/projects/:id/github/targets/:t/threads. 아직 풀리지 않은 리뷰 의견(줄에 단 것만). sent 는 이미 팀장에게 보낸 것, outdated 는 의견을 단 뒤 그 줄이 바뀐 것(line 은 의견을 달 때의 줄)이다. */
export interface GitHubThread { id: string; path: string | null; line: number | null; comments: { author: string; text: string }[]; url: string | null; sent?: true; outdated?: true }
/** POST /api/projects/:id/github/targets/:t/sync-base. worktree 는 그 팀장의 작업본도 맞췄는가(일하는 중이거나 더 고친 것이 있으면 false). note 는 작업본을 맞추지 못한 까닭 한 줄이다. */
export interface GitHubSyncResult { base: boolean; worktree: boolean; note?: string; status: GitHubStatus }
// ---- GitHub 계정 연결 (0.5.0) ----
/** 기기 코드를 넣는 곳. 서버와 앱 모두 이 주소가 아니면 열지 않는다. */
export const GITHUB_DEVICE_URL = "https://github.com/login/device";
/**
 * starting 코드를 받는 중(이미 연결돼 있는지도 여기서 본다), waiting 대표가 GitHub 화면에서 코드를 넣고 허용하기를 기다림, verifying 계정을 확인하는 중,
 * succeeded 연결됨, failed 안 됨(error), cancelled 그만둠, expired 15분이 지남.
 */
export type GithubLoginPhase = "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled" | "expired";
/** /api/github/login 의 POST(시작)·GET(지금)·DELETE(그만두기)가 주는 것. GET·DELETE 는 시작한 적이 없거나 끝난 지 10분이 지났으면 null 이다. code 는 waiting 일 때만 있고 앱의 답 말고는 어디에도 싣지 않는다. */
export interface GithubLogin {
  id: string;
  phase: GithubLoginPhase;
  code: string | null;
  url: typeof GITHUB_DEVICE_URL | null;
  /** waiting 일 때만. */
  expiresAt: string | null;
  /** succeeded 일 때 계정 이름(@ 없이). */
  account: string | null;
  /** failed·expired 일 때 대표에게 보일 한 문장(보고 언어). */
  error: string | null;
}
/** Decision.githubConnect. closed 는 연결하지 않기로 했거나 서버가 거둔 카드. account 는 done 일 때만 있다. */
export interface GithubConnectCard { state: "open" | "done" | "closed"; account: string | null }
/** GitHub 를 켠 프로젝트의 총괄·PM 만 받는 도구(server/agent-tools.ts 의 깃발 github). */
export const GITHUB_TOOLS = ["github"] as const;

// ---- S8 남은 프로그램 ----
export interface LeftoverProgram {
  id: string;
  kind: "dev_server" | "browser" | "java" | "other";
  label: string;
  projectId: string;
  memberId: string | null;
  startedAt: string;
  processes: number;
  bytes: number | null;
  ports: number[];
  command: string;
}
/** GET /api/host/leftovers */
export interface LeftoverList { observedAt: string; items: LeftoverProgram[] }
/** POST /api/host/leftovers/stop { ids } */
export interface LeftoverStopResult { stopped: string[]; skipped: string[] }

// ---- S9 프로그램 켜 두기 · S10 미리 보기 ----
/** 프로그램을 켠 프로젝트의 팀장(worker)만 받는 도구. WORKER_TOOLS 에 넣지 않는다. */
export const PROGRAM_TOOLS = ["run"] as const;
export type RunToolArgs = {
  action: "start" | "stop" | "restart" | "logs" | "list";
  name?: string;
  command?: string;
  cwd?: string;
  screen?: boolean;
  port?: number;
  lines?: number;
  /** 0.5.0: 끝나는 일을 맡긴다. heavy 는 차례대로, alone 은 다른 무거운 일이 없을 때 혼자. */
  job?: "heavy" | "alone";
};
export interface ProgramRun {
  id: string;
  projectId: string;
  memberId: string | null;
  memberName: string;
  name: string;
  screen: boolean;
  port: number | null;
  state: "waiting" | "starting" | "running" | "stopped" | "failed";
  stopReason?: "owner" | "member" | "idle" | "crashed" | "reboot" | "unknown" | "worktree_removed";
  exitCode?: number;
  startedAt: string | null;
  bytes?: number | null;
  command: string;
}
/** GET /api/projects/:id/runs */
export interface ProgramRunList { runs: ProgramRun[] }
/** GET /api/runs/:id/logs */
export interface ProgramRunLogs { text: string; cut: boolean }
/**
 * POST /api/runs/:id/preview. 앱의 웹 화면은 서버에 닿은 그 주소의 proxyPort 를 HTTP CONNECT 프록시로 쓰고 `http://<host>:<port>/` 를 연다.
 * address 는 같은 화면의 다른 이름(10.x.x.x)이다. *.localhost 를 프록시로 보내지 않는 기기에서만 host 대신 쓴다. 둘 다 이 표의 암호로만 열린다.
 */
export interface PreviewTicket { host: string; address?: string; port: number; proxyPort: number; username: string; password: string; expiresAt: string }

// ---- 웹 일에 쓸 브라우저 고르기 (0.5.0, 능력 값 webBrowserChoice) ----
export type WebBrowserKind = "own" | "aside" | "custom";
/**
 * Settings.webBrowser. 없으면 own(처음 값)이다. PUT /api/settings 의 webBrowser 로 통째로 바꾼다(대표 화면에서만. AI 도구에는 길이 없다).
 * own IAMCEO 브라우저 · aside 이 Mac 에 깔린 Aside · custom 대표가 적은 이름(지침에 들어간다. 로그인은 대표가 Mac 에서 직접 한다).
 * 거절: 409 web_browser_busy(로그인하는 중) · 409 web_browser_no_aside(Aside 가 없음) · 400 web_browser_name(이름이 비었거나 길거나 줄바꿈·제어 글자가 있음).
 */
export type WebBrowserChoice = { kind: "own" } | { kind: "aside" } | { kind: "custom"; name: string };
/** 이름의 길이. 유니코드 글자 수로 센다. */
export const WEB_BROWSER_NAME_MAX = 40;
/** GET /api/site-browser. DELETE /api/site-browser/logins(IAMCEO 브라우저에 남은 로그인 상태를 모두 지운다. 로그인하는 중이면 409 web_browser_busy, 못 지웠으면 500 web_browser_clear_failed)도 이것을 준다. */
export interface WebBrowserInfo {
  choice: WebBrowserChoice;
  /** 이 Mac 에 Aside 가 있는가. 고른 것이 aside 인데 false 면 지워진 것이다(저절로 바꾸지 않는다). */
  aside: boolean;
  /** IAMCEO 브라우저의 프로필이 있어 지울 로그인 상태가 있을 수 있다. 고른 것이 own 이 아니어도 싣는다. */
  logins: boolean;
}

// ---- 대화창에서 사이트 로그인 ----
/** 비서 모드 프로젝트의 총괄·팀장만 받는 도구. WORKER_TOOLS 에 넣지 않는다. browser 는 웹 일에 IAMCEO 브라우저를 쓸 때만 있다(0.5.0). */
export const SITE_LOGIN_TOOLS = ["site_login", "browser"] as const;
export type SiteLoginToolArgs = { login_url: string; return_url?: string; reason: string; /** 사이트가 막은 곳을 대표가 다시 해 보라고 했다. */ retry?: boolean };

// ---- AI 팀의 browser 도구 (0.5.0) ----
export const BROWSER_ACTIONS = ["open", "read", "click", "type", "select", "drag", "upload", "back", "shot", "close"] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];
/** 한 번에 이어서 할 동작 하나. */
export type BrowserStep = { action: "open" | "click" | "type" | "select" | "drag" | "upload" | "back"; url?: string; n?: string; text?: string; enter?: boolean; accept?: boolean; /** 되묻는 창마다 차례로 할 답: "확인", "취소", 또는 적을 글. */ answers?: string[]; /** drag: 놓을 곳의 번호나 글, 손잡이면 맞출 값. */ to?: string; /** upload: 작업 폴더 안의 파일. */ files?: string[] };
/** action 하나 또는 steps(차례로 하고, 하나가 안 되면 거기서 멈춘다). n 은 읽은 화면의 번호(e12). */
export type BrowserToolArgs = { action?: BrowserAction; url?: string; n?: string; text?: string; enter?: boolean; accept?: boolean; answers?: string[]; to?: string; files?: string[]; from?: number; find?: string; all?: boolean; /** all 과 함께: 눌러야 넘어가는 단추의 번호나 이름. */ next?: string; save?: boolean; steps?: BrowserStep[] };

/** 화면에 있는 칸. id 만 있으면 아이디를 먼저 묻는 사이트다. */
export interface SiteLoginFields { id: boolean; password: boolean }
/** 칸을 그리지 않고 처음부터 '화면 보며 로그인'으로 가야 하는 까닭: 로그인 칸이 없음, 보안 키패드·키보드 보안, 그림 문자, 비밀번호 칸이 둘 이상. insecure 는 https 가 아닌 곳으로 보내는 화면이라 화면 보기로도 넣지 않는다(Mac 에서 직접만). */
export type SiteLoginViewOnly = "no_form" | "keypad" | "captcha" | "many_passwords" | "insecure";
/** form 카드에 넣음, view 화면 보며 로그인, mac Mac 에서 직접, owner_said 서버가 확인하지 못했지만 대표가 됐다고 함. */
export type SiteLoginBy = "form" | "view" | "mac" | "owner_said";
/** Decision.siteLogin: 로그인 카드. 주소는 모두 서버가 열린 화면에서 읽은 것이고, 비밀번호·인증번호·아이디는 어디에도 없다. */
export interface SiteLoginCard {
  origin: string;
  host: string;
  /** 굵게 보일 등록 도메인. 늘 host 의 끝부분이다. */
  domain: string;
  /** 이어서 할 화면의 host. 그 화면이 실제로 이 로그인 화면으로 넘어갔고 등록 도메인이 같을 때만(다르면 남의 이름을 빌린 것일 수 있다). */
  from?: string;
  /** 팀장이 적은 까닭(확인된 말이 아니다). 주소와 링크는 서버가 뺐다. */
  reason: string;
  /** 부탁한 팀장의 이름. */
  by: string;
  /** 전에 이 기능으로 로그인한 것을 서버가 확인한 적이 없는 주소. 앱은 한 번 더 묻고 submit 에 confirmNew 를 싣는다. */
  newSite?: true;
  fields: SiteLoginFields;
  viewOnly?: SiteLoginViewOnly;
  /** checking 은 옛 앱의 '로그인했어요'를 확인하는 중, closed 는 하지 않기로 했거나 거둔 카드. */
  state: "asked" | "checking" | "done" | "closed";
  /** state 가 done 일 때만. */
  doneBy?: SiteLoginBy;
  /** 0.5.0: 이 로그인을 하는 브라우저. 없으면 own. 고른 것을 바꾸면 열려 있는 카드도 새 값으로 바뀐다. */
  browser?: WebBrowserChoice;
}
/**
 * preparing 전용 브라우저를 받거나 바꾸는 중(progress. 아직 화면을 열어 보지 않아 origin 은 팀장이 준 주소다. 칸을 그리지 않고 아무 값도 받지 않는다. 까닭이 붙으면 받지 못한 것이고 저절로 다시 받는다),
 * ready 칸을 그린다, sending 넣는 중, checking 확인하는 중, code 인증번호 칸, view 화면 보며 로그인, unsure 확인하지 못함,
 * ended 이번 시도가 끝남(다시 시작할 수 있다), done 로그인됨, closed 카드가 닫힘.
 * browser 가 custom 이면 ready 와 끝(done·closed)뿐이다. fields 는 둘 다 false 이고, submit·view·show 는 409 site_login_by_hand, check 는 누름을 그대로 믿고 끝낸다(owner_said).
 */
export type SiteLoginPhase = "preparing" | "ready" | "sending" | "checking" | "code" | "view" | "unsure" | "ended" | "done" | "closed";
/**
 * phase 에 덧붙는 까닭. wrong 로그인되지 않음, wrong_code 인증번호가 맞지 않음, moved 화면의 주소가 카드와 달라 넣지 않음, too_many 세 번 틀려 칸을 닫음,
 * password_next 아이디를 넣었고 이제 비밀번호, change_password 비밀번호를 바꾸라는 화면, blocked 그림 문자나 보안 키패드가 나옴, unclear 견줄 것이 없음,
 * still_out 다시 열어도 로그인 화면, expired 시간이 지남, failed 브라우저가 답하지 않음(넣기 전이다. 넣은 뒤면 unsure 의 unclear), code_locked 인증번호가 세 번 틀려 칸을 닫음.
 * too_many 는 틀린 것과 결과를 모르는 것을 더해 센다.
 * no_space·no_internet·browser_failed 는 preparing 에만: Mac 의 빈 공간이 3GB 아래, 받는 곳에 닿지 못함, 이 Mac 에서 켜지지 않음.
 * no_aside 도 preparing 에만(0.5.0): Aside 를 골랐는데 이 Mac 에 없다. 앱은 'IAMCEO 브라우저로 바꾸기'(PUT /api/settings)를 보인다.
 */
export type SiteLoginReason = "wrong" | "wrong_code" | "moved" | "too_many" | "password_next" | "change_password" | "blocked" | "unclear" | "still_out" | "expired" | "failed" | "code_locked" | "no_space" | "no_internet" | "browser_failed" | "no_aside";
/** GET /api/site-logins/:id (:id 는 결재 번호). submit·view·text·check·show·DELETE 도 이것을 준다. */
export interface SiteLoginState {
  id: string;
  phase: SiteLoginPhase;
  reason?: SiteLoginReason;
  /** 다음 submit 에 실을 차례. submit 을 받을 때마다 바뀐다. */
  attempt: string;
  /** 지금 넣을 곳. moved 면 새 주소다. submit 은 이 origin 을 그대로 싣는다. */
  origin: string;
  host: string;
  domain: string;
  /** 지금 넣을 곳이 처음 보는 주소다. 인증번호나 비밀번호를 물으며 다른 주소로 넘어간 때에도 붙고, 그때도 confirmNew 가 있어야 넣는다. */
  newSite?: true;
  fields: SiteLoginFields;
  viewOnly?: SiteLoginViewOnly;
  /** 24시간 안에 이 origin 에서 틀린 수. */
  wrong: number;
  /** 두 번 틀렸거나 결과를 모른다. 사이트가 계정을 잠글 수 있다고 알린다. */
  lockWarning?: true;
  /** preparing 에만. percent 는 받은 만큼(0~100, 아직 모르면 없다. 100 이면 다 받고 카드의 주소를 열어 보는 중), updating 은 있던 것을 새 판으로 바꾸는 중. */
  progress?: { percent?: number; updating?: true };
  /** Aside 로 로그인할 때만: 다른 작업이 같은 브라우저를 쓰고 있어 넣지 않는다(submit 은 409 site_login_busy). IAMCEO 브라우저에서는 겹치지 않는다. */
  busy?: { project?: string };
  /** 칸이나 화면이 닫히는 때(ISO). code·view 에만. */
  expiresAt?: string;
  /** 화면 보기에서만: 이 기기가 보고 있지 않으면 false. */
  viewing?: boolean;
  /** 0.5.0: SiteLoginCard.browser 와 같다. */
  browser?: WebBrowserChoice;
}
/** POST …/submit 의 몸(application/octet-stream): 이 JSON 한 줄 + 줄바꿈 + 비밀번호나 인증번호의 UTF-8 바이트(kind 가 id 면 비운다). */
export interface SiteLoginSubmitHead { attempt: string; origin: string; kind: "id" | "password" | "code"; id?: string; confirmNew?: true }
/** POST …/view 의 답. key 는 한 번짜리이고 frame·input·text 의 머리글 X-Site-Login-Key 에 싣는다. 나중에 시작한 기기만 볼 수 있다. */
export interface SiteLoginViewStart { state: SiteLoginState; key: string }
/** GET …/frame?after=n. 바뀐 것이 없으면 204. image 는 jpeg 의 base64. */
export interface SiteLoginFrame {
  seq: number;
  image: string;
  /** 지금 화면의 주소. 초점이 다른 주소의 프레임에 있으면 focus.origin 이 다르다. */
  origin: string;
  host: string;
  domain: string;
  secure: boolean;
  /** 초점이 글자 칸에 있을 때만. text 는 이 origin 을 그대로 싣는다. */
  focus?: { origin: string; password: boolean };
  /** 화면에 아이디와 비밀번호 칸 하나가 보인다. 카드의 칸으로 넣는 짧은 길이 있다. */
  form?: true;
  /** 사이트가 새 창을 열어 그 창을 보이는 중이다. */
  popup?: true;
  /** 사이트가 되묻는 말. input 의 answer 로 고른다. 고르기 전에는 '취소'로 답해 둔다. */
  dialog?: { text: string };
  /** 0.5.0: 사이트가 다른 앱(간편 인증, 보안 프로그램)을 열려 해 막았다. 앱은 'Mac에서 직접'을 권한다. 다음에 누를 때까지 남는다. */
  app?: true;
}
/** POST …/input. x·y 는 그림에 대한 비율(0~1), dy 는 화면 높이에 대한 비율(아래가 +). */
export type SiteLoginInput =
  | { kind: "tap"; x: number; y: number }
  | { kind: "scroll"; x: number; y: number; dy: number }
  | { kind: "key"; key: "enter" | "backspace" | "tab" }
  | { kind: "answer"; ok: boolean };
/** POST …/text 의 몸(application/octet-stream): 이 JSON 한 줄 + 줄바꿈 + 넣을 글의 UTF-8 바이트. hidden 은 비밀번호 칸에만 넣겠다는 뜻이다. 처음 보는 주소면 409 site_login_confirm_new 이고, 대표에게 물은 뒤 confirmNew 를 싣는다(주소마다 한 번). */
export interface SiteLoginTextHead { origin: string; hidden: boolean; confirmNew?: true }

// ---- 예약 ----
export type ScheduleRepeat = "once" | "daily" | "weekdays" | "weekly" | "monthly";
export type ScheduleState = "active" | "paused" | "missed" | "done" | "removed";
/** 켜져 있지만 지금은 돌지 않는 까닭: 보관함 · 실행 끔 · 비서 모드 끔(본사는 보지 않는다). */
export type ScheduleWaiting = "archived" | "runner_off" | "secretary_off";
export interface Schedule {
  id: string;
  projectId: string;
  /** AI 가 붙인 짧은 이름. 대표의 말이 아니다. */
  title: string;
  /** 대표가 한 말 그대로. 앱은 이것을 보인다. */
  quote: string;
  sourceMessageId: string;
  repeat: ScheduleRepeat;
  /** once: YYYY-MM-DD */
  date?: string;
  /** weekly: 1~7, 월요일이 1 */
  weekdays?: number[];
  /** monthly: 1~31. 그 날이 없는 달은 마지막 날이다. */
  monthDay?: number;
  /** HH:MM(그 시간대의 벽시계) */
  time: string;
  /** IANA 시간대 */
  timeZone: string;
  /** 다음 실행(ISO). paused 는 멈출 때의 값이고, 놓쳤거나 끝났거나 지웠으면 null. */
  nextAt: string | null;
  state: ScheduleState;
  /** 대표가 스스로 하겠다고 한 일을 알리기만 하는 예약이다. 때가 되면 일을 시키지 않고 비서가 한 번 말한다. 있을 때만 싣는다. */
  reminder?: true;
  revision: number;
  waiting?: ScheduleWaiting;
  lastRun?: { dueAt: string; at: string; outcome: "sent" | "missed" | "skipped"; messageId?: string };
  createdAt: string;
  updatedAt: string;
}
/** GET /api/projects/:id/schedules · GET /api/schedules. missed, active(다음 시각 차례), paused 차례다. 끝난 것과 지운 것은 없다. */
export interface ScheduleList { schedules: Schedule[] }
/** PATCH·DELETE /api/schedules/:id 의 답. 409 schedule_changed 에도 지금 schedule 이 함께 온다. */
export interface ScheduleResult { schedule: Schedule }
/** 통째로 바꾼다. 시간대는 바뀌지 않는다. */
export interface ScheduleWhen { repeat: ScheduleRepeat; date?: string; weekdays?: number[]; monthDay?: number; time: string }
/** PATCH /api/schedules/:id 몸. state 와 when 가운데 하나는 있어야 한다. */
export interface SchedulePatchReq { expectedRevision: number; state?: "active" | "paused"; when?: ScheduleWhen }
/** Project.schedules: 예약을 한 번이라도 만든 프로젝트에만. revision 이 바뀌면 목록을 다시 읽는다. */
export interface ProjectSchedules { active: number; missed: number; nextAt: string | null; revision: number }
/** Message.scheduled: 예약한 시각에 들어간 대표 글에만. */
export interface MessageScheduled { scheduleId: string; title: string; dueAt: string }

// ---- 대표에 대한 기억 ----
/** 대표라는 사람에 대한 기억 한 줄. 모든 프로젝트의 비서가 함께 쓴다. quote 는 대표가 쓴 글의 한 부분 그대로다. */
// until(YYYY-MM-DD)은 그날까지만 맞는 사정에만 있다. 그날이 지나면 ended 가 붙고, 비서에게 싣지 않으며 한도에도 세지 않는다(지우기 전까지 목록에는 보인다).
export interface OwnerMemory { id: string; text: string; quote: string; revision: number; createdAt: string; updatedAt: string; editedByOwner?: true; until?: string; ended?: true }
/** GET /api/owner/memories. 새것부터. enabled 는 Settings.ownerMemory(끈 때만 false), limit 는 둘 수 있는 수. */
export interface OwnerMemoryList { enabled: boolean; limit: number; memories: OwnerMemory[] }
/** PATCH /api/owner/memories/:id 몸. */
export interface OwnerMemoryPatchReq { expectedRevision: number; text: string }
/** PATCH·DELETE 의 답. 409 memory_changed 에도 지금 memory 가 함께 온다. 지운 기억의 답은 text 와 quote 가 빈 글이다. */
export interface OwnerMemoryResult { memory: OwnerMemory }
/**
 * Message.ownerMemory: 그 턴에 비서가 기억을 적거나 고치거나 지웠다. removed 에는 text 가 없다. 나중에 지운 기억의 앞 글도 removed 로 바뀐다.
 * about 이 "project" 면 대표에 대한 기억이 아니라 그 프로젝트에서 알아 둘 것(ProjectNote, id 는 pn_…)이다.
 */
export interface MessageOwnerMemory { id: string; change: "added" | "updated" | "removed"; text?: string; about?: "project" }

// ---- 이 프로젝트에서 알아 둘 것 ----
/**
 * 대표가 기억하라고 한 이 프로젝트의 사실 한 줄(사람·업체·숫자·자리). 그 프로젝트의 비서만 찾아 쓰고, 늘 싣지는 않는다. quote 는 대표가 한 말이다.
 * messageId 는 그 말을 한 대표 글이고 GET /api/messages/:id 로 연다. editedByOwner 면 대표가 앱에서 글을 직접 고쳤다: quote 와 messageId 는 고치기 전의 말이다.
 * replacedBy 는 하나를 열 때만 온다: 비서가 새로 적어 이 줄은 옛것이고, 지금 것은 그 번호의 줄이다(대표가 그 뒤 지웠으면 없는 줄이다).
 */
export interface ProjectNote { id: string; text: string; quote: string; messageId?: string; revision: number; createdAt: string; updatedAt: string; editedByOwner?: true; replacedBy?: string }
/** GET /api/projects/:id/notes. 새것부터. 지운 것과 새 줄로 바뀐 앞줄은 없다. */
export interface ProjectNoteList { limit: number; notes: ProjectNote[] }
/** PATCH /api/projects/:id/notes/:note 몸. text 는 120자까지. 앱을 올린 서버에서 알아 둘 것이 켜졌을 때만 된다(아니면 409 note_edit_off). */
export interface ProjectNotePatchReq { expectedRevision: number; text: string }
/** GET·PATCH·DELETE /api/projects/:id/notes/:note 의 답. 먼저 고친 것이 있으면 409 memory_changed 에 지금 note 가 함께 온다(비서가 새 줄로 바꿨으면 그 새 줄이라 id 가 다르다). 지운 줄의 답은 text 와 quote 가 빈 글이다(두 번 지워도 같다). 없는 줄은 404 memory_not_found. */
export interface ProjectNoteResult { note: ProjectNote }

// ---- 지난 기록 찾기 ----
/** 비서 글의 근거가 된 기록의 종류와, 그 기록 하나를 읽는 경로. */
export const MESSAGE_SOURCE_PATHS = {
  message: "/api/messages/:id",
  decision: "/api/decisions/:id",
  file: "/api/files/:id",
  rule: "/api/projects/:project/rules/:id", // OwnerRuleResult
  request: "/api/projects/:project/requests/:id", // OwnerRequestResult
  note: "/api/projects/:project/notes/:id", // ProjectNoteResult
} as const;
export type MessageSourceKind = keyof typeof MESSAGE_SOURCE_PATHS;
/**
 * Message.sources: 비서가 지난 기록에서 찾아 이 답의 근거로 쓴 것(5개까지, 비서가 든 차례). 서버가 그 턴에 찾아 준 기록인지 확인한 것만 싣는다. 앱은 누르면 그 기록을 연다.
 * at 은 그 기록의 때다. by 는 대화 글에만 있다(owner 대표 말, secretary 비서 말, team 팀 보고). title 은 결재와 자료의 제목이다. 대표 말은 여기에 옮기지 않는다.
 */
export interface MessageSource { kind: MessageSourceKind; id: string; at: string; by?: "owner" | "secretary" | "team"; title?: string }
/** GET /api/projects/:id/rules/:rule. 지난 결정도 준다(removedAt·endedAs). 없으면 404 rule_not_found. */
export interface OwnerRuleResult { rule: OwnerRule }
/** GET /api/projects/:id/requests/:rid. 끝난 요청도 준다. 없으면 404 request_not_found. */
export interface OwnerRequestResult { request: OwnerRequest }

// ---- 본사 비서 ----
/** Project.hqSecretary · ProjectSummary.hqSecretary: 켜진 본사에만. 본사 AI 가 아직 없으면 memberId 가 없다. */
export interface HqSecretary { memberId?: string; character: SecretaryCharacter }
