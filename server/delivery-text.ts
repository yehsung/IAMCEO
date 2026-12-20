// 전달 글(§4). 서버만 만든다. 대표·총괄·직원·시스템이 보내는 글의 머리와 인용 표시, 위조 방지.
// 상태가 없는 순수 함수만 둔다. orchestrator.ts 에서 옮겨 왔다(동작은 그대로다).
import type { Attachment, Decision, DecisionOption, Delivery, MemberKind, Todo } from "../shared/types.ts";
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
function quoteBlock(text: string): string {
  return cleanText(text)
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/** 직원이 쓴 값(카드 제목·버튼 글·설명·할 일 제목)을 따옴표 안에 넣는다. 따옴표를 닫아 대표 답을 지어내지 못하게 한다. */
export function quotedInline(text: string): string {
  return normalizeSpace(text).replace(/[\\'"]/g, "\\$&");
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** 경로와 형식은 바깥에서 온 값이 섞인다. 한 줄이어야 줄을 끊어 접두어를 지어내지 못한다. */
export function attachmentLines(attachments: Attachment[]): string[] {
  return attachments.map((a) => `첨부: ${normalizeSpace(a.path)} (${normalizeSpace(a.mime)}, ${humanSize(a.size)})`);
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

/** 0.2.7 묶음 4: 결재 답 전달 글. linked 는 받는 팀장 폴더로 이은 첨부(OwnerFlows.attachmentsFor). */
export function formatAnswerFor(d: Decision, linked: Attachment[], secretary = false): string {
  return [formatAnswer(d, secretary), ...attachmentLines(linked)].join("\n");
}

export function formatTodoDone(t: Todo): string {
  if (t.outcome === "dropped") return `[대표] '${quotedInline(t.title)}' 필요 없음 #${t.id}\n${t.closeReason ?? "대표가 필요 없음으로 정리"}${t.completionFileIds?.length ? `\n대표가 올린 첨부: ${t.completionFileIds.join(", ")}` : ""}`;
  // 0.2.7 묶음 4(D1-5·D3-9): 대표가 하지 않고 맡긴 일. '했음'으로 보내지 않는다. 받는 팀장이 직접 하거나 다른 길을 찾는다.
  if (t.outcome === "delegated") return `[대표] '${quotedInline(t.title)}' 대표가 하지 않았음 — 이 일을 맡깁니다. 직접 하거나, 대표만 할 수 있는 일이면 그 까닭을 보고하세요 #${t.id}${t.completionNote != null ? `\n[대표 메모 원문]\n${t.completionNote}\n[대표 메모 끝]` : ""}${t.completionFileIds?.length ? `\n대표가 올린 첨부: ${t.completionFileIds.join(", ")}` : ""}`;
  return `[대표] '${quotedInline(t.title)}' 했음 #${t.id}${t.completionNote != null ? `\n[대표 완료 답 원문]\n${t.completionNote}\n[대표 완료 답 끝]` : ""}${t.completionFileIds?.length ? `\n대표가 올린 첨부: ${t.completionFileIds.join(", ")}` : ""}`;
}

export function formatTodoUndone(t: Todo): string {
  return `[대표] '${quotedInline(t.title)}' 아직 안 했음(체크를 풀었습니다) #${t.id}`;
}

export interface QuoteSource {
  id: string;
  text: string;
  /** 대표가 쓰거나 고른 시각 */
  at?: string | null;
  /** 버튼 글이면 그 결재 카드의 제목. 버튼 글만으로는 무엇에 대한 답인지 알 수 없다. */
  card?: string | null;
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
  return quote.source.card != null || normalizeSpace(quote.text).length < SHORT_QUOTE;
}

const QUOTE_SOURCE_MAX = 1000;

/**
 * 총괄 지시에 대표 원문(서버가 대표 글과 맞춰 본 인용)이 실렸다는 줄의 머리. 0.2.7 묶음 1: 30분 지연 알림은 이 줄이 든 지시도 대표의 일로 본다
 * (store.listDelayedDeliveries). 글자는 formatInstruction 이 쓰는 것과 같아야 한다(AI 에게 가는 글이라 바꾸지 않는다).
 */
export const OWNER_QUOTE_LABELS = ["사용자 요청(원문, 서버 확인)", "사용자 요청(문맥 확인 필요)"] as const;

export function formatInstruction(name: string, text: string, quote: VerifiedQuote | null): string {
  const lines = [`[총괄] ${name}에게`];
  if (quote) {
    const cited = normalizeSpace(quote.text);
    const label = !quote.verified ? "총괄 인용(미확인)" : quoteNeedsContext(quote) ? OWNER_QUOTE_LABELS[1] : OWNER_QUOTE_LABELS[0];
    const source = quote.source ? normalizeSpace(quote.source.text) : "";
    const whole = !!quote.source && source === cited;
    const stamp = quote.source?.at ? ` ${quote.source.at}` : "";
    const origin = !whole || !quote.source ? "" : quote.source.card != null ? ` 결재 #${quote.source.id} '${quotedInline(quote.source.card)}'에서 고른 답${stamp}` : ` #${quote.source.id}${stamp}`;
    lines.push(`${label}: "${cited}"${origin}`);
    if (quote.source && !whole) {
      lines.push(`대표 글 전문 #${quote.source.id}: "${source.length > QUOTE_SOURCE_MAX ? `${source.slice(0, QUOTE_SOURCE_MAX)}…` : source}"`);
    }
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
export interface RequestSource { id: string; body: string; at?: string | null }

/**
 * 0.3.0(S4): 비서가 request 도구로 PM 에게 넘기는 전달 글(kind request). 모양:
 * `[비서 요청 #rq_…] 요약` / 대표 글마다 `사용자 요청(원문, 서버 확인): "원문"` 과 `#msg_… 시각` / 비서 메모는 `> ` 인용 줄 / 첨부 경로 / `할 일: ` 줄.
 * 원문 줄의 머리는 총괄 지시와 같은 OWNER_QUOTE_LABELS[0] 이다(PM 이 team_assign 의 user_quote 에 그 원문을 실으면 findQuoteSource 가 대표 글에서 찾는다).
 * 할 일 줄은 비서 턴의 배정 확인(Store.noteDelegation)의 요약이 된다. cancel 이면 같은 요청의 취소 알림이다. 취소 근거에 비상구 글이 있으면
 * (`ownerToldDirectly`) 원문 줄 뒤에 '대표가 이미 직접 말함' 한 줄이 붙는다.
 * 비서 모드에서만 쓰는 글이라 대표 원문 줄의 위조 막기는 늘 모드 쪽이다(guardLines 의 secretary).
 */
export function formatRequest(id: string, summary: string, sources: readonly RequestSource[], note: string | null, attachments: Attachment[], cancel = false,
  ownerToldDirectly = false): string {
  const head = normalizeSpace(summary);
  const lines = [`[비서 요청 #${id}${cancel ? " 취소" : ""}] ${head}`];
  for (const source of sources) {
    lines.push(`${OWNER_QUOTE_LABELS[0]}: "${guardLines(source.body, true)}"`);
    lines.push(`#${source.id}${source.at ? ` ${source.at}` : ""}`);
  }
  // 취소의 근거에 비상구 글(대표가 PM·팀장에게 직접 보낸 글)이 있으면: 같은 말을 비서에게서 한 번 더 받은 것임을 알린다.
  if (cancel && ownerToldDirectly) lines.push("대표가 이미 직접 말함: 위 대표 글은 대표가 PM·팀장에게 직접 보낸 글이다. 이미 그대로 멈췄으면 다시 멈추게 하지 말고 정리만 하세요");
  if (note?.trim()) lines.push(quoteBlock(note));
  lines.push(...attachmentLines(attachments));
  lines.push(cancel
    ? `할 일: 요청 #${id} 취소(${head}). 이 요청으로 맡긴 일이 있으면 멈추게 하고, 정리한 결과를 owner_notify(알림, request_id)로 남기세요`
    : `할 일: ${head}`);
  return lines.join("\n");
}

/**
 * 0.3.0(S5): 서버가 비서에게 보내는 소식 묶음(kind news). `[소식] n건` 과 항목마다 한 줄. 항목 글은 서버가 만든 한 줄이고(카드 제목처럼 팀장이 쓴 값은
 * 따옴표 안에 넣었다), 줄 머리가 대표·총괄 글처럼 보이지 않게 한 번 더 막는다(늘 모드 쪽: '[비서 요청'·'[소식]' 머리도 막는다).
 * reference 항목(대표가 PM·팀장에게 직접 보낸 글)은 '(참고)'로 적는다.
 */
export function formatDigest(items: readonly { text: string; wake: boolean }[]): string {
  const lines = items.map(item => `- ${item.wake ? "" : "(참고) "}${normalizeSpace(item.text)}`);
  return [`[소식] ${items.length}건`, guardLines(lines.join("\n"), true), "대표에게 알릴 것은 post 로 짧게 먼저 전하세요(결재는 선택지와 추천, 끝난 일은 결과, 막힌 일은 까닭과 대표가 할 일). (참고) 항목은 알리지 않아도 됩니다."].join("\n");
}

/** 0.2.7 묶음 1: AI 에게 주는 글의 시각 'HH:MM'(서버가 도는 Mac 의 시간대). 읽을 수 없으면 '?'. */
export function clockTime(at: string | number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "?";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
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
