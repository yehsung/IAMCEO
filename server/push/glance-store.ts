// 0.3.4: 위젯·실시간 표시의 푸시 토큰(glance_subscriptions, server/db.ts). 기기와 종류마다 한 줄. 토큰은 어느 응답·로그에도 싣지 않는다.
import type { Database } from "bun:sqlite";
import type { GlancePushKind, GlancePushRegisterReq } from "../../shared/glance.ts";
import type { PushEnvironment } from "../../shared/push.ts";
import { textLang, type TextLang } from "../../shared/server-text.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** 활동은 8시간이 지나면 시스템이 끝낸다. */
export const ACTIVITY_LIFETIME_MS = 8 * HOUR;
/** 앱이 켜질 때마다 다시 올린다. 이만큼 오지 않은 등록은 지운다. */
export const GLANCE_RETENTION_MS = 90 * DAY;
const MAX_DEVICES = 50;

export interface GlanceSubscription {
  deviceId: string; kind: GlancePushKind; token: string; environment: PushEnvironment; language: TextLang;
  activityId: string | null;
  /** 밀리초. activity 만. */
  activityStartedAt: number | null;
  /** activity_start 만: push 로 연 때들(하루치), 이때까지 열지 않는다. */
  startLog: number[]; startAfter: number | null;
}
interface Row {
  device_id: string; kind: GlancePushKind; token: string; environment: PushEnvironment; language: string | null; activity_id: string | null;
  activity_started_at: number | null; start_log: string; start_after: number | null; ended_started_at: number | null; updated_at: string;
}
function subscription(row: Row): GlanceSubscription {
  let startLog: number[] = [];
  try { const saved: unknown = JSON.parse(row.start_log); if (Array.isArray(saved)) startLog = saved.filter((at): at is number => typeof at === "number"); } catch { /* 빈 기록으로 본다 */ }
  return { deviceId: row.device_id, kind: row.kind, token: row.token, environment: row.environment, language: textLang(row.language), activityId: row.activity_id,
    activityStartedAt: row.activity_started_at, startLog, startAfter: row.start_after };
}
const REVOKED = `auth_device_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth_devices a WHERE a.id=auth_device_id AND a.revoked_at IS NULL)`;

export class GlanceSubscriptions {
  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}
  /** 표를 만들지 못한 DB 에서는 등록을 받지 않는다. */
  ready(): boolean {
    try { this.db.query("SELECT 1 FROM glance_subscriptions LIMIT 1").get(); return true; } catch { return false; }
  }
  list(): GlanceSubscription[] {
    return this.db.query<Row, []>("SELECT * FROM glance_subscriptions ORDER BY device_id,kind").all().map(subscription);
  }
  private get(deviceId: string, kind: GlancePushKind): Row | null {
    return this.db.query<Row, [string, string]>("SELECT * FROM glance_subscriptions WHERE device_id=? AND kind=?").get(deviceId, kind);
  }
  /** replaced: 이 등록이 밀어낸 옛 활동(부르는 쪽이 end 를 보낸다). */
  register(request: GlancePushRegisterReq, language: TextLang | null, authDeviceId: string | null): { superseded: boolean; replaced: GlanceSubscription | null } {
    return this.db.transaction(() => {
      const now = this.now(), at = new Date(now).toISOString(), { deviceId, kind, environment } = request;
      const token = request.token.toLowerCase(), before = this.get(deviceId, kind);
      let startedAt: number | null = null, replaced: GlanceSubscription | null = null;
      if (kind === "activity") {
        startedAt = Math.min(request.activityStartedAt! * 1000, now);
        const other = before && before.activity_id !== request.activityId;
        // 서버가 끝냈거나 더 새 활동이 있으면 받지 않는다(옛 활동의 늦은 토큰이 새 활동을 밀어내지 않게).
        const ended = this.get(deviceId, "activity_start")?.ended_started_at ?? null;
        if ((other && startedAt < before.activity_started_at!) || (!before && ended !== null && startedAt <= ended)) return { superseded: true, replaced: null };
        if (other) replaced = subscription(before);
        this.db.query("UPDATE glance_subscriptions SET start_after=NULL WHERE device_id=? AND kind='activity_start'").run(deviceId);
      }
      this.db.query("DELETE FROM glance_subscriptions WHERE token=? AND environment=? AND kind=? AND device_id<>?").run(token, environment, kind, deviceId);
      this.db.query(`INSERT INTO glance_subscriptions (device_id,kind,token,environment,language,auth_device_id,activity_id,activity_started_at,registered_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(device_id,kind) DO UPDATE SET token=excluded.token,environment=excluded.environment,
        language=COALESCE(excluded.language,language),auth_device_id=excluded.auth_device_id,activity_id=excluded.activity_id,
        activity_started_at=excluded.activity_started_at,updated_at=excluded.updated_at`)
        .run(deviceId, kind, token, environment, language, authDeviceId, request.activityId ?? null, startedAt, at, at);
      this.db.query(`DELETE FROM glance_subscriptions WHERE device_id NOT IN
        (SELECT device_id FROM glance_subscriptions GROUP BY device_id ORDER BY MAX(updated_at) DESC,device_id LIMIT ?)`).run(MAX_DEVICES);
      return { superseded: false, replaced };
    }).immediate();
  }
  /** 앱의 해제. 활동만 없앤 것이면 holdMs 동안 push 로 다시 열지 않는다. */
  remove(deviceId: string, kinds: readonly GlancePushKind[], activityId: string | null, holdMs: number): number {
    return this.db.transaction(() => {
      let removed = 0;
      for (const kind of kinds) {
        const row = this.get(deviceId, kind);
        if (!row || (kind === "activity" && activityId !== null && row.activity_id !== activityId)) continue;
        if (kind === "activity") this.closeActivity(subscription(row), this.now() + holdMs);
        else this.drop(subscription(row));
        removed++;
      }
      return removed;
    }).immediate();
  }
  /** 토큰이 그대로일 때만 지운다(보내는 사이 새 토큰이 등록됐으면 남긴다). */
  drop(row: GlanceSubscription): void {
    this.db.query("DELETE FROM glance_subscriptions WHERE device_id=? AND kind=? AND token=?").run(row.deviceId, row.kind, row.token);
  }
  /** 끝난 활동을 지우고, 그 활동의 늦은 토큰을 다시 받지 않게 적어 둔다. */
  closeActivity(row: GlanceSubscription, startAfter: number | null = null): void {
    this.db.transaction(() => {
      this.drop(row);
      this.db.query(`UPDATE glance_subscriptions SET ended_started_at=MAX(COALESCE(ended_started_at,0),?),
        start_after=CASE WHEN ? IS NULL THEN start_after ELSE MAX(COALESCE(start_after,0),?) END WHERE device_id=? AND kind='activity_start'`)
        .run(row.activityStartedAt ?? 0, startAfter, startAfter, row.deviceId);
    })();
  }
  /** push 로 열었다. 앱이 새 활동의 토큰을 올릴 때까지 다시 열지 않는다(그 활동의 수명만큼). */
  recordStart(row: GlanceSubscription, at: number): void {
    this.db.query("UPDATE glance_subscriptions SET start_log=?,start_after=? WHERE device_id=? AND kind='activity_start'")
      .run(JSON.stringify([...row.startLog.filter(one => at - one < DAY), at]), at + ACTIVITY_LIFETIME_MS, row.deviceId);
  }
  /** 자격을 잃은 등록을 지우고 돌려준다. shared 면 공용 접속 코드로 올린 것도(코드가 바뀌었다). */
  removeRevoked(shared = false): GlanceSubscription[] {
    return this.db.query<Row, []>(`DELETE FROM glance_subscriptions WHERE ${REVOKED}${shared ? " OR auth_device_id IS NULL" : ""} RETURNING *`).all().map(subscription);
  }
  /** 수명이 다한 활동과 오래 오지 않은 등록. */
  prune(): void {
    const now = this.now();
    for (const row of this.list()) if (row.kind === "activity" && now - row.activityStartedAt! >= ACTIVITY_LIFETIME_MS) this.closeActivity(row);
    this.db.query("DELETE FROM glance_subscriptions WHERE updated_at<?").run(new Date(now - GLANCE_RETENTION_MS).toISOString());
  }
}
