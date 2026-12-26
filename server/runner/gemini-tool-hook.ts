// Gemini(Antigravity CLI, `agy`) 팀장의 도구 호출 직전 훅(PreToolUse). 한 번의 호출에서 다음을 함께 판정한다.
//
// 1) 작업 폴더. agy 는 작업 공간(실행 폴더 + --add-dir 폴더)을 경로 글자 순으로 정렬해 첫째를 '현재 폴더'로 쓴다(1.5.14 실측 8회 일치:
//    훅 입력의 cwd·workspacePaths[0], run_command 의 기본 폴더, "현재 폴더에 만들어" 의 파일 자리). IAMCEO 주입 폴더(<홈>/run/<id>.gemini/agy/<id>)는
//    홈의 `.iamceo`('.' 은 영문자보다 앞) 때문에 대개 프로젝트보다 앞서, 고치지 않으면 팀장의 산출물·명령이 주입 폴더에서 돈다. 그래서
//    - run_command 는 명령 글을 `cd '<폴더>' && {⏎ … ⏎⏎}` 로 감싸 바꿔 쓴다(overwrite CommandLine, 얕은 병합: agy 가 모델에게 "Changed: CommandLine" 을
//      알린다). 폴더는 모델이 준 Cwd 가 주입 폴더 밖의 절대 경로면 그것, 없거나 주입 폴더 안이면 프로젝트다. 묶음({ }과 줄바꿈)은 원래 명령의 `;`·`&`·
//      끝 주석·here-document·끝 백슬래시가 cd 와 갈라지지 않게 한다(닫는 줄 없는 here-document 는 알려진 한계). 이미 있는 지속 터미널을 다시 쓰는 호출(RequestedTerminalID)은 건드리지 않는다.
//      1.5.14 실측(11-23, 헤드리스 대화 41d563a0 와 격리 서버 대화형): overwrite 의 Cwd 는 'Changed: Cwd' 를 알리기만 하고 적용되지 않는다(모델의
//      run_command 인자에도 Cwd 칸이 없다: CommandLine·WaitMsBeforeAsync·toolSummary). CommandLine 바꿔 쓰기는 적용된다. 예전(2bcc677)의 Cwd 바꿔 쓰기로
//      프로젝트에서 돈 것처럼 보인 헤드리스 e3·e5 는 모델이 명령 안에서 스스로 cd 한 것이었다.
//    - 파일을 쓰는 도구의 경로가 주입 폴더 안이면 막는다(deny, 까닭에 작업 폴더를 적는다). 읽기는 막지 않는다(자기 규칙을 읽는 것은 해가 없다).
//    다른 길은 실측으로 닫혔다: --settings 는 hooks 를 받지 않는다(`Error: --settings: unknown setting "hooks"`, 규칙·MCP 칸도 문서에 없다).
//    주입 폴더를 프로젝트보다 뒤로 정렬되는 곳에 두려면 IAMCEO 홈 밖(지속되지 않는 임시 폴더)이나 대표의 프로젝트 옆에 둬야 해 하지 않는다.
//    규칙 첫 조각에도 작업 폴더를 적는다(gemini-inject.ts).
// 2) 결재함 도구 승인(K(E2), Claude 의 PermissionRequest 훅 permission-hook.ts 와 같은 결재 카드). agy 에는 '승인 창을 띄우려 할 때만' 오는 훅이 없고,
//    PreToolUse 는 정책 판단 전에 모든 호출에 온다. 그래서 훅이 도구의 종류(geminiKind: 명령·작업 폴더 안/밖 파일 쓰기·밖 읽기·연결 도구·웹)를 정해
//    서버(/agent/permission)에 올리고, 서버가 지금 모드(상태줄의 cycle_mode)에서 agy 가 물을 종류일 때만 카드를 연다(tool-permission.ts geminiNeedsCard).
//    대표가 허용하면 `auto_approve`(바꿔 쓴 명령 글과 함께. agy 가 물으려던 것을 승인. 대표가 agy 에 둔 거절 규칙은 그대로 듣는다), 거절하면 `deny` + 까닭(모델이 받는다).
//    카드에는 모델이 쓴 명령 글과 실제로 돌 폴더(Cwd)를 보인다.
//    카드가 필요 없거나 답이 없으면(닫힘·시간 초과·서버 없음) 승인 판정 없이 끝난다 = agy 의 원래 창(오늘의 동작). 읽기 전용 도구(작업 폴더 안 읽기)와
//    IAMCEO 의 MCP 도구(call_mcp_tool ServerName=iamceo, 0.3.0 비서는 iamceo_secretary. --settings 의 허용 규칙), agy 자기 폴더의 연결 도구 정의 읽기(<agy 홈>/mcp/…, 1.5.14 대화형 실측:
//    agy 는 묻지 않는다)는 서버에 묻지 않는다.
//    1.5.14 실측: auto_approve·deny 가 run_command·write_file·edit_file·call_mcp_tool·invoke_subagent 에 듣고, 서브에이전트의 도구 호출도 이 훅을 거치며,
//    훅을 630초 붙잡아도 agy 가 기다린다(제한 시간 700). 한 대화 안에서는 훅이 하나씩 돈다(부모와 서브에이전트는 동시에 돌 수 있다).
// 3) 서브에이전트 단계. 대표가 단계(shared/types.ts GEMINI_SUBAGENT_TIERS: flash_lite·flash·pro)를 골랐으면 invoke_subagent 의 Model 을 그 단계로 바꿔 쓴다
//    (overwrite, 1.5.14 실측: 내장 research·self 서브에이전트가 그 단계의 모델로 돈다. Model 이 없던 호출 = inherit 도 바뀐다). 고르지 않았으면 손대지 않는다
//    (inherit: 팀장 모델). 인자 모양은 실측의 평평한 꼴(Prompt·Role·TypeName·Model)과 문서의 Subagents 배열 꼴을 다 받는다.
//    한계(실측): 사용자 정의 에이전트 정의(.agents/agents/*.md)의 model 이 호출 인자를 이긴다.
//
// 지키는 것
// - 언제나 0 으로 끝난다. 표준 출력에는 판정 JSON 하나를 내거나 아무것도 내지 않는다. agy 1.5.14 실측: 빈 출력 + 0 = agy 의 기본 정책,
//   `{}`(decision 없음)·0 아닌 종료·JSON 아닌 출력·모르는 decision·시간 초과(SIGKILL) = 도구가 막힌다. 그래서 스크립트가 돌지 못하거나 실패하면
//   (실행 파일이 사라짐, 설정 파일 없음, 입력이 이상함) 아무것도 내지 않는다: 그때는 오늘처럼 agy 가 정한다(폴더 고치기만 빠진다).
// - 바꿀 것이 없으면 아무것도 내지 않는다. 바꿀 것이 있으면 `{"decision":"allow","overwrite":{…}}`: allow 는 '다음 훅이나 기본 정책에 맡김'이다(문서·실측).
// - 팀장의 작업 폴더에 있는 bunfig.toml·.env 를 읽지 않는다(bun-script.ts). 설정 파일은 주입 폴더 밖(<주입 폴더>.hook.json, 0600)이다.
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { bunScriptCommand, shellQuote as quote } from "./bun-script.ts";
import { BUILD_HOOK_TIMEOUT_S, BUILD_SLOT_SOURCE, buildSlotLimits, type BuildHookOptions } from "./build-hook.ts";
import type { GeminiHookSet } from "./gemini-hooks.ts";
import { PERMISSION_CUT_MARK, PERMISSION_HOOK_TIMEOUT_SEC, TOOL_PERMISSION_POLL_MS, TOOL_PERMISSION_TTL_MS } from "./permission-hook.ts";
import { GEMINI_SUBAGENT_TIERS, isGeminiSubagentTier, type GeminiSubagentTier } from "../../shared/types.ts";
import { GEMINI_OWN_MCP_SERVERS } from "./gemini-inject.ts";
import { gitGuardFactory, guardStandalone, type GitGuardConfig } from "../git-guard.ts";

export const GEMINI_TOOL_HOOK_MARKER = "iamceo-gemini-tool-hook";
/** 판정만 하는 훅의 제한 시간(초). 스크립트는 그 전에 스스로 끝난다(LOCAL_MS). 넘기면 agy 가 끊고 도구를 막는다. */
export const GEMINI_TOOL_HOOK_LOCAL_TIMEOUT_SEC = 30;
const LOCAL_MS = 20_000;
/** 파일을 쓰는 도구(훅에 보이는 이름). 1.5.14 의 실제 호출은 write_file·edit_file 이고, 나머지는 문서·init.tools 의 이름이다(맞지 않아도 해가 없다). */
export const GEMINI_WRITE_TOOLS = ["write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content", "sed_file", "notebook_edit"] as const;
/** 파일을 읽는 도구. 작업 폴더 밖을 읽을 때만 결재함에 묻는다(agy 도 그때만 묻는다). */
export const GEMINI_READ_TOOLS = ["read_file", "view_file"] as const;
/** 웹 페이지를 읽거나 여는 도구(agy 의 read_url·execute_url 허락. 허용 규칙이 없으면 묻는다). */
export const GEMINI_WEB_TOOLS = ["read_url_content", "open_browser_url", "browser_subagent"] as const;
/** 경로를 담는 인자 이름(실측: write_file·edit_file·read_file 은 Path). */
const PATH_KEYS = ["Path", "TargetFile", "AbsolutePath", "FilePath"];
/**
 * 훅이 서버에 알리는 도구의 종류. command: 셸 명령, edit: 작업 공간 안 파일 쓰기, edit_temp·read_temp: 임시 폴더, edit_outside·read_outside: 그 밖,
 * mcp: IAMCEO 밖의 연결 도구, web: 웹 페이지. 작업 공간 안 읽기와 IAMCEO 연결 도구는 종류가 없다(묻지 않는다).
 */
export const GEMINI_TOOL_KINDS = ["command", "edit", "edit_temp", "edit_outside", "read_temp", "read_outside", "mcp", "web"] as const;
export type GeminiToolKind = (typeof GEMINI_TOOL_KINDS)[number];

/** 정규식의 이름 묶음: `^(a|b|c)$`. 도구 이름은 영문 소문자·숫자·`_` 뿐이라 따로 이스케이프하지 않는다. */
function anchored(names: readonly string[]): string {
  return `^(${[...new Set(names)].join("|")})$`;
}

/** 독립 JS: 소스·컴파일 실행 모두 같은 파일을 Bun 으로 실행한다(permission-hook.ts 와 같은 방식). */
const SCRIPT = String.raw`
import { readFileSync, realpathSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
let finished = false;
// 답을 받지 못하고 끝날 때 낼 글. 바꿀 인자가 있으면 'allow + overwrite', 없으면 아무것도 내지 않는다.
let fallback = null;
const finish = (out) => {
  if (finished) return;
  finished = true;
  const text = out === undefined ? fallback : out;
  try { if (text) writeSync(1, text); } catch {}
  try { process.exit(0); } catch {}
};
process.on('uncaughtException', () => finish());
process.on('unhandledRejection', () => finish());
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGPIPE']) { try { process.on(signal, () => finish()); } catch {} }
let safety = setTimeout(() => finish(), LOCAL_MS);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const absText = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096 && isAbsolute(value) && !value.includes('\0');
// 한 경로가 가리키는 자리들: 적힌 것(정규화)과 실제 경로(/tmp → /private/tmp). 아직 없는 파일은 가장 가까운 있는 부모의 실제 경로로 잇는다.
function forms(path) {
  const out = [resolve(path)];
  let probe = out[0], tail = '';
  for (let i = 0; i < 64; i++) {
    try { const real = realpathSync(probe); const full = tail ? join(real, tail) : real; if (!out.includes(full)) out.push(full); break; } catch {}
    const parent = dirname(probe);
    if (parent === probe) break;
    tail = tail ? join(basename(probe), tail) : basename(probe);
    probe = parent;
  }
  return out;
}
const within = (path, dirs) => dirs.some((dir) => path === dir || path.startsWith(dir.endsWith('/') ? dir : dir + '/'));
// sh·bash·zsh 의 작은따옴표 글: 안의 ' 는 '\'' 로 닫았다 연다.
const shq = (value) => "'" + value.replace(/'/g, "'\\''") + "'";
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
  if (!isObject(input) || input.hookEventName !== 'PreToolUse' || !isObject(input.toolCall) || typeof input.toolCall.name !== 'string') finish();
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!isObject(config) || config.v !== 1 || !absText(config.cwd) || !absText(config.injectDir)) finish();
  const name = input.toolCall.name;
  const args = isObject(input.toolCall.args) ? input.toolCall.args : {};
  const workspaces = Array.isArray(input.workspacePaths) ? input.workspacePaths.filter(absText) : [];
  // 상대 경로는 agy 가 하듯 첫째 작업 공간에 붙여 읽는다(그것이 주입 폴더면 주입 폴더 안이다).
  const base = workspaces[0] ?? (absText(input.cwd) ? input.cwd : config.cwd);
  const injectForms = forms(config.injectDir);
  const inInject = (path) => typeof path === 'string' && path.length > 0 && forms(resolve(base, path)).some((form) => within(form, injectForms));
  const overwrite = {};
  // 카드에 보일 인자: 명령은 모델이 쓴 글 그대로, 폴더(Cwd)는 실제로 돌 자리.
  const shown = {};
  // 1) 작업 폴더. agy 1.5.14 는 overwrite 의 Cwd 를 알리기만 하고 적용하지 않는다(실측). 명령 글 앞에 cd 를 붙여 바꿔 쓴다.
  //    이미 있는 지속 터미널을 다시 쓰는 호출(RequestedTerminalID)은 그 터미널의 폴더 그대로 둔다(그 터미널을 처음 열 때 cd 가 붙었다).
  const command = args.CommandLine;
  const reuse = typeof args.RequestedTerminalID === 'string' && args.RequestedTerminalID.trim() !== '';
  if (name === 'run_command' && typeof command === 'string' && command.trim() && !reuse) {
    const cwd = args.Cwd;
    const given = typeof cwd === 'string' && cwd.trim() !== '';
    // 모델이 준 폴더가 주입 폴더 밖의 절대 경로면 그 폴더로(agy 가 Cwd 를 무시해도 모델이 뜻한 자리에서 돈다), 없거나 주입 폴더 안이면 프로젝트로.
    const target = given && absText(cwd) && !inInject(cwd) ? resolve(cwd) : config.cwd;
    // 앞을 cd 로 고정해도 agy 의 '이 글자로 시작하는 명령 항상 허용'이 'cd' 가 되지는 않는다(1.5.14 실측: 바꿔 쓴 명령의 그 선택지는 원래 명령의 첫머리 'python3 -c "' 였다).
    const head = 'cd ' + shq(target) + ' && {\n';
    // 닫는 } 앞에 빈 줄을 하나 더 둔다: 원래 명령이 끝 백슬래시(줄 잇기)로 끝나면 그 빈 줄이 이어질 줄이 되어 } 를 먹지 않는다.
    // 닫는 줄이 없는 here-document 는 } 까지 먹어 문법 오류가 된다(모델 쪽 오류라 두는 알려진 한계). eval 로 감싸지 않는다: agy 창에 보이는 명령과 '항상 허용'의 기준이 바뀐다.
    if (!command.startsWith(head)) overwrite.CommandLine = head + command + '\n\n}';
    if (given && inInject(cwd)) overwrite.Cwd = config.cwd;
    shown.Cwd = target;
  }
  const paths = PATH_KEYS.map((key) => args[key]).filter((value) => typeof value === 'string' && value.length > 0);
  if (WRITE_TOOLS.includes(name) && paths.some(inInject)) finish(JSON.stringify({ decision: 'deny', reason: String(config.injectDeny || '') }));
GIT_GUARD_BLOCK
  // 3) 서브에이전트 단계
  if (name === 'invoke_subagent' && TIERS.includes(config.tier)) {
    if (Array.isArray(args.Subagents)) overwrite.Subagents = args.Subagents.map((item) => (isObject(item) ? { ...item, Model: config.tier } : item));
    else overwrite.Model = config.tier;
  }
  const changed = Object.keys(overwrite).length > 0;
  if (changed) fallback = JSON.stringify({ decision: 'allow', overwrite });
BUILD_BLOCK
  // 2) 결재함 승인: 도구의 종류. 서버가 지금 모드에서 agy 가 물을 종류인지 정한다.
  const permission = isObject(config.permission) ? config.permission : null;
  if (!permission || typeof permission.mcpConfigFile !== 'string') finish();
  const spaceForms = workspaces.flatMap(forms);
  const tempForms = ['/tmp', '/private/tmp', '/var/folders', process.env.TMPDIR].filter(absText).flatMap(forms);
  const place = (path) => {
    const at = forms(resolve(base, path));
    if (at.some((form) => within(form, spaceForms))) return 'inside';
    return at.some((form) => within(form, tempForms)) ? 'temp' : 'outside';
  };
  const worst = () => paths.map(place).reduce((a, b) => (a === 'outside' || b === 'outside' ? 'outside' : a === 'temp' || b === 'temp' ? 'temp' : 'inside'), 'inside');
  // agy 자기 자료 폴더의 연결 도구 정의(<agy 홈>/mcp/<서버>/<도구>.json). 홈은 훅 입력의 artifactDirectoryPath(<agy 홈>/brain/<대화 id>)로 안다.
  // 1.5.14 대화형 실측: 도구 인자가 틀리면 모델이 그 정의 파일을 read_file 로 읽고, agy 는 매번 묻기 모드에서도 묻지 않는다('Explored 1 file (post.json)').
  // 결재함에 올리면 대표가 답할 때까지 팀장이 멈춘다(보고 post 마다). 읽기만 묻지 않는다(쓰기는 그대로 종류를 정한다).
  const artifacts = absText(input.artifactDirectoryPath) ? resolve(input.artifactDirectoryPath) : null;
  const agyMcp = artifacts && basename(dirname(artifacts)) === 'brain' ? forms(join(dirname(dirname(artifacts)), 'mcp')) : [];
  const ownDefinition = () => agyMcp.length > 0 && paths.length > 0 && paths.every((path) => forms(resolve(base, path)).some((form) => within(form, agyMcp)));
  let kind = null;
  if (name === 'run_command') kind = 'command';
  else if (WRITE_TOOLS.includes(name)) { const at = worst(); kind = at === 'inside' ? 'edit' : at === 'temp' ? 'edit_temp' : 'edit_outside'; }
  else if (READ_TOOLS.includes(name)) { const at = worst(); kind = at === 'inside' || ownDefinition() ? null : at === 'temp' ? 'read_temp' : 'read_outside'; }
  // IAMCEO 가 넣은 MCP 서버(팀장·총괄 iamceo, 0.3.0 비서 iamceo_secretary, 0.3.1 라이브 홈이 아닌 서버의 비서 iamceo_secretary_<홈 해시>)의 도구는 묻지 않는다(--settings 의 허용 규칙과 같다).
  else if (name === 'call_mcp_tool') kind = OWN_SERVERS.includes(args.ServerName) ? null : 'mcp';
  else if (WEB_TOOLS.includes(name)) kind = 'web';
  if (!kind) finish();
  // 주소·열쇠는 IAMCEO 쪽 MCP 설정(mcpServers.iamceo)에서 읽는다. 비서도 그 파일의 이름은 iamceo 다(agy 쪽 이름만 다르다). 다른 이름으로 적혀 있어도 읽는다.
  const servers = JSON.parse(readFileSync(permission.mcpConfigFile, 'utf8'))?.mcpServers;
  const env = (isObject(servers) ? OWN_SERVERS.map((server) => servers[server]).find(isObject)?.env : null) ?? {};
  const serverBase = typeof env.IAMCEO_URL === 'string' ? env.IAMCEO_URL.replace(/\/+$/, '') : '';
  const token = env.IAMCEO_TOKEN;
  if (!/^https?:\/\/[^\s]+$/.test(serverBase) || typeof token !== 'string' || !token) finish();
  // 이 Mac 의 서버(127.0.0.1)로 가는 요청은 프록시를 거치지 않는다(permission-hook.ts 와 같은 까닭: 팀장 열쇠가 실린 요청이 밖으로 나가지 않게).
  for (const key of ['NO_PROXY', 'no_proxy']) process.env[key] = [process.env[key], '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
  clearTimeout(safety);
  safety = setTimeout(() => finish(), TOTAL_MS + 5000);
  const started = Date.now();
  const post = async (path, body) => {
    const left = TOTAL_MS - (Date.now() - started);
    if (left <= 0) return null;
    const response = await fetch(serverBase + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.min(POLL_MS + 20000, left + 5000)),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return isObject(data) ? data : null;
  };
  // 긴 글은 자르고, 깊은 구조·긴 목록은 잘라 낸다. 자른 자리에는 표지(CUT)를 남긴다: 서버가 '다 보이지 않는 카드'로 둔다. 가리기·요약은 서버가 한다.
  const shrink = (value, depth) => {
    if (typeof value === 'string') return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + CUT : value;
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (depth >= 5) return CUT;
    if (Array.isArray(value)) return value.slice(0, 40).map((item) => shrink(item, depth + 1)).concat(value.length > 40 ? [CUT] : []);
    if (isObject(value)) { const out = {}, keys = Object.keys(value); for (const key of keys.slice(0, 60)) out[key] = shrink(value[key], depth + 1); if (keys.length > 60) out[CUT] = true; return out; }
    return null;
  };
  const text = (value, max) => typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
  // 카드에는 모델이 쓴 명령 글과 실제로 돌 폴더를 보인다(앞에 붙인 cd 는 IAMCEO 의 것이라 보이지 않는다). 단계 바꿔 쓰기(Model)는 그대로 보인다.
  const { CommandLine: _rewritten, Cwd: _cwd, ...rest } = overwrite;
  const effective = { ...args, ...rest, ...shown };
  let answer = await post('/agent/permission', {
    toolName: name.slice(0, 200),
    toolInput: shrink(effective, 0),
    sessionId: text(input.conversationId, 128),
    cwd: text(typeof effective.Cwd === 'string' ? effective.Cwd : config.cwd, 4096),
    cli: 'gemini',
    geminiKind: kind,
    toolCallId: text(input.toolCall.id, 128),
  });
  while (answer && answer.state === 'pending' && typeof answer.id === 'string') answer = await post('/agent/permission/wait', { id: answer.id });
  if (answer && answer.state === 'allow') finish(JSON.stringify({ decision: 'auto_approve', ...(changed ? { overwrite } : {}) }));
  if (answer && answer.state === 'deny') {
    const message = typeof answer.message === 'string' && answer.message ? answer.message.slice(0, 2000) : '대표가 결재함에서 거절했습니다.';
    finish(JSON.stringify({ decision: 'deny', reason: message }));
  }
} catch {}
finish();
`;

/**
 * 0.3.0 팀장별 작업본(W8): 작업본을 켠 프로젝트의 세션(gitGuard 칸이 있는 설정)만 쓰는 판의 덧붙임. 위의 주입 폴더 쓰기 거절 바로 뒤에서
 * run_command 의 원래 명령 글(앞에 붙인 cd 가 아니라 모델이 쓴 글)을 감싸기에 쓰는 폴더 기준으로, 쓰기 도구의 경로를 git-guard.ts 의 같은 함수로 본다.
 * 막으면 deny + 까닭(모델이 받는다). 판정이 던지면 통과다(바깥 try). 칸이 없는 세션은 이 판을 쓰지 않는다(스크립트 글자도 예전 그대로).
 * 지속 터미널을 다시 쓰는 호출(RequestedTerminalID)에는 cd 를 붙이지 않아(위 1) 명령이 그 터미널의 지금 폴더에서 돈다. 앞 호출의 `cd <본판>` 이 남아
 * 있을 수 있어 그 폴더를 알 수 없으니, 작업본 팀장(own)은 본판에서 돈다고도 보아 한 번 더 판정한다(보수적: 작업본 경로로 cd 하는 명령·읽기는 그대로 통과,
 * 막히면 까닭이 작업본 경로를 알려 준다). 그런 호출에 작업본으로 가는 cd 를 붙이지 않는 것은, 지속 터미널에 돌고 있는 프로그램의 입력이 될 수 있고
 * 모델이 그 터미널에서 옮겨 둔 하위 폴더를 되돌려 버리기 때문이다. 공용(shared) 세션은 지금처럼 모델이 준 Cwd·프로젝트 기준이다.
 */
const GUARD_BLOCK = String.raw`  if (isObject(config.gitGuard) && isObject(config.gitGuard.ctx)) {
    const guard = GUARD_FACTORY({ realpath: (p) => realpathSync(p), home: process.env.HOME || '/', readFile: (p) => readFileSync(p, 'utf8') }, isObject(config.gitGuard.texts) ? config.gitGuard.texts : {});
    const ctx = config.gitGuard.ctx;
    let verdict = null;
    if (name === 'run_command' && typeof command === 'string' && command.trim()) {
      // args.Cwd 갈래: agy 1.6.1 의 run_command 는 Cwd·RequestedTerminalID 를 받지 않는다(12-21 실측). 다른 판을 위해 남긴다.
      const at = typeof args.Cwd === 'string' && absText(args.Cwd) && !inInject(args.Cwd) ? resolve(args.Cwd) : config.cwd;
      verdict = guard.judgeShell(command, at, ctx);
      // 지속 터미널 다시 쓰기: 폴더를 모르니 own 은 본판에서 돈다고도 본다.
      // reuse(RequestedTerminalID) 갈래: agy 1.6.1 의 run_command 는 Cwd·RequestedTerminalID 를 받지 않는다(12-21 실측). 다른 판을 위해 남긴다.
      if (reuse && ctx.profile === 'own' && absText(ctx.project) && !(verdict && verdict.ok === false)) verdict = guard.judgeShell(command, ctx.project, ctx);
    } else if (WRITE_TOOLS.includes(name)) {
      for (const path of paths) { const one = guard.judgeWrite(resolve(base, path), ctx); if (one && one.ok === false) { verdict = one; break; } }
    }
    if (verdict && verdict.ok === false) finish(JSON.stringify({ decision: 'deny', reason: String(verdict.reason).slice(0, 2000) }));
  }`;

/**
 * 0.4.0(S3): 빌드 줄을 켠 서버의 '모두 허용' 세션(build 칸이 있는 설정)만 쓰는 판의 덧붙임. run_command 가 무거운 빌드면 서버에서 차례를 받은 뒤
 * 붙일 두 줄을 cd 묶음 안에 넣어 바꿔 쓴다. agy 의 셸이 명령마다 새로 뜨는지 재지 않아, 끝나면 자리 파일을 스스로 지우고 원래 종료 코드를 돌려준다.
 * 이미 있는 터미널을 다시 쓰는 호출(reuse)은 그대로 둔다. 명령 막기(위)가 먼저다.
 */
const BUILD_BLOCK = String.raw`  if (isObject(config.build) && name === 'run_command' && typeof command === 'string' && command.trim() && !reuse) {
    clearTimeout(safety);
    safety = setTimeout(() => finish(), BUILD_TOTAL_MS + 5000);
    const slot = await buildSlot(config.build.mcpConfigFile, { command, cwd: shown.Cwd, toolUseId: String(input.toolCall.id || crypto.randomUUID()).slice(0, 128), background: false });
    if (slot && slot.state === 'deny') finish(JSON.stringify({ decision: 'deny', reason: slot.reason.slice(0, 2000) }));
    const file = slot && /^echo \$\$ > ('(?:[^']|'\\'')*');/.exec(slot.prefix)?.[1];
    if (file) {
      const line = 'cd ' + shq(shown.Cwd) + ' && {\n' + slot.prefix + command + '\n\n}; iamceo_rc=$?; [ -e ' + file + ' ] && echo done > ' + file + '; (exit $iamceo_rc)';
      finish(JSON.stringify({ decision: 'allow', overwrite: { ...overwrite, CommandLine: line } }));
    }
  }`;

export interface GeminiToolHookScriptOptions {
  execPath?: string;
  /** 시험에서만 바꾼다. */
  localMs?: number;
  /** 시험에서만 줄인다. 실제로는 TOOL_PERMISSION_TTL_MS 보다 조금 길다(permission-hook.ts 와 같다). */
  totalMs?: number;
  pollMs?: number;
  /**
   * 0.3.1(C9): IAMCEO 가 agy 에 넣는 MCP 서버 이름(gemini-inject.ts geminiOwnMcpServers(홈)). 이 서버의 도구는 묻지 않는다.
   * 없으면 GEMINI_OWN_MCP_SERVERS(라이브 홈과 같은 글자).
   */
  ownServers?: readonly string[];
}

/**
 * run/iamceo-gemini-tool-hook.mjs 를 쓴다(내용이 같으면 다시 쓰지 않는다). 스크립트 경로를 돌려준다.
 * build 면 빌드 줄 판(-build, BUILD_BLOCK 을 더한 것)을 쓴다.
 * guard 면 작업본 막기 판(run/iamceo-gemini-tool-hook-guard.mjs: 판정 함수 글과 GUARD_BLOCK 을 더한 것)을 쓴다. 기본 판의 글자는 예전 그대로다.
 */
export function writeGeminiToolHook(runDir: string, options: GeminiToolHookScriptOptions & BuildHookOptions = {}, guard = false, build = false): string {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  if (guard && !guardStandalone()) throw new Error("git guard: judge function is not self-contained in this build");
  const path = join(runDir, `${GEMINI_TOOL_HOOK_MARKER}${guard ? "-guard" : ""}${build ? "-build" : ""}.mjs`);
  const local = options.localMs ?? LOCAL_MS;
  const total = options.totalMs ?? TOOL_PERMISSION_TTL_MS + 30_000;
  const poll = options.pollMs ?? TOOL_PERMISSION_POLL_MS;
  if (![local, total, poll].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("Invalid gemini tool hook limits");
  const content = [`const LOCAL_MS = ${local};`, `const TOTAL_MS = ${total};`, `const POLL_MS = ${poll};`, "const MAX_STRING = 24000;", `const CUT = ${JSON.stringify(PERMISSION_CUT_MARK)};`, `const MAX_INPUT = ${16 * 1024 * 1024};`,
    `const WRITE_TOOLS = ${JSON.stringify(GEMINI_WRITE_TOOLS)};`, `const READ_TOOLS = ${JSON.stringify(GEMINI_READ_TOOLS)};`, `const WEB_TOOLS = ${JSON.stringify(GEMINI_WEB_TOOLS)};`,
    `const PATH_KEYS = ${JSON.stringify(PATH_KEYS)};`, `const TIERS = ${JSON.stringify(GEMINI_SUBAGENT_TIERS)};`, `const OWN_SERVERS = ${JSON.stringify(options.ownServers ?? GEMINI_OWN_MCP_SERVERS)};`,
    ...(guard ? [`const GUARD_FACTORY = ${gitGuardFactory.toString()};`] : []), ...(build ? [buildSlotLimits(runDir, { lostMs: options.lostMs }) + BUILD_SLOT_SOURCE] : []),
    SCRIPT.replace(guard ? "GIT_GUARD_BLOCK" : "\nGIT_GUARD_BLOCK", () => guard ? GUARD_BLOCK : "").replace(build ? "BUILD_BLOCK" : "\nBUILD_BLOCK", () => build ? BUILD_BLOCK : "")].join("\n");
  writePrivate(path, content);
  return path;
}

/** 내용이 다를 때만 임시 파일 → rename 으로 바꾼다(0600). */
function writePrivate(path: string, content: string): void {
  let same = false;
  try { same = readFileSync(path, "utf8") === content; } catch { /* 처음 */ }
  if (!same) {
    const tmp = `${path}.${crypto.randomUUID()}.tmp`;
    try { writeFileSync(tmp, content, { mode: 0o600 }); renameSync(tmp, path); }
    finally { try { unlinkSync(tmp); } catch { /* rename 성공 */ } }
  }
  chmodSync(path, 0o600);
}

/** 이 팀장의 도구 훅 설정 파일. 주입 폴더의 옆(MCP 환경 파일과 같은 자리)이라 agy 의 작업 공간에 들지 않는다. */
export function geminiToolHookConfigFile(injectDir: string): string { return `${injectDir}.hook.json`; }

/** 파일 쓰기를 막을 때 모델이 받는 까닭(agy 가 `tool call denied by pre-tool hook: <까닭>` 으로 전한다). */
export function geminiInjectDenyReason(cwd: string, injectDir: string): string {
  return `작업 폴더는 ${cwd} 입니다. ${injectDir} 는 IAMCEO 가 이 세션에 넣은 설정 폴더라 여기에 파일을 만들거나 고치지 않습니다. 같은 파일을 ${cwd} 아래 경로로 다시 쓰세요.`;
}

export interface GeminiToolHookInput extends GeminiToolHookScriptOptions {
  /** $IAMCEO_HOME/run. 스크립트와 빈 Bun 설정을 둔다. */
  runDir: string;
  /** 팀장의 작업 폴더(프로젝트). */
  cwd: string;
  /** 이 팀장의 주입 폴더(gemini-inject.ts geminiInjectDir). */
  injectDir: string;
  /**
   * 결재함 도구 승인. 있으면 묻는 도구를 이 Mac 의 서버에 올린다. mcpConfigFile 은 팀장 열쇠가 든 IAMCEO MCP 설정(0600, 주입 폴더 밖):
   * 주소와 열쇠를 거기서 읽는다(명령줄·설정 파일에 열쇠를 싣지 않는다). 없으면 승인은 agy 가 정한다(묻지 않기 팀장, 받을 서버가 없음).
   */
  permission?: { mcpConfigFile: string } | null;
  /** 서브에이전트 단계. 없으면(null) invoke_subagent 를 건드리지 않는다(inherit). */
  tier?: GeminiSubagentTier | null;
  /** 0.3.0(W8): 작업본을 켠 프로젝트의 세션이면 위험한 git·파일 쓰기 판정 설정. 없으면 설정 파일·스크립트가 예전 그대로다. */
  gitGuard?: GitGuardConfig | null;
  /** 0.4.0(S3): 빌드 줄을 켠 서버의 '모두 허용' 세션이면 서버의 주소·열쇠가 든 파일. 없으면 설정 파일·스크립트가 예전 그대로다. */
  build?: { mcpConfigFile: string } | null;
}

/**
 * 도구 훅 장치의 처리기(hooks.json 의 PreToolUse 한 묶음)와 그 설정 파일을 만든다. 명령은
 * `cd <run> 2>/dev/null && BUN_BE_BUN=1 <실행 파일> --config=<빈 설정> --no-env-file <스크립트> <설정 파일> 2>/dev/null; exit 0` 이다:
 * 스크립트가 돌지 못하면 아무것도 내지 않고 0 으로 끝난다(= agy 의 기본 정책). 상대 경로면 던진다.
 */
export function geminiToolHookSet(input: GeminiToolHookInput): GeminiHookSet {
  if (!isAbsolute(input.runDir) || !isAbsolute(input.cwd) || !isAbsolute(input.injectDir) || (input.permission && !isAbsolute(input.permission.mcpConfigFile))) throw new Error("Gemini tool hook paths must be absolute");
  const gitGuard = input.gitGuard ?? null;
  const build = input.build ? { mcpConfigFile: input.build.mcpConfigFile } : null;
  if (build && !isAbsolute(build.mcpConfigFile)) throw new Error("Gemini tool hook paths must be absolute");
  const script = writeGeminiToolHook(input.runDir, input, !!gitGuard, !!build);
  const configFile = geminiToolHookConfigFile(input.injectDir);
  // 주입 폴더의 부모(…/agy)는 처음 띄울 때 아직 없다. 주입 폴더를 쓰는 쪽(gemini-inject.ts)과 같은 권한(0700)으로 만든다.
  mkdirSync(dirname(configFile), { recursive: true, mode: 0o700 });
  const permission = input.permission ? { mcpConfigFile: input.permission.mcpConfigFile } : null;
  const tier = isGeminiSubagentTier(input.tier) ? input.tier : null;
  writePrivate(configFile, `${JSON.stringify({ v: 1, cwd: input.cwd, injectDir: input.injectDir, injectDeny: geminiInjectDenyReason(input.cwd, input.injectDir), permission, tier, ...(gitGuard ? { gitGuard } : {}), ...(build ? { build } : {}) })}\n`);
  const command = `cd ${quote(input.runDir)} 2>/dev/null && ${bunScriptCommand(input.execPath ?? process.execPath, input.runDir, script)} ${quote(configFile)} 2>/dev/null; exit 0`;
  // 프로세스는 matcher 에 맞는 호출에만 뜬다: 폴더 바로잡기는 명령·쓰기, 승인은 읽기·연결 도구·웹, 단계는 invoke_subagent 를 더한다.
  const names = ["run_command", ...GEMINI_WRITE_TOOLS, ...(permission ? [...GEMINI_READ_TOOLS, "call_mcp_tool", ...GEMINI_WEB_TOOLS] : []), ...(tier ? ["invoke_subagent"] : [])];
  // 승인을 기다리면 대표의 답까지 붙잡는다: 서버가 카드를 닫는 시간보다 넉넉히 길다(Claude 승인 훅과 같다).
  const timeout = build ? BUILD_HOOK_TIMEOUT_S : permission ? PERMISSION_HOOK_TIMEOUT_SEC : GEMINI_TOOL_HOOK_LOCAL_TIMEOUT_SEC;
  return { PreToolUse: [{ matcher: anchored(names), hooks: [{ type: "command", command, timeout }] }] };
}
