// 0.3.1 S3(.pumasi/secretary/SPEC-0.3.1.md §4 R3, plan-decision-record): 비서 모드 프로젝트의 '결정 기록'을 앱에서 보고·더하고·고치고·빼기.
// - GET /api/projects/:id/rules: 모드가 켜진 프로젝트면 mode "decisions"·pastCount·줄마다 sourceKind. ?history=1 이면 지난 기록(최근에 끝난 것부터,
//   endedAs·removedAt·removedBy·removedByOwner). 꺼진 프로젝트의 응답은 0.3.0 과 같다(history 를 주면 past 만 더한다). 그 밖의 query 는 400.
// - POST /api/projects/:id/rules(새): 모드가 켜진 프로젝트만. 원문 대조 없이(요청 자체가 대표의 뜻) added_via 'owner_app', quote = 본문.
//   supersedes 면 대신하기(고치기). 거절: 꺼짐 409·가득 409·같은 글 409·없는/대신된 기록 404·바뀐 것 없음 409·보관 404·모르는 칸 400·인증 없음 401·열 없음 503.
// - 알림: 비서·PM 은 결정 기록 모양 '(대표가 앱에서 직접 씀)', 팀장은 상시 규칙 모양. PM 활동 한 줄(activity.record_*_by_owner).
// - 사건: 모드가 켜진 프로젝트에서 기록이 바뀌면(비서 도구·POST·DELETE) project 사건 한 번과 recordRevision 변화. 꺼진 프로젝트는 사건이 없다.
// - ProjectSummary.secretaryMode 는 켜진 프로젝트만.
// 틀은 tests/secretary-fixture.ts. 견본 글은 지어낸 것이다.
import { afterEach, describe, expect, test } from "bun:test";
import { APP_HEADERS, type OwnerRuleWriteResult, type Project, type ProjectRulesList, type WsEvent } from "../shared/types.ts";
import { startServer } from "../server/http.ts";
import { pendingRuleNotices, projectRules, retireRequestDecisions, ruleNoticeText, takeRuleNotice } from "../server/project-rules.ts";
import { ownerSays, secretaryOn, started, until, withWorker } from "./secretary-fixture.ts";

type T = Awaited<ReturnType<typeof started>>;
type On = Awaited<ReturnType<typeof secretaryOn>>;
const SLOW = 30_000;

const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });
/** 0.3.1 iPhone 앱처럼 머리글(판·기기·API 단계)을 싣는 시험 HTTP 클라이언트(기기 인증 Bearer code). */
async function httpApi(t: T) {
  const server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
  stops.push(async () => { await server.stop(); });
  const base = `http://127.0.0.1:${server.port}`;
  const app = { [APP_HEADERS.version]: "0.3.1", [APP_HEADERS.platform]: "ios", [APP_HEADERS.apiLevel]: "1" };
  const call = (method: string, path: string, body?: unknown, auth = true) => fetch(base + path, { method, headers: { ...(auth ? { Authorization: "Bearer code" } : {}), ...app, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return call;
}
const tool = (t: T, memberId: string, name: string, args: Record<string, unknown>) => t.orch.handleAgentTool(t.store.requireMember(memberId), name, args);
async function ok(call: Promise<{ text: string; isError?: boolean }>) {
  const result = await call;
  if (result.isError) throw new Error(result.text);
  return result;
}
const row = (t: T, id: string) => t.store.db.query<Record<string, string | null>, [string]>("SELECT * FROM project_rules WHERE id = ?").get(id)!;
function projectEvents(t: T, projectId: string): Project[] {
  const seen: Project[] = [];
  t.bus.subscribe((e: WsEvent) => { if (e.type === "project" && e.project.id === projectId) seen.push(e.project); });
  return seen;
}
/** 비서가 대화로 결정 기록을 남긴다(대표 글 번호를 근거로). */
/** 비서의 앞 턴을 끝내고 대표가 새로 말한다(비서가 그 글을 받아 일하는 중이 될 때까지). */
async function say(t: On, text: string) {
  for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
  return ownerSays(t, text);
}
async function secretaryRule(t: On, said: string, text: string, extra: Record<string, unknown> = {}) {
  const message = await say(t, said);
  await ok(tool(t, t.secretary.id, "rule", { action: "add", kind: "rule", text, source_message_id: message.id, ...extra }));
  const id = t.store.db.query<{ id: string }, [string]>("SELECT id FROM project_rules WHERE text = ? AND removed_at IS NULL").get(text)!.id;
  return { id, message };
}

describe("R3 GET 결정 기록", () => {
  test("꺼진 프로젝트: 0.3.0 과 같은 열쇠(mode·pastCount·sourceKind 없음). history 외 query·history=2 는 400, history=1 이면 past 만 더한다", async () => {
    const t = await started();
    const api = await httpApi(t);
    const said = await t.orch.sendUserMessage(t.project.id, { text: "앞으로 배포는 금요일에 하지 마세요" });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("금요일")), "총괄이 받음");
    await ok(tool(t, t.pm.id, "rule", { action: "add", text: "금요일에는 배포하지 않는다", user_quote: "앞으로 배포는 금요일에 하지 마세요" }));
    const list = await (await api("GET", `/api/projects/${t.project.id}/rules`)).json() as ProjectRulesList;
    expect(Object.keys(list).sort()).toEqual(["limit", "rules"]);
    expect(Object.keys(list.rules[0]!).sort()).toEqual(["addedBy", "createdAt", "id", "quote", "sourceAt", "sourceId", "text"]);
    expect((await api("GET", `/api/projects/${t.project.id}/rules?page=1`)).status).toBe(400);
    expect((await api("GET", `/api/projects/${t.project.id}/rules?history=2`)).status).toBe(400);
    expect((await api("GET", `/api/projects/${t.project.id}/rules?history=1&history=1`)).status).toBe(400);
    const withHistory = await (await api("GET", `/api/projects/${t.project.id}/rules?history=1`)).json() as ProjectRulesList;
    expect(withHistory.past).toEqual([]);
    expect("mode" in withHistory).toBe(false);
    expect(said.id).toBeTruthy();
    // 꺼진 프로젝트에서는 쓰기가 막힌다(지금처럼 대화로 총괄이 남긴다).
    const post = await api("POST", `/api/projects/${t.project.id}/rules`, { text: "주말에는 알림을 보내지 않는다" });
    expect(post.status).toBe(409);
    expect((await post.json() as { code: string }).code).toBe("secretary_mode_off");
    // 꺼진 프로젝트 요약에는 모드 표지가 없다.
    expect(t.store.projectSummaries().find(p => p.id === t.project.id)).not.toHaveProperty("secretaryMode");
  }, SLOW);

  test("켜진 프로젝트: mode·pastCount·sourceKind(대표 글), history=1 의 지난 기록(대신됨·뺌·요청 끝남, 최근 것부터)", async () => {
    const t = await secretaryOn();
    const api = await httpApi(t);
    expect(t.store.projectSummaries().find(p => p.id === t.project.id)).toMatchObject({ secretaryMode: true });
    const first = await secretaryRule(t, "앞으로 커밋 메시지는 한국어로 써 주세요", "커밋 메시지는 한국어로 쓴다", { reason: "팀이 한국어로 읽는다" });
    const second = await secretaryRule(t, "배포는 금요일에 하지 말아 주세요 정말로", "금요일에는 배포하지 않는다");
    // 대신하기(비서 도구): first 를 대신한 기록.
    const replacement = await secretaryRule(t, "커밋 메시지는 영어로 바꿔 주세요 앞으로는", "커밋 메시지는 영어로 쓴다", { supersedes: first.id });
    // 대표가 앱에서 second 를 뺀다.
    expect((await api("DELETE", `/api/projects/${t.project.id}/rules/${second.id}`)).status).toBe(200);
    const list = await (await api("GET", `/api/projects/${t.project.id}/rules`)).json() as ProjectRulesList;
    expect(list.mode).toBe("decisions");
    expect(list.pastCount).toBe(2);
    expect("past" in list).toBe(false);
    expect(list.rules).toHaveLength(1);
    expect(list.rules[0]).toMatchObject({ id: replacement.id, kind: "rule", supersedes: first.id, sourceId: replacement.message.id, sourceKind: "message" });
    const history = await (await api("GET", `/api/projects/${t.project.id}/rules?history=1`)).json() as ProjectRulesList;
    expect(history.past!.map(r => r.id)).toEqual([second.id, first.id]);
    expect(history.past![0]).toMatchObject({ id: second.id, endedAs: "removed", removedBy: "대표(iPhone 앱)", removedByOwner: true, sourceKind: "message" });
    expect(history.past![1]).toMatchObject({ id: first.id, endedAs: "superseded", supersededBy: replacement.id, reason: "팀이 한국어로 읽는다", removedBy: "시범 웹 비서" });
    expect(history.past![1]).not.toHaveProperty("removedByOwner");
    expect(typeof history.past![0]!.removedAt).toBe("string");
    // 요청에 묶인 한 번짜리 결정이 그 요청이 끝나 내려가면 endedAs request_closed(대표가 뺀 것이 아니다).
    const said = await say(t, "결제 화면 오류 고쳐 주세요. 이번엔 시안 없이 바로 고쳐도 돼요");
    await ok(tool(t, t.secretary.id, "request", { action: "create", source_message_ids: [said.id], note: "결제 화면 오류 고치기" }));
    const request = t.store.db.query<{ id: string }, []>("SELECT id FROM owner_requests ORDER BY created_at DESC LIMIT 1").get()!;
    await ok(tool(t, t.secretary.id, "rule", { action: "add", kind: "decision", text: "이번 결제 오류는 시안 없이 바로 고친다", source_message_id: said.id, request_id: request.id }));
    const bound = t.store.db.query<{ id: string }, []>("SELECT id FROM project_rules WHERE request_id IS NOT NULL").get()!;
    t.store.transaction(() => retireRequestDecisions(t.store, t.project.id, request.id));
    const after = await (await api("GET", `/api/projects/${t.project.id}/rules?history=1`)).json() as ProjectRulesList;
    expect(after.pastCount).toBe(3);
    expect(after.past![0]).toMatchObject({ id: bound.id, endedAs: "request_closed", requestId: request.id, kind: "decision" });
    expect(after.past![0]).not.toHaveProperty("removedByOwner");
  }, SLOW);
});

describe("R3 POST 결정 기록(대표가 앱에서 더하기·고치기)", () => {
  test("더하기: 행 값·201 답·PM 활동·비서/PM 은 결정 기록 모양 알림·팀장은 상시 규칙 모양·직접 붙인 세션 없음·사건 한 번", async () => {
    const t = await secretaryOn();
    const worker = await withWorker(t);
    const api = await httpApi(t);
    const events = projectEvents(t, t.project.id);
    const before = t.store.requireProject(t.project.id).secretary!.recordRevision!;
    const res = await api("POST", `/api/projects/${t.project.id}/rules`, { text: "  결제 화면은   먼저 시안을 보여 준다 ", kind: "decision", reason: "대표가 직접 확인한다" });
    expect(res.status).toBe(201);
    const body = await res.json() as OwnerRuleWriteResult;
    expect(body.added).toMatchObject({ text: "결제 화면은 먼저 시안을 보여 준다", quote: "결제 화면은 먼저 시안을 보여 준다", kind: "decision", reason: "대표가 직접 확인한다", ownerWritten: true, addedBy: "대표(iPhone 앱)", sourceId: null, sourceAt: null });
    expect(body.added).not.toHaveProperty("sourceKind");
    expect(body.replaced).toBeUndefined();
    expect(body.notified).toBeGreaterThanOrEqual(3);
    const stored = row(t, body.added.id);
    expect(stored).toMatchObject({ added_via: "owner_app", added_by_id: null, source_id: null, entry_kind: "decision", quote: "결제 화면은 먼저 시안을 보여 준다" });
    // PM 활동 한 줄(결정 기록 낱말).
    const lead = t.store.listActivity(t.pm.id, 50).find(a => typeof a.text === "string" && a.text.includes(body.added.id));
    expect(lead?.text).toBe(`대표가 iPhone 앱에서 결정 기록 #${body.added.id} "결제 화면은 먼저 시안을 보여 준다"를 남겼습니다`);
    // 알림: 비서·PM 은 결정 기록 모양, 팀장은 상시 규칙 모양. 모두 '대표가 앱에서 직접 씀'.
    expect(pendingRuleNotices(t.store, t.secretary.id)).toEqual([{ kind: "add", ruleId: body.added.id }]);
    const decisions = ruleNoticeText(t.store, t.project.id, [{ kind: "add", ruleId: body.added.id }], "decisions")!;
    expect(decisions).toContain(`- 더함 #${body.added.id}: "결제 화면은 먼저 시안을 보여 준다" (대표가 앱에서 직접 씀)`);
    expect(decisions).toContain("(대표가 앱에서 직접 씀 · #" + body.added.id + ")");
    const rules = ruleNoticeText(t.store, t.project.id, [{ kind: "add", ruleId: body.added.id }], "rules")!;
    expect(rules).toContain(`- 더함 #${body.added.id}: "결제 화면은 먼저 시안을 보여 준다" (대표가 앱에서 직접 씀)`);
    const delivered = takeRuleNotice(t.store, t.store.requireMember(worker.id))!;
    expect(delivered.wake).toBe(false);
    expect(delivered.text).toContain("(대표가 앱에서 직접 씀)");
    // 결정 기록의 판이 바뀌고 project 사건이 한 번 나갔다.
    await until(() => events.length >= 1, "project 사건");
    await Bun.sleep(30);
    expect(events).toHaveLength(1);
    expect(events[0]!.secretary!.recordRevision).not.toBe(before);
    expect(events[0]!.secretary!.recordRevision!.startsWith("1|")).toBe(true);
    // 비서의 rule(list)에는 ownerWritten 이 보인다(대표가 직접 쓴 것을 알게).
    const listed = JSON.parse((await ok(tool(t, t.secretary.id, "rule", { action: "list" }))).text) as { id: string; ownerWritten?: boolean }[];
    expect(listed.find(r => r.id === body.added.id)?.ownerWritten).toBe(true);
  }, SLOW);

  test("고치기(대신하기): 앞 행 removed_by·remove_quote NULL·superseded_by, 가득(30)에서도 된다, 활동·알림 '#x 를 대신함', 종류를 주지 않으면 앞 기록의 종류", async () => {
    const t = await secretaryOn();
    const api = await httpApi(t);
    const write = async (body: Record<string, unknown>) => { const res = await api("POST", `/api/projects/${t.project.id}/rules`, body); return { status: res.status, body: await res.json() as OwnerRuleWriteResult & { code?: string } }; };
    const first = await write({ text: "디자인 시안은 두 가지로 보여 준다", kind: "decision" });
    expect(first.status).toBe(201);
    for (let i = 1; i < 30; i++) expect((await write({ text: `채우기 기록 ${i}번` })).status).toBe(201);
    expect(projectRules(t.store).list(t.project.id)).toHaveLength(30);
    // 가득이면 새 기록은 409 rule_limit, 대신하기는 된다.
    expect(await write({ text: "하나 더" })).toMatchObject({ status: 409, body: { code: "rule_limit" } });
    const replaced = await write({ text: "디자인 시안은 세 가지로 보여 준다", supersedes: first.body.added.id });
    expect(replaced.status).toBe(201);
    expect(replaced.body.added).toMatchObject({ kind: "decision", supersedes: first.body.added.id, ownerWritten: true });
    expect(replaced.body.replaced).toMatchObject({ id: first.body.added.id, supersededBy: replaced.body.added.id });
    expect(row(t, first.body.added.id)).toMatchObject({ removed_by: "대표(iPhone 앱)", remove_quote: null, superseded_by: replaced.body.added.id });
    expect(row(t, first.body.added.id).removed_at).toBe(row(t, replaced.body.added.id).created_at);
    const lead = t.store.listActivity(t.pm.id, 100).find(a => typeof a.text === "string" && a.text.includes(replaced.body.added.id));
    expect(lead?.text).toBe(`대표가 iPhone 앱에서 결정 기록 #${first.body.added.id}를 고쳤습니다(새 기록 #${replaced.body.added.id}): "디자인 시안은 세 가지로 보여 준다"`);
    expect(ruleNoticeText(t.store, t.project.id, [{ kind: "add", ruleId: replaced.body.added.id }], "decisions")).toContain(`(대표가 앱에서 직접 씀, #${first.body.added.id} 를 대신함)`);
    // 이미 대신된 기록을 다시 대신하려 하면 404 rule_not_found(아무것도 바뀌지 않는다).
    const count = t.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM project_rules").get()!.n;
    expect(await write({ text: "디자인 시안은 네 가지로 보여 준다", supersedes: first.body.added.id })).toMatchObject({ status: 404, body: { code: "rule_not_found" } });
    expect(await write({ text: "아무거나", supersedes: "r_nothing0001" })).toMatchObject({ status: 404, body: { code: "rule_not_found" } });
    expect(t.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM project_rules").get()!.n).toBe(count);
    // 바뀐 것이 없는 대신하기는 409 rule_unchanged(공백만 다르면 같다). 까닭만 바꾸면 된다.
    expect(await write({ text: "디자인 시안은  세 가지로 보여 준다", kind: "decision", supersedes: replaced.body.added.id })).toMatchObject({ status: 409, body: { code: "rule_unchanged" } });
    expect((await write({ text: "디자인 시안은 세 가지로 보여 준다", reason: "고르기 쉽게", supersedes: replaced.body.added.id })).status).toBe(201);
    // 다른 살아 있는 기록과 같은 글은 409 rule_duplicate.
    expect(await write({ text: "채우기 기록 1번", supersedes: projectRules(t.store).list(t.project.id).find(r => r.text === "채우기 기록 2번")!.id })).toMatchObject({ status: 409, body: { code: "rule_duplicate" } });
  }, SLOW);

  test("거절: 줄바꿈·301자·빈 본문·모르는 칸 400 invalid_body, 인증 없음 401, 보관한 프로젝트 404, 결정 기록 열이 없으면 503(GET·비서 도구는 돈다)", async () => {
    const t = await secretaryOn();
    const api = await httpApi(t);
    const path = `/api/projects/${t.project.id}/rules`;
    for (const body of [{ text: "한 줄\n두 줄" }, { text: "가".repeat(301) }, { text: "   " }, { text: "좋아", extra: 1 }, { text: "좋아", kind: "plan" }, { text: "좋아", reason: "까닭\n둘" }]) {
      const res = await api("POST", path, body);
      expect(res.status).toBe(400);
      expect((await res.json() as { code: string }).code).toBe("invalid_body");
    }
    const anonymous = await api("POST", path, { text: "좋아요" }, false);
    expect(anonymous.status).toBe(401);
    // 결정 기록 0.3.1 열(added_via)이 없는 DB: 쓰기만 503, 목록은 읽는다.
    projectRules(t.store).available();
    t.store.db.run("ALTER TABLE project_rules DROP COLUMN added_via");
    const missing = await api("POST", path, { text: "열이 없을 때의 기록" });
    expect(missing.status).toBe(503);
    expect((await missing.json() as { code: string }).code).toBe("storage_io");
    expect((await api("GET", path)).status).toBe(200);
    t.store.db.run("ALTER TABLE project_rules ADD COLUMN added_via TEXT");
    // 보관한 프로젝트는 404.
    t.store.patchProject(t.project.id, { archived: true });
    expect((await api("POST", path, { text: "보관 뒤 기록" })).status).toBe(404);
  }, SLOW);
});

describe("R3 사건·빼기 활동", () => {
  test("켜진 프로젝트: 비서 도구·POST·DELETE 마다 project 사건 한 번과 recordRevision 변화, DELETE 활동은 '결정 기록' 낱말", async () => {
    const t = await secretaryOn();
    const api = await httpApi(t);
    const events = projectEvents(t, t.project.id);
    const revisions = [t.store.requireProject(t.project.id).secretary!.recordRevision];
    const { id } = await secretaryRule(t, "앞으로 회의록은 매일 남겨 주세요 꼭", "회의록은 매일 남긴다");
    await until(() => events.some(p => p.secretary?.recordRevision !== revisions.at(-1)), "비서 도구 사건");
    revisions.push(t.store.requireProject(t.project.id).secretary!.recordRevision);
    const n = events.length;
    const added = await (await api("POST", `/api/projects/${t.project.id}/rules`, { text: "주말에는 알림을 보내지 않는다" })).json() as OwnerRuleWriteResult;
    await until(() => events.length > n, "POST 사건");
    await Bun.sleep(30);
    expect(events.length).toBe(n + 1);
    expect(events.at(-1)!.secretary!.recordRevision).not.toBe(revisions.at(-1));
    revisions.push(events.at(-1)!.secretary!.recordRevision);
    const m = events.length;
    expect((await api("DELETE", `/api/projects/${t.project.id}/rules/${added.added.id}`)).status).toBe(200);
    await until(() => events.length > m, "DELETE 사건");
    expect(events.at(-1)!.secretary!.recordRevision).not.toBe(revisions.at(-1));
    const lead = t.store.listActivity(t.pm.id, 50).find(a => typeof a.text === "string" && a.text.includes(added.added.id) && a.text.includes("뺐습니다"));
    expect(lead?.text).toBe(`대표가 iPhone 앱에서 결정 기록 #${added.added.id} "주말에는 알림을 보내지 않는다"를 뺐습니다`);
    expect(id).toBeTruthy();
  }, SLOW);

  test("꺼진 프로젝트: 총괄의 rule·대표의 DELETE 는 project 사건을 내지 않고 활동 줄은 0.3.0 그대로('상시 규칙')", async () => {
    const t = await started();
    const api = await httpApi(t);
    const events = projectEvents(t, t.project.id);
    await t.orch.sendUserMessage(t.project.id, { text: "앞으로 커밋 메시지는 한국어로 써 주세요" });
    await until(() => t.runner.textsTo(t.pm.id).some(x => x.includes("커밋 메시지")), "총괄이 받음");
    await ok(tool(t, t.pm.id, "rule", { action: "add", text: "커밋 메시지는 한국어로 쓴다", user_quote: "앞으로 커밋 메시지는 한국어로 써 주세요" }));
    const rule = projectRules(t.store).list(t.project.id)[0]!;
    expect((await api("DELETE", `/api/projects/${t.project.id}/rules/${rule.id}`)).status).toBe(200);
    await Bun.sleep(60);
    expect(events).toEqual([]);
    expect(t.store.requireProject(t.project.id)).not.toHaveProperty("secretary");
    const lead = t.store.listActivity(t.pm.id, 50).find(a => typeof a.text === "string" && a.text.includes(rule.id));
    expect(lead?.text).toBe(`대표가 iPhone 앱에서 상시 규칙 #${rule.id} "커밋 메시지는 한국어로 쓴다"를 뺐습니다`);
  }, SLOW);
});
