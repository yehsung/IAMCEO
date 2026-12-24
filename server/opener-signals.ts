// 0.4.0: 비서가 먼저 말할 거리를 기록에서 고르는 판정. SQL 과 셈만 쓰고 AI 를 부르지 않는다. 숫자는 재지 않은 처음 값이다(출시 뒤 secretary_openers 의 answer 로 다시 본다).
// ② quiet(맡긴 일이 조용함)와 ③ unmerged(끝났는데 반영 안 됨)는 아침 브리핑도 함께 쓴다.
import type { Member, OwnerRequest } from "../shared/types.ts";
import { linkedRequests } from "./flows/worktree-merge.ts";
import { reportedUnmerged, unmergedWorktrees } from "./secretary-conversation.ts";
import { serverCards } from "./server-cards.ts";
import type { Store } from "./store.ts";

const HOUR = 3_600_000;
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
/** 모두 쉬고 있고, 그들에게 갈 깨우는 글과 그들이 올린 열린 결재가 없다. */
function resting({ store, busy }: SignalPort, members: readonly Member[]): boolean {
  return members.every(m => !busy(m) && !["working", "waiting", "blocked", "error"].includes(m.status) && !store.listPending(m.id).some(d => d.wake) && !store.listOpenDecisionsByMember(m.id).length);
}

/** ② 맡긴 일이 조용한 지 몇 ms 인가. 아니면 null. 팀이 일할 수 있었던 시간만 센다: Mac 이 자던 시간(awakeSince 앞)은 넣지 않는다. */
export function quietFor(port: SignalPort, request: OwnerRequest, awakeSince: number, now: number): number | null {
  if (!QUIET_STAGES.has(request.stage)) return null;
  const { store } = port, members = workersOf(store, request), latest = (sql: string, id: string) => Date.parse(store.db.query<{ at: string | null }, [string]>(sql).get(id)?.at ?? "") || 0;
  const since = Math.max(Date.parse(request.updatedAt), awakeSince, ...members.flatMap(m => [latest("SELECT MAX(at) AS at FROM messages WHERE member_id = ? AND mine = 0", m.id), latest("SELECT MAX(ended_at) AS at FROM execution_journal WHERE member_id = ?", m.id)]));
  if (now - since < QUIET_MS || !resting(port, members)) return null;
  // 멈췄다는 알림이 이미 나갔으면 같은 말을 하지 않는다.
  const alerted = store.db.query(`SELECT 1 FROM owner_digest_items i JOIN owner_digests d ON d.id = i.digest_id WHERE d.project_id = ? AND i.kind = 'member_alert' AND i.created_at >= ?
    AND (i.request_id = ? OR i.ref_id IN (SELECT value FROM json_each(?))) LIMIT 1`).get(request.projectId, new Date(now - QUIET_MS).toISOString(), request.id, JSON.stringify(members.map(m => m.id)));
  return alerted ? null : now - since;
}

/** ③ 다 만들었는데 아직 반영하지 않았다. 반영은 그 팀장의 요청을 모두 함께 하므로, 이 요청 하나만 든 작업본일 때만 말한다. */
export function unmerged(port: SignalPort, request: OwnerRequest, now: number): boolean {
  const { store } = port;
  if (!reportedUnmerged(store, request)) return false;
  const reported = Math.max(...request.links.map(link => Date.parse(link.reportedAt ?? "") || 0));
  if (now - reported < UNMERGED_MS || !resting(port, workersOf(store, request))) return false;
  const waiting = unmergedWorktrees(store, request), carded = new Set(serverCards(store).list("merge", request.projectId).filter(card => card.state === "asked" || card.state === "running").map(card => card.target.worktreeId));
  return waiting.every(wt => !carded.has(wt.id) && linkedRequests(store, wt).every(other => other.id === request.id));
}
