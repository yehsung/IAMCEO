// 0.3.4: 위젯과 실시간 표시를 때맞춰 새로 고친다. 등록된 토큰이 있을 때만 재고 보낸다: 없으면 타이머도 없다.
//
// - 일 상태가 바뀌면 10초로 묶는다. 숫자(CPU·메모리·저장 공간)만 바뀌면 60초에 한 번까지, 눈에 띄게 바뀐 때만.
// - 바뀐 것이 없어도 5분마다 한 번 보낸다: stale-date(10분)를 미루지 않으면 멀쩡한 값이 '끊김'으로 흐려진다.
// - 보낼 까닭이 있거나 60초 차례가 됐을 때만 잰다: 일 이벤트가 이어져도 명령을 10초마다 돌리지 않는다.
// - 우선순위 10 은 새 결재와 시작뿐이다(10 은 시간당 예산에 든다). 같은 것이 사라졌다 다시 나와도 5분 안에는 한 번만.
// - push 로 여는 시작은 알림이 함께 뜬다. 그래서 조용해도 60분은 두고, 일이 1분 넘게 이어질 때만, 드물게 연다.
import type { Glance, GlanceActivityState, GlancePushKind, GlancePushRegisterReq, GlancePushRegisterResult, GlanceWork } from "../../shared/glance.ts";
import { GLANCE_ACTIVITY_ITEM_LIMIT, GLANCE_PUSH_KINDS, glanceActivityState } from "../../shared/glance.ts";
import type { PushEnvironment } from "../../shared/push.ts";
import type { TextLang } from "../../shared/server-text.ts";
import type { WsEvent } from "../../shared/types.ts";
import type { GlanceWorkRead } from "../glance.ts";
import type { APNsResult } from "./apns.ts";
import { activityEndBody, activityStartBody, activityUpdateBody, widgetPushBody } from "./glance-sender.ts";
import type { GlancePush, GlanceSender } from "./glance-sender.ts";
import { ACTIVITY_LIFETIME_MS } from "./glance-store.ts";
import type { GlanceSubscription, GlanceSubscriptions } from "./glance-store.ts";

const SECOND = 1_000, MINUTE = 60_000, HOUR = 60 * MINUTE;
export const GLANCE_TIMING = Object.freeze({
  bundleMs: 10 * SECOND, numbersMs: MINUTE, keepAliveMs: 5 * MINUTE, staleMs: 10 * MINUTE,
  /** 타이머가 조금 이르게 울리거나 앞 기기의 보내기에 밀려도 한 차례를 거르지 않는 여유. */
  slackMs: 5 * SECOND,
  quietEndMs: HOUR, renewMs: ACTIVITY_LIFETIME_MS - 15 * MINUTE,
  startWorkMs: MINUTE, startGapMs: HOUR, startsPerDay: 6, dismissedMs: 4 * HOUR,
  widgetWaitingMs: 2 * MINUTE, widgetGapMs: 10 * MINUTE,
  urgentGapMs: 5 * MINUTE,
  retryMs: MINUTE, brokenMs: 10 * MINUTE,
});
const T = GLANCE_TIMING;
const WORK_EVENTS: ReadonlySet<WsEvent["type"]> = new Set(["projects", "project", "member", "member_removed", "decision"]);
const LIVE_KINDS: readonly GlancePushKind[] = ["activity", "activity_start"];

export interface GlancePusherDeps {
  subscriptions: GlanceSubscriptions;
  sender: Pick<GlanceSender, "available" | "send" | "close">;
  work: () => GlanceWorkRead;
  read: () => Promise<Glance>;
  serverId: () => string;
  /** 서버가 아직 상태를 되살리는 중이면 거짓: 그때의 상태로 보내지 않는다. */
  ready?: () => boolean;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}
interface Memory {
  sentAt: number | null; state: GlanceActivityState | null; workKey: string | null;
  /** 재는 값을 마지막으로 읽은 때(보내지 않았어도). */
  measuredAt: number | null;
  /** 이미 알린 답할 것. 아직 보낸 적이 없으면 null(서버를 다시 띄운 뒤 옛 결재를 새것으로 보지 않는다). */
  waiting: ReadonlySet<string> | null;
  /** 답할 것마다 우선순위 10 을 쓴 때. */
  urgentAt: Map<string, number>;
  holdUntil: number;
}
interface Farewell { row: GlanceSubscription; attempts: number; at: number }

/** 숫자가 눈에 띄게 바뀌었나(CPU 5%, 메모리 2%, 저장 공간 전체의 1%, 압박 단계). */
export function numbersMoved(before: GlanceActivityState, after: GlanceActivityState): boolean {
  const moved = (a: number | null, b: number | null, by: number) => a === null || b === null ? a !== b : Math.abs(a - b) >= by;
  return moved(before.cpuPct, after.cpuPct, 5) || moved(before.memPct, after.memPct, 2) || before.memPressure !== after.memPressure ||
    moved(before.diskFreeBytes, after.diskFreeBytes, Math.max(1, (after.diskTotalBytes ?? 0) / 100));
}
/** 실시간 표시에 보이는 일 상태. 재지 않고 견준다. */
function activityWorkKey(work: GlanceWork): string {
  return JSON.stringify([work.working, work.waiting, work.blocked, work.resting, work.headline,
    work.items.slice(0, GLANCE_ACTIVITY_ITEM_LIMIT).map(item => [item.id, item.state, item.name, item.doing]), ...(work.more ? [work.more] : [])]);
}

export class GlancePusher {
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly memory = new Map<string, Memory>();
  private farewells: Farewell[] = [];
  private readonly warned = new Set<string>();
  private subscribed = false;
  private workingSince: number | null = null;
  private quietSince: number | null = null;
  private due: number | null = null;
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private unsubscribe: (() => void) | null = null;
  private closed = false;

  constructor(private readonly deps: GlancePusherDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((run, ms) => { const timer = setTimeout(run, ms); timer.unref?.(); return timer; });
    this.clearTimer = deps.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** 이 서버가 직접 보낼 수 있는가(capabilities.glancePush). environment 를 주면 그 환경만. */
  available(environment?: PushEnvironment): boolean {
    const environments: readonly PushEnvironment[] = environment ? [environment] : ["production", "sandbox"];
    return !this.closed && environments.some(one => this.deps.sender.available(one)) && this.deps.subscriptions.ready();
  }
  start(bus: { subscribe(listener: (event: WsEvent) => void): () => void }): void {
    if (this.closed || this.unsubscribe) return;
    this.unsubscribe = bus.subscribe(event => { if (this.subscribed && WORK_EVENTS.has(event.type)) this.schedule(this.now() + T.bundleMs); });
    if (!this.available()) return;
    this.subscribed = this.deps.subscriptions.list().length > 0;
    if (this.subscribed) this.schedule(this.now() + T.bundleMs);
  }
  register(request: GlancePushRegisterReq, language: TextLang | null, authDeviceId: string | null): GlancePushRegisterResult {
    const { superseded, replaced } = this.deps.subscriptions.register(request, language, authDeviceId);
    if (superseded) return { state: "superseded" };
    if (replaced) this.farewell([replaced]);
    this.subscribed = true;
    this.schedule(this.now() + T.bundleMs);
    return { state: "registered" };
  }
  /** kind: 없으면 그 기기의 것 모두, live 면 실시간 표시의 둘. */
  remove(deviceId: string, kind: GlancePushKind | "live" | null, activityId: string | null): number {
    const kinds = kind === null ? GLANCE_PUSH_KINDS : kind === "live" ? LIVE_KINDS : [kind];
    return this.deps.subscriptions.remove(deviceId, kinds, activityId, T.dismissedMs);
  }
  /** 기기를 끊었거나 접속 코드를 바꿨다(sharedCode). 그 등록을 지우고, 떠 있던 활동은 내용을 비워 바로 끝낸다. */
  accessRevoked(sharedCode = false): void {
    if (this.closed || !this.deps.subscriptions.ready()) return;
    this.farewell(this.deps.subscriptions.removeRevoked(sharedCode));
  }

  private farewell(rows: readonly GlanceSubscription[]): void {
    const now = this.now(), activities = rows.filter(row => row.kind === "activity");
    if (!activities.length) return;
    this.farewells.push(...activities.map(row => ({ row, attempts: 0, at: now })));
    this.schedule(now);
  }
  private schedule(at: number): void {
    if (this.closed || (this.due !== null && this.due <= at)) return;
    this.due = at;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => { this.timer = null; void this.tick(); }, Math.max(0, at - this.now()));
  }
  /** 때가 된 일을 한 번 한다. 겹쳐 돌지 않는다. */
  tick(): Promise<void> {
    if (this.running) return this.running.then(() => this.tick());
    if (this.closed) return Promise.resolve();
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    this.due = null;
    this.running = this.run().catch(error => {
      // 저장소·재기 오류의 원문에는 토큰이 섞일 수 있다. 이름만 남긴다.
      this.warn("run", error instanceof Error ? error.name : "unknown");
      if (this.subscribed) this.schedule(this.now() + T.brokenMs);
    }).finally(() => { this.running = null; });
    return this.running;
  }

  private async run(): Promise<void> {
    if (this.deps.ready?.() === false) { this.schedule(this.now() + T.bundleMs); return; }
    const { subscriptions } = this.deps;
    this.farewell(subscriptions.removeRevoked());
    subscriptions.prune();
    await this.sendFarewells();
    if (this.closed) return;
    const rows = subscriptions.list();
    this.subscribed = rows.length > 0;
    const known = new Set(rows.map(key));
    for (const one of this.memory.keys()) if (!known.has(one)) this.memory.delete(one);
    if (!rows.length) { this.workingSince = this.quietSince = null; return; }

    const now = this.now(), current = this.deps.work(), { work } = current;
    this.workingSince = work.working > 0 ? this.workingSince ?? now : null;
    this.quietSince = work.working > 0 || work.waiting > 0 ? null : this.quietSince ?? now;
    let glance: Promise<Glance> | null = null;
    // 재는 값은 실시간 표시가 있을 때만 읽는다. 위젯은 스스로 다시 읽는다.
    const read = () => glance ??= this.deps.read();
    for (const row of rows) {
      if (this.closed) return;
      if (!this.deps.sender.available(row.environment)) continue;
      const memory = this.remember(row);
      if (memory.holdUntil > now) { this.schedule(memory.holdUntil); continue; }
      if (row.kind === "widget") await this.widget(row, memory, current);
      else if (row.kind === "activity") await this.activity(row, memory, current, rows.find(one => one.kind === "activity_start" && one.deviceId === row.deviceId) ?? null, read);
      else if (!rows.some(one => one.kind === "activity" && one.deviceId === row.deviceId)) await this.open(row, read);
    }
  }
  private remember(row: GlanceSubscription): Memory {
    let memory = this.memory.get(key(row));
    if (!memory) this.memory.set(key(row), memory = { sentAt: null, state: null, workKey: null, measuredAt: null, waiting: null, urgentAt: new Map(), holdUntil: 0 });
    return memory;
  }

  /** 끝내기. 닿았는지 모르면 1분부터 간격을 두 배씩(1시간까지) 벌려, 시스템이 스스로 끝낼 때까지 다시 보낸다: 여러 번 닿아도 해가 없다. */
  private async sendFarewells(): Promise<void> {
    if (!this.farewells.length) return;
    // 그 사이 앱이 같은 활동을 다시 등록했으면(접속 코드를 바꾼 뒤 다시 연결) 끝내지 않는다.
    const again = new Set(this.deps.subscriptions.list().filter(row => row.kind === "activity").map(row => row.token));
    const batch = this.farewells.filter(one => !again.has(one.row.token));
    this.farewells = [];
    for (const farewell of batch) {
      const { row, attempts } = farewell, now = this.now();
      if (farewell.at > now) { this.farewells.push(farewell); this.schedule(farewell.at); continue; }
      const result = await this.deliver(row, "liveactivity", 5, activityEndBody(emptyState(now), now), now + HOUR);
      if (result.state === "accepted" || result.state === "invalid" || result.state === "failed") continue;
      const at = Math.max(result.retryAt ?? 0, this.now() + Math.min(T.retryMs * 2 ** attempts, HOUR));
      if (at >= row.activityStartedAt! + ACTIVITY_LIFETIME_MS) continue;
      this.farewells.push({ row, attempts: attempts + 1, at });
      this.schedule(at);
    }
  }

  private async widget(row: GlanceSubscription, memory: Memory, { work, waitingIds }: GlanceWorkRead): Promise<void> {
    const now = this.now(), workKey = JSON.stringify([work.working, work.waiting, work.blocked, waitingIds]);
    if (memory.workKey === null) { memory.workKey = workKey; memory.waiting = new Set(waitingIds); return; }
    if (memory.workKey === workKey) return;
    const at = (memory.sentAt ?? -Infinity) + (isNewWaiting(memory, waitingIds) ? T.widgetWaitingMs : T.widgetGapMs);
    if (at > now) { this.schedule(at); return; }
    const result = await this.deliver(row, "widgets", 5, widgetPushBody(), now + HOUR);
    if (this.settle(row, memory, result)) { memory.sentAt = now; memory.workKey = workKey; memory.waiting = new Set(waitingIds); }
  }

  private async activity(row: GlanceSubscription, memory: Memory, { work, waitingIds }: GlanceWorkRead, opener: GlanceSubscription | null, read: () => Promise<Glance>): Promise<void> {
    // 재는 데 드는 시간(2초까지)이 다음 차례를 건너뛰게 하지 않도록, 간격은 이 차례의 시작 때로 센다.
    const now = this.now();
    const nextNumbers = (memory.measuredAt ?? now) + T.numbersMs;
    this.schedule(nextNumbers > now + T.slackMs ? nextNumbers : now + T.numbersMs);
    const old = now - row.activityStartedAt! >= T.renewMs;
    // 쉬는 동안 대표가 막 켠 활동은 켠 때부터 센다.
    if (old || (this.quietSince !== null && now - Math.max(this.quietSince, row.activityStartedAt!) >= T.quietEndMs)) {
      // 새것을 먼저 연다. 열지 못하고 다시 해 볼 만하면 옛것을 그대로 두고 1분 뒤에 다시 한다.
      if (old && opener && work.working > 0 && startsToday(opener, now) < T.startsPerDay && !await this.sendStart(opener, await read(), "renewed")) return;
      // 먼저 닫는다: 끝내기가 늦게 닿아도 새 활동을 또 열거나, 뒤늦은 410 을 사용자가 없앤 것으로 보지 않는다.
      this.deps.subscriptions.closeActivity(row);
      this.farewell([row]);
      return;
    }
    const sentAt = memory.sentAt ?? -Infinity, fresh = waitingIds.filter(id => !memory.waiting?.has(id));
    const changed = memory.state === null || fresh.length > 0 || memory.workKey !== activityWorkKey(work) || now - sentAt >= T.keepAliveMs - T.slackMs;
    if (!changed && now - (memory.measuredAt ?? -Infinity) < T.numbersMs - T.slackMs) return;
    if (now - sentAt < T.bundleMs) { this.schedule(sentAt + T.bundleMs); return; }
    const glance = await read(), state = glanceActivityState(glance);
    memory.measuredAt = now;
    if (!changed && !numbersMoved(memory.state!, state)) return;
    const urgent = memory.waiting !== null && fresh.some(id => now - (memory.urgentAt.get(id) ?? -Infinity) >= T.urgentGapMs), staleAt = now + T.staleMs;
    const result = await this.deliver(row, "liveactivity", urgent ? 10 : 5, activityUpdateBody(state, now, staleAt), staleAt);
    if (!this.settle(row, memory, result)) return;
    for (const [id, at] of memory.urgentAt) if (now - at >= T.urgentGapMs) memory.urgentAt.delete(id);
    if (urgent) for (const id of fresh) memory.urgentAt.set(id, now);
    // 보낸 것은 재면서 다시 읽은 일 상태다. 그 사이 바뀌었으면 다음 차례에 견준다.
    memory.sentAt = now; memory.state = state; memory.workKey = activityWorkKey(glance.work); memory.waiting = new Set(waitingIds);
  }

  /** 떠 있는 활동이 없다. 일이 이어지고 있으면 push 로 연다. */
  private async open(row: GlanceSubscription, read: () => Promise<Glance>): Promise<void> {
    const now = this.now();
    if (this.workingSince === null || startsToday(row, now) >= T.startsPerDay) return;
    const at = Math.max(this.workingSince + T.startWorkMs, (row.startLog.at(-1) ?? -Infinity) + T.startGapMs, row.startAfter ?? 0);
    if (at > now) { this.schedule(at); return; }
    await this.sendStart(row, await read(), "started");
  }
  /** 거짓이면 아직 열지 못했고 다시 해 볼 만하다. 결과를 모르면 연 것으로 친다(알림이 두 번 뜨지 않게). */
  private async sendStart(row: GlanceSubscription, glance: Glance, reason: "started" | "renewed"): Promise<boolean> {
    const now = this.now(), staleAt = now + T.staleMs, memory = this.remember(row);
    const attributes = { serverId: this.deps.serverId(), host: glance.host.name, startedAt: Math.floor(now / 1000) };
    const result = await this.deliver(row, "liveactivity", 10, activityStartBody(attributes, glanceActivityState(glance), row.language, reason, now, staleAt), staleAt);
    if (this.closed) return false;
    if (result.state === "accepted" || result.state === "unknown") { this.deps.subscriptions.recordStart(row, now); return true; }
    this.settle(row, memory, result);
    return result.state !== "retry";
  }

  private async deliver(row: GlanceSubscription, type: GlancePush["type"], priority: 5 | 10, body: string, expiresAt: number): Promise<APNsResult> {
    return this.deps.sender.send({ environment: row.environment, token: row.token, type, priority, body, expiresAt });
  }
  /** 닿았으면 참. 못 쓰는 토큰은 지우고, 그 밖의 실패는 쉬었다가 그때의 값으로 다시 보낸다. */
  private settle(row: GlanceSubscription, memory: Memory, result: APNsResult): boolean {
    if (this.closed) return false;
    if (result.state === "accepted") return true;
    if (result.state === "invalid") {
      // 활동의 토큰이 죽었다 = 사용자가 밀어서 없앴거나 시스템이 끝냈다. 곧바로 다시 띄우지 않는다.
      if (row.kind === "activity") this.deps.subscriptions.closeActivity(row, this.now() + T.dismissedMs);
      else this.deps.subscriptions.drop(row);
      return false;
    }
    const broken = result.state === "failed" || result.state === "unavailable";
    memory.holdUntil = Math.max(result.retryAt ?? 0, this.now() + (broken ? T.brokenMs : T.retryMs));
    if (broken) this.warn(row.kind, result.reason);
    this.schedule(memory.holdUntil);
    return false;
  }
  private warn(where: string, reason: string): void {
    const line = `[glance] 보내기 실패(${where}): ${reason}`;
    if (this.warned.has(line) || this.warned.size > 50) return;
    this.warned.add(line);
    console.warn(line);
  }
  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe?.();
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    // 연결을 닫으면 나가던 요청도 곧 끝난다.
    this.deps.sender.close();
    await this.running;
  }
}

function key(row: GlanceSubscription): string { return `${row.deviceId}:${row.kind}:${row.token}`; }
function isNewWaiting(memory: Memory, waitingIds: readonly string[]): boolean {
  return memory.waiting !== null && waitingIds.some(id => !memory.waiting!.has(id));
}
function startsToday(row: GlanceSubscription, now: number): number { return row.startLog.filter(at => now - at < 24 * HOUR).length; }
function emptyState(now: number): GlanceActivityState {
  return { observedAt: Math.floor(now / 1000), cpuPct: null, memPct: null, memPressure: null, diskFreeBytes: null, diskTotalBytes: null,
    working: 0, waiting: 0, blocked: 0, resting: 0, headline: null, items: [] };
}
