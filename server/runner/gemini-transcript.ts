// Antigravity CLI(`agy`)의 대화 기록(transcript.jsonl) 읽기: 압축 경계, 마지막 모델 호출의 프롬프트 크기.
//
// 근거(조사 parity/compact, 실제 agy 1.5.14 헤드리스 14회):
// - 대화마다 <gemini 홈>/brain/<대화 id>/.system_generated/logs/transcript.jsonl 에 단계마다 한 줄씩 덧붙인다(같은 inode, 줄을 지우거나 바꾸지 않는다).
//   줄: { step_index, source: "USER_EXPLICIT"|"MODEL"|"SYSTEM", type: "USER_INPUT"|"PLANNER_RESPONSE"|"SYSTEM_MESSAGE"|"CHECKPOINT"|"ERROR_MESSAGE"|…,
//   status: "DONE", created_at, model?, input_tokens?, cache_read_tokens?, output_tokens?, content? }.
// - 맨 `/compact`(또는 agy 스스로의 압축)가 끝나면 `{ type: "CHECKPOINT", source: "SYSTEM", status: "DONE", content: "# Resuming from a compaction\n\n…" }` 줄이 생긴다.
// - 모델 호출(source MODEL)의 input_tokens + cache_read_tokens 가 그 호출의 프롬프트 크기다(실측: 압축 전 35,797 → 압축 뒤 12,984).
//   result.usage·상태줄의 total_* 는 대화 전체 누적이라 압축 뒤에도 줄지 않는다(그래서 문맥 크기는 이 줄로 잰다).
// 이 경로와 줄 모양은 공개 문서가 아니라 agy 자기 프롬프트·체크포인트 본문에 적힌 것이다. 판이 바뀌어 못 찾으면 '모름'으로 닫힌다(fail closed).
// 1.5.14 대화형 실측(agy-real, 견본 tests/fixtures/cli/gemini/1.5.14/transcript-compact.jsonl): 한 대화형 프로세스가 20분 넘게 도는 동안 같은 파일에 단계마다
// 이어 붙었고(step_index 가 압축 뒤에도 이어진다), 맨 /compact 는 USER_INPUT('<USER_REQUEST>\n/compact\n</USER_REQUEST>…') 뒤에 CHECKPOINT 줄을 남겼다.
// 같은 폴더의 transcript_full.jsonl 에는 같은 줄이 같은 차례로 조금(보통 1ms) 뒤에 붙는다. transcript.jsonl 은 4,096바이트를 넘는 칸의 가운데를
// '\n<truncated N bytes>\n' 로 바꾸고 그 칸의 이름을 truncated_fields 에 적는다(1.6.5 실측). 글을 끝까지 써야 하는 곳은 wholeContent 로 읽는다. 상태줄의 transcript_path 는 없는 경로라 쓰지 않는다(gemini-status.ts).
// UNVERIFIED-INTERACTIVE: 그 줄이 OSC done 보고보다 먼저 쓰이는지(같은 inode 로 곧바로 덧붙는지)는 따로 재지 않았다(압축 끝은 쉬는 중 + CHECKPOINT 를 함께 본다).
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { hasExactMarker, providerLogPath } from "./delivery-evidence.ts";

export const GEMINI_CHECKPOINT_HEAD = "# Resuming from a compaction";
const CONVERSATION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const TAIL_BYTES = 1024 * 1024;

/** 대화 기록들이 들어 있어야 하는 폴더(<gemini 홈>/brain). 경로 검사(providerLogPath)의 뿌리다. */
export function geminiTranscriptRoot(geminiHome: string): string { return join(geminiHome, "brain"); }

/** 그 대화의 기록 파일 경로. 대화 id 모양이 다르면 null. 파일이 있는지는 보지 않는다. */
export function geminiTranscriptPath(geminiHome: string, conversationId: string | null | undefined): string | null {
  if (typeof conversationId !== "string" || !CONVERSATION_ID.test(conversationId)) return null;
  return join(geminiTranscriptRoot(geminiHome), conversationId, ".system_generated", "logs", "transcript.jsonl");
}

/** 압축이 끝났다는 줄인가(CHECKPOINT · SYSTEM · DONE · 머리말). */
export function isGeminiCheckpoint(entry: Record<string, unknown> | null): boolean {
  return !!entry && entry.type === "CHECKPOINT" && entry.source === "SYSTEM" && entry.status === "DONE" && typeof entry.content === "string" && entry.content.startsWith(GEMINI_CHECKPOINT_HEAD);
}

const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** 기록 파일 끝부분의 온전한 줄들(앞에서부터). 기록 뿌리 밖·링크·보통 파일이 아니면 null. 끝의 반쯤 쓴 줄은 버린다. */
export function tailLines(root: string, path: string | null, maxBytes: number): string[] | null {
  const target = path ? providerLogPath(root, path) : null;
  if (!target) return null;
  let fd: number;
  try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, maxBytes), start = stat.size - length;
    const bytes = Buffer.alloc(length);
    if (readSync(fd, bytes, 0, length, start) !== length) return null;
    const lines = bytes.toString("utf8").split("\n");
    if (start > 0) lines.shift(); // 앞의 잘린 줄
    lines.pop(); // 끝(줄바꿈 뒤 빈 글 또는 반쯤 쓴 줄)
    return lines;
  } catch { return null; } finally { try { closeSync(fd); } catch { /* 이미 닫혔다 */ } }
}

/** 기록 파일 끝부분(최대 1 MiB)의 줄들을 푼 것. 읽지 못하면 null. */
export function tailEntries(geminiHome: string, conversationId: string): Record<string, unknown>[] | null {
  return tailOf(geminiHome, geminiTranscriptPath(geminiHome, conversationId));
}
function tailOf(geminiHome: string, path: string | null): Record<string, unknown>[] | null {
  const lines = tailLines(geminiTranscriptRoot(geminiHome), path, TAIL_BYTES);
  return lines && lines.flatMap(line => {
    if (!line.trim()) return [];
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === "object" && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    } catch { return []; /* 깨진 줄은 건너뛴다 */ }
  });
}

/** cut 이 whole 의 가운데를 '\n<truncated N bytes>\n' 로 바꾼 글인가. 본문에 같은 꼴의 글이 있을 수 있어 앞뒤와 빠진 크기가 모두 맞는 자리를 찾는다. */
function isCutOf(cut: string, whole: string): boolean {
  const size = Buffer.byteLength(whole);
  return [...cut.matchAll(/\n<truncated (\d+) bytes>\n/g)].some(({ 0: mark, 1: gone, index }) => {
    const head = cut.slice(0, index), tail = cut.slice(index + mark.length);
    return Buffer.byteLength(head) + Number(gone) + Buffer.byteLength(tail) === size && whole.startsWith(head) && whole.endsWith(tail);
  });
}
/**
 * 줄의 글. 가운데가 잘린 줄이면 온전한 기록(transcript_full.jsonl)에서 같은 줄을 찾아 그 글을 준다. 그 파일이 없거나, 그 줄이 아직 없거나, 맞지 않으면 기다리지 않고
 * 잘린 글을 준다. 잘렸는지는 truncated_fields 로만 본다: 본문의 '<truncated 10 bytes>' 는 정말 그렇게 쓴 글일 수 있다.
 */
function wholeContent(geminiHome: string, conversationId: string, entry: Record<string, unknown>): string {
  const content = typeof entry.content === "string" ? entry.content : "";
  if (!Array.isArray(entry.truncated_fields) || !entry.truncated_fields.includes("content")) return content;
  const path = geminiTranscriptPath(geminiHome, conversationId);
  const same = path && tailOf(geminiHome, join(dirname(path), "transcript_full.jsonl"))
    ?.findLast(one => one.step_index === entry.step_index && one.type === entry.type && one.source === entry.source && one.created_at === entry.created_at);
  return same && typeof same.content === "string" && isCutOf(content, same.content) ? same.content : content;
}

/** 마지막 모델 호출의 프롬프트 크기와 모델 이름(geminiPromptTokens). */
export interface GeminiPromptTokens { tokens: number; model: string | null; at: string | null }
/** 마지막 모델 호출 뒤에 압축(CHECKPOINT)이 있었다: 압축 뒤 크기를 아직 모른다(geminiPromptTokens). */
export interface GeminiPromptCompacted { compacted: true }

/**
 * 마지막 모델 호출(source MODEL, 토큰 칸이 있는 줄)의 프롬프트 크기(input_tokens + cache_read_tokens)와 모델 이름. 그 뒤에 압축(CHECKPOINT)이 있었으면
 * 압축 뒤 아직 모델을 부르지 않은 것이라 `{ compacted: true }` 다(압축 전 크기를 지금 크기로 적지 않는다. 부르는 쪽은 그때 상태줄의 % 도 압축 전 값이라
 * 쓰지 않는다: 1.5.14 실측에서 상태줄은 압축 뒤 첫 모델 호출 전까지 압축 전 값을 다시 그렸다). 기록이 없거나 그런 줄이 없으면 null.
 */
export function geminiPromptTokens(geminiHome: string, conversationId: string): GeminiPromptTokens | GeminiPromptCompacted | null {
  const entries = tailEntries(geminiHome, conversationId);
  if (!entries) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (isGeminiCheckpoint(entry)) return { compacted: true };
    if (entry.source !== "MODEL") continue;
    const input = count(entry.input_tokens), cached = count(entry.cache_read_tokens);
    if (input === null) continue;
    return { tokens: input + (cached ?? 0), model: typeof entry.model === "string" && entry.model.length <= 200 ? entry.model : null, at: typeof entry.created_at === "string" ? entry.created_at : null };
  }
  return null;
}

/**
 * 0.3.1(C3, 재실측 문제 1) 턴 끝 글 읽기의 결과. done: 이 턴의 입력 뒤 모델이 마지막 응답을 마쳤다(text 는 그 응답의 글, 도구 호출로 끝났거나 글이 없으면 빈 글).
 * pending: 아직 덜 쓰였다(이 턴의 입력을 아직 못 찾았거나, 입력·도구 결과·오류 뒤에 모델 응답이 없다). none: 기록을 읽지 못한다·표지가 없다(더 기다리지 않는다).
 */
export interface GeminiTurnFinal { state: "done" | "pending" | "none"; text: string }

/**
 * 0.3.1(C3): 이 턴(전달 묶음 표지가 든 마지막 USER_INPUT) 뒤 모델의 마지막 응답 글. 실측(agy 1.6.1, 12-21 sec031b): 한 턴은 USER_INPUT → MODEL PLANNER_RESPONSE
 * (content = 글, tool_calls = 도구) → MODEL GENERIC(도구 결과) → … 이고, 글로 끝낸 턴의 마지막 PLANNER_RESPONSE 에는 tool_calls 가 없다. 빈 출력은
 * SYSTEM ERROR_MESSAGE('model output must contain either output text or tool calls') 뒤 다시 부른 PLANNER_RESPONSE('​' 등)로 남는다.
 * SYSTEM_MESSAGE·CHECKPOINT 는 건너뛴다. 다음 봉투(묶음 표지가 든 USER_INPUT) 앞까지가 이 턴이다. 표지 없는 입력(사람이 친 글)이 끼면 그 뒤의 마지막 응답이다.
 */
export function geminiTurnFinalText(geminiHome: string, conversationId: string, markers: readonly string[]): GeminiTurnFinal {
  const wanted = markers.filter(marker => typeof marker === "string" && marker.length > 0);
  if (!wanted.length) return { state: "none", text: "" };
  const entries = tailEntries(geminiHome, conversationId);
  if (!entries) return { state: "none", text: "" };
  const start = entries.findLastIndex(entry => entry.type === "USER_INPUT" && typeof entry.content === "string" && wanted.some(marker => hasExactMarker(entry.content as string, marker)));
  if (start < 0) return { state: "pending", text: "" };
  let final: Record<string, unknown> | null = null;
  let after = false; // 마지막 응답 뒤에 도구 결과·입력·오류가 이어졌다(그 뒤 응답이 아직 없다)
  for (const entry of entries.slice(start + 1)) {
    // 다른 봉투(묶음 표지가 든 입력)는 다음 턴이다. 표지 없는 입력(사람이 친 글)은 이 턴에 이어진다.
    if (entry.type === "USER_INPUT" && typeof entry.content === "string" && entry.content.includes("#iamceo_b_")) break;
    if (entry.type === "PLANNER_RESPONSE" && entry.source === "MODEL") { final = entry; after = false; continue; }
    if (entry.source === "MODEL" || entry.type === "USER_INPUT" || entry.type === "ERROR_MESSAGE") after = true;
  }
  if (!final || after) return { state: "pending", text: "" };
  if (Array.isArray(final.tool_calls) && final.tool_calls.length) return { state: "pending", text: "" };
  return { state: "done", text: wholeContent(geminiHome, conversationId, final) };
}

/** 이 대화에 모델의 답(source MODEL)이 하나라도 있는가(끝부분 1 MiB 안). 기록을 읽지 못하면 null. 답이 없는 대화에 맨 /compact 를 넣지 않는다. */
export function geminiHasModelResponse(geminiHome: string, conversationId: string): boolean | null {
  const entries = tailEntries(geminiHome, conversationId);
  if (!entries) return null;
  return entries.some(entry => entry.source === "MODEL" || isGeminiCheckpoint(entry));
}
