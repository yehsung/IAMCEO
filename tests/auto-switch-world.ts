// 비서 AI 자동 전환 시험이 함께 쓰는 세상(명세 5절의 상태 표). 실행기와 한도·로그인 읽기만 가짜이고 나머지는 운영과 같은 길을 돈다. 글은 지어낸 것이다.
import { mkdtempSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PUSH_BUNDLE_ID } from "../shared/push.ts";
import type { CliProvider, SecretaryAiState, SecretaryAiSwitch, SecretaryAutoSwitch, WsEvent } from "../shared/types.ts";
import type { AgyUsage } from "../server/gemini-quota.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { Store } from "../server/store.ts";
import type { SecretaryAiAuto } from "../server/secretary-auto-switch.ts";
import { CoreError } from "../server/runner/core-client.ts";
import { carryWorld } from "./carry-world.ts";
import { FakeRunner, until } from "./secretary-fixture.ts";

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** 남은 양(%)과 풀릴 때까지. */
export interface Left { five?: number; week?: number; fiveIn?: number; weekIn?: number }
/** 비서의 한도 글. 때는 적지 않는다: 읽은 한도에서 안다. */
const FULL: Record<CliProvider, string> = { gemini: "⚠ You've reached your Google AI Pro quota limit.", claude: "You've hit your limit", codex: "You've hit your usage limit." };

export async function autoWorld(opts: { cli?: CliProvider; auto?: SecretaryAutoSwitch; left?: Partial<Record<CliProvider, Left>>; ready?: Partial<Record<CliProvider, SecretaryAiState>> } = {}) {
  const cli = opts.cli ?? "gemini", w = await carryWorld(cli), { orch, store, runner, S } = w;
  let skew = 0;
  const now = () => Date.now() + skew, iso = (ms: number) => new Date(now() + ms).toISOString();
  (orch.apiRecovery as unknown as { now: () => number }).now = now;
  const auto = (orch as unknown as { aiAuto: SecretaryAiAuto }).aiAuto;

  // ---- 로그인 ----
  const ready: Record<CliProvider, SecretaryAiState> = { gemini: "ready", claude: "ready", codex: "not_installed", ...opts.ready };
  let slow: Promise<void> | null = null;
  orch.secretaryAiState = async one => { await slow; return ready[one]; };
  orch.secretaryAiKnown = one => ready[one];

  // ---- 한도 ----
  const agy: { usage: AgyUsage | null; last: AgyUsage | null; reads: number; broken: boolean } = { usage: null, last: null, reads: 0, broken: false };
  // 운영처럼 한도에 걸린 순간에도 읽는다(usage-switch.ts geminiUsageFailure).
  const usage = orch as unknown as { geminiQuota: unknown; usageSwitch: { geminiQuota: unknown } };
  usage.usageSwitch.geminiQuota = usage.geminiQuota = {
    read: async () => { agy.reads++; await slow; if (agy.broken || !agy.usage) return null; return agy.last = { ...agy.usage, at: iso(0) }; },
    latest: () => agy.last, stop: () => {},
  };
  /** 그 AI 의 남은 양을 정한다. Gemini 는 새로 읽어야 알고, 다른 AI 는 기록에 있다. */
  const left = (one: CliProvider, value: Left) => {
    const { five = 100, week = 100, fiveIn = 3 * HOUR, weekIn = 4 * DAY } = value;
    if (one === "gemini") {
      agy.usage = { at: iso(0), groups: [{ name: "Gemini Models", models: ["Gemini 4 Neon"], buckets: [
        { id: "gemini-5h", window: "5h", remainingFraction: five / 100, resetAt: iso(fiveIn) }, { id: "gemini-weekly", window: "weekly", remainingFraction: week / 100, resetAt: iso(weekIn) }] }] };
      return;
    }
    for (const [id, minutes, pct, inMs] of [[one === "claude" ? "five_hour" : "primary", 300, five, fiveIn], [one === "claude" ? "seven_day" : "secondary", 10_080, week, weekIn]] as const)
      store.db.query("INSERT INTO usage_limits (provider, window_id, window_minutes, used_pct, resets_at, observed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET used_pct = excluded.used_pct, resets_at = excluded.resets_at, observed_at = excluded.observed_at")
        .run(one, id, minutes, 100 - pct, iso(inMs), iso(0));
  };
  for (const one of ["gemini", "claude", "codex"] as const) left(one, opts.left?.[one] ?? {});

  // ---- 알림과 사건 ----
  const push = new PushStore(store.db, { providers: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }] });
  (store as unknown as { recorder: PushEventRecorder }).recorder = new PushEventRecorder(push);
  const device = push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "sandbox", deviceToken: "ab", authorization: "authorized" });
  push.patchDevice(device.id, { expectedRevision: device.revision, enabled: true });
  const events: WsEvent[] = [];
  w.bus.subscribe(event => { events.push(event); });

  const set = (value: SecretaryAutoSwitch) => { store.patchSettings({ secretaryAutoSwitch: value }); };
  if (opts.auto) set(opts.auto);
  const calm = async () => { for (let i = 0; i < 3; i++) { await auto.idle(); await Bun.sleep(5); } };
  const view = (projectId = w.project.id): SecretaryAiSwitch | undefined => store.requireProject(projectId).secretary?.aiSwitch;
  /** 그 상태가 될 때까지. why·cause 까지 보려면 'waiting/off' 처럼. 평소는 'none'. */
  const shape = (projectId?: string) => { const v = view(projectId); return !v ? "none" : v.state === "waiting" ? `waiting/${v.why}` : v.state === "returning" ? `returning/${v.cause}` : v.state; };
  const world = {
    ...w, auto, ready, agy, push, events, left, set, now, calm, view, shape,
    hold: () => { let open!: () => void; slow = new Promise<void>(resolve => { open = () => { slow = null; resolve(); }; }); return () => open(); },
    rec: (projectId = w.project.id) => auto.book.get(projectId),
    is: async (want: string, projectId?: string) => { try { await until(() => shape(projectId) === want, want, 6_000); } catch { throw new Error(`${want} 이어야 하는데 ${shape(projectId)}: ${JSON.stringify(auto.book.get(projectId ?? w.project.id))}`); } await calm(); if (shape(projectId) !== want) throw new Error(`${want} 이었다가 ${shape(projectId)}`); },
    /** 지금 도는 턴이 한도로 끝난다. */
    full: (memberId = S) => { runner.fail(memberId, FULL[store.requireMember(memberId).cli]); },
    /** 대표가 말하고, 그 턴이 한도로 끝난다. */
    async ownerHits(text = "전단지 봐 줘") { const m = await w.hears(text); world.full(); return m; },
    /** 팀의 소식을 전하던 턴이 한도로 끝난다. */
    async newsHits(title = "표지를 고쳤습니다", kind: "완료" | "막힘" = "완료") {
      await world.news(kind, title);
      orch.flushOwnerDigests(undefined, Date.now() + 200_000);
      await until(() => runner.isBusy(S) && w.sent().at(-1)!.includes(title), "소식 턴"); await until(() => store.listPending(S).every(d => !d.wake), "받음");
      world.full();
    },
    news: async (kind: "완료" | "막힘", title: string) => { const done = await w.call(w.pm, "owner_notify", { kind, title, body: "" }); if (done.isError) throw new Error(done.text); },
    /** 때가 흐르고 틱이 돈다. */
    async pass(ms: number) {
      skew += ms; (orch.apiRecovery as unknown as { lastUsageCheck: number }).lastUsageCheck = 0;
      await orch.apiRecovery.tick(); await auto.tick(); await calm();
    },
    tick: async () => { await auto.tick(); await calm(); },
    /** 비서가 한 줄 답하고 턴을 끝낸다. */
    async answers(text = "네, 봤어요") { await until(() => runner.isBusy(S), "일하는 중"); const done = await w.act("post", { kind: "진행", title: text }); if (done.isError) throw new Error(done.text); await w.finish(); await calm(); },
    /** 다른 프로젝트의 비서도 한 줄 답하고 턴을 끝낸다. */
    async replies(memberId: string) {
      await until(() => runner.isBusy(memberId), "일하는 중");
      const done = await (orch as never as { handleAgentOperation: Function }).handleAgentOperation(store.requireMember(memberId), "post", { kind: "진행", title: "네, 봤어요" }, { operationId: randomUUID().replaceAll("-", "") }) as { isError?: boolean; text: string };
      if (done.isError) throw new Error(done.text);
      runner.end(memberId); await until(() => !runner.isBusy(memberId), "턴 끝"); await calm();
    },
    notes: (projectId = w.project.id) => store.listMessages(projectId).filter(m => m.secretaryAi).map(m => ({ code: m.textCode?.replace("chat.secretary_ai_", ""), event: m.secretaryAi!.event, alert: m.secretaryAi!.alert, decisionId: m.decisionId ?? null })),
    codes: (projectId?: string) => world.notes(projectId).map(n => n.code),
    /** 전환을 알린 푸시의 열쇠에서 episode 를 뺀 것. */
    pushes: () => push.listEvents().filter(e => e.sourceKey.startsWith("secretary-ai:")).map(e => e.sourceKey.split(":")[2]!),
    cards: (projectId = w.project.id) => store.listDecisions(projectId).filter(d => d.kind === "usage_limit" && d.status === "open"),
    allCards: (projectId = w.project.id) => store.listDecisions(projectId).filter(d => d.kind === "usage_limit"),
    press: (action: "return" | "keep" | "use" | "wait", one?: CliProvider, projectId = w.project.id, episode = auto.book.get(projectId)!.episode) => orch.pressSecretaryAiSwitch(projectId, { episode, action, ...(one ? { cli: one } : {}) }),
    switchOn: (value: { on: boolean; ais?: CliProvider[] }) => orch.updateSettings({ secretaryAutoSwitch: value }),
    /** 비서가 있는 프로젝트를 하나 더. */
    async another(name: string, one: CliProvider = cli) {
      const project = store.createProject({ name, cwd: realpathSync(mkdtempSync(join(tmpdir(), "iamceo-auto-"))), runnerEnabled: true });
      orch.adoption.created(project.id, one);
      const pm = await orch.startConductor(project.id); await orch.pump(pm.id);
      await until(() => !!store.getSecretary(project.id)?.sessionId || !!store.getSecretary(project.id)?.paneId, "비서");
      const secretary = store.getSecretary(project.id)!;
      return { project, secretary, async hits(text = "표지 봐 줘") {
        const m = await orch.sendUserMessage(project.id, { text });
        await until(() => runner.isBusy(secretary.id) && store.db.query("SELECT 1 FROM deliveries WHERE ref_id = ? AND status = 'delivered'").get(m.id) !== null, "받음"); world.full(secretary.id); return m;
      } };
    },
  };
  return world;
}
export type AutoWorld = Awaited<ReturnType<typeof autoWorld>>;
export const ON: SecretaryAutoSwitch = { on: true, ais: ["gemini", "claude"] };
export const WEEK: Left = { week: 0, five: 60 };
export const FIVE: Left = { five: 0, week: 60 };

type Opts = NonNullable<Parameters<typeof autoWorld>[0]>;
/** 묻는 중. */
export async function asking(opts: Opts = {}) { const w = await autoWorld({ left: { gemini: WEEK }, ...opts }); const m = await w.ownerHits(); await w.is("asking"); return { ...w, m }; }
/** 전환 중. 기본은 대표에게 답을 마치고 쉬는 때다. busy 면 답하는 중. */
export async function switched(opts: Opts & { busy?: boolean } = {}) {
  const { busy, ...rest } = opts, w = await autoWorld({ auto: ON, left: { gemini: WEEK }, ...rest }), m = await w.ownerHits();
  await w.is("switched"); await until(() => w.envelope(m.id).length === 2 && w.runner.isBusy(w.S), "새 AI 가 받음");
  if (!busy) await w.answers();
  return { ...w, m };
}
/** 돌아오는 중: 비서가 답하는 중이라 아직 못 돌아갔다. */
export async function returning(cause: "reset" | "owner" | "off", opts: Opts = {}) {
  const w = await switched({ ...opts, busy: true });
  if (cause === "reset") { w.left("gemini", {}); await w.pass(5 * DAY); }
  else if (cause === "owner") await w.press("return");
  else await w.switchOn({ on: false });
  await w.is(`returning/${cause}`);
  return w;
}
/** 기다림. */
export async function waiting(why: NonNullable<SecretaryAiSwitch["why"]>, opts: Opts = {}): Promise<AutoWorld> {
  const make = (more: Opts) => autoWorld({ auto: ON, left: { gemini: WEEK }, ...more, ...opts });
  if (why === "declined") { const w = await switched(opts); await w.press("return"); await w.is("waiting/declined"); return w; }
  if (why === "drained") { const w = await switched(opts); w.left("claude", { week: 5 }); await w.tick(); await w.is("waiting/drained"); return w; }
  const w = await make(why === "soon" ? { left: { gemini: { five: 0, fiveIn: 15 * MINUTE } } } : why === "five_hour" ? { left: { gemini: FIVE } } : why === "all_limited" ? { left: { gemini: WEEK, claude: { week: 15 } } }
    : why === "unavailable" ? { ready: { claude: "login_needed" } } : why === "off" ? { auto: { on: false, ais: [] } } : { ready: { claude: "not_installed" }, auto: { on: true, ais: ["gemini"] } });
  if (why === "five_hour") await w.newsHits(); else await w.ownerHits();
  await w.is(`waiting/${why}`);
  return w;
}

/**
 * 지금 이 순간 서버가 꺼졌다가 다시 떴다: DB 를 그대로 베껴 새 서버로 연다. 터미널은 살아 있다(alive 가 false 면 모두 사라졌다).
 * 알림 표도 함께 베껴지므로, 같은 일을 또 알리면 드러난다.
 */
export async function crash(w: AutoWorld, opts: { alive?: boolean; dead?: CliProvider; /** 자동 전환 표가 없다. */ drop?: boolean } = {}) {
  const path = join(mkdtempSync(join(tmpdir(), "iamceo-auto-db-")), "copy.db");
  w.store.db.query("VACUUM INTO ?").run(path);
  const db = openDb(path); if (opts.drop) { db.run("DROP TABLE secretary_ai_switches"); db.run("DROP TABLE secretary_ai_episodes"); }
  const push = new PushStore(db, { providers: () => [{ environment: "sandbox" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }] });
  const store = new Store(db, new Bus(), new PushEventRecorder(push)); store.decisionGatherMs = 0;
  const runner = new FakeRunner(); runner.store = store; for (const id of opts.alive === false ? [] : w.runner.busy) runner.busy.add(id);
  if (opts.dead) { const start = runner.start.bind(runner); runner.start = async (m, o) => { if (m.cli === opts.dead) throw new CoreError("invalid", "뜨지 않음"); return start(m, o); }; }
  Object.assign(runner, { usageLimitSnapshot: async () => ({ menu: null, state: "error" }), traceEnvelope: (_m: unknown, marker: string) => ({ kept: runner.sent.some(x => x.text.includes(marker)) || w.runner.sent.some(x => x.text.includes(marker)), compacted: false }) });
  if (opts.alive === false) for (const m of store.listAllMembers()) store.patchMember(m.id, { paneId: null, status: "offline" });
  const orch = new Orchestrator({ config: w.config, store, runners: new Map([["core", runner]]) as never, secretaryAlways: true, timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, secretaryChat: { gatherMs: 0, prepTurn: false } } });
  orch.secretaryAiState = async one => w.ready[one]; orch.secretaryAiKnown = one => w.ready[one];
  const inner = orch as unknown as { aiAuto: SecretaryAiAuto; geminiQuota: unknown }; inner.geminiQuota = (w.orch as unknown as { geminiQuota: unknown }).geminiQuota;
  (orch.apiRecovery as unknown as { now: () => number }).now = w.now;
  const auto = inner.aiAuto, projectId = w.project.id;
  const calm = async () => { for (let i = 0; i < 4; i++) { await auto.idle(); await Bun.sleep(10); } };
  const shape = (id = projectId) => { const v = store.requireProject(id).secretary?.aiSwitch; return !v ? "none" : v.state === "waiting" ? `waiting/${v.why}` : v.state === "returning" ? `returning/${v.cause}` : v.state; };
  // 끝을 모르는 세션 띄우기·끝내기는 실행 엔진이 확인해 준다: 여기서는 그 터미널이 없다고 답한 것으로 한다.
  for (const journal of store.listPendingLifecycleJournals()) (orch as unknown as { finishLifecycle(j: unknown, how: string, why: string): void }).finishLifecycle(journal, "refused", "터미널 없음");
  await orch.recover(); await calm();
  return { orch, store, runner, auto, push, calm, shape, me: () => store.requireMember(w.S), rec: () => auto.book.get(projectId),
    is: async (want: string, id?: string) => { try { await until(() => shape(id) === want, want, 6_000); } catch { throw new Error(`${want} 이어야 하는데 ${shape(id)}: ${JSON.stringify(auto.book.get(id ?? projectId))}`); } await calm(); if (shape(id) !== want) throw new Error(`${want} 이었다가 ${shape(id)}`); },
    codes: (id = projectId) => store.listMessages(id).filter(m => m.secretaryAi).map(m => m.textCode?.replace("chat.secretary_ai_", "")),
    pushes: () => push.listEvents().filter(e => e.sourceKey.startsWith("secretary-ai:")).map(e => e.sourceKey.split(":")[2]!),
    tick: async () => { (orch.apiRecovery as unknown as { lastUsageCheck: number }).lastUsageCheck = 0; await orch.apiRecovery.tick(); await auto.tick(); await calm(); },
    stop: async () => { await orch.shutdown(); db.close(); } };
}
