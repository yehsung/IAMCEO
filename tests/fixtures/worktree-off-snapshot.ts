// 0.3.0 팀장별 작업본 ②: '꺼짐 = 지금 그대로' 회귀 스냅샷을 만드는 도구.
//
// 작업본을 켜지 않은 프로젝트(그냥 프로젝트·비서 모드 프로젝트)의 총괄·팀장(Claude·Codex·Gemini)·PM·비서가 띄워질 때의
// 실행 인자(argv·env)·Claude 설정 파일·Gemini 훅 설정·지침·도구 목록과 스키마·desiredConfig 를 모아, 매번 다른 값(홈·폴더·id·열쇠·UUID)을 자리표로 바꾼다.
// 이 파일은 기준 판(1a67642)과 지금 판 모두에서 그대로 돌아야 한다: 두 판에 다 있는 이름만 쓴다(없는 이름은 있는지 보고 부른다).
// 기준 값은 tests/fixtures/worktree-off-snapshot.json 이다. 12-20 에 1a67642 를 임시 폴더에 꺼내(git archive) 이 파일로 만든 값과 지금 판의 값을 견주어,
// 작업본과 상관없는 다른 작업(비서 request cancel 문구: secretary.md·agent-tools.ts)의 두 칸 말고는 같음을 확인한 뒤 지금 판 값으로 적었다.
// 작업본과 상관없는 변경으로 바뀌면 writeOffSnapshot 으로 다시 쓰고, 바뀐 칸이 그 변경의 것인지 본다.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Backend, Member, Project } from "../../shared/types.ts";
import { listAgentTools } from "../../server/agent-tools.ts";
import { Bus } from "../../server/bus.ts";
import { loadConfig, updateConfigFile } from "../../server/config.ts";
import { openDb } from "../../server/db.ts";
import { Orchestrator } from "../../server/orchestrator.ts";
import { PushEventRecorder } from "../../server/push/events.ts";
import { PushStore } from "../../server/push/store.ts";
import { providerLaunch, type ProviderBins } from "../../server/runner/providers.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult, StartOpts } from "../../server/runner/types.ts";
import { Store } from "../../server/store.ts";

const GiB = 1024 ** 3;
/** 0.3.1(C9): 시험 홈의 Gemini 비서 MCP 서버 이름(iamceo_secretary_<홈 해시 8자>)과 그 자리표. 기준 판(0.3.0)에는 이런 이름이 없어 바뀌지 않는다. */
const SECRETARY_SERVER_HASHED = /\biamceo_secretary_[0-9a-f]{8}\b/g;
const SECRETARY_SERVER_LABEL = "iamceo_secretary_<HOMEHASH>";

interface Capture { argv: string[]; env: Record<string, string>; settings: string | null; geminiHook: string | null }

class SnapshotRunner implements Runner {
  kind: Backend = "core";
  readonly interjects = false;
  readonly toolPermissionHooks = true;
  starts = new Map<string, Capture>();
  bins: ProviderBins = {};
  cb: (e: RunnerEvent) => void = () => {};
  async available() { return { ok: true }; }
  async start(m: RunnerMember, o: StartOpts) {
    const launch = providerLaunch(m, o, this.bins);
    const settings = o.settingsFile && existsSync(o.settingsFile) ? readFileSync(o.settingsFile, "utf8") : null;
    // Gemini 도구 훅 설정 파일(<주입 폴더>.hook.json).
    let geminiHook: string | null = null;
    const dirIndex = launch.argv.indexOf("--add-dir");
    if (m.cli === "gemini" && dirIndex >= 0 && existsSync(`${launch.argv[dirIndex + 1]}.hook.json`)) geminiHook = readFileSync(`${launch.argv[dirIndex + 1]}.hook.json`, "utf8");
    this.starts.set(m.id, { argv: launch.argv, env: launch.env, settings, geminiHook });
    return { sessionId: m.sessionId ?? (m.cli === "gemini" ? null : randomUUID()), paneId: `t-${m.id}-${this.starts.size}` };
  }
  sessionExists() { return true; }
  async send(): Promise<SendResult> { return { ok: true }; }
  isBusy() { return false; }
  async compact(): Promise<SendResult> { return { ok: true, started: false }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt() {}
  async stop() {}
  async screen() { return ""; }
  on(cb: (e: RunnerEvent) => void) { this.cb = cb; }
  async shutdown() {}
}

function gitRepo(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const run = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { PATH: "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" }, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  };
  run("init", "-q", "-b", "main");
  run("config", "user.name", "snapshot");
  run("config", "user.email", "snapshot@example.invalid");
  run("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "# snapshot\n");
  writeFileSync(join(dir, ".gitignore"), ".env\n");
  run("add", "-A");
  run("commit", "-q", "-m", "init");
  return dir;
}

const until = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("snapshot: wait timed out"); await Bun.sleep(5); }
};

export interface OffSnapshotHooks {
  /** 지금 판에서만: 비서 모드 프로젝트를 다 모은 뒤 그 프로젝트에 무엇을 하고(예: 작업본 켜기) 비서를 다시 모은다. */
  afterSecretary?: (orch: Orchestrator, project: Project) => Promise<void>;
}

export interface OffSnapshot {
  members: Record<string, unknown>;
  /** run/ 의 훅·상태줄 스크립트(*.mjs) 글자의 sha256. 꺼진 세션만 띄웠으면 작업본 막기 판 스크립트는 생기지 않는다. */
  runScripts: Record<string, string>;
  /** afterSecretary 를 준 경우에만: 그 뒤의 비서. */
  secretaryAfter?: unknown;
}

/** 스냅샷을 모은다. 홈·저장소는 임시 폴더이고 끝나면 지운다. */
export async function captureOffSnapshot(hooks: OffSnapshotHooks = {}): Promise<OffSnapshot> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-off-home-")));
  const workA = gitRepo("iamceo-off-a-"), workB = gitRepo("iamceo-off-b-");
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude"), codexHome: join(home, "codex") };
  mkdirSync(config.claudeHome, { recursive: true });
  mkdirSync(config.codexHome, { recursive: true });
  const db = openDb(config.dbPath);
  const store = new Store(db, new Bus(), new PushEventRecorder(new PushStore(db)));
  // 0.3.5: 이 고정본은 자동 검사가 없던 때의 모양이다(켰을 때의 도구·지침은 tests/checks-*.test.ts).
  store.patchSettings({ backend: "core", checks: { items: "off", text: "off" } });
  const runner = new SnapshotRunner();
  runner.bins = { claudeBin: "/bin/echo", codexBin: "/bin/echo", geminiBin: "/bin/echo", contextHome: home, toolPermission: true, hookEvents: true };
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", IAMCEO_WORKTREE_WRITES: "1" };
  // 대표의 실제 ~/.claude 플러그인 목록이 실행 인자에 들지 않게 빈 홈을 준다(시험 환경마다 같아야 한다).
  // 이 고정본은 비서도 작업본도 없던 때의 모양이다. 서버가 저절로 비서로 옮기지 않게 분명히 끈다(0.4.0).
  const orch = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map<Backend, Runner>([["core", runner]]), timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10 },
    providerHomes: { claudeHome: config.claudeHome, codexHome: config.codexHome }, worktreeEnv, disk: () => ({ freeBytes: 200 * GiB, totalBytes: 1000 * GiB }) } as ConstructorParameters<typeof Orchestrator>[0]);
  // 0.4.0: git 프로젝트면 저절로 작업본을 준다. 이 고정본은 줄 수 없는 저장소의 모양이라, 모으는 동안 자격을 보지 않는다.
  const flows = (orch as unknown as { worktrees?: { refreshEligibility?: unknown } }).worktrees;
  if (flows?.refreshEligibility) flows.refreshEligibility = async () => null;
  const labels = new Map<string, string>();
  const anyOrch = orch as unknown as Record<string, (...args: unknown[]) => unknown>;
  const launchOf = (member: Member, project: Project): RunnerMember =>
    (typeof anyOrch.launchMember === "function" ? anyOrch.launchMember.call(orch, member, project) : anyOrch.runnerMember.call(orch, member, project)) as RunnerMember;
  /** 한 직원의 모든 것. 실행 인자는 띄울 때와 같은 길(launchMember 또는 runnerMember + writeRunFiles + providerLaunch)로 다시 만든다. */
  const one = (memberId: string) => {
    const member = store.requireMember(memberId), project = store.requireProject(member.projectId);
    const opts = anyOrch.writeRunFiles.call(orch, member, project, !!member.sessionId) as StartOpts;
    const launch = providerLaunch(launchOf(member, project), opts, runner.bins);
    const settings = opts.settingsFile && existsSync(opts.settingsFile) ? readFileSync(opts.settingsFile, "utf8") : null;
    const dirIndex = launch.argv.indexOf("--add-dir");
    const geminiHook = member.cli === "gemini" && dirIndex >= 0 && existsSync(`${launch.argv[dirIndex + 1]}.hook.json`) ? readFileSync(`${launch.argv[dirIndex + 1]}.hook.json`, "utf8") : null;
    // 도구 목록·스키마: 이름마다 (설명 + 입력 스키마)의 지문.
    const tools = listAgentTools(member, { store }).map(tool => `${tool.name}:${createHash("sha256").update(JSON.stringify({ description: tool.description, inputSchema: tool.inputSchema })).digest("hex").slice(0, 16)}`);
    return {
      kind: member.kind, cli: member.cli ?? "claude",
      started: runner.starts.get(memberId) ?? null,
      launch: { argv: launch.argv, env: launch.env, settings, geminiHook },
      rules: anyOrch.rulesFor.call(orch, member, project),
      desiredConfig: anyOrch.desiredConfig.call(orch, member),
      tools,
    };
  };
  const members: Record<string, unknown> = {};
  const runScripts: Record<string, string> = {};
  let secretaryAfter: unknown;
  try {
    // 그냥 프로젝트(꺼짐): 총괄 + 팀장 셋(Claude·Codex·Gemini).
    const a = store.createProject({ name: "끈 프로젝트", cwd: workA, runnerEnabled: true });
    const lead = await orch.startConductor(a.id);
    labels.set(lead.id, "a-lead");
    for (const [name, handle, cli] of [["결제 연동", "pay", "claude"], ["검색 개선", "search", "codex"], ["문서 정리", "docs", "gemini"]] as const) {
      const added = (await orch.addMember(a.id, { name, handle, cli })) as unknown as { member: Member };
      labels.set(added.member.id, `a-${handle}`);
    }
    // 비서 모드 프로젝트(작업본 꺼짐): PM·비서·팀장 하나.
    const b = store.createProject({ name: "비서 프로젝트", cwd: workB, runnerEnabled: true });
    const pm = await orch.startConductor(b.id);
    labels.set(pm.id, "b-pm");
    await orch.setSecretaryMode(b.id, { enabled: true });
    const worker = (await orch.addMember(b.id, { name: "화면 손질", handle: "ui" })) as unknown as { member: Member };
    labels.set(worker.member.id, "b-ui");
    await until(() => !!store.listMembers(b.id).find(m => m.kind === "secretary"));
    const secretary = store.listMembers(b.id).find(m => m.kind === "secretary")!;
    labels.set(secretary.id, "b-secretary");
    await until(() => [...labels.keys()].every(id => runner.starts.has(id)));
    // 비서 모드를 켠 뒤 PM 이 다시 열릴 수 있다(설정이 바뀜). 쉬는 때 기다리지 않고 지금 값으로 모은다.
    for (const [id, label] of labels) members[label] = one(id);
    // 0.3.1(C9): 라이브 홈이 아닌 홈의 Gemini 비서 MCP 서버 이름에는 홈 해시가 붙는다(시험 홈마다 다르다). 자리표로 바꿔 견준다.
    for (const name of readdirSync(join(home, "run")).filter(n => n.endsWith(".mjs")).sort()) runScripts[name] = createHash("sha256").update(readFileSync(join(home, "run", name), "utf8").split(home).join("<HOME>").replace(SECRETARY_SERVER_HASHED, SECRETARY_SERVER_LABEL)).digest("hex");
    if (hooks.afterSecretary) {
      if (flows) delete flows.refreshEligibility;
      await hooks.afterSecretary(orch, b);
      secretaryAfter = one(secretary.id);
    }
  } finally {
    await orch.shutdown();
  }
  // 매번 다른 값을 자리표로.
  const tokens = [...labels.keys()].map(id => { try { return store.getMemberToken(id); } catch { return null; } }).filter((t): t is string => !!t);
  db.close();
  let text = JSON.stringify({ members, runScripts, ...(secretaryAfter !== undefined ? { secretaryAfter } : {}) });
  const swap = (from: string, to: string) => { if (from) text = text.split(from).join(to); };
  for (const token of tokens) swap(token, "<TOKEN>");
  for (const [id, label] of labels) swap(id, `<${label}>`);
  swap(process.execPath, "<BUN>");
  // 이 저장소의 자리(MCP 다리 명령의 bin/iamceo.ts). 기준 판은 다른 폴더에 꺼내 돌린다.
  swap(join(dirname(fileURLToPath(import.meta.url)), "..", ".."), "<REPO>");
  swap(realpathSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..")), "<REPO>");
  for (const [path, label] of [[home, "<HOME>"], [workA, "<WORK_A>"], [workB, "<WORK_B>"]] as const) {
    swap(path, label);
    if (path.startsWith("/private/")) swap(path.slice("/private".length), label);
  }
  text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<UUID>").replace(/\b[0-9a-f]{32}\b/g, "<HEX>").replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<PORT>")
    .replace(SECRETARY_SERVER_HASHED, SECRETARY_SERVER_LABEL);
  for (const dir of [home, workA, workB]) rmSync(dir, { recursive: true, force: true });
  return JSON.parse(text) as OffSnapshot;
}

/** 긴 글(지침·도구 설명·스키마의 긴 글·Codex 지침 인자)은 길이와 sha256 앞 16자로 줄인다(기준 파일이 너무 커지지 않게). 짧은 값은 그대로다. */
export function compactSnapshot(value: unknown): unknown {
  if (typeof value === "string") return value.length > 300 ? `sha256:${createHash("sha256").update(value).digest("hex").slice(0, 16)}:${value.length}` : value;
  if (Array.isArray(value)) return value.map(compactSnapshot);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, compactSnapshot(item)]));
  return value;
}

/** 기준 값 파일을 쓴다(members·runScripts 만, 줄인 꼴). */
export async function writeOffSnapshot(path: string): Promise<void> {
  const snapshot = await captureOffSnapshot();
  writeFileSync(path, `${JSON.stringify(compactSnapshot({ members: snapshot.members, runScripts: snapshot.runScripts }), null, 1)}\n`);
}
