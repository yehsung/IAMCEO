// 0.4.0: 정기 백업이 이틀 넘게 이어서 실패해도 알린다.
// 0.2.14 SystemWatch: 저장 공간이 줄거나 실행 엔진이 고장 나면 본사에 대표 할 일을 하나만 열고(서버를 다시 켜도), 나아지면 스스로 닫는다.
import { afterEach, describe, expect, test } from "bun:test";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { Store } from "../server/store.ts";
import { BACKUP_FAILING_MS, type BackupHealth, DISK_CRITICAL_BYTES, DISK_LOW_BYTES, DISK_RECOVERED_BYTES, SystemWatch, type EngineFault } from "../server/system-watch.ts";
import { WORKTREE_MIN_FREE_BYTES } from "../server/worktrees.ts";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

function fixture() {
  const db = openDb(":memory:"); closers.push(() => db.close());
  const store = new Store(db, new Bus());
  const other = store.createProject({ name: "check", cwd: "/private/tmp/fake-check" });
  let free = 50 * 1024 ** 3, fault: EngineFault | null = null, backup: BackupHealth | null = null, now = Date.parse("2026-12-18T00:00:00Z");
  const notices: string[] = [];
  const make = () => new SystemWatch({ store, home: "/fake", disk: () => ({ freeBytes: free, totalBytes: 500 * 1024 ** 3 }), engineFault: () => fault,
    notify: (title) => notices.push(title), now: () => now, intervalMs: 0, backup: () => backup });
  let watch = make();
  const todos = () => store.listProjects().flatMap(p => store.listTodos(p.id));
  return { store, other, notices, todos, get watch() { return watch; }, restart() { watch = make(); },
    set free(v: number) { free = v; }, set fault(v: EngineFault | null) { fault = v; }, set backup(v: BackupHealth | null) { backup = v; }, get now() { return now; }, advance(ms: number) { now += ms; } };
}

describe("SystemWatch", () => {
  test("저장 공간: 줄면 본사에 할 일 하나(다시 켜도 하나), 더 줄면 급한 할 일로 바꾸고, 돌아오면 닫는다", () => {
    const f = fixture();
    f.watch.tick();
    expect(f.todos()).toEqual([]);
    f.free = DISK_LOW_BYTES - 1;
    f.watch.tick(); f.watch.tick(); f.restart(); f.watch.tick();
    const open = f.todos().filter(t => !t.done);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ who: "시스템", projectId: f.store.listProjects()[0]!.id });
    expect(open[0]!.title).toContain("저장 공간이");
    expect(f.notices).toHaveLength(1);
    f.free = DISK_CRITICAL_BYTES - 1;
    f.watch.tick(); f.watch.tick();
    const urgent = f.todos().filter(t => !t.done);
    expect(urgent).toHaveLength(1);
    expect(urgent[0]!.title).toContain("곧 팀장들이 멈출 수 있습니다");
    expect(f.todos().find(t => t.id === open[0]!.id)).toMatchObject({ done: true, outcome: "dropped" });
    expect(f.notices).toHaveLength(2);
    // 경계 사이(열 때보다 많고 닫을 때보다 적다)에서는 그대로다.
    f.free = DISK_LOW_BYTES + 1;
    f.watch.tick();
    expect(f.todos().filter(t => !t.done)).toHaveLength(1);
    f.free = DISK_RECOVERED_BYTES + 1;
    f.watch.tick();
    expect(f.todos().filter(t => !t.done)).toEqual([]);
    expect(f.todos().find(t => t.id === urgent[0]!.id)).toMatchObject({ done: true, outcome: "done" });
  });

  test("경계: 20GB 부터는 조용하고, 그 아래면 알리고, 25GB 가 되면 닫고, 3GB 아래면 급하다. 작업본은 지금처럼 15GB 까지 만든다", () => {
    const GiB = 1024 ** 3, f = fixture();
    const open = () => f.todos().filter(t => !t.done).map(t => t.title.includes("곧 팀장들이 멈출 수 있습니다") ? "critical" : "low");
    const at = (free: number) => { f.free = free; f.watch.tick(); return open(); };
    expect(at(20 * GiB)).toEqual([]);
    expect(at(20 * GiB - 1)).toEqual(["low"]);
    expect(f.todos()[0]!.detail).toContain("25GB");
    expect(at(25 * GiB - 1)).toEqual(["low"]);
    expect(at(25 * GiB)).toEqual([]);
    expect(at(3 * GiB)).toEqual(["low"]);
    expect(at(3 * GiB - 1)).toEqual(["critical"]);
    expect(WORKTREE_MIN_FREE_BYTES).toBe(15 * GiB);
  });

  test("작업본 치우기는 알림보다 늦게, 예전 값(10GB·3GB 아래로 내려갈 때마다 한 번, 15GB 로 돌아오면 다시)에서 한다", () => {
    const GiB = 1024 ** 3, f = fixture();
    let free = 0, cleaned = 0;
    const make = () => new SystemWatch({ store: f.store, home: "/fake", disk: () => ({ freeBytes: free, totalBytes: 500 * GiB }), engineFault: () => null, notify: () => {}, intervalMs: 0, onDiskLow: () => { cleaned++; } });
    const at = (gib: number) => { free = gib * GiB; const before = cleaned; make().tick(); make().tick(); return cleaned - before; };
    expect([19, 10, 9.9, 9, 14.9, 9, 2.9, 5, 15, 9, 30, 2.9].map(at)).toEqual([0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1]);
  });

  test("로그인: 같은 CLI 로 여럿이 멈춰도 할 일·알림은 하나, 기다리는 사람이 없어지면 닫는다", () => {
    const f = fixture(), notices: string[] = [];
    let waiting: { claude?: string[]; codex?: string[] } = {};
    const tick = () => new SystemWatch({ store: f.store, home: "/fake", disk: () => null, engineFault: () => null, notify: title => notices.push(title), intervalMs: 0, loginWaiting: () => waiting }).tick();
    tick();
    waiting = { claude: ["결제 연동", "화면 다듬기", "시험"] };
    tick(); tick();
    waiting = { claude: ["시험"], codex: ["문서"] };
    tick();
    const open = () => f.todos().filter(t => !t.done);
    expect(open().map(t => t.title).sort()).toEqual(["Claude 로그인이 필요합니다", "Codex 로그인이 필요합니다"]);
    expect(open().find(t => t.title.startsWith("Claude"))!.detail).toContain("3명이 로그인을 기다리며 멈춰 있습니다: 결제 연동, 화면 다듬기, 시험");
    expect(notices).toHaveLength(2);
    waiting = { codex: ["문서"] };
    tick();
    expect(open().map(t => t.title)).toEqual(["Codex 로그인이 필요합니다"]);
  });

  test("대표가 할 일을 닫았으면 나아지기 전에는 같은 수준으로 다시 열지 않는다", () => {
    const f = fixture();
    f.free = DISK_LOW_BYTES - 1;
    f.watch.tick();
    const todo = f.todos()[0]!;
    f.store.closeTodo(todo.id, { outcome: "done", reason: null, by: "대표" });
    f.watch.tick(); f.restart(); f.watch.tick();
    expect(f.todos().filter(t => !t.done)).toEqual([]);
  });

  test("실행 엔진 고장: 오류가 나면 할 일 하나, 오류가 5분 넘게 멎으면 닫는다", () => {
    const f = fixture();
    f.fault = { at: 1, message: "terminal.read: cannot save terminals: registry writer stopped" };
    f.watch.tick(); f.watch.tick();
    const open = f.todos().filter(t => !t.done);
    expect(open).toHaveLength(1);
    expect(open[0]!.title).toContain("실행 엔진");
    expect(open[0]!.detail).toContain("registry writer stopped");
    f.fault = null;
    f.watch.tick(); f.advance(4 * 60_000); f.watch.tick();
    expect(f.todos().filter(t => !t.done)).toHaveLength(1);
    f.advance(2 * 60_000); f.watch.tick();
    expect(f.todos().filter(t => !t.done)).toEqual([]);
  });

  test("백업: 이어서 실패하고 마지막 성공이 이틀을 넘으면 할 일 하나(다시 켜도 하나), 다시 성공하면 닫는다", () => {
    const f = fixture(), start = f.now, HOUR = 3_600_000, at = (ms: number) => new Date(ms).toISOString();
    const open = () => f.todos().filter(t => !t.done);
    const failing = (failures: number, cause = "Backup attachment is missing"): BackupHealth => ({ lastSuccessAt: at(start), failing: true, failures, cause });
    f.backup = failing(9);
    f.watch.tick(); f.advance(BACKUP_FAILING_MS); f.watch.tick();
    expect(open()).toEqual([]);
    f.advance(1); f.watch.tick(); f.watch.tick();
    expect(open()).toHaveLength(1);
    expect(open()[0]!.title).toContain("백업이 이틀 넘게 실패");
    expect(open()[0]!.detail).toContain("Backup attachment is missing");
    expect(open()[0]!.detail).not.toContain("저장 공간");
    expect(f.notices).toHaveLength(1);
    // 다시 켠 직후에는 아직 시도하지 않아 실패가 0 이다. 나은 것으로 보지 않는다.
    f.restart(); f.backup = { lastSuccessAt: null, failing: false, failures: 0, cause: null }; f.watch.tick();
    f.backup = { lastSuccessAt: at(start), failing: false, failures: 0, cause: null }; f.watch.tick();
    f.backup = failing(3); f.watch.tick();
    expect(open()).toHaveLength(1);
    f.advance(HOUR); f.backup = { lastSuccessAt: at(f.now), failing: false, failures: 0, cause: null }; f.watch.tick();
    expect(open()).toEqual([]);
    expect(f.todos()[0]).toMatchObject({ done: true, outcome: "done" });
    expect(f.notices).toHaveLength(1);
  });

  test("백업: 며칠 꺼 둔 뒤의 첫 실패와 새 설치에서는 울리지 않는다. 성공이 하나도 없으면 실패하기 시작한 때부터 센다. 공간이 모자라면 공간을 말한다", () => {
    const f = fixture(), open = () => f.todos().filter(t => !t.done);
    const old = new Date(f.now - 5 * BACKUP_FAILING_MS).toISOString();
    for (const backup of [null, { lastSuccessAt: null, failing: false, failures: 0, cause: null }, { lastSuccessAt: old, failing: false, failures: 0, cause: null }, { lastSuccessAt: old, failing: true, failures: 1, cause: "storage_io" }]) {
      f.backup = backup; f.watch.tick();
      expect([backup, open()]).toEqual([backup, []]);
    }
    const g = fixture(), never: BackupHealth = { lastSuccessAt: null, failing: true, failures: 6, cause: "storage_full" };
    g.backup = never; g.watch.tick(); g.restart(); g.advance(BACKUP_FAILING_MS); g.watch.tick();
    expect(g.todos()).toEqual([]);
    g.advance(1); g.watch.tick();
    expect(g.todos()).toHaveLength(1);
    expect(g.todos()[0]!.detail).toContain("저장 공간이 모자라");
  });
});
