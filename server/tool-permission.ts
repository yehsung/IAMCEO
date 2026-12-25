// K(E2): 도구 승인을 결재함에서 답하기.
//
// 팀장의 Claude Code 가 도구 승인 창 앞에 서면 PermissionRequest 훅(server/runner/permission-hook.ts)이 이 Mac 의 서버
// (팀장용 /agent 통로, 팀장 열쇠)에 요청을 올린다. 서버는 그 요청을 결재 카드(kind "tool_permission")로 띄우고 대표의 답을 훅에 돌려준다.
//
// 지키는 것
// - 답이 없으면(시간이 지남, 서버가 없음, 훅이 끊김) 훅은 아무것도 출력하지 않고 끝난다. CLI 는 터미널의 원래 승인 창으로 간다.
// - 허용은 '이번 한 번만'이다. 승인 규칙(앞으로 늘 허용)은 넣지 않는다.
// - 카드에는 대표가 읽고 정할 내용(명령 전문 등)을 비밀로 보이는 값만 가려 싣는다(0.3.4). 8000자를 넘어 다 보이지 않으면 허용을 받지 않는다.
// - 카드는 대표가 답하거나, 시간이 지나거나, 훅이 끊기거나(CLI 가 다른 길로 답을 받음·턴을 멈춤·서버 재시작), 터미널에서 먼저 답한 것으로
//   보이면(승인 창이 닫힘) 닫힌다. 닫힌 카드는 다시 열 수 없다.
// - 한 번의 기다림은 50초까지다(서버의 유휴 연결 제한 255초 아래). 훅이 같은 카드를 다시 기다린다. 기다리는 요청이 없는 채로
//   20초가 지나면 훅이 끊긴 것으로 본다.
// - 0.3.4 화면 카드: 훅이 없는 창은 서버가 화면을 읽어 openScreenPrompt 로 같은 종류의 카드를 연다. 키는 화면 쪽(input.answer)이 보내고,
//   여기서는 카드 하나에 한 번만 보내게 지킨다. 답은 대표용 HTTP 길(answerCard)에서만 온다.
import type { AnswerReq, Decision, DecisionOption, Member, ToolPermissionInfo } from "../shared/types.ts";
import { createHash, randomBytes } from "node:crypto";
import { MASK, maskScreen, maskSecrets, redactSecrets } from "./secret-mask.ts";
import { ApiError, type Store } from "./store.ts";
import { deletingWord, explainCommand, explainScreen, explainTool, homeShort, riskyWord, visible, visibleText, type Explanation } from "./permission-explain.ts";
import { PERMISSION_CUT_MARK, TOOL_PERMISSION_POLL_MS, TOOL_PERMISSION_TTL_MS } from "./runner/permission-hook.ts";
import { GEMINI_TOOL_KINDS, type GeminiToolKind } from "./runner/gemini-tool-hook.ts";
import { langsParam, mustRender, SERVER_TEXTS, textRef, type ServerTextCode, type ServerTextRef, type TextLang } from "../shared/server-text.ts";

export { deletingWord, redactSecrets, riskyWord, TOOL_PERMISSION_POLL_MS, TOOL_PERMISSION_TTL_MS };
/** 기다리는 요청이 없는 채로 이만큼 지나면 훅이 끊긴 것으로 보고 닫는다. */
export const TOOL_PERMISSION_GONE_MS = 20_000;
/** 승인 창 앞(blocked)이던 팀장이 이만큼 계속 다른 상태면 터미널에서 먼저 답한 것으로 보고 닫는다. 연이은 승인 창 사이의 깜빡임은 넘긴다. */
export const TOOL_PERMISSION_TERMINAL_GRACE_MS = 3_000;
/** 답한 뒤 이만큼은 같은 팀장의 '승인 대기' 알림을 내지 않는다(상태 반영이 늦어 막힘이 잠깐 남는다). */
const ANSWERED_QUIET_MS = 15_000;
/** 결과를 모르는 답을 보낸 창과 똑같은 창이 이만큼 지나도 남아 있으면(답이 안 들어갔거나 같은 것을 또 묻는다) 새 카드를 연다. */
export const SCREEN_UNCLEAR_RETRY_MS = 20_000;

export const TOOL_PERMISSION_OPTIONS: DecisionOption[] = [
  { k: "allow", label: "허용", desc: "이번 한 번만 실행합니다" },
  { k: "deny", label: "거절", desc: "실행하지 않고 팀장에게 알립니다" },
];

/** 훅이 올리는 요청(POST /agent/permission). 도구 입력은 훅이 미리 줄여 보낸다. */
export interface ToolPermissionRequest {
  toolName: string;
  toolInput?: unknown;
  sessionId?: string | null;
  cwd?: string | null;
  permissionMode?: string | null;
  agentId?: string | null;
  /** 0.2.10: "gemini" 면 Antigravity CLI 의 도구 훅(PreToolUse)이 올린 것이다. 없으면 Claude 의 PermissionRequest 훅이다. */
  cli?: string | null;
  /** Gemini: 훅이 정한 도구의 종류(gemini-tool-hook.ts GEMINI_TOOL_KINDS). 서버가 지금 모드에서 agy 가 물을 종류인지 가린다. */
  geminiKind?: string | null;
  /** Gemini: 그 도구 호출의 id(훅 입력 toolCall.id). 기록에만 쓴다. */
  toolCallId?: string | null;
}

/**
 * Gemini(Antigravity CLI) 팀장의 지금 모드. agy 의 PreToolUse 훅은 모든 도구 호출에 와서, 카드를 열지는 '그 모드에서 agy 가 물을 것인가'로 정한다.
 * default: 권한 '매번 묻기'(agentMode "")·plan, 또는 auto 가 들지 않은 실행. accept-edits: 작업 폴더 안 파일 쓰기만 묻지 않는다(사람이 Shift+Tab 으로 고름).
 * auto: agy auto 모드(파일 고치기·샌드박스 안 명령은 묻지 않고, 샌드박스 밖 명령은 agy 의 평가기가 위험한 것만 묻는다).
 * fallback: auto 대신의 모드(accept-edits + 터미널 샌드박스 + proceed-in-sandbox).
 */
export type GeminiEffectiveMode = "default" | "accept-edits" | "auto" | "fallback";
/**
 * 그 모드에서 agy 가 묻는 종류(문서 docs_permissions.md·docs_cli_modes.md, 1.5.14 헤드리스 실측). Claude 와 같은 뜻이 되게 한다:
 * Claude 의 PermissionRequest 는 CLI 가 승인 창을 띄우려 할 때만 오므로, agy 가 창을 띄울 종류만 카드로 연다.
 * - 명령: default·accept-edits 는 매번 묻는다(request-review). auto 는 샌드박스 안이면 묻지 않고, 밖은 agy 의 평가기가 위험한 것만 묻는다:
 *   훅에서는 평가기가 물을지 모르므로 카드를 열지 않고 agy 에 맡긴다(위험한 명령은 오늘처럼 agy 의 창 = 터미널 승인 대기).
 *   fallback 은 평가기가 없어 샌드박스 밖 명령을 늘 묻는다. 모델이 샌드박스 밖을 청한 호출(run_command 의 BypassSandbox: true, 훅이 인자 그대로 싣는다)이
 *   그것이라 카드를 연다(geminiNeedsCard 의 toolInput). 그 칸이 없거나 false 면 샌드박스 안에서 돌아 묻지 않는다.
 * - 작업 공간 안 파일 쓰기: default 만 묻는다(diff 검토). 임시 폴더: auto·fallback 은 묻지 않는다. 그 밖의 폴더·IAMCEO 밖의 연결 도구·웹: 늘 묻는다.
 * 1.5.14 대화형 실측(agy-real, 훅 없이 agy 자기 창): default 는 run_command·write_file(새 파일)·edit_file 을 모두 물었고, accept-edits 는 새 파일을 묻지 않고
 * run_command 는 물었고, auto 는 새 파일·'ls && rm a.txt' 를 묻지 않았다(작업 공간 안). 표의 그 칸들과 같다.
 * 1.5.14 격리 서버 대화형 실측(11-23, 결재함 훅이 붙은 실제 팀장): default 팀장의 run_command·write_file 은 카드로 떴고, auto 팀장(상태줄 cycle_mode auto)의
 * 작업 폴더 안 write_file·명령은 카드 없이 돌았다. auto 에서 agy 의 평가기가 물은 명령 하나를 보았다: 이 Mac 의 서버로 가는 `curl -X POST …/agent/tool`
 * (까닭 'sends a POST request to a pre-existing local … server that was not spawned by the agent'). 명령은 카드를 열지 않는 종류라 그 창(터미널 승인 대기)으로 남았다.
 * UNVERIFIED-INTERACTIVE: auto·accept-edits 의 임시 폴더·작업 공간 밖·웹·연결 도구는 유도하지 못했다. fallback 의 BypassSandbox 명령도 대화형으로는 보지 못했다
 * (근거는 헤드리스 실측과 훅 입력의 인자 목록이다. agy 가 그 호출을 묻지 않으면 대표가 허용한 카드가 같은 명령을 auto_approve 할 뿐이다).
 * 대표가 agy 에 둔 허용 규칙(settings.json permissions.allow)은 보지 않는다: 그 규칙으로 agy 가 묻지 않을 도구에도 카드가 열릴 수 있다(허용하면 그대로 돈다).
 */
const GEMINI_ASKS: Record<GeminiEffectiveMode, ReadonlySet<GeminiToolKind>> = {
  default: new Set(GEMINI_TOOL_KINDS),
  "accept-edits": new Set<GeminiToolKind>(["command", "edit_temp", "edit_outside", "read_temp", "read_outside", "mcp", "web"]),
  auto: new Set<GeminiToolKind>(["edit_outside", "read_outside", "mcp", "web"]),
  fallback: new Set<GeminiToolKind>(["edit_outside", "read_outside", "mcp", "web"]),
};
/** run_command 가 샌드박스 밖에서 돌기를 청했는가(BypassSandbox, docs/spec.md 의 1.5.14 실측 인자). 글 "true" 도 같게 본다(카드를 여는 쪽이 안전하다). */
function geminiBypassesSandbox(toolInput: unknown): boolean {
  if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) return false;
  const value = (toolInput as Record<string, unknown>).BypassSandbox;
  return value === true || typeof value === "string" && value.trim().toLowerCase() === "true";
}
/**
 * 그 모드에서 이 종류의 도구에 결재함 카드를 열 것인가. 모르는 종류는 열지 않는다(agy 의 원래 창으로 둔다).
 * toolInput 은 훅이 올린 인자다: fallback 에서 샌드박스 밖을 청한 명령(BypassSandbox)은 agy 가 묻는 것이라 연다.
 */
export function geminiNeedsCard(kind: string | null | undefined, mode: GeminiEffectiveMode, toolInput?: unknown): boolean {
  if (typeof kind !== "string" || !(GEMINI_TOOL_KINDS as readonly string[]).includes(kind)) return false;
  if (GEMINI_ASKS[mode].has(kind as GeminiToolKind)) return true;
  return mode === "fallback" && kind === "command" && geminiBypassesSandbox(toolInput);
}
/**
 * Gemini 훅이 올린 도구를 카드에 보일 이름·입력으로 바꾼다. call_mcp_tool 은 Claude 와 같은 `mcp__<서버>__<도구>` 와 그 인자로 보인다(연결 도구 카드).
 * 그 밖은 이름 그대로다(run_command·write_file … 은 ACTIONS 에서 '명령 실행'·'파일 쓰기' 등으로 그린다).
 */
export function geminiToolForCard(toolName: string, toolInput: unknown): { toolName: string; toolInput: unknown } {
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  if (toolName === "call_mcp_tool" && typeof input.ServerName === "string" && typeof input.ToolName === "string") {
    const part = (value: string) => value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80) || "_";
    return { toolName: `mcp__${part(input.ServerName)}__${part(input.ToolName)}`, toolInput: input.Arguments ?? {} };
  }
  return { toolName, toolInput };
}
/** 훅이 받는 답. pending 이면 같은 id 로 다시 기다린다. allow·deny 면 CLI 에 그대로 답하고, closed 면 아무것도 출력하지 않는다. */
export interface ToolPermissionPoll { id: string | null; state: "pending" | "allow" | "deny" | "closed"; message?: string }

// ---- 0.3.4: 화면 카드(server/screen-prompt.ts 가 부른다) ----
/** 창에서 읽은 번호 선택지. persistent: '앞으로 묻지 않기' 류. */
export interface ScreenPromptOption { n: number; label: string; persistent?: boolean }
/** 대표의 답. option 은 번호 선택지, key 는 Enter·Esc, text 는 글을 넣고 Enter. */
export type ScreenPromptReply = { kind: "option"; option: number } | { kind: "key"; key: "enter" | "esc" } | { kind: "text"; text: string };
/**
 * 보낸 결과. sent: 보냈고 창이 바뀐 것을 확인 · unclear: 보냈지만(일부라도) 결과를 모름(다시 보내지 않는다) ·
 * changed·gone: 보내기 전에 다시 읽으니 다른 창이거나 창이 없음 · controlled: 대표가 터미널을 잡고 있음 · failed: 보내지 못함. 뒤의 넷은 키를 하나도 보내지 않은 것이다.
 */
export type ScreenPromptOutcome = "sent" | "unclear" | "changed" | "gone" | "controlled" | "failed";
export interface ScreenPromptInput {
  /** 화면 글·터미널 주소·세션 세대로 만든 지문(초읽기 숫자는 뺀다). */
  fingerprint: string;
  /** 화면 글 원문. 가리기와 끝 30줄 자르기는 여기서 한다. */
  screenText: string;
  /** 읽은 번호 선택지. 못 읽었으면 빈 배열이고 카드는 Enter·Esc 를 단추로 낸다. */
  options: ScreenPromptOption[];
  /** 글로 답할 수 있는가. 없으면 선택지를 못 읽은 창만 받는다. */
  acceptsText?: boolean;
  tool?: string | null;
  /** 화면에서 확실히 읽은 명령 전문. */
  command?: string | null;
  /** 0.4.0: 창의 명령이 뜻할 수 있는 글들과 창이 말하는 파일. 카드의 설명(explainText)에만 쓴다. */
  readings?: string[];
  /** 0.4.0: command 는 비었지만 readings 의 첫째가 거의 맞다. */
  likely?: boolean;
  path?: string | null;
  description?: string | null;
  cwd?: string | null;
  /** 창의 내용이 화면 밖으로 잘렸다. Esc 와 denyOptions 만 받는다. */
  truncated?: boolean;
  /** CLI 가 이만큼(초) 뒤 스스로 거절한다고 적었다. 카드에 닫힐 때로 보인다(카드를 닫는 것은 창이 사라질 때다). */
  closesInSec?: number | null;
  /** 거절에 해당하는 번호. */
  denyOptions?: number[];
  /** 지문이 같을 때만 답을 보낸다. 던지면 unclear 로 본다. */
  answer(reply: ScreenPromptReply, fingerprint: string): Promise<ScreenPromptOutcome>;
}

export interface ToolPermissionDeps {
  store: Store;
  /** 이 Mac 의 알림(결재 알림 설정을 따른다). */
  notify(title: string | ServerTextRef, body: string | ServerTextRef): void;
  /** 허용하며 남긴 메모. 훅의 허용 답에는 글을 실을 수 없어, 팀장의 다음 입력으로 보낸다. */
  deliverNote(member: Member, decision: Decision): void;
  /** 답 없이 시간이 지나 닫았는데 팀장이 아직 승인 창 앞이다. */
  stillBlocked?(member: Member): void;
  /** Gemini 팀장의 지금 모드(Orchestrator: 권한 방식·대신하는 모드·상태줄의 cycle_mode). 없으면 default 로 본다(모든 종류에 카드). */
  geminiMode?(member: Member): GeminiEffectiveMode;
  now?(): number;
  ttlMs?: number;
  pollMs?: number;
  goneMs?: number;
  graceMs?: number;
  /** 끊긴 훅을 찾는 주기. 기본 5초. */
  sweepMs?: number;
}

interface Entry {
  id: string;
  memberId: string;
  expiresAt: number;
  /** 지금 기다리는 요청 수. */
  inflight: number;
  /** 두 언어의 대상(답한 뒤의 활동 줄). */
  targets: ToolTargets;
  /** 마지막으로 요청이 들어오거나 끝난 때. */
  lastSeen: number;
  answer: { state: "allow" | "deny"; message?: string } | null;
  closed: boolean;
  /** 화면 카드. 없으면 훅 카드다. */
  screen?: ScreenPromptInput;
  /** 화면 카드의 답을 보내는 중이다. 그동안 다른 답을 받지 않고, 상태 관측으로 닫지 않는다. */
  sending?: boolean;
  /** 이 카드가 열린 뒤 팀장이 승인 창 앞(blocked)으로 관측된 적이 있다. */
  sawBlocked: boolean;
  /**
   * '승인 창이 닫혔으니 터미널에서 먼저 답했다'로 닫을 수 있는 카드인가. Gemini 카드는 아니다: agy 는 훅이 붙잡는 동안 그 호출의 창을 띄우지 않으므로
   * 터미널에서 먼저 답할 수 없고, 같은 팀장의 서브에이전트가 띄운 다른 창(blocked)이 닫힌 것을 이 카드의 답으로 읽으면 안 된다.
   * 1.5.14 대화형 실측(훅 없이): agy 자기 승인 창이 뜨면 OSC 는 blocked·permission(msg 'Approve Bash: …'·'Approve Edit: Write: …'), 상태줄은 agent_state tool_use·
   * tool_confirmation_pending true 다(gemini-screen.ts geminiApprovalDialog). 서버는 그 창에 키를 보내지 않는다(대표가 터미널에서 답한다).
   * 1.5.14 대화형 실측(격리 서버 + 실제 agy, 11-23, 견본 srv-hook-wait.txt): 훅이 카드의 답을 4분 붙잡는 동안 agy 자기 승인 창은 뜨지 않았다. 화면은 '○ Running (pwd)'
   * 와 진행 줄 'Running command...', OSC 는 working, 상태줄 agent_state 는 working(tool_use 아님)이었고, 허용하자 명령이 돌고 턴이 done 으로 끝났다.
   * UNVERIFIED-INTERACTIVE: 훅이 붙잡는 동안 Esc 로 턴을 멈추면 훅이 끊기는지(카드가 '터미널 쪽이 끝남'으로 닫히는지)는 아직 못 봤다.
   */
  terminalAnswerable: boolean;
  grace: ReturnType<typeof setTimeout> | null;
  wake: Set<() => void>;
}

/** 훅의 허용이 듣지 않는, 사람이 직접 답하는 도구. */
const PERSON_ONLY_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

const MAX_TARGET = 600;
const MAX_TARGET_LINES = 12;
const MAX_TITLE_TARGET = 70;
const MAX_ACTION = 60;
/** 0.3.4: 카드 본문에 싣는 내용의 상한. 넘으면 truncated 이고 허용을 받지 않는다. */
const MAX_BODY = 8_000;
/** 가리기 전에 먼저 자르는 길이(긴 입력에서 가리기가 오래 걸리지 않게). 상한보다 넉넉해 잘린 자리의 비밀이 드러나지 않는다. */
const MAX_BODY_RAW = 12_000;
const MAX_DESCRIPTION = 300;
const MAX_SCREEN_LINES = 30;
const MAX_SCREEN_LINE = 400;
const MAX_REPLY_TEXT = 4_000;

/**
 * 0.2.6 Y 리뷰: 서버가 '대상'(target)에 붙이는 말. 한국어는 예전 글자 그대로다. 영어 카드·활동 줄에 한국어 조각이 섞이지 않게
 * 대상을 두 언어로 따로 만들어(langsParam) 카드의 값으로 싣는다. 앱은 화면 언어 쪽을 쓴다.
 */
const FRAGMENTS: Record<TextLang, { more(count: number): string; moreLines(count: number): string; size(count: number): string; noPath: string; empty: string }> = {
  ko: { more: count => `…(${count}자 더 있음)`, moreLines: count => `\n…(${count}줄 더 있음)`, size: count => ` (${count}자)`, noPath: "(경로 없음)", empty: "(내용 없음)" },
  en: { more: count => `… (${count} more characters)`, moreLines: count => `\n… (${count} more lines)`, size: count => ` (${count} characters)`, noPath: "(no path)", empty: "(no content)" },
};

function clip(text: string, max: number, lang: TextLang = "ko"): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join("")}${FRAGMENTS[lang].more(chars.length - max)}`;
}
function clipLines(text: string, maxLines: number, lang: TextLang = "ko"): string {
  const lines = text.split("\n");
  return lines.length <= maxLines ? text : `${lines.slice(0, maxLines).join("\n")}${FRAGMENTS[lang].moreLines(lines.length - maxLines)}`;
}
function oneLine(text: string): string { return text.replace(/\s+/g, " ").trim(); }
/** 활동 줄(300자)의 끝 값. 예전처럼 그 언어의 줄 전체를 300자에서 자른 것과 같게, 머리의 길이를 뺀 만큼 값을 자른다(한국어는 예전 글자 그대로). */
function clipAfter(code: ServerTextCode, action: ServerTextRef, target: string, lang: TextLang = "ko"): string {
  return clip(target, Math.max(1, 300 - Array.from(mustRender(textRef(code, { action, target: "" }), lang)).length), lang);
}
/** 두 언어의 대상. ko 는 예전 글자 그대로, en 은 영어 붙임말. */
export interface ToolTargets { ko: string; en: string }
function activityTarget(code: ServerTextCode, action: ServerTextRef, targets: ToolTargets) {
  return langsParam(clipAfter(code, action, oneLine(targets.ko), "ko"), clipAfter(code, action, oneLine(targets.en), "en"));
}
function str(value: unknown): string | null { return typeof value === "string" && value.trim() ? value : null; }
function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? ""; } catch { return ""; }
}

const ACTIONS: Record<string, string> = {
  Bash: "명령 실행",
  BashOutput: "명령 출력 읽기",
  KillShell: "실행 중인 명령 끝내기",
  KillBash: "실행 중인 명령 끝내기",
  Edit: "파일 고치기",
  MultiEdit: "파일 고치기",
  Write: "파일 쓰기",
  NotebookEdit: "노트북 고치기",
  Read: "파일 읽기",
  Glob: "파일 찾기",
  Grep: "파일 내용 찾기",
  LS: "폴더 보기",
  WebFetch: "웹 페이지 가져오기",
  WebSearch: "웹 검색",
  Task: "하위 작업 맡기기",
  Agent: "하위 작업 맡기기",
  Skill: "스킬 쓰기",
  SlashCommand: "명령어 쓰기",
  // Gemini(Antigravity CLI) 의 도구 이름(훅에 보이는 이름). 같은 '무엇을'로 그린다.
  run_command: "명령 실행",
  write_file: "파일 쓰기",
  write_to_file: "파일 쓰기",
  edit_file: "파일 고치기",
  replace_file_content: "파일 고치기",
  multi_replace_file_content: "파일 고치기",
  sed_file: "파일 고치기",
  notebook_edit: "노트북 고치기",
  read_file: "파일 읽기",
  view_file: "파일 읽기",
  read_url_content: "웹 페이지 가져오기",
  open_browser_url: "웹 페이지 가져오기",
  browser_subagent: "웹 페이지 가져오기",
  search_web: "웹 검색",
  invoke_subagent: "하위 작업 맡기기",
};

/** 도구 입력에서 '어디에'(대상)를 뽑는다. 아직 가리거나 자르지 않은 것이다. whole: 입력 전체(JSON)를 그대로 보이는 도구다. */
function rawTarget(toolName: string, toolInput: unknown, lang: TextLang): { target: string; whole: boolean } {
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  let target: string;
  let whole = false;
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  switch (toolName) {
    case "Bash": target = str(input.command) ?? ""; break;
    case "Write": {
      const size = typeof input.content === "string" && !wasCut(input.content) ? Array.from(input.content).length : null;
      target = `${path ? homeShort(path) : FRAGMENTS[lang].noPath}${size !== null ? FRAGMENTS[lang].size(size) : ""}`;
      break;
    }
    case "Edit": case "MultiEdit": case "NotebookEdit": case "Read": case "LS":
      target = path ? homeShort(path) : ""; break;
    case "Glob": case "Grep":
      target = [str(input.pattern), path ? homeShort(path) : null].filter(Boolean).join(" · "); break;
    case "WebFetch": target = str(input.url) ?? ""; break;
    case "WebSearch": target = str(input.query) ?? ""; break;
    case "Task": case "Agent":
      target = [str(input.subagent_type), str(input.description)].filter(Boolean).join(" · "); break;
    // Gemini(Antigravity CLI) 의 인자 이름(1.5.14 실측: run_command CommandLine·Cwd, write_file Path·Content, edit_file Path, read_file Path).
    case "run_command": target = str(input.CommandLine) ?? ""; break;
    case "write_file": case "write_to_file": {
      const file = str(input.Path) ?? str(input.TargetFile);
      const body = typeof input.Content === "string" ? input.Content : typeof input.CodeContent === "string" ? input.CodeContent : null;
      target = `${file ? homeShort(file) : FRAGMENTS[lang].noPath}${body !== null ? FRAGMENTS[lang].size(Array.from(body).length) : ""}`;
      break;
    }
    case "edit_file": case "replace_file_content": case "multi_replace_file_content": case "sed_file": case "notebook_edit": case "read_file": case "view_file": {
      const file = str(input.Path) ?? str(input.TargetFile) ?? str(input.AbsolutePath) ?? str(input.FilePath);
      target = file ? homeShort(file) : "";
      break;
    }
    case "read_url_content": case "open_browser_url": target = str(input.Url) ?? str(input.url) ?? ""; break;
    case "search_web": target = str(input.query) ?? str(input.Query) ?? ""; break;
    case "invoke_subagent": target = [str(input.TypeName), str(input.Role)].filter(Boolean).join(" · "); break;
    default:
      target = mcp ? `${mcp[2]} ${safeJson(toolInput)}` : safeJson(toolInput);
      whole = true;
  }
  if (!target.trim()) target = clip(safeJson(toolInput), 200, lang) || FRAGMENTS[lang].empty;
  return { target, whole };
}

/**
 * 도구 이름과 입력에서 '무엇을'(action)과 '어디에'(target)를 만든다. target 은 가리고 자른 것이다.
 * lang: 대상에 붙이는 말('(5자)', '…(N자 더 있음)' 등)의 언어. 한국어가 예전 그대로다. action 은 늘 한국어(대조용, 카드는 toolActionRef 로 그린다).
 */
export function describeToolRequest(toolName: string, toolInput: unknown, lang: TextLang = "ko"): { action: string; target: string } {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const action = ACTIONS[toolName] ?? (mcp ? `연결 도구 쓰기(${mcp[1]})` : `도구 쓰기(${toolName})`);
  const target = rawTarget(toolName, toolInput, lang).target.replaceAll(PERMISSION_CUT_MARK, "…");
  return { action: clip(oneLine(action), MAX_ACTION), target: clipLines(clip(redactSecrets(visible(clipRaw(target)), lang), MAX_TARGET, lang), MAX_TARGET_LINES, lang) };
}

/** 명령을 돌리는 도구와 그 명령이 든 칸. */
const COMMAND_FIELDS: Record<string, string> = { Bash: "command", run_command: "CommandLine" };

/** 훅이 보내기 전에 자른 값인가. 훅은 표지를 붙인다. 0.3.3 까지의 Gemini 훅(이미 떠 있는 세션)은 4000자 뒤에 '…'만 붙인다. */
function wasCut(value: unknown): boolean {
  if (typeof value === "string") return value.includes(PERMISSION_CUT_MARK) || value.length === 4_001 && value.endsWith("…");
  if (Array.isArray(value)) return value.some(wasCut);
  return !!value && typeof value === "object" && Object.entries(value).some(([key, item]) => key === PERMISSION_CUT_MARK || wasCut(item));
}
function clipRaw(text: string): string {
  // 글자 하나가 최대 두 칸이라, 이 길이 안이면 풀어 세지 않아도 된다.
  return text.length <= MAX_BODY_RAW ? text : Array.from(text.slice(0, MAX_BODY_RAW * 2)).slice(0, MAX_BODY_RAW).join("");
}

/** 고치는 도구가 지울 글·넣을 글을 담는 칸과, 그런 묶음의 목록. 뒤의 것은 Gemini(Antigravity CLI)의 이름이다. */
const OLD_KEYS = ["old_string", "TargetContent"], NEW_KEYS = ["new_string", "new_source", "content", "Content", "CodeContent", "ReplacementContent"], LIST_KEYS = ["edits", "ReplacementChunks"];
const EDITING_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content", "sed_file", "notebook_edit"]);
/** 바뀌는 내용: 빠지는 줄 '- ', 더하는 줄 '+ ', 앞뒤의 같은 줄 '  '. */
function changeLines(input: Record<string, unknown>): string[] {
  const text = (keys: string[]) => { const key = keys.find(one => typeof input[one] === "string"); return key ? (input[key] as string).split("\n") : []; };
  const before = text(OLD_KEYS), after = text(NEW_KEYS), least = Math.min(before.length, after.length);
  let head = 0, tail = 0;
  while (head < least && before[head] === after[head]) head++;
  while (tail < least - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const lines = [...before.slice(0, head).map(line => `  ${line}`), ...before.slice(head, before.length - tail).map(line => `- ${line}`),
    ...after.slice(head, after.length - tail).map(line => `+ ${line}`), ...before.slice(before.length - tail).map(line => `  ${line}`)];
  for (const key of LIST_KEYS) if (Array.isArray(input[key])) for (const item of input[key] as unknown[]) {
    const one = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : null;
    lines.push("", ...(one ? [...changeLines(one), ...restLines(one, "", true)] : [safeJson(item)]));
  }
  return lines;
}
/** 대상에 나오지 않은 나머지 입력을 `이름: 값` 으로. 빈 값과 꺼 둔 선택(false)은 뺀다. */
function restLines(input: Record<string, unknown>, target: string, editing: boolean): string[] {
  const shown = new Set([target, target.replace(/ \(\d+(?:자| characters)\)$/, ""), ...target.split(" · ")]);
  return Object.entries(input).flatMap(([key, value]) => {
    if (value === null || value === undefined || value === false || value === "") return [];
    if (editing && ([...OLD_KEYS, ...NEW_KEYS].includes(key) && typeof value === "string" || LIST_KEYS.includes(key) && Array.isArray(value))) return [];
    if (typeof value === "string") return shown.has(value) || shown.has(homeShort(value)) ? [] : [`${key}: ${value}`];
    return [`${key}: ${safeJson(value)}`];
  });
}

/**
 * 0.3.4: 카드 본문에 그대로 보일 내용(명령이면 명령 전문, 아니면 대상·바뀌는 내용·나머지 입력). 비밀 값만 가리고 8000자까지 싣는다.
 * truncated 면 대표가 다 볼 수 없는 부분이 있다.
 */
export interface ToolBody {
  targets: ToolTargets; command: string | null; truncated: boolean;
  /** 비밀로 보여 가린 곳의 수. */
  masked: number;
  /** 가리거나 자르기 전의 명령에서 찾은 지우는(또는 되돌리기 어려운) 낱말. */
  deletes: string | null;
  /** deletes 가 지우는 낱말이 아니라 되돌리기 어려운 명령(git reset --hard 등)이다. */
  irreversible: boolean;
}
export function describeToolBody(toolName: string, toolInput: unknown): ToolBody {
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  const field = COMMAND_FIELDS[toolName];
  const command = field ? str(input[field]) : null;
  let truncated = false, masked = 0;
  const body = (lang: TextLang): string => {
    const { target, whole } = rawTarget(toolName, toolInput, lang), editing = EDITING_TOOLS.has(toolName);
    const full = command !== null || whole ? target : [target, ...(editing ? changeLines(input) : []), ...restLines(input, target, editing)].join("\n");
    const shown = maskSecrets(visible(clipRaw(full.replaceAll(PERMISSION_CUT_MARK, "…"))), lang);
    if (wasCut(command ?? toolInput) || Array.from(full).length > MAX_BODY_RAW || Array.from(shown.text).length > MAX_BODY) truncated = true;
    masked = shown.masked;
    return clip(shown.text, MAX_BODY, lang);
  };
  const targets = { ko: body("ko"), en: body("en") };
  const risk = command === null ? null : riskyWord(command);
  return { targets, command: command === null ? null : targets.ko, truncated, masked, deletes: risk?.word ?? null, irreversible: risk?.undo ?? false };
}

/** 파일 하나를 다루는 도구의 경로 칸(rawTarget 과 같은 차례). */
const FILE_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "Read", "write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content", "sed_file", "notebook_edit", "read_file", "view_file"]);
const PATH_FIELDS = ["file_path", "notebook_path", "path", "Path", "TargetFile", "AbsolutePath", "FilePath"];
/**
 * 0.5.0: 카드 제목의 대상. 긴 경로를 앞에서부터 보이면 가장 중요한 파일 이름이 잘린다. 맡은 폴더 안의 파일은 그 폴더를 빼고, 그래도 길면 가운데를 줄인다.
 * 본문과 '어디에'(target)에는 온전한 경로가 그대로 있다. '..' 가 든 경로는 어디인지 헷갈리지 않게 줄이지 않는다.
 */
export function titleTargets(toolName: string, toolInput: unknown, cwd: string | null, targets: ToolTargets): ToolTargets {
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  const path = FILE_TOOLS.has(toolName) ? PATH_FIELDS.map(key => str(input[key])).find(value => value !== null) ?? null : null;
  if (!path || wasCut(path) || path.split("/").includes("..")) return targets;
  const root = cwd?.replace(/\/+$/, ""), inside = !!root && path.startsWith(`${root}/`), shown = homeShort(path);
  const short = (lang: TextLang): string => {
    const target = targets[lang];
    // 가리거나 자른 대상은 그대로 둔다: 가린 글이 제목에서 드러나지 않게.
    if (!target.startsWith(shown)) return target;
    const rest = target.slice(shown.length), room = MAX_TITLE_TARGET - Array.from(rest).length;
    const name = inside ? path.slice(root!.length + 1) : shown, chars = Array.from(name);
    if (chars.length <= room) return name + rest;
    const file = Array.from(`/${name.split("/").at(-1)!}`), head = room - file.length - 1;
    if (head > 0) return `${chars.slice(0, head).join("")}…${file.join("")}${rest}`;
    // 파일 이름만으로도 길다: 앞과 끝(확장자)을 남긴다.
    const half = Math.floor((room - 1) / 2);
    return `${file.slice(1, 1 + half).join("")}…${file.slice(-half).join("")}${rest}`;
  };
  return { ko: short("ko"), en: short("en") };
}

/** 두 언어의 대상(ko 는 describeToolRequest 그대로). */
export function describeToolTargets(toolName: string, toolInput: unknown): ToolTargets {
  return { ko: describeToolRequest(toolName, toolInput, "ko").target, en: describeToolRequest(toolName, toolInput, "en").target };
}

/** 마크다운 코드 블록 울타리. 내용 안의 가장 긴 ` 줄보다 길게 둔다. */
function fence(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), m => m[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** 카드 본문의 마지막 줄. 선택 없이 메모만 보낸 답은 거절이다(answer). */
export const TOOL_PERMISSION_NOTE_ONLY = "허용·거절 가운데 하나를 고르세요. 메모만 보내면 거절로 처리합니다.";

/** 0.2.6 Y: 도구 이름의 '무엇을' 코드(shared/server-text.ts tool.action.*). 한국어로 그리면 ACTIONS 와 같다. */
const ACTION_CODES: Record<string, ServerTextCode> = {
  Bash: "tool.action.bash", BashOutput: "tool.action.bash_output", KillShell: "tool.action.kill_shell", KillBash: "tool.action.kill_shell",
  Edit: "tool.action.edit", MultiEdit: "tool.action.edit", Write: "tool.action.write", NotebookEdit: "tool.action.notebook_edit",
  Read: "tool.action.read", Glob: "tool.action.glob", Grep: "tool.action.grep", LS: "tool.action.ls", WebFetch: "tool.action.web_fetch",
  WebSearch: "tool.action.web_search", Task: "tool.action.task", Agent: "tool.action.task", Skill: "tool.action.skill", SlashCommand: "tool.action.slash_command",
  // Gemini(Antigravity CLI): 기존 코드에 잇는다(새 글 코드·앱 변경 없음).
  run_command: "tool.action.bash", write_file: "tool.action.write", write_to_file: "tool.action.write", edit_file: "tool.action.edit", replace_file_content: "tool.action.edit",
  multi_replace_file_content: "tool.action.edit", sed_file: "tool.action.edit", notebook_edit: "tool.action.notebook_edit", read_file: "tool.action.read", view_file: "tool.action.read",
  read_url_content: "tool.action.web_fetch", open_browser_url: "tool.action.web_fetch", browser_subagent: "tool.action.web_fetch", search_web: "tool.action.web_search", invoke_subagent: "tool.action.task",
};
export function toolActionRef(toolName: string): ServerTextRef {
  const known = ACTION_CODES[toolName];
  if (known) return textRef(known);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const [code, clipped, key, raw] = mcp ? ["tool.action.mcp", "tool.action.mcp_clipped", "server", mcp[1]!] as const : ["tool.action.other", "tool.action.other_clipped", "tool", toolName] as const;
  // 0.2.6 Y 리뷰: 예전 '무엇을'은 한국어 문장을 한 줄로 펴(oneLine) 60자에서 잘랐다(clip). 코드로 그려도 한국어는 그 글자 그대로가 되게
  // 값을 펴고, 한국어 문장이 60자를 넘으면 잘린 앞부분과 잘려 나간 글자 수를 값으로 싣는다(값 앞 머리는 '연결 도구 쓰기(' 9자, '도구 쓰기(' 6자).
  const value = raw.replace(/\s+/g, " ");
  const whole = Array.from(mustRender(textRef(code, { [key]: value }), "ko")).length;
  if (whole <= MAX_ACTION) return textRef(code, { [key]: value });
  const head = Array.from(SERVER_TEXTS[code].ko.slice(0, SERVER_TEXTS[code].ko.indexOf(`{${key}}`))).length;
  return textRef(clipped, { [key]: Array.from(value).slice(0, MAX_ACTION - head).join(""), count: String(whole - MAX_ACTION) });
}

/** 카드 글의 공통 값: 울타리·폴더·직원의 설명·지우는 명령인지·가린 곳의 수·다 보이지 않음. */
function cardParts(info: ToolPermissionInfo, body: ToolTargets, word: string | null) {
  return {
    // 울타리는 내용 안의 가장 긴 ` 줄로 정한다. 두 언어의 내용은 붙임말이 달라 따로 정한다.
    bar: langsParam(fence(body.ko), fence(body.en)),
    body: langsParam(body.ko, body.en),
    folderLine: info.cwd ? textRef("card.tool_permission.folder", { folder: homeShort(info.cwd) }) : "",
    aboutLine: info.description ? textRef("card.tool_permission.about", { description: info.description }) : "",
    maskedLine: info.masked ? textRef("card.tool_permission.masked", { count: String(info.masked) }) : "",
    deletesLine: info.deletes === undefined ? "" : info.deletes ? textRef(info.irreversible ? "card.tool_permission.irreversible" : "card.tool_permission.deletes", { word: word ?? "" })
      : textRef(info.truncated ? "card.tool_permission.deletes_unseen" : "card.tool_permission.deletes_none"),
  };
}
const shortTitle = (targets: ToolTargets) => langsParam(clip(oneLine(targets.ko), MAX_TITLE_TARGET, "ko"), clip(oneLine(targets.en), MAX_TITLE_TARGET, "en"));

/**
 * 훅 카드의 글 코드(0.3.4 부터 card.tool_permission.ask). 제목은 `<무엇을>: <대상 한 줄>`, 본문은 왜 묻는지·지우는 명령인지·내용 전문·남은 시간이다.
 * 옛 앱은 이 코드를 몰라 서버가 보고 언어로 그린 문장을 그대로 보인다. 그 전의 카드는 저장된 코드(card.tool_permission)로 남아 있다.
 */
export function toolPermissionCardTexts(member: Pick<Member, "name">, info: ToolPermissionInfo, ttlMs: number, body: ToolTargets = { ko: info.target, en: info.target }, word: string | null = info.command ? deletingWord(info.command) : null, title: ToolTargets = body) {
  const parts = cardParts(info, body, word);
  return {
    text: textRef("card.tool_permission.ask", { name: member.name, action: toolActionRef(info.tool), titleTarget: shortTitle(title), bar: parts.bar, target: parts.body,
      folderLine: parts.folderLine, aboutLine: parts.aboutLine, why: info.reasonText ?? textRef("card.tool_permission.why_ask"), deletesLine: parts.deletesLine, maskedLine: parts.maskedLine,
      cutLine: info.truncated ? textRef("card.tool_permission.cut") : "", minutes: String(Math.max(1, Math.round(ttlMs / 60_000))) }),
    options: {
      allow: { label: textRef("card.tool_permission.allow"), desc: textRef("card.tool_permission.allow_desc") },
      deny: { label: textRef("card.tool_permission.deny"), desc: textRef("card.tool_permission.deny_desc") },
    },
  };
}

/** 왜 묻는지. 훅은 CLI 가 창을 띄우려 할 때만 오므로, 묻지 않기 팀장의 명령이면 삭제 안전 확인이다(2.1.356 실측). */
function reasonRef(permissionMode: string | null | undefined, isCommand: boolean, toolInput: unknown): ServerTextRef {
  const why = permissionMode === "bypassPermissions" ? textRef(isCommand ? "card.tool_permission.why_delete_guard" : "card.tool_permission.why_safety")
    : textRef(permissionMode === "auto" ? "card.tool_permission.why_safety" : "card.tool_permission.why_ask");
  const unsandboxed = isCommand && (geminiBypassesSandbox(toolInput) || (toolInput as Record<string, unknown>).dangerouslyDisableSandbox === true);
  return unsandboxed ? textRef("card.tool_permission.why_unsandboxed", { why }) : why;
}

/** 0.4.0: 훅 카드의 '무엇에 대한 승인인지'. 가리거나 자르기 전의 입력으로 판정하고, 이름은 가린 글에 보이는 것만 쓴다(permission-explain.ts). */
function explainRequest(toolName: string, toolInput: unknown, cwd: string | null): Explanation {
  const field = COMMAND_FIELDS[toolName], command = field && toolInput && typeof toolInput === "object" ? str((toolInput as Record<string, unknown>)[field]) : null;
  return command === null ? explainTool(toolName, toolInput, { cwd }) : explainCommand(command, { cwd, cut: wasCut(command) });
}
/** 카드의 '지우는 명령' 판정. 글자 찾기(riskyWord)가 놓친 일을 설명이 찾았으면 그 일로 말한다: 두 줄이 서로 다른 말을 하지 않게. */
function risks(body: ToolBody | null, explained: Explanation): { word: string | null; fields: Pick<ToolPermissionInfo, "deletes" | "irreversible"> } {
  const word = body?.deletes ?? explained.risk?.word ?? null, undo = body?.deletes != null ? body.irreversible : explained.risk?.undo ?? false;
  // 명령을 다 읽지 못한 화면 카드는 지우는 일을 보았을 때만 말한다. 못 보았다고 없다고 하지 않는다.
  return { word, fields: { ...(body?.command != null || word !== null ? { deletes: word !== null } : {}), ...(undo ? { irreversible: true } : {}) } };
}

/** 직원이 쓴 설명 한 줄. */
function describeLine(text: string, lang: TextLang): string { return clip(oneLine(redactSecrets(visibleText(clipRaw(text)), lang)), MAX_DESCRIPTION, lang); }

/** '앞으로 묻지 않기' 류 선택지의 글. 화면 쪽이 표시하지 않아도 여기서 한 번 더 본다. */
const PERSISTENT_LABEL = /don['’]?t ask|do not ask|always allow|allow all|always approve|(?:this|the) session|앞으로|항상 허용/i;
/** 화면 아랫부분: 비밀을 가리고(접힌 줄은 이어서 본다) 끝 30줄만. masked 는 그 안의 가린 곳, pieces 는 가린 글 조각이다. */
function readScreen(text: string): { text: string; masked: number; pieces: string[] } {
  const screen = maskScreen(visibleText(text.split("\n").slice(-200).map(line => line.trimEnd()).join("\n").trimEnd()).split("\n"), MAX_SCREEN_LINES);
  return { ...screen, text: screen.lines.map(line => clip(line, MAX_SCREEN_LINE)).join("\n").replace(/^\n+/, "") };
}
export function screenTail(text: string): string { return readScreen(text).text; }
const squash = (text: string) => text.replace(/[\s│┃]+/g, "");
/** 화면 카드에 명령이 빠짐없이 이어서 보이는가. */
function showsWhole(screen: string, command: string): boolean { return squash(screen).includes(squash(command)); }
/** 훅이 올린 도구가 화면 카드의 창과 같은 것인가. 선택지를 못 읽은 창은 같은 것으로 본다(훅은 창이 뜰 때 온다). */
function sameWindow(screen: ScreenPromptInput, toolName: string, toolInput: unknown): boolean {
  if (!screen.options.length) return true;
  const input = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : {};
  const command = COMMAND_FIELDS[toolName] ? str(input[COMMAND_FIELDS[toolName]!]) : null, seen = squash(screen.screenText);
  if (command !== null) {
    const asked = squash(command);
    if (screen.command) return squash(screen.command) === asked;
    // 위나 아래가 화면 밖일 수 있어 긴 명령은 앞뒤 가운데 하나만 보여도 된다.
    return seen.includes(asked) || asked.length > 60 && (seen.includes(asked.slice(0, 60)) || seen.includes(asked.slice(-60)));
  }
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path) ?? str(input.Path) ?? str(input.TargetFile);
  const needle = path?.split("/").findLast(Boolean) ?? /^mcp__.+?__(.+)$/.exec(toolName)?.[1] ?? str(input.url) ?? str(input.query) ?? toolName;
  return seen.includes(squash(needle));
}

/** 대표가 거절했을 때 CLI 가 AI 에게 전하는 글. */
export function denyMessage(note: string | null): string {
  return note ? `대표가 결재함에서 거절했습니다. 대표 메모: "${note.replace(/\s+/g, " ").trim().slice(0, 1500)}"` : "대표가 결재함에서 거절했습니다.";
}

const SCREEN_CLOSED = {
  closed: "card.tool_permission.closed_screen_gone", changed: "card.tool_permission.closed_screen_changed",
  gone: "card.tool_permission.closed_terminal_ended", stopped: "card.tool_permission.closed_server_stopped",
} as const satisfies Record<string, ServerTextCode>;

/** 서버가 멈추거나 다시 뜨며 카드를 닫은 까닭. */
const RESTART_CLOSED: ReadonlySet<string> = new Set<ServerTextCode>(["card.tool_permission.closed_restart", "card.tool_permission.closed_server_stopped"]);

/** 대표의 답을 터미널에 보낼 것으로 바꾼다. 다 보이지 않는 창에는 거절만 보낸다. */
function screenReply(screen: ScreenPromptInput, choice: string | null, note: string | null): ScreenPromptReply {
  if (!choice && !screen.acceptsText) throw new ApiError(400, "선택지를 하나 골라 주세요", "tool_permission_choice_required");
  const option = choice?.startsWith("opt") ? Number(choice.slice(3)) : null;
  if (screen.truncated && choice !== "esc" && !(option !== null && screen.denyOptions?.includes(option)))
    throw new ApiError(409, "내용이 길어 다 보이지 않아 여기서는 허용할 수 없습니다. 거절하거나 터미널에서 직접 답해 주세요", "tool_permission_truncated");
  if (option !== null) return { kind: "option", option };
  if (choice) return { kind: "key", key: choice === "esc" ? "esc" : "enter" };
  // 터미널에 넣을 글은 한 줄이다. 줄바꿈은 Enter 로 읽히므로 빈칸으로 바꾼다.
  const text = note!.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  if (!text) throw new ApiError(400, "선택지나 메모가 필요합니다", "decision_answer_empty");
  if (Array.from(text).length > MAX_REPLY_TEXT) throw new ApiError(400, "글이 너무 깁니다. 4000자 안으로 줄여 주세요", "tool_permission_text_too_long");
  return { kind: "text", text };
}

export class ToolPermissions {
  private readonly entries = new Map<string, Entry>();
  /** 팀장별 마지막 답 시각(알림 조용히 하기). */
  private readonly answeredAt = new Map<string, { at: number; hook: boolean }>();
  /** 화면 카드로 답을 보낸 팀장의 마지막 지문. 창이 풀린 것으로 보이면(blocked 아님) 잊는다. */
  private readonly lastSent = new Map<string, { fingerprint: string; at: number; unclear: boolean }>();
  /** 터미널에 넣은 글 답(카드 id → 글의 지문). 글은 비밀번호일 수 있어 저장하지 않고, 같은 답의 재전송만 이것으로 가린다. */
  private readonly typed = new Map<string, string>();
  private readonly typedSalt = randomBytes(16);
  private readonly sweeper: ReturnType<typeof setInterval>;
  private disposed = false;

  constructor(private readonly deps: ToolPermissionDeps) {
    this.sweeper = setInterval(() => this.sweep(), deps.sweepMs ?? 5_000);
    this.sweeper.unref?.();
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private get ttl(): number { return this.deps.ttlMs ?? TOOL_PERMISSION_TTL_MS; }
  private get pollMs(): number { return this.deps.pollMs ?? TOOL_PERMISSION_POLL_MS; }
  private get goneMs(): number { return this.deps.goneMs ?? TOOL_PERMISSION_GONE_MS; }
  private get graceMs(): number { return this.deps.graceMs ?? TOOL_PERMISSION_TERMINAL_GRACE_MS; }

  /** 서버가 시작할 때: 지난 실행이 남긴 열린 카드를 닫는다(그 훅은 이미 끊겼다). 닫은 수를 돌려준다. */
  closeLeftovers(): number {
    let closed = 0;
    for (const decision of this.deps.store.listOpenToolPermissions()) {
      if (this.entries.has(decision.id)) continue;
      if (this.closeRow(decision.id, textRef("card.tool_permission.closed_restart"))) closed++;
    }
    return closed;
  }

  /** 이 팀장에게 대표의 답을 기다리는 카드가 열려 있다(답했거나 닫힌 카드는 빼고). 전달 펌프의 판정(tool_permission)이 쓴다. */
  waiting(memberId: string): boolean {
    for (const entry of this.entries.values()) if (entry.memberId === memberId && !entry.closed && !entry.answer) return true;
    return false;
  }

  /** 이 팀장에게 열린 카드가 있거나 방금 답했다. 그동안 '승인 대기' 알림을 따로 내지 않는다. */
  covers(memberId: string): boolean {
    if (this.waiting(memberId)) return true;
    const answered = this.answeredAt.get(memberId);
    return answered !== undefined && this.now() - answered.at < ANSWERED_QUIET_MS;
  }

  /** 훅의 첫 요청. 카드를 열고 한 번 기다린다. */
  async request(member: Member, input: ToolPermissionRequest, signal?: AbortSignal): Promise<ToolPermissionPoll> {
    const { store } = this.deps;
    if (this.disposed || signal?.aborted) return { id: null, state: "closed" };
    const project = store.getProject(member.projectId);
    // 보관한 프로젝트의 카드는 화면에 없고 답도 409 다. 띄우지 않고 터미널의 원래 승인 창으로 둔다.
    // 설정의 권한 방식은 보지 않는다: 훅이 불렸다는 것은 CLI 가 지금 묻고 있다는 뜻이다.
    if (!project || project.archived) return { id: null, state: "closed" };
    // 사람이 터미널에서 직접 골라야 하는 도구(질문 창·계획 확정)는 CLI 가 훅의 허용을 받지 않는다. 카드를 띄우지 않는다.
    if (PERSON_ONLY_TOOLS.has(input.toolName)) return { id: null, state: "closed" };
    // Gemini: 훅은 모든 도구 호출에 온다. 지금 모드에서 agy 가 물을 종류일 때만 카드를 연다(아니면 훅은 판정 없이 끝나 agy 가 정한다).
    const gemini = input.cli === "gemini";
    if (gemini) {
      if (member.cli !== "gemini" || !geminiNeedsCard(input.geminiKind, this.deps.geminiMode?.(member) ?? "default", input.toolInput)) return { id: null, state: "closed" };
      input = { ...input, ...geminiToolForCard(input.toolName, input.toolInput) };
    }
    // Y: '무엇을'·대상은 보고 언어로 적는다(한국어면 예전과 같다). 카드의 글은 코드로 넘겨 저장소가 보고 언어로 그린다.
    const lang = store.reportLang();
    // 훅이 늦게 왔다: 같은 창을 화면에서 읽어 이미 카드로 올렸다. 답을 터미널에 보내는 중이면 훅은 물러나고, 아니면 이 훅 카드가 이어받는다(카드는 한 장, 알림은 한 번).
    const taken = [...this.entries.values()].find(entry => entry.memberId === member.id && !entry.closed && entry.screen && sameWindow(entry.screen, input.toolName, input.toolInput));
    if (taken?.sending) return { id: null, state: "closed" };
    if (taken) this.close(taken, textRef("card.tool_permission.closed_replaced"));
    const targets = describeToolTargets(input.toolName, input.toolInput);
    const body = describeToolBody(input.toolName, input.toolInput);
    const target = targets[lang];
    const cwd = str(input.cwd) ?? member.cwd ?? null;
    // 훅의 폴더(cwd)는 AI 가 cd 한 곳이라 쓰지 않는다: 밖에 나가 있으면 제목과 알림에서 어디의 파일인지가 사라진다.
    const title = titleTargets(input.toolName, input.toolInput, member.cwd ?? null, targets);
    const expiresAt = this.now() + this.ttl;
    // 코드가 이미 예전 60자 자르기를 담는다(toolActionRef). 한국어로 그리면 예전 clip(oneLine(action), 60) 과 같다.
    const actionRef = toolActionRef(input.toolName);
    const reasonText = reasonRef(input.permissionMode, body.command !== null, input.toolInput);
    const written = input.toolInput && typeof input.toolInput === "object" ? str((input.toolInput as Record<string, unknown>).description) : null;
    const explained = explainRequest(input.toolName, input.toolInput, cwd), risk = risks(body, explained);
    const info: ToolPermissionInfo = { tool: clip(input.toolName, 200, lang), action: store.renderText(actionRef), target, cwd, expiresAt: new Date(expiresAt).toISOString(),
      source: "hook", truncated: body.truncated, masked: body.masked, reason: store.renderText(reasonText), reasonText, explainText: explained.ref,
      ...(body.command === null ? { body: body.targets[lang] } : { command: body.targets[lang], ...risk.fields, ...(written ? { description: describeLine(written, lang) } : {}) }) };
    const decision = store.createToolPermissionDecision({ projectId: member.projectId, memberId: member.id, who: member.name, title: "", options: TOOL_PERMISSION_OPTIONS, toolPermission: info,
      texts: toolPermissionCardTexts(member, info, this.ttl, body.targets, body.command === null ? null : risk.word, body.command === null ? title : body.targets), ...(taken ? { continues: taken.id } : {}) });
    const entry: Entry = { id: decision.id, memberId: member.id, expiresAt, inflight: 0, targets, lastSeen: this.now(), answer: null, closed: false,
      sawBlocked: member.status === "blocked", terminalAnswerable: !gemini, grace: null, wake: new Set() };
    this.entries.set(decision.id, entry);
    store.appendActivity(member.id, "system", textRef("activity.tool_requested", { action: actionRef, target: activityTarget("activity.tool_requested", actionRef, targets) }));
    if (!taken) this.deps.notify(textRef("notice.tool_permission.title", { name: member.name }), textRef("card.tool_permission.title", { action: actionRef, titleTarget: oneLine(title[lang]) }));
    return this.waitOn(entry, signal);
  }

  /** 훅의 다음 기다림. 모르는 카드(서버 재시작 등)는 닫힌 것으로 답하고, 열려 있으면 닫는다. */
  async wait(member: Member, id: string, signal?: AbortSignal): Promise<ToolPermissionPoll> {
    const entry = this.entries.get(id);
    // 화면 카드는 훅의 것이 아니다. 직원의 열쇠로 기다리다 끊어 카드를 닫을 수 없게 한다.
    if (entry?.screen || !entry && this.deps.store.getDecision(id)?.toolPermission?.source === "screen") throw new ApiError(403, "도구 승인 요청은 대표만 답할 수 있습니다", "tool_permission_owner_only");
    if (!entry) {
      const decision = this.deps.store.getDecision(id);
      if (decision?.kind === "tool_permission" && decision.memberId === member.id && decision.status === "open") this.closeRow(id, textRef("card.tool_permission.closed_cut"));
      return { id, state: "closed" };
    }
    if (entry.memberId !== member.id) throw new ApiError(403, "다른 팀장의 승인 요청입니다", "decision_not_own");
    return this.waitOn(entry, signal);
  }

  private result(entry: Entry): ToolPermissionPoll | null {
    if (entry.answer) {
      // 훅에 답을 건넸다. 더는 기다릴 일이 없다.
      this.entries.delete(entry.id);
      return { id: entry.id, state: entry.answer.state, ...(entry.answer.message ? { message: entry.answer.message } : {}) };
    }
    if (entry.closed) return { id: entry.id, state: "closed" };
    return null;
  }

  private async waitOn(entry: Entry, signal?: AbortSignal): Promise<ToolPermissionPoll> {
    const ready = this.result(entry);
    if (ready) return ready;
    entry.inflight++;
    entry.lastSeen = this.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wake: (() => void) | null = null;
    const onAbort = () => wake?.();
    try {
      await new Promise<void>(resolve => {
        wake = resolve;
        entry.wake.add(resolve);
        timer = setTimeout(resolve, Math.max(0, Math.min(this.pollMs, entry.expiresAt - this.now())));
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) resolve();
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (wake) entry.wake.delete(wake);
      signal?.removeEventListener("abort", onAbort);
      entry.inflight--;
      entry.lastSeen = this.now();
    }
    // 훅이 끊겼다(CLI 가 훅을 거두었거나 턴이 멈췄다). 받을 이가 없으니 답을 건네지 않고 닫는다.
    if (signal?.aborted && !entry.answer) {
      this.close(entry, textRef("card.tool_permission.closed_terminal_side_ended"));
      return { id: entry.id, state: "closed" };
    }
    const done = this.result(entry);
    if (done) return done;
    if (this.now() >= entry.expiresAt) {
      this.expire(entry);
      return { id: entry.id, state: "closed" };
    }
    return { id: entry.id, state: "pending" };
  }

  /**
   * 대표의 답(POST /api/decisions/:id/answer 의 도구 승인 카드). 같은 답의 재전송·다른 답은 http.ts 가 먼저 거른다(checkAnswer).
   * 선택 없이 메모만 보내면 거절로 본다: 대표가 분명히 허용하지 않은 도구는 실행하지 않는다.
   */
  answer(decisionId: string, req: AnswerReq): Decision {
    const { store } = this.deps;
    const { decision, choice, note, entry } = this.openCard(decisionId, req);
    if (entry.screen) throw new ApiError(501, "도구 승인 요청을 지원하지 않습니다", "tool_permission_unsupported");
    // 다 보이지 않는 카드는 허용할 수 없다(앱도 단추를 잠근다. 옛 앱은 여기서 막힌다).
    if (choice === "allow" && decision.toolPermission?.truncated) throw new ApiError(409, "내용이 길어 다 보이지 않아 여기서는 허용할 수 없습니다. 거절하거나 터미널에서 직접 답해 주세요", "tool_permission_truncated");
    const state = choice === "allow" ? "allow" : "deny";
    const answered = store.answerToolPermission(decisionId, { choice, note });
    entry.answer = state === "allow" ? { state } : { state, message: denyMessage(note) };
    if (entry.grace) { clearTimeout(entry.grace); entry.grace = null; }
    this.answeredAt.set(entry.memberId, { at: this.now(), hook: true });
    for (const wake of [...entry.wake]) wake();
    const member = store.getMember(entry.memberId);
    if (member) {
      const info = decision.toolPermission;
      if (info) {
        const code = state === "allow" ? "activity.tool_allowed" : "activity.tool_denied";
        const actionRef = toolActionRef(info.tool);
        store.appendActivity(member.id, "system", textRef(code, { action: actionRef, target: activityTarget(code, actionRef, entry.targets) }));
      } else store.appendActivity(member.id, "system", textRef(state === "allow" ? "activity.tool_allowed_plain" : "activity.tool_denied_plain"));
      if (state === "allow" && note) this.deps.deliverNote(member, answered);
    }
    return answered;
  }

  /** 답할 수 있는 카드인가를 본다(훅·화면 공통). 기다리는 쪽이 없으면 카드를 닫고 409 다. */
  private openCard(decisionId: string, req: AnswerReq): { decision: Decision; choice: string | null; note: string | null; entry: Entry } {
    const decision = this.deps.store.requireDecision(decisionId);
    if (decision.kind !== "tool_permission") throw new ApiError(400, "도구 승인 카드가 아닙니다", "tool_permission_only");
    if (decision.status !== "open") throw new ApiError(409, "이미 닫혔거나 대표가 답한 결재입니다", "decision_closed");
    if (req.expectedVersion && req.expectedVersion !== decision.updatedAt) throw new ApiError(409, "결재가 변경되었습니다. 새로 불러온 뒤 다시 답하세요", "decision_changed");
    const choice = req.choice?.trim() || null;
    const note = req.note?.trim() || null;
    if (!choice && !note) throw new ApiError(400, "선택지나 메모가 필요합니다", "decision_answer_empty");
    if (choice && !decision.options.some(option => option.k === choice)) throw new ApiError(400, `없는 선택지입니다: ${choice}`, "decision_option_unknown");
    const entry = this.entries.get(decisionId);
    if (!entry || entry.closed) {
      // 기다리던 훅이 없다(서버 재시작 등). 답해도 CLI 에 닿지 않으니 카드를 닫고 알린다.
      this.closeRow(decisionId, textRef("card.tool_permission.closed_already_over"));
      throw new ApiError(409, "승인 요청이 이미 끝났습니다. 터미널의 승인 창에서 답해 주세요", "tool_permission_gone");
    }
    return { decision, choice, note, entry };
  }

  // ---- 0.3.4: 화면 카드 ----
  /**
   * 서버가 화면에서 읽은 확인 창을 카드로 연다. 같은 지문의 카드가 열려 있으면 그 카드를 돌려주고, 다른 지문이면 옛 카드를 닫고 새로 연다.
   * null: 훅 카드가 맡고 있거나 방금 훅 카드로 답함, 같은 창에 방금 답을 보냄, 보관한 프로젝트, 서버가 멈추는 중.
   * 결과를 모르는 답을 보낸 창이 20초 넘게 그대로면 그 사실을 적은 새 카드를 연다(답이 안 들어갔거나 같은 것을 또 묻는 것이다).
   */
  openScreenPrompt(member: Member, input: ScreenPromptInput): Decision | null {
    const { store } = this.deps;
    const project = store.getProject(member.projectId);
    if (this.disposed || !project || project.archived) return null;
    const own = [...this.entries.values()].filter(entry => entry.memberId === member.id && !entry.closed);
    if (own.some(entry => !entry.screen)) return null;
    const answered = this.answeredAt.get(member.id);
    if (answered?.hook && this.now() - answered.at < ANSWERED_QUIET_MS) return null;
    const sent = this.lastSent.get(member.id);
    if (sent && sent.fingerprint === input.fingerprint && this.now() - sent.at < (sent.unclear ? SCREEN_UNCLEAR_RETRY_MS : ANSWERED_QUIET_MS)) return null;
    const again = sent?.unclear === true && sent.fingerprint === input.fingerprint;
    for (const entry of own) {
      if (entry.sending || entry.screen!.fingerprint === input.fingerprint) return store.getDecision(entry.id);
      this.close(entry, textRef("card.tool_permission.closed_screen_changed"));
    }
    const lang = store.reportLang();
    const tool = str(input.tool) ?? "";
    const actionRef = tool ? toolActionRef(tool) : textRef("tool.action.screen_prompt");
    const raw = str(input.command);
    const body = raw ? describeToolBody("Bash", { command: raw }) : null;
    const screen = readScreen(input.screenText), screenText = screen.text;
    // 접힌 줄을 이어 붙여 떼어 낸 글(선택지·설명)에도 화면에서 가린 조각을 똑같이 가린다.
    const hide = (text: string) => screen.pieces.reduce((out, piece) => out.replaceAll(piece, MASK), text);
    const asked = screenText.split("\n").map(line => line.replace(/^[\s│┃|>❯]+/, "").trim()).filter(line => /[\p{L}\p{N}]/u.test(line));
    const line = asked.findLast(text => /[?？]$/.test(text)) ?? asked[0] ?? "";
    const targets = raw ? describeToolTargets("Bash", { command: raw }) : { ko: line || FRAGMENTS.ko.empty, en: line || FRAGMENTS.en.empty };
    const truncated = input.truncated === true || body?.truncated === true;
    const acceptsText = !truncated && (input.acceptsText ?? input.options.length === 0);
    const reasonText = textRef(again ? "card.tool_permission.why_screen_again" : "card.tool_permission.why_screen");
    const about = str(input.description);
    const cwd = str(input.cwd) ?? member.cwd ?? null;
    const explained = explainScreen({ tool, text: screenText, readings: input.readings?.length ? input.readings : raw ? [raw] : [], sure: raw !== null || input.likely === true && "likely", path: str(input.path) }, { cwd, cut: input.truncated === true, secrets: screen.pieces });
    const risk = risks(body, explained);
    const info: ToolPermissionInfo = { tool: clip(tool, 200, lang), action: store.renderText(actionRef), target: targets[lang], cwd,
      expiresAt: input.closesInSec ? new Date(this.now() + input.closesInSec * 1000).toISOString() : null,
      source: "screen", truncated, masked: Math.max(screen.masked, body?.masked ?? 0), reason: store.renderText(reasonText), reasonText, explainText: explained.ref, screenText, acceptsText, fingerprint: input.fingerprint,
      ...(body ? { command: body.targets[lang] } : {}), ...risk.fields, ...(about ? { description: describeLine(hide(about), lang) } : {}) };
    // 선택지: 번호를 읽었으면 그대로, 못 읽었으면 Enter·Esc(다 보이지 않으면 Esc 만). 다 보이지 않는데 거절 번호도 모르면 Esc 를 더해 빠져나올 길을 둔다.
    const options: DecisionOption[] = [];
    const refs: Record<string, { label: ServerTextRef; desc: ServerTextRef }> = {};
    const add = (k: string, label: ServerTextRef, desc: ServerTextRef) => { options.push({ k, label: "" }); refs[k] = { label, desc }; };
    for (const option of input.options) {
      const label = clip(oneLine(redactSecrets(visibleText(hide(option.label)), lang)), 200, lang);
      add(`opt${option.n}`, textRef("card.tool_permission.screen_option", { label }),
        option.persistent || PERSISTENT_LABEL.test(option.label) ? textRef("card.tool_permission.screen_option_always") : textRef("card.tool_permission.screen_option_desc", { number: String(option.n) }));
    }
    if (!input.options.length && !truncated) add("enter", textRef("card.tool_permission.screen_enter"), textRef("card.tool_permission.screen_enter_desc"));
    if (!input.options.length || truncated && !input.denyOptions?.length) add("esc", textRef("card.tool_permission.screen_esc"), textRef("card.tool_permission.screen_esc_desc"));
    const shown = { ko: screenText || FRAGMENTS.ko.empty, en: screenText || FRAGMENTS.en.empty };
    const parts = cardParts(info, shown, risk.word);
    const text = textRef("card.tool_permission.screen", { name: member.name, action: actionRef, titleTarget: shortTitle(targets), bar: parts.bar, screen: parts.body, folderLine: parts.folderLine,
      // 옛 앱은 이 본문만 보인다. 읽은 명령이 화면 끝 30줄에 다 보이지 않으면 전문을 따로 싣는다.
      commandBlock: body && !showsWhole(screenText, body.targets.ko) ? textRef("card.tool_permission.screen_command", { bar: langsParam(fence(body.targets.ko), fence(body.targets.en)), command: langsParam(body.targets.ko, body.targets.en) }) : "",
      againLine: again ? textRef("card.tool_permission.screen_again") : "", maskedLine: parts.maskedLine,
      aboutLine: parts.aboutLine, deletesLine: parts.deletesLine, cutLine: truncated ? textRef("card.tool_permission.screen_cut") : "", textLine: acceptsText ? textRef("card.tool_permission.screen_text") : "" });
    // 서버를 다시 띄우며 닫은 카드와 같은 창이다: 이미 알린 일이라 알림 없이 잇는다.
    const last = store.lastToolPermission(member.id);
    const before = last?.status === "closed" && RESTART_CLOSED.has(last.closeReasonText?.code ?? "") ? last.toolPermission : null;
    // 훅 카드였으면 지문이 없다. 그 명령이 이 창에 보이면 같은 창이다.
    const known = before && (before.source === "screen" ? before.fingerprint === input.fingerprint : !!before.command && showsWhole(input.screenText, before.command)) ? last : null;
    const decision = store.createToolPermissionDecision({ projectId: member.projectId, memberId: member.id, who: member.name, title: "", options, toolPermission: info, texts: { text, options: refs }, ...(known ? { continues: known.id } : {}) });
    this.entries.set(decision.id, { id: decision.id, memberId: member.id, expiresAt: Infinity, inflight: 0, targets, lastSeen: this.now(), answer: null, closed: false,
      sawBlocked: true, terminalAnswerable: true, grace: null, wake: new Set(), screen: { ...input, truncated, acceptsText } });
    store.appendActivity(member.id, "system", textRef("activity.screen_requested", { action: actionRef, target: activityTarget("activity.screen_requested", actionRef, targets) }));
    if (!known) this.deps.notify(textRef("notice.tool_permission.title", { name: member.name }), textRef("card.tool_permission.title", { action: actionRef, titleTarget: oneLine(targets[lang]) }));
    return decision;
  }

  /** 이 팀장에게 열린 화면 카드. */
  screenPrompt(memberId: string): { decisionId: string; fingerprint: string } | null {
    for (const entry of this.entries.values()) if (entry.memberId === memberId && entry.screen && !entry.closed) return { decisionId: entry.id, fingerprint: entry.screen.fingerprint };
    return null;
  }

  /** 창이 닫혔거나 바뀐 것을 화면 쪽이 보았다. 답을 보내는 중인 카드는 닫지 않는다. 닫았으면 true. */
  closeScreenPrompt(memberId: string, why: "closed" | "changed" | "gone" | "stopped", fingerprint?: string): boolean {
    let closed = false;
    for (const entry of [...this.entries.values()]) {
      if (entry.memberId !== memberId || !entry.screen || entry.closed || entry.sending) continue;
      if (fingerprint !== undefined && entry.screen.fingerprint !== fingerprint) continue;
      this.close(entry, textRef(SCREEN_CLOSED[why]));
      closed = true;
    }
    return closed;
  }

  private typedKey(text: string): string { return createHash("sha256").update(this.typedSalt).update(text.trim()).digest("hex"); }
  /**
   * 글로 답한 화면 카드에 온 답이 앞의 것과 같은가(같은 답의 재전송, http.ts). 글을 저장하지 않아 저장소의 비교(checkAnswer)로는 알 수 없다.
   * null: 그런 카드가 아니다(저장소가 비교한다). 서버를 다시 띄운 뒤에는 기억이 없어 저장소가 다른 답(409)으로 본다.
   */
  sameTypedAnswer(decisionId: string, req: AnswerReq): boolean | null {
    const typed = this.typed.get(decisionId);
    return typed === undefined ? null : !req.choice?.trim() && !!req.note?.trim() && this.typedKey(req.note) === typed;
  }

  /** 대표의 답(훅 카드·화면 카드 모두). 대표용 HTTP 길만 부른다. */
  async answerCard(decisionId: string, req: AnswerReq): Promise<Decision> {
    if (!this.entries.get(decisionId)?.screen) return this.answer(decisionId, req);
    const { store } = this.deps;
    const { decision, choice, note, entry } = this.openCard(decisionId, req);
    if (entry.sending) throw new ApiError(409, "앞에 누른 답을 보내는 중입니다", "tool_permission_sending");
    const screen = entry.screen!;
    const reply = screenReply(screen, choice, note);
    entry.sending = true;
    let outcome: ScreenPromptOutcome;
    // 도중에 끊기면 키가 갔는지 알 수 없다. 모르는 것으로 두고 다시 보내지 않는다.
    try { outcome = await screen.answer(reply, screen.fingerprint); } catch { outcome = "unclear"; }
    entry.sending = false;
    const member = store.getMember(entry.memberId);
    if (outcome === "controlled" || outcome === "failed") {
      // 보내는 동안 창이 풀렸으면 이제 닫는다.
      if (member) this.memberStatus(member.id, member.status);
      if (outcome === "controlled") throw new ApiError(409, "지금 터미널을 직접 조작하는 중이라 답을 보내지 않았습니다. 조작을 마친 뒤 다시 눌러 주세요", "tool_permission_controlled");
      throw new ApiError(503, "터미널에 답을 보내지 못했습니다. 잠시 뒤 다시 눌러 주세요", "tool_permission_not_sent");
    }
    if (outcome === "changed" || outcome === "gone") {
      this.close(entry, textRef(SCREEN_CLOSED[outcome === "changed" ? "changed" : "closed"]));
      throw new ApiError(409, "터미널의 창이 바뀌어 답을 보내지 않았습니다. 새 카드가 올라오면 다시 답해 주세요", "tool_permission_screen_changed");
    }
    // 키가 갔다. 카드가 그 사이 닫혔어도(팀장이 명부에서 빠짐·서버 멈춤) 다시 보내지 않게 먼저 적는다.
    const at = this.now();
    this.entries.delete(entry.id);
    this.answeredAt.set(entry.memberId, { at, hook: false });
    this.lastSent.set(entry.memberId, { fingerprint: screen.fingerprint, at, unclear: outcome === "unclear" });
    if (store.requireDecision(decisionId).status !== "open") return store.requireDecision(decisionId);
    // 터미널에 넣은 글은 비밀번호일 수 있다. 원문은 어디에도 남기지 않는다.
    if (!choice) this.typed.set(decisionId, this.typedKey(note!));
    const answered = store.answerToolPermission(decisionId, { choice, note: choice ? note : store.renderText(textRef("card.tool_permission.text_sent")) });
    if (!member) return answered;
    const picked = choice ? decision.options.find(option => option.k === choice)?.label ?? choice : textRef("card.tool_permission.text_sent");
    store.appendActivity(member.id, "system", textRef(outcome === "sent" ? "activity.screen_answered" : "activity.screen_unclear", { choice: picked }));
    if (outcome === "unclear") this.deps.notify(textRef("notice.check_needed.title", { name: member.name }), textRef("notice.screen_unclear"));
    if (choice && note) this.deps.deliverNote(member, answered);
    return answered;
  }

  /**
   * 팀장 상태 관측. 승인 창 앞(blocked)이던 팀장이 잠깐 넘게 다른 상태면 터미널에서 먼저 답한 것으로 보고 카드를 닫는다.
   * 터미널이 끝났으면(gone) 바로 닫는다.
   */
  memberStatus(memberId: string, status: string): void {
    if (status !== "blocked") this.lastSent.delete(memberId);
    for (const entry of this.entries.values()) {
      if (entry.memberId !== memberId || entry.closed || entry.answer || entry.sending) continue;
      // Gemini 카드는 터미널 상태로 닫지 않는다(terminalAnswerable). 터미널이 끝나면(gone) 닫는다.
      if (!entry.terminalAnswerable && status !== "gone") continue;
      if (status === "blocked") {
        entry.sawBlocked = true;
        if (entry.grace) { clearTimeout(entry.grace); entry.grace = null; }
      } else if (status === "gone") {
        this.close(entry, textRef("card.tool_permission.closed_terminal_ended"));
      } else if (entry.sawBlocked && !entry.grace) {
        entry.grace = setTimeout(() => {
          entry.grace = null;
          if (entry.closed || entry.answer || entry.sending) return;
          const current = this.deps.store.getMember(memberId);
          if (current?.status === "blocked") return;
          this.close(entry, textRef(entry.screen ? SCREEN_CLOSED.closed : "card.tool_permission.closed_answered_in_terminal"));
        }, this.graceMs);
        entry.grace.unref?.();
      }
    }
  }

  /** 끊긴 훅·시간이 지난 카드를 닫는다. 기다리는 요청이 있으면 그 요청이 직접 닫는다. */
  sweep(): void {
    const now = this.now();
    for (const entry of [...this.entries.values()]) {
      // 화면 카드는 기다리는 요청이 없다. 화면 쪽과 상태 관측이 닫는다.
      if (entry.inflight > 0 || entry.screen) continue;
      if (entry.answer) {
        // 답을 건네기 전에 훅이 사라졌다. 카드는 이미 답한 상태라 그대로 두고 기억만 지운다.
        if (now - entry.lastSeen > this.goneMs) this.entries.delete(entry.id);
        continue;
      }
      if (now >= entry.expiresAt) this.expire(entry);
      else if (now - entry.lastSeen > this.goneMs) this.close(entry, textRef("card.tool_permission.closed_terminal_side_cut"));
    }
  }

  private expire(entry: Entry): void {
    if (entry.closed) return;
    const minutes = Math.max(1, Math.round(this.ttl / 60_000));
    this.close(entry, textRef("card.tool_permission.closed_timeout", { minutes: String(minutes) }));
    const member = this.deps.store.getMember(entry.memberId);
    if (member?.status === "blocked") this.deps.stillBlocked?.(member);
  }

  private close(entry: Entry, reason: ServerTextRef): void {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.grace) { clearTimeout(entry.grace); entry.grace = null; }
    this.entries.delete(entry.id);
    for (const wake of [...entry.wake]) wake();
    this.closeRow(entry.id, reason);
  }

  /** 열린 카드만 닫는다(이미 답했거나 닫혔으면 그대로). 닫았으면 true. */
  private closeRow(id: string, reason: ServerTextRef): boolean {
    const { store } = this.deps;
    try {
      const decision = store.getDecision(id);
      if (!decision || decision.status !== "open") return false;
      store.closeDecision(id, { kind: null, reason, by: "시스템" });
      if (decision.memberId && store.getMember(decision.memberId)) store.appendActivity(decision.memberId, "system", textRef("activity.tool_card_closed", { reason }));
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return false;
      console.warn("도구 승인 카드를 닫지 못했습니다:", id, (error as Error).message);
      return false;
    }
  }

  /**
   * 서버를 닫는다(DB 가 열려 있는 동안 부른다: Orchestrator.shutdown). 기다리는 훅은 '닫힘'을 받아 터미널의 원래 승인 창으로 간다.
   * 답을 기다리던 카드는 여기서 닫는다. 다음 시작까지 열어 두면, 그 사이 이 카드를 모르는 옛 판(되돌리기)이 보통 결재로 보여
   * 팀장을 '결재 대기'로 두고 그 판의 답을 팀장에게 글로 보낸다. 비정상 종료로 남은 카드는 다음 시작의 closeLeftovers 가 닫는다.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.sweeper);
    for (const entry of [...this.entries.values()]) {
      if (entry.grace) { clearTimeout(entry.grace); entry.grace = null; }
      if (!entry.answer && !entry.closed) this.close(entry, textRef("card.tool_permission.closed_server_stopped"));
      else for (const wake of [...entry.wake]) wake();
    }
  }
}
