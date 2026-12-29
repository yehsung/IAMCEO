// 0.4.0(S12, A-8): 터미널 입력칸에 쓰던 글이 남아 지시가 못 들어갈 때 대표에게 묻는 카드(server_cards kind draft_clear).
//
// - 서버는 사람이 쓴 글을 스스로 지우지 않는다. 카드의 '지우고 이어서'를 대표가 눌렀을 때, 그 글이 그대로일 때만 지운다(CoreRunner.clearDraft).
// - 비서 모드를 켠 프로젝트의 Claude 팀장이고, 기다리는 전달이 있고, 같은 글로 10분 넘게 막혀 있을 때(지금 쓰는 중이 아닐 때)만 묻는다.
//   시각은 메모리에 둔다: 서버가 다시 뜨면 그때부터 10분이다.
// - '그대로 두기'를 고른 글로는 다시 묻지 않는다. 지우는 키의 결과를 모르면 다시 누르지 않으므로 그 글로도 다시 묻지 않는다.
// - 붙여넣은 글·그림·아주 긴 글은 묻지 않는다(draftKeepable): 지우면 무엇이었는지 남길 수 없다. 카드 대신 터미널에서 정리해 달라는 글을 한 번 올린다.
// - 전달이 들어가거나 글이 바뀌면 카드를 거둔다. 지금 읽을 수 없을 뿐이면(대표가 터미널을 쥔 동안) 그대로 둔다.
import { createHash } from "node:crypto";
import { draftKeepable } from "../runner/claude-screen.ts";
import type { ClearDraftResult, UnsentDraft } from "../runner/types.ts";
import { serverCards, type ServerCard, type ServerCardHandler } from "../server-cards.ts";
import type { Store } from "../store.ts";
import { textRef } from "../../shared/server-text.ts";
import type { Decision, Delivery, Member } from "../../shared/types.ts";

/** 같은 글로 이만큼 막혀 있어야 묻는다. */
export const DRAFT_ASK_MS = 10 * 60_000;
/** 카드에 보이는 글의 길이. 활동에는 지운 글을 그대로 남긴다. */
const SHOWN = 120;

export interface DraftClearPort {
  store: Store;
  /** 입력칸에 남은 글을 읽는다(글자를 넣거나 키를 누르지 않는다). 비었으면 "empty", 지금 읽을 수 없으면 null. */
  draft(member: Member): Promise<UnsentDraft | "empty" | null>;
  clear(member: Member, expected: { terminalId: string; hash: string }): Promise<ClearDraftResult>;
  /** 카드를 올렸다(푸시·Mac 알림). */
  asked(decision: Decision): void;
  /** 지워 줄 수 없는 글이 막고 있다. 대표가 터미널에서 정리하게 알린다. */
  stuck(member: Member, messageId: string): void;
  /** 지웠다. 기다리던 전달을 다시 민다. */
  cleared(memberId: string): void;
}

const heldByInput = (delivery: Delivery): boolean => delivery.holdReason === "input_busy";
const clip = (text: string, max: number) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > max ? `${line.slice(0, max - 1)}…` : line; };

export class DraftClear {
  /** 막고 있는 글과 그 글을 처음 본 때(팀장마다). */
  private readonly seen = new Map<string, { key: string; at: number; keepable: boolean }>();
  private checking = false;
  constructor(private readonly port: DraftClearPort) { serverCards(port.store).register(this.handler()); }

  private handler(): ServerCardHandler<"draft_clear"> {
    return {
      kind: "draft_clear",
      run: async card => {
        const { memberId, terminalId, draftHash } = card.target, member = this.port.store.getMember(memberId);
        if (!member || member.paneId !== terminalId) return { state: "changed" };
        // 지우기 전에 읽어 둔다. 지운 글은 활동에 남긴다.
        const draft = await this.port.draft(member);
        if (draft && (draft === "empty" || draft.hash !== draftHash || draft.terminalId !== terminalId)) return { state: "changed" };
        const result = draft ? await this.port.clear(member, { terminalId, hash: draftHash }) : "busy";
        if (result === "changed") return { state: "changed" };
        if (draft && result === "cleared") {
          this.port.store.appendActivity(memberId, "system", textRef("activity.draft_cleared", { text: draft.text }));
          this.port.cleared(memberId);
          return { state: "done" };
        }
        // 지울 글이 없었다(빈 칸의 안내 문구). 이제 빈 칸으로 읽으므로 기다리던 전달을 바로 민다.
        if (result === "hint") { this.port.cleared(memberId); return { state: "done" }; }
        this.port.store.appendActivity(memberId, "system", textRef(result === "busy" ? "activity.draft_clear_busy" : "activity.draft_clear_unknown"));
        return { state: "failed", result: { pressed: result === "unknown" } };
      },
      // 다시 켜졌을 때는 부르지 않고 failed 로 적는다(server-cards.ts recover).
      recover: async () => ({ state: "failed" }),
    };
  }

  /** 30초마다 부른다. */
  async check(now = Date.now()): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const project of this.port.store.secretaryProjects()) for (const member of this.port.store.listMembers(project.id)) {
        try { await this.look(member, now); } catch (error) { console.warn(`[draft] ${member.id}: 입력칸을 살피지 못했습니다:`, (error as Error).message); }
      }
    } finally { this.checking = false; }
  }

  private async look(member: Member, now: number): Promise<void> {
    const { store } = this.port, open = this.open(member), pending = member.cli === "claude" && member.paneId ? store.listPending(member.id) : [];
    // 전달은 몇 분마다 다시 해 보므로 그때마다 보류가 잠깐 풀린다. 한 번 막힌 것을 보았으면 글이 없어질 때까지 막힌 것으로 본다.
    // 다시 넣어 보는 짧은 동안에는 기다리는 전달이 없는 것처럼 보인다. 그때 카드를 거두거나 시각을 새로 세지 않는다.
    const waiting = pending.length > 0 || member.cli === "claude" && !!member.paneId && store.hasUndelivered(member.id);
    const blocked = waiting && (!!open || this.seen.has(member.id) || pending.some(heldByInput) || store.pumpVerdict(member.id)?.code === "input_hold");
    const draft = blocked ? await this.port.draft(member) : "empty";
    // 지금 읽을 수 없으면 글이 없어졌는지 모른다. 그 터미널이 그대로인 동안은 카드와 센 시각을 둔다.
    if (!draft && (!open || open.target.terminalId === member.paneId)) return;
    if (open && (!draft || draft === "empty" || open.target.draftHash !== draft.hash || open.target.terminalId !== draft.terminalId)) serverCards(store).withdraw(open.decisionId, textRef("card.draft_clear_gone"));
    if (!draft || draft === "empty") { this.seen.delete(member.id); return; }
    const key = `${draft.terminalId} ${draft.hash}`, seen = this.seen.get(member.id);
    if (seen?.key !== key) { this.seen.set(member.id, { key, at: now, keepable: draftKeepable(draft.text) }); return; }
    // 읽는 동안 들어갔을 수 있다.
    if (now - seen.at < DRAFT_ASK_MS || !store.hasUndelivered(member.id)) return;
    if (!seen.keepable) { const id = this.stuckId(member, key); if (!store.getMessage(id)) this.port.stuck(member, id); return; }
    if (!this.answered(member, draft)) this.ask(member, draft);
  }

  private ask(member: Member, draft: UnsentDraft): void {
    const { store } = this.port, params = { name: member.name, text: clip(draft.text, SHOWN) };
    const card = store.transaction(() => {
      const card = serverCards(store).ask({ kind: "draft_clear", target: { memberId: member.id, terminalId: draft.terminalId, draftHash: draft.hash }, decision: {
        projectId: member.projectId, memberId: member.id, who: member.name, title: store.renderText(textRef("card.draft_clear.title", params)), detail: "",
        options: [{ k: "clear", label: store.renderText(textRef("card.draft_clear.option_clear")) }, { k: "keep", label: store.renderText(textRef("card.draft_clear.option_keep")) }],
        texts: { text: textRef("card.draft_clear", params), options: { clear: { label: textRef("card.draft_clear.option_clear") }, keep: { label: textRef("card.draft_clear.option_keep") } } },
      } });
      store.createMessage({ projectId: member.projectId, memberId: member.id, who: member.name, kind: "질문", title: card.title, body: card.detail, decisionId: card.id });
      return card;
    });
    this.port.asked(card);
  }

  /** 같은 글로는 서버가 다시 떠도 한 번만 알린다. */
  private stuckId(member: Member, key: string): string { return `msg_draft_stuck_${member.id}_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`; }

  private cards(member: Member): ServerCard<"draft_clear">[] {
    return serverCards(this.port.store).list("draft_clear", member.projectId).filter(card => card.target.memberId === member.id);
  }
  private open(member: Member): ServerCard<"draft_clear"> | null {
    return this.cards(member).find(card => card.state === "asked" && this.port.store.getDecision(card.decisionId)?.status === "open") ?? null;
  }
  /** 이 글로 다시 묻지 않는가: 아직 열려 있거나, 지우는 중이거나, 두기로 했거나, 키를 눌렀는데 결과를 모른다. */
  private answered(member: Member, draft: UnsentDraft): boolean {
    return this.cards(member).some(card => card.target.draftHash === draft.hash && card.target.terminalId === draft.terminalId && this.settles(card));
  }
  private settles(card: ServerCard<"draft_clear">): boolean {
    const decision = this.port.store.getDecision(card.decisionId);
    if (card.state === "running" || card.state === "asked" && decision?.status === "open") return true;
    if (card.state === "failed") return (card.result as { pressed?: boolean } | null)?.pressed !== false;
    return card.state === "closed" && decision?.choice === "keep";
  }
  /** 이 전달이 입력칸에 남은 글 때문에 막혔고 그것을 이미 카드로 묻거나 알렸는가. 그러면 30분 지연 알림을 또 보내지 않는다. */
  covers(member: Member, delivery: Delivery): boolean {
    if (!heldByInput(delivery) && this.port.store.pumpVerdict(member.id)?.code !== "input_hold") return false;
    const seen = this.seen.get(member.id);
    if (seen && !seen.keepable) return !!this.port.store.getMessage(this.stuckId(member, seen.key));
    const last = this.cards(member)[0];
    return !!last && last.target.terminalId === member.paneId && this.settles(last);
  }
}
