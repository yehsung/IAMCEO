// 0.4.0: 토큰 세기. AI 의 대화 기록에서 응답마다 네 갈래(새 입력·캐시 쓰기·캐시 읽기·출력)를 세어 그 응답이 적힌 날(이 Mac 의 시간대)에 더한다.
//
// 왜 상태줄을 쓰지 않나: 상태줄의 total_input_tokens 는 세션 누적이 아니라 그 순간의 문맥 크기다. 늘어난 몫만 더하던 0.3.x 는 거의 다 빠뜨렸다
// (실측: 실제의 60분의 1쯤으로 셌다). 비용은 상태줄의 누적값이 맞아 그대로 쓴다(usage.ts).
//
// 무엇을 읽나(모두 읽기만 한다. IAMCEO 가 띄운 세션의 것만)
// - Claude Code: `<Claude 홈>/projects/*/<세션>.jsonl` 과 그 옆 `<세션>/subagents/**`(백그라운드 에이전트·워크플로의 에이전트). assistant 줄의 message.usage.
//   한 응답은 내용 조각마다 같은 message.id 로 여러 줄이 적힌다(앞줄의 출력은 도중값일 수 있다): 마지막 줄의 값과 날짜만 쓴다.
//   에이전트가 부모 대화를 물려받으면 부모의 응답이 새 파일에 복사되고, 세션 폴더를 옮기면 파일이 새로 써진다. 센 응답의 id 를 해시로 남겨 두 번 세지 않는다.
// - Codex: rollout 의 token_count 사건. total_token_usage 는 세션 누적이고(실측 2,917건: 늘어난 몫 = last_token_usage), cached_input_tokens 와
//   cache_write_input_tokens 는 input_tokens 안에 들어 있다. 서브에이전트는 자기 rollout 을 따로 가지며 부모를 parent_thread_id 로 가리킨다.
//   갈라 연 기록은 앞머리(만든 때부터 5초)에 부모의 사건이 복사되어 있어 기준값으로만 쓴다.
// - Gemini(Antigravity CLI): 대화 기록 transcript.jsonl 의 모델 호출마다 input_tokens·cache_read_tokens·output_tokens(생각 포함). input 과 cache_read 는
//   겹치지 않는다(agy 자기 DB 의 합과 같다). 상태줄의 total_input_tokens 는 그 순간의 문맥 크기라 쓰지 않는다. agy 의 서브에이전트는 부모를 알 수 없어 세지 않는다.
//
// 부담을 줄이는 길: 파일마다 읽은 자리를 DB 에 남겨 늘어난 바이트만 읽는다. 한 번에 몇 ms 만 읽고 쉰다(지난 30일을 처음 셀 때 수십 GB 도 서버를 막지 않는다).
// 며칠 쉰 파일은 30분에 한 번만 크기를 본다. 남기는 것은 숫자와 id 의 해시뿐이다(대화 내용은 읽어서 버린다).
import type { Database } from "bun:sqlite";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
import type { CliProvider, UsageTokens } from "../shared/types.ts";
import { jsonObject, providerLogPath } from "./runner/delivery-evidence.ts";
import { geminiTranscriptPath, geminiTranscriptRoot } from "./runner/gemini-transcript.ts";
import { CONTEXT_SESSION_RE } from "./runner/statusline.ts";

/** 처음 켰을 때 다시 세는 날 수(오늘 포함). */
export const TOKEN_BACKFILL_DAYS = 30;
/** 센 응답의 id 와 읽은 자리를 두는 날 수. 이보다 오래된 줄은 (파일이 새로 써져 처음부터 다시 읽더라도) 세지 않는다. */
export const TOKEN_KEEP_DAYS = 35;
const STATE_KEY = "usage_tokens";
const CHUNK_BYTES = 2 * 1024 * 1024;
/** 한 번에 일하는 시간과 쉬는 시간: 밀린 것이 많아도 CPU 의 한 자릿수 % 만 쓴다. */
const SLICE_MS = 6;
const REST_MS = 100;
/** 폴더를 보는 데 한 번에 쓰는 시간. 넘치면 남은 세션은 다음 조각에서 본다(기록 파일이 수천 개인 Mac 의 첫 훑기). */
const LOOK_MS = 12;
/** 세션이 마지막으로 바뀐 뒤 이만큼은 1분마다 서브에이전트 폴더도 본다. 그 뒤와 식은 파일은 FULL_EVERY_MS 마다 본다. */
const WARM_MS = 2 * 3_600_000;
const FILE_WARM_MS = 30 * 60_000;
const FULL_EVERY_MS = 30 * 60_000;
/** 기록 파일을 못 찾은 세션이 있을 때 폴더를 다시 훑는 간격. */
const LOCATE_EVERY_MS = 5 * 60_000;
const CODEX_SCAN_EVERY_MS = 10 * 60_000;
/** Codex 가 갈라 연 기록에 부모의 사건을 복사해 쓰는 시간. 모델의 첫 답은 이보다 늦다. */
const CODEX_COPY_MS = 5_000;
const ANCHOR_BYTES = 64;
/** 같은 응답의 줄은 붙어 나온다(실측: 다른 응답이 많아야 하나 낀다). 이만큼의 마지막 응답은 값이 바뀌면 고친다. */
const RECENT = 6;

export interface TokenMember { id: string; projectId: string; name: string; kind: string }
/** 셀 세션 하나. since: 이 시각(ms) 앞의 줄은 IAMCEO 가 띄우기 전의 것이라 세지 않는다. cwd: 지금 작업 폴더(기록 파일을 먼저 찾아볼 자리). */
export interface TokenSession { provider: CliProvider; sessionId: string; member: TokenMember; since: number; cwd: string | null }

// ---- 날짜 ----
const pad = (n: number) => String(n).padStart(2, "0");
/** 서버가 도는 Mac 의 시간대로 본 날짜(YYYY-MM-DD). */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function dayBefore(ms: number, days: number): string {
  const d = new Date(ms);
  return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - days, 12).getTime());
}
const dayNumber = (day: string) => Number(day.replaceAll("-", ""));

// ---- 저장 ----
/** 토큰 표가 있는가(db.ts USAGE_TOKEN_TABLES). */
export function tokenTablesReady(db: Database): boolean {
  try {
    return (db.query("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('usage_tokens','usage_token_files','usage_token_ids')").get() as { n: number } | null)?.n === 3;
  } catch { return false; }
}
export interface TokenCountState { /** 이 날짜부터 센다(YYYY-MM-DD). */ from: string; /** 지난 기록을 다 셌다. */ done: boolean }
export function readTokenState(db: Database): TokenCountState | null {
  try {
    const row = db.query("SELECT value FROM settings WHERE key = ?").get(STATE_KEY) as { value: string } | null;
    const value = row ? jsonObject(JSON.parse(row.value)) : null;
    return typeof value?.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.from) ? { from: value.from, done: value.done === true } : null;
  } catch { return null; }
}
export function saveTokenState(db: Database, state: TokenCountState): void {
  db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(STATE_KEY, JSON.stringify(state));
}
/** 그날 칸에 더한다. 값은 음수일 수 있다(도중값으로 센 응답을 마지막 값으로 고칠 때). */
export function addTokens(db: Database, day: string, provider: CliProvider, member: TokenMember, tokens: UsageTokens, atMs: number): void {
  db.query(`INSERT INTO usage_tokens (day, member_id, provider, project_id, member_name, member_kind, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, last_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, member_id, provider) DO UPDATE SET
        project_id = excluded.project_id, member_name = excluded.member_name, member_kind = excluded.member_kind,
        input_tokens = usage_tokens.input_tokens + excluded.input_tokens, cache_write_tokens = usage_tokens.cache_write_tokens + excluded.cache_write_tokens,
        cache_read_tokens = usage_tokens.cache_read_tokens + excluded.cache_read_tokens, output_tokens = usage_tokens.output_tokens + excluded.output_tokens,
        last_at = MAX(usage_tokens.last_at, excluded.last_at)`)
    .run(day, member.id, provider, member.projectId, member.name, member.kind, tokens.input, tokens.cacheWrite, tokens.cacheRead, tokens.output, new Date(atMs).toISOString());
}
/** 53비트 해시(SQLite 정수 열쇠, JS 숫자로 그대로 담긴다). 백만 개에서 겹칠 확률은 만분의 1보다 작다. */
const idHash = (text: string): number => Number(Bun.hash.xxHash64(text) & 0x1f_ffff_ffff_ffffn);

// ---- 줄 읽기 ----
const count = (value: unknown): number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
/** 응답 하나. key 가 같으면 같은 응답이다. */
export interface TokenEntry { key: string; at: number; tokens: UsageTokens }
const sum = (t: UsageTokens) => t.input + t.cacheWrite + t.cacheRead + t.output;

/** Claude 기록의 한 줄. assistant 줄이 아니거나 usage·시각이 없으면 null. CLI 가 스스로 만든 줄(<synthetic>)은 값이 모두 0 이라 뺀다. */
export function parseClaudeTokens(value: unknown): TokenEntry | null {
  const entry = jsonObject(value);
  if (entry?.type !== "assistant") return null;
  const message = jsonObject(entry.message), usage = jsonObject(message?.usage);
  const key = typeof message?.id === "string" && message.id ? message.id : entry.uuid;
  const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  if (!usage || typeof key !== "string" || !key || !Number.isFinite(at)) return null;
  const tokens = { input: count(usage.input_tokens), cacheWrite: count(usage.cache_creation_input_tokens), cacheRead: count(usage.cache_read_input_tokens), output: count(usage.output_tokens) };
  return sum(tokens) > 0 ? { key, at, tokens } : null;
}

/** Gemini 대화 기록의 한 줄. 모델을 부른 줄에만 토큰 칸이 있다(압축도 모델을 부른다). output_tokens 는 생각을 포함한다. */
export function parseGeminiTokens(value: unknown, conversationId: string): TokenEntry | null {
  const entry = jsonObject(value);
  if (!entry || (entry.input_tokens === undefined && entry.output_tokens === undefined)) return null;
  const at = typeof entry.created_at === "string" ? Date.parse(entry.created_at) : NaN;
  if (!Number.isSafeInteger(entry.step_index) || !Number.isFinite(at)) return null;
  const tokens = { input: count(entry.input_tokens), cacheWrite: 0, cacheRead: count(entry.cache_read_tokens), output: count(entry.output_tokens) };
  return sum(tokens) > 0 ? { key: `gemini:${conversationId}:${entry.step_index}`, at, tokens } : null;
}

/** Codex 의 토큰 묶음을 겹치지 않는 네 갈래로. 캐시 읽기·쓰기는 input_tokens 안에 들어 있다. 생각(reasoning)은 output_tokens 안에 있다. */
export function codexTokens(value: unknown): UsageTokens | null {
  const usage = jsonObject(value);
  if (!usage || typeof usage.input_tokens !== "number" || typeof usage.output_tokens !== "number") return null;
  const input = count(usage.input_tokens), cacheRead = Math.min(input, count(usage.cached_input_tokens)), cacheWrite = Math.min(input - cacheRead, count(usage.cache_write_input_tokens));
  return { input: input - cacheRead - cacheWrite, cacheWrite, cacheRead, output: count(usage.output_tokens) };
}
/** prev: 마지막으로 본 누적값(input·cacheWrite·cacheRead·output). copyUntil: 이 시각까지의 사건은 부모에게서 복사된 것이다(0 이면 갈라 연 기록이 아니다). */
export interface CodexTokenState { prev: [number, number, number, number] | null; copyUntil: number }
export function parseCodexTokens(value: unknown, state: CodexTokenState, name: string): TokenEntry | null {
  const entry = jsonObject(value), payload = jsonObject(entry?.payload);
  const at = typeof entry?.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  if (entry?.type !== "event_msg" || payload?.type !== "token_count" || !Number.isFinite(at)) return null;
  const info = jsonObject(payload.info), total = codexTokens(info?.total_token_usage);
  if (!total) return null;
  const now: [number, number, number, number] = [total.input, total.cacheWrite, total.cacheRead, total.output], prev = state.prev;
  state.prev = now;
  if (at <= state.copyUntil) return null;
  const grown = prev ? now.map((n, i) => n - prev[i]!) : null;
  // 첫 사건이거나 누적이 줄었으면(다시 셈) 그 사건이 말하는 마지막 요청의 값을 쓴다.
  const tokens = grown && grown.every(n => n >= 0) ? { input: grown[0]!, cacheWrite: grown[1]!, cacheRead: grown[2]!, output: grown[3]! } : codexTokens(info?.last_token_usage) ?? total;
  return sum(tokens) > 0 ? { key: `codex:${name}:${at}:${now.join(":")}`, at, tokens } : null;
}
/** rollout 첫 줄(session_meta)의 세션·부모·갈라 연 표시. */
export function codexHead(value: unknown): { id: string; parent: string | null; copyUntil: number } | null {
  const entry = jsonObject(value), payload = jsonObject(entry?.payload), id = payload?.id ?? payload?.session_id;
  if (entry?.type !== "session_meta" || typeof id !== "string") return null;
  const spawn = jsonObject(jsonObject(jsonObject(payload?.source)?.subagent)?.thread_spawn);
  const parent = [spawn?.parent_thread_id, payload?.parent_thread_id].find((p): p is string => typeof p === "string") ?? null;
  const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  const copied = parent !== null || typeof payload?.forked_from_id === "string";
  return { id, parent, copyUntil: copied && Number.isFinite(at) ? at + CODEX_COPY_MS : 0 };
}

// ---- 모으기 ----
/** 마지막 응답들: [id 해시, 날짜, input, cacheWrite, cacheRead, output]. */
type Recent = [number, string, number, number, number, number];
interface FileState { offset: number; size: number; mtime: number; anchor: string; recent: Recent[]; codex: CodexTokenState | null }
interface Pending { key: string; session: TokenSession; name: string; root: string; path: string; mtime: number }
interface ClaudeFiles {
  /** 주 대화 기록. 아직 못 찾았으면 null. */
  main: string | null;
  /** <세션> 폴더들(서브에이전트 기록이 그 아래 있다). */
  dirs: string[];
  changedAt: number;
  fullAt: number;
  folders: Map<string, { mtime: number; dirs: string[]; files: string[] }>;
  files: Map<string, number>;
}
export interface TokenCounterOptions {
  db: Database;
  /** 없으면 그 AI 는 세지 않는다. */
  claudeHome?: string | null;
  codexHome?: string | null;
  geminiHome?: string | null;
  now: () => number;
  /** 나눠 읽는 조각 하나를 돌린다(서버의 지연 감시). */
  wrap?: (work: () => void) => void;
  onError?: (error: unknown) => void;
}
/** 지금까지 읽은 양(시험과 측정이 본다). */
export interface TokenCounterStats { bytes: number; lines: number; responses: number; files: number }

const fileKey = (provider: CliProvider, sessionId: string, name: string) => `${provider}\n${sessionId}\n${name}`;

export class UsageTokenCounter {
  readonly stats: TokenCounterStats = { bytes: 0, lines: 0, responses: 0, files: 0 };
  private states: Map<string, FileState> | null = null;
  private readonly queue = new Map<string, Pending>();
  /** 읽을 차례(뒤에서부터). 비었는데 queue 가 남아 있으면 다시 만든다. */
  private order: Pending[] = [];
  private sessions: TokenSession[] = [];
  /** 시간이 모자라 아직 폴더를 보지 못한 세션이 있다. */
  private unseen = false;
  private readonly claude = new Map<string, ClaudeFiles>();
  private nextLocate = -Infinity;
  private readonly codexFiles = new Map<string, { id: string; parent: string | null }>();
  private nextCodexScan = -Infinity;
  private codexKnown = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private buffer: Buffer | null = null;
  private state: TokenCountState | null = null;
  private prunedOn = "";
  private stopped = false;

  constructor(private readonly options: TokenCounterOptions) {}

  /** 바뀐 기록을 찾아 조금 읽고, 남은 것은 쉬어 가며 이어 읽는다. */
  tick(sessions: Iterable<TokenSession>): void {
    if (this.stopped || !tokenTablesReady(this.options.db)) return;
    this.begin();
    this.sessions = [...sessions];
    this.look();
    this.slice();
    this.schedule();
  }

  /** 밀린 것을 끝까지 읽는다(시험과 측정용). */
  drain(): void {
    if (!this.states) return;
    while (this.queue.size || this.unseen) { if (this.unseen) this.look(); this.slice(); }
    this.finish();
  }

  /** 지난 기록을 다시 세는 중인가. */
  pending(): boolean { return this.state !== null && !this.state.done; }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private begin(): void {
    const db = this.options.db;
    if (!this.state) {
      this.state = readTokenState(db);
      if (!this.state) {
        const state = { from: dayBefore(this.options.now(), TOKEN_BACKFILL_DAYS - 1), done: false };
        saveTokenState(db, state);
        this.state = state;
      }
    }
    if (this.states) return;
    const states = new Map<string, FileState>();
    for (const row of db.query("SELECT provider, session_id, name, read_offset, size, mtime_ms, anchor, state FROM usage_token_files").all() as Record<string, unknown>[]) {
      let saved: Record<string, unknown> | null = null;
      try { saved = jsonObject(JSON.parse(row.state as string)); } catch { /* 처음부터 다시 읽어도 센 응답은 id 로 걸러진다. */ }
      states.set(fileKey(row.provider as CliProvider, row.session_id as string, row.name as string), {
        offset: saved ? row.read_offset as number : 0, size: saved ? row.size as number : -1, mtime: row.mtime_ms as number, anchor: row.anchor as string,
        recent: Array.isArray(saved?.recent) ? saved.recent as Recent[] : [], codex: (jsonObject(saved?.codex) as unknown as CodexTokenState | null) ?? null,
      });
    }
    this.states = states;
  }

  /** 세기 시작하는 날. */
  private floor(): string {
    const keep = dayBefore(this.options.now(), TOKEN_KEEP_DAYS - 1), from = this.state!.from;
    return from > keep ? from : keep;
  }

  // ---- 바뀐 파일 찾기 ----
  private look(): void {
    this.unseen = false;
    const claude = new Map<string, TokenSession>(), codex = new Map<string, TokenSession>();
    // 기다리던 사이에 프로젝트를 지웠으면 그 세션의 것은 읽지 않는다(지운 프로젝트에는 적을 수 없어 나머지까지 막힌다).
    const wanted = new Map(this.sessions.map(session => [`${session.provider} ${session.sessionId}`, session]));
    for (const item of [...this.queue.values()]) {
      const session = wanted.get(`${item.session.provider} ${item.session.sessionId}`);
      if (session) item.session = session; else this.queue.delete(item.key);
    }
    const floorMs = new Date(`${this.floor()}T00:00:00`).getTime();
    for (const session of this.sessions) {
      if (!CONTEXT_SESSION_RE.test(session.sessionId)) continue;
      if (session.provider === "claude") claude.set(session.sessionId, session);
      else if (session.provider === "codex") codex.set(session.sessionId, session);
      else if (this.options.geminiHome) {
        const path = geminiTranscriptPath(this.options.geminiHome, session.sessionId);
        if (path) this.consider(session, "", geminiTranscriptRoot(this.options.geminiHome), path, floorMs);
      }
    }
    if (this.options.claudeHome && claude.size) this.lookClaude(join(this.options.claudeHome, "projects"), claude, floorMs);
    if (this.options.codexHome && codex.size) this.lookCodex(join(this.options.codexHome, "sessions"), codex, floorMs);
    this.order = [];
  }

  /** 달라진 파일이면 읽을 목록에 넣는다. 파일이 없으면 null. */
  private consider(session: TokenSession, name: string, root: string, path: string, floorMs: number): Stats | null {
    let stat: Stats;
    try { stat = lstatSync(path); } catch { return null; }
    if (!stat.isFile() || stat.mtimeMs < floorMs) return stat;
    const key = fileKey(session.provider, session.sessionId, name), known = this.states!.get(key);
    if (!known || known.size !== stat.size || known.mtime !== stat.mtimeMs) this.queue.set(key, { key, session, name, root, path, mtime: stat.mtimeMs });
    return stat;
  }

  private lookClaude(root: string, sessions: Map<string, TokenSession>, floorMs: number): void {
    const now = this.options.now(), until = performance.now() + LOOK_MS;
    let missing = false;
    for (const [id, session] of sessions) {
      let files = this.claude.get(id);
      if (!files) {
        files = { main: null, dirs: [], changedAt: 0, fullAt: -Infinity, folders: new Map(), files: new Map() };
        this.claude.set(id, files);
        this.nextLocate = -Infinity;
        missing = true;
      }
      // 작업 폴더를 옮기면(cwd 가 바뀌면) 기록도 새 자리로 간다. 파일이 사라졌으면 다시 찾는다.
      if (files.main) { try { lstatSync(files.main); } catch { files.main = null; files.folders.clear(); this.nextLocate = -Infinity; missing = true; } }
      if (!files.main && session.cwd) {
        const path = join(root, session.cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
        try { if (lstatSync(path).isFile()) { files.main = path; files.dirs = [path.slice(0, -6)]; files.fullAt = -Infinity; } } catch { /* 다른 폴더에 있거나 아직 없다. */ }
      }
      missing ||= !files.main;
    }
    if (missing && now >= this.nextLocate) {
      this.nextLocate = now + LOCATE_EVERY_MS;
      this.locate(root, sessions);
    }
    for (const [id, session] of sessions) {
      const files = this.claude.get(id)!;
      if (files.main) files.changedAt = Math.max(files.changedAt, this.consider(session, "", root, files.main, floorMs)?.mtimeMs ?? 0);
      const full = now - files.fullAt >= FULL_EVERY_MS;
      if (!full && now - files.changedAt > WARM_MS) continue;
      if (full && performance.now() > until) { this.unseen = true; continue; }
      // 세션마다 때를 흩어 한꺼번에 다 보지 않게 한다.
      if (full) files.fullAt = files.fullAt === -Infinity ? now - idHash(id) % FULL_EVERY_MS : now;
      const seen = new Set<string>();
      for (const dir of files.dirs) this.visit(session, files, root, dir, join(dir, "subagents"), 0, full, now, floorMs, seen);
    }
  }

  private locate(root: string, sessions: Map<string, TokenSession>): void {
    let projects: string[];
    try { projects = readdirSync(root); } catch { return; }
    const found = new Map<string, { mains: string[]; dirs: string[] }>();
    for (const project of projects) {
      let names: string[];
      try { names = readdirSync(join(root, project)); } catch { continue; }
      for (const name of names) {
        const main = name.endsWith(".jsonl"), id = main ? name.slice(0, -6) : name;
        if (!sessions.has(id)) continue;
        const hit = found.get(id) ?? { mains: [], dirs: [] };
        (main ? hit.mains : hit.dirs).push(join(root, project, name));
        found.set(id, hit);
      }
    }
    for (const [id, hit] of found) {
      const files = this.claude.get(id)!;
      // 같은 세션의 파일이 둘이면(옮기는 도중) 나중에 쓴 쪽.
      if (!files.main) files.main = hit.mains.map(path => { try { return { path, at: lstatSync(path).mtimeMs }; } catch { return { path, at: 0 }; } }).sort((a, b) => b.at - a.at)[0]?.path ?? null;
      const own = files.main?.slice(0, -6), before = files.dirs.join("\n");
      files.dirs = hit.dirs.sort((a, b) => Number(b === own) - Number(a === own));
      if (own && !files.dirs.includes(own)) files.dirs.unshift(own);
      // 자리가 그대로인 세션까지 처음부터 다시 보면 파일 수천 개를 5분마다 훑게 된다.
      if (files.dirs.join("\n") !== before) files.fullAt = -Infinity;
    }
  }

  private visit(session: TokenSession, files: ClaudeFiles, root: string, base: string, dir: string, depth: number, full: boolean, now: number, floorMs: number, seen: Set<string>): void {
    let folder = files.folders.get(dir);
    try {
      const stat = lstatSync(dir);
      if (!stat.isDirectory()) return;
      if (!folder || folder.mtime !== stat.mtimeMs) {
        folder = { mtime: stat.mtimeMs, dirs: [], files: [] };
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) folder.dirs.push(join(dir, entry.name));
          // journal.jsonl 은 워크플로의 진행 기록이다(대화가 아니다).
          else if (entry.isFile() && entry.name.endsWith(".jsonl") && entry.name !== "journal.jsonl") folder.files.push(join(dir, entry.name));
        }
        files.folders.set(dir, folder);
      }
    } catch { files.folders.delete(dir); return; }
    for (const path of folder.files) {
      const name = path.slice(base.length + 1);
      if (seen.has(name)) continue;
      seen.add(name);
      const last = files.files.get(path);
      if (!full && last !== undefined && now - last > FILE_WARM_MS) continue;
      const stat = this.consider(session, name, root, path, floorMs);
      if (!stat) continue;
      files.files.set(path, stat.mtimeMs);
      if (stat.mtimeMs > files.changedAt) files.changedAt = stat.mtimeMs;
    }
    if (depth < 3) for (const path of folder.dirs) this.visit(session, files, root, base, path, depth + 1, full, now, floorMs, seen);
  }

  private lookCodex(root: string, sessions: Map<string, TokenSession>, floorMs: number): void {
    const now = this.options.now(), known = [...sessions.keys()].sort().join();
    if (now >= this.nextCodexScan || known !== this.codexKnown) {
      this.nextCodexScan = now + CODEX_SCAN_EVERY_MS;
      this.codexKnown = known;
      try {
        for (const path of new Bun.Glob("**/rollout-*.jsonl").scanSync({ cwd: root, absolute: true, onlyFiles: true, followSymlinks: false })) {
          if (this.codexFiles.has(path)) continue;
          try { if (lstatSync(path).mtimeMs < floorMs) continue; } catch { continue; }
          const head = codexHead(firstLine(path));
          if (head) this.codexFiles.set(path, { id: head.id, parent: head.parent });
        }
      } catch { /* 폴더가 없다(Codex 를 쓰지 않는다). */ }
    }
    if (!this.codexFiles.size) return;
    const parents = new Map([...this.codexFiles.values()].map(file => [file.id, file.parent]));
    for (const [path, file] of this.codexFiles) {
      let id: string | null = file.id;
      for (let hop = 0; hop < 5 && id && !sessions.has(id); hop++) id = parents.get(id) ?? null;
      const session = id ? sessions.get(id) : undefined;
      if (session && !this.consider(session, basename(path), root, path, floorMs)) this.codexFiles.delete(path);
    }
  }

  // ---- 읽기 ----
  private schedule(): void {
    if (this.stopped || this.timer) return;
    if (!this.queue.size && !this.unseen) { this.finish(); return; }
    this.timer = setTimeout(() => {
      this.timer = null;
      const work = () => { try { if (this.unseen) this.look(); this.slice(); this.schedule(); } catch (error) { this.options.onError?.(error); } };
      if (this.options.wrap) this.options.wrap(work); else work();
    }, REST_MS);
    this.timer.unref?.();
  }

  /** 지난 기록을 다 셌다. 다음부터는 늘어난 것만 읽는다. */
  private finish(): void {
    this.buffer = null;
    if (this.queue.size || !this.state || this.state.done) return;
    const done = { ...this.state, done: true };
    saveTokenState(this.options.db, done);
    this.state = done;
  }

  /** 몇 ms 만 읽는다. 한 조각의 숫자·센 id·읽은 자리는 한 거래로 남긴다: 도중에 꺼져도 어긋나지 않는다. */
  private slice(): void {
    if (!this.queue.size) return;
    // 최근 것부터: 지난 기록을 세는 동안에도 오늘·어제의 값이 먼저 찬다.
    if (!this.order.length) this.order = [...this.queue.values()].sort((a, b) => a.mtime - b.mtime);
    const items = this.order;
    const changed = new Map<string, FileState>(), finished: string[] = [];
    this.options.db.transaction(() => {
      const until = performance.now() + SLICE_MS, days = new Map<string, { day: string; session: TokenSession; tokens: UsageTokens; at: number }>();
      const add = (session: TokenSession, day: string, tokens: UsageTokens, sign: 1 | -1, at: number) => {
        const key = `${day}\n${session.member.id}\n${session.provider}`;
        const row = days.get(key) ?? { day, session, tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, at };
        row.tokens.input += sign * tokens.input; row.tokens.cacheWrite += sign * tokens.cacheWrite; row.tokens.cacheRead += sign * tokens.cacheRead; row.tokens.output += sign * tokens.output;
        row.at = Math.max(row.at, at);
        days.set(key, row);
      };
      for (let at = items.length - 1; at >= 0; at--) {
        const item = items[at]!;
        let more = true;
        while (more && performance.now() < until) {
          const before = changed.get(item.key) ?? this.states!.get(item.key) ?? null;
          const after = this.read(item, before, add);
          if (!after) { finished.push(item.key); break; }
          changed.set(item.key, after);
          more = after.size < 0;
          if (!more) finished.push(item.key);
        }
        if (performance.now() >= until) break;
      }
      for (const row of days.values()) if (Object.values(row.tokens).some(n => n !== 0)) addTokens(this.options.db, row.day, row.session.provider, row.session.member, row.tokens, Math.min(row.at, this.options.now()));
      const save = this.options.db.query(`INSERT INTO usage_token_files (provider, session_id, name, read_offset, size, mtime_ms, anchor, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider, session_id, name) DO UPDATE SET read_offset = excluded.read_offset, size = excluded.size, mtime_ms = excluded.mtime_ms, anchor = excluded.anchor, state = excluded.state`);
      for (const [key, state] of changed) {
        const [provider, sessionId, name] = key.split("\n") as [string, string, string];
        save.run(provider, sessionId, name, state.offset, state.size, state.mtime, state.anchor, JSON.stringify({ recent: state.recent, ...(state.codex ? { codex: state.codex } : {}) }));
      }
    })();
    for (const [key, state] of changed) this.states!.set(key, state);
    for (const key of finished) this.queue.delete(key);
    // 읽는 차례대로 끝나므로 끝난 것은 늘 배열의 뒤쪽이다.
    items.length -= finished.length;
  }

  /** 파일 하나를 한 덩이만큼 이어 읽는다. 끝까지 읽었으면 size 가 그때의 크기, 더 남았으면 -1. 열지 못하면 null. */
  private read(item: Pending, before: FileState | null, add: (session: TokenSession, day: string, tokens: UsageTokens, sign: 1 | -1, at: number) => void): FileState | null {
    const target = providerLogPath(item.root, item.path);
    if (!target) return null;
    let fd: number;
    try { fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return null;
      const state: FileState = before ? { ...before, recent: [...before.recent], codex: before.codex ? { ...before.codex } : null }
        : { offset: 0, size: -1, mtime: 0, anchor: "", recent: [], codex: null };
      let inLine = false;
      if (state.offset > 0) {
        const tail = anchorOf(fd, state.offset);
        // 파일이 새로 써졌거나 줄었다: 처음부터 다시 읽는다. 센 응답은 id 로 걸러진다.
        if (stat.size < state.offset || !tail || tail.hash !== state.anchor) { state.offset = 0; state.codex = null; }
        else inLine = tail.last !== 10;
      }
      const length = Math.min(CHUNK_BYTES, stat.size - state.offset);
      if (length === CHUNK_BYTES) this.buffer ??= Buffer.allocUnsafeSlow(CHUNK_BYTES);
      const bytes = length === CHUNK_BYTES ? this.buffer! : Buffer.allocUnsafe(length);
      const got = length > 0 ? readSync(fd, bytes, 0, length, state.offset) : 0;
      this.stats.bytes += got;
      this.stats.files++;
      const chunk = bytes.subarray(0, got), last = chunk.lastIndexOf(10);
      if (last >= 0) {
        // 한 덩이보다 긴 줄(첨부가 든 줄)의 나머지는 건너뛴다. 응답 줄은 그렇게 길지 않다.
        this.lines(item, state, chunk.subarray(inLine ? chunk.indexOf(10) + 1 : 0, last + 1), add);
        state.offset += last + 1;
      } else if (got === CHUNK_BYTES) state.offset += got;
      const end = got < CHUNK_BYTES || state.offset >= stat.size;
      state.anchor = anchorOf(fd, state.offset)?.hash ?? "";
      state.size = end ? stat.size : -1;
      state.mtime = stat.mtimeMs;
      return state;
    } catch (error) {
      // 읽지 못하는 파일 하나가 나머지를 막지 않게 한다. DB 오류는 위로 올려 이 조각을 통째로 되돌린다.
      if (/^E[A-Z]+$/.test(String((error as { code?: unknown }).code))) return null;
      throw error;
    } finally { closeSync(fd); }
  }

  private lines(item: Pending, state: FileState, chunk: Buffer, add: (session: TokenSession, day: string, tokens: UsageTokens, sign: 1 | -1, at: number) => void): void {
    const { session } = item, provider = session.provider, floor = this.floor();
    if (provider === "codex" && !state.codex) {
      const end = state.offset === 0 ? chunk.indexOf(10) : -1;
      state.codex = { prev: null, copyUntil: codexHead(parseLine(chunk, 0, end))?.copyUntil ?? 0 };
    }
    const needle = NEEDLES[provider];
    for (let at = 0; ;) {
      const hit = chunk.indexOf(needle, at);
      if (hit < 0) return;
      const from = hit === 0 ? 0 : chunk.lastIndexOf(10, hit - 1) + 1;
      let to = chunk.indexOf(10, hit);
      if (to < 0) to = chunk.length;
      at = to + 1;
      this.stats.lines++;
      const value = parseLine(chunk, from, to);
      const entry = provider === "claude" ? parseClaudeTokens(value) : provider === "codex" ? parseCodexTokens(value, state.codex!, item.name) : parseGeminiTokens(value, session.sessionId);
      if (!entry || entry.at < session.since) continue;
      const day = localDay(entry.at), id = idHash(entry.key), t = entry.tokens;
      const known = state.recent.findIndex(row => row[0] === id);
      if (known >= 0) {
        const [, oldDay, input, cacheWrite, cacheRead, output] = state.recent[known]!;
        if (t.output < output || (day === oldDay && t.output === output && t.input === input && t.cacheWrite === cacheWrite && t.cacheRead === cacheRead)) continue;
        add(session, oldDay, { input, cacheWrite, cacheRead, output }, -1, entry.at);
        add(session, day, t, 1, entry.at);
        state.recent[known] = [id, day, t.input, t.cacheWrite, t.cacheRead, t.output];
        continue;
      }
      if (day < floor) continue;
      if (!this.options.db.query("INSERT OR IGNORE INTO usage_token_ids (id, day) VALUES (?, ?)").run(id, dayNumber(day)).changes) continue;
      this.stats.responses++;
      add(session, day, t, 1, entry.at);
      if (provider === "claude") {
        state.recent.push([id, day, t.input, t.cacheWrite, t.cacheRead, t.output]);
        if (state.recent.length > RECENT) state.recent.shift();
      }
    }
  }

  /** 보존 기한이 지난 숫자, 더 쓰지 않는 id 와 읽은 자리를 지운다. id 와 자리는 하루에 한 번이면 된다. */
  prune(cutoffDay: string): void {
    const db = this.options.db;
    if (!this.states || !tokenTablesReady(db)) return;
    db.query("DELETE FROM usage_tokens WHERE day < ?").run(cutoffDay);
    const today = localDay(this.options.now());
    if (this.prunedOn === today) return;
    this.prunedOn = today;
    const floor = this.floor(), floorMs = new Date(`${floor}T00:00:00`).getTime();
    db.transaction(() => {
      db.query("DELETE FROM usage_token_ids WHERE day < ?").run(dayNumber(floor));
      db.query("DELETE FROM usage_token_files WHERE mtime_ms < ?").run(floorMs);
    })();
    for (const [key, state] of this.states) if (state.mtime < floorMs) this.states.delete(key);
  }
}

const NEEDLES: Record<CliProvider, Buffer> = { claude: Buffer.from('"usage":{'), codex: Buffer.from('"token_count"'), gemini: Buffer.from('"output_tokens"') };

function parseLine(chunk: Buffer, from: number, to: number): unknown {
  if (to <= from) return null;
  try { return JSON.parse(chunk.toString("utf8", from, to)); } catch { return null; }
}
/** 읽은 자리 바로 앞 몇 바이트의 해시: 파일이 그 자리까지 그대로인지 본다. */
function anchorOf(fd: number, offset: number): { hash: string; last: number } | null {
  if (offset <= 0) return null;
  const bytes = Buffer.allocUnsafe(Math.min(offset, ANCHOR_BYTES));
  if (readSync(fd, bytes, 0, bytes.length, offset - bytes.length) !== bytes.length) return null;
  return { hash: Bun.hash.xxHash64(bytes).toString(36), last: bytes[bytes.length - 1]! };
}
/** 기록의 첫 줄(256KiB 까지). */
function firstLine(path: string): unknown {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const bytes = Buffer.allocUnsafe(256 * 1024), got = readSync(fd, bytes, 0, bytes.length, 0);
    return parseLine(bytes, 0, bytes.subarray(0, got).indexOf(10));
  } catch { return null; }
  finally { closeSync(fd); }
}
