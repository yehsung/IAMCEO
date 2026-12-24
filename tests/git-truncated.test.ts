// 0.4.0 둘째 묶음: git 출력이 상한(4MB)에서 잘렸는지 알리는 GitResult.truncated 와, 그것을 보고 작업본을 지우지 않는 판정.
// git 은 임시 저장소에서만 진짜로 돌고 실행기는 가짜다.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Backend } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import type { Runner, RunnerMember, SendResult } from "../server/runner/types.ts";
import { Store } from "../server/store.ts";
import { spawnGit, WorktreeGit, type GitSpawn } from "../server/worktrees.ts";

const env = { PATH: "/usr/bin:/bin" };
const LIMIT = 4 * 1024 * 1024;
const zeros = (bytes: number, to = "") => spawnGit(["/bin/sh", "-c", `/usr/bin/head -c ${bytes} /dev/zero ${to}`], { timeoutMs: 10_000, env });

test("표준 출력이 상한을 넘어 뒤를 버렸을 때만 truncated 가 있다. 종료 값과 나머지 칸은 그대로다", async () => {
  const cut = await zeros(6 * 1024 * 1024);
  expect(cut).toMatchObject({ code: 0, stderr: "", timedOut: false, truncated: true });
  expect(cut.stdout.length).toBeGreaterThanOrEqual(LIMIT);
  expect(cut.stdout.length).toBeLessThan(6 * 1024 * 1024);
  // 딱 상한만큼이면 버린 것이 없다.
  for (const bytes of [1, 10, LIMIT]) expect(await zeros(bytes)).toEqual({ code: 0, stdout: "\0".repeat(bytes), stderr: "", timedOut: false });
});

test("표준 오류만 넘쳤으면 표준 출력은 온전하므로 칸이 없다. 시간이 넘으면 출력을 버리고 timedOut 만 알린다", async () => {
  const noisy = await zeros(6 * 1024 * 1024, ">&2; printf ok");
  expect(noisy.stdout).toBe("ok");
  expect("truncated" in noisy).toBe(false);
  expect(await spawnGit(["/bin/sh", "-c", "/usr/bin/head -c 6000000 /dev/zero; exec /bin/sleep 20"], { timeoutMs: 700, env })).toEqual({ code: -1, stdout: "", stderr: "", timedOut: true });
});

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
function ok(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { PATH: "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" }, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}
/** 아무 일도 하지 않는 실행기. */
const idle = (): Runner => ({
  kind: "core", interjects: false, available: async () => ({ ok: true }), start: async (m: RunnerMember) => ({ sessionId: m.sessionId ?? randomUUID(), paneId: `t-${randomUUID()}` }),
  sessionExists: () => true, applyConfig: async () => { throw new Error("쓰지 않는다"); }, send: async (): Promise<SendResult> => ({ ok: true }), isBusy: () => false,
  compact: async () => ({ ok: true, started: false }), setParallel: async () => ({ ok: true }), interrupt: async () => {}, stop: async () => {}, screen: async () => "", on: () => {}, shutdown: async () => {},
} as unknown as Runner);

test("숨긴 변경의 목록이 잘렸으면 '없음'이 아니라 '모름'이다: 팀장을 닫아도 작업본을 지우지 않고 까닭을 적는다", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-cut-home-"))), work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-cut-repo-")));
  closers.push(() => rmSync(home, { recursive: true, force: true }), () => rmSync(work, { recursive: true, force: true }));
  ok(work, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "시험"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(work, "config", key, value);
  writeFileSync(join(work, "settings.txt"), "처음 값\n");
  ok(work, "add", "-A");
  ok(work, "commit", "-q", "-m", "init");

  // 파일이 아주 많은 저장소를 흉내 낸다: 목록 앞에 다른 파일 이름을 채워, 고친 파일의 줄이 상한 뒤에 오게 한다.
  let filler = 0;
  const spawn: GitSpawn = (argv, o) => {
    const at = argv.indexOf("ls-files");
    if (at < 0 || argv[at + 1] !== "-v" || !filler) return spawnGit(argv, o);
    return spawnGit(["/bin/sh", "-c", `/usr/bin/perl -e 'print "H ", "x" x 97, "\\0" for 1..${filler}'; exec "$@"`, "sh", ...argv], o);
  };
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/bin/false" }, env);
  const config = { ...loadConfig(env), claudeHome: join(home, "claude") };
  const store = new Store(openDb(config.dbPath), new Bus());
  store.patchSettings({ backend: "core" });
  const worktreeEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", IAMCEO_WORKTREE_WRITES: "1" };
  const orch = new Orchestrator({ config, store, runners: new Map<Backend, Runner>([["core", idle()]]), timings: { tickMs: 60_000 },
    worktreeEnv, disk: () => ({ freeBytes: 200 * 1024 ** 3, totalBytes: 1000 * 1024 ** 3 }), worktreeGit: new WorktreeGit({ env: worktreeEnv, spawn }) });
  closers.push(() => orch.shutdown());
  const project = store.createProject({ name: "시험 웹", cwd: work, runnerEnabled: true });
  await orch.setWorktreeMode(project.id, { enabled: true });
  const { member } = await orch.addMember(project.id, { name: "결제 연동", handle: "pay" });
  const wt = store.getWorktreeForMember(member.id)!;
  const judge = () => orch.worktrees.withLock(project.id, 5_000, () => orch.worktrees.safeToRemove(store.getWorktree(wt.id)!));

  // 숨긴 변경이 없고 목록이 상한 안이면 전처럼 지워도 된다고 본다.
  expect(await judge()).toMatchObject({ safe: true, reasons: [] });
  filler = 1_000;
  expect(await judge()).toMatchObject({ safe: true, reasons: [] });
  ok(wt.path, "update-index", "--skip-worktree", "settings.txt");
  writeFileSync(join(wt.path, "settings.txt"), "내가 고친 값\n");
  expect(await judge()).toMatchObject({ safe: false, reasons: ["ignored"], ignored: ["settings.txt"] });
  // 6MB: 고친 파일의 줄은 잘려 나갔다.
  filler = 60_000;
  expect(await judge()).toMatchObject({ safe: false, reasons: ["unknown"] });
  await orch.closeMember(member.id);
  const end = Date.now() + 15_000;
  while (!["kept", "gone"].includes(store.getWorktree(wt.id)!.state)) { if (Date.now() > end) throw new Error("닫기 판정 시간 초과"); await Bun.sleep(10); }
  expect(store.getWorktree(wt.id)!.state).toBe("kept");
  expect(existsSync(wt.path)).toBe(true);
  expect(readFileSync(join(wt.path, "settings.txt"), "utf8")).toBe("내가 고친 값\n");
}, 60_000);
