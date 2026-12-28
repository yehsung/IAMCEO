// 0.5.0 비서의 AI 가 바뀐 것을 알리는 비서 글: 대표 글의 답으로 세지 않고, 한 번의 한도에 같은 일은 한 번만 알리고, 알림에는 AI 이름만 싣는다. 글은 지어낸 것이다.
import { randomUUID } from "node:crypto";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { DEFAULT_PUSH_BUNDLE_ID, pushSecretaryAi, type PushSecretaryAi } from "../shared/push.ts";
import type { MessageSecretaryAi, WsEvent } from "../shared/types.ts";
import { parsePushRequest } from "../relay/functions/src/push-request.ts";
import { buildAPNsPayload, serializeAPNsPayload, type APNsNotification } from "../server/push/apns.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { relayPushBody } from "../server/push/relay.ts";
import { PushStore } from "../server/push/store.ts";
import { isSecretaryAnswer } from "../server/secretary-conversation.ts";
import { lastSaidBefore } from "../server/opener-consent.ts";
import { aiNoticeText } from "../server/secretary-ai-text.ts";
import { carryWorld } from "./carry-world.ts";

setDefaultTimeout(60_000);
type World = Awaited<ReturnType<typeof carryWorld>>;
const ai = (over: Partial<MessageSecretaryAi> = {}): MessageSecretaryAi => ({ event: "switched", episode: "as_1", from: "gemini", to: "claude", alert: "ring", ...over });
const say = (w: World, secretaryAi: MessageSecretaryAi, decisionId?: string) => w.store.createMessage({ projectId: w.project.id, memberId: w.S, who: w.me().name, kind: "알림",
  text: aiNoticeText("switched", { from: "gemini", to: "claude", resetsAt: null }), secretaryAi, ...(decisionId ? { decisionId } : {}) });
function phone(w: World) {
  const push = new PushStore(w.store.db, { providers: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }] });
  (w.store as unknown as { recorder: PushEventRecorder }).recorder = new PushEventRecorder(push);
  const device = push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "sandbox", deviceToken: "ab", authorization: "authorized" });
  push.patchDevice(device.id, { expectedRevision: device.revision, enabled: true });
  return { push, keys: () => push.listEvents().map(e => e.sourceKey), waiting: () => w.store.db.query<{ kind: string }, []>("SELECT e.kind FROM push_deliveries d JOIN push_events e ON e.id = d.event_id WHERE d.state = 'queued' ORDER BY e.rowid").all().map(r => r.kind) };
}
const card = (w: World, memberIds: string[]) => {
  const made = w.store.createDecision({ projectId: w.project.id, memberId: null, who: "시스템", title: "사용 한도 도달", options: [{ k: "resume", label: "이어가기" }] });
  return w.store.updateUsageDecision(made.id, { cli: "gemini", resetsAt: null, memberIds, stillLimited: false } as never, made.title, made.detail, true).id;
};

describe("전환을 알리는 비서 글", () => {
  test("칸이 실리고, 대표 글은 답을 기다리는 그대로다", async () => {
    const w = await carryWorld("gemini"), m = await w.hears("전단지 봐 줘"), before = w.store.replyOf(m.id)?.state;
    const note = say(w, ai());
    expect(note).toMatchObject({ who: w.me().name, kind: "알림", mine: false, title: "", secretaryAi: ai(), textCode: "chat.secretary_ai_switched" });
    expect(note.replyTo).toBeUndefined(); expect(note.channel).toBeUndefined();
    expect(isSecretaryAnswer(note)).toBe(false);
    expect(w.store.replyOf(m.id)?.state).toBe(before!); expect(before).not.toBe("replied");
    await w.act("post", { kind: "진행", title: "표지부터 볼게요" });
    expect(w.store.replyOf(m.id)).toMatchObject({ state: "replied" });
    expect(w.store.replyOf(m.id)?.replyId).not.toBe(note.id);
  });
  test("한도로 끊긴 뒤에 올라와도 대표의 말을 다시 받는다", async () => {
    const w = await carryWorld("gemini"), m = await w.hears("전단지 봐 줘");
    await w.limited(); say(w, ai());
    await w.reset();
    expect(w.envelope(m.id)).toHaveLength(2);
    expect(w.sent().at(-1)).not.toContain("이미 이렇게 답했고");
  });
  test("앞의 물음은 그대로 비서의 마지막 말이다", async () => {
    const w = await carryWorld("gemini"); await w.talk("표지는?", "파란색으로 할까요?");
    const asked = w.store.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE member_id = ? ORDER BY rowid DESC LIMIT 1").get(w.S)!;
    say(w, ai());
    const next = await w.orch.sendUserMessage(w.project.id, { text: "응" });
    expect(lastSaidBefore(w.store.db, next.id)?.id).toBe(asked.id);
  });
  test("글을 카드보다 먼저 보낸다", async () => {
    const w = await carryWorld("gemini"), seen: string[] = [];
    (w.store as unknown as { bus: { subscribe(f: (e: WsEvent) => void): void } }).bus.subscribe((e: WsEvent) => { if (e.type === "message" || e.type === "decision") seen.push(e.type); });
    w.store.transaction(() => { say(w, ai({ event: "ask", to: null }), card(w, [w.S])); });
    expect(seen[0]).toBe("message"); expect(seen).toContain("decision");
  });
});

describe("알림", () => {
  test("같은 한도의 같은 일은 한 번, none 은 없음, 보통 비서 글의 알림은 만들지 않는다", async () => {
    const w = await carryWorld("gemini"), { keys } = phone(w);
    say(w, ai()); say(w, ai({ alert: "none" })); say(w, ai());
    say(w, ai({ event: "returned", alert: "quiet" })); say(w, ai({ event: "note", alert: "none" })); say(w, ai({ episode: "as_2" }));
    expect(keys()).toEqual(["secretary-ai:as_1:switched", "secretary-ai:as_1:returned", "secretary-ai:as_2:switched"]);
  });
  test("비서만 걸린 카드의 알림은 거두고, 팀원도 걸린 카드는 그대로 둔다", async () => {
    const alone = await carryWorld("gemini"), one = phone(alone);
    alone.store.transaction(() => { say(alone, ai({ event: "ask", to: null }), card(alone, [alone.S])); });
    expect(one.waiting()).toEqual(["secretary_reply"]);
    const quiet = await carryWorld("gemini"), two = phone(quiet);
    quiet.store.transaction(() => { say(quiet, ai({ event: "stuck", to: null, alert: "none" }), card(quiet, [quiet.S])); });
    expect(two.waiting()).toEqual([]);
    const team = await carryWorld("gemini"), both = phone(team);
    team.store.transaction(() => { say(team, ai({ event: "ask", to: null }), card(team, [team.S, team.pm.id])); });
    expect(both.waiting().sort()).toEqual(["decision", "secretary_reply"]);
  });
  test("문구는 보낼 때 그 글에서 읽는다", async () => {
    const w = await carryWorld("gemini"), { push } = phone(w);
    say(w, ai()); say(w, ai({ event: "ask", to: null }));
    expect(push.listEvents().map(e => push.secretaryAiOf(e))).toEqual([{ event: "switched", from: "gemini", to: "claude" }, { event: "ask", from: "gemini", to: null }]);
  });
});

const now = Date.now();
const notification = (secretaryAi: PushSecretaryAi | undefined, lang: "ko" | "en" = "ko"): APNsNotification => ({ environment: "production", deviceToken: "ab".repeat(32), deliveryId: randomUUID(), eventId: randomUUID(), serverId: randomUUID(),
  kind: "secretary_reply", target: { screen: "chat", projectId: "p_1", memberId: "m_1", messageId: "msg_1" }, occurredAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString(), lang, ...(secretaryAi ? { secretaryAi } : {}) });
const CASES: [PushSecretaryAi, string, string][] = [
  [{ event: "switched", from: "gemini", to: "claude" }, "Gemini 사용 한도가 차서 비서가 Claude로 답하고 있어요.", "Gemini reached its usage limit, so your assistant is answering with Claude."],
  [{ event: "returned", from: "gemini", to: "claude" }, "비서가 다시 Gemini로 답하고 있어요.", "Your assistant is answering with Gemini again."],
  [{ event: "ask", from: "gemini", to: null }, "Gemini 사용 한도가 찼어요. 비서가 다른 AI로 답할지 골라 주세요.", "Gemini reached its usage limit. Choose whether your assistant should use another AI."],
  [{ event: "stuck", from: "gemini", to: null }, "사용 한도가 차서 지금은 비서가 답하지 못해요.", "Your assistant can't answer for now because of a usage limit."],
];
describe("iPhone 푸시의 문구", () => {
  test("Mac 이 직접 보낼 때와 중계가 만든 것이 같고, 돌아왔다는 알림만 소리가 없다. iamceo 안의 칸은 그대로 다섯 개다", () => {
    for (const [secretaryAi, ko, en] of CASES) for (const lang of ["ko", "en"] as const) {
      const n = notification(secretaryAi, lang), payload = buildAPNsPayload(n), body = relayPushBody(n);
      expect(payload.aps.alert.body).toBe(lang === "ko" ? ko : en);
      expect({ sound: payload.aps.sound, level: payload.aps["interruption-level"] }).toEqual(secretaryAi.event === "returned" ? { sound: undefined, level: "passive" } : { sound: "default", level: undefined });
      expect(Object.keys(payload.iamceo).sort()).toEqual(["eventId", "kind", "serverId", "target", "v"]);
      expect(body.secretaryAi).toEqual(secretaryAi);
      const relayed = parsePushRequest(JSON.stringify(body), now);
      expect(relayed.ok && relayed.value.payload).toBe(serializeAPNsPayload(payload));
    }
  });
  test("모르는 값이 와도 중계는 거절하지 않고 예전 문구로 보낸다", () => {
    const plain = relayPushBody(notification(undefined)), old = parsePushRequest(JSON.stringify(plain), now);
    expect("secretaryAi" in plain).toBe(false);
    for (const bad of ["switched", 1, null, {}, { event: "later", from: "gemini", to: "claude" }, { event: "switched", from: "constructor", to: "claude" }, { event: "switched", from: "gemini", to: null }, { event: "ask", from: "gemini", to: "프로젝트 이름" }]) {
      const got = parsePushRequest(JSON.stringify({ ...plain, secretaryAi: bad }), now);
      expect(got.ok && got.value.payload).toBe(old.ok && old.value.payload);
    }
    const other = parsePushRequest(JSON.stringify({ ...plain, kind: "report_blocked", secretaryAi: CASES[0]![0] }), now);
    expect(other.ok && other.value.payload).not.toContain("Claude");
  });
  test("더 실린 칸은 버린다", () => {
    expect(pushSecretaryAi({ ...CASES[0]![0], resetsAt: "2026-12-31", project: "x" })).toEqual(CASES[0]![0]);
  });
});
