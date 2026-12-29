// 0.4.0 둘째 묶음(기능 없이 정리만): GitHub 가져오기가 gh·git 을 어떻게 띄우고 끝을 어떻게 읽는지 붙잡아 둔다.
//
// server/github.ts 안에 있던 실행 부분을 server/gh-run.ts 로 옮기기 전 코드(b215ba4)에서 먼저 통과시켰다. 겉(GitHub 클래스)으로만 부르므로 옮긴 뒤에도 그대로 돈다.
// 보는 것: 인자, 작업 폴더, 표준 입출력, 프로세스 묶음, 환경, 시간 상한, 지켜보는 간격, 출력 상한(2,000,000바이트), 종료 값, 실행 파일을 찾는 차례.
// 가짜 gh·git 만 쓴다. 진짜 gh 와 네트워크는 쓰지 않는다.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Folders } from "../server/folders.ts";
import { runGh } from "../server/gh-run.ts";
import { GitHub, githubEnvironment } from "../server/github.ts";

setDefaultTimeout(30_000);
const undo: (() => void)[] = [];
afterEach(() => { for (const step of undo.splice(0).reverse()) step(); });
const freeBytes = async () => 20 * 1024 ** 3;

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-ghrun-")));
  const home = join(root, "home"), state = join(root, "state"), bin = join(root, "bin");
  for (const path of [home, state, bin]) mkdirSync(path);
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const tool = (name: string, script: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, name), 0o755); };
  const env: NodeJS.ProcessEnv = { PATH: bin, IAMCEO_TEST: "1", IAMCEO_HOME: state, HOME: home, GH_TOKEN: "fake-auth", GH_HOST: "evil.example", GH_REPO: "evil/repo", GIT_TRACE: "evil", GCM_TRACE: "evil", SSH_ASKPASS: "evil", BROWSER: "evil", KEEP: "그대로" };
  return { root, home, state, bin, tool, env, folders: new Folders(home) };
}

/** 띄운 명령과 건 시간을 적는다(띄우는 일 자체는 그대로 한다). */
function watch() {
  const spawned: { args: string[]; options: Record<string, unknown> }[] = [], timeouts: number[] = [], intervals: number[] = [];
  const spawn = Bun.spawn.bind(Bun) as (args: string[], options: Record<string, unknown>) => unknown;
  const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((args: string[], options: Record<string, unknown>) => {
    spawned.push({ args, options });
    const from = timeouts.length;
    const child = spawn(args, options);
    timeouts.length = from; // 띄우는 동안 Bun 이 스스로 건 것은 세지 않는다.
    return child;
  }) as unknown as typeof Bun.spawn);
  const setTimer = globalThis.setTimeout, setEvery = globalThis.setInterval;
  const timerSpy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number, ...rest: unknown[]) => { timeouts.push(ms); return setTimer(fn, ms, ...rest); }) as unknown as typeof setTimeout);
  const everySpy = spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number, ...rest: unknown[]) => { intervals.push(ms); return setEvery(fn, ms, ...rest); }) as unknown as typeof setInterval);
  undo.push(() => { spawnSpy.mockRestore(); timerSpy.mockRestore(); everySpy.mockRestore(); });
  return { spawned, timeouts, intervals };
}
async function finish(service: GitHub, id: string) {
  const end = performance.now() + 15_000;
  while (performance.now() < end) { const job = service.job(id); if (job.status !== "running") return job; await Bun.sleep(5); }
  throw new Error("가져오기가 끝나지 않았다");
}
const LIST = '[{"nameWithOwner":"o/r","description":null,"visibility":"PUBLIC","updatedAt":"2026-01-01","url":"https://github.com/o/r"}]';
const cleanEnv = (env: NodeJS.ProcessEnv) => ({ PATH: env.PATH, IAMCEO_TEST: "1", IAMCEO_HOME: env.IAMCEO_HOME, HOME: env.HOME, GH_TOKEN: "fake-auth", KEEP: "그대로", GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" });

test("목록: 로그인 확인은 출력을 버리고 목록만 읽는다. 둘 다 15초, 작업 폴더 없음, 새 프로세스 묶음, 깨끗한 환경", async () => {
  const f = fixture();
  f.tool("gh", `[ "$1" = auth ] && exit 0\nprintf '%s' '${LIST}'`);
  const seen = watch();
  const listing = await new GitHub(f.folders, f.env).repos();
  expect(listing).toEqual({ available: true, repos: JSON.parse(LIST) });
  const common = { env: cleanEnv(f.env), cwd: undefined, stdin: "ignore", stderr: "ignore", detached: true };
  expect(seen.spawned).toEqual([
    { args: [join(f.bin, "gh"), "auth", "status"], options: { ...common, stdout: "ignore" } },
    { args: [join(f.bin, "gh"), "repo", "list", "--limit", "100", "--json", "nameWithOwner,description,visibility,updatedAt,url"], options: { ...common, stdout: "pipe" } },
  ]);
  expect(seen.timeouts).toEqual([15_000, 15_000]);
  expect(seen.intervals).toEqual([]);
  expect(githubEnvironment(f.env)).toEqual(cleanEnv(f.env));
});

test("목록의 끝: 로그인 안 됨·목록 실패·글이 깨짐·신호로 죽음·출력이 2,000,000바이트를 넘음은 고정 글, 딱 맞으면 읽는다", async () => {
  const failed = { available: false, problem: "failed", reason: "저장소 목록을 불러올 수 없습니다", repos: [] };
  const big = (bytes: number) => `[ "$1" = auth ] && exit 0\nprintf '%s' '${LIST}'\n/usr/bin/head -c ${bytes - LIST.length} /dev/zero | /usr/bin/tr '\\0' ' '`;
  const cases: [string, unknown][] = [
    ["exit 1", { available: false, problem: "signed_out", reason: "GitHub CLI(gh)로 로그인해 주세요", repos: [] }],
    [`[ "$1" = auth ] && exit 0\nprintf '%s' '${LIST}'\nexit 3`, failed],
    ['[ "$1" = auth ] && exit 0\nprintf "{broken"', failed],
    ['[ "$1" = auth ] && exit 0\nprintf "{}"', failed],
    [`[ "$1" = auth ] && exit 0\nprintf '%s' '${LIST}'\nkill -9 $$`, failed],
    [big(2_000_000), { available: true, repos: JSON.parse(LIST) }],
    [big(2_000_001), failed],
    // 상한을 넘기면 끝나기를 기다리지 않고 묶음째 끝낸다.
    [`${big(2_100_000)}\n/bin/sleep 20`, failed],
  ];
  for (const [script, expected] of cases) {
    const f = fixture();
    f.tool("gh", script);
    const started = performance.now();
    expect(await new GitHub(f.folders, f.env).repos()).toEqual(expected as never);
    expect(performance.now() - started).toBeLessThan(10_000);
  }
});

test("실행 파일 찾기: 넘겨받은 PATH 다음에 Homebrew 의 gh·/usr/bin/git 을 본다. 시험에서는 PATH 만 본다", async () => {
  const f = fixture();
  const asked: unknown[] = [];
  const spy = spyOn(Bun, "which").mockImplementation(((name: string, options?: unknown) => { asked.push(options === undefined ? [name] : [name, options]); return null; }) as typeof Bun.which);
  undo.push(() => spy.mockRestore());
  const missing = { available: false, problem: "not_installed" as const, reason: "GitHub CLI(gh)가 설치되지 않았습니다", repos: [] };
  expect(await new GitHub(f.folders, f.env).repos()).toEqual(missing);
  expect(asked.splice(0)).toEqual([["gh", { PATH: f.bin }]]);
  const { IAMCEO_TEST: _test, PATH: _path, ...real } = f.env;
  expect(await new GitHub(f.folders, real).repos()).toEqual(missing);
  expect(asked.splice(0)).toEqual([["gh", { PATH: "" }], ["/opt/homebrew/bin/gh"]]);
  await expect(new GitHub(f.folders, real).clone({ repo: "o/r", parent: f.home })).rejects.toMatchObject({ status: 503, code: "github_cli_missing" });
  expect(asked).toEqual([["gh", { PATH: "" }], ["/opt/homebrew/bin/gh"], ["git", { PATH: "" }], ["/usr/bin/git"]]);
});

test("가져오기: 준비 폴더에서 10분 상한과 2초 간격으로 돌고, 남은 보호 설정은 git 으로 15초 상한에 지운다", async () => {
  const f = fixture();
  f.tool("gh", `/bin/mkdir .git\nprintf '[core]\\n\\thooksPath = /dev/null\\n' > .git/config`);
  f.tool("git", `printf '' > .git/config`);
  const seen = watch();
  const service = new GitHub(f.folders, f.env, undefined, { freeBytes });
  const { jobId } = await service.clone({ repo: "owner/name", parent: f.home });
  expect(await finish(service, jobId)).toEqual({ status: "done", path: join(f.home, "name") });
  const stage = join(f.state, "clone-staging", jobId);
  const options = { env: cleanEnv(f.env), cwd: stage, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true };
  expect(seen.spawned).toEqual([
    { args: [join(f.bin, "gh"), "repo", "clone", "owner/name", ".", "--", "-c", "protocol.file.allow=never", "-c", "core.hooksPath=/dev/null"], options },
    { args: [join(f.bin, "git"), ...seen.spawned[1]!.args.slice(1)], options },
  ]);
  expect(seen.spawned[1]!.args).toContain(join(stage, ".git", "config"));
  expect(seen.timeouts.filter(ms => ms >= 1000 && ms < 3_000_000)).toEqual([600_000, 15_000]);
  expect(seen.intervals).toEqual([2000, 2000]);
});

test("가져오기의 끝: 도중에 준비 폴더가 바뀌면 묶음째 끝내며, 0이 아닌 종료 값은 고정 글이다", async () => {
  const FIXED = "저장소를 가져오지 못했습니다. 주소와 GitHub 접근 권한을 확인하세요";
  const run = async (script: string, options: { sizeBytes?: (path: string) => Promise<number> } = {}) => {
    const f = fixture();
    f.tool("git", script);
    const service = new GitHub(f.folders, f.env, 10_000, { freeBytes, monitorMs: 5, ...options });
    const started = performance.now();
    const { jobId } = await service.clone({ repo: "o/r", parent: f.home });
    const job = await finish(service, jobId);
    return { job, ms: performance.now() - started, home: readdirSync(f.home), staging: readdirSync(join(f.state, "clone-staging")) };
  };
  expect(await run("exit 1")).toMatchObject({ job: { status: "failed", error: FIXED }, home: [], staging: [] });
  // 권한을 열면 '우리 폴더가 아님'으로 보고 멈춘다(지우지도 않는다).
  const opened = await run("/bin/chmod 755 .\n/bin/sleep 20");
  expect(opened.job).toEqual({ status: "failed", error: FIXED });
  expect(opened.ms).toBeLessThan(9_000);
  expect(opened.staging.length).toBe(1);
  // 크기 재기가 실패해도 같은 고정 글이다. 넘으면 까닭을 적는다.
  expect((await run("/bin/sleep 20", { sizeBytes: async () => { throw new Error("비밀 경로"); } })).job).toEqual({ status: "failed", error: FIXED });
  expect((await run("/bin/sleep 20", { sizeBytes: async () => 3 * 1024 ** 3 })).job).toEqual({ status: "failed", error: "저장소가 너무 큽니다(2GB 초과)" });
  // 끝난 뒤에도 한 번 더 잰다.
  let measured = 0;
  expect((await run("exit 0", { sizeBytes: async () => { measured++; return 1; } })).job.status).toBe("done");
  expect(measured).toBeGreaterThan(0);
});

test("runGh: 띄우기 직전 확인이 던지면 띄우지 않는다. 시간이 넘으면 묶음째 끝내고 던진다", async () => {
  const f = fixture();
  f.tool("gh", "/bin/sleep 20");
  const seen = watch(), args = [join(f.bin, "gh")];
  await expect(runGh(args, { env: f.env, timeoutMs: 5_000, guard: { before: async () => { throw new Error("바뀜"); }, check: async () => {}, everyMs: 1_000 } })).rejects.toThrow("바뀜");
  expect(seen.spawned).toEqual([]);
  const started = performance.now();
  await expect(runGh(args, { env: f.env, timeoutMs: 100, outputLimit: 10 })).rejects.toThrow("command failed");
  expect(performance.now() - started).toBeLessThan(5_000);
});
