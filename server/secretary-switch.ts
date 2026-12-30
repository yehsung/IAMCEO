// 0.5.0: 비서의 AI 를 잠시 바꾸고 되돌린다. 언제 바꾸고 언제 돌아올지는 부르는 쪽(한도를 보는 코드)이 정한다. 여기는 대화가 끊기지 않게 옮기는 일만 한다.
// - 이어받기는 server/secretary-handover.ts·secretary-carry-text.ts, 끊긴 말은 server/secretary-cut.ts 가 맡는다. 팀원 화면에서 AI 를 바꾸는 길과 같은 길로 바꾼다.
// - 새 AI 가 뜨지 못하면 원래 AI 로 되돌리고 한도 기다림을 다시 건다. 대표의 글은 줄에 남아 있다.
// - 끝내고 띄우는 사이 서버가 꺼질 수 있어 '여는 중'을 DB 에 적는다. 켜질 때 남아 있으면 한 번 더 열어 보고, 안 되면 되돌린다.
import { sinceParam, textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { CliProvider, Member, PatchMemberReq } from "../shared/types.ts";
import { usageCliName } from "./api-outage.ts";
import { ApiError } from "./store.ts";
import { saveSetting, settingObject } from "./secretary-carry.ts";
import type { Store } from "./store.ts";

const KEY = "secretarySwitch";

/** quota: 한도가 차서 다른 AI 를 빌린다. return: 원래 AI 로 돌아온다. owner: 대표가 바꿨다. */
export type SwitchReason = "quota" | "return" | "owner";
export interface SecretarySwitchAsk {
  cli: CliProvider;
  modelOverride?: string | null;
  effortOverride?: PatchMemberReq["effortOverride"];
  reason: SwitchReason;
  /** 한도가 풀리는 때(ISO). 모르면 null. */
  until?: string | null;
  /** 되돌릴 때 다시 걸 한도의 글. 없으면 한도 기다림을 걸지 않는다. */
  limit?: string | null;
}
/**
 * 비서의 입력칸을 쓸 수 없어 바꾸지 못했다. 기다린다고 풀리지 않고 대표가 터미널에서 해 줄 일이 있다.
 * stuck: 터미널에 열린 창(닫지 못한 한도 메뉴나 모르는 창)이 입력칸을 가렸다. draft: 사람이 쓰던 글이 남아 있어 지켰다.
 */
export type SwitchBlock = "stuck" | "draft";
/**
 * switched 바꿈 · busy 일하는 중이라 바꾸지 않음(조건을 처음부터 다시 보고 다시 부른다) · reverted 그 AI 를 쓸 수 없거나 새 AI 가 뜨지 않아 되돌림
 * · stuck·draft 는 SwitchBlock.
 */
export type SwitchResult = "switched" | "busy" | "reverted" | SwitchBlock;
/** 일하는 중이라서가 아니라 그 AI 를 쓸 수 없어 거절한 까닭. */
const NOT_READY = new Set(["secretary_ai_not_ready", "held_secretary_ai", "held_ai_missing"]);
const MENU_STUCK = new Set(["usage_menu_close_failed", "usage_menu_unreadable"]);

interface Opening { from: Pick<Member, "cli" | "modelOverride" | "effortOverride">; ask: SecretarySwitchAsk; at: string }

export interface SecretarySwitchPort {
  readonly store: Store;
  carries(member: Member): boolean;
  /** settled 는 바꾸기가 끝난 뒤(실패해도), 기다리던 전달이 나가기 전에 부른다. ok 는 바꾸었는가. */
  patch(memberId: string, patch: PatchMemberReq, settled?: (ok: boolean) => void): Promise<Member>;
  reopen(member: Member): Promise<Member | null>;
  holdUsage(member: Member, raw: string, resetsAt: string | null): void;
  systemMessage(projectId: string, body: ServerTextRef, about: Member): void;
  /** 새 AI 의 세션이 떴다. 기다리던 글이 들어가기 전이고, '여는 중'을 지우는 거래 안이다. 알리는 일을 맡았으면 true(여기서는 알리지 않는다). */
  landed?(member: Member, ask: SecretarySwitchAsk): boolean;
  /** 서버가 켜진 뒤나 틱에서 끝맺지 못한 바꾸기를 되돌렸다. */
  gaveUp?(member: Member): void;
}

export class SecretarySwitch {
  private readonly moving = new Set<string>();
  constructor(private readonly port: SecretarySwitchPort) {}

  /** 지금 이 코드가 옮기는 중인 비서인가(대표가 바꾼 것과 구별한다). */
  owns(memberId: string): boolean { return this.moving.has(memberId); }

  /** 끝맺지 못한 바꾸기가 있는가(settle 이 마친다). */
  unfinished(memberId: string): boolean { return !!this.opening(memberId); }

  private opening(memberId: string): Opening | null { return (settingObject(this.port.store, KEY)[memberId] as Opening | undefined) ?? null; }
  private note(memberId: string, opening: Opening | null): void {
    const { [memberId]: _before, ...rest } = settingObject(this.port.store, KEY);
    saveSetting(this.port.store, KEY, opening ? { ...rest, [memberId]: opening } : rest);
  }

  async to(memberId: string, ask: SecretarySwitchAsk): Promise<SwitchResult> {
    const member = this.port.store.requireMember(memberId);
    if (member.kind !== "secretary" || !this.port.carries(member)) throw new Error("비서의 AI만 이 길로 바꿉니다");
    if (this.moving.has(memberId) || this.opening(memberId)) return "busy";
    if (member.cli === ask.cli) return "switched";
    this.moving.add(memberId);
    try {
      const { cli, modelOverride, effortOverride } = member;
      this.note(memberId, { from: { cli, modelOverride, effortOverride }, ask, at: new Date().toISOString() });
      try {
        await this.port.patch(memberId, { cli: ask.cli, ...(ask.modelOverride !== undefined ? { modelOverride: ask.modelOverride } : {}), ...(ask.effortOverride !== undefined ? { effortOverride: ask.effortOverride } : {}) },
          ok => { if (ok) this.opened(memberId); });
      } catch (error) {
        if (this.port.store.getMember(memberId)?.cli === cli) {
          // 아무것도 바꾸지 않았다. 일하는 중이면 다음에, 그 밖(로그인하지 않음 등)이면 쓸 수 없는 AI 다.
          this.note(memberId, null);
          const code = error instanceof ApiError && error.status === 409 ? error.code ?? "" : null;
          const reason = error instanceof ApiError ? error.reason : undefined;
          if (code !== null && MENU_STUCK.has(code) || reason === "close_screen_covered") return "stuck";
          if (reason === "close_draft_typed") return "draft";
          if (code !== null && !NOT_READY.has(code)) return "busy";
          console.warn(`${member.name}: 비서 AI 를 바꾸지 못했습니다:`, (error as Error).message);
          return "reverted";
        }
        console.warn(`${member.name}: 새 AI 가 뜨지 않아 되돌립니다:`, (error as Error).message);
        await this.revert(memberId);
        // 새 AI 가 떴는지 아직 모르면 지금은 되돌릴 수 없다. 기록이 남아 있어 다음 틱이 확인해 마친다.
        return this.opening(memberId) ? "busy" : "reverted";
      }
      return "switched";
    } finally { this.moving.delete(memberId); }
  }

  /** 서버가 켜질 때와 틱마다: 끝맺지 못한 바꾸기를 마친다. */
  async settle(): Promise<void> {
    for (const memberId of Object.keys(settingObject(this.port.store, KEY))) {
      if (this.moving.has(memberId)) continue;
      const opening = this.opening(memberId), member = this.port.store.getMember(memberId);
      if (!opening || !member || member.cli === opening.from.cli) { this.note(memberId, null); continue; }
      this.moving.add(memberId);
      try {
        const up = !!member.paneId && !["error", "offline"].includes(member.status) || !!await this.port.reopen(member).catch(() => null);
        if (up) this.opened(memberId); else await this.revert(memberId);
      } finally { this.moving.delete(memberId); }
      const now = this.port.store.getMember(memberId);
      if (now && !this.opening(memberId) && now.cli === opening.from.cli) this.port.gaveUp?.(now);
    }
  }

  private opened(memberId: string): void {
    const { store } = this.port, opening = this.opening(memberId);
    if (!opening) return;
    store.transaction(() => { this.note(memberId, null); const member = store.requireMember(memberId); if (!this.port.landed?.(member, opening.ask)) this.announce(member, opening.from.cli, opening.ask); });
  }
  private async revert(memberId: string): Promise<void> {
    const opening = this.opening(memberId);
    if (!opening) return;
    const { store } = this.port;
    const settled = () => {
      const member = store.requireMember(memberId);
      // 옮기지 못했으면 기록을 남겨 다음 틱에 다시 한다.
      if (member.cli !== opening.from.cli) return;
      store.transaction(() => {
        this.note(memberId, null);
        store.appendActivity(memberId, "system", textRef("activity.secretary_switch_reverted", { to: usageCliName(opening.ask.cli), from: usageCliName(opening.from.cli) }));
        if (opening.ask.limit) this.port.holdUsage(member, opening.ask.limit, opening.ask.until ?? null);
      });
    };
    await this.port.patch(memberId, opening.from, settled).catch(error => console.warn(`${memberId}: 원래 AI 로 되돌리지 못했습니다:`, (error as Error).message));
  }

  /** 새 AI 가 뜬 뒤 대표 대화에 한 줄. 돌아온 것은 활동에만 남긴다. 나눈 이야기가 없으면 말하지 않는다. */
  announce(member: Member, from: CliProvider, ask: Pick<SecretarySwitchAsk, "reason" | "until">): void {
    const to = usageCliName(member.cli), was = usageCliName(from);
    if (ask.reason === "return") { this.port.store.appendActivity(member.id, "system", textRef("activity.secretary_switch_returned", { to })); return; }
    if (!this.port.store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND mine = 1 AND target_member_id IS NULL LIMIT 1").get(member.projectId)) return;
    this.port.systemMessage(member.projectId, ask.reason === "owner" ? textRef("chat.secretary_switched", { to })
      : ask.until ? textRef("chat.secretary_switched_quota_until", { from: was, to, at: sinceParam(ask.until) }) : textRef("chat.secretary_switched_quota", { from: was, to }), member);
  }
}
