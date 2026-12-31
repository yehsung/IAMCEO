// 전달 글(§4). 서버만 만든다. 대표·총괄·직원·시스템이 보내는 글의 머리와 인용 표시, 위조 방지.
// 상태가 없는 순수 함수만 둔다. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
import type { Attachment, Decision, DecisionOption, Delivery, MemberKind, Todo } from "../shared/types.ts";
import type { SuggestionReply } from "./opener-consent.ts";
import type { Nod } from "./owner-nods.ts";
import { cleanText } from "./text.ts";

export const SHORT_QUOTE = 4;
export const QUOTE_SCAN_PAGES = 10;

export function normalizeSpace(text: string): string {
  return cleanText(text).replace(/\s+/g, " ").trim();
}

// 묶음 전달에서 글 안의 한 줄이 출처 접두어처럼 보이면 위조가 된다. 그런 줄의 맨 앞을 막는다.
// 목록·강조·표 기호를 씌우거나 다른 괄호로 바꿔도 같은 줄로 본다. 전각 괄호·호환 글자는 정규화해서 보고, 글자 사이 공백도 뺀다.
const LINE_NOISE = /^[\s\-*+#|`~_=:.,·•◦‣▪■□▶▷►●○※"'“”‘’«»]*(?:\d+[.)]\s*)?[\s*_`"'“”‘’]*/;
const OPENING = /^[\s*_`"'“”‘’\[({<【〔〖〘〚⟦「『〈《❲❴｟⟨⟪]+/;
const WITH_BRACKET = /^(?:대표|代表|총괄|보고|시스템)/;
// 0.3.0 비서 모드: 서버가 쓰는 비서 요청 머리([비서 요청 #rq_…])와 소식 묶음 머리([소식] n건)도 흉내 내지 못하게 한다. 모드가 켜진 프로젝트의 글
// (guardLines 의 secretary)에서만 본다: 모드가 꺼진 프로젝트의 대표 원문·결재 메모·목표·지금 상황 글은 0.2.14 와 글자까지 같다.
// 괄호로 연 줄만 본다. '비서'로 시작하는 보통 줄·'비서:' 줄·괄호 없는 '소식' 줄은 그대로 두고, '소식'은 닫는 괄호가 바로 붙은 꼴([소식])만 막는다
// ('[소식지 만들기]' 같은 줄은 그대로).
const SECRETARY_BRACKET = /^(?:비서요청|소식[\])}>】〕〗〙〛⟧」』〉》❳❵｠⟩⟫])/;
const BARE_PREFIX = /^(?:대표(?:직접|답|글전문)|代表|사용자요청\(|총괄인용\(|(?:대표|총괄|보고|시스템):)/;

function looksForged(line: string, secretary: boolean): boolean {
  const head = line.normalize("NFKC").replace(LINE_NOISE, "");
  const opened = OPENING.exec(head);
  const rest = (opened ? head.slice(opened[0].length) : head).replace(/\s+/g, "");
  if (opened && /[\[({<【〔〖〘〚⟦「『〈《❲❴｟⟨⟪]/.test(opened[0]) && (WITH_BRACKET.test(rest) || (secretary && SECRETARY_BRACKET.test(rest)))) return true;
  return BARE_PREFIX.test(rest);
}

/** 작업 폴더를 받느라 멈춘 일을 이어서 하라고 깨우는 글. 머리는 보고 보완과 같지만(앞 실행으로 이어진다) 일을 하는 턴이라, 진행 글만 남기고 끝내면 보완을 한 번 묻는다. */
export const RESUME_WORK = "그 실행은 작업 폴더를 받느라 멈췄습니다.";
export const isResumeWork = (text: string): boolean => text.startsWith(formatSystem("보고 보완: 실행 ")) && text.includes(RESUME_WORK);

/** 인용 대조의 인용 정규화(MemberFlows.findQuoteSource): 공백을 하나로 줄이고 앞뒤를 감싼 따옴표 한 쌍을 뗀다. */
export function normalizeQuote(raw: string): string {
  return normalizeSpace(raw).replace(/^["'“”‘’](.*)["'“”‘’]$/, "$1").trim();
}

/**
 * 인용이 낱말 경계에 맞게 들어 있는가. '삭제는 하지 마'에서 '삭제'만 잘라 오면 조사에서 끊겨 맞지 않는다.
 * 공백·문장 부호에서 시작하고 끝나야 한다.
 */
export function includesWhole(text: string, quote: string): boolean {
  const boundary = /[\s.,!?;:…·"'“”‘’()[\]{}<>~\-—–/]/;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const before = at === 0 ? " " : text[at - 1]!;
    const after = at + quote.length >= text.length ? " " : text[at + quote.length]!;
    if (boundary.test(before) && boundary.test(after)) return true;
  }
  return false;
}

/**
 * 대표 글 하나(source)가 정규화한 인용(normalizeQuote)을 담는가. "네" 같은 짧은 인용(SHORT_QUOTE 미만)은 다른 글의 일부로 우연히 맞으니 글 전체가
 * 같아야 하고, 그 밖은 낱말 경계에 맞게 들어 있어야 한다(includesWhole). findQuoteSource 와 결정 기록의 대표 글 번호 근거가 같은 기준을 쓴다.
 */
export function quoteMatches(source: string, quote: string): boolean {
  const text = normalizeSpace(source);
  return quote.length < SHORT_QUOTE ? text === quote : includesWhole(text, quote);
}

/**
 * CR·U+2028 같은 숨은 줄바꿈과 제로폭 글자를 먼저 없앤 뒤 줄 머리를 본다. secretary 는 비서 모드가 켜진 프로젝트의 글이다(Store.secretaryModeOn):
 * 그때만 '[비서 요청'·'[소식]' 머리도 막는다. 모드가 꺼진 프로젝트(기본값)는 0.2.14 와 같다.
 */
export function guardLines(text: string, secretary = false): string {
  return cleanText(text)
    .split("\n")
    .map((line) => (!line.trimStart().startsWith(">") && looksForged(line, secretary) ? `> ${line}` : line))
    .join("\n");
}

/** 직원·총괄이 쓴 여러 줄 글은 목록으로 막는 대신 줄마다 인용 표시를 붙인다. 어떤 모양을 지어내도 접두어 없는 입력으로 보이지 않는다. */
export function quoteBlock(text: string): string {
  return cleanText(text)
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/** 새로 띄운 총괄·비서에게 주는 '지금 상황'. 앞 세션이 쓴 글이라 둘째 줄부터는 줄마다 인용 표시를 붙인다. 첫 줄은 앞머리 뒤에 이어진다. */
export function formatProjectNow(now: string, secretary = false): string {
  const [first, ...rest] = guardLines(now, secretary).split("\n");
  return formatSystem([`지금 상황: ${first}`, ...rest.map((line) => line.startsWith(">") ? line : line.trim() ? `> ${line}` : ">")].join("\n"));
}

/** 직원이 쓴 값(카드 제목·버튼 글·설명·할 일 제목)을 따옴표 안에 넣는다. 따옴표를 닫아 대표 답을 지어내지 못하게 한다. */
export function quotedInline(text: string): string {
  return normalizeSpace(text).replace(/[\\'"]/g, "\\$&");
}

/**
 * 0.3.1(T19): 비서가 읽는 소식·판 요약 줄의 값(카드 제목·요약·팀장이 쓴 말)을 「」로 감싼다. 역슬래시로 막으면(quotedInline) 비서가 그 글을 옮길 때
 * '\'' 가 섞여 대표에게 보일 수 있다. 값 안의 「」는 『』로 바꿔 괄호를 닫지 못하게 하고, 줄 머리 위조는 guardLines(formatDigest)가 그대로 막는다.
 */
export function bracketed(text: string): string {
  return `「${normalizeSpace(text).replace(/「/g, "『").replace(/」/g, "』")}」`;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** 경로와 형식은 바깥에서 온 값이 섞인다. 한 줄이어야 줄을 끊어 접두어를 지어내지 못한다. */
export function attachmentLines(attachments: Attachment[]): string[] {
  return attachments.flatMap((a) => [`첨부: ${normalizeSpace(a.path)} (${normalizeSpace(a.mime)}, ${humanSize(a.size)})`, ...sceneLines(a)]);
}

/** 영상 바로 아래 한 줄. 영상을 그대로 읽지 못하는 AI 도 내용을 보게, 앱이 뽑은 장면 그림의 자리와 읽는 법을 알린다. */
function sceneLines({ scenes }: Attachment): string[] {
  if (!scenes?.sheets.length) return [];
  const total = Math.round(scenes.seconds), clock = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  return [`영상 장면: ${scenes.sheets.map(sheet => normalizeSpace(sheet.path)).join(", ")} (길이 ${clock} 에서 고르게 뽑은 ${scenes.count}장면, 칸에 적힌 것은 영상 속 시각. 영상 파일을 바로 보지 못하면 이 그림을 연다. 소리와 장면 사이의 움직임은 없다)`];
}

/** secretary 는 비서 모드가 켜진 프로젝트의 글인가(guardLines). 모드가 꺼진 프로젝트는 0.2.14 와 글자까지 같다. */
export function formatUserMessage(text: string, attachments: Attachment[], id: string, direct: boolean, secretary = false): string {
  const lines = [`[대표${direct ? " 직접" : ""}] "${guardLines(text, secretary)}"`];
  lines.push(...attachmentLines(attachments));
  lines.push(`#${id}`);
  return lines.join("\n");
}

/** secretary 는 비서 모드가 켜진 프로젝트의 글인가(guardLines). 비서가 답한 카드는 늘 모드 쪽이다. 모드가 꺼진 프로젝트는 0.2.14 와 같다. */
export function formatAnswer(d: Decision, secretary = false): string {
  const option: DecisionOption | undefined = d.options.find((o) => o.k === d.choice);
  // 0.3.0(S7): 비서가 대표의 대화 글을 근거로 답한 카드. 머리를 '(비서 전달)'로 가르고 서버가 복사한 대표 원문과 그 글 번호를 싣는다.
  // 고른 버튼·메모는 비서가 고르고 쓴 것이라 대표 원문이 아니다(메모는 '비서 메모'로 적는다).
  const relayed = d.answeredBy === "secretary";
  const guard = secretary || relayed;
  const head = relayed
    ? `[대표 답(비서 전달) '${quotedInline(d.title)}'] 대표 원문 "${guardLines(d.answerQuote ?? "", guard)}"${d.answerSourceMessageId ? ` #${d.answerSourceMessageId}` : ""}`
    : `[대표 답(원문) '${quotedInline(d.title)}']`;
  const note = d.note ? guardLines(d.note, guard) : null;
  const parts = [head];
  if (option) {
    parts.push(`${relayed ? "→ " : ""}"${quotedInline(option.label)}"${option.desc ? `(${quotedInline(option.desc)})` : ""}`);
    if (note) parts.push(`${relayed ? "비서 메모" : "메모"} "${note}"`);
  } else if (note) {
    parts.push(relayed ? `비서 메모 "${note}"` : `"${note}"`);
  }
  if (d.batch) parts.push("(묶음 추천대로)");
  parts.push(`#${d.id}`);
  // 0.2.7 묶음 4(D3-4): 결재 답 첨부. 받는 팀장 폴더의 경로 줄은 부르는 쪽이 answerAttachmentLines 로 붙인다(할 일 완료와 같은 모양).
  const files = d.answerAttachments ?? [];
  return files.length ? `${parts.join(" ")}\n대표가 올린 첨부: ${files.map((f) => f.id).join(", ")}` : parts.join(" ");
}

/** 0.3.1(R4): 결재 답의 짧은 이름(선택지 글, 메모만이면 '메모 "…"'). 다시 답하기 알림의 '앞 답 → 새 답'에 쓴다. */
export function answerLabel(d: Pick<Decision, "options">, answer: { choice: string | null; note: string | null }): string {
  const option = answer.choice ? d.options.find((o) => o.k === answer.choice) : undefined;
  if (option) return `"${quotedInline(option.label)}"`;
  if (answer.note?.trim()) return `메모 "${quotedInline(answer.note).slice(0, 200)}"`;
  return "(답 없음)";
}

/**
 * 0.3.1(R4): 비서가 대표 말로 전한 결재 답을 대표가 앱에서 바꿨고, 앞 답이 물은 팀장에게 이미 들어갔을 수 있을 때의 답 글 머리(kind answer).
 * 머리 줄 다음에 새 답을 보통 답 글('[대표 답(원문) …]', 부르는 쪽이 formatAnswerFor 로 붙인다)로 싣고, 끝에 할 일 줄(answerChangeTail)을 붙인다.
 * 하던 턴을 멈추게 하지 않는다(다음 입력으로 들어간다): 앞 답을 전제로 한 일은 새 답에 맞게 바로잡게 한다.
 */
export function formatAnswerChangeHead(d: Pick<Decision, "title" | "options">, previous: { choice: string | null; note: string | null }): string {
  return `[대표 답 바꿈 '${quotedInline(d.title)}'] 앞서 비서가 대표 말로 전한 답(${answerLabel(d, previous)})은 취소합니다. 대표가 앱에서 직접 고른 새 답은 다음 줄입니다.`;
}
export const ANSWER_CHANGE_TAIL = "앞 답을 전제로 이미 한 일이 있으면 하던 일은 멈추지 않아도 됩니다. 새 답에 맞게 바로잡아 이어 가세요. 되돌릴 수 없는 일(배포·발송·외부 공개 등)이 이미 나갔으면 더 하지 말고 무엇이 나갔는지 보고하세요. 앞 답을 전제로 올린 결재가 있으면 ask_close 로 닫으세요.";

/** 0.2.7 묶음 4: 결재 답 전달 글. linked 는 받는 팀장 폴더로 이은 첨부(OwnerFlows.attachmentsFor). */
export function formatAnswerFor(d: Decision, linked: Attachment[], secretary = false): string {
  return [formatAnswer(d, secretary), ...attachmentLines(linked)].join("\n");
}

/** 메모와 까닭에는 대표가 바깥 글(콘솔 기록, 메일)을 붙여 넣기도 한다. 출처 줄을 흉내 낸 줄은 인용으로 바꾼다. secretary 는 guardLines 와 같다. */
export function formatTodoDone(t: Todo, secretary = false): string {
  if (t.outcome === "dropped") return `[대표] '${quotedInline(t.title)}' 필요 없음 #${t.id}\n${t.closeReason != null ? guardLines(t.closeReason, secretary) : "대표가 필요 없음으로 정리"}${t.completionFileIds?.length ? `\n대표가 올린 첨부: ${t.completionFileIds.join(", ")}` : ""}`;
  // 0.2.7 묶음 4(D1-5·D3-9): 대표가 하지 않고 맡긴 일. '했음'으로 보내지 않는다. 받는 팀장이 직접 하거나 다른 길을 찾는다.
  if (t.outcome === "delegated") return `[대표] '${quotedInline(t.title)}' 대표가 하지 않았음 — 이 일을 맡깁니다. 직접 하거나, 대표만 할 수 있는 일이면 그 까닭을 보고하세요 #${t.id}${t.completionNote != null ? `\n[대표 메모 원문]\n${guardLines(t.completionNote, secretary)}\n[대표 메모 끝]` : ""}${t.completionFileIds?.length ? `\n대표가 올린 첨부: ${t.completionFileIds.join(", ")}` : ""}`;
  return `[대표] '${quotedInline(t.title)}' 했음 #${t.id}${t.completionNote != null ? `\n[대표 완료 답 원문]\n${guardLines(t.completionNote, secretary)}\n[대표 완료 답 끝]` : ""}${t.completionFileIds?.length ? `\n대표가 올린 첨부: ${t.completionFileIds.join(", ")}` : ""}`;
}

export function formatTodoUndone(t: Todo): string {
  return `[대표] '${quotedInline(t.title)}' 아직 안 했음(체크를 풀었습니다) #${t.id}`;
}

/** 0.4.0: 대표 글과 예약의 사이(schedule-consent.ts). run 은 예약한 시각에 서버가 넣은 글, origin 은 예약할 때 쓴 원래 글이다. */
export interface ScheduledMark {
  as: "run" | "origin"; repeat: boolean; state: "waiting" | "removed" | "done"; quote: string;
  /** 그 예약으로 글이 들어간 적이 있는가 · 한 번 예약을 제때 하지 못했는가 · 예약한 말이 이 글의 일부인가. */
  sent: boolean; missed: boolean; part: boolean;
}
export interface OriginText { id: string; text: string; at: string }

export interface QuoteSource {
  id: string;
  text: string;
  /** 대표가 쓰거나 고른 시각 */
  at?: string | null;
  /** 버튼 글이면 그 결재 카드의 제목. 버튼 글만으로는 무엇에 대한 답인지 알 수 없다. */
  card?: string | null;
  /**
   * 0.3.1(문제 6): 비서가 이 대표 글을 근거로 결재에 답했으면 '결재 「제목」에 비서가 대표 말로 답한 안: 「선택지」'(여럿이면 ' / ' 로 잇는다). 모드 켜진 프로젝트에서만
   * MemberFlows.findQuoteSource 가 채운다. 'ㅇㅇ ㄱㄱ' 같은 짧은 답만 실린 팀장 지시가 무엇을 고른 것인지 알 수 있게 formatInstruction 이 원문 칸에 싣는다.
   */
  picked?: string | null;
  /** 검토 뒤(talk-11): picked 가운데 되돌리기 어려운 결재(배포·푸시·삭제·되돌리기 등)가 있다. 그러면 '문맥 확인 필요' 이름표를 그대로 둔다. */
  pickedRisky?: boolean;
  /** 0.4.0: 이 글과 예약의 사이. 예약과 상관없으면 없다. scheduled·due·limit·origin 은 schedule-consent.ts ownerMessageSource 가 채운다(limit 은 ended 일 때도 있다). */
  scheduled?: ScheduledMark;
  /** 0.4.0: 예약한 시각에 서버가 넣은 글이면 그 시각과 지금 할 일이라는 한 줄. */
  due?: string;
  /** 0.4.0: 이 글이 지금 일의 허락이 아닌(또는 물은 일에만 허락인) 까닭 한 줄. 있으면 '문맥 확인 필요'이고, 반영이나 폴더 허락의 근거로도 치지 않는다. */
  limit?: string;
  /** 0.4.0: 비서가 이 글로 답한 결재를 대표가 모두 더는 따르지 않기로 했다(decision-retire.ts). limit 도 함께 있다. */
  ended?: true;
  /** 0.4.0: 비서가 먼저 한 제안의 짧은 답이면 그 제안. 물은 일 하나의 허락이다. ownerMessageSource 만 채우고, limit 도 함께 채운다. */
  suggestion?: SuggestionReply;
  /** 0.4.0: 아침 브리핑에 한 맞장구뿐인 글이면 그 뜻. 어느 일의 허락도 아니다. ownerMessageSource 만 채우고, limit 도 함께 채운다. */
  briefingNod?: Nod;
  /** 0.4.0: 예약으로 들어온 글이면 예약할 때 쓴 대표 글 전문. 인용에서 빠진 조건과 금지를 팀장도 읽게 한다. */
  origin?: OriginText[];
}

export interface VerifiedQuote {
  text: string;
  verified: boolean;
  /** 맞은 대표 글. 일부 인용이면 전문을, 전체 인용이면 #id 와 시각을 함께 보내 판단 재료를 준다. */
  source?: QuoteSource | null;
}

/** '진행' 같은 버튼 글·짧은 글은 다른 안건의 답일 수 있다. 맞더라도 승인으로 바로 치지 말라고 표시한다. */
export function quoteNeedsContext(quote: VerifiedQuote): boolean {
  if (!quote.verified || !quote.source) return false;
  return quote.source.card != null || normalizeSpace(quote.text).length < SHORT_QUOTE || limited(quote.source);
}

const QUOTE_SOURCE_MAX = 1000;
/** 예약의 글인데 허락이 아니거나, 원래 글이 길어 잘려 나간다(조건이 뒤에 있을 수 있다). */
const limited = (source: QuoteSource): boolean => !!source.limit || originCut(source);
const originLines = (origin: readonly OriginText[] | undefined, text: (raw: string) => string): string[] =>
  (origin ?? []).map(o => `대표 글 전문(예약할 때 쓴 글) #${o.id} ${o.at}: "${text(o.text)}"`);
/** 총괄 지시와 [맡은 항목] 에 붙는 예약의 줄: 예약한 시각, 예약할 때 쓴 전문, 허락이 아닌 까닭. 예약과 상관없는 글이면 없다. */
export const scheduledLines = (source: QuoteSource): string[] => [...(source.due ? [source.due] : []), ...originLines(source.origin, raw => cut(normalizeSpace(raw))), ...(source.limit ? [source.limit] : [])];
/** 전문이 길어 그 줄에서 뒤가 잘리는가. */
export const originCut = (source: QuoteSource): boolean => !!source.origin?.some(o => normalizeSpace(o.text).length > QUOTE_SOURCE_MAX);

/**
 * 총괄 지시에 대표 원문(서버가 대표 글과 맞춰 본 인용)이 실렸다는 줄의 머리. 0.2.7 묶음 1: 30분 지연 알림은 이 줄이 든 지시도 대표의 일로 본다
 * (store.listDelayedDeliveries). 글자는 formatInstruction 이 쓰는 것과 같아야 한다(AI 에게 가는 글이라 바꾸지 않는다).
 */
export const OWNER_QUOTE_LABELS = ["사용자 요청(원문, 서버 확인)", "사용자 요청(문맥 확인 필요)"] as const;

const cut = (text: string): string => text.length > QUOTE_SOURCE_MAX ? `${text.slice(0, QUOTE_SOURCE_MAX)}…` : text;
export function formatInstruction(name: string, text: string, quote: VerifiedQuote | null): string {
  const lines = [`[총괄] ${name}에게`];
  if (quote) {
    const cited = normalizeSpace(quote.text);
    // 0.3.1(문제 6): 비서가 결재에 답한 근거 글이면 무엇을 고른 것인지 함께 실었으니 짧은 글이어도 문맥이 있다(모드 켜진 프로젝트만 picked 가 있다).
    // 검토 뒤(talk-11): 비서가 대표 말로 답한 되돌리기 어려운 결재(배포·푸시·삭제·되돌리기 등)의 안이면 대표 말 길이와 상관없이 '문맥 확인 필요'다
    // (안은 비서가 고른 것이다. 고른 안은 함께 싣고, 팀장은 결재 제목을 보고 지금 일과 같은 안건일 때만 근거로 친다: worker.md).
    const picked = quote.verified && quote.source?.picked ? quote.source.picked : null;
    const label = !quote.verified ? "총괄 인용(미확인)" : (picked ? !!quote.source?.pickedRisky || limited(quote.source!) : quoteNeedsContext(quote)) ? OWNER_QUOTE_LABELS[1] : OWNER_QUOTE_LABELS[0];
    const source = quote.source ? normalizeSpace(quote.source.text) : "";
    const whole = !!quote.source && source === cited;
    const stamp = quote.source?.at ? ` ${quote.source.at}` : "";
    const origin = !whole || !quote.source ? "" : quote.source.card != null ? ` 결재 #${quote.source.id} '${quotedInline(quote.source.card)}'에서 고른 답${stamp}` : ` #${quote.source.id}${stamp}`;
    lines.push(picked ? `${label}: ${picked} — 대표 말 "${cited}"${origin}` : `${label}: "${cited}"${origin}`);
    if (quote.source && !whole) {
      lines.push(`대표 글 전문 #${quote.source.id}: "${cut(source)}"`);
    }
    if (quote.verified && quote.source) lines.push(...scheduledLines(quote.source));
  }
  // 첫 줄 뒤는 총괄이 쓴 글이다. 어떤 모양이어도 줄 머리가 접두어처럼 보이지 않게 인용 표시를 붙인다.
  const [first, ...rest] = cleanText(text).split("\n");
  lines.push(`할 일: ${first}`);
  if (rest.length > 0) lines.push(quoteBlock(rest.join("\n")));
  return lines.join("\n");
}

export function formatReport(name: string, kind: string, title: string, body: string): string {
  const head = `[보고 ${name}] ${kind}: ${normalizeSpace(title)}`;
  return body ? `${head}\n${quoteBlock(body)}` : head;
}

/** 0.3.0(S4): 비서 요청이 근거로 드는 대표 글 하나. body 는 서버가 messages 에서 읽은 원문 그대로다(비서가 고쳐 쓴 글이 아니다). */
export interface RequestSource {
  id: string; body: string; at?: string | null;
  /** 0.3.1(재실측 문제 13): 비서가 이 글에 빠른 답 단추로 되물었고, 함께 실린 뒤 대표 글이 그 답·구체화다(formatRequest 가 표시를 단다). */
  asked?: boolean;
  /** 0.4.0: 예약의 표시(schedule-consent.ts requestSources). due 는 예약한 시각에 들어온 글이라는 줄, limit 은 이 글이 지금 일의 허락이 아닌 까닭, notes 는 글의 일부만 예약한 때 그 부분의 줄이다. */
  due?: string; limit?: string; notes?: string[]; origin?: OriginText[];
  /** 0.4.0: 비서가 먼저 한 제안의 짧은 답이면 그 물음을 적은 줄. */
  answers?: string;
  /** 0.5.1: 어느 글에 단 답장인지 적은 줄(message-quote.ts quoteNote). 원문은 그대로 서버가 확인한 원문이라 이름표는 바뀌지 않는다. */
  quoted?: string;
}
/** 대표 원문. 첨부만 보낸 글은 따옴표 없이 그렇게 적는다(대표가 쓴 말로 옮기지 않게). */
const requestWords = (source: RequestSource): string => source.body.trim() ? `"${guardLines(source.body, true)}"` : "(글 없이 첨부만 보냄)";
/** 원문 줄의 이름표와, 그 아래에 붙는 예약의 전문·줄. */
const requestLabel = (source: RequestSource): string => OWNER_QUOTE_LABELS[source.limit || source.answers ? 1 : 0];
const requestLimits = (source: RequestSource): string[] => [...(source.quoted ? [source.quoted] : []), ...(source.answers ? [source.answers] : []), ...(source.due ? [source.due] : []), ...originLines(source.origin, raw => guardLines(raw, true)), ...(source.limit ? [source.limit] : []), ...(source.notes ?? [])];

/**
 * 0.3.0(S4): 비서가 request 도구로 PM 에게 넘기는 전달 글(kind request). 모양:
 * `[비서 요청 #rq_…] 요약` / 대표 글마다 `사용자 요청(원문, 서버 확인): "원문"` 과 `#msg_… 시각` / 비서 메모는 `> ` 인용 줄 / 첨부 경로 / `할 일: ` 줄.
 * 원문 줄의 머리는 총괄 지시와 같은 OWNER_QUOTE_LABELS[0] 이다(PM 이 team_assign 의 user_quote 에 그 원문을 실으면 findQuoteSource 가 대표 글에서 찾는다).
 * 할 일 줄은 비서 턴의 배정 확인(Store.noteDelegation)의 요약이 된다. cancel 이면 같은 요청의 취소 알림이다. 취소 근거에 비상구 글이 있으면
 * (`ownerToldDirectly`) 원문 줄 뒤에 '대표가 이미 직접 말함' 한 줄이 붙는다.
 * 비서 모드에서만 쓰는 글이라 대표 원문 줄의 위조 막기는 늘 모드 쪽이다(guardLines 의 secretary).
 * shared 는 같은 대표 글이 이미 실린 다른 열린 요청이다(0.3.5): 그 글의 다른 부분을 어디서 다루는지 한 줄로 적는다.
 */
const sharedWith = (shared: readonly { id: string; summary: string }[]): string => `같은 대표 글의 다른 부분은 ${shared.map(r => `요청 #${r.id}(${normalizeSpace(r.summary)})`).join(", ")} 에서 다룹니다`;
/** 0.5.1: 비서가 넘기며 나눈 일 하나(장부의 항목 id 와 짧은 이름). */
export interface HandedTask { id: string; text: string }
/** 한 줄에 옮기는, 목록에 없는 말의 수와 길이. */
const MISSED_MAX = 5, MISSED_TEXT_MAX = 120;
/** 대표가 나중에 하라고 한 일(4-3). whole 이면 이 글로 지금 할 일이 하나도 없다. id 가 없으면 일을 나눠 적지 않는 프로젝트다. */
export interface LaterTasks { tasks: readonly { id?: string; text: string }[]; whole: boolean }
const NO_LATER: LaterTasks = { tasks: [], whole: false };
const taskLine = (task: { id?: string; text: string }): string => `- ${task.id ? `${task.id} ` : ""}${quotedInline(task.text)}`;
/** PM 이 맡길 때 고를 일의 목록. 나눈 것이 없으면 줄이 없다. missed 는 대표가 시켰지만 이 목록에 들지 않은 말이다(다 나뉘었으면 줄이 없다). */
const taskLines = (tasks: readonly HandedTask[], missed: readonly string[], later: LaterTasks): string[] => [
  ...(tasks.length ? ['시킨 일(비서가 나눔). 맡길 때 items 에 {"item":"ri_…"} 로 고른다. 잘못 나뉜 것만 quote·text 로 다시 나눈다:', ...tasks.map(taskLine)] : []),
  ...(missed.length && (tasks.length || later.tasks.length) ? [`이 목록에 없는 말(시킨 일이면 나눠 맡긴다): ${missed.slice(0, MISSED_MAX).map(w => `"${quotedInline(Array.from(w).length > MISSED_TEXT_MAX ? `${Array.from(w).slice(0, MISSED_TEXT_MAX).join("")}…` : w)}"`).join(", ")}${missed.length > MISSED_MAX ? ` 외 ${missed.length - MISSED_MAX}` : ""}`] : []),
  ...(later.tasks.length ? ["나중에 할 일(맡기지 않는다. 다시 시작하라는 글이 오면 맡긴다):", ...later.tasks.map(taskLine)] : []),
];
const LATER_TODO = "할 일: 대표가 나중에 하기로 한 일입니다. 맡기지 말고 다시 시작하라는 글을 기다리세요";
/** 요청·덧붙임 글에 실은 일의 id(taskLines). 대표 원문에도 비슷한 줄이 있을 수 있어, 쓰는 쪽이 장부에서 그 요청의 것인지 다시 본다. */
export const handedTaskIds = (text: string): string[] => [...text.matchAll(/^- (ri_\S+) /gm)].map(m => m[1]!);
export function formatRequest(id: string, summary: string, sources: readonly RequestSource[], note: string | null, attachments: Attachment[], cancel = false,
  ownerToldDirectly = false, serverDid: string | null = null, shared: readonly { id: string; summary: string }[] = [], tasks: readonly HandedTask[] = [], missed: readonly string[] = [], later: LaterTasks = NO_LATER): string {
  const head = normalizeSpace(summary);
  const lines = [`[비서 요청 #${id}${cancel ? " 취소" : ""}] ${head}`];
  for (const source of sources) {
    lines.push(`${requestLabel(source)}: ${requestWords(source)}`);
    // 0.3.1(재실측 문제 13): 비서가 되물은 앞 글이면 뒤 대표 글이 그 답이라고 같은 줄에 적는다(원문은 그대로 싣는다).
    lines.push(`#${source.id}${source.at ? ` ${source.at}` : ""}${source.asked ? " (비서가 이 글에 되물었고, 아래 대표 글이 그 답이다)" : ""}`, ...requestLimits(source));
  }
  // 취소의 근거에 비상구 글(대표가 PM·팀장에게 직접 보낸 글)이 있으면: 같은 말을 비서에게서 한 번 더 받은 것임을 알린다.
  if (cancel && ownerToldDirectly) lines.push("대표가 이미 직접 말함: 위 대표 글은 대표가 PM·팀장에게 직접 보낸 글이다. 이미 그대로 멈췄으면 다시 멈추게 하지 말고 정리만 하세요");
  if (note?.trim()) lines.push(quoteBlock(note));
  lines.push(...attachmentLines(attachments));
  // 0.3.1(T07): 취소에서 서버가 이미 한 일(지시 거두기·하던 턴 멈춤·결재 닫기). PM 이 같은 일을 다시 하지 않게 '할 일' 앞에 둔다.
  if (cancel && serverDid) lines.push(serverDid);
  if (shared.length) lines.push(`${sharedWith(shared)}. 이 요청으로는 할 일에 적은 것만 맡기세요`);
  lines.push(...taskLines(tasks, missed, later));
  // 0.3.1(문제 7): 취소한 요청의 일은 새로 맡기지 않는다(request_id 를 빼고 다시 맡겨 살리지 않게). 정리·되돌리기만 '정리:' 머리와 같은 request_id 로 맡긴다.
  lines.push(cancel
    ? `할 일: 요청 #${id} 취소(${head}). 이 요청으로 맡긴 일이 있으면 멈추게 하고, 정리한 결과를 owner_notify(알림, request_id)로 남기세요. 이 요청의 일은 새로 맡기지 않습니다(request_id 를 빼고 다시 맡기지도 않습니다). 취소한 일의 정리·되돌리기 지시만 할 일을 '${CLEANUP_PREFIX}'로 시작해 같은 request_id 로 맡기세요`
    : later.whole ? LATER_TODO : `할 일: ${head}`);
  return lines.join("\n");
}

/** 0.3.1(C2): PM 에게 가는 비서 요청·덧붙임·취소 글의 머리에서 요청 id 를 읽는다(`[비서 요청 #rq…]`, `[비서 요청 덧붙임 #rq…]`). */
export const REQUEST_HEAD = /^\[비서 요청 (?:덧붙임 )?#(\S+?)[\s\]]/;
/** 0.3.1(C2): 덧붙임 글의 머리만(PM 의 지시를 그 요청에 이을 때). */
export const REQUEST_AMEND_HEAD = /^\[비서 요청 덧붙임 #(\S+?)\]/;
/** 0.4.0: 덧붙인 일만 취소한 글의 머리(formatRequestAmendCancel). 위 덧붙임 머리에는 맞지 않는다. */
export const REQUEST_AMEND_CANCEL_HEAD = /^\[비서 요청 덧붙임 #(\S+?) 취소\]/;
/**
 * 0.3.1(문제 3): 요청·덧붙임·취소 글의 첫 줄 전부. [1] 덧붙임이면 '덧붙임 ', [2] 요청 id, [3] ' 취소'·' 보류'·' 다시 시작'(그 글일 때만), [4] 요청 요약(formatRequest·formatRequestAmend 의 head).
 * 비서 턴의 배정 확인(Store.noteDelegation)이 '할 일:' 줄(PM 에게 주는 지시문) 대신 이 요약과 종류로 대표 칸의 확인 글을 쓴다.
 */
export const REQUEST_ACK_HEAD = /^\[비서 요청 (덧붙임 )?#(\S+?)( 취소| 보류| 다시 시작)?\] ?(.*)$/;
/** 0.5.1: 시킨 일을 나중으로 미루거나 다시 시작하라는 글의 머리. [1] 요청 id, [2] '보류' 나 '다시 시작'. */
export const REQUEST_HOLD_HEAD = /^\[비서 요청 #(\S+?) (보류|다시 시작)\]/;

/**
 * 0.3.1(C2, ux-design R8): 비서가 진행 중인 요청에 대표가 덧붙인 조건을 PM 에게 넘기는 글(kind request). 새 요청이 아니다.
 * `[비서 요청 덧붙임 #rq_…] 요약` / 덧붙인 대표 글마다 원문 줄(비서 요청과 같은 머리) / 비서 메모 / 첨부 / '할 일:' 줄(같은 팀장에게 보충 지시).
 * shared 는 같은 대표 글이 함께 실린 다른 열린 요청이다(한 글로 두 요청을 함께 손봤다).
 */
export function formatRequestAmend(id: string, summary: string, sources: readonly RequestSource[], note: string | null, attachments: Attachment[], reopenedFrom: string | null = null,
  shared: readonly { id: string; summary: string }[] = [], tasks: readonly HandedTask[] = [], missed: readonly string[] = [], later: LaterTasks = NO_LATER): string {
  const head = normalizeSpace(summary);
  const lines = [`[비서 요청 덧붙임 #${id}] ${head}`];
  for (const source of sources) {
    lines.push(`${requestLabel(source)}: ${requestWords(source)}`);
    lines.push(`#${source.id}${source.at ? ` ${source.at}` : ""}`, ...requestLimits(source));
  }
  if (note?.trim()) lines.push(quoteBlock(note));
  lines.push(...attachmentLines(attachments));
  if (shared.length) lines.push(`${sharedWith(shared)}. 이 요청에는 비서 메모에 적은 것만 반영하세요`);
  // 0.3.1(문제 5): 끝난 지 몇 분 안의 요청에 덧붙였다. 서버가 그 요청을 다시 열었다(끝 알림 뒤 새로 시작하는 일이 아니라 같은 일의 조건이 바뀐 것).
  if (reopenedFrom) lines.push(`이 요청은 ${clockTime(reopenedFrom)}에 끝났다고 알렸지만 대표가 곧바로 조건을 덧붙여 서버가 다시 열었습니다. 반영한 뒤 다시 owner_notify(완료, request_id)로 알리세요`);
  lines.push(...taskLines(tasks, missed, later));
  lines.push(later.whole ? LATER_TODO : `할 일: 요청 #${id}(${head})에 대표가 덧붙인 조건. 새로 시작하지 말고, 이 요청을 맡은 팀장에게 보충 지시(team_assign, 같은 request_id, 위 대표 원문을 user_quote 로)로 반영하세요. 아직 안 나간 지시가 있으면 거두고 합쳐 다시 맡기세요`);
  return lines.join("\n");
}

/** 0.4.0: 끝난 요청에 덧붙인 일을 다시 맡기기 전에 대표가 취소했다. 요청 전체의 취소가 아니라 덧붙인 일만이다(앞서 끝난 일을 되돌리지 않게).
 * dropped 는 PM 이 이미 받은 덧붙임 가운데 취소한 것이다. 대표 글 없이 비서 메모로만 덧붙였으면 메모를, 둘 다 없으면 때를 적는다. 괄호의 전달 번호로 서버가 무엇을 거뒀는지 다시 읽는다
 * (secretary-conversation.ts cancelledIn). kept 는 PM 이 받았고 그대로 할 덧붙임, more 는 남은 덧붙임이 있는가(아직 줄에 있는 것까지)다.
 */
export function formatRequestAmendCancel(id: string, summary: string, sources: readonly RequestSource[], note: string | null, dropped: readonly { id: string; said: string; note: string; at: string }[], kept: readonly string[] = [], more = kept.length > 0): string {
  const head = normalizeSpace(summary);
  const lines = [`[비서 요청 덧붙임 #${id} 취소] ${head}`];
  for (const source of sources) lines.push(`${requestLabel(source)}: "${guardLines(source.body, true)}"`, `#${source.id}${source.at ? ` ${source.at}` : ""}`);
  if (note?.trim()) lines.push(quoteBlock(note));
  for (const one of dropped) {
    const parts = [...(one.said ? [`"${quotedInline(one.said)}"`] : []), ...(one.note ? [`비서 메모 "${quotedInline(one.note)}"`] : [])];
    lines.push(`하지 않을 덧붙임(#${one.id}): ${parts.join(" · ") || `${clockTime(one.at)}에 받은 덧붙임`}`);
  }
  for (const text of kept) lines.push(`그대로 할 덧붙임: "${quotedInline(text)}"`);
  lines.push(`할 일: 요청 #${id}(${head})에서 위 '하지 않을 덧붙임'만 하지 않습니다. 앞서 끝난 일은 되돌리지 말고 그대로 두세요. 하지 않을 덧붙임은 새로 맡기지 않습니다. ${kept.length ? "'그대로 할 덧붙임'은 이어서 하세요(이 글 때문에 하던 턴이 멈췄으면 다시 시작하세요). " : ""}${more
    ? "완료(owner_notify, request_id)는 남은 덧붙임까지 한 뒤에 알리세요" : "앞서 끝난 일의 정리가 남았으면 마치고 owner_notify(완료, request_id)로 알리세요"}`);
  return lines.join("\n");
}

/** 0.5.1: 보류·다시 시작 글의 앞부분(머리, 대표 원문, 비서 메모, 일의 목록). tasks 가 비면 요청째다. */
function holdLines(word: "보류" | "다시 시작", id: string, summary: string, sources: readonly RequestSource[], note: string | null, title: string, tasks: readonly HandedTask[]): string[] {
  const lines = [`[비서 요청 #${id} ${word}] ${normalizeSpace(summary)}`];
  for (const source of sources) lines.push(`${requestLabel(source)}: ${requestWords(source)}`, `#${source.id}${source.at ? ` ${source.at}` : ""}`, ...requestLimits(source));
  if (note?.trim()) lines.push(quoteBlock(note));
  lines.push(title, ...(tasks.length ? tasks.map(taskLine) : ["- 이 요청 전체"]));
  return lines;
}
/** 0.5.1: 대표가 일을 나중으로 미뤘다. withdrawn 은 서버가 거둔 지시 수, doers 는 이미 하고 있는 팀장, whole 이면 이 요청에 남는 일이 없다. */
export function formatRequestHold(id: string, summary: string, sources: readonly RequestSource[], note: string | null, tasks: readonly HandedTask[], did: { withdrawn: number; doers: readonly string[]; whole: boolean }): string {
  return [...holdLines("보류", id, summary, sources, note, "보류한 일(맡기지 않는다):", tasks),
    ...(did.withdrawn ? [`서버가 아직 안 나간 지시 ${did.withdrawn}건을 거뒀습니다.`] : []),
    `할 일: 위 일을 새로 맡기지 마세요. 이미 하고 있는 팀장이 있으면${did.doers.length ? `(${did.doers.join(", ")})` : ""} '${CLEANUP_PREFIX}'로 시작하는 지시로, 깨지지 않는 데까지만 하고 멈춘 뒤 어디까지 했는지 post(알림)로 남기게 하세요. 되돌리거나 지우지 않습니다. ${did.whole ? "" : "나머지 일은 그대로 합니다. "}다시 시작하라는 글이 올 때까지 기다리고, 대표에게 따로 알리지 않아도 됩니다`].join("\n");
}
/** 0.5.1: 대표가 미룬(또는 막힌) 일을 다시 시작하라고 했다. served 는 서버가 적어 둔 기다림을 풀어 스스로 시작시키는 것, done 이면 고른 일이 모두 그것이라 PM 이 맡길 것이 없다. */
export function formatRequestResume(id: string, summary: string, sources: readonly RequestSource[], note: string | null, tasks: readonly HandedTask[], served: readonly string[], done: boolean): string {
  return [...holdLines("다시 시작", id, summary, sources, note, "다시 시작할 일:", tasks), ...served,
    done ? "할 일: 대표가 다시 시작하라고 해 서버가 이미 이어서 시켰습니다. 다시 맡기지 말고 결과 보고를 기다리세요"
      : `할 일: 대표가 다시 시작하라고 했습니다. 같은 request_id ${tasks.length ? "와 위 item 으로" : "로"} 맡기세요. ${served.length ? "서버가 시작시키는 일은 빼세요. " : ""}앞서 하던 팀장이 있으면 그 팀장에게 이어서 맡기세요`].join("\n");
}

/**
 * 0.3.1(문제 7): 취소한 요청에 잇는 정리·되돌리기 지시의 머리. 할 일이 이것으로 시작해야 취소한 요청 id 로 맡길 수 있다(그 밖의 일은 취소한 요청에 잇지 않는다).
 * '[정리]'·'되돌리기:'·'[되돌리기]' 도 받는다.
 */
export const CLEANUP_PREFIX = "정리:";
const CLEANUP_HEAD = /^\s*(?:\[(?:정리|되돌리기)\]|(?:정리|되돌리기)\s*[:：])/;
/** 할 일이 취소한 일의 정리·되돌리기 지시인가(머리로 가린다). */
export function isCleanupTask(text: string | null | undefined): boolean {
  return !!text && CLEANUP_HEAD.test(cleanText(text));
}
/** formatInstruction 이 만든 지시 글의 '할 일:' 줄(없으면 null). */
export function instructionTask(text: string): string | null {
  return text.split("\n").find(line => line.startsWith("할 일: "))?.slice(5) ?? null;
}

/**
 * 0.3.0(S5): 서버가 비서에게 보내는 소식 묶음(kind news). `[소식] n건` 과 항목마다 한 줄. 항목 글은 서버가 만든 한 줄이고(카드 제목처럼 팀장이 쓴 값은
 * 따옴표 안에 넣었다), 줄 머리가 대표·총괄 글처럼 보이지 않게 한 번 더 막는다(늘 모드 쪽: '[비서 요청'·'[소식]' 머리도 막는다).
 * reference 항목(대표가 PM·팀장에게 직접 보낸 글)은 '(참고)'로 적는다.
 */
/** 소식 묶음 끝 안내(formatDigest). 비서 지침의 소식 줄과 같은 뜻이다. */
export const DIGEST_TAIL = "대표에게 알릴 것만 짧게 전하세요(끝난 일은 무엇이 바뀌었는지 쉬운 말로(커밋 번호·파일 이름 없이), 막힌 일은 까닭과 대표가 할 일, 결재는 무엇을 정하는지와 추천을 한 문장으로. 선택지는 글 아래 카드에 보이니 늘어놓지 않는다). 전할 결재가 둘 이상이면 한 글에 모으지 말고 결재마다 post에 decision_id를 넣어 하나씩 올리세요. PM이 대표 확인을 구하면 꼭 전하고 물으세요. (모음) 항목은 지난 진행 소식이라 따로 말하지 말고 한 글, 세 줄 안으로 합치되 대표에게 달라지는 것이 없으면 빼세요. 이미 말한 결재·완료와 (참고) 항목은 다시 말하지 않고, 할 말이 없으면 '네' 한 마디로 끝내세요.";

/** 0.5.0: 비서가 멈춘 동안 대표가 이미 알림으로 받은 소식의 끝 안내. */
export const DIGEST_ALERTED_TAIL = "(알림으로 전함) 항목은 비서가 답하지 못하는 동안 대표가 이미 알림으로 받은 소식입니다. 먼저 꺼내지 말고, 대표가 물으면 이것으로 답하세요.";

export function formatDigest(items: readonly { text: string; wake: boolean; kind?: string; alertedAt?: string | null }[]): string {
  const alerted = items.some(item => item.alertedAt), tell = items.some(item => item.wake && !item.alertedAt);
  const lines = items.map(item => `- ${item.alertedAt ? "(알림으로 전함) " : item.kind === "owner_quiet" ? "(모음) " : item.wake ? "" : "(참고) "}${normalizeSpace(item.text)}`);
  // 0.3.1(C3·C4): 대화 답은 턴 끝 글이다(post 는 카드·자료·단추가 필요할 때만). 결재 한 건·요청 끝 한 건은 서버가 그 답 글에 카드를 잇는다.
  // 검토 뒤(srv-5·talk-1): 이 끝 안내는 지침보다 뒤(모델 바로 앞)에 놓여 모델이 이것을 따른다. 비서 지침(secretary.md 소식 줄)과 같은 뜻으로 맞춘다:
  // 끝난 일은 쉬운 말로(커밋 번호·파일 이름 없이, 문제 15), 결재는 안마다 내용 한 줄, PM 의 확인 요청은 꼭 전하고 묻기(문제 6).
  return [`[소식] ${items.length}건`, guardLines(lines.join("\n"), true), ...(tell || !alerted ? [DIGEST_TAIL] : []), ...(alerted ? [DIGEST_ALERTED_TAIL] : [])].join("\n");
}

/** 0.2.7 묶음 1: AI 에게 주는 글의 시각 'HH:MM'(서버가 도는 Mac 의 시간대). 읽을 수 없으면 '?'. */
export function clockTime(at: string | number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "?";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 검토 뒤(talk-12): AI 에게 주는 글의 날짜 'MM-DD(요일)'(서버가 도는 Mac 의 시간대). 비서가 '금요일엔 배포 안 함' 같은 기록과 견줄 수 있게. 읽을 수 없으면 '?'. */
export function dayText(at: string | number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "?";
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}(${"일월화수목금토"[date.getDay()]})`;
}

/** 0.2.7 묶음 1: 'HH:MM부터 N분째'(AI 에게 주는 글). 시작을 모르면 빈 글. */
export function sinceText(at: string | null | undefined, now = Date.now()): string {
  if (!at || Number.isNaN(Date.parse(at))) return "";
  return `${clockTime(at)}부터 ${Math.max(0, Math.floor((now - Date.parse(at)) / 60_000))}분째`;
}

export function formatSystem(text: string): string {
  return `[시스템] ${text}`;
}

/** 판 정리 지시의 머리. 대기열에 이미 있는지, 이번 턴이 판 정리였는지 이것으로 가린다. */
export const TIDY_HEAD = formatSystem("판 정리");

/** 총괄(본사는 본사 AI)에게 넣는 판 정리 지시. 본사 AI 에게는 진행판·지금 상황 도구가 없다. */
export function formatTidy(kind: MemberKind, manual: boolean): string {
  const tools =
    kind === "root"
      ? "이미 정해졌거나 필요 없어진 결재는 `ask_close`, 끝났거나 필요 없어진 할 일은 `todo_close`."
      : "이미 정해졌거나 필요 없어진 결재는 `ask_close`, 끝났거나 필요 없어진 할 일은 `todo_close`, 진행판은 `work_set`·`work_remove`, 전체 그림은 `project_now`.";
  return [
    `${TIDY_HEAD}${manual ? "(대표가 눌렀습니다)" : ""}: 열린 결재·내 할 일·진행판·지금 상황을 지금 상태에 맞춰라.`,
    "- `board` 로 판을 보고, 대화·보고·세션 기록으로 판단한다.",
    `- ${tools}`,
    "- 3일 넘은 열린 할 일은 직접 확인할 수 있으면 확인 결과를 이유로 todo_close(done), 필요 없어졌으면 dropped로 닫는다. 대표 브라우저를 여는 확인(Aside 등)은 하지 않는다. 확인할 수 없으면 그대로 둔다. 부탁한 직원(없으면 총괄)에게 깨우지 않는 자동 안내가 가며 다음에 그 일을 할 때 확인한다. 부탁한 이가 없는 대표 본인의 할 일은 대표 화면이 알리니 안내하지 않는다.",
    "- 대표가 아직 정하지 않은 결재는 대신 닫지 않는다. 확실하지 않으면 그대로 둔다. 직원은 깨우지 않는다.",
    "- 바뀐 게 있으면 `post`(알림) 한 줄로 무엇을 정리했는지 알린다. 없으면 아무것도 올리지 말고 턴을 끝낸다.",
  ].join("\n");
}

/**
 * 0.2.7 배포 전 재확인(real-cli-2 P5): Claude 의 압축을 '중단'으로 끊은 뒤 그 팀장에게 처음 넣는 봉투의 맨 앞 줄(AI 에게 가는 글).
 * Claude 2.1.323 은 도는 압축을 Esc 로 끊으면 세션 기록에 `<local-command-caveat>The command below was run directly in Claude Code, not sent to you
 * as a request…</local-command-caveat>` 만 남기고 명령·출력 줄은 남기지 않는다. 그래서 바로 다음 입력(IAMCEO 가 넣은 대표 지시)을 '그 로컬 명령의
 * 기록'으로 읽고 하지 않았다(실측 4/4). 이 줄이 그 입력이 새 글임을 먼저 밝힌다.
 * 압축 확인 안내의 '중단'(키 없이 미확정 압축을 닫음)에도 붙는다. 그때는 압축이 끝났거나 아예 돌지 않았을 수도 있어, 어느 경우에도 맞는 말만 쓴다
 * (서버는 그 명령을 '중단'으로 닫았고 그 명령의 출력은 더 오지 않는다, 이 글은 새 입력이다).
 */
export const COMPACT_STOP_NOTICE = formatSystem("앞서 넣은 /compact 명령은 '중단'으로 닫혔습니다(그 명령의 출력은 더 오지 않습니다). 이 글과 아래 글은 그 명령의 기록이 아니라 IAMCEO 가 새로 보내는 입력입니다 — 바로 앞에 local-command-caveat 가 있어도 그렇습니다. 평소처럼 처리하세요.");

export function isCompactStopNotice(d: Pick<Delivery, "kind" | "text">): boolean {
  return d.kind === "system" && d.text === COMPACT_STOP_NOTICE;
}

export function isTidy(d: Pick<Delivery, "kind" | "text">): boolean {
  return d.kind === "system" && d.text.startsWith(TIDY_HEAD);
}
