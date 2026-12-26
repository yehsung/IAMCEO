// 0.5.0: 이 Mac 에서 줄을 거쳐 돈 무거운 일의 기록(표 mac_jobs). '보통 몇 분'과, 맡긴 일이 어느 턴의 것인지를 여기서 안다.
// 명령 글은 적지 않는다. 판 번호를 올리지 않는다: 표를 더하기만 해 이전 판 서버도 이 DB 를 그대로 연다.
import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import type { LaneKind } from "./lane-rules.ts";
import type { Store } from "./store.ts";

const TABLE = `CREATE TABLE IF NOT EXISTS mac_jobs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, member_id TEXT,
  label TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL,   -- hook | run
  turn_run_id TEXT, wake_delivery_id TEXT,                         -- 맡긴 실행과, 끝난 것을 알린 글
  queued_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER NOT NULL, exit_code INTEGER, overlapped INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS mac_jobs_label ON mac_jobs(project_id, label, ended_at);
CREATE INDEX IF NOT EXISTS mac_jobs_wake ON mac_jobs(wake_delivery_id) WHERE wake_delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS mac_jobs_turn ON mac_jobs(turn_run_id) WHERE turn_run_id IS NOT NULL;`;
const KEEP_MS = 60 * 86_400_000, RECENT_MS = 14 * 86_400_000, RECENT = 5, KNOWN = 2;

export interface MacJobRecord {
  projectId: string; memberId: string | null; label: string; kind: LaneKind; source: "hook" | "run";
  turnRunId?: string | null;
  queuedAt: number; startedAt: number | null; endedAt: number; exitCode: number | null; overlapped: boolean;
}

const ready = new WeakMap<Database, boolean>();
/** 표가 없으면 만들고 오래된 줄을 지운다. 만들지 못해도 서버는 뜬다: 보통 시간을 모를 뿐이다. */
function open(db: Database): boolean {
  let ok = ready.get(db);
  if (ok === undefined) {
    try { db.exec(TABLE); db.query("DELETE FROM mac_jobs WHERE ended_at < ?").run(Date.now() - KEEP_MS); ok = true; }
    catch (error) { console.warn("[mac] 무거운 일의 기록 표를 만들지 못했습니다:", (error as Error).message); ok = false; }
    ready.set(db, ok);
  }
  return ok;
}

/** 적은 줄의 번호. 적지 못하면 null. */
export function recordMacJob(store: Pick<Store, "db">, job: MacJobRecord): string | null {
  if (!open(store.db)) return null;
  // db.ts 의 newId 를 부르지 않는다: 이 파일을 쓰는 turn-chain.ts 가 저장소의 모듈 고리에 묶인다.
  const id = `mj_${randomBytes(8).toString("hex")}`;
  try {
    store.db.query("INSERT INTO mac_jobs (id, project_id, member_id, label, kind, source, turn_run_id, wake_delivery_id, queued_at, started_at, ended_at, exit_code, overlapped) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, job.projectId, job.memberId, job.label, job.kind, job.source, job.turnRunId ?? null, null, job.queuedAt, job.startedAt, job.endedAt, job.exitCode, job.overlapped ? 1 : 0);
    return id;
  } catch (error) { console.warn("[mac] 무거운 일을 적지 못했습니다:", (error as Error).message); return null; }
}
/** 끝난 것을 알린 글을 잇는다. */
export function linkMacJobWake(store: Pick<Store, "db">, id: string, deliveryId: string): void { store.db.query("UPDATE mac_jobs SET wake_delivery_id = ? WHERE id = ?").run(deliveryId, id); }

/** 같은 프로젝트에서 같은 이름의 일이 보통 걸린 시간(최근 것의 가운데 값). 실패로 끝난 것과 도중에 멈춘 맡긴 일은 빼고(셸의 빌드는 종료 코드를 모른다), 두 번 넘게 없으면 null. */
export function typicalMs(store: Pick<Store, "db">, projectId: string, label: string, now = Date.now()): number | null {
  if (!open(store.db)) return null;
  const list = store.db.query<{ ms: number }, [string, string, number, number]>(
    "SELECT ended_at - started_at AS ms FROM mac_jobs WHERE project_id = ? AND label = ? AND started_at IS NOT NULL AND ended_at > ? AND (exit_code = 0 OR exit_code IS NULL AND source = 'hook') ORDER BY ended_at DESC LIMIT ?")
    .all(projectId, label, now - RECENT_MS, RECENT).map(row => row.ms).sort((a, b) => a - b);
  return list.length >= KNOWN ? list[list.length >> 1]! : null;
}

/** 이 글이 맡긴 일의 끝이나 오래 도는 것(run-jobs.ts JobNote.quiet)을 알린 것이면, 그 일을 맡긴 실행. */
export function jobTurnOf(store: Pick<Store, "db">, deliveryId: string): string | null {
  if (!open(store.db)) return null;
  return store.db.query<{ turn: string | null }, [string]>("SELECT turn_run_id AS turn FROM mac_jobs WHERE wake_delivery_id = ?").get(deliveryId)?.turn
    ?? store.db.query<{ turn: string | null }, [string]>("SELECT json_extract(job_json, '$.turn') AS turn FROM member_runs WHERE job_json IS NOT NULL AND json_extract(job_json, '$.quiet') = ?").get(deliveryId)?.turn ?? null;
}
/** 알린 글을 새 전달로 다시 넣었다(model-refusal.ts). 이음도 옮긴다. */
export function moveJobWake(store: Pick<Store, "db">, from: string, to: string): void {
  if (!open(store.db)) return;
  store.db.query("UPDATE mac_jobs SET wake_delivery_id = ? WHERE wake_delivery_id = ?").run(to, from);
  store.db.query("UPDATE member_runs SET job_json = json_set(job_json, '$.quiet', ?) WHERE job_json IS NOT NULL AND json_extract(job_json, '$.quiet') = ?").run(to, from);
}
/** at 에 이 실행들이 맡긴 일이 남아 있었는가: 기다리거나 돌거나, 끝났지만 알리는 글이 아직 들어가지 않았다. */
export function jobAwaited(store: Pick<Store, "db">, memberId: string, runIds: readonly string[], at: string): boolean {
  if (!open(store.db)) return false;
  const runs = JSON.stringify(runIds);
  return !!store.db.query(`SELECT 1 FROM member_runs WHERE member_id = ? AND job_json IS NOT NULL AND (state IN ('starting','running') OR json_extract(job_json, '$.told') IS NULL)
      AND json_extract(job_json, '$.turn') IN (SELECT value FROM json_each(?)) AND json_extract(job_json, '$.askedAt') <= ? LIMIT 1`).get(memberId, runs, Date.parse(at))
    || !!store.db.query(`SELECT 1 FROM mac_jobs j JOIN deliveries d ON d.id = j.wake_delivery_id WHERE j.turn_run_id IN (SELECT value FROM json_each(?)) AND j.queued_at <= ?
      AND (d.status IN ('queued','held','delivering') OR d.status = 'delivered' AND d.delivered_at > ?) LIMIT 1`).get(runs, Date.parse(at), at);
}
