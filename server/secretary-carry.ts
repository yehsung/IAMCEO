// 0.4.0 비서 없던 때에서 옮겨 온 프로젝트의 '이어 답하기'. 전환하는 순간 총괄이 이미 받아 둔 대표 글(carried)과 총괄이 앞서 올린 결재의 답
// (carriedDecisions)은 총괄이 끝까지 맡고, 그 답은 팀 소식이 아니라 대표 대화에 남는다. 전환 자체는 secretary-adopt.ts 가 한다.
//
// 판정은 저장된 실행 기록에서만 한다: 서버를 다시 켜도 답이 같고, 실행을 닫은 뒤에 쓰는 글(턴의 끝 글, '맡겼습니다' 확인 글)도 같은 칸으로 간다.
// 전환 기록이 없는 프로젝트(처음부터 비서와 일한 곳, 비서 없는 곳)에서는 늘 거짓이다.
//
// store.ts 가 이 파일을 부를 수 있게 Store 는 타입으로만 쓴다.
import { isResumeText } from "./api-outage.ts";
import { partialAnswerOf } from "./decision-items.ts";
import { CLAUDE_BACKGROUND_REASON } from "./runner/claude-turn.ts";
import { isPm, REPORT_SUPPLEMENT_SOURCE } from "./secretary.ts";
import type { Member } from "../shared/types.ts";
import type { Store } from "./store.ts";

/** settings 의 키. { [projectId]: SecretaryAdoption } */
export const ADOPTION_KEY = "secretaryAdoption";

export interface SecretaryAdoption {
  /** 전환한 때. 총괄이 이보다 앞에 맡긴 지시가 '전환 앞의 일'이다. */
  at: string;
  /** upgrade 서버를 새 판으로 올린 뒤, unarchive 보관함에서 꺼낼 때, create 처음부터 비서와 일하는 새 프로젝트(옮긴 것이 없다). */
  via: "upgrade" | "unarchive" | "create";
  /** 전환 앞에 저장돼 있던 비서 설정. 고른 적이 없으면 null. */
  before: Record<string, unknown> | null;
  /** 전환할 때의 총괄. 없었으면 null. */
  leadId: string | null;
  /** 0.1.0 의 옛 실행기에서 돌던 총괄이다. 그 세션은 다시 열 수 없어 이어 답하기를 걸지 않는다(받았던 글은 비서에게 '끝나지 않은 글'로 알린다). */
  legacyLead?: true;
  /** 전환 앞에 비서와 말해 본 적이 있는 프로젝트다(껐던 비서). 안내 카드를 띄울지 정할 때 본다. */
  usedBefore?: true;
  /** 총괄이 이미 받았거나 넣는 중이던 대표 글. */
  carried: string[];
  /** 총괄이 전환 앞에 올려, 답을 기다리거나 답을 아직 다 처리하지 못한 결재. */
  carriedDecisions: string[];
  /** 위의 둘에 모두 답했거나 더 답할 수 없게 된 때. */
  settledAt?: string;
  /** 비서의 첫 인사. 지난 대화가 없어 남기지 않았으면 null. */
  greetingId: string | null;
  /** 전환 앞의 DB 사본 이름(데이터 폴더 안). 메모리 DB 면 null. */
  backup: string | null;
}

type Db = Pick<Store, "db">;
const DAY_MS = 86_400_000;
/** 끊긴 턴이 이어지기를 기다리는 동안. 주간 사용 한도가 풀리는 데 길어야 이만큼 걸린다. */
const CUT_MS = 7 * DAY_MS;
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

interface Run { run_id: string; delivery_ids_json: string; phase: string; result: string | null; ended: string; seq: number }
const RUN = "SELECT run_id, delivery_ids_json, phase, result, COALESCE(ended_at, created_at) AS ended, rowid AS seq FROM execution_journal";
const isOpen = (run: Run): boolean => run.phase !== "ended" && run.phase !== "interrupted";
const runsOf = (store: Db, memberId: string): Run[] => {
  // 열린 실행은 모두, 닫힌 실행은 마지막 하나만 본다.
  const open = store.db.query<Run, [string]>(`${RUN} WHERE member_id = ? AND phase NOT IN ('ended','interrupted') ORDER BY rowid`).all(memberId);
  const last = lastRun(store, memberId);
  return last && !open.some(run => run.run_id === last.run_id) ? [...open, last] : open;
};
const lastRun = (store: Db, memberId: string, before = Number.MAX_SAFE_INTEGER): Run | null =>
  store.db.query<Run, [string, number]>(`${RUN} WHERE member_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT 1`).get(memberId, before);

/** 이 직원이 지금 터미널에서 뒤 작업을 기다리는 실행(store.ts backgroundAwaitingRuns 와 같은 조건, 하루 안에 닫힌 것). */
const behindRuns = (store: Db, memberId: string, now: number): Run[] => store.db.query<Run, [string, string, string]>(`${RUN} WHERE member_id = ?1 AND reason = ?2 AND result = 'success' AND ended_at >= ?3 AND report_requested_at IS NULL
  AND json_extract(terminal_identity_json, '$.terminalId') = (SELECT pane_id FROM members WHERE id = ?1) ORDER BY rowid`).all(memberId, CLAUDE_BACKGROUND_REASON, new Date(now - DAY_MS).toISOString());

/** 대표가 한 말: 대표 글과, 이 직원이 올린 결재에 준 답. */
interface OwnerWords { messages: Set<string>; decisions: Set<string> }
const noWords = (): OwnerWords => ({ messages: new Set(), decisions: new Set() });

/** 이 직원이 올린 결재를 연 실행. 도구 승인 카드는 결재가 아니다. */
function askedIn(store: Db, memberId: string, decisionId: string): { run: Run | null } | null {
  const asked = store.db.query<{ at: string }, [string, string]>("SELECT created_at AS at FROM decisions WHERE id = ? AND member_id = ? AND tool_permission_json IS NULL").get(decisionId, memberId);
  return asked && { run: store.db.query<Run, [string, string]>(`${RUN} WHERE member_id = ? AND created_at <= ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(memberId, asked.at) };
}

/** 이 전달들과, 보고 보완·이어가기·결재 답으로 이어 가는 앞 실행에 실린 대표의 말. */
function wordsIn(store: Db, memberId: string, deliveryIds: readonly string[], before: number, found = noWords(), depth = 0): OwnerWords {
  for (const id of deliveryIds) {
    const d = store.db.query<{ kind: string; refType: string | null; refId: string | null; text: string }, [string]>("SELECT kind, ref_type AS refType, ref_id AS refId, text FROM deliveries WHERE id = ?").get(id);
    if (d?.kind === "user_message" && d.refType === "message" && d.refId) found.messages.add(d.refId);
    let run: Run | null = null;
    if (d?.kind === "answer") {
      const decision = answeredDecision(d), asked = decision ? askedIn(store, memberId, decision) : null;
      if (asked) { found.decisions.add(decision!); run = asked.run; }
    } else if (d?.kind === "system") {
      const source = REPORT_SUPPLEMENT_SOURCE.exec(d.text)?.[1];
      run = source ? store.db.query<Run, [string, string]>(`${RUN} WHERE run_id = ? AND member_id = ?`).get(source, memberId)
        : isResumeText(d.text) ? lastRun(store, memberId, before) : null;
    }
    if (run && depth < CHAIN_MAX) wordsOf(store, memberId, run, found, depth + 1);
  }
  return found;
}
const wordsOf = (store: Db, memberId: string, run: Run, found = noWords(), depth = 0): OwnerWords => wordsIn(store, memberId, JSON.parse(run.delivery_ids_json) as string[], run.seq, found, depth);
const answeredDecision = (d: { kind: string; refType: string | null; refId: string | null }): string | null => d.refType === "decision" ? d.refId : partialAnswerOf(d)?.decisionId ?? null;

/**
 * 이 직원이 손에 든 대표의 말. 직원의 저장된 상태(member.status)는 보지 않는다: 서버가 막 떠서 복구하기 전이면 꺼지기 전의 값이다.
 * - 끝나지 않은 실행에 실린 것(그 실행이 잇는 앞 실행의 것도)
 * - 사용 한도·연결 오류로 끊긴 마지막 실행의 것(이어가기 글이 나중에 온다). 도중에 남긴 글은 답을 마쳤다는 뜻이 아니라서 끊긴 뒤의 결과 글만 본다.
 *   끊긴 지 cutWithinMs 가 지났으면 이어질 일이 없다고 본다
 * - 줄에 선 보고 보완·이어가기가 이을 것
 */
function inHand(store: Db, memberId: string, now: number, cutWithinMs: number): OwnerWords {
  const found = noWords();
  // 0.5.0: 뒤 작업을 남기고 닫힌 턴은 아직 끝난 것이 아니다. 그 작업 뒤에 Claude 가 스스로 여는 턴에서 답한다. 끝나지 않는 프로그램을 끝없이 기다리지 않게 하루까지만 본다.
  for (const run of behindRuns(store, memberId, now)) wordsOf(store, memberId, run, found);
  for (const run of runsOf(store, memberId)) {
    if (!isOpen(run) && (run.result === "success" || now - Date.parse(run.ended) > cutWithinMs || spokeSince(store, memberId, run.ended))) continue;
    wordsOf(store, memberId, run, found);
  }
  const next = store.db.query<{ id: string }, [string]>("SELECT id FROM deliveries WHERE member_id = ? AND kind = 'system' AND status IN ('queued','held','delivering') ORDER BY rowid").all(memberId).map(r => r.id);
  return wordsIn(store, memberId, next, Number.MAX_SAFE_INTEGER, found);
}
const spokeSince = (store: Db, memberId: string, at: string): boolean =>
  !!store.db.query(`SELECT 1 FROM messages m WHERE m.member_id = ? AND m.at >= ? AND ${RESULT_SQL} LIMIT 1`).get(memberId, at);

/**
 * 전환할 때 총괄에게 남는 대표의 말.
 * - messages: 손에 든 글, 넣는 중이거나 봉투에 실려 들어갔는지 모르거나 직접 붙인 세션의 수신함에 준 글, 답을 기다리는 결재를 올린 턴의 글
 * - decisions: 총괄이 올려 아직 열려 있는 결재, 답을 아직 넣지 않았거나 그 답으로 일하는 중인 결재
 */
export function receivedOwnerWords(store: Db, memberId: string, now = Date.now()): { messages: string[]; decisions: string[] } {
  const found = inHand(store, memberId, now, CUT_MS);
  for (const { id } of store.db.query<{ id: string }, [string]>(`SELECT d.ref_id AS id FROM deliveries d
    WHERE d.member_id = ? AND d.kind = 'user_message' AND d.ref_type = 'message' AND d.ref_id IS NOT NULL AND d.status <> 'delivered' AND (
      d.status = 'delivering'
      OR EXISTS (SELECT 1 FROM delivery_recovery r WHERE r.delivery_id = d.id AND r.phase IN ('checking','waiting','retry_wait','needs_owner') AND NOT (r.phase = 'waiting' AND r.reason = 'input_busy'))
      OR d.status IN ('queued','held') AND EXISTS (SELECT 1 FROM delivery_dispatch_items i JOIN delivery_dispatches x ON x.id = i.dispatch_id WHERE i.delivery_id = d.id AND x.transport_state <> 'rejected')
      OR EXISTS (SELECT 1 FROM manual_inbox_items i JOIN manual_inbox_batches b ON b.id = i.batch_id WHERE i.delivery_id = d.id AND b.acknowledged_at IS NULL))
    ORDER BY d.rowid`).all(memberId)) found.messages.add(id);
  wordsIn(store, memberId, waiting(store, memberId).filter(d => d.kind === "answer").map(d => d.id), Number.MAX_SAFE_INTEGER, found);
  for (const { id, status } of store.db.query<{ id: string; status: string }, [string]>("SELECT id, status FROM decisions WHERE member_id = ? AND status IN ('open','answered') AND tool_permission_json IS NULL ORDER BY rowid").all(memberId)) {
    found.decisions.add(id);
    const run = status === "open" ? askedIn(store, memberId, id)?.run : null;
    if (run) wordsOf(store, memberId, run, found);
  }
  return { messages: [...found.messages], decisions: [...found.decisions] };
}

/** 이 직원 앞에 있는 대표 글과 결재 답 가운데 아직 들어가지 않은 것. 실패로 끝났거나 대표가 그만 보내기로 한 것은 뺀다. */
function waiting(store: Db, memberId: string): { id: string; kind: string; refType: string | null; refId: string | null; phase: string | null }[] {
  return store.db.query<{ id: string; kind: string; refType: string | null; refId: string | null; phase: string | null }, [string]>(`SELECT d.id, d.kind, d.ref_type AS refType, d.ref_id AS refId, r.phase
    FROM deliveries d LEFT JOIN delivery_recovery r ON r.delivery_id = d.id
    WHERE d.member_id = ? AND d.kind IN ('user_message','answer') AND d.status IN ('queued','held','delivering') AND COALESCE(r.phase, '') <> 'stopped' ORDER BY d.rowid`).all(memberId);
}

const carriedBy = (store: Db, projectId: string, memberId: string | null | undefined): SecretaryAdoption | null => {
  if (!memberId) return null;
  const adoption = adoptionOf(store, projectId);
  return adoption && (adoption.carried.length || adoption.carriedDecisions.length) && !adoption.legacyLead && !adoption.settledAt && adoption.leadId === memberId ? adoption : null;
};
const isManual = (store: Db, memberId: string): boolean => store.db.query<{ origin: string }, [string]>("SELECT origin FROM members WHERE id = ?").get(memberId)?.origin === "manual";

/**
 * 이 직원이 지금 쓰는 글이 전환 앞에 받은 대표 글이나 전환 앞에 올린 결재의 답으로 한 일인가. 참이면 그 글은 대표 대화 칸이다.
 * 열린 실행이 없으면 마지막 실행으로 본다(끝 글과 확인 글은 실행을 닫은 뒤에 쓰인다). 전환 뒤에 받은 일의 턴이면 거짓이다.
 */
export function answersCarried(store: Db, projectId: string, memberId: string | null | undefined): boolean {
  const adoption = carriedBy(store, projectId, memberId);
  if (!adoption) return false;
  // 직접 붙인 세션에는 실행 기록이 없다: 전환 뒤 첫 결과 글까지를 그 답으로 본다.
  if (isManual(store, memberId!)) return !spokeSince(store, memberId!, adoption.at);
  const runs = runsOf(store, memberId!), open = runs.filter(isOpen);
  return (open.length ? open : runs).some(run => {
    const { messages, decisions } = wordsOf(store, memberId!, run);
    return adoption.carried.some(id => messages.has(id)) || adoption.carriedDecisions.some(id => decisions.has(id));
  });
}

/**
 * 총괄이 곧 이어 할 전환 앞의 일이 남았는가. 남은 동안 총괄은 총괄의 도구를 그대로 쓰고, PM 지침으로 다시 여는 것도 미룬다.
 * 언제 풀릴지 모르는 것은 기다리지 않는다: 대표가 정해야 하는 전달 확인, 대표가 아직 답하지 않은 결재, 끊긴 채 하루가 지난 턴.
 * 그런 것이 뒤에 이어지더라도 그 답은 대표 대화에 남는다(answersCarried).
 */
export function carriedLeft(store: Db, projectId: string, memberId: string | null | undefined, now = Date.now(), cutWithinMs = DAY_MS): boolean {
  const adoption = carriedBy(store, projectId, memberId);
  if (!adoption) return false;
  if (isManual(store, memberId!)) return !spokeSince(store, memberId!, adoption.at);
  const queue = waiting(store, memberId!), stuck = refs(queue.filter(d => d.phase === "needs_owner"));
  return holds(adoption, [inHand(store, memberId!, now, cutWithinMs), refs(queue)], stuck);
}

/**
 * 비서와 일하게 됐지만 아직 총괄의 지침과 도구로 두어야 하는 총괄인가. 띄우기(desiredConfig·rulesFor)와 도구 목록(agent-tools.ts)이 같은 답을 쓴다.
 * - 한 번 PM 으로 띄운 세션은 되돌리지 않는다. 늦게 온 결재 답도 PM 이 받고, 그 답은 여전히 대표 대화에 남는다(answersCarried).
 * - 비서 요청은 PM 의 도구가 있어야 처리한다. 하던 턴이 끝나고 요청이 줄에 섰으면 더 기다리지 않는다.
 * - 끊긴 턴이 이어지기를 기다리는 것은 다른 일이 없을 때뿐이다.
 */
export function staysLead(store: Pick<Store, "db" | "secretaryModeOn" | "getAppliedConfig">, member: Pick<Member, "id" | "kind" | "projectId">, now = Date.now()): boolean {
  if (!isPm(store, member) || !store.db || !carriedBy(store, member.projectId, member.id)) return false;
  if (store.getAppliedConfig(member.id)?.roleMode === "pm") return false;
  const next = new Set(store.db.query<{ kind: string }, [string]>("SELECT DISTINCT kind FROM deliveries WHERE member_id = ? AND kind IN ('request','report') AND wake = 1 AND status IN ('queued','held','delivering')").all(member.id).map(r => r.kind));
  if (next.has("request") && !isManual(store, member.id) && !runsOf(store, member.id).some(isOpen)) return false;
  return carriedLeft(store, member.projectId, member.id, now, next.size ? -1 : DAY_MS);
}
function refs(queue: ReturnType<typeof waiting>): OwnerWords {
  const found = noWords();
  for (const d of queue) {
    const decision = d.kind === "answer" ? answeredDecision(d) : null;
    if (decision) found.decisions.add(decision);
    else if (d.kind === "user_message" && d.refType === "message" && d.refId) found.messages.add(d.refId);
  }
  return found;
}
const holds = (adoption: SecretaryAdoption, words: readonly OwnerWords[], except = noWords()): boolean =>
  adoption.carried.some(id => !except.messages.has(id) && words.some(w => w.messages.has(id))) || adoption.carriedDecisions.some(id => !except.decisions.has(id) && words.some(w => w.decisions.has(id)));

/** 이어 답할 일이 뒤에라도 생길 수 있는가. carriedLeft 가 기다리지 않는 것까지 모두 본다: 여기서 끝났다고 적으면 그 뒤의 답은 팀 소식으로 간다. */
function mayAnswerLater(store: Db, adoption: SecretaryAdoption, now: number): boolean {
  const leadId = adoption.leadId!;
  if (isManual(store, leadId)) return !spokeSince(store, leadId, adoption.at);
  return holds(adoption, [inHand(store, leadId, now, CUT_MS), refs(waiting(store, leadId))])
    || adoption.carriedDecisions.some(id => store.db.query<{ status: string }, [string]>("SELECT status FROM decisions WHERE id = ?").get(id)?.status === "open");
}

/** 이어 답하기가 끝나지 않은 프로젝트와 그 총괄. */
export function openCarries(store: Db): { projectId: string; leadId: string }[] {
  return Object.keys(settingObject(store, ADOPTION_KEY)).flatMap(projectId => {
    const leadId = adoptionOf(store, projectId)?.leadId;
    return leadId && carriedBy(store, projectId, leadId) ? [{ projectId, leadId }] : [];
  });
}

/** 그 턴의 글(끝 글, '맡겼습니다' 확인 글)을 모두 쓴 뒤에 부른다. 뒤에라도 이어질 것이 없으면 끝난 때를 적어 그 뒤로는 실행 기록을 읽지 않는다. 이번에 끝냈으면 true. */
export function settleCarried(store: Pick<Store, "db" | "transaction">, projectId: string, now = Date.now()): boolean {
  return store.transaction(() => {
    const adoption = adoptionOf(store, projectId);
    if (!adoption || !carriedBy(store, projectId, adoption.leadId) || mayAnswerLater(store, adoption, now)) return false;
    saveSetting(store, ADOPTION_KEY, { ...settingObject(store, ADOPTION_KEY), [projectId]: { ...adoption, settledAt: new Date(now).toISOString() } });
    return true;
  });
}

/**
 * 이 글들 가운데 전환 앞에 맡긴 일의 결과(완료·막힘)인 것. 요청 번호가 없는 일이라 PM 이 대표에게 알렸는지 서버가 따로 확인해야 한다.
 * 어느 지시의 보고인지는 적혀 있지 않아 팀장마다 수로 센다: 전환 앞의 지시마다 하나가 남고, '완료' 하나가 하나를 지운다. 막힘은 끝이 아니라 지우지 않는다.
 * 전환 뒤의 요청에 이어진 보고는 세지 않는다(그쪽 확인이 따로 있다). 수가 어긋나면 한 번 더 묻는 쪽이다. 전환하고 14일이 지나면 빈 목록이다.
 */
export function earlierWorkReports(store: Db, projectId: string, messageIds: readonly string[], now = Date.now()): string[] {
  const adoption = messageIds.length ? adoptionOf(store, projectId) : null;
  if (!adoption || now - Date.parse(adoption.at) > EARLIER_WORK_DAYS * DAY_MS) return [];
  const members = new Set(messageIds.map(id => store.db.query<{ id: string | null }, [string, string]>("SELECT member_id AS id FROM messages WHERE id = ? AND project_id = ?").get(id, projectId)?.id));
  const found = new Set<string>();
  for (const memberId of members) {
    if (!memberId) continue;
    let left = 0;
    for (const e of store.db.query<{ id: string; kind: string; at: string; linked: number }, [string, string, string]>(`
      SELECT id, '지시' AS kind, created_at AS at, 0 AS linked, 0 AS part, rowid AS seq FROM deliveries WHERE project_id = ?1 AND member_id = ?2 AND kind = 'instruction' AND status <> 'failed' AND created_at < ?3
      UNION ALL SELECT m.id, m.kind, m.at, EXISTS (SELECT 1 FROM owner_request_links l WHERE l.member_id = m.member_id AND l.report_message_id = m.id), 1, m.rowid FROM messages m
        WHERE m.project_id = ?1 AND m.member_id = ?2 AND m.mine = 0 AND m.who <> '시스템' AND m.kind IN ('완료','막힘')
      ORDER BY at, part, seq`).all(projectId, memberId, adoption.at)) {
      if (e.kind === "지시") { left++; continue; }
      if (e.linked || !left) continue;
      if (e.at >= adoption.at) found.add(e.id);
      if (e.kind === "완료") left--;
    }
  }
  return messageIds.filter(id => found.has(id));
}
