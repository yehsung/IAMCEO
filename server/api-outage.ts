import { createHash, randomUUID } from "node:crypto";
import { CLI_INFO, type ApiOutageState, type CliProvider, type Decision, type DecisionOption, type Delivery, type Member } from "../shared/types.ts";
import { ApiError, type Store } from "./store.ts";
import { API_OUTAGE_NOTE, PROVIDER_OUTAGE_NOTE, USAGE_WAIT_NOTE } from "./hold-codes.ts";
import { sinceParam, textRef, type ServerTextRef } from "../shared/server-text.ts";
import { GEMINI_PROBE_URL, geminiServerError } from "./gemini-errors.ts";
import { RESTART_RESUME_TEXT } from "./restart-wake.ts";
import { ANSWER_PREFIX } from "./secretary-ai-text.ts";

function usageLimitTitle(text: string): boolean {
  return /(?:you['’]ve hit your (?:weekly limit|5-hour limit|Opus limit|Sonnet limit|Fable limit|usage credit limit|monthly spend limit|team['’]s shared budget|channel['’]s monthly spend limit)\b|you['’]ve reached your .+?\blimit\b|you['’]re out of usage credits\b|your org is out of usage\b)/i.test(text);
}

export type TurnErrorKind = "network" | "usage_limit" | "auth" | "error";
/**
 * 0.4.0: Claude 서버가 붐벼 잠깐 막은 것('Server is temporarily limiting requests (not your usage limit)', 2.1.358 실행 파일에서 확인). 글에 usage limit 이 있고
 * 앞에 분류값 rate_limit 이 붙기도 하지만 계정 한도가 아니다. 한도로 읽으면 풀리는 때를 몰라 한 시간쯤 세운다. 장애처럼 다뤄 곧 이어 간다.
 */
const TEMPORARY_LIMIT = /not your usage limit|temporarily limiting requests/i;
export function classifyTurnError(text: string): TurnErrorKind {
  if (/authentication|unauthorized|invalid.?api.?key|authentication_error|\b401\b|인증/i.test(text)) return "auth";
  if (TEMPORARY_LIMIT.test(text)) return "network";
  if (usageLimitTitle(text) || /quota|usage.?limit|rate.?limit|weekly limit|hit your .*limit|한도/i.test(text)) return "usage_limit";
  if (/response stopped arriving|no response from API|connection error|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|request timed out|overloaded|\b529\b|API Error:\s*5|check your network|stream disconnected|error sending request|reconnecting/i.test(text)) return "network";
  return "error";
}

/**
 * 0.5.0: 장애(network)로 가른 턴 오류가 AI 회사 서버의 답인가(529·5xx·붐빔). 서버가 답했으니 이 Mac 의 인터넷은 멀쩡하다:
 * 연결 탐침이 성공해도 풀렸다는 뜻이 아니라, 간격을 늘려 가며 다시 해 본다(ApiRecovery.providerFailure).
 */
export function providerOutageText(cli: CliProvider, text: string): boolean {
  if (cli === "gemini") return geminiServerError(text);
  return TEMPORARY_LIMIT.test(text) || /overloaded|\b529\b|API Error:\s*5\d\d\b/i.test(text);
}

function localParts(at: number, timeZone: string): number[] {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(at);
  return ["year", "month", "day", "hour", "minute", "second"].map(key => Number(parts.find(p => p.type === key)!.value));
}
function zonedTime(parts: number[], zone: string): number | null {
  const target = Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!, parts[3]!, parts[4]!, 0);
  let at = target;
  for (let i = 0; i < 4; i++) {
    const p = localParts(at, zone);
    const offset = Date.UTC(p[0]!, p[1]! - 1, p[2]!, p[3]!, p[4]!, p[5]!) - at;
    at = target - offset;
  }
  return localParts(at, zone).slice(0, 5).every((n, i) => n === parts[i]) ? at : null;
}
/** 5시간 한도의 글인가. 풀리는 때가 5시간보다 멀 수 없다. */
const FIVE_HOUR = /\b(?:5|five)[\s-]?hour\b/i;
const FIVE_HOURS_MS = 5 * 3_600_000 + 10 * 60_000;
/** 날짜 없이 온 시각이 이만큼 안에 지났으면, 내일이 아니라 이미 풀린 것일 수 있다(서버가 꺼졌거나 Mac 이 자는 사이 풀린 한도). */
const RECENT_RESET_MS = 6 * 3_600_000;
/** 날짜 없는 한도 시각이 몇 시간 안에 이미 지났는가. 지났으면 하루를 기다리기 전에 먼저 한 번 해 본다. */
function resetJustPassed(text: string, now: number): boolean {
  if (/(?:resets|try again at)\s+(?:[A-Za-z]{3}\s+\d|today|tomorrow)|(?:try again in|resets? (?:after|in))\s+\d/i.test(text)) return false;
  const at = Date.parse(parseUsageReset(text, now) ?? "");
  return at > now && at - 86_400_000 >= now - RECENT_RESET_MS;
}
/** Unknown/invalid dates stay visible as raw evidence instead of inventing a reset. */
export function parseUsageReset(text: string, now = Date.now(), serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string | null {
  // 'try again in 2h 30m', 'reset after 9m5s', 'resets in 3 days'
  const relative = /(?:try again in|\bresets? (?:after|in))\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\s*)?(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?/i.exec(text);
  if (relative && relative.slice(1).some(Boolean)) {
    const [days, hours, minutes, seconds] = relative.slice(1).map(n => Number(n ?? 0)) as [number, number, number, number];
    try { return new Date(now + (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000).toISOString(); } catch { return null; }
  }
  const found = /(?:resets|try again at)\s+(?:([A-Za-z]{3})\s+(\d{1,2})\s+at\s+|(today|tomorrow)\s+(?:at\s+)?|at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!found) return null;
  // 'Resets tomorrow at 10:00 PM': 날을 말했으니 지난 시각인지 따져 볼 것이 없다.
  const day = found[3]?.toLowerCase(), match = [...found.slice(0, 3), ...found.slice(4)] as (string | undefined)[];
  const zone = match[6] ?? serverZone;
  try {
    const p = localParts(now, zone);
    const hour = Number(match[3]), minute = Number(match[4] ?? 0);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    const month = match[1] ? ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match[1].toLowerCase()) + 1 : p[1]!;
    if (!month) return null;
    const parts = [p[0]!, month, match[2] ? Number(match[2]) : p[2]!, hour % 12 + (match[5]!.toLowerCase() === "pm" ? 12 : 0), minute];
    let at = zonedTime(parts, zone);
    if (at === null) return null;
    if (day) {
      if (day === "today") return new Date(at).toISOString();
      const next = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]! + 1));
      at = zonedTime([next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), ...parts.slice(3)], zone);
      return at === null ? null : new Date(at).toISOString();
    }
    // Weekly reset labels omit the year. Resolve the nearby year across Dec/Jan,
    // while preserving a recently passed reset so a stale menu can be resumed.
    if (match[1] && Math.abs(at - now) > 183 * 86_400_000) {
      parts[0]! += at < now ? 1 : -1;
      at = zonedTime(parts, zone);
      if (at === null) return null;
    }
    if (!match[1] && at < now) {
      const tomorrow = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]! + 1));
      parts.splice(0, 3, tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate());
      const passed = at;
      at = zonedTime(parts, zone);
      // 5시간 한도인데 다음 때가 5시간보다 멀면 내일이 아니라 이미 지난 시각이다: 한도는 풀렸다.
      if (at !== null && at - now > FIVE_HOURS_MS && FIVE_HOUR.test(text)) at = passed;
    } else if (!match[1] && at - now > FIVE_HOURS_MS && FIVE_HOUR.test(text)) {
      // 자정 전에 풀린 한도를 자정 뒤에 읽었다: 오늘 밤이 아니라 어젯밤이다.
      const yesterday = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]! - 1));
      parts.splice(0, 3, yesterday.getUTCFullYear(), yesterday.getUTCMonth() + 1, yesterday.getUTCDate());
      at = zonedTime(parts, zone);
    }
    return at === null ? null : new Date(at).toISOString();
  } catch { return null; }
}

export interface UsageMenu { fingerprint: string; raw: string; resetsAt: string | null }
export function usageLimitMenu(screen: string, now = Date.now()): UsageMenu | null {
  if (screen.includes("\x1b")) return null;
  const lines = screen.split(/\r?\n/).map(line => line.trimEnd());
  for (let title = lines.length - 1; title >= 0; title--) {
    if (!usageLimitTitle(lines[title]!)) continue;
    const question = lines.findIndex((line, i) => i > title && /What do you want to do\?/i.test(line));
    if (question < 0) continue;
    // A live composer below quoted dialog text is never a limit menu.
    if (/(?:^|\n)\s*[─━-]{3,}\s*\n\s*❯[^\n]*\n(?:[^\n]*\n)*?\s*[─━-]{3,}\s*(?:\n|$)/.test(lines.slice(question + 1).join("\n"))) return null;
    const footer = lines.findIndex((line, i) => i > question && /\bEsc to cancel\b/i.test(line));
    if (footer < 0 || !lines.slice(question + 1, footer).some(line => /\b(?:Stop(?: and wait for limit to reset)?|Wait here, then continue automatically(?: at\b| shortly\b| when the limit resets\b)?|Don['’]t continue automatically|Add funds to continue with usage(?: credits)?|Switch to usage credits|Ask your admin for more usage|Upgrade your plan|lower priority)\b/i.test(line))) continue;
    const raw = lines.slice(title, footer + 1).join("\n");
    return { fingerprint: createHash("sha256").update(raw).digest("hex"), raw, resetsAt: parseUsageReset(lines[title]!, now) };
  }
  return null;
}
export function networkRetryScreen(screen: string): boolean {
  return /Waiting for API response[\s\S]*check your network/i.test(screen);
}
export const API_RESUME_TEXT = "[시스템] 인터넷 연결이 끊겨 하던 턴이 중단됐습니다. 연결이 돌아왔습니다. 중단된 일을 이어서 하세요. 이미 끝낸 부분은 다시 하지 말고, 다 끝났으면 결과만 post 하세요.";
/** 0.5.0: AI 회사 서버의 장애·붐빔으로 끊긴 턴을 잇는다. */
export const PROVIDER_RESUME_TEXT = "[시스템] AI 회사 서버에 문제가 있어 하던 턴이 중단됐습니다. 인터넷 문제가 아닙니다. 중단된 일을 이어서 하세요. 이미 끝낸 부분은 다시 하지 말고, 다 끝났으면 결과만 post 하세요.";
export const USAGE_RESUME_TEXT = "[시스템] 사용 한도로 하던 턴이 멈췄습니다. 이제 이어서 할 수 있습니다. 중단된 일을 이어서 하세요. 이미 끝낸 부분은 다시 하지 말고, 다 끝났으면 결과만 post 하세요.";
/** 사용 한도로 보류한 직원의 lastError. 한도가 풀리면 이 보류(fenceCode usage_wait)일 때만 지운다. 정의는 server/hold-codes.ts. */
export { USAGE_WAIT_NOTE } from "./hold-codes.ts";
/**
 * 사용 한도 카드의 '이어가기' 선택지. 키는 출시된 iPhone(0.2.2·0.2.3)이 이 값으로 답하므로 바꾸지 않는다.
 * 계정이 하나뿐인 사람도 있으니 계정을 바꿨다고 가정하지 않는다. 기다리기는 버튼이 아니라 기본 동작이다(풀리면 저절로 이어 간다).
 */
export const USAGE_RESUME_OPTION: DecisionOption = { k: "resume", label: "계정을 바꿨거나 한도를 늘렸어요 · 이어가기" };
/** 사용 한도 카드의 모델 선택지 키: `model:<모델 목록의 값>`. 고르면 카드의 팀장 모두를 그 모델로 바꿔 같은 세션을 이어 연다. */
export const USAGE_MODEL_PREFIX = "model:";

/**
 * '로'/'으로'. 한글은 받침으로 정하고(받침 없음·ㄹ 받침은 '로'), 숫자·영문은 우리말로 읽을 때의 끝소리로 정한다
 * (Opus로, Fable 5.2로, Haiku로, Sonnet으로, gpt-6.1-sol로). 정할 수 없으면 '(으)로'.
 */
export function particleRo(word: string): string {
  const text = word.trim();
  const last = text.at(-1) ?? "";
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) return code % 28 === 0 || code % 28 === 8 ? "로" : "으로";
  // 영(0)·삼(3)·육(6)만 받침이 ㄹ 이 아닌 소리로 끝난다.
  if (/[0-9]/.test(last)) return "036".includes(last) ? "으로" : "로";
  const lower = text.toLowerCase();
  if (!/[a-z]$/.test(lower)) return "(으)로";
  return /(?:ng|[mnbckpt])$/.test(lower) ? "으로" : "로";
}
/** 낱말에 '로'/'으로'를 붙인다. */
export function withRo(word: string): string { return `${word}${particleRo(word)}`; }

/**
 * 특정 모델의 사용 크레딧만 떨어진 한도인가(다른 모델로 바꾸면 바로 된다). 라이브 원문:
 * "You're out of usage credits. Run /usage-credits to keep using Fable 5.2 or /model to switch models." → { model: "Fable 5.2" }.
 * 모델 이름이 없고 '/model to switch models' 만 있으면 model 은 null. 아니면 null.
 */
export function modelCreditLimit(raw: string): { model: string | null } | null {
  const keep = /keep using\s+(.+?)\s+or\s+\/model\b/i.exec(raw) ?? /keep using\s+(.+?)\s*(?:\.\s|\.$|,|$)/im.exec(raw);
  if (keep?.[1]?.trim()) return { model: keep[1].trim() };
  return /\/model to switch models/i.test(raw) ? { model: null } : null;
}
/** 한도 글에 이름이 나온, 한도에 걸린 모델(카드의 모델 선택지에서 뺀다): 모델 크레딧 소진의 그 모델, 또는 'You've hit your Opus limit' 의 Opus. */
export function limitedModelName(raw: string): string | null {
  return modelCreditLimit(raw)?.model ?? /you['’]ve hit your (Opus|Sonnet|Fable|Haiku) limit\b/i.exec(raw)?.[1] ?? null;
}
/**
 * 그 모델에만 걸린 한도인가(다른 모델로 바꾸면 바로 된다): 모델 크레딧 소진, 또는 'You've hit your Opus limit' 처럼 모델 이름이 붙은 한도.
 * 5시간·주간·이름 없는 한도와 Codex 의 한도는 계정 전체의 한도라 다른 모델로 바꿔도 곧바로 다시 걸린다. 그런 카드에는 모델 선택지를 내지 않는다.
 */
export function modelScopedLimit(raw: string): boolean {
  return modelCreditLimit(raw) !== null || limitedModelName(raw) !== null;
}
/**
 * 사용 한도로 일하던 도중 멈춘 직원의 모델을 바꿔 같은 대화를 이어 열었을 때, 멈춘 실행마다 한 번 넣는 글(재시작 이어가기와 같은 꼴).
 * 원래 지시를 다시 넣지 않는다(세션 기록에 멈춘 턴이 그대로 있다). 이 글로 시작한 턴에도 평소의 보고 의무와 보고 보완이 그대로 적용된다.
 */
/** 0.2.8: 사용 한도로 멈춘 팀장을, 대표가 앱에서 다른 계정으로 로그인한 뒤 같은 대화로 다시 열었다. */
export const USAGE_ACCOUNT_RESUME_TEXT = "[시스템] 사용 한도로 하던 일이 중간에 멈췄습니다. 대표가 다른 계정으로 로그인해 같은 대화를 새 계정으로 이어 엽니다. 멈추기 직전까지 한 일을 먼저 확인하고(파일, 명령 결과, 외부 서비스의 상태), 끝나지 않은 부분만 이어서 하세요. 이미 끝낸 일을 다시 하지 마세요. 끝나면 평소처럼 보고하세요.";
/** 0.2.8: 로그인(계정) 오류로 멈춘 팀장을, 대표가 앱에서 다시 로그인한 뒤 같은 대화로 다시 열었다. */
export const LOGIN_RESUME_TEXT = "[시스템] 로그인(계정) 오류로 하던 일이 중간에 멈췄습니다. 대표가 다시 로그인해 같은 대화를 이어 엽니다. 멈추기 직전까지 한 일을 먼저 확인하고(파일, 명령 결과, 외부 서비스의 상태), 끝나지 않은 부분만 이어서 하세요. 이미 끝낸 일을 다시 하지 마세요. 끝나면 평소처럼 보고하세요.";
export function usageModelResumeText(model: string): string {
  return `[시스템] 사용 한도로 하던 일이 중간에 멈췄습니다. 모델을 ${withRo(model)} 바꿔 같은 대화를 이어 엽니다. 멈추기 직전까지 한 일을 먼저 확인하고(파일, 명령 결과, 외부 서비스의 상태), 끝나지 않은 부분만 이어서 하세요. 이미 끝낸 일을 다시 하지 마세요. 끝나면 평소처럼 보고하세요.`;
}
/** 0.5.0: 디스크가 가득 차 끝난 턴. 자리가 돌아온 뒤 한 번 넣는다. */
export const STORAGE_RESUME_TEXT = "[시스템] Mac의 저장 공간이 가득 차 하던 일이 중간에 멈췄습니다. 이제 자리가 생겼습니다. 멈추기 직전에 쓴 파일이 온전한지 먼저 확인하고, 끝나지 않은 부분만 이어서 하세요. 이미 끝낸 일을 다시 하지 말고, 다 끝났으면 결과만 post 하세요.";
const STORAGE_ERROR = /\bENOSPC\b|\bEDQUOT\b|no space left on device|disk quota exceeded|database or disk is full/i;
/** 턴이 이 Mac 의 저장 공간이 없어 끝났는가. */
export const storageError = (text: string): boolean => STORAGE_ERROR.test(text);

/** 0.5.0: 끊긴 비서 턴을 잇는 글의 머리(server/secretary-cut.ts). 뒤에 요청 번호와 답이 섞여 글이 매번 다르므로 머리로 알아본다. */
export const CUT_RESUME_HEAD = "[시스템] 끊긴 말 이어받기:";
/** 끊긴 턴을 잇는 서버 글인가(사용 한도·인터넷·로그인·모델 바꿈·재시작). 이어가기 글을 더하면 여기에도 더한다. */
export function isResumeText(text: string): boolean {
  return [API_RESUME_TEXT, PROVIDER_RESUME_TEXT, USAGE_RESUME_TEXT, USAGE_ACCOUNT_RESUME_TEXT, LOGIN_RESUME_TEXT, STORAGE_RESUME_TEXT, RESTART_RESUME_TEXT].includes(text) || text.startsWith(CUT_RESUME_HEAD) || MODEL_RESUME.test(text);
}
const MODEL_RESUME = /^\[시스템\] 사용 한도로 하던 일이 중간에 멈췄습니다\. 모델을 .+ 바꿔 같은 대화를 이어 엽니다\. /;

/** 이어가기 3회 실패 뒤에도 영영 멈추지는 않는다. 장애가 끝난 채 이만큼 지나면 한 번씩 다시 이어 본다. */
const EXHAUSTED_RETRY_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000, 120 * 60_000];
/** 0.5.0: AI 회사 장애로 멈춘 팀장이 다시 해 보는 간격. 포기하지 않는다. */
const PROVIDER_RETRY_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];
/** 한도 자동 이어가기를 시도조차 못했을 때(화면 읽기 실패·창 닫기 실패) 다시 해 보는 간격. */
const USAGE_RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
/** 초기화 시각을 모르거나, 이어갔는데 다시 한도에 걸렸을 때 다시 이어 보는 간격. */
const USAGE_PROBE_MS = [60 * 60_000, 120 * 60_000, 240 * 60_000, 360 * 60_000];
/** 0.5.0: 같은 프로젝트의 '불안정·돌아옴' 글이 이 안에 되풀이되면 새로 쓰지 않고 앞 글을 고친다. */
const NOTICE_REPEAT_MS = 30 * 60_000;
const LINK_NOTICES = ["chat.api_outage", "chat.api_recovered"];
/**
 * 0.5.0: Wi-Fi 가 나쁘다고 재어져도 탐침이 이만큼(약 10분) 한 번도 놓치지 않고 이어 성공하면 닫는다. ping 만 자주 버리는 공유기에서는
 * 손실이 늘 크게 재어져, 없으면 팀이 영영 멈춘다. 정말 나쁜 연결에서는 이만큼 이어 성공하지 못한다.
 */
const STEADY_PROBES = 20;
const step = (table: number[], index: number) => table[Math.min(Math.max(index, 0), table.length - 1)]!;

/**
 * 한도 카드 글에 넣는 CLI 이름(Claude·Codex·Gemini). 예전에는 claude 가 아니면 모두 'Codex' 였다: 타입 밖의 값(저장된 옛 상태)만 그대로 'Codex' 다.
 */
export function usageCliName(cli: CliProvider): string {
  switch (cli) {
    case "claude": return CLI_INFO.claude.short;
    case "codex": return CLI_INFO.codex.short;
    case "gemini": return CLI_INFO.gemini.short;
    default: { const unlisted: never = cli; void unlisted; return CLI_INFO.codex.short; }
  }
}

/** 잠들었거나 사라진 세션이라 읽을 화면이 없다. 한도 창도 그 프로세스와 함께 없어졌다. */
export class NoTerminalError extends Error {
  constructor() { super("세션 터미널이 없습니다"); }
}

/**
 * 재울 때 보류한 전달인가. 그 팀장이 잠든 동안에는 이 까닭을 다른 보류(장애·한도·실행 끔·실행기 없음)로 덮지 않는다:
 * 덮으면 그 보류가 풀릴 때 새 깨움으로 읽혀, 재운 팀장이 깨어나 남은 일을 시작했다.
 */
export function heldAsleep(member: Pick<Member, "status"> | null, d: Pick<Delivery, "status" | "holdReason">): boolean {
  return !!member && (member.status === "asleep" || member.status === "offline") && d.status === "held" && d.holdReason === "asleep";
}

interface Affected { memberId: string; ended: boolean; attempts: number; resumeId: string | null; awaitingResult: boolean; exhausted: boolean; errorKey?: string; exhaustedAt?: string | null; slowRetries?: number; exhaustNotified?: boolean;
  /** 0.2.7(D2-6): 이 장애 뒤에 이 팀장이 턴을 성공으로 끝냈다(마지막 실패 뒤). 영향받은 팀장이 모두 그렇다면 탐침을 기다리지 않고 장애를 닫는다. */
  succeeded?: boolean;
  /** 앞 장애에서 포기해 둔(또는 잠들어 미뤄 둔) 팀장을 새 장애 기록으로 옮겨 왔다. 이 장애에 걸린 것은 아니다: 인원·탐침·닫기 판정에 세지 않는다. */
  carried?: boolean;
  /** 잠든 채라 이어가기를 넣지 않고 미뤘다. 깨어날 때 이어가기 글을 먼저 넣는다(resumeWoken). */
  slept?: boolean }
interface Outage { id: string; since: string; active: boolean; lastProbeAt: string | null; successes: number; revision?: number; noticeIds?: Record<string, string>; affected: Affected[]; notifiedProjects?: string[]; recoveredProjects?: string[]; recoveryNotified?: boolean }
interface Limited { memberId: string; fingerprint: string | null; raw: string; resetsAt: string | null; resumeId: string | null; awaitingResult: boolean; autoAttempted: string | null; failure: string | null; dismissStarted?: boolean; errorKey?: string;
  /** 자동 이어가기 일정. 한 번 실패했다고 멈추지 않도록 다음 시도 시각과 횟수를 둔다. */
  limitedAt?: string; checkSoon?: boolean;
  /** 때를 기다리지 않고 다음 점검에 바로 이어 본다(retryNow). */
  due?: boolean; autoAttempts?: number; autoNextAt?: string | null; relimits?: number }
interface LimitGroup { cli: CliProvider; decisionId: string; stillLimited: boolean; members: Limited[]; rawEvidence?: string[];
  /** 대표가 카드에서 고른 마지막 모델 선택지(`model:<값>`). 같은 답이 다시 오면 한 번만 한다. */
  answered?: string;
  /** 대표가 누른 '이어가기'를 처리하는 중이다. 도중에 서버가 꺼지면 다시 뜬 뒤 남은 팀장까지 마저 잇는다(자동으로 닫던 중이면 그 팀장만). */
  manualResume?: boolean;
  /**
   * 이 카드에서 한 번이라도 한도에 걸린 모델(모델 목록의 값, 소문자). 그 팀장이 모델을 바꿔 카드에서 빠져도 그 모델의 한도는 그대로라,
   * 다시 선택지로 내지 않는다(모델을 바꿔 또 걸린 팀장이 앞서 걸린 모델을 다시 보게 되던 것).
   */
  blockedModels?: string[] }
/** 0.5.0: AI 회사 장애로 멈춘 팀장. failedAt: 마지막으로 멈춘 때, attempts: 이어가기를 넣은 수. */
interface Stalled { memberId: string; errorKey?: string; failedAt: string; retryAt: string; attempts: number; resumeId: string | null; awaitingResult: boolean }
interface ProviderOutage { cli: CliProvider; since: string; members: Stalled[]; notifiedProjects: string[] }
interface RecoveryState { providers?: ProviderOutage[];
  /** 0.5.0: 프로젝트마다 마지막 '불안정·돌아옴' 글. repeat: 되풀이돼 고쳐 쓰는 글이라 돌아왔을 때도 그 글을 고친다. */
  linkNotices?: Record<string, { id: string; at: string; repeat: boolean }>;
  /** 0.5.0: 서버가 Wi-Fi 를 껐다 켜 되살렸다. 열려 있는 장애를 닫을 때 '돌아왔다' 대신 알린다. */
  reconnected?: { from: string; to: string };
  /** 0.5.0: AI 회사 장애로 턴이 끊긴 뒤 잠든 팀장. 깨어날 때 이어가기 글을 먼저 넣는다(resumeWoken). 인터넷 장애의 slept 와 같다. */
  providerSlept?: string[];
  /** 0.5.0: 저장 공간이 없어 턴이 끊긴 팀장과 그때(ISO). 서버를 다시 켜거나 쉬는 중 보고로 오류 표시가 지워져도 자리가 돌아오면 잇는다(storageWaiting). */
  storageStopped?: Record<string, string>;
  /** 0.5.0: 자리가 돌아왔을 때 잠들어 있던 팀장. 깨어날 때 이어가기 글을 먼저 넣는다(resumeWoken). */
  storageSlept?: string[]; outage: Outage | null; limits: LimitGroup[];
  /**
   * 0.5.0: 카드 없이 한도가 풀리기를 기다리는 비서(한 묶음에 하나, decisionId 는 빈 글자). 비서 AI 자동 전환이 카드를 낼지 정하기 전이거나, 대표가 할 일이 없을 때다.
   * limits 와 따로 둔다: 옛 서버는 limits 의 묶음에 카드가 꼭 있다고 여긴다. 이 칸은 모르고 지나간다.
   */
  quietLimits?: LimitGroup[]; resumeOrder?: string[]; continuations?: Record<string, string> }
export interface ApiRecoveryOptions {
  store: Store;
  probe?: (url: string, signal: AbortSignal) => Promise<unknown>;
  now?: () => number;
  urls?: string[];
  intervalMs?: number; probeTimeoutMs?: number;
  /** 대화의 시스템 글(+Mac 알림). 0.2.6 Y: 서버가 정한 글은 코드로 넘겨 보고 언어로 그리게 한다. */
  notify: (projectId: string, text: string | ServerTextRef, alertOwner?: boolean) => unknown;
  pump: (memberId: string) => void | Promise<void>;
  /** quiet: CLI 는 working 으로 알리지만 입력칸 앞에 있다(Claude 뒤 작업만 남음). 일하는 중으로 보지 않는다. */
  inspect: (member: Member) => Promise<{ menu: UsageMenu | null; state: string | null; quiet?: boolean }>;
  dismiss: (member: Member, fingerprint: string) => Promise<{ ok: boolean; note?: string }>;
  /**
   * 카드의 모델 선택지(`model:<값>`): 그 CLI 의 모델 목록에서 카드의 팀장들이 한도에 걸린 모델과 이 카드에서 이미 걸린 모델(blocked)을 뺀 것.
   * 없으면 '이어가기'만 둔다. 모델에 한정된 한도가 하나도 없는 카드에는 부르지 않는다(modelScopedLimit).
   * 모델 목록과 팀장의 설정은 총괄이 안다(ModelCatalogReader·desiredConfig).
   */
  choices?: (cli: CliProvider, limited: { memberId: string; raw: string }[], blocked: string[]) => (DecisionOption & { model?: string })[];
  /**
   * 0.5.0: 한도가 풀린 비서의 끊긴 턴을 잇고, 카드가 지켜볼 전달(없으면 null)을 돌려준다. undefined 면 이 팀장은 이어가기 글(USAGE_RESUME_TEXT)로 잇는다.
   * previousId: 앞서 넣은 전달(아직 줄에 있으면 그것을 쓴다).
   */
  resumeCut?: (member: Member, previousId: string | null) => string | null | undefined;
  /** 0.5.0: 이 팀장이 새로 한도에 걸려 보류됐다(이미 보류 중이면 부르지 않는다). 커밋 뒤에 부른다. */
  held?: (member: Member) => void;
  /** 0.5.0: 이 팀장이 한도의 기다림에서 빠졌다(풀려서 답했거나, AI·모델을 바꿨거나, 이을 것이 없다). 커밋 뒤에 부른다. */
  freed?: (memberId: string) => void;
  /** 0.5.0: 이 팀장의 한도는 아직 카드로 알리지 않는가(비서 AI 자동 전환이 어디로 갈지 정한 뒤에 promote 를 부른다). */
  quiet?: (member: Member) => boolean;
  /** 0.5.0: 이 카드에 비서가 다른 AI 로 답하게 하는 선택지를 낼 것인가. 맨 앞에 둔다. */
  answers?: (memberIds: string[]) => { k: string; label: ServerTextRef }[];
  /** 이 팀장이 이 글로 한도에 걸렸을 때 막힌 모델 값들(쓰던 모델, 글에 이름이 나온 모델). 카드가 blockedModels 로 기억한다. */
  limitedModels?: (member: Member, raw: string) => string[];
  /**
   * 이 팀장의 한도가 그 모델(묶음)에만 걸린 것인가(다른 모델로 바꾸면 바로 이어 갈 수 있다). 카드가 모델 선택지를 낼지 정한다.
   * 넣지 않으면 글로만 가른다(modelScopedLimit: Claude 의 모델 크레딧·모델 이름이 붙은 한도). Gemini 는 한도가 모델 묶음마다 따로라 총괄이 /usage 로 정한다.
   */
  modelScoped?: (cli: CliProvider, limited: { memberId: string; raw: string }) => boolean;
}

/** A single host-owned tick; all intent/attempt receipts are committed before external input. */
export class ApiRecovery {
  private state: RecoveryState;
  private readonly now: () => number;
  private running: Promise<void> | null = null;
  /** 이어가는 중인 묶음(groupKey). */
  private readonly resuming = new Set<string>();
  /** 마지막으로 저장한 상태에서 한도를 기다리던 팀장. 저장할 때 견주어 빠진 팀장을 알린다(options.freed). */
  private limitedIds = new Set<string>();
  private readonly resumeTasks = new Set<Promise<unknown>>();
  /**
   * 재우기·모델 변경 전에 한도 메뉴를 Esc 로 닫고 있는 팀장. 메모리에만 둔다: 저장되는 dismissStarted('대표가 누른 이어가기가 진행 중')와
   * 섞이면, 틱이 그 카드 전체를 수동 이어가기로 돌려 다른 팀장에게까지 Esc·이어가기 글을 넣었다(서버가 그 사이 죽으면 다시 뜬 뒤 첫 틱이 그랬다).
   */
  private readonly menuClosing = new Set<string>();
  private started = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastUsageCheck = 0;
  private closed = false;
  /** 0.5.0: 지금 Wi-Fi 가 나쁜가(network-guard.ts). 드문드문 통하는 동안에는 탐침이 두 번 성공해도 장애를 닫지 않는다. */
  linkBad: () => boolean = () => false;
  /**
   * 0.2.7(D4-12): 뜰 때의 정리(prune(false))로 팀장이 빠졌지만 아직 다시 쓰지 않은 한도 카드. start()(총괄이 다 만들어진 뒤)가 곧바로 다시 쓴다.
   * 남은 팀장이 없으면 카드가 닫히고 묶음도 지운다. 남은 팀장이 0명이면 5초 확인 타이머가 켜지지 않아 카드가 영원히 열린 채 남았다(검토).
   */
  private readonly staleCards = new Set<string>();
  constructor(private readonly options: ApiRecoveryOptions) {
    this.now = options.now ?? Date.now;
    this.state = options.store.loadApiRecovery<RecoveryState>("api_recovery") ?? { outage: null, limits: [] };
    // 이전 판이 남긴 상태에는 일정 기준 시각이 없다. 지금부터 센다.
    const at = new Date(this.now()).toISOString();
    for (const a of this.state.outage?.affected ?? []) if (a.exhausted) a.exhaustedAt ??= at;
    for (const g of this.groups()) for (const m of g.members) m.limitedAt ??= at;
    this.limitedIds = this.limitedNow();
    // 0.2.7(D4-12): 지난 판들이 남긴 찌꺼기(지운 팀장, 끝난 이어가기 글, 닫힌 빈 한도 카드)를 뜰 때 한 번 지운다.
    // 카드 글은 여기서 다시 쓰지 않는다(총괄이 다 만들어지기 전이다). 팀장이 빠진 카드는 start() 가 곧바로 다시 쓴다(staleCards).
    try { if (this.prune(false)) this.save(); } catch (error) { console.warn("API 복구 상태 정리 실패:", (error as Error).message); }
  }
  /**
   * 0.2.7(D4-12): 상태에서 더 쓰이지 않는 것을 지운다. 바뀌었으면 true(저장은 부른 쪽이 한다).
   * - 지운 팀장: 이어가기 순서(resumeOrder)·이어가기 글(continuations)·장애의 영향 목록·한도 카드의 팀장에서 뺀다(성공한 턴으로만 빠지던 것이라
   *   지운 팀장은 영원히 남았다). 한도 카드에서 팀장이 빠지면 카드를 다시 쓴다(rewriteCards=false 인 뜰 때는 start() 가 쓴다).
   * - 이어가기 글이 이미 나갔거나 사라졌으면(전달됨·실패·없음) 그 줄을 지운다(남아 있어도 대기열에 없어 쓰이지 않았다).
   * - 팀장이 하나도 없는 한도 카드 묶음은 카드가 닫혔거나 없으면 지운다(다음 한도 실패 때만 걸러지던 것).
   * 이어가기를 포기한 팀장(exhausted)·결과를 기다리는 팀장처럼 살아 있는 항목은 건드리지 않는다.
   */
  private prune(rewriteCards = true): boolean {
    const store = this.options.store;
    const exists = (id: string) => store.getMember(id) !== null;
    let changed = false;
    if (this.state.resumeOrder?.some(id => !exists(id))) { this.state.resumeOrder = this.state.resumeOrder.filter(exists); changed = true; }
    for (const [memberId, deliveryId] of Object.entries(this.state.continuations ?? {})) {
      if (exists(memberId) && ["queued", "held", "delivering"].includes(store.getDelivery(deliveryId)?.status ?? "")) continue;
      delete this.state.continuations![memberId];
      changed = true;
    }
    if (this.state.providers?.some(p => p.members.some(m => !exists(m.memberId)))) {
      for (const p of this.state.providers) p.members = p.members.filter(m => exists(m.memberId));
      this.state.providers = this.state.providers.filter(p => p.members.length > 0);
      changed = true;
    }
    if (this.state.providerSlept?.some(id => !exists(id))) { this.state.providerSlept = this.state.providerSlept.filter(exists); changed = true; }
    for (const id of Object.keys(this.state.storageStopped ?? {})) if (!exists(id)) { delete this.state.storageStopped![id]; changed = true; }
    if (this.state.storageSlept?.some(id => !exists(id))) { this.state.storageSlept = this.state.storageSlept.filter(exists); changed = true; }
    const o = this.state.outage;
    if (o?.affected.some(a => !exists(a.memberId))) { o.affected = o.affected.filter(a => exists(a.memberId)); changed = true; }
    const limits = this.state.limits.filter(group => {
      if (group.members.some(m => !exists(m.memberId))) {
        group.members = group.members.filter(m => exists(m.memberId));
        changed = true;
        // 카드가 없으면 아래에서 묶음째 지운다.
        if (store.getDecision(group.decisionId)) { if (rewriteCards) this.updateCard(group); else this.staleCards.add(group.decisionId); }
      }
      return group.members.length > 0 || (store.getDecision(group.decisionId)?.status ?? "closed") !== "closed";
    });
    if (limits.length !== this.state.limits.length) { this.state.limits = limits; changed = true; }
    const quiet = this.state.quietLimits?.filter(group => group.members.some(m => exists(m.memberId)));
    if (quiet && quiet.length !== this.state.quietLimits!.length) { this.state.quietLimits = quiet; changed = true; }
    return changed;
  }
  /** 한도를 기다리는 모든 묶음. 카드가 있는 것이 먼저다. */
  private groups(): LimitGroup[] { return [...this.state.limits, ...(this.state.quietLimits ?? [])]; }
  private limitedNow(): Set<string> { return new Set(this.groups().flatMap(g => g.members.map(m => m.memberId))); }
  /** 팀장을 명부에서 지운 뒤 부른다(Orchestrator.forgetMember). 그 팀장의 장애·한도·이어가기 찌꺼기를 지운다(D4-12). */
  forget(): void {
    this.transaction(() => { if (this.prune()) this.save(); });
  }
  private exhaust(a: Affected, member: Member): void {
    a.exhausted = true;
    a.exhaustedAt = new Date(this.now()).toISOString();
    // 느린 재시도가 또 실패할 때마다 같은 알림을 되풀이하지 않는다.
    if (!a.exhaustNotified) this.options.notify(member.projectId, textRef("chat.api_resume_failed", { name: member.name }));
    a.exhaustNotified = true;
  }
  private transaction<T>(action: () => T): T {
    const before = structuredClone(this.state);
    try { return this.options.store.transaction(action); }
    catch (error) { this.state = before; throw error; }
  }
  private save(): void {
    this.options.store.transaction(() => {
      if (this.state.quietLimits) {
        this.state.quietLimits = this.state.quietLimits.filter(g => g.members.length > 0);
        if (!this.state.quietLimits.length) delete this.state.quietLimits;
      }
      const now = this.limitedNow(), freed = [...this.limitedIds].filter(id => !now.has(id));
      this.limitedIds = now;
      if (freed.length) this.options.store.afterCommit(() => { for (const id of freed) if (!this.closed && !this.limitedIds.has(id)) this.options.freed?.(id); });
      this.options.store.saveApiRecovery("api_recovery", this.state);
      this.options.store.saveApiRecovery("outage_public", this.outage());
    });
  }
  outage(): ApiOutageState | null {
    const o = this.state.outage, p = this.state.providers?.find(p => p.members.some(m => !m.awaitingResult));
    if (!o?.active && p) {
      const stalled = p.members.filter(m => !m.awaitingResult);
      return { since: p.since, affectedMemberIds: stalled.map(m => m.memberId), lastProbeAt: null, cause: "provider", cli: p.cli, retryAt: stalled.map(m => m.retryAt).sort()[0]! };
    }
    if (!o?.active) return null;
    // 인터넷이 끊긴 동안 AI 회사 장애로 멈춘 팀장도 함께 센다. 둘 다 멈춰 기다리는 팀장이고, 화면의 줄은 하나다.
    const stopped = [...o.affected.filter(a => !a.carried).map(a => a.memberId), ...(this.state.providers ?? []).flatMap(p => p.members.filter(m => !m.awaitingResult).map(m => m.memberId))];
    return { since: o.since, affectedMemberIds: [...new Set(stopped)], lastProbeAt: o.lastProbeAt };
  }
  // ---- 0.5.0: AI 회사 장애. 인터넷 끊김(outage)과 따로 둔다: 탐침이 아니라 다시 해 본 결과로만 끝난다. ----
  /** 턴이 AI 회사 서버의 문제(529·5xx·붐빔)로 끝났다. 대화에는 CLI 마다 한 번만 알리고, 될 때까지 간격을 늘려 가며 이어 본다. */
  providerFailure(member: Member, errorKey?: string): void {
    const store = this.options.store;
    this.transaction(() => {
      let p = this.state.providers?.find(p => p.cli === member.cli);
      let m = p?.members.find(m => m.memberId === member.id);
      if (errorKey && m?.errorKey === errorKey) return;
      const at = new Date(this.now()).toISOString();
      if (!p) { p = { cli: member.cli, since: at, members: [], notifiedProjects: [] }; (this.state.providers ??= []).push(p); }
      if (!m) { m = { memberId: member.id, failedAt: at, retryAt: at, attempts: 0, resumeId: null, awaitingResult: false }; p.members.push(m); }
      if (errorKey) m.errorKey = errorKey;
      m.awaitingResult = false;
      m.failedAt = at;
      m.retryAt = new Date(this.now() + step(PROVIDER_RETRY_MS, m.attempts)).toISOString();
      store.patchMember(member.id, { status: "idle", lastError: "AI 회사 서버 문제로 멈춤", statusObservation: { source: member.backend ?? "core", observedAt: at, freshness: "fresh", ownership: member.statusObservation?.ownership ?? "verified", consecutiveFailures: 0, error: { code: "network_outage", note: "AI 회사 서버 문제로 멈춤" } } });
      this.holdPending(member.id, "api_outage");
      const first = p.notifiedProjects.length === 0, tell = !p.notifiedProjects.includes(member.projectId);
      if (tell) p.notifiedProjects.push(member.projectId);
      this.save();
      if (this.started) this.start();
      if (tell) this.options.notify(member.projectId, textRef("chat.provider_outage", { cli: usageCliName(member.cli) }), first);
    });
  }
  private stalled(memberId: string): Stalled | null {
    for (const p of this.state.providers ?? []) for (const m of p.members) if (m.memberId === memberId) return m;
    return null;
  }
  /** AI 회사 장애로 멈춰 다시 해 볼 때를 기다리는가(보류 문장을 가른다). */
  providerHeld(memberId: string): boolean { return this.stalled(memberId)?.awaitingResult === false; }
  private resumeStalled(m: Stalled): void {
    const member = this.options.store.getMember(m.memberId)!;
    this.transaction(() => {
      m.attempts++;
      if (member.status === "asleep") {
        // 재운 팀장은 깨우지 않는다. 표시만 남기고 놓아주어, 깨어날 때 이어가기 글을 먼저 넣는다(resumeWoken).
        this.dropStalled(m.memberId);
        (this.state.providerSlept ??= []).push(m.memberId);
      } else {
        m.resumeId = this.enqueueResume(member, m.resumeId, PROVIDER_RESUME_TEXT);
        m.awaitingResult = true;
      }
      if (member.statusObservation?.error?.code === "network_outage") this.options.store.patchMember(member.id, { lastError: null, statusObservation: { ...member.statusObservation, error: null } });
      this.save();
    });
  }
  private dropStalled(memberId: string): ProviderOutage | null {
    this.wokenProvider(memberId);
    const p = this.state.providers?.find(p => p.members.some(m => m.memberId === memberId));
    if (!p) return null;
    p.members = p.members.filter(m => m.memberId !== memberId);
    if (!p.members.length) this.state.providers = this.state.providers!.filter(other => other !== p);
    return p;
  }
  /** 잠든 채 AI 회사 장애에서 놓아준 팀장의 표시를 지운다. 있었으면 true. */
  private wokenProvider(memberId: string): boolean {
    if (!this.state.providerSlept?.includes(memberId)) return false;
    this.state.providerSlept = this.state.providerSlept.filter(id => id !== memberId);
    return true;
  }
  private retryStalled(): void {
    const due = (this.state.providers ?? []).flatMap(p => p.members).filter(m => !m.awaitingResult && this.now() >= Date.parse(m.retryAt));
    for (const m of due) {
      const member = this.options.store.getMember(m.memberId);
      if (this.closed || !member || this.options.store.requireProject(member.projectId).archived) continue;
      this.resumeStalled(m);
      this.options.pump(m.memberId);
    }
  }

  networkFailure(member: Member, ended = true, errorKey?: string): void {
    const store = this.options.store;
    this.transaction(() => {
      let o = this.state.outage;
      const previous = o?.affected.find(a => a.memberId === member.id);
      if (errorKey && previous?.errorKey === errorKey) return;
      const starting = !o || !o.active && !previous?.awaitingResult && !previous?.exhausted;
      if (!o || !o.active && !previous?.awaitingResult && !previous?.exhausted) {
        // 앞 장애에서 포기해 둔 팀장은 옮겨 담는다. 새 기록으로 덮으면 그 팀장의 느린 재시도가 사라져 끊긴 일을 한 채 영영 멈췄다.
        const carried = (o?.affected ?? []).filter(a => a.memberId !== member.id && (a.exhausted || a.slept) && store.getMember(a.memberId)).map(a => ({ ...a, carried: true }));
        o = { id: randomUUID(), since: new Date(this.now()).toISOString(), active: true, lastProbeAt: null, successes: 0, affected: carried, notifiedProjects: [] };
      }
      // Older recovery state only announced the first affected project.
      o.notifiedProjects ??= o.affected.length ? [store.getMember(o.affected[0]!.memberId)?.projectId].filter((id): id is string => !!id) : [];
      o.active = true;
      if (starting) o.successes = 0;
      let a = o.affected.find(a => a.memberId === member.id);
      const newFailure = !a || ended && !a.ended;
      if (newFailure) { o.successes = 0; o.revision = (o.revision ?? 0) + 1; }
      if (!a) { a = { memberId: member.id, ended, attempts: 0, resumeId: null, awaitingResult: false, exhausted: false }; o.affected.push(a); }
      delete a.carried; delete a.slept;
      if (errorKey) a.errorKey = errorKey;
      a.ended ||= ended;
      a.awaitingResult = false;
      a.succeeded = false;
      if (ended && a.attempts >= 3 && !a.exhausted) this.exhaust(a, member);
      this.state.outage = o;
      if (ended) this.dropStalled(member.id);
      if (ended) store.patchMember(member.id, { status: "idle", lastError: "인터넷 연결 문제로 멈춤", statusObservation: { source: member.backend ?? "core", observedAt: new Date(this.now()).toISOString(), freshness: "fresh", ownership: member.statusObservation?.ownership ?? "verified", consecutiveFailures: 0, error: { code: "network_outage", note: "인터넷 연결 문제로 멈춤" } } });
      this.holdPending(member.id, "api_outage");
      const notifyProject = !o.notifiedProjects.includes(member.projectId);
      const alertOwner = o.notifiedProjects.length === 0;
      if (notifyProject) o.notifiedProjects.push(member.projectId);
      this.save();
      if (this.started) this.start();
      const stopped = () => o.affected.filter(a => !a.carried && store.getMember(a.memberId)?.projectId === member.projectId).length;
      if (notifyProject) {
        const messageId = this.linkNotice(member.projectId, textRef("chat.api_outage", { count: String(stopped()) }), alertOwner);
        if (messageId) { (o.noticeIds ??= {})[member.projectId] = messageId; this.save(); }
      } else if (newFailure && o.noticeIds?.[member.projectId]) {
        // 첫 팀장이 멈춘 순간의 수로 굳지 않게, 뒤이어 멈춘 팀장이 있으면 같은 글의 수를 고친다.
        store.retextSystemMessage(o.noticeIds[member.projectId]!, textRef("chat.api_outage", { count: String(stopped()) }));
      }
    });
  }
  /** 0.5.0: '불안정·돌아옴' 글을 남긴다. 30분 안에 되풀이됐으면 앞 글을 고치고 대표에게 다시 알리지 않는다. 첫 장애의 '돌아옴'은 새 글이다. */
  private linkNotice(projectId: string, text: ServerTextRef, alertOwner: boolean): string | null {
    const last = this.state.linkNotices?.[projectId], at = new Date(this.now()).toISOString();
    const repeat = !!last && this.now() - Date.parse(last.at) < NOTICE_REPEAT_MS && (last.repeat || text.code === "chat.api_outage");
    let id = repeat && this.options.store.retextSystemMessage(last.id, text, LINK_NOTICES) ? last.id : null;
    const edited = id !== null;
    if (!id) {
      const made = this.options.notify(projectId, text, alertOwner);
      if (typeof made !== "string") return null;
      id = made;
    }
    (this.state.linkNotices ??= {})[projectId] = { id, at, repeat: edited };
    return id;
  }
  /**
   * 0.5.0: Wi-Fi 가 다시 좋아졌다고 확인됐다. 열린 장애는 다음 탐침을 기다리지 않고 지금 한 번 확인해 닫는다.
   * reconnected: 서버가 껐다 켜서 되살렸을 때 나빠진 때와 다시 연결한 때. 영향받은 프로젝트에 한 번씩, 대표에게는 한 번만 알린다.
   */
  async linkRecovered(reconnected: { from: string; to: string } | null): Promise<void> {
    await this.running?.catch(() => {});
    if (this.closed) return;
    const o = this.state.outage;
    if (reconnected && !o?.active) {
      // 장애는 벌써 닫혔다. 나쁜 동안(재기 시작한 때보다 조금 앞서 멈춘 것까지) 알림을 받은 프로젝트에만 적는다.
      const since = Date.parse(reconnected.from) - 5 * 60_000;
      this.transaction(() => {
        const told = Object.entries(this.state.linkNotices ?? {}).filter(([id, notice]) => Date.parse(notice.at) >= since && this.options.store.getProject(id)).map(([id]) => id);
        told.forEach((projectId, i) => this.tellReconnected(projectId, reconnected, i === 0));
        this.save();
      });
    }
    if (!o?.active) return;
    if (reconnected) this.state.reconnected = reconnected;
    o.successes = Math.max(o.successes, 1);
    o.lastProbeAt = null;
    this.save();
    this.start();
    await this.tick();
  }
  private tellReconnected(projectId: string, { from, to }: { from: string; to: string }, alertOwner: boolean): void {
    this.options.notify(projectId, textRef("chat.wifi_reconnected", { from: sinceParam(from, this.now()), to: sinceParam(to, this.now()) }), alertOwner);
    // 이 글은 남긴다. 다음에 또 끊기면 이 글이나 그 앞 글을 고치지 않고 새로 쓴다.
    delete this.state.linkNotices?.[projectId];
  }
  /**
   * 0.2.10: 이 장애에 걸린 CLI 들. 영향받은 팀장 가운데 아직 있고 보관되지 않은 프로젝트의 팀장의 CLI 다(보관한 프로젝트는 돌지 않는다).
   * 장애는 하나뿐이지만, Gemini 쪽 장애가 Claude·Codex 를 묶지 않게(또 그 반대도) 이것으로 탐침 주소와 한도 이어가기 보류를 가른다.
   */
  private outageClis(o: Outage): Set<CliProvider> {
    const clis = new Set<CliProvider>();
    for (const a of o.affected) {
      if (a.carried) continue;
      const member = this.options.store.getMember(a.memberId);
      if (member && !this.options.store.getProject(member.projectId)?.archived) clis.add(member.cli);
    }
    return clis;
  }
  /** Gemini 팀장만 걸린 장애인가(걸린 CLI 를 하나도 모르면 아니다: 0.2.9 처럼 다룬다). */
  private geminiOnly(clis: Set<CliProvider>): boolean {
    return clis.size > 0 && [...clis].every(cli => cli === "gemini");
  }
  /**
   * 열린 장애가 이 CLI 의 팀장을 붙잡는가(한도 이어가기를 미룰지). Gemini 는 Gemini 팀장이 걸렸을 때만이다. Claude·Codex 는 Gemini 팀장만 걸린 장애가 아니면
   * 0.2.9 처럼 서로 묶인다(Claude 장애 중에는 Codex 한도도 기다린다).
   */
  private outageHolds(cli: CliProvider): boolean {
    const o = this.state.outage;
    if (!o?.active) return false;
    const clis = this.outageClis(o);
    return cli === "gemini" ? clis.has("gemini") : !this.geminiOnly(clis);
  }
  holdReason(memberId: string): "api_outage" | "usage_limit" | null {
    if (this.providerHeld(memberId)) return "api_outage";
    if (this.state.outage?.affected.some(a => a.memberId === memberId && (this.state.outage!.active && !a.carried || a.exhausted))) return "api_outage";
    return this.usageLimited(memberId) ? "usage_limit" : null;
  }
  private holdPending(memberId: string, reason: string): void {
    const member = this.options.store.getMember(memberId);
    for (const d of this.options.store.listPending(memberId)) {
      if (heldAsleep(member, d)) continue;
      this.options.store.markHeld(d.id, reason);
      if (d.refType === "message" && d.refId) this.options.store.setMessageDelivery(d.refId, "held", reason !== "api_outage" ? USAGE_WAIT_NOTE : this.providerHeld(memberId) ? PROVIDER_OUTAGE_NOTE : API_OUTAGE_NOTE);
    }
  }
  /** 이 직원이 사용 한도로 보류 중인가(한도가 풀려 이어가기를 넣고 결과를 기다리는 중이면 아니다). */
  usageLimited(memberId: string): boolean {
    return this.groups().some(g => g.members.some(m => m.memberId === memberId && !m.awaitingResult));
  }
  /**
   * 사용 한도로 멈춘 직원의 모델을 바꿔 같은 대화를 이어 열 때(팀장 설정·총괄의 team_model). 그 직원의 한도 보류만 푼다.
   * 같은 계정(같은 CLI)의 다른 직원은 그대로 보류하고, 한도 카드는 남은 직원으로 고친다(남은 직원이 없으면 닫힌다).
   * 한도로 붙잡아 둔 전달은 다시 줄에 세운다. 새 모델도 한도에 걸리면 평소처럼 다시 보류된다(usageFailure).
   */
  releaseMember(memberId: string): void {
    const store = this.options.store;
    this.transaction(() => {
      for (const group of this.groups()) {
        if (!group.members.some(m => m.memberId === memberId)) continue;
        group.members = group.members.filter(m => m.memberId !== memberId);
        this.updateCard(group);
      }
      store.clearUsageRetry(memberId);
      for (const d of store.listPending(memberId)) {
        if (d.status !== "held" || d.holdReason !== "usage_limit") continue;
        store.setDeliveryStatus(d.id, "queued");
        if (d.refType === "message" && d.refId) store.setMessageDelivery(d.refId, "queued");
      }
      const member = store.getMember(memberId);
      if (member) store.patchMember(member.id, { blockedReason: null, ...(member.fenceCode === "usage_wait" ? { lastError: null } : {}),
        ...(member.statusObservation?.error?.code === "usage_limit" ? { statusObservation: { ...member.statusObservation, error: null } } : {}) });
      this.save();
    });
  }
  /** 이어가기 글을 넣는다. 기다리던 다른 전달보다 먼저, 혼자 나간다(prioritize). 아직 나가지 않은 이어가기 글이 있으면 그것을 쓴다. */
  continueAfter(member: Member, text: string): string {
    return this.transaction(() => {
      delete this.state.storageStopped?.[member.id];
      const id = this.enqueueResume(member, null, text);
      this.save();
      return id;
    });
  }
  /**
   * 이 직원 화면의 사용 한도 메뉴를 Esc 로만 닫는다(재우기·모델 변경으로 세션을 끝내기 전에). Enter·숫자·화살표는 보내지 않는다:
   * 메뉴의 선택지가 유료 크레딧 구매일 수 있다(dismiss 가 지문을 다시 확인하고 Esc 한 번만 보낸다). 메뉴가 없으면 할 일이 없다.
   * 닫는 동안(menuClosing, 메모리에만)과 닫은 뒤(지문을 지운다)에, 메뉴가 사라진 것을 '대표가 터미널에서 직접 풀었다'로 읽어 보류를 풀지 않게 한다.
   * closed: 메뉴가 떠 있었고 Esc 로 닫았다(닫는 동안 온 상태 이벤트는 버려졌다. 뒤에 끝내기가 실패하면 부른 쪽이 상태를 다시 적는다).
   */
  async closeMenu(member: Member): Promise<{ ok: boolean; note?: string; closed?: boolean }> {
    const snapshot = await this.options.inspect(member).catch((error: unknown) => {
      if (error instanceof NoTerminalError) return { menu: null, state: null };
      throw error;
    });
    if (!snapshot.menu) return { ok: true, closed: false };
    this.menuClosing.add(member.id);
    try {
      const result = await this.options.dismiss(member, snapshot.menu.fingerprint);
      if (result.ok) {
        const limited = this.groups().flatMap(g => g.members).filter(m => m.memberId === member.id);
        for (const m of limited) m.fingerprint = null;
        if (limited.length) this.save();
      }
      return { ...result, closed: result.ok };
    } finally { this.menuClosing.delete(member.id); }
  }
  /** 저장 공간이 없어 이 팀장의 턴이 끊겼다. */
  storageFailure(memberId: string): void {
    this.transaction(() => { (this.state.storageStopped ??= {})[memberId] = new Date(this.now()).toISOString(); this.save(); });
  }
  /** 저장 공간이 없어 멈춘 채인 팀장. 그 뒤에 글을 받아 다시 일한 팀장은 뺀다. */
  storageWaiting(): Member[] {
    const waiting: Member[] = [];
    let changed = false;
    for (const [id, at] of Object.entries(this.state.storageStopped ?? {})) {
      const member = this.options.store.getMember(id);
      if (member && !this.options.store.receivedSince(id, at)) { waiting.push(member); continue; }
      delete this.state.storageStopped![id];
      changed = true;
    }
    if (changed) this.save();
    return waiting;
  }
  /** 자리가 돌아왔지만 이 팀장은 잠들어 있다. 깨우지 않고, 깨어날 때 잇게 표시만 옮긴다. */
  storageAsleep(memberId: string): void {
    this.transaction(() => {
      delete this.state.storageStopped?.[memberId];
      if (!this.state.storageSlept?.includes(memberId)) (this.state.storageSlept ??= []).push(memberId);
      this.save();
    });
  }
  preservesOrder(memberId: string): boolean { return this.state.resumeOrder?.includes(memberId) ?? false; }
  finishNetwork(memberId: string, provider = true): void {
    if (provider && this.dropStalled(memberId)) this.save();
    const a = this.state.outage?.affected.find(a => a.memberId === memberId);
    if (a?.awaitingResult) { a.awaitingResult = false; a.ended = false; this.save(); }
  }
  /**
   * 이어가기를 포기해 멈춰 둔 직원을 대표의 뜻으로 다시 푼다(전달 '다시 확인', 그 직원에게 새로 보낸 말).
   * 장애가 진행 중이면 그대로 둔다(앞 장애에서 옮겨 온 팀장은 이 장애에 걸린 것이 아니므로 푼다). 풀린 뒤 또 실패하면 새 사고로 다시 센다.
   */
  releaseExhausted(memberId: string): boolean {
    const stalled = this.stalled(memberId);
    if (stalled && !stalled.awaitingResult) { this.resumeStalled(stalled); return true; }
    const o = this.state.outage, a = o?.affected.find(a => a.memberId === memberId);
    if (!o || o.active && !a?.carried || !a?.exhausted) return false;
    a.exhausted = false; a.exhaustedAt = null; a.ended = false; a.awaitingResult = false;
    const member = this.options.store.getMember(memberId);
    if (member && ["network_outage", "network_retry"].includes(member.statusObservation?.error?.code ?? "")) this.options.store.patchMember(member.id, { lastError: null, statusObservation: { ...member.statusObservation!, error: null } });
    this.save();
    return true;
  }
  /** 포기한 뒤에 대표가 새로 보낸 말·결재 답이 기다리고 있으면 푼다. */
  releaseForOwnerInput(memberId: string, pending: Delivery[]): boolean {
    const stalled = this.stalled(memberId);
    if (stalled) return pending.some(d => (d.kind === "user_message" || d.kind === "answer" || d.kind === "request") && d.createdAt > stalled.failedAt) && this.releaseExhausted(memberId);
    const o = this.state.outage, a = o?.affected.find(a => a.memberId === memberId);
    if (!o || o.active && !a?.carried || !a?.exhausted) return false;
    const since = a.exhaustedAt ?? "";
    // 0.3.0: 비서가 PM 에게 넘긴 대표 요청(request)도 대표가 새로 보낸 말이다(모드가 꺼진 프로젝트에는 이 종류가 없다).
    return pending.some(d => (d.kind === "user_message" || d.kind === "answer" || d.kind === "request") && d.createdAt > since) && this.releaseExhausted(memberId);
  }
  /** Send a continuation alone before any previously queued input. */
  prioritize(memberId: string, deliveries: Delivery[]): Delivery[] {
    const ids = [this.state.continuations?.[memberId], this.state.outage?.affected.find(a => a.memberId === memberId)?.resumeId, ...this.groups().flatMap(g => g.members.filter(m => m.memberId === memberId).map(m => m.resumeId))];
    const first = deliveries.find(d => ids.includes(d.id));
    // 0.5.0: 끊긴 비서 턴은 대표 글을 다시 넣어 잇는다. 그 글과 붙는 안내가 갈라지지 않게 기다리던 것과 한 봉투로 보낸다.
    return first?.kind === "system" && !first.text.startsWith(CUT_RESUME_HEAD) ? [first] : deliveries;
  }
  /**
   * 사용 한도로 멈춘 팀장을 보류하고 카드에 올린다. hint.resetsAt: 화면·글 밖에서 안 초기화 시각(Gemini 상태줄의 한도 묶음). 메뉴의 시각 다음, 글 속 시각보다 먼저 쓴다.
   */
  usageFailure(member: Member, raw: string, menu: UsageMenu | null = null, errorKey?: string, hint: { resetsAt?: string | null; /** 이미 아는 한도를 다시 거는 것이다. 때를 모르면 모르는 대로 두고 글을 다시 읽지 않는다. */ known?: boolean } = {}): void {
    const store = this.options.store;
    const fresh = !this.usageLimited(member.id);
    const hinted = hint.resetsAt && Number.isFinite(Date.parse(hint.resetsAt)) ? new Date(Date.parse(hint.resetsAt)).toISOString() : null;
    this.transaction(() => {
      this.state.limits = this.state.limits.filter(g => g.members.length > 0);
      const group = this.groups().find(g => g.cli === member.cli && g.members.some(m => m.memberId === member.id)) ?? (this.options.quiet?.(member) ? this.quietGroup(member.cli) : this.cardGroup(member));
      let limited = group.members.find(m => m.memberId === member.id);
      if (!menu && errorKey && limited?.errorKey === errorKey) return;
      if (!limited) { limited = { memberId: member.id, fingerprint: menu?.fingerprint ?? null, raw, resetsAt: menu?.resetsAt ?? hinted ?? (hint.known ? null : parseUsageReset(raw, this.now())), resumeId: null, awaitingResult: false, autoAttempted: null, failure: null, limitedAt: new Date(this.now()).toISOString() }; group.members.push(limited);
        if (limited.resetsAt && !hinted && resetJustPassed(raw, this.now())) limited.checkSoon = true; }
      else {
        const before = limited.resetsAt;
        const again = limited.awaitingResult;
        const passed = !again && !hinted && resetJustPassed(raw, this.now());
        // 이미 아는 한도를 다시 읽었다(서버를 다시 켬, 실행 엔진 연결이 돌아옴). 날짜 없는 'resets 3pm' 을 3시가 지난 뒤 다시 계산하면 내일 3시가 돼
        // 자동 이어가기가 하루 늦어졌다. 같은 창이거나(지문), 턴 오류로 먼저 안 시각이 이미 지났으면 처음 읽은 시각을 지킨다. 이어간 뒤 다시 걸린 것이면 새로 읽는다.
        const known = !again && !!before && (!!menu && menu.fingerprint === limited.fingerprint || passed && Date.parse(before) <= this.now());
        if (again) {
          group.stillLimited = true; limited.awaitingResult = false; if (!menu) limited.fingerprint = null;
          // 이어갔는데 다시 걸렸다. 한 번으로 끝내지 않고 간격을 벌려 가며 다시 이어 본다.
          limited.relimits = (limited.relimits ?? 0) + 1;
          limited.autoNextAt = new Date(this.now() + step(USAGE_PROBE_MS, limited.relimits - 1)).toISOString();
        }
        limited.fingerprint = menu?.fingerprint ?? limited.fingerprint;
        limited.raw = raw;
        // Relative reset text is parsed once per occurrence, never moved forward by polling.
        // A failed continuation is a new occurrence, so its text is read again.
        if (!known) limited.resetsAt = menu?.resetsAt ?? hinted ?? (again ? parseUsageReset(raw, this.now()) ?? limited.resetsAt : limited.resetsAt ?? parseUsageReset(raw, this.now()));
        // 0.5.0: 비서가 적힌 때가 지난 뒤 이어 봤는데 또 같은 글로 막혔다. 그 시각은 풀리는 때가 아니다. 내일로 미루지 않고 때를 모르는 한도로 기다린다.
        if (again && member.kind === "secretary" && !menu && !hinted && limited.resetsAt && (Date.parse(limited.resetsAt) <= this.now() || resetJustPassed(raw, this.now()) && !/week/i.test(raw))) { limited.resetsAt = null; delete limited.checkSoon; }
        // 처음 알게 된 시각이 방금 지난 때면(서버가 꺼진 사이 풀렸을 수 있다) 내일을 기다리기 전에 곧 한 번 해 본다.
        if (passed && !before) limited.checkSoon = true;
        // 새 초기화 시각이 나왔으면 그 시각에 맞춰 처음부터 다시 센다.
        if (limited.resetsAt && limited.resetsAt !== before && Date.parse(limited.resetsAt) > this.now()) { limited.autoAttempts = 0; limited.autoNextAt = null; limited.relimits = 0; }
      }
      if (!limited.resetsAt) {
        group.rawEvidence ??= [];
        if (!group.rawEvidence.includes(raw)) group.rawEvidence.push(raw);
      }
      if (errorKey) limited.errorKey = errorKey;
      // 이 팀장이 걸린 모델을 카드가 기억한다. 그 팀장이 모델을 바꿔 카드에서 빠져도 다시 선택지로 내지 않는다.
      const blocked = this.options.limitedModels?.(member, raw) ?? [];
      if (blocked.length) group.blockedModels = [...new Set([...(group.blockedModels ?? []), ...blocked.map(m => m.toLowerCase())])];
      store.appendActivity(member.id, "error", raw, `usage:${group.decisionId || limited.limitedAt}:${member.id}:${createHash("sha256").update(raw).digest("hex")}`);
      store.patchMember(member.id, { status: menu ? "blocked" : "error", lastError: USAGE_WAIT_NOTE, fenceCode: "usage_wait", blockedReason: "usage_limit", statusObservation: { source: member.backend ?? "core", observedAt: new Date(this.now()).toISOString(), freshness: "fresh", ownership: member.statusObservation?.ownership ?? "verified", consecutiveFailures: 0, error: { code: "usage_limit", note: raw } } });
      this.holdPending(member.id, "usage_limit");
      this.updateCard(group);
      this.save();
      if (fresh) store.afterCommit(() => this.options.held?.(member));
      if (this.started) this.start();
    });
  }
  /** 그 AI 의 한도 카드 묶음. 없으면 이 팀장의 프로젝트에 카드를 만든다. */
  private cardGroup(member: Member): LimitGroup {
    const store = this.options.store, existing = this.state.limits.find(g => g.cli === member.cli);
    if (existing) return existing;
    // Y: 첫 카드는 곧바로 updateCard 가 코드와 함께 다시 그린다. 선택지 이름만 코드로 둔다.
    const card = store.createDecision({ projectId: member.projectId, who: "시스템", title: store.renderText(textRef("card.usage_limit.title_initial")), options: [USAGE_RESUME_OPTION],
      texts: { options: { [USAGE_RESUME_OPTION.k]: { label: textRef("card.usage_limit.option_resume") } } } });
    const group: LimitGroup = { cli: member.cli, decisionId: card.id, stillLimited: false, members: [] };
    this.state.limits.push(group);
    return group;
  }
  private quietGroup(cli: CliProvider): LimitGroup {
    const group: LimitGroup = { cli, decisionId: "", stillLimited: false, members: [] };
    (this.state.quietLimits ??= []).push(group);
    return group;
  }
  // ---- 0.5.0: 비서 AI 자동 전환(secretary-auto-switch.ts)이 부르는 것 ----
  /** 한도의 때를 재는 시계. */
  clock(): number { return this.now(); }
  /** 이 팀장이 기다리는 한도. 없으면 null. */
  limitOf(memberId: string): { cli: CliProvider; raw: string; resetsAt: string | null; decisionId: string | null; checkSoon?: true } | null {
    for (const g of this.groups()) for (const m of g.members) if (m.memberId === memberId) return { cli: g.cli, raw: m.raw, resetsAt: m.resetsAt, decisionId: g.decisionId || null, ...(m.checkSoon ? { checkSoon: true as const } : {}) };
    return null;
  }
  /** 카드 없이 기다리던 비서를 한도 카드에 올린다(없으면 카드를 만든다). 이미 카드에 있으면 선택지만 다시 쓴다. 그 카드의 id 를 준다. */
  promote(memberId: string): string | null {
    const member = this.options.store.getMember(memberId);
    if (!member) return null;
    return this.transaction(() => {
      this.state.limits = this.state.limits.filter(g => g.members.length > 0);
      const from = this.groups().find(g => g.members.some(m => m.memberId === memberId));
      if (!from) return null;
      if (from.decisionId) { this.updateCard(from); this.save(); return from.decisionId; }
      const to = this.cardGroup(member);
      to.members.push(...from.members);
      from.members = [];
      if (from.blockedModels) to.blockedModels = [...new Set([...(to.blockedModels ?? []), ...from.blockedModels])];
      if (from.rawEvidence) to.rawEvidence = [...new Set([...(to.rawEvidence ?? []), ...from.rawEvidence])];
      this.updateCard(to);
      this.save();
      return to.decisionId;
    });
  }
  /** 비서를 카드에서 내린다. 비서만 걸린 카드는 닫힌다. 팀원도 걸린 카드면 그대로 두고 선택지만 다시 쓴다. 기다림은 이어진다. */
  demote(memberId: string): void {
    this.transaction(() => {
      const from = this.state.limits.find(g => g.members.some(m => m.memberId === memberId));
      if (!from) return;
      if (!from.members.some(m => !m.awaitingResult && this.options.store.getMember(m.memberId)?.kind !== "secretary")) {
        const to = this.quietGroup(from.cli);
        to.members = from.members.filter(m => m.memberId === memberId);
        from.members = from.members.filter(m => m.memberId !== memberId);
        if (from.blockedModels) to.blockedModels = [...from.blockedModels];
      }
      this.updateCard(from);
      this.save();
    });
  }
  /** 원래 AI 를 다시 쓸 수 있다고 확인했다. 때를 기다리지 않고 바로 이어 본다. */
  retryNow(memberId: string): void {
    this.transaction(() => {
      for (const g of this.groups()) for (const m of g.members) if (m.memberId === memberId && !m.awaitingResult) { m.due = true; m.autoNextAt = null; }
      this.save();
    });
    this.lastUsageCheck = 0;
    void this.tick().catch(error => console.warn("한도가 풀린 비서를 잇지 못했습니다:", (error as Error).message));
  }
  /**
   * 한도로 멈춘 팀장의 초기화 시각을 뒤늦게 알았다(Gemini: /usage 의 그 팀장 모델 묶음). 앞으로의 시각이고 지금 아는 것과 다를 때만 바꾸고,
   * 자동 이어가기 일정을 그 시각에 맞춰 처음부터 다시 센다(usageFailure 가 새 시각을 받을 때와 같다). 이어가기를 넣고 결과를 기다리는 중이면 건드리지 않는다.
   * 바꿨으면 true.
   */
  noteUsageReset(memberId: string, resetsAt: string | null): boolean {
    const at = resetsAt && Number.isFinite(Date.parse(resetsAt)) ? new Date(Date.parse(resetsAt)).toISOString() : null;
    if (!at || Date.parse(at) <= this.now()) return false;
    return this.transaction(() => {
      let changed = false;
      for (const group of this.groups()) {
        const mine = group.members.filter(m => m.memberId === memberId && !m.awaitingResult && m.resetsAt !== at);
        if (!mine.length) continue;
        for (const limited of mine) { limited.resetsAt = at; limited.autoAttempts = 0; limited.autoNextAt = null; limited.relimits = 0; }
        // 시각을 알게 된 팀장의 글은 카드의 '근거 글'(시각을 모를 때만 싣는다)에서 뺀다.
        if (group.rawEvidence) {
          const kept = group.members.filter(m => !m.resetsAt).map(m => m.raw);
          group.rawEvidence = group.rawEvidence.filter(raw => kept.includes(raw));
          if (!group.rawEvidence.length) delete group.rawEvidence;
        }
        this.updateCard(group);
        changed = true;
      }
      if (changed) this.save();
      return changed;
    });
  }
  private updateCard(group: LimitGroup): void {
    if (!group.decisionId) return;
    const waiting = group.members.filter(m => !m.awaitingResult || !m.resumeId || this.options.store.getDelivery(m.resumeId)?.status !== "delivered");
    const times = waiting.map(m => m.resetsAt).filter((t): t is string => !!t).sort();
    const resetsAt = times.at(-1) ?? null;
    const card = this.options.store.requireDecision(group.decisionId);
    // 선택지: 한도에 걸리지 않은 모델마다 하나(먼저), 그다음 이어가기. 팀장이 빠지거나 모델 목록이 바뀌면 다시 계산한다(틱마다 이 함수가 돈다).
    // 모델에 한정된 한도가 하나도 없으면(5시간·주간·Codex 등 계정 전체의 한도) 모델을 바꿔도 곧바로 다시 걸리므로 모델 선택지를 내지 않는다.
    const models: (DecisionOption & { model?: string })[] = !waiting.length ? card.options.filter(o => o.k.startsWith(USAGE_MODEL_PREFIX) && !o.k.startsWith(ANSWER_PREFIX))
      : waiting.some(m => this.options.modelScoped ? this.options.modelScoped(group.cli, { memberId: m.memberId, raw: m.raw }) : modelScopedLimit(m.raw)) ? this.options.choices?.(group.cli, waiting.map(m => ({ memberId: m.memberId, raw: m.raw })), group.blockedModels ?? []) ?? [] : [];
    const first = this.cardLead(group, waiting, resetsAt, models.length > 0);
    const names = waiting.map(m => `${this.options.store.getMember(m.memberId)?.name ?? m.memberId}${m.failure ? ` — ${m.failure}` : ""}`).join("\n");
    const raw = (group.rawEvidence ?? group.members.filter(m => !m.resetsAt).map(m => m.raw)).join("\n\n");
    const open = waiting.length > 0 && (card.status !== "closed" || card.usageLimit?.memberIds.length === 0);
    if (!open) group.stillLimited = false;
    const usage = { cli: group.cli, resetsAt, memberIds: waiting.map(m => m.memberId), stillLimited: group.stillLimited };
    if (!waiting.length) {
      // 기다리는 팀장이 없으면 글은 그대로 두고 선택지만 맞춘다(이어가기는 카드에 있던 것 그대로).
      this.options.store.updateUsageDecision(card.id, usage, card.title, card.detail, open, [...models, card.options.find(o => o.k === USAGE_RESUME_OPTION.k) ?? USAGE_RESUME_OPTION]);
      return;
    }
    // Y: 제목·본문·선택지 이름을 코드로 넘겨 보고 언어로 그린다(보고 언어 한국어면 예전 글과 글자까지 같다).
    const answers = this.options.answers?.(waiting.map(m => m.memberId)) ?? [];
    const options = [...answers.map(({ k, label }) => ({ k, label: this.options.store.renderText(label) })), ...models.map(({ model: _model, ...option }) => option), USAGE_RESUME_OPTION];
    const optionTexts: Record<string, { label: ServerTextRef }> = { [USAGE_RESUME_OPTION.k]: { label: textRef("card.usage_limit.option_resume") } };
    for (const { k, label } of answers) optionTexts[k] = { label };
    for (const option of models) if (option.model) optionTexts[option.k] = { label: textRef("card.usage_limit.option_model", { model: option.model }) };
    const text = textRef(raw ? "card.usage_limit" : "card.usage_limit.short", { lead: first, names, ...(raw ? { raw } : {}), cli: usageCliName(group.cli), count: String(waiting.length) });
    this.options.store.updateUsageDecision(card.id, usage, card.title, card.detail, open, options, { text, options: optionTexts });
  }
  /**
   * 카드의 첫 문단. 계정이 여러 개라고 가정하지 않는다: 기다리면 저절로 이어 간다는 것, 바로 이어 가려면 다른 모델을 고르면 된다는 것,
   * 다른 계정으로 로그인했거나 한도를 늘렸으면 '이어가기'를 누르면 된다는 것을 차례로 적는다.
   */
  private cardLead(group: LimitGroup, waiting: Limited[], resetsAt: string | null, hasModels: boolean): ServerTextRef {
    // Y: 글은 shared/server-text.ts 의 card.usage_limit.* (예전 문장과 글자까지 같다. tests/server-text.test.ts 대조).
    if (group.stillLimited) return textRef(hasModels ? "card.usage_limit.still_models" : "card.usage_limit.still_wait");
    const credit = waiting.map(m => modelCreditLimit(m.raw)).find(c => c !== null) ?? null;
    const at = resetsAt ? { at: resetsAt } : null;
    const core = credit
      ? credit.model ? textRef(at ? "card.usage_limit.credit_named_at" : "card.usage_limit.credit_named", { model: credit.model, ...(at ? { at } : {}) })
        : textRef(at ? "card.usage_limit.credit_at" : "card.usage_limit.credit", at ? { at } : undefined)
      : at ? textRef("card.usage_limit.reset_at", { at }) : textRef("card.usage_limit.probe");
    return textRef(hasModels ? "card.usage_limit.lead_models" : "card.usage_limit.lead", { core });
  }
  /** 이 카드에서 대표가 고른 마지막 모델 선택지. */
  answeredWith(decisionId: string): string | null {
    return this.state.limits.find(g => g.decisionId === decisionId)?.answered ?? null;
  }
  /** 카드에서 모델 선택지를 골랐다. 같은 답이 다시 오면 한 번만 하도록 적어 둔다. */
  noteAnswer(decisionId: string, choice: string): void {
    const group = this.state.limits.find(g => g.decisionId === decisionId);
    if (!group) return;
    group.answered = choice;
    this.save();
  }
  /** 카드에서 고른 모델로 바꾸지 못한 팀장: 카드에 남기고 이름 옆에 까닭을 적는다. */
  noteFailure(memberId: string, note: string): void {
    this.transaction(() => {
      for (const group of this.groups()) {
        const limited = group.members.filter(m => m.memberId === memberId);
        if (!limited.length) continue;
        for (const m of limited) m.failure = note;
        this.updateCard(group);
      }
      this.save();
    });
  }
  received(deliveryId: string): void {
    for (const group of this.state.limits) if (group.members.some(m => m.resumeId === deliveryId)) this.updateCard(group);
  }
  private clearUsage(member: Member, state: string | null): void {
    this.options.store.patchMember(member.id, { ...(state === "working" ? { status: "working" as const } : ["idle", "done", "error"].includes(state ?? "") ? { status: "idle" as const } : {}), blockedReason: null, lastError: null, statusObservation: member.statusObservation ? { ...member.statusObservation, error: null } : null });
    this.options.pump(member.id);
  }

  private enqueueResume(member: Member, previousId: string | null = null, text = API_RESUME_TEXT): string {
    this.state.resumeOrder ??= [];
    if (!this.state.resumeOrder.includes(member.id)) this.state.resumeOrder.push(member.id);
    this.state.continuations ??= {};
    const previous = this.options.store.getDelivery(previousId ?? this.state.continuations[member.id] ?? "");
    // 복원으로 격리했거나 대표가 그만둔 글은 줄에 남아 있어도 나가지 않는다. 다시 쓰면 이 팀장을 아무도 깨우지 않는다.
    const id = previous && ["queued", "held"].includes(previous.status) && this.options.store.getDeliveryRecovery(previous.id)?.phase !== "stopped" ? previous.id : this.options.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text, wake: true }).id;
    this.state.continuations[member.id] = id;
    return id;
  }

  /** 초기화 시각 +1분(모르면 처음 걸린 지 한 시간) 뒤이고, 앞선 시도가 정한 다음 시각도 지났는가. */
  private autoDue(limited: Limited): boolean {
    const now = this.now();
    if (limited.due) return true;
    if (limited.checkSoon && now >= Date.parse(limited.limitedAt ?? "") + 60_000 && (!limited.autoNextAt || now >= Date.parse(limited.autoNextAt))) return true;
    const base = limited.resetsAt ? Date.parse(limited.resetsAt) + 60_000 : Date.parse(limited.limitedAt ?? "") + step(USAGE_PROBE_MS, 0);
    return now >= base && (!limited.autoNextAt || now >= Date.parse(limited.autoNextAt));
  }

  resumeUsage(decisionId: string, automatic = false): Promise<Decision> {
    return this.track((async () => {
      if (this.closed) throw new ApiError(503, "서버가 종료 중입니다", "server_shutting_down");
      const group = this.state.limits.find(g => g.decisionId === decisionId);
      if (!group) throw new ApiError(404, "사용 한도 알림을 찾을 수 없습니다", "usage_notice_not_found");
      await this.resumeGroup(group, automatic);
      // 계정을 바꿨거나 한도를 늘렸다는 뜻이라, 같은 AI 를 카드 없이 기다리던 비서도 함께 이어 본다.
      if (!automatic) for (const quiet of [...(this.state.quietLimits ?? [])]) if (quiet.cli === group.cli) await this.resumeGroup(quiet, false);
      return this.options.store.requireDecision(decisionId);
    })());
  }
  private track<T>(task: Promise<T>): Promise<T> {
    this.resumeTasks.add(task);
    void task.then(() => this.resumeTasks.delete(task), () => this.resumeTasks.delete(task));
    return task;
  }
  private groupKey(group: LimitGroup): string { return group.decisionId || `quiet:${group.members[0]?.memberId ?? ""}`; }
  private async resumeGroup(group: LimitGroup, automatic: boolean): Promise<void> {
    const key = this.groupKey(group);
    if (this.resuming.has(key)) return;
    this.resuming.add(key);
    if (!automatic) group.manualResume = true;
    try {
      for (const limited of [...group.members]) {
        if (this.closed || limited.awaitingResult) continue;
        // 재우기·모델 변경이 이 팀장의 메뉴를 닫는 중이다. 그쪽이 끝낸다(Esc 를 두 번 보내거나 이어가기 글을 끼워 넣지 않는다).
        if (this.menuClosing.has(limited.memberId)) continue;
        const member = this.options.store.getMember(limited.memberId);
        if (!member) { group.members = group.members.filter(m => m !== limited); continue; }
        // 장애 중이면 기다린다. 다만 그 팀장의 CLI 가 이 장애에 묶일 때만이다(0.2.10: Gemini 팀장만 걸린 장애는 Claude·Codex 한도를 막지 않는다).
        if (this.options.store.requireProject(member.projectId).archived || this.outageHolds(member.cli)) continue;
        // 잠든 팀장(대표나 총괄이 재운 것)은 스스로 깨우지 않는다(재시작 깨우기와 같은 원칙). 카드에 남아 있어 '이어가기'·모델 변경으로 깨울 수 있다.
        // 창을 닫던 중 서버가 꺼졌던 팀장(dismissStarted)은 때를 따지지 않고 마저 처리한다. 같은 카드의 다른 팀장은 자기 때를 기다린다.
        const waits = automatic && !limited.dismissStarted;
        if (waits && member.status === "asleep") continue;
        if (waits && !this.autoDue(limited)) continue;
        if (waits) {
          // 시도 전에 다음 시각을 적어 둔다. 이번에 못 하면(화면 읽기 실패 등) 그때 다시 한다.
          const tried = limited.autoAttempts ?? 0;
          limited.autoAttempts = tried + 1;
          limited.autoNextAt = new Date(this.now() + step(USAGE_RETRY_MS, tried)).toISOString();
          limited.autoAttempted = limited.resetsAt;
          this.save();
        }
        try {
          let gone = false;
          const snapshot = await this.options.inspect(member).catch((error: unknown) => {
            if (!(error instanceof NoTerminalError)) throw error;
            // 닫을 창이 없다. 이어가기만 넣어 두면 깨우면서 나간다.
            gone = true; limited.fingerprint = null; limited.dismissStarted = false;
            return { menu: null, state: null };
          });
          // 기다리는 사이 이 직원의 보류가 풀렸다(모델을 바꿔 이어 열었다: releaseMember). 이어가기를 또 넣지 않는다.
          if (!group.members.includes(limited)) continue;
          limited.fingerprint ??= snapshot.menu?.fingerprint ?? null;
          // 0.2.14: 한도 메뉴가 없고 CLI 가 일하는 중이다. 한도에 막힌 CLI 는 일하지 않는다: 대표가 터미널에서 직접 이어 갔거나(계정을 바꿨다)
          // 스스로 풀렸다. 이어가기를 넣지 않고 카드에서 놓아준다(12-17 라이브: 일하는 중인 팀장에 '창을 닫지 못했습니다'만 되풀이돼 카드가 남았다).
          const quiet = "quiet" in snapshot && snapshot.quiet === true;
          if (!snapshot.menu && snapshot.state === "working" && !quiet && !limited.dismissStarted) { group.members = group.members.filter(m => m !== limited); this.clearUsage(member, snapshot.state); continue; }
          if (limited.fingerprint) {
            if (!snapshot.menu && !limited.dismissStarted) { group.members = group.members.filter(m => m !== limited); this.clearUsage(member, snapshot.state); continue; }
            if (snapshot.menu) {
              if (snapshot.menu.fingerprint !== limited.fingerprint) { limited.fingerprint = snapshot.menu.fingerprint; limited.failure = "화면이 바뀌었습니다. 다시 눌러 주세요"; if (automatic) { limited.autoAttempted = null; limited.autoNextAt = null; } continue; }
              limited.dismissStarted = true;
              this.save();
              const result = await this.options.dismiss(member, limited.fingerprint);
              if (!result.ok) { limited.dismissStarted = false; limited.failure = result.note ?? "창을 닫지 못했습니다"; continue; }
            } else if (snapshot.state === "blocked" || (snapshot.state === "working" && !quiet)) { limited.failure = "창을 닫지 못했습니다"; continue; }
          } else if (snapshot.state === "blocked" || (snapshot.state === "working" && !quiet)) { limited.failure = "창을 닫지 못했습니다"; continue; }
          if (this.closed) break;
          if (!group.members.includes(limited)) continue;
          this.transaction(() => {
            this.options.store.clearUsageRetry(member.id);
            const cut = this.options.resumeCut?.(member, limited.resumeId);
            limited.resumeId = cut === undefined ? this.enqueueResume(member, limited.resumeId, USAGE_RESUME_TEXT) : cut;
            // 이을 것도 기다리는 것도 없으면 지켜볼 턴이 없다.
            if (!limited.resumeId) group.members = group.members.filter(m => m !== limited);
            limited.awaitingResult = true;
            delete limited.checkSoon;
            delete limited.due;
            limited.dismissStarted = false;
            limited.failure = null;
            this.options.store.patchMember(member.id, { ...(gone ? {} : { status: "idle" as const }), blockedReason: null, lastError: null, statusObservation: member.statusObservation ? { ...member.statusObservation, error: null } : null });
            this.save();
          });
          await this.options.pump(member.id);
        } catch { limited.failure = "창을 닫지 못했습니다"; }
      }
      // 끄는 중에 멈췄으면 표시를 남긴다. 다시 뜬 뒤 대표가 누른 이어가기를 마저 한다.
      if (!this.closed) delete group.manualResume;
      this.updateCard(group);
      this.save();
    } finally { this.resuming.delete(key); if (!this.closed) delete group.manualResume; }
  }
  /**
   * 0.2.14: Claude 훅이 이 팀장의 턴을 성공으로 끝냈다고 남겼다(at: 훅 기록 시각). 그 턴이 한도에 걸린 뒤의 것이면 한도가 풀렸다는 증거다:
   * 서버가 끝을 모르는 턴(대표가 터미널에 직접 친 턴, 뒤 작업을 남긴 턴)이라도 놓아준다(completed 와 같다). 놓아줬으면 true.
   * 12-17 라이브: 계정을 바꾼 뒤 대표가 직접 이어 가 새 계정으로 일하는데도 카드가 남고 전달이 보류됐다(뒤 작업을 남긴 턴 끝은 서버가 몰랐다).
   */
  turnSucceeded(memberId: string, at: number): boolean {
    const after = (limited: Limited) => { const since = Date.parse(limited.limitedAt ?? ""); return Number.isFinite(since) && at > since; };
    if (!this.groups().some(g => g.members.some(m => m.memberId === memberId && after(m)))) return false;
    this.transaction(() => this.completed(memberId));
    return true;
  }
  /**
   * 성공한 턴은 연결도 한도도 풀렸다는 증거다. 서버가 이어가기를 넣지 않았어도(대표가 터미널에서 직접 풀었어도) 그 직원을 놓아준다.
   * 0.2.7(D2-6): 장애에 걸린 팀장이 모두 그 뒤로 턴을 성공했으면 탐침 두 번을 기다리지 않고 장애를 닫는다(복구 알림도 그때 한 번).
   * 느린 응답 화면 한 번으로 장애가 열린 팀장이 1분 뒤 턴을 성공했는데도 장애가 12분 이어져 그 팀장의 전달이 보류됐다(11-16 01:52).
   */
  completed(memberId: string): void {
    this.providerSucceeded(memberId);
    if (this.state.storageStopped?.[memberId]) { delete this.state.storageStopped[memberId]; this.save(); }
    const a = this.state.outage?.affected.find(a => a.memberId === memberId);
    if (!a && !this.preservesOrder(memberId) && !this.groups().some(g => g.members.some(m => m.memberId === memberId))) return;
    if (a) { a.awaitingResult = false; a.ended = false; a.exhausted = false; a.exhaustedAt = null; a.attempts = 0; a.slowRetries = 0; a.exhaustNotified = false; a.succeeded = true; delete a.slept; }
    if (!this.options.store.listPending(memberId).length) this.state.resumeOrder = this.state.resumeOrder?.filter(id => id !== memberId);
    for (const g of this.groups()) {
      const mine = g.members.filter(m => m.memberId === memberId);
      if (!mine.length) continue;
      g.members = g.members.filter(m => m.memberId !== memberId);
      const member = mine.some(m => !m.awaitingResult) ? this.options.store.getMember(memberId) : null;
      if (member) this.options.store.patchMember(member.id, { blockedReason: null, ...(member.fenceCode === "usage_wait" ? { lastError: null } : {}),
        ...(member.statusObservation?.error?.code === "usage_limit" ? { statusObservation: { ...member.statusObservation, error: null } } : {}) });
      this.updateCard(g);
    }
    const o = this.state.outage;
    if (o?.active && a && !a.carried && o.affected.every(x => x.carried || x.succeeded || !this.options.store.getMember(x.memberId))) {
      this.transaction(() => this.closeOutage(o));
      for (const x of o.affected) void this.options.pump(x.memberId);
      return;
    }
    this.save();
  }
  /** 이 팀장의 턴이 성공했다: AI 회사 서버가 다시 답한다. 같은 CLI 로 기다리던 팀장도 바로 이어 보게 하고, 모두 풀렸을 때 한 번만 알린다. */
  private providerSucceeded(memberId: string): void {
    if (!this.stalled(memberId)) return;
    const now = new Date(this.now()).toISOString();
    this.transaction(() => {
      const p = this.dropStalled(memberId)!;
      for (const m of p.members) if (!m.awaitingResult && m.retryAt > now) m.retryAt = now;
      this.save();
      const told = p.members.length ? [] : p.notifiedProjects;
      told.forEach((projectId, i) => { if (this.options.store.getProject(projectId)) this.options.notify(projectId, textRef("chat.provider_recovered", { cli: usageCliName(p.cli) }), i === 0); });
    });
  }
  /**
   * 장애를 닫는다: 영향받은 팀장의 연결 표시를 지우고, 턴이 끊긴 팀장에게는 이어가기를 넣고(3번 넘게 실패했으면 포기), 알린 프로젝트에 복구를 알린다.
   * 탐침이 두 번 이어 성공했을 때와(runTick), 영향받은 팀장이 모두 턴을 성공했을 때(completed) 부른다. 트랜잭션 안에서 부르고, 펌프는 부른 쪽이 민다.
   */
  private closeOutage(o: Outage): void {
    o.active = false;
    for (const a of o.affected) {
      const member = this.options.store.getMember(a.memberId);
      if (!member || a.carried) continue;
      if (!a.exhausted && ["network_outage", "network_retry"].includes(member.statusObservation?.error?.code ?? "")) this.options.store.patchMember(member.id, { lastError: null, statusObservation: { ...member.statusObservation!, error: null } });
      if (!a.ended) continue;
      if (a.attempts >= 3) {
        if (!a.exhausted) this.exhaust(a, member);
        continue;
      }
      // 장애 중에 재운 팀장은 스스로 깨우지 않는다(한도 자동 이어가기와 같다). 표시만 남겨 깨어날 때 이어가기 글을 먼저 넣는다.
      if (member.status === "asleep") { a.slept = true; continue; }
      this.resumeOne(a, member);
    }
    o.recoveredProjects ??= [];
    // 껐다 켜 되살린 소식은, 이어 가다 다시 끊긴 같은 장애라 '돌아왔다'를 이미 알린 프로젝트에도 적는다.
    const reconnected = this.state.reconnected;
    delete this.state.reconnected;
    const notifications = [...new Set([...(o.notifiedProjects ?? []), ...o.affected.map(a => this.options.store.getMember(a.memberId)?.projectId).filter((id): id is string => !!id)])]
      .filter(id => reconnected || !o.recoveredProjects!.includes(id))
      .map(projectId => ({ projectId, count: o.affected.filter(a => !a.carried && !a.slept && this.options.store.getMember(a.memberId)?.projectId === projectId).length, alertOwner: false }))
      // 그 프로젝트의 영향받은 팀원이 모두 지워졌으면 '팀원 0명이 이어서 일합니다'를 쓰지 않는다(D4-12).
      .filter(n => n.count > 0);
    if (notifications.length && (reconnected || !o.recoveryNotified)) { notifications[0]!.alertOwner = true; o.recoveryNotified = true; }
    o.recoveredProjects.push(...notifications.map(n => n.projectId));
    for (const n of notifications) {
      if (reconnected) this.tellReconnected(n.projectId, reconnected, n.alertOwner);
      else this.linkNotice(n.projectId, textRef("chat.api_recovered", { count: String(n.count) }), n.alertOwner);
    }
    this.save();
  }
  private resumeOne(a: Affected, member: Member): void {
    a.resumeId = this.enqueueResume(member);
    a.attempts++;
    a.awaitingResult = true;
    a.ended = false;
    delete a.slept;
  }
  /** 잠든 채 장애가 끝난(AI 회사 장애면 다시 해 볼 때가 지난) 팀장이 깨어났다. 끊긴 일의 이어가기 글을 다른 전달보다 먼저 넣는다. 넣었으면 true. */
  resumeWoken(member: Member): boolean {
    const o = this.state.outage, a = o?.affected.find(a => a.memberId === member.id);
    const storage = this.state.storageSlept?.includes(member.id) ?? false;
    if (storage || this.state.providerSlept?.includes(member.id)) {
      this.transaction(() => {
        this.wokenProvider(member.id);
        if (storage) this.state.storageSlept = this.state.storageSlept!.filter(id => id !== member.id);
        // 앞선 인터넷 장애의 표시도 함께 지운다. 남기면 다음 펌프가 같은 일을 한 번 더 잇는다.
        if (a?.slept) { delete a.slept; a.ended = false; }
        this.enqueueResume(member, null, storage ? STORAGE_RESUME_TEXT : PROVIDER_RESUME_TEXT);
        this.save();
      });
      return true;
    }
    if (!a?.slept || o!.active && !a.carried) return false;
    this.transaction(() => { this.resumeOne(a, member); this.save(); });
    return true;
  }
  start(): void {
    this.started = true;
    if (this.staleCards.size && !this.closed) this.rewriteStaleCards();
    if (this.timer || this.closed || !this.state.providers?.length && !this.state.outage?.active && !this.groups().some(g => g.members.length)) return;
    const interval = this.options.intervalMs ?? Number(process.env.IAMCEO_API_PROBE_INTERVAL_MS ?? 30_000);
    this.timer = setInterval(() => { void this.tick().catch(error => console.warn("API recovery tick failed", error)); }, Math.min(Number.isFinite(interval) && interval > 0 ? interval : 30_000, 5000));
    this.timer.unref?.();
  }
  /** D4-12: 뜰 때의 정리로 팀장이 빠진 한도 카드를 다시 쓴다(남은 팀장이 없으면 닫힌다). 닫힌 빈 묶음은 이어서 지운다. */
  private rewriteStaleCards(): void {
    const ids = new Set(this.staleCards);
    this.staleCards.clear();
    try {
      this.transaction(() => {
        for (const group of this.state.limits) if (ids.has(group.decisionId) && this.options.store.getDecision(group.decisionId)) this.updateCard(group);
        this.prune();
        this.save();
      });
    } catch (error) { console.warn("API 복구 상태의 한도 카드 정리 실패:", (error as Error).message); }
  }
  tick(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.running ??= this.runTick().finally(() => { this.running = null; });
  }
  private async runTick(): Promise<void> {
    const o = this.state.outage;
    const interval = this.options.intervalMs ?? Number(process.env.IAMCEO_API_PROBE_INTERVAL_MS ?? 30_000);
    if (o?.active && (!o.lastProbeAt || this.now() - Date.parse(o.lastProbeAt) >= (Number.isFinite(interval) && interval > 0 ? interval : 30_000))) {
      o.lastProbeAt = new Date(this.now()).toISOString();
      this.save();
      const configured = this.options.urls ?? process.env.IAMCEO_API_PROBE_URLS?.split(",").map(s => s.trim()).filter(Boolean);
      // 정해 둔 주소가 없으면 이 장애에 걸린 CLI 로 정한다(outageClis). Gemini(Antigravity CLI) 팀장이 걸렸으면 agy 가 모델·한도를 묻는 주소
      // (daily-cloudcode-pa.googleapis.com, 실측 프록시 기록)를 본다. 어떤 HTTP 답이든 닿은 것이다. 걸리지 않은 Gemini 팀장(보관한 프로젝트 포함) 때문에
      // Claude·Codex 장애가 Google 에 매이지 않고, Gemini 팀장만 걸린 장애는 Anthropic 에 매이지 않는다. Claude·Codex 가 걸린 장애는 0.2.9 그대로다
      // (Anthropic, Codex 팀장이 있으면 OpenAI 도).
      const clis = this.outageClis(o);
      const legacy = !this.geminiOnly(clis);
      const urls = configured?.length ? configured : [
        ...(legacy ? ["https://api.anthropic.com", ...(this.options.store.listAllMembers().some(m => m.cli === "codex") ? ["https://api.openai.com"] : [])] : []),
        ...(clis.has("gemini") ? [GEMINI_PROBE_URL] : []),
      ];
      const revision = o.revision;
      const results = await Promise.all(urls.map(async url => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        try {
          await Promise.race([(this.options.probe ?? ((url, signal) => fetch(url, { method: "HEAD", signal, redirect: "manual" })))(url, controller.signal), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("probe timeout")); }, Math.min(Math.max(this.options.probeTimeoutMs ?? 5000, 1), 5000)); })]);
          return true;
        } catch { return false; } finally { clearTimeout(timer!); }
      }));
      // 탐침을 기다리는 사이 영향받은 팀장이 모두 턴을 성공해 이미 닫았다(completed). 다시 닫지 않는다.
      if (this.closed || o !== this.state.outage || revision !== o.revision || !o.active) return;
      o.successes = results.length > 0 && results.every(Boolean) ? o.successes + 1 : 0;
      if (o.successes >= (this.linkBad() ? STEADY_PROBES : 2)) {
        this.transaction(() => this.closeOutage(o));
        for (const a of o.affected) this.options.pump(a.memberId);
      } else this.save();
    }
    this.retryExhausted();
    this.retryStalled();
    if (this.now() - this.lastUsageCheck < 5000) return;
    this.lastUsageCheck = this.now();
    for (const group of this.groups()) {
      if (this.resuming.has(this.groupKey(group))) continue;
      for (const limited of [...group.members]) {
        const member = this.options.store.getMember(limited.memberId);
        if (!member) { group.members = group.members.filter(m => m !== limited); continue; }
        if (!limited.fingerprint || limited.awaitingResult) continue;
        try {
          const snapshot = await this.options.inspect(member);
          if (!group.members.includes(limited)) continue;
          // 메뉴가 사라진 것이 서버가 Esc 로 닫는 중이라서면(menuClosing) '대표가 직접 풀었다'가 아니다.
          if (!snapshot.menu && snapshot.state !== "blocked" && !limited.dismissStarted && !this.menuClosing.has(limited.memberId)) {
            group.members = group.members.filter(m => m !== limited);
            this.clearUsage(member, snapshot.state);
          }
        } catch { /* Unknown screen is never permission for input or removal. */ }
      }
      this.updateCard(group);
      this.save();
      // 한 팀장의 메뉴를 재우기·모델 변경이 닫는 중이면 이번 틱에는 이 카드를 이어 가지 않는다. 수동인지 자동인지는 저장된 dismissStarted 로만 정한다.
      if (group.members.some(m => this.menuClosing.has(m.memberId))) continue;
      await this.track(this.resumeGroup(group, !group.manualResume));
    }
  }
  /** 이어가기를 포기한 직원: 장애가 끝난 채로 충분히 지났으면 이어가기를 한 번 더 넣는다. 또 실패하면 간격을 벌린다. */
  private retryExhausted(): void {
    const o = this.state.outage;
    if (this.closed || !o || o.active) return;
    const due = o.affected.filter(a => a.exhausted && this.now() - Date.parse(a.exhaustedAt ?? "") >= step(EXHAUSTED_RETRY_MS, a.slowRetries ?? 0));
    if (!due.length) return;
    const resumed: string[] = [];
    this.transaction(() => {
      for (const a of due) {
        const member = this.options.store.getMember(a.memberId);
        if (!member || this.options.store.requireProject(member.projectId).archived) continue;
        a.exhausted = false; a.exhaustedAt = null;
        // 잠든 팀장은 깨우지 않는다. 포기해 둔 보류만 풀고, 깨어날 때 이어간다(resumeWoken).
        if (member.status === "asleep") { a.slept = true; a.ended = true; resumed.push(member.id); continue; }
        a.slowRetries = (a.slowRetries ?? 0) + 1;
        a.resumeId = this.enqueueResume(member);
        a.awaitingResult = true;
        a.ended = false;
        if (["network_outage", "network_retry"].includes(member.statusObservation?.error?.code ?? "")) this.options.store.patchMember(member.id, { lastError: null, statusObservation: { ...member.statusObservation!, error: null } });
        resumed.push(member.id);
      }
      this.save();
    });
    for (const id of resumed) this.options.pump(id);
  }
  async shutdown(): Promise<void> { this.closed = true; if (this.timer) clearInterval(this.timer); await this.running; await Promise.allSettled([...this.resumeTasks]); }
}
