// 대표 쪽 업무 흐름(G): 대표의 메시지·결재 답·할 일 완료, 대표가 AI 가 닫은 결재를 다시 열기,
// 받을 사람이 없어 멈춘 대표의 글을 총괄에게 넘기기. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
// 원본을 저장소에 쓰고 전달 의도를 줄 세운 뒤 펌프를 민다. 총괄 띄우기·펌프·턴 상태는 Orchestrator 가 맡고, 여기서는 포트로만 부른다.
import { constants, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import type { RevisionPrecondition, TodoDoneRequest, TodoWriteResult } from "../../shared/operations.ts";
import type { AnswerReq, Attachment, Decision, DecisionItem, DecisionReanswerReq, Delivery, Member, Message, Project, ReviewReq, SendMessageReq, Todo } from "../../shared/types.ts";
import type { DeliveryRecovery } from "../delivery-recovery.ts";
import { ANSWER_CHANGE_TAIL, answerLabel, attachmentLines, bracketed, formatAnswer, formatAnswerChangeHead, formatAnswerFor, formatSystem, formatTodoDone, formatTodoUndone, formatUserMessage, normalizeSpace, quotedInline } from "../delivery-text.ts";
import { formatItemsAnswer, itemAnswerText, itemsChangeTail, partialAnswerOf, partialRef } from "../decision-items.ts";
import { sanitizeName } from "../files.ts";
import { HOLD_NOTES } from "../hold-codes.ts";
import { gitHubText, saveGitHubNote, type GitHubNote } from "../github-context.ts";
import { reviewBody, reviewCode, reviewCount, saveReview, type ReviewLine, type ReviewNote } from "../review-notes.ts";
import { josa } from "../roles.ts";
import { refreshScheduled, scheduledContext } from "../schedule-runs.ts";
import { briefingBefore } from "../opener-consent.ts";
import { BRIEFING_REPLY_LINE } from "../opener-text.ts";
import { scheduledRun } from "../schedule-consent.ts";
import { openers } from "../openers.ts";
import { serverCards } from "../server-cards.ts";
import type { Answered } from "../suggestions.ts";
import { ApiError, type NewDelivery, type Store } from "../store.ts";
import { itemAnswerFiles, viewedDecisionLine } from "../viewed-file.ts";
import { stripControls } from "../text.ts";
import { WAKE_POST_KINDS } from "./member.ts";
import type { RelayedAnswer } from "./secretary.ts";
import type { CheckItem } from "../checks/book.ts";
import { provisionalBook, type ProvisionalAnswer } from "../provisional-book.ts";
import { assignedText, assignItems, noteDecisionChanged, noteDecisionMemo, noteItemMemos, openMemoItems } from "./checks.ts";
import { clipLine, noteDigest, secretaryBook } from "../secretary-book.ts";
import { langsParam, textRef, type ServerTextParam } from "../../shared/server-text.ts";

/** 대표 쪽 흐름이 Orchestrator 에서 받는 것: 원본 저장(store), 전달 의도와 펌프, 그리고 총괄 띄우기 같은 세션 수명의 입구. */
export interface OwnerFlowPort {
  readonly store: Store;
  readonly deliveryRecovery: DeliveryRecovery;
  /** IAMCEO 데이터 폴더. 첨부를 직원별 inbox 폴더로 잇는다. */
  readonly home: string;
  /** 서버를 닫는 중이다. */
  closed(): boolean;
  pump(memberId: string): Promise<void>;
  /** 줄 세우고 곧바로 민다. */
  deliver(input: NewDelivery): Promise<Delivery>;
  /** 보관했거나 보관 중인 프로젝트면 ApiError(409). */
  requireActive(project: Project): void;
  /** 총괄을 명부에 올리고 띄우기 시작한다. retainOnFailure: 띄우지 못해도 명부에 남겨 대표의 글을 붙잡아 둔다. */
  beginConductor(project: Project, retainOnFailure: boolean): { member: Member; ready: Promise<void> };
  ensureConductor(projectId: string): Promise<Member>;
  /** 0.3.0: 비서를 명부에 올리고 띄우기 시작한다(beginConductor 와 같은 모양). 없으면(옛 포트) 비서 모드에서도 총괄을 띄운다. */
  beginSecretary?(project: Project, retainOnFailure: boolean): { member: Member; ready: Promise<void> };
  /** 0.3.2(N3): 방금 맡긴 일의 분명한 취소면 서버가 바로 멈춘다(SecretaryFlows.quickCancel). 아니면 null. */
  quickCancel?(secretary: Member, message: Message): Promise<unknown> | null;
  /** 0.3.0: 비서를 찾거나 띄운다(잠든 비서는 깨운다). */
  ensureSecretary?(projectId: string): Promise<Member>;
  /** 실행을 켠 프로젝트: 멈춘 글을 총괄에게 넘기고 모든 직원의 전달을 민다. */
  enableProject(projectId: string): Promise<void>;
  /** 실행기 연결만 다시 본다(화면 요청용). */
  refreshHealth(): Promise<void>;
  /** waiting 인데 답하지 않은 결재가 남지 않았으면 지금 하는 대로 고친다. */
  refreshWaiting(memberId: string): void;
  isBusy(member: Member): boolean;
  /** 0.2.7 묶음 1: 지금 이 팀장에게 넣는 전달이 언제 들어가는지(총괄에게 주는 한국어 한 줄). */
  deliveryOutlook(memberId: string): string;
  /**
   * 0.2.7 묶음 4(핫픽스 B 남은 것): 턴이 끝난 팀장인가. 바쁘지 않거나, Codex 가 띄운 백그라운드 프로그램 때문에만 바쁜(명부에 쉬는 중으로 보이는) 팀장.
   * 없으면(옛 포트) isBusy 만 본다.
   */
  turnEnded?(member: Member): boolean;
  /** 턴 밖의 상태로 돌린다(답하지 않은 결재가 있으면 waiting, 없으면 idle). */
  settle(member: Member): void;
  /** 결재 답을 기다리는 직접 띄운 CLI 를 깨운다(flows/member.ts). */
  wakeAsk(decisionId: string): void;
  /** 직접 띄운 CLI 의 수신함 대기를 깨운다(flows/member.ts). */
  wakeInbox(memberId: string): void;
  /** 직원 보고를 총괄에게 보내는 글(flows/member.ts). */
  reportText(message: Message): string;
  /** 0.4.0(S1·S2): 하던 턴에 끼워도 되는 전달이다. 없으면(옛 포트) 턴 끝을 기다린다. */
  interjectNow?(delivery: Delivery): void;
}

export class OwnerFlows {
  private readonly store: Store;

  constructor(private readonly port: OwnerFlowPort) {
    this.store = port.store;
  }

  /**
   * 받을 사람이 없어 멈춘 대표의 말·답·완료를 넘긴다. 대표 글은 대표 쪽(0.3.0 비서 모드면 비서), 결재 답·할 일 완료는 팀 쪽(총괄, 비서 모드의 PM)이다.
   * 비서 모드가 꺼진 프로젝트는 예전처럼 셋 다 총괄에게 간다.
   */
  async adoptOrphans(projectId: string): Promise<void> {
    if (this.orphanMessages(projectId).length + this.orphanAnswers(projectId).length + this.orphanTodos(projectId).length === 0) return;
    const secretaryMode = this.store.secretaryModeOn(projectId) && !!this.port.beginSecretary;
    if (secretaryMode) {
      // 0.3.0: 대표 글(비서 쪽)을 먼저, 따로 넘긴다. 비서를 띄우지 못해도 던지지 않으므로 결재 답·할 일 완료(PM 쪽) 넘기기와
      // 30초 점검의 다른 프로젝트를 막지 않는다. PM 쪽은 모드가 꺼진 프로젝트의 총괄과 같다(총괄을 띄우지 못하면 예전처럼 던진다).
      this.adoptOrphanMessagesBySecretary(projectId);
      if (this.orphanAnswers(projectId).length + this.orphanTodos(projectId).length === 0) return;
    }
    const conductor = await this.port.ensureConductor(projectId);
    // 기다리는 사이 겹친 호출이 이미 넘겼을 수 있다. 여기부터 줄 세우기까지 await 가 없어야 두 번 넘기지 않는다.
    const messages = secretaryMode ? [] : this.orphanMessages(projectId);
    const answers = this.orphanAnswers(projectId);
    const todos = this.orphanTodos(projectId);
    for (const message of messages) {
      this.store.enqueue({
        projectId,
        memberId: conductor.id,
        kind: "user_message",
        text: formatUserMessage(message.body, this.attachmentsFor(conductor, message.attachments), message.id, false, this.store.secretaryModeOn(projectId)) + this.messageContext(message),
        refType: "message",
        refId: message.id,
      });
    }
    for (const d of answers) this.store.enqueue({ projectId, memberId: conductor.id, kind: "answer", text: this.answerText(d, conductor), refType: "decision", refId: d.id });
    for (const t of todos) {
      this.store.enqueue({ projectId, memberId: conductor.id, kind: "todo_done", text: this.todoDoneText(t, conductor), refType: "todo", refId: t.id });
      this.store.setTodoNoticePending(t.id, false);
    }
  }

  /**
   * 0.3.0(S2): 비서 모드의 고아 대표 글을 비서에게 넘긴다(한 거래, 기다리지 않는다). 잠든 비서는 펌프가 같은 세션으로 깨운다.
   * 비서가 없으면 대표 글을 보낼 때(sendUserMessage)와 같이 띄우기 시작하되 못 띄워도 명부에 남긴다(retainOnFailure): 글은 그 비서 앞에 보류되고
   * 다시 열기는 펌프가 간격을 두고 되풀이한다. 예전에는 ensureSecretary 로 띄우다 실패하면 비서를 지우고 던져서, 30초 점검이 틱마다 비서를 새로
   * 만들었다 지우고 뒤 차례 프로젝트(모드가 꺼진 프로젝트 포함)를 건너뛰었다. 여기서는 어떤 실패도 던지지 않고 로그만 남긴다.
   */
  private adoptOrphanMessagesBySecretary(projectId: string): void {
    let booting: Promise<void> | null = null;
    let secretaryId: string | null = null;
    try {
      const project = this.store.requireProject(projectId);
      this.port.requireActive(project);
      this.store.transaction(() => {
        const messages = this.orphanMessages(projectId);
        if (!messages.length) return;
        let secretary = this.store.getSecretary(projectId);
        if (!secretary) {
          const spawn = this.port.beginSecretary!(project, true);
          secretary = spawn.member;
          booting = spawn.ready;
        }
        secretaryId = secretary.id;
        for (const message of messages) {
          this.store.enqueue({ projectId, memberId: secretary.id, kind: "user_message",
            text: formatUserMessage(message.body, this.attachmentsFor(secretary, message.attachments), message.id, false, this.store.secretaryModeOn(projectId)) + this.messageContext(message), refType: "message", refId: message.id });
        }
      });
    } catch (e) {
      console.warn(`${projectId} 멈춘 대표 글을 비서에게 넘기지 못했습니다:`, (e as Error).message);
      return;
    }
    if (booting) void (booting as Promise<void>).catch(e => console.warn(`${projectId} 멈춘 대표 글을 받을 비서를 띄우지 못했습니다:`, (e as Error).message));
    if (secretaryId) void this.port.pump(secretaryId).catch(e => console.warn(`${projectId} 비서 전달 펌프 실패:`, (e as Error).message));
  }

  /**
   * 0.3.0: 비서 모드를 껐다. 비서 앞에 남은 것(아직 넣지 않은 것)을 총괄에게 옮긴다(같은 트랜잭션). 대표 글은 총괄에게 가는 대표 글로,
   * 결재 답·할 일 완료는 총괄의 폴더로 첨부를 이은 같은 글로 다시 만든다. 비서만 읽을 글(지금 상황·시스템 글)은 버리고, 소식 묶음(news)은 버리되
   * 그 창을 다시 열어 둔다(다시 켜면 비서에게 나간다).
   * 총괄이 없으면 옮기지 않고 대표 글만 받는 이 없는 글(고아)로 남긴다: 30초 점검(retryOrphans)이 총괄을 띄워 넘긴다. 새로 넣은 전달을 돌려준다.
   */
  handOverFromSecretary(projectId: string, secretaryId: string): Delivery[] {
    return this.store.transaction(() => {
      const lead = this.store.getConductor(projectId);
      return this.store.reassignPending(secretaryId, (d): NewDelivery | null => {
        // 0.3.0(S5): 아직 들어가지 않은 소식 묶음(news)은 총괄에게 옮기지 않는다(비서에게 쓴 글이다). 지우면 그 창의 항목도 사라지니, 창을 다시 열어
        // 다시 켜면 비서에게 나가게 한다(SecretaryBook.reopenSent).
        if (d.kind === "news") { secretaryBook(this.store).reopenSent(d.id); return null; }
        if (!lead) return null;
        if (d.kind === "user_message" && d.refType === "message" && d.refId) {
          const message = this.store.getMessage(d.refId);
          if (!message || message.projectId !== projectId) return null;
          return { projectId, memberId: lead.id, kind: "user_message", text: formatUserMessage(message.body, this.attachmentsFor(lead, message.attachments), message.id, false, this.store.secretaryModeOn(projectId)) + this.messageContext(message), refType: "message", refId: message.id };
        }
        if (d.kind === "answer" && d.refType === "decision" && d.refId) {
          const decision = this.store.getDecision(d.refId);
          return decision ? { projectId, memberId: lead.id, kind: "answer", text: this.answerText(decision, lead), refType: "decision", refId: decision.id } : null;
        }
        // 0.3.5 목록 결재: 일부만 답한 글은 카드에 묶이지 않은 전달이다. 답을 잃지 않게 글 그대로 옮긴다.
        if (partialAnswerOf(d)) return { projectId, memberId: lead.id, kind: "answer", text: d.text, refId: d.refId };
        if (d.kind === "todo_done" && d.refType === "todo" && d.refId) {
          const todo = this.store.getTodo(d.refId);
          return todo ? { projectId, memberId: lead.id, kind: "todo_done", text: this.todoDoneText(todo, lead), refType: "todo", refId: todo.id, wake: d.wake } : null;
        }
        return null;
      });
    });
  }

  /**
   * 0.3.0: 비서 모드를 끄며 비서를 잠재웠다. 비서가 받아 처리하던(그 턴이 끊긴) 대표 글과, 넣는 중이라 handOverFromSecretary 가 옮기지 못한 대표 글을
   * 총괄에게 다시 넣는다(같은 글 모양). 대표 글이 사라지지 않게 한다. 비서가 이미 요청으로 넘긴 글(PM 이 받았다)과 총괄에게 이미 간 글은 건너뛴다.
   * 비서 앞에 남은 넣는 중의 전달은 지우지 않는다(전달 확인이 끝나야 정리된다). 총괄이 없으면 넣지 않는다. 새로 넣은 전달을 돌려준다.
   */
  handOverInFlight(projectId: string, messageIds: readonly string[]): Delivery[] {
    if (!messageIds.length) return [];
    return this.store.transaction(() => {
      const lead = this.store.getConductor(projectId);
      if (!lead) {
        console.warn(`${projectId} 비서가 받던 대표 글 ${messageIds.length}건을 넘길 총괄이 없습니다`);
        return [];
      }
      const book = secretaryBook(this.store);
      const moved: Delivery[] = [];
      for (const id of new Set(messageIds)) {
        const message = this.store.getMessage(id);
        if (!message || message.projectId !== projectId || !message.mine) continue;
        if (book.requestIdContaining(projectId, id)) continue;
        if (this.store.listDeliveriesByRef("message", id, projectId).some(d => d.memberId === lead.id && d.kind === "user_message")) continue;
        moved.push(this.store.enqueue({ projectId, memberId: lead.id, kind: "user_message",
          text: formatUserMessage(message.body, this.attachmentsFor(lead, message.attachments), message.id, false, this.store.secretaryModeOn(projectId)) + this.messageContext(message), refType: "message", refId: message.id }));
      }
      return moved;
    });
  }

  /** 실행이 켜진 프로젝트에서 총괄을 못 띄워 멈춘 말이 있으면 다시 시도한다. 실행기가 돌아오면 저절로 풀린다. */
  private repairSourceIntents(projectId: string): void {
    this.store.transaction(() => {
      for (const message of this.store.listMessagesMissingDeliveries(projectId)) {
        const member = message.targetMemberId ? this.store.getMember(message.targetMemberId) : null;
        if (member) this.store.enqueue({ projectId, memberId: member.id, kind: "user_message", text: formatUserMessage(message.body, this.attachmentsFor(member, message.attachments), message.id, true, this.store.secretaryModeOn(projectId)) + this.messageContext(message), refType: "message", refId: message.id });
      }
      for (const decision of this.store.listAnswersMissingDeliveries(projectId)) {
        const member = decision.memberId ? this.store.getMember(decision.memberId) : null;
        if (member && member.origin !== "manual") this.store.enqueue({ projectId, memberId: member.id, kind: "answer", text: this.answerText(decision, member), refType: "decision", refId: decision.id });
      }
      const lead = this.store.getConductor(projectId);
      // 0.2.10: 직원이 쓴 보고만 SQL 에서 고른다(예전에는 넘김이 영영 생기지 않는 총괄 자신의 보고까지 30초마다 모두 조립하고 여기서 버렸다).
      if (lead) for (const message of this.store.listWorkerReportsMissingDeliveries(projectId, lead.id)) {
        this.store.enqueue({ projectId, memberId: lead.id, kind: "report", text: this.port.reportText(message), wake: WAKE_POST_KINDS.has(message.kind), refType: "message", refId: message.id });
      }
    });
  }

  async retryOrphans(): Promise<void> {
    if (this.port.closed()) return;
    for (const project of this.store.listProjects()) {
      if (!project.runnerEnabled) continue;
      this.repairSourceIntents(project.id);
      if (this.store.getConductor(project.id)) {
        // 한 프로젝트의 실패(총괄·비서를 띄우지 못함)가 뒤 차례 프로젝트의 복구·넘기기를 막지 않게 프로젝트마다 잡는다(총괄이 없을 때의 enableProject 와 같다).
        await this.adoptOrphans(project.id).catch((e) => console.warn(`${project.name} 멈춘 글 넘기기 재시도 실패:`, (e as Error).message));
        for (const id of new Set(this.store.listUndelivered(project.id).map(d => d.memberId))) void this.port.pump(id);
        continue;
      }
      // 편입은 세션 하나를 넘겨준 것이다. 대표가 시키지 않은 총괄을 띄워 옛 지시를 실행하지 않는다.
      if (this.store.runnerByAdopt(project.id)) continue;
      if (this.orphanMessages(project.id).length + this.orphanAnswers(project.id).length + this.orphanTodos(project.id).length === 0) continue;
      await this.port.enableProject(project.id).catch((e) => console.warn(`${project.name} 총괄 띄우기 재시도 실패:`, (e as Error).message));
    }
  }

  /** 전달 항목이 없는 대표 메시지: 총괄이 없을 때 보류됐거나, 총괄을 띄우다 실패해 항목째 사라졌다. */
  private orphanMessages(projectId: string): Message[] {
    return this.store.listMessagesMissingDeliveries(projectId).filter(m => !m.targetMemberId);
  }

  /** 답했는데 물은 직원이 없어(가져온 카드, 닫힌 직원) 아무에게도 가지 않은 결재. */
  private orphanAnswers(projectId: string): Decision[] {
    return this.store.listAnswersMissingDeliveries(projectId).filter(d => !d.memberId || !this.store.getMember(d.memberId));
  }

  private orphanTodos(projectId: string): Todo[] {
    return this.store.listTodoNoticesPending(projectId);
  }

  /** Legacy retry requests schedule evidence collection and never bypass a fence. */
  async resendMessage(existing: Message): Promise<Message> {
    const current = this.store.requireMessage(existing.id);
    if (current.delivery !== "failed") return current;
    const target = current.targetMemberId ? this.store.getMember(current.targetMemberId) : null;
    if (current.targetMemberId && !target) throw new ApiError(409, "그 팀원이 닫혀 다시 보낼 수 없습니다. 새 글로 보내세요", "resend_member_closed");
    await this.port.refreshHealth();
    this.store.requireReachable(current.projectId, target);
    let deliveries = this.store.listDeliveriesByRef("message", current.id, current.projectId);
    if (!deliveries.length) deliveries = [this.port.deliveryRecovery.materializeLegacyMessage(current.id)];
    for (const d of deliveries) {
      if (d.status !== "delivered") this.port.deliveryRecovery.beginRecovery(d.id);
    }
    await this.port.deliveryRecovery.tick();
    return this.store.requireMessage(current.id);
  }

  /** 0.4.0: 줄에서 기다린 예약 글을 보내기 바로 앞에서 지금에 맞게 고친다(늦은 만큼, 그 사이 지운 것). */
  refreshScheduled(member: Member, fresh: Delivery[]): Delivery[] {
    return refreshScheduled(this.store, fresh, message => formatUserMessage(message.body, this.attachmentsFor(member, message.attachments), message.id, false, this.store.secretaryModeOn(message.projectId)) + this.messageContext(message));
  }

  /** 대표 말이 아닌 자료를 전달 글 끝에 붙인다. copy 는 총괄에게 보내는 알림 사본: 의견을 단 코드 대신 개수만 적는다. */
  private messageContext(message: Message, copy = false): string {
    const review = (copy ? reviewCount(this.store.db, message.id) : scheduledContext(this.store, message) + this.openerContext(message) + reviewCode(this.store.db, message.id)) + gitHubText(this.store.db, message.id, copy);
    if (!message.contextFileId) return review;
    const file = this.store.getFile(message.contextFileId);
    return file && file.projectId === message.projectId ? `\n[시스템 자료 맥락 · 대표 원문 아님]\n대표가 보던 자료: ${file.title.replace(/[\r\n]+/g, " ")} (${file.id})${copy || message.targetMemberId ? "" : viewedDecisionLine(this.store, message)}${review}` : review;
  }

  /** 비서가 먼저 건 말에 대꾸한 글이면 무엇에 대한 대꾸인지. 예약으로 들어온 글은 대꾸가 아니다. */
  private openerContext(message: Message): string {
    const briefing = message.targetMemberId || scheduledRun(this.store.db, message.id) ? null : briefingBefore(this.store.db, message.id);
    if (!briefing) return "";
    // 다 만들고 반영하지 않은 일도 브리핑의 '정할 것'이다.
    return briefing.facts.decide?.length || this.store.listOpenDecisions(message.projectId).some(d => d.kind !== "usage_limit" && d.kind !== "tool_permission") ? BRIEFING_REPLY_LINE : "";
  }

  /**
   * 0.4.0(S4): 대표가 코드 줄에 단 의견을 글 하나로 보낸다. 본문에는 대표가 쓴 말과 위치만 있고, 코드 줄(lines)은 전달 글에만 붙는다.
   * 받는 이: 고른 팀원 → 작업본의 팀장 → 총괄(비서 모드면 PM). 같은 id 로 다시 온 요청은 http 가 먼저 거른다.
   */
  async sendReview(projectId: string, req: ReviewReq, lines: ReviewLine[]): Promise<Message> {
    const chosen = req.to ? this.store.getMember(req.to) : null;
    if (req.to && chosen?.projectId !== projectId) throw new ApiError(400, "이 프로젝트의 팀원이 아닙니다", "member_not_in_project");
    const wt = req.source === "project" ? null : this.store.getWorktree(req.source);
    const owner = wt?.memberId ? this.store.getMember(wt.memberId) : null;
    // 비서 모드가 아니면 총괄은 받는 이를 비운 글로 받는다(지금 대화와 같다). 비서 모드에서 비우면 비서가 받으므로 PM 을 고른다.
    const target = chosen ?? owner ?? (this.store.secretaryModeOn(projectId) ? this.store.getConductor(projectId) : null);
    this.store.requireReachable(projectId, target);
    const review: ReviewNote = { source: req.source, scope: req.scope, key: req.key, ...(req.note ? { note: req.note } : {}), items: lines };
    return this.sendUserMessage(projectId, { id: req.id, text: reviewBody(this.store, review), targetMemberId: target?.id ?? null }, { review });
  }

  /** 0.4.0(S7): 대표가 맡긴 GitHub 이슈·리뷰 의견. 받는 이를 정하지 않았으면 총괄(비서 모드면 PM)이다. */
  async sendGitHub(projectId: string, req: { id: string; text: string; targetMemberId: string | null }, note: GitHubNote): Promise<Message> {
    const target = (req.targetMemberId ? this.store.getMember(req.targetMemberId) : null) ?? (this.store.secretaryModeOn(projectId) ? this.store.getConductor(projectId) : null);
    this.store.requireReachable(projectId, target);
    return this.sendUserMessage(projectId, { id: req.id, text: req.text, targetMemberId: target?.id ?? null }, { github: note });
  }

  /**
   * 대표 글을 적고 받는 이에게 넣는다. review 는 코드 줄에 단 의견(S4), github 는 맡긴 이슈·리뷰 의견(S7), scheduled 는 예약으로 들어온 글(0.4.0): record 는 글을 적은 바로 뒤, 같은 거래 안에서 불린다.
   * 첫 await 앞까지 동기다: 예약의 틱이 이 성질에 기대어 같은 시각을 두 번 넣지 않는다(tests/schedules.test.ts).
   */
  async sendUserMessage(projectId: string, req: SendMessageReq, opts: { review?: ReviewNote; github?: GitHubNote; scheduled?: { record(messageId: string): void } } = {}): Promise<Message> {
    // D5-10: 대표 글에 섞인 제어문자(백스페이스 등)는 저장 전에 지운다(http 도 먼저 지운다. 다른 길로 와도 같게).
    req = { ...req, text: stripControls(req.text) };
    const project = this.store.requireProject(projectId);
    this.port.requireActive(project);
    if (req.contextFileId && this.store.getFile(req.contextFileId)?.projectId !== projectId) throw new ApiError(400, "이 프로젝트의 자료가 아닙니다", "file_other_project");
    const attachments = (req.attachmentIds ?? []).map(id => this.store.getAttachment(id)).filter((a): a is Attachment => a !== null);
    const chosen = req.targetMemberId ? this.store.requireMember(req.targetMemberId) : null;
    if (chosen && chosen.projectId !== projectId) throw new ApiError(400, "이 프로젝트의 팀원이 아닙니다", "member_not_in_project");
    // 0.3.0 비서 모드: 대표 글은 비서가 받는다. 비서를 고른 글은 받는 이를 비운 글과 같다(대표 글의 targetMemberId 는 null 로 남겨
    // 비서의 턴이 '직접' 턴이 되지 않게 한다: 급한 지시의 근거·같은 지시 막기·답 상태 계산이 지금 그대로다). PM·팀장을 고르면 비상구로 지금처럼 직접 보낸다.
    const target = chosen?.kind === "secretary" ? null : chosen;
    const secretaryMode = !target && this.store.secretaryModeOn(projectId) && !!this.port.beginSecretary;
    let recipient = target ?? (secretaryMode ? this.store.getSecretary(projectId) : this.store.getConductor(projectId));
    let booting: Promise<void> | null = null, suggested: Answered | null = null;
    const { value: message, deliveries } = this.store.withDeliveryIntents(() => {
      const message = this.store.createMessage({ id: req.id, projectId, mine: true, who: "나", kind: "나", body: req.text,
        targetMemberId: target?.id ?? null, targetName: target?.name ?? null, attachments, contextFileId: req.contextFileId, delivery: "queued" });
      if (opts.review) saveReview(this.store.db, message.id, projectId, opts.review);
      if (opts.github) saveGitHubNote(this.store.db, message.id, projectId, opts.github);
      opts.scheduled?.record(message.id);
      // 0.4.0: 비서가 먼저 한 제안의 답이면 여기서 적는다. 때가 되어 들어온 예약 글, 코드에 단 의견, GitHub 에서 맡긴 일은 답이 아니다.
      if (secretaryMode && !opts.scheduled && !opts.review && !opts.github) suggested = openers(this.store).takeAnswer(message);
      if (!recipient && project.runnerEnabled) {
        // 비서 모드인데 비서가 없으면 비서를 띄운다(총괄이 없을 때 총괄을 띄우는 것과 같은 모양).
        const spawn = secretaryMode ? this.port.beginSecretary!(project, true) : this.port.beginConductor(project, true);
        recipient = spawn.member;
        booting = spawn.ready;
      }
      if (!recipient) return this.store.setMessageDelivery(message.id, "held", HOLD_NOTES.runner_disabled);
      return message;
    }, message => {
      if (!recipient) return [];
      const intents: NewDelivery[] = [{ projectId, memberId: recipient.id, kind: "user_message",
        text: formatUserMessage(message.body, this.attachmentsFor(recipient, attachments), message.id, !!target, this.store.secretaryModeOn(projectId)) + this.messageContext(message) + (suggested?.line ?? ""), refType: "message", refId: message.id }];
      const conductor = this.store.getConductor(projectId);
      // 0.2.7 묶음 1(점검 D1-6과 같은 까닭): 접수한 순간이라 아직 넣기 전이다. '이미 전달했습니다'가 아니라 서버가 맡았다는 것과 지금 상태를 쓴다.
      // 0.3.0: 대표→비서 글에는 PM 사본을 보내지 않는다(비서가 요청으로 넘긴다). 비상구(대표가 PM·팀장을 고른 글)는 비서 소식의 깨우지 않는 항목(owner_direct)으로도 알린다(2단계).
      if (target && conductor && conductor.id !== target.id) intents.push({ projectId, memberId: conductor.id, kind: "system",
        text: formatSystem(`대표가 ${target.name}에게 직접 지시했습니다 #${message.id}. 서버가 ${target.name}에게 전달합니다(${this.port.deliveryOutlook(target.id)}). 같은 일을 다시 시키지 말고, 결과 보고를 기다려 판만 맞추세요.`) + this.messageContext(message, true), wake: false });
      // 0.3.0(S5): 비상구 글은 비서 소식의 깨우지 않는 항목(owner_direct)으로 비서에게도 알린다(참고만). 모드가 꺼졌으면 아무것도 하지 않는다.
      if (target) noteDigest(this.store, projectId, { kind: "owner_direct", wake: false, refType: "message", refId: message.id,
        text: `대표가 ${bracketed(target.name)}에게 직접: ${bracketed(clipLine(message.body, 200))} #${message.id}` });
      return intents;
    });
    if (booting) void (booting as Promise<void>).catch(e => console.warn(`${project.name} ${secretaryMode ? "비서를" : "총괄을"} 띄우지 못했습니다:`, (e as Error).message));
    // 0.3.2(N3): 비서에게 전달하기 전에 멈춘다(비서가 받는 판 요약에 '취소'가 보이게). 못 하면 예전처럼 비서가 정한다.
    // 0.4.0: 예약으로 들어온 '취소해'는 그때 한 말이 아니라 바로 취소하지 않는다.
    // 제안에 '하지 마'라고 한 것은 제안을 마다한 것이지 하던 일의 취소가 아니다.
    const declined = (suggested as Answered | null)?.answer;
    if (secretaryMode && recipient && !booting && !opts.scheduled && (!declined || declined === "said")) {
      try { void this.port.quickCancel?.(recipient, message)?.catch(e => console.warn(`${project.name} 바로 취소하지 못했습니다:`, (e as Error).message)); }
      catch (e) { console.warn(`${project.name} 바로 취소하지 못했습니다:`, (e as Error).message); }
    }
    for (const id of new Set(deliveries.map(d => d.memberId))) void this.port.pump(id);
    return this.store.requireMessage(message.id);
  }

  /** 첨부를 그 직원의 폴더로 잇는다. CLI 는 이 폴더만 승인 없이 읽고, 다른 프로젝트의 첨부는 열지 않는다. */
  attachmentsFor(member: Member, attachments: Attachment[]): Attachment[] {
    if (attachments.length === 0) return attachments;
    const dir = join(this.port.home, "inbox", member.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return attachments.map((a) => {
      // 전에 올라온 첨부의 이름에는 위험한 글자가 남아 있을 수 있다. 전달 글에 들어가는 경로는 이 이름으로 만든다.
      const dest = join(dir, `${a.id}-${sanitizeName(a.name)}`);
      try {
        // 0.3.2 점검: 링크가 아니라 복제(APFS 는 공간을 더 쓰지 않는다)로 준다. 링크면 팀장이 받은 파일을 제자리에서 고칠 때 대표의 원본도 바뀌고,
        // 크기가 달라진 원본 때문에 정기 백업까지 실패했다. 예전에 링크로 준 것은 다시 전달할 때 복제로 바꾼다.
        const given = statSync(dest, { throwIfNoEntry: false }), source = given && given.nlink > 1 ? statSync(a.path) : null;
        if (!given || (source && source.ino === given.ino && source.dev === given.dev)) {
          const temp = `${dest}.${process.pid}.tmp`;
          rmSync(temp, { force: true });
          copyFileSync(a.path, temp, constants.COPYFILE_FICLONE);
          renameSync(temp, dest);
        }
        return { ...a, path: dest };
      } catch {
        return a; // 원본이 사라졌으면 그대로 알린다. 읽는 쪽에서 오류가 보인다.
      }
    });
  }

  todoDoneText(todo: Todo, member: Member): string {
    const attachments = (todo.completionFileIds ?? []).map(id => this.store.getAttachment(id)).filter((a): a is Attachment => a !== null);
    return [formatTodoDone(todo), ...attachmentLines(this.attachmentsFor(member, attachments))].join("\n");
  }

  /** 0.2.7 묶음 4(D3-4): 결재 답 전달 글. 대표가 붙인 첨부를 받는 팀장의 폴더로 이어 경로 줄을 붙인다(할 일 완료와 같은 모양). */
  answerText(decision: Decision, member: Member, at: string | null = decision.answeredAt): string {
    if (decision.items) return [formatItemsAnswer(decision, at, this.store.secretaryModeOn(member.projectId)), ...attachmentLines(this.attachmentsFor(member, [...decision.answerAttachments ?? [], ...itemAnswerFiles(this.store, decision)])), ...itemsChangeTail(decision, at)].join("\n");
    return formatAnswerFor(decision, this.attachmentsFor(member, decision.answerAttachments ?? []), this.store.secretaryModeOn(member.projectId));
  }

  async dropTodo(todoId: string, reason?: string): Promise<Todo> {
    return this.writeTodo(todoId, true, {}, { outcome: "dropped", reason: (reason === undefined ? "" : stripControls(reason)).trim() || "대표가 필요 없음으로 정리" });
  }

  /**
   * 대표의 할 일 체크. 0.2.7 묶음 4(D1-5·D3-9): done 일 때 outcome 으로 닫는 결과를 고른다. 했음(done, 기본)·필요 없음(dropped: 메모가 까닭)·
   * 팀장에게 맡김(delegated: 메모가 부탁, '했음'으로 보내지 않는다). 셋 다 부탁한 팀장(없으면 총괄)에게 알린다.
   */
  async setTodoDone(todoId: string, done: boolean, completion: { note?: string; fileIds?: string[]; outcome?: "done" | "dropped" | "delegated" } = {}): Promise<Todo> {
    if (!done && completion.outcome !== undefined) throw new ApiError(400, "완료할 때만 답과 첨부를 붙일 수 있습니다", "todo_answer_requires_done");
    const note = completion.note === undefined ? undefined : stripControls(completion.note);
    if (done && completion.outcome === "dropped") return this.writeTodo(todoId, true, { fileIds: completion.fileIds }, { outcome: "dropped", reason: note?.trim() || "대표가 필요 없음으로 정리" });
    if (done && completion.outcome === "delegated") return this.writeTodo(todoId, true, { note, fileIds: completion.fileIds }, { outcome: "delegated", reason: note?.trim() || null });
    return this.writeTodo(todoId, done, { note, fileIds: completion.fileIds });
  }

  private async writeTodo(todoId: string, done: boolean, completion: { note?: string; fileIds?: string[] }, close?: { outcome: "dropped" | "delegated"; reason: string | null }): Promise<Todo> {
    for (const id of completion.fileIds ?? []) if (!this.store.getAttachment(id)) throw new ApiError(400, "업로드된 첨부를 찾을 수 없습니다", "upload_not_found");
    if (!done && (completion.note !== undefined || completion.fileIds?.length)) throw new ApiError(400, "완료할 때만 답과 첨부를 붙일 수 있습니다", "todo_answer_requires_done");
    let targetId: string | null = null;
    const { todo, changed } = this.store.transaction(() => {
      const before = this.store.requireTodo(todoId);
      if (before.done !== done) this.store.setTodoCompletion(todoId, done ? completion.note ?? null : null, done ? completion.fileIds ?? [] : []);
      if (close && before.done && before.outcome !== close.outcome) throw new ApiError(409, "이미 끝났거나 정리된 할 일입니다", "todo_finished");
      const result = close && !before.done
        ? { todo: this.store.closeTodo(todoId, { outcome: close.outcome, reason: close.reason, by: "대표" }), changed: true }
        : this.store.setTodoDone(todoId, done);
      if (!result.changed) return result;
      const todo = result.todo;
      const target = (todo.memberId ? this.store.getMember(todo.memberId) : null) ?? this.store.getConductor(todo.projectId);
      targetId = target?.id ?? null;
      if (!done) {
        this.store.setTodoNoticePending(todo.id, false);
        this.store.cancelPendingFor("todo", todo.id);
        this.reconcileTodoCorrections(todo.id);
      } else if (target) {
        const delivery = this.store.enqueue({ projectId: todo.projectId, memberId: target.id, kind: "todo_done", text: this.todoDoneText(todo, target), refType: "todo", refId: todo.id });
        this.store.patchDeliveryRetry(delivery.id, { correctionRevision: this.store.todoRevision(todo.id) });
        const conductor = this.store.getConductor(todo.projectId);
        if (conductor && conductor.id !== target.id) {
          // 0.2.7 묶음 1(점검 D1-5): 총괄 사본은 깨우지 않는다. 깨우면 총괄이 같은 소식을 그 팀장에게 다시 지시했다(11-10 뒤 14건 중 9건).
          // 소식은 서버가 그 팀장에게 따로 전한다는 것을 글머리에 밝힌다. 총괄은 다음 턴에 함께 읽는다.
          const relay = formatSystem(`대표가 ${target.name}의 할 일을 닫았습니다. 서버가 이 소식을 ${target.name}에게 따로 전합니다(${this.port.deliveryOutlook(target.id)}). 같은 소식을 다시 전하지 마세요. 대표 메모에 따라 다른 일을 더 시킬 때만 지시하세요.`);
          const notice = this.store.enqueue({ projectId: todo.projectId, memberId: conductor.id, kind: "todo_done", text: `${relay}\n${this.todoDoneText(todo, conductor)}`, refType: "todo", refId: todo.id, wake: false });
          this.store.patchDeliveryRetry(notice.id, { correctionRevision: this.store.todoRevision(todo.id) });
          this.store.afterCommit(() => { void this.port.pump(conductor.id); });
        } else if (!conductor && target.kind === "worker") {
          this.store.setTodoNoticePending(todo.id, true);
        }
      } else this.store.setTodoNoticePending(todo.id, true);
      return result;
    });
    if (changed && done && !targetId && this.store.requireProject(todo.projectId).runnerEnabled && !this.store.runnerByAdopt(todo.projectId)) {
      await this.port.ensureConductor(todo.projectId).catch(e => console.warn("할 일 완료를 받을 총괄을 띄우지 못했습니다:", (e as Error).message));
      await this.adoptOrphans(todo.projectId);
      const conductor = this.store.getConductor(todo.projectId);
      if (conductor && targetId && conductor.id !== targetId) void this.port.pump(conductor.id);
      targetId ??= conductor?.id ?? null;
    }
    if (changed && targetId) {
      if (done) await this.port.pump(targetId);
      else void this.port.pump(targetId);
    }
    return todo;
  }

  /** A successful old send is an external fact. Compensate only after it settles. */
  reconcileTodoCorrections(todoId?: string): void {
    this.store.transaction(() => {
      const groups = new Map<string, Delivery[]>();
      for (const delivery of this.store.listDeliveriesByRef("todo", todoId || undefined)) if (delivery.refId) {
        const key = `${delivery.refId}:${delivery.memberId}`;
        groups.set(key, [...(groups.get(key) ?? []), delivery]);
      }
      for (const deliveries of groups.values()) {
        const delivered = deliveries.filter(d => d.status === "delivered").at(-1);
        if (!delivered?.refId) continue;
        const todo = this.store.getTodo(delivered.refId);
        if (!todo || todo.done) continue;
        const text = formatTodoUndone(todo);
        const revision = this.store.todoRevision(todo.id);
        if (delivered.text === text || deliveries.some(d => d.text === text && this.store.getDeliveryRetry(d.id).correctionRevision === revision)) continue;
        // A still unresolved older write can land after the correction. Wait for evidence.
        if (deliveries.some(d => d.status === "delivering" || this.store.inputState(d.memberId).unresolvedDispatches.some(dispatch => dispatch.items.some(item => item.deliveryId === d.id)))) continue;
        const correction = this.store.enqueue({ projectId: todo.projectId, memberId: delivered.memberId, kind: "todo_done", text, refType: "todo", refId: todo.id });
        this.store.patchDeliveryRetry(correction.id, { correctionRevision: revision });
        this.store.afterCommit(() => { void this.port.pump(correction.memberId); });
      }
    });
  }

  /** 대표가 AI 가 닫은 결재를 다시 연다. 결재할 항목으로 돌아가고, 물은 직원과 총괄에게 깨우지 않고 알린다. */
  async reopenDecision(decisionId: string): Promise<Decision> {
    const decision = this.store.requireDecision(decisionId);
    this.port.requireActive(this.store.requireProject(decision.projectId));
    if (decision.status !== "closed" || !decision.closeKind) throw new ApiError(409, "AI가 닫은 결재만 다시 열 수 있습니다", "decision_reopen_refused");
    if (serverCards(this.store).cannotReopen(decisionId)) throw new ApiError(409, ERROR_CODES.server_card_withdrawn.ko, "server_card_withdrawn");
    // Y: 다시 연 까닭은 코드로 남겨 보고 언어로 그린다(한국어면 예전 문장 그대로).
    const who = decision.closedBy ?? "AI";
    const followUp = this.store.getDecisionFollowUp(decisionId);
    const reopened = this.store.reopenDecision(decisionId, decision.closeReason ? textRef("card.reopen_by_owner_reason", { who, reason: normalizeSpace(decision.closeReason) }) : textRef("card.reopen_by_owner", { who }));
    const asker = decision.memberId ? this.store.getMember(decision.memberId) : null;
    const note = `대표가 결재 #${decision.id} 를 다시 열었습니다(질문 '${quotedInline(decision.title)}'). 닫은 것은 취소이며 답이 오면 전달됩니다`;
    if (asker && asker.origin !== "manual") {
      await this.port.deliver({ projectId: decision.projectId, memberId: asker.id, kind: "system", text: formatSystem(note), wake: false });
      const fresh = this.store.getMember(asker.id);
      // 핫픽스 B 남은 것: Codex 백그라운드 프로그램만 남은 팀장도 턴은 끝났다(명부는 쉬는 중). 다시 연 결재를 기다리는 '결재 기다림'으로 바꾼다.
      if (fresh?.status === "idle" && (this.port.turnEnded ? this.port.turnEnded(fresh) : !this.port.isBusy(fresh))) this.port.settle(fresh);
    }
    // 닫으며 준 후속 지시는 이미 나갔을 수 있다. 그 일을 하는 팀장에게도 닫음이 취소됐다고 알린다.
    const doer = followUp?.kind === "instruction" ? this.store.getMember(followUp.memberId) : null;
    if (doer && doer.id !== asker?.id && doer.origin !== "manual") await this.port.deliver({ projectId: decision.projectId, memberId: doer.id, kind: "system", text: formatSystem(`${note}. 그 결재를 닫으며 받은 후속 지시는 대표의 답이 올 때까지 새로 진행하지 마세요`), wake: false });
    const lead = this.store.getConductor(decision.projectId);
    if (lead && lead.id !== asker?.id && lead.id !== doer?.id) await this.port.deliver({ projectId: decision.projectId, memberId: lead.id, kind: "system", text: formatSystem(note), wake: false });
    return this.store.requireDecision(reopened.id);
  }

  async setTodoDoneV2(todoId: string, request: TodoDoneRequest, precondition: RevisionPrecondition): Promise<TodoWriteResult> {
    if (this.store.todoRevision(todoId) !== precondition.expectedRevision) throw new ApiError(409, "할 일이 변경되었습니다", "REVISION_CONFLICT");
    const writing = this.setTodoDone(todoId, request.done, request);
    const revision = this.store.todoRevision(todoId);
    const todo = await writing;
    return { todo, revision };
  }

  async dropTodoV2(todoId: string, request: { reason?: string }, precondition: RevisionPrecondition): Promise<TodoWriteResult> {
    if (this.store.todoRevision(todoId) !== precondition.expectedRevision) throw new ApiError(409, "할 일이 변경되었습니다", "REVISION_CONFLICT");
    const writing = this.dropTodo(todoId, request.reason);
    const revision = this.store.todoRevision(todoId);
    return { todo: await writing, revision };
  }

  /**
   * 보통 결재의 답(도구 승인·사용 한도 카드는 Orchestrator.answerDecision 이 먼저 가른다). 물은 직원에게 보내고, 총괄에게는 깨우지 않는 소식으로 알린다.
   * 0.3.0(S7): relayed 는 비서가 대표의 대화 글을 근거로 답한 것이다(server/flows/secretary.ts 가 검사를 마치고 부른다). 카드에 누가 답했는지를 함께 적고,
   * 팀장에게 가는 답 글은 '[대표 답(비서 전달) …] 대표 원문 "…"'(formatAnswer), PM 에게는 '비서가 대표 말 "…"로 답했습니다'로 알린다.
   */
  answerDecision(decisionId: string, req: AnswerReq, relayed?: RelayedAnswer): Decision {
    let booting: Promise<void> | null = null;
    const by = relayed ? { secretaryId: relayed.secretary.id, sourceMessageId: relayed.sourceMessageId, quote: relayed.quote, quotes: relayed.quotes ?? new Map<string, string>() } : undefined;
    let memo: CheckItem[] = [];
    let first: ProvisionalAnswer | null = null, urgent: Delivery | undefined;
    type Written = { decision: Decision; changed: boolean; at?: string | null; before?: Decision; replaced?: DecisionItem[] };
    const { value: { decision, changed }, deliveries } = this.store.transaction(() => {
      const write = (): Written => req.items ? this.store.answerDecisionItems(decisionId, req, by) : this.store.answerDecision(decisionId, req, by);
      const answered = this.store.withDeliveryIntents(write, ({ decision, changed, at = decision.answeredAt, before, replaced = [] }) => {
        if (!changed) return [];
        // 0.3.5 목록 결재: 남은 항목이 있어 카드가 열려 있다. 이번 답만 먼저 보내고, 카드 상태(전달됨·다시 열기)와 엮이지 않게 결재에 묶지 않는다.
        const partial = decision.status === "open";
        // 0.3.5: 대표가 덧붙인 메모는 항목이다(자동 검사가 꺼졌으면 빈 목록). 물은 팀장에게 가는 답 글에 싣고, 그 전달에 잇는다.
        memo = decision.items ? noteItemMemos(this.store, decision, at) : noteDecisionMemo(this.store, decision);
        const asker = decision.memberId ? this.store.getMember(decision.memberId) : null;
        let conductor = this.store.getConductor(decision.projectId);
        const project = this.store.requireProject(decision.projectId);
        if (!asker && !conductor && project.runnerEnabled && !this.store.runnerByAdopt(project.id)) {
          const spawn = this.port.beginConductor(project, true);
          conductor = spawn.member;
          booting = spawn.ready;
        }
        const recipient = asker ?? conductor;
        const intents: NewDelivery[] = [];
        // 0.3.5: 다 답한 카드에서 대표가 비서의 답을 바꿨다. 새 글이 카드의 답을 모두 다시 싣고 가므로 아직 들어가지 않은 앞 글은 그만둔다(OwnerFlows.reanswerDecision 과 같다).
        if (before && before.status !== "open") {
          this.store.cancelPendingFor("decision", decision.id);
          for (const d of this.store.listDeliveriesByRef("decision", decision.id, project.id)) if (d.kind === "answer") this.store.supersedeDelivery(d.id, "대표가 결재 답을 바꿔 앞 답 전달을 그만뒀습니다");
          memo = [...new Map([...memo, ...openMemoItems(this.store, decision)].map(i => [i.id, i])).values()];
        }
        // 0.4.0(S2): 추천안으로 먼저 한 일이 있으면 확정하거나 바로잡게 한다. 앞 답의 전달을 거둔 뒤에 본다(팀장이 그 글을 봤는지를 전달로 안다).
        first = provisionalBook(this.store).answered(decision, at);
        // 직접 띄운 직원의 답은 받아 갈 때 카드에서 만든다. 일부만 답한 것은 카드가 열려 있어 그 길로 가지 않으므로 지금 넣는다.
        if (recipient && (partial || asker?.origin !== "manual")) intents.push({ projectId: project.id, memberId: recipient.id, kind: "answer", text: (first?.head ?? "") + this.answerText(decision, recipient, at) + (recipient.kind === "worker" ? assignedText(this.store, project.id, memo) : "") + (first?.tail ?? ""), ...(partial ? { refId: partialRef(decision.id, at!) } : { refType: "decision", refId: decision.id }) });
        // 0.2.7 묶음 1(점검 D1-6): 이 글은 답을 접수한 순간에 만든다. 그때는 아직 넣기 전이라 '이미 전달했습니다'가 아니라 서버가 맡았다는 것과 지금 상태를 쓴다.
        const who = relayed ? `비서가 대표 말 "${quotedInline(normalizeSpace(relayed.quote).slice(0, 200))}"(#${relayed.sourceMessageId})로` : "대표가";
        const changes = replaced.map(i => `${i.id}번 '${quotedInline(i.title)}' ${itemAnswerText(i)} → ${itemAnswerText(decision.items!.find(now => now.id === i.id)!)}`).join(", ");
        if (conductor && recipient && conductor.id !== recipient.id) intents.push({ projectId: project.id, memberId: conductor.id, kind: "system",
          text: formatSystem(`${changes ? `대표가 앱에서 비서가 전한 답을 바꿨습니다(${changes}). ` : ""}${who} ${decision.who}의 결재에 ${partial ? "일부만 답했습니다. 남은 항목은 카드에 있습니다" : "답했습니다"}. 서버가 ${decision.who}에게 전달합니다(${this.port.deliveryOutlook(recipient.id)}). 같은 일을 다시 시키지 말고, 결과 보고를 기다려 판만 맞추세요. 아직 들어갔는지는 roster 의 대기열로 봅니다.\n${decision.items ? formatItemsAnswer(decision, at, this.store.secretaryModeOn(project.id)) : formatAnswer(decision, this.store.secretaryModeOn(project.id))}`), wake: false });
        if (changes) this.noteItemsChanged(decision, replaced, changes, recipient?.id ?? null);
        return intents;
      });
      const answer = answered.deliveries.find(d => d.kind === "answer");
      if (answer && this.store.getMember(answer.memberId)?.kind === "worker") assignItems(this.store, memo, answer);
      if (answer && first) provisionalBook(this.store).noticed(decisionId, answer.id);
      if ((first as ProvisionalAnswer | null)?.urgent) urgent = answer;
      return answered;
    });
    if (!changed) return decision;
    if (booting) void (booting as Promise<void>).catch(e => console.warn("결재 답을 받을 총괄을 띄우지 못했습니다:", (e as Error).message));
    this.port.wakeAsk(decisionId);
    if (decision.memberId) this.port.wakeInbox(decision.memberId);
    if (urgent) this.port.interjectNow?.(urgent);
    for (const id of new Set(deliveries.map(d => d.memberId))) void this.port.pump(id);
    const asker = decision.memberId ? this.store.getMember(decision.memberId) : null;
    if (asker && asker.origin !== "manual") this.port.refreshWaiting(asker.id);
    return this.store.requireDecision(decisionId);
  }

  /** 0.3.5 목록 결재: 대표가 비서의 항목 답을 바꿨다고 비서에게 알리고 대표 대화에 남긴다(reanswerDecision 의 보통 결재와 같은 몫). */
  private noteItemsChanged(decision: Decision, replaced: readonly DecisionItem[], changes: string, recipientId: string | null): void {
    const secretary = this.store.secretaryModeOn(decision.projectId) ? this.store.getSecretary(decision.projectId) : null;
    if (secretary && secretary.id !== recipientId && secretary.origin !== "manual") {
      this.store.enqueue({ projectId: decision.projectId, memberId: secretary.id, kind: "system", wake: false,
        text: formatSystem(`대표가 결재 #${decision.id} '${quotedInline(decision.title)}'에서 네가 전한 항목 답을 앱에서 바꿨습니다: ${changes}. 대표에게 다시 묻지 말고, 같은 일로 결정 기록을 남겼다면 supersedes 로 고치세요.`) });
    }
    for (const item of replaced) {
      this.store.createMessage({ projectId: decision.projectId, who: "시스템", kind: "시스템", ...(secretary ? { about: secretary.id } : {}), text: textRef("chat.decision_reanswered",
        { title: `${normalizeSpace(decision.title)} · ${normalizeSpace(item.title)}`, before: itemAnswerText(item), after: itemAnswerText(decision.items!.find(i => i.id === item.id)!) }) });
    }
  }

  /**
   * 0.3.1(R4, plan-reading-reanswer (2)·critic 3·4): 대표가 비서가 대표 말로 답한 결재를 앱에서 다르게 다시 답한다(POST /api/decisions/:id/reanswer).
   * 한 거래에서: 카드를 대표의 새 답으로 바꾸고(store.reanswerDecision), 앞 답 전달을 가른다 —
   * - 아직 봉투에 실리지 않은 앞 답 전달은 거두고(cancelPendingFor), 물은 이가 앞 답을 본 적이 없으면 보통 답 글('[대표 답(원문) …]')만 넣는다.
   * - 넣는 중·넣음·복구 중인 것이 있으면 물은 이가 봤을 수 있다: '[대표 답 바꿈 …]' 머리 + 새 답 글 + 바로잡기 줄을 넣는다(하던 턴은 멈추지 않는다,
   *   명세 R4). 아직 확정되지 않은 앞 답 전달은 stopped(superseded_answer)·실패로 닫는다(카드는 다시 열지 않고 '전달 확인 필요'도 띄우지 않는다).
   * PM(물은 이가 PM 이 아니면)·비서(모드 켜짐)에게는 깨우지 않는 시스템 글, 대표 대화에는 '답을 바꿨습니다' 시스템 글(chat.decision_reanswered)을 남긴다.
   * 받을 이는 결재 답과 같다(물은 이, 없으면 총괄). 직접 띄운 세션은 전달 없이 카드만 바꾼다(ask 대기를 깨운다).
   */
  reanswerDecision(decisionId: string, req: DecisionReanswerReq): Decision {
    const card = this.store.requireDecision(decisionId);
    const project = this.store.requireProject(card.projectId);
    this.port.requireActive(project);
    const pumps = new Set<string>();
    let urgent: Delivery | undefined;
    const { decision, changed } = this.store.transaction(() => {
      const result = this.store.reanswerDecision(decisionId, req);
      if (!result.changed) return result;
      const { decision, before } = result;
      const asker = decision.memberId ? this.store.getMember(decision.memberId) : null;
      const conductor = this.store.getConductor(project.id);
      const recipient = asker ?? conductor;
      const previous = { choice: before.choice, note: before.note };
      // 0.3.5: 메모가 바뀌었으면 앞 메모의 항목을 내리고 새로 만든다. 그대로면 아직 답하지 않은 것을 새 답에 다시 잇는다.
      const renewed = noteDecisionChanged(this.store, before, decision);
      const memo = recipient?.kind === "worker" ? (renewed.length ? renewed : openMemoItems(this.store, decision)) : [];
      // 앞 답 전달: 거둘 수 있는 것(아직 봉투에 실리지 않음)은 거두고, 남은 것 가운데 실패하지 않은 것이 있으면 물은 이가 앞 답을 봤을 수 있다.
      const olds = this.store.listDeliveriesByRef("decision", decision.id, project.id).filter(d => d.kind === "answer");
      this.store.cancelPendingFor("decision", decision.id);
      const left = olds.map(d => this.store.getDelivery(d.id)).filter((d): d is Delivery => !!d);
      const seen = left.some(d => d.status !== "failed");
      for (const d of left) this.store.supersedeDelivery(d.id, "대표가 결재 답을 바꿔 앞 답 전달을 그만뒀습니다");
      if (recipient && asker?.origin !== "manual") {
        const first = provisionalBook(this.store).answered(decision);
        const answer = this.answerText(decision, recipient) + assignedText(this.store, project.id, memo);
        const text = (first?.head ?? "") + (seen ? [formatAnswerChangeHead(decision, previous), answer, ANSWER_CHANGE_TAIL].join("\n") : answer) + (first?.tail ?? "");
        const sent = this.store.enqueue({ projectId: project.id, memberId: recipient.id, kind: "answer", text, refType: "decision", refId: decision.id });
        assignItems(this.store, memo, sent);
        if (first) provisionalBook(this.store).noticed(decision.id, sent.id);
        // 0.4.0(S2): 먼저 하던 추천안을 아직 하고 있으면 하던 턴에 끼운다.
        if (first?.urgent) urgent = sent;
        pumps.add(recipient.id);
      }
      const was = answerLabel(decision, previous), now = answerLabel(decision, decision);
      if (conductor && recipient && conductor.id !== recipient.id) {
        this.store.enqueue({ projectId: project.id, memberId: conductor.id, kind: "system", wake: false,
          text: formatSystem(`대표가 ${decision.who}의 결재 #${decision.id} '${quotedInline(decision.title)}' 답을 앱에서 바꿨습니다: 비서가 전한 답 ${was} → 대표 답 ${now}. 서버가 ${decision.who}에게 새 답을 전하고 앞 답으로 한 일을 바로잡게 했습니다. 같은 일을 다시 시키지 말고, 앞 답을 전제로 맡긴 일이 있으면 바로잡아 판을 맞추세요.`) });
        pumps.add(conductor.id);
      }
      const secretary = this.store.secretaryModeOn(project.id) ? this.store.getSecretary(project.id) : null;
      if (secretary && secretary.id !== recipient?.id && secretary.origin !== "manual") {
        const quoted = before.answerSourceMessageId ? ` 대표 말 #${before.answerSourceMessageId} 로` : "";
        this.store.enqueue({ projectId: project.id, memberId: secretary.id, kind: "system", wake: false,
          text: formatSystem(`대표가 결재 #${decision.id} '${quotedInline(decision.title)}'의 답을 앱에서 바꿨습니다: 네가${quoted} 전한 ${was} → 대표 답 ${now}. 그 대표 글을 이 결재의 답으로 본 것이 맞지 않았습니다. 대표에게 다시 묻지 말고, 같은 일로 결정 기록을 남겼다면 supersedes 로 고치세요.`) });
      }
      // 대표 대화의 시스템 글(비서 모드면 비서 칸). 앞·새 답은 선택지 글, 메모만이면 '메모'(언어별).
      const label = (answer: { choice: string | null; note: string | null }): ServerTextParam => {
        const option = answer.choice ? decision.options.find(o => o.k === answer.choice) : undefined;
        return option ? normalizeSpace(option.label) : langsParam("메모", "note");
      };
      this.store.createMessage({ projectId: project.id, who: "시스템", kind: "시스템", text: textRef("chat.decision_reanswered", { title: normalizeSpace(decision.title), before: label(previous), after: label(decision) }),
        ...(secretary ? { about: secretary.id } : {}) });
      return result;
    });
    if (!changed) return decision;
    this.port.wakeAsk(decisionId);
    if (decision.memberId) this.port.wakeInbox(decision.memberId);
    if (urgent) this.port.interjectNow?.(urgent);
    for (const id of pumps) void this.port.pump(id);
    const asker = decision.memberId ? this.store.getMember(decision.memberId) : null;
    if (asker && asker.origin !== "manual") this.port.refreshWaiting(asker.id);
    return this.store.requireDecision(decisionId);
  }
}
