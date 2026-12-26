// S3(0.4.0): Claude Code 의 PreToolUse 훅(Bash). 무거운 빌드면 서버의 줄(build-lane.ts)에서 차례를 기다린 뒤 돌게 한다.
//
// 지키는 것
// - 어떤 경우에도 0 으로 끝난다. 서버가 없거나(30초 다시 해 본다) 모르는 답이면 아무것도 쓰지 않는다: 명령은 그대로 바로 돈다.
// - updatedInput 은 입력 전체를 갈아 끼운다(문서). 받은 칸을 모두 복사하고 command 만 바꾼다. permissionDecision 은 거절할 때만 준다:
//   allow 를 함께 주면 다른 훅의 판단을 건너뛰게 된다. 작업본 막기 훅(git-guard.ts)이 거절하면 그 거절이 이긴다.
// - 거절은 종료 코드 2 가 아니라 JSON 으로 한다(2 는 훅 명령 줄이 까닭에 붙는다).
// - 무거운 일이 없는 사람에게는 비용이 거의 없어야 한다: 빌드나 스크립트를 부를 글자가 없는 명령은 셸의 case 에서 끝나고 bun 을 띄우지 않는다(MAYBE_SHELL).
//   짧은 시험(MID)은 혼자 돌아야 하는 일이 있다는 표시 파일이 있을 때만 서버에 묻는다.
// - 팀장 열쇠는 명령줄에 싣지 않고, 127.0.0.1 로 가는 요청은 프록시를 거치지 않는다(permission-hook.ts 와 같다).
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ALONE_FLAG } from "../lane-rules.ts";
import { bunScriptCommand, shellQuote as quote } from "./bun-script.ts";

export const BUILD_HOOK_MARKER = "iamceo-build-hook";
/** CLI 가 이 훅을 기다리는 최대 시간(초). 서버의 기다림 상한(BUILD_LIMITS.waitMs, 20분)보다 넉넉히 길다. */
export const BUILD_HOOK_TIMEOUT_S = 1_500;
/** 스크립트 스스로의 상한. 훅 제한 시간에 걸리기 전에 끝낸다. */
export const BUILD_HOOK_TOTAL_MS = 1_440_000;
/** 서버의 답을 받지 못하면 이만큼 다시 해 보고 그냥 시작한다. */
export const BUILD_HOOK_LOST_MS = 30_000;
/** 서버가 한 번에 붙잡는 시간(BUILD_LIMITS.pollMs)보다 길어야 한다. */
const ANSWER_MS = 65_000;

/**
 * 서버에서 차례를 받는다. 이 훅과 Gemini 의 도구 훅(gemini-tool-hook.ts)이 함께 쓴다. 빌드가 아니거나 서버가 없으면 null.
 * 짧은 거름: 빌드나 스크립트를 부를 만한 글이 없으면 서버에 묻지 않는다.
 */
export const BUILD_SLOT_SOURCE = String.raw`
const MAYBE_BUILD = /swift|xcodebuild|gradle|bundletool|simctl|cargo|flutter|\.(?:sh|bash|zsh|command)\b|(?:^|[^\w.-])(?:sh|bash|zsh|dash|ksh|source|eval)(?=\s)|(?:^|[\s;&|("'=])(?:\.{1,2}|~|\$\{?\w+\}?"?)?\/[\w.-]|(?:^|[;&|\n])\s*\.\s/;
const MAYBE_MID = /\b(?:tsc|vitest|jest|pytest)\b|\bbun\s+test\b/;
const flagged = (path) => { try { readFileSync(path); return true; } catch { return false; } };
async function buildSlot(configPath, body) {
  if (typeof body.command !== 'string' || !MAYBE_BUILD.test(body.command) && !(MAYBE_MID.test(body.command) && flagged(BUILD_ALONE_FLAG))) return null;
  // 이 Mac 의 서버로 가는 요청은 프록시를 거치지 않는다(팀장 열쇠가 밖으로 나가지 않게).
  for (const key of ['NO_PROXY', 'no_proxy']) process.env[key] = [process.env[key], '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
  const env = JSON.parse(readFileSync(configPath, 'utf8'))?.mcpServers?.iamceo?.env ?? {};
  const base = typeof env.IAMCEO_URL === 'string' ? env.IAMCEO_URL.replace(/\/+$/, '') : '';
  const token = env.IAMCEO_TOKEN;
  if (!/^https?:\/\/[^\s]+$/.test(base) || typeof token !== 'string' || !token) return null;
  const began = Date.now();
  let lost = 0, ticket = null;
  while (Date.now() - began < BUILD_TOTAL_MS) {
    let answer = null;
    try {
      const response = await fetch(base + (ticket ? '/agent/build-slot/wait' : '/agent/build-slot'), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(ticket ? { ticket } : body),
        signal: AbortSignal.timeout(BUILD_ANSWER_MS),
      });
      if (response.ok) answer = await response.json();
      // 서버가 다시 떠서 표를 모른다. 처음부터 다시 선다.
      else if (response.status === 404 && ticket) { ticket = null; continue; }
      else if (response.status < 500) return null;
    } catch (error) { if (error && error.name === 'TimeoutError') return null; }
    if (answer && typeof answer === 'object') {
      lost = 0;
      if (answer.state === 'granted' && typeof answer.prefix === 'string') return answer;
      if (answer.state === 'deny' && typeof answer.reason === 'string') return answer;
      if (answer.state !== 'queued' || typeof answer.ticket !== 'string') return null;
      ticket = answer.ticket;
      continue;
    }
    lost ||= Date.now();
    if (Date.now() - lost >= BUILD_LOST_MS) return null;
    await new Promise((done) => setTimeout(done, 1000));
  }
  return null;
}
`;
export function buildSlotLimits(runDir: string, options: BuildHookOptions = {}): string {
  const total = options.totalMs ?? BUILD_HOOK_TOTAL_MS, lost = options.lostMs ?? BUILD_HOOK_LOST_MS;
  if (![total, lost].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("Invalid build hook limits");
  return `const BUILD_TOTAL_MS = ${total};\nconst BUILD_LOST_MS = ${lost};\nconst BUILD_ANSWER_MS = ${ANSWER_MS};\nconst BUILD_ALONE_FLAG = ${JSON.stringify(join(runDir, "build", ALONE_FLAG))};\n`;
}

const SCRIPT = String.raw`
let finished = false;
const finish = (out) => {
  if (finished) return;
  finished = true;
  try { if (out) writeSync(1, out); } catch {}
  try { process.exit(0); } catch {}
};
process.on('uncaughtException', () => finish());
process.on('unhandledRejection', () => finish());
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGPIPE']) { try { process.on(signal, () => finish()); } catch {} }
const safety = setTimeout(() => finish(), BUILD_TOTAL_MS + 5000);
try {
  const configPath = process.argv[2];
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT) finish();
    chunks.push(Buffer.from(chunk));
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const args = input && input.hook_event_name === 'PreToolUse' && input.tool_name === 'Bash' ? input.tool_input : null;
  if (args && typeof args === 'object' && typeof args.command === 'string' && typeof input.cwd === 'string') {
    const slot = await buildSlot(configPath, { command: args.command, cwd: input.cwd, toolUseId: String(input.tool_use_id || crypto.randomUUID()).slice(0, 128), background: args.run_in_background === true, ...(input.agent_id ? { subagent: true } : {}) });
    if (slot && slot.state === 'granted') finish(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...args, command: slot.prefix + args.command } } }));
    else if (slot) finish(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: slot.reason.slice(0, 2000) } }));
  }
} catch {}
clearTimeout(safety);
finish();
`;

/**
 * 셸 거름: 훅의 입력(JSON 한 줄)에서 tool_input 뒤에 이 가운데 하나가 있을 때만 bun 을 띄운다. MAYBE_BUILD 보다 좁다: 명령 자리에 오지 않은 절대 경로
 * (cd /a/b && git status, cat /x)는 스크립트가 아니므로 거른다. 변수나 감싸는 명령이 있으면 모르는 것이라 bun 이 본다.
 */
const HEAVY_WORDS = ["swift", "xcodebuild", "gradle", "bundletool", "simctl", "cargo", "flutter", ".sh", ".command", "bash", "zsh", "dash ", "ksh ", "source ", "eval ", "$", "`",
  "nohup ", "env ", "nice ", "exec ", "caffeinate ", "sudo ", "timeout ", "time ", "arch ", "taskpolicy ", "stdbuf ", "xcrun ", "noglob ", "builtin ", " ./", " ../", " ~/", "  /", "\\t/"];
/** 명령이 시작하는 자리. JSON 안이라 줄바꿈은 \n, 따옴표는 \" 두 글자다. */
const COMMAND_AT = ['"command":"', "&", "& ", ";", "; ", "|", "| ", "\\n", "\\n ", "(", "( ", "{ ", "! ", "then ", "do ", "else "];
const COMMAND_IS = ["/", '\\"/', "'/", "./", "../", "~/", '\\"./', "sh ", ". "];
const MID_WORDS = ["tsc", "vitest", "jest", "pytest", "bun test", "bun  test"];
const pattern = (words: readonly string[]) => words.map(word => `*${quote(word)}*`).join("|");
/**
 * case 로는 '명령 자리의 상대 경로 스크립트'(cd /a && scripts/build, FOO=1 tools/ios)를 가려내지 못한다: 빈칸 없는 글자의 되풀이를 적을 수 없다.
 * 위에서 걸리지 않았는데 / 가 있는 명령만 grep 하나(몇 ms)로 본다. bun 을 띄우는 것보다 훨씬 싸다.
 */
const SCRIPT_AT = String.raw`("command":"|[&;|({]|\\n)( |\\t)*([A-Za-z_][A-Za-z0-9_]*=[^ ]* +)*(\\"|')?[A-Za-z0-9_.-]+/[A-Za-z0-9_]`;
/** 마지막 것은 앞에 값을 적은 명령(A=1 /a/build)이다. */
const MAYBE_SHELL = `${pattern([...HEAVY_WORDS, ...COMMAND_AT.flatMap(at => COMMAND_IS.map(is => at + is))])}|*=*' /'*`;

export interface BuildHookOptions {
  execPath?: string;
  /** 시험에서만 줄인다. */
  totalMs?: number;
  lostMs?: number;
}

/** run/iamceo-build-hook.mjs 를 쓴다(내용이 같으면 다시 쓰지 않는다). 스크립트 경로를 돌려준다. */
export function writeBuildHook(runDir: string, options: BuildHookOptions = {}): string {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const path = join(runDir, `${BUILD_HOOK_MARKER}.mjs`);
  const content = `import { readFileSync, writeSync } from 'node:fs';\n${buildSlotLimits(runDir, options)}const MAX_INPUT = ${16 * 1024 * 1024};\n${BUILD_SLOT_SOURCE}${SCRIPT}`;
  let same = false;
  try { same = readFileSync(path, "utf8") === content; } catch { /* 처음 */ }
  if (!same) {
    const tmp = `${path}.${crypto.randomUUID()}.tmp`;
    try { writeFileSync(tmp, content, { mode: 0o600 }); renameSync(tmp, path); }
    finally { try { unlinkSync(tmp); } catch { /* rename 성공 */ } }
  }
  chmodSync(path, 0o600);
  return path;
}

/** --settings 의 `hooks` 에 mergeHooks 로 더할 값. 상대 경로면 던진다(부르는 쪽은 훅 없이 띄운다). */
export function buildHooks(input: { runDir: string; mcpConfigFile: string } & BuildHookOptions): Record<string, unknown> {
  if (!isAbsolute(input.runDir) || !isAbsolute(input.mcpConfigFile)) throw new Error("Build hook paths must be absolute");
  const script = writeBuildHook(input.runDir, input);
  const ask = `${bunScriptCommand(input.execPath ?? process.execPath, input.runDir, script)} ${quote(input.mcpConfigFile)} 2>/dev/null`;
  const command = `cd ${quote(input.runDir)} 2>/dev/null || exit 0; iamceo_in=$(cat); iamceo_at=\${iamceo_in#*'"tool_input"'}; case "$iamceo_at" in ${MAYBE_SHELL}) ;; *) case "$iamceo_at" in ${pattern(MID_WORDS)}) [ -e build/${ALONE_FLAG} ] ;; *) false ;; esac || case "$iamceo_at" in */*) printf '%s' "$iamceo_at" | /usr/bin/grep -qE ${quote(SCRIPT_AT)} ;; *) false ;; esac || exit 0 ;; esac; printf '%s' "$iamceo_in" | ${ask}; exit 0`;
  return { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command, timeout: BUILD_HOOK_TIMEOUT_S }] }] };
}
