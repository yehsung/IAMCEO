// 직원 쪽 업무 흐름(H): MCP 도구, 지시(team_assign), 보고(post), ask, 결재 닫기·할 일 정리, 직접 띄운 CLI 의 수신함과 대기.
// orchestrator.ts 에서 옮겨 왔다(동작은 그대로다). 원본을 저장소에 쓰고 전달 의도를 줄 세운 뒤 펌프를 민다.
// 턴 상태는 Orchestrator 의 것을 TurnContext 로만 읽고 쓴다. 세션 수명·펌프는 Orchestrator 가 맡고, 여기서는 포트로만 부른다.
import { createHash } from "node:crypto";
import type { AgentOperationContext, ManualInboxAckRequest, ManualInboxAckResult, ManualInboxBatch } from "../../shared/operations.ts";
import type { Attachment, Decision, DecisionCloseFollowUp, DecisionCloseKind, DecisionOption, Delivery, Member, Message, MessageKind, MessageMemory, Project, Todo, TodoOutcome, WorkItem, WorkSec } from "../../shared/types.ts";
import { attachmentLines, formatAnswer, formatAnswerFor, formatInstruction, formatReport, formatSystem, isTidy, normalizeQuote, normalizeSpace, QUOTE_SCAN_PAGES, quotedInline, quoteMatches, quoteNeedsContext, type QuoteSource, type VerifiedQuote } from "../delivery-text.ts";
import type { AgentToolDef, AgentToolResult, AskWaitResult } from "../orchestrator-api.ts";
import type { AgentToolsImpl, Orchestrator, UrgentOutcome, UrgentStop, UrgentWaitReason } from "../orchestrator.ts";
import { josa } from "../roles.ts";
import type { ReportReferences } from "../service-contracts.ts";
import { ApiError, type NewDelivery, type Store } from "../store.ts";
import { itemAnswerFiles, saidOverFile } from "../viewed-file.ts";
import { textRef, type ServerTextRef } from "../../shared/server-text.ts";
import { settlesRisky } from "../risky-consent.ts";
import { BY_ITEM, formatItemsAnswer, itemAnswerText, itemsChangeTail, ownerItemAnswers, parseItems, partialAnswerOf, RISKY_DECISION, type NewDecisionItem } from "../decision-items.ts";
import { talksAsSecretary } from "../hq-secretary.ts";
import { serverCards } from "../server-cards.ts";
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { noteTeamBlock, stillBlocked } from "./request-blocks.ts";
import { heldAnswerLine, heldWork } from "./request-hold.ts";
import { checkAssignRequest, linkAssignment, linkSecretaryReply, noteTeamReport, secretaryWords, teamFacing, unresolvedReportLine } from "./secretary.ts";
import { isPm, stripInternalIds } from "../secretary.ts";
import { isSecretaryAnswer, memoryForAnswer, newsLinks, replyTarget, secretaryAnswerText, turnDeliveries, turnStartAt } from "../secretary-conversation.ts";
import { assignedText, assignItemNotes, assignItems, checkPost, type ItemArg, type ItemPlan, type ItemResultInput, itemsForInstruction, openMemoItems, planItems, savePostAnswers } from "./checks.ts";
import { ownerWrote } from "../review-notes.ts";
import { withoutAskedSecret } from "../owner-asks.ts";
import { markOwnerMemory } from "../owner-memory.ts";
import { attachSources, takeKeys } from "../recall.ts";
import { openers } from "../openers.ts";
import { ownerMessageSource, withoutScheduled } from "../schedule-consent.ts";
import { checkAskLater, ownerTextAsk, type OwnerTextArg, reviewPostText, saveTextReview } from "./text-checks.ts";
import { provisionalBook, type ProvisionalAsk } from "../provisional-book.ts";
import { waits, type SavedAssign, type SelfWaitArgs } from "../waits.ts";
import { doneReportLine, doneSnapshot, doneUncommittedNote, recordDone } from "./worktree-merge.ts";

/** 보기만 하는 도구. 다시 불러도 바뀌는 것이 없어 영수증을 남기지 않는다(A-9). 쓰는 도구를 넣으면 재시도가 두 번 실행된다. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["board", "roster", "work_list", "project_list", "requests"]);

export interface AssignInput {
  text: string;
  userQuote?: string;
  parallel?: boolean;
  urgent?: boolean;
  /** 대표 메시지의 첨부 id. 그 직원 폴더로 이어 경로를 알린다. */
  attachmentIds?: string[];
  /**
   * 0.3.0(S4): 이 지시를 이을 비서 요청(#rq_…). 비서 모드의 PM 만 준다. 주지 않으면 PM 의 지금 턴에 실린 요청(하나든 여럿이든 모두)에 잇는다.
   * 이 프로젝트의 끝나지 않은 요청이어야 한다(request_not_found 404·request_closed 409, PM 이 아니면 pm_only 403).
   */
  requestId?: string | null;
  /** 0.3.5: 이 지시가 맡는 항목(비서 모드의 PM 만). 대표 글에서 새로 나누거나 이미 나눈 항목을 고른다. 꺼졌으면 보지 않는다. */
  items?: readonly ItemArg[];
  /** 0.5.1: 적어 둔 지시를 때가 돼 넣는다(server/waits.ts). 지시를 적는 거래 안에서 부른다. PM 의 지금 턴은 이 지시와 상관없으니 그 턴의 요청이나 배정 확인에 잇지 않는다. */
  queued?: (deliveryId: string) => void;
}

export interface AssignResult {
  delivery: Delivery;
  /** 앞에 일이 있어 기다리면 대기열 위치(1부터), 곧바로 들어가면 0. */
  position: number;
  verified: boolean | null;
  /** 맞았지만 버튼 글·짧은 글이라 '문맥 확인 필요'로 나갔다. */
  needsContext: boolean;
  /** 0.4.0: 인용한 대표 글이 허락이 아니다(되풀이로 들어온 예약, 비서의 브리핑·제안에 한 맞장구 등). 그 밖에는 없다. */
  limited?: true;
  /** 0.2.7 묶음 1: 급한 지시를 일하는 중인 팀장에게 줄 때 서버가 한 일('하던 턴 멈추고 넣기' 또는 기다림과 그 까닭). 그 밖에는 없다. */
  urgent?: UrgentOutcome;
  /** 0.2.7 묶음 1: 받는 팀장이 지금 하던 일을 시작한 때(일하는 중이라 기다릴 때만). */
  busySince?: string | null;
  /**
   * 0.2.7 배포 전 확인(real-cli P1·P2): 받는 팀장의 턴은 끝났지만 Codex 가 띄운 백그라운드 프로그램(이 수)이 남아 이 지시가 기다린다.
   * 그 프로그램이 끝나거나 터미널에서 /stop 으로 닫아야 들어간다(IAMCEO 는 끄지 않는다). 그 밖에는 없다.
   */
  backgroundPrograms?: number;
  /** 0.3.0(S4): 이 지시를 이은 비서 요청 id. 이은 것이 없으면 없다. */
  requestIds?: string[];
  /** 0.3.5: 맡긴 항목과 아직 나누지 않은 말(PM 에게 주는 도구 답의 끝 줄). 말할 것이 없으면 없다. */
  itemNotes?: string[];
}

export interface PostInput {
  kind: Extract<MessageKind, "완료" | "진행" | "막힘" | "알림" | "질문">;
  title: string;
  body?: string;
  fileIds?: string[];
  decisionId?: string | null;
  group?: string | null;
  correctsMessageId?: string | null;
  supersedes?: string | null;
  /** 0.3.1(R5): 비서 글의 빠른 답 단추(2~3개, 각 20자 이하. 검사는 도구 스키마). 비서(모드 켜짐)의 말에만 싣는다. */
  choices?: string[] | null;
  /** 0.3.5: 맡은 항목의 답(팀장). */
  results?: readonly ItemResultInput[];
  /** 0.5.1: 막힘이면 막힌 항목의 번호(팀장). */
  blockedItems?: readonly string[];
  /** 0.3.5: 대표가 바꾸라고 한 말(지킬 글의 조각마다). */
  ownerWords?: readonly { piece: string; quote: string }[];
  /** 0.4.0: 비서 답의 근거인 지난 기록의 열쇠(recall 이 이번 턴에 준 것만 붙는다). */
  sources?: readonly string[];
  /** 0.5.1: 기다리느라 턴을 끝낼 때의 까닭과 때(팀장). */
  wait?: SelfWaitArgs;
}

export interface AskInput {
  title: string;
  detail?: string;
  options?: DecisionOption[];
  rec?: string | null;
  group?: string | null;
  fileId?: string | null;
  images?: Attachment[];
  /** 0.3.5 목록 결재: 카드 한 장에 담을 항목(2~12개). */
  items?: NewDecisionItem[];
  /** 0.2.7 묶음 4(D3-5): 이 카드가 대신할 자기 열린 카드. 같은 트랜잭션에서 그 카드를 '대체됨'(obsolete)으로 닫고 서로 잇는다. */
  replaces?: string | null;
  /** 0.4.0: 고르면 대표 글의 어느 조각을 자료의 글대로 둘지(자동 검사). */
  ownerText?: OwnerTextArg[];
  /** 0.4.0(S2): 답이 없으면 추천안으로 먼저 해도 되는 일인가와 되돌리는 방법. */
  provisional?: ProvisionalAsk;
}

/** 0.2.7 묶음 4: detail 이 자기 열린 카드를 대신한다고 쓰고 replaces 를 주지 않았을 때 알린다(점검 D3-5: 옛 카드가 열린 채 남았다). */
const REPLACE_WORDS = /대신|대체|바꿔|갈음|새 카드|다시 여쭙|replac|supersed/i;

// 0.2.7(D3-3): 지금 카드를 올리라는 것과, 걸린 문장이 나중의 예고·남의 카드·이미 받은 결정이면 아무것도 하지 말라는 것을 함께 말한다.
// 예전 글('필요 없으면 보고를 정정하라')은 맞는 문장을 지우거나 거의 같은 보고를 1분 안에 다시 올리게 했다(0.2.6 뒤 감지 16번 중 정정만 14번).
const APPROVAL_CARD_INSTRUCTION = "보고에 대표 승인·결정을 지금 구하는 문장이 있는데 열린 결재 카드가 없다. 지금 정할 일이면 ask 로 카드를 올려라. 승인이 필요 없는데 잘못 썼으면 그 문장만 정정하라. 나중에 물을 예고·조건부 안내·다른 팀장의 카드·이미 받은 결정을 말한 것이면 아무것도 하지 마라(보고를 다시 올리지 않는다).";

// 승인 뒤에 오는 말 가운데 지금 승인을 구하거나 기다린다는 것(뒤·후·전은 '승인 뒤 진행'처럼 아직 받지 않은 승인을 전제한다).
const APPROVAL_PENDING = /(?:승인|허락|결재)(?:을|를|이|가|은|는)?\s*(?:뒤|후|전|대기|필요|요청|받아야|받으면|받고|받은\s*(?:뒤|후)|받기\s*전|부탁|올려야|올릴)/;
const OWNER_PENDING = /대표(?:님)?(?:의)?\s*(?:확인|결정)(?:을|를|이|가|은|는)?\s*(?:필요|대기|기다|요청|뒤|후|전|받아야|받으면|받고|부탁|바랍니다|해\s*주)/;
/** 대표에게 묻는 말(여쭙다)과 대표에게 고르라고 청하는 말. 이것만 '언제·누가' 묻는지(조건·나중·다른 팀장)를 본다. */
const ASK_VERB = /여쭙|여쭘|여쭈|여쭤|여쭐|(?:정해|골라|결정해|승인해|허락해)\s*주(?:시면|세요|십시오)/g;
/** 낱말 끝의 '면'이 조건(-면·-으면·-려면·-다면)이 아니라 이름씨인 것. 이 앞의 '면'은 조건으로 보지 않는다. */
const NOUN_MYEON = /(?:화|장|측|전|정|표|방|단|국|평|서|당|직|체|안|반|수|후|앞|뒷|윗|옆|겉|양|외|대|도)면$/;
/** 물음이 지금이 아니라 나중·조건부라는 표지(물음 동사 앞, 같은 문장 안). 부사(LATER)와 때·뒤·후·다음·날(TEMPORAL)은 따로 본다. */
const DEFERRED = [
  /경우/,
  /는\s*대로(?=[\s,]|$)/,
  /거든(?=[\s,]|$)/,
  /는\s*것(?:은|이면)(?=[\s,]|$)/,
];
/** 물음을 나중으로 미루는 부사. */
const LATER = /^(?:다시|따로|나중에?|추후|그때|이때|그날|만약|만일|혹시)$/;
/** 절을 끝내는 이음 꼴(없어서·끝나서·하고·보며·했는데·되도록). 이 앞의 부사는 그 절의 것이지 물음 동사의 것이 아니다. */
const CONNECTIVE = /(?:[가-힣]서|[가-힣]고|며|면서|니까|는데|은데|지만|도록|려고)$/;
/** '서'·'고'로 끝나는 이름씨(문서·순서·보고서, 광고·보고 …)와 조사 '에서'·'로서'는 이음 꼴이 아니다. */
const NOUN_GO = /(?:문|순|획|명|약|각|부|청|관|무|증|의|도|고|에|로)서$|(?:광|보|참|재|신|경|최|창|원|사|공|금|등|제|휴|선|예)고$/;
/** 때·뒤·후·이후·다음·날(+에·엔·에는·부터·만 …). PLACE_TIME: 그 말이 묻는 때·곳을 꾸미는 조사(다음 카드에서, 점검 뒤에). */
const TEMPORAL = /^(?:뒤|후|이후|다음|날|때)(?:에|엔|에는|에도|부터|는|만|도|까지|마다)?$/;
const PLACE_TIME = /(?:에|엔|에는|에도|에서|부터)$/;
/**
 * '…전에'·'…와 함께' 는 앞으로 물을 예고(여쭙겠습니다)에서만 나중이다. '내기 전에 방향부터 여쭙니다'는 지금 묻는 말이고,
 * '적용 보고와 함께 카드로 여쭙겠습니다'는 아직 오지 않은 보고와 함께 물을 예고다.
 */
const BEFORE = /(?:^|\s)(?:\S*기\s*)?전(?:에|엔|에는)?(?=[\s,(]|$)|(?:와|과)\s*함께(?=[\s,]|$)/;
const FUTURE_ASK = /^(?:여쭙|여쭤|여쭈)\S*?(?:\s*보)?겠|^여쭐/;
/** 물음 내용 절을 여는 물음 낱말(어떤 색이면 좋을지, 어느 것으로 할지). */
const WH_WORD = /(?:^|\s)(?:어떤|어느|무슨|무엇|뭘|뭐|언제|어디|누가|누구|얼마|몇|왜|어떻게)/;
/** 다른 팀장 이름 바로 뒤에 와도 그 이름이 여전히 묻는 이인 부사(오늘 끝나서 → '끝나서'가 그 이름의 풀이말). */
const ADVERB = /^(?:오늘|어제|내일|방금|지금|곧|이미|벌써|아직|다|모두|먼저|따로|직접|바로|다시|함께|같이|이어서|대신)$/;

/** 한글 글자의 받침 번호(없으면 0, ㄴ=4, ㄹ=8). 한글이 아니면 -1. */
function jong(ch: string | undefined): number {
  const code = ch ? ch.charCodeAt(0) - 0xac00 : -1;
  return code >= 0 && code < 11172 ? code % 28 : -1;
}
/** 꾸밈 꼴(끝난·만든·할·올리는)로 끝나는 낱말인가: 뒤에 오는 때·뒤·후·날이 '…한 뒤에'라는 절이 된다. */
function modifier(word: string | undefined): boolean {
  if (!word) return false;
  if (/^(?:그|이|저|그런|이런)$/.test(word)) return true;
  const last = word.at(-1);
  return jong(last) === 4 || jong(last) === 8;
}
/** 물음 내용 절의 끝 낱말(올릴지·넣을지·하는지·무엇인지): ㄹ 받침 글자 또는 는·은·인·던·건 뒤의 '지'(+는·를·도·만·가). */
function contentEnd(word: string): boolean {
  const m = /([가-힣])지(?:는|를|도|만|가)?$/.exec(word);
  return !!m && (jong(m[1]) === 8 || "는은인던건".includes(m[1]!));
}

/** 낱말로 나누고 앞뒤 꾸밈 글자(**, -, 괄호, 따옴표 …)를 뗀다. */
function wordsOf(text: string): string[] {
  return text.split(/[\s,()]+/).map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
}

/**
 * 물음 동사 앞(scope, 물음 내용 절을 뺀 것)에 그 물음을 나중·조건부로 미루는 표지가 있는가. before 는 빼기 전의 물음 동사 앞 글.
 * strong(앞으로 물을 예고 '여쭙겠습니다'): 때·뒤·후·다음·날·다시·따로가 어디 있든 나중이다(0.2.7 첫 판의 기준 그대로).
 * 지금 묻는 현재형('여쭙니다', '골라 주세요')에서는 표지를 약하게 본다(검토 지적):
 * - 때·뒤·후·날·다음: '…한 뒤', '할 때', '그 다음', '뒤에'처럼 절·부사로 쓰이면 나중이다. 이름씨에 붙은 때·뒤·후·날('출시 후', '회의 때')은
 *   뒤에 물음 내용 낱말(…할지)이 오면 그 내용이고('출시 후 가격을 올릴지'), 아니면 나중이다('점검 뒤 카드로 여쭙니다'). 꾸미는 '다음'은 '다음 카드에서',
 *   '다음 판에서'처럼 묻는 곳·때를 꾸밀 때만 나중이다('다음 판에 넣을지', '다음 교대 시각은'은 내용).
 * - 다시·따로 같은 부사: 마지막 절(이음 꼴·물음 내용 낱말 뒤)에 있을 때만('다시 켤지는'의 '다시'는 켜는 것, '따로 말씀하신 적이 없어서'의
 *   '따로'는 말씀의 것).
 */
function deferred(scope: string, before: string, strong: boolean): boolean {
  const words = wordsOf(scope);
  // 조건의 '면': 낱말 끝의 '면'(…하면, 있으면, 원인이면, 바꾸려면). 화면·장면 같은 이름씨는 뺀다.
  if (words.some(word => /면$/.test(word) && !NOUN_MYEON.test(word))) return true;
  if (DEFERRED.some(re => re.test(scope))) return true;
  // 지금 묻는 말에서는 마지막 절(이음 꼴·물음 내용 낱말 뒤)의 부사만 묻는 때를 꾸민다. '다시 켤지는 카드로 여쭙니다'의 '다시'는 켜는 것,
  // '따로 말씀하신 적이 없어서 여쭙니다'의 '따로'는 말씀의 것이다. 앞으로 물을 예고는 어디 있든 나중이다.
  const tail = strong ? 0 : words.reduce((at, word, i) => contentEnd(word) || (CONNECTIVE.test(word) && !NOUN_GO.test(word)) ? i + 1 : at, 0);
  if (words.some((word, i) => i >= tail && LATER.test(word))) return true;
  const all = wordsOf(before);
  const contentAfter = (i: number) => all.slice(i + 1).some(contentEnd);
  return all.some((word, i) => {
    // 붙여 쓴 '때'(할때·회의때)는 떼어 본다. '때문'은 까닭이다.
    const attached = /^(.+?)(때(?:에|엔|에는|에도|부터|는|만|도|까지|마다)?)$/.exec(word);
    const [prev, marker] = TEMPORAL.test(word) ? [all[i - 1], word] : attached && !/때문/.test(word) && !LATER.test(word) ? [attached[1]!, attached[2]!] : [null, null];
    if (!marker) return false;
    if (strong || PLACE_TIME.test(marker.slice(marker.startsWith("이후") || marker.startsWith("다음") ? 2 : 1)) || modifier(prev ?? undefined)) return true;
    if (marker.startsWith("다음")) return !contentAfter(i) && all.slice(i + 1, i + 3).some(next => PLACE_TIME.test(next));
    return !contentAfter(i);
  });
}

/**
 * 지금 대표 승인·결정을 구하는 문장 조각(쉼표로 나눈 절)들(0.2.7 D3-3). 단어만으로 막지 않는다. 앞으로 받을 판단과 이미 받은 판단·불필요·CLI
 * 승인을 구분하고, 다음은 걸지 않는다: 인용(따옴표 안·> 줄·코드), 부정('승인이 필요한 일은 없습니다', '필요한 건 없습니다'), 이미 물음
 * ('카드로 여쭤 두었습니다', '여쭙게 했습니다'), 바깥 심사의 승인(스토어·플랫폼 검토), 조건·나중의 물음('~면 여쭙겠습니다', '다시/따로 여쭙겠습니다',
 * '올리는 날 여쭙겠습니다'), 다른 팀장이 묻거나 다른 팀장에게 하는 말('디자인 2가 카드로 여쭙습니다', '총괄에게: … 정해 주시면').
 * others: 이 프로젝트의 다른 팀장 이름.
 */
export function approvalRequests(text: string, others: readonly string[] = []): string[] {
  const prose = text.replace(/```[^]*?```|~~~[^]*?~~~/g, "").replace(/^\s*>.*$/gm, "")
    // 따옴표 안은 앞 글·남의 말의 인용이다(정정 글이 "'다시 여쭙겠습니다'라고 쓴 줄을 뺐습니다"로 다시 걸렸다).
    .replace(/'[^'\n]{0,160}'|"[^"\n]{0,160}"|‘[^’\n]{0,160}’|“[^”\n]{0,160}”|「[^」\n]{0,160}」|『[^』\n]{0,160}』/g, " ");
  const names = others.map(name => name.trim()).filter(name => name.length >= 2).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // 받는 이(에게·께·한테)로 쓴 다른 팀장: 그 사람에게 하는 말이다.
  const toOther = names.length ? new RegExp(`(?:${names.join("|")})\\s*(?:에게|께|한테)(?=[\\s,:]|$)`) : null;
  // 묻는 이(이·가·께서)로 쓴 다른 팀장. 이름이 흔한 낱말과 겹칠 수 있어('앱 빌드가 끝나서 배포할지 여쭙니다') 물음 동사 바로 앞 주어 자리만 본다.
  const askerOther = names.length ? new RegExp(`(?:${names.join("|")})\\s*(?:이|가|께서)(?=[\\s,]|$)`, "g") : null;
  // 그 이름의 풀이말이 따로 있으면('앱 빌드가 끝나서 배포할지') 묻는 이가 아니다: 이름 뒤의 첫 말(부사 건너)이 이음 꼴이거나, 이름과 물음 동사 사이에
  // 물음 내용 낱말(…할지)이 있으면 그 이름은 내용 안에 있다('디자인 2가 만든 시안을 쓸지').
  const otherAsks = (before: string) => !!askerOther && [...before.matchAll(askerOther)].some(m => {
    const between = wordsOf(before.slice(m.index! + m[0].length));
    const first = between.find(word => !ADVERB.test(word));
    return !between.some(contentEnd) && !(first && CONNECTIVE.test(first) && !NOUN_GO.test(first));
  });
  const found: string[] = [];
  // 문장 끝의 마침표만 나눈다. '1.2.34 출시를 … 여쭙겠습니다'의 판 번호에서 나누면 앞의 조건('끝나면')을 잃는다.
  for (const part of prose.split(/\n|[.!?;。](?=\s|$)|(?:하지만|그러나|지만)/)) {
    const sentence = part
      .replace(/(?:터미널|CLI|cli|명령(?:어)?|도구|실행|권한|샌드박스)\s*(?:승인|허락)(?:\s*창)?/g, "")
      .replace(/승인\s*창/g, "")
      .replace(/(?:승인|결재|허락)\s*(?:요청\s*)?(?:기능|로직|문구|테스트|시험|규칙|카드\s*UI)/g, "")
      .replace(/(?:승인|허락|결재)\s*요청(?:은|을)?\s*(?:하지\s*않|안\s*했)/g, "")
      // 바깥 심사(스토어·광고 플랫폼)의 승인은 대표 승인이 아니다. 심사 이름과 '승인' 사이의 낱말 둘까지('구글 플레이 승인', 'TestFlight 외부 테스트 승인').
      .replace(/(?:심사|검수|스토어|앱\s*스토어|App\s*Store|Play|플레이|구글|애플|메타|Google|Apple|Meta|TestFlight|테스트\s*플라이트|Console|콘솔|광고\s*검토|관리형\s*게시\S*)(?:\s+(?!대표)[^\s,]+){0,2}?\s*(?:의\s*)?(?:승인|허가)/gi, "")
      .replace(/(?:대표(?:님)?(?:의)?\s*)?(?:승인|허락|결재|확인|결정)(?:은|는|이|가|을|를)?\s*(?:불필요|필요\s*(?:없|하지\s*않)|요청하지\s*않|받지\s*않아도|(?:이미\s*)?(?:받았|받음|완료|끝났|끝남))/g, "")
      // 부정: '승인이 필요한 (다음) 단계는 없습니다', '승인이 필요한 일이 아닙니다', '필요한 건 없습니다', '승인 대기 중인 건은 없습니다'.
      .replace(/(?:대표(?:님)?(?:의)?\s*)?(?:승인|허락|결재|확인|결정)(?:이|가)?\s*(?:필요한|대기\s*중인|대기인|기다리는)\s*(?:[^,]{0,24}?(?:은|는|이|가)|건|게)\s*(?:없|아니|아닙)/g, "")
      // '따로 받을 결정은 없습니다', '결재 올릴 것은 없습니다', '대표님께 여쭐 건 없습니다'.
      .replace(/(?:(?:대표(?:님)?(?:의)?\s*)?(?:승인|허락|결재|결정|확인)(?:을|를)?\s*)?(?:정하실|정할|고르실|받으실|받을|여쭐|드릴|올릴|요청할|구할)\s*(?:결정|승인|결재|것|일|사항|건|게|카드)(?:은|는|이|가)?\s*(?:따로\s*)?(?:없|아니|아닙)/g, "")
      .replace(/(?:대표(?:님)?(?:이|께서)?\s*)?(?:승인|허락|결재|확인|결정)(?:을|를)?\s*(?:해\s*주셨|하셨|했습|했음)/g, "")
      // 이미 물었거나(여쭤 두었습니다·여쭌) 남에게 묻게 했다(여쭙게 했습니다).
      .replace(/(?:여쭙|여쭈|여쭤)(?:지\s*않|지\s*말|지\s*않아도|었|봤|\s*(?:두었|뒀|둔|놓았|놨|보았|드렸)|게\s*(?:했|하였|시켰|맡겼))|여쭌/g, "");
    let offset = 0;
    for (const clause of sentence.split(",")) {
      const start = offset;
      offset += clause.length + 1;
      if (/(?:승인|허락|결재|대표(?:님)?(?:의)?\s*(?:확인|결정))\s*(?:후|뒤).*(?:했습니다|했음|끝냈습니다|마쳤습니다)\s*$/.test(clause)
        && !/(?:필요|대기|여쭙|여쭈|여쭤)/.test(clause)) continue;
      if (APPROVAL_PENDING.test(clause) || OWNER_PENDING.test(clause) || /(?:대표(?:님)?(?:의)?\s*(?:확인|결정)|승인|허락|결재)\s*$/.test(clause)) { found.push(clause.trim()); continue; }
      for (const ask of clause.matchAll(ASK_VERB)) {
        // 다른 팀장에게 하는 말(총괄에게: … 정해 주시면)이나 다른 팀장이 묻는 말(디자인 2가 카드로 여쭙습니다)은 대표에게 지금 묻는 말이 아니다.
        if (toOther?.test(sentence) || /(?:총괄|팀장|직원)(?:님)?(?:에게|께|한테)/.test(sentence)) continue;
        const before = sentence.slice(0, start + ask.index!);
        if (otherAsks(before)) continue;
        const future = FUTURE_ASK.test(clause.slice(ask.index!));
        let scope = before;
        if (!future) {
          // 지금 묻는 말이면 물음 내용 절('어떤 색이면 좋을지', '어느 것으로 할지') 안의 표지는 묻는 때가 아니라 묻는 내용이다.
          const local = clause.slice(0, ask.index!), wh = WH_WORD.exec(local);
          if (wh) {
            const words = [...local.slice(wh.index).matchAll(/\S+/g)];
            const last = words.findLast(w => contentEnd(w[0].replace(/[^\p{L}\p{N}]+$/u, "")));
            if (last) scope = sentence.slice(0, start) + local.slice(0, wh.index) + local.slice(wh.index + last.index! + last[0].length);
          }
        }
        if (deferred(scope, before, future)) continue;
        if (future && BEFORE.test(before)) continue;
        found.push(clause.trim());
        break;
      }
    }
  }
  return found;
}

export function needsApprovalCard(text: string, others: readonly string[] = []): boolean {
  return approvalRequests(text, others).length > 0;
}

/** 총괄을 깨우는 보고 종류. 진행·알림은 깨우지 않고 다음 턴에 함께 읽힌다. */
export const WAKE_POST_KINDS = new Set<string>(["완료", "막힘", "질문"]);

/**
 * 지금 턴의 문맥. Orchestrator 가 직원별로 들고 있는 실행 상태를 그대로 넘긴다(같은 객체라 여기서 쓴 값을 턴 끝 처리가 그대로 본다).
 */
export interface TurnContext {
  /** 이번 턴에 post·ask 로 보고했다. 턴이 끝날 때 마지막 글을 자동 보고로 올리지 않는다. */
  posted: boolean;
  /** 이번 턴에 일을 맡겼다(team_assign·team_add·team_resume). 보고가 없어도 보고 보완을 요구하지 않는다. */
  delegated: boolean;
  /** 대표가 이 직원에게 직접 보낸 글로 도는 턴이다. 보고 제목에 '(직접)'을 붙인다. */
  readonly direct: boolean;
  /** 다음 지시를 병렬로 받을지. 마지막 지시가 이긴다. */
  wantParallel: boolean | null;
  /** 지금 도는 턴. 같은 턴에 올린 결재와 판 정리 확인을 여기에 적는다. */
  readonly turn: { askedDecisionIds?: Set<string>; boardReview?: { requestedRevision: number; reviewedRevision: number | null } } | null;
}

/** 직원 쪽 흐름이 Orchestrator 에서 받는 것: 원본 저장(store), 전달 의도와 펌프, 턴 문맥, 그리고 세션 상태를 묻는 몇 가지. */
export interface MemberFlowPort {
  readonly store: Store;
  /** MCP 도구 구현(agent-tools.ts)에 넘기는 Orchestrator. */
  readonly host: Orchestrator;
  /** 서버를 닫는 중이다. 새 대기를 걸지 않는다. */
  closed(): boolean;
  /** 보관 전에 칸을 끝내는 중인 프로젝트. 보관된 것처럼 다룬다. */
  archiving(projectId: string): boolean;
  pump(memberId: string): Promise<void>;
  /** 줄 세우고 곧바로 민다. */
  deliver(input: NewDelivery): Promise<Delivery>;
  /** 보관했거나 보관 중인 프로젝트면 ApiError(409). */
  requireActive(project: Project): void;
  /** 핸들이나 화면 이름으로 이 프로젝트의 직원을 찾는다. 없으면 ApiError(404). */
  requireInProject(projectId: string, memberRef: string): Member;
  turnContext(memberId: string): TurnContext;
  isBusy(member: Member): boolean;
  /** 이 직원의 실행기가 턴 중에 긴급 입력을 끼워 넣을 수 있다. */
  interjects(member: Member): boolean;
  /** 0.2.7 묶음 1: 급한 지시로 지금 '하던 턴 멈추고 넣기'를 할 수 없는 까닭(할 수 있으면 null). */
  urgentBlocker(member: Member, quote: VerifiedQuote | null): UrgentWaitReason | null;
  /**
   * 0.2.7 묶음 1: 앱의 '중단'과 같은 길로 하던 턴을 멈춘다. 멈춘 것을 확인했으면 interrupted, 멈춤 키는 보냈지만 확인하지 못했으면 unconfirmed, 보내지 못했으면 false.
   * sourceId 는 근거인 대표 글(한 번만 멈추는 표식). 0.2.7 배포 전 확인: 턴은 멈췄지만 하던 명령이 Codex 백그라운드 터미널로 남았으면 { background },
   * 멈출 턴이 없었으면(쉬는 CLI, 키를 보내지 않음) no_turn.
   */
  interruptForUrgent(member: Member, delivery: Delivery, sourceId: string): Promise<UrgentStop>;
  /** 0.2.7 배포 전 확인(real-cli P1·P2): 턴은 끝났고 Codex 가 띄운 백그라운드 프로그램 때문에만 기다리는 팀장이면 그 수, 아니면 null. */
  backgroundPrograms(member: Member): number | null;
  /** 0.2.7 묶음 1: 지금 하던 일을 시작한 때. */
  busySince(memberId: string): string | null;
  /** 턴 밖의 상태로 돌린다(답하지 않은 결재가 있으면 waiting, 없으면 idle). */
  settle(member: Member): void;
  /** waiting 인데 답하지 않은 결재가 남지 않았으면 지금 하는 대로 고친다. */
  refreshWaiting(memberId: string): void;
  /** 대표에게 Mac 알림(설정에서 켠 때만). */
  notifyInbox(title: string | ServerTextRef, body: string | ServerTextRef): void;
  /** 대표가 체크를 푼 할 일의 '아직 안 했음' 정정을 맞춘다(flows/owner.ts). */
  reconcileTodoCorrections(): void;
  /** 첨부를 그 직원의 폴더로 잇는다(flows/owner.ts). */
  attachmentsFor(member: Member, attachments: Attachment[]): Attachment[];
}

export class MemberFlows {
  private readonly store: Store;
  private agentTools: AgentToolsImpl | null;
  private askWaiters = new Map<string, Set<() => void>>();
  private inboxWaiters = new Map<string, Set<() => void>>();
  private readonly agentOperations = new Map<string, Promise<AgentToolResult>>();

  constructor(private readonly port: MemberFlowPort, agentTools: AgentToolsImpl | null) {
    this.store = port.store;
    this.agentTools = agentTools;
  }

  /** 결재 답을 기다리는 직접 띄운 CLI(askWait)를 깨운다. */
  wakeAsk(decisionId: string): void {
    this.wakeAll(this.askWaiters, decisionId);
  }

  /** 직접 띄운 CLI 의 수신함 대기(wait·manualInbox)를 깨운다. */
  wakeInbox(memberId: string): void {
    this.wakeAll(this.inboxWaiters, memberId);
  }

  /** 서버를 닫는다: 기다리는 것을 모두 풀어 준다. */
  wakeEveryone(): void {
    for (const waiters of [...this.askWaiters.values(), ...this.inboxWaiters.values()]) {
      for (const wake of waiters) wake();
    }
  }

  async listAgentTools(member: Member): Promise<AgentToolDef[]> {
    // 0.3.0: 비서 모드의 PM 인지는 저장소로 가른다(도구 목록이 다르다).
    return (await this.tools()).listAgentTools(member, this.port.host);
  }

  async handleAgentTool(member: Member, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AgentToolResult> {
    const tools = await this.tools();
    const boardRevision = name === "board" ? this.store.boardRevision(member.projectId) : null;
    const result = await tools.handleAgentTool(this.port.host, member, name, args, signal);
    if (!result.isError) {
      if (boardRevision !== null) this.noteBoardReview(member, boardRevision);
      // 0.3.0: 비서가 request 도구로 PM 에게 넘긴 것도 일을 맡긴 것이다(대표 글의 '맡김 = 답함', 보고 보완을 요구하지 않는다).
      if (["team_assign", "team_add", "team_resume", "request"].includes(name) && this.port.turnContext(member.id).turn) {
        this.port.turnContext(member.id).delegated = true;
        for (const run of this.store.listPendingExecutions().filter(run => run.memberId === member.id)) this.store.saveExecutionJournal({ ...run, reason: "awaiting_delegation", updatedAt: new Date().toISOString() });
      }
    }
    return result;
  }

  /** 영속 예약을 먼저 커밋한다. 프로세스가 죽으면 미확인 결과를 반환하며 효과를 재생하지 않는다. */
  async handleAgentOperation(member: Member, name: string, args: Record<string, unknown>, context: AgentOperationContext, signal?: AbortSignal): Promise<AgentToolResult> {
    const current = this.store.requireMember(member.id);
    if (current.projectId !== member.projectId) throw new ApiError(404, "팀원을 찾을 수 없습니다", "member_not_found");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(context.operationId)) throw new ApiError(400, "operationId가 잘못되었습니다", "invalid_operation_id");
    if (READ_ONLY_TOOLS.has(name)) {
      // 겹쳐 온 같은 부름만 하나로 묶는다. ':'는 외부 operation ID에 없어 아래 맵의 열쇠와 겹치지 않는다.
      const key = `read:${current.id}:${name}:${JSON.stringify(args)}:${context.operationId}`;
      const reading = this.agentOperations.get(key) ?? this.handleAgentTool(current, name, args, signal).finally(() => { this.agentOperations.delete(key); });
      this.agentOperations.set(key, reading);
      return reading;
    }
    if (name === "browser") return this.browserOperation(current, args, context.operationId, signal);
    let reserved = false;
    const previous = this.store.agentOperation(current.id, name, context.operationId, args, () => {
      reserved = true;
      return { text: "이 작업의 결과를 확인할 수 없습니다. 같은 작업은 자동 재실행하지 않습니다", isError: true };
    });
    const running = this.agentOperations.get(context.operationId);
    if (running) return running;
    // 동기 Store 포트의 두 불변 receipt로 예약과 비동기 결과를 나눈다.
    // ':'는 외부 operation ID에 허용하지 않아 결과 namespace와 충돌하지 않는다.
    const resultId = `agent-result:${context.operationId}`;
    if (!reserved) {
      const missing = Symbol("result_pending");
      try { return this.store.agentOperation(current.id, name, resultId, args, () => { throw missing; }); }
      catch (error) { if (error !== missing) throw error; }
      return previous;
    }
    const execution = this.handleAgentTool(current, name, args, signal).then(result =>
      this.store.agentOperation(current.id, name, resultId, args, () => result),
    ).finally(() => { this.agentOperations.delete(context.operationId); });
    this.agentOperations.set(context.operationId, execution);
    return execution;
  }

  /**
   * 0.5.0: browser 도구의 영수증. 인자에는 칸에 쓴 글이, 결과에는 로그인한 화면의 글이 있어 DB 에는 어떤 동작이었는지만 남긴다.
   * 결과는 메모리에 2분, 50개까지만 두어 연결이 끊겨 다시 온 같은 부름에 그대로 준다. 그 뒤에 온 것은 다시 하지 않고 화면을 읽으라고 답한다.
   */
  private readonly browserResults = new Map<string, { print: string; result: Promise<AgentToolResult>; at: number }>();
  private async browserOperation(member: Member, args: Record<string, unknown>, operationId: string, signal?: AbortSignal): Promise<AgentToolResult> {
    const key = `${member.id}:${operationId}`, print = createHash("sha256").update(JSON.stringify(args)).digest("base64"), was = this.browserResults.get(key);
    if (was) {
      if (was.print !== print) throw new ApiError(409, "다른 요청에 사용된 operationId입니다", "OPERATION_CONFLICT");
      return was.result;
    }
    let reserved = false;
    const action = typeof args.action === "string" ? args.action.slice(0, 20) : Array.isArray(args.steps) ? "steps" : "read";
    const kept = this.store.agentOperation(member.id, "browser", operationId, { action }, (): AgentToolResult => { reserved = true; return { text: "이 동작은 앞서 받았고 다시 하지 않았다. 화면 글은 남겨 두지 않는다. read 로 지금 화면을 확인한다" }; });
    if (!reserved) return kept;
    // 부른 쪽이 끊어도 하던 동작은 끝난다. 결과를 버리지 않게 끊는 신호를 넘기지 않고, 기다리기만 여기서 그만둔다.
    const result = this.handleAgentTool(member, "browser", args), one = { print, result, at: Date.now() };
    this.browserResults.set(key, one);
    result.catch(() => undefined).finally(() => { one.at = Date.now(); const timer = setTimeout(() => { if (this.browserResults.get(key) === one) this.browserResults.delete(key); }, 2 * 60_000); timer.unref?.(); });
    for (const old of this.browserResults.keys()) { if (this.browserResults.size <= 50) break; this.browserResults.delete(old); }
    void signal;
    return result;
  }

  /** Called at the board read boundary; completion only covers the requested revision. */
  noteBoardReview(member: Member, revision = this.store.boardRevision(member.projectId)): void {
    const turn = this.port.turnContext(member.id).turn;
    const runs = this.store.listPendingExecutions().filter(run => run.memberId === member.id);
    const tidy = runs.some(run => run.deliveryIds.some(id => { const delivery = this.store.getDelivery(id); return delivery && isTidy(delivery); }));
    const requestedRevision = turn?.boardReview?.requestedRevision ?? (tidy ? this.store.getBoardReview(member.projectId)?.requestedRevision : undefined);
    if (requestedRevision === undefined) return;
    const reviewedRevision = Math.min(requestedRevision, revision);
    if (turn?.boardReview) turn.boardReview.reviewedRevision = reviewedRevision;
    for (const run of runs) this.store.saveExecutionJournal({ ...run, reason: `board_review:${requestedRevision}:${reviewedRevision}`, updatedAt: new Date().toISOString() });
  }

  private async tools(): Promise<AgentToolsImpl> {
    // agent-tools.ts 가 Orchestrator 의 타입을 쓰므로 정적 import 로 순환시키지 않는다.
    this.agentTools ??= await import("../agent-tools.ts");
    return this.agentTools;
  }

  async askWait(member: Member, decisionId: string, timeoutMs: number, signal?: AbortSignal): Promise<AskWaitResult> {
    const ready = (): AskWaitResult | null => {
      const current = this.store.requireMember(member.id);
      const decision = this.store.requireDecision(decisionId);
      if (decision.projectId !== current.projectId || decision.memberId !== member.id) throw new ApiError(403, "자신이 올린 결재만 기다릴 수 있습니다", "decision_not_own");
      if (signal?.aborted || this.store.requireProject(member.projectId).archived || this.port.archiving(member.projectId)) return null;
      if (decision.status === "open") {
        // 0.3.5 목록 결재: 대표가 일부만 답했다. 그 답을 먼저 주고, 남은 항목의 답은 wait 로 온다(카드는 열려 있다).
        const delivery = decision.items ? this.store.listPending(member.id).find(d => partialAnswerOf(d)?.decisionId === decisionId) : undefined;
        const batch = delivery ? this.store.manualInbox(member.id, [delivery.id]) : null;
        if (!delivery || !batch?.items.some(item => item.deliveryId === delivery.id)) return null;
        this.store.acknowledgeManualInbox(member.id, batch.id);
        this.port.settle(current);
        return { done: true, text: `${delivery.text}\n${formatSystem("답하지 않은 항목은 카드에 남아 있습니다. 그 답은 wait 로 받습니다")}`, decision };
      }
      const answered = decision.status === "answered" || decision.status === "delivered";
      if (decision.status === "answered") {
        this.materializeManualAnswers(current);
        // An unacknowledged wait batch owns its items. askWait must not consume it.
        if (this.store.manualInbox(member.id, [])?.items.some(item => item.ref?.type === "decision" && item.ref.id === decisionId)) return null;
        const delivery = this.store.listPending(member.id).find(d => d.refType === "decision" && d.refId === decisionId);
        if (delivery) {
          const batch = this.store.manualInbox(member.id, [delivery.id]);
          if (!batch?.items.some(item => item.deliveryId === delivery.id)) return null;
          this.store.acknowledgeManualInbox(member.id, batch.id);
        } else this.store.setDecisionStatus(decisionId, "delivered");
      }
      const text = answered ? this.receivedAnswer(decision, current) + assignedText(this.store, current.projectId, openMemoItems(this.store, decision)) : formatSystem(`결재가 닫혔습니다${decision.closeReason ? `: ${normalizeSpace(decision.closeReason)}` : ""}. 이 질문의 답은 오지 않습니다 #${decision.id}`);
      this.port.settle(current);
      return { done: true, text, decision: this.store.requireDecision(decisionId) };
    };
    if (signal?.aborted) return { done: false };
    const now = ready();
    if (now) return now;
    await this.waitOn(this.askWaiters, decisionId, Math.min(Math.max(timeoutMs, 0), 50_000), signal);
    return ready() ?? { done: false };
  }

  private refuseOwnerDirectRepeat(target: Member, quote: VerifiedQuote | null): void {
    if (quote?.verified && quote.source) {
      const message = this.store.getMessage(quote.source.id);
      if (message?.mine && message.targetMemberId === target.id && this.store.listDeliveriesByRef("message", message.id, target.projectId).some(d =>
        d.memberId === target.id && d.kind === "user_message" &&
        ["queued", "delivering", "delivered"].includes(d.status))) {
        const reason = `대표가 이미 ${target.name}에게 직접 보낸 지시입니다(#${message.id}). 다시 보내지 마세요. 더할 일이 있으면 인용 없이 그 부분만 쓰세요.`;
        this.store.appendActivity(target.id, "system", reason);
        throw new ApiError(409, reason, "owner_direct_repeat");
      }
    }
  }

  /**
   * 총괄의 지시 한 건을 줄 세운다. team_assign 과 결재 닫기의 후속 지시가 함께 쓴다: 받는 이 이름, 지은이(거두기의 근거), 배정 안내, 비서 요청 잇기가
   * 어느 길로 와도 같다. 검사를 모두 마친 뒤 부른다. 펌프는 부르는 쪽이 한다.
   */
  private queueInstruction(target: Member, input: { text: string; quote: VerifiedQuote | null; attachments?: Attachment[]; urgent?: boolean; parallel?: boolean; by?: Member; requestId?: string | null; plan?: ItemPlan | null; waiting: boolean; queued?: AssignInput["queued"] }): { delivery: Delivery; requestIds: string[]; itemNotes: string[] } {
    // 0.2.14: 병렬은 지시마다 정한다. 넘기지 않은 지시는 병렬 없이 돈다(앞 지시의 설정을 물려받지 않는다). 아직 적용하지 않은 병렬 지시가
    // 줄에 있으면(함께 묶여 나간다) 켠 채로 둔다. 거절된 지시는 병렬 설정도 바꾸지 않는다(검사는 부르는 쪽이 먼저 한다. 적용은 펌프가 보낼 때다).
    // 12-18 check 기록: 지시 935건 중 88%가 parallel 을 넘기지 않아 켜진 상태를 물려받았고, 켜진 지 하루 넘은 상태의 일 827턴이 에이전트에 451M(7.6%)을 썼다.
    const ctx = this.port.turnContext(target.id);
    ctx.wantParallel = input.parallel === true || ctx.wantParallel === true;
    return this.store.transaction(() => {
      // 0.5.1: 대표가 미룬 일이면 던진다. PM 의 턴이 도는 중에 온 보류도 잡히게 넣는 거래 안에서 본다.
      const held = heldWork(this.store, input.by, { requestId: input.requestId, task: input.text, plan: input.plan, saved: !!input.queued }), plan = held.cleanup.length ? null : input.plan;
      // 0.3.5: 맡기는 항목을 적고 지시 끝에 [맡은 항목] 을 붙인다(항목이 없으면 지시 글은 그대로다).
      const { items, text: assigned } = itemsForInstruction(this.store, input.by, plan, input.quote?.source);
      const delivery = this.store.enqueue({
        projectId: target.projectId,
        memberId: target.id,
        kind: "instruction",
        text: [formatInstruction(target.name, input.text, input.quote), ...attachmentLines(this.port.attachmentsFor(target, input.attachments ?? []))].join("\n") + assigned + held.line,
        urgent: input.urgent,
      });
      input.queued?.(delivery.id);
      if (input.by) { this.store.setDeliveryAuthor(delivery.id, input.by.id); if (!input.queued) this.store.noteDelegation(input.by.id, delivery, input.waiting); }
      // 0.3.0(S4): 비서 모드의 PM 이 맡긴 지시를 비서 요청에 잇는다(같은 거래). 모드가 꺼졌으면 아무것도 하지 않는다.
      const requestIds = input.by && (input.requestId || !input.queued) ? linkAssignment(this.store, input.by, delivery, input.requestId, held.cleanup) : [];
      assignItems(this.store, items, delivery);
      return { delivery, requestIds, itemNotes: [...assignItemNotes(this.store, input.by, plan, items, requestIds), ...(input.by && !items.length ? stillBlocked(this.store, target) : [])] };
    });
  }

  /** 0.5.1: 지시를 넣지 않고 넣을 수 있는지만 본다(적어 둘 지시. 때가 돼서야 틀린 것을 알면 고칠 사람이 없다). */
  checkAssign(projectId: string, memberRef: string, input: SavedAssign, assignedBy: Member): void { this.prepareAssign(projectId, memberRef, input, assignedBy); }

  /** 지시를 넣기 전에 볼 것. 안 되면 던진다. */
  private prepareAssign(projectId: string, memberRef: string, input: AssignInput, assignedBy?: Member) {
    const target = this.port.requireInProject(projectId, memberRef);
    // 0.3.0(S4): 이을 비서 요청은 지시를 넣기 전에 확인한다. 0.3.1(문제 7): 취소한 요청엔 정리 지시(할 일이 '정리:')만 잇는다.
    checkAssignRequest(this.store, assignedBy, input.requestId, input.text);
    // 0.3.5: 맡길 항목도 지시를 넣기 전에 푼다(대표 글에 없는 인용이면 거절한다).
    const plan = planItems(this.store, assignedBy, input.items, input.requestId);
    heldWork(this.store, assignedBy, { requestId: input.requestId, task: input.text, plan, saved: !!input.queued });
    const source = input.userQuote?.trim() ? this.findQuoteSource(projectId, input.userQuote) : null;
    const quote = input.userQuote?.trim() ? { text: input.userQuote, verified: source !== null, source } : null;
    this.refuseOwnerDirectRepeat(target, quote);
    const attachments = (input.attachmentIds ?? []).map((id) => {
      const attachment = this.store.getAttachment(id);
      if (!attachment || !this.store.isProjectAttachment(projectId, id)) throw new ApiError(404, `이 프로젝트에서 대표가 보낸 첨부가 아닙니다: ${id}`, "attachment_not_found");
      return attachment;
    });
    return { target, plan, source, quote, attachments };
  }

  /** team_assign. member 는 핸들 또는 화면 이름. 다른 프로젝트 직원은 찾지 못한다. */
  async assign(projectId: string, memberRef: string, input: AssignInput, assignedBy?: Member): Promise<AssignResult> {
    const { target, plan, source, quote, attachments } = this.prepareAssign(projectId, memberRef, input, assignedBy);
    const project = this.store.requireProject(projectId);
    // 0.3.1(재실측 문제 16): 비서 모드·작업본을 켠 프로젝트면 저장소가 팀장의 작업 자리(.iamceo/)를 무시하게 한다(기다리지 않는다, 폴더마다 한 번. 꺼진 프로젝트는 하지 않는다).
    void (this.port.host as Partial<Orchestrator> | undefined)?.worktrees?.ensureScratchExcluded(project);
    const busy = this.port.isBusy(target);
    // 0.2.7 묶음 1(점검 D5-1): 끼워 넣을 수 없는 실행기(core)에서, 대표 원문을 실은 급한 지시는 안전할 때 하던 턴을 멈추고 넣는다('하던 턴 멈추고 넣기').
    // 그럴 수 없으면 지금처럼 그 턴이 끝나길 기다리고, 그 까닭과 기다림을 도구 응답에 그대로 싣는다(총괄이 '급히 넣었다'고 잘못 말하지 않게).
    const interjects = this.port.interjects(target);
    const blocker = input.urgent && busy && !interjects ? this.port.urgentBlocker(target, quote) : undefined;
    const stopping = blocker === null;
    // 끼워 넣을 수 없는 실행기에서는 긴급도 턴이 끝나야 나간다. 지시한 쪽에 '대기'로 알린다(하던 턴을 멈추고 넣을 때는 대기가 아니다).
    const { delivery, requestIds, itemNotes } = this.queueInstruction(target, { text: input.text, quote, attachments, urgent: input.urgent, parallel: input.parallel, by: assignedBy,
      requestId: input.requestId, plan, queued: input.queued, waiting: busy && !(input.urgent && interjects) && !stopping });
    const busySince = busy ? this.port.busySince(target.id) : null;
    let urgent: UrgentOutcome | undefined;
    if (stopping) {
      const stopped = await this.port.interruptForUrgent(target, delivery, quote!.source!.id);
      urgent = stopped === "interrupted" ? { outcome: "interrupted" } : stopped === "unconfirmed" ? { outcome: "unconfirmed", busySince }
        : stopped === "no_turn" ? { outcome: "waiting", reason: "no_turn", busySince }
        : stopped ? { outcome: "background", terminals: stopped.background } : { outcome: "waiting", reason: "interrupt_failed", busySince };
      // 멈춘 것을 확인하지 못했으면 그 턴이 멈추거나 끝나야 들어간다: 배정 기록도 '앞 일 끝나면 시작'으로 고친다(검토 뒤).
      if (assignedBy && stopped !== "interrupted") this.store.noteDelegation(assignedBy.id, delivery, true);
    } else if (blocker) urgent = { outcome: "waiting", reason: blocker, busySince };
    const position = busy && urgent?.outcome !== "interrupted" ? this.store.listPending(target.id).length : 0;
    await this.port.pump(target.id);
    // 0.2.7 배포 전 확인(real-cli P1·P2): 턴은 끝났지만 Codex 백그라운드 프로그램 때문에 기다리면 '하던 일이 끝나면'이 아니라 그 사실을 알린다.
    const programs = urgent?.outcome === "background" || this.store.requireDelivery(delivery.id).status === "delivered" ? null : this.port.backgroundPrograms(this.store.requireMember(target.id));
    return { delivery: this.store.requireDelivery(delivery.id), position, verified: quote?.verified ?? null, needsContext: quote ? quoteNeedsContext(quote) : false, ...(source?.limit ? { limited: true as const } : {}),
      ...(urgent ? { urgent } : {}), ...(busy && urgent?.outcome !== "interrupted" ? { busySince } : {}), ...(programs ? { backgroundPrograms: programs } : {}),
      ...(requestIds.length ? { requestIds } : {}), ...(itemNotes.length ? { itemNotes } : {}) };
  }

  /**
   * 인용이 이 프로젝트의 대표 메시지·결재 답에 (공백 정규화 후) 그대로 있으면 그 글. 총괄의 말은 승인이 아니다.
   * 직원에게 전문·시각·카드 제목을 함께 보내 잘린 인용이나 다른 안건의 답으로 뜻이 뒤집히지 않게 한다.
   */
  findQuoteSource(projectId: string, rawQuote: string): QuoteSource | null {
    const quote = normalizeQuote(rawQuote);
    if (!quote) return null;
    // "네" 같은 짧은 인용은 다른 글의 일부로 우연히 맞는다. 글 전체가 같아야 한다(delivery-text.ts quoteMatches).
    const matches = (source: string): boolean => quoteMatches(source, quote);
    // 0.4.0: 대표가 더는 따르지 않기로 한 답(decision-retire.ts)은 기록일 뿐 근거가 아니다.
    const done = this.store.listAllDoneDecisions(projectId), retired = new Set(done.flatMap(d => d.retiredAt ? [d.id] : []));
    for (const d of done) {
      if (retired.has(d.id)) continue;
      // 0.3.0(S7): 비서가 대표 말로 답한 카드의 버튼 글·메모는 비서가 고르고 쓴 것이다. 대표 원문은 아래 대표 글(messages)에서 맞춘다.
      if (d.answeredBy === "secretary") continue;
      const option = d.options.find((o) => o.k === d.choice);
      // 버튼 글은 대표가 보고 누른 그대로만 친다. 설명·버튼 글의 일부는 직원이 쓴 글이라 대표의 말이 아니다.
      // 0.4.0: 서버가 실행하는 카드(올리기 등)에서 한 번 누른 것은 그 대상 하나의 허락이다. 다른 일의 근거로 다시 쓰지 못하게 버튼 글만 뺀다(메모는 대표 말이다).
      if (option && option.k !== BY_ITEM && normalizeSpace(option.label) === quote && !serverCards(this.store).choiceSpent(d.id)) return { id: d.id, text: option.label, at: d.answeredAt, card: d.title };
      if (d.note && matches(d.note)) return { id: d.id, text: d.note, at: d.answeredAt };
    }
    // 0.3.5 목록 결재: 대표가 항목에서 고른 버튼 글과 메모(같은 잣대). 비서가 옮긴 항목은 ownerItemAnswers 가 뺀다.
    for (const a of ownerItemAnswers(this.store.db, projectId)) {
      if (retired.has(a.decisionId)) continue;
      if (a.label && normalizeSpace(a.label) === quote) return { id: a.decisionId, text: a.label, at: a.at, card: a.title };
      if (a.note && matches(a.note)) return { id: a.decisionId, text: a.note, at: a.at };
    }
    for (const todo of this.store.listTodos(projectId)) if (todo.done && todo.completionNote && matches(todo.completionNote)) return { id: todo.id, text: todo.completionNote, at: todo.doneAt, card: todo.title };
    const project = this.store.requireProject(projectId);
    if (project.creationGoal && matches(project.creationGoal)) return { id: project.id, text: project.creationGoal, at: project.createdAt };
    let before: string | undefined;
    // 0.2.10: 대화 쪽과 같은 범위를 읽되 글을 조립하지 않는다(전달·답 상태는 인용 대조에 쓰지 않는다). 쪽마다 전달 이력을 다시 읽어 6초까지 걸렸다.
    for (let page = 0; page < QUOTE_SCAN_PAGES; page++) {
      const messages = this.store.listMessageBodies(projectId, { before, limit: 500 });
      const found = [...messages].reverse().find((m) => m.mine && ownerWrote(this.store.db, m, matches));
      if (found) {
        const source = ownerMessageSource(this.store.db, found, quote), picked = this.pickedBy(projectId, found.id);
        return { ...source, ...picked, ...(source.limit ? { limit: source.limit } : {}) };
      }
      if (messages.length < 500) return null;
      before = messages[0]!.at;
    }
    return null;
  }

  /**
   * 0.3.1(재실측 문제 6): 비서 모드 프로젝트에서 비서가 이 대표 글을 근거로 답한 결재(들)의 '결재 「제목」에 비서가 대표 말로 답한 안: 「선택지」'. 없으면 빈 객체.
   * 'ㅇㅇ ㄱㄱ' 만 실린 팀장 지시(PM 이 그 글을 user_quote 로 실음)가 무엇을 고른 것인지 알 수 있게 formatInstruction 이 원문 칸에 싣는다. 꺼진 프로젝트는 그대로다.
   * 검토 뒤(talk-11): 안은 비서가 대표 말을 읽고 고른 것이라 '대표가 고른 안'이 아니다. 되돌리기 어려운 결재(배포·푸시·삭제·되돌리기 등)면 pickedRisky
   * (formatInstruction 이 '문맥 확인 필요' 이름표를 그대로 둔다: 비서가 안을 잘못 골랐을 때 팀장이 결재 제목을 보고 거를 수 있게).
   */
  private pickedBy(projectId: string, messageId: string): Pick<QuoteSource, "picked" | "pickedRisky" | "ended" | "limit"> {
    if (!this.store.secretaryModeOn(projectId)) return {};
    let rows: { title: string; options: string; choice: string | null; note: string | null; retired_at?: string | null }[];
    // 0.4.0: 대표가 그 답을 더는 따르지 않기로 했으면 그렇게 적는다. 이 글로 답한 것이 모두 그러면 이 글은 지금 일의 허락이 아니다.
    const ended = (row: { retired_at?: string | null }) => row.retired_at ? "(지금은 따르지 않음)" : "";
    try {
      rows = this.store.db.query("SELECT * FROM decisions WHERE project_id = ? AND answer_source_message_id = ? AND answered_by = 'secretary' AND status != 'open' ORDER BY answered_at, rowid LIMIT 3")
        .all(projectId, messageId) as typeof rows;
    } catch { return {}; }
    // 0.3.5 목록 결재: 같은 대표 글로 비서가 옮긴 항목들. 카드가 아직 열려 있어도 그 항목의 답은 정해졌다.
    const listed = (this.store.db.query("SELECT * FROM decisions WHERE project_id = ? AND items_json IS NOT NULL AND instr(items_json, ?) > 0 ORDER BY updated_at DESC, rowid LIMIT 3").all(projectId, messageId) as { title: string; items_json: string; retired_at?: string | null }[])
      .flatMap(row => (parseItems(row.items_json)?.items ?? []).filter(item => item.answer?.answeredBy === "secretary" && item.answer.sourceMessageId === messageId).map(item => ({
        line: `결재 「${quotedInline(row.title)}」의 ${item.id}번 「${quotedInline(item.title)}」에 비서가 대표 말로 답한 안: 「${quotedInline(itemAnswerText(item).slice(0, 200))}」${ended(row)}`, ended: !!row.retired_at,
        risky: !!item.irreversible || RISKY_DECISION.test(`${item.title} ${itemAnswerText(item)}`) })));
    rows = rows.filter(row => row.choice || row.note?.trim());
    const picks: { line: string; risky: boolean; ended: boolean }[] = [...listed, ...rows.map(row => {
      let label: string | null = null;
      try { label = (JSON.parse(row.options) as { k: string; label: string }[]).find(o => o.k === row.choice)?.label ?? null; } catch { /* 선택지 없음 */ }
      const chosen = label ? `「${quotedInline(label)}」` : row.note?.trim() ? `메모 「${quotedInline(normalizeSpace(row.note).slice(0, 200))}」` : null;
      return chosen ? { line: `결재 「${quotedInline(row.title)}」에 비서가 대표 말로 답한 안: ${chosen}${ended(row)}`, ended: !!row.retired_at, risky: RISKY_DECISION.test(`${row.title} ${label ?? ""}`) } : null;
    }).filter((pick): pick is { line: string; risky: boolean; ended: boolean } => !!pick)];
    return picks.length ? { picked: picks.map(pick => pick.line).join(" / "), ...(picks.some(pick => pick.risky || pick.ended) ? { pickedRisky: true } : {}),
      ...(picks.every(pick => pick.ended) ? { ended: true as const, limit: "대표가 이 글로 정한 것을 더는 따르지 않기로 했다. 지금 일의 허락이 아니다" } : {}) } : {};
  }

  /** itemNotes(0.3.5): 도구 답 끝에 붙일 항목 줄. 맡은 항목에 답이 없는 완료면 400 을 던진다(server/flows/checks.ts checkPost). */
  async recordPost(member: Member, input: PostInput): Promise<Message & { systemInstruction?: string; itemNotes?: string[] }> {
    const rt = this.port.turnContext(member.id);
    if (input.supersedes && input.correctsMessageId && input.supersedes !== input.correctsMessageId) throw new ApiError(400, "정정 대상이 서로 다릅니다", "correction_target_mismatch");
    input = { ...input, correctsMessageId: input.supersedes ?? input.correctsMessageId };
    const files = (input.fileIds ?? []).map((id) => {
      const file = this.store.getFile(id);
      if (!file || file.projectId !== member.projectId) throw new ApiError(404, `자료를 찾을 수 없습니다: ${id}`, "file_not_found");
      return file;
    });
    if (input.decisionId && this.store.getDecision(input.decisionId)?.projectId !== member.projectId) {
      throw new ApiError(404, `결재를 찾을 수 없습니다: ${input.decisionId}`, "decision_not_found");
    }
    // 거부된 호출은 보고가 아니다. 턴 마지막 글의 자동 보고를 막으면 안 된다.
    // v1 웹은 첫 자료와 본문 링크를 계속 사용한다. 전체 목록은 Message.fileIds에도 projection한다.
    const extra = files
      .slice(1)
      .map((f) => `[자료: ${f.title.replace(/[\[\]\\]/g, "\\$&")}](#/p/${encodeURIComponent(member.projectId)}/files/${encodeURIComponent(f.id)})`)
      .join("\n\n");
    if (input.correctsMessageId) {
      const previous = this.store.requireMessage(input.correctsMessageId);
      if (previous.projectId !== member.projectId || previous.memberId !== member.id || previous.mine) throw new ApiError(400, "자신이 작성한 보고만 정정할 수 있습니다", "report_not_own");
    }
    // 0.3.1(C5): 대표에게 가는 비서 글에서 내부 번호(#msg_·rq_·d_·dl_·r_·f_)를 지운다(자료 링크 줄은 서버가 붙이므로 그 앞에서). 지운 수는 비서 활동에.
    let idsRemoved = 0;
    // 0.3.1(C2·C4): 비서(모드 켜짐)의 말이면 그 턴 봉투의 마지막 대표 글(replyTo)과, 소식 한 건의 결재(decision_id 를 싣지 않았을 때)·요청 끝을 서버가 잇는다.
    // 0.4.0: 아침 브리핑을 전하는 턴의 글이면 그 브리핑. 글은 하나뿐이고 버튼과 결재 카드를 달지 않는다.
    const briefing = openers(this.store).turnBriefing(member);
    if (briefing?.messageId) throw new ApiError(409, ERROR_CODES.opener_talk_only.ko, "opener_talk_only");
    if (briefing) input = { ...input, kind: "알림", choices: [], decisionId: undefined };
    let secretaryLinks: { replyTo: string | null; decisionId?: string; requestId?: string; choices?: string[]; memory?: MessageMemory } | null = null;
    // 0.4.0: 비서가 글에 적은 기록의 열쇠도 지우고, 그 기록을 근거로 붙인다.
    let cited: string[] = [];
    if (member.kind === "secretary") {
      const head = takeKeys(this.store, member, input.title), text = takeKeys(this.store, member, input.body ?? "");
      cited = [...head.keys, ...text.keys];
      if (cited.length) input = { ...input, title: head.text.trim() || input.title, body: text.text };
      const title = secretaryWords(this.store, member.projectId, input.title), body = secretaryWords(this.store, member.projectId, input.body ?? "");
      idsRemoved = title.removed + body.removed;
      if (idsRemoved) input = { ...input, title: title.text || input.title, body: body.text };
      // 검토 뒤(talk-4): 대표에게 하는 말 없이 보고꼴·혼잣말('완료: 인사에 답하고 … 여쭤보았어요')뿐인 post 는 대표 칸에 남기지 않고 다시 쓰게 한다
      // (턴 끝 글은 secretaryAnswerText 로 거르는데 post 는 그대로 대표 칸에 kind 완료로 남았다). 찌꺼기('네')도 같다.
      if (this.store.secretaryModeOn(member.projectId) && !secretaryAnswerText(`${input.title}\n${input.body ?? ""}`, this.store.getSettings().ownerAddress)) {
        throw new ApiError(400, ERROR_CODES.secretary_post_monologue.ko, "secretary_post_monologue");
      }
      if (this.store.secretaryModeOn(member.projectId)) {
        const deliveries = turnDeliveries(this.store, member.id);
        const since = turnStartAt(this.store, member.id);
        input = { ...input, title: withoutAskedSecret(this.store, deliveries, input.title), ...(input.body ? { body: withoutAskedSecret(this.store, deliveries, input.body) } : {}) };
        // 0.3.1(R5): 빠른 답 단추와, 이 턴에 결정 기록을 남겼으면 '기록함' 칩.
        const choices = (input.choices ?? []).map(choice => choice.trim()).filter(Boolean);
        // 검토 뒤(compat-2): 옛 앱(0.2.13)은 choices 칸을 모른다. 질문 글에 고를 것이 하나도 이름으로 없으면 본문 끝에 '고를 것: …' 한 줄을 함께 남긴다
        // (지침은 질문에 이름을 넣게 한다. 이 줄은 그러지 않았을 때의 대체다).
        const asked = `${input.title}\n${input.body ?? ""}`;
        if (choices.length && !choices.some(choice => asked.includes(choice))) {
          const line = this.store.renderText(textRef("chat.secretary_choices_fallback", { choices: choices.join(" · ") }));
          input = { ...input, body: [input.body?.trim(), line].filter(Boolean).join("\n") };
        }
        const memory = memoryForAnswer(this.store, member, since);
        secretaryLinks = { replyTo: replyTarget(this.store, deliveries), ...newsLinks(this.store, member, deliveries, { decisionId: input.decisionId }, since),
          ...(choices.length ? { choices } : {}), ...(memory ? { memory } : {}) };
      }
    }
    // 0.4.0: 본사 비서의 글도 내부 번호를 지우고 어느 대표 글의 답인지 잇는다. 비서 대화의 나머지 규칙은 쓰지 않는다.
    if (member.kind === "root" && talksAsSecretary(this.store, member)) {
      const title = stripInternalIds(input.title), body = stripInternalIds(input.body ?? "");
      idsRemoved = title.removed + body.removed;
      if (idsRemoved) input = { ...input, title: title.text || input.title, body: body.text };
      secretaryLinks = { replyTo: replyTarget(this.store, turnDeliveries(this.store, member.id)) };
    }
    // 0.3.1(재실측 문제 15): 비서 모드 PM 의 글은 팀 소식 칸에 남는다. 자료 id 는 자료 이름 「…」과 칩으로, 그 밖의 내부 번호는 지운다(꺼진 프로젝트 총괄은 글자 그대로).
    let pmFileId: string | null = null;
    if (isPm(this.store, member)) {
      const shown = teamFacing(this.store, member.projectId, input.title, input.body ?? "", files[0]?.id ?? null);
      input = { ...input, title: shown.title, body: shown.body };
      pmFileId = shown.fileId;
    }
    // 0.5.1: 기다리는 까닭과 때. 틀리면 글을 남기기 전에 되묻는다.
    const waiting = input.wait ? waits(this.store).planSelf(member, input.wait) : null;
    // 0.3.5: 자료의 글을 대표가 그대로 쓰라고 준 글과 견준다(꺼졌거나 볼 것이 없으면 null). 걸린 것은 아래 checkPost 가 항목과 함께 돌려보낸다.
    const textReview = await reviewPostText(this.store, member, input);
    // 0.3.5: 맡은 항목의 답을 본다. 걸리면 여기서 던지고 아무것도 저장하지 않는다(돌려보낸 횟수는 아래 저장 거래 밖에 남는다). 꺼졌으면 null.
    const check = checkPost(this.store, member, input, textReview?.findings);
    let itemNotes: string[] = [];
    const conductor = member.kind === "worker" ? this.store.getConductor(member.projectId) : null;
    // 0.3.0(W10): 작업본 팀장의 '완료' 보고면 거래 전에 브랜치 끝(done_head)과 요약(앞섬·미커밋)을 구한다(각 상한 3초). 공용 팀장·꺼진 프로젝트는 null(지금 그대로).
    const worktrees = (this.port.host as Partial<Orchestrator> | undefined)?.worktrees;
    const done = input.kind === "완료" && worktrees ? await doneSnapshot(worktrees, this.store, member) : null;
    let systemInstruction: string | undefined;
    const { value: message, deliveries } = this.store.withDeliveryIntents(() => this.store.createMessage({
      projectId: member.projectId, memberId: member.id, who: member.name, kind: input.kind,
      title: rt.direct ? `(직접) ${input.title}` : input.title,
      body: [input.body ?? "", extra].filter(Boolean).join("\n\n"), decisionId: input.decisionId ?? secretaryLinks?.decisionId ?? null, fileId: files[0]?.id ?? pmFileId,
      ...(secretaryLinks ? { replyTo: secretaryLinks.replyTo, requestId: secretaryLinks.requestId ?? null, choices: secretaryLinks.choices ?? null, memory: secretaryLinks.memory ?? null } : {}),
    }), message => {
      this.store.noteDelegationPost(member.id, `${message.title}\n${message.body}`);
      if (briefing) openers(this.store).told(briefing, message.id);
      markOwnerMemory(this.store, member, message.id);
      attachSources(this.store, member, message.id, [...input.sources ?? [], ...cited]);
      // 0.3.1(R2·C5): 비서의 말이면 이 턴에 넘긴 요청의 답 글로 잇고(요청 카드가 이 글 아래 붙는다), 지운 내부 번호 수를 활동에 남긴다.
      if (member.kind === "secretary") {
        // 검토 뒤(flows-6): 결재 카드·소식 post 는 요청의 답 글로 잇지 않는다(요청 카드가 엉뚱한 말풍선 아래 붙었다). 뒤의 답 글이 잇는다.
        if (isSecretaryAnswer(message)) linkSecretaryReply(this.store, member, message.id);
      }
      if (idsRemoved) this.store.appendActivity(member.id, "system", textRef("activity.internal_ids_removed", { count: String(idsRemoved) }));
      this.store.saveReportReferences(member.projectId, { sourceMessageId: message.id, fileIds: files.map(file => file.id), decisionIds: input.decisionId ? [input.decisionId] : [], authoredAt: message.at, sequence: this.store.boardRevision(member.projectId), correctsMessageId: input.correctsMessageId ?? null });
      // 0.3.0: 비서에게는 ask 가 없다(대표와 말하며 결재는 decision_answer·앱으로). 결재 카드를 올리라는 안내를 하지 않는다.
      if (member.kind !== "secretary" && this.missingApprovalCard(member, input)) {
        systemInstruction = formatSystem(APPROVAL_CARD_INSTRUCTION);
        // post 응답으로 한 번만 돌려준다. 업무 입력을 enqueue하거나 직원을 깨우지 않는다.
        this.store.appendActivity(member.id, "system", systemInstruction, `approval-card:${message.id}`);
      }
      // 0.3.0(S4): 비서 요청에 이어진 지시를 받은 턴의 완료·막힘 보고를 요청에 적는다(막힘이면 비서에게 급한 소식). 모드가 꺼졌으면 아무것도 하지 않는다.
      // 그 턴에 다른 일이 함께 있어 어느 요청의 보고인지 정하지 못했으면 PM 에게 가는 보고 글에 그 안내를 붙인다(PM 이 owner_notify 로 정한다).
      const { unresolved, deliveryIds: turnIds, work } = noteTeamReport(this.store, member, message, !input.results?.length);
      const itemLines = savePostAnswers(this.store, member, check, message), textLines = saveTextReview(this.store, member, textReview);
      const unmarked = input.kind === "막힘" ? noteTeamBlock(this.store, member, { message, named: input.blockedItems, results: input.results }, { deliveryIds: turnIds, work }) : [];
      const waitLine = waiting ? waits(this.store).saveSelf(member, waiting) : input.kind === "진행" ? waits(this.store).progressHint(member) : null;
      if (WAKE_POST_KINDS.has(input.kind)) waits(this.store).cancelSelf(member);
      itemNotes = [...itemLines.reply, ...unmarked.map(why => `적지 않은 막힌 항목: ${why}`), ...textLines.reply, ...(waitLine ? [waitLine] : [])];
      // 0.3.0(W10): 완료 보고의 done_head·last_* 를 적고, PM 에게 가는 보고 끝에 서버 줄, 커밋 안 한 변경이 있으면 post 응답에 안내(결재 안내와 이어 붙인다).
      const provisional = input.kind === "완료" ? provisionalBook(this.store).reported(member.id) : [];
      let serverLine: string | null = null;
      if (done) {
        recordDone(this.store, done, Date.now());
        serverLine = doneReportLine(this.store, done);
        const uncommitted = doneUncommittedNote(this.store, done);
        if (uncommitted) systemInstruction = [systemInstruction, formatSystem(uncommitted)].filter(Boolean).join("\n");
      }
      const report = this.reportText(message) + (unresolved.length ? `\n${unresolvedReportLine(unresolved)}` : "") + (serverLine ? `\n${serverLine}` : "") + [...itemLines.report, ...textLines.report, ...provisional, ...(WAKE_POST_KINDS.has(input.kind) ? waits(this.store).savedLines(member.id) : [])].map(line => `\n${line}`).join("");
      return conductor && conductor.id !== member.id ? [{ projectId: member.projectId, memberId: conductor.id, kind: "report", text: report, wake: WAKE_POST_KINDS.has(input.kind), refType: "message", refId: message.id }] : [];
    });
    rt.posted = true;
    // 0.2.14: 완료 보고를 했으면 그 일의 병렬은 끝났다. 다음에 보낼 것(지시가 아니어도)부터 끈다. 그 사이 병렬 지시가 줄에 섰으면 그것이 이긴다.
    if (input.kind === "완료" && member.parallel && rt.wantParallel !== true) rt.wantParallel = false;
    await Promise.all(deliveries.map(d => this.port.pump(d.memberId)));
    return { ...this.store.requireMessage(message.id), ...(systemInstruction ? { systemInstruction } : {}), ...(itemNotes.length ? { itemNotes } : {}) };
  }

  private missingApprovalCard(member: Member, input: PostInput): boolean {
    const report = `${input.title}\n${input.body ?? ""}`;
    const others = this.store.listMembers(member.projectId).filter(m => m.id !== member.id);
    const requests = approvalRequests(report, others.map(m => m.name));
    if (!requests.length || this.port.turnContext(member.id).turn?.askedDecisionIds?.size) return false;
    // 0.2.7(D3-3): 이 안내를 받은 보고의 정정(정정의 정정도)에는 다시 안내하지 않는다. 정정 글이 다시 걸려 같은 보고가 서너 번 올라왔다.
    if (input.correctsMessageId && this.correctionChainNoticed(member.projectId, input.correctsMessageId)) return false;
    const group = input.group?.trim() || (input.decisionId ? this.store.getDecision(input.decisionId)?.group?.trim() : null);
    const normalizedReport = normalizeSpace(report);
    // 승인을 구하는 그 절이 다른 팀장을 그 승인의 임자로 들면('광고 담당 3 쪽 결재 대기', '디자인 2의 카드') 그 팀장의 열린 카드가 그 절이 말하는 카드다.
    // 이름이 보고 어디에 나오기만 해서는 아니다(검토 지적: '디자인 2 시안 반영 끝, 배포는 대표님 승인 후'의 배포 승인은 디자인 2 의 카드가 아니다).
    const owners = others.filter(m => {
      const name = normalizeSpace(m.name);
      if (name.length < 2) return false;
      const owner = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(?:이|가|께서|쪽|측|의)(?=[\\s,]|$)`);
      return requests.some(clause => owner.test(normalizeSpace(clause)));
    });
    const mentioned = new Set(owners.map(m => m.id));
    return !this.store.listOpenDecisions(member.projectId).some(decision =>
      decision.memberId === member.id
      || (!!decision.memberId && mentioned.has(decision.memberId))
      || decision.id === input.decisionId
      || new RegExp(`(?<![\\w-])${decision.id}(?![\\w-])`).test(report)
      || (normalizeSpace(decision.title).length >= 2 && normalizedReport.includes(normalizeSpace(decision.title)))
      || (!!group && decision.group?.trim() === group));
  }

  /** 정정 사슬(정정 대상 → 그것이 정정한 글 …)의 어느 글이 이미 결재 누락 안내를 받았는가. */
  private correctionChainNoticed(projectId: string, messageId: string): boolean {
    const seen = new Set<string>();
    for (let id: string | null | undefined = messageId; id && !seen.has(id) && seen.size < 32; id = this.store.getReportReferences(projectId, id)?.correctsMessageId) {
      seen.add(id);
      if (this.store.hasActivityEvent(`approval-card:${id}`)) return true;
    }
    return false;
  }

  reportReferences(projectId: string, messageId: string): ReportReferences {
    const message = this.store.requireMessage(messageId);
    if (message.projectId !== projectId || message.mine || !message.memberId) throw new ApiError(404, "보고를 찾을 수 없습니다", "report_not_found");
    return this.store.getReportReferences(projectId, messageId) ?? { sourceMessageId: message.id, fileIds: message.fileId ? [message.fileId] : [], decisionIds: message.decisionId ? [message.decisionId] : [], authoredAt: message.at, sequence: 0, correctsMessageId: null };
  }

  reportText(message: Message): string {
    const refs = this.reportReferences(message.projectId, message.id);
    const direct = message.title.startsWith("(직접) ");
    return `${formatReport(message.who, direct ? `(직접) ${message.kind}` : message.kind, direct ? message.title.slice(5) : message.title, message.body)}\n보고 원본 #${refs.sourceMessageId} · 작성 ${refs.authoredAt} · 순번 ${refs.sequence}\n자료: ${refs.fileIds.join(", ") || "없음"} · 결재: ${refs.decisionIds.join(", ") || "없음"}${refs.correctsMessageId ? ` · 정정 대상 #${refs.correctsMessageId}` : ""}`;
  }

  /** ask. blocking 이면(manual) 호출자가 askWait 로 기다리고, 아니면 text 를 도구 결과로 돌려준다. */
  async registerAsk(member: Member, input: AskInput): Promise<{ decision: Decision; blocking: boolean; text: string }> {
    // 0.4.0: 대표 글을 바꿔도 되는지 묻는 카드면 자료와 견주고 배경에 대표 글과 바꾼 글을 붙인다(owner_text 가 없으면 아무것도 하지 않는다).
    const pieces = input.ownerText?.length ? await ownerTextAsk(this.store, member, input) : null;
    if (pieces) input = { ...input, detail: pieces.detail };
    // 보관한 프로젝트의 카드는 화면에 없고 답도 409 다. 올리면 세션이 답 없는 대기에 묶인다.
    if (this.store.requireProject(member.projectId).archived || this.port.archiving(member.projectId)) throw new ApiError(409, "프로젝트가 보관되어 대표가 답할 수 없습니다. 묻지 말고 턴을 끝내세요", "ask_project_archived");
    // 0.2.7 묶음 4(D3-5): 대신할 카드는 자기가 올린, 아직 열린 보통 결재만. 도구 승인·사용 한도 카드는 서버가 연 것이라 대신하지 않는다.
    const replaced = input.replaces ? this.store.getDecision(input.replaces) : null;
    if (input.replaces) {
      if (!replaced || replaced.projectId !== member.projectId) throw new ApiError(404, `결재를 찾을 수 없습니다: ${input.replaces}`, "decision_not_found");
      if (replaced.memberId !== member.id || replaced.kind) throw new ApiError(403, "자기가 올린 결재 카드만 대신할 수 있습니다", "decision_not_own");
      if (replaced.status !== "open") throw new ApiError(409, replaced.status === "closed" ? "이미 닫힌 결재입니다. replaces 없이 새로 올리세요" : "대표가 이미 답한 결재입니다. 그 답을 먼저 확인하세요", "decision_closed");
    }
    // 0.2.7 묶음 4(D5-7): 근거 자료가 이미 새 판이 있는 옛 판이면 최신 판을 붙인다. 열린 결재는 판을 갈 때만 옮겨지므로, 그 뒤에 옛 id 로 올린 카드가 옛 글을 가리키지 않게.
    const fileId = input.fileId && this.store.getFile(input.fileId) ? this.store.listFileVersions(input.fileId)[0]!.id : input.fileId;
    let provisionalNote = "";
    const { value: decision, deliveries } = this.store.withDeliveryIntents(() => {
      const decision = this.store.createDecision({
        projectId: member.projectId,
        memberId: member.id,
        who: member.name,
        title: input.title,
        detail: input.detail,
        options: input.options,
        rec: input.rec,
        group: input.group,
        fileId,
        images: input.images,
        ...(input.items ? { items: input.items } : {}),
        replaces: replaced?.id ?? null,
        ...(input.provisional ? { prepare: decision => { provisionalNote = provisionalBook(this.store).offer(member, decision, input.provisional!); } } : {}),
      });
      pieces?.save(decision.id);
      if (replaced) {
        // 앞 카드를 새 카드에 잇고 같은 거래에서 닫는다. 대표가 옛 카드에 답하는 일(점검 D3-5)이 없다. 대표는 다시 열 수 있다(obsolete).
        this.store.setDecisionReplacedBy(replaced.id, decision.id);
        this.store.closeDecision(replaced.id, { kind: "obsolete", reason: textRef("card.replaced"), by: member.name });
      }
      this.store.createMessage({
        projectId: member.projectId,
        memberId: member.id,
        who: member.name,
        kind: "질문",
        title: input.title,
        body: input.items ? decision.detail : input.detail ?? "",
        decisionId: decision.id,
        fileId: fileId ?? null,
        attachments: input.images,
      });
      this.store.patchMember(member.id, { status: "waiting" });
      return decision;
    }, decision => {
      const conductor = member.kind === "worker" ? this.store.getConductor(member.projectId) : null;
      return conductor ? [{ projectId: member.projectId, memberId: conductor.id, kind: "system",
        text: formatSystem(`${josa(member.name, "이")} 대표에게 질문했습니다: ${normalizeSpace(input.title)} #${decision.id}${replaced ? ` (앞 카드 #${replaced.id} 를 대신합니다. 앞 카드는 닫혔습니다)` : ""}`), wake: false }] : [];
    });
    if (replaced && member.origin === "manual") this.wakeAll(this.askWaiters, replaced.id);
    const rt = this.port.turnContext(member.id);
    rt.posted = true;
    if (rt.turn) (rt.turn.askedDecisionIds ??= new Set()).add(decision.id);
    // 0.3.5: 카드에 붙은 자료를 대표 글과 견줘 표시한다(카드를 붙잡지 않는다).
    checkAskLater(this.store, member, decision);
    this.port.notifyInbox(textRef("notice.decision.title", { name: member.name }), input.title);
    await Promise.all(deliveries.map(d => this.port.pump(d.memberId)));
    const replacedNote = (replaced ? ` 앞 카드 #${replaced.id} 는 닫고 이 카드에 이었습니다.` : this.replaceHint(member, decision, input))
      + (fileId && fileId !== input.fileId ? ` 근거 자료 #${input.fileId} 는 새 판이 있어 최신 판 #${fileId} 를 붙였습니다.` : "") + (pieces?.note ?? "") + provisionalNote;
    if (member.origin === "manual") return { decision, blocking: true, text: `질문 #${decision.id} 등록됨.${replacedNote} 답을 기다립니다` };
    return { decision, blocking: false, text: `질문 #${decision.id} 등록됨.${replacedNote} 턴을 끝내세요. 답은 다음 입력으로 옵니다` };
  }

  /** detail 이 자기의 다른 열린 카드를 대신한다고 쓰는데 replaces 가 없으면, 그 카드가 열린 채라고 알린다. */
  private replaceHint(member: Member, decision: Decision, input: AskInput): string {
    const text = `${input.title}\n${input.detail ?? ""}`;
    if (!REPLACE_WORDS.test(text)) return "";
    const mentioned = this.store.listOpenDecisionsByMember(member.id).filter(d => d.id !== decision.id && text.includes(d.id));
    if (!mentioned.length) return "";
    return ` 이 카드가 대신한다고 쓴 ${mentioned.map(d => `#${d.id}`).join(", ")} 는 아직 열려 있습니다. 대신하는 카드면 ask_close 로 그 카드를 obsolete 로 닫으세요(다음부터는 ask 의 replaces 에 앞 카드 id 를 넣으면 한 번에 닫힙니다).`;
  }

  /**
   * 0.2.7 묶음 4(D3-5): todo_update. 열린 할 일의 제목·내용을 고친다(닫고 새로 올리지 않는다). 직원은 자기가 부탁한 것만.
   * 새 알림(푸시)은 없다. 대표 화면의 할 일이 그 자리에서 바뀐다.
   */
  updateTodo(member: Member, input: { id: string; title?: string; detail?: string }): { todo: Todo; changed: boolean } {
    const todo = this.store.getTodo(input.id);
    if (!todo || todo.projectId !== member.projectId) throw new ApiError(404, `할 일을 찾을 수 없습니다: ${input.id}`, "todo_not_found");
    if (member.kind === "worker" && todo.memberId !== member.id) throw new ApiError(403, "직원은 자기가 부탁한 할 일만 고칠 수 있습니다", "todo_not_own");
    if (todo.done) throw new ApiError(409, "이미 끝났거나 정리된 할 일입니다. 다시 필요하면 todo 로 새로 부탁하세요", "todo_finished");
    return this.store.updateTodo(todo.id, { ...(input.title !== undefined ? { title: input.title } : {}), ...(input.detail !== undefined ? { detail: input.detail } : {}) });
  }

  /**
   * ask_close. decided는 검증된 대표 글 또는 같은 안건에서 실제 답한 결재의 원문으로만 닫는다.
   * 짧은 버튼 글만으로는 닫지 않는다. 답한 결재 ID·안건 연결·실제 답을 함께 검증하고 감사 기록을 남긴다.
   * 닫으면 물은 직원에게 깨우지 않고 알리고, ask 를 기다리던 직접 띄운 CLI 는 풀어 준다.
   */
  async closeDecision(member: Member, request: { id: string; kind: "decided" | "obsolete"; reason: string; userQuote?: string; answeredDecisionId?: string; sameIssue?: string; followUp: DecisionCloseFollowUp }): Promise<Decision> {
    return this.closeAsk(member, request);
  }

  /** 비서 모드: 결재에 걸린 자료를 보며 쓴 글로는 총괄·팀장도 그 결재를 닫지 못한다(viewed-file.ts). */
  private refuseViewedSource(decision: Decision, sourceId: string): void {
    const said = this.store.secretaryModeOn(decision.projectId) ? this.store.getMessage(sourceId) : null;
    if (said && saidOverFile(this.store, said, decision)) throw new ApiError(409, `${ERROR_CODES.viewed_file_not_answer.ko}. 결재를 그대로 두세요`, "viewed_file_not_answer");
  }

  async closeAsk(member: Member, input: { id: string; kind: DecisionCloseKind; reason: string; userQuote?: string; answeredDecisionId?: string; sameIssue?: string; followUp?: DecisionCloseFollowUp }): Promise<Decision> {
    const decision = this.store.getDecision(input.id);
    if (!decision || decision.projectId !== member.projectId) throw new ApiError(404, `결재를 찾을 수 없습니다: ${input.id}`, "decision_not_found");
    if (member.kind === "worker" && decision.memberId !== member.id) throw new ApiError(403, "직원은 자기가 올린 결재만 닫을 수 있습니다", "decision_not_own");
    if (decision.kind === "usage_limit") throw new ApiError(403, "사용 한도 알림은 대표만 닫을 수 있습니다", "usage_notice_owner_only");
    // K(E2): 도구 승인 카드는 대표만 답한다. AI 가 닫으면 대표가 볼 승인 요청이 사라진다. follow_up 없이 부르는 길도 여기로 온다.
    if (decision.kind === "tool_permission") throw new ApiError(403, "도구 승인 요청은 대표만 답할 수 있습니다", "tool_permission_owner_only");
    if (decision.status !== "open") throw new ApiError(409, decision.status === "closed" ? "이미 닫힌 결재입니다" : "대표가 이미 답한 결재입니다. 닫지 않습니다", "decision_closed");
    const reason = normalizeSpace(input.reason);
    let quote: string | null = null;
    let sourceId: string | null = null;
    let answered: Decision | null = null;
    if (input.answeredDecisionId) {
      if (input.kind !== "decided") throw new ApiError(400, "answered_decision_id는 decided에만 쓸 수 있습니다", "decision_close_invalid");
      answered = this.store.requireDecision(input.answeredDecisionId);
      if (answered.projectId !== member.projectId || !["answered", "delivered"].includes(answered.status) || !answered.answeredAt) throw new ApiError(409, "같은 프로젝트에서 대표가 실제로 답한 결재만 근거로 쓸 수 있습니다", "decision_close_evidence_invalid");
      if (answered.retiredAt) throw new ApiError(409, `결재 #${answered.id} 의 답은 대표가 더는 따르지 않기로 해 근거로 쓸 수 없습니다. 결재를 그대로 두고 대표의 답을 기다리세요`, "decision_close_evidence_invalid");
      // 0.3.0(S7): 비서가 대표 말로 답한 카드의 답(고른 버튼·비서 메모)은 비서가 정한 것이라 대표가 답한 결재가 아니다. 근거로 받으면 그 답 글 전체가
      // '사용자 요청(원문, 서버 확인)'으로 후속 지시에 실린다. 그 답의 근거인 대표 글을 user_quote 로 인용하게 한다(findQuoteSource 가 대표 글에서 맞춘다).
      if (answered.answeredBy === "secretary") throw new ApiError(409, `결재 #${answered.id} 는 비서가 대표 말로 답한 결재라 근거로 쓸 수 없습니다. 대표가 정한 글${answered.answerSourceMessageId ? `(#${answered.answerSourceMessageId})` : ""}을 user_quote 로 인용하세요`, "decision_close_evidence_invalid");
      if (!(decision.group?.trim() && decision.group === answered.group) && (member.kind === "worker" || !input.sameIssue?.trim())) throw new ApiError(409, "같은 그룹이거나 총괄이 same_issue에 같은 안건인 이유를 명시해야 합니다", "decision_close_group_mismatch");
      // 0.3.5 목록 결재: 비서가 옮긴 항목이 하나라도 있으면 같은 까닭으로 근거가 아니다.
      if (answered.items?.some(i => i.answer?.answeredBy === "secretary")) throw new ApiError(409, `결재 #${answered.id} 에는 비서가 대표 말로 답한 항목이 있어 근거로 쓸 수 없습니다. 대표가 정한 글을 user_quote 로 인용하세요`, "decision_close_evidence_invalid");
      // 서버가 이미 실행한 카드의 버튼은 그 한 번의 일에만 쓰였다. 버튼 글을 근거로 찾는 길(findQuoteSource)과 같게 다시 쓰지 않는다.
      if (serverCards(this.store).choiceSpent(answered.id) && !answered.note?.trim()) throw new ApiError(409, `결재 #${answered.id} 의 답은 그 카드의 일에 이미 쓰여 다른 결재의 근거로 쓸 수 없습니다. 결재를 그대로 두고 대표의 답을 기다리세요`, "decision_close_evidence_invalid");
      quote = answered.items ? formatItemsAnswer(answered, answered.answeredAt, this.store.secretaryModeOn(member.projectId)) : formatAnswer(answered, this.store.secretaryModeOn(member.projectId));
    } else if (input.kind === "decided") {
      const raw = input.userQuote?.trim();
      if (!raw) throw new ApiError(400, "decided 로 닫으려면 user_quote 에 대표가 정한 말을 글자 그대로 실어야 합니다. 대표가 아직 정하지 않았으면 닫지 마세요", "decision_close_quote_required");
      const source = this.findQuoteSource(member.projectId, raw);
      if (!source) throw new ApiError(409, "인용을 대표 글에서 찾지 못해 닫지 않았습니다. 대표가 정하지 않았으면 그대로 두세요", "decision_close_quote_not_found");
      if (source.suggestion || source.briefingNod) throw new ApiError(409, `${ERROR_CODES.opener_reply_not_decision.ko}. 결재를 그대로 두세요`, "opener_reply_not_decision");
      if (source.scheduled) throw new ApiError(409, `${ERROR_CODES.scheduled_quote_not_answer.ko}. 대표가 이 일을 정한 다른 문장을 인용하거나 결재를 그대로 두세요`, "scheduled_quote_not_answer");
      if (source.ended) throw new ApiError(409, "그 글로 정한 것은 대표가 더는 따르지 않기로 해 근거로 쓸 수 없습니다. 결재를 그대로 두고 대표의 답을 기다리세요", "decision_close_evidence_invalid");
      // 0.4.0: 결재에 걸린 자료를 보며 비서에게 쓴 글은 그 결재의 답이 아닐 수 있다(viewed-file.ts). 비서가 물어 확인하면 비서가 답한다.
      this.refuseViewedSource(decision, source.id);
      if (quoteNeedsContext({ text: raw, verified: true, source })) throw new ApiError(409, "버튼 글이나 아주 짧은 글은 이 결재를 정했다는 근거가 못 되어 닫지 않았습니다. 대표가 이 일을 정한 문장을 인용하세요", "decision_close_quote_weak");
      // 0.5.1: 배포·삭제·결제 같은 결재는 '추천대로 진행해 줘'처럼 무엇을 승인하는지 없는 말로 닫지 않는다(비서가 답하는 길과 같다). 서버 카드는 답이 아니라 거두는 것이라 보지 않는다.
      if (!serverCards(this.store).has(decision.id) && !settlesRisky(raw, decision)) throw new ApiError(409, `${ERROR_CODES.decision_item_confirm.ko}. 대표의 말에 무엇을 승인하는지 없어 닫지 않았습니다. 대표가 이 일을 하라고 한 문장을 인용하거나 결재를 그대로 두세요`, "decision_item_confirm");
      quote = normalizeSpace(raw);
      sourceId = source.id;
    }
    const followUp = input.followUp;
    let evidence: VerifiedQuote | null = null;
    if (followUp?.kind === "instruction") {
      // 후속 지시는 '[총괄]' 지시로 나간다. 팀 도구가 없는 팀장은 다른 팀장에게 지시하지 못한다.
      if (member.kind === "worker") throw new ApiError(403, "후속 지시는 총괄만 할 수 있습니다. 팀장은 follow_up 을 none 으로 닫고 할 일은 총괄에게 알리세요", "follow_up_invalid");
      const target = this.store.requireMember(followUp.memberId);
      if (target.projectId !== member.projectId || !followUp.text.trim()) throw new ApiError(400, "후속 지시의 대상·내용을 확인하세요", "follow_up_invalid");
      if ("sourceDecisionId" in followUp) {
        if (!answered || followUp.sourceDecisionId !== answered.id) throw new ApiError(409, "후속 지시의 대표 답이 닫기 근거와 다릅니다", "follow_up_mismatch");
        // 버튼만 고른 답이거나 같은 묶음이 아니면(총괄이 같은 안건이라고 적은 것뿐이다) '문맥 확인 필요'로 싣는다. 팀장은 이 이름표로 승인을 가른다(worker.md).
        const sameGroup = !!decision.group?.trim() && decision.group === answered.group;
        const card = sameGroup && answered.note?.trim() && !serverCards(this.store).choiceSpent(answered.id) ? null : answered.title;
        evidence = { text: quote!, verified: true, source: { id: answered.id, text: quote!, at: answered.answeredAt!, card } };
      } else {
        const source = this.store.requireMessage(followUp.sourceMessageId);
        if (answered || source.projectId !== member.projectId || !source.mine) throw new ApiError(400, "후속 지시의 대표 원문을 확인하세요", "follow_up_invalid");
        // 필요 없어진 것(obsolete)으로 닫으며 그 글로 지시해도 대표가 정한 것처럼 나간다.
        this.refuseViewedSource(decision, source.id);
        if (input.kind === "decided" && source.id !== sourceId) throw new ApiError(409, "후속 지시의 대표 원문이 닫기 근거와 다릅니다", "follow_up_mismatch");
        // 인용은 그 대표 글에 글자 그대로 있어야 한다. 지시에 '사용자 요청(원문, 서버 확인)'으로 실린다(obsolete 로 닫을 때는 위 대조를 거치지 않는다).
        const cited = input.userQuote?.trim() ? normalizeQuote(input.userQuote) : null;
        if (cited !== null && !(cited && ownerWrote(this.store.db, source, text => quoteMatches(text, cited)))) throw new ApiError(409, "user_quote 를 source_message_id 의 대표 글에서 찾지 못해 닫지 않았습니다. 대표가 쓴 문장을 그대로 싣거나 user_quote 를 빼세요", "follow_up_mismatch");
        evidence = { text: cited ?? source.body, verified: true, source: ownerMessageSource(this.store.db, source, cited ?? undefined) };
        this.refuseOwnerDirectRepeat(target, evidence);
      }
    }
    const closed = this.store.transaction(() => {
      const closed = this.store.closeDecision(decision.id, { kind: input.kind, reason, by: member.name, quote });
      if (answered) {
        this.store.auditDecisionClose(decision.id, answered.id, member.id, input.sameIssue?.trim() ?? null, quote!);
        this.store.appendActivity(member.id, "system", input.sameIssue
          ? textRef("activity.decision_closed_by_answer", { id: decision.id, answer: answered.id, issue: input.sameIssue })
          : textRef("activity.decision_closed_by_answer_group", { id: decision.id, answer: answered.id }), `decision-close:${decision.id}:${decision.updatedAt}`);
        const target = decision.memberId ? this.store.getMember(decision.memberId) : null;
        if (target) this.store.enqueue({ projectId: decision.projectId, memberId: target.id, kind: "system", text: formatSystem(`같은 안건의 결재 #${decision.id}는 대표가 답한 결재 #${answered.id}에 따라 닫혔습니다. 대표 답 원문:\n${quote}`), wake: false });
      }
      if (followUp) {
        this.store.setDecisionFollowUp(decision.id, followUp);
        if (followUp.kind === "instruction") {
          const target = this.store.requireMember(followUp.memberId);
          this.queueInstruction(target, { text: `${followUp.text}\n결재 #${decision.id} 닫기의 후속 지시`, quote: evidence, by: member, waiting: this.port.isBusy(target) });
          this.store.afterCommit(() => { void this.port.pump(followUp.memberId); });
        }
      }
      return closed;
    });
    // 까닭은 닫은 AI 가 쓴 말이다. 따옴표로 싸서 서버나 대표의 말과 섞이지 않게 한다. 뒤의 근거는 서버가 적는다.
    const why = `적은 까닭 '${quotedInline(reason)}'${sourceId ? ` (대표가 이미 정함, 대표 글 #${sourceId})` : answered ? ` (대표 답 #${answered.id})` : ""}`;
    const asker = decision.memberId ? this.store.getMember(decision.memberId) : null;
    if (asker?.origin === "manual") this.wakeAll(this.askWaiters, decision.id);
    if (asker && asker.id !== member.id && asker.origin !== "manual" && !answered) {
      await this.port.deliver({ projectId: decision.projectId, memberId: asker.id, kind: "system", text: formatSystem(`결재 #${decision.id} 가 닫혔습니다: ${why}. 질문 '${quotedInline(decision.title)}' 의 답은 오지 않습니다`), wake: false });
    }
    if (asker && asker.origin !== "manual") this.port.refreshWaiting(asker.id);
    // 직원이 스스로 닫았으면 총괄의 판도 맞춘다.
    const lead = this.store.getConductor(decision.projectId);
    if (lead && lead.id !== member.id && lead.id !== asker?.id) {
      await this.port.deliver({ projectId: decision.projectId, memberId: lead.id, kind: "system", text: formatSystem(`${josa(member.name, "이")} 결재 #${decision.id} 를 닫았습니다: ${why} (질문 '${quotedInline(decision.title)}')`), wake: false });
    }
    return closed;
  }

  /** todo_close. 대표의 할 일을 끝남·필요 없어짐으로 정리한다. 직원은 자기가 부탁한 할 일만. 부탁한 직원에게 깨우지 않고 알린다. */
  async closeTodo(member: Member, input: { id: string; outcome: TodoOutcome; reason: string }): Promise<Todo> {
    const todo = this.store.getTodo(input.id);
    if (!todo || todo.projectId !== member.projectId) throw new ApiError(404, `할 일을 찾을 수 없습니다: ${input.id}`, "todo_not_found");
    if (member.kind === "worker" && todo.memberId !== member.id) throw new ApiError(403, "직원은 자기가 부탁한 할 일만 정리할 수 있습니다", "todo_not_own");
    const reason = normalizeSpace(input.reason);
    const closed = this.store.closeTodo(todo.id, { outcome: input.outcome, reason, by: member.name });
    const label = input.outcome === "done" ? "끝남" : "필요 없어짐";
    const requester = todo.memberId ? this.store.getMember(todo.memberId) : null;
    if (requester && requester.id !== member.id) {
      // 대표가 체크를 풀면 '아직 안 했음'이 이 글을 바로잡도록 할 일에 잇는다.
      await this.port.deliver({ projectId: todo.projectId, memberId: requester.id, kind: "system", text: formatSystem(`${josa(member.name, "이")} 대표의 할 일 #${todo.id} 를 정리했습니다(${label}): 적은 까닭 '${quotedInline(reason)}' (할 일 '${quotedInline(todo.title)}')`), wake: false, refType: "todo", refId: todo.id });
    }
    const lead = this.store.getConductor(todo.projectId);
    if (lead && lead.id !== member.id && lead.id !== requester?.id) {
      await this.port.deliver({ projectId: todo.projectId, memberId: lead.id, kind: "system", text: formatSystem(`${josa(member.name, "이")} 대표의 할 일 #${todo.id} 를 정리했습니다(${label}): 적은 까닭 '${quotedInline(reason)}' (할 일 '${quotedInline(todo.title)}')`), wake: false });
    }
    return closed;
  }

  setMemberStatus(member: Member, now: string, next?: string): Member {
    return this.store.patchMember(member.id, { now: normalizeSpace(now), ...(next !== undefined ? { next: normalizeSpace(next) } : {}) });
  }

  setProjectNow(projectId: string, text: string): Project {
    return this.store.patchProject(projectId, { now: text });
  }

  setWork(projectId: string, input: { id?: string; sec: WorkSec; title: string; detail?: string; who?: string }): WorkItem {
    return this.store.upsertWork({ projectId, ...input });
  }

  /** 직접 띄운 CLI 의 wait. 밀린 지시를 한 글로 묶어 돌려준다. 없으면 null. */
  async waitInbox(member: Member, timeoutMs: number, signal?: AbortSignal): Promise<string | null> {
    if (signal?.aborted) return null;
    const first = this.takeInbox(member);
    if (first) return first;
    await this.waitOn(this.inboxWaiters, member.id, timeoutMs, signal);
    // 끊긴 연결로 응답을 보내면 지시가 받은 것으로 표시된 채 사라진다.
    if (signal?.aborted) return null;
    return this.takeInbox(member);
  }

  /** 직접 띄운 직원이 받아 가는 결재 답 글. */
  private receivedAnswer(decision: Decision, member: Member): string {
    const linked = this.port.attachmentsFor(member, [...decision.answerAttachments ?? [], ...itemAnswerFiles(this.store, decision)]), secretary = this.store.secretaryModeOn(member.projectId);
    // 0.4.0: 답한 뒤 받아 가기 전에 그 글의 일부를 예약했으면 예약한 말은 빼고 준다.
    const source = decision.answerSourceMessageId ? this.store.getMessage(decision.answerSourceMessageId) : null;
    if (source && decision.answerQuote?.trim() === source.body.trim()) decision = { ...decision, answerQuote: withoutScheduled(this.store.db, source) };
    return (decision.items ? [formatItemsAnswer(decision, decision.answeredAt, secretary), ...attachmentLines(linked), ...itemsChangeTail(decision, decision.answeredAt)].join("\n") : formatAnswerFor(decision, linked, secretary)) + heldAnswerLine(this.store, member, decision);
  }

  private materializeManualAnswers(member: Member): void {
    if (this.store.requireProject(member.projectId).archived || this.port.archiving(member.projectId)) return;
    this.store.transaction(() => {
      for (const decision of this.store.listUnreceivedAnswers(member.id)) {
        if (this.store.listDeliveriesByRef("decision", decision.id, member.projectId).some(d => d.memberId === member.id)) continue;
        // 0.3.5: 대표 메모의 항목은 답을 받아 가는 이 전달에 잇는다.
        const memo = openMemoItems(this.store, decision);
        assignItems(this.store, memo, this.store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "answer", text: this.receivedAnswer(decision, member) + assignedText(this.store, member.projectId, memo), refType: "decision", refId: decision.id }));
      }
    });
  }

  async manualInbox(memberId: string, timeoutMs: number, signal?: AbortSignal): Promise<ManualInboxBatch | null> {
    const take = () => {
      const member = this.store.requireMember(memberId);
      if (member.origin !== "manual") throw new ApiError(409, "직접 띄운 직원만 수신함을 사용할 수 있습니다", "manual_inbox_only");
      if (signal?.aborted || this.store.requireProject(member.projectId).archived || this.port.archiving(member.projectId)) return null;
      this.materializeManualAnswers(member);
      return this.store.manualInbox(memberId);
    };
    if (signal?.aborted) return null;
    const first = take();
    if (first) return first;
    await this.waitOn(this.inboxWaiters, memberId, Math.min(Math.max(timeoutMs, 0), 50_000), signal);
    return take();
  }

  async acknowledgeManualInbox(memberId: string, request: ManualInboxAckRequest): Promise<ManualInboxAckResult> {
    const member = this.store.requireMember(memberId);
    this.port.requireActive(this.store.requireProject(member.projectId));
    if (member.origin !== "manual") throw new ApiError(409, "직접 띄운 직원만 수신함을 사용할 수 있습니다", "manual_inbox_only");
    const result = this.store.acknowledgeManualInbox(memberId, request.batchId);
    this.port.reconcileTodoCorrections();
    for (const item of this.store.getManualInboxBatch(memberId, request.batchId)!.items) if (item.ref?.type === "decision") this.wakeAll(this.askWaiters, item.ref.id);
    return result;
  }

  /** v1 compatibility: delivery and ACK are inseparable in the old string response. */
  private takeInbox(member: Member): string | null {
    if (this.store.requireProject(member.projectId).archived || this.port.archiving(member.projectId)) return null;
    this.materializeManualAnswers(member);
    const batch = this.store.manualInbox(member.id);
    if (!batch) return null;
    this.store.acknowledgeManualInbox(member.id, batch.id);
    this.port.reconcileTodoCorrections();
    return batch.items.map(item => item.text).join("\n\n");
  }

  private waitOn(table: Map<string, Set<() => void>>, key: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise((done) => {
      if (this.port.closed() || signal?.aborted) return done();
      const waiters = table.get(key) ?? new Set<() => void>();
      table.set(key, waiters);
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        waiters.delete(finish);
        if (waiters.size === 0 && table.get(key) === waiters) table.delete(key);
        done();
      };
      const timer = setTimeout(finish, timeoutMs);
      signal?.addEventListener("abort", finish, { once: true });
      waiters.add(finish);
    });
  }

  private wakeAll(table: Map<string, Set<() => void>>, key: string): void {
    for (const wake of [...(table.get(key) ?? [])]) wake();
  }
}
