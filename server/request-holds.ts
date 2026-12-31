// 0.5.1: 시킨 일마다의 보류(request_holds)와 표시(request_marks: 막혔다는 보고, 정리 지시, 다시 시작). 앱의 '보류'와 '막힘' 칸이 여기서 나온다.
// 여기는 표를 읽고 쓰기만 한다. 어느 일이 막혔는지는 flows/request-blocks.ts 가 정하고, 화면의 칸은 flows/request-tasks.ts 가 정한다.
// 판 번호를 올리지 않는다: 표를 더하기만 해 이전 판 서버도 이 DB 를 그대로 연다(wait-book.ts 와 같다). 이전 판이 그동안 바꾼 것은 읽는 규칙이 걸러 낸다.
// secretary-book.ts 와 checks/book.ts 가 이 파일을 부르므로 둘 다 가져오지 않는다. 앱에 알리는 것(touch)은 부르는 쪽이 한다.
import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import type { Store } from "./store.ts";

const TABLE = `CREATE TABLE IF NOT EXISTS request_holds (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL REFERENCES owner_requests(id) ON DELETE CASCADE,
  item_id TEXT,                                -- NULL 이면 요청째(항목이 없거나 항목 검사가 off)
  note TEXT, source_message_id TEXT NOT NULL, held_at TEXT NOT NULL,
  ended_at TEXT, ended_by TEXT);               -- resume | done | cancel
CREATE UNIQUE INDEX IF NOT EXISTS request_holds_live ON request_holds(request_id, COALESCE(item_id,'')) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS request_marks (
  kind TEXT NOT NULL,                          -- blocked·maybe·unsure(막혔다는 보고) | cleanup(보류한 일의 정리 지시) | resumed(서버가 스스로 다시 시작시킨 전달)
  ref_id TEXT NOT NULL,                        -- 막힘은 보고 글, 나머지는 전달
  request_id TEXT NOT NULL REFERENCES owner_requests(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL DEFAULT '', member_id TEXT, at TEXT NOT NULL, ended_at TEXT,
  PRIMARY KEY (kind, ref_id, request_id, item_id));
CREATE INDEX IF NOT EXISTS request_marks_request ON request_marks(request_id);`;

type Db = Pick<Store, "db">;
type Row = Record<string, string | null>;

/** 대표가 나중에 하라고 한 일 하나. itemId 가 null 이면 요청째다. */
export interface HeldWork { id: string; projectId: string; requestId: string; itemId: string | null; note: string | null; sourceMessageId: string; heldAt: string }
export type HoldEnd = "resume" | "done" | "cancel";
/** blocked 이 일이 막혔다 · maybe 이 가운데 하나가 막혔다 · unsure 어느 일인지 모른다. */
export type BlockKind = "blocked" | "maybe" | "unsure";
/** 막혔다는 보고가 일 하나에 적은 줄. refId 는 그 보고 글이고, itemId 가 null 이면 걸 일이 없던 보고다. */
export interface BlockMark { kind: BlockKind; refId: string; requestId: string; itemId: string | null; memberId: string | null; at: string }

const BLOCKS = "('blocked','maybe','unsure')";
/** 그 뒤 누구에게든 다시 맡긴 일이 아니다: 다시 맡겼으면 보류도 막힘도 풀린 것이다. */
const notGivenSince = (item: string, at: string): string => `NOT EXISTS (SELECT 1 FROM request_item_links l WHERE l.item_id = ${item} AND l.created_at > ${at})`;
const OPEN_REQUEST = "r.stage NOT IN ('done','dropped')";

const ready = new WeakMap<Database, boolean>();
/** 표가 없으면 만든다. 만들지 못해도 서버는 뜬다: 보류와 막힌 일을 나눠 보이지 못할 뿐이다. */
export function hasHolds(store: Db): boolean {
  let ok = ready.get(store.db);
  if (ok === undefined) {
    try {
      store.db.exec(TABLE);
      ok = store.db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name IN ('owner_requests','owner_request_links','request_items','request_item_links')").all().length === 4;
    } catch (error) { console.warn("[holds] 보류와 막힘의 표를 만들지 못했습니다:", (error as Error).message); ok = false; }
    // 거래 안에서 만든 표는 그 거래가 물러나면 함께 없어진다. 거래 밖에서 본 것만 기억한다.
    if (!store.db.inTransaction) ready.set(store.db, ok);
  }
  return ok;
}

const all = (store: Db, sql: string, ...args: (string | null)[]): Row[] => hasHolds(store) ? store.db.query<Row, (string | null)[]>(sql).all(...args) : [];
const run = (store: Db, sql: string, ...args: (string | null)[]): number => hasHolds(store) ? store.db.query(sql).run(...args).changes : 0;
const list = (ids: Iterable<string>): string => JSON.stringify([...ids]);

// ---- 보류 ----

/** 살아 있는 보류(미룬 차례). 답했거나, 요청이 닫혔거나, 그 뒤 다시 맡긴 것은 보류가 아니다. requestId 가 없으면 모든 요청의 것이다. */
export function liveHolds(store: Db, requestId?: string): HeldWork[] {
  return all(store, `SELECT h.* FROM request_holds h JOIN owner_requests r ON r.id = h.request_id LEFT JOIN request_items i ON i.id = h.item_id
    WHERE h.ended_at IS NULL AND ${OPEN_REQUEST}${requestId === undefined ? "" : " AND h.request_id = ?"} AND CASE WHEN h.item_id IS NULL
      THEN NOT EXISTS (SELECT 1 FROM owner_request_links l WHERE l.request_id = h.request_id AND l.created_at > h.held_at)
      ELSE i.state IN ('open','not_done') AND ${notGivenSince("i.id", "h.held_at")} END
    ORDER BY h.held_at, h.rowid`, ...(requestId === undefined ? [] : [requestId])).map(r => ({
    id: r.id!, projectId: r.project_id!, requestId: r.request_id!, itemId: r.item_id ?? null, note: r.note ?? null, sourceMessageId: r.source_message_id!, heldAt: r.held_at!,
  }));
}

/**
 * 일들을 보류한다(부르는 쪽의 거래 안에서). itemIds 가 비면 요청째 한 줄이다. 요청 전체를 미룰 때도 그때 있는 일마다 한 줄씩 적는다: 뒤에 덧붙인 새 일이 휩쓸리지 않는다.
 * 이미 보류한 일은 그대로 두고 이유가 새로 왔으면 이유만 고친다. 새로 보류한 수를 돌려준다.
 */
export function holdWork(store: Db, work: { projectId: string; requestId: string; itemIds: readonly string[]; note?: string | null; sourceMessageId: string }, at: string): number {
  if (!hasHolds(store)) return 0;
  const live = new Map(liveHolds(store, work.requestId).map(h => [h.itemId ?? "", h]));
  let held = 0;
  for (const itemId of work.itemIds.length ? new Set(work.itemIds) : [""]) {
    const before = live.get(itemId);
    if (before) { if (work.note) run(store, "UPDATE request_holds SET note = ? WHERE id = ?", work.note, before.id); continue; }
    // 이전 판 서버가 그동안 다시 맡겨 이미 무효인 줄이 남아 있을 수 있다.
    run(store, "UPDATE request_holds SET ended_at = ?, ended_by = 'done' WHERE request_id = ? AND COALESCE(item_id, '') = ? AND ended_at IS NULL", at, work.requestId, itemId);
    held += run(store, "INSERT INTO request_holds (id, project_id, request_id, item_id, note, source_message_id, held_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      `hold_${randomBytes(8).toString("hex")}`, work.projectId, work.requestId, itemId || null, work.note || null, work.sourceMessageId, at);
  }
  return held;
}

/** 보류를 끝낸다. itemIds 가 null 이면 그 요청의 것 모두다. 고른 일이 PM 이 다시 나눠 물러난 일에서 나왔으면 그 줄도 함께 끝낸다. 끝낸 줄 수를 돌려준다. */
export function endHolds(store: Db, requestId: string, itemIds: readonly string[] | null, by: HoldEnd, at: string): number {
  if (!itemIds) return run(store, "UPDATE request_holds SET ended_at = ?, ended_by = ? WHERE request_id = ? AND ended_at IS NULL", at, by, requestId);
  if (!itemIds.length || !hasHolds(store)) return 0;
  // 요청째 미룬 것에서 일부만 푼다: 그때 있던 일마다의 줄로 바꾼 뒤 고른 것만 끝낸다.
  const whole = liveHolds(store, requestId).find(h => !h.itemId);
  if (whole) {
    const items = all(store, "SELECT id FROM request_items WHERE request_id = ? AND state IN ('open','not_done') AND created_at <= ?", requestId, whole.heldAt).map(r => r.id!);
    if (items.length) holdWork(store, { ...whole, itemIds: items }, whole.heldAt);
    run(store, "UPDATE request_holds SET ended_at = ?, ended_by = ? WHERE id = ?", at, by, whole.id);
  }
  return run(store, `UPDATE request_holds SET ended_at = ?1, ended_by = ?2 WHERE request_id = ?3 AND ended_at IS NULL AND item_id IN (SELECT value FROM json_each(?4)
    UNION SELECT o.id FROM request_items o JOIN request_items n ON n.source_kind = o.source_kind AND n.source_id = o.source_id AND o.start_at < n.end_at AND n.start_at < o.end_at
      WHERE o.state = 'replaced' AND n.id IN (SELECT value FROM json_each(?4)))`, at, by, requestId, list(itemIds));
}

/** 이 일들 가운데 대표가 보류한 것. 요청째 미뤘으면 그때 있던 일이 모두다. 답한 일을 빼는 것은 부르는 쪽이 한다. */
export function heldAmong<T extends { id: string; requestId: string | null; createdAt: string }>(store: Db, items: readonly T[], holds: readonly HeldWork[] = liveHolds(store)): T[] {
  return holds.length ? items.filter(i => holds.some(h => h.itemId === i.id || !h.itemId && h.requestId === i.requestId && i.createdAt <= h.heldAt)) : [];
}
/** 그 일에 답이 적혔다: 보류도 끝난 것이다. 남겨 두면 그 일을 다시 열 때 지난 보류가 살아난다. */
export function endItemHolds(store: Db, itemId: string, by: HoldEnd, at: string): void {
  run(store, "UPDATE request_holds SET ended_at = ?, ended_by = ? WHERE item_id = ? AND ended_at IS NULL", at, by, itemId);
}

/** 대표가 보류를 풀고 다시 시작한 때(요청 → 일 → 마지막 때). 요청째 푼 것은 빈 글자에 든다. */
export function resumedTimes(store: Db): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const r of all(store, "SELECT request_id, COALESCE(item_id, '') AS item_id, MAX(ended_at) AS at FROM request_holds WHERE ended_by = 'resume' GROUP BY request_id, COALESCE(item_id, '')")) {
    if (!out.has(r.request_id!)) out.set(r.request_id!, new Map());
    out.get(r.request_id!)!.set(r.item_id!, r.at!);
  }
  return out;
}

// ---- 막힘 ----

/** 살아 있는 막힘(보고한 차례). 그 일에 답이 적혔거나, 요청이 닫혔거나, 그 뒤 누구에게든 다시 맡겼으면 풀린 것이다. requestId 가 없으면 모든 요청의 것이다. */
export function liveBlocks(store: Db, requestId?: string): BlockMark[] {
  return all(store, `SELECT m.* FROM request_marks m JOIN owner_requests r ON r.id = m.request_id LEFT JOIN request_items i ON i.id = m.item_id
    WHERE m.kind IN ${BLOCKS} AND m.ended_at IS NULL AND ${OPEN_REQUEST}${requestId === undefined ? "" : " AND m.request_id = ?"}
      AND (m.item_id = '' OR i.state = 'open' AND ${notGivenSince("m.item_id", "m.at")})
    ORDER BY m.at, m.rowid`, ...(requestId === undefined ? [] : [requestId])).map(r => ({
    kind: r.kind as BlockKind, refId: r.ref_id!, requestId: r.request_id!, itemId: r.item_id || null, memberId: r.member_id ?? null, at: r.at!,
  }));
}

/** 막혔다는 보고 하나를 일마다 적는다. 걸 일이 없으면(items 가 비면) 일 없는 한 줄이다. closed 면 적었다는 것만 남긴다: 이미 있는 막힘을 옮겨 알린 보고라 줄을 더 세우지 않는다. */
export function noteBlock(store: Db, report: { refId: string; requestId: string; memberId: string | null; at: string }, items: readonly { itemId: string; kind: BlockKind }[], closed = false): void {
  for (const { itemId, kind } of items.length ? items : [{ itemId: "", kind: "unsure" as const }]) {
    run(store, "INSERT OR IGNORE INTO request_marks (kind, ref_id, request_id, item_id, member_id, at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      kind, report.refId, report.requestId, itemId, report.memberId, report.at, closed ? report.at : null);
  }
}
/** 이 보고를 이 요청에 이미 적었는가(끝난 줄도 센다). */
export function blockNoted(store: Db, requestId: string, refId: string): boolean {
  return all(store, `SELECT 1 FROM request_marks WHERE request_id = ? AND ref_id = ? AND kind IN ${BLOCKS} LIMIT 1`, requestId, refId).length > 0;
}

/** 이 일들의 막힘을 끝낸다(다시 시작했다). 달라진 요청을 돌려준다. */
export function endBlocks(store: Db, itemIds: readonly string[], at: string): string[] {
  return finish(store, "item_id IN (SELECT value FROM json_each(?))", at, list(itemIds));
}
/** 이 요청의 막힘을 어느 일인지 모르는 것까지 모두 끝낸다(요청째 다시 시작했다). */
export function endRequestBlocks(store: Db, requestId: string, at: string): void { finish(store, "request_id = ?2", at, requestId); }
/** 어느 일이 막혔는지 PM 이 번호로 정했다: 그 일을 후보로 두었던 앞 보고의 줄을 모두 끝낸다. 어느 일인지 몰랐던 보고(일 없는 줄)도 같다. */
export function settleLooseBlocks(store: Db, requestId: string, itemIds: readonly string[], refId: string, at: string): string[] {
  return finish(store, `request_id = ?2 AND kind IN ('maybe','unsure') AND ref_id <> ?3 AND ref_id IN (SELECT ref_id FROM request_marks WHERE request_id = ?2 AND kind IN ('maybe','unsure') AND ended_at IS NULL
    AND item_id IN (SELECT value FROM json_each(?4) UNION SELECT ''))`, at, requestId, refId, list(itemIds));
}
/** 이 요청에서 이 보고들이 적은 막힘을 끝낸다. */
export function endReportBlocks(store: Db, requestId: string, refIds: readonly string[], at: string): string[] {
  return refIds.length ? finish(store, "request_id = ?2 AND ref_id IN (SELECT value FROM json_each(?3))", at, requestId, list(refIds)) : [];
}
/**
 * 이 직원이 이 전달들의 일을 이어서 하거나(결재의 답) 모두 끝냈다고 했다(답 칸을 비운 완료). 그 지시에 든 일의 막힘을 끝낸다: 그 일을 두고 PM 이 옮겨 알린 것도,
 * 그 지시를 하다 막혔다고 한 보고가 다른 일에 남긴 것도. 함께 맡은 다른 팀장이 보고한 막힘과, 그 막힘이 남은 일을 PM 이 옮겨 알린 것은 그대로 둔다.
 * answer 는 들어간 답의 결재다. 어느 일의 답인지 분명한 것만 끝낸다: 그 지시들에 답 없는 일이 하나뿐이거나, 어느 일인지 모르던 막힘이거나, 막힌 뒤에 올린 결재이거나,
 * 막혔다는 글이 그 결재를 든 때다. 번호로 적은 막힘을 다른 일의 답이 지우지 않게.
 */
export function endWorkBlocks(store: Db, memberId: string, deliveryIds: Iterable<string>, at: string, answer?: { decisionId: string | null }): string[] {
  const others = "(m.member_id <> ?2 AND EXISTS (SELECT 1 FROM members w WHERE w.id = m.member_id AND w.kind = 'worker'))";
  return finish(store, `rowid IN (SELECT m.rowid FROM request_marks m WHERE (m.item_id IN (SELECT item_id FROM request_item_links WHERE member_id = ?2 AND delivery_id IN (SELECT value FROM json_each(?3)))
      OR m.ref_id IN (SELECT report_message_id FROM owner_request_links WHERE member_id = ?2 AND reported_kind = '막힘' AND delivery_id IN (SELECT value FROM json_each(?3))))
    AND NOT ${others} AND (m.member_id = ?2 OR m.item_id = '' OR NOT EXISTS (SELECT 1 FROM request_marks o WHERE o.item_id = m.item_id AND o.kind IN ${BLOCKS} AND o.ended_at IS NULL AND ${others.replaceAll("m.", "o.")}))
    ${answer ? `AND (m.kind <> 'blocked' OR (SELECT COUNT(DISTINCT l.item_id) FROM request_item_links l JOIN request_items i ON i.id = l.item_id
        WHERE l.member_id = ?2 AND l.state IS NULL AND i.state = 'open' AND l.delivery_id IN (SELECT value FROM json_each(?3))) < 2
      OR EXISTS (SELECT 1 FROM decisions d WHERE d.id = ?4 AND (d.created_at >= m.at OR EXISTS (SELECT 1 FROM messages g WHERE g.id = m.ref_id AND (g.decision_id = d.id OR instr(g.body, d.id) > 0)))))` : ""})`,
  at, memberId, list(deliveryIds), ...(answer ? [answer.decisionId ?? ""] : []));
}
function finish(store: Db, where: string, at: string, ...args: string[]): string[] {
  const rows = all(store, `UPDATE request_marks SET ended_at = ?1 WHERE kind IN ${BLOCKS} AND ended_at IS NULL AND (${where}) RETURNING request_id`, at, ...args);
  return [...new Set(rows.map(r => r.request_id!))];
}

/** PM 이 다시 나눠 앞의 항목(from)이 물러나고 새 항목이 생겼다: 보류는 그대로, 막힘은 '이 가운데 하나'로 잇는다. 물러난 줄은 끝내지 않는다(둘째 조각도 이어야 한다). */
export function carryMarks(store: Db, from: readonly string[], itemId: string): void {
  if (!from.length || !hasHolds(store)) return;
  const alive = (table: string, at: string) => `${table}.item_id IN (SELECT value FROM json_each(?2)) AND ${table}.ended_at IS NULL AND ${notGivenSince(`${table}.item_id`, `${table}.${at}`)}`;
  run(store, `INSERT OR IGNORE INTO request_holds (id, project_id, request_id, item_id, note, source_message_id, held_at)
    SELECT ?3, h.project_id, h.request_id, ?1, h.note, h.source_message_id, h.held_at FROM request_holds h WHERE ${alive("h", "held_at")} ORDER BY h.held_at DESC LIMIT 1`, itemId, list(from), `hold_${randomBytes(8).toString("hex")}`);
  run(store, `INSERT OR IGNORE INTO request_marks (kind, ref_id, request_id, item_id, member_id, at)
    SELECT 'maybe', m.ref_id, m.request_id, ?1, m.member_id, m.at FROM request_marks m WHERE m.kind IN ${BLOCKS} AND ${alive("m", "at")}`, itemId, list(from));
}

// ---- 전달의 표시 ----

/** cleanup: 보류한 일을 멈추게 하는 정리 지시라 그 요청의 일로 세지 않는다. resumed: 다시 시작한 일을 서버가 이미 이어서 시켰으니 PM 이 할 일이 없는 '다시 시작' 글. */
export type DeliveryMark = "cleanup" | "resumed";
export function markDelivery(store: Db, kind: DeliveryMark, deliveryId: string, requestId: string, at: string): void {
  run(store, "INSERT OR IGNORE INTO request_marks (kind, ref_id, request_id, item_id, member_id, at) VALUES (?, ?, ?, '', NULL, ?)", kind, deliveryId, requestId, at);
}
export const isMarked = (store: Db, kind: DeliveryMark, deliveryId: string): boolean => all(store, "SELECT 1 FROM request_marks WHERE kind = ? AND ref_id = ? LIMIT 1", kind, deliveryId).length > 0;
