// 0.4.0(S2): 답이 없는 결재를 추천안으로 먼저 하기. 실행기는 가짜(띄울 때 providerLaunch 로 막기 훅 설정을 실제로 만든다), 저장소·펌프·도구는 진짜, git 은 임시 저장소다.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Backend, CliProvider, Member } from "../shared/types.ts";
import { handleAgentTool, listAgentTools } from "../server/agent-tools.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { stepDownBlockers } from "../server/db-v34.ts";
import { openDb } from "../server/db.ts";
import type { AskInput } from "../server/flows/member.ts";
import { ProvisionalFlows, RESTART_GRACE_MS } from "../server/flows/provisional.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { projectFlows } from "../server/project-flow.ts";
import { provisionalBook } from "../server/provisional-book.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { providerLaunch } from "../server/runner/providers.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../server/runner/types.ts";
import { ApiError, Store } from "../server/store.ts";
import { WorktreeGit } from "../server/worktrees.ts";
import { GIT_PATH } from "./fixtures/git-path.ts";

setDefaultTimeout(60_000);

class FakeRunner implements Runner {
  store!: Store;
  home = "";
  kind: Backend = "core";
  readonly interjects = false;
  readonly toolPermissionHooks = false;
  sent: { memberId: string; text: string }[] = [];
  busy = new Set<string>();
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, o: StartOpts) {
    providerLaunch(m, o, { claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo", contextHome: this.home });
    return { sessionId: m.sessionId ?? randomUUID(), paneId: `t-${m.id}-${randomUUID().slice(0, 6)}` };
  }
  sessionExists() { return true; }
  async applyConfig(): Promise<SendResult> { throw new Error("core 는 같은 대화로 다시 연다"); }
  async send(m: RunnerMember, text: string): Promise<SendResult> {
    this.sent.push({ memberId: m.id, text });
    this.busy.add(m.id);
    const dispatch = this.store.listDispatches(m.id).find(d => d.wireText === text && d.transportState === "write_started");
    return { ok: true, ...(dispatch ? { receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" as const } } : {}) };
  }
  isBusy(id: string) { return this.busy.has(id); }
  async compact(): Promise<SendResult> { return { ok: true, started: false }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt(m: RunnerMember) { setTimeout(() => this.end(m.id), 0); }
  async stop(m: RunnerMember) { this.busy.delete(m.id); }
  async screen() { return ""; }
  on(cb: (e: RunnerEvent) => void) { this.cb = cb; }
  async shutdown() {}
  end(memberId: string) { this.busy.delete(memberId); this.cb({ type: "turn_end", memberId, finalText: "", isError: false }); }
  textsTo(memberId: string) { return this.sent.filter(s => s.memberId === memberId).map(s => s.text); }
}

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const until = async (cond: () => boolean, label: string, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${label} 시간 초과`); await Bun.sleep(5); }
};
function git(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { PATH: GIT_PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

async function setup(opts: { cli?: CliProvider; workspace?: "own" | "shared"; secretary?: boolean; pmMayMerge?: boolean; flow?: boolean; turnWaitMs?: number } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-prov-home-"))), work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-prov-repo-")));
  git(work, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "시험"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]]) git(work, "config", key!, value!);
  writeFileSync(join(work, "README.md"), "# 시험\n");
  git(work, "add", "-A"); git(work, "commit", "-q", "-m", "init");
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude") }, db = openDb(config.dbPath), bus = new Bus();
  const store = new Store(db, bus, new PushEventRecorder(new PushStore(db))), runner = new FakeRunner();
  runner.store = store; runner.home = home;
  store.patchSettings({ backend: "core" });
  store.decisionGatherMs = 0;
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: GIT_PATH, IAMCEO_WORKTREE_WRITES: "1" };
  // 0.4.0: 비서가 없는 프로젝트(비서로 옮기지 못하면 이렇게 돈다)에서 총괄이 대표 글을 받는 길을 본다. 서버가 저절로 옮기지 않게 분명히 끈다.
  const orch = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 600_000, retryMs: 10, inputBusyRetryMs: 10, ...(opts.turnWaitMs !== undefined ? { mergeTurnWaitMs: opts.turnWaitMs } : {}) },
    worktreeEnv, disk: () => ({ freeBytes: 2e11, totalBytes: 1e12 }), worktreeGit: new WorktreeGit({ env: worktreeEnv }) });
  closers.push(() => { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); }, () => orch.shutdown());
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });
  const lead = await orch.startConductor(project.id);
  await orch.pump(lead.id);
  await orch.setWorktreeMode(project.id, { enabled: true, ...(opts.pmMayMerge ? { pmMayMerge: true } : {}) });
  if (opts.secretary) await orch.setSecretaryMode(project.id, { enabled: true });
  if (opts.flow !== false) await projectFlows(store).set(project.id, { provisional: true });
  const m = (await orch.addMember(project.id, { name: "결제 연동", handle: "pay", ...(opts.cli ? { cli: opts.cli } : {}), ...(opts.workspace ? { workspace: opts.workspace } : {}) })).member;
  await orch.pump(m.id);
  const flows = (orch as unknown as { provisional: ProvisionalFlows }).provisional, book = provisionalBook(store);
  const t = { home, work, config, store, bus, runner, orch, project, lead, m, flows, book,
    ask: (input: Partial<AskInput> = {}, member: Member = m) => orch.registerAsk(store.requireMember(member.id), { ...ASK, ...input }),
    call: (member: Member, name: string, args: Record<string, unknown>) => handleAgentTool(orch, store.requireMember(member.id), name, args),
    card: (id: string) => store.requireDecision(id),
    guard: () => JSON.parse(readFileSync(join(home, "run", `${m.id}.git-guard.json`), "utf8")).ctx.provisional as string | undefined,
    texts: (id = m.id) => [...runner.textsTo(id), ...store.listPending(id).map(d => d.text)].join("\n"),
    merge: async (extra: Record<string, unknown> = {}) => codeOf(() => orch.teamMerge(store.requireMember(lead.id), { member: "pay", ...extra })),
    done: async (title = "일을 마침") => { const r = await handleAgentTool(orch, store.requireMember(m.id), "post", { kind: "완료", title }); expect(r.isError).toBeUndefined(); },
    /** 턴을 끝내고 줄의 다음 글을 받게 한다. */
    next: async (part: string) => { runner.end(m.id); await until(() => runner.textsTo(m.id).some(x => x.includes(part)), part); await Bun.sleep(20); },
    idle: async () => { runner.end(m.id); await until(() => !runner.isBusy(m.id) && store.requireMember(m.id).status !== "working", "턴 끝"); await Bun.sleep(20); },
  };
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;
const codeOf = async (run: () => unknown): Promise<string> => { try { await run(); return "ok"; } catch (e) { return e instanceof ApiError ? e.code ?? "" : String(e); } };

const ASK: AskInput = {
  title: "목록 정렬 기준", detail: "최근 것을 위에 두면 새 주문을 찾기 쉽습니다.",
  options: [{ k: "new", label: "최근 순", desc: "새 주문이 위에 온다" }, { k: "name", label: "이름 순" }], rec: "new",
  provisional: { reversible: true, undo: "이 일의 커밋을 되돌립니다" },
};
const MIN = 60_000;
/** 기다리는 시간이 지난 뒤의 점검. */
const due = (t: T) => t.flows.tick(Date.now() + 31 * MIN);
async function begun(t: T, input: Partial<AskInput> = {}) {
  const { decision } = await t.ask(input);
  due(t);
  await until(() => t.card(decision.id).provisional?.state === "running", "먼저 시작");
  await until(() => !!t.book.read(decision.id)!.base, "기준 커밋");
  return decision.id;
}
const commit = (t: T, file: string, subject: string) => {
  const path = t.store.getWorktreeForMember(t.m.id)!.path;
  writeFileSync(join(path, file), `${subject}\n`); git(path, "add", "--", file); git(path, "commit", "-q", "-m", subject);
};

describe("받는 조건", () => {
  test("모두 맞으면 기다리는 중으로 올리고 도구 답에 언제 시작하는지 적는다. 앱에는 약속한 칸만 싣는다", async () => {
    const t = await setup(), before = Date.now(), { decision, text } = await t.ask();
    expect(Object.keys(decision.provisional!).sort()).toEqual(["choice", "startsAt", "state", "undo"]);
    expect(decision).toMatchObject({ status: "open", answeredAt: null, provisional: { state: "waiting", choice: "new", undo: "이 일의 커밋을 되돌립니다" } });
    expect(Date.parse(decision.provisional!.startsAt) - before).toBeGreaterThanOrEqual(30 * MIN);
    expect(text).toContain("30분 안에 답이 없으면 추천안으로 먼저 시작하라는 글을 서버가 보냅니다");
    expect(t.guard()).toBeUndefined();
    t.flows.tick();
    expect(t.card(decision.id).provisional!.state).toBe("waiting");
  });

  test("하나라도 어긋나면 카드는 평소대로 올리고 이유 한 줄을 돌려준다", async () => {
    const t = await setup();
    const option = (patch: object) => [{ ...ASK.options![0]!, ...patch }, ASK.options![1]!];
    const image = t.store.createFile({ projectId: t.project.id, who: "결제 연동", title: "화면", kind: "artifact", body: "" }).id;
    const rows: [string, Partial<AskInput>, string][] = [
      ["undo 없음", { provisional: { reversible: true } }, "undo"], ["표시 없음", { provisional: { undo: "되돌림" } }, "reversible"], ["undo 가 김", { provisional: { reversible: true, undo: "가".repeat(201) } }, "undo"],
      ["추천 없음", { rec: null }, "추천안과 그 까닭"], ["까닭 없음", { detail: " ", options: option({ desc: undefined }) }, "추천안과 그 까닭"], ["추천에 메모 필요", { options: option({ needsNote: true }) }, "메모"],
      ["제목의 위험한 말", { title: "지금 배포할지" }, "되돌리기 어려운"], ["설명의 위험한 말", { detail: "주문을 삭제합니다" }, "되돌리기 어려운"], ["다른 선택지의 위험한 말", { options: [ASK.options![0]!, { k: "b", label: "결제 붙이기" }] }, "되돌리기 어려운"],
      ["그림", { images: [{ id: "a_1", name: "a.png", path: "/tmp/a.png", size: 1, mime: "image/png", isImage: true } as never] }, "그림·시안"], ["시안 자료", { fileId: image }, "그림·시안"],
      ["항목이 모두 어긋남", { options: undefined, rec: null, items: [{ title: "배포", options: ASK.options!, rec: "new", recReason: "빠르다" }, { title: "색", options: option({ needsNote: true }), rec: "new", recReason: "보기 좋다" }] }, "먼저 해도 되는 항목"],
    ];
    for (const [name, input, why] of rows) {
      const { decision, text } = await t.ask(input);
      expect({ name, provisional: decision.provisional, status: decision.status }).toEqual({ name, provisional: undefined, status: "open" });
      expect({ name, text }).toEqual({ name, text: expect.stringMatching(new RegExp(`추천안으로 먼저 진행하는 카드로는 올리지 않았습니다\\([^]*${why}[^]*답을 기다리세요`)) });
    }
    // 되돌리는 방법에 든 '되돌리기'에는 걸리지 않는다.
    const first = (await t.ask({ provisional: { reversible: true, undo: "커밋 되돌리기, 삭제한 줄 되살리기" } })).decision;
    expect(first.provisional?.state).toBe("waiting");
    // 한 번에 하나만. 대신하는 새 카드는 된다.
    const second = await t.ask();
    expect(second.decision.provisional).toBeUndefined();
    expect(second.text).toContain(`결재 #${first.id} 가 먼저 진행 중입니다`);
    const replaced = await t.ask({ replaces: first.id });
    expect(replaced.decision.provisional?.state).toBe("waiting");
    expect(t.card(first.id)).toMatchObject({ status: "closed", provisional: { state: "ended" } });
  });

  test("밖으로 내보내기·운영·돈은 riskyItem 이 모르는 말도 거른다. 목록 결재는 카드 제목과 머리글도 본다", async () => {
    const t = await setup();
    const item = { title: "정렬", options: [{ k: "a", label: "최근 순" }, { k: "b", label: "이름 순" }], rec: "a", recReason: "찾기 쉽다" };
    for (const title of ["운영 DB 마이그레이션", "운영 서버 설정", "App Store 심사 제출", "TestFlight 올리기", "유료 요금제 전환", "안내 메일 전송", "Submit the build to App Store review", "Upgrade to the paid plan", "Run the production migration"]) {
      const one = await t.ask({ title }), list = await t.ask({ title, options: undefined, rec: null, items: [item] }), each = await t.ask({ options: undefined, rec: null, items: [{ ...item, title }] });
      const lead = await t.ask({ detail: title, options: undefined, rec: null, items: [item] });
      expect({ title, got: [one, list, each, lead].map(r => r.decision.provisional) }).toEqual({ title, got: [undefined, undefined, undefined, undefined] });
      expect(one.text).toContain("되돌리기 어려운");
      expect(list.text).toContain("되돌리기 어려운");
    }
    for (const title of ["목록 줄 간격", "Sort order of the list", "빈 화면의 안내 문구"]) {
      const { decision } = await t.ask({ title });
      expect({ title, state: decision.provisional?.state }).toEqual({ title, state: "waiting" });
      await t.orch.answerDecision(decision.id, { choice: "new" });
    }
  });

  test("공용 폴더·Codex·막기 훅 없음·서버 카드·꺼진 프로젝트는 아니다", async () => {
    const shared = await setup({ workspace: "shared" });
    expect((await shared.ask()).text).toContain("자기 작업본에서 일하는 팀장만");
    const codex = await setup({ cli: "codex" });
    expect((await codex.ask()).text).toContain("Claude 나 Gemini 팀장만");
    const t = await setup();
    const own = t.store.createDecision({ projectId: t.project.id, memberId: t.m.id, who: "시스템", title: "서버 카드", detail: "이유", options: ASK.options, rec: "new" });
    t.store.db.query("INSERT INTO server_cards (decision_id, project_id, kind, target_json, state, created_at, updated_at) VALUES (?, ?, 'draft_clear', '{}', 'asked', 1, 1)").run(own.id, t.project.id);
    const cards = (await import("../server/server-cards.ts")).serverCards(t.store) as unknown as { ids(): Set<string> };
    cards.ids().add(own.id);
    expect(t.book.offer(t.store.requireMember(t.m.id), t.card(own.id), ASK.provisional!)).toContain("서버가 만든 카드");
    rmSync(join(t.home, "run", `${t.m.id}.git-guard.json`));
    expect((await t.ask()).text).toContain("막는 장치가 이 세션에 없습니다");
    const off = await setup({ flow: false }), asked = await off.ask();
    expect(asked.decision.provisional).toBeUndefined();
    expect(asked.text).toBe(`질문 #${asked.decision.id} 등록됨. 턴을 끝내세요. 답은 다음 입력으로 옵니다`);
  });

  test("Gemini 팀장은 도구 훅 설정에 막기를 적는다", async () => {
    const t = await setup({ cli: "gemini" }), path = join(t.home, "run", `${t.m.id}.gemini`, "agy", `${t.m.id}.hook.json`);
    const before = JSON.parse(readFileSync(path, "utf8")), id = (await t.ask()).decision.id;
    expect(t.card(id).provisional?.state).toBe("waiting");
    due(t);
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after).toEqual({ ...before, gitGuard: { ...before.gitGuard, ctx: { ...before.gitGuard.ctx, provisional: id } } });
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
    await t.orch.answerDecision(id, { choice: "new" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(before);
  });
});

describe("시작과 막기", () => {
  test("때가 되면 막기를 켠 뒤 시작 글을 보낸다. 들어가면 하는 중이 되고 카드 글과 판은 한 번만 바뀐다", async () => {
    const t = await setup(), { decision } = await t.ask(), id = decision.id;
    const seen: (string | undefined)[] = [], original = t.store.enqueue.bind(t.store), enqueue = spyOn(t.store, "enqueue").mockImplementation(input => { seen.push(t.guard()); return original(input); });
    due(t);
    enqueue.mockRestore();
    expect(seen).toEqual([id]);
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
    const text = t.runner.textsTo(t.m.id).at(-1)!;
    for (const part of [`결재 #${id} '목록 정렬 기준' 에 아직 답이 없습니다. 추천안으로 먼저 진행하세요. 대표의 승인이 아닙니다.`, '추천안: "최근 순" (새 주문이 위에 온다)', "올리기(push)·배포·반영 요청은 하지 마세요", "커밋하지 않은 다른 일이 있으면 먼저 커밋하세요", "다른 일과 섞지 마세요"]) expect(text).toContain(part);
    const card = t.card(id);
    expect(card).toMatchObject({ status: "open", answeredAt: null, choice: null, detail: `${ASK.detail}\n\n답이 없어 추천안으로 먼저 진행 중입니다. 다른 답을 고르면 되돌립니다.` });
    expect(card.updatedAt > decision.updatedAt).toBe(true);
    await until(() => !!t.book.read(id)!.base, "기준 커밋");
    expect(t.book.read(id)!.base).toBe(git(t.store.getWorktreeForMember(t.m.id)!.path, "rev-parse", "HEAD"));
    commit(t, "a.txt", "정렬");
    await t.done("정렬을 마침");
    expect(t.card(id)).toMatchObject({ provisional: { state: "done" }, updatedAt: card.updatedAt, detail: card.detail });
    expect(t.texts(t.lead.id)).toContain(`[서버 확인] 결재 #${id} 의 추천안으로 먼저 한 일이고 대표의 답은 아직입니다`);
    // 답이 없는 동안에는 대표 원문이 있어도, PM 이 스스로 반영해도 되는 프로젝트여도 들어가지 않는다. 다시 띄운 세션에도 막기가 실린다.
    await t.idle();
    await t.orch.sendUserMessage(t.project.id, { text: "정렬 바꾼 것 본판에 넣어 주세요" });
    expect(await t.merge({ userQuote: "정렬 바꾼 것 본판에 넣어 주세요" })).toBe("merge_provisional_open");
    const launch = (t.orch as unknown as { worktreeLaunch(m: Member, p: unknown): { guard: { ctx: { provisional?: string } } } }).worktreeLaunch(t.store.requireMember(t.m.id), t.project);
    expect(launch.guard.ctx.provisional).toBe(id);
    expect(stepDownBlockers(t.store.db)).toEqual([]);
    due(t);
    expect(t.runner.textsTo(t.m.id).filter(x => x.includes("아직 답이 없습니다"))).toHaveLength(1);
  });

  test("대표의 승인으로 치지 않는다: 추천안의 글은 근거가 되지 않는다", async () => {
    const label = "주문 목록은 최근 순으로 바꾸고 본판에 넣는다";
    const t = await setup(), id = await begun(t, { options: [{ k: "new", label, desc: "찾기 쉽다" }, ASK.options![1]!] });
    expect((t.orch as unknown as { findQuoteSource(p: string, q: string): unknown }).findQuoteSource(t.project.id, label)).toBeNull();
    const other = t.store.createDecision({ projectId: t.project.id, memberId: t.m.id, who: "결제 연동", title: "다른 카드", options: ASK.options, group: "정렬" });
    expect(await codeOf(() => t.orch.closeDecision(t.store.requireMember(t.lead.id), { id: other.id, kind: "decided", reason: "정함", answeredDecisionId: id, sameIssue: "같은 일", followUp: { kind: "none", reason: "없음" } as never }))).toBe("decision_close_evidence_invalid");
    expect(t.card(id).answeredAt).toBeNull();
  });

  test("답과 시작이 겹치면 한쪽만 이긴다: 먼저 답하면 시작하지 않고, 아직 나가지 않은 시작 글은 거둔다", async () => {
    const t = await setup(), a = (await t.ask()).decision.id;
    await t.orch.answerDecision(a, { choice: "name" });
    due(t);
    expect(t.card(a).provisional).toBeUndefined();
    expect(t.texts()).not.toContain("추천안으로 먼저 진행하세요");
    await until(() => t.runner.isBusy(t.m.id), "답을 받음");
    // 하던 턴이 있어 시작 글이 줄에 서 있다.
    const b = (await t.ask()).decision.id;
    due(t);
    expect(t.card(b).provisional!.state).toBe("waiting");
    expect(t.guard()).toBe(b);
    expect(t.store.listPending(t.m.id).filter(d => d.text.includes("추천안으로 먼저 진행하세요"))).toHaveLength(1);
    await t.orch.answerDecision(b, { choice: "name" });
    expect(t.card(b).provisional).toBeUndefined();
    expect(t.guard()).toBeUndefined();
    await t.idle(); await until(() => t.runner.textsTo(t.m.id).some(x => x.includes(`#${b}`)), "답");
    const answers = t.runner.textsTo(t.m.id).join("\n");
    expect(answers).not.toContain("추천안으로 먼저 진행하세요");
    expect(answers).not.toContain("대표 답 바꿈");
  });

  test("때가 됐을 때 서버가 꺼져 있던 카드는 켜진 뒤 10분이 지나 시작한다", async () => {
    const t = await setup(), id = (await t.ask()).decision.id;
    const port = (t.flows as unknown as { port: ConstructorParameters<typeof ProvisionalFlows>[0] }).port, boot = Date.now() + 60 * MIN;
    const again = new ProvisionalFlows(port, boot);
    again.tick(boot);
    expect(t.card(id).provisional).toMatchObject({ state: "waiting", startsAt: new Date(boot + RESTART_GRACE_MS).toISOString() });
    again.tick(boot + RESTART_GRACE_MS - 1);
    expect(t.book.read(id)!.startId).toBeUndefined();
    expect(stepDownBlockers(t.store.db)).toEqual([{ code: "provisional_open", count: 1 }]);
    again.tick(boot + RESTART_GRACE_MS);
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
  });

  test("Mac 이 자는 동안 때가 지난 카드도 깬 뒤 10분을 더 준다. 자지 않았으면 제때 시작한다", async () => {
    const t = await setup(), id = (await t.ask()).decision.id, now = Date.now(), wake = now + 8 * 60 * MIN;
    t.flows.tick(now);
    t.flows.tick(wake); // 8시간 동안 점검이 없었다.
    expect(t.book.read(id)!.startId).toBeUndefined();
    expect(t.card(id).provisional).toMatchObject({ state: "waiting", startsAt: new Date(wake + RESTART_GRACE_MS).toISOString() });
    for (let at = wake + MIN; at < wake + RESTART_GRACE_MS; at += MIN) t.flows.tick(at);
    expect(t.book.read(id)!.startId).toBeUndefined();
    t.flows.tick(wake + RESTART_GRACE_MS);
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
  });

  test("막기를 켜지 못하면 시작하지 않고 답을 기다린다", async () => {
    const t = await setup(), id = (await t.ask()).decision.id;
    rmSync(join(t.home, "run", `${t.m.id}.git-guard.json`));
    due(t);
    expect(t.card(id).provisional!.state).toBe("held");
    expect(t.texts()).not.toContain("추천안으로 먼저 진행하세요");
  });

  test("기능을 끄면 새로 시작하지 않고, 시작한 것은 답을 받을 때까지 그대로다", async () => {
    const t = await setup(), id = (await t.ask()).decision.id;
    await projectFlows(t.store).set(t.project.id, { provisional: false });
    expect(t.card(id).provisional!.state).toBe("held");
    expect(await codeOf(() => t.orch.setProvisional(id, "start_now"))).toBe("provisional_not_available");
    await projectFlows(t.store).set(t.project.id, { provisional: true });
    t.orch.setProvisional(id, "start_now");
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
    await projectFlows(t.store).set(t.project.id, { provisional: false });
    due(t);
    expect(t.card(id).provisional!.state).toBe("running");
    expect(t.guard()).toBe(id);
  });
});

describe("답", () => {
  test("추천안 그대로면 확정하고 막기를 푼다. 메모는 새 요구로 함께 간다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t);
    commit(t, "a.txt", "정렬"); await t.done(); await t.idle();
    expect(await t.merge()).toBe("merge_provisional_open");
    await t.orch.answerDecision(id, { choice: "new", note: "주문 번호도 함께 보여 주세요" });
    expect(t.card(id)).toMatchObject({ choice: "new", provisional: { state: "confirmed" } });
    expect(t.guard()).toBeUndefined();
    await until(() => t.runner.textsTo(t.m.id).some(x => x.includes("먼저 진행한 추천안이 확정됐습니다")), "답");
    const text = t.runner.textsTo(t.m.id).at(-1)!;
    expect(text).toContain("주문 번호도 함께 보여 주세요");
    expect(text).toStartWith("[대표 답(원문)");
    await t.done(); await t.idle();
    expect(await t.merge()).toBe("ok");
  });

  test("다른 선택지면 기준점과 되돌리는 방법을 싣고, 새 답을 받은 뒤 완료로 보고할 때까지 막는다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t), base = t.book.read(id)!.base!;
    commit(t, "a.txt", "정렬");
    const offer = spyOn((t.orch as unknown as { interject: { offer(d: { id: string }): void } }).interject, "offer");
    await t.orch.answerDecision(id, { choice: "name" });
    expect(t.card(id).provisional!.state).toBe("changed");
    const answer = t.store.listPending(t.m.id).find(d => d.kind === "answer")!;
    expect(offer.mock.calls.map(c => c[0].id)).toEqual([answer.id]);
    expect(answer.text).toStartWith("[대표 답 바꿈 '목록 정렬 기준'] 대표가 답하기 전에 먼저 하던 추천안(\"최근 순\")은 대표의 답과 다릅니다.");
    for (const part of [`커밋 ${base.slice(0, 12)}`, "git revert", "git reset 이나 기록을 지우는 명령은 쓰지 않습니다", "네가 적은 되돌리는 방법: 이 일의 커밋을 되돌립니다", '"이름 순"']) expect(answer.text).toContain(part);
    // 새 답을 받기 전의 완료 보고는 앞 일의 보고다.
    await t.done("정렬을 마침");
    expect(t.guard()).toBe(id);
    await t.next("대표 답 바꿈");
    expect(t.store.getDelivery(answer.id)?.status).toBe("delivered");
    expect(t.guard()).toBe(id);
    await t.done("이름 순으로 바꿈"); await t.idle();
    expect(t.card(id).provisional!.state).toBe("changed");
    expect(t.guard()).toBeUndefined();
    expect(t.texts(t.lead.id)).toContain(`결재 #${id} 의 답에 맞춰 바로잡은 일입니다`);
    expect(await t.merge()).toBe("ok");
  });

  test("메모만 온 답은 물리쳤다고 적지 않고 팀장이 가르게 한다. 막기는 그대로다. 마친 뒤의 답은 턴에 끼우지 않는다", async () => {
    const t = await setup(), id = await begun(t);
    await t.done(); await t.idle();
    const offer = spyOn((t.orch as unknown as { interject: { offer(d: { id: string }): void } }).interject, "offer");
    await t.orch.answerDecision(id, { note: "금액이 큰 순으로요" });
    expect(t.card(id).provisional!.state).toBe("changed");
    expect(offer).not.toHaveBeenCalled();
    expect(t.guard()).toBe(id);
    await until(() => t.texts().includes("금액이 큰 순으로요"), "답");
    const text = t.texts();
    expect(text).toContain('대표가 버튼을 고르지 않고 메모로 답했습니다(먼저 하던 추천안("최근 순")). 메모가 추천안과 맞으면 되돌리지 말고 이어 가고, 다르면');
    expect(text).toContain("git revert");
    expect(text).not.toContain("대표 답 바꿈");
    expect(text).not.toContain("대표의 답과 다릅니다");
  });

  test("전하지 못한 답이 거둬지면 다시 답을 기다리고 막기도 돌아온다", async () => {
    const t = await setup(), id = await begun(t);
    await t.orch.answerDecision(id, { choice: "new" });
    expect(t.guard()).toBeUndefined();
    t.store.reopenDecision(id);
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "running" } });
    expect(t.guard()).toBe(id);
    await t.orch.answerDecision(id, { choice: "name" });
    expect(t.card(id).provisional!.state).toBe("changed");
  });

  const change = (t: T, id: string, choice: string) => t.orch.reanswerDecision(id, { expectedVersion: t.card(id).updatedAt, choice });
  const THREE: Partial<AskInput> = { options: [...ASK.options!, { k: "sum", label: "금액 순" }] };
  /** 비서가 대표의 말로 답한다(이 답만 대표가 앱에서 바꿀 수 있다). */
  const viaSecretary = async (t: T, id: string, choice: string) => {
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "목록은 말한 순서로 해 주세요" });
    await t.orch.answerDecisionAsSecretary(t.store.getSecretary(t.project.id)!, { decisionId: id, choice, sourceMessageId: said.id });
  };
  const answers = (t: T, id: string) => t.store.listDeliveriesByRef("decision", id, t.project.id).filter(d => d.kind === "answer");

  test("다른 답이 아직 줄에 있을 때 또 바꾸면 되돌리라는 말을 새 답에 다시 싣고, 새 답이 들어간 뒤의 완료만 막기를 푼다", async () => {
    const t = await setup({ secretary: true }), id = await begun(t, THREE), base = t.book.read(id)!.base!;
    await viaSecretary(t, id, "name");
    await change(t, id, "sum");
    const pending = t.store.listPending(t.m.id).filter(d => d.kind === "answer");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.text).toStartWith("[대표 답 바꿈 '목록 정렬 기준']");
    for (const part of [`커밋 ${base.slice(0, 12)}`, "git revert", '"금액 순"']) expect(pending[0]!.text).toContain(part);
    expect(t.book.read(id)!.noticeId).toBe(pending[0]!.id);
    await t.done("정렬을 마침");
    expect(t.guard()).toBe(id);
    await t.next("대표 답 바꿈");
    await t.done("금액 순으로 바꿈");
    expect(t.guard()).toBeUndefined();
    expect(t.card(id).provisional!.state).toBe("changed");
  });

  test("다른 답이 들어간 뒤 또 바꾸면 앞 글의 완료로는 풀리지 않는다", async () => {
    const t = await setup({ secretary: true }), id = await begun(t, THREE);
    await viaSecretary(t, id, "name");
    await t.next("대표 답 바꿈");
    await change(t, id, "sum");
    const last = answers(t, id).find(d => d.status !== "delivered")!;
    expect(last.text).toContain('"금액 순"');
    expect(t.book.read(id)!.noticeId).toBe(last.id);
    await t.done("이름 순으로 바꿈");
    expect(t.guard()).toBe(id);
    await t.next('"금액 순"');
    await t.done("금액 순으로 바꿈");
    expect(t.guard()).toBeUndefined();
  });

  test("바로잡아 보고한 뒤 또 다른 답이면 확정이 아니라 새로 바로잡을 일이다", async () => {
    const t = await setup({ secretary: true }), id = await begun(t, THREE);
    await viaSecretary(t, id, "name");
    await t.next("대표 답 바꿈"); await t.done("이름 순으로 바꿈"); await t.idle();
    expect(t.guard()).toBeUndefined();
    await change(t, id, "sum");
    expect(t.card(id).provisional!.state).toBe("changed");
    expect(t.guard()).toBe(id);
    await until(() => t.runner.textsTo(t.m.id).some(x => x.includes('"금액 순"')), "바꾼 답");
    await Bun.sleep(20);
    await t.done("금액 순으로 바꿈"); await t.idle();
    expect(t.guard()).toBeUndefined();
    expect(t.card(id).provisional!.state).toBe("changed");
  });

  test("바로잡아 보고한 뒤 추천안으로 돌아오면 되돌린 것을 다시 넣고 보고할 때까지 막는다", async () => {
    const t = await setup({ secretary: true }), id = await begun(t);
    await viaSecretary(t, id, "name");
    await t.next("대표 답 바꿈"); await t.done("이름 순으로 바꿈"); await t.idle();
    await change(t, id, "new");
    expect(t.card(id).provisional!.state).toBe("confirmed");
    expect(t.guard()).toBe(id);
    await until(() => t.runner.textsTo(t.m.id).some(x => x.includes("이 다시 대표의 답이 됐습니다. 이미 되돌린 것이 있으면 다시 넣고")), "돌아온 답");
    await Bun.sleep(20);
    await t.done("최근 순으로 다시 넣음");
    expect(t.guard()).toBeUndefined();
  });

  test("다른 답을 팀장이 받기 전에 추천안으로 돌아오면 그대로 확정이다", async () => {
    const t = await setup({ secretary: true }), id = await begun(t);
    await viaSecretary(t, id, "name");
    await change(t, id, "new");
    expect(t.card(id).provisional!.state).toBe("confirmed");
    expect(t.guard()).toBeUndefined();
    const text = t.store.listPending(t.m.id).find(d => d.kind === "answer")!.text;
    expect(text).toContain("먼저 진행한 추천안이 확정됐습니다");
    expect(text).not.toContain("git revert");
  });

  test("카드 글 끝의 '먼저 진행 중' 줄은 답을 받거나 닫히면 없어진다", async () => {
    const t = await setup(), id = await begun(t);
    expect(t.card(id).detail).toContain("먼저 진행 중입니다");
    await t.orch.answerDecision(id, { choice: "new" });
    expect(t.card(id).detail).toBe(ASK.detail!);
    t.store.reopenDecision(id);
    expect(t.card(id).detail).toContain("먼저 진행 중입니다");
    await t.orch.closeDecision(t.store.requireMember(t.m.id), { id, kind: "obsolete", reason: "없앰", followUp: { kind: "none", reason: "없음" } as never });
    expect(t.card(id).detail).toBe(ASK.detail!);
  });

  test("비서가 전한 추천안을 대표가 앱에서 바꾸면 바로잡게 한다", async () => {
    const t = await setup({ secretary: true }), id = await begun(t);
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "최근 순으로 해 주세요" }), secretary = t.store.getSecretary(t.project.id)!;
    await t.orch.answerDecisionAsSecretary(secretary, { decisionId: id, choice: "new", sourceMessageId: said.id });
    expect(t.card(id).provisional!.state).toBe("confirmed");
    await t.orch.reanswerDecision(id, { expectedVersion: t.card(id).updatedAt, choice: "name" });
    expect(t.card(id).provisional!.state).toBe("changed");
    expect(t.guard()).toBe(id);
    expect(t.texts()).toContain("git revert");
  });
});

describe("목록 결재", () => {
  const items = [
    { title: "정렬", options: [{ k: "a", label: "최근 순" }, { k: "b", label: "이름 순" }], rec: "a", recReason: "찾기 쉽다" },
    { title: "옛 주문 삭제", options: [{ k: "a", label: "그대로" }, { k: "b", label: "지움" }], rec: "a", recReason: "안전하다" },
    { title: "글자 크기", options: [{ k: "a", label: "14" }, { k: "b", label: "16" }], rec: "a", recReason: "지금과 같다" },
  ];
  const LIST: Partial<AskInput> = { options: undefined, rec: null, items };
  test("통과한 항목만 하고, 일부만 답하면 그 항목을 빼며, 남은 답까지 받아야 풀린다", async () => {
    const t = await setup(), id = await begun(t, LIST);
    expect(t.card(id).provisional).toMatchObject({ state: "running", choice: "", itemIds: ["1", "3"] });
    const start = t.runner.textsTo(t.m.id).at(-1)!;
    expect(start).toContain(`- 1. '정렬' → "최근 순"\n- 3. '글자 크기' → "14"`);
    expect(start).not.toContain("옛 주문 삭제");
    await t.orch.answerDecision(id, { items: [{ id: "1", choice: "a" }] });
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "running", itemIds: ["3"] } });
    expect(t.card(id).detail).toEndWith("다른 답을 고르면 되돌립니다.");
    expect(t.texts()).toContain("먼저 진행한 추천안이 확정됐습니다(항목 1)");
    await t.orch.answerDecision(id, { items: [{ id: "3", choice: "b" }] });
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "changed" } });
    expect(t.texts()).toContain("먼저 하던 항목 3은 대표의 답과 다릅니다");
    expect(t.guard()).toBe(id);
    await t.next("대표 답 바꿈");
    await t.done();
    expect(t.guard()).toBeUndefined();
  });
  test("비서가 옮긴 항목의 다른 답을 대표가 또 바꾸면 되돌리라는 말이 새 글에 남는다", async () => {
    const three = items.map(i => ({ ...i, options: [...i.options, { k: "c", label: "다른 것" }] }));
    const t = await setup({ secretary: true }), id = await begun(t, { ...LIST, items: three });
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "1번은 이름 순, 2번은 그대로, 3번은 16" });
    await t.orch.answerDecisionAsSecretary(t.store.getSecretary(t.project.id)!, { decisionId: id, sourceMessageId: said.id, items: [{ id: "1", choice: "b", quote: "1번은 이름 순" }, { id: "2", choice: "a", quote: "2번은 그대로" }, { id: "3", choice: "b", quote: "3번은 16" }] } as never);
    expect(t.card(id)).toMatchObject({ provisional: { state: "changed" } });
    await t.orch.answerDecision(id, { items: [{ id: "1", choice: "c" }] });
    const pending = t.store.listPending(t.m.id).filter(d => d.kind === "answer");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.text).toContain("먼저 하던 항목 1, 3은 대표의 답과 다릅니다");
    expect(pending[0]!.text).toContain("git revert");
    expect(t.book.read(id)!.noticeId).toBe(pending[0]!.id);
    await t.done("앞 일을 마침");
    expect(t.guard()).toBe(id);
    await t.next("대표 답 바꿈"); await t.done();
    expect(t.guard()).toBeUndefined();
  });
  test("시작하기 전에 일부만 답하면 그 항목만 빼고 시작한다", async () => {
    const t = await setup(), id = (await t.ask(LIST)).decision.id;
    await t.orch.answerDecision(id, { items: [{ id: "1", choice: "b" }] });
    expect(t.card(id).provisional).toMatchObject({ state: "waiting", itemIds: ["3"] });
    await until(() => t.runner.isBusy(t.m.id), "답을 받음"); await t.idle();
    due(t);
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
    expect(t.runner.textsTo(t.m.id).at(-1)).not.toContain("'정렬'");
  });
});

describe("닫힘", () => {
  test("답 없이 닫히면 멈추고 보고하게 하며, 보고할 때까지 막는다", async () => {
    const t = await setup(), id = await begun(t);
    await t.orch.closeDecision(t.store.requireMember(t.m.id), { id, kind: "obsolete", reason: "화면을 없애기로 함", followUp: { kind: "none", reason: "없음" } as never });
    expect(t.card(id)).toMatchObject({ status: "closed", provisional: { state: "ended" } });
    expect(t.guard()).toBe(id);
    expect(t.texts()).toContain("추천안으로 먼저 하던 일을 멈추세요");
    await t.next("먼저 하던 일을 멈추세요");
    await t.done("여기까지 했음");
    expect(t.guard()).toBeUndefined();
    expect(t.texts(t.lead.id)).toContain("남길지 되돌릴지 정해");
  });

  const close = (t: T, id: string, extra: object = {}) => t.orch.closeDecision(t.store.requireMember(t.m.id), { id, kind: "obsolete", reason: "화면을 없애기로 함", followUp: { kind: "none", reason: "없음" }, ...extra } as never);
  test("대표가 정하지 않고 닫힌 카드의 커밋은 완료 보고 뒤에도 대표 원문으로만 들어간다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t);
    commit(t, "a.txt", "정렬");
    await close(t, id);
    await t.next("먼저 하던 일을 멈추세요"); await t.done("여기까지 했음"); await t.idle();
    expect(t.guard()).toBeUndefined();
    await until(() => !!t.book.read(id)!.stop, "멈춘 커밋");
    expect(t.texts(t.lead.id)).toContain("대표 원문이나 반영 카드로만 반영합니다");
    expect(await t.merge()).toBe("merge_provisional_owner");
    commit(t, "b.txt", "다른 일");
    expect(await t.merge()).toBe("merge_provisional_owner");
    await t.orch.sendUserMessage(t.project.id, { text: "정렬 바꾸던 것은 그대로 본판에 넣어 주세요" });
    expect(await t.merge({ userQuote: "정렬 바꾸던 것은 그대로 본판에 넣어 주세요" })).toBe("ok");
    // 들어간 뒤의 새 일은 예전 규칙이다.
    commit(t, "c.txt", "새 일");
    expect(await t.merge()).toBe("ok");
  });

  test("닫힌 카드의 커밋을 되돌렸으면 PM 이 뒤의 일을 반영할 수 있다. 되돌린 것을 다시 넣으면 아니다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t), path = t.store.getWorktreeForMember(t.m.id)!.path;
    commit(t, "a.txt", "정렬");
    await close(t, id);
    await t.next("먼저 하던 일을 멈추세요"); await t.done(); await t.idle();
    await until(() => !!t.book.read(id)!.stop, "멈춘 커밋");
    git(path, "revert", "--no-edit", "HEAD");
    commit(t, "b.txt", "다른 일");
    git(path, "revert", "--no-edit", "HEAD~1");
    expect(await t.merge()).toBe("merge_provisional_owner");
    git(path, "revert", "--no-edit", "HEAD");
    expect(await t.merge()).toBe("ok");
  });

  test("대표가 정한 말로 닫힌 카드는 보고하면 예전 규칙으로 반영한다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t), quote = "목록 정렬은 최근 순으로 가면 되고 더 묻지 않아도 됩니다";
    commit(t, "a.txt", "정렬");
    await t.orch.sendUserMessage(t.project.id, { text: quote });
    await close(t, id, { kind: "decided", userQuote: quote });
    await t.next("먼저 하던 일을 멈추세요"); await t.done(); await t.idle();
    expect(await t.merge()).toBe("ok");
  });

  test("닫힌 카드를 다시 열면 막기가 돌아오고, 추천안을 고르면 풀린다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t);
    commit(t, "a.txt", "정렬");
    await close(t, id);
    await t.next("먼저 하던 일을 멈추세요"); await t.done(); await t.idle();
    expect(t.guard()).toBeUndefined();
    await t.orch.reopenDecision(id);
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "done" } });
    expect(t.guard()).toBe(id);
    expect(await t.merge()).toBe("merge_provisional_open");
    await t.orch.answerDecision(id, { choice: "new" });
    // 멈추라는 말을 들었으니 되돌렸을 수 있다. 다시 넣고 보고할 때까지 막는다.
    expect(t.card(id).provisional!.state).toBe("confirmed");
    expect(t.guard()).toBe(id);
    await until(() => t.runner.textsTo(t.m.id).some(x => x.includes("다시 대표의 답이 됐습니다")), "답"); await Bun.sleep(20);
    await t.done(); await t.idle();
    expect(await t.merge()).toBe("ok");
  });

  test("멈추라는 글이 들어가기 전에 다시 열면 그 글을 거두고 하던 일을 잇는다", async () => {
    const t = await setup(), id = await begun(t);
    await close(t, id);
    await t.orch.reopenDecision(id);
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "running" } });
    expect(t.texts()).not.toContain("먼저 하던 일을 멈추세요");
    await t.orch.answerDecision(id, { choice: "new" });
    expect(t.guard()).toBeUndefined();
  });

  test("팀장이 빠져 남은 작업본은 대표가 정한 때만 반영한다", async () => {
    const t = await setup({ pmMayMerge: true }), id = await begun(t);
    commit(t, "a.txt", "정렬");
    const wt = t.store.getWorktreeForMember(t.m.id)!;
    await t.orch.closeMember(t.m.id);
    await until(() => t.store.getWorktree(wt.id)?.state === "kept", "남은 작업본");
    expect(t.card(id)).toMatchObject({ status: "closed", provisional: { state: "ended" } });
    const lead = t.store.requireMember(t.lead.id);
    expect(await codeOf(() => t.orch.teamMerge(lead, { worktree: wt.id }))).not.toBe("ok");
    await t.orch.sendUserMessage(t.project.id, { text: "정렬 바꾸던 것은 그대로 본판에 넣어 주세요" });
    expect(await codeOf(() => t.orch.teamMerge(lead, { worktree: wt.id, userQuote: "정렬 바꾸던 것은 그대로 본판에 넣어 주세요" }))).toBe("ok");
  });

  test("프로젝트를 보관하면 끝낸다", async () => {
    const t = await setup(), id = (await t.ask()).decision.id;
    t.store.db.query("UPDATE projects SET archived = 1 WHERE id = ?").run(t.project.id);
    due(t);
    expect(t.card(id).provisional!.state).toBe("ended");
    expect(t.texts()).not.toContain("추천안으로 먼저 진행하세요");
  });
});

describe("반영 카드", () => {
  test("먼저 한 일이 정해지기 전에는 올리지 못하고, 올려 둔 카드를 눌러도 들어가지 않는다", async () => {
    // 일하는 중인 팀장의 턴이 끝나기를 기다리는 시간(운영 10초)은 여기서 보는 것이 아니다.
    const t = await setup({ turnWaitMs: 200 }), { serverCards } = await import("../server/server-cards.ts");
    const askMerge = () => t.call(t.lead, "team_merge", { member: "pay", ask: true, summary: "정렬이 바뀝니다" });
    commit(t, "a.txt", "앞의 일");
    const up = await askMerge();
    expect(up.isError).toBeFalsy();
    const merge = t.store.listDecisions(t.project.id).find(d => d.status === "open")!;
    const id = await begun(t), base = git(t.work, "rev-parse", "HEAD");
    await t.done(); await t.idle();
    await t.orch.answerDecision(merge.id, { choice: "merge" });
    await serverCards(t.store).idle();
    expect(git(t.work, "rev-parse", "HEAD")).toBe(base);
    expect(t.card(merge.id).change).toMatchObject({ state: "failed" });
    const again = await askMerge();
    expect(again).toMatchObject({ isError: true });
    expect(again.text).toContain("추천안으로 먼저 진행한 일이 아직 정해지지 않아");
    await t.orch.answerDecision(id, { choice: "new" });
    await until(() => t.runner.isBusy(t.m.id), "답을 받음");
    expect((await askMerge()).text).toContain("일하는 중");
    await t.done(); await t.idle();
    expect(await askMerge()).not.toMatchObject({ isError: true });
  });
});

describe("기다리게 하기", () => {
  test("API: hold·resume·start_now, 시작한 뒤의 hold 와 없는 카드는 거절", async () => {
    const t = await setup(), server = await startServer({ config: t.config, store: t.store, bus: t.bus, orch: t.orch, detectHosts: () => [] });
    closers.push(async () => { await server.stop(); });
    const api = async (id: string, body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/decisions/${id}/provisional`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer code" }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() as Record<string, any> };
    };
    const id = (await t.ask()).decision.id, version = t.card(id).updatedAt;
    expect(await api(id, { action: "hold" })).toMatchObject({ status: 200, body: { id, updatedAt: version, provisional: { state: "held" } } });
    due(t);
    expect(t.card(id).provisional!.state).toBe("held");
    const resumed = await api(id, { action: "resume" });
    expect(resumed.body.provisional.state).toBe("waiting");
    expect(Date.parse(resumed.body.provisional.startsAt)).toBeGreaterThan(Date.now() + 29 * MIN);
    expect((await api(id, { action: "start_now" })).status).toBe(200);
    await until(() => t.card(id).provisional?.state === "running", "먼저 시작");
    expect((await api(id, { action: "start_now" })).body.provisional.state).toBe("running");
    expect(await api(id, { action: "hold" })).toMatchObject({ status: 409, body: { code: "provisional_started" } });
    expect((await api(id, { action: "go" })).status).toBe(400);
    const plain = t.store.createDecision({ projectId: t.project.id, who: "결제 연동", title: "보통", options: ASK.options });
    expect(await api(plain.id, { action: "hold" })).toMatchObject({ status: 409, body: { code: "provisional_not_available" } });
    await t.orch.answerDecision(id, { choice: "new" });
    expect(await api(id, { action: "start_now" })).toMatchObject({ status: 409, body: { code: "decision_closed" } });
  });

  test("비서: 소식 한 구절, hold 로 세우기, 답과 함께면 거절, 깃발을 끄면 칸을 떼어 스스로 거절된다", async () => {
    const t = await setup({ secretary: true }), id = (await t.ask()).decision.id, secretary = t.store.getSecretary(t.project.id)!;
    const news = () => t.store.db.query<{ text: string }, []>("SELECT text FROM owner_digest_items WHERE kind = 'decision_opened'").all().map(r => r.text).join("\n");
    expect(news()).toContain(`결재 #${id}`);
    expect(news()).toContain("30분 안에 답이 없으면 추천안으로 먼저 시작");
    const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body: "정렬은 내가 볼 때까지 기다려" });
    const args = { decision_id: id, source_message_id: said.id };
    expect((await t.call(secretary, "decision_answer", { ...args, hold: true, choice: "new" })).isError).toBe(true);
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "waiting" } });
    expect((await t.call(secretary, "decision_answer", { ...args, hold: true })).text).toContain("대표가 답할 때까지 시작하지 않습니다");
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "held" } });
    expect((await t.call(secretary, "decision_answer", { decision_id: id, source_message_id: "msg_none", hold: true })).isError).toBe(true);
    await projectFlows(t.store).set(t.project.id, { provisional: false });
    const off = await t.call(secretary, "decision_answer", { ...args, hold: true });
    expect(off).toMatchObject({ isError: true });
    expect(t.card(id).status).toBe("open");
  });

  test("브리핑 뒤의 맞장구는 추천안으로 먼저 하는 일을 확정하지 않고, '기다려'는 결재가 여럿이어도 세운다", async () => {
    const t = await setup({ secretary: true }), id = (await t.ask()).decision.id, secretary = t.store.getSecretary(t.project.id)!;
    await t.ask({ title: "버튼 색", options: [{ k: "b", label: "파랑" }, { k: "r", label: "빨강" }], rec: "b" });
    const brief = (title: string) => {
      const said = t.store.createMessage({ projectId: t.project.id, memberId: secretary.id, who: secretary.name, kind: "알림", body: `오늘 정해 주실 건 ${title}이에요.` });
      t.store.db.query("INSERT OR REPLACE INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, message_id, created_at, updated_at) VALUES ('op_1', ?, 'briefing', '2026-12-24', '2026-12-24', 'sent', ?, ?, 1, 1)")
        .run(t.project.id, JSON.stringify({ at: 1, decide: t.store.listOpenDecisions(t.project.id).map(d => d.id) }), said.id);
    };
    const reply = async (body: string, args: Record<string, unknown>) => {
      brief("두 가지"); await Bun.sleep(2);
      const said = t.store.createMessage({ projectId: t.project.id, mine: true, who: "나", kind: "나", body });
      return (await t.call(secretary, "decision_answer", { decision_id: id, source_message_id: said.id, ...args })).isError ?? false;
    };
    for (const body of ["응", "그렇게 해 줘"]) {
      expect(await reply(body, { choice: "new" })).toBe(true);
      expect(await reply(body, { hold: true })).toBe(true);
    }
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "waiting" } });
    expect(await reply("기다려", { hold: true })).toBe(false);
    expect(t.card(id)).toMatchObject({ status: "open", provisional: { state: "held" } });
  });

  test("도구의 칸은 켠 프로젝트에만 있다", async () => {
    const t = await setup({ secretary: true }), secretary = t.store.getSecretary(t.project.id)!;
    const keys = (member: Member, name: string) => Object.keys((listAgentTools(member, t.orch).find(x => x.name === name)!.inputSchema as { properties: object }).properties);
    expect(keys(t.m, "ask")).toEqual(expect.arrayContaining(["reversible", "undo"]));
    expect(keys(secretary, "decision_answer")).toContain("hold");
    const asked = await t.call(t.m, "ask", { title: "정렬", detail: "이유", options: ASK.options, rec: "new", reversible: true, undo: "커밋을 되돌림" });
    expect(asked.text).toContain("30분 안에 답이 없으면");
    await projectFlows(t.store).set(t.project.id, { provisional: false });
    expect(keys(t.m, "ask")).not.toContain("reversible");
    expect(keys(secretary, "decision_answer")).not.toContain("hold");
    const plain = await t.call(t.m, "ask", { title: "정렬 2", detail: "이유", options: ASK.options, rec: "new", reversible: true, undo: "커밋을 되돌림" });
    expect(plain.isError).toBeUndefined();
    expect(plain.text).not.toContain("추천안");
  });
});
