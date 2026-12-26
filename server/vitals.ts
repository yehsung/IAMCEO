import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";

export interface Vitals {
  rssMb: number; heapMb: number; dbMb: number; walMb: number;
  rows: Record<string, number>;
}

const TABLES = ["deliveries", "delivery_dispatches", "agent_operation_receipts", "messages", "files", "activity"] as const;
const mb = (bytes: number) => Math.round(bytes / 1024 / 1024 * 10) / 10;
const size = (path: string) => { try { return statSync(path).size; } catch { return 0; } };

/** 0.3.0: 행 수를 세지 않는 가벼운 몫(메모리·DB·WAL 크기). '메인 컴퓨터' 상태(GET /api/host)가 자주 부른다. */
export function readSizeVitals(dbPath: string, memory: () => { rss: number; heapUsed: number } = () => process.memoryUsage()): Omit<Vitals, "rows"> {
  const used = memory();
  return { rssMb: mb(used.rss), heapMb: mb(used.heapUsed), dbMb: mb(size(dbPath)), walMb: mb(size(`${dbPath}-wal`)) };
}

/** 서버가 스스로 커지는지(메모리·DB·WAL·쌓이는 표) 볼 수 있는 값. 내용은 읽지 않고 크기와 행 수만 센다. */
export function readVitals(db: Database, dbPath: string, memory: () => { rss: number; heapUsed: number } = () => process.memoryUsage()): Vitals {
  const rows: Record<string, number> = {};
  for (const table of TABLES) {
    try { rows[table] = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0; } catch { /* 옛 스키마에 없는 표 */ }
  }
  return { ...readSizeVitals(dbPath, memory), rows };
}

/** 켠 뒤로 쌓인 값(cpuMs·queries·prepares·pumps)과 그때의 시각. 두 번 재면 그 사이의 값을 알 수 있다. */
export interface WorkCounters { atMs: number; cpuMs: number; queries: number; prepares: number; pumps: number }

/**
 * 0.3.5: 이 연결로 부른 쿼리 수와 그 가운데 문장을 새로 준비한 수를 센다. 준비한 수가 쿼리 수에 가까우면 문장 보관(server/db.ts STATEMENT_CACHE_SIZE)이
 * 듣지 않는 것이다. 보관한 문장은 같은 객체로 돌아오므로 처음 보는 문장 객체를 센다. db.query 가 이 연결의 prepare 를 부르는지는 Bun 판마다 다르다
 * (1.3 은 부르고 1.4 는 부르지 않는다). SQL 글은 남기지 않는다.
 */
export function countQueries(db: Database): () => { queries: number; prepares: number } {
  let queries = 0, prepares = 0;
  const query = db.query, prepare = db.prepare, seen = new WeakSet<object>();
  const count = <T extends object>(statement: T): T => { if (!seen.has(statement)) { seen.add(statement); prepares++; } return statement; };
  db.query = function (this: Database, ...args: Parameters<Database["query"]>) { queries++; return count(query.apply(this, args)); } as Database["query"];
  db.prepare = function (this: Database, ...args: Parameters<Database["prepare"]>) { return count(prepare.apply(this, args)); } as Database["prepare"];
  return () => ({ queries, prepares });
}

/** 앞 줄 뒤로 서버가 한 일: 서버가 바빴는지(cpuPct) Mac 이 바빴는지(load) 나중에 가를 수 있게 [vitals] 줄 끝에 붙인다. */
export function workLine(before: WorkCounters, now: WorkCounters, load: readonly number[]): string {
  const seconds = Math.max(1, now.atMs - before.atMs) / 1000;
  const rate = (value: number) => (Math.max(0, value) / seconds).toFixed(1);
  return `overSec=${Math.round(seconds)} cpuMs=${Math.round(now.cpuMs - before.cpuMs)} cpuPct=${(Math.max(0, now.cpuMs - before.cpuMs) / seconds / 10).toFixed(1)} ` +
    `load=${load.map(value => value.toFixed(1)).join("/")} queriesPerSec=${rate(now.queries - before.queries)} preparesPerSec=${rate(now.prepares - before.prepares)} pumpsPerSec=${rate(now.pumps - before.pumps)}`;
}

/** 느려지는 원인이 서버가 커진 탓인지 가릴 수 있게 주기적으로 한 줄을 남긴다. 크게 넘으면 경고로 적는다. */
export function vitalsLine(vitals: Vitals, work?: string): { line: string; warn: boolean } {
  const warn = vitals.rssMb > 1024 || vitals.walMb > 256;
  return { warn, line: `[vitals] rssMb=${vitals.rssMb} heapMb=${vitals.heapMb} dbMb=${vitals.dbMb} walMb=${vitals.walMb} ${Object.entries(vitals.rows).map(([table, n]) => `${table}=${n}`).join(" ")}${work ? ` ${work}` : ""}${warn ? " — 메모리나 WAL 이 평소보다 큽니다" : ""}` };
}
