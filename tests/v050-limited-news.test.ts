// 0.5.0 비서가 사용 한도로 멈춘 동안의 팀 소식: 완료·막힘은 서버가 바로 알리고, 한도가 풀린 뒤 비서가 같은 소식을 또 전하지 않는다. 글은 지어낸 것이다.
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { DEFAULT_PUSH_BUNDLE_ID } from "../shared/push.ts";
import { openDb } from "../server/db.ts";
import { DIGEST_ALERTED_TAIL, DIGEST_TAIL } from "../server/delivery-text.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { carryWorld } from "./carry-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });
type World = Awaited<ReturnType<typeof carryWorld>>;

function phone(w: World) {
  const push = new PushStore(w.store.db, { providers: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }] });
  (w.store as unknown as { recorder: PushEventRecorder }).recorder = new PushEventRecorder(push);
  const device = push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "sandbox", deviceToken: "ab", authorization: "authorized" });
  push.patchDevice(device.id, { expectedRevision: device.revision, enabled: true });
  return { push, /** 한도 카드 자체의 알림(decision)은 뺀다. */ kinds: () => push.listEvents().map(e => e.kind).filter(k => k !== "decision"), reports: () => (w.store.db.query("SELECT COUNT(*) AS n FROM push_report_group_reports").get() as { n: number }).n };
}
const notify = async (w: World, kind: "완료" | "막힘", title: string) => {
  const done = await w.call(w.pm, "owner_notify", { kind, title, body: "" });
  if (done.isError) throw new Error(JSON.stringify(done));
};
const flush = (w: World) => w.orch.flushOwnerDigests(undefined, Date.now() + 5_000);
const items = (w: World) => w.store.db.query<{ text: string; alerted_at: string | null }, []>("SELECT text, alerted_at FROM owner_digest_items WHERE kind != 'decision_opened' ORDER BY rowid").all();

describe("한도 중의 소식", () => {
  test("완료와 막힘은 바로 알리고, 풀린 뒤 그 소식으로는 비서를 깨우지 않는다. 다음 대표 글에 참고로 실린다", async () => {
    const w = await carryWorld("gemini"), { kinds, reports } = phone(w);
    await w.hears("전단지 봐 줘"); await w.limited();
    await notify(w, "막힘", "계정이 필요합니다"); await notify(w, "완료", "표지를 고쳤습니다");
    expect(kinds()).toContain("report_blocked"); expect(reports()).toBe(1);
    expect(items(w).map(i => !!i.alerted_at)).toEqual([true, true]);
    flush(w);
    const news = w.store.listPending(w.S).filter(d => d.kind === "news");
    expect(news).toHaveLength(1); expect(news[0]!.wake).toBe(false);
    expect(news[0]!.text).toContain("(알림으로 전함) "); expect(news[0]!.text).toContain(DIGEST_ALERTED_TAIL); expect(news[0]!.text).not.toContain(DIGEST_TAIL);
    await w.reset();
    await until(() => w.sent().at(-1)!.includes("표지를 고쳤습니다"), "이음");
    expect(w.sent().at(-1)!).toContain("전단지 봐 줘");
    await w.act("post", { kind: "진행", title: "봤어요" }); await w.finish();
    const before = w.sent().length; flush(w); await w.orch.pump(w.S); await Bun.sleep(100);
    expect(w.sent()).toHaveLength(before);
    // 그 뒤의 소식은 다시 비서가 전한다.
    await notify(w, "막힘", "글꼴이 없습니다"); flush(w);
    await until(() => w.sent().at(-1)!.includes("글꼴이 없습니다"), "평소 소식");
    expect(kinds().filter(k => k === "report_blocked")).toHaveLength(1);
  });

  test("비서가 전하다가 끊긴 소식과 줄에 선 소식도 멈춘 순간 알리고, 한 번만 간다", async () => {
    const w = await carryWorld("gemini"), { kinds } = phone(w);
    await notify(w, "막힘", "계정이 필요합니다"); flush(w);
    await until(() => w.sent().at(-1)!.includes("계정이 필요합니다") && w.runner.isBusy(w.S), "소식 턴");
    await until(() => w.store.listPending(w.S).every(d => !d.wake), "받음");
    await notify(w, "막힘", "글꼴이 없습니다"); flush(w);
    expect(kinds()).toEqual([]);
    await w.limited();
    await until(() => kinds().length === 2, "알림");
    expect(w.store.listPending(w.S).filter(d => d.kind === "news").map(d => d.wake)).toEqual([false]);
    const before = w.sent().length;
    await w.reset(); await Bun.sleep(150);
    expect(w.sent()).toHaveLength(before);
    const m = await w.orch.sendUserMessage(w.project.id, { text: "별일 없었어?" });
    await until(() => w.envelope(m.id).length === 1, "대표 글");
    const env = w.sent().at(-1)!;
    expect(env).toContain("글꼴이 없습니다"); expect(env).toContain("계정이 필요합니다"); expect(env).toContain(DIGEST_ALERTED_TAIL);
    expect(kinds()).toHaveLength(2);
  });

  test("받을 기기가 없으면 알림으로 전했다고 적지 않는다. 풀린 뒤 비서가 전한다", async () => {
    const w = await carryWorld("gemini");
    await w.hears("전단지 봐 줘"); await w.act("post", { kind: "진행", title: "봤어요" }); await w.limited();
    await notify(w, "막힘", "계정이 필요합니다"); flush(w);
    expect(items(w).map(i => i.alerted_at)).toEqual([null]);
    await w.reset();
    await until(() => w.sent().at(-1)!.includes("계정이 필요합니다"), "비서가 전함");
    expect(w.sent().at(-1)!).not.toContain("알림으로 전함");
  });

  test("한 봉투의 소식 둘 가운데 하나만 전하고 끊기면 못 전한 것이 남은 봉투가 다시 간다. 모두 전했으면 다시 가지 않는다", async () => {
    for (const told of [1, 2]) {
      const w = await carryWorld("gemini");
      await notify(w, "막힘", "계정이 필요합니다"); await notify(w, "막힘", "글꼴이 없습니다"); flush(w);
      await until(() => w.sent().at(-1)!.includes("글꼴이 없습니다") && w.runner.isBusy(w.S), "소식 턴");
      await until(() => w.store.listPending(w.S).every(d => !d.wake), "받음");
      await w.act("post", { kind: "알림", title: "계정이 필요해요", body: "#" + w.store.listMessages(w.project.id, { channel: "team" } as never).find(m => m.title === "계정이 필요합니다")?.id });
      if (told === 2) await w.act("post", { kind: "알림", title: "글꼴도 없어요" });
      const before = w.sent().length;
      await w.limited(); await w.reset(); await Bun.sleep(200);
      const again = w.sent().slice(before);
      expect(again.filter(x => x.includes("끊긴 말 이어받기"))).toEqual([]);
      expect(again.filter(x => x.includes("글꼴이 없습니다"))).toHaveLength(told === 1 ? 1 : 0);
    }
  });
});

test("덧열이 없는 옛 DB 도 뜨고, 새로 열면 열이 생긴다", () => {
  const db = openDb(":memory:");
  expect(db.query<{ name: string }, []>("PRAGMA table_info(owner_digest_items)").all().map(c => c.name)).toContain("alerted_at");
});
