// 0.4.0: 대표에 대한 기억을 읽어 세션에 싣는 쪽. 적고 고치고 지우는 일은 owner-memory.ts, 싣는 글은 owner-memory-text.ts.
// project-rules.ts(다음 봉투의 알림)와 schedule-tool.ts(다시 열지 견주는 값)가 부르므로 그 둘을 부르지 않는다.
import { createHash } from "node:crypto";
import type { Member } from "../shared/types.ts";
import { dayText } from "./delivery-text.ts";
import { dateOf, notEnded, today } from "./memory-until.ts";
import { talksAsSecretary } from "./hq-secretary.ts";
import { V040_READY } from "./project-flow.ts";
import type { Store } from "./store.ts";

/** 이 직원이 remember 도구와 그 지침을 받는가. 설정에서 꺼도 도구는 남는다(켜고 끌 때마다 비서를 다시 열지 않게). */
export function mayRemember(store: Store, member: Pick<Member, "kind" | "projectId">): boolean {
  return V040_READY.ownerMemory && talksAsSecretary(store, member) && (member.kind !== "secretary" || store.secretaryModeOn(member.projectId));
}
/** 잠들었거나 비서 모드를 꺼 둔 비서까지: 다음에 같은 대화로 깨면 기억을 받을 직원인가. */
export const rememberLater = (store: Store, member: Pick<Member, "kind" | "projectId">): boolean => V040_READY.ownerMemory && member.kind === "secretary" || mayRemember(store, member);
export const memoryOn = (store: Pick<Store, "getSettings">): boolean => store.getSettings().ownerMemory !== false;

/** 마지막 봉투를 보낸 뒤로 날이 바뀌어 끝난 기억이 있는가. 한 번도 보내지 않은 세션은 지침이 갓 만들어져 끝난 것이 없다. */
export function memoryEndedSince(store: Store, member: Pick<Member, "id">): boolean {
  if (!notEnded(store.db)) return false;
  const ended = store.db.query<{ until: string | null }, [string]>("SELECT MAX(until_date) AS until FROM owner_memories WHERE state = 'active' AND until_date < ?").get(today())?.until;
  if (!ended) return false;
  const last = store.lastWrittenExecution(member.id, store.memberRevisions(member.id).sessionGeneration);
  return !!last && dateOf(last.createdAt) <= ended;
}

/** 이 세션에 실을 기억(만든 차례). 끝나는 날이 있으면 함께 적는다. 받지 않는 세션이거나 기억을 껐으면 null. */
export function memoriesFor(store: Store, member: Pick<Member, "kind" | "projectId">): string[] | null {
  if (!mayRemember(store, member) || !memoryOn(store)) return null;
  return store.db.query<{ text: string; until_date?: string | null }, []>(`SELECT * FROM owner_memories WHERE state = 'active'${notEnded(store.db)} ORDER BY created_at, rowid`).all().map(row => row.until_date ? `${row.text} (${dayText(`${row.until_date}T12:00:00`)}까지)` : row.text);
}
/** 지침에 실은 기억의 지문(AppliedConfig.ownerMemory). 압축 뒤 지금 것과 다르면 다시 알리는 데만 쓴다. */
export function memoriesHash(store: Store, member: Pick<Member, "kind" | "projectId">): string | null {
  const items = memoriesFor(store, member);
  return items && createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 16);
}
