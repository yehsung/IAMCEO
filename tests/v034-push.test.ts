// 0.3.4: 비서 글마다 iPhone 알림 한 번(12-23 대표: "실제 사람들이랑 마치 카톡 주고받는것처럼"). 같은 결재로 두 번 울리지 않는다.
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { APNS_TTL_MS, buildAPNsPayload, serializeAPNsPayload, type APNsNotification } from "../server/push/apns.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { relayPushBody } from "../server/push/relay.ts";
import { PushStore } from "../server/push/store.ts";
import { parsePushRequest } from "../relay/functions/src/push-request.ts";
import { DEFAULT_PUSH_BUNDLE_ID, PUSH_SECRETARY_DECISION_DELAY_MS, pushPreferenceOf } from "../shared/push.ts";
import type { MessageKind } from "../shared/types.ts";
import { secretaryOn, withWorker } from "./secretary-fixture.ts";

async function boot() {
  const t = await secretaryOn();
  const push = new PushStore(t.store.db, { providers: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }] });
  // 기기를 등록할 수 있는 알림 저장소로 바꿔 끼운다(기록은 Store 가 글·결재를 쓰는 그 자리에서 한다).
  (t.store as unknown as { recorder: PushEventRecorder }).recorder = new PushEventRecorder(push);
  const device = push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "sandbox", deviceToken: "ab", authorization: "authorized" });
  push.patchDevice(device.id, { expectedRevision: device.revision, enabled: true });
  t.store.db.query("UPDATE members SET status='idle' WHERE id=?").run(t.secretary.id);
  const say = (memberId: string, kind: MessageKind, extra: { decisionId?: string; mine?: boolean } = {}) =>
    t.store.createMessage({ projectId: t.project.id, memberId, who: t.store.requireMember(memberId).name, kind, title: "", body: "비밀 글", ...extra });
  const decide = () => t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "PM", title: "비밀 결재", options: [] });
  const pending = () => push.listEvents().filter(e => push.listDeliveries(e.id).some(d => d.state === "queued")).map(e => e.kind);
  const first = (kind: string) => push.listDeliveries(push.listEvents().find(e => e.kind === kind)!.id)[0]!;
  return { ...t, push, say, decide, pending, first };
}

describe("비서 글마다 알림", () => {
  test("답·진행·알림·완료·막힘 글마다 한 번씩, 완료도 2분씩 묶지 않는다", async () => {
    const t = await boot();
    for (const kind of ["답변", "진행", "알림", "완료", "완료", "막힘"] as const) t.say(t.secretary.id, kind);
    expect(t.pending()).toEqual(["secretary_reply", "secretary_reply", "secretary_reply", "report_complete", "report_complete", "report_blocked"]);
    expect(t.push.listEvents()[0]!.target).toMatchObject({ screen: "chat", projectId: t.project.id, memberId: t.secretary.id });
  });

  test("내 글, 시스템 글, PM·팀장의 팀 소식은 알리지 않는다", async () => {
    const t = await boot();
    t.say(t.secretary.id, "답변", { mine: true }); t.say(t.secretary.id, "시스템"); t.say(t.pm.id, "답변"); t.say(t.pm.id, "완료");
    t.say((await withWorker(t)).id, "막힘");
    expect(t.push.listEvents()).toEqual([]);
  });

  test("새 결재는 2분 미루고, 그 안에 비서가 전하면 비서 글 알림 하나만 간다", async () => {
    const t = await boot();
    const before = Date.now();
    const decision = t.decide();
    const wait = Date.parse(t.first("decision").nextAttemptAt) - before;
    expect(wait).toBeGreaterThanOrEqual(PUSH_SECRETARY_DECISION_DELAY_MS - 5); expect(wait).toBeLessThan(PUSH_SECRETARY_DECISION_DELAY_MS + 5_000);
    t.say(t.secretary.id, "막힘", { decisionId: decision.id });
    expect(t.pending()).toEqual(["secretary_reply"]);
    expect(t.first("decision").state).toBe("cancelled");
  });

  test("다른 결재를 전한 글은 그 결재만 거둔다. 비서가 못 전하면 결재 알림이 그대로 남는다", async () => {
    const t = await boot();
    const first = t.decide(); t.decide();
    t.say(t.secretary.id, "알림", { decisionId: first.id });
    expect(t.pending()).toEqual(["decision", "secretary_reply"]);
  });

  test("비서가 멈췄거나 잠들었으면 결재 알림을 미루지 않는다", async () => {
    for (const status of ["error", "asleep", "offline", "blocked"]) {
      const t = await boot();
      t.store.db.query("UPDATE members SET status=? WHERE id=?").run(status, t.secretary.id);
      t.decide();
      expect(Date.parse(t.first("decision").nextAttemptAt)).toBeLessThanOrEqual(Date.now());
    }
  });
});

describe("알림 글", () => {
  test("정해진 문구와 식별자만 싣는다. Mac 이 직접 보낼 때와 중계가 만들 때 같다. 설정 칸은 없다", () => {
    const now = Date.now();
    const notification: APNsNotification = { environment: "production", deviceToken: "ab".repeat(32), deliveryId: randomUUID(), eventId: randomUUID(), serverId: randomUUID(), kind: "secretary_reply",
      target: { screen: "chat", projectId: "p_1", memberId: "m_1", messageId: "msg_1" }, occurredAt: new Date(now).toISOString(), expiresAt: new Date(now + APNS_TTL_MS.secretary_reply).toISOString() };
    const payload = buildAPNsPayload(notification);
    expect(payload.aps.alert).toEqual({ title: "IAMCEO", body: "비서 아잉이가 메시지를 보냈어요." });
    expect(payload.iamceo.target).toEqual({ screen: "chat", projectId: "p_1", memberId: "m_1", messageId: "msg_1" });
    const relayed = parsePushRequest(JSON.stringify(relayPushBody(notification)), now);
    expect(relayed).toMatchObject({ ok: true, value: { payload: serializeAPNsPayload(payload) } });
    expect(pushPreferenceOf("secretary_reply")).toBeNull();
  });
});
