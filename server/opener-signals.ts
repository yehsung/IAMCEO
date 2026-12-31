// 0.4.0: 비서가 먼저 말할 거리를 기록에서 고르는 판정. SQL 과 셈만 쓰고 AI 를 부르지 않는다. 숫자는 재지 않은 처음 값이다(출시 뒤 secretary_openers 의 answer 로 다시 본다).
// ② quiet(맡긴 일이 조용함)와 ③ unmerged(끝났는데 반영 안 됨)는 아침 브리핑도 함께 쓴다.
import type { Member, OwnerRequest, ScheduleWhen } from "../shared/types.ts";
import { hasMessageQuotes, hasRecallCuts } from "./db-v34.ts";
import { RISKY_DECISION } from "./decision-items.ts";
import { requestHeld } from "./flows/request-tasks.ts";
import { linkedRequests } from "./flows/worktree-merge.ts";
import { spokenNow } from "./schedule-consent.ts";
import { addDays, localAt, weekdayOf } from "./schedule-time.ts";
import { schedules } from "./schedules.ts";
import { confirmedQuestion } from "./secretary-asked.ts";
import { CLOSED_STAGES, secretaryBook } from "./secretary-book.ts";
import { reportedUnmerged, unmergedWorktrees } from "./secretary-conversation.ts";
import { serverCards } from "./server-cards.ts";
import type { Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";
import { waitingFor } from "./wait-book.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const STUCK_TIMES = 3, STUCK_WINDOW_MS = 7 * DAY, STUCK_SETTLED_MS = HOUR / 2;
const REPEAT_TIMES = 3, REPEAT_DAYS = 14, REPEAT_MIN = 6, REPEAT_MAX = 80;
export const QUIET_MS = 3 * HOUR, UNMERGED_MS = 2 * HOUR;
const QUIET_STAGES: ReadonlySet<string> = new Set(["accepted", "assigned", "in_progress"]);

export interface SignalPort {
  readonly store: Store;
  /** 그 직원이 일하는 중이다(명부의 상태와 실행기). */
  busy(member: Member): boolean;
}

/** 이 요청을 맡은 이들: PM 과 이어진 팀장(지금 있는 사람만). */
function workersOf(store: Store, request: OwnerRequest): Member[] {
  const pm = store.getConductor(request.projectId), ids = new Set([...(pm ? [pm.id] : []), ...(request.pmId ? [request.pmId] : []), ...request.links.map(link => link.memberId)]);
  return [...ids].flatMap(id => store.getMember(id) ?? []);
}
/** 이 요청을 맡은 이들이 모두 쉬고 있는가. */
export const teamRests = (port: SignalPort, request: OwnerRequest): boolean => resting(port, workersOf(port.store, request));
/** 모두 쉬고 있고, 그들에게 갈 깨우는 글과 그들이 올린 열린 결재가 없다. */
function resting({ store, busy }: SignalPort, members: readonly Member[]): boolean {
  return members.every(m => !busy(m) && !["working", "waiting", "blocked", "error"].includes(m.status) && !store.listPending(m.id).some(d => d.wake) && !store.listOpenDecisionsByMember(m.id).length);
}

/** ② 맡긴 일이 조용한 지 몇 ms 인가. 아니면 null. 팀이 일할 수 있었던 시간만 센다: Mac 이 자던 시간(awakeSince 앞)은 넣지 않는다. */
export function quietFor(port: SignalPort, request: OwnerRequest, awakeSince: number, now: number): number | null {
  // 0.5.1: 대표가 통째로 미룬 일은 조용한 것이 맞다.
  if (!QUIET_STAGES.has(request.stage) || requestHeld(port.store, request)) return null;
  const { store } = port, members = workersOf(store, request), latest = (sql: string, id: string) => Date.parse(store.db.query<{ at: string | null }, [string]>(sql).get(id)?.at ?? "") || 0;
  const since = Math.max(Date.parse(request.updatedAt), awakeSince, ...members.flatMap(m => [latest("SELECT MAX(at) AS at FROM messages WHERE member_id = ? AND mine = 0", m.id), latest("SELECT MAX(ended_at) AS at FROM execution_journal WHERE member_id = ?", m.id)]));
  if (now - since < QUIET_MS || !resting(port, members)) return null;
  // 0.5.1: 기다리는 까닭을 적어 두었다. 때가 되면 서버가 깨운다.
  if (waitingFor(store, members.map(m => m.id)).length) return null;
  // 멈췄다는 알림이 이미 나갔으면 같은 말을 하지 않는다.
  const alerted = store.db.query(`SELECT 1 FROM owner_digest_items i JOIN owner_digests d ON d.id = i.digest_id WHERE d.project_id = ? AND i.kind = 'member_alert' AND i.created_at >= ?
    AND (i.request_id = ? OR i.ref_id IN (SELECT value FROM json_each(?))) LIMIT 1`).get(request.projectId, new Date(now - QUIET_MS).toISOString(), request.id, JSON.stringify(members.map(m => m.id)));
  return alerted ? null : now - since;
}

/** ③ 다 만들었는데 아직 반영하지 않았다. 반영은 그 팀장의 요청을 모두 함께 하므로, 이 요청 하나만 든 작업본일 때만 말한다. */
export function unmerged(port: SignalPort, request: OwnerRequest, now: number): boolean {
  const { store } = port;
  if (!reportedUnmerged(store, request) || requestHeld(store, request)) return false;
  const reported = Math.max(...request.links.map(link => Date.parse(link.reportedAt ?? "") || 0));
  if (now - reported < UNMERGED_MS || !resting(port, workersOf(store, request))) return false;
  const waiting = unmergedWorktrees(store, request), carded = new Set(serverCards(store).list("merge", request.projectId).filter(card => card.state === "asked" || card.state === "running").map(card => card.target.worktreeId));
  return waiting.every(wt => !carded.has(wt.id) && linkedRequests(store, wt).every(other => other.id === request.id));
}

/** 비서가 이 요청의 소식(since 뒤)을 대표에게 전한 때. 전하지 않았으면 null. */
export function toldAt(store: Store, secretaryId: string, request: Pick<OwnerRequest, "id" | "projectId">, since: string): string | null {
  // 요청이 이어진 비서 글. 소식이 하나일 때만 이어지므로 이것만으로는 모자란다.
  const linked = store.db.query<{ at: string | null }, [string, string, string, string]>("SELECT MIN(at) AS at FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND request_id = ? AND at >= ?")
    .get(request.projectId, secretaryId, request.id, since)?.at ?? null;
  // 그 소식을 실은 턴에 비서가 대표 칸에 남긴 글. 턴 끝 글은 실행을 닫은 바로 뒤에 적힌다.
  const spoken = store.db.query<{ at: string | null }, [string, string, string, string]>(`SELECT MIN(m.at) AS at FROM owner_digest_items i JOIN owner_digests g ON g.id = i.digest_id AND g.state = 'sent' JOIN deliveries d ON d.id = g.delivery_id AND d.status = 'delivered'
    JOIN execution_journal e ON e.member_id = d.member_id AND instr(e.delivery_ids_json, '"' || d.id || '"') > 0
    JOIN messages m ON m.project_id = g.project_id AND m.member_id = ? AND m.mine = 0 AND m.channel IS NULL AND m.${NOT_AI_NOTICE} AND m.at >= e.created_at
      AND m.at < COALESCE((SELECT MIN(n.created_at) FROM execution_journal n WHERE n.member_id = e.member_id AND n.created_at > e.created_at), '9')
      AND (e.ended_at IS NULL OR julianday(m.at) <= julianday(e.ended_at) + 10.0 / 86400)
    WHERE i.request_id = ? AND i.created_at >= ? AND g.project_id = ?`).get(secretaryId, request.id, since, request.projectId)?.at ?? null;
  return linked && spoken ? (linked < spoken ? linked : spoken) : linked ?? spoken;
}
/** 대표가 이미 봤다: 비서가 전했고 그 뒤에 대표가 비서 칸에 글을 썼다(예약으로 들어온 글은 치지 않는다). 읽기만 한 것은 서버가 모른다. */
export function ownerSaw(store: Store, secretaryId: string, request: Pick<OwnerRequest, "id" | "projectId">, since: string): boolean {
  const told = toldAt(store, secretaryId, request, since), wrote = told ? store.lastOwnerChatAt(request.projectId, told) : null;
  return !!told && !!wrote && wrote > told;
}

/** ① 같은 일이 거듭 막혔다: 7일 안의 막힘 소식을 세되 사이에 새 지시가 있었던 것만 따로 센다(까닭만 고쳐 쓴 막힘은 한 번이다). 비서가 마지막 막힘을 전한 지 30분이 지났고 그 뒤 달라진 것이 없을 때 그 수. 아니면 null. */
export function stuckTimes({ store }: SignalPort, secretaryId: string, request: OwnerRequest, now: number): number | null {
  if (request.stage !== "blocked") return null;
  const notices = store.db.query<{ at: string }, [string, string]>("SELECT created_at AS at FROM owner_digest_items WHERE request_id = ? AND kind = 'request_blocked' AND created_at >= ? ORDER BY created_at")
    .all(request.id, new Date(now - STUCK_WINDOW_MS).toISOString()).map(row => row.at);
  let times = 0, before = "";
  for (const at of notices) if (!before || request.links.some(link => link.createdAt > before && link.createdAt < at)) { times++; before = at; }
  if (times < STUCK_TIMES) return null;
  const told = toldAt(store, secretaryId, request, notices.at(-1)!);
  return told && now - Date.parse(told) >= STUCK_SETTLED_MS && request.updatedAt <= told ? times : null;
}

/** ④ 같은 부탁이 되풀이됐다. base 는 오늘보다 앞선 가장 최근 글이다: 오늘 글을 예약의 근거로 삼으면 오늘 시킨 일이 '지금 하지 않는다'가 된다. */
export interface Repeated { shape: string; base: { id: string; body: string }; times: number; when: ScheduleWhen }
const LEAD = /^(?:오늘|지금|이번\s*주|어제)(?=\s|[,.])/;
/** 두 글이 같은 부탁인지 견주는 꼴. 비슷한 글을 같다고 보지 않는다: 놓치는 쪽이 틀리는 쪽보다 낫다. 짧거나 긴 글이면 null. */
export function shapeOf(text: string): string | null {
  const shape = text.normalize("NFC").toLowerCase().trim().replace(LEAD, "").replace(/[^\p{L}\p{N}]+/gu, ""), length = Array.from(shape).length;
  return length >= REPEAT_MIN && length <= REPEAT_MAX ? shape : null;
}
export function repeatedAsk({ store }: SignalPort, projectId: string, now: number, zone: string): Repeated | null {
  const today = localAt(now, zone).date, since = addDays(today, -REPEAT_DAYS);
  // 새 글부터. 예약으로 들어온 글, 첨부가 든 글, 비서 물음의 짧은 답은 세지 않는다. 잊으라고 한 말이 든 글도 세지 않는다: 그 글이 제안의 제목이 되어 새 글로 남는다.
  // 답장도 세지 않는다: '이것도 똑같이 고쳐 줘'는 가리킨 글마다 다른 일이고, 예약하면 가리키는 것이 없어진다.
  const kept = `${hasRecallCuts(store.db) ? " AND recall_cuts_json IS NULL" : ""}${hasMessageQuotes(store.db) ? " AND quote_message_id IS NULL" : ""}`;
  const said = store.db.query<{ id: string; body: string; at: string }, [string, string]>(`SELECT id, body, at FROM messages WHERE project_id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL AND attachments = '[]' AND at >= ?${kept}${spokenNow(store.db)} ORDER BY at DESC, rowid DESC`)
    .all(projectId, new Date(now - (REPEAT_DAYS + 2) * DAY).toISOString()).flatMap(m => { const shape = shapeOf(m.body), when = localAt(Date.parse(m.at), zone); return shape && when.date >= since && when.date <= today ? [{ ...m, ...when, shape }] : []; });
  const reserved = new Set(schedules(store).list(projectId).map(s => shapeOf(s.quote))), looked = new Set<string>();
  for (const last of said) {
    if (last.date !== today) return null;
    if (looked.has(last.shape)) continue;
    looked.add(last.shape);
    if (reserved.has(last.shape) || RISKY_DECISION.test(last.body)) continue;
    // 하루에 하나씩, 새 날부터.
    const days = [...new Map(said.filter(m => m.shape === last.shape && !confirmedQuestion(store, { id: m.id, projectId, at: m.at, body: m.body, mine: true })).reverse().map(m => [m.date, m])).values()].reverse();
    if (days.length < REPEAT_TIMES || days[0]!.date !== today) continue;
    const base = days[1]!, made = secretaryBook(store).requestIdContaining(projectId, base.id), request = made ? secretaryBook(store).request(made) : null;
    if (request && !CLOSED_STAGES.has(request.stage)) continue;
    const lately = days.slice(0, REPEAT_TIMES), weekdays = lately.map(m => weekdayOf(m.date)), middle = lately.map(m => m.time).sort()[1]!, time = `${middle.slice(0, 3)}${middle.slice(3) < "30" ? "00" : "30"}`;
    return { shape: last.shape, base: { id: base.id, body: base.body }, times: days.length,
      when: weekdays.every(day => day === weekdays[0]) ? { repeat: "weekly", weekdays: [weekdays[0]!], time } : { repeat: weekdays.every(day => day <= 5) ? "weekdays" : "daily", time } };
  }
  return null;
}
