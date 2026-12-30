// 0.3.0 비서 모드 3단계 S9(결정 기록)·S10(역할 지침)(.pumasi/secretary/SPEC-0.3.0.md 5장 '결정 기록'·'역할').
// - 지침: secretary.md·pm.md 가 자리표시 없이 렌더되고, 지침이 말하는 도구 이름·인자·값이 실제 스키마와 글자까지 같다.
//   비서·PM 은 '## 대표 결정 기록' 절을 지침 맨 앞에 받고, 다른 역할은 지금처럼 끝의 상시 규칙 절이다(새 칸을 보지 않는다).
//   모드가 켜진 프로젝트의 팀장에게만 비서 모드 안내가 붙는다. 띄울 때 PM 은 pm 지침, 비서는 비서 지침이다.
// - 결정 기록: 비서의 rule 이 kind·reason·source_message_id 로 남기고, supersedes 로 앞 기록을 대신한다(30개가 차도 대신하기는 된다).
//   근거는 이 프로젝트의 대표 글이어야 한다. 바뀐 기록은 PM·비서에게 결정 기록 모양, 팀장에게 예전 상시 규칙 모양으로 다음 봉투에 간다.
//   모드를 켜지 않은 프로젝트의 rule·행·목록·앱 응답·내보내기는 예전과 같다.
// 기준본 역할(conductor/worker/root)의 문장 대조는 tests/w3-m-roles.test.ts 가 맡는다. 시험 글은 지어낸 것이다.
import { describe, expect, test } from "bun:test";
import { CONDUCTOR_TOOLS, PM_TOOLS, SECRETARY_TOOLS, WORKER_TOOLS, type Member, type MemberKind } from "../shared/types.ts";
import { listAgentTools } from "../server/agent-tools.ts";
import type { AgentToolDef } from "../server/orchestrator-api.ts";
import { MAX_PROJECT_RULES, projectRules, takeRuleNotice } from "../server/project-rules.ts";
import { APPROVAL_ID_LINE, builtInRole, ENGLISH_REPORT_RULE, OWNER_DECISIONS_HEADING, OWNER_RULES_HEADING, ownerDecisionsSection, PM_WORDING, renderRole, ROLE_PARTS, withoutApprovalIdLine, type RoleKey } from "../server/roles.ts";
import { httpApi, ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

const VARS = { PROJECT: "결제", NAME: "결제 연동", ROLE: "결제 연동", CONDUCTOR: "총괄" };

/** 지침 글에서 백틱으로 감싼 도구 이름·인자·값(`name` 또는 `name: "value"`). 영어 소문자·밑줄과 한글 낱말만 본다. */
function tokens(text: string): { name: string; value?: string }[] {
  return [...text.matchAll(/`([a-z_]+|[가-힣]+)(?::\s*"([^"`]*)")?`/g)].map(m => ({ name: m[1]!, ...(m[2] !== undefined ? { value: m[2] } : {}) }));
}

/** 도구 목록의 이름과, 스키마 어디에든 있는 인자 이름 → 그 인자가 받는 고르기 값(enum·const). */
function schemaFacts(tools: AgentToolDef[]) {
  const params = new Map<string, Set<string>>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const obj = node as Record<string, unknown>;
    if (obj.properties && typeof obj.properties === "object") {
      for (const [key, value] of Object.entries(obj.properties as Record<string, unknown>)) {
        const values = params.get(key) ?? new Set<string>();
        const collect = (v: unknown): void => {
          if (!v || typeof v !== "object") return;
          const o = v as Record<string, unknown>;
          for (const e of (Array.isArray(o.enum) ? o.enum : [])) values.add(String(e));
          if (o.const !== undefined) values.add(String(o.const));
          if (o.items) collect(o.items);
          for (const alt of [...(Array.isArray(o.anyOf) ? o.anyOf : []), ...(Array.isArray(o.oneOf) ? o.oneOf : [])]) collect(alt);
        };
        collect(value);
        params.set(key, values);
      }
    }
    for (const value of Object.values(obj)) visit(value);
  };
  for (const tool of tools) visit(tool.inputSchema);
  return { names: new Set(tools.map(t => t.name)), params, values: new Set([...params.values()].flatMap(v => [...v])) };
}

/** 모든 역할의 도구 이름(지침이 남의 도구를 시키지 않는지 볼 때 쓴다). */
const ALL_TOOL_NAMES = new Set<string>([...WORKER_TOOLS, ...CONDUCTOR_TOOLS, "project_create", "project_list", "wait", ...SECRETARY_TOOLS, ...PM_TOOLS]);

/** 지침의 백틱 낱말이 그 역할의 도구·인자·값과 맞는지. 틀린 것을 돌려준다. allow: 도구로 쓰라는 말이 아닌 낱말(다른 도구를 쓰지 말라는 줄 등). */
function mismatches(text: string, tools: AgentToolDef[], allow: string[] = []): string[] {
  const facts = schemaFacts(tools);
  const out: string[] = [];
  for (const { name, value } of tokens(text)) {
    if (allow.includes(name)) continue;
    if (ALL_TOOL_NAMES.has(name) && !facts.names.has(name) && !facts.params.has(name) && !facts.values.has(name)) { out.push(`없는 도구: ${name}`); continue; }
    if (value !== undefined) {
      if (!facts.params.has(name)) out.push(`없는 인자: ${name}`);
      else if (facts.params.get(name)!.size && !facts.params.get(name)!.has(value)) out.push(`없는 값: ${name}: "${value}"`);
      continue;
    }
    // 밑줄이 든 낱말은 인자 이름 꼴이다(셸 명령 `open`·`grep` 같은 낱말은 보지 않는다). 한글 낱말은 고르기 값일 때만 맞춰 보지 않는다(설명 낱말).
    if (name.includes("_") && !facts.names.has(name) && !facts.params.has(name) && !facts.values.has(name)) out.push(`모르는 낱말: ${name}`);
  }
  return out;
}

const secretaryTools = () => listAgentTools({ kind: "secretary", origin: "runner", projectId: "p_x" } as Member);
const pmTools = () => listAgentTools({ kind: "conductor", origin: "runner", projectId: "p_x" } as Member, { store: { secretaryModeOn: () => true } });
const workerTools = () => listAgentTools({ kind: "worker", origin: "runner", projectId: "p_x" } as Member);

describe("S10 역할 지침", () => {
  test("secretary·pm 템플릿: 자리표시가 남지 않고 조각이 조립되며, 마지막 절은 도구 응답 유실이다", () => {
    for (const key of ["secretary", "pm"] as const) {
      const text = renderRole(key, VARS);
      expect({ key, left: text.match(/\{\{[^}]*\}\}/g) }).toEqual({ key, left: null });
      expect(text.trimEnd().split("\n## ").at(-1)!.startsWith("도구 응답 유실")).toBe(true);
      expect(text).toContain(ROLE_PARTS["tool-retry"]!.trim());
    }
    // 0.3.1(C7): 비서는 팀장 보고용 report-wording 대신 비서 전용 말하기(secretary-wording)를 받는다. PM 은 그대로 report-wording.
    expect(renderRole("pm", VARS)).toContain(ROLE_PARTS["report-wording"]!.trim());
    expect(renderRole("secretary", VARS)).toContain(ROLE_PARTS["secretary-wording"]!.trim());
    expect(renderRole("secretary", VARS)).not.toContain(ROLE_PARTS["report-wording"]!.trim());
    const secretary = renderRole("secretary", VARS);
    expect(secretary.startsWith("너는 '결제' 프로젝트의 비서다(화면 이름: 결제 연동). 대표와 실시간으로 말하는 것은 너 하나다.")).toBe(true);
    // 0.3.1(C5·C3·C2): 대표에게는 PM 을 'PM'으로 부른다(세션 이름은 따로), 대화 답은 턴 끝 글, 진행 질문은 판 요약, 대표 말 먼저.
    expect(secretary).toContain("일은 PM에게 넘긴다(세션 이름 총괄, 대표에게는 'PM'이라고 부른다)");
    for (const line of [
      "대표에게 할 말은 턴 끝 글로 쓴다(서버가 대표에게 남긴다).",
      "진행·상황 질문 → 판 요약으로 바로 답한다. 요약에 없는 자세한 것만 `board`·`requests`로 본다.",
      "소식과 함께 오면 대표 말에 먼저 답하고 소식은 그 답 끝에 한 줄로.",
      "배포·결제·외부 공개·삭제처럼 되돌리기 어려운 결재는 대표가 앱에서 직접 누르도록 권한다.",
      // 0.5.1: 서버도 같은 것을 막는다(tests/risky-consent.test.ts).
      '그 일을 말하지 않은 "응"이면 답하지 말고 무엇을 승인하는지 묻는다.',
      "앞 기록이 바뀌면 새로 남기며 `supersedes`에 앞 기록 id(`r_…`)를 넣는다.",
    ]) expect(secretary).toContain(line);
    // 0.5.0: 앱의 항목 카드는 제목으로 나뉜 긴 글만 가른다. 대표가 길게 달라고 한 글에서만 제목을 쓰게 한다.
    expect(secretary).toMatch(/길게[^\n]*`## 이름`/);
    expect(secretary).toContain("그 밖에는 제목을 쓰지 않는다");
    const pm = renderRole("pm", VARS);
    expect(pm.startsWith("너는 '결제' 프로젝트의 PM 결제 연동이다. 대표는 비서와 대화하고, 비서가 대표의 일을 `[비서 요청]`으로 너에게 넘긴다.")).toBe(true);
    // 0.3.5: 총괄 말로 적힌 조각의 세 문장(없는 rule 도구, '대표에게 알린다')은 PM 말로 바꿔 싣는다. 나머지는 그대로다.
    const pmWords = (text: string) => PM_WORDING.reduce((out, [from, to]) => out.replace(from, () => to), text);
    for (const part of ["staffing", "urgent", "handoff-lead", "deliverables", "artifact-contract", "file-versions", "todo-edit", "ask-card", "model-choice", "mac-shared", "token-thrift"]) {
      expect({ part, has: pm.includes(pmWords(ROLE_PARTS[part]!).trim()) }).toEqual({ part, has: true });
    }
    for (const [from, to] of PM_WORDING) { expect(pm).not.toContain(from); expect(pm).toContain(to); }
    // 0.3.1(C5): approval-wording 은 '카드 id를 함께 적는다' 한 줄만 빼고 싣는다(결재는 decision_id 칸으로 잇는다).
    expect(pm).toContain(withoutApprovalIdLine(ROLE_PARTS["approval-wording"]!).trim());
    expect(pm).not.toContain(APPROVAL_ID_LINE);
    // PM 은 대표에게 직접 말하지 않는다: 총괄의 대표 대화 조각(ack-turn·owner-away·owner-rules)은 없다.
    for (const part of ["ack-turn", "owner-away", "owner-rules"]) expect({ part, has: pm.includes(ROLE_PARTS[part]!.trim()) }).toEqual({ part, has: false });
    for (const line of [
      "`[비서 요청]`의 일을 끝내면 반드시 `owner_notify`(`완료`, `request_id`)로 결과를 남긴다.",
      "`[대표 직접] \"...\"`: 대표가 비서를 거치지 않고 너에게 직접 한 말(비상구). 그대로 따르고 결과도 `owner_notify`로 남긴다.",
      "너는 기록을 바꾸지 않는다.",
    ]) expect(pm).toContain(line);
    // 기준본 역할에는 비서 모드 조각·결정 기록 절이 없다.
    for (const kind of ["conductor", "worker", "root"] as MemberKind[]) {
      const text = builtInRole(kind);
      expect(text).not.toContain(ROLE_PARTS["secretary-mode-worker"]!.trim());
      expect(text).not.toContain(OWNER_DECISIONS_HEADING);
      expect(text).not.toContain("owner_notify");
    }
  });

  test("지침이 말하는 도구 이름·인자·값이 실제 스키마와 글자까지 같다(비서·PM·비서 모드 팀장)", () => {
    expect(mismatches(builtInRole("secretary"), secretaryTools(), ["operation_id"])).toEqual([]);
    // 0.3.5: PM 에게 없는 rule 도구는 지침에도 나오지 않는다.
    expect(mismatches(builtInRole("pm"), pmTools(), ["operation_id"])).toEqual([]);
    // wait 는 0.5.1 post 의 칸이고 저장소가 있어야 보인다. 실제 칸은 tests/waits.test.ts 가 부른다.
    expect(mismatches(ROLE_PARTS["secretary-mode-worker"]!, workerTools(), ["wait"])).toEqual([]);
    // 비서 지침은 비서에게 없는 도구를 시키지 않는다(점검 방법 자체의 확인).
    expect(mismatches("`team_assign` 로 맡긴다", secretaryTools())).toEqual(["없는 도구: team_assign"]);
    expect(mismatches("`action: \"delete\"`", secretaryTools())).toEqual(["없는 값: action: \"delete\""]);
    expect(mismatches("`source_ids`", secretaryTools())).toEqual(["모르는 낱말: source_ids"]);
  });

  test("결정 기록은 비서·PM 지침 맨 앞 절(날짜·종류·까닭·대신함), 다른 역할은 지금처럼 끝의 상시 규칙 절이고 새 칸을 보지 않는다", () => {
    const rules = [
      { id: "r_a", text: "결제 화면 문구는 존댓말로 쓴다", quote: "결제 문구는 \"존댓말\"로", kind: "rule" as const, reason: "고객 문의가\n많았다", sourceAt: "2026-12-18T03:00:00.000Z", createdAt: "2026-12-18T03:01:00.000Z" },
      { id: "r_b", text: "환불은 카드 결제만 먼저 한다", quote: "환불은 카드만 먼저", kind: "decision" as const, supersedes: "r_old", createdAt: "2026-12-19T05:00:00.000Z" },
      { id: "r_c", text: "{{PROJECT}} 폴더 밖에 파일을 두지 않는다", quote: "폴더 밖에 두지 마" },
    ];
    const plain = rules.map(({ id, text, quote }) => ({ id, text, quote }));
    const local = (at: string) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    for (const key of ["secretary", "pm"] as RoleKey[]) {
      const text = renderRole(key, { ...VARS, OWNER_RULES: rules });
      expect(text.startsWith(`${OWNER_DECISIONS_HEADING}\n`)).toBe(true);
      expect(text).not.toContain(OWNER_RULES_HEADING);
      expect(text).toContain(`- ${local(rules[0]!.sourceAt!)} [규칙] 결제 화면 문구는 존댓말로 쓴다 · 까닭: 고객 문의가 많았다 (대표 원문 "결제 문구는 \\"존댓말\\"로" · #r_a)`);
      expect(text).toContain(`- ${local(rules[1]!.createdAt!)} [결정] 환불은 카드 결제만 먼저 한다 · #r_old 를 대신함 (대표 원문 "환불은 카드만 먼저" · #r_b)`);
      // 자리표시를 다시 치환하지 않는다. 날짜를 모르면 날짜 없이.
      expect(text).toContain("- [규칙] {{PROJECT}} 폴더 밖에 파일을 두지 않는다 (대표 원문 \"폴더 밖에 두지 마\" · #r_c)");
      expect(text.indexOf(OWNER_DECISIONS_HEADING)).toBeLessThan(text.indexOf("너는 '결제'"));
      // 기록이 없으면 절도 없다(지침은 그대로).
      expect(renderRole(key, { ...VARS, OWNER_RULES: [] })).toBe(renderRole(key, VARS));
      expect(renderRole(key, VARS).startsWith("너는 '결제'")).toBe(true);
    }
    // 보고 언어가 영어면 설명 줄·꼬리표만 영어다.
    const english = renderRole("secretary", { ...VARS, REPORT_LANGUAGE: "en", OWNER_RULES: rules });
    expect(english.startsWith(`${OWNER_DECISIONS_HEADING}\nThe owner's decisions and standing rules`)).toBe(true);
    expect(english).toContain("[Decision] 환불은 카드 결제만 먼저 한다 · replaces #r_old (owner's words \"환불은 카드만 먼저\" · #r_b)");
    expect(english.trimEnd().endsWith(ENGLISH_REPORT_RULE)).toBe(true);
    expect(ownerDecisionsSection([])).toBe("");
    // 다른 역할: 끝의 상시 규칙 절은 새 칸(종류·까닭·대신함·날짜)을 보지 않는다.
    for (const kind of ["conductor", "worker", "root"] as MemberKind[]) {
      expect(renderRole(kind, { ...VARS, OWNER_RULES: rules })).toBe(renderRole(kind, { ...VARS, OWNER_RULES: plain }));
      expect(renderRole(kind, { ...VARS, OWNER_RULES: rules })).not.toContain(OWNER_DECISIONS_HEADING);
    }
  });

  test("비서 모드 안내는 모드가 켜진 프로젝트의 팀장에게만 붙는다(기본 규칙 끝, 보고 언어·상시 규칙 앞)", () => {
    const rules = [{ id: "r_a", text: "중간 파일은 작업 폴더 안에 둔다", quote: "중간 파일은 작업 폴더 안에" }];
    const on = renderRole("worker", { ...VARS, SECRETARY_MODE: true, REPORT_LANGUAGE: "en", OWNER_RULES: rules });
    const off = renderRole("worker", { ...VARS, REPORT_LANGUAGE: "en", OWNER_RULES: rules });
    expect(off).not.toContain("## 비서 모드");
    const addendum = ROLE_PARTS["secretary-mode-worker"]!.trim().replace("{{CONDUCTOR}}", "총괄");
    expect(on).toContain(addendum);
    // 0.3.1(C5): 모드가 켜진 팀장은 approval-wording 의 id 줄도 빠진다. 그 밖은 안내 조각만 다르다.
    expect(on.replace(`${addendum}\n\n`, "")).toBe(withoutApprovalIdLine(off));
    expect(off).toContain(APPROVAL_ID_LINE);
    expect(on.indexOf("## 비서 모드")).toBeLessThan(on.indexOf("## Report language"));
    expect(on.indexOf("## Report language")).toBeLessThan(on.indexOf(OWNER_RULES_HEADING));
    expect(addendum).toContain("`[대표 답(비서 전달) '<카드 제목>'] 대표 원문 \"...\" #msg_… → \"<버튼 글>\"`");
    expect(addendum).toContain("대표 원문이 그 일을 하라는 뜻일 때만 승인으로 친다.");
    // 팀장이 아닌 역할에는 붙지 않는다.
    for (const kind of ["conductor", "root", "secretary", "pm"] as RoleKey[]) expect(renderRole(kind, { ...VARS, SECRETARY_MODE: true })).toBe(renderRole(kind, VARS));
  });

  test("띄울 때: 모드가 켜지면 PM 은 pm 지침(결정 기록 맨 앞)으로 다시 열리고, 비서는 비서 지침, 팀장은 비서 모드 안내가 붙는다. 끄면 총괄 지침으로 돌아간다", async () => {
    const t = await started();
    t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "앞으로 결제 문구는 존댓말로 통일해 주세요", delivery: "delivered" });
    expect((await t.call(t.pm, "rule", { action: "add", text: "결제 문구는 존댓말로 쓴다", user_quote: "앞으로 결제 문구는 존댓말로 통일해 주세요" })).isError).toBeUndefined();
    const rulesOf = (id: string) => t.runner.starts.filter(s => s.memberId === id).at(-1)?.rules ?? "";
    expect(rulesOf(t.pm.id).startsWith("너는 '시범 웹' 프로젝트의 총괄")).toBe(true);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    const secretary = t.store.getSecretary(t.project.id)!;
    await until(() => t.store.getAppliedConfig(t.pm.id)?.roleMode === "pm" && !t.runner.isBusy(t.pm.id), "PM 다시 열기");
    const pmRules = rulesOf(t.pm.id);
    expect(pmRules.startsWith(`${OWNER_DECISIONS_HEADING}\n`)).toBe(true);
    expect(pmRules).toContain("[규칙] 결제 문구는 존댓말로 쓴다 (대표 원문 \"앞으로 결제 문구는 존댓말로 통일해 주세요\"");
    expect(pmRules).toContain("\n\n너는 '시범 웹' 프로젝트의 PM ");
    expect(pmRules).not.toContain(OWNER_RULES_HEADING);
    const secretaryRules = rulesOf(secretary.id);
    expect(secretaryRules.startsWith(`${OWNER_DECISIONS_HEADING}\n`)).toBe(true);
    expect(secretaryRules).toContain(`\n\n너는 '시범 웹' 프로젝트의 비서다(화면 이름: ${secretary.name}).`);
    expect(secretaryRules).toContain(`일은 PM에게 넘긴다(세션 이름 ${t.pm.name}, 대표에게는 'PM'이라고 부른다)`);
    const s = { ...t, secretary, pm: t.store.requireMember(t.pm.id) } as Parameters<typeof withWorker>[0];
    const worker = await withWorker(s);
    const workerRules = rulesOf(worker.id);
    expect(workerRules).toContain("## 비서 모드");
    expect(workerRules.trimEnd().split("\n## ").at(-1)!.startsWith(OWNER_RULES_HEADING.slice(3))).toBe(true);

    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    await until(() => {
      if (t.runner.isBusy(t.pm.id)) t.runner.end(t.pm.id);
      return (t.store.getAppliedConfig(t.pm.id)?.roleMode ?? null) === null && rulesOf(t.pm.id).startsWith("너는 '시범 웹' 프로젝트의 총괄");
    }, "총괄 지침으로 다시 열기");
    expect(rulesOf(t.pm.id)).toContain(OWNER_RULES_HEADING);
    expect(rulesOf(t.pm.id)).not.toContain(OWNER_DECISIONS_HEADING);
  });
});

describe("S9 결정 기록", () => {
  test("비서 rule: kind·reason·source_message_id 로 남기고, list 에 종류·까닭, 앱 목록에도 싣는다", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "앞으로 결제 화면 문구는 존댓말로 통일해 주세요. 고객 문의가 많았어요");
    const added = await t.call(t.secretary, "rule", { action: "add", kind: "rule", text: "결제 화면 문구는 존댓말로 쓴다", reason: "고객 문의가 많았다", source_message_id: `#${said.id}` });
    t.runner.end(t.secretary.id);
    expect(added.isError).toBeUndefined();
    const [rule] = projectRules(t.store).list(t.project.id);
    expect(added.text).toBe(`대표 결정 기록 #${rule!.id}(규칙) 를 남겼습니다. 깨어 있는 1명에게는 다음 입력과 함께 알리고, 잠든 0명은 다음에 열 때 지침에 들어 있습니다. 직원마다 따로 전하지 마세요. 대표에게 기록했다고 한 줄 알리세요`);
    expect(rule).toMatchObject({ kind: "rule", reason: "고객 문의가 많았다", quote: said.body, sourceId: said.id, sourceAt: said.at, addedBy: "시범 웹 비서", addedById: t.secretary.id, supersedes: null, supersededBy: null });
    // decision 종류, user_quote 근거(그 글의 일부).
    const second = await ownerSays(t, "환불은 이번에는 카드 결제만 먼저 해요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "환불은 카드 결제만 먼저 한다", user_quote: "환불은 이번에는 카드 결제만 먼저 해요" });
    const listed = JSON.parse((await t.call(t.secretary, "rule", { action: "list" })).text);
    expect(listed).toEqual([
      { id: rule!.id, kind: "rule", text: "결제 화면 문구는 존댓말로 쓴다", reason: "고객 문의가 많았다", quote: said.body, sourceId: said.id, saidAt: said.at, addedBy: "시범 웹 비서", createdAt: rule!.createdAt },
      expect.objectContaining({ kind: "decision", text: "환불은 카드 결제만 먼저 한다", quote: "환불은 이번에는 카드 결제만 먼저 해요", sourceId: second.id }),
    ]);
    const api = await httpApi(t);
    const app = await (await api("GET", `/api/projects/${t.project.id}/rules`)).json() as { rules: Record<string, unknown>[] };
    expect(app.rules[0]).toMatchObject({ id: rule!.id, kind: "rule", reason: "고객 문의가 많았다" });
    expect(app.rules[1]).toMatchObject({ kind: "decision" });
    expect(app.rules[1]!.reason).toBeUndefined();
    // 인자 검사: 근거 없음, add 밖의 kind.
    expect(await t.call(t.secretary, "rule", { action: "add", text: "근거 없는 기록" })).toMatchObject({ isError: true, text: expect.stringContaining("source_message_id(대표 글 번호)나 user_quote") });
    expect(await t.call(t.secretary, "rule", { action: "remove", id: rule!.id, kind: "rule", source_message_id: said.id })).toMatchObject({ isError: true, text: expect.stringContaining("add 에만") });
  });

  test("supersedes: 앞 기록은 대신됨으로 빠지고(superseded_by), 살아 있는 기록이 30개여도 대신하기는 된다", async () => {
    const t = await secretaryOn();
    const first = await ownerSays(t, "결제 문구는 반말로 가볍게 해 주세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "결제 문구는 반말로 쓴다", source_message_id: first.id });
    const [old] = projectRules(t.store).list(t.project.id);
    t.runner.end(t.secretary.id);
    const changed = await ownerSays(t, "아니 결제 문구는 존댓말로 바꿔 주세요");
    const replaced = await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "결제 문구는 존댓말로 쓴다", supersedes: `#${old!.id}`, source_message_id: changed.id });
    const [now] = projectRules(t.store).list(t.project.id);
    t.runner.end(t.secretary.id);
    expect(replaced.text).toStartWith(`대표 결정 기록 #${now!.id}(결정) 를 남겼습니다. 앞 기록 #${old!.id} 는 대신됨으로 뺐습니다.`);
    expect(projectRules(t.store).list(t.project.id)).toEqual([expect.objectContaining({ id: now!.id, supersedes: old!.id })]);
    expect(t.store.db.query("SELECT removed_at IS NOT NULL AS removed, removed_by, remove_quote, superseded_by FROM project_rules WHERE id = ?").get(old!.id))
      .toEqual({ removed: 1, removed_by: "시범 웹 비서", remove_quote: "아니 결제 문구는 존댓말로 바꿔 주세요", superseded_by: now!.id });
    expect(await t.call(t.secretary, "rule", { action: "add", text: "없는 것을 대신", supersedes: "r_none", source_message_id: changed.id })).toMatchObject({ isError: true, text: expect.stringContaining("대신할 기록을 찾을 수 없습니다: r_none") });
    // 30개가 차면 새로 남기지 못하고, 대신하기는 된다.
    const book = projectRules(t.store);
    for (let i = projectRules(t.store).list(t.project.id).length; i < MAX_PROJECT_RULES; i++) {
      book.add({ projectId: t.project.id, text: `채우는 규칙 ${i}`, quote: "채우는 말", source: { id: changed.id, text: changed.body }, addedBy: "비서" });
    }
    const full = await ownerSays(t, "회의록은 매주 금요일에 정리해 주세요");
    expect(await t.call(t.secretary, "rule", { action: "add", text: "회의록은 금요일에 정리한다", source_message_id: full.id })).toMatchObject({ isError: true, text: expect.stringContaining(`${MAX_PROJECT_RULES}개까지`) });
    expect((await t.call(t.secretary, "rule", { action: "add", text: "회의록은 금요일에 정리한다", supersedes: now!.id, source_message_id: full.id })).isError).toBeUndefined();
    expect(projectRules(t.store).list(t.project.id)).toHaveLength(MAX_PROJECT_RULES);
    // 내보내기: 결정 기록 칸은 값이 있는 행에만 실린다.
    const rows = projectRules(t.store).exportRows(t.project.id);
    expect(rows.find(r => r.id === old!.id)).toMatchObject({ entry_kind: "decision", superseded_by: now!.id, added_by_id: t.secretary.id });
    expect(Object.keys(rows.find(r => r.text === "채우는 규칙 2")!).sort()).toEqual(["added_by", "created_at", "id", "quote", "remove_quote", "removed_at", "removed_by", "source_at", "source_id", "text"]);
  });

  test("근거 검사: 이 프로젝트의 대표 글이 아니거나, 인용이 그 글에 없거나, 버튼 글처럼 짧은 글이면 남기지 않는다", async () => {
    const t = await secretaryOn();
    const said = await ownerSays(t, "앞으로 보고는 아침에 몰아서 주세요");
    const own = t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: "비서", kind: "알림", title: "비서 글", body: "앞으로 보고는 아침에 몰아서 드립니다" });
    const short = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "네", delivery: "delivered" });
    const other = await started();
    const elsewhere = other.store.createMessage({ projectId: other.project.id, mine: true, who: "나", kind: "나", body: "앞으로 보고는 아침에 몰아서 주세요", delivery: "delivered" });
    const add = (extra: Record<string, unknown>) => t.call(t.secretary, "rule", { action: "add", text: "보고는 아침에 몰아서 한다", ...extra });
    expect(await add({ source_message_id: own.id })).toMatchObject({ isError: true, text: expect.stringContaining("기록의 근거는 이 프로젝트에서 대표가 쓴 글이어야 합니다") });
    expect(await add({ source_message_id: "msg_none" })).toMatchObject({ isError: true, text: expect.stringContaining("대표가 쓴 글이어야") });
    expect(await add({ source_message_id: elsewhere.id })).toMatchObject({ isError: true, text: expect.stringContaining("대표가 쓴 글이어야") });
    expect(await add({ source_message_id: said.id, user_quote: "보고는 저녁에" })).toMatchObject({ isError: true, text: expect.stringContaining("인용을 그 대표 글에서 찾지 못해") });
    expect(await add({ source_message_id: short.id })).toMatchObject({ isError: true, text: expect.stringContaining("버튼 글이나 아주 짧은 글") });
    expect(await add({ user_quote: "비서가 지어낸 말" })).toMatchObject({ isError: true, text: expect.stringContaining("인용을 대표 글에서 찾지 못해") });
    expect(projectRules(t.store).list(t.project.id)).toEqual([]);
    // 근거 글의 일부를 user_quote 로 함께 주면 그것이 인용이다.
    expect((await add({ source_message_id: said.id, user_quote: "보고는 아침에 몰아서" })).isError).toBeUndefined();
    expect(projectRules(t.store).list(t.project.id)[0]).toMatchObject({ quote: "보고는 아침에 몰아서", sourceId: said.id });
  });

  test("알림: 바뀐 기록은 PM 에게 결정 기록 모양, 팀장에게 예전 상시 규칙 모양으로 다음 봉투에 간다(대신함 포함)", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const first = await ownerSays(t, "결제 문구는 반말로 가볍게 해 주세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "결제 문구는 반말로 쓴다", reason: "젊은 고객이 많다", source_message_id: first.id });
    const [old] = projectRules(t.store).list(t.project.id);
    const pmNotice = takeRuleNotice(t.store, t.store.requireMember(t.pm.id))!.text;
    expect(pmNotice).toContain(`[시스템] 대표 결정 기록이 바뀌었습니다:\n- 더함 #${old!.id}: "결제 문구는 반말로 쓴다" (대표 원문 "결제 문구는 반말로 가볍게 해 주세요", 시범 웹 비서가 남김)`);
    expect(pmNotice).toContain("지금 이 프로젝트의 대표 결정 기록 전체다. 지침 맨 앞의 '대표 결정 기록'과 다르면 이 목록이 지금 것이다.");
    expect(pmNotice).toContain(`[결정] 결제 문구는 반말로 쓴다 · 까닭: 젊은 고객이 많다 (대표 원문 "결제 문구는 반말로 가볍게 해 주세요" · #${old!.id})`);
    const workerNotice = takeRuleNotice(t.store, t.store.requireMember(worker.id))!.text;
    // 0.3.1(T13): 팀장 쪽 문구도 기록 종류에 맞춘다(한 번짜리 결정은 '대표 결정', 지금 목록은 '상시 규칙·결정').
    expect(workerNotice).toContain(`[시스템] 대표 결정이 바뀌었습니다:\n- 더함 #${old!.id}`);
    expect(workerNotice).toContain(`- 결제 문구는 반말로 쓴다 (대표 원문 "결제 문구는 반말로 가볍게 해 주세요" · #${old!.id})`);
    expect(workerNotice).not.toContain("[결정]");
    // 비서 자신에게는 적지 않는다(남긴 세션).
    expect(takeRuleNotice(t.store, t.store.requireMember(t.secretary.id))).toBeNull();
    t.runner.end(t.secretary.id);
    const changed = await ownerSays(t, "아니 결제 문구는 존댓말로 바꿔 주세요");
    await t.call(t.secretary, "rule", { action: "add", kind: "decision", text: "결제 문구는 존댓말로 쓴다", supersedes: old!.id, source_message_id: changed.id });
    const [now] = projectRules(t.store).list(t.project.id);
    const again = takeRuleNotice(t.store, t.store.requireMember(t.pm.id))!.text;
    expect(again).toContain(`- 더함 #${now!.id}: "결제 문구는 존댓말로 쓴다" (대표 원문 "아니 결제 문구는 존댓말로 바꿔 주세요", 시범 웹 비서가 남김, #${old!.id} 를 대신함)`);
    expect(again).toContain(`[결정] 결제 문구는 존댓말로 쓴다 · #${old!.id} 를 대신함`);
    expect(again).not.toContain("반말로 쓴다 ·");
  });

  test("모드를 켜지 않은 프로젝트의 rule 은 예전과 같다(행·목록·앱 응답·알림에 새 칸이 없다)", async () => {
    const t = await started();
    const worker = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay" })).member;
    t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "앞으로 결제 문구는 존댓말로 통일해 주세요", delivery: "delivered" });
    const added = await t.call(t.pm, "rule", { action: "add", text: "결제 문구는 존댓말로 쓴다", user_quote: "앞으로 결제 문구는 존댓말로 통일해 주세요" });
    expect(added.text).toMatch(/^상시 규칙 #r_\S+ 를 남겼습니다\. .*\. 대표에게 상시 규칙으로 남겼다고 한 줄 알리세요$/);
    const [rule] = projectRules(t.store).list(t.project.id);
    expect(rule).toMatchObject({ kind: null, reason: null, supersedes: null, addedById: null });
    expect(t.store.db.query("SELECT entry_kind, reason, supersedes, superseded_by, added_by_id FROM project_rules WHERE id = ?").get(rule!.id))
      .toEqual({ entry_kind: null, reason: null, supersedes: null, superseded_by: null, added_by_id: null });
    expect(Object.keys(JSON.parse((await t.call(t.pm, "rule", { action: "list" })).text)[0]).sort()).toEqual(["addedBy", "createdAt", "id", "quote", "text"]);
    // 모드를 끈 총괄의 rule 은 결정 기록 인자를 받지 않는다(예전 스키마).
    expect(await t.call(t.pm, "rule", { action: "add", kind: "decision", text: "x", user_quote: "앞으로 결제 문구는 존댓말로 통일해 주세요" })).toMatchObject({ isError: true });
    const api = await httpApi(t);
    const app = await (await api("GET", `/api/projects/${t.project.id}/rules`)).json() as { rules: Record<string, unknown>[] };
    expect(Object.keys(app.rules[0]!).sort()).toEqual(["addedBy", "createdAt", "id", "quote", "sourceAt", "sourceId", "text"]);
    expect(Object.keys(projectRules(t.store).exportRows(t.project.id)[0]!).sort()).toEqual(["added_by", "created_at", "id", "quote", "remove_quote", "removed_at", "removed_by", "source_at", "source_id", "text"]);
    expect(takeRuleNotice(t.store, t.store.requireMember(worker.id))!.text).toStartWith("[시스템] 대표 상시 규칙이 바뀌었습니다:");
  });
});
