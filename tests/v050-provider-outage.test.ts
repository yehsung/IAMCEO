// 0.5.0: AI 회사 장애(529·5xx)와 인터넷 끊김을 나눈다. 이미 풀린 한도, 멈춘 사람 수, 보류 문장도 함께 본다.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ApiRecovery, API_RESUME_TEXT, isResumeText, parseUsageReset, PROVIDER_RESUME_TEXT, providerOutageText, usageLimitMenu, USAGE_RESUME_TEXT, type ApiRecoveryOptions } from "../server/api-outage.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { deliveryNoteCode, HOLD_NOTES } from "../server/hold-codes.ts";
import { Store } from "../server/store.ts";
import { mustRender, type ServerTextRef } from "../shared/server-text.ts";

const shown = (text: string | ServerTextRef): string => typeof text === "string" ? text : mustRender(text, "ko");
const close: (() => void)[] = [];
afterEach(() => { for (const fn of close.splice(0)) fn(); });
const MIN = 60_000, HOUR = 60 * MIN;
const OVERLOADED = "API Error: 529 Overloaded";

function fixture(at = "2026-11-10T06:00:00Z") {
  const db = openDb(":memory:"); close.push(() => db.close());
  const store = new Store(db, new Bus());
  const project = store.createProject({ name: "outage", cwd: "/private/tmp/fake-api-work" });
  const makeMember = (handle: string, cli: "claude" | "codex" | "gemini" = "claude") => store.createMember({ projectId: project.id, handle, name: handle, cli, kind: "worker", backend: "core", paneId: `t-${handle}`, sessionId: `s-${handle}` });
  const member = makeMember("worker");
  let now = Date.parse(at);
  const notices: string[] = [], pumps: string[] = [];
  const options: ApiRecoveryOptions = { store, now: () => now, intervalMs: 30_000, urls: ["https://fake-anthropic.invalid"], probe: async () => ({ status: 200 }),
    notify: (projectId, text) => { notices.push(shown(text)); return store.createMessage({ projectId, who: "시스템", kind: "시스템", ...(typeof text === "string" ? { body: text } : { text }) }).id; },
    pump: id => { pumps.push(id); }, inspect: async () => ({ menu: null, state: "error" }), dismiss: async () => ({ ok: true }) };
  let service = new ApiRecovery(options);
  const resumes = (text = PROVIDER_RESUME_TEXT) => store.listDeliveries(project.id).filter(d => d.text === text);
  return { db, store, project, member, makeMember, notices, pumps, options, resumes,
    get service() { return service; }, restart() { service = new ApiRecovery(options); },
    get now() { return now; }, set now(v: number) { now = v; },
    /** 이어가기 글이 들어갔다가 같은 장애로 또 끝났다. */
    failAgain(m = member, key?: string) { for (const d of store.listPending(m.id)) store.markDelivered(d.id); service.providerFailure(m, key); } };
}

describe("AI 회사 장애(bad-1)", () => {
  test("529·5xx·붐빔은 회사 장애이고, 연결이 끊긴 글은 아니다", () => {
    for (const text of [OVERLOADED, "API Error: 500 Internal server error", "overloaded_error: Overloaded", "API Error: Repeated 529 Overloaded errors", "Server is temporarily limiting requests (not your usage limit)"]) expect([text, providerOutageText("claude", text)]).toEqual([text, true]);
    for (const text of ["API Error: Connection error.", "fetch failed", "ECONNRESET", "Request timed out", "check your network", "stream disconnected"]) expect([text, providerOutageText("claude", text)]).toEqual([text, false]);
    expect(providerOutageText("gemini", "MODEL_CAPACITY_EXHAUSTED")).toBe(true);
    expect(providerOutageText("gemini", "There was a network issue connecting to the server, please try again. · unexpected EOF")).toBe(false);
  });

  test("인터넷 탓을 하지 않고, 간격을 늘려 가며 스스로 다시 한다. '3회 실패'도 되풀이 글도 없고, 돌아오면 한 번만 알린다", async () => {
    const f = fixture();
    f.service.providerFailure(f.member, "t1");
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]).toContain("Claude"); expect(f.notices[0]).toContain("인터넷 문제는 아닙니다");
    expect(f.service.holdReason(f.member.id)).toBe("api_outage");
    expect(f.service.outage()).toMatchObject({ cause: "provider", cli: "claude", affectedMemberIds: [f.member.id], retryAt: new Date(f.now + MIN).toISOString() });
    expect(f.store.requireMember(f.member.id)).toMatchObject({ status: "idle", lastError: "AI 회사 서버 문제로 멈춤", statusObservation: { error: { code: "network_outage" } } });
    // 1·2·5·10·15·15분 간격. 때가 되기 전에는 넣지 않는다.
    let tries = 0;
    for (const wait of [1, 2, 5, 10, 15, 15, 15]) {
      f.now += wait * MIN - 1000; await f.service.tick(); expect(f.resumes()).toHaveLength(tries);
      f.now += 1000; await f.service.tick(); expect(f.resumes()).toHaveLength(++tries);
      expect(f.service.holdReason(f.member.id)).toBeNull();
      f.failAgain(f.member, `again-${tries}`);
      expect(f.service.holdReason(f.member.id)).toBe("api_outage");
    }
    expect(f.notices).toHaveLength(1);
    f.restart();
    f.now += 15 * MIN; await f.service.tick(); expect(f.resumes()).toHaveLength(tries + 1);
    f.service.completed(f.member.id);
    expect(f.notices).toHaveLength(2); expect(f.notices[1]).toContain("Claude"); expect(f.notices.join()).not.toContain("인터넷 연결이");
    expect(f.service.outage()).toBeNull(); expect(f.store.apiOutage()).toBeNull();
    expect(isResumeText(PROVIDER_RESUME_TEXT)).toBe(true);
    expect(f.resumes(API_RESUME_TEXT)).toHaveLength(0);
  });

  test("같은 턴의 오류를 두 번 세지 않고, 대표가 새로 말을 걸면 때를 기다리지 않고 바로 해 본다", async () => {
    const f = fixture();
    f.service.providerFailure(f.member, "t1"); f.now += 5000; f.service.providerFailure(f.member, "t1");
    expect(f.service.outage()?.retryAt).toBe(new Date(f.now - 5000 + MIN).toISOString());
    const old = f.store.enqueue({ projectId: f.project.id, memberId: f.member.id, kind: "instruction", text: "앞 지시" });
    expect(f.service.releaseForOwnerInput(f.member.id, [old])).toBe(false);
    const said = { ...old, kind: "user_message" as const, createdAt: new Date(f.now + 1).toISOString() };
    expect(f.service.releaseForOwnerInput(f.member.id, [said])).toBe(true);
    expect(f.service.holdReason(f.member.id)).toBeNull();
    expect(f.service.prioritize(f.member.id, f.store.listPending(f.member.id)).map(d => d.text)).toEqual([PROVIDER_RESUME_TEXT]);
    // 장애 중이면 다시 보류되고, 앞서 보낸 말로는 다시 풀리지 않는다.
    f.now += 10_000; f.failAgain();
    expect(f.service.releaseForOwnerInput(f.member.id, [said])).toBe(false);
    expect(f.service.releaseExhausted(f.member.id)).toBe(true);
  });

  test("Claude 장애는 Codex 의 인터넷 장애와 섞이지 않고, 잠든 팀장을 깨우지 않으며, 지운 팀장은 남지 않는다", async () => {
    const f = fixture(), codex = f.makeMember("codex", "codex"), asleep = f.makeMember("asleep"), gone = f.makeMember("gone");
    for (const m of [f.member, asleep, gone]) f.service.providerFailure(m);
    f.service.networkFailure(codex);
    expect(f.service.outage()?.cause).toBeUndefined();
    await f.service.tick(); f.now += 30_000; await f.service.tick();
    expect(f.resumes(API_RESUME_TEXT).map(d => d.memberId)).toEqual([codex.id]);
    expect(f.service.outage()).toMatchObject({ cause: "provider" });
    f.store.patchMember(asleep.id, { status: "asleep" });
    f.store.removeMember(gone.id); f.service.forget();
    f.now += 30_000; await f.service.tick();
    expect(f.resumes().map(d => d.memberId)).toEqual([f.member.id]);
    expect(f.service.holdReason(asleep.id)).toBeNull();
    f.service.completed(f.member.id);
    expect(f.service.outage()).toBeNull();
    // 인터넷 장애 때와 같다: 서버를 다시 켠 뒤에라도 깨어나면 끊긴 일부터, 기다리던 다른 글보다 먼저 한 번만 잇는다.
    f.store.enqueue({ projectId: f.project.id, memberId: asleep.id, kind: "instruction", text: "새 지시" });
    f.restart();
    expect([f.service.resumeWoken(f.store.requireMember(asleep.id)), f.service.resumeWoken(f.store.requireMember(asleep.id))]).toEqual([true, false]);
    expect(f.service.prioritize(asleep.id, f.store.listPending(asleep.id)).map(d => d.text)).toEqual([PROVIDER_RESUME_TEXT]);
  });
});

describe("이미 풀린 한도(bad-2)", () => {
  const now = Date.parse("2026-11-10T06:30:00Z"); // 서울 오후 3시 30분
  test("5시간 한도의 지난 시각은 내일이 아니라 이미 풀린 것이다", () => {
    expect(parseUsageReset("You've hit your 5-hour limit · resets 3pm (Asia/Seoul)", now)).toBe("2026-11-10T06:00:00.000Z");
    expect(parseUsageReset("5-hour limit reached ∙ resets 3pm (Asia/Seoul)", now)).toBe("2026-11-10T06:00:00.000Z");
    // 자정을 넘겨 풀리는 한도는 그대로 앞날이다.
    expect(parseUsageReset("You've hit your 5-hour limit · resets 2am (Asia/Seoul)", Date.parse("2026-11-10T14:00:00Z"))).toBe("2026-11-10T17:00:00.000Z");
    // 자정 전에 풀린 한도를 자정 뒤에 읽어도 지난 시각이다.
    expect(parseUsageReset("You've hit your 5-hour limit · resets 11:55pm (Asia/Seoul)", Date.parse("2026-11-10T16:25:00Z"))).toBe("2026-11-10T14:55:00.000Z");
    expect(parseUsageReset("You've hit your weekly limit · resets 3pm (Asia/Seoul)", now)).toBe("2026-11-11T06:00:00.000Z");
  });

  test("한도가 풀린 뒤에 읽었으면 하루를 기다리지 않고 곧 이어 간다", async () => {
    const f = fixture("2026-11-10T06:30:00Z");
    f.service.usageFailure(f.member, "You've hit your 5-hour limit · resets 3pm (Asia/Seoul)");
    await f.service.tick();
    expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(1);
  });

  test("다른 한도도 몇 시간 안에 지난 시각이면 먼저 한 번 해 보고, 또 걸리면 적힌 시각을 기다린다", async () => {
    const f = fixture("2026-11-10T06:30:00Z");
    const raw = "You've hit your weekly limit · resets 3pm (Asia/Seoul)";
    f.service.usageFailure(f.member, raw);
    await f.service.tick(); expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(0);
    f.now += MIN; await f.service.tick(); expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(1);
    for (const d of f.store.listPending(f.member.id)) f.store.markDelivered(d.id);
    f.now += 5000; f.service.usageFailure(f.member, raw);
    f.now += 2 * HOUR; await f.service.tick(); expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(1);
    f.now = Date.parse("2026-11-11T06:01:01Z"); await f.service.tick(); expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(2);
    // 오래전(6시간 넘게) 지난 시각이면 내일로 읽고 서두르지 않는다.
    const late = fixture("2026-11-10T13:00:00Z"); late.service.usageFailure(late.member, raw);
    late.now += 2 * MIN; await late.service.tick(); expect(late.resumes(USAGE_RESUME_TEXT)).toHaveLength(0);
  });
});

test("'내일 몇 시'·'몇 분 뒤'로 때를 말한 한도는 이미 풀렸는지 먼저 해 보지 않고 그때를 기다린다", async () => {
  for (const [raw, minutes] of [["You've reached your weekly quota limit. Resets tomorrow at 3:00 PM (Asia/Seoul).", 23 * 60 + 30], ["Your quota will reset after 20h0m0s.", 20 * 60]] as const) {
    const f = fixture("2026-11-10T06:30:00Z");
    f.service.usageFailure(f.member, raw);
    f.now += 10 * MIN; await f.service.tick(); expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(0);
    f.now += (minutes - 8) * MIN; await f.service.tick(); expect(f.resumes(USAGE_RESUME_TEXT)).toHaveLength(1);
  }
});

test("이미 아는 한도의 창을 시각이 지난 뒤 다시 읽어도(서버를 다시 켬) 내일로 미루지 않는다", async () => {
  for (const known of [true, false]) {
    const f = fixture("2026-11-10T05:00:00Z"), raw = "You've hit your weekly limit · resets 3pm (Asia/Seoul)";
    const read = () => usageLimitMenu(`${raw}\nWhat do you want to do?\n❯ 1. Stop and wait for limit to reset\n  2. Upgrade your plan\nEnter to confirm · Esc to cancel`, f.now)!;
    f.options.inspect = async () => ({ menu: read(), state: "blocked" });
    f.restart();
    // 창으로 처음 알았거나, 턴 오류로 먼저 알고 창은 나중에 읽었다.
    if (known) f.service.usageFailure(f.member, read().raw, read()); else f.service.usageFailure(f.member, raw);
    f.now = Date.parse("2026-11-10T06:30:00Z"); f.restart();
    f.service.usageFailure(f.member, read().raw, read());
    for (let n = 0; n < 3; n++) { f.now += MIN; await f.service.tick(); }
    expect([known, f.resumes(USAGE_RESUME_TEXT).length]).toEqual([known, 1]);
  }
});

test("bad-5: 뒤이어 멈춘 팀장이 있으면 대화에 남긴 사람 수를 고친다", () => {
  const f = fixture(), second = f.makeMember("second"), third = f.makeMember("third");
  f.service.networkFailure(f.member); f.service.networkFailure(second); f.restart(); f.service.networkFailure(third, false); f.service.networkFailure(third, false);
  expect(f.notices).toHaveLength(1);
  const texts = f.store.listMessages(f.project.id).filter(m => m.textCode === "chat.api_outage");
  expect(texts).toHaveLength(1);
  expect(texts[0]!.body).toContain("팀원 3명이 멈췄습니다");
});

test("bad-4: 서버가 쓰는 보류 까닭마다 사람이 읽는 문장과 코드가 있다", () => {
  const source = readFileSync(new URL("../server/orchestrator.ts", import.meta.url), "utf8");
  const reasons = new Set([...source.matchAll(/this\.hold\([a-z]+, "([a-z_]+)"\)/g)].map(m => m[1]!));
  expect(reasons.size).toBeGreaterThan(5);
  for (const reason of [...reasons, "usage_limit", "api_outage"]) {
    expect([reason, typeof HOLD_NOTES[reason]]).toEqual([reason, "string"]);
    expect([reason, deliveryNoteCode(HOLD_NOTES[reason])]).not.toEqual([reason, null]);
  }
});

describe("이어가기 글이 갈 곳을 잃지 않는다(합친 뒤 점검)", () => {
  test("복원으로 격리됐거나 대표가 그만둔 옛 이어가기 글을 다시 쓰지 않고 새 글을 넣는다", async () => {
    const f = fixture();
    f.service.providerFailure(f.member, "t1"); f.now += MIN; await f.service.tick();
    const [old] = f.resumes();
    // 복원이 남기는 모양(server/restore.ts quarantineOutbound).
    f.db.query("UPDATE deliveries SET status='held', hold_reason='delivery_unknown' WHERE id = ?").run(old!.id);
    f.db.query("INSERT INTO delivery_recovery (delivery_id,phase,reason,updated_at) VALUES (?,'stopped','restored',?) ON CONFLICT(delivery_id) DO UPDATE SET phase='stopped'").run(old!.id, new Date(f.now).toISOString());
    f.restart();
    f.service.providerFailure(f.member, "t2"); f.now += 2 * MIN; await f.service.tick();
    expect(f.store.listSendablePending(f.member.id).map(d => d.text)).toEqual([PROVIDER_RESUME_TEXT]);
    expect(f.resumes()).toHaveLength(2);
  });

  test("인터넷 장애와 AI 회사 장애 표시가 함께 남은 채 깨어나도 이어가기는 한 번만 넣는다", async () => {
    const f = fixture();
    f.service.networkFailure(f.member); f.store.patchMember(f.member.id, { status: "asleep" });
    await f.service.tick(); f.now += 30_000; await f.service.tick();
    f.service.providerFailure(f.store.requireMember(f.member.id), "t1"); f.store.patchMember(f.member.id, { status: "asleep" });
    f.now += MIN; await f.service.tick();
    f.store.patchMember(f.member.id, { status: "idle" });
    expect(f.service.resumeWoken(f.store.requireMember(f.member.id))).toBe(true);
    for (const d of f.store.listPending(f.member.id)) f.store.markDelivered(d.id);
    expect(f.service.resumeWoken(f.store.requireMember(f.member.id))).toBe(false);
  });
});
