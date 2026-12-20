// 0.3.0 비서 모드의 요청 추적판(S4)과 소식 묶음(S5) 저장(.pumasi/secretary/SPEC-0.3.0.md).
// - 표는 db.ts SECRETARY_SCHEMA(판 번호를 올리지 않는 보조 표: owner_requests·owner_request_links·owner_digests·owner_digest_items)다.
// - project-rules.ts 와 같은 방식으로 Store 의 DB 를 쓴다. 쓰기는 부르는 쪽의 Store 트랜잭션 안에서 한다(요청 줄·기록 글·전달이 한 거래).
// - Store 가 바로 부르는 몇 가지(전달이 들어감 → 요청 단계, 결재가 열림·할 일이 생김 → 소식 항목)도 여기 둔다. 이 파일은 store.ts 의 값을 가져오지 않는다
//   (Store 가 이 파일을 가져오므로 순환하지 않게 타입만 쓴다).
// - 요청을 만들고 취소하고, PM 의 owner_notify·팀장 보고를 요청에 잇고, 소식 창을 닫아 비서에게 보내는 흐름은 server/flows/secretary.ts 다.
import type { Database } from "bun:sqlite";
import type { Decision, Delivery, OwnerRequest, OwnerRequestLink, OwnerRequestList, OwnerRequestStage, Todo } from "../shared/types.ts";
import { newId, nowIso } from "./db.ts";
import { normalizeSpace, quotedInline } from "./delivery-text.ts";
import type { Store } from "./store.ts";

/** 비서 요약의 길이 한도. */
export const REQUEST_SUMMARY_MAX = 500;
/** 서버가 복사한 대표 원문(여러 글이면 이어 붙임)의 길이 한도. */
export const REQUEST_QUOTE_MAX = 8000;
/** 한 요청이 근거로 드는 대표 글 수의 한도. */
export const REQUEST_SOURCES_MAX = 5;
/** 끝난 요청을 읽을 때 최근 몇 개까지 싣는가(GET /api/projects/:id/requests). */
export const CLOSED_REQUESTS_LIMIT = 50;
/** 소식 묶음 창: 깨우는 항목이 처음 들어온 때부터 이만큼 모았다가 비서에게 한 번에 보낸다(푸시 완료 묶음과 같은 길이). 급한 항목은 바로 닫는다. */
export const DIGEST_WINDOW_MS = 120_000;

/** 끝난 단계. 이 단계의 요청은 다시 잇지도 단계를 바꾸지도 않는다. */
export const CLOSED_STAGES: ReadonlySet<OwnerRequestStage> = new Set(["done", "dropped"]);

/**
 * 소식 항목 종류.
 * - decision_opened: 모드 프로젝트에서 결재 카드가 열림(급함). owner_notify: PM 의 대표 알림(막힘·결재는 급함).
 * - request_done·request_blocked(급함): 요청이 끝남·막힘. todo_created: 대표 할 일이 생김.
 * - owner_direct: 대표가 비상구로 PM·팀장에게 직접 보낸 글(깨우지 않음, 참고만). member_alert: 팀장·PM 이 오류·한도·로그인으로 멈춤·일이 끊김.
 */
export type DigestItemKind = "decision_opened" | "owner_notify" | "request_done" | "request_blocked" | "todo_created" | "owner_direct" | "member_alert";
export interface DigestItemInput {
  kind: DigestItemKind;
  /** 깨우는 항목. 깨우지 않는 항목만 있으면 창을 열지 않고 다음 창에 얹힌다. */
  wake: boolean;
  /** 급한 항목: 창을 지금 닫는다(곧바로 비서에게 간다). */
  urgent?: boolean;
  refType?: string | null;
  refId?: string | null;
  requestId?: string | null;
  /** 비서에게 가는 한 줄(AI 에게 주는 글). 부르는 쪽이 한 줄로 만든다. */
  text: string;
}
export interface DigestItem extends Required<Omit<DigestItemInput, "urgent">> { seq: number; createdAt: string }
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
  return { seq: r.seq, kind: r.kind, wake: !!r.wake, refType: r.ref_type ?? null, refId: r.ref_id ?? null, requestId: r.request_id ?? null, text: r.text, createdAt: r.created_at };
}

/** 한 줄로 줄이고 max 글자에서 자른다(잘렸으면 '…'). */
export function clipLine(text: string, max: number): string {
  const line = normalizeSpace(text);
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : line;
}

export class SecretaryBook {
  private ready: boolean | null = null;
  constructor(private readonly db: Database) {}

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
    return id;
  }

  /** 같은 첫 대표 글로 만든 요청(같은 글로 다시 부르면 같은 요청이다). */
  requestIdBySource(projectId: string, sourceMessageId: string): string | null {
    return this.row("SELECT id FROM owner_requests WHERE project_id = ? AND source_message_id = ?", projectId, sourceMessageId)?.id ?? null;
  }

  /** 이 대표 글을 근거(첫 글이든 뒤 글이든)로 든 요청. 비서가 이미 PM 에게 넘긴 글인지 볼 때 쓴다. 표가 없으면 null. */
  requestIdContaining(projectId: string, messageId: string): string | null {
    if (!this.available()) return null;
    return this.row("SELECT id FROM owner_requests WHERE project_id = ? AND (source_message_id = ? OR EXISTS (SELECT 1 FROM json_each(source_message_ids_json) WHERE value = ?)) LIMIT 1",
      projectId, messageId, messageId)?.id ?? null;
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
    return this.run(`UPDATE owner_requests SET stage = ?, stage_at = CASE WHEN stage = ? THEN stage_at ELSE ? END, updated_at = ?,
        closed_at = CASE WHEN ? THEN ? ELSE NULL END, close_note = CASE WHEN ? THEN ? ELSE close_note END
      WHERE id = ? AND stage NOT IN ('done','dropped')`,
      stage, stage, at, at, closed ? 1 : 0, at, note !== undefined ? 1 : 0, note ?? null, id) > 0;
  }

  /**
   * 이 직원(PM)이 since 뒤에 owner_notify 를 남겼는가(그 기록 글을 가리키는 소식 항목이 있다). requestId 를 주면 그 요청을 든 owner_notify 만 센다.
   * PM 의 post 는 팀 소식에만 남아 대표에게 가지 않으므로, 요청을 받은 PM 턴의 처리 판정은 이것으로 한다(Orchestrator.requestMissingReport).
   */
  notifiedSince(projectId: string, memberId: string, since: string, requestId?: string | null): boolean {
    if (!this.available()) return false;
    return !!this.row(`SELECT 1 FROM messages m WHERE m.project_id = ? AND m.member_id = ? AND m.at >= ?
        AND EXISTS (SELECT 1 FROM owner_digest_items i WHERE i.ref_type = 'message' AND i.ref_id = m.id AND i.kind IN ('owner_notify','request_done','request_blocked')${requestId ? " AND i.request_id = ?" : ""})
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
    return this.row(`SELECT ref_id FROM owner_digest_items WHERE request_id = ? AND ref_type = 'message' AND created_at >= ? AND kind IN ('owner_notify','request_done','request_blocked')
      ORDER BY created_at DESC, seq DESC LIMIT 1`, request.id, since)?.ref_id ?? null;
  }

  /** 이 팀장 보고 글들로 '보고됨'(이어진 팀장 일이 모두 완료)이 되어 아직 그 단계에 있는 요청(만든 차례). PM 이 owner_notify 로 끝내야 한다. */
  reportedRequestsByReports(projectId: string, reportMessageIds: readonly string[]): string[] {
    if (!reportMessageIds.length || !this.available()) return [];
    return this.rows(`SELECT DISTINCT r.id, r.created_at FROM owner_requests r JOIN owner_request_links l ON l.request_id = r.id
      WHERE r.project_id = ? AND r.stage = 'reported' AND l.report_message_id IN (SELECT value FROM json_each(?)) ORDER BY r.created_at, r.id`,
      projectId, JSON.stringify(reportMessageIds)).map(r => r.id as string);
  }

  /** 팀장 지시를 요청에 잇는다. 다시 맡겼으면(받음·들어감·팀장 완료·막힘) '맡김'으로 돌린다. 진행 중이면 그대로 둔다. */
  addLink(requestId: string, deliveryId: string, memberId: string, at = nowIso()): void {
    this.run("INSERT OR IGNORE INTO owner_request_links (request_id, delivery_id, member_id, created_at) VALUES (?, ?, ?, ?)", requestId, deliveryId, memberId, at);
    this.run(`UPDATE owner_requests SET stage = 'assigned', stage_at = ?, updated_at = ? WHERE id = ? AND stage IN ('received','accepted','reported','blocked')`, at, at, requestId);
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
   */
  memberLinks(memberId: string): { requestId: string; createdAt: string }[] {
    if (!this.available()) return [];
    return this.rows("SELECT request_id, created_at FROM owner_request_links WHERE member_id = ? ORDER BY created_at, rowid", memberId)
      .map(r => ({ requestId: r.request_id as string, createdAt: r.created_at as string }));
  }

  /** 링크에 그 팀장의 완료·막힘 보고를 적는다(같은 지시에 다시 보고하면 마지막 것이 남는다). */
  markLink(requestId: string, deliveryId: string, kind: "완료" | "막힘", messageId: string, at = nowIso()): void {
    this.run("UPDATE owner_request_links SET reported_kind = ?, reported_at = ?, report_message_id = ? WHERE request_id = ? AND delivery_id = ?", kind, at, messageId, requestId, deliveryId);
    this.run("UPDATE owner_requests SET updated_at = ? WHERE id = ?", at, requestId);
  }

  /** 전달이 들어갔다(Store.setDeliveryStatus → delivered). PM 의 request 전달이면 받음 → 접수, 이어진 팀장 지시면 → 진행. */
  delivered(d: Pick<Delivery, "id" | "kind">, at = nowIso()): void {
    if (d.kind === "request") {
      this.run("UPDATE owner_requests SET stage = 'accepted', stage_at = ?, updated_at = ? WHERE delivery_id = ? AND stage = 'received'", at, at, d.id);
    } else if (d.kind === "instruction") {
      this.run(`UPDATE owner_requests SET stage = 'in_progress', stage_at = ?, updated_at = ?
        WHERE id IN (SELECT request_id FROM owner_request_links WHERE delivery_id = ?) AND stage IN ('received','accepted','assigned')`, at, at, d.id);
    }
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
    };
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
 * 소식 항목을 하나 얹는다(S5). 비서 모드가 꺼진 프로젝트는 남기지 않는다(다시 켤 때 묵은 소식이 한꺼번에 가지 않게).
 * 깨우는 항목이 들어왔는데 창의 닫는 때가 없으면 지금 + DIGEST_WINDOW_MS 로 정하고, 급한 항목은 닫는 때를 지금으로 당긴다(커밋 뒤 Store.onDigestDue 로 곧바로 보낸다).
 * 깨우지 않는 항목만 있으면 닫는 때를 정하지 않는다(다음 깨우는 항목과 함께 간다). 부르는 쪽의 트랜잭션 안에서도, 밖에서도 부를 수 있다.
 */
export function noteDigest(store: Store, projectId: string, item: DigestItemInput, now = Date.now()): void {
  const book = secretaryBook(store);
  if (!book.available() || !store.secretaryModeOn(projectId)) return;
  store.transaction(() => {
    const at = new Date(now).toISOString();
    const window = book.ensureWindow(projectId, store.getSecretary(projectId)?.id ?? null, at);
    book.addItem(window.id, { ...item, text: clipLine(item.text, 600) }, at);
    if (!item.wake) return;
    const current = window.closesAt ? Date.parse(window.closesAt) : null;
    const due = item.urgent ? now : now + DIGEST_WINDOW_MS;
    if (current === null || due < current) book.setClosesAt(window.id, new Date(due).toISOString());
    if (item.urgent) store.afterCommit(() => store.onDigestDue?.(projectId));
  });
}

/** Store 의 결재 기록 자리에서 부른다: 모드 프로젝트에서 결재 카드가 (새로 또는 다시) 열리면 급한 소식 항목. */
export function noteDecisionDigest(store: Store, before: Decision | null, after: Decision): void {
  if (after.status !== "open" || before?.status === "open") return;
  const what = after.kind === "tool_permission" ? " (도구 승인 요청: 대표가 앱에서 직접 누른다)" : after.kind === "usage_limit" ? " (사용 한도: 대표가 앱에서 고른다)" : "";
  const options = after.kind ? "" : after.options.length ? ` 선택지: ${after.options.map(o => `${o.k}='${quotedInline(clipLine(o.label, 40))}'${o.k === after.rec ? "(추천)" : ""}`).join(", ")}` : "";
  noteDigest(store, after.projectId, {
    kind: "decision_opened", wake: true, urgent: true, refType: "decision", refId: after.id,
    text: `결재 #${after.id} '${quotedInline(clipLine(after.title, 120))}' — ${quotedInline(clipLine(after.who, 40))}${before ? "(다시 열림)" : ""}${what}${options}`,
  });
}

/** Store.createTodo 에서 부른다: 모드 프로젝트에서 대표 할 일이 생기면 소식 항목(급하지 않다). */
export function noteTodoDigest(store: Store, todo: Todo): void {
  noteDigest(store, todo.projectId, {
    kind: "todo_created", wake: true, refType: "todo", refId: todo.id,
    text: `할 일 #${todo.id} '${quotedInline(clipLine(todo.title, 120))}'${todo.who ? ` — ${quotedInline(clipLine(todo.who, 40))} 부탁` : ""}`,
  });
}

/** Store.setDeliveryStatus 에서 부른다: 요청 단계(받음 → 접수, 맡김 → 진행). 표가 없으면 아무것도 하지 않는다. */
export function noteRequestDelivered(store: Pick<Store, "db">, delivery: Pick<Delivery, "id" | "kind">): void {
  const book = secretaryBook(store);
  if (book.available()) book.delivered(delivery);
}
