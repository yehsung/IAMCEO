// scripts/check.sh server(인자 없음): 파일마다 새 프로세스, 여러 파일을 나란히, 떨어진 파일만 한 번 더.
// 진짜 check.sh 와 run-test-files.ts 를 작은 저장소(시험 파일 몇 개)에 복사해 돌린다. 이 저장소의 시험을 다시 부르지 않는다.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture(files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "chk-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo"), scratch = join(dir, "tmp");
  for (const path of [join(repo, "scripts"), join(repo, "tests"), scratch]) mkdirSync(path, { recursive: true });
  for (const name of ["check.sh", "run-test-files.ts"]) copyFileSync(join(root, "scripts", name), join(repo, "scripts", name));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(repo, "tests", `${name}.test.ts`), `import { expect, test } from "bun:test";\nimport { appendFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";\nconst dir = ${JSON.stringify(dir)};\n${body}\n`);
  }
  const env = (extra: Record<string, string>) => ({ PATH: process.env.PATH!, HOME: dir, TMPDIR: scratch, GITHUB_STEP_SUMMARY: join(dir, "summary.md"), ...extra });
  const command = ["/bin/bash", join(repo, "scripts/check.sh"), "server"];
  const check = (extra: Record<string, string> = {}) => {
    const result = Bun.spawnSync(command, { env: env(extra), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
  };
  const start = (extra: Record<string, string> = {}) => Bun.spawn(command, { env: env(extra), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { dir, scratch, check, start, read: (name: string) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "" };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("모두 통과하면 0 으로 끝나고, 파일 수와 0 failed·0 flaky 를 알린다", () => {
  const f = fixture({ a: `test("a", () => {});`, b: `test("b", () => {});` });
  const result = f.check();
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain("server tests: 2 files, 0 failed, 0 flaky");
  expect(readdirSync(f.scratch)).toEqual([]);
}, 60_000);

test("떨어진 파일은 새 프로세스에서 한 번 더: 통과하면 FLAKY(성공), 또 떨어지면 FAILED(실패)", () => {
  const f = fixture({
    ok: `test("ok", () => { appendFileSync(dir + "/runs", "ok\\n"); });`,
    shaky: `test("shaky", () => { const first = !existsSync(dir + "/seen"); writeFileSync(dir + "/seen", ""); appendFileSync(dir + "/runs", "shaky " + process.pid + "\\n"); expect(first).toBe(false); });`,
  });
  const flaky = f.check();
  expect(flaky.code, flaky.output).toBe(0);
  expect(flaky.output).toContain("== re-run in a fresh process: tests/shaky.test.ts");
  expect(flaky.output).toContain("server tests: 2 files, 0 failed, 1 flaky");
  expect(flaky.output).toContain("FLAKY: tests/shaky.test.ts (failed once, passed on re-run)");
  // 떨어진 파일만 다시 돌고, 두 번은 서로 다른 프로세스다.
  const runs = f.read("runs").trim().split("\n");
  expect(runs.filter(line => line === "ok").length).toBe(1);
  expect(new Set(runs.filter(line => line.startsWith("shaky"))).size).toBe(2);
  expect(f.read("summary.md")).toContain("FLAKY: tests/shaky.test.ts");
  // 0.4.0(S13 B3): 처음 떨어진 까닭을 끝에 다시 보여 준다. 통과한 시험의 줄은 옮기지 않는다.
  const end = flaky.output.slice(flaky.output.indexOf("== first failure of tests/shaky.test.ts"));
  expect(end).toContain("Expected: false");
  expect(end).toContain("(fail) shaky");
  expect(end).not.toContain("(pass)");
  expect(end.indexOf("(fail) shaky")).toBeLessThan(end.indexOf("server tests: 2 files"));

  const g = fixture({ ok: `test("ok", () => {});`, bad: `test("bad", () => { expect(1).toBe(2); });` });
  const broken = g.check();
  expect(broken.code).toBe(1);
  expect(broken.output).toContain("server tests: 2 files, 1 failed, 0 flaky");
  expect(broken.output).toContain("FAILED: tests/bad.test.ts");
  expect(broken.output).not.toContain("FAILED: tests/ok.test.ts");
  expect(broken.output).not.toContain("== first failure of");

  // 다시 돌리기를 끄면 한 번 떨어진 것으로 실패다.
  const h = fixture({ shaky: `test("shaky", () => { const first = !existsSync(dir + "/seen"); writeFileSync(dir + "/seen", ""); expect(first).toBe(false); });` });
  const once = h.check({ IAMCEO_TEST_RETRY: "0" });
  expect(once.code).toBe(1);
  expect(once.output).not.toContain("re-run in a fresh process");
}, 60_000);

test("시험이 시작하기 전에 죽은 파일과 시험마다의 시간 제한을 넘긴 파일도 실패다", () => {
  const f = fixture({ crash: `throw new Error("not even started");`, slow: `test("slow", async () => { await Bun.sleep(20_000); });` });
  const result = f.check({ IAMCEO_TEST_RETRY: "0", IAMCEO_TEST_TIMEOUT_MS: "300" });
  expect(result.code).toBe(1);
  expect(result.output).toContain("FAILED: tests/crash.test.ts");
  expect(result.output).toContain("FAILED: tests/slow.test.ts");
}, 60_000);

test("IAMCEO_TEST_JOBS 만큼 나란히 돌고(기본 4), 파일마다 홈이 따로이며, 출력은 파일끼리 섞이지 않는다", () => {
  // 넷이 함께 떠 있어야만 통과하는 시험: 서로의 표시를 기다린다.
  const meet = (name: string) => `test("meet", async () => {
    appendFileSync(process.env.IAMCEO_HOME + "/mine", "x"); expect(readdirSync(process.env.IAMCEO_HOME!)).toEqual(["mine"]);
    writeFileSync(dir + "/here-${name}", "");
    for (let i = 0; i < 5; i++) { console.log("line ${name}"); await Bun.sleep(20); }
    for (let i = 0; i < 400 && readdirSync(dir).filter(item => item.startsWith("here-")).length < 4; i++) await Bun.sleep(50);
    expect(readdirSync(dir).filter(item => item.startsWith("here-")).length).toBe(4);
  });`;
  const f = fixture(Object.fromEntries(["a", "b", "c", "d"].map(name => [name, meet(name)])));
  const result = f.check({ IAMCEO_TEST_RETRY: "0" });
  expect(result.code, result.output).toBe(0);
  const order = result.output.split("\n").filter(line => line.startsWith("line ")).join("");
  expect(order.length).toBe("line a".length * 20);
  for (const name of ["a", "b", "c", "d"]) expect(order).toContain(`line ${name}`.repeat(5));

  // 하나씩이면 겹치지 않는다.
  const solo = `test("solo", async () => { expect(existsSync(dir + "/busy")).toBe(false); writeFileSync(dir + "/busy", ""); await Bun.sleep(150); (await import("node:fs")).unlinkSync(dir + "/busy"); });`;
  const g = fixture({ a: solo, b: solo, c: solo });
  const serial = g.check({ IAMCEO_TEST_JOBS: "1", IAMCEO_TEST_RETRY: "0" });
  expect(serial.code, serial.output).toBe(0);
}, 90_000);

test("거의 기다리기만 하는 파일은 따로 둔 줄에서 나란히 돈다. 하나씩(IAMCEO_TEST_JOBS=1)이면 청하지 않는 한 겹치지 않는다. 오래 걸린 파일을 벽시계·CPU 시간과 함께 알린다", () => {
  // member-health 는 run-test-files.ts 의 WAITING 에 있는 이름이다. 셋 다 서로를 만나야 통과한다: 보통 줄 하나와 기다리는 줄 둘이 함께 돌 때만 된다.
  const meet = (name: string) => `test("${name}", async () => {
    writeFileSync(dir + "/here-${name}", "");
    for (let i = 0; i < 400 && readdirSync(dir).filter(item => item.startsWith("here-")).length < 3; i++) await Bun.sleep(50);
    expect(readdirSync(dir).filter(item => item.startsWith("here-")).length).toBe(3);
  }, 25_000);`;
  const f = fixture({ a: meet("a"), "member-health": meet("m"), "terminal-stream": meet("t") });
  const beside = f.check({ IAMCEO_TEST_JOBS: "1", IAMCEO_TEST_WAIT_JOBS: "2", IAMCEO_TEST_RETRY: "0" });
  expect(beside.code, beside.output).toBe(0);
  expect(beside.output).toContain("server tests: 3 files, 0 failed, 0 flaky");
  const slowest = beside.output.slice(beside.output.indexOf("slowest files (wall, CPU):"));
  for (const name of ["a", "member-health", "terminal-stream"]) expect(slowest).toMatch(new RegExp(`\\d+\\.\\ds +\\d+\\.\\ds {2}tests/${name}\\.test\\.ts`));

  const solo = `test("solo", async () => { expect(existsSync(dir + "/busy")).toBe(false); writeFileSync(dir + "/busy", ""); await Bun.sleep(150); (await import("node:fs")).unlinkSync(dir + "/busy"); });`;
  const g = fixture({ a: solo, "member-health": solo, "terminal-stream": solo });
  const serial = g.check({ IAMCEO_TEST_JOBS: "1", IAMCEO_TEST_RETRY: "0" });
  expect(serial.code, serial.output).toBe(0);
}, 90_000);

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  test(`${signal} 를 받으면 돌던 파일과 그 파일이 띄운 프로세스를 모두 멈추고 ${code} 로 끝난다`, async () => {
    const hang = (name: string) => `test("hang", async () => {
      const child = Bun.spawn(["/bin/sleep", "120"]);
      writeFileSync(dir + "/pids-${name}", process.pid + " " + child.pid);
      await Bun.sleep(100_000);
    }, 110_000);`;
    const f = fixture({ a: hang("a"), b: hang("b") });
    const child = f.start();
    for (let i = 0; i < 400 && !(f.read("pids-a") && f.read("pids-b")); i++) await Bun.sleep(50);
    const pids = [f.read("pids-a"), f.read("pids-b")].join(" ").split(" ").map(Number);
    expect(pids.length).toBe(4);
    expect(pids.every(alive)).toBe(true);
    child.kill(signal);
    expect(await child.exited).toBe(code);
    expect(await new Response(child.stderr).text()).toContain("interrupted while running: tests/a.test.ts, tests/b.test.ts");
    for (let i = 0; i < 40 && pids.some(alive); i++) await Bun.sleep(50);
    expect(pids.filter(alive)).toEqual([]);
    expect(readdirSync(f.scratch)).toEqual([]);
  }, 60_000);
}
