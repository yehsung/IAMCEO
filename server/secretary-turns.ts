// 비서 모드 비서의 턴 상태와 그 흐름: 지금 하는 일(답 상태의 doing·slow), 답한 뒤 꼬리 끊기, 대답 전 턴 다시 묶기, 준비 턴, 새 세션의 이어받기,
// 오류로 끝난 턴의 다시 넣기, 소식 창을 닫는 타이머. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
// 글과 판정 조각은 secretary-conversation.ts, 요청·소식 흐름은 flows/secretary.ts 에 있다.
// 턴을 열고 닫는 일과 전달 펌프는 Orchestrator 가 맡는다. 여기서는 SecretaryTurnsPort 로만 묻고 부른다.
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { Delivery, Member, SecretaryDoing } from "../shared/types.ts";
import { API_RESUME_TEXT, PROVIDER_RESUME_TEXT, USAGE_RESUME_TEXT } from "./api-outage.ts";
import { openers } from "./openers.ts";
import { promiseHint } from "./promises.ts";
import type { AgentToolResult } from "./orchestrator-api.ts";
import { geminiHookEventsDir, geminiTurnWatch, type GeminiHookRecord, type GeminiTurnWatch } from "./runner/gemini-hooks.ts";
import { hookEventsTrusted } from "./runner/hook-events.ts";
import type { EnvelopeTrace } from "./runner/conversation-log.ts";
import type { Runner } from "./runner/types.ts";
import { carryText } from "./secretary-carry-text.ts";
import { secretaryBook } from "./secretary-book.ts";
import { cutDeedsText } from "./secretary-cut.ts";
import { type Deed, deedOf, tellDeeds } from "./secretary-deeds.ts";
import { boardDigest, handoverText, isOwnerChat, PREP_TURN_TEXT, SECRETARY_CHAT } from "./secretary-conversation.ts";
import { v040On } from "./project-flow.ts";
import { handoverForget, handoverLate, handoverMissed, handoverNeed, handoverSent, handoverSqueezed, type HandoverNeed } from "./secretary-handover.ts";
import type { InterruptReason } from "./service-contracts.ts";
import type { ExecutionJournal, Store } from "./store.ts";
import { lastErrorParam } from "./text-refs.ts";
import { cleanText } from "./text.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

/** 0.3.1 비서 대화의 설정 상수를 시험이 덮는 칸(server/secretary-conversation.ts SECRETARY_CHAT). */
export type SecretaryChatTimings = { -readonly [K in keyof typeof SECRETARY_CHAT]?: (typeof SECRETARY_CHAT)[K] extends boolean ? boolean : number };

/** 비서 턴 흐름이 보는 턴 하나(Orchestrator 의 Turn 가운데 여기서 쓰는 칸). 같은 턴인지는 객체로 견준다. */
export interface SecretaryTurn {
  readonly kind: "work" | "compact" | "control";
  readonly interrupted: boolean;
  /** 이 턴으로 나간 전달. */
  readonly deliveries?: Delivery[];
  /** 이 턴의 봉투를 넣기 시작한 때(ISO). */
  readonly startedAt?: string;
  readonly secretary?: SecretaryTurnState;
}
/** 0.3.1(C2·C3): 비서 턴의 대화 상태. 메모리에만 있다(서버가 다시 뜨면 그 턴은 예전처럼 끝까지 돈다). */
export interface SecretaryTurnState {
  /** 이 턴에 대답 도구(post 말하기·request·decision_answer·rule)를 불렀다. 부른 뒤에는 소식 턴을 멈추지 않는다(대표 글은 줄 선다). */
  acted: boolean;
  /** 대표에게 이미 답했다(post 말하기·request.reply). 꼬리 끊기의 조건. */
  answeredAt: number | null;
  /** 재실측 문제 11: request.reply 로 답했다. 그 요청 id 로 이어 부를 도구(rule decision)가 있을 수 있어 꼬리 끊기에 모델 왕복 창(tailModelMs)을 둔다. */
  replied?: boolean;
  /**
   * 3차 실측 N7: 답한 뒤에도 다른 도구(board·requests 등)를 불렀다. 모델이 아직 일하는 중이라(답 뒤 확인하고 덧붙이는 흐름) 기다리는 대표 글이 없으면
   * request.reply 턴처럼 모델 왕복 창 뒤에 끊는다(꼬리 끊기를 기다리는 글이 없을 때도 하게 되어, 그 덧붙임을 1초에 끊지 않게).
   */
  workAfterAnswer?: boolean;
  /** 0.5.0: 이 턴에 거절됐고 아직 고쳐 부르지 않은 대답 도구. 있으면 꼬리 끊기가 더 기다린다(tailFixMs): 모델이 거절 글을 읽고 고쳐 부르는 중이다. */
  refused?: Set<string>;
  /** 이 턴에 성공했고 아직 대표에게 말했는지 보지 않은 일. late 는 이미 답한 뒤에 한 것이다: 끝 글로는 대표에게 가지 않는다. */
  deeds?: { deed: Deed; late: boolean }[];
  /** 빠뜨린 약속 물음을 한 번 알려 줬다(promises.ts promiseHint). */
  hinted?: boolean;
  /** 마지막 도구 호출이 시작하거나 끝난 때(ms). */
  lastToolAt: number;
  /** 지금 도는 도구 호출 수. 도는 중에는 멈추지 않는다. */
  toolsInFlight: number;
  /** 검토 뒤(engine-6): 지금 도는 대답 도구(post 말하기·request·decision_answer·rule) 호출 수. 끝나면 acted 가 될 호출이다(글은 이미 만들어졌을 수 있다). */
  acting: number;
  tailTimer: ReturnType<typeof setTimeout> | null;
  /** 소식 턴을 멈추고 다시 묶는 중(한 번만). */
  restarting: boolean;
  /**
   * 검토 뒤(engine-2·engine-6): 소식 턴 다시 묶기가 줄 세운 소식 사본(원본 전달 id → 사본 id). 그 턴이 끝날 때 다시 본다: 그 턴에서 비서가 대답했거나(acted·acting)
   * 멈춤 없이 끝났으면 거두고, 멈춤 표시를 단 채 끝났으면(끝 글이 버려졌다) 대표 글과 함께 들어가게 남긴다.
   */
  newsCopies: { from: string; copy: string; /** 재실측 문제 8: 대표 글 사본이면 그 글 id. */ refId?: string }[] | null;
  /** 준비 턴(C3): 끝 글을 대표에게 남기지 않는다. */
  prep: boolean;
  /** T11: 이 턴은 오류 뒤 서버가 다시 넣은 봉투다(또 오류면 다시 넣지 않는다). */
  retry: boolean;
}
/** 0.3.1(C3): 준비 턴 글(설정 상수 prepTurn 일 때 서버가 줄 세운다). */
export function isPrepTurn(d: Pick<Delivery, "kind" | "text">): boolean {
  return d.kind === "system" && d.text === PREP_TURN_TEXT;
}
/** 0.3.1(C2): 비서가 부르면 '이 턴에 대답했다'로 치는 도구. */
export const SECRETARY_ACT_TOOLS: ReadonlySet<string> = new Set(["post", "request", "decision_answer", "rule", "schedule", "remember", "first_talk"]);
/** 답한 뒤의 도구 결과에 든 끝내라는 말(agent-tools.ts SECRETARY_SPOKE). 할 일이 남았으면 뗀다. */
const END_WITH_YES = /\s*할 말이 없으면 '네' 한 마디로 끝내세요/;
/** 0.5.0: 대표에게 답한 뒤 거절된 대답 도구의 결과 끝에 붙인다(AI 에게 주는 글). */
const REFUSED_AFTER_ANSWER = "대표에게는 이미 답했습니다. 대표가 시킨 일이면 고쳐서 다시 부르고, 그래도 안 되면 post 로 되지 않았다고 바로잡으세요(턴 끝 글은 대표에게 가지 않습니다)";
/** action list 가 보기만 하는 도구. */
const LISTS: ReadonlySet<string> = new Set(["rule", "schedule", "remember"]);
/** 0.3.1(R1): 비서 도구 → 답 상태의 '하는 일'(doing). post 는 답이라 답함으로 넘어간다(doing 이 없다). 목록에 없는 도구는 하는 일을 바꾸지 않는다. */
const SECRETARY_DOING: Readonly<Record<string, SecretaryDoing>> = { board: "checking", requests: "checking", recall: "checking", request: "handing", decision_answer: "deciding", rule: "recording", remember: "recording", first_talk: "recording" };
/**
 * 0.3.1(R1, plan-reading-reanswer (1), ux-design S2·S3·S5): 비서 턴 하나의 '하는 일'. 메모리에만 있다(다시 뜨면 그 턴 동안 '읽는 중'으로 돌아간다).
 * 턴 끝 사건(onTurnEnd)에서 지운다. 답 상태(Store.messageReply)는 이 턴의 실행일 때만 싣는다(SecretaryActivity.turn 이 지금 턴이고 실행이 턴 뒤에 생겼다).
 */
export interface SecretaryActivity {
  turn: SecretaryTurn;
  /** 마지막으로 부른 IAMCEO 도구의 하는 일. 도구를 부르기 전이면 null(모델 호출 신호가 있으면 thinking). */
  doing: SecretaryDoing | null;
  /** 모델 호출 신호를 받았다: Claude·Codex 는 턴 시작 자체, Gemini(agy)는 PreInvocation 훅 기록. */
  thinking: boolean;
  /** 검토 뒤(engine-1): 이 턴에서 본 agy 의 마지막 모델 호출(PreInvocation 훅 기록의 시각, ms). 본 적이 없으면 null(Claude·Codex 는 늘 null). 꼬리 끊기가 본다. */
  invokedAt: number | null;
  /** 마지막 활동(턴 시작·도구 호출의 시작과 끝·비서 글·agy 모델 호출)(ms). slowMs 넘게 없으면 slow. */
  lastAt: number;
  /** 지금 도는 IAMCEO 도구 호출 수. 도는 동안은 오래 걸림으로 치지 않는다(도구 호출 중이다). */
  inFlight: number;
  /** agy 훅 기록 읽기(Gemini 비서만). 턴을 시작할 때의 파일 끝부터 읽는다. */
  watch: GeminiTurnWatch | null;
  poll: ReturnType<typeof setInterval> | null;
  slowTimer: ReturnType<typeof setTimeout> | null;
  emitTimer: ReturnType<typeof setTimeout> | null;
  lastEmit: number;
}

/** 비서 턴 흐름이 보는 한 비서의 진행 상태(Orchestrator 가 들고 있다). 준비 턴 차례(secretaryPrepDue)만 적는다. */
export interface SecretarySession {
  readonly turn: SecretaryTurn | null;
  secretaryPrepDue?: boolean;
}

/** 비서 턴 흐름이 Orchestrator 에서 받는 것. */
export interface SecretaryTurnsPort {
  readonly store: Store;
  readonly config: { readonly home: string };
  timings(): { secretaryChat?: SecretaryChatTimings };
  /** 서버를 닫는 중이다. */
  closed(): boolean;
  /** 닫는 때가 지난 소식 창을 비서에게 보낸다(flows/secretary.ts). */
  flushDigests(projectId: string): void;
  /** 한 비서의 진행 상태. 없으면 만든다. */
  runtime(memberId: string): SecretarySession;
  /** 이미 있는 진행 상태만. 없으면 만들지 않고 undefined. */
  knownRuntime(memberId: string): SecretarySession | undefined;
  /** 이 비서의 세션을 다루는 실행기. 없으면 undefined. */
  runnerFor(member: Member): Runner | undefined;
  /** 0.5.0: 비서가 하던 답을 마치면 빌린 AI 에서 한도가 찬 원래 AI 로 돌아가는가. */
  leavingAi(projectId: string): boolean;
  /** 도는 턴에 글을 끼워 넣는 실행기인가. */
  interjects(runner: Runner | undefined): boolean;
  /** 이 턴에 실린 대표 글에 아직 답하지 않았다. */
  secretaryOwnerUnanswered(member: Member, turn: SecretaryTurn | null): boolean;
  /** 이 턴에 실린 소식을 아직 다 전하지 않았다. */
  secretaryNewsUntold(member: Member, turn: SecretaryTurn | null): boolean;
  /** 지금 턴을 멈추면 안 되는 까닭(승인 창·압축·직접 조작 등). 멈춰도 되면 null. */
  turnStopBlocker(member: Member): string | null;
  /** 멈추는 실행을 적어 두고 멈춘다(멈춘 실행에는 보고 보완을 묻지 않는다). */
  stoppingRuns<T>(runs: readonly string[], stop: () => Promise<T>): Promise<T>;
  interruptTurn(memberId: string, why: InterruptReason): Promise<number | null>;
  /** 멈춤 키가 가지 않은 것이 확정인 실패인가. */
  stopRefused(error: unknown): boolean;
  /** 명부를 쉬는 중으로 되돌린다. */
  settle(member: Member, clearError?: boolean): void;
  systemMessage(projectId: string, body: string | ServerTextRef, about?: Member | null): void;
  pump(memberId: string): Promise<void>;
  /** 그 실행의 봉투가 지금 대화의 기록에 남아 있는가, 그 뒤에 압축이 있었는가. 읽을 수 없으면 null. */
  traceRun(member: Member, runId: string): EnvelopeTrace | null;
  /** 이 비서가 쓸 모델의 문맥 창(토큰). 모르면 null. */
  contextWindow(member: Member): number | null;
}

/** 비서 봉투에 서버가 붙이는 것. text 는 맨 앞, talk 는 첫 깨우는 전달(새 말) 바로 앞이다. */
export interface EnvelopePreface { text: string; talk: string | null; commit(): void; sent(runId: string): void }

export class SecretaryTurns {
  private readonly store: Store;
  private readonly config: SecretaryTurnsPort["config"];

  constructor(private readonly port: SecretaryTurnsPort) {
    this.store = port.store;
    this.config = port.config;
  }

  /** 비서 대화 설정(SECRETARY_CHAT 위에 시험의 timings.secretaryChat). */
  get chat(): { -readonly [K in keyof typeof SECRETARY_CHAT]: (typeof SECRETARY_CHAT)[K] extends boolean ? boolean : number } {
    return { ...SECRETARY_CHAT, ...this.port.timings().secretaryChat };
  }

  /** 비서 모드가 켜진 프로젝트의 비서인가. 0.3.1 비서 대화의 모든 갈래는 여기서만 갈린다(모드가 꺼진 프로젝트·팀장·총괄은 그대로). */
  secretaryChatOn(member: Pick<Member, "kind" | "projectId">): boolean {
    return member.kind === "secretary" && this.store.secretaryModeOn(member.projectId);
  }

  /** 프로젝트마다 소식 창을 닫을 타이머(가장 이른 닫는 때 하나). */
  private readonly digestTimers = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();

  /** 0.3.1(C4): 소식 창의 닫는 때(at)에 그 프로젝트의 창을 닫아 비서에게 보낸다. 이미 더 이른 타이머가 있으면 그대로 둔다. */
  scheduleDigest(projectId: string, at: number): void {
    if (this.port.closed()) return;
    const current = this.digestTimers.get(projectId);
    if (current && current.at <= at) return;
    if (current) clearTimeout(current.timer);
    const timer = setTimeout(() => {
      if (this.digestTimers.get(projectId)?.timer === timer) this.digestTimers.delete(projectId);
      if (this.port.closed()) return;
      try { this.port.flushDigests(projectId); } catch (e) { console.warn(`${projectId} 소식 창을 닫지 못했습니다:`, (e as Error).message); }
    }, Math.min(Math.max(at - Date.now(), 0) + 5, 2_147_483_647));
    (timer as { unref?: () => void }).unref?.();
    this.digestTimers.set(projectId, { at, timer });
  }

  /** 마지막으로 보낸 판 요약의 열쇠(비서마다, 세션 세대·세션 id 와 함께). 같으면 '앞과 같음'만 싣는다. 메모리에만 있다(다시 뜨면 한 번 다 싣는다). */
  private readonly secretaryDigestKeys = new Map<string, { generation: number; sessionId: string | null; key: string }>();
  /** T11: 오류 뒤 서버가 다시 넣은 전달(사본) id. 그 사본이 든 턴이 또 오류면 다시 넣지 않는다. */
  private readonly secretaryRetryCopies = new Set<string>();

  /** 비서의 지금 턴 상태(일하는 턴이고 모드가 켜졌을 때만). */
  private secretaryTurn(memberId: string): { turn: SecretaryTurn; state: SecretaryTurnState } | null {
    const turn = this.port.knownRuntime(memberId)?.turn;
    return turn?.kind === "work" && turn.secretary ? { turn, state: turn.secretary } : null;
  }

  /**
   * 0.3.1(C2·C3): 비서의 도구 호출을 그 턴 상태에 적는다. 대답 도구(post 말하기·request·decision_answer·rule)를 불렀으면 acted(소식 턴을 멈추지 않는다),
   * post 로 말했으면 answeredAt(꼬리 끊기). 비서가 아니거나 턴이 없으면 그대로 부른다.
   */
  async trackSecretaryTool(member: Member, name: string, args: Record<string, unknown>, run: () => Promise<AgentToolResult>): Promise<AgentToolResult> {
    if (member.kind !== "secretary") {
      // 0.4.0: 본사 비서는 '하는 일'만 적는다. 비서 턴의 다른 규칙은 없다(적어 둔 활동이 없는 세션이면 아무 일도 없다).
      if (!this.secretaryActivity.has(member.id)) return run();
      this.noteSecretaryTool(member.id, name, args, true);
      try { return await run(); } finally { this.noteSecretaryTool(member.id, name, args, false); }
    }
    const current = this.secretaryTurn(member.id);
    // 재실측 문제 14: 준비 턴(대표 말 아님)에는 대답 도구를 부르지 않는다. 준비 턴 글이 대표 칸에 남지 않게 서버가 막는다.
    if (current?.state.prep && SECRETARY_ACT_TOOLS.has(name)) return { text: "준비 턴입니다. 도구를 부르지 말고 '네' 한 마디로 끝내세요.", isError: true };
    const acts = SECRETARY_ACT_TOOLS.has(name) && !(name === "post" && args.report_id !== undefined) && !(LISTS.has(name) && args.action === "list");
    if (current) {
      current.state.toolsInFlight++; current.state.lastToolAt = Date.now(); if (acts) current.state.acting++;
      // 3차 실측 N7: 답한 뒤에 부른 도구다(모델이 아직 일한다). 꼬리 끊기가 모델 왕복 창을 둔다(tailCutDue).
      if (current.state.answeredAt !== null) current.state.workAfterAnswer = true;
    }
    // 0.3.1(R1): 도구 머리에서 '하는 일'을 적는다(대표 글의 답 상태 doing). 끝나도 활동으로 센다(slow).
    this.noteSecretaryTool(member.id, name, args, true);
    let result: AgentToolResult | null = null;
    try { result = await run(); }
    finally {
      if (current) {
        current.state.toolsInFlight = Math.max(0, current.state.toolsInFlight - 1);
        current.state.lastToolAt = Date.now();
        if (acts) current.state.acting = Math.max(0, current.state.acting - 1);
        // acting 을 내리는 것과 같은 순간에 acted 를 세운다(그 사이 소식 사본을 남길지 보는 쪽이 '대답 없음'으로 읽지 않게).
        if (acts && result && !result.isError) {
          current.state.acted = true;
          current.state.refused?.delete(name);
          // post 로 말했으면 거절된 일도 그 말로 알렸다고 본다.
          if (name === "post") { current.state.answeredAt ??= Date.now(); current.state.refused = undefined; }
        } else if (acts && result?.isError) {
          (current.state.refused ??= new Set()).add(name);
          // 0.5.0: 이미 답한 턴의 끝 글은 대표에게 가지 않는다. '예약했어요'라고 답한 뒤 예약이 거절되면 그 말을 바로잡을 길은 post 뿐이다.
          if (current.state.answeredAt !== null) result = { ...result, text: `${result.text}\n${REFUSED_AFTER_ANSWER}` };
        }
      }
      this.noteSecretaryTool(member.id, name, args, false);
    }
    if (current) {
      if (acts && result && !result.isError) result = this.afterDeed(member, current, name, args, result);
      this.scheduleTailCut(member.id);
      // 검토 뒤(engine-6): 도구가 도는 동안에는 소식 턴을 멈추지 않았다. 다 끝났는데 아직 대답 전이고 대표 글이 기다리면 지금 다시 본다.
      if (!current.state.acted && current.state.toolsInFlight === 0 && this.port.knownRuntime(member.id)?.turn === current.turn) {
        const fresh = this.store.getMember(member.id);
        if (fresh) this.secretaryBusy(fresh, this.port.runtime(member.id), this.store.listPending(member.id));
      }
    }
    return result;
  }

  // ---- 0.3.1(R1): 비서가 지금 하는 일(대표 글 답 상태의 doing·slow, plan-reading-reanswer (1)·ux-design S2·S3·S5) ----
  /** 비서마다 지금 턴의 활동 하나(메모리). */
  readonly secretaryActivity = new Map<string, SecretaryActivity>();

  /**
   * 비서의 일하는 턴을 열었다(noteTurnStart). 앞 턴의 표는 버리고 새로 연다. Claude·Codex 는 턴 시작이 곧 모델 호출이라 thinking 으로 열고,
   * Gemini(agy)는 PreInvocation 훅 기록을 읽어 처음 본 때 thinking 이 된다(geminiHookPollMs 마다, 이 턴 동안만). 준비 턴은 대표 글이 없어 열지 않는다.
   */
  beginSecretaryActivity(member: Member, turn: SecretaryTurn): void {
    this.endSecretaryActivity(member.id);
    if (this.port.closed() || turn.kind !== "work" || member.kind === "secretary" && (!turn.secretary || turn.secretary.prep)) return;
    const gemini = member.cli === "gemini";
    const entry: SecretaryActivity = { turn, doing: null, thinking: !gemini, invokedAt: null, lastAt: Date.now(), inFlight: 0, watch: null, poll: null, slowTimer: null, emitTimer: null, lastEmit: 0 };
    this.secretaryActivity.set(member.id, entry);
    if (gemini) {
      const dir = geminiHookEventsDir(this.config.home);
      entry.watch = geminiTurnWatch(dir, member.id);
      if (entry.watch && this.chat.geminiHookPollMs > 0) {
        entry.poll = setInterval(() => this.readSecretaryInvocations(member.id, entry, dir), this.chat.geminiHookPollMs);
        (entry.poll as { unref?: () => void }).unref?.();
      }
    }
    this.scheduleSecretarySlow(member.id, entry);
  }

  /** 비서 턴이 끝났다(턴 끝 사건). 그 턴의 활동을 지운다(같은 턴의 것만, only 를 주면 그것일 때만). */
  endSecretaryActivity(memberId: string, only?: SecretaryActivity): void {
    const entry = this.secretaryActivity.get(memberId);
    if (!entry || (only && entry !== only)) return;
    if (entry.poll) clearInterval(entry.poll);
    if (entry.slowTimer) clearTimeout(entry.slowTimer);
    if (entry.emitTimer) clearTimeout(entry.emitTimer);
    entry.poll = entry.slowTimer = entry.emitTimer = null;
    this.secretaryActivity.delete(memberId);
  }

  /** 지금 이 비서 턴의 활동(턴이 바뀌었거나 끝났으면 지우고 null). */
  private liveSecretaryActivity(memberId: string): SecretaryActivity | null {
    const entry = this.secretaryActivity.get(memberId);
    if (!entry) return null;
    if (this.port.closed() || this.port.knownRuntime(memberId)?.turn !== entry.turn) { this.endSecretaryActivity(memberId, entry); return null; }
    return entry;
  }

  /** 앱에 보이는 값(하는 일·오래 걸림). 바뀌었을 때만 대표 글 사건을 낸다. */
  private secretaryActivityKey(entry: SecretaryActivity): string {
    return `${entry.doing ?? (entry.thinking ? "thinking" : "")}|${this.secretarySlow(entry) ? "slow" : ""}`;
  }

  /** 오래 걸림: 도는 도구 호출이 없고 마지막 활동 뒤 slowMs 가 지났다(0 이면 끈다). */
  private secretarySlow(entry: SecretaryActivity): boolean {
    return this.chat.slowMs > 0 && entry.inFlight === 0 && Date.now() - entry.lastAt >= this.chat.slowMs;
  }

  /** 비서 도구의 머리(start)·끝. 머리면 그 도구의 하는 일을 적는다(post 는 답이라 바꾸지 않는다). 둘 다 활동으로 센다. */
  private noteSecretaryTool(memberId: string, name: string, args: Record<string, unknown>, start: boolean): void {
    const entry = this.liveSecretaryActivity(memberId);
    if (!entry) return;
    const before = this.secretaryActivityKey(entry);
    entry.lastAt = Date.now();
    entry.inFlight = Math.max(0, entry.inFlight + (start ? 1 : -1));
    if (start) {
      // rule(list)·post(report_id)·schedule(list)·remember(list) 는 보기만 한다(진행판 보기와 같은 '확인하는 중').
      const doing = (LISTS.has(name) && args.action === "list") || (name === "post" && args.report_id !== undefined) ? "checking" : SECRETARY_DOING[name];
      if (doing) entry.doing = doing;
    }
    this.scheduleSecretarySlow(memberId, entry);
    if (this.secretaryActivityKey(entry) !== before) this.bumpSecretaryActivity(memberId, entry);
  }

  /** 0.4.0: 본사 비서가 IAMCEO 도구 밖에서 일했다(명령·파일). 비서와 달리 일을 직접 하므로 이것도 활동으로 센다. */
  noteHqWork(memberId: string): void {
    const entry = this.liveSecretaryActivity(memberId);
    if (!entry) return;
    const before = this.secretaryActivityKey(entry);
    entry.lastAt = Date.now();
    this.scheduleSecretarySlow(memberId, entry);
    if (this.secretaryActivityKey(entry) !== before) this.bumpSecretaryActivity(memberId, entry);
  }

  /** Gemini 비서: 이 턴 뒤에 덧붙은 agy 훅 기록에서 모델 호출(PreInvocation, 맨 /compact 아님)을 찾는다. 찾으면 thinking·활동. */
  private readSecretaryInvocations(memberId: string, entry: SecretaryActivity, dir: string): void {
    if (this.secretaryActivity.get(memberId) !== entry || !this.liveSecretaryActivity(memberId) || !entry.watch) return;
    if (!hookEventsTrusted(dir, memberId)) return;
    const records: GeminiHookRecord[] = [];
    try {
      for (let pass = 0; pass < 8; pass++) {
        const read = entry.watch.reader.read();
        records.push(...read.records);
        if (!read.records.length && !read.invalid) break;
      }
    } catch { return; }
    const invocations = records.filter(record => record.event === "PreInvocation" && !record.compact);
    if (!invocations.length) return;
    const before = this.secretaryActivityKey(entry);
    entry.thinking = true;
    entry.invokedAt = Math.max(entry.invokedAt ?? 0, ...invocations.map(record => Number.isFinite(record.at) ? record.at : Date.now()));
    entry.lastAt = Date.now();
    this.scheduleSecretarySlow(memberId, entry);
    if (this.secretaryActivityKey(entry) !== before) this.bumpSecretaryActivity(memberId, entry);
  }

  /** 마지막 활동 뒤 slowMs 가 지나면 답 상태를 다시 본다(slow 가 켜진다). */
  private scheduleSecretarySlow(memberId: string, entry: SecretaryActivity): void {
    if (entry.slowTimer) clearTimeout(entry.slowTimer);
    entry.slowTimer = null;
    if (this.port.closed() || this.chat.slowMs <= 0) return;
    entry.slowTimer = setTimeout(() => {
      entry.slowTimer = null;
      if (this.liveSecretaryActivity(memberId) === entry) this.bumpSecretaryActivity(memberId, entry);
    }, Math.max(entry.lastAt + this.chat.slowMs - Date.now(), 0) + 20);
    (entry.slowTimer as { unref?: () => void }).unref?.();
  }

  /** 대표 글의 답 상태를 다시 보게 한다(같은 비서는 doingEmitGapMs 에 한 번까지, critic C4). 같은 값이면 저장소가 내지 않는다. */
  private bumpSecretaryActivity(memberId: string, entry: SecretaryActivity): void {
    if (this.port.closed() || entry.emitTimer) return;
    const fire = () => {
      entry.emitTimer = null;
      if (this.port.closed() || this.secretaryActivity.get(memberId) !== entry) return;
      entry.lastEmit = Date.now();
      this.store.noteReplyActivity(memberId);
    };
    const wait = entry.lastEmit + this.chat.doingEmitGapMs - Date.now();
    if (wait <= 0) { fire(); return; }
    entry.emitTimer = setTimeout(fire, wait);
    (entry.emitTimer as { unref?: () => void }).unref?.();
  }

  /**
   * Store.messageReply 가 묻는다: 이 비서가 받은 글의 지금 실행(run)이 이 턴의 것이면 하는 일·오래 걸림. 실행이 이 턴을 연 뒤에 생겼어야 한다
   * (앞 턴의 실행·다른 턴이면 null: 앞 턴의 활동을 싣지 않는다).
   */
  secretaryReplyActivity(memberId: string, run: { runId: string; createdAt: string }): { doing: SecretaryDoing | null; slow: boolean } | null {
    const entry = this.secretaryActivity.get(memberId);
    if (!entry || this.port.closed() || this.port.knownRuntime(memberId)?.turn !== entry.turn) return null;
    if (entry.turn.startedAt && run.createdAt < entry.turn.startedAt) return null;
    return { doing: entry.doing ?? (entry.thinking ? "thinking" : null), slow: this.secretarySlow(entry) };
  }

  /** 성공한 일을 적어 두고, 빠뜨린 약속 물음이나 답한 뒤에 한 일이 있으면 도구의 결과 끝에 알린다. */
  private afterDeed(member: Member, { turn, state }: { turn: SecretaryTurn; state: SecretaryTurnState }, name: string, args: Record<string, unknown>, result: AgentToolResult): AgentToolResult {
    try {
      const deed = deedOf(this.store, name, args, result.text);
      if (deed) (state.deeds ??= []).push({ deed, late: state.answeredAt !== null });
      // 함께 부른 도구가 도는 중이면 그것까지 끝난 뒤에 본다.
      if (state.toolsInFlight > 0 || turn.interrupted) return result;
      const told = this.tellLateDeeds(member, turn);
      const asked = name === "schedule" && args.action === "offer";
      const hint = state.hinted || asked ? null : promiseHint(this.store, member, turn.deliveries ?? [], state.answeredAt !== null);
      if (hint) { state.hinted = true; (state.refused ??= new Set()).add("schedule"); }
      if (asked) state.hinted = true;
      if (!told && !hint) return result;
      return { ...result, text: [hint ? result.text.replace(END_WITH_YES, "") : result.text, ...(told ? [`서버가 대표에게 알렸다: 「${told}」. 같은 말을 또 하지 않는다${hint ? "" : ". 할 일이 더 없으면 '네' 한 마디로 끝낸다"}`] : []), ...(hint ? [hint] : [])].join("\n") };
    } catch (e) { console.warn(`${member.id}: 비서가 한 일을 알리지 못했습니다:`, (e as Error).message); return result; }
  }

  /**
   * 이 턴에 한 일 가운데 대표가 듣지 못한 것을 남긴다. 턴 도중에는 이미 답했을 때만(아직이면 비서가 끝 글로 말한다), 턴이 끝날 때(ended)는 대표에게 간 글이 하나라도 있을 때 본다.
   * 아무 글도 없이 끝난 턴은 서버가 비서에게 답하라고 한 번 더 묻는다(requestMissingReport).
   */
  tellLateDeeds(member: Member, turn: SecretaryTurn, ended = false): string | null {
    const state = turn.secretary;
    if (!state?.deeds?.length || state.prep || !turn.startedAt || !ended && (state.answeredAt === null || this.port.secretaryOwnerUnanswered(member, turn))) return null;
    if (ended && !this.store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} AND at >= ? LIMIT 1`).get(member.projectId, member.id, turn.startedAt)) return null;
    const due = state.deeds.filter(({ deed, late }) => late || deed.schedule).map(({ deed }) => deed);
    state.deeds = [];
    return due.length ? tellDeeds(this.store, member, due, turn.startedAt, turn.deliveries) : null;
  }

  /** 0.3.1(C3): 비서가 request.reply 로 대표에게 답했다(flows/secretary.ts). */
  noteSecretaryAnswered(memberId: string): void {
    const current = this.secretaryTurn(memberId);
    if (!current) return;
    current.state.acted = true;
    current.state.answeredAt ??= Date.now();
    current.state.replied = true;
    this.scheduleTailCut(memberId);
  }

  /**
   * 0.3.1(C3 꼬리 끊기, T02): 비서가 이 턴에 이미 답했고(post·request.reply) tailCutMs 넘게 도구 호출이 없는데 새 대표 글·소식이 기다리면 그 턴을 멈춘다
   * (답은 이미 갔으니 잃는 것이 없다. agy 의 마무리 재시도·빈 생각이 다음 글을 몇십 초 묶었다). 때가 되면 다시 본다.
   * 3차 실측 N7(tailCutIdle): Gemini 비서는 기다리는 글이 없어도 끊는다(agy 의 '네' 호출 꼬리, idleTailCut). 끝 글이 대표 글의 답이거나(srv-2) 함께 온 소식을
   * 아직 다 전하지 않은(talk-8, 검토 r4-1) 턴은 끊지 않는다.
   */
  private scheduleTailCut(memberId: string): void {
    const tailMs = this.chat.tailCutMs;
    const current = this.secretaryTurn(memberId);
    if (!current || !current.state.answeredAt || tailMs <= 0 || this.port.closed()) return;
    const { turn, state } = current;
    const clear = () => { if (state.tailTimer) { clearTimeout(state.tailTimer); state.tailTimer = null; } };
    const member = this.store.getMember(memberId);
    if (!member || (!this.idleTailCut(member) && !this.store.listPending(memberId).some(d => d.wake))) return;
    // 검토 뒤(srv-2): 결재 카드·소식 post 는 대표 글의 답이 아니다. 대표 글에 아직 답하지 않았으면 끊지 않는다(끊으면 턴 끝 답이 버려지고 그 대표 글은 답 없이 남는다).
    // 3차 실측 N7·검토 r4-1: 함께 온 소식을 이 턴에 아직 다 전하지 않았으면 남은 소식은 뒤 post 나 끝 글이 전한다(talk-8, secretaryPostedFinal). 끊으면 사라진다.
    if (this.port.secretaryOwnerUnanswered(member, turn) || this.port.secretaryNewsUntold(member, turn)) { clear(); return; }
    const due = this.tailCutDue(memberId, turn, state);
    if (state.tailTimer) clearTimeout(state.tailTimer);
    state.tailTimer = setTimeout(() => {
      state.tailTimer = null;
      void this.cutSecretaryTail(memberId, turn).catch(e => console.warn(`${memberId}: 비서 턴의 꼬리를 끊지 못했습니다:`, (e as Error).message));
    }, Math.max(due - Date.now(), 1));
    (state.tailTimer as { unref?: () => void }).unref?.();
  }

  /**
   * 검토 뒤(engine-1): 꼬리를 끊어도 되는 때. 답(마지막 도구) 뒤 tailCutMs 가 지났고, 모델이 다음 도구를 만드는 왕복이 아니어야 한다.
   * - Gemini(agy) 이고 이 턴의 모델 호출(PreInvocation)을 본다: 답 뒤 새 모델 호출이 시작됐으면 그 호출 뒤 tailModelMs 까지 기다린다(그 사이 도구를 부르면 다시 잰다).
   * - 모델 호출 신호가 없으면(Claude·Codex, 훅 기록 없음) 마지막 도구 뒤 tailModelMs 까지 기다린다(다음 도구를 준비 중인지 볼 수 없다).
   * 재실측 문제 11: 기다리는 것이 있을 때 모델 왕복 창은 request.reply 로 답한 턴(그 요청 id 로 rule(decision)을 이어 부를 수 있다)과 답 뒤 다른 도구를 부른 턴에만
   * 둔다. post 로 답한 턴은 tailCutMs 에 끊는다: 12-21 실측 290번 가운데 답 뒤 다른 도구를 부른 것은 4번(post·board)뿐이었고, agy 는 post 0.05초 뒤 다음 모델
   * 호출을 시작해 8초 창이 늘 꼬리를 8초로 늘렸다.
   * 검토 r4-2: 기다리는 것이 없으면(꼬리 끊기 tailCutIdle) post 로 답한 턴도 창을 둔다. agy 는 답 뒤 다음 도구(board·rule·확인 post)를 만드는 데 모델 왕복이 한 번(3초 넘게)
   * 필요해, 1초에 끊으면 '잠깐 확인해 볼게요' 뒤의 일이 늘 잘렸다(그 도구가 시작돼야 켜지는 workAfterAnswer 로는 못 막는다). 1초 끊기는 대표 글·소식이 기다릴 때만이다.
   */
  private tailCutDue(memberId: string, turn: SecretaryTurn, state: SecretaryTurnState): number {
    const base = Math.max(state.lastToolAt, state.answeredAt ?? 0);
    const cut = base + this.chat.tailCutMs;
    const pending = this.store.listPending(memberId);
    // 3차 실측 N4: 대표 글이 기다리면 request.reply 턴도 창 없이 끊는다(맡긴 직후 '얼마나 걸려?'·'아 취소해'가 4.3~4.6초 뒤에 읽혔다. 대표 글이 rule 보다 먼저다).
    // 0.3.5: 대표 글이 기다리면 더 일찍 끊는다(tailCutOwnerMs). 모으기를 0.6초로 줄여 멈춤이 그 안에 끝나려면 1초를 기다릴 수 없다.
    if (pending.some(isOwnerChat)) return base + Math.min(this.chat.tailCutOwnerMs, this.chat.tailCutMs);
    // 0.5.0: 거절된 대답 도구를 아직 고쳐 부르지 않았다. 거절 글을 읽고 인자를 고치는 왕복은 보통 창(4초)을 넘기도 해서, 끊으면 '예약했어요'라는 말만 남고 예약은 없었다.
    if (state.refused?.size) return Math.max(cut, base + this.chat.tailFixMs);
    // 3차 실측 N7: 답한 뒤 다른 도구를 부른 턴(workAfterAnswer)도 request.reply 턴처럼 창을 둔다. 검토 r4-2: 기다리는 것이 없으면 늘 창을 둔다.
    if (pending.some(d => d.wake) && !state.replied && !state.workAfterAnswer) return cut;
    const entry = this.secretaryActivity.get(memberId);
    const invokedAt = entry && entry.turn === turn ? entry.invokedAt : null;
    if (invokedAt === null) return Math.max(cut, base + this.chat.tailModelMs);
    return invokedAt >= base ? Math.max(cut, invokedAt + this.chat.tailModelMs) : cut;
  }

  private async cutSecretaryTail(memberId: string, turn: SecretaryTurn): Promise<void> {
    const rt = this.port.knownRuntime(memberId);
    const state = turn.secretary;
    if (this.port.closed() || !rt || rt.turn !== turn || turn.interrupted || !state?.answeredAt || state.toolsInFlight > 0) return;
    // agy 훅 기록을 지금 한 번 더 읽는다(읽기 간격 사이에 시작한 모델 호출을 놓치지 않게).
    const entry = this.liveSecretaryActivity(memberId);
    if (entry?.watch) this.readSecretaryInvocations(memberId, entry, geminiHookEventsDir(this.config.home));
    if (Date.now() < this.tailCutDue(memberId, turn, state) - 10) { this.scheduleTailCut(memberId); return; }
    const member = this.store.getMember(memberId);
    const waiting = this.store.listPending(memberId).some(d => d.wake);
    if (!member || !this.secretaryChatOn(member) || (!waiting && !this.idleTailCut(member))) return;
    // 검토 뒤(srv-2): 그 사이 답이 아닌 post(결재 카드·소식)만 했고 대표 글에 아직 답하지 않았다. 턴 끝 글이 그 답이다.
    // 3차 실측 N7: 함께 온 소식을 아직 전하지 않았으면 끝 글이 그 소식이다(talk-8).
    if (this.port.secretaryOwnerUnanswered(member, turn) || this.port.secretaryNewsUntold(member, turn)) return;
    if (await this.stopSecretaryTurn(member, turn)) this.store.appendActivity(memberId, "system", textRef(waiting ? "activity.secretary_tail_cut" : "activity.secretary_tail_end"));
  }

  /**
   * 검토 r4-5: 기다리는 글이 없어도 꼬리를 끊는가(SECRETARY_CHAT.tailCutIdle). 고친 까닭(도구 답 뒤 '네'를 쓰려고 모델을 한 번 더 부르는 꼬리)은 agy 실측이라
   * Gemini 비서에만 건다. Claude·Codex 는 멈출 때마다 대화 기록에 사용자 중단이 남고 그 영향을 재지 않았다(기다리는 글이 있을 때만 끊는 예전 그대로).
   */
  private idleTailCut(member: Pick<Member, "cli">): boolean {
    return this.chat.tailCutIdle && member.cli === "gemini";
  }

  /**
   * 비서의 지금 턴을 멈춘다(꼬리 끊기·소식 턴 다시 묶기). 안전하지 않으면(승인 창·압축·직접 조작 등) 멈추지 않고 false. 멈춘 실행에는 보고 보완을 묻지 않는다.
   * 멈춘 턴의 끝 글은 버려진다(onTurnEnd 의 interrupted). 멈추지 못한 것이 확정이면 false.
   */
  async stopSecretaryTurn(member: Member, turn: SecretaryTurn): Promise<boolean> {
    if (this.port.interjects(this.port.runnerFor(member)) || this.port.turnStopBlocker(member) !== null) return false;
    const rt = this.port.runtime(member.id);
    if (rt.turn !== turn) return false;
    const runs = this.store.listPendingExecutions().filter(run => run.memberId === member.id).map(run => run.runId);
    return this.port.stoppingRuns(runs, () => this.port.interruptTurn(member.id, "secretary")).then(() => true, e => !this.port.stopRefused(e));
  }

  /**
   * 0.3.1(C2·C3): 일하는 중인 비서에게 새 전달이 줄 섰다(펌프의 isBusy 갈래).
   * - 소식만 받은 턴이고 아직 대답 도구를 부르지 않았는데 대표 글이 왔으면: 그 턴을 멈추고 대표 글 + 그 소식을 한 봉투로 다시 넣는다(T09, restartNewsTurn).
   * - 재실측 문제 8: 대표 글 턴도 아직 대답 도구 전이면 새 대표 글이 올 때 멈추고 앞 대표 글(+ 같은 턴의 소식) + 새 글을 한 봉투로 다시 넣는다(restartOwnerTurn).
   * - 재실측 문제 14: 준비 턴 도중 대표 글이 오면 준비 턴을 멈추고 대표 글을 곧바로 넣는다(준비 턴 글은 대표에게 남지 않는다).
   * - 이미 답한 턴이면 꼬리 끊기를 잰다(T02).
   */
  secretaryBusy(member: Member, rt: SecretarySession, pending: readonly Delivery[]): void {
    const turn = rt.turn;
    if (!turn || turn.kind !== "work" || !turn.secretary || turn.interrupted || !this.secretaryChatOn(member)) return;
    const state = turn.secretary;
    if (state.prep) {
      if (!state.restarting && pending.some(isOwnerChat)) {
        state.restarting = true;
        void this.stopPrepTurn(member, turn).catch(e => console.warn(`${member.name}: 준비 턴을 멈추지 못했습니다:`, (e as Error).message));
      }
      return;
    }
    // 검토 뒤(engine-6): 도구가 도는 중이면(post 가 글을 이미 만들었을 수 있다) 멈추지 않는다. 도구가 끝나면 trackSecretaryTool 이 다시 본다.
    // 0.5.0: 빌린 AI 가 하던 답은 마치게 둔다. 멈추고 새 말과 묶으면 앞 물음까지 한도가 풀릴 때까지 답을 받지 못한다.
    const kind = !this.port.leavingAi(member.projectId) && !state.acted && state.acting === 0 && state.toolsInFlight === 0 && !state.restarting ? this.restartKind(turn, pending) : null;
    if (kind) {
      state.restarting = true;
      void this.restartSecretaryTurn(member, turn, kind).catch(e => console.warn(`${member.name}: 비서 턴을 다시 묶지 못했습니다:`, (e as Error).message));
      return;
    }
    this.scheduleTailCut(member.id);
  }

  /**
   * 대답 도구 전의 비서 턴을 다시 묶을 갈래. 새 대표 글(이 턴에 실리지 않은 것)이 기다려야 한다.
   * - news: 소식만 받은 턴(restartNewsTurn).
   * - owner(재실측 문제 8): 깨우는 전달이 대표 글(과 소식)뿐인 턴(restartOwnerTurn). 다른 깨우는 글(보고 보완·결재 답 등)이 섞인 턴은 다시 넣는 길이 없어 묶지 않는다.
   *   한 대표 글은 restartOwnerMax 번까지만 다시 묶는다(대표가 쉬지 않고 이어 써도 첫 글의 답이 끝없이 밀리지 않게).
   */
  private restartKind(turn: SecretaryTurn, pending: readonly Delivery[]): "news" | "owner" | null {
    const deliveries = turn.deliveries ?? [];
    const inTurn = new Set(deliveries.filter(isOwnerChat).map(d => d.refId));
    if (!pending.some(d => isOwnerChat(d) && !inTurn.has(d.refId))) return null;
    const newsOnly = deliveries.some(d => d.kind === "news") && !deliveries.some(d => d.wake && d.kind !== "news");
    if (newsOnly) return this.chat.restartNewsTurn ? "news" : null;
    const wake = deliveries.filter(d => d.wake);
    if (!this.chat.restartOwnerTurn || !wake.some(isOwnerChat) || !wake.every(d => isOwnerChat(d) || d.kind === "news")) return null;
    if (wake.some(d => isOwnerChat(d) && (this.ownerRestarts.get(d.refId!) ?? 0) >= this.chat.restartOwnerMax)) return null;
    return "owner";
  }

  /** 재실측 문제 8: 대표 글마다 다시 묶은 횟수(메모리, restartOwnerMax). 오래된 것부터 버린다. */
  private readonly ownerRestarts = new Map<string, number>();

  /**
   * 0.3.1(C2, T09)·재실측 문제 8: 대답 도구 전의 비서 턴을 멈추고, 그 턴의 소식(과 owner 갈래면 대표 글)을 사본으로 다시 줄 세워 새 대표 글과 한 봉투로 넣는다
   * (대표 말에 먼저 답하고 소식은 끝에 한 줄). 소식 사본은 그 소식 창이 사본을 가리키게 한다(겹침 막기·결재 잇기가 그 항목을 본다). 대표 글 사본은 같은 글을
   * 가리키는 전달이라 답 상태(Store.messageReply)가 다시 넣은 봉투를 본다(펌프가 글 시각 차례로 싣는다). 멈추지 못한 것이 확정이면 사본을 거두고 되돌린다.
   */
  private async restartSecretaryTurn(member: Member, turn: SecretaryTurn, kind: "news" | "owner"): Promise<void> {
    const state = turn.secretary;
    if (!state) return;
    const book = secretaryBook(this.store);
    // 0.4.0: 아침 브리핑은 사본을 만들지 않는다. 비서가 쉬면 새 사실로 다시 넣는다(openers.ts turnEnded).
    const news = (turn.deliveries ?? []).filter(d => d.kind === "news" && !openers(this.store).isBriefing(d.id));
    const owners = kind === "owner" ? (turn.deliveries ?? []).filter(d => d.wake && isOwnerChat(d)) : [];
    if (this.port.turnStopBlocker(member) !== null) { state.restarting = false; return; }
    state.newsCopies = this.store.transaction(() => [
      ...news.map(d => {
        const copy = this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "news", wake: true, text: d.text });
        book.moveDelivery(d.id, copy.id);
        return { from: d.id, copy: copy.id };
      }),
      ...owners.map(d => {
        const copy = this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "user_message", wake: true, text: d.text, refType: "message", refId: d.refId });
        return { from: d.id, copy: copy.id, refId: d.refId! };
      }),
    ]);
    const answered = () => state.acted || state.acting > 0;
    // 멈추기 전에 턴 상태를 다시 본다(그 사이 비서가 대답 도구를 불렀으면 줄 세운다).
    if (!answered() && this.port.runtime(member.id).turn === turn) await this.stopSecretaryTurn(member, turn);
    // 검토 뒤(engine-2·engine-6): 사본을 남길지는 멈춤 RPC 의 결과가 아니라 그 턴이 '멈춤 표시를 단 채 끝나는가(끝 글을 버린다)'와 '그 턴에서 대답했는가'로 정한다.
    // - 멈춤 RPC 를 기다리는 동안 core 의 턴 끝이 먼저 처리되면 그 턴은 멈춤 표시 때문에 끝 글(답)을 버린 채 끝나고 RPC 는 no_turn 으로 실패한다: 사본을 남긴다.
    // - 멈춤을 기다리는 동안 post 가 서버에 닿았으면(도는 대답 도구 포함) 이미 답했다: 거둔다(같은 말을 두 번 하지 않게).
    // - 멈춤이 불확실해(uncertain·not_stopped) 턴이 계속 돌면 판단을 그 턴 끝(onTurnEnd → settleNewsCopies)으로 미룬다.
    if (turn.interrupted && !answered()) {
      this.store.appendActivity(member.id, "system", textRef(kind === "owner" ? "activity.secretary_owner_restart" : "activity.secretary_news_restart"));
      for (const d of owners) {
        const count = (this.ownerRestarts.get(d.refId!) ?? 0) + 1;
        this.ownerRestarts.delete(d.refId!);
        this.ownerRestarts.set(d.refId!, count);
        while (this.ownerRestarts.size > 500) this.ownerRestarts.delete(this.ownerRestarts.keys().next().value!);
      }
      if (this.port.runtime(member.id).turn !== turn) state.newsCopies = null;
      return;
    }
    this.withdrawNewsCopies(turn, answered() ? "비서가 그 턴에서 이미 대답해 다시 묶지 않았습니다" : "비서 턴을 멈추지 못해 다시 묶지 않았습니다");
    if (this.port.runtime(member.id).turn === turn && !answered()) state.restarting = false;
  }

  /** 재실측 문제 14: 준비 턴을 멈춘다(사본 없음: 준비 턴 글은 다시 넣지 않는다). 멈추지 못했으면 준비 턴이 끝난 뒤 대표 글이 나간다. */
  private async stopPrepTurn(member: Member, turn: SecretaryTurn): Promise<void> {
    if (this.port.turnStopBlocker(member) === null && this.port.runtime(member.id).turn === turn && await this.stopSecretaryTurn(member, turn)) {
      this.store.appendActivity(member.id, "system", textRef("activity.secretary_prep_stop"));
      return;
    }
    if (this.port.runtime(member.id).turn === turn && turn.secretary) turn.secretary.restarting = false;
  }

  /**
   * 검토 뒤(engine-2·engine-6): 다시 묶기의 사본을 그 턴이 끝날 때 정한다(onTurnEnd, rt.turn 을 비운 직후·펌프 전). 그 턴에서 비서가 대답했거나(acted·도는 대답 도구)
   * 멈춤 표시 없이 끝났으면(끝 글로 답했다) 아직 줄에 있는 사본을 거둔다. 멈춤 표시를 단 채 대답 없이 끝났으면 사본을 남긴다(새 대표 글과 한 봉투로 들어간다).
   */
  settleNewsCopies(turn: SecretaryTurn | null): void {
    const state = turn?.secretary;
    if (!state?.newsCopies?.length) return;
    if (state.acted || state.acting > 0 || !turn!.interrupted) this.withdrawNewsCopies(turn!, "비서가 그 턴에서 이미 대답해 다시 넣지 않았습니다");
    else state.newsCopies = null;
  }

  /**
   * 다시 묶기 사본 가운데 아직 줄에 있는 것을 거둔다. 소식 사본은 실패로 닫고 소식 창을 원본 전달로 되돌린다. 대표 글 사본은 지운다(실패로 남기면 그 글의 답 상태가
   * 마지막 전달인 그 사본을 봐 '답함'이 사라진다: Store.ownerDelivery). 이미 봉투에 든 사본은 건드리지 않는다.
   */
  private withdrawNewsCopies(turn: SecretaryTurn, note: string): void {
    const copies = turn.secretary?.newsCopies;
    if (!copies?.length) return;
    turn.secretary!.newsCopies = null;
    const book = secretaryBook(this.store);
    this.store.transaction(() => {
      for (const { from, copy, refId } of copies) {
        if (refId) { if (["queued", "held"].includes(this.store.getDelivery(copy)?.status ?? "")) this.store.cancelPendingFor("message", refId); }
        else if (this.store.withdrawQueued(copy, note)) book.moveDelivery(copy, from);
      }
    });
  }

  /**
   * 0.3.1(C6): 이 비서의 지금 세션에 '이어받기'를 아직 싣지 않았는가. 세션 세대마다(새 세션·CLI 바꿈) 표시가 새로 시작하고, 세션 id 가 바뀌면(세션을 잃고
   * 새로 열림, Gemini 대화가 바뀜) 다시 싣는다. 모드를 다시 켜면 표시를 지운다(resetSecretaryHandover: 꺼진 동안의 대표↔총괄 대화를 이어받게).
   * 0.5.0: 찾기를 끈 판만 이렇게 본다. 켠 판은 server/secretary-handover.ts 다.
   */
  private handoverDue(member: Member): boolean {
    let marker: { sessionId?: string | null } | undefined;
    try { marker = this.store.getContextState(member.id)?.baseline?.secretaryHandover as { sessionId?: string | null } | undefined; } catch { return false; }
    if (!marker) return true;
    return !!marker.sessionId && !!member.sessionId && marker.sessionId !== member.sessionId;
  }

  /** 압축이 끝났다: 다음 봉투에 판 요약을 다 싣는다. 찾기를 켠 판은 앞 대화도 요약 속에서 흐려지고 Gemini 에는 무엇을 남길지 전할 수 없어 이어받기도 한 번 더 싣는다. */
  noteCompacted(memberId: string): void {
    this.forgetDigestKey(memberId);
    if (v040On(this.store.db, "recall")) handoverSqueezed(this.store, memberId);
  }

  /**
   * 0.5.0: 이어 연 줄 알았던 Gemini 대화가 새 대화였다(실행기는 첫 글이 들어간 뒤에야 안다). 그 글에 이어받기가 실려 있었으면 할 일이 없다.
   * 실리지 않았으면 답하기 전일 때 그 턴을 멈추고 이어받기를 붙여 다시 넣고, 이미 답했으면 다음 봉투에 그 사실과 함께 싣는다. member 는 새 대화 id 를 가진 명부다.
   */
  conversationReplaced(member: Member): void {
    this.forgetDigestKey(member.id);
    const run = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    if (!handoverMissed(this.store, member, run?.runId ?? null)) return;
    const turn = this.port.knownRuntime(member.id)?.turn ?? null, state = turn?.secretary;
    if (!turn || !state || state.prep || turn.interrupted) return;
    if (!(turn.deliveries ?? []).some(d => d.wake && (isOwnerChat(d) || d.kind === "news"))) return;
    void this.askAgain(member, turn).catch(e => console.warn(`${member.name}: 이어받기를 붙여 다시 넣지 못했습니다:`, (e as Error).message));
  }
  /** 막 넣은 턴은 잠깐 멈출 수 없다(수신 확인 중). 조금씩 기다렸다 멈추고, 그 사이 답했거나 끝내 멈추지 못했으면 다음 봉투가 바로잡게 한다. */
  private async askAgain(member: Member, turn: SecretaryTurn): Promise<void> {
    const state = turn.secretary!, live = () => !this.port.closed() && this.port.knownRuntime(member.id)?.turn === turn && !state.acted && state.acting === 0;
    for (let i = 0; i < 100 && live() && (state.restarting || this.port.turnStopBlocker(member) !== null); i++) await Bun.sleep(100);
    if (live() && !state.restarting) { state.restarting = true; await this.restartSecretaryTurn(member, turn, "owner"); }
    if (!turn.interrupted && !this.port.closed()) handoverLate(this.store, this.store.requireMember(member.id));
  }

  /** 찾기를 끈 판: 이어받기를 실었다고 적는다(세션 id 를 아직 모르면 null, 알게 되면 고쳐 적는다). */
  private markHandover(member: Member): void {
    try {
      this.store.transaction(() => {
        const state = this.store.ensureContextState(member.id);
        const marker = state.baseline?.secretaryHandover as { sessionId?: string | null } | undefined;
        if (marker && (marker.sessionId ?? null) === (member.sessionId ?? null)) return;
        this.store.saveContextState({ ...state, baseline: { ...(state.baseline ?? {}), secretaryHandover: { sessionId: member.sessionId ?? null } } });
      });
    } catch (e) { console.warn(`${member.id}: 이어받기 표시를 적지 못했습니다:`, (e as Error).message); }
  }

  /** 0.3.1(C6): 모드를 다시 켰다. 다음 봉투에 이어받기를 싣고 판 요약을 다 싣는다. */
  resetSecretaryHandover(memberId: string): void {
    this.secretaryDigestKeys.delete(memberId);
    try { handoverForget(this.store, memberId); }
    catch (e) { console.warn(`${memberId}: 이어받기 표시를 지우지 못했습니다:`, (e as Error).message); }
  }

  /**
   * 0.3.1(C3·C6): 비서 봉투 맨 앞에 붙일 서버 덩어리. 새 세션이면 이어받기, 늘 판 요약(앞 봉투와 같으면 '앞과 같음'). commit 은 봉투를 넣은 뒤에 부른다
   * (넣지 못한 봉투의 요약을 '앞'으로 치지 않게).
   * 0.5.0: 이어받기의 앞 대화(talk)는 새 말 바로 앞에 따로 붙인다. sent 는 봉투를 넣기 직전에 그 실행 번호로 부른다. 준비 턴(prep)에는 이어받을 것이 있을 때만 붙이고 없으면 null 이다.
   */
  secretaryPreface(member: Member, deliveries: readonly Delivery[], prep = false): EnvelopePreface | null {
    const now = Date.now();
    const generation = this.store.memberRevisions(member.id).sessionGeneration;
    const remember = (key: string) => { this.secretaryDigestKeys.set(member.id, { generation, sessionId: member.sessionId ?? null, key }); };
    if (v040On(this.store.db, "recall")) {
      let need: HandoverNeed | null = null;
      try { need = handoverNeed(this.store, member, runId => this.port.traceRun(member, runId)); }
      catch (e) { console.warn(`${member.id}: 이어받기 표시를 읽지 못했습니다:`, (e as Error).message); }
      if (need) {
        // 이 봉투에 실리거나 아직 줄에 있는 대표 글은 앞 대화에서 뺀다(두 번 보인다).
        const exclude = new Set([...deliveries, ...this.store.listPending(member.id)].filter(isOwnerChat).map(d => d.refId!));
        const carry = carryText(this.store, member, { exclude, ...need, window: this.port.contextWindow(member), prep, now });
        const sent = (runId: string) => handoverSent(this.store, member, runId, need);
        if (carry) return { text: cleanText(carry.lead), talk: cleanText(carry.talk), commit: () => remember(carry.digestKey), sent };
        if (prep) return null;
        const digest = boardDigest(this.store, member, now);
        return { text: cleanText(digest.text), talk: null, commit: () => remember(digest.key), sent };
      }
    }
    if (prep) return null;
    const parts: string[] = [], old = !v040On(this.store.db, "recall"), handover = old && this.handoverDue(member);
    if (handover) {
      const text = handoverText(this.store, member, new Set(deliveries.filter(isOwnerChat).map(d => d.refId!)));
      if (text) parts.push(text);
    }
    const digest = boardDigest(this.store, member, now);
    const last = this.secretaryDigestKeys.get(member.id);
    const same = !handover && !!last && last.generation === generation && last.sessionId === (member.sessionId ?? null) && last.key === digest.key;
    parts.push(same ? digest.same : digest.text);
    return {
      text: cleanText(parts.join("\n\n")), talk: null,
      commit: () => { remember(digest.key); if (old) this.markHandover(this.store.getMember(member.id) ?? member); },
      sent: () => {},
    };
  }

  /**
   * 0.3.1(C3 준비 턴, 설정 상수 prepTurn)·재실측 문제 14: 방금 띄운 Gemini 비서에 보이지 않는 준비 턴 하나를 넣을 때인가(띄울 때마다 한 번, Runtime.secretaryPrepDue).
   * agy 는 새 프로세스의 첫 입력을 받기까지 약 6초가 걸린다(모드 켬·모델 바꿈·다시 켬마다). 대표 첫 글 전에 그 비용을 치러 둔다.
   * 깨우는 글(대표 글·소식 등)이 이미 기다리면 넣지 않는다: 그 글이 첫 입력 비용을 치르고, 준비 턴이 앞서면 그만큼 늦어진다.
   */
  takeSecretaryPrep(member: Member, rt: SecretarySession): boolean {
    if (!rt.secretaryPrepDue) return false;
    rt.secretaryPrepDue = false;
    if (!this.secretaryPrepWanted(member) || this.store.listPending(member.id).some(d => d.wake)) return false;
    this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", wake: true, text: PREP_TURN_TEXT });
    return true;
  }

  /**
   * 재실측 문제 14: 준비 턴을 쓰는 비서인가(설정 상수 prepTurn, Gemini, 모드 켜짐).
   * 0.4.0: Claude·Codex 에는 일부러 넣지 않는다. 준비 턴은 agy 가 새 프로세스의 첫 입력을 받는 데 쓰는 약 6초를 미리 치르는 것인데, 그 둘에서 그런 시간은
   * 잰 적이 없고(12-21 Claude 비서의 첫 답은 준비 턴 없이 평균 8.6초) 띄울 때마다 입력 약 15k 토큰만 쓴다. 비서를 켤 때·서버를 다시 띄울 때 세션을 미리 여는 것은 세 AI 가 같다.
   */
  private secretaryPrepWanted(member: Pick<Member, "kind" | "cli" | "projectId">): boolean {
    return this.chat.prepTurn && member.kind === "secretary" && member.cli === "gemini" && this.secretaryChatOn(member);
  }

  /**
   * 재실측 문제 14: 비서를 새로 띄웠다(applyStarted, 다시 붙은 것 아님). 기다리는 깨우는 글이 없으면 준비 턴 차례를 세우고 펌프를 한 번 민다
   * (모드 켬·모델 바꿈은 깨우는 글 없이 띄워 펌프가 돌지 않을 수 있다).
   */
  noteSecretaryLaunch(memberId: string): void {
    const member = this.store.getMember(memberId);
    if (!member || !this.secretaryPrepWanted(member)) return;
    if (this.store.listPending(memberId).some(d => d.wake)) return;
    this.port.runtime(memberId).secretaryPrepDue = true;
    setImmediate(() => { if (!this.port.closed()) void this.port.pump(memberId).catch(e => console.warn(`${memberId}: 준비 턴 펌프 실패:`, (e as Error).message)); });
  }

  /** 재실측 문제 14: 이 실행이 준비 턴만 실은 것인가(깨우는 전달이 모두 준비 턴 글). */
  prepOnlyRun(run: Pick<ExecutionJournal, "deliveryIds">): boolean {
    const wake = run.deliveryIds.map(id => this.store.getDelivery(id)).filter((d): d is Delivery => !!d && d.wake);
    return wake.length > 0 && wake.every(isPrepTurn);
  }

  /**
   * 재실측 문제 14: 비서의 마지막 턴이 준비 턴이었고(그 턴이 장애·사용 한도로 끊겼다) 지금 기다리는 깨우는 글이 그 이어가기 글(API_RESUME_TEXT·USAGE_RESUME_TEXT)뿐이면
   * 그 이어가기를 준비 턴으로 넣는다(끝 글을 남기지 않고 대답 도구를 막는다). 이어 할 일이 없는데 '다 끝났으면 결과만 post 하세요'가 대표 칸에 엉뚱한 글을 남길 수 있었다.
   */
  resumesPrep(member: Member, pending: readonly Delivery[]): boolean {
    const wake = pending.filter(d => d.wake);
    if (!wake.length || !wake.every(d => d.kind === "system" && (d.text === USAGE_RESUME_TEXT || d.text === API_RESUME_TEXT || d.text === PROVIDER_RESUME_TEXT))) return false;
    const last = this.store.lastWrittenExecution(member.id, this.store.memberRevisions(member.id).sessionGeneration);
    return !!last && this.prepOnlyRun(last);
  }

  /**
   * 재실측 문제 14: 아직 넣지 않은 준비 턴 글이 있는데 다른 깨우는 글(대표 글·소식 등)도 기다리면 준비 턴 글을 거둔다(그 글이 첫 입력 비용을 치른다). 거뒀으면 true.
   */
  dropSupersededPrep(memberId: string): boolean {
    const pending = this.store.listPending(memberId);
    const preps = pending.filter(isPrepTurn);
    if (!preps.length || !pending.some(d => d.wake && !isPrepTurn(d))) return false;
    let dropped = false;
    for (const d of preps) dropped = this.store.withdrawQueued(d.id, "다른 글이 먼저 와서 준비 턴을 넣지 않았습니다") || dropped;
    return dropped;
  }

  /**
   * 0.3.1(T11): 비서 턴이 오류로 끝났다(장애·한도가 아닌 오류). 그 턴에 이미 답했으면(post·request.reply·턴 끝 글) 활동에만 남기고 쉬는 중으로 둔다.
   * 0.5.0: 답하지 않은 대표 글이나 전하지 않은 소식이 남았으면 그것만 다시 넣는다. 답 전이면 같은 봉투를 한 번 다시 넣고(사본), 다시 넣은 턴도 오류면 대표 칸에 '비서가 답을 만들다 멈췄어요…'(원문은 활동에). 처리했으면 true.
   * 0.5.0: 계정이 그 모델을 못 쓰는 오류는 model-refusal.ts 가 먼저 맡는다. 이미 답한 턴만 여기로 온다.
   */
  onSecretaryTurnError(member: Member, errorText: string, turn: SecretaryTurn | null, posted: boolean): boolean {
    if (!this.secretaryChatOn(member)) return false;
    this.store.appendActivity(member.id, "error", textRef("activity.secretary_turn_error", { error: lastErrorParam(errorText) }));
    const since = turn?.startedAt ?? null;
    const answered = posted || (!!since && !!this.store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND ${NOT_AI_NOTICE} AND at >= ? LIMIT 1`).get(member.projectId, member.id, since));
    // 0.5.0: 글을 남겼어도 답하지 않은 대표 글이나 전하지 않은 소식이 있으면 그것만 다시 넣는다(결재 소식만 전하고 멈추면 대표의 질문이 답 없이 사라졌다).
    const ownerLeft = answered && this.port.secretaryOwnerUnanswered(member, turn), newsLeft = answered && this.port.secretaryNewsUntold(member, turn);
    if (answered && !ownerLeft && !newsLeft || turn?.secretary?.prep) {
      this.port.settle(member, true);
      return true;
    }
    const deliveries = (turn?.deliveries ?? []).filter(d => d.wake && (!answered || (d.kind === "news" ? newsLeft : ownerLeft && isOwnerChat(d))));
    const retried = deliveries.some(d => this.secretaryRetryCopies.has(d.id)) || !!turn?.secretary?.retry;
    if (deliveries.length && !retried && this.chat.errorRetries > 0) {
      const book = secretaryBook(this.store);
      this.store.transaction(() => {
        // 0.5.0: 답하기 전에 이미 맡기거나 남긴 일이 있으면 함께 적는다(같은 일을 두 번 하지 않게).
        const done = since && v040On(this.store.db, "recall") && deliveries.some(isOwnerChat) ? cutDeedsText(this.store, member.id, since) : null;
        if (done) this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", wake: false, text: done });
        for (const d of deliveries) {
          const copy = this.store.enqueue({ projectId: d.projectId, memberId: member.id, kind: d.kind, wake: true, text: d.text, refType: d.refType ?? null, refId: d.refId ?? null });
          if (d.kind === "news") book.moveDelivery(d.id, copy.id);
          // 검토 뒤(engine-3): 원본에 걸린 재시도 시각(턴 끝의 한도·인증 울타리)을 사본에도 옮긴다(곧바로 다시 보내지 않게).
          const fence = this.store.getDeliveryRetry(d.id);
          if (fence.nextAttemptAt && Date.parse(fence.nextAttemptAt) > Date.now()) this.store.patchDeliveryRetry(copy.id, { nextAttemptAt: fence.nextAttemptAt, retryScope: fence.retryScope, retryReason: fence.retryReason });
          this.secretaryRetryCopies.add(copy.id);
        }
      });
      this.store.appendActivity(member.id, "system", textRef("activity.secretary_turn_retry"));
      this.port.settle(member, true);
      return true;
    }
    this.store.patchMember(member.id, { status: "error", lastError: errorText });
    this.port.systemMessage(member.projectId, textRef("chat.secretary_turn_failed"), member);
    return true;
  }

  /** 이 대표 글 때문에 비서 턴을 다시 묶은 적이 있는가(restartSecretaryTurn). */
  ownerRestarted(messageId: string): boolean {
    return this.ownerRestarts.has(messageId);
  }

  /** T11: 오류 뒤 서버가 다시 넣은 전달(사본)인가. */
  retryCopy(deliveryId: string): boolean {
    return this.secretaryRetryCopies.has(deliveryId);
  }

  /** 이 비서에게 마지막으로 보낸 판 요약을 잊는다(다음 봉투에 다 싣는다). */
  forgetDigestKey(memberId: string): void {
    this.secretaryDigestKeys.delete(memberId);
  }

  /** 서버를 닫을 때: 소식 창 타이머와 비서마다 도는 활동(훅 기록 읽기·타이머)을 정리한다. */
  stop(): void {
    for (const { timer } of this.digestTimers.values()) clearTimeout(timer);
    this.digestTimers.clear();
    for (const memberId of [...this.secretaryActivity.keys()]) this.endSecretaryActivity(memberId);
  }
}
