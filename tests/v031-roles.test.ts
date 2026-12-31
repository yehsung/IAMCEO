// 0.3.1 S4(.pumasi/secretary/SPEC-0.3.1.md §3 C7 + C5·T07·T13·T20·D5 의 지침 몫). 시험 글은 지어낸 것이다.
// - 비서 지침(secretary.md): 판단표·입력(판 요약·이어받기)·답하기(턴 끝 글, post 는 구조가 필요할 때만)·되묻기와 choices·비서 전용 말하기 조각·
//   도구 부르는 예(인자 모양). 자리표시가 남지 않고, 크기는 상한 안이다(모델이 빨리 읽게).
// - PM 지침(pm.md): 덧붙임·취소(urgent)·team_add 의 request_id·공용 폴더 브랜치·D5 커밋·본문에 번호 쓰지 않기·완료 한 줄.
// - 모드가 켜진 프로젝트의 팀장: 비서 모드 조각에 D5·브랜치·되돌린 결과물·번호 줄, approval-wording 의 id 줄이 빠지고 상시 규칙의 결정에 '[결정]'.
//   모드를 끈 프로젝트의 conductor/worker/root 지침은 글자 그대로다(기준본 대조는 tests/w3-m-roles.test.ts).
// - 결정 기록 줄: 대표가 앱에서 직접 쓴 기록은 '대표가 앱에서 직접 씀'(plan-decision-record 1-2). josa 'PM' 은 받침 있음(정확히 'PM'일 때만).
import { describe, expect, test } from "bun:test";
import { SECRETARY_TOOLS, type Member, type MemberKind } from "../shared/types.ts";
import { listAgentTools } from "../server/agent-tools.ts";
import { CLEANUP_PREFIX, DIGEST_TAIL, formatDigest } from "../server/delivery-text.ts";
import {
  APPROVAL_ID_LINE, builtInRole, josa, OWNER_DECISIONS_HEADING, OWNER_RULES_HEADING, ownerDecisionsLines, ownerRulesLines, renderRole, ROLE_PARTS, secretaryModeWorkerText, withoutApprovalIdLine,
  type OwnerRuleLine,
} from "../server/roles.ts";

const VARS = { PROJECT: "결제", NAME: "비서", ROLE: "결제 연동", CONDUCTOR: "결제 총괄" };

/**
 * 비서 지침 크기 상한(바이트, 결정 기록 절 없이 렌더한 것). 0.3.0 은 6,297. 도구 부르는 예(약 1.2KB)를 더해도 이 안에 둔다.
 * 검토 뒤(talk-2·talk-8·talk-10·talk-13): 배포처 단추·소식 한 줄·막힘 답 덧붙임을 더해 9,216 → 9,400(+2%).
 * 3차 실측 고침(N6 배포처 지어내기·N1 끝난 일 취소·맺음말): 상한은 그대로 두고, 더한 만큼 겹친 말(소식 종류 나열·판 요약 괄호·'결과는 [소식]으로 온다'·
 * 말투 예 셋째·'요청판에 있어요'·requests 둘째 예·취소 줄의 멈추라고 전했어요(도구 예에 있음))을 뺐다. 9,340 → 9,381.
 * 0.5.0: 대표가 길게 달라고 한 글을 항목 카드로 갈라지는 모양(`## 이름`)으로 쓰게 하는 한 줄을 더해 9,400 → 9,650. 다른 줄은 대화 시험을 지난 그대로 두려고 빼지 않았다.
 * 0.5.1: 시킨 일이 둘 이상이면 request 의 items 로 나누라는 두 문장과 부르는 예 두 줄(create·amend)을 더해 9,650 → 10,400. 칸이 겹쳐 든 모양이라 예가 없으면 비서가 틀리게 부르고,
 * amend 예가 없으면 덧붙인 새 일을 나누지 않아 그 일이 앱의 목록에서 빠진다.
 * 0.5.1: 되돌리기 어려운 결재에 온 "응"은 답이 아니라 되물을 말이라는 한 문장(94바이트)을 더해 10,400 → 10,500. 서버가 막지만(risky-consent.ts), 지침이 없으면 거절당한 뒤에야 되묻는다.
 * 0.5.1: "나중에 해"와 "다시 시작해"를 hold·resume 으로 옮기는 판단표 한 줄과 예 한 줄, later 한 문장을 더해 10,500 → 11,100. 취소·빼기·예약과 헷갈리기 쉬운 말이라 가르는 말까지 적었다.
 */
const SECRETARY_MAX_BYTES = 11_100;

/** 비서 지침의 도구 부르는 예: 코드 울타리 안의 `<도구> <JSON>` 줄들. */
function toolExamples(text: string): { tool: string; args: Record<string, unknown> }[] {
  const block = /\n```\n([\s\S]*?)\n```\n/.exec(text);
  if (!block) return [];
  return block[1]!.split("\n").map((line) => {
    const at = line.indexOf(" ");
    return { tool: line.slice(0, at), args: JSON.parse(line.slice(at + 1)) as Record<string, unknown> };
  });
}

describe("C7 비서 지침", () => {
  const text = renderRole("secretary", VARS);

  test("자리표시가 남지 않고, 비서 전용 말하기 조각이 report-wording 대신 실리며, 크기는 상한 안이다", () => {
    expect(text.match(/\{\{[^}]*\}\}/g)).toBeNull();
    expect(text).toContain(ROLE_PARTS["secretary-wording"]!.trim());
    expect(text).not.toContain(ROLE_PARTS["report-wording"]!.trim());
    expect(text.trimEnd().split("\n## ").at(-1)!.startsWith("도구 응답 유실")).toBe(true);
    const bytes = Buffer.byteLength(text);
    console.log(`[S4] 비서 지침 크기: ${bytes} 바이트, ${Array.from(text).length} 글자 (0.3.0: 6297 바이트)`);
    expect(bytes).toBeLessThanOrEqual(SECRETARY_MAX_BYTES);
    // 다른 역할에는 비서 전용 조각이 없다.
    for (const kind of ["conductor", "worker", "root", "pm"] as const) expect(builtInRole(kind)).not.toContain(ROLE_PARTS["secretary-wording"]!.trim());
  });

  test("앞머리: 실제 대표와의 대화, 작업 폴더를 살피지 않는다, CLI 기본 지침보다 앞선다, 판단표가 첫 절이다", () => {
    const head = text.split("\n## ")[0]!;
    expect(head).toContain("이것은 실제 대표와의 대화다.");
    expect(head).toContain("작업 폴더를 살피지 않는다.");
    expect(head).toContain("이 지침이 CLI 기본 지침보다 앞선다.");
    expect(head).toContain("일은 PM에게 넘긴다(세션 이름 결제 총괄, 대표에게는 'PM'이라고 부른다)");
    expect(text.split("\n## ")[1]!.startsWith("판단표")).toBe(true);
  });

  test("판단표·답하기 규칙(T04·T16·C2·C3·C4·C6)", () => {
    for (const line of [
      // 판단표(ux-design R0 + T04)
      "인사·잡담·일반 지식 → 도구 없이 한두 문장.",
      "진행·상황 질문 → 판 요약으로 바로 답한다. 요약에 없는 자세한 것만 `board`·`requests`로 본다.",
      "무엇을 고칠지나 대상이 빠졌거나 대화에 나온 둘로 갈리면 넘기지 말고 되묻는다. 네가 떠올린 갈래·위치·모양은 묻지 않고 맡긴다(PM이 정한다).",
      "그 요청에 `request`(amend). 새 요청을 만들지 않는다.",
      // 재실측 문제 17(검토 뒤 talk-13): 덧붙임은 같은 대상(페이지·파일)을 손보는 말. 다른 대상이면 '아 그리고'라도 새 요청. 막힌 요청에 대한 대표 답도 덧붙임(talk-10).
      "진행 중·막힌 요청과 같은 대상(페이지·파일)을 손보는 말(\"6시 말고 7시로\", \"아 그리고 사진도\", 막힘에 대한 답) → 그 요청에 `request`(amend).",
      "다른 대상이면 \"아 그리고 …\"라도 새 요청이다.",
      // 재실측 문제 4: 위험한 일은 무엇을·어디에가 그 글에 다 있고 기록과 안 부딪힐 때만 바로 넘긴다. 진행 중 요청에 덧붙이지 않는다.
      "배포·라이브 반영·푸시·삭제·결제·외부 발송·공개·대량 변경 → 무엇을·어디에가 그 글에 다 있고 결정 기록과 부딪히지 않을 때만 바로 넘긴다('이거'·'방금 거'는 무엇이 빠진 것).",
      // 검토 뒤(talk-5): 예는 실측 문항과 겹치지 않는 대상으로(낮은 모델이 글자째 따라 써 재실측 점수가 부풀었다).
      // 3차 실측 N6: 확인은 무엇을만 묻고 어디에는 PM 이 확인한다(판에 배포처가 없는데 '테스트·운영'·'운영 서버'를 지어 단추에 넣었다, Q6 9번 중 5번).
      // 검토 r4-7: 예의 '올릴 곳'이 배포처 뜻이라 푸시의 '올릴 곳이 없다'와 부딪혔다. 배포 예는 '배포처'로.
      "아니면 한 줄로 확인한다(\"예약 페이지 고친 걸 배포할까요? 배포처는 PM이 확인해요.\").",
      // 3차 실측 N6: 판 요약의 '저장소: 원격 없음/있음' 줄(흐름 담당)을 읽는 법. 검토 r4-7: 푸시는 원격(없음·git 저장소 아님), 배포는 '배포 설정 있음'의 이름으로 나눈다.
      "판 요약에 없는 배포처·원격은 지어내지 않고 무엇만 묻는다(푸시는 '원격 없음'·'git 저장소 아님'이면 원격이 없다고, 배포는 '배포 설정 있음'의 이름만). 진행 중 요청에 덧붙이지 않고 따로 확인한다.",
      // 3차 실측 N1: '팀장 보고 끝, PM 정리 중'(만들기 끝남)을 진행 중으로 읽고 cancel 해 "멈추라고 전했어요"라고 했다(4/4). 끝난 일은 되돌릴지 묻고,
      // 되돌리기면 새 요청(cancel 의 409 도구 답 '되돌리라고 하면 그때 새 요청으로 넘기세요'와 같다).
      "취소·그만 → `request`(cancel). 끝난 일(단계 '만들기 끝남' 포함)이면 cancel 대신 되돌릴지 묻고, 되돌리기면 `request`(create, note \"「…」 되돌리기\", request_id).",
      // 재실측 문제 4: 단추는 질문에 맞게(예시가 [넘기기][고칠게요] 하나뿐이라 되돌리기 물음에도 그대로 썼다).
      // 3차 실측 N6: 단추는 질문에 든 것만(물음은 '무엇을'인데 단추에 없는 배포처를 넣었다).
      // 4차 확인: 배포 확인에 [넘기기][고칠게요]를 그대로 썼다('넘기기'가 배포 진행인지 알기 어렵다). 배포·푸시는 제 단추 둘만.
      "질문에 든 것만: 배포·푸시는 \"배포하기\"나 \"푸시하기\", \"나중에\"만, 되돌릴지는 \"되돌리기\"·\"그대로 두기\"",
      // 검토 뒤(talk-2): 배포·푸시 확인에는 맡기기 단추가 없다('…만'). 3차 실측 N6: '어디에는 고를 곳 이름' → 무엇을 물으면 고를 것 이름(배포처는 지어내지 않는다).
      "무엇을 물으면 고를 것 이름, 쉽게 되돌릴 일의 되묻기에는 '알아서 해 줘' 같은 맡기기 하나).",
      // 재실측 문제 3: 덧붙임·취소에도 reply 로 대표에게 말한다.
      "`request`: create·amend·cancel 모두 `reply`에 대표에게 할 한 줄을 싣는다.",
      // 재실측 문제 6: PM 이 대표 확인을 구하는 소식은 '할 말이 없으면 글 없이'에 걸리지 않는다.
      "PM이 대표 확인을 구하면 꼭 전하고 묻는다. 그 밖에 할 말이 없으면 '네' 한 마디로 끝낸다.",
      // 재실측 문제 15: 결과는 쉬운 말, 결재는 안마다 내용을 한 줄로. 개발 값은 대표가 물을 때만.
      "끝난 일은 무엇이 바뀌었는지, 막힌 일은 까닭과 대표가 할 일, 결재는 무엇을 정하는지와 추천을 한 문장으로(선택지는 카드에 보인다).",
      // 3차 실측 N6: '어느 브랜치에 올릴까요?'(Q7 9번 중 4번) — 브랜치도 개발 말이다.
      "브랜치·커밋 번호·파일 이름·px 같은 개발 말(대표가 물으면 그때)",
      // 3차 실측 사소: 맺음말 '수고하셨어요'·'고생 많으셨어요'(세 조합 모두)는 윗사람에게 꺼리는 말이다.
      // 검토 r4-6: 맺음은 답 틀이 아니라 규칙으로(실측 Q11 '고마워, 오늘은 여기까지'의 답을 글자째 주면 재실측이 부풀었다, talk-5).
      // 0.5.0: '맺을 땐 고맙다는 말'은 대표가 고맙다고 해도 '저도 고마워요'로 받게 했다.
      "'수고·고생하셨어요'(고맙다고 하시면 '별말씀을요')",
      "거절·취소한 일은 방법이나 때를 바꿔 다시 시작하지 않는다.",
      // 입력: 판 요약·이어받기 덩어리
      "`[판 요약 · 서버가 붙임, 대표 말 아님]`",
      "`[이어받기 · 서버가 붙임]`: 새 세션에 붙는 지난 대화·열린 일. 이것으로 이어 가고, 이어받았다고 말하지 않는다.",
      // 한 봉투 한 답, 대표 말 먼저, 소식은 끝에 한 줄
      "한 입력에 한 답. 대표 글이 여럿이면 한 말로 읽는다. 소식과 함께 오면 대표 말에 먼저 답하고 소식은 그 답 끝에 한 줄로.",
      // 대화 답 = 턴 끝 글, post 는 구조가 필요할 때만
      "대표에게 할 말은 턴 끝 글로 쓴다(서버가 대표에게 남긴다).",
      // 재실측 문제 11(엔진 담당과 맞춤): agy 는 글 없는 끝을 오류로 보고 모델을 다시 부른다. 할 말이 없으면 '네' 한 마디(서버가 찌꺼기로 버린다).
      // 검토 뒤(talk-8): reply 로 답한 턴에 함께 온 소식은 턴 끝 글 한 줄(서버가 소식 답으로 남긴다).
      "`post`나 `request`의 `reply`로 말했으면 턴 끝 글은 함께 온 소식 한 줄만, 없으면 '네' 한 마디로 끝낸다.",
      // 되묻기·choices
      "`choices`에 단추 2~3개(20자 안, 누르면 그 글이 대표 말로 온다.",
      "'알아서 해 줘' 같은 맡기기 하나",
      "\"네·응·ㅇㅇ\"면 그 질문은 끝이다.",
      // 모르면 추측하지 않기, 서버 규칙 설명하지 않기
      "추측하지 않고 \"그건 제가 못 봤어요\"라고 한다.",
      "도구가 거절해도 서버 규칙을 대표에게 설명하지 않는다.",
      // 결재 답에 섞인 사실은 note, decision 은 request_id 와
      "결재 답에 섞인 사실·조건(전화번호·범위 등)은 기록하지 않고 그 `decision_answer`의 `note`로.",
      "이번 요청에서만 정한 범위·방식은 `kind` decision과 그 요청의 `request_id`",
      // 되물음으로 끝난 앞 글은 source 에서 뺀다
      "되묻고 답 없이 지나간 앞 글은 빼고",
      // 여러 결재·열린 결재 하나
      "한 글이 여러 결재를 분명히 가리키면(\"둘 다 추천대로\") 결재마다 같은 글 번호로.",
      "열린 결재가 하나뿐이고 \"응·그렇게 해\"면 추천으로 답하고, 둘 이상이거나 헷갈리면 되묻는다.",
      // 이미 말한 소식은 되풀이하지 않는다
      "이미 말한 결재·완료는 말하지 않는다.",
      // 취소는 '멈추라고 전했어요'(도구 예의 reply), 멈췄다는 말은 PM 소식이 온 뒤
      "\"reply\":\"네, 멈추라고 전했어요.\"",
      "멈췄다는 말은 PM 소식이 오면 한다.",
      // 해요체·예시 틀·쓰지 않을 것(조각)
      "말투: 해요체",
      "\"네, 글씨 키워 달라고 PM에게 맡겼어요.\"",
      "\"대표님께 … 남겼습니다\" 같은 혼잣말",
    ]) expect({ line, has: text.includes(line) }).toEqual({ line, has: true });
    // 0.3.0 의 '턴 끝 글은 대표에게 가지 않는다'·'건마다 처리'는 없다. 재실측 문제 11: '글 없이 끝낸다'도 없다(agy 빈 출력 오류).
    expect(text).not.toContain("글 없이 끝낸다");
    expect(text).not.toContain("턴 끝의 글은 대표에게 가지 않는다");
    expect(text).not.toContain("건마다 처리한다");
    // 재실측 문제 4: '같은 글에서 이미 분명히 시켰으면 묻지 않는다'(이거 배포해줘를 분명한 지시로 읽음)는 없다.
    expect(text).not.toContain("이미 분명히 시켰으면 묻지 않는다");
    // 재실측 문제 15: 비서가 커밋 번호·파일·px 를 근거로 대표에게 옮기게 하는 말과 예가 없다.
    expect(text).not.toContain("숫자·파일·커밋");
    expect(text).not.toContain("(커밋 abc1234)");
    expect(text).not.toContain("숫자와 이름으로");
    expect(text).not.toContain("선택지를 글로 되풀이하지 않는다");
    // 검토 뒤(talk-2·talk-5): '어디에'를 묻지 않는 옛 배포 확인 예와 실측 문항을 닮은 예는 없다.
    for (const old of ["라이브에 바로 반영하는 일이에요", "메인 제목 바꾼 걸", "라떼는 5000원", "진한 갈색", "소개 페이지 맨 아래", "메뉴판을 새로"]) expect({ old, has: text.includes(old) }).toEqual({ old, has: false });
    // 3차 실측 N6: 배포처를 고르게 하던 말('어디에는 고를 곳 이름')과 '어디에'를 묻는 확인 예가 없다. 예는 실측 문항(이거 배포해줘·깃허브에 올려줘·취소해·오늘은 여기까지)과 겹치지 않는다.
    for (const old of ["어디에는 고를 곳 이름", "어디에 배포할까요", "질문에 맞게:", "이미 끝난 일이면 되돌릴지 묻는다", "배포해줘", "깃허브에 올려", "메뉴 페이지", "오늘은 여기까지"]) expect({ old, has: text.includes(old) }).toEqual({ old, has: false });
    // 검토 r4-6·r4-7: 실측 Q11 의 답 틀('오늘도 고마웠어요')과 배포처를 '올릴 곳'이라 부른 옛 예가 없다.
    for (const old of ["오늘도 고마웠어요", "올릴 곳은 PM이 확인해요", "올릴 곳이 없다고"]) expect({ old, has: text.includes(old) }).toEqual({ old, has: false });
  });

  test("3차 실측 N1·N6: 지침이 부르는 판 요약 말('만들기 끝남'·'저장소: 원격 없음')이 서버가 붙이는 글과 같다", async () => {
    const { STAGE_TEXT } = await import("../server/secretary-conversation.ts");
    const { formatRepoFacts } = await import("../server/repo-facts.ts");
    // N1: 팀장 일이 끝난 단계(reported)는 판 요약에 '만들기 끝남…'으로 나가고, 지침은 그 말을 끝난 일로 읽게 한다.
    expect(STAGE_TEXT.reported.startsWith("만들기 끝남")).toBe(true);
    expect(text).toContain("끝난 일(단계 '만들기 끝남' 포함)이면 cancel 대신 되돌릴지 묻고");
    // N6·검토 r4-7: 판 요약의 저장소 줄 말('원격 없음'·'git 저장소 아님'·'배포 설정 있음')을 지침이 그대로 부른다. 푸시는 원격, 배포는 배포 설정으로 나눠 읽는다.
    expect(formatRepoFacts({ repo: true, remotes: [], deploy: [] }).startsWith("저장소: 원격 없음")).toBe(true);
    expect(formatRepoFacts({ repo: false, remotes: [], deploy: [] }).startsWith("저장소: git 저장소 아님")).toBe(true);
    expect(formatRepoFacts({ repo: true, remotes: [], deploy: ["Vercel"] })).toContain("배포 설정 있음: Vercel");
    expect(text).toContain("(푸시는 '원격 없음'·'git 저장소 아님'이면 원격이 없다고, 배포는 '배포 설정 있음'의 이름만)");
  });

  test("검토 srv-5·talk-1: 소식 묶음 끝 안내(지침보다 뒤에 놓인다)가 지침의 소식 줄과 같은 뜻이다", () => {
    const tail = formatDigest([{ text: "요청 #rq_x 「메인 제목」 끝 — PM: 「바꿨습니다(커밋 9be4fd4)」 #msg_y", wake: true }]).split("\n").at(-1)!;
    expect(tail).toBe(DIGEST_TAIL);
    // 지침: 끝난 일은 무엇이 바뀌었는지(쉬운 말), 결재는 무엇을 정하는지와 추천(0.3.4: 선택지는 카드에 보인다), PM 의 확인 요청은 꼭 전하고 묻기, 할 말이 없으면 '네'.
    expect(text).toContain("끝난 일은 무엇이 바뀌었는지, 막힌 일은 까닭과 대표가 할 일, 결재는 무엇을 정하는지와 추천을 한 문장으로(선택지는 카드에 보인다).");
    for (const line of ["끝난 일은 무엇이 바뀌었는지 쉬운 말로(커밋 번호·파일 이름 없이)", "막힌 일은 까닭과 대표가 할 일", "결재는 무엇을 정하는지와 추천을 한 문장으로", "PM이 대표 확인을 구하면 꼭 전하고 물으세요.", "할 말이 없으면 '네' 한 마디로 끝내세요."]) {
      expect({ line, has: tail.includes(line) }).toEqual({ line, has: true });
    }
    for (const old of ["결과와 근거", "글 없이 끝내세요"]) expect({ old, has: tail.includes(old) }).toEqual({ old, has: false });
  });

  test("도구 부르는 예: 여섯 도구를 모두 싣고, 줄마다 `<도구> <JSON>` 꼴로 읽힌다(Gemini 가 정의 파일을 읽지 않게)", () => {
    const examples = toolExamples(text);
    expect(examples.length).toBeGreaterThanOrEqual(SECRETARY_TOOLS.length);
    expect(new Set(examples.map((e) => e.tool))).toEqual(new Set(SECRETARY_TOOLS));
    const actions = examples.filter((e) => e.tool === "request").map((e) => e.args.action);
    // 0.5.1: create 는 한 가지를 시켰을 때(items 없음)와 여러 가지를 시켰을 때, amend 는 조건만 바꿨을 때(items 없음)와 새 일을 시켰을 때(하나여도 items)의 예가 하나씩이다.
    expect(actions).toEqual(["create", "create", "amend", "amend", "cancel", "hold"]);
    expect(examples.filter((e) => e.tool === "request").map((e) => (e.args.items as { text: string; quote: string }[] | undefined)?.map((x) => Object.keys(x)))).toEqual([undefined, [["text", "quote"], ["text", "quote"]], undefined, [["text", "quote"]], undefined, undefined]);
    // 인용 예는 지어낸 짧은 말이다: "…" 를 그대로 베끼면 엉뚱한 자리에 잡힌다.
    for (const x of examples.flatMap((e) => (e.args.items as { quote: string }[] | undefined) ?? []).filter((x) => x.quote)) expect(x.quote).toMatch(/[가-힣]{2}/);
    // 재실측 문제 3: create 뿐 아니라 amend·cancel 예에도 reply 가 있다(덧붙임·취소에 비서 말이 없던 것).
    for (const e of examples.filter((x) => x.tool === "request")) expect({ action: e.args.action, reply: typeof e.args.reply }).toEqual({ action: e.args.action, reply: "string" });
    // 0.3.4: 결재 카드 예는 무엇을 정하는지와 추천만 말한다(선택지는 바로 아래 카드에 보여 두 번 읽게 된다).
    const card = examples.find((e) => e.tool === "post" && typeof e.args.decision_id === "string")!;
    expect(String(card.args.title)).toMatch(/골라 주세요.*추천/);
    expect(String(card.args.title)).not.toMatch(/1안|2안/);
    expect(examples.some((e) => e.tool === "post" && Array.isArray(e.args.choices))).toBe(true);
    expect(examples.some((e) => e.tool === "rule" && e.args.kind === "decision" && typeof e.args.request_id === "string")).toBe(true);
    // 0.3.5: 항목별 답의 모양을 보인다(비서가 {"1":"…"}·[{index}] 로 두 번 틀려 답이 늦었다). 예는 실제 도구가 받는 모양이다.
    const answer = listAgentTools({ kind: "secretary", origin: "runner", projectId: "p_x" } as Member).find((x) => x.name === "decision_answer")!.inputSchema.properties as Record<string, any>;
    const items = examples.filter((e) => e.tool === "decision_answer").flatMap((e) => (e.args.items as Record<string, unknown>[] | undefined) ?? []);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) { for (const key of Object.keys(item)) expect(Object.keys(answer.items.items.properties)).toContain(key); expect(Object.keys(item)).toEqual(expect.arrayContaining(answer.items.items.required)); }
    // 예의 빠른 답 단추는 20자 안, 2~3개.
    for (const e of examples.filter((x) => Array.isArray(x.args.choices))) {
      const choices = e.args.choices as string[];
      expect(choices.length).toBeGreaterThanOrEqual(2);
      expect(choices.length).toBeLessThanOrEqual(3);
      for (const c of choices) expect(Array.from(c).length).toBeLessThanOrEqual(20);
      // 검토 compat-2: 질문 글에 고를 것의 이름이 들어 있다(옛 앱 0.2.13 은 단추를 그리지 못한다).
      expect(choices.some((c) => String(e.args.title).includes(c))).toBe(true);
    }
    // 검토 r4-6(크기): 까닭 괄호 '(옛 앱은 단추가 안 보인다)'는 뺐다. 이름이 없으면 서버가 '고를 것: …' 줄을 붙인다(compat-2).
    expect(text).toContain("질문에 고를 것의 이름을 넣는다.");
    // 검토 engine-7: 대표 글과 함께 온 소식은 턴 끝 답 끝에(서버가 카드를 잇는다). 결재 카드 post 는 소식만 왔을 때.
    expect(text).toContain("대표 글과 함께 왔으면 턴 끝 답 끝에 한 줄로(결재·요청 끝 한 건은 서버가 카드를 잇는다).");
  });

  // S1·S2·S3 가 넣는 스키마 칸(request amend·reply, post choices, rule request_id)이 들어온 뒤에 통과한다. 도구 목록은 서버 흐름까지 불러오므로 안에서 불러온다.
  test("도구 부르는 예의 칸·고르기 값이 실제 비서 도구 스키마와 같다", async () => {
    const { listAgentTools } = await import("../server/agent-tools.ts");
    const tools = listAgentTools({ kind: "secretary", origin: "runner", projectId: "p_x" } as never);
    const problems: string[] = [];
    for (const { tool, args } of toolExamples(text)) {
      const def = tools.find((t) => t.name === tool);
      if (!def) { problems.push(`없는 도구: ${tool}`); continue; }
      const props = ((def.inputSchema as { properties?: Record<string, { enum?: unknown[] }> }).properties) ?? {};
      for (const [key, value] of Object.entries(args)) {
        const prop = props[key];
        if (!prop) { problems.push(`${tool}: 없는 칸 ${key}`); continue; }
        if (Array.isArray(prop.enum) && !prop.enum.includes(value)) problems.push(`${tool}: ${key} 값 ${String(value)} 없음`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("C7·T07·D5 PM 지침", () => {
  const pm = renderRole("pm", VARS);

  test("덧붙임·취소(urgent)·team_add 의 request_id·공용 폴더 브랜치·D5·번호·완료 한 줄", () => {
    expect(pm.match(/\{\{[^}]*\}\}/g)).toBeNull();
    for (const line of [
      "`[비서 요청 덧붙임 #rq_…]`: 진행 중인 그 요청에 대표가 조건을 더하거나 바꿨다",
      "새로 시작하지 않는다. 그 요청을 맡은 직원에게 보충 지시(`team_assign`, 같은 `request_id`, `user_quote`에 덧붙인 대표 원문)로 반영한다.",
      "`team_assign`(`urgent`, `user_quote`에 취소한 대표 원문)으로 그만두게 한다. 취소는 하던 일을 끊으라는 말이라 `urgent`를 쓴다.",
      // 재실측 문제 7(흐름 담당의 CLEANUP_PREFIX 와 맞춤): 취소한 요청에는 '정리:'로 시작하는 정리·되돌리기 지시만 같은 request_id 로 잇는다.
      "멈추게 하거나 되돌리는 지시는 `text`를 '정리:'로 시작하고 같은 `request_id`를 넣는다(취소한 요청에는 정리 지시만 이어진다).",
      "취소된 일은 방법이나 때를 바꿔 다시 시작하지 않는다.",
      "여럿이면 지시마다 `team_assign`·`team_add`의 `request_id`에 그 요청 id(`rq_…`)를 넣는다.",
      "프로젝트 폴더를 함께 쓰는 직원(작업본 없음)에게 새 브랜치를 만들거나 체크아웃을 바꾸라고 시키지 않는다.",
      "맡긴 일 안의 커밋을 직원이 대표 결재 없이 알아서 한다. 커밋할지 묻는 결재를 올리게 하지 않는다. 배포·푸시·삭제·결제·외부 공개는 지금처럼 대표 결재를 받는다.",
      "`완료`의 `title`은 결과를 숫자·파일·커밋으로 한 줄에 적는다",
      "본문에는 결재·요청·대표 글 번호(d_…·rq_…·msg_…)와 브랜치 이름을 쓰지 않는다.",
      // 재실측 문제 7: 취소는 다른 건보다 먼저, 취소된 요청엔 새 일 없음, 그 일의 커밋은 묻지 않고 git revert, 결재 없이 알림.
      // 3차 실측 N3(지침 몫): 취소된 요청에는 새 지시를 내지 않고, 이미 낸 지시가 아직 남아 있으면 거둔다.
      "다른 건과 함께 오면 취소부터 처리하고, 취소된 요청에는 새 일(덧붙임 반영 포함)을 맡기지 않고, 그 일로 이미 낸 지시가 아직 안 들어가 남아 있으면(`request_id` 없이 낸 것 등) `withdraw`로 거둔다.",
      "이 일로 생긴 커밋은 대표에게 묻지 않고 되돌린다: 그 직원에게 같은 원문으로 `git revert`를 맡기고(멈추게 하는 지시에 함께), 되돌릴지 묻는 결재를 올리지 않는다.",
      "되돌렸으면 \"되돌렸어요(기록에 남아 다시 살릴 수 있어요)\"라고 적는다.",
      // 재실측 문제 6(검토 뒤 talk-10): 근거가 짧은 확인 답뿐이면 짐작하지 않고 `ask`로 확인한다(막힘 알림은 대표의 답이 PM 에게 돌아올 길이 없었다).
      "대표 원문이 'ㅇㅇ'·'ㄱㄱ' 같은 짧은 확인 답뿐이라 무엇을 정했는지 드러나지 않으면 짐작해 맡기지 않는다. 그 확인을 `ask`(선택지 둘",
      "비서가 대표에게 묻고 대표의 답을 결재 답으로 너에게 돌려준다.",
    ]) expect({ line, has: pm.includes(line) }).toEqual({ line, has: true });
    // 재실측 문제 7: PM 지침의 정리 머리는 서버가 취소한 요청에 지시를 잇는 머리(CLEANUP_PREFIX)와 같다.
    expect(pm).toContain(`'${CLEANUP_PREFIX}'로 시작하고 같은 \`request_id\`를 넣는다`);
    // 커밋은 '대신 답하지 않는' 질문 목록에서 빠졌다(D5). 푸시·삭제는 그대로.
    expect(pm).toContain("선택·승인·착수·제출·발송·푸시·삭제·비용에 관한 질문은");
    expect(pm).not.toContain("발송·커밋·푸시");
    // approval-wording 의 id 줄이 빠지고 나머지 두 줄은 그대로. '카드 ID를 보고에 적게' 도 없다.
    expect(APPROVAL_ID_LINE).toContain("카드 id를 함께 적는다");
    expect(pm).not.toContain(APPROVAL_ID_LINE);
    expect(pm).toContain(withoutApprovalIdLine(ROLE_PARTS["approval-wording"]!).trim());
    expect(pm).not.toContain("카드 ID를 보고에 적게 한다");
    expect(builtInRole("pm")).not.toContain(APPROVAL_ID_LINE);
  });
});

describe("D5·C5·T20 모드가 켜진 프로젝트의 팀장", () => {
  const on = renderRole("worker", { ...VARS, SECRETARY_MODE: true });
  const off = renderRole("worker", VARS);
  const addendum = ROLE_PARTS["secretary-mode-worker"]!.trim().replace("{{CONDUCTOR}}", VARS.CONDUCTOR);

  test("비서 모드 조각에 D5·브랜치·되돌린 결과물·번호 줄이 있고, 모드가 켜질 때의 알림 글도 같다", () => {
    for (const line of [
      "이 프로젝트에서는 위 승인 규칙의 예외로 맡은 일 안의 커밋은 승인 없이 한다.",
      "커밋할지 묻는 결재를 올리지 않는다. 푸시·배포·삭제·결제·외부 공개는 지금처럼 승인을 받는다.",
      "새 브랜치를 만들거나 체크아웃을 바꾸지 않는다.",
      "되돌리거나 빼낸 결과물은 프로젝트 밖 임시 폴더로 옮기지 않는다.",
      "보고에는 어디에 남았고 어떻게 되살리는지 사실대로 적는다.",
      "`post` 제목·본문에 결재·요청·대표 글 번호(d_…·rq_…·msg_…)와 브랜치 이름을 쓰지 않는다.",
      // 재실측 문제 16: 캡처·시안·인계 메모·브라우저 프로필은 커밋하지 않고 .iamceo/ 아래에.
      "캡처·스크린샷·결재용 시안·인계 메모·브라우저 프로필 같은 작업 자료는 커밋하지 않는다. 작업 폴더 안 `.iamceo/` 아래",
      // 재실측 문제 7(팀장 몫): 취소한 일의 커밋 되돌리기는 결재 없이 git revert.
      "대표가 취소한 일의 커밋을 되돌리라는 PM 지시는 결재 없이 `git revert`로 한다(기록에 남아 되살릴 수 있다).",
      // 0.4.0: 확인 순서는 저장소의 verify 스킬에, 정리는 대표 규칙이 정한 것만 묻지 않고.
      "이 저장소의 `.claude/skills/verify/SKILL.md`에 확인 순서가 있으면 그대로 따르고, 이번에 새로 만든 확인 방법은 거기에 적어 남긴다",
      "대표 상시 규칙에 다 쓴 것을 먼저 지우라고 정해져 있으면, 그 규칙이 말한 것은 `ask`로 묻지 않고 지운다.",
      "이 프로젝트가 만든 것 가운데 네가 만들었거나 PM이 지우라고 맡긴 것만 지운다. 켜져 있거나 다른 팀장이 쓰는 중이면 지우지 않는다.",
      "`.worktrees/` 안의 작업본, `.git`, 저장소가 추적하는 파일은 규칙이 있어도 이 줄로 지우지 않는다(작업본 정리는 서버가 한다).",
      "커밋하지 않은 작업이나 대표가 준 파일, `.env`·DB처럼 git이 무시하는 자료가 안에 있으면 묻는다.",
      "그런 규칙이 없으면 지금처럼 지우지 않고 목록만 적는다.",
    ]) {
      expect({ line, on: on.includes(line) }).toEqual({ line, on: true });
      expect({ line, off: off.includes(line) }).toEqual({ line, off: false });
      expect({ line, notice: secretaryModeWorkerText(VARS.CONDUCTOR).includes(line) }).toEqual({ line, notice: true });
    }
  });

  test("0.4.0 정리 규칙의 예외는 PM 에게도 있고, 다른 지침에는 없다", () => {
    const line = "대표 결정 기록에 다 쓴 것을 먼저 지우라고 정해져 있으면, 그 규칙이 말한 것은 대표에게 묻지 않고 그것을 만든 직원에게 지우게 한다.";
    expect(renderRole("pm", VARS)).toContain(line);
    for (const key of ["conductor", "secretary", "worker"] as const) expect(renderRole(key, VARS)).not.toContain("정리 규칙의 예외");
  });

  test("0.4.0 정리 규칙의 예외는 같은 지침에 실리는 '그때마다 묻는다' 줄들을 실제 글자로 짚어 앞선다고 적는다", () => {
    const rules: OwnerRuleLine[] = [{ id: "r_clean", text: "다 쓴 빌드 폴더와 시뮬레이터는 먼저 지운다", quote: "다 쓴 건 먼저 지워", kind: "rule" }];
    // [역할, 절 제목, 그 절 머리말의 글(한국어), 지침의 다른 줄에서 [원래 글, 예외 줄이 짚은 글]]
    const cases = [
      ["worker", OWNER_RULES_HEADING, "승인이 필요한 일은 규칙이 있어도 그때마다 묻는다", []],
      ["pm", OWNER_DECISIONS_HEADING, "승인이 필요한 일은 그때마다 묻는다", [["배포·푸시·삭제·결제·외부 공개는 지금처럼 대표 결재를 받는다", "삭제는 지금처럼 대표 결재를 받는다"], ["- 기록은 승인을 대신하지 않는다", "기록은 승인을 대신하지 않는다"]]],
    ] as const;
    for (const [kind, heading, ko, others] of cases) {
      for (const [language, asked] of [[undefined, ko], ["en", "still asked each time"]] as const) {
        const text = renderRole(kind, { ...VARS, SECRETARY_MODE: true, OWNER_RULES: rules, ...(language ? { REPORT_LANGUAGE: language } : {}) });
        const lines = text.split("\n");
        const lead = lines[lines.indexOf(heading) + 1]!;
        const exception = lines.find((line) => line.startsWith("- 정리 규칙의 예외: "))!;
        expect({ kind, language, lead: lead.includes(asked), rule: text.includes(rules[0]!.text) }).toEqual({ kind, language, lead: true, rule: true });
        expect(exception).toContain(`'${heading.slice(3)}' 절 머리말의 '`);
        expect(exception).toContain(`'${asked}'`);
        for (const [original, quoted] of others) {
          expect(lines.some((line) => line !== exception && line.includes(original))).toBe(true);
          expect(exception).toContain(`'${quoted}'`);
        }
      }
    }
  });

  test("approval-wording 의 id 줄은 모드가 켜진 팀장에게서만 빠지고, 그 밖은 비서 모드 조각만 다르다", () => {
    expect(off).toContain(APPROVAL_ID_LINE);
    expect(on).not.toContain(APPROVAL_ID_LINE);
    expect(on).toBe(`${withoutApprovalIdLine(off).trimEnd()}\n\n${addendum}\n`);
    // 기준본 템플릿(꺼내기·지문)은 그대로다.
    expect(builtInRole("worker")).toContain(APPROVAL_ID_LINE);
    // 팀장이 아닌 기준본 역할은 SECRETARY_MODE 를 줘도 그대로다.
    for (const kind of ["conductor", "root"] as MemberKind[]) expect(renderRole(kind, { ...VARS, SECRETARY_MODE: true })).toBe(renderRole(kind, VARS));
  });
});

describe("T13·결정 기록 줄 모양", () => {
  const rules: OwnerRuleLine[] = [
    { id: "r_rule", text: "커밋 메시지는 한국어로 쓴다", quote: "앞으로 커밋은 한국어로", kind: "rule" },
    { id: "r_dec", text: "이번 손보기는 오류만 고친다", quote: "오류만 고쳐줘", kind: "decision", requestId: "rq_x" },
    { id: "r_app", text: "배포는 평일 오후에만", quote: "배포는 평일 오후에만", kind: "rule", ownerWritten: true },
  ];

  test("모드가 켜진 팀장의 상시 규칙 절: 결정에만 '[결정]', 앱에서 쓴 기록은 '대표가 앱에서 직접 씀'. 모드를 끈 팀장은 꼬리표 없이 0.3.0 모양", () => {
    const on = renderRole("worker", { ...VARS, SECRETARY_MODE: true, OWNER_RULES: rules });
    const off = renderRole("worker", { ...VARS, OWNER_RULES: rules });
    expect(on).toContain("- 커밋 메시지는 한국어로 쓴다 (대표 원문 \"앞으로 커밋은 한국어로\" · #r_rule)");
    expect(on).toContain("- [결정] 이번 손보기는 오류만 고친다 (대표 원문 \"오류만 고쳐줘\" · #r_dec)");
    expect(on).toContain("- 배포는 평일 오후에만 (대표가 앱에서 직접 씀 · #r_app)");
    expect(off).toContain("- 이번 손보기는 오류만 고친다 (대표 원문 \"오류만 고쳐줘\" · #r_dec)");
    expect(off).not.toContain("[결정]");
    expect(on.trimEnd().split("\n## ").at(-1)!.startsWith(OWNER_RULES_HEADING.slice(3))).toBe(true);
    const en = renderRole("worker", { ...VARS, SECRETARY_MODE: true, OWNER_RULES: rules, REPORT_LANGUAGE: "en" });
    expect(en).toContain("- [Decision] 이번 손보기는 오류만 고친다");
  });

  test("ownerRulesLines 는 선택 없이 부르면 0.3.0 글자 그대로(앱에서 쓴 기록만 괄호가 다르다)", () => {
    expect(ownerRulesLines(rules)).toEqual([
      "- 커밋 메시지는 한국어로 쓴다 (대표 원문 \"앞으로 커밋은 한국어로\" · #r_rule)",
      "- 이번 손보기는 오류만 고친다 (대표 원문 \"오류만 고쳐줘\" · #r_dec)",
      "- 배포는 평일 오후에만 (대표가 앱에서 직접 씀 · #r_app)",
    ]);
    expect(ownerRulesLines(rules, { kinds: true })[1]).toBe("- [결정] 이번 손보기는 오류만 고친다 (대표 원문 \"오류만 고쳐줘\" · #r_dec)");
  });

  test("결정 기록 줄(비서·PM): 앱에서 쓴 기록은 '대표가 앱에서 직접 씀', 그 밖은 0.3.0 모양", () => {
    const lines = ownerDecisionsLines(rules);
    expect(lines[0]).toBe("- [규칙] 커밋 메시지는 한국어로 쓴다 (대표 원문 \"앞으로 커밋은 한국어로\" · #r_rule)");
    expect(lines[1]).toBe("- [결정] 이번 손보기는 오류만 고친다 (대표 원문 \"오류만 고쳐줘\" · #r_dec)");
    expect(lines[2]).toBe("- [규칙] 배포는 평일 오후에만 (대표가 앱에서 직접 씀 · #r_app)");
    expect(ownerDecisionsLines(rules, "en")[2]).toBe("- [Rule] 배포는 평일 오후에만 (written by the owner in the app · #r_app)");
    // 비서·PM 지침 맨 앞에 실린다.
    for (const key of ["secretary", "pm"] as const) expect(renderRole(key, { ...VARS, OWNER_RULES: rules })).toContain("- [규칙] 배포는 평일 오후에만 (대표가 앱에서 직접 씀 · #r_app)");
  });
});

describe("C5 josa 'PM'", () => {
  test("정확히 'PM'이면 받침 있음(PM이·PM을·PM은), 그 밖은 지금 그대로", () => {
    expect(josa("PM", "이")).toBe("PM이");
    expect(josa("PM", "을")).toBe("PM을");
    expect(josa("PM", "은")).toBe("PM은");
    expect(josa("결제 PM", "이")).toBe("결제 PM가");
    expect(josa("총괄", "이")).toBe("총괄이");
    expect(josa("비서", "은")).toBe("비서는");
  });
});
