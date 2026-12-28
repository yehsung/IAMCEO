// AI 계정이 바뀌었거나 CLI 를 새 판으로 올린 뒤, 떠 있는 총괄·팀장을 같은 대화로 다시 열기. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
// 계정 세대와 업데이트 세대, 로그인·한도로 멈춘 팀장을 지금 다시 여는 줄(accountReopening)을 여기서 갖는다.
// 세션을 끝내고 띄우는 일(switchProvider)과 전달 펌프는 Orchestrator 가 맡는다. 여기서는 AccountReopenPort 로만 묻고 부른다.
import type { CutOutcome } from "./secretary-cut.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import { CLI_PROVIDERS, type Backend, type CliAccountCli, type CliProvider, type Decision, type Member, type PatchMemberReq } from "../shared/types.ts";
import { LOGIN_RESUME_TEXT, type ApiRecovery } from "./api-outage.ts";
import { formatSystem } from "./delivery-text.ts";
import { loginStartStuck } from "./member-stops.ts";
import { classifyGeminiTurnError } from "./gemini-errors.ts";
import { CLAUDE_LOGIN_ERRORS, CLAUDE_LOGIN_REASON } from "./runner/claude-turn.ts";
import { CoreError } from "./runner/core-client.ts";
import { ApiError, type AppliedConfig, type ExecutionJournal, type Store } from "./store.ts";

/**
 * 0.2.8: CLI 마다 계정 세대. 앱에서 다른 계정으로 로그인하면 1 오른다. 팀장의 세션에 들어간 세대(AppliedConfig.account)가 이보다 작으면
 * 그 세션은 이전 계정의 토큰을 들고 있다(Claude 는 토큰이 만료될 때까지, Codex 는 다른 계정이 로그인한 뒤 토큰을 갱신하지 못한다).
 * 쉬는 때에 같은 대화를 새 계정으로 다시 연다(설정 적용과 같은 길). identity: 마지막으로 본 계정의 지문(server/cli-login.ts).
 */
interface CliAccountEpoch { epoch: number; identity: string | null }
/** 로그인을 다루는 CLI 마다 세대가 있다. 0.2.10 부터 Gemini(Antigravity CLI)도: 0.2.9 이하가 저장한 값에는 gemini 가 없어 0 이다(세대 0 이면 적용 기록에 칸이 없다). */
type CliAccountEpochs = Record<CliAccountCli, CliAccountEpoch>;
/** 한도·로그인 오류로 멈춘 팀장을 새 계정으로 다시 여는 까닭. */
export type AccountReopen = "usage" | "login";
/** 그 자리에서 다시 열기를 해 보는 횟수(간격 timings.accountReopenRetryMs, 기본 30초). */
const ACCOUNT_REOPEN_TRIES = 6;
/** 0.5.0: 계정은 그대로인데 로그인 오류로 멈춘 팀장을 다시 열어 보는 간격. 구독이 끊겼다 이어진 때처럼 계정 지문만 보고는 풀린 것을 알 수 없다. 세 번이면 그만둔다. */
const SAME_ACCOUNT_RETRY_MS = [30 * 60_000, 60 * 60_000, 120 * 60_000];
/** 0.2.12: 한도 카드의 이어가기가 IAMCEO 밖에서 바뀐 계정을 찾았을 때, 같은 대화를 새 계정으로 다시 여는 것을 앱의 답이 기다리는 가장 긴 시간. */
const ACCOUNT_RESUME_WAIT_MS = 6_000;
/** 0.2.12: 한도 카드의 이어가기가 지금 계정을 새로 읽기를 기다리는 가장 긴 시간. 둘을 더해도 앱의 답 제한(20초) 안이다. */
const ACCOUNT_REFRESH_WAIT_MS = 8_000;

/** 계정 다시 열기가 Orchestrator 에서 받는 것. */
export interface AccountReopenPort {
  readonly store: Store;
  timings(): { accountReopenRetryMs?: number; accountResumeWaitMs?: number; accountRefreshWaitMs?: number; sameAccountRetryMs?: number[] };
  /** 서버를 닫는 중이다. */
  closed(): boolean;
  /** 재시작 복구(recover)가 도는 중이다. */
  recovering(): boolean;
  /** 사용 한도 보류·이어가기(api-outage.ts). */
  apiRecovery(): Pick<ApiRecovery, "usageLimited" | "resumeUsage" | "continueAfter">;
  /** 한 팀장의 진행 상태. 쉬는 중이 되면 다시 열 까닭(accountReopenWanted)만 적는다. */
  runtime(memberId: string): { accountReopenWanted?: AccountReopen | null };
  /** 이 직원의 세션에 들어가 있어야 할 설정. */
  desiredConfig(member: Member): AppliedConfig;
  sameLaunchExtras(want: AppliedConfig, have: AppliedConfig): boolean;
  /** 서버가 띄운 세션이 지금 설정과 다른가. */
  configPending(member: Member): boolean;
  backendOf(member: Member): Backend;
  /** 이 팀장의 일을 알릴 총괄. 알리지 않을 팀장(비서)이면 null. */
  teamLead(member: Member): Member | null;
  noticeInterrupted(member: Member, run: ExecutionJournal, why: string | ServerTextRef): void;
  /** 0.5.0: 끊긴 비서 턴을 잇는다. 비서가 아니거나 이을 턴이 아니면 false. endless 는 한도처럼 때가 되면 풀리는 까닭이다. */
  resumeSecretary(member: Member, run: ExecutionJournal, endless?: boolean): CutOutcome | false;
  systemMessage(projectId: string, body: string | ServerTextRef, about?: Member | null): void;
  notifyInbox(title: string | ServerTextRef, body: string | ServerTextRef): void;
  /** 사용 한도로 보류 중이면 멈출 때 하던 실행. 보류 중이 아니면 null. */
  usageStop(member: Member): { runId: string | null } | null;
  /** 세션을 끝내고 같은 대화로 다시 연다. */
  switchProvider(member: Member, patch: PatchMemberReq, fromPump: boolean, freshSession: boolean, usage: { runId: string | null } | null, outcome: undefined, account: AccountReopen): Promise<Member>;
  pump(memberId: string): Promise<void>;
}

export class AccountReopener {
  private readonly store: Store;

  constructor(private readonly port: AccountReopenPort) {
    this.store = port.store;
  }

  /** 0.2.8: CLI 별 계정 세대(api_recovery_state 의 cli_accounts). 처음 쓸 때 읽는다. */
  private accountEpochs: CliAccountEpochs | null = null;
  /** 0.2.8: 로그인 뒤 멈춘 팀장을 다시 여는 일(시험이 기다린다). */
  accountReopening: Promise<void> = Promise.resolve();
  /**
   * 0.2.12: 그 CLI 의 지금 계정을 새로 읽게 한다(server/cli-login.ts CliLogins.refreshAccount, 서버를 꾸릴 때 넣는다). 읽은 지문은 cliAccountSeen 으로 온다.
   * 한도 카드의 '계정을 바꿨거나 한도를 늘렸어요 · 이어가기' 가 이어가기 전에 부른다.
   */
  accountRefresh: ((cli: CliAccountCli, waitMs?: number) => Promise<void>) | null = null;
  /** 0.2.12: cliAccountSeen 을 차례로 처리한다(두 읽기가 함께 끝나도 세대를 두 번 올리지 않는다). */
  private accountSeenChain: Promise<unknown> = Promise.resolve();
  /** 0.5.0: 같은 계정인데 로그인 오류로 멈춘 팀장마다, 간격을 재기 시작한 때와 다시 열어 본 횟수. 서버를 다시 켜면 처음부터 센다. */
  private readonly sameAccountRetries = new Map<string, { at: number; tries: number }>();
  /** 0.2.11: CLI 별 업데이트 세대(api_recovery_state 의 cli_update_epochs). 처음 쓸 때 읽는다. */
  private updateEpochs: Partial<Record<CliProvider, number>> | null = null;
  private epochs(): CliAccountEpochs {
    if (!this.accountEpochs) {
      let saved: Partial<CliAccountEpochs> | null = null;
      try { saved = this.store.loadApiRecovery<Partial<CliAccountEpochs>>("cli_accounts"); } catch { saved = null; }
      const one = (v: unknown): CliAccountEpoch => {
        const e = v as Partial<CliAccountEpoch> | undefined;
        return { epoch: Number.isInteger(e?.epoch) && (e!.epoch as number) > 0 ? e!.epoch as number : 0, identity: typeof e?.identity === "string" ? e.identity : null };
      };
      this.accountEpochs = { claude: one(saved?.claude), codex: one(saved?.codex), gemini: one(saved?.gemini) };
    }
    return this.accountEpochs;
  }
  /** 그 CLI 의 계정 세대. CLI 마다 따로다: Claude·Codex 로 다시 로그인해도 Gemini 팀장의 설정은 달라지지 않는다(다시 열지 않는다). 그 반대도 같다. */
  accountEpoch(cli: Member["cli"]): number {
    return this.epochs()[cli === "codex" ? "codex" : cli === "gemini" ? "gemini" : "claude"].epoch;
  }
  // ---- 0.2.11: CLI 새 판 적용 ----
  private updateEpochState(): Partial<Record<CliProvider, number>> {
    if (!this.updateEpochs) {
      let saved: Partial<Record<CliProvider, unknown>> | null = null;
      try { saved = this.store.loadApiRecovery<Partial<Record<CliProvider, unknown>>>("cli_update_epochs"); } catch { saved = null; }
      this.updateEpochs = {};
      for (const cli of CLI_PROVIDERS) {
        const value = saved?.[cli];
        if (Number.isInteger(value) && (value as number) > 0) this.updateEpochs[cli] = value as number;
      }
    }
    return this.updateEpochs;
  }
  /** 그 CLI 의 업데이트 세대(올린 적이 없으면 0). CLI 마다 따로다: Codex 를 올려도 Claude 팀장은 다시 열지 않는다. */
  updateEpoch(cli: Member["cli"]): number {
    return this.updateEpochState()[cli === "codex" ? "codex" : cli === "gemini" ? "gemini" : "claude"] ?? 0;
  }
  /** 이 세션이 지금 업데이트 세대가 아닌 판으로 떠 있다(설정·계정은 같다). */
  updateOnlyPending(member: Member): boolean {
    const want = this.port.desiredConfig(member), have = this.store.getAppliedConfig(member.id);
    if (!have || (want.cliUpdate ?? 0) === (have.cliUpdate ?? 0)) return false;
    return want.model === (have.model ?? null) && want.effort === (have.effort ?? null) && want.staffModel === (have.staffModel ?? null)
      && want.staffEffort === (have.staffEffort ?? null) && (want.account ?? 0) === (have.account ?? 0) && (want.geminiMode ?? null) === (have.geminiMode ?? null)
      && this.port.sameLaunchExtras(want, have);
  }
  /** 새 판을 적용할 대상: 이 서버가 띄운 core 세션 가운데 보관하지 않은 프로젝트의 그 CLI 총괄·팀장(잠든 팀장은 깨울 때 새 판으로 뜬다). */
  private updateTargets(cli: CliProvider): Member[] {
    return this.store.listAllMembers().filter(m => m.cli === cli && m.origin === "runner" && this.port.backendOf(m) === "core"
      && m.status !== "asleep" && m.status !== "offline" && (!!m.sessionId || !!m.paneId) && !this.store.getProject(m.projectId)?.archived);
  }
  /**
   * 앱에서 대표가 CLI 를 새 판으로 올렸다(server/cli-update.ts). 그 CLI 의 업데이트 세대를 올린다: 떠 있는 총괄·팀장은 쉬는 때에
   * (일하는 중이면 그 턴이 끝난 뒤) 같은 대화로 다시 열려 새 판을 쓴다(설정·계정 적용과 같은 길: configPending → syncConfig → switchProvider).
   * 새 세션을 만들지 않는다. 잠든 팀장은 깨우지 않는다(깨울 때 새 판으로 뜬다). 답은 다음 차례에 다시 열 수.
   */
  async cliUpdated(cli: CliProvider): Promise<{ atNextTurn: number }> {
    const state = this.updateEpochState();
    state[cli] = (state[cli] ?? 0) + 1;
    try { this.store.saveApiRecovery("cli_update_epochs", state); } catch (e) { console.warn("업데이트 세대를 저장하지 못했습니다:", (e as Error).message); }
    const live = this.updateTargets(cli);
    const pending = live.filter(m => this.port.configPending(m));
    for (const m of pending) void this.port.pump(m.id);
    return { atNextTurn: pending.length };
  }
  /** 그 CLI 로 떠 있는 총괄·팀장 수와, 새 판으로 다시 열기를 기다리는 수(앱의 '적용 중: N명 남음'). */
  cliUpdateStatus(cli: CliProvider): { live: number; pending: number } {
    const live = this.updateTargets(cli);
    const epoch = this.updateEpoch(cli);
    const pending = epoch ? live.filter(m => (this.store.getAppliedConfig(m.id)?.cliUpdate ?? 0) !== epoch && this.port.configPending(m)).length : 0;
    return { live: live.length, pending };
  }

  /** 이 세션이 지금 계정이 아닌 세대로 떠 있다(설정의 나머지는 같다). */
  accountOnlyPending(member: Member): boolean {
    const want = this.port.desiredConfig(member), have = this.store.getAppliedConfig(member.id);
    if (!have || (want.account ?? 0) === (have.account ?? 0)) return false;
    return want.model === (have.model ?? null) && want.effort === (have.effort ?? null) && want.staffModel === (have.staffModel ?? null) && want.staffEffort === (have.staffEffort ?? null)
      && this.port.sameLaunchExtras(want, have);
  }

  /**
   * 앱에서 CLI 로그인이 끝났다(server/cli-login.ts). after·before: 로그인 뒤·전 계정의 지문(모르면 null).
   * - 다른 계정이면 그 CLI 의 계정 세대를 올린다: 떠 있는 팀장은 쉬는 때에(일하는 중이면 그 턴이 끝난 뒤) 같은 대화를 새 계정으로 다시 연다(설정 적용과 같은 길).
   * - 사용 한도로 멈춘 팀장(다른 계정일 때)과 로그인 오류로 멈춘 팀장(같은 계정이어도)은 지금 다시 열고 멈춘 일을 이어 가게 한다.
   *   로그인 오류로 멈춘 팀장은 Claude 는 막힘 코드 login_required, Gemini 는 인증 오류로 끝난 턴에서 멈춘 팀장(geminiLoginStopped)이다.
   * - 0.2.10 Gemini(Antigravity CLI): 앞 계정을 모르면(처음 로그인했거나 agy 가 메일을 알려 주지 않았다) 같은 계정인지 알 수 없어도 세대를 올린다(changed 는 null).
   *   떠 있는 agy 는 다른 프로세스가 키체인에 쓴 새 로그인을 읽지 않는다고 본다(역분석 추론, UNVERIFIED-INTERACTIVE): 같은 대화(`--conversation`)로 다시 여는 값이 싸다.
   *   로그인·첫 설정 화면에서 멈춘 Gemini 팀장(gemini_setup)은 건드리지 않는다(그 화면은 사람만 끝낸다. 대표가 그 터미널에서 끝내는 중일 수 있다):
   *   끝나 쉬는 중이 되면 펌프가 새 세대로 다시 연다. 그 수를 setupBlocked 로 알린다.
   * 다시 여는 일은 기다리지 않는다(accountReopening). 답은 그 수만 센다.
   */
  async cliLoggedIn(cli: CliAccountCli, after: string | null, before: string | null, opts: { reopenUsage?: boolean; only?: ReadonlySet<string> } = {}): Promise<{ changed: boolean | null; reopenedNow: number; atNextTurn: number; setupBlocked?: number }> {
    const state = this.epochs()[cli];
    // 기준은 마지막으로 적용한 계정(팀장들이 그 세대로 맞춰진 계정)이 먼저다. 로그인 직전 계정만 보면, 앞 로그인의 적용이 빠졌을 때(B 로 바꿨는데
    // 세대를 못 올렸다) B 로 다시 로그인해도 B↔B 로 같다고 보아 팀장들이 영영 옛 계정 A 에 남는다(리뷰 지적). 처음이면 로그인 직전 계정.
    const baseline = state.identity ?? before;
    const changed = after && baseline ? after !== baseline : null;
    const bump = changed === true || (cli === "gemini" && changed === null);
    if (bump) state.epoch += 1;
    if (after) state.identity = after;
    this.saveAccountEpochs();
    const live = this.accountMembers(cli);
    // 새로 로그인했거나 계정이 바뀌었으면 같은 계정으로 다시 열어 본 횟수를 처음부터 센다.
    if (!opts.only) for (const m of live) this.sameAccountRetries.delete(m.id);
    const setupBlocked = new Set(live.filter(m => cli === "gemini" && m.status !== "asleep" && m.blockedCode === "gemini_setup").map(m => m.id));
    const now: Array<{ member: Member; why: AccountReopen }> = [];
    for (const m of live) {
      // 잠든 팀장은 깨우지 않는다(재우기는 대표·총괄의 뜻이다). 한도 카드에 남아 깨울 때 새 계정으로 뜬다.
      if (m.status === "asleep" || setupBlocked.has(m.id)) continue;
      if (this.loginStopped(m)) { if (!opts.only || opts.only.has(m.id)) now.push({ member: m, why: "login" }); }
      // reopenUsage(0.2.12): 대표가 한도 카드에서 '계정을 바꿨다'고 눌렀는데 앞 계정을 몰라 바뀐 것인지 알 수 없다. 같은 대화로 다시 열어 지금 계정을 읽게 한다.
      else if ((bump || opts.reopenUsage) && this.port.apiRecovery().usageLimited(m.id) && m.sessionId) now.push({ member: m, why: "usage" });
    }
    const soon = new Set(now.map(n => n.member.id));
    const atNextTurn = live.filter(m => !soon.has(m.id) && !setupBlocked.has(m.id) && this.port.configPending(m)).length;
    // 펌프가 막 돌거나 입력칸에 글이 있거나 엔진이 잠깐 끊겨 못 열면 간격을 두고 다시 해 본다(그 사이 풀렸으면 reopenForAccount 가 그냥 지나간다).
    const reopen = async (member: Member, why: AccountReopen) => {
      for (let attempt = 0; attempt < ACCOUNT_REOPEN_TRIES && !this.port.closed(); attempt++) {
        try { await this.reopenForAccount(member.id, why); this.port.runtime(member.id).accountReopenWanted = null; return; }
        catch (e) {
          const retryable = (e instanceof ApiError && e.status === 409) || (e instanceof CoreError && ["timeout", "down", "closed", "unavailable", "busy", "input_busy"].includes(e.kind));
          console.warn(`${member.name}: 새 계정으로 다시 열지 못했습니다(${why}, ${attempt + 1}번째):`, (e as Error).message);
          if (!retryable) return;
          // 0.2.14: 그 자리의 재시도를 다 써도 포기하지 않는다. 일하는 중(뒤 작업이 도는 Claude 는 몇 시간일 수 있다)이면 쉬는 중이 될 때 다시 연다
          // (12-17 라이브: 한도로 멈춘 두 팀장이 뒤 작업 때문에 3분 안에 열리지 못해 옛 계정·한도 보류로 남았다).
          if (attempt === ACCOUNT_REOPEN_TRIES - 1) { this.port.runtime(member.id).accountReopenWanted = why; return; }
          await Bun.sleep(this.port.timings().accountReopenRetryMs ?? 30_000);
        }
      }
    };
    const run = async () => {
      await Promise.all(now.map(({ member, why }) => reopen(member, why)));
      // 쉬는 팀장은 다음 틱을 기다리지 않고 곧바로 맞춘다(일하는 팀장은 턴이 끝나면 펌프가 맞춘다).
      for (const m of live) if (!soon.has(m.id) && this.port.configPending(this.store.getMember(m.id) ?? m)) void this.port.pump(m.id);
    };
    this.accountReopening = this.accountReopening.then(run, run);
    return { changed, reopenedNow: now.length, atNextTurn, ...(cli === "gemini" ? { setupBlocked: setupBlocked.size } : {}) };
  }

  /** 계정을 적용할 대상: 이 서버가 띄운 core 세션 가운데 보관하지 않은 프로젝트의 그 CLI 총괄·팀장. */
  private accountMembers(cli: CliAccountCli): Member[] {
    return this.store.listAllMembers().filter(m => m.cli === cli && m.origin === "runner" && this.port.backendOf(m) === "core" && !this.store.requireProject(m.projectId).archived);
  }

  /** 0.5.0: 계정은 그대로인데 로그인 오류로 멈춰 있고, 다시 열어 볼 때가 된 팀장. 부르면 그 횟수를 센다. */
  private sameAccountDue(cli: CliAccountCli): Set<string> {
    const now = Date.now(), waits = this.port.timings().sameAccountRetryMs ?? SAME_ACCOUNT_RETRY_MS, due = new Set<string>();
    for (const m of this.accountMembers(cli)) {
      const seen = this.sameAccountRetries.get(m.id);
      if (m.status === "asleep" || !this.loginStopped(m)) {
        // 막 다시 연 세션은 첫 턴이 끝나야 또 막혔는지 안다. 곧바로 지우면 막힐 때마다 처음부터 세어 끝없이 다시 연다.
        if (seen && now - seen.at >= (waits[0] ?? 0)) this.sameAccountRetries.delete(m.id);
      } else if (!seen) this.sameAccountRetries.set(m.id, { at: now, tries: 0 });
      else if (seen.tries < waits.length && now - seen.at >= waits[seen.tries]!) {
        this.sameAccountRetries.set(m.id, { at: now, tries: seen.tries + 1 });
        due.add(m.id);
      }
    }
    return due;
  }

  private saveAccountEpochs(): void {
    // Gemini 로그인이 한 번도 없었으면(세대 0, 지문 없음) 저장하는 값이 0.2.8·0.2.9 와 글자까지 같다(gemini 칸을 쓰지 않는다).
    const { gemini, ...legacy } = this.epochs();
    try { this.store.saveApiRecovery("cli_accounts", gemini.epoch === 0 && gemini.identity === null ? legacy : this.epochs()); } catch (e) { console.warn("계정 세대를 저장하지 못했습니다:", (e as Error).message); }
  }

  /**
   * 0.2.12: 서버가 그 CLI 의 계정을 다시 읽어 지문을 얻었다(CliLogins: 주기 읽기·앱의 새로 읽기·한도 카드 이어가기). 앱의 로그인을 거치지 않고
   * IAMCEO 밖(터미널의 `claude auth login`·`/login`, `codex login`)에서 계정을 바꿨으면 떠 있는 Claude·Codex 는 메모리의 옛 계정을 계속 쓴다:
   * 마지막으로 적용한 계정과 다르면 앱에서 로그인한 것과 같이 적용한다(cliLoggedIn: 세대를 올리고, 한도로 멈춘 팀장은 지금, 나머지는 쉬는 때에 같은 대화로 다시 연다).
   * 기준이 없으면(앱으로 로그인한 적이 없다) 기준으로만 적어 둔다(팀장이 어느 계정으로 떴는지 모른다). 같으면 로그인 오류로 멈춘 팀장만 긴 간격으로 세 번까지 다시 열어 본다(0.5.0, sameAccountDue). Gemini 는 지문이 없다.
   * 답: 적용했으면 그 결과, 아니면 null.
   */
  cliAccountSeen(cli: CliAccountCli, identity: string, relogin = false): Promise<Awaited<ReturnType<AccountReopener["cliLoggedIn"]>> | null> {
    const task = this.accountSeenChain.then(async () => {
      // 재시작 복구(다시 붙이기·재시작 깨우기) 중에는 다시 열기를 겹치지 않는다. 다음 읽기가 다시 본다.
      if (cli === "gemini" || !identity || this.port.closed() || this.port.recovering()) return null;
      const state = this.epochs()[cli];
      // 같은 계정으로 다시 로그인했다(로그인 안 됨 → 됨): 로그인 오류로 멈춘 팀장만 다시 연다(앱 로그인과 같다. 세대는 그대로).
      if (state.identity === identity) {
        if (relogin) return this.cliLoggedIn(cli, identity, identity);
        const due = this.sameAccountDue(cli);
        return due.size ? this.cliLoggedIn(cli, identity, identity, { only: due }) : null;
      }
      // 0.5.0: 앱으로 로그인한 적이 없어 기준이 없어도, 방금 로그인했으면(안 됨 → 됨) 로그인하지 않아 멈춘 총괄·팀장을 다시 연다. 처음 쓰는 사람이 늘 이 길이다.
      if (state.identity === null) {
        if (relogin) return this.cliLoggedIn(cli, identity, identity);
        state.identity = identity; this.saveAccountEpochs(); return null;
      }
      console.log(`[account] ${cli} 계정이 IAMCEO 밖에서 바뀐 것을 확인했습니다. 떠 있는 총괄·팀장을 같은 대화로 새 계정에 다시 엽니다`);
      const applied = await this.cliLoggedIn(cli, identity, null);
      this.port.notifyInbox(textRef("notice.account_seen.title", { cli: cli === "codex" ? "Codex" : "Claude" }), textRef("notice.account_seen"));
      return applied;
    });
    this.accountSeenChain = task.catch(() => undefined);
    return task;
  }

  /** 0.2.12: 그 CLI 에 사용 한도·로그인 오류로 멈춘 총괄·팀장이 있다(계정을 짧은 간격으로 다시 읽는다). */
  accountUrgent(cli: CliAccountCli): boolean {
    return this.store.listAllMembers().some(m => m.cli === cli && m.origin === "runner" && m.status !== "asleep"
      && (this.loginStopped(m) || this.port.apiRecovery().usageLimited(m.id)));
  }

  /**
   * 0.2.12: 한도 카드의 '계정을 바꿨거나 한도를 늘렸어요 · 이어가기'. 떠 있는 CLI 는 메모리의 옛 계정을 쓰므로, 대표가 IAMCEO 밖에서 계정을 바꿨으면
   * 이어가기 글만으로는 같은 한도에 다시 걸린다. 먼저 지금 계정을 다시 읽는다: 바뀌었으면(세대가 올랐으면) 한도로 멈춘 팀장은 같은 대화를 새 계정으로
   * 다시 열어 이어 간다(cliAccountSeen → cliLoggedIn, 카드에서 빠진다). 그 결과를 잠깐(ACCOUNT_RESUME_WAIT_MS) 기다려 카드를 돌려준다.
   * 바뀌지 않았거나 읽지 못했으면 예전처럼 이어간다.
   */
  async resumeUsageCard(card: Decision): Promise<Decision> {
    const cli = card.usageLimit?.cli;
    if ((cli === "claude" || cli === "codex") && this.accountRefresh) {
      const before = this.accountEpoch(cli);
      const known = this.epochs()[cli].identity !== null;
      try { await this.accountRefresh(cli, this.port.timings().accountRefreshWaitMs ?? ACCOUNT_REFRESH_WAIT_MS); await this.accountSeenChain; }
      catch (e) { console.warn("계정을 다시 읽지 못했습니다:", (e as Error).message); }
      const latest = this.store.getDecision(card.id);
      // 읽는 사이 카드가 닫혔다(팀장이 풀렸다): 할 일이 없다.
      if (!latest || latest.status !== "open") return latest ?? card;
      const changed = this.accountEpoch(cli) !== before;
      // 앞 계정을 몰랐다(앱으로 로그인한 적이 없다): 대표가 '계정을 바꿨다'고 눌렀으니 같은 대화로 다시 열어 지금 계정을 읽게 한다(세대는 그대로).
      const identity = this.epochs()[cli].identity;
      if (!changed && !known && identity) await this.cliLoggedIn(cli, identity, identity, { reopenUsage: true });
      if (changed || (!known && identity)) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([this.accountReopening, new Promise<void>(resolve => { timer = setTimeout(resolve, this.port.timings().accountResumeWaitMs ?? ACCOUNT_RESUME_WAIT_MS); })]);
        if (timer) clearTimeout(timer);
        // 다시 열기가 건너뛴 팀장(잠든 팀장·세션 id 가 없는 팀장)만 카드에 남았으면 예전처럼 이어간다(잠든 팀장은 이어가기 글로 깨운다).
        const now = this.store.getDecision(card.id);
        if (!now || now.status !== "open") return now ?? card;
        const left = (now.usageLimit?.memberIds ?? []).filter(id => this.port.apiRecovery().usageLimited(id));
        const reopening = left.some(id => { const m = this.store.getMember(id); return !!m && m.status !== "asleep" && !!m.sessionId; });
        if (left.length && !reopening) return this.port.apiRecovery().resumeUsage(card.id);
        return now;
      }
    }
    return this.port.apiRecovery().resumeUsage(card.id);
  }

  /**
   * 0.2.14: 계정 바뀜으로 다시 열려다 일하는 중이라 미룬 팀장이 쉬는 중이 됐다. 한 번 다시 연다(다른 다시 열기와 겹치지 않게 accountReopening 뒤에 줄 선다).
   * 또 일하는 중·입력칸 글로 못 열면 다음 쉬는 중을 기다린다. 열 까닭이 사라졌으면(한도가 풀렸다·막힘이 풀렸다) reopenForAccount 가 그냥 지나간다.
   */
  reopenWanted(memberId: string, why: AccountReopen): void {
    const rt = this.port.runtime(memberId);
    rt.accountReopenWanted = null;
    const run = async () => {
      // 턴 끝 처리(onTurnEnd)가 아직 도는 사이에 왔을 수 있다: 일하는 중이 아닌 동안 간격을 두고 몇 번 해 본다. 다시 일하기 시작하면 다음 쉬는 때를 기다린다.
      for (let attempt = 0; attempt < ACCOUNT_REOPEN_TRIES; attempt++) {
        if (this.port.closed() || this.port.recovering()) { rt.accountReopenWanted = why; return; }
        try { await this.reopenForAccount(memberId, why); break; }
        catch (e) {
          const retryable = (e instanceof ApiError && e.status === 409) || (e instanceof CoreError && ["timeout", "down", "closed", "unavailable", "busy", "input_busy"].includes(e.kind));
          console.warn(`${this.store.getMember(memberId)?.name ?? memberId}: 일이 끝나 새 계정으로 다시 열려 했으나 못 했습니다(${why}, ${attempt + 1}번째):`, (e as Error).message);
          if (!retryable) break;
          if (this.store.getMember(memberId)?.status === "working" || attempt === ACCOUNT_REOPEN_TRIES - 1) { rt.accountReopenWanted = why; break; }
          await Bun.sleep(this.port.timings().accountReopenRetryMs ?? 30_000);
        }
      }
      void this.port.pump(memberId);
    };
    this.accountReopening = this.accountReopening.then(run, run);
  }

  /** 한도·로그인 오류로 멈춘 팀장을 같은 대화로 다시 연다(새로 로그인한 계정을 읽는다). 멈춘 일이 있었으면 이어가기 글을 넣는다. */
  private async reopenForAccount(memberId: string, why: AccountReopen): Promise<void> {
    const member = this.store.getMember(memberId);
    if (!member || member.origin !== "runner") return;
    if (why === "login" && !this.loginStopped(member)) return;
    const usage = why === "usage" ? this.port.usageStop(member) : null;
    if (why === "usage" && !usage) return;
    await this.port.switchProvider(member, { cli: member.cli }, false, false, usage, undefined, why);
  }

  /** 다시 로그인하면 지금 다시 열 총괄·팀장인가. 0.5.0: 로그인하지 않은 채 띄워 시작하지 못한 세션도 넣는다(예전에는 재웠다 깨워야 했고, 기다리는 글이 있으면 재울 수도 없었다). */
  loginStopped(member: Member): boolean {
    return member.blockedCode === "login_required" || loginStartStuck(member) || this.geminiLoginStopped(member);
  }

  /**
   * 0.2.10: 인증 오류로 끝난 턴에서 멈춘 Gemini(Antigravity CLI) 팀장인가. 일반 오류 상태(status error: onTurnError 가 두고 성공한 턴이 지운다)이고, 이 세대에서
   * 입력이 들어간 마지막 실행이 인증 오류(classifyGeminiTurnError auth: UNAUTHENTICATED·token expired 등)로 끝났다. 떠 있는 agy 는 다른 프로세스가 키체인에 쓴
   * 새 로그인을 읽지 않는다고 보아(cliLoggedIn), 같은 계정으로 다시 로그인해도 같은 대화로 다시 열고 멈춘 일을 이어 가게 한다(Claude 의 login_required 와 같은 길).
   * Claude 의 막힘 코드(login_required)는 붙이지 않는다: 앱(출시된 판 포함)은 그 코드의 관측 메모를 Claude 문구('Claude 로그인이 필요합니다 … /login')로 보이고,
   * agy 는 오류 턴 뒤 쉬는 중을 알려 막힘이 곧 지워진다. 대표에게는 지금처럼 일반 오류(chat.member_error)로 알린다.
   */
  geminiLoginStopped(member: Member): boolean {
    return member.cli === "gemini" && member.status === "error" && this.geminiAuthRun(member) !== null;
  }
  /** Gemini 팀장의 이 세대 마지막 실행이 인증 오류로 끝났으면 그 실행(이미 통지했어도). 아니면 null. */
  private geminiAuthRun(member: Member): ExecutionJournal | null {
    const run = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    return run && run.memberId === member.id && run.phase === "ended" && run.result === "error" && classifyGeminiTurnError(run.reason ?? "") === "auth" ? run : null;
  }

  /**
   * 로그인 오류로 멈춘 팀장을 다시 열 때: 멈출 때 하던 실행(이 세대에서 입력이 들어간 마지막 실행이 로그인 오류로 끝났고 아직 통지하지 않은 것)이 있으면
   * 이어가기 글을 한 번 넣는다(사용 한도 이어가기와 같은 장치). 같은 대화를 이어 열지 못하면 총괄을 깨워 중단을 알린다.
   */
  loginStopRun(member: Member): string | null {
    // 0.2.10 Gemini(Antigravity CLI): 그 실행이 인증 오류(classifyGeminiTurnError auth)로 끝났다(아래의 로그인 사유는 Claude 의 것이다).
    if (member.cli === "gemini") { const run = this.geminiAuthRun(member); return run && !run.interruptionNotifiedAt ? run.runId : null; }
    const run = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    // 실행의 사유는 오류 분류값과 글(`authentication_failed: Please run /login · …`) 또는 사유 코드(claude_login_required)다.
    const loginReason = (reason: string | null | undefined) => !!reason && (reason === CLAUDE_LOGIN_REASON || CLAUDE_LOGIN_ERRORS.has(reason.split(":")[0]!.trim()));
    return run && run.memberId === member.id && run.phase === "ended" && run.result === "error" && loginReason(run.reason) && !run.interruptionNotifiedAt ? run.runId : null;
  }
  resumeAfterLoginStop(member: Member, runId: string | null, continued: boolean): void {
    this.store.appendActivity(member.id, "system", textRef(continued ? "activity.login_reopen_continue" : "activity.login_reopen_new"));
    const run = runId ? this.store.getExecutionJournal(runId) : null;
    if (!run || run.memberId !== member.id || run.interruptionNotifiedAt) return;
    let wakeConductor: string | null = null;
    this.store.claimExecutionNotice(run.runId, "interruption", () => {
      if (this.port.resumeSecretary(member, run)) return;
      // 0.3.0(S6): 비서가 당한 것은 PM 에게 알리지 않는다.
      const lead = this.port.teamLead(member);
      if (!continued) {
        this.port.noticeInterrupted(member, run, textRef("why.login_new_session"));
        wakeConductor = lead?.id ?? null;
        return;
      }
      this.port.apiRecovery().continueAfter(member, LOGIN_RESUME_TEXT);
      this.port.systemMessage(member.projectId, textRef("chat.login_resumed", { name: member.name, run: run.runId }), member);
      if (lead) this.store.enqueue({ projectId: member.projectId, memberId: lead.id, kind: "system", wake: false,
        text: formatSystem(`${member.name}의 일(실행 ${run.runId})이 로그인 오류로 멈춰, 대표가 다시 로그인한 뒤 같은 대화를 이어 열고 멈춘 곳부터 이어서 하게 했습니다. 같은 일을 다시 지시하거나 다른 직원을 새로 띄워 넘기지 마세요. 결과는 ${member.name}의 보고로 옵니다. 전달 ${run.deliveryIds.join(", ")}.`) });
    });
    this.store.afterCommit(() => { if (wakeConductor && !this.port.closed() && !this.port.recovering()) void this.port.pump(wakeConductor); });
  }
}
