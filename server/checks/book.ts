// 0.3.5 자동 검사의 장부(.pumasi/checks-035/SPEC-0.3.5.md 3절·4-4·4-6): 대표가 시킨 일의 항목, 맡은 직원과 그 답, 지킬 글, 검사 기록과 횟수.
// - 표는 db.ts CHECKS_SCHEMA(판 번호를 올리지 않는 보조 표)다. 이 표들에 쓰는 길은 이 파일의 ChecksBook 하나다.
// - SecretaryBook 과 같은 방식으로 Store 의 DB 를 쓴다. 쓰기는 부르는 쪽의 Store 거래 안에서 해도 되고 밖에서 해도 된다(스스로 한 거래로 묶는다).
//   다만 돌려보냄(noteReturned)은 거래 밖에서만 부른다: 되돌려지는 거래 안에 적으면 횟수가 사라진다.
// - 이 파일은 store.ts 의 값을 가져오지 않는다(Store 가 이 파일을 가져오므로 순환하지 않게 타입만 쓴다). 그래서 거절은 코드로 돌려주고, 오류 글은 부르는 쪽이 만든다.
// - 대표 글은 베끼지 않는다. 글 번호와 자리(UTF-16)만 적고 읽을 때 원문에서 자른다. 글을 조각으로 나누고 인용의 자리를 찾는 일은 server/checks/pieces.ts 가 하고 여기서는 자리를 받는다.
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { CHECK_MODES, DEFAULT_CHECKS, type CheckMode, type CheckSettings, type Decision, type RequestItem, type RequestItemsResult } from "../../shared/types.ts";
import { newId, nowIso } from "../db.ts";
import { decisionIdOf, ownerNote } from "../decision-items.ts";
import { carryMarks, endItemHolds } from "../request-holds.ts";
import { clipLine, secretaryBook } from "../secretary-book.ts";
import type { Store } from "../store.ts";
import { hasAsk, mostlyCovers, nearlySame, type Range, sameTask } from "./pieces.ts";

/** 한 턴에 직원 완료를 돌려보내는 횟수. 그다음은 받는다. */
export const RETURNS_PER_RUN = 2;
/** 항목·지킬 글 하나 때문에 돌려보내는 횟수(통틀어). 넘으면 돌려보내지 않는다. */
export const RETURNS_TOTAL = 4;
/** 새 도구 모양(post 의 results·owner_words, team_* 의 items)을 받아 간 세션. */
export const CHECK_TOOL_SHAPE = "checks1";
/** 시킨 말이 아닌 부분을 PM 이 적으며 새로 만든 항목의 이름(앱 이름도 '넘어간 말'이다). */
export const SKIPPED_NAME = "넘어간 말";
/** 0.5.1: 덧붙임을 취소해 내린, 비서가 나눈 일의 까닭. 대표가 다시 시키면 새로 연다. */
const AMENDMENT_CANCELLED = "덧붙인 일을 취소함";
/** 앱과 도구에 보이는 대표 말의 길이 한도. */
const QUOTE_MAX = 500;

export type ItemSourceKind = "message" | "decision_note";
/** 다른 곳을 푸는 근거: 대표가 쓴 말, 또는 '이 선택지면 이 글로 바꾼다'고 적어 두고 물은 결재에서 대표가 고른 답(decision_choice, 0.4.0). */
export type WaiverSourceKind = ItemSourceKind | "decision_choice";
export type ItemAnswer = "done" | "answered" | "not_done" | "not_ask";
export type ItemState = "open" | ItemAnswer | "replaced";
/** secretary(0.5.1)는 답이 아니라, 비서가 요청을 넘기며 나눈 일이라는 표시다(열린 항목에만 있다. isDraft). */
export type ItemVia = "worker" | "pm" | "server" | "secretary";

export interface CheckItem {
  id: string;
  projectId: string;
  /** 요청에 못 이은 결재 메모는 null. */
  requestId: string | null;
  n: number;
  sourceKind: ItemSourceKind;
  sourceId: string;
  /** 원문 자리. 첨부 항목은 null. */
  range: Range | null;
  sourceHash: string;
  attachmentId: string | null;
  /** PM 이 붙인 이름. 아직 나누지 않은 통째 항목은 null. */
  text: string | null;
  /** 아직 나누지 않은 통째 항목인가. */
  whole: boolean;
  state: ItemState;
  note: string | null;
  ref: string | null;
  by: string | null;
  via: ItemVia | null;
  at: string | null;
  waitFor: string | null;
  waitUntil: string | null;
  returns: number;
  createdAt: string;
  updatedAt: string;
}

/** 항목 하나를 맡은 직원과 그 답(지시마다 하나). state 가 null 이면 아직. */
export interface ItemLink {
  itemId: string;
  deliveryId: string;
  memberId: string;
  /** 화면 이름. 닫힌 직원은 그 직원의 보고 글에 남은 이름, 그것도 없으면 null. */
  memberName: string | null;
  /** 닫은(지운) 직원인가. */
  closed: boolean;
  state: ItemAnswer | null;
  note: string | null;
  ref: string | null;
  reportMessageId: string | null;
  answeredAt: string | null;
  createdAt: string;
}

export interface ItemAnswerInput { itemId: string; state: ItemAnswer; note?: string | null; ref?: string | null }

export interface KeepText {
  id: string;
  projectId: string;
  sourceKind: ItemSourceKind;
  sourceId: string;
  sourceHash: string;
  /** full 전문 · swap 바꾸기('A -> B' 한 줄). */
  kind: "full" | "swap";
  range: Range;
  contextFileId: string | null;
  /** 'server' 또는 PM 의 직원 id. */
  addedBy: string;
  on: boolean;
  offReason: string | null;
  passedAt: string | null;
  returns: number;
  createdAt: string;
}

export interface KeepWaiver {
  keepId: string;
  piece: Range;
  nowHash: string;
  sourceKind: WaiverSourceKind;
  sourceId: string;
  quote: Range;
  memberId: string;
  createdAt: string;
}

/** 지킬 글 가운데 대표 말로 뺀 자리. */
export interface KeepCut { range: Range; sourceId: string; quote: Range; addedBy: string; createdAt: string }

export type CheckPlace = "post" | "owner_notify" | "ask" | "file";
/** 견줄 때가 아니라 넘어간 까닭(check_runs 의 code): 맡은 글 항목이 일부만 끝남, 물음에 답만 함. */
export const PASSED_OVER: readonly unknown[] = ["partial", "answer_only"];
export type CheckResult = "pass" | "returned" | "sent_marked" | "shown" | "not_compared" | "broken";
export interface CheckRunInput {
  projectId: string;
  mode: Exclude<CheckMode, "off">;
  place: CheckPlace;
  memberId?: string | null;
  runId?: string | null;
  requestId?: string | null;
  fileId?: string | null;
  keepId?: string | null;
  result: CheckResult;
  /** 오류 코드 또는 못 견준 까닭. */
  code?: string | null;
  attemptHash?: string | null;
  /** 숫자·id·자리·지문만. 글은 적히지 않는다(safeDetail). */
  detail?: Record<string, unknown>;
}
export interface CheckRun extends Required<Omit<CheckRunInput, "detail">> { id: string; at: string; detail: Record<string, unknown> }

/** 요청 하나에서 대표에게 보일 수(PM 이 이름 붙인 항목 + 첨부 항목 + 못 했다고 한 통째 항목). 이름은 모두 싣는다. 몇 개까지 보일지는 부르는 쪽이 정한다. */
export interface ItemOverview {
  counts: { total: number; done: number; notDone: number; open: number };
  openNames: string[];
  notDone: { text: string; note: string }[];
  /** 보일 까닭이 있는가: 항목이 둘 이상이거나 못 한 것이 있다. */
  shown: boolean;
}

/** 요청의 대표 말 하나(글이나 결재 메모)와 그 말에서 이미 항목이 된 자리. */
export interface ItemSource {
  sourceKind: ItemSourceKind;
  sourceId: string;
  /** 원문. 지워졌거나 그 뒤 바뀌었으면 null. */
  body: string | null;
  /** 아직 나누지 않은 통째 항목(나눴으면 null). */
  whole: CheckItem | null;
  /** 이름 붙였거나 시킨 말이 아니라고 적은 자리. 덮이지 않은 말은 원문에서 이 자리를 빼고 찾는다. */
  covered: Range[];
  /** 0.5.1: 비서가 나눴다가 물러난 일의 자리(drafted). */
  drafted: Range[];
}

type Row = Record<string, any>;

export const textHash = (text: string): string => createHash("sha256").update(text).digest("hex");

/** 같은 보고의 되풀이인지 보는 지문. 칸 차례가 달라도 같다. */
export function attemptHash(parts: Record<string, unknown>): string {
  const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, stable(v)])) : value;
  return textHash(JSON.stringify(stable(parts)));
}

const isMode = (value: unknown): value is CheckMode => (CHECK_MODES as readonly unknown[]).includes(value);

/** 저장된 스위치 값. 없는 칸과 모르는 값은 기본(watch)이다. */
export function normalizeChecks(raw: unknown): CheckSettings {
  const saved = raw && typeof raw === "object" ? raw as Partial<CheckSettings> : {};
  return { items: isMode(saved.items) ? saved.items : DEFAULT_CHECKS.items, text: isMode(saved.text) ? saved.text : DEFAULT_CHECKS.text };
}

/** 원문에서 앞뒤 빈칸을 뺀 자리. 글이 없으면 null. */
function trimRange(body: string, range: Range): Range | null {
  let { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > body.length) return null;
  while (start < end && /\s/.test(body[start]!)) start++;
  while (end > start && /\s/.test(body[end - 1]!)) end--;
  return start < end ? { start, end } : null;
}

const CODE_LIKE = /^[A-Za-z0-9_.:#+-]{1,100}$/;
/** 검사 기록의 세부: 숫자·참거짓과 id·코드·지문처럼 생긴 글자만 남긴다. 그 밖의 글(대표 말·보고 글)은 '글'로 바꿔 새 표에 원문이 남지 않게 한다. */
function safeDetail(value: unknown): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return CODE_LIKE.test(value) ? value : "글";
  if (Array.isArray(value)) return value.map(safeDetail);
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k, v]) => CODE_LIKE.test(k) && v !== undefined).map(([k, v]) => [k, safeDetail(v)]));
  return null;
}

/**
 * 지금 세는 답: 직원마다 마지막에 맡은 지시의 것 하나(새 지시의 답이 같은 직원의 앞 답을 덮는다). 닫힌 직원의 빈 답은 기다리지 않는다.
 * 다만 답이 있은 뒤 다시 맡긴 일을 그 직원이 답 없이 닫혔으면, 다시 맡기기 전의 답은 그 일의 답이 아니므로 세지 않는다(항목은 열린 채 남는다).
 * '못 함' 뒤에 새로 맡긴 지시가 '했음'이면(다른 직원이어도) 그 '못 함'은 다시 맡겨 끝낸 것이라 세지 않는다. 처음부터 나눠 맡은 직원의 '못 함'은 남는다.
 */
function currentLinks(links: readonly ItemLink[]): ItemLink[] {
  const last = new Map<string, ItemLink>();
  for (const link of links) last.set(link.memberId, link);
  const left = [...last.values()].filter(l => !l.state && l.closed);
  const now = [...last.values()].filter(l => !left.includes(l) && !(l.state && left.some(b => (l.answeredAt ?? "") <= b.createdAt)));
  return now.filter(l => !(l.state === "not_done" && now.some(o => o.state === "done" && o.createdAt > (l.answeredAt ?? ""))));
}

export interface SettledState { state: Exclude<ItemState, "replaced">; note: string | null; ref: string | null; by: string | null }

/** 맡은 직원들의 답을 합친다(4-4). links 는 맡긴 차례, asked 는 그 대표 말에 시키는 말투가 있는가. */
export function mergeAnswers(links: readonly ItemLink[], asked: boolean): SettledState {
  const now = currentLinks(links);
  const answered = now.filter(l => l.state).sort((a, b) => (a.answeredAt ?? "") < (b.answeredAt ?? "") ? -1 : (a.answeredAt ?? "") > (b.answeredAt ?? "") ? 1 : 0);
  if (!answered.length || answered.length < now.length) return { state: "open", note: null, ref: null, by: null };
  const refused = answered.filter(l => l.state === "not_done");
  if (refused.length) {
    // 여럿이 맡았으면 누가 못 했는지 이름을 함께 적는다.
    const line = (l: ItemLink) => now.length > 1 && l.memberName ? `${l.memberName}: ${l.note ?? ""}` : l.note ?? "";
    return { state: "not_done", note: refused.map(line).filter(Boolean).join(" / ") || null, ref: refused.at(-1)!.ref, by: refused.at(-1)!.memberId };
  }
  const pick = (state: ItemAnswer) => answered.filter(l => l.state === state).at(-1);
  const best = pick("done") ?? pick("answered") ?? pick("not_ask")!;
  // 직원은 시킨 말이 아니라는데 대표 말에 시키는 말투가 있다: 닫지 않고 PM 에게 되보인다(까닭은 남긴다).
  return { state: best.state === "not_ask" && asked ? "open" : best.state!, note: best.note, ref: best.ref, by: best.memberId };
}

function toItem(r: Row): CheckItem {
  return {
    id: r.id, projectId: r.project_id, requestId: r.request_id ?? null, n: r.n, sourceKind: r.source_kind, sourceId: r.source_id,
    range: r.start_at === null ? null : { start: r.start_at, end: r.end_at }, sourceHash: r.source_hash, attachmentId: r.attachment_id ?? null, text: r.text ?? null,
    whole: r.text === null && r.attachment_id === null, state: r.state, note: r.state_note ?? null, ref: r.state_ref ?? null, by: r.state_by ?? null, via: r.state_via ?? null,
    at: r.state_at ?? null, waitFor: r.wait_for ?? null, waitUntil: r.wait_until ?? null, returns: r.returns, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function toKeep(r: Row): KeepText {
  return { id: r.id, projectId: r.project_id, sourceKind: r.source_kind, sourceId: r.source_id, sourceHash: r.source_hash, kind: r.kind, range: { start: r.start_at, end: r.end_at },
    contextFileId: r.context_file_id ?? null, addedBy: r.added_by, on: r.state === "on", offReason: r.off_reason ?? null, passedAt: r.passed_at ?? null, returns: r.returns, createdAt: r.created_at };
}

function toRun(r: Row): CheckRun {
  return { id: r.id, projectId: r.project_id, at: r.at, mode: r.mode, place: r.place, memberId: r.member_id, runId: r.run_id, requestId: r.request_id, fileId: r.file_id, keepId: r.keep_id, result: r.result, code: r.code,
    attemptHash: r.attempt_hash, detail: json(r.detail_json) };
}
function json(raw: string | null): Record<string, unknown> {
  try { return JSON.parse(raw ?? "{}") as Record<string, unknown>; } catch { return {}; }
}

/** 견준 결과 여럿에서 다른 곳의 수(check_runs 의 detail.diffs). */
export const countDiffs = (runs: readonly CheckRun[]): number => runs.reduce((sum, r) => sum + (Number(r.detail.diffs) || 0), 0);

const REQUEST_CANCELLED = "요청을 취소함";
/** 대표가 취소해 답 없이 닫힌 항목인가(시킨 말이 아니라고 한 것과 가른다). */
export const isCancelled = (item: Pick<CheckItem, "state" | "via" | "note">): boolean => item.state === "not_ask" && item.via === "server" && item.note === REQUEST_CANCELLED;

const TABLES = ["request_items", "request_item_links", "keep_texts", "keep_waivers", "check_runs", "agent_tool_shapes", "owner_requests", "owner_request_links"];

/** 0.4.0 이 더한 표와 칸(server/db-v34.ts). 만들지 못했으면 그 기능만 없는 것으로 본다: 검사는 0.3.5 처럼 그대로 돈다. */
const EXTRAS = { names: ["request_item_links", "text"], cuts: ["keep_cuts", null], links: ["keep_links", null], pieces: ["decision_pieces", null] } as const;

export class ChecksBook {
  private ready = false;
  private readonly extras = new Set<keyof typeof EXTRAS>();
  constructor(private readonly db: Database) {}

  /** 표가 모두 있는가. 하나라도 만들지 못했으면 검사는 off 로 돈다. */
  available(): boolean {
    if (this.ready) return true;
    this.ready = Number(this.row(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN (${TABLES.map(() => "?").join(",")})`, ...TABLES)?.n) === TABLES.length;
    return this.ready;
  }

  private has(extra: keyof typeof EXTRAS): boolean {
    if (this.extras.has(extra)) return true;
    const [table, column] = EXTRAS[extra];
    const found = this.available() && !!(column ? this.row("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", table, column) : this.row("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", table));
    if (found) this.extras.add(extra);
    return found;
  }

  /** 지금 도는 스위치. 표가 없으면 둘 다 off, items 가 off 면 text 도 off 다. 비서 모드인지는 보지 않는다(projectChecks). */
  modes(): CheckSettings {
    if (!this.available()) return { items: "off", text: "off" };
    let raw: unknown = null;
    try { raw = JSON.parse(this.row("SELECT value FROM settings WHERE key = 'checks'")?.value ?? "null"); } catch { /* 읽지 못하는 값은 기본값으로 본다 */ }
    const saved = normalizeChecks(raw);
    return saved.items === "off" ? { items: "off", text: "off" } : saved;
  }

  private row(sql: string, ...params: unknown[]): Row | null {
    return (this.db.query(sql).get(...(params as never[])) as Row | null) ?? null;
  }
  private rows(sql: string, ...params: unknown[]): Row[] {
    return this.db.query(sql).all(...(params as never[])) as Row[];
  }
  private run(sql: string, ...params: unknown[]): number {
    return this.db.query(sql).run(...(params as never[])).changes;
  }
  private tx<T>(write: () => T): T {
    return this.db.transaction(write)();
  }

  /** 요청판을 갱신한다. 0.5.1: watch 도 앱에 일마다의 상태(OwnerRequest.tasks)를 싣므로 함께 갱신한다. */
  private touch(requestIds: Iterable<string | null>, at: string): void {
    const ids = new Set([...requestIds].filter((id): id is string => !!id));
    if (!ids.size || this.modes().items === "off") return;
    for (const id of ids) secretaryBook({ db: this.db }).touch(id, at);
  }

  // ---- 원문 ----
  /** 대표 글이나 결재 메모의 원문. 없으면 null. */
  sourceText(kind: ItemSourceKind, id: string): string | null {
    const row = kind === "message" ? this.row("SELECT body AS text FROM messages WHERE id = ?", id) : { text: ownerNote(this.db, id)?.body };
    return row?.text ?? null;
  }

  /** 항목의 대표 말(원문에서 자른다). 첨부 항목이거나 원문이 그 뒤 바뀌었으면 null. */
  quoteOf(item: Pick<CheckItem, "sourceKind" | "sourceId" | "sourceHash" | "range">, max = QUOTE_MAX): string | null {
    if (!item.range) return null;
    const body = this.sourceText(item.sourceKind, item.sourceId);
    if (body === null || textHash(body) !== item.sourceHash) return null;
    const chars = Array.from(body.slice(item.range.start, item.range.end));
    return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
  }

  // ---- 항목 읽기 ----
  /** id 는 '#ri_…' 꼴도 받는다. */
  item(id: string): CheckItem | null {
    if (!this.available()) return null;
    const row = this.row("SELECT * FROM request_items WHERE id = ?", id.replace(/^#/, ""));
    return row ? toItem(row) : null;
  }

  /** 요청의 항목(차례대로). 다시 나눠 내린 것(replaced)은 뺀다. */
  items(requestId: string): CheckItem[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM request_items WHERE request_id = ? AND state <> 'replaced' ORDER BY n", requestId).map(toItem);
  }

  /** 그 대표 말(글이나 결재 메모)에서 나온 항목. replaced 는 뺀다. */
  itemsOfSource(kind: ItemSourceKind, id: string): CheckItem[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM request_items WHERE source_kind = ? AND source_id = ? AND state <> 'replaced' ORDER BY n", kind, id).map(toItem);
  }

  /**
   * 0.5.1: 이 대표 말에서 비서가 나눴다가 PM 이 다시 나누거나 합쳐 물러난 일의 자리. 그 안에 남은 말이 사라지지 않게 본다.
   * 글의 항목을 모두 내리고 새로 연 뒤면 그 앞의 것은 뺀다(새 통째 항목보다 먼저 적은 것).
   */
  drafted(kind: ItemSourceKind, id: string, hash: string): Range[] {
    if (!this.available()) return [];
    return this.rows(`SELECT * FROM request_items i WHERE source_kind = ? AND source_id = ? AND source_hash = ? AND state = 'replaced' AND state_via = 'secretary' AND text IS NOT NULL
      AND rowid > COALESCE((SELECT MAX(w.rowid) FROM request_items w WHERE w.source_kind = i.source_kind AND w.source_id = i.source_id AND w.text IS NULL AND w.attachment_id IS NULL), 0)`,
      kind, id, hash).map(r => toItem(r).range).filter((r): r is Range => !!r);
  }

  /** 요청의 대표 말마다 나누지 않은 통째 항목과 이미 덮인 자리(아직 나누지 않은 말을 찾을 때). 첨부만 있는 글은 뺀다. drafted 는 물러난 비서의 일의 자리다. */
  sources(requestId: string): ItemSource[] {
    const out = new Map<string, ItemSource>();
    for (const item of this.items(requestId)) {
      if (!item.range) continue;
      const key = `${item.sourceKind}:${item.sourceId}`;
      let source = out.get(key);
      if (!source) {
        const body = this.sourceText(item.sourceKind, item.sourceId);
        source = { sourceKind: item.sourceKind, sourceId: item.sourceId, body: body !== null && textHash(body) === item.sourceHash ? body : null, whole: null, covered: [], drafted: this.drafted(item.sourceKind, item.sourceId, item.sourceHash) };
        out.set(key, source);
      }
      if (item.whole) source.whole = item;
      else source.covered.push(item.range);
    }
    return [...out.values()];
  }

  /**
   * 프로젝트의 열린 항목(PM 입력의 [빈 항목] 줄). 끝난 요청의 것과, 기다리는 날(wait_until)이 아직 지나지 않은 것은 뺀다. 요청에 못 이은 결재 메모도 든다.
   * waiting 은 맡았지만 아직 답하지 않은 직원(닫힌 직원은 뺀다)이다. 비었으면 맡은 이가 없다.
   */
  openItems(projectId: string, today = localDate()): { item: CheckItem; waiting: ItemLink[] }[] {
    if (!this.available()) return [];
    return this.rows(`SELECT i.* FROM request_items i LEFT JOIN owner_requests r ON r.id = i.request_id
      WHERE i.project_id = ? AND i.state = 'open' AND (r.id IS NULL OR r.stage NOT IN ('done','dropped')) AND (i.wait_until IS NULL OR i.wait_until < ?)
      ORDER BY i.created_at, i.n, i.rowid`, projectId, today).map(toItem)
      .filter(item => !this.attachedTo(item)).map(item => ({ item, waiting: this.waiting(item.id) }));
  }

  /** 이 항목을 맡고 아직 답하지 않은 직원(닫힌 직원은 뺀다). */
  waiting(itemId: string): ItemLink[] {
    return currentLinks(this.links(itemId)).filter(l => !l.state);
  }

  /** 항목을 맡은 직원과 답(맡긴 차례). */
  links(itemId: string): ItemLink[] {
    if (!this.available()) return [];
    return this.rows(`SELECT l.*, m.id AS live, COALESCE(m.name, (SELECT who FROM messages WHERE id = l.report_message_id)) AS member_name
      FROM request_item_links l LEFT JOIN members m ON m.id = l.member_id WHERE l.item_id = ? ORDER BY l.created_at, l.rowid`, itemId).map(r => ({
      itemId: r.item_id, deliveryId: r.delivery_id, memberId: r.member_id, memberName: r.member_name ?? null, closed: !r.live, state: r.state ?? null,
      note: r.note ?? null, ref: r.ref ?? null, reportMessageId: r.report_message_id ?? null, answeredAt: r.answered_at ?? null, createdAt: r.created_at,
    }));
  }

  /** 이 직원이 맡고 아직 답하지 않은 항목이 있는 지시. 실행 기록이 없는, 직접 띄운 직원의 '지금 일'이다. */
  waitingDeliveries(memberId: string): string[] {
    if (!this.available()) return [];
    return this.rows("SELECT DISTINCT delivery_id FROM request_item_links WHERE member_id = ? AND state IS NULL", memberId).map(r => r.delivery_id as string);
  }

  /**
   * 이 지시들에서 이 직원이 맡은 항목과 이 지시들에 이미 한 답. 다시 나눠 내린(replaced) 항목도 든다(그 id 로 답이 올 수 있다).
   * name 은 이 직원에게 맡길 때 준 이름이다(여러 번 맡았으면 가장 나중 것, 없으면 null). 장부의 이름(item.text)은 그대로다: PM 과 앱의 목록은 그것을 쓴다.
   */
  assigned(deliveryIds: readonly string[], memberId: string): { item: CheckItem; answer: ItemAnswer | null; name: string | null }[] {
    if (!deliveryIds.length || !this.available()) return [];
    const ids = JSON.stringify(deliveryIds), names = new Map(!this.has("names") ? [] : this.rows(`SELECT item_id, text FROM request_item_links
      WHERE member_id = ? AND text IS NOT NULL AND delivery_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`, memberId, ids).map(r => [r.item_id as string, r.text as string]));
    return this.rows(`SELECT i.*, MAX(l.state) AS link_state FROM request_items i JOIN request_item_links l ON l.item_id = i.id
      WHERE l.member_id = ? AND l.delivery_id IN (SELECT value FROM json_each(?)) GROUP BY i.id ORDER BY i.created_at, i.n, i.rowid`, memberId, ids)
      .map(r => ({ item: toItem(r), answer: r.link_state ?? null, name: names.get(r.id) ?? null }));
  }

  /** 이 지시들에서 이 직원이 아직 답하지 않은 항목(완료를 막거나 '답하지 않은 항목'으로 적을 것). PM 이 이미 채운 것은 뺀다. */
  unanswered(deliveryIds: readonly string[], memberId: string): CheckItem[] {
    return this.assigned(deliveryIds, memberId).filter(a => !a.answer && a.item.state === "open").map(a => a.item);
  }

  /** 대표에게 보일 이름. 못 했다고 한 통째 항목은 이름이 없어 대표 말의 앞부분을 쓴다. */
  nameOf(item: CheckItem): string {
    return item.text ?? clipLine(this.quoteOf(item) ?? "", 40);
  }

  /**
   * 글에 딸린 첨부인가: 같은 대표 글에 시킨 말이 있고 PM 이 따로 맡기거나 답하지 않은 그림·파일. 말의 증거로 붙인 화면이 대부분이라 따로 세지 않고 완료도 막지 않는다.
   * 그림만 보낸 글이거나 PM 이 그 그림을 항목으로 맡겼으면 따로 센다.
   */
  attachedTo(item: CheckItem): boolean {
    return !!item.attachmentId && item.state === "open" && !this.links(item.id).length && this.itemsOfSource(item.sourceKind, item.sourceId).some(i => i.range && i.state !== "not_ask");
  }

  /** 세는 항목(차례대로): 시킨 말이 아닌 것, 나누지 않은 통째 항목(못 했다고 한 것은 센다), 글에 딸린 첨부를 뺀다. */
  visible(requestId: string): CheckItem[] {
    return this.ordered(this.items(requestId).filter(i => i.state !== "not_ask" && (!i.whole || i.state === "not_done") && !this.attachedTo(i)));
  }

  /**
   * 0.5.1: 대표가 말한 차례로 놓고 번호도 그 차례로 준다(장부에 쓰지 않는다). 글은 처음 센 차례(물러난 항목까지 본다: 뒤에 덧붙인 글을 먼저 나눴어도 앞선 글이 앞이다), 한 글의 일은 글 속 자리 차례이고 그림은 제자리다.
   * PM 이 하나를 둘로 나누면 둘째 조각의 장부 번호가 맨 끝이라, 번호대로 놓으면 시킨 차례가 아니다.
   */
  ordered(items: readonly CheckItem[]): CheckItem[] {
    const byN = [...items].sort((a, b) => a.n - b.n), groups = new Map<string, CheckItem[]>(), requestId = items[0]?.requestId;
    if (requestId) for (const r of this.rows("SELECT source_kind, source_id FROM request_items WHERE request_id = ? GROUP BY source_kind, source_id ORDER BY MIN(n)", requestId)) groups.set(`${r.source_kind}:${r.source_id}`, []);
    for (const i of byN) { const key = `${i.sourceKind}:${i.sourceId}`; groups.set(key, [...groups.get(key) ?? [], i]); }
    return [...groups.values()].flatMap(group => {
      const said = group.filter(i => i.range).sort((a, b) => a.range!.start - b.range!.start || a.range!.end - b.range!.end);
      return group.map(i => i.range ? said.shift()! : i);
    }).map((i, at) => ({ ...i, n: byN[at]!.n }));
  }

  /** 요청의 항목 수. 시킨 말이 아닌 것은 빼고, 아직 나누지 않은 통째 항목은 세지 않는다(못 했다고 한 것은 센다). */
  overview(requestId: string, but: ReadonlySet<string> = new Set()): ItemOverview {
    const items = this.visible(requestId).filter(i => !but.has(i.id));
    const notDone = items.filter(i => i.state === "not_done"), open = items.filter(i => i.state === "open");
    return {
      counts: { total: items.length, done: items.length - notDone.length - open.length, notDone: notDone.length, open: open.length },
      openNames: open.map(i => this.nameOf(i)), notDone: notDone.map(i => ({ text: this.nameOf(i), note: i.note ?? "" })),
      shown: items.length > 1 || notDone.length > 0,
    };
  }

  /** 앱의 항목 목록(RequestItemsResult 의 items·skipped). 세는 항목은 overview 와 같다. */
  listing(requestId: string): Pick<RequestItemsResult, "items" | "skipped"> {
    const items = this.visible(requestId).map((i): RequestItem => {
      const refFileId = i.ref && this.fileOf(i.projectId, i.ref);
      return {
        id: i.id, n: i.n, text: this.nameOf(i), quote: this.quoteOf(i), ...(i.attachmentId ? { attachmentId: i.attachmentId } : {}), sourceKind: i.sourceKind, sourceId: decisionIdOf(i.sourceId),
        state: i.state as RequestItem["state"], ...(i.state !== "open" && i.note ? { note: i.note } : {}), ...(i.state !== "open" && i.ref ? { ref: i.ref } : {}), ...(i.state !== "open" && refFileId ? { refFileId } : {}),
        ...(i.state !== "open" && i.via && i.via !== "secretary" ? { via: i.via } : {}), members: [...new Set(this.links(i.id).map(l => l.memberName).filter((name): name is string => !!name))],
      };
    });
    const skipped = this.items(requestId).filter(i => i.state === "not_ask")
      .map(i => ({ quote: this.quoteOf(i) ?? this.nameOf(i), ...(i.note ? { note: i.note } : {}) }));
    return { items, skipped };
  }

  private fileOf(projectId: string, ref: string): string | null {
    const id = /(?:^|[^A-Za-z0-9_-])(f_[A-Za-z0-9_-]+)/.exec(ref)?.[1];
    return id ? this.row("SELECT id FROM files WHERE id = ? AND project_id = ?", id, projectId)?.id ?? null : null;
  }

  // ---- 항목 만들기 ----
  private nextN(requestId: string | null, kind: ItemSourceKind, sourceId: string): number {
    const row = requestId ? this.row("SELECT MAX(n) AS n FROM request_items WHERE request_id = ?", requestId)
      : this.row("SELECT MAX(n) AS n FROM request_items WHERE request_id IS NULL AND source_kind = ? AND source_id = ?", kind, sourceId);
    return Number(row?.n ?? 0) + 1;
  }

  private insert(input: { projectId: string; requestId: string | null; sourceKind: ItemSourceKind; sourceId: string; range: Range | null; hash: string; attachmentId?: string; text: string | null; returns?: number; at: string; id?: string; n?: number; via?: ItemVia }): string {
    const id = input.id ?? newId("ri_");
    this.run(`INSERT INTO request_items (id, project_id, request_id, n, source_kind, source_id, start_at, end_at, source_hash, attachment_id, text, returns, state_via, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, input.projectId, input.requestId, input.n ?? this.nextN(input.requestId, input.sourceKind, input.sourceId), input.sourceKind, input.sourceId,
      input.range?.start ?? null, input.range?.end ?? null, input.hash, input.attachmentId ?? null, input.text, input.returns ?? 0, input.via ?? null, input.at, input.at);
    return id;
  }

  /**
   * 대표 말 하나가 들어왔다(요청의 근거 글, 덧붙인 글, 결재 메모): 글이 있으면 통째 항목 하나, 첨부마다 항목 하나. body 는 저장된 원문 그대로 준다.
   * - 같은 말로 다시 부르면 새로 만들지 않는다. 이미 다른 요청의 항목이면 그대로 두고, 요청에 못 이은 채 있던 항목이면 이번 요청에 잇는다.
   * - 원문이 그 뒤 바뀌었으면(결재를 다시 답함) 앞 항목을 replaced 로, 그 말의 지킬 글을 off 로 내리고 새로 만든다. 새 원문이 비었으면 내리기만 한다.
   * created 는 새로 만든 항목 id 다.
   */
  addSource(input: { projectId: string; requestId: string | null; sourceKind: ItemSourceKind; sourceId: string; body: string; attachments?: readonly { id: string; isImage?: boolean }[]; at?: string }): { created: string[]; replaced: string[] } {
    const { projectId, requestId, sourceKind, sourceId, body } = input, at = input.at ?? nowIso(), hash = textHash(body);
    return this.tx(() => {
      const created: string[] = [], touched = new Set<string | null>([requestId]);
      let live = this.itemsOfSource(sourceKind, sourceId);
      const stale = live.filter(i => i.sourceHash !== hash);
      for (const item of stale) { this.replace(item.id, at); touched.add(item.requestId); }
      if (stale.length) live = live.filter(i => i.sourceHash === hash);
      this.run("UPDATE keep_texts SET state = 'off', off_reason = '원문이 바뀜', updated_at = ? WHERE source_kind = ? AND source_id = ? AND source_hash <> ? AND state = 'on'", at, sourceKind, sourceId, hash);
      if (requestId) for (const item of live.filter(i => !i.requestId)) {
        this.run("UPDATE request_items SET request_id = ?, n = ?, updated_at = ? WHERE id = ?", requestId, this.nextN(requestId, sourceKind, sourceId), at, item.id);
      }
      // 이 말이 이미 어느 요청의 항목이면 그 요청에 둔다. 다시 만든 항목도 앞 항목의 요청을 잇는다.
      const owner = live.find(i => i.requestId)?.requestId ?? requestId ?? stale.find(i => i.requestId)?.requestId ?? null;
      const base = { projectId, requestId: owner, sourceKind, sourceId, hash, at };
      const range = trimRange(body, { start: 0, end: body.length });
      if (range && !live.some(i => i.range)) {
        const id = this.insert({ ...base, range, text: null });
        created.push(id);
        this.moveLinks(sourceKind, sourceId, id);
      }
      for (const file of input.attachments ?? []) {
        if (live.some(i => i.attachmentId === file.id)) continue;
        const kind = file.isImage === false ? "첨부한 파일" : "첨부한 그림";
        created.push(this.insert({ ...base, range: null, attachmentId: file.id, text: `${kind} ${this.attachmentCount(base, kind) + 1}` }));
      }
      if (created.length || stale.length) this.touch(touched, at);
      return { created, replaced: stale.map(i => i.id) };
    });
  }

  private attachmentCount(at: { requestId: string | null; sourceKind: ItemSourceKind; sourceId: string }, kind: string): number {
    const live = at.requestId ? this.items(at.requestId) : this.itemsOfSource(at.sourceKind, at.sourceId);
    return live.filter(i => i.attachmentId && i.text?.startsWith(`${kind} `)).length;
  }

  /** 이 대표 말의 항목을 모두 내린다(replaced): 결재를 다시 답해 앞 답의 근거가 바뀌었거나, 끝난 일을 다시 시켜 새 요청에서 새로 여는 때. */
  retireSource(kind: ItemSourceKind, id: string, at = nowIso()): void {
    this.tx(() => {
      const live = this.itemsOfSource(kind, id);
      for (const item of live) this.replace(item.id, at);
      this.touch(live.map(i => i.requestId), at);
    });
  }

  /**
   * 결재의 앞 답을 거뒀다(다시 답함, 전하지 못해 카드를 다시 엶): 그 답의 메모로 만든 항목을 내리고, 그 답으로 푼 곳을 다시 막는다. 스위치와 상관없이 부른다.
   * 비서가 대표 글로 답한 것이면 그 답을 하며 만든 항목만이다(요청의 근거로 든 글은 그대로 둔다).
   */
  answerWithdrawn(before: Pick<Decision, "id" | "projectId" | "answeredAt" | "answerSourceMessageId">): void {
    if (this.available()) this.dropChoice(before.id);
    if (this.itemsOfSource("decision_note", before.id).length) this.retireSource("decision_note", before.id);
    const source = before.answerSourceMessageId;
    if (source && this.itemsOfSource("message", source).some(i => i.createdAt >= (before.answeredAt ?? "")) && !secretaryBook({ db: this.db }).requestIdContaining(before.projectId, source)) this.retireSource("message", source);
  }

  private replace(itemId: string, at: string): void {
    this.run("UPDATE request_items SET state = 'replaced', updated_at = ? WHERE id = ?", at, itemId);
  }

  /**
   * 대표 말의 한 자리에 이름을 붙여 항목으로 나눈다. 그 말의 통째 항목은 replaced 가 된다(자리가 똑같으면 통째 항목에 이름만 붙인다: 맡은 이와 답이 남는다).
   * 같은 자리에 이미 항목이 있으면 그 항목이다(시킨 말이 아니라고 적었던 자리면 다시 연다). 이름은 이번 것으로 바꾸되, 이름 붙여 맡은 이가 이미 있으면 그대로 둔다:
   * 같은 말을 여러 직원에게 다른 이름으로 나눠 맡겨도 앞서 맡은 이의 답이 남의 이름으로 적히지 않게.
   * 통째 항목에 직원이 '못 함'이라 답했으면 나눈 항목도 그 답을 잇는다(나누기로 '못 함'을 지우지 못한다). 돌려보낸 횟수도 잇는다.
   * 0.5.1: 비서가 나눈 일(초안)과 겹치면 초안이 물러난다(place. 물러난 것은 retired). keep 은 이번에 함께 고르거나 나눈 항목이라 물러나지 않는다.
   * 자리가 원문 밖이거나 비었거나 원문이 없으면 null.
   */
  split(input: { sourceKind: ItemSourceKind; sourceId: string; range: Range; text: string; projectId: string; requestId: string | null; at?: string; keep?: ReadonlySet<string> }): { item: CheckItem; created: boolean; retired: CheckItem[] } | null {
    const at = input.at ?? nowIso();
    return this.tx(() => {
      const spot = this.place(input, input.text, at);
      if (!spot) return null;
      const before = this.item(spot.id)!;
      if (!spot.created) {
        if (before.whole || before.state === "not_ask" || !this.links(spot.id).length) this.run("UPDATE request_items SET text = ?, updated_at = ? WHERE id = ?", input.text, at, spot.id);
        if (before.state === "not_ask") {
          this.write(spot.id, { state: "open", note: null, ref: null, by: null }, null, at);
          this.settleLinks(spot.id, "link", at);
        }
      }
      this.touch([before.requestId], at);
      return { item: this.item(spot.id)!, created: spot.created, retired: spot.retired };
    });
  }

  /**
   * PM 이 시킨 말이 아니라고 적은 자리. 이미 나눈 항목과 같은 자리면 그 항목의 답으로 적는다. 자리가 틀리면 item_not_found.
   * 직원이 '못 함'이라 한 자리는 이렇게 지우지 못한다(item_worker_said_no). 통째의 '못 함'을 이은 새 자리는, 그 '못 함'을 지닌 다른 항목이 남아 있을 때만 된다.
   */
  skip(input: { sourceKind: ItemSourceKind; sourceId: string; range: Range; note: string; by: string; projectId: string; requestId: string | null; at?: string; keep?: ReadonlySet<string> }): { ok: true; item: CheckItem } | { ok: false; code: "item_not_found" | "item_worker_said_no" } {
    const at = input.at ?? nowIso();
    // 거절하면 place 가 만들고 내린 것도 함께 되돌린다.
    const refused = new Error("item_worker_said_no");
    try {
      const item = this.tx(() => this.skipSpot(input, at, refused));
      return item ? { ok: true, item } : { ok: false, code: "item_not_found" };
    } catch (e) {
      if (e === refused) return { ok: false, code: "item_worker_said_no" };
      throw e;
    }
  }
  private skipSpot(input: Parameters<ChecksBook["skip"]>[0], at: string, refused: Error): CheckItem | null {
    const spot = this.place(input, SKIPPED_NAME, at, mostlyCovers);
    if (!spot) return null;
    if (this.workerSaidNo(spot.id) && !(spot.created && this.itemsOfSource(input.sourceKind, input.sourceId).some(i => i.id !== spot.id && i.state !== "not_ask" && this.workerSaidNo(i.id)))) throw refused;
    this.write(spot.id, { state: "not_ask", note: input.note, ref: null, by: input.by }, "pm", at);
    const item = this.item(spot.id)!;
    this.touch([item.requestId], at);
    return item;
  }

  // ---- 비서가 나눈 일(0.5.1) ----
  /** 비서가 요청을 넘기며 나눴고 아직 아무도 맡지 않은 일인가. 맡기거나 답이 적히면 아니다. */
  isDraft(item: CheckItem): boolean {
    return item.via === "secretary" && item.state === "open" && !this.links(item.id).length;
  }

  /** 이 대표 말에서 비서가 새로 나눌 수 없는 자리: 이미 나눈 일(초안도)과 시킨 말이 아니라고 한 자리. 나누지 않은 통째 항목은 맡기거나 답한 것만이다. 취소한 덧붙임의 자리는 다시 쓸 수 있다. */
  taken(kind: ItemSourceKind, id: string): Range[] {
    return this.itemsOfSource(kind, id).filter(i => i.range && !(i.whole && i.state === "open" && !this.links(i.id).length) && !this.withdrawn(i)).map(i => i.range!);
  }
  private withdrawn(item: CheckItem): boolean {
    return item.state === "not_ask" && item.via === "server" && item.note === AMENDMENT_CANCELLED;
  }

  /** 비서가 나눈 일을 적는다. id 는 PM 에게 가는 글에 먼저 실은 것이다. 이미 있는 일과 겹치거나 자리가 틀리면 적지 않고 false. */
  draft(input: { id: string; sourceKind: ItemSourceKind; sourceId: string; range: Range; text: string; projectId: string; requestId: string; at?: string }): boolean {
    const at = input.at ?? nowIso(), { sourceKind, sourceId } = input;
    return this.tx(() => {
      const body = this.sourceText(sourceKind, sourceId), range = body === null ? null : trimRange(body, input.range);
      if (body === null || !range || this.taken(sourceKind, sourceId).some(r => sameTask(r, range))) return false;
      const live = this.itemsOfSource(sourceKind, sourceId), whole = live.find(i => i.whole && i.state === "open" && !this.links(i.id).length);
      for (const old of live.filter(i => i === whole || (this.withdrawn(i) && sameTask(i.range!, range)))) this.replace(old.id, at);
      this.insert({ id: input.id, projectId: input.projectId, requestId: input.requestId, sourceKind, sourceId, range, hash: textHash(body), text: input.text, returns: whole?.returns, via: "secretary", at });
      this.moveLinks(sourceKind, sourceId, input.id);
      const parent = whole ?? this.retiredWhole(sourceKind, sourceId, textHash(body));
      if (parent) carryMarks({ db: this.db }, [parent.id], input.id);
      this.touch([input.requestId], at);
      return true;
    });
  }

  /** 덧붙임을 취소했다: 그 덧붙임에서 비서가 나눴고 아직 아무도 맡지 않은 일을 닫는다. 맡긴 일은 PM 이 정리한다. */
  withdrawDrafts(requestId: string, itemIds: readonly string[], at = nowIso()): void {
    this.tx(() => {
      const drafts = itemIds.map(id => this.item(id)).filter((i): i is CheckItem => i?.requestId === requestId && this.isDraft(i));
      for (const item of drafts) this.write(item.id, { state: "not_ask", note: AMENDMENT_CANCELLED, ref: null, by: null }, "server", at);
      this.touch(drafts.map(i => i.requestId), at);
    });
  }

  /**
   * 자리의 항목을 찾거나 만든다. 새로 만들면 그 말의 통째 항목과, 같은 일을 가리키는 초안(covers)을 내린다: 비서가 나눈 것을 PM 이 합치거나 다시 나눠도 두 줄로 보이지 않는다.
   * 겹치지 않는 초안과 맡긴 일은 그대로 둔다. 자리가 거의 같은 항목이 있으면(마침표 하나 더, 앞에 '그리고') 그 항목이다: 맡긴 일도 새 줄을 만들지 않는다.
   */
  private place(input: { sourceKind: ItemSourceKind; sourceId: string; range: Range; projectId: string; requestId: string | null; keep?: ReadonlySet<string> }, text: string, at: string, covers: (range: Range, draft: Range) => boolean = sameTask): { id: string; created: boolean; retired: CheckItem[] } | null {
    const body = this.sourceText(input.sourceKind, input.sourceId), range = body === null ? null : trimRange(body, input.range);
    if (body === null || !range) return null;
    const hash = textHash(body), live = this.itemsOfSource(input.sourceKind, input.sourceId).filter(i => i.range);
    // 요청에 못 이은 메모를 PM 이 이 요청의 일로 나눴다: 그 메모의 다른 항목도 이 요청의 것이 된다.
    if (input.requestId && live.every(i => !i.requestId)) for (const i of live) this.run("UPDATE request_items SET request_id = ?, updated_at = ? WHERE id = ?", input.requestId, at, i.id);
    const same = live.find(i => i.sourceHash === hash && i.range!.start === range.start && i.range!.end === range.end)
      ?? live.find(i => i.sourceHash === hash && !i.whole && nearlySame(body, i.range!, range));
    if (same) return { id: same.id, created: false, retired: [] };
    const whole = live.find(i => i.whole);
    if (whole) this.replace(whole.id, at);
    const drafts = live.filter(i => !input.keep?.has(i.id) && covers(range, i.range!) && this.isDraft(i));
    for (const draft of drafts) this.replace(draft.id, at);
    // 통째 항목은 앞서 나눌 때 내려갔을 수도 있다. 그때의 횟수와 '못 함'도 잇는다.
    const parent = whole ?? this.retiredWhole(input.sourceKind, input.sourceId, hash);
    const id = this.insert({ projectId: input.projectId, requestId: live.find(i => i.requestId)?.requestId ?? input.requestId, sourceKind: input.sourceKind, sourceId: input.sourceId, range, hash, text,
      returns: Math.max(parent?.returns ?? 0, ...drafts.map(d => d.returns)), n: drafts[0]?.n, at });
    this.moveLinks(input.sourceKind, input.sourceId, id);
    const refused = parent ? this.refusals(parent.id) : [];
    for (const l of refused) this.run("INSERT INTO request_item_links (item_id, delivery_id, member_id, state, note, ref, report_message_id, answered_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, l.deliveryId, l.memberId, l.state, l.note, l.ref, l.reportMessageId, l.answeredAt, l.createdAt);
    if (refused.length) this.settleLinks(id, "link", at);
    // 0.5.1: 나눴다고 보류나 막힘이 사라지지 않게 잇는다. 앞의 줄은 남긴다(둘째 조각도 여기서 잇는다).
    carryMarks({ db: this.db }, [parent, ...drafts].flatMap(i => i ? [i.id] : []), id);
    return { id, created: true, retired: drafts };
  }

  /** 앞서 나눌 때 내려간 통째 항목. */
  private retiredWhole(kind: ItemSourceKind, id: string, hash: string): CheckItem | undefined {
    return this.rows("SELECT * FROM request_items WHERE source_kind = ? AND source_id = ? AND source_hash = ? AND text IS NULL AND attachment_id IS NULL ORDER BY rowid DESC LIMIT 1", kind, id, hash).map(toItem)[0];
  }

  // ---- 맡기기와 답 ----
  /** 항목을 그 직원에게 간 지시(또는 결재 답 전달)에 잇는다. 새로 이으면 그 항목은 다시 열린다(다시 맡긴 일이다). 이은 항목 id 를 돌려준다.
   * names 는 이 직원에게 준 이름이다(항목 id 로). */
  assign(itemIds: readonly string[], to: { deliveryId: string; memberId: string }, at = nowIso(), names?: ReadonlyMap<string, string>): string[] {
    return this.tx(() => {
      const linked: CheckItem[] = [];
      for (const id of new Set(itemIds)) {
        const item = this.item(id);
        if (!item || item.state === "replaced") continue;
        if (this.run("INSERT OR IGNORE INTO request_item_links (item_id, delivery_id, member_id, created_at) VALUES (?, ?, ?, ?)", item.id, to.deliveryId, to.memberId, at) === 0) continue;
        const name = names?.get(item.id);
        if (name && this.has("names")) this.run("UPDATE request_item_links SET text = ? WHERE item_id = ? AND delivery_id = ? AND member_id = ?", name, item.id, to.deliveryId, to.memberId);
        this.run("UPDATE request_items SET wait_for = NULL, wait_until = NULL WHERE id = ?", item.id);
        this.settleLinks(item.id, "link", at);
        linked.push(item);
      }
      this.touch(linked.map(i => i.requestId), at);
      return linked.map(i => i.id);
    });
  }

  /**
   * 직원의 답을 이 지시들의 줄에 적고 항목 상태를 다시 정한다. 맡지 않은 항목은 적지 않고 unknown 으로 돌려준다
   * (부르는 쪽이 저장하기 전에 assigned 로 가려 400 item_not_yours 를 낸다).
   */
  recordAnswers(input: { memberId: string; deliveryIds: readonly string[]; reportMessageId: string | null; answers: readonly ItemAnswerInput[]; at?: string }): { items: CheckItem[]; unknown: string[] } {
    const at = input.at ?? nowIso(), targets = JSON.stringify(input.deliveryIds);
    return this.tx(() => {
      const items: CheckItem[] = [], unknown: string[] = [];
      for (const answer of input.answers) {
        const item = this.item(answer.itemId);
        const changed = item ? this.run(`UPDATE request_item_links SET state = ?, note = ?, ref = ?, report_message_id = ?, answered_at = ?
          WHERE item_id = ? AND member_id = ? AND delivery_id IN (SELECT value FROM json_each(?))`,
          answer.state, answer.note ?? null, answer.ref ?? null, input.reportMessageId, at, item.id, input.memberId, targets) : 0;
        if (!item || !changed) { unknown.push(answer.itemId); continue; }
        this.settleLinks(item.id, answer.state, at);
        items.push(this.item(item.id)!);
      }
      this.touch(items.map(i => i.requestId), at);
      return { items, unknown };
    });
  }

  /** 직원을 닫은(지운) 뒤 부른다. 그 직원의 빈 답은 더 기다리지 않는다. */
  memberClosed(memberId: string, at = nowIso()): void {
    if (!this.available()) return;
    this.tx(() => {
      this.run("DELETE FROM agent_tool_shapes WHERE member_id = ?", memberId);
      const items = this.rows("SELECT DISTINCT i.* FROM request_items i JOIN request_item_links l ON l.item_id = i.id WHERE l.member_id = ? AND i.state = 'open'", memberId).map(toItem);
      for (const item of items) this.settleLinks(item.id, "closed", at);
      this.touch(items.map(i => i.requestId), at);
    });
  }

  /**
   * 비서 모드를 끈 동안 온 완료 보고: 답 칸이 없었으므로 '했음'으로 적지 않고 열어 둔 채 어느 보고였는지만 적는다(다시 켜면 [빈 항목] 에 보인다).
   * 적은 항목 수를 돌려준다.
   */
  noteOffReport(deliveryIds: readonly string[], memberId: string, messageId: string, at = nowIso()): number {
    const items = this.unanswered(deliveryIds, memberId);
    if (items.length) this.tx(() => {
      for (const item of items) this.run("UPDATE request_items SET state_note = ?, updated_at = ? WHERE id = ?", `모드를 끈 동안 온 보고 #${messageId}`, at, item.id);
    });
    return items.length;
  }

  /**
   * PM 이 직접 확인한 답. 직원이 '못 함'이라 한 것은 끝난 것(done·answered)이나 시킨 말이 아닌 것(not_ask)으로 바꾸지 못한다(다시 맡겨 직원이 '했음'이라 해야 바뀐다).
   * 거절은 코드로 돌려준다.
   */
  settleByPm(pmId: string, answer: ItemAnswerInput, at = nowIso()): { ok: true; item: CheckItem } | { ok: false; code: "item_not_found" | "item_worker_said_no" } {
    const item = this.item(answer.itemId);
    if (!item || item.state === "replaced") return { ok: false, code: "item_not_found" };
    if (answer.state !== "not_done" && this.workerSaidNo(item.id)) return { ok: false, code: "item_worker_said_no" };
    this.tx(() => {
      this.write(item.id, { state: answer.state, note: answer.note ?? null, ref: answer.ref ?? null, by: pmId }, "pm", at);
      this.touch([item.requestId], at);
    });
    return { ok: true, item: this.item(item.id)! };
  }

  /** 지금 세는 직원의 답 가운데 '못 함'이 있는가(다시 맡긴 답을 기다리는 중이어도 앞 '못 함'은 남는다). */
  workerSaidNo(itemId: string): boolean {
    return this.refusals(itemId).length > 0;
  }
  private refusals(itemId: string): ItemLink[] {
    return currentLinks(this.links(itemId).filter(l => l.state)).filter(l => l.state === "not_done");
  }

  /** PM 의 완료가 곧 답인 항목(조각이 하나뿐인 통째 항목)을 서버가 채운다. 열린 항목만 바꾼다. */
  settleByServer(itemIds: readonly string[], ref: string, at = nowIso()): void {
    this.tx(() => {
      const items = itemIds.map(id => this.item(id)).filter((i): i is CheckItem => i?.state === "open");
      for (const item of items) this.write(item.id, { state: "done", note: null, ref, by: null }, "server", at);
      this.touch(items.map(i => i.requestId), at);
    });
  }

  /** 요청을 취소했다: 열린 항목은 시킨 말이 아닌 것으로 닫는다. */
  cancelRequest(requestId: string, at = nowIso()): void {
    if (!this.available()) return;
    this.tx(() => {
      const open = this.items(requestId).filter(i => i.state === "open");
      for (const item of open) this.write(item.id, { state: "not_ask", note: REQUEST_CANCELLED, ref: null, by: null }, "server", at);
      if (open.length) this.touch([requestId], at);
    });
  }

  /** 기다리는 것과 언제까지(YYYY-MM-DD). 그날까지 [빈 항목] 줄에서 빠진다. 날이 없으면 줄에 남는다(잊히지 않게). 열린 항목이 아니면 false. */
  wait(itemId: string, waitFor: string, until: string | null = null, at = nowIso()): boolean {
    const id = itemId.replace(/^#/, "");
    if (!this.run("UPDATE request_items SET wait_for = ?, wait_until = ?, updated_at = ? WHERE id = ? AND state = 'open'", waitFor, until, at, id)) return false;
    this.touch([this.item(id)!.requestId], at);
    return true;
  }
  /** 0.5.1: 기다리던 것이 끝나 그 일을 다시 한다. */
  endWait(itemId: string, at = nowIso()): void {
    if (this.run("UPDATE request_items SET wait_for = NULL, wait_until = NULL, updated_at = ? WHERE id = ? AND (wait_for IS NOT NULL OR wait_until IS NOT NULL)", at, itemId)) this.touch([this.item(itemId)!.requestId], at);
  }

  /** 0.5.1: 아직 답이 없는 지시를 거뒀다. 그 지시로 맡긴 줄을 지운다: 남겨 두면 일을 받은 적 없는 직원의 답을 끝없이 기다려, 다른 직원이 끝내도 그 일이 닫히지 않는다. itemIds 를 주면 그 일만이다(지시에서 그 일만 뺐다). */
  forgetDelivery(deliveryId: string, at = nowIso(), itemIds?: readonly string[]): void {
    if (!this.available()) return;
    this.tx(() => {
      const items = this.rows("SELECT DISTINCT i.* FROM request_items i JOIN request_item_links l ON l.item_id = i.id WHERE l.delivery_id = ? AND l.state IS NULL", deliveryId).map(toItem).filter(i => !itemIds || itemIds.includes(i.id));
      if (!items.length) return;
      for (const item of items) this.run("DELETE FROM request_item_links WHERE delivery_id = ? AND item_id = ? AND state IS NULL", deliveryId, item.id);
      for (const item of items) if (item.state === "open") this.settleLinks(item.id, "closed", at);
      this.touch(items.map(i => i.requestId), at);
    });
  }
  /** 0.5.1: 못 했다고 한 일을 대표가 다시 시작하라고 했다. 앞 답은 지난 답이고, 까닭은 PM 이 보게 남긴다. */
  reopen(itemId: string, at = nowIso()): boolean {
    const item = this.item(itemId);
    if (item?.state !== "not_done") return false;
    this.write(item.id, { state: "open", note: item.note ?? "다시 시작함", ref: null, by: null }, null, at);
    this.touch([item.requestId], at);
    return true;
  }
  /** 0.5.1: 남은 일이 대표가 보류한 것뿐인 요청을 취소했다. 그 일만 취소로 닫고 끝난 일은 그대로 둔다. */
  cancelItems(itemIds: readonly string[], at = nowIso()): void {
    this.tx(() => {
      const items = itemIds.map(id => this.item(id)).filter((i): i is CheckItem => i?.state === "open" || i?.state === "not_done");
      for (const item of items) this.write(item.id, { state: "not_ask", note: REQUEST_CANCELLED, ref: null, by: null }, "server", at);
      this.touch(items.map(i => i.requestId), at);
    });
  }

  private write(itemId: string, next: SettledState, via: ItemVia | null, at: string): void {
    this.run("UPDATE request_items SET state = ?, state_note = ?, state_ref = ?, state_by = ?, state_via = ?, state_at = ?, updated_at = ? WHERE id = ?",
      next.state, next.note, next.ref, next.by, via, next.state === "open" && !next.note ? null : at, at, itemId);
    if (next.state !== "open" && next.state !== "not_done") endItemHolds({ db: this.db }, itemId, next.note === REQUEST_CANCELLED ? "cancel" : "done", at);
  }

  /**
   * 맡은 이들의 답에서 상태를 다시 정한다. PM·서버가 이미 채운 항목은 새로 맡겼을 때(link)만 처음부터 다시 정하고, 그 밖에는 채운 답을 지킨다.
   * 다만 그 뒤 직원이 '못 함'이라 하면 '못 함'이 이기고, 맡은 이가 모두 답했으면 그 답을 쓴다. 취소한 요청의 항목(서버의 not_ask)은 늦은 답으로 바꾸지 않는다.
   */
  private settleLinks(itemId: string, event: ItemAnswer | "link" | "closed", at: string): void {
    const item = this.item(itemId);
    if (!item || item.state === "replaced") return;
    const links = this.links(itemId);
    // 다시 시작한 일(reopen)은 앞서 못 했다고 한 직원이 닫혀도 그 답으로 돌아가지 않는다.
    if (event === "closed" && item.state === "open" && item.at && links.every(l => l.state ? (l.answeredAt ?? "") <= item.at! : l.closed)) return;
    const asked = () => { const quote = this.quoteOf(item, Number.POSITIVE_INFINITY); return quote !== null && hasAsk(quote); };
    let next = mergeAnswers(links, links.some(l => l.state === "not_ask") && asked());
    if (event !== "link" && item.state !== "open" && item.via !== "worker") {
      if (event === "closed" || (item.via === "server" && item.state === "not_ask")) return;
      if (event === "not_done") next = mergeAnswers(links.filter(l => l.state), false);
      else if (next.state === "open" || next.state === "not_ask") return;
    }
    if (next.state === item.state && next.note === item.note && next.ref === item.ref && next.by === item.by) return;
    this.write(itemId, next, next.by ? "worker" : null, at);
  }

  // ---- 지킬 글(약속 1) ----
  /**
   * 지킬 글을 등록한다. 같은 자리는 하나다(두 번 불러도 같은 것). 뺀(off) 글은 서버가 다시 켜지 않고, PM 이 더하면(addedBy 가 직원 id) 다시 켠다.
   * body 는 저장된 원문 그대로다. 전문이면 range 는 글 전체, 바꾸기면 그 줄이다.
   */
  addKeep(input: { projectId: string; sourceKind: ItemSourceKind; sourceId: string; body: string; kind: KeepText["kind"]; range: Range; contextFileId?: string | null; addedBy: string; at?: string }): { keep: KeepText; created: boolean } {
    const at = input.at ?? nowIso(), hash = textHash(input.body);
    return this.tx(() => {
      const found = this.row("SELECT * FROM keep_texts WHERE source_kind = ? AND source_id = ? AND kind = ? AND start_at = ? AND end_at = ?", input.sourceKind, input.sourceId, input.kind, input.range.start, input.range.end);
      if (found && found.source_hash === hash && (found.state === "on" || input.addedBy === "server")) return { keep: toKeep(found), created: false };
      // 대표 말로 통째로 뺐던 글을 PM 이 다시 더하면 처음부터 다시 지킨다(그때 뺀 문장도 되살린다).
      if (found && (found.source_hash !== hash || found.off_source_id) && this.has("cuts")) this.run("DELETE FROM keep_cuts WHERE keep_id = ?", found.id);
      // 원문이 바뀐 자리(다시 답한 결재 메모)는 새 지킬 글이다: 통과한 때·횟수·되물은 기록·풀린 곳·뺀 문장을 비운다.
      if (found && found.source_hash !== hash) {
        this.run("DELETE FROM keep_waivers WHERE keep_id = ?", found.id);
        if (this.has("pieces")) this.run("DELETE FROM decision_pieces WHERE keep_id = ?", found.id);
        this.run("UPDATE keep_texts SET source_hash = ?, passed_at = NULL, returns = 0, asked_extra_json = '[]', context_file_id = ? WHERE id = ?", hash, input.contextFileId ?? null, found.id);
      }
      const id = found?.id ?? newId("kt_");
      if (found) this.run("UPDATE keep_texts SET state = 'on', added_by = ?, off_reason = NULL, off_source_id = NULL, off_start = NULL, off_end = NULL, updated_at = ? WHERE id = ?", input.addedBy, at, id);
      else this.run(`INSERT INTO keep_texts (id, project_id, source_kind, source_id, source_hash, kind, start_at, end_at, context_file_id, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, input.projectId, input.sourceKind, input.sourceId, hash, input.kind, input.range.start, input.range.end, input.contextFileId ?? null, input.addedBy, at, at);
      return { keep: this.keep(id)!, created: !found };
    });
  }

  /** id 는 '#kt_…' 꼴도 받는다. 뺀 것도 준다. */
  keep(id: string): KeepText | null {
    if (!this.available()) return null;
    const row = this.row("SELECT * FROM keep_texts WHERE id = ?", id.replace(/^#/, ""));
    return row ? toKeep(row) : null;
  }

  /** 이 글의 전문을 이미 적었는가(뺀 것도). PM 이 범위를 정하거나 뺀 전문을 서버가 다른 범위로 다시 만들지 않게. */
  hasFull(kind: ItemSourceKind, id: string, hash: string): boolean {
    return this.available() && !!this.row("SELECT 1 FROM keep_texts WHERE source_kind = ? AND source_id = ? AND source_hash = ? AND kind = 'full' LIMIT 1", kind, id, hash);
  }

  /** 프로젝트에서 지금 지키는 글(만든 차례). */
  keeps(projectId: string): KeepText[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM keep_texts WHERE project_id = ? AND state = 'on' ORDER BY created_at, rowid", projectId).map(toKeep);
  }

  /** 그 항목에 붙은 지킬 글: 같은 대표 말의 전문, 그리고 항목 자리와 겹치는 바꾸기. */
  keepsOf(item: Pick<CheckItem, "projectId" | "sourceKind" | "sourceId" | "range">): KeepText[] {
    const range = item.range;
    if (!range) return [];
    return this.keeps(item.projectId).filter(k => k.sourceKind === item.sourceKind && k.sourceId === item.sourceId && (k.kind === "full" || (k.range.start < range.end && range.start < k.range.end)));
  }

  /** 지킬 글에서 뺀다. PM 이 빼면 그렇게 말한 대표 말의 자리(quote)를 함께 적는다. 이미 뺀 것이면 false. */
  dropKeep(id: string, input: { reason: string; quote?: { sourceId: string } & Range }, at = nowIso()): boolean {
    return this.run("UPDATE keep_texts SET state = 'off', off_reason = ?, off_source_id = ?, off_start = ?, off_end = ?, updated_at = ? WHERE id = ? AND state = 'on'",
      input.reason, input.quote?.sourceId ?? null, input.quote?.start ?? null, input.quote?.end ?? null, at, id.replace(/^#/, "")) > 0;
  }

  /** 지킬 글의 가운데 한 자리만 뺀다. quote 는 그렇게 하라고 한 대표 말의 자리다. 표가 없으면 false. */
  cutKeep(id: string, cut: Omit<KeepCut, "createdAt">, at = nowIso()): boolean {
    if (!this.has("cuts")) return false;
    this.run("INSERT OR IGNORE INTO keep_cuts (keep_id, start_at, end_at, source_id, quote_start, quote_end, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id, cut.range.start, cut.range.end, cut.sourceId, cut.quote.start, cut.quote.end, cut.addedBy, at);
    return true;
  }
  /** 지킬 글에서 뺀 자리(글 차례). */
  cuts(keepId: string): KeepCut[] {
    if (!this.has("cuts")) return [];
    return this.rows("SELECT * FROM keep_cuts WHERE keep_id = ? ORDER BY start_at, end_at", keepId).map(r => ({ range: { start: r.start_at, end: r.end_at }, sourceId: r.source_id, quote: { start: r.quote_start, end: r.quote_end }, addedBy: r.added_by, createdAt: r.created_at }));
  }
  /** 전문의 범위를 다시 정했다: 앞 전문에서 뺀 자리 가운데 새 범위 안의 것을 새 전문에도 적고(같은 글이라 자리도 같다), 다른 요청의 항목에 이은 것도 옮긴다. */
  carryKeep(from: KeepText, to: KeepText): void {
    for (const c of this.cuts(from.id)) if (c.range.start >= to.range.start && c.range.end <= to.range.end) this.cutKeep(to.id, c, c.createdAt);
    if (this.has("links")) this.run("UPDATE OR IGNORE keep_links SET keep_id = ? WHERE keep_id = ?", to.id, from.id);
  }

  /** 앞에 준 글을 다른 요청의 항목에 잇는다(대표가 "지난번 글 그대로"라고 했을 때). 표가 없으면 false. */
  linkKeep(keepId: string, itemId: string, by: string, at = nowIso()): boolean {
    if (!this.has("links")) return false;
    // 새 요청의 일이므로 앞 요청에서 돌려보낸 횟수는 잇지 않는다(다 썼으면 새 요청에서는 한 번도 돌려보내지 못한다).
    if (this.run("INSERT OR IGNORE INTO keep_links (keep_id, item_id, added_by, created_at) VALUES (?, ?, ?, ?)", keepId, itemId, by, at)) this.run("UPDATE keep_texts SET returns = 0 WHERE id = ?", keepId);
    return true;
  }
  /** 이 항목에 이은, 지금 지키는 글. */
  keepsLinked(itemId: string): KeepText[] {
    if (!this.has("links")) return [];
    return this.rows("SELECT k.* FROM keep_links l JOIN keep_texts k ON k.id = l.keep_id AND k.state = 'on' WHERE l.item_id = ? ORDER BY l.created_at, l.rowid", itemId).map(toKeep);
  }
  /** 이 글을 이은 항목(다시 나눠 내린 것은 뺀다). */
  linkedItems(keepId: string): CheckItem[] {
    if (!this.has("links")) return [];
    return this.rows("SELECT i.* FROM keep_links l JOIN request_items i ON i.id = l.item_id AND i.state <> 'replaced' WHERE l.keep_id = ? ORDER BY l.created_at, l.rowid", keepId).map(toItem);
  }
  /** 항목이 새로 생겼다: 같은 대표 말의, 다시 나눠 내렸거나 시킨 말이 아니라고 적은 항목에 이어 둔 글을 옮겨 온다. */
  private moveLinks(kind: ItemSourceKind, sourceId: string, itemId: string): void {
    if (this.has("links")) this.run("UPDATE OR IGNORE keep_links SET item_id = ?1 WHERE item_id IN (SELECT id FROM request_items WHERE source_kind = ?2 AND source_id = ?3 AND id <> ?1 AND state IN ('replaced','not_ask'))", itemId, kind, sourceId);
  }
  /** 이 요청의 보고에서 이 글이 통과한 적이 있는가. 앞 요청에서 통과한 글도 새 요청에 이었으면 처음부터 다시 본다. */
  passedIn(keepId: string, requestId: string | null): boolean {
    return !!requestId && !!this.row("SELECT 1 FROM check_runs WHERE keep_id = ? AND request_id = ? AND place = 'post' AND result = 'pass' LIMIT 1", keepId, requestId);
  }

  /** 이 직원의 마지막 보고에서 이 글이 '아직 남은 항목이 있어' 막지 않고 넘어갔는가. 앞 요청의 글을 이은 항목이면 그 요청의 보고만 본다. */
  leftPartial(keepId: string, memberId: string, requestId?: string | null): boolean {
    const last = this.row(`SELECT detail_json FROM check_runs WHERE keep_id = ? AND member_id = ? AND place = 'post' AND result IN ('pass','shown','not_compared') AND COALESCE(code, '') <> 'answer_only'${requestId === undefined ? "" : " AND request_id IS ?"}
      ORDER BY at DESC, rowid DESC LIMIT 1`, keepId, memberId, ...(requestId === undefined ? [] : [requestId]));
    return !!last && json(last.detail_json).wait === true;
  }

  /** 처음 통과한 때를 적는다(다시 불러도 처음 때가 남는다). */
  keepPassed(id: string, at = nowIso()): void {
    this.run("UPDATE keep_texts SET passed_at = ?, updated_at = ? WHERE id = ? AND passed_at IS NULL", at, at, id);
  }

  /** 이 지시들 가운데 하나에서 낀 문장을 이미 되물었는가(지시 하나에 한 번만 되묻는다). */
  extraAsked(id: string, deliveryIds: readonly string[]): boolean {
    const asked = this.askedExtra(id);
    return deliveryIds.some(d => asked.includes(d));
  }
  /** 낀 문장을 되물었다고 적는다. 돌려보냄과 함께 적으므로 noteReturned 처럼 거래 밖에서 부른다. */
  noteExtraAsked(id: string, deliveryIds: readonly string[], at = nowIso()): void {
    this.requireNoTransaction();
    this.run("UPDATE keep_texts SET asked_extra_json = ?, updated_at = ? WHERE id = ?", JSON.stringify([...new Set([...this.askedExtra(id), ...deliveryIds])]), at, id);
  }
  private askedExtra(id: string): string[] {
    try { return JSON.parse(this.row("SELECT asked_extra_json AS ids FROM keep_texts WHERE id = ?", id)?.ids ?? "[]") as string[]; } catch { return []; }
  }

  /** 대표 말로 풀린 곳을 적는다. nowHash 는 그때 그 자리에 있던 결과 글의 지문(textHash)이라, 결과가 또 바뀌면 풀리지 않는다. */
  addWaiver(input: Omit<KeepWaiver, "createdAt">, at = nowIso()): void {
    this.run(`INSERT OR IGNORE INTO keep_waivers (keep_id, piece_start, piece_end, now_hash, source_kind, source_id, quote_start, quote_end, member_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.keepId, input.piece.start, input.piece.end, input.nowHash, input.sourceKind, input.sourceId, input.quote.start, input.quote.end, input.memberId, at);
  }

  /** 선택지와 바꾼 곳을 적을 표가 있는가. */
  canNotePieces(): boolean { return this.has("pieces"); }
  /** 이 선택지를 고르면 풀 곳을 카드와 함께 적는다(카드를 만드는 거래 안). */
  notePieces(decisionId: string, memberId: string, pieces: readonly { option: string; keepId: string; piece: Range; nowHash: string }[], at = nowIso()): void {
    for (const p of pieces) this.run("INSERT OR IGNORE INTO decision_pieces (decision_id, option_key, keep_id, piece_start, piece_end, now_hash, member_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      decisionId, p.option, p.keepId, p.piece.start, p.piece.end, p.nowHash, memberId, at);
  }
  /** 결재에 답했다(답을 저장하는 거래 안): 고른 선택지에 적어 둔 곳을 푼다. 답을 바꾸면 앞 답으로 푼 것을 지우고 다시 적는다. 적어 둔 것이 없는 결재면 아무것도 하지 않는다. */
  settlePieces(decision: Pick<Decision, "id" | "choice" | "options">): void {
    if (!this.has("pieces")) return;
    const rows = this.rows("SELECT * FROM decision_pieces WHERE decision_id = ?", decision.id);
    if (!rows.length) return;
    this.tx(() => {
      this.dropChoice(decision.id);
      // 같은 곳을 두 번 물었으면 가장 나중에 고른 답이 이긴다: 앞 카드에서 바꿔도 된다고 했어도 이번에 '그대로'면 다시 막는다.
      for (const r of rows) this.run("DELETE FROM keep_waivers WHERE source_kind = 'decision_choice' AND keep_id = ? AND piece_start = ? AND piece_end = ? AND now_hash = ?", r.keep_id, r.piece_start, r.piece_end, r.now_hash);
      const label = decision.options.find(o => o.k === decision.choice)?.label;
      if (label === undefined) return;
      for (const r of rows) if (r.option_key === decision.choice) this.addWaiver({ keepId: r.keep_id, piece: { start: r.piece_start, end: r.piece_end }, nowHash: r.now_hash,
        sourceKind: "decision_choice", sourceId: decision.id, quote: { start: 0, end: label.length }, memberId: r.member_id });
    });
  }
  private dropChoice(decisionId: string): void {
    this.run("DELETE FROM keep_waivers WHERE source_kind = 'decision_choice' AND source_id = ?", decisionId);
  }
  waivers(keepId: string): KeepWaiver[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM keep_waivers WHERE keep_id = ? ORDER BY created_at, rowid", keepId).map(r => ({ keepId: r.keep_id, piece: { start: r.piece_start, end: r.piece_end }, nowHash: r.now_hash,
      sourceKind: r.source_kind, sourceId: r.source_id, quote: { start: r.quote_start, end: r.quote_end }, memberId: r.member_id, createdAt: r.created_at }));
  }

  // ---- 검사 기록과 횟수(4-6) ----
  /** 검사 한 번을 적는다. 세부에 글이 섞여 와도 남지 않는다. */
  record(input: CheckRunInput, at = nowIso()): string {
    const id = newId("cr_");
    this.run(`INSERT INTO check_runs (id, project_id, at, mode, place, member_id, run_id, request_id, file_id, keep_id, result, code, attempt_hash, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, input.projectId, at, input.mode, input.place, input.memberId ?? null, input.runId ?? null, input.requestId ?? null, input.fileId ?? null, input.keepId ?? null, input.result,
      input.code ? safeDetail(input.code) : null, input.attemptHash ?? null, JSON.stringify(safeDetail(input.detail ?? {})));
    return id;
  }

  /**
   * 돌려보냈다(watch 면 '막았을 것'). 한 번 돌려보낼 때 한 번만 부른다: 기록 한 줄과, on 이면 걸린 항목·지킬 글의 returns 를 함께 올린다(watch 는 횟수를 올리지 않는다).
   * 오류를 던지기 전에, 거래 밖에서 부른다. 거래 안에서 부르면 횟수가 되돌려지므로 바로 오류를 낸다.
   */
  noteReturned(input: Omit<CheckRunInput, "result">, because: { itemIds?: readonly string[]; keepIds?: readonly string[] }, at = nowIso()): string {
    this.requireNoTransaction();
    const itemIds = [...new Set(because.itemIds ?? [])], keepIds = [...new Set(because.keepIds ?? [])];
    return this.tx(() => {
      if (input.mode === "on") {
        for (const id of itemIds) this.run("UPDATE request_items SET returns = returns + 1 WHERE id = ?", id);
        for (const id of keepIds) this.run("UPDATE keep_texts SET returns = returns + 1 WHERE id = ?", id);
      }
      return this.record({ ...input, result: "returned", detail: { ...input.detail, ...(itemIds.length ? { itemIds } : {}), ...(keepIds.length ? { keepIds } : {}) } }, at);
    });
  }

  private requireNoTransaction(): void {
    if (this.db.inTransaction) throw new Error("돌려보낸 횟수는 거래 밖에서 적는다");
  }

  /**
   * 실제로 돌려보낸(mode on) 횟수. 직원은 runId(한 턴), PM 완료는 requestId 와 함께 센다.
   * 요청으로 세면 대표의 새 말(덧붙인 글, 결재 메모)이 마지막으로 들어온 뒤의 것만 센다. PM 이 나눈 것은 새 말이 아니다.
   */
  returnedCount(where: { place: CheckPlace; runId?: string; requestId?: string }): number {
    if (!this.available() || (!where.runId && !where.requestId)) return 0;
    return Number(this.row(`SELECT COUNT(*) AS n FROM check_runs WHERE result = 'returned' AND mode = 'on' AND place = ?${where.runId ? " AND run_id = ?" : ""}${where.requestId ? ` AND request_id = ?
      AND at > COALESCE((SELECT MAX(first) FROM (SELECT MIN(created_at) AS first FROM request_items WHERE request_id = ? GROUP BY source_kind, source_id, source_hash)), '')` : ""}`,
      where.place, ...(where.runId ? [where.runId] : []), ...(where.requestId ? [where.requestId, where.requestId] : []))?.n ?? 0);
  }

  /** 이 직원의 완료를 이 실행들에서 마지막으로 돌려보낸(mode on) 때. 없으면 null. */
  lastReturned(memberId: string, runIds: readonly string[]): string | null {
    if (!runIds.length || !this.available()) return null;
    return this.row("SELECT MAX(at) AS at FROM check_runs WHERE member_id = ? AND place = 'post' AND result = 'returned' AND mode = 'on' AND run_id IN (SELECT value FROM json_each(?))", memberId, JSON.stringify(runIds))?.at ?? null;
  }

  /** 이 직원의 앞선 보고가 같은 지문(attemptHash)으로 돌려보내졌는가: 고친 것 없는 되풀이다. */
  returnedBefore(projectId: string, memberId: string, hash: string): boolean {
    if (!this.available()) return false;
    return !!this.row("SELECT 1 FROM check_runs WHERE project_id = ? AND member_id = ? AND attempt_hash = ? AND result = 'returned' AND mode = 'on' LIMIT 1", projectId, memberId, hash);
  }

  /** 검사 기록(최근 것부터). */
  runs(projectId: string, limit = 100): CheckRun[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM check_runs WHERE project_id = ? ORDER BY at DESC, rowid DESC LIMIT ?", projectId, limit).map(toRun);
  }

  // ---- 글자 비교의 결과(5-6·9-1) ----
  /** 이 지킬 글에 '다른 글이 왔다'(other_text)고 이미 되물었는가. 한 번만 되묻는다. */
  otherAsked(keepId: string, projectId: string): boolean {
    return this.available() && !!this.row("SELECT 1 FROM check_runs r, json_each(r.detail_json, '$.other') j WHERE r.project_id = ? AND r.place = 'post' AND r.result = 'returned' AND j.value = ? LIMIT 1", projectId, keepId);
  }

  /** 대표에게 간 자료(보고와 결재 카드)를 지킬 글과 견준 마지막 결과: 지금 지키는 글마다 하나. 검사가 on 일 때 적은 것만이다. */
  private latestTexts(where: string, param: string): CheckRun[] {
    if (!this.available()) return [];
    const last = new Map<string, CheckRun>();
    for (const r of this.rows(`SELECT r.* FROM check_runs r JOIN keep_texts k ON k.id = r.keep_id AND k.state = 'on' WHERE (${where}) AND r.mode = 'on' AND r.place IN ('post','ask') ORDER BY r.at, r.rowid`, param)) {
      // 일부만 끝났거나 답만 한 보고(견주지 않고 넘어간 것)는 앞서 견준 결과를 지우지 않는다. 일부를 견줘 달랐던 것을 고쳤으면 그 결과만 지운다.
      const run = toRun(r), before = last.get(r.keep_id);
      if (!before || !PASSED_OVER.includes(run.code) || (run.detail.same && before.detail.part)) last.set(r.keep_id, run);
    }
    return [...last.values()];
  }
  /** 요청의 대표 말에 든 지킬 글과, 이 요청의 항목에 이은 앞 요청의 글의 마지막 결과. 이은 글은 요청마다 그 요청의 보고에서 견준 것만 준다. */
  requestTexts(requestId: string): CheckRun[] {
    if (this.has("links")) return this.latestTexts(`(r.keep_id IN (SELECT t.id FROM keep_texts t JOIN request_items i ON i.source_kind = t.source_kind AND i.source_id = t.source_id WHERE i.request_id = ?1)
        AND (r.request_id IS NULL OR r.request_id = ?1 OR NOT EXISTS (SELECT 1 FROM keep_links l JOIN request_items i ON i.id = l.item_id WHERE l.keep_id = r.keep_id AND i.request_id = r.request_id)))
      OR (r.request_id = ?1 AND r.keep_id IN (SELECT l.keep_id FROM keep_links l JOIN request_items i ON i.id = l.item_id AND i.state <> 'replaced' WHERE i.request_id = ?1))`, requestId);
    return this.latestTexts("r.keep_id IN (SELECT t.id FROM keep_texts t JOIN request_items i ON i.source_kind = t.source_kind AND i.source_id = t.source_id WHERE i.request_id = ?)", requestId);
  }
  /** 이 자료를 견준 마지막 결과(결재 카드에 붙은 자료). */
  fileTexts(fileId: string): CheckRun[] {
    return this.latestTexts("r.file_id = ?", fileId);
  }

  // ---- 내보내기 ----
  /** 프로젝트의 항목 전부(만든 차례)와 그 대표 말·맡은 직원의 답. 다시 나눠 내린 것도 든다. */
  exportItems(projectId: string): (CheckItem & { quote: string | null; links: ItemLink[] })[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM request_items WHERE project_id = ? ORDER BY created_at, rowid", projectId).map(toItem)
      .map(item => ({ ...item, quote: this.quoteOf(item, Number.POSITIVE_INFINITY), links: this.links(item.id) }));
  }

  // ---- 세션이 받아 간 도구 모양(6-1) ----
  /** GET /agent/tools 가 답할 때 적는다. 표가 없으면 아무것도 하지 않는다. */
  noteToolShape(memberId: string, shape: typeof CHECK_TOOL_SHAPE | "plain", at = nowIso()): void {
    if (!this.available()) return;
    this.run("INSERT INTO agent_tool_shapes (member_id, shape, seen_at) VALUES (?, ?, ?) ON CONFLICT(member_id) DO UPDATE SET shape = excluded.shape, seen_at = excluded.seen_at", memberId, shape, at);
  }
  /**
   * 이 세션이 새 도구 모양을 들고 있는가. 아니면 돌려보내지 않는다(고칠 칸이 없다).
   * 적은 뒤에 세션을 새로 띄웠으면 그 기록은 앞 세션의 것이다: 앞 판으로 되돌린 동안 뜬 세션은 옛 도구를 들고 있고, 앞 판은 이 표를 적지 않는다.
   */
  hasCheckTools(memberId: string): boolean {
    if (!this.available()) return false;
    const row = this.row(`SELECT shape, seen_at, (SELECT MAX(created_at) FROM lifecycle_journal WHERE member_id = ?1 AND intent = 'start' AND phase IN ('started','confirmed','unknown')) AS started
      FROM agent_tool_shapes WHERE member_id = ?1`, memberId);
    return row?.shape === CHECK_TOOL_SHAPE && row.seen_at >= (row.started ?? "");
  }
}

/** 이 컴퓨터의 오늘(YYYY-MM-DD). */
function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const books = new WeakMap<Database, ChecksBook>();

/** 이 저장소의 자동 검사 장부(같은 DB 면 같은 것). */
export function checksBook(store: Pick<Store, "db">): ChecksBook {
  let book = books.get(store.db);
  if (!book) { book = new ChecksBook(store.db); books.set(store.db, book); }
  return book;
}

/** 결재 카드에 붙은 자료를 대표 글과 견준 결과(Decision.textCheck). 글자 비교가 on 이 아니거나 견준 적이 없으면 null. 읽다 고장 나도 카드는 그대로 보인다. */
export function decisionTextCheck(store: Pick<Store, "db" | "secretaryModeOn">, card: { projectId: string; fileId: string | null }): Decision["textCheck"] | null {
  if (!card.fileId) return null;
  try {
    if (projectChecks(store, card.projectId).text !== "on") return null;
    const runs = checksBook(store).fileTexts(card.fileId), compared = runs.filter(r => r.result !== "not_compared"), requestId = (compared[0] ?? runs[0])?.requestId;
    return runs.length ? { diffs: countDiffs(compared), compared: compared.length > 0, ...(requestId ? { requestId } : {}) } : null;
  } catch { return null; }
}

/** 이 프로젝트에서 도는 검사. 비서 모드가 꺼졌으면 둘 다 off 다(도구 목록·지침·답 글까지 0.3.4 와 같다). */
export function projectChecks(store: Pick<Store, "db" | "secretaryModeOn">, projectId: string): CheckSettings {
  return store.secretaryModeOn(projectId) ? checksBook(store).modes() : { items: "off", text: "off" };
}
