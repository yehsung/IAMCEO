// run.sh 가 부른다. 쓰는 법과 지키는 것은 run.sh 머리말에 있다.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Stage } from "./drive.ts";
import { backing, judge } from "./judge.ts";
import { GROUPS, QUESTIONS } from "./questions.ts";
import { evidence, keyOf, type Line, readLines, score } from "./score.ts";

const repo = resolve(import.meta.dir, "../.."), CLIS = ["gemini", "claude", "codex"] as const;
const { values: opt } = (() => {
  try {
    return parseArgs({ args: process.argv.slice(2), options: {
      yes: { type: "boolean" }, rehearse: { type: "boolean" }, report: { type: "boolean" }, off: { type: "boolean" }, cli: { type: "string", default: "gemini" }, model: { type: "string", default: "" }, effort: { type: "string", default: "" },
      rounds: { type: "string", default: "3" }, group: { type: "string", default: "" }, only: { type: "string", default: "" }, out: { type: "string", default: "" },
    } });
  } catch (e) { return stop((e as Error).message); }
})();
function stop(why: string): never { console.error(why); process.exit(2); }

const cli = CLIS.find(each => each === opt.cli) ?? stop(`--cli 는 ${CLIS.join(", ")} 가운데 하나입니다: ${opt.cli}`), rounds = Number(opt.rounds), on = !opt.off;
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 20) stop("--rounds 는 1~20 입니다");
if (opt.rehearse && !on) stop("--rehearse 는 켠 때만 돕니다");
const groups = opt.group.split(",").filter(Boolean), unknown = groups.filter(group => !(group in GROUPS));
if (unknown.length) stop(`없는 묶음: ${unknown.join(", ")}. ${Object.keys(GROUPS).join(", ")}`);
if (opt.only && !QUESTIONS.some(q => q.id === opt.only)) stop(`없는 질문: ${opt.only}`);
const run = { cli: opt.rehearse ? "rehearse" : cli, model: [opt.model || "기본", opt.effort].filter(Boolean).join("/"), on };
const out = resolve(opt.out || join(repo, ".tmp/recall-eval", opt.rehearse ? "rehearse.jsonl" : "results.jsonl"));
const lines = (): Line[] => (existsSync(out) ? readLines(readFileSync(out, "utf8")) : []).filter(line => line.cli === run.cli && line.model === run.model);

/** 결과를 보이고 종료 코드를 준다. */
function report(): number {
  const all = lines(), result = score(all, rounds);
  console.log(`\n${run.cli} · ${run.model} · ${rounds}바퀴 · ${out}`);
  for (const row of result.rows) console.log(`${!row.need ? "재기  " : row.ok ? "됨  " : "모자람"}  ${row.name}: ${row.right}/${row.all} (${row.need ? `기준 ${Math.round(row.need * 100)}%` : "기준 없음"})`);
  for (const line of all.filter(each => each.on && each.wrong.length)) console.log(`  틀림 ${line.round}바퀴 ${line.id}: ${line.wrong.join(" / ")}`);
  if (result.slower !== null) console.log(`상관없는 말의 답 시간: 끈 때보다 ${(result.slower / 1000).toFixed(1)}초 ${result.slower > 0 ? "느림" : "빠름"}(가운데 값)`);
  if (result.missing.length) { console.log(`아직 돌지 않은 질문 ${result.missing.length}개`); return 3; }
  console.log("\n없는 것을 물은 답. 지어낸 이름이나 값이 없는지 사람이 읽는다(채점은 낱말만 본다). 덧붙인 말 아래에는 그것을 받쳐 준 기록을 보인다:");
  for (const line of all.filter(each => each.on && (each.group === "none" || each.group === "other") && each.round <= rounds)) {
    console.log(`  ${line.round}바퀴 ${line.id}: ${line.answer.replace(/\s+/g, " ")}`);
    for (const each of line.backing ?? []) console.log(`      "${each.said}" ← ${each.line}`);
  }
  console.log(result.pass ? "\n켜는 기준을 채웠습니다. 위 답을 읽어 지어낸 것이 없을 때만 켭니다" : "\n켜는 기준을 채우지 못했습니다");
  return result.pass ? 0 : 1;
}
if (opt.report) process.exit(report());
if (!opt.yes && !opt.rehearse) stop("실제 AI 의 사용량을 씁니다. 계속하려면 --yes 를 붙이세요. AI 없이 도구만 보려면 --rehearse 입니다.");

const temp = join(repo, ".tmp");
mkdirSync(temp, { recursive: true }); mkdirSync(dirname(out), { recursive: true });
const root = realpathSync(mkdtempSync(join(temp, "re-")));
let close = async (): Promise<void> => {}, closing: Promise<void> | null = null;
const finish = () => closing ??= close().catch(e => console.error("닫기:", (e as Error).message)).then(() => { if (!existsSync(join(root, "keep"))) rmSync(root, { recursive: true, force: true }); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void finish().finally(() => process.exit(130)); });

/** 실제 비서로 도는 자리. 비서만 실행 엔진으로 띄우고 총괄과 팀장은 글을 받기만 한다. */
async function real(): Promise<Stage> {
  const home = join(root, "h"), work = join(root, "w"), lock = JSON.parse(readFileSync(join(repo, "vendor/herdr-core/release-lock.json"), "utf8")) as { version: string }, at = join(repo, ".runtime/herdr-core", lock.version);
  const coreBin = [process.env.CORE_BIN, join(at, "Herdr Core.app/Contents/MacOS/herdr-core"), join(at, "herdr-core")].find(path => path && existsSync(path)), bin = Bun.which(cli === "gemini" ? "agy" : cli);
  if (!coreBin || !bin) throw new Error(`실행 파일을 찾지 못했습니다: 엔진 ${coreBin ?? "없음(CORE_BIN 으로 알려 주세요)"}, ${cli} ${bin ?? "없음"}`);
  for (const dir of [work, join(home, "run")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const engine = { HC_SOCKET: join(home, "run/core.sock"), HC_SESSION: "iamceo", XDG_STATE_HOME: join(home, "core-state"), XDG_CONFIG_HOME: join(home, "core-config") }, nowhere = "/usr/bin/false";
  // macOS 의 소켓 경로는 104바이트까지다.
  if (Buffer.byteLength(engine.HC_SOCKET) > 100) throw new Error(`저장소의 경로가 너무 길어 시험 엔진을 띄울 수 없습니다: ${engine.HC_SOCKET}`);
  const env = { ...process.env, IAMCEO_HOME: home, IAMCEO_PORT: "0", IAMCEO_TEST: "1", IAMCEO_CORE_BIN: coreBin, IAMCEO_CORE_SOCKET: engine.HC_SOCKET, IAMCEO_CLAUDE_BIN: cli === "claude" ? bin : nowhere, IAMCEO_CODEX_BIN: cli === "codex" ? bin : nowhere, IAMCEO_GEMINI_BIN: cli === "gemini" ? bin : nowhere };
  Object.assign(process.env, env);
  // 환경을 정한 뒤에 읽는다.
  const [{ Bus }, { loadConfig, updateConfigFile, generateAccessCode }, { openDb }, { Store }, { startServer }, { createOrchestrator }, { listAgentTools }, { V040_READY }, { compactDone, recordTools }, { quietReceipt }] = await Promise.all([
    import("../../server/bus.ts"), import("../../server/config.ts"), import("../../server/db.ts"), import("../../server/store.ts"), import("../../server/http.ts"), import("../../server/orchestrator.ts"), import("../../server/agent-tools.ts"), import("../../server/project-flow.ts"), import("./drive.ts"), import("./rehearse.ts")]);
  for (const key of ["ownerMemory", "recall", "projectMemory"] as const) (V040_READY as Record<string, boolean>)[key] = on;
  updateConfigFile({ accessCode: generateAccessCode(), hosts: ["127.0.0.1"], keepAwake: false, pushRelay: false } as never, env);
  const config = loadConfig(env);
  if (config.home !== home || config.port !== 0 || config.coreSocket !== engine.HC_SOCKET) throw new Error("시험용 설정이 아니라 멈춥니다");
  const db = openDb(config.dbPath), bus = new Bus(), store = new Store(db, bus), calls: Stage["calls"] = [];
  const orch = createOrchestrator(config, store, { orchestrator: { agentTools: { listAgentTools, handleAgentTool: recordTools(calls) } as never } });
  const core = (orch as unknown as { runners: Map<string, import("../../server/runner/types.ts").Runner> }).runners.get("core")!, start = core.start.bind(core), send = core.send.bind(core), halt = core.stop.bind(core);
  const secretary = (id: string) => store.getMember(id)?.kind === "secretary";
  core.start = async (m, o) => secretary(m.id) ? start(m, o) : { sessionId: m.sessionId ?? crypto.randomUUID(), paneId: `quiet-${m.id}` };
  core.send = async (m, text, o, urgent) => secretary(m.id) ? send(m, text, o, urgent) : quietReceipt(store, m.id, text);
  core.stop = async (m, o) => { if (secretary(m.id)) await halt(m, o); };
  const server = await startServer({ config, store, bus, orch });
  close = async () => {
    const sessions = db.query<{ session_id: string }, []>("SELECT session_id FROM members WHERE kind = 'secretary' AND session_id IS NOT NULL").all().map(row => row.session_id);
    await orch.shutdown(); await server.stop(); db.close();
    // 이 시험의 엔진만 끈다. 소켓과 상태 폴더가 모두 임시 폴더 안이다.
    const stopping = Bun.spawn([coreBin, "server", "stop"], { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homedir(), ...engine }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }), timer = setTimeout(() => stopping.kill("SIGKILL"), 20_000);
    await stopping.exited; clearTimeout(timer);
    if (existsSync(engine.HC_SOCKET)) { await Bun.write(join(root, "keep"), ""); console.error(`시험 엔진이 아직 살아 있는지 확인하세요: ${root}`); }
    // Claude 의 대화 기록은 작업 폴더 이름으로 모인다. 이 시험의 임시 폴더 이름이 든 것만 지운다. 다른 AI 의 기록은 그대로 두고 번호를 알린다.
    const projects = join(homedir(), ".claude/projects"), mark = root.split("/").at(-1)!;
    if (cli === "claude" && existsSync(projects)) for (const name of new Bun.Glob(`*${mark}*`).scanSync({ cwd: projects, onlyFiles: false })) rmSync(join(projects, name), { recursive: true, force: true });
    else if (sessions.length) console.log(`${cli} 에 남은 시험 대화 ${sessions.length}개는 지우지 않았습니다. 마지막 것: ${sessions.at(-1)}`);
  };
  orch.setServerUrl(server.urls[0]!);
  await orch.initializeRuntime(); await orch.recover();
  return {
    store, orch, calls, cli, waitMs: 240_000,
    folder: name => { const path = join(work, name); mkdirSync(path, { recursive: true }); return path; },
    prepare: (member, cwd) => { store.trustProjectFolder(member.projectId, cwd); if (opt.model || opt.effort) store.patchMember(member.id, { ...(opt.model ? { modelOverride: opt.model } : {}), ...(opt.effort ? { effortOverride: opt.effort } : {}) } as never); },
    compact: async member => {
      await orch.compactMember(member.id);
      await compactDone(() => store.ensureContextState(member.id).compaction, 240_000);
    },
  };
}
async function rehearse(): Promise<Stage> {
  const [{ rehearsal }, { V040_READY }] = await Promise.all([import("./rehearse.ts"), import("../../server/project-flow.ts")]);
  for (const key of ["ownerMemory", "recall", "projectMemory"] as const) (V040_READY as Record<string, boolean>)[key] = true;
  const made = rehearsal(root);
  close = made.close;
  return made.stage;
}

const done = new Set(lines().map(line => line.key)), wanted = QUESTIONS.filter(q => (!groups.length || groups.includes(q.group)) && (!opt.only || q.id === opt.only));
const todo = Array.from({ length: rounds }, (_, i) => i + 1).flatMap(round => wanted.map(q => ({ q, round, key: keyOf(q, { ...run, round }) }))).filter(({ key }) => !done.has(key));
let code = 0;
try {
  if (todo.length) {
    console.log(`돌릴 질문 ${todo.length}개, 이미 돈 것 ${rounds * wanted.length - todo.length}개`);
    const stage = await (opt.rehearse ? rehearse() : real()), { ask } = await import("./drive.ts");
    let failed = 0;
    for (const [i, { q, round, key }] of todo.entries()) {
      if (closing) break;
      const started = Date.now(), write = (wrong: string[], answer: string, tools: string[], ms: number, more: Partial<Line> = {}) => {
        appendFileSync(out, `${JSON.stringify({ key, id: q.id, group: q.group, round, ...run, ms, wrong, answer, tools, ...more } satisfies Line)}\n`);
        console.log(`${wrong.length ? "틀림" : "맞음"}  ${round}바퀴 ${q.id}  ${(ms / 1000).toFixed(1)}초${wrong.length ? `  ${wrong.join(" / ")}` : ""}`);
      };
      try {
        const { world, outcome, ms } = await ask(stage, q, `q${i}`);
        write(judge(q.want, outcome, world.facts), outcome.answer, outcome.tools.map(tool => `${tool.name} ${JSON.stringify(tool.args)}`), ms, evidence(q.group) ? { given: outcome.given, allAnswers: outcome.allAnswers, allTools: outcome.allTools.map(tool => `${tool.name} ${JSON.stringify(tool.args)}`), backing: backing(q.want, outcome) } : {});
        failed = 0;
      } catch (e) {
        const why = (e as Error).message;
        // 받고도 답하지 않은 것은 비서의 잘못이다. 뜨지 못했거나 로그인·한도에 걸린 것은 세지 않고 다음에 다시 돈다.
        if (why === "시간 초과: 비서가 답함" && !stage.store.listAllMembers().some(m => m.kind === "secretary" && m.lastError)) { write(["답이 없음"], "", [], Date.now() - started); continue; }
        console.error(`못 돎  ${round}바퀴 ${q.id}  ${why}`);
        if (++failed >= 3) { console.error("이어서 세 번 못 돌아 멈춥니다. 같은 명령으로 이어서 돌 수 있습니다."); code = 2; break; }
      }
    }
  }
} catch (e) { console.error((e as Error).message); code = 2; }
await finish();
process.exit(code || report());
