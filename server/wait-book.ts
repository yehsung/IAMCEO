// 0.5.1: 적어 둔 기다림의 표(member_waits). 판정과 넣기는 waits.ts 가 한다. 명부와 비서의 제안처럼 읽기만 하는 곳은 이 파일만 쓴다.
// 판 번호를 올리지 않는다: 표를 더하기만 해 이전 판 서버도 이 DB 를 그대로 연다(mac-jobs.ts 와 같다).
import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import type { Store } from "./store.ts";

const TABLE = `CREATE TABLE IF NOT EXISTS member_waits (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, member_id TEXT NOT NULL,
  kind TEXT NOT NULL,                          -- assign(이어서 할 지시) | self(기다리는 까닭) | stuck(PM 에게 알린 멈춘 일)
  by_id TEXT, request_id TEXT, input_json TEXT, turns_json TEXT, reason TEXT NOT NULL,
  after_json TEXT, until_at INTEGER,
  state TEXT NOT NULL,                         -- waiting | done | cancelled | handed(PM 에게 넘김)
  met_at INTEGER, told_at INTEGER, owner_told_at INTEGER, delivery_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS member_waits_open ON member_waits(state, kind) WHERE state = 'waiting';
CREATE INDEX IF NOT EXISTS member_waits_member ON member_waits(member_id, kind);
CREATE TABLE IF NOT EXISTS member_wait_tools (member_id TEXT PRIMARY KEY, since INTEGER NOT NULL);   -- 이 팀장의 세션이 wait 칸을 처음 받은 때`;
const KEEP_MS = 60 * 86_400_000;

export type WaitKind = "assign" | "self" | "stuck";
export type WaitState = "waiting" | "done" | "cancelled" | "handed";
/** 앞사람과, 적을 때 그 사람이 들고 있던 전달. */
export interface WaitAfter { memberId: string; name: string; deliveryIds: string[] }
export interface MemberWait {
  id: string; projectId: string; memberId: string; kind: WaitKind;
  /** assign: 맡긴 PM. */
  byId: string | null;
  requestId: string | null;
  /** assign: 맡길 지시(waits.ts SavedAssign). 끝나면 지운다. */
  input: unknown;
  /** self: 기다리게 된 실행. */
  turns: string[];
  /** assign: 지시 첫 줄. self: 무엇을 기다리는지. stuck: 어느 멈춤인지(마지막 움직임의 때, ms). */
  reason: string;
  after: WaitAfter | null;
  untilAt: number | null;
  state: WaitState;
  metAt: number | null; toldAt: number | null; ownerToldAt: number | null; deliveryId: string | null; createdAt: number;
}
type Row = Record<string, string | number | null>;

const ready = new WeakMap<Database, boolean>();
/** 표가 없으면 만들고 오래된 줄을 지운다. 만들지 못해도 서버는 뜬다: 적어 둔 기다림을 쓰지 못할 뿐이다. */
export function hasWaits(store: Pick<Store, "db">): boolean {
  let ok = ready.get(store.db);
  if (ok === undefined) {
    try { store.db.exec(TABLE); store.db.query("DELETE FROM member_waits WHERE state != 'waiting' AND updated_at < ?").run(Date.now() - KEEP_MS); store.db.exec("DELETE FROM member_wait_tools WHERE member_id NOT IN (SELECT id FROM members)"); ok = true; }
    catch (error) { console.warn("[waits] 적어 둔 기다림의 표를 만들지 못했습니다:", (error as Error).message); ok = false; }
    ready.set(store.db, ok);
  }
  return ok;
}

/** 때를 적지 않은 팀장의 기다림을 다시 보는 때. */
export const SELF_MS = 2 * 3_600_000;
/** 때도 앞사람도 적지 않아 서버가 때를 정한 기다림(적은 때에서 꼭 두 시간의 배수다). */
export const vague = (w: MemberWait): boolean => w.kind === "self" && !w.after && w.untilAt !== null && (w.untilAt - w.createdAt) % SELF_MS === 0;

const read = (value: unknown): any => { try { return typeof value === "string" ? JSON.parse(value) : null; } catch { return null; } };
const toWait = (r: Row): MemberWait => ({
  id: r.id as string, projectId: r.project_id as string, memberId: r.member_id as string, kind: r.kind as WaitKind, byId: r.by_id as string | null, requestId: r.request_id as string | null,
  input: read(r.input_json), turns: read(r.turns_json) ?? [], reason: r.reason as string, after: read(r.after_json), untilAt: r.until_at as number | null, state: r.state as WaitState,
  metAt: r.met_at as number | null, toldAt: r.told_at as number | null, ownerToldAt: r.owner_told_at as number | null, deliveryId: r.delivery_id as string | null, createdAt: r.created_at as number,
});

/** 조건에 맞는 줄. where 는 이 서버의 코드가 쓴 글이다. */
export function findWaits(store: Pick<Store, "db">, where: string, ...args: (string | number)[]): MemberWait[] {
  return hasWaits(store) ? store.db.query<Row, (string | number)[]>(`SELECT * FROM member_waits WHERE ${where} ORDER BY rowid`).all(...args).map(toWait) : [];
}
/** 아직 기다리는 것(이어서 할 지시와 기다리는 까닭). */
export const waitingFor = (store: Pick<Store, "db">, memberIds: readonly string[]): MemberWait[] =>
  findWaits(store, "state = 'waiting' AND kind IN ('assign','self') AND member_id IN (SELECT value FROM json_each(?))", JSON.stringify(memberIds));

export function insertWait(store: Pick<Store, "db">, wait: Pick<MemberWait, "projectId" | "memberId" | "kind" | "reason"> & Partial<MemberWait>, now: number): string {
  const id = `wait_${randomBytes(8).toString("hex")}`, json = (value: unknown) => value === undefined || value === null ? null : JSON.stringify(value);
  store.db.query(`INSERT INTO member_waits (id, project_id, member_id, kind, by_id, request_id, input_json, turns_json, reason, after_json, until_at, state, met_at, told_at, owner_told_at, delivery_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', NULL, ?, NULL, ?, ?, ?)`)
    .run(id, wait.projectId, wait.memberId, wait.kind, wait.byId ?? null, wait.requestId ?? null, json(wait.input), json(wait.turns), wait.reason, json(wait.after), wait.untilAt ?? null, wait.toldAt ?? null, wait.deliveryId ?? null, now, now);
  return id;
}
/** 기다림을 끝낸다. 이미 끝난 것이면 거짓이다(두 번 깨우지 않는다). 지시 글은 지운다. */
export function endWait(store: Pick<Store, "db">, id: string, state: Exclude<WaitState, "waiting">, now: number, deliveryId: string | null = null): boolean {
  return store.db.query("UPDATE member_waits SET state = ?, input_json = NULL, delivery_id = COALESCE(?, delivery_id), updated_at = ? WHERE id = ? AND state = 'waiting'").run(state, deliveryId, now, id).changes > 0;
}
/** 조건이 찬 때(met_at)와 비서에게 말한 때(owner_told_at). */
export function stampWait(store: Pick<Store, "db">, id: string, column: "met_at" | "owner_told_at", now: number): void {
  store.db.query(`UPDATE member_waits SET ${column} = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
}
/** 대표가 다시 시작하라고 했다: 때를 지금으로 당긴다. 다음 틱에 서버가 적어 둔 지시를 넣거나 팀장을 깨운다. */
export function pullWait(store: Pick<Store, "db">, id: string, now: number): void {
  store.db.query("UPDATE member_waits SET until_at = ?, met_at = NULL, updated_at = ? WHERE id = ? AND state = 'waiting'").run(now, now, id);
}
/** 이 팀장의 세션이 wait 칸을 받았다. 처음 받은 때만 적는다. */
export function noteOffered(store: Pick<Store, "db">, memberId: string, now: number): void {
  if (hasWaits(store)) store.db.query("INSERT OR IGNORE INTO member_wait_tools (member_id, since) VALUES (?, ?)").run(memberId, now);
}
export function offeredSince(store: Pick<Store, "db">, memberId: string): number | null {
  return hasWaits(store) ? store.db.query<{ since: number }, [string]>("SELECT since FROM member_wait_tools WHERE member_id = ?").get(memberId)?.since ?? null : null;
}
