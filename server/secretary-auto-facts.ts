// 비서 AI 자동 전환의 판정. 어느 창이 찼는지, 남은 양이 넉넉한지, 어디로 갈지만 정한다. 읽고 움직이는 일은 secretary-auto-switch.ts 가 한다.
import type { CliProvider, SecretaryAiSwitch, SecretaryAutoSwitch, UsageLimitWindow } from "../shared/types.ts";
import { geminiBucketFamily, geminiModelFamily, type AgyUsage } from "./gemini-quota.ts";
import { SWITCH_ORDER } from "./secretary-auto-setting.ts";
import type { AiReadiness } from "./secretary-setup.ts";
import { limitMinutes } from "./usage.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** 빌릴 AI 가 이만큼 남아야 옮긴다. 빌리는 중에 이 아래면 대표 말만 받는다(%). */
export const ENOUGH = 20;
/** 이 아래면 다 쓴 것으로 본다(%). */
export const SPENT = 10;
/** 한도가 이 안에 풀리면 옮기지 않고 기다린다. */
export const SOON_MS = 20 * MINUTE;
/** 넉넉하다는 값은 이만큼까지만 믿는다. 모자라다는 값은 그 창이 풀릴 때까지 맞다. */
const TRUST_MS = 12 * HOUR;

export type LimitWindow = SecretaryAiSwitch["window"];
export interface Quota {
  /** 가장 적게 남은 창의 남은 양(%). 모르면 null. */
  left: number | null;
  /** 주간 창에 남은 양과 풀리는 때. 모르면 null. */
  weekly: { left: number; resetsAt: string | null } | null;
  /** 다 찬 창이 있으면 그 가운데 가장 늦게 풀리는 것. */
  full: { window: LimitWindow; resetsAt: string | null } | null;
  /** 마지막으로 본 때(ms). 본 적이 없으면 null. */
  seenAt: number | null;
  /** 모자란 창이 모두 풀리는 때(ms). 모자라지 않거나 때를 모르면 null. */
  opensAt: number | null;
}

const kindOf = (w: UsageLimitWindow): LimitWindow => {
  const minutes = limitMinutes(w);
  return minutes === null ? "other" : minutes <= 6 * 60 ? "five_hour" : minutes >= 6 * 24 * 60 ? "weekly" : "other";
};
/** 이 모델을 쓸 때 걸리는 창만 고른다. Antigravity 의 한도는 모델 갈래마다 따로이고, Claude 는 모델 하나에만 걸리는 창이 따로 있다. */
function relevant(limits: readonly UsageLimitWindow[], cli: CliProvider, model: string | null): UsageLimitWindow[] {
  const mine = limits.filter(w => w.provider === cli);
  if (cli === "claude") return mine.filter(w => { const only = /^(?:five_hour|seven_day)_(.+)$/.exec(w.window)?.[1]; return !only || !!model?.toLowerCase().includes(only.toLowerCase()); });
  if (cli !== "gemini") return mine;
  const family = geminiModelFamily(model) ?? "gemini", own = mine.filter(w => geminiBucketFamily(w.window) === family);
  return own.length || family !== "argon" ? own : mine.filter(w => geminiBucketFamily(w.window) === "gemini");
}

export function quotaOf(limits: readonly UsageLimitWindow[], cli: CliProvider, model: string | null, now: number): Quota {
  const mine = relevant(limits, cli, model), seen = mine.map(w => Date.parse(w.observedAt)).filter(Number.isFinite);
  // 풀리는 때가 지난 창은 비었다. 때를 모르는 창은 방금 본 값만 쓴다.
  const live = mine.filter(w => w.resetsAt !== null && Number.isFinite(Date.parse(w.resetsAt)) ? Date.parse(w.resetsAt) > now : now - Date.parse(w.observedAt) <= HOUR);
  const left = (w: UsageLimitWindow) => Math.max(0, 100 - w.usedPct), least = live.length ? Math.min(...live.map(left)) : null;
  const fresh = seen.length > 0 && now - Math.max(...seen) <= TRUST_MS;
  const week = live.filter(w => kindOf(w) === "weekly").sort((a, b) => left(a) - left(b))[0];
  const full = live.filter(w => left(w) <= 0).sort((a, b) => (Date.parse(b.resetsAt ?? "") || 0) - (Date.parse(a.resetsAt ?? "") || 0))[0];
  const short = live.filter(w => left(w) < ENOUGH).map(w => Date.parse(w.resetsAt ?? ""));
  return {
    left: least !== null && least < ENOUGH ? least : fresh ? least ?? 100 : null,
    weekly: week ? { left: left(week), resetsAt: week.resetsAt } : null,
    full: full ? { window: kindOf(full), resetsAt: full.resetsAt } : null,
    seenAt: seen.length ? Math.max(...seen) : null,
    opensAt: short.length && short.every(Number.isFinite) ? Math.max(...short) : null,
  };
}

/** `/usage` 의 답을 한도 창의 모양으로. */
export const agyWindows = (usage: AgyUsage): UsageLimitWindow[] => usage.groups.flatMap(g => g.buckets).flatMap(b => b.remainingFraction === null ? [] : [{
  provider: "gemini" as const, window: b.id, windowMinutes: null, usedPct: Math.round((1 - b.remainingFraction) * 1e6) / 1e4, resetsAt: b.resetAt, observedAt: usage.at }]);

/** 지금 걸린 한도가 어느 창인가. 5시간이 찼어도 주간이 거의 없으면 주간이다: 5시간 뒤에 돌아가도 금방 또 막힌다. */
export function limitWindow(limit: { raw: string; resetsAt: string | null }, own: Quota, now: number): { window: LimitWindow; resetsAt: string | null } {
  const { resetsAt } = limit, away = resetsAt ? Date.parse(resetsAt) - now : null;
  if (own.weekly && own.weekly.left < SPENT) return { window: "weekly", resetsAt: own.weekly.resetsAt ?? resetsAt };
  if (/week/i.test(limit.raw)) return { window: "weekly", resetsAt };
  if (own.full && own.full.window !== "other") return { window: own.full.window, resetsAt: resetsAt ?? own.full.resetsAt };
  if (/\b5[\s-]?h(?:ou)?rs?\b|five[\s-]hour|session limit/i.test(limit.raw)) return { window: "five_hour", resetsAt };
  if (away === null || away > 8 * 24 * HOUR) return { window: "other", resetsAt };
  return { window: away <= 5 * HOUR + SOON_MS ? "five_hour" : "weekly", resetsAt };
}
/** 며칠 가는 한도인가. 그러면 소식도 빌린 AI 가 전한다. 때를 모르면 짧은 것으로 본다. */
export const lasting = (window: LimitWindow, resetsAt: string | null, now: number): boolean => window === "weekly" || window === "other" && !!resetsAt && Date.parse(resetsAt) - now > 6 * HOUR;

export interface AiFact { cli: CliProvider; ready: AiReadiness; left: number | null; /** 모자란 양이 다시 차는 때(ms). */ opensAt?: number | null }
export type Verdict = { go: CliProvider } | { ask: CliProvider[] } | { wait: NonNullable<SecretaryAiSwitch["why"]>; to?: CliProvider };

/** 한도에 걸린 비서가 어디로 갈지(명세 5절 가). owner: 대표의 말이 기다린다. others: 원래 AI 를 뺀 나머지. passed: 적힌 때가 이미 지나 곧 한 번 이어 본다. */
export function decide(facts: { auto: SecretaryAutoSwitch; others: readonly AiFact[]; window: LimitWindow; resetsAt: string | null; owner: boolean; now: number; passed?: boolean }): Verdict {
  const { auto, window, resetsAt, owner, now } = facts;
  const others = SWITCH_ORDER.flatMap(cli => facts.others.filter(f => f.cli === cli));
  if (auto.on === false) return { wait: "off" };
  const allowed = auto.on ? others.filter(f => auto.ais.includes(f.cli)) : [];
  const usable = allowed.filter(f => f.ready === "ready" || f.ready === "unknown");
  const open = others.filter(f => f.ready === "ready" && !allowed.includes(f)), offer = open.filter(f => f.left === null || f.left >= ENOUGH).map(f => f.cli);
  if (!allowed.length && !open.length) return { wait: "no_other" };
  if (facts.passed || resetsAt && Date.parse(resetsAt) - now <= SOON_MS) return { wait: "soon" };
  const known = usable.find(f => f.left !== null && f.left >= ENOUGH), unsure = usable.find(f => f.left === null);
  const go = known ?? (owner ? unsure : undefined);
  if (go) return owner || lasting(window, resetsAt, now) ? { go: go.cli } : { wait: "five_hour" };
  if (unsure) return { wait: "five_hour" };
  if (offer.length) return { ask: offer };
  if (!usable.length && allowed.length) return { wait: "unavailable", to: allowed[0]!.cli };
  return { wait: "all_limited" };
}
