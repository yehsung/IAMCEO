// 0.5.0 비서 AI 자동 전환을 아무 순서로나 흔든다: 말, 소식, 한도, 풀림, 읽기와 다른 거절, 뜨지 않음, 로그인 풀림, 스위치, 버튼, 서버 재시작.
// 순서마다 지키는 것: 막힌 AI 를 되풀이해 부르지 않는다, 마지막 전환 글이 지금 답하는 AI 와 같다, 같은 한도에서 같은 일을 두 번 알리지 않는다, 끝에는 모든 말에 답한다.
// 실패하면 이름의 번호로 똑같이 다시 돈다. 더 많이: AUTO_SEEDS=200 AUTO_FROM=1000
import { expect, setDefaultTimeout, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { CliProvider } from "../shared/types.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { autoWorld, crash, DAY, FIVE, HOUR, MINUTE, ON, WEEK, type AutoWorld, type Left } from "./auto-switch-world.ts";

setDefaultTimeout(180_000);
const FROM = Number(process.env.AUTO_FROM ?? 1), SEEDS = Number(process.env.AUTO_SEEDS ?? 10), STEPS = 24;
const random = (seed: number) => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4_294_967_296; };
type Live = Pick<AutoWorld, "orch" | "store" | "runner" | "auto" | "push">;
/** 글이 말하는, 지금 답하는 AI. */
const speaks = (code: string, about: { from: CliProvider; to: CliProvider | null }) => /^(switched|relapsed|extended|kept)/.test(code) ? about.to : about.from;

for (let seed = FROM; seed < FROM + SEEDS; seed++) test(`아무 순서 ${seed}`, async () => {
  const roll = random(seed), pick = <T,>(of: readonly T[]): T => of[Math.floor(roll() * of.length)]!, log: string[] = [];
  const home = pick(["gemini", "gemini", "claude"] as const), away: CliProvider = home === "gemini" ? "claude" : "gemini";
  const w = await autoWorld({ cli: home, auto: pick([ON, ON, ON, { on: null, ais: [] }]) }), S = w.S, projectId = w.project.id;
  let live: Live = w, said = 0, calls = 0;
  const wall: Partial<Record<CliProvider, boolean>> = {}, dead: Partial<Record<CliProvider, boolean>> = {}, texts: string[] = [];
  const FULL: Record<CliProvider, () => string> = {
    gemini: () => "⚠ You've reached your Google AI Pro quota limit.", codex: () => "You've hit your usage limit.",
    claude: () => pick(["You've hit your limit", `You've hit your limit · resets ${new Date(w.now() + pick([-2, 90, 200]) * MINUTE).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase()}`]),
  };
  const me = () => live.store.requireMember(S), busy = () => live.runner.isBusy(S);
  const hook = (runner: Live["runner"]) => {
    const send = runner.send.bind(runner), start = runner.start.bind(runner);
    runner.send = async (m, body) => { if (m.id === S) calls++; const done = await send(m, body); if (m.id === S && wall[me().cli]) { const cli = me().cli; setTimeout(() => { if (live.runner === runner && busy() && me().cli === cli) runner.fail(S, FULL[cli]()); }, 5); } return done; };
    runner.start = async (m, o) => { if (m.id === S) { calls++; if (m.cli && dead[m.cli]) throw new CoreError("invalid", "뜨지 않음"); } return start(m, o); };
  };
  hook(w.runner);
  const calm = async () => { for (let i = 0; i < 4; i++) { await live.auto.idle(); await Bun.sleep(8); } };
  const pass = async (ms: number) => { if (live === w) return w.pass(ms); await w.pass(ms); (live.orch.apiRecovery as unknown as { lastUsageCheck: number }).lastUsageCheck = 0; await live.orch.apiRecovery.tick(); await live.auto.tick(); await calm(); };
  const answer = async () => {
    if (!busy()) return;
    await (live.orch as never as { handleAgentOperation: Function }).handleAgentOperation(me(), "post", { kind: "진행", title: `네 ${++said}` }, { operationId: randomUUID().replaceAll("-", "") });
    if (busy()) live.runner.end(S);
  };
  const quiet = (run: () => unknown) => Promise.resolve().then(run).catch((error: { status?: number }) => { if (error?.status !== 409 && error?.status !== 400) throw error; });
  const amounts: Left[] = [{}, {}, WEEK, FIVE, { week: 15 }, { week: 5 }, { five: 0, fiveIn: 10 * MINUTE }];
  const acts: [string, () => unknown][] = [
    ["말", async () => { texts.push((await live.orch.sendUserMessage(projectId, { text: `부탁 ${++said}` })).id); }], ["말", async () => { texts.push((await live.orch.sendUserMessage(projectId, { text: `부탁 ${++said}` })).id); }],
    ["소식", async () => { if (live === w) { await w.news(pick(["완료", "막힘"]), `소식 ${++said}`); w.orch.flushOwnerDigests(undefined, Date.now() + 200_000); } }],
    ["한도", () => { if (busy()) { const cli = me().cli; w.left(cli, pick([WEEK, FIVE])); live.runner.fail(S, FULL[cli]()); } }], ["한도", () => { if (busy()) live.runner.fail(S, FULL[me().cli]()); }],
    ["답", answer], ["답", answer], ["답", answer],
    ["남은 양", () => w.left(pick([home, away]), pick(amounts))], ["읽기와 다름", () => { const cli = pick([home, home, away]); wall[cli] = !wall[cli]; }],
    ["뜨지 않음", () => { dead[away] = !dead[away]; }], ["로그인", () => { w.ready[away] = w.ready[away] === "ready" ? "login_needed" : "ready"; live.orch.secretaryAiFound(); }],
    ["스위치", () => quiet(() => live.orch.updateSettings({ secretaryAutoSwitch: roll() < 0.4 ? { on: false } : { on: true, ais: ["gemini", "claude"] } }))],
    ["버튼", () => quiet(() => { const v = live.store.requireProject(projectId).secretary?.aiSwitch; if (v) return live.orch.pressSecretaryAiSwitch(projectId, { episode: v.episode, ...(v.state === "asking" ? pick([{ action: "use" as const, cli: away }, { action: "wait" as const }]) : { action: pick(["return", "return", "keep"] as const) }) }); })],
    ["잠깐", () => pass(pick([MINUTE, 6 * MINUTE, 31 * MINUTE]))], ["한참", () => pass(pick([2 * HOUR, 6 * HOUR, DAY]))], ["며칠", () => pass(5 * DAY)],
    ["재시작", async () => { if (live === w && roll() < 0.4) { const next = await crash(w); hook(next.runner); live = next as unknown as Live; for (const id of [S]) if (next.runner.isBusy(id) && roll() < 0.5) await answer(); } }],
  ];
  const check = () => {
    const rec = live.auto.book.get(projectId), cli = me().cli;
    const said = live.store.listMessages(projectId).filter(m => m.secretaryAi).at(-1);
    if (said && !rec?.moving) expect(speaks(said.textCode!.replace("chat.secretary_ai_", ""), said.secretaryAi!)).toBe(cli);
    const keys = live.push.listEvents().filter(e => e.sourceKey.startsWith("secretary-ai:")).map(e => e.sourceKey);
    expect(new Set(keys).size).toBe(keys.length);
  };
  try {
    for (let i = 0; i < STEPS; i++) {
      const [name, run] = pick(acts), before = calls; log.push(name); await run(); await calm(); await Bun.sleep(12); await calm();
      expect(calls - before).toBeLessThanOrEqual(12); check();
    }
    // 두 AI 가 모두 멀쩡해지면, 대표가 더 하지 않아도 모든 말에 답하고 평소로 돌아온다.
    log.push("끝"); for (const cli of [home, away]) { wall[cli] = false; dead[cli] = false; w.ready[cli] = "ready"; w.left(cli, {}); }
    const waits = () => live.store.listPending(S).filter(d => d.wake);
    for (let i = 0; i < 40; i++) { if (busy()) await answer(); await calm(); w.left(home, {}); w.left(away, {}); if (!busy() && !waits().length && !live.store.requireProject(projectId).secretary?.aiSwitch) break; await pass(i < 6 ? 2 * MINUTE : 6 * HOUR); await Bun.sleep(12); }
    expect(waits().map(d => [d.kind, d.status, d.holdReason])).toEqual([]); expect(live.store.requireProject(projectId).secretary?.aiSwitch).toBeUndefined(); check();
    expect(texts.map(id => live.store.replyOf(id)?.state).filter(state => state !== "replied")).toEqual([]);
  } catch (error) { console.error(`[${seed}] ${home} ${log.join(" ")}\n${JSON.stringify(live.auto.book.get(projectId))}\n${JSON.stringify({ ...me(), instructions: undefined })}\n${live.store.listMessages(projectId).filter(m => m.secretaryAi).map(m => m.textCode).join(" ")}`); throw error; }
  finally { if (live !== w) await (live as unknown as { stop(): Promise<void> }).stop().catch(() => {}); }
});
