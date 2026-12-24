// 0.4.0 비서 없던 때에서 옮겨 온 프로젝트의 '이어 답하기'. 전환하는 순간 총괄이 이미 받아 둔 대표 글(carried)은 총괄이 끝까지 답하고,
// 그 답은 팀 소식이 아니라 대표 대화에 남는다. 전환 자체는 secretary-adopt.ts 가 한다.
//
// 판정은 저장된 실행 기록에서만 한다: 서버를 다시 켜도 답이 같고, 실행을 닫은 뒤에 쓰는 글(턴의 끝 글, '맡겼습니다' 확인 글)도 같은 칸으로 간다.
// 전환 기록이 없는 프로젝트(처음부터 비서와 일한 곳, 비서 없는 곳)에서는 늘 거짓이다.
//
// store.ts 가 이 파일을 부를 수 있게 Store 는 타입으로만 쓴다.
import { isResumeText } from "./api-outage.ts";
import { REPORT_SUPPLEMENT_SOURCE } from "./secretary.ts";
import type { Store } from "./store.ts";

/** settings 의 키. { [projectId]: SecretaryAdoption } */
export const ADOPTION_KEY = "secretaryAdoption";

export interface SecretaryAdoption {
  /** 전환한 때. 총괄이 이보다 앞에 맡긴 지시가 '전환 앞의 일'이다. */
  at: string;
  /** upgrade 서버를 새 판으로 올린 뒤, unarchive 보관함에서 꺼낼 때. */
  via: "upgrade" | "unarchive";
  /** 전환 앞에 저장돼 있던 비서 설정. 고른 적이 없으면 null. */
  before: Record<string, unknown> | null;
  /** 전환할 때의 총괄. 없었으면 null. */
  leadId: string | null;
  /** 0.1.0 의 옛 실행기에서 돌던 총괄이다. 그 세션은 다시 열 수 없어 이어 답하기를 걸지 않는다(받았던 글은 비서에게 '끝나지 않은 글'로 알린다). */
  legacyLead?: true;
  /** 총괄이 이미 받았거나 넣는 중이던 대표 글. */
  carried: string[];
  /** carried 에 모두 답했거나 더 답할 수 없게 된 때. */
  settledAt?: string;
  /** 비서의 첫 인사. 지난 대화가 없어 남기지 않았으면 null. */
  greetingId: string | null;
  /** 전환 앞의 DB 사본 이름(데이터 폴더 안). 메모리 DB 면 null. */
  backup: string | null;
}

type Db = Pick<Store, "db">;
const DAY_MS = 86_400_000;
/** 전환 앞에 맡긴 일의 결과를 PM 이 대표에게 알렸는지 확인하는 동안. */
export const EARLIER_WORK_DAYS = 14;
/** 보고 보완·이어가기를 거슬러 올라가는 한도(flows/secretary.ts TURN_CHAIN_MAX 와 같다). */
const CHAIN_MAX = 6;
/** 결과를 말한 글(진행·알림은 아니다). 서버가 쓴 글은 뺀다. */
const RESULT_SQL = "m.mine = 0 AND m.who <> '시스템' AND m.text_ref IS NULL AND m.kind IN ('완료','답변','막힘','질문')";

/** 설정 표의 객체 값. 없거나 깨졌으면 빈 객체. */
export function settingObject(store: Db, key: string): Record<string, unknown> {
  const row = store.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
  try {
    const value: unknown = row ? JSON.parse(row.value) : null;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
export function saveSetting(store: Db, key: string, value: unknown): void {
  store.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

/** 전환 기록. 전환한 적이 없으면 null. */
export function adoptionOf(store: Db, projectId: string): SecretaryAdoption | null {
  const saved = settingObject(store, ADOPTION_KEY)[projectId] as Partial<SecretaryAdoption> | undefined;
  return saved && typeof saved === "object" && typeof saved.at === "string" && Array.isArray(saved.carried) ? saved as SecretaryAdoption : null;
}

interface Run { run_id: string; delivery_ids_json: string; phase: string; result: string | null; created_at: string; seq: number }
const RUN = "SELECT run_id, delivery_ids_json, phase, result, created_at, rowid AS seq FROM execution_journal";
const isOpen = (run: Run): boolean => run.phase !== "ended" && run.phase !== "interrupted";
const runsOf = (store: Db, memberId: string): Run[] => {
  // 열린 실행은 모두, 닫힌 실행은 마지막 하나만 본다.
  const open = store.db.query<Run, [string]>(`${RUN} WHERE member_id = ? AND phase NOT IN ('ended','interrupted') ORDER BY rowid`).all(memberId);
  const last = lastRun(store, memberId);
  return last && !open.some(run => run.run_id === last.run_id) ? [...open, last] : open;
};
const lastRun = (store: Db, memberId: string, before = Number.MAX_SAFE_INTEGER): Run | null =>
  store.db.query<Run, [string, number]>(`${RUN} WHERE member_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT 1`).get(memberId, before);

/** 이 전달들과, 보고 보완·이어가기로 이어 가는 앞 실행에 실린 대표 글. */
function ownerMessagesIn(store: Db, memberId: string, deliveryIds: readonly string[], before: number, depth = 0, found = new Set<string>()): Set<string> {
  for (const id of deliveryIds) {
    const d = store.db.query<{ kind: string; ref_type: string | null; ref_id: string | null; text: string }, [string]>("SELECT kind, ref_type, ref_id, text FROM deliveries WHERE id = ?").get(id);
    if (d?.kind === "user_message" && d.ref_type === "message" && d.ref_id) found.add(d.ref_id);
    if (d?.kind !== "system" || depth >= CHAIN_MAX) continue;
    const source = REPORT_SUPPLEMENT_SOURCE.exec(d.text)?.[1];
    const run = source ? store.db.query<Run, [string, string]>(`${RUN} WHERE run_id = ? AND member_id = ?`).get(source, memberId)
      : isResumeText(d.text) ? lastRun(store, memberId, before) : null;
    if (run) ownerMessagesIn(store, memberId, JSON.parse(run.delivery_ids_json) as string[], run.seq, depth + 1, found);
  }
  return found;
}
const ownerMessagesOf = (store: Db, memberId: string, run: Run): Set<string> => ownerMessagesIn(store, memberId, JSON.parse(run.delivery_ids_json) as string[], run.seq);

/**
 * 이 직원이 받아 놓고 아직 끝내지 않은 대표 글. 직원의 저장된 상태(member.status)는 보지 않는다: 서버가 막 떠서 복구하기 전이면 꺼지기 전의 값이다.
 * - 끝나지 않은 실행에 실린 글(그 실행이 잇는 앞 실행의 것도)
 * - 사용 한도·연결 오류로 끊겨 답 없이 끝난 마지막 실행의 글(이어가기 글이 나중에 온다). cutWithinMs 안에 시작한 실행만: 오래전에 끊긴 것은 이어질 일이 없다
 * - 넣는 중이거나, 봉투에 실려 들어갔는지 모르거나, 직접 붙인 세션의 수신함에 준 글
 * - 줄에 선 보고 보완·이어가기가 이을 글
 */
export function unfinishedOwnerMessages(store: Db, memberId: string, now = Date.now(), cutWithinMs = 7 * DAY_MS): string[] {
  const found = new Set(store.db.query<{ id: string }, [string]>(`SELECT d.ref_id AS id FROM deliveries d
    WHERE d.member_id = ? AND d.kind = 'user_message' AND d.ref_type = 'message' AND d.ref_id IS NOT NULL AND d.status <> 'delivered' AND (
      d.status = 'delivering'
      OR EXISTS (SELECT 1 FROM delivery_recovery r WHERE r.delivery_id = d.id AND r.phase IN ('checking','waiting','retry_wait','needs_owner') AND NOT (r.phase = 'waiting' AND r.reason = 'input_busy'))
      OR d.status IN ('queued','held') AND EXISTS (SELECT 1 FROM delivery_dispatch_items i JOIN delivery_dispatches x ON x.id = i.dispatch_id WHERE i.delivery_id = d.id AND x.transport_state <> 'rejected')
      OR EXISTS (SELECT 1 FROM manual_inbox_items i JOIN manual_inbox_batches b ON b.id = i.batch_id WHERE i.delivery_id = d.id AND b.acknowledged_at IS NULL))
    ORDER BY d.rowid`).all(memberId).map(r => r.id));
  for (const run of runsOf(store, memberId)) {
    if (!isOpen(run) && (run.result === "success" || now - Date.parse(run.created_at) > cutWithinMs || spokeSince(store, memberId, run.created_at))) continue;
    for (const id of ownerMessagesOf(store, memberId, run)) found.add(id);
  }
  const next = store.db.query<{ id: string }, [string]>("SELECT id FROM deliveries WHERE member_id = ? AND kind = 'system' AND status IN ('queued','held','delivering') ORDER BY rowid").all(memberId).map(r => r.id);
  for (const id of ownerMessagesIn(store, memberId, next, Number.MAX_SAFE_INTEGER)) found.add(id);
  return [...found];
}
const spokeSince = (store: Db, memberId: string, at: string): boolean =>
  !!store.db.query(`SELECT 1 FROM messages m WHERE m.member_id = ? AND m.at >= ? AND ${RESULT_SQL} LIMIT 1`).get(memberId, at);

const carriedBy = (store: Db, projectId: string, memberId: string | null | undefined): SecretaryAdoption | null => {
  if (!memberId) return null;
  const adoption = adoptionOf(store, projectId);
  return adoption && adoption.carried.length && !adoption.legacyLead && !adoption.settledAt && adoption.leadId === memberId ? adoption : null;
};

/**
 * 이 직원이 지금 쓰는 글이 전환 앞에 받은 대표 글의 답인가. 참이면 그 글은 대표 대화 칸이다.
 * 열린 실행이 없으면 마지막 실행으로 본다(끝 글과 확인 글은 실행을 닫은 뒤에 쓰인다). 전환 뒤에 받은 일의 턴이면 거짓이다.
 */
export function answersCarried(store: Db, projectId: string, memberId: string | null | undefined): boolean {
  const adoption = carriedBy(store, projectId, memberId);
  if (!adoption) return false;
  // 직접 붙인 세션에는 실행 기록이 없다: 전환 뒤 첫 결과 글까지를 그 답으로 본다.
  if (store.db.query<{ origin: string }, [string]>("SELECT origin FROM members WHERE id = ?").get(memberId!)?.origin === "manual") return !spokeSince(store, memberId!, adoption.at);
  const runs = runsOf(store, memberId!), open = runs.filter(isOpen);
  return (open.length ? open : runs).some(run => [...ownerMessagesOf(store, memberId!, run)].some(id => adoption.carried.includes(id)));
}

/** 전환 앞에 받은 대표 글이 아직 남았는가. 남은 동안 총괄은 총괄의 도구를 그대로 쓰고, PM 지침으로 다시 여는 것도 미룬다. */
export function carriedLeft(store: Db, projectId: string, memberId: string | null | undefined, now = Date.now()): boolean {
  const adoption = carriedBy(store, projectId, memberId);
  if (!adoption) return false;
  if (store.db.query<{ origin: string }, [string]>("SELECT origin FROM members WHERE id = ?").get(memberId!)?.origin === "manual") return !spokeSince(store, memberId!, adoption.at);
  // 대표가 정해야 풀리는 전달 확인은 기다리지 않는다: 언제 풀릴지 모르는 것 때문에 PM 으로 바뀌지 못한다.
  const stuck = store.db.query<{ id: string }, [string]>(`SELECT d.ref_id AS id FROM deliveries d JOIN delivery_recovery r ON r.delivery_id = d.id
    WHERE d.member_id = ? AND d.kind = 'user_message' AND d.ref_type = 'message' AND r.phase = 'needs_owner'`).all(memberId!).map(r => r.id);
  // 끊긴 채 하루가 지났으면 기다리지 않는다. 뒤에 이어 하더라도 그 답은 대표 대화에 남는다(answersCarried).
  return unfinishedOwnerMessages(store, memberId!, now, DAY_MS).some(id => adoption.carried.includes(id) && !stuck.includes(id));
}

/** 그 턴의 글(끝 글, '맡겼습니다' 확인 글)을 모두 쓴 뒤에 부른다. 남은 것이 없으면 끝난 때를 적어 뒤로는 실행 기록을 읽지 않는다. 이번에 끝냈으면 true. */
export function settleCarried(store: Pick<Store, "db" | "transaction">, projectId: string, now = Date.now()): boolean {
  return store.transaction(() => {
    const adoption = adoptionOf(store, projectId);
    if (!adoption || !carriedBy(store, projectId, adoption.leadId) || carriedLeft(store, projectId, adoption.leadId, now)) return false;
    saveSetting(store, ADOPTION_KEY, { ...settingObject(store, ADOPTION_KEY), [projectId]: { ...adoption, settledAt: new Date(now).toISOString() } });
    return true;
  });
}

/**
 * 이 글들 가운데 전환 앞에 맡긴 일의 첫 결과(완료·막힘)인 것. 요청 번호가 없는 일이라 PM 이 대표에게 알렸는지 서버가 따로 확인해야 한다.
 * 전환 앞에 나간 지시마다 첫 결과 하나씩이고, 전환하고 14일이 지나면 빈 목록이다.
 */
export function earlierWorkReports(store: Db, projectId: string, messageIds: readonly string[], now = Date.now()): string[] {
  const adoption = messageIds.length ? adoptionOf(store, projectId) : null;
  if (!adoption || now - Date.parse(adoption.at) > EARLIER_WORK_DAYS * DAY_MS) return [];
  return messageIds.filter(id => !!store.db.query(`SELECT 1 FROM messages m JOIN deliveries d ON d.project_id = m.project_id AND d.member_id = m.member_id
    WHERE m.id = ?1 AND m.project_id = ?2 AND m.at >= ?3 AND m.kind IN ('완료','막힘') AND m.mine = 0 AND m.who <> '시스템'
      AND d.kind = 'instruction' AND d.status <> 'failed' AND d.created_at < ?3
      AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.member_id = m.member_id AND e.mine = 0 AND e.who <> '시스템' AND e.kind IN ('완료','막힘') AND e.id <> m.id AND e.at >= d.created_at AND e.at < m.at)
    LIMIT 1`).get(id, projectId, adoption.at));
}
