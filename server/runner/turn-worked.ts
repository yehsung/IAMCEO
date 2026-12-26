// 0.5.0: 오류로 끝난 턴이 그 전에 일을 시작했는가(답을 쓰거나 도구를 부름). '이 모델은 쓸 수 없다'로 거절된 턴의 글을 다른 모델로 다시 해도 되는지 정할 때만 읽는다.
// true: 시작했다 · false: 입력 뒤에 모델이 한 것이 없다 · null: 기록에서 이 턴의 입력을 찾지 못했다(모른다).
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { hasExactMarker, jsonObject, parseProviderUserText } from "./delivery-evidence.ts";
import { tailEntries } from "./gemini-transcript.ts";

type Entry = Record<string, unknown>;
const TAIL_BYTES = 1024 * 1024;

export function parseTurnWorked(cli: "claude" | "codex", text: string, markers: readonly string[]): boolean | null {
  const entries: Entry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const entry = jsonObject(JSON.parse(line)); if (entry) entries.push(entry); } catch { /* 조각난 줄 */ }
  }
  const start = entries.findLastIndex(entry => parseProviderUserText(cli, entry)?.texts.some(body => markers.some(marker => hasExactMarker(body, marker))));
  if (start < 0) return null;
  return entries.slice(start + 1).some(entry => {
    if (cli === "claude") {
      // CLI 가 오류를 적은 가짜 응답(<synthetic>)은 모델이 한 일이 아니다.
      const message = jsonObject(entry.message);
      return entry.type === "assistant" && entry.isApiErrorMessage !== true && message?.model !== "<synthetic>" && Array.isArray(message?.content) && message.content.length > 0;
    }
    const item = entry.type === "response_item" ? jsonObject(entry.payload) : null;
    return !!item && (item.type === "message" && item.role === "assistant" || typeof item.type === "string" && /_call(?:_output)?$/.test(item.type));
  });
}

export function readTurnWorked(cli: "claude" | "codex", path: string, markers: readonly string[]): boolean | null {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return null; }
  try {
    const size = fstatSync(fd).size, length = Math.min(size, TAIL_BYTES), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return parseTurnWorked(cli, buffer.toString("utf8"), markers);
  } catch { return null; } finally { closeSync(fd); }
}

export function geminiTurnWorked(geminiHome: string, conversationId: string, markers: readonly string[]): boolean | null {
  const entries = tailEntries(geminiHome, conversationId);
  const start = entries?.findLastIndex(entry => entry.type === "USER_INPUT" && typeof entry.content === "string" && markers.some(marker => hasExactMarker(entry.content as string, marker))) ?? -1;
  return start < 0 ? null : entries!.slice(start + 1).some(entry => entry.source === "MODEL");
}

/** 기록을 못 읽을 때의 보조 근거: Codex 화면의 마지막 입력(›)과 오류 줄(■) 사이에 모델의 줄(•)이 있는가. 입력이 화면에 없으면 null. */
export function codexScreenWorked(screen: string): boolean | null {
  const lines = screen.split(/\r?\n/).map(line => line.trim());
  const error = lines.findLastIndex(line => line.startsWith("■ "));
  const input = error < 0 ? -1 : lines.slice(0, error).findLastIndex(line => /^›\s*\S/.test(line));
  return input < 0 ? null : lines.slice(input + 1, error).some(line => line.startsWith("•"));
}
