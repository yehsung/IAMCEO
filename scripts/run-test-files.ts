/** Runs every test file in its own `bun test` process, a few at a time (scripts/check.sh server without arguments).
 *
 *   bun scripts/run-test-files.ts <files...>
 *
 * - One process per file: a leaked timer or handle in one file cannot fail another, and a failure names its file.
 * - IAMCEO_TEST_JOBS files at once (default 4). Most files wait for timers and fake runners, they do not use the CPU.
 *   The output of a file is printed in one piece when the file ends.
 * - The files in WAITING spend their time on timers and hardly use the CPU. They run beside the lanes above, in lanes of
 *   their own: IAMCEO_TEST_WAIT_JOBS (default 2, but 0 when IAMCEO_TEST_JOBS is 1: one file at a time stays one file at a
 *   time unless it is asked for). 0 puts them in the ordinary lanes.
 * - At the end the slowest files are listed with their wall time and CPU time, to see what to speed up next. A file with
 *   little CPU for its time belongs in WAITING.
 * - A failed file runs once more, alone, in a fresh process after all the others. Failing twice fails the run; passing the
 *   second time is reported as FLAKY, never hidden: its first failure is printed again at the end, so that the reason is
 *   looked at before the test is called flaky. IAMCEO_TEST_RETRY=0 turns the re-run off.
 * - The default per-test limit is IAMCEO_TEST_TIMEOUT_MS (30 s, slow CI runners); explicit per-test limits still apply.
 * - Files running at the same time must not share a home. The folders check.sh made (HOME, IAMCEO_HOME, …) are replaced by
 *   empty ones per file. TMPDIR stays: tests/preload-tmp.ts already gives every process its own folder below it, and a
 *   longer path would break the length limit of unix sockets.
 * - Ctrl-C or a termination signal stops every running file together with the processes it started.
 */
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** They measure response times under load, so nothing else may run beside them. */
const ALONE = new Set(["file-search.test.ts", "stall-fix.test.ts"]);
/** They mostly wait (measured: CPU time well below half of the wall time). Being in the wrong list costs time, never a check. */
const WAITING = new Set(["claude-background.test.ts", "member-health.test.ts", "runs-recover.test.ts", "terminal-stream.test.ts"]);
/** Set by check.sh to <check root>/<name>. Every file gets its own. */
const OWN_FOLDERS = ["HOME", "IAMCEO_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "IAMCEO_GEMINI_HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME"];

const files = process.argv.slice(2);
if (!files.length) { console.error("Usage: bun scripts/run-test-files.ts <test files...>"); process.exit(2); }
const jobs = Math.max(1, Math.floor(Number(process.env.IAMCEO_TEST_JOBS ?? 4)) || 4);
const waitJobs = Math.max(0, Math.floor(Number(process.env.IAMCEO_TEST_WAIT_JOBS || (jobs > 1 ? 2 : 0))) || 0);
const limit = process.env.IAMCEO_TEST_TIMEOUT_MS || "30000";
const checkRoot = process.env.IAMCEO_CHECK_ROOT;
const work = checkRoot ?? mkdtempSync(join(tmpdir(), "iamceo-files."));
const running = new Map<Bun.Subprocess, string>();
const spent: { file: string; wall: number; cpu: number }[] = [];
const firstFailure = new Map<string, string>();
let runs = 0, stopping = false;

/** Synchronous, so that nothing is lost when this process exits right after. */
function say(text: string | Buffer): void {
  const bytes = typeof text === "string" ? Buffer.from(text) : text;
  for (let at = 0; at < bytes.length;) {
    try { at += writeSync(1, bytes, at, bytes.length - at); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") return; // the reader is gone
      Bun.sleepSync(5);
    }
  }
}
function report(line: string): void {
  say(`${line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`); } catch { /* the summary is optional */ }
}

/** What bun printed for the first failed test: everything after the test before it, up to its "(fail)" line. Without one (a crash), the last lines. */
function failureOf(output: string): string {
  const lines = output.trimEnd().split("\n"), at = lines.findIndex(line => line.startsWith("(fail)"));
  const from = at < 0 ? 0 : lines.slice(0, at).findLastIndex(line => line.startsWith("(pass)") || line.startsWith("(skip)")) + 1;
  return lines.slice(from, at < 0 ? undefined : at + 1).slice(-40).join("\n");
}

/** Runs one file and prints its output in one piece. true = passed. */
async function runFile(file: string): Promise<boolean> {
  const own = join(work, `p${++runs}`), log = join(own, "output.log");
  mkdirSync(own, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.IAMCEO_CHECK_ROOT;
  for (const key of OWN_FOLDERS) {
    const value = env[key];
    if (!checkRoot || !value || value !== join(checkRoot, basename(value))) continue;
    env[key] = join(own, basename(value));
    mkdirSync(env[key]!, { recursive: true });
  }
  // One file for both streams keeps their order, and a process left behind by a test cannot hold it open.
  const out = openSync(log, "w");
  let passed = false;
  const began = performance.now();
  try {
    // Its own process group, so that stopping a file also stops what the file started.
    const child = Bun.spawn(["bun", "test", `--timeout=${limit}`, file.startsWith("/") ? file : `./${file.replace(/^\.\//, "")}`],
      { env, stdin: "ignore", stdout: out, stderr: out, detached: true });
    running.set(child, file);
    passed = await child.exited === 0;
    running.delete(child);
    // Includes the processes the file started and waited for.
    spent.push({ file, wall: (performance.now() - began) / 1000, cpu: Number(child.resourceUsage()?.cpuTime.total ?? 0) / 1e6 });
  } catch (error) { console.error(`${file}: ${(error as Error).message}`); }
  closeSync(out);
  if (!stopping) {
    const output = readFileSync(log);
    say(output);
    if (!passed) say(`== failed: ${file}\n`);
    if (!passed && !firstFailure.has(file)) firstFailure.set(file, failureOf(output.toString()));
  }
  if (!checkRoot) rmSync(own, { recursive: true, force: true });
  return passed;
}

function signalAll(signal: NodeJS.Signals): void {
  for (const child of running.keys()) try { process.kill(-child.pid, signal); } catch { /* already gone */ }
}
async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (running.size) console.error(`\ninterrupted while running: ${[...running.values()].join(", ")}`);
  signalAll("SIGTERM");
  for (let i = 0; i < 20 && running.size; i++) await Bun.sleep(100);
  signalAll("SIGKILL");
  if (!checkRoot) rmSync(work, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGINT", () => void stop(130));
process.on("SIGTERM", () => void stop(143));
process.on("SIGHUP", () => void stop(129));

const failed = new Set<string>();
async function drain(queue: string[], lanes: number): Promise<void> {
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => {
    for (let file = queue.shift(); file !== undefined && !stopping; file = queue.shift()) if (!await runFile(file)) failed.add(file);
  }));
}
const waiting = waitJobs ? files.filter(file => WAITING.has(basename(file))) : [];
await Promise.all([drain(files.filter(file => !ALONE.has(basename(file)) && !waiting.includes(file)), jobs), drain(waiting, waitJobs)]);
await drain(files.filter(file => ALONE.has(basename(file))), 1);

const flaky: string[] = [], broken: string[] = [];
for (const file of files.filter(item => failed.has(item))) {
  if (stopping) break;
  if (process.env.IAMCEO_TEST_RETRY === "0") { broken.push(file); continue; }
  say(`\n== re-run in a fresh process: ${file}\n`);
  (await runFile(file) ? flaky : broken).push(file);
}
// A stop is under way: it ends this process with the signal's exit code.
if (stopping) await new Promise(() => {});
if (!checkRoot) rmSync(work, { recursive: true, force: true });
for (const file of flaky) say(`\n== first failure of ${file} (it passed on re-run)\n${firstFailure.get(file)}\n\n`);
say(`\nslowest files (wall, CPU):\n${spent.sort((a, b) => b.wall - a.wall).slice(0, 15).map(item => `${item.wall.toFixed(1).padStart(7)}s ${item.cpu.toFixed(1).padStart(7)}s  ${item.file}\n`).join("")}\n`);
report(`server tests: ${files.length} files, ${broken.length} failed, ${flaky.length} flaky`);
for (const file of flaky) report(`FLAKY: ${file} (failed once, passed on re-run)`);
for (const file of broken) report(`FAILED: ${file}`);
process.exit(broken.length ? 1 : 0);
