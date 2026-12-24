// 0.4.0 켜 둔 프로그램 시험이 함께 쓰는 틀. 저장소·프로세스는 진짜이고(임시 폴더 안의 작은 프로그램), 사람 글은 지어낸 것이다.
import { afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import type { Proc, ProcessTable } from "../server/process-tree.ts";
import { projectFlows, V040_READY } from "../server/project-flow.ts";
import { installProgramRuns, ProgramRuns, type ProgramRunsDeps } from "../server/runs.ts";
import { runStartCardHandler } from "../server/cards/run-start.ts";
import { serverCards } from "../server/server-cards.ts";
import { Store } from "../server/store.ts";

const ready = V040_READY as Record<string, boolean>, saved = { ...V040_READY };
const cleanups: (() => unknown)[] = [];
export const cleanup = (work: () => unknown) => { cleanups.push(work); };
/** 시험 파일마다 맨 위에서 부른다. 이 모듈에서 바로 걸면, 여러 파일을 한 프로세스로 돌릴 때 처음 읽은 파일에만 걸려 진짜 프로세스가 남는다. */
export function useProgramCleanup() {
  afterEach(async () => {
    const failed: unknown[] = [];
    // 하나가 실패해도 나머지(진짜 프로세스 끄기)는 마저 한다.
    for (const work of cleanups.splice(0).reverse()) try { await work(); } catch (error) { failed.push(error); }
    Object.assign(ready, saved);
    if (failed.length) throw failed[0];
  });
}
/** 이 시험 동안만 준비 표시를 켠다. */
export function readyFor(...keys: string[]) { for (const key of keys) ready[key] = true; }

export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
export async function until(cond: () => boolean | Promise<boolean>, label: string, ms = 20_000) {
  for (const end = Date.now() + ms; !await cond(); await Bun.sleep(30)) if (Date.now() > end) throw new Error(`${label} 시간 초과`);
}
export const STOP = { graceMs: 1_500, pollMs: 60 };

/** 화면 하나를 여는 작은 서버. HOST 로 묶을 주소, OTHER 로 정한 번호가 아닌 포트를 준다. 뜬 뒤 자기 pid 와 받은 환경을 적는다. */
const SERVER = `
const server = Bun.serve({ hostname: process.env.HOST ?? "127.0.0.1", port: Number(process.env.OTHER ?? process.argv[2] ?? process.env.PORT), websocket: { message(ws, m) { ws.send("받음 " + m); } },
  fetch(req, s) { if (s.upgrade(req)) return; return new Response("화면 " + new URL(req.url).pathname); } });
console.log("pid=" + process.pid + " port=" + server.port + " env=" + Object.keys(process.env).filter(k => /^(IAMCEO|HC|HERDR)_/.test(k)).join(",") + " browser=" + process.env.BROWSER);
`;

export async function fixture(options: Partial<ProgramRunsDeps> & { permissionMode?: "bypassPermissions" | "default" } = {}) {
  readyFor("programs");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-runs-"))), work = join(root, "시범 앱"), home = join(root, "home");
  cleanup(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(work); mkdirSync(home);
  writeFileSync(join(work, "server.ts"), SERVER);
  const db = openDb(join(home, "iamceo.db")), store = new Store(db, new Bus());
  const { permissionMode = "bypassPermissions", ...deps } = options;
  store.patchSettings({ permissionMode });
  const project = store.createProject({ name: "시범 앱", cwd: work });
  const worker = store.createMember({ projectId: project.id, handle: "web", name: "화면 담당", kind: "worker", cwd: work });
  await projectFlows(store).set(project.id, { programs: true });
  const bun = process.execPath;
  const open = (extra: Partial<ProgramRunsDeps> = {}) => {
    const runs = new ProgramRuns(store, { home, env: { ...process.env, IAMCEO_SECRET: "x", HC_SOCKET: "y" }, readyMs: 15_000, sweepMs: 3_600_000, stop: STOP, ...deps, ...extra });
    installProgramRuns(store, runs);
    serverCards(store).register(runStartCardHandler(runs));
    return runs;
  };
  const runs = open(), opened = [runs];
  cleanup(async () => {
    for (const one of opened) { if (!db.filename) break; await one.stopProject(project.id).catch(() => false); await one.close(); }
    installProgramRuns(store, null);
    db.close();
  });
  const pidOf = (id: string) => store.db.query<{ pid: number | null }, [string]>("SELECT pid FROM member_runs WHERE id = ?").get(id)?.pid ?? null;
  const lines = () => store.listPending(worker.id).map(d => ({ text: d.text, wake: d.wake }));
  return { root, work, home, db, store, project, worker, runs, pidOf, lines, serve: `'${bun}' server.ts {port}`, bun, reopen: (extra?: Partial<ProgramRunsDeps>) => { const next = open(extra); opened.unshift(next); return next; } };
}

/** 프로세스를 지어낸 목록. 신호를 받으면 기록하고, 고집스러운 것이 아니면 사라진다. */
export function fakeTable(list: Partial<Proc>[] = [], extra: { folders?: Record<number, string>; ports?: { pid: number; host: string; port: number }[]; stubborn?: number[]; onSignal?: (pid: number, signal: string) => void } = {}) {
  const uid = process.getuid!(), state = { list: list.map(p => ({ pid: 0, ppid: 1, pgid: p.pid ?? 0, uid, tty: null, bytes: 1024, started: "Thu Dec 24 01:00:00 2026", startedAt: Date.parse("2026-12-24T01:00:00Z"), command: "node x.js", ...p })) as Proc[], signals: [] as string[], fail: false };
  const table: ProcessTable = {
    async list(pids) { return state.fail ? null : state.list.filter(p => !pids || pids.includes(p.pid)).map(p => ({ ...p })); },
    async listening() { return extra.ports ?? []; },
    async folders(pids) { return new Map(pids.flatMap(pid => extra.folders?.[pid] ? [[pid, extra.folders[pid]!] as const] : [])); },
    async commands(pids) { return new Map(state.list.filter(p => pids.includes(p.pid)).map(p => [p.pid, p.command])); },
    signal(pid, signal) {
      state.signals.push(`${signal} ${pid}`);
      extra.onSignal?.(pid, signal);
      if (signal === "SIGKILL" || !extra.stubborn?.includes(pid)) state.list = state.list.filter(p => p.pid !== pid);
    },
  };
  return { table, state };
}
