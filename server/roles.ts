import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MemberKind, ReportLanguage } from "../shared/types.ts";
import { normalizeSpace, quotedInline } from "./delivery-text.ts";
import conductor from "./roles/conductor.md" with { type: "text" };
import ackTurn from "./roles/parts/ack-turn.md" with { type: "text" };
import artifactContract from "./roles/parts/artifact-contract.md" with { type: "text" };
import deliverables from "./roles/parts/deliverables.md" with { type: "text" };
import manualSession from "./roles/parts/manual-session.md" with { type: "text" };
import toolRetry from "./roles/parts/tool-retry.md" with { type: "text" };
// 0.2.7 묶음 5: 사용 기록 점검(11-16)에서 나온 역할 지침. 기준본(tests/fixtures/roles-baseline) 뒤에 더한 규칙이라 조각으로만 둔다.
import approvalWording from "./roles/parts/approval-wording.md" with { type: "text" };
import askCard from "./roles/parts/ask-card.md" with { type: "text" };
import fileVersions from "./roles/parts/file-versions.md" with { type: "text" };
import handoff from "./roles/parts/handoff.md" with { type: "text" };
import handoffLead from "./roles/parts/handoff-lead.md" with { type: "text" };
import macShared from "./roles/parts/mac-shared.md" with { type: "text" };
import shortCommands from "./roles/parts/short-commands.md" with { type: "text" };
import tokenThrift from "./roles/parts/token-thrift.md" with { type: "text" };
import modelChoice from "./roles/parts/model-choice.md" with { type: "text" };
import ownerAway from "./roles/parts/owner-away.md" with { type: "text" };
import ownerAwayHq from "./roles/parts/owner-away-hq.md" with { type: "text" };
import ownerRules from "./roles/parts/owner-rules.md" with { type: "text" };
import ownerRulesWorker from "./roles/parts/owner-rules-worker.md" with { type: "text" };
import reportWording from "./roles/parts/report-wording.md" with { type: "text" };
// 0.2.9: 일을 나누는 기준 보강(독립된 일은 바로 맡김, 직급 흉내 금지, 서브에이전트는 parallel). Codex 총괄 시험(11-20)에서 나온 것.
import staffing from "./roles/parts/staffing.md" with { type: "text" };
import todoEdit from "./roles/parts/todo-edit.md" with { type: "text" };
import urgent from "./roles/parts/urgent.md" with { type: "text" };
import urgentWorker from "./roles/parts/urgent-worker.md" with { type: "text" };
import root from "./roles/root.md" with { type: "text" };
// 0.3.0 비서 모드(.pumasi/secretary/SPEC-0.3.0.md S10): 비서 지침(대표와만 말한다)과 PM 지침(모드가 켜진 프로젝트의 총괄. conductor.md 를 바탕으로
// 대표 대신 [비서 요청]을 받고 대표에게 알릴 것은 owner_notify). 기준본 시험(tests/w3-m-roles.test.ts)의 대조 대상이 아니다.
import pm from "./roles/pm.md" with { type: "text" };
import secretary from "./roles/secretary.md" with { type: "text" };
// 비서 모드 전용 조각. conductor/worker/root 템플릿에는 넣지 않는다(모드를 끈 프로젝트의 지침은 한 글자도 바뀌지 않는다).
import secretaryModeWorker from "./roles/parts/secretary-mode-worker.md" with { type: "text" };
// 0.3.1(C7): 비서 전용 말하기(해요체·예시 틀·쓰지 않을 것). 팀장 보고용 report-wording('완결된 한 문장 제목') 대신 비서 지침에만 싣는다.
import secretaryWording from "./roles/parts/secretary-wording.md" with { type: "text" };
import worker from "./roles/worker.md" with { type: "text" };
// 0.3.0 팀장별 작업본 전용 조각(R1~R3). 템플릿에는 넣지 않고 renderRole 이 조건에 맞는 세션에만 붙인다(켜지 않은 프로젝트의 지침은 그대로).
import worktreeLead from "./roles/parts/worktree-lead.md" with { type: "text" };
import worktreeLeadPm from "./roles/parts/worktree-lead-pm.md" with { type: "text" };
import worktreeLeadOverlap from "./roles/parts/worktree-lead-overlap.md" with { type: "text" };
import worktreeMergeCard from "./roles/parts/worktree-merge-card.md" with { type: "text" };
import worktreeMergePm from "./roles/parts/worktree-merge-pm.md" with { type: "text" };
import worktreeMergeQuote from "./roles/parts/worktree-merge-quote.md" with { type: "text" };
import worktreeMergeAuto from "./roles/parts/worktree-merge-auto.md" with { type: "text" };
import worktreeAttached from "./roles/parts/worktree-attached.md" with { type: "text" };
import worktreeShared from "./roles/parts/worktree-shared.md" with { type: "text" };
import worktreeWorker from "./roles/parts/worktree-worker.md" with { type: "text" };
// 0.3.5 자동 검사 전용 조각. 템플릿에는 넣지 않고, 비서 모드이고 항목 검사가 off 가 아닌 프로젝트의 팀장·PM 에게만 renderRole 이 붙인다.
import checksPm from "./roles/parts/checks-pm.md" with { type: "text" };
import checksWorker from "./roles/parts/checks-worker.md" with { type: "text" };
import flowGithub from "./roles/parts/github.md" with { type: "text" };
import flowSiteLogin from "./roles/parts/site-login.md" with { type: "text" };
import flowSiteLoginOwn from "./roles/parts/site-login-own.md" with { type: "text" };
import flowSiteLoginAside from "./roles/parts/site-login-aside.md" with { type: "text" };
import flowSiteLoginCustom from "./roles/parts/site-login-custom.md" with { type: "text" };
import flowSiteLoginTalk from "./roles/parts/site-login-secretary.md" with { type: "text" };
import flowInterject from "./roles/parts/interject.md" with { type: "text" };
import flowPrograms from "./roles/parts/programs.md" with { type: "text" };
import flowMac from "./roles/parts/mac-flow.md" with { type: "text" };
import hqSecretary from "./roles/parts/hq-secretary.md" with { type: "text" };
import secretarySchedule from "./roles/parts/secretary-schedule.md" with { type: "text" };
import flowProvisional from "./roles/parts/provisional.md" with { type: "text" };
import { ownerAddressRule } from "./owner-address.ts";
import { memoryPart } from "./owner-memory-text.ts";
import { SCHEDULE_CREATE_EXAMPLE, SCHEDULE_OFFER_EXAMPLE } from "./tool-examples.ts";
import { withRecallWording } from "./recall-role.ts";

/** 대표가 스스로 하겠다고 한 일. 물음과 예약은 서버가 한다(promises.ts). */
const PROMISE_RULE = `- 대표가 스스로 하겠다고 한 일에 날짜가 있으면 턴 끝에 답과 함께 묻는다: \`schedule ${SCHEDULE_OFFER_EXAMPLE}\`. 직접 묻거나 말없이 예약하지 않는다.`;

export interface RoleVars {
  PROJECT: string;
  NAME: string;
  ROLE: string;
  CONDUCTOR: string;
  /** 서브에이전트 effort 규칙 한 줄. 정하지 않았으면 빈 글. */
  SUBAGENT_EFFORT?: string;
  /** B1: 설정의 보고 언어. en 이면 기본 규칙 끝(사용자 덧붙임 앞)에 ENGLISH_REPORT_RULE 을 붙인다. 없거나 ko 면 그대로. */
  REPORT_LANGUAGE?: ReportLanguage;
  /**
   * E10: 직접 붙인 세션(`iamceo join`, origin=manual)이면 true. 그 세션에만 있는 `wait` 도구의 안내(parts/manual-session.md)를
   * `{{MANUAL_SESSION}}` 자리에 넣는다. 서버가 띄우는 세션에는 `wait` 도구가 없어 그 줄을 지운다.
   */
  MANUAL?: boolean;
  /**
   * 0.2.7 묶음 5(D5-5): 이 프로젝트의 대표 상시 규칙(server/project-rules.ts). 있으면 기본 규칙·보고 언어 줄 뒤, 사용자 덧붙임 앞에
   * '대표 상시 규칙' 절로 붙는다(ownerRulesSection). 없거나 비면 지침은 글자 하나 바뀌지 않는다.
   */
  OWNER_RULES?: readonly OwnerRuleLine[];
  /**
   * 0.3.0: 비서 모드가 켜진 프로젝트의 세션이면 true. 팀장(worker) 지침 끝에 비서 모드 안내(parts/secretary-mode-worker.md)를 붙인다
   * (비서가 대표 말로 옮긴 결재 답 `[대표 답(비서 전달) …]` 읽는 법). 없거나 false 면 지침은 글자 하나 바뀌지 않는다.
   */
  SECRETARY_MODE?: boolean;
  /** 0.4.0: 커밋도 대표 승인을 받는 프로젝트(project-flow.ts asksToCommit)면 true. 비서 모드의 '묻지 않고 커밋' 줄을 뺀다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  ASK_COMMIT?: true;
  /** 0.3.5: 자동 검사(items)가 켜졌거나 지켜보기인 프로젝트의 팀장·PM 이면 true. 맡은 항목에 답하는 법(팀장)·항목으로 나누는 법(PM)을 붙인다. 없거나 false 면 그대로. */
  CHECKS?: boolean;
  /** 0.4.0: 이 프로젝트에서 듣는 새 기능(project-flow.ts flowRoles). 켜진 것의 조각(FLOW_PARTS)만 붙는다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  FLOW?: Partial<Record<FlowPart, boolean>>;
  /** 0.5.0: 대표가 적은 브라우저 이름(siteLoginCustom 조각에만 들어간다. 규칙은 site-login/chosen.ts browserName). */
  WEB_BROWSER?: string;
  /** 0.4.0(S1): 이 세션의 중간 전달 코드(interject.ts). 훅을 들고 뜬 Claude 세션에만 있다. 없으면 FLOW.interject 가 켜져 있어도 그 조각을 붙이지 않는다. */
  INTERJECT_CODE?: string;
  /** 0.4.0: 대표를 부르는 이름(owner-address.ts). 이름을 바꾼 서버의, 대표에게 직접 말하는 세션에만 있다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  OWNER_ADDRESS?: string;
  /** 0.4.0: 대표에 대한 기억(owner-memory-read.ts memoriesFor). remember 도구를 받는 비서와 본사 AI 에만 있고, 기억을 끄면 없다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  OWNER_MEMORY?: { items: readonly string[]; notes?: true };
  /** 0.4.0: 예약 도구를 받는 비서와 본사 AI(schedule-tool.ts maySchedule)면 true. 비서에게는 예약하는 법(parts/secretary-schedule.md)을 붙인다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  SCHEDULE?: true;
  /** 0.4.0: 지난 기록 찾기(recall)를 받는 비서면 true. 비서 지침의 몇 문장이 바뀐다(recall-role.ts). 없으면 지침은 글자 하나 바뀌지 않는다. */
  RECALL?: true;
  /** 0.4.0: 대표의 약속도 챙기는 비서(promises.ts promisesOn)면 true. 예약 조각 끝에 한 줄을 더한다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  PROMISES?: true;
  /** 0.4.0: 비서 없던 때에서 옮겨 왔거나 그 뒤에 만든 프로젝트의 PM 이면 true. pm.extra.md 가 없으면 conductor.extra.md 의 덧붙임을 이어 읽는다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  LEAD_EXTRA?: true;
  /** 0.4.0: 켜진 본사의 본사 AI 면 true. 대표에게 비서처럼 말하는 법(parts/hq-secretary.md)을 붙인다. 없으면 지침은 글자 하나 바뀌지 않는다. */
  HQ_SECRETARY?: true;
  /**
   * 0.3.0 팀장별 작업본(R0, ② 가 채운다). own = 작업본 기록이 있는 팀장(R1 parts/worktree-worker.md), shared = 켜진 프로젝트의 공용 worker(R2).
   * desiredConfig 의 worktreeRole 과 같은 조건으로 정한다. 비서·본사 AI·끈 프로젝트의 공용 세션·총괄은 없다(지침은 지금 글자 그대로).
   */
  WORKTREE?: { profile: "own"; path: string; branch: string; base: string; project: string; out: string; setup: string; /** 0.4.0: 세션은 프로젝트 폴더에 열려 있고 폴더만 붙여 받았다. */ attached?: true } | { profile: "shared" };
  /** 0.3.0(R3, ② 가 채운다): 켜진 프로젝트의 conductor(PM 포함). pmMayMerge 가 R3 의 {{WT_MERGE_BASIS}} 를 가르고, pm 이면 pm 두 줄이 붙는다. */
  WORKTREE_LEAD?: { pmMayMerge: boolean; pm: boolean; /** 0.4.0(S5): 반영 카드와 겹침 알림을 쓴다. 없으면 지침은 0.3.5 그대로다. */ cards?: true; /** 0.4.0: 끝난 작은 일을 묻지 않고 반영한다(worktree-merge.ts MERGE_RULES). pmMayMerge 면 서버가 그쪽으로 보므로 지침도 그쪽이다. */ auto?: true };
}

/** 0.2.7 묶음 5: 지침에 싣는 대표 상시 규칙 한 줄의 재료. */
export interface OwnerRuleLine {
  id: string;
  /** 총괄이 정리한 규칙 한 줄. */
  text: string;
  /** 서버가 대조한 대표 원문(그렇게 정한 말). */
  quote: string;
  // 0.3.0 결정 기록(S9). 비서·PM 지침 맨 앞의 '대표 결정 기록' 절(ownerDecisionsSection)만 쓴다. 상시 규칙 절은 보지 않는다.
  /** rule 늘 지킬 규칙 · decision 이번에 정한 결정. 없으면 규칙. */
  kind?: "rule" | "decision" | null;
  /** 대표가 그렇게 정한 까닭. */
  reason?: string | null;
  /** 이 기록이 대신한 앞 기록 id. */
  supersedes?: string | null;
  /** 대표가 그 글을 쓴 때. 없으면 createdAt. */
  sourceAt?: string | null;
  createdAt?: string | null;
  /** 0.3.1(plan-decision-record 1-2): 대표가 앱에서 직접 쓴 기록. 원문이 곧 본문이라 줄 끝 괄호를 '대표가 앱에서 직접 씀'으로 쓴다. */
  ownerWritten?: boolean | null;
  /** 0.3.1(T13): 이 결정이 묶인 요청(rq_…). 요청이 끝나면 서버가 지난 결정으로 내린다(지침에는 살아 있는 것만 온다). */
  requestId?: string | null;
}

/** 0.3.1: 줄 끝 괄호. 대표가 앱에서 직접 쓴 기록은 원문 대신 그 사실을 적는다(본문이 곧 대표 말). 그 밖의 줄은 0.3.0 글자 그대로. */
function ruleSourceTail(rule: OwnerRuleLine, language?: ReportLanguage): string {
  if (rule.ownerWritten) return `(${language === "en" ? "written by the owner in the app" : "대표가 앱에서 직접 씀"} · #${rule.id})`;
  return `(${language === "en" ? "owner's words" : "대표 원문"} "${quotedInline(rule.quote)}" · #${rule.id})`;
}

/** 지침의 템플릿 열쇠. 직원 종류에 더해 'pm'(비서 모드가 켜진 프로젝트의 총괄, 0.3.0)이 있다. */
export type RoleKey = MemberKind | "pm";

/** 대표 상시 규칙 절의 제목. 보고 언어와 상관없이 같다(서버 머리말처럼 규약 표지로 쓴다). */
export const OWNER_RULES_HEADING = "## 대표 상시 규칙";

/** 0.3.1: 상시 규칙 줄의 선택. kinds 면(비서 모드가 켜진 프로젝트의 팀장) 이번 일에서 정한 결정에 '[결정]' 꼬리표를 붙인다(T13). */
export interface OwnerRulesLineOptions {
  kinds?: boolean;
  language?: ReportLanguage;
}

/**
 * 규칙마다 한 줄. 규칙 본문과 대표 원문은 한 줄로 펴고, 원문은 따옴표를 닫지 못하게 막는다.
 * 0.3.1: kinds 면 결정(kind decision) 줄 앞에 '[결정]'(en '[Decision]')을 붙이고, 대표가 앱에서 직접 쓴 기록은 괄호가 '대표가 앱에서 직접 씀'이다.
 * 선택 없이 부르면(모드를 끈 프로젝트·0.3.0 의 모든 자리) 앱에서 쓴 기록이 아닌 줄은 글자 그대로다.
 */
export function ownerRulesLines(rules: readonly OwnerRuleLine[], options: OwnerRulesLineOptions = {}): string[] {
  const tag = options.language === "en" ? "[Decision] " : "[결정] ";
  return rules.map((rule) => `- ${options.kinds && rule.kind === "decision" ? tag : ""}${normalizeSpace(rule.text)} ${ruleSourceTail(rule, options.language)}`);
}

/**
 * 지침 끝의 대표 상시 규칙 절. 규칙이 없으면 빈 글. 규칙 본문은 총괄이 정리한 글이라, 대표 원문을 함께 싣고 승인 규칙을 넓히지 못하게 한 줄 둔다.
 * 보고 언어가 en 이면 설명 줄만 영어다(규칙 본문·원문은 쓰인 그대로). 0.3.1: options.kinds 는 ownerRulesLines 대로(비서 모드 팀장만).
 */
export function ownerRulesSection(rules: readonly OwnerRuleLine[], language?: ReportLanguage, options: { kinds?: boolean } = {}): string {
  if (!rules.length) return "";
  const lead = language === "en"
    ? "Standing rules the owner set in conversation for this project; the lead recorded each with the owner's verbatim words. Follow them at all times. They never widen the approval rules above: anything that needs approval is still asked each time. If a rule and the owner's words differ in meaning, follow the owner's words."
    : "대표가 대화로 정해 총괄이 남긴, 이 프로젝트에서 늘 지킬 규칙이다. 늘 따른다. 위의 승인 규칙을 넓히지 않는다(승인이 필요한 일은 규칙이 있어도 그때마다 묻는다). 규칙과 대표 원문의 뜻이 다르면 원문을 따른다.";
  return [OWNER_RULES_HEADING, lead, ...ownerRulesLines(rules, { kinds: options.kinds, language })].join("\n");
}

// ---- 0.3.0 대표 결정 기록(S9): 비서·PM 지침 맨 앞의 절 ----

/** 대표 결정 기록 절의 제목. 상시 규칙 절과 같은 까닭으로 보고 언어와 상관없이 같다. */
export const OWNER_DECISIONS_HEADING = "## 대표 결정 기록";

/** 기록의 날짜(대표가 말한 때, 모르면 남긴 때). 서버가 도는 Mac 의 날짜 'YYYY-MM-DD'. 읽을 수 없으면 빈 글. */
function recordDate(rule: OwnerRuleLine): string {
  const at = rule.sourceAt ?? rule.createdAt;
  const date = at ? new Date(at) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * 기록마다 한 줄: 날짜·종류·본문·까닭·대신한 앞 기록, 그리고 대표 원문과 id. 본문·까닭·원문은 한 줄로 펴고 원문은 따옴표를 닫지 못하게 막는다.
 * 예: `- 2026-12-20 [결정] 환불은 카드 결제만 한다 · 까닭: 부분 환불은 정산이 복잡함 · #r_a 를 대신함 (대표 원문 "…" · #r_b)`
 */
export function ownerDecisionsLines(rules: readonly OwnerRuleLine[], language?: ReportLanguage): string[] {
  const en = language === "en";
  return rules.map((rule) => {
    const date = recordDate(rule);
    const kind = rule.kind === "decision" ? (en ? "[Decision]" : "[결정]") : (en ? "[Rule]" : "[규칙]");
    const reason = rule.reason?.trim() ? ` · ${en ? "reason" : "까닭"}: ${normalizeSpace(rule.reason)}` : "";
    const replaces = rule.supersedes ? ` · ${en ? `replaces #${rule.supersedes}` : `#${rule.supersedes} 를 대신함`}` : "";
    // 0.3.1: 대표가 앱에서 직접 쓴 기록은 괄호가 '대표가 앱에서 직접 씀'이다(ruleSourceTail). 그 밖은 0.3.0 글자 그대로.
    return `- ${date ? `${date} ` : ""}${kind} ${normalizeSpace(rule.text)}${reason}${replaces} ${ruleSourceTail(rule, language)}`;
  });
}

/**
 * 비서·PM 지침 맨 앞의 대표 결정 기록 절(살아 있는 것만, 남긴 순서). 기록이 없으면 빈 글. 결정 기록은 승인을 대신하지 않는다는 줄을 함께 둔다
 * (맨 앞이라 '위의 승인 규칙'이라고 쓰지 않는다). 보고 언어가 en 이면 설명 줄과 꼬리표만 영어다(본문·원문은 쓰인 그대로).
 */
export function ownerDecisionsSection(rules: readonly OwnerRuleLine[], language?: ReportLanguage): string {
  if (!rules.length) return "";
  const lead = language === "en"
    ? "The owner's decisions and standing rules for this project, recorded from the owner's own words (live ones only, oldest first). Keep every answer, request and instruction consistent with them. If a line and the owner's words differ in meaning, follow the owner's words. They never replace approval: anything that needs approval below is still asked each time."
    : "대표가 대화로 정해 남긴 이 프로젝트의 결정과 늘 지킬 규칙이다(살아 있는 것만, 남긴 순서). 답하고 일을 넘기고 맡길 때 늘 이것과 맞춘다. 대표 원문과 뜻이 다르면 원문을 따른다. 승인을 대신하지 않는다(아래 승인 규칙대로 승인이 필요한 일은 그때마다 묻는다).";
  return [OWNER_DECISIONS_HEADING, lead, ...ownerDecisionsLines(rules, language)].join("\n");
}

/** 대표 결정 기록 절을 지침 맨 앞에 싣는 템플릿(비서·PM). 다른 템플릿은 지금처럼 지침 끝의 상시 규칙 절이다. */
const FRONT_DECISIONS: ReadonlySet<RoleKey> = new Set<RoleKey>(["secretary", "pm"]);

/**
 * B1: 보고 언어가 영어일 때 지침 끝에 붙는 글. 첫 줄은 대표에게 쓰는 글을 영어로, 둘째 줄은 서버 머리말의 뜻.
 * 머리말([대표]·[총괄] 등)은 서버만 붙이는 규약 표지라 번역하지 않는다. 고쳐 쓴 템플릿에도 빠지지 않게 그 끝에 붙인다.
 * 사용자 덧붙임(<kind>.extra.md)은 이 줄 뒤에 온다. 'any rule above' 가 대표가 일부러 더한 규칙을 덮지 않는다(renderRole).
 */
export const ENGLISH_REPORT_RULE = `## Report language
- Write everything the owner (대표) reads in English: \`post\` reports, \`ask\` cards (title, background, options, recommendation), \`todo\` items, \`status\` lines, file titles and replies. This replaces any rule above that asks for Korean or for a Korean translation of English text. Keep code, commands, paths and quoted text as they are.
- The source labels the server puts on your input stay in Korean because they are protocol markers, not a language hint: \`[대표]\` the owner, \`[대표 직접]\` the owner writing to you directly, \`[대표 답(원문) ...]\` the owner's verbatim answer to a card, \`[총괄] <name>에게\` an instruction from the lead, \`[보고 <name>]\` a report from a staff session, \`[시스템]\` the server; \`사용자 요청(원문, 서버 확인)\` is an owner quote the server verified, \`총괄 인용(미확인)\` a quote it could not verify.
- Use the words the English app shows: the conductor (총괄) is "the lead", a session the lead manages (직원, shown as 팀장 in Korean) is a "staff member", and what a staff member runs inside their own session is a "sub-agent". Where a rule above says to write 팀장, write "staff member".`;

// ---- E10: 조각 조립 ----
// 역할 템플릿(server/roles/<kind>.md)의 `{{> 이름}}` 한 줄은 server/roles/parts/<이름>.md 로 바뀐다.
// 여러 역할에 똑같이 들어가는 규칙은 조각 하나에만 둔다. 새 조각을 더하려면 파일을 만들고 아래 목록에 한 줄,
// 쓰는 역할 템플릿에 `{{> 이름}}` 한 줄을 넣는다. 조각 안에서 다른 조각을 부르지 않는다.

/** 여러 역할이 함께 쓰는 조각. 빌드본에 들어가도록 정적으로 가져온다. */
export const ROLE_PARTS: Readonly<Record<string, string>> = {
  "ack-turn": ackTurn,
  "artifact-contract": artifactContract,
  deliverables,
  "tool-retry": toolRetry,
  // 0.2.7 묶음 5
  "approval-wording": approvalWording,
  "ask-card": askCard,
  "file-versions": fileVersions,
  handoff,
  "handoff-lead": handoffLead,
  "mac-shared": macShared,
  // 0.3.4: 길게 이은 명령이 삭제 안전 확인 창을 띄우지 않게.
  "short-commands": shortCommands,
  "token-thrift": tokenThrift,
  "model-choice": modelChoice,
  "owner-away": ownerAway,
  "owner-away-hq": ownerAwayHq,
  "owner-rules": ownerRules,
  "owner-rules-worker": ownerRulesWorker,
  "report-wording": reportWording,
  // 0.2.9
  staffing,
  "todo-edit": todoEdit,
  urgent,
  "urgent-worker": urgentWorker,
  // 0.3.0 비서 모드 전용(모드가 켜진 프로젝트의 팀장에게만 renderRole 이 붙인다). conductor/worker/root 템플릿에는 넣지 않는다.
  // 0.3.1: 맡긴 일의 커밋은 승인 없이(D5)·브랜치를 바꾸지 않기·되돌린 결과물·본문에 번호를 쓰지 않기 줄을 더했다(모드가 켜질 때 깨어 있는 팀장에게 가는 알림도 같은 글).
  "secretary-mode-worker": secretaryModeWorker,
  // 0.3.5 자동 검사(renderRole 의 vars.CHECKS).
  "checks-pm": checksPm,
  "checks-worker": checksWorker,
  // 0.3.1(C7): 비서 지침(secretary.md)만 쓴다.
  "secretary-wording": secretaryWording,
  // 0.3.0 팀장별 작업본(R1 작업본 팀장 · R2 켜진 프로젝트의 공용 팀장 · R3 켜진 프로젝트의 총괄·PM, 그 반영 근거 두 가지와 PM 두 줄).
  "worktree-worker": worktreeWorker,
  "worktree-attached": worktreeAttached,
  "worktree-merge-auto": worktreeMergeAuto,
  "worktree-shared": worktreeShared,
  "worktree-lead": worktreeLead,
  "worktree-lead-pm": worktreeLeadPm,
  "worktree-lead-overlap": worktreeLeadOverlap,
  "worktree-merge-card": worktreeMergeCard,
  "worktree-merge-quote": worktreeMergeQuote,
  "worktree-merge-pm": worktreeMergePm,
};

/**
 * 0.3.0(R0): 작업본 조각 글. own 은 R1 에 경로·브랜치·준비 메모를, lead 는 R3 에 반영 근거(pmMayMerge)를 채우고 PM 이면 두 줄을 더한다.
 * 값 안의 {{…}} 는 다시 치환하지 않는다. 해당이 없으면 빈 글.
 */
export function worktreeRulesText(kind: RoleKey, vars: Pick<RoleVars, "WORKTREE" | "WORKTREE_LEAD">): string {
  if (kind === "worker" && vars.WORKTREE?.profile === "own") {
    const wt = vars.WORKTREE;
    const values: Record<string, string> = { WT_PATH: wt.path, WT_BRANCH: wt.branch, WT_BASE: wt.base, WT_PROJECT: wt.project, WT_OUT: wt.out, WT_SETUP: wt.setup };
    return (ROLE_PARTS["worktree-worker"]!.trimEnd() + (wt.attached ? `\n${ROLE_PARTS["worktree-attached"]!.trimEnd()}` : "")).replace(/\{\{(WT_PATH|WT_BRANCH|WT_BASE|WT_PROJECT|WT_OUT|WT_SETUP)\}\}/g, (_, key: string) => values[key] ?? "");
  }
  if (kind === "worker" && vars.WORKTREE?.profile === "shared") return ROLE_PARTS["worktree-shared"]!.trimEnd();
  if ((kind === "conductor" || kind === "pm") && vars.WORKTREE_LEAD) {
    const { cards, pmMayMerge, auto } = vars.WORKTREE_LEAD, basis = ROLE_PARTS[pmMayMerge ? "worktree-merge-pm" : auto && cards ? "worktree-merge-auto" : cards ? "worktree-merge-card" : "worktree-merge-quote"]!.trim();
    const lead = ROLE_PARTS["worktree-lead"]!.trimEnd().replace("{{WT_MERGE_BASIS}}", () => basis) + (cards ? `\n${ROLE_PARTS["worktree-lead-overlap"]!.trimEnd()}` : "");
    return kind === "pm" || vars.WORKTREE_LEAD.pm ? `${lead}\n${ROLE_PARTS["worktree-lead-pm"]!.trimEnd()}` : lead;
  }
  return "";
}

/**
 * 0.4.0 새 기능의 조각과 받는 역할. 기능 갈래는 자기 md 에 글을 쓰기만 하면 된다: 비어 있는 조각은 붙이지 않는다.
 * 비서 지침은 늘리지 않는다. 어느 템플릿에도 넣지 않으므로 기본 규칙의 지문(roleBaseHash)은 그대로다.
 */
export type FlowPart = "interject" | "provisional" | "programs" | "macFlow" | "github" | "siteLogin" | "siteLoginOwn" | "siteLoginAside" | "siteLoginCustom" | "siteLoginTalk";
const FLOW_PARTS: Readonly<Record<FlowPart, { text: string; kinds: readonly RoleKey[] }>> = {
  interject: { text: flowInterject, kinds: ["conductor", "pm", "worker"] },
  provisional: { text: flowProvisional, kinds: ["conductor", "pm", "worker"] },
  programs: { text: flowPrograms, kinds: ["worker"] },
  macFlow: { text: flowMac, kinds: ["conductor", "pm"] },
  github: { text: flowGithub, kinds: ["conductor", "pm"] },
  siteLogin: { text: flowSiteLogin, kinds: ["pm", "worker"] },
  // 0.5.0: 웹 일에 쓸 브라우저(Settings.webBrowser)에 맞는 것 하나만 켜진다.
  siteLoginOwn: { text: flowSiteLoginOwn, kinds: ["pm", "worker"] },
  siteLoginAside: { text: flowSiteLoginAside, kinds: ["pm", "worker"] },
  siteLoginCustom: { text: flowSiteLoginCustom, kinds: ["pm", "worker"] },
  siteLoginTalk: { text: flowSiteLoginTalk, kinds: ["secretary"] },
};
/** 켜진 기능의 조각 글(적힌 순서). */
export function flowPartsText(kind: RoleKey, flow: RoleVars["FLOW"], parts: Partial<typeof FLOW_PARTS> = FLOW_PARTS): string {
  return (Object.keys(parts) as FlowPart[]).filter((key) => flow?.[key] && parts[key]!.kinds.includes(kind)).map((key) => parts[key]!.text.trim()).filter(Boolean).join("\n\n");
}

const INCLUDE_LINE = /^\{\{>\s*([a-z0-9-]+)\s*\}\}[ \t]*$/gm;

/** 템플릿의 `{{> 이름}}` 줄을 조각으로 바꾼다. 없는 조각이나 남은 표시가 있으면 던진다(시험과 서버 시작에서 바로 드러난다). */
export function assembleRole(template: string, parts: Readonly<Record<string, string>> = ROLE_PARTS): string {
  const out = template.replace(INCLUDE_LINE, (_, name: string) => {
    const part = parts[name];
    if (part === undefined) throw new Error(`역할 조각이 없습니다: ${name}`);
    return part.replace(/\n+$/, "");
  });
  if (out.includes("{{>")) throw new Error("역할 템플릿에 조립하지 못한 조각 표시가 남았습니다");
  return out;
}

/**
 * 0.3.1(C5·T18): approval-wording 조각에서 비서 모드 프로젝트(PM·모드가 켜진 팀장)에는 빼는 한 줄('다른 직원이 올린 결재를 … 카드 id를 함께 적는다').
 * 그 프로젝트에서는 결재·요청을 decision_id·request_id 칸으로만 잇고 대표가 보는 본문에 번호를 쓰지 않는다. 모드를 끈 프로젝트의 지침은 그대로다.
 */
export const APPROVAL_ID_LINE = ROLE_PARTS["approval-wording"]!.split("\n").find((line) => line.includes("카드 id를 함께 적는다")) ?? "";

/** 지침 글에서 APPROVAL_ID_LINE 한 줄을 뺀다. 그 줄이 없으면(고쳐 쓴 템플릿 등) 그대로. */
export function withoutApprovalIdLine(text: string): string {
  return APPROVAL_ID_LINE ? text.replace(`${APPROVAL_ID_LINE}\n`, "") : text;
}

/** 0.4.0: 맡은 일 안의 커밋을 승인 없이 하라는 줄(parts/secretary-mode-worker.md, pm.md). 빼면 기본 규칙대로 커밋도 대표가 시키거나 승인한 때만 한다. 작업본 지침의 줄은 다른 줄이다. */
const COMMIT_LINE = /^- 커밋: 대표가 정한 대로, 이 프로젝트에서는 .*\n?/m;
/** 지침 글을 커밋도 승인받는 프로젝트의 것으로. PM 이 대신 답하지 않는 질문에도 총괄 지침처럼 커밋을 넣는다. 그 줄이 없으면(고쳐 쓴 템플릿 등) 그대로. */
export function withCommitAsked(text: string): string {
  return text.replace(COMMIT_LINE, "").replace("선택·승인·착수·제출·발송·푸시·삭제·비용에 관한 질문은", "선택·승인·착수·제출·발송·커밋·푸시·삭제·비용에 관한 질문은");
}
/** 이미 깨어 있는 팀장에게 묻지 않고 커밋하게 됐다고 알릴 때 쓰는 그 줄(지침과 같은 문장). */
export function commitFreelyText(): string {
  const line = COMMIT_LINE.exec(ROLE_PARTS["secretary-mode-worker"]!)?.[0].trimEnd();
  if (!line) throw new Error("secretary-mode-worker.md 에 커밋 줄이 없습니다");
  return line;
}

/**
 * 0.3.5: 공통 조각(model-choice·urgent)이 총괄 기준으로 쓴 말을 PM 지침에서만 바꾸는 표. PM 에게는 `rule` 도구가 없고, 대표에게 직접 말하지 않고 `owner_notify`로 남긴다.
 * 조각을 고쳐 앞 문장이 사라지면 조립이 던진다(시험과 서버 시작에서 드러난다). 모드를 끈 프로젝트의 총괄 지침은 글자 그대로다.
 */
export const PM_WORDING: readonly (readonly [string, string])[] = [
  ["모델을 바꾸라는 말이면 `rule`로 남기지 않는다. 앱 설정의 'AI 모델'에서 팀장 기본 모델을 바꾸면 된다고 대표에게 알린다", "모델을 바꾸라는 말이면 앱 설정의 'AI 모델'에서 팀장 기본 모델을 바꾸면 된다고 `owner_notify`(`알림`)로 남긴다"],
  ["- 대표에게는 `team_assign` 결과에 적힌 대로만 전한다.", "- 급한 지시가 어떻게 들어갔는지 `owner_notify`에 적을 때는 `team_assign` 결과에 적힌 대로만 적는다."],
  ["결과에 적힌 대기 사실을 대표에게 그대로 알린다.", "결과에 적힌 대기 사실을 `owner_notify`(`알림`)로 그대로 남긴다."],
];
function withPmWording(text: string): string {
  return PM_WORDING.reduce((out, [from, to]) => {
    if (!out.includes(from)) throw new Error(`PM 지침에서 바꿀 문장이 없습니다: ${from}`);
    return out.replace(from, () => to);
  }, text);
}

/** 고쳐 쓸 수 있는 역할 전부: 꺼내기(roles export)와 고쳐 쓴 지침 점검(roleCustomizations)의 차례. 0.3.5: 비서 모드의 PM·비서도 넣었다. */
const KINDS: readonly RoleKey[] = ["conductor", "worker", "root", "pm", "secretary"];
const BUILT_IN: Record<RoleKey, string> = {
  // 0.3.1: pm 은 늘 비서 모드라 approval-wording 의 id 줄을 뺀 판이 기본 템플릿이다.
  conductor: assembleRole(conductor), worker: assembleRole(worker), root: assembleRole(root), secretary: assembleRole(secretary), pm: withPmWording(withoutApprovalIdLine(assembleRole(pm))),
};

/** 조립을 마친 기본 템플릿(자리표시 그대로). `roles export` 가 꺼내는 글이고, 기준판 지문의 재료다. */
export function builtInRole(kind: RoleKey): string {
  return BUILT_IN[kind];
}

// ---- E10: 기준판 표지 ----
// 통째 교체 파일(`<kind>.md`)은 이후의 기본 규칙 개선을 받지 못한다. 꺼낸 기본 템플릿의 첫 줄에 지금 기본 규칙의 지문을 적어 두고,
// 고쳐 쓴 파일의 지문이 지금 것과 다르면 서버 로그와 점검표에 알린다. 표지 줄은 세션에 넘기기 전에 지운다.

/** 기본 템플릿의 지문(sha256 앞 12자리). 기본 규칙이 한 글자라도 바뀌면 달라진다. */
export function roleBaseHash(kind: RoleKey): string {
  return createHash("sha256").update(BUILT_IN[kind]).digest("hex").slice(0, 12);
}

/** 꺼낸 기본 템플릿의 첫 줄. 기계가 읽는 부분은 `iamceo-role-base: <kind>@<지문>` 이다. */
export function roleBaseMarker(kind: RoleKey): string {
  return `<!-- iamceo-role-base: ${kind}@${roleBaseHash(kind)} · 이 줄은 지우지 마세요. 기본 지침이 바뀌면 점검표가 알려 줍니다 · Keep this line: the self-check tells you when the default rules change -->`;
}

const MARKER = /<!--[ \t]*iamceo-role-base:[ \t]*([a-z]+)@([0-9a-f]{6,64})\b[^\n]*?-->[ \t]*\r?\n?/;
const MARKERS = new RegExp(MARKER.source, "g");

/** 파일 안의 기준판 표지. 없으면 null. */
export function readRoleBase(text: string): { kind: string; hash: string } | null {
  const m = MARKER.exec(text);
  return m ? { kind: m[1]!, hash: m[2]! } : null;
}

function stripRoleBase(text: string): string {
  return text.replace(MARKERS, "");
}

export type RoleBaseState = "current" | "stale" | "unmarked" | "other_kind";

/** 이 Mac 사용자가 고쳐 둔 역할 지침 하나(`<rolesDir>/<kind>.md`, `<kind>.extra.md`). */
export interface RoleCustomization {
  kind: RoleKey;
  /** `<kind>.md`: 기본 규칙 전체를 대신한다. base 는 기준판 표지와 지금 기본 규칙의 비교, approval 은 승인 규칙이 남아 있는지(hasApprovalRule). */
  replacement: { path: string; base: RoleBaseState; baseKind: string | null; approval: boolean } | null;
  /**
   * `<kind>.extra.md`: 기본 규칙(또는 통째 교체 파일) 끝에 덧붙는다. 기본 규칙 개선은 그대로 받는다.
   * unreadable: 그 이름의 것이 있지만 읽지 못한다(폴더이거나 권한 없음). 그때 덧붙임은 세션에 들어가지 않는다(renderRole).
   */
  extra: { path: string; unreadable?: boolean } | null;
}

function readIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/**
 * 통째 교체 파일에 승인 규칙이 남아 있는가. 기본 지침의 승인 절(팀장 '## 승인', 총괄 '## 질문·승인', 본사 AI '## 승인과 일하는 법')을 지우면
 * 팀원이 승인 없이 일할 수 있다. 낱말로 본다: 한국어 '승인' 또는 영어로 옮긴 파일의 approve·approval.
 */
export function hasApprovalRule(text: string): boolean {
  const body = stripRoleBase(text);
  return body.includes("승인") || /\bapprov/i.test(body);
}

function baseState(kind: RoleKey, text: string): { base: RoleBaseState; baseKind: string | null } {
  const marker = readRoleBase(text);
  if (!marker) return { base: "unmarked", baseKind: null };
  if (marker.kind !== kind) return { base: "other_kind", baseKind: marker.kind };
  return { base: marker.hash === roleBaseHash(kind) ? "current" : "stale", baseKind: marker.kind };
}

function replacementStatus(kind: RoleKey, path: string, text: string): NonNullable<RoleCustomization["replacement"]> {
  return { path, ...baseState(kind, text), approval: hasApprovalRule(text) };
}

/** 고쳐 둔 역할 지침을 모은다(점검표의 `roles` 항목). 고친 것이 없으면 빈 배열. 읽지 못한 파일은 표지가 없는 것으로 본다. */
export function roleCustomizations(rolesDir: string): RoleCustomization[] {
  const out: RoleCustomization[] = [];
  for (const kind of KINDS) {
    const path = join(rolesDir, `${kind}.md`);
    const extraPath = join(rolesDir, `${kind}.extra.md`);
    let replacement: RoleCustomization["replacement"] = null;
    let extra: RoleCustomization["extra"] = null;
    try {
      const text = readIfExists(path);
      if (text !== null) replacement = replacementStatus(kind, path, text);
    } catch {
      replacement = { path, base: "unmarked", baseKind: null, approval: false };
    }
    try {
      if ((readIfExists(extraPath) ?? "").trim()) extra = { path: extraPath };
    } catch {
      // 읽지 못한 덧붙임은 세션에도 들어가지 않는다(renderRole 이 건너뛰고 로그에 남긴다). 점검표에 알린다.
      extra = { path: extraPath, unreadable: true };
    }
    if (replacement || extra) out.push({ kind, replacement, extra });
  }
  return out;
}

/** 통째 교체 파일의 문제(서버 로그 한 줄씩). 문제가 없으면 빈 배열. */
export function replacementWarnings(kind: RoleKey, status: NonNullable<RoleCustomization["replacement"]>): string[] {
  const { path } = status;
  const extraName = `${kind}.extra.md`;
  const out: string[] = [];
  if (!status.approval) out.push(`역할 템플릿 ${path} 에 승인 규칙이 없습니다. 기본 규칙 전체를 대체하므로 팀원이 승인 없이 일할 수 있습니다. 'iamceo roles export' 로 꺼낸 기본 규칙의 승인 절을 이 파일에 그대로 남기세요`);
  if (status.base === "unmarked") {
    out.push(`역할 템플릿 ${path} 에 기준판 표지가 없어, 기본 규칙이 바뀌어도 이 파일에는 들어가지 않고 알 수도 없습니다. 'iamceo roles export' 로 새 기본 규칙을 꺼내 고친 부분을 옮기거나, 더할 규칙만 ${extraName} 로 옮기세요`);
  } else if (status.base === "stale") {
    out.push(`역할 템플릿 ${path} 은 이전 기본 규칙을 바탕으로 합니다(지금 기본 규칙 ${kind}@${roleBaseHash(kind)}). 그 뒤 바뀐 기본 규칙이 들어가지 않습니다. 'iamceo roles export' 로 꺼내 비교한 뒤 첫 줄의 기준판 표지를 새 것으로 바꾸거나, 더할 규칙만 ${extraName} 로 옮기세요`);
  } else if (status.base === "other_kind") {
    out.push(`역할 템플릿 ${path} 은 다른 역할(${status.baseKind})의 기본 규칙을 바탕으로 합니다. 'iamceo roles export' 로 꺼낸 ${kind}.example.md 에서 고치세요`);
  }
  return out;
}

/**
 * 이름 뒤 조사. 받침이 없으면 가·를·는, 있으면 이·을·은. 한글이 아닌 끝은 받침 없는 것으로 친다.
 * 0.3.1(C5, plan-reading-reanswer (3)·critic D2): 비서 모드에서 대표에게 PM 을 부르는 이름 'PM'(피엠)은 받침 있는 것으로 친다(PM이·PM을·PM은).
 * 이름이 정확히 'PM'일 때만이다('결제 PM' 같은 이름은 지금 그대로).
 */
export function josa(name: string, withFinal: "이" | "을" | "은"): string {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  const hasFinal = name === "PM" || (code >= 0 && code <= 11171 && code % 28 !== 0);
  return name + (hasFinal ? withFinal : { 이: "가", 을: "를", 은: "는" }[withFinal]);
}

const warned = new Set<string>();

/** 같은 파일의 같은 문제는 서버가 도는 동안 한 번만 로그에 남긴다. */
function warnOnce(path: string, messages: string[]): void {
  for (const message of messages) {
    const key = `${path}\0${message}`;
    if (warned.has(key)) continue;
    warned.add(key);
    console.warn(message);
  }
}

/**
 * 기본 템플릿을 고쳐 쓸 수 있게 꺼낸다. `<kind>.example.md` 는 읽히지 않고, `<kind>.md` 로 이름을 바꾸면 쓰인다.
 * 첫 줄은 기준판 표지다. 규칙을 더하기만 하려면 `<kind>.extra.md` 에 더할 글만 쓴다(기본 규칙 개선을 계속 받는다).
 */
export function exportRoles(rolesDir: string): string[] {
  mkdirSync(rolesDir, { recursive: true, mode: 0o700 });
  return KINDS.map((kind) => {
    const path = join(rolesDir, `${kind}.example.md`);
    writeFileSync(path, `${roleBaseMarker(kind)}\n${BUILT_IN[kind]}`);
    return path;
  }).sort();
}

/** 자리표시 한 줄. 값이 비면 그 줄을 지운다. appendIfMissing 이면 자리표시 없는 고친 템플릿의 끝에 붙인다. */
function placeLine(template: string, key: "SUBAGENT_EFFORT" | "MANUAL_SESSION", value: string, appendIfMissing: boolean): string {
  if (template.includes(`{{${key}}}`)) return value ? template : template.replace(new RegExp(`^[ \\t]*\\{\\{${key}\\}\\}[ \\t]*\\n?`, "gm"), "");
  return appendIfMissing && value ? `${template.trimEnd()}\n${value}\n` : template;
}

/** 제목 없이 쓴 덧붙임을 넣는 절. 그대로 이으면 기본 지침의 마지막 절(도구 응답 유실) 안의 규칙으로 읽힌다. */
export const EXTRA_RULES_HEADING = "## 이 Mac에서 더한 규칙";

/** 덧붙임 글. 제목(#)으로 시작하지 않으면 EXTRA_RULES_HEADING 아래에 둔다. */
function extraSection(extra: string): string {
  return /^#{1,6}[ \t]/.test(extra) ? extra : `${EXTRA_RULES_HEADING}\n${extra}`;
}

/** 덧붙임 파일을 읽는다. 읽지 못하면(폴더·권한 없음) 덧붙임 없이 렌더하고 로그에 한 번 남긴다. 띄우기·전달을 막지 않는다. */
function readExtra(path: string): string {
  try { return stripRoleBase(readIfExists(path) ?? "").trim(); }
  catch (error) {
    warnOnce(path, [`역할 덧붙임 ${path} 을 읽지 못해 넣지 않았습니다(${(error as NodeJS.ErrnoException).code ?? (error as Error).message}). 파일로 고치거나 지우세요`]);
    return "";
  }
}

/**
 * 0.3.0: 팀장 지침의 비서 모드 안내(parts/secretary-mode-worker.md, renderRole 의 SECRETARY_MODE)를 그 총괄 이름으로 채운 본문. 제목 줄('## 비서 모드')은 뺀다.
 * 이미 깨어 있는 팀장에게 모드가 켜졌다고 알리는 글(server/secretary.ts secretaryModeWorkerNotice)이 지침과 같은 문장을 싣게 한다.
 */
export function secretaryModeWorkerText(conductor: string, askCommit = false): string {
  const part = ROLE_PARTS["secretary-mode-worker"]!;
  return (askCommit ? withCommitAsked(part) : part).replace(/^## [^\n]*\n/, "").replace(/\{\{CONDUCTOR\}\}/g, conductor).trim();
}

/** 0.3.5: 위 안내 가운데 'PM 에게 직접 글을 보내지 않는다' 한 줄. PM 이 직접 글을 거절하기 시작한 것을 이미 깨어 있는 팀장에게 알릴 때 쓴다(지침과 같은 문장). */
export function pmDirectText(): string {
  const line = ROLE_PARTS["secretary-mode-worker"]!.split("\n").find((text) => text.startsWith("- PM에게는 `SendMessage`로"));
  if (!line) throw new Error("secretary-mode-worker.md 에 PM 직접 글 줄이 없습니다");
  return line;
}

/**
 * 역할 지침을 만든다(spec §8).
 * - `<rolesDir>/<kind>.md` 가 있으면 기본 규칙 대신 그것을 쓴다(통째 교체). 기준판 표지 줄은 지우고, 표지가 없거나 옛것이면 로그에 경고한다.
 * - `<rolesDir>/<kind>.extra.md` 가 있으면 맨 끝에 덧붙인다(사용자 덧붙임, 기본으로 권하는 방식). 제목 없이 쓴 덧붙임은
 *   '## 이 Mac에서 더한 규칙' 절 아래에 둔다. 읽지 못하면 덧붙임 없이 만든다(로그에 남기고 점검표에 알린다).
 * - 보고 언어 줄은 기본 규칙(또는 통째 교체 파일) 끝, 덧붙임 앞에 온다. 그 줄의 '위의 한국어 요구 규칙은 대체된다'가
 *   대표가 일부러 더한 규칙까지 덮지 않게, 덧붙임이 마지막 말이 된다. 값 안의 {{...}} 는 다시 치환하지 않는다.
 * - 0.2.7 묶음 5: 이 프로젝트의 대표 상시 규칙(vars.OWNER_RULES)은 보고 언어 줄 뒤, 덧붙임 앞에 '## 대표 상시 규칙' 절로 온다.
 * - 0.3.0(S9·S10): 비서·PM('pm' 템플릿)은 같은 기록을 지침 맨 앞의 '## 대표 결정 기록' 절로 받고 끝의 상시 규칙 절은 없다.
 *   비서 모드가 켜진 프로젝트의 팀장(vars.SECRETARY_MODE)은 기본 규칙 끝에 비서 모드 안내가 붙는다. 그 밖의 지침은 그대로다.
 * - 0.3.1: PM·모드가 켜진 팀장은 approval-wording 의 id 줄이 빠지고(withoutApprovalIdLine), 모드가 켜진 팀장의 상시 규칙 절은 결정에 '[결정]'이 붙는다.
 *   모드를 끈 프로젝트(SECRETARY_MODE 없음)의 conductor/worker/root 지침은 글자 그대로다(tests/w3-m-roles.test.ts).
 */
export function renderRole(kind: RoleKey, vars: RoleVars, rolesDir?: string): string {
  const customPath = rolesDir ? join(rolesDir, `${kind}.md`) : null;
  const custom = customPath ? readIfExists(customPath) : null;
  if (customPath && custom !== null) warnOnce(customPath, replacementWarnings(kind, replacementStatus(kind, customPath, custom)));
  const ownExtra = rolesDir ? join(rolesDir, `${kind}.extra.md`) : null;
  // 0.4.0: 총괄에게 더해 둔 규칙이 PM 이 되면서 말없이 빠지지 않게 한다. pm.extra.md 를 두었으면(비었어도) 그것만 읽는다.
  const extraPath = ownExtra && vars.LEAD_EXTRA && kind === "pm" && !existsSync(ownExtra) ? join(rolesDir!, "conductor.extra.md") : ownExtra;
  const extra = extraPath ? readExtra(extraPath) : "";

  const rule = vars.SUBAGENT_EFFORT ?? "";
  const manual = vars.MANUAL ? manualSession.replace(/\n+$/, "") : "";
  // 줄이 통째로 자리표시면 비었을 때 빈 줄을 남기지 않는다. 고쳐 쓴 템플릿에 자리표시가 없어도 effort 규칙은 빠지지 않게 끝에 붙인다.
  // wait 안내는 고쳐 쓴 템플릿에 자리표시가 있을 때만 넣는다(옛 템플릿에는 그 글이 이미 들어 있다).
  let template = custom !== null ? stripRoleBase(custom) : BUILT_IN[kind];
  template = placeLine(template, "SUBAGENT_EFFORT", rule, true);
  template = placeLine(template, "MANUAL_SESSION", manual, false);

  if (vars.RECALL && kind === "secretary") template = withRecallWording(template, custom === null);

  const values: Record<string, string> = { PROJECT: vars.PROJECT, NAME: vars.NAME, ROLE: vars.ROLE, CONDUCTOR: vars.CONDUCTOR, SUBAGENT_EFFORT: rule, MANUAL_SESSION: manual };
  const fill = (text: string) => text.replace(/\{\{(PROJECT|NAME|ROLE|CONDUCTOR|SUBAGENT_EFFORT|MANUAL_SESSION)\}\}/g, (_, key: string) => values[key] ?? "");
  let rendered = fill(template);
  const secretaryWorker = !!vars.SECRETARY_MODE && kind === "worker";
  // 0.3.1(C5): PM·모드가 켜진 프로젝트의 팀장은 approval-wording 의 '카드 id를 함께 적는다' 줄을 받지 않는다(번호는 칸으로만 잇는다).
  if (kind === "pm" || secretaryWorker) rendered = withoutApprovalIdLine(rendered);
  // 0.3.0: 비서 모드가 켜진 프로젝트의 팀장에게만 붙는 안내(비서가 대표 말로 옮긴 결재 답 읽는 법). 기본 규칙 끝, 보고 언어 줄 앞.
  // 0.3.1: 같은 조각에 D5(맡긴 일의 커밋은 승인 없이)·브랜치를 바꾸지 않기·되돌린 결과물·본문에 번호를 쓰지 않기를 더했다.
  if (secretaryWorker) rendered = `${rendered.trimEnd()}\n\n${fill(ROLE_PARTS["secretary-mode-worker"]!.trimEnd())}\n`;
  // 0.4.0: 커밋도 승인받는 프로젝트. 작업본 조각을 붙이기 앞이라 제 작업본 안의 커밋은 그대로 허락된다.
  if (vars.ASK_COMMIT && (kind === "pm" || secretaryWorker)) rendered = withCommitAsked(rendered);
  // 0.3.0(R0): 팀장별 작업본 조각. 비서 모드 조각 뒤, 보고 언어 줄 앞. 비서·본사 AI·끈 프로젝트의 공용 세션에는 값이 없어 붙지 않는다.
  const worktree = worktreeRulesText(kind, vars);
  if (worktree) rendered = `${rendered.trimEnd()}\n\n${worktree}\n`;
  // 0.3.5: 자동 검사 조각. 작업본 조각 뒤, 보고 언어 줄 앞.
  if (vars.CHECKS && (kind === "worker" || kind === "pm")) rendered = `${rendered.trimEnd()}\n\n${ROLE_PARTS[kind === "pm" ? "checks-pm" : "checks-worker"]!.trimEnd()}\n`;
  // 0.4.0: 켜진 새 기능의 조각. 자동 검사 조각 뒤, 보고 언어 줄 앞.
  const flow = flowPartsText(kind, vars.FLOW?.interject && !vars.INTERJECT_CODE ? { ...vars.FLOW, interject: false } : vars.FLOW).replaceAll("{{INTERJECT_CODE}}", vars.INTERJECT_CODE ?? "").replaceAll("{{WEB_BROWSER}}", () => vars.WEB_BROWSER ?? "");
  if (flow) rendered = `${rendered.trimEnd()}\n\n${flow}\n`;
  // 0.4.0: 본사 비서의 말하는 법. 예약 도구가 없는 서버면 예약 줄을 뺀다.
  if (vars.HQ_SECRETARY && kind === "root") rendered = `${rendered.trimEnd()}\n\n${hqSecretary.trimEnd().split("\n").filter((line) => vars.SCHEDULE || !line.includes("`schedule`")).join("\n")}\n`;
  if (vars.SCHEDULE && kind === "secretary") rendered = `${rendered.trimEnd()}\n\n${secretarySchedule.trimEnd().replace("{{SCHEDULE_EXAMPLE}}", () => SCHEDULE_CREATE_EXAMPLE)}${vars.PROMISES ? `\n${PROMISE_RULE}` : ""}\n`;
  // 0.4.0: 바꾼 이름. 템플릿의 '대표님' 줄은 그대로 두고 이 조각이 앞선다.
  if (vars.OWNER_ADDRESS) rendered = `${rendered.trimEnd()}\n\n${ownerAddressRule(vars.OWNER_ADDRESS)}\n`;
  // 기억이 켜졌으면 바꾼 말투는 이 프로젝트의 결정이 아니라 대표에 대한 기억에 남긴다(아래 조각과 같은 말).
  if (vars.OWNER_MEMORY && kind === "secretary") rendered = rendered.replace("(바꾸라고 하면 `rule`로 남기고 따른다)", "(바꾸라고 하면 `remember`로 남기고 따른다)");
  if (vars.OWNER_MEMORY && (kind === "secretary" || kind === "root")) rendered = `${rendered.trimEnd()}\n\n${memoryPart(vars.OWNER_MEMORY.items, vars.OWNER_MEMORY.notes)}\n`;
  if (vars.REPORT_LANGUAGE === "en") rendered = `${rendered.trimEnd()}\n\n${ENGLISH_REPORT_RULE}\n`;
  if (FRONT_DECISIONS.has(kind)) {
    // 0.3.0(S9): 비서·PM 은 대표 결정 기록을 지침 맨 앞 절로 받는다(상시 규칙 절은 따로 붙이지 않는다). 자리표시를 다시 치환하지 않는다.
    const front = ownerDecisionsSection(vars.OWNER_RULES ?? [], vars.REPORT_LANGUAGE);
    if (front) rendered = `${front}\n\n${rendered}`;
  } else {
    // 0.2.7 묶음 5: 대표 상시 규칙은 보고 언어 줄 뒤(그 줄이 덮지 않게), 이 Mac 의 덧붙임 앞(대표가 손수 쓴 덧붙임이 마지막 말). 자리표시를 다시 치환하지 않는다.
    // 0.3.1(T13): 모드가 켜진 프로젝트의 팀장에게는 이번 일에서 정한 결정에 '[결정]' 꼬리표를 붙인다(늘 지킬 규칙과 가른다). 그 밖은 지금 글자 그대로.
    const owner = ownerRulesSection(vars.OWNER_RULES ?? [], vars.REPORT_LANGUAGE, { kinds: secretaryWorker });
    if (owner) rendered = `${rendered.trimEnd()}\n\n${owner}\n`;
  }
  if (extra) rendered = `${rendered.trimEnd()}\n\n${fill(extraSection(extra))}\n`;
  return rendered;
}
