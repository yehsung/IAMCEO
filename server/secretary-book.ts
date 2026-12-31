// 0.3.0 비서 모드의 요청 추적판(S4)과 소식 묶음(S5) 저장(.pumasi/secretary/SPEC-0.3.0.md).
// - 표는 db.ts SECRETARY_SCHEMA(판 번호를 올리지 않는 보조 표: owner_requests·owner_request_links·owner_digests·owner_digest_items)다.
// - project-rules.ts 와 같은 방식으로 Store 의 DB 를 쓴다. 쓰기는 부르는 쪽의 Store 트랜잭션 안에서 한다(요청 줄·기록 글·전달이 한 거래).
// - Store 가 바로 부르는 몇 가지(전달이 들어감 → 요청 단계, 결재가 열림·할 일이 생김 → 소식 항목)도 여기 둔다. 이 파일은 store.ts 의 값을 가져오지 않는다
//   (Store 가 이 파일을 가져오므로 순환하지 않게 타입만 쓴다).
// - 요청을 만들고 취소하고, PM 의 owner_notify·팀장 보고를 요청에 잇고, 소식 창을 닫아 비서에게 보내는 흐름은 server/flows/secretary.ts 다.
import type { Database } from "bun:sqlite";
import type { Decision, DecisionItem, Delivery, OwnerRequest, OwnerRequestLink, OwnerRequestList, OwnerRequestStage, OwnerRequestSummary, Todo } from "../shared/types.ts";
import { newId, nowIso, OWNER_REQUEST_COLUMNS } from "./db.ts";
import { PM_LABEL } from "../shared/server-text.ts";
import { itemAnswerText } from "./decision-items.ts";
import { bracketed, normalizeSpace } from "./delivery-text.ts";
import { endWorkBlocks } from "./request-holds.ts";
import type { Store } from "./store.ts";
import { chainDeliveryIds } from "./turn-chain.ts";

/** 비서 요약의 길이 한도. */
export const REQUEST_SUMMARY_MAX = 500;
/** 서버가 복사한 대표 원문(여러 글이면 이어 붙임)의 길이 한도. */
export const REQUEST_QUOTE_MAX = 8000;
/** 한 요청이 근거로 드는 대표 글 수의 한도. */
export const REQUEST_SOURCES_MAX = 5;
/** 끝난 요청을 읽을 때 최근 몇 개까지 싣는가(GET /api/projects/:id/requests). */
export const CLOSED_REQUESTS_LIMIT = 50;
/** 소식 묶음 창: 깨우는 항목이 처음 들어온 때부터 이만큼 모았다가 비서에게 한 번에 보낸다(푸시 완료 묶음과 같은 길이). 대표가 자리를 비웠을 때의 창이다. */
export const DIGEST_WINDOW_MS = 120_000;
/** 0.3.1(C4): 대표가 대화 중(최근 DIGEST_OWNER_ACTIVE_MS 안에 비서 칸에 글을 보냄)이면 깨우는 항목의 창. 맡긴 일의 결과를 12초 안에 전하려는 것이다. */
export const DIGEST_ACTIVE_WINDOW_MS = 10_000;
/** 0.3.1(C4): '대화 중'으로 보는 대표의 마지막 비서 칸 글 나이. */
export const DIGEST_OWNER_ACTIVE_MS = 5 * 60_000;
/** 0.3.1(C4): 급한 항목도 이만큼은 모은다(같은 흐름의 결재 둘·막힘이 몇 초 사이로 오면 한 번에, T08). */
export const DIGEST_URGENT_MS = 3_000;

/** 끝난 단계. 이 단계의 요청은 다시 잇지도 단계를 바꾸지도 않는다. */
export const CLOSED_STAGES: ReadonlySet<OwnerRequestStage> = new Set(["done", "dropped"]);

/**
 * 0.3.4(12-23 실사용: 8시간에 비서 글 44개): PM 의 급하지 않은 알림(owner_quiet)은 모아 두었다가 한 글로 전한다. 결재·막힘·완료·급한 알림은 예전처럼 바로 간다.
 * 대표가 맡긴 요청의 소식은 30분, 그 밖은 2시간이다. 그 사이 다른 소식이 먼저 나가도 함께 싣지 않는다(결재 글이 길어지지 않게).
 */
export const DIGEST_QUIET_MS = 2 * 3_600_000;
export const DIGEST_QUIET_REQUEST_MS = 30 * 60_000;
/** 0.3.4: 대표가 자리를 비운 때 결재 열림을 이만큼 모은다(잇달아 올라온 카드·1분 안에 고쳐 올린 카드를 한 번에). 결재 푸시는 그대로 바로 간다. */
export const DIGEST_DECISION_AWAY_MS = 60_000;
/** 0.3.4: 같은 글의 팀원 경고를 이 안에 다시 전하지 않는다(12-23 실사용: 23분 사이에 같은 경고 둘). 고친 뒤 다시 난 오류를 놓치지 않게 짧게 둔다. */
export const MEMBER_ALERT_REPEAT_MS = 3_600_000;

/**
 * 소식 항목 종류.
 * - decision_opened: 모드 프로젝트에서 결재 카드가 열림(급함). owner_notify: PM 의 대표 알림(막힘·결재는 급함).
 * - request_done·request_blocked(급함): 요청이 끝남·막힘. todo_created: 대표 할 일이 생김.
 * - owner_quiet(0.3.4): PM 의 급하지 않은 알림. 모아 두었다가 한 글로 전한다.
 * - owner_direct: 대표가 비상구로 PM·팀장에게 직접 보낸 글(깨우지 않음, 참고만). member_alert: 팀장·PM 이 오류·한도·로그인으로 멈춤·일이 끊김.
 */
export type DigestItemKind = "decision_opened" | "owner_notify" | "owner_quiet" | "request_done" | "request_blocked" | "todo_created" | "owner_direct" | "member_alert";
export interface DigestItemInput {
  kind: DigestItemKind;
  /** 깨우는 항목. 깨우지 않는 항목만 있으면 창을 열지 않고 다음 창에 얹힌다. */
  wake: boolean;
  /** 급한 항목: 창을 지금 닫는다(곧바로 비서에게 간다). */
  urgent?: boolean;
  /** 0.3.4: 자리를 비운 대표에게 급한 항목을 이만큼(ms) 더 모은다(결재 열림: 잇달아 올라온 카드를 한 번에). 대화 중이면 DIGEST_URGENT_MS 그대로. */
  awayMs?: number;
  refType?: string | null;
  refId?: string | null;
  requestId?: string | null;
  /** 비서에게 가는 한 줄(AI 에게 주는 글). 부르는 쪽이 한 줄로 만든다. */
  text: string;
  /** 0.3.5: 이 줄의 길이 한도(기본 600). 끝에 남은 항목 수를 붙인 소식이 그 앞에서 잘리지 않게 한다. */
  max?: number;
}
export interface DigestItem extends Required<Omit<DigestItemInput, "urgent" | "awayMs" | "max">> { seq: number; createdAt: string;
  /** 0.5.0: 비서가 말하지 못하는 동안 서버가 이미 알림으로 보낸 때. 이 항목으로는 비서를 깨우지 않는다. */
  alertedAt: string | null }
/** 비서가 대표에게 전해야 할 항목인가. 이미 알림으로 간 것은 참고로만 싣는다. */
export const toTell = (item: Pick<DigestItem, "wake" | "alertedAt">): boolean => item.wake && !item.alertedAt;
export interface DigestWindow {
  id: string;
  projectId: string;
  secretaryId: string | null;
  state: "open" | "sent";
  openedAt: string;
  /** 깨우는 항목이 정한 닫는 때. 깨우지 않는 항목만 있으면 null. */
  closesAt: string | null;
  sentAt: string | null;
  deliveryId: string | null;
}

type Row = Record<string, any>;

function json<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function toWindow(r: Row): DigestWindow {
  return { id: r.id, projectId: r.project_id, secretaryId: r.secretary_id ?? null, state: r.state, openedAt: r.opened_at, closesAt: r.closes_at ?? null, sentAt: r.sent_at ?? null, deliveryId: r.delivery_id ?? null };
}

function toItem(r: Row): DigestItem {
  return { seq: r.seq, kind: r.kind, wake: !!r.wake, refType: r.ref_type ?? null, refId: r.ref_id ?? null, requestId: r.request_id ?? null, text: r.text, createdAt: r.created_at, alertedAt: r.alerted_at ?? null };
}

/** 한 줄로 줄이고 max 글자에서 자른다(잘렸으면 '…'). */
export function clipLine(text: string, max: number): string {
  const line = normalizeSpace(text);
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : line;
}
/** 보고에서 아직 해 보지 않은 것을 적은 대목. 보고 형식대로 굵은 제목으로 적기도 하고 문장으로만 적기도 한다. */
const NOT_DONE_HEAD = /(?:아직인|(?:아직 )?(?:안 해 ?본|안 된|못 해 ?본|확인 못 한|해 ?보지 (?:못한|않은)|확인하지 (?:못한|않은)|하지 (?:못한|않은)|남은)) (?:것|일|고장)|한계:|\bnot (?:yet )?(?:tested|verified|checked)\b/i;
const NOT_DONE_SAID = /안 해 ?봤|못 해 ?봤|해 ?보지 (?:못했|않았)|확인(?:하지|은) (?:못했|않았|아직)|아직 확인/;
/** 보고를 앞에서부터 줄이되, 잘린 쪽에 '안 해 본 것'이 있으면 그 대목도 남긴다. 앞만 실으면 확인하지 않은 일을 확인했다고 말하게 된다. */
export function clipReport(text: string, max: number, rest: number = 160): string {
  const line = normalizeSpace(text), chars = Array.from(line);
  if (chars.length <= max) return line;
  const head = chars.slice(0, max).join(""), tail = chars.slice(max).join("");
  const title = NOT_DONE_HEAD.exec(tail)?.index, said = NOT_DONE_SAID.exec(tail)?.index;
  // 문장으로만 적었으면 그 문장(글머리)의 처음부터 싣는다.
  const from = title ?? (said === undefined ? undefined : Math.max(0, ...[". ", " - ", "** "].map(mark => { const i = tail.lastIndexOf(mark, said); return i < 0 ? 0 : i + mark.length; })));
  return from === undefined ? `${head}…` : `${head}… ${clipLine(tail.slice(from), rest)}`;
}

export class SecretaryBook {
  private ready: boolean | null = null;
  private extraColumns: boolean | null = null;
  /**
   * 0.3.1(R2): 요청 줄이 실제로 바뀐 뒤(insert·단계·링크·보고·전달·답 글·결과 글·덧붙임) 부른다. Store 가 생성자에서 이어
   * (Store.noteSecretaryChanged) 모드가 켜진 프로젝트에만 커밋 뒤 project 사건을 한 번 낸다. 없으면(시험의 맨 책) 아무것도 하지 않는다.
   */
  onChange: ((projectId: string) => void) | null = null;
  constructor(private readonly db: Database) {}

  /** 0.3.1: 요청 줄의 덧열(reply_message_id·result_message_id·amended_at)이 있는가. 없으면(이주만 돈 시험 DB) 그 칸을 쓰지도 싣지도 않는다. */
  hasExtraColumns(): boolean {
    if (this.extraColumns === true) return true;
    if (!this.available()) return false;
    const columns = new Set(this.db.query<{ name: string }, []>("PRAGMA table_info(owner_requests)").all().map(c => c.name));
    this.extraColumns = OWNER_REQUEST_COLUMNS.every(([column]) => columns.has(column));
    return this.extraColumns;
  }

  private changed(projectId: string | null | undefined): void {
    if (projectId) this.onChange?.(projectId);
  }

  /** 0.3.5: 요청의 항목(server/checks/book.ts)이 바뀌었다. 요청 줄이 바뀐 것과 같은 길로 요청판을 갱신한다(updated_at 을 올리고 onChange). 끝난 요청도 같다. */
  touch(requestId: string, at = nowIso()): void {
    if (!this.available()) return;
    if (this.run("UPDATE owner_requests SET updated_at = MAX(updated_at, ?) WHERE id = ?", at, requestId) > 0) this.changed(this.projectOf(requestId));
  }

  private projectOf(requestId: string): string | null {
    return this.row("SELECT project_id FROM owner_requests WHERE id = ?", requestId)?.project_id ?? null;
  }

  /**
   * 표가 있는가(openDb 가 열 때마다 만든다. 이주만 돌린 시험 DB 에는 없다: 그때 요청·소식은 남지 않는다). 처음 한 번만 본다
   * (전달이 들어갈 때마다 부르므로 매번 sqlite_schema 를 읽지 않는다).
   */
  available(): boolean {
    if (this.ready !== null) return this.ready;
    const names = this.db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_requests','owner_request_links','owner_digests','owner_digest_items')").all();
    this.ready = names.length === 4;
    return this.ready;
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

  // ---- 요청(S4) ----
  insertRequest(input: { id?: string; projectId: string; sourceMessageIds: string[]; secretaryId: string | null; pmId: string | null; summary: string; quote: string; note: string | null; recordMessageId: string | null; deliveryId: string | null; at?: string }): string {
    const id = input.id ?? newId("rq_");
    const at = input.at ?? nowIso();
    this.run(`INSERT INTO owner_requests (id, project_id, source_message_id, source_message_ids_json, secretary_id, pm_id, summary, quote, note, stage, stage_at, created_at, updated_at, record_message_id, delivery_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ?, ?)`,
      id, input.projectId, input.sourceMessageIds[0], JSON.stringify(input.sourceMessageIds), input.secretaryId, input.pmId, input.summary, input.quote, input.note, at, at, at, input.recordMessageId, input.deliveryId);
    this.changed(input.projectId);
    return id;
  }

  /** 같은 첫 대표 글로 만든 요청(같은 글로 다시 부르면 같은 요청이다). */
  requestIdBySource(projectId: string, sourceMessageId: string): string | null {
    return this.row("SELECT id FROM owner_requests WHERE project_id = ? AND source_message_id = ?", projectId, sourceMessageId)?.id ?? null;
  }

  /** 이 대표 글을 근거(첫 글이든 뒤 글이든)로 든 요청. 비서가 이미 PM 에게 넘긴 글인지 볼 때 쓴다. 여럿이면 열린 것이 먼저다. 표가 없으면 null. */
  requestIdContaining(projectId: string, messageId: string): string | null {
    if (!this.available()) return null;
    return this.row("SELECT id FROM owner_requests WHERE project_id = ? AND (source_message_id = ? OR EXISTS (SELECT 1 FROM json_each(source_message_ids_json) WHERE value = ?)) ORDER BY stage IN ('done','dropped'), created_at, rowid LIMIT 1",
      projectId, messageId, messageId)?.id ?? null;
  }

  /** 이 대표 글을 근거로 든 요청 전부(만든 차례). 한 글로 두 요청을 함께 손보면 둘 다 그 글을 근거로 든다. */
  requestIdsContaining(projectId: string, messageId: string): string[] {
    if (!this.available()) return [];
    return this.db.query<{ id: string }, [string, string, string]>("SELECT id FROM owner_requests WHERE project_id = ? AND (source_message_id = ? OR EXISTS (SELECT 1 FROM json_each(source_message_ids_json) WHERE value = ?)) ORDER BY created_at, rowid")
      .all(projectId, messageId, messageId).map(row => row.id);
  }

  request(id: string): OwnerRequest | null {
    if (!this.available()) return null;
    const row = this.row("SELECT * FROM owner_requests WHERE id = ?", id);
    return row ? this.toRequest(row) : null;
  }

  /** 이 전달들 가운데 PM 에게 넣은 request 전달로 만든, 아직 끝나지 않은 요청(PM 의 지금 턴에 실린 요청). 만든 차례. */
  openRequestsByDeliveries(projectId: string, deliveryIds: readonly string[]): OwnerRequest[] {
    if (!deliveryIds.length || !this.available()) return [];
    return this.rows(`SELECT * FROM owner_requests WHERE project_id = ? AND delivery_id IN (SELECT value FROM json_each(?)) AND stage NOT IN ('done','dropped') ORDER BY created_at, rowid`,
      projectId, JSON.stringify(deliveryIds)).map(r => this.toRequest(r));
  }

  /**
   * 단계를 바꾼다. note 를 주면 close_note 도 바꾼다(막힌 까닭·끝낸 말·취소 까닭). done·dropped 는 closed_at 을 적는다. 끝난 요청은 바꾸지 않는다.
   * 바꿨으면 true.
   */
  setStage(id: string, stage: OwnerRequestStage, note?: string | null, at = nowIso()): boolean {
    const closed = CLOSED_STAGES.has(stage);
    const done = this.run(`UPDATE owner_requests SET stage = ?, stage_at = CASE WHEN stage = ? THEN stage_at ELSE ? END, updated_at = ?,
        closed_at = CASE WHEN ? THEN ? ELSE NULL END, close_note = CASE WHEN ? THEN ? ELSE close_note END
      WHERE id = ? AND stage NOT IN ('done','dropped')`,
      stage, stage, at, at, closed ? 1 : 0, at, note !== undefined ? 1 : 0, note ?? null, id) > 0;
    if (done) this.changed(this.projectOf(id));
    return done;
  }

  /**
   * 0.3.1(재실측 문제 5): 끝난(done) 요청을 다시 연다(끝난 지 몇 분 안에 대표가 조건을 덧붙임). 단계는 'PM 접수'(덧붙임 전달을 PM 이 받아 보충 지시로 반영한다),
   * 끝난 때·끝낸 말·결과 글을 비운다. 취소한(dropped) 요청은 열지 않는다. 열었으면 true.
   */
  reopen(id: string, at = nowIso()): boolean {
    const done = this.run(`UPDATE owner_requests SET stage = 'accepted', stage_at = ?, updated_at = ?, closed_at = NULL, close_note = NULL WHERE id = ? AND stage = 'done'`, at, at, id) > 0;
    if (!done) return false;
    if (this.hasExtraColumns()) this.run("UPDATE owner_requests SET result_message_id = NULL WHERE id = ?", id);
    this.changed(this.projectOf(id));
    return true;
  }

  /**
   * 0.3.1(R2): 요청을 끝내거나 막힘으로 알린 글(PM 의 owner_notify 기록 글, 막힘을 보고한 팀장 글). 다시 맡겨 끝나면 새 글로 바뀐다.
   * 요청판의 '결과 보기'가 이 글로 간다(OwnerRequest.resultMessageId, done·blocked 일 때만 싣는다).
   */
  setResultMessage(id: string, messageId: string): void {
    if (!this.hasExtraColumns()) return;
    if (this.run("UPDATE owner_requests SET result_message_id = ? WHERE id = ? AND result_message_id IS NOT ?", messageId, id, messageId) > 0) this.changed(this.projectOf(id));
  }

  /**
   * 0.3.1(R2·C3): 요청을 맡긴 턴에 비서가 대표에게 한 답 글(post·request.reply·턴 끝 답 글, 따로 말하지 않았으면 서버의 '넘겼습니다' 확인 글).
   * 앱이 그 글 아래에 요청 카드를 붙인다. 이미 있으면 그대로 둔다(첫 답이 '맡겼어요' 글이다). 적었으면 true.
   */
  setReplyMessage(id: string, messageId: string): boolean {
    if (!this.hasExtraColumns()) return false;
    const done = this.run("UPDATE owner_requests SET reply_message_id = ? WHERE id = ? AND reply_message_id IS NULL", messageId, id) > 0;
    if (done) this.changed(this.projectOf(id));
    return done;
  }

  /** 0.3.2: 이 요청이 앞 요청을 되돌리는 것이라고 적는다(비서의 create + request_id). */
  setReverts(id: string, revertedId: string): void {
    if (!this.hasExtraColumns()) return;
    this.run("UPDATE owner_requests SET reverts_request_id = ? WHERE id = ?", revertedId, id);
  }

  /** 0.3.2: 이 요청이 되돌린 앞 요청 가운데 아직 '보고됨'(PM 정리만 남음)인 것. 다시 일하는 중이거나 이미 끝난 요청은 null. */
  revertedLeftOpen(id: string): string | null {
    if (!this.hasExtraColumns()) return null;
    return this.row(`SELECT a.id FROM owner_requests b JOIN owner_requests a ON a.id = b.reverts_request_id AND a.project_id = b.project_id
      WHERE b.id = ? AND a.stage = 'reported'`, id)?.id ?? null;
  }

  /** 0.3.1: PM 에게 넣은 이 request 전달로 만든 요청(배정 확인 글을 답 글로 이을 때). 표가 없으면 빈 목록. */
  requestsByDelivery(deliveryId: string): string[] {
    if (!this.available()) return [];
    return this.rows("SELECT id FROM owner_requests WHERE delivery_id = ?", deliveryId).map(r => r.id as string);
  }

  /** 0.3.1: 이 비서가 since 뒤에 만든, 아직 답 글이 없는 요청(만든 차례). 비서의 답 글을 그 턴의 요청에 이을 때 쓴다. */
  requestsAwaitingReply(secretaryId: string, since: string): string[] {
    if (!this.hasExtraColumns()) return [];
    return this.rows("SELECT id FROM owner_requests WHERE secretary_id = ? AND created_at >= ? AND reply_message_id IS NULL ORDER BY created_at, rowid", secretaryId, since).map(r => r.id as string);
  }

  /** 0.3.1(R2·C2): 대표가 조건을 덧붙였다(request action amend). 요청 카드의 '조건 바뀜 hh:mm'. 끝난 요청은 바꾸지 않는다. 바꿨으면 true. */
  markAmended(id: string, at = nowIso()): boolean {
    if (!this.hasExtraColumns()) return false;
    const done = this.run("UPDATE owner_requests SET amended_at = ?, updated_at = ? WHERE id = ? AND stage NOT IN ('done','dropped')", at, at, id) > 0;
    if (done) this.changed(this.projectOf(id));
    return done;
  }

  /**
   * 0.3.1(C2): 덧붙인 대표 글을 요청의 근거에 더한다(근거 목록 끝, 원문 사본은 빈 줄 하나 뒤에 이어 붙이고 REQUEST_QUOTE_MAX 에서 앞을 남긴다).
   * 그 글로 다시 create 하면 이 요청을 돌려주고(requestIdContaining), requests 의 대표 원문에 덧붙인 말도 보인다. 끝난 요청은 바꾸지 않는다.
   */
  addSources(id: string, messageIds: readonly string[], quote: string, at = nowIso()): boolean {
    const row = this.row("SELECT source_message_ids_json, source_message_id, quote, project_id FROM owner_requests WHERE id = ? AND stage NOT IN ('done','dropped')", id);
    if (!row) return false;
    const ids = json<string[]>(row.source_message_ids_json, [row.source_message_id]);
    const next = [...ids, ...messageIds.filter(m => !ids.includes(m))];
    const joined = [row.quote ?? "", quote].filter(Boolean).join("\n\n");
    const chars = Array.from(joined);
    const clipped = chars.length > REQUEST_QUOTE_MAX ? `${chars.slice(0, REQUEST_QUOTE_MAX).join("")}…` : joined;
    this.run("UPDATE owner_requests SET source_message_ids_json = ?, quote = ?, updated_at = ? WHERE id = ?", JSON.stringify(next), clipped, at, id);
    this.changed(row.project_id);
    return true;
  }

  /**
   * 0.4.0: 덧붙임만 취소했다. 그 덧붙임으로 더해진 근거 글과 원문 사본에서 그 글의 토막을 빼고, '조건 바뀜'을 남은 덧붙임의 때(없으면 지움)로 돌린다.
   * 뺀 글은 다른 요청의 근거로 다시 쓸 수 있다. 원문 사본이 잘려 그 토막이 없으면 사본은 그대로 둔다.
   */
  removeAmendment(id: string, messageIds: readonly string[], quotes: readonly string[], amendedAt: string | null, at = nowIso()): void {
    const row = this.row("SELECT source_message_ids_json, source_message_id, quote, project_id FROM owner_requests WHERE id = ? AND stage NOT IN ('done','dropped')", id);
    if (!row || !this.hasExtraColumns()) return;
    const ids = json<string[]>(row.source_message_ids_json, [row.source_message_id]).filter(m => m === row.source_message_id || !messageIds.includes(m));
    let whole = (row.quote ?? "") as string;
    // 앞부분만 같은 다른 글을 자르지 않게, 토막이 통째로 끝나는 자리(끝이나 빈 줄 앞)만 본다. 덧붙임은 뒤에 이어 붙이므로 뒤에서부터 찾는다.
    for (const quote of quotes) for (let at = whole.length; (at = whole.lastIndexOf(`\n\n${quote}`, at)) > 0; at--) {
      const rest = whole.slice(at + quote.length + 2);
      if (!rest || rest.startsWith("\n\n")) { whole = whole.slice(0, at) + rest; break; }
    }
    this.run("UPDATE owner_requests SET source_message_ids_json = ?, quote = ?, amended_at = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(ids), whole, amendedAt, at, id);
    this.changed(row.project_id);
  }

  /**
   * 0.3.1(R2): 요청판 요약(Project.secretary.requests). 끝나지 않은 요청 수·막힌 요청 수·가장 늦은 updated_at. 표가 없으면 null.
   * 앱은 updatedAt 이 바뀌면 목록을 다시 읽는다.
   */
  summary(projectId: string): OwnerRequestSummary | null {
    if (!this.available()) return null;
    const row = this.row(`SELECT COALESCE(SUM(stage NOT IN ('done','dropped')), 0) AS open, COALESCE(SUM(stage = 'blocked'), 0) AS blocked, MAX(updated_at) AS updated_at
      FROM owner_requests WHERE project_id = ?`, projectId);
    return { open: Number(row?.open ?? 0), blocked: Number(row?.blocked ?? 0), updatedAt: row?.updated_at ?? null };
  }

  /**
   * 이 직원(PM)이 since 뒤에 owner_notify 를 남겼는가(그 기록 글을 가리키는 소식 항목이 있다). requestId 를 주면 그 요청을 든 owner_notify 만 센다.
   * PM 의 post 는 팀 소식에만 남아 대표에게 가지 않으므로, 요청을 받은 PM 턴의 처리 판정은 이것으로 한다(Orchestrator.requestMissingReport).
   */
  notifiedSince(projectId: string, memberId: string, since: string, requestId?: string | null): boolean {
    if (!this.available()) return false;
    return !!this.row(`SELECT 1 FROM messages m WHERE m.project_id = ? AND m.member_id = ? AND m.at >= ?
        AND EXISTS (SELECT 1 FROM owner_digest_items i WHERE i.ref_type = 'message' AND i.ref_id = m.id AND i.kind IN ('owner_notify','owner_quiet','request_done','request_blocked')${requestId ? " AND i.request_id = ?" : ""})
      LIMIT 1`, projectId, memberId, since, ...(requestId ? [requestId] : []));
  }

  /**
   * 끝난 요청에 PM 의 owner_notify 가 되풀이로 왔는가(Flows.ownerNotify). 되풀이면 앞서 남긴 그 요청의 알림 글 id, 아니면 null.
   * done 은 owner_notify(완료)로 끝나니 그 뒤의 알림은 모두 되풀이다(앞 글 = 그 요청의 마지막 알림). dropped 는 비서의 취소로 끝나고 PM 이 정리 결과를
   * owner_notify 로 한 번 남긴다(취소 전달 글의 '할 일'): 끝난 뒤 그 요청을 든 알림이 이미 있을 때만 되풀이다. 열린 요청이면 null.
   */
  closedNoticeOf(request: Pick<OwnerRequest, "id" | "stage" | "closedAt">): string | null {
    if (!this.available() || (request.stage !== "done" && request.stage !== "dropped")) return null;
    const since = request.stage === "dropped" ? request.closedAt ?? "" : "";
    return this.row(`SELECT ref_id FROM owner_digest_items WHERE request_id = ? AND ref_type = 'message' AND created_at >= ? AND kind IN ('owner_notify','owner_quiet','request_done','request_blocked')
      ORDER BY created_at DESC, seq DESC LIMIT 1`, request.id, since)?.ref_id
      // 0.3.2: 되돌리기가 끝나며 서버가 함께 끝낸 요청은 제 소식이 없다. 뒤늦은 완료가 '끝' 소식을 또 만들지 않게 결과 글을 앞 글로 본다.
      ?? (request.stage === "done" && this.hasExtraColumns() ? this.row("SELECT result_message_id FROM owner_requests WHERE id = ?", request.id)?.result_message_id ?? null : null);
  }

  /** 이 팀장 보고 글들로 '보고됨'(이어진 팀장 일이 모두 완료)이 되어 아직 그 단계에 있는 요청(만든 차례). PM 이 owner_notify 로 끝내야 한다. */
  reportedRequestsByReports(projectId: string, reportMessageIds: readonly string[]): string[] {
    if (!reportMessageIds.length || !this.available()) return [];
    return this.rows(`SELECT DISTINCT r.id, r.created_at FROM owner_requests r JOIN owner_request_links l ON l.request_id = r.id
      WHERE r.project_id = ? AND r.stage = 'reported' AND l.report_message_id IN (SELECT value FROM json_each(?)) ORDER BY r.created_at, r.id`,
      projectId, JSON.stringify(reportMessageIds)).map(r => r.id as string);
  }

  /** 이 전달들(직원에게 넣은 지시, PM 에게 넣은 요청과 팀장의 보고)이 다루는 열린 요청. */
  openRequestsOf(deliveryIds: readonly string[]): string[] {
    if (!deliveryIds.length || !this.available()) return [];
    return this.rows(`SELECT r.id FROM owner_requests r WHERE r.stage NOT IN ('done','dropped') AND (r.delivery_id IN (SELECT value FROM json_each(?1))
      OR EXISTS (SELECT 1 FROM owner_request_links l WHERE l.request_id = r.id AND (l.delivery_id IN (SELECT value FROM json_each(?1))
        OR l.report_message_id IN (SELECT d.ref_id FROM deliveries d WHERE d.id IN (SELECT value FROM json_each(?1)) AND d.kind = 'report' AND d.ref_type = 'message'))))`, JSON.stringify(deliveryIds)).map(r => r.id as string);
  }

  /**
   * 팀장 지시를 요청에 잇는다. 다시 맡겼으면(받음·들어감·팀장 완료·막힘) '맡김'으로 돌린다. 진행 중이면 그대로 둔다.
   * 0.3.1(R2): 링크를 새로 넣었으면 단계가 그대로여도 updated_at 을 올린다(요청판 요약의 '바뀐 때'가 두 번째 지시도 잡게).
   */
  addLink(requestId: string, deliveryId: string, memberId: string, at = nowIso()): void {
    const linked = this.run("INSERT OR IGNORE INTO owner_request_links (request_id, delivery_id, member_id, created_at) VALUES (?, ?, ?, ?)", requestId, deliveryId, memberId, at) > 0;
    const staged = this.run(`UPDATE owner_requests SET stage = 'assigned', close_note = CASE WHEN stage = 'blocked' THEN NULL ELSE close_note END, stage_at = ?, updated_at = ? WHERE id = ? AND stage IN ('received','accepted','reported','blocked')`, at, at, requestId) > 0;
    if (linked && !staged) this.run("UPDATE owner_requests SET updated_at = ? WHERE id = ? AND stage NOT IN ('done','dropped')", at, requestId);
    if (linked || staged) this.changed(this.projectOf(requestId));
  }

  /** 이 전달들에 이어진 요청 링크(그 팀장 것만 고르는 것은 부르는 쪽). */
  linksByDeliveries(deliveryIds: readonly string[]): { requestId: string; deliveryId: string; memberId: string; reportedKind: string | null }[] {
    if (!deliveryIds.length || !this.available()) return [];
    return this.rows("SELECT * FROM owner_request_links WHERE delivery_id IN (SELECT value FROM json_each(?)) ORDER BY rowid", JSON.stringify(deliveryIds))
      .map(r => ({ requestId: r.request_id, deliveryId: r.delivery_id, memberId: r.member_id, reportedKind: r.reported_kind ?? null }));
  }

  /**
   * 0.3.0 팀장별 작업본(W10·W11): 이 팀장에게 이은 링크의 요청 id 와 이은 때(ISO, 링크마다). 표가 없으면 빈 목록.
   * '지난 반영 뒤' 를 가르는 시각 비교는 부르는 쪽이 ms 로 바꿔 한다(§12-7: ISO 글자와 ms 정수를 섞지 않는다).
   * entered 는 그 지시가 팀장에게 들어갔는가, enteredAt 은 들어간 때다. 기다리는 중이고 넣으려 한 적이 없거나 거둔 지시만 들어가지 않은 것이고,
   * 넣었는지 모르는 지시는 들어간 것으로 본다(그때는 enteredAt 이 null).
   */
  memberLinks(memberId: string): { requestId: string; createdAt: string; entered: boolean; enteredAt: string | null }[] {
    if (!this.available()) return [];
    return this.rows(`SELECT l.request_id, l.created_at, d.delivered_at,
        CASE WHEN d.status IN ('queued','held') OR d.status = 'failed' AND EXISTS (SELECT 1 FROM delivery_recovery r WHERE r.delivery_id = d.id AND r.reason = 'withdrawn')
          THEN EXISTS (SELECT 1 FROM delivery_dispatch_items i JOIN delivery_dispatches x ON x.id = i.dispatch_id WHERE i.delivery_id = d.id AND x.transport_state IN ('write_started','accepted','unknown'))
          ELSE 1 END AS entered
      FROM owner_request_links l LEFT JOIN deliveries d ON d.id = l.delivery_id WHERE l.member_id = ? ORDER BY l.created_at, l.rowid`, memberId)
      .map(r => ({ requestId: r.request_id as string, createdAt: r.created_at as string, entered: !!r.entered, enteredAt: r.delivered_at ?? null }));
  }

  /** 링크에 그 팀장의 완료·막힘 보고를 적는다(같은 지시에 다시 보고하면 마지막 것이 남는다). */
  markLink(requestId: string, deliveryId: string, kind: "완료" | "막힘", messageId: string, at = nowIso()): void {
    this.run("UPDATE owner_request_links SET reported_kind = ?, reported_at = ?, report_message_id = ? WHERE request_id = ? AND delivery_id = ?", kind, at, messageId, requestId, deliveryId);
    this.run("UPDATE owner_requests SET updated_at = ? WHERE id = ?", at, requestId);
    this.changed(this.projectOf(requestId));
  }

  /**
   * 전달이 들어갔다(Store.setDeliveryStatus → delivered). PM 의 request 전달이면 받음 → 접수, 이어진 팀장 지시면 → 진행.
   * 0.3.1(R2): live(모드가 켜진 프로젝트)면 이어진 열린 요청의 updated_at 도 올린다(단계가 그대로인 두 번째 지시의 들어감도 요청판이 알게).
   * 꺼진 프로젝트(예전에 이은 지시가 끈 뒤에 들어감)는 0.3.0 과 같은 쓰기만 한다.
   */
  delivered(d: Pick<Delivery, "id" | "kind"> & Partial<Pick<Delivery, "projectId">>, at = nowIso(), live = false, answered: (memberId: string) => Iterable<string> = () => []): void {
    let changed = false;
    if (d.kind === "request") {
      changed = this.run("UPDATE owner_requests SET stage = 'accepted', stage_at = ?, updated_at = ? WHERE delivery_id = ? AND stage = 'received'", at, at, d.id) > 0;
    } else if (d.kind === "instruction") {
      changed = this.run(`UPDATE owner_requests SET stage = 'in_progress', stage_at = ?, updated_at = ?
        WHERE id IN (SELECT request_id FROM owner_request_links WHERE delivery_id = ?) AND stage IN ('received','accepted','assigned')`, at, at, d.id) > 0;
      if (live) changed = this.run(`UPDATE owner_requests SET updated_at = ?
        WHERE id IN (SELECT request_id FROM owner_request_links WHERE delivery_id = ?) AND stage NOT IN ('done','dropped') AND updated_at < ?`, at, d.id, at) > 0 || changed;
    }
    // 0.3.2 점검: 막힘을 보고한 팀장에게 결재 답이 들어갔다 = 그 요청의 일이 다시 돈다. 그대로 두면 판이 옛 까닭으로 계속 '막힘'이다.
    // 그 팀장이 막힌 요청이 둘 이상이면 어느 것의 답인지 모르므로 두지 않는다(PM 이 정한다).
    // 0.5.0: 그 결재를 연 실행(과 그 앞 실행)에 막힌 요청의 지시가 실렸을 때만 푼다. 다른 일을 하다 물은 결재의 답은 막힌 일을 풀지 않는다.
    // 0.5.1: 풀 것이 없어도 그 직원이 이어 가는 일의 요청은 updated_at 을 올린다. 다시 시작한 일이 앱에 '하는 중'으로 돌아온다(OwnerRequest.tasks 의 doing).
    else if (d.kind === "answer" && live) {
      const member = this.row("SELECT member_id AS id FROM deliveries WHERE id = ?", d.id)?.id as string | undefined;
      const work = member ? [...answered(member)] : [], going = [...new Set(this.linksByDeliveries(work).map(link => link.requestId))], blocked = member ? this.blockedOf(member) : [];
      if (going.length) changed = this.run(`UPDATE owner_requests SET updated_at = ?
        WHERE id IN (SELECT value FROM json_each(?)) AND stage NOT IN ('done','dropped') AND updated_at < ?`, at, JSON.stringify(going), at) > 0;
      if (blocked.length === 1 && going.includes(blocked[0]!)) changed = this.run("UPDATE owner_requests SET stage = 'in_progress', stage_at = ?, updated_at = ?, close_note = NULL WHERE id = ? AND stage = 'blocked'", at, at, blocked[0]!) > 0 || changed;
      // 0.5.1: 그 지시에 든 일의 막힘도 푼다. 요청이 여럿이어도 어느 지시의 답인지는 안다.
      const ref = this.row("SELECT ref_id AS id FROM deliveries WHERE id = ?", d.id)?.id as string | null | undefined;
      // 항목 하나씩 답한 전달의 ref 는 '결재/때'다(decision-items.ts partialRef).
      for (const id of member ? endWorkBlocks({ db: this.db }, member, work, at, { decisionId: ref?.split("/")[0] ?? null }) : []) this.touch(id, at);
    }
    if (changed) this.changed(d.projectId ?? null);
  }

  /** 이 팀장이 막힘을 보고한 열린 요청(결재 답을 받아 다시 도는 것 포함, reopened 이면 그것만). */
  blockedOf(memberId: string, stage: "blocked" | "open" = "blocked"): string[] {
    return this.rows(`SELECT DISTINCT r.id AS id FROM owner_requests r JOIN owner_request_links l ON l.request_id = r.id
      WHERE l.member_id = ? AND l.reported_kind = '막힘' AND ${stage === "blocked" ? "r.stage = 'blocked'" : "r.stage NOT IN ('done','dropped')"}`, memberId).map(r => r.id as string);
  }

  /** 0.5.1: 이 팀장이 맡아 아직 완료를 보고하지 않은 열린 요청. */
  unreportedOf(memberId: string): string[] {
    return !this.available() ? [] : this.rows(`SELECT DISTINCT r.id AS id FROM owner_requests r JOIN owner_request_links l ON l.request_id = r.id
      WHERE l.member_id = ? AND COALESCE(l.reported_kind, '') <> '완료' AND r.stage NOT IN ('done','dropped')`, memberId).map(r => r.id as string);
  }

  /**
   * 0.3.1(재실측 문제 19): 이 요청에 대표가 마지막으로 덧붙인 조건(판 요약의 '덧붙임 hh:mm 내용' 줄). 처음 넘길 때의 근거 글은 PM 에게 넣은 요청 전달에
   * 적힌 글 번호(`#msg_…` 줄)로 가르고, 그 뒤 근거에 더해진 글 가운데 마지막 것을 돌려준다. 덧붙임이 없거나 처음 전달을 읽지 못하면 null.
   */
  lastAmendment(request: Pick<OwnerRequest, "id" | "sourceMessageIds" | "amendedAt">): { at: string; text: string } | null {
    const first = request.amendedAt ? this.firstSources(request.id) : null;
    if (!first) return null;
    const added = request.sourceMessageIds.filter(id => !first.has(id));
    for (const id of [...added].reverse()) {
      const row = this.row("SELECT at, body, title FROM messages WHERE id = ?", id);
      const text = row ? String(row.body ?? "").trim() || String(row.title ?? "").trim() : "";
      if (row && text) return { at: row.at as string, text };
    }
    return null;
  }

  /** 처음 넘길 때의 근거 글(PM 에게 넣은 요청 전달에 적힌 글 번호). 그 전달을 읽지 못하면 null. */
  firstSources(requestId: string): Set<string> | null {
    const head = this.available() ? this.row("SELECT d.text AS text FROM owner_requests r JOIN deliveries d ON d.id = r.delivery_id WHERE r.id = ?", requestId)?.text as string | undefined : undefined;
    return head ? new Set([...head.matchAll(/^#(msg_\S+)/gm)].map(m => m[1]!)) : null;
  }

  /** 모든 프로젝트의 열린 요청(만든 차례). 잠금 화면의 남은 일을 셀 때 한 번에 읽는다. */
  allOpen(): OwnerRequest[] {
    return this.available() ? this.rows("SELECT * FROM owner_requests WHERE stage NOT IN ('done','dropped') ORDER BY created_at, rowid").map(r => this.toRequest(r)) : [];
  }

  /** 요청 추적판 읽기: 열린 것 전부(만든 차례) + 끝난 것 최근 closedLimit 개(끝난 차례의 역순). */
  list(projectId: string, closedLimit = CLOSED_REQUESTS_LIMIT): OwnerRequestList {
    if (!this.available()) return { open: [], closed: [] };
    const open = this.rows("SELECT * FROM owner_requests WHERE project_id = ? AND stage NOT IN ('done','dropped') ORDER BY created_at, rowid", projectId);
    const closed = closedLimit > 0
      ? this.rows("SELECT * FROM owner_requests WHERE project_id = ? AND stage IN ('done','dropped') ORDER BY closed_at DESC, rowid DESC LIMIT ?", projectId, closedLimit)
      : [];
    return { open: open.map(r => this.toRequest(r)), closed: closed.map(r => this.toRequest(r)) };
  }

  /** 프로젝트 내보내기용: 모든 요청(만든 차례). */
  exportAll(projectId: string): OwnerRequest[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM owner_requests WHERE project_id = ? ORDER BY created_at, rowid", projectId).map(r => this.toRequest(r));
  }

  private toRequest(r: Row): OwnerRequest {
    const links: OwnerRequestLink[] = this.rows(`SELECT l.*, m.name AS member_name, d.status AS delivery_status FROM owner_request_links l
        LEFT JOIN members m ON m.id = l.member_id LEFT JOIN deliveries d ON d.id = l.delivery_id
      WHERE l.request_id = ? ORDER BY l.created_at, l.rowid`, r.id).map(l => ({
      deliveryId: l.delivery_id, memberId: l.member_id, memberName: l.member_name ?? null, createdAt: l.created_at,
      delivered: l.delivery_status === "delivered", reportedKind: l.reported_kind ?? null, reportedAt: l.reported_at ?? null, reportMessageId: l.report_message_id ?? null,
    }));
    return {
      id: r.id, projectId: r.project_id, sourceMessageIds: json<string[]>(r.source_message_ids_json, [r.source_message_id]), secretaryId: r.secretary_id ?? null, pmId: r.pm_id ?? null,
      summary: r.summary, quote: r.quote, note: r.note ?? null, stage: r.stage, stageAt: r.stage_at, createdAt: r.created_at, updatedAt: r.updated_at,
      closedAt: r.closed_at ?? null, closeNote: r.close_note ?? null, recordMessageId: r.record_message_id ?? null, links,
      // 0.3.1: 있을 때만 싣는다(열은 db.ts OWNER_REQUEST_COLUMNS. 0.3.0 요청 줄·열이 없는 DB 는 칸이 없다).
      ...(r.reply_message_id ? { replyMessageId: r.reply_message_id as string } : {}),
      ...((): { resultMessageId?: string } => { const id = this.resultMessageOf(r); return id ? { resultMessageId: id } : {}; })(),
      ...(r.amended_at ? { amendedAt: r.amended_at as string } : {}),
    };
  }

  /**
   * 0.3.1(R2): 끝냄·막힘을 알린 글. 끝났거나(done) 막힌(blocked) 요청에만 있다(열린·취소한 요청은 없다). 열(result_message_id)이 먼저이고,
   * 열이 비었으면(0.3.0 요청 줄) 그 요청의 소식 항목(request_done·request_blocked)에서 찾는다. 소식 항목이 정리됐으면(90일) 없다.
   */
  private resultMessageOf(r: Row): string | null {
    if (r.stage !== "done" && r.stage !== "blocked") return null;
    if (r.result_message_id) return r.result_message_id as string;
    return this.row(`SELECT ref_id FROM owner_digest_items WHERE request_id = ? AND ref_type = 'message' AND kind IN ('request_done','request_blocked')
      ORDER BY created_at DESC, seq DESC LIMIT 1`, r.id)?.ref_id ?? null;
  }

  // ---- 소식 묶음(S5) ----
  openWindow(projectId: string): DigestWindow | null {
    if (!this.available()) return null;
    const row = this.row("SELECT * FROM owner_digests WHERE project_id = ? AND state = 'open'", projectId);
    return row ? toWindow(row) : null;
  }

  /** 프로젝트의 열린 창. 없으면 새로 연다(닫는 때는 아직 없다). */
  ensureWindow(projectId: string, secretaryId: string | null, at = nowIso()): DigestWindow {
    const open = this.openWindow(projectId);
    if (open) return open;
    const id = newId("dg_");
    this.run("INSERT INTO owner_digests (id, project_id, secretary_id, state, opened_at) VALUES (?, ?, ?, 'open', ?)", id, projectId, secretaryId, at);
    return this.openWindow(projectId)!;
  }

  addItem(windowId: string, item: DigestItemInput, at = nowIso()): void {
    const seq = (this.row("SELECT MAX(seq) AS seq FROM owner_digest_items WHERE digest_id = ?", windowId)?.seq ?? 0) + 1;
    this.run("INSERT INTO owner_digest_items (digest_id, seq, kind, wake, ref_type, ref_id, request_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      windowId, seq, item.kind, item.wake ? 1 : 0, item.refType ?? null, item.refId ?? null, item.requestId ?? null, item.text, at);
  }

  /** 이 글·결재의 소식을 서버가 이미 알림으로 보냈다. */
  markAlerted(projectId: string, refType: "message" | "decision", refId: string, at = nowIso()): void {
    if (!this.available()) return;
    // 열을 만들지 못한 DB 에서는 예전처럼 비서가 전한다.
    try { this.run("UPDATE owner_digest_items SET alerted_at = ? WHERE ref_type = ? AND ref_id = ? AND alerted_at IS NULL AND digest_id IN (SELECT id FROM owner_digests WHERE project_id = ?)", at, refType, refId, projectId); } catch { /* 위와 같다 */ }
  }

  setClosesAt(windowId: string, at: string): void {
    this.run("UPDATE owner_digests SET closes_at = ? WHERE id = ? AND state = 'open'", at, windowId);
  }

  /** 닫는 때가 지난 열린 창(projectId 를 주면 그 프로젝트만). */
  dueWindows(at: string, projectId?: string): DigestWindow[] {
    if (!this.available()) return [];
    return (projectId
      ? this.rows("SELECT * FROM owner_digests WHERE project_id = ? AND state = 'open' AND closes_at IS NOT NULL AND closes_at <= ?", projectId, at)
      : this.rows("SELECT * FROM owner_digests WHERE state = 'open' AND closes_at IS NOT NULL AND closes_at <= ? ORDER BY closes_at", at)).map(toWindow);
  }

  /**
   * 0.3.4: 창을 보낼 때 아직 때가 안 된 모아 두는 소식(owner_quiet)을 새 열린 창으로 옮긴다(보낸 창에서 뺀다). markSent 뒤에 같은 거래에서 부른다.
   * 새 창의 닫는 때는 옮긴 항목 가운데 가장 이른 때다. 정한 때(ms)를 돌려준다.
   */
  carryQuiet(from: DigestWindow, items: readonly DigestItem[]): number {
    const at = items[0]!.createdAt;
    const next = this.ensureWindow(from.projectId, from.secretaryId, at);
    let seq = (this.row("SELECT MAX(seq) AS seq FROM owner_digest_items WHERE digest_id = ?", next.id)?.seq ?? 0) as number;
    for (const item of items) this.run("UPDATE owner_digest_items SET digest_id = ?, seq = ? WHERE digest_id = ? AND seq = ?", next.id, ++seq, from.id, item.seq);
    const due = Math.min(...items.map(quietDue), ...(next.closesAt ? [Date.parse(next.closesAt)] : []));
    this.setClosesAt(next.id, new Date(due).toISOString());
    return due;
  }

  /** 0.3.4: since 뒤에 같은 종류·같은 글의 소식 항목이 이미 있는가(같은 경고를 되풀이해 전하지 않게). */
  hasRecent(projectId: string, kind: DigestItemKind, text: string, since: string): boolean {
    if (!this.available()) return false;
    return !!this.row(`SELECT 1 AS hit FROM owner_digest_items i JOIN owner_digests w ON w.id = i.digest_id
      WHERE w.project_id = ? AND i.kind = ? AND i.text = ? AND i.created_at >= ? LIMIT 1`, projectId, kind, clipLine(text, 600), since);
  }

  items(windowId: string): DigestItem[] {
    if (!this.available()) return [];
    return this.rows("SELECT * FROM owner_digest_items WHERE digest_id = ? ORDER BY seq", windowId).map(toItem);
  }

  /** 창을 닫고(보냄) 그 news 전달을 적는다. */
  markSent(windowId: string, deliveryId: string, at = nowIso()): void {
    this.run("UPDATE owner_digests SET state = 'sent', sent_at = ?, delivery_id = ? WHERE id = ? AND state = 'open'", at, deliveryId, windowId);
  }

  /**
   * 보낸 창의 news 전달이 들어가기 전에 지워졌다(모드를 끄며 비서 앞의 대기를 정리, OwnerFlows.handOverFromSecretary): 그 창을 다시 열린 창으로 돌려
   * 다시 켜면 나가게 한다. 그 사이 열린 창이 있으면 두 창의 항목을 하나로 합친다(프로젝트마다 열린 창은 하나). 합친 항목은 생긴 차례(created_at,
   * 같으면 먼저 연 창, 그 창 안의 차례)로 번호를 다시 매긴다: 보낸 창 둘이 차례로 다시 열리면 앞서 합친 열린 창이 이번 창보다 이른 항목과 늦은 항목을
   * 함께 들고 있어, 한쪽 뒤에 다른 쪽을 이어 붙이면 차례가 뒤집힌다. 연 때·닫는 때는 둘 중 이른 것(보낸 창은 이미 지났으니 다시 켜면 곧바로 나간다).
   * 다시 열었으면 true.
   */
  reopenSent(deliveryId: string): boolean {
    if (!this.available()) return false;
    const sent = this.row("SELECT * FROM owner_digests WHERE delivery_id = ? AND state = 'sent'", deliveryId);
    if (!sent) return false;
    const open = this.openWindow(sent.project_id);
    let closesAt: string | null = sent.closes_at ?? null;
    let openedAt: string = sent.opened_at;
    if (open) {
      if (open.closesAt && (!closesAt || open.closesAt < closesAt)) closesAt = open.closesAt;
      if (open.openedAt < openedAt) openedAt = open.openedAt;
      // 먼저 연 창의 항목이 같은 시각에서 앞이다.
      const first = open.openedAt < sent.opened_at ? open.id : sent.id;
      const merged = this.rows("SELECT rowid AS rid, digest_id, seq, created_at FROM owner_digest_items WHERE digest_id IN (?, ?)", sent.id, open.id)
        .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)
          || (a.digest_id === b.digest_id ? 0 : a.digest_id === first ? -1 : 1) || a.seq - b.seq);
      // (digest_id, seq) 가 기본 키라 잠깐 겹치지 않게 음수 번호로 옮긴 뒤 1부터 다시 매긴다.
      merged.forEach((item, at) => this.run("UPDATE owner_digest_items SET digest_id = ?, seq = ? WHERE rowid = ?", sent.id, -(at + 1), item.rid));
      this.run("UPDATE owner_digest_items SET seq = -seq WHERE digest_id = ? AND seq < 0", sent.id);
      this.run("DELETE FROM owner_digests WHERE id = ?", open.id);
    }
    this.run("UPDATE owner_digests SET state = 'open', sent_at = NULL, delivery_id = NULL, closes_at = ?, opened_at = ? WHERE id = ?", closesAt, openedAt, sent.id);
    return true;
  }

  /** 0.3.1(C4): 이 news 전달로 보낸 창(겹침 막기·결재 잇기가 그 항목을 본다). 없으면 null. */
  windowByDelivery(deliveryId: string): DigestWindow | null {
    if (!this.available()) return null;
    const row = this.row("SELECT * FROM owner_digests WHERE delivery_id = ?", deliveryId);
    return row ? toWindow(row) : null;
  }

  /** 0.3.1(C2): 소식 전달을 다시 넣었다(소식 턴을 멈추고 대표 글과 다시 묶음). 그 창이 새 전달을 가리키게 한다. */
  moveDelivery(from: string, to: string): void {
    if (!this.available()) return;
    this.run("UPDATE owner_digests SET delivery_id = ? WHERE delivery_id = ?", to, from);
  }

  /** 시험·진단용: 창 하나. */
  window(id: string): DigestWindow | null {
    if (!this.available()) return null;
    const row = this.row("SELECT * FROM owner_digests WHERE id = ?", id);
    return row ? toWindow(row) : null;
  }
}

const books = new WeakMap<Database, SecretaryBook>();

/** 이 저장소의 요청·소식 책(같은 DB 면 같은 것). */
export function secretaryBook(store: Pick<Store, "db">): SecretaryBook {
  let book = books.get(store.db);
  if (!book) { book = new SecretaryBook(store.db); books.set(store.db, book); }
  return book;
}

/**
 * 0.3.1(C4): 이 프로젝트에 지금 깨우는 소식 항목이 들어오면 창을 언제 닫을지. 급하면 DIGEST_URGENT_MS 뒤(같은 흐름 묶기), 대표가 대화 중이면
 * DIGEST_ACTIVE_WINDOW_MS 뒤, 자리를 비웠으면 DIGEST_WINDOW_MS 뒤.
 */
export function digestDue(store: Pick<Store, "lastOwnerChatAt">, projectId: string, urgent: boolean, now = Date.now(), awayMs = 0): number {
  if (urgent && !awayMs) return now + DIGEST_URGENT_MS;
  const active = typeof store.lastOwnerChatAt === "function" && !!store.lastOwnerChatAt(projectId, new Date(now - DIGEST_OWNER_ACTIVE_MS).toISOString());
  if (urgent) return now + (active ? DIGEST_URGENT_MS : awayMs);
  return now + (active ? DIGEST_ACTIVE_WINDOW_MS : DIGEST_WINDOW_MS);
}

/** 0.3.4: 모아 두는 소식(owner_quiet) 항목을 전할 때(ms). 대표가 맡긴 요청의 소식은 더 일찍 전한다. */
export function quietDue(item: Pick<DigestItem, "requestId" | "createdAt">): number {
  return Date.parse(item.createdAt) + (item.requestId ? DIGEST_QUIET_REQUEST_MS : DIGEST_QUIET_MS);
}

/**
 * 소식 항목을 하나 얹는다(S5). 비서 모드가 꺼진 프로젝트는 남기지 않는다(다시 켤 때 묵은 소식이 한꺼번에 가지 않게).
 * 깨우는 항목이 들어오면 닫는 때를 digestDue 로 정한다(이미 더 이른 닫는 때가 있으면 그대로). 0.3.1(C4): 급한 항목도 3초 모으고, 대표가 대화 중이면 10초 창이다.
 * 닫는 때를 정하거나 당기면 커밋 뒤 Store.onDigestScheduled 로 그때에 맞춘 타이머를 건다(30초 틱은 서버가 다시 떴을 때 줍는 길이다).
 * 깨우지 않는 항목만 있으면 닫는 때를 정하지 않는다(다음 깨우는 항목과 함께 간다). 부르는 쪽의 트랜잭션 안에서도, 밖에서도 부를 수 있다.
 */
export function noteDigest(store: Store, projectId: string, item: DigestItemInput, now = Date.now()): void {
  const book = secretaryBook(store);
  if (!book.available() || !store.secretaryModeOn(projectId)) return;
  store.transaction(() => {
    const at = new Date(now).toISOString();
    const window = book.ensureWindow(projectId, store.getSecretary(projectId)?.id ?? null, at);
    book.addItem(window.id, { ...item, text: clipLine(item.text, item.max ?? 600) }, at);
    // 비서가 말하지 못하는 동안이라 방금 알림으로 나간 일이다(부르는 쪽이 글·결재를 먼저 쓴다).
    if ((item.refType === "message" || item.refType === "decision") && item.refId && store.alertedNow?.(projectId, { [item.refType]: item.refId })) book.markAlerted(projectId, item.refType, item.refId, at);
    if (!item.wake) return;
    const current = window.closesAt ? Date.parse(window.closesAt) : null;
    const due = item.kind === "owner_quiet" ? quietDue({ requestId: item.requestId ?? null, createdAt: at }) : digestDue(store, projectId, !!item.urgent, now, item.awayMs);
    if (current !== null && due >= current) return;
    book.setClosesAt(window.id, new Date(due).toISOString());
    store.afterCommit(() => store.onDigestScheduled?.(projectId, due));
  });
}

/**
 * Store 의 결재 기록 자리에서 부른다: 모드 프로젝트에서 결재 카드가 (새로 또는 다시) 열리면 급한 소식 항목.
 * 0.3.1(T10): 선택지·추천에 더해 추천 까닭(그 선택지의 설명)·메모가 필요한 선택지·자료 id·내용 앞 300자를 싣는다(비서가 board 없이 카드 내용을 전하게).
 * 0.3.1(T19): 값은 「」로 감싼다(역슬래시 따옴표를 비서가 옮기지 않게).
 */
export function noteDecisionDigest(store: Store, before: Decision | null, after: Decision): void {
  if (after.status !== "open" || before?.status === "open" || !store.secretaryModeOn(after.projectId)) return;
  // 0.3.4: 같은 질문을 고쳐 다시 올린 카드(replaces, 제목·추천·선택지가 같음: 비서가 한 말이 그대로 맞다)이고 비서가 앞 카드를 이미 전했으면, 새로 말하지 않고 그 비서 글이 새 카드를 가리키게 한다
  // (12-23 실사용: 같은 제목의 결재가 새 판마다 '올려 드렸어요'로 또 왔다). 결재 알림(푸시)과 결재함은 그대로다.
  // 추천이나 선택지가 바뀌었으면 새로 말한다(옛 추천을 읽은 대표의 "그렇게 해"가 새 추천으로 답이 되지 않게).
  const prev = !before && after.replaces ? store.getDecision(after.replaces) : null;
  // 0.5.0: 이번에 '답이 없으면 먼저 시작'이 붙었으면(앞 카드는 그런 적이 없다) 그 말은 비서가 아직 하지 않았다. 새로 말한다.
  const newlyProvisional = after.provisional?.state === "waiting" && !prev?.provisional;
  if (prev && after.replaces && !newlyProvisional && sameQuestion(prev, after)) {
    const secretary = store.getSecretary(after.projectId);
    if (secretary && store.moveDecisionLink(secretary, after.replaces, after.id)) return;
  }
  // 0.4.0: 도구 승인은 카드의 머리글과 같은 설명을 함께 준다. 비서가 명령을 스스로 풀이하지 않고 무엇에 대한 승인인지 그대로 전하게.
  const about = after.toolPermission?.explainText ? `. 무엇에 대한 승인인지: ${bracketed(clipLine(store.renderText(after.toolPermission.explainText), 200))}` : "";
  const what = after.kind === "tool_permission" ? ` (도구 승인 요청: 대표가 앱에서 직접 누른다${about})` : after.kind === "usage_limit" ? " (사용 한도: 대표가 앱에서 고른다)" : "";
  const options = after.kind ? "" : after.items ? ` ${itemsLine(after.items, 60)}` : after.options.length
    ? ` 선택지: ${after.options.map(o => `${o.k} ${bracketed(clipLine(o.label, 40))}${o.k === after.rec ? `(추천${o.desc ? `: ${bracketed(clipLine(o.desc, 80))}` : ""})` : ""}`).join(", ")}` : "";
  const memo = after.kind ? [] : after.options.filter(o => o.needsNote).map(o => o.k);
  const extra = after.kind ? "" : [
    memo.length ? ` 메모가 필요한 선택지: ${memo.join(",")}` : "",
    after.fileId ? ` 자료 ${after.fileId}` : "",
    after.provisional?.state === "waiting" ? ` ${Math.max(1, Math.round((Date.parse(after.provisional.startsAt) - Date.now()) / 60_000))}분 안에 답이 없으면 추천안으로 먼저 시작` : "",
    (after.itemsLead ?? after.detail).trim() ? ` 내용: ${bracketed(clipLine(after.itemsLead ?? after.detail, 300))}` : "",
  ].join("");
  // 0.3.1(C5): 물은 이가 PM 이면 저장된 이름('X 총괄') 대신 'PM'(비서가 대표에게 그 이름을 옮기지 않게). 소식은 모드가 켜진 프로젝트에만 남는다.
  const who = after.memberId && store.getConductor(after.projectId)?.id === after.memberId ? PM_LABEL : after.who;
  noteDigest(store, after.projectId, {
    kind: "decision_opened", wake: true, urgent: true, awayMs: store.decisionGatherMs, refType: "decision", refId: after.id,
    text: `결재 #${after.id} ${bracketed(clipLine(after.title, 120))} — ${bracketed(clipLine(who, 40))}${before ? "(다시 열림)" : ""}${what}${options}${extra}`,
  });
}

/** 0.3.5 목록 결재: 비서가 읽는 항목 줄(번호·제목·선택지 키와 추천). 이미 답한 항목은 답만 적는다. */
export function itemsLine(items: readonly DecisionItem[], max: number): string {
  return `항목 ${items.length}개(decision_answer 의 items 로 항목마다 답한다): ${items.map(i => `${i.id}. ${bracketed(clipLine(i.title, max))} ${i.answer ? `답함 ${bracketed(clipLine(itemAnswerText(i), max))}`
    : i.options.map(o => `${o.k} ${bracketed(clipLine(o.label, 30))}${o.k === i.rec ? "(추천)" : ""}${o.needsNote ? "(메모 필요)" : ""}`).join("/")}${i.irreversible && !i.answer ? " [되돌릴 수 없음: 대표가 이 항목을 짚어 말할 때만]" : ""}`).join("; ")}`;
}

/** 고쳐 올린 결재가 비서가 이미 한 말(무엇을 정하는지·추천)을 그대로 두는가. 내용(detail)·자료만 바뀐 것은 카드가 보인다. */
function sameQuestion(a: Decision, b: Decision): boolean {
  if (a.items || b.items) return a.title.trim() === b.title.trim() && JSON.stringify(a.items) === JSON.stringify(b.items);
  const options = (d: Decision) => JSON.stringify(d.options.map(o => [o.k, o.label, o.desc ?? "", !!o.needsNote]));
  return a.title.trim() === b.title.trim() && (a.rec ?? null) === (b.rec ?? null) && options(a) === options(b);
}

/** Store.createTodo 에서 부른다: 모드 프로젝트에서 대표 할 일이 생기면 소식 항목(급하지 않다). */
export function noteTodoDigest(store: Store, todo: Todo): void {
  noteDigest(store, todo.projectId, {
    kind: "todo_created", wake: true, refType: "todo", refId: todo.id,
    text: `할 일 #${todo.id} ${bracketed(clipLine(todo.title, 120))}${todo.who ? ` — ${bracketed(clipLine(todo.who, 40))} 부탁` : ""}`,
  });
}

/** Store.setDeliveryStatus 에서 부른다: 요청 단계(받음 → 접수, 맡김 → 진행). 표가 없으면 아무것도 하지 않는다. */
export function noteRequestDelivered(store: Pick<Store, "db"> & Partial<Pick<Store, "secretaryModeOn">>, delivery: Pick<Delivery, "id" | "kind"> & Partial<Pick<Delivery, "projectId">>): void {
  const book = secretaryBook(store);
  if (!book.available()) return;
  const live = !!delivery.projectId && typeof store.secretaryModeOn === "function" && store.secretaryModeOn(delivery.projectId);
  book.delivered(delivery, nowIso(), live, memberId => chainDeliveryIds(store as Store, memberId, [{ runId: "", deliveryIds: [delivery.id] }]));
}
