// 1차 작업(서버): 폴더 신뢰 창 자동 답과 막힘의 까닭(blockedCode), 실행 엔진 상태(engine).
// 실제 core·CLI 는 쓰지 않는다. core 의 소켓 약속만 흉내 낸 가짜 서버에 실제 CoreRunner 와 Orchestrator 를 붙인다.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { CORE_VERSION, loadConfig } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator, type OrchestratorTimings } from "../server/orchestrator.ts";
import { claudeFolderTrust, codexFolderTrust, looksLikeFolderTrust } from "../server/runner/core-approval.ts";
import { CoreRunner, trustDialogLike, type CoreRunnerDeps } from "../server/runner/core.ts";
import type { CoreTerminal } from "../server/runner/core-client.ts";
import { type ApiError, Store } from "../server/store.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Bootstrap, EngineStatus, SyncSnapshot, WsEvent } from "../shared/types.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function until(what: string, check: () => boolean, tries = 300) {
  for (let i = 0; i < tries && !check(); i++) await Bun.sleep(10);
  if (!check()) throw new Error(`시간 초과: ${what}`);
}

const composer = `output\n${"─".repeat(30)}\n❯ \n${"─".repeat(30)}\n`;
const claudeTrust = (cwd: string, selected = 0) => ` Accessing workspace:\n ${cwd}\n Quick safety check: Is this a project you created or one you trust?\n ${selected === 0 ? "❯" : " "} No, exit\n ${selected === 1 ? "❯" : " "} Yes, I trust this folder\n Enter to confirm · Esc to cancel\n`;
const codexTrust = (cwd: string) => `  Folder access\n  ${cwd}\n  Trust this folder? Codex can read, edit, and run files here. Your trust decision will be saved.\n› 1. Trust and continue\n  2. Quit\n  enter continue · esc quit\n`;
/** 글자가 달라진 다음 버전의 창을 가정한 화면. 실측이 아니므로 해석기는 읽지 못해야 한다. */
const changedTrust = (cwd: string) => ` Workspace access\n ${cwd}\n Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit\n Enter to confirm · Esc to cancel\n`;

/** Claude Code 2.1.322 에서 본 창(2026-11-11). 입력 칸이 없고, 선택지 위에 설명 두 줄과 Security guide 줄이 있다. */
const claudeTrust322 = (cwd: string, question = "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.") =>
  `\n Accessing workspace:\n\n ${cwd}\n\n ${question}\n\n Claude Code'll be able to read, edit, and execute files here.\n\n Security guide\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n`;
/**
 * Claude Code 2.1.353 에서 본 창(2026-12-21 real031, tests/fixtures/cli/claude/2.1.353). 맨 위 가로줄, 제목 줄 뒤 경로, 설명 한 줄, 선택지 둘, 소문자 안내 줄.
 * noun 이 repository 면 git 작업본 안에서 띄운 판이다(경로는 작업본이 아니라 본 저장소 폴더).
 */
const claudeTrust353 = (cwd: string, noun: "folder" | "repository" = "folder", selected = 0) =>
  `\n${"─".repeat(160)}\n Trust this ${noun}?\n\n ${cwd}\n\n Files here can run code without asking. Learn more\n\n ${selected === 0 ? "❯" : " "} No, exit\n ${selected === 1 ? "❯" : " "} Yes, I trust this ${noun}\n\n enter to confirm · esc to cancel`;
/** 정상 화면: 글에 trust 와 folder·workspace 가 있어도 입력 칸이 보이면 폴더 신뢰 창이 아니다. */
const claudeBanner = ` ▐▛███▜▌   Claude Code v2.1.322\n▝▜█████▛▘  Fable 5.2 · Claude Max\n  ▘▘ ▝▝    /Users/me/workspace/trust-api\n\n${"─".repeat(30)}\n❯ \n${"─".repeat(30)}\n  ? for shortcuts\n`;
const claudeResumed = (last: string) => `❯ 폴더 신뢰 창 해석기를 고쳐 주세요\n\n⏺ ${last}\n\n${"─".repeat(30)}\n❯ \n${"─".repeat(30)}\n  ? for shortcuts\n`;
const codexBanner = `╭──────────────────────────────────────────────╮\n│ >_ OpenAI Codex (v0.166.0)                   │\n│                                              │\n│ model:     gpt-6-astra high   /model to change │\n│ directory: ~/workspace/trust-api             │\n╰──────────────────────────────────────────────╯\n\n  To get started, describe a task or try one of these commands:\n\n› Ask Codex to do anything\n\n  ? for shortcuts\n`;

interface Options { bins?: { claudeBin?: string; codexBin?: string; geminiBin?: string }; screen?: string; reported?: boolean; version?: string; timings?: Partial<OrchestratorTimings>; deps?: Partial<CoreRunnerDeps> }
async function fixture(options: Options = {}) {
  const isolated = createIsolatedRuntime();
  const config = loadConfig({ IAMCEO_HOME: isolated.paths.iamceoHome, IAMCEO_PORT: "0", IAMCEO_CORE_SOCKET: isolated.socketPath,
    IAMCEO_CORE_BIN: isolated.bins.coreBin, IAMCEO_CLAUDE_BIN: isolated.bins.claudeBin, IAMCEO_CODEX_BIN: isolated.bins.codexBin, IAMCEO_GEMINI_BIN: isolated.bins.geminiBin });
  const db = openDb(config.dbPath), bus = new Bus(), store = new Store(db, bus);
  store.patchSettings({ boardTidyHours: 0, notifyMac: true });
  const state = { screen: options.screen ?? composer, reported: options.reported ?? false, version: options.version ?? CORE_VERSION, helloFails: false };
  const keys: string[][] = [];
  const terminals = new Map<string, CoreTerminal>();
  const sockets = new Set<Socket>();
  let onKeys: ((terminal: CoreTerminal, pressed: string[]) => void) | null = null;
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk;
      while (buffer.includes("\n")) {
        const end = buffer.indexOf("\n");
        const req = JSON.parse(buffer.slice(0, end)) as { id: string; method: string; params: Record<string, any> }; buffer = buffer.slice(end + 1);
        const terminal = terminals.get(req.params.terminal);
        let result: unknown;
        switch (req.method) {
          case "hello": if (!state.helloFails) result = { generation: 1, version: state.version, methods: ["terminal.run", "terminal.list", "terminal.get", "terminal.read", "terminal.send", "terminal.interrupt", "terminal.kill", "terminal.keys"], features: [] }; break;
          case "terminal.list": result = { terminals: [...terminals.values()] }; break;
          case "terminal.run": {
            const t: CoreTerminal = { address: `t${terminals.size + 1}`, cwd: req.params.cwd, argv: req.params.argv, labels: req.params.labels, state: "live", turn: 0, ...(state.reported ? { status: { state: "idle" } } : {}) };
            terminals.set(t.address, t); result = t; break;
          }
          case "terminal.get": result = terminal; break;
          case "terminal.read": result = { text: state.screen }; break;
          case "terminal.keys": if (terminal) { keys.push(req.params.keys); onKeys?.(terminal, req.params.keys); result = { status: "blocked", turn: 0 }; } break;
          case "terminal.send": result = { started: false, turn: terminal?.turn ?? 0 }; break;
          case "terminal.kill": if (terminal) { terminal.state = "finished"; result = terminal; } break;
        }
        socket.write(JSON.stringify(result === undefined ? { jsonrpc: "2.0", id: req.id, error: { message: "missing", data: { kind: "not_found" } } } : { jsonrpc: "2.0", id: req.id, result }) + "\n");
      }
    });
  });
  await new Promise<void>(resolve => server.listen(isolated.socketPath, resolve));
  const running: Orchestrator[] = [];
  /** 같은 DB·같은 엔진에 서버 한 벌(실행기와 조율기)을 붙인다. 알림은 벌마다 따로 모은다. */
  function boot() {
    const runner = new CoreRunner({ ...isolated.runnerOptions(isolated.providerHomes), ...options.bins }, { recoveryStore: store, pollMs: 20, rpcTimeoutMs: 500, sendTimeoutMs: 500, ...options.deps });
    const notices: { title: string; body: string }[] = [];
    const orch = new Orchestrator({ config, store, runners: new Map([["core", runner]]), notifier: (title, body) => { notices.push({ title, body }); },
      // 막힘 알림은 막힘이 이어진 뒤에 나간다(운영 5초). 여기서는 짧게 두고 알림을 기다린다.
      // 자동 신뢰는 창을 처음 본 뒤 기다렸다 누른다(운영 1초). 여기서는 짧게 둔다: 기다림 자체는 따로 시험한다.
      timings: { tickMs: 60_000, healthMs: 60_000, retryMs: 5, blockedNoticeMs: 30, autoTrustSettleMs: 50, ...options.timings } });
    running.push(orch);
    const supervise = () => (orch as unknown as { coreSupervisor: { tick(): Promise<void> } }).coreSupervisor.tick();
    return { orch, runner, notices, supervise };
  }
  const first = boot();
  const events: WsEvent[] = [];
  const unsubscribe = bus.subscribe(event => { events.push(event); });
  cleanups.push(async () => {
    unsubscribe();
    for (const orch of running.splice(0)) await orch.shutdown();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close(); await isolated.stop();
  });
  /** 서버를 다시 띄운다: 앞의 한 벌을 내리고, 터미널은 엔진에 그대로 둔 채 새 한 벌이 명부를 복구한다. */
  async function restart() {
    for (const orch of running.splice(0)) await orch.shutdown();
    const next = boot();
    await next.orch.recover();
    await next.supervise();
    return next;
  }
  return { isolated, config, db, bus, store, ...first, state, keys, terminals, events, restart, cwd: isolated.paths.work,
    onKeys(fn: typeof onKeys) { onKeys = fn; } };
}

/** '신뢰'를 누르면 CLI 가 넘어가 준비를 알리는 것까지 흉내 낸다. */
function proceedOnEnter(f: Awaited<ReturnType<typeof fixture>>) {
  f.onKeys((terminal, pressed) => { if (pressed.at(-1) === "enter") { f.state.screen = composer; terminal.status = { state: "idle" }; } });
}

describe("폴더 신뢰 창", () => {
  for (const cli of ["claude", "codex"] as const) test(`${cli}: 프로젝트를 만들 때 신뢰한다고 답했으면, 정확히 알아본 창에서 '신뢰'를 고른다`, async () => {
    const f = await fixture();
    f.state.screen = cli === "claude" ? claudeTrust(f.cwd) : codexTrust(f.cwd);
    proceedOnEnter(f);
    const project = await f.orch.createProject({ name: "신뢰한 폴더", cwd: f.cwd, trustFolder: true, chiefCli: cli });
    const member = await f.orch.createMember(project.id, { name: "결제 연동", cli });
    await until("신뢰 선택", () => f.keys.length === 1);
    // Claude 는 '아니오'가 먼저 골라져 있어 한 칸 내려 확정하고, Codex 는 첫 줄이 '신뢰'라 바로 확정한다.
    expect(f.keys).toEqual([cli === "claude" ? ["down", "enter"] : ["enter"]]);
    await until("준비", () => f.store.requireMember(member.id).status !== "blocked");
    const picked = cli === "claude" ? "Yes, I trust this folder" : "Trust and continue";
    expect(f.store.listActivity(member.id).map(a => a.text)).toContainEqual(expect.stringContaining(`폴더 신뢰 확인 창에서 '${picked}' 을 골랐습니다`));
    expect(f.store.requireMember(member.id).blockedCode).toBeUndefined();
    // 스스로 답한 창을 두고 대표에게 승인 대기라고 알리지 않는다.
    expect(f.notices).toEqual([]);
    await Bun.sleep(80);
    expect(f.keys).toHaveLength(1);
  });

  test("신뢰한다고 답한 적 없는 프로젝트의 창은 누르지 않고 대표에게 묻는다", async () => {
    const f = await fixture({ screen: "" });
    f.state.screen = claudeTrust(f.cwd);
    const project = await f.orch.createProject({ name: "묻지 않은 폴더", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("막힘", () => f.store.requireMember(member.id).blockedReason === "setup");
    await until("알림", () => f.notices.length > 0);
    expect(f.keys).toEqual([]);
    expect(f.store.requireMember(member.id)).toMatchObject({ status: "blocked", blockedReason: "setup" });
    expect(f.store.requireMember(member.id).blockedCode).toBeUndefined();
    expect(f.notices[0]!.title).toContain("승인 대기");
    // 대표가 결재함에서 답하는 기존 길은 그대로다.
    const prompt = await f.orch.memberApproval(member.id);
    expect(prompt?.options.map(o => o.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    await f.orch.answerApproval(member.id, { fingerprint: prompt!.fingerprint, option: 2 });
    expect(f.keys).toEqual([["down", "enter"]]);
  });

  test("신뢰한 폴더라도 다른 폴더의 창이나 글자가 달라진 창은 누르지 않고, 터미널에서 답하라고 알린다", async () => {
    for (const screen of [(cwd: string) => claudeTrust(`${cwd}/other`), changedTrust, (cwd: string) => claudeTrust(cwd).replace("Yes, I trust this folder", "Yes, trust and remember")]) {
      const f = await fixture();
      f.state.screen = screen(f.cwd);
      const project = await f.orch.createProject({ name: "신뢰한 폴더", cwd: f.cwd, trustFolder: true });
      const member = await f.orch.createMember(project.id, { name: "결제 연동" });
      await until("막힘의 까닭", () => f.store.requireMember(member.id).blockedCode === "trust_dialog_unrecognized");
      const blocked = f.store.requireMember(member.id);
      // 승인 창으로 단정하지 않는다: 사유는 그대로 '확인 불가'이고, 까닭만 따로 싣는다.
      expect(blocked).toMatchObject({ status: "blocked", blockedReason: "status_unknown", blockedCode: "trust_dialog_unrecognized" });
      expect(f.store.projectState(project.id).members.find(m => m.id === member.id)?.blockedCode).toBe("trust_dialog_unrecognized");
      await until("알림", () => f.notices.some(n => n.title.includes("확인 필요")));
      expect(f.notices.find(n => n.title.includes("확인 필요"))!.body).toBe("폴더 신뢰 확인 창을 읽지 못했습니다. 터미널을 열어 직접 답해 주세요");
      expect(await f.orch.memberApproval(member.id)).toBeNull();
      await Bun.sleep(60);
      expect(f.keys).toEqual([]);
      // 대표가 터미널에서 풀면 막힘과 까닭이 같이 사라진다.
      f.state.screen = composer;
      f.terminals.get(blocked.paneId!)!.status = { state: "idle" };
      await until("풀림", () => f.store.requireMember(member.id).status !== "blocked");
      expect(f.store.requireMember(member.id).blockedCode).toBeUndefined();
    }
  });

  test("폴더가 바뀐 프로젝트는 예전 답으로 누르지 않는다", async () => {
    const f = await fixture();
    const project = await f.orch.createProject({ name: "옮긴 폴더", cwd: f.cwd, trustFolder: true });
    expect(f.store.projectFolderTrusted(project.id, f.cwd)).toBe(true);
    expect(f.store.projectFolderTrusted(project.id, f.isolated.paths.home)).toBe(false);
    f.store.patchProject(project.id, { cwd: f.isolated.paths.home });
    f.state.screen = claudeTrust(f.isolated.paths.home);
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("막힘", () => f.store.requireMember(member.id).blockedReason === "setup");
    await Bun.sleep(60);
    expect(f.keys).toEqual([]);
  });

  test("안내용 감지는 넓게 보되 선택지를 만들지 않는다", () => {
    const cwd = "/tmp/project";
    const unknownMenu = "Do you trust the contents of this directory?\n ❯ 1. Yes\n   2. No";
    for (const screen of [claudeTrust(cwd), claudeTrust(cwd, 1), claudeTrust322(cwd), codexTrust(cwd), changedTrust(cwd), claudeTrust(`${cwd}/other`), `\x1b[1m${claudeTrust(cwd)}`, unknownMenu, ` │ Do you trust the files in this folder? │\n │ ❯ 1. Yes │\n │   2. No  │`]) {
      expect([screen, looksLikeFolderTrust(screen)]).toEqual([screen, true]);
      for (const cli of ["claude", "codex"] as const) expect([cli, screen, trustDialogLike(screen, cli)]).toEqual([cli, screen, true]);
    }
    for (const screen of ["", composer, "Loading…", " Bash command\n rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel", "Select login method:\n ❯ 1. Claude account\n   2. API key",
      // 고르는 줄이 없으면 창이 아니다: 글만으로는 배너·대화와 구분되지 않는다.
      "Do you trust the contents of this directory?\n  1. Yes\n  2. No"]) {
      expect([screen, looksLikeFolderTrust(screen)]).toEqual([screen, false]);
    }
    // 누르는 쪽은 예전처럼 엄격하다.
    expect(claudeFolderTrust(changedTrust(cwd), cwd)).toBeNull();
    expect(codexFolderTrust(changedTrust(cwd), cwd)).toBeNull();
    expect(claudeFolderTrust(claudeTrust(`${cwd}/other`), cwd)).toBeNull();
    expect(claudeFolderTrust(claudeTrust(cwd), cwd)?.prompt.options.map(o => [o.n, o.label, o.reject])).toEqual([[1, "No, exit", true], [2, "Yes, I trust this folder", false]]);
  });

  test("입력 칸이 보이는 정상 화면은 글에 trust 가 있어도 폴더 신뢰 창으로 보지 않는다", () => {
    // 리뷰가 든 세 가지: Codex 시작 배너의 directory 줄, 경로에 trust 가 든 Claude 배너, 다시 그려진 대화의 끝줄.
    expect(trustDialogLike(codexBanner, "codex")).toBe(false);
    expect(trustDialogLike(claudeBanner, "claude")).toBe(false);
    for (const last of ["I updated the folder trust dialog parser", "This is a zero-trust project", "I trust these files"]) {
      expect([last, trustDialogLike(claudeResumed(last), "claude")]).toEqual([last, false]);
      expect([last, trustDialogLike(`› fix the parser\n\n• ${last}\n\n› Ask Codex to do anything\n\n  ? for shortcuts\n`, "codex")]).toEqual([last, false]);
    }
    // 입력 칸이 그려지기 전의 같은 글도, 고르는 줄이 없으니 창이 아니다.
    for (const screen of [codexBanner.split("\n› ")[0]!, claudeBanner.split("\n─")[0]!, "⏺ I updated the folder trust dialog parser", "❯ 폴더 신뢰 창을 고쳐 주세요 (folder trust dialog)"]) {
      expect([screen, looksLikeFolderTrust(screen)]).toEqual([screen, false]);
    }
    // 고르는 줄은 화면 끝에 있어야 한다: 한참 위의 대화 줄은 선택지가 아니다.
    expect(looksLikeFolderTrust(`⏺ the folder trust dialog\n❯ 다음 지시\n${Array.from({ length: 12 }, (_, i) => `⏺ 결과 ${i}`).join("\n")}`)).toBe(false);
    // 실제 창에는 입력 칸이 없어 그대로 창으로 읽힌다.
    expect(trustDialogLike(claudeTrust322("/tmp/project"), "claude")).toBe(true);
    expect(trustDialogLike(codexTrust("/tmp/project"), "codex")).toBe(true);
  });

  test("Claude Code 2.1.322 의 창(설명 두 줄과 Security guide 줄 포함)을 정확 해석기가 읽는다", () => {
    const cwd = "/Users/me/work/new-project";
    const read = claudeFolderTrust(claudeTrust322(cwd), cwd);
    expect(read?.selected).toBe(0);
    expect(read?.prompt).toMatchObject({ title: "폴더 신뢰 확인", body: expect.stringContaining(`${cwd}\n`), question: "Is this a project you created or one you trust?" });
    expect(read?.prompt.options.map(o => [o.n, o.label, o.reject])).toEqual([[1, "No, exit", true], [2, "Yes, I trust this folder", false]]);
    // 좁은 칸에서 긴 질문이 여러 줄로 접혀도 같다.
    const wrapped = claudeTrust322(cwd, "Quick safety check: Is this a project you created or one you trust? (Like your own code, a\n well-known open source project, or work from your team). If not, take a moment to review what's in\n this folder first.");
    expect(claudeFolderTrust(wrapped, cwd)?.prompt.options.map(o => o.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    // 다른 폴더의 창, 선택지가 달라진 창은 여전히 읽지 않는다.
    expect(claudeFolderTrust(claudeTrust322(`${cwd}/other`), cwd)).toBeNull();
    expect(claudeFolderTrust(claudeTrust322(cwd).replace("Yes, I trust this folder", "Yes, trust and remember"), cwd)).toBeNull();
  });

  test("Claude Code 2.1.353 의 창(folder·repository 판)을 정확 해석기가 읽는다: 경로 한 줄 일치·선택지 둘이 붙고 하나만 골라짐·안내 줄 일치·ESC 면 null", () => {
    const project = "/Users/me/work/new-project", worktree = `${project}/.worktrees/pay`;
    // 본판 총괄: 'Trust this folder?' 판.
    const folder = claudeFolderTrust(claudeTrust353(project), project);
    expect(folder).toMatchObject({ selected: 0, path: project, prompt: { title: "폴더 신뢰 확인", body: `${project}\n이 폴더에서 AI가 파일을 읽고 고치고 실행할 수 있게 됩니다`, question: "Trust this folder?" } });
    expect(folder?.prompt.options.map(o => [o.n, o.label, o.reject])).toEqual([[1, "No, exit", true], [2, "Yes, I trust this folder", false]]);
    expect(claudeFolderTrust(claudeTrust353(project, "folder", 1), project)?.selected).toBe(1);
    // 작업본 팀장: 'Trust this repository?' 판의 경로는 본 저장소 폴더다. 받아들일 경로에 그 폴더가 있을 때만 읽고, 본문은 창에 보인 경로다.
    const repo = claudeTrust353(project, "repository");
    expect(claudeFolderTrust(repo, worktree)).toBeNull();
    const read = claudeFolderTrust(repo, [worktree, project]);
    expect(read).toMatchObject({ selected: 0, path: project, prompt: { body: expect.stringMatching(new RegExp(`^${project}\\n`)), question: "Trust this repository?" } });
    expect(read?.prompt.options.map(o => [o.n, o.label, o.reject])).toEqual([[1, "No, exit", true], [2, "Yes, I trust this repository", false]]);
    // 다른 폴더·접두만 같은 폴더·두 줄로 접힌 경로는 읽지 않는다.
    for (const other of [`${project}/other`, project.slice(0, -1), "/Users/me/work"]) expect(claudeFolderTrust(claudeTrust353(other), project)).toBeNull();
    expect(claudeFolderTrust(claudeTrust353(project).replace(` ${project}\n`, ` ${project.slice(0, 10)}\n${project.slice(10)}\n`), project)).toBeNull();
    // 모양이 어긋나면 읽지 않는다: 제목과 선택지의 낱말이 다름, 선택지가 떨어짐·둘 다 골라짐·하나도 안 골라짐, 설명과 선택지 사이에 다른 줄,
    // 안내 줄이 다름(옛 판의 대문자 포함)·아래에 다른 줄, 설명 줄이 없음, ESC 가 든 화면.
    const base = claudeTrust353(project);
    for (const broken of [
      base.replace("Yes, I trust this folder", "Yes, I trust this repository"),
      claudeTrust353(project, "repository").replace("Yes, I trust this repository", "Yes, I trust this folder"),
      base.replace("   Yes, I trust this folder", "\n   Yes, I trust this folder"),
      base.replace("   Yes, I trust this folder", " ❯ Yes, I trust this folder"),
      base.replace(" ❯ No, exit", "   No, exit"),
      base.replace("Learn more\n", "Learn more\n Security guide\n"),
      base.replace("enter to confirm · esc to cancel", "Enter to confirm · Esc to cancel"),
      `${base}\n extra row`,
      base.replace(" Files here can run code without asking. Learn more\n", ""),
      base.replace("Yes, I trust this folder", "Yes, trust and remember"),
      `\x1b[1m${base}`,
    ]) expect([broken, claudeFolderTrust(broken, project)]).toEqual([broken, null]);
    // 다시 그린 창이 위에 남았으면 맨 아래 창을 읽는다.
    expect(claudeFolderTrust(`${claudeTrust353("/elsewhere")}\n${base}`, project)?.path).toBe(project);
    // 안내용 감지는 두 판 모두 폴더 신뢰 창으로 본다(입력 칸이 없다).
    for (const screen of [base, repo]) {
      expect(looksLikeFolderTrust(screen)).toBe(true);
      expect(trustDialogLike(screen, "claude")).toBe(true);
    }
  });

  test("Claude Code 2.1.353 의 'Trust this folder?' 창에서도 신뢰한 폴더면 '신뢰'를 고른다", async () => {
    const f = await fixture();
    f.state.screen = claudeTrust353(f.cwd);
    proceedOnEnter(f);
    const project = await f.orch.createProject({ name: "신뢰한 폴더", cwd: f.cwd, trustFolder: true });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("신뢰 선택", () => f.keys.length === 1);
    expect(f.keys).toEqual([["down", "enter"]]);
    await until("준비", () => f.store.requireMember(member.id).status !== "blocked");
    expect(f.store.listActivity(member.id).map(a => a.text)).toContainEqual(expect.stringContaining("'Yes, I trust this folder' 을 골랐습니다"));
    expect(f.notices).toEqual([]);
  });

  /** 작업본 팀장 꼴: 잠든 팀장의 cwd 를 <프로젝트>/.worktrees/pay 로 옮기고(record 면 그 경로의 작업본 기록 active 를 남긴다) 깨운다. 창은 프로젝트 폴더를 보이는 repository 판. */
  async function worktreeLead(f: Awaited<ReturnType<typeof fixture>>, trusted: boolean, record: boolean) {
    f.state.reported = true;
    const project = await f.orch.createProject({ name: "작업본 프로젝트", cwd: f.cwd, ...(trusted ? { trustFolder: true } : {}) });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("첫 준비", () => f.store.requireMember(member.id).status === "idle");
    await f.orch.sleepMember(member.id, { force: true });
    const path = join(f.cwd, ".worktrees", "pay");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, ".git"), "gitdir: /nowhere\n");
    f.store.patchMember(member.id, { cwd: path });
    if (record) f.store.createWorktree({ id: "wt_trust", projectId: project.id, memberId: member.id, memberName: member.name, handle: "pay", dir: "pay", path,
      branch: "iamceo/pay", baseRef: "main", baseSha: "0".repeat(40), state: "active", setup: null });
    f.state.reported = false;
    f.state.screen = composer;
    proceedOnEnter(f);
    const keysBefore = f.keys.length;
    await f.orch.resumeMember(member.id);
    // 실제 CLI 처럼 띄운 뒤에 창을 그린다.
    f.state.screen = claudeTrust353(f.cwd, "repository");
    return { project, member: f.store.requireMember(member.id), path, keysBefore };
  }

  test("12-21 실측: 작업본 팀장(기록 있음)의 'Trust this repository?' 창(경로는 프로젝트 폴더)도 신뢰한 프로젝트면 '신뢰'를 고른다", async () => {
    const f = await fixture();
    const { member, keysBefore } = await worktreeLead(f, true, true);
    await until("신뢰 선택", () => f.keys.length === keysBefore + 1);
    expect(f.keys.at(-1)).toEqual(["down", "enter"]);
    await until("준비", () => f.store.requireMember(member.id).status !== "blocked");
    expect(f.store.listActivity(member.id).map(a => a.text)).toContainEqual(expect.stringContaining("'Yes, I trust this repository' 을 골랐습니다"));
    expect(f.notices.filter(n => n.title.includes("승인 대기") || n.title.includes("확인 필요"))).toEqual([]);
  });

  test("12-21 실측: 신뢰하지 않은 프로젝트의 작업본 팀장에게는 결재 카드(창에 보인 프로젝트 폴더)를 띄우고 누르지 않는다. 기록 없는 .worktrees/* 의 창은 읽지 않고 터미널에서 답하라고 알린다", async () => {
    const f = await fixture();
    const { member, keysBefore } = await worktreeLead(f, false, true);
    await until("막힘", () => f.store.requireMember(member.id).blockedReason === "setup");
    expect(f.store.requireMember(member.id).statusObservation?.error).toMatchObject({ code: "folder_trust", note: `폴더 신뢰 확인 창에서 멈췄습니다: ${f.cwd}` });
    const prompt = await f.orch.memberApproval(member.id);
    expect(prompt).toMatchObject({ body: `${f.cwd}\n이 폴더에서 AI가 파일을 읽고 고치고 실행할 수 있게 됩니다`, question: "Trust this repository?" });
    expect(prompt?.options.map(o => o.label)).toEqual(["No, exit", "Yes, I trust this repository"]);
    await until("알림", () => f.notices.some(n => n.title.includes("승인 대기")));
    await Bun.sleep(60);
    expect(f.keys).toHaveLength(keysBefore);
    // 대표가 결재함에서 '신뢰'를 고르면 누른다.
    await f.orch.answerApproval(member.id, { fingerprint: prompt!.fingerprint, option: 2 });
    expect(f.keys.at(-1)).toEqual(["down", "enter"]);

    const g = await fixture();
    const stranger = await worktreeLead(g, true, false);
    await until("까닭", () => g.store.requireMember(stranger.member.id).blockedCode === "trust_dialog_unrecognized");
    expect(await g.orch.memberApproval(stranger.member.id)).toBeNull();
    await Bun.sleep(60);
    expect(g.keys).toHaveLength(stranger.keysBefore);
  });

  test("12-21 실측(trust031): 막 그린 창은 키를 버린다 — 창을 처음 본 뒤 autoTrustSettleMs 가 지나기 전에는 누르지 않고, 관측이 거듭돼도 한 번만 누른다", async () => {
    const f = await fixture({ timings: { autoTrustSettleMs: 400 } });
    f.state.screen = claudeTrust353(f.cwd);
    proceedOnEnter(f);
    const project = await f.orch.createProject({ name: "신뢰한 폴더", cwd: f.cwd, trustFolder: true });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("막힘", () => f.store.requireMember(member.id).blockedReason === "setup");
    const seen = Date.now();
    // 관측(20ms)마다 자동 답이 불려도 기다리는 동안은 누르지 않는다.
    await Bun.sleep(200);
    expect(f.keys).toEqual([]);
    await until("신뢰 선택", () => f.keys.length === 1);
    expect(Date.now() - seen).toBeGreaterThanOrEqual(300);
    expect(f.keys).toEqual([["down", "enter"]]);
    await until("준비", () => f.store.requireMember(member.id).status !== "blocked");
    await Bun.sleep(80);
    expect(f.keys).toHaveLength(1);
    expect(f.store.listActivity(member.id).filter(a => a.textCode === "activity.trust_auto")).toHaveLength(1);
    expect(f.notices).toEqual([]);
  });

  test("12-21 실측(trust031): 자동 답을 누른 뒤에도 창이 닫히지 않으면(키가 버려짐) 답한 것으로 치지 않고 대표에게 승인 대기로 알린다", async () => {
    const f = await fixture({ timings: { autoTrustSettleMs: 30, autoTrustVerifyMs: 300 } });
    // 키를 보내도 화면이 그대로인 CLI(proceedOnEnter 없음): 실측에서 막 그린 창이 down·enter 를 버렸다.
    f.state.screen = claudeTrust353(f.cwd);
    const project = await f.orch.createProject({ name: "신뢰한 폴더", cwd: f.cwd, trustFolder: true });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("누름", () => f.keys.length === 1);
    expect(f.notices).toEqual([]);
    await until("알림", () => f.notices.some(n => n.title.includes("승인 대기")), 600);
    // 같은 창을 다시 누르지는 않는다(한 번 보낸 답은 되풀이하지 않는다).
    expect(f.keys).toEqual([["down", "enter"]]);
    expect(f.store.requireMember(member.id)).toMatchObject({ status: "blocked", blockedReason: "setup" });
    // 창이 글자까지 그대로면 키가 버려진 것이다: 결재 카드가 다시 보여 대표가 답할 수 있다.
    const card = await f.orch.memberApproval(member.id);
    expect(card?.options.map(o => o.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    proceedOnEnter(f);
    await f.orch.answerApproval(member.id, { fingerprint: card!.fingerprint, option: 2 });
    expect(f.keys).toEqual([["down", "enter"], ["down", "enter"]]);
    await until("준비", () => f.store.requireMember(member.id).status !== "blocked");
  });

  test("Claude Code 2.1.322 의 창에서도 신뢰한 폴더면 '신뢰'를 고른다", async () => {
    const f = await fixture();
    f.state.screen = claudeTrust322(f.cwd);
    proceedOnEnter(f);
    const project = await f.orch.createProject({ name: "신뢰한 폴더", cwd: f.cwd, trustFolder: true });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("신뢰 선택", () => f.keys.length === 1);
    expect(f.keys).toEqual([["down", "enter"]]);
    await until("준비", () => f.store.requireMember(member.id).status !== "blocked");
    expect(f.notices).toEqual([]);
  });

  test("막 띄운 정상 화면에 trust 라는 글이 있어도 폴더 신뢰 안내를 내지 않고, 오래 준비를 못 알리면 '시작 지연'으로 알린다", async () => {
    const f = await fixture({ screen: claudeBanner, deps: { startNotReadyMs: 80 } });
    const project = await f.orch.createProject({ name: "trust-api", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("첫 관측", () => f.store.requireMember(member.id).status === "blocked");
    expect(f.store.requireMember(member.id).blockedCode).not.toBe("trust_dialog_unrecognized");
    await until("막힘의 까닭", () => f.store.requireMember(member.id).blockedCode === "start_not_ready");
    await until("알림", () => f.notices.some(n => n.title.includes("시작 지연")));
    await Bun.sleep(60);
    expect(f.notices.filter(n => n.title.includes("확인 필요") || n.body.includes("폴더 신뢰"))).toEqual([]);
    expect(f.store.listActivity(member.id).map(a => a.text).filter(text => text.includes("폴더 신뢰"))).toEqual([]);
  });

  test("시작 지연: 이 Mac 에 그 CLI 의 로그인 기록이 없으면 로그인을 권한다. 기록이 있거나 모르면 예전 글이고, 코드는 늘 start_not_ready 다", async () => {
    for (const login of ["no", "yes", "unknown"] as const) {
      const asked: string[] = [];
      const f = await fixture({ screen: "Select login method:\n ❯ 1. Claude account with subscription\n", deps: { startNotReadyMs: 80, loginState: provider => { asked.push(provider); return login; } } });
      const project = await f.orch.createProject({ name: "첫 프로젝트", cwd: f.cwd });
      const member = await f.orch.createMember(project.id, { name: "결제 연동" });
      await until("막힘의 까닭", () => f.store.requireMember(member.id).blockedCode === "start_not_ready");
      await until("알림", () => f.notices.some(n => /시작 지연|확인 필요/.test(n.title)));
      const note = f.store.requireMember(member.id).statusObservation?.error;
      if (login === "no") expect(note).toEqual({ code: "start_not_ready", note: ERROR_CODES.observation_start_login.ko });
      else expect(note?.note).not.toBe(ERROR_CODES.observation_start_login.ko);
      expect(f.notices.some(n => n.body.includes("로그인"))).toBe(login === "no");
      // 로그인하지 않았으면 다시 열어 보지 않고 바로 알린다. 관측할 때마다 로그인 기록을 다시 읽지도 않는다.
      if (login === "no") expect({ asked, notices: f.notices.filter(n => n.body.includes("로그인")).length }).toEqual({ asked: ["claude"], notices: 1 });
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    }
  });
});

describe("AI CLI 를 찾지 못해 띄우지 못할 때", () => {
  for (const cli of ["claude", "codex", "gemini"] as const) test(`${cli}: 무엇을 설치할지 말하고, reason 으로 그 CLI 를 알려 준다(응답 코드는 예전 그대로)`, async () => {
    const f = await fixture({ bins: { [`${cli}Bin`]: "iamceo-no-such-cli" } });
    const project = await f.orch.createProject({ name: "첫 프로젝트", cwd: f.cwd });
    const failed = await f.orch.createMember(project.id, { name: "결제 연동", cli }).then(() => null, (error: ApiError) => error);
    expect(failed).toMatchObject({ status: 502, code: "session_start_failed", reason: `${cli}_not_installed`, message: ERROR_CODES[`${cli}_not_installed`].ko });
    expect(failed!.message).not.toContain("not found");
  });
});

describe("한꺼번에 띄우는 Claude(0.2.12)", () => {
  test("상태를 아직 보고하지 않은 막 띄운 Claude 는 launchConcurrency 까지만 둔다. 첫 보고가 오면 다음을 띄운다(Claude 2.1.331 의 OSC 7501 물음이 제때 답을 못 받지 않게)", async () => {
    const f = await fixture({ screen: "Resuming session…", deps: { launchConcurrency: 2, launchSettleMs: 30_000, launchSlotWaitMs: 30_000, startNotReadyMs: 60 * 60_000 } });
    const project = await f.orch.createProject({ name: "여럿", cwd: f.cwd });
    const names = ["하나", "둘", "셋", "넷"];
    // 이 시험이 띄운 팀장의 터미널만 센다(Claude 는 argv 의 -n 에 이름을 싣는다). 총괄 터미널은 세지 않는다.
    const ours = () => [...f.terminals.values()].filter(t => names.some(n => t.argv.includes(n)));
    for (const t of f.terminals.values()) t.status = { state: "idle" };
    const created = names.map(name => f.orch.createMember(project.id, { name }));
    await until("둘 띄움", () => ours().length === 2);
    await Bun.sleep(400);
    expect(ours()).toHaveLength(2);
    for (const t of ours()) t.status = { state: "idle" };
    await until("나머지 띄움", () => ours().length === 4);
    for (const t of ours()) t.status = { state: "idle" };
    await Promise.all(created);
  });

  test("첫 보고가 끝내 오지 않아도 launchSettleMs 가 지나면 자리를 놓는다", async () => {
    const f = await fixture({ screen: "Resuming session…", deps: { launchConcurrency: 1, launchSettleMs: 300, launchSlotWaitMs: 30_000, startNotReadyMs: 60 * 60_000 } });
    const project = await f.orch.createProject({ name: "늦는 여럿", cwd: f.cwd });
    const names = ["하나", "둘"];
    const ours = () => [...f.terminals.values()].filter(t => names.some(n => t.argv.includes(n)));
    const created = names.map(name => f.orch.createMember(project.id, { name }));
    await until("둘 다 띄움", () => ours().length === 2, 5_000);
    await Promise.all(created);
  });

  test("자리를 오래 기다리면(launchSlotWaitMs) 자리 없이 띄운다: 시작이 펌프 제한 시간을 넘겨 '시작 결과 모름'으로 묶이지 않게", async () => {
    const f = await fixture({ screen: "Resuming session…", deps: { launchConcurrency: 1, launchSettleMs: 60_000, launchSlotWaitMs: 300, startNotReadyMs: 60 * 60_000 } });
    const project = await f.orch.createProject({ name: "기다림 상한", cwd: f.cwd });
    const names = ["하나", "둘"];
    const ours = () => [...f.terminals.values()].filter(t => names.some(n => t.argv.includes(n)));
    const created = names.map(name => f.orch.createMember(project.id, { name }));
    await until("둘 다 띄움", () => ours().length === 2, 5_000);
    const members = await Promise.all(created);
    for (const m of members) expect(f.store.requireMember(m.id).paneId).toBeTruthy();
  });
});

describe("준비를 알리지 않는 막힘", () => {
  test("띄운 뒤 정해진 시간 넘게 준비를 알리지 않으면 까닭을 싣고 '시작이 늦어지고 있습니다'로 알린다", async () => {
    const f = await fixture({ screen: "Resuming session…", deps: { startNotReadyMs: 60 } });
    const project = await f.orch.createProject({ name: "늦는 시작", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("막힘의 까닭", () => f.store.requireMember(member.id).blockedCode === "start_not_ready");
    expect(f.store.requireMember(member.id)).toMatchObject({ status: "blocked", blockedReason: "status_unknown" });
    await until("알림", () => f.notices.some(n => n.title.includes("시작 지연")));
    const notice = f.notices.find(n => n.title.includes("시작 지연"))!;
    expect(notice.body).toStartWith("시작이 늦어지고 있습니다");
    expect(notice.body).not.toContain("승인 창");
    expect(f.keys).toEqual([]);
    // 준비 신호가 오면 풀린다.
    f.state.screen = composer;
    f.terminals.get(f.store.requireMember(member.id).paneId!)!.status = { state: "idle" };
    await until("풀림", () => f.store.requireMember(member.id).status !== "blocked");
    expect(f.store.requireMember(member.id).blockedCode).toBeUndefined();
  });

  test("0.2.14: 빈 입력칸을 그려 두고 준비만 알리지 않는 Claude 는 알리기 전에 같은 대화로 한 번 다시 연다. 다시 연 뒤에도 같으면 알린다", async () => {
    const f = await fixture({ screen: composer, deps: { startNotReadyMs: 60 } });
    const project = await f.orch.createProject({ name: "보고 없는 시작", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    // 이 틀에는 세션 기록이 없어 다시 깨우면 새 세션으로 뜬다(기록이 있으면 같은 대화로 이어 연다: resumeMember 의 평소 길).
    await until("다시 엶", () => f.store.listActivity(member.id).some(a => a.textCode === "activity.start_retry"));
    expect(f.notices.filter(n => n.title.includes("시작 지연"))).toEqual([]);
    await until("두 번째는 알림", () => f.notices.some(n => n.title.includes("시작 지연")));
    expect(f.store.listActivity(member.id).filter(a => a.textCode === "activity.start_retry")).toHaveLength(1);
    expect(f.keys).toEqual([]);
  });

  test("0.4.0: 로그인 기록이 없다고 나와도 화면이 빈 입력칸이면 먼저 한 번 다시 연다(기록은 파일로만 보므로 다른 길로 인증하는 사람도 '없음'이다)", async () => {
    const f = await fixture({ screen: composer, deps: { startNotReadyMs: 60, loginState: () => "no" } });
    const project = await f.orch.createProject({ name: "다른 길로 인증", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("다시 엶", () => f.store.listActivity(member.id).some(a => a.textCode === "activity.start_retry"));
    expect(f.notices.filter(n => n.body.includes("로그인"))).toEqual([]);
    await until("두 번째는 로그인을 권함", () => f.notices.some(n => n.body.includes("로그인")));
    expect(f.store.listActivity(member.id).filter(a => a.textCode === "activity.start_retry")).toHaveLength(1);
  });

  test("보낼 말이 준비를 기다리다 한도를 넘긴 경우에도 승인 창이라고 알리지 않는다", async () => {
    const f = await fixture({ screen: "Resuming session…", timings: { inputBusyLimitMs: 40 }, deps: { startNotReadyMs: 60 * 60_000 } });
    const project = await f.orch.createProject({ name: "늦는 시작", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("첫 관측", () => f.store.requireMember(member.id).status === "blocked");
    await until("첫 알림", () => f.notices.length > 0);
    // 깨운 직후처럼 명부의 상태가 대기로 돌아간 채 CLI 만 준비를 알리지 않는 경우다.
    f.notices.length = 0;
    f.store.patchMember(member.id, { status: "idle" });
    f.store.enqueue({ projectId: project.id, memberId: member.id, kind: "system", text: "한 번만 전달", wake: true });
    await f.orch.pump(member.id);
    await until("막힘의 까닭", () => f.store.requireMember(member.id).blockedCode === "start_not_ready");
    await until("알림", () => f.notices.length > 0);
    expect(f.notices.map(n => n.title)).toEqual([expect.stringContaining("시작 지연")]);
    expect(f.notices[0]!.body).toStartWith("시작이 늦어지고 있습니다");
  });

  test("이미 막혀 있던 팀장은 서버를 다시 띄워도 같은 까닭으로 다시 알리지 않는다", async () => {
    const f = await fixture({ screen: "Resuming session…", deps: { startNotReadyMs: 60 } });
    const project = await f.orch.createProject({ name: "늦는 시작", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("막힘의 까닭", () => f.store.requireMember(member.id).blockedCode === "start_not_ready");
    await until("알림", () => f.notices.some(n => n.title.includes("시작 지연")));

    for (let round = 0; round < 2; round++) {
      const next = await f.restart();
      await until("다시 붙은 뒤 첫 관측", () => next.runner.observationState(member.id)?.setupError?.code === "start_not_ready");
      await Bun.sleep(100);
      expect(f.store.requireMember(member.id)).toMatchObject({ status: "blocked", blockedCode: "start_not_ready" });
      expect(next.notices).toEqual([]);
      if (round === 0) continue;
      // 처음 보는 까닭이 붙으면 한 번 알리고, 까닭이 오가도 다시 알리지 않는다.
      f.state.screen = changedTrust(f.cwd);
      await until("새 까닭", () => f.store.requireMember(member.id).blockedCode === "trust_dialog_unrecognized");
      await until("새 까닭 알림", () => next.notices.length === 1);
      expect(next.notices[0]!.title).toContain("확인 필요");
      f.state.screen = "Resuming session…";
      await until("되돌아온 까닭", () => f.store.requireMember(member.id).blockedCode === "start_not_ready");
      f.state.screen = changedTrust(f.cwd);
      await until("다시 같은 까닭", () => f.store.requireMember(member.id).blockedCode === "trust_dialog_unrecognized");
      await Bun.sleep(100);
      expect(next.notices).toHaveLength(1);
    }
  });

  test("까닭 없이 막혀 있던 팀장도 서버를 다시 띄울 때 다시 알리지 않는다", async () => {
    const f = await fixture({ screen: "" });
    f.state.screen = claudeTrust(f.cwd);
    const project = await f.orch.createProject({ name: "묻지 않은 폴더", cwd: f.cwd });
    const member = await f.orch.createMember(project.id, { name: "결제 연동" });
    await until("막힘", () => f.store.requireMember(member.id).blockedReason === "setup");
    await until("알림", () => f.notices.length === 1);
    const next = await f.restart();
    await until("다시 붙은 뒤 첫 관측", () => next.runner.observationState(member.id)?.setupError?.code === "folder_trust");
    await Bun.sleep(100);
    expect(f.store.requireMember(member.id)).toMatchObject({ status: "blocked", blockedReason: "setup" });
    expect(next.notices).toEqual([]);
  });
});

describe("실행 엔진 상태", () => {
  test("고정 버전과 같으면 ok, 다르면 version_mismatch 로 내보내고 화면이 다시 읽게 알린다", async () => {
    const f = await fixture({ reported: true });
    expect(f.orch.engineStatus()).toBeNull();
    await f.supervise();
    expect(f.orch.engineStatus()).toEqual({ state: "ok", version: CORE_VERSION, expectedVersion: CORE_VERSION });

    // 떠 있는 엔진이 다른 버전으로 바뀐 경우.
    f.state.version = "hc 9.9.9";
    const before = f.events.length;
    await f.supervise();
    const mismatch: EngineStatus = { state: "version_mismatch", version: "9.9.9", expectedVersion: CORE_VERSION };
    expect(f.orch.engineStatus()).toEqual(mismatch);
    expect(f.events.slice(before).map(e => e.type)).toContain("projects");
    // 같은 상태가 이어지면 다시 알리지 않는다.
    const quiet = f.events.length;
    await f.supervise();
    expect(f.events.slice(quiet).map(e => e.type)).not.toContain("projects");

    let server = await startServer({ config: f.config, store: f.store, bus: f.bus, orch: f.orch, delivery: f.orch.deliveryRecovery, detectHosts: () => [],
      daemon: () => ({ ready: true, version: "0.0.0", buildId: "b".repeat(64) }) });
    while (server.port === 7878) { await server.stop(); server = await startServer({ config: f.config, store: f.store, bus: f.bus, orch: f.orch, detectHosts: () => [], daemon: () => ({ ready: true, version: "0.0.0", buildId: "b".repeat(64) }) }); }
    cleanups.push(async () => { await server.stop(); });
    const get = async <T>(path: string) => (await (await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { Authorization: `Bearer ${f.config.accessCode}` } })).json()) as T;
    expect((await get<Bootstrap>("/api/bootstrap")).engine).toEqual(mismatch);
    expect((await get<SyncSnapshot>("/api/sync")).bootstrap.engine).toEqual(mismatch);
    expect((await get<{ engine?: EngineStatus; core: unknown }>("/api/readiness")).engine).toEqual(mismatch);
  });

  test("엔진이 정해진 시간 넘게 답하지 않으면 unresponsive, 돌아오면 ok", async () => {
    const f = await fixture({ reported: true, timings: { engineUnresponsiveMs: 60 } });
    await f.supervise();
    expect(f.orch.engineStatus()?.state).toBe("ok");
    f.state.helloFails = true;
    await f.supervise();
    // 잠깐의 끊김으로는 바꾸지 않는다.
    expect(f.orch.engineStatus()?.state).toBe("ok");
    await Bun.sleep(80);
    const before = f.events.length;
    await f.supervise();
    expect(f.orch.engineStatus()).toEqual({ state: "unresponsive", expectedVersion: CORE_VERSION });
    expect(f.events.slice(before).map(e => e.type)).toContain("projects");
    f.state.helloFails = false;
    await f.supervise();
    expect(f.orch.engineStatus()).toEqual({ state: "ok", version: CORE_VERSION, expectedVersion: CORE_VERSION });
  });

  test("한 번도 답한 적 없는 엔진도 시간이 지나면 unresponsive 로 드러난다", async () => {
    const f = await fixture({ timings: { engineUnresponsiveMs: 40 } });
    f.state.helloFails = true;
    await f.supervise();
    expect(f.orch.engineStatus()).toBeNull();
    await Bun.sleep(60);
    await f.supervise();
    expect(f.orch.engineStatus()).toEqual({ state: "unresponsive", expectedVersion: CORE_VERSION });
  });
});
