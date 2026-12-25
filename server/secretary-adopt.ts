// 0.4.0 옛 기본 모드 없애기: 비서 없이 쓰던 프로젝트를 비서와 일하는 프로젝트로 옮긴다. 대표가 할 일은 없다.
//
// 프로젝트 하나가 거래 하나다. 도중에 무엇이든 실패하면 그 프로젝트만 통째로 되돌아가 예전처럼 총괄이 답하고, 다음 기회(다음 대표 글, 30초 점검,
// 다음 기동)에 다시 한다. 서버는 어떤 경우에도 뜬다. 여기서는 DB 만 고친다: 세션을 띄우지 않고, AI CLI 나 네트워크를 쓰지 않는다.
//
// 문지기 SECRETARY_ALWAYS 가 꺼져 있으면 아무것도 하지 않는다.
import { chmodSync, existsSync, linkSync, lstatSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { textRef } from "../shared/server-text.ts";
import type { Attachment, CliProvider, Member, Project } from "../shared/types.ts";
import { formatSystem } from "./delivery-text.ts";
import { openers } from "./openers.ts";
import { attachmentsFor, inboxDir, lostAttachments, ownerMessageText } from "./owner-delivery.ts";
import { PROJECT_FLOW_KEY } from "./project-flow.ts";
import { noteReturnedMemory, noteSecretaryModeChange } from "./project-rules.ts";
import { spokenNow } from "./schedule-consent.ts";
import { secretaryBook } from "./secretary-book.ts";
import { ADOPTION_KEY, adoptionOf, receivedOwnerWords, saveSetting, settingObject, type SecretaryAdoption } from "./secretary-carry.ts";
import { chooseSecretaryAi, decideSecretaryIntro, readSecretaryAiTrace, secretaryIntroDecided } from "./secretary-setup.ts";
import { ApiError, type Store } from "./store.ts";
import { SECRETARY_NAMES } from "./text.ts";

/** 모든 프로젝트가 비서와 일하는가. 켜면 전환이 돌고 능력 값 secretaryAlways 가 참이 되며 끄기 요청을 거절한다. */
export const SECRETARY_ALWAYS: boolean = true;

const FAILED_KEY = "secretaryAdoptionFailed";
const DAY_MS = 86_400_000;
/** 새 소식이 이보다 오래 없던 소식 묶음은 전환할 때 전하지 않고 닫는다. */
const OLD_NEWS_MS = DAY_MS;
/** 전환 앞의 사본을 지키는 동안. */
export const BACKUP_KEEP_DAYS = 90;

export interface AdoptPort {
  store: Store;
  /** 데이터 폴더. 줄 선 글의 첨부를 비서의 폴더로 복제한다. */
  home: string;
  now?: () => number;
  /** 시험용: 문지기를 켠 것으로 본다. */
  always?: boolean;
  /** 시험용: 걸음(1~9)을 마칠 때마다 부른다. 던지면 그 자리에서 끊긴다. */
  step?: (step: number, projectId: string) => void;
}
export interface AdoptFailure {
  count: number;
  at: string;
  error: string;
  /** 그때 만들어 둔 전환 앞의 사본. 다시 할 때 그대로 쓴다. 사본을 만들지 못해 실패했으면 없다. */
  backup?: string;
}
export interface AdoptSummary {
  adopted: string[];
  failed: { projectId: string; error: string }[];
  /** 사본을 만들지 못해 이번 기동에서는 아무 프로젝트도 바꾸지 않았다. 그 프로젝트는 모두 failed 에도 들어 있다. */
  backupError?: string;
}

const always = (port: AdoptPort): boolean => port.always ?? SECRETARY_ALWAYS;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** 대표가 비서를 끄려 한다(옛 앱). 문지기가 켜졌으면 거절한다. */
export function refuseSecretaryOff(enabled: boolean, on = SECRETARY_ALWAYS): void {
  if (on && !enabled) throw new ApiError(409, ERROR_CODES.secretary_always_on.ko, "secretary_always_on");
}

/** 아직 비서와 일하지 않는, 옮겨야 할 프로젝트인가. 본사와 보관한 프로젝트는 아니다. */
function needsAdoption(store: Store, project: Project): boolean {
  if (project.isHq || project.archived || store.getConductor(project.id)?.kind === "root") return false;
  // 처음부터 비서와 일하는 새 프로젝트의 비서는 첫 글이나 시작 단추가 띄운다.
  return !store.secretaryModeOn(project.id) || !store.getSecretary(project.id) && adoptionOf(store, project.id)?.via !== "create";
}

/** 아직 옮기지 못한 프로젝트. 다시 해 볼 곳은 실패 기록이 아니라 이것으로 정한다: 디스크가 가득 차면 기록도 남지 않는다. */
export function waitingAdoption(store: Store, on = SECRETARY_ALWAYS): string[] {
  return on ? store.listProjects().filter(project => needsAdoption(store, project)).map(project => project.id) : [];
}

/**
 * 서버가 뜰 때 한 번: 보관하지 않은 프로젝트를 모두 옮긴다. new Store 뒤, 복구와 손님 받기보다 앞에 부른다. 던지지 않는다.
 * since 는 openDb 를 부르기 바로 앞의 시각이다: 그 뒤에 생긴 이주 전 사본을 이번 전환의 사본으로 삼는다.
 */
export function adoptAll(port: AdoptPort & { dbPath: string; since: number }): AdoptSummary {
  const summary: AdoptSummary = { adopted: [], failed: [] };
  if (!always(port)) return summary;
  const { store } = port, now = port.now?.() ?? Date.now();
  let projects: string[] = [];
  /** 손대지 못한 나머지 프로젝트도 까닭과 함께 실패로 남긴다. */
  const failRest = (error: string) => {
    for (const projectId of projects) {
      if (summary.adopted.includes(projectId) || summary.failed.some(f => f.projectId === projectId)) continue;
      summary.failed.push({ projectId, error });
      noteFailure(store, projectId, error, now);
    }
  };
  try {
    projects = waitingAdoption(store, true);
    pruneAdoptionBackups(port.dbPath, now);
    pruneRecords(store);
    // 옮길 것이 하나도 없는 서버(새로 만든 서버, 모두 비서와 일하던 서버)에는 안내 카드가 뜰 일이 없다. 앞 기동이 전환 도중에 꺼졌으면 그 기록이 답한다.
    if (!projects.length) { settleIntro(store); return summary; }
    let backup: string | null;
    try { backup = keepBackup(store, port.dbPath, port.since, now, retryBackup(store, port.dbPath, projects)); }
    catch (e) {
      console.warn(`[비서 전환] DB 사본을 만들지 못해 이번에는 바꾸지 않습니다:`, message(e));
      failRest(message(e));
      return { ...summary, backupError: message(e) };
    }
    for (const projectId of projects) {
      const error = tryAdopt(port, projectId, "upgrade", backup);
      if (error === null) summary.adopted.push(projectId);
      else summary.failed.push({ projectId, error });
    }
    settleIntro(store);
    console.info(`[비서 전환] 전환 ${summary.adopted.length}개, 실패 ${summary.failed.length}개`);
  } catch (e) {
    console.error("[비서 전환] 전환을 마치지 못했습니다:", message(e));
    failRest(message(e));
  }
  return summary;
}

/**
 * 안내 카드를 띄울지 정한다. 카드는 '지난 대화는 그대로'라고 말하므로 지난 대화가 있는(첫 인사를 남긴) 프로젝트를 옮겼을 때만 띄운다.
 * 이번에 옮긴 것이 아니라 저장된 전환 기록 전체를 본다: 몇 곳을 옮기다 꺼진 서버도 다음 기동에 정할 수 있게.
 * 그런 프로젝트가 아직 없고 옮기지 못한 곳이 남았으면 정하지 않고 다음으로 미룬다.
 */
function settleIntro(store: Store): void {
  if (secretaryIntroDecided(store)) return;
  const met = Object.values(settingObject(store, ADOPTION_KEY)).some(value => { const record = value as Partial<SecretaryAdoption> | null; return record?.via === "upgrade" && !!record.greetingId; });
  if (met) decideSecretaryIntro(store, !secretarySeen(store));
  else if (!waitingAdoption(store, true).length) decideSecretaryIntro(store, false);
}

/**
 * 떠 있는 서버에서: 보관함에서 꺼낼 때(unarchive), 앞에서 실패한 것을 다시 해 볼 때(upgrade). 던지지 않는다. 옮길 것이 없거나 옮긴 프로젝트를 준다.
 * 다시 할 때는 그 프로젝트를 위해 앞에서 만든 사본을 쓴다. 보관함에서 꺼낼 때는 앞서 지켜 둔 사본에 그 프로젝트의 보관하던 모습이 그대로 있어 그것을 적는다.
 * 그런 사본이 없는 프로젝트가 여럿이어도 새 사본은 하나만 만들고, 만들지 못하면 그것들은 이번에 해 보지 않는다(사본 하나가 DB 만큼 디스크를 쓴다).
 * 거래 안에서 부르지 않는다(사본을 만들 수 없다).
 */
export function adoptSome(port: AdoptPort & { dbPath: string }, projectIds: readonly string[], via: "upgrade" | "unarchive"): string[] {
  if (!always(port)) return [];
  const { store } = port, now = port.now?.() ?? Date.now(), done: string[] = [];
  let made: { name: string | null } | { error: string } | null = null;
  const shared = () => {
    if (made) return made;
    try { made = { name: keepBackup(store, port.dbPath, now, now, null) }; }
    catch (e) { made = { error: message(e) }; }
    return made;
  };
  for (const projectId of projectIds) {
    const project = store.getProject(projectId);
    if (!project || !needsAdoption(store, project)) { done.push(projectId); continue; }
    const before = retryBackup(store, port.dbPath, [projectId]) ?? (via === "unarchive" ? keptBackup(port.dbPath) : null);
    const backup = before ? { name: before } : shared();
    if ("error" in backup) { noteFailure(store, projectId, backup.error, now); continue; }
    if (tryAdopt(port, projectId, via, backup.name) === null) done.push(projectId);
  }
  if (via === "upgrade") settleIntro(store);
  return done;
}
/** 프로젝트 하나만(adoptSome). 옮길 것이 없거나 옮겼으면 true. */
export const adoptOne = (port: AdoptPort & { dbPath: string }, projectId: string, via: "upgrade" | "unarchive"): boolean => adoptSome(port, [projectId], via).includes(projectId);

/**
 * 새 프로젝트를 만든 바로 뒤: 처음부터 비서와 일한다. 옮길 것이 없으므로 사본도 첫 인사도 없고, 새 프로젝트의 처음 값(브리핑, 제안, 커밋)도 건드리지 않는다.
 * 비서의 AI 는 만드는 화면에서 고른 것, 고르지 않았으면(옛 앱, 본사 AI) 총괄의 것으로 적어 둔다. 던지지 않는다: 못 했으면 30초 점검이 옛 프로젝트처럼 옮긴다.
 */
export function adoptNew(port: AdoptPort, projectId: string, picked?: CliProvider): void {
  if (!always(port)) return;
  const { store } = port;
  try {
    store.transaction(() => {
      if (!needsAdoption(store, store.requireProject(projectId))) return;
      if (!store.secretaryModeOn(projectId)) store.setSecretaryMode(projectId, { enabled: true, cli: picked ?? chooseSecretaryAi(readSecretaryAiTrace(store, projectId)) });
      const record: SecretaryAdoption = { at: new Date(port.now?.() ?? Date.now()).toISOString(), via: "create", before: null, leadId: null, carried: [], carriedDecisions: [], greetingId: null, backup: null };
      saveSetting(store, ADOPTION_KEY, { ...settingObject(store, ADOPTION_KEY), [projectId]: record });
    }, "immediate");
  } catch (e) { console.warn(`[비서 전환] ${projectId}: 새 프로젝트를 비서와 시작하지 못했습니다. 뒤에 다시 합니다:`, message(e)); }
}

/** 이 서버에서 전환 말고 다른 길로 비서를 써 봤는가: 켜 둔 프로젝트가 있거나, 비서가 (전환 앞에) 세션을 연 적이 있다. */
function secretarySeen(store: Store): boolean {
  const modes = settingObject(store, "secretaryMode"), adopted = settingObject(store, ADOPTION_KEY);
  if (Object.values(adopted).some(record => (record as Partial<SecretaryAdoption> | null)?.usedBefore)) return true;
  if (Object.entries(modes).some(([id, mode]) => (mode as { enabled?: unknown } | null)?.enabled === true && !adopted[id])) return true;
  return store.db.query<{ project_id: string }, []>(`SELECT DISTINCT m.project_id FROM members m WHERE m.kind = 'secretary'
    AND (m.session_id IS NOT NULL OR EXISTS (SELECT 1 FROM member_session_history h WHERE h.member_id = m.id AND h.session_id IS NOT NULL))`).all().some(r => !adopted[r.project_id]);
}

function tryAdopt(port: AdoptPort, projectId: string, via: SecretaryAdoption["via"], backup: string | null): string | null {
  const { store } = port;
  // 되돌려진 거래가 만든 비서의 첨부 폴더는 아무도 쓰지 않는다. 전부터 있던 비서의 폴더에 남은 복제는 다음에 그대로 쓴다.
  const made: string[] = [];
  try {
    store.transaction(() => adopt(port, projectId, via, backup, made), "immediate");
    clearFailure(store, projectId);
    return null;
  } catch (e) {
    for (const id of made) try { rmSync(inboxDir(port.home, id), { recursive: true, force: true }); } catch { /* 남아도 해가 없다. */ }
    const error = message(e);
    console.warn(`[비서 전환] ${projectId}: 바꾸지 못했습니다. 지금처럼 총괄이 답하고 뒤에 다시 합니다:`, error);
    noteFailure(store, projectId, error, port.now?.() ?? Date.now(), backup);
    return error;
  }
}

/** 전환 한 번(거래 안). 두 번 부르거나 겹쳐 불러도 두 번째는 할 일이 없다. */
function adopt(port: AdoptPort, projectId: string, via: SecretaryAdoption["via"], backup: string | null, made: string[]): void {
  const { store } = port, step = (n: number) => port.step?.(n, projectId);
  const project = store.requireProject(projectId);
  if (!needsAdoption(store, project)) return;
  // 이미 비서와 일하기로 한 프로젝트(실행을 켜지 않아 비서가 아직 없다)는 자리만 만든다. 다른 것은 바꾸지 않는다.
  if (store.secretaryModeOn(projectId)) { seat(store, project, store.getSecretaryMode(projectId).cli, made); return; }

  const at = new Date(port.now?.() ?? Date.now()).toISOString();
  const lead = store.getConductor(projectId), before = (settingObject(store, "secretaryMode")[projectId] ?? null) as Record<string, unknown> | null;
  // 1. 총괄이 이미 받은 대표 글과 총괄이 올린 결재. 이것은 총괄이 끝까지 답한다.
  const received = lead ? receivedOwnerWords(store, lead.id, Date.parse(at)) : { messages: [], decisions: [] };
  const legacyLead = !!lead && lead.backend !== null && lead.backend !== "core" && !!(lead.sessionId || lead.paneId);
  step(1);

  // 2. 비서와 그 AI. DB 의 흔적만 본다.
  // 껐는데 미처 잠들지 못한 비서면 지금 AI 그대로 둔다: 그 터미널이 살아 있을 수 있고, 여기서 AI 를 바꾸면 남은 터미널 때문에 새 세션이 뜨지 못한다.
  const existing = store.getSecretary(projectId), awake = !!existing?.paneId && existing.status !== "asleep" && existing.status !== "offline";
  const trace = readSecretaryAiTrace(store, projectId), cli = awake ? existing!.cli : chooseSecretaryAi(trace);
  step(2);

  // 3. 설정. 저장된 모델·생각 깊이는 같은 AI 의 것일 때만 남긴다. 비서의 모습은 고른 적이 없을 때만 하나 준다(setSecretaryMode).
  store.setSecretaryMode(projectId, { enabled: true, cli, ...(before && before.cli !== cli ? { model: null, effort: null } : {}) });
  step(3);

  // 4. 전에 쓰던 비서면 그 세션으로 돌아온다: 꺼 둔 동안의 대화를 다음 봉투에 다시 이어받게 한다. 없으면 자리만 만든다(세션은 첫 글 때 뜬다).
  let secretary: Member;
  if (existing) {
    forgetHandover(store, existing.id);
    secretary = existing.cli === cli ? existing : turnTo(store, existing, cli);
  } else secretary = seat(store, project, cli, made);
  step(4);

  // 5. 총괄 앞에 줄만 서 있던 대표 글. 보고·결재 답·할 일·시스템 글은 번호와 차례까지 그대로 둔다.
  const moved = new Set(lead ? moveQueued(port, lead, secretary) : []);
  step(5);

  // 꺼 둔 동안 남아 있던 지난 소식은 새 소식처럼 전하지 않는다.
  closeOldNews(store, projectId, Date.parse(at));

  // 6. 처음 값. 대표가 이미 고른 칸은 두고, 말없이 켜지면 놀랄 것만 끈다. 아래의 안내가 이 값(커밋)을 읽는다.
  const flows = settingObject(store, PROJECT_FLOW_KEY), flow = flows[projectId] && typeof flows[projectId] === "object" ? flows[projectId] as Record<string, unknown> : {};
  saveSetting(store, PROJECT_FLOW_KEY, { ...flows, [projectId]: { briefing: false, suggestions: false, commitWithoutAsking: false, ...flow } });
  openers(store).skipPassed(projectId);
  step(6);

  // 7. 안내. 아무도 깨우지 않는다.
  noteSecretaryModeChange(store, projectId, true);
  if (lead && (lead.origin === "manual" || lead.sessionId || lead.paneId)) store.enqueue({ projectId, memberId: lead.id, kind: "system", text: LEAD_NOTICE, wake: false });
  step(7);

  // 8. 첫 인사. 지난 대화가 없는 프로젝트에는 남기지 않는다(처음 쓰는 사람의 화면이 그대로 나온다).
  const greetingId = greet(store, secretary, { lead: !!lead, legacy: legacyLead && !(lead.backend === "headless" && lead.cli === "claude"), again: !!existing, stopped: !store.requireProject(projectId).runnerEnabled, via });
  step(8);

  // 9. 기록.
  const record: SecretaryAdoption = { at, via, before, leadId: lead?.id ?? null, ...(legacyLead ? { legacyLead } : {}), ...(trace.talked ? { usedBefore: true as const } : {}),
    // 넣지 못하고 돌아온 글은 받은 글처럼 보이지만 방금 비서에게 옮겼다.
    carried: received.messages.filter(id => !moved.has(id)), carriedDecisions: received.decisions, greetingId, backup };
  saveSetting(store, ADOPTION_KEY, { ...settingObject(store, ADOPTION_KEY), [projectId]: record });
  step(9);
}

const LEAD_NOTICE = formatSystem("이제 대표는 비서와 대화하고, 너는 PM 으로 일을 나눈다. 하던 일은 이어서 한다. 대표가 전에 직접 맡겨 아직 끝나지 않은 일은, 끝나거나 막히면 request_id 없이 owner_notify 로 남긴다.");

/** 비서의 자리만 만든다. 편입만 한 프로젝트의 표시(runner_by_adopt)는 지우지 않는다: 대표가 시작한 것이 아니다. */
function seat(store: Store, project: Project, cli: CliProvider, made: string[]): Member {
  const lang = store.reportLang();
  let handle = "secretary";
  for (let n = 2; store.findMember(project.id, handle); n++) handle = `secretary-${n}`;
  const secretary = store.createMember({ projectId: project.id, kind: "secretary", handle, name: store.freeSecretaryName(project.id, project.name, lang), role: SECRETARY_NAMES[lang].role, cli, origin: "runner", status: "idle" });
  made.push(secretary.id);
  return secretary;
}

/** 재운 비서의 AI 를 바꾼다. 앞 세션은 보관하고, 그 AI 로 쓰던 세션이 있으면 이어 간다(Orchestrator.setSecretaryMode 와 같다. 세션 기록이 없으면 띄울 때 새로 연다). */
function turnTo(store: Store, secretary: Member, cli: CliProvider): Member {
  const previous = store.previousSessionFor(secretary.id, cli);
  store.archiveAndRotateSession(secretary.id, cli, "provider_switch");
  const turned = store.patchMember(secretary.id, { modelOverride: null, effortOverride: null, ...(previous ? { sessionId: previous } : {}) });
  if (previous) noteReturnedMemory(store, secretary.id);
  return turned;
}

/** 이어받기를 다시 싣게 표시를 지운다(SecretaryTurns.resetSecretaryHandover 와 같은 일. 그쪽의 기억은 서버가 뜰 때 비어 있다). */
function forgetHandover(store: Store, memberId: string): void {
  let state: ReturnType<Store["getContextState"]> = null;
  // 문맥 기록이 깨진 비서도 돌아온다: 그 세션은 다시 열 때 새로 잰다.
  try { state = store.getContextState(memberId); } catch { return; }
  if (!state?.baseline?.secretaryHandover) return;
  const { secretaryHandover: _done, ...baseline } = state.baseline;
  store.saveContextState({ ...state, baseline });
}

/** 옮긴 대표 글의 번호를 준다. */
function moveQueued(port: AdoptPort, lead: Member, secretary: Member): string[] {
  const { store } = port;
  const copied = (attachments: Attachment[]): Attachment[] => {
    // 비서의 폴더를 만들지 못해도 글은 옮긴다. 첨부는 원래 자리의 것을 알려 준다.
    try { return attachmentsFor(port.home, secretary, attachments); }
    catch (e) { console.warn("[비서 전환] 첨부를 비서의 폴더로 복제하지 못했습니다:", message(e)); return attachments; }
  };
  return store.reassignPending(lead.id, d => {
    const id = d.refId!, given = copied(store.requireMessage(id).attachments);
    // 받는 이가 총괄로 적힌 글도 이제 비서에게 한 말이다. 그대로 두면 전달 확인이 받는 이가 다르다며 거절한다.
    store.db.query("UPDATE messages SET target_member_id = NULL, target_name = NULL, channel = NULL WHERE id = ?").run(id);
    store.setMessageDelivery(id, "queued");
    return { projectId: d.projectId, memberId: secretary.id, kind: "user_message", refType: "message", refId: id, wake: d.wake, urgent: d.urgent,
      text: ownerMessageText(store, port.home, secretary, store.requireMessage(id), false, given) + lostAttachments(given) };
  }, d => d.kind === "user_message" && d.refType === "message" && !!d.refId && store.getMessage(d.refId)?.projectId === d.projectId).map(d => d.refId!);
}

/** 첫 인사 글을 남기고 그 번호를 준다. 푸시는 가지 않는다(push/events.ts 가 이 코드를 거른다). */
function greet(store: Store, secretary: Member, who: { lead: boolean; legacy: boolean; again: boolean; stopped: boolean; via: SecretaryAdoption["via"] }): string | null {
  const { projectId } = secretary;
  if (!store.db.query("SELECT 1 FROM messages WHERE project_id = ? LIMIT 1").get(projectId)) return null;
  const count = store.listOpenDecisions(projectId).filter(d => d.kind !== "usage_limit" && d.kind !== "tool_permission").length;
  const waiting = count ? textRef(count === 1 ? "chat.secretary_arrived_decision" : "chat.secretary_arrived_decisions", { count: String(count) }) : "";
  return store.createMessage({ projectId, memberId: secretary.id, who: secretary.name, kind: "알림", text: textRef("chat.secretary_arrived", {
    hello: textRef(who.again ? "chat.secretary_arrived_again" : "chat.secretary_arrived_hello"),
    // 보관하면 팀이 모두 잠든다. 꺼낸 프로젝트와 실행을 꺼 둔 프로젝트에 '하던 일이 이어지고 있다'고 하지 않는다. 실행이 꺼져 있으면 비서도 뜨지 않는다.
    work: textRef(who.via === "unarchive" ? "chat.secretary_arrived_kept" : who.stopped ? "chat.secretary_arrived_stopped" : who.legacy ? "chat.secretary_arrived_legacy" : "chat.secretary_arrived_going", { waiting }),
    past: textRef(who.lead ? "chat.secretary_arrived_lead" : "chat.secretary_arrived_no_lead"),
  }) }).id;
}

/**
 * 비서를 껐을 때 열린 채 남은 소식 묶음을 닫는다. 하루 넘게 새 소식이 없던 묶음은 지난 일이다: 그대로 두면 비서가 새 소식처럼 전한다.
 * 내용은 팀 소식 칸과 결재함에 그대로 있고, 비서는 이어받기 글과 판 요약에서 지금 형편을 본다.
 */
function closeOldNews(store: Store, projectId: string, now: number): void {
  const book = secretaryBook(store), open = book.openWindow(projectId);
  if (!open) return;
  const newest = Math.max(Date.parse(open.openedAt), ...book.items(open.id).map(item => Date.parse(item.createdAt)));
  if (now - newest > OLD_NEWS_MS) store.db.query("UPDATE owner_digests SET state = 'sent', sent_at = ? WHERE id = ? AND state = 'open'").run(new Date(now).toISOString(), open.id);
}

// ---- 실패 기록 ----
/** 바꾸지 못한 프로젝트와 그 까닭(doctor, 앱의 '비서로 바꾸지 못했어요'). */
export function adoptFailures(store: Pick<Store, "db">): Record<string, AdoptFailure> {
  return settingObject(store, FAILED_KEY) as unknown as Record<string, AdoptFailure>;
}
/** 던지지 않는다. 기록하지 못해도 다음에 다시 한다(waitingAdoption). */
function noteFailure(store: Store, projectId: string, error: string, now: number, made?: string | null): void {
  try {
    store.transaction(() => {
      const all = adoptFailures(store), before = all[projectId], backup = made ?? before?.backup;
      saveSetting(store, FAILED_KEY, { ...all, [projectId]: { count: (before?.count ?? 0) + 1, at: new Date(now).toISOString(), error, ...(backup ? { backup } : {}) } });
    });
  } catch (e) { console.warn(`[비서 전환] ${projectId}: 실패를 적지 못했습니다:`, message(e)); }
}
function clearFailure(store: Store, projectId: string): void {
  const { [projectId]: gone, ...rest } = adoptFailures(store);
  if (gone) saveSetting(store, FAILED_KEY, rest);
}
/** 지운 프로젝트의 줄을 뺀다. */
function pruneRecords(store: Store): void {
  const live = new Set(store.db.query<{ id: string }, []>("SELECT id FROM projects").all().map(r => r.id));
  for (const key of [ADOPTION_KEY, FAILED_KEY]) {
    const all = settingObject(store, key), rest = Object.fromEntries(Object.entries(all).filter(([id]) => live.has(id)));
    if (Object.keys(rest).length !== Object.keys(all).length) saveSetting(store, key, rest);
  }
}

// ---- 전환 앞의 사본 ----
// 이주 전 사본(iamceo.db.pre-v*.bak)은 새 이주마다 오래된 것부터 지워진다(db.ts, 옛 판 서버도 그렇게 지운다). 전환을 되돌릴 길은 이 사본뿐이라
// 그 정리에 걸리지 않는 이름으로 따로 지킨다. 이어 붙인 이름(하드 링크)이라 디스크를 더 쓰지 않는다.
const keptName = /\.before-secretary-(\d+)\.bak$/;

function kept(dbPath: string): { path: string; at: number }[] {
  const prefix = `${basename(dbPath)}.before-secretary-`;
  if (!existsSync(dbPath)) return [];
  return readdirSync(dirname(dbPath)).filter(name => name.startsWith(prefix) && keptName.test(name))
    .map(name => ({ path: join(dirname(dbPath), name), at: Number(keptName.exec(name)![1]) })).sort((a, b) => b.at - a.at);
}
const keptBackup = (dbPath: string): string | null => kept(dbPath).map(entry => basename(entry.path))[0] ?? null;

/** 모두 앞에서 실패해 다시 하는 프로젝트일 때, 그때 만든 사본. 처음 옮기는 곳이 섞였으면 null: 오래된 사본으로 되돌리면 그 사이의 기록을 잃는다. */
function retryBackup(store: Store, dbPath: string, projectIds: readonly string[]): string | null {
  const failures = adoptFailures(store), [name, ...others] = new Set(projectIds.map(id => failures[id]?.backup ?? null));
  return name && !others.length && existsSync(join(dirname(dbPath), name)) ? name : null;
}

/** 전환 앞의 사본을 지키고 그 이름을 준다. reuse 는 앞에서 만든 사본: 그 뒤에 새로 이주했을 때만 새 사본을 쓴다. */
function keepBackup(store: Store, dbPath: string, since: number, now: number, reuse: string | null): string | null {
  if (!existsSync(dbPath)) return null; // 메모리 DB
  const dir = dirname(dbPath), target = join(dir, `${basename(dbPath)}.before-secretary-${now}.bak`), prefix = `${basename(dbPath)}.pre-v`;
  const migrated = readdirSync(dir).map(name => ({ name, at: name.startsWith(prefix) ? Number(/^\d+-(\d+)-[a-f0-9]{8}\.bak$/.exec(name.slice(prefix.length))?.[1] ?? NaN) : NaN }))
    .filter(entry => entry.at >= since && lstatSync(join(dir, entry.name)).isFile()).sort((a, b) => b.at - a.at)[0];
  if (reuse && (!migrated || Number(keptName.exec(reuse)?.[1]) >= since)) return reuse;
  if (migrated) try { linkSync(join(dir, migrated.name), target); return basename(target); } catch { /* 이어 붙일 수 없는 파일 시스템이면 아래에서 새로 만든다. */ }
  try {
    store.db.query("VACUUM INTO ?").run(target);
    chmodSync(target, 0o600);
  } catch (e) {
    try { unlinkSync(target); } catch { /* 만들어지지 않았다. */ }
    throw e;
  }
  return basename(target);
}

function pruneAdoptionBackups(dbPath: string, now: number): void {
  for (const entry of kept(dbPath)) if (now - entry.at > BACKUP_KEEP_DAYS * DAY_MS) try { unlinkSync(entry.path); } catch { /* 다음 기동에 다시 본다. */ }
}

// ---- 미리 띄우기 ----
const WARM_DAYS = 7, WARM_MAX = 3;

/** 이번에 옮긴 프로젝트 가운데 비서를 미리 띄울 곳: 최근 7일 안에 대표가 글을 쓴 곳, 가까운 때부터 많아야 셋. 첫 답을 빠르게 하려는 것이다. */
export function warmOrder(store: Store, adopted: readonly string[], now = Date.now()): string[] {
  const since = new Date(now - WARM_DAYS * DAY_MS).toISOString();
  return adopted.flatMap(id => {
    const project = store.getProject(id), secretary = project && !project.archived && project.runnerEnabled && store.secretaryModeOn(id) ? store.getSecretary(id) : null;
    if (!secretary || !["asleep", "offline"].includes(secretary.status) && (secretary.sessionId || secretary.paneId)) return [];
    const at = store.db.query<{ at: string | null }, [string, string]>(`SELECT MAX(at) AS at FROM messages WHERE project_id = ? AND mine = 1 AND at >= ?${spokenNow(store.db)}`).get(id, since)?.at;
    return at ? [{ id, at }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at)).slice(0, WARM_MAX).map(entry => entry.id);
}

/** 하나가 다 뜬 뒤 다음 것을 띄운다. skip 이 참인 곳(사용 한도, 깨어 있는 직원 상한)은 건너뛴다. 실패는 넘어간다: 첫 글이 오면 펌프가 다시 띄운다. */
export async function warmSecretaries(order: readonly string[], port: { start(projectId: string): Promise<unknown>; skip(projectId: string): boolean }): Promise<void> {
  for (const id of order) {
    try { if (!port.skip(id)) await port.start(id); }
    catch (e) { console.warn(`[비서 전환] ${id}: 비서를 미리 띄우지 못했습니다:`, message(e)); }
  }
}
