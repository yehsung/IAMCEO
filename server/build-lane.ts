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
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { BuildQueueState, BuildTicket, Member } from "../shared/types.ts";
import { heavyBuild, RUN_HOLD_MS, type HeavyBuild } from "./build-detect.ts";
import { systemProcesses, type ProcessTable } from "./process-tree.ts";
import { buildQueueOn, buildQueueSetting } from "./project-flow.ts";
import { shellQuote } from "./runner/bun-script.ts";
import { ApiError, type Store } from "./store.ts";
import { DISK_CRITICAL_BYTES, formatFree } from "./system-watch.ts";

export const BUILD_LIMITS = {
  /** 이만큼 기다렸으면 차례가 아니어도 시작하게 한다. 훅의 제한 시간보다 먼저 끝나야 자리 표시가 빠지지 않는다. */
  waitMs: 20 * 60_000,
  /** 한 번의 물음을 붙잡는 시간. */
  pollMs: 50_000,
  /** 자리를 받고 이 안에 셸이 시작하지 않으면 자리를 놓는다. 늦게라도 시작하면 그때부터 다시 센다. */
  startMs: 60_000, lateMs: 10 * 60_000,
  sweepMs: 5_000,
  /** 기다리던 훅이 이만큼 다시 묻지 않으면 끝난 것으로 본다. */
  lostMs: 15_000,
  /** 새 글이 왔는지 보는 사이. */
  checkMs: 2_000,
  /** 이보다 오래 기다린 것만 활동에 남긴다. */
  noteMs: 60_000,
} as const;

/** background 는 줄 세우기를 바꾸지 않는다: 백그라운드 빌드도 셸이 끝날 때까지 자리를 쥔다. */
export interface BuildRequest { command: string; cwd: string; toolUseId: string; background: boolean; /** 서브에이전트의 명령인가. 팀장에게 온 글을 받지 못하므로 새 글이 와도 거절하지 않는다. */ subagent?: boolean }
export interface BuildLanePort {
  store: Store;
  /** $IAMCEO_HOME/run */
  runDir: string;
  /** 남은 저장 공간. 모르면 null. */
  freeBytes(): number | null;
  /** 대표의 요청을 실은 턴인가. 먼저 하게 한다. */
  ownerTurn(memberId: string): boolean;
  /** 하던 턴에 지금 바로 끼울 글의 번호(Interjector.readyNow). 없으면 빈 줄이다. */
  readyNow(memberId: string): string[];
  /** 기다림이 끝났다. 그동안 진전이 없던 것을 멈춘 것으로 보지 않게 한다. */
  resumed(memberId: string): void;
  table?: ProcessTable;
  now?: () => number;
  limits?: Partial<Record<keyof typeof BUILD_LIMITS, number>>;
}

interface Entry {
  ticket: string; memberId: string; label: string; holdMs: number; since: number;
  /** unstarted: 자리를 주었는데 셸이 시작하지 않아 놓았다. 자리로 세지 않는다. */
  state: "waiting" | "granted" | "running" | "unstarted";
  toolUseId: string | null;
  /** 켜 둔 프로그램(runs.ts)의 자리. 셸이 go 파일을 스스로 기다린다. */
  program: boolean;
  subagent: boolean;
  grantedAt: number | null; pid: number | null; started: string | null;
  asking: number; seenAt: number;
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

  constructor(private readonly port: BuildLanePort) {
    this.table = port.table ?? systemProcesses;
    this.now = port.now ?? Date.now;
    this.limits = { ...BUILD_LIMITS, ...port.limits };
    this.dir = join(port.runDir, "build");
    this.recover();
  }

  // ---- 훅 ----
  request(member: Pick<Member, "id">, input: BuildRequest): BuildTicket {
    if (this.closed || !this.on()) return { state: "pass" };
    const known = [...this.entries.values()].find(entry => entry.memberId === member.id && entry.toolUseId === input.toolUseId);
    if (known) { known.seenAt = this.now(); return this.answer(known); }
    const build = heavyBuild(input.command, { cwd: input.cwd });
    if (!build) return { state: "pass" };
    const free = this.port.freeBytes();
    if (free !== null && free < DISK_CRITICAL_BYTES) return { state: "deny", reason: this.port.store.renderText(textRef("build.disk_critical", { free: formatFree(free) })) };
    return this.answer(this.enter(member.id, build, input.toolUseId, input.subagent));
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

  private unread(memberId: string): boolean {
    const ids = this.port.readyNow(memberId);
    if (!ids.some(id => !this.told.get(memberId)?.includes(id))) return false;
    this.told.set(memberId, ids);
    return true;
  }

  // ---- 켜 둔 프로그램(runs.ts) ----
  /**
   * 프로그램의 명령이 무거운 빌드면 셸이 스스로 차례를 기다리게 하는 앞줄을 준다. 아니거나 꺼져 있으면 null.
   * 기다리는 쪽이 셸이라 다른 프로그램을 켜고 끄는 일을 붙잡지 않고, 서버가 꺼져도 상한이 지나면 시작한다.
   */
  program(memberId: string | null, command: string, cwd: string): { ticket: string; prefix: string; waiting: () => boolean } | null {
    if (this.closed || !memberId || !this.on()) return null;
    const build = heavyBuild(command, { cwd });
    if (!build) return null;
    const entry = this.enter(memberId, { ...build, holdMs: Math.min(build.holdMs, RUN_HOLD_MS) }, null);
    const go = shellQuote(this.file(entry.ticket, "go")), seconds = Math.ceil(this.limits.waitMs / 1000);
    const gate = `[ -e ${go} ] || echo ${shellQuote(this.port.store.renderText(textRef("build.program_waiting")))}; iamceo_wait=0; while [ ! -e ${go} ] && [ $iamceo_wait -lt ${seconds} ]; do sleep 1; iamceo_wait=$((iamceo_wait+1)); done; unset iamceo_wait\n`;
    return { ticket: entry.ticket, prefix: gate + this.prefix(entry.ticket), waiting: () => entry.state === "waiting" && this.entries.get(entry.ticket) === entry };
  }
  /** 그 프로그램이 꺼졌다. */
  release(ticket: string): void { const entry = this.entries.get(ticket); if (entry) this.drop(entry); }

  // ---- 앱 ----
  state(): BuildQueueState {
    const at = (ms: number) => new Date(ms).toISOString(), all = [...this.entries.values()];
    return { ...buildQueueSetting(this.port.store),
      running: all.filter(holds).map(entry => ({ ticket: entry.ticket, memberId: entry.memberId, label: entry.label, since: at(entry.grantedAt ?? entry.since) })),
      waiting: this.line().map((entry, i) => ({ ticket: entry.ticket, memberId: entry.memberId, label: entry.label, since: at(entry.since), ahead: this.ahead(i) })) };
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
    return i < 0 ? null : { since: new Date(line[i]!.since).toISOString(), ahead: this.ahead(i), label: line[i]!.label };
  }
  /** 설정이 바뀌었다. */
  changed(): void { this.schedule(); }

  // ---- 안쪽: 줄 ----
  private on(): boolean { return buildQueueOn(this.port.store); }
  private enter(memberId: string, build: HeavyBuild, toolUseId: string | null, subagent = false): Entry {
    const at = this.now();
    const entry: Entry = { ticket: `bt_${randomBytes(8).toString("hex")}`, memberId, label: build.label, holdMs: build.holdMs, since: at, state: "waiting", toolUseId, program: toolUseId === null, subagent, grantedAt: null, pid: null, started: null, asking: 0, seenAt: at };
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
  /** 셸이 살아 있는 동안만 자리를 쥔다. 원래 명령은 다음 줄에 글자 그대로 온다. */
  private prefix(ticket: string): string { return `echo $$ > ${shellQuote(this.file(ticket, "pid"))}; renice -n 10 -p $$ >/dev/null 2>&1\n`; }
  private file(ticket: string, kind: "json" | "pid" | "go"): string { return join(this.dir, `${ticket}.${kind}`); }

  /** 기다리는 것을 차례대로: 상한의 절반을 넘게 기다린 것, 대표 요청을 실은 턴, 온 차례. */
  private line(): Entry[] {
    const now = this.now(), waiting = [...this.entries.values()].filter(entry => entry.state === "waiting");
    const rank = new Map(waiting.map(entry => [entry, now - entry.since >= this.limits.waitMs / 2 ? 0 : this.owner(entry.memberId) ? 1 : 2]));
    return waiting.sort((a, b) => rank.get(a)! - rank.get(b)! || a.since - b.since);
  }
  private owner(memberId: string): boolean { try { return this.port.ownerTurn(memberId); } catch { return false; } }
  /** 앞에 있는 빌드 수: 도는 것과 먼저 기다리는 것. */
  private ahead(i: number): number { return [...this.entries.values()].filter(holds).length + Math.max(0, i); }

  private schedule(): void {
    if (this.closed) return;
    const on = this.on(), { slots } = buildQueueSetting(this.port.store);
    let used = [...this.entries.values()].filter(holds).length;
    for (const entry of this.line()) {
      const late = this.now() - entry.since >= this.limits.waitMs;
      // 줄을 껐으면 기다리던 것을 모두 보낸다.
      if (!on || late || used < slots) { this.grant(entry, late); used++; }
    }
    this.show();
  }
  private grant(entry: Entry, late = false): void {
    const waited = this.now() - entry.since;
    entry.state = "granted"; entry.grantedAt = this.now();
    this.save(entry);
    if (entry.program) try { writeFileSync(this.file(entry.ticket, "go"), "", { mode: 0o600 }); } catch { /* 셸이 상한까지 기다린 뒤 시작한다 */ }
    if (waited >= this.limits.noteMs) this.note(entry.memberId, textRef(late ? "activity.build_waited_out" : "activity.build_waited", { label: entry.label, minutes: String(Math.max(1, Math.round(waited / 60_000))) }));
    try { this.port.resumed(entry.memberId); } catch { /* 표시일 뿐이다 */ }
    this.wake();
  }
  private drop(entry: Entry): void {
    if (this.entries.get(entry.ticket) !== entry) return;
    this.entries.delete(entry.ticket);
    for (const kind of ["json", "pid", "go"] as const) rmSync(this.file(entry.ticket, kind), { force: true });
    this.wake();
    this.schedule();
  }
  private note(memberId: string, text: ServerTextRef): void {
    try { this.port.store.appendActivity(memberId, "system", text); } catch (error) { console.warn("[build] 활동을 남기지 못했습니다:", (error as Error).message); }
  }
  /** 기다림이 달라진 팀장을 앱에 알린다. */
  private show(): void {
    const next = new Map<string, string>();
    this.line().forEach((entry, i) => { if (!next.has(entry.memberId)) next.set(entry.memberId, `${entry.since} ${this.ahead(i)} ${entry.label}`); });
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
    this.timer = setInterval(() => void this.sweep(), this.limits.sweepMs);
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
    const now = this.now(), written = new Map<Entry, number>();
    for (const entry of [...this.entries.values()]) {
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
      if (now - entry.grantedAt! >= entry.holdMs) this.drop(entry);
    }
    this.schedule();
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
    const { ticket, memberId, label, holdMs, since, grantedAt, program } = entry;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      writeFileSync(this.file(ticket, "json"), JSON.stringify({ memberId, label, holdMs, since, grantedAt, program }), { mode: 0o600 });
    } catch (error) { console.warn("[build] 자리를 적지 못했습니다(다시 켜면 잊습니다):", (error as Error).message); }
  }
  private recover(): void {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return; }
    const now = this.now();
    for (const name of names) {
      const ticket = /^(bt_[0-9a-f]{16})\.json$/.exec(name)?.[1];
      if (!ticket) continue;
      try {
        const saved = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as Pick<Entry, "memberId" | "label" | "holdMs" | "since" | "grantedAt" | "program">;
        if (typeof saved.memberId !== "string" || typeof saved.label !== "string" || !(saved.holdMs > 0) || !(now - (saved.grantedAt ?? saved.since) < (saved.grantedAt === null ? this.limits.waitMs : saved.holdMs))) continue;
        this.entries.set(ticket, { ticket, memberId: saved.memberId, label: saved.label, holdMs: saved.holdMs, since: saved.since, grantedAt: saved.grantedAt, program: saved.program === true, subagent: false,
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
const holds = (entry: Entry): boolean => entry.state === "granted" || entry.state === "running";

const lanes = new WeakMap<Store["db"], BuildLane>();
/** 이 DB 를 쓰는 서버의 빌드 줄. orchestrator.ts 가 만들어 넣고 runs.ts·경로가 꺼내 쓴다. */
export function buildLane(store: Pick<Store, "db">): BuildLane | null { return lanes.get(store.db) ?? null; }
export function installBuildLane(store: Pick<Store, "db">, lane: BuildLane): BuildLane { lanes.set(store.db, lane); return lane; }
