// 직원의 대화 기록 파일에서 한 실행 동안 한 일(파일 읽음·명령 실행·검색 …)을 시각과 함께 읽는다(server/request-steps.ts).
// - 읽기만 한다. 명령 글·파일 경로·찾은 글·결과는 가져오지 않는다. 직원이 그 명령이나 나눠 맡긴 일에 붙인 짧은 설명만 가져온다.
// - 기록은 커서 통째로 읽지 않는다. 줄이 시각 순서로 덧붙으므로, 그 실행이 시작한 자리를 반씩 나눠 찾고 거기서부터 끝난 때까지만 읽는다.
// - 도는 실행은 읽은 자리(StepCursor)를 들고 있다가 그 뒤만 이어 읽는다.
import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { CliProvider, RequestWorkKind } from "../../shared/types.ts";
import { isTurnInput } from "./claude-turn.ts";
import { jsonObject, parseProviderUserText, providerLogPath } from "./delivery-evidence.ts";

/** 세션 하나의 기록 파일. root 밖(링크)이면 읽지 않는다. */
export interface SessionLog { cli: CliProvider; root: string; path: string }
/** 한 일 하나. text 는 직원이 붙인 설명 그대로(가리기 전)이고 없으면 null. */
export interface RawStep { at: number; kind: RequestWorkKind; text: string | null }
/**
 * 서버가 넣지 않은 글이 들어온 때. tasks 가 있으면 뒤로 돌린 일이 보낸 알림(Claude 만)이고, 알림마다 그 일을 가리키는 번호들이다. 없으면 사람이 터미널에 친 글이다.
 */
export interface LogInput { at: number; tasks?: string[][] }
/** 이어 읽을 자리. launched 는 이 구간에서 뒤로 돌린 일의 번호와 때(Claude 만). seconds 는 시각이 초까지만 있는 기록(Gemini)의 것이다. */
export interface StepCursor { path: string; offset: number; steps: RawStep[]; inputs: LogInput[]; launched: { at: number; id: string }[]; reached: number; clipped: boolean; seconds?: Seconds }
/**
 * agy 는 시각을 초까지만 적는다. 실행이 시작하거나 끝난 바로 그 초의 줄은 시각으로는 앞뒤를 알 수 없어, 봉투가 들어간 줄(USER_INPUT)의 앞뒤로 가른다.
 * begun: 이 실행의 봉투를 지났다. others: 그 뒤에 들어온 다른 봉투의 때와, 그때까지 읽은 단계 수.
 */
interface Seconds { begun: boolean; others: { at: number; steps: number }[] }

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

/**
 * agy 가 IAMCEO 도구를 부르기 전에 그 설명(<agy 홈>/mcp/iamceo…/<도구>.json, gemini-inject.ts)을 읽는 것인가. Claude 의 ToolSearch 처럼 일이 아니다.
 * 프로젝트에 있는 같은 이름의 파일이나 다른 연결 도구의 설명은 아니다.
 */
function readsOwnTool(name: string, args: Record<string, unknown> | null, agyHomes: readonly string[]): boolean {
  if (name !== "read_file" && name !== "view_file") return false;
  const path = unquoted(args?.Path ?? args?.AbsolutePath);
  return isAbsolute(path) && agyHomes.some(home => /^mcp\/iamceo(?:_secretary(?:_[0-9a-f]+)?)?\/[^/]+\.json$/.test(relative(home, resolve(path))));
}

/** 기록 한 줄에서 한 일들. agyHomes 는 agy 의 홈 폴더다(Gemini 만 쓴다). */
export function stepsIn(cli: CliProvider, entry: Record<string, unknown>, agyHomes: readonly string[] = []): RawStep[] {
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
    if (readsOwnTool(item.name, args, agyHomes)) return [];
    if (item.name !== "call_mcp_tool") return step(item.name, null, at) ?? [];
    const server = unquoted(args?.ServerName), tool = unquoted(args?.ToolName);
    return step(server.startsWith("iamceo") ? `mcp__iamceo__${tool}` : tool || "mcp", null, at) ?? [];
  });
}

/** 서버가 넣는 글에는 봉투의 표지가 붙는다(delivery-recovery.ts). */
const SERVER_MARK = "#iamceo_b_";
/** 이 줄로 들어온 글. 서버가 넣은 글, 도구 결과, 압축 요약, 로컬 명령(/model 등), 끊었다는 표시는 아니다. */
function inputIn(cli: CliProvider, entry: Record<string, unknown>, at: number): LogInput | null {
  let texts: string[];
  if (cli === "gemini") {
    if (entry.type !== "USER_INPUT" || typeof entry.content !== "string" || /^\s*(?:<USER_REQUEST>\s*)?\//.test(entry.content)) return null;
    texts = [entry.content];
  } else if (cli === "codex") {
    // 같은 글이 response_item 으로도 적힌다. 거기에는 CLI 가 붙인 환경 글도 섞인다.
    texts = entry.type === "event_msg" ? parseProviderUserText(cli, entry)?.texts ?? [] : [];
  } else {
    // 도는 턴에 들어온 글은 user 줄이 아니라 queued_command 로 적힌다.
    const queued = entry.type === "attachment" && !entry.isSidechain ? jsonObject(entry.attachment) : null;
    if (queued ? queued.type !== "queued_command" || queued.isMeta : !isTurnInput(entry)) return null;
    texts = queued ? (Array.isArray(queued.prompt) ? queued.prompt.map(block => jsonObject(block)?.text) : [queued.prompt]).filter(text => typeof text === "string") : parseProviderUserText(cli, entry)?.texts ?? [];
    const notices = texts.flatMap(text => text.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? []);
    if (notices.length) return { at, tasks: notices.map(one => [...one.matchAll(/<(?:task-id|tool-use-id)>([^<]+)</g)].map(found => found[1]!)) };
  }
  return texts.some(text => text.trim()) && !texts.some(text => text.includes(SERVER_MARK) || text.startsWith("[Request interrupted by user")) ? { at } : null;
}
/** 이 줄에서 뒤로 돌린 일의 번호: 도구 결과에 적힌 번호와, 쉬던 AI 를 다시 부른 호출. 끝 알림(task-id, tool-use-id)이 같은 번호를 쓴다. */
function launchedIn(entry: Record<string, unknown>): string[] {
  if (entry.isSidechain) return [];
  const result = entry.type === "user" ? jsonObject(entry.toolUseResult) : null;
  if (result) return [result.backgroundTaskId, result.taskId, result.agentId].filter(id => typeof id === "string");
  const content = entry.type === "assistant" ? jsonObject(entry.message)?.content : null;
  return !Array.isArray(content) ? [] : content.map(block => jsonObject(block)).filter(block => block?.name === "SendMessage").map(block => block!.id).filter(id => typeof id === "string");
}

const STAMP: Record<CliProvider, string> = { claude: '"timestamp":"', codex: '"timestamp":"', gemini: '"created_at":' };
/** 들어온 글이 적히는 줄과, 뒤로 돌린 일의 번호가 적힌 도구 결과. 줄을 풀기 전에 거른다. */
const INPUT_LINE: Record<CliProvider, string[]> = { claude: ['"type":"user"', '"queued_command"'], codex: ['"user_message"'], gemini: ['"USER_INPUT"'] };
const LAUNCHED = ['"backgroundTaskId"', '"taskId"', '"agentId"'];
/** 줄을 풀지 않고 시각만 읽는다. 글 안의 따옴표는 \" 로 적히므로 열쇠와 헷갈리지 않는다. */
function lineTime(cli: CliProvider, line: Buffer): number | null {
  // Codex 는 줄 머리에, 나머지는 뒤쪽에 적는다.
  const at = cli === "codex" ? line.indexOf(STAMP.codex) : line.lastIndexOf(STAMP[cli]);
  if (at < 0) return null;
  const found = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(line.subarray(at, at + STAMP[cli].length + 40).toString("latin1"));
  const time = found ? Date.parse(found[0]) : NaN;
  return Number.isFinite(time) ? time : null;
}

/** 봉투가 든 입력 줄이면 seconds 를 고친다. 이 실행의 봉투면 그 앞에 읽은 것(같은 초의 앞 일)을 버린다. */
function entered(cursor: StepCursor, entry: Record<string, unknown>, at: number, from: number, mark: string | null): void {
  const seconds = cursor.seconds!, text = entry.type === "USER_INPUT" && typeof entry.content === "string" ? entry.content : "";
  if (!text.includes(SERVER_MARK)) return;
  // 표지를 모르면(봉투 기록이 지워짐) 시작한 초에 마지막으로 들어온 봉투로 본다.
  if (mark ? !text.includes(mark) : seconds.begun && at >= from) { seconds.others.push({ at, steps: cursor.steps.length }); return; }
  if (at < from) { cursor.steps = []; cursor.inputs = []; seconds.others = []; }
  seconds.begun = true;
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
 * steps 에는 to 뒤의 것이 조금 들어 있을 수 있다. 쓰는 쪽이 시각으로 가른다. mark 는 이 실행의 봉투 표지다(Gemini 만 쓴다).
 */
export async function readSteps(log: SessionLog, from: number, to: number | null, before: StepCursor | null, mark: string | null = null): Promise<StepCursor | null> {
  const first = log.cli === "gemini" ? Math.floor(from / 1_000) * 1_000 : from;
  const target = providerLogPath(log.root, log.path);
  if (!target) return null;
  let file: FileHandle;
  try { file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return null;
    let cursor = before && before.path === target && before.offset <= stat.size ? before : null, skip = false;
    if (!cursor) {
      const offset = await seek(file, log.cli, stat.size, first);
      cursor = { path: target, offset, steps: [], inputs: [], launched: [], reached: 0, clipped: false, ...(log.cli === "gemini" ? { seconds: { begun: false, others: [] } } : {}) };
      skip = offset > 0;
    }
    if (cursor.clipped) return cursor;
    // 기록은 <agy 홈>/brain 에 있다. 홈이 링크면 agy 가 적은 경로가 어느 쪽일지 몰라 둘 다 본다.
    const home = dirname(log.root), agyHomes = log.cli === "gemini" ? [home, await realpath(home)] : [];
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
        // 이 줄은 읽지 않은 채로 둔다. 구간이 늘어나면(요청이 다시 열림) 여기서부터 이어 읽는다.
        if (time !== null && to !== null && time > to + PAST_MS) { cursor.offset -= size + 1; break reading; }
        if (time !== null && time < first) continue;
        const tool = line.includes("tool_use") || line.includes("_call") || line.includes("tool_calls");
        const input = INPUT_LINE[log.cli].some(mark => line.includes(mark)) && !line.includes('"tool_result"');
        const launch = log.cli === "claude" && (line.includes('"SendMessage"') || line.includes('"toolUseResult"') && LAUNCHED.some(key => line.includes(key)));
        if (!tool && !input && !launch) continue;
        let entry: Record<string, unknown> | null = null;
        try { entry = jsonObject(JSON.parse(line.toString("utf8"))); } catch { /* 깨진 줄은 건너뛴다 */ }
        if (!entry) continue;
        if (cursor.seconds && time !== null) entered(cursor, entry, time, from, mark);
        // 시작한 초의 줄은 이 실행의 봉투 뒤에 있을 때만 이 실행의 것이다.
        const since = cursor.seconds?.begun ? first : from;
        for (const one of stepsIn(log.cli, entry, agyHomes)) if (one.at >= since) cursor.steps.push(one);
        if (time === null || time < since) continue;
        const came = input ? inputIn(log.cli, entry, time) : null;
        if (came) cursor.inputs.push(came);
        if (launch) for (const id of launchedIn(entry)) cursor.launched.push({ at: time, id });
      }
      // 아직 끝나지 않은 줄은 다음 조각이나 다음 읽기에서 마저 읽는다.
      if (start < bytesRead) { rest.push(buffer.subarray(start, bytesRead)); held += bytesRead - start; }
      if (held > LINE_MAX || total > RUN_MAX) { cursor.clipped = true; break; }
    }
    return cursor;
  } catch { return null; } finally { await file.close().catch(() => {}); }
}
