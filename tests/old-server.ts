// 옛 판 서버의 DB 를 지어내는 틀. 세 가지 길이 있다.
// - historicalDb: 지금 코드의 이주를 앞에서부터 그 판까지만 돌린다(빠르다. 보통 시험).
// - OLD_SHAPES: 공개한 판들이 남긴 DB 의 여섯 모양(판 번호와 보조 표가 있고 없음).
// - oldCode: 공개 태그의 진짜 코드를 임시 폴더에 꺼내 그 openDb 로 연다(태그마다 1초 안. 보통 시험은 SAMPLE_TAGS 만, 모든 판은 scripts/old-server-db.ts).
// 넣는 글은 모두 지어낸 것이다. 실제 서버나 AI CLI 는 부르지 않는다.
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureErrorCodeColumns, ensureProjectRules, ensureRevisionColumns, ensureSecretarySchema, ensureServerTextColumns, MIGRATIONS } from "../server/db.ts";

const ROOT = realpathSync(join(import.meta.dir, ".."));

/** 공개한 판. */
export const RELEASED_TAGS = ["v0.1.0", "v0.2.0", "v0.2.1", "v0.2.2", "v0.2.3", "v0.2.4", "v0.2.5", "v0.2.6", "v0.2.7", "v0.2.8", "v0.2.9", "v0.2.10", "v0.2.11", "v0.2.12", "v0.2.13", "v0.3.3", "v0.3.4", "v0.4.0"] as const;
/** 보통 시험에서 여는 대표 판: 실행 기록이 없던 때, 상시 규칙이 없던 때, 비서가 없던 마지막 판, 비서를 끌 수 있던 마지막 판. */
export const SAMPLE_TAGS = ["v0.1.0", "v0.2.6", "v0.2.13", "v0.3.4"] as const;

const git = (...args: string[]) => Bun.spawnSync(["git", "-C", ROOT, ...args], { stdout: "pipe", stderr: "pipe" });
/** 이 저장소에 그 태그가 있는가. 얕게 받은 저장소(CI)에는 없다. */
export const hasTag = (tag: string): boolean => git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`).exitCode === 0;

/** 공개 태그의 코드. 다 쓰면 remove 로 지운다. */
export function oldCode(tag: string): { open(path: string): number; remove(): void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-old-")));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    // db.ts 는 0.2.2 부터 store.ts 를 거쳐 서버 코드 전체를 읽는다. 실행 엔진의 판 기록도 그때 읽는 파일이다.
    const lock = "vendor/herdr-core/release-lock.json", hasLock = git("cat-file", "-e", `${tag}:${lock}`).exitCode === 0;
    const tar = git("archive", "--format=tar", tag, "server", "shared", "package.json", ...(hasLock ? [lock] : []));
    if (tar.exitCode !== 0) throw new Error(`${tag} 의 코드를 꺼내지 못했습니다: ${tar.stderr.toString().trim()}`);
    const out = Bun.spawnSync(["tar", "-xf", "-", "-C", dir], { stdin: tar.stdout, stderr: "pipe" });
    if (out.exitCode !== 0) throw new Error(`${tag} 의 코드를 풀지 못했습니다: ${out.stderr.toString().trim()}`);
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    writeFileSync(join(dir, "open.ts"), `import { openDb } from "./server/db.ts";
const db = openDb(process.argv[2]!);
console.log("version=" + db.query("PRAGMA user_version").get().user_version);
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
process.exit(0);
`);
    mkdirSync(join(dir, "home"));
  } catch (e) { remove(); throw e; }
  return {
    remove,
    /** 그 판의 openDb 로 연다(없으면 만든다). DB 판 번호를 돌려준다. */
    open(path) {
      const run = Bun.spawnSync([process.execPath, join(dir, "open.ts"), path], { cwd: dir, stdout: "pipe", stderr: "pipe",
        env: { PATH: process.env.PATH ?? "", HOME: join(dir, "home"), IAMCEO_HOME: join(dir, "home"), TMPDIR: tmpdir() } });
      const version = /version=(\d+)/.exec(run.stdout.toString())?.[1];
      if (run.exitCode !== 0 || !version) throw new Error(`${tag} 의 코드가 DB 를 열지 못했습니다: ${run.stderr.toString().trim().slice(-500)}`);
      return Number(version);
    },
  };
}

/** 이주를 앞에서부터 target 까지 돌린 DB. seed 는 첫 판을 만든 바로 뒤(같은 거래)에 부른다: 그 뒤의 이주가 그 자료를 정말로 옮긴다. */
export function historicalDb(path: string, target: number, seed: (db: Database) => void = () => {}): Database {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA foreign_keys = ON");
  for (let v = 0; v < target; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      if (v === 0) seed(db);
    })();
  }
  return db;
}

export interface OldShape { name: string; build(path: string): Database; fill?: FillOptions }
const at33 = (path: string, ...more: ((db: Database) => unknown)[]): Database => {
  const db = historicalDb(path, 33);
  for (const ensure of more) ensure(db);
  return db;
};
const upTo027 = [ensureErrorCodeColumns, ensureServerTextColumns, ensureProjectRules, ensureRevisionColumns];
export const OLD_SHAPES: readonly OldShape[] = [
  { name: "판 12(0.1.0): 실행 기록 표 없음", build: path => historicalDb(path, 12), fill: { oldBackend: true } },
  { name: "판 31(0.2.0·0.2.1)", build: path => historicalDb(path, 31) },
  { name: "판 33, 상시 규칙 표 없음(0.2.2~0.2.6)", build: path => at33(path, ensureErrorCodeColumns, ensureServerTextColumns) },
  { name: "판 33, 상시 규칙 있고 비서 표 없음(0.2.7~0.2.13)", build: path => at33(path, ...upTo027) },
  { name: "판 33, 비서 표 있고 켠 적 없음(0.3.x)", build: path => at33(path, ...upTo027, ensureSecretarySchema) },
  { name: "판 33, 비서를 쓰다 끔(0.3.x)", build: path => at33(path, ...upTo027, ensureSecretarySchema), fill: { secretary: "off" } },
];

export interface FillOptions {
  /** 총괄이 0.1.0 의 옛 실행기에서 돈다. */
  oldBackend?: boolean;
  /** off: 비서(Claude)를 쓰다 껐다. on: 가게 프로젝트가 이미 비서와 일한다. */
  secretary?: "off" | "on";
  /** 지금(전환 바로 앞)으로 볼 때. */
  now?: number;
}

/** 그 판에 있는 칸만 골라 한 줄을 넣는다. 표가 없으면 넣지 않는다. */
export function insertRow(db: Database, table: string, row: Record<string, string | number | null>): boolean {
  const has = new Set(db.query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)").all(table).map(c => c.name));
  const keys = Object.keys(row).filter(key => has.has(key));
  if (!keys.length) return false;
  db.query(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map(key => row[key]!));
  return true;
}

/**
 * 비서 없이 쓰던 사람의 서버. 프로젝트 다섯:
 * - hq 본사 · shop 가게(총괄이 대표 글을 받아 일하는 중이고, 줄 선 대표 글·보고·결재 답·할 일이 있다) · blog 블로그(쉬고 있다. 편입으로 실행이 켜졌고 총괄이 없다)
 * - empty 만들기만 한 곳 · old 보관한 곳
 */
export function fillOldServer(db: Database, opts: FillOptions = {}): void {
  const now = opts.now ?? Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const backend = opts.oldBackend ? "headless" : "core";
  const project = (id: string, name: string, more: Record<string, string | number | null> = {}) => insertRow(db, "projects",
    { id, name, cwd: `/fixture/${id}`, backend, permission_mode: "default", runner_enabled: 1, chief_cli: "claude", created_at: ago(90_000), updated_at: ago(60), ...more });
  const member = (id: string, projectId: string, kind: string, name: string, more: Record<string, string | number | null> = {}) => insertRow(db, "members",
    { id, project_id: projectId, handle: id.replaceAll("_", "-"), name, role: "", kind, origin: "runner", cli: "claude", backend, status: "idle", cwd: `/fixture/${projectId}`, session_id: `session-${id}`, pane_id: `pane-${id}`,
      token: `token-${id}`, created_at: ago(80_000), updated_at: ago(60), ...more });
  const message = (id: string, projectId: string, min: number, row: Record<string, string | number | null>) => insertRow(db, "messages",
    { id, project_id: projectId, at: ago(min), mine: 0, who: "", kind: "알림", title: "", body: "", attachments: "[]", ...row });
  const delivery = (id: string, projectId: string, memberId: string, min: number, row: Record<string, string | number | null>) => {
    insertRow(db, "deliveries", { id, project_id: projectId, member_id: memberId, kind: "system", text: "", wake: 1, urgent: 0, status: "queued", created_at: ago(min), delivered_at: row.status === "delivered" ? ago(min) : null, ...row });
    // 판 13 뒤에는 전달마다 확인 줄이 하나 있다(그 앞의 것은 이주가 만든다).
    insertRow(db, "delivery_recovery", { delivery_id: id, updated_at: ago(min) });
  };
  db.transaction(() => {
    project("hq", "본사", { is_hq: 1 });
    member("root", "hq", "root", "본사 AI");
    project("shop", "가게");
    member("lead", "shop", "conductor", "가게 총괄", { status: "working" });
    member("maker", "shop", "worker", "결제 담당", { cli: "codex", status: "working" });
    member("tester", "shop", "worker", "비서", { status: "asleep" });
    message("m_ask", "shop", 4_000, { mine: 1, who: "나", kind: "나", body: "결제 화면을 새로 만들어 줘", delivery: "delivered" });
    message("m_said", "shop", 3_990, { member_id: "lead", who: "가게 총괄", kind: "답변", body: "결제 담당에게 맡겼습니다" });
    message("m_done", "shop", 3_000, { member_id: "maker", who: "결제 담당", kind: "완료", title: "첫 화면", body: "첫 화면을 만들었습니다" });
    delivery("d_order_done", "shop", "maker", 3_980, { kind: "instruction", text: "[총괄] 결제 담당에게\n할 일: 첫 화면", status: "delivered", assigned_by: "lead" });
    delivery("d_order", "shop", "maker", 200, { kind: "instruction", text: "[총괄] 결제 담당에게\n할 일: 영수증", status: "delivered", assigned_by: "lead" });
    // 총괄이 받아 일하는 중인 대표 글.
    message("m_now", "shop", 30, { mine: 1, who: "나", kind: "나", body: "영수증은 어떻게 돼?", delivery: "delivered" });
    delivery("d_now", "shop", "lead", 30, { kind: "user_message", text: "[대표] \"영수증은 어떻게 돼?\"\n#m_now", status: "delivered", ref_type: "message", ref_id: "m_now" });
    insertRow(db, "execution_journal", { run_id: "run_now", member_id: "lead", project_id: "shop", generation: 0, terminal_identity_json: JSON.stringify({ sessionGeneration: 0 }), turn: 1, delivery_ids_json: '["d_now"]',
      phase: "running", input_received_at: ago(30), started_at: ago(30), created_at: ago(30), updated_at: ago(29) });
    // 총괄 앞에 줄 선 것 여섯: 대표 글 둘 사이에 총괄이 받아야 할 것이 섞여 있다.
    delivery("d_report", "shop", "lead", 20, { kind: "report", text: "[보고 비서] 완료: 점검", ref_type: "message", ref_id: "m_done" });
    message("m_wait1", "shop", 18, { mine: 1, who: "나", kind: "나", body: "로고도 바꿔 줘", target_member_id: "lead", target_name: "가게 총괄", delivery: "held", delivery_note: "승인 창 앞" });
    delivery("d_wait1", "shop", "lead", 18, { kind: "user_message", text: "[대표 직접] \"로고도 바꿔 줘\"\n#m_wait1", status: "held", hold_reason: "blocked", ref_type: "message", ref_id: "m_wait1" });
    insertRow(db, "decisions", { id: "c_answered", project_id: "shop", member_id: "lead", who: "가게 총괄", title: "색을 정해 주세요", detail: "", options: "[]", status: "answered", note: "파랑", created_at: ago(100), answered_at: ago(17) });
    delivery("d_answer", "shop", "lead", 17, { kind: "answer", text: "[대표 답(원문) '색을 정해 주세요'] \"파랑\" #c_answered", ref_type: "decision", ref_id: "c_answered" });
    message("m_wait2", "shop", 16, { mine: 1, who: "나", kind: "나", body: "이 그림으로", delivery: "queued",
      attachments: JSON.stringify([{ id: "a_logo", name: "logo.png", mime: "image/png", size: 4, url: "/files/a_logo", path: "/fixture/none/logo.png", isImage: true }]) });
    delivery("d_wait2", "shop", "lead", 16, { kind: "user_message", text: "[대표] \"이 그림으로\"\n#m_wait2", ref_type: "message", ref_id: "m_wait2" });
    insertRow(db, "todos", { id: "t_done", project_id: "shop", title: "도메인 사기", done: 1, done_at: ago(15), created_at: ago(500) });
    insertRow(db, "todos", { id: "t_open", project_id: "shop", title: "사업자 번호 알려 주기", done: 0, created_at: ago(400) });
    delivery("d_todo", "shop", "lead", 15, { kind: "todo_done", text: "[할 일 완료] 도메인 사기", ref_type: "todo", ref_id: "t_done", wake: 0 });
    delivery("d_system", "shop", "lead", 14, { kind: "system", text: "[시스템] 판 정리", wake: 0 });
    insertRow(db, "decisions", { id: "c_open", project_id: "shop", member_id: "maker", who: "결제 담당", title: "카드사를 골라 주세요", detail: "둘 가운데 하나", options: "[]", status: "open", created_at: ago(120) });
    insertRow(db, "work", { id: "w_now", project_id: "shop", sec: "doing", title: "영수증 만들기", sort_order: 0, created_at: ago(200), updated_at: ago(200) });
    insertRow(db, "project_rules", { id: "r_one", project_id: "shop", added_by: "가게 총괄", text: "글은 짧게 쓴다", quote: "글은 짧게", source_id: "m_ask", created_at: ago(3_000) });

    // 0.4.0 부터 있는 예약과 그 실행 기록. 표가 없는 판에는 넣지 않는다.
    insertRow(db, "schedules", { id: "sch_week", project_id: "shop", title: "주간 보고", quote: "월요일마다 매출을 정리해 줘", source_ids_json: '["m_ask"]', repeat: "weekly", weekdays_json: "[1]", local_time: "09:00", time_zone: "Asia/Seoul",
      next_at: now + 3 * 86_400_000, state: "active", revision: 1, ever_repeat: 1, create_key: "fixture-week", created_by: "lead", created_at: now - 9 * 86_400_000, updated_at: now - 86_400_000 });
    insertRow(db, "schedule_runs", { id: "sr_week", schedule_id: "sch_week", project_id: "shop", due_at: now - 4 * 86_400_000, repeat: "weekly", outcome: "sent", message_id: "m_ask", created_at: now - 4 * 86_400_000 });

    project("blog", "블로그", { runner_by_adopt: 1 });
    message("b_ask", "blog", 20_000, { mine: 1, who: "나", kind: "나", body: "글 목록을 보여 줘", delivery: "delivered" });
    project("empty", "빈 곳");
    project("old", "보관한 곳", { archived: 1, archived_at: ago(10_000) });
    member("old_lead", "old", "conductor", "보관한 곳 총괄", { status: "asleep" });
    message("o_ask", "old", 30_000, { mine: 1, who: "나", kind: "나", body: "여기까지 하자", delivery: "delivered" });
    if (opts.secretary) {
      member("sec", "shop", "secretary", "가게 비서", { handle: "secretary", status: opts.secretary === "on" ? "idle" : "asleep" });
      db.query("INSERT INTO settings (key, value) VALUES ('secretaryMode', ?)").run(JSON.stringify({ shop: { enabled: opts.secretary === "on", cli: "claude", model: "sonnet" } }));
      message("m_sec", "shop", 2_000, { member_id: "sec", who: "가게 비서", kind: "답변", body: "네, 맡겨 둘게요" });
      insertRow(db, "member_context_state", { member_id: "sec", generation: 0, binding_nonce: "fixture", rollout_offset: 0, baseline_json: JSON.stringify({ secretaryHandover: { sessionId: "session-sec" }, kept: 1 }), updated_at: ago(2_000) });
    }
    db.query("INSERT INTO settings (key, value) VALUES ('backend', '\"core\"') ON CONFLICT(key) DO NOTHING").run();
  })();
}

/** 전환 앞뒤에 같아야 하는 것: 있던 글·결재·할 일·진행판·규칙과 직원의 이름·세션. */
export function keepsake(db: Database): Record<string, unknown[]> {
  const table = (name: string, columns: string, where = "") => db.query(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?`).get(name) ? db.query(`SELECT ${columns} FROM ${name} ${where} ORDER BY id`).all() : [];
  return {
    messages: table("messages", "id, project_id, at, mine, member_id, who, kind, title, body, attachments", "WHERE kind <> '알림'"),
    decisions: table("decisions", "id, status, title, note"), todos: table("todos", "id, title, done"), work: table("work", "id, sec, title"), rules: table("project_rules", "id, text"),
    schedules: table("schedules", "id, title, quote, repeat, local_time, next_at, state"), scheduleRuns: table("schedule_runs", "id, schedule_id, due_at, outcome, message_id"),
    members: table("members", "id, handle, name, kind, cli, session_id", "WHERE kind <> 'secretary'"),
  };
}
