// 0.4.0 예약의 표를 읽고 쓴다(schedules · schedule_runs, server/db-v34.ts). 시각 셈은 schedule-time.ts, 앱 경로는 routes/schedules.ts.
// 때가 되면 실행하는 일은 schedule-runs.ts, 비서의 도구와 근거 확인은 schedule-tool.ts 가 한다. insert 는 근거와 수를 확인한 쪽이 부른다.
//
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다.
import type { Database } from "bun:sqlite";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Member, MessageScheduled, ProjectSchedules, Schedule, SchedulePatchReq, ScheduleRepeat, ScheduleState, ScheduleWaiting, ScheduleWhen } from "../shared/types.ts";
import { newId } from "./db.ts";
import { findQuote } from "./checks/pieces.ts";
import { bracketed, formatSystem, normalizeSpace } from "./delivery-text.ts";
import { scheduledRun } from "./schedule-consent.ts";
import { addDays, isDate, isTime, isTimeZone, localAt, momentText, nextAfter, tooFar, zonedToUtc, type ScheduleRule } from "./schedule-time.ts";
import type { Store } from "./store.ts";
import { oneLineProblem } from "./text.ts";

type RefusedCode = "schedule_not_missed" | "schedule_limit" | "schedule_not_found" | "schedule_changed" | "schedule_past" | "schedule_too_far" | "schedule_time_invalid";
/** 고치지 못했다. ApiError 로 바꾸는 것은 부르는 쪽이 한다. schedule_changed 면 지금 예약이 함께 있다. */
export class ScheduleRefused extends Error {
  constructor(readonly code: RefusedCode, readonly status: 400 | 404 | 409, readonly schedule?: Schedule) { super(ERROR_CODES[code].ko); }
}

export interface NewSchedule { projectId: string; title: string; quote: string; sourceIds: string[]; when: ScheduleWhen; timeZone: string; createKey: string; createdBy: string;
  /** 되풀이의 첫 실행을 내일부터로 한다. 오늘 할 일은 대표가 이미 시킨 때다. */
  fromTomorrow?: boolean }

/** 예약 제목의 길이. 제목은 AI 가 붙인다. */
export const SCHEDULE_TITLE_MAX = 60;
/** 예약마다 남기는 실행 기록. 넘으면 글이 이어지지 않은 오래된 것부터 지운다. */
const RUNS_KEPT = 200;

interface Row {
  id: string; project_id: string; title: string; quote: string; source_ids_json: string; repeat: ScheduleRepeat; local_date: string | null; weekdays_json: string | null; month_day: number | null;
  local_time: string; time_zone: string; next_at: number | null; state: ScheduleState; revision: number; ever_repeat: number; created_at: number; updated_at: number;
  archived: number; runner_enabled: number; is_hq: number; reminder: number;
  run_due: number | null; run_at: number | null; run_outcome: "sent" | "missed" | "skipped" | null; run_message: string | null;
}
// 마지막 실행은 예약마다 한 줄이다(UNIQUE(schedule_id, due_at) 의 색인을 탄다).
const SELECT = `SELECT s.*, EXISTS (SELECT 1 FROM secretary_openers o WHERE o.project_id = s.project_id AND o.kind = 'promise' AND json_extract(o.facts_json, '$.scheduleId') = s.id) AS reminder, p.archived, p.runner_enabled, p.is_hq, r.due_at AS run_due, r.created_at AS run_at, r.outcome AS run_outcome, r.message_id AS run_message
  FROM schedules s JOIN projects p ON p.id = s.project_id
  LEFT JOIN schedule_runs r ON r.schedule_id = s.id AND r.due_at = (SELECT MAX(due_at) FROM schedule_runs WHERE schedule_id = s.id)`;
const ORDER = "ORDER BY CASE s.state WHEN 'missed' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, s.next_at, s.created_at, s.id";
const iso = (ms: number): string => new Date(ms).toISOString();
/** 그 시간대에서 그날의 마지막 순간. */
const endOfDay = (ms: number, zone: string): number => zonedToUtc(addDays(localAt(ms, zone).date, 1), "00:00", zone) - 1;

/** 받은 시각을 저장할 모양으로. 쓰지 않는 칸은 버리고 요일은 차례로 놓는다. */
function cleanWhen(when: ScheduleWhen): ScheduleWhen {
  const refuse = () => new ScheduleRefused("schedule_time_invalid", 400);
  if (!isTime(when.time)) throw refuse();
  switch (when.repeat) {
    case "once":
      if (!when.date || !isDate(when.date)) throw refuse();
      return { repeat: "once", date: when.date, time: when.time };
    case "weekly": {
      const days = [...new Set(when.weekdays ?? [])].sort((a, b) => a - b);
      if (!days.length || days.some(day => !Number.isInteger(day) || day < 1 || day > 7)) throw refuse();
      return { repeat: "weekly", weekdays: days, time: when.time };
    }
    case "monthly":
      if (!Number.isInteger(when.monthDay) || when.monthDay! < 1 || when.monthDay! > 31) throw refuse();
      return { repeat: "monthly", monthDay: when.monthDay!, time: when.time };
    case "daily": case "weekdays": return { repeat: when.repeat, time: when.time };
    default: throw refuse();
  }
}

export class Schedules {
  /** 지금 시각(ms). 시험이 바꾼다. */
  now: () => number = Date.now;
  private readonly ready: boolean;
  /** 예약이 한 줄이라도 있는가. 없는 서버에서는 프로젝트와 글을 읽을 때 이 표들을 묻지 않는다. 줄은 지우지 않으므로 한 번 참이면 참이다. */
  private any: boolean;

  constructor(private readonly store: Store) {
    this.ready = !!store.db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schedule_runs'").get();
    this.any = this.ready && !!store.db.query("SELECT 1 FROM schedules LIMIT 1").get();
  }

  private rows(where: string, ...params: (string | number)[]): Schedule[] {
    return this.any ? this.store.db.query<Row, (string | number)[]>(`${SELECT} WHERE ${where} ${ORDER}`).all(...params).map(row => this.toSchedule(row)) : [];
  }
  /** 켜져 있지만 지금은 돌지 않는 까닭. 본사에는 비서 모드가 없다. */
  private waiting(row: Row): ScheduleWaiting | null {
    if (row.state !== "active") return null;
    return row.archived ? "archived" : !row.runner_enabled ? "runner_off" : !row.is_hq && !this.store.secretaryModeOn(row.project_id) ? "secretary_off" : null;
  }
  private toSchedule(row: Row): Schedule {
    const waiting = this.waiting(row);
    return {
      id: row.id, projectId: row.project_id, title: row.title, quote: row.quote, sourceMessageId: (JSON.parse(row.source_ids_json) as string[])[0]!,
      ...whenOf(row), timeZone: row.time_zone, nextAt: row.next_at === null ? null : iso(row.next_at), state: row.state, revision: row.revision,
      ...(waiting ? { waiting } : {}), ...(row.reminder ? { reminder: true as const } : {}),
      ...(row.run_outcome ? { lastRun: { dueAt: iso(row.run_due!), at: iso(row.run_at!), outcome: row.run_outcome, ...(row.run_message ? { messageId: row.run_message } : {}) } } : {}),
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    };
  }

  /** missed, active(다음 시각 차례), paused 차례. 끝난 것과 지운 것은 없다. */
  list(projectId: string): Schedule[] { return this.rows("s.project_id = ? AND s.state IN ('missed','active','paused')", projectId); }
  /** 보관하지 않은 모든 프로젝트와 본사. */
  listAll(): Schedule[] { return this.rows("p.archived = 0 AND s.state IN ('missed','active','paused')"); }
  /** 끝난 것과 지운 것도 준다. */
  get(id: string): Schedule {
    const [found] = this.rows("s.id = ?", id);
    if (!found) throw new ScheduleRefused("schedule_not_found", 404);
    return found;
  }

  /** Project.schedules. 예약을 한 번도 만들지 않은 프로젝트면 null. */
  ofProject(projectId: string): ProjectSchedules | null {
    if (!this.any) return null;
    const sum = this.store.db.query<{ n: number; active: number; missed: number; next_at: number | null; revision: number }, [string, string]>(`SELECT COUNT(*) n, COALESCE(SUM(state = 'active'), 0) active,
      COALESCE(SUM(state = 'missed'), 0) missed, MIN(CASE WHEN state = 'active' THEN next_at END) next_at,
      COALESCE(SUM(revision), 0) + (SELECT COUNT(*) FROM schedules s JOIN schedule_runs r ON r.schedule_id = s.id WHERE s.project_id = ?) revision FROM schedules WHERE project_id = ?`).get(projectId, projectId)!;
    return sum.n ? { active: sum.active, missed: sum.missed, nextAt: sum.next_at === null ? null : iso(sum.next_at), revision: sum.revision } : null;
  }

  /** 예약으로 들어간 글들의 Message.scheduled. 글 묶음으로 한 번에 읽는다. */
  ofMessages(messageIds: string[]): Map<string, MessageScheduled> {
    if (!this.any || !messageIds.length) return new Map();
    return new Map(this.store.db.query<{ message_id: string; schedule_id: string; title: string; due_at: number }, [string]>(`SELECT r.message_id, r.schedule_id, s.title, r.due_at
      FROM json_each(?) j CROSS JOIN schedule_runs r ON r.message_id = j.value JOIN schedules s ON s.id = r.schedule_id`).all(JSON.stringify(messageIds))
      .map(row => [row.message_id, { scheduleId: row.schedule_id, title: row.title, dueAt: iso(row.due_at) }]));
  }

  /** 시각을 확인하고 다음 실행을 셈한다. fromTomorrow 면 오늘은 거른다. */
  private timing(when: ScheduleWhen, timeZone: string, fromTomorrow = false): { when: ScheduleWhen; nextAt: number } {
    const clean = cleanWhen(when), now = this.now();
    if (!isTimeZone(timeZone)) throw new ScheduleRefused("schedule_time_invalid", 400);
    if (clean.date && tooFar(clean.date, now, timeZone)) throw new ScheduleRefused("schedule_too_far", 400);
    const nextAt = nextAfter({ ...clean, timeZone }, fromTomorrow && clean.repeat !== "once" ? endOfDay(now, timeZone) : now);
    if (nextAt === null) throw new ScheduleRefused("schedule_past", 400);
    return { when: clean, nextAt };
  }

  /** 같은 부름으로 이미 만든 예약. 지운 것과, 만든 지 10분이 지난 끝난 것은 견주지 않는다. */
  sameCall(projectId: string, createKey: string): Schedule | null {
    return this.rows("s.project_id = ? AND s.create_key = ? AND s.state <> 'removed' AND (s.state <> 'done' OR s.created_at > ?)", projectId, createKey, this.now() - 10 * 60_000)[0] ?? null;
  }
  /**
   * 같은 대표 글의 겹치는 말로 이미 잡아 둔, 되풀이와 시각이 같은 살아 있는 예약. AI 가 인용의 길이나 날짜를 적는 법만 바꿔 다시 부르면 같은 일이 여러 번 들어간다.
   * inMinutes 는 '30분 뒤에'처럼 잡은 때다: 조금 뒤 다시 부르면 셈한 시각이 달라지므로 만든 때부터 얼마 뒤인지를 견준다.
   */
  twin(input: Pick<NewSchedule, "projectId" | "quote" | "when" | "timeZone">, source: { id: string; body: string }, inMinutes = false): Schedule | null {
    const said = findQuote(source.body, input.quote);
    if (!said) return null;
    const { when, nextAt } = this.timing(input.when, input.timeZone), same = JSON.stringify(whenColumns(when)), ahead = nextAt - this.now();
    return this.rows("s.project_id = ? AND s.time_zone = ? AND s.state IN ('active','paused') AND json_extract(s.source_ids_json, '$[0]') = ?", input.projectId, input.timeZone, source.id).find(found => {
      const kept = findQuote(source.body, found.quote);
      if (!kept || kept.start >= said.end || said.start >= kept.end) return false;
      return JSON.stringify(whenColumns(found)) === same || inMinutes && found.repeat === "once" && !!found.nextAt && Math.abs(Date.parse(found.nextAt) - Date.parse(found.createdAt) - ahead) < 60_000;
    }) ?? null;
  }
  /** 예약한 말을 넓히고 근거 글을 더한다. 시각과 제목은 그대로다. */
  widen(id: string, quote: string, sourceIds: readonly string[]): Schedule {
    return this.store.transaction(() => {
      const before = this.get(id), { ids } = this.store.db.query<{ ids: string }, [string]>("SELECT source_ids_json AS ids FROM schedules WHERE id = ?").get(id)!;
      this.store.db.query("UPDATE schedules SET quote = ?, source_ids_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(quote, JSON.stringify([...new Set([...JSON.parse(ids) as string[], ...sourceIds])]), this.now(), id);
      this.store.touchProject(before.projectId);
      return this.get(id);
    });
  }
  /** 살아 있는 예약이 프로젝트마다 20개, 모두 50개에 닿았는가. */
  full(projectId: string): boolean {
    const n = this.store.db.query<{ mine: number; every: number }, [string]>("SELECT COALESCE(SUM(project_id = ?), 0) AS mine, COUNT(*) AS every FROM schedules WHERE state IN ('active','paused','missed')").get(projectId)!;
    return n.mine >= 20 || n.every >= 50;
  }

  /** 새 예약을 적는다. 대표의 말이 맞는지, 몇 개까지인지는 부르는 쪽이 먼저 확인한다. 제목은 한 줄로 펴서 적고, 비었거나 길면 던진다. */
  insert(input: NewSchedule): Schedule {
    const { when, nextAt } = this.timing(input.when, input.timeZone, input.fromTomorrow), id = newId("sch_"), now = this.now(), title = normalizeSpace(input.title);
    const problem = title ? oneLineProblem(title, SCHEDULE_TITLE_MAX) : "비어 있습니다";
    if (problem) throw new Error(`예약 제목이 잘못되었습니다: ${problem}`);
    return this.store.transaction(() => {
      this.store.db.query(`INSERT INTO schedules (id, project_id, title, quote, source_ids_json, repeat, local_date, weekdays_json, month_day, local_time, time_zone, next_at, state, ever_repeat, create_key, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?)`).run(id, input.projectId, title, input.quote, JSON.stringify(input.sourceIds), ...whenColumns(when), input.timeZone, nextAt,
        when.repeat === "once" ? 0 : 1, input.createKey, input.createdBy, now, now);
      this.any = true;
      this.store.touchProject(input.projectId);
      return this.get(id);
    });
  }

  /** 켜고 끄거나 시각을 통째로 바꾼다. 시간대는 그대로다. 바뀐 것이 없으면 revision 도 다음 시각도 그대로다. retimed 는 시각이나 되풀이가 달라졌는가. */
  change(id: string, patch: SchedulePatchReq): { schedule: Schedule; changed: boolean; retimed: boolean } {
    return this.store.transaction(() => {
      const before = this.get(id);
      if (before.revision !== patch.expectedRevision || before.state === "done" || before.state === "removed") throw new ScheduleRefused("schedule_changed", 409, before);
      const state = patch.state ?? (before.state === "paused" ? "paused" : "active");
      let when: ScheduleWhen = before, nextAt = before.nextAt === null ? null : Date.parse(before.nextAt);
      if (patch.when) ({ when, nextAt } = this.timing(patch.when, before.timeZone));
      const retimed = JSON.stringify(whenColumns(when)) !== JSON.stringify(whenColumns(before));
      // 같은 시각을 다시 저장한 것이면 다음 시각도 건드리지 않는다: 때가 됐고 아직 돌기 전이면 그 차례를 건너뛰게 된다.
      if (state === before.state && !retimed) return { schedule: before, changed: false, retimed };
      if (!patch.when) {
        // 놓친 예약은 새 시각을 받아야 움직인다. 멈춘 동안 지난 차례는 놓친 것으로 치지 않는다.
        if (before.state === "missed") throw new ScheduleRefused("schedule_past", 409);
        // 이 Mac 이 모르는 시간대면 다음 시각을 셈할 수 없다. 멈추고 지우는 것은 된다.
        if (state === "active" && !isTimeZone(before.timeZone)) throw new ScheduleRefused("schedule_time_invalid", 400);
        if (state === "active") nextAt = nextAfter(before, this.now());
        if (nextAt === null) throw new ScheduleRefused("schedule_past", 409);
      }
      this.store.db.query(`UPDATE schedules SET repeat = ?, local_date = ?, weekdays_json = ?, month_day = ?, local_time = ?, next_at = ?, state = ?, ever_repeat = MAX(ever_repeat, ?),
        revision = revision + 1, updated_at = ? WHERE id = ?`).run(...whenColumns(when), nextAt, state, when.repeat === "once" ? 0 : 1, this.now(), id);
      this.store.touchProject(before.projectId);
      return { schedule: this.get(id), changed: true, retimed };
    });
  }

  /** 지운다. 줄은 남긴다(이미 들어간 글의 표시와 허락 판정에 쓴다). 이미 지웠거나 끝난 것이면 그대로 돌려준다. */
  remove(id: string): { schedule: Schedule; changed: boolean } {
    return this.store.transaction(() => {
      const before = this.get(id);
      if (before.state === "removed" || before.state === "done") return { schedule: before, changed: false };
      this.store.db.query("UPDATE schedules SET state = 'removed', next_at = NULL, revision = revision + 1, updated_at = ? WHERE id = ?").run(this.now(), id);
      this.store.touchProject(before.projectId);
      return { schedule: this.get(id), changed: true };
    });
  }

  /** 제목만 바꾼다. */
  rename(id: string, raw: string): Schedule {
    const title = normalizeSpace(raw), problem = title ? oneLineProblem(title, SCHEDULE_TITLE_MAX) : "비어 있습니다";
    if (problem) throw new Error(`예약 제목이 잘못되었습니다: ${problem}`);
    return this.store.transaction(() => {
      const before = this.get(id);
      if (before.title === title) return before;
      this.store.db.query("UPDATE schedules SET title = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(title, this.now(), id);
      this.store.touchProject(before.projectId);
      return this.get(id);
    });
  }

  // ---- 실행(schedule-runs.ts 의 틱이 부른다) ----
  /** 켜져 있고 때가 된 예약. 지금 돌 수 없는 프로젝트의 것(waiting)도 준다. */
  due(): Schedule[] { return this.rows("s.state = 'active' AND s.next_at <= ?", this.now()); }
  hasRun(id: string, dueAt: number): "sent" | "missed" | "skipped" | null {
    return this.store.db.query<{ outcome: "sent" | "missed" | "skipped" }, [string, number]>("SELECT outcome FROM schedule_runs WHERE schedule_id = ? AND due_at = ?").get(id, dueAt)?.outcome ?? null;
  }
  /** 마지막으로 들어간 글과, 그 뒤 건너뛴 적이 있는지. 글이 지워졌으면 messageId 가 null 이다. */
  lastSent(id: string): { messageId: string | null; skippedSince: boolean } | null {
    const row = this.store.db.query<{ message_id: string | null; due_at: number }, [string]>("SELECT message_id, due_at FROM schedule_runs WHERE schedule_id = ? AND outcome = 'sent' ORDER BY due_at DESC LIMIT 1").get(id);
    return row ? { messageId: row.message_id, skippedSince: !!this.store.db.query("SELECT 1 FROM schedule_runs WHERE schedule_id = ? AND outcome = 'skipped' AND due_at > ?").get(id, row.due_at) } : null;
  }
  /** 한 시각의 결과를 적고 다음으로 넘긴다. 한 번 예약은 들어갔으면 끝나고, 놓쳤으면 대표의 답이나 새 시각을 기다린다. */
  record(schedule: Schedule, dueAt: number, outcome: "sent" | "missed" | "skipped", messageId: string | null = null): number | null {
    const now = this.now();
    this.store.db.query("INSERT INTO schedule_runs (id, schedule_id, project_id, due_at, repeat, outcome, message_id, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(newId("sr_"), schedule.id, schedule.projectId, dueAt, schedule.repeat, outcome, messageId, now);
    // 글이 이어진 기록은 허락 판정에 쓰므로 지우지 않는다.
    this.store.db.query(`DELETE FROM schedule_runs WHERE schedule_id = ?1 AND message_id IS NULL AND due_at < COALESCE((SELECT due_at FROM schedule_runs WHERE schedule_id = ?1 ORDER BY due_at DESC LIMIT 1 OFFSET ${RUNS_KEPT - 1}), 0)`).run(schedule.id);
    return this.advance(schedule, dueAt, outcome === "missed" ? "missed" : "done");
  }
  /** 다음 시각으로 넘긴다. 한 번 예약은 once 가 된다. 되풀이가 돈 것으로는 revision 이 오르지 않는다: 조금 전 목록을 보던 앱의 '멈춤'이 거절되지 않게. */
  advance(schedule: Schedule, dueAt: number, once: "done" | "missed"): number | null {
    const next = schedule.repeat === "once" ? null : nextAfter(schedule, Math.max(this.now(), dueAt));
    if (schedule.repeat === "once") this.store.db.query("UPDATE schedules SET state = ?, next_at = NULL, revision = revision + 1, updated_at = ? WHERE id = ?").run(once, this.now(), schedule.id);
    else this.store.db.query("UPDATE schedules SET next_at = ? WHERE id = ?").run(next, schedule.id);
    this.store.touchProject(schedule.projectId);
    return next;
  }
  /** 이 Mac 이 모르는 시간대의 예약은 셈할 수 없어 멈춰 둔다. */
  suspend(schedule: Schedule): void {
    this.store.db.query("UPDATE schedules SET state = 'paused', revision = revision + 1, updated_at = ? WHERE id = ?").run(this.now(), schedule.id);
    this.store.touchProject(schedule.projectId);
  }
  /**
   * 서버가 뜬 뒤 한 번: 시계가 앞으로 갔다 돌아와 다음 시각이 먼 앞날에 남은 되풀이를 되돌린다. 마지막 기록보다 앞으로는 되돌리지 않는다.
   * 기록이 아직 없으면 만든 날의 끝을 본다: 첫 실행을 내일부터로 한 예약을 오늘로 당기지 않는다.
   */
  repair(): void {
    for (const schedule of this.rows("s.state = 'active' AND s.repeat <> 'once'")) {
      if (!isTimeZone(schedule.timeZone)) { this.suspend(schedule); console.warn(`[schedule] ${schedule.id}: 모르는 시간대라 멈춰 둡니다: ${schedule.timeZone}`); continue; }
      const last = this.store.db.query<{ at: number | null }, [string]>("SELECT MAX(due_at) AS at FROM schedule_runs WHERE schedule_id = ?").get(schedule.id)!.at ?? endOfDay(Date.parse(schedule.createdAt), schedule.timeZone);
      const next = nextAfter(schedule, Math.max(this.now(), last));
      if (next !== null && Date.parse(schedule.nextAt!) > next) { this.store.db.query("UPDATE schedules SET next_at = ? WHERE id = ?").run(next, schedule.id); this.store.touchProject(schedule.projectId); }
    }
  }
  /** 놓친 한 번 예약 가운데 대표가 지금 하라고 한 것: 원래 글과 놓친 뒤에 쓴 대표 글이 함께 근거로 왔다. */
  askedNow(sources: readonly { id: string; at: string }[]): string[] {
    const later = this.any && sources.length > 1 ? sources.filter(m => !scheduledRun(this.store.db, m.id)) : [];
    return later.length ? this.store.db.query<{ id: string; missed_at: number }, [string]>(`SELECT s.id, (SELECT MAX(created_at) FROM schedule_runs r WHERE r.schedule_id = s.id AND r.outcome = 'missed') AS missed_at FROM schedules s
      WHERE s.state = 'missed' AND EXISTS (SELECT 1 FROM json_each(s.source_ids_json) a JOIN json_each(?) b ON b.value = a.value)`).all(JSON.stringify(sources.map(m => m.id)))
      .filter(row => later.some(m => Date.parse(m.at) > row.missed_at)).map(row => row.id) : [];
  }
  /** 그 예약들을 끝낸다. 대표가 화면에서 같은 일을 또 시키지 않게 한다. 끝낸 것을 돌려준다: 부르는 쪽이 그 원래 글을 PM 에게 싣는다. */
  finishAsked(sources: readonly { id: string; at: string }[]): string[] {
    return this.askedNow(sources).map(id => this.finish(id).id);
  }
  /** 놓친 한 번 예약을 끝난 것으로 둔다. */
  finish(id: string): Schedule {
    return this.store.transaction(() => {
      this.advance(this.get(id), 0, "done");
      return this.get(id);
    });
  }

  /**
   * 대표가 앱에서 예약을 고치거나 지웠다고 비서(본사는 본사 AI)에게 알린다. 그 예약을 부른 대표 글이 근거인, 끝나지 않은 요청이 있으면 그 PM 에게도 알린다.
   * 깨우지 않으므로 한참 뒤에 읽을 수 있다. 그래서 시각은 오늘·내일이 아니라 날짜로 적는다.
   * 아직 나가지 않은 같은 예약의 알림은 고쳐 쓴다(여러 번 껐다 켜도 하나). 한 번 내보내려던 것은 고칠 수 없어 그 뒤에 하나를 더 두고, 다음부터는 그것을 고친다.
   * inChat 은 대표가 대화에서 말해 비서가 도구로 고친 때다: 비서는 이미 알므로 PM 에게만 알린다.
   */
  tellAppChange(schedule: Schedule, retimed: boolean, inChat = false): void {
    const project = this.store.requireProject(schedule.projectId), who = inChat ? "대표가" : "대표가 앱에서";
    const head = schedule.state === "removed" ? `${who} 예약을 지웠습니다` : retimed ? `${who} 예약의 시각을 바꿨습니다` : schedule.state === "paused" ? `${who} 예약을 멈췄습니다` : `${who} 예약을 다시 켰습니다`;
    const tail = schedule.state === "removed" ? "이 일은 하지 않습니다." : schedule.state === "paused" ? "멈춰 둔 예약이라 다시 켤 때까지 이 일은 하지 않습니다." : `다음은 ${momentText(Date.parse(schedule.nextAt!), this.now(), schedule.timeZone, "ko", false)}(${schedule.timeZone})이고, 그때까지 이 일은 하지 않습니다.`;
    const text = formatSystem(`${head}: ${bracketed(schedule.title)}. ${tail}`);
    const tell = (member: Member | null) => {
      if (!member) return;
      const waiting = this.store.listPending(member.id).findLast(d => d.kind === "system" && d.refType === null && d.refId === schedule.id);
      if (!waiting || !this.store.rewriteQueuedText(waiting.id, text)) this.store.enqueue({ projectId: project.id, memberId: member.id, kind: "system", text, wake: false, refId: schedule.id });
    };
    if (project.isHq && inChat) return;
    if (project.isHq) { tell(this.store.listMembers(project.id).find(member => member.kind === "root") ?? null); return; }
    if (!this.store.secretaryModeOn(project.id)) return;
    if (!inChat) tell(this.store.getSecretary(project.id));
    const pms = this.store.db.query<{ pm_id: string }, [string, string]>(`SELECT DISTINCT q.pm_id FROM owner_requests q WHERE q.project_id = ? AND q.closed_at IS NULL AND q.pm_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(q.source_message_ids_json) a JOIN schedules s ON s.id = ? JOIN json_each(s.source_ids_json) b ON b.value = a.value)`).all(project.id, schedule.id);
    for (const { pm_id } of pms) tell(this.store.getMember(pm_id));
  }
}

const whenOf = (row: Row): ScheduleWhen => ({ repeat: row.repeat, ...(row.local_date ? { date: row.local_date } : {}), ...(row.weekdays_json ? { weekdays: JSON.parse(row.weekdays_json) as number[] } : {}),
  ...(row.month_day ? { monthDay: row.month_day } : {}), time: row.local_time });
const whenColumns = (when: ScheduleWhen): [string, string | null, string | null, number | null, string] =>
  [when.repeat, when.date ?? null, when.weekdays ? JSON.stringify(when.weekdays) : null, when.monthDay ?? null, when.time];

const books = new WeakMap<Database, Schedules>();
/** 이 저장소의 예약(같은 DB 면 같은 것). */
export function schedules(store: Store): Schedules {
  let found = books.get(store.db);
  if (!found) { found = new Schedules(store); books.set(store.db, found); }
  return found;
}
