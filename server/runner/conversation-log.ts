// 0.5.0: 비서에게 이어받기를 다시 실어야 하는지를 대화 기록 파일에서 읽는다(server/secretary-handover.ts).
// - 봉투가 그 대화에 남아 있는가: 턴이 끊겼어도 남아 있으면 이어 열었을 때 그 글을 그대로 본다. 또 실을 까닭이 없다.
// - 그 봉투 뒤에 압축이 있었는가: 서버가 시키지 않은, 턴 도중의 압축은 다른 길로는 알 수 없다. 봉투 자리 뒤만 보므로 압축 하나를 두 번 세지 않는다.
// 읽기만 한다. 파일이 없거나 끝부분에서 봉투를 찾지 못하면 kept 는 false 다.
import type { CliProvider } from "../../shared/types.ts";
import { jsonObject, parseProviderUserText } from "./delivery-evidence.ts";
import { isGeminiCheckpoint, tailLines } from "./gemini-transcript.ts";

export interface EnvelopeTrace { kept: boolean; compacted: boolean }

/** 한 턴이 남기는 기록보다 넉넉한 끝부분. */
const TAIL_BYTES = 8 * 1024 * 1024;

function compaction(cli: CliProvider, entry: Record<string, unknown>): boolean {
  switch (cli) {
    case "claude": return entry.type === "system" && entry.subtype === "compact_boundary" && !entry.isSidechain;
    case "codex": return entry.type === "compacted";
    case "gemini": return isGeminiCheckpoint(entry);
    default: { const unlisted: never = cli; void unlisted; return false; }
  }
}
/** 대표 쪽에서 들어간 글의 줄인가. 앞의 봉투를 옮겨 적은 압축 요약이나 도구 결과는 아니다. */
function input(cli: CliProvider, entry: Record<string, unknown>, marker: string): boolean {
  if (cli === "gemini") return entry.type === "USER_INPUT" && typeof entry.content === "string" && entry.content.includes(marker);
  return !entry.isCompactSummary && (parseProviderUserText(cli, entry)?.texts.some(text => text.includes(marker)) ?? false);
}

/** marker(봉투의 묶음 표식)를 실은 글이 이 대화 기록에 남아 있는가, 그 뒤에 압축이 있었는가. */
export function traceEnvelope(cli: CliProvider, root: string, path: string | null, marker: string): EnvelopeTrace {
  const lines = marker ? tailLines(root, path, TAIL_BYTES) : null;
  let compacted = false;
  for (let i = (lines?.length ?? 0) - 1; i >= 0; i--) {
    const line = lines![i]!, marked = line.includes(marker);
    // 줄마다 풀지 않는다: 표식이나 압축의 낱말이 든 줄만 본다.
    if (!marked && !/compact|CHECKPOINT/.test(line)) continue;
    let entry: Record<string, unknown> | null;
    try { entry = jsonObject(JSON.parse(line)); } catch { continue; }
    if (!entry) continue;
    if (marked && input(cli, entry, marker)) return { kept: true, compacted };
    if (compaction(cli, entry)) compacted = true;
  }
  return { kept: false, compacted: false };
}
