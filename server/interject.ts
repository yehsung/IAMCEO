// S1(0.4.0): 일하는 중인 Claude 팀장에게 하던 일을 멈추지 않고 글을 전한다. 명세는 0.4.0 의 2-1, 전달 계약은 docs/spec.md 3.5.
//
// 흐름: 펌프가 바쁜 팀장을 만나면 markInterject 가 표시 파일을 둔다 → 도구가 끝날 때 PostToolBatch 훅(runner/interject-hook.ts)이 그 파일을 보고
// 서버에 묻는다(POST /agent/interject) → claimInterject 가 한 거래에서 글을 골라 봉투(channel 'hook')로 적고 준다 → 받은 것은 delivery-recovery.ts 가
// 그 팀장의 세션 기록에서 확인한다 → received 가 그 글을 도는 턴에 붙인다.
//
// 지키는 것
// - 두 번 들어가는 것보다 늦는 것을 고른다. 조금이라도 모르면 주지 않는다: 글은 줄에 남아 턴이 끝난 뒤 지금처럼 들어간다.
// - 훅으로 한 번 주었다가 받지 않은 것이 확인된 글은 다시 훅으로 주지 않는다(턴 끝의 터미널 입력으로).
// - 비서에게는 끼우지 않는다. Claude 만 한다. 끈 프로젝트에는 훅·표시 파일·지침이 없다.
// - orchestrator.ts 는 타입으로도 부르지 않는다. 필요한 것은 InterjectPort 로 받는다.
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Delivery, Member } from "../shared/types.ts";
import type { DeliveryRecovery } from "./delivery-recovery.ts";
import { REQUEST_AMEND_HEAD, REQUEST_HEAD, REQUEST_HOLD_HEAD } from "./delivery-text.ts";
import { flowOn } from "./project-flow.ts";
import { interjectFlagPath } from "./runner/interject-hook.ts";
import type { DeliveryBaseline, RunnerTerminalIdentity } from "./runner/types.ts";
import type { DeliveryDispatch } from "./service-contracts.ts";
import type { Store } from "./store.ts";

/** 한 번에 주는 본문의 합. 하나가 이보다 길면 턴 끝을 기다린다. */
export const INTERJECT_BODY_MAX = 8_000;
/** 머리말·표지까지 더한 전체. Claude 의 additionalContext 는 1만 자를 넘으면 앞부분과 파일 경로로 바뀌어 끝의 표지가 사라진다(실측). */
export const INTERJECT_WIRE_MAX = 10_000;
const INTERJECT_ITEMS_MAX = 20;
/** 급한 글은 하던 턴을 멈추는 길이 먼저다. 멈추기를 시작하지 않은 채 이만큼 지나도 줄에 있으면 멈추지 못한 것이다. */
const URGENT_WAIT_MS = 5_000;
/** 멈춤 키를 보내고 이만큼 지난 뒤에도 도구가 돌면 멈추지 않은 것이다. 글을 쓴 때가 아니라 키를 보낸 때부터 잰다: 오래 기다린 글에 '멈추고 지금 보내기'를 누를 수 있다. */
const URGENT_STOPPED_WAIT_MS = 15_000;
/** 대표의 말에서 온 글. 이런 글이 앞에서 턴 끝을 기다리면 뒤의 글을 먼저 끼우지 않는다: 옛 말이 나중에 들어가 새 지시로 읽힌다. */
const OWNER_WORDS: ReadonlySet<Delivery["kind"]> = new Set(["user_message", "answer", "request", "todo_done"]);
const CODE_CHARS = "abcdefghijkmnpqrstuvwxyz23456789";

/** 세션을 열 때마다 새로 만드는 코드. 지침(roles/parts/interject.md)과 넣는 글에 같은 값이 든다. */
export function newInterjectCode(): string {
  return Array.from(randomBytes(8), byte => CODE_CHARS[byte % CODE_CHARS.length]).join("");
}
export function interjectHead(code: string): string {
  return `[IAMCEO 중간 전달 ${code}] 하던 일은 이어서 하면서 아래 글을 반영하세요. 어긋나면 아래 글이 먼저입니다.`;
}

interface TurnContext { turn: { kind: string; deliveries?: Delivery[] } | null; direct: boolean }
export interface InterjectPort {
  store: Store;
  deliveryRecovery: DeliveryRecovery;
  /** $IAMCEO_HOME/run */
  runDir: string;
  closed(): boolean;
  runtime(memberId: string): TurnContext;
  /** 하던 턴에 지금 넣어도 안전한가(Orchestrator.turnStopBlocker). 안전하면 null. */
  blocker(member: Member): string | null;
  /**
   * 서버가 넣은 일하는 턴이 없다(blocker 의 no_turn). 뒤 작업이 끝났거나 다른 세션이 말을 걸어 Claude 가 스스로 연 턴도 그렇다: 그 턴에는 아직 끼우지도, 멈추고
   * 보내지도 못한다. blocker 와 달리 화면의 대기 사유도 부르므로 읽기만 한다.
   */
  turnless(member: Member): boolean;
  /**
   * 그 팀장의 도는 턴에 멈춤 키를 보낸 때(ms, 대표의 '중단'·급한 지시). 멈추지 않았으면 null. 멈추기가 아직 끝나지 않았거나 언제 보냈는지 모르면 Infinity 다:
   * 그때 글을 주면 멈춘 턴이 그 글을 받고 끝나 아무도 하지 않는다.
   */
  stopping(memberId: string): number | null;
  /** 지금 보낼 수 있는 줄(넣은 순서). 읽기만 한다. */
  sendable(memberId: string): Delivery[];
  /** 봉투의 신원과 기준선. 훅으로 줄 수 없는 실행기면 null. */
  envelope(member: Member): { identity: RunnerTerminalIdentity; baseline: DeliveryBaseline } | null;
  /** 장애·한도로 미뤄 둔 표시를 그 전달에서 지운다. */
  received(deliveryId: string): void;
  /** 곧 받은 것을 확인하게 한다. */
  check(): void;
}

export class Interjector {
  /** 총괄·PM 의 고치는 지시처럼 줄의 글만 보고는 모르는 것(메모리). 서버가 다시 뜨면 잊는다: 그 글은 턴 끝에 들어간다. */
  private readonly offered = new Set<string>();
  constructor(private readonly port: InterjectPort) {}

  /** 이 팀장에게 끼워 넣기를 쓰는가(설정·역할·CLI). 세션이 훅과 코드를 들고 떴는지는 codeOf 가 본다. */
  on(member: Pick<Member, "kind" | "cli" | "origin" | "projectId">): boolean {
    return member.cli === "claude" && member.origin === "runner" && (member.kind === "worker" || member.kind === "conductor") && flowOn(this.port.store, member.projectId, "interject");
  }
  /** 지금 떠 있는 세션의 코드. 없으면 훅·지침 없이 뜬 세션이라 끼우지 않는다. */
  codeOf(memberId: string): string | null { return this.port.store.getAppliedConfig(memberId)?.interject ?? null; }

  /**
   * 이 전달을 하던 턴에 끼워도 된다. 줄의 글만으로 알 수 없는 것에만 부른다: 대표 원문이 확인된 고치는 지시(team_assign 의 amends)와 급한 지시,
   * 추천안으로 먼저 진행 중인 카드에 대표가 다르게 고른 답(S2).
   */
  offer(delivery: Pick<Delivery, "id" | "memberId">): void {
    this.offered.add(delivery.id);
    if (this.offered.size > 1000) for (const id of this.offered) if (!this.pending(this.port.store.getDelivery(id))) this.offered.delete(id);
    this.markInterject(delivery.memberId);
  }

  private pending(d: Delivery | null | undefined): boolean { return !!d && (d.status === "queued" || d.status === "held"); }

  /** 하던 턴에 끼울 종류의 글인가(2-1 의 표). 그 밖의 결재 답·보고·알림·새 일은 턴 끝을 기다린다. */
  private wanted(d: Delivery, member: Member): boolean {
    if (!this.pending(d) || !d.wake) return false;
    if (this.offered.has(d.id)) return true;
    // 대표가 이 팀장을 골라 직접 쓴 글(rt.direct 와 같은 기준).
    if (d.kind === "user_message") return this.direct(d, member);
    // 비서가 넘긴 고치기(덧붙임)와 보류·다시 시작, 취소. 취소는 하던 턴을 멈추는 길이 먼저다(ready).
    if (d.kind === "request") return d.urgent || REQUEST_AMEND_HEAD.test(d.text) || REQUEST_HOLD_HEAD.test(d.text);
    // 총괄·PM 의 지시는 급한 것도 대표 원문이 확인된 것만 offer 로 온다.
    return false;
  }

  /**
   * 끼울 글(넣은 순서). 화면의 대기 사유(soon)도 부르므로 읽기만 하고, 글을 다시 그리는 길(store.getMessage)을 타지 않는다.
   * 뒤에 쓴 글이 먼저 들어가면 대표의 말 차례가 바뀐다. 그래서 길거나 줄 수 없는 글, 끼우지 않는 대표의 말(결재 답·새 요청·총괄에게 그냥 쓴 글)을 만나면 거기서 멈춘다.
   * 건너뛰는 것은 총괄의 새 일·보고·알림뿐이다. 취소(급한 request)만 다른 요청과 답을 앞지른다: 그 요청의 원래 글이 아직 줄에 있으면 취소도 기다린다.
   */
  private line(member: Member): Delivery[] {
    const out: Delivery[] = [], waiting: Delivery[] = [];
    for (const d of this.port.sendable(member.id)) {
      const wanted = this.wanted(d, member);
      if (!wanted && !(d.wake && OWNER_WORDS.has(d.kind))) continue;
      const fits = wanted && d.text.length <= INTERJECT_BODY_MAX && !this.port.store.listDispatchesFor(member.id, d.id).some(x => x.channel === "hook");
      (fits && (!waiting.length || this.cancels(d, waiting)) ? out : waiting).push(d);
    }
    return out;
  }

  /** 앞에 기다리는 글을 앞지를 수 있는 취소인가. */
  private cancels(d: Delivery, waiting: readonly Delivery[]): boolean {
    const request = d.kind === "request" && d.urgent ? REQUEST_HEAD.exec(d.text)?.[1] : undefined;
    return !!request && !waiting.some(w => REQUEST_HEAD.exec(w.text)?.[1] === request);
  }

  /**
   * 화면에 '지금 하는 작업 하나가 끝나면 읽어요'라고 보일 전달인가(store.ts rawDeliveryWait). 앱은 이런 글에만 '멈추고 지금 보내기'를 내놓는다.
   * 서버가 넣은 턴이 아니면 둘 다 되지 않으므로 아니다: 앱은 '하던 일이 끝나면 읽어요'라고 말한다.
   */
  soon(delivery: Delivery): boolean {
    const member = this.port.store.getMember(delivery.memberId);
    return !!member && this.on(member) && !!this.codeOf(member.id) && this.wanted(delivery, member) && this.line(member).some(d => d.id === delivery.id) && !this.port.turnless(member);
  }

  /** 지금 훅이 물으면 줄 글의 번호(빌드 줄이 기다림을 풀지 정할 때 쓴다). 아무것도 바꾸지 않는다. */
  readyNow(memberId: string): string[] {
    const member = this.port.store.getMember(memberId);
    return member && this.open(member) ? this.pick(member).map(d => d.id) : [];
  }

  /** 바쁜 팀장의 줄이 바뀔 때마다 부른다. 끼울 글이 있으면 표시 파일을 두고 없으면 지운다. 실패해도 전달은 막지 않는다. */
  markInterject(memberId: string): void {
    try {
      const member = this.port.store.getMember(memberId);
      if (member && this.on(member) && this.codeOf(memberId) && this.line(member).length) {
        const path = interjectFlagPath(this.port.runDir, memberId);
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(path, "", { mode: 0o600 });
      } else this.clear(memberId);
    } catch (e) { console.warn(`[interject] ${memberId}: 표시 파일을 고치지 못했습니다:`, (e as Error).message); }
  }
  clear(memberId: string): void {
    try { rmSync(interjectFlagPath(this.port.runDir, memberId), { force: true }); } catch { /* 없으면 그만 */ }
  }
  /** 설정이 바뀌었거나 서버가 다시 떴다. 끈 프로젝트의 표시 파일을 지워 바로 멈춘다. */
  sweep(): void {
    let names: string[] = [];
    try { names = readdirSync(join(this.port.runDir, "interject")); } catch { return; }
    for (const id of names) { const member = this.port.store.getMember(id); if (!member || !this.on(member)) this.clear(id); }
  }

  private open(member: Member): boolean {
    const { store } = this.port;
    if (this.port.closed() || !this.on(member) || !this.codeOf(member.id) || !member.sessionId || !member.paneId || member.status === "asleep" || member.status === "offline") return false;
    const project = store.requireProject(member.projectId);
    return !project.archived && project.runnerEnabled && this.port.blocker(member) === null;
  }

  private pick(member: Member): Delivery[] {
    const now = Date.now(), stopping = this.port.stopping(member.id), line = this.line(member);
    // 멈추는 중인 턴에는 넣지 않는다. 멈춤 키를 보낸 지 한참인데 도구가 또 돌았고 급한 글이 기다릴 때만 차례대로 넣는다.
    if (stopping !== null && (now - stopping < URGENT_STOPPED_WAIT_MS || !line.some(d => d.urgent))) return [];
    const out: Delivery[] = [];
    let size = 0;
    for (const d of line) {
      if (d.urgent && stopping === null && now - Date.parse(d.createdAt) < URGENT_WAIT_MS) break;
      if (this.port.deliveryRecovery.sourceRevision(d) === null || size + d.text.length > INTERJECT_BODY_MAX || out.length >= INTERJECT_ITEMS_MAX) break;
      size += d.text.length;
      out.push(d);
    }
    return out;
  }

  /** 훅이 물었다. 줄 글을 봉투로 적고 돌려준다. 줄 것이 없거나 하나라도 모르면 null(글은 줄에 그대로 남는다). */
  claimInterject(memberId: string, input: { sessionId: string; hookEvent: string }): string | null {
    const { store, deliveryRecovery } = this.port;
    let given: DeliveryDispatch | null = null;
    try {
      // 한 거래다: 두 요청이 겹쳐도 앞 봉투가 확인 중이면 blocker(receipt_check)가 뒤 요청을 비운다.
      given = store.transaction(() => {
        const member = store.getMember(memberId);
        if (input.hookEvent !== "PostToolBatch" || !member || member.sessionId !== input.sessionId || !this.open(member)) return null;
        const deliveries = this.pick(member);
        const basis = deliveries.length ? this.port.envelope(member) : null;
        if (!basis || basis.identity.sessionId !== member.sessionId || basis.identity.terminalId !== member.paneId || basis.identity.sessionGeneration !== store.memberRevisions(member.id).sessionGeneration) return null;
        const dispatch = deliveryRecovery.prepareDispatch(deliveries.map(d => d.id), basis.identity, basis.baseline, interjectHead(this.codeOf(member.id)!), "hook");
        if (dispatch.wireText.length > INTERJECT_WIRE_MAX) throw new Error("끼워 넣을 글이 1만 자를 넘습니다");
        store.updateDispatch(dispatch.dispatchId, "prepared", "write_started");
        const due = new Date(Date.now() + 1_000).toISOString();
        for (const d of deliveries) {
          store.setDeliveryStatus(d.id, "delivering", { attempt: true });
          const recovery = store.getDeliveryRecovery(d.id)!;
          store.updateDeliveryRecovery(d.id, recovery.version, { phase: "checking", reason: "inflight_unsettled", checkCount: 0, activeCheckMs: 0, lastCheckedAt: null, nextCheckAt: due });
        }
        return dispatch;
      });
    } catch (e) {
      // 거래가 통째로 되돌아갔다. 글은 줄에 남아 턴이 끝난 뒤 들어간다.
      console.warn(`[interject] ${memberId}: 하던 턴에 넣지 못했습니다:`, (e as Error).message);
      return null;
    }
    this.markInterject(memberId);
    if (given) this.port.check();
    return given?.wireText ?? null;
  }

  /**
   * 훅으로 준 글을 받은 것이 기록에서 확인됐다(delivery-recovery.ts, 같은 거래). 새 실행을 만들지 않고 도는 턴에 붙인다: 답 상태·보고 보완·요청 연결·
   * 항목 장부가 그 턴의 일로 본다. 턴이 이미 끝났으면 그 턴의 실행 기록에만 붙인다.
   */
  received(dispatch: DeliveryDispatch, deliveries: Delivery[]): void {
    const { store } = this.port, member = store.getMember(dispatch.memberId);
    if (!member || !deliveries.length) return;
    const run = store.carrierRun(member.id, dispatch.identity.sessionGeneration, dispatch.createdAt);
    if (run) store.appendExecutionDeliveries(run.runId, deliveries);
    const rt = this.port.runtime(member.id);
    if (rt.turn?.kind === "work" && (!run || run.phase !== "ended" && run.phase !== "interrupted")) {
      const known = new Set((rt.turn.deliveries ?? []).map(d => d.id));
      rt.turn.deliveries = [...(rt.turn.deliveries ?? []), ...deliveries.filter(d => !known.has(d.id))];
      if (deliveries.some(d => d.kind === "user_message" && this.direct(d, member))) rt.direct = true;
    }
    for (const d of deliveries) { this.offered.delete(d.id); this.port.received(d.id); }
  }
  private direct(d: Delivery, member: Member): boolean { return d.refType === "message" && !!d.refId && this.port.store.ownerWroteTo(d.refId, member.id); }
}
