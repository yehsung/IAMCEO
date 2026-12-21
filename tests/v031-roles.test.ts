// 0.3.1 S4(.pumasi/secretary/SPEC-0.3.1.md §3 C7 + C5·T07·T13·T20·D5 의 지침 몫). 시험 글은 지어낸 것이다.
// - 비서 지침(secretary.md): 판단표·입력(판 요약·이어받기)·답하기(턴 끝 글, post 는 구조가 필요할 때만)·되묻기와 choices·비서 전용 말하기 조각·
//   도구 부르는 예(인자 모양). 자리표시가 남지 않고, 크기는 상한 안이다(모델이 빨리 읽게).
// - PM 지침(pm.md): 덧붙임·취소(urgent)·team_add 의 request_id·공용 폴더 브랜치·D5 커밋·본문에 번호 쓰지 않기·완료 한 줄.
// - 모드가 켜진 프로젝트의 팀장: 비서 모드 조각에 D5·브랜치·되돌린 결과물·번호 줄, approval-wording 의 id 줄이 빠지고 상시 규칙의 결정에 '[결정]'.
//   모드를 끈 프로젝트의 conductor/worker/root 지침은 글자 그대로다(기준본 대조는 tests/w3-m-roles.test.ts).
// - 결정 기록 줄: 대표가 앱에서 직접 쓴 기록은 '대표가 앱에서 직접 씀'(plan-decision-record 1-2). josa 'PM' 은 받침 있음(정확히 'PM'일 때만).
import { describe, expect, test } from "bun:test";
import { SECRETARY_TOOLS, type MemberKind } from "../shared/types.ts";
import {
  APPROVAL_ID_LINE, builtInRole, josa, OWNER_RULES_HEADING, ownerDecisionsLines, ownerRulesLines, renderRole, ROLE_PARTS, secretaryModeWorkerText, withoutApprovalIdLine,
  type OwnerRuleLine,
} from "../server/roles.ts";

const VARS = { PROJECT: "결제", NAME: "비서", ROLE: "결제 연동", CONDUCTOR: "결제 총괄" };

/** 비서 지침 크기 상한(바이트, 결정 기록 절 없이 렌더한 것). 0.3.0 은 6,297. 도구 부르는 예(약 1.2KB)를 더해도 이 안에 둔다. */
const SECRETARY_MAX_BYTES = 9_216;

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
      "무엇·어디가 빠졌거나 둘 이상으로 읽히면 넘기지 말고 되묻는다.",
      "그 요청에 `request`(amend). 새 요청을 만들지 않는다.",
      "배포·라이브 반영·푸시·삭제·결제·외부 발송·공개·대량 변경 → 결정 기록과 대조해 부딪히거나 대상이 모호하면 한 줄 확인과 `choices` [\"넘기기\", \"고칠게요\"]. 같은 글에서 이미 분명히 시켰으면 묻지 않는다.",
      "거절·취소한 일은 방법이나 때를 바꿔 다시 시작하지 않는다.",
      // 입력: 판 요약·이어받기 덩어리
      "`[판 요약 · 서버가 붙임, 대표 말 아님]`",
      "`[이어받기 · 서버가 붙임]`: 새 세션에 붙는 지난 대화·열린 일. 이것으로 이어 가고, 이어받았다고 말하지 않는다.",
      // 한 봉투 한 답, 대표 말 먼저, 소식은 끝에 한 줄
      "한 입력에 한 답. 대표 글이 여럿이면 한 말로 읽는다. 소식과 함께 오면 대표 말에 먼저 답하고 소식은 그 답 끝에 한 줄로.",
      // 대화 답 = 턴 끝 글, post 는 구조가 필요할 때만
      "대표에게 할 말은 턴 끝 글로 쓴다(서버가 대표에게 남긴다).",
      "`post`나 `request`의 `reply`로 말했으면 턴 끝 글 없이 끝낸다.",
      // 되묻기·choices
      "`choices`에 단추 2~3개(20자 안, 누르면 그 글이 대표 말로 온다.",
      "'알아서 살펴보게 할게요' 같은 맡기기 하나",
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
      // 취소는 '멈추라고 전했어요'
      "대표에게는 \"멈추라고 전했어요\"",
      // 해요체·예시 틀·쓰지 않을 것(조각)
      "말투: 해요체",
      "\"네, PM에게 맡겼어요. 끝나면 바로 알려 드릴게요.\"",
      "\"대표님께 … 남겼습니다\" 같은 혼잣말",
    ]) expect({ line, has: text.includes(line) }).toEqual({ line, has: true });
    // 0.3.0 의 '턴 끝 글은 대표에게 가지 않는다'·'건마다 처리'는 없다.
    expect(text).not.toContain("턴 끝의 글은 대표에게 가지 않는다");
    expect(text).not.toContain("건마다 처리한다");
  });

  test("도구 부르는 예: 여섯 도구를 모두 싣고, 줄마다 `<도구> <JSON>` 꼴로 읽힌다(Gemini 가 정의 파일을 읽지 않게)", () => {
    const examples = toolExamples(text);
    expect(examples.length).toBeGreaterThanOrEqual(SECRETARY_TOOLS.length);
    expect(new Set(examples.map((e) => e.tool))).toEqual(new Set(SECRETARY_TOOLS));
    const actions = examples.filter((e) => e.tool === "request").map((e) => e.args.action);
    expect(actions).toEqual(["create", "amend", "cancel"]);
    const create = examples.find((e) => e.tool === "request" && e.args.action === "create")!;
    expect(typeof create.args.reply).toBe("string");
    expect(examples.some((e) => e.tool === "post" && Array.isArray(e.args.choices))).toBe(true);
    expect(examples.some((e) => e.tool === "rule" && e.args.kind === "decision" && typeof e.args.request_id === "string")).toBe(true);
    // 예의 빠른 답 단추는 20자 안, 2~3개.
    for (const e of examples.filter((x) => Array.isArray(x.args.choices))) {
      const choices = e.args.choices as string[];
      expect(choices.length).toBeGreaterThanOrEqual(2);
      expect(choices.length).toBeLessThanOrEqual(3);
      for (const c of choices) expect(Array.from(c).length).toBeLessThanOrEqual(20);
      // 검토 compat-2: 질문 글에 고를 것의 이름이 들어 있다(옛 앱 0.2.13 은 단추를 그리지 못한다).
      expect(choices.some((c) => String(e.args.title).includes(c))).toBe(true);
    }
    expect(text).toContain("질문에 고를 것의 이름을 넣는다(옛 앱은 단추가 안 보인다).");
    // 검토 engine-7: 대표 글과 함께 온 소식은 턴 끝 답 끝에(서버가 카드를 잇는다). 결재 카드 post 는 소식만 왔을 때.
    expect(text).toContain("대표 글과 함께 왔으면 턴 끝 답 끝에 한 줄로(결재·요청 끝 한 건은 서버가 그 답에 카드를 잇는다).");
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
      "`team_assign`(`urgent`, `user_quote`에 취소한 대표 원문, `request_id` 없이)으로 그만두게 한다. 취소는 하던 일을 끊으라는 말이라 `urgent`를 쓴다.",
      "취소된 일은 방법이나 때를 바꿔 다시 시작하지 않는다.",
      "여럿이면 지시마다 `team_assign`·`team_add`의 `request_id`에 그 요청 id(`rq_…`)를 넣는다.",
      "프로젝트 폴더를 함께 쓰는 직원(작업본 없음)에게 새 브랜치를 만들거나 체크아웃을 바꾸라고 시키지 않는다.",
      "맡긴 일 안의 커밋을 직원이 대표 결재 없이 알아서 한다. 커밋할지 묻는 결재를 올리게 하지 않는다. 배포·푸시·삭제·결제·외부 공개는 지금처럼 대표 결재를 받는다.",
      "`완료`의 `title`은 결과를 숫자·파일·커밋으로 한 줄에 적는다",
      "본문에는 결재·요청·대표 글 번호(d_…·rq_…·msg_…)와 브랜치 이름을 쓰지 않는다.",
    ]) expect({ line, has: pm.includes(line) }).toEqual({ line, has: true });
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
    ]) {
      expect({ line, on: on.includes(line) }).toEqual({ line, on: true });
      expect({ line, off: off.includes(line) }).toEqual({ line, off: false });
      expect({ line, notice: secretaryModeWorkerText(VARS.CONDUCTOR).includes(line) }).toEqual({ line, notice: true });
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
