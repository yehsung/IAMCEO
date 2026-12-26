// 0.4.0(S3): 무거운 빌드 줄. 이 Mac 전체에서 빌드를 한 번에 정한 수만큼만, 낮은 우선순위로 돌린다. 명세는 0.4.0 의 2-3, 판정은 build-detect.ts.
//
// 흐름: 팀장의 CLI 가 명령을 돌리기 전에 훅(runner/build-hook.ts, runner/gemini-tool-hook.ts)이 묻는다(request) → 차례가 아니면 기다린다(wait) →
// 차례가 되면 명령 앞에 두 줄(prefix)을 붙여 준다. 그 셸이 자기 pid 를 파일에 적고, 서버는 그 셸이 살아 있는 동안만 자리를 쥔 것으로 본다.
//
// 지키는 것
// - 빌드를 못 하게 막지 않는다. 20분을 기다렸으면 그냥 시작하게 하고, 서버가 모르는 것은 통과시킨다. 도는 빌드를 멈추거나 죽이지 않는다.
// - 거절은 둘뿐이다: 지금 바로 줄 수 있는 새 글이 왔을 때(그 글을 받을 주 세션에 한 번만), 저장 공간이 위험할 때.
// - 줄은 메모리에 둔다. 도는 자리만 <run>/build/<표>.json·.pid 로 남겨 서버가 다시 떠도 되찾는다. 기다리던 훅은 스스로 다시 선다.
// - 꺼져 있으면(설정·능력 값) 묻는 훅에 늘 pass 를 준다. 파일도 타이머도 없다.
//
// 0.5.0: 차례를 정하는 규칙은 lane-rules.ts 다. 갈래가 셋이다: heavy(위의 빌드와 맡긴 일), mid(짧은 시험·형 검사, 혼자 도는 일이 있을 때만 선다),
// alone(도는 동안 다른 무거운 일이 없어야 하는 일, run 의 job 으로만 온다). 맡긴 일(run-jobs.ts)의 자리는 파일에 적지 않는다: 그쪽이 DB 로 되찾아 다시 선다.
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { BuildQueueState, BuildTicket, Member } from "../shared/types.ts";
import { BUILD_HOLD_MS, heavyBuild, midWork, RUN_HOLD_MS } from "./build-detect.ts";
import { ALONE_FLAG, LANE, laneDefaultOn, laneOrder, laneRoom, laneWidth, planLane, type LaneItem, type LaneKind, type LaneReason, type MacLoad, type MacSize } from "./lane-rules.ts";
import { recordMacJob, typicalMs } from "./mac-jobs.ts";
import type { MacMeter } from "./mac-load.ts";
import { systemProcesses, type ProcessTable } from "./process-tree.ts";
import { buildQueueOn, buildQueueSetting, readyNow, setBuildQueueDefault } from "./project-flow.ts";
import { shellQuote } from "./runner/bun-script.ts";
import { ApiError, type Store } from "./store.ts";
import { DISK_CRITICAL_BYTES, formatFree } from "./system-watch.ts";

export const BUILD_LIMITS = {
  /** 이만큼 기다렸으면 차례가 아니어도 시작하게 한다. 훅의 제한 시간보다 먼저 끝나야 자리 표시가 빠지지 않는다. */
  waitMs: LANE.waitMs,
  /** 한 번의 물음을 붙잡는 시간. */
  pollMs: 50_000,
  /** 자리를 받고 이 안에 셸이 시작하지 않으면 자리를 놓는다. 늦게라도 시작하면 그때부터 다시 센다. */
  startMs: 60_000, lateMs: 10 * 60_000,
  sweepMs: 5_000,
  /** 기다리는 일이 있는 동안의 살피는 사이. 앞의 일이 끝난 것을 빨리 안다. */
  quickMs: 1_000,
  /** 기다리던 훅이 이만큼 다시 묻지 않으면 끝난 것으로 본다. */
  lostMs: 15_000,
  /** 새 글이 왔는지 보는 사이. */
  checkMs: 2_000,
  /** 이보다 오래 기다린 것만 활동에 남긴다. */
  noteMs: 60_000,
  /** 이만큼 기다렸으면 아직 시작하지 못한 까닭을 활동에 남기고, 그 뒤에는 againTellMs 마다 다시 남긴다. */
  tellMs: LANE.longMs, againTellMs: 60 * 60_000,
  /** 셸이 이만큼 기다렸고 앞으로 longMs 넘게 더 기다릴 것을 기록으로 알면, 한 번 돌려보내며 run 에 맡기라고 알린다. */
  handMs: 45_000, longMs: 5 * 60_000,
  /** 기록이 없어 돌려보내지 못한 셸도 waitMs 를 다 기다리기 이만큼 앞서 한 번 돌려보낸다. 그냥 두면 기다리던 셸들이 상한에서 한꺼번에 시작한다. */
  lastMs: 30_000,
  /** 돌려보낸 명령이 이 안에 다시 오면 처음 선 때를 이어 주고 다시 돌려보내지 않는다. */
  againMs: 10 * 60_000,
} as const;
/** run 이 받는 명령의 최대 길이(agent-tools.ts). 이보다 길면 맡길 수 없으므로 돌려보내지 않는다. */
export const RUN_COMMAND_MAX = 2_000;

/** background 는 줄 세우기를 바꾸지 않는다: 백그라운드 빌드도 셸이 끝날 때까지 자리를 쥔다. */
export interface BuildRequest { command: string; cwd: string; toolUseId: string; background: boolean; /** 서브에이전트의 명령인가. 팀장에게 온 글을 받지 못하므로 새 글이 와도 거절하지 않는다. */ subagent?: boolean }
export interface BuildLanePort {
  store: Store;
  /** $IAMCEO_HOME/run */
  runDir: string;
  /** 남은 저장 공간. 모르면 null. */
  freeBytes(): number | null;
  /** 대표가 직접 쓴 글이나 급한 지시를 실은 턴인가. 먼저 하게 한다. */
  ownerTurn(memberId: string): boolean;
  /** 하던 턴에 지금 바로 끼울 글의 번호(Interjector.readyNow). 없으면 빈 줄이다. */
  readyNow(memberId: string): string[];
  /** 기다림이 끝났다. 그동안 진전이 없던 것을 멈춘 것으로 보지 않게 한다. */
  resumed(memberId: string): void;
  /** 이 팀장이 run 에 일을 맡길 수 있는가. 없으면 돌려보내지 않는다. */
  canHand?(memberId: string): boolean;
  /** 이 Mac 의 크기와 여유. 없으면 한 번에 하나다. */
  meter?: MacMeter;
  table?: ProcessTable;
  now?: () => number;
  limits?: Partial<Record<keyof typeof BUILD_LIMITS, number>>;
}

/** 맡긴 일의 자리(run-jobs.ts). 차례가 되면 onGrant 를 부르고, 끝나면 그쪽이 finish 를 부른다. */
export interface LaneJob { memberId: string; label: string; kind: "heavy" | "alone"; command: string; since: number; owner: boolean; onGrant: () => void; /** 서버가 다시 떠서 도는 것을 되찾았으면 시작한 때. */ startedAt?: number | null }
/** 자리를 놓을 때의 사실. */
export interface LaneFacts { waitedMs: number; ranMs: number | null; startedAt: number | null; since: number; overlapped: boolean; crowdedPct: number | null; typicalMs: number | null; /** 아직 시작하지 못한(시작했으면 마지막으로 기다린) 까닭. */ reason: LaneReason | null }

interface Entry {
  ticket: string; memberId: string; projectId: string | null; kind: LaneKind; label: string; holdMs: number; since: number;
  /** unstarted: 자리를 주었는데 셸이 시작하지 않아 놓았다. 자리로 세지 않는다. */
  state: "waiting" | "granted" | "running" | "unstarted";
  toolUseId: string | null;
  /** 켜 둔 프로그램(runs.ts)의 자리. 셸이 go 파일을 스스로 기다린다. */
  program: boolean;
  subagent: boolean;
  grantedAt: number | null; pid: number | null; started: string | null;
  asking: number; seenAt: number;
  typicalMs: number | null; reason: LaneReason | null;
  /** 다음에 까닭을 알릴 때. */
  tellAt: number;
  /** 최대 시간이 지나 판정에서 뺐다. 끝나는 것은 계속 본다(기록과 겹침). */
  out: boolean;
  /** 혼자 돌아야 하는 일이 다른 무거운 일과 함께 돌았다. */
  overlapped: boolean; crowdedPct: number | null;
  job: LaneJob | null;
  /** 돌려보낼 수 있는 명령이면 그 열쇠. */
  handKey: string | null;
  /** 팀장과 명령. 돌려보냈던 명령인지 안다. */
  commandKey: string | null;
}

export class BuildLane {
  private readonly entries = new Map<string, Entry>();
  private readonly table: ProcessTable;
  private readonly now: () => number;
  private readonly limits: Record<keyof typeof BUILD_LIMITS, number>;
  private readonly dir: string;
  /** 앱에 마지막으로 보인 기다림(팀장 → 글). */
  private shown = new Map<string, string>();
  /** 새 글이 왔다고 거절한 글(팀장마다 마지막 것). 어떤 까닭으로 그 글이 아직 들어가지 않았어도 같은 글로 빌드를 거듭 막지 않는다. */
  private readonly told = new Map<string, string[]>();
  private waiters: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping: Promise<void> | null = null;
  private closed = false;
  /** 돌려보낸 명령(팀장과 명령) → 처음 선 때. */
  private readonly handed = new Map<string, { since: number; until: number }>();
  private lastAlone: string | null = null;
  private lookedAt = 0;
  private flagged = false;

  constructor(private readonly port: BuildLanePort) {
    this.table = port.table ?? systemProcesses;
    this.now = port.now ?? Date.now;
    this.limits = { ...BUILD_LIMITS, ...port.limits };
    this.dir = join(port.runDir, "build");
    if (port.meter) setBuildQueueDefault(port.store, port.meter.size !== null && laneDefaultOn(port.meter.size));
    this.recover();
  }

  // ---- 훅 ----
  request(member: Pick<Member, "id">, input: BuildRequest): BuildTicket {
    if (this.closed || !this.on()) return { state: "pass" };
    const known = [...this.entries.values()].find(entry => entry.memberId === member.id && entry.toolUseId === input.toolUseId);
    if (known) { known.seenAt = this.now(); return this.answer(known); }
    const build = heavyBuild(input.command, { cwd: input.cwd });
    if (!build) {
      // 짧은 시험과 형 검사는 혼자 돌아야 하는 일이 있을 때만 차례를 본다. 없으면 표도 남기지 않는다.
      const mid = this.aloneAround() ? midWork(input.command, { cwd: input.cwd }) : null;
      return mid ? this.answer(this.enter({ memberId: member.id, kind: "mid", label: mid, holdMs: BUILD_HOLD_MS, toolUseId: input.toolUseId, subagent: input.subagent })) : { state: "pass" };
    }
    const full = this.noRoom();
    if (full) return { state: "deny", reason: full };
    const key = handKeyOf(member.id, input.command), before = this.handedSince(key);
    const can = before === null && !input.subagent && input.command.length <= RUN_COMMAND_MAX && (this.port.canHand?.(member.id) ?? false);
    return this.answer(this.enter({ memberId: member.id, kind: "heavy", ...build, toolUseId: input.toolUseId, subagent: input.subagent, since: before ?? undefined, handKey: can ? key : null, commandKey: key }));
  }

  /** 차례가 되거나 pollMs 가 지날 때까지 기다린다. 모르는 표(서버가 다시 떴다)면 404: 훅이 처음부터 다시 선다. */
  async wait(member: Pick<Member, "id">, ticket: string, signal?: AbortSignal): Promise<BuildTicket> {
    const entry = this.entries.get(ticket);
    if (!entry || entry.memberId !== member.id) throw new ApiError(404, ERROR_CODES.build_ticket_gone.ko, "build_ticket_gone");
    const until = Date.now() + this.limits.pollMs;
    entry.asking++;
    try {
      while (entry.state === "waiting") {
        if (this.closed) break;
        if (this.entries.get(ticket) !== entry || signal?.aborted || !this.on()) { this.drop(entry); return { state: "pass" }; }
        if (!entry.subagent && this.unread(member.id)) { this.drop(entry); return { state: "deny", reason: this.port.store.renderText(textRef("build.new_message")) }; }
        this.schedule();
        const hand = entry.state === "waiting" ? this.handOff(entry) : null;
        if (hand) { this.drop(entry); return hand; }
        const left = until - Date.now();
        if (entry.state !== "waiting" || left <= 0) break;
        await this.pause(Math.min(this.limits.checkMs, left), signal);
      }
      return this.answer(entry);
    } finally {
      entry.asking--; entry.seenAt = this.now();
      // 차례가 된 것을 알리지 못했다. 그 셸은 시작하지 않는다.
      if (signal?.aborted && entry.state === "granted") this.drop(entry);
    }
  }

  /** 저장 공간이 위험해 무거운 일을 시작하면 안 되는 까닭. 맡긴 일(runs.ts)도 받을 때와 띄울 때 본다. 줄이 꺼져 있거나 남은 양을 모르면 null. */
  noRoom(): string | null {
    const free = this.on() ? this.port.freeBytes() : null;
    return free !== null && free < DISK_CRITICAL_BYTES ? this.port.store.renderText(textRef("build.disk_critical", { free: formatFree(free) })) : null;
  }
  private unread(memberId: string): boolean {
    const ids = this.port.readyNow(memberId);
    if (!ids.some(id => !this.told.get(memberId)?.includes(id))) return false;
    this.told.set(memberId, ids);
    return true;
  }

  /**
   * 오래 기다릴 것을 기록으로 알 때만 한 번 돌려보낸다. 맡기면 끝난 뒤 깨우는 턴이 하나 더 들어, 짧게 기다릴 일이면 셸에서 기다리는 편이 싸다.
   * 기록이 없으면 기다림의 상한이 다 됐을 때만 돌려보낸다: 셸은 상한에서 여유를 보지 않고 시작하므로, 여럿이 함께 기다렸으면 그때 모두 겹친다. 다시 셸로 부르면 바로 시작한다.
   */
  private handOff(entry: Entry): BuildTicket | null {
    const now = this.now();
    if (!entry.handKey || now - entry.since < this.limits.handMs) return null;
    const active = this.active(), line = this.line(), before = line.slice(0, line.indexOf(entry)).filter(one => one.kind !== "mid");
    if (!active.length) return null;
    if (now - entry.since >= this.limits.waitMs - this.limits.lastMs) return this.handBack(entry, textRef("build.hand_off_waited", { ahead: String(active.length + before.length), minutes: String(Math.round((now - entry.since) / 60_000)) }));
    if ([...active, ...before].some(one => one.typicalMs === null)) return null;
    const left = active.map(one => Math.max(0, one.typicalMs! - (now - one.grantedAt!)));
    // 먼저 끝나는 것 뒤에 하나가 시작하고, 앞에 기다리는 것은 지금 함께 도는 수만큼 나란히 끝난다고 본다.
    const wait = Math.min(...left) + before.reduce((sum, one) => sum + one.typicalMs!, 0) / active.length;
    if (wait < this.limits.longMs) return null;
    return this.handBack(entry, textRef("build.hand_off", { ahead: String(active.length + before.length), minutes: String(Math.round(wait / 60_000)) }));
  }
  /** 선 때를 적어 두고 돌려보낸다. */
  private handBack(entry: Entry, reason: ServerTextRef): BuildTicket {
    const now = this.now();
    for (const [key, one] of this.handed) if (one.until <= now) this.handed.delete(key);
    this.handed.set(entry.handKey!, { since: entry.since, until: now + this.limits.againMs });
    return { state: "deny", reason: this.port.store.renderText(reason) };
  }
  private handedSince(key: string): number | null { const one = this.handed.get(key); return one && one.until > this.now() ? one.since : null; }

  // ---- 맡긴 일(run-jobs.ts) ----
  /** 줄에 선다. 차례가 되면 onGrant 를 부른다(바로 될 수도 있다: 그때는 이 부름이 끝나기 전에 부르지 않고 다음 순서에 부른다). */
  enterJob(job: LaneJob): string {
    const key = handKeyOf(job.memberId, job.command), since = Math.min(job.since, this.handedSince(key) ?? job.since);
    return this.enter({ memberId: job.memberId, kind: job.kind, label: job.label, holdMs: job.kind === "alone" ? LANE.aloneMs : BUILD_HOLD_MS, toolUseId: null, since, commandKey: key, job }).ticket;
  }
  /** 맡긴 일이 끝났거나 돌리지 않게 됐다. 자리를 놓고 적은 기록의 번호를 준다. */
  finishJob(ticket: string, result: { exitCode: number | null; turnRunId: string | null }): string | null {
    const entry = this.entries.get(ticket);
    return entry ? this.drop(entry, result) : null;
  }
  /** 되찾아 보니 이미 끝나 있던 일. 언제 끝났는지 몰라 기록하지 않고 자리만 놓는다. */
  abandonJob(ticket: string): void { if (this.entries.delete(ticket)) { this.wake(); this.schedule(); } }
  factsOf(ticket: string): LaneFacts | null {
    const entry = this.entries.get(ticket);
    if (!entry) return null;
    const now = this.now(), started = entry.state === "waiting" ? null : entry.grantedAt;
    return { waitedMs: (started ?? now) - entry.since, ranMs: started === null ? null : now - started, startedAt: started, since: entry.since, overlapped: entry.overlapped, crowdedPct: entry.crowdedPct, typicalMs: entry.typicalMs, reason: entry.reason };
  }
  aheadOf(ticket: string): number { const line = this.line(), i = line.findIndex(entry => entry.ticket === ticket); return i < 0 ? 0 : this.ahead(i); }

  // ---- PM 에게 보이는 사실(mac-facts.ts) ----
  /** on 이 false 면 줄이 꺼져 있어 무엇이 도는지 모른다. 크기와 여유는 그때도 안다. 최대 시간이 지나 판정에서 뺀 일도 아직 돌고 있으면 도는 것으로 보인다. */
  facts(): { on: boolean; size: MacSize | null; load: MacLoad | null; room: ReturnType<typeof laneRoom>; running: LaneView[]; waiting: LaneView[] } | null {
    if (this.closed || !readyNow().buildQueue) return null;
    const view = (entry: Entry): LaneView => ({ projectId: entry.projectId, memberId: entry.memberId, kind: entry.kind, label: entry.label, handed: entry.job !== null, typicalMs: entry.typicalMs, reason: entry.state === "waiting" ? entry.reason : null, forMs: this.now() - (entry.state === "waiting" ? entry.since : entry.grantedAt!) });
    const load = this.port.meter?.read() ?? null, size = this.port.meter?.size ?? null, on = this.on(), { auto, slots } = buildQueueSetting(this.port.store), started = this.active().filter(entry => entry.kind !== "mid").map(entry => entry.grantedAt!);
    return { on, size, load, room: laneRoom({ now: this.now(), size, load, slots: on && !auto ? slots : null, started }), running: [...this.entries.values()].filter(entry => entry.state === "granted" || entry.state === "running").map(view), waiting: this.line().map(view) };
  }
  /** roster 를 부르기 전에 한 번 잰다. */
  async measure(): Promise<void> { if (!this.closed && readyNow().buildQueue) await this.port.meter?.sample(true); }

  // ---- 켜 둔 프로그램(runs.ts) ----
  /**
   * 프로그램의 명령이 무거운 빌드면 셸이 스스로 차례를 기다리게 하는 앞줄을 준다. 아니거나 꺼져 있으면 null.
   * 기다리는 쪽이 셸이라 다른 프로그램을 켜고 끄는 일을 붙잡지 않고, 서버가 꺼져도 상한이 지나면 시작한다.
   */
  program(memberId: string | null, command: string, cwd: string): { ticket: string; prefix: string; waiting: () => boolean } | null {
    if (this.closed || !memberId || !this.on()) return null;
    const build = heavyBuild(command, { cwd });
    if (!build) return null;
    const entry = this.enter({ memberId, kind: "heavy", label: build.label, holdMs: Math.min(build.holdMs, RUN_HOLD_MS), toolUseId: null });
    const go = shellQuote(this.file(entry.ticket, "go")), seconds = Math.ceil(this.limits.waitMs / 1000);
    const gate = `[ -e ${go} ] || echo ${shellQuote(this.port.store.renderText(textRef("build.program_waiting")))}; iamceo_wait=0; while [ ! -e ${go} ] && [ $iamceo_wait -lt ${seconds} ]; do sleep 1; iamceo_wait=$((iamceo_wait+1)); done; unset iamceo_wait\n`;
    return { ticket: entry.ticket, prefix: gate + this.prefix(entry.ticket), waiting: () => entry.state === "waiting" && this.entries.get(entry.ticket) === entry };
  }
  /** 그 프로그램이 꺼졌다. */
  release(ticket: string): void { const entry = this.entries.get(ticket); if (entry) this.drop(entry); }

  // ---- 앱 ----
  state(): BuildQueueState {
    const at = (ms: number) => new Date(ms).toISOString(), setting = buildQueueSetting(this.port.store);
    return { ...setting, ...(setting.auto ? { slots: this.width() } : {}),
      running: this.active().map(entry => ({ ticket: entry.ticket, memberId: entry.memberId, label: entry.label, since: at(entry.grantedAt ?? entry.since) })),
      waiting: this.line().map((entry, i) => ({ ticket: entry.ticket, memberId: entry.memberId, label: entry.label, since: at(entry.since), ahead: this.ahead(i), ...reasonOf(entry) })) };
  }
  /** 대표가 '먼저 하게 하기'를 눌렀다. 자리가 없어도 바로 시작하게 한다. */
  skip(ticket: string): BuildQueueState {
    if (!this.on()) throw new ApiError(409, ERROR_CODES.build_queue_off.ko, "build_queue_off");
    const entry = this.entries.get(ticket);
    if (entry?.state === "waiting") { this.grant(entry); this.schedule(); }
    return this.state();
  }
  /** Member.buildWait. 기다리지 않으면 null. */
  waitOf(memberId: string): Member["buildWait"] | null {
    if (!this.entries.size) return null;
    const line = this.line(), i = line.findIndex(entry => entry.memberId === memberId);
    return i < 0 ? null : { since: new Date(line[i]!.since).toISOString(), ahead: this.ahead(i), label: line[i]!.label, ...reasonOf(line[i]!) };
  }
  /** 설정이 바뀌었다. */
  changed(): void { this.schedule(); }

  // ---- 안쪽: 줄 ----
  private on(): boolean { return buildQueueOn(this.port.store); }
  /** 앱에 보이는 수. 정한 수가 없으면 Mac 의 크기로 정한 1~3 이다. 실제로 함께 도는 수는 남은 코어와 메모리가 정해 이보다 많을 수 있는데, 옛 앱의 고르기에는 1~3 만 있다. */
  private width(): number { const { auto, slots } = buildQueueSetting(this.port.store); return auto ? laneWidth(this.port.meter?.size ?? null, this.port.meter?.read()?.saving ?? false) : slots; }
  private active(): Entry[] { return [...this.entries.values()].filter(holds); }
  private aloneAround(): boolean { return [...this.entries.values()].some(entry => entry.kind === "alone" && !entry.out); }
  private enter(input: { memberId: string; kind: LaneKind; label: string; holdMs: number; toolUseId: string | null; subagent?: boolean; since?: number; handKey?: string | null; commandKey?: string; job?: LaneJob }): Entry {
    const at = this.now(), { memberId, kind, label, job = null } = input, projectId = this.port.store.getMember(memberId)?.projectId ?? null, started = job?.startedAt ?? null;
    const entry: Entry = { ticket: `bt_${randomBytes(8).toString("hex")}`, memberId, projectId, kind, label, holdMs: input.holdMs, since: input.since ?? at, state: started === null ? "waiting" : "running", toolUseId: input.toolUseId,
      program: input.toolUseId === null && !job, subagent: input.subagent ?? false, grantedAt: started, pid: null, started: null, asking: 0, seenAt: at,
      typicalMs: projectId ? typicalMs(this.port.store, projectId, label, at) : null, reason: null, tellAt: (input.since ?? at) + this.limits.tellMs, out: started !== null && at - started >= input.holdMs, overlapped: false, crowdedPct: null, job, handKey: input.handKey ?? null, commandKey: input.commandKey ?? null };
    if (started !== null) this.markOverlap(entry);
    this.entries.set(entry.ticket, entry);
    if (entry.program) this.save(entry);
    this.schedule();
    this.watch();
    return entry;
  }
  private answer(entry: Entry): BuildTicket {
    if (entry.state !== "waiting") return { state: "granted", ticket: entry.ticket, prefix: this.prefix(entry.ticket) };
    return { state: "queued", ticket: entry.ticket, ahead: this.ahead(this.line().indexOf(entry)) };
  }
  /** 셸이 살아 있는 동안만 자리를 쥔다. 원래 명령은 다음 줄에 글자 그대로 온다. 짧은 시험의 우선순위는 낮추지 않는다. */
  private prefix(ticket: string): string { return `echo $$ > ${shellQuote(this.file(ticket, "pid"))};${this.entries.get(ticket)?.kind === "mid" ? "" : " renice -n 10 -p $$ >/dev/null 2>&1"}\n`; }
  private file(ticket: string, kind: "json" | "pid" | "go"): string { return join(this.dir, `${ticket}.${kind}`); }

  private item(entry: Entry): LaneItem {
    return { id: entry.ticket, kind: entry.kind, projectId: entry.projectId, since: entry.since, startedAt: entry.state === "waiting" ? null : entry.grantedAt, maxMs: entry.out ? 0 : entry.holdMs, typicalMs: entry.typicalMs, shell: !entry.job,
      owner: entry.state === "waiting" && (entry.job ? entry.job.owner : this.owner(entry.memberId)) };
  }
  private items(): LaneItem[] { return [...this.entries.values()].filter(entry => entry.state !== "unstarted").map(entry => this.item(entry)); }
  private line(): Entry[] { return laneOrder({ now: this.now(), items: this.items(), lastAlone: this.lastAlone }, this.limits.waitMs).map(item => this.entries.get(item.id)!); }
  private owner(memberId: string): boolean { try { return this.port.ownerTurn(memberId); } catch { return false; } }
  /** 앞에 있는 일의 수: 도는 것과 먼저 기다리는 것. */
  private ahead(i: number): number { return this.active().length + Math.max(0, i); }

  private schedule(): void {
    if (this.closed) return;
    // 줄을 껐으면 기다리던 것을 모두 보낸다.
    if (!this.on()) for (const entry of this.line()) this.grant(entry);
    else {
      const { auto, slots } = buildQueueSetting(this.port.store), plan = planLane({ now: this.now(), items: this.items(), size: this.port.meter?.size ?? null, load: this.port.meter ? this.port.meter.read() ?? UNREAD : null, slots: auto ? null : slots, lastAlone: this.lastAlone }, this.limits.waitMs);
      for (const { id, late, crowdedPct } of plan.start) { const entry = this.entries.get(id); if (entry?.state === "waiting") { entry.crowdedPct = crowdedPct ?? null; this.grant(entry, late); } }
      for (const [id, reason] of plan.why) { const entry = this.entries.get(id); if (entry) entry.reason = reason; }
    }
    this.flag();
    this.show();
  }
  private grant(entry: Entry, late = false): void {
    const waited = this.now() - entry.since;
    entry.state = entry.job ? "running" : "granted"; entry.grantedAt = this.now();
    if (entry.kind === "alone") this.lastAlone = entry.projectId;
    this.markOverlap(entry);
    // 이어 준 '처음 선 때'는 한 번만 쓴다. 남겨 두면 끝난 뒤 다시 돌린 같은 명령까지 먼저 온 것이 된다.
    this.handed.delete(entry.commandKey ?? "");
    if (!entry.job) this.save(entry);
    if (entry.program) try { writeFileSync(this.file(entry.ticket, "go"), "", { mode: 0o600 }); } catch { /* 셸이 상한까지 기다린 뒤 시작한다 */ }
    if (waited >= this.limits.noteMs) this.note(entry.memberId, textRef(late ? "activity.build_waited_out" : "activity.build_waited", { label: entry.label, minutes: String(Math.max(1, Math.round(waited / 60_000))) }));
    if (entry.job) queueMicrotask(() => { if (this.entries.get(entry.ticket) === entry && !this.closed) entry.job!.onGrant(); });
    else try { this.port.resumed(entry.memberId); } catch { /* 표시일 뿐이다 */ }
    this.wake();
  }
  /** 이 일이 돌기 시작했다. 혼자 돌아야 하는 일과 함께 돌게 됐으면 그 일에 적는다. */
  private markOverlap(entry: Entry): void {
    const others = [...this.entries.values()].filter(one => one !== entry && (one.state === "granted" || one.state === "running"));
    if (entry.kind === "alone") entry.overlapped ||= others.length > 0;
    else for (const one of others) if (one.kind === "alone") one.overlapped = true;
  }
  /** 혼자 도는 일이 있다는 표시. 훅의 셸 거름이 이 파일이 있을 때만 짧은 시험을 서버에 묻는다. */
  private flag(): void {
    const want = this.aloneAround();
    if (want === this.flagged) return;
    this.flagged = want;
    try { if (want) { mkdirSync(this.dir, { recursive: true, mode: 0o700 }); writeFileSync(join(this.dir, ALONE_FLAG), "", { mode: 0o600 }); } else rmSync(join(this.dir, ALONE_FLAG), { force: true }); }
    catch (error) { console.warn("[build] 혼자 도는 일의 표시를 남기지 못했습니다:", (error as Error).message); }
  }
  private drop(entry: Entry, result?: { exitCode: number | null; turnRunId: string | null }): string | null {
    if (this.entries.get(entry.ticket) !== entry) return null;
    this.entries.delete(entry.ticket);
    // 실제로 돈 것만 적는다(맡긴 일은 돌지 못한 것도 적는다: 그 글이 어느 턴의 것인지 알아야 한다). 켜 둔 프로그램은 끝나는 일이 아니라 적지 않는다.
    const record = entry.projectId && !entry.program && (result || entry.state === "running") ? recordMacJob(this.port.store, { projectId: entry.projectId, memberId: entry.memberId, label: entry.label, kind: entry.kind, source: entry.job ? "run" : "hook",
      turnRunId: result?.turnRunId, queuedAt: entry.since, startedAt: entry.state === "waiting" ? null : entry.grantedAt, endedAt: this.now(), exitCode: result?.exitCode ?? null, overlapped: entry.overlapped }) : null;
    this.forget(entry.ticket);
    this.wake();
    this.schedule();
    return record;
  }
  private forget(ticket: string): void { for (const kind of ["json", "pid", "go"] as const) rmSync(this.file(ticket, kind), { force: true }); }
  private note(memberId: string, text: ServerTextRef): void {
    try { this.port.store.appendActivity(memberId, "system", text); } catch (error) { console.warn("[build] 활동을 남기지 못했습니다:", (error as Error).message); }
  }
  /** 기다림이 달라진 팀장을 앱에 알린다. */
  private show(): void {
    const next = new Map<string, string>();
    this.line().forEach((entry, i) => { if (!next.has(entry.memberId)) next.set(entry.memberId, `${entry.since} ${this.ahead(i)} ${entry.label} ${entry.reason ?? ""}`); });
    const before = this.shown;
    this.shown = next;
    for (const id of new Set([...before.keys(), ...next.keys()])) if (before.get(id) !== next.get(id)) {
      try { this.port.store.refreshMember(id); } catch (error) { console.warn("[build] 기다림을 알리지 못했습니다:", (error as Error).message); }
    }
  }
  private wake(): void { for (const done of this.waiters.splice(0)) done(); }
  private pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise(done => {
      const end = () => { clearTimeout(timer); signal?.removeEventListener("abort", end); this.waiters = this.waiters.filter(one => one !== end); done(); };
      const timer = setTimeout(end, ms);
      signal?.addEventListener("abort", end, { once: true });
      this.waiters.push(end);
    });
  }

  // ---- 안쪽: 살피기 ----
  private watch(): void {
    if (this.timer || this.closed || !this.entries.size) return;
    this.timer = setInterval(() => {
      // 기다리는 일이 없으면 천천히 본다.
      if (Date.now() - this.lookedAt >= this.limits.sweepMs - 50 || [...this.entries.values()].some(entry => entry.state === "waiting")) void this.sweep();
    }, Math.min(this.limits.quickMs, this.limits.sweepMs));
    this.timer.unref?.();
  }
  /** 끝난 셸의 자리를 놓고, 다시 묻지 않는 훅을 줄에서 뺀다. */
  sweep(): Promise<void> {
    return this.sweeping ??= this.look().catch(error => console.warn("[build] 자리를 살피지 못했습니다:", (error as Error).message)).finally(() => {
      this.sweeping = null;
      if (!this.entries.size && this.timer) { clearInterval(this.timer); this.timer = null; }
    });
  }
  private async look(): Promise<void> {
    this.lookedAt = Date.now();
    // 도는 일만 있을 때는 CPU 표본만 뜬다(명령을 돌리지 않는다). 다음 일이 왔을 때 몇 초를 기다리지 않고 바로 정한다.
    if ([...this.entries.values()].some(entry => entry.state === "waiting")) await this.port.meter?.sample(); else this.port.meter?.glance?.();
    if (this.closed) return;
    const now = this.now(), written = new Map<Entry, number>();
    for (const entry of [...this.entries.values()]) {
      if (entry.job) { if (entry.state !== "waiting" && now - entry.grantedAt! >= entry.holdMs) entry.out = true; continue; }
      if (entry.state === "waiting") { if (!entry.program && !entry.asking && now - entry.seenAt >= this.limits.lostMs) this.drop(entry); continue; }
      // 셸이 끝났다고 적었다(gemini-tool-hook.ts). 그 셸은 다음 명령을 받으며 계속 살아 있을 수 있다.
      if (this.finished(entry.ticket)) { this.drop(entry); continue; }
      if (entry.pid === null) {
        const found = this.readPid(entry.ticket);
        if (found) { entry.pid = found.pid; written.set(entry, found.at); continue; }
        const idle = now - entry.grantedAt!;
        if (idle >= this.limits.startMs + this.limits.lateMs) this.drop(entry);
        else if (idle >= this.limits.startMs && entry.state === "granted") { entry.state = "unstarted"; }
      }
    }
    const held = [...this.entries.values()].filter(entry => entry.pid !== null), list = held.length ? await this.table.list(held.map(entry => entry.pid!)) : [];
    if (this.closed) return;
    // 목록을 읽지 못했으면 아무것도 놓지 않는다. 처음 읽은 pid 는 다음에 다시 확인한다.
    if (!list) { for (const entry of written.keys()) entry.pid = null; return; }
    for (const entry of held) {
      const proc = list.find(p => p.pid === entry.pid);
      if (!proc) { this.drop(entry); continue; }
      if (entry.started === null) {
        // 같은 번호를 다른 프로그램이 다시 쓰고 있으면 그 시작이 파일을 쓴 때보다 늦다.
        const at = written.get(entry) ?? this.readPid(entry.ticket)?.at;
        if (at === undefined || proc.startedAt > at + 2_000) { this.drop(entry); continue; }
        entry.started = proc.started; entry.state = "running";
      } else if (proc.started !== entry.started) { this.drop(entry); continue; }
      // 끝나지 않을 수 있는 것(켜 둔 프로그램, 빌드한 뒤 켜는 명령)은 잊고, 나머지는 판정에서만 빼고 끝까지 본다.
      if (now - entry.grantedAt! < entry.holdMs) continue;
      if (entry.program || entry.holdMs <= RUN_HOLD_MS) { this.entries.delete(entry.ticket); this.forget(entry.ticket); } else entry.out = true;
    }
    this.schedule();
    this.tell(now);
  }
  /** 오래 기다린 일의 까닭을 활동에 남긴다. 턴을 쓰는 깨우기는 하지 않는다. */
  private tell(now: number): void {
    for (const entry of this.line()) if (entry.kind !== "mid" && now >= entry.tellAt) {
      entry.tellAt = now + this.limits.againTellMs;
      this.note(entry.memberId, textRef(WAITING[entry.reason ?? "ahead"], { label: entry.label, minutes: String(Math.round((now - entry.since) / 60_000)) }));
    }
  }
  private finished(ticket: string): boolean { try { return readFileSync(this.file(ticket, "pid"), "utf8").trim() === "done"; } catch { return false; } }
  private readPid(ticket: string): { pid: number; at: number } | null {
    try {
      const path = this.file(ticket, "pid"), text = readFileSync(path, "utf8").trim(), pid = Number(text);
      return /^\d{1,9}$/.test(text) && pid > 1 ? { pid, at: statSync(path).mtimeMs } : null;
    } catch { return null; }
  }

  // ---- 안쪽: 다시 켜진 뒤 ----
  private save(entry: Entry): void {
    const { ticket, memberId, kind, label, holdMs, since, grantedAt, program } = entry;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      writeFileSync(this.file(ticket, "json"), JSON.stringify({ memberId, kind, label, holdMs, since, grantedAt, program }), { mode: 0o600 });
    } catch (error) { console.warn("[build] 자리를 적지 못했습니다(다시 켜면 잊습니다):", (error as Error).message); }
  }
  private recover(): void {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return; }
    rmSync(join(this.dir, ALONE_FLAG), { force: true });
    const now = this.now();
    for (const name of names) {
      const ticket = /^(bt_[0-9a-f]{16})\.json$/.exec(name)?.[1];
      if (!ticket) continue;
      try {
        const saved = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as Pick<Entry, "memberId" | "kind" | "label" | "holdMs" | "since" | "grantedAt" | "program">;
        if (typeof saved.memberId !== "string" || typeof saved.label !== "string" || !(saved.holdMs > 0) || !(now - (saved.grantedAt ?? saved.since) < (saved.grantedAt === null ? this.limits.waitMs : saved.holdMs))) continue;
        const projectId = this.port.store.getMember(saved.memberId)?.projectId ?? null;
        this.entries.set(ticket, { ticket, memberId: saved.memberId, projectId, kind: saved.kind === "mid" ? "mid" : "heavy", typicalMs: projectId ? typicalMs(this.port.store, projectId, saved.label, now) : null, reason: null, tellAt: saved.since + this.limits.tellMs, out: false, overlapped: false, crowdedPct: null, job: null, handKey: null, commandKey: null, label: saved.label, holdMs: saved.holdMs, since: saved.since, grantedAt: saved.grantedAt, program: saved.program === true, subagent: false,
          state: saved.grantedAt === null ? "waiting" : "granted", toolUseId: null, pid: null, started: null, asking: 0, seenAt: now });
      } catch { /* 깨진 줄은 버린다 */ }
    }
    for (const name of names) if (/^bt_/.test(name) && !this.entries.has(name.split(".")[0]!)) rmSync(join(this.dir, name), { force: true });
    this.watch();
    void this.sweep();
  }

  /** 서버가 꺼진다. 기다리던 훅은 연결이 끊겨 다시 묻고, 도는 빌드는 그대로 둔다. */
  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.wake();
  }
}

/** 자리를 쥔 것인가. */
const holds = (entry: Entry): boolean => (entry.state === "granted" || entry.state === "running") && !entry.out;
/** 앱에 보일 까닭. 앞의 일을 기다리는 보통의 경우는 싣지 않는다(옛 앱이 읽던 모양 그대로다). */
const reasonOf = (entry: Entry) => entry.reason && entry.reason !== "ahead" ? { reason: entry.reason } : {};
const handKeyOf = (memberId: string, command: string): string => `${memberId} ${Bun.hash(command.trim())}`;
/** 오래 기다릴 때 활동에 남기는 글. */
const WAITING = { ahead: "activity.build_waiting_ahead", alone: "activity.build_waiting_alone", memory: "activity.build_waiting_memory", disk: "activity.build_waiting_disk", busy: "activity.build_waiting_busy" } as const satisfies Record<LaneReason, string>;
/** 재는 법은 있는데 아직 재지 못했다. */
const UNREAD: MacLoad = { cpuPct: null, pressure: null, freeMemory: null, freeDisk: null, saving: false };
export interface LaneView { projectId: string | null; memberId: string; kind: LaneKind; label: string; handed: boolean; typicalMs: number | null; reason: LaneReason | null; forMs: number }

export { buildLane, installBuildLane } from "./lane-registry.ts";
