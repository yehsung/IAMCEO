// D8 진단 파일: 버전·서비스 상태·점검표·로그 끝부분·멈춤 기록·백업 상태를 한 폴더와 zip 에 모은다.
// 대화·결재·할 일·전달의 본문, 첨부, 접속 코드, 팀장 열쇠, 알림 토큰, 환경 변수 값은 들어가지 않는다(여기서 확인한다).
// POST /api/diagnose 는 이 Mac 에서 온 요청만 받는다. `iamceo diagnose` 는 서버가 꺼져 있어도 만든다.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { DiagnoseResult } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile, VERSION, type Config } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { buildZip, createDiagnostics, redact, serviceSummary } from "../server/diagnose.ts";
import { doctorReport } from "../server/doctor.ts";
import { startServer, type RunningServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { Store } from "../server/store.ts";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const ACCESS = "accesscode-SECRET-7k2m9q";
const BODY = "대화본문-SECRET-결제 실패 화면 문구";
const DECISION = "결재본문-SECRET-어느 쪽으로 할까요";
const DELIVERY = "전달본문-SECRET-이 일을 맡아 주세요";
const ATTACHMENT = "첨부내용-SECRET-pdf-bytes";
const PUSH = "pushtoken-SECRET-0123456789abcdef";
const GLANCE_TOKEN = "glance-fixture-token-0123";
const ENV_VALUE = "envvalue-SECRET-do-not-copy";

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** 비밀이 고루 든 데이터 홈. 서버 없이 Store 로 채운다. */
function seededHome() {
  const home = temp("iamceo-diagnose-");
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: ACCESS }, env);
  // Antigravity CLI(Gemini)는 깔려 있지 않은 Mac 으로 둔다. 정해 주지 않으면 설정이 이 Mac 의 진짜 agy 를 찾아 점검표가 Mac 마다 달라진다.
  const config: Config = { ...loadConfig(env), hosts: ["127.0.0.1"], hostsAuto: true, geminiBin: join(home, "no-such-agy") };
  const bus = new Bus();
  const store = new Store(openDb(config.dbPath), bus);
  const project = store.createProject({ name: "진단 시험", cwd: home });
  const member = store.createMember({ projectId: project.id, handle: "pay", name: "결제 연동", kind: "worker" });
  store.db.query("UPDATE members SET last_error = ? WHERE id = ?").run(`control_unknown: 화면 ${BODY}`, member.id);
  const token = store.db.query<{ token: string }, [string]>("SELECT token FROM members WHERE id = ?").get(member.id)!.token;
  store.createMessage({ projectId: project.id, kind: "나", mine: true, body: BODY });
  store.createMessage({ projectId: project.id, kind: "질문", memberId: member.id, body: DECISION, title: DECISION });
  const at = new Date().toISOString();
  store.db.query("INSERT INTO deliveries (id,project_id,member_id,kind,text,status,hold_reason,created_at,last_error) VALUES ('dl_1',?,?,'message',?,'held','runner_off',?,?)")
    .run(project.id, member.id, DELIVERY, at, `오류 ${DELIVERY}`);
  store.db.query(`INSERT INTO push_devices (id,label,platform,bundle_id,environment,token,authorization,enabled,state,registered_at,last_seen_at,expires_at)
    VALUES ('device','기기','ios','com.yehsung.iamceo','sandbox',?,'authorized',1,'active',?,?,?)`).run(PUSH, at, at, "2027-01-01T00:00:00.000Z");
  store.db.query("INSERT INTO glance_subscriptions (device_id,kind,token,environment,registered_at,updated_at) VALUES ('device','widget',?,'sandbox',?,?)").run(GLANCE_TOKEN, at, at);
  mkdirSync(config.uploadsDir, { recursive: true });
  writeFileSync(join(config.uploadsDir, "upload.bin"), ATTACHMENT);
  const logs = join(home, "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "server.log"), [
    "2026-11-13T00:00:00.000Z [startup] ready durationMs=120.0 pid=1 version=0.2.4",
    `2026-11-13T00:00:01.000Z 접속 코드 ${ACCESS} 를 잘못 찍은 줄`,
    `2026-11-13T00:00:02.000Z 팀장 열쇠 ${token}`,
    `2026-11-13T00:00:02.500Z 위젯 토큰 ${GLANCE_TOKEN}`,
    "2026-11-13T00:00:03.000Z Authorization: Bearer abcdefgh12345678",
    "2026-11-13T00:00:04.000Z [loop-monitor] timer:onTick count=3 maxMs=812.0",
    "",
  ].join("\n"));
  writeFileSync(join(logs, "server.err.log.1"), "2026-11-12T23:59:00.000Z [crash-guard] 2026-11-12T23:59:00.000Z uncaughtException — 서버는 계속 돕니다\n");
  return { home, config, store, bus, project, member, token };
}

/** 시험의 DB 연결을 닫고 파일을 새로 옮겨 둔다. 닫은 연결이 늦게 풀려도 다음 연결이 혼자 잠글 수 있다. */
function detachDb(t: { store: Store; config: Config }): void {
  const path = t.config.dbPath;
  t.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  t.store.db.close();
  copyFileSync(path, `${path}.copy`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
  renameSync(`${path}.copy`, path);
  // 평소처럼 옆 파일(-wal·-shm)을 남긴다. 없으면 읽기 전용 연결이 열지 못한다.
  const once = new Database(path);
  once.exec("SELECT COUNT(*) FROM members");
  once.close(true);
}
/** 다른 프로세스가 DB 를 혼자 쥔 것과 같다. 읽기도 SQLITE_BUSY 가 된다. */
function lockDb(path: string): Database {
  const holder = new Database(path);
  holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE; UPDATE members SET updated_at = updated_at; COMMIT");
  return holder;
}

/** 폴더 안 모든 파일의 글. */
function folderText(dir: string): string {
  let out = "";
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    out += entry.isDirectory() ? folderText(path) : `\n--- ${entry.name}\n${readFileSync(path, "utf8")}`;
  }
  return out;
}

/** 이 파일이 만든 zip(deflate)만 푼다. */
function unzip(buffer: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26), extra = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const data = buffer.subarray(offset + 30 + nameLength + extra, offset + 30 + nameLength + extra + size);
    files.set(name, (method === 8 ? inflateRawSync(data) : data).toString("utf8"));
    offset += 30 + nameLength + extra + size;
  }
  return files;
}

const SECRETS = (token: string) => [ACCESS, BODY, DECISION, DELIVERY, ATTACHMENT, PUSH, GLANCE_TOKEN, ENV_VALUE, token, "abcdefgh12345678", "결제 실패 화면"];

describe("진단 파일 만들기", () => {
  test("필요한 것은 모으고, 본문·첨부·접속 코드·열쇠·알림 토큰·환경 변수 값은 넣지 않는다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    process.env.IAMCEO_DIAG_SECRET = ENV_VALUE;
    cleanups.push(() => { delete process.env.IAMCEO_DIAG_SECRET; });
    const now = new Date("2026-11-13T03:04:05.000Z");
    // 합치기(L): 전달 펌프의 판정이 팀장 줄에 실린다.
    t.store.recordPumpVerdict(t.member.id, { code: "runner_off" }, Date.parse("2026-11-13T03:00:00.000Z"));
    const result = await createDiagnostics({
      home: t.home, dbPath: t.config.dbPath, config: t.config, db: t.store.db, source: "server",
      versions: { server: VERSION, buildId: "build-1" },
      doctor: null, server: { ready: true, pid: 1 },
      service: async () => serviceSummary("gui/501/com.iamceo.server = {\n\tstate = running\n\tpid = 99\n\tenvironment = {\n\t\tIAMCEO_DIAG_SECRET => envvalue-SECRET-do-not-copy\n\t}\n\tlast exit code = 0\n}\n"),
      crashReportsDir: null, now,
    });
    expect(result.createdAt).toBe(now.toISOString());
    expect(result.path.startsWith(join(t.home, "diagnostics") + "/")).toBe(true);
    expect(result.path.endsWith(".zip")).toBe(true);
    expect(result.sizeBytes).toBe(statSync(result.path).size);
    const dir = result.path.slice(0, -".zip".length);
    expect(statSync(join(t.home, "diagnostics")).mode & 0o777).toBe(0o700);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(result.path).mode & 0o777).toBe(0o600);
    for (const name of ["README.txt", "summary.json", "service.txt", "database.json", "backups.json", "events.txt", "logs/server.log.txt", "logs/server.err.log.1.txt"]) {
      expect(existsSync(join(dir, name))).toBe(true);
      expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    }

    const text = folderText(dir);
    const zipped = unzip(readFileSync(result.path));
    const base = dir.split("/").at(-1)!;
    expect([...zipped.keys()].every(name => name.startsWith(`${base}/`))).toBe(true);
    expect(zipped.get(`${base}/summary.json`)).toBe(readFileSync(join(dir, "summary.json"), "utf8"));
    const all = text + [...zipped.values()].join("\n");
    for (const secret of SECRETS(t.token)) expect(all).not.toContain(secret);

    // 모은 것: 버전, 비밀 아닌 설정, 서비스 줄, 멈춤 기록, DB 요약.
    const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
    expect(summary.versions).toMatchObject({ server: VERSION, buildId: "build-1" });
    expect(summary.config).toMatchObject({ home: t.home, hosts: ["127.0.0.1"] });
    expect(summary.config.accessCode).toBeUndefined();
    expect(summary.environmentNames).toContain("IAMCEO_DIAG_SECRET");
    expect(readFileSync(join(dir, "service.txt"), "utf8")).toBe("state = running\npid = 99\nlast exit code = 0\n");
    const events = readFileSync(join(dir, "events.txt"), "utf8");
    expect(events).toContain("[startup] ready");
    expect(events).toContain("[loop-monitor] timer:onTick");
    expect(events).toContain("[crash-guard]");
    expect(events.indexOf("[crash-guard]")).toBeLessThan(events.indexOf("[startup]"));
    expect(readFileSync(join(dir, "logs/server.log.txt"), "utf8")).toContain("접속 코드 [가림] 를 잘못 찍은 줄");
    const database = JSON.parse(readFileSync(join(dir, "database.json"), "utf8"));
    expect(database.schemaVersion).toBeGreaterThan(0);
    expect(database.rowCounts.messages).toBe(2);
    expect(database.members).toHaveLength(1);
    expect(database.members[0]).toMatchObject({ id: t.member.id, kind: "worker", errorCode: "control_unknown" });
    expect(database.members[0].name).toBeUndefined();
    expect(database.members[0].pumpVerdict).toEqual({ code: "runner_off", since: "2026-11-13T03:00:00.000Z", overdueAt: null });
    expect(database.openDeliveries).toEqual([expect.objectContaining({ id: "dl_1", status: "held", hold_reason: "runner_off", errorCode: "text" })]);
    expect(database.openDeliveries[0].text).toBeUndefined();
    expect(database.pushDevices).toEqual([{ environment: "sandbox", state: "active", enabled: 1, n: 1 }]);
    expect(database.projects[0].name).toBeUndefined();
  });

  test("새로 담는 사건 줄에는 git 원문·파일 이름·폴더 경로가 없고, 무엇이 실패했는지는 남는다. 예전부터 담던 줄은 그대로다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    const logs = join(t.home, "logs"), at = "2026-12-01T00:00:00.000Z", folder = "/Users/someone/My (Secret), Project";
    const pairs = [
      ["[worktree] merge failed (code 1): error: Your local changes to 'plan-secret.md' would be overwritten", "[worktree] merge failed (code 1)"],
      ["[worktree] worktree add failed (code -1, timed out): fatal: https://user:ghp_fixture@github.com/a.git", "[worktree] worktree add failed (code -1, timed out)"],
      [`[worktree] wt_1 (one): could not move ${folder} to .iamceo-trash`, "[worktree] wt_1 (one): could not move [경로] to .iamceo-trash"],
      [`[worktree] wt_1: merge into ${folder} may still be running (git alive); will check again`, "[worktree] wt_1: merge into [경로] may still be running (git alive); will check again"],
      [`[worktree] wt_1: merge left ${folder} mid-merge`, "[worktree] wt_1: merge left [경로] mid-merge"],
      [`[worktree] ${folder}: autostash 0123abcd was not applied`, "[worktree] [경로]: autostash 0123abcd was not applied"],
      ["[worktree] wt_1 (one): iamceo/one has commits outside origin/main and the archive; kept the branch", "[worktree] wt_1 (one): iamceo/one has commits outside origin/main and the archive; kept the branch"],
      [`[build] 자리를 적지 못했습니다(다시 켜면 잊습니다): ENOENT: no such file or directory, rename '${folder}/a' -> '${folder}/b'`, "[build] 자리를 적지 못했습니다(다시 켜면 잊습니다): ENOENT: no such file or directory, rename '[경로]' -> '[경로]'"],
      [`[storage] 작업 폴더를 재지 못했습니다: 모르는 문장 ${folder} 의 뒤`, "[storage] 작업 폴더를 재지 못했습니다: 모르는 문장 [경로]"],
      ["[storage] 작업 폴더 3개 1.2GB (파일 10개를 2초에 확인)", "[storage] 작업 폴더 3개 1.2GB (파일 10개를 2초에 확인)"],
      ["[core] socket /tmp/fixture.sock closed", "[core] socket /tmp/fixture.sock closed"],
    ] as const;
    for (const name of ["server.log.1", "server.err.log.1", "server.err.log"]) rmSync(join(logs, name), { force: true });
    writeFileSync(join(logs, "server.log"), pairs.map(([line]) => `${at} ${line}\n`).join(""));
    const made = await createDiagnostics({ home: t.home, dbPath: t.config.dbPath, config: t.config, db: t.store.db, source: "server", versions: { server: "0.4.0" }, doctor: null, service: async () => null, crashReportsDir: null });
    const out = made.path.replace(/\.zip$/, "");
    expect(readFileSync(join(out, "events.txt"), "utf8").trimEnd().split("\n")).toEqual(pairs.map(([, line]) => `server.log: ${at} ${line}`));
    expect(readFileSync(join(out, "logs", "server.log.txt"), "utf8")).not.toContain("ghp_fixture");
  });

  test("늘 쌓이는 줄이 드문 사건을 밀어내지 않는다. 파일마다 몫을 나누고 차례와 가리기는 그대로다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    const logs = join(t.home, "logs"), at = (n: number) => new Date(Date.parse("2026-12-01T00:00:00.000Z") + n * 1000).toISOString();
    const out: string[] = [`${at(0)} [startup] ready pid=1`, `${at(1)} [backup] 백업을 만들었습니다`, `${at(2)} [https] https://sample-mac.tail0000.ts.net → http://127.0.0.1:7878 를 켰습니다`,
      `${at(3)} [storage] 오래된 안쪽 기록 정리`, `${at(4)} [worktree] w1: git 막기 훅을 만들지 못했습니다 ${t.token}`, `${at(5)} [db] 사용량 표를 만들지 못했습니다(다음 시작 때 다시 합니다, SQLITE_FULL)`, `${at(6)} [build] 자리를 살피지 못했습니다: ${ACCESS}`];
    for (let i = 0; i < 3000; i++) out.push(`${at(10 + i)} [vitals] rss=${i}`);
    out.push(`${at(4000)} [shutdown] signal=SIGTERM`, `${at(4001)} 머리표가 없는 줄`, "");
    const err: string[] = [`${at(0)} [crash-guard] uncaughtException`];
    for (let i = 0; i < 2000; i++) err.push(`${at(10 + i)} [hooks] 비교 ${i}`, `${at(10 + i)} [loop-monitor] count=${i}`);
    writeFileSync(join(logs, "server.log"), out.join("\n"));
    writeFileSync(join(logs, "server.err.log"), err.join("\n") + "\n");
    rmSync(join(logs, "server.err.log.1"), { force: true });
    const made = await createDiagnostics({ home: t.home, dbPath: t.config.dbPath, config: t.config, db: t.store.db, source: "server", versions: { server: "0.4.0" }, doctor: null, service: async () => null, crashReportsDir: null });
    const lines = readFileSync(join(made.path.replace(/\.zip$/, ""), "events.txt"), "utf8").trimEnd().split("\n");
    const count = (tag: string) => lines.filter(line => line.includes(`[${tag}]`)).length;
    expect(lines).toHaveLength(400);
    for (const tag of ["startup", "shutdown", "backup", "https", "storage", "worktree", "db", "build", "crash-guard"]) expect([tag, count(tag)]).toEqual([tag, 1]);
    expect([count("hooks"), count("loop-monitor"), count("vitals")]).toEqual([40, 159, 192]);
    // 몫을 넘으면 최근 것을 남긴다.
    expect(lines.filter(line => line.includes("[vitals]")).at(-1)).toEndWith("rss=2999");
    expect(lines.filter(line => line.includes("[hooks]"))[0]).toEndWith("비교 1960");
    // 파일 안의 차례는 기록의 차례다.
    const own = lines.filter(line => line.startsWith("server.log: "));
    expect(own).toEqual([...own].sort((a, b) => a.slice(12, 36).localeCompare(b.slice(12, 36))));
    expect(own).toHaveLength(200);
    const text = lines.join("\n");
    for (const hidden of [ACCESS, t.token, "sample-mac", "tail0000"]) expect(text).not.toContain(hidden);
    expect(text).toContain("[https] https://[가림] → http://127.0.0.1:7878 를 켰습니다");
  });

  test("점검표를 함께 넣고, 새 것부터 다섯 묶음만 남긴다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    const report = doctorReport({
      now: new Date(), server: { state: "down" },
      engine: { installed: false, available: null, version: null, detail: null, status: null },
      providers: { claude: { installed: false, login: "no" }, codex: { installed: false, login: "no" } }, codexInUse: null, cliVersions: null,
      tailscale: { auto: true, address: null, everOpened: false, status: null }, service: { state: "unknown" }, backup: null, disk: null,
    }, "ko");
    const results: DiagnoseResult[] = [];
    for (let i = 0; i < 7; i++) {
      results.push(await createDiagnostics({ home: t.home, dbPath: t.config.dbPath, config: t.config, db: t.store.db, source: "cli",
        versions: { server: VERSION }, doctor: report, service: async () => null, crashReportsDir: null, now: new Date(Date.UTC(2026, 10, 13, 3, 0, i)) }));
    }
    // 같은 초에 또 만들면 이름 뒤에 번호가 붙는다.
    const same = await createDiagnostics({ home: t.home, dbPath: t.config.dbPath, config: t.config, db: null, source: "cli",
      versions: { server: VERSION }, doctor: null, service: async () => null, crashReportsDir: null, now: new Date(Date.UTC(2026, 10, 13, 3, 0, 6)) });
    expect(same.path).toEndWith("-2.zip");
    const left = readdirSync(join(t.home, "diagnostics")).sort();
    expect(left.filter(name => name.endsWith(".zip"))).toHaveLength(5);
    expect(left.filter(name => !name.endsWith(".zip"))).toHaveLength(5);
    expect(existsSync(results[0]!.path)).toBe(false);
    expect(existsSync(results[6]!.path)).toBe(true);
    const dir = results[6]!.path.slice(0, -4);
    expect(JSON.parse(readFileSync(join(dir, "doctor.json"), "utf8"))).toEqual(report);
    expect(readFileSync(join(dir, "doctor.txt"), "utf8")).toContain("✗ 서버");
  });

  test("가리기와 서비스 요약, zip 모양", () => {
    expect(redact("a SECRETVALUE1 b SECRETVALUE1", ["SECRETVALUE1"])).toBe("a [가림] b [가림]");
    // 주소 속 로그인 값. 뒤의 글과 JSON 모양은 그대로다.
    expect(redact("fatal: https://user:ghp_fixture@github.com/a/b.git https://ghp_fixture@github.com ssh://host/a@b", [])).toBe("fatal: https://[가림]@github.com/a/b.git https://[가림]@github.com ssh://host/a@b");
    expect(redact('{"urls":["http://127.0.0.1:7878","a@b"]}', [])).toBe('{"urls":["http://127.0.0.1:7878","a@b"]}');
    expect(redact('{"accessCode":"abcdefgh2345"} token=zzzzzzzzzz Bearer qwertyuiop', [])).toBe('{"accessCode":"[가림]"} token=[가림] Bearer [가림]');
    expect(serviceSummary("gui/1/x = {\n\tpath = /p\n\targuments = {\n\t\tstate = fake\n\t}\n\tpid = 3\n}\n")).toBe("path = /p\npid = 3");
    const zip = buildZip([{ name: "a/b.txt", data: Buffer.from("안녕 hello") }, { name: "a/c.json", data: Buffer.from("{}") }], new Date(2026, 10, 13, 3, 4, 6));
    expect(unzip(zip)).toEqual(new Map([["a/b.txt", "안녕 hello"], ["a/c.json", "{}"]]));
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect(zip.readUInt16LE(zip.length - 22 + 10)).toBe(2);
  });

  test("macOS 의 unzip 으로도 풀린다", async () => {
    if (!existsSync("/usr/bin/unzip")) return;
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    const result = await createDiagnostics({ home: t.home, dbPath: t.config.dbPath, config: t.config, db: t.store.db, source: "cli",
      versions: { server: VERSION }, doctor: null, service: async () => null, crashReportsDir: null });
    const check = Bun.spawnSync(["/usr/bin/unzip", "-t", result.path], { stdout: "pipe", stderr: "pipe" });
    expect(check.exitCode).toBe(0);
    expect(check.stdout.toString()).toContain("No errors detected");
  });
});

// ---- 0.4.0(S13 B1): 비밀 목록을 읽지 못하면 로그를 넣지 않는다 ----

const LOG_FILES = ["logs/server.log.txt", "logs/server.err.log.1.txt", "events.txt", "crash-reports.txt"];

describe("비밀 목록을 읽지 못한 진단 파일", () => {
  /** 폴더와 zip 의 모든 글. */
  async function make(t: ReturnType<typeof seededHome>, db: Database | null) {
    const crashReportsDir = join(t.home, "crash");
    mkdirSync(crashReportsDir, { recursive: true });
    writeFileSync(join(crashReportsDir, "iamceo-1.ips"), "x");
    const result = await createDiagnostics({ home: t.home, dbPath: t.config.dbPath, config: t.config, db, source: "cli",
      versions: { server: VERSION, buildId: "ab".repeat(32) }, doctor: null, service: async () => null, crashReportsDir });
    const dir = result.path.slice(0, -4), zipped = unzip(readFileSync(result.path));
    return { dir, result, names: [...zipped.keys()].map(name => name.slice(name.indexOf("/") + 1)), all: folderText(dir) + [...zipped.values()].join("\n"),
      summary: JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")) };
  }
  /** 로그에 섞인 모양 없는 비밀(위젯 토큰)까지 없어야 한다. */
  const expectNoLogs = (t: ReturnType<typeof seededHome>, made: Awaited<ReturnType<typeof make>>) => {
    for (const secret of SECRETS(t.token)) expect(made.all).not.toContain(secret);
    for (const name of LOG_FILES) expect(made.names).not.toContain(name);
    expect(made.summary.omitted).toContain("비밀 목록을 읽지 못해 로그를 뺐습니다");
    // 나머지는 그대로 만든다.
    for (const name of ["README.txt", "summary.json", "service.txt", "backups.json"]) expect(made.names).toContain(name);
    expect(made.summary.versions.server).toBe(VERSION);
  };

  test("열쇠를 읽는 질의가 BUSY 면 로그와 충돌 보고서를 뺀다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    for (const table of ["members", "push_devices", "glance_subscriptions"]) {
      const busy = new Proxy(t.store.db, { get(target, key) {
        if (key === "query") return (sql: string) => {
          if (sql.startsWith("SELECT token") && sql.includes(table)) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
          return target.query(sql);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const made = await make(t, busy);
      expectNoLogs(t, made);
      expect(JSON.parse(readFileSync(join(made.dir, "database.json"), "utf8")).rowCounts.messages).toBe(2);
    }
  });

  test("다른 연결이 DB 를 잠근 채면 진짜 BUSY 에서도 같다. 풀리면 로그가 다시 들어간다", async () => {
    const t = seededHome();
    detachDb(t);
    const holder = lockDb(t.config.dbPath);
    const reader = new Database(t.config.dbPath, { readonly: true });
    cleanups.push(() => reader.close());
    expect(() => reader.query("SELECT token FROM members").all()).toThrow("locked");
    expectNoLogs(t, await make(t, reader));
    holder.close();
    const again = await make(t, reader);
    for (const secret of SECRETS(t.token)) expect(again.all).not.toContain(secret);
    for (const name of LOG_FILES) expect(again.names).toContain(name);
    expect(again.summary.omitted).toBeUndefined();
  });

  test("DB 파일이 깨졌거나 열지 못했으면 뺀다. DB 파일이 아예 없으면 가릴 열쇠도 없으니 넣는다", async () => {
    const t = seededHome();
    t.store.db.close();
    expectNoLogs(t, await make(t, null));
    for (const suffix of ["-wal", "-shm"]) rmSync(`${t.config.dbPath}${suffix}`, { force: true });
    writeFileSync(t.config.dbPath, "이것은 DB 가 아니다 ".repeat(500));
    const broken = new Database(t.config.dbPath, { readonly: true });
    expectNoLogs(t, await make(t, broken));
    broken.close();
    rmSync(t.config.dbPath);
    const none = await make(t, null);
    for (const name of LOG_FILES) expect(none.names).toContain(name);
    expect(none.summary.omitted).toBeUndefined();
  });

  test("표나 칸이 없는 옛 DB 는 읽은 만큼 가리고 로그를 넣는다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    writeFileSync(join(t.home, "logs", "server.log"), `2026-11-13T00:00:02.000Z 접속 코드 ${ACCESS} 팀장 열쇠 ${t.token} 알림 ${PUSH}\n`);
    const old = new Database(":memory:");
    cleanups.push(() => old.close());
    old.exec("CREATE TABLE members (id TEXT, project_id TEXT, created_at TEXT); CREATE TABLE push_devices (id TEXT, token TEXT)");
    old.query("INSERT INTO push_devices VALUES ('d', ?)").run(PUSH);
    const made = await make(t, old);
    for (const name of LOG_FILES) expect(made.names).toContain(name);
    expect(made.summary.omitted).toBeUndefined();
    expect(readFileSync(join(made.dir, "logs/server.log.txt"), "utf8")).toBe("2026-11-13T00:00:02.000Z 접속 코드 [가림] 팀장 열쇠 [가림] 알림 [가림]\n");
  });

  test("DB 에 없는 옛 열쇠와 64자 16진수는 모양으로 가린다. 빌드 번호는 그대로 둔다", async () => {
    const t = seededHome();
    cleanups.push(() => t.store.db.close());
    const old = "tk_" + "Ab3".repeat(8), device = "0f9A".repeat(16), build = "ab".repeat(32);
    writeFileSync(join(t.home, "logs", "server.log"), `2026-11-13T00:00:02.000Z [startup] 옛 열쇠 ${old} url=%3D${old} 기기 ${device} build ${build}\n`);
    const made = await make(t, t.store.db);
    expect(made.all).not.toContain(old);
    expect(made.all).not.toContain(device);
    expect(made.summary.versions.buildId).toBe(build);
    expect(readFileSync(join(made.dir, "events.txt"), "utf8")).toContain(`build ${build}`);
    expect(redact("tk_short task_1234567890abcdef1234 0123abcd", [])).toBe("tk_short task_1234567890abcdef1234 0123abcd");
  });
});

// ---- POST /api/diagnose ----

async function boot() {
  const t = seededHome();
  const orch = new Orchestrator({ config: t.config, store: t.store, runners: new Map(), notifier: () => {} });
  const context = {
    config: t.config, store: t.store, bus: t.bus, orch, detectHosts: () => [],
    daemon: () => ({ ready: true, buildId: "build-http", version: VERSION }),
    doctorProbes: { service: async () => ({ state: "running" as const }), disk: () => ({ freeBytes: 50e9, totalBytes: 100e9 }), login: () => "yes" as const, cliVersions: async () => null },
    diagnose: { service: async () => "state = running", crashReportsDir: null },
  };
  let server: RunningServer = await startServer(context);
  while (server.port === 7878) { await server.stop(); server = await startServer(context); }
  cleanups.push(async () => { await server.stop(); await orch.shutdown(); t.store.db.close(); });
  const request = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", ...init, headers: { Authorization: `Bearer ${ACCESS}`, ...init.headers } });
  return { ...t, server, request };
}

describe("POST /api/diagnose", () => {
  test("이 Mac 에서 온 요청이면 진단 파일을 만들고 위치·크기·시각을 준다", async () => {
    const t = await boot();
    const response = await t.request("/api/diagnose", { headers: { "X-IAMCEO-App-Version": "0.2.4", "X-IAMCEO-App-Build": "12", "X-IAMCEO-App-Platform": "macos", "X-IAMCEO-Api-Level": "1" } });
    expect(response.status).toBe(200);
    const result = await response.json() as DiagnoseResult;
    expect(Object.keys(result).sort()).toEqual(["createdAt", "path", "sizeBytes"]);
    expect(result.path.startsWith(join(t.home, "diagnostics") + "/")).toBe(true);
    expect(result.sizeBytes).toBe(statSync(result.path).size);
    const dir = result.path.slice(0, -4);
    const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
    expect(summary.source).toBe("server");
    expect(summary.versions.buildId).toBe("build-http");
    expect(summary.server).toMatchObject({ ready: true, pid: process.pid, requestedBy: { version: "0.2.4", platform: "macos" } });
    // 합치기(N): HTTPS 주소의 상태와 까닭 코드만(켠 적이 없으면 off, tailscale 을 부르지 않는다).
    expect(summary.server.tailnetHttps).toMatchObject({ state: "off", problem: null });
    const doctor = JSON.parse(readFileSync(join(dir, "doctor.json"), "utf8"));
    expect(doctor.checks.find((check: { id: string }) => check.id === "server").state).toBe("ok");
    for (const secret of SECRETS(t.token)) expect(folderText(dir)).not.toContain(secret);
    // 빈 몸 {} 도 받는다.
    expect((await t.request("/api/diagnose", { body: "{}", headers: { "Content-Type": "application/json" } })).status).toBe(200);
  });

  test("대리 전달 헤더가 붙은 요청(다른 기기·tailscale serve)은 막고, 인증·메서드·몸을 검사한다", async () => {
    const t = await boot();
    const forwarded = await t.request("/api/diagnose", { headers: { "X-Forwarded-For": "100.64.0.9" } });
    expect(forwarded.status).toBe(403);
    expect((await forwarded.json() as { code?: string }).code).toBe("LOCAL_ONLY");
    expect((await fetch(`http://127.0.0.1:${t.server.port}/api/diagnose`, { method: "POST" })).status).toBe(401);
    expect((await t.request("/api/diagnose", { method: "GET" })).status).toBe(405);
    expect((await t.request("/api/diagnose", { body: JSON.stringify({ out: "/tmp" }), headers: { "Content-Type": "application/json" } })).status).toBe(400);
    expect(existsSync(join(t.home, "diagnostics"))).toBe(false);
  });
});

// ---- iamceo diagnose ----

const BIN = resolve(import.meta.dir, "..", "bin", "iamceo.ts");

describe("iamceo diagnose", () => {
  test("서버가 꺼져 있어도 이 Mac 에서 만든다. 데이터 폴더가 없으면 만들지 않고 알린다", async () => {
    const t = seededHome();
    detachDb(t);
    const userHome = temp("iamceo-diagnose-user-");
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    Object.assign(env, { IAMCEO_HOME: t.home, IAMCEO_PORT: "0", IAMCEO_TEST: "1", HOME: userHome, IAMCEO_LANG: "ko",
      CLAUDE_CONFIG_DIR: join(userHome, ".claude"), CODEX_HOME: join(userHome, ".codex"),
      IAMCEO_CLAUDE_BIN: "/usr/bin/false", IAMCEO_CODEX_BIN: "/usr/bin/false", IAMCEO_CORE_BIN: "/usr/bin/false",
      // Antigravity CLI(Gemini) 자리도 정해 준다. 물려받은 값이나 이 Mac 에 깔린 진짜 agy 를 점검이 실행하지 않게 한다.
      IAMCEO_GEMINI_BIN: "/usr/bin/false", IAMCEO_GEMINI_HOME: join(userHome, "gemini-home") });
    const run = async (home: string) => {
      const child = Bun.spawn([process.execPath, BIN, "diagnose"], { env: { ...env, IAMCEO_HOME: home }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      return { stdout: await new Response(child.stdout).text(), stderr: await new Response(child.stderr).text(), code: await child.exited };
    };
    const made = await run(t.home);
    expect(made.code).toBe(0);
    const path = /진단 파일을 만들었습니다: (\S+\.zip)/.exec(made.stdout)?.[1];
    expect(path).toBeDefined();
    expect(existsSync(path!)).toBe(true);
    const dir = path!.slice(0, -4);
    expect(JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")).source).toBe("cli");
    expect(JSON.parse(readFileSync(join(dir, "doctor.json"), "utf8")).checks[0]).toMatchObject({ id: "server", state: "fail" });
    expect(JSON.parse(readFileSync(join(dir, "database.json"), "utf8")).rowCounts.messages).toBe(2);
    for (const secret of SECRETS(t.token)) expect(folderText(dir)).not.toContain(secret);

    const missing = join(temp("iamceo-diagnose-none-"), "never");
    const refused = await run(missing);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("아직 시작한 적이 없어");
    expect(existsSync(missing)).toBe(false);

    // 0.4.0(S13 B1): 다른 프로세스가 DB 를 쥔 채면 3초까지 기다린 뒤, 로그를 뺀 진단 파일을 만든다.
    const holder = lockDb(t.config.dbPath);
    cleanups.push(() => holder.close());
    const locked = await run(t.home);
    expect(locked.code).toBe(0);
    const lockedDir = /진단 파일을 만들었습니다: (\S+\.zip)/.exec(locked.stdout)![1]!.slice(0, -4);
    for (const secret of SECRETS(t.token)) expect(folderText(lockedDir)).not.toContain(secret);
    expect(existsSync(join(lockedDir, "logs/server.log.txt"))).toBe(false);
  }, 30_000);
});
