// 0.3.4: 위젯과 실시간 표시가 읽는 한 묶음(GET /api/glance). 재는 값은 HostStatusReader 를 같이 쓰고(3초 재사용), 일 상태는 DB 에서 바로 센다.
// 잠금화면과 Apple(APNs)로 나가는 글이라 메일·경로·명령·비밀로 보이는 값을 거른다(glanceLine).
import { CLI_PROVIDERS } from "../shared/types.ts";
import type { Decision, HostStatus, Member, Project, UsageLimitWindow } from "../shared/types.ts";
import { GLANCE_DOING_MAX, GLANCE_HEADLINE_MAX, GLANCE_ITEM_LIMIT, GLANCE_NAME_MAX } from "../shared/glance.ts";
import type { Glance, GlanceHost, GlanceItem, GlanceLimit, GlanceLimits, GlanceWork } from "../shared/glance.ts";
import type { HostStatusReader } from "./host-status.ts";
import { isPushApproval } from "./push/events.ts";
import { hideAccessCode } from "./said-secrets.ts";
import { MASK, redactSecrets } from "./secret-mask.ts";
import type { Store } from "./store.ts";
import { shownLimits } from "./usage.ts";

const JWT = /\beyJ[\w-]{5,}(?:\.[\w-]+)*/g;
/** 결재 카드의 가리기(secret-mask.ts)는 이름만 key 인 값을 두지만, 잠금화면에서는 가린다. 쌍점 뒤는 숫자가 섞인 값만(보통 글을 남긴다). */
const KEY_VALUE = /((?:\b[\w.-]*(?:key|pass|pwd?|sig(?:nature)?)|비밀번호|암호|토큰|열쇠|키)["']?\s*(?:=\s*|:\s*(?=["']?[!-~]*\d)))("[^"\n]+"|'[^'\n]+'|[!-%(-+\--:<-{}~]{3,})/gi;
/** 셸의 명령 줄(`$ git push`). `$ 20` 처럼 숫자가 오면 돈이다. */
const COMMAND_ROW = /^(?:[-*+>]\s+)*[$%❯➜]\s+[^\s\d]/;

/** 화면에 보일 한 줄로. 비밀을 먼저 가리고 메일·경로·명령을 줄인 뒤 자른다. */
export function glanceLine(text: string | null | undefined, max: number): string {
  if (!text) return "";
  // JWT 는 긴 조각 규칙이 가운데만 가리기 전에 통째로 가린다.
  // 자른 자리에 걸친 값은 모양이 달라져 지나치므로 가린 뒤에 자른다.
  let line = hideAccessCode(redactSecrets(text.slice(0, 20_000).replace(JWT, MASK))).slice(0, 2_000)
    .replace(KEY_VALUE, (_all, name: string, value: string) => name + (/^["']/.test(value) ? value[0] + MASK + value[0] : MASK))
    .replace(/```[\s\S]*?(?:```|$)/g, "\n");
  line = line.split(/\r?\n/).map(row => row.trim()).find(row => /[\p{L}\p{N}]/u.test(row) && !COMMAND_ROW.test(row)) ?? "";
  line = line
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    // 빈칸이 든 코드 조각은 명령으로 본다. 이름 하나(`main`)는 남긴다.
    .replace(/`([^`]*)`/g, (_all, code: string) => /\s/.test(code.trim()) ? "…" : code)
    .replace(/(?<=[\s:(])\$\s+[^\s\d].*$/, "…")
    // 앞을 보는 조건은 띄어쓰기 없는 긴 글에서 자리마다 다시 훑지 않게 한다.
    .replace(/(?<![\p{L}\p{N}_.!#$%&*+/=?^{|}~-])[\p{L}\p{N}_.!#$%&*+/=?^{|}~-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu, "…")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/([^\s/?#"'<>)]*)[^\s"'<>)]*/gi, (_all, host: string) => host.split("@").at(-1) || "…")
    // 폴더 이름에 빈칸이 있어도 마지막 이름만 남긴다. 뒤따르는 글에 `/` 가 있으면 거기까지 지워질 수 있다(새는 것보다 낫다).
    .replace(/(?<![\p{L}\p{N}_/.~])(?:~|\/(?:Users|home|Volumes|private|var|tmp|opt|Library|Applications))\/(?:[^/"'`()<>,;:]*[^/\s"'`()<>,;:]\/)+/gu, "~/")
    // 홈 폴더의 사용자 이름을 지우고, 두 마디가 넘는 경로는 마지막 이름만 남긴다.
    .replace(/\/(?:Users|home)\/[^\s/"'`]+/g, "~")
    .replace(/(?<![\p{L}\p{N}_/.])(?:~|\.{1,2})?\/(?:[^/\s"'`()<>,;:]+\/)+([^/\s"'`()<>,;:]*)/gu, (_all, last: string) => last || "…")
    .replace(/(?<![\p{L}\p{N}_/.~])~\/([^\s/"'`]+)/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_/.])(?:[\w@.-]+\/)+([\w@-][\w@.-]*\.[A-Za-z0-9]{1,8})(?![\w/])/gu, "$1")
    .replace(/^(?:#{1,6}|[-*+>]|\d+[.)])\s+/, "")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ").trim();
  return clip(line, max);
}
function clip(line: string, max: number): string {
  const chars = [...line];
  return chars.length <= max ? line : chars.slice(0, max - 1).join("").trimEnd() + "…";
}
/** 직원·프로젝트 이름은 앱에 보이는 그대로 둔다(줄바꿈과 길이만 맞춘다). */
function glanceName(name: string): string { return clip(name.replace(/\s+/g, " ").trim(), GLANCE_NAME_MAX); }

function later(a: string | null | undefined, b: string | null | undefined): string | null {
  return !a ? b ?? null : !b || a >= b ? a : b;
}
/** 새것 먼저. 때를 모르는 것은 뒤로. */
function newestFirst(a: GlanceItem, b: GlanceItem): number {
  return (b.since ?? "").localeCompare(a.since ?? "") || a.id.localeCompare(b.id);
}

/** 0.5.1: 시킨 일로 센 것(flows/request-tasks.ts glanceTasks). left 남은 일 수, byMember 직원이 지금 하는 일의 이름, counted 남은 일로 센 것을 지금 하고 있는 직원 → 그 일(요청)의 id. 둘이 한 일을 함께 할 수 있다. */
export interface GlanceTasks { left: number; byMember: ReadonlyMap<string, string>; counted: ReadonlyMap<string, string> }
export interface GlanceWorkSource { projects: readonly Project[]; members: readonly Member[]; decisions: readonly Decision[]; tasks?: GlanceTasks }
/** 실시간 표시에 보이는 줄 수. 남은 일 수(more)는 이 줄에 없는 것이다. */
const SHOWN_ROWS = 2;
/**
 * 일 상태와, 답할 것의 열쇠 전부(보내기가 '새 결재'를 알아보는 데 쓴다). 결재는 그 ID, 승인은 `member:<직원 ID>`:
 * 승인 창이 조금 뒤 카드로 바뀌어도 같은 승인이라 두 번 알리지 않는다.
 */
export interface GlanceWorkRead { work: GlanceWork; waitingIds: string[] }

export function summarizeWork({ projects, members, decisions, tasks }: GlanceWorkSource): GlanceWorkRead {
  const projectNames = new Map(projects.map(project => [project.id, glanceName(project.name)]));
  const active = members.filter(member => projectNames.has(member.projectId));
  const open = decisions.filter(decision => decision.status === "open" && projectNames.has(decision.projectId));
  const names = new Map(active.map(member => [member.id, member.name]));
  /** 사이트 로그인은 누가 요청했는지 보이지 않는다. 카드를 전한 비서의 이름을 적는다. */
  const secretaries = new Map(active.filter(member => member.kind === "secretary").map(member => [member.projectId, member.name]));
  const item = (id: string, name: string, projectId: string, doing: string, state: GlanceItem["state"], since: string | null): GlanceItem =>
    ({ id, name: glanceName(name), project: projectNames.get(projectId)!, doing: glanceLine(doing, GLANCE_DOING_MAX), state, since });

  // 도구 승인 카드가 올라온 직원은 승인 창 앞이기도 하다: 카드로 한 번만 센다.
  const carded = new Set(open.filter(decision => decision.kind === "tool_permission" && decision.memberId).map(decision => decision.memberId!));
  const shown = new Set<string>();
  const waitingIds = new Set<string>();
  const waiting = open.map(decision => {
    waitingIds.add(decision.kind === "tool_permission" && decision.memberId ? `member:${decision.memberId}` : decision.id);
    for (const id of [decision.memberId, ...(decision.usageLimit?.memberIds ?? [])]) if (id) shown.add(id);
    // 도구 승인 카드의 제목에는 명령·경로가 들어 있다. 하는 일의 종류만 싣는다.
    const doing = decision.kind === "tool_permission" ? decision.toolPermission?.action ?? "" : decision.title;
    const who = decision.siteLogin ? secretaries.get(decision.projectId) ?? decision.siteLogin.domain : decision.githubConnect ? secretaries.get(decision.projectId) ?? "GitHub" : (decision.memberId && names.get(decision.memberId)) || decision.who;
    return item(decision.id, who, decision.projectId, doing, "waiting", decision.createdAt);
  });
  const blocked: GlanceItem[] = [], working: GlanceItem[] = [];
  let blockedCount = 0, workingCount = 0, resting = 0;
  for (const member of active) {
    if (isPushApproval(member)) {
      if (carded.has(member.id)) continue;
      shown.add(member.id);
      waitingIds.add(`member:${member.id}`);
      waiting.push(item(member.id, member.name, member.projectId, member.now, "waiting", member.lastActiveAt));
    } else if (member.status === "blocked" || member.status === "error") {
      blockedCount++;
      blocked.push(item(member.id, member.name, member.projectId, member.now, "blocked", member.lastActiveAt));
    } else if (member.status === "working" || (member.status === "idle" && member.subagents > 0)) {
      workingCount++;
      const run = member.executionState;
      working.push(item(member.id, member.name, member.projectId, tasks?.byMember.get(member.id) ?? member.now, "working", run && !run.endedAt ? run.startedAt ?? run.inputReceivedAt : null));
    } else if (member.status === "idle") resting++;
  }

  const moved = new Map<string, string | null>();
  for (const project of projects) moved.set(project.id, project.nowAt);
  for (const member of active) moved.set(member.projectId, later(moved.get(member.projectId), later(member.nowAt, member.lastActiveAt)));
  const headline = [...projects].sort((a, b) => (moved.get(b.id) ?? "").localeCompare(moved.get(a.id) ?? ""))
    .map(project => glanceLine(project.now, GLANCE_HEADLINE_MAX)).find(line => line) ?? null;

  const rest = (items: GlanceItem[]) => items.filter(one => !shown.has(one.id)).sort(newestFirst);
  const items = [...waiting.slice().sort(newestFirst), ...rest(blocked), ...rest(working)].slice(0, GLANCE_ITEM_LIMIT);
  // 줄은 직원이고 남은 것은 일이다: 한 일을 함께 하는 두 줄은 하나로 뺀다.
  const more = tasks ? tasks.left - new Set(items.slice(0, SHOWN_ROWS).flatMap(one => one.state === "working" ? tasks.counted.get(one.id) ?? [] : [])).size : 0;
  return {
    work: { working: workingCount, waiting: waiting.length, blocked: blockedCount, resting, headline, items, ...(more > 0 ? { more } : {}) },
    waitingIds: [...waitingIds].sort(),
  };
}

export function glanceHost(status: HostStatus): GlanceHost {
  return {
    name: glanceName(status.hostName), cpuPct: status.cpu.usagePct,
    memUsedBytes: status.memory.usedBytes, memTotalBytes: status.memory.totalBytes, memPressure: status.memory.pressure,
    diskFreeBytes: status.disk?.freeBytes ?? null, diskTotalBytes: status.disk?.totalBytes ?? null,
    battery: status.battery ? { percent: status.battery.percent, charging: status.battery.charging } : null,
  };
}

/** 어느 칸의 창인가. Gemini 는 길이를 알려 주지 않아 묶음 ID 로 안다(gemini-quota.ts). 다른 회사 모델(3p-*)·Argon·모르는 묶음은 뺀다. */
function limitSlot({ provider, window, windowMinutes }: UsageLimitWindow): "five" | "week" | null {
  if (provider === "gemini") return window === "gemini-5h" ? "five" : window === "gemini-weekly" ? "week" : null;
  return windowMinutes === 300 ? "five" : windowMinutes === 10_080 ? "week" : null;
}
/**
 * 서버가 모아 둔 계정 한도에서 CLI·창마다 가장 많이 쓴 것 하나(앱의 HostStatusText.keyWindows 와 같은 규칙). 무엇을 보일지는 shownLimits 가 정한다.
 * 초기화된 창은 지난 resetsAt 그대로 싣는다(앱이 '초기화됨'으로 보인다. 빼면 '그 한도가 없는 계정'으로 보인다). 아직 지금 것인 창이 있으면 그것이 먼저다.
 */
export function glanceLimits({ observedAt, limits, accounts }: Pick<HostStatus, "observedAt" | "limits" | "accounts">): GlanceLimits[] {
  const now = Date.parse(observedAt);
  const fresh = shownLimits(limits, now);
  return CLI_PROVIDERS.flatMap(cli => {
    if (accounts.some(account => account.cli === cli && account.loggedIn === false)) return [];
    const fullest = (slot: "five" | "week"): GlanceLimit | null => {
      const over = (one: UsageLimitWindow) => one.resetsAt !== null && Date.parse(one.resetsAt) <= now;
      const top = fresh.filter(one => one.provider === cli && limitSlot(one) === slot)
        .sort((a, b) => Number(over(a)) - Number(over(b)) || b.usedPct - a.usedPct || a.window.length - b.window.length)[0];
      return top ? { usedPct: top.usedPct, resetsAt: top.resetsAt, observedAt: top.observedAt } : null;
    };
    const five = fullest("five"), week = fullest("week");
    return five || week ? [{ cli, five, week }] : [];
  });
}

export class GlanceReader {
  constructor(private readonly store: Pick<Store, "listProjects" | "listAllMembers" | "listOpenDecisions">, private readonly host: Pick<HostStatusReader, "read">,
    private readonly limits: (now: number) => UsageLimitWindow[], private readonly tasks?: (projects: readonly Project[]) => GlanceTasks | undefined) {}

  /** 일 상태만. 외부 명령을 돌리지 않는다. */
  work(): GlanceWorkRead {
    const projects = this.store.listProjects();
    return summarizeWork({ projects, members: this.store.listAllMembers(), decisions: projects.flatMap(project => this.store.listOpenDecisions(project.id)), tasks: this.tasks?.(projects) });
  }
  /** observedAt 은 재는 값을 읽은 때다(3초까지 묵을 수 있다). */
  async read(): Promise<Glance> {
    const status = await this.host.read();
    return { observedAt: status.observedAt, host: glanceHost(status), work: this.work().work, 
      limits: glanceLimits({ observedAt: status.observedAt, accounts: status.accounts, limits: this.limits(Date.parse(status.observedAt)) }) };
  }
}
