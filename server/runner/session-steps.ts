// 직원의 대화 기록 파일에서 한 실행 동안 한 일(파일 읽음·명령 실행·검색 …)을 시각과 함께 읽는다(server/request-steps.ts).
// - 읽기만 한다. 명령 글·파일 경로·찾은 글·결과는 가져오지 않는다. 직원이 그 명령이나 나눠 맡긴 일에 붙인 짧은 설명만 가져온다.
// - 기록은 커서 통째로 읽지 않는다. 줄이 시각 순서로 덧붙으므로, 그 실행이 시작한 자리를 반씩 나눠 찾고 거기서부터 끝난 때까지만 읽는다.
// - 도는 실행은 읽은 자리(StepCursor)를 들고 있다가 그 뒤만 이어 읽는다.
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import type { CliProvider, RequestWorkKind } from "../../shared/types.ts";
import { jsonObject, providerLogPath } from "./delivery-evidence.ts";

/** 세션 하나의 기록 파일. root 밖(링크)이면 읽지 않는다. */
export interface SessionLog { cli: CliProvider; root: string; path: string }
/** 한 일 하나. text 는 직원이 붙인 설명 그대로(가리기 전)이고 없으면 null. */
export interface RawStep { at: number; kind: RequestWorkKind; text: string | null }
/** 이어 읽을 자리. inputs 는 사람이 친 글이 들어온 때(뒤 작업의 끝 알림은 빼고, Claude 만). */
export interface StepCursor { path: string; offset: number; steps: RawStep[]; inputs: number[]; reached: number; clipped: boolean }

const CHUNK = 1024 * 1024;
/** 한 줄(그림이 든 도구 결과)의 한도. 넘는 줄은 버린다. 도구 호출 줄은 이렇게 길지 않다. */
const LINE_MAX = 32 * 1024 * 1024;
/** 한 실행에서 읽는 한도. 넘으면 clipped 이고 더 읽지 않는다. */
const RUN_MAX = 256 * 1024 * 1024;
/** 찾은 자리보다 이만큼 앞에서부터 읽는다(줄의 시각이 조금 앞뒤로 섞여도 빠뜨리지 않게). */
const LEAD = 256 * 1024;
/** 끝난 때 뒤로 이만큼 지난 줄을 보면 다 읽은 것이다. */
const PAST_MS = 60_000;
/** 붙인 설명의 한도(보일 때 한 번 더 자른다). */
const TEXT_MAX = 400;

/** 하는 일이 아니라 자기 정리인 도구. 단계로 세지 않는다. */
const QUIET = /^(?:ToolSearch|TodoWrite|Task(?:Output|Stop|Create|Update|List|Get)|BashOutput|KillShell|Monitor|ScheduleWakeup|EnterPlanMode|ExitPlanMode|StructuredOutput|SendMessage|update_plan|write_stdin|wait_agent|close_agent|wait|manage_task|command_status)$/;

function kindOf(name: string): RequestWorkKind {
  if (/^(?:Read|NotebookRead|read_file|view_file|view_image|list_dir|LS)$/.test(name)) return "read";
  if (/^(?:Write|Edit|MultiEdit|NotebookEdit|apply_patch|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|sed_file|notebook_edit)$/.test(name)) return "edit";
  if (/^(?:Bash|PowerShell|exec|shell|local_shell|exec_command|shell_command|run_command)$/.test(name)) return "run";
  if (/^(?:Grep|Glob|LSP|grep_search|find_by_name|codebase_search|file_search)$/.test(name)) return "search";
  if (/^(?:WebSearch|WebFetch|web_search|search_web|read_url_content)$/.test(name)) return "web";
  if (/^(?:Agent|Task|Workflow|spawn_agent|invoke_subagent)$/.test(name)) return "delegate";
  return "other";
}
/** IAMCEO 의 도구: 결재와 자료는 단계로 세고, 보고·상태처럼 큰 마디로 이미 보이는 것과 보기만 한 것은 세지 않는다. */
const ownTool = (tool: string): RequestWorkKind | null => tool === "ask" ? "ask" : tool === "file" ? "file" : null;

const short = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text ? text.slice(0, TEXT_MAX) : null;
};

function step(name: string, input: Record<string, unknown> | null, at: number): RawStep | null {
  const own = /^mcp__iamceo[a-z0-9_]*?__(\w+)$/.exec(name);
  if (own) { const kind = ownTool(own[1]!); return kind && { at, kind, text: null }; }
  if (QUIET.test(name)) return null;
  const kind = kindOf(name);
  return { at, kind, text: kind === "run" || kind === "delegate" ? short(input?.description) : null };
}

const parsed = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== "string") return jsonObject(value);
  try { return jsonObject(JSON.parse(value)); } catch { return null; }
};
/** agy 는 인자의 글을 따옴표까지 든 JSON 글로 적는다. */
const unquoted = (value: unknown): string => typeof value === "string" ? value.replace(/^"([\s\S]*)"$/, "$1") : "";

/** 기록 한 줄에서 한 일들. */
export function stepsIn(cli: CliProvider, entry: Record<string, unknown>): RawStep[] {
  const at = Date.parse(String(cli === "gemini" ? entry.created_at : entry.timestamp));
  if (!Number.isFinite(at)) return [];
  if (cli === "claude") {
    // 옆 가지(서브에이전트)의 줄은 다른 파일에 있다. 같은 파일에 섞인 옛 꼴은 세지 않는다.
    if (entry.type !== "assistant" || entry.isSidechain) return [];
    const content = jsonObject(entry.message)?.content;
    return !Array.isArray(content) ? [] : content.flatMap(block => {
      const item = jsonObject(block);
      return item?.type === "tool_use" && typeof item.name === "string" ? step(item.name, jsonObject(item.input), at) ?? [] : [];
    });
  }
  if (cli === "codex") {
    const payload = entry.type === "response_item" ? jsonObject(entry.payload) : null, type = payload?.type;
    if (type === "web_search_call") return [{ at, kind: "web", text: null }];
    if (type === "local_shell_call") return [{ at, kind: "run", text: null }];
    if ((type !== "function_call" && type !== "custom_tool_call") || typeof payload!.name !== "string") return [];
    // 0.172: 다른 도구도 exec 안의 글로 부른다. IAMCEO 도구를 찾거나 부른 것은 명령 실행이 아니다.
    if (payload!.name === "exec" && typeof payload!.input === "string" && /iamceo/i.test(payload!.input)) return [];
    const space = typeof payload!.namespace === "string" ? payload!.namespace.replace(/_*$/, "__") : "";
    return [step(space.startsWith("mcp__") ? space + payload!.name : payload!.name, parsed(payload!.arguments), at) ?? []].flat();
  }
  if (entry.type !== "PLANNER_RESPONSE" || !Array.isArray(entry.tool_calls)) return [];
  return entry.tool_calls.flatMap(call => {
    const item = jsonObject(call), args = jsonObject(item?.args);
    if (typeof item?.name !== "string") return [];
    if (item.name !== "call_mcp_tool") return step(item.name, null, at) ?? [];
    const server = unquoted(args?.ServerName), tool = unquoted(args?.ToolName);
    return step(server.startsWith("iamceo") ? `mcp__iamceo__${tool}` : tool || "mcp", null, at) ?? [];
  });
}

/** 사람이 그 터미널에 친 글인가(Claude). 도구 결과, 압축 요약, 뒤 작업이 끝났다는 알림은 아니다. */
function typed(entry: Record<string, unknown>): boolean {
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return false;
  const content = jsonObject(entry.message)?.content;
  const texts = typeof content === "string" ? [content] : Array.isArray(content) ? content.map(block => jsonObject(block)).filter(block => block?.type === "text").map(block => String(block!.text)) : [];
  return texts.length > 0 && !texts.some(text => text.includes("<task-notification>"));
}

const STAMP: Record<CliProvider, string> = { claude: '"timestamp":"', codex: '"timestamp":"', gemini: '"created_at":' };
/** 줄을 풀지 않고 시각만 읽는다. 글 안의 따옴표는 \" 로 적히므로 열쇠와 헷갈리지 않는다. */
function lineTime(cli: CliProvider, line: Buffer): number | null {
  // Codex 는 줄 머리에, 나머지는 뒤쪽에 적는다.
  const at = cli === "codex" ? line.indexOf(STAMP.codex) : line.lastIndexOf(STAMP[cli]);
  if (at < 0) return null;
  const found = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(line.subarray(at, at + STAMP[cli].length + 40).toString("latin1"));
  const time = found ? Date.parse(found[0]) : NaN;
  return Number.isFinite(time) ? time : null;
}

/** offset 이 든 줄의 다음 줄부터 본 첫 시각(offset 이 0 이면 첫 줄부터). limit 까지 없으면 null. */
async function timeAfter(file: FileHandle, cli: CliProvider, offset: number, limit: number): Promise<number | null> {
  let rest = Buffer.alloc(0), at = offset, skip = offset > 0;
  while (at < limit) {
    const buffer = Buffer.alloc(Math.min(64 * 1024, limit - at)), { bytesRead } = await file.read(buffer, 0, buffer.length, at);
    if (!bytesRead) return null;
    at += bytesRead;
    rest = Buffer.concat([rest, buffer.subarray(0, bytesRead)]);
    for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
      const line = rest.subarray(0, end);
      rest = rest.subarray(end + 1);
      if (skip) { skip = false; continue; }
      const time = lineTime(cli, line);
      if (time !== null) return time;
    }
    if (skip) rest = Buffer.alloc(0);
  }
  return null;
}

/** from 보다 앞인 줄로 끝나는 자리(줄 머리가 아닐 수 있다). */
async function seek(file: FileHandle, cli: CliProvider, size: number, from: number): Promise<number> {
  let low = 0, high = size;
  while (high - low > LEAD) {
    const middle = Math.floor((low + high) / 2), time = await timeAfter(file, cli, middle, high);
    if (time !== null && time < from) low = middle; else high = middle;
  }
  return Math.max(0, low - LEAD);
}

/**
 * from(ms) 뒤의 일을 to(null 이면 지금 끝)까지 읽는다. 앞서 읽은 자리를 주면 그 뒤만 읽는다. 파일을 읽지 못하면 null.
 * steps 에는 to 뒤의 것이 조금 들어 있을 수 있다. 쓰는 쪽이 시각으로 가른다.
 */
export async function readSteps(log: SessionLog, from: number, to: number | null, before: StepCursor | null): Promise<StepCursor | null> {
  const target = providerLogPath(log.root, log.path);
  if (!target) return null;
  let file: FileHandle;
  try { file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return null;
    let cursor = before && before.path === target && before.offset <= stat.size ? before : null, skip = false;
    if (!cursor) {
      const offset = await seek(file, log.cli, stat.size, from);
      cursor = { path: target, offset, steps: [], inputs: [], reached: 0, clipped: false };
      skip = offset > 0;
    }
    if (cursor.clipped) return cursor;
    let at = cursor.offset, total = 0, rest: Buffer[] = [], held = 0;
    reading: while (at < stat.size) {
      const buffer = Buffer.alloc(Math.min(CHUNK, stat.size - at)), { bytesRead } = await file.read(buffer, 0, buffer.length, at);
      if (!bytesRead) break;
      at += bytesRead; total += bytesRead;
      let start = 0;
      for (let end = buffer.indexOf(10); end >= 0 && end < bytesRead; end = buffer.indexOf(10, start)) {
        const piece = buffer.subarray(start, end), size = held + piece.length;
        const line = rest.length ? Buffer.concat([...rest, piece]) : piece;
        rest = []; held = 0; start = end + 1;
        cursor.offset += size + 1;
        if (skip) { skip = false; continue; }
        const time = lineTime(log.cli, line);
        if (time !== null) cursor.reached = Math.max(cursor.reached, time);
        if (time !== null && to !== null && time > to + PAST_MS) break reading;
        if (time !== null && time < from) continue;
        const tool = line.includes("tool_use") || line.includes("_call") || line.includes("tool_calls");
        const input = log.cli === "claude" && !line.includes('"tool_result"') && line.includes('"type":"user"');
        if (!tool && !input) continue;
        let entry: Record<string, unknown> | null = null;
        try { entry = jsonObject(JSON.parse(line.toString("utf8"))); } catch { /* 깨진 줄은 건너뛴다 */ }
        if (!entry) continue;
        for (const one of stepsIn(log.cli, entry)) if (one.at >= from) cursor.steps.push(one);
        if (input && time !== null && typed(entry)) cursor.inputs.push(time);
      }
      // 아직 끝나지 않은 줄은 다음 조각이나 다음 읽기에서 마저 읽는다.
      if (start < bytesRead) { rest.push(buffer.subarray(start, bytesRead)); held += bytesRead - start; }
      if (held > LINE_MAX || total > RUN_MAX) { cursor.clipped = true; break; }
    }
    return cursor;
  } catch { return null; } finally { await file.close().catch(() => {}); }
}
