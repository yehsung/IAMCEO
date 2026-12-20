// 0.3.0 비서 모드 2단계 흐름(.pumasi/secretary/SPEC-0.3.0.md S4·S5·S7).
// - S4 요청 추적판: 비서가 대표 글을 request 도구로 PM 에게 넘긴다(createRequest·cancelRequest). PM 의 team_assign 이 그 요청에 이어지고(linkAssignment),
//   이어진 팀장의 완료·막힘 보고가 요청 단계를 움직인다(noteTeamReport). PM 은 owner_notify 로 요청을 끝내거나 막힘으로 정한다(ownerNotify).
// - S5 소식 묶음: 대표에게 알릴 사건을 owner_digest_items 에 모았다가(server/secretary-book.ts noteDigest) 창이 닫히면 비서에게 news 전달 한 건으로 보낸다(flushDigests).
// - S7 결재에 비서가 대표 말로 답하기(answerDecision): 대표의 대화 글을 근거로, HTTP 답 길과 같은 검사를 거쳐 OwnerFlows.answerDecision 의 비서 갈래로 답한다.
// 도구 손잡이(agent-tools.ts 의 request·requests·decision_answer·owner_notify)는 Orchestrator 의 같은 이름 메서드를 거쳐 여기를 부른다.
// SQL 은 server/secretary-book.ts, 전달 글은 server/delivery-text.ts(formatRequest·formatDigest·formatAnswer)다.
import type { AnswerReq, Attachment, Decision, Delivery, Member, Message, MessageKind, OwnerRequest, OwnerRequestList, Project } from "../../shared/types.ts";
import { textRef } from "../../shared/server-text.ts";
import { formatDigest, formatRequest, normalizeSpace, quotedInline } from "../delivery-text.ts";
import { newId } from "../db.ts";
import { clipLine, CLOSED_STAGES, noteDigest, REQUEST_QUOTE_MAX, REQUEST_SOURCES_MAX, REQUEST_SUMMARY_MAX, secretaryBook } from "../secretary-book.ts";
import { isPm } from "../secretary.ts";
import { ApiError, type Store } from "../store.ts";

/** 비서가 대표 말로 결재에 답할 때 근거 글의 나이 한도. */
export const DECISION_ANSWER_SOURCE_MS = 12 * 3_600_000;
/** 비서가 결재 답에 붙이는 메모의 길이 한도. */
export const DECISION_ANSWER_NOTE_MAX = 2000;
/** 비서 메모(request 의 note)의 길이 한도. 넘으면 자른다. */
const REQUEST_NOTE_MAX = 4000;
/** 팀장 답 글에 싣는 대표 원문 사본의 길이 한도. */
const ANSWER_QUOTE_MAX = 2000;

/** request 도구 create. */
export interface RequestCreateInput {
  /** 근거인 대표 글 id(#msg_… 의 # 는 떼어도, 붙여도 된다). 1~5개. 첫 글이 요청의 열쇠다(같은 첫 글로 다시 부르면 같은 요청을 돌려준다). */
  sourceMessageIds: string[];
  /** 비서 메모(PM 에게 '> ' 인용 줄로 간다). */
  note?: string | null;
  /** 비서의 한 줄 요약(≤ 500자). 없으면 메모 첫 줄, 그것도 없으면 첫 대표 글의 첫 줄. */
  summary?: string | null;
}
/** request 도구 cancel. 취소를 말한 대표 글이 근거다. */
export interface RequestCancelInput {
  requestId: string;
  sourceMessageIds: string[];
  note?: string | null;
}
export interface RequestResult {
  request: OwnerRequest;
  /** false 면 이미 있던 요청을 돌려준 것이다(같은 첫 글로 다시 부름, 이미 취소한 요청). */
  created: boolean;
  /** PM 에게 넣은 request 전달. 이미 있던 요청이면 처음 넣은 것, PM 이 없어 넣지 못한 취소면 null. */
  deliveryId: string | null;
}
/** owner_notify 도구. PM 이 대표에게 알릴 것을 남긴다(팀 소식의 기록 글 + 비서 소식 항목 + request_id 가 있으면 요청 단계). */
export interface OwnerNotifyInput {
  kind: "완료" | "막힘" | "결재" | "알림";
  title: string;
  body?: string | null;
  requestId?: string | null;
  decisionId?: string | null;
}
export interface OwnerNotifyResult {
  /** 팀 소식 칸에 남은 기록 글(쓴 이는 PM). alreadyClosed 면 앞서 남긴 그 요청의 알림 글이다(새로 남기지 않았다). */
  message: Message;
  /** request_id 를 준 경우 그 요청(바뀐 단계). */
  request: OwnerRequest | null;
  /** request_id 의 요청이 이미 끝났다(done·dropped): 단계를 바꾸지 않았고 기록 글·비서 소식도 다시 만들지 않았다(같은 알림 되풀이). */
  alreadyClosed?: boolean;
}
/** decision_answer 도구. */
export interface SecretaryAnswerInput {
  decisionId: string;
  choice?: string | null;
  note?: string | null;
  /** 근거인 대표 글(이 프로젝트의 대표 대화 글, 12시간 안, 다른 결재의 근거로 쓰지 않은 것). */
  sourceMessageId: string;
}
/** OwnerFlows.answerDecision 의 비서 갈래에 넘기는 것. */
export interface RelayedAnswer {
  secretary: Member;
  sourceMessageId: string;
  /** 서버가 복사한 대표 원문(≤ 2000자). */
  quote: string;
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
  /** 첨부를 그 직원의 폴더로 잇는다(flows/owner.ts). */
  attachmentsFor(member: Member, attachments: Attachment[]): Attachment[];
  /** PM(총괄)이 없을 때 띄우기 시작한다(flows/owner.ts 의 대표 글과 같은 모양). */
  beginConductor(project: Project, retainOnFailure: boolean): { member: Member; ready: Promise<void> };
  /** 보통 결재의 답(OwnerFlows.answerDecision). relayed 는 비서가 대표 말로 답한 것. */
  answerDecision(decisionId: string, req: AnswerReq, relayed: RelayedAnswer): Decision;
}

/** '#msg_…' 처럼 붙여 온 # 를 뗀다. */
function bareId(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/^#/, "") : "";
}

/** 글자 수로 자른다(잘렸으면 '…'). 줄은 그대로 둔다. */
function clipText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

function firstLine(text: string | null | undefined): string {
  return (text ?? "").split("\n").map(line => line.trim()).find(Boolean) ?? "";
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
    const sources = this.ownerSources(project.id, input.sourceMessageIds);
    const existing = book.requestIdBySource(project.id, sources[0]!.id);
    if (existing) {
      const request = book.request(existing)!;
      return { request, created: false, deliveryId: this.createDeliveryOf(request) };
    }
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    const summary = clipLine(input.summary?.trim() || firstLine(note) || firstLine(sources[0]!.body), REQUEST_SUMMARY_MAX);
    const quote = clipText(sources.map(m => m.body.trim()).join("\n\n"), REQUEST_QUOTE_MAX);
    let pm = this.store.getConductor(project.id);
    let booting: Promise<void> | null = null;
    const { id, delivery } = this.store.transaction(() => {
      if (!pm && project.runnerEnabled) {
        const spawn = this.port.beginConductor(project, true);
        pm = spawn.member;
        booting = spawn.ready;
      }
      if (!pm) throw new ApiError(409, "요청을 받을 PM(총괄)이 없습니다. 실행이 꺼진 프로젝트입니다", "request_no_pm");
      const id = newId("rq_");
      const record = this.store.createMessage({ projectId: project.id, who: secretary.name, kind: "지시", channel: "team",
        text: textRef("chat.request_record", { id, summary: clipLine(summary, 200) }) });
      const attachments = this.port.attachmentsFor(pm, sources.flatMap(m => m.attachments));
      const delivery = this.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "request", wake: true, refType: "message", refId: record.id,
        text: formatRequest(id, summary, sources.map(m => ({ id: m.id, body: m.body, at: m.at })), note, attachments) });
      book.insertRequest({ id, projectId: project.id, sourceMessageIds: sources.map(m => m.id), secretaryId: secretary.id, pmId: pm.id, summary, quote, note,
        recordMessageId: record.id, deliveryId: delivery.id });
      // 비서 턴의 배정 확인: 대표 글의 답 상태가 '맡김 = 답함'이 되고, 비서가 따로 말하지 않았으면 대표 대화에 '비서가 …에게 요청을 넘겼습니다'가 남는다.
      this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm));
      return { id, delivery };
    });
    if (booting) void (booting as Promise<void>).catch(e => console.warn(`${project.name} 요청을 받을 총괄을 띄우지 못했습니다:`, (e as Error).message));
    this.markDelegated(secretary);
    await this.port.pump(delivery.memberId);
    return { request: book.request(id)!, created: true, deliveryId: delivery.id };
  }

  /**
   * 비서가 대표 말로 요청을 취소한다(request 도구 cancel). 근거는 취소를 말한 대표 글이다. 요청을 dropped 로 두고(까닭은 그 대표 글),
   * 팀 소식에 취소 기록 글을 남기고 PM 에게 취소 알림(kind request, 깨움)을 넣는다. 이미 취소했으면 그대로 돌려주고, 끝난 요청은 409 request_closed.
   * create 와 달리 비상구 글(대표가 PM·팀장을 골라 보낸 글, channel 'team')도 근거로 받는다: 대표가 PM 에게 직접 '그만해'라고 한 요청을
   * 비서가 추적판에서 닫을 수 있게. 그때 PM 에게 가는 취소 글에 '대표가 이미 직접 말함' 한 줄을 붙인다(같은 말을 두 번 받은 것으로 알게).
   * 오류: secretary_only·secretary_mode_off·request_not_found(404)·request_sources_invalid·request_source_not_owner·request_closed(409).
   */
  async cancelRequest(member: Member, input: RequestCancelInput): Promise<RequestResult> {
    const secretary = this.requireSecretary(member);
    const project = this.store.requireProject(secretary.projectId);
    this.port.requireActive(project);
    const book = this.requireBook();
    const request = book.request(bareId(input.requestId));
    if (!request || request.projectId !== project.id) throw new ApiError(404, `요청을 찾을 수 없습니다: ${input.requestId}`, "request_not_found");
    const sources = this.ownerSources(project.id, input.sourceMessageIds, { ownerDirect: true });
    if (request.stage === "dropped") return { request, created: false, deliveryId: null };
    if (request.stage === "done") throw new ApiError(409, "이미 끝난 요청입니다. 새 일이면 새 요청으로 넘기세요", "request_closed");
    const note = input.note?.trim() ? clipText(input.note.trim(), REQUEST_NOTE_MAX) : null;
    const reason = clipLine(sources.map(m => m.body).join(" / "), REQUEST_SUMMARY_MAX);
    const pm = this.store.getConductor(project.id);
    const delivery = this.store.transaction(() => {
      book.setStage(request.id, "dropped", reason);
      if (!pm) return null;
      const record = this.store.createMessage({ projectId: project.id, who: secretary.name, kind: "지시", channel: "team",
        text: textRef("chat.request_cancel_record", { id: request.id, summary: clipLine(request.summary, 200) }) });
      const delivery = this.store.enqueue({ projectId: project.id, memberId: pm.id, kind: "request", wake: true, refType: "message", refId: record.id,
        text: formatRequest(request.id, request.summary, sources.map(m => ({ id: m.id, body: m.body, at: m.at })), note, [], true,
          sources.some(m => m.channel === "team")) });
      this.store.noteDelegation(secretary.id, delivery, this.port.isBusy(pm));
      return delivery;
    });
    this.markDelegated(secretary);
    if (delivery) await this.port.pump(delivery.memberId);
    return { request: book.request(request.id)!, created: true, deliveryId: delivery?.id ?? null };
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
   * 오류: pm_only(403)·owner_notify_empty(400)·request_not_found(404)·decision_not_found(404).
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
    const message = this.store.transaction(() => {
      const message = this.store.createMessage({ projectId: project.id, memberId: pm.id, who: pm.name, kind, title, body, decisionId });
      // 배정 확인은 이 글을 PM 의 게시로 친다(대표 대신 비서에게 알렸으니 확인 글을 따로 남기지 않아도 된다).
      this.store.noteDelegationPost(pm.id, `${title}\n${body}`);
      const said = `${quotedInline(clipLine(title, 120))}${body ? ` / ${quotedInline(clipLine(body, 300))}` : ""}`;
      if (request && (input.kind === "완료" || input.kind === "막힘")) {
        book.setStage(request.id, input.kind === "완료" ? "done" : "blocked", clipLine(body ? `${title} — ${body}` : title, REQUEST_SUMMARY_MAX));
        noteDigest(this.store, project.id, {
          // 요청의 끝(완료)도 막힘처럼 바로 전한다(12-20 실측: 묶음 창 120초로 2분 25초 늦음). 대표가 맡긴 일의 결과다.
          kind: input.kind === "완료" ? "request_done" : "request_blocked", wake: true, urgent: true, refType: "message", refId: message.id, requestId: request.id,
          text: `요청 #${request.id} '${quotedInline(clipLine(request.summary, 80))}' ${input.kind === "완료" ? "끝" : "막힘"} — ${pm.name}: ${said} #${message.id}`,
        });
      } else {
        noteDigest(this.store, project.id, {
          kind: "owner_notify", wake: true, urgent: input.kind === "막힘" || input.kind === "결재", refType: "message", refId: message.id, requestId: request?.id ?? null,
          text: `${pm.name} 알림(${input.kind}): ${said}${decisionId ? ` (결재 #${decisionId})` : ""}${request ? ` (요청 #${request.id})` : ""} #${message.id}`,
        });
      }
      return message;
    });
    this.port.turnContext(pm.id).posted = true;
    return { message: this.store.requireMessage(message.id), request: request ? book.request(request.id) : null };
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
      const delivery = this.store.transaction(() => {
        // 그 사이 다른 호출이 이미 보냈으면 건너뛴다.
        if (book.openWindow(project.id)?.id !== window.id) return null;
        const items = book.items(window.id);
        const delivery = this.store.enqueue({ projectId: project.id, memberId: secretary.id, kind: "news", wake: true, text: formatDigest(items) });
        book.markSent(window.id, delivery.id, at);
        return delivery;
      });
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
   * - 근거 글: 이 프로젝트의 대표 글(mine), 대표 대화(팀 소식 아님), 비지 않음, 12시간 안, 다른 결재의 답 근거로 쓰지 않음.
   * - choice 는 그 카드의 선택지, note ≤ 2000자, 둘 다 없으면 거절.
   * 그다음 HTTP 답 길과 같은 검사(같은 답이면 그대로·다른 답이면 409 checkAnswer, 실행기 연결 requireReachable, 한 카드에 한 답씩)를 거쳐
   * OwnerFlows.answerDecision 의 비서 갈래로 답한다(물은 팀장에게 '[대표 답(비서 전달) …]', PM 에게 '비서가 대표 말 "…"로 답했습니다').
   * 오류: secretary_only(403)·secretary_mode_off(409)·decision_not_found(404)·usage_notice_owner_only(403)·tool_permission_owner_only(403)·decision_closed(409)·
   * decision_answer_source_invalid(400)·decision_answer_source_stale(409)·decision_answer_source_used(409)·decision_answer_note_too_long(400)·
   * decision_answer_empty(400)·decision_option_unknown(400)·decision_note_required(400)·project_disconnected(409)·runner_disconnected_manual_only(409).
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
      throw new ApiError(400, `결재 답의 근거는 이 프로젝트에서 대표가 쓴 대화 글이어야 합니다: ${input.sourceMessageId}`, "decision_answer_source_invalid");
    }
    if (Date.now() - Date.parse(source.at) > DECISION_ANSWER_SOURCE_MS) throw new ApiError(409, "12시간이 지난 대표 글은 결재 답의 근거로 쓸 수 없습니다. 대표에게 다시 물으세요", "decision_answer_source_stale");
    const used = this.store.decisionAnsweredFrom(source.id, decision.id);
    if (used) throw new ApiError(409, `이 대표 글은 이미 결재 #${used} 의 답 근거로 썼습니다`, "decision_answer_source_used");
    const note = input.note == null ? null : input.note;
    if (note !== null && Array.from(note).length > DECISION_ANSWER_NOTE_MAX) throw new ApiError(400, `메모는 ${DECISION_ANSWER_NOTE_MAX}자까지입니다`, "decision_answer_note_too_long");
    const req: AnswerReq = { choice: input.choice ?? null, note };
    const key = `${decision.id}:${req.choice ?? ""}:${req.note ?? ""}:${source.id}`;
    const running = this.answering.get(key);
    if (running) return running;
    const task = (async () => {
      // HTTP 답 길(POST /api/decisions/:id/answer)과 같은 검사: 같은 답이면 그대로, 다른 답이면 409. 선택지·메모 검사도 여기서 한다.
      const duplicate = this.store.checkAnswer(decision.id, req);
      if (duplicate) return duplicate;
      this.store.requireReachable(decision.projectId, decision.memberId ? this.store.getMember(decision.memberId) : null);
      const answered = this.port.answerDecision(decision.id, req, { secretary, sourceMessageId: source.id, quote: clipText(source.body.trim(), ANSWER_QUOTE_MAX) });
      // 동시에 온 다른 답(대표가 앱에서 누른 것)이 이 답의 결과를 받아 가지 않게 다시 본다.
      this.store.checkAnswer(decision.id, req);
      return answered;
    })();
    this.answering.set(key, task);
    try { return await task; }
    finally { if (this.answering.get(key) === task) this.answering.delete(key); }
  }

  // ---- 도움 ----
  /**
   * 이미 답한 결재에 비서가 같은 인자로 다시 답했는가(decision_answer 재호출). 비서가 그 근거 글로 답한 카드이고 고른 것·메모가 같으면(Store.checkAnswer 의
   * 같은 답 판정) 그 결재를 돌려준다. 근거 글·답이 다르거나 대표가 답한 카드면 null(부르는 쪽이 거절한다).
   */
  private repeatedAnswer(decision: Decision, sourceId: string, input: SecretaryAnswerInput): Decision | null {
    if (decision.answeredBy !== "secretary" || !sourceId || decision.answerSourceMessageId !== sourceId) return null;
    try { return this.store.checkAnswer(decision.id, { choice: input.choice ?? null, note: input.note == null ? null : input.note }); }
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

  private requireSecretary(member: Member): Member {
    const current = this.store.requireMember(member.id);
    if (current.kind !== "secretary") throw new ApiError(403, "비서만 쓸 수 있습니다", "secretary_only");
    if (!this.store.secretaryModeOn(current.projectId)) throw new ApiError(409, "비서 모드가 꺼진 프로젝트입니다", "secretary_mode_off");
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
   */
  private ownerSources(projectId: string, ids: readonly unknown[] | null | undefined, options: { ownerDirect?: boolean } = {}): Message[] {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(bareId).filter(Boolean))];
    if (list.length < 1 || list.length > REQUEST_SOURCES_MAX) throw new ApiError(400, `대표 글 번호(source_message_ids)를 1~${REQUEST_SOURCES_MAX}개 주세요`, "request_sources_invalid");
    return list.map(id => {
      const message = this.store.getMessage(id);
      if (!message || message.projectId !== projectId || !message.mine || !message.body.trim()) throw new ApiError(400, `이 프로젝트에서 대표가 쓴 글이 아닙니다: ${id}`, "request_source_not_owner");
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
 */
export function checkAssignRequest(store: Store, assignedBy: Member | undefined, requestId: string | null | undefined): void {
  if (!requestId) return;
  if (!assignedBy || !isPm(store, assignedBy)) throw new ApiError(403, "request_id 는 비서 모드의 PM(총괄)만 씁니다", "pm_only");
  const request = secretaryBook(store).request(bareId(requestId));
  if (!request || request.projectId !== assignedBy.projectId) throw new ApiError(404, `요청을 찾을 수 없습니다: ${requestId}`, "request_not_found");
  if (CLOSED_STAGES.has(request.stage)) throw new ApiError(409, `이미 끝났거나 취소한 요청입니다: ${request.id}`, "request_closed");
}

/**
 * PM 의 team_assign 이 만든 지시를 요청에 잇는다(지시를 넣은 거래 안에서 부른다). request_id 를 주면 그 요청에만, 아니면 PM 의 지금 턴
 * (끝나지 않은 실행의 전달)에 실린 끝나지 않은 요청 모두에 잇는다(하나면 그 하나). 이은 요청 id 를 돌려준다. 모드가 꺼진 프로젝트·PM 이 아닌 이는 잇지 않는다.
 */
export function linkAssignment(store: Store, assignedBy: Member, delivery: Delivery, requestId?: string | null): string[] {
  if (!isPm(store, assignedBy)) return [];
  const book = secretaryBook(store);
  if (!book.available()) return [];
  const ids = requestId
    ? [bareId(requestId)]
    : book.openRequestsByDeliveries(assignedBy.projectId, store.listPendingExecutions().filter(run => run.memberId === assignedBy.id).flatMap(run => run.deliveryIds)).map(r => r.id);
  for (const id of ids) book.addLink(id, delivery.id, delivery.memberId);
  return ids;
}

/** 보고 보완 글이 잇는 앞 실행(Store.hasReportMessage 와 같은 표지). */
const SUPPLEMENT_SOURCE = /^\[시스템\] 보고 보완: 실행 (\S+)의/;

/** noteTeamReport 의 결과. */
export interface TeamReportNote {
  /** 보고를 적고 단계를 맞춘 요청. */
  requestIds: string[];
  /**
   * 이 보고가 어느 요청의 것인지 서버가 정하지 못한 요청(그 턴에 서로 다른 요청의 지시가 함께 실렸거나, 요청에 잇지 않은 다른 지시·대표 직접 글이
   * 함께 실렸다). 링크·단계를 바꾸지 않았다: PM 이 보고를 읽고 요청마다 owner_notify 로 정한다(PM 에게 가는 보고 글에 그 안내를 붙인다).
   */
  unresolved: string[];
}

/**
 * 팀장이 완료·막힘을 보고했다(recordPost 의 거래 안에서 부른다). 그 팀장의 지금 턴(끝나지 않은 실행, 보고 보완이면 그 앞 실행까지)에 실린 지시가
 * 요청에 이어져 있으면 링크에 그 보고를 적는다. 하나라도 막힘이면 요청을 blocked 로 두고 급한 비서 소식(request_blocked)을 남긴다.
 * 이어진 지시가 모두 완료면 reported(PM 이 그 보고를 받아 owner_notify 로 끝내므로 소식은 없다).
 * 그 턴의 일이 한 요청의 지시뿐일 때만 이렇게 정한다. 서로 다른 요청의 지시가 한 봉투로 들어왔거나 요청에 잇지 않은 지시·대표 직접 글이 함께 있으면,
 * 보고 한 건이 어느 일의 것인지 알 수 없다(한 건만 막혀도 다른 요청까지 막힘으로 알리게 된다). 그때는 아무것도 바꾸지 않고 unresolved 로 돌려준다.
 */
export function noteTeamReport(store: Store, member: Member, message: Message): TeamReportNote {
  const none: TeamReportNote = { requestIds: [], unresolved: [] };
  if (member.kind !== "worker" || (message.kind !== "완료" && message.kind !== "막힘")) return none;
  if (!store.secretaryModeOn(member.projectId)) return none;
  const book = secretaryBook(store);
  if (!book.available()) return none;
  const runs = store.listPendingExecutions().filter(run => run.memberId === member.id);
  const deliveryIds = new Set(runs.flatMap(run => run.deliveryIds));
  for (const id of [...deliveryIds]) {
    const delivery = store.getDelivery(id);
    const source = delivery?.kind === "system" ? SUPPLEMENT_SOURCE.exec(delivery.text)?.[1] : undefined;
    const run = source ? store.getExecutionJournal(source) : null;
    if (run && run.memberId === member.id) for (const earlier of run.deliveryIds) deliveryIds.add(earlier);
  }
  const links = book.linksByDeliveries([...deliveryIds]).filter(link => link.memberId === member.id);
  const touched = [...new Set(links.map(link => link.requestId))];
  if (!touched.length) return none;
  const linked = new Set(links.map(link => link.deliveryId));
  const otherWork = [...deliveryIds].some(id => {
    if (linked.has(id)) return false;
    const delivery = store.getDelivery(id);
    return !!delivery && delivery.memberId === member.id && (delivery.kind === "instruction" || delivery.kind === "user_message");
  });
  if (touched.length > 1 || otherWork) return { requestIds: [], unresolved: touched };
  for (const link of links) book.markLink(link.requestId, link.deliveryId, message.kind, message.id);
  for (const id of touched) {
    const request = book.request(id);
    if (!request || CLOSED_STAGES.has(request.stage)) continue;
    if (message.kind === "막힘") {
      if (request.stage === "blocked") continue;
      book.setStage(id, "blocked", clipLine(message.body ? `${message.title} — ${message.body}` : message.title, REQUEST_SUMMARY_MAX));
      noteDigest(store, member.projectId, {
        kind: "request_blocked", wake: true, urgent: true, refType: "message", refId: message.id, requestId: id,
        text: `요청 #${id} '${quotedInline(clipLine(request.summary, 80))}' 막힘 — ${quotedInline(clipLine(member.name, 40))}: ${quotedInline(clipLine(message.title, 160))} #${message.id}`,
      });
    } else if (request.links.length && request.links.every(link => link.reportedKind === "완료")) {
      book.setStage(id, "reported");
    }
  }
  return { requestIds: touched, unresolved: [] };
}

/** PM 에게 가는 팀장 보고 글에 붙이는 줄: 이 보고가 어느 요청의 것인지 서버가 정하지 못했다(noteTeamReport 의 unresolved). AI 에게 주는 글. */
export function unresolvedReportLine(requestIds: readonly string[]): string {
  return `이 보고를 쓴 턴에는 비서 요청 ${requestIds.map(id => `#${id}`).join(", ")} 의 지시가 다른 일과 함께 들어 있어, 서버가 어느 요청의 결과인지 정하지 않았습니다(요청 단계는 그대로). 보고를 읽고 요청마다 owner_notify(완료·막힘, request_id)로 정하세요.`;
}
