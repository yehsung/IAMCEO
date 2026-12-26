// 0.4.0: 비서가 "기억해 둘게요"라고 하고 적지 않은 턴을 센다. 대표는 적힌 줄 안다. 지금은 세기만 하고, 자주 나오면 다음 봉투에 바로잡으라는 줄을 싣는다.
import type { Member } from "../shared/types.ts";
import { mayRemember } from "./owner-memory-read.ts";
import { turnChange } from "./owner-memory.ts";
import type { Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

/** 적겠다거나 적었다는 말. '기억해 둘까요?', '이미 기억하고 있어요', '기억해 두지 않을게요'는 아니다. */
const PROMISE = /기억해\s*(?:둘게|두겠|뒀어|두었|둡니다|놓을게|놓겠|놨어|놓았)|기억(?:할게|하겠|했어요|했습니다)|(?:적어|메모해)\s*(?:둘게|두겠|뒀어|두었|놓을게)|\bI(?:'|’)?ll remember\b|\bI(?: will|(?:'|’)?ve) (?:remember|noted)/i;
export const promisesToRemember = (text: string): boolean => PROMISE.test(text);

/** 서버가 켜진 뒤 프로젝트마다 센 수. */
const counted = new WeakMap<object, Map<string, number>>();
export const emptyPromises = (store: Pick<Store, "db">, projectId: string): number => counted.get(store.db)?.get(projectId) ?? 0;

/** 턴이 끝날 때 한 번 본다. 글의 내용은 기록에 남기지 않는다. */
export function countEmptyPromise(store: Store, member: Member, since: string | null): void {
  if (!since || !mayRemember(store, member) || turnChange(store, member.projectId, since)) return;
  const said = store.db.query<{ text: string }, [string, string, string]>(`SELECT title || ' ' || body AS text FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} AND at >= ?`).all(member.projectId, member.id, since);
  if (!said.some(({ text }) => promisesToRemember(text))) return;
  const counts = counted.get(store.db) ?? new Map<string, number>();
  counted.set(store.db, counts.set(member.projectId, (counts.get(member.projectId) ?? 0) + 1));
  console.warn(`[remember] ${member.id}: 기억하겠다고 말하고 적지 않은 턴 ${counts.get(member.projectId)}번째`);
}
