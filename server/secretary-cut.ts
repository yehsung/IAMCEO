// 0.5.0: 끊긴 비서 턴의 말을 잃지도, 두 번 답하지도 않게 잇는다(찾기 recall 을 켠 판). AI 를 바꿀 때, 모델만 바꿀 때, 한도가 풀려 이어 갈 때, 세션을 잃었을 때가 이 판정 하나를 쓴다.
// - 판정은 끊긴 봉투 하나에 한 번이다. 글마다 하지 않는다: 한 봉투에 대표 글이 여럿이면 답은 마지막 글에만 이어져, 앞 글이 '답 없음'으로 보여 또 답한다.
// - 근거는 모두 DB 다(실행 기록, 대화, 도구 영수증). 서버가 도중에 꺼져도 같다. 부르는 쪽이 중단 통지 칸(claimExecutionNotice)을 잡은 그 거래 안에서 부른다.
// - 답도 한 일도 없으면 같은 글을 다시 넣는다. 한 일만 있으면 그것을 적어 답만 하게 한다. 이미 답했으면 남은 일이 있을 때만 잇게 한다. 못 전한 소식은 소식만 다시 넣는다.
import type { Delivery, Member } from "../shared/types.ts";
import { CUT_RESUME_HEAD, isResumeText } from "./api-outage.ts";
import { bracketed, formatDigest } from "./delivery-text.ts";
import { openers } from "./openers.ts";
import { secretFree } from "./recall-search.ts";
import { clipLine, secretaryBook, toTell } from "./secretary-book.ts";
import { isOwnerChat, newsItems, newsUntold, SECRETARY_ANSWER_SQL } from "./secretary-conversation.ts";
import { isPrepTurn, SECRETARY_ACT_TOOLS } from "./secretary-turns.ts";
import type { ExecutionJournal, Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

/** 이어가기 글을 거슬러 원래 봉투를 찾는 끝. */
const CHAIN_MAX = 20;
/** 한 대표 글을 이만큼 넣고도 답이 없으면 그만 넣는다(그 글을 받으면 꺼지는 세션이 끝없이 되풀이되지 않게). 한도로 멈춘 턴에는 세지 않는다. */
const SENT_MAX = 4;

export interface CutOutcome {
  /** none 이을 것이 없음 · again 대표 글을 다시 넣음 · answered 이미 답한 턴 · news 소식만 다시 넣음 · stopped 여러 번 넣고도 답이 없어 그만둠. */
  kind: "none" | "again" | "answered" | "news" | "stopped";
  /** 새로 넣은 깨우는 첫 전달. 기다리는 대표 글에 얹었으면 null. */
  first: string | null;
}

const row = (store: Store, sql: string, ...params: (string | number)[]) => store.db.query(sql).get(...params) as Record<string, unknown> | null;
const before = (store: Store, run: ExecutionJournal): ExecutionJournal | null => {
  const found = row(store, "SELECT run_id FROM execution_journal WHERE member_id = ? AND rowid < (SELECT rowid FROM execution_journal WHERE run_id = ?) ORDER BY rowid DESC LIMIT 1", run.memberId, run.runId);
  return found && store.getExecutionJournal(found.run_id as string);
};

/** 이 턴이 남긴 일. 도구 영수증에서 읽는다: 요청, 덧붙임, 취소, 결재 답, 예약, 기억이 모두 있다. 대표에게 한 말(post)은 답으로 따로 센다. */
function deedsOf(store: Store, memberId: string, from: string, to: string): string[] {
  const calls = store.db.query<{ id: string; tool: string; args: string }, [string, string, string]>("SELECT operation_id AS id, tool_name AS tool, request_json AS args FROM agent_operation_receipts WHERE member_id = ? AND created_at >= ? AND created_at <= ? AND operation_id NOT LIKE 'agent-result:%' ORDER BY created_at, rowid").all(memberId, from, to);
  return calls.flatMap(call => {
    const args = JSON.parse(call.args) as Record<string, unknown>;
    if (!SECRETARY_ACT_TOOLS.has(call.tool) || args.action === "list" || call.tool === "post" && !args.decision_id) return [];
    const done = row(store, "SELECT result_json AS result FROM agent_operation_receipts WHERE operation_id = ?", `agent-result:${call.id}`);
    const result = done ? JSON.parse(done.result as string) as { text?: string; isError?: boolean } : null;
    if (result?.isError) return [];
    const asked = Object.entries(args).filter(([, value]) => value !== null && value !== undefined && value !== "").map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(", ");
    return [`- ${call.tool} ${bracketed(clipLine(secretFree(asked), 300))} → ${result ? bracketed(clipLine(secretFree(result.text), 200)) : "결과를 확인하지 못함(되었는지 먼저 본다)"}`];
  });
}

const doneText = (deeds: readonly string[]) => [`${CUT_RESUME_HEAD} 아래 대표 말은 답하기 전에 턴이 끊겨 다시 온 것이다. 이 말로 이미 한 일:`, ...deeds, "이 일은 다시 하지 않는다. 아직 하지 않은 것이 있으면 그것만 하고, 대표에게 답한다."].join("\n");
/** 까닭 모를 오류로 끊겨 같은 대화에 같은 말을 다시 넣을 때(secretary-turns.ts onSecretaryTurnError) 그 앞에 붙일 글. 한 일이 없으면 null. */
export function cutDeedsText(store: Store, memberId: string, from: string): string | null {
  const deeds = deedsOf(store, memberId, from, new Date().toISOString());
  return deeds.length ? doneText(deeds) : null;
}

/** 끊긴 실행 하나를 잇는다. endless: 한도처럼 때가 되면 풀리는 까닭이라 넣은 횟수를 세지 않는다. */
export function settleCutRun(store: Store, secretary: Pick<Member, "id" | "projectId">, run: ExecutionJournal, options: { endless?: boolean } = {}): CutOutcome {
  const { id: memberId, projectId } = secretary;
  let origin = run, carried: Delivery[] = [];
  for (let i = 0; i <= CHAIN_MAX; i++) {
    carried = origin.deliveryIds.flatMap(id => store.getDelivery(id) ?? []);
    const wakes = carried.filter(d => d.wake);
    // 이어가기 글로 연 턴이 또 끊겼으면 그 글이 잇던 원래 봉투를 본다.
    if (wakes.length && !wakes.every(d => d.kind === "system" && isResumeText(d.text))) break;
    const previous = before(store, origin);
    if (!previous) break;
    origin = previous;
  }
  const seen = new Set<string>(), pending = store.listPending(memberId), waiting = new Set(pending.filter(isOwnerChat).map(d => d.refId!));
  const owners = carried.filter(isOwnerChat).filter(d => !seen.has(d.refId!) && !!seen.add(d.refId!) && !!store.getMessage(d.refId!));
  const others = carried.filter(d => d.wake && d.kind !== "news" && !isOwnerChat(d) && !isPrepTurn(d) && !(d.kind === "system" && isResumeText(d.text)));
  const news = carried.filter(d => d.kind === "news" && d.wake && !openers(store).isBriefing(d.id) && newsUntold(store, secretary, [d], origin.createdAt));
  const copy = (d: Delivery) => store.enqueue({ projectId, memberId, kind: d.kind, wake: true, text: d.text, refType: d.refType ?? null, refId: d.refId ?? null });
  const again = news.map(d => { const made = copy(d); secretaryBook(store).moveDelivery(d.id, made.id); return made; });
  // 그사이 서버가 알림으로 보낸 소식은 비서를 깨우지 않고, 대표가 물으면 답할 수 있게 다음 봉투에 얹는다.
  for (const d of carried) {
    if (d.kind !== "news" || !d.wake || news.includes(d) || openers(store).isBriefing(d.id)) continue;
    const items = newsItems(store, d.id);
    if (!items.some(item => item.alertedAt) || items.some(toTell)) continue;
    secretaryBook(store).moveDelivery(d.id, store.enqueue({ projectId, memberId, kind: "news", wake: false, text: formatDigest(items) }).id);
  }
  if (!owners.length && !others.length) return { kind: again.length ? "news" : "none", first: again[0]?.id ?? null };

  const ids = owners.map(d => d.refId!);
  // 소식이 함께 실린 봉투에서는 제목 단 알림이 소식을 전한 글일 수 있다. 소식이 없었으면 대표 글에 이어진 글은 모두 답이다.
  const isAnswer = ids.length && !carried.some(d => d.kind === "news") ? NOT_AI_NOTICE : `(${SECRETARY_ANSWER_SQL} OR decision_id IS NOT NULL AND COALESCE(choices_json, '[]') NOT IN ('', '[]'))`;
  // 이 말이 이미 한 번 끊겨 다시 넣은 것이면 앞 턴에서 한 일도 함께 본다.
  const since = ids.length ? store.db.query<{ at: string | null }, string[]>(`SELECT MIN(e.created_at) AS at FROM (SELECT created_at, delivery_ids_json FROM execution_journal WHERE member_id = ? ORDER BY rowid DESC LIMIT ${CHAIN_MAX * 2}) e, json_each(e.delivery_ids_json) j
    JOIN deliveries d ON d.id = j.value WHERE d.kind = 'user_message' AND d.ref_id IN (${ids.map(() => "?").join(", ")})`).get(memberId, ...ids)?.at ?? origin.createdAt : origin.createdAt;
  const answer = store.db.query<{ title: string; body: string }, string[]>(`SELECT title, body FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND channel IS NULL
    AND ${ids.length ? `reply_to IN (${ids.map(() => "?").join(", ")})` : "1"} AND ${isAnswer} ORDER BY at DESC, rowid DESC LIMIT 1`).get(projectId, memberId, since, ...ids);
  const deeds = deedsOf(store, memberId, since, run.endedAt ?? new Date().toISOString());
  const told = (text: string, wake: boolean) => store.enqueue({ projectId, memberId, kind: "system", wake, text });
  if (answer) {
    const said = owners.length ? `대표의 말 ${owners.map(d => bracketed(clipLine(secretFree(store.getMessage(d.refId!)!.body), 200))).join(", ")}에는` : "앞의 글에는";
    const text = [`${CUT_RESUME_HEAD} ${said} 이미 이렇게 답했고, 그 뒤에 턴이 끊겼다: ${bracketed(clipLine(secretFree([answer.title, answer.body].filter(Boolean).join(" ")), 600))}`,
      ...deeds.length ? ["그 턴에서 이미 한 일:", ...deeds] : [], "같은 답이나 같은 일을 되풀이하지 않는다. 남은 일이 있을 때만 잇고, 없으면 '네' 한 마디로 끝낸다."].join("\n");
    // 기다리는 대표 글이 있으면 그 봉투에 얹는다. 새 물음이 '네' 한 마디짜리 턴을 기다리지 않게.
    const note = told(text, !waiting.size);
    return { kind: "answered", first: note.wake ? note.id : again[0]?.id ?? null };
  }
  // 받았는지 모르는 전달은 그것을 넣은 길이 마저 다룬다(다시 넣거나 확인을 구한다).
  const received = !!(origin.inputReceivedAt || origin.startedAt);
  const left = [...owners.filter(d => !waiting.has(d.refId!)), ...others].filter(d => d.status === "delivered" || d.status === "delivering" && received);
  if (!options.endless && owners.some(d => (row(store, "SELECT COUNT(*) AS n FROM deliveries WHERE member_id = ? AND ref_type = 'message' AND ref_id = ? AND kind = 'user_message' AND attempts > 0", memberId, d.refId!)!.n as number) >= SENT_MAX)) return { kind: "stopped", first: again[0]?.id ?? null };
  if (deeds.length && (left.length || waiting.size)) told(doneText(deeds), false);
  const copies = left.map(copy);
  return { kind: copies.length || waiting.size ? "again" : again.length ? "news" : "none", first: copies[0]?.id ?? again[0]?.id ?? null };
}
