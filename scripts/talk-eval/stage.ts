// 시험 서버와 시험 엔진을 띄운다. 비서만 진짜 AI 이고 PM 과 팀장은 글을 받기만 한다(비용과 시간을 줄인다). recall-eval/run.ts 의 real() 과 같은 자리이고, 팀장이 '일하는 중'으로 보이게 하는 것이 다르다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Member } from "../../shared/types.ts";
import type { Runner } from "../../server/runner/types.ts";
import type { Stage } from "./drive.ts";

const repo = resolve(import.meta.dir, "../..");
export interface Real { stage: Stage; close(): Promise<void> }
export async function real(root: string, cli: "gemini" | "claude", pick: { model: string; effort: string }): Promise<Real> {
  const home = join(root, "h"), work = join(root, "w"), { version } = JSON.parse(readFileSync(join(repo, "vendor/herdr-core/release-lock.json"), "utf8")) as { version: string }, at = join(repo, ".runtime/herdr-core", version);
  const coreBin = [process.env.CORE_BIN, join(at, "Herdr Core.app/Contents/MacOS/herdr-core"), join(at, "herdr-core")].find(path => path && existsSync(path)), bin = Bun.which(cli === "gemini" ? "agy" : "claude");
  if (!coreBin || !bin) throw new Error(`실행 파일을 찾지 못했습니다: 엔진 ${coreBin ?? "없음(CORE_BIN 으로 알려 주세요)"}, ${cli} ${bin ?? "없음"}`);
  for (const dir of [work, join(home, "run")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const engine = { HC_SOCKET: join(home, "run/core.sock"), HC_SESSION: "iamceo", XDG_STATE_HOME: join(home, "core-state"), XDG_CONFIG_HOME: join(home, "core-config") }, nowhere = "/usr/bin/false";
  // macOS 의 소켓 경로는 104바이트까지다.
  if (Buffer.byteLength(engine.HC_SOCKET) > 100) throw new Error(`저장소의 경로가 너무 길어 시험 엔진을 띄울 수 없습니다: ${engine.HC_SOCKET}`);
  const env = { ...process.env, IAMCEO_HOME: home, IAMCEO_PORT: "0", IAMCEO_TEST: "1", IAMCEO_CORE_BIN: coreBin, IAMCEO_CORE_SOCKET: engine.HC_SOCKET, IAMCEO_CLAUDE_BIN: cli === "claude" ? bin : nowhere, IAMCEO_CODEX_BIN: nowhere, IAMCEO_GEMINI_BIN: cli === "gemini" ? bin : nowhere };
  Object.assign(process.env, env);
  // 환경을 정한 뒤에 읽는다.
  const [{ Bus }, { loadConfig, updateConfigFile, generateAccessCode }, { openDb }, { Store }, { startServer }, { createOrchestrator }, { listAgentTools }, { recordTools }, { quietReceipt }] = await Promise.all([
    import("../../server/bus.ts"), import("../../server/config.ts"), import("../../server/db.ts"), import("../../server/store.ts"), import("../../server/http.ts"), import("../../server/orchestrator.ts"), import("../../server/agent-tools.ts"), import("../recall-eval/drive.ts"), import("../recall-eval/rehearse.ts")]);
  updateConfigFile({ accessCode: generateAccessCode(), hosts: ["127.0.0.1"], keepAwake: false, pushRelay: false } as never, env);
  const config = loadConfig(env);
  if (config.home !== home || config.port !== 0 || config.coreSocket !== engine.HC_SOCKET) throw new Error("시험용 설정이 아니라 멈춥니다");
  const db = openDb(config.dbPath), bus = new Bus(), store = new Store(db, bus), calls: Stage["calls"] = [];
  const orch = createOrchestrator(config, store, { orchestrator: { agentTools: { listAgentTools, handleAgentTool: recordTools(calls) } as never } });
  const core = (orch as unknown as { runners: Map<string, Runner> }).runners.get("core")!, real = { start: core.start.bind(core), send: core.send.bind(core), stop: core.stop.bind(core), interrupt: core.interrupt.bind(core), isBusy: core.isBusy.bind(core), exists: core.sessionExists?.bind(core) };
  const talks = (id: string) => store.getMember(id)?.kind === "secretary", tell = (core as unknown as { emit(event: unknown): void }).emit.bind(core);
  core.start = async (m, o) => talks(m.id) ? real.start(m, o) : { sessionId: m.sessionId ?? crypto.randomUUID(), paneId: `quiet-${m.id}` };
  core.send = async (m, text, o, urgent) => talks(m.id) ? real.send(m, text, o, urgent) : quietReceipt(store, m.id, text);
  core.stop = async (m, o) => { if (talks(m.id)) await real.stop(m, o); };
  core.interrupt = async (m, why) => { if (talks(m.id)) return real.interrupt(m, why); setTimeout(() => tell({ type: "turn_end", memberId: m.id, finalText: "", isError: false }), 0); };
  core.isBusy = id => talks(id) ? real.isBusy(id) : store.getMember(id)?.status === "working";
  core.sessionExists = m => talks(m.id) ? real.exists?.(m) ?? true : true;
  const server = await startServer({ config, store, bus, orch }), projects = join(homedir(), ".claude/projects"), mark = root.split("/").at(-1)!;
  /** Claude 의 대화 기록에서 IAMCEO 도구가 아닌 부름을 고른다. 도구 정의를 찾는 ToolSearch 는 뺀다. */
  const ownTools = (secretary: Member): string[] => {
    if (cli !== "claude" || !secretary.sessionId || !existsSync(projects)) return [];
    const path = readdirSync(projects).filter(name => name.includes(mark)).map(name => join(projects, name, `${secretary.sessionId}.jsonl`)).find(file => existsSync(file));
    return !path ? [] : readFileSync(path, "utf8").split("\n").flatMap(line => { try { const content = (JSON.parse(line) as { type?: string; message?: { content?: { type: string; name?: string }[] } }).message?.content; return Array.isArray(content) ? content.filter(part => part.type === "tool_use" && !/^mcp__|^ToolSearch$/.test(part.name ?? "")).map(part => part.name!) : []; } catch { return []; } });
  };
  const close = async () => {
    const sessions = db.query<{ session_id: string }, []>("SELECT session_id FROM members WHERE kind = 'secretary' AND session_id IS NOT NULL").all().length;
    await orch.shutdown(); await server.stop(); db.close();
    // 이 시험의 엔진만 끈다. 소켓과 상태 폴더가 모두 임시 폴더 안이다.
    const stopping = Bun.spawn([coreBin, "server", "stop"], { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homedir(), ...engine }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }), timer = setTimeout(() => stopping.kill("SIGKILL"), 20_000);
    await stopping.exited; clearTimeout(timer);
    if (existsSync(engine.HC_SOCKET)) { await Bun.write(join(root, "keep"), ""); console.error(`시험 엔진이 아직 살아 있는지 확인하세요: ${root}`); }
    // Claude 의 대화 기록은 작업 폴더 이름으로 모인다. 이 시험의 임시 폴더 이름이 든 것만 지운다. Gemini 의 기록은 그대로 둔다.
    if (cli === "claude" && existsSync(projects)) for (const name of readdirSync(projects)) if (name.includes(mark)) rmSync(join(projects, name), { recursive: true, force: true });
    if (cli === "gemini" && sessions) console.log(`gemini 에 남은 시험 대화 ${sessions}개는 지우지 않았습니다`);
  };
  orch.setServerUrl(server.urls[0]!);
  await orch.initializeRuntime(); await orch.recover();
  return { close, stage: {
    store, orch, calls, cli, waitMs: 180_000, ownTools,
    folder: name => { const path = join(work, name); mkdirSync(path, { recursive: true }); return path; },
    prepare: (member, cwd) => { store.trustProjectFolder(member.projectId, cwd); if (pick.model || pick.effort) store.patchMember(member.id, { ...(pick.model ? { modelOverride: pick.model } : {}), ...(pick.effort ? { effortOverride: pick.effort } : {}) } as never); },
  } };
}
