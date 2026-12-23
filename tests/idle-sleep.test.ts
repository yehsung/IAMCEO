// 0.3.5: 하루 넘게 쉰 팀장을 스스로 재운다. 결재·대기열·뒤 작업이 있거나 이어 열 기록이 없으면 그대로 둔다.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { IDLE_SLEEP_CHECK_MS, IDLE_SLEEP_RETRY_MS, IdleSleeper, idleSleepDue, lastMoved } from "../server/idle-sleep.ts";
import { started, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(20_000);
const HOUR = 3_600_000, NOW = Date.parse("2026-12-23T12:00:00Z");
const at = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const member = (patch: Partial<Member> = {}) => ({ id: "a", kind: "worker", origin: "runner", status: "idle", queuedCount: 0, sessionId: "s",
  lastActiveAt: at(30), nowAt: at(40), createdAt: at(400), ...patch }) as Member;

test("하루 넘게 쉰 팀장만 고른다: 총괄·비서·직접 띄운 세션·일하는 팀장은 아니다. 대기열 수로는 거르지 않는다", () => {
  expect(idleSleepDue(member(), 24, NOW)).toBe(true);
  for (const patch of [{ kind: "conductor" }, { kind: "secretary" }, { kind: "root" }, { origin: "manual" }, { origin: "adopted" }, { status: "working" }, { status: "blocked" },
    { status: "asleep" }, { status: "waiting" }, { sessionId: null }, { lastActiveAt: at(23) }, { nowAt: at(1) }] as Partial<Member>[])
    expect([patch, idleSleepDue(member(patch), 24, NOW)]).toEqual([patch, false]);
  expect(idleSleepDue(member(), 0, NOW)).toBe(false);
  expect(idleSleepDue(member({ queuedCount: 39 }), 24, NOW)).toBe(true);
  expect(lastMoved(member({ lastActiveAt: null, nowAt: null }))).toBe(NOW - 400 * HOUR);
});

test("10분에 한 번 차례로 재우고, 거절된 팀장은 6시간 뒤에 다시 본다", async () => {
  const team = [member({ id: "a" }), member({ id: "b" }), member({ id: "c" }), member({ id: "d" })], tried: string[] = [], told: string[] = [];
  const sleeper = new IdleSleeper({
    members: () => team, hours: () => 24, resumable: m => m.id !== "c",
    sleep: async m => { tried.push(m.id); if (m.id === "a") { team[3] = member({ id: "d", status: "working" }); throw new Error("쓰던 글"); } team.find(x => x.id === m.id)!.status = "asleep"; },
    slept: m => { told.push(m.id); },
  });
  const [first, second] = await Promise.all([sleeper.run(NOW), sleeper.run(NOW)]);
  expect([first, second, tried, told]).toEqual([["b"], [], ["a", "b"], ["b"]]); // c 는 이어 열 기록이 없고, d 는 그 사이 일을 받았다
  expect(await sleeper.run(NOW + IDLE_SLEEP_CHECK_MS - 1)).toEqual([]);
  expect(await sleeper.run(NOW + IDLE_SLEEP_CHECK_MS)).toEqual([]);
  expect(tried).toEqual(["a", "b"]);
  await sleeper.run(NOW + IDLE_SLEEP_RETRY_MS);
  expect(tried).toEqual(["a", "b", "a"]);
});

test("서버: 깨우지 않는 소식만 쌓인 팀장은 재우고 소식은 남긴다. 깨우는 글이 기다리면 재우지 않는다", async () => {
  const t = await started();
  const told = await withWorker(t as never, "디자인", "design"), called = await withWorker(t as never, "결제 연동", "pay");
  const queue = (memberId: string, wake: boolean) => t.store.enqueue({ projectId: t.project.id, memberId, kind: "system", text: `[시스템] 소식 ${wake}`, wake });
  const note = queue(told.id, false);
  queue(called.id, true);
  expect(t.store.requireMember(told.id).queuedCount).toBe(1);
  expect(await t.orch.sleepIdleMembers(Date.now() + 25 * HOUR)).toEqual([told.id]);
  expect(t.store.listPending(told.id).map(d => d.id)).toEqual([note.id]);
  expect(t.store.requireMember(called.id).status).not.toBe("asleep");
});

test("서버: 쉰 팀장은 잠들고 까닭이 남는다. 열린 결재가 있으면 깨어 있고, 끄면 아무도 재우지 않는다", async () => {
  const t = await started();
  const rested = await withWorker(t as never, "디자인", "design"), asking = await withWorker(t as never, "결제 연동", "pay");
  t.store.createDecision({ projectId: t.project.id, memberId: asking.id, who: asking.name, title: "물음" });
  const later = Date.now() + 25 * HOUR;
  t.store.patchSettings({ idleSleepHours: 0 });
  expect(await t.orch.sleepIdleMembers(later)).toEqual([]);
  t.store.patchSettings({ idleSleepHours: 24 });
  expect(await t.orch.sleepIdleMembers(Date.now() + HOUR)).toEqual([]);
  expect(await t.orch.sleepIdleMembers(later)).toEqual([rested.id]);
  expect(t.store.requireMember(rested.id)).toMatchObject({ status: "asleep", sessionId: rested.sessionId });
  expect(t.store.requireMember(asking.id).status).not.toBe("asleep");
  expect(t.store.requireMember(t.pm.id).status).not.toBe("asleep");
  expect(t.store.listActivity(rested.id).some(a => a.text.includes("24시간 넘게 쉬어"))).toBe(true);
});
