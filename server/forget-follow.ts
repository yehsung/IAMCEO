// 0.4.0: 대표가 "그 얘기는 잊어 줘"라고 했는데 비서가 "잊을게요"라고 말만 하고 가리지 않는 것을 막는다(실제 Gemini 로 다섯 번에 다섯 번 그랬다).
// 가리지 않으면 새 세션의 이어받기와 찾기에 그 말이 그대로 다시 실린다.
// - 찾은 결과 끝에 아직 가려지지 않았다고 적고, 부를 도구와 칸을 준다(forgetHint).
// - 그래도 말만 하고 턴을 끝냈으면 한 번 다시 시킨다(remindForget). 무엇을 가릴지는 서버가 짐작하지 않는다.
import type { Delivery, Member, Message } from "../shared/types.ts";
import { formatSystem } from "./delivery-text.ts";
import { turnChange } from "./owner-memory.ts";
import { cutsOf } from "./recall-cuts.ts";
import { mayRecall } from "./recall-may.ts";
import { isOwnerChat, turnDeliveries } from "./secretary-conversation.ts";
import type { Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

/**
 * 대화에서 한 말을 잊으라는 부탁. '지워 줘'는 화면이나 파일을 두고 한 말일 수 있어 넣지 않는다. '잊어버렸네', '잊지 마', '잊으시면 안 돼요'도 아니다.
 * '없던 일로'는 맡긴 일을 취소하는 말로도 쓰므로 얘기·말·대화를 가리킬 때만 본다.
 */
const ASKS = /잊어\s*(?:줘|주(?!지)|라|도|달|\p{P}|$)|잊어\s*버(?:려(?=\s*(?:줘|주(?!지)|라(?!\p{L})|도\s*(?:돼|되|괜찮)|요?\s*(?:\p{P}|$)))|리(?:세요|십시오|자(?!마자)|면\s*(?:돼|됩|좋)))|잊으(?:세요|십시오|시고|(?:시)?면\s*(?:돼|됩|좋))|잊자(?!마자)|(?:얘기|얘긴|이야기|대화|(?:^|\s)말)\S*\s*(?:\S+\s+)?없던\s*(?:걸로|일로|것으로)|없던\s*(?:얘기|말)로|못\s*들은\s*(?:걸로|것으로|셈)|\bforget (?:about|that|it|what|the|my)\b/iu;
/** 잊지 말라거나, 잊었느냐고 묻거나, 자주 잊는다는 말. */
const KEEPS = /(?:자꾸|자주|맨날|매번|깜빡|깜박)[^.!?\n]*잊어|\b(?:not|never|(?:do|did|does|wo|must|should)n['’]?t(?: \w+){0,3}|(?:did|do|does|how could) (?:you|i|we|they)) (?:ever )?forget\b/iu;
export const asksToForget = (text: string): boolean => ASKS.test(text) && !KEEPS.test(text);
/** 잊었다거나 앞으로 쓰지 않겠다는 말. 무엇을 잊을지 되물은 글이나 잊지 않겠다는 글은 아니다. */
const PROMISES = /잊(?:을게|겠|었|도록)|잊어\s*버(?:릴게|리겠)|(?:참고|언급|말)하지\s*않|(?:꺼내|쓰|다루)지\s*않|\b(?:won['’]?t (?:bring|mention|use)|forgotten|forget)\b/i;
export const promisesToForget = (text: string): boolean => PROMISES.test(text.replace(/\b(?:won['’]?t|not|never)(?: \w+){0,3} forget\b/gi, ""));

/** 잊어 달라는 말을 이 턴에 다른 것으로 들어주었는가: 규칙을 뺐거나, 일을 취소하거나 새로 맡겼거나, 예약을 지웠다. */
const didOtherwise = (store: Store, projectId: string, since: string): boolean => !!store.db.query(`SELECT 1 FROM project_rules WHERE project_id = ?1 AND removed_at >= ?2
  UNION ALL SELECT 1 FROM owner_requests WHERE project_id = ?1 AND (created_at >= ?2 OR stage = 'dropped' AND closed_at >= ?2)
  UNION ALL SELECT 1 FROM schedules WHERE project_id = ?1 AND state = 'removed' AND updated_at >= ?3 LIMIT 1`).get(projectId, since, Date.parse(since));

/** 이 봉투의 대표 글 가운데 잊으라고 했는데 아직 가리지 않은 것. */
function open(store: Store, deliveries: readonly Delivery[]): Message[] {
  return deliveries.filter(isOwnerChat).flatMap(d => store.getMessage(d.refId!) ?? []).filter(m => asksToForget(m.body) && !cutsOf(store, m.id));
}
/** 찾은 결과의 끝에 붙일 줄. 이 턴의 대표 글이 잊으라는 말이 아니면 null. */
export function forgetHint(store: Store, member: Pick<Member, "id">): string | null {
  const asked = open(store, turnDeliveries(store, member.id)).at(-1);
  return asked ? `대표 글이 여기서 한 말을 잊으라는 뜻이면, 찾기만 해서는 가려지지 않는다. 맡긴 일·규칙·예약을 취소하라는 뜻이면 forget 을 쓰지 않고 그 도구로 취소한다. 잊으라는 뜻이면 답하기 전에 \`remember\`를 action forget 으로 부른다: records 에 그 얘기인 줄의 k…, source_message_id 에 ${asked.id}, user_quote 에 잊으라고 한 말. 그 도구의 say 대로만 답하고 잊을 말을 되풀이하지 않는다` : null;
}
/** 턴이 끝날 때 한 번 본다. 잊겠다고 말했는데 가린 것도 지운 기억도 없으면 비서에게 다시 시킨다. */
export function remindForget(store: Store, member: Member, deliveries: readonly Delivery[], since: string | null): void {
  if (!since || !mayRecall(store, member)) return;
  const asked = open(store, deliveries).at(-1);
  if (!asked || turnChange(store, member.projectId, since) || didOtherwise(store, member.projectId, since)) return;
  const said = store.db.query<{ text: string }, [string, string, string]>(`SELECT title || ' ' || body AS text FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} AND at >= ?`).all(member.projectId, member.id, since);
  if (!said.some(({ text }) => promisesToForget(text))) return;
  store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", wake: true, text: formatSystem(`대표에게 잊겠다고 말했지만 아직 가려지지 않았습니다(대표 글 #${asked.id}). recall 로 그 얘기를 찾아 remember 의 forget 에 records, source_message_id ${asked.id}, user_quote 를 주세요. 이미 답했으니 대표에게 다시 말하지 않고 '네'로 끝냅니다. 어느 말인지 알 수 없을 때만 대표에게 묻습니다.`) });
}
