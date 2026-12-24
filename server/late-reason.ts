import type { ServerTextCode } from "../shared/server-text.ts";
import type { PumpVerdictCode, StoredPumpVerdict } from "./pump-verdict.ts";

/**
 * 0.4.0(S12, A-7): 대표의 일이 30분 넘게 못 들어간 까닭과 대표가 할 일. 전달 펌프가 남긴 판정(pump-verdict.ts)에서 고른다.
 * 비서 모드를 켠 프로젝트의 지연 알림만 쓴다. 알 수 없는 판정이면 null 이고, 알림은 예전 문장 그대로 나간다.
 */
export interface LateReason { why: ServerTextCode; todo: ServerTextCode }

const reason = (why: ServerTextCode, todo: ServerTextCode): LateReason => ({ why, todo });
const RECEIPT = reason("late.receipt", "late.receipt_do");
const SESSION = reason("late.session", "late.session_do");
const CONFIG = reason("late.config", "late.config_do");

const REASONS: Partial<Record<PumpVerdictCode, LateReason>> = {
  input_hold: reason("late.input_hold", "late.input_hold_do"),
  receipt_check: RECEIPT,
  sending: RECEIPT,
  compacting: reason("late.compacting", "late.compacting_do"),
  waking: SESSION,
  session_busy: SESSION,
  reopen_failed: SESSION,
  session_gone: SESSION,
  runner_off: reason("late.runner_off", "late.runner_off_do"),
  manual_control: reason("late.manual", "late.manual_do"),
  config_failed: CONFIG,
  parallel_failed: CONFIG,
};
/** 잠깐이면 정상인 판정: 정체 점검이 기한을 넘겼다고 적은 것만 까닭으로 말한다. */
const NEEDS_OVERDUE: ReadonlySet<string> = new Set<PumpVerdictCode>(["compacting", "waking", "session_busy"]);
const SILENT = reason("late.silent", "late.silent_do");

/** silent: 도는 실행이 30분 넘게 진전이 없다(Orchestrator.silentRun). 그때는 판정이 '일하는 중'이어도 까닭이 된다. */
export function lateReason(verdict: Pick<StoredPumpVerdict, "code" | "overdueAt"> | null, silent: boolean): LateReason | null {
  if (silent) return SILENT;
  if (!verdict || NEEDS_OVERDUE.has(verdict.code) && !verdict.overdueAt) return null;
  return Object.hasOwn(REASONS, verdict.code) ? REASONS[verdict.code as PumpVerdictCode] ?? null : null;
}
