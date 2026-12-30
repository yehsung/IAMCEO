// 0.4.0 예약의 실행. 때가 되면 대표의 그 말을 새 대표 글로 비서(본사는 본사 AI)에게 넣는다. 새 길을 만들지 않고 OwnerFlows.sendUserMessage 를 함께 쓴다.
// - 틱(ScheduleRunner.tick): 예약마다 한 시각에 한 번. 글과 실행 기록과 다음 시각을 한 거래에 쓴다.
// - 많이 늦었으면 실행하지 않고 대표에게 묻는다. 앞 실행이 끝나지 않은 되풀이는 건너뛴다.
// - 서버 줄(scheduledContext): 대표 글 뒤에 붙는 '예약한 시각이 됐다'. 표에서 다시 만들므로 다시 넣는 글에도 같고, 봉투를 보내기 바로 앞에서 늦은 만큼 고친다.
import type { Attachment, Delivery, Member, Message, Schedule, SendMessageReq } from "../shared/types.ts";
import { langsParam, textRef, type ServerTextRef } from "../shared/server-text.ts";
import { bracketed, formatSystem, guardLines } from "./delivery-text.ts";
import { quoteLine } from "./message-quote.ts";
import { V040_READY } from "./project-flow.ts";
import { reminderDue } from "./promises.ts";
import { originTexts, scheduledRun } from "./schedule-consent.ts";
import { isTimeZone, localAt, momentText, nextAfter, stampText } from "./schedule-time.ts";
import { schedules, type Schedules } from "./schedules.ts";
import { secretaryBook } from "./secretary-book.ts";
import type { Store } from "./store.ts";

/** 이보다 늦었으면 실행하지 않고 대표에게 묻는다. */
export const SCHEDULE_LATE_MS = 2 * 3_600_000;
/** 이보다 늦었으면 얼마나 늦었는지 적는다. */
const LATE_NOTE_MS = 5 * 60_000;
/** 서버 줄에 싣는 대표 글 전문 하나의 길이. */
const ORIGIN_MAX = 4_000;
/** 되풀이가 이보다 오래 밀렸으면 가장 최근 차례를 여기서부터 찾는다(매월도 한 번은 든다). */
const LOOK_BACK_MS = 40 * 86_400_000;
const RETRY_MIN_MS = 30_000, RETRY_MAX_MS = 10 * 60_000;
/** 앞 실행이 아직 도는 중인 요청. 결재를 기다리거나 막힌 것(blocked)과 팀장 일이 끝난 것(reported)은 다음 차례를 막지 않는다. */
const RUNNING_STAGES: ReadonlySet<string> = new Set(["received", "accepted", "assigned", "in_progress"]);

export interface ScheduleRunPort {
  readonly store: Store;
  /** 기동 복구 중이거나 서버를 닫는 중이다. */
  paused(): boolean;
  /** 대표 글로 넣는다. record 는 그 글을 적은 바로 뒤, 같은 거래 안에서 불린다. 첫 await 앞까지 동기다. */
  send(projectId: string, req: SendMessageReq, record: (messageId: string) => void): Promise<unknown>;
  pump(memberId: string): Promise<void>;
}

interface Missed { schedule: Schedule; dueAt: number; next: number | null }

export class ScheduleRunner {
  private readonly store: Store;
  private readonly book: Schedules;
  private repaired = false;
  private readonly retries = new Map<string, { at: number; wait: number }>();

  constructor(private readonly port: ScheduleRunPort) {
    this.store = port.store;
    this.book = schedules(port.store);
  }

  /** 때가 된 예약을 실행한다. 예약 하나의 실패는 다른 예약을 막지 않는다. */
  tick(): Promise<void> {
    if (!V040_READY.schedules || this.port.paused()) return Promise.resolve();
    if (!this.repaired) { this.repaired = true; this.book.repair(); }
    const missed: Missed[] = [], sending: Promise<void>[] = [], now = this.book.now();
    for (const schedule of this.book.due()) {
      if (schedule.waiting || (this.retries.get(schedule.id)?.at ?? 0) > now) continue;
      try {
        const sent = this.run(schedule, missed);
        if (sent) sending.push(sent.catch(e => this.failed(schedule, e)));
        else this.retries.delete(schedule.id);
      } catch (e) { this.failed(schedule, e); }
    }
    const byProject = Map.groupBy(missed, item => item.schedule.projectId);
    for (const items of byProject.values()) {
      // 놓침은 이미 적혔다. 알리지 못해도 앱의 목록에는 보인다.
      try { this.tellMissed(items); } catch (e) { console.warn("[schedule] 놓친 예약을 알리지 못했습니다:", (e as Error).message); }
    }
    return Promise.all(sending).then(() => undefined);
  }

  private failed(schedule: Schedule, error: unknown): void {
    const wait = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, (this.retries.get(schedule.id)?.wait ?? 0) * 2));
    this.retries.set(schedule.id, { at: this.book.now() + wait, wait });
    console.warn(`[schedule] ${schedule.id}: 실행하지 못했습니다. ${Math.round(wait / 1000)}초 뒤 다시 합니다:`, (error as Error).message);
  }

  /** 예약 하나. 글을 넣었으면 그 약속을 돌려준다. */
  private run(schedule: Schedule, missed: Missed[]): Promise<void> | null {
    if (!isTimeZone(schedule.timeZone)) { this.book.suspend(schedule); console.warn(`[schedule] ${schedule.id}: 모르는 시간대라 멈춰 둡니다: ${schedule.timeZone}`); return null; }
    const now = this.book.now(), due = lastDue(schedule, now), before = this.book.hasRun(schedule.id, due);
    // 이미 적힌 시각이다(시계가 뒤로 갔다). 글을 또 넣지 않고 다음으로 넘긴다.
    if (before) { this.store.transaction(() => this.book.advance(schedule, due, before === "missed" ? "missed" : "done")); return null; }
    // 대표가 스스로 할 일이면 그 말을 다시 넣지 않고 알리기만 한다. 늦었어도 그날이면 알리고, 지났으면 놓쳤다고 하지 않는다(했는지 한 번 묻는 것이 남아 있다).
    const reminder = reminderDue(this.store, schedule, due, now);
    if (reminder) {
      this.store.transaction(() => {
        this.book.record(schedule, due, reminder.text ? "sent" : "skipped");
        if (reminder.text) this.say(schedule.projectId, reminder.text, "알림", reminder.note);
      });
      return null;
    }
    if (now - due > SCHEDULE_LATE_MS) {
      const next = this.store.transaction(() => this.book.record(schedule, due, "missed"));
      missed.push({ schedule, dueAt: due, next });
      return null;
    }
    if (schedule.repeat !== "once") {
      const last = this.book.lastSent(schedule.id), waiting = last?.messageId ? this.waitsFor(last.messageId) : null;
      // 줄에 남은 글은 나갈 때까지 건너뛴다(같은 글이 쌓이지 않게). 도는 중인 요청 때문에는 한 번만 건너뛴다.
      if (waiting === "delivery" || waiting === "request" && !last!.skippedSince) { this.skip(schedule, due, last!.skippedSince); return null; }
    }
    return this.send(schedule, due);
  }

  /** 앞서 들어간 글이 아직 끝나지 않았는가. 전달이 실패로 끝났거나 백업에서 되살려 격리한 것이면(스스로 나가지 않는다) 막지 않는다. */
  private waitsFor(messageId: string): "delivery" | "request" | null {
    const message = this.store.getMessage(messageId);
    if (!message) return null;
    const deliveries = this.store.listDeliveriesByRef("message", messageId, message.projectId).filter(d => d.kind === "user_message");
    const states = deliveries.length ? deliveries.filter(d => this.store.getDeliveryRecovery(d.id)?.phase !== "stopped").map(d => d.status) : [message.delivery];
    if (states.some(state => state === "queued" || state === "held" || state === "delivering")) return "delivery";
    const request = secretaryBook(this.store).requestIdContaining(message.projectId, messageId);
    return request && RUNNING_STAGES.has(secretaryBook(this.store).request(request)?.stage ?? "") ? "request" : null;
  }

  private send(schedule: Schedule, due: number): Promise<void> {
    const sources = sourcesOf(this.store, schedule.id), first = sources[0];
    const file = first?.contextFileId && this.store.getFile(first.contextFileId)?.projectId === schedule.projectId ? first.contextFileId : null;
    return this.port.send(schedule.projectId, { text: schedule.quote, attachmentIds: this.attachments(sources).map(a => a.id), ...(file ? { contextFileId: file } : {}) },
      messageId => { this.book.record(schedule, due, "sent", messageId); }).then(() => { this.retries.delete(schedule.id); });
  }
  /** 원래 글들의 첨부 가운데 남아 있는 것. */
  private attachments(sources: readonly Message[]): Attachment[] {
    return attachmentsOf(sources).filter(a => this.store.getAttachment(a.id));
  }

  /** 대표와 말하는 이: 비서, 본사는 본사 AI. */
  private speaker(projectId: string): { member: Member | null; hq: boolean } {
    const hq = this.store.requireProject(projectId).isHq === true;
    return { member: hq ? this.store.getConductor(projectId) : this.store.getSecretary(projectId), hq };
  }
  private say(projectId: string, text: ServerTextRef, kind: "알림" | "막힘", note: string): void {
    const { member } = this.speaker(projectId);
    this.store.transaction(() => {
      this.store.createMessage({ projectId, ...(member ? { memberId: member.id, who: member.name, kind } : { who: "시스템", kind: "시스템" as const }), text });
      // 비서는 서버가 남긴 이 글을 모른다. 깨우지 않고, 대표가 답할 때 함께 읽게 한다.
      if (member) this.store.enqueue({ projectId, memberId: member.id, kind: "system", text: formatSystem(note), wake: false });
    });
    if (member) void this.port.pump(member.id);
  }
  private skip(schedule: Schedule, due: number, again: boolean): void {
    this.store.transaction(() => {
      const next = this.book.record(schedule, due, "skipped");
      // 잇따라 건너뛴 것은 처음 한 번만 말한다. 그 뒤는 앱의 목록에 보인다.
      if (!again && next !== null) this.say(schedule.projectId, textRef("chat.schedule_skipped", { title: schedule.title, next: this.moment(schedule, next) }), "알림",
        `앞의 일이 아직 끝나지 않아 예약 ${bracketed(schedule.title)}(#${schedule.id})을 이번에는 건너뛰었다고 대표에게 알렸다.`);
    });
  }
  private tellMissed(items: Missed[]): void {
    const [{ schedule, dueAt, next }] = items as [Missed], one = items.length === 1, { hq } = this.speaker(schedule.projectId);
    const text = !one ? textRef("chat.schedule_missed_many", { count: String(items.length) })
      : next === null ? textRef("chat.schedule_missed_one", { title: schedule.title, when: this.moment(schedule, dueAt) })
      : textRef("chat.schedule_missed_repeat", { title: schedule.title, when: this.moment(schedule, dueAt), next: this.moment(schedule, next) });
    const names = items.map(item => `${bracketed(item.schedule.title)}(#${item.schedule.id}, 대표 글 #${item.schedule.sourceMessageId}${item.next === null ? "" : ", 되풀이"})`).join(", ");
    this.say(schedule.projectId, text, hq ? "막힘" : "알림",
      `예약 ${names}을 놓쳤다고 대표에게 알렸다. 대표가 지금 하라고 하면 그 글과 원래 글을 근거로 처리한다. 한 번 예약은 직접 처리하면 schedule 의 finish 로 끝낸다${hq ? "" : "(request 로 넘기면 서버가 끝낸다)"}.`);
  }
  private moment(schedule: Schedule, at: number) {
    const now = this.book.now();
    return langsParam(momentText(at, now, schedule.timeZone, "ko", false), momentText(at, now, schedule.timeZone, "en", false));
  }
}

/** 지금까지 가장 최근의 차례. 여러 번 밀린 되풀이는 앞의 것을 세지 않는다. */
function lastDue(schedule: Schedule, now: number): number {
  let due = Date.parse(schedule.nextAt!);
  if (schedule.repeat === "once") return due;
  if (now - due > LOOK_BACK_MS) due = nextAfter(schedule, now - LOOK_BACK_MS) ?? due;
  for (let next = nextAfter(schedule, due); next !== null && next <= now; next = nextAfter(schedule, due)) due = next;
  return due;
}

function sourcesOf(store: Store, scheduleId: string): Message[] {
  const row = store.db.query<{ ids: string }, [string]>("SELECT source_ids_json AS ids FROM schedules WHERE id = ?").get(scheduleId);
  return row ? (JSON.parse(row.ids) as string[]).flatMap(id => store.getMessage(id) ?? []) : [];
}
const attachmentsOf = (sources: readonly Message[]): Attachment[] => [...new Map(sources.flatMap(m => m.attachments).map(a => [a.id, a])).values()];

const pad = (n: number) => String(n).padStart(2, "0");
const lateText = (ms: number): string => ms < 3_600_000 ? `${Math.floor(ms / 60_000)}분` : `${Math.floor(ms / 3_600_000)}시간${pad(Math.floor(ms / 60_000) % 60) === "00" ? "" : ` ${Math.floor(ms / 60_000) % 60}분`}`;

/** 예약으로 들어온 대표 글에 붙는 서버 줄. 보통 글이면 빈 글이다. */
export function scheduledContext(store: Store, message: Message): string {
  const run = scheduledRun(store.db, message.id);
  if (!run) return "";
  const book = schedules(store), schedule = book.get(run.scheduleId), zone = schedule.timeZone, late = book.now() - run.dueAt;
  const stopped = schedule.state === "removed" || late > SCHEDULE_LATE_MS;
  const act = schedule.state === "removed" ? "대표가 그 뒤 이 예약을 지웠다. 하지 않는다."
    : late > SCHEDULE_LATE_MS ? `원래 시각보다 ${lateText(late)} 늦었다. 하지 말고 지금 할지 대표에게 한 번 묻는다.`
    : `${late >= LATE_NOTE_MS ? `원래 시각보다 ${lateText(late)} 늦었다. ` : ""}다시 예약하지 말고 할 일만 한다.`;
  const origin = originTexts(store.db, schedule.id), sources = sourcesOf(store, schedule.id), lost = attachmentsOf(sources).length - message.attachments.length;
  return ["", `[예약한 시각이 됐다 · 서버가 붙임, 대표 말 아님] 예약한 시각 ${stampText(run.dueAt, zone)}. 할 일: ${bracketed(schedule.title)}. ${act}`,
    ...(origin.length ? origin.map(o => `예약할 때 쓴 대표 글 전문 #${o.id} (${stampText(Date.parse(o.at), zone)}): "${guardLines(o.text.length > ORIGIN_MAX ? `${o.text.slice(0, ORIGIN_MAX)}…` : o.text, true)}"${o.text.length > ORIGIN_MAX ? " (길어서 뒤가 잘렸다)" : ""}`)
      : sources.slice(0, 1).map(m => `예약할 때 쓴 대표 글 #${m.id} (${stampText(Date.parse(m.at), zone)})와 같은 말이다.`)),
    // 0.5.1: 들어온 글은 새 글이라 답장 관계가 없다. 예약할 때 쓴 글이 답장이었으면 '그거'가 무엇인지는 여기서 안다.
    ...sources.flatMap(m => quoteLine(store, m, `예약할 때 쓴 대표 글 #${m.id} 는`) || []),
    `${origin.length ? "전문" : "위 글"}에 조건이나 금지가 있으면 따른다. 조건을 확인하지 못하면 하지 말고 대표에게 묻는다.`,
    ...(run.repeat ? ["되풀이 예약이라 배포·푸시·삭제·결제·발송·공개의 허락은 아니다. 필요하면 결재를 먼저 받는다."]
      : stopped ? [] : ["한 번 예약한 일이다. 배포·삭제 같은 일도 무엇을 어디에 할지가 글에 다 있고 조건이 맞으면 다시 묻지 않는다."]),
    ...(lost > 0 ? [`첨부 ${lost}개는 없어졌다.`] : []),
  ].join("\n");
}

/** 봉투를 보내기 바로 앞: 줄에서 기다린 예약 글의 서버 줄을 지금에 맞게 고친다. 이미 한 번 봉투에 실린 글은 고칠 수 없어 그대로 둔다. */
export function refreshScheduled(store: Store, fresh: readonly Delivery[], textOf: (message: Message, delivery: Delivery) => string): Delivery[] {
  return fresh.map(delivery => {
    if (delivery.kind !== "user_message" || delivery.refType !== "message" || !delivery.refId || delivery.attempts > 0 || !scheduledRun(store.db, delivery.refId)) return delivery;
    const message = store.getMessage(delivery.refId), text = message ? textOf(message, delivery) : delivery.text;
    return text !== delivery.text && store.rewriteQueuedText(delivery.id, text) ? store.requireDelivery(delivery.id) : delivery;
  });
}
