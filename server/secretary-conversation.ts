// 0.3.1 비서 대화(.pumasi/secretary/SPEC-0.3.1.md §3 C2·C3·C4·C6). 비서에게 가는 봉투와 비서 글을 서버가 다듬는 조각만 둔다.
// - C2 모으기(gatherDeadline), C3 판 요약(boardDigest)·턴 끝 글 거르기(secretaryAnswerText), C4 겹침 막기(handledNewsItems)·결재·요청 잇기(newsLinks),
//   C6 이어받기(handoverText).
// - 시각·상수는 여기서 정하고(SECRETARY_CHAT), 언제 부르는지는 Orchestrator(pumpOnce·onTurnEnd)와 flows(member·secretary)가 정한다.
// - AI 에게 주는 글이라 shared/server-text.ts 에 넣지 않는다(server/secretary.ts 와 같은 원칙). 대표가 보는 글은 server-text 코드로 남긴다.
// - 이 파일은 store.ts 의 값을 가져오지 않는다(타입만): Store 가 secretary-book.ts 를 가져오고, 이 파일은 그 위에 선다.
import type { Decision, Delivery, Member, Message, MessageMemory, OwnerRequest, OwnerRequestStage } from "../shared/types.ts";
import { bracketed, clockTime } from "./delivery-text.ts";
import { projectRules } from "./project-rules.ts";
import { clipLine, secretaryBook, type DigestItem } from "./secretary-book.ts";
import { PM_LABEL } from "./secretary.ts";
import type { Store } from "./store.ts";

/**
 * 0.3.1 비서 대화의 설정 상수. §6 실측(M4·M6)으로 고르는 갈래는 여기서 끈다(Orchestrator 의 시간 설정 secretary* 로 시험이 덮는다).
 */
export const SECRETARY_CHAT = {
  /** C2 모으기: 비서가 받는 대표 글은 펌프 전에 이만큼 모은다. 새 대표 글이 오면 다시 잰다. */
  gatherMs: 1_800,
  /** C2 모으기: 첫 글부터 이보다 오래 모으지 않는다. */
  gatherMaxMs: 6_000,
  /** C2: 소식만 받은 비서 턴에 대표 글이 오면(아직 대답 도구 전) 그 턴을 멈추고 대표 글 + 그 소식을 한 봉투로 다시 넣는다. §6 M6 에서 멈춤을 못 견디면 false. */
  restartNewsTurn: true,
  /** C3 꼬리 끊기: 비서가 답한(post·request.reply) 뒤 이만큼 도구 호출이 없고 새 대표 글·소식이 기다리면 그 턴을 멈춘다. 0 이면 끈다. */
  tailCutMs: 2_000,
  /**
   * C3 꼬리 끊기(검토 engine-1): 답한 뒤 모델이 다음 도구(예: request.reply 뒤 그 요청 id 로 rule(decision), 대표 답 뒤 결재 소식 post)를 만드는 왕복을 끊지 않는다.
   * Gemini(agy)는 답(마지막 도구) 뒤 새 모델 호출(PreInvocation 훅)이 시작됐으면 그 호출 뒤 이만큼 기다린다. 모델 호출 신호가 없으면(Claude·Codex, 훅 기록이 없는 agy)
   * 마지막 도구 뒤 이만큼 기다린다(모델 왕복보다 길게). agy 의 빈 마무리 재시도(15~17초 간격)는 그 사이에 끊는다.
   */
  tailModelMs: 8_000,
  /** C3 준비 턴(Gemini 비서의 첫 턴 도구 정의 읽기 없애기). §6 M4 로 고른다: 지금은 지침의 도구 예로 먼저 본다(끔). */
  prepTurn: false,
  /** C3 판 요약 상한(글자). */
  boardDigestMax: 1_200,
  /** C6 이어받기 상한(글자). */
  handoverMax: 3_000,
  /** C3 비서 압축: 쉬는 때만, 문맥 기준(compactAtPct)의 이 비율에서 한다(깨우는 글 앞에서는 하지 않는다). */
  idleCompactRatio: 0.6,
  /** T11: 답 전에 오류로 끝난 비서 턴의 같은 봉투를 서버가 다시 넣는 횟수. */
  errorRetries: 1,
  /** R1(ux-design S3): 비서 턴이 이만큼 도구 호출도 글도(Gemini 는 모델 호출 훅도) 없으면 답 상태에 slow 를 싣는다(앱: '오래 걸리고 있어요' + 멈추기). */
  slowMs: 45_000,
  /** R1(critic C4): 하는 일(doing)이 바뀌어 대표 글 사건을 낼 때 같은 비서는 이만큼에 한 번까지만(옛 앱이 사건마다 상태를 다시 읽는다). */
  doingEmitGapMs: 2_000,
  /** R1: Gemini 비서 턴 동안 agy 훅 기록(PreInvocation = 모델 호출)을 읽는 간격. */
  geminiHookPollMs: 1_000,
} as const;

/** 판 요약 머리. 지침(server/roles/secretary.md '입력')이 이 앞부분으로 알아본다. */
export const BOARD_DIGEST_HEAD = "[판 요약 · 서버가 붙임, 대표 말 아님]";
/** 이어받기 머리. 지침이 이 앞부분으로 알아본다. */
export const HANDOVER_HEAD = "[이어받기 · 서버가 붙임]";
/** 준비 턴 글(C3, 설정 상수 prepTurn). 이 글만 받은 턴의 끝 글은 대표에게 남기지 않는다. */
export const PREP_TURN_TEXT = "[시스템] 준비 턴: 대표 말이 아니다. 쓸 IAMCEO 도구(board·requests·request·post·decision_answer·rule)의 인자 모양만 확인하고, 아무 도구도 부르지 말고 글 없이 바로 끝내세요.";

/** 요청 단계의 일상어(비서·PM 이 대표에게 그대로 옮길 수 있게). agent-tools.ts 의 requests·board 와 같은 글이다. */
export const STAGE_TEXT: Record<OwnerRequestStage, string> = {
  received: "받음", accepted: "PM 접수", assigned: "팀장에게 맡김", in_progress: "진행 중", reported: "팀장 보고 끝, PM 정리 중",
  done: "끝남", blocked: "막힘", dropped: "취소",
};

/** 걸린 시간 'N시간 M분'(1시간이 안 되면 'M분'). */
export function elapsedText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분` : `${minutes}분`;
}

// ---- C2 모으기 ----

/** 이 전달이 비서에게 간 대표 글인가(받는 이 없음 = 비서 칸). */
export function isOwnerChat(d: Pick<Delivery, "kind" | "refType" | "refId" | "wake">): boolean {
  return d.kind === "user_message" && d.refType === "message" && !!d.refId && d.wake;
}

/**
 * C2: 비서에게 줄 선 대표 글을 언제 넣을지. 아직 넣지 않은 대표 글 가운데 가장 늦은 것 + gatherMs, 다만 가장 이른 것 + gatherMaxMs 를 넘지 않는다.
 * 대표 글이 없으면 null(모으지 않는다: 소식·결재 답 등은 지금 그대로 곧바로 나간다). 시각은 전달이 줄 선 때(createdAt, 서버 시각)다.
 */
export function gatherDeadline(pending: readonly Pick<Delivery, "kind" | "refType" | "refId" | "wake" | "createdAt">[], gatherMs: number = SECRETARY_CHAT.gatherMs, maxMs: number = SECRETARY_CHAT.gatherMaxMs): number | null {
  if (gatherMs <= 0) return null;
  const times = pending.filter(isOwnerChat).map(d => Date.parse(d.createdAt)).filter(Number.isFinite);
  if (!times.length) return null;
  return Math.min(Math.max(...times) + gatherMs, Math.min(...times) + Math.max(maxMs, gatherMs));
}

// ---- C3 판 요약 ----

const STATUS_TEXT: Record<Member["status"], string> = {
  working: "일하는 중", waiting: "결재 기다림", idle: "쉬는 중", blocked: "승인 창 앞에서 멈춤", asleep: "잠듦", offline: "꺼짐", error: "오류로 멈춤",
};

/** 판 요약의 한 줄: 보이는 글(text)과 '앞과 같음'을 가리는 열쇠(key, 경과 시간처럼 저절로 바뀌는 것은 뺀다). */
interface DigestLine { text: string; key: string }

/** 최근 24시간 안에 끝난(끝남·취소) 요청 최근 limit 개(끝난 차례의 역순). board·판 요약이 함께 쓴다. */
export function recentClosedRequests(store: Pick<Store, "db">, projectId: string, now = Date.now(), limit = 5): OwnerRequest[] {
  const since = new Date(now - 24 * 3_600_000).toISOString();
  return secretaryBook(store).list(projectId, 20).closed.filter(r => (r.closedAt ?? "") >= since).slice(0, limit);
}

/** 결재 한 장을 판 요약·board 한 줄로(제목·물은 이·선택지·추천과 그 까닭·메모가 필요한 선택지·자료·내용 앞부분). */
function decisionLine(store: Pick<Store, "getConductor">, d: Decision, detailMax: number): DigestLine {
  const asked = d.memberId && store.getConductor(d.projectId)?.id === d.memberId ? PM_LABEL : d.who;
  const options = d.options.map(o => `${o.k} ${bracketed(clipLine(o.label, 40))}${o.k === d.rec ? `(추천${o.desc ? `: ${clipLine(o.desc, 80)}` : ""})` : ""}`).join(" / ");
  const memo = d.options.filter(o => o.needsNote).map(o => o.k);
  const parts = [
    `- ${d.id} ${bracketed(clipLine(d.title, 80))}`, `물은 이 ${asked}`,
    ...(d.kind ? ["대표가 앱에서 직접 누르는 카드"] : options ? [`선택지 ${options}`] : ["자유 답"]),
    ...(memo.length ? [`메모가 필요한 선택지 ${memo.join(",")}`] : []),
    ...(d.fileId ? [`자료 ${d.fileId}`] : []),
    ...(d.detail.trim() && detailMax > 0 ? [`내용 ${bracketed(clipLine(d.detail, detailMax))}`] : []),
  ];
  const text = parts.join(" · ");
  return { text, key: text };
}

/** 요청 한 줄(요약·단계·담당·경과·막힌 까닭·조건 바뀜). */
function requestLine(r: OwnerRequest, now: number): DigestLine {
  const names = [...new Set(r.links.map(l => l.memberName ?? l.memberId))];
  const fixed = [
    `- ${r.id} ${bracketed(clipLine(r.summary, 80))}`, STAGE_TEXT[r.stage],
    ...(names.length ? [`담당 ${names.join(", ")}`] : []),
    ...(r.stage === "blocked" && r.closeNote ? [`막힌 까닭 ${bracketed(clipLine(r.closeNote, 120))}`] : []),
    ...(r.amendedAt ? [`조건 바뀜 ${clockTime(r.amendedAt)}`] : []),
  ];
  return { text: [...fixed.slice(0, 2), `${elapsedText(now - Date.parse(r.createdAt))}째`, ...fixed.slice(2)].join(" · "), key: fixed.join(" · ") };
}

/**
 * C3(ux-design L1): 비서 봉투 맨 앞에 서버가 붙이는 '판 요약'. 열린 결재(제목·물은 이·선택지·추천·메모)·열린 요청(요약·단계·담당·경과·막힌 까닭)·
 * 최근 24시간 끝난 요청 5개(결과 한 줄)·팀 한 줄씩(이름·상태·지금 일)·프로젝트 지금 상황. 상한(max 글자)을 넘으면 뒤를 자르고 board 로 미룬다.
 * key 는 경과 시간·시각을 뺀 열쇠다(앞 봉투와 같으면 '앞과 같음'만 싣는다, Orchestrator).
 */
export function boardDigest(store: Store, secretary: Pick<Member, "id" | "projectId">, now = Date.now(), max: number = SECRETARY_CHAT.boardDigestMax): { text: string; key: string; same: string } {
  const projectId = secretary.projectId;
  const project = store.requireProject(projectId);
  const head = `${BOARD_DIGEST_HEAD} ${clockTime(now)} 기준`;
  const lines: DigestLine[] = [];
  const decisions = store.listOpenDecisions(projectId);
  if (decisions.length) {
    lines.push({ text: `결재 대기 ${decisions.length}:`, key: `d${decisions.length}` });
    // 결재가 적으면 내용을 길게(300자), 많으면 짧게 싣는다(상한 안에서 모든 카드의 제목·선택지가 보이게).
    const detailMax = decisions.length <= 2 ? 300 : decisions.length <= 4 ? 100 : 0;
    for (const d of decisions) lines.push(decisionLine(store, d, detailMax));
  }
  const book = secretaryBook(store);
  const requests = book.available() ? book.list(projectId, 0).open : [];
  if (requests.length) {
    lines.push({ text: `요청 진행 ${requests.length}:`, key: `r${requests.length}` });
    for (const r of requests) lines.push(requestLine(r, now));
  }
  const closed = book.available() ? recentClosedRequests(store, projectId, now) : [];
  if (closed.length) {
    lines.push({ text: "최근 끝난 요청(24시간):", key: "c" });
    for (const r of closed) {
      const text = `- ${r.id} ${bracketed(clipLine(r.summary, 80))} ${r.closedAt ? `${clockTime(r.closedAt)} ` : ""}${r.stage === "dropped" ? "취소" : "끝"}${r.closeNote ? ` · ${bracketed(clipLine(r.closeNote, 120))}` : ""}`;
      lines.push({ text, key: text });
    }
  }
  if (!decisions.length && !requests.length) lines.push({ text: "열린 결재·요청 없음.", key: "none" });
  const team = store.listMembers(projectId).filter(m => m.id !== secretary.id && m.kind !== "secretary");
  if (team.length) {
    lines.push({ text: "팀:", key: "t" });
    for (const m of team) {
      const name = m.kind === "conductor" ? PM_LABEL : m.name;
      const doing = m.now?.trim() ? (m.status === "working" ? ` · 지금 ${bracketed(clipLine(m.now, 60))}` : ` · 마지막 일 ${bracketed(clipLine(m.now, 60))}`) : "";
      const text = `- ${name} · ${STATUS_TEXT[m.status] ?? m.status}${doing}`;
      lines.push({ text, key: text });
    }
  }
  if (project.now?.trim()) {
    const text = `지금 상황: ${clipLine(project.now, 200)}`;
    lines.push({ text, key: text });
  }
  // 상한 안에서 줄을 싣고, 넘치면 남은 줄 수를 알리고 board 로 미룬다.
  const out: string[] = [head];
  let size = head.length;
  let cut = 0;
  for (const line of lines) {
    if (cut || size + 1 + line.text.length > max - 24) { cut++; continue; }
    out.push(line.text);
    size += 1 + line.text.length;
  }
  if (cut) out.push(`(더 있음 ${cut}줄: board)`);
  return { text: out.join("\n"), key: lines.map(l => l.key).join("\n"), same: `${head}: 앞과 같음` };
}

// ---- C3 대화 답 = 턴 끝 글 ----

/**
 * 대표에게 하는 말이 아니라 도구 결과를 혼잣말로 설명한 줄('대표님께 답을 남겼습니다', '대표님에게 답변했습니다', 'I told the CEO …').
 * 검토 뒤(engine-8): '대표님께' 뒤에는 그 도구 결과를 가리키는 말(답·글·소식·카드 …, 앞에 짧은 꾸밈말)과 동사만 온다. 예전에는 아무 글 80자를 받아
 * '대표님께 말씀드린 대로 PM에게 전했어요' 같은 해요체 답까지 혼잣말로 걸렀다. 다른 받는 이(…에게·께·한테)나 '대로'가 끼면 혼잣말이 아니다.
 */
const MONOLOGUE = [
  /^(?:(?:이미|방금|위와 같이|위처럼)\s*)?대표(?:님)?(?:께|에게|한테)\s*(?:(?:(?!에게|께|한테|대로).){0,20}?(?:답|답변|답장|글|메시지|소식|알림|카드|결과|내용|안내|요약)(?:을|를|으로|로)?\s*)?(?:남겼|답했|답변했|답장했|전했|전달했|알렸|보냈|올렸|공유했|안내했|말씀드렸|인사했)(?:습니다|어요|다)[.。!]?$/u,
  /^(?:i(?:'ve| have)?\s+)?(?:told|informed|replied to|updated|notified|let)\s+the\s+(?:ceo|owner|user|boss)\b/i,
  /^(?:posted|replied|sent)\s+(?:the\s+)?(?:reply|answer|message|update)\b/i,
];

/**
 * C3: 비서의 턴 끝 글을 대표에게 남길 답으로 다듬는다. 앞뒤 빈칸을 떼고, 혼잣말 줄은 뺀다(검토 뒤: 혼잣말 줄과 답 줄이 섞이면 답 줄만 남긴다).
 * 혼잣말뿐이면 null(활동에만 남긴다). 내부 번호 지우기는 부르는 쪽이 한다.
 */
export function secretaryAnswerText(finalText: string): string | null {
  const text = finalText.trim();
  if (!text) return null;
  const monologue = (line: string) => MONOLOGUE.some(re => re.test(line.trim()));
  const lines = text.split("\n");
  if (!lines.some(line => line.trim() && monologue(line))) return text;
  const kept = lines.filter(line => !line.trim() || !monologue(line)).join("\n").trim();
  return kept || null;
}

// ---- 지금 턴의 봉투(C2 replyTo, C4 잇기) ----

/** 이 비서의 지금 턴(끝나지 않은 실행)에 실린 전달(봉투 차례). 턴이 없으면 빈 목록. */
export function turnDeliveries(store: Pick<Store, "listPendingExecutions" | "getDelivery">, memberId: string): Delivery[] {
  const out: Delivery[] = [];
  for (const run of store.listPendingExecutions()) {
    if (run.memberId !== memberId) continue;
    for (const id of run.deliveryIds) { const d = store.getDelivery(id); if (d) out.push(d); }
  }
  return out;
}

/** C2: 이 봉투(전달 목록)의 마지막 대표 글(가장 늦게 쓴 것). 비서 글의 replyTo. 대표 글이 없는 봉투(소식뿐)면 null. */
export function replyTarget(store: Pick<Store, "getMessage">, deliveries: readonly Delivery[]): string | null {
  let best: Message | null = null;
  for (const d of deliveries) {
    if (!isOwnerChat(d)) continue;
    const m = store.getMessage(d.refId!);
    if (m?.mine && (!best || m.at > best.at || (m.at === best.at && m.id > best.id))) best = m;
  }
  return best?.id ?? null;
}

/** news 전달 하나가 실은 소식 항목(그 전달을 보낸 창의 항목). 창을 찾지 못하면 빈 목록. */
export function newsItems(store: Pick<Store, "db">, deliveryId: string): DigestItem[] {
  const book = secretaryBook(store);
  if (!book.available()) return [];
  const window = book.windowByDelivery(deliveryId);
  return window ? book.items(window.id) : [];
}

/** 소식 항목이 다루는 결재 id(결재 열림, 결재를 단 PM 알림). 없으면 null. */
function itemDecision(store: Pick<Store, "getMessage">, item: DigestItem): string | null {
  if (item.refType === "decision" && item.refId) return item.refId;
  if (item.kind === "owner_notify" && item.refType === "message" && item.refId) return store.getMessage(item.refId)?.decisionId ?? null;
  return null;
}

/** 소식 항목이 다루는 요청 id(요청 끝·막힘). 없으면 null. */
function itemRequest(item: DigestItem): string | null {
  return (item.kind === "request_done" || item.kind === "request_blocked") && item.requestId ? item.requestId : null;
}

/**
 * C4(ux-design R7): 이 봉투가 실은 소식에 결재가 한 건이면 그 결재(아직 열린 것), 요청 끝·막힘이 한 건이면 그 요청을 비서 글에 잇는다
 * (앱이 비서 칸에 결재 카드·요청 카드를 그리고, 서버는 같은 소식을 다시 넣지 않는다). since(이 턴이 시작한 때) 뒤에 이미 같은 것을 이은 비서 글이 있으면 잇지 않는다.
 * already.decisionId: 비서가 직접 실은 결재(있으면 결재는 잇지 않는다).
 */
export function newsLinks(store: Store, secretary: Pick<Member, "id" | "projectId">, deliveries: readonly Delivery[], already: { decisionId?: string | null }, since: string | null): { decisionId?: string; requestId?: string } {
  const news = deliveries.filter(d => d.kind === "news");
  if (!news.length) return {};
  const items = news.flatMap(d => newsItems(store, d.id)).filter(item => item.wake);
  const decisions = [...new Set(items.map(item => itemDecision(store, item)).filter((id): id is string => !!id))];
  const requests = [...new Set(items.map(itemRequest).filter((id): id is string => !!id))];
  const linked = (column: "decision_id" | "request_id", id: string) => !!since && !!store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND ${column} = ? LIMIT 1`).get(secretary.projectId, secretary.id, since, id);
  const out: { decisionId?: string; requestId?: string } = {};
  if (!already.decisionId && decisions.length === 1 && store.getDecision(decisions[0]!)?.status === "open" && !linked("decision_id", decisions[0]!)) out.decisionId = decisions[0]!;
  if (requests.length === 1 && hasMessageRequestColumn(store) && !linked("request_id", requests[0]!)) out.requestId = requests[0]!;
  return out;
}

/**
 * 검토 뒤(compat-3): 이 봉투의 소식으로 본 비서 답 글의 종류. 요청 막힘(PM 막힘 알림 포함)이 있으면 '막힘', 요청 끝(PM 완료 알림 포함)이 있으면 '완료', 아니면 '답변'.
 * 모드가 켜진 프로젝트에서는 PM·팀장의 완료·막힘 글이 팀 소식 칸이라 푸시가 없다. 비서가 그 소식을 턴 끝 글로 전해도 늘 '답변'이면 iPhone 완료·막힘 푸시가
 * 사라졌다(0.3.0 은 비서가 post(kind 완료·막힘)로 전해 푸시가 났다). 새 푸시 종류가 아니다(push/events.ts message 가 완료·막힘을 알린다).
 */
export function newsAnswerKind(store: Store, deliveries: readonly Delivery[]): "완료" | "막힘" | "답변" {
  const items = deliveries.filter(d => d.kind === "news").flatMap(d => newsItems(store, d.id)).filter(item => item.wake);
  const notifyKind = (item: DigestItem) => item.kind === "owner_notify" && item.refType === "message" && item.refId ? store.getMessage(item.refId)?.kind ?? null : null;
  if (items.some(item => item.kind === "request_blocked" || notifyKind(item) === "막힘")) return "막힘";
  if (items.some(item => item.kind === "request_done" || notifyKind(item) === "완료")) return "완료";
  return "답변";
}

/**
 * 검토 뒤(engine-9·flows-6·engine-7): 대표 말에 대한 답으로 칠 비서 글. 턴 끝 답·request.reply 글(제목 없음)은 늘 답이다. post 는 결재 카드(decision_id, 서버가 이은 것 포함)와
 * 소식 글(kind 완료·막힘·알림)이 아닐 때만 답이다(요청 카드가 소식 말풍선 아래 붙거나, 결재 카드 post 만으로 대표 질문이 '답함'이 되지 않게).
 */
export const SECRETARY_ANSWER_SQL = "(title = '' OR (decision_id IS NULL AND kind NOT IN ('완료','막힘','알림')))";
export function isSecretaryAnswer(message: Pick<Message, "title" | "decisionId" | "kind">): boolean {
  return !message.title || (!message.decisionId && !["완료", "막힘", "알림"].includes(message.kind));
}

/** 이 직원의 지금 턴이 시작한 때(끝나지 않은 실행 가운데 가장 이른 것). 턴이 없으면 null. */
export function turnStartAt(store: Pick<Store, "listPendingExecutions">, memberId: string): string | null {
  const runs = store.listPendingExecutions().filter(run => run.memberId === memberId);
  return runs.length ? runs.map(run => run.createdAt).sort()[0]! : null;
}

const requestColumn = new WeakMap<object, boolean>();
/** messages.request_id 열이 있는가(openDb 가 늘 더한다. 이주만 돈 시험 DB 에는 없다). */
export function hasMessageRequestColumn(store: Pick<Store, "db">): boolean {
  let known = requestColumn.get(store.db);
  if (known === undefined) {
    known = (store.db.query("PRAGMA table_info(messages)").all() as { name: string }[]).some(c => c.name === "request_id");
    requestColumn.set(store.db, known);
  }
  return known;
}

// ---- C4 겹침 막기 ----

/**
 * C4: 비서에게 넣으려는 소식 전달의 항목 가운데, 그 항목이 생긴 뒤 비서 글이 이미 decisionId·requestId 로 다룬 것(대표에게 이미 전함).
 * 결재 열림·결재를 단 PM 알림은 decision_id, 요청 끝·막힘은 request_id 로 본다. 남은 항목과 뺀 항목을 돌려준다.
 */
export function handledNewsItems(store: Store, secretary: Pick<Member, "id" | "projectId">, deliveryId: string): { keep: DigestItem[]; dropped: DigestItem[] } {
  const items = newsItems(store, deliveryId);
  const withRequest = hasMessageRequestColumn(store);
  const handled = (item: DigestItem): boolean => {
    const decision = itemDecision(store, item);
    if (decision && store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND decision_id = ? AND at >= ? LIMIT 1").get(secretary.projectId, secretary.id, decision, item.createdAt)) return true;
    const request = itemRequest(item);
    return !!request && withRequest && !!store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND request_id = ? AND at >= ? LIMIT 1").get(secretary.projectId, secretary.id, request, item.createdAt);
  };
  const keep: DigestItem[] = [], dropped: DigestItem[] = [];
  for (const item of items) (item.wake && handled(item) ? dropped : keep).push(item);
  return { keep, dropped };
}

// ---- C6 이어받기 ----

interface ChatRow { id: string; at: string; mine: number; member_id: string | null; who: string; kind: string; title: string; body: string }

/**
 * C6(T14): 비서가 새 세션으로 뜨거나(모드 켬·CLI 바꿈·세션 잃음) 모드를 다시 켰을 때 첫 봉투 앞에 붙이는 '이어받기'. 대표 칸 최근 20개(시각·누가·한 줄),
 * 비서가 없던 동안의 대표↔총괄 대화(최근 10개), 결정 기록 머리. 열린 요청·결재는 같은 봉투의 판 요약에 있다. 실을 것이 없으면 null.
 * exclude: 이 봉투에 함께 실린 대표 글(겹쳐 싣지 않는다).
 */
export function handoverText(store: Store, secretary: Pick<Member, "id" | "projectId">, exclude: ReadonlySet<string> = new Set(), max: number = SECRETARY_CHAT.handoverMax): string | null {
  const projectId = secretary.projectId;
  const conductor = store.getConductor(projectId);
  let rows: ChatRow[];
  try {
    rows = (store.db.query("SELECT id, at, mine, member_id, who, kind, title, body FROM messages WHERE project_id = ? AND channel IS NULL ORDER BY at DESC, rowid DESC LIMIT 60").all(projectId) as ChatRow[])
      .filter(r => !exclude.has(r.id)).reverse();
  } catch { rows = []; }
  const lastMine = [...rows].reverse().find(r => r.member_id === secretary.id)?.at ?? "";
  // 비서가 마지막으로 말한 뒤 총괄이 대표 칸에 말했다: 모드가 꺼져 있던 동안의 대표↔총괄 대화다.
  const away = conductor && rows.some(r => r.member_id === conductor.id && r.at > lastMine)
    ? rows.filter(r => r.at > lastMine && (r.mine === 1 || r.member_id === conductor.id)).slice(-10) : [];
  const awayIds = new Set(away.map(r => r.id));
  const recent = rows.filter(r => !awayIds.has(r.id)).slice(-20);
  const label = (r: ChatRow) => r.mine === 1 ? "대표" : r.member_id === secretary.id ? "비서" : conductor && r.member_id === conductor.id ? "총괄(PM)" : r.member_id ? clipLine(r.who || "팀원", 20) : "시스템";
  const line = (r: ChatRow) => `- ${clockTime(r.at)} ${label(r)}: ${bracketed(clipLine(r.title?.trim() || r.body || r.kind, 120))}`;
  const rules = projectRules(store).list(projectId);
  if (!recent.length && !away.length && !rules.length) return null;
  const out = [`${HANDOVER_HEAD} 새로 이어받은 세션이라 서버가 앞 대화를 옮겨 붙였다(대표 말 아님). 이어받았다고 말하지 않는다. 여기 없는 지난 일은 추측하지 않는다.`];
  if (recent.length) out.push("대표 칸 최근 대화(오래된 것부터):", ...recent.map(line));
  if (away.length) out.push("비서가 없던 동안 대표↔총괄 대화(최근 10개):", ...away.map(line));
  if (rules.length) out.push(`결정 기록 ${rules.length}개(지침 맨 앞 '대표 결정 기록'). 최근: ${rules.slice(-3).map(r => bracketed(clipLine(r.text, 60))).join(", ")}`);
  out.push("열린 요청·결재는 판 요약에 있다.");
  let text = out.join("\n");
  // 상한을 넘으면 오래된 대화 줄부터 뺀다(머리·끝 줄은 남긴다).
  while (text.length > max) {
    const at = out.findIndex(l => l.startsWith("- "));
    if (at < 0) break;
    out.splice(at, 1);
    text = out.join("\n");
  }
  return text;
}

/**
 * 0.3.1(C6·T22): 비서 모드를 꺼 총괄로 돌아온 세션의 인계 글에 붙이는 이어받기. 모드가 켜진 동안 대표 칸(대표↔비서) 최근 20개. 없으면 null.
 * 총괄은 그 대화를 본 적이 없어 '방금 비서한테 뭐라고 했지?'에 답하지 못했다.
 */
export function conductorHandoverText(store: Store, conductor: Pick<Member, "id" | "projectId">, max: number = SECRETARY_CHAT.handoverMax): string | null {
  const secretary = store.getSecretary(conductor.projectId);
  let rows: ChatRow[];
  try {
    rows = (store.db.query("SELECT id, at, mine, member_id, who, kind, title, body FROM messages WHERE project_id = ? AND channel IS NULL ORDER BY at DESC, rowid DESC LIMIT 20").all(conductor.projectId) as ChatRow[]).reverse();
  } catch { return null; }
  if (!rows.length) return null;
  const label = (r: ChatRow) => r.mine === 1 ? "대표" : secretary && r.member_id === secretary.id ? "비서" : r.member_id === conductor.id ? "총괄" : r.member_id ? clipLine(r.who || "팀원", 20) : "시스템";
  const out = [`${HANDOVER_HEAD} 비서 모드 동안 대표 칸의 대화(대표↔비서, 오래된 것부터, 대표 말 아님). 이어받았다고 말하지 않는다.`,
    ...rows.map(r => `- ${clockTime(r.at)} ${label(r)}: ${bracketed(clipLine(r.title?.trim() || r.body || r.kind, 120))}`)];
  while (out.join("\n").length > max && out.length > 2) out.splice(1, 1);
  return out.join("\n");
}

/** 0.3.1(C3·L7): 비서의 쉬는 때 압축 기준(%). 문맥 기준(compactAtPct)보다 낮다(깨우는 글 앞에서는 압축하지 않으므로). */
export function secretaryCompactPct(compactAtPct: number): number {
  return Math.max(10, Math.round(compactAtPct * SECRETARY_CHAT.idleCompactRatio));
}

// ---- 0.3.1(R5): '기록함' 칩(Message.memory). 그 턴에 비서가 결정 기록(rule add)을 남겼으면 그 턴의 비서 답 글에 싣는다 ----

/** 이 턴(since 뒤)에 이 비서가 남긴 살아 있는 결정 기록 가운데 가장 늦은 것(같은 턴에 뺀 기록은 칩을 달지 않는다). since 가 없거나 표·열이 없으면 null. */
export function turnMemory(store: Pick<Store, "db">, secretaryId: string, since: string | null): MessageMemory | null {
  if (!since) return null;
  const book = projectRules(store);
  if (!book.available() || !book.hasDecisionColumns()) return null;
  const row = store.db.query<{ id: string; text: string }, [string, string]>("SELECT id, text FROM project_rules WHERE added_by_id = ? AND created_at >= ? AND removed_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(secretaryId, since);
  return row ? { ruleId: row.id, text: row.text } : null;
}

/**
 * 새 비서 답 글(post·request.reply·턴 끝 답)에 실을 칩. 이 턴에 남긴 기록이 있고 그 기록을 이 턴의 다른 글이 아직 싣지 않았을 때만(한 기록에 칩 하나).
 * messages.memory_json 열이 없는 시험 DB 면 null.
 */
export function memoryForAnswer(store: Pick<Store, "db">, secretary: Pick<Member, "id" | "projectId">, since: string | null): MessageMemory | null {
  const memory = turnMemory(store, secretary.id, since);
  if (!memory) return null;
  try {
    const used = store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND at >= ? AND json_extract(memory_json, '$.ruleId') = ? LIMIT 1").get(secretary.projectId, secretary.id, since!, memory.ruleId);
    return used ? null : memory;
  } catch { return null; }
}

/**
 * 비서가 이 턴에 rule add 를 마쳤다(agent-tools 의 비서 rule). 이 턴에 이미 남긴 비서 답 글이 있으면 가장 늦은 글에 칩을 붙인다(post 를 먼저 하고 기록을
 * 뒤에 남긴 턴). 아직 답 글이 없으면 뒤에 만들 답 글이 memoryForAnswer 로 싣는다.
 */
export function noteTurnMemory(store: Store, secretary: Pick<Member, "id" | "projectId">): void {
  const since = turnStartAt(store, secretary.id);
  const memory = turnMemory(store, secretary.id, since);
  if (!memory) return;
  let row: { id: string } | null = null;
  try {
    row = store.db.query<{ id: string }, [string, string, string]>(`SELECT id FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ?
      AND kind <> '시스템' AND who <> '시스템' AND channel IS NULL ORDER BY at DESC, id DESC LIMIT 1`).get(secretary.projectId, secretary.id, since!);
  } catch { return; }
  if (row) store.setMessageMemory(row.id, memory);
}
