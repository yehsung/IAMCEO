// 0.2.13 rules 갈래: 대표 상시 규칙을 앱에서 보고 빼기(GET·DELETE /api/projects/:id/rules, server/project-rules.ts).
// - 목록은 살아 있는 규칙(남긴 순서)과 한도. 대표 인증(접속 코드)이 있어야 하고, 없는 프로젝트는 404.
// - 빼기는 원문 대조 없이 한다(요청 자체가 대표의 뜻). 없는 id·이미 뺀 규칙·다른 프로젝트의 규칙은 404 rule_not_found, 보관한 프로젝트는 404.
// - 뺀 뒤에는 `rule` 도구로 뺄 때와 같은 길로 세션에 알린다: 깨어 있는 세션(총괄 포함)의 다음 봉투, 직접 붙인 세션은 대기열, 잠든 세션은 다음 지침.
//   행에는 removed_by='대표(<어느 앱>)'·remove_quote=NULL 이 남고, 총괄 활동에 누가·어떤 규칙을 뺐는지 한 줄 남는다.
// 견본 글은 모두 지어낸 것이다.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_HEADERS, CONDUCTOR_TOOLS, type Backend, type Member, type ProjectRuleRemoveResult, type ProjectRulesList } from "../shared/types.ts";
import { renderServerText, textRef } from "../shared/server-text.ts";
import { handleAgentTool } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { pendingRuleNotices, projectRules, takeRuleNotice } from "../server/project-rules.ts";
import type { Runner, RunnerEvent, SendResult } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";

/** 세션을 띄우지 않고 받은 글만 적는 core 실행기(w7-5-roles.test.ts 의 것과 같은 모양). */
class FakeRunner implements Runner {
  readonly kind: Backend = "core";
  readonly interjects = false;
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  private cb: (e: RunnerEvent) => void = () => {};
  private terminals = 0;
  async available() { return { ok: true }; }
  async start() { return { sessionId: crypto.randomUUID(), paneId: `t${++this.terminals}` }; }
  async send(m: { id: string }, text: string): Promise<SendResult> { this.busy.add(m.id); this.sent.push({ memberId: m.id, text }); return { ok: true }; }
  isBusy(id: string) { return this.busy.has(id); }
  async compact(): Promise<SendResult> { return { ok: true, started: false }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt() {}
  async stop(m: { id: string }) { this.busy.delete(m.id); }
  async screen() { return ""; }
  on(cb: (e: RunnerEvent) => void) { this.cb = cb; }
  async shutdown() {}
  emit(e: RunnerEvent) { this.cb(e); }
}

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterAll(async () => { for (const stop of cleanups.splice(0).reverse()) await stop(); });

async function waitFor(cond: () => boolean, label: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${label} 시간 초과`);
    await Bun.sleep(5);
  }
}

const CODE = "rules-owner-code";
const IPHONE = { [APP_HEADERS.version]: "0.2.13", [APP_HEADERS.platform]: "ios", [APP_HEADERS.apiLevel]: "1" };

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "iamceo-w15-rules-"));
  const home = join(root, "work"); mkdirSync(home);
  const env = { IAMCEO_HOME: join(root, "state"), IAMCEO_PORT: "0", CLAUDE_CONFIG_DIR: join(home, "claude"), CODEX_HOME: join(home, "codex") };
  mkdirSync(env.CLAUDE_CONFIG_DIR); mkdirSync(env.CODEX_HOME);
  updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env);
  const bus = new Bus();
  const store = new Store(openDb(config.dbPath), bus);
  const runner = new FakeRunner();
  const orch = new Orchestrator({ config, store, runners: new Map<Backend, Runner>([["core", runner]]) });
  const server = await startServer({ config, store, bus, orch, detectHosts: () => [] });
  cleanups.push(async () => { await server.stop(); await orch.shutdown(); store.db.close(); });
  const base = `http://127.0.0.1:${server.port}`;
  const project = store.createProject({ name: "시험", cwd: home });
  const lead = await orch.ensureConductor(project.id);
  await orch.pump(lead.id);
  const add = async (name: string, handle: string) => {
    const { member } = await orch.addMember(project.id, { name, handle, role: "시험" });
    await orch.pump(member.id);
    return member;
  };
  /** 대표 글 하나와 그 글을 근거로 총괄이 남긴 규칙. */
  const rule = async (text: string, quote: string, projectId = project.id, by: Member = lead) => {
    store.createMessage({ projectId, kind: "나", who: "나", body: quote, mine: true, delivery: "delivered" });
    const result = await handleAgentTool(orch, by, "rule", { action: "add", text, user_quote: quote });
    expect(result.isError).toBeUndefined();
    return projectRules(store).list(projectId).find(r => r.text === text)!;
  };
  const api = (method: string, path: string, headers: Record<string, string> = {}, code: string | null = CODE) =>
    fetch(base + path, { method, headers: { ...(code === null ? {} : { Authorization: `Bearer ${code}` }), ...headers } });
  /** 깨우는 지시 하나를 넣고 민다. 그 직원이 받은 봉투 글을 돌려준다. */
  const instruct = async (member: Member, text: string) => {
    const before = runner.sent.length;
    store.enqueue({ projectId: project.id, memberId: member.id, kind: "instruction", text });
    await orch.pump(member.id);
    await waitFor(() => runner.sent.slice(before).some(s => s.memberId === member.id), "봉투");
    return runner.sent.slice(before).find(s => s.memberId === member.id)!.text;
  };
  return { config, store, runner, orch, project, lead, add, rule, api, instruct };
}

describe("GET /api/projects/:id/rules", () => {
  test("대표 인증이 있어야 하고, 살아 있는 규칙을 남긴 순서대로 근거 원문·때와 함께 싣는다", async () => {
    const f = await setup();
    expect((await f.api("GET", `/api/projects/${f.project.id}/rules`, {}, null)).status).toBe(401);
    expect((await f.api("GET", `/api/projects/${f.project.id}/rules`, {}, "wrong-code")).status).toBe(401);
    // 팀장 토큰(에이전트 통로의 자격)으로는 대표 경로를 부를 수 없다.
    expect((await f.api("GET", `/api/projects/${f.project.id}/rules`, {}, f.store.getMemberToken(f.lead.id)!)).status).toBe(401);

    const empty = await f.api("GET", `/api/projects/${f.project.id}/rules`);
    expect(empty.status).toBe(200);
    expect(empty.headers.get("Cache-Control")).toBe("no-store");
    expect(await empty.json()).toEqual({ rules: [], limit: 30 });

    const first = await f.rule("브라우저 조작은 정해 둔 도구로만 한다", "앞으로 브라우저 일은 정해 둔 도구로만 해");
    const second = await f.rule("결과 자료는 하나로만 올린다", "앞으로 결과 자료는 하나로만 올려");
    const body = await (await f.api("GET", `/api/projects/${f.project.id}/rules`)).json() as ProjectRulesList;
    expect(body.limit).toBe(30);
    expect(body.rules.map(r => r.id)).toEqual([first.id, second.id]);
    expect(body.rules[0]).toEqual({ id: first.id, text: "브라우저 조작은 정해 둔 도구로만 한다", quote: "앞으로 브라우저 일은 정해 둔 도구로만 해",
      sourceId: first.sourceId, sourceAt: first.sourceAt, addedBy: f.lead.name, createdAt: first.createdAt });
    expect(body.rules[0]!.sourceId).toMatch(/\S/);
    expect(body.rules[0]!.sourceAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // 에이전트 도구 목록에는 새 것이 없다(rule 하나 그대로).
    expect(CONDUCTOR_TOOLS.filter(name => name.includes("rule"))).toEqual(["rule"]);
  });

  test("없는 프로젝트는 404, 모르는 query 는 400, 다른 프로젝트의 규칙은 섞이지 않는다", async () => {
    const f = await setup();
    await f.rule("소리를 내지 않는다", "소리 나는 건 앞으로 절대 틀지 마");
    expect((await f.api("GET", "/api/projects/p_none/rules")).status).toBe(404);
    expect((await f.api("GET", `/api/projects/${f.project.id}/rules?all=1`)).status).toBe(400);
    expect(await (await f.api("GET", "/api/projects/hq/rules")).json()).toEqual({ rules: [], limit: 30 });
  });
});

describe("DELETE /api/projects/:id/rules/:rule", () => {
  test("대표 인증이 있어야 하고, 없는 id·다른 프로젝트의 규칙·이미 뺀 규칙은 404 rule_not_found 로 아무것도 바꾸지 않는다", async () => {
    const f = await setup();
    const rule = await f.rule("중간 파일은 작업 폴더 안에 둔다", "앞으로 중간 파일은 작업 폴더 안에만 둬");
    expect((await f.api("DELETE", `/api/projects/${f.project.id}/rules/${rule.id}`, {}, null)).status).toBe(401);
    expect((await f.api("DELETE", `/api/projects/${f.project.id}/rules/${rule.id}`, {}, "wrong-code")).status).toBe(401);

    const missing = await f.api("DELETE", `/api/projects/${f.project.id}/rules/r_none`);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { code: string }).code).toBe("rule_not_found");

    // 다른 프로젝트(본사)의 경로로 이 프로젝트의 규칙을 빼려 하면 그 프로젝트에 없는 규칙이다.
    const other = await f.api("DELETE", `/api/projects/hq/rules/${rule.id}`);
    expect(other.status).toBe(404);
    expect(((await other.json()) as { code: string }).code).toBe("rule_not_found");
    expect((await f.api("DELETE", `/api/projects/p_none/rules/${rule.id}`)).status).toBe(404);
    expect((await f.api("DELETE", `/api/projects/${f.project.id}/rules/${rule.id}?force=1`)).status).toBe(400);
    expect(projectRules(f.store).list(f.project.id).map(r => r.id)).toEqual([rule.id]);
    expect(pendingRuleNotices(f.store, f.lead.id)).toEqual([]);

    expect((await f.api("DELETE", `/api/projects/${f.project.id}/rules/${rule.id}`)).status).toBe(200);
    const again = await f.api("DELETE", `/api/projects/${f.project.id}/rules/${rule.id}`);
    expect(again.status).toBe(404);
    expect(((await again.json()) as { code: string }).code).toBe("rule_not_found");
  });

  test("원문 대조 없이 빼고, 깨어 있는 세션(총괄 포함)의 다음 봉투에 '대표가 앱에서 직접 뺌'과 남은 규칙을 싣는다. 잠든 세션은 지침으로, 직접 붙인 세션은 대기열로", async () => {
    const f = await setup();
    const awake = await f.add("화면 문구", "copy");
    const sleeper = await f.add("자료 정리", "docs");
    await f.orch.sleepMember(sleeper.id);
    const manual = f.store.createMember({ projectId: f.project.id, handle: "hand", name: "직접 세션", kind: "worker", origin: "manual", status: "idle" });
    const keep = await f.rule("브라우저는 헤드리스로만 쓴다", "앞으로 브라우저는 헤드리스로만 써");
    const drop = await f.rule("소리를 내지 않는다", "소리 나는 건 앞으로 절대 틀지 마");
    // 남길 때 적힌 알림(더함 둘)은 그대로 둔다. 뺀 것이 그 뒤에 적힌다.
    const earlier = new Set(f.store.listPending(manual.id).map(d => d.id));
    expect(pendingRuleNotices(f.store, f.lead.id)).toEqual([]);

    const response = await f.api("DELETE", `/api/projects/${f.project.id}/rules/${drop.id}`, IPHONE);
    expect(response.status).toBe(200);
    const result = await response.json() as ProjectRuleRemoveResult;
    // 깨어 있는 셋(총괄·화면 문구·직접 세션)에게 알리고, 잠든 하나는 다음에 열 때 지침으로 받는다.
    expect(result).toEqual({ removed: { id: drop.id, text: drop.text, quote: drop.quote, sourceId: drop.sourceId, sourceAt: drop.sourceAt, addedBy: drop.addedBy, createdAt: drop.createdAt }, notified: 3, asleep: 1 });
    expect(projectRules(f.store).list(f.project.id).map(r => r.id)).toEqual([keep.id]);
    expect((await (await f.api("GET", `/api/projects/${f.project.id}/rules`)).json() as ProjectRulesList).rules.map(r => r.id)).toEqual([keep.id]);
    // 행과 '누가'는 남는다(내보내기 rules.json 에도). 원문은 없다.
    expect(f.store.db.query("SELECT removed_by, remove_quote, removed_at IS NOT NULL AS removed FROM project_rules WHERE id = ?").get(drop.id))
      .toEqual({ removed_by: "대표(iPhone 앱)", remove_quote: null, removed: 1 });
    // 총괄 활동에 누가·어떤 규칙을 뺐는지 한 줄(그 줄의 시각이 '언제').
    const line = f.store.listActivity(f.lead.id).find(a => a.text.includes(drop.id));
    expect(line).toMatchObject({ kind: "system", text: `대표가 iPhone 앱에서 상시 규칙 #${drop.id} "소리를 내지 않는다"를 뺐습니다` });
    expect(line!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // 알릴 것: 서버가 띄운 깨어 있는 세션(총괄 포함)에만 적힌다. 대기열 수는 그대로다.
    expect(pendingRuleNotices(f.store, awake.id)).toEqual([{ kind: "add", ruleId: keep.id }, { kind: "add", ruleId: drop.id }, { kind: "remove", ruleId: drop.id }]);
    // 총괄은 도구로 남길 때는 빠졌지만(남긴 자신) 대표가 앱에서 뺀 것은 받는다.
    expect(pendingRuleNotices(f.store, f.lead.id)).toEqual([{ kind: "remove", ruleId: drop.id }]);
    expect(pendingRuleNotices(f.store, sleeper.id)).toEqual([]);
    expect(f.store.requireMember(awake.id).queuedCount).toBe(0);
    // 직접 붙인 세션은 깨우지 않는 시스템 글로 바로 받는다(wait).
    const direct = f.store.listPending(manual.id).filter(d => !earlier.has(d.id));
    expect(direct).toHaveLength(1);
    expect(direct[0]).toMatchObject({ kind: "system", wake: false });
    expect(direct[0]!.text).toContain(`대표가 앱에서 상시 규칙 #${drop.id} "소리를 내지 않는다"를 직접 뺐습니다. 지금부터 이 규칙은 따르지 않는다.`);

    // 다음 지시의 봉투에 뺀 것과 지금 규칙 전체가 지시보다 먼저 실린다.
    const envelope = await f.instruct(awake, "안내 문구를 고쳐라");
    expect(envelope).toContain(`- 뺌 #${drop.id}: "소리를 내지 않는다" (대표가 앱에서 직접 뺌)`);
    expect(envelope).toContain(`- 브라우저는 헤드리스로만 쓴다 (대표 원문 "앞으로 브라우저는 헤드리스로만 써" · #${keep.id})`);
    expect(envelope).not.toContain(`- 소리를 내지 않는다 (대표 원문`);
    expect(envelope.indexOf("대표 상시 규칙이 바뀌었습니다")).toBeLessThan(envelope.indexOf("안내 문구를 고쳐라"));
    expect(pendingRuleNotices(f.store, awake.id)).toEqual([]);
    // 총괄도 다음 봉투에 같은 글을 받는다(펌프가 봉투를 보낼 때 부르는 takeRuleNotice).
    const leadNotice = takeRuleNotice(f.store, f.store.requireMember(f.lead.id));
    expect(leadNotice).toMatchObject({ kind: "system", wake: false });
    expect(leadNotice!.text).toContain(`대표 상시 규칙이 바뀌었습니다:\n- 뺌 #${drop.id}: "소리를 내지 않는다" (대표가 앱에서 직접 뺌)`);
    expect(leadNotice!.text).toContain(`- 브라우저는 헤드리스로만 쓴다 (대표 원문 "앞으로 브라우저는 헤드리스로만 써" · #${keep.id})`);
    expect(pendingRuleNotices(f.store, f.lead.id)).toEqual([]);
    // 잠든 세션은 깨울 때 남은 규칙만 지침으로 받는다.
    await f.orch.resumeMember(sleeper.id);
    await waitFor(() => f.store.requireMember(sleeper.id).status !== "asleep", "깨움");
    expect(pendingRuleNotices(f.store, sleeper.id)).toEqual([]);
    // 총괄의 rule(list)에도 빠져 있다.
    expect(JSON.parse((await handleAgentTool(f.orch, f.lead, "rule", { action: "list" })).text).map((r: { id: string }) => r.id)).toEqual([keep.id]);
  });

  test("마지막 규칙을 빼면 '남은 규칙 없음'을 알리고, 앱 머리글이 없으면 '대표'로 남는다. 보관한 프로젝트에서는 빼지 않는다", async () => {
    const f = await setup();
    const awake = await f.add("화면 문구", "copy");
    const only = await f.rule("화면 녹화를 하지 않는다", "앞으로 화면 녹화는 하지 마");
    expect((await f.api("DELETE", `/api/projects/${f.project.id}/rules/${only.id}`)).status).toBe(200);
    expect(f.store.db.query("SELECT removed_by, remove_quote FROM project_rules WHERE id = ?").get(only.id)).toEqual({ removed_by: "대표", remove_quote: null });
    expect(f.store.listActivity(f.lead.id).some(a => a.text === `대표가 앱에서 상시 규칙 #${only.id} "화면 녹화를 하지 않는다"를 뺐습니다`)).toBe(true);
    const envelope = await f.instruct(awake, "안내 문구를 고쳐라");
    expect(envelope).toContain(`- 뺌 #${only.id}: "화면 녹화를 하지 않는다" (대표가 앱에서 직접 뺌)`);
    expect(envelope).toContain("이제 남은 대표 상시 규칙은 없다. 지침 끝의 '대표 상시 규칙'은 더 따르지 않는다.");

    const g = await setup();
    const kept = await g.rule("결과 자료는 하나로만 올린다", "앞으로 결과 자료는 하나로만 올려");
    g.store.patchProject(g.project.id, { archived: true });
    const archived = await g.api("DELETE", `/api/projects/${g.project.id}/rules/${kept.id}`);
    expect(archived.status).toBe(404);
    expect(projectRules(g.store).list(g.project.id).map(r => r.id)).toEqual([kept.id]);
  });

  test("활동 줄은 보고 언어대로 그린다(영어 앱은 코드의 영어 틀로)", () => {
    const ref = textRef("activity.rule_removed_by_owner", { id: "r_x", text: "Use only the headless browser", where: { ko: "Mac 앱", en: "the Mac app" } });
    expect(renderServerText(ref, "ko")).toBe(`대표가 Mac 앱에서 상시 규칙 #r_x "Use only the headless browser"를 뺐습니다`);
    expect(renderServerText(ref, "en")).toBe(`The owner removed standing rule #r_x "Use only the headless browser" in the Mac app`);
  });
});
