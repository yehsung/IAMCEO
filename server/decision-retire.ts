// 0.4.0: 답이 끝난 결재를 대표가 앱에서 '더는 따르지 않음'으로 두고, 다시 따르게 한다(decisions.retired_at).
// - 기록은 지우지 않는다. 답과 근거가 그대로 남고, 이미 끝난 일과 코드도 그대로다. 코드 되돌리기(checkpoints.ts)와는 상관없다.
// - 결정 기록(project_rules)은 앱의 빼기(removeOwnerRule)가 같은 일을 한다. 이 파일은 결재만 다루고, 그 답과 이어진 기록이 남아 있으면 알리기만 한다: 한 말로 여럿을 정했을 수 있다.
// - 근거로도 쓰지 않는다(flows/member.ts findQuoteSource·closeAsk).
// - 비서가 옛 답을 지금 것처럼 말하지 않게 recall 이 표시한다(endedMark). 앞서 받은 이들에게는 깨우지 않고 알린다.
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다.
import type { Decision, DecisionRetireResult } from "../shared/types.ts";
import type { MessageSource } from "../shared/v040.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { textRef } from "../shared/server-text.ts";
import { hasColumn } from "./db-v34.ts";
import { parseItems } from "./decision-items.ts";
import { formatSystem, normalizeQuote, normalizeSpace, quotedInline, quoteMatches } from "./delivery-text.ts";
import { memoryOn } from "./owner-memory-read.ts";
import { v040On } from "./project-flow.ts";
import { noteNow, type NoteRow } from "./project-notes.ts";
import { REQUEST_CLOSED_BY, sameText } from "./project-rules.ts";
import { around } from "./recall-match.ts";
import { hideSecrets } from "./said-secrets.ts";
import { ApiError, type Store } from "./store.ts";

type Db = Pick<Store, "db" | "getSettings">;
const known = new WeakSet<Store["db"]>();
const hasRetired = (db: Store["db"]): boolean => known.has(db) || hasColumn(db, "decisions", "retired_at") && !!known.add(db);

/** 답이 남아 있어 따를 것이 있는 결재인가. 사용 한도와 도구 승인, 답하면 서버가 바로 실행하는 카드는 한 번 하고 끝난 일이라 뺀다. */
const holds = (d: Decision): boolean => !d.kind && !d.change && (d.status === "answered" || d.status === "delivered" || d.status === "closed" && d.closeKind === "decided");

/** 이 답이나 그 근거인 대표 말로 남겨 지금도 따르는 결정 기록. */
function rulesFrom(store: Store, d: Decision): { id: string; text: string }[] {
  const sources = [d.id, d.answerSourceMessageId, ...(d.items ?? []).map(item => item.answer?.sourceMessageId)].filter(Boolean);
  return store.db.query<{ id: string; text: string }, [string, string]>("SELECT id, text FROM project_rules WHERE project_id = ? AND removed_at IS NULL AND source_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid").all(d.projectId, JSON.stringify(sources));
}

/** 같은 값으로 다시 부르면 아무 일도 하지 않고 지금 카드를 돌려준다. */
export function retireDecision(store: Store, id: string, retired: boolean): DecisionRetireResult {
  return store.transaction(() => {
    const before = store.requireDecision(id), projectId = before.projectId;
    if (!v040On(store.db, "recall") || !store.secretaryModeOn(projectId)) throw new ApiError(409, ERROR_CODES.decision_retire_off.ko, "decision_retire_off");
    if (!holds(before)) throw new ApiError(409, ERROR_CODES.decision_retire_unanswered.ko, "decision_retire_unanswered");
    const kept = retired ? rulesFrom(store, before) : [], result = (decision: Decision): DecisionRetireResult => kept.length ? { ...decision, keptRules: kept } : decision;
    if (!!before.retiredAt === retired) return result(before);
    store.db.query("UPDATE decisions SET retired_at = ? WHERE id = ?").run(retired ? new Date().toISOString() : null, id);
    const decision = store.touchDecision(id), title = normalizeSpace(decision.title), secretary = store.getSecretary(projectId), asker = decision.memberId ? store.getMember(decision.memberId) : null;
    const text = formatSystem(retired
      ? `대표가 앱에서 결재 #${id} '${title}'의 답을 더는 따르지 않기로 했습니다. 기록은 남습니다. 이미 끝난 일과 코드는 되돌리지 않습니다. 앞으로 그 답을 근거로 일하거나 지금 정해진 것처럼 말하지 말고, 그 일이 다시 나오면 새로 정합니다.${kept.length ? ` 다만 이 답과 이어진 결정 기록 ${kept.map(rule => `#${rule.id} "${quotedInline(rule.text)}"`).join(", ")} 는 대표가 아직 끝내지 않았으니 그대로 따릅니다.` : ""} 이 알림에 따로 답하지 않습니다.`
      : `대표가 앱에서 결재 #${id} '${title}'의 답을 다시 따르기로 했습니다. 지금 정해진 것은 그 답입니다. 이 알림에 따로 답하지 않습니다.`);
    // 물은 팀장이 잠들었으면 다음에 깰 때 함께 받는다(깨우지 않는 글은 깨우지 않는다). 같은 대화로 깨므로 옛 답을 기억하고 있다.
    const to = [secretary, store.getConductor(projectId), asker].filter(member => !!member);
    for (const memberId of new Set(to.map(member => member.id))) store.enqueue({ projectId, memberId, kind: "system", text, wake: false, refType: "decision", refId: id });
    store.createMessage({ projectId, who: "시스템", kind: "시스템", text: kept.length ? textRef("chat.decision_retired_kept", { title, count: String(kept.length) }) : textRef(retired ? "chat.decision_retired" : "chat.decision_unretired", { title }), ...(secretary ? { about: secretary.id } : {}) });
    return result(decision);
  });
}
/** 다시 열렸거나 답이 바뀌었다: 앞 답에 한 말이다. 부르는 쪽의 거래 안에서. */
export function clearRetired(db: Store["db"], id: string): void {
  if (hasRetired(db)) db.query("UPDATE decisions SET retired_at = NULL WHERE id = ? AND retired_at IS NOT NULL").run(id);
}

/**
 * 이 기록의 말로 정한 것 가운데 이제 지금 것이 아닌 것과, 이 말로 적었다가 뒤에 고친 알아 둘 것. 옛말만 찾아 읽은 비서가 지금 정해진 것처럼 말하지 않게 한다. 결정 기록 자신은 제 표시(ruleLabel)가 있다.
 * 한 글에 여러 말이 있을 수 있어 무엇이 끝났는지 적는다. 묶인 요청이 끝나 내려간 한 번짜리 결정은 바뀐 것이 아니다.
 */
export function endedMark(store: Db, projectId: string, source: Pick<MessageSource, "kind" | "id">): string {
  if (source.kind !== "message" && source.kind !== "decision") return "";
  const live = store.db.query<{ text: string }, [string]>("SELECT text FROM project_rules WHERE project_id = ? AND removed_at IS NULL").all(projectId);
  // 같은 결정을 다시 남겼으면 지금 것이다.
  const rules = store.db.query<{ text: string; superseded_by: string | null }, [string, string, string]>(`SELECT text, superseded_by FROM project_rules
    WHERE project_id = ? AND source_id = ? AND removed_at IS NOT NULL AND (superseded_by IS NOT NULL OR removed_by IS NOT ?) ORDER BY removed_at DESC`).all(projectId, source.id, REQUEST_CLOSED_BY)
    .filter(rule => !live.some(now => sameText(now.text, rule.text))).slice(0, 2);
  const name = (text: string) => `'${around(hideSecrets(text), [], 40).replace(/'/g, "")}'`;
  const spoken = source.kind === "message", cards = spoken ? retiredFrom(store, projectId, source.id) : [], notes = spoken ? changedNotes(store, projectId, source.id) : [];
  const ended = [...rules.map(rule => `${name(rule.text)}: ${rule.superseded_by ? "뒤에 바뀜" : "지금은 따르지 않음"}`), ...cards.map(title => `결재 ${name(title)}: 지금은 따르지 않음`)];
  return `${ended.length ? ` (이 말로 정한 것 가운데 ${ended.join(", ")})` : ""}${notes.length ? ` (이 말로 적은 알아 둘 것은 뒤에 고침. 지금은 ${notes.map(name).join(", ")})` : ""}`;
}
/** 이 대표 글이 근거인데 이제 따르지 않는 결재들의 제목. 목록 결재는 항목 하나의 근거여도, 대표 말로 정해져 닫힌 결재는 닫을 때 인용한 말이 이 글에 있으면 든다. */
function retiredFrom(store: Db, projectId: string, messageId: string): string[] {
  if (!hasRetired(store.db)) return [];
  const rows = store.db.query<{ title: string; answer_source_message_id: string | null; items_json: string | null; close_kind: string | null; close_quote: string | null }, [string]>("SELECT title, answer_source_message_id, items_json, close_kind, close_quote FROM decisions WHERE project_id = ? AND retired_at IS NOT NULL ORDER BY retired_at DESC").all(projectId);
  if (!rows.length) return [];
  const body = store.db.query<{ body: string }, [string]>("SELECT body FROM messages WHERE id = ? AND mine = 1").get(messageId)?.body ?? "";
  return rows.filter(row => row.answer_source_message_id === messageId || !!row.items_json?.includes(messageId) && !!parseItems(row.items_json)?.items.some(item => item.answer?.sourceMessageId === messageId)
    || row.close_kind === "decided" && !!row.close_quote && quoteMatches(body, normalizeQuote(row.close_quote))).slice(0, 2).map(row => row.title);
}
/** 이 대표 글로 적은 알아 둘 것 가운데 뒤에 고치거나 새로 적은 것의 지금 글. */
function changedNotes(store: Db, projectId: string, messageId: string): string[] {
  if (!v040On(store.db, "projectMemory") || !memoryOn(store)) return [];
  return store.db.query<NoteRow, [string, string]>("SELECT * FROM project_notes WHERE project_id = ? AND source_message_id = ? AND (state = 'replaced' OR state = 'active' AND edited_by_owner = 1) ORDER BY updated_at DESC LIMIT 2").all(projectId, messageId)
    .flatMap(row => noteNow(store, row)?.text ?? []);
}
