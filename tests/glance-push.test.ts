// 0.3.4 위젯·실시간 표시의 보내기(server/push/glance.ts, glance-store.ts, glance-sender.ts): 묶기·간격·끝내기·다시 시작·토큰 만료·크기.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Glance, GlanceActivityState, GlanceItem } from "../shared/glance.ts";
import { DEFAULT_PUSH_BUNDLE_ID } from "../shared/push.ts";
import type { WsEvent } from "../shared/types.ts";
import { openDb } from "../server/db.ts";
import { APNsClient, type APNsResult, type APNsTransport, type APNsTransportRequest, type APNsTransportResult } from "../server/push/apns.ts";
import { loadAPNsConfig } from "../server/push/config.ts";
import { activityEndBody, activityStartBody, activityUpdateBody, GLANCE_PAYLOAD_LIMIT, GlanceSender, widgetPushBody, type GlancePush } from "../server/push/glance-sender.ts";
import { GlanceSubscriptions } from "../server/push/glance-store.ts";
import { GlancePusher, GLANCE_TIMING as T, numbersMoved } from "../server/push/glance.ts";
import { createPushClient } from "../server/push/relay.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const SECOND = 1_000, MINUTE = 60_000, HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-23T00:00:00.000Z");
const DEVICE = "0b6f3c1e-7d2a-4f5b-8e9c-1a2b3c4d5e6f";
const ACCEPTED: APNsResult = { state: "accepted", reason: "accepted", status: 200 };
interface Sent { at: number; push: GlancePush; aps: Record<string, any> }

function fixture(options: { available?: boolean } = {}) {
  const db = openDb(":memory:");
  let now = START, timer: { run: () => void; at: number } | null = null, reads = 0, works = 0, ready = true;
  const sent: Sent[] = [], work = { working: 1, waiting: 0, blocked: 0, resting: 0, headline: "시험 중" as string | null, items: [] as GlanceItem[], more: undefined as number | undefined };
  const host = { cpuPct: 40, waitingIds: [] as string[] };
  let reply: (push: GlancePush) => APNsResult = () => ACCEPTED;
  const subscriptions = new GlanceSubscriptions(db, () => now);
  const listeners = new Set<(event: WsEvent) => void>();
  const pusher = new GlancePusher({ subscriptions, serverId: () => "server-1", now: () => now, ready: () => ready,
    work: () => { works++; return { work: { ...work, waiting: host.waitingIds.length }, waitingIds: [...host.waitingIds] }; },
    read: async (): Promise<Glance> => { reads++; return { observedAt: new Date(now).toISOString(), work: { ...work, waiting: host.waitingIds.length },
      host: { name: "Mac-mini", cpuPct: host.cpuPct, memUsedBytes: 50, memTotalBytes: 100, memPressure: "normal", diskFreeBytes: 500, diskTotalBytes: 1000, battery: null }, limits: [] }; },
    sender: { available: () => options.available !== false, close: () => undefined,
      send: async push => { sent.push({ at: now - START, push, aps: JSON.parse(push.body).aps }); return reply(push); } },
    setTimer: (run, ms) => timer = { run, at: now + ms }, clearTimer: old => { if (timer === old) timer = null; } });
  pusher.start({ subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } });
  cleanups.push(async () => { await pusher.stop(); db.close(); });
  /** 시계를 돌리며 그 사이의 타이머를 차례로 울린다. */
  const advance = async (ms: number) => {
    const end = now + ms;
    while (timer && timer.at <= end) { const due: { run: () => void; at: number } = timer; timer = null; now = Math.max(now, due.at); due.run(); await new Promise(resolve => setImmediate(resolve)); }
    now = end;
  };
  const emit = (type: WsEvent["type"] = "member") => { for (const listener of listeners) listener({ type } as WsEvent); };
  const token = (kind: "widget" | "activity" | "activity_start", value: string, extra: object = {}) => pusher.register({ deviceId: DEVICE, kind, token: value, environment: "production",
    ...(kind === "activity" ? { activityId: `act-${value}`, activityStartedAt: Math.floor(now / 1000) } : {}), ...extra }, "ko", null);
  const events = () => sent.map(one => [one.aps.event ?? "widget", one.push.token, one.at / SECOND]);
  return { db, pusher, subscriptions, sent, work, host, advance, emit, token, events, scheduled: () => timer !== null, reads: () => reads, works: () => works,
    reply: (next: typeof reply) => { reply = next; }, setReady: (value: boolean) => { ready = value; }, kinds: () => subscriptions.list().map(row => row.kind) };
}

describe("때 맞추기", () => {
  test("등록이 없으면 재지도 세지도 않고 타이머도 없다", async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++) { f.emit(); await f.advance(MINUTE); }
    expect([f.reads(), f.works(), f.sent.length, f.scheduled()]).toEqual([0, 0, 0, false]);
    // 다 지우면 다시 조용해진다.
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    expect(f.pusher.remove(DEVICE, "live", null)).toBe(1);
    await f.advance(HOUR);
    const [reads, works] = [f.reads(), f.works()];
    f.emit(); await f.advance(HOUR);
    expect([f.reads(), f.works(), f.scheduled()]).toEqual([reads, works, false]);
  });

  test("일 상태가 바뀌면 10초로 묶어 한 번(우선순위 5)", async () => {
    const f = fixture();
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    f.sent.length = 0;
    await f.advance(15 * SECOND);
    for (let i = 0; i < 9; i++) { f.work.working = 2 + i; f.emit(); await f.advance(SECOND); }
    expect(f.sent).toHaveLength(0);
    await f.advance(SECOND);
    expect(f.events()).toEqual([["update", "aa", 35]]);
    expect(f.sent[0]!.aps["content-state"].working).toBe(10);
    expect(f.sent[0]!.push).toMatchObject({ priority: 5, type: "liveactivity" });
    expect(f.sent[0]!.aps["stale-date"] - f.sent[0]!.aps.timestamp).toBe(600);
  });

  test("0.5.1: 보이는 줄은 그대로여도 남은 일 수(more)가 바뀌면 보낸다", async () => {
    const f = fixture();
    f.token("activity", "aa"); await f.advance(70 * SECOND);
    f.sent.length = 0;
    for (const more of [3, 2, undefined]) { f.work.more = more; f.emit(); await f.advance(70 * SECOND); }
    expect(f.sent.map(one => [one.push.priority, one.aps["content-state"].more])).toEqual([[5, 3], [5, 2], [5, undefined]]);
  });

  test("숫자만 바뀌면 60초에 한 번까지, 눈에 띄게 바뀐 때만. 그대로여도 5분마다 stale-date 를 미룬다", async () => {
    const f = fixture();
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    f.host.cpuPct = 80; f.emit("projects"); await f.advance(30 * SECOND);
    expect(f.sent).toHaveLength(1);
    await f.advance(30 * SECOND);
    expect(f.events().at(-1)).toEqual(["update", "aa", 70]);
    f.host.cpuPct = 82; await f.advance(4 * MINUTE);
    expect(f.sent).toHaveLength(2);
    await f.advance(MINUTE);
    expect(f.events().at(-1)).toEqual(["update", "aa", 370]);
    const base: GlanceActivityState = { ...f.sent[0]!.aps["content-state"] };
    expect(numbersMoved(base, { ...base, memPct: base.memPct! + 1, diskFreeBytes: 495 })).toBe(false);
    for (const moved of [{ memPct: 52 }, { diskFreeBytes: 490 }, { memPressure: "critical" as const }, { cpuPct: null }]) expect(numbersMoved(base, { ...base, ...moved })).toBe(true);
  });

  test("새 결재만 우선순위 10. 보내지 못했으면 다음에도 10, 결재가 줄어든 것은 5", async () => {
    const f = fixture();
    f.host.waitingIds = ["old"];
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    expect(f.sent.at(-1)!.push.priority).toBe(5);
    f.reply(() => ({ state: "retry", reason: "network_error" }));
    f.host.waitingIds = ["old", "new"]; f.emit("decision"); await f.advance(10 * SECOND);
    f.reply(() => ACCEPTED);
    await f.advance(MINUTE);
    expect(f.sent.slice(-2).map(one => one.push.priority)).toEqual([10, 10]);
    f.host.waitingIds = ["new"]; f.emit("decision"); await f.advance(10 * SECOND);
    expect(f.sent.at(-1)!.push.priority).toBe(5);
  });

  test("일 이벤트가 이어져도 일 상태가 그대로면 60초에 한 번만 잰다", async () => {
    const f = fixture();
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    const before = f.reads();
    for (let i = 0; i < 30; i++) { f.emit(); await f.advance(10 * SECOND); }
    expect(f.works()).toBeGreaterThan(20);
    expect(f.reads() - before).toBeLessThanOrEqual(6);
    // 잰 때가 바뀌어도 5분마다 stale-date 는 밀리고, 일 상태가 바뀌면 바로 재서 보낸다.
    expect(f.sent.length).toBeGreaterThanOrEqual(2);
    const [reads, sent] = [f.reads(), f.sent.length];
    f.work.working = 7; f.emit(); await f.advance(10 * SECOND);
    expect([f.reads(), f.sent.length]).toEqual([reads + 1, sent + 1]);
  });

  test("같은 것을 다시 답하게 됐어도 몇 분 안에는 우선순위 10 을 한 번만 쓴다", async () => {
    const f = fixture();
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    f.sent.length = 0;
    for (const ids of [["member:a"], [], ["member:a"], [], ["member:a", "member:b"]]) { f.host.waitingIds = ids; f.emit(); await f.advance(20 * SECOND); }
    expect(f.sent.map(one => [one.aps["content-state"].waiting, one.push.priority])).toEqual([[1, 10], [0, 5], [1, 5], [0, 5], [2, 10]]);
    f.host.waitingIds = []; f.emit(); await f.advance(T.urgentGapMs);
    f.host.waitingIds = ["member:a"]; f.emit(); await f.advance(10 * SECOND);
    expect(f.sent.at(-1)!.push.priority).toBe(10);
  });

  test("서버가 상태를 되살리는 동안은 보내지 않는다", async () => {
    const f = fixture();
    f.setReady(false); f.token("activity", "aa"); await f.advance(MINUTE);
    expect([f.sent.length, f.works()]).toEqual([0, 0]);
    f.setReady(true); await f.advance(10 * SECOND);
    expect(f.sent).toHaveLength(1);
  });
});

describe("끝내기와 다시 시작", () => {
  const live = async () => {
    const f = fixture();
    f.token("activity", "aa"); f.token("activity_start", "bb");
    await f.advance(10 * SECOND);
    return f;
  };
  test("60분 조용하면 끝내고(바로 사라지게), 일이 1분 넘게 이어지면 push 로 연다. 앱이 새 토큰을 올릴 때까지 되풀이하지 않는다", async () => {
    const f = await live();
    f.work.working = 0; f.emit(); await f.advance(59 * MINUTE);
    expect(f.sent.some(one => one.aps.event === "end")).toBe(false);
    await f.advance(2 * MINUTE);
    const end = f.sent.at(-1)!;
    expect(end.aps).toMatchObject({ event: "end", "content-state": { working: 0 } });
    expect(end.aps["dismissal-date"]).toBeLessThan(end.aps.timestamp);
    expect(f.kinds()).toEqual(["activity_start"]);
    f.sent.length = 0;
    // 잠깐 일한 것으로는 열지 않는다.
    f.work.working = 1; f.emit(); await f.advance(20 * SECOND); f.work.working = 0; f.emit(); await f.advance(10 * MINUTE);
    expect(f.sent).toEqual([]);
    f.work.working = 1; f.emit(); await f.advance(2 * MINUTE);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]!.push).toMatchObject({ priority: 10, token: "bb" });
    expect(f.sent[0]!.aps).toMatchObject({ event: "start", "attributes-type": "GlanceActivityAttributes", "input-push-token": 1, alert: { title: "IAMCEO", body: "AI 팀이 일을 시작했습니다." },
      attributes: { serverId: "server-1", host: "Mac-mini" } });
    expect(f.sent[0]!.aps.alert.sound).toBeUndefined();
    for (let i = 0; i < 7; i++) { f.emit(); await f.advance(HOUR); }
    expect(f.sent).toHaveLength(1);
    // 옛 활동의 늦은 토큰은 받지 않고, 새 활동의 토큰을 받으면 이어서 갱신한다.
    expect(f.token("activity", "aa", { activityStartedAt: START / 1000 })).toEqual({ state: "superseded" });
    expect(f.token("activity", "cc", { activityStartedAt: f.sent[0]!.aps.attributes.startedAt })).toEqual({ state: "registered" });
    await f.advance(10 * SECOND);
    expect(f.sent.at(-1)!.aps.event).toBe("update");
  });

  test("오래 조용한 뒤에 켠 활동은 켠 때부터 60분을 센다", async () => {
    const f = fixture();
    f.work.working = 0; f.token("widget", "ee"); await f.advance(10 * SECOND); await f.advance(5 * HOUR);
    f.token("activity", "aa"); await f.advance(59 * MINUTE);
    expect(f.kinds()).toEqual(["activity", "widget"]);
    await f.advance(3 * MINUTE);
    expect(f.kinds()).toEqual(["widget"]);
  });

  test("답할 것이 남아 있으면 조용해도 끝내지 않는다", async () => {
    const f = await live();
    f.work.working = 0; f.host.waitingIds = ["d"]; f.emit(); await f.advance(3 * HOUR);
    expect(f.kinds()).toEqual(["activity", "activity_start"]);
  });

  test("7시간 45분에 일하는 중이면 새로 열고 나서 옛것을 끝낸다. 열기가 잠깐 안 되면 옛것을 두고 다시 한다", async () => {
    const f = await live();
    await f.advance(T.renewMs - 5 * MINUTE);
    f.sent.length = 0;
    f.reply(push => push.token === "bb" ? { state: "retry", reason: "server_error" } : ACCEPTED);
    await f.advance(6 * MINUTE);
    expect(f.kinds()).toContain("activity");
    expect(f.sent.some(one => one.aps.event === "end")).toBe(false);
    f.reply(() => ACCEPTED); f.sent.length = 0;
    await f.advance(MINUTE);
    expect(f.sent.map(one => [one.aps.event, one.push.token])).toEqual([["start", "bb"], ["end", "aa"]]);
    expect(f.sent[0]!.aps.alert.body).toContain("이어서");
    expect(f.kinds()).toEqual(["activity_start"]);
  });

  test("7시간 45분에 일이 없으면(답할 것만 남음) 끝내기만 한다", async () => {
    const f = await live();
    f.work.working = 0; f.host.waitingIds = ["d"]; f.emit();
    await f.advance(T.renewMs + MINUTE);
    expect(f.sent.filter(one => one.aps.event !== "update").map(one => one.aps.event)).toEqual(["end"]);
  });

  test("push 로 여는 것은 하루 여섯 번까지", async () => {
    const f = fixture();
    f.token("activity_start", "bb");
    for (let i = 0; i < 9; i++) {
      f.work.working = 1; f.emit(); await f.advance(2 * MINUTE);
      const start = f.sent.filter(one => one.aps.event === "start");
      if (i < 6) f.token("activity", `c${i}`, { activityStartedAt: start.at(-1)!.aps.attributes.startedAt });
      f.work.working = 0; f.emit(); await f.advance(64 * MINUTE);
    }
    expect(f.sent.filter(one => one.aps.event === "start")).toHaveLength(6);
  });

  test("다른 활동을 등록하면 옛 활동을 끝낸다", async () => {
    const f = await live();
    await f.advance(MINUTE); f.sent.length = 0;
    f.token("activity", "dd"); await f.advance(0);
    expect(f.sent.map(one => [one.aps.event, one.push.token])).toEqual([["end", "aa"], ["update", "dd"]]);
    expect(f.subscriptions.list().find(row => row.kind === "activity")!.token).toBe("dd");
  });
});

describe("실패와 토큰 만료", () => {
  const quiet = async () => {
    const f = fixture();
    f.token("activity", "aa"); f.token("activity_start", "bb"); await f.advance(10 * SECOND);
    f.work.working = 0; f.emit(); await f.advance(HOUR);
    f.sent.length = 0;
    return f;
  };
  const ends = (f: ReturnType<typeof fixture>) => f.sent.filter(one => one.aps.event === "end");
  for (const state of ["unknown", "unavailable", "retry"] as const) test(`끝내기가 닿았는지 모르면(${state}) 간격을 벌려 다시 보낸다`, async () => {
    const f = await quiet();
    f.reply(push => push.token === "aa" ? { state, reason: "network_error" } : ACCEPTED);
    await f.advance(2 * MINUTE);
    const first = ends(f).length;
    expect(first).toBeGreaterThanOrEqual(1);
    // 그 사이의 일 이벤트가 다시 보내는 때를 당기지 않는다.
    for (let i = 0; i < 60; i++) { f.emit(); await f.advance(10 * SECOND); }
    expect(ends(f).length).toBeGreaterThan(first);
    expect(ends(f).length).toBeLessThanOrEqual(6);
    f.reply(() => ACCEPTED); await f.advance(HOUR);
    const done = ends(f).length;
    await f.advance(3 * HOUR);
    expect(ends(f)).toHaveLength(done);
    // 닿았는지 모르는 끝내기 때문에 다음 시작이 막히지 않는다.
    f.work.working = 1; f.emit(); await f.advance(2 * MINUTE);
    expect(f.sent.at(-1)!.aps.event).toBe("start");
  });
  test("끝내기는 활동의 수명(8시간)이 지나거나 토큰이 죽으면 그만둔다", async () => {
    const f = await quiet();
    f.reply(() => ({ state: "unknown", reason: "network_error" }));
    await f.advance(9 * HOUR);
    expect(ends(f).length).toBeLessThan(16);
    const count = f.sent.length;
    await f.advance(5 * HOUR);
    expect([f.sent.length, f.kinds()]).toEqual([count, ["activity_start"]]);
    const g = await quiet();
    g.reply(() => gone); await g.advance(HOUR);
    expect(ends(g)).toHaveLength(1);
    expect(g.subscriptions.list()[0]!.startAfter).toBeNull();
  });
  test("끝내기를 다시 보내는 사이 같은 활동이 다시 등록되면 그만둔다(접속 코드를 바꾼 뒤 다시 연결)", async () => {
    const f = fixture();
    f.token("activity", "aa"); await f.advance(10 * SECOND);
    f.reply(() => ({ state: "unknown", reason: "network_error" }));
    f.pusher.accessRevoked(true); await f.advance(SECOND);
    expect(ends(f)).toHaveLength(1);
    f.reply(() => ACCEPTED);
    f.token("activity", "AA", { activityId: "act-aa" }); await f.advance(20 * MINUTE);
    expect(ends(f)).toHaveLength(1);
    expect(f.sent.at(-1)!.aps.event).toBe("update");
  });
  test("새로 연 뒤 옛것 끝내기가 안 돼도 또 열지 않는다", async () => {
    const f = fixture();
    f.token("activity", "aa"); f.token("activity_start", "bb"); await f.advance(T.renewMs - MINUTE);
    f.sent.length = 0;
    f.reply(push => push.token === "aa" ? { state: "retry", reason: "network_error" } : ACCEPTED);
    await f.advance(14 * MINUTE);
    expect(f.sent.filter(one => one.aps.event === "start")).toHaveLength(1);
    expect(ends(f).length).toBeGreaterThan(1);
  });

  const gone: APNsResult = { state: "invalid", reason: "ExpiredToken", status: 410 };
  test("410·BadDeviceToken 이면 그 줄만 지우고, 활동이면 4시간 동안 다시 열지 않는다", async () => {
    const f = fixture();
    f.token("activity", "aa"); f.token("activity_start", "bb"); f.token("widget", "ee");
    f.reply(push => push.token === "aa" ? gone : ACCEPTED);
    await f.advance(10 * SECOND);
    expect(f.kinds()).toEqual(["activity_start", "widget"]);
    await f.advance(T.dismissedMs - MINUTE);
    expect(f.sent.some(one => one.aps.event === "start")).toBe(false);
    f.emit(); await f.advance(2 * MINUTE);
    expect(f.sent.at(-1)!.aps.event).toBe("start");
    f.reply(() => ({ state: "invalid", reason: "BadDeviceToken", status: 400 }));
    f.work.working = 5; f.emit(); await f.advance(T.widgetGapMs);
    expect(f.kinds()).toEqual(["activity_start"]);
  });

  test("보내는 사이 새 토큰이 등록됐으면 옛 토큰의 410 이 새 줄을 지우지 않는다", async () => {
    const f = fixture();
    f.token("activity", "aa");
    f.reply(push => { if (push.token === "aa") f.token("activity", "ab", { activityId: "act-aa" }); return push.token === "aa" ? gone : ACCEPTED; });
    await f.advance(30 * SECOND);
    expect(f.subscriptions.list().map(row => row.token)).toEqual(["ab"]);
    expect(f.sent.at(-1)!.push.token).toBe("ab");
  });

  test("연결 오류는 1분, 거절·설정 오류는 10분 쉬고 다시 한다. 로그에 토큰을 적지 않는다", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const f = fixture();
      f.token("activity", "aabbccdd");
      f.reply(() => ({ state: "retry", reason: "network_error" })); await f.advance(3 * MINUTE);
      expect(f.sent).toHaveLength(3);
      f.reply(() => ({ state: "unavailable", reason: "auth_failed", status: 403 })); f.sent.length = 0;
      await f.advance(21 * MINUTE);
      expect(f.sent).toHaveLength(3);
      expect(f.kinds()).toEqual(["activity"]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("aabbccdd");
    } finally { warn.mockRestore(); }
  });

  test("90일 오지 않은 등록과 수명이 다한 활동을 지운다", async () => {
    const f = fixture();
    f.token("widget", "ee"); f.token("activity", "aa", { activityStartedAt: START / 1000 - 9 * 3600 });
    await f.advance(10 * SECOND);
    expect(f.kinds()).toEqual(["widget"]);
    await f.advance(91 * 24 * HOUR); f.emit(); await f.advance(10 * SECOND);
    expect(f.kinds()).toEqual([]);
  });
});

test("위젯: 답할 것이 새로 생기면 2분, 그 밖의 일 상태는 10분 간격. 숫자·글만 바뀌면 보내지 않고 재지도 않는다", async () => {
  const f = fixture();
  f.token("widget", "ee"); await f.advance(HOUR);
  expect(f.sent).toEqual([]);
  f.work.working = 2; f.emit(); await f.advance(10 * SECOND);
  expect(f.sent.map(one => [one.push.type, one.push.priority, one.push.body])).toEqual([["widgets", 5, '{"aps":{"content-changed":true}}']]);
  f.work.working = 3; f.emit(); await f.advance(5 * MINUTE);
  expect(f.sent).toHaveLength(1);
  f.host.waitingIds = ["d"]; f.emit("decision"); await f.advance(10 * SECOND);
  expect(f.sent).toHaveLength(2);
  f.work.working = 4; f.emit(); await f.advance(9 * MINUTE);
  expect(f.sent).toHaveLength(2);
  await f.advance(MINUTE);
  expect(f.sent).toHaveLength(3);
  f.work.headline = "다른 글"; f.host.cpuPct = 99; f.emit(); await f.advance(HOUR);
  expect(f.sent).toHaveLength(3);
  expect(f.reads()).toBe(0);
});

test("4KB 를 넘지 않게 하는 일부터 줄인다. 숫자는 남는다", () => {
  const item = { id: "m", name: "이".repeat(40), project: "프".repeat(40), doing: "일".repeat(80), state: "working" as const, since: 1 };
  const state: GlanceActivityState = { observedAt: 1, cpuPct: 1, memPct: 2, memPressure: "normal", diskFreeBytes: 3, diskTotalBytes: 4, working: 5, waiting: 6, blocked: 7, resting: 8, headline: "상".repeat(120), items: [item, item, item] };
  const attributes = { serverId: randomUUID(), host: "호".repeat(40), startedAt: 1 };
  const bodies = (content: GlanceActivityState) => [activityStartBody(attributes, content, "ko", "started", START, START), activityUpdateBody(content, START, START), activityEndBody(content, START)];
  // 정한 길이 안의 가장 긴 한국어 값은 줄이지 않고 그대로 들어간다.
  for (const body of bodies(state)) { expect(Buffer.byteLength(body)).toBeLessThanOrEqual(GLANCE_PAYLOAD_LIMIT); expect(JSON.parse(body).aps["content-state"].items).toHaveLength(3); }
  for (const body of bodies({ ...state, items: Array(3).fill({ ...item, doing: "\u0001".repeat(300) }) })) {
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(GLANCE_PAYLOAD_LIMIT);
    expect(JSON.parse(body).aps["content-state"].items.length).toBeLessThan(3);
    expect(JSON.parse(body).aps["content-state"]).toMatchObject({ working: 5, waiting: 6, cpuPct: 1 });
  }
  expect(JSON.parse(activityUpdateBody({ ...state, headline: "\u0001".repeat(2000) }, START, START)).aps["content-state"]).toMatchObject({ headline: null, items: [], working: 5 });
});

describe("APNs 요청", () => {
  function signed(production = true) {
    const runtime = createIsolatedRuntime();
    cleanups.push(() => runtime.stop());
    const path = join(runtime.paths.configDir, "test.p8");
    writeFileSync(path, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    const entry = { keyId: "TESTKEY123", teamId: "TEAMID1234", bundleId: DEFAULT_PUSH_BUNDLE_ID, privateKeyPath: path };
    writeFileSync(join(runtime.paths.iamceoHome, "apns.json"), JSON.stringify(production ? { sandbox: entry, production: entry } : { sandbox: entry }), { mode: 0o600 });
    return { home: runtime.paths.iamceoHome, config: loadAPNsConfig(runtime.paths.iamceoHome) };
  }
  class FakeTransport implements APNsTransport {
    requests: APNsTransportRequest[] = [];
    constructor(readonly reply: (index: number) => APNsTransportResult = () => ({ type: "response", status: 200, headers: {}, body: "" })) {}
    async send(request: APNsTransportRequest) { this.requests.push(request); return this.reply(this.requests.length - 1); }
    close() { /* 닫을 연결이 없다 */ }
  }
  const push = (extra: Partial<GlancePush> = {}): GlancePush => ({ environment: "production", token: "aa01", type: "widgets", priority: 5, expiresAt: START + HOUR, body: widgetPushBody(), ...extra });

  test("topic·종류·우선순위가 문서와 같고, 서명 토큰은 알림 길과 같은 것을 쓴다", async () => {
    const { config } = signed(), alerts = new FakeTransport(), live = new FakeTransport();
    const client = new APNsClient(config, { transport: alerts, now: () => START });
    const sender = new GlanceSender(environment => client.signer(environment), { transport: live, now: () => START });
    expect(await sender.send(push())).toMatchObject({ state: "accepted" });
    expect(await sender.send(push({ type: "liveactivity", priority: 10 }))).toMatchObject({ state: "accepted" });
    expect(live.requests.map(one => [one.headers["apns-topic"], one.headers["apns-push-type"], one.headers["apns-priority"], one.headers[":path"], one.headers[":authority"]])).toEqual([
      ["com.yehsung.iamceo.push-type.widgets", "widgets", "5", "/3/device/aa01", "api.push.apple.com"],
      ["com.yehsung.iamceo.push-type.liveactivity", "liveactivity", "10", "/3/device/aa01", "api.push.apple.com"]]);
    await client.send({ environment: "production", deviceToken: "AA", deliveryId: randomUUID(), eventId: randomUUID(), serverId: randomUUID(), kind: "test", target: { screen: "home" },
      occurredAt: new Date(START).toISOString(), expiresAt: new Date(START + MINUTE).toISOString() });
    expect(alerts.requests[0]!.headers.authorization).toBe(live.requests[0]!.headers.authorization);
    expect(alerts.requests[0]!.headers["apns-topic"]).toBe("com.yehsung.iamceo");
    expect(await sender.send(push({ token: "zz" }))).toMatchObject({ state: "failed" });
    expect(live.requests).toHaveLength(2);
  });

  test("이쪽의 거절은 알림 길을 멈추지 않는다. 만료된 서명 토큰은 한 번만 새로 만들어 다시 보낸다", async () => {
    const { config } = signed();
    let now = START;
    const client = new APNsClient(config, { transport: new FakeTransport(), now: () => now });
    const expired: APNsTransportResult = { type: "response", status: 403, headers: {}, body: JSON.stringify({ reason: "ExpiredProviderToken" }) };
    const live = new FakeTransport(index => index === 1 || index > 2 ? expired : { type: "response", status: 200, headers: {}, body: "" });
    const sender = new GlanceSender(environment => client.signer(environment), { transport: live, now: () => now });
    await sender.send(push());
    now += 30 * MINUTE;
    expect(await sender.send(push())).toMatchObject({ state: "accepted" });
    expect(live.requests).toHaveLength(3);
    expect(live.requests[2]!.headers.authorization).not.toBe(live.requests[1]!.headers.authorization);
    expect(await sender.send(push())).toMatchObject({ state: "unavailable" });
    expect(live.requests).toHaveLength(4);
    expect(client.status().every(provider => provider.state === "ready")).toBe(true);
  });

  test("키가 없는 환경과 중계만 있는 설치로는 보내지 않는다", async () => {
    const { home, config } = signed(false);
    const router = createPushClient({ home, apnsConfig: config, relayUrl: "https://relay.invalid" });
    cleanups.push(() => router.close());
    expect(router.relay).not.toBeNull();
    const live = new FakeTransport(), sender = new GlanceSender(environment => router.signer(environment), { transport: live });
    expect([sender.available("sandbox"), sender.available("production")]).toEqual([true, false]);
    expect(await sender.send(push())).toMatchObject({ state: "unavailable", reason: "unconfigured" });
    sender.close();
    expect(sender.available("sandbox")).toBe(false);
    expect(live.requests).toHaveLength(0);
  });
});
