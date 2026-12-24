// S1(0.4.0): Claude Code 의 PostToolBatch 훅. 나란히 부른 도구가 모두 끝나고 다음 모델 호출 전에 한 번 돌아, 일하는 중인 팀장에게 줄 글을 서버에서 받아 넣는다.
//
// 지키는 것
// - 넣을 글이 없으면 표시 파일 하나만 보고 끝난다(셸의 `[ -e … ]`). 도구를 부를 때마다 Bun 을 띄우지 않는다.
// - 어떤 경우에도 0 으로 끝난다. 글을 받았을 때만 표준 출력에 훅 답(JSON)을 쓴다. 서버가 없거나 늦으면 아무것도 쓰지 않고, 글은 줄에 남아 턴이 끝난 뒤 들어간다.
// - 팀장 열쇠는 명령줄에 싣지 않는다. MCP 설정 파일(0600)에서 주소와 열쇠를 읽고, 127.0.0.1 로 가는 요청은 프록시를 거치지 않는다(permission-hook.ts 와 같다).
// - 서브에이전트의 도구에도 훅이 돈다(실측). 그때는 agent_id 가 오므로 묻지 않고 끝낸다. 받는 사람은 팀장의 주 세션이다.
// - PostToolUse 로 바꾸지 않는다: 도구가 거절되면 돌지 않고, 나란한 도구마다 따로 돈다(실측).
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { bunScriptCommand, shellQuote as quote } from "./bun-script.ts";

export const INTERJECT_HOOK_MARKER = "iamceo-interject-hook";
/** 스크립트가 서버의 답을 기다리는 시간. */
export const INTERJECT_REQUEST_MS = 3_000;
/** CLI 가 이 훅을 기다리는 최대 시간(초). 실측에서 훅 하나가 1.9초까지 걸렸다. delivery-recovery.ts 의 HOOK_CLOSE_MS 가 이 값보다 길어야 한다. */
export const INTERJECT_HOOK_TIMEOUT_S = 10;
const MEMBER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** 이 팀장에게 끼워 넣을 글이 있다는 표시 파일. */
export function interjectFlagPath(runDir: string, memberId: string): string {
  if (!MEMBER_ID_RE.test(memberId)) throw new Error("Invalid member id for interject hook");
  return join(runDir, "interject", memberId);
}

const SCRIPT = String.raw`
import { readFileSync, writeSync } from 'node:fs';
// 이 Mac 의 서버로 가는 요청은 프록시를 거치지 않는다(팀장 열쇠가 밖으로 나가고, 프록시의 답이 대표의 글로 들어가지 않게).
for (const key of ['NO_PROXY', 'no_proxy']) process.env[key] = [process.env[key], '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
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
const safety = setTimeout(() => finish(), REQUEST_MS + 3000);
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
  if (!input || input.hook_event_name !== 'PostToolBatch' || input.agent_id || typeof input.session_id !== 'string' || !input.session_id) finish();
  const env = JSON.parse(readFileSync(configPath, 'utf8'))?.mcpServers?.iamceo?.env ?? {};
  const base = typeof env.IAMCEO_URL === 'string' ? env.IAMCEO_URL.replace(/\/+$/, '') : '';
  const token = env.IAMCEO_TOKEN;
  if (!/^https?:\/\/[^\s]+$/.test(base) || typeof token !== 'string' || !token) finish();
  const response = await fetch(base + '/agent/interject', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: input.session_id.slice(0, 128), hookEvent: 'PostToolBatch' }),
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (response.ok) {
    const answer = await response.json();
    if (answer && typeof answer.context === 'string' && answer.context) {
      finish(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: answer.context } }));
    }
  }
} catch {}
clearTimeout(safety);
finish();
`;

export interface InterjectHookOptions {
  execPath?: string;
  /** 시험에서만 줄인다. */
  requestMs?: number;
}

/** run/iamceo-interject-hook.mjs 를 쓴다(내용이 같으면 다시 쓰지 않는다). 스크립트 경로를 돌려준다. */
export function writeInterjectHook(runDir: string, options: InterjectHookOptions = {}): string {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const path = join(runDir, `${INTERJECT_HOOK_MARKER}.mjs`), request = options.requestMs ?? INTERJECT_REQUEST_MS;
  if (!Number.isSafeInteger(request) || request <= 0) throw new Error("Invalid interject hook limit");
  const content = `const REQUEST_MS = ${request};\nconst MAX_INPUT = ${64 * 1024 * 1024};\n${SCRIPT}`;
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

/** --settings 의 `hooks` 에 mergeHooks 로 더할 값. 상대 경로나 이상한 팀장 ID 면 던진다(부르는 쪽은 훅 없이 띄운다). */
export function interjectHooks(input: { runDir: string; memberId: string; mcpConfigFile: string } & InterjectHookOptions): Record<string, unknown> {
  if (!isAbsolute(input.runDir) || !isAbsolute(input.mcpConfigFile)) throw new Error("Interject hook paths must be absolute");
  const flag = interjectFlagPath(input.runDir, input.memberId), script = writeInterjectHook(input.runDir, input);
  const command = `[ -e ${quote(flag)} ] || exit 0; cd ${quote(input.runDir)} 2>/dev/null && ${bunScriptCommand(input.execPath ?? process.execPath, input.runDir, script)} ${quote(input.mcpConfigFile)} 2>/dev/null; exit 0`;
  return { PostToolBatch: [{ hooks: [{ type: "command", command, timeout: INTERJECT_HOOK_TIMEOUT_S }] }] };
}
