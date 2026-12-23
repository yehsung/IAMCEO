// 0.3.5: 오래 쉰 팀장을 스스로 재운다. 쉬는 CLI 하나가 메모리 약 0.2GB 를 잡고 있다(12-23 실측). 재워도 대화는 남고, 일을 맡기면 이어서 연다.
import type { Member } from "../shared/types.ts";

/** 이보다 자주 볼 까닭이 없다(기준이 시간 단위다). */
export const IDLE_SLEEP_CHECK_MS = 10 * 60_000;
/** 재우지 못한 팀장(쓰던 글, 뒤에서 도는 프로그램, 조작 중인 터미널)을 다시 볼 때까지. */
export const IDLE_SLEEP_RETRY_MS = 6 * 3_600_000;

/** 마지막으로 움직인 때(ms). 새로 만들고 아무 일도 안 한 팀장은 만든 때부터 센다. */
export function lastMoved(member: Pick<Member, "lastActiveAt" | "nowAt" | "createdAt">): number {
  return Math.max(...[member.lastActiveAt, member.nowAt, member.createdAt].map(at => (at ? Date.parse(at) : 0) || 0));
}

/**
 * 재워 볼 만한가. 총괄·비서·본사 AI 와 직접 띄운 세션은 재우지 않는다. 정말 재워도 되는지(결재·대기열·초안·뒤 작업)는 sleepMember 가 본다.
 * 대기열 수(queuedCount)로 거르지 않는다: 깨우지 않는 소식(설정 안내·할 일 알림)도 세므로, 오래 쉰 팀장일수록 걸려 아무도 잠들지 못했다. 깨우는 글은 sleepMember 가 막는다.
 */
export function idleSleepDue(member: Member, hours: number, now: number): boolean {
  return hours > 0 && member.kind === "worker" && member.origin === "runner" && member.status === "idle"
    && !!member.sessionId && now - lastMoved(member) >= hours * 3_600_000;
}

export interface IdleSleepHost {
  members(): Member[];
  hours(): number;
  /** 다시 열 대화 기록이 있는가. 없다고 확인되면 재우지 않는다(재우면 그 맥락을 잃는다). */
  resumable(member: Member): boolean;
  sleep(member: Member): Promise<unknown>;
  slept(member: Member, hours: number): void;
}

export class IdleSleeper {
  private checkedAt = 0;
  private running = false;
  private readonly refused = new Map<string, number>();
  constructor(private readonly host: IdleSleepHost) {}

  /** 한 번에 한 명씩 차례로 재운다. 재운 팀장의 id 를 돌려준다. */
  async run(now = Date.now()): Promise<string[]> {
    const hours = this.host.hours();
    if (hours <= 0 || this.running || now - this.checkedAt < IDLE_SLEEP_CHECK_MS) return [];
    this.checkedAt = now;
    this.running = true;
    const slept: string[] = [];
    try {
      for (const [id, at] of this.refused) if (now - at >= IDLE_SLEEP_RETRY_MS) this.refused.delete(id);
      for (const { id } of this.host.members().filter(m => idleSleepDue(m, hours, now) && !this.refused.has(m.id))) {
        // 앞사람을 재우는 사이 일을 받았거나 닫혔을 수 있다.
        const member = this.host.members().find(m => m.id === id);
        if (!member || !idleSleepDue(member, hours, now)) continue;
        try {
          if (!this.host.resumable(member)) { this.refused.set(id, now); continue; }
          await this.host.sleep(member);
          this.host.slept(member, hours);
          slept.push(id);
        } catch { this.refused.set(id, now); }
      }
    } finally { this.running = false; }
    return slept;
  }
}
