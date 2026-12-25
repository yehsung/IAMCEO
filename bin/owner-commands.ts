// 0.2.13(work-control-10): 터미널에서 대표 글을 보내고(iamceo send) 결재를 보고 답한다(iamceo inbox).
// 앱이 부르는 대표용 API 를 그대로 부른다. 전달·기록·'[대표 직접]'·결재 답 처리는 서버가 앱에서 온 글과 같은 길로 한다.
// 주소와 접속 코드는 이 Mac 의 설정에서 받는다(bin/iamceo.ts 의 localUrl·config.accessCode, status·join 과 같다). 접속 코드는 찍지 않는다.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { Bootstrap, Decision, DecisionOption, Member, Message, ProjectState, ProjectSummary } from "../shared/types.ts";
import { cliLang, say } from "../server/cli-text.ts";

/** 사람이 읽을 한 줄짜리 오류. bin/iamceo.ts 가 호출 기록 없이 찍고 1로 끝낸다. */
export class OwnerCommandError extends Error {}

export interface OwnerCommandDeps {
  /** 이 Mac 의 서버 주소(loopback). */
  baseUrl: string;
  accessCode: string;
  /** 프로젝트를 고를 때 보는 지금 폴더. */
  cwd: string;
  /** `-` 를 글로 줬을 때 읽는 표준 입력. */
  readStdin(): Promise<string>;
  /** 요청 하나의 시간 제한(ms). 없으면 읽기 15초·쓰기 30초. 시험이 줄인다. */
  timeoutMs?: number;
  /** 이 명령이 도는 환경(bin/iamceo.ts 가 process.env 를 넘긴다). IAMCEO 가 띄운 AI 세션 안이면 쓰기를 거절한다. 없으면 빈 환경. */
  env?: Record<string, string | undefined>;
  /** 서버를 부르는 길. bin/iamceo.ts 가 접속 코드를 보내기 전에 내 서버인지 확인하는 것을 넘긴다. */
  fetch?: typeof fetch;
}

/**
 * 0.2.13 검토: 대표로 쓰는 명령(send·inbox answer)은 IAMCEO 가 띄운 AI 세션(총괄·팀장의 터미널과 그 안의 명령) 안에서는 거절한다.
 * 그 터미널에는 IAMCEO_MEMBER_ID(Claude·Codex·Gemini 실행기가 넣는다)나 팀장 열쇠 IAMCEO_TOKEN 이 있다. AI 가 대표 이름으로 지시를 보내거나
 * 결재에 답하지 않게 하는 안전띠다(같은 사용자라 설정 파일을 읽으면 막을 수 없지만, 규칙을 잘못 읽은 AI 가 실수로 부르는 것은 막는다).
 */
function refuseInsideMemberSession(deps: OwnerCommandDeps): void {
  const env = deps.env ?? {};
  if (!env.IAMCEO_MEMBER_ID && !env.IAMCEO_TOKEN) return;
  throw new OwnerCommandError(say("IAMCEO 가 띄운 AI 세션 안에서는 대표 명령(iamceo send·iamceo inbox answer)을 쓸 수 없습니다. 보고·질문은 IAMCEO 도구(post·ask)로 하세요.",
    "Owner commands (iamceo send, iamceo inbox answer) can't be used inside an AI session started by IAMCEO. Use the IAMCEO tools (post, ask) to report or ask."));
}

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;
const DETAIL_LINES = 6;

const SEND_USAGE = () => say(`쓰는 법: iamceo send [--project 이름|ID] [--to 팀장] "글"  (글 자리에 - 를 쓰면 표준 입력에서 읽는다)`,
  `Usage: iamceo send [--project name|ID] [--to staff] "text"  (use - as the text to read it from standard input)`);
const INBOX_USAGE = () => say("쓰는 법: iamceo inbox [--project 이름|ID] [--json] | iamceo inbox answer <카드ID> [번호|키] [--note 메모]",
  "Usage: iamceo inbox [--project name|ID] [--json] | iamceo inbox answer <cardID> [number|key] [--note memo]");

// ---- 서버 부르기 ----
/** 서버가 시간 안에 답하지 않았거나 답을 읽지 못했다. 쓰기라면 들어갔는지 모른다. */
class NoAnswer extends Error {}

const seg = (value: string) => encodeURIComponent(value);

async function call<T>(deps: OwnerCommandDeps, path: string, write?: { body: unknown }): Promise<T> {
  const signal = AbortSignal.timeout(deps.timeoutMs ?? (write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS));
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(`${deps.baseUrl}${path}`, {
      method: write ? "POST" : "GET",
      headers: { Authorization: `Bearer ${deps.accessCode}`, ...(write ? { "Content-Type": "application/json" } : {}) },
      ...(write ? { body: JSON.stringify(write.body) } : {}),
      redirect: "error",
      signal,
    });
  } catch (error) {
    if ((error as Error | null)?.name === "TimeoutError") throw new NoAnswer();
    // bin/iamceo.ts 의 api() 와 같은 문장이다.
    throw new OwnerCommandError(say(`서버가 꺼져 있습니다(${deps.baseUrl}). IAMCEO 앱에서 ‘이 Mac에서 시작’을 누르세요(앱 없이 쓰면 iamceo service install).`,
      `The server is not running (${deps.baseUrl}). Press 'Start on this Mac' in the IAMCEO app (without the app: iamceo service install).`));
  }
  let parsed: unknown = null;
  try { parsed = await response.json(); } catch (error) {
    if (response.ok) throw new NoAnswer();
    if ((error as Error | null)?.name === "TimeoutError") throw new NoAnswer();
  }
  if (!response.ok) throw new OwnerCommandError(serverError(parsed, response.status));
  if (parsed === null || typeof parsed !== "object") throw new NoAnswer();
  return parsed as T;
}

async function read<T>(deps: OwnerCommandDeps, path: string): Promise<T> {
  try { return await call<T>(deps, path); } catch (error) {
    if (error instanceof NoAnswer) throw new OwnerCommandError(say(`서버가 답하지 않습니다(${deps.baseUrl}). 잠시 뒤 다시 실행하세요.`,
      `The server did not answer (${deps.baseUrl}). Try again in a moment.`));
    throw error;
  }
}

/** 서버 오류 문장. 영어로 쓰는 중이고 서버 문장이 그 코드의 대표 문장이면 영어 문장을 쓴다(앱과 같은 규칙). */
function serverError(parsed: unknown, status: number): string {
  const body = parsed && typeof parsed === "object" ? parsed as { error?: unknown; code?: unknown } : {};
  const text = typeof body.error === "string" ? body.error : null;
  const code = typeof body.code === "string" ? body.code : null;
  if (text && code && cliLang() === "en") {
    const known = (ERROR_CODES as Record<string, { ko: string; en?: string }>)[code];
    if (known?.en && known.ko === text) return known.en;
  }
  return text ?? say(`서버 오류(${status})`, `Server error (${status})`);
}

// ---- 프로젝트·팀장 고르기 ----
function real(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

/** cwd 가 dir 이거나 그 안인가(server/http.ts projectForCwd 와 같은 판정). */
function inside(dir: string, cwd: string): boolean {
  const rel = relative(dir, cwd);
  return !(rel === ".." || rel.startsWith("../") || isAbsolute(rel));
}

function projectLines(projects: ProjectSummary[]): string {
  return projects.map(p => `  ${p.name} (${p.id})  ${p.cwd}`).join("\n");
}

/** --project 값: ID 또는 이름(같은 이름이 없으면 대소문자를 가리지 않고 한 번 더). */
function findProject(projects: ProjectSummary[], query: string): ProjectSummary {
  const exact = projects.filter(p => p.id === query || p.name === query);
  const found = exact.length ? exact : projects.filter(p => p.name.toLowerCase() === query.trim().toLowerCase());
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new OwnerCommandError(say(`이름이 같은 프로젝트가 여럿입니다. --project 에 ID 를 넣어 주세요:\n${projectLines(found)}`,
    `More than one project has that name. Give its ID in --project:\n${projectLines(found)}`));
  throw new OwnerCommandError(say(`프로젝트를 찾지 못했습니다: ${query}\n프로젝트:\n${projectLines(projects)}`,
    `No such project: ${query}\nProjects:\n${projectLines(projects)}`));
}

function stateOf(deps: OwnerCommandDeps, projectId: string): Promise<ProjectState> {
  // 팀장 명단만 쓴다. 자료 본문을 읽지 않고(lite) 끝난 일은 창 묶음으로 줄인다(window).
  return read<ProjectState>(deps, `/api/projects/${seg(projectId)}/state?lite=1&window=1`);
}

/**
 * 보낼 프로젝트. --project 가 있으면 그것. 없으면 지금 폴더가 든 프로젝트 폴더(가장 깊은 것, 본사 폴더는 집 폴더라 빼고: iamceo join 과 같다),
 * 그런 폴더가 없으면 지금 폴더가 든 팀장 폴더(형제 worktree 등)의 프로젝트, 그것도 없으면 프로젝트가 하나뿐일 때 그것. 아니면 목록과 함께 묻는다.
 */
async function chooseProject(deps: OwnerCommandDeps, query: string | undefined): Promise<{ project: ProjectSummary; state: ProjectState }> {
  const projects = (await read<Bootstrap>(deps, "/api/bootstrap")).projects;
  if (query !== undefined) {
    const project = findProject(projects, query);
    return { project, state: await stateOf(deps, project.id) };
  }
  const here = real(deps.cwd);
  const hq = projects.find(p => p.isHq);
  const catchAll = hq ? real(hq.cwd) : null;
  const deepest = (candidates: { project: ProjectSummary; dir: string }[]) => {
    let best: { depth: number; projects: ProjectSummary[] } | null = null;
    for (const { project, dir } of candidates) {
      if (!dir) continue;
      const path = real(dir);
      if (path === catchAll || !inside(path, here)) continue;
      if (!best || path.length > best.depth) best = { depth: path.length, projects: [project] };
      else if (path.length === best.depth && !best.projects.includes(project)) best.projects.push(project);
    }
    return best?.projects ?? [];
  };
  const ambiguous = (found: ProjectSummary[]) => new OwnerCommandError(say(`지금 폴더(${here})가 여러 프로젝트에 걸칩니다. --project 로 골라 주세요:\n${projectLines(found)}`,
    `The current folder (${here}) belongs to more than one project. Choose one with --project:\n${projectLines(found)}`));
  const byFolder = deepest(projects.filter(p => !p.isHq).map(project => ({ project, dir: project.cwd })));
  if (byFolder.length > 1) throw ambiguous(byFolder);
  if (byFolder.length === 1) return { project: byFolder[0]!, state: await stateOf(deps, byFolder[0]!.id) };
  if (projects.length === 1) return { project: projects[0]!, state: await stateOf(deps, projects[0]!.id) };
  const states = await Promise.all(projects.map(p => stateOf(deps, p.id)));
  const byMember = deepest(projects.flatMap((project, i) => states[i]!.members.map(m => ({ project, dir: m.cwd }))));
  if (byMember.length > 1) throw ambiguous(byMember);
  if (byMember.length === 1) return { project: byMember[0]!, state: states[projects.indexOf(byMember[0]!)]! };
  throw new OwnerCommandError(say(`어느 프로젝트로 보낼지 정하지 못했습니다. 지금 폴더(${here})는 어느 프로젝트·팀장 폴더 안도 아닙니다. --project 로 골라 주세요:\n${projectLines(projects)}`,
    `Could not tell which project to send to: the current folder (${here}) is not inside any project or staff folder. Choose one with --project:\n${projectLines(projects)}`));
}

function memberLines(members: Member[]): string {
  // 0.3.0: 비서 모드의 비서는 '비서'로 보인다.
  return members.map(m => `  ${m.name} (@${m.handle}${m.kind === "worker" ? (m.role ? `, ${m.role.length > 40 ? `${m.role.slice(0, 40)}…` : m.role}` : "") : m.kind === "secretary" ? `, ${say("비서", "assistant")}` : `, ${m.kind === "root" ? say("본사 AI", "HQ AI") : members.some(x => x.kind === "secretary") ? "PM" : say("총괄", "lead")}`})`).join("\n");
}

/** --to 값: ID·핸들(@ 붙여도 된다)·이름이 꼭 맞는 팀장, 없으면 이름·핸들에 그 글자가 든 팀장. 여럿이면 후보를 보이고 실패한다. */
function findMember(members: Member[], query: string): Member {
  const wanted = query.trim().replace(/^@/, "");
  const lower = wanted.toLowerCase();
  if (!wanted) throw new OwnerCommandError(say(`--to 에 팀장 이름이나 핸들을 넣어 주세요:\n${memberLines(members)}`, `Give a staff name or handle in --to:\n${memberLines(members)}`));
  const exact = members.filter(m => m.id === wanted || m.handle === lower || m.name.toLowerCase() === lower);
  const found = exact.length ? exact : members.filter(m => m.handle.includes(lower) || m.name.toLowerCase().includes(lower));
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new OwnerCommandError(say(`'${query}' 에 맞는 팀장이 여럿입니다. 핸들로 골라 주세요(--to @핸들):\n${memberLines(found)}`,
    `More than one staff member matches '${query}'. Choose one by handle (--to @handle):\n${memberLines(found)}`));
  throw new OwnerCommandError(say(`팀장을 찾지 못했습니다: ${query}\n이 프로젝트의 팀장:\n${memberLines(members)}`,
    `No such staff member: ${query}\nStaff in this project:\n${memberLines(members)}`));
}

// ---- iamceo send ----
export async function sendCommand(args: string[], deps: OwnerCommandDeps): Promise<void> {
  refuseInsideMemberSession(deps);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: "string" }, to: { type: "string" } } });
  if (positionals.length === 0) throw new OwnerCommandError(SEND_USAGE());
  const raw = positionals.length === 1 && positionals[0] === "-" ? await deps.readStdin() : positionals.join(" ");
  const text = raw.replace(/\s+$/, "");
  if (!text.trim()) throw new OwnerCommandError(say("보낼 글이 비었습니다.", "The message is empty."));
  const { project, state } = await chooseProject(deps, values.project);
  const target = values.to === undefined ? null : findMember(state.members, values.to);
  // 앱과 같다: 팀장을 고르면 그 팀장에게 직접('[대표 직접]', 총괄에게는 서버가 알린다), 총괄을 고르면 받는 사람을 비워 총괄 대화로 보낸다.
  // 0.3.0 비서 모드: 받는 사람을 비우면 비서가 받는다. 비서를 고르면 비운 것과 같고, PM(총괄)을 고르면 PM 에게 직접(비상구) 보낸다.
  const secretaryMode = state.project?.secretary?.enabled === true;
  const worker = target?.kind === "worker" || (secretaryMode && target?.kind === "conductor") ? target : null;
  const lead = secretaryMode ? state.members.find(m => m.kind === "secretary") ?? state.members.find(m => m.kind === "conductor" || m.kind === "root") : state.members.find(m => m.kind !== "worker" && m.kind !== "secretary");
  const recipient = target?.name ?? lead?.name ?? (secretaryMode ? say("비서", "the assistant") : say("총괄", "the lead"));
  // 메시지 ID 는 여기서 정한다(앱도 보낼 때마다 ID 를 만든다). 'cli_' 머리로 앱에서 보낸 글과 기록에서 가를 수 있다.
  const id = `cli_${randomUUID().replace(/-/g, "")}`;
  let message: Message;
  try {
    message = await call<Message>(deps, `/api/projects/${seg(project.id)}/messages`, { body: { id, text, ...(worker ? { targetMemberId: worker.id } : {}) } });
  } catch (error) {
    if (error instanceof NoAnswer) throw new OwnerCommandError(say(`보냈는지 확인하지 못했습니다(서버가 답하지 않음). 메시지 ID: ${id}\n앱의 대화에서 이 글이 들어갔는지 본 뒤에 다시 보내세요.`,
      `Could not confirm that the message was sent (the server did not answer). Message ID: ${id}\nCheck the conversation in the app before sending it again.`));
    throw error;
  }
  console.log(say(`보냈습니다: ${project.name} → ${recipient}`, `Sent: ${project.name} → ${recipient}`));
  console.log(say(`메시지 ID: ${message.id}`, `Message ID: ${message.id}`));
  if (message.delivery === "held" && message.deliveryNote) console.log(say(`보류: ${message.deliveryNote}`, `On hold: ${message.deliveryNote}`));
}

// ---- iamceo inbox ----
function kindTag(decision: Decision): string {
  if (decision.kind === "tool_permission") return say("[도구 승인] ", "[Tool approval] ");
  if (decision.kind === "usage_limit") return say("[사용 한도] ", "[Usage limit] ");
  return "";
}

/** 선택지 키가 숫자인 카드는 번호를 받지 않는다(키 2 와 2번이 엇갈릴 수 있다). 키로만 고른다. */
function numbered(options: DecisionOption[]): boolean {
  return !options.some(o => /^\d+$/.test(o.k));
}

function optionLines(decision: Decision, indent: string): string[] {
  const numbers = numbered(decision.options);
  return decision.options.map((o, i) => `${indent}${numbers ? `${i + 1}. ` : ""}${o.k}  ${o.label}${o.desc ? ` — ${o.desc}` : ""}`
    + (decision.rec === o.k ? say(" (권장)", " (recommended)") : "") + (o.needsNote ? say(" (메모 필요)", " (memo needed)") : ""));
}

/** 명령줄에서 답하지 않는 카드의 안내. 보통 결재(질문)만 답한다. */
function notHere(decision: Decision): string | null {
  if (decision.kind === "tool_permission") {
    const attach = decision.memberId ? say(`, 또는 그 팀장 터미널의 승인 창(iamceo attach ${decision.memberId})`, `, or at the approval prompt in that staff member's terminal (iamceo attach ${decision.memberId})`) : "";
    return say(`도구 승인은 명령줄에서 답하지 않습니다. 앱의 결재함에서 답하세요${attach}.`, `Tool approvals are not answered from the command line. Answer it in the app's inbox${attach}.`);
  }
  if (decision.kind === "usage_limit") return say("사용 한도 알림은 명령줄에서 답하지 않습니다. 앱의 결재함에서 답하세요(이어가기·다른 모델로 바꾸기).",
    "Usage limit notices are not answered from the command line. Answer it in the app's inbox (continue, or switch to another model).");
  // 서버가 여는 다른 종류의 카드가 생겨도 명령줄은 모르는 규칙으로 답하지 않는다.
  if (decision.kind) return say("이 종류의 카드는 명령줄에서 답하지 않습니다. 앱의 결재함에서 답하세요.", "This kind of card is not answered from the command line. Answer it in the app's inbox.");
  return null;
}

function cardText(decision: Decision): string {
  const lines = [`  ${decision.id}  ${decision.who} · ${kindTag(decision)}${decision.title}`];
  const indent = "      ";
  const refused = notHere(decision);
  if (refused) return [...lines, `${indent}${refused}`].join("\n");
  const detail = decision.detail.trim() ? decision.detail.trim().split("\n") : [];
  lines.push(...detail.slice(0, DETAIL_LINES).map(line => `${indent}${line}`));
  if (detail.length > DETAIL_LINES) lines.push(`${indent}${say(`… (${detail.length - DETAIL_LINES}줄 더. 전체는 --json 또는 앱에서)`, `… (${detail.length - DETAIL_LINES} more lines; see --json or the app)`)}`);
  if (decision.options.length) lines.push(...optionLines(decision, indent));
  else lines.push(`${indent}${say("(선택지 없음: --note 로 답을 적어 주세요)", "(no options: write your answer with --note)")}`);
  return lines.join("\n");
}

function cardJson(decision: Decision, project: ProjectSummary) {
  const numbers = numbered(decision.options);
  return {
    projectId: project.id, projectName: project.name, id: decision.id, kind: decision.kind ?? "question", who: decision.who, memberId: decision.memberId,
    title: decision.title, detail: decision.detail, rec: decision.rec, createdAt: decision.createdAt, answerable: !decision.kind,
    options: decision.options.map((o, i) => ({ ...(numbers ? { n: i + 1 } : {}), key: o.k, label: o.label, ...(o.desc ? { desc: o.desc } : {}), ...(o.needsNote ? { needsNote: true } : {}) })),
    ...(decision.toolPermission ? { toolPermission: decision.toolPermission } : {}),
  };
}

export async function inboxCommand(args: string[], deps: OwnerCommandDeps): Promise<void> {
  if (args[0] === "answer") return answerCommand(args.slice(1), deps);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { project: { type: "string" }, json: { type: "boolean" } } });
  if (positionals.length) throw new OwnerCommandError(INBOX_USAGE());
  const all = (await read<Bootstrap>(deps, "/api/bootstrap")).projects;
  const projects = values.project === undefined ? all : [findProject(all, values.project)];
  // 열린 결재 수(decisionCount)는 같은 조건(status=open)으로 센 값이다. 없는 프로젝트는 묻지 않는다.
  const cards = await Promise.all(projects.map(p => values.project !== undefined || p.decisionCount > 0
    ? read<Decision[]>(deps, `/api/projects/${seg(p.id)}/decisions?status=open`) : Promise.resolve([] as Decision[])));
  if (values.json) {
    console.log(JSON.stringify({
      decisions: projects.flatMap((project, i) => cards[i]!.map(decision => cardJson(decision, project))),
      // 승인 창 앞에서 멈춘 팀장(결재 카드가 아니다). 앱의 팀 화면에서 답한다.
      blocked: projects.filter(p => p.blockedCount > 0).map(p => ({ projectId: p.id, projectName: p.name, members: p.blockedCount })),
    }, null, 2));
    return;
  }
  const blocks: string[] = [];
  projects.forEach((project, i) => {
    const open = cards[i]!;
    if (!open.length && !project.blockedCount) return;
    const lines = [say(`${project.name} (${project.id}) · 열린 결재 ${open.length}`, `${project.name} (${project.id}) · ${open.length} open`), ...open.map(cardText)];
    if (project.blockedCount) lines.push(say(`  승인 창 앞에서 멈춘 팀장 ${project.blockedCount}명: 앱의 팀 화면에서 답하세요.`,
      `  ${project.blockedCount} staff stopped at an approval prompt: answer in the app's Team screen.`));
    blocks.push(lines.join("\n"));
  });
  if (!blocks.length) {
    console.log(say("열린 결재가 없습니다.", "No open decisions."));
    return;
  }
  console.log(blocks.join("\n\n"));
  if (cards.some(open => open.some(d => !d.kind))) console.log(`\n${say(`답하기: iamceo inbox answer <카드ID> <번호|키> [--note "메모"]`, `To answer: iamceo inbox answer <cardID> <number|key> [--note "memo"]`)}`);
}

const STATUS_TEXT: Record<Decision["status"], () => string> = {
  open: () => say("열림", "open"),
  answered: () => say("답함", "answered"),
  delivered: () => say("전달됨", "delivered"),
  closed: () => say("닫힘", "closed"),
};

function pickOption(decision: Decision, raw: string): DecisionOption {
  const byKey = decision.options.find(o => o.k === raw);
  if (byKey) return byKey;
  if (numbered(decision.options) && /^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n >= 1 && n <= decision.options.length) return decision.options[n - 1]!;
  }
  const folded = decision.options.filter(o => o.k.toLowerCase() === raw.toLowerCase());
  if (folded.length === 1) return folded[0]!;
  throw new OwnerCommandError(say(`없는 선택지입니다: ${raw}\n선택지:\n${optionLines(decision, "  ").join("\n")}`,
    `No such option: ${raw}\nOptions:\n${optionLines(decision, "  ").join("\n")}`));
}

/** iamceo inbox answer <카드ID> [번호|키] [--note 메모]. 앱의 결재 답과 같은 API·같은 검사(본 판, 메모가 필요한 선택지)로 답한다. */
async function answerCommand(args: string[], deps: OwnerCommandDeps): Promise<void> {
  refuseInsideMemberSession(deps);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { note: { type: "string" } } });
  if (positionals.length < 1 || positionals.length > 2) throw new OwnerCommandError(INBOX_USAGE());
  const [id, choiceText] = positionals as [string, string | undefined];
  const note = values.note?.trim() || undefined;
  const decision = await read<Decision>(deps, `/api/decisions/${seg(id)}`);
  if (decision.status !== "open") {
    const answered = decision.choice ? decision.options.find(o => o.k === decision.choice)?.label ?? decision.choice : null;
    throw new OwnerCommandError(say(`이미 처리된 결재입니다(${STATUS_TEXT[decision.status]()}${answered ? ` · 답: ${answered}` : ""}).`,
      `This decision has already been handled (${STATUS_TEXT[decision.status]()}${answered ? ` · answer: ${answered}` : ""}).`));
  }
  const refused = notHere(decision);
  if (refused) throw new OwnerCommandError(refused);
  let option: DecisionOption | null = null;
  if (!decision.options.length) {
    if (choiceText !== undefined) throw new OwnerCommandError(say("이 결재에는 선택지가 없습니다. 답을 --note 로 적어 주세요.", "This decision has no options. Write your answer with --note."));
    if (!note) throw new OwnerCommandError(say("이 결재에는 선택지가 없습니다. 답을 --note 로 적어 주세요.", "This decision has no options. Write your answer with --note."));
  } else if (choiceText === undefined) {
    // 앱의 '메모로만 답하기'와 같다: 선택지를 고르지 않고 메모만 보낸다.
    if (!note) throw new OwnerCommandError(say(`선택지(번호나 키)나 --note 가 필요합니다.\n선택지:\n${optionLines(decision, "  ").join("\n")}`,
      `Give an option (number or key) or --note.\nOptions:\n${optionLines(decision, "  ").join("\n")}`));
  } else {
    option = pickOption(decision, choiceText);
    if (option.needsNote && !note) throw new OwnerCommandError(say(`'${option.label}' 은(는) 메모가 있어야 합니다. --note 로 적어 주세요.`, `'${option.label}' needs a memo. Write it with --note.`));
  }
  // expectedVersion: 지금 읽은 카드의 판. 그 사이 카드가 바뀌었으면 서버가 409(decision_changed)로 돌려보낸다(앱과 같다).
  const body = { choice: option?.k ?? null, ...(note ? { note } : {}), batch: false, expectedVersion: decision.updatedAt };
  try {
    await call<Decision>(deps, `/api/decisions/${seg(decision.id)}/answer`, { body });
  } catch (error) {
    if (error instanceof NoAnswer) throw new OwnerCommandError(say(`답이 들어갔는지 확인하지 못했습니다(서버가 답하지 않음). iamceo inbox 로 이 카드(${decision.id})가 아직 열려 있는지 보세요.`,
      `Could not confirm the answer (the server did not answer). Run iamceo inbox to see whether this card (${decision.id}) is still open.`));
    throw error;
  }
  console.log(say(`답했습니다: ${decision.title} → ${option?.label ?? "메모"}`, `Answered: ${decision.title} → ${option?.label ?? "memo"}`));
}
