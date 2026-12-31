// 0.3.0 비서 모드 2단계 흐름(.pumasi/secretary/SPEC-0.3.0.md S4·S5·S7).
// - S4 요청 추적판: 비서가 대표 글을 request 도구로 PM 에게 넘긴다(createRequest·cancelRequest). PM 의 team_assign 이 그 요청에 이어지고(linkAssignment),
//   이어진 팀장의 완료·막힘 보고가 요청 단계를 움직인다(noteTeamReport). PM 은 owner_notify 로 요청을 끝내거나 막힘으로 정한다(ownerNotify).
// - S5 소식 묶음: 대표에게 알릴 사건을 owner_digest_items 에 모았다가(server/secretary-book.ts noteDigest) 창이 닫히면 비서에게 news 전달 한 건으로 보낸다(flushDigests).
// - S7 결재에 비서가 대표 말로 답하기(answerDecision): 대표의 대화 글을 근거로, HTTP 답 길과 같은 검사를 거쳐 OwnerFlows.answerDecision 의 비서 갈래로 답한다.
// 도구 손잡이(agent-tools.ts 의 request·requests·decision_answer·owner_notify)는 Orchestrator 의 같은 이름 메서드를 거쳐 여기를 부른다.
// SQL 은 server/secretary-book.ts, 전달 글은 server/delivery-text.ts(formatRequest·formatDigest·formatAnswer)다.
import type { AnswerReq, Attachment, Decision, Delivery, Member, Message, MessageKind, OwnerRequest, OwnerRequestList, Project } from "../../shared/types.ts";
import { textRef } from "../../shared/server-text.ts";
import { bracketed, CLEANUP_PREFIX, formatDigest, formatRequest, formatRequestAmend, formatRequestAmendCancel, formatRequestHold, formatRequestResume, formatSystem, handedTaskIds, instructionTask, isCleanupTask, normalizeQuote, normalizeSpace, quotedInline, REQUEST_AMEND_HEAD, REQUEST_HEAD, REQUEST_HOLD_HEAD } from "../delivery-text.ts";
import { checksBook } from "../checks/book.ts";
import { hasAsk } from "../checks/pieces.ts";
import { newId } from "../db.ts";
import { isHold, namedItems } from "../decision-items.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { restoreRequestDecisions, retireRequestDecisions } from "../project-rules.ts";
import { secretRequestLine, withoutAskedSecret } from "../owner-asks.ts";
import { approvesRisky, namesApproval, pointsHere, turnsDown, unsettled } from "../risky-consent.ts";
import { serverCards } from "../server-cards.ts";
import { requireFreshWords } from "../owner-fresh.ts";
import { endHolds, isMarked, liveHolds, markDelivery } from "../request-holds.ts";
import { attachSources, takeKeys } from "../recall.ts";
import { mayRecall } from "../recall-may.ts";
import { markOwnerMemory } from "../owner-memory.ts";
import { quotedId } from "../message-quote.ts";
import { briefingBefore, isShort, lastSaidBefore, suggestionReply } from "../opener-consent.ts";
import { openers } from "../openers.ts";
import { defers, namesIt, nodOf, pointsTo, saysWait, takesIt } from "../owner-nods.ts";
import { requestSources, revived, scheduledMark, withoutScheduled } from "../schedule-consent.ts";
import { schedules } from "../schedules.ts";
import type { ScheduleOfferArgs } from "../schedule-tool.ts";
import { prepareOffer, saveAsked, withChoices } from "../promises.ts";
import { askedAbout, confirmedQuestion, confirmQuote, originalSaid, questionQuote } from "../secretary-asked.ts";
import { clipLine, CLOSED_STAGES, type DigestItem, noteDigest, REQUEST_QUOTE_MAX, REQUEST_SOURCES_MAX, REQUEST_SUMMARY_MAX, quietDue, secretaryBook, toTell } from "../secretary-book.ts";
import { isPm, labelFileIds, nameInternalIds, PM_LABEL, stripInternalIds } from "../secretary.ts";
import { amendmentViews, type AmendmentView, closedDecisionNews, handledNewsItems, isOwnerChat, memoryForAnswer, messageIdsOf, newsAnswerKind, newsItems, newsLinks, pendingAmendments, replyTarget, reportedUnmerged, requestDeliveries, SECRETARY_ANSWER_SQL, staleDone, turnDeliveries, turnStartAt, unmergedWorktrees } from "../secretary-conversation.ts";
import { sameWorkRefusal, saysUndo, undoRefusal, undoTarget } from "../request-guard.ts";
import { ApiError, type Store } from "../store.ts";
import { chainDeliveryIds, executionAt } from "../turn-chain.ts";
import { answerFiles, confirmedDecision, saidOverFile } from "../viewed-file.ts";
import { endReportedBlocks, endReportedRequest, notePmBlock } from "./request-blocks.ts";
import { checkModes, checkNotify, closeRequestHint, countsLine, type DraftPlan, type ItemResultInput, noteAmendmentCancelled, noteDrafts, noteRequestCancelled, noteRequestSources, openRequestsOf, partialText, planDrafts, type RequestedTask, settleByNotice, skipScheduled, TASK_NAME_MAX } from "./checks.ts";
import { alreadyHeld, applyHold, applyResume, heldError, heldNames, heldRest, planHold, planResume, requireLater, spreadHold } from "./request-hold.ts";
import { itemsLeft, requestHeld } from "./request-tasks.ts";

/** 비서가 대표 말로 결재에 답할 때 근거 글의 나이 한도. */
export const DECISION_ANSWER_SOURCE_MS = 12 * 3_600_000;
/** 비서가 결재 답에 붙이는 메모의 길이 한도. */
export const DECISION_ANSWER_NOTE_MAX = 2000;
/** 0.3.5: 남은 항목 수를 덧붙인 소식 한 줄의 한도(보통은 noteDigest 의 600). */
const DIGEST_COUNTS_MAX = 1500;
/** 소식 한 줄에 싣는 보고 본문의 길이. */
const DIGEST_BODY_MAX = 300;
/** 비서 메모(request 의 note)의 길이 한도. 넘으면 자른다. */
const REQUEST_NOTE_MAX = 4000;
/** 팀장 답 글에 싣는 대표 원문 사본의 길이 한도. */
const ANSWER_QUOTE_MAX = 2000;
/**
 * 0.3.1(재실측 문제 5): 끝난(done) 요청에 이만큼 안에 덧붙임이 오면 409 대신 다시 연다('조건 바뀜'). 실측에서 덧붙임은 끝난 지 1.7초~수십 초 뒤에 왔다
 * (PM 의 끝 알림과 대표의 '아 그리고'가 엇갈림). 10분이 넘으면 이어지는 새 일로 본다(새 요청).
 */
export const REQUEST_REOPEN_MS = 10 * 60_000;

/** request 도구 create. */
export interface RequestCreateInput {
  /** 근거인 대표 글 id(#msg_… 의 # 는 떼어도, 붙여도 된다). 1~5개. 첫 글이 요청의 열쇠다(같은 첫 글로 다시 부르면 같은 요청을 돌려준다). */
  sourceMessageIds: string[];
  /** 비서 메모(PM 에게 '> ' 인용 줄로 간다). */
  note?: string | null;
  /** 비서의 한 줄 요약(≤ 500자). 없으면 메모 첫 줄, 그것도 없으면 첫 대표 글의 첫 줄. */
  summary?: string | null;
  /** 0.3.1(C3): 대표에게 할 한 줄(≤ 300자). 서버가 같은 거래에서 비서 글로 남기고 그 요청의 답 글로 잇는다(호출 한 번에 '맡겼어요'). */
  reply?: string | null;
  /** 0.3.2: 되돌리기 요청이면 되돌릴 앞 요청 id. 이 요청이 끝나면 PM 정리만 남은 앞 요청도 끝난다. 모르는 번호면 잇지 않는다(대표의 일은 그대로 넘긴다). */
  reverts?: string | null;
  /** 0.5.0: 결재에 답한 글에 다른 일도 함께 있을 때, 그 일을 시킨 대표의 말 그대로(request-guard.ts sameWorkRefusal). */
  otherWork?: string | null;
  /** 0.5.1: 비서가 나눈 일(시킨 일이 둘 이상일 때). 틀린 것은 그것만 버리고 요청은 그대로 넘긴다(checks.ts planDrafts). */
  items?: readonly RequestedTask[] | null;
}
/** request 도구 cancel. 취소를 말한 대표 글이 근거다. */
export interface RequestCancelInput {
  requestId: string;
  /** 0.4.0: 끝난 일에 덧붙인 것이 여럿 기다리면 그만둘 덧붙임의 번호(AmendmentView.refs)도 함께 넣는다. */
  sourceMessageIds: string[];
  note?: string | null;
  /** 0.3.1(C3): 대표에게 할 한 줄(create 와 같다). */
  reply?: string | null;
}
/** 0.3.1(C2): request 도구 amend. 진행 중인 요청에 대표가 덧붙인 조건(새 요청을 만들지 않는다). */
export interface RequestAmendInput {
  requestId: string;
  /** 덧붙인 대표 글(이미 이 요청의 근거인 글은 빼고 센다). */
  sourceMessageIds: string[];
  note?: string | null;
  reply?: string | null;
  /** 0.5.1: 새로 시킨 일(하나여도 된다). */
  items?: readonly RequestedTask[] | null;
}
/** 0.5.1: request 도구 hold(나중으로 미루기)와 resume(다시 시작). tasks 가 비면 요청 전체다. */
export interface RequestHoldInput {
  requestId: string;
  /** 그렇게 말한 대표 글. */
  sourceMessageIds: string[];
  /** 고른 일의 이름이나 번호(ri_…). */
  tasks?: readonly string[] | null;
  /** hold: 아직 나누지 않은 요청의 일부만 미룰 때, 시킨 일 모두(미룰 것에만 later). */
  items?: readonly RequestedTask[] | null;
  /** hold 는 미루는 이유 한 줄, resume 은 PM 에게 덧붙일 말. */
  note?: string | null;
  reply?: string | null;
}
export interface RequestHoldResult extends Pick<RequestResult, "request" | "created" | "deliveryId" | "replyMessageId"> {
  /** 미룬(다시 시작한) 일의 이름. 나누지 않은 요청이면 비었거나 요청의 이름이다. */
  tasks: string[];
  /** hold: 이미 그 일을 하고 있는 팀장(PM 이 정리시킨다). */
  doers?: string[];
  /** resume: 고른 일이 모두 지금 하는 중이다. 그 상태. */
  running?: string;
}
export interface RequestResult {
  request: OwnerRequest;
  /** false 면 이미 있던 요청을 돌려준 것이다(같은 첫 글로 다시 부름, 이미 취소한 요청). */
  created: boolean;
  /** PM 에게 넣은 request 전달. 이미 있던 요청이면 처음 넣은 것, PM 이 없어 넣지 못한 취소면 null. */
  deliveryId: string | null;
  /** 0.3.1(T07): 취소에서 서버가 한 일. 취소를 새로 했을 때만 있다. */
  halt?: CancelHalt;
  /** 0.3.1(C3): reply 로 남긴 비서 글(대표 대화). reply 가 없거나 비면 없다. */
  replyMessageId?: string;
  /**
   * 0.3.1(재실측 문제 5·13): 도구 답에 덧붙일 한 줄(AI 에게 주는 글). 되물음으로 끝난 앞 글을 근거에서 뺐다, 끝난 요청을 다시 열었다 등. 없으면 없다.
   */
  notice?: string;
  /** 0.3.1(문제 5): 끝난 지 몇 분 안의 요청에 덧붙여 다시 열었다(amend). */
  reopened?: boolean;
  /** 0.4.0: 요청이 아니라 끝난 일에 덧붙인 것만 취소했다(cancel). 요청의 단계는 그대로다. */
  amendmentOnly?: boolean;
  /** 0.4.0: amendmentOnly 일 때 취소한 덧붙임과 그대로 기다리는 덧붙임(짧은 이름). */
  amendments?: { cancelled: string[]; left: string[] };
  /** 0.5.1: 넘긴 일을 모두 보류로 적었다(PM 은 깨우지 않았다). */
  held?: boolean;
  /** 0.5.1: 끝난 일은 그대로 두고 보류해 둔 일만 취소했다(cancel). 그 이름. */
  cancelledHeld?: string[];
}
/** 0.3.1(T07): 요청을 취소하며 서버가 같은 거래에서 한 일. */
export interface CancelHalt {
  /** 아직 나가지 않아 거둔 이은 지시 수. */
  withdrawn: number;
  /** 그 요청 일을 하는 중이라 멈추라고 전한 팀장(지금 이름). 멈춘 것은 아직 확인 전이다(커밋 뒤 하던 턴을 멈춘다). */
  stopping: string[];
  /**
   * 검토 뒤(flows-1): 이 요청 일을 다른 일(다른 요청의 지시·요청에 잇지 않은 지시·대표 직접 글)과 한 턴에 함께 하는 팀장. 턴을 멈추지 않고
   * '이 일만 그만두고 나머지는 계속' 알림(급함, 턴 끝에 맨 먼저)만 넣었다.
   */
  continuing: string[];
  /** 0.5.0: 턴은 끝났지만 이 요청 일의 뒤 작업이 돌고 있어 그것도 멈추라고 전한 팀장. 없으면 칸이 없다. */
  background?: string[];
  /** 0.5.0: 쉬고 있지만 띄워 둔 프로그램이 도는 팀장. 어느 일의 것인지 서버가 모르므로 PM 에게 알리기만 한다. 없으면 칸이 없다. */
  programs?: string[];
  /** 그 팀장들이 이 요청 일로 올려 서버가 '취소됨'으로 닫은 열린 결재 수. */
  closedDecisions: number;
  /** 검토 뒤(flows-1): 이 요청 일과 다른 일을 함께 하던 실행에서 열린 결재라 닫지 않은 수(어느 일의 결재인지 PM 이 정한다). */
  keptDecisions: number;
  /** 검토 r4-3: 이 요청으로 만든 것이 아직 본판에 반영되지 않은 작업본 팀장(지금 이름). PM 에게 반영하지 말라고 전했다. 없으면 칸이 없다. */
  unmerged?: string[];
}
/** owner_notify 도구. PM 이 대표에게 알릴 것을 남긴다(팀 소식의 기록 글 + 비서 소식 항목 + request_id 가 있으면 요청 단계). */
export interface OwnerNotifyInput {
  kind: "완료" | "막힘" | "결재" | "알림";
  title: string;
  body?: string | null;
  requestId?: string | null;
  decisionId?: string | null;
  /** 0.3.4: 대표가 지금 바로 알아야 하는 알림(모아 두지 않는다). */
  urgent?: boolean;
  /** 0.3.5: PM 이 직접 확인한 항목의 답. */
  results?: readonly ItemResultInput[];
  /** 0.5.1: 막힘이면 막힌 항목의 번호. */
  blockedItems?: readonly string[];
}
export interface OwnerNotifyResult {
  /** 팀 소식 칸에 남은 기록 글(쓴 이는 PM). alreadyClosed 면 앞서 남긴 그 요청의 알림 글이다(새로 남기지 않았다). */
  message: Message;
  /** request_id 를 준 경우 그 요청(바뀐 단계). */
  request: OwnerRequest | null;
  /** request_id 의 요청이 이미 끝났다(done·dropped): 단계를 바꾸지 않았고 기록 글·비서 소식도 다시 만들지 않았다(같은 알림 되풀이). */
  alreadyClosed?: boolean;
  /** 0.3.4: 바로 전하지 않고 모아 두었다(owner_quiet). */
  gathered?: true;
  /** 0.3.5: 빈 항목이 남아 요청을 닫지 않고 '일부 끝'으로 전했다. 남은 것의 이름. */
  partial?: string[];
  /** 0.5.1: 남은 것이 대표가 보류한 일뿐이다. */
  heldOnly?: true;
  /** 0.3.5: 도구 답 끝에 덧붙일 줄(PM 에게 주는 글). */
  notes?: string[];
}
/** decision_answer 도구. */
export interface SecretaryAnswerInput {
  decisionId: string;
  choice?: string | null;
  note?: string | null;
  /** 0.3.5 목록 결재: 항목별 답. quote 는 근거 글에서 그 항목을 두고 대표가 한 말 그대로다. 있으면 choice·note 는 쓰지 않는다. */
  items?: { id: string; choice?: string | null; note?: string | null; quote: string }[];
  /** 0.4.0: 근거 글에서 이 결재에 답한 말 그대로. 글의 일부를 예약으로 따로 잡았을 때만 필요하다. */
  quote?: string | null;
  /** 근거인 대표 글(이 프로젝트의 대표 대화 글, 12시간 안, 다른 결재의 근거로 쓰지 않은 것). */
  sourceMessageId: string;
  /** 0.4.0(S2): 답이 아니라 대표가 답할 때까지 기다리게 한다(추천안으로 먼저 시작하는 카드만). 답과 함께 쓰지 않는다. */
  hold?: true;
}
/** OwnerFlows.answerDecision 의 비서 갈래에 넘기는 것. */
export interface RelayedAnswer {
  secretary: Member;
  sourceMessageId: string;
  /** 서버가 복사한 대표 원문(≤ 2000자). */
  quote: string;
  /** 0.3.5 목록 결재: 항목마다 대표가 한 말(근거 글에서 찾은 것). */
  quotes?: ReadonlyMap<string, string>;
}

/** 비서 흐름이 Orchestrator 에서 받는 것. */
export interface SecretaryFlowPort {
  readonly store: Store;
  pump(memberId: string): Promise<void>;
  /** 보관했거나 보관 중인 프로젝트면 ApiError(409). */
  requireActive(project: Project): void;
  /** 보관 전에 칸을 끝내는 중인 프로젝트. */
  archiving(projectId: string): boolean;
  /**
   * 지금 턴의 문맥(flows/member.ts TurnContext 와 같은 객체). owner_notify 는 보고한 것으로 치고(턴 끝 글을 자동 보고로 올리지 않는다),
   * request 는 일을 맡긴 것으로 친다(보고 보완을 요구하지 않는다: team_assign 과 같다).
   */
  turnContext(memberId: string): { posted: boolean; delegated: boolean; readonly turn: object | null };
  isBusy(member: Member): boolean;
  /** 0.5.0: 턴은 쉬지만 Codex 가 띄운 백그라운드 프로그램이 도는가. */
  programs?(member: Member): boolean;
  /** 0.5.0: 서버에 맡긴 일(run 의 job) 가운데 끝나지 않은 것과 그것을 맡긴 실행. */
  jobs?(member: Member): readonly { id: string; name: string; turn: string | null }[];
  stopJobs?(ids: readonly string[]): void;
  /** 첨부를 그 직원의 폴더로 잇는다(flows/owner.ts). */
  attachmentsFor(member: Member, attachments: Attachment[]): Attachment[];
  /** PM(총괄)이 없을 때 띄우기 시작한다(flows/owner.ts 의 대표 글과 같은 모양). */
  beginConductor(project: Project, retainOnFailure: boolean): { member: Member; ready: Promise<void> };
  /** 보통 결재의 답(OwnerFlows.answerDecision). relayed 는 비서가 대표 말로 답한 것. */
  answerDecision(decisionId: string, req: AnswerReq, relayed: RelayedAnswer): Decision;
  /** 0.4.0(S2): 추천안으로 먼저 시작하지 않고 답을 기다리게 한다. */
  holdProvisional?(decisionId: string): Decision;
  /**
   * 0.3.1(T07): 대표가 취소한 요청 일을 하는 중인 팀장의 지금 턴을 멈춘다(급한 지시의 '하던 턴 멈추고 넣기' 길, 근거 = 취소한 대표 글).
   * delivery 는 그 팀장에게 넣은 취소 알림(급함)이라 멈추면 맨 먼저 들어간다. 멈출 수 없으면(승인 창·한도·압축 등) 그 턴이 끝나야 들어간다.
   */
  stopForCancel(member: Member, delivery: Delivery, sourceMessageId: string): Promise<"interrupted" | "unconfirmed" | "waiting">;
  /** 0.3.1(C3): 비서가 이 턴에 대표에게 답했다(request.reply). 턴 끝 글은 버리고, 기다리는 글이 있으면 꼬리를 끊는다(Orchestrator). */
  noteAnswered?(memberId: string): void;
  /** 재실측 문제 12: 닫을 때가 된 소식 창을 같은 흐름의 다음 소식을 기다려 더 열어 둘 때(ms, secretary-conversation.ts newsHoldUntil). 아니면 null. */
  holdNews?(items: readonly DigestItem[], now: number): number | null;
}

/** 일을 나눠 적지 않는 프로젝트에서 일부만 나중으로 미뤘을 때 비서에게 알리는 말. */
const LATER_UNLISTED = "이 프로젝트는 일을 나눠 적지 않아 보류 칸에는 보이지 않습니다. PM 에게는 나중에 할 일이라고 전했습니다";
/** 비서가 넘긴 일 가운데 나중에 하라고 한 것(items 의 later). all 이면 모두이고, pick 이면 장부에 그 일만 보류로 적는다. told 는 장부가 없을 때 PM 글에 이름만 적을 일이다. */
function laterOf(store: Store, projectId: string, items: readonly RequestedTask[] | null | undefined): { any: boolean; all: boolean; pick: boolean; off: boolean; told: { text: string }[] } {
  const later = (items ?? []).filter(i => i.later), any = later.length > 0, off = checkModes(store, projectId).items === "off";
  return { any, all: any && later.length === items!.length, pick: any && items!.length > 1 && !off, off, told: off ? later.map(i => ({ text: clipLine(i.text, TASK_NAME_MAX - 1) })) : [] };
}

/** '#msg_…' 처럼 붙여 온 # 를 뗀다. */
function bareId(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/^#/, "") : "";
}

/** 되돌리기 어려운 일을 되물을 때의 안내. 단추를 누른 글도 대표의 말이라, 단추에 그 일이 적혀 있어야 승인으로 받는다. */
const NAME_THE_ACT = "choices 는 \"네\" 대신 그 일의 이름으로 주세요(예: \"배포하기\"·\"나중에\"). 대표가 카드의 버튼으로 답해도 됩니다";

/**
 * 0.3.5 목록 결재: 비서가 옮긴 항목마다 대표가 정말 그 말을 했는지 본다(대표가 말하지 않은 항목을 짐작해 채우지 못하게).
 * - quote 는 근거 글에 글자 그대로(공백만 정규화) 있어야 한다. 한 말이 여러 항목을 함께 가리킬 수 있다('다 추천대로', '1번 3번은 …').
 * - 번호를 댄 말은 그 번호의 항목에만 쓴다. 제목 낱말이 겹쳐도 다른 항목에 쓰지 못한다.
 * - 되돌릴 수 없는 항목을 하라고 답하려면 그 말이 항목을 짚어야 한다: 항목 번호나, 다른 항목에는 없는 제목의 낱말. 비서가 바로 앞에서 그 항목 하나만 물었으면(asked)
 *   그 일을 하라는 말('지워도 돼')도 된다. 0.5.1: '응'처럼 무엇을 승인하는지 없는 말은 안 되고, 하지 않는 쪽을 고른 답은 보통 항목과 같다.
 */
export function itemQuotes(decision: Pick<Decision, "items">, answers: NonNullable<SecretaryAnswerInput["items"]>, body: string, asked: string | null): Map<string, string> {
  const items = decision.items ?? [], said = normalizeSpace(body), quotes = new Map<string, string>();
  const question = asked ? namedItems(items, normalizeSpace(asked)) : null;
  for (const answer of answers) {
    const item = items.find(i => i.id === answer.id), quote = normalizeQuote(answer.quote);
    if (!item || item.answer) continue;
    const named = namedItems(items, quote);
    // 그 항목이 아닌 것을 두고 한 말: 다른 번호, '3번 빼고', 다른 항목을 물은 데 대한 짧은 답.
    const other = named.excluded.has(item.id) || (named.numbered && !named.ids.has(item.id))
      || (!named.ids.has(item.id) && !!question?.ids.size && !question.ids.has(item.id) && !/모두|전부|나머지|다\s|\ball\b|\brest\b/i.test(asked!));
    if (!quote || !said.includes(quote) || other) {
      throw new ApiError(400, `${ERROR_CODES.decision_item_quote_missing.ko}(항목 ${answer.id}). 그 항목을 두고 한 말만 짧게 인용하고, 대표가 말하지 않았으면 비워 두세요`, "decision_item_quote_missing");
    }
    if (item.irreversible && approvesRisky(item, answer)) {
      // 인용에서 번호를 잘라 냈어도('1번 배포만 해'의 '배포만 해') 그 말이 있던 마디의 번호를 따른다.
      const at = said.indexOf(quote), clause = namedItems(items, said.slice(Math.max(...[...",.!?;"].map(c => said.lastIndexOf(c, at - 1))) + 1, at + quote.length));
      const elsewhere = !named.numbered && (clause.excluded.has(item.id) || (clause.numbered && !clause.ids.has(item.id)));
      const approves = namesApproval(quote, item, answer), confirmed = question?.ids.size === 1 && question.ids.has(item.id) && approves;
      if (elsewhere || (!named.ids.has(item.id) && !confirmed) || !named.numbered && !approves && unsettled(quote)) {
        throw new ApiError(400, `${ERROR_CODES.decision_item_confirm.ko}(항목 ${item.id} ${item.title}). 이 항목은 빼고 답한 뒤, 대표에게 이 항목 하나만 번호를 대고 무엇을 승인하는지 한 문장으로 따로 물으세요. ${NAME_THE_ACT}`, "decision_item_confirm");
      }
    }
    quotes.set(answer.id, quote);
  }
  return quotes;
}

/** 글자 수로 자른다(잘렸으면 '…'). 줄은 그대로 둔다. */
function clipText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

function firstLine(text: string | null | undefined): string {
  return (text ?? "").split("\n").map(line => line.trim()).find(Boolean) ?? "";
}

/** 첨부만 보낸 글을 말의 근거로 댔을 때의 오류 글(AI 에게 주는 글). */
const WORDLESS_SOURCE = "글 없이 첨부만 보낸 글입니다. 무엇을 하라는 것인지 대표에게 물으세요";
/** 말이 있는 글만. 첨부만 보낸 글은 새로 한 말이나 지금 하라는 말로 치지 않는다. */
function wordedOf(messages: readonly Message[]): Message[] {
  return messages.filter(m => m.body.trim());
}

export class SecretaryFlows {
  private readonly store: Store;
  /** 같은 결재에 비서의 답이 겹쳐 오면(응답이 끊겨 다시 부름) 앞 답의 결과를 함께 받는다. */
  private readonly answering = new Map<string, Promise<Decision>>();

  constructor(private readonly port: SecretaryFlowPort) {
    this.store = port.store;
  }

  // ---- S4 요청 추적판 ----
  /**
   * 비서가 대표 글을 PM 에게 요청으로 넘긴다(request 도구 create). 한 거래에서: 요청 줄(received) + 팀 소식의 기록 글(쓴 이 비서, '요청 #rq: 요약') +
   * PM 에게 kind request 전달(깨움, refType message = 그 기록 글) + 비서 턴의 배정 확인(맡김 = 답함). 대표 원문은 서버가 messages 에서 복사한다.
   * 같은 첫 대표 글로 다시 부르면 이미 있는 요청을 돌려준다. PM 이 없으면 띄우기 시작한다(실행이 꺼졌으면 409 request_no_pm).
   * 오류: secretary_only(403)·secretary_mode_off(409)·request_sources_invalid(400)·request_source_not_owner(400)·request_no_pm(409)·request_unsupported(503).
   */
  async createRequest(member: Member, input: RequestCreateInput): Promise<RequestResult> {
    const secretary = this.requireSecretary(member);
    const project = this.store.requireProject(secretary.projectId);
    this.port.requireActive(project);
    const book = this.requireBook();
    const sources = this.ownerSources(project.id, input.sourceMessageIds, { filesOnly: true });
    const worded = wordedOf(sources);
    requireFreshWords(this.store, secretary, worded.length ? worded : sources);
    // 0.3.1(재실측 문제 13, 검토 뒤 srv-1·talk-3): 비서가 choices 로 되물은 앞 글('사이트 좀 손봐줘')은 빼지 않고, PM 에게 가는 원문에 '되물은 글' 표시를 단다
    // (뒤 대표 글이 그 답·구체화다). 예전처럼 빼면 대표가 단추 대신 길게 보충한 때 실제 일을 말한 앞 글이 원문에서 사라졌다. 비서가 고른 근거는 서버가 뒤집지 않는다.
    // 뒤 글이 함께 실렸을 때만 표시한다(앞 글 하나만 넘겼으면 그 글이 요청이다).
    const latest = sources.reduce((a, b) => (b.at > a.at ? b : a), sources[0]!);
    const asked = new Set(sources.filter(m => m.id !== latest.id && askedAbout(this.store, m)).map(m => m.id));
    const before = book.requestIdBySource(project.id, sources[0]!.id), existing = before ? book.request(before) : null;
    let key = sources[0]!;
    if (existing && CLOSED_STAGES.has(existing.stage)) {
      // 0.3.2 점검: 취소했거나 끝난 일을 대표가 다시 하라고 했다. 예전에는 '이미 넘긴 요청'으로 돌려줘, 일은 아무에게도 가지 않는데 대표에게는 '다시 맡겼어요'가 남았다.
      // 아직 요청의 열쇠(첫 근거)로 쓰지 않은 대표 글을 열쇠로 새 요청을 만든다. 그런 글이 없으면 다시 하라는 말이 없는 것이라, reply 를 남기지 않고 거절한다.
      const fresh = [...sources].reverse().find(m => !book.requestIdBySource(project.id, m.id));
      if (!fresh) throw new ApiError(409, `그 대표 글로 넘긴 요청 #${existing.id} 는 이미 ${existing.stage === "dropped" ? "취소됐습니다" : "끝났습니다"}. 넘기지 않았고 대표에게 남긴 말도 없습니다. 대표가 다시 하라고 했으면 그 말을 한 대표 글 번호도 source_message_ids 에 넣어 create 하세요`, "request_closed");
      key = fresh;
    } else if (existing) {
      const request = existing;
      // 0.5.1: 넘긴 글에 답장으로 새 말을 했다('이거 버튼은 회색으로도 해 줘'). 앞 글을 먼저 들면 그 말은 PM 에게 가지 않는데 대표에게는 '맡겼어요'가 남는다. 덧붙이는 길을 알린다.
      const replies = sources.filter(m => !request.sourceMessageIds.includes(m.id) && quotedId(this.store.db, m.id));
      if (replies.length) {
        throw new ApiError(409, `앞 대표 글은 이미 요청 #${request.id}(${request.summary})로 넘겼습니다. 답장으로 새로 한 말(${replies.map(m => `#${m.id}`).join(", ")})은 넘기지 않았고 대표에게 남긴 말도 없습니다. 그 일에 더하는 말이면 amend 로 덧붙이세요(request_id ${request.id}, source_message_ids 에 ${replies.map(m => m.id).join(", ")}, reply). 다른 일이면 그 글만 넣어 create 하세요`, "request_source_used");
      }
      // 0.3.5: 한 대표 글의 두 일을 요청 둘로 나누면 둘째 메모가 PM 에게 가지 않는데 대표에게는 '둘 다 맡겼어요'가 남았다. 메모가 다르면 넘기지도, reply 를 남기지도 않고
      // 같은 글로 덧붙이는 길(amend)을 알린다. 같은 메모(응답이 끊겨 다시 부름)와 메모 없는 부름은 예전처럼 이미 있는 요청을 돌려준다.
      const other = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
      if (other !== null && !this.noteHanded(request, other)) {
        throw new ApiError(409, `그 대표 글은 이미 요청 #${request.id}(${request.summary})로 넘겼습니다. 이번 메모는 넘기지 않았고 대표에게 남긴 말도 없습니다. 같은 글의 남은 일이면 amend 로 덧붙이세요(request_id ${request.id}, 같은 source_message_ids, note 에 남은 일, reply). 이미 넘긴 일을 다시 부른 것이면 더 넘길 것이 없습니다`, "request_source_used");
      }
      // 0.4.0: 섞인 글의 예약을 놓치거나 지운 뒤 대표가 지금 하라고 했다. 첫 글이 열린 요청이라고 '이미 넘겼다'로 답하면 그 말이 아무에게도 가지 않는다.
      if (revived(this.store.db, sources, sources.filter(m => !request.sourceMessageIds.includes(m.id))).length || schedules(this.store).askedNow(worded).length) {
        throw new ApiError(409, `그 대표 글은 이미 요청 #${request.id}(${request.summary})로 넘겼습니다. 예약했던 말을 지금 하라는 글은 넘기지 않았고 대표에게 남긴 말도 없습니다. amend 로 덧붙이세요(request_id ${request.id}, 같은 source_message_ids, reply)`, "request_source_used");
      }
      // 검토 뒤(flows-8): 이미 넘긴 요청이어도 reply 는 대표에게 남긴다(도구 설명대로 '턴 끝 글 없이 끝낸다'를 따른 비서의 대표 글이 답 없이 남지 않게).
      const replied = this.replyWithoutChange(secretary, input.reply);
      return { request, created: false, deliveryId: this.createDeliveryOf(request), ...(replied ? { replyMessageId: replied.id } : {}) };
    }
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    const summary = clipLine(input.summary?.trim() || firstLine(note) || firstLine(worded[0]?.body) || this.store.renderText(textRef("chat.request_files_only")), REQUEST_SUMMARY_MAX);
    // 0.5.0: 결재에 답한 말이나 되돌릴지 묻지 않은 취소면 거래 전에 돌려준다(reply 도 남지 않는다).
    const reverted = input.reverts ? book.request(bareId(input.reverts)) : null;
    // 번호 없이 '「요청 이름」 되돌리기'라고 넘겨도 같다.
    const listed = () => { const { open, closed } = book.list(project.id, 20); return [...open, ...closed]; };
    const undo = undoRefusal(this.store, reverted?.projectId === project.id ? reverted : undoTarget(summary, listed()), worded.length ? worded : sources);
    if (undo) throw new ApiError(409, undo, "request_closed");
    const twice = sameWorkRefusal(this.store, project.id, sources, summary, input.otherWork);
    if (twice) throw new ApiError(409, twice, "request_source_used");
    const quote = clipText(worded.map(m => m.body.trim()).join("\n\n"), REQUEST_QUOTE_MAX);
    // 0.3.5: 한 대표 글을 하던 요청에 덧붙이고(amend) 남은 일을 새 요청으로 넘기면 두 글에 같은 원문이 실린다. PM 이 두 번 맡기지 않게 어디서 다루는지 적는다.
    const elsewhere = checkModes(this.store, project.id).items === "off" ? [] : this.openRequestsWith(project.id, sources);
    const shared = elsewhere.map(r => ({ id: r.id, summary: r.summary }));
    // 0.5.1: 나중에 하라고 한 일을 장부에 적을 수 없으면 요청을 만들기 전에 돌려준다. 하나뿐이거나 모두 나중이면 요청째 미룬다.
    const later = laterOf(this.store, project.id, input.items), latestWords = worded.length ? worded.reduce((a, b) => (b.at > a.at ? b : a)) : latest;
    if (later.pick) requireLater(input.items!, planDrafts(this.store, project.id, "", sources, sources, input.items, 2).tasks, "요청을 넘기지 않았고 대표에게 남긴 말도 없습니다");
    let pm = this.store.getConductor(project.id);
    let booting: Promise<void> | null = null;
    const { id, delivery, replied } = this.store.transaction(() => {
      if (!pm && project.runnerEnabled) {
        const spawn = this.port.beginConductor(project, true);
        pm = spawn.member;
        booting = spawn.ready;
      }
      if (!pm) throw new ApiError(409, "요청을 받을 PM이 없습니다. 실행이 꺼진 프로젝트입니다", "request_no_pm");
      const id = newId("rq_");
      schedules(this.store).finishAsked(worded);
      // 0.3.1(C5): 문장에는 요청 번호가 없다. 값 id 는 앱이 이 글을 요청판의 줄과 잇는 데 쓴다.
      const record = this.store.createMessage({ projectId: project.id, who: secretary.name, kind: "지시", channel: "team",
        text: textRef("chat.request_record", { id, summary: clipLine(summary, 200) }) });
      const attachments = this.port.attachmentsFor(pm, sources.flatMap(m => m.attachments));
      const { tasks, missed } = planDrafts(this.store, project.id, id, sources, sources, input.items, 2);
      const delivery = this.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "request", wake: !later.all, refType: "message", refId: record.id,
        text: formatRequest(id, summary, requestSources(this.store.db, sources.map(m => ({ id: m.id, body: m.body, at: m.at, ...(asked.has(m.id) ? { asked: true } : {}) }))), note, attachments, false, false, null, shared, tasks.filter(t => !t.later), later.all ? [] : missed, { tasks: later.pick ? tasks.filter(t => t.later) : later.told, whole: later.all }) + secretRequestLine(sources) });
      book.insertRequest({ id, projectId: project.id, sourceMessageIds: [key.id, ...sources.filter(m => m.id !== key.id).map(m => m.id)], secretaryId: secretary.id, pmId: pm.id, summary, quote, note,
        recordMessageId: record.id, deliveryId: delivery.id });
      // 0.3.5: 근거 대표 글마다 항목을 적는다(자동 검사가 꺼졌으면 아무것도 하지 않는다).
      noteRequestSources(this.store, project.id, id, sources);
      noteDrafts(this.store, project.id, id, tasks);
      if (later.all || later.pick) applyHold(this.store, book.request(id)!, { whole: later.all, itemIds: later.all ? itemsLeft(this.store, id).map(i => i.id) : tasks.flatMap(t => t.later ? [t.id] : []), drafts: [] }, null, latestWords);
      if (reverted && reverted.projectId === project.id && reverted.id !== id) book.setReverts(id, reverted.id);
      // 0.3.1(C3): reply 를 주면 그 글이 이 요청의 답 글이다(그 아래에 요청 카드가 붙는다). 같은 거래라 '맡겼어요'와 요청이 함께 남는다.
      const replied = input.reply?.trim() ? recordSecretaryAnswer(this.store, secretary, input.reply, { news: false }) : null;
      if (replied) book.setReplyMessage(id, replied.id);
      // 0.3.1(R2): 같은 턴에 비서가 먼저 대표에게 답했으면(post 뒤 request) 그 글이 이 요청의 답 글이다. 아니면 뒤의 답 글·턴 끝 확인 글이 잇는다.
      const said = replied ? null : earlierReply(this.store, secretary);
      if (said) book.setReplyMessage(id, said);
      // 비서 턴의 배정 확인: 대표 글의 답 상태가 '맡김 = 답함'이 되고, 비서가 따로 말하지 않았으면 대표 대화에 '비서가 …에게 요청을 넘겼습니다'가 남는다.
      this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm));
      return { id, delivery, replied };
    });
    if (booting) void (booting as Promise<void>).catch(e => console.warn(`${project.name} 요청을 받을 총괄을 띄우지 못했습니다:`, (e as Error).message));
    this.markDelegated(secretary);
    if (replied) this.markAnswered(secretary);
    await this.port.pump(delivery.memberId);
    return { request: book.request(id)!, created: true, deliveryId: delivery.id, ...(replied ? { replyMessageId: replied.id } : {}), ...(later.any && !later.all && !later.pick ? { notice: LATER_UNLISTED } : {}), ...(later.all ? { held: true } : {}) };
  }

  /**
   * 비서가 대표 말로 요청을 취소한다(request 도구 cancel). 근거는 취소를 말한 대표 글이다. 요청을 dropped 로 두고(까닭은 그 대표 글),
   * 팀 소식에 취소 기록 글을 남기고 PM 에게 취소 알림(kind request, 깨움)을 넣는다. 이미 취소했으면 그대로 돌려주고, 끝난 요청은 409 request_closed.
   * create 와 달리 비상구 글(대표가 PM·팀장을 골라 보낸 글, channel 'team')도 근거로 받는다: 대표가 PM 에게 직접 '그만해'라고 한 요청을
   * 비서가 추적판에서 닫을 수 있게. 그때 PM 에게 가는 취소 글에 '대표가 이미 직접 말함' 한 줄을 붙인다(같은 말을 두 번 받은 것으로 알게).
   * 0.3.1(T07): 취소하면 실제로 멈춘다. 같은 거래에서 (1) 이어진 아직 안 나간 지시를 거두고, (2) 그 요청 일을 하는 중인 팀장에게 취소 알림(급함)을 넣고,
   * (3) 그 팀장들이 이 요청 일로 연 열린 결재를 '취소됨'으로 닫고, (4) 이 요청에 묶인 한 번짜리 결정 기록을 '지난 결정'으로 내린다(T13).
   * 커밋 뒤 (2)의 팀장마다 하던 턴을 멈춘다(급한 지시의 멈춤 길, 근거 = 취소한 대표 글). PM 에게 가는 취소 글에 서버가 한 일을 적는다.
   * 오류: secretary_only·secretary_mode_off·request_not_found(404)·request_sources_invalid·request_source_not_owner·request_closed(409: 끝남, 그리고 3차 실측 N1 뒤
   * 팀장 일이 끝나 PM 이 마무리하는 reported 도. 둘 다 되돌릴지 먼저 묻게 한다).
   */
  async cancelRequest(member: Member, input: RequestCancelInput): Promise<RequestResult> {
    const secretary = this.requireSecretary(member);
    const project = this.store.requireProject(secretary.projectId);
    this.port.requireActive(project);
    const book = this.requireBook();
    const request = book.request(bareId(input.requestId));
    if (!request || request.projectId !== project.id) throw new ApiError(404, `요청을 찾을 수 없습니다: ${input.requestId}`, "request_not_found");
    // 0.4.0: 끝난 일에 덧붙인 것을 PM 이 다시 맡기기 전이면 멈출 것이 있다. 덧붙인 일만 거둔다(요청 전체를 취소로 받으면 앞서 끝난 일까지 되돌릴 수 있다).
    // 깨우지 않고 전한 덧붙임(보류를 잇는 사정)은 시킨 일이 아니라 뺀다.
    const waiting = reportedUnmerged(this.store, request) ? [] : amendmentViews(this.store, request, pendingAmendments(this.store, request)).filter(w => w.delivery.wake);
    const sources = this.ownerSources(project.id, waiting.length ? input.sourceMessageIds.filter(id => !waiting.some(w => w.delivery.id === bareId(id))) : input.sourceMessageIds, { ownerDirect: true });
    requireFreshWords(this.store, secretary, sources);
    if (waiting.length) return this.cancelAmendment(secretary, request, waiting, sources, input);
    if (request.stage === "dropped") {
      // 검토 뒤(flows-8): 이미 취소한 요청이어도 reply('네, 취소돼 있어요')는 대표에게 남긴다.
      const replied = this.replyWithoutChange(secretary, input.reply);
      return { request, created: false, deliveryId: null, ...(replied ? { replyMessageId: replied.id } : {}) };
    }
    // 검토 뒤(talk-14): 끝난 일의 취소는 되돌릴지 묻는 것이다(지침 판단표). 묻지 않고 되돌리기 요청을 만들게 이끌지 않는다.
    // 0.5.0: 대표가 끝난 것을 알고 되돌리라고 했으면 다시 묻게 하지 않는다.
    const next = sources.some(m => saysUndo(m.body, request.summary)) ? "대표가 만든 것을 되돌리라고 한 말이면 다시 묻지 말고 새 요청으로 넘기세요(create, note \"「…」 되돌리기\", request_id 에 이 요청)"
      : "이미 끝났다고 말하고, 바뀐 것이 있으면 대표에게 되돌릴지 먼저 물으세요(post 의 choices \"되돌리기\"·\"그대로 두기\"). 되돌리라고 하면 그때 새 요청으로 넘기세요(create, request_id 에 이 요청)";
    if (request.stage === "done") throw new ApiError(409, `이미 끝난 요청이에요. ${next}`, "request_closed");
    // 0.3.1(3차 실측 N1): 'reported'(팀장이 일을 끝내 보고했고 PM 이 마무리하는 중)도 멈출 것이 없다. 받으면 비서가 "멈추라고 전했어요"라고 사실과 다르게 말했다
    // (모델과 상관없이 4/4, 실제로는 PM 이 묻지 않고 되돌림). done 처럼 거절해 되돌릴지 묻게 한다. 거래 전이라 reply 도 남지 않는다.
    // 검토 r4-3: 작업본 팀장이 만든 것이 아직 본판에 들어가지 않았으면(reportedUnmerged) 받는다. 본판에 넣지 않으면 될 일을 '넣고 되돌리기'로 만들지 않게
    // PM 에게 반영하지 말라고 전하고, 대표에게는 서버가 사실대로 답한다(아래 chat.secretary_cancel_unmerged). 409 는 본판에 이미 들어간(공용 작업 폴더·반영 뒤) 경우만이다.
    // 글은 요청 성격(조사·문서처럼 만든 것이 없는 일)과 상관없게 '끝난'으로 쓴다.
    const unmerged = reportedUnmerged(this.store, request), rest = heldRest(this.store, request);
    // 0.5.1: 끝난 일이 있고 남은 것이 보류뿐이면 단계와 상관없이 보류한 일만 취소한다(하던 일을 미루면 그 팀장의 보고가 없어 단계가 '진행 중'에 머문다).
    if (rest?.whole && (rest.answered || request.stage === "reported" && !unmerged)) return this.cancelHeld(secretary, request, rest, [...sources].sort((a, b) => a.at.localeCompare(b.at)).at(-1)!, input.reply);
    if (request.stage === "reported" && !unmerged) throw new ApiError(409, `팀장 일이 이미 끝난 요청이에요(PM 이 마무리하는 중이라 멈출 것이 없어요). ${next}`, "request_closed");
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    const reason = clipLine(sources.map(m => m.body).join(" / "), REQUEST_SUMMARY_MAX);
    // 멈춤의 근거는 취소를 말한 대표 글(가장 늦은 것)이다.
    const said = [...sources].sort((a, b) => a.at.localeCompare(b.at)).at(-1)!;
    const pm = this.store.getConductor(project.id);
    let halt: CancelHalt = { withdrawn: 0, stopping: [], continuing: [], closedDecisions: 0, keptDecisions: 0 };
    let stops: { member: Member; delivery: Delivery }[] = [];
    let told: string[] = [], jobs: string[] = [];
    // 0.3.1(재실측 문제 7): PM 이 지금 이 요청(받은 요청·덧붙임)을 처리하는 턴이면 그 턴을 멈추고 취소를 먼저 넣는다(그 턴 안에서 취소된 일을 새로 맡기지 않게).
    // 이 요청과 상관없는 턴이면 멈추지 않는다(취소 전달은 급함이라 그 턴이 끝나면 맨 먼저 들어간다).
    const stopPm = !!pm && this.port.isBusy(pm) && pmTurnHandles(this.store, pm, request.id);
    const delivery = this.store.transaction(() => {
      book.setStage(request.id, "dropped", reason);
      noteRequestCancelled(this.store, request.id);
      endHolds(this.store, request.id, null, "cancel", new Date().toISOString());
      ({ halt, stops, told, jobs } = this.haltRequestWork(request, said));
      if (unmerged) halt.unmerged = unmergedLeads(this.store, request);
      retireRequestDecisions(this.store, project.id, request.id);
      if (!pm) return null;
      const record = this.store.createMessage({ projectId: project.id, who: secretary.name, kind: "지시", channel: "team",
        text: textRef("chat.request_cancel_record", { id: request.id, summary: clipLine(request.summary, 200) }) });
      // 0.3.1(재실측 문제 7): 취소 전달은 급함(줄에서 맨 앞). 하던 PM 턴은 아래에서 급한 지시와 같은 길로 멈춘다.
      const delivery = this.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "request", wake: true, urgent: true, refType: "message", refId: record.id,
        text: formatRequest(request.id, request.summary, requestSources(this.store.db, sources.map(m => ({ id: m.id, body: m.body, at: m.at }))), note, [], true,
          sources.some(m => m.channel === "team"), haltLine(halt)) });
      this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm));
      return delivery;
    });
    this.markDelegated(secretary);
    if (jobs.length) this.port.stopJobs?.(jobs);
    // 0.3.1(C3): reply 를 주면 대표에게 바로 남긴다('멈추라고 전했어요').
    // 검토 r4-3: 작업본 반영 전에 취소한 일은 멈출 것이 없다. 비서가 쓴 '멈추라고 전했어요' 대신 서버가 사실대로 남긴다(이미 만든 것을 본판에 넣지 않게 전함).
    const answer = input.reply?.trim() && unmerged ? this.store.renderText(textRef("chat.secretary_cancel_unmerged")) : input.reply;
    const replied = answer?.trim() ? recordSecretaryAnswer(this.store, secretary, answer, { news: false }) : null;
    if (replied) this.markAnswered(secretary);
    if (delivery && pm && stopPm) stops = [...stops, { member: pm, delivery }];
    await this.stopTurns(stops, said);
    for (const id of told) void this.port.pump(id);
    if (delivery) await this.port.pump(delivery.memberId);
    return { request: book.request(request.id)!, created: true, deliveryId: delivery?.id ?? null, halt, ...(replied ? { replyMessageId: replied.id } : {}) };
  }

  /**
   * 0.5.1: 끝난 일이 있고 대표가 미룬 일만 남은 요청의 취소. 미룬 일만 취소로 닫고 끝난 일은 그대로 둔다. 미룬 일을 아직 하던 팀장은 멈추게 한다.
   * 끝난 일이 아직 본판에 들어가지 않았으면 요청을 'reported' 로 두고 PM 에게 그대로 반영하라고 전한다. 아니면 요청도 끝난 것으로 한다.
   */
  private async cancelHeld(secretary: Member, request: OwnerRequest, rest: NonNullable<ReturnType<typeof heldRest>>, said: Message, reply: string | null | undefined): Promise<RequestResult> {
    const book = this.requireBook(), checks = checksBook(this.store), pm = this.store.getConductor(request.projectId), at = new Date().toISOString(), names = rest.names.join(", ");
    const mine = new Set(rest.itemIds.flatMap(id => checks.waiting(id).map(l => l.deliveryId))), links = request.links.filter(l => mine.has(l.deliveryId) || l.reportedKind !== "완료" && !checks.assigned([l.deliveryId], l.memberId).length);
    const merging = unmergedWorktrees(this.store, request).length > 0;
    const { replied, halt, stops, told, jobs, notice } = this.store.transaction(() => {
      const halted = this.haltRequestWork({ ...request, summary: names || request.summary, links }, said), stopped = [...halted.halt.stopping, ...halted.halt.continuing, ...halted.halt.background ?? []];
      checks.cancelItems(rest.itemIds, at);
      endHolds(this.store, request.id, null, "cancel", at);
      book.setStage(request.id, merging ? "reported" : "done", merging ? null : "나머지는 대표가 취소함", at);
      if (!merging) retireRequestDecisions(this.store, request.projectId, request.id);
      const notice = pm ? this.store.enqueue({ projectId: request.projectId, memberId: pm.id, kind: "system", wake: merging, text: formatSystem([`대표가 요청 #${request.id} 에서 보류해 둔 일을 취소했습니다: ${names}`,
        ...(stopped.length ? [`그 일을 하던 ${stopped.join(", ")}에게 서버가 멈추라고 전했습니다`] : []),
        merging ? `끝난 일은 되돌리지 말고 그대로 반영하고, 취소한 일로 고치다 만 것은 넣지 마세요. 반영이 끝났으면 owner_notify(완료, request_id)로 알리세요` : "끝난 일은 그대로 두고 이 요청은 끝났습니다. 새로 맡길 일은 없습니다"].join(". ")) }) : null;
      return { ...halted, notice, replied: reply?.trim() ? recordSecretaryAnswer(this.store, secretary, reply, { news: false }) : null };
    });
    if (jobs.length) this.port.stopJobs?.(jobs);
    if (replied) this.markAnswered(secretary);
    await this.stopTurns(stops, said);
    for (const id of told) void this.port.pump(id);
    if (notice?.wake) await this.port.pump(notice.memberId);
    return { request: book.request(request.id)!, created: true, deliveryId: null, halt, cancelledHeld: rest.names, ...(replied ? { replyMessageId: replied.id } : {}) };
  }
  /** 취소한 일을 하던 턴을 멈춘다(커밋 뒤). 멈추지 못하면 취소 알림이 그 턴 끝에 맨 먼저 들어간다. */
  private async stopTurns(stops: readonly { member: Member; delivery: Delivery }[], said: Message): Promise<void> {
    await Promise.all(stops.map(async ({ member: worker, delivery: notice }) => {
      try { await this.port.stopForCancel(worker, notice, said.id); }
      catch (e) { console.warn(`${worker.name}: 취소한 요청의 턴을 멈추지 못했습니다:`, (e as Error).message); }
      void this.port.pump(worker.id);
    }));
  }

  /**
   * 0.4.0: 끝난 요청에 덧붙인 일만 취소한다. 줄에 있는 덧붙임은 거두고(PM 은 그 말을 받은 적이 없다), 이미 들어간 것이 있으면 PM 에게 급하게
   * '덧붙인 일만 하지 말 것'을 넣고 그 덧붙임을 다루던 턴을 멈춘다. 요청은 'reported' 로 남고, 대표에게는 서버가 무엇을 하지 않는지와 앞서 끝난 일은 그대로라고 답한다.
   * 기다리는 덧붙임이 여럿이면 번호로 고른 것만 거둔다. 고르지 않았으면 아무것도 하지 않고 409 request_amend_choose 로 모두 보여 준다(남겨야 할 덧붙임이 말없이 사라지지 않게).
   */
  private async cancelAmendment(secretary: Member, request: OwnerRequest, waiting: readonly AmendmentView[], sources: readonly Message[], input: RequestCancelInput): Promise<RequestResult> {
    // 가장 늦은 글은 그만두라고 한 말이다. 한 글로 하나를 취소하고 다른 것을 덧붙였으면('사진은 취소하고 글씨를 키워 줘') 그 글이 덧붙인 일까지 고른 것으로 치지 않는다.
    const latest = sources.reduce((a, b) => (b.at > a.at ? b : a)), asked = new Set(input.sourceMessageIds.map(bareId).filter(id => id !== latest.id));
    const picked = waiting.length > 1 ? waiting.filter(w => w.refs.some(ref => asked.has(ref))) : [...waiting], left = waiting.filter(w => !picked.includes(w));
    if (!picked.length) {
      throw new ApiError(409, `${ERROR_CODES.request_amend_choose.ko}. 아무것도 취소하지 않았고 대표에게 남긴 말도 없습니다. 대표가 그만두라고 한 덧붙임의 번호를 source_message_ids 에 그만두라고 한 글과 함께 넣어 다시 cancel 하세요(번호를 적은 것만 취소하고 나머지는 그대로 합니다). 어느 것인지 분명하지 않으면 대표에게 물으세요. 기다리는 덧붙임 ${waiting.length}건: ${waiting.map(w => `#${w.refs[0]} ${bracketed(w.label)}`).join(", ")}`, "request_amend_choose");
    }
    // 고르느라 함께 넣은 덧붙임의 원문은 '그만두라고 한 말'이 아니다. PM 이 새로 시킨 말로 읽지 않게 뺀다.
    const stops = sources.filter(m => !picked.some(w => w.refs.includes(m.id))), words = stops.length ? stops : sources;
    const book = this.requireBook();
    const pm = this.store.getConductor(request.projectId);
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    const stopPm = !!pm && this.port.isBusy(pm) && [...turnDeliveryIds(this.store, pm)].some(id => picked.some(w => w.delivery.id === id));
    const { delivery, replied } = this.store.transaction(() => {
      const told = picked.filter(w => !this.store.withdrawQueued(w.delivery.id, "대표가 덧붙인 일을 취소해 서버가 거뒀습니다"));
      // 이 덧붙임으로 처음 실린 글만 요청에서 뺀다(처음 요청이나 앞서 다룬 덧붙임에도 실린 글은 남긴다).
      const others = requestDeliveries(this.store, request).filter(d => !picked.some(w => w.delivery.id === d.id));
      const kept = new Set(others.flatMap(d => messageIdsOf(d.text)));
      const gone = request.sourceMessageIds.filter(id => !kept.has(id) && picked.some(w => messageIdsOf(w.delivery.text).includes(id)));
      book.removeAmendment(request.id, gone, gone.flatMap(id => this.store.getMessage(id)?.body.trim() || []), others.filter(d => REQUEST_AMEND_HEAD.test(d.text)).at(-1)?.createdAt ?? null);
      noteAmendmentCancelled(this.store, request.id, gone, picked.flatMap(w => handedTaskIds(w.delivery.text)));
      const record = this.store.createMessage({ projectId: request.projectId, who: secretary.name, kind: "지시", channel: "team",
        text: textRef("chat.request_amend_cancel_record", { id: request.id, summary: clipLine(request.summary, 200) }) });
      const delivery = told.length && pm ? this.store.enqueue({ projectId: request.projectId, memberId: pm.id, kind: "request", wake: true, urgent: true, refType: "message", refId: record.id,
        text: formatRequestAmendCancel(request.id, request.summary, requestSources(this.store.db, words.map(m => ({ id: m.id, body: m.body, at: m.at }))), note,
          told.map(w => ({ id: w.delivery.id, said: clipLine(w.said.join(" / "), 300), note: clipLine(w.note ?? "", 300), at: w.at })),
          // 아직 줄에 있는 것은 곧 제 글로 들어간다. 이미 받은 것만 이어서 하라고 적는다(멈춘 턴에 함께 실려 있었을 수 있다).
          left.filter(w => !["queued", "held"].includes(w.delivery.status)).map(w => clipLine(w.said.join(" / ") || w.note || w.label, 300)), left.length > 0) }) : null;
      if (delivery) this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm!));
      const replied = input.reply?.trim() ? recordSecretaryAnswer(this.store, secretary, this.store.renderText(textRef(left.length ? "chat.secretary_cancel_amend_part" : "chat.secretary_cancel_amend", { what: picked.map(w => bracketed(clipLine(w.label, 60))).join(", ") })), { news: false }) : null;
      return { delivery, replied };
    });
    if (delivery) this.markDelegated(secretary);
    if (replied) this.markAnswered(secretary);
    if (delivery && pm) {
      if (stopPm) {
        try { await this.port.stopForCancel(pm, delivery, latest.id); }
        catch (e) { console.warn(`${pm.name}: 취소한 덧붙임을 다루던 턴을 멈추지 못했습니다:`, (e as Error).message); }
      }
      await this.port.pump(pm.id);
    }
    return { request: book.request(request.id)!, created: true, deliveryId: delivery?.id ?? null, amendmentOnly: true, amendments: { cancelled: picked.map(w => w.label), left: left.map(w => w.label) }, ...(replied ? { replyMessageId: replied.id } : {}) };
  }

  /**
   * 0.3.2(N3): 방금 맡긴 일에 이어 대표가 '취소해'처럼 취소만 말했으면 비서의 턴을 기다리지 않고 서버가 바로 cancelRequest 를 부른다(비서 길은 8초쯤이라
   * 작은 일은 팀장이 먼저 끝냈다, 실측 0/2). 대표에게 하는 답은 그대로 비서가 한다(판 요약에 '취소'가 보이고, cancel 을 또 불러도 이미 취소로 답한다).
   * 뜻이 하나뿐일 때만이다: 열린 요청이 하나, 맡긴 지 QUICK_CANCEL_MS 안, 열린 결재 없음, 비서 칸의 바로 앞 글이 그 요청의 답 글(또는 근거 글). 아니면 비서가 정한다.
   */
  quickCancel(secretary: Member, message: Message): Promise<RequestResult> | null {
    if (!quickCancelText(message.body) || message.attachments.length || message.contextFileId) return null;
    const book = secretaryBook(this.store);
    if (!book.available()) return null;
    const open = book.list(message.projectId, 0).open;
    const request = open[0];
    if (!request || open.length !== 1 || request.stage === "reported" || request.stage === "blocked") return null;
    if (Date.parse(message.at) - Date.parse(request.createdAt) > QUICK_CANCEL_MS) return null;
    if (this.store.listOpenDecisions(message.projectId).length) return null;
    const before = this.store.db.query<{ id: string }, [string, string]>(
      "SELECT id FROM messages WHERE project_id = ? AND COALESCE(channel, '') <> 'team' AND id <> ? ORDER BY at DESC, rowid DESC LIMIT 1").get(message.projectId, message.id);
    if (!before || ![request.replyMessageId, ...request.sourceMessageIds].includes(before.id)) return null;
    // 0.5.1: 다른 글을 골라 답장한 '취소해'는 이 일의 취소가 아닐 수 있다. 비서가 읽고 정한다.
    if ((quotedId(this.store.db, message.id) ?? before.id) !== before.id) return null;
    // 0.3.2 점검: 앞 글이 되물음('끝나면 배포까지 할까요?')이면 '하지마'는 그 물음의 답일 수 있다. 일 전체를 멈추지 않고 비서가 정한다.
    const said = this.store.requireMessage(before.id);
    if (!said.mine && (said.choices?.length || /[?？]/.test(said.body))) return null;
    return this.cancelRequest(secretary, { requestId: request.id, sourceMessageIds: [message.id] });
  }

  /**
   * 0.3.1(C2, ux-design R8): 대표가 진행 중인 요청에 조건을 덧붙였다(request 도구 amend, "아 그리고 커밋도", "6시 말고 7시로"). 새 요청을 만들지 않고
   * 한 거래에서: 요청의 근거 글·대표 원문에 덧붙인 글을 더하고 '조건 바뀜'(amended_at)을 적고, 팀 소식에 덧붙임 기록 글, PM 에게
   * `[비서 요청 덧붙임 #rq]` 전달(kind request, 깨움)을 넣는다. 단계는 그대로다(PM 이 같은 팀장에게 보충 지시로 반영한다, pm.md).
   * 이미 이 요청의 근거인 글뿐이면 아무것도 하지 않고 created false. 끝난 요청이면 409 request_closed.
   * 0.5.0: 다른 요청에 넘긴 글도 메모가 있으면 받는다(한 글로 두 요청을 함께 손봤다). 메모에 이 요청에 해당하는 말이 없으면 PM 이 글의 어느 부분인지 알 수 없어
   * 거절한다(request_source_used).
   */
  async amendRequest(member: Member, input: RequestAmendInput): Promise<RequestResult> {
    const secretary = this.requireSecretary(member);
    const project = this.store.requireProject(secretary.projectId);
    this.port.requireActive(project);
    const book = this.requireBook();
    const request = book.request(bareId(input.requestId));
    if (!request || request.projectId !== project.id) throw new ApiError(404, `요청을 찾을 수 없습니다: ${input.requestId}`, "request_not_found");
    // 0.3.1(재실측 문제 5): 끝난 지 REQUEST_REOPEN_MS 안의 요청이면 409 대신 다시 연다(PM 의 끝 알림과 대표의 '아 그리고'가 엇갈린 것). 취소한 요청은 열지 않는다.
    const reopen = request.stage === "done" && !!request.closedAt && Date.now() - Date.parse(request.closedAt) <= REQUEST_REOPEN_MS;
    if (CLOSED_STAGES.has(request.stage) && !reopen) {
      throw new ApiError(409, request.stage === "dropped" ? "대표가 취소한 요청이라 덧붙일 수 없습니다. 다시 할 일이면 새 요청(create)으로 넘기세요" : "이미 끝난 요청이라 덧붙일 수 없습니다. 이어지는 일이면 새 요청(create)으로 넘기세요", "request_closed");
    }
    const sources = this.ownerSources(project.id, input.sourceMessageIds, { filesOnly: true });
    const worded = wordedOf(sources);
    requireFreshWords(this.store, secretary, worded.length ? worded : sources);
    const added = sources.filter(m => !request.sourceMessageIds.includes(m.id));
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    // 0.3.5: 이미 실린 글이라도 아직 넘기지 않은 메모면 그 글의 남은 일이다(한 글에 두 일). 원문을 다시 싣고 메모를 PM 에게 넘긴다.
    const rest = !added.length && note !== null && !this.noteHanded(request, note);
    // 0.4.0: 뒤의 글만 먼저 덧붙였더라도, 놓친 예약을 지금 하라는 말이 갖춰졌으면 그 원래 글을 싣는다.
    if (!added.length && !rest && !schedules(this.store).askedNow(worded).length) {
      // 검토 뒤(flows-8): 이미 실린 글이라 덧붙이지 않았어도 reply 는 대표에게 남긴다.
      const replied = this.replyWithoutChange(secretary, input.reply);
      return { request, created: false, deliveryId: null, ...(replied ? { replyMessageId: replied.id } : {}) };
    }
    const elsewhere = added.flatMap(m => book.requestIdsContaining(project.id, m.id)).find(other => other !== request.id);
    if (elsewhere && note === null) {
      throw new ApiError(409, `이미 다른 요청(#${elsewhere})에 넘긴 대표 글입니다. 덧붙이지 않았고 대표에게 남긴 말도 없습니다. 그 글에 이 요청을 손보는 말도 있으면 그 말만 note 에 적어 다시 부르세요`, "request_source_used");
    }
    // 0.5.1: 통째로 미룬 요청에 덧붙인 말은 새로 시킨 일일 수 있어 보류를 잇지 않는다. 모두 나중에 하라고 했거나 사정만 말했을 때만 잇는다.
    const later = laterOf(this.store, project.id, input.items), wasHeld = !reopen && requestHeld(this.store, request), facts = wasHeld && !input.items?.length && !rest && !worded.some(m => added.includes(m) && hasAsk(m.body));
    const listed = (tasks: DraftPlan["tasks"]) => { if (later.any && !later.off) requireLater(input.items!, tasks, "덧붙이지 않았고 대표에게 남긴 말도 없습니다"); };
    listed(planDrafts(this.store, project.id, request.id, sources, added, input.items, 1).tasks);
    let pm = this.store.getConductor(project.id);
    let booting: Promise<void> | null = null;
    const { delivery, replied } = this.store.transaction(() => {
      if (!pm && project.runnerEnabled) {
        const spawn = this.port.beginConductor(project, true);
        pm = spawn.member;
        booting = spawn.ready;
      }
      if (!pm) throw new ApiError(409, "요청을 받을 PM이 없습니다. 실행이 꺼진 프로젝트입니다", "request_no_pm");
      // 0.3.1(재실측 문제 5): 끝난 요청을 다시 연다('PM 접수', 끝난 때·결과 글을 비운다). 끝날 때 내려간 이 요청의 한 번짜리 결정도 되살린다.
      if (reopen) {
        if (!book.reopen(request.id)) throw new ApiError(409, "이미 끝난 요청이라 덧붙일 수 없습니다. 이어지는 일이면 새 요청(create)으로 넘기세요", "request_closed");
        restoreRequestDecisions(this.store, project.id, request.id, request.closedAt!);
      }
      const record = this.store.createMessage({ projectId: project.id, who: secretary.name, kind: "지시", channel: "team",
        text: textRef("chat.request_amend_record", { id: request.id, summary: clipLine(request.summary, 200) }) });
      const attachments = this.port.attachmentsFor(pm, added.flatMap(m => m.attachments));
      // 0.4.0: 놓치거나 지운 예약을 지금 하라고 했으면 그 원래 글도 다시 싣는다. 뒤의 글('응 지금 해 줘')만으로는 무엇을 하라는지 알 수 없다.
      const again = revived(this.store.db, sources, added, schedules(this.store).finishAsked(worded));
      const carried = rest ? sources : sources.filter(m => added.includes(m) || again.includes(m));
      const shared = note === null ? [] : this.openRequestsWith(project.id, carried).filter(r => r.id !== request.id).map(r => ({ id: r.id, summary: r.summary }));
      const { tasks, missed } = planDrafts(this.store, project.id, request.id, carried, added, input.items, 1), whole = facts || later.all && !missed.length;
      listed(tasks);
      const delivery = this.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "request", wake: !whole, refType: "message", refId: record.id,
        text: formatRequestAmend(request.id, request.summary, requestSources(this.store.db, carried.map(m => ({ id: m.id, body: m.body, at: m.at }))), note, attachments, reopen ? request.closedAt : null, shared, tasks.filter(t => !t.later), missed, { tasks: later.off ? later.told : tasks.filter(t => t.later), whole }) + secretRequestLine(carried) });
      if (wasHeld && !facts) spreadHold(this.store, request.id);
      book.addSources(request.id, added.map(m => m.id), clipText(wordedOf(added).map(m => m.body.trim()).join("\n\n"), REQUEST_QUOTE_MAX));
      book.markAmended(request.id);
      noteRequestSources(this.store, project.id, request.id, added);
      for (const m of again) skipScheduled(this.store, m.id);
      noteDrafts(this.store, project.id, request.id, tasks);
      if (tasks.some(t => t.later)) applyHold(this.store, book.request(request.id)!, { whole: false, itemIds: tasks.flatMap(t => t.later ? [t.id] : []), drafts: [] }, null, worded.length ? worded.reduce((a, b) => (b.at > a.at ? b : a)) : sources[0]!);
      if (wasHeld && !whole && requestHeld(this.store, request)) throw new ApiError(409, "대표가 통째로 나중에 하기로 한 요청이라 덧붙인 말만 지금 할 일로 나눌 수 없습니다. 덧붙이지 않았고 대표에게 남긴 말도 없습니다. 지금 할 새 일이면 새 요청(create)으로 넘기고, 미룬 일까지 시작하라는 말이면 resume 을 부르세요", "request_held");
      const replied = input.reply?.trim() ? recordSecretaryAnswer(this.store, secretary, input.reply, { news: false }) : null;
      this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm));
      return { delivery, replied };
    });
    if (booting) void (booting as Promise<void>).catch(e => console.warn(`${project.name} 요청을 받을 총괄을 띄우지 못했습니다:`, (e as Error).message));
    this.markDelegated(secretary);
    if (replied) this.markAnswered(secretary);
    await this.port.pump(delivery.memberId);
    return { request: book.request(request.id)!, created: true, deliveryId: delivery.id, ...(replied ? { replyMessageId: replied.id } : {}),
      ...(!reopen && later.any && later.off ? { notice: LATER_UNLISTED } : wasHeld && delivery.wake ? { notice: "이 말은 보류가 아니라 지금 할 일로 넘겼습니다" } : {}), ...(delivery.wake ? {} : { held: true }),
      ...(reopen ? { reopened: true, notice: "끝났다고 알린 지 얼마 안 된 요청이라 서버가 다시 열어 덧붙였습니다(대표에게는 '반영할게요'처럼 이어서 답하세요)" } : {}) };
  }

  /**
   * 0.5.1: 대표가 시킨 일을 나중으로 미뤘다(request 도구 hold). 한 거래에서: 보류를 적고, 아직 안 나간 지시를 거두고, 팀 소식의 기록 글과 PM 에게 `[비서 요청 #rq 보류]` 를 남긴다.
   * 하던 턴은 끊지 않는다(PM 이 정리시킨다). 이미 미룬 일이면 이유만 고치고 created false. 어느 일인지 정하지 못하면 409 request_task_choose 로 목록을 돌려주고 아무것도 바꾸지 않는다.
   */
  async holdRequest(member: Member, input: RequestHoldInput): Promise<RequestHoldResult> {
    const { secretary, project, request, sources, source } = this.heldSource(member, input), book = this.requireBook();
    if (CLOSED_STAGES.has(request.stage)) throw new ApiError(409, request.stage === "dropped" ? "이미 취소한 요청이라 미룰 일이 없습니다" : "이미 끝난 요청이라 미룰 일이 없습니다. 이어지는 일이면 새 요청(create)으로 넘기세요", "request_closed");
    const plan = planHold(this.store, request, input), why = input.note?.trim() || null;
    if (alreadyHeld(this.store, request, plan)) {
      if (why) this.store.transaction(() => applyHold(this.store, request, plan, why, source));
      const replied = this.replyWithoutChange(secretary, input.reply);
      return { request: book.request(request.id)!, created: false, deliveryId: null, tasks: heldNames(this.store, request), ...(replied ? { replyMessageId: replied.id } : {}) };
    }
    const { did, ...sent } = await this.tellPm(secretary, project, request, input.reply, () => {
      const did = applyHold(this.store, request, plan, why, source);
      return { did, names: did.tasks.map(t => t.text), record: "chat.request_hold_record" as const, text: formatRequestHold(request.id, request.summary, sources, null, plan.whole ? [] : did.tasks, did) };
    });
    return { ...sent, doers: did.doers };
  }

  /**
   * 0.5.1: 미룬 일이나 막힌 일을 대표가 다시 시작하라고 했다(request 도구 resume). 보류와 막힘을 풀고, 적어 둔 지시나 기다림이 있으면 때를 지금으로 당기고, PM 에게 `[비서 요청 #rq 다시 시작]` 을 넣는다.
   * 지금 하고 있는 일이면 아무것도 바꾸지 않고 running 으로 알린다(reply 도 남기지 않는다: 대표에게 '다시 시작할게요'가 거짓이 된다).
   */
  async resumeRequest(member: Member, input: RequestHoldInput): Promise<RequestHoldResult> {
    const { secretary, project, request, sources } = this.heldSource(member, input);
    if (CLOSED_STAGES.has(request.stage)) throw new ApiError(409, `이미 ${request.stage === "dropped" ? "취소한" : "끝난"} 요청입니다. 다시 할 일이면 새 요청(create)으로 넘기세요`, "request_closed");
    const plan = planResume(this.store, request, input.tasks);
    if (plan.running) return { request, created: false, deliveryId: null, tasks: [], running: plan.running };
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    const { did: _, ...sent } = await this.tellPm(secretary, project, request, input.reply, () => {
      const did = applyResume(this.store, request, plan, Date.now());
      return { did, names: did.tasks.map(t => t.text), record: "chat.request_resume_record" as const, done: did.done, text: formatRequestResume(request.id, request.summary, sources, note, did.tasks, did.served, did.done) };
    });
    return sent;
  }

  /** hold·resume 의 앞부분: 요청과, 그렇게 말한 대표 글. */
  private heldSource(member: Member, input: RequestHoldInput) {
    const secretary = this.requireSecretary(member), project = this.store.requireProject(secretary.projectId);
    this.port.requireActive(project);
    const request = this.requireBook().request(bareId(input.requestId));
    if (!request || request.projectId !== project.id) throw new ApiError(404, `요청을 찾을 수 없습니다: ${input.requestId}`, "request_not_found");
    const messages = this.ownerSources(project.id, input.sourceMessageIds);
    requireFreshWords(this.store, secretary, messages);
    return { secretary, project, request, sources: requestSources(this.store.db, messages.map(m => ({ id: m.id, body: m.body, at: m.at }))), source: messages.reduce((a, b) => (b.at > a.at ? b : a)) };
  }
  /** 장부를 바꾸고(change) 같은 거래에서 기록 글, PM 전달, 대표에게 할 한 줄을 남긴다. */
  private async tellPm<T>(secretary: Member, project: Project, request: OwnerRequest, reply: string | null | undefined, change: () => { did: T; names: string[]; record: "chat.request_hold_record" | "chat.request_resume_record"; text: string; done?: boolean }): Promise<RequestHoldResult & { did: T }> {
    let pm = this.store.getConductor(project.id), booting: Promise<void> | null = null;
    const { did, names, delivery, replied } = this.store.transaction(() => {
      if (!pm && project.runnerEnabled) {
        const spawn = this.port.beginConductor(project, true);
        pm = spawn.member;
        booting = spawn.ready;
      }
      if (!pm) throw new ApiError(409, "요청을 받을 PM이 없습니다. 실행이 꺼진 프로젝트입니다", "request_no_pm");
      const { did, names, record: code, text, done } = change();
      const record = this.store.createMessage({ projectId: project.id, who: secretary.name, kind: "지시", channel: "team", text: textRef(code, { id: request.id, summary: clipLine(names.join(", ") || request.summary, 200) }) });
      const delivery = this.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "request", wake: true, refType: "message", refId: record.id, text });
      if (done) markDelivery(this.store, "resumed", delivery.id, request.id, delivery.createdAt);
      const replied = reply?.trim() ? recordSecretaryAnswer(this.store, secretary, reply, { news: false }) : null;
      this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm));
      return { did, names, delivery, replied };
    });
    if (booting) void (booting as Promise<void>).catch(e => console.warn(`${project.name} 요청을 받을 총괄을 띄우지 못했습니다:`, (e as Error).message));
    this.markDelegated(secretary);
    if (replied) this.markAnswered(secretary);
    await this.port.pump(delivery.memberId);
    return { did, request: this.requireBook().request(request.id)!, created: true, deliveryId: delivery.id, tasks: names, ...(replied ? { replyMessageId: replied.id } : {}) };
  }

  /**
   * 0.3.1(T07): 취소한 요청의 일을 거둔다(cancelRequest 의 거래 안). 이은 지시 가운데 아직 나가지 않은 것은 거두고, 들어간 지시의 팀장이 지금 그 일을 하는 턴
   * (turnDeliveryIds: 보고 보완·결재 답으로 이어진 앞 실행까지)이면 급한 취소 알림을 넣고(멈춤은 커밋 뒤), 그 팀장이 이 일을 맡은 뒤 올린 열린 결재(도구 승인·
   * 사용 한도 카드는 빼고)를 '취소됨'으로 닫는다. 그 팀장이 쉬는 중이면 멈출 것이 없다.
   */
  private haltRequestWork(request: OwnerRequest, said: Message): { halt: CancelHalt; stops: { member: Member; delivery: Delivery }[]; told: string[]; jobs: string[] } {
    const jobs: string[] = [];
    const halt: CancelHalt = { withdrawn: 0, stopping: [], continuing: [], closedDecisions: 0, keptDecisions: 0 };
    const stops: { member: Member; delivery: Delivery }[] = [];
    // 멈출 턴은 없고 글만 넣은 팀장(커밋 뒤에 바로 보낸다).
    const told: string[] = [];
    const linked = new Set(request.links.map(link => link.deliveryId));
    const since = new Map<string, string>();
    for (const link of request.links) {
      const delivery = this.store.getDelivery(link.deliveryId);
      if (delivery && (delivery.status === "queued" || delivery.status === "held") && this.store.withdrawQueued(link.deliveryId, "대표가 요청을 취소해 서버가 거뒀습니다")) {
        checksBook(this.store).forgetDelivery(link.deliveryId);
        halt.withdrawn++;
        continue;
      }
      const at = since.get(link.memberId);
      if (!at || link.createdAt < at) since.set(link.memberId, link.createdAt);
    }
    for (const [memberId, from] of since) {
      const worker = this.store.getMember(memberId);
      if (!worker || worker.kind !== "worker") continue;
      const turnIds = turnDeliveryIds(this.store, worker);
      // 0.5.0: 이 요청의 턴이 맡긴 일은 서버가 멈춘다(커밋 뒤). 다른 일과 한 턴에 맡긴 것은 어느 일의 것인지 몰라 그대로 두고 팀장에게 맡긴다.
      const mine = (this.port.jobs?.(worker) ?? []).filter(job => { const run = job.turn ? this.store.getExecutionJournal(job.turn) : null; return !!run && [...chainDeliveryIds(this.store, worker.id, [run])].some(id => linked.has(id)); });
      const halted = mine.filter(job => this.onlyRequestWork(worker, chainDeliveryIds(this.store, worker.id, [this.store.getExecutionJournal(job.turn!)!]), request, linked));
      jobs.push(...halted.map(job => job.id));
      const head = `대표가 이 일을 취소했습니다(비서 요청 '${quotedInline(clipLine(request.summary, 120))}'). 대표 원문: "${quotedInline(clipLine(said.body, 300))}".`;
      if (!(this.port.isBusy(worker) && [...turnIds].some(id => linked.has(id)))) {
        // 0.5.0: 턴은 끝났지만 이 일로 띄운 뒤 작업(하위 에이전트·빌드)이 아직 돈다. 멈출 턴은 없고, 이 상태의 팀장은 글을 바로 받는다.
        const behind = this.store.backgroundAwaitingRuns(worker.id).filter(run => [...chainDeliveryIds(this.store, worker.id, [run])].some(id => linked.has(id)));
        if (!behind.length && mine.length) {
          this.store.enqueue({ projectId: worker.projectId, memberId: worker.id, kind: "system", wake: true, urgent: true,
            text: formatSystem(`${head} ${halted.length ? `이 일로 서버에 맡긴 것(${halted.map(job => job.name).join(", ")})은 서버가 멈췄다.` : ""}${mine.length > halted.length ? " 다른 일과 함께 맡긴 것이 남아 있다. 이 일의 것이면 run stop 으로 뺀다." : ""} 더 진행하지 않는다. 고친 파일은 되돌리거나 지우지 말고 그대로 둔다(정리는 PM 이 정한다). 지금까지 한 것과 남은 상태를 post(알림) 한 줄로 남기고 턴을 끝낸다.`) });
          (halt.background ??= []).push(worker.name);
          told.push(worker.id);
        } else if (behind.length) {
          const only = this.store.backgroundAwaitingRuns(worker.id).length === behind.length && this.onlyRequestWork(worker, chainDeliveryIds(this.store, worker.id, behind), request, linked);
          this.store.enqueue({ projectId: worker.projectId, memberId: worker.id, kind: "system", wake: true, urgent: true,
            text: formatSystem(`${head} 이 일로 뒤에서 돌고 있는 작업(하위 에이전트·빌드·명령)도 지금 멈추고 더 진행하지 않는다.${only ? "" : " 다른 일로 돌리는 뒤 작업은 그대로 둔다."} 고친 파일은 되돌리거나 지우지 말고 그대로 둔다(정리는 PM 이 정한다). 지금까지 한 것과 남은 상태를 post(알림) 한 줄로 남기고 턴을 끝낸다.`) });
          (halt.background ??= []).push(worker.name);
          told.push(worker.id);
        } else if (this.port.programs?.(worker)) (halt.programs ??= []).push(worker.name);
      } else {
        if (this.onlyRequestWork(worker, turnIds, request, linked)) {
          const notice = this.store.enqueue({ projectId: worker.projectId, memberId: worker.id, kind: "system", wake: true, urgent: true,
            text: formatSystem(`${head} 하던 일을 지금 멈추고 더 진행하지 않는다. 고친 파일은 되돌리거나 지우지 말고 그대로 둔다(정리는 PM 이 정한다). 지금까지 한 것과 남은 상태를 post(알림) 한 줄로 남기고 턴을 끝낸다.`) });
          stops.push({ member: worker, delivery: notice });
          halt.stopping.push(worker.name);
        } else {
          // 검토 뒤(flows-1): 같은 턴에 다른 일(다른 요청의 지시 등)이 함께 있다. 턴을 끊으면 그 일까지 멈추고, 그 지시는 이미 들어가 다시 오지 않는다.
          // 멈추지 않고 '이 일만 그만둔다'를 급하게(턴 끝에 맨 먼저) 넣는다.
          this.store.enqueue({ projectId: worker.projectId, memberId: worker.id, kind: "system", wake: true, urgent: true,
            text: formatSystem(`${head} 이 요청의 일만 그만둔다. 같은 턴에 함께 받은 다른 일은 계속한다. 이 일로 고친 파일은 되돌리거나 지우지 말고 그대로 둔다(정리는 PM 이 정한다). 이 일을 어디까지 했는지는 다음 보고에 함께 적는다.`) });
          halt.continuing.push(worker.name);
        }
      }
      for (const decision of this.store.listOpenDecisionsByMember(worker.id)) {
        if (decision.kind || decision.createdAt < from) continue;
        // 그 결재를 연 실행(결재 답으로 이어진 앞 실행까지)이 이 요청의 지시를 실었을 때만이다(그 뒤 다른 일로 연 결재는 그대로 둔다).
        const opened = executionAt(this.store, worker.id, decision.createdAt);
        const chain = opened ? chainDeliveryIds(this.store, worker.id, [opened]) : null;
        if (!chain || ![...chain].some(id => linked.has(id))) continue;
        // 검토 뒤(flows-1): 그 실행에 다른 일도 함께 실렸으면 어느 일의 결재인지 서버가 모른다. 닫지 않고 PM 에게 알린다(haltLine).
        if (!this.onlyRequestWork(worker, chain, request, linked)) { halt.keptDecisions++; continue; }
        try {
          this.store.closeDecision(decision.id, { kind: null, reason: textRef("card.closed_request_cancelled"), by: "시스템" });
          halt.closedDecisions++;
        } catch (e) { if (!(e instanceof ApiError)) throw e; }
      }
    }
    return { halt, stops, told, jobs };
  }

  /**
   * 검토 뒤(flows-1): 이 전달들(그 팀장의 턴, 또는 결재를 연 실행과 그 앞 실행)의 일이 이 요청의 일뿐인가(noteTeamReport 의 touched·otherWork 와 같은 기준).
   * 이 요청에 잇지 않은 지시·대표 직접 글이 있거나, 이 요청에 이은 지시가 아직 열린 다른 요청에도 이어져 있으면 아니다.
   */
  private onlyRequestWork(worker: Member, ids: ReadonlySet<string>, request: OwnerRequest, linked: ReadonlySet<string>): boolean {
    const book = secretaryBook(this.store);
    if (hasOtherWork(this.store, worker, ids, linked)) return false;
    return !book.linksByDeliveries([...ids]).some(link => link.requestId !== request.id && link.memberId === worker.id && !CLOSED_STAGES.has(book.request(link.requestId)?.stage ?? "dropped"));
  }

  /** 요청 추적판(GET /api/projects/:id/requests, requests 도구): 열린 요청 전부 + 끝난 요청 최근 closedLimit 개. 표가 없으면 빈 목록. */
  listRequests(projectId: string, closedLimit?: number): OwnerRequestList {
    this.store.requireProject(projectId);
    return secretaryBook(this.store).list(projectId, closedLimit);
  }

  /** 요청 하나(requests 도구의 request_id). 다른 프로젝트면 404 request_not_found. */
  getRequest(projectId: string, requestId: string): OwnerRequest {
    const request = secretaryBook(this.store).request(bareId(requestId));
    if (!request || request.projectId !== projectId) throw new ApiError(404, `요청을 찾을 수 없습니다: ${requestId}`, "request_not_found");
    return request;
  }

  /**
   * PM 이 대표에게 알릴 것을 남긴다(owner_notify). 한 거래에서: 팀 소식의 기록 글(쓴 이 PM, 종류 완료·막힘·알림) + 비서 소식 항목
   * (요청의 완료 → request_done, 요청의 막힘 → request_blocked(급함), 그 밖은 owner_notify: 막힘·결재는 급함) + request_id 의 단계(완료 → done, 막힘 → blocked).
   * 이미 끝난(done·dropped) 요청에 되풀이로 오면 아무것도 남기지 않고 앞서 남긴 알림 글과 alreadyClosed 로 돌려준다(같은 알림이 비서·대표에게 두 번 가지
   * 않게. 취소된 요청의 정리 결과 한 번은 받는다). 이 턴은 보고한 것으로 친다.
   * 0.3.5: 완료인데 요청에 빈 항목이 있으면 409 items_left 로 두 번까지 돌려보내고, 그다음은 요청을 닫지 않고 '일부 끝'으로 전한다(flows/checks.ts checkNotify).
   * 오류: pm_only(403)·owner_notify_empty(400)·request_not_found(404)·decision_not_found(404)·items_left(409)·item_not_found(404)·item_result_incomplete(400)·item_worker_said_no(409).
   */
  async ownerNotify(member: Member, input: OwnerNotifyInput): Promise<OwnerNotifyResult> {
    const pm = this.store.requireMember(member.id);
    if (!isPm(this.store, pm)) throw new ApiError(403, "owner_notify 는 비서 모드의 PM(총괄)만 씁니다. 대표에게는 post 로 말하세요", "pm_only");
    const project = this.store.requireProject(pm.projectId);
    this.port.requireActive(project);
    const title = normalizeSpace(input.title ?? "");
    if (!title) throw new ApiError(400, "알릴 제목이 비었습니다", "owner_notify_empty");
    const body = (input.body ?? "").trim();
    const book = secretaryBook(this.store);
    const requestId = input.requestId ? bareId(input.requestId) : null;
    const request = requestId ? book.request(requestId) : null;
    if (requestId && (!request || request.projectId !== project.id)) throw new ApiError(404, `요청을 찾을 수 없습니다: ${input.requestId}`, "request_not_found");
    const decisionId = input.decisionId ? bareId(input.decisionId) : null;
    if (decisionId && this.store.getDecision(decisionId)?.projectId !== project.id) throw new ApiError(404, `결재를 찾을 수 없습니다: ${input.decisionId}`, "decision_not_found");
    const kind: MessageKind = input.kind === "완료" ? "완료" : input.kind === "막힘" ? "막힘" : "알림";
    // 이미 끝난(done·dropped) 요청에 다시 왔다: 같은 알림의 되풀이다. 단계를 바꾸지 않고 팀 소식 기록 글·비서 소식도 다시 만들지 않는다
    // (취소된 요청의 정리 결과 한 번은 받는다: SecretaryBook.closedNoticeOf). 이 턴은 처리한 것으로 친다(보고 보완을 다시 요구하지 않는다).
    // 도구 응답이 '이미 끝난 요청'을 알린다.
    const earlier = request ? book.closedNoticeOf(request) : null;
    const previous = earlier ? this.store.getMessage(earlier) : null;
    if (request && previous) {
      this.port.turnContext(pm.id).posted = true;
      return { message: previous, request, alreadyClosed: true };
    }
    // 0.3.1(재실측 문제 5): 대표가 이 요청에 덧붙인 조건이 아직 PM 에게 들어가지 않았다(이 턴이 끝나야 들어간다). 완료로 닫으면 덧붙인 일이 요청 밖으로 샌다:
    // 닫지 않고 기다리게 한다. 이 턴은 그 덧붙임을 기다리는 턴으로 친다(보고 보완을 묻지 않는다: 덧붙임 전달이 PM 을 다시 깨운다).
    if (request && input.kind === "완료" && !CLOSED_STAGES.has(request.stage) && amendWaiting(this.store, pm, request.id)) {
      this.markDelegated(pm);
      throw new ApiError(409, "덧붙인 조건이 기다려요: 대표가 이 요청에 덧붙인 조건이 아직 들어가지 않아 완료로 닫지 않았습니다. 이 턴을 끝내면 그 덧붙임이 들어갑니다. 반영한 뒤 완료로 알리세요", "request_amend_pending");
    }
    const closing = input.kind === "완료" && !!request && !CLOSED_STAGES.has(request.stage);
    const check = checkNotify(this.store, pm, request, input.kind, input.results);
    const hint = closeRequestHint(this.store, pm, input.kind, request);
    // 0.3.1(재실측 문제 15): 팀 소식 칸에 남는 PM 글은 자료 id 를 자료 이름(「…」)으로 바꾸고 첫 자료를 칩으로 잇고, 그 밖의 내부 번호는 지운다.
    // 비서에게 가는 소식(said)은 원문 그대로다(비서가 자료를 post 의 file_ids 로 잇는다).
    const shown = teamFacing(this.store, project.id, title, body);
    let gathered = false, unmarked: string[] = [], partial = check?.partial ?? null, held: string[] = [], finished: string[] = [], parked = false;
    const message = this.store.transaction(() => {
      // 0.5.1: 대표가 나중에 하라고 한 일이 남았으면 닫지 않고 '일부 끝'으로 받는다. 항목 검사를 껐거나 검사가 고장 나도 같다(거래 안이라 그 사이 온 보류도 본다).
      const later = closing ? heldRest(this.store, request!) : null;
      if (later && later.whole && !later.answered && !partial?.length) {
        // 이 요청에는 끝난 일이 없다. 미루기 전에 이미 다 끝나 보고된 것이면 결과로 받고, 아니면 PM 이 하지 않은 일을 끝냈다고 하는 것이다.
        if (!allReported(this.store, request!)) throw heldError(later.names);
        if (!doneBeforeHold(this.store, request!, later.itemIds)) throw new ApiError(409, `대표가 나중에 하기로 한 일이라 완료로 닫지 않고 보류로 열어 둡니다: ${later.names.join(", ")}. 더 알리지 않아도 됩니다. 미루기 전에 이미 다 끝난 일이면 kind 를 알림으로 남기세요`, "request_held");
        finished = later.itemIds;
        endHolds(this.store, request!.id, null, "done", new Date().toISOString());
      } else if (later) { held = later.names; partial ??= []; }
      // 요청째 미룬 일에 PM 이 번호 없이 남긴 막힘은 맡길 수 없다는 말일 때가 많다. 미룬 일을 막힘으로 옮기지 않고 알림으로 전한다.
      parked = !!request && input.kind === "막힘" && !input.blockedItems?.length && !CLOSED_STAGES.has(request.stage) && requestHeld(this.store, request);
      // '일부 끝'은 완료가 아니다: 팀 소식에도 알림으로 남긴다.
      // 칸을 적는다: 전환 앞에 올린 결재의 답을 처리하는 턴이면 PM 의 글은 대표 대화로 가는데, 이 기록은 비서가 말로 전하므로 두 번 보이지 않게 한다.
      const message = this.store.createMessage({ projectId: project.id, memberId: pm.id, who: pm.name, kind: partial ? "알림" : kind, title: shown.title, body: shown.body, decisionId, fileId: shown.fileId, channel: "team" });
      // 배정 확인은 이 글을 PM 의 게시로 친다(대표 대신 비서에게 알렸으니 확인 글을 따로 남기지 않아도 된다).
      this.store.noteDelegationPost(pm.id, `${title}\n${body}`);
      // 0.3.1(T19): 값은 「」로 감싼다(역슬래시 따옴표를 비서가 옮기지 않게).
      const said = `${bracketed(clipLine(title, 120))}${body ? ` / ${bracketed(clipLine(body, DIGEST_BODY_MAX))}` : ""}`;
      // 0.3.1(C5): 비서가 읽는 소식에서도 PM 은 'PM' 이다(저장된 이름 'X 총괄' 을 대표에게 옮기지 않게).
      // 취소한(dropped) 요청의 정리 알림은 단계를 바꾸지 않고 아래 owner_notify 로 남긴다(T07: '멈췄어요'를 바로 전하게 급함).
      settleByNotice(this.store, check, message.id);
      if (finished.length) checksBook(this.store).settleByServer(finished, `#${message.id}`);
      // 0.3.5: 이어진 요청마다 남은 수(checks 가 on 일 때만, 아니면 빈 글). 덧붙이면 그만큼 소식 한 줄의 한도를 늘린다.
      const counts = partial ? "" : countsLine(this.store, pm, request);
      // 0.5.0: 소식은 보고의 앞만 싣는다. 잘렸으면 전체를 여는 법을 붙인다(대표가 길게 달라고 한 보고를 앞부분만 전하고 되묻지 않게).
      const secretary = this.store.getSecretary(project.id), length = Array.from(normalizeSpace(body)).length;
      const whole = length > DIGEST_BODY_MAX && secretary && mayRecall(this.store, secretary) ? ` (보고 ${length.toLocaleString("en-US")}자의 앞부분이다. 대표가 자세히 달라고 한 것이면 \`recall\` {"open":"${message.id}"} 로 전체를 읽고 빠뜨리지 않고 전한다)` : "";
      const room = counts || whole ? { max: DIGEST_COUNTS_MAX } : {};
      if (request && partial) {
        noteDigest(this.store, project.id, { kind: "owner_notify", wake: true, urgent: true, refType: "message", refId: message.id, requestId: request.id, max: DIGEST_COUNTS_MAX,
          text: `요청 #${request.id} ${bracketed(clipLine(request.summary, 80))} 일부 끝 — ${partialText(this.store, request, partial, held)} — ${PM_LABEL}: ${said} #${message.id}${whole}` });
      } else if (request && request.stage !== "dropped" && !parked && (input.kind === "완료" || input.kind === "막힘")) {
        book.setStage(request.id, input.kind === "완료" ? "done" : "blocked", clipLine(body ? `${title} — ${body}` : title, REQUEST_SUMMARY_MAX));
        // 0.3.1(R2): 요청판 '결과 보기'가 이 글로 간다.
        book.setResultMessage(request.id, message.id);
        if (input.kind === "막힘") unmarked = notePmBlock(this.store, pm, request, { message, named: input.blockedItems, results: input.results });
        // 0.3.1(T13): 끝난 요청에 묶인 한 번짜리 결정은 '지난 결정'으로 내린다(지침에서 빠진다).
        if (input.kind === "완료") {
          retireRequestDecisions(this.store, project.id, request.id);
          // 0.3.2(4차 실측): 되돌리기가 끝났는데 원래 요청이 '만들기 끝남(PM 정리 중)'으로 남았다(1/2). PM 이 잊어도 서버가 함께 끝낸다. 소식은 이 완료 하나다.
          const reverted = book.revertedLeftOpen(request.id);
          if (reverted) {
            book.setStage(reverted, "done", clipLine(`되돌림 — ${title}`, REQUEST_SUMMARY_MAX));
            book.setResultMessage(reverted, message.id);
            retireRequestDecisions(this.store, project.id, reverted);
          }
        }
        noteDigest(this.store, project.id, {
          // 요청의 끝(완료)도 막힘처럼 바로 전한다(12-20 실측: 묶음 창 120초로 2분 25초 늦음). 대표가 맡긴 일의 결과다.
          kind: input.kind === "완료" ? "request_done" : "request_blocked", wake: true, urgent: true, refType: "message", refId: message.id, requestId: request.id,
          text: `요청 #${request.id} ${bracketed(clipLine(request.summary, 80))} ${input.kind === "완료" ? "끝" : "막힘"} — ${PM_LABEL}: ${said} #${message.id}${whole}${counts}`, ...room,
        });
      } else {
        const cancelled = request?.stage === "dropped";
        // 0.3.4: 그 밖의 알림과 아직 열린 결재의 덧말(카드는 서버가 따로 전한다)은 모아 둔다. PM 이 급하다고 했거나, 대표가 PM 에게 직접 한 말에 답하는 턴이면 바로 간다.
        const openCard = !!decisionId && this.store.getDecision(decisionId)?.status === "open";
        const quiet = !cancelled && !input.urgent && (input.kind === "알림" ? !decisionId || openCard : input.kind === "결재" && openCard)
          && !turnDeliveries(this.store, pm.id).some(isOwnerChat);
        gathered = quiet;
        // 0.3.1(C4·T08): 완료(요청이 없어도)·막힘·결재·결재 답의 결과(decision_id 를 단 알림)·취소 정리는 급함(3초 모아 바로). 그 밖의 알림만 창을 기다린다.
        noteDigest(this.store, project.id, {
          kind: quiet ? "owner_quiet" : "owner_notify", wake: true, urgent: input.kind !== "알림" || !!input.urgent || cancelled || !!decisionId, refType: "message", refId: message.id, requestId: request?.id ?? null,
          text: `${PM_LABEL} 알림(${input.kind}): ${said}${decisionId ? ` (결재 #${decisionId})` : ""}${request ? ` (요청 #${request.id}${cancelled ? ", 취소한 요청의 정리" : ""})` : ""} #${message.id}${whole}${cancelled ? "" : counts}`, ...room,
        });
      }
      return message;
    });
    this.port.turnContext(pm.id).posted = true;
    const left = partial ? [...partial, ...held] : null;
    const notes = [...(check?.dropped ?? []).map(why => `적지 않은 답: ${why}`), ...unmarked.map(why => `적지 않은 막힌 항목: ${why}`), ...(parked ? ["대표가 나중으로 미룬 요청이라 막힘으로 옮기지 않았습니다. 보류는 그대로입니다. 미룬 일이 따로 막힌 것이면 blocked_items 에 그 항목을 적으세요"] : []), ...(hint ? [hint] : [])];
    return { message: this.store.requireMessage(message.id), request: request ? book.request(request.id) : null, ...(gathered ? { gathered: true as const } : {}),
      ...(left ? { partial: left } : {}), ...(left && left.length === held.length ? { heldOnly: true as const } : {}), ...(notes.length ? { notes } : {}) };
  }

  // ---- S5 소식 묶음 ----
  /**
   * 닫는 때가 지난 소식 창을 닫아 비서에게 news 전달 한 건(깨움, refType 없음)으로 보낸다(30초 틱과, 급한 항목이 들어온 커밋 뒤 Store.onDigestDue).
   * 보관된(보관 중인) 프로젝트·모드가 꺼진 프로젝트·비서가 없는 프로젝트는 보내지 않고 창을 열어 둔다(다시 켜면 그때 나간다). 넣은 전달을 돌려준다.
   */
  flushDigests(projectId?: string, now = Date.now()): Delivery[] {
    const book = secretaryBook(this.store);
    if (!book.available()) return [];
    const at = new Date(now).toISOString();
    const sent: Delivery[] = [];
    for (const window of book.dueWindows(at, projectId)) {
      const project = this.store.getProject(window.projectId);
      if (!project || project.archived || this.port.archiving(project.id) || !this.store.secretaryModeOn(project.id)) continue;
      const secretary = this.store.getSecretary(project.id);
      if (!secretary) continue;
      // 재실측 문제 12: 같은 흐름의 다음 소식이 곧 올 수 있으면(이어질 소식을 낸 PM·팀장이 아직 일하는 중) 창을 잠깐 더 연다.
      const hold = this.port.holdNews?.(book.items(window.id), now) ?? null;
      if (hold !== null) { book.setClosesAt(window.id, new Date(hold).toISOString()); this.store.onDigestScheduled?.(project.id, hold); continue; }
      let carried: number | null = null;
      const delivery = this.store.transaction(() => {
        // 그 사이 다른 호출이 이미 보냈으면 건너뛴다.
        if (book.openWindow(project.id)?.id !== window.id) return null;
        const all = book.items(window.id);
        // 0.3.4: 모아 두는 소식은 제때가 되어야 나간다(먼저 나가는 결재·완료 글에 얹지 않는다). 하나라도 때가 되면 모아 둔 것을 한 글로 함께 보낸다.
        const quiet = all.filter(item => item.kind === "owner_quiet");
        const later = quiet.some(item => quietDue(item) <= now) ? [] : quiet;
        const items = later.length ? all.filter(item => item.kind !== "owner_quiet") : all;
        // 0.5.0: 비서가 멈춘 동안 이미 알림으로 나간 소식으로는 깨우지 않는다. 버리지 않고 다음 봉투에 얹는다.
        const wake = items.some(toTell);
        if (!wake && !items.some(item => item.alertedAt)) { if (later.length) { carried = Math.min(...later.map(quietDue)); book.setClosesAt(window.id, new Date(carried).toISOString()); } return null; }
        const delivery = this.store.enqueue({ projectId: project.id, memberId: secretary.id, kind: "news", wake, text: formatDigest(items) });
        book.markSent(window.id, delivery.id, at);
        if (later.length) carried = book.carryQuiet(window, later);
        return delivery;
      });
      if (carried !== null) this.store.onDigestScheduled?.(project.id, carried);
      if (!delivery) continue;
      sent.push(delivery);
      void this.port.pump(secretary.id);
    }
    return sent;
  }

  // ---- S7 결재에 비서가 대표 말로 답하기 ----
  /**
   * 비서가 대표의 대화 글을 근거로 결재에 답한다(decision_answer). 검사:
   * - 결재: 같은 프로젝트, 열림, 사용 한도·도구 승인 카드가 아님(대표만 답한다).
   * - 근거 글: 이 프로젝트의 대표 글(mine), 대표 대화(팀 소식 아님), 비지 않음, 12시간 안.
   *   0.3.1(T12): 한 대표 글('둘 다 추천대로')을 여러 결재의 근거로 쓸 수 있다(결재마다 고른 것은 비서가, 대표 원문은 같은 글). 막는 것은 같은 결재에 다른 답뿐이다.
   * - choice 는 그 카드의 선택지, note ≤ 2000자, 둘 다 없으면 거절.
   * 그다음 HTTP 답 길과 같은 검사(같은 답이면 그대로·다른 답이면 409 checkAnswer, 실행기 연결 requireReachable, 한 카드에 한 답씩)를 거쳐
   * OwnerFlows.answerDecision 의 비서 갈래로 답한다(물은 팀장에게 '[대표 답(비서 전달) …]', PM 에게 '비서가 대표 말 "…"로 답했습니다').
   * 오류: secretary_only(403)·secretary_mode_off(409)·decision_not_found(404)·usage_notice_owner_only(403)·tool_permission_owner_only(403)·decision_closed(409)·
   * decision_answer_source_invalid(400)·decision_answer_source_stale(409)·decision_answer_source_used(409)·decision_answer_note_too_long(400)·
   * decision_item_confirm(되돌리기 어려운 일: 목록의 항목 400, 보통 결재 409)·decision_answer_before_card(409: 결재보다 먼저 쓴 글)·decision_answer_empty(400)·decision_option_unknown(400)·decision_note_required(400)·project_disconnected(409)·runner_disconnected_manual_only(409).
   */
  async answerDecision(member: Member, input: SecretaryAnswerInput): Promise<Decision> {
    const secretary = this.requireSecretary(member);
    const decisionId = bareId(input.decisionId);
    const decision = this.store.getDecision(decisionId);
    if (!decision || decision.projectId !== secretary.projectId) throw new ApiError(404, `결재를 찾을 수 없습니다: ${input.decisionId}`, "decision_not_found");
    this.port.requireActive(this.store.requireProject(decision.projectId));
    if (decision.kind === "usage_limit") throw new ApiError(403, "사용 한도 알림은 대표만 답할 수 있습니다. 대표에게 앱에서 고르라고 알리세요", "usage_notice_owner_only");
    if (decision.kind === "tool_permission") throw new ApiError(403, "도구 승인 요청은 대표만 답할 수 있습니다. 대표에게 앱에서 누르라고 알리세요", "tool_permission_owner_only");
    const sourceId = bareId(input.sourceMessageId);
    if (decision.status !== "open") {
      // 같은 근거 글·같은 답으로 다시 불렀다(응답이 끊겨 다시 부름): 앞 결과를 그대로 돌려준다(HTTP 답 길의 같은 답과 같다). 다른 답이면 아래처럼 거절한다.
      const repeated = this.repeatedAnswer(decision, sourceId, input);
      if (repeated) return repeated;
      throw new ApiError(409, decision.status === "closed" ? "이미 닫힌 결재입니다" : "대표가 이미 답한 결재입니다", "decision_closed");
    }
    const source = sourceId ? this.store.getMessage(sourceId) : null;
    if (!source || source.projectId !== decision.projectId || !source.mine || source.channel === "team" || !source.body.trim()) {
      if (source?.mine && source.projectId === decision.projectId && source.channel !== "team" && source.attachments.length) throw new ApiError(400, WORDLESS_SOURCE, "decision_answer_source_invalid");
      throw new ApiError(400, `결재 답의 근거는 이 프로젝트에서 대표가 쓴 대화 글이어야 합니다: ${input.sourceMessageId}`, "decision_answer_source_invalid");
    }
    this.requireAnswerWords(source, input);
    this.refuseNod(source, decision, input);
    if (!input.hold) this.refuseViewed(source, decision);
    if (Date.now() - Date.parse(source.at) > DECISION_ANSWER_SOURCE_MS) throw new ApiError(409, "12시간이 지난 대표 글은 결재 답의 근거로 쓸 수 없습니다. 대표에게 다시 물으세요", "decision_answer_source_stale");
    if (input.hold) {
      if (input.choice || input.note || input.items) throw new ApiError(400, ERROR_CODES.decision_hold_alone.ko, "decision_hold_alone");
      if (!this.port.holdProvisional) throw new ApiError(501, "지원하지 않습니다", "unsupported");
      return this.port.holdProvisional(decision.id);
    }
    this.refuseEarlier(source, decision);
    const note = input.note == null ? null : input.note;
    if (!input.choice && !input.items && note?.trim()) this.refuseDeferral(source, decision, note);
    if (decision.items && !input.items) throw new ApiError(400, `${ERROR_CODES.decision_items_required.ko}. 대표가 말한 항목만 items 로 답하고, 말하지 않은 항목은 비워 두세요`, "decision_items_required");
    if ([note, ...(input.items ?? []).map(i => i.note ?? null)].some(n => n !== null && Array.from(n).length > DECISION_ANSWER_NOTE_MAX)) throw new ApiError(400, `메모는 ${DECISION_ANSWER_NOTE_MAX}자까지입니다`, "decision_answer_note_too_long");
    const held = input.items?.find(i => !i.choice && i.note && isHold(i.note));
    if (held) throw new ApiError(400, `${ERROR_CODES.decision_item_hold.ko}(항목 ${held.id})`, "decision_item_hold");
    if (!decision.items) this.refuseVagueConsent(source, decision, input);
    // 첨부가 있어도 메모가 꼭 필요한 선택지는 지금처럼 메모를 받는다(비서가 고른 것이라 무엇을 적은 것인지 말로 있어야 한다).
    if (!decision.items && !note?.trim() && decision.options.find(o => o.k === input.choice?.trim())?.needsNote) throw new ApiError(400, ERROR_CODES.decision_note_required.ko, "decision_note_required");
    // 0.4.0: 대표가 그 글에 붙인 첨부도 답과 함께 간다. 목록 결재는 첨부를 적는 칸이 없어 전달 글에만 붙인다(viewed-file.ts itemAnswerFiles).
    const files = input.items ? [] : answerFiles(this.store, source, decision).map(f => f.id).filter(id => this.store.getAttachment(id));
    const req: AnswerReq = { choice: input.choice ?? null, note, ...(files.length ? { fileIds: files } : {}), ...(input.items ? { items: input.items.map(({ id, choice, note }) => ({ id, choice, note })) } : {}) };
    const key = `${decision.id}:${req.choice ?? ""}:${req.note ?? ""}:${source.id}:${JSON.stringify(req.items ?? [])}`;
    const running = this.answering.get(key);
    if (running) return running;
    const task = (async () => {
      // HTTP 답 길(POST /api/decisions/:id/answer)과 같은 검사: 같은 답이면 그대로, 다른 답이면 409. 선택지·메모 검사도 여기서 한다.
      const duplicate = this.store.checkAnswer(decision.id, req, true);
      if (duplicate) return duplicate;
      // 0.4.0: 이 결재를 달아 물은 말에 그렇다고 했으면, 항목마다 한 말은 물어본 앞 글에 있다.
      const confirmed = confirmedDecision(this.store, source, decision);
      // 제안 뒤에 이 결재를 짚어 한 말이면 제안의 물음은 이 답과 상관없다.
      const offered = !!suggestionReply(this.store.db, source.id);
      const quotes = input.items ? itemQuotes(decision, input.items, confirmed?.original ? `${originalSaid(this.store, confirmed) ?? ""}. ${source.body}` : source.body,
        confirmed?.original || offered ? null : confirmedQuestion(this.store, source)?.text ?? null) : undefined;
      this.store.requireReachable(decision.projectId, decision.memberId ? this.store.getMember(decision.memberId) : null);
      // 0.3.1(재실측 문제 6): 근거가 비서가 choices 로 물은 바로 뒤의 짧은 답('ㅇㅇ ㄱㄱ')이면 그 질문과 원래 지시 글을 근거 원문에 함께 싣는다.
      // 0.4.0: 예약으로 따로 잡은 말은 물은 직원에게 전하지 않는다(지금 하지 않는 일이다).
      const quote = (confirmed ? questionQuote(this.store, confirmed, source.body) : offered ? null : confirmQuote(this.store, source)) ?? withoutScheduled(this.store.db, source);
      const answered = this.port.answerDecision(decision.id, req, { secretary, sourceMessageId: source.id, quote: clipText(quote, ANSWER_QUOTE_MAX), ...(quotes ? { quotes } : {}) });
      // 동시에 온 다른 답(대표가 앱에서 누른 것)이 이 답의 결과를 받아 가지 않게 다시 본다.
      if (!this.store.checkAnswer(decision.id, req, true)) throw new ApiError(409, "결재가 변경되었습니다. 새로 불러온 뒤 다시 답하세요", "decision_changed");
      return answered;
    })();
    this.answering.set(key, task);
    try { return await task; }
    finally { if (this.answering.get(key) === task) this.answering.delete(key); }
  }

  /** 0.4.0: 예약으로 들어온 글과 통째로 예약한 글로는 결재에 답하지 못한다. 일부만 예약한 글이면 이 결재에 답한 말을 인용해야 하고, 그 말이 예약한 부분과 겹치지 않아야 한다. */
  private requireAnswerWords(source: Message, input: SecretaryAnswerInput): void {
    const mark = scheduledMark(this.store.db, source.id);
    if (!mark) return;
    const said = input.items ? input.items.map(i => i.quote) : [input.quote ?? ""];
    if (mark.part && said.every(words => words.trim() && !scheduledMark(this.store.db, source.id, words))) return;
    throw new ApiError(409, `${ERROR_CODES.scheduled_quote_not_answer.ko}. ${mark.part ? `글의 일부(${bracketed(mark.quote)})만 예약한 글입니다. 다른 부분에서 이 결재에 답했으면 그 말만 ${input.items ? "items 의 quote" : "user_quote"} 에 그대로 실어 다시 부르고, 아니면 ` : ""}대표에게 이 결재를 따로 물으세요`, "scheduled_quote_not_answer");
  }

  /**
   * 0.4.0: 비서가 먼저 건 말에 한 짧은 답은 결재 답이 아니다: 제안의 답, 아침 브리핑 뒤의 '응'·'고마워'.
   * 제안 뒤에 바로 쓴 짧은 글이라도 이 결재의 제목이나 선택지에만 있는 낱말로 짚었으면('버튼은 파랑으로 해') 받는다. '첫 번째'나 제안이 물은 일의 낱말은 제안을 두고 한 말일 수 있어 치지 않는다.
   * 세우는 것(hold)은 답이 아니다. '기다려'까지 물리치면 추천안으로 먼저 하는 일이 그대로 시작되므로, 제안 뒤에는 기다리라는 말이거나 이 결재를 짚어 한 말일 때만(되묻기 전에 세운다: holdFirst), 브리핑 뒤에는 좋다거나 고맙다는 맞장구가 아니면 받는다.
   * 브리핑에서 정할 것이 이 결재 하나뿐이고 추천까지 들은 뒤 '그렇게 해 줘'라고 했으면 추천으로 답할 때만 된다. 정할 것이 여럿이면 짧은 글은 이 결재를 가리키는 말이 있어야 한다('빨리 해 줘'로는 모른다).
   */
  private refuseNod(source: Message, decision: Decision, input: SecretaryAnswerInput): void {
    const refused = () => new ApiError(409, ERROR_CODES.opener_reply_not_decision.ko, "opener_reply_not_decision");
    const suggested = suggestionReply(this.store.db, source.id);
    const names = [decision, ...(decision.items ?? [])].flatMap(d => [d.title, ...d.options.flatMap(o => [o.k, o.label])]);
    if (suggested && !(suggested.answer === "said" && (input.hold && saysWait(source.body) || !nodOf(source.body) && namesIt(source.body, names, suggested.question)))) throw refused();
    if (input.hold && !["yes", "thanks"].includes(nodOf(source.body) ?? "")) return;
    const briefing = briefingBefore(this.store.db, source.id);
    if (!briefing) return;
    const decide = briefing.facts.decide ?? [], open = this.store.listOpenDecisions(decision.projectId).filter(d => d.kind !== "usage_limit" && d.kind !== "tool_permission");
    if (nodOf(source.body)) {
      const recommended = !decision.items && decision.options.some(o => o.k === decision.rec) && input.choice === decision.rec;
      if (takesIt(source.body) && recommended && decide.length === 1 && decide[0] === decision.id && open.length === 1) return;
      throw refused();
    }
    if ((decide.length > 1 || open.length > 1) && isShort(source.body) && !source.attachments.length && !pointsTo(source.body, names)) throw refused();
  }

  /**
   * 0.4.0: 결재에 걸린 자료를 보며 쓴 글은 그 자료에 대한 말일 수 있어, 그 글만으로는 그 결재에 답하지 못한다(잘못 닫히면 물은 직원이 틀린 답으로 일한다).
   * 비서가 그 결재를 달아 물었고(post 의 decision_id·choices) 대표가 그렇다고 했을 때만 된다. 근거 원문에는 앞 글과 질문이 함께 실린다(confirmQuote).
   */
  private refuseViewed(source: Message, decision: Decision): void {
    if (!saidOverFile(this.store, source, decision) || confirmedDecision(this.store, source, decision)) return;
    throw new ApiError(409, `${ERROR_CODES.viewed_file_not_answer.ko}. 결재를 정한 말로 보이면 post 에 decision_id(${decision.id})를 달아 어떻게 답할지 한 줄로 묻고 choices 는 "네, 답으로 처리"·"아니요"로 주세요. 그렇다고 하면 그 글 번호로 다시 부르세요${this.holdFirst(source, decision)}`, "viewed_file_not_answer");
  }

  /**
   * 0.4.0: 결재가 올라오기 전에 쓴 글은 그 결재를 보고 한 말이 아니다('응 그렇게 해'가 다른 일의 답인데 그 사이 올라온 결재를 추천으로 닫을 수 있다). 앞 결재를 새 판으로 바꾼 카드도 같다.
   * 비서가 그 결재를 달아 물으면 대표의 답은 카드보다 뒤에 쓴 글이라 받는다. 기다리라는 말(hold)은 막지 않는다.
   */
  private refuseEarlier(source: Message, decision: Decision): void {
    if (Date.parse(source.at) >= Date.parse(decision.createdAt)) return;
    throw new ApiError(409, `${ERROR_CODES.decision_answer_before_card.ko}. post 에 decision_id(${decision.id})를 달아 무엇을 정하는지와 추천을 한 줄로 묻고, 대표가 답하면 그 글 번호로 다시 부르세요${this.holdFirst(source, decision)}`, "decision_answer_before_card");
  }

  /**
   * 0.5.0: '그건 내가 직접 보고 정할게'는 아직 정하지 않았다는 말이다. 그 말을 메모로 적어 답하면 카드가 닫혀, 대표는 정할 자리를 잃고 물은 직원은 답을 받은 줄 안다.
   * 정한 말이 섞인 글이면 그 말만 원문 그대로 메모에 적어 답한다.
   */
  private refuseDeferral(source: Message, decision: Decision, note: string): void {
    if (!defers(source.body) || !defers(note) && normalizeSpace(source.body).includes(normalizeSpace(note))) return;
    throw new ApiError(409, `대표가 아직 정하지 않았거나 직접 정하겠다고 한 글이라 결재 답이 아닙니다. 결재는 열어 두었습니다. 대표에게는 정하실 때까지 그대로 두겠다고만 말하세요. 그 글에 이 결재를 정한 말도 있으면 choice 로 고르거나, 그 말만 note 에 원문 그대로 적어 다시 부르세요${this.holdFirst(source, decision)}`, "decision_item_hold");
  }

  /**
   * 0.5.1: 배포·삭제·결제처럼 되돌리기 어려운 결재는 대표의 말에 무엇을 승인하는지 드러나야 승인으로 닫는다('응'·'좋아'는 안 되고 '배포 승인해'는 된다). 비서가 그 결재를 달아 물었거나
   * 대표가 그 글에 답장한 때도 같다. 거절·보류와 안전한 선택지는 짧은 말로도 된다. 같은 말로 승인될 다른 결재가 함께 열려 있으면 이 결재를 가리킨 말이어야 한다.
   * 반영 카드는 보지 않는다: 이 Mac 안의 일이고 되돌릴 수 있다. 목록 결재는 항목마다 본다(itemQuotes).
   */
  private refuseVagueConsent(source: Message, decision: Decision, input: SecretaryAnswerInput): void {
    if (serverCards(this.store).has(decision.id) || !approvesRisky(decision, input) || !input.choice && turnsDown(source.body, decision.title) && !namesApproval(input.note ?? "", decision, {})) return;
    // 자료를 보며 이미 한 말을 비서가 이 결재의 답인지 물어 확인했으면, 정한 말은 앞 글에 있다. 결재가 올라오기 전의 말은 치지 않는다.
    const asked = confirmedDecision(this.store, source, decision), first = asked?.original && this.store.getMessage(asked.original.id);
    const earlier = asked && first && Date.parse(first.at) >= Date.parse(decision.createdAt) ? originalSaid(this.store, asked) : null;
    const said = [withoutScheduled(this.store.db, source), earlier].filter((words): words is string => !!words && namesApproval(words, decision, input));
    const refused = (why: string) => new ApiError(409, `${ERROR_CODES.decision_item_confirm.ko}. ${why} 결재는 열어 두었습니다. post 에 decision_id(${decision.id})를 달아 무엇을 승인하는지 한 문장으로 되물으세요. ${NAME_THE_ACT}${this.holdFirst(source, decision)}`, "decision_item_confirm");
    if (!said.length) throw refused("대표의 말에 무엇을 승인하는지 없어 '응' 같은 짧은 말로는 승인하지 않습니다.");
    const others = this.store.listOpenDecisions(decision.projectId).filter(d => d.id !== decision.id && !d.items && d.kind !== "usage_limit" && d.kind !== "tool_permission" && !serverCards(this.store).has(d.id)
      && d.options.some(o => approvesRisky(d, { choice: o.k }) && said.some(words => namesApproval(words, d, { choice: o.k }))));
    const before = lastSaidBefore(this.store.db, source.id), about = !!before && this.store.getMessage(before.id)?.decisionId === decision.id;
    if (!said.some(words => pointsHere(words, decision, others, about))) throw refused(`같은 말로 승인될 수 있는 결재가 ${others.length + 1}건 열려 있어 어느 것인지 알 수 없습니다.`);
  }

  /** 답이 없으면 추천안으로 곧 시작하는 결재는 되묻는 동안에도 시각이 가서, 대표가 이미 한 말과 다르게 시작할 수 있다. 먼저 세우라고 알린다(viewed-file.ts viewedDecisionLine 과 같은 안내). */
  private holdFirst(source: Message, decision: Decision): string {
    if (decision.provisional?.state !== "waiting") return "";
    return `. 답이 없으면 추천안으로 곧 시작하는 결재입니다. 이 글이 이 결재를 정한 말이거나 기다리라는 말로 보이면, 되묻기 전에 source_message_id(${source.id})와 hold 만 주어 세워 두세요(답이 아니라서 이 글로 됩니다)`;
  }

  // ---- 도움 ----
  /**
   * 이미 답한 결재에 비서가 같은 인자로 다시 답했는가(decision_answer 재호출). 비서가 그 근거 글로 답한 카드이고 고른 것·메모가 같으면(Store.checkAnswer 의
   * 같은 답 판정) 그 결재를 돌려준다. 근거 글·답이 다르거나 대표가 답한 카드면 null(부르는 쪽이 거절한다).
   */
  private repeatedAnswer(decision: Decision, sourceId: string, input: SecretaryAnswerInput): Decision | null {
    if (input.items) {
      if (!input.items.every(i => decision.items?.find(d => d.id === i.id)?.answer?.sourceMessageId === sourceId)) return null;
      try { return this.store.checkAnswer(decision.id, { items: input.items.map(({ id, choice, note }) => ({ id, choice, note })) }, true); } catch { return null; }
    }
    if (decision.answeredBy !== "secretary" || !sourceId || decision.answerSourceMessageId !== sourceId) return null;
    // 같은 근거 글이면 함께 보낸 첨부도 같다.
    try { return this.store.checkAnswer(decision.id, { choice: input.choice ?? null, note: input.note == null ? null : input.note, fileIds: (decision.answerAttachments ?? []).map(f => f.id) }); }
    catch { return null; }
  }

  /**
   * 비서가 이 턴에 요청을 넘겼다: team_assign 처럼 일을 맡긴 턴으로 적는다(MemberFlows.handleAgentTool 과 같은 표지. 도구를 거치지 않고 불러도 같다).
   * 턴 끝에 보고 보완을 요구하지 않고, 대표 글의 답 상태는 배정 확인(noteDelegation)으로 '답함'이 된다.
   */
  private markDelegated(member: Member): void {
    const ctx = this.port.turnContext(member.id);
    if (!ctx.turn) return;
    ctx.delegated = true;
    const at = new Date().toISOString();
    for (const run of this.store.listPendingExecutions().filter(run => run.memberId === member.id)) this.store.saveExecutionJournal({ ...run, reason: "awaiting_delegation", updatedAt: at });
  }

  /** 이 대표 글들을 근거로 든 열린 요청(PM 에게 가는 글의 '다른 부분은 요청 #…에서 다룹니다'). */
  private openRequestsWith(projectId: string, sources: readonly Message[]): OwnerRequest[] {
    const book = secretaryBook(this.store);
    return [...new Set(sources.flatMap(m => book.requestIdsContaining(projectId, m.id)))].flatMap(id => book.request(id) ?? []).filter(r => !CLOSED_STAGES.has(r.stage));
  }

  /** 0.3.5: 이 메모를 이 요청(또는 그 덧붙임)으로 이미 PM 에게 넘겼는가. PM 에게 간 글에는 메모만 줄마다 인용('> ')으로 실려 있다(대표 원문은 따옴표 안).
   * 메모 전체가 같을 때만 넘긴 것이다: 첫 메모가 "예약 버그는 따로 넘김"처럼 둘째 일을 말하기만 해도 들어 있는 글자로 견주면 둘째 일이 빠졌다. */
  private noteHanded(request: OwnerRequest, note: string): boolean {
    if (request.note === note) return true;
    const wanted = normalizeSpace(note);
    return this.store.db.query<{ text: string }, [string, string]>("SELECT text FROM deliveries WHERE project_id = ? AND kind = 'request' AND instr(text, ?) > 0").all(request.projectId, `#${request.id}]`)
      .some(row => (row.text.match(/^>.*(?:\n>.*)*/gm) ?? []).some(block => normalizeSpace(block.replace(/^>/gm, "")) === wanted));
  }

  /**
   * 검토 뒤(flows-8): request 가 아무것도 바꾸지 않고 끝났다(이미 넘긴 요청·이미 취소한 요청·이미 실린 덧붙임). reply 를 주었으면 그래도 대표에게 남기고 답한 것으로 친다
   * (도구 설명이 'reply 를 주면 턴 끝 글 없이 끝낸다'라 비서가 말 없이 끝내면 대표 글이 답 없이 남고 보고 보완 턴이 하나 더 돌았다). reply 가 없으면 null.
   */
  private replyWithoutChange(secretary: Member, reply: string | null | undefined): Message | null {
    if (!reply?.trim()) return null;
    const replied = recordSecretaryAnswer(this.store, secretary, reply, { news: false });
    if (replied) this.markAnswered(secretary);
    return replied;
  }

  /** 0.4.0: 비서의 답 끝에 대표의 약속을 다시 알려 드릴지 묻는 말과 단추를 단다(promises.ts). 예약은 대표가 좋다고 한 뒤에 서버가 만든다. */
  offerPromise(member: Member, args: ScheduleOfferArgs): { asked: string } {
    const secretary = this.requireSecretary(member), { key, facts } = prepareOffer(this.store, secretary, args), lead = args.reply?.trim();
    const message = this.store.transaction(() => {
      const message = recordSecretaryAnswer(this.store, secretary, [...lead ? [lead] : [], withChoices(this.store, facts)].join("\n\n"), { news: false, choices: facts.choices });
      if (message) saveAsked(this.store, secretary.projectId, "promise", key, facts, message.id, schedules(this.store).now());
      return message;
    });
    if (!message) throw new ApiError(409, ERROR_CODES.promise_off.ko, "promise_off");
    this.markAnswered(secretary);
    return { asked: facts.question };
  }

  /** 0.3.1(C3): 비서가 이 턴에 request.reply 로 대표에게 답했다. 턴 끝 글은 버린다(post 와 같다). */
  private markAnswered(member: Member): void {
    const ctx = this.port.turnContext(member.id);
    if (ctx.turn) ctx.posted = true;
    this.port.noteAnswered?.(member.id);
  }

  private requireSecretary(member: Member): Member {
    const current = this.store.requireMember(member.id);
    if (current.kind !== "secretary") throw new ApiError(403, "비서만 쓸 수 있습니다", "secretary_only");
    if (!this.store.secretaryModeOn(current.projectId)) throw new ApiError(409, "아직 비서와 일하지 않는 프로젝트입니다", "secretary_mode_off");
    return current;
  }

  private requireBook() {
    const book = secretaryBook(this.store);
    if (!book.available()) throw new ApiError(503, "요청 추적판을 쓸 수 없습니다", "request_unsupported");
    return book;
  }

  /**
   * 근거인 대표 글들(1~5개, 같은 id 는 한 번). 이 프로젝트에서 대표가 비서에게 쓴 비지 않은 대화 글(channel 없음)이어야 한다.
   * 대표가 PM·팀장을 골라 보낸 비상구 글(channel 'team')은 이미 그쪽에 갔다: 결재 답 근거(decision_answer)처럼 받지 않는다
   * (비서가 그 일을 요청으로 다시 넘겨 PM·팀장이 같은 일을 두 번 받지 않게). 취소(`ownerDirect`)만 받는다: 대표가 PM 에게 직접
   * 그만하라고 한 요청을 비서가 닫는 길이다(일이 두 번 가지 않는다).
   * 0.4.0: 글 없이 첨부만 보낸 글은 일을 넘기거나 덧붙일 때(`filesOnly`)만 받는다. 그 첨부가 PM 에게 가는 길이 이것뿐이다. 취소는 말이 있어야 한다.
   */
  private ownerSources(projectId: string, ids: readonly unknown[] | null | undefined, options: { ownerDirect?: boolean; filesOnly?: boolean } = {}): Message[] {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(bareId).filter(Boolean))];
    if (list.length < 1 || list.length > REQUEST_SOURCES_MAX) throw new ApiError(400, `대표 글 번호(source_message_ids)를 1~${REQUEST_SOURCES_MAX}개 주세요`, "request_sources_invalid");
    return list.map(id => {
      const message = this.store.getMessage(id);
      if (!message || message.projectId !== projectId || !message.mine || !message.body.trim() && !message.attachments.length) throw new ApiError(400, `이 프로젝트에서 대표가 쓴 글이 아닙니다: ${id}`, "request_source_not_owner");
      if (!message.body.trim() && !options.filesOnly) throw new ApiError(400, `${WORDLESS_SOURCE}: ${id}`, "request_source_not_owner");
      if (message.channel === "team" && !options.ownerDirect) {
        throw new ApiError(400, `대표가 PM·팀장에게 직접 보낸 글(비상구)이라 요청의 근거가 아닙니다. 그 글은 이미 받는 이에게 갔습니다: ${id}`, "request_source_not_owner");
      }
      return message;
    });
  }

  /** 이미 있던 요청의 PM 전달. */
  private createDeliveryOf(request: OwnerRequest): string | null {
    return (this.store.db.query("SELECT delivery_id FROM owner_requests WHERE id = ?").get(request.id) as { delivery_id: string | null } | null)?.delivery_id ?? null;
  }
}

// ---- 다른 흐름(flows/member.ts)이 부르는 S4 연결 ----

/**
 * team_assign 의 request_id 를 지시를 넣기 전에 확인한다. 비서 모드의 PM 만 줄 수 있고(pm_only 403), 이 프로젝트의 끝나지 않은 요청이어야 한다
 * (request_not_found 404·request_closed 409). 주지 않았으면 아무것도 하지 않는다.
 * 0.3.1(재실측 문제 7): 취소한(dropped) 요청에는 정리·되돌리기 지시(할 일이 '정리:'로 시작, isCleanupTask)만 잇는다. 그 밖의 지시는 거절하고, 오류 글이
 * 'request_id 없이 다시 부르세요'로 취소된 일을 살리지 않게 한다. task 는 그 지시의 할 일(없으면 정리 지시가 아닌 것으로 본다).
 */
export function checkAssignRequest(store: Store, assignedBy: Member | undefined, requestId: string | null | undefined, task?: string | null): void {
  if (!requestId) return;
  if (!assignedBy || !isPm(store, assignedBy)) throw new ApiError(403, "request_id 는 비서 모드의 PM(총괄)만 씁니다", "pm_only");
  const request = secretaryBook(store).request(bareId(requestId));
  if (!request || request.projectId !== assignedBy.projectId) throw new ApiError(404, `요청을 찾을 수 없습니다: ${requestId}`, "request_not_found");
  if (request.stage === "dropped") {
    if (isCleanupTask(task)) return;
    throw new ApiError(409, cancelledWorkRefusal(`대표가 취소한 요청입니다: ${request.id}.`), "request_closed");
  }
  if (CLOSED_STAGES.has(request.stage)) throw new ApiError(409, `이미 끝난 요청입니다: ${request.id}. 이어지는 일이면 request_id 없이 다시 부르세요`, "request_closed");
}

/** 0.3.1(재실측 문제 7): 취소한 요청의 일을 맡기려 할 때의 오류 글(AI 에게 주는 글). */
/** 맡긴 지 이만큼 안의 취소만 서버가 바로 받는다. */
const QUICK_CANCEL_MS = 2 * 60_000;
const QUICK_CANCEL = /^(아+|아니+|아니다|아냐|야|앗|어|잠깐만?|잠시만)*(방금(거|꺼|한거|그거)?|그거|이거|그일|그건)?(그냥|일단)?(취소|취소(해|해라|할게|하자|할래|부탁해)|하지마(세요|라)?|하지말아|그만|그만(해|해라|하세요|하자)|멈춰|멈춰라|멈추세요|중단|중단해|중지|중지해|스톱|스탑|stop|cancel)(요|줘|줘요|주세요)?$/;

/** 취소만 말한 글인가. 글 전체가 맞아야 한다('취소 버튼 만들어 줘'·'환불 취소해'는 아니다). */
export function quickCancelText(text: string): boolean {
  const said = text.normalize("NFC").toLowerCase().replace(/[\s.,!~…ㅋㅎㅠㅜ]+/g, "");
  return said.length <= 24 && QUICK_CANCEL.test(said);
}

function cancelledWorkRefusal(head: string): string {
  return `${head} 이 요청의 일은 더 맡기지 않습니다(request_id 를 빼고 다시 불러도 맡기지 마세요. 일하던 팀장은 서버가 이미 멈추게 했습니다). 취소한 일의 정리·되돌리기 지시만 할 일을 '${CLEANUP_PREFIX}'로 시작해 같은 request_id 로 부르세요`;
}

/**
 * 0.3.1(재실측 문제 7): request_id 없이 맡기는 지시인데, PM 의 지금 턴에 실린 일이 모두 대표가 취소한 요청(받은 요청·덧붙임·취소 알림)뿐이면 그 지시는 취소된 일이다.
 * 정리·되돌리기 지시가 아니면 거절한다(취소 전달을 받기 전에 시작한 턴이 그 일을 새로 맡기거나, 취소 뒤 request_id 를 빼고 다시 불러 일을 살리던 길).
 * 턴에 다른 일(대표 직접 글·결재 답·팀장 보고·소식·지시 등)이 있으면 무엇의 지시인지 모르니 막지 않는다.
 */
function refuseCancelledTurn(store: Store, turn: readonly Delivery[], task: string | null): void {
  const work = turn.filter(d => d.wake && d.kind !== "system" && d.kind !== "compact");
  if (!work.length || work.some(d => d.kind !== "request")) return;
  const book = secretaryBook(store);
  const ids = [...new Set(work.map(d => REQUEST_HEAD.exec(d.text)?.[1]).filter((id): id is string => !!id))];
  if (!ids.length || !ids.every(id => book.request(id)?.stage === "dropped")) return;
  if (isCleanupTask(task)) return;
  throw new ApiError(409, cancelledWorkRefusal(`이 턴에 받은 비서 요청(${ids.map(id => `#${id}`).join(", ")})은 대표가 취소했습니다.`), "request_closed");
}

/** PM 의 지금 턴(끝나지 않은 실행의 전달)과, 거기 실린 끝나지 않은 요청. */
export function openTurnRequests(store: Store, pm: Member): { ids: string[]; deliveries: Delivery[] } {
  const book = secretaryBook(store), turn = store.listPendingExecutions().filter(run => run.memberId === pm.id).flatMap(run => run.deliveryIds);
  const ids = book.openRequestsByDeliveries(pm.projectId, turn).map(r => r.id);
  const deliveries = [...new Set(turn)].flatMap(id => store.getDelivery(id) ?? []);
  // 0.3.1(C2): 덧붙임 전달(`[비서 요청 덧붙임 #rq]`)을 받은 턴의 지시도 그 요청에 잇는다(PM 이 request_id 를 빠뜨려도 보충 지시가 그 요청의 일로 센다).
  // 0.5.1: '다시 시작' 글도 같다. '보류' 글은 맡기라는 글이 아니라 넣지 않는다.
  for (const d of deliveries) {
    const hold = d.kind === "request" ? REQUEST_HOLD_HEAD.exec(d.text) : null, amended = d.kind === "request" ? REQUEST_AMEND_HEAD.exec(d.text)?.[1] ?? (hold?.[2] === "다시 시작" ? hold[1] : undefined) : undefined;
    const open = amended ? book.request(amended) : null;
    if (open && open.projectId === pm.projectId && !CLOSED_STAGES.has(open.stage) && !ids.includes(open.id)) ids.push(open.id);
  }
  return { ids, deliveries };
}
/** PM 의 지금 턴에 실린 끝나지 않은 요청의 번호. 그 턴이 취소한 요청뿐이면 정리 지시(task) 말고는 던진다. */
export function turnRequestIds(store: Store, pm: Member, task: string | null): string[] {
  const { ids, deliveries } = openTurnRequests(store, pm);
  // 0.3.1(재실측 문제 7): 이 턴의 일이 취소한 요청뿐이면 정리 지시 말고는 맡기지 않는다(부르는 쪽의 거래가 되돌려진다).
  if (!ids.length) refuseCancelledTurn(store, deliveries, task);
  return ids;
}

/**
 * PM 의 team_assign 이 만든 지시를 요청에 잇는다(지시를 넣은 거래 안에서 부른다). request_id 를 주면 그 요청에만, 아니면 PM 의 지금 턴
 * (끝나지 않은 실행의 전달)에 실린 끝나지 않은 요청 모두에 잇는다(하나면 그 하나). 이은 요청 id 를 돌려준다. 모드가 꺼진 프로젝트·PM 이 아닌 이는 잇지 않는다.
 * 0.5.1: 대표가 통째로 미룬 요청에는 잇지 않는다. cleanup 은 미룬 일을 멈추게 하는 지시일 때 그 요청들이다(request-hold.ts heldWork): 잇지 않고 표시만 남긴다.
 */
export function linkAssignment(store: Store, assignedBy: Member, delivery: Delivery, requestId?: string | null, cleanup: readonly string[] = []): string[] {
  if (!isPm(store, assignedBy)) return [];
  const book = secretaryBook(store);
  if (!book.available()) return [];
  if (cleanup.length) {
    for (const id of cleanup) markDelivery(store, "cleanup", delivery.id, id, delivery.createdAt);
    return [];
  }
  let ids: string[];
  if (requestId) {
    // 검토 뒤(flows-3): 줄 request_id 의 요청이 그 사이 끝났거나 취소됐으면 잇지 않고 거절한다(부르는 쪽의 거래가 되돌려진다). 확인(checkAssignRequest)과 잇기 사이에
    // 기다림이 끼는 길(작업본 팀장 띄우기)이 있다. 0.3.1(문제 7): 취소한 요청엔 정리 지시만 잇는다(지시 글의 할 일로 가린다).
    checkAssignRequest(store, assignedBy, requestId, instructionTask(delivery.text));
    ids = [bareId(requestId)];
  } else {
    ids = turnRequestIds(store, assignedBy, instructionTask(delivery.text)).filter(id => !requestHeld(store, { id, projectId: assignedBy.projectId }));
  }
  for (const id of ids) book.addLink(id, delivery.id, delivery.memberId);
  return ids;
}

/**
 * 이 팀장의 지금 턴(끝나지 않은 실행)에 실린 전달과, 그 턴이 이어 가는 앞 실행의 전달.
 * - 보고 보완 글('[시스템] 보고 보완: 실행 <run>의 …')이면 그 앞 실행.
 * - 0.3.1(T06): 그 팀장이 올린 결재의 답(kind answer, 대표·비서가 답함)이면 그 결재를 연 실행(결재를 낀 일의 완료 보고가 결재 답 턴에서 나온다).
 * 몇 단계까지 거슬러 올라간다(TURN_CHAIN_MAX). 다른 팀장의 실행은 잇지 않는다.
 */
export function turnDeliveryIds(store: Store, member: Pick<Member, "id">): Set<string> {
  return chainDeliveryIds(store, member.id, store.listPendingExecutions().filter(run => run.memberId === member.id));
}

/** 0.3.5: 결재를 올린 턴이 다루던 요청(결재에 쓴 대표 메모를 그 요청의 항목으로 적는다). 끝난 요청뿐이거나 여럿이라 못 정하면 null. */
export function decisionRequestId(store: Store, decision: Pick<Decision, "projectId" | "memberId" | "createdAt">): string | null {
  const run = decision.memberId ? executionAt(store, decision.memberId, decision.createdAt) : null;
  const requests = run ? openRequestsOf(store, decision.projectId, chainDeliveryIds(store, run.memberId, [run])) : [];
  return requests.length === 1 ? requests[0]!.id : null;
}

/** 이 직원의 지금 턴이 시작한 때(끝나지 않은 실행 가운데 가장 이른 것). 턴이 없으면 null. */
function turnStartOf(store: Store, memberId: string): string | null {
  const runs = store.listPendingExecutions().filter(run => run.memberId === memberId);
  return runs.length ? runs.map(run => run.createdAt).sort()[0]! : null;
}

/**
 * 0.3.1(R2): 지금 턴에 비서가 이미 대표에게 남긴 마지막 답 글(post). 없으면 null. 검토 뒤(engine-9·flows-6): 결재 카드·소식 post 는 고르지 않는다
 * (SECRETARY_ANSWER_SQL). 그런 글뿐이면 뒤의 답 글(턴 끝 답)이 잇는다.
 */
function earlierReply(store: Store, secretary: Pick<Member, "id" | "projectId">): string | null {
  const since = turnStartOf(store, secretary.id);
  if (!since) return null;
  const row = store.db.query(`SELECT id FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND channel IS NULL AND ${SECRETARY_ANSWER_SQL} ORDER BY at DESC, rowid DESC LIMIT 1`).get(secretary.projectId, secretary.id, since) as { id: string } | null;
  return row?.id ?? null;
}

/**
 * 0.3.1(R2·C3): 비서가 대표에게 답 글을 남겼다(post·request.reply·턴 끝 답 글. 부르는 쪽의 거래 안에서). 이 턴에 만든, 아직 답 글이 없는 요청에 그 글을 잇는다
 * (앱이 그 글 아래에 요청 카드를 붙인다). 비서가 아니거나 모드가 꺼졌거나 턴이 없으면 아무것도 하지 않는다. 이은 요청 id 를 돌려준다.
 */
export function linkSecretaryReply(store: Store, secretary: Pick<Member, "id" | "kind" | "projectId">, messageId: string, turnSince?: string | null): string[] {
  if (secretary.kind !== "secretary" || !store.secretaryModeOn(secretary.projectId)) return [];
  // 0.3.1(C3): 턴 끝 답 글은 실행을 닫은 뒤에 남는다. 그때는 부르는 쪽이 그 턴이 시작한 때를 준다.
  const since = turnSince ?? turnStartOf(store, secretary.id);
  if (!since) return [];
  const book = secretaryBook(store);
  const ids = book.requestsAwaitingReply(secretary.id, since);
  for (const id of ids) book.setReplyMessage(id, messageId);
  return ids;
}

/** 0.3.1(T07): PM 에게 가는 취소 글에 붙이는 '서버가 한 일' 한 줄(AI 에게 주는 글). 한 일이 없으면 null. */
function haltLine(halt: CancelHalt): string | null {
  const done = [
    halt.withdrawn ? `이 요청에 이은 안 나간 지시 ${halt.withdrawn}건을 거뒀다` : null,
    halt.stopping.length ? `이 일을 하던 ${halt.stopping.join(", ")}에게 하던 턴을 멈추고 그만두라고 전했다(멈춘 결과는 그 팀장의 보고로 온다)` : null,
    halt.continuing.length ? `이 일과 다른 일을 한 턴에 함께 하던 ${halt.continuing.join(", ")}에게는 턴을 멈추지 않고 이 일만 그만두라고 전했다(다른 일은 계속한다)` : null,
    halt.background?.length ? `이 일의 뒤 작업을 돌려 둔 ${halt.background.join(", ")}에게 그 작업도 멈추라고 전했다(멈춘 결과는 그 팀장의 보고로 온다)` : null,
    halt.programs?.length ? `${halt.programs.join(", ")}에게는 띄워 둔 프로그램이 아직 돌고 있다. 이 일의 것이면 그 팀장에게 끄게 한다` : null,
    halt.closedDecisions ? `그 팀장이 이 일로 올린 열린 결재 ${halt.closedDecisions}건을 '취소됨'으로 닫았다` : null,
    halt.keptDecisions ? `이 일과 다른 일을 함께 하던 중에 열린 결재 ${halt.keptDecisions}건은 닫지 않았다(이 일의 결재면 그 팀장에게 정리를 맡긴다)` : null,
    // 검토 r4-3: 팀장이 끝냈지만 아직 본판에 넣지 않은 요청의 취소다. 반영하지 않는다(team_merge 는 취소된 요청이 섞이면 대표 원문을 다시 요구한다).
    halt.unmerged?.length ? `이 일은 ${halt.unmerged.join(", ")}의 작업본에 만들어졌고 아직 본판에 반영되지 않았다. 반영(team_merge)하지 않는다. 그 커밋은 그 팀장에게 작업본에서 되돌리게 한다` : null,
  ].filter(Boolean);
  // 0.3.1(재실측 문제 7): 정리 지시는 '정리:' 머리와 같은 request_id 로(예전 'request_id 없이'는 취소된 일을 다시 맡기는 길이 됐다).
  return done.length ? `서버가 한 일: ${done.join(" · ")}. 같은 팀장에게 다시 멈추라고 지시하지 않는다. 정리·되돌리기 지시가 필요하면 할 일을 '${CLEANUP_PREFIX}'로 시작해 같은 request_id 로 맡긴다` : null;
}

/** 검토 r4-3: 이 요청에 이어진 작업본 팀장 가운데 반영을 기다리는 이(지금 이름, 겹치지 않게). reportedUnmerged 와 같은 기준. */
function unmergedLeads(store: Store, request: OwnerRequest): string[] {
  const names = new Set<string>();
  for (const link of request.links) if (reportedUnmerged(store, { stage: request.stage, links: [link] })) names.add(link.memberName ?? store.getMember(link.memberId)?.name ?? link.memberId);
  return [...names];
}

/** 0.3.1(재실측 문제 7): PM 의 지금 턴(보고 보완으로 이어진 앞 실행까지)에 이 요청의 받은 요청·덧붙임 전달이 실렸는가. */
function pmTurnHandles(store: Store, pm: Member, requestId: string): boolean {
  for (const id of turnDeliveryIds(store, pm)) {
    const d = store.getDelivery(id);
    if (d?.kind === "request" && REQUEST_HEAD.exec(d.text)?.[1] === requestId) return true;
  }
  return false;
}

/**
 * 0.3.1(재실측 문제 5): 이 요청의 덧붙임 전달이 아직 PM 에게 들어가지 않았는가(줄에 있음). 보내는 중(delivering)은 이 턴의 봉투에 실린 것이라 PM 이 이미 읽었다
 * (끼워 넣지 못하는 실행기는 턴 사이에만 보낸다). 백업에서 되살려 격리한 덧붙임은 스스로 들어가지 않으므로 기다리지 않는다.
 */
function amendWaiting(store: Store, pm: Member, requestId: string): boolean {
  // 나중에 하라고 덧붙인 일(깨우지 않는 글)은 기다리지 않는다.
  return store.listPending(pm.id).some(d => d.kind === "request" && d.wake && REQUEST_AMEND_HEAD.exec(d.text)?.[1] === requestId);
}

/**
 * 0.3.1(재실측 문제 15): 팀 소식 칸에 남는 PM 글(owner_notify·post). 자료 id(f_…)는 이 프로젝트의 자료면 그 이름 「…」으로 바꾸고 첫 자료를 칩(fileId)으로 잇는다.
 * 그 밖의 내부 번호(msg_·rq_·d_·dl_·r_)는 지운다(stripInternalIds). 바꿀 것이 없으면 글 그대로다. 비서 모드의 PM 만 부른다(꺼진 프로젝트는 글자 그대로).
 */
export function teamFacing(store: Store, projectId: string, title: string, body: string, fileId: string | null = null): { title: string; body: string; fileId: string | null } {
  let first: string | null = fileId;
  const titleOf = (id: string) => {
    const file = store.getFile(id);
    if (!file || file.projectId !== projectId) return null;
    first ??= file.id;
    return file.title?.trim() || null;
  };
  const clean = (text: string) => {
    const named = labelFileIds(text, titleOf);
    const stripped = stripInternalIds(named);
    return stripped.removed || named !== text ? stripped.text : text;
  };
  const nextTitle = clean(title), nextBody = clean(body);
  return { title: nextTitle.trim() ? nextTitle : title, body: nextBody, fileId: first };
}

/**
 * 0.4.0: 이 팀장의 보고가 어느 전달의 것인가. 열린 실행이 있으면 지금 턴의 전달이다(turnDeliveryIds). 없으면 Claude 가 뒤 작업(하위 에이전트·빌드)을 남기고 끝낸
 * 턴을 그 작업 뒤에 스스로 이어 가며 쓴 보고다(waiting): 그 작업을 기다리는 실행의 전달을 쓴다. 뒤에 켜 둔 프로그램이 계속 돌면 결과가 나온 일의 실행도
 * 기다리는 실행으로 남으므로, 이미 완료를 적었거나 끝난(done·dropped) 요청의 지시뿐인 실행은 뺀다. 다만 아직 안 끝난 일보다 뒤에 만든 실행이면 그 일의
 * 후속 보고(배포 실패 등)일 수 있어 남긴다(앞의 요청에 잘못 적지 않고 PM 에게 넘긴다). turnDeliveryIds 는 취소·보고 검사·PM 턴 판정도 쓰므로 바꾸지 않는다.
 */
function reportedDeliveryIds(store: Store, member: Member): { ids: Set<string>; waiting: boolean } {
  if (store.listPendingExecutions().some(run => run.memberId === member.id)) return { ids: turnDeliveryIds(store, member), waiting: false };
  const book = secretaryBook(store);
  const runs = store.backgroundAwaitingRuns(member.id).map(run => {
    // 보고 보완·결재 답의 실행은 이어 가는 앞 실행의 지시까지 본다.
    const ids = [...chainDeliveryIds(store, member.id, [run])];
    const links = book.linksByDeliveries(ids).filter(link => link.memberId === member.id);
    const work = links.length > 0 || hasOtherWork(store, member, ids, new Set());
    const settled = links.length > 0 && !hasOtherWork(store, member, ids, new Set(links.map(link => link.deliveryId))) &&
      links.every(link => link.reportedKind === "완료" || CLOSED_STAGES.has(book.request(link.requestId)?.stage ?? "dropped"));
    return { run, settled, open: work && !settled };
  });
  const firstOpen = runs.findIndex(x => x.open);
  return { ids: chainDeliveryIds(store, member.id, runs.filter((x, i) => !x.settled || (firstOpen >= 0 && i > firstOpen)).map(x => x.run)), waiting: true };
}

/** 이 전달들에 요청에 잇지 않은(linked 밖) 지시·대표 직접 글이 있는가. */
function hasOtherWork(store: Store, member: Pick<Member, "id">, ids: Iterable<string>, linked: ReadonlySet<string>): boolean {
  return [...ids].some(id => {
    if (linked.has(id)) return false;
    const delivery = store.getDelivery(id);
    // 0.5.1: 보류한 일의 정리 지시는 다른 일이 아니다. 세면 함께 들어온 일의 완료와 막힘을 적지 못한다.
    return !!delivery && delivery.memberId === member.id && (delivery.kind === "instruction" || delivery.kind === "user_message") && !isMarked(store, "cleanup", id);
  });
}

/** noteTeamReport 의 결과. */
export interface TeamReportNote {
  /** 보고를 적고 단계를 맞춘 요청. */
  requestIds: string[];
  /**
   * 이 보고가 어느 요청의 것인지 서버가 정하지 못한 요청(그 턴에 서로 다른 요청의 지시가 함께 실렸거나, 요청에 잇지 않은 다른 지시·대표 직접 글이
   * 함께 실렸다). 링크·단계를 바꾸지 않았다: PM 이 보고를 읽고 요청마다 owner_notify 로 정한다(PM 에게 가는 보고 글에 그 안내를 붙인다).
   */
  unresolved: string[];
  /** 0.5.1: 이 보고가 실린 턴의 전달과, 그 가운데 요청을 정한 지시. 막힌 일을 적을 때 쓴다(flows/request-blocks.ts). */
  deliveryIds: string[];
  work: { requestId: string; deliveryIds: string[] } | null;
}

/**
 * 팀장이 완료·막힘을 보고했다(recordPost 의 거래 안에서 부른다). 그 팀장의 지금 턴(끝나지 않은 실행, 보고 보완이면 그 앞 실행까지. 열린 실행이 없으면 뒤 작업을
 * 기다리는 실행: reportedDeliveryIds)에 실린 지시가
 * 요청에 이어져 있으면 링크에 그 보고를 적는다. 하나라도 막힘이면 요청을 blocked 로 두고 급한 비서 소식(request_blocked)을 남긴다.
 * 이어진 지시가 모두 완료면 reported(PM 이 그 보고를 받아 owner_notify 로 끝내므로 소식은 없다).
 * 그 턴의 일이 한 요청의 지시뿐일 때만 이렇게 정한다. 서로 다른 요청의 지시가 한 봉투로 들어왔거나 요청에 잇지 않은 지시·대표 직접 글이 함께 있으면,
 * 보고 한 건이 어느 일의 것인지 알 수 없다(한 건만 막혀도 다른 요청까지 막힘으로 알리게 된다). 그때는 아무것도 바꾸지 않고 unresolved 로 돌려준다.
 * allDone 은 항목마다 답하지 않은 완료다. 그 지시들을 모두 끝냈다는 말이라, 요청을 정하지 못해도 그 일들의 막힘은 푼다.
 */
export function noteTeamReport(store: Store, member: Member, message: Message, allDone = false): TeamReportNote {
  const none: TeamReportNote = { requestIds: [], unresolved: [], deliveryIds: [], work: null };
  if (member.kind !== "worker" || (message.kind !== "완료" && message.kind !== "막힘")) return none;
  // 0.3.2 점검: 모드를 끈 뒤에도 전에 이은 요청의 단계는 맞춘다(소식은 남기지 않는다). 끈 사이 끝난 일이 다시 켰을 때 '진행 중'으로 남았다.
  const live = store.secretaryModeOn(member.projectId);
  const book = secretaryBook(store);
  if (!book.available()) return none;
  const { ids: deliveryIds, waiting } = reportedDeliveryIds(store, member);
  let links = book.linksByDeliveries([...deliveryIds]).filter(link => link.memberId === member.id);
  if (!links.length && [...deliveryIds].some(id => store.getDelivery(id)?.kind === "answer")) {
    // 결재 답만 실린 턴이다: 막혀 있던 그 요청의 일을 이어서 한 것이다(요청이 하나일 때만).
    const resumed = book.blockedOf(member.id, "open");
    if (resumed.length === 1) links = (book.request(resumed[0]!)?.links ?? []).filter(link => link.memberId === member.id && link.reportedKind === "막힘").map(link => ({ ...link, requestId: resumed[0]! }));
  }
  const touched = [...new Set(links.map(link => link.requestId))], turn = [...new Set([...deliveryIds, ...links.map(link => link.deliveryId)])];
  if (allDone && message.kind === "완료") endReportedBlocks(store, member, turn, message.at);
  if (!touched.length) return { ...none, deliveryIds: turn };
  const linked = new Set(links.map(link => link.deliveryId));
  if (touched.length > 1 || hasOtherWork(store, member, deliveryIds, linked)) {
    // 기다리는 실행의 요청은 이미 끝났을 수 있다. PM 이 정할 것은 아직 열린 요청뿐이다.
    return { requestIds: [], unresolved: !live ? [] : waiting ? touched.filter(id => !CLOSED_STAGES.has(book.request(id)?.stage ?? "dropped")) : touched, deliveryIds: turn, work: null };
  }
  for (const link of links) book.markLink(link.requestId, link.deliveryId, message.kind, message.id);
  for (const id of touched) {
    const request = book.request(id);
    if (!request || CLOSED_STAGES.has(request.stage)) continue;
    if (message.kind === "막힘") {
      const reason = clipLine(message.body ? `${message.title} — ${message.body}` : message.title, REQUEST_SUMMARY_MAX);
      // 같은 까닭을 다시 말한 것이면 소식을 되풀이하지 않는다. 다른 까닭이면 새 막힘이다.
      if (request.stage === "blocked" && request.closeNote === reason) continue;
      book.setStage(id, "blocked", reason);
      // 0.3.1(R2): 요청판 '결과 보기'는 막힘을 보고한 이 글로 간다.
      book.setResultMessage(id, message.id);
      if (live) noteDigest(store, member.projectId, {
        kind: "request_blocked", wake: true, urgent: true, refType: "message", refId: message.id, requestId: id,
        text: `요청 #${id} ${bracketed(clipLine(request.summary, 80))} 막힘 — ${bracketed(clipLine(member.name, 40))}: ${bracketed(clipLine(message.title, 160))} #${message.id}`,
      });
    } else if (allReported(store, request)) {
      book.setStage(id, "reported");
      endReportedRequest(store, id, message.at);
    }
  }
  return { requestIds: touched, unresolved: [], deliveryIds: turn, work: { requestId: touched[0]!, deliveryIds: [...linked] } };
}
/** PM 이 거둔 지시인가. 정말 넣지 못한 것도 전달 상태는 failed 라서 복구 기록의 까닭으로 가른다. */
export function withdrawn(store: Store, deliveryId: string): boolean {
  return store.getDelivery(deliveryId)?.status === "failed" && store.getDeliveryRecovery(deliveryId)?.reason === "withdrawn";
}
/**
 * 이 요청으로 맡긴 일이 모두 완료로 보고됐는가. 거둔 지시는 세지 않는다. 막힘을 보고한 뒤 같은 요청의 새 지시가 나갔으면(다른 팀장이 이어받은 때도)
 * 그 막힘은 풀린 것이라 새 지시의 보고로 정한다. 막힌 채 새 지시가 없으면 아직이다.
 */
function allReported(store: Store, request: OwnerRequest): boolean {
  const live = request.links.filter(link => !withdrawn(store, link.deliveryId));
  const left = live.filter(link => !(link.reportedKind === "막힘" && link.reportedAt && live.some(next => next !== link && next.createdAt >= link.reportedAt!)));
  return left.length > 0 && left.every(link => link.reportedKind === "완료" || link.memberName === null && !link.reportedKind);
}
/**
 * 요청째 보류인데 모두 완료로 보고된 요청이 정말 끝난 것인가. 미루기 전에 온 완료이거나, 미룬 뒤 그 팀장에게 아무 글도 들어가지 않은 채 하던 턴이 끝까지 간 것이어야 한다.
 * '정리:' 지시로 멈춘 팀장도 완료로 보고할 수 있다. 그것을 끝으로 받으면 미룬 일이 사라진다.
 */
function doneBeforeHold(store: Store, request: OwnerRequest, itemIds: readonly string[]): boolean {
  const book = checksBook(store), since = liveHolds(store, request.id)[0]?.heldAt ?? "", held = new Set(itemIds);
  if (book.items(request.id).some(i => held.has(i.id) && i.state === "not_done")) return false;
  return request.links.filter(l => l.memberName && l.reportedKind === "완료" && !withdrawn(store, l.deliveryId)).every(l => {
    // 고른 일의 답을 비워 둔 완료는 그 일을 끝냈다는 말이 아니다.
    if (book.hasCheckTools(l.memberId) && checkModes(store, request.projectId).items !== "off" && book.assigned([l.deliveryId], l.memberId).some(a => !a.answer && held.has(a.item.id))) return false;
    return l.reportedAt! < since || !store.db.query("SELECT 1 FROM deliveries WHERE member_id = ? AND wake = 1 AND delivered_at >= ? AND delivered_at <= ? LIMIT 1").get(l.memberId, since, l.reportedAt!);
  });
}
/** PM 이 지시를 거둔 바로 뒤(같은 거래): 남은 지시가 이미 모두 완료로 보고됐으면 그 요청도 '보고됨'이다. */
export function noteInstructionWithdrawn(store: Store, deliveryId: string): void {
  const book = secretaryBook(store);
  for (const id of new Set(book.linksByDeliveries([deliveryId]).map(link => link.requestId))) {
    const request = book.request(id);
    if (request && ["assigned", "in_progress"].includes(request.stage) && request.links.some(link => link.reportedKind === "완료") && allReported(store, request)) { book.setStage(id, "reported"); endReportedRequest(store, id, new Date().toISOString()); }
  }
}

/** PM 에게 가는 팀장 보고 글에 붙이는 줄: 이 보고가 어느 요청의 것인지 서버가 정하지 못했다(noteTeamReport 의 unresolved). AI 에게 주는 글. */
export function unresolvedReportLine(requestIds: readonly string[]): string {
  return `이 보고를 쓴 턴에는 비서 요청 ${requestIds.map(id => `#${id}`).join(", ")} 의 지시가 다른 일과 함께 들어 있어, 서버가 어느 요청의 결과인지 정하지 않았습니다(요청 단계는 그대로). 보고를 읽고 요청마다 owner_notify(완료·막힘, request_id)로 정하세요.`;
}

/** 0.3.1(C3·C4) recordSecretaryAnswer 의 선택. */
export interface SecretaryAnswerOptions {
  /** 그 턴 봉투의 전달(턴 끝 글은 실행을 닫은 뒤라 부르는 쪽이 준다). 없으면 지금 턴(끝나지 않은 실행)의 전달. */
  deliveries?: readonly Delivery[];
  /** 그 턴이 시작한 때(같은 까닭). 없으면 지금 턴. */
  since?: string | null;
  /**
   * 소식 한 건의 결재·요청을 이 글에 잇는가(request.reply 는 잇지 않는다: '맡겼어요'에 결재 카드를 붙이지 않게). 기본 true.
   * 검토 뒤(flows-2): request.reply(create·amend·cancel) 글에는 messages.request_id 도 적지 않는다. 그 칸은 '이 글이 그 요청의 끝·막힘 소식을 전했다'는 표지라
   * (겹침 막기 handledNewsItems), 덧붙임·취소의 '네, 전할게요'가 같은 요청의 막힘 소식을 '이미 전함'으로 지웠다. 요청 카드는 owner_requests.reply_message_id 로 잇는다.
   */
  news?: boolean;
  /** 0.4.0: 글 아래 단추(약속을 다시 알려 드릴지 묻는 글). */
  choices?: string[];
}

/** 비서의 말을 대표가 읽을 글로: 이름처럼 쓴 요청·결재 번호는 그 이름으로 바꾸고 나머지 내부 번호는 지운다. */
export function secretaryWords(store: Store, projectId: string, text: string): { text: string; removed: number } {
  let named = 0;
  const words = nameInternalIds(text, id => {
    const request = id.startsWith("rq_") ? secretaryBook(store).request(id) : null, decision = id.startsWith("d_") ? store.getDecision(id) : null;
    const name = request?.projectId === projectId ? request.summary : decision?.projectId === projectId ? decision.title : null;
    if (name) named++;
    return name;
  });
  const { text: said, removed } = stripInternalIds(words);
  return { text: said, removed: removed + named };
}

/**
 * 0.3.1(C3): 비서가 대표에게 한 답을 비서 글(kind '답변', 대표 대화)로 남긴다(request.reply·턴 끝 답 글). 한 거래에서: 내부 번호를 지우고(지운 수는 비서 활동),
 * 그 턴 봉투의 마지막 대표 글을 replyTo 로, 소식 한 건의 결재·요청을 잇고(C4), 배정 확인에 '비서가 말함'을 적고(서버의 '넘겼습니다' 글을 겹쳐 남기지 않게),
 * 이 턴에 만든 요청의 답 글로 잇는다. 지운 뒤 비면 null(아무것도 남기지 않는다).
 */
export function recordSecretaryAnswer(store: Store, secretary: Member, text: string, options: SecretaryAnswerOptions = {}): Message | null {
  const cited = takeKeys(store, secretary, text.trim()), stripped = secretaryWords(store, secretary.projectId, cited.text.trim());
  if (!stripped.text.trim()) return null;
  return store.transaction(() => {
    const deliveries = options.deliveries ?? turnDeliveries(store, secretary.id), body = withoutAskedSecret(store, deliveries, stripped.text.trim());
    const since = options.since ?? turnStartAt(store, secretary.id);
    const links = options.news === false ? {} : newsLinks(store, secretary, deliveries, {}, since);
    const requestId = links.requestId ?? null;
    // 0.3.1(R5): 이 턴에 결정 기록을 남겼으면 '기록함' 칩(한 기록에 칩 하나).
    const memory = memoryForAnswer(store, secretary, since);
    // 검토 뒤(compat-3): 요청 끝·막힘(PM 완료·막힘 알림 포함) 소식을 턴 끝 글로 전하면 그 글을 '완료'·'막힘'으로 남긴다(iPhone 완료·막힘 푸시가 이 글로 난다).
    // 0.4.0: 아침 브리핑을 전하는 턴의 글은 하나뿐이고 늘 '알림'이다.
    const briefing = openers(store).turnBriefing(secretary, deliveries);
    if (briefing?.messageId) return null;
    const kind = options.news === false ? "답변" : briefing ? "알림" : newsAnswerKind(store, deliveries);
    const message = store.createMessage({ projectId: secretary.projectId, memberId: secretary.id, who: secretary.name, kind, body,
      replyTo: replyTarget(store, deliveries), decisionId: links.decisionId ?? null, requestId, ...(memory ? { memory } : {}), ...(options.choices ? { choices: options.choices } : {}) });
    store.noteDelegationPost(secretary.id, body);
    if (briefing) openers(store).told(briefing, message.id);
    markOwnerMemory(store, secretary, message.id, since);
    attachSources(store, secretary, message.id, cited.keys, since);
    linkSecretaryReply(store, secretary, message.id, since);
    if (stripped.removed) store.appendActivity(secretary.id, "system", textRef("activity.internal_ids_removed", { count: String(stripped.removed) }));
    return message;
  });
}

/** 0.5.0: 비서가 멈추기 전에 넣어 둔 소식 전달 가운데, 그 뒤 서버가 알림으로 보낸 것은 비서를 깨우지 않게 바꾼다. 아직 넣지 않은 전달만 본다. */
export function quietAlertedNews(store: Store, secretary: Pick<Member, "id">): void {
  store.transaction(() => {
    for (const d of store.listPending(secretary.id)) {
      if (d.kind !== "news" || !d.wake || d.attempts > 0) continue;
      const items = newsItems(store, d.id);
      if (items.some(item => item.alertedAt) && store.rewriteQueuedText(d.id, formatDigest(items)) && !items.some(toTell)) store.quietDelivery(d.id);
    }
  });
}

/**
 * 0.3.1(C4 겹침 막기): 비서에게 넣으려는 소식 전달 가운데 비서가 그 뒤 이미 대표에게 전한 항목(decisionId·requestId 로 다룬 글)을 뺀다. 남은 깨우는 항목이 없으면
 * 그 전달을 거두고(넣지 않는다) false, 몇 개만 뺐으면 글을 다시 쓰고 true, 그대로면 true. 이미 봉투에 실린 적이 있는 전달은 건드리지 않는다(true).
 */
export function trimHandledNews(store: Store, secretary: Member, delivery: Delivery): boolean {
  if (delivery.kind !== "news" || delivery.attempts > 0) return true;
  const { keep, dropped } = handledNewsItems(store, secretary, delivery.id);
  if (!dropped.length) return true;
  // 3차 실측(사소 B10): 뺀 항목에는 이미 전한 것과, 다시 연 요청의 낡은 '끝' 소식(staleDone: 대표에게 전하지 않았다)이 섞인다. 활동 문구를 갈라 적는다.
  const stale = dropped.filter(item => staleDone(store, item)).length;
  // 4차 확인(새 문제 5): 그 사이 닫힌 결재의 '올라왔어요' 소식도 따로 적는다.
  const closed = dropped.filter(item => !staleDone(store, item) && closedDecisionNews(store, item)).length;
  const told = dropped.length - stale - closed;
  const note = `${[told ? `이미 대표에게 전한 소식 ${told}건` : null, stale ? `다시 연 요청의 지난 '끝' 소식 ${stale}건` : null, closed ? `이미 닫힌 결재 소식 ${closed}건` : null].filter(Boolean).join("과 ")}을 뺐습니다`;
  const noteActivity = () => {
    if (told) store.appendActivity(secretary.id, "system", textRef("activity.news_already_told", { count: String(told) }));
    if (stale) store.appendActivity(secretary.id, "system", textRef("activity.news_reopened_skipped", { count: String(stale) }));
    if (closed) store.appendActivity(secretary.id, "system", textRef("activity.news_closed_decision_skipped", { count: String(closed) }));
  };
  if (delivery.wake ? !keep.some(toTell) : !keep.length) {
    if (store.withdrawQueued(delivery.id, note)) { noteActivity(); return false; }
    return true;
  }
  if (store.rewriteQueuedText(delivery.id, formatDigest(keep))) noteActivity();
  return true;
}
