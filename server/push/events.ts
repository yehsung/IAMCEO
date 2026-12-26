import { createHash } from "node:crypto";
import type { Decision, Member, Message, MessageSecretaryAi } from "../../shared/types.ts";
import type { DomainRecorder } from "../service-contracts.ts";
import { PUSH_APPROVAL_CARD_DELAY_MS, PUSH_SECRETARY_DECISION_DELAY_MS } from "../../shared/push.ts";
import { PushStore } from "./store.ts";
import type { PushEpisode } from "./store.ts";

/** Compare normalized errors without persisting or transmitting the error text. */
export function pushErrorDigest(error: string | null): string | null {
  const normalized = error?.normalize("NFKC").trim().replace(/\s+/gu, " ");
  return normalized ? createHash("sha256").update(normalized).digest("hex") : null;
}
/** 같은 CLI 의 로그인 오류를 다시 알리지 않는 시간. */
export const LOGIN_ERROR_QUIET_MS = 10 * 60_000;
type ApprovalState = Pick<Member, "status" | "blockedReason"> & Partial<Pick<Member, "statusObservation">>;
export function isPushApproval(member: ApprovalState): boolean {
  return member.status === "blocked" && (member.blockedReason === "permission" || member.blockedReason === "selection" ||
    (member.blockedReason === "setup" && member.statusObservation?.source === "core" && member.statusObservation.error?.code === "folder_trust"));
}
function baseline(member: ApprovalState & Pick<Member, "id" | "lastError">): PushEpisode {
  return { memberId: member.id, blockedGeneration: 0, blockedActive: isPushApproval(member), errorGeneration: 0,
    errorActive: member.status === "error" || pushErrorDigest(member.lastError) !== null, errorDigest: pushErrorDigest(member.lastError) };
}

/** Synchronous SQL-only recorder. The caller must write the domain object on push.db in the same transaction.
 * No subscriptions: Bus rebroadcasts and network retries cannot create events. Production wiring belongs to W5/W6.
 */
export class PushEventRecorder implements DomainRecorder {
  constructor(readonly push: PushStore) {
    // INSERT only missing baselines. Restart must never reset generations or emit old incidents.
    push.transaction(() => {
      for (const row of push.db.query<{ id: string; status: Member["status"]; last_error: string | null; blocked_reason: Member["blockedReason"]; status_observation_json: string | null }, []>(
        "SELECT id,status,last_error,blocked_reason,status_observation_json FROM members").all()) {
        let statusObservation: Member["statusObservation"] = null;
        try { statusObservation = row.status_observation_json ? JSON.parse(row.status_observation_json) : null; } catch { /* No inferred approval from unreadable evidence. */ }
        if (!push.getEpisode(row.id)) push.saveEpisode(baseline({ id: row.id, status: row.status, lastError: row.last_error, blockedReason: row.blocked_reason, statusObservation }));
      }
    });
  }
  private readonly loginErrorAt = new Map<Member["cli"], number>();
  private requireDomainTransaction(): void {
    if (!this.push.db.inTransaction) throw new Error("PushEventRecorder requires the domain transaction on the same database");
  }
  private isSecretary(memberId: string): boolean {
    return this.push.db.query<{ kind: string }, [string]>("SELECT kind FROM members WHERE id=?").get(memberId)?.kind === "secretary";
  }
  /** 비서가 대표에게 전할 결재인가: 비서 모드가 켜져 있고 비서가 일할 수 있을 때. 사용 한도·도구 승인처럼 바로 답해야 하는 결재는 미루지 않는다. */
  private secretaryTells(decision: Decision): boolean {
    if (decision.kind || decision.toolPermission || !decision.projectId) return false;
    const status = this.push.db.query<{ status: string }, [string]>("SELECT status FROM members WHERE project_id=? AND kind='secretary'").get(decision.projectId)?.status;
    return status === "working" || status === "idle";
  }
  decision(before: Decision | null, after: Decision, context: { continues?: string; secretarySilent?: boolean } = {}): void {
    this.requireDomainTransaction();
    this.push.transaction(() => {
      // 잇는 카드: 앞 카드의 알림이 아직 나가지 않았으면(막 닫히며 거둬졌으면) 이 카드가 대신 알린다.
      if (context.continues) this.push.cancelInvalidPending();
      const told = !!context.continues && !this.push.decisionUnsent(context.continues);
      if (!told && after.status === "open" && (!before || before.status !== "open")) {
        this.push.recordEvent({ sourceKey: `ask:${after.id}:${after.updatedAt}`, kind: "decision", projectId: after.projectId,
          memberId: after.memberId, target: { screen: "inbox", projectId: after.projectId, decisionId: after.id }, occurredAt: this.push.timestamp() },
          undefined, !context.secretarySilent && this.secretaryTells(after) ? PUSH_SECRETARY_DECISION_DELAY_MS : 0);
      }
      this.push.cancelInvalidPending();
    });
  }
  alerted(what: { message?: string; decision?: string }): boolean {
    const { db } = this.push, sent = "EXISTS (SELECT 1 FROM push_deliveries d WHERE d.event_id = e.id AND d.state <> 'cancelled')";
    if (what.decision) return !!db.query(`SELECT 1 FROM push_events e WHERE e.kind = 'decision' AND substr(e.source_key, 1, ?1) = ?2 AND ${sent} LIMIT 1`).get(`ask:${what.decision}:`.length, `ask:${what.decision}:`);
    if (!what.message) return false;
    return !!db.query(`SELECT 1 FROM push_events e WHERE e.source_key = ? AND ${sent}`).get(`report-blocked:${what.message}`)
      || !!db.query("SELECT 1 FROM push_report_group_reports r JOIN push_report_group_recipients p ON p.group_id = r.group_id WHERE r.message_id = ? AND p.cancelled_at IS NULL LIMIT 1").get(what.message);
  }
  decisionTouched(before: Decision, after: Decision): void {
    this.requireDomainTransaction();
    this.push.moveSource(`ask:${before.id}:${before.updatedAt}`, `ask:${after.id}:${after.updatedAt}`);
  }
  /** 0.5.0: 비서의 AI 가 바뀐 것을 알리는 글. 한 번의 한도에 같은 일은 한 번만 알린다(비서가 여럿이어도, 서버가 다시 떠도). 보통 비서 글의 알림은 만들지 않는다. */
  private secretaryAi(message: Message, { event, episode, alert }: MessageSecretaryAi): void {
    // 카드의 알림은 이 글이 대신한다. PM·팀장도 함께 멈춘 카드는 따로 알려야 하므로 그대로 둔다.
    if (message.decisionId && this.onlyMember(message.decisionId, message.memberId!)) this.push.cancelDecision(message.decisionId);
    if (alert === "none") return;
    this.push.recordEvent({ sourceKey: `secretary-ai:${episode}:${event}`, kind: "secretary_reply", projectId: message.projectId, memberId: message.memberId,
      target: { screen: "chat", projectId: message.projectId, memberId: message.memberId, messageId: message.id }, occurredAt: this.push.timestamp() });
  }
  private onlyMember(decisionId: string, memberId: string): boolean {
    try {
      const row = this.push.db.query<{ usage_limit_json: string | null }, [string]>("SELECT usage_limit_json FROM decisions WHERE id=?").get(decisionId);
      return (JSON.parse(row?.usage_limit_json ?? "{}") as { memberIds?: string[] }).memberIds?.every(id => id === memberId) ?? false;
    } catch { return false; }
  }
  message(message: Message, context: { secretarySilent?: boolean; repeated?: boolean } = {}): void {
    if (message.mine || !message.memberId || context.repeated) return;
    // 0.4.0: 옮겨 온 프로젝트의 첫 인사는 알리지 않는다(업데이트한 날 프로젝트 수만큼 알림이 간다). 대화에만 남는다.
    if (message.textCode === "chat.secretary_arrived") return;
    // 0.3.4: 비서가 대표 대화에 쓴 글은 사람이 보낸 메시지처럼 글마다 한 번 알린다(완료 글도 2분씩 묶지 않는다).
    if (message.channel !== "team" && message.who !== "시스템" && message.kind !== "시스템" && this.isSecretary(message.memberId)) {
      this.requireDomainTransaction();
      if (message.secretaryAi) { this.secretaryAi(message, message.secretaryAi); return; }
      if (message.decisionId) this.push.cancelDecision(message.decisionId);
      // 결재를 전하는 글은 종류 설정(완료·막힘)에 막히지 않는 비서 글로 보낸다: 거둔 결재 알림을 이 알림이 대신한다.
      const kind = message.decisionId ? "secretary_reply" : message.kind === "완료" ? "report_complete" : message.kind === "막힘" ? "report_blocked" : "secretary_reply";
      this.push.recordEvent({ sourceKey: `secretary:${message.id}`, kind, projectId: message.projectId, memberId: message.memberId,
        target: { screen: "chat", projectId: message.projectId, memberId: message.memberId, messageId: message.id }, occurredAt: this.push.timestamp() });
      return;
    }
    if (message.kind !== "완료" && message.kind !== "막힘") return;
    // 0.3.0 비서 모드: 팀 소식 칸의 글(PM·팀장의 완료·막힘)은 알리지 않는다. 대표에게는 비서가 전한다(비서 글의 완료·막힘은 지금처럼 알린다).
    // channel 은 모드가 켜진 프로젝트에서만 'team' 이 된다(Store.createMessage). 결재·할 일·승인 대기·오류 알림은 그대로다.
    // 0.4.0: 비서가 말하지 못하는 동안에는 비서가 없던 때처럼 바로 알린다.
    if (message.channel === "team" && !context.secretarySilent) return;
    this.requireDomainTransaction();
    if (message.kind === "완료") this.push.appendReport(message);
    else this.push.recordEvent({ sourceKey: `report-blocked:${message.id}`, kind: "report_blocked", projectId: message.projectId,
      memberId: message.memberId, target: { screen: "chat", projectId: message.projectId, memberId: message.memberId, messageId: message.id }, occurredAt: this.push.timestamp() });
  }
  /**
   * context.restartOwned(D2-4·D4-2): 재시작(Mac·실행 엔진)으로 꺼져 서버가 스스로 다시 여는 중인 팀장이다(재시작 깨우기 표식이 기다림·여는 중).
   * 그동안의 오류(꺼짐 안내, 다시 열기 실패)는 이 팀장 하나로 알리지 않고 사건 상태만 적는다. 한 번의 재시작으로 팀장 수만큼 '오류' 알림이 갔다
   * (11-13 두 번, 각 15건 — 1분 안에 모두 다시 열렸다). 다시 열기에 실패한 팀장이 있으면 그 묶음이 끝날 때 한 번만 알린다(restartFailures).
   */
  member(before: Member, after: Member, context: { restartOwned?: boolean; loginError?: boolean } = {}): void {
    this.requireDomainTransaction();
    this.push.transaction(() => {
      const episode = this.push.getEpisode(after.id) ?? baseline(before);
      const blocked = isPushApproval(after) || (episode.blockedActive && after.status === "blocked" && after.blockedReason === "setup" &&
        before.blockedReason === "setup" && after.statusObservation?.freshness === "stale");
      const digest = pushErrorDigest(after.lastError);
      const error = after.status === "error" || digest !== null;
      const newBlocked = blocked && !episode.blockedActive;
      // 0.5.0: 로그인이 풀리면 그 계정을 쓰는 사람이 모두 멈춘다. 첫 사람만 알린다(나머지는 '로그인이 필요합니다' 할 일에 모인다).
      const loginAt = this.loginErrorAt.get(after.cli) ?? 0, sameLogin = !!context.loginError && Date.now() - loginAt < LOGIN_ERROR_QUIET_MS;
      const newError = error && (!episode.errorActive || (digest !== null && digest !== episode.errorDigest)) && !context.restartOwned && !sameLogin;
      if (newError && context.loginError) this.loginErrorAt.set(after.cli, Date.now());
      if (newBlocked) episode.blockedGeneration++;
      if (newError) episode.errorGeneration++;
      episode.blockedActive = blocked;
      episode.errorActive = error;
      // An error status with no text does not erase the digest of its active incident.
      episode.errorDigest = error ? digest ?? episode.errorDigest : null;
      this.push.saveEpisode(episode);
      if (newBlocked) this.push.recordEvent({ sourceKey: `blocked:${after.id}:${episode.blockedGeneration}`, kind: "approval_wait",
        projectId: after.projectId, memberId: after.id, target: { screen: "team", projectId: after.projectId, memberId: after.id }, occurredAt: this.push.timestamp() },
        // 폴더 신뢰·첫 설정 창(setup)은 도구 승인 카드가 되지 않으므로 미루지 않는다.
        undefined, after.blockedReason === "setup" ? 0 : PUSH_APPROVAL_CARD_DELAY_MS);
      if (newError) this.push.recordEvent({ sourceKey: `error:${after.id}:${episode.errorGeneration}`, kind: "error",
        projectId: after.projectId, memberId: after.id, target: { screen: "team", projectId: after.projectId, memberId: after.id }, occurredAt: this.push.timestamp() });
      this.push.cancelInvalidPending();
    });
  }
  /** 막힌 채 다른 창으로 넘어갔는데 카드로 올릴 수 없다: 앞 창의 알림과 다른 새 사건으로 '승인 대기'를 한 번 더 낸다. */
  approvalReminder(member: Member): void {
    this.requireDomainTransaction();
    this.push.transaction(() => {
      const episode = this.push.getEpisode(member.id);
      if (!episode?.blockedActive) return;
      episode.blockedGeneration++;
      this.push.saveEpisode(episode);
      this.push.recordEvent({ sourceKey: `blocked:${member.id}:${episode.blockedGeneration}`, kind: "approval_wait",
        projectId: member.projectId, memberId: member.id, target: { screen: "team", projectId: member.projectId, memberId: member.id }, occurredAt: this.push.timestamp() });
      this.push.cancelInvalidPending();
    });
  }
  /**
   * 재시작으로 꺼진 팀장을 서버가 다시 여는 한 묶음이 끝났고, 그 가운데 다시 열지 못한 팀장이 있다. 오류 알림을 한 번만 낸다
   * (아직 오류 상태인 첫 팀장의 팀 화면으로. 알림 글은 종류별 고정 문구라 이름·수는 싣지 않는다. 대화의 요약 글에 다 있다).
   * 이미 다른 길로 깨어나 오류가 풀린 팀장은 빼고, 남은 팀장이 없으면 알리지 않는다.
   */
  restartFailures(members: readonly Member[]): void {
    this.requireDomainTransaction();
    this.push.transaction(() => {
      const first = members.find(member => this.push.getEpisode(member.id)?.errorActive);
      if (!first) return;
      const episode = this.push.getEpisode(first.id)!;
      episode.errorGeneration++;
      this.push.saveEpisode(episode);
      this.push.recordEvent({ sourceKey: `error:${first.id}:${episode.errorGeneration}`, kind: "error",
        projectId: first.projectId, memberId: first.id, target: { screen: "team", projectId: first.projectId, memberId: first.id }, occurredAt: this.push.timestamp() });
      this.push.cancelInvalidPending();
    });
  }
}
