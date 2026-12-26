// iamceo upgrade · rollback (D2). 임시 홈·가짜 launchctl·가짜 릴리스·가짜 준비 확인만 쓴다. 실제 launchd·앱·네트워크는 부르지 않는다.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { launchdPlist } from "../bin/iamceo.ts";
import { updateConfigFile } from "../server/config.ts";
import { MIGRATIONS } from "../server/db.ts";
import type { CoreTerminalInfo } from "../server/lifecycle/uninstall.ts";
import { LifecycleError } from "../server/lifecycle/launchd.ts";
import { releaseSource, type ReleaseTools } from "../server/lifecycle/release.ts";
import type { RehearsalResult } from "../server/lifecycle/rehearse.ts";
import * as runtime from "../server/lifecycle/runtime.ts";
import * as state from "../server/lifecycle/state.ts";
import { listUpgradeRecords, latestRollbackTarget, markRollingBack, saveUpgradeRecord, upgradeDir, type UpgradeRecord } from "../server/lifecycle/state.ts";
import { readinessBudget, rollback, upgrade, type CommandRunner, type LifecycleDeps } from "../server/lifecycle/upgrade.ts";

// 이 파일의 단언은 한국어 문구를 본다. bun 은 여러 시험 파일을 한 프로세스에서 돌리므로 끝나면 원래 값으로 돌려 놓는다.
const savedLang = process.env.IAMCEO_LANG;
beforeAll(() => { process.env.IAMCEO_LANG = "ko"; });
afterAll(() => { if (savedLang === undefined) delete process.env.IAMCEO_LANG; else process.env.IAMCEO_LANG = savedLang; });
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

const buildIdFor = (version: string) => createHash("sha256").update(`build ${version}`).digest("hex");
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

function makeApp(path: string, version: string): void {
  mkdirSync(join(path, "Contents", "Resources", "runtime"), { recursive: true });
  writeFileSync(join(path, "Contents", "Info.plist"), `${version}\n`);
  writeFileSync(join(path, "Contents", "Resources", "runtime", "iamceo"),
    `#!/bin/sh\ncase "$1" in\n  version) echo ${version} ;;\n  build-id) echo ${buildIdFor(version)} ;;\n  *) exit 2 ;;\nesac\n`, { mode: 0o755 });
}
const versionAt = (app: string) => readFileSync(join(app, "Contents", "Info.plist"), "utf8").trim();
const schemaOf = (path: string) => { const db = new Database(path, { readonly: true }); try { return db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version; } finally { db.close(); } };
/**
 * Store 로 홈 DB 를 만지는 일은 다른 프로세스에서 한다. bun:sqlite 는 db.transaction() 이 만든 BEGIN·COMMIT 문장을 DB 객체에 묶어 두어
 * db.close() 뒤에도 연결이 GC 때까지 반쯤 살아 iamceo.db·-wal·-shm 을 쥔다(12-11 lsof 로 확인. openDb 의 검색 색인 타이머가 DB 객체를 잡고 있어
 * 닫은 직후의 GC 로도 늘 풀리지는 않는다). 그 사이 되돌리기가 DB 를 옆 폴더로 옮기면 그 DB 를 다시 읽는 이 시험이 macOS SQLite 에서
 * SQLITE_IOERR_VNODE 로 흔들렸다(0.2.12 에서 8번 중 2번, 0.2.13 에서 8번 중 6번, GitHub 에서 연달아). 제품의 업그레이드 코드는 Store·transaction 을
 * 쓰지 않는다(db.query 만, 닫으면 바로 놓는다). 시험 프로세스에 연결이 하나도 남지 않게 준비만 따로 돌린다.
 */
function withStore(dbPath: string, method: string, params: unknown[], env: NodeJS.ProcessEnv = process.env): void {
  const root = join(import.meta.dir, "..");
  const script = `import { openDb } from ${JSON.stringify(join(root, "server", "db.ts"))};
import { Store } from ${JSON.stringify(join(root, "server", "store.ts"))};
import { Bus } from ${JSON.stringify(join(root, "server", "bus.ts"))};
const [path, method, params] = process.argv.slice(-3) as [string, string, string];
const db = openDb(path);
try { const store = new Store(db, new Bus()) as unknown as Record<string, (...a: unknown[]) => unknown>; store[method]!(...JSON.parse(params)); } finally { db.close(); }
process.exit(0);`;
  const result = Bun.spawnSync([process.execPath, "-e", script, dbPath, method, JSON.stringify(params)], { env, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`시험 DB 준비 실패: ${result.stderr.toString()}`);
}
const bumpSchema = (path: string) => { const db = new Database(path); try { db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`); } finally { db.close(); } };

/** 가짜 launchd 와 그 위에서 도는 '서버': 올릴 때 그 자리에 놓인 판을 실행 중인 판으로 삼는다. */
function fakeService(running: () => string, options: { onStart?: (version: string) => void } = {}) {
  let loaded = true, current: string | null = running();
  const calls: string[] = [];
  const launchctl = (...args: string[]) => {
    calls.push(args[0]!);
    if (args[0] === "print") return { ok: loaded, output: loaded ? "state = running" : "Could not find service" };
    if (args[0] === "bootout") { loaded = false; current = null; return { ok: true, output: "" }; }
    if (args[0] === "bootstrap") { loaded = true; current = running(); options.onStart?.(current); return { ok: true, output: "" }; }
    return { ok: false, output: "unexpected" };
  };
  return { launchctl, calls, get loaded() { return loaded; }, get current() { return current; } };
}

function baseFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-upgrade-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const userHome = join(root, "user"), home = join(userHome, ".iamceo");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = { ...process.env, IAMCEO_HOME: home, IAMCEO_PORT: "0", IAMCEO_TEST: "1" };
  updateConfigFile({ accessCode: "upgrade-fixture-code", hosts: ["127.0.0.1"] }, env);
  withStore(join(home, "iamceo.db"), "createProject", [{ name: "업그레이드 시험", cwd: root }], env);
  const plistPath = join(userHome, "Library", "LaunchAgents", "com.iamceo.server.plist");
  mkdirSync(dirname(plistPath), { recursive: true });
  const writePlist = (program: string[]) => writeFileSync(plistPath, launchdPlist({ program, home: userHome, logDir: join(home, "logs"), workingDir: userHome, env: { IAMCEO_HOME: home } }));
  const logs: string[] = [];
  const rehearsals: { command: string[]; cwd?: string; source: string; timeoutMs?: number }[] = [];
  let rehearsalOk = true;
  const rehearse = async (input: { command: string[]; cwd?: string; source: string; timeoutMs?: number }): Promise<RehearsalResult> => {
    rehearsals.push(input);
    return rehearsalOk
      ? { ok: true, exitCode: 0, startupMs: 12, rows: [{ step: "startup (migrate, recover, listen)", ok: true, ms: 12, detail: "" }, { step: "shutdown", ok: true, ms: 1, detail: "" }] }
      : { ok: false, exitCode: 0, startupMs: null, rows: [{ step: "startup (migrate, recover, listen)", ok: false, ms: 3, detail: "Error: migration failed" }] };
  };
  return { root, userHome, home, env, plistPath, writePlist, logs, rehearsals, rehearse, failRehearsal() { rehearsalOk = false; } };
}

function releaseFixture() {
  const base = baseFixture();
  const apps = join(base.root, "Applications"), app = join(apps, "IAMCEO.app");
  makeApp(app, "0.2.3");
  const daemon = join(app, "Contents", "Resources", "runtime", "iamceo");
  base.writePlist([daemon, "serve"]);
  const failing = new Set<string>();
  let onStart: ((version: string) => void) | undefined;
  const service = fakeService(() => versionAt(app), { onStart: version => onStart?.(version) });
  const attached: string[] = [];
  let badSignature = false;
  const releases = new Map<string, string>();
  /** 릴리스 자산 폴더: SHA256SUMS 와 가짜 DMG. '붙이기'는 미리 만든 앱을 붙인 자리에 복사한다. */
  const release = (version: string, options: { wrongDigest?: boolean } = {}) => {
    const dir = join(base.root, `release-${version}`), dmgName = `IAMCEO-${version}-arm64.dmg`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, dmgName), `fake dmg ${version}`);
    writeFileSync(join(dir, "SHA256SUMS"), `${options.wrongDigest ? "0".repeat(64) : sha256(`fake dmg ${version}`)}  ${dmgName}\n`);
    const mounted = join(base.root, `mounted-${version}`);
    rmSync(mounted, { recursive: true, force: true });
    makeApp(join(mounted, "IAMCEO.app"), version);
    releases.set(dmgName, mounted);
    return dir;
  };
  const tools: ReleaseTools = {
    attach: (dmg, mountPoint) => { attached.push(dmg); cpSync(releases.get(basename(dmg))!, mountPoint, { recursive: true }); },
    detach: (mountPoint) => { rmSync(join(mountPoint, "IAMCEO.app"), { recursive: true, force: true }); },
    verify: () => { if (badSignature) throw new LifecycleError("받은 앱의 서명이 IAMCEO 배포자의 것이 아닙니다"); },
    appVersion: (path) => versionAt(path),
    copy: (source, target) => cpSync(source, target, { recursive: true }),
  };
  const readiness = async (_config: unknown, expected: { buildId: string | null; version: string }) => {
    const running = service.current;
    if (!running || failing.has(running)) throw new LifecycleError(`준비되지 않음(${running})`);
    if (expected.version !== running || (expected.buildId !== null && expected.buildId !== buildIdFor(running))) throw new LifecycleError(`다른 판(${running})`);
  };
  const deps = (extra: Partial<LifecycleDeps> = {}): LifecycleDeps => ({
    launchctl: service.launchctl, userHome: base.userHome, uid: 501, env: base.env, sleep: async () => {}, log: line => base.logs.push(line),
    readiness, rehearse: base.rehearse, releaseTools: tools, appRunning: () => false, brewCaskrooms: [], scratch: base.root, ...extra,
  });
  return { ...base, apps, app, daemon, service, failing, release, attached, tools, deps,
    onStart(handler: (version: string) => void) { onStart = handler; }, breakSignature() { badSignature = true; } };
}

describe("설치판 업그레이드", () => {
  test("받기·확인 → 미리 돌려 보기 → 기록 → 내림 → 교체 → 올림 → 준비 확인", async () => {
    const f = releaseFixture();
    const outcome = await upgrade({ from: f.release("0.2.4") }, f.deps());
    expect(outcome).toMatchObject({ status: "upgraded", mode: "release", from: "0.2.3", to: "0.2.4" });
    expect(versionAt(f.app)).toBe("0.2.4");
    expect(f.service.current).toBe("0.2.4");
    // 바꾸기 전에 예행하고, 내린 뒤에 올렸다.
    expect(f.rehearsals).toHaveLength(1);
    expect(f.rehearsals[0]!.command[0]).toMatch(/\.iamceo-upgrade-u-.*\/IAMCEO\.app\/Contents\/Resources\/runtime\/iamceo$/);
    expect(f.rehearsals[0]!.source).toBe(join(f.home, "iamceo.db"));
    expect(f.service.calls.indexOf("bootout")).toBeLessThan(f.service.calls.indexOf("bootstrap"));
    const [record] = listUpgradeRecords(f.home);
    expect(record).toMatchObject({ mode: "release", phase: "done", installedApp: f.app,
      from: { version: "0.2.3", buildId: buildIdFor("0.2.3"), schemaVersion: MIGRATIONS.length }, to: { version: "0.2.4", buildId: buildIdFor("0.2.4") } });
    // 직전 판의 앱·plist·DB 사본을 남긴다.
    expect(versionAt(record!.previousApp!)).toBe("0.2.3");
    expect(readFileSync(record!.plist, "utf8")).toBe(readFileSync(f.plistPath, "utf8"));
    expect(schemaOf(record!.database!)).toBe(MIGRATIONS.length);
    // 설치 폴더에는 임시 자리가 남지 않는다.
    expect(readdirSync(f.apps)).toEqual(["IAMCEO.app"]);
    expect(f.logs.join("\n")).toContain("업그레이드했습니다: 0.2.3 → 0.2.4");
  });

  test("미리 돌려 보기가 실패하면 서비스·앱·기록을 하나도 바꾸지 않는다", async () => {
    const f = releaseFixture();
    f.failRehearsal();
    await expect(upgrade({ from: f.release("0.2.4") }, f.deps())).rejects.toThrow("미리 돌려 보기가 실패해 아무것도 바꾸지 않았습니다");
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(f.service.calls).not.toContain("bootout");
    expect(listUpgradeRecords(f.home)).toEqual([]);
    expect(readdirSync(f.apps)).toEqual(["IAMCEO.app"]);
  });

  test("새 판이 준비되지 않으면 스스로 되돌린다. 스키마가 올라갔으면 DB 도 사본으로 되돌리고 지금 DB 는 옆에 둔다", async () => {
    const f = releaseFixture();
    f.failing.add("0.2.4");
    f.onStart(version => { if (version === "0.2.4") bumpSchema(join(f.home, "iamceo.db")); });
    await expect(upgrade({ from: f.release("0.2.4") }, f.deps())).rejects.toThrow("직전 판 0.2.3 으로 되돌렸습니다(DB 도 업그레이드 전 사본으로 되돌렸습니다)");
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(f.service.current).toBe("0.2.3");
    expect(schemaOf(join(f.home, "iamceo.db"))).toBe(MIGRATIONS.length);
    const [record] = listUpgradeRecords(f.home);
    expect(record!.phase).toBe("rolled_back");
    const dir = dirname(record!.plist);
    const aside = readdirSync(dir).find(name => name.startsWith("after-upgrade-"))!;
    expect(schemaOf(join(dir, aside, "iamceo.db"))).toBe(MIGRATIONS.length + 1);
    expect(readdirSync(dir).some(name => /^rolled-back-.*\.app$/.test(name))).toBe(true);
    expect(latestRollbackTarget(f.home)).toBeNull();
  });

  test("rollback: 스키마가 올라갔으면 --yes 를 받고서야 DB 까지 되돌린다. 두 번은 되돌리지 않는다", async () => {
    const f = releaseFixture();
    f.onStart(version => { if (version === "0.2.4") bumpSchema(join(f.home, "iamceo.db")); });
    await upgrade({ from: f.release("0.2.4") }, f.deps());
    expect(schemaOf(join(f.home, "iamceo.db"))).toBe(MIGRATIONS.length + 1);
    const preview = await rollback({ dryRun: true }, f.deps());
    expect(preview).toMatchObject({ status: "dry_run", from: "0.2.4", to: "0.2.3", databaseRestored: true });
    await expect(rollback({}, f.deps())).rejects.toThrow("--yes");
    expect(versionAt(f.app)).toBe("0.2.4");
    const done = await rollback({ yes: true }, f.deps());
    expect(done).toMatchObject({ status: "rolled_back", from: "0.2.4", to: "0.2.3", databaseRestored: true });
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(f.service.current).toBe("0.2.3");
    expect(schemaOf(join(f.home, "iamceo.db"))).toBe(MIGRATIONS.length);
    expect(listUpgradeRecords(f.home)[0]!.phase).toBe("rolled_back");
    await expect(rollback({ yes: true }, f.deps())).rejects.toThrow("되돌릴 업그레이드 기록이 없습니다");
  });

  // 리뷰 safety-2: 되돌리기로 옆에 빼 둔 '업그레이드 뒤 대화' DB 는 오래된 기록을 정리할 때도 지우지 않는다.
  test("rollback: 업그레이드 직전의 DB 사본이 없으면 아무것도 바꾸기 전에 쉬운 말로 알린다", async () => {
    const f = releaseFixture();
    f.onStart(version => { if (version === "0.2.4") bumpSchema(join(f.home, "iamceo.db")); });
    await upgrade({ from: f.release("0.2.4") }, f.deps());
    rmSync(listUpgradeRecords(f.home)[0]!.database!);
    const calls = f.service.calls.filter(call => call !== "print").length;
    for (const options of [{ dryRun: true }, { yes: true }, { yes: true, databaseCopy: true }]) {
      await expect(rollback(options, f.deps())).rejects.toThrow("업그레이드 직전의 DB 사본이 없어 0.2.3 버전으로 돌아갈 수 없습니다");
    }
    expect(f.service.calls.filter(call => call !== "print")).toHaveLength(calls);
    expect(versionAt(f.app)).toBe("0.2.4");
    expect(latestRollbackTarget(f.home)!.phase).toBe("done");
  });

  test("rollback 이 옆에 빼 둔 DB 는 그 뒤 업그레이드를 두 번 더 해도 남는다(큰 사본만 정리한다)", async () => {
    const f = releaseFixture();
    let tick = 0;
    const now = () => new Date(Date.parse("2026-11-13T00:00:00Z") + (tick++) * 60_000);
    f.onStart(version => { if (version === "0.2.4") bumpSchema(join(f.home, "iamceo.db")); });
    await upgrade({ from: f.release("0.2.4") }, f.deps({ now }));
    await rollback({ yes: true }, f.deps({ now }));
    const first = listUpgradeRecords(f.home)[0]!;
    const dir = dirname(first.plist);
    const aside = readdirSync(dir).find(name => name.startsWith("after-upgrade-"))!;
    expect(f.logs.join("\n")).toContain(join(dir, aside));
    await upgrade({ from: f.release("0.2.4") }, f.deps({ now }));
    await upgrade({ from: f.release("0.2.5") }, f.deps({ now }));
    expect(versionAt(f.app)).toBe("0.2.5");
    const records = listUpgradeRecords(f.home);
    expect(records.map(record => record.phase)).toEqual(["done", "done", "rolled_back"]);
    // 첫 기록 폴더는 옆 사본과 기록만 남기고(업그레이드 뒤에 쌓인 그때의 DB), 앱·업그레이드 전 DB 사본은 지웠다.
    expect(readdirSync(dir).sort()).toEqual([aside, "upgrade.json"]);
    expect(schemaOf(join(dir, aside, "iamceo.db"))).toBe(MIGRATIONS.length + 1);
  });

  // 리뷰 safety-3: 기록 뒤에 다른 방법(DMG 등)으로 판을 바꿨으면 그 기록으로 되돌리지 않는다(여러 판 뒤 + 오래된 DB 사본).
  test("rollback 은 지금 도는 판이 그 기록이 올린 판일 때만 한다", async () => {
    const f = releaseFixture();
    await upgrade({ from: f.release("0.2.4") }, f.deps());
    makeApp(f.app, "0.2.5"); // 업그레이드 뒤 DMG 로 0.2.5 를 덮어 깔았다
    const calls = f.service.calls.length;
    await expect(rollback({ dryRun: true }, f.deps())).rejects.toThrow("다른 방법으로 판이 바뀌었습니다");
    await expect(rollback({ yes: true }, f.deps())).rejects.toThrow("지금 판: 0.2.5");
    expect(versionAt(f.app)).toBe("0.2.5");
    expect(f.service.calls.slice(calls)).not.toContain("bootout");
    expect(listUpgradeRecords(f.home)[0]!.phase).toBe("done");
    // 그 판으로 돌아오면 다시 되돌릴 수 있고, 안내에는 지금 판과 기록 시각이 보인다.
    makeApp(f.app, "0.2.4");
    expect(await rollback({ yes: true }, f.deps())).toMatchObject({ status: "rolled_back", to: "0.2.3" });
    expect(f.logs.join("\n")).toMatch(/직전 판으로 되돌립니다: 지금 0\.2\.4 → 0\.2\.3 \(업그레이드 기록 \d{4}-\d\d-\d\d /);
  });

  // 리뷰 safety-4: 코드를 먼저 되돌리고 DB 를 바꾼다. 도중에 실패하면 바꾼 것을 모두 원래대로 돌리고 다시 되돌릴 수 있게 둔다.
  test("직전 판이 준비되지 않으면 앱·DB 를 원래대로 돌리고 서비스를 다시 올린다. 기록은 그대로라 다시 되돌릴 수 있다", async () => {
    const f = releaseFixture();
    f.onStart(version => { if (version === "0.2.4") bumpSchema(join(f.home, "iamceo.db")); });
    await upgrade({ from: f.release("0.2.4") }, f.deps());
    f.failing.add("0.2.3");
    await expect(rollback({ yes: true }, f.deps())).rejects.toThrow("바꾼 것을 모두 원래대로 돌렸습니다(서비스도 다시 올렸습니다)");
    expect(versionAt(f.app)).toBe("0.2.4");
    expect(f.service.current).toBe("0.2.4");
    expect(schemaOf(join(f.home, "iamceo.db"))).toBe(MIGRATIONS.length + 1);
    const record = listUpgradeRecords(f.home)[0]!;
    expect(record.phase).toBe("done");
    const dir = dirname(record.plist);
    // 되돌린 판이 잠깐 쓴 DB 도 지우지 않고 옆에 둔다.
    expect(readdirSync(dir).some(name => name.startsWith("rollback-attempt-"))).toBe(true);
    expect(readdirSync(dir).some(name => name.startsWith("after-upgrade-"))).toBe(false);
    expect(versionAt(record.previousApp!)).toBe("0.2.3");
    f.failing.delete("0.2.3");
    expect(await rollback({ yes: true }, f.deps())).toMatchObject({ status: "rolled_back", databaseRestored: true });
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(schemaOf(join(f.home, "iamceo.db"))).toBe(MIGRATIONS.length);
  });

  test("같은 판이면 바꾸지 않고, 낮은 판은 rollback 으로 안내한다", async () => {
    const f = releaseFixture();
    expect(await upgrade({ from: f.release("0.2.3") }, f.deps())).toMatchObject({ status: "current" });
    await expect(upgrade({ from: f.release("0.2.2") }, f.deps())).rejects.toThrow("iamceo rollback");
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(f.service.calls).not.toContain("bootout");
    expect(listUpgradeRecords(f.home)).toEqual([]);
    expect(readdirSync(f.apps)).toEqual(["IAMCEO.app"]);
  });

  test("체크섬이 다르거나 서명이 맞지 않으면 아무것도 바꾸지 않는다", async () => {
    const f = releaseFixture();
    await expect(upgrade({ from: f.release("0.2.4", { wrongDigest: true }) }, f.deps())).rejects.toThrow("SHA-256");
    expect(f.attached).toEqual([]);
    f.breakSignature();
    await expect(upgrade({ from: f.release("0.2.4") }, f.deps())).rejects.toThrow("서명");
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(f.service.calls).not.toContain("bootout");
    expect(readdirSync(f.apps)).toEqual(["IAMCEO.app"]);
    expect(existsSync(join(f.home, "upgrades")) ? readdirSync(join(f.home, "upgrades")) : []).toEqual([]);
  });

  test("안전장치: 시험 환경의 실제 launchd, 다른 데이터 폴더의 서비스, Homebrew 설치, 실행 중인 앱", async () => {
    const f = releaseFixture();
    const from = f.release("0.2.4");
    await expect(upgrade({ from }, { ...f.deps(), launchctl: undefined })).rejects.toThrow("IAMCEO_TEST=1");
    await expect(upgrade({ from }, f.deps({ env: { ...f.env, IAMCEO_HOME: join(f.root, "other") } }))).rejects.toThrow("다른 데이터 폴더");
    await expect(upgrade({ from }, f.deps({ brewCaskrooms: [f.root] }))).rejects.toThrow("brew upgrade --cask iamceo");
    await expect(upgrade({ from }, f.deps({ appRunning: () => true }))).rejects.toThrow("앱을 종료한 뒤");
    await expect(upgrade({ target: "abc123" }, f.deps())).rejects.toThrow("--version");
    expect(versionAt(f.app)).toBe("0.2.3");
    expect(f.service.calls).not.toContain("bootout");
  });

  // 리뷰 docs-11: 문서는 --from 이 '폴더 경로'를 받는다고 쓴다. 상대 경로가 'https 여야 합니다'로 거절됐다.
  test("--from 의 상대 폴더 경로는 지금 폴더 기준 절대 경로로 받는다(주소는 그대로)", async () => {
    expect(releaseSource({ from: "rel/dir/" }).base).toBe(resolve("rel/dir"));
    expect(releaseSource({ from: "/abs/dir" }).base).toBe("/abs/dir");
    expect(releaseSource({ from: "https://example.invalid/r/" }).base).toBe("https://example.invalid/r");
    expect(releaseSource({ from: "file:///abs/dir" }).base).toBe("file:///abs/dir");
    expect(releaseSource({ env: { IAMCEO_DOWNLOAD_URL: "rel" } }).base).toBe(resolve("rel"));
    const f = releaseFixture();
    const outcome = await upgrade({ from: relative(process.cwd(), f.release("0.2.4")) }, f.deps());
    expect(outcome).toMatchObject({ status: "upgraded", to: "0.2.4" });
  });

  test("준비 대기 시간은 예행의 기동 시간에 맞춰 늘어난다(큰 DB 의 첫 이주를 '안 뜸'으로 오인하지 않게)", () => {
    expect(readinessBudget(120_000, null)).toBe(120_000);
    expect(readinessBudget(120_000, 12)).toBe(120_000);
    expect(readinessBudget(120_000, 60_000)).toBe(210_000);
  });

  describe("켜 둔 HTTPS 주소(tailscale serve)는 되돌리기 전에 끈다(리뷰 https-3)", () => {
    const remember = (home: string) => {
      withStore(join(home, "iamceo.db"), "rememberTailnetHttps", [{ url: "https://sample-mac.tail0000.ts.net", port: 0, at: "2026-11-13T00:00:00.000Z", home }]);
    };
    /** 지금 도는 서버의 POST /api/tailnet/https. */
    const fakeServer = (reply: () => Response) => {
      const calls: unknown[] = [];
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === "/api/tailnet/https" && init?.method === "POST") { calls.push(JSON.parse(String(init.body))); return reply(); }
        return new Response("{}", { status: 404 });
      }) as typeof globalThis.fetch;
      return { fetch, calls };
    };

    test("rollback: 지금 서버에게 끄게 하고 되돌린다. 계획에도 보인다", async () => {
      const f = releaseFixture();
      await upgrade({ from: f.release("0.2.4") }, f.deps());
      remember(f.home);
      const server = fakeServer(() => Response.json({ state: "off", checkedAt: "2026-11-13T00:00:00.000Z" }));
      await rollback({ dryRun: true }, f.deps({ fetch: server.fetch }));
      expect(f.logs.join("\n")).toContain("켜 둔 HTTPS 주소(tailscale serve)는 바꾸기 전에 끕니다");
      expect(server.calls).toEqual([]);
      expect(await rollback({}, f.deps({ fetch: server.fetch }))).toMatchObject({ status: "rolled_back", to: "0.2.3" });
      expect(server.calls).toEqual([{ enabled: false }]);
      expect(versionAt(f.app)).toBe("0.2.3");
      expect(f.logs.join("\n")).toContain("설정 → 연결 → HTTPS 주소에서 켜세요");
    });

    test("rollback: 끄지 못하면 되돌리지 않고 까닭을 말한다(서비스·앱·기록 그대로)", async () => {
      const f = releaseFixture();
      await upgrade({ from: f.release("0.2.4") }, f.deps());
      remember(f.home);
      const bootouts = f.service.calls.filter(call => call === "bootout").length;
      const server = fakeServer(() => Response.json({ state: "pending", url: "https://sample-mac.tail0000.ts.net", problem: { code: "tailnet_https_off_failed", message: "Tailscale의 HTTPS 설정을 지우지 못했습니다" } }));
      await expect(rollback({}, f.deps({ fetch: server.fetch }))).rejects.toThrow("HTTPS 주소를 끄지 못해 되돌리지 않았습니다");
      expect(versionAt(f.app)).toBe("0.2.4");
      expect(f.service.calls.filter(call => call === "bootout").length).toBe(bootouts);
      expect(latestRollbackTarget(f.home)?.phase).toBe("done");
    });

    test("낮은 판의 예행이 실패하면 HTTPS 주소를 끄지 않는다. 끈 뒤에 실패하면 꺼져 있다고 알린다", async () => {
      const f = releaseFixture();
      remember(f.home);
      const server = fakeServer(() => Response.json({ state: "off", checkedAt: "2026-11-13T00:00:00.000Z" }));
      f.failing.add("0.2.2");
      await expect(upgrade({ from: f.release("0.2.2"), allowDowngrade: true }, f.deps({ fetch: server.fetch }))).rejects.toThrow("HTTPS 주소는 꺼져 있습니다");
      expect(server.calls).toEqual([{ enabled: false }]);
      expect(f.service.current).toBe("0.2.3");
      f.failRehearsal();
      await expect(upgrade({ from: f.release("0.2.2"), allowDowngrade: true }, f.deps({ fetch: server.fetch }))).rejects.toThrow();
      expect(server.calls).toHaveLength(1);
    });

    test("rollback 이 HTTPS 를 끈 뒤 실패하면 꺼져 있다고 알린다", async () => {
      const f = releaseFixture();
      await upgrade({ from: f.release("0.2.4") }, f.deps());
      remember(f.home);
      f.failing.add("0.2.3");
      const server = fakeServer(() => Response.json({ state: "off", checkedAt: "2026-11-13T00:00:00.000Z" }));
      await expect(rollback({}, f.deps({ fetch: server.fetch }))).rejects.toThrow(/원래대로 돌렸습니다.*HTTPS 주소는 꺼져 있습니다/);
      expect(f.service.current).toBe("0.2.4");
    });

    test("낮은 판으로 바꾸는 upgrade(--allow-downgrade)도 먼저 끈다. 앞으로 가는 upgrade 는 묻지 않는다", async () => {
      const f = releaseFixture();
      remember(f.home);
      const server = fakeServer(() => Response.json({ state: "off", checkedAt: "2026-11-13T00:00:00.000Z" }));
      await upgrade({ from: f.release("0.2.4") }, f.deps({ fetch: server.fetch }));
      expect(server.calls).toEqual([]);
      const refused = fakeServer(() => new Response("{}", { status: 503 }));
      await expect(upgrade({ from: f.release("0.2.2"), allowDowngrade: true }, f.deps({ fetch: refused.fetch }))).rejects.toThrow("HTTPS 주소를 끄지 못해 낮은 판으로 바꾸지 않았습니다");
      expect(versionAt(f.app)).toBe("0.2.4");
      expect(await upgrade({ from: f.release("0.2.2"), allowDowngrade: true }, f.deps({ fetch: server.fetch }))).toMatchObject({ status: "upgraded", to: "0.2.2" });
      expect(server.calls).toEqual([{ enabled: false }]);
    });
  });

  /** 조건이 맞은 뒤부터 업그레이드 기록을 쓰지 못한다(디스크 가득 참). */
  const recordsFailWhen = (full: () => boolean) => {
    const real = state.saveUpgradeRecord;
    const spy = spyOn(state, "saveUpgradeRecord").mockImplementation(record => { if (full()) throw new Error("ENOSPC: no space left on device"); real(record); });
    cleanups.push(() => spy.mockRestore());
  };

  for (const when of ["서비스를 내린", "앱을 옮긴"]) test(`${when} 뒤 기록을 쓰지 못해도(디스크 가득 참) 원래 판으로 서비스를 다시 올린다`, async () => {
    const f = releaseFixture();
    let filled = false;
    // 옮기기 전에 자리를 적어 두므로(0.5.0), 옮긴 뒤의 첫 기록은 새 앱을 놓은 다음이다.
    recordsFailWhen(() => filled ||= when === "앱을 옮긴" ? !existsSync(f.app) || versionAt(f.app) !== "0.2.3" : !f.service.loaded);
    await expect(upgrade({ from: f.release("0.2.4") }, f.deps())).rejects.toThrow("ENOSPC");
    expect(filled).toBe(true);
    expect(f.service.current).toBe("0.2.3");
    expect(versionAt(f.app)).toBe("0.2.3");
  });

  test("바꾸다 실패했는데 서비스도 다시 올리지 못하면 서버가 꺼져 있다고 말하고 켜는 방법을 알린다", async () => {
    const f = releaseFixture();
    recordsFailWhen(() => !f.service.loaded);
    const launchctl = (...args: string[]) => args[0] === "bootstrap" ? { ok: false, output: "Operation not permitted" } : f.service.launchctl(...args);
    await expect(upgrade({ from: f.release("0.2.4") }, f.deps({ launchctl }))).rejects.toThrow(/서버가 꺼져 있습니다.*iamceo service install.*ENOSPC/);
  });

  test("사본으로 되돌리면 켜 둔 프로그램을 알린다. --stop-programs 면 끄고 되돌린다", async () => {
    for (const stopPrograms of [false, true]) {
      const f = releaseFixture(), path = join(f.home, "iamceo.db");
      f.onStart(version => { if (version === "0.2.4") bumpSchema(path); });
      await upgrade({ from: f.release("0.2.4") }, f.deps());
      const db = new Database(path);
      db.query("INSERT INTO member_runs (id, project_id, member_name, name, command, cwd, state, pid, proc_started, home, updated_at) SELECT 'run', id, 'x', 'web', 'x', '/x', 'running', 4321, 'then', ?, 1 FROM projects WHERE is_hq = 0").run(f.home);
      db.close();
      let alive = true;
      const deps = f.deps({ processes: { startedAt: () => alive ? "then" : null, signal: () => { alive = false; } } });
      f.logs.length = 0;
      await rollback({ dryRun: true, stopPrograms }, deps);
      expect(f.logs.join("\n")).toContain(stopPrograms ? "프로그램 1개를 끄고 되돌립니다: web" : "프로그램 1개가 계속 돕니다: web");
      expect(alive).toBe(true);
      f.logs.length = 0;
      expect(await rollback({ yes: true, stopPrograms }, deps)).toMatchObject({ status: "rolled_back", databaseRestored: true });
      expect(alive).toBe(!stopPrograms);
      expect(f.logs.join("\n").includes("계속 돕니다")).toBe(!stopPrograms);
    }
  });

  test("--dry-run 은 계획만 보여 주고 받지도 바꾸지도 않는다(시험 환경에서도 된다)", async () => {
    const f = releaseFixture();
    const outcome = await upgrade({ from: f.release("0.2.4"), dryRun: true }, { ...f.deps(), launchctl: undefined });
    expect(outcome).toMatchObject({ status: "dry_run", from: "0.2.3" });
    expect(f.logs.join("\n")).toContain("미리 돌려 보기");
    expect(f.attached).toEqual([]);
    expect(versionAt(f.app)).toBe("0.2.3");
  });
});

// 0.4.0: 33 을 쓰던 판(0.3.5)으로 되돌릴 때는 DB 를 사본으로 바꾸지 않고 판 번호만 내린다(server/lifecycle/step-down.ts).
describe("34 → 33 되돌리기", () => {
  const sql = <T>(home: string, run: (db: Database) => T): T => { const db = new Database(join(home, "iamceo.db")); try { return run(db); } finally { db.close(); } };
  async function stepped(options: { ready?: boolean; from?: string } = {}) {
    const f = releaseFixture(), path = join(f.home, "iamceo.db"), from = options.from ?? "0.3.5";
    makeApp(f.app, from);
    // 새 판이 뜨면 34 로 올리고 그 뒤의 말 하나를 적는다. 옛 판은 33 만 연다.
    sql(f.home, db => { db.exec("PRAGMA user_version = 33"); });
    f.onStart(version => {
      if (version === "0.4.0") sql(f.home, db => db.exec("PRAGMA user_version = 34; INSERT OR REPLACE INTO settings (key, value) VALUES ('after-upgrade', '1')"));
      else if (schemaOf(path) % 1000 > 33) f.failing.add(version);
    });
    f.service.launchctl("bootout"); f.service.launchctl("bootstrap");
    if (options.ready === false) f.failing.add("0.4.0");
    const upgraded = await upgrade({ from: f.release("0.4.0") }, f.deps()).then(outcome => outcome.status, error => (error as Error).message);
    const kept = () => sql(f.home, db => db.query("SELECT value FROM settings WHERE key = 'after-upgrade'").get() !== null);
    const uploadCard = () => {
      const project = sql(f.home, db => db.query<{ id: string }, []>("SELECT id FROM projects WHERE is_hq = 0").get()!.id);
      withStore(path, "createDecision", [{ projectId: project, memberId: null, who: "총괄", title: "GitHub에 올릴까요?", options: [{ k: "yes", label: "올리기" }] }], f.env);
      sql(f.home, db => db.query("INSERT INTO server_cards SELECT id, project_id, 'push', '{}', 'asked', NULL, NULL, 1, 1 FROM decisions").run());
    };
    const card = () => sql(f.home, db => db.query("SELECT d.status, c.state FROM decisions d JOIN server_cards c ON c.decision_id = d.id").get());
    const program = (state: string) => sql(f.home, db => db.query("INSERT OR REPLACE INTO member_runs (id, project_id, member_name, name, command, cwd, state, pid, proc_started, home, updated_at) SELECT 'run', id, 'x', 'web', 'x', '/x', ?, 4321, 'then', ?, 1 FROM projects WHERE is_hq = 0").run(state, f.home));
    const dir = () => dirname(listUpgradeRecords(f.home)[0]!.plist);
    return { ...f, path, upgraded, kept, uploadCard, card, program, dir };
  }

  test("--yes 없이 판 번호만 내리고 업그레이드 뒤의 기록을 그대로 둔다. 열린 올리기 카드는 닫는다", async () => {
    const f = await stepped();
    expect(f.upgraded).toBe("upgraded");
    f.uploadCard();
    expect(await rollback({ dryRun: true }, f.deps())).toMatchObject({ status: "dry_run", databaseRestored: false, steppedDown: true });
    expect(schemaOf(f.path)).toBe(34);
    expect(f.card()).toEqual({ status: "open", state: "asked" });
    expect(await rollback({}, f.deps())).toMatchObject({ status: "rolled_back", to: "0.3.5", databaseRestored: false, steppedDown: true });
    expect(schemaOf(f.path)).toBe(33);
    expect(f.kept()).toBe(true);
    expect(f.card()).toEqual({ status: "closed", state: "closed" });
    expect(f.service.current).toBe("0.3.5");
    expect(readdirSync(f.dir()).filter(name => name.startsWith("after-upgrade-"))).toEqual([]);
    expect(f.logs.join("\n")).toContain("판 번호만 34 → 33");
  });

  test("막히면 까닭을 보이고 아무것도 바꾸지 않는다. --yes 만으로는 사본으로 가지 않고, --yes --database-copy 면 예전처럼 사본으로 돌아간다", async () => {
    const f = await stepped();
    sql(f.home, db => db.exec("INSERT INTO restores SELECT 'rs', id, 'ck', '/x', 't', '[]', 'running', 1, NULL FROM projects WHERE is_hq = 0"));
    const bootouts = () => f.service.calls.filter(call => call === "bootout").length, before = bootouts();
    for (const options of [{}, { yes: true }]) await expect(rollback(options, f.deps())).rejects.toThrow("파일을 되돌리는 중인 것이 1건");
    await expect(rollback({ databaseCopy: true }, f.deps())).rejects.toThrow("--yes");
    expect(await rollback({ dryRun: true }, f.deps())).toMatchObject({ steppedDown: true });
    expect(f.logs.join("\n")).toContain("--yes --database-copy");
    expect(bootouts()).toBe(before);
    expect(versionAt(f.app)).toBe("0.4.0");
    expect(schemaOf(f.path)).toBe(34);
    const done = await rollback({ yes: true, databaseCopy: true }, f.deps());
    expect(done).toMatchObject({ status: "rolled_back", databaseRestored: true });
    expect(done.steppedDown).toBeUndefined();
    expect(schemaOf(f.path)).toBe(33);
    expect(f.kept()).toBe(false);
    expect(readdirSync(f.dir()).some(name => name.startsWith("after-upgrade-"))).toBe(true);
  });

  test("미리 볼 때는 괜찮았는데 서비스를 내린 사이에 막는 것이 생기면, 코드를 바꾸기 전에 멈추고 서비스를 다시 올린다", async () => {
    const f = await stepped();
    const launchctl = (...args: string[]) => { if (args[0] === "bootout") f.program("running"); return f.service.launchctl(...args); };
    await expect(rollback({}, f.deps({ launchctl }))).rejects.toThrow("켜 둔 프로그램이 1개");
    expect(versionAt(f.app)).toBe("0.4.0");
    expect(f.service.current).toBe("0.4.0");
    expect(schemaOf(f.path)).toBe(34);
    expect(latestRollbackTarget(f.home)?.phase).toBe("done");
    let alive = true;
    const processes = { startedAt: () => alive ? "then" : null, signal: () => { alive = false; } };
    expect(await rollback({ stopPrograms: true }, f.deps({ processes }))).toMatchObject({ status: "rolled_back", steppedDown: true });
    expect(alive).toBe(false);
    expect(sql(f.home, db => db.query("SELECT state FROM member_runs").get())).toEqual({ state: "stopped" });
  });

  test("비서가 있는 DB 를 0.3.0 보다 낮은 판으로 되돌릴 때는 내리지 않고 사본으로 돌아간다. 대화가 빠진다고 먼저 말하고 --yes 를 받는다", async () => {
    const f = await stepped({ from: "0.2.13" });
    const seat = () => sql(f.home, db => {
      const project = db.query<{ id: string }, []>("SELECT id FROM projects WHERE is_hq = 0").get()!.id;
      db.query("INSERT INTO members (id, project_id, handle, name, role, kind, origin, status, cwd, token, created_at, updated_at) VALUES ('sec', ?, 'secretary', '비서', '비서', 'secretary', 'runner', 'asleep', '/x', 'sec', 'x', 'x')").run(project);
    });
    seat();
    expect(await rollback({ dryRun: true }, f.deps())).toMatchObject({ databaseRestored: true });
    expect(f.logs.join("\n")).toContain("0.2.13 에서는 비서를 쓸 수 없습니다");
    await expect(rollback({}, f.deps())).rejects.toThrow("--yes");
    expect(schemaOf(f.path)).toBe(34);
    const done = await rollback({ yes: true }, f.deps());
    expect(done).toMatchObject({ status: "rolled_back", to: "0.2.13", databaseRestored: true });
    expect(done.steppedDown).toBeUndefined();
    expect(f.kept()).toBe(false);
  });

  test("직전 판이 준비되지 않으면 판 번호와 닫은 카드까지 원래대로 돌린다", async () => {
    const f = await stepped();
    f.uploadCard();
    f.failing.add("0.3.5");
    await expect(rollback({}, f.deps())).rejects.toThrow("바꾼 것을 모두 원래대로 돌렸습니다");
    expect(schemaOf(f.path)).toBe(34);
    expect(f.card()).toEqual({ status: "open", state: "asked" });
    expect(f.service.current).toBe("0.4.0");
    f.failing.delete("0.3.5");
    expect(await rollback({}, f.deps())).toMatchObject({ status: "rolled_back", steppedDown: true });
  });

  test("직전 판이 준비되지 않으면 거둔 아침 브리핑도 줄에 돌려놓고, 끈 프로그램은 꺼진 채라고 알린다", async () => {
    const f = await stepped();
    const ids = sql(f.home, db => db.query<{ project: string }, []>("SELECT id AS project FROM projects WHERE is_hq = 0").get()!);
    withStore(f.path, "createMember", [{ projectId: ids.project, handle: "secretary", name: "비서", role: "비서", kind: "secretary", origin: "runner", cwd: f.root }], f.env);
    const member = sql(f.home, db => db.query<{ id: string }, []>("SELECT id FROM members WHERE kind = 'secretary'").get()!.id);
    withStore(f.path, "enqueue", [{ projectId: ids.project, memberId: member, kind: "system", text: "아침 브리핑", wake: true }], f.env);
    sql(f.home, db => db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, delivery_id, created_at, updated_at) SELECT 'op', project_id, 'briefing', 'x', 'x', 'queued', '{}', id, 1, 1 FROM deliveries WHERE text = '아침 브리핑'").run());
    f.program("running");
    const briefing = () => sql(f.home, db => db.query("SELECT d.status, d.last_error, o.state, r.phase, r.reason FROM deliveries d JOIN secretary_openers o ON o.delivery_id = d.id LEFT JOIN delivery_recovery r ON r.delivery_id = d.id").get());
    const before = briefing();
    expect(before).toMatchObject({ status: "queued", state: "queued" });
    let alive = true;
    const processes = { startedAt: () => alive ? "then" : null, signal: () => { alive = false; } };
    f.failing.add("0.3.5");
    await expect(rollback({ stopPrograms: true }, f.deps({ processes }))).rejects.toThrow("켜 둔 프로그램 1개는 꺼진 채입니다");
    expect(schemaOf(f.path)).toBe(34);
    expect(briefing()).toEqual(before);
    f.failing.delete("0.3.5");
    await rollback({}, f.deps({ processes }));
    expect(briefing()).toMatchObject({ status: "failed", state: "off" });
  });

  test("새 서버가 준비되지 못한 자동 되돌리기도 먼저 판 번호를 내린다. 막히면 사본으로 돌아간다", async () => {
    const f = await stepped({ ready: false });
    expect(f.upgraded).toContain("판 번호만 33 으로 내렸습니다");
    expect(schemaOf(f.path)).toBe(33);
    expect(f.kept()).toBe(true);
    expect(f.service.current).toBe("0.3.5");
    // 다시 올릴 때 막는 것이 생긴다.
    f.onStart(version => { if (version === "0.4.0") { sql(f.home, db => db.exec("PRAGMA user_version = 34")); f.program("running"); } });
    await expect(upgrade({ from: f.release("0.4.0") }, f.deps())).rejects.toThrow("DB 도 업그레이드 전 사본으로 되돌렸습니다");
    expect(schemaOf(f.path)).toBe(33);
    expect(f.service.current).toBe("0.3.5");
  });

  test("업그레이드 뒤에 자료 그림을 옮겼으면 0.3.5 로는 1033 으로 내리고, 그 표시를 모르는 0.3.4 로는 사본으로 간다", async () => {
    const f = await stepped();
    sql(f.home, db => db.exec("PRAGMA user_version = 1034"));
    f.onStart(() => {});
    expect(await rollback({}, f.deps())).toMatchObject({ steppedDown: true });
    expect(schemaOf(f.path)).toBe(1033);
    const old = await stepped({ from: "0.3.4" });
    sql(old.home, db => db.exec("PRAGMA user_version = 1034"));
    await expect(rollback({}, old.deps())).rejects.toThrow("--yes");
    expect(old.logs.join("\n")).toContain("put-back");
    expect(await rollback({ yes: true }, old.deps())).toMatchObject({ databaseRestored: true });
    expect(schemaOf(old.path)).toBe(33);
  });
});

describe("git 체크아웃 업그레이드", () => {
  function gitFixture() {
    const base = baseFixture();
    const checkout = join(base.root, "live");
    mkdirSync(join(checkout, "bin"), { recursive: true });
    const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
    const sh = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "-C", checkout, ...args], { env: gitEnv, stdout: "pipe", stderr: "pipe" });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    sh("init", "-q", "-b", "main");
    const commit = (version: string) => {
      writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "iamceo", version }) + "\n");
      writeFileSync(join(checkout, "bin", "iamceo.ts"), `// ${version}\n`);
      sh("add", "-A"); sh("commit", "-q", "-m", version);
      return sh("rev-parse", "HEAD");
    };
    const c1 = commit("0.2.3");
    sh("switch", "-q", "-c", "next");
    const c2 = commit("0.2.4");
    sh("switch", "-q", "main");
    const bun = join(base.root, "bun"), entry = join(checkout, "bin", "iamceo.ts");
    base.writePlist([bun, entry, "serve"]);
    const versionNow = () => JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version as string;
    const installs: string[] = [];
    // git 은 진짜로 돌리고, bun 쪽(설치·build ID)만 흉내 낸다.
    const run: CommandRunner = (command, options = {}) => {
      if (command[0] === "git") {
        const result = Bun.spawnSync(command, { cwd: options.cwd, env: gitEnv, stdout: "pipe", stderr: "pipe" });
        return { code: result.exitCode ?? -1, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
      }
      if (command[0] === bun && command[1] === "install") { installs.push(versionNow()); return { code: 0, stdout: "", stderr: "" }; }
      if (command[0] === bun && command[1] === entry && command[2] === "build-id") return { code: 0, stdout: `${buildIdFor(versionNow())}\n`, stderr: "" };
      return { code: 2, stdout: "", stderr: "unexpected command" };
    };
    const service = fakeService(versionNow);
    const readiness = async (_config: unknown, expected: { buildId: string | null; version: string }) => {
      if (expected.version !== service.current || (expected.buildId !== null && expected.buildId !== buildIdFor(service.current!))) throw new LifecycleError(`다른 판(${service.current})`);
    };
    const deps = (extra: Partial<LifecycleDeps> = {}): LifecycleDeps => ({
      launchctl: service.launchctl, userHome: base.userHome, uid: 501, env: base.env, sleep: async () => {}, log: line => base.logs.push(line),
      readiness, rehearse: base.rehearse, run, appRunning: () => false, brewCaskrooms: [], scratch: base.root, ...extra,
    });
    return { ...base, checkout, sh, c1, c2, bun, entry, service, installs, deps };
  }

  test("커밋으로 옮기고(reset --keep) 새 코드로 DB 사본을 돌려 본 뒤 올린다. rollback 은 직전 커밋으로", async () => {
    const f = gitFixture();
    const outcome = await upgrade({ target: "next" }, f.deps());
    expect(outcome).toMatchObject({ status: "upgraded", mode: "git", from: f.c1, to: f.c2 });
    expect(f.sh("rev-parse", "HEAD")).toBe(f.c2);
    expect(f.sh("branch", "--show-current")).toBe("main");
    expect(f.service.current).toBe("0.2.4");
    expect(f.installs).toEqual(["0.2.4"]);
    const [record] = listUpgradeRecords(f.home);
    expect(record).toMatchObject({ mode: "git", phase: "done", checkout: f.checkout, from: { rev: f.c1, version: "0.2.3", buildId: buildIdFor("0.2.3") }, to: { rev: f.c2, version: "0.2.4", buildId: buildIdFor("0.2.4") } });
    // 예행은 새 코드로, 서버를 내린 뒤 만든 DB 사본에 한다.
    expect(f.rehearsals).toEqual([{ command: [f.bun, f.entry], cwd: f.checkout, source: record!.database!, timeoutMs: 600_000 }]);
    const back = await rollback({}, f.deps());
    expect(back).toMatchObject({ status: "rolled_back", mode: "git", databaseRestored: false });
    expect(f.sh("rev-parse", "HEAD")).toBe(f.c1);
    expect(f.service.current).toBe("0.2.3");
  });

  test("앞으로 가지 않는 커밋, 커밋하지 않은 변경, 같은 커밋은 바꾸지 않는다", async () => {
    const f = gitFixture();
    expect(await upgrade({ target: "main" }, f.deps())).toMatchObject({ status: "current" });
    writeFileSync(join(f.checkout, "bin", "iamceo.ts"), "// local edit\n");
    await expect(upgrade({ target: "next" }, f.deps())).rejects.toThrow("커밋하지 않은 변경");
    f.sh("checkout", "--", "bin/iamceo.ts");
    await upgrade({ target: "next" }, f.deps());
    await expect(upgrade({ target: f.c1 }, f.deps())).rejects.toThrow("앞으로 가는 커밋이 아닙니다");
    await expect(upgrade({ version: "0.2.5" }, f.deps())).rejects.toThrow("커밋으로 올립니다");
    expect(f.sh("rev-parse", "HEAD")).toBe(f.c2);
  });

  test("rollback: 커밋하지 않은 변경이 있으면 서비스를 내리기 전에 멈추고, 기록 뒤에 커밋을 옮겼으면 되돌리지 않는다", async () => {
    const f = gitFixture();
    await upgrade({ target: "next" }, f.deps());
    writeFileSync(join(f.checkout, "bin", "iamceo.ts"), "// local edit\n");
    const calls = f.service.calls.length;
    await expect(rollback({}, f.deps())).rejects.toThrow("커밋하지 않은 변경이 있어 되돌리지 않았습니다");
    expect(f.service.calls.slice(calls)).not.toContain("bootout");
    expect(f.service.current).toBe("0.2.4");
    expect(listUpgradeRecords(f.home)[0]!.phase).toBe("done");
    f.sh("checkout", "--", "bin/iamceo.ts");
    // 기록 뒤에 직접 다른 커밋으로 옮겼다.
    writeFileSync(join(f.checkout, "package.json"), JSON.stringify({ name: "iamceo", version: "0.2.5" }) + "\n");
    f.sh("commit", "-q", "-am", "0.2.5");
    await expect(rollback({}, f.deps())).rejects.toThrow("다른 방법으로 판이 바뀌었습니다");
    expect(f.sh("rev-parse", "HEAD")).not.toBe(f.c1);
    f.sh("reset", "-q", "--hard", f.c2);
    expect(await rollback({}, f.deps())).toMatchObject({ status: "rolled_back", mode: "git" });
    expect(f.sh("rev-parse", "HEAD")).toBe(f.c1);
  });

  test("커밋을 옮기다 실패하고 기록도 쓰지 못하면 서비스를 다시 올리고 커밋을 되돌린다", async () => {
    const f = gitFixture(), real = state.saveUpgradeRecord;
    const spy = spyOn(state, "saveUpgradeRecord").mockImplementation(record => { if (!f.service.loaded) throw new Error("ENOSPC"); real(record); });
    try { await expect(upgrade({ target: "next" }, f.deps())).rejects.toThrow("ENOSPC"); } finally { spy.mockRestore(); }
    expect(f.service.current).toBe("0.2.3");
    expect(f.sh("rev-parse", "HEAD")).toBe(f.c1);
  });

  test("새 코드의 예행이 실패하면 직전 커밋으로 되돌려 다시 올린다", async () => {
    const f = gitFixture();
    f.failRehearsal();
    await expect(upgrade({ target: "next" }, f.deps())).rejects.toThrow("직전 판 0.2.3 으로 되돌렸습니다");
    expect(f.sh("rev-parse", "HEAD")).toBe(f.c1);
    expect(f.service.loaded).toBe(true);
    expect(f.service.current).toBe("0.2.3");
    expect(listUpgradeRecords(f.home)[0]!.phase).toBe("rolled_back");
  });
});

// 0.5.0 올리는 사람 점검: 업그레이드·되돌리기 도중에 Mac 이 꺼져도 다시 실행하면 이어서 끝난다. 끊긴 순간의 디스크 모양을 만들어 놓고 다시 부른다.
describe("도중에 끊긴 업그레이드와 되돌리기", () => {
  const upgraded = async (bump = false) => {
    const f = releaseFixture();
    if (bump) f.onStart(version => { if (version === "0.2.4" && schemaOf(join(f.home, "iamceo.db")) === MIGRATIONS.length) bumpSchema(join(f.home, "iamceo.db")); });
    const source = f.release("0.2.4");
    await upgrade({ from: source }, f.deps());
    const record = listUpgradeRecords(f.home)[0]!;
    const cut = (patch: Partial<UpgradeRecord>) => { const next = { ...record, ...patch }; delete next.finishedAt; saveUpgradeRecord(next); f.service.launchctl("bootout"); };
    return { f, source, record, dir: upgradeDir(f.home, record.id), cut };
  };

  test("새 앱을 놓고 서버를 켜기 전에 끊기면, 다시 upgrade 할 때 서버를 켜고 기록을 마친다", async () => {
    for (const phase of ["stopped", "replaced"] as const) {
      const { f, source, cut } = await upgraded();
      cut({ phase });
      expect(f.service.loaded).toBe(false);
      expect(await upgrade({ from: source }, f.deps())).toMatchObject({ status: "current", to: "0.2.4" });
      expect(f.service.current).toBe("0.2.4");
      expect(listUpgradeRecords(f.home).map(r => r.phase)).toEqual(["done"]);
      expect(f.logs.at(-1)).toContain("끝나지 않았던 업그레이드를 마치고");
      // 그 뒤에는 예전처럼 rollback 할 수 있다.
      expect(await rollback({ yes: true }, f.deps())).toMatchObject({ status: "rolled_back", to: "0.2.3" });
    }
  });

  test("되돌리다 앱을 바꾸기 전에 끊긴 뒤 upgrade 로 새 판을 켜면, 되돌리는 중이라는 표시가 남지 않는다", async () => {
    const { f, source, record, dir } = await upgraded();
    f.service.launchctl("bootout");
    markRollingBack(f.home, record.id, true);
    expect(await upgrade({ from: source }, f.deps())).toMatchObject({ status: "current", to: "0.2.4" });
    expect([f.service.current, existsSync(join(dir, "rolling-back"))]).toEqual(["0.2.4", false]);
  });

  test("옛 앱을 옮긴 직후 끊겨 앱이 없어도 upgrade 와 rollback 이 모두 된다", async () => {
    for (const next of ["upgrade", "rollback"] as const) {
      const { f, source, cut } = await upgraded();
      cut({ phase: "stopped" });
      rmSync(f.app, { recursive: true });
      if (next === "upgrade") expect(await upgrade({ from: source }, f.deps())).toMatchObject({ status: "upgraded", from: "0.2.3", to: "0.2.4" });
      else expect(await rollback({ yes: true }, f.deps())).toMatchObject({ status: "rolled_back", to: "0.2.3" });
      expect(versionAt(f.app)).toBe(next === "upgrade" ? "0.2.4" : "0.2.3");
      expect(f.service.current).toBe(next === "upgrade" ? "0.2.4" : "0.2.3");
    }
  });

  test("되돌리다 끊기면 다시 rollback 할 때 이어서 끝낸다(앱만 바꾼 뒤, DB 를 옆으로 뺀 뒤, DB 까지 바꾼 뒤)", async () => {
    for (const at of ["app", "aside", "database"] as const) {
      const { f, record, dir } = await upgraded(true), db = join(f.home, "iamceo.db");
      f.service.launchctl("bootout");
      markRollingBack(f.home, record.id, true);
      renameSync(f.app, join(dir, "rolled-back-20261226T000000Z.app"));
      renameSync(record.previousApp!, f.app);
      if (at !== "app") {
        mkdirSync(join(dir, "after-upgrade-20261226T000000Z"));
        for (const suffix of ["", "-wal", "-shm"]) if (existsSync(db + suffix)) renameSync(db + suffix, join(dir, "after-upgrade-20261226T000000Z", `iamceo.db${suffix}`));
        if (at === "database") cpSync(record.database!, db);
      }
      expect(await rollback({ yes: true }, f.deps())).toMatchObject({ status: "rolled_back", to: "0.2.3" });
      expect(f.service.current).toBe("0.2.3");
      expect(schemaOf(db)).toBe(MIGRATIONS.length);
      expect(listUpgradeRecords(f.home)[0]!.phase).toBe("rolled_back");
      // 업그레이드 뒤에 쌓인 DB 는 옆에 남아 있다.
      const aside = readdirSync(dir).filter(name => name.startsWith("after-upgrade-"));
      expect(aside).toHaveLength(1);
      expect(schemaOf(join(dir, aside[0]!, "iamceo.db"))).toBe(MIGRATIONS.length + 1);
      expect(existsSync(join(dir, "rolling-back"))).toBe(false);
    }
  });

  test("끊긴 되돌리기를 이을 때도 켜 둔 프로그램을 알리고, --stop-programs 면 끈다(이미 옆으로 뺀 DB 에서 읽는다)", async () => {
    for (const [at, stopPrograms] of [["aside", false], ["aside", true], ["database", false], ["database", true]] as const) {
      const { f, record, dir } = await upgraded(true), path = join(f.home, "iamceo.db"), aside = join(dir, "after-upgrade-20261226T000000Z");
      const db = new Database(path);
      db.query("INSERT INTO member_runs (id, project_id, member_name, name, command, cwd, state, pid, proc_started, home, updated_at) SELECT 'run', id, 'x', 'web', 'x', '/x', 'running', 4321, 'then', ?, 1 FROM projects WHERE is_hq = 0").run(f.home);
      db.close();
      f.service.launchctl("bootout");
      markRollingBack(f.home, record.id, true);
      mkdirSync(aside);
      for (const suffix of ["", "-wal", "-shm"]) if (existsSync(path + suffix)) renameSync(path + suffix, join(aside, `iamceo.db${suffix}`));
      if (at === "database") cpSync(record.database!, path);
      let alive = true;
      f.logs.length = 0;
      await rollback({ yes: true, stopPrograms }, f.deps({ processes: { startedAt: () => alive ? "then" : null, signal: () => { alive = false; } } }));
      expect([at, stopPrograms, alive, f.logs.join("\n").includes("프로그램 1개가 계속 돕니다: web")]).toEqual([at, stopPrograms, !stopPrograms, !stopPrograms]);
    }
  });

  test("바꾸다 실패했는데 옮긴 앱도 돌려놓지 못했으면, 기록을 남겨 다음 upgrade 가 그 앱을 찾아 돌려놓는다", async () => {
    const f = releaseFixture(), source = f.release("0.2.4"), real = runtime.moveBundle;
    const spy = spyOn(runtime, "moveBundle").mockImplementation((from, to) => { if (to === f.app) throw new Error("EIO"); real(from, to); });
    try { await expect(upgrade({ from: source }, f.deps())).rejects.toThrow("EIO"); } finally { spy.mockRestore(); }
    expect(existsSync(f.app)).toBe(false);
    expect(await upgrade({ from: source }, f.deps())).toMatchObject({ status: "upgraded", from: "0.2.3", to: "0.2.4" });
    expect(f.service.current).toBe("0.2.4");
  });

  test("끊긴 업그레이드가 남긴 앱 사본과 빈 기록은 다음 업그레이드가 치운다. 지금 도는 것은 두고, 끝나지 않은 옛 기록도 정리한다", async () => {
    const f = releaseFixture(), id = (n: number) => `u-20261101T00000${n}Z-0000000${n}`;
    for (const n of [1, 2]) { makeApp(join(f.apps, `.iamceo-upgrade-${id(n)}`, "IAMCEO.app"), "0.2.4"); mkdirSync(upgradeDir(f.home, id(n)), { recursive: true }); }
    writeFileSync(join(upgradeDir(f.home, id(2)), "pid"), `${process.pid}\n`); // 지금 도는 업그레이드
    mkdirSync(upgradeDir(f.home, id(3)), { recursive: true });
    saveUpgradeRecord({ format: 1, id: id(3), mode: "release", phase: "stopped", startedAt: "2026-11-01T00:00:03.000Z", home: f.home, from: { version: "0.2.2", buildId: null, schemaVersion: null }, to: { version: "0.2.3", buildId: null }, plist: f.plistPath, database: null });
    await upgrade({ from: f.release("0.2.4") }, f.deps());
    expect(readdirSync(f.apps).sort()).toEqual([`.iamceo-upgrade-${id(2)}`, "IAMCEO.app"]);
    expect(existsSync(upgradeDir(f.home, id(1)))).toBe(false);
    await upgrade({ from: f.release("0.2.5") }, f.deps());
    expect(listUpgradeRecords(f.home).map(r => r.phase)).toEqual(["done", "done"]);
  });

  test("DB 를 사본으로 되돌리면, 그 DB 가 모르는 팀장 세션을 옛 판을 켜기 전에 끝낸다", async () => {
    const { f } = await upgraded(true), order: string[] = [];
    delete f.env.IAMCEO_CORE_SOCKET; // 시험 틀이 따로 정해 둔 소켓 대신 이 홈의 기본 소켓으로 본다.
    const core = { answers: async () => true, stop: async () => { order.push("stop"); return true; }, kill: async (address: string) => { order.push(`kill ${address} ${f.service.loaded}`); },
      terminals: async () => [{ address: "t1", state: "finished", labels: { "iamceo.member": "m_a" } }, { address: "t3", state: "live", labels: { "iamceo.member": "m_a" } }, { address: "t4", state: "live" }] as CoreTerminalInfo[] };
    await rollback({ yes: true }, f.deps({ core }));
    expect(order).toEqual(["kill t3 false"]);
    expect(f.logs.join("\n")).toContain("업그레이드 뒤에 새로 연 팀장 세션은");
  });

  test("실행 엔진 소켓을 따로 정해 두었으면 사본으로 되돌려도 다른 홈의 팀장일 수 있는 세션을 끝내지 않는다", async () => {
    const { f } = await upgraded(true), killed: string[] = [];
    delete f.env.IAMCEO_CORE_SOCKET;
    updateConfigFile({ coreSocket: join(f.home, "shared-core.sock") }, f.env);
    const core = { answers: async () => true, stop: async () => { killed.push("stop"); return true; }, kill: async (address: string) => { killed.push(address); },
      terminals: async () => [{ address: "t9", state: "live", labels: { "iamceo.member": "m_other_home" } }] as CoreTerminalInfo[] };
    await rollback({ yes: true }, f.deps({ core }));
    expect(killed).toEqual([]);
    expect(f.logs.join("\n")).toContain("소켓을 따로 정해 두어");
  });
});
