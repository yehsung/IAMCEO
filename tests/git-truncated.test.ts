// 0.4.0 둘째 묶음: git 출력이 상한(4MB)에서 잘렸는지 알리는 GitResult.truncated, 목록에서 볼 줄만 골라 읽는 keep, 둘을 쓰는 작업본 지우기 판정.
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

test("keep 은 NUL 로 끝나는 기록 가운데 고른 것만 남긴다: 상한 뒤에 있어도, 읽는 토막의 경계에서 글자가 갈려도 온전하고 잘린 것으로 치지 않는다", async () => {
  // 보통 기록 6MB 의 앞·가운데·뒤에 고를 기록(한글 이름)을 둔다. 가운데 것은 수가 많아 읽는 토막의 경계에 걸린다.
  const script = `my $h = "H " . "x" x 97 . "\\0"; print "S 처음\\0", $h x 30000; print "S 가운데 $_\\0H y\\0" for 1..20000; print $h x 30000, "h 끝\\n줄\\0"; print STDERR "S 오류\\0"`;
  const argv = ["/usr/bin/perl", "-e", script];
  const picked = await spawnGit(argv, { timeoutMs: 20_000, env, keep: record => /^[Sa-z] /.test(record) });
  expect("truncated" in picked).toBe(false);
  expect(picked).toMatchObject({ code: 0, stderr: "S 오류\0", timedOut: false });
  expect(picked.stdout.split("\0")).toEqual(["S 처음", ...Array.from({ length: 20_000 }, (_, i) => `S 가운데 ${i + 1}`), "h 끝\n줄", ""]);
  // 고른 것이 없으면 빈 글이다. 고른 것만으로 상한을 넘으면 그때는 잘렸다고 알린다.
  expect(await spawnGit(argv, { timeoutMs: 20_000, env, keep: () => false })).toEqual({ code: 0, stdout: "", stderr: "S 오류\0", timedOut: false });
  expect((await spawnGit(argv, { timeoutMs: 20_000, env, keep: record => record.startsWith("H ") })).truncated).toBe(true);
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

test("추적 파일이 아주 많아 목록이 상한을 넘어도: 숨긴 변경이 있으면 팀장을 닫을 때 작업본을 남기고, 없으면 전처럼 치운다", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-cut-home-"))), work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-cut-repo-")));
  closers.push(() => rmSync(home, { recursive: true, force: true }), () => rmSync(work, { recursive: true, force: true }));
  ok(work, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "시험"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]] as const) ok(work, "config", key, value);
  writeFileSync(join(work, "settings.txt"), "처음 값\n");
  ok(work, "add", "-A");
  ok(work, "commit", "-q", "-m", "init");

  // 파일이 아주 많은 저장소를 흉내 낸다: 목록 앞에 다른 파일 이름을 채워, 고친 파일의 줄이 상한 뒤에 오게 한다.
  let filler = 0;
  /** 목록에 채울 줄: 보통 파일(H), 또는 숨긴 표시가 있는 파일(S). */
  let fill = "H " + "x".repeat(97);
  const spawn: GitSpawn = (argv, o) => {
    const at = argv.indexOf("ls-files");
    if (at < 0 || argv[at + 1] !== "-v" || !filler) return spawnGit(argv, o);
    return spawnGit(["/bin/sh", "-c", `/usr/bin/perl -e 'print "${fill}\\0" for 1..${filler}'; exec "$@"`, "sh", ...argv], o);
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
  // 6MB: 고친 파일의 줄은 상한 뒤에 있다. 그래도 찾는다.
  filler = 60_000;
  expect(await judge()).toMatchObject({ safe: false, reasons: ["ignored"], ignored: ["settings.txt"] });
  // 폴더에 없는 숨긴 파일(sparse checkout)은 아무리 많아도 잃을 것이 없다.
  fill = "S " + "x".repeat(97);
  expect(await judge()).toMatchObject({ safe: false, reasons: ["ignored"], ignored: ["settings.txt"] });
  // 폴더에 있는 숨긴 파일만으로 상한을 넘으면 뒤쪽을 보지 못했으므로 '모름'이다(실제로 있을 만한 일은 아니다).
  fill = `S ${"./".repeat(50)}settings.txt`;
  expect(await judge()).toMatchObject({ safe: false, reasons: ["unknown"] });
  fill = "H " + "x".repeat(97);

  const closed = async (memberId: string, id: string) => {
    await orch.closeMember(memberId);
    const end = Date.now() + 15_000;
    while (!["kept", "gone"].includes(store.getWorktree(id)!.state)) { if (Date.now() > end) throw new Error("닫기 판정 시간 초과"); await Bun.sleep(10); }
    return store.getWorktree(id)!.state;
  };
  expect(await closed(member.id, wt.id)).toBe("kept");
  expect(readFileSync(join(wt.path, "settings.txt"), "utf8")).toBe("내가 고친 값\n");
  // 숨긴 변경이 없는 팀장은 같은 저장소에서도 전처럼 치운다.
  const { member: clean } = await orch.addMember(project.id, { name: "가입 화면", handle: "join" });
  const cleanWt = store.getWorktreeForMember(clean.id)!;
  expect(await closed(clean.id, cleanWt.id)).toBe("gone");
  expect(existsSync(cleanWt.path)).toBe(false);
}, 60_000);
