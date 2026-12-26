/**
 * 12-21 사고: 시험 파일을 `bun test <파일>` 로 바로 돌리면 시험이 만든 임시 폴더(iamceo-sec2·iamceo-core 등 mkdtempSync(tmpdir()))가 지워지지 않고
 * 이 Mac 의 임시 폴더에 쌓였다(하루 2만 5천 개, 약 28GB → 같은 Mac 의 다른 프로젝트 빌드가 멈춤). scripts/check.sh 는 TMPDIR 을 제 폴더로 돌리고
 * 끝에 지우지만, 바로 돌린 시험에는 그 울타리가 없었다.
 *
 * bunfig.toml 의 [test] preload 로 모든 `bun test` 가 먼저 이 파일을 읽는다:
 * - 이 실행만의 임시 뿌리(<TMPDIR>/iamceo-t.XXXXXX)를 만들고 process.env.TMPDIR 을 그리로 돌린다. os.tmpdir() 는 부를 때마다 TMPDIR 을 읽으므로
 *   시험이 만드는 폴더와 시험이 띄운 자식 프로세스의 임시 파일이 모두 그 아래에 생긴다(뿌리 경로는 check.sh 의 것보다 짧다: 소켓 경로 길이 한도).
 * - 모든 시험 파일이 끝나면(preload 의 afterAll 은 실행 전체에 한 번 돈다. bun test 는 process 'exit' 사건을 보내지 않는다) 뿌리를 통째로 지운다. 시험이 일부러 만든 읽기 전용 폴더도 풀어서 지운다(check.sh cleanup 과 같은 방식).
 * - 강제로 끊긴 실행(kill -9 등)이 남긴 뿌리는 다음 실행이 지운다: 뿌리의 owner 파일에 적힌 pid 가 더는 없고 10분 넘게 지난 것만.
 * 시험 안에서 '/private/tmp/iamceo-…' 를 글자로 적은 시험(소켓 경로 길이나 홈 밖 자리가 필요한 것)은 이 울타리 밖이다. 스스로 지우는 것도 있고 남기는 것도
 * 있어(12-23 측정: 이틀 705개 1.95GB), 세 시간 넘게 그대로인 것을 다음 실행이 지운다. 아래 FIXED_PREFIXES 에 적힌 이름과 mkdtemp 의 여섯 글자가 맞고
 * 이 사용자의 것인 폴더만이다. 새 시험이 고정 경로를 쓰면 tests/preload-tmp.test.ts 가 이 목록에 적게 한다.
 */
import { afterAll } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const OWNER = "owner";
const STALE_MS = 10 * 60_000;
const FIXED_ROOT = "/private/tmp";
export const FIXED_STALE_MS = 3 * 60 * 60_000;
/** 시험이 /private/tmp 에 글자로 적어 만드는 폴더의 이름(뒤에 `-` 와 mkdtemp 의 여섯 글자가 붙는다). */
export const FIXED_PREFIXES: readonly string[] = [
  "archive-read", "changing", "clone-security", "copy", "ct", "delete-export", "delivery-http", "fake-github", "fakehome", "fifo", "file-search", "folders",
  "forked-git", "log", "no-gh", "only-git", "operations-http", "ops", "projection", "realtime", "release-test", "roots", "rs", "search-failure", "search-migration",
  "search-mixed", "search-startup", "stab-http", "stab-service", "terminal-test", "w11-window",
].map(name => `iamceo-${name}`);

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** 읽기 전용 폴더가 있어도 지운다. 실패해도 시험 결과를 바꾸지 않는다. */
export function removeTree(root: string): void {
  try { rmSync(root, { recursive: true, force: true }); return; } catch { /* 아래에서 풀고 다시 */ }
  const unlock = (path: string) => {
    let stat;
    try { stat = lstatSync(path); } catch { return; }
    if (!stat.isDirectory()) return;
    try { chmodSync(path, 0o700); } catch { /* 남의 것이면 그대로 */ }
    let names: string[] = [];
    try { names = readdirSync(path); } catch { return; }
    for (const name of names) unlock(join(path, name));
  };
  unlock(root);
  try { rmSync(root, { recursive: true, force: true }); } catch (error) { console.warn(`[preload-tmp] 임시 뿌리를 지우지 못했습니다: ${root} (${(error as Error).message})`); }
}

/** 끊긴 실행이 남긴 뿌리(주인 pid 가 없고 10분 넘게 지난 것)를 지운다. */
export function sweepStaleRoots(base: string, now = Date.now()): string[] {
  const removed: string[] = [];
  let names: string[] = [];
  try { names = readdirSync(base); } catch { return removed; }
  for (const name of names) {
    if (!/^iamceo-t\.[A-Za-z0-9]{6}$/.test(name)) continue;
    const root = join(base, name);
    try {
      const stat = statSync(root);
      if (!stat.isDirectory() || now - stat.mtimeMs < STALE_MS) continue;
      const pid = Number(readFileSync(join(root, OWNER), "utf8").trim());
      if (alive(pid)) continue;
    } catch { continue; }
    removeTree(root);
    removed.push(root);
  }
  return removed;
}

/** 고정 경로로 만든 시험 폴더 가운데 세 시간 넘게 그대로인 것을 지운다. 링크·파일·남의 것·목록에 없는 이름은 두고 간다. */
export function sweepFixedRoots(base = FIXED_ROOT, now = Date.now()): string[] {
  const removed: string[] = [], own = process.getuid?.();
  let names: string[] = [];
  try { names = readdirSync(base); } catch { return removed; }
  for (const name of names) {
    if (!/-[A-Za-z0-9]{6}$/.test(name) || !FIXED_PREFIXES.includes(name.slice(0, -7))) continue;
    const root = join(base, name);
    try {
      const stat = lstatSync(root);
      if (!stat.isDirectory() || stat.uid !== own || now - Math.max(stat.mtimeMs, stat.ctimeMs) < FIXED_STALE_MS) continue;
    } catch { continue; }
    removeTree(root);
    removed.push(root);
  }
  return removed;
}

if (!process.env.IAMCEO_TEST_TMP_ROOT) {
  const base = resolve(tmpdir());
  sweepStaleRoots(base);
  sweepFixedRoots();
  const root = mkdtempSync(join(base, "iamceo-t."));
  writeFileSync(join(root, OWNER), `${process.pid}\n`);
  process.env.TMPDIR = root;
  process.env.IAMCEO_TEST_TMP_ROOT = root;
  const clean = () => { if (existsSync(root) && resolve(dirname(root)) === base) removeTree(root); };
  afterAll(clean);
  process.on("exit", clean);
}
