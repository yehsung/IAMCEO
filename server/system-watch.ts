// 0.2.14: 서버 Mac 의 저장 공간과 실행 엔진 고장을 지켜보다가, 일이 멈추기 전에 대표에게 알린다.
//
// 까닭(11-26 라이브): 디스크가 가득 차자 실행 엔진(herdr-core 0.1.18)이 터미널 기록기를 멈추고 되살리지 못했다. 모든 읽기·멈춤이 실패해
// 팀장 27명이 '상태 확인 불가'로 묶였고, 대표는 원인을 알 길이 없었다. 점검표는 남은 공간을 보였지만 대표가 열어 봐야 알았다.
//
// 0.4.0: 정기 백업이 이틀 넘게 이어서 실패하는 것도 본다(점검표만 알고 있었다).
//
// 알리는 길: 본사(없으면 첫 프로젝트)에 '대표 할 일'을 하나 연다. 할 일은 이미 iPhone 알림(todo_created)과 앱의 할 일 목록으로 가므로
// 앱·알림 중계를 바꾸지 않는다. 같은 일로는 할 일을 하나만 열고(서버를 다시 켜도), 나아지면 스스로 닫는다. Mac 알림도 한 번 띄운다.
// 판정·전달은 바꾸지 않는다. 읽기만 하고 알리기만 한다.
import { CLI_PROVIDERS, type CliProvider, type Todo } from "../shared/types.ts";
import type { Store } from "./store.ts";
import { type DiskFacts, isSpaceCause } from "./doctor.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";

const GiB = 1024 ** 3;
/** 이보다 적게 남으면 할 일을 연다. */
export const DISK_LOW_BYTES = 20 * GiB;
/** 이보다 적게 남으면 더 급한 할 일로 바꿔 다시 알린다. */
export const DISK_CRITICAL_BYTES = 3 * GiB;
/** 이보다 많이 돌아오면 닫는다(경계에서 열고 닫기를 되풀이하지 않게 여는 값보다 높다). */
export const DISK_RECOVERED_BYTES = 25 * GiB;
/**
 * 잠든 팀장의 작업본을 치우는 값과, 다시 치울 수 있게 되는 값. 알림보다 낮게 둔다: 작업본은 15GB 가 있어야 다시 만들 수 있어
 * (worktrees.ts), 알림과 함께 20GB 에서 치우면 그 팀장을 다시 열지 못할 수 있다.
 */
const CLEANUP_BYTES = 10 * GiB, CLEANUP_AGAIN_BYTES = 15 * GiB;
/** 엔진 고장 오류가 이만큼 멎으면 나았다고 보고 닫는다. */
const ENGINE_RECOVERED_MS = 5 * 60_000;
/** 정기 백업이 이어서 실패하고 마지막 성공이 이만큼 지났으면 할 일을 연다. */
export const BACKUP_FAILING_MS = 48 * 3_600_000;
/** 한 번의 실패로는 알리지 않는다(Mac 을 며칠 껐다 켠 직후의 첫 시도가 실패해도 곧 다시 한다). */
const BACKUP_FAILURES_MIN = 2;
const STATE_KEY = "system_watch";
export const LOGIN_NAMES: Record<CliProvider, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };

export interface EngineFault { at: number; message: string }
/** 정기 백업의 상태(BackupManager.status). 서버를 다시 켜면 실패 수는 0 부터 다시 센다. */
export interface BackupHealth { lastSuccessAt: string | null; failing: boolean; failures: number; cause: string | null }
export interface SystemWatchOptions {
  store: Store;
  /** 지켜볼 저장 공간(IAMCEO 자료 폴더가 든 볼륨). */
  home: string;
  disk: (path: string) => DiskFacts | null;
  engineFault: () => EngineFault | null;
  notify: (title: string, body: string) => void;
  /** 0.4.0: 정기 백업의 상태. 아직 모르면 null, 없으면 백업을 지켜보지 않는다. */
  backup?: () => BackupHealth | null;
  /** 0.5.0: 로그인을 기다리며 멈춘 사람의 이름(CLI 마다). 없으면 보지 않는다. */
  loginWaiting?: () => Partial<Record<CliProvider, string[]>>;
  now?: () => number;
  /** 0 이면 타이머 없이 tick() 을 직접 부른다(시험). 기본 1분. */
  intervalMs?: number;
  /** 0.3.0(W12-3): 저장 공간이 10GB·3GB 아래로 내려갈 때마다 한 번 부른다. 잠든 팀장의 안전한 작업본을 치운다. 없으면 아무것도 하지 않는다. */
  onDiskLow?: () => void;
  /** 0.5.0: 저장 공간 할 일이 나아져 닫힐 때 한 번 부른다. 자리가 없어 멈춘 직원을 이어 하게 한다. */
  onDiskRecovered?: () => void;
  /** 0.5.0: 볼 때마다 급한 만큼(3GB) 모자라지 않으면 부른다. 조금만 비웠거나 할 일이 열리기 전에 비웠을 때도 멈춘 직원을 잇는다. */
  onDiskRoom?: () => void;
  /** 0.3.0(W12-3): 저장 공간 할 일 상세 끝에 덧붙일 줄. 살아 있는 작업본 기록이 없으면 null 이라 글은 지금과 같다. */
  diskDetailExtra?: () => ServerTextRef | ServerTextRef[] | null;
}
interface Opened { todoId: string; since: string }
interface WatchState { disk?: (Opened & { level: "low" | "critical" }) | null; /** 마지막으로 작업본을 치운 단계. */ cleaned?: "low" | "critical" | null; engine?: Opened | null; engineClearSince?: number | null;
  backup?: Opened | null; /** 성공한 백업이 하나도 없을 때, 실패하기 시작한 시각. */ backupFailingSince?: number | null;
  login?: Partial<Record<CliProvider, Opened>> }

export function formatFree(bytes: number): string {
  return `${(bytes / GiB).toFixed(bytes < 10 * GiB ? 1 : 0)}GB`;
}

export class SystemWatch {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  constructor(private readonly options: SystemWatchOptions) { this.now = options.now ?? Date.now; }

  start(): void {
    const ms = this.options.intervalMs ?? 60_000;
    if (ms <= 0 || this.timer) return;
    this.timer = setInterval(() => this.tick(), ms);
    this.timer.unref?.();
    // 서버가 뜬 직후 한 번(가득 찬 채 다시 켜졌을 수 있다). 다른 시작 일을 막지 않게 조금 뒤에.
    setTimeout(() => this.tick(), Math.min(ms, 15_000)).unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  tick(): void {
    try {
      const state = this.load();
      const disk = this.options.disk(this.options.home);
      if (disk) { this.watchDisk(state, disk.freeBytes); this.cleanUp(state, disk.freeBytes); if (disk.freeBytes >= DISK_CRITICAL_BYTES) this.resumeStopped(this.options.onDiskRoom); }
      this.watchEngine(state, disk?.freeBytes ?? null);
      this.watchBackup(state);
      this.watchLogin(state);
      this.save(state);
    } catch (error) { console.warn("[system] 저장 공간·엔진 감시를 하지 못했습니다:", (error as Error).message); }
  }

  private resumeStopped(resume?: () => void): void {
    try { resume?.(); } catch (error) { console.warn("[system] 저장 공간이 없어 멈춘 직원을 잇지 못했습니다:", (error as Error).message); }
  }

  private watchDisk(state: WatchState, free: number): void {
    const opened = state.disk ?? null;
    if (opened && free >= DISK_RECOVERED_BYTES) {
      this.close(opened.todoId, textRef("todo.closed.disk_recovered", { free: formatFree(free) }));
      state.disk = null;
      this.resumeStopped(this.options.onDiskRecovered);
      return;
    }
    const level = free < DISK_CRITICAL_BYTES ? "critical" : free < DISK_LOW_BYTES ? "low" : null;
    if (!level) return;
    // 이미 연 것과 같거나 더 급하지 않으면 그대로 둔다(대표가 할 일을 닫았어도 나아지기 전에는 다시 열지 않는다).
    if (opened && (opened.level === level || opened.level === "critical")) return;
    if (opened) this.close(opened.todoId, textRef("todo.closed.disk_escalated"), "dropped");
    const params = { free: formatFree(free) };
    let extra: ServerTextRef[] = [];
    try { extra = [this.options.diskDetailExtra?.() ?? []].flat(); } catch { extra = []; }
    const todo = this.open(textRef(level === "critical" ? "todo.disk_critical.title" : "todo.disk_low.title", params), textRef("todo.disk_low.detail", { ...params, recovered: formatFree(DISK_RECOVERED_BYTES) }), extra);
    if (!todo) return;
    state.disk = { todoId: todo, since: new Date(this.now()).toISOString(), level };
    console.warn(`[system] 저장 공간이 ${params.free} 남아 대표 할 일을 열었습니다(${level})`);
  }

  private cleanUp(state: WatchState, free: number): void {
    if (free >= CLEANUP_AGAIN_BYTES) state.cleaned = null;
    const level = free < DISK_CRITICAL_BYTES ? "critical" : free < CLEANUP_BYTES ? "low" : null;
    if (!level || state.cleaned === level || state.cleaned === "critical") return;
    state.cleaned = level;
    try { this.options.onDiskLow?.(); } catch { /* 정리는 덤이다 */ }
  }

  private watchEngine(state: WatchState, free: number | null): void {
    const fault = this.options.engineFault();
    const opened = state.engine ?? null;
    if (fault) {
      state.engineClearSince = null;
      if (opened) return;
      const todo = this.open(textRef("todo.engine_fault.title"), textRef("todo.engine_fault.detail", { free: free === null ? "?" : formatFree(free), error: fault.message.slice(0, 120) }));
      if (!todo) return;
      state.engine = { todoId: todo, since: new Date(this.now()).toISOString() };
      console.warn(`[system] 실행 엔진 고장(${fault.message.slice(0, 80)})을 대표 할 일로 알렸습니다`);
      return;
    }
    if (!opened) return;
    state.engineClearSince ??= this.now();
    if (this.now() - state.engineClearSince < ENGINE_RECOVERED_MS) return;
    this.close(opened.todoId, textRef("todo.closed.engine_recovered"));
    state.engine = null; state.engineClearSince = null;
  }

  /** 0.4.0: 백업이 며칠째 실패하면 알린다. 점검 화면을 열어 보기 전에는 알 길이 없었다. */
  private watchBackup(state: WatchState): void {
    const backup = this.options.backup?.();
    if (!backup) return;
    const succeeded = backup.lastSuccessAt ? Date.parse(backup.lastSuccessAt) : null;
    if (succeeded !== null && this.now() - succeeded <= BACKUP_FAILING_MS) {
      state.backupFailingSince = null;
      if (!state.backup || backup.failing) return;
      this.close(state.backup.todoId, textRef("todo.closed.backup_recovered"));
      state.backup = null;
      return;
    }
    // 다시 켠 직후에는 실패 수가 0 이다. 나은 것이 아니므로 열어 둔 할 일은 그대로 둔다.
    if (!backup.failing) return;
    state.backupFailingSince ??= this.now();
    if (state.backup || backup.failures < BACKUP_FAILURES_MIN || succeeded === null && this.now() - state.backupFailingSince <= BACKUP_FAILING_MS) return;
    const todo = this.open(textRef("todo.backup_failing.title"), isSpaceCause(backup.cause) ? textRef("todo.backup_failing.detail_space") : textRef("todo.backup_failing.detail_other", { cause: backup.cause ?? "unknown" }));
    if (!todo) return;
    state.backup = { todoId: todo, since: new Date(this.now()).toISOString() };
    console.warn(`[system] 정기 백업이 이어서 실패해 대표 할 일을 열었습니다(${backup.cause ?? "unknown"})`);
  }

  /** 0.5.0: 한 계정의 로그인이 풀리면 여럿이 함께 멈춘다. CLI 마다 할 일 하나로 묶어 어디서 로그인하는지 알리고, 기다리는 사람이 없어지면 닫는다. */
  private watchLogin(state: WatchState): void {
    const waiting = this.options.loginWaiting?.();
    if (!waiting) return;
    for (const cli of CLI_PROVIDERS) {
      const names = waiting[cli] ?? [], opened = state.login?.[cli];
      if (!names.length === !opened) continue;
      const login = { ...state.login };
      if (opened) { this.close(opened.todoId, textRef("todo.closed.login_recovered")); delete login[cli]; }
      else {
        const params = { cli: LOGIN_NAMES[cli] };
        const todo = this.open(textRef("todo.login_needed.title", params), textRef("todo.login_needed.detail", { ...params, count: String(names.length), names: `${names.slice(0, 5).join(", ")}${names.length > 5 ? " …" : ""}` }));
        if (!todo) return;
        login[cli] = { todoId: todo, since: new Date(this.now()).toISOString() };
      }
      state.login = login;
    }
  }

  /** 할 일을 적지 못한 채 Mac 알림만 낸 글의 코드. */
  private unsaved: string | null = null;
  /** 본사(없으면 첫 프로젝트)에 대표 할 일을 열고 Mac 에도 한 번 알린다. 연 할 일 ID. */
  private open(title: ServerTextRef, detail: ServerTextRef, extra: readonly ServerTextRef[] = []): string | null {
    const { store } = this.options;
    const project = store.listProjects()[0];
    if (!project) return null;
    const notify = (head: string, body: string): void => { try { this.options.notify(`IAMCEO · ${head}`.slice(0, 60), body.slice(0, 200)); } catch { /* Mac 알림은 덤이다 */ } };
    let todo: Todo;
    try { todo = store.createTodo({ projectId: project.id, who: "시스템", title: store.renderText(title), detail: [detail, ...extra].map(line => store.renderText(line)).join("\n") }); }
    catch (error) {
      // 디스크가 가득 차 할 일조차 적지 못했다: 그때야말로 대표가 알아야 한다. 같은 일로는 한 번만(적을 수 있게 되면 할 일로 다시 연다).
      if (this.unsaved !== title.code) { this.unsaved = title.code; notify(store.renderText(title), store.renderText(detail)); }
      throw error;
    }
    this.unsaved = null;
    notify(todo.title, todo.detail);
    return todo.id;
  }
  private close(todoId: string, reason: ServerTextRef, outcome: "done" | "dropped" = "done"): void {
    const { store } = this.options;
    try {
      const todo = store.getTodo(todoId);
      if (todo && !todo.done) store.closeTodo(todoId, { outcome, reason: store.renderText(reason), by: "시스템" });
    } catch (error) { console.warn("[system] 할 일을 닫지 못했습니다:", (error as Error).message); }
  }
  private load(): WatchState { return this.options.store.loadApiRecovery<WatchState>(STATE_KEY) ?? {}; }
  private save(state: WatchState): void { this.options.store.saveApiRecovery(STATE_KEY, state); }
}
