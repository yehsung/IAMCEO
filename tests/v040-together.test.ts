// 0.4.0 의 기능을 모두 켠 서버(내보내는 그대로)에서 기능끼리 부딪히지 않는지 본다. 기능 하나하나는 저마다의 시험 파일이 본다.
// 실행기는 가짜이고 git 저장소·저장소·도구·HTTP 는 진짜다. AI 와 GitHub 은 부르지 않는다. 시험 글은 지어낸 것이다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listAgentTools } from "../server/agent-tools.ts";
import { flowRoles, projectFlows, v040Capabilities } from "../server/project-flow.ts";
import { GEMINI_RULE_FILE_MAX_BYTES } from "../server/runner/gemini-inject.ts";
import { providerLaunch } from "../server/runner/providers.ts";
import type { RunnerMember, StartOpts } from "../server/runner/types.ts";
import { serverCards } from "../server/server-cards.ts";
import { worktreeOverlaps } from "../server/worktree-overlap.ts";
import type { CheckpointItem, CliProvider, Member, RestorePlan, RestoreResult } from "../shared/types.ts";
import { without, withoutNewFeatures } from "./fixtures/capabilities.ts";
import { api, commit, git, head, mergeWorld, ok, until, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(60_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** 비서 모드와 작업본을 켜고, 고를 수 있는 기능까지 다 켠 프로젝트. */
async function everything(cli: CliProvider = "claude") {
  const t = await mergeWorld(closers, { files: { "a.txt": "처음\n" } });
  await t.orch.setSecretaryMode(t.project.id, { enabled: true, cli });
  await until(() => t.store.getAppliedConfig(t.lead.id)?.roleMode === "pm" && !t.runner.isBusy(t.lead.id), "PM 다시 열기");
  const flows = projectFlows(t.store);
  flows.checkGitHub = async () => "someone/example";
  await flows.set(t.project.id, { provisional: true, github: true });
  return { ...t, secretary: t.store.getSecretary(t.project.id)! };
}
const toolsOf = (t: Pick<MergeWorld, "store" | "orch">, id: string) => listAgentTools(t.store.requireMember(id), t.orch).map(tool => tool.name);

describe("모두 켠 서버", () => {
  // 실제 AI 로 하는 시험을 통과할 때까지 꺼 두는 기능. V040_READY 에서 켜면 여기서도 뺀다(빼지 않으면 떨어진다).
  const WAITING = ["recall", "projectMemory"];
  test("능력 값은 아직 켜지 않은 둘 말고 모두 참이고, 비서 모드만 켠 프로젝트에서 따로 고르지 않은 기능은 꺼져 있다", async () => {
    const t = await mergeWorld(closers, { worktrees: false });
    expect(Object.entries(v040Capabilities(t.db)).filter(([, on]) => !on).map(([name]) => name)).toEqual(WAITING);
    expect(t.store.requireProject(t.project.id)).not.toHaveProperty("flow");
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.requireProject(t.project.id).flow).toMatchObject({ interject: true, checkpoints: true, programs: true, briefing: true, suggestions: true, provisional: false, github: false });
    expect(flowRoles(t.store, t.project.id)).toEqual({ FLOW: { interject: true, programs: true } });
  });

  test("도구는 역할마다 정한 것만 늘어난다", async () => {
    const t = await everything(), pay = await t.add("결제 연동", "pay");
    const added = (id: string) => { const before = withoutNewFeatures(() => toolsOf(t, id)), now = toolsOf(t, id); expect(before.filter(name => !now.includes(name))).toEqual([]); return now.filter(name => !before.includes(name)); };
    expect(added(t.secretary.id)).toEqual(["schedule", "remember", "first_talk"]);
    expect(added(t.lead.id)).toEqual(["github"]);
    expect(added(pay.member.id)).toEqual(["run"]);
  });
});

describe("작업본을 켰다가 끈 프로젝트", () => {
  /** 팀장 둘의 작업본이 남은 채로 작업본을 껐다. 비서 모드는 켠 적이 없다. 둘이 같은 줄을 고쳤다. */
  async function left() {
    const t = await mergeWorld(closers, { files: { "a.txt": "처음\n" } }), pay = await t.add("결제 연동", "pay"), login = await t.add("로그인", "login");
    commit(pay.wt.path, { "a.txt": "결제\n" }, "결제"); commit(login.wt.path, { "a.txt": "로그인\n" }, "로그인");
    const enabled = async (on: boolean) => { t.store.setWorktreeAuto(t.project.id, { ok: on, code: on ? null : "worktree_not_git", base: "main", at: 1 }); };
    const seen = async () => {
      const tools = listAgentTools(t.store.requireMember(t.lead.id), t.orch), before = t.notes(t.lead).length;
      const refused = await t.call(t.lead, "team_merge", { member: "pay" }), ask = await t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제 화면이 바뀝니다" });
      t.orch.worktrees.checkOverlaps(t.project.id); await t.orch.worktrees.overlapsIdle();
      return { tools, refused, ask, notes: t.notes(t.lead).slice(before).map(note => note.text), rules: (t.orch as unknown as { rulesFor(m: Member, p: unknown): string }).rulesFor(t.store.requireMember(t.lead.id), t.store.requireProject(t.project.id)) };
    };
    return { ...t, pay, login, enabled, seen };
  }

  test("남은 작업본이 있어도 도구, 거절 글, 겹침 알림, 지침이 0.4.0 기능이 없는 서버와 글자까지 같다", async () => {
    const t = await left();
    await t.enabled(false);
    expect(t.store.worktreeInUse(t.project.id)).toBe(true);
    const now = await t.seen(), before = await withoutNewFeatures(t.seen);
    expect(now).toEqual(before);
    // 예전 판의 team_merge 는 그대로 있고, 카드의 칸을 주면 아무것도 하지 않고 거절한다.
    expect(now.tools.map(tool => tool.name)).toContain("team_merge");
    expect([now.refused.isError, now.ask.isError, now.notes, t.store.listOpenDecisions(t.project.id)]).toEqual([true, true, [], []]);
  });

  test("끄기 전에 잰 겹침은 끈 뒤에 보이지 않는다. 다시 켜거나 비서 모드를 켜면 반영 카드를 쓴다", async () => {
    const t = await left(), on = await t.seen(), overlaps = () => worktreeOverlaps(t.store).of(t.pay.wt.id).length;
    expect(on.refused.text).toContain("ask: true");
    expect([on.notes.length, overlaps()]).toEqual([1, 1]);
    await t.enabled(false);
    expect(overlaps()).toBe(0);
    const cards = () => Object.keys((listAgentTools(t.store.requireMember(t.lead.id), t.orch).find(tool => tool.name === "team_merge")!.inputSchema as { properties: object }).properties).includes("ask");
    expect(cards()).toBe(false);
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(cards()).toBe(true);
    await t.orch.setSecretaryMode(t.project.id, { enabled: false });
    expect(cards()).toBe(false);
    await t.enabled(true);
    expect(cards()).toBe(true);
  });
});

describe("지침이 잘리지 않는다", () => {
  /** 그 세션을 띄울 때와 같은 길로 만든 실행 인자에서 AI 가 받을 지침을 도로 꺼낸다. */
  function delivered(t: Awaited<ReturnType<typeof everything>>, id: string): { rules: string; got: string; files: number[] } {
    const member = t.store.requireMember(id), project = t.store.requireProject(member.projectId);
    const inner = t.orch as unknown as { writeRunFiles(m: Member, p: typeof project): StartOpts; launchMember(m: Member, p: typeof project): RunnerMember };
    const opts = inner.writeRunFiles(member, project), launch = providerLaunch(inner.launchMember(member, project), opts, { claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo", contextHome: t.home, toolPermission: true, hookEvents: true });
    const rules = readFileSync(opts.systemPromptFile, "utf8"), after = (flag: string) => launch.argv[launch.argv.indexOf(flag) + 1]!;
    if (member.cli === "codex") {
      const value = launch.argv.find(arg => arg.startsWith("developer_instructions="))!.slice("developer_instructions=".length);
      return { rules, got: JSON.parse(value) as string, files: [Buffer.byteLength(value)] };
    }
    if (member.cli !== "gemini") return { rules, got: readFileSync(after("--append-system-prompt-file"), "utf8"), files: [] };
    const dir = join(after("--add-dir"), ".agents", "rules"), files = readdirSync(dir).sort().map(name => readFileSync(join(dir, name), "utf8"));
    const text = files.map(file => file.slice(file.indexOf("---\n\n") + 5)).join("");
    return { rules, got: text.slice(text.length - rules.length), files: files.map(file => Buffer.byteLength(file)) };
  }

  for (const cli of ["claude", "codex", "gemini"] as const) test(`${cli}: 비서·PM·팀장이 받는 글이 만든 지침과 글자까지 같다`, async () => {
    const t = await everything(cli);
    // 기억을 가득 채운 가장 긴 비서 지침.
    for (let i = 0; i < 12; i++) t.db.query("INSERT INTO owner_memories (id, text, quote, state, created_at, updated_at) VALUES (?, ?, '', 'active', 1, 1)").run(`om_${i}`, `${i}`.padEnd(50, "가"));
    const pay = (await t.orch.addMember(t.project.id, { name: "결제 연동", handle: "pay", cli })).member;
    await t.orch.pump(pay.id);
    for (const id of [t.secretary.id, t.lead.id, pay.id]) {
      const { rules, got, files } = delivered(t, id);
      expect(got).toBe(rules);
      expect(rules).not.toMatch(/\{\{[A-Z_]+\}\}/);
      // 한 인자는 1MB(ARG_MAX), Gemini 의 규칙 파일은 24,000바이트까지다.
      for (const size of files) expect(size).toBeLessThanOrEqual(GEMINI_RULE_FILE_MAX_BYTES * (t.store.requireMember(id).cli === "gemini" ? 1 : 4));
      if (process.env.IAMCEO_SHOW_SIZES) console.log(cli, t.store.requireMember(id).kind, t.store.requireMember(id).cli, Buffer.byteLength(rules), withoutNewFeatures(() => Buffer.byteLength(delivered(t, id).rules)), files);
    }
  });

  test("새 기능이 비서 지침에 더하는 글은 3KB 안이다(기억을 뺀 것)", async () => {
    const t = await everything(), size = () => Buffer.byteLength(delivered(t, t.secretary.id).rules);
    expect(size() - withoutNewFeatures(size)).toBeLessThanOrEqual(3_000);
  });
});

describe("되돌리기와 반영 카드", () => {
  /** 팀장이 한 턴에 파일을 고치고 커밋한 뒤 PM 이 반영 카드를 올렸다. */
  async function carded() {
    const t = await everything(), pay = await t.add("결제 연동", "pay"), http = await api(closers, t);
    (t.orch.checkpoints as unknown as { host: { preWaitMs?: number } }).host.preWaitMs = 60_000;
    const rest = async () => { do { if (t.runner.isBusy(pay.member.id)) await t.endTurn(pay.member); await Bun.sleep(20); } while (t.runner.isBusy(pay.member.id) || t.store.requireMember(pay.member.id).status === "working" || t.store.listPending(pay.member.id).some(d => d.wake)); await t.orch.checkpoints.idle(); };
    await rest();
    t.store.enqueue({ projectId: t.project.id, memberId: pay.member.id, kind: "instruction", text: "[총괄] 결제 연동에게\n할 일: 결제 화면을 고친다", wake: true });
    void t.orch.pump(pay.member.id);
    await until(() => t.runner.sent.some(s => s.memberId === pay.member.id && s.text.includes("결제 화면을 고친다")), "지시 전달");
    commit(pay.wt.path, { "a.txt": "고침\n", "b.txt": "새것\n" }, "결제 화면");
    await t.call(pay.member, "post", { kind: "완료", title: "마침", body: "마침" });
    await rest();
    const ask = () => t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "결제 화면이 바뀝니다" });
    expect((await ask()).isError).toBeFalsy();
    const open = () => t.store.listOpenDecisions(t.project.id);
    const json = async <T,>(response: Promise<Response>): Promise<T> => { const r = await response; if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json() as Promise<T>; };
    const press = async () => { const card = open()[0]!; await json(http("POST", `/api/decisions/${card.id}/answer`, { expectedVersion: card.updatedAt, choice: "merge" })); await serverCards(t.store).idle(); return card.id; };
    const back = async () => {
      const [item] = await json<CheckpointItem[]>(http("GET", `/api/members/${pay.member.id}/checkpoints`)), plan = await json<RestorePlan>(http("GET", `/api/checkpoints/${item!.id}/plan`));
      return { plan, result: await json<RestoreResult>(http("POST", `/api/checkpoints/${item!.id}/restore`, { id: "restore-together-1", key: plan.key })) };
    };
    return { ...t, pay, http, ask, open, json, press, back, rest };
  }

  test("카드를 올린 뒤 되돌리면 누른 카드는 반영하지 않고 PM 에게 돌아간다. 되돌리기를 취소하면 다시 올려 반영할 수 있다", async () => {
    const t = await carded(), base = head(t.work), dir = t.pay.wt.path, branch = head(dir);
    expect(t.open()).toHaveLength(1);
    const { plan, result } = await t.back();
    expect(plan.restore.map(file => file.path)).toEqual(["a.txt", "b.txt"]);
    expect(plan.committed).toBe(true);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("처음\n");
    expect(head(dir)).toBe(branch);
    // 커밋한 것을 되돌렸으므로 팀장이 깨어 정리한다. 그동안 누른 카드는 다시 열린다.
    await until(() => t.runner.isBusy(t.pay.member.id), "팀장이 정리");
    const id = await t.press();
    expect(t.store.requireDecision(id)).toMatchObject({ status: "open", change: { state: "asked" } });
    expect(head(t.work)).toBe(base);
    // 정리하지 않고 끝냈으면 커밋하지 않은 변경이 남아 반영하지 않는다.
    await t.rest();
    await t.press();
    expect(t.store.requireDecision(id).change?.state).toBe("failed");
    expect(head(t.work)).toBe(base);
    expect(t.notes(t.lead).some(note => note.wake === 1 && note.text.includes(`#${id}`))).toBe(true);
    // 되돌린 채로는 새 카드도 올리지 못한다.
    expect(await t.ask()).toMatchObject({ isError: true });
    expect(t.open()).toEqual([]);

    await t.json(t.http("POST", `/api/restores/${result.id}/undo`, { id: "undo-together-1" }));
    expect(ok(dir, "status", "--porcelain")).toBe("");
    await t.rest();
    expect((await t.ask()).isError).toBeFalsy();
    await t.press();
    await until(() => git(t.work, "merge-base", "--is-ancestor", branch, "HEAD").code === 0, "반영");
    expect(readFileSync(join(t.work, "a.txt"), "utf8")).toBe("고침\n");
  });

  test("반영한 뒤에 되돌리면 팀장의 폴더만 바뀌고 본판은 그대로다", async () => {
    const t = await carded();
    await t.press();
    await until(() => readFileSync(join(t.work, "a.txt"), "utf8") === "고침\n", "반영");
    await t.rest();
    const main = head(t.work), { plan } = await t.back();
    expect(plan.merged).toBe(true);
    expect(readFileSync(join(t.pay.wt.path, "a.txt"), "utf8")).toBe("처음\n");
    expect([head(t.work), ok(t.work, "status", "--porcelain")]).toEqual([main, ""]);
  });
});
