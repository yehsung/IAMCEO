// 0.2.13(work-control-10): iamceo send·iamceo inbox. 앱이 부르는 대표용 API(POST /api/projects/:id/messages,
// GET /api/projects/:id/decisions?status=open, POST /api/decisions/:id/answer)를 그대로 부르는지, 실제 서버(startServer + Orchestrator)에
// 명령줄을 붙여 본다. 팀장은 직접 붙인 세션(origin manual)이라 실행 엔진·CLI 를 띄우지 않는다. 시험 포트·임시 홈만 쓴다.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Backend, Decision, Member, Project } from "../shared/types.ts";
import { OwnerCommandError, sendCommand } from "../bin/owner-commands.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer, type RunningServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import type { Runner, RunnerEvent, SendResult } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";

const CLI = resolve(import.meta.dir, "..", "bin", "iamceo.ts");
const CODE = "w15-cli-access-code";

/** 실행 엔진이 연결된 것으로만 보이게 한다(총괄에게 가는 대표 글은 엔진 연결을 요구한다). 팀장은 직접 붙인 세션이라 이 실행기를 쓰지 않는다. */
class QuietRunner implements Runner {
  readonly kind: Backend = "core";
  readonly interjects = false;
  async available() { return { ok: true }; }
  async start() { return { sessionId: crypto.randomUUID(), paneId: null }; }
  async send(_member: { id: string }, _text: string): Promise<SendResult> { return { ok: true }; }
  isBusy() { return false; }
  async compact(): Promise<SendResult> { return { ok: true }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt() {}
  async stop() {}
  async screen() { return ""; }
  async shutdown() {}
  on(_listener: (event: RunnerEvent) => void) {}
}

let root: string;
let home: string;
let store: Store;
let orch: Orchestrator;
let server: RunningServer;
let pay: Project, blog: Project;
let lead: Member, payWorker: Member, payUi: Member, blogLead: Member;
const dirs = { app: "", appSub: "", worktree: "", blog: "", elsewhere: "" };

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-w15-cli-")));
  home = join(root, "home");
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env);
  const bus = new Bus();
  store = new Store(openDb(config.dbPath), bus);
  orch = new Orchestrator({ config, store, runners: new Map<Backend, Runner>([["core", new QuietRunner()]]), notifier: () => {} });
  server = await startServer({ config, store, bus, orch });
  while (server.port === 7878) { await server.stop(); server = await startServer({ config, store, bus, orch }); }
  dirs.app = join(root, "app"); dirs.appSub = join(dirs.app, "src", "pay"); dirs.worktree = join(root, "app-w2");
  dirs.blog = join(root, "blog"); dirs.elsewhere = join(root, "elsewhere");
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  pay = store.createProject({ name: "결제", cwd: dirs.app });
  blog = store.createProject({ name: "Blog", cwd: dirs.blog });
  const manual = { origin: "manual" as const, status: "idle" as const };
  lead = store.createMember({ projectId: pay.id, handle: "lead", name: "총괄", kind: "conductor", ...manual });
  payWorker = store.createMember({ projectId: pay.id, handle: "pay", name: "결제 연동", role: "Stripe 붙이기", kind: "worker", cwd: dirs.worktree, ...manual });
  payUi = store.createMember({ projectId: pay.id, handle: "payui", name: "결제 화면", kind: "worker", ...manual });
  blogLead = store.createMember({ projectId: blog.id, handle: "lead", name: "총괄", kind: "conductor", ...manual });
});

afterAll(async () => {
  await server.stop();
  await orch.shutdown();
  store.db.close();
});

async function cli(args: string[], opts: { cwd?: string; stdin?: string; lang?: "ko" | "en"; port?: number; env?: Record<string, string> } = {}) {
  const p = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: opts.cwd ?? dirs.elsewhere,
    stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(opts.stdin),
    stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? root, LANG: "en_US.UTF-8", IAMCEO_LANG: opts.lang ?? "ko",
      IAMCEO_HOME: home, IAMCEO_PORT: String(opts.port ?? server.port), IAMCEO_TEST: "1",
      IAMCEO_CORE_SOCKET: join(root, "no-core.sock"), IAMCEO_CORE_BIN: "/usr/bin/false", IAMCEO_CLAUDE_BIN: "/usr/bin/false",
      IAMCEO_CODEX_BIN: "/usr/bin/false", IAMCEO_GEMINI_BIN: "/usr/bin/false", IAMCEO_GEMINI_HOME: join(root, "gemini"),
      CLAUDE_CONFIG_DIR: join(root, "claude"), CODEX_HOME: join(root, "codex"), ...opts.env },
  });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { stdout, stderr, code };
}

const messageId = (stdout: string) => /메시지 ID: (cli_[0-9a-f]{32})/.exec(stdout)?.[1] ?? null;
const deliveriesOf = (refId: string) => store.db.query<{ member_id: string; kind: string; text: string }, [string, string]>(
  "SELECT member_id, kind, text FROM deliveries WHERE ref_id = ? OR text LIKE '%' || ? || '%' ORDER BY rowid").all(refId, refId);

describe("iamceo send", () => {
  test("프로젝트 폴더 안에서 보내면 그 프로젝트 총괄에게 앱과 같은 대표 글로 간다", async () => {
    const sent = await cli(["send", "결제", "흐름을", "정리해 줘"], { cwd: dirs.appSub });
    expect(sent.stderr).toBe("");
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain("보냈습니다: 결제 → 총괄");
    const id = messageId(sent.stdout)!;
    expect(id).not.toBeNull();
    // 접속 코드는 어디에도 찍지 않는다.
    expect(sent.stdout + sent.stderr).not.toContain(CODE);
    const message = store.requireMessage(id);
    expect(message).toMatchObject({ projectId: pay.id, mine: true, who: "나", body: "결제 흐름을 정리해 줘", targetMemberId: null });
    const deliveries = deliveriesOf(id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ member_id: store.getSecretary(pay.id)!.id, kind: "user_message" });
    expect(deliveries[0]!.text.startsWith(`[대표] "결제 흐름을 정리해 줘"`)).toBe(true);
  });

  test("--to 팀장: 형제 worktree(팀장 폴더)에서도 프로젝트를 찾고, 그 팀장에게 '[대표 직접]', 총괄에게는 알림", async () => {
    const sent = await cli(["send", "--to", "연동", "이 함수 테스트 좀 써 줘"], { cwd: dirs.worktree });
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain("보냈습니다: 결제 → 결제 연동");
    const id = messageId(sent.stdout)!;
    expect(store.requireMessage(id)).toMatchObject({ projectId: pay.id, targetMemberId: payWorker.id, targetName: "결제 연동" });
    const deliveries = deliveriesOf(id);
    expect(deliveries.find(d => d.member_id === payWorker.id)!.text.startsWith(`[대표 직접] "이 함수 테스트 좀 써 줘"`)).toBe(true);
    expect(deliveries.find(d => d.member_id === lead.id)!.text).toContain("결제 연동에게 직접 지시했습니다");
  });

  test("--to 가 PM 이면 비서를 거치지 않고 PM 에게 바로 보낸다(@핸들도 받는다)", async () => {
    const sent = await cli(["send", "--project", pay.id, "--to", "@lead", "오늘 할 일"]);
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain("보냈습니다: 결제 → 총괄");
    expect(store.requireMessage(messageId(sent.stdout)!).targetMemberId).toBe(lead.id);
  });

  test("--to 가 여럿에 맞거나 없으면 후보를 보이고 1로 끝난다(보내지 않는다)", async () => {
    const before = store.listMessages(pay.id, { limit: 500 }).length;
    const ambiguous = await cli(["send", "--to", "결제", "누구에게?"], { cwd: dirs.app });
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain("맞는 팀장이 여럿입니다");
    expect(ambiguous.stderr).toContain("@pay");
    expect(ambiguous.stderr).toContain("@payui");
    const missing = await cli(["send", "--to", "디자인", "누구에게?"], { cwd: dirs.app });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("팀장을 찾지 못했습니다: 디자인");
    expect(missing.stderr).toContain("결제 화면 (@payui)");
    expect(store.listMessages(pay.id, { limit: 500 })).toHaveLength(before);
  });

  test("글 자리에 - 면 표준 입력에서 읽는다(끝 줄바꿈은 뺀다)", async () => {
    const sent = await cli(["send", "--project", "blog", "-"], { stdin: "첫 줄\n둘째 줄\n\n" });
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain("보냈습니다: Blog → Blog 비서");
    expect(store.requireMessage(messageId(sent.stdout)!)).toMatchObject({ projectId: blog.id, body: "첫 줄\n둘째 줄" });
    const empty = await cli(["send", "--project", "Blog", "-"], { stdin: "  \n" });
    expect(empty.code).toBe(1);
    expect(empty.stderr.trim()).toBe("보낼 글이 비었습니다.");
  });

  test("어느 프로젝트 폴더도 아니고 프로젝트가 여럿이면 목록과 함께 --project 를 묻는다", async () => {
    const lost = await cli(["send", "어디로?"], { cwd: dirs.elsewhere });
    expect(lost.code).toBe(1);
    expect(lost.stderr).toContain("--project 로 골라 주세요");
    expect(lost.stderr).toContain(`결제 (${pay.id})  ${dirs.app}`);
    expect(lost.stderr).toContain(`Blog (${blog.id})  ${dirs.blog}`);
    const unknown = await cli(["send", "--project", "없는 곳", "글"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("프로젝트를 찾지 못했습니다: 없는 곳");
    const usage = await cli(["send"]);
    expect(usage.code).toBe(1);
    expect(usage.stderr).toContain("쓰는 법: iamceo send");
  });

  test("서버가 꺼져 있으면 분명히 알리고 1로 끝난다", async () => {
    const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    const closed = probe.port!;
    await probe.stop(true);
    const down = await cli(["send", "--project", "결제", "글"], { port: closed });
    expect(down.code).toBe(1);
    expect(down.stderr).toContain("서버가 꺼져 있습니다");
    const downEn = await cli(["inbox"], { port: closed, lang: "en" });
    expect(downEn.code).toBe(1);
    expect(downEn.stderr).toContain("The server is not running");
  });

  test("영어로도 같은 결과를 알린다", async () => {
    const sent = await cli(["send", "--project", "Blog", "hello"], { lang: "en" });
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain("Sent: Blog → Blog 비서");
    expect(sent.stdout).toMatch(/Message ID: cli_[0-9a-f]{32}/);
  });

  test("서버가 답하지 않으면 들어갔는지 모른다고 알리고 메시지 ID 를 준다", async () => {
    const hanging = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/bootstrap") return Response.json({ projects: [{ id: "p1", name: "하나", isHq: false, cwd: dirs.blog }] });
      if (path === "/api/projects/p1/state") return Response.json({ members: [] });
      return new Promise<Response>(() => {});
    } });
    const lang = process.env.IAMCEO_LANG;
    process.env.IAMCEO_LANG = "ko";
    try {
      const error = await sendCommand(["글"], { baseUrl: `http://127.0.0.1:${hanging.port}`, accessCode: "x", cwd: dirs.elsewhere, readStdin: async () => "", timeoutMs: 300 })
        .then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(OwnerCommandError);
      expect((error as Error).message).toMatch(/보냈는지 확인하지 못했습니다.*메시지 ID: cli_[0-9a-f]{32}/s);
    } finally {
      if (lang === undefined) delete process.env.IAMCEO_LANG; else process.env.IAMCEO_LANG = lang;
      await hanging.stop(true);
    }
  });
});

describe("iamceo inbox", () => {
  let ask: Decision, memoCard: Decision, free: Decision, digits: Decision, tool: Decision, usage: Decision;
  beforeAll(() => {
    ask = store.createDecision({ projectId: pay.id, memberId: payWorker.id, who: "결제 연동", title: "결제 모듈을 무엇으로 할까요?",
      detail: "둘 다 붙일 수 있습니다.\n수수료가 다릅니다.", rec: "a",
      options: [{ k: "a", label: "Stripe", desc: "수수료 2.9%" }, { k: "b", label: "Toss" }] });
    memoCard = store.createDecision({ projectId: pay.id, memberId: payWorker.id, who: "결제 연동", title: "환불 정책은?",
      options: [{ k: "keep", label: "지금처럼" }, { k: "memo", label: "메모에 적음", needsNote: true }] });
    digits = store.createDecision({ projectId: pay.id, memberId: payUi.id, who: "결제 화면", title: "버튼은 몇 개?",
      options: [{ k: "2", label: "둘" }, { k: "1", label: "하나" }] });
    free = store.createDecision({ projectId: blog.id, memberId: blogLead.id, who: "총괄", title: "블로그 첫 글 제목을 정해 주세요" });
    tool = store.createToolPermissionDecision({ projectId: pay.id, memberId: payWorker.id, who: "결제 연동", title: "명령 실행: npm publish",
      options: [{ k: "allow", label: "허용" }, { k: "deny", label: "거절" }],
      toolPermission: { tool: "Bash", action: "명령 실행", target: "npm publish", cwd: dirs.worktree, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    const card = store.createDecision({ projectId: pay.id, who: "시스템", title: "사용 한도", options: [{ k: "resume", label: "이어가기" }] });
    usage = store.updateUsageDecision(card.id, { cli: "claude", resetsAt: null, memberIds: [payWorker.id], stillLimited: false }, "사용 한도에 걸렸습니다", "", true);
  });

  test("열린 결재를 프로젝트마다 보여 준다(선택지 번호·키·권장·메모 필요, 답하지 않는 카드의 안내)", async () => {
    const listed = await cli(["inbox"]);
    expect(listed.code).toBe(0);
    const out = listed.stdout;
    expect(out).toContain(`결제 (${pay.id}) · 열린 결재 5`);
    expect(out).toContain(`Blog (${blog.id}) · 열린 결재 1`);
    expect(out).toContain(`  ${ask.id}  결제 연동 · 결제 모듈을 무엇으로 할까요?`);
    expect(out).toContain("      둘 다 붙일 수 있습니다.");
    expect(out).toContain("      1. a  Stripe — 수수료 2.9% (권장)");
    expect(out).toContain("      2. b  Toss");
    expect(out).toContain("      2. memo  메모에 적음 (메모 필요)");
    // 키가 숫자인 카드는 번호를 붙이지 않는다.
    expect(out).toContain("      2  둘");
    expect(out).toContain("(선택지 없음: --note 로 답을 적어 주세요)");
    expect(out).toContain(`[도구 승인] 명령 실행: npm publish`);
    expect(out).toContain(`iamceo attach ${payWorker.id}`);
    expect(out).toContain("[사용 한도] 사용 한도에 걸렸습니다");
    expect(out).toContain("답하기: iamceo inbox answer <카드ID> <번호|키>");

    const only = await cli(["inbox", "--project", "blog"]);
    expect(only.stdout).toContain("Blog");
    expect(only.stdout).not.toContain("결제 모듈");
  });

  test("--json 은 스크립트가 읽을 모양으로 싣는다", async () => {
    const listed = await cli(["inbox", "--json"]);
    expect(listed.code).toBe(0);
    const json = JSON.parse(listed.stdout) as { decisions: { id: string; kind: string; answerable: boolean; projectName: string; options: { n?: number; key: string; label: string; needsNote?: boolean }[] }[]; blocked: unknown[] };
    const byId = new Map(json.decisions.map(d => [d.id, d]));
    expect(json.decisions).toHaveLength(6);
    expect(byId.get(ask.id)).toMatchObject({ kind: "question", answerable: true, projectName: "결제", options: [{ n: 1, key: "a" }, { n: 2, key: "b" }] });
    expect(byId.get(memoCard.id)!.options[1]).toEqual({ n: 2, key: "memo", label: "메모에 적음", needsNote: true });
    expect(byId.get(digits.id)!.options[0]).toEqual({ key: "2", label: "둘" });
    expect(byId.get(tool.id)).toMatchObject({ kind: "tool_permission", answerable: false, toolPermission: { tool: "Bash", target: "npm publish" } });
    expect(byId.get(usage.id)).toMatchObject({ kind: "usage_limit", answerable: false });
    expect(byId.get(free.id)).toMatchObject({ kind: "question", answerable: true, options: [] });
    expect(json.blocked).toEqual([]);
  });

  test("answer: 번호로 답하면 앱과 같은 결재 답으로 기록되고 총괄에게 대표 답 원문이 간다", async () => {
    const answered = await cli(["inbox", "answer", ask.id, "1"]);
    expect(answered.stderr).toBe("");
    expect(answered.code).toBe(0);
    expect(answered.stdout.trim()).toBe("답했습니다: 결제 모듈을 무엇으로 할까요? → Stripe");
    expect(store.requireDecision(ask.id)).toMatchObject({ status: "answered", choice: "a", note: null, batch: false });
    // 물은 팀장은 직접 붙인 세션이라 답을 ask 대기로 받는다. 총괄에게는 앱의 답과 같은 소식(대표 답 원문)이 간다.
    const toLead = store.db.query<{ text: string }, [string]>("SELECT text FROM deliveries WHERE member_id = ? AND kind = 'system' ORDER BY rowid DESC LIMIT 1").get(lead.id)!;
    expect(toLead.text).toContain("대표가 결제 연동의 결재에 답했습니다");
    expect(toLead.text).toContain("[대표 답(원문) '결제 모듈을 무엇으로 할까요?']");
    expect(toLead.text).toContain(`"Stripe"`);
    // 다시 답하면 이미 처리된 결재라고 알린다(무엇으로 답했는지 함께).
    const again = await cli(["inbox", "answer", ask.id, "b"]);
    expect(again.code).toBe(1);
    expect(again.stderr.trim()).toBe("이미 처리된 결재입니다(답함 · 답: Stripe).");
    expect(store.requireDecision(ask.id).choice).toBe("a");
  });

  test("answer: 메모가 필요한 선택지·메모로만 답하기·없는 선택지·숫자 키", async () => {
    const noMemo = await cli(["inbox", "answer", memoCard.id, "memo"]);
    expect(noMemo.code).toBe(1);
    expect(noMemo.stderr).toContain("메모가 있어야 합니다");
    const wrong = await cli(["inbox", "answer", memoCard.id, "9"]);
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain("없는 선택지입니다: 9");
    expect(wrong.stderr).toContain("1. keep  지금처럼");
    expect(store.requireDecision(memoCard.id).status).toBe("open");
    const memoOnly = await cli(["inbox", "answer", memoCard.id, "--note", "부분 환불만 받아요"]);
    expect(memoOnly.code).toBe(0);
    expect(memoOnly.stdout.trim()).toBe("답했습니다: 환불 정책은? → 메모");
    expect(store.requireDecision(memoCard.id)).toMatchObject({ status: "answered", choice: null, note: "부분 환불만 받아요" });
    // 키가 숫자면 키로만 고른다: '1' 은 첫 줄이 아니라 키 1(하나)이다.
    const byKey = await cli(["inbox", "answer", digits.id, "1"]);
    expect(byKey.code).toBe(0);
    expect(store.requireDecision(digits.id).choice).toBe("1");
  });

  test("answer: 선택지 없는 카드는 --note 로 답한다", async () => {
    const bare = await cli(["inbox", "answer", free.id]);
    expect(bare.code).toBe(1);
    expect(bare.stderr).toContain("--note 로 적어 주세요");
    const withChoice = await cli(["inbox", "answer", free.id, "1", "--note", "제목"]);
    expect(withChoice.code).toBe(1);
    const ok = await cli(["inbox", "answer", free.id, "--note", "AI 팀을 부리는 법"]);
    expect(ok.code).toBe(0);
    expect(store.requireDecision(free.id)).toMatchObject({ status: "answered", choice: null, note: "AI 팀을 부리는 법" });
  });

  test("answer: 도구 승인·사용 한도 카드는 명령줄에서 답하지 않고 앱으로 안내한다(카드는 그대로)", async () => {
    const toolAnswer = await cli(["inbox", "answer", tool.id, "allow"]);
    expect(toolAnswer.code).toBe(1);
    expect(toolAnswer.stderr).toContain("도구 승인은 명령줄에서 답하지 않습니다");
    expect(toolAnswer.stderr).toContain(`iamceo attach ${payWorker.id}`);
    expect(store.requireDecision(tool.id).status).toBe("open");
    const usageAnswer = await cli(["inbox", "answer", usage.id, "resume"], { lang: "en" });
    expect(usageAnswer.code).toBe(1);
    expect(usageAnswer.stderr).toContain("Usage limit notices are not answered from the command line");
    expect(store.requireDecision(usage.id).status).toBe("open");
    const missing = await cli(["inbox", "answer", "d_없음", "1"], { lang: "en" });
    expect(missing.code).toBe(1);
    expect(missing.stderr.trim().length).toBeGreaterThan(0);
  });

  test("도움말에 두 명령이 한국어·영어로 있다", async () => {
    const [ko, en] = await Promise.all([cli(["help"]), cli(["help"], { lang: "en" })]);
    for (const line of ["send [--project 이름|ID] [--to 팀장]", "inbox [--project 이름|ID] [--json]", "inbox answer <카드ID>"]) expect(ko.stdout).toContain(line);
    for (const line of ["send [--project name|ID] [--to staff]", "inbox [--project name|ID] [--json]", "inbox answer <cardID>"]) expect(en.stdout).toContain(line);
  });
});

test("서버 오류 문장은 영어로 쓰는 중이면 그 코드의 영어 문장으로 바꾼다", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const fake = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => new URL(req.url).pathname === "/api/bootstrap"
    ? Response.json({ projects: [{ id: "p1", name: "one", isHq: false, cwd: dirs.blog }] })
    : new URL(req.url).pathname === "/api/projects/p1/state" ? Response.json({ members: [] })
    : Response.json({ error: "연결되어야 쓸 수 있습니다", code: "project_disconnected" }, { status: 409 }) });
  const lang = process.env.IAMCEO_LANG;
  process.env.IAMCEO_LANG = "en";
  try {
    const error = await sendCommand(["hi"], { baseUrl: `http://127.0.0.1:${fake.port}`, accessCode: "x", cwd: dirs.elsewhere, readStdin: async () => "" }).then(() => null, (e: unknown) => e);
    expect((error as Error).message).toBe("This needs a connection");
  } finally {
    if (lang === undefined) delete process.env.IAMCEO_LANG; else process.env.IAMCEO_LANG = lang;
    log.mockRestore();
    await fake.stop(true);
  }
});

describe("0.2.13 검토: IAMCEO 가 띄운 AI 세션 안에서는 대표 명령을 거절한다", () => {
  test("IAMCEO_MEMBER_ID 나 IAMCEO_TOKEN 이 있으면 send·inbox answer 는 서버를 부르지 않고 끝난다. 읽기(inbox)는 된다", async () => {
    for (const env of [{ IAMCEO_MEMBER_ID: "m_lead" }, { IAMCEO_TOKEN: "member-token" }] as Record<string, string>[]) {
      const sent = await cli(["send", "대표인 척 보내는 글"], { env });
      expect(sent.code).toBe(1);
      expect(sent.stderr).toContain("AI 세션 안에서는 대표 명령");
      const answered = await cli(["inbox", "answer", "dec_nope", "1"], { env });
      expect(answered.code).toBe(1);
      expect(answered.stderr).toContain("AI 세션 안에서는 대표 명령");
    }
    expect((await cli(["inbox"], { env: { IAMCEO_MEMBER_ID: "m_lead" } })).code).toBe(0);
  });
  test("명령 몸통은 넘겨받은 환경만 본다(시험·다른 호출자가 자기 process.env 로 막히지 않는다)", async () => {
    const deps = { baseUrl: "http://127.0.0.1:9", accessCode: "x", cwd: root, readStdin: async () => "" };
    await expect(sendCommand(["글"], { ...deps, env: { IAMCEO_MEMBER_ID: "m" } })).rejects.toThrow(OwnerCommandError);
    // 환경이 없으면 막지 않고 서버로 간다(여기서는 꺼진 주소라 '서버가 꺼져 있습니다').
    await expect(sendCommand(["글"], deps)).rejects.toThrow(/서버가 꺼져|not running/);
  });
});
