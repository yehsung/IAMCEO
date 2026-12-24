// 0.4.0: 답이 끝난 결재를 대표가 앱에서 '더는 따르지 않음'으로 두고, 다시 따르게 한다(decisions.retired_at).
// - 기록은 지우지 않는다. 답과 근거가 그대로 남고, 이미 끝난 일과 코드도 그대로다. 코드 되돌리기(checkpoints.ts)와는 상관없다.
// - 결정 기록(project_rules)은 앱의 빼기(removeOwnerRule)가 같은 일을 한다. 이 파일은 결재만 다룬다.
// - 비서가 옛 답을 지금 것처럼 말하지 않게 recall 이 표시한다(endedMark). 앞서 받은 이들에게는 깨우지 않고 알린다.
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다.
import type { Decision } from "../shared/types.ts";
import type { MessageSource } from "../shared/v040.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { textRef } from "../shared/server-text.ts";
import { hasColumn } from "./db-v34.ts";
import { formatSystem, normalizeSpace } from "./delivery-text.ts";
import { v040On } from "./project-flow.ts";
import { REQUEST_CLOSED_BY } from "./project-rules.ts";
import { around } from "./recall-match.ts";
import { hideSecrets } from "./said-secrets.ts";
import { ApiError, type Store } from "./store.ts";

type Db = Pick<Store, "db">;
const known = new WeakSet<Store["db"]>();
const hasRetired = (db: Store["db"]): boolean => known.has(db) || hasColumn(db, "decisions", "retired_at") && !!known.add(db);

/** 답이 남아 있어 따를 것이 있는 결재인가. 사용 한도와 도구 승인, 답하면 서버가 바로 실행하는 카드는 한 번 하고 끝난 일이라 뺀다. */
const holds = (d: Decision): boolean => !d.kind && !d.change && (d.status === "answered" || d.status === "delivered" || d.status === "closed" && d.closeKind === "decided");

/** 같은 값으로 다시 부르면 아무 일도 하지 않고 지금 카드를 돌려준다. */
export function retireDecision(store: Store, id: string, retired: boolean): Decision {
  return store.transaction(() => {
    const before = store.requireDecision(id), projectId = before.projectId;
    if (!v040On(store.db, "recall") || !store.secretaryModeOn(projectId)) throw new ApiError(409, ERROR_CODES.decision_retire_off.ko, "decision_retire_off");
    if (!holds(before)) throw new ApiError(409, ERROR_CODES.decision_retire_unanswered.ko, "decision_retire_unanswered");
    if (!!before.retiredAt === retired) return before;
    store.db.query("UPDATE decisions SET retired_at = ? WHERE id = ?").run(retired ? new Date().toISOString() : null, id);
    const decision = store.touchDecision(id), title = normalizeSpace(decision.title), secretary = store.getSecretary(projectId), asker = decision.memberId ? store.getMember(decision.memberId) : null;
    const text = formatSystem(retired
      ? `대표가 앱에서 결재 #${id} '${title}'의 답을 더는 따르지 않기로 했습니다. 기록은 남습니다. 이미 끝난 일과 코드는 되돌리지 않습니다. 앞으로 그 답을 근거로 일하거나 지금 정해진 것처럼 말하지 말고, 그 일이 다시 나오면 새로 정합니다. 이 알림에 따로 답하지 않습니다.`
      : `대표가 앱에서 결재 #${id} '${title}'의 답을 다시 따르기로 했습니다. 지금 정해진 것은 그 답입니다. 이 알림에 따로 답하지 않습니다.`);
    // 물은 팀장이 잠들었으면 PM 이 안다. 잠든 이의 줄에 글을 남겨 두지 않는다.
    const to = [secretary, store.getConductor(projectId), asker?.status === "asleep" ? null : asker].filter(member => !!member);
    for (const memberId of new Set(to.map(member => member.id))) store.enqueue({ projectId, memberId, kind: "system", text, wake: false, refType: "decision", refId: id });
    store.createMessage({ projectId, who: "시스템", kind: "시스템", text: textRef(retired ? "chat.decision_retired" : "chat.decision_unretired", { title }), ...(secretary ? { about: secretary.id } : {}) });
    return decision;
  });
}
/** 다시 열렸거나 답이 바뀌었다: 앞 답에 한 말이다. 부르는 쪽의 거래 안에서. */
export function clearRetired(db: Store["db"], id: string): void {
  if (hasRetired(db)) db.query("UPDATE decisions SET retired_at = NULL WHERE id = ? AND retired_at IS NOT NULL").run(id);
}

/**
 * 이 기록의 말로 정한 것 가운데 이제 지금 것이 아닌 것. 옛말만 찾아 읽은 비서가 지금 정해진 것처럼 말하지 않게 한다. 결정 기록 자신은 제 표시(ruleLabel)가 있다.
 * 한 글에 여러 말이 있을 수 있어 무엇이 끝났는지 적는다. 묶인 요청이 끝나 내려간 한 번짜리 결정은 바뀐 것이 아니다.
 */
export function endedMark(store: Db, projectId: string, source: Pick<MessageSource, "kind" | "id">): string {
  if (source.kind !== "message" && source.kind !== "decision") return "";
  const rules = store.db.query<{ text: string; superseded_by: string | null }, [string, string, string]>(`SELECT text, superseded_by FROM project_rules
    WHERE project_id = ? AND source_id = ? AND removed_at IS NOT NULL AND (superseded_by IS NOT NULL OR removed_by IS NOT ?) ORDER BY removed_at DESC LIMIT 2`).all(projectId, source.id, REQUEST_CLOSED_BY);
  const cards = source.kind === "message" && hasRetired(store.db) ? store.db.query<{ title: string }, [string, string]>("SELECT title FROM decisions WHERE project_id = ? AND answer_source_message_id = ? AND retired_at IS NOT NULL ORDER BY retired_at DESC LIMIT 2").all(projectId, source.id) : [];
  const name = (text: string) => `'${around(hideSecrets(text), [], 40).replace(/'/g, "")}'`;
  const ended = [...rules.map(rule => `${name(rule.text)}: ${rule.superseded_by ? "뒤에 바뀜" : "지금은 따르지 않음"}`), ...cards.map(card => `결재 ${name(card.title)}: 지금은 따르지 않음`)];
  return ended.length ? ` (이 말로 정한 것 가운데 ${ended.join(", ")})` : "";
}
