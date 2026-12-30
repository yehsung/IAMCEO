// 비서 AI 자동 전환: 비서가 쓰는 AI 의 사용 한도가 차면 대표가 허락한 다른 AI 로 답하고, 풀리면 원래 AI 로 돌아온다(명세의 상태 표를 그대로 옮긴 것).
// - 기록은 프로젝트마다 한 줄이고 DB 에만 둔다. 어디까지 했는지는 기록과 비서의 지금 AI 를 보면 안다. 서버가 도중에 꺼져도 step 이 그 자리에서 잇는다.
// - 한 프로젝트의 일은 한 번에 하나씩만 한다(kick). 읽거나 여는 동안 대표가 무언가 누르면 기록의 번호(rev)가 달라져, 하던 판정을 버리고 다시 본다.
// - AI 를 바꾸고 말을 잇는 일은 secretary-switch.ts, 한도를 기다리는 일은 api-outage.ts, 판정은 secretary-auto-facts.ts 가 한다.
// - 원래 AI 는 저장된 비서 설정(secretaryMode)이고 여기서 바꾸지 않는다. '계속 쓰기'를 눌렀을 때만 바꾼다.
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { ServerTextRef } from "../shared/server-text.ts";
import type { CliProvider, Decision, Member, Message, PatchMemberReq, Project, ProjectSummary, SecretaryAiSwitch, SecretaryAiSwitchReq, SecretaryAutoSwitch, UsageLimitWindow } from "../shared/types.ts";
import type { ApiRecovery } from "./api-outage.ts";
import { aiNoticeText, answerChoices, ANSWER_PREFIX, NOTICE_EVENT, WAIT_CHOICE, type AiNotice } from "./secretary-ai-text.ts";
import { decide, limitWindow, quotaOf, SPENT, type AiFact, type LimitWindow, type Quota } from "./secretary-auto-facts.ts";
import { SWITCH_ORDER } from "./secretary-auto-setting.ts";
import { AiSwitchBook, type AiSwitchRecord, type Episode } from "./secretary-auto-store.ts";
import { isOwnerChat } from "./secretary-conversation.ts";
import type { AiReadiness } from "./secretary-setup.ts";
import type { SecretarySwitchAsk, SwitchBlock, SwitchResult } from "./secretary-switch.ts";
import { ApiError, type Store } from "./store.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** 풀렸다고 적힌 때에서 이만큼 지나면 확인한다. */
const AFTER_RESET_MS = MINUTE;
/** 풀리는 때를 모르면 이만큼 뒤에 확인한다. */
const UNKNOWN_RESET_MS = HOUR;
/** 돌아갈 수 있는지 읽지 못했을 때 다시 읽는 간격. */
const RECHECK_MS = [5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE] as const;
/** 돌아갔는데 또 막혔거나 원래 AI 를 열지 못했을 때. 되풀이되면 두 배씩 늘린다. */
const RELAPSE_MS = 30 * MINUTE, RELAPSE_MAX_MS = 12 * HOUR;
/** 다른 AI 가 뜨지 않았을 때 다시 열어 보는 간격. */
const REOPEN_MS = [5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE, HOUR] as const;
/** 이만큼 돌아가지 못하면(Claude 의 뒤 작업이 남았다) 더 붙잡지 않는다. */
const STUCK_MS = 2 * MINUTE;
/** 돌아온 지 이 안에 또 막히면 같은 한도로 본다. */
const SAME_LIMIT_MS = HOUR;
/** 돌아온 뒤 원래 AI 가 한 번도 답하지 못했으면 이만큼 지나도 같은 한도로 본다. */
const UNPROVED_MS = 24 * HOUR;
/** 기다리는 동안 대표가 말할 때마다 다시 판정하지는 않는다. */
const OWNER_REJUDGE_MS = 5 * MINUTE;
/** 물음을 글과 알림으로 올리는 간격. */
const ASK_EVERY_MS = 7 * 24 * HOUR;
/** 판정할 때 읽기를 기다리는 끝. 넘으면 모르는 것으로 본다. */
const READ_MS = 25_000;
/** 비서가 막 끝낸 일을 정리하는 중이라 못 바꿨을 때. 되풀이되면 간격을 늘린다. */
const RETRY_MS = 1_000, BUSY_MAX_MS = MINUTE;
/** 방금 읽은 한도는 이만큼 다시 읽지 않는다. */
const READ_AGAIN_MS = MINUTE;
/** 로그인이 풀렸다는 기록을 확인하려 했는데 답을 읽지 못했으면, 이만큼 뒤에 다시 읽는다. */
const CONFIRM_MS = 5 * MINUTE;

type Limit = NonNullable<ReturnType<ApiRecovery["limitOf"]>>;
type Config = Pick<Member, "modelOverride" | "effortOverride">;
export interface AutoSwitchPort {
  readonly store: Store;
  closed(): boolean;
  /** 이 비서를 자동 전환이 맡는가. */
  manages(member: Member): boolean;
  recovery(): ApiRecovery | undefined;
  auto(): SecretaryAutoSwitch;
  /** 스위치를 고쳐 적고 settings 사건을 낸다. */
  setAuto(value: SecretaryAutoSwitch): void;
  /** 설치와 로그인을 묻는 길이 있는가. 없으면 물어볼 다른 AI 도 없다. */
  canRead(): boolean;
  readiness(cli: CliProvider, fresh: boolean): Promise<AiReadiness>;
  /** 마지막으로 읽은 같은 답. 읽은 적이 없으면 undefined. */
  known(cli: CliProvider): AiReadiness | undefined;
  /** 모아 둔 한도 기록. 기다리지 않는다. */
  limits(): UsageLimitWindow[];
  /** 그 AI 의 한도를 새로 읽는다. 새로 읽을 길이 없거나 실패하면 null. */
  readLimits(cli: CliProvider, fresh: boolean): Promise<UsageLimitWindow[] | null>;
  move(memberId: string, ask: SecretarySwitchAsk): Promise<SwitchResult>;
  /** AI 를 바꾸다 만 기록이 있는가(secretary-switch.ts 가 마친다). */
  opening(memberId: string): boolean;
  /** 지금 다른 AI 로 옮기는 중인가. */
  moving(memberId: string): boolean;
  /** 대표가 이 비서의 AI 나 모델을 바꾸는 중인가. */
  changing(memberId: string): boolean;
  /** 그 AI 의 비서 기본 모델과 생각 깊이. */
  borrowedConfig(projectId: string, cli: CliProvider): Config;
  /** 턴이 돌지 않는가. */
  idle(member: Member): boolean;
  /** 세션을 끝내고 재운다. */
  rest(memberId: string): Promise<void>;
  /** 세션을 열지 않고 명부의 AI 만 바꾼다(그 AI 의 앞 대화가 있으면 다음에 이어 연다). 거래 안에서 부른다. */
  seat(member: Member, cli: CliProvider, config: Config): void;
  /** 재우며 붙잡힌 글을 다시 줄에 세운다. 거래 안에서 부른다. */
  unhold(member: Member): void;
  /** 지금 AI 의 모델이 거절돼 글을 보관하는 중인가. */
  refused(member: Member): boolean;
  /** 끊긴 턴의 말을 다시 줄에 세운다. 거래 안에서 부른다. */
  saveCut(member: Member): void;
  /** 끊긴 턴에 아직 답하지 못한 대표의 말이 있는가. */
  owes(member: Member): boolean;
  /** 비서가 못 전하게 된 완료·막힘을 서버가 바로 알린다. */
  tellNews(projectId: string): void;
  /** 비서가 쓸 AI 를 지금 다시 살핀다(setup 카드). */
  lookAgain(projectId: string): void;
  /** 카드에 비서가 멈춘 까닭을 적는다: 터미널의 창을 닫거나, 쓰던 글을 보내거나 지워야 한다. */
  noteStuckScreen(memberId: string, why: SwitchBlock): void;
  pump(memberId: string): void;
}

type ActiveRecord = AiSwitchRecord & { state: SecretaryAiSwitch["state"] };
const active = (rec: AiSwitchRecord | null): rec is ActiveRecord => !!rec && rec.state !== "idle";
const borrowing = (rec: AiSwitchRecord | null): rec is AiSwitchRecord & { to: CliProvider } => !!rec && (rec.state === "switched" || rec.state === "returning") && !!rec.to;
const down = (state: AiReadiness | undefined): boolean => state === "not_installed" || state === "login_needed";
/** 곧 AI 가 바뀌어 비서에게 아무 글도 넣지 않는가. */
const between = (rec: AiSwitchRecord | null): boolean => active(rec) && (rec.state === "returning" && !rec.yield || !!rec.drain || !!rec.moving);
/** 간격을 늘려 간다. n 은 1부터다. */
const nth = (steps: readonly number[], n: number): number => steps[Math.min(Math.max(n, 1), steps.length) - 1]!;
const relapsePause = (n: number): number => Math.min(RELAPSE_MS * 2 ** (Math.max(n, 1) - 1), RELAPSE_MAX_MS);
/** 다시 시도하느라 적어 둔 것을 모두 지운다. */
const FRESH = { busy: undefined, busyAt: undefined, retryAt: undefined, yield: undefined, resting: undefined, blocked: undefined } satisfies Partial<AiSwitchRecord>;
/** 터미널의 창이나 쓰던 글 때문에 못 옮긴다고 한 말은, 옮기고 나면 다시 할 수 있다. */
const BLOCK_NOTICE: Record<SwitchBlock, AiNotice> = { stuck: "covered", draft: "typed" };
const unblockedTold = (rec: AiSwitchRecord): AiSwitchRecord["told"] => rec.told?.filter(notice => notice !== "covered" && notice !== "typed");
/** 원래 AI 만 다시 보고, 다른 AI 로는 옮기지 않는 기다림. */
const stays = (why: AiSwitchRecord["why"]): boolean => why === "declined" || why === "drained" || why === "off";
const changed = (): ApiError => new ApiError(409, ERROR_CODES.secretary_ai_switch_changed.ko, "secretary_ai_switch_changed");
const within = async <T>(work: Promise<T>, fallback: T, ms = READ_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work.catch(() => fallback), new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]); }
  finally { clearTimeout(timer); }
};

export class SecretaryAiAuto {
  readonly book: AiSwitchBook;
  private readonly running = new Map<string, Promise<void>>();
  private readonly more = new Set<string>();
  private readonly timers = new Map<string, { timer: ReturnType<typeof setTimeout>; at: number }>();
  /** 원래 AI 의 한도를 마지막으로 새로 읽은 때. 비서 여럿이 함께 걸려도 한 번만 읽는다. */
  private readonly readAt = new Map<CliProvider, number>();
  /** 원래 AI 로 돌아가며 한도 기다림을 다시 거는 중인 프로젝트. 새로 걸린 것으로 치지 않는다. */
  private readonly arriving = new Set<string>();
  /** 로그인이 풀렸는지 확인하려다 답을 읽지 못한 때. */
  private readonly unsureAt = new Map<CliProvider, number>();
  /** 마지막으로 화면에 알린 모양. */
  private readonly shown = new Map<string, string>();
  constructor(private readonly port: AutoSwitchPort) { this.book = new AiSwitchBook(port.store); }

  private now(): number { return this.port.recovery()?.clock() ?? Date.now(); }
  private iso(at = this.now()): string { return new Date(at).toISOString(); }
  /** 아직 오지 않은 때만. 이미 지난 때를 풀리는 때로 말하지 않는다. */
  private ahead(at: string | null | undefined): string | null { return at && Date.parse(at) > this.now() ? at : null; }

  // ---- 보이기 ----
  /** Project.secretary.aiSwitch. 평소면 undefined. */
  view(projectId: string): SecretaryAiSwitch | undefined {
    const rec = this.book.get(projectId), { store } = this.port;
    if (!active(rec)) return undefined;
    const secretary = store.getSecretary(projectId);
    if (!secretary) return undefined;
    const base = { episode: rec.episode, from: rec.from, window: rec.window, resetsAt: this.ahead(rec.resetsAt), since: rec.since, messageId: rec.messageId };
    if (borrowing(rec)) return { state: rec.state as "switched" | "returning", ...base, to: rec.to, ...(rec.state === "returning" && rec.cause ? { cause: rec.cause } : {}) };
    const recovery = this.port.recovery(), limit = recovery?.limitOf(secretary.id);
    // 한도가 풀려 이어 보는 중이면 이미 기다리지 않는다.
    if (!rec.moving && !recovery?.usageLimited(secretary.id)) return undefined;
    const card = limit?.decisionId ? store.getDecision(limit.decisionId) : null, here = card?.projectId === projectId && card.status === "open" ? { decisionId: card.id } : {};
    const read = limit?.checkSoon ? null : this.ahead(limit?.resetsAt);
    const waiting = { ...base, resetsAt: rec.window === "weekly" ? base.resetsAt ?? read : read ?? base.resetsAt, ...here };
    if (rec.state === "asking" && !rec.moving) return { state: "asking", ...waiting, to: null, choices: rec.choices ?? [] };
    return { state: "waiting", ...waiting, to: null, ...(rec.why && !rec.moving ? { why: rec.why } : {}) };
  }
  /** ProjectSummary.secretaryAiSwitch. */
  summary(projectId: string): ProjectSummary["secretaryAiSwitch"] {
    const rec = this.book.get(projectId);
    return borrowing(rec) ? { from: rec.from, to: rec.to, resetsAt: this.ahead(rec.resetsAt) } : undefined;
  }
  /** 다른 AI 를 빌려 쓰는 중이면 그 둘. 비서의 지금 AI 가 저장된 설정과 다른 까닭이다. */
  borrowed(projectId: string): { from: CliProvider; to: CliProvider } | null {
    const rec = this.book.get(projectId);
    return borrowing(rec) ? { from: rec.from, to: rec.to } : null;
  }
  /** 비서가 원래 AI 를 떠나 있거나 떠나는 중이면 그 원래 AI. 저장된 설정이 그것이면 대표가 새로 고른 것이 아니다. */
  away(projectId: string): CliProvider | null { const rec = this.book.get(projectId); return borrowing(rec) || active(rec) && rec.moving ? rec.from : null; }
  /** 이 프로젝트의 비서가 한도를 기다리는가(묻는 중도). */
  waits(projectId: string): boolean { const rec = this.book.get(projectId); return active(rec) && !borrowing(rec); }
  /** 지금은 비서에게 글을 넣지 않는가: 곧 AI 가 바뀐다. */
  holdsTurn(projectId: string): boolean { return between(this.book.get(projectId)); }
  /** 돌아가면 새 말이 한도가 풀릴 때까지 기다리는가(한도가 풀려서 돌아가는 때는 아니다). 이때는 하던 답을 끊고 새 말과 다시 묶지 않는다. */
  leaving(projectId: string): boolean { const rec = this.book.get(projectId); return borrowing(rec) && (rec.state === "returning" && rec.cause !== "reset" || !!rec.drain); }

  /** 이 비서가 빌린 적이 있는 AI. 대표가 고른 AI 와 가른다(secretary-setup.ts). */
  private lend(rec: AiSwitchRecord, to: CliProvider): CliProvider[] { return [...new Set([...(rec.lent ?? []), to])]; }
  private save(projectId: string, rec: AiSwitchRecord, change: Partial<AiSwitchRecord>): AiSwitchRecord {
    const next = { ...rec, ...change, rev: rec.rev + 1 };
    if (change.state && change.state !== rec.state) next.since = this.iso();
    this.book.put(projectId, next);
    this.show(projectId);
    // 붙잡아 두던 글이 있으면 이제 들어간다.
    if (between(rec) && !between(next)) this.port.store.afterCommit(() => { const member = this.port.store.getSecretary(projectId); if (member && !this.port.closed()) this.port.pump(member.id); });
    return next;
  }
  /** 모양이 바뀌었으면 커밋 뒤 화면에 알린다. */
  private show(projectId: string): void {
    this.port.store.afterCommit(() => {
      const view = JSON.stringify(this.view(projectId) ?? null);
      if ((this.shown.get(projectId) ?? "null") === view) return;
      this.shown.set(projectId, view);
      this.port.store.secretaryAiChanged(projectId);
    });
  }
  private episode(cli: CliProvider, id?: string): Episode {
    const now = this.now(), found = id ? this.book.episode(id) : this.book.episodeFor(cli, now, SAME_LIMIT_MS);
    if (!found) return this.book.newEpisode(cli, now);
    if (found.closedAt) this.book.saveEpisode({ ...found, closedAt: null });
    return { ...found, closedAt: null };
  }
  /** 비서의 이름으로 한 줄. 같은 한도에서 같은 일은 한 번만 알린다. */
  private say(rec: AiSwitchRecord, member: Member, notice: AiNotice, opts: { hush?: boolean; decisionId?: string | null } = {}): Message {
    const event = NOTICE_EVENT[notice], episode = this.episode(rec.from, rec.episode), first = event !== "note" && !episode.alerts.includes(event);
    if (event !== "note" && !episode.alerts.includes(event)) this.book.saveEpisode({ ...episode, alerts: [...episode.alerts, event], ...(event === "ask" ? { askedAt: this.now() } : {}) });
    const alert = opts.hush || !first ? "none" : event === "returned" ? "quiet" : "ring";
    const text: ServerTextRef = aiNoticeText(notice, { from: rec.from, to: rec.to, resetsAt: this.ahead(rec.resetsAt), ...(rec.choices ? { choices: rec.choices } : {}) });
    return this.port.store.createMessage({ projectId: member.projectId, memberId: member.id, who: member.name, kind: "알림", text, secretaryAi: { event, episode: rec.episode, from: rec.from, to: rec.to, alert }, ...(opts.decisionId ? { decisionId: opts.decisionId } : {}) });
  }

  // ---- 차례대로 한 가지씩 ----
  /** 그 프로젝트의 다음 일을 한다. 하는 중이면 끝난 뒤 한 번 더 본다. */
  kick(projectId: string): Promise<void> {
    const now = this.running.get(projectId);
    if (now) { this.more.add(projectId); return now; }
    const work = (async () => {
      await Promise.resolve();
      try { do { this.more.delete(projectId); await this.steps(projectId); } while (this.more.has(projectId) && !this.port.closed()); }
      catch (error) { if (!this.port.closed()) console.warn(`${projectId}: 비서 AI 자동 전환을 이어 하지 못했습니다:`, (error as Error).message); }
      finally { this.running.delete(projectId); this.more.delete(projectId); }
    })();
    this.running.set(projectId, work);
    return work;
  }
  private later(projectId: string, ms: number): void {
    const at = Date.now() + ms, set = this.timers.get(projectId);
    if (set && set.at <= at) return;
    if (set) clearTimeout(set.timer);
    this.timers.set(projectId, { at, timer: setTimeout(() => { this.timers.delete(projectId); if (!this.port.closed()) void this.kick(projectId); }, ms) });
  }
  /** 쉬는 때에만 할 일이다. 턴이 돌면 그 끝(rested)이 다시 부르고, 띄우거나 닫는 잠깐이면 곧 다시 본다. */
  private ready(member: Member): boolean {
    if (this.port.idle(member)) return true;
    if (member.status !== "working") this.later(member.projectId, RETRY_MS);
    return false;
  }
  private async steps(projectId: string): Promise<void> {
    for (let i = 0; i < 8 && !this.port.closed(); i++) {
      const rec = this.book.get(projectId), member = this.port.store.getSecretary(projectId), project = this.port.store.getProject(projectId);
      if (!active(rec) || !member || !project || project.archived || !await this.step(rec, member, project)) return;
    }
  }
  /** 기다리는 사이 다른 일이 기록을 고치지 않았는가. */
  private same(projectId: string, rec: AiSwitchRecord): boolean { return !this.port.closed() && this.book.get(projectId)?.rev === rec.rev; }

  /** 로그인이 풀렸거나 설치되지 않은 것이 확실한가. 기록이 그렇다고 할 때만 새로 읽어 확인한다. 읽지 못하면 한동안 다시 읽지 않는다: 틱마다 계정을 읽게 된다. */
  private async gone(cli: CliProvider): Promise<boolean> {
    if (!down(this.port.known(cli)) || this.now() - (this.unsureAt.get(cli) ?? -Infinity) < CONFIRM_MS) return false;
    const state = await within(this.port.readiness(cli, true), "unknown");
    if (state === "unknown") this.unsureAt.set(cli, this.now()); else this.unsureAt.delete(cli);
    return down(state);
  }
  /** 적힌 때가 이미 지난 한도인가. 시각만 적힌 글이면 내일로 읽혀 있다(checkSoon). */
  private stale(limit: Limit): boolean { return !!limit.checkSoon || !!limit.resetsAt && Date.parse(limit.resetsAt) <= this.now(); }
  /** 어느 창이 찼고 언제 풀리는가. 지난 때는 모르는 것으로 친다. */
  private windowOf(limit: Limit, own: Quota): { window: LimitWindow; resetsAt: string | null } {
    const at = limitWindow({ raw: limit.raw, resetsAt: this.stale(limit) ? null : limit.resetsAt }, own, this.now());
    return { ...at, resetsAt: this.ahead(at.resetsAt) };
  }

  /** 한 걸음. 이어서 볼 것이 있으면 true. */
  private async step(rec: AiSwitchRecord, member: Member, project: Project): Promise<boolean> {
    const { projectId } = member;
    // 옮기거나 돌아가다 만 기록이 있으면 비서의 AI 가 아직 제자리가 아니다. 그것을 마치는 쪽(secretary-switch.ts settle)이 부른다.
    if (this.port.opening(member.id)) return false;
    if (rec.moving) {
      // 바꾸기를 시작하기 전에 서버가 꺼졌다.
      this.save(projectId, rec, { moving: undefined, judge: true });
      return true;
    }
    if (!borrowing(rec)) {
      if (member.cli !== rec.from) { this.end(projectId, rec); return false; }
      const recovery = this.port.recovery();
      if (!recovery?.usageLimited(member.id)) {
        // 옮기는 도중 서버가 꺼져 기다림만 풀렸다. 기다리던 글이 들어가 보면 풀렸는지 안다.
        if (recovery && !recovery.limitOf(member.id)) this.end(projectId, rec);
        return false;
      }
      if (await this.gone(rec.from)) return this.same(projectId, rec) ? this.signedOut(rec, member) : true;
      const limit = recovery.limitOf(member.id);
      if (member.status === "asleep" && (limit?.checkSoon ? this.now() >= Date.parse(rec.limitedAt) + AFTER_RESET_MS : this.resetPassed(rec, limit?.resetsAt ?? null))) { this.wake(member); return false; }
      if (!project.runnerEnabled) return false;
      if (!rec.judge) {
        if (!rec.judgeAt || this.now() < rec.judgeAt) return false;
        this.save(projectId, rec, { judge: true, judgeAt: undefined });
        return true;
      }
      const wait = (rec.retryAt ?? 0) - this.now();
      if (wait > 0) { this.later(projectId, wait); return false; }
      return this.judge(rec, member);
    }
    if (member.cli !== rec.to) { this.end(projectId, rec); return false; }
    if (rec.state !== "returning" && !rec.drain) {
      // 빌린 AI 도 정말 막혔을 때만 거둔다. 남은 양의 기록만 보고 미리 거두거나 소식을 거르지 않는다: 빌린 동안에도 비서는 평소와 똑같이 일한다.
      if (this.port.recovery()?.usageLimited(member.id)) {
        const own = this.port.recovery()?.limitOf(member.id);
        // 남은 양의 기록이 틀릴 수 있다. 직접 막혀 본 AI 는 풀릴 때까지 다시 빌리지 않는다: 두 AI 가 모두 막혔는데 기록만 넉넉하면 끝없이 오간다.
        this.save(projectId, rec, { drain: "drained", ...(own ? { spent: { cli: rec.to, until: Date.parse((own.checkSoon ? null : this.ahead(own.resetsAt)) ?? this.iso(this.now() + Math.max(UNKNOWN_RESET_MS, relapsePause(rec.relapses ?? 1)))) } } : {}) });
        return true;
      }
      // 모델이 거절돼 답하지 못한다. 로그인은 되어 있으므로 간격을 늘려 가며 나중에 다시 열어 본다.
      if (this.port.refused(member)) { const fails = (rec.fails ?? 0) + 1; this.save(projectId, rec, { drain: "unavailable", fails, failed: [rec.to], failedUntil: this.now() + relapsePause(fails) }); return true; }
    }
    if (rec.state === "returning" || rec.drain) {
      const wait = (rec.retryAt ?? 0) - this.now();
      if (wait > 0) { this.later(projectId, wait); return false; }
      return this.ready(member) ? this.goBack(rec, member, project) : false;
    }
    return this.now() >= this.checkAt(rec) ? this.checkReset(rec, member) : false;
  }

  private resetPassed(rec: AiSwitchRecord, resetsAt: string | null): boolean {
    const at = resetsAt ? Date.parse(resetsAt) + AFTER_RESET_MS : Date.parse(rec.limitedAt) + UNKNOWN_RESET_MS;
    return this.now() >= at;
  }
  private checkAt(rec: AiSwitchRecord): number {
    return rec.checkAt ?? (rec.resetsAt ? Date.parse(rec.resetsAt) + AFTER_RESET_MS : Date.parse(rec.limitedAt) + UNKNOWN_RESET_MS);
  }

  // ---- 한도가 찼다 ----
  /** 이 비서의 한도를 카드로 알리지 않고 먼저 판정하는가(ApiRecoveryOptions.quiet). */
  quiet(member: Member): boolean {
    if (member.kind !== "secretary" || !this.port.manages(member) || !this.book.ready()) return false;
    const rec = this.book.get(member.projectId);
    if (active(rec) || this.relapse(rec, member)) return true;
    const { on } = this.port.auto();
    return on === true || on === null && this.port.canRead() && SWITCH_ORDER.some(cli => cli !== member.cli && !down(this.port.known(cli)));
  }
  /** 방금 돌아왔는데 또 막혔는가. 까닭을 준다. */
  private relapse(rec: AiSwitchRecord | null, member: Member): AiSwitchRecord["cause"] | null {
    if (rec?.state !== "idle" || !rec.back || rec.from !== member.cli) return null;
    const { at, cause, proved } = rec.back;
    return this.now() - at <= (cause === "reset" && !proved ? UNPROVED_MS : SAME_LIMIT_MS) ? cause : null;
  }
  /** 이 비서가 새로 한도에 걸렸다(커밋 뒤). */
  held(member: Member): void {
    const { store } = this.port, { projectId } = member;
    if (!this.port.manages(member) || !this.book.ready()) return this.port.tellNews(projectId);
    const recovery = this.port.recovery(), limit = recovery?.limitOf(member.id), rec = this.book.get(projectId);
    if (this.arriving.delete(projectId)) return this.port.tellNews(projectId);
    if (!limit) return;
    if (active(rec)) {
      // 이어 봤는데 또 걸렸다. 처음부터 다시 본다. 이 한도만 기다리기로 했으면 그대로 기다린다.
      const doubt = { n: (rec.doubt?.n ?? 0) + 1, at: this.now() };
      if (!borrowing(rec) && !rec.moving) store.transaction(() => this.save(projectId, rec, { raw: limit.raw, limitedAt: this.iso(), doubt, ...(stays(rec.why) ? {} : { judge: true }) }));
      void this.kick(projectId);
      return;
    }
    const again = this.relapse(rec, member), { on } = this.port.auto(), config = { modelOverride: member.modelOverride, effortOverride: member.effortOverride };
    const next = store.transaction(() => {
      const episode = this.episode(member.cli, again ? rec!.episode : undefined), own = quotaOf(this.port.limits(), member.cli, member.modelOverride, this.now());
      const base: AiSwitchRecord = { rev: (rec?.rev ?? 0) + 1, episode: episode.id, from: member.cli, to: null, state: "waiting", since: this.iso(), messageId: null, ...this.windowOf(limit, own), raw: limit.raw, limitedAt: this.iso(), origin: config,
        ...(rec?.press ? { press: rec.press } : {}), ...(rec?.lent ? { lent: rec.lent } : {}), ...(rec?.episode === episode.id && rec.told ? { told: rec.told } : {}) };
      const start: AiSwitchRecord = again === "reset" ? { ...base, judge: true, again: rec!.to ?? undefined, messageId: rec!.messageId, relapses: rec!.back!.proved ? 1 : (rec!.relapses ?? 0) + 1, spent: rec!.spent, doubt: { n: 1, at: this.now() } }
        : again ? { ...base, why: again === "owner" ? "declined" : "off" }
        : limit.decisionId ? { ...base, why: on === false ? "off" : "no_other" } : { ...base, judge: true };
      this.book.put(projectId, start);
      this.show(projectId);
      return start;
    });
    if (next.judge) void this.kick(projectId); else this.port.tellNews(projectId);
  }
  /** 한도의 기다림에서 빠졌다. 옮기느라 빠진 것이 아니면 풀린 것이다. */
  freed(memberId: string): void {
    const member = this.port.store.getMember(memberId), rec = member?.kind === "secretary" ? this.book.get(member.projectId) : null;
    if (!member || !active(rec) || borrowing(rec) || rec.moving || this.port.moving(memberId)) return;
    if (this.port.recovery()?.limitOf(memberId)) return;
    // 대표가 모델을 바꿔 다시 해 보는 것이면 아직 풀린 것이 아니다. 또 막히면 이 한도만 기다리기로 한 것도 그대로다.
    const picking = this.port.changing(memberId), kept = picking && stays(rec.why) ? { at: this.now(), cause: rec.why === "off" ? "off" as const : "owner" as const } : undefined;
    this.end(member.projectId, rec, member.cli === rec.from && !picking, kept);
  }
  /** 평소로. opened: 원래 AI 의 한도가 풀린 것을 확인했다. */
  private end(projectId: string, rec: AiSwitchRecord, opened = false, back?: AiSwitchRecord["back"]): void {
    this.port.store.transaction(() => {
      if (opened) this.book.closeEpisode(rec.episode, this.now());
      this.save(projectId, rec, { state: "idle", why: undefined, cause: undefined, choices: undefined, judge: undefined, moving: undefined, drain: undefined, hush: undefined, again: undefined, checkAt: undefined, tries: undefined, ...FRESH, told: unblockedTold(rec), judgeAt: undefined, doubt: undefined, failed: undefined, fails: undefined, failedUntil: undefined, back });
    });
  }

  /** 원래 AI 의 지금 한도. fresh 면 방금 읽은 값이다. */
  private async original(rec: AiSwitchRecord): Promise<{ quota: Quota; fresh: boolean }> {
    const now = this.now(), fresh = now - (this.readAt.get(rec.from) ?? -Infinity) >= READ_AGAIN_MS;
    if (fresh) this.readAt.set(rec.from, now);
    const read = await within(this.port.readLimits(rec.from, fresh), null);
    return { quota: quotaOf(read ?? this.port.limits(), rec.from, rec.origin.modelOverride, this.now()), fresh: !!read?.length };
  }
  private async factOf(projectId: string, cli: CliProvider): Promise<AiFact> {
    const model = this.port.borrowedConfig(projectId, cli).modelOverride, stored = () => quotaOf(this.port.limits(), cli, model, this.now());
    const [ready, read] = await Promise.all([within(this.port.readiness(cli, false), "unknown"), stored().left === null ? within(this.port.readLimits(cli, false), null) : null]);
    const { left, opensAt } = read ? quotaOf(read, cli, model, this.now()) : stored();
    return { cli, ready, left, opensAt };
  }

  /** 어디로 갈지 정한다(명세 5절 가). */
  private async judge(rec: AiSwitchRecord, member: Member): Promise<boolean> {
    const { projectId } = member, recovery = this.port.recovery()!, retry = !!rec.judgedAt && !(rec.failed?.length && this.now() - rec.judgedAt < MINUTE);
    const [{ quota, fresh }, read] = await Promise.all([this.original(rec), stays(rec.why) ? [] : Promise.all(SWITCH_ORDER.filter(cli => cli !== rec.from).map(cli => this.factOf(projectId, cli)))]);
    if (!this.same(projectId, rec)) return true;
    const limit = recovery.limitOf(member.id);
    if (!limit || !recovery.usageLimited(member.id)) return false;
    // 처음 판정이 아닌데 남아 있다: 그사이 풀렸거나 요금제를 올렸다. 방금 이어 봤는데 또 막혔으면 이 읽기를 믿지 않는다: 믿으면 막힌 AI 를 쉼 없이 부른다.
    const believed = !rec.doubt || this.now() - rec.doubt.at >= nth(RECHECK_MS, rec.doubt.n);
    if (retry && believed && fresh && !quota.full && quota.left !== null && quota.left > 0 && !(quota.weekly && quota.weekly.left < SPENT)) {
      this.save(projectId, rec, { judge: undefined, judgedAt: this.now() });
      if (member.status === "asleep") this.wake(member); else recovery.retryNow(member.id);
      return false;
    }
    const at = this.windowOf(limit, quota), failed = this.now() < (rec.failedUntil ?? 0) ? rec.failed ?? [] : [];
    const current = Object.assign(rec, this.save(projectId, rec, { ...at, judge: undefined, judgeAt: undefined, judgedAt: this.now(), failed: failed.length ? failed : undefined }));
    if (stays(rec.why)) return false;
    // 방금 뜨지 않은 AI 는 한동안 고르지 않는다.
    const others = read.map((f): AiFact => failed.includes(f.cli) ? { ...f, ready: "login_needed" } : rec.spent?.cli === f.cli && this.now() < rec.spent.until ? { ...f, left: 0, opensAt: rec.spent.until } : f);
    // 적힌 때가 지났고 그 뒤로 이어 본 적이 없다: 곧 한 번 이어 본다(api-outage.ts autoDue). 이어 봤는데도 막혔으면 때를 모르는 한도다.
    const tried = !!rec.again || !!rec.doubt && (!limit.resetsAt || limit.checkSoon || Date.parse(limit.resetsAt) <= rec.doubt.at), passed = !tried && !at.resetsAt && this.stale(limit);
    const auto = this.port.auto(), again = rec.again && auto.on && auto.ais.includes(rec.again) && others.some(f => f.cli === rec.again && !down(f.ready) && (f.left === null || f.left > 0)) ? rec.again : null;
    const verdict = again ? { go: again } : decide({ auto, others, ...at, now: this.now(), passed });
    // 주간이 거의 없으면 5시간이 풀려도 이어 보지 않는다. 갈 곳이 없는 비서는 남은 만큼이라도 쓴다.
    if (at.window === "weekly" && !("wait" in verdict && (verdict.wait === "off" || verdict.wait === "no_other"))) recovery.noteUsageReset(member.id, at.resetsAt);
    if ("go" in verdict) { await this.borrow(current, member, verdict.go); return true; }
    if ("ask" in verdict) this.ask(current, member, verdict.ask);
    else {
      const { wait: why, to } = verdict, real = read.find(f => f.cli === to);
      this.wait(current, member, why, { to, renew: !!rec.again, unopened: !!to && failed.includes(to) && !down(real?.ready), judgeAt: this.lookAgainAt(why, others, failed, current.failedUntil) });
    }
    return false;
  }
  /** 대표가 더 말하지 않아도 다시 판정할 때: 빌릴 AI 의 한도가 풀리는 때(모르면 한 시간 뒤), 뜨지 않은 AI 를 다시 열어 볼 때. */
  private lookAgainAt(why: AiSwitchRecord["why"], others: readonly AiFact[], failed: readonly CliProvider[], failedUntil: number | undefined): number | undefined {
    const { ais } = this.port.auto(), now = this.now(), at: number[] = failed.length && failedUntil ? [failedUntil] : [];
    if (why === "all_limited") at.push(...others.filter(f => ais.includes(f.cli) && !failed.includes(f.cli) && !down(f.ready)).map(f => (f.opensAt ?? now + UNKNOWN_RESET_MS) + AFTER_RESET_MS));
    return at.length && (why === "all_limited" || why === "unavailable") ? Math.max(Math.min(...at), now + MINUTE) : undefined;
  }
  private owed(member: Member): boolean { return this.port.store.listPending(member.id).some(d => d.wake && isOwnerChat(d)) || this.port.owes(member); }

  /** 다른 AI 로 옮긴다. 열린 뒤의 일은 landed 가 새 세션에 글이 들어가기 전에 한다. */
  private async borrow(rec: AiSwitchRecord, member: Member, to: CliProvider): Promise<void> {
    const { projectId } = member;
    this.save(projectId, rec, { to, moving: { to }, lent: this.lend(rec, to), choices: undefined, why: undefined, origin: { modelOverride: member.modelOverride, effortOverride: member.effortOverride } });
    const result = await this.port.move(member.id, { cli: to, ...this.port.borrowedConfig(projectId, to), reason: "quota", until: rec.resetsAt, limit: rec.raw }).catch((error: unknown): SwitchResult => { console.warn(`${member.name}: 비서 AI 를 빌리지 못했습니다:`, (error as Error).message); return "reverted"; });
    const now = this.book.get(projectId), secretary = this.port.store.getMember(member.id);
    if (!now?.moving || !secretary || this.port.closed() || result === "switched") return;
    if (result === "busy") {
      // 열리는지 아직 모르면 기록을 두고 기다린다. 그 밖에는 잠시 뒤 처음부터 다시 판정한다.
      if (this.port.opening(member.id)) return;
      const busy = (now.busy ?? 0) + 1, pause = Math.min(RETRY_MS * 2 ** (busy - 1), BUSY_MAX_MS);
      this.save(projectId, now, { moving: undefined, to: null, judge: true, busy, retryAt: this.now() + pause });
      return;
    }
    if (result === "stuck" || result === "draft") { this.wait({ ...now, moving: undefined, to: null }, secretary, undefined, { blocked: result }); this.port.noteStuckScreen(member.id, result); return; }
    // 허락한 AI 가 또 있으면 그 AI 로, 없으면 간격을 늘려 가며 이 AI 를 다시 연다.
    const fails = (now.fails ?? 0) + 1;
    this.save(projectId, now, { moving: undefined, to: null, judge: true, retryAt: undefined, busy: undefined, fails, failed: [...new Set([...(now.failed ?? []), to])], failedUntil: this.now() + nth(REOPEN_MS, fails) });
  }
  /** 비서의 AI 가 바뀌어 새 세션이 떴다. secretary-switch.ts 가 그 거래 안에서, 기다리던 글이 들어가기 전에 부른다. 이 전환의 글과 상태를 맡았으면 true. */
  landed(member: Member, ask: SecretarySwitchAsk): boolean {
    const rec = this.book.get(member.projectId), { projectId } = member;
    if (!active(rec) || ask.reason === "owner") return false;
    if (ask.reason === "return") { if (!borrowing(rec) || member.cli !== rec.from) return false; this.arrive(rec, member); return true; }
    if (!rec.moving || member.cli !== rec.moving.to) return false;
    const auto = this.port.auto(), to = member.cli, base = { to, moving: undefined, why: undefined, drain: undefined, tries: undefined, picked: undefined, judgeAt: undefined, doubt: undefined, ...FRESH, told: unblockedTold(rec) };
    if (auto.on !== true || !auto.ais.includes(to)) this.save(projectId, rec, { ...base, state: "returning", cause: "off", hush: true, silent: true });
    else {
      // 돌아갔다가 또 막혔으면 다음에 돌아가 볼 때를 늦춘다. 대화의 마지막 전환 글이 늘 지금 답하는 AI 와 맞게, 다시 옮긴 것도 말한다(알림은 한 한도에 한 번이다).
      const checkAt = rec.again ? Math.max(this.now() + relapsePause(rec.relapses ?? 1), rec.resetsAt ? Date.parse(rec.resetsAt) + AFTER_RESET_MS : 0) : undefined;
      // 앞서 누른 '돌아가기'나 '계속 쓰기'는 이 전환에 누른 것이 아니다. 남겨 두면 새로 누른 것을 두 번 누른 것으로 본다.
      const press = rec.press && (rec.press.action === "return" || rec.press.action === "keep") ? undefined : rec.press;
      const next = this.save(projectId, rec, { ...base, state: "switched", hush: undefined, again: undefined, checkAt, press });
      this.save(projectId, next, { messageId: this.say(next, member, rec.again === to ? "relapsed" : "switched", { hush: !!rec.hush }).id });
    }
    this.port.store.afterCommit(() => void this.kick(projectId));
    return true;
  }

  /** 대표에게 어느 AI 로 답할지 묻는다. 카드와 글을 한 거래에서 쓴다. */
  private ask(rec: AiSwitchRecord, member: Member, choices: CliProvider[]): void {
    const { store } = this.port, { projectId } = member;
    store.transaction(() => {
      const next = this.save(projectId, rec, { state: "asking", choices, to: null, why: undefined, press: undefined, judgeAt: undefined });
      const card = this.port.recovery()!.promote(member.id);
      this.askNote(next, member, card);
    });
    this.port.tellNews(projectId);
  }
  private askNote(rec: AiSwitchRecord, member: Member, card: string | null): void {
    if (rec.told?.includes("ask")) return;
    const asked = this.episode(rec.from, rec.episode).alerts.includes("ask");
    if (asked ? !this.owed(member) : this.now() - this.book.lastAskedAt() < ASK_EVERY_MS) return;
    const here = card && this.port.store.getDecision(card)?.projectId === member.projectId ? card : null;
    const note = this.say(rec, member, "ask", { decisionId: here });
    this.save(member.projectId, rec, { messageId: note.id, told: [...(rec.told ?? []), "ask"] });
  }

  /**
   * 원래 AI 가 풀리기를 기다린다. 대표가 할 일이 있을 때만 카드를 둔다. quiet: 대표가 방금 스스로 고른 것이라 카드도 알림도 내지 않는다.
   * why 가 없으면 터미널의 창이나 쓰던 글 때문에 옮기지 못한 것이다(blocked). renew: 그사이 다른 AI 로 답했다고 말했으므로 같은 글이라도 다시 쓴다. unopened: 로그인은 됐는데 뜨지 않았다.
   */
  private wait(rec: AiSwitchRecord, member: Member, why: AiSwitchRecord["why"], opts: { to?: CliProvider; quiet?: boolean; renew?: boolean; unopened?: boolean; judgeAt?: number; blocked?: SwitchBlock } = {}): void {
    const { store } = this.port, { projectId } = member, recovery = this.port.recovery()!;
    const notice: AiNotice | null = opts.blocked ? BLOCK_NOTICE[opts.blocked] : why === "unavailable" && opts.unopened ? "unopened" : why === "all_limited" || why === "unavailable" || why === "drained" ? why : why === "soon" && this.owed(member) && this.ahead(rec.resetsAt) ? "soon" : null;
    const carded = !opts.quiet && (!why || why === "no_other" || why === "off" || !!notice && notice !== "soon");
    store.transaction(() => {
      let next = this.save(projectId, rec, { state: "waiting", why, choices: undefined, judge: undefined, moving: undefined, drain: undefined, hush: undefined, cause: undefined, to: null, judgedAt: this.now(), judgeAt: opts.judgeAt, ...FRESH, blocked: opts.blocked, ...(why ? {} : { checkAt: this.now() + OWNER_REJUDGE_MS }) });
      const card = carded ? recovery.promote(member.id) : (recovery.demote(member.id), null);
      if (!notice || next.told?.includes(notice) && !opts.renew) return;
      const here = card && store.getDecision(card)?.projectId === projectId ? card : null;
      const note = this.say({ ...next, to: opts.to ?? rec.to }, member, notice, { decisionId: here });
      next = this.save(projectId, next, { messageId: note.id, told: [...new Set([...(next.told ?? []), notice])] });
    });
    this.port.tellNews(projectId);
  }

  // ---- 돌아간다 ----
  /** 빌린 동안 원래 AI 가 풀렸는지 본다. */
  private async checkReset(rec: AiSwitchRecord, member: Member): Promise<boolean> {
    const { projectId } = member, { quota, fresh } = await this.original(rec);
    if (!this.same(projectId, rec)) return true;
    const week = quota.weekly && quota.weekly.left < SPENT ? { window: "weekly" as LimitWindow, resetsAt: quota.weekly.resetsAt } : null, still = week ?? quota.full;
    if (still) {
      const longer = still.window === "weekly" && rec.window !== "weekly", ahead = !!still.resetsAt && Date.parse(still.resetsAt) > this.now();
      this.port.store.transaction(() => {
        const next = this.save(projectId, rec, { ...(longer ? { window: "weekly" } : {}), resetsAt: still.resetsAt, checkAt: ahead ? undefined : this.now() + RELAPSE_MS, tries: undefined });
        if (longer) this.save(projectId, next, { messageId: this.say(next, member, "extended").id });
      });
      return false;
    }
    if (!fresh && !this.trusted(rec, quota)) {
      const tries = rec.tries ?? 0;
      this.save(projectId, rec, { tries: tries + 1, checkAt: this.now() + RECHECK_MS[Math.min(tries, RECHECK_MS.length - 1)]! });
      return false;
    }
    this.save(projectId, rec, { state: "returning", cause: "reset", checkAt: undefined, tries: undefined, ...FRESH });
    return true;
  }
  /** 새로 읽지 못했어도 풀렸다고 볼 수 있는가. Claude 와 Codex 는 써 봐야 알 수 있어 적힌 때를 믿는다. Antigravity 는 그 뒤에 본 값이 있어야 한다. */
  private trusted(rec: AiSwitchRecord, quota: Quota): boolean {
    return rec.from !== "gemini" || !!quota.seenAt && quota.seenAt > (rec.resetsAt ? Date.parse(rec.resetsAt) : Date.parse(rec.limitedAt)) && (quota.left ?? 0) > 0;
  }

  /** 원래 AI 로 돌아간다. 쉬는 때에만 부른다. */
  private async goBack(rec: AiSwitchRecord & { to: CliProvider }, member: Member, project: Project): Promise<boolean> {
    const { projectId } = member, reset = rec.state === "returning" && rec.cause === "reset";
    const [{ quota, fresh }, ready] = await Promise.all([reset ? { quota: null, fresh: false } : this.original(rec), within(this.port.readiness(rec.from, false), "unknown").then(state => down(state) ? within(this.port.readiness(rec.from, true), state) : state)]);
    if (!this.same(projectId, rec)) return true;
    const current = this.port.store.getMember(member.id);
    if (!current || current.cli !== rec.to) return true;
    if (!this.port.idle(current)) return false;
    // 돌아갈 AI 에 로그인되어 있지 않으면 계속 빌린다. 대표가 돌아가라고 했으면 돌아가고, 무엇을 할지는 setup 카드가 말한다.
    if (reset && down(ready)) { this.save(projectId, rec, { state: "switched", cause: undefined, checkAt: this.now() + RELAPSE_MS, ...FRESH }); return false; }
    // 돌아갔다가 막힌 적이 있으면 남았다는 읽기만으로 풀렸다고 하지 않는다.
    const believed = !rec.relapses || this.now() >= Date.parse(rec.limitedAt) + relapsePause(rec.relapses);
    const open = reset || !!quota && believed && !quota.full && !(quota.weekly && quota.weekly.left < SPENT) && (fresh || this.resetPassed(rec, rec.resetsAt));
    const next = this.save(projectId, rec, { open, signedOut: down(ready) || undefined });
    if (current.status !== "asleep" && project.runnerEnabled && !down(ready) && rec.drain !== "unavailable") {
      const result = await this.port.move(member.id, { cli: rec.from, ...rec.origin, reason: "return" }).catch((): SwitchResult => "reverted");
      if (result === "switched" || this.port.closed()) return false;
      // 열리는지 아직 모르면 secretary-switch.ts 가 마친다.
      if (this.port.opening(member.id)) return false;
      if (!this.same(projectId, next)) return true;
      if (result === "busy" || result === "stuck" || result === "draft") {
        const busy = (next.busy ?? 0) + 1, busyAt = next.busyAt ?? this.now(), stuck = this.now() - busyAt >= STUCK_MS;
        // 오래 못 돌아간다. 한도가 풀려 돌아가는 길이면 기다리는 말은 빌린 AI 가 먼저 답한다. 대표가 돌아가라고 했거나 빌린 AI 를 더 못 쓰면 그 AI 에 더 넣을 수 없으니, 남은 뒤 작업을 끝내고 돌려놓는다.
        if (stuck && !reset && result === "busy") return this.seatBack(projectId, member.id);
        const pause = result === "busy" ? Math.min(RETRY_MS * 2 ** (busy - 1), BUSY_MAX_MS) : MINUTE;
        const blocked = result === "busy" ? undefined : result, kept = this.save(projectId, next, { busy, busyAt, blocked, retryAt: this.now() + pause, yield: reset && stuck || undefined });
        // 창이 입력칸을 가렸거나 쓰던 글이 남았다. 기다려도 풀리지 않으므로 대표가 할 일을 한 번 말한다.
        if (blocked && !kept.told?.includes(BLOCK_NOTICE[blocked])) this.port.store.transaction(() => { this.say(kept, current, BLOCK_NOTICE[blocked]); this.save(projectId, kept, { told: [...(kept.told ?? []), BLOCK_NOTICE[blocked]] }); });
        this.later(projectId, pause);
        return false;
      }
      if (reset) { this.save(projectId, next, { state: "switched", cause: undefined, checkAt: this.now() + RELAPSE_MS, ...FRESH }); this.port.pump(member.id); return false; }
    }
    return this.seatBack(projectId, member.id);
  }
  /** 세션을 열지 않고 원래 AI 로 돌려놓는다. */
  private async seatBack(projectId: string, memberId: string): Promise<boolean> {
    const { store } = this.port;
    if (store.requireMember(memberId).status !== "asleep") {
      // 끝냈다는 답을 놓치면 나중에 복구가 재우며 글을 붙잡는다. 이 전환이 재운 것임을 먼저 적어 두어야 그 글을 다시 줄에 세운다.
      const before = this.book.get(projectId);
      if (active(before) && !before.resting) this.save(projectId, before, { resting: true });
      try { await this.port.rest(memberId); }
      catch (error) { console.warn(`${memberId}: 빌린 AI 의 세션을 끝내지 못했습니다:`, (error as Error).message); this.later(projectId, MINUTE); return false; }
    }
    const rec = this.book.get(projectId), member = store.getMember(memberId);
    if (!borrowing(rec) || !member || member.cli !== rec.to || this.port.closed()) return true;
    store.transaction(() => { if (rec.resting) this.port.unhold(member); this.port.saveCut(member); this.port.seat(member, rec.from, rec.origin); this.arrive(rec, store.requireMember(memberId)); });
    this.port.pump(memberId);
    return false;
  }
  /** 비서가 원래 AI 에 돌아와 있다. 거래 안이고, 아직 아무 글도 들어가지 않았다. */
  private arrive(rec: AiSwitchRecord, member: Member): void {
    const { projectId } = member, { store } = this.port, cause = rec.cause ?? "reset";
    const settled = { checkAt: undefined, tries: undefined, picked: undefined, open: undefined, signedOut: undefined, silent: undefined, ...FRESH, told: unblockedTold(rec) };
    if (rec.signedOut) { this.end(projectId, { ...rec, ...settled }); store.afterCommit(() => this.port.lookAgain(projectId)); return; }
    if (rec.open) {
      if (!rec.silent) this.say(rec, member, "returned", { hush: cause !== "reset" && !rec.drain });
      this.end(projectId, { ...rec, ...settled }, true, { at: this.now(), cause: rec.drain ? "reset" : cause });
      return;
    }
    // 아직 풀리지 않았다: 원래 AI 로 기다린다. 기다리던 글이 새 세션에 들어가기 전에 붙잡는다.
    const why = rec.drain ?? (cause === "owner" ? "declined" : "off"), next = this.save(projectId, rec, { ...settled, state: "waiting", why, cause: undefined, drain: undefined, hush: undefined, judge: undefined, judgedAt: this.now() });
    this.arriving.add(projectId);
    this.port.recovery()!.usageFailure(member, rec.raw, null, undefined, { resetsAt: this.ahead(rec.resetsAt), known: true });
    // 자는 비서는 자는 채로 기다린다.
    if (member.status === "asleep") store.patchMember(member.id, { status: "asleep", blockedReason: null, lastError: null, statusObservation: null });
    if (rec.drain) this.wait(next, store.requireMember(member.id), rec.drain, { to: rec.to!, renew: true, unopened: !!rec.failed?.length, judgeAt: rec.drain === "unavailable" ? rec.failedUntil : undefined });
    else { if (!rec.silent) this.save(projectId, next, { messageId: this.say({ ...next, to: rec.to }, member, "went_back").id }); }
  }
  /** 자는 비서가 기다리던 한도가 풀렸다. 기다리던 글이 있으면 그 글이 깨운다. */
  private wake(member: Member): void {
    this.port.store.transaction(() => { this.port.saveCut(member); this.port.recovery()!.releaseMember(member.id); });
    this.port.pump(member.id);
  }
  /** 기다리는 사이 원래 AI 의 로그인이 풀렸다. 한도보다 로그인이 먼저다: 물음을 거두고 setup 카드로 넘긴다. */
  private async signedOut(rec: AiSwitchRecord, member: Member): Promise<boolean> {
    const { projectId } = member;
    if (member.status !== "asleep") {
      if (!this.port.idle(member)) return false;
      if (!rec.resting) rec = this.save(projectId, rec, { resting: true });
      try { await this.port.rest(member.id); } catch { return false; }
      if (!this.same(projectId, rec)) return true;
    }
    if (rec.resting) this.port.store.transaction(() => this.port.unhold(this.port.store.requireMember(member.id)));
    this.end(projectId, rec);
    this.wake(this.port.store.requireMember(member.id));
    this.port.lookAgain(projectId);
    return false;
  }

  // ---- 대표가 누른다 ----
  /** POST /api/projects/:id/secretary/ai-switch. */
  press(projectId: string, req: SecretaryAiSwitchReq): void {
    const { store } = this.port, rec = this.book.get(projectId), member = store.getSecretary(projectId);
    if (!rec || !member || rec.episode !== req.episode) throw changed();
    if (rec.press && rec.press.episode === req.episode && rec.press.action === req.action && rec.press.cli === req.cli) return;
    const press = { episode: req.episode, action: req.action, ...(req.cli ? { cli: req.cli } : {}) };
    if (req.action === "return" || req.action === "keep") {
      if (!borrowing(rec)) throw changed();
      if (req.action === "return") this.returnNow(projectId, press);
      else if (this.port.moving(member.id) || this.port.opening(member.id)) throw changed();
      else this.keep(projectId, rec, member, press);
      return;
    }
    if (rec.state !== "asking" || rec.moving || !this.port.recovery()?.usageLimited(member.id)) throw changed();
    if (req.action === "use") {
      if (!req.cli || !rec.choices?.includes(req.cli)) throw changed();
      const to = req.cli, { ais } = this.port.auto();
      store.transaction(() => {
        this.port.setAuto({ on: true, ais: SWITCH_ORDER.filter(cli => ais.includes(cli) || cli === to) });
        for (const [id, one] of this.asking()) if (one.choices?.includes(to)) this.answered(id, one, { press, to });
      });
      return;
    }
    const chosen = this.port.auto().on !== null;
    store.transaction(() => {
      if (!chosen) this.port.setAuto({ on: false, ais: [] });
      for (const [id, one] of chosen ? [[projectId, rec] as const] : this.asking()) {
        const secretary = store.getSecretary(id);
        if (!secretary) continue;
        this.wait({ ...one, press }, secretary, chosen ? "declined" : "off", { quiet: true });
        const next = this.book.get(id)!;
        if (id === projectId) this.save(id, next, { messageId: this.say(next, secretary, "waited").id });
      }
    });
  }
  private asking(): [string, AiSwitchRecord][] { return this.book.all().filter(([, rec]) => rec.state === "asking" && !rec.moving); }
  /** 물음에 답이 왔다: 카드에서 내리고 바로 옮긴다. 방금 스스로 누른 것이라 알리지 않는다. */
  private answered(projectId: string, rec: AiSwitchRecord, change: { press?: AiSwitchRecord["press"]; to: CliProvider }): void {
    const member = this.port.store.getSecretary(projectId);
    if (!member) return;
    this.save(projectId, rec, { ...(change.press ? { press: change.press } : {}), hush: true, state: "waiting", why: undefined, choices: undefined, moving: { to: change.to } });
    this.port.recovery()?.demote(member.id);
    this.port.store.afterCommit(() => void this.direct(projectId, change.to));
  }
  /** 고른 AI 로 바로 옮긴다. 그 AI 가 되는지는 옮기는 쪽이 세션을 끝내기 전에 확인한다. */
  private async direct(projectId: string, to: CliProvider): Promise<void> {
    await this.running.get(projectId);
    const work = (async () => {
      const rec = this.book.get(projectId), member = this.port.store.getSecretary(projectId);
      if (!this.port.closed() && rec?.moving?.to === to && member && member.cli === rec.from && !this.port.opening(member.id)) await this.borrow(rec, member, to);
    })().catch(error => console.warn(`${projectId}: 고른 AI 로 바꾸지 못했습니다:`, (error as Error).message)).finally(() => { if (this.running.get(projectId) === work) this.running.delete(projectId); });
    this.running.set(projectId, work);
    await work;
    this.more.delete(projectId);
    if (!this.port.closed()) await this.kick(projectId);
  }
  /** 카드의 '비서는 …로 답하기'와 '풀릴 때까지 기다리기'. 대화의 버튼과 같은 일이다. */
  answerCard(card: Decision, choice: string): Decision {
    const { store } = this.port, req = choice === WAIT_CHOICE ? { action: "wait" as const } : { action: "use" as const, cli: choice.slice(ANSWER_PREFIX.length) as CliProvider };
    const on = (card.usageLimit?.memberIds ?? []).flatMap(id => store.getMember(id) ?? []).filter(m => m.kind === "secretary").map(m => m.projectId), mine = [card.projectId, ...on];
    const target = mine.find(id => { const rec = this.book.get(id); return rec?.state === "asking" && !rec.moving; });
    if (target) { this.press(target, { episode: this.book.get(target)!.episode, ...req }); return store.requireDecision(card.id); }
    const last = this.book.get(card.projectId)?.press;
    if (last && last.action === req.action && last.cli === req.cli) return store.requireDecision(card.id);
    throw new ApiError(409, "알림 상태가 바뀌었습니다. 다시 확인해 주세요", "usage_notice_changed");
  }
  /** 이 카드에 낼 비서의 선택지(ApiRecoveryOptions.answers). */
  answers(memberIds: readonly string[]): ReturnType<typeof answerChoices> {
    const asked = new Set(memberIds.flatMap(id => this.port.store.getMember(id) ?? []).filter(m => m.kind === "secretary").flatMap(m => { const rec = this.book.get(m.projectId); return rec?.state === "asking" && !rec.moving ? rec.choices ?? [] : []; }));
    return asked.size ? answerChoices(SWITCH_ORDER.filter(cli => asked.has(cli))) : [];
  }

  /** 돌아가기. 일하는 중이면 턴이 끝난 뒤 돌아간다. */
  private returnNow(projectId: string, press: AiSwitchRecord["press"], cause: "owner" | "off" = "owner"): void {
    const rec = this.book.get(projectId);
    if (!borrowing(rec)) return;
    this.save(projectId, rec, rec.state === "returning" ? { press } : { press, state: "returning", cause });
    this.port.store.afterCommit(() => void this.kick(projectId));
  }
  /** 계속 쓰기. 지금 AI 가 새 원래 AI 다. */
  private keep(projectId: string, rec: AiSwitchRecord & { to: CliProvider }, member: Member, press?: AiSwitchRecord["press"]): void {
    this.port.store.transaction(() => {
      this.port.store.setSecretaryMode(projectId, { cli: rec.to, model: rec.picked?.model ?? null, effort: rec.picked?.effort ?? null });
      this.say(rec, member, "kept");
      this.end(projectId, { ...rec, ...(press ? { press } : {}), lent: rec.lent?.filter(cli => cli !== rec.to) });
      this.port.store.afterCommit(() => this.port.pump(member.id));
    });
  }

  /**
   * 대표가 팀원 화면에서 비서의 AI 를 골랐다. 자동 전환이 대신 처리했으면 true. 원래 AI 를 고르면 돌아가기, 빌린 AI 를 고르면 계속 쓰기다.
   * 화면은 모델만 바꿀 때도 지금 AI 를 함께 보낸다. 모델이나 생각 깊이가 실려 있으면 그것만 바꾸는 것이다.
   */
  async picked(member: Member, patch: PatchMemberReq): Promise<boolean> {
    const rec = this.book.get(member.projectId);
    if (!patch.cli || !borrowing(rec) || this.port.moving(member.id)) return false;
    if (patch.cli === rec.from) {
      if (patch.modelOverride) {
        this.save(member.projectId, rec, { origin: { modelOverride: patch.modelOverride, effortOverride: patch.effortOverride ?? null } });
        this.port.store.setSecretaryMode(member.projectId, { model: patch.modelOverride, effort: patch.effortOverride ?? null });
      }
      this.returnNow(member.projectId, rec.press);
      await this.kick(member.projectId);
      return true;
    }
    if (patch.cli !== rec.to || patch.modelOverride !== undefined || patch.effortOverride !== undefined) return false;
    this.keep(member.projectId, rec, member);
    return true;
  }
  /** 프로젝트 설정이 이 AI 를 실어 왔다. 원래 AI 는 저장된 값이 돌아온 것이라 고른 것이 아니다. */
  chosen(projectId: string, cli: CliProvider): void {
    const rec = this.book.get(projectId), member = this.port.store.getSecretary(projectId);
    if (borrowing(rec) && member && cli === rec.to && !this.port.moving(member.id) && !this.port.opening(member.id)) this.keep(projectId, rec, member);
  }
  /** 대표가 비서의 AI 를 또 다른 것으로 바꿨다(이미 바뀌었다). */
  replaced(member: Member): void {
    let rec = this.book.get(member.projectId);
    if (!rec || this.port.moving(member.id)) return;
    if (!borrowing(rec) && rec.lent?.includes(member.cli)) rec = this.save(member.projectId, rec, { lent: rec.lent.filter(cli => cli !== member.cli) });
    if (active(rec) && member.cli !== rec.from && !(borrowing(rec) && member.cli === rec.to)) this.end(member.projectId, rec);
  }
  /** 빌린 동안 대표가 고른 모델과 생각 깊이. 원래 AI 의 설정은 덮지 않는다. 빌리는 중이 아니면 false. */
  pickedModel(member: Member, picked: { model?: string | null; effort?: string | null }): boolean {
    const rec = this.book.get(member.projectId);
    if (!borrowing(rec)) return false;
    this.save(member.projectId, rec, { picked: { ...rec.picked, ...picked } });
    return true;
  }

  /** 스위치나 허락한 목록이 바뀌었다(저장한 뒤). */
  settingsChanged(before: SecretaryAutoSwitch): void {
    const auto = this.port.auto();
    if (JSON.stringify(auto) === JSON.stringify(before)) return;
    this.port.store.transaction(() => {
      for (const [projectId, rec] of this.book.all()) {
        const member = this.port.store.getSecretary(projectId);
        if (!active(rec) || !member) continue;
        if (borrowing(rec)) {
          const allowed = auto.on === true && auto.ais.includes(rec.to);
          if (!allowed && rec.state === "switched") this.returnNow(projectId, rec.press, "off");
          else if (allowed && rec.state === "returning" && rec.cause === "off" && !this.port.moving(member.id)) {
            const next = this.save(projectId, rec, { state: "switched", cause: undefined, hush: undefined, silent: undefined, press: undefined, ...FRESH });
            // 여는 사이에 껐다가 다시 켰다: 아직 바뀌었다고 말하지 않았다.
            if (rec.silent) this.save(projectId, next, { messageId: this.say(next, member, "switched", { hush: true }).id });
          }
          continue;
        }
        // 여는 중이면 다 연 뒤 landed 가 지금 스위치를 본다.
        if (rec.moving) continue;
        if (auto.on !== true) { this.wait(rec, member, "off", { quiet: !this.port.recovery()?.limitOf(member.id)?.decisionId || rec.state === "asking" }); continue; }
        if (rec.why === "declined") continue;
        const to = rec.state === "asking" ? rec.choices?.find(cli => auto.ais.includes(cli)) : undefined;
        if (to) this.answered(projectId, rec, { to });
        else this.save(projectId, rec, { why: undefined, judge: true, hush: true });
      }
      this.port.store.afterCommit(() => { for (const [projectId, rec] of this.book.all()) if (active(rec) && rec.judge) void this.kick(projectId); });
    });
  }

  // ---- 그 밖의 일 ----
  /** 한도를 기다리는 비서에게 대표가 새 말을 했다. */
  ownerSpoke(member: Member): void {
    const rec = this.book.get(member.projectId), { projectId } = member;
    if (!active(rec) || borrowing(rec) || rec.moving) return;
    if (rec.state === "asking") { this.port.store.transaction(() => this.askNote(rec, member, this.port.recovery()?.limitOf(member.id)?.decisionId ?? null)); return; }
    if (rec.judge || rec.why === "no_other" || !rec.why && !rec.checkAt) return;
    const soonest = (rec.judgedAt ?? 0) + OWNER_REJUDGE_MS;
    if (!(rec.why === "soon" && !rec.told?.includes("soon")) && this.now() < soonest) {
      // 방금 판정했다. 이 말을 흘려보내지 않고 간격을 채운 뒤에 본다.
      if (!rec.judgeAt || rec.judgeAt > soonest) this.save(projectId, rec, { judgeAt: soonest });
      this.later(projectId, soonest - this.now());
      return;
    }
    this.save(projectId, rec, { judge: true });
    void this.kick(projectId);
  }
  /** 비서의 턴이 잘 끝났다. 돌아온 원래 AI 가 정말 답할 수 있는지, 빌린 AI 가 쓸 만한지는 이것으로만 안다. */
  proved(member: Member): void {
    const { projectId } = member, rec = this.book.get(projectId);
    if (!rec) return;
    if (rec.state === "idle") { if (rec.back && !rec.back.proved && member.cli === rec.from) this.book.put(projectId, { ...rec, back: { ...rec.back, proved: true } }); }
    else if (borrowing(rec) && rec.fails && member.cli === rec.to) this.save(projectId, rec, { fails: undefined, failed: undefined, failedUntil: undefined });
  }
  /** 비서의 입력칸이 다시 비어 보인다. 터미널의 창이나 쓰던 글 때문에 못 옮긴 비서면 바로 다시 옮긴다. */
  uncovered(projectId: string): void {
    const rec = this.book.get(projectId);
    if (!active(rec) || !rec.blocked) return;
    this.save(projectId, rec, { blocked: undefined, ...(borrowing(rec) ? { retryAt: undefined } : { judge: true, checkAt: undefined }) });
    void this.kick(projectId);
  }
  /** 비서의 턴이 끝났거나 쉬게 됐다. */
  rested(projectId: string): void { if (active(this.book.get(projectId))) void this.kick(projectId); }
  /**
   * 빌린 AI 의 로그인이 풀려 턴이 끝났거나 세션을 못 연다. 맡았으면 true. running: 계정 기록으로만 알았고 턴은 아직 돈다.
   * 그때는 말을 다시 줄에 세우지 않는다: 그 턴이 답을 마칠 수 있어 같은 말에 두 번 답하게 된다. 끊기면 돌려놓을 때(seatBack) 잇는다.
   */
  lost(member: Member, running = false): boolean {
    const rec = this.book.get(member.projectId);
    if (!borrowing(rec) || member.cli !== rec.to) return false;
    if (rec.state === "switched" && !rec.drain) this.port.store.transaction(() => { if (!running) this.port.saveCut(member); this.save(member.projectId, rec, { drain: "unavailable" }); });
    setImmediate(() => { if (!this.port.closed()) void this.kick(member.projectId); });
    return true;
  }
  /** 로그인된 AI 를 확인했다(계정을 읽을 때마다 온다). 연결이 안 돼 못 옮긴 비서를 다시 본다. 로그인은 됐는데 뜨지 않은 AI 면 정해 둔 때에 다시 연다. */
  found(cli?: CliProvider): void {
    for (const [projectId, rec] of this.book.all()) if (active(rec) && rec.why === "unavailable" && !rec.judge && cli !== rec.from && !(cli ? rec.failed?.includes(cli) : rec.failed?.length)) { this.save(projectId, rec, { judge: true }); void this.kick(projectId); }
  }
  /** 실행을 다시 켰다. */
  enabled(projectId: string): void {
    const rec = this.book.get(projectId);
    if (!active(rec)) return;
    if (!borrowing(rec) && !rec.moving && !stays(rec.why)) this.save(projectId, rec, { judge: true });
    void this.kick(projectId);
  }
  /** 프로젝트를 보관했다. 세션은 모두 끝났다. 말없이 원래 AI 로 돌려놓는다. */
  archived(projectId: string): void {
    const rec = this.book.get(projectId), { store } = this.port, member = store.getSecretary(projectId);
    if (!active(rec) || !member) return;
    store.transaction(() => {
      if (borrowing(rec) && member.cli === rec.to) this.port.seat(member, rec.from, rec.origin);
      this.end(projectId, rec);
      if (this.port.recovery()?.usageLimited(member.id)) this.port.recovery()!.releaseMember(member.id);
    });
  }
  /** 서버가 켜진 뒤와 틱마다. */
  async tick(): Promise<void> {
    if (this.port.closed()) return;
    const work: Promise<void>[] = [];
    for (const [projectId, rec] of this.book.all()) {
      const member = active(rec) ? this.port.store.getSecretary(projectId) : null;
      if (!member) continue;
      if (borrowing(rec) && !rec.drain && rec.state === "switched" && await this.gone(rec.to)) { const now = this.port.store.requireMember(member.id); this.lost(now, !this.port.idle(now)); }
      else if (!borrowing(rec) && !rec.moving) this.watch(projectId, rec, member);
      work.push(this.kick(projectId));
    }
    await Promise.all(work);
  }
  private watch(projectId: string, rec: AiSwitchRecord, member: Member): void {
    const recovery = this.port.recovery();
    if (!recovery?.usageLimited(member.id)) return;
    // 5시간 한도에 소식만 있으면 옮기지 않던 0.5.0 이 남긴 기다림도 다시 본다.
    if (rec.state === "asking" && rec.choices?.some(cli => down(this.port.known(cli))) || rec.why === "five_hour" && !rec.judge || !rec.why && rec.checkAt && this.now() >= rec.checkAt) { this.save(projectId, rec, { judge: true, checkAt: undefined }); return; }
    // 0.5.0 은 빌린 AI 가 막히지 않았어도 10% 아래면 미리 돌려놓고 기다렸다. 정말 막혔으면 spent 가 남는다. 없으면 빌리던 AI 로 다시 답한다.
    const early = rec.why === "drained" && !rec.spent && !rec.judge ? rec.lent?.at(-1) : undefined;
    if (early) { this.save(projectId, rec, { why: undefined, judge: true, again: early }); return; }
    // 5시간이 찬 채로 주간도 거의 다 썼다: 풀리는 때를 주간에 맞춘다. 갈 곳이 없는 비서는 남은 만큼 쓴다.
    if (rec.window === "weekly" || rec.why === "off" || rec.why === "no_other") return;
    const { weekly } = quotaOf(this.port.limits(), rec.from, rec.origin.modelOverride, this.now());
    if (weekly && weekly.left < SPENT && weekly.resetsAt) { this.save(projectId, rec, { window: "weekly", resetsAt: weekly.resetsAt }); recovery.noteUsageReset(member.id, weekly.resetsAt); }
  }
  /** 돌던 일이 끝날 때까지. */
  async idle(): Promise<void> { while (this.running.size) await Promise.allSettled([...this.running.values()]); }
  stop(): void { for (const { timer } of this.timers.values()) clearTimeout(timer); this.timers.clear(); }
}
