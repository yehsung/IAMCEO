// 0.3.1 비서 대화(.pumasi/secretary/SPEC-0.3.1.md §3 C2·C3·C4·C6). 비서에게 가는 봉투와 비서 글을 서버가 다듬는 조각만 둔다.
// - C2 모으기(gatherDeadline), C3 판 요약(boardDigest)·턴 끝 글 거르기(secretaryAnswerText), C4 겹침 막기(handledNewsItems)·결재·요청 잇기(newsLinks),
//   C6 이어받기(handoverText).
// - 시각·상수는 여기서 정하고(SECRETARY_CHAT), 언제 부르는지는 Orchestrator(pumpOnce·onTurnEnd)와 flows(member·secretary)가 정한다.
// - AI 에게 주는 글이라 shared/server-text.ts 에 넣지 않는다(server/secretary.ts 와 같은 원칙). 대표가 보는 글은 server-text 코드로 남긴다.
// - 이 파일은 store.ts 의 값을 가져오지 않는다(타입만): Store 가 secretary-book.ts 를 가져오고, 이 파일은 그 위에 선다.
import { macBoardNote } from "./mac-facts.ts";
import type { Decision, Delivery, Member, Message, MessageMemory, OwnerRequest, OwnerRequestStage, WorktreeRecord } from "../shared/types.ts";
import { bracketed, clockTime, dayText, REQUEST_AMEND_CANCEL_HEAD, REQUEST_AMEND_HEAD, REQUEST_HEAD } from "./delivery-text.ts";
import { hasRecallCuts } from "./db-v34.ts";
import { adoptedHandoverLines, type HandoverRow } from "./adopted-handover.ts";
import { boardTaskLines } from "./flows/request-hold.ts";
import { withTasks } from "./flows/request-tasks.ts";
import { v040On } from "./project-flow.ts";
import { adoptionOf } from "./secretary-carry.ts";
import { projectRules } from "./project-rules.ts";
import { recallable } from "./recall-cuts.ts";
import { repoFactsLine } from "./repo-facts.ts";
import { clipLine, clipReport, itemsLine, secretaryBook, toTell, type DigestItem } from "./secretary-book.ts";
import { finishedWork, PM_LABEL, stripInternalIds } from "./secretary.ts";
import { loginStopped } from "./member-stops.ts";
import type { Store } from "./store.ts";
import { workSince } from "./worktrees.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

/**
 * 0.3.1 비서 대화의 설정 상수. §6 실측(M4·M6)으로 고르는 갈래는 여기서 끈다(Orchestrator 의 시간 설정 secretary* 로 시험이 덮는다).
 */
export const SECRETARY_CHAT = {
  /**
   * C2 모으기: 비서가 받는 대표 글은 펌프 전에 이만큼 모은다. 새 대표 글이 오면 다시 잰다.
   * 0.3.5: 1.8초 → 0.6초. 라이브 대표 글 턴 20개가 모두 글 하나였는데 답마다 1.8초를 그대로 기다렸다(첫 답 중앙 10.0초의 18%). 0.6초 뒤에 이어 쓴 글은
   * restartOwnerTurn 이 앞 글과 다시 묶고, 그때는 regatherMs 로 모은다. 꼬리 끊기(tailCutOwnerMs)와 함께 정한 값이다: 하나만 바꾸지 않는다.
   */
  gatherMs: 600,
  /**
   * 0.3.5: 한 번 다시 묶은 대표 글(대표가 이어 쓰는 중임이 드러났다)은 예전처럼 1.8초 모은다. 0.6초로 다시 모으면 1.2초 간격으로 이어 쓴 네 글이 다시 묶기를
   * restartOwnerMax 번 다 쓰고 마지막 글만 따로 답을 받았다. gatherMs 가 0 이면(모으기를 끔) 쓰지 않는다.
   */
  regatherMs: 1_800,
  /** C2 모으기: 첫 글부터 이보다 오래 모으지 않는다. */
  gatherMaxMs: 6_000,
  /** C2: 소식만 받은 비서 턴에 대표 글이 오면(아직 대답 도구 전) 그 턴을 멈추고 대표 글 + 그 소식을 한 봉투로 다시 넣는다. §6 M6 에서 멈춤을 못 견디면 false. */
  restartNewsTurn: true,
  /**
   * 재실측 문제 8: 대표 글 턴도 아직 대답 도구(post·request·decision_answer·rule) 전에 새 대표 글이 오면 그 턴을 멈추고 앞 글 + 새 글을 한 봉투로 다시 넣는다
   * (소식 턴과 같은 길. 12-21 실측: 2.1초 간격으로 쓴 셋 가운데 첫 글만 봉투에 들어가 답이 둘로 갈렸다). 모으기(gatherMs)는 늘리지 않는다(모든 답이 늦어진다).
   */
  restartOwnerTurn: true,
  /** 재실측 문제 8: 한 대표 글을 이만큼 넘게 다시 묶지 않는다(대표가 쉬지 않고 이어 써도 첫 글의 답이 끝없이 밀리지 않게). */
  restartOwnerMax: 2,
  /**
   * C3 꼬리 끊기: 비서가 답한(post·request.reply) 뒤 이만큼 도구 호출이 없고 새 대표 글·소식이 기다리면 그 턴을 멈춘다. 0 이면 끈다.
   * 재실측 문제 11(12-21): 2초 + 멈춤 0.9초로 기다리던 대표 글을 읽기까지 3.1~3.6초였다. 대표 글은 어차피 모으기(그때 1.8초)를 거치므로 1초에 끊으면
   * 멈춤(약 0.9초)이 모으기 안에 끝나 꼬리가 대표에게 보이지 않는다(명세 §2 목표 1.5초). 0.3.5 부터 이 값은 소식이 기다릴 때 쓴다.
   */
  tailCutMs: 1_000,
  /**
   * 0.3.5: 대표 글이 기다릴 때의 꼬리 끊기(tailCutMs 보다 길면 tailCutMs). 모으기가 0.6초라, 비서가 막 답한 뒤에 온 글이 1초 + 멈춤 0.9초를 기다리지 않게 한다
   * (답 0.1초 뒤에 온 글: 1.9초 → 1.3초 뒤에 읽는다). 한 번에 부른 도구들은 잇달아 돌고(도는 동안은 끊지 않는다) 다음 모델 호출의 도구는 3초 넘게 걸리므로,
   * 0.4초와 1초 사이에 잃는 도구는 없다.
   */
  tailCutOwnerMs: 400,
  /**
   * C3 꼬리 끊기(검토 engine-1): request.reply 로 답한 뒤 모델이 그 요청 id 로 다음 도구(rule decision)를 만드는 왕복을 끊지 않는다.
   * Gemini(agy)는 답(마지막 도구) 뒤 새 모델 호출(PreInvocation 훅)이 시작됐으면 그 호출 뒤 이만큼 기다린다. 모델 호출 신호가 없으면(Claude·Codex, 훅 기록이 없는 agy)
   * 마지막 도구 뒤 이만큼 기다린다. 재실측 문제 11: 8초 → 4초(실측: 답 뒤 이어 부른 도구는 모델 호출 시작 뒤 3.0·3.6·8.7초, 답 뒤 한 번 부르고 끝난 턴은
   * 답에서 턴 끝까지 중앙 3.5초·열에 아홉 7.3초). 소식이 기다릴 때 post 로 답한 턴에는 이 창을 두지 않는다. 대표 글이 기다리면 어느 턴에도 두지 않는다(N4).
   * 기다리는 것이 없으면(tailCutIdle) post 로 답한 턴에도 둔다(검토 r4-2, SecretaryTurns.tailCutDue).
   */
  tailModelMs: 4_000,
  /** 0.5.0: 대답 도구가 거절된 턴은 고쳐 부를 때까지 이만큼 기다린다(대표 글이 기다리면 두지 않는다: 같은 대화라 다음 턴에서 이어 고친다). */
  tailFixMs: 15_000,
  /**
   * 3차 실측 N7: 비서가 post·request.reply 로 대표 글에 답한 턴은 기다리는 글이 없어도 꼬리를 끊는다(agy 는 도구 답 뒤 '네'를 쓰려고 모델을 한 번 더 부른다.
   * 실측 꼬리 중앙 4.1초·최대 15초, 그동안 앱은 '비서 바쁨'이고 소식이 그 뒤로 밀렸다). 답 뒤 새 모델 호출이 보이면 그 호출 뒤 모델 왕복 창(tailModelMs) 뒤에 끊어
   * 그 호출이 부를 도구(rule decision·board·확인 post)를 잃지 않는다(검토 r4-2). 결재 카드·소식 post 뒤 대표 글에 아직 답하지 않은 턴(끝 글이 답)과 함께 온 소식을
   * 아직 다 전하지 않은 턴(검토 r4-1: 남은 소식은 뒤 post·끝 글이 전한다)은 끊지 않는다. Gemini 비서에만 건다(검토 r4-5: Claude·Codex 는 멈출 때마다 중단 기록이
   * 남고 그 영향을 재지 않았다). false 면 예전처럼 기다리는 글이 있을 때만 끊는다.
   */
  tailCutIdle: true,
  /**
   * C3 준비 턴. 재실측 문제 14(12-21): 도구 정의 읽기는 한 번도 없었고, 새 agy 프로세스의 첫 입력 받기(약 6초)가 모드 켬·모델 바꿈·다시 켬 뒤 첫 답을 늦췄다.
   * 띄울 때(기다리는 깨우는 글이 없을 때) 보이지 않는 준비 턴 하나로 그 비용을 미리 치른다(실측: 준비 턴 뒤 첫 대표 글 읽기 2.1초·답 5.7초, 전에는 7.6초·13초.
   * 준비 턴은 gemini-4-neon-low 입력 약 15k 토큰·출력 45 토큰 한 번). 도중에 대표 글이 오면 멈추고 대표 글을 넣는다.
   */
  prepTurn: true,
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
  /**
   * 재실측 문제 18: 막 띄운 비서 CLI 가 아직 준비를 알리지 않았으면 '새 세션'·모델 바꾸기가 끝내기 전에 이만큼까지 기다린다(12-21 bench-A: 모델을 바꾸고
   * 48ms 뒤 '새 세션'이 409 close_busy 'Resolve the current CLI turn/dialog' 였다. agy 는 입력 받기까지 약 6초).
   */
  launchSettleMs: 15_000,
  /**
   * 재실측 문제 12(명세 C4 의 급함 3초 창 위에): 닫을 때가 된 소식 창에 '이어질 소식'(결재 열림·PM 의 알림)만 있고 그 글을 낸 PM·팀장이 아직 같은 턴에서
   * 일하는 중이면, 첫 깨우는 항목부터 이만큼까지 창을 더 연다(12-21 실측: 결재 열림 6.8초 뒤 요청 끝, 결재와 멈춤 7.6초 차가 따로 갔다). 0 이면 끈다.
   * 끝·막힘·팀원 멈춤 소식이 든 창은 더 열지 않는다(대표가 대화 중이면 PM 완료 → 비서 칸 12초).
   */
  newsHoldMaxMs: 15_000,
  /** 재실측 문제 12: 창을 더 열 때 다시 보는 간격(그 PM·팀장의 턴이 끝나면 이만큼 안에 보낸다). */
  newsHoldStepMs: 1_000,
} as const;

/**
 * 재실측 문제 2(12-21 실측 결정, 명세 §2·C8): 비서 모드 설정에 모델이 없고 CLI 가 Gemini 일 때 쓰는 기본. 위험한 일을 확인 없이 넘긴 적이 없는 모델은
 * neon·carbon 뿐이었고, 그 가운데 neon · low 가 가장 빠르고 고르다(첫 답 중앙 9.2·최대 15.1초, carbon medium 은 중앙 23.8·최대 41.7초).
 * 계정마다 모델 이름이 다를 수 있어 `agy models` 캐시(cache/gemini-models.json)에 이 이름이 있을 때만 쓴다. 없으면 예전처럼 CLI 기본이다.
 */
export const SECRETARY_GEMINI_DEFAULT = { model: "gemini-4-neon", effort: "low" } as const;

/** 판 요약 머리. 지침(server/roles/secretary.md '입력')이 이 앞부분으로 알아본다. */
export const BOARD_DIGEST_HEAD = "[판 요약 · 서버가 붙임, 대표 말 아님]";
/** 이어받기 머리. 지침이 이 앞부분으로 알아본다. */
export const HANDOVER_HEAD = "[이어받기 · 서버가 붙임]";
/**
 * 준비 턴 글(C3, 설정 상수 prepTurn). 이 글만 받은 턴의 끝 글은 대표에게 남기지 않는다.
 * 재실측 문제 14: 짧게(토큰), 도구를 부르지 않고 '네' 한 마디로 끝낸다(agy 는 글 없는 끝을 오류로 보고 모델을 다시 부른다, 엔진 1 보고). 12-21 실측에서 도구 정의
 * read_file 은 한 번도 없어 도구 인자 확인은 시키지 않는다. 이 턴의 일은 agy 새 프로세스의 첫 입력 받기(약 6초)를 대표 첫 글 전에 치르는 것이다.
 */
export const PREP_TURN_TEXT = "[시스템] 준비 턴: 대표 말이 아니다. 아무 도구도 부르지 말고 '네' 한 마디로 바로 끝내세요.";

/**
 * 요청 단계의 일상어(비서·PM 이 대표에게 그대로 옮길 수 있게). agent-tools.ts 의 requests·board 와 같은 글이다.
 * 3차 실측 N1: reported 는 끝난 꼴로('팀장 보고 끝, PM 정리 중'을 모델이 진행 중으로 읽고 끝난 일을 cancel 했다. 지침의 '만들기 끝남'과 같은 말).
 */
export const STAGE_TEXT: Record<OwnerRequestStage, string> = {
  received: "받음", accepted: "PM 접수", assigned: "팀장에게 맡김", in_progress: "진행 중", reported: "만들기 끝남(PM 정리 중)",
  done: "끝남", blocked: "막힘", dropped: "취소",
};

/**
 * 검토 r4-3: 작업본 팀장이 만든 것이 아직 본판에 들어가지 않은 reported 요청의 단계 글. '만들기 끝남'이라 하지 않는다(지침이 그 말을 끝난 일로 읽고
 * cancel 대신 되돌릴지 물어, 본판에 넣지 않으면 될 일이 '넣고 되돌리기'가 됐다). 이 단계의 취소는 서버가 받는다(본판에 넣지 않게 PM 에게 전한다).
 */
export const STAGE_UNMERGED_TEXT = "만들었고 아직 프로젝트에 합치지 않음(PM 정리 중)";

/**
 * 검토 r4-3: reported 요청인데, 이 요청에 이어진 작업본 팀장의 작업본이 반영을 기다린다(마지막으로 잰 앞섬이 있고 그 뒤 반영되지 않았다,
 * flows/worktree-merge.ts mergeWaiting 과 같은 기준). 지시가 지난 반영 뒤에 이어진 것만 본다. git 을 부르지 않는다. 작업본이 없는 프로젝트는 늘 false.
 */
export function reportedUnmerged(store: Pick<Store, "getWorktreeForMember">, request: Pick<OwnerRequest, "stage" | "links">): boolean {
  return request.stage === "reported" && unmergedWorktrees(store, request).length > 0;
}
/**
 * 0.4.0: 끝난(reported) 요청에 대표가 덧붙였는데 PM 이 아직 다시 맡기지 않은 덧붙임 전달(넣은 차례). 마지막 지시를 이은 뒤, 마지막 '덧붙임 취소' 뒤에 넣은 것만이다.
 * 다시 맡기면 단계가 바뀌므로 reported 가 아니면 빈 목록. 거두거나 실패한 전달은 뺀다.
 */
export function pendingAmendments(store: Pick<Store, "db" | "getDelivery">, request: Pick<OwnerRequest, "id" | "projectId" | "stage" | "links" | "amendedAt">): Delivery[] {
  if (request.stage !== "reported" || !request.amendedAt) return [];
  const last = request.links.reduce((at, link) => link.createdAt > at ? link.createdAt : at, "");
  const rows = store.db.query<{ id: string }, [string, string, string]>("SELECT id FROM deliveries WHERE project_id = ? AND kind = 'request' AND status <> 'failed' AND created_at > ? AND instr(text, ?) = 1 ORDER BY created_at, rowid")
    .all(request.projectId, last, `[비서 요청 덧붙임 #${request.id}`);
  let found: Delivery[] = [];
  for (const row of rows) {
    const d = store.getDelivery(row.id);
    if (!d) continue;
    // 여럿 가운데 하나만 취소했으면 나머지는 아직 기다린다.
    if (REQUEST_AMEND_CANCEL_HEAD.test(d.text)) found = found.filter(one => !cancelledIn(d.text).includes(one.id));
    else if (REQUEST_AMEND_HEAD.test(d.text)) found.push(d);
  }
  return found;
}
/** 덧붙임 취소 글(formatRequestAmendCancel)이 거둔 덧붙임 전달의 번호. */
const cancelledIn = (text: string): string[] => [...text.matchAll(/^하지 않을 덧붙임\(#(dl_\w+)\)/gm)].map(m => m[1]!);
/** 이 요청으로 PM 에게 넣은 전달(처음 요청·덧붙임·요청 취소, 넣은 차례). 거두거나 실패한 것과, 넣은 뒤 취소한 덧붙임(그 취소 글도)은 뺀다. */
export function requestDeliveries(store: Pick<Store, "db" | "getDelivery">, request: Pick<OwnerRequest, "id" | "projectId">): Delivery[] {
  const all = store.db.query<{ id: string }, [string, string]>("SELECT id FROM deliveries WHERE project_id = ? AND kind = 'request' AND status <> 'failed' AND instr(text, ?) > 0 ORDER BY created_at, rowid")
    .all(request.projectId, `#${request.id}`).flatMap(row => store.getDelivery(row.id) ?? []).filter(d => REQUEST_HEAD.exec(d.text)?.[1] === request.id);
  const cancelled = new Set(all.filter(d => REQUEST_AMEND_CANCEL_HEAD.test(d.text)).flatMap(d => cancelledIn(d.text)));
  return all.filter(d => !cancelled.has(d.id) && !REQUEST_AMEND_CANCEL_HEAD.test(d.text));
}
/** 요청 전달의 원문 줄에 적힌 대표 글 번호(`#msg_…` 줄). */
export function messageIdsOf(text: string): string[] {
  return [...text.matchAll(/^#(msg_\S+)/gm)].map(m => m[1]!);
}
/**
 * 0.4.0: 기다리는 덧붙임 하나를 비서·PM·대표에게 보이는 꼴. said 는 이 덧붙임으로 처음 실린 대표 글, note 는 비서 메모(이미 실린 글의 남은 일이면 이것뿐이다),
 * label 은 짧은 이름, refs 는 비서가 이것을 고를 때 쓰는 번호(처음 실린 대표 글, 전달)이고 앞의 것을 보인다.
 */
export interface AmendmentView { delivery: Delivery; said: string[]; note: string | null; at: string; label: string; refs: string[] }
export function amendmentViews(store: Pick<Store, "db" | "getDelivery" | "getMessage">, request: Pick<OwnerRequest, "id" | "projectId">, waiting: readonly Delivery[]): AmendmentView[] {
  const seen = new Set<string>(), views: AmendmentView[] = [];
  for (const d of requestDeliveries(store, request)) {
    const ids = messageIdsOf(d.text);
    if (waiting.some(w => w.id === d.id)) {
      const own = ids.filter(id => !seen.has(id)).flatMap(id => store.getMessage(id) ?? []), said = own.map(m => m.body.trim()).filter(Boolean);
      // 메모는 마지막 원문 줄 뒤의 인용 줄이다(그 앞의 '> '는 대표 원문 안에 있을 수 있다).
      const lines = d.text.split("\n"), after = lines.slice(lines.findLastIndex(line => line.startsWith("#msg_")) + 1);
      const note = after.filter(line => line.startsWith(">")).map(line => line.replace(/^> ?/, "")).join("\n").trim() || null, at = own.at(-1)?.at ?? d.createdAt;
      views.push({ delivery: d, said, note, at, label: clipLine(said.join(" / ") || note || `${clockTime(at)}에 덧붙인 일`, 100), refs: [...own.filter(m => m.body.trim()).map(m => m.id), d.id] });
    }
    for (const id of ids) seen.add(id);
  }
  return views;
}
/** 이 요청의 일이 들어 있고 아직 반영하지 않은 작업본들. */
export function unmergedWorktrees(store: Pick<Store, "getWorktreeForMember">, request: Pick<OwnerRequest, "links">): WorktreeRecord[] {
  const found = new Map<string, WorktreeRecord>();
  for (const link of request.links) {
    const wt = store.getWorktreeForMember(link.memberId);
    if (!wt || wt.state !== "active" || (wt.lastAhead ?? 0) <= 0) continue;
    if (wt.mergedAt !== null && (wt.lastCheckedAt ?? 0) <= wt.mergedAt) continue;
    if (Date.parse(link.createdAt) > workSince(wt)) found.set(wt.id, wt);
  }
  return [...found.values()];
}

/** 요청 단계의 일상어(판 요약·requests·board·request 도구 답). 작업본 반영 전의 reported 만 STAGE_UNMERGED_TEXT. */
export function stageText(store: Pick<Store, "getWorktreeForMember">, request: Pick<OwnerRequest, "stage" | "links">): string {
  return reportedUnmerged(store, request) ? STAGE_UNMERGED_TEXT : STAGE_TEXT[request.stage];
}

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
    ...(d.kind ? ["대표가 앱에서 직접 누르는 카드"] : d.items ? [itemsLine(d.items, 40)] : options ? [`선택지 ${options}`] : ["자유 답"]),
    ...(memo.length ? [`메모가 필요한 선택지 ${memo.join(",")}`] : []),
    ...(d.fileId ? [`자료 ${d.fileId}`] : []),
    ...((d.itemsLead ?? d.detail).trim() && detailMax > 0 ? [`내용 ${bracketed(clipLine(d.itemsLead ?? d.detail, detailMax))}`] : []),
  ];
  const text = parts.join(" · ");
  return { text, key: text };
}

/** 요청 한 줄(요약·단계·담당·경과·막힌 까닭·조건 바뀜). */
function requestLine(r: OwnerRequest, now: number, amended: boolean = false, stage: string = STAGE_TEXT[r.stage]): DigestLine {
  const names = [...new Set(r.links.map(l => l.memberName ?? "닫힌 팀장"))];
  const fixed = [
    `- ${r.id} ${bracketed(clipLine(r.summary, 80))}`, stage,
    ...(names.length ? [`담당 ${names.join(", ")}`] : []),
    ...(r.stage === "blocked" && r.closeNote ? [`막힌 까닭 ${bracketed(clipLine(r.closeNote, 120))}`] : []),
    // 0.3.1(재실측 문제 19): 덧붙인 내용을 다음 줄('덧붙임 hh:mm 「…」')에 실으면 여기서는 뺀다.
    ...(r.amendedAt && !amended ? [`조건 바뀜 ${clockTime(r.amendedAt)}`] : []),
  ];
  return { text: [...fixed.slice(0, 2), `${elapsedText(now - Date.parse(r.createdAt))}째`, ...fixed.slice(2)].join(" · "), key: fixed.join(" · ") };
}

/**
 * C3(ux-design L1): 비서 봉투 맨 앞에 서버가 붙이는 '판 요약'. 열린 결재(제목·물은 이·선택지·추천·메모)·열린 요청(요약·단계·담당·경과·막힌 까닭)·
 * 최근 24시간 끝난 요청 5개(결과 한 줄)·팀 한 줄씩(이름·상태·지금 일)·프로젝트 지금 상황. 상한(max 글자)을 넘으면 뒤를 자르고 board 로 미룬다.
 * key 는 경과 시간·시각을 뺀 열쇠다(앞 봉투와 같으면 '앞과 같음'만 싣는다, Orchestrator).
 * 0.5.0: carried 는 이어받기와 함께 싣는 판 요약이다(server/secretary-carry-text.ts). 프로젝트 지금 상황은 줄이지 않고 따로 실으므로 여기서 뺀다. 열쇠는 같다.
 */
export function boardDigest(store: Store, secretary: Pick<Member, "id" | "projectId">, now = Date.now(), max: number = SECRETARY_CHAT.boardDigestMax, carried = false): { text: string; key: string; same: string } {
  const projectId = secretary.projectId;
  const project = store.requireProject(projectId);
  // 검토 뒤(talk-12): 날짜·요일도 싣는다('12-21(월) 14:00 기준'). 시각만 있으면 '금요일에는 배포하지 않는다' 같은 기록과 부딪히는지 가릴 수 없었다.
  const head = `${BOARD_DIGEST_HEAD} ${dayText(now)} ${clockTime(now)} 기준`;
  const lines: DigestLine[] = [];
  // 3차 실측 N6: 저장소 원격·배포 설정을 서버가 아는 만큼 한 줄('저장소: 원격 없음(이 컴퓨터에만 있음) · 배포처: 모름(…)'). 파일만 읽고 폴더마다 캐시(repo-facts.ts).
  const repo = repoFactsLine(project.cwd, now);
  if (repo) lines.push({ text: repo, key: repo });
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
    for (const r of requests) {
      // 0.3.1(재실측 문제 19): 대표가 덧붙인 조건이 있으면 요청 줄 아래 '덧붙임 hh:mm 「내용」' 한 줄(비서가 막 덧붙인 조건을 빠뜨리지 않게).
      const amendment = book.lastAmendment(r);
      // 0.4.0: 끝난 일의 덧붙임을 아직 맡기기 전이면 그 취소는 되돌리기가 아니다(지침의 '끝난 일이면 되돌릴지 묻는다'로 새지 않게). 여럿이면 모두 번호와 함께 싣는다.
      const waiting = reportedUnmerged(store, r) ? [] : amendmentViews(store, r, pendingAmendments(store, r)), several = waiting.length > 1;
      // 검토 r4-3: 작업본 반영 전의 reported 는 '만들기 끝남'이 아니다(stageText).
      lines.push(requestLine(r, now, !!amendment || !!waiting.length, stageText(store, r)));
      const said = waiting.length ? waiting.map(w => ({ at: w.at, text: w.label, ref: several ? ` #${w.refs[0]}` : "" })) : amendment ? [{ at: amendment.at, text: clipLine(amendment.text, 100), ref: "" }] : [];
      for (const [i, one] of said.entries()) {
        const waits = !waiting.length || i < said.length - 1 ? ""
          : several ? ` · 위 덧붙임 ${said.length}건은 아직 맡기기 전(취소하라고 하면 cancel: source_message_ids 에 그만두라고 한 글과 그만둘 덧붙임의 번호를 함께. 번호를 적은 덧붙임만 취소된다)`
          : " · 덧붙인 일은 아직 맡기기 전(취소하라고 하면 cancel: 덧붙인 일만 취소된다)";
        const text = `  덧붙임 ${clockTime(one.at)} ${bracketed(one.text)}${one.ref}${waits}`; lines.push({ text, key: text });
      }
      for (const text of boardTaskLines(withTasks(store, r))) lines.push({ text, key: text });
    }
  }
  const closed = book.available() ? recentClosedRequests(store, projectId, now) : [];
  if (closed.length) {
    lines.push({ text: "최근 끝난 요청(24시간):", key: "c" });
    for (const r of closed) {
      const line = (note: string | null) => `- ${r.id} ${bracketed(clipLine(r.summary, 80))} ${r.closedAt ? `${clockTime(r.closedAt)} ` : ""}${r.stage === "dropped" ? "취소(멈추라고 PM 에게 전함)" : "끝"}${note ? ` · ${bracketed(note)}` : ""}`;
      // 이어받은 대화는 그 보고를 들은 적이 없다: 줄여도 '안 해 본 것'은 남긴다. 열쇠는 평소 판과 같아야 다음 봉투에 또 싣지 않는다.
      const key = line(r.closeNote ? clipLine(r.closeNote, 120) : null);
      lines.push({ text: carried && r.closeNote ? line(clipReport(r.closeNote, 120)) : key, key });
    }
  }
  if (!decisions.length && !requests.length) lines.push({ text: "열린 결재·요청 없음.", key: "none" });
  const team = store.listMembers(projectId).filter(m => m.id !== secretary.id && m.kind !== "secretary");
  if (team.length) {
    lines.push({ text: "팀:", key: "t" });
    for (const m of team) {
      const name = m.kind === "conductor" ? PM_LABEL : m.name;
      // 0.3.1(재실측 문제 19): 쉬는(잠든) 팀원의 진행형 마지막 일은 끝난 꼴로('…바꾸는 중' → '…바꾸는 일」 끝남'). 결재 기다림·막힘·오류와 이미 끝난 말은 그대로.
      const mac = macBoardNote(store, m.id);
      const finished = !mac && (m.status === "idle" || m.status === "asleep") && m.now?.trim() ? finishedWork(m.now) : null;
      const doing = m.now?.trim() ? (m.status === "working" ? ` · 지금 ${bracketed(clipLine(m.now, 60))}` : finished ? ` · 마지막 일 ${bracketed(clipLine(finished, 60))} 끝남` : ` · 마지막 일 ${bracketed(clipLine(m.now, 60))}`) : "";
      // 0.4.0: 옛 실행기(0.1.0)의 세션은 다시 열 수 없다. 그대로 두면 비서가 맡겼다고 말한 일이 시작되지 않는다.
      const stalled = m.kind === "conductor" && !!m.backend && m.backend !== "core" && !!(m.sessionId || m.paneId) ? " · 옛 세션이라 맡긴 일을 시작하지 못함(대표가 앱의 비서 대화 위 '바꾸기'를 눌러야 한다)" : "";
      const text = `- ${name} · ${loginStopped(m) ? "로그인이 필요해 멈춤" : STATUS_TEXT[m.status] ?? m.status}${mac && ` · ${mac}`}${stalled}${doing}`;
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
  let cut = 0, lostRequests = false;
  const elsewhere = carried && project.now?.trim() ? lines.at(-1) : null;
  for (const line of lines) {
    if (line === elsewhere) continue;
    if (cut || size + 1 + line.text.length > max - 48) { cut++; if (line.key === `r${requests.length}`) lostRequests = true; continue; }
    out.push(line.text);
    size += 1 + line.text.length;
  }
  // 결재가 많아 요청 묶음이 통째로 빠지면 몇 건인지는 알린다(비서가 진행 중인 요청이 없는 줄 알고 답하지 않게).
  if (lostRequests) out.push(`요청 진행 ${requests.length}(내용은 board)`);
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
  /^(?:i(?:'ve| have)?\s+)?(?:posted|replied|sent)\s+(?:the\s+|a\s+)?(?:reply|answer|message|update)\b/i,
  // 재실측(12-21 bench-B·bench-A): 서버 지시('완료·막힘 … 상태를 명시하세요')를 따라 쓴 보고꼴. '완료:'·'답변 완료:'·'현황 안내 완료:'·'기록 완료:' 머리,
  // '…라고 안내했어요'·'…차이를 안내해 드렸어요'(대표에게 한 말을 3인칭으로 보고), '…여쭤보았어요'·'인사에 답했어요'.
  // 검토 뒤(talk-6): '완료:' 머리는 좁힌다. 대화 동작 머리('답변 완료:'·'현황 안내 완료:'·'전달 완료:')는 늘 보고꼴이고, 그 밖('완료:'·'기록 완료:'·'확인 완료:')은
  // 대표에게 한 일(답·안내·여쭘·인사·기록)을 보고할 때만이다('지금 2건이에요\n완료: 메인 제목 바꾸기'·'확인 완료: 오후로 바꿨어요'는 답이다).
  /^(?:(?:현황|진행)\s*){0,2}(?:답변|응답|안내|인사|대화|전달)\s*완료\s*[:：]/u,
  /^(?:(?:현황|진행|기록|결재|확인)\s*){0,2}완료\s*[:：].*(?:답했|답하고|답변했|안내했|안내해\s*드렸|여쭤|인사|말씀드렸|남겨\s*두었|남겼|기록했|알렸|전했)/u,
  // 검토 뒤(talk-6): PM·팀장이 한 말을 옮긴 줄('PM이 내일 배포한다고 안내했어요')은 혼잣말이 아니다.
  /^(?!.*(?:PM|팀장|총괄|직원)(?:이|가|은|는|께서|에게|께|한테)\s).*(?:라고|다고|자고|냐고)\s*(?:안내|말씀)(?:했|해\s*드렸|드렸)(?:어요|습니다|다)[.。!]?$/u,
  /(?:을|를)\s*안내해\s*드렸(?:어요|습니다|다)[.。!]?$/u,
  /여쭤\s*(?:보았|봤)(?:어요|습니다|다)[.。!]?$/u,
  /^인사에\s*답(?:했|하고|변했)/u,
];
/** 영어 혼잣말 머리(Claude 가 서버에 하는 보고: 'I've handed the CEO's request to the PM …'). 첫 줄이 이 꼴이면 글 전체가 보고다(대표는 한국어로 듣는다). */
const ENGLISH_REPORT = /^(?:i(?:'ve| have| had)?\s+)(?:told|informed|posted|replied|sent|handed|passed|forwarded|relayed|delegated|let|updated|notified|answered|acknowledged|greeted|asked|confirmed|recorded|logged|created|opened|filed)\b/i;
/** 검토 뒤(talk-6): 영어 보고꼴은 대표를 3인칭으로 가리킬 때만이다('… the CEO's request'). 'I've asked the PM to fix the title.'은 영어로 쓰는 대표에게 한 답이다. */
const OWNER_THIRD = /\b(?:the\s+)?(?:ceo|owner|user|boss)(?:'s)?\b/i;

/** 글자로 치지 않는 것: 폭 없는 글자(U+200B~U+200D·U+2060·U+FEFF)와 그 HTML 꼴(&#x200B; 등). JS trim 은 U+200B 를 지우지 못한다(재실측: carbon '&#x200B;', neon '\u200b'). */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]|&(?:#x0*200[bcd]|#0*820[345]|#x0*2060|#0*8288|#x0*feff|#0*65279|ZeroWidthSpace|zwj|zwnj|NoBreak);/giu;
/** 답에서 지우는 폭 없는 글자(이모지 잇기 U+200D 는 남긴다). */
const INVISIBLE_OUT = /[\u200B\u2060\uFEFF]|&(?:#x0*200b|#0*8203|#x0*2060|#0*8288|#x0*feff|#0*65279|ZeroWidthSpace|NoBreak);/giu;
/**
 * 턴 끝 찌꺼기(답이 아니다): 빈칸·문장부호·기호를 뺀 뒤 남는 것이 없거나 맞장구 한 마디·도구 뒤 마무리뿐인 글('.', '네.', '전했어요.', '(전달 완료)').
 * 도구 결과가 "할 말이 없으면 '네' 한 마디로 끝내세요"라고 이끈다(agy 는 글 없는 끝을 오류로 보고 모델을 다시 부른다, 재실측 문제 11).
 */
const FILLER = new Set(["네", "넵", "넹", "예", "응", "ㅇㅇ", "ok", "okay", "done", "완료", "전했어요", "전달했어요", "전달완료", "알렸어요", "남겼어요", "끝"]);
export function isSecretaryFiller(text: string): boolean {
  const bare = text.replace(INVISIBLE, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  return !bare || FILLER.has(bare);
}

/**
 * C3: 비서의 턴 끝 글을 대표에게 남길 답으로 다듬는다. 폭 없는 글자와 앞뒤 빈칸을 떼고, 찌꺼기(isSecretaryFiller)면 null, 혼잣말 줄은 뺀다
 * 0.4.0: ownerAddress 는 대표를 부르는 이름(바꾼 서버만). 판정할 때만 그 이름을 '대표님'으로 바꿔 본다('대장님께 답을 남겼습니다'). 남기는 글은 그대로다.
 * (검토 뒤: 혼잣말 줄과 답 줄이 섞이면 답 줄만 남긴다. 첫 줄이 영어 보고꼴이면 전체가 보고다). 혼잣말뿐이면 null(활동에만 남긴다). 내부 번호 지우기는 부르는 쪽이 한다.
 */
export function secretaryAnswerText(finalText: string, ownerAddress?: string): string | null {
  if (isSecretaryFiller(finalText)) return null;
  const text = finalText.replace(INVISIBLE_OUT, "").trim();
  if (!text) return null;
  const lines = text.split("\n");
  const head = lines.find(line => line.trim())?.trim() ?? "";
  if (ENGLISH_REPORT.test(head) && OWNER_THIRD.test(head)) return null;
  const monologue = (line: string) => [line, ...(ownerAddress && line.includes(ownerAddress) ? [line.replaceAll(ownerAddress, "대표님")] : [])].some(one => MONOLOGUE.some(re => re.test(one.trim())));
  if (!lines.some(line => line.trim() && monologue(line))) return text;
  const kept = lines.filter(line => !line.trim() || !monologue(line)).join("\n").trim();
  return kept && !isSecretaryFiller(kept) ? kept : null;
}

/**
 * 검토 뒤(talk-7): 소식만 받은 턴(또는 대표 글에는 이미 답한 턴)의 끝 글에서 '전하지 않겠다'는 판단 혼잣말 문장('이미 전한 소식이라 따로 말하지 않을게요',
 * '(참고) 항목이라 대표님께 전하지 않았어요', 'No update needed'). 그 턴의 끝 글은 대표에게 소식으로 남으므로(푸시도 난다) 이런 문장은 뺀다.
 */
const NEWS_SKIP = [
  /(?:말하지|전하지|알리지|말씀드리지|전해\s*드리지|알려\s*드리지)\s*않(?:을게요|겠|았|습니다|아요|고|을\s*거)/u,
  /넘어갈게요|넘어가겠|넘어갑니다/u,
  /(?:전할|알릴|말할|드릴|말씀드릴)\s*(?:새\s*)?(?:소식|것|말|내용)이\s*없/u,
  /할\s*말이\s*없/u,
  /\bno (?:update|news|reply)\b|\bnothing (?:new|to (?:tell|report|say|share|add))\b/i,
];
/**
 * 검토 뒤(talk-7·talk-8): 소식을 전하는 끝 글을 다듬는다. secretaryAnswerText 를 거친 뒤 '전하지 않겠다'는 문장(NEWS_SKIP)을 뺀다. 남는 말이 없으면 null.
 */
export function secretaryNewsAnswerText(finalText: string, ownerAddress?: string): string | null {
  const answer = secretaryAnswerText(finalText, ownerAddress);
  if (!answer) return null;
  const sentences = answer.split(/(?<=[.!?。])\s+|\n+/u).map(part => part.trim()).filter(Boolean);
  const kept = sentences.filter(sentence => !NEWS_SKIP.some(re => re.test(sentence)));
  if (kept.length === sentences.length) return answer;
  const text = kept.join(" ").trim();
  return text && !isSecretaryFiller(text) ? text : null;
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
  if ((item.kind === "owner_notify" || item.kind === "owner_quiet") && item.refType === "message" && item.refId) return store.getMessage(item.refId)?.decisionId ?? null;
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
  const items = news.flatMap(d => newsItems(store, d.id)).filter(toTell);
  // 0.3.4: 열린 결재만 센다. 1분 모으는 사이 고쳐 올려 닫힌 앞 카드가 함께 있으면 둘로 세어 새 카드를 잇지 못했다.
  const decisions = [...new Set(items.map(item => itemDecision(store, item)).filter((id): id is string => !!id && store.getDecision(id)?.status === "open"))];
  const requests = [...new Set(items.map(itemRequest).filter((id): id is string => !!id))];
  const linked = (column: "decision_id" | "request_id", id: string) => !!since && !!store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND ${column} = ? LIMIT 1`).get(secretary.projectId, secretary.id, since, id);
  const out: { decisionId?: string; requestId?: string } = {};
  if (!already.decisionId && decisions.length === 1 && !linked("decision_id", decisions[0]!)) out.decisionId = decisions[0]!;
  if (requests.length === 1 && hasMessageRequestColumn(store) && !linked("request_id", requests[0]!)) out.requestId = requests[0]!;
  return out;
}

/**
 * 검토 뒤(compat-3): 이 봉투의 소식으로 본 비서 답 글의 종류. 요청 막힘(PM 막힘 알림 포함)이 있으면 '막힘', 요청 끝(PM 완료 알림 포함)이 있으면 '완료', 아니면 '답변'.
 * 모드가 켜진 프로젝트에서는 PM·팀장의 완료·막힘 글이 팀 소식 칸이라 푸시가 없다. 비서가 그 소식을 턴 끝 글로 전해도 늘 '답변'이면 iPhone 완료·막힘 푸시가
 * 사라졌다(0.3.0 은 비서가 post(kind 완료·막힘)로 전해 푸시가 났다). 새 푸시 종류가 아니다(push/events.ts message 가 완료·막힘을 알린다).
 */
export function newsAnswerKind(store: Store, deliveries: readonly Delivery[]): "완료" | "막힘" | "알림" | "답변" {
  // 검토 뒤(srv-4): 다시 연 요청의 '끝' 항목은 끝 소식으로 치지 않는다(덧붙인 일은 아직 하는 중이다).
  const items = deliveries.filter(d => d.kind === "news").flatMap(d => newsItems(store, d.id)).filter(item => toTell(item) && !staleDone(store, item));
  const notifyKind = (item: DigestItem) => item.kind === "owner_notify" && item.refType === "message" && item.refId ? store.getMessage(item.refId)?.kind ?? null : null;
  if (items.some(item => item.kind === "request_blocked" || notifyKind(item) === "막힘")) return "막힘";
  if (items.some(item => item.kind === "request_done" || notifyKind(item) === "완료")) return "완료";
  // 3차 실측 N8: 대표 글 없이 소식만 받은 턴의 끝 글은 대표 질문의 답이 아니다(PM 의 취소 되돌림 알림이 '답변'으로 남아 대표 질문의 답처럼 보였다). post 의 kind 알림과 같게.
  if (items.length && !deliveries.some(isOwnerChat)) return "알림";
  return "답변";
}

/**
 * 검토 뒤(engine-9·flows-6·engine-7): 대표 말에 대한 답으로 칠 비서 글. 턴 끝 답·request.reply 글(제목 없음)은 늘 답이다. post 는 결재 카드(decision_id, 서버가 이은 것 포함)와
 * 소식 글(kind 완료·막힘·알림)이 아닐 때만 답이다(요청 카드가 소식 말풍선 아래 붙거나, 결재 카드 post 만으로 대표 질문이 '답함'이 되지 않게).
 */
export const SECRETARY_ANSWER_SQL = `(${NOT_AI_NOTICE} AND (title = '' OR (decision_id IS NULL AND kind NOT IN ('완료','막힘','알림'))))`;
export function isSecretaryAnswer(message: Pick<Message, "title" | "decisionId" | "kind" | "secretaryAi">): boolean {
  return !message.secretaryAi && (!message.title || (!message.decisionId && !["완료", "막힘", "알림"].includes(message.kind)));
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
 * 검토 뒤(srv-4, 재실측 문제 5): 요청 끝(request_done) 항목인데 그 요청이 지금은 끝나 있지 않다(끝난 직후 대표가 덧붙여 서버가 다시 열었다).
 * 이 항목은 낡았다: 비서에게 '끝' 소식으로 전하지 않는다(덧붙인 일은 아직 하는 중이다). 요청 표를 못 읽으면 낡지 않은 것으로 본다.
 */
export function staleDone(store: Pick<Store, "db">, item: DigestItem): boolean {
  if (item.kind !== "request_done" || !item.requestId) return false;
  try {
    const book = secretaryBook(store);
    const stage = book.available() ? book.request(item.requestId)?.stage : undefined;
    return !!stage && stage !== "done";
  } catch { return false; }
}

/**
 * 0.3.1 4차 확인(새 문제 5, 12-21 A-s1): 결재 열림 항목인데 그 결재가 지금은 닫혀 있다(취소로 PM 이 '필요 없어짐'으로 닫음, 대표가 이미 답함 등).
 * 비서에게 '결재가 올라왔어요'로 전하지 않는다. 결재를 못 읽으면 낡지 않은 것으로 본다.
 */
export function closedDecisionNews(store: Pick<Store, "getDecision" | "getMessage">, item: DigestItem): boolean {
  // 0.3.4: 모아 둔 결재 덧말('저는 1안을 권합니다')도 그 사이 결재가 닫혔으면 전할 것이 없다.
  if (item.kind === "owner_quiet") {
    try { const id = itemDecision(store, item); return !!id && store.getDecision(id)?.status !== "open"; } catch { return false; }
  }
  if (item.kind !== "decision_opened" || item.refType !== "decision" || !item.refId) return false;
  try { const decision = store.getDecision(item.refId); return !!decision && decision.status !== "open"; } catch { return false; }
}

/**
 * C4: 비서에게 넣으려는 소식 전달의 항목 가운데, 그 항목이 생긴 뒤 비서 글이 이미 decisionId·requestId 로 다룬 것(대표에게 이미 전함).
 * 결재 열림·결재를 단 PM 알림은 decision_id, 요청 끝·막힘은 request_id 로 본다. 남은 항목과 뺀 항목을 돌려준다.
 * 검토 뒤(srv-4): 다시 연 요청의 낡은 '끝' 항목(staleDone)도 뺀다. 4차 확인: 이미 닫힌 결재의 열림 항목(closedDecisionNews)도 뺀다.
 */
export function handledNewsItems(store: Store, secretary: Pick<Member, "id" | "projectId">, deliveryId: string): { keep: DigestItem[]; dropped: DigestItem[] } {
  const items = newsItems(store, deliveryId);
  const keep: DigestItem[] = [], dropped: DigestItem[] = [];
  for (const item of items) (item.wake && (staleDone(store, item) || closedDecisionNews(store, item) || itemHandled(store, secretary, item)) ? dropped : keep).push(item);
  return { keep, dropped };
}

/** 그 소식 항목이 생긴 뒤 비서 글이 그 결재(decision_id)·요청(request_id)을 이어 다뤘다(대표에게 전함). 결재·요청이 없는 항목은 false. */
function itemHandled(store: Pick<Store, "db" | "getMessage">, secretary: Pick<Member, "id" | "projectId">, item: DigestItem): boolean {
  const decision = itemDecision(store, item);
  if (decision && store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND decision_id = ? AND at >= ? LIMIT 1").get(secretary.projectId, secretary.id, decision, item.createdAt)) return true;
  const request = itemRequest(item);
  return !!request && hasMessageRequestColumn(store) && !!store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND request_id = ? AND at >= ? LIMIT 1").get(secretary.projectId, secretary.id, request, item.createdAt);
}

/**
 * 검토 r4-1(3차 실측 N7 뒤): 이 비서 턴(since 뒤)에 실린 깨우는 소식 항목을 아직 다 전하지 않았다. 꼬리 끊기와 턴 끝 글(talk-8)이 본다.
 * - 결재·요청 항목은 그 결재·요청을 이은 비서 글이 있으면 전한 것(handledNewsItems 와 같은 기준). 다시 연 요청의 낡은 '끝'은 세지 않는다.
 * - 잇지 못하는 항목(PM 알림·팀원 멈춤, 요청 끝이 둘 이상이라 서버가 잇지 않은 것)은 이 턴의 잇지 않은 소식 글(post: 제목이 있고 완료·막힘·알림) 수가 그만큼 되어야 다 전한 것이다.
 *   예전에는 소식 글이 하나라도 있으면 다 전한 것으로 보아, 소식 둘인 턴에서 첫 소식 post 뒤 끊겨 둘째 소식이 사라졌다. 한 글에 여러 소식을 담았으면 덜 전한 것으로 본다
 *   (끊지 않고 턴이 스스로 끝나기를 기다린다: 예전 동작).
 * 항목을 못 읽으면(창 표가 없음) 소식 글이 하나라도 있는지로 본다. 표·열을 못 읽으면 false(예전처럼 끝 글을 버린다).
 */
export function newsUntold(store: Store, secretary: Pick<Member, "id" | "projectId">, deliveries: readonly Delivery[], since: string): boolean {
  const news = deliveries.filter(d => d.kind === "news" && d.wake);
  if (!news.length) return false;
  const withRequest = hasMessageRequestColumn(store);
  try {
    const every = news.flatMap(d => newsItems(store, d.id)), items = every.filter(item => toTell(item) && !staleDone(store, item));
    if (!items.length && every.some(item => item.alertedAt)) return false;
    if (!items.length) {
      return !store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND channel IS NULL AND ${NOT_AI_NOTICE}
        AND (decision_id IS NOT NULL${withRequest ? " OR request_id IS NOT NULL" : ""} OR (title != '' AND kind IN ('완료','막힘','알림'))) LIMIT 1`).get(secretary.projectId, secretary.id, since);
    }
    const pending = items.filter(item => !itemHandled(store, secretary, item)).length;
    if (!pending) return false;
    const row = store.db.query(`SELECT COUNT(*) AS n FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? AND channel IS NULL AND ${NOT_AI_NOTICE}
      AND decision_id IS NULL${withRequest ? " AND request_id IS NULL" : ""} AND title != '' AND kind IN ('완료','막힘','알림')`).get(secretary.projectId, secretary.id, since) as { n: number } | null;
    return (row?.n ?? 0) < pending;
  } catch { return false; }
}

// ---- 재실측 문제 12: 같은 흐름의 소식 묶기 ----

/**
 * 끝·막힘·팀원 멈춤 소식(곧바로 전한다). PM 알림은 그 글의 종류가 완료·막힘이거나, 끝났거나 취소한 요청의 알림('멈췄어요' 정리, T07)이면 끝 소식이다.
 */
function terminalNews(store: Pick<Store, "getMessage"> & Partial<Pick<Store, "db">>, item: DigestItem): boolean {
  if (item.kind === "request_done" || item.kind === "request_blocked" || item.kind === "member_alert") return true;
  if (item.kind !== "owner_notify" || item.refType !== "message" || !item.refId) return false;
  const kind = store.getMessage(item.refId)?.kind;
  if (kind === "완료" || kind === "막힘") return true;
  if (!item.requestId || !store.db) return false;
  try {
    const book = secretaryBook(store as Pick<Store, "db">);
    const stage = book.available() ? book.request(item.requestId)?.stage : undefined;
    return stage === "dropped" || stage === "done";
  } catch { return false; }
}

/** 그 소식을 낸 PM·팀장(결재 열림은 물은 이, PM 알림은 그 글을 쓴 PM). 모르면 null. */
function newsAuthor(store: Pick<Store, "getDecision" | "getMessage">, item: DigestItem): string | null {
  if (item.kind === "decision_opened" && item.refType === "decision" && item.refId) return store.getDecision(item.refId)?.memberId ?? null;
  if (item.kind === "owner_notify" && item.refType === "message" && item.refId) return store.getMessage(item.refId)?.memberId ?? null;
  return null;
}

/**
 * 재실측 문제 12(명세 C4 의 급함 3초 창 위에): 닫을 때가 된 소식 창을 더 열어 둘 때(ms). 아니면 null(지금 보낸다).
 * 창의 깨우는 항목에 끝·막힘·팀원 멈춤 소식이 없고, '이어질 소식'(결재 열림·PM 알림)을 낸 PM·팀장의 턴이 아직 도는 중(working: 같은 턴에서 다음 결재·완료를
 * 낼 수 있다. 결재를 열면 명부 상태는 '결재 기다림'이 되므로 상태가 아니라 턴으로 본다)이면
 * stepMs 뒤에 다시 본다. 첫 깨우는 항목부터 maxMs 를 넘기지 않는다(12-21 실측: PM 이 결재를 열고 6.8초 뒤 요청을 끝내 비서가 두 번 말했다).
 * 끝 소식은 늘 곧바로 간다(대표가 대화 중이면 PM 완료 → 비서 칸 12초): 앞서 붙잡아 둔 결재 소식도 그 끝 소식과 한 번에 간다.
 */
export function newsHoldUntil(store: Pick<Store, "getDecision" | "getMessage"> & Partial<Pick<Store, "db">>, items: readonly DigestItem[], working: (memberId: string) => boolean, now = Date.now(),
  maxMs: number = SECRETARY_CHAT.newsHoldMaxMs, stepMs: number = SECRETARY_CHAT.newsHoldStepMs): number | null {
  if (maxMs <= 0) return null;
  const wake = items.filter(item => item.wake && item.kind !== "owner_quiet");
  const times = wake.map(item => Date.parse(item.createdAt)).filter(Number.isFinite);
  if (!times.length) return null;
  const cap = Math.min(...times) + maxMs;
  if (now >= cap || wake.some(item => terminalNews(store, item))) return null;
  const busy = wake.some(item => {
    const author = newsAuthor(store, item);
    return !!author && working(author);
  });
  return busy ? Math.min(now + Math.max(stepMs, 50), cap) : null;
}

// ---- C6 이어받기 ----

type ChatRow = HandoverRow;
/** 가린 자리를 뺀 줄들. 남은 말이 없는 줄은 뺀다. 가린 것이 없으면 그대로다. 비밀 값은 찾기를 켠 판에서만 가린다. */
function stillSaid(store: Pick<Store, "db">, rows: readonly ChatRow[]): ChatRow[] {
  const secrets = v040On(store.db, "recall");
  return rows.flatMap(row => { const left = recallable(row, { secrets }); return left ? [{ ...row, title: left.title, body: left.body }] : []; });
}
const cutColumn = (store: Pick<Store, "db">): string => hasRecallCuts(store.db) ? ", recall_cuts_json" : "";

/**
 * C6(T14): 비서가 새 세션으로 뜨거나(모드 켬·CLI 바꿈·세션 잃음) 모드를 다시 켰을 때 첫 봉투 앞에 붙이는 '이어받기'. 대표 칸 최근 20개(시각·누가·한 줄),
 * 비서가 없던 동안의 대표↔총괄 대화(최근 10개), 결정 기록 머리. 열린 요청·결재는 같은 봉투의 판 요약에 있다. 실을 것이 없으면 null.
 * exclude: 이 봉투에 함께 실린 대표 글(겹쳐 싣지 않는다). 0.4.0: 비서 없이 쓰던 프로젝트의 첫 이어받기에는 할 일·진행판·끝나지 않은 글도 싣는다(adopted-handover.ts, 줄이지 않는다). 0.5.0: 찾기를 켠 판은 secretary-carry-text.ts 가 만든다. 이것은 찾기를 끈 판의 글이다.
 */
export function handoverText(store: Store, secretary: Pick<Member, "id" | "projectId">, exclude: ReadonlySet<string> = new Set(), max: number = SECRETARY_CHAT.handoverMax): string | null {
  const projectId = secretary.projectId;
  const conductor = store.getConductor(projectId);
  // 0.4.0: 비서 없이 쓰던 프로젝트. 그때는 팀장 글과 시스템 글도 모두 대표 칸에 있었다: 전환 앞의 글은 대표·총괄·비서의 말만 고른다.
  const adoption = adoptionOf(store, projectId), moved = adoption && adoption.via !== "create" ? adoption : null;
  let rows: ChatRow[];
  try {
    rows = stillSaid(store, (store.db.query(`SELECT id, at, mine, member_id, who, kind, title, body${cutColumn(store)} FROM messages WHERE project_id = ? AND channel IS NULL${moved ? " AND (at >= ? OR mine = 1 OR member_id IN (?, ?, ?))" : ""} ORDER BY at DESC, rowid DESC LIMIT 60`)
      .all(projectId, ...moved ? [moved.at, conductor?.id ?? "", moved.leadId ?? "", secretary.id] : []) as ChatRow[])
      .filter(r => !exclude.has(r.id)).reverse());
  } catch { rows = []; }
  const lastMine = [...rows].reverse().find(r => r.member_id === secretary.id && r.id !== moved?.greetingId)?.at ?? "";
  // 비서가 마지막으로 말한 뒤 총괄이 대표 칸에 말했다: 모드가 꺼져 있던 동안의 대표↔총괄 대화다.
  const away = conductor && rows.some(r => r.member_id === conductor.id && r.at > lastMine)
    ? rows.filter(r => r.at > lastMine && (r.mine === 1 || r.member_id === conductor.id)).slice(-10) : [];
  const awayIds = new Set(away.map(r => r.id));
  const recent = rows.filter(r => !awayIds.has(r.id)).slice(-20);
  const label = (r: ChatRow) => r.mine === 1 ? "대표" : r.member_id === secretary.id ? "비서" : conductor && r.member_id === conductor.id ? "총괄(PM)" : r.member_id ? clipLine(r.who || "팀원", 20) : "시스템";
  // 0.3.1(재실측 문제 3): 시스템 글은 내부 번호를 지우고 싣는다(예전 서버가 남긴 '요청 #rq_… 취소(…). 이 요청으로…' 같은 잘린 확인 글).
  const said = (r: ChatRow) => { const text = r.title?.trim() || r.body || r.kind; return !r.mine && !r.member_id ? stripInternalIds(text).text || text : text; };
  const line = (r: ChatRow) => `- ${clockTime(r.at)} ${label(r)}: ${bracketed(clipLine(said(r), 120))}`;
  const rules = projectRules(store).list(projectId);
  const first = moved ? adoptedHandoverLines(store, secretary, moved) : [];
  if (!recent.length && !away.length && !rules.length && !first.length) return null;
  const rulesLine = rules.length ? [`결정 기록 ${rules.length}개(지침 맨 앞 '대표 결정 기록'). 최근: ${rules.slice(-3).map(r => bracketed(clipLine(r.text, 60))).join(", ")}`] : [];
  const out = [`${HANDOVER_HEAD} 새로 이어받은 세션이라 서버가 앞 대화를 옮겨 붙였다(대표 말 아님). 이어받았다고 말하지 않는다. 여기 없는 지난 일은 추측하지 않는다.`];
  if (recent.length) out.push("대표 칸 최근 대화(오래된 것부터):", ...recent.map(line));
  if (away.length) out.push("비서가 없던 동안 대표↔총괄 대화(최근 10개):", ...away.map(line));
  out.push(...first, ...rulesLine);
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
    rows = stillSaid(store, (store.db.query(`SELECT id, at, mine, member_id, who, kind, title, body${cutColumn(store)} FROM messages WHERE project_id = ? AND channel IS NULL ORDER BY at DESC, rowid DESC LIMIT 20`).all(conductor.projectId) as ChatRow[]).reverse());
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
      AND kind <> '시스템' AND who <> '시스템' AND channel IS NULL AND ${NOT_AI_NOTICE} ORDER BY at DESC, id DESC LIMIT 1`).get(secretary.projectId, secretary.id, since!);
  } catch { return; }
  if (row) store.setMessageMemory(row.id, memory);
}
