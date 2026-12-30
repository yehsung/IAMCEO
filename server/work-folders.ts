// 0.3.5(디스크-1·4, AI 사용-6): 팀장이 시험·빌드하며 남긴 작업 폴더와 끝난 서브에이전트 기록을 대표 승인을 받아 휴지통으로 옮긴다.
//
// 까닭(12-23 조사): 지침은 팀장에게 임시 폴더를 지우지 말라고 한다(rm 이 승인 창을 띄워 일을 멈춘다). 치우는 쪽이 없어 작업 폴더가 60GB,
// 30일 넘은 서브에이전트 기록이 8GB 쌓였다. 팀장은 지우지 않고, 서버가 하루 한 번 재서 오래 조용한 것만 결재 카드 한 장에 목록으로 올린다.
//
// 지키는 것
// - 대표가 카드에서 고르기 전에는 아무것도 옮기지 않는다. 고른 뒤에도 옮기기 직전에 처음부터 다시 확인하고, 그 사이 바뀐 것은 남긴다.
// - 지우지 않는다. 늘 휴지통으로 옮긴다.
// - 14일 안에 바뀐 폴더, 앱 보관본(xcarchive·ipa·dSYM)이 든 폴더, 커밋·푸시하지 않은 변경이 있거나 잠긴 git 작업본, 열려 있는 폴더,
//   다 읽지 못한 폴더는 목록에 올리지 않는다. 확인하지 못하면 '있다'로 본다.
// - 메모를 적은 답은 서버가 하지 않고 보통 결재처럼 총괄에게 넘긴다("이것만 빼고"를 서버가 짐작하지 않는다).
// - 30일 넘게 보내지 않은 첨부는 카드가 열릴 때 한 줄로만 싣는다(이것만으로 카드를 열지 않는다). 가리키는 곳이 하나라도 있으면 남긴다.
// - 라이브 홈의 서버만 한다(라이브 DB 사본으로 띄운 시험 서버가 같은 폴더를 건드리지 않게).
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AnswerReq, Decision, DecisionOption, Project } from "../shared/types.ts";
import { langsParam, mustRender, textRef, type ServerTextCode, type ServerTextParam, type ServerTextRef } from "../shared/server-text.ts";
import { scanInWorker, type FolderFacts, type RecordFile, type ScanRequest, type ScanResult } from "./folder-scan.ts";
import type { Store } from "./store.ts";
import { attachmentSent, UNSENT_QUIET_MS, unsentAttachments, type UnsentAttachment } from "./unsent-attachments.ts";
import type { WorktreeGit } from "./worktrees.ts";

const DAY = 86_400_000, GB = 1e9;
/** 팀장이 시험 사본·빌드 결과·녹화를 두는 자리(작업 폴더 안). 지침 server/roles/parts/mac-shared.md 와 같다. */
export const WORK_HOME = join(".iamceo", "work");
export const WORK_QUIET_MS = 14 * DAY;
export const RECORD_QUIET_MS = 30 * DAY;
export const MEASURE_EVERY_MS = DAY;
/** 카드에 올릴 폴더 하나의 최소 크기·개수, 카드를 올릴 만한 합계. */
export const FOLDER_MIN_BYTES = 50e6;
export const FOLDER_MAX = 20;
export const CARD_MIN_BYTES = 1 * GB;
/** 그대로 두기로 한 폴더·기록은 이만큼 다시 묻지 않는다. 답 없이 닫힌 카드는 이레. */
export const KEEP_MS = 30 * DAY;
const CLOSED_MS = 7 * DAY;
const STATE_KEY = "work_folders";
/** Claude Code 가 프로젝트 기록 폴더에 스스로 두는 이름. 나머지 폴더는 팀장이 만든 것이다. */
const CLAUDE_OWN = new Set(["memory"]);
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REPOS = 40;

export interface Big { label: ServerTextParam; bytes: number }
interface ListedFolder { path: string; name: string; bytes: number; newest: number }
interface Card { decisionId: string; folders: ListedFolder[]; records: { before: number; files: number; bytes: number } | null; /** 보내지 않은 첨부. id 는 적지 않는다: 옮길 때 처음부터 다시 찾는다. */ unsent?: { before: number; files: number; bytes: number } | null; /** 대표가 고른 것. 옮기는 도중 서버가 꺼지면 다시 켠 뒤 이어 한다. */ run?: "all" | "folders" | "records" }
/** 기록을 모아 두었지만 휴지통에 넣지 못한 것. 하루에 한 번 다시 넣어 보고, 들어가면 그 대화에 알린다. */
interface Stuck { projectId: string | null; files: number; bytes: number; triedAt: number }
interface State { measuredAt?: string; biggest?: Big[]; card?: Card | null; keep?: Record<string, number>; recordsAfter?: number; unsentAfter?: number; quietUntil?: number; stuck?: Stuck | null }

export interface WorkFoldersOptions {
  store: Store;
  /** IAMCEO 자료 폴더. */
  home: string;
  claudeHome?: string;
  git: WorktreeGit;
  /** 라이브 홈의 서버인가. 아니면 재지도 묻지도 옮기지도 않는다. */
  writable: () => boolean;
  /** 프로젝트 대화에 시스템 글을 남긴다. */
  say: (projectId: string, ref: ServerTextRef) => void;
  now?: () => number;
  userHome?: string;
  scan?: (request: ScanRequest) => Promise<ScanResult>;
  /** 휴지통으로 옮긴다. 옮겼으면 true. */
  trash?: (path: string) => Promise<boolean>;
  /** 이 폴더들 가운데 안의 것을 연 프로세스가 있는(작업 폴더로 삼은 것 포함) 폴더들. 알 수 없으면 null. */
  inUse?: (folders: readonly string[]) => Promise<ReadonlySet<string> | null>;
}

export function sizeText(bytes: number): string { return bytes >= GB ? `${(bytes / GB).toFixed(1)}GB` : `${Math.max(1, Math.round(bytes / 1e6))}MB`; }
function sum(items: readonly { bytes: number }[]): number { return items.reduce((total, item) => total + item.bytes, 0); }
function inside(path: string, root: string): boolean { const tail = relative(root, path); return tail === "" || (tail !== ".." && !tail.startsWith(`..${sep}`) && !isAbsolute(tail)); }
function folders(path: string): string[] {
  try {
    if (!lstatSync(path).isDirectory()) return [];
    return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch { return []; }
}

/** 다음 팀장에게 넘기려고 적어 둔 파일(RESUME·HANDOFF)이 바로 안에 있는가. 카드에 표시해 대표가 보고 고르게 한다. */
function hasHandoff(path: string): boolean { try { return readdirSync(path).some(name => /^(?:RESUME|HANDOFF)(?:[-_. ]|$)/i.test(name)); } catch { return false; } }

/** 팀 기억(Claude Code 의 memory/*.md) 한 파일과 모두에서 읽는 한도. */
const MEMORY_FILE_BYTES = 1_000_000, MEMORY_ALL_BYTES = 5_000_000;
/** 링크는 따라가지 않는다. 읽지 못하면 빈 글. */
function readHead(path: string, limit: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return "";
    const buffer = Buffer.alloc(Math.min(limit, fstatSync(fd).size));
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, 0));
  } catch { return ""; } finally { if (fd !== null) closeSync(fd); }
}
/** 글에 이 경로·이름이 그대로 있는가. 더 긴 이름의 앞이나 뒤 토막이면 아니다(build-1 과 build-12). */
function mentions(text: string, name: string): boolean {
  const part = /[A-Za-z0-9_-]/;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const next = text.slice(at + name.length, at + name.length + 2);
    if (!part.test(text[at - 1] ?? "") && !part.test(next[0] ?? "") && !/^\.[A-Za-z0-9]/.test(next)) return true;
  }
  return false;
}

export class WorkFolders {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private readonly now: () => number;
  private readonly userHome: string;
  private readonly projectsDir: string;
  private readonly scan: (request: ScanRequest) => Promise<ScanResult>;
  constructor(private readonly options: WorkFoldersOptions) {
    this.now = options.now ?? Date.now;
    this.userHome = options.userHome ?? homedir();
    this.projectsDir = join(options.claudeHome ?? join(this.userHome, ".claude"), "projects");
    this.scan = options.scan ?? scanInWorker;
  }

  /** 서버가 뜨고 10분 뒤부터 한 시간마다 '하루가 지났는가'만 본다. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 3_600_000);
    this.timer.unref?.();
    setTimeout(() => void this.tick(), 600_000).unref?.();
  }
  stop(): void { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** 겹쳐 돌지 않는다. 실패해도 던지지 않는다. */
  tick(): Promise<void> {
    if (this.stopped || !this.options.writable()) return Promise.resolve();
    return this.running ??= this.turn().catch(error => console.warn("[storage] 작업 폴더를 재지 못했습니다:", (error as Error).message)).finally(() => { this.running = null; });
  }
  private async turn(): Promise<void> {
    const state = this.load();
    if (state.card?.run) { await this.carryOut(); return; }
    this.settleCard();
    await this.retryStuck();
    if (this.stopped) return;
    if (state.measuredAt && this.now() - Date.parse(state.measuredAt) < MEASURE_EVERY_MS) return;
    await this.measure();
  }

  // ---- 재기 ----

  /** 팀장이 만든 폴더들. 정한 자리(<작업 폴더>/.iamceo/work)와, 예전에 만들던 Claude 기록 폴더 바로 아래. */
  private candidates(): { path: string; name: string }[] {
    const out = new Map<string, { path: string; name: string }>();
    for (const project of this.options.store.listProjects({ includeArchived: true })) {
      if (!isAbsolute(project.cwd)) continue;
      const add = (root: string, names: string[]) => { for (const name of names) if (!name.startsWith(".")) out.set(join(root, name), { path: join(root, name), name: `${project.name} / ${name}` }); };
      const home = join(resolve(project.cwd), WORK_HOME);
      // 중간이 링크면 작업 폴더 밖이다. 따라가지 않는다.
      if (folders(resolve(project.cwd)).includes(".iamceo") && folders(dirname(home)).includes("work")) add(home, folders(home));
      const records = this.recordDir(project);
      add(records, folders(records).filter(name => !SESSION.test(name) && !CLAUDE_OWN.has(name)));
    }
    return [...out.values()];
  }
  private recordDir(project: Pick<Project, "cwd">): string { return join(this.projectsDir, project.cwd.replace(/[^a-zA-Z0-9]/g, "-")); }
  /**
   * 이 폴더들 가운데 팀 기억이 가리키는 것(A-11). 인계 파일 없이 기억에만 "이어서 할 것은 저 폴더에"라고 적힌 폴더를 대표가 알아보게 한다.
   * 절대 경로·~ 경로는 어느 프로젝트의 기억에서든, `.iamceo/work/<이름>`과 이름만 적은 것은 그 프로젝트의 기억에서만 본다.
   * 이름만 적은 것은 흔한 낱말과 헷갈리지 않게 8자 이상이고 숫자나 - 가 든 이름일 때만 센다. 기억의 글은 카드나 로그에 옮기지 않는다.
   */
  private remembered(paths: readonly string[]): ReadonlySet<string> {
    const found = new Set<string>(), read = new Set<string>();
    let left = MEMORY_ALL_BYTES;
    for (const project of this.options.store.listProjects({ includeArchived: true })) {
      const own = [join(resolve(project.cwd), WORK_HOME), this.recordDir(project)];
      // 작업본에서 도는 팀장은 폴더가 달라 기억도 다른 자리에 쌓인다.
      for (const cwd of new Set([project.cwd, ...this.options.store.listMembers(project.id).map(member => member.cwd)])) {
        const records = this.recordDir({ cwd }), dir = join(records, "memory");
        if (read.has(dir) || !folders(records).includes("memory")) continue;
        read.add(dir);
        let names: string[] = [];
        try { names = readdirSync(dir).filter(name => name.endsWith(".md")).sort(); } catch { /* 표시 없이 넘어간다 */ }
        for (const name of names) {
          if (left <= 0 || found.size === paths.length) return found;
          const text = readHead(join(dir, name), Math.min(left, MEMORY_FILE_BYTES)).normalize("NFC");
          left -= Buffer.byteLength(text);
          for (const path of paths) {
            const folder = basename(path).normalize("NFC"), full = path.normalize("NFC");
            const forms = [full, ...(inside(path, this.userHome) ? [`~/${relative(this.userHome, path)}`.normalize("NFC")] : []),
              ...(own.includes(dirname(path)) ? [`${WORK_HOME}/${folder}`, ...(folder.length >= 8 && /[0-9-]/.test(folder) ? [folder] : [])] : [])];
            if (!found.has(path) && forms.some(form => mentions(text, form))) found.add(path);
          }
        }
      }
    }
    return found;
  }
  /** IAMCEO 가 띄운 Claude 세션의 기록 폴더들. 대표가 따로 연 세션의 기록은 보지 않는다. */
  private sessions(): string[] {
    const ours = new Set(this.options.store.listClaudeSessionIds());
    return folders(this.projectsDir).flatMap(dir => folders(join(this.projectsDir, dir)).filter(name => ours.has(name)).map(name => join(this.projectsDir, dir, name)));
  }
  private request(input: Partial<ScanRequest>): ScanRequest {
    return { folders: [], places: [], records: null, uid: process.getuid?.() ?? -1, every: 500, pauseMs: 5, ...input };
  }

  /** 하루 한 번: 재고, 큰 자리를 적어 두고, 치울 것이 넉넉하면 카드를 올린다. */
  async measure(): Promise<void> {
    const at = this.now(), found = this.candidates();
    const developer = join(this.userHome, "Library", "Developer");
    const places: { id: string; path: string; label: ServerTextParam; skip?: string[]; skipWith?: string }[] = [
      { id: "sim", path: join(developer, "CoreSimulator", "Devices"), label: langsParam("iPhone 시뮬레이터", "iPhone simulators") },
      { id: "derived", path: join(developer, "Xcode", "DerivedData"), label: langsParam("Xcode 빌드 캐시(DerivedData)", "Xcode build cache (DerivedData)") },
      { id: "archives", path: join(developer, "Xcode", "Archives"), label: langsParam("Xcode 앱 보관본(Archives)", "Xcode archives") },
      { id: "caches", path: join(this.userHome, "Library", "Caches"), label: langsParam("앱 캐시(~/Library/Caches)", "App caches (~/Library/Caches)") },
      // 첨부와 복제한 DB 는 라이브 것과 블록을 나눠 가져 자리를 차지하지 않는다.
      { id: "backups", path: join(this.options.home, "backups"), label: langsParam("IAMCEO 백업", "IAMCEO backups"), skip: ["attachments"], skipWith: ".cloned-database" },
      { id: "records", path: this.projectsDir, label: langsParam("Claude 대화 기록", "Claude conversation records"), skip: found.filter(item => inside(item.path, this.projectsDir)).map(item => basename(item.path)) },
    ];
    const before = at - RECORD_QUIET_MS;
    const result = await this.scan(this.request({ folders: found.map(item => item.path), places: places.map(({ label: _, ...place }) => place), records: { sessions: this.sessions(), before } }));
    if (this.stopped) return;
    const names = new Map(found.map(item => [item.path, item.name]));
    const biggest: Big[] = [...result.folders.map(item => ({ label: names.get(item.path)!, bytes: item.bytes })),
      ...result.places.map(item => ({ label: places.find(place => place.id === item.id)!.label, bytes: item.bytes }))]
      .filter(item => item.bytes >= FOLDER_MIN_BYTES).sort((a, b) => b.bytes - a.bytes).slice(0, 5);
    this.save({ ...this.load(), measuredAt: new Date(at).toISOString(), biggest });
    console.info(`[storage] 작업 폴더 ${result.folders.length}개 ${sizeText(sum(result.folders))}, 30일 넘은 서브에이전트 기록 ${result.records.length}개 ${sizeText(sum(result.records))} (파일 ${result.entries}개를 ${Math.round((this.now() - at) / 1000)}초에 확인)`);
    await this.propose(result, names, before);
  }

  private quiet(facts: FolderFacts, at: number): boolean { return facts.sure && !facts.archive && facts.repos.length <= MAX_REPOS && facts.newest > 0 && at - facts.newest >= WORK_QUIET_MS; }

  private async propose(result: ScanResult, names: ReadonlyMap<string, string>, before: number): Promise<void> {
    const at = this.now(), state = this.load();
    if (state.card || (state.quietUntil ?? 0) > at) return;
    const project = this.options.store.listProjects()[0];
    if (!project) return;
    const keep = state.keep ?? {};
    const quiet = result.folders.filter(item => item.bytes >= FOLDER_MIN_BYTES && !((keep[item.path] ?? 0) > at) && this.quiet(item, at)).sort((a, b) => b.bytes - a.bytes);
    const records = (state.recordsAfter ?? 0) > at || !result.records.length ? null : { before, files: result.records.length, bytes: sum(result.records) };
    if (sum(quiet) + (records?.bytes ?? 0) < CARD_MIN_BYTES) return;
    const open = await this.busy(quiet.map(item => item.path));
    const listed: ListedFolder[] = [];
    for (const item of quiet) {
      if (listed.length >= FOLDER_MAX) break;
      if (open === null || open.has(item.path) || !await this.reposSafe(item.repos)) continue;
      listed.push({ path: item.path, name: names.get(item.path) ?? basename(item.path), bytes: item.bytes, newest: item.newest });
    }
    if (this.stopped || sum(listed) + (records?.bytes ?? 0) < CARD_MIN_BYTES) return;
    const unsent = (state.unsentAfter ?? 0) > at ? [] : await this.unsent(at - UNSENT_QUIET_MS);
    if (this.stopped) return;
    this.open(project, listed, records, unsent.length ? { before: at - UNSENT_QUIET_MS, files: unsent.length, bytes: sum(unsent) } : null);
  }
  /** 찾지 못하면 없는 것으로 본다. 다른 정리는 그대로 한다. */
  private async unsent(before: number): Promise<UnsentAttachment[]> {
    try { return await unsentAttachments(this.options.store.db, { uploadsDir: join(this.options.home, "uploads"), inboxDir: join(this.options.home, "inbox"), before }); }
    catch (error) { console.warn("[storage] 보내지 않은 첨부를 찾지 못했습니다:", (error as Error).message); return []; }
  }

  // ---- 카드 ----

  private open(project: Project, listed: ListedFolder[], records: Card["records"], unsent: NonNullable<Card["unsent"]> | null): void {
    const { store } = this.options;
    const handoff = new Set(listed.map(item => item.path).filter(hasHandoff));
    const remembered = this.remembered(listed.map(item => item.path));
    const lines = (lang: "ko" | "en") => listed.map(item => mustRender(textRef(handoff.has(item.path) ? "card.work_folders.line_handoff" : remembered.has(item.path) ? "card.work_folders.line_memory" : "card.work_folders.line", { name: item.name.replace(/[`\n]/g, " "), size: sizeText(item.bytes), at: { at: new Date(item.newest).toISOString() } }), lang)).join("\n");
    const folderPart = listed.length ? textRef("card.work_folders.folders", { count: String(listed.length), size: sizeText(sum(listed)), list: langsParam(lines("ko"), lines("en")) }) : null;
    const recordPart = records ? textRef("card.work_folders.records", { count: String(records.files), size: sizeText(records.bytes) }) : null;
    const main = folderPart && recordPart ? textRef("card.work_folders.both", { folders: folderPart, records: recordPart }) : (folderPart ?? recordPart)!;
    const parts = unsent ? textRef("card.work_folders.with_unsent", { parts: main, count: String(unsent.files), size: sizeText(unsent.bytes) }) : main;
    const choice = (k: string, code: ServerTextCode, desc: ServerTextCode): [string, { label: ServerTextRef; desc: ServerTextRef }] => [k, { label: textRef(code), desc: textRef(desc) }];
    const options = Object.fromEntries([
      ...(unsent ? [choice("all", "card.work_folders.option_everything", "card.work_folders.option_everything_desc")] : folderPart && recordPart ? [choice("all", "card.work_folders.option_all", "card.work_folders.option_all_desc")] : []),
      ...(folderPart ? [choice("folders", "card.work_folders.option_folders", "card.work_folders.option_folders_desc")] : []),
      ...(recordPart ? [choice("records", "card.work_folders.option_records", "card.work_folders.option_records_desc")] : []),
      choice("keep", "card.work_folders.option_keep", "card.work_folders.option_keep_desc"),
    ]);
    store.transaction(() => {
      // 추천(rec)을 두지 않는다: '추천대로 모두 승인'이 고르지 않은 폴더를 옮기지 않게.
      const card = store.createDecision({ projectId: project.id, who: "시스템", title: "", rec: null,
        options: Object.entries(options).map(([k, texts]): DecisionOption => ({ k, label: store.renderText(texts.label), desc: store.renderText(texts.desc) })),
        texts: { text: textRef("card.work_folders", { size: sizeText(sum(listed) + (records?.bytes ?? 0)), parts }), options } });
      this.save({ ...this.load(), card: { decisionId: card.id, folders: listed, records, ...(unsent ? { unsent } : {}) } });
    });
    console.info(`[storage] 오래된 작업 폴더 ${listed.length}개와 서브에이전트 기록 ${records?.files ?? 0}개를 휴지통으로 옮길지 결재로 물었습니다`);
  }

  /** 지금 열려 있는 정리 카드인가. 비서가 대신 답하지 못하게 막는 것은 부르는 쪽이 한다. */
  owns(decisionId: string): boolean { return this.load().card?.decisionId === decisionId; }

  /** 카드가 다른 길로 끝났으면(닫힘·사라짐·메모 답) 그 카드를 놓아 준다. */
  private settleCard(): void {
    const state = this.load(), card = state.card;
    if (!card || card.run) return;
    const decision = this.options.store.getDecision(card.decisionId);
    if (decision?.status === "open") return;
    this.save({ ...state, card: null, quietUntil: this.now() + CLOSED_MS });
  }

  /**
   * 대표의 답. 선택지만 고른 답이면 서버가 맡아 처리하고 그 카드를 돌려준다(옮기는 일은 뒤에서 이어지고, 끝나면 대화에 결과를 남긴다).
   * 메모가 있거나 이 카드가 아니면 null: 보통 결재처럼 총괄에게 간다.
   */
  answer(decisionId: string, req: AnswerReq): Decision | null {
    const { store } = this.options, state = this.load(), card = state.card;
    if (!card || card.decisionId !== decisionId || req.note?.trim() || !req.choice?.trim()) return null;
    const decision = store.transaction(() => {
      const { decision, changed } = store.answerDecision(decisionId, req);
      if (!changed) return decision;
      const run = decision.choice === "all" || decision.choice === "folders" || decision.choice === "records" ? decision.choice : null;
      const at = this.now(), until = at + KEEP_MS;
      const keep = Object.fromEntries(Object.entries(state.keep ?? {}).filter(([, end]) => end > at));
      // 고르지 않은 쪽은 한 달 동안 다시 묻지 않는다.
      if (run !== "all" && run !== "folders") for (const item of card.folders) keep[item.path] = until;
      this.save({ ...state, keep, ...(card.records && run !== "all" && run !== "records" ? { recordsAfter: until } : {}), ...(card.unsent && run !== "all" ? { unsentAfter: until } : {}), card: run ? { ...card, run } : null });
      return store.setDecisionStatus(decisionId, "delivered");
    });
    if (this.load().card?.run) void this.tick();
    return decision;
  }

  // ---- 옮기기 ----

  private async carryOut(): Promise<void> {
    const card = this.load().card;
    if (!card?.run) return;
    const moved = { folders: 0, folderBytes: 0, files: 0, fileBytes: 0, unsent: 0, unsentBytes: 0, left: 0 };
    let stuck: { files: number; bytes: number } | null = null;
    if (card.run !== "records" && card.folders.length) {
      for (const listed of card.folders) {
        if (this.stopped) return; // 다시 켠 뒤 이어 한다(없는 폴더는 이미 옮긴 것이다).
        if (!existsSync(listed.path)) { moved.folders++; moved.folderBytes += listed.bytes; continue; }
        const bytes = await this.untouched(listed);
        if (this.stopped) return;
        if (bytes !== null && await this.trash(listed.path)) { moved.folders++; moved.folderBytes += bytes; } else moved.left++;
      }
    }
    if (card.run !== "folders" && card.records) {
      const files = (await this.scan(this.request({ records: { sessions: this.sessions(), before: card.records.before } }))).records;
      if (this.stopped) return;
      const done = await this.moveRecords(files);
      moved.files = done.files; moved.fileBytes = done.bytes; moved.left += done.failed;
      if (done.stuck.files) stuck = done.stuck;
      const before = this.load().stuck;
      // 예전에 휴지통에 넣지 못한 것도 이번에 함께 들어갔다.
      if (before && done.earlier) { moved.files += before.files; moved.fileBytes += before.bytes; this.save({ ...this.load(), stuck: null }); }
    }
    if (card.run === "all" && card.unsent) for (const item of await this.unsent(card.unsent.before)) {
      if (this.stopped) return;
      if (await this.moveUnsent(item)) { moved.unsent++; moved.unsentBytes += item.bytes; } else moved.left++;
    }
    const project = this.options.store.getDecision(card.decisionId)?.projectId;
    const state = this.load();
    this.save({ ...state, card: null, ...(stuck ? { stuck: { projectId: project ?? null, files: (state.stuck?.files ?? 0) + stuck.files, bytes: (state.stuck?.bytes ?? 0) + stuck.bytes, triedAt: this.now() } } : {}) });
    console.info(`[storage] 휴지통으로 옮김: 작업 폴더 ${moved.folders}개 ${sizeText(moved.folderBytes)}, 서브에이전트 기록 ${moved.files}개 ${sizeText(moved.fileBytes)}, 보내지 않은 첨부 ${moved.unsent}개, 남긴 것 ${moved.left}개, 휴지통에 넣지 못한 기록 ${stuck?.files ?? 0}개`);
    if (!project) return;
    const total = moved.folderBytes + moved.fileBytes + moved.unsentBytes;
    if (stuck) this.options.say(project, textRef("chat.work_folders_records_stuck", { files: String(stuck.files), size: sizeText(stuck.bytes), path: this.staging() }));
    if (stuck && moved.folders + moved.files + moved.unsent + moved.left === 0) return;
    if (moved.unsent) {
      this.options.say(project, textRef(moved.left ? "chat.work_folders_moved_unsent_some" : "chat.work_folders_moved_unsent",
        { folders: String(moved.folders), files: String(moved.files), unsent: String(moved.unsent), size: sizeText(total), ...(moved.left ? { left: String(moved.left) } : {}) }));
      return;
    }
    this.options.say(project, moved.folders + moved.files === 0 ? textRef("chat.work_folders_none")
      : textRef(moved.left ? "chat.work_folders_moved_some" : "chat.work_folders_moved", { folders: String(moved.folders), files: String(moved.files), size: sizeText(total), ...(moved.left ? { left: String(moved.left) } : {}) }));
  }

  /**
   * 이 폴더 하나를 옮기기 바로 앞에서 다시 본다. 카드에 적은 뒤로 바뀌지 않았고 아무도 열고 있지 않으면 지금 크기, 아니면 null.
   * 폴더가 여럿이면 앞의 것을 옮기는 데 몇 분이 걸린다. 한꺼번에 재어 두면 그 사이 팀장이 새로 쓴 파일까지 휴지통으로 간다(12-23 검토).
   * 오래 걸리는 git 확인을 먼저 하고, 바뀌었는지와 열려 있는지는 맨 나중에 본다.
   */
  private async untouched(listed: ListedFolder): Promise<number | null> {
    const look = async () => (await this.scan(this.request({ folders: [listed.path] }))).folders[0];
    const same = (facts: FolderFacts | undefined): facts is FolderFacts => !!facts && facts.newest <= listed.newest && this.quiet(facts, this.now());
    const first = await look();
    if (!same(first) || !await this.reposSafe(first.repos)) return null;
    const last = first.repos.length ? await look() : first;
    if (!same(last)) return null;
    const open = await this.busy([listed.path]);
    return open !== null && !open.has(listed.path) && this.known(listed.path) ? last.bytes : null;
  }

  /**
   * 첨부 하나의 줄을 지우고 휴지통으로 옮긴다. 옮기지 못했으면 줄을 되살린다.
   * 줄을 먼저 지운다: 파일을 먼저 옮기면 그 사이 폰에서 보내거나 서버가 꺼졌을 때 줄은 남고 파일만 없어져, 보낸 글의 첨부가 열리지 않았다.
   * 옮기는 동안 이 첨부로 보내면 '없는 첨부'로 거절되어, 파일 없는 글이 만들어지지 않는다. 서버가 꺼지면 파일만 자리에 남는다.
   */
  private async moveUnsent(item: UnsentAttachment): Promise<boolean> {
    const { db } = this.options.store;
    const row = db.transaction(() => attachmentSent(db, item.id) ? null
      : db.query<{ id: string; name: string; mime: string; size: number; path: string; created_at: string; scenes_json: string | null }, [string]>("DELETE FROM attachments WHERE id = ? RETURNING id, name, mime, size, path, created_at, scenes_json").get(item.id)).immediate();
    if (!row) return false;
    const moved = await this.trash(item.dir);
    // 옮기기 전에 이미 첨부를 읽어 둔 요청이 그 사이 보냈으면 줄은 있어야 한다(없는 첨부를 가리키는 글은 백업이 거절한다).
    if (moved && !attachmentSent(db, item.id)) return true;
    if (moved) console.warn("[storage] 옮기는 사이 보낸 첨부가 있어 기록을 남겼습니다. 파일은 휴지통에 있습니다");
    db.query("INSERT INTO attachments (id, name, mime, size, path, created_at, scenes_json) VALUES (?, ?, ?, ?, ?, ?, ?)").run(row.id, row.name, row.mime, row.size, row.path, row.created_at, row.scenes_json);
    return false;
  }

  /** 저장해 둔 목록을 그대로 믿지 않는다: 지금도 우리가 만든 자리의 폴더인 것만. */
  private known(path: string): boolean { return this.candidates().some(item => item.path === path); }

  /**
   * 기록 파일은 수천 개다. 원래 자리 그대로의 모양으로 한 폴더에 모아 그 폴더를 휴지통에 넣는다(되돌리려면 그 안의 것을 ~/.claude/projects 로 옮기면 된다).
   * 모으다 서버가 꺼지면 모은 것은 자리에 남고, 다음에 함께 넣는다. 휴지통에 넣지 못했으면 옮긴 것(files)이 아니라 모아 둔 것(stuck)으로 센다.
   */
  private async moveRecords(files: RecordFile[]): Promise<{ files: number; bytes: number; failed: number; stuck: { files: number; bytes: number }; earlier: boolean }> {
    const staging = this.staging(), out = { files: 0, bytes: 0, failed: 0, stuck: { files: 0, bytes: 0 }, earlier: folders(staging).length > 0 };
    const target = join(staging, `IAMCEO Claude ${new Date(this.now()).toISOString().slice(0, 10)}`);
    const parents = new Set<string>();
    for (const [index, file] of files.entries()) {
      const tail = relative(this.projectsDir, file.path);
      try {
        if (!inside(file.path, this.projectsDir) || !tail) throw new Error("outside");
        const to = join(target, tail);
        mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
        if (existsSync(to)) throw new Error("exists");
        renameSync(file.path, to);
        parents.add(dirname(file.path));
        out.files++; out.bytes += file.bytes;
      } catch { out.failed++; }
      if (index % 50 === 49) await new Promise<void>(resolve => setImmediate(resolve));
    }
    // 비게 된 워크플로 폴더만. 비지 않았으면 rmdir 가 실패하고 그대로 남는다.
    for (const dir of parents) if (basename(dirname(dir)) === "workflows") try { rmdirSync(dir); } catch { /* 남은 것이 있다 */ }
    const left = await this.trashStaged();
    if (left.length) out.earlier = false;
    if (left.includes(basename(target))) { out.stuck = { files: out.files, bytes: out.bytes }; out.files = 0; out.bytes = 0; }
    return out;
  }
  private staging(): string { return join(this.options.home, "record-cleanup"); }
  /** 모아 둔 기록 폴더들을 휴지통에 넣는다. 넣지 못해 남은 이름들. */
  private async trashStaged(): Promise<string[]> {
    const staging = this.staging(), left: string[] = [];
    for (const name of folders(staging)) if (!await this.trash(join(staging, name))) left.push(name);
    if (left.length) console.warn(`[storage] 모아 둔 기록 폴더 ${left.length}개를 휴지통에 넣지 못해 record-cleanup 에 두었습니다. 하루 뒤 다시 넣습니다`);
    try { rmdirSync(staging); } catch { /* 없거나 비지 않았다 */ }
    return left;
  }
  /** 대표가 이미 휴지통으로 보내기로 한 기록이다. 다시 묻지 않고 하루에 한 번 다시 넣는다. */
  private async retryStuck(): Promise<void> {
    const stuck = this.load().stuck;
    if (!stuck || this.now() - stuck.triedAt < MEASURE_EVERY_MS) return;
    const some = folders(this.staging()).length > 0, left = await this.trashStaged();
    this.save({ ...this.load(), stuck: left.length ? { ...stuck, triedAt: this.now() } : null });
    if (some && !left.length && stuck.projectId && this.options.store.getProject(stuck.projectId)) this.options.say(stuck.projectId, textRef("chat.work_folders_records_late", { files: String(stuck.files), size: sizeText(stuck.bytes) }));
  }

  private async trash(path: string): Promise<boolean> {
    try { return this.options.trash ? await this.options.trash(path) : await this.systemTrash(path); } catch { return false; }
  }
  /** macOS 의 휴지통 명령. Finder 로 넣은 것과 같아 '되돌려 놓기'가 된다. 시험에서는 대표의 휴지통을 건드리지 않는다. */
  private async systemTrash(path: string): Promise<boolean> {
    if (process.env.IAMCEO_TEST === "1" || process.env.NODE_ENV === "test") throw new Error("tests must inject a trash");
    if (!existsSync("/usr/bin/trash")) return false;
    const done = await this.options.git.spawn(["/usr/bin/trash", "--stopOnError", path], { timeoutMs: 120_000, env: { ...process.env, PATH: "/usr/bin:/bin" } as Record<string, string> });
    return done.code === 0 && !existsSync(path);
  }

  // ---- 지금 쓰는 중인가 ----

  private async busy(paths: readonly string[]): Promise<ReadonlySet<string> | null> {
    if (!paths.length) return new Set();
    try { return await (this.options.inUse ?? (list => this.lsof(list)))(paths); } catch { return null; }
  }
  /** lsof 의 답은 5MB 가 넘는다. 서버가 읽어 가르지 않게 awk 로 걸러 폴더 번호만 받는다. 마지막 줄(#본 줄 수)이 없거나 0 이면 모르는 것이다. */
  private async lsof(paths: readonly string[]): Promise<ReadonlySet<string> | null> {
    const program = String.raw`/usr/sbin/lsof -nP -w -u "$0" -Fn 2>/dev/null | /usr/bin/awk 'BEGIN { for (i = 1; i < ARGC; i++) { root[i] = "n" ARGV[i]; ARGV[i] = "" } }
      { for (i in root) if (index($0, root[i]) == 1) { next_ = substr($0, length(root[i]) + 1, 1); if (next_ == "" || next_ == "/") { print i; delete root[i] } } }
      END { print "#" NR }' "$@"`;
    const out = await this.options.git.spawn(["/bin/sh", "-c", program, String(process.getuid?.() ?? ""), ...paths.map(path => realpathSync(path))], { timeoutMs: 60_000, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "en_US.UTF-8" } });
    const lines = out.stdout.trim().split("\n");
    if (out.timedOut || out.code !== 0 || !(Number(/^#(\d+)$/.exec(lines.at(-1) ?? "")?.[1] ?? 0) > 0)) return null;
    return new Set(lines.slice(0, -1).map(line => paths[Number(line) - 1]).filter((path): path is string => !!path));
  }

  /** 저장소·작업본마다: 커밋하지 않은 변경, 원격에 없는 커밋, 넣어 둔 것(stash), 잠금이 하나도 없는가. 모르면 false. */
  private async reposSafe(repos: readonly string[]): Promise<boolean> {
    for (const dir of repos) {
      const git = (args: string[]) => this.options.git.run(dir, ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], { read: true, timeoutMs: 60_000 });
      const dot = join(dir, ".git");
      let linked: boolean;
      try {
        linked = !lstatSync(dot).isDirectory();
        const pointer = linked ? /^gitdir: (.+)$/m.exec(readFileSync(dot, "utf8"))?.[1]?.trim() : null;
        if (linked && (!pointer || !existsSync(resolve(dir, pointer)) || existsSync(join(resolve(dir, pointer), "locked")))) return false;
      } catch { return false; }
      const status = await git(["status", "--porcelain", "--untracked-files=normal"]);
      if (status.code !== 0 || status.stdout.trim()) return false;
      // 작업본의 브랜치는 원래 저장소에 남지만, 푸시하지 않은 일이 이 폴더에만 있다고 여기는 대표에게는 잃은 것과 같다. 원격에 있는 것만 옮긴다.
      const ahead = await git(["rev-list", "--max-count=1", "HEAD", ...(linked ? [] : ["--branches"]), "--not", "--remotes"]);
      if (ahead.code !== 0 || ahead.stdout.trim()) return false;
      if (!linked) { const stash = await git(["stash", "list"]); if (stash.code !== 0 || stash.stdout.trim()) return false; }
    }
    return true;
  }

  // ---- 저장 공간 알림에 붙는 줄 ----

  /** 가장 최근에 잰 큰 자리 다섯. 잰 적이 없으면 null. */
  biggest(): ServerTextRef | null {
    const { biggest, measuredAt } = this.load();
    if (!biggest?.length || !measuredAt) return null;
    const list = (lang: "ko" | "en") => biggest.map(item => `${typeof item.label === "string" ? item.label : (item.label as { ko: string; en: string })[lang]} ${sizeText(item.bytes)}`).join(" · ");
    return textRef("todo.disk_biggest", { at: { at: measuredAt }, list: langsParam(list("ko"), list("en")) });
  }

  private load(): State { return this.options.store.loadApiRecovery<State>(STATE_KEY) ?? {}; }
  private save(state: State): void { this.options.store.saveApiRecovery(STATE_KEY, state); }
}
