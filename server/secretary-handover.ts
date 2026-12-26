// 0.5.0: 이 비서의 대화에 이어받기를 실어야 하는가(찾기 recall 을 켠 판). 싣는 글은 server/secretary-carry-text.ts 가 만든다.
// - 어디까지 아는지는 적지 않는다. 새로 열거나 되돌아온 대화, 압축된 대화에는 늘 전부 싣고, 그 글이 대화에 남은 것을 확인하면 그친다.
//   떠난 때만 적고 그 뒤의 것만 싣던 처음 안은, 되돌아온 첫 턴이 끊긴 채 또 떠나면 다른 AI 가 한 답을 빠뜨렸다. 틀려도 한 번 더 실릴 뿐인 쪽을 골랐다.
// - 표시는 문맥 상태의 baseline.secretaryHandover 다. 세대가 바뀌면 지워지므로, 같은 대화를 이어 열 때는 새 세대로 옮긴다(handoverTo).
//   칸을 더하기만 해서 옛 서버도 읽는다: sessionId 가 같으면 실은 것, compacted 면 다시 싣는다.
// - 확인은 다음 봉투를 만들 때 한다(서버가 턴 도중에 꺼졌다 켜져도 같다). 턴이 정상으로 끝났거나, 끊겼어도 대화 기록에 그 봉투가 있으면 실은 것이다.
import type { Member } from "../shared/types.ts";
import type { EnvelopeTrace } from "./runner/conversation-log.ts";
import type { Store } from "./store.ts";

interface Mark {
  sessionId?: string | null;
  /** 이어받기를 실은 실행. done 이 false 면 그 글이 대화에 남았는지 아직 확인하지 못했다. */
  run?: string;
  done?: boolean;
  /** 다음 봉투에 다시 싣는다(압축됐거나, 되돌아온 대화다). */
  compacted?: boolean;
  /** 되돌아온 대화가 떠난 때. 확인할 때까지 둔다. */
  since?: string;
  /** 앞 대화를 못 본 채 이미 답했다. */
  late?: boolean;
  /** run 은 압축 때문에 다시 실은 것이다. 그 턴이 또 압축돼도 다시 싣지 않는다(창이 작은 모델에서 되풀이되지 않게). */
  again?: boolean;
}
export interface HandoverNeed { compacted: boolean; since: string | null; late: boolean }
/** 실행기가 대화 기록에서 읽은 것. 읽을 수 없으면 null. */
export type TraceRun = (runId: string) => EnvelopeTrace | null;

const readMark = (store: Store, memberId: string): Mark | null => (store.getContextState(memberId)?.baseline?.secretaryHandover as Mark | undefined) ?? null;
function writeMark(store: Store, memberId: string, mark: Mark | null): void {
  store.transaction(() => {
    const state = store.ensureContextState(memberId), { secretaryHandover: _before, ...baseline } = state.baseline ?? {};
    store.saveContextState({ ...state, baseline: mark ? { ...baseline, secretaryHandover: mark } : baseline });
  });
}
const kept = (mark: Mark): Mark => { const { since: _since, late: _late, compacted: _compacted, ...rest } = mark; return { ...rest, done: true }; };

/** 이 봉투에 이어받기를 실어야 하는가. 앞서 실은 것이 대화에 남은 것을 확인하면 그렇게 적는다. */
export function handoverNeed(store: Store, member: Pick<Member, "id" | "sessionId">, trace: TraceRun): HandoverNeed | null {
  let mark = readMark(store, member.id);
  if (!mark || !!mark.sessionId && !!member.sessionId && mark.sessionId !== member.sessionId) return { compacted: false, since: null, late: !!mark?.late };
  const pending = mark.done === false && !!mark.run;
  // 아직 도는 실행이면 이미 이 대화에 들어간 것으로 본다.
  const open = pending && ["received", "starting", "running"].includes(store.getExecutionJournal(mark.run!)?.phase ?? "");
  const settled = !pending || open || store.getExecutionJournal(mark.run!)?.result === "success" || trace(mark.run!)?.kept === true;
  if (pending && settled && !open) { mark = { ...kept(mark), ...(mark.compacted ? { compacted: true } : {}) }; writeMark(store, member.id, mark); }
  if (!mark.sessionId && member.sessionId) { mark = { ...mark, sessionId: member.sessionId }; writeMark(store, member.id, mark); }
  if (mark.since || mark.late || !settled) return { compacted: !!mark.compacted || !!mark.again, since: mark.since ?? null, late: !!mark.late };
  const last = store.lastWrittenExecution(member.id, store.memberRevisions(member.id).sessionGeneration);
  const squeezed = !!last && !(mark.again && mark.run === last.runId) && trace(last.runId)?.compacted === true;
  return mark.compacted || squeezed ? { compacted: true, since: null, late: false } : null;
}

/** 이어받기를 실은 봉투를 넣기 직전에 적는다. 넣지 못했거나 끊겼으면 다음 봉투에서 다시 싣는다. */
export function handoverSent(store: Store, member: Pick<Member, "id" | "sessionId">, runId: string, need: HandoverNeed): void {
  writeMark(store, member.id, { sessionId: member.sessionId ?? null, run: runId, done: false, ...(need.since ? { since: need.since } : {}), ...(need.late ? { late: true } : {}), ...(need.compacted ? { again: true } : {}) });
}
/** 압축이 끝났다. 아직 싣지 않은 대화면 그대로 둔다(어차피 싣는다). */
export function handoverSqueezed(store: Store, memberId: string): void {
  const mark = readMark(store, memberId);
  if (mark) writeMark(store, memberId, { ...mark, compacted: true });
}

/**
 * 세대를 바꾸기 전에 부르고, 바꾼 뒤 돌려받은 일을 한다(같은 거래 안에서).
 * same: 같은 대화를 이어 연다(모델·계정·CLI 판만 바꿈): 표시를 새 세대로 옮긴다. returning: 전에 쓰던 대화로 되돌아온다: 떠난 때를 적고 다시 싣게 한다.
 */
export function handoverTo(store: Store, member: Pick<Member, "id" | "sessionId">, to: { same: boolean } | { returning: string }): () => void {
  const mark = readMark(store, member.id);
  if ("returning" in to) return () => writeMark(store, member.id, { sessionId: to.returning, compacted: true, since: leftAt(store, member.id, to.returning) ?? new Date().toISOString() });
  return () => { if (to.same && mark) writeMark(store, member.id, mark); };
}
/** 그 대화가 마지막으로 온전히 끝낸 턴의 때. 이어받기가 끊긴 채 또 떠난 적이 있어도 그 앞을 가리킨다. 세션 id 를 모르고 끝난 턴뿐이면 자리를 비운 때다. */
function leftAt(store: Store, memberId: string, sessionId: string): string | null {
  return store.db.query<{ at: string | null }, [string, string]>("SELECT MAX(ended_at) AS at FROM execution_journal WHERE member_id = ? AND result = 'success' AND json_extract(terminal_identity_json, '$.sessionId') = ?").get(memberId, sessionId)?.at
    ?? store.db.query<{ at: string | null }, [string, string]>("SELECT MAX(archived_at) AS at FROM member_session_history WHERE member_id = ? AND session_id = ?").get(memberId, sessionId)?.at ?? null;
}

/**
 * 이어 연 줄 알았던 대화가 새 대화였다(Antigravity CLI 는 오류 없이 새 대화를 연다). 이어받기가 이미 그 새 대화에 들어갔으면 세션 id 만 고치고 false.
 * 들어가지 않았으면 다시 싣게 하고 true: 부른 쪽이 그 턴을 다시 묶거나(아직 답 전), late(이미 답함)로 남긴다.
 */
export function handoverMissed(store: Store, member: Pick<Member, "id" | "sessionId">, runId: string | null): boolean {
  const mark = readMark(store, member.id);
  if (mark?.run && mark.run === runId && mark.done !== true) { const { since: _since, ...rest } = mark; writeMark(store, member.id, { ...rest, sessionId: member.sessionId ?? null }); return false; }
  writeMark(store, member.id, null);
  return true;
}
/** 앞 대화를 보지 못한 채 이미 답했다: 다음 봉투에 전부 싣고 그 사실을 적는다. */
export function handoverLate(store: Store, member: Pick<Member, "id" | "sessionId">): void {
  writeMark(store, member.id, { sessionId: member.sessionId ?? null, compacted: true, late: true });
}
/** 이 대화에 싣지 않은 것으로 되돌린다(세션을 잃고 새로 열었다, 비서를 다시 켰다). */
export function handoverForget(store: Store, memberId: string): void {
  if (readMark(store, memberId)) writeMark(store, memberId, null);
}
