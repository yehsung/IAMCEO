// 0.5.0 이어받기를 실은 첫 봉투(보통 2만 자가 넘는다)가 들어가다 잘못되는 경우: CLI 가 거절함, 넣는 도중 터미널이 죽고 받음 확인이 곧바로·늦게·끝내 오지 않음.
// 대표의 글은 잃지도 두 번 답하지도 않고, 이어받기는 새로 연 대화에 남는다. 글은 지어낸 것이다.
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { SendResult } from "../server/runner/types.ts";
import { carried, carryWorld } from "./carry-world.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);
const ready = capabilities();
beforeEach(() => { ready.ownerMemory = true; ready.recall = true; });

type Finding = "received" | "not_received" | "reading";
/** Gemini 에서 Claude 로 막 바꾼 비서. 첫 봉투를 넣는 fails 번은 result 로 끝난다. */
async function broken(result: Partial<Extract<SendResult, { ok: false }>>, fails: number) {
  const w = await carryWorld("gemini");
  await w.talk("표지는 파랑으로"); await w.change({ cli: "claude" });
  const real = w.runner.send, at = () => new Date().toISOString();
  let left = fails, finding: Finding = "reading";
  w.runner.send = async (m, text) => {
    if (m.id !== w.S || left-- <= 0) return real(m, text);
    w.runner.sent.push({ memberId: m.id, text });
    return { ok: false, reason: "error", retryable: false, deliveryEffect: "unknown", ...result };
  };
  const inspect = (_m: unknown, q: { items?: { deliveryId: string }[]; markers?: { deliveryId: string }[] }) => ({
    finding: finding === "reading" ? "unknown" : finding, snapshot: null, quiescence: finding === "reading" ? "unresolved" : "settled",
    receivedDeliveryIds: finding === "received" ? (q.markers ?? q.items ?? []).map(x => x.deliveryId) : [],
    evidence: [{ source: "claude_log", location: "none", checkedAt: at(), complete: finding !== "reading", ...(finding === "reading" ? { verdict: "unknown", code: "scan_pending" } : finding === "received" ? { verdict: "present", code: "marker" } : { verdict: "absent", code: "complete_range_without_marker" }) }],
  });
  Object.assign(w.runner, { terminalGone: async () => true, inspectGoneDelivery: inspect, inspectDelivery: async (m: unknown, q: never) => inspect(m, q) });
  /** 엔진이 그 터미널이 끝났다고 알리고, 그때 대화 기록을 읽은 결과가 found 다. 뒤따르는 재결합 조회도 같은 일을 한다. */
  const dies = async (found: Finding) => {
    finding = found; w.runner.busy.delete(w.S);
    const pane = w.me().paneId;
    w.runner.cb({ type: "status", memberId: w.S, status: "gone" } as never);
    await Bun.sleep(50);
    if (w.me().paneId === pane) (w.orch as never as { releaseGoneTerminal(id: string, terminal: string | null): void }).releaseGoneTerminal(w.S, pane);
    await w.orch.pump(w.S);
  };
  const settledOnce = async (id: string) => {
    await until(() => w.envelope(id).length === 2 && w.runner.isBusy(w.S), "다시 물음");
    expect(carried(w.envelope(id)[1]!)).toBe(true);
    await w.act("post", { kind: "진행", title: "금요일이요" }); await w.finish(); await dies("received"); await Bun.sleep(150);
    expect(w.envelope(id)).toHaveLength(2);
    expect(w.store.replyOf(id)?.state).toBe("replied");
    expect(w.store.listPending(w.S).filter(d => d.wake)).toEqual([]);
  };
  return { ...w, dies, settledOnce };
}

test("CLI 가 봉투를 거절하면 대표의 글과 이어받기를 그대로 다시 넣는다", async () => {
  const w = await broken({ deliveryEffect: "rejected", detail: "Input too long" }, 2);
  const m = await w.orch.sendUserMessage(w.project.id, { text: "그거 언제 돼?" });
  await until(() => w.envelope(m.id).length === 3 && w.runner.isBusy(w.S), "다시 넣음");
  expect(w.envelope(m.id).every(carried)).toBe(true);
  await w.act("post", { kind: "진행", title: "금요일이요" }); await w.finish();
  expect(carried((await w.talk("고마워")).env)).toBe(false);
});

test("끝없이 거절해도 대표의 글은 줄에 남는다", async () => {
  const w = await broken({ deliveryEffect: "rejected", detail: "Input too long" }, Infinity);
  const m = await w.orch.sendUserMessage(w.project.id, { text: "그거 언제 돼?" });
  await until(() => w.envelope(m.id).length >= 5, "거듭 거절"); await Bun.sleep(200);
  expect(w.envelope(m.id).length).toBeLessThan(10);
  expect(w.store.listPending(w.S).some(d => d.refId === m.id && d.wake)).toBe(true);
});

for (const found of ["received", "not_received"] as const) {
  test(`넣는 도중 터미널이 죽었다(대화 기록: ${found}): 새로 연 터미널에서 한 번만 다시 묻는다`, async () => {
    const w = await broken({ detail: "socket closed" }, 1);
    const m = await w.orch.sendUserMessage(w.project.id, { text: "그거 언제 돼?" });
    await until(() => w.envelope(m.id).length === 1, "넣음"); await w.dies(found); await w.settledOnce(m.id);
  });
  test(`터미널이 죽은 뒤 기록을 늦게 다 읽었다(${found}): 그때 한 번만 다시 묻는다`, async () => {
    const w = await broken({ detail: "socket closed" }, 1);
    const m = await w.orch.sendUserMessage(w.project.id, { text: "그거 언제 돼?" });
    await until(() => w.envelope(m.id).length === 1, "넣음"); await w.dies("reading"); await Bun.sleep(100);
    // 받았는지 모르는 동안에는 다시 넣지 않고(두 번 답할 수 있다), 다른 AI 로 바꾸지도 않는다.
    expect(w.envelope(m.id)).toHaveLength(1);
    expect(await w.orch.patchMemberConfig(w.S, { cli: "codex" }).catch(e => (e as { code: string }).code)).toBe("cli_switch_delivery_unknown");
    await w.dies(found); await w.settledOnce(m.id);
  });
}

test("대표가 재운 턴의 글은 늦게 받은 것으로 확인돼도 다시 묻지 않는다", async () => {
  const w = await broken({ detail: "socket closed" }, 1);
  const m = await w.orch.sendUserMessage(w.project.id, { text: "그거 언제 돼?" });
  await until(() => w.envelope(m.id).length === 1, "넣음"); await Bun.sleep(50);
  (w.orch as never as { endExecution: (member: unknown, result: string, why: unknown) => void }).endExecution(w.me(), "interrupted", { code: "why.slept" });
  await w.dies("received"); await Bun.sleep(200);
  expect(w.envelope(m.id)).toHaveLength(1);
});
