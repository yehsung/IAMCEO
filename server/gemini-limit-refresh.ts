// 0.5.1: 상태 화면이 보이는 Gemini 한도를 새로 읽는다. Gemini 는 팀의 세션이 답할 때만 한도를 알려 줘서, IAMCEO 밖에서 쓴 양은 다음 답까지 보이지 않는다.
// 한도를 읽는 요청(GET /api/host, /api/usage)이 왔을 때 기록이 5분 넘게 묵었으면 `agy -p /usage` 를 한 번 읽어 usage_limits 에 적는다(턴을 열지 않아 한도를 쓰지 않는다).
// 요청은 기다리지 않는다: 그 응답은 옛 값이고, 상태 화면은 앞에 떠 있는 동안 10초마다 다시 읽어 새 값을 받는다. 스스로 되풀이해 읽지 않는다.
import type { Database } from "bun:sqlite";
import type { GeminiQuotaReader } from "./gemini-quota.ts";
import { agyWindows } from "./secretary-auto-facts.ts";
import { UsageLedger } from "./usage.ts";

/** 이만큼 묵은 기록은 새로 읽는다. 읽지 못했을 때 다시 해 보는 간격이기도 하다. */
export const GEMINI_LIMITS_STALE_MS = 5 * 60_000;

export class GeminiLimitRefresh {
  private triedAt = -Infinity;
  private readonly ledger: UsageLedger;
  constructor(private readonly db: Database, private readonly quota: () => Pick<GeminiQuotaReader, "read"> | null, private readonly now: () => number = Date.now) { this.ledger = new UsageLedger(db); }

  /** 묵었으면 읽기 시작한다. 읽기의 끝(적은 줄 수)은 시험만 기다린다. 읽을 까닭이 없으면 null. 던지지 않는다. */
  request(): Promise<number> | null {
    const quota = this.quota(), now = this.now();
    try {
      if (!quota || now - this.triedAt < GEMINI_LIMITS_STALE_MS || !this.ledger.available() || !this.used() || now - this.seenAt() < GEMINI_LIMITS_STALE_MS) return null;
    } catch { return null; }
    this.triedAt = now;
    return quota.read().then(usage => usage ? this.ledger.recordLimits("gemini", agyWindows(usage).map(({ window, windowMinutes, usedPct, resetsAt }) => ({ window, windowMinutes, usedPct, resetsAt })), Date.parse(usage.at), this.now()) : 0)
      .catch(e => { console.warn("[usage] Gemini 한도를 새로 읽지 못했습니다:", (e as Error)?.message ?? e); return 0; });
  }

  /** 지금 Gemini 를 쓰는 직원이 있는가(보관한 프로젝트는 뺀다). Gemini 한도가 차서 다른 AI 를 빌린 비서도 센다: 그때가 한도를 가장 궁금해할 때다. */
  private used(): boolean {
    if (this.db.query("SELECT 1 FROM members m JOIN projects p ON p.id = m.project_id WHERE m.cli = 'gemini' AND NOT p.archived LIMIT 1").get()) return true;
    if (!this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secretary_ai_switches'").get()) return false;
    return !!this.db.query(`SELECT 1 FROM secretary_ai_switches s JOIN projects p ON p.id = s.project_id WHERE NOT p.archived AND json_valid(s.state_json)
      AND json_extract(s.state_json, '$.from') = 'gemini' AND json_extract(s.state_json, '$.state') <> 'idle' LIMIT 1`).get();
  }
  private seenAt(): number {
    const { at } = this.db.query<{ at: string | null }, []>("SELECT MAX(observed_at) AS at FROM usage_limits WHERE provider = 'gemini'").get()!;
    return at ? Date.parse(at) : -Infinity;
  }
}
