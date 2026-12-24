// 예약 시험이 함께 쓰는 도움 함수: 예약 한 줄 적기, 그 예약으로 들어온 글 만들기, 상태 바꾸기, 받은 글 읽기. 시험 글은 지어낸 것이다.
import { schedules, type NewSchedule } from "../../server/schedules.ts";
import type { Store } from "../../server/store.ts";
import type { Message, Schedule, ScheduleWhen } from "../../shared/types.ts";

export interface World { store: Store; project: { id: string } }
export const ONCE = (daysAhead = 1): ScheduleWhen => ({ repeat: "once", date: new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10), time: "09:00" });
export const DAILY: ScheduleWhen = { repeat: "daily", time: "09:00" };

export function reserve(t: World, sources: Message[], quote: string, extra: Partial<NewSchedule> = {}): Schedule {
  return schedules(t.store).insert({ projectId: t.project.id, title: "예약한 일", quote, sourceIds: sources.map(m => m.id), when: ONCE(), timeZone: "UTC", createKey: `k${Math.random()}`, createdBy: "m_test", ...extra });
}
/** 그 예약으로 들어온 글 하나(실행하는 틱을 거치지 않고 줄만 적는다). */
export function enter(t: World, schedule: Schedule, at = Date.now()): Message {
  const message = t.store.createMessage({ projectId: schedule.projectId, mine: true, who: "나", kind: "나", title: "", body: schedule.quote });
  t.store.db.query("INSERT INTO schedule_runs (id, schedule_id, project_id, due_at, repeat, outcome, message_id, created_at) VALUES (?,?,?,?,?,'sent',?,?)")
    .run(`sr_${message.id}`, schedule.id, schedule.projectId, at, schedule.repeat, message.id, at);
  if (schedule.repeat === "once") setState(t, schedule, "done");
  return message;
}
export function setState(t: World, schedule: Schedule, state: "active" | "paused" | "missed" | "done" | "removed"): void {
  t.store.db.query("UPDATE schedules SET state = ?, next_at = CASE WHEN ? = 'active' THEN next_at END WHERE id = ?").run(state, state, schedule.id);
}
/** 그 팀원에게 간 글들(넣은 차례). */
export const textsOf = (t: World, memberId: string, kind?: string): string[] =>
  (t.store.db.query("SELECT kind, text FROM deliveries WHERE member_id = ? ORDER BY rowid").all(memberId) as { kind: string; text: string }[]).filter(d => !kind || d.kind === kind).map(d => d.text);
/** 거절되면 그 코드. */
export async function codeOf(run: () => unknown): Promise<string | null> {
  try { await run(); return null; } catch (e) { return (e as { code?: string }).code ?? (e as Error).message; }
}
