/** Read-only provider evidence. A completed range is not a transport drain barrier. */
import { constants, closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { CliProvider, DeliveryEvidence } from "../../shared/types.ts";
import type { DeliveryLogBaseline } from "./types.ts";

export interface JsonlCursor {
  path: string;
  fileIdentity: string;
  /** Next complete line and next unread byte, respectively. */
  offset: number;
  readOffset: number;
  pending: string; // base64: never decode incomplete UTF-8
  dropping: boolean;
  invalid: boolean;
  anchor: string;
}
export interface JsonlRecord { value: unknown; start: number; end: number }
export interface JsonlRange {
  cursor: JsonlCursor | null;
  records: JsonlRecord[];
  complete: boolean;
  code: string;
  bytesRead: number;
}
export function jsonObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
/** Resolve both root and file before opening. Symlinks outside the provider root fail closed. */
export function providerLogPath(root: string, path: string): string | null {
  if (!root || !path || !isAbsolute(root) || !isAbsolute(path)) return null;
  try {
    const base = realpathSync(root), target = realpathSync(path);
    const rel = relative(base, target);
    return rel && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel) ? target : null;
  } catch { return null; }
}
function anchorAt(fd: number, offset: number): string {
  const bytes = Buffer.alloc(Math.min(offset, 256));
  if (readSync(fd, bytes, 0, bytes.length, offset - bytes.length) !== bytes.length) throw new Error("Short anchor read");
  return createHash("sha256").update(bytes).digest("hex");
}
/** Bounded, serializable forward scan. Oversized/corrupt lines permanently invalidate absence. */
export function readJsonlRange(root: string, path: string, cursor?: JsonlCursor | null, options: { maxBytes?: number; startOffset?: number; fileIdentity?: string | null; maxLineBytes?: number } = {}): JsonlRange {
  const unknown = (code: string): JsonlRange => ({ cursor: cursor ?? null, records: [], complete: false, code, bytesRead: 0 });
  const target = providerLogPath(root, path);
  if (!target) return unknown("path_unavailable");
  let fd: number;
  try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { return unknown("file_unreadable"); }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || providerLogPath(root, path) !== target) return unknown("path_changed");
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
    const start = options.startOffset ?? 0;
    if (!Number.isSafeInteger(start) || start < 0 || start > stat.size) return unknown("invalid_offset");
    if (options.fileIdentity && identity !== options.fileIdentity) return unknown("file_changed");
    if (cursor && (cursor.path !== target || cursor.fileIdentity !== identity || cursor.readOffset > stat.size ||
      !Number.isSafeInteger(cursor.readOffset) || !Number.isSafeInteger(cursor.offset) || cursor.offset < start || cursor.readOffset < cursor.offset ||
      anchorAt(fd, cursor.readOffset) !== cursor.anchor)) return unknown("file_changed");
    if (!cursor && start > 0) {
      const previous = Buffer.alloc(1);
      readSync(fd, previous, 0, 1, start - 1);
      if (previous[0] !== 10) return unknown("invalid_offset");
    }
    const next: JsonlCursor = cursor ? { ...cursor } : { path: target, fileIdentity: identity, offset: start, readOffset: start, pending: "", dropping: false, invalid: false, anchor: "" };
    const maxBytes = Math.min(4 * 1024 * 1024, Math.max(0, Math.floor(options.maxBytes ?? 4 * 1024 * 1024)));
    const maxLine = Math.min(4 * 1024 * 1024, Math.max(1, Math.floor(options.maxLineBytes ?? 4 * 1024 * 1024)));
    if (!Number.isFinite(maxBytes) || !Number.isFinite(maxLine)) return unknown("invalid_budget");
    let remaining = Math.min(maxBytes, stat.size - next.readOffset), bytesRead = 0;
    let pending = Buffer.from(next.pending, "base64");
    if ((!next.dropping && pending.length !== next.readOffset - next.offset) || pending.length > maxLine) return unknown("invalid_cursor");
    const records: JsonlRecord[] = [];
    while (remaining > 0) {
      const bytes = Buffer.alloc(Math.min(64 * 1024, remaining));
      const length = readSync(fd, bytes, 0, bytes.length, next.readOffset);
      if (!length) return { cursor: next, records: [], complete: false, code: "short_read", bytesRead };
      let from = 0;
      for (let at = 0; at < length; at++) {
        if (bytes[at] !== 10) continue;
        const piece = bytes.subarray(from, at);
        if (!next.dropping && pending.length + piece.length <= maxLine) {
          const line = Buffer.concat([pending, piece]);
          if (line.length && line.toString("utf8").trim()) {
            try {
              const text = new TextDecoder("utf-8", { fatal: true }).decode(line);
              records.push({ value: JSON.parse(text), start: next.offset, end: next.readOffset + at + 1 });
            } catch { next.invalid = true; }
          }
        } else next.invalid = true;
        next.offset = next.readOffset + at + 1;
        pending = Buffer.alloc(0);
        next.dropping = false;
        from = at + 1;
      }
      const piece = bytes.subarray(from, length);
      if (!next.dropping && pending.length + piece.length <= maxLine) pending = Buffer.concat([pending, piece]);
      else { next.dropping = true; next.invalid = true; pending = Buffer.alloc(0); }
      next.readOffset += length;
      remaining -= length;
      bytesRead += length;
    }
    next.pending = pending.toString("base64");
    next.anchor = anchorAt(fd, next.readOffset);
    const after = fstatSync(fd);
    // Also detect rename+replacement at the same canonical pathname while open.
    let checkFd: number;
    try { checkFd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch { return unknown("file_changed"); }
    try {
      const check = fstatSync(checkFd);
      if (`${check.dev}:${check.ino}:${check.birthtimeMs}` !== identity) return unknown("file_changed");
    } finally { closeSync(checkFd); }
    if (after.size < stat.size || providerLogPath(root, path) !== target) return unknown("file_changed");
    const eof = next.readOffset === after.size;
    const complete = eof && next.offset === next.readOffset && !next.invalid && !next.dropping;
    return { cursor: next, records, complete, code: complete ? "complete_range" : next.invalid ? "corrupt_log" : eof ? "partial_log" : "scan_pending", bytesRead };
  } catch { return unknown("file_unreadable"); }
  finally { closeSync(fd); }
}

export interface CodexSessionMeta { sessionId: string; cwd: string; model: string | null }
export function parseCodexSessionMeta(value: unknown): CodexSessionMeta | null {
  const entry = jsonObject(value), payload = jsonObject(entry?.payload);
  if (entry?.type !== "session_meta" || !payload) return null;
  const id = payload.id ?? payload.session_id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ||
    (payload.id !== undefined && payload.session_id !== undefined && payload.id !== payload.session_id) || typeof payload.cwd !== "string" || !isAbsolute(payload.cwd)) return null;
  // Parent CLI only. In particular source:{subagent:...} is never a parent.
  if (payload.source !== undefined && !["cli", "exec", "vscode"].includes(payload.source as string)) return null;
  return { sessionId: id, cwd: payload.cwd, model: typeof payload.model === "string" ? payload.model : null };
}
export interface ProviderUserText { texts: string[]; sessionId: string | null; cwd: string | null; eventId: string | null; timestamp: string | null }
/** Only direct user text, never recursively search a tool result or raw JSON. */
export function parseProviderUserText(cli: CliProvider, value: unknown): ProviderUserText | null {
  // Antigravity CLI 의 대화 기록은 이 줄 모양(JSONL)이 아니다. Codex 모양으로 읽지 않는다.
  if (cli === "gemini") return null;
  const entry = jsonObject(value);
  if (!entry || entry.isSidechain || entry.isMeta || entry.isReplay || entry.is_replay) return null;
  const message = jsonObject(cli === "claude" ? entry.message : entry.payload);
  if (!message || message.isSidechain || message.isMeta || message.isReplay || message.is_replay) return null;
  let texts: string[];
  if (cli === "claude") {
    if (entry.type !== "user" || message.role !== "user") return null;
    texts = typeof message.content === "string" ? [message.content] : textBlocks(message.content, ["text"]);
  } else if (entry.type === "response_item" && message.type === "message" && message.role === "user") {
    texts = textBlocks(message.content, ["input_text", "text"]);
  } else if (entry.type === "event_msg" && message.type === "user_message" && typeof message.message === "string") texts = [message.message];
  else return null;
  return { texts, sessionId: typeof entry.sessionId === "string" ? entry.sessionId : typeof message.session_id === "string" ? message.session_id : null,
    cwd: typeof entry.cwd === "string" ? entry.cwd : typeof message.cwd === "string" ? message.cwd : null,
    eventId: typeof entry.uuid === "string" ? entry.uuid : typeof message.id === "string" ? message.id : null,
    timestamp: typeof entry.timestamp === "string" ? entry.timestamp : null };
}
function textBlocks(content: unknown, kinds: string[]): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) => {
    const item = jsonObject(block);
    return item && kinds.includes(item.type as string) && typeof item.text === "string" ? [item.text] : [];
  });
}
/** Recognizable non-text user blocks are safe to skip; future text layouts are not absence. */
export function supportedUserTextLayout(cli: CliProvider, value: unknown): boolean {
  if (cli === "gemini") return false; // 아는 줄 모양이 없다.
  const entry = jsonObject(value);
  if (!entry || entry.isSidechain || entry.isMeta || entry.isReplay || entry.is_replay) return true;
  const message = jsonObject(cli === "claude" ? entry.message : entry.payload);
  const relevant = cli === "claude" ? entry.type === "user" :
    (entry.type === "response_item" && message?.type === "message" && message.role === "user") || (entry.type === "event_msg" && message?.type === "user_message");
  if (!relevant || message?.isSidechain || message?.isMeta) return true;
  if (!message) return false;
  if (cli === "codex" && entry.type === "event_msg") return typeof message.message === "string";
  if (cli === "claude" && message.role !== "user") return false;
  if (cli === "claude" && typeof message.content === "string") return true;
  if (!Array.isArray(message.content)) return false;
  return message.content.every((block: unknown) => {
    const item = jsonObject(block);
    if (!item) return false;
    if (item.type === "text" || (cli === "codex" && item.type === "input_text")) return typeof item.text === "string";
    return (cli === "claude" ? ["tool_result", "image", "document"] : ["input_image", "image", "tool_result"]).includes(item.type as string);
  });
}
/**
 * Claude transcript record types. Everything except "user" is metadata for evidence purposes. Claude Code 2.1.31x
 * added the second row (observed in a real 2.1.319 session: hooks/context attachments, request shapes and
 * per-message request blobs, mode/owner/tool bookkeeping). An unknown type still makes the range unsupported.
 */
const CLAUDE_RECORD_TYPES = ["user", "assistant", "system", "progress", "summary", "file-history-snapshot", "queue-operation", "last-prompt", "custom-title", "agent-name", "agent-color", "pr-link",
  "attachment", "api-request", "api-request-blob", "api-request-shape", "mode", "permission-mode", "session-owner", "atis-latch", "tools-used"];
function blobHasMarker(entry: Record<string, unknown>, marker: string): boolean {
  const message = jsonObject(entry.message);
  if (!message || message.role !== "user") return false;
  const texts = typeof message.content === "string" ? [message.content] : textBlocks(message.content, ["text"]);
  return texts.some((text) => hasExactMarker(text, marker));
}
/** No trimming, normalization, or matching inside a longer token. */
export function hasExactMarker(text: string, marker: string): boolean {
  if (!marker) return false;
  let at = text.indexOf(marker);
  while (at >= 0) {
    const before = Array.from(text.slice(0, at)).at(-1) ?? "";
    const after = text.slice(at + marker.length).match(/^./u)?.[0] ?? "";
    if ((!before || !/[\p{L}\p{N}\p{M}_#\-]/u.test(before)) && (!after || !/[\p{L}\p{N}\p{M}_#\-]/u.test(after))) return true;
    at = text.indexOf(marker, at + 1);
  }
  return false;
}
export interface DeliveryEvidenceCursor {
  sessionGeneration: number;
  sessionId: string;
  cwd: string;
  queryKey: string;
  log: JsonlCursor | null;
  meta: CodexSessionMeta | null;
  receivedDeliveryIds: string[];
  seenEventIds: string[];
  /** Markers seen only in an API request copy, never in a user record (Claude). Absent in older cursors. */
  blobOnlyDeliveryIds?: string[];
  /** 0.4.0(channel "hook"): 훅 글이 너무 길어 파일로 빠진 줄(`<persisted-output>`)을 보았다. 표지가 잘렸을 수 있어 '없음'이라 하지 않는다. */
  hookPersisted?: boolean;
  conflict: boolean;
  unsupported: boolean;
  recognized: boolean;
}
export interface DeliveryEvidenceOptions {
  cli: CliProvider;
  home: string;
  path: string;
  cwd: string;
  sessionId: string;
  sessionGeneration: number;
  markers: { deliveryId: string; marker: string }[];
  bundleMarker?: string;
  baseline?: DeliveryLogBaseline;
  /**
   * 0.4.0(S1): 봉투가 들어간 길. 없으면 터미널 입력(user 줄만 본다, 예전 그대로). "hook" 이면 Claude 의 PostToolBatch 훅으로 준 글이라
   * `hook_additional_context` 줄만 받은 증거로 본다(scanHookContext).
   */
  channel?: "hook";
  since?: string;
  cursor?: DeliveryEvidenceCursor | null;
  maxBytes?: number;
}
export interface DeliveryLogResult {
  evidence: DeliveryEvidence;
  receivedDeliveryIds: string[];
  cursor: DeliveryEvidenceCursor | null;
}
/**
 * 0.4.0(S1): 훅으로 준 글의 줄 하나를 본다. 받은 증거는 주 세션의 `hook_additional_context`(PostToolBatch) 줄 하나뿐이다(12-24 실측, Claude Code 2.1.357).
 * `hook_success` 는 훅이 끝났다는 뜻이고 훅 출력이 통째로 들어 있다. `api-request-blob` 은 요청의 사본이다. 거기에만 표지가 있으면 받았다고도, 안 받았다고도
 * 하지 않는다(outside). 도구 결과와 답(user·assistant 줄)에 든 표지는 흉내일 수 있어 아예 보지 않는다.
 */
function scanHookContext(entry: Record<string, unknown>, sessionId: string, has: (text: string) => string[], anywhere: (raw: string) => string[]): { received: string[]; outside: string[]; persisted: boolean; conflict: boolean; unsupported: boolean } {
  const out = { received: [] as string[], outside: [] as string[], persisted: false, conflict: false, unsupported: false };
  if (entry.type === "user" || entry.type === "assistant") return out;
  const attachment = entry.type === "attachment" ? jsonObject(entry.attachment) : null;
  if (attachment?.type !== "hook_additional_context") { out.outside = anywhere(JSON.stringify(entry)); return out; }
  // 서브에이전트의 줄은 이 팀장의 대화가 아니다. 다른 훅(UserPromptSubmit 등)이 붙인 글에는 우리 봉투가 들지 않는다.
  if (entry.isSidechain || attachment.hookEvent !== "PostToolBatch") { out.outside = anywhere(JSON.stringify(entry)); return out; }
  const content = attachment.content;
  if (!Array.isArray(content) || !content.every((text): text is string => typeof text === "string")) { out.unsupported = true; return out; }
  out.persisted = content.some((text) => text.trimStart().startsWith("<persisted-output>"));
  const matched = content.filter((text) => !text.trimStart().startsWith("<persisted-output>")).flatMap(has);
  if (matched.length && entry.sessionId !== sessionId) out.conflict = true;
  else out.received = matched;
  return out;
}
export function readDeliveryEvidence(options: DeliveryEvidenceOptions): DeliveryLogResult {
  const { cli, home, path, sessionId, sessionGeneration, cwd, markers, baseline } = options;
  // Antigravity CLI 는 세션 기록이 SQLite 라 여기서 읽지 않는다. 수신 증거는 훅 기록에서 읽는다(gemini-hooks.ts readGeminiDeliveryEvidence).
  if (cli === "gemini") return { evidence: { source: "gemini_log", verdict: "unknown", location: "none", code: "unsupported_provider", complete: false, checkedAt: new Date().toISOString() }, receivedDeliveryIds: [], cursor: options.cursor ?? null };
  const root = join(home, cli === "claude" ? "projects" : "sessions");
  const queryKey = createHash("sha256").update(JSON.stringify([cli, resolve(home), resolve(path), markers, options.bundleMarker, baseline, options.since, ...(options.channel ? [options.channel] : [])])).digest("hex");
  const unknown = (code: string): DeliveryLogResult => ({ evidence: { source: cli === "claude" ? "claude_log" : "codex_log", verdict: "unknown", location: "none", code, complete: false, checkedAt: new Date().toISOString() }, receivedDeliveryIds: [], cursor: options.cursor ?? null });
  if (options.channel === "hook" && cli !== "claude") return unknown("unsupported_provider");
  const old = options.cursor;
  if (old && (old.sessionGeneration !== sessionGeneration || old.sessionId !== sessionId || old.cwd !== cwd || old.queryKey !== queryKey)) return unknown("generation_changed");
  if (!Number.isSafeInteger(sessionGeneration) || sessionGeneration < 0 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId) || !isAbsolute(cwd)) return unknown("session_unbound");
  if (cli === "claude" ? basename(path) !== `${sessionId}.jsonl` || relative(root, path).split(/[\\/]/).length !== 2 : !/^rollout-.+\.jsonl$/.test(basename(path))) return unknown("unrecognized_path");
  if (markers.some(({ marker }) => !/^#iamceo_[A-Za-z0-9_-]{22}$/.test(marker)) || new Set(markers.map(({ marker }) => marker)).size !== markers.length ||
    new Set(markers.map(({ deliveryId }) => deliveryId)).size !== markers.length ||
    (options.bundleMarker !== undefined && !/^#iamceo_b_[A-Za-z0-9_-]{22}$/.test(options.bundleMarker))) return unknown("invalid_marker");
  if (baseline && (!baseline.fileIdentity || !providerLogPath(root, baseline.path) || providerLogPath(root, baseline.path) !== providerLogPath(root, path))) return unknown("invalid_baseline");
  if (options.since !== undefined && !Number.isFinite(Date.parse(options.since))) return unknown("invalid_baseline");
  const state: DeliveryEvidenceCursor = old ? { ...old, receivedDeliveryIds: [...old.receivedDeliveryIds], seenEventIds: [...old.seenEventIds] } : { sessionGeneration, sessionId, cwd, queryKey, log: null, meta: null, receivedDeliveryIds: [], seenEventIds: [], conflict: false, unsupported: false, recognized: false };
  const budget = Math.max(0, Math.min(options.maxBytes ?? 4 * 1024 * 1024, 4 * 1024 * 1024));
  let headerBytes = 0;
  // A post-baseline scan still validates the native metadata at the beginning.
  if (cli === "codex" && !state.meta && baseline?.offset) {
    const head = readJsonlRange(root, path, null, { maxBytes: Math.min(1024 * 1024, budget), fileIdentity: baseline.fileIdentity });
    headerBytes += head.bytesRead;
    state.meta = parseCodexSessionMeta(head.records[0]?.value);
    if (!state.meta || head.records[0]?.start !== 0) return unknown("unrecognized_layout");
  }
  if (cli === "claude" && !state.recognized && baseline?.offset) {
    const head = readJsonlRange(root, path, null, { maxBytes: Math.min(1024 * 1024, budget), fileIdentity: baseline.fileIdentity });
    headerBytes += head.bytesRead;
    // Claude 줄의 cwd 는 Bash 의 cd 를 따라 바뀌는 지금 폴더다. 세션은 파일 이름(세션 ID)과 줄의 sessionId 로 확인한다.
    state.recognized = head.records.some(({ value }) => {
      const entry = jsonObject(value);
      return entry?.sessionId === sessionId && !entry.isSidechain;
    });
  }
  const range = readJsonlRange(root, path, state.log, { maxBytes: Math.max(0, budget - headerBytes), startOffset: baseline?.offset, fileIdentity: baseline?.fileIdentity });
  if (!["complete_range", "corrupt_log", "partial_log", "scan_pending"].includes(range.code)) return unknown(range.code);
  state.log = range.cursor;
  const received = new Set(state.receivedDeliveryIds), seen = new Set(state.seenEventIds), blobOnly = new Set(state.blobOnlyDeliveryIds ?? []);
  for (const record of range.records) {
    const entry = jsonObject(record.value);
    if (!entry || typeof entry.type !== "string") { state.unsupported = true; continue; }
    if (!supportedUserTextLayout(cli, entry)) state.unsupported = true;
    if (cli === "claude" && entry.sessionId === sessionId && !entry.isSidechain) state.recognized = true;
    if (cli === "claude" && !CLAUDE_RECORD_TYPES.includes(entry.type)) {
      // Claude Code keeps adding bookkeeping record types (2.1.319 wrote "cost-state" on /exit). An unknown type is
      // only harmless when it cannot be received input: no user-shaped message and none of our markers anywhere.
      const raw = JSON.stringify(entry);
      if (jsonObject(entry.message)?.role === "user" || markers.some(({ marker }) => raw.includes(marker)) || (options.bundleMarker && raw.includes(options.bundleMarker))) state.unsupported = true;
      continue;
    }
    if (cli === "codex" && !["session_meta", "response_item", "event_msg", "turn_context", "compacted", "world_state", "token_usage_record"].includes(entry.type)) {
      const raw = JSON.stringify(entry), payload = jsonObject(entry.payload);
      if (entry.role === "user" || jsonObject(entry.message)?.role === "user" || payload?.role === "user" || payload?.type === "user_message" ||
          markers.some(({ marker }) => raw.includes(marker)) || (options.bundleMarker && raw.includes(options.bundleMarker))) state.unsupported = true;
      continue;
    }
    if (cli === "codex" && ["response_item", "event_msg"].includes(entry.type)) {
      const payload = jsonObject(entry.payload);
      const known = entry.type === "response_item"
        ? ["message", "reasoning", "function_call", "function_call_output", "local_shell_call", "web_search_call", "image_generation_call", "custom_tool_call", "custom_tool_call_output", "additional_tools", "ghost_snapshot", "compaction"]
        : ["user_message", "agent_message", "agent_reasoning", "agent_reasoning_raw_content", "token_count", "task_started", "task_complete", "turn_aborted", "context_compacted", "thread_settings_applied", "item_completed"];
      if (!known.includes(payload?.type as string)) {
        const raw = JSON.stringify(entry);
        if (payload?.role === "user" || markers.some(({ marker }) => raw.includes(marker)) || (options.bundleMarker && raw.includes(options.bundleMarker))) state.unsupported = true;
        continue;
      }
    }
    // 0.4.0(S1): 훅으로 준 봉투는 여기서 끝난다. 아래의 터미널 입력 판정(user 줄·요청 사본)은 이 봉투를 보지 않고, 이 갈래는 터미널 봉투를 보지 않는다.
    if (options.channel === "hook") {
      // 둘째 함수는 다른 줄에 표지가 들어 있기만 해도 본 것으로 친다: 줄을 JSON 글자로 다시 쓰면 줄바꿈이 `\\n` 이 되어 표지 앞에 글자가 붙는다.
      const seenHook = scanHookContext(entry, sessionId, (text) => {
        const bundle = !!options.bundleMarker && hasExactMarker(text, options.bundleMarker);
        return markers.filter(({ marker }) => bundle || hasExactMarker(text, marker)).map(({ deliveryId }) => deliveryId);
      }, (raw) => markers.filter(({ marker }) => raw.includes(marker) || (!!options.bundleMarker && raw.includes(options.bundleMarker))).map(({ deliveryId }) => deliveryId));
      if (seenHook.conflict) state.conflict = true;
      if (seenHook.unsupported) state.unsupported = true;
      if (seenHook.persisted) state.hookPersisted = true;
      for (const id of seenHook.outside) blobOnly.add(id);
      if (!state.unsupported) for (const id of seenHook.received) received.add(id);
      continue;
    }
    // An API request copy is not the session's received input, but a marker that appears only there means the
    // user-record layout changed under us: never let it read as absence.
    if (cli === "claude" && entry.type === "api-request-blob") {
      for (const { deliveryId, marker } of markers) {
        if ((options.bundleMarker && blobHasMarker(entry, options.bundleMarker)) || blobHasMarker(entry, marker)) blobOnly.add(deliveryId);
      }
      continue;
    }
    if (cli === "codex" && entry.type === "session_meta") {
      const meta = parseCodexSessionMeta(entry);
      if (!meta || record.start !== 0 || (state.meta && (meta.sessionId !== state.meta.sessionId || meta.cwd !== state.meta.cwd))) state.unsupported = true;
      else state.meta = meta;
      continue;
    }
    const user = parseProviderUserText(cli, entry);
    if (!user) continue;
    if ((user.eventId && (seen.has(user.eventId) || user.eventId === baseline?.eventId)) ||
      (options.since && user.timestamp && Date.parse(user.timestamp) < Date.parse(options.since))) continue;
    if (user.eventId) seen.add(user.eventId);
    // Claude: 하위 폴더로 cd 한 팀장이 받은 글도 그 세션의 글이다(줄의 cwd 는 보지 않는다). Codex 는 session_meta 의 시작 폴더로 묶는다.
    const correct = cli === "claude" ? user.sessionId === sessionId :
      state.meta?.sessionId === sessionId && state.meta.cwd === cwd && (user.sessionId === null || user.sessionId === sessionId) && (user.cwd === null || user.cwd === cwd);
    const bundle = options.bundleMarker && user.texts.some((text) => hasExactMarker(text, options.bundleMarker!));
    const matches = markers.filter(({ marker }) => bundle || user.texts.some((text) => hasExactMarker(text, marker)));
    if (matches.length && !correct) state.conflict = true;
    if (correct && !state.unsupported) for (const { deliveryId } of matches) received.add(deliveryId);
  }
  state.receivedDeliveryIds = [...received];
  state.seenEventIds = [...seen];
  state.blobOnlyDeliveryIds = [...blobOnly].filter((id) => !received.has(id));
  const blobMismatch = state.blobOnlyDeliveryIds.length > 0;
  const persisted = state.hookPersisted === true && !received.size;
  const complete = range.complete && !state.conflict && !state.unsupported && !blobMismatch && !persisted && (cli === "claude" ? state.recognized : state.meta?.sessionId === sessionId && state.meta.cwd === cwd);
  // Positive evidence survives an unrelated corrupt/partial line; conflicts do not authorize input.
  const code = state.conflict ? "session_conflict" : received.size ? "marker_in_user_input" : state.unsupported ? "unrecognized_layout" : blobMismatch ? "marker_outside_user_input" : persisted ? "hook_output_persisted" : complete ? "complete_range_without_marker" : range.code;
  return { evidence: { source: cli === "claude" ? "claude_log" : "codex_log", verdict: received.size ? "present" : complete ? "absent" : "unknown", location: received.size ? "received_input" : "none", code, complete, checkedAt: new Date().toISOString() }, receivedDeliveryIds: [...received], cursor: state };
}
