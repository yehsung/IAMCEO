// 0.5.1: 한도, 빌리기, 돌아오기, 서버 재시작 사이에 온 팀 소식을 아무 순서로나 섞는다. 소식마다 지키는 것은 하나다: 대표에게 꼭 한 번 간다.
// 비서가 답을 마친 턴에 전할 소식으로 한 번 실렸거나, 비서가 아예 말할 수 없던 때면 서버가 한 번 알렸거나. 둘 다거나 둘 다 아니면 잘못이다.
// 실패하면 이름의 번호로 똑같이 다시 돈다. 더 많이: NEWS_SEEDS=200 NEWS_FROM=1000
import { expect, setDefaultTimeout, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { CliProvider } from "../shared/types.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { autoWorld, crash, DAY, FIVE, HOUR, MINUTE, ON, WEEK, type AutoWorld } from "./auto-switch-world.ts";

setDefaultTimeout(180_000);
const FROM = Number(process.env.NEWS_FROM ?? 1), SEEDS = Number(process.env.NEWS_SEEDS ?? 6), STEPS = 28;
const random = (seed: number) => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4_294_967_296; };
type Live = Pick<AutoWorld, "orch" | "store" | "runner" | "auto" | "push">;
const FULL: Record<CliProvider, string> = { gemini: "⚠ You've reached your Google AI Pro quota limit.", claude: "You've hit your limit", codex: "You've hit your usage limit." };

for (let seed = FROM; seed < FROM + SEEDS; seed++) test(`소식을 섞는다 ${seed}`, async () => {
  const roll = random(seed), pick = <T,>(of: readonly T[]): T => of[Math.floor(roll() * of.length)]!, log: string[] = [];
  const home = pick(["gemini", "gemini", "claude"] as const), away: CliProvider = home === "gemini" ? "claude" : "gemini";
  const w = await autoWorld({ cli: home, auto: ON }), S = w.S, projectId = w.project.id;
  let live: Live = w, said = 0;
  const titles: string[] = [], heard = new Map<string, number>(), early: string[] = [];
  const me = () => live.store.requireMember(S), busy = () => live.runner.isBusy(S), limited = () => !!live.orch.apiRecovery.usageLimited(S);
  const calm = async () => { for (let i = 0; i < 4; i++) { await live.auto.idle(); await Bun.sleep(8); } };
  const act = (member: ReturnType<typeof me>, tool: string, args: Record<string, unknown>) => (live.orch as never as { handleAgentOperation: Function }).handleAgentOperation(member, tool, args, { operationId: randomUUID().replaceAll("-", "") });
  const flush = () => live.orch.flushOwnerDigests(undefined, Date.now() + 200_000);
  const alerted = (title: string) => { const row = live.store.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE title = ? AND channel = 'team'").get(title); return !!row && new PushEventRecorder(live.push).alerted({ message: row.id }); };
  const pass = async (ms: number) => { if (live === w) return w.pass(ms); await w.pass(ms); (live.orch.apiRecovery as unknown as { lastUsageCheck: number }).lastUsageCheck = 0; await live.orch.apiRecovery.tick(); await live.auto.tick(); await calm(); };
  const answer = async () => {
    if (!busy()) return;
    const lines = live.runner.textsTo(S).at(-1)?.split("\n") ?? w.runner.textsTo(S).at(-1)!.split("\n");
    await act(me(), "post", { kind: "진행", title: `네 ${++said}` });
    if (!busy()) return;
    for (const title of titles) if (lines.some(line => line.includes(`「${title}」`) && !line.includes("(알림으로 전함)") && !line.includes("(참고)"))) heard.set(title, (heard.get(title) ?? 0) + 1);
    live.runner.end(S);
  };
  const news = async () => {
    const title = `소식 ${++said}번`, before = limited(); titles.push(title);
    await act(live.store.requireMember(w.pm.id), "owner_notify", { kind: pick(["완료", "막힘"]), title, body: "" }); if (roll() < 0.8) flush(); await calm();
    if (!before && !limited() && alerted(title)) early.push(title);
  };
  // 비서의 입력칸을 창이 가렸거나 쓰던 글이 남아 세션을 끝낼 수 없다. 풀리면 실행기가 알린다.
  let shut: "close_screen_covered" | "close_draft_typed" | null = null;
  const wall = (runner: Live["runner"]) => { const stop = runner.stop.bind(runner); runner.stop = async m => { if (m.id === S && shut) throw new CoreError("input_busy", "입력칸", false, "not_written", undefined, shut); return stop(m); }; };
  const open = () => { if (shut) { shut = null; live.runner.cb({ type: "input_ready", memberId: S }); } };
  wall(w.runner);
  const acts: [string, () => unknown][] = [
    ["입력칸 막힘", () => { shut = pick(["close_screen_covered", "close_draft_typed"] as const); }], ["입력칸 풀림", open], ["입력칸 풀림", open],
    ["말", () => live.orch.sendUserMessage(projectId, { text: `부탁 ${++said}` })], ["소식", news], ["소식", news], ["소식", news], ["소식 둘", async () => { await news(); await news(); }],
    ["답", answer], ["답", answer], ["답", answer], ["답", answer],
    ["한도", () => { if (busy()) { const cli = me().cli; if (cli === home || roll() < 0.4) { w.left(cli, pick([WEEK, FIVE])); live.runner.fail(S, FULL[cli]); } } }], ["한도", () => { if (busy() && me().cli === home) { w.left(home, pick([WEEK, FIVE])); live.runner.fail(S, FULL[home]); } }],
    ["빌린 AI 적게", () => w.left(away, pick([{ five: 15 }, { five: 3 }, { week: 5 }, {}]))], ["원래 AI 풀림", async () => { w.left(home, {}); await pass(6 * HOUR); }],
    ["버튼", () => { const v = live.store.requireProject(projectId).secretary?.aiSwitch; if (v?.state === "switched") return live.orch.pressSecretaryAiSwitch(projectId, { episode: v.episode, action: "return" }).catch(() => {}); }],
    ["잠깐", () => pass(pick([MINUTE, 6 * MINUTE]))], ["한참", () => pass(pick([2 * HOUR, DAY]))],
    ["재시작", async () => { if (live === w && roll() < 0.5) { flush(); await calm(); live = await crash(w) as unknown as Live; wall(live.runner); } }],
  ];
  try {
    for (let i = 0; i < STEPS; i++) { const [name, run] = pick(acts); log.push(name); await run(); await calm(); await Bun.sleep(12); await calm(); }
    log.push("끝"); open();
    const waits = () => live.store.listPending(S).filter(d => d.wake);
    for (let i = 0; i < 40; i++) { flush(); await calm(); if (busy()) await answer(); await calm(); w.left(home, {}); w.left(away, {}); if (!busy() && !waits().length && !live.store.requireProject(projectId).secretary?.aiSwitch) break; await pass(i < 6 ? 2 * MINUTE : 6 * HOUR); await Bun.sleep(12); }
    expect(waits()).toEqual([]);
    expect(titles.map(title => [title, heard.get(title) ?? 0, alerted(title)]).filter(([, n, told]) => (n as number) + (told ? 1 : 0) !== 1)).toEqual([]);
    // 비서가 말할 수 있던 때의 소식은 서버가 가로채지 않는다.
    expect(early).toEqual([]);
  } catch (error) { console.error(`[${seed}] ${home} ${log.join(" ")}\n${JSON.stringify(live.auto.book.get(projectId))}\n${live.store.listMessages(projectId).filter(m => m.secretaryAi).map(m => m.textCode).join(" ")}`); throw error; }
  finally { if (live !== w) await (live as unknown as { stop(): Promise<void> }).stop().catch(() => {}); }
});
