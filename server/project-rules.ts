// 0.2.7 묶음 5(D5-5): 대표 상시 규칙.
// 대표가 대화로 "앞으로 늘 이렇게"라고 정한 일하는 방식을 총괄(본사는 본사 AI)이 `rule` 도구로 프로젝트에 남긴다.
// - 더하기·빼기는 그렇게 정한 대표 원문(user_quote)이 서버 대조(findQuoteSource)로 맞을 때만 된다. 버튼 글·아주 짧은 글은 근거가 못 된다.
// - 남은 규칙은 그 프로젝트에서 새로 여는 모든 세션의 지침 끝(roles.ts ownerRulesSection)에 실린다.
// - 이미 떠 있는 세션은 시스템 프롬프트를 다시 읽지 않는다. 그래서 바뀌면 잠들지 않은 세션마다 '알릴 것'을 적어 두고(project_rule_notices),
//   그 세션에 다음 봉투를 실제로 보낼 때 바뀐 것과 지금 규칙 전체를 깨우지 않는 시스템 글 한 건으로 만들어 같은 봉투에 싣는다(takeRuleNotice).
//   압축 뒤(서버가 시킨 압축, Claude 가 쉬는 동안 스스로 한 압축)에도 같은 길로 지금 목록을 다시 싣는다(요약에서 흐려지지 않게).
//   묶음 5 검토: 처음에는 대기열에 깨우지 않는 글로 바로 넣었는데, 다음 깨우는 지시가 올 때까지 쉬는 팀장마다 대기열 수가 1로 남아
//   앱에 '대기열 1'이 뜨고 AI CLI 전환이 막히며, 서버가 총괄에게 '잠재울 수 있는 직원이 없다'고 알렸다.
//   직접 붙인 세션(iamceo join)은 서버가 봉투를 보내지 않고 wait 로 받아 가므로 예전처럼 대기열에 바로 넣는다.
// - 0.2.13: 대표는 앱(프로젝트 설정의 '상시 규칙')에서 목록을 보고 하나씩 뺄 수 있다(GET·DELETE /api/projects/:id/rules).
//   앱의 요청 자체가 대표의 뜻이라 원문을 대조하지 않는다. 뺀 행에는 removed_by='대표(<어느 앱>)'·remove_quote=NULL 을 남기고
//   총괄(본사는 본사 AI) 활동에 한 줄 적으며, 세션 알림은 `rule` 도구로 뺄 때와 같은 길(적어 두고 다음 봉투에 싣기)을 탄다.
//   더하기는 지금처럼 대화로만 한다.
// - 0.3.0 결정 기록(.pumasi/secretary/SPEC-0.3.0.md S9): 비서 모드에서는 비서가 같은 표에 '대표 결정 기록'을 남긴다. 행마다 종류(rule 늘 지킬 규칙·
//   decision 이번에 정한 결정)·까닭·대신한 앞 기록·남긴 세션 id 를 더 적는다(db.ts PROJECT_RULE_DECISION_COLUMNS). supersedes 로 앞 기록을 대신하면
//   한 거래에서 앞 기록을 빼고(removed_at) superseded_by 에 새 기록을 적는다. 근거는 user_quote 대신 대표 글 번호(source_message_id)로도 받는다.
//   비서·PM 지침에서는 지침 맨 앞의 '## 대표 결정 기록' 절로 싣는다(roles.ts ownerDecisionsSection). 이 칸들은 비서가 남긴 행에만 들어가서,
//   모드를 켜지 않은 프로젝트의 행·지침·알림·내보내기는 예전과 같다.
// 표는 db.ts PROJECT_RULES_TABLES(판 번호를 올리지 않는 보조 표)다.
import type { Database } from "bun:sqlite";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { langsParam, textRef } from "../shared/server-text.ts";
import type { Delivery, Member, OwnerRule, OwnerRuleWriteReq, OwnerRuleWriteResult, ProjectRuleRemoveResult, ProjectRulesList } from "../shared/types.ts";
import { ensureProjectRules, newId, nowIso, PROJECT_RULE_DECISION_COLUMNS, PROJECT_RULE_RECORD_COLUMNS } from "./db.ts";
import { formatSystem, normalizeQuote, normalizeSpace, quotedInline, quoteMatches, quoteNeedsContext, type QuoteSource } from "./delivery-text.ts";
import { josa, OWNER_DECISIONS_HEADING, ownerDecisionsLines, ownerRulesLines, type OwnerRuleLine } from "./roles.ts";
import { requireFreshWords } from "./owner-fresh.ts";
import { talksAsSecretary } from "./hq-secretary.ts";
import { ownerAddressNotice } from "./owner-address.ts";
import { mayRemember, memoriesFor, memoriesHash, memoryEndedSince, memoryOn, rememberLater } from "./owner-memory-read.ts";
import { isMemoryNotice, LIST_NOTICE_HEAD, memoryNotice, PAST_NOTICE } from "./owner-memory-text.ts";
import { ownerWrote } from "./review-notes.ts";
import { ownerMessageSource } from "./schedule-consent.ts";
import { ApiError, type Store } from "./store.ts";
import { commitRuleNotice, isPm, PM_TELL_OWNER, pmDirectNotice, secretaryModeWorkerNotice } from "./secretary.ts";
import { secretaryBook } from "./secretary-book.ts";
import { staysLead } from "./secretary-carry.ts";
import { asksToCommit } from "./project-flow.ts";
import { confirmQuote } from "./secretary-asked.ts";

/** 프로젝트마다 살아 있는 규칙 수의 한도. 지침이 끝없이 길어지지 않게 한다. */
export const MAX_PROJECT_RULES = 30;
/** 규칙 한 줄의 길이 한도(도구 스키마와 같다). */
export const RULE_TEXT_MAX = 300;
/** 지침과 알림에 싣는 대표 원문의 길이 한도. 넘으면 잘라 '…'을 붙인다(원문 전체는 출처 id 로 찾는다). */
const RULE_QUOTE_MAX = 500;
/** 0.3.0: 결정 기록의 까닭 한 줄 길이 한도(도구 스키마와 같다). */
export const RULE_REASON_MAX = 300;
/** 0.3.0: 결정 기록의 종류. */
export type RuleEntryKind = "rule" | "decision";
/**
 * 0.3.1(T13): 묶인 요청이 끝나(done·dropped) 서버가 내린 한 번짜리 결정의 removed_by. 지난 결정 목록(R3 ?history=1)의 endedAs 'request_closed' 가
 * 이 값으로 가른다(superseded_by 가 없고 removed_by 가 이것).
 */
export const REQUEST_CLOSED_BY = "요청 끝남";

/** 검토 뒤(flows-4): 대신하는 결정이 물려받을 요청 묶음(앞 기록이 요청에 묶인 한 번짜리 결정일 때만). */
function inheritedRequest(replaced: Pick<ProjectRule, "kind" | "requestId"> | null): string | null {
  return replaced?.kind === "decision" && replaced.requestId ? replaced.requestId : null;
}
/** 0.3.1(R3): GET …/rules?history=1 이 싣는 지난 기록 수의 한도(최근에 끝난 것부터). 넘는 것은 내보내기에 남는다. */
export const PAST_RULES_MAX = 200;

export interface ProjectRule extends OwnerRuleLine {
  projectId: string;
  /** 대조로 찾은 대표 글(메시지·결재·할 일·프로젝트 목표)의 id. */
  sourceId: string | null;
  sourceAt: string | null;
  /** 남긴 세션의 화면 이름. */
  addedBy: string;
  createdAt: string;
  // 0.3.0 결정 기록(S9). 비서가 남긴 행에만 값이 있다. 예전 행·모드를 켜지 않은 프로젝트의 행은 모두 null 이다.
  kind: RuleEntryKind | null;
  reason: string | null;
  supersedes: string | null;
  supersededBy: string | null;
  /** 남긴 세션의 id. */
  addedById: string | null;
  // 0.3.1(T13·R3). 열은 db.ts PROJECT_RULE_RECORD_COLUMNS. 예전 행·열이 없는 DB 는 null·false 다.
  /** 이 결정이 묶인 요청(`rq_…`). */
  requestId: string | null;
  /** 대표가 앱에서 직접 쓴 기록(added_via 'owner_app'). */
  ownerWritten: boolean;
}

type Row = Record<string, string | null>;

function toRule(r: Row): ProjectRule {
  return { id: r.id!, projectId: r.project_id!, text: r.text!, quote: r.quote!, sourceId: r.source_id ?? null, sourceAt: r.source_at ?? null, addedBy: r.added_by!, createdAt: r.created_at!,
    kind: r.entry_kind === "rule" || r.entry_kind === "decision" ? r.entry_kind : null, reason: r.reason ?? null, supersedes: r.supersedes ?? null,
    supersededBy: r.superseded_by ?? null, addedById: r.added_by_id ?? null, requestId: r.request_id ?? null, ownerWritten: r.added_via === "owner_app" };
}

/** 결정 기록 칸(비서가 남긴 add 에만 준다). 하나라도 있으면 결정 기록 열이 있어야 한다. */
export interface RuleDecisionFields {
  kind: RuleEntryKind;
  reason: string | null;
  /** 대신할 앞 기록(살아 있는 같은 프로젝트의 r_…). */
  supersedes: string | null;
  addedById: string;
  /** 0.3.1(T13): kind decision 이 묶인 요청(rq_…). 그 요청이 끝나면 '지난 결정'으로 내려간다. 0.3.1 열(request_id)이 있어야 한다. */
  requestId?: string | null;
}

/** 규칙 본문을 견주는 열쇠. 공백·대소문자만 다른 같은 규칙을 두 번 남기지 않는다. */
export function sameText(a: string, b: string): boolean {
  return normalizeSpace(a).toLowerCase() === normalizeSpace(b).toLowerCase();
}

function clipQuote(text: string): string {
  const one = normalizeSpace(text);
  return one.length > RULE_QUOTE_MAX ? `${one.slice(0, RULE_QUOTE_MAX)}…` : one;
}

export class ProjectRuleBook {
  private ready: boolean | null = null;
  private decisionColumns: boolean | null = null;
  private recordColumns: boolean | null = null;
  constructor(private readonly db: Database) {}

  /** 표를 쓸 수 있는가. openDb 가 만들지만, 이주 도중의 DB 를 바로 넘겨받은 경우에도 쓸 수 있게 없으면 만든다. */
  available(): boolean {
    if (this.ready !== true) this.ready = ensureProjectRules(this.db);
    return this.ready;
  }

  /** 0.3.0: 결정 기록 열(entry_kind 등)이 있는가. 없으면 상시 규칙은 지금처럼 돌고 결정 기록만 못 남긴다. 있음을 확인하면 다시 보지 않는다. */
  hasDecisionColumns(): boolean {
    if (this.decisionColumns === true) return true;
    if (!this.available()) return false;
    const columns = new Set(this.db.query<{ name: string }, []>("PRAGMA table_info(project_rules)").all().map(c => c.name));
    this.decisionColumns = PROJECT_RULE_DECISION_COLUMNS.every(([column]) => columns.has(column));
    return this.decisionColumns;
  }

  /** 0.3.1: 묶인 요청·대표가 앱에서 씀 열(request_id·added_via)이 있는가. 없으면 0.3.0 결정 기록은 그대로 돌고 그 두 칸만 못 쓴다. 있음을 확인하면 다시 보지 않는다. */
  hasRecordColumns(): boolean {
    if (this.recordColumns === true) return true;
    if (!this.available()) return false;
    const columns = new Set(this.db.query<{ name: string }, []>("PRAGMA table_info(project_rules)").all().map(c => c.name));
    this.recordColumns = PROJECT_RULE_RECORD_COLUMNS.every(([column]) => columns.has(column));
    return this.recordColumns;
  }

  /** 살아 있는 규칙(남긴 순서). 표를 쓸 수 없으면 빈 목록(지침에 싣지 않는다). */
  list(projectId: string): ProjectRule[] {
    if (!this.available()) return [];
    return this.db.query<Row, [string]>("SELECT * FROM project_rules WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid").all(projectId).map(toRule);
  }

  get(projectId: string, id: string): ProjectRule | null {
    if (!this.available()) return null;
    const row = this.db.query<Row, [string, string]>("SELECT * FROM project_rules WHERE id = ? AND project_id = ? AND removed_at IS NULL").get(id, projectId);
    return row ? toRule(row) : null;
  }

  /**
   * 프로젝트 내보내기용: 뺀 규칙까지 모든 행(남긴 순서). 0.3.0 결정 기록 칸(entry_kind·reason·supersedes·superseded_by·added_by_id)과
   * 0.3.1 칸(request_id·added_via)은 값이 있는 행에만 싣는다(비서·대표가 앱에서 남긴 행. 모드를 켜지 않은 프로젝트의 rules.json 은 예전과 같다).
   */
  exportRows(projectId: string): Record<string, string | null>[] {
    if (!this.available()) return [];
    const optional = [...(this.hasDecisionColumns() ? PROJECT_RULE_DECISION_COLUMNS : []), ...(this.hasRecordColumns() ? PROJECT_RULE_RECORD_COLUMNS : [])].map(([column]) => column);
    const extra = optional.length ? `, ${optional.join(", ")}` : "";
    return this.db.query<Row, [string]>(`SELECT id, text, quote, source_id, source_at, added_by, created_at, removed_at, removed_by, remove_quote${extra} FROM project_rules WHERE project_id = ? ORDER BY created_at, rowid`).all(projectId)
      .map((row) => Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== null || !optional.includes(key))));
  }

  /**
   * 규칙을 남긴다(부르는 쪽의 트랜잭션 안에서). decision 은 0.3.0 비서의 결정 기록 칸이다: 있으면 종류·까닭·남긴 세션 id 를 함께 적고,
   * supersedes 가 있으면 그 앞 기록을 빼고(removed_at·removed_by·remove_quote = 이번 대표 원문) superseded_by 에 새 기록을 적는다.
   * 대신하는 기록은 살아 있는 수를 늘리지 않으니 한도에 걸리지 않는다. decision 이 없으면 예전과 같은 행을 쓴다.
   */
  add(input: { projectId: string; text: string; quote: string; source: QuoteSource; addedBy: string; decision?: RuleDecisionFields }): ProjectRule {
    this.requireStorage();
    const decision = input.decision;
    if (decision && !this.hasDecisionColumns()) throw new ApiError(503, "대표 결정 기록 열을 쓸 수 없어 기록을 남기지 못했습니다. 잠시 뒤 다시 시도하세요", "storage_io");
    if (decision?.requestId && !this.hasRecordColumns()) throw new ApiError(503, "결정 기록의 요청 열을 쓸 수 없어 기록을 남기지 못했습니다. 잠시 뒤 다시 시도하세요", "storage_io");
    const live = this.list(input.projectId);
    const text = normalizeSpace(input.text);
    const replaceId = decision?.supersedes?.trim().replace(/^#/, "") || null;
    const replaced = replaceId ? live.find((rule) => rule.id === replaceId) ?? null : null;
    if (replaceId && !replaced) throw new ApiError(404, `대신할 기록을 찾을 수 없습니다: ${replaceId}. rule(list)로 살아 있는 기록의 id 를 보세요`, "rule_not_found");
    const same = live.find((rule) => rule !== replaced && sameText(rule.text, text));
    if (same) throw new ApiError(409, `같은 상시 규칙이 이미 있습니다 #${same.id}: ${same.text}`, "rule_duplicate");
    if (live.length - (replaced ? 1 : 0) >= MAX_PROJECT_RULES) throw new ApiError(409, `상시 규칙은 프로젝트마다 ${MAX_PROJECT_RULES}개까지입니다. rule(list)로 보고 낡은 규칙을 먼저 빼세요`, "rule_limit");
    // 검토 뒤(flows-4): 요청에 묶인 한 번짜리 결정을 대신하는 결정은 그 묶음을 물려받는다(따로 주지 않았을 때). 안 그러면 요청이 끝나도 지침에 남는다.
    const requestId = decision?.requestId ?? (decision?.kind === "decision" ? inheritedRequest(replaced) : null);
    const rule: ProjectRule = { id: newId("r_"), projectId: input.projectId, text, quote: clipQuote(input.quote), sourceId: input.source.id, sourceAt: input.source.at ?? null, addedBy: input.addedBy, createdAt: nowIso(),
      kind: decision?.kind ?? null, reason: decision?.reason?.trim() ? normalizeSpace(decision.reason) : null, supersedes: replaced?.id ?? null, supersededBy: null, addedById: decision?.addedById ?? null,
      requestId, ownerWritten: false };
    if (!decision) {
      this.db.query("INSERT INTO project_rules (id, project_id, text, quote, source_id, source_at, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(rule.id, rule.projectId, rule.text, rule.quote, rule.sourceId, rule.sourceAt, rule.addedBy, rule.createdAt);
      return rule;
    }
    this.db.query("INSERT INTO project_rules (id, project_id, text, quote, source_id, source_at, added_by, created_at, entry_kind, reason, supersedes, added_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(rule.id, rule.projectId, rule.text, rule.quote, rule.sourceId, rule.sourceAt, rule.addedBy, rule.createdAt, rule.kind, rule.reason, rule.supersedes, rule.addedById);
    // 0.3.1(T13): 요청에 묶인 결정(열이 있을 때만, 묶인 것만 쓴다: 다른 행은 예전 SQL 그대로).
    if (rule.requestId) this.db.query("UPDATE project_rules SET request_id = ? WHERE id = ?").run(rule.requestId, rule.id);
    if (replaced) {
      this.db.query("UPDATE project_rules SET removed_at = ?, removed_by = ?, remove_quote = ?, superseded_by = ? WHERE id = ?")
        .run(rule.createdAt, input.addedBy, rule.quote, rule.id, replaced.id);
    }
    this.retireIfRequestClosed(rule);
    return rule;
  }

  /**
   * 검토 뒤(flows-4): 물려받은(또는 준) 요청이 이미 끝났으면(done·dropped) 새 결정도 바로 '지난 결정'으로 내린다(retireForRequest 와 같은 표시).
   * 요청 표가 없거나 그 요청을 찾지 못하면 그대로 둔다.
   */
  private retireIfRequestClosed(rule: ProjectRule): void {
    if (!rule.requestId || rule.kind !== "decision" || !this.hasRecordColumns()) return;
    let stage: string | null = null;
    try { stage = this.db.query<{ stage: string }, [string, string]>("SELECT stage FROM owner_requests WHERE id = ? AND project_id = ?").get(rule.requestId, rule.projectId)?.stage ?? null; }
    catch { return; }
    if (stage !== "done" && stage !== "dropped") return;
    this.db.query("UPDATE project_rules SET removed_at = ?, removed_by = ?, remove_quote = NULL WHERE id = ? AND removed_at IS NULL").run(rule.createdAt, REQUEST_CLOSED_BY, rule.id);
  }

  /**
   * 0.3.1(R3, plan-decision-record 1-1·1-2): 대표가 앱에서 결정 기록을 남긴다(부르는 쪽의 거래 안에서). 요청 자체가 대표의 뜻이라 원문을 대조하지 않는다:
   * quote = 본문(0.3.0 서버로 되돌려도 '대표 원문 "본문"'으로 맞게 실린다), 근거 글 없음, added_by = 대표(어느 앱), added_by_id 없음, added_via 'owner_app'.
   * supersedes 가 있으면 그 기록을 대신한다(고치기 = 대신하기): 앞 행은 removed_at = 새 행의 때, removed_by = 같은 대표, remove_quote NULL(앱 동작),
   * superseded_by = 새 id. 종류를 주지 않으면 대신하는 기록의 종류(새 기록이면 rule). 바뀐 것이 없는 대신하기(본문·종류·까닭이 같음)는 409 rule_unchanged.
   * 결정 기록 열·0.3.1 열이 없으면 503 storage_io(앱 쓰기만 못 한다).
   */
  addByOwner(input: { projectId: string; text: string; kind?: RuleEntryKind; reason?: string | null; supersedes?: string | null; by: string }): { rule: ProjectRule; replaced: ProjectRule | null } {
    this.requireStorage();
    if (!this.hasDecisionColumns() || !this.hasRecordColumns()) throw new ApiError(503, "결정 기록 열을 쓸 수 없어 기록을 남기지 못했습니다. 잠시 뒤 다시 시도하세요", "storage_io");
    const live = this.list(input.projectId);
    const text = normalizeSpace(input.text);
    const replaceId = input.supersedes?.trim().replace(/^#/, "") || null;
    const replaced = replaceId ? live.find((rule) => rule.id === replaceId) ?? null : null;
    if (replaceId && !replaced) throw new ApiError(404, `대신할 기록을 찾을 수 없습니다: ${replaceId}. 다른 곳에서 먼저 바뀌었을 수 있습니다`, "rule_not_found");
    const kind: RuleEntryKind = input.kind ?? replaced?.kind ?? "rule";
    const reason = input.reason?.trim() ? normalizeSpace(input.reason) : null;
    if (replaced && sameText(replaced.text, text) && kind === (replaced.kind ?? "rule") && (reason ?? "") === (replaced.reason ?? "")) throw new ApiError(409, "앞 기록과 바뀐 것이 없습니다", "rule_unchanged");
    const same = live.find((rule) => rule !== replaced && sameText(rule.text, text));
    if (same) throw new ApiError(409, `같은 기록이 이미 있습니다 #${same.id}: ${same.text}`, "rule_duplicate");
    if (live.length - (replaced ? 1 : 0) >= MAX_PROJECT_RULES) throw new ApiError(409, `결정 기록은 프로젝트마다 ${MAX_PROJECT_RULES}개까지입니다. 고치기로 대신하거나 하나를 빼세요`, "rule_limit");
    // 검토 뒤(flows-4): 앱에서 요청에 묶인 한 번짜리 결정을 고치면(대신하기, 종류 decision 그대로) 그 묶음을 물려받는다. 안 그러면 묶임이 풀려 요청이 끝나도
    // PM·팀장 지침의 결정 기록에 남는다(T13). 상시 규칙으로 바꾸면 묶지 않는다(대표가 앞으로도 지킬 것으로 정했다).
    const requestId = kind === "decision" ? inheritedRequest(replaced) : null;
    const rule: ProjectRule = { id: newId("r_"), projectId: input.projectId, text, quote: clipQuote(text), sourceId: null, sourceAt: null, addedBy: input.by, createdAt: nowIso(),
      kind, reason, supersedes: replaced?.id ?? null, supersededBy: null, addedById: null, requestId, ownerWritten: true };
    this.db.query("INSERT INTO project_rules (id, project_id, text, quote, source_id, source_at, added_by, created_at, entry_kind, reason, supersedes, added_by_id, added_via) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, NULL, 'owner_app')")
      .run(rule.id, rule.projectId, rule.text, rule.quote, rule.addedBy, rule.createdAt, rule.kind, rule.reason, rule.supersedes);
    if (rule.requestId) this.db.query("UPDATE project_rules SET request_id = ? WHERE id = ?").run(rule.requestId, rule.id);
    if (replaced) {
      this.db.query("UPDATE project_rules SET removed_at = ?, removed_by = ?, remove_quote = NULL, superseded_by = ? WHERE id = ?").run(rule.createdAt, input.by, rule.id, replaced.id);
    }
    this.retireIfRequestClosed(rule);
    return { rule, replaced: replaced ? { ...replaced, supersededBy: rule.id } : null };
  }

  /** 0.3.1(R3): 지난 기록(대신됨·뺌·요청 끝남) 수. */
  pastCount(projectId: string): number {
    if (!this.available()) return 0;
    return this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM project_rules WHERE project_id = ? AND removed_at IS NOT NULL").get(projectId)?.n ?? 0;
  }

  /** 0.3.1(R3): 지난 기록, 최근에 끝난 것부터 limit 개. 끝난 때·끝낸 이·원문 유무를 함께 준다(앱의 지난 기록 줄). */
  past(projectId: string, limit = PAST_RULES_MAX): { rule: ProjectRule; removedAt: string; removedBy: string | null; removeQuote: string | null }[] {
    if (!this.available()) return [];
    return this.db.query<Row, [string, number]>("SELECT * FROM project_rules WHERE project_id = ? AND removed_at IS NOT NULL ORDER BY removed_at DESC, rowid DESC LIMIT ?").all(projectId, limit)
      .map((row) => ({ rule: toRule(row), removedAt: row.removed_at!, removedBy: row.removed_by ?? null, removeQuote: row.remove_quote ?? null }));
  }

  /** 0.4.0: 지난 기록 하나. */
  pastOne(projectId: string, id: string): ReturnType<ProjectRuleBook["past"]>[number] | null {
    const row = this.available() ? this.db.query<Row, [string, string]>("SELECT * FROM project_rules WHERE id = ? AND project_id = ? AND removed_at IS NOT NULL").get(id, projectId) : null;
    return row && { rule: toRule(row), removedAt: row.removed_at!, removedBy: row.removed_by ?? null, removeQuote: row.remove_quote ?? null };
  }

  /**
   * 0.3.1(T13): 이 요청에 묶인 살아 있는 한 번짜리 결정을 '지난 결정'으로 내린다(removed_by = REQUEST_CLOSED_BY, 원문 없음). 내린 기록을 돌려준다.
   * 열(request_id)이 없으면 아무것도 하지 않는다.
   */
  retireForRequest(projectId: string, requestId: string): ProjectRule[] {
    if (!this.available() || !this.hasRecordColumns()) return [];
    const rows = this.db.query<Row, [string, string]>("SELECT * FROM project_rules WHERE project_id = ? AND request_id = ? AND removed_at IS NULL AND entry_kind = 'decision' ORDER BY created_at, rowid").all(projectId, requestId).map(toRule);
    const at = nowIso();
    for (const rule of rows) this.db.query("UPDATE project_rules SET removed_at = ?, removed_by = ?, remove_quote = NULL WHERE id = ? AND removed_at IS NULL").run(at, REQUEST_CLOSED_BY, rule.id);
    return rows;
  }

  /**
   * 0.3.1(문제 5): 끝난 요청을 다시 열었다(끝난 지 몇 분 안의 덧붙임). 그 요청이 끝날 때(since 뒤) '요청 끝남'으로 내려간 한 번짜리 결정을 되살린다.
   * 대표가 따로 뺀 기록·대신한 기록은 그대로 둔다. 되살린 기록을 돌려준다. 열이 없으면 아무것도 하지 않는다.
   */
  restoreForRequest(projectId: string, requestId: string, since: string): ProjectRule[] {
    if (!this.available() || !this.hasRecordColumns()) return [];
    const rows = this.db.query<Row, [string, string, string, string]>("SELECT * FROM project_rules WHERE project_id = ? AND request_id = ? AND removed_by = ? AND removed_at >= ? AND superseded_by IS NULL AND entry_kind = 'decision' ORDER BY created_at, rowid")
      .all(projectId, requestId, REQUEST_CLOSED_BY, since);
    for (const row of rows) this.db.query("UPDATE project_rules SET removed_at = NULL, removed_by = NULL, remove_quote = NULL WHERE id = ?").run(row.id);
    return rows.map(row => toRule({ ...row, removed_at: null, removed_by: null, remove_quote: null }));
  }

  /** quote 가 null 이면 대표가 앱에서 뺀 것이다(대조할 원문이 없다). */
  remove(input: { projectId: string; id: string; quote: string | null; removedBy: string }): ProjectRule {
    this.requireStorage();
    const rule = this.get(input.projectId, input.id);
    if (!rule) throw new ApiError(404, `이 프로젝트의 상시 규칙을 찾을 수 없습니다: ${input.id}. rule(list)로 id 를 보세요`, "rule_not_found");
    this.db.query("UPDATE project_rules SET removed_at = ?, removed_by = ?, remove_quote = ? WHERE id = ?")
      .run(nowIso(), input.removedBy, input.quote === null ? null : clipQuote(input.quote), rule.id);
    return rule;
  }

  private requireStorage(): void {
    if (!this.available()) throw new ApiError(503, "대표 상시 규칙 표를 쓸 수 없어 규칙을 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요", "storage_io");
  }
}

const books = new WeakMap<Database, ProjectRuleBook>();

/** 이 저장소의 규칙 책(같은 DB 면 같은 것). */
export function projectRules(store: Pick<Store, "db">): ProjectRuleBook {
  let book = books.get(store.db);
  if (!book) { book = new ProjectRuleBook(store.db); books.set(store.db, book); }
  return book;
}

/** `rule` 도구가 쓰는 오케스트레이터의 몫. */
export interface RuleToolHost {
  readonly store: Store;
  findQuoteSource(projectId: string, rawQuote: string): QuoteSource | null;
}

/**
 * 0.3.0: sourceMessageId 는 user_quote 대신 근거로 줄 수 있는 대표 글 번호(#msg_…)다(비서의 rule). decision 칸(kind·reason·supersedes)은
 * 비서가 남길 때만 쓴다(changeProjectRule 이 남긴 세션이 비서일 때 결정 기록으로 적는다).
 */
export type RuleChange =
  | { action: "add"; text: string; userQuote?: string; sourceMessageId?: string; kind?: RuleEntryKind; reason?: string | null; supersedes?: string | null; requestId?: string | null }
  | { action: "remove"; id: string; userQuote?: string; sourceMessageId?: string };

/** 0.4.0: 예약한 말은 그 시각의 할 일이지, 비서의 제안에 한 짧은 답은 물은 일의 허락이지 늘 지킬 결정이 아니다. 아침 브리핑에 한 맞장구는 무엇을 정한 말인지 모른다. */
function refuseScheduled(source: QuoteSource): void {
  if (source.suggestion || source.briefingNod) throw new ApiError(409, `${ERROR_CODES.opener_reply_not_decision.ko}. 대표가 다른 글에서 그렇게 정했으면 그 글을 실으세요. 이 글로 정한 것 같으면 단추(choices)로 한 번 묻고, 그렇다고 한 답의 글 번호로 다시 부르세요`, "opener_reply_not_decision");
  if (source.scheduled) throw new ApiError(409, `${ERROR_CODES.scheduled_quote_not_answer.ko}. 예약과 상관없는 문장이 있으면 그 문장만 user_quote 로 실으세요`, "scheduled_quote_not_answer");
}

/**
 * 0.3.0: 대표 글 번호로 받은 근거. 이 프로젝트에서 대표가 쓴 비지 않은 글이어야 한다. user_quote 도 주었으면 그 글 안에 있어야 하고 그것이 인용이 된다
 * (없으면 그 글 전체). 버튼 글·아주 짧은 글 거절은 인용 대조와 같다.
 */
function ownerQuoteFromMessage(host: RuleToolHost, projectId: string, rawId: string, rawQuote: string | undefined): { quote: string; source: QuoteSource } {
  const id = rawId.trim().replace(/^#/, "");
  const message = id ? host.store.getMessage(id) : null;
  if (!message || message.projectId !== projectId || !message.mine || !message.body.trim()) {
    throw new ApiError(400, `기록의 근거는 이 프로젝트에서 대표가 쓴 글이어야 합니다: ${rawId}`, "rule_source_invalid");
  }
  const quote = rawQuote?.trim() || message.body.trim();
  // user_quote 대조(findQuoteSource)와 같은 기준: 앞뒤 따옴표를 떼고, 짧은 인용은 글 전체가 같아야 하고 그 밖은 낱말 경계에 맞아야 한다
  // ('삭제는 하지 마'에서 '삭제'만 잘라 온 인용은 맞지 않는다).
  const normalized = normalizeQuote(quote);
  if (!normalized || !ownerWrote(host.store.db, message, text => quoteMatches(text, normalized))) throw new ApiError(403, "인용을 그 대표 글에서 찾지 못해 상시 규칙을 바꾸지 않았습니다. 대표가 쓴 문장을 고치거나 요약하지 말고 그대로 실으세요", "rule_quote_not_found");
  const source = ownerMessageSource(host.store.db, message, rawQuote?.trim() ? normalized : undefined);
  refuseScheduled(source);
  // 0.3.1(문제 6): 비서가 choices 로 물은 바로 뒤의 짧은 답('ㅇㅇ ㄱㄱ')이면 그 질문과 원래 지시 글을 근거 원문에 함께 싣는다(뜻이 남게). 모드 켜진 프로젝트만.
  const confirmed = confirmQuote(host.store, message);
  if (confirmed) return { quote: confirmed, source };
  if (quoteNeedsContext({ text: quote, verified: true, source })) throw new ApiError(403, "버튼 글이나 아주 짧은 글은 상시 규칙의 근거가 못 되어 바꾸지 않았습니다. 대표가 그렇게 정한 문장을 실으세요", "rule_quote_weak");
  return { quote, source };
}

/** 대표 원문 대조. 맞지 않거나 버튼 글·아주 짧은 글이면 거절한다(결재 닫기의 decided 와 같은 기준). */
export function requireOwnerQuote(host: RuleToolHost, projectId: string, raw: string | undefined, sourceMessageId?: string): { quote: string; source: QuoteSource } {
  if (sourceMessageId !== undefined) return ownerQuoteFromMessage(host, projectId, sourceMessageId, raw);
  const quote = raw?.trim() ?? "";
  if (!quote) throw new ApiError(400, "상시 규칙을 더하거나 빼려면 user_quote 에 대표가 그렇게 정한 말을 글자 그대로 실어야 합니다", "rule_quote_required");
  const source = host.findQuoteSource(projectId, quote);
  if (!source) throw new ApiError(403, "인용을 대표 글에서 찾지 못해 상시 규칙을 바꾸지 않았습니다. 대표가 쓴 문장을 고치거나 요약하지 말고 그대로 실으세요", "rule_quote_not_found");
  refuseScheduled(source);
  // 0.3.1(문제 6): 원문으로 준 근거가 비서가 choices 로 물은 바로 뒤의 짧은 답이면 질문과 원래 지시 글을 함께 싣는다(source_message_id 길과 같다). 모드 켜진 프로젝트만.
  const message = source.card == null ? host.store.getMessage(source.id) : null;
  const confirmed = message && normalizeSpace(message.body) === normalizeQuote(quote) ? confirmQuote(host.store, message) : null;
  if (confirmed) return { quote: confirmed, source };
  if (quoteNeedsContext({ text: quote, verified: true, source })) throw new ApiError(403, "버튼 글이나 아주 짧은 글은 상시 규칙의 근거가 못 되어 바꾸지 않았습니다. 대표가 그렇게 정한 문장을 실으세요", "rule_quote_weak");
  return { quote, source };
}

/** 깨어 있는 세션에 보내는 규칙 글에도 지침 절과 같은 안전 줄을 싣는다(세션 중간에 바뀐 규칙이 승인 규칙을 넓히지 않게, 묶음 5 검토). */
const RULE_GUARD = "지침의 승인 규칙을 넓히지 않는다(승인이 필요한 일은 규칙이 있어도 그때마다 묻는다). 규칙과 대표 원문의 뜻이 다르면 원문을 따른다.";

/**
 * 알릴 것의 종류. add·remove·compacted 는 대표 상시 규칙, secretary_on·secretary_off 는 0.3.0 비서 모드를 켜고 끔(깨어 있는 팀장에게 지침의
 * '비서 모드' 절이 바뀐 것을 알린다, noteSecretaryModeChange). pm_direct 는 0.3.5 PM 이 직접 글을 거절하기 시작함(notePmRefusesPeers).
 * address 는 0.4.0 대표를 부르는 이름이 바뀜(noteOwnerAddressChange), memory 는 대표에 대한 기억이 바뀜(noteOwnerMemoryChange),
 * commit 은 묻지 않고 커밋을 켜거나 끔(noteCommitRuleChange). 셋 다 실을 때의 값을 읽는다. 같은 표를 쓰고 takeRuleNotice 가 싣는다(memory 만 takeMemoryNotice).
 */
type NoticeKind = "add" | "remove" | "compacted" | "secretary_on" | "secretary_off" | "pm_direct" | "address" | "memory" | "commit";
const MODE_NOTICES: ReadonlySet<string> = new Set(["secretary_on", "secretary_off"]);
/** 규칙이 아닌 알림. 규칙 글(ruleNoticeText)에 넘기지 않는다. */
const NOT_RULES: ReadonlySet<string> = new Set([...MODE_NOTICES, "pm_direct", "address", "memory", "commit"]);
/** 한 세션에 하나면 되는 알림. */
const ONCE_NOTICES: ReadonlySet<string> = new Set(["compacted", "pm_direct", "address", "memory", "commit"]);

/** 이 세션에 다음 봉투와 함께 알릴 것을 적는다. 같은 것이 하나면 되는 알림은 이미 적혀 있으면 또 적지 않는다. */
function noteRuleNotice(db: Database, member: Member, kind: NoticeKind, ruleId: string | null): void {
  if (ONCE_NOTICES.has(kind) && db.query("SELECT 1 FROM project_rule_notices WHERE member_id = ? AND kind = ?").get(member.id, kind)) return;
  db.query("INSERT INTO project_rule_notices (member_id, project_id, kind, rule_id, created_at) VALUES (?, ?, ?, ?, ?)").run(member.id, member.projectId, kind, ruleId, nowIso());
}

/** 직접 붙인 세션에 바로 넣는 알림(wait 로 받아 간다). 바뀐 것 한 건과 안전 줄. 0.3.0: 앞 기록을 대신했으면 그것도 적는다. */
function manualNoticeText(kind: "add" | "remove", rule: ProjectRule, quote: string, actor: Member): string {
  const quoted = `"${quotedInline(rule.text)}"`;
  const replaces = rule.supersedes ? ` 앞 기록 #${rule.supersedes} 는 이것으로 대신되어 빠졌다.` : "";
  return kind === "add"
    ? formatSystem(`대표 상시 규칙이 하나 늘었습니다 #${rule.id}: ${quoted} (대표 원문 "${quotedInline(quote)}", ${josa(actor.name, "이")} 남김). 지금부터 이 규칙을 늘 따른다. 하던 일에도 해당되면 지금부터 바꾼다.${replaces} ${RULE_GUARD}`)
    : formatSystem(`대표 상시 규칙 #${rule.id} ${quoted}를 뺐습니다(대표 원문 "${quotedInline(quote)}", ${josa(actor.name, "이")} 뺌). 지금부터 이 규칙은 따르지 않는다.`);
}

/**
 * 규칙이 바뀐 것을 그 프로젝트의 세션에 알린다(부르는 쪽의 트랜잭션 안에서). 바꾼 세션 자신(exceptId)은 빼고,
 * 잠든 세션은 다음에 열 때 지침 파일로 받으니 적지 않는다(적어 두면 깨울 때 같은 말을 두 번 읽는다).
 * 서버가 띄운 세션은 알릴 것을 적어 두고(다음 봉투에 실린다), 직접 붙인 세션은 manualText 를 깨우지 않는 글로 대기열에 바로 넣는다.
 */
function noteRuleChange(store: Store, projectId: string, exceptId: string | null, kind: "add" | "remove", rule: ProjectRule, manualText: () => string): { notified: number; asleep: number } {
  let notified = 0, asleep = 0;
  for (const member of store.listMembers(projectId)) {
    if (member.id === exceptId) continue;
    if (member.status === "asleep") { asleep++; continue; }
    if (member.origin === "manual") store.enqueue({ projectId, memberId: member.id, kind: "system", text: manualText(), wake: false });
    else noteRuleNotice(store.db, member, kind, rule.id);
    notified++;
  }
  return { notified, asleep };
}

/**
 * `rule` 도구. add·remove 는 저장과 알릴 것 적기를 한 트랜잭션으로 한다. 결과는 총괄에게 돌려줄 한 줄.
 * 0.3.0(S9): 비서가 남기면 결정 기록이다(종류 기본 rule, 까닭, 대신할 앞 기록, 남긴 세션 id). 다른 세션이 남기면 예전과 같다.
 */
export function changeProjectRule(host: RuleToolHost, actor: Member, change: RuleChange): string {
  const book = projectRules(host.store);
  const project = host.store.requireProject(actor.projectId);
  const { quote, source } = requireOwnerQuote(host, project.id, change.userQuote, change.sourceMessageId);
  const secretary = actor.kind === "secretary";
  requireFreshWords(host.store, actor, [source]);
  // 0.3.1(T13): 한 번짜리 결정(kind decision)은 요청에 묶을 수 있다. 그 요청이 끝나면 '지난 결정'으로 내려간다.
  const requestId = change.action === "add" ? requestOfDecision(host.store, project.id, change) : null;
  const decision: RuleDecisionFields | undefined = secretary && change.action === "add"
    ? { kind: change.kind ?? "rule", reason: change.reason ?? null, supersedes: change.supersedes?.trim() || null, addedById: actor.id, ...(requestId ? { requestId } : {}) }
    : undefined;
  const { rule, notified, asleep } = host.store.transaction(() => {
    const rule = change.action === "add"
      ? book.add({ projectId: project.id, text: change.text, quote, source, addedBy: actor.name, decision })
      : book.remove({ projectId: project.id, id: change.id, quote, removedBy: actor.name });
    const reach = noteRuleChange(host.store, project.id, actor.id, change.action, rule,
      () => manualNoticeText(change.action, rule, change.action === "add" ? rule.quote : clipQuote(quote), actor));
    // 0.3.1(R3): 모드가 켜진 프로젝트면 결정 기록의 판(Project.secretary.recordRevision)이 바뀌었다(커밋 뒤 project 사건 한 번). 꺼진 프로젝트는 아무것도 하지 않는다.
    host.store.noteSecretaryChanged(project.id);
    return { rule, ...reach };
  });
  const verb = change.action === "add" ? "남겼습니다" : "뺐습니다";
  const reach = notified || asleep
    ? ` 깨어 있는 ${notified}명에게는 다음 입력과 함께 알리고, 잠든 ${asleep}명은 다음에 열 때 지침에 들어 있습니다. 직원마다 따로 전하지 마세요`
    : " 이 프로젝트의 세션이 새로 열릴 때 지침에 들어 있습니다";
  if (secretary) {
    // 0.3.0(S9): 비서의 결정 기록. 비서는 대표에게 직접 말한다.
    const label = rule.kind === "decision" ? "결정" : "규칙";
    const replaced = rule.supersedes ? ` 앞 기록 #${rule.supersedes} 는 대신됨으로 뺐습니다.` : "";
    const bound = rule.requestId ? ` 요청 #${rule.requestId} 에 묶었습니다(그 요청이 끝나면 지난 결정으로 내려갑니다).` : "";
    return change.action === "add"
      ? `대표 결정 기록 #${rule.id}(${label}) 를 남겼습니다.${replaced}${bound}${reach}. 대표에게 기록했다고 한 줄 알리세요`
      : `대표 결정 기록 #${rule.id} 를 뺐습니다.${reach}`;
  }
  // 0.3.0(S6): 비서 모드의 PM 은 대표에게 직접 말하지 않는다(owner_notify). 모드가 꺼진 프로젝트는 예전 글 그대로다.
  const tell = isPm(host.store, actor) && !staysLead(host.store, actor) ? `. ${PM_TELL_OWNER}` : ". 대표에게 상시 규칙으로 남겼다고 한 줄 알리세요";
  return `상시 규칙 #${rule.id} 를 ${verb}.${reach}${change.action === "add" ? tell : ""}`;
}

/**
 * 0.3.1(T13): rule add 의 request_id. kind decision 에만 쓰고, 이 프로젝트의 끝나지 않은 요청이어야 한다. 주지 않았으면 null.
 * 오류: rule_request_kind(400)·request_not_found(404)·request_closed(409).
 */
function requestOfDecision(store: Store, projectId: string, change: Extract<RuleChange, { action: "add" }>): string | null {
  const raw = change.requestId?.trim().replace(/^#/, "");
  if (!raw) return null;
  if ((change.kind ?? "rule") !== "decision") throw new ApiError(400, "request_id 는 kind decision(이번 일에서 정한 것)에만 씁니다. 늘 지킬 규칙은 요청에 묶지 않습니다", "rule_request_kind");
  const request = secretaryBook(store).request(raw);
  if (!request || request.projectId !== projectId) throw new ApiError(404, `요청을 찾을 수 없습니다: ${change.requestId}`, "request_not_found");
  if (request.stage === "done" || request.stage === "dropped") throw new ApiError(409, `이미 끝났거나 취소한 요청입니다: ${request.id}. 그 일의 결정이면 남기지 않아도 됩니다`, "request_closed");
  return request.id;
}

/**
 * 0.3.1(T13): 요청이 끝났다(done·dropped, 부르는 쪽의 거래 안에서). 그 요청에 묶인 한 번짜리 결정을 '지난 결정'으로 내리고(지침에서 빠진다),
 * 깨어 있는 세션에 다음 봉투와 함께 알린다(규칙을 뺄 때와 같은 길). 내린 수를 돌려준다.
 */
export function retireRequestDecisions(store: Store, projectId: string, requestId: string): number {
  const book = projectRules(store);
  const retired = book.retireForRequest(projectId, requestId);
  for (const rule of retired) {
    noteRuleChange(store, projectId, null, "remove", rule,
      () => formatSystem(`대표 결정 기록 #${rule.id} "${quotedInline(rule.text)}"는 묶인 요청이 끝나 지난 결정으로 내려갔습니다. 지금부터 따르지 않는다.`));
  }
  if (retired.length) store.noteSecretaryChanged(projectId);
  return retired.length;
}

/**
 * 0.3.1(문제 5): 끝난 요청을 다시 열었다(부르는 쪽의 거래 안에서). 그 요청이 끝날 때 내려간 한 번짜리 결정을 되살리고, 깨어 있는 세션에 다음 봉투와 함께 알린다
 * (규칙을 더할 때와 같은 길). 되살린 수를 돌려준다.
 */
export function restoreRequestDecisions(store: Store, projectId: string, requestId: string, since: string): number {
  const restored = projectRules(store).restoreForRequest(projectId, requestId, since);
  for (const rule of restored) {
    noteRuleChange(store, projectId, null, "add", rule,
      () => formatSystem(`대표 결정 기록 #${rule.id} "${quotedInline(rule.text)}"는 묶인 요청이 다시 열려 다시 따릅니다(대표 원문 "${quotedInline(rule.quote)}"). ${RULE_GUARD}`));
  }
  if (restored.length) store.noteSecretaryChanged(projectId);
  return restored.length;
}

/** `rule`(list) 결과. 0.3.0: detail 이면(비서) 결정 기록 칸(종류·까닭·대신한 앞 기록·대표가 말한 때)도 싣는다. */
export function listProjectRules(store: Pick<Store, "db">, projectId: string, detail = false): string {
  return JSON.stringify(projectRules(store).list(projectId).map((r) => detail
    ? { id: r.id, kind: r.kind ?? "rule", text: r.text, ...(r.reason ? { reason: r.reason } : {}), ...(r.supersedes ? { supersedes: r.supersedes } : {}), ...(r.requestId ? { requestId: r.requestId } : {}), quote: r.quote, ...(r.sourceId ? { sourceId: r.sourceId } : {}), saidAt: r.sourceAt ?? r.createdAt, addedBy: r.addedBy, createdAt: r.createdAt,
      // 0.3.1(R3): 대표가 앱에서 직접 쓴 기록(비서가 '대표가 직접 고친 것'을 알게).
      ...(r.ownerWritten ? { ownerWritten: true } : {}) }
    : { id: r.id, text: r.text, quote: r.quote, addedBy: r.addedBy, createdAt: r.createdAt }));
}

// ---- 0.2.13: 앱의 '상시 규칙' 화면(GET·DELETE /api/projects/:id/rules) ----

/**
 * 앱에 싣는 규칙 한 줄(저장된 것 그대로, 프로젝트 id 만 뺀다). 0.3.0 결정 기록 칸과 0.3.1 칸(ownerWritten·requestId)은 값이 있을 때만 싣는다
 * (예전 규칙의 응답은 그대로. 대표가 앱에서 쓴 기록·요청에 묶인 결정은 모드가 켜진 프로젝트에만 생긴다).
 */
function ownerRuleOf(rule: ProjectRule): OwnerRule {
  return { id: rule.id, text: rule.text, quote: rule.quote, sourceId: rule.sourceId, sourceAt: rule.sourceAt, addedBy: rule.addedBy, createdAt: rule.createdAt,
    ...(rule.kind ? { kind: rule.kind } : {}), ...(rule.reason ? { reason: rule.reason } : {}), ...(rule.supersedes ? { supersedes: rule.supersedes } : {}),
    ...(rule.supersededBy ? { supersededBy: rule.supersededBy } : {}),
    ...(rule.ownerWritten ? { ownerWritten: true as const } : {}), ...(rule.requestId ? { requestId: rule.requestId } : {}) };
}

/** 0.3.1(R3): 대표가 앱에서 쓰거나 뺀 행의 removed_by·added_by(CLIENT_NAMES 로 만든 것). */
const OWNER_ACTORS: ReadonlySet<string> = new Set(["대표", "대표(Mac 앱)", "대표(iPhone 앱)", "대표(앱)"]);

/** 0.3.1(R3): 근거 글의 종류(앱의 '원문 보기'). 대조로 찾은 대표 글·결재 답·할 일 완료 메모·프로젝트 목표. 찾지 못하면 없다. */
function sourceKindOf(store: RuleListStore, rule: ProjectRule): OwnerRule["sourceKind"] | undefined {
  const id = rule.sourceId;
  if (!id) return undefined;
  if (id === rule.projectId) return "goal";
  const message = store.getMessage(id);
  if (message) return message.projectId === rule.projectId && message.mine ? "message" : undefined;
  const decision = store.getDecision(id);
  if (decision) return decision.projectId === rule.projectId ? "decision" : undefined;
  const todo = store.getTodo(id);
  if (todo) return todo.projectId === rule.projectId ? "todo" : undefined;
  return undefined;
}

/** 0.3.1(R3): 지난 기록 한 줄. 끝난 때·끝낸 이·끝난 까닭(대신됨·뺌·묶인 요청이 끝남)·대표가 앱에서 끝냈나. */
function pastRuleOf(store: RuleListStore, past: ReturnType<ProjectRuleBook["past"]>[number]): OwnerRule {
  const { rule, removedAt, removedBy, removeQuote } = past;
  const endedAs = rule.supersededBy ? "superseded" as const : removedBy === REQUEST_CLOSED_BY && !removeQuote ? "request_closed" as const : "removed" as const;
  const byOwner = !removeQuote && !!removedBy && OWNER_ACTORS.has(removedBy);
  return { ...recordRuleOf(store, rule), removedAt, ...(removedBy ? { removedBy } : {}), endedAs, ...(byOwner ? { removedByOwner: true as const } : {}) };
}

/** 0.3.1(R3): 모드가 켜진 프로젝트의 기록 한 줄(ownerRuleOf + 근거 글의 종류). */
function recordRuleOf(store: RuleListStore, rule: ProjectRule): OwnerRule {
  const sourceKind = sourceKindOf(store, rule);
  return { ...ownerRuleOf(rule), ...(sourceKind ? { sourceKind } : {}) };
}

type RuleListStore = Pick<Store, "db" | "secretaryModeOn" | "getMessage" | "getDecision" | "getTodo">;

/**
 * GET /api/projects/:id/rules. 살아 있는 규칙(남긴 순서)과 한도. 표를 쓸 수 없으면 빈 목록(지침에도 싣지 않는다).
 * 0.3.1(R3): 비서 모드가 켜진 프로젝트면 mode "decisions"·지난 기록 수(pastCount)·줄마다 근거 글의 종류(sourceKind)를 더한다(앱은 '결정 기록' 화면,
 * 최근 것 위로 앱이 줄 세운다). history 면 지난 기록(past, 최근에 끝난 것부터 PAST_RULES_MAX)을 더한다(꺼진 프로젝트도 past 만 더한다).
 * 꺼진 프로젝트의 응답은 0.3.0 과 같다(history 없이).
 */
export function ownerRulesList(store: RuleListStore, projectId: string, opts: { history?: boolean } = {}): ProjectRulesList {
  const book = projectRules(store);
  const live = book.list(projectId);
  const mode = store.secretaryModeOn(projectId);
  const out: ProjectRulesList = { rules: mode ? live.map(rule => recordRuleOf(store, rule)) : live.map(ownerRuleOf), limit: MAX_PROJECT_RULES };
  if (mode) { out.mode = "decisions"; out.pastCount = book.pastCount(projectId); }
  if (opts.history) out.past = book.past(projectId).map(past => pastRuleOf(store, past));
  return out;
}

/** 0.4.0: 기록 하나(지난 기록도). 비서 답의 근거(Message.sources)를 앱이 열 때 쓴다. 없으면 null. */
export function ownerRule(store: RuleListStore, projectId: string, id: string): OwnerRule | null {
  const book = projectRules(store), live = book.get(projectId, id), past = live ? null : book.pastOne(projectId, id);
  return live ? recordRuleOf(store, live) : past && pastRuleOf(store, past);
}

/** 0.3.1(R3): 직접 붙인 세션에 바로 넣는 알림(대표가 앱에서 결정 기록을 남김·고침). */
function ownerWrittenNoticeText(rule: ProjectRule): string {
  const replaces = rule.supersedes ? `(#${rule.supersedes} 를 대신함)` : "";
  return formatSystem(`대표가 앱에서 대표 결정 기록 #${rule.id} "${quotedInline(rule.text)}"를 남겼습니다${replaces}. 지금부터 늘 따른다. 하던 일에도 해당되면 지금부터 바꾼다. ${RULE_GUARD}`);
}

/**
 * 0.3.1(R3, plan-decision-record 1-2): POST /api/projects/:id/rules. 대표가 앱의 '결정 기록' 화면에서 기록을 더하거나 고친다(supersedes = 대신하기).
 * 비서 모드가 켜진 프로젝트만(꺼지면 409 secretary_mode_off). 한 거래에서: 행을 쓰고(addByOwner), 잠들지 않은 세션마다 알릴 것을 적고(비서·PM 은
 * 결정 기록 모양, 팀장은 상시 규칙 모양, 직접 붙인 세션은 바로), PM 활동에 한 줄, 결정 기록의 판이 바뀐 것을 알린다(project 사건 한 번).
 * 비서는 대표에게 따로 말하지 않는다(다음 입력의 알림·판 요약으로 받는다).
 */
export function writeOwnerRule(store: Store, projectId: string, req: OwnerRuleWriteReq, client: OwnerRuleClient): OwnerRuleWriteResult {
  const book = projectRules(store);
  const project = store.requireProject(projectId);
  const where = CLIENT_NAMES[client ?? "none"];
  return store.transaction(() => {
    if (!store.secretaryModeOn(project.id)) throw new ApiError(409, "아직 비서와 일하지 않는 프로젝트입니다", "secretary_mode_off");
    const { rule, replaced } = book.addByOwner({ projectId: project.id, text: req.text, kind: req.kind, reason: req.reason ?? null, supersedes: req.supersedes ?? null, by: client ? `대표(${where.ko})` : "대표" });
    const reach = noteRuleChange(store, project.id, null, "add", rule, () => ownerWrittenNoticeText(rule));
    const lead = store.getConductor(project.id);
    if (lead) store.appendActivity(lead.id, "system", replaced
      ? textRef("activity.record_replaced_by_owner", { old: replaced.id, id: rule.id, text: rule.text, where: langsParam(where.ko, where.en) })
      : textRef("activity.record_added_by_owner", { id: rule.id, text: rule.text, where: langsParam(where.ko, where.en) }));
    store.noteSecretaryChanged(project.id);
    return { added: recordRuleOf(store, rule), ...(replaced ? { replaced: recordRuleOf(store, replaced) } : {}), ...reach };
  });
}

/** 대표가 규칙을 뺀 앱. 앱이 보내는 머리글(X-IAMCEO-App-Platform)로 가르고, 머리글이 없으면(명령줄·시험) 그냥 '앱'. */
export type OwnerRuleClient = "ios" | "macos" | null;

const CLIENT_NAMES: Record<"ios" | "macos" | "none", { ko: string; en: string }> = {
  ios: { ko: "iPhone 앱", en: "the iPhone app" },
  macos: { ko: "Mac 앱", en: "the Mac app" },
  none: { ko: "앱", en: "the app" },
};

/** 직접 붙인 세션에 바로 넣는 알림(대표가 앱에서 뺀 것). */
function ownerRemovedNoticeText(rule: ProjectRule): string {
  return formatSystem(`대표가 앱에서 상시 규칙 #${rule.id} "${quotedInline(rule.text)}"를 직접 뺐습니다. 지금부터 이 규칙은 따르지 않는다.`);
}

/**
 * DELETE /api/projects/:id/rules/:rule. 대표가 앱에서 규칙 하나를 뺀다. 요청 자체가 대표의 뜻이라 원문을 대조하지 않는다.
 * 같은 트랜잭션에서: 행에 removed_by='대표(<어느 앱>)'·remove_quote=NULL 을 남기고(내보내기 rules.json 에도 그대로),
 * 잠들지 않은 세션마다 알릴 것을 적으며(`rule` 도구로 뺄 때와 같은 길. 대표가 뺀 것이라 총괄도 받는다),
 * 총괄(본사는 본사 AI) 활동에 누가·어떤 규칙을 뺐는지 한 줄 적는다(활동 줄의 시각이 '언제'다). 총괄이 아직 없으면 활동 줄은 없다.
 * 없는 id·이미 뺀 규칙·다른 프로젝트의 규칙은 404 rule_not_found.
 */
export function removeOwnerRule(store: Store, projectId: string, ruleId: string, client: OwnerRuleClient): ProjectRuleRemoveResult {
  const book = projectRules(store);
  const project = store.requireProject(projectId);
  const where = CLIENT_NAMES[client ?? "none"];
  return store.transaction(() => {
    const rule = book.remove({ projectId: project.id, id: ruleId, quote: null, removedBy: client ? `대표(${where.ko})` : "대표" });
    const reach = noteRuleChange(store, project.id, null, "remove", rule, () => ownerRemovedNoticeText(rule));
    const lead = store.getConductor(project.id);
    // 0.3.1(R3): 비서 모드가 켜진 프로젝트는 '결정 기록' 낱말로 남기고 결정 기록의 판이 바뀐 것을 알린다. 꺼진 프로젝트는 0.3.0 그대로(사건 없음).
    const mode = store.secretaryModeOn(project.id);
    if (lead) store.appendActivity(lead.id, "system", textRef(mode ? "activity.record_removed_by_owner" : "activity.rule_removed_by_owner", { id: rule.id, text: rule.text, where: langsParam(where.ko, where.en) }));
    if (mode) store.noteSecretaryChanged(project.id);
    return { removed: ownerRuleOf(rule), ...reach };
  });
}

/**
 * 0.3.0: 비서 모드를 켜거나 껐다(Orchestrator.setSecretaryMode). 그 프로젝트의 깨어 있는 팀장(worker)은 지침 파일을 다시 읽지 않아 지침의 '비서 모드' 절
 * ('[대표 답(비서 전달) …]' 읽는 법 등)이 바뀐 것을 다시 열릴 때까지 모른다. 그래서 상시 규칙이 바뀔 때와 같은 길로 알린다: 서버가 띄운 세션은 알릴 것을
 * 적어 두고(대기열에 미리 두지 않는다: 대기열 1·잠재우기 후보 문제) 다음 봉투에 한 건으로 싣고(takeRuleNotice), 직접 붙인 세션은 깨우지 않는 글로 바로 넣는다.
 * 잠든 팀장은 다음에 열 때 지침으로 받는다. 아직 싣지 못한 반대쪽 알림(켰다가 곧 끔)이 있으면 둘 다 지운다(그 팀장의 지침이 지금 모드와 같다).
 * PM(총괄)은 쉬는 때 PM·총괄 지침으로 다시 열리고(desiredConfig 의 roleMode), 비서는 모드와 함께 깨거나 잠드니 알리지 않는다. 알린 팀장 수를 돌려준다.
 */
export function noteSecretaryModeChange(store: Store, projectId: string, enabled: boolean): number {
  const book = projectRules(store);
  if (!book.available()) return 0;
  const kind: NoticeKind = enabled ? "secretary_on" : "secretary_off";
  const opposite: NoticeKind = enabled ? "secretary_off" : "secretary_on";
  return store.transaction(() => {
    let noted = 0;
    const lead = store.getConductor(projectId);
    for (const member of store.listMembers(projectId)) {
      if (member.kind !== "worker" || member.status === "asleep") continue;
      if (member.origin === "manual") {
        store.enqueue({ projectId, memberId: member.id, kind: "system", text: secretaryModeWorkerNotice(enabled, lead?.name ?? "총괄", asksToCommit(store, projectId)), wake: false });
        noted++;
        continue;
      }
      const pending = store.db.query<{ id: number; kind: string }, [string]>("SELECT id, kind FROM project_rule_notices WHERE member_id = ? AND kind IN ('secretary_on','secretary_off') ORDER BY id").all(member.id);
      if (pending.some((n) => n.kind === opposite)) {
        store.db.query("DELETE FROM project_rule_notices WHERE member_id = ? AND kind IN ('secretary_on','secretary_off')").run(member.id);
        continue;
      }
      if (pending.some((n) => n.kind === kind)) continue;
      noteRuleNotice(store.db, member, kind, null);
      noted++;
    }
    return noted;
  });
}

/**
 * 0.3.5: 비서 모드가 켜져 있던 프로젝트의 PM 이 새 판으로 다시 열리며 직접 글(SendMessage)을 거절하기 시작했다(Orchestrator.notePeersRefused). 며칠씩 떠 있는
 * 팀장의 지침에는 'PM 에게는 post·ask 로'가 없어, 직접 보낸 결과나 막힘이 거절되고 아무 데도 남지 않았다. 깨우지 않고 다음 봉투에 한 번 알린다.
 * SendMessage 는 Claude 세션의 도구라 Claude 팀장에게만 적는다. 잠든 팀장은 다음에 열 때 지침으로 받는다.
 */
export function notePmRefusesPeers(store: Store, pm: Member): void {
  if (!projectRules(store).available()) return;
  store.transaction(() => {
    for (const member of store.listMembers(pm.projectId)) {
      if (member.kind !== "worker" || member.cli !== "claude" || member.status === "asleep") continue;
      if (member.origin === "manual") store.enqueue({ projectId: pm.projectId, memberId: member.id, kind: "system", text: pmDirectNotice(pm.name), wake: false });
      else noteRuleNotice(store.db, member, "pm_direct", null);
    }
  });
}

/**
 * 0.4.0: '묻지 않고 커밋'을 켜거나 껐다. 승인 범위가 달라지므로 깨어 있는 팀장과 PM 에게 다음 봉투에 한 번 알린다. 깨우거나 다시 열지 않고, 잠든 세션은 다음에 열 때
 * 지침으로 받는다. 비서 모드가 꺼진 프로젝트에는 그 줄이 없어 알릴 것이 없다.
 */
export function noteCommitRuleChange(store: Store, projectId: string): void {
  if (!projectRules(store).available() || !store.secretaryModeOn(projectId)) return;
  store.transaction(() => {
    for (const member of store.listMembers(projectId)) {
      if (member.kind !== "worker" && member.kind !== "conductor" || member.status === "asleep") continue;
      if (member.origin === "manual") store.enqueue({ projectId, memberId: member.id, kind: "system", text: commitRuleNotice(asksToCommit(store, projectId)), wake: false });
      else noteRuleNotice(store.db, member, "commit", null);
    }
  });
}

/**
 * 0.4.0: 대표를 부르는 이름이 바뀌었다(부르는 쪽의 트랜잭션 안에서). 깨어 있는 비서(와 켜진 본사의 본사 AI)의 다음 봉투에 한 건으로 싣는다. 깨우거나 다시 열지 않는다.
 * 잠든 세션은 다음에 열 때 지침으로 받는다.
 */
export function noteOwnerAddressChange(store: Store): void {
  if (!projectRules(store).available()) return;
  for (const member of store.listAllMembers()) {
    if (!talksAsSecretary(store, member) || member.status === "asleep") continue;
    if (member.origin === "manual") store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: formatSystem(ownerAddressNotice(store.getSettings().ownerAddress ?? null)), wake: false });
    else noteRuleNotice(store.db, member, "address", null);
  }
}

/**
 * 0.4.0: 지침에 든 이름이 지금 이름과 다르면 알린다. 압축 뒤(지침은 띄울 때 그대로라, 그 뒤 바뀐 이름은 요약에서 흐려지면 옛 이름으로 돌아간다)와 막 띄운 뒤에 부른다.
 * 결정 기록이 없는 프로젝트에서도 듣게 noteRulesAfterCompact 와 따로 부른다.
 */
export function noteStaleOwnerAddress(store: Store, member: Member): void {
  if (!talksAsSecretary(store, member) || member.origin === "manual" || !projectRules(store).available()) return;
  if ((store.getAppliedConfig(member.id)?.ownerAddress ?? null) !== (store.getSettings().ownerAddress ?? null)) noteRuleNotice(store.db, member, "address", null);
}

/** 아직 보내지 않은 기억 알림을 거두고 그 글도 비운다: 지운 기억이 옛 목록으로 나가지 않게. 하나라도 거뒀으면 참. */
function withdrawMemoryNotices(store: Store, memberId: string): boolean {
  let found = false;
  for (const d of store.listPending(memberId)) {
    if (!isMemoryNotice(d)) continue;
    store.rewriteQueuedText(d.id, formatSystem("대표에 대한 기억이 바뀌어 거둔 알림입니다."));
    if (store.withdrawQueued(d.id, "대표에 대한 기억이 바뀌어 새 알림으로 대신합니다")) found = true;
  }
  return found;
}

/** 전달이 끝난 기억 알림의 글을 비운다. 기억이 바뀔 때마다 목록 전체가 전달 기록에 남기 때문이다. 줄은 지우지 않는다. */
function clearPastMemoryNotices(store: Pick<Store, "db">): void {
  store.db.query("UPDATE deliveries SET text = ? WHERE status IN ('delivered', 'failed') AND kind = 'system' AND wake = 0 AND substr(text, 1, ?) = ?").run(formatSystem(PAST_NOTICE), LIST_NOTICE_HEAD.length, LIST_NOTICE_HEAD);
}

/**
 * 0.4.0: 대표에 대한 기억이 바뀌었거나 기억을 켜고 껐다. 부르는 이름과 같은 길이다. 바꾼 세션 자신(exceptId)은 뺀다(줄에 옛 목록이 있었으면 새 목록을 받는다).
 * 잠든 비서에게도 적어 둔다(비서 모드를 끈 동안도): 같은 대화로 깨면 앞서 받은 옛 목록이 대화에 남아 있어 새 지침만으로는 지운 기억을 계속 따를 수 있다.
 */
export function noteOwnerMemoryChange(store: Store, exceptId?: string): void {
  clearPastMemoryNotices(store);
  if (!projectRules(store).available()) return;
  for (const member of store.listAllMembers()) {
    if (!rememberLater(store, member)) continue;
    if (member.origin === "manual") {
      if (member.id === exceptId || member.status === "asleep" || !mayRemember(store, member)) continue;
      store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: formatSystem(memoryNotice(memoriesFor(store, member))), wake: false });
      continue;
    }
    const stale = withdrawMemoryNotices(store, member.id);
    if (stale || member.id !== exceptId) noteRuleNotice(store.db, member, "memory", null);
  }
}

/** 새 대화로 띄웠다: 지침이 지금 기억을 담고 있고 앞 대화는 없으니 잠든 동안 적어 둔 알림은 버린다. */
export function dropMemoryNotice(store: Pick<Store, "db">, memberId: string): void {
  if (projectRules(store).available()) store.db.query("DELETE FROM project_rule_notices WHERE member_id = ? AND kind = 'memory'").run(memberId);
}
/** 전에 쓰던 CLI 의 대화로 돌아간다: 그 대화에 남은 목록은 다른 CLI 를 쓰는 사이 바뀌었을 수 있다. */
export function noteReturnedMemory(store: Store, memberId: string): void {
  if (projectRules(store).available() && mayRemember(store, store.requireMember(memberId)) && store.db.query("SELECT 1 FROM owner_memories LIMIT 1").get()) noteRuleNotice(store.db, store.requireMember(memberId), "memory", null);
}

/** 적어 둔 기억 알림을 깨우지 않는 전달 한 건으로 만든다(takeRuleNotice 바로 뒤, 같은 봉투). 보내기 전에 기억이 바뀌면 그것만 거둘 수 있게 규칙 알림과 따로 둔다. */
export function takeMemoryNotice(store: Store, member: Member): Delivery | null {
  if (!projectRules(store).available()) return null;
  return store.transaction(() => {
    if (!store.db.query("SELECT 1 FROM project_rule_notices WHERE member_id = ? AND kind = 'memory' LIMIT 1").get(member.id)) {
      // 날이 바뀌어 끝난 기억이 있으면 바뀐 것과 같다. 못 보내고 남은 앞 알림은 이것으로 대신한다.
      if (!mayRemember(store, member) || !memoryOn(store) || !memoryEndedSince(store, member)) return null;
      withdrawMemoryNotices(store, member.id);
    }
    dropMemoryNotice(store, member.id);
    // 기억이 바뀐 순간에 보내는 중이던 앞 알림은 이제 끝났다.
    clearPastMemoryNotices(store);
    return mayRemember(store, member) ? store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: formatSystem(memoryNotice(memoriesFor(store, member))), wake: false }) : null;
  });
}

/** 0.4.0: 지침에 든 기억이 지금 것과 다르면 알린다. 부르는 때는 noteStaleOwnerAddress 와 같다. */
export function noteStaleOwnerMemory(store: Store, member: Member): void {
  if (member.origin === "manual" || !mayRemember(store, member) || !projectRules(store).available()) return;
  if ((store.getAppliedConfig(member.id)?.ownerMemory ?? null) !== memoriesHash(store, member)) noteRuleNotice(store.db, member, "memory", null);
}

/**
 * 압축이 끝난 세션에 지금 규칙 목록을 다음 봉투와 함께 다시 알리게 적는다. 규칙이 없으면 적지 않는다.
 * 서버가 띄운 세션의 시스템 프롬프트(지침)는 압축에도 남지만, 띄운 뒤 바뀐 규칙은 알림 글로만 받았으므로 요약에서 흐려질 수 있다.
 */
export function noteRulesAfterCompact(store: Pick<Store, "db">, member: Member): void {
  if (member.origin === "manual") return;
  const book = projectRules(store);
  if (!book.list(member.projectId).length) return;
  noteRuleNotice(store.db, member, "compacted", null);
}

/**
 * 적어 둔 알릴 것이 있으면 한 건의 시스템 글(바뀐 것 + 지금 규칙 전체 + 안전 줄)로 만든다. 없거나 알릴 것이 없으면 null.
 * 규칙이 하나도 없는데 압축 뒤 알림만 적혀 있으면 알릴 것이 없다.
 */
export function ruleNoticeText(store: Pick<Store, "db">, projectId: string, notes: { kind: string; ruleId: string | null }[], style: "rules" | "decisions" = "rules"): string | null {
  const book = projectRules(store);
  if (!notes.length || !book.available()) return null;
  const rows = new Map<string, Row>();
  for (const note of notes) {
    if (!note.ruleId || rows.has(note.ruleId)) continue;
    const row = store.db.query<Row, [string, string]>("SELECT * FROM project_rules WHERE id = ? AND project_id = ?").get(note.ruleId, projectId);
    if (row) rows.set(note.ruleId, row);
  }
  const changes = notes.flatMap((note) => {
    const row = note.ruleId ? rows.get(note.ruleId) : undefined;
    if (!row) return [];
    const text = `"${quotedInline(normalizeSpace(row.text!))}"`;
    // 0.3.0: 앞 기록을 대신한 결정 기록이면 그것도 적는다(예전 행에는 supersedes 가 없다).
    // 0.3.1(R3): 대표가 앱에서 직접 쓴 기록은 원문 대신 그 사실을 적는다(원문 = 본문).
    if (note.kind === "add" && row.added_via === "owner_app") return [`- 더함 #${row.id}: ${text} (대표가 앱에서 직접 씀${row.supersedes ? `, #${row.supersedes} 를 대신함` : ""})`];
    if (note.kind === "add") return [`- 더함 #${row.id}: ${text} (대표 원문 "${quotedInline(row.quote!)}", ${josa(row.added_by!, "이")} 남김${row.supersedes ? `, #${row.supersedes} 를 대신함` : ""})`];
    // 0.3.1(T13): 묶인 요청이 끝나 서버가 내린 한 번짜리 결정.
    if (note.kind === "remove" && row.removed_by === REQUEST_CLOSED_BY && !row.remove_quote) return [`- 뺌 #${row.id}: ${text} (묶인 요청이 끝나 지난 결정으로 내려감)`];
    // 0.2.13: 원문이 없으면 대표가 앱에서 직접 뺀 것이다.
    if (note.kind === "remove") return [row.remove_quote
      ? `- 뺌 #${row.id}: ${text} (대표 원문 "${quotedInline(row.remove_quote)}", ${josa(row.removed_by ?? "총괄", "이")} 뺌)`
      : `- 뺌 #${row.id}: ${text} (대표가 앱에서 직접 뺌)`];
    return [];
  });
  // 0.3.0(S9): 비서·PM 은 지침 맨 앞의 '대표 결정 기록'과 같은 모양으로 받는다. 그 밖의 세션은 예전 글 그대로다.
  if (style === "decisions") {
    const lines = ownerDecisionsLines(book.list(projectId));
    if (!changes.length && !lines.length) return null;
    const head = changes.length ? `대표 결정 기록이 바뀌었습니다:\n${changes.join("\n")}` : "압축 뒤 이 프로젝트의 대표 결정 기록을 다시 보냅니다.";
    const body = lines.length
      ? `지금 이 프로젝트의 대표 결정 기록 전체다. 지침 맨 앞의 '${OWNER_DECISIONS_HEADING.slice(3)}'과 다르면 이 목록이 지금 것이다. 늘 따르고, 하던 일에도 해당되면 지금부터 바꾼다. ${RULE_GUARD}\n${lines.join("\n")}`
      : `이제 남은 대표 결정 기록은 없다. 지침 맨 앞의 '${OWNER_DECISIONS_HEADING.slice(3)}'은 더 따르지 않는다.`;
    return formatSystem(`${head}\n${body}`);
  }
  const live = book.list(projectId);
  const lines = ownerRulesLines(live);
  if (!changes.length && !lines.length) return null;
  // 0.3.1(T13): 팀장 쪽 문구를 기록 종류에 맞춘다. 바뀐 것이 모두 비서의 한 번짜리 결정(kind decision)이면 '대표 결정', 섞였으면 둘 다.
  // 종류가 없는 행(모드를 켜지 않은 프로젝트·총괄이 남긴 규칙)뿐이면 예전 글 그대로다.
  const changedKinds = new Set(notes.flatMap(note => (note.ruleId ? [rows.get(note.ruleId)?.entry_kind === "decision" ? "decision" : "rule"] : [])));
  const what = changedKinds.has("decision") ? (changedKinds.has("rule") ? "대표 상시 규칙·결정" : "대표 결정") : "대표 상시 규칙";
  const whole = live.some(rule => rule.kind === "decision") ? "대표 상시 규칙·결정" : "대표 상시 규칙";
  const head = changes.length
    ? `${what}이 바뀌었습니다:\n${changes.join("\n")}`
    : `압축 뒤 이 프로젝트의 ${whole}을 다시 보냅니다.`;
  const body = lines.length
    ? `지금 이 프로젝트의 ${whole} 전체다. 지침 끝의 것과 다르면 이 목록이 지금 것이다. 늘 따르고, 하던 일에도 해당되면 지금부터 바꾼다. ${RULE_GUARD}\n${lines.join("\n")}`
    : "이제 남은 대표 상시 규칙은 없다. 지침 끝의 '대표 상시 규칙'은 더 따르지 않는다.";
  return formatSystem(`${head}\n${body}`);
}

/**
 * 이 세션에 지금 봉투를 보내려 할 때 부른다. 적어 둔 알릴 것을 지우고, 알릴 것이 있으면 깨우지 않는 시스템 글 한 건을 대기열에 넣어 돌려준다(같은 봉투에 싣는다).
 * 직접 붙인 세션은 여기를 지나지 않는다(바로 넣었다).
 */
export function takeRuleNotice(store: Store, member: Member): Delivery | null {
  const book = projectRules(store);
  if (!book.available()) return null;
  return store.transaction(() => {
    const notes = store.db.query<{ kind: string; rule_id: string | null }, [string]>("SELECT kind, rule_id FROM project_rule_notices WHERE member_id = ? ORDER BY id").all(member.id).filter(n => n.kind !== "memory");
    if (!notes.length) return null;
    store.db.query("DELETE FROM project_rule_notices WHERE member_id = ? AND kind <> 'memory'").run(member.id);
    // 0.3.0: 비서 모드를 켜고 끈 안내(noteSecretaryModeChange)는 마지막 것 하나만 규칙 알림 앞에 싣는다. 규칙 알림만 있으면 예전 글 그대로다.
    const mode = [...notes].reverse().find((n) => MODE_NOTICES.has(n.kind));
    const rules = notes.filter((n) => !NOT_RULES.has(n.kind));
    // 0.3.0(S9): 비서·PM 은 결정 기록 모양으로 받는다(지침 맨 앞 절과 같다).
    const style = member.kind === "secretary" || isPm(store, member) ? "decisions" : "rules";
    const ruleText = rules.length ? ruleNoticeText(store, member.projectId, rules.map((n) => ({ kind: n.kind, ruleId: n.rule_id })), style) : null;
    const modeText = mode ? secretaryModeWorkerNotice(mode.kind === "secretary_on", store.getConductor(member.projectId)?.name ?? "총괄", asksToCommit(store, member.projectId)) : null;
    // 켜짐 안내에는 같은 줄이 들어 있고, 모드가 꺼졌으면 총괄은 직접 글을 받는다.
    const directText = !mode && notes.some((n) => n.kind === "pm_direct") && store.secretaryModeOn(member.projectId) ? pmDirectNotice(store.getConductor(member.projectId)?.name ?? "총괄") : null;
    const addressText = notes.some((n) => n.kind === "address") && talksAsSecretary(store, member) ? formatSystem(ownerAddressNotice(store.getSettings().ownerAddress ?? null)) : null;
    const commitText = !mode && notes.some((n) => n.kind === "commit") && store.secretaryModeOn(member.projectId) ? commitRuleNotice(asksToCommit(store, member.projectId)) : null;
    const text = [modeText, directText, commitText, addressText, ruleText].filter((part): part is string => !!part).join("\n\n");
    return text ? store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text, wake: false }) : null;
  });
}

/** 지금 적혀 있는 알릴 것(시험·진단용). */
export function pendingRuleNotices(store: Pick<Store, "db">, memberId: string): { kind: string; ruleId: string | null }[] {
  if (!projectRules(store).available()) return [];
  return store.db.query<{ kind: string; rule_id: string | null }, [string]>("SELECT kind, rule_id FROM project_rule_notices WHERE member_id = ? ORDER BY id").all(memberId).map((n) => ({ kind: n.kind, ruleId: n.rule_id }));
}
