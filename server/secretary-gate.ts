// 0.4.0 비서의 세션을 띄우기 바로 앞의 문. 어떤 까닭으로 띄우든(대표의 글, 소식 묶음, 미리 띄우기, 재시작, 설정 바꾸기) Orchestrator.startManaged 가 여기를 지난다.
//
// - 그 프로젝트에서 쓰던 AI 나 대표가 고른 AI 로만 띄운다. 어느 AI 인지는 secretary-setup.ts 의 decideSecretaryStart 가 정하고, 여기서는 상태를 읽고 명부를 맞춘다.
// - 쓸 AI 가 없으면 SecretaryNeedsAi 를 던진다. 실패로 세지 않고, 부르는 쪽은 비서 앞의 글을 보류한다. 로그인을 확인하거나 간격이 지나면 다시 해 본다.
// - 띄우는 중, 막힘, 실패 횟수는 메모리에만 둔다. 서버가 다시 뜨면 처음 띄울 때와 probe 가 다시 셈한다.
//
// 문지기(SECRETARY_ALWAYS)가 꺼져 있으면 on 이 거짓이고 아무 데서도 부르지 않는다.
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { CliProvider, Member, Message, SecretaryModeSetting, SecretarySetup } from "../shared/types.ts";
import { AI_MISSING_NOTE, SECRETARY_NEEDS_AI_NOTE } from "./hold-codes.ts";
import { CoreError } from "./runner/core-client.ts";
import type { RunnerStartResult } from "./runner/types.ts";
import { quietAlertedNews } from "./flows/secretary.ts";
import { toTell } from "./secretary-book.ts";
import { adoptionOf } from "./secretary-carry.ts";
import { newsItems } from "./secretary-conversation.ts";
import { allowedSecretaryAis, decideSecretaryStart, readSecretaryAiTrace, SETUP_FAILURES, secretarySetup, setupRetryMs, type AiReadiness, type AiReadinessMap, type SecretaryAiTrace, type SecretaryStart } from "./secretary-setup.ts";
import { ApiError, type AppliedConfig, type Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

/** 쓸 AI 가 없어 비서를 띄우지 않았다. 띄우기 실패가 아니다. */
export class SecretaryNeedsAi extends ApiError {
  /** none(0.5.0): 이 Mac 에 AI 가 하나도 없고, 무엇을 설치하든 그 AI 로 시작한다. */
  constructor(none = false) { super(409, none ? AI_MISSING_NOTE : SECRETARY_NEEDS_AI_NOTE, none ? "held_ai_missing" : "held_secretary_ai"); }
}

/** 전부터 그 AI 로 말하던 비서를 다시 열 때 로그인 확인을 기다리는 시간. 늦으면 마지막으로 읽은 값을 쓴다: 부를 때마다 늦어지지 않게. */
const KNOWN_AI_WAIT_MS = 300;
/** 보류된 비서에게 대표가 새 글을 보내면, 마지막 확인 뒤 이만큼 지났을 때 간격을 기다리지 않고 다시 본다. */
const OWNER_RETRY_MS = 5_000;
/** 자고 있는 비서의 AI 를 미리 살피는 간격. */
const PROBE_MS = 30 * 60_000;
/** 비서가 말하지 못하게 된 것을 뒤늦게 알았을 때, 알리지 못한 소식을 거슬러 찾는 가장 긴 시간. */
const UNHEARD_MS = 60 * 60_000;

const ALL: readonly CliProvider[] = ["gemini", "claude", "codex"];
type Needs = Extract<SecretaryStart, { needs: unknown }>["needs"];

interface Trouble {
  blocked: Needs | null;
  /** 0.5.0: 깔린 AI 가 하나도 없고, 무엇을 설치하든 그 AI 로 시작한다. */
  none?: boolean;
  /** 잇달아 띄우지 못한 횟수와 마지막 까닭. */
  failures: number;
  error: string | null;
  /** 막힌 채 다시 본 횟수(간격을 늘린다). */
  tries: number;
  checkedAt: number;
  nextAt: number;
}

export interface SecretaryGatePort {
  store: Store;
  closed(): boolean;
  /** 그 AI 를 지금 쓸 수 있는가. 모르면 unknown. */
  readiness(cli: CliProvider, fresh: boolean, waitMs?: number): Promise<AiReadiness>;
  /** 저장된 설정과 그 AI 의 비서 기본 모델·생각 깊이. */
  overrides(mode: SecretaryModeSetting, cli: CliProvider): { modelOverride: string | null; effortOverride: string | null };
  desiredConfig(member: Member): AppliedConfig;
  dropGeminiRun(memberId: string): void;
  pump(memberId: string): void;
  /** 0.5.0: 대표가 AI 를 고르지 않아 PM 을 따라 AI 가 바뀔 수 있는 비서인가(lead-ai.ts). */
  follows?(projectId: string): boolean;
  /** 0.5.0: 비서가 사용 한도로 멈췄는가. 팀의 완료·막힘을 서버가 바로 알린다. 다른 AI 를 빌려 답하는 동안은 비서가 전하므로 아니다. */
  limited?(projectId: string): boolean;
  /** 0.5.0: 사용 한도 때문에 잠시 빌린 AI 를 쓸 수 없게 됐다. 원래 AI 로 돌려놓는 일을 맡았으면 true(로그인하라고 알리지 않는다). */
  lost?(secretary: Member): boolean;
  now?(): number;
}

/** 띄운 결과. applied 는 부르는 쪽이 띄우기 앞에 셈한 설정과 실제로 띄운 설정이 다를 때만 있다. */
export type GatedStart = RunnerStartResult & { applied?: AppliedConfig };

/** 뜨지 못했다고 셀 오류인가. 떴는지 아직 모르는 것은 세지 않는다: 소유 확인이 끝난 뒤 이어지고, 그 까닭은 팀원 상태에 따로 보인다. */
const failedToStart = (e: unknown): boolean => !(e instanceof SecretaryNeedsAi) && !(e instanceof ApiError && e.code === "project_archived")
  && !(e instanceof CoreError && (e.uncertain || ["starting_unknown", "conflict", "unknown"].includes(e.kind)));
const live = (member: Pick<Member, "paneId" | "status">): boolean => !!member.paneId && member.status !== "offline" && member.status !== "asleep";

export class SecretaryGate {
  private readonly starting = new Map<string, number>();
  /** 앞의 까닭이 풀린 것을 확인하고 띄우는 중인 프로젝트(대표가 AI 를 바꿨거나, 로그인된 것을 확인했다). 앞의 까닭 대신 '띄우는 중'을 보인다. */
  private readonly solved = new Set<string>();
  private readonly troubles = new Map<string, Trouble>();
  /** 마지막으로 화면에 알린 setup(글자로). */
  private readonly shown = new Map<string, string>();
  /** 비서가 다시 말하게 된 때. 그 앞에 쌓인 소식은 대표가 이미 알림으로 받았다. */
  private readonly voiceBack = new Map<string, string>();
  private readonly checking = new Set<string>();
  /** 살피는 사이에 또 살펴 달라고 한 프로젝트. 그사이 고른 AI 가 바뀌었을 수 있다. */
  private readonly again = new Set<string>();
  private probedAt: number | null = null;

  constructor(private readonly port: SecretaryGatePort, public on: boolean) {}

  private now(): number { return this.port.now?.() ?? Date.now(); }

  // ---- 상태 ----
  /** Project.secretary.setup. 문제가 없으면 undefined. */
  setupOf(projectId: string): SecretarySetup | undefined {
    // 다시 띄워 보는 몇 초 동안에도 앞의 까닭을 그대로 둔다: 풀린 것이 아닌데 '로그인하세요'가 사라졌다 다시 나타나지 않게.
    const trouble = this.troubles.get(projectId), starting = !!this.starting.get(projectId) && (!this.silent(projectId) || this.solved.has(projectId));
    if (!this.on || !trouble && !starting) return undefined;
    const secretary = this.port.store.getSecretary(projectId);
    return secretarySetup({ secretary, open: !!secretary && live(secretary), starting, blocked: trouble?.blocked ?? null, failures: trouble?.failures ?? 0, error: trouble?.error });
  }
  /**
   * 비서가 대표에게 말하지 못하는 동안인가(Store.secretaryVoice). 막혔거나 뜨지 못한 비서, 실행을 꺼 둔 프로젝트의 비서다:
   * 실행을 꺼 두어도 직접 붙인 세션(iamceo join)은 일하고 보고하므로, 그 완료와 막힘을 바로 알린다.
   */
  mute(projectId: string): boolean {
    return this.silent(projectId) || this.on && !!this.port.limited?.(projectId) || this.on && !!this.port.store.db.query("SELECT 1 FROM projects WHERE id = ? AND runner_enabled = 0").get(projectId);
  }
  /** 비서가 막혔거나 잇달아 뜨지 못한 동안인가. 다시 해 보는 잠깐(starting)에도 앞의 까닭이 풀리기 전이면 참이다. */
  private silent(projectId: string): boolean {
    const trouble = this.troubles.get(projectId);
    return !!trouble && (!!trouble.blocked || trouble.failures >= SETUP_FAILURES);
  }
  /** 비서 앞 글을 보류할 때 대표에게 보일 까닭. 평소의 글이면 null. */
  note(projectId: string): string | null { const trouble = this.troubles.get(projectId); return !trouble?.blocked ? null : trouble.none ? AI_MISSING_NOTE : SECRETARY_NEEDS_AI_NOTE; }
  private none(projectId: string, states: AiReadinessMap): boolean { return ALL.every(cli => states[cli] === "not_installed") && !!this.port.follows?.(projectId); }

  /** 지금은 띄워 보지 않고 글을 보류할 때인가. ownerWaiting: 아직 보류한 적 없는 대표의 글이 있다. */
  waiting(projectId: string, ownerWaiting: boolean): boolean {
    const trouble = this.troubles.get(projectId);
    if (!this.on || !trouble) return false;
    const now = this.now();
    return now < trouble.nextAt && !(ownerWaiting && now - trouble.checkedAt >= OWNER_RETRY_MS);
  }

  private trouble(projectId: string, change: (before: Trouble) => Partial<Trouble>): void {
    const now = this.now(), before = this.troubles.get(projectId) ?? { blocked: null, failures: 0, error: null, tries: 0, checkedAt: now, nextAt: now }, silent = this.silent(projectId);
    const next = { ...before, ...change(before), checkedAt: now };
    this.troubles.set(projectId, { ...next, nextAt: now + setupRetryMs(Math.max(next.failures, next.tries)) });
    this.voiceBack.delete(projectId);
    this.show(projectId);
    if (!silent && this.silent(projectId)) this.tellUnheard(projectId);
  }
  private clear(projectId: string): void {
    if (this.silent(projectId)) this.voiceBack.set(projectId, new Date(this.now()).toISOString());
    this.troubles.delete(projectId);
    this.show(projectId);
  }
  /** 바뀌었을 때만 화면에 알린다. */
  private show(projectId: string): void {
    const setup = JSON.stringify(this.setupOf(projectId) ?? null);
    if ((this.shown.get(projectId) ?? "null") === setup) return;
    this.shown.set(projectId, setup);
    if (this.port.store.getProject(projectId)) this.port.store.noteSecretaryChanged(projectId);
  }

  // ---- 띄우기 ----
  /** 문을 지나 띄운다. picked: 대표가 방금 이 AI 로 바꿨다(usable 로 이미 확인했다). */
  async start(member: Member, picked: boolean, launch: (ready: Member) => Promise<RunnerStartResult>): Promise<GatedStart> {
    const { projectId } = member;
    this.starting.set(projectId, (this.starting.get(projectId) ?? 0) + 1);
    if (picked) this.solved.add(projectId);
    this.show(projectId);
    try {
      const ready = picked ? member : await this.pass(member);
      if (this.troubles.get(projectId)?.blocked) { this.solved.add(projectId); this.show(projectId); }
      this.dropLeftovers(ready);
      const started = await launch(ready);
      this.clear(projectId);
      return ready === member ? started : { ...started, applied: this.port.desiredConfig(ready) };
    } catch (e) {
      if (failedToStart(e)) {
        this.trouble(projectId, t => ({ blocked: null, tries: 0, failures: t.failures + 1, error: (e as Error).message.slice(0, 500) }));
      }
      throw e;
    } finally {
      const left = (this.starting.get(projectId) ?? 1) - 1;
      if (left > 0) this.starting.set(projectId, left); else { this.starting.delete(projectId); this.solved.delete(projectId); }
      this.show(projectId);
    }
  }
  /** 띄우자마자 끝나기를 되풀이해 한동안 다시 띄우지 않는다. */
  keepsQuitting(projectId: string, error: string | null): void {
    if (this.on) this.trouble(projectId, () => ({ blocked: null, failures: SETUP_FAILURES, error }));
  }

  private async pass(member: Member): Promise<Member> {
    const trace = readSecretaryAiTrace(this.port.store, member.projectId), states = await this.states(trace, true), decision = decideSecretaryStart(trace, states);
    if ("needs" in decision) {
      if (this.port.lost?.(member)) throw new SecretaryNeedsAi();
      const none = this.none(member.projectId, states);
      this.trouble(member.projectId, t => ({ blocked: decision.needs, none, failures: 0, error: null, tries: t.tries + 1 }));
      throw new SecretaryNeedsAi(none);
    }
    return this.dress(member, trace, decision.start);
  }

  /**
   * 띄울 AI 와 모델을 명부에 맞춘다. 세션을 연 적이 없는 비서만 AI 를 바꾼다(잃을 대화가 없다).
   * 전환이 만들었거나 전환이 AI 를 바꾼 비서에는 모델이 정해져 있지 않다: 처음 띄우기 앞에 비서 기본을 준다. 빠뜨리면 느린 기본 모델로 뜬다.
   */
  private dress(member: Member, trace: SecretaryAiTrace, cli: CliProvider): Member {
    const { store } = this.port, turn = cli !== member.cli && !member.sessionId && !member.paneId;
    const before = adoptionOf(store, member.projectId)?.before as { cli?: unknown } | null | undefined;
    const bare = member.modelOverride == null && member.effortOverride == null && (!trace.opened || !!before && before.cli !== member.cli);
    if (!turn && !bare) return member;
    const mode = store.getSecretaryMode(member.projectId), overrides = this.port.overrides(mode, turn ? cli : member.cli);
    if (!turn && !overrides.modelOverride && !overrides.effortOverride) return member;
    return store.transaction(() => {
      const dressed = store.patchMember(member.id, { ...overrides, ...(turn ? { cli } : {}) });
      // 설정 화면과 다음 띄우기가 같은 AI 를 본다.
      if (turn && mode.cli !== cli) store.setSecretaryMode(member.projectId, { cli });
      return dressed;
    });
  }
  /** 전환이 비서의 AI 를 Gemini 에서 다른 것으로 바꿨으면 Gemini 실행 폴더(지침·MCP 설정)가 남아 있다. */
  private dropLeftovers(member: Member): void {
    if (member.cli !== "gemini") this.port.dropGeminiRun(member.id);
  }

  /** 대표가 이 AI 로 바꾸려 한다, 또는 떠 있는 비서를 새 설정으로 다시 연다. 못 쓰면 지금 세션을 끝내기 전에 거절한다. */
  async usable(member: Member, cli: CliProvider): Promise<void> {
    const state = await this.read(cli, live(member) && member.cli === cli);
    if (state !== "not_installed" && state !== "login_needed") return;
    throw cli === member.cli ? new SecretaryNeedsAi() : new ApiError(409, ERROR_CODES.secretary_ai_not_ready.ko, "secretary_ai_not_ready");
  }

  /** 못 쓴다고 나오면 담아 둔 값을 믿지 않고 한 번 새로 읽는다: 방금 터미널에서 로그인했을 수 있다. */
  private async read(cli: CliProvider, known: boolean): Promise<AiReadiness> {
    const first = await this.port.readiness(cli, false, known ? KNOWN_AI_WAIT_MS : undefined);
    return first === "not_installed" || first === "login_needed" ? this.port.readiness(cli, true) : first;
  }
  /** 쓰던 AI 를 차례로 묻고, 되는 것이 나오면 멈춘다. 모두 안 되면 무엇으로 시작할 수 있는지 보이려고 나머지도 묻는다. */
  private async states(trace: SecretaryAiTrace, hurry: boolean): Promise<AiReadinessMap> {
    const states: AiReadinessMap = {};
    for (const cli of allowedSecretaryAis(trace)) {
      states[cli] = await this.read(cli, hurry && trace.opened === cli);
      if (states[cli] === "ready" || states[cli] === "unknown") return states;
    }
    await Promise.all(ALL.filter(cli => !states[cli]).map(async cli => { states[cli] = await this.read(cli, false); }));
    return states;
  }

  // ---- 다시 보기 ----
  /** 쓸 수 있는 AI 가 생겼을 수 있다(로그인을 확인했다). 막힌 비서를 모두 다시 본다. 기다리지 않는다. */
  recheck(): void {
    if (this.on) for (const [projectId, trouble] of this.troubles) if (trouble.blocked) { if (this.checking.has(projectId)) this.again.add(projectId); else void this.check(projectId, false); }
  }
  /** 30초 점검. 막힌 비서는 늘어나는 간격으로, 자고 있는 비서는 처음과 30분마다 살핀다(소식이 묶이기 전에 안다). */
  tick(): void {
    if (!this.on || this.port.closed()) return;
    const now = this.now();
    for (const [projectId, trouble] of this.troubles) if (trouble.blocked && now >= trouble.nextAt) void this.check(projectId);
    if (this.probedAt !== null && now - this.probedAt < PROBE_MS) return;
    this.probedAt = now;
    for (const { id, runnerEnabled } of this.port.store.secretaryProjects()) if (runnerEnabled && !this.troubles.has(id)) void this.check(id);
  }
  /** 이 비서가 쓸 AI 를 지금 살핀다. 안 되면 무엇을 할지 바로 보인다. */
  look(projectId: string): void { if (this.on && !this.port.closed()) void this.check(projectId, false); }
  /** 대표가 다시 해 보라고 했다. 간격을 기다리지 않는다. 막히거나 실패한 비서였으면 true. */
  retryNow(projectId: string): boolean {
    const trouble = this.troubles.get(projectId);
    if (!this.on || !trouble) return false;
    this.troubles.set(projectId, { ...trouble, nextAt: 0 });
    return true;
  }

  /** counted: 간격을 늘리는 점검인가. */
  private async check(projectId: string, counted = true): Promise<void> {
    const { store } = this.port, secretary = store.getSecretary(projectId);
    if (!secretary || !store.secretaryModeOn(projectId)) { this.troubles.delete(projectId); this.shown.delete(projectId); return; }
    if (this.checking.has(projectId) || this.starting.get(projectId) || live(secretary)) return;
    this.checking.add(projectId);
    try {
      const trace = readSecretaryAiTrace(store, projectId), states = await this.states(trace, false), decision = decideSecretaryStart(trace, states);
      if (this.port.closed() || this.starting.get(projectId)) return;
      if ("needs" in decision && this.port.lost?.(secretary)) return;
      if ("needs" in decision) this.trouble(projectId, t => ({ blocked: decision.needs, none: this.none(projectId, states), failures: 0, error: null, tries: t.tries + (counted ? 1 : 0) }));
      else if (this.troubles.get(projectId)?.blocked) { this.clear(projectId); this.port.pump(secretary.id); }
    } catch (e) { console.warn(`${projectId}: 비서가 쓸 AI 를 확인하지 못했습니다:`, (e as Error).message); }
    finally { this.checking.delete(projectId); if (this.again.delete(projectId) && this.troubles.get(projectId)?.blocked) void this.check(projectId, false); }
  }

  // ---- 알림 ----
  /** 비서가 말하지 못하게 된 것을 이제 알았다. 비서가 마지막으로 말한 뒤 팀 소식 칸에만 남은 완료·막힘을 지금 알린다(이미 알린 글은 다시 가지 않는다). */
  private tellUnheard(projectId: string): void {
    const { store } = this.port, secretary = store.getSecretary(projectId);
    if (!secretary) return;
    try {
      const said = store.db.query<{ at: string | null }, [string, string]>(`SELECT MAX(at) AS at FROM messages WHERE project_id = ? AND member_id = ? AND ${NOT_AI_NOTICE}`).get(projectId, secretary.id)?.at;
      const since = new Date(Math.max(this.now() - UNHEARD_MS, Date.parse(said ?? "") || 0)).toISOString();
      store.recordUnheard(projectId, since);
      quietAlertedNews(store, secretary);
    } catch (e) { console.warn(`${projectId}: 밀린 소식을 알리지 못했습니다:`, (e as Error).message); }
  }
  /** 0.5.0: 비서가 방금 한도로 멈췄다. 막힌 것을 알았을 때와 같이 밀린 완료·막힘을 알린다. */
  limitedNow(projectId: string): void { if (this.on) this.tellUnheard(projectId); }
  /** 비서의 이 글이, 말하지 못하던 동안 이미 알림으로 나간 소식만 전하는 글인가. */
  repeats(message: Pick<Message, "projectId" | "memberId">): boolean {
    const back = this.voiceBack.get(message.projectId), { store } = this.port;
    if (!this.on || !message.memberId || store.getMember(message.memberId)?.kind !== "secretary") return false;
    const run = store.lastWrittenExecution(message.memberId, store.memberRevisions(message.memberId).sessionGeneration);
    const waking = (run?.deliveryIds ?? []).flatMap(id => store.getDelivery(id) ?? []).filter(d => d.wake);
    if (!waking.length || waking.some(d => d.kind !== "news")) return false;
    const newest = (id: string, at: string): string => store.db.query<{ at: string | null }, [string]>(
      "SELECT MAX(i.created_at) AS at FROM owner_digests d JOIN owner_digest_items i ON i.digest_id = d.id WHERE d.delivery_id = ?").get(id)?.at ?? at;
    const alerted = (id: string): boolean => { const items = newsItems(store, id); return items.some(item => item.alertedAt) && !items.some(toTell); };
    return waking.every(d => !!back && newest(d.id, d.createdAt) <= back || alerted(d.id));
  }
}
