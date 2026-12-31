// 0.5.1: 쉬게 한 일을 서버가 다시 시작시킨다. 12-30 에 메모리가 모자라 쉬게 한 일을 다시 시작할 차례가 글로만 남아, 앞의 일이 끝난 뒤에도 아무도 시작시키지 않았다.
// - 적어 둔 기다림: PM 의 team_assign when(이어서 할 지시)과 팀장의 post wait(기다리는 까닭). 앞사람의 일이 끝나거나 때가 되면 그 사람을 바로 깨운다.
// - 잊힌 일: 끝났다는 보고도 기다리는 까닭도 없이 두 시간 쉰 팀장이 있으면 PM 에게 한 번 알리고, 그대로면 비서 소식에 한 줄을 얹는다.
// 사건을 기다리지 않고 30초 틱마다 상태로 본다: 서버가 다시 떠도 같은 답이 나온다. AI 를 부르지 않는다.
// 새 흐름을 부르지 않는다: 바쁜지·맡기기·펌프는 만들 때 함수로 받는다(WaitsPort). 표는 wait-book.ts.
import type { Database } from "bun:sqlite";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import { mustRender, textRef } from "../shared/server-text.ts";
import type { Delivery, Member } from "../shared/types.ts";
import { checksBook } from "./checks/book.ts";
import { bracketed, formatSystem, instructionTask, isCleanupTask } from "./delivery-text.ts";
import { openRequestsOf } from "./flows/checks.ts";
import { asksOwner, HoldWatch, openWorkRequests, ownerAwaited } from "./flows/request-tasks.ts";
import { heldIn, heldLine, heldWait, resumedAt } from "./flows/request-hold.ts";
import { decisionRequestId, turnRequestIds } from "./flows/secretary.ts";
import type { AssignInput } from "./flows/member.ts";
import { josa } from "./roles.ts";
import { addDays, isDate, isTime, localAt, stampText, zonedToUtc } from "./schedule-time.ts";
import { clipLine, CLOSED_STAGES, noteDigest, secretaryBook } from "./secretary-book.ts";
import { elapsedText } from "./secretary-conversation.ts";
import { ApiError, type ExecutionJournal, type Store } from "./store.ts";
import { chainDeliveryIds, supplementSource, wakeTurnsRef, wokenTurns } from "./turn-chain.ts";
import { endWait, findWaits, hasWaits, insertWait, type MemberWait, noteOffered, offeredSince, SELF_MS, stampWait, vague, type WaitAfter, waitingFor } from "./wait-book.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** 앞사람의 일이 끝난 채 이만큼 이어지면 끝난 것으로 본다(곧바로 이어 하는 턴을 끝으로 보지 않게). */
const SETTLED_MS = 2 * MIN;
/** 앞사람이 오류·한도·로그인으로 이만큼 멈춰 있으면 더 기다리지 않는다. */
const HELD_MS = 10 * MIN;
/** 앞사람만 적고 때를 적지 않은 기다림을 다시 보는 때(아무것도 적지 않았으면 wait-book.ts SELF_MS): 맡긴 일이 줄에서 기다리는 한도(run-jobs.ts JOB_LIMITS.waitMs)와 같은 여섯 시간이다. */
const AFTER_MS = 6 * HOUR;
const UNTIL_MAX_MS = 14 * DAY;
/** 때를 적지 않고 다시 기다리거나 같은 일이 다시 잊힐 때마다 간격을 두 배로 늘린다(두 번까지: 2·4·8시간). 며칠 기다리는 일에 두 시간마다 턴을 쓰지 않는다. */
const LONGER = (times: number): number => 2 ** Math.min(times, 2);
/** 깨우는 글에 적는 앞 실행의 수. */
const TURNS_MAX = 20;
/** HH:MM 이 이보다 멀면 내일이 아니라 방금 지난 시각을 적은 것으로 본다. */
const NEXT_MAX_MS = 18 * HOUR;
/** 12-23~12-30 기록에서 90분이면 헛알림이 늘고 세 시간이면 맞는 것을 놓쳤다(.pumasi/v051/resume/SPEC.md 5장). */
export const STALLED_MS = 2 * HOUR;
/** PM 에게 알리는 간격이자, 알린 뒤 대표에게 말하기까지. */
const AGAIN_MS = 30 * MIN;
const LISTED = 5;
/** 뒤 작업이 이보다 오래 돌면 끝나지 않는 프로그램으로 보고 가리지 않는다(orchestrator.ts workingBehind 와 같다). */
const BEHIND_MS = DAY;

/** 두 갈래를 따로 끌 수 있다. saved 가 없으면 stalled 의 헛알림이 잦으므로 stalled 만 켜지 않는다. */
export const waitsReady = { saved: true, stalled: true };

export interface WaitArgs { after?: string; until?: string }
export interface SelfWaitArgs extends WaitArgs { for: string }
/** 때가 되면 assign 에 그대로 넣을 지시. */
export type SavedAssign = Pick<AssignInput, "text" | "userQuote" | "parallel" | "attachmentIds" | "requestId" | "items">;
/** 확인을 마친 기다림(글을 남기는 거래 안에서 적는다). */
export interface SelfPlan { reason: string; after: WaitAfter | null; /** 때를 적지 않았으면 null 이고 적을 때 정한다. */ untilAt: number | null }

export interface WaitsPort {
  readonly store: Store;
  /** 기동 복구 중이거나 서버를 닫는 중이다. */
  paused(): boolean;
  /** Mac 이 깨어 팀이 일할 수 있었던 때의 시작(openers.ts awake). */
  awake(now: number): number;
  /** 턴이 돌거나 세션을 띄우는 중이다. */
  busy(member: Member): boolean;
  /** 턴은 끝났지만 CLI 가 띄운 프로그램이 돌고 있다. */
  lingers(member: Member): boolean;
  /** 서버에 맡긴 일(run 의 job)을 맡긴 실행들. */
  jobs(memberId: string): (string | null)[];
  /** 사용 한도·인터넷 장애·직접 조작·잠재우기로 지금 넣을 수 없다. */
  held(member: Member): boolean;
  /** 지시를 넣지 않고 넣을 수 있는지만 본다. 안 되면 던진다. */
  check(projectId: string, memberRef: string, input: SavedAssign, by: Member): void;
  /** queued 는 지시를 적는 거래 안에서 부른다. */
  assign(projectId: string, memberRef: string, input: SavedAssign & { queued: (deliveryId: string) => void }, by: Member): Promise<unknown>;
  pump(memberId: string): Promise<void>;
}

const refuse = (code: ErrorCode, text: string = ERROR_CODES[code].ko): never => { throw new ApiError(400, text, code); };
const said = (ends: readonly (string | null)[]): string | null => ends.includes("막힘") ? "막혔다고 보고했습니다" : ends.includes("완료") ? "완료를 보고했습니다" : null;
const meets = (a: Iterable<string>, b: ReadonlySet<string>): boolean => { for (const id of a) if (b.has(id)) return true; return false; };

/** until 의 시각(ms). HH:MM 은 이 시간대의 다음 그 시각, 날짜까지 적으면 그때다. */
export function parseUntil(text: string, now: number, zone: string): number {
  const said = text.trim(), clock = said.replace(/^(\d):/, "0$1:"), wall = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)(?::00)?$/.exec(said);
  let at = NaN;
  if (isTime(clock)) {
    const today = localAt(now, zone).date;
    at = zonedToUtc(today, clock, zone);
    if (at <= now) at = zonedToUtc(addDays(today, 1), clock, zone);
    if (at - now > NEXT_MAX_MS) refuse("wait_time_invalid", `이미 지난 시각입니다: ${said}(지금 ${stampText(now, zone)}). 내일이면 날짜까지 적으세요`);
  } else if (wall && isDate(wall[1]!) && isTime(wall[2]!)) at = zonedToUtc(wall[1]!, wall[2]!, zone);
  else if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(said)) at = Date.parse(said);
  if (Number.isNaN(at)) refuse("wait_time_invalid", `until 은 21:30 이나 2026-12-31T09:00 처럼 적으세요: ${said}`);
  if (at <= now) refuse("wait_time_invalid", `이미 지난 시각입니다: ${said}(지금 ${stampText(now, zone)})`);
  if (at - now > UNTIL_MAX_MS) refuse("wait_time_invalid", `until 은 14일 안이어야 합니다: ${said}`);
  return at;
}

/** 직원 세션이 도구 목록을 받아 갔다. wait 칸을 처음 받은 때를 적는다: 그 칸이 없는 세션이 말로만 기다린다고 적은 것은 잊힌 일로 보지 않는다. */
export function noteWaitTool(store: Store, member: Member, tools: readonly { name: string; inputSchema: Record<string, unknown> }[]): void {
  if (member.kind === "worker" && "wait" in ((tools.find(t => t.name === "post")?.inputSchema.properties as object | undefined) ?? {})) noteOffered(store, member.id, Date.now());
}

// ---- 잊힌 일의 기록. at 으로 지난 때를 넣으면 그때의 답이 나온다(지난 기록에 되돌려 볼 때 같은 것을 쓴다) ----
export interface Unreported { memberId: string; projectId: string; requestId: string; summary: string; deliveryId: string; text: string; deliveredAt: string }
// CROSS JOIN 은 읽는 차례를 요청 먼저로 묶는다: 그대로 두면 전한 전달을 모두 훑어 지난 기록에서 22ms 걸렸다(이렇게는 0.3ms).
/** 열린 요청의 지시를 받고 그 뒤 완료·막힘을 한 번도 보고하지 않은 팀장. 사람마다 마지막에 받은 지시 하나. */
export function unreportedWork(db: Database, at: number): Unreported[] {
  const list = db.query<Unreported, [string]>(`SELECT l.member_id AS memberId, r.project_id AS projectId, r.id AS requestId, r.summary, d.id AS deliveryId, d.text, d.delivered_at AS deliveredAt
    FROM owner_requests r CROSS JOIN owner_request_links l ON l.request_id = r.id CROSS JOIN deliveries d ON d.id = l.delivery_id
    WHERE (r.stage IN ('accepted','assigned','in_progress') OR r.stage_at > ?1) AND (l.reported_kind IS NULL OR l.reported_at > ?1) AND d.status = 'delivered' AND d.delivered_at <= ?1
      AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.project_id = r.project_id AND m.member_id = l.member_id AND m.mine = 0 AND m.kind IN ('완료','막힘') AND m.at > d.delivered_at AND m.at <= ?1)
    ORDER BY d.delivered_at DESC`).all(new Date(at).toISOString());
  const seen = new Set<string>();
  return list.filter(one => !seen.has(one.memberId) && !!seen.add(one.memberId));
}
/** 그 사람이 마지막으로 움직인 때: 턴의 시작과 끝(스스로 깬 턴 포함), 쓴 글, 받은 지시. PM 이나 다른 팀장의 움직임은 세지 않는다. */
export function lastMoved(db: Database, work: Pick<Unreported, "memberId" | "projectId">, at: number): number {
  const iso = new Date(at).toISOString();
  const latest = (sql: string, ...args: string[]) => Date.parse(db.query<{ at: string | null }, string[]>(sql).get(...args)?.at ?? "") || 0;
  return Math.max(
    latest("SELECT MAX(at) AS at FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at <= ?", work.projectId, work.memberId, iso),
    latest("SELECT MAX(created_at) AS at FROM execution_journal WHERE member_id = ? AND created_at <= ?", work.memberId, iso),
    latest("SELECT MAX(ended_at) AS at FROM execution_journal WHERE member_id = ? AND ended_at <= ?", work.memberId, iso),
    latest("SELECT at FROM activity WHERE member_id = ? AND kind IN ('turn_end','error') AND at <= ? ORDER BY id DESC LIMIT 1", work.memberId, iso),
    latest("SELECT MAX(delivered_at) AS at FROM deliveries WHERE member_id = ? AND wake = 1 AND delivered_at <= ?", work.memberId, iso));
}

/** since: 쉬기 시작한 때(대표를 기다렸으면 답이 온 때). key: 같은 멈춤인지 가른다. 답이 온 뒤 다시 잊히면 새 멈춤이다. */
interface Stalled { work: Unreported; member: Member; since: number; key: string }

export class Waits {
  /** 시험이 바꾼다. */
  now: () => number = () => Date.now();
  zone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  private port: WaitsPort | null = null;
  /** 앞사람의 일이 끝난 것으로 보이기 시작한 때. 메모리에만 둔다: 다시 뜨면 그때부터 새로 센다. */
  private readonly since = new Map<string, { held: boolean; at: number }>();
  private ticking = false;
  private readonly heldWork: HoldWatch;
  constructor(private readonly store: Store) { this.heldWork = new HoldWatch(store); }
  connect(port: WaitsPort): void { this.port = port; }

  /** 이 사람이 적어 둔 기다림을 쓰는가. */
  uses(member: Pick<Member, "projectId" | "origin">): boolean { return waitsReady.saved && member.origin !== "manual" && this.store.secretaryModeOn(member.projectId) && hasWaits(this.store); }

  // ---- 적기 ----
  /** 이어서 할 지시를 적어 둔다. PM 에게 줄 답을 돌려준다. */
  saveAssign(pm: Member, target: Member, input: SavedAssign, when: WaitArgs): string {
    const port = this.port;
    if (!port || !this.uses(target)) throw new ApiError(409, "지금은 지시를 적어 둘 수 없습니다. when 없이 맡기세요", "wait_condition_needed");
    if (!when.after?.trim() && !when.until?.trim()) refuse("wait_condition_needed", "언제 넣을지 적으세요: after(그 팀장의 지금 일이 끝나면)나 until(그 시각에)");
    const { after, untilAt } = this.condition(target, when, AFTER_MS);
    // 때가 됐을 때는 PM 의 턴이 없어 어느 요청의 일인지 알 수 없다. 지금 정한다.
    let requestId = input.requestId?.trim().replace(/^#/, "") || null;
    if (!requestId) {
      const ids = turnRequestIds(this.store, pm, input.text), own = ids.length ? ids : this.openWork(target);
      if (own.length > 1) refuse("wait_request_needed", `${ids.length ? "이 턴에 요청이" : `${josa(target.name, "이")} 맡은 요청이`} 여럿입니다: ${own.map(id => `#${id}`).join(", ")}. request_id 를 넣으세요`);
      requestId = own.length === 1 ? own[0]! : null;
    }
    const saved: SavedAssign = { ...input, requestId };
    port.check(target.projectId, target.handle, saved, pm);
    const id = insertWait(this.store, { projectId: target.projectId, memberId: target.id, kind: "assign", byId: pm.id, requestId, input: saved, reason: clipLine(input.text.split("\n")[0]!, 80), after, untilAt }, this.now());
    if (requestId) secretaryBook(this.store).touch(requestId);
    return `적어 두었습니다. ${this.whenText({ after, untilAt })} 서버가 넣습니다. 다시 챙기지 않아도 됩니다${requestId ? ` · 요청 #${requestId}` : ""} · 거둘 때는 withdraw ${id}`;
  }
  /** 아직 넣지 않은 지시를 거둔다. */
  withdraw(pm: Member, id: string): void {
    const wait = findWaits(this.store, "id = ? AND kind = 'assign'", id)[0];
    if (!wait || wait.projectId !== pm.projectId) throw new ApiError(404, `적어 둔 지시를 찾을 수 없습니다: ${id}`, "delivery_not_found");
    if (!this.end(wait, "cancelled", this.now())) throw new ApiError(409, "이미 넣었거나 거둔 지시입니다", "instruction_started");
  }
  /** 이 팀장에게 적어 둔 지시가 있으면 PM 이 다시 맡길 때 함께 보이는 줄. */
  savedLines(memberId: string): string[] {
    return waitingFor(this.store, [memberId]).filter(w => w.kind === "assign").map(w => `이 팀장에게 적어 둔 지시가 있습니다: ${bracketed(w.reason)}(${this.whenText(w)} 넣음). 필요 없어졌으면 withdraw ${w.id}`);
  }

  /** post 의 wait 를 확인한다. 글을 남기기 전에 부른다. */
  planSelf(member: Member, wait: SelfWaitArgs): SelfPlan {
    const { after, untilAt } = this.condition(member, wait, AFTER_MS);
    return { reason: clipLine(wait.for, 120), after, untilAt: after || wait.until?.trim() ? untilAt : null };
  }
  /** 기다리는 까닭을 적는다(글을 남기는 거래 안). 같은 일로 앞서 적은 것은 갈음한다. */
  saveSelf(member: Member, plan: SelfPlan): string {
    const runs = this.current(member.id), requests = openRequestsOf(this.store, member.projectId, chainDeliveryIds(this.store, member.id, runs)), turns = this.turnsOf(runs), now = this.now();
    this.cancelSelf(member);
    const again = findWaits(this.store, "state = 'done' AND kind = 'self' AND member_id = ?", member.id).filter(w => vague(w) && w.turns.some(id => turns.includes(id))).length;
    const untilAt = plan.untilAt ?? now + SELF_MS * LONGER(again);
    insertWait(this.store, { projectId: member.projectId, memberId: member.id, kind: "self", requestId: requests.length === 1 ? requests[0]!.id : null, turns, reason: plan.reason, after: plan.after, untilAt }, now);
    for (const { id } of requests) secretaryBook(this.store).touch(id);
    return `기다리는 까닭을 적었습니다. ${this.whenText({ after: plan.after, untilAt })} 서버가 깨웁니다. 여기서 턴을 끝내도 됩니다`;
  }
  /** 이번 턴의 일로 적어 둔 기다림을 거둔다: 다시 적었거나 완료·막힘을 보고했다. */
  cancelSelf(member: Pick<Member, "id">): void {
    const mine = findWaits(this.store, "state = 'waiting' AND kind = 'self' AND member_id = ?", member.id);
    if (!mine.length) return;
    const now = chainDeliveryIds(this.store, member.id, this.current(member.id));
    for (const w of mine) if (meets(this.workOf(w), now)) this.end(w, "cancelled", this.now());
  }
  /** 이 실행의 일이 적어 둔 까닭으로 쉬고 있는가(보고 보완을 묻지 않는다). */
  holds(memberId: string, runId: string): boolean { return waitingFor(this.store, [memberId]).some(w => w.kind === "self" && w.turns.includes(runId)); }
  /** 끝내지 않은 지시가 있는데 까닭 없이 진행만 남겼을 때의 도구 답. */
  progressHint(member: Member): string | null {
    if (!this.uses(member) || member.kind !== "worker" || !this.port || this.port.jobs(member.id).length) return null;
    const runs = this.current(member.id);
    if (runs.some(run => this.holds(member.id, run.runId)) || !openRequestsOf(this.store, member.projectId, chainDeliveryIds(this.store, member.id, runs)).length) return null;
    return "기다리느라 여기서 턴을 끝낼 거면 wait 를 넣어 다시 남기세요. 때가 되면 서버가 깨웁니다";
  }
  /** 명부에 보이는 글. 없으면 null. */
  rosterText(memberId: string): string | null {
    return waitingFor(this.store, [memberId]).map(w => w.kind === "self" ? `기다림: ${w.reason}(${this.whenText(w)} 서버가 깨움)` : `적어 둔 지시: ${w.reason}(${this.whenText(w)} 넣음)`).join(" · ") || null;
  }

  /** 기다림을 끝낸다. 보류로 보이던 일이 달라지므로 그 요청의 '바뀐 때'를 올려 앱이 다시 읽게 한다. */
  private end(w: MemberWait, state: "done" | "cancelled" | "handed", now: number, deliveryId: string | null = null): boolean {
    if (!endWait(this.store, w.id, state, now, deliveryId)) return false;
    for (const id of new Set([...(w.requestId ? [w.requestId] : []), ...(w.kind === "self" ? openWorkRequests(this.store, w.memberId, this.workOf(w)) : [])])) secretaryBook(this.store).touch(id);
    return true;
  }
  private running(memberId: string): ExecutionJournal[] { return this.store.listPendingExecutions().filter(run => run.memberId === memberId); }
  /** 지금 글을 쓰는 실행. 뒤 작업이 끝나 스스로 돈 턴에는 실행 기록이 없어, 그 작업을 남긴 실행으로 본다(flows/secretary.ts reportedDeliveryIds 와 같다). */
  private current(memberId: string): ExecutionJournal[] { const runs = this.running(memberId); return runs.length ? runs : this.store.backgroundAwaitingRuns(memberId); }
  /** 이 실행들과, 이 실행들을 깨운 글이 잇는 앞 실행들. 거듭 기다려도 처음 지시까지 이어지게 모두 적는다(turn-chain.ts 는 여섯 번까지만 거슬러 오른다). */
  private turnsOf(runs: readonly ExecutionJournal[]): string[] {
    const before = runs.flatMap(run => run.deliveryIds).flatMap(id => { const d = this.store.getDelivery(id), source = d?.kind === "system" ? supplementSource(d.text) : null; return !d ? [] : source ? this.turnsOf(this.journals([source])) : wokenTurns(this.store, d); });
    const all = [...new Set([...before, ...runs.map(run => run.runId)])];
    return all.length > TURNS_MAX ? [all[0]!, ...all.slice(1 - TURNS_MAX)] : all;
  }
  private journals(runIds: readonly (string | null)[]): ExecutionJournal[] { return runIds.flatMap(id => (id && this.store.getExecutionJournal(id)) || []); }
  /** 그 기다림을 적은 일의 전달. */
  private workOf(w: MemberWait): Set<string> { return chainDeliveryIds(this.store, w.memberId, this.journals(w.turns)); }
  /** 이 팀장이 아직 끝을 보고하지 않은 열린 요청. */
  private openWork(member: Member): string[] {
    const book = secretaryBook(this.store);
    return [...new Set(this.store.db.query<{ id: string }, [string]>("SELECT request_id AS id FROM owner_request_links WHERE member_id = ? AND reported_kind IS NULL").all(member.id).map(row => row.id))]
      .filter(id => !CLOSED_STAGES.has(book.request(id)?.stage ?? "dropped"));
  }
  private condition(member: Member, args: WaitArgs, within: number): { after: WaitAfter | null; untilAt: number } {
    const now = this.now(), until = args.until?.trim(), ref = args.after?.trim();
    const untilAt = until ? parseUntil(until, now, this.zone()) : now + within;
    if (!ref) return { after: null, untilAt };
    const find = (name: string) => this.store.findMember(member.projectId, name);
    // 이름 뒤에 "팀장"을 붙여 적기도 한다. 이름이 정말 그렇게 끝나는 팀장이 먼저다.
    const other = find(ref) ?? find(ref.replace(/\s*팀장$/, "").trim() || ref);
    if (!other) throw new ApiError(404, `이 프로젝트에 없는 직원입니다: ${ref}`, "member_not_in_project");
    if (other.id === member.id) refuse("agent_self_target");
    if (other.kind !== "worker") refuse("wait_condition_needed", "after 에는 팀장 이름을 적으세요");
    const deliveryIds = this.inHand(other);
    if (!deliveryIds) refuse("wait_member_idle", `${josa(other.name, "은")} 이미 쉬고 있습니다. 바로 시작하거나 until 로 시각을 적으세요`);
    return { after: { memberId: other.id, name: other.name, deliveryIds: deliveryIds! }, untilAt };
  }
  /** 이 사람이 지금 들고 있는 지시. 아무 일도 없으면 null. */
  private inHand(member: Member): string[] | null {
    const { store } = this, jobs = this.port?.jobs(member.id) ?? [], waiting = store.listPending(member.id).filter(d => d.wake), asked = asksOwner(store, member.id), mine = waitingFor(store, [member.id]), self = mine.filter(w => w.kind === "self"), saved = mine.filter(w => w.kind === "assign");
    const runs = [...this.running(member.id), ...this.journals([...jobs, ...self.flatMap(w => w.turns)]), ...store.backgroundAwaitingRuns(member.id)];
    if (!runs.length && !jobs.length && !waiting.length && !asked && !mine.length && !(this.port && (this.port.busy(member) || this.port.lingers(member)))) return null;
    const given = (d: Delivery | null) => d?.kind === "instruction" || d?.kind === "user_message";
    // 이 사람도 적어 둔 지시를 기다리는 중이면 그 지시까지가 하던 일이다(줄줄이 쉬게 한 일이 한꺼번에 시작되지 않게).
    return [...[...new Set([...chainDeliveryIds(store, member.id, runs), ...waiting.map(d => d.id)])].filter(id => given(store.getDelivery(id))), ...saved.map(w => w.id)];
  }
  /** '맥 시험의 일이 끝나면(늦어도 12-30(수) 21:30)' · '12-30(수) 21:30에' */
  private whenText(w: Pick<MemberWait, "after" | "untilAt">): string {
    const at = w.untilAt === null ? "" : stampText(w.untilAt, this.zone());
    return w.after ? `${w.after.name}의 일이 끝나면(늦어도 ${at})` : `${at}에`;
  }

  // ---- 틱 ----
  async tick(): Promise<void> {
    const port = this.port;
    if (!port || this.ticking || port.paused()) return;
    // 기다리는 날이 지난 항목처럼 저절로 풀리는 보류는 적어 둔 기다림이 없어도 본다.
    this.heldWork.tick(this.now());
    if (!waitsReady.saved || !hasWaits(this.store)) return;
    this.ticking = true;
    try {
      // 지시를 먼저 본다: 같은 때에 풀린 지시와 까닭이 한 사람을 두 번 깨우지 않게.
      const now = this.now(), awake = port.awake(now), open = findWaits(this.store, "state = 'waiting' AND kind IN ('assign','self')").sort((a, b) => a.kind.localeCompare(b.kind));
      for (const w of open) try { await this.look(port, w, now, awake); } catch (e) { console.warn(`[waits] ${w.id}: 적어 둔 기다림을 보지 못했습니다:`, (e as Error).message); }
      const ids = new Set(open.map(w => w.id));
      for (const id of this.since.keys()) if (!ids.has(id)) this.since.delete(id);
      if (waitsReady.stalled) this.remind(port, now, awake);
    } finally { this.ticking = false; }
  }
  private live(projectId: string): boolean {
    const project = this.store.getProject(projectId);
    return !!project && !project.archived && project.runnerEnabled && this.store.secretaryModeOn(projectId);
  }

  private async look(port: WaitsPort, seen: MemberWait, now: number, awake: number): Promise<void> {
    // 앞의 것을 보는 사이 거뒀거나 다른 지시가 갈음했을 수 있다.
    const w = findWaits(this.store, "id = ? AND state = 'waiting'", seen.id)[0];
    if (!w || !this.live(w.projectId)) return;
    const { store } = this, member = store.getMember(w.memberId), saved = w.kind === "assign" ? w.input as SavedAssign : null, stage = w.requestId ? secretaryBook(store).request(w.requestId)?.stage ?? "dropped" : null;
    if (!member) { if (saved) this.hand(port, w, "그 팀장이 닫혔습니다", now); else this.end(w, "cancelled", now); return; }
    if (stage && CLOSED_STAGES.has(stage) && !(stage === "dropped" && isCleanupTask(saved?.text))) {
      // 끝난 요청에 이을 지시가 남아 있었다. 말없이 버리지 않고 PM 이 정하게 한다.
      if (saved && stage === "done") this.hand(port, w, "그 요청은 이미 끝났습니다", now); else this.end(w, "cancelled", now);
      return;
    }
    const how = this.met(port, w, now, awake);
    if (!how) return;
    // 0.5.1: 대표가 나중으로 미룬 일이면 때가 돼도 시작시키지 않는다. 다시 시작하라고 하면 그때가 지금으로 당겨진다. 미루지 않은 일과 섞인 지시는 그대로 넣을 수 없어 PM 이 정한다.
    const later = heldWait(store, w);
    if (later.all) return;
    if (saved && later.names.length) return this.hand(port, w, `대표가 나중으로 미룬 일이 섞여 있습니다: ${later.names.join(", ")}. 그 일을 빼고 다시 맡기세요`, now);
    if (!w.metAt) { stampWait(store, w.id, "met_at", now); w.metAt = now; }
    if (saved) return this.release(port, w, member, saved, how, now);
    // 하던 턴이 있으면 끝나기를 기다린다. 때가 된 뒤 그 일로 이미 움직였으면 깨우지 않는다.
    if (port.busy(member)) return;
    // 때를 적지 않은 기다림이면 PM 이 정한 때가 앞선다: PM 이 쉬게 한 일을 두 시간 만에 깨우지 않는다.
    if (vague(w) && w.requestId && waitingFor(store, [member.id]).some(other => other.kind === "assign" && other.requestId === w.requestId)) return;
    if (this.movedOn(w)) { this.end(w, "cancelled", now); return; }
    store.transaction(() => {
      const delivery = store.enqueue({ projectId: w.projectId, memberId: member.id, kind: "system", wake: true, refId: wakeTurnsRef(w.turns),
        text: formatSystem(`기다리던 때가 됐습니다: ${w.reason}. ${how}. 하던 일을 이어서 하세요. 이미 했으면 결과만 post 로 남기고, 아직이면 wait 를 다시 적으세요`) + heldLine(store, member.id, this.workOf(w)) });
      this.end(w, "done", now, delivery.id);
    });
    void port.pump(member.id).catch(e => console.warn(`[waits] ${w.id}: 깨우지 못했습니다:`, (e as Error).message));
  }
  /** 조건이 찼으면 어떻게 찼는지. */
  private met(port: WaitsPort, w: MemberWait, now: number, awake: number): string | null {
    const due = w.untilAt !== null && now >= w.untilAt;
    if (!w.after) return due ? "정한 시각이 됐습니다" : null;
    const end = this.ended(port, w.after, now);
    if (!end) this.since.delete(w.id);
    else {
      let was = this.since.get(w.id);
      if (!was || was.held !== end.held) this.since.set(w.id, was = { held: end.held, at: now });
      if (w.metAt || now - Math.max(was.at, awake) >= (end.held ? HELD_MS : SETTLED_MS)) return end.how;
    }
    return due ? `${w.after.name}의 일은 아직 끝나지 않았지만 정한 시각이 됐습니다` : w.metAt ? `${w.after.name}의 일이 끝났습니다` : null;
  }
  /** 앞사람의 일이 어떻게 끝났는가. 아직이면 null. */
  private ended(port: WaitsPort, after: WaitAfter, now: number): { how: string; held: boolean } | null {
    const { store } = this, member = store.getMember(after.memberId), who = josa(after.name, "이"), end = (how: string, held = false) => ({ how: `${who} ${how}`, held });
    if (!member) return end("닫혔습니다");
    // 앞사람에게 적어 둔 지시(wait_…)는 들어간 뒤의 전달로 본다. 아직이면 앞사람의 일도 끝나지 않았다.
    const saved = after.deliveryIds.filter(id => id.startsWith("wait_")).flatMap(id => findWaits(store, "id = ?", id)), later = saved.some(w => w.state === "waiting");
    const ids = [...after.deliveryIds.filter(id => !id.startsWith("wait_")), ...saved.flatMap(w => w.state === "done" && w.deliveryId ? [w.deliveryId] : [])];
    if (later) return null;
    if (member.status === "asleep") return end("잠들었습니다");
    const work = new Set(ids), jobs = port.jobs(member.id);
    const left = jobs.some(run => !run || meets(chainDeliveryIds(store, member.id, this.journals([run])), work)) || store.backgroundAwaitingRuns(member.id).some(run => meets(chainDeliveryIds(store, member.id, [run]), work));
    if (work.size && !left) {
      const ends = ids.map(id => this.outcome(member.id, id));
      if (ends.every(Boolean)) return end(said(ends) ?? "하던 일은 취소됐거나 거둬졌습니다");
    }
    if (member.status === "error" || port.held(member)) return end("오류나 사용 한도로 멈춰 있습니다", true);
    const rests = !jobs.length && !port.busy(member) && !this.behind(port, member, now) && !["working", "blocked"].includes(member.status) && !store.listPending(member.id).some(d => d.wake)
      && !asksOwner(store, member.id) && !waitingFor(store, [member.id]).some(w => w.kind === "self");
    // 여러 요청의 일을 한 턴에 보고하면 요청에는 붙지 않는다(noteTeamReport 의 unresolved). 그래도 보고는 했다.
    return rests ? end(said(ids.map(id => this.reported(member.id, id))) ?? "끝났다는 보고 없이 쉬고 있습니다") : null;
  }
  private outcome(memberId: string, deliveryId: string): "완료" | "막힘" | "closed" | null {
    const { store } = this, delivery = store.getDelivery(deliveryId), book = secretaryBook(store);
    if (!delivery || delivery.status === "failed") return "closed";
    const links = book.linksByDeliveries([deliveryId]).filter(link => link.memberId === memberId);
    if (links.length) {
      if (links.some(link => link.reportedKind === "막힘")) return "막힘";
      const left = links.filter(link => !link.reportedKind);
      return !left.length ? "완료" : left.every(link => CLOSED_STAGES.has(book.request(link.requestId)?.stage ?? "dropped")) ? "closed" : null;
    }
    return this.reported(memberId, deliveryId);
  }
  /** 그 글을 받은 뒤 처음 남긴 완료·막힘. */
  private reported(memberId: string, deliveryId: string): "완료" | "막힘" | null {
    const delivery = this.store.getDelivery(deliveryId);
    return !delivery?.deliveredAt ? null : this.store.db.query<{ kind: "완료" | "막힘" }, [string, string, string]>("SELECT kind FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND kind IN ('완료','막힘') AND at > ? ORDER BY at LIMIT 1").get(delivery.projectId, memberId, delivery.deliveredAt)?.kind ?? null;
  }
  private behind(port: WaitsPort, member: Member, now: number): boolean { return port.lingers(member) && now - lastMoved(this.store.db, { memberId: member.id, projectId: member.projectId }, now) < BEHIND_MS; }
  /** 때가 된 뒤 그 일로 이미 움직였는가: 그 일을 잇는 턴이나, 받은 글 없이 스스로 돈 턴이 있었다. 다른 지시의 턴은 세지 않는다. */
  private movedOn(w: MemberWait): boolean {
    const at = new Date(w.metAt!).toISOString(), work = this.workOf(w);
    const runs = this.journals(this.store.db.query<{ id: string }, [string, string]>("SELECT run_id AS id FROM execution_journal WHERE member_id = ? AND ended_at > ?").all(w.memberId, at).map(row => row.id));
    // 까닭을 적은 그 턴이 때를 넘겨 끝난 것은 움직인 것이 아니다. 이때 거두면 아무도 깨우지 않는다.
    if (runs.some(run => !w.turns.includes(run.runId) && meets(chainDeliveryIds(this.store, w.memberId, [run]), work))) return true;
    const ends = this.store.db.query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM activity WHERE member_id = ? AND kind = 'turn_end' AND at > ?").get(w.memberId, at)?.n ?? 0;
    return ends > runs.length;
  }

  private async release(port: WaitsPort, w: MemberWait, member: Member, saved: SavedAssign, how: string, now: number): Promise<void> {
    const pm = this.store.getConductor(w.projectId);
    if (!pm) return;
    // 같은 요청으로 이 사람이 적어 둔 기다림은 이 지시가 갈음한다. 따로 두면 같은 일로 두 번 깨운다.
    const same = findWaits(this.store, "state = 'waiting' AND kind = 'self' AND member_id = ? AND request_id = ?", member.id, w.requestId ?? "");
    const note = same.length ? `. 기다린다고 적은 일(${same.map(one => one.reason).join(", ")})도 이 지시로 이어 한다. 더 기다려야 하면 wait 를 다시 적는다` : "";
    try {
      // 줄에 넣은 데까지만 기다린다: 세션을 여는 데 오래 걸려도 다른 기다림을 막지 않는다.
      await new Promise<void>((done, fail) => {
        port.assign(w.projectId, member.handle, { ...saved, text: `${saved.text}\n\n기다리던 때가 돼 서버가 넣은 지시다: ${how}${note}`,
          queued: deliveryId => {
            if (!this.end(w, "done", now, deliveryId)) throw new Error("이미 끝난 기다림입니다");
            for (const one of same) this.end(one, "cancelled", now);
            this.store.afterCommit(done);
          } }, pm).then(() => done(), e => { fail(e); if (!findWaits(this.store, "id = ? AND state = 'waiting'", w.id).length) console.warn(`[waits] ${w.id}: 넣은 지시를 보내지 못했습니다:`, (e as Error).message); });
      });
    } catch (e) {
      // 지시가 이미 들어갔으면(그 뒤의 펌프가 실패) hand 의 endWait 가 거짓이라 아무 일도 하지 않는다.
      if (e instanceof ApiError) this.hand(port, w, e.message, now); else throw e;
    }
  }
  /** 넣지 못한 지시를 PM 에게 넘긴다. */
  private hand(port: WaitsPort, w: MemberWait, why: string, now: number): void {
    const { store } = this, pm = store.getConductor(w.projectId);
    if (!pm) return;
    const text = (w.input as SavedAssign | null)?.text ?? w.reason;
    store.transaction(() => {
      if (this.end(w, "handed", now)) store.enqueue({ projectId: w.projectId, memberId: pm.id, kind: "system", wake: true,
        text: formatSystem(`적어 둔 지시를 넣지 못했습니다(${why}): ${bracketed(clipLine(text, 200))}${w.requestId ? ` · 요청 #${w.requestId}` : ""}. 다른 팀장에게 맡기거나 owner_notify 로 막힘을 남기세요`) });
    });
    void port.pump(pm.id).catch(e => console.warn(`[waits] ${w.id}: PM 에게 넘기지 못했습니다:`, (e as Error).message));
  }

  // ---- 잊힌 일 ----
  /** 쉬고 있고, 끝났다는 보고도 기다리는 까닭도 없는 팀장. 얼마나 쉬었는지는 부르는 쪽이 본다. */
  private stalled(port: WaitsPort, now: number): Stalled[] {
    const { store } = this;
    return unreportedWork(store.db, now).flatMap(work => {
      const member = store.getMember(work.memberId);
      if (!member || member.kind !== "worker" || member.status !== "idle" || !this.uses(member) || !this.live(work.projectId)) return [];
      if (port.busy(member) || port.held(member) || port.jobs(member.id).length || this.behind(port, member, now) || store.listPending(member.id).some(d => d.wake) || waitingFor(store, [member.id]).length) return [];
      const movedAt = lastMoved(store.db, work, now), offered = offeredSince(store, member.id);
      // wait 칸을 받지 못한 세션의 턴에서 쉬기 시작했다: 적을 자리가 없었으니 잊힌 것인지 알 수 없다(지난 기록에서 이런 멈춤 17건 가운데 14건이 헛것이었다).
      if (offered === null || movedAt < offered || this.waitsOwner(work, member, movedAt) || heldIn(store, member.id, [work.deliveryId]).all) return [];
      // 대표가 미뤘다가 다시 시작시켰으면 그때부터 센다. 시작하자마자 잊힌 일로 뜨지 않게.
      const since = Math.max(movedAt, this.ownerDone(work, member, movedAt), resumedAt(store, member.id, work.deliveryId, work.requestId));
      return [{ work, member, since, key: String(since) }];
    });
  }
  /** 마지막으로 움직인 뒤 대표의 답이나 막힘이 풀린 때. 그때까지는 잊힌 것이 아니므로 거기서부터 두 시간을 센다. 없으면 0. */
  private ownerDone(work: Unreported, member: Member, movedAt: number): number {
    const { store } = this, after = new Date(movedAt).toISOString(), pm = store.getConductor(work.projectId), latest = (at: string | null | undefined) => Date.parse(at ?? "") || 0;
    const answered = store.db.query<{ projectId: string; memberId: string; createdAt: string; at: string }, [string, string, string]>(`SELECT project_id AS projectId, member_id AS memberId, created_at AS createdAt, COALESCE(answered_at, closed_at) AS at
      FROM decisions WHERE project_id = ? AND member_id IN (SELECT value FROM json_each(?)) AND COALESCE(answered_at, closed_at) > ?`).all(work.projectId, JSON.stringify([member.id, pm?.id ?? ""]), after)
      .filter(d => d.memberId === member.id || decisionRequestId(store, d) === work.requestId).map(d => latest(d.at));
    const did = store.db.query<{ at: string | null }, [string, string]>("SELECT MAX(done_at) AS at FROM todos WHERE member_id = ? AND done_at > ?").get(member.id, after)?.at;
    const until = this.dated(work, member).map(item => item.waitUntil).filter(day => !!day).sort().at(-1);
    return Math.max(0, ...answered, latest(did), latest(secretaryBook(store).request(work.requestId)?.stageAt), until ? zonedToUtc(addDays(until, 1), "00:00", this.zone()) : 0);
  }
  /** 이 사람이 맡은 열린 항목. 항목을 맡기지 않았으면 그 요청의 열린 항목 모두. */
  private dated(work: Unreported, member: Member) {
    const book = checksBook(this.store), open = book.items(work.requestId).filter(item => item.state === "open"), mine = open.filter(item => book.waiting(item.id).some(link => link.memberId === member.id));
    return mine.length ? mine : open;
  }
  /** 대표를 기다리거나, 기다리는 까닭이 다른 곳에 남아 있거나, 멈췄다는 말이 이미 비서에게 갔다. */
  private waitsOwner(work: Unreported, member: Member, movedAt: number): boolean {
    const { store } = this;
    if (ownerAwaited(store, { id: work.requestId, projectId: work.projectId }, [member.id])) return true;
    if (store.listTodos(work.projectId).some(todo => !todo.done && todo.memberId === member.id && todo.createdAt > work.deliveredAt)) return true;
    // 항목의 기다리는 날은 그날까지다([빈 항목] 줄과 같다). 날이 바뀌자마자가 아니라 그날이 지난 뒤부터 센다(ownerDone).
    const items = this.dated(work, member), today = localAt(this.now(), this.zone()).date;
    if (items.length && items.every(item => item.waitUntil && item.waitUntil >= today)) return true;
    return !!store.db.query("SELECT 1 FROM owner_digest_items WHERE kind = 'member_alert' AND ref_id = ? AND created_at > ? LIMIT 1").get(member.id, new Date(movedAt).toISOString());
  }

  private remind(port: WaitsPort, now: number, awake: number): void {
    const { store } = this, open = this.stalled(port, now), told = findWaits(store, "kind = 'stuck' AND state = 'waiting'");
    const same = (w: MemberWait) => open.find(one => one.member.id === w.memberId && one.key === w.reason);
    for (const w of told) {
      const one = same(w);
      if (!one) { endWait(store, w.id, "done", now); continue; }
      if (w.ownerToldAt || !w.deliveryId || !this.leftAlone(port, w, now, awake)) continue;
      // 같은 요청에서 여럿이 멈췄으면 대표에게는 한 줄만 간다.
      const said = !!w.requestId && findWaits(store, "kind = 'stuck' AND request_id = ? AND owner_told_at > ?", w.requestId, w.toldAt!).length > 0;
      store.transaction(() => {
        stampWait(store, w.id, "owner_told_at", now);
        if (!said) noteDigest(store, w.projectId, { kind: "member_alert", wake: true, refType: "member", refId: w.memberId, requestId: one.work.requestId,
          text: mustRender(textRef("digest.stalled_work", { request: clipLine(one.work.summary, 80), elapsed: elapsedText(now - one.since) }), "ko") });
      });
    }
    // 같은 사람이 같은 요청에서 다시 멈추면 더 오래 기다렸다 알린다.
    const before = (one: Stalled) => findWaits(store, "kind = 'stuck' AND member_id = ? AND request_id = ?", one.member.id, one.work.requestId).length;
    const fresh = open.filter(one => now - Math.max(one.since, awake) >= STALLED_MS * LONGER(before(one)) && !findWaits(store, "kind = 'stuck' AND member_id = ? AND reason = ?", one.member.id, one.key).length);
    for (const projectId of new Set(fresh.map(one => one.work.projectId))) {
      const pm = store.getConductor(projectId);
      // PM 이 한도로 멈춘 동안 쌓아 두면 풀린 뒤 묵은 글을 받는다. 풀리면 그때의 모습으로 알린다.
      if (!pm || port.held(pm) || findWaits(store, "kind = 'stuck' AND project_id = ? AND told_at > ?", projectId, now - AGAIN_MS).length) continue;
      const list = fresh.filter(one => one.work.projectId === projectId);
      const lines = list.slice(0, LISTED).map(one => `${one.member.name} ${bracketed(clipLine(instructionTask(one.work.text) ?? one.work.summary, 60))} 요청 #${one.work.requestId} ${elapsedText(now - one.since)}째 쉼${this.lastWords(one)}`);
      store.transaction(() => {
        const delivery = store.enqueue({ projectId, memberId: pm.id, kind: "system", wake: true,
          text: formatSystem(`멈춘 일 ${list.length}건: ${lines.join(" · ")}${list.length > LISTED ? ` · 그 밖에 ${list.length - LISTED}건` : ""}. 끝났다는 보고도 기다리는 까닭도 적혀 있지 않습니다. 마지막 글을 보고, 멈춘 것이면 지금 그 요청의 request_id 로 다시 맡기고, 기다리는 중이면 깨우지 말고 team_assign 의 when 으로 이어서 할 지시와 때를 적으세요. 끝났거나 막혔으면 owner_notify 로 남기세요. 그대로 두면 대표에게 멈춘 일로 전합니다`) });
        for (const one of list) insertWait(store, { projectId, memberId: one.member.id, kind: "stuck", requestId: one.work.requestId, reason: one.key, toldAt: now, deliveryId: delivery.id }, now);
      });
      void port.pump(pm.id).catch(e => console.warn(`[waits] ${projectId}: 멈춘 일을 알리지 못했습니다:`, (e as Error).message));
    }
  }
  /** 멈추기 전에 남긴 글의 제목. PM 이 기다리는 중인지 바로 가린다. */
  private lastWords(one: Stalled): string {
    const title = this.store.db.query<{ title: string }, [string, string]>("SELECT title FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 ORDER BY at DESC LIMIT 1").get(one.work.projectId, one.member.id)?.title;
    return title ? `(마지막 글: ${bracketed(clipLine(title, 80))})` : "";
  }
  /** PM 이 그 글을 받은 턴이 끝나고 30분이 지났는데, 그 요청으로 대표에게 남긴 말도 없다. */
  private leftAlone(port: WaitsPort, w: MemberWait, now: number, awake: number): boolean {
    const { store } = this, pm = store.getConductor(w.projectId);
    if (!pm || port.busy(pm) || port.held(pm)) return false;
    const ended = store.db.query<{ at: string | null }, [string, string]>("SELECT ended_at AS at FROM execution_journal WHERE member_id = ? AND instr(delivery_ids_json, ?) > 0 ORDER BY created_at DESC LIMIT 1").get(pm.id, `"${w.deliveryId}"`)?.at;
    if (!ended || now - Math.max(Date.parse(ended), awake) < AGAIN_MS) return false;
    return !w.requestId || !store.db.query("SELECT 1 FROM owner_digest_items WHERE request_id = ? AND kind IN ('owner_notify','owner_quiet','request_done','request_blocked') AND created_at > ? LIMIT 1").get(w.requestId, new Date(w.toldAt!).toISOString());
  }
}

const services = new WeakMap<Database, Waits>();
/** 이 저장소의 하나. */
export function waits(store: Store): Waits {
  let one = services.get(store.db);
  if (!one) services.set(store.db, one = new Waits(store));
  return one;
}
