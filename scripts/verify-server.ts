/** 눈으로 확인할 때 쓰는 시험 서버. 쓰는 순서는 .claude/skills/verify/SKILL.md 에 있다.
 *   bun scripts/verify-server.ts                  빈 DB 에 프로젝트 둘. 비서와 PM 은 가짜라 보내기·결재·자료를 끝까지 해 볼 수 있다
 *   bun scripts/verify-server.ts --db <DB 파일>   DB 사본을 띄운다(보기만). 원본은 읽기 전용으로 열고, 사본의 폴더·파일 경로는 임시 자리로 바꾼다
 *   bun scripts/verify-server.ts --check          첫째 서버로 프로젝트 바꾸기·대화·보내기·결재·자료를 API 로 돌려 보고 끝낸다
 * 환경을 물려받지 않는 자식 프로세스로 돈다: 임시 HOME, 빈 포트, 가짜 실행 엔진. 실제 AI·키체인·알림·다른 IAMCEO 서버에 닿지 않는다.
 * Ctrl-C(SIGTERM)로 끝내면 임시 폴더를 지운다. 접속 코드는 늘 "code" 이고 이 Mac 안(127.0.0.1)에서만 열린다.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentToolsImpl } from "../server/orchestrator.ts";
import { copyDatabase } from "./db-copy.ts";
import type { Decision, FileDoc, Member, Message, Project, ProjectState } from "../shared/types.ts";

const CODE = "code";
/** 인사는 비서에게, 결재와 자료는 PM 에게 바로 보낸다(비서에게는 그 도구가 없다). 가짜 AI 가 이 글을 보면 그 도구를 부른다. 그 밖의 글에는 '가짜 응답'으로 답한다. */
const SAY = { hello: "인사해 줘", card: "시험 결재 올려 줘", file: "시험 자료 올려 줘" };
const SCRIPT = [
  { when: SAY.hello, text: "안녕하세요. 시험 답입니다.", tools: [{ name: "post", args: { kind: "완료", title: "시험 답이 도착했습니다" } }] },
  { when: SAY.card, tools: [{ name: "ask", args: { title: "시험 결재입니다. 어떻게 할까요?", detail: "확인용 카드입니다.",
    options: [{ k: "a", label: "진행", desc: "추천" }, { k: "b", label: "보류" }] } }] },
  { when: SAY.file, tools: [{ name: "file", args: { title: "시험 자료", content: "# 시험 자료\n\n| 항목 | 값 |\n|---|---|\n| 가 | 1 |\n\n10~20 처럼 물결표가 든 줄." } }] },
];

interface Running { base: string; stop(): Promise<void> }

async function withFakeStaff(root: string): Promise<Running> {
  const { coreSetup } = await import("../tests/fixtures/core-harness.ts");
  const { handleAgentTool, listAgentTools } = await import("../server/agent-tools.ts");
  const first = join(root, "work", "one"), second = join(root, "work", "two");
  for (const dir of [first, second]) mkdirSync(dir, { recursive: true });
  const t = await coreSetup({ home: join(root, "iamceo"), agentTools: { listAgentTools, handleAgentTool } as AgentToolsImpl, script: SCRIPT, secretaryAlways: true, timings: { secretaryChat: { prepTurn: false } } });
  t.store.patchProject(t.project.id, { name: "시험 하나", cwd: first });
  t.orch.adoption.created(t.store.createProject({ name: "시험 둘", cwd: second }).id);
  return { base: t.base, stop: () => t.close() };
}

/** 사본에서 이 Mac 의 실제 폴더·파일을 가리키는 칸을 모두 임시 자리로 바꾼다. 서버가 그 폴더에서 git 이나 정리를 돌리지 못한다. */
function detach(path: string, root: string): void {
  const db = new Database(path);
  try {
    const has = (table: string) => !!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
    for (const { id } of db.query<{ id: string }, []>("SELECT id FROM projects").all()) {
      const dir = join(root, "work", id.replace(/[^A-Za-z0-9_-]/g, "_"));
      mkdirSync(dir, { recursive: true });
      db.query("UPDATE projects SET cwd = ? WHERE id = ?").run(dir, id);
      db.query("UPDATE members SET cwd = ? WHERE project_id = ?").run(dir, id);
    }
    db.query("UPDATE files SET path = NULL").run();
    db.query("UPDATE attachments SET path = ? || id").run(join(root, "missing") + "/");
    if (has("member_context_state")) db.query("UPDATE member_context_state SET rollout_path = NULL").run();
    // 작업본·되돌리기 자리·켜 둔 프로그램(프로세스 번호)은 이 Mac 의 실제 것을 가리키므로 사본에서 뺀다.
    for (const table of ["member_worktrees", "restores", "turn_checkpoints", "member_runs"]) if (has(table)) db.query(`DELETE FROM ${table}`).run();
  } finally { db.close(); }
}

async function withCopy(root: string, source: string): Promise<Running> {
  const { loadConfig, updateConfigFile } = await import("../server/config.ts");
  updateConfigFile({ accessCode: CODE, hosts: ["127.0.0.1"], keepAwake: false });
  const config = loadConfig();
  copyDatabase(source, config.dbPath);
  const { openDb } = await import("../server/db.ts");
  openDb(config.dbPath).close(); // 이주를 먼저 마친 뒤 경로를 바꾼다
  detach(config.dbPath, root);
  const { startOpsRuntime } = await import("../bin/iamceo.ts");
  const { Orchestrator } = await import("../server/orchestrator.ts");
  const runtime = await startOpsRuntime(config, {
    // 실행 엔진이 없으므로 팀장을 띄우거나 글을 넣지 못한다. 알림도 보내지 않고 정리·백업도 돌지 않는다.
    createOrchestrator: (settings, store) => new Orchestrator({ config: settings, store, runners: new Map() }),
    client: { send: async () => ({ state: "unavailable" as const, reason: "verify" }), status: () => [], close() {} },
    maintenanceDelayMs: 2_000_000_000,
  });
  return { base: `http://127.0.0.1:${runtime.server.port}`, stop: () => runtime.stop() };
}

/** SKILL.md 의 API 확인을 차례로 돌린다. 하나라도 어긋나면 던진다. */
async function check(base: string): Promise<void> {
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(base + path, { method, headers: { Authorization: `Bearer ${CODE}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return await response.json() as T;
  };
  const until = async <T>(what: string, read: () => Promise<T | undefined>): Promise<T> => {
    for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(100)) { const value = await read(); if (value !== undefined) { console.log(`ok  ${what}`); return value; } }
    throw new Error(`시간 초과: ${what}`);
  };
  const { projects } = await api<{ projects: Project[] }>("GET", "/api/bootstrap");
  const [one, two] = [projects.find(p => p.name === "시험 하나")!, projects.find(p => p.name === "시험 둘")!];
  const state = (id: string) => api<{ state: ProjectState }>("GET", `/api/sync?projectId=${id}`).then(sync => sync.state);
  const page = (id: string) => api<{ items: Message[] }>("GET", `/api/projects/${id}/messages/page`).then(value => value.items);
  const say = (text: string, targetMemberId?: string) => api<Message>("POST", `/api/projects/${one.id}/messages`, { id: crypto.randomUUID(), text, ...(targetMemberId ? { targetMemberId } : {}) });
  await until("프로젝트 바꾸기", async () => (await state(one.id)).project.id === one.id && (await state(two.id)).project.id === two.id ? true : undefined);
  const sent = await say(SAY.hello);
  await until("보내기: 글이 한 번만 전달됨", async () => (await page(one.id)).filter(m => m.id === sent.id && m.delivery === "delivered").length === 1 ? true : undefined);
  await until("대화: 답이 보임", async () => (await page(one.id)).find(m => m.body.includes("시험 답이 도착했습니다") || m.title?.includes("시험 답이 도착했습니다")));
  if (!(await state(one.id)).members.some(m => m.kind === "secretary")) throw new Error("비서가 없다");
  if ((await page(two.id)).some(m => m.id === sent.id)) throw new Error("다른 프로젝트의 대화에 글이 섞였다");
  const pm = await api<Member>("POST", `/api/projects/${one.id}/conductor/start`);
  await say(SAY.card, pm.id);
  const card = await until("결재: 카드가 올라옴", async () => (await state(one.id)).decisions.find((d: Decision) => d.title.startsWith("시험 결재")));
  await api("POST", `/api/decisions/${card.id}/answer`, { choice: "a" });
  await until("결재: 답이 남음", async () => (await api<Decision>("GET", `/api/decisions/${card.id}`)).choice === "a" ? true : undefined);
  await say(SAY.file, pm.id);
  const file = await until("자료: 목록에 보임", async () => (await state(one.id)).files.find((f: FileDoc) => f.title === "시험 자료"));
  await until("자료: 본문이 열림", async () => (await api<FileDoc>("GET", `/api/files/${file.id}`)).body.includes("물결표") ? true : undefined);
  await until("팀장이 쉬는 상태로 돌아옴", async () => (await state(one.id)).members.every((m: Member) => m.status !== "working") ? true : undefined);
}

async function child(root: string, source: string | null, once: boolean): Promise<void> {
  if (process.env.IAMCEO_TEST !== "1" || process.env.HOME !== join(root, "home") || process.env.IAMCEO_HOME !== join(root, "iamceo")) throw new Error("격리한 환경에서만 돈다");
  const running = source ? await withCopy(root, source) : await withFakeStaff(root);
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= running.stop();
  if (once) { try { await check(running.base); } finally { await stop(); } return; }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void stop().finally(() => process.exit(0)); });
  console.log(`READY ${running.base}  접속 코드 ${CODE}  임시 폴더 ${root}`);
}

async function main(args: string[]): Promise<number> {
  const at = args.indexOf("--db"), once = args.includes("--check");
  const source = at >= 0 ? resolve(args[at + 1] ?? "") : null;
  const known = args.filter((arg, i) => arg === "--db" || arg === "--check" || (at >= 0 && i === at + 1));
  if (known.length !== args.length || (source && (once || !statSync(source, { throwIfNoEntry: false })?.isFile()))) {
    console.error("쓰는 법: bun scripts/verify-server.ts [--check | --db <DB 파일>]");
    return 2;
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-verify-")));
  try {
    for (const dir of ["home", "iamceo", "claude", "codex", "gemini", "state", "config", "cache", "tmp", "work"]) mkdirSync(join(root, dir), { mode: 0o700 });
    const nowhere = "/usr/bin/false";
    const env = {
      PATH: "/usr/bin:/bin", LANG: "ko_KR.UTF-8", HOME: join(root, "home"), TMPDIR: join(root, "tmp"),
      IAMCEO_TEST: "1", IAMCEO_PORT: "0", IAMCEO_HOME: join(root, "iamceo"),
      IAMCEO_CORE_SOCKET: join(root, "no-core.sock"), IAMCEO_HERDR_SOCKET: join(root, "no-herdr.sock"),
      IAMCEO_CORE_BIN: nowhere, IAMCEO_CLAUDE_BIN: nowhere, IAMCEO_CODEX_BIN: nowhere, IAMCEO_GEMINI_BIN: nowhere, HERDR_BIN_PATH: nowhere,
      CLAUDE_CONFIG_DIR: join(root, "claude"), CODEX_HOME: join(root, "codex"), IAMCEO_GEMINI_HOME: join(root, "gemini"),
      XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    };
    const server = Bun.spawn([process.execPath, import.meta.path, "--child", root, source ?? "", once ? "once" : ""], {
      cwd: resolve(import.meta.dir, ".."), env, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => server.kill("SIGTERM"));
    return await server.exited;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === "--child") { await child(args[1]!, args[2] || null, args[3] === "once"); if (args[3] === "once") process.exit(0); }
    else process.exit(await main(args));
  } catch (error) { console.error(`verify-server: ${error instanceof Error ? error.message : error}`); process.exit(1); }
}
