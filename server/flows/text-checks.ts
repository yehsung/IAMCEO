// 0.3.5 자동 검사의 글자 비교 흐름(.pumasi/checks-035/SPEC-0.3.5.md 5절·9-1). 대표가 그대로 쓰라고 준 글(지킬 글)을 찾아 적고, 보고(post)·결재 카드(ask)·자료(file)에 붙은 글과 견준다.
// 글자를 맞추고 다른 곳을 찾는 일은 server/checks/owner-text.ts(순수 함수), 저장은 server/checks/book.ts, 돌려보내는 일은 server/flows/checks.ts 의 decideReturn 이 한다.
// - 자료를 읽고 견주는 일은 저장 거래 밖에서 자료 하나마다 이벤트 루프를 놓아 주며 한다. 접수(요청·결재 답)는 기다리지 않는다: 지킬 글은 접수한 뒤 따로 적고(keepLater), 아직 없으면 검사할 때 적는다.
// - 견주지 못한 것은 not_compared 로 적고 '같음'으로 치지 않는다. 여기가 고장 나도 보고·카드·자료는 그대로 간다(broken 기록만).
// - 다른 곳의 글은 저장하지 않는다. 조각 번호와 수만 check_runs 에 적고, 보여 줄 때 원문과 자료에서 다시 자른다.
import type { Database } from "bun:sqlite";
import { basename } from "node:path";
import type { CheckMode, Decision, DecisionOption, FileDoc, Member, OwnerRequest, RequestItemsResult, RequestTextCheck, TextNotComparedReason } from "../../shared/types.ts";
import { checksBook, countDiffs, PASSED_OVER, textHash, type CheckItem, type CheckPlace, type CheckRunInput, type ItemAnswer, type ItemLink, type ItemSourceKind, type KeepText } from "../checks/book.ts";
import { alike, candidate, checkOwnerWords, chooseFile, compareFull, extractText, findSwaps, fingerprint, fullRange, fullTextProbe, judgeFull, judgeSwap, mentionedPages, parseSwap, prepare, replacesFull, seenShare, settleSwaps, TextMemory, textKindOf, units,
  type Added, type Candidate, type Compared, type Diff, type Doc, type Extracted, type FullVerdict, type OwnerWords, type Said, type Swap, type SwapResult, type Unit } from "../checks/owner-text.ts";
import { fold, hasAsk, letters, type Range } from "../checks/pieces.ts";
import { ownerItemAnswers, ownerNote } from "../decision-items.ts";
import { quotedInline } from "../delivery-text.ts";
import { textLang } from "../../shared/server-text.ts";
import { clipLine, secretaryBook } from "../secretary-book.ts";
import { turnStartAt } from "../secretary-conversation.ts";
import { ApiError, type Store } from "../store.ts";
import { type CheckedPost, checkModes, type Finding, lateItems, looseWords, noteBroken, reportDeliveries, runOf } from "./checks.ts";

/** 새 글이 전문인지 볼 때 훑는 앞선 자료 수(최근 것부터). */
const PRIOR_FILES = 40;
/** 이보다 긴 글은 읽지 않고 '못 견줌'으로 둔다. */
const RAW_MAX = 4_000_000;
/** 거절 글에 늘어놓는 다른 곳(7절), PM 보고에 붙이는 곳(5-5), 앱에 보이는 곳과 글 길이(9-1). */
const SHOW_WORKER = 10, SHOW_PM = 5, SHOW_APP = 50, APP_TEXT_MAX = 500;
const LINE_MAX = 300;

const breath = () => new Promise<void>(resolve => setImmediate(resolve));

// ---- 자료의 글 ----

interface FileRef { id: string; title: string }
interface Memory { texts: TextMemory; looked: Set<string>; running: Map<string, Promise<void>> }
const memories = new WeakMap<Database, Memory>();
function memoryOf(store: Store): Memory {
  let m = memories.get(store.db);
  if (!m) { m = { texts: new TextMemory(), looked: new Set(), running: new Map() }; memories.set(store.db, m); }
  return m;
}

/** 자료의 원래 글. 글자를 뽑을 수 없거나 너무 크거나 첨부가 없어졌으면 null. */
async function rawText(store: Store, file: FileDoc, kind: "html" | "text"): Promise<string | null> {
  const saved = kind === "html" ? store.getFileHtml(file.id) ?? file.body : file.body;
  if (saved) return saved.length <= RAW_MAX ? saved : null;
  // 큰 마크다운처럼 본문을 저장하지 않은 자료는 첨부 원본에서 읽는다.
  const attached = file.attachments.find(a => textKindOf("file", a.name) === kind);
  if (!attached) return "";
  try {
    const source = Bun.file(attached.path);
    return source.size <= RAW_MAX ? await source.text() : null;
  } catch { return null; }
}

async function extractedOf(store: Store, file: FileDoc): Promise<Extracted | null> {
  const kind = kindOf(file);
  if (!kind) return null;
  const { texts } = memoryOf(store), known = texts.peek(file.id);
  if (known) return known;
  await breath();
  const raw = await rawText(store, file, kind);
  if (raw === null) return null;
  // 한글 하나로 묶이지 않는 글자(깨진 파일)도 그대로 둔다: 지킬 문장이 없으면 '다른 글', 있으면 그 자리만 다르다고 나온다.
  return texts.keep(file.id, extractText(kind, raw));
}

// ---- 대표 말 ----

interface Source { projectId: string; kind: ItemSourceKind; id: string; body: string; at: string; /** 대표가 보던 자료: 글에 붙은 자료, 메모면 그 결재 카드의 자료. */ contextFileId: string | null }
function sourceOf(store: Store, kind: ItemSourceKind, id: string): Source | null {
  if (kind === "decision_note") {
    const note = ownerNote(store.db, id);
    return note?.body ? { projectId: note.projectId, kind, id, body: note.body, at: note.at ?? "", contextFileId: note.fileId } : null;
  }
  const row = store.db.query("SELECT project_id, body, at, context_file_id AS file FROM messages WHERE id = ?").get(id) as { project_id: string; body: string | null; at: string | null; file: string | null } | null;
  return row?.body ? { projectId: row.project_id, kind, id, body: row.body, at: row.at ?? "", contextFileId: row.file } : null;
}
/** 지킬 글의 원문. 그 뒤 원문이 바뀌었으면(결재를 다시 답함) null. */
function keepSource(store: Store, keep: KeepText): Source | null {
  const source = sourceOf(store, keep.sourceKind, keep.sourceId);
  return source && textHash(source.body) === keep.sourceHash ? source : null;
}

/** 대표가 이 프로젝트에서 한 말(때 차례): 대표 글과 결재에 쓴 메모, 그리고 근거로 쓸 수 없는 단추 글(button). */
function ownerSaid(store: Store, projectId: string): Said[] {
  const said: Said[] = (store.db.query("SELECT id, body, at FROM messages WHERE project_id = ? AND mine = 1").all(projectId) as { id: string; body: string; at: string }[]).map(m => ({ ...m, kind: "message" }));
  const answers = store.db.query("SELECT id, note, choice, options, answered_at AS at FROM decisions WHERE project_id = ? AND answered_at IS NOT NULL AND COALESCE(answered_by, 'owner') <> 'secretary'")
    .all(projectId) as { id: string; note: string | null; choice: string | null; options: string; at: string }[];
  for (const d of answers) {
    if (d.note?.trim()) said.push({ id: d.id, kind: "decision_note", body: d.note, at: d.at });
    if (!d.choice) continue;
    let label: unknown;
    try { label = (JSON.parse(d.options) as { k: string; label: string }[]).find(o => o.k === d.choice)?.label; } catch { /* 읽지 못하는 선택지는 근거가 아니다 */ }
    if (typeof label === "string") said.push({ id: d.id, kind: "decision_note", body: label, at: d.at, button: true });
  }
  for (const a of ownerItemAnswers(store.db, projectId)) {
    if (a.note) said.push({ id: a.id, kind: "decision_note", body: a.note, at: a.at });
    if (a.label) said.push({ id: a.id, kind: "decision_note", body: a.label, at: a.at, button: true });
  }
  return said.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
}

/** 자료의 가장 새 판의 id. 같은 자료의 판인지 볼 때 쓴다(본문을 읽지 않는다). */
function newestOf(store: Store, id: string): string {
  const seen = new Set<string>();
  let at = id;
  while (!seen.has(at)) {
    seen.add(at);
    const next = (store.db.query("SELECT replaced_by AS next FROM files WHERE id = ?").get(at) as { next: string | null } | null)?.next;
    if (!next) break;
    at = next;
  }
  return at;
}

/** 지금 지키는 바꾸기 한 줄. */
interface LiveSwap { keep: KeepText; source: Source; swap: Omit<Swap, "start" | "end">; line: string }

/** 검사 한 번 동안 자료와 대표 말을 한 번씩만 읽는다. */
class Look {
  readonly book;
  private files = new Map<string, Promise<Candidate<FileRef> | null>>();
  private saidRows: Said[] | null = null;
  private knownText: string | null = null;
  readonly reader;
  constructor(readonly store: Store, readonly projectId: string) { this.book = checksBook(store); this.reader = new KeepReader(store); }

  /** 견줄 자료. 없거나 다른 프로젝트의 자료면 null. */
  load(id: string): Promise<Candidate<FileRef> | null> {
    let found = this.files.get(id);
    if (!found) {
      found = (async () => {
        const file = this.store.getFile(id);
        if (!file || file.projectId !== this.projectId) return null;
        return candidate({ id: file.id, title: file.title }, await extractedOf(this.store, file));
      })();
      this.files.set(id, found);
    }
    return found;
  }
  async loadAll(ids: Iterable<string>): Promise<Candidate<FileRef>[]> {
    const out: Candidate<FileRef>[] = [];
    for (const id of new Set(ids)) { const c = await this.load(id); if (c) out.push(c); }
    return out;
  }
  said(): Said[] { return this.saidRows ??= ownerSaid(this.store, this.projectId); }
  /** 대표가 쓴 적 있는 글 모두(낀 문장인지 볼 때). */
  known(): string { return this.knownText ??= this.said().filter(s => !s.button).map(s => fold(s.body).t).join("\n"); }

  /** 지금 지키는 바꾸기들(때 차례). 같은 자료에 온 나중 말이 이긴 것은 뺀다. write 면 그것을 지킬 글에서 내린다. */
  swaps(write: boolean): LiveSwap[] {
    const groups = new Map<string, LiveSwap[]>();
    for (const keep of this.book.keeps(this.projectId)) {
      if (keep.kind !== "swap") continue;
      const source = keepSource(this.store, keep), line = source?.body.slice(keep.range.start, keep.range.end) ?? "", swap = parseSwap(line);
      if (!source || !swap) continue;
      const group = keep.contextFileId ? newestOf(this.store, keep.contextFileId) : "";
      groups.set(group, [...groups.get(group) ?? [], { keep, source, swap, line: clipLine(line, LINE_MAX) }]);
    }
    const inTime = (a: LiveSwap, b: LiveSwap) => a.source.at < b.source.at ? -1 : a.source.at > b.source.at ? 1 : a.keep.range.start - b.keep.range.start;
    return [...groups.values()].flatMap(group => {
      group.sort(inTime);
      const settled = settleSwaps(group.map(g => g.swap));
      return group.flatMap((g, i) => {
        if (settled[i]) return [{ ...g, swap: settled[i]! }];
        if (write) this.book.dropKeep(g.keep.id, { reason: "새 바꾸기" });
        return [];
      });
    }).sort(inTime);
  }
}

// ---- 5-1 지킬 글 적기 ----

/** 대표 말을 접수한 뒤 따로, 그 말에 지킬 글이 있는지 본다(접수를 붙잡지 않는다). 거래 안에서 불러도 된다: 되돌려졌으면 아무것도 하지 않는다. */
export function keepLater(store: Store, projectId: string, kind: ItemSourceKind, id: string): void {
  if (checkModes(store, projectId).text === "off") return;
  setTimeout(() => { void ensureKeeps(store, projectId, kind, id); }, 0).unref();
}

/** 이 대표 말의 지킬 글이 적혀 있게 한다. 같은 말은 한 번만 본다. 고장 나면 적지 않고 넘어간다. */
export function ensureKeeps(store: Store, projectId: string, kind: ItemSourceKind, id: string): Promise<void> {
  const { running } = memoryOf(store), key = `${kind}:${id}`;
  const now = running.get(key);
  if (now) return now;
  const run = registerKeeps(store, projectId, kind, id).catch(e => {
    // 서버를 닫는 사이에 돈 것은 알릴 일이 아니다.
    try { store.db.query("SELECT 1").get(); } catch { return; }
    console.warn("[checks] 지킬 글을 적지 못했습니다:", (e as Error)?.message ?? e);
  }).finally(() => { running.delete(key); });
  running.set(key, run);
  return run;
}

async function registerKeeps(store: Store, projectId: string, kind: ItemSourceKind, id: string): Promise<void> {
  const { looked } = memoryOf(store), book = checksBook(store), source = sourceOf(store, kind, id);
  if (!source || source.projectId !== projectId) return;
  const key = `${kind}:${id}:${textHash(source.body)}`;
  if (looked.has(key)) return;
  const look = new Look(store, projectId), base = { projectId, sourceKind: kind, sourceId: id, body: source.body, addedBy: "server" };
  if (source.contextFileId && /->|→|=>/.test(source.body)) {
    const seen = (await look.load(source.contextFileId))?.doc;
    // 그 줄이 통째로 자료에 있으면 바꾸라는 말이 아니라 자료의 글을 옮긴 것이다.
    if (seen) for (const s of findSwaps(source.body, seen)) {
      if (!seen.folded.t.includes(fold(source.body.slice(s.start, s.end)).t)) book.addKeep({ ...base, kind: "swap", range: { start: s.start, end: s.end }, contextFileId: source.contextFileId });
    }
    look.swaps(true);
  }
  const probe = book.hasFull(kind, id, textHash(source.body)) ? null : fullTextProbe(source.body);
  if (probe) {
    const prior = store.db.query("SELECT id FROM files WHERE project_id = ? AND created_at < ? AND (kind IS NULL OR kind NOT IN ('image','video','audio','pdf')) ORDER BY created_at DESC, sort_order DESC LIMIT ?").all(projectId, source.at, PRIOR_FILES) as { id: string }[];
    for (const { id: fileId } of prior) {
      const file = store.getFile(fileId), text = file && await extractedOf(store, file);
      if (!text || !probe(fold(text.text).t)) continue;
      const { keep } = book.addKeep({ ...base, kind: "full", range: fullRange(source.body) });
      await supersede(store, keep.id);
      break;
    }
  }
  looked.add(key);
}

/** 새 전문이 왔다: 많이 겹치는 앞 전문과, 새 전문이 다르게 쓴 앞선 바꾸기를 내린다(대표가 나중에 쓴 글이 먼저다). */
export async function supersede(store: Store, keepId: string): Promise<void> {
  const book = checksBook(store), full = book.keep(keepId), mine = full?.on && full.kind === "full" ? keepSource(store, full) : null;
  if (!full || !mine) return;
  const look = new Look(store, full.projectId), text = prepare(mine.body);
  for (const old of book.keeps(full.projectId)) {
    const source = old.id === full.id ? null : keepSource(store, old);
    if (!source || source.at >= mine.at) continue;
    if (old.kind === "full") { if (replacesFull(source.body, mine.body)) book.dropKeep(old.id, { reason: "새 전문" }); continue; }
    const swap = parseSwap(source.body.slice(old.range.start, old.range.end)), seen = old.contextFileId ? (await look.load(old.contextFileId))?.doc : null;
    // 같은 자료를 고친 전문일 때만이다. 다른 글이면 바꾸기는 그대로 산다.
    if (swap && seen && seenShare(mine.body, [seen.folded.t]) >= 0.4 && judgeSwap(swap, null, text).verdict !== "ok") book.dropKeep(old.id, { reason: "새 전문" });
  }
}

/**
 * 전문의 조각. PM 이 따로 이름 붙인, 시키는 말투의 문장('소리도 켜 줘')은 지킬 글이 아니라 지시다.
 * 고객에게 보이는 글에는 '~해 주세요'가 흔하다. 그래서 시킨 말이 아니라고(not_ask) 적은 자리와 본문을 통째로 인용한 항목은 지시로 보지 않고,
 * '올려 주세요'처럼 높여 시키는 문장은 PM 이 따로 이름 붙였을 때만 지시다. 본문으로 정한 자리(range) 밖의 말은 견주지 않는다.
 * cuts 는 대표 말로 뺀 자리(unkeep 의 text)다. 걸친 문장은 견주지 않는다: 자료에 남아 있어도, 없어도 된다.
 */
export function keepUnits(store: Store, keep: Pick<KeepText, "id" | "sourceKind" | "sourceId" | "kind" | "range">, body: string, cuts: readonly { range: Range }[] = checksBook(store).cuts(keep.id)): Unit[] {
  const all = units(body), cut = (u: Range) => body.slice(u.start, u.end);
  const plainly = all.filter(u => u.why === null && !hasAsk(cut(u)));
  const named = checksBook(store).itemsOfSource(keep.sourceKind, keep.sourceId).filter(i => i.range && !i.whole && i.state !== "not_ask").map(i => i.range!)
    .filter(r => plainly.filter(u => overlaps(r, u)).length < 3);
  const marked = new Set(all.filter(u => u.why === "paren" && u.page !== null).map(u => u.page));
  const read = all.map((u): Unit => {
    if (keep.kind === "full" && u.start < keep.range.start) return { ...u, why: "head", soft: false };
    if (keep.kind === "full" && u.end > keep.range.end) return { ...u, why: hasAsk(cut(u)) ? "order" : "head", soft: false };
    const picked = named.some(r => overlaps(r, u));
    if (u.why === "order" && !picked && /주세요[.!~\s]*$/.test(cut(u))) return { ...u, why: null, soft: marked.has(u.page) };
    return u.why === null && picked && hasAsk(cut(u)) ? { ...u, why: "order" } : u;
  });
  return cuts.length ? read.map(u => isKept(u) && cuts.some(c => overlaps(c.range, u)) ? { ...u, why: "head", soft: false } : u) : read;
}
/** 검사 한 번 동안 지킬 글마다 원문을 읽고 조각내는 일을 한 번만 한다(긴 글에 항목이 많으면 항목마다 다시 나누느라 서버가 멈춘다). */
export class KeepReader {
  private read = new Map<string, { source: Source; us: Unit[] } | null>();
  constructor(readonly store: Store) {}
  /** 원문이 그 뒤 바뀌었으면 null. */
  of(keep: KeepText): { source: Source; us: Unit[] } | null {
    let found = this.read.get(keep.id);
    if (found === undefined) {
      const source = keepSource(this.store, keep);
      this.read.set(keep.id, found = source && { source, us: keepUnits(this.store, keep, source.body) });
    }
    return found;
  }
}
/** 글자 그대로 있어야 하는 조각인가(시킨 말·괄호·머리가 아니다). */
export const isKept = (u: Unit): boolean => u.why === null || u.why === "before";
/** 이 대표 말에 지금 지키는 전문이 있으면 그 본문의 조각(지시·괄호·머리는 뺀다). 나누지 않은 말을 셀 때 본문을 빼는 데 쓴다: 대표 말로 뺀 문장도 시킨 말은 아니라 여기 든다. */
export function fullBody(store: Store, projectId: string, kind: ItemSourceKind, id: string, body: string): Unit[] {
  const full = checksBook(store).keeps(projectId).find(k => k.kind === "full" && k.sourceKind === kind && k.sourceId === id && k.sourceHash === textHash(body));
  return full ? keepUnits(store, full, body, []).filter(isKept) : [];
}
const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end;

/**
 * 이 항목이 지켜야 할 글. 전문은 그 대표 말의 항목 모두에 붙지만, 전문의 글이 아니라 섞인 지시만 맡은 항목은
 * 전문의 글을 맡은 항목이 따로 있으면 뺀다(소리를 켠 직원에게 대본을 내놓으라고 하지 않게).
 * PM 이 이 항목에 이은 앞 요청의 글(request_items 의 keep.items)은 그 규칙을 거치지 않고 늘 붙는다.
 */
export function keepsForItem(store: Store, item: CheckItem, reader = new KeepReader(store)): KeepText[] {
  const own = ownKeeps(store, item, reader);
  return [...own, ...checksBook(store).keepsLinked(item.id).filter(k => !own.some(o => o.id === k.id))];
}
function ownKeeps(store: Store, item: CheckItem, reader: KeepReader): KeepText[] {
  const book = checksBook(store), keeps = book.keepsOf(item), full = keeps.find(k => k.kind === "full"), read = full && reader.of(full);
  if (!read || !item.range) return keeps;
  const text = read.us.filter(u => u.why !== "head" && u.why !== "order"), holds = (r: Range | null) => !!r && text.some(u => overlaps(u, r));
  const elsewhere = () => book.itemsOfSource(item.sourceKind, item.sourceId).some(i => i.id !== item.id && i.state !== "not_ask" && holds(i.range));
  return holds(item.range) || !elsewhere() ? keeps : keeps.filter(k => k.kind !== "full");
}

// ---- 견주기 ----

/** 전문 하나를 견준 것. */
interface FullLook { kind: "full"; keep: KeepText; source: Source; us: Unit[]; swaps: LiveSwap[]; pointed: Map<number, string>; file: FileRef; doc: Doc; compared: Compared }
/** 바꾸기 하나를 견준 것. */
interface SwapLook { kind: "swap"; keep: KeepText; live: LiveSwap; file: FileRef; result: SwapResult }
/** 못 견준 것. */
interface NoLook { kind: "none"; keep: KeepText; file: FileRef | null; reason: TextNotComparedReason }
type Looked = FullLook | SwapLook | NoLook;

/** 전문을 견줄 준비: 전문 뒤의 바꾸기와, 대표가 짚어 말한 쪽. 같은 글에 든 바꾸기 줄은 전문의 문장으로 치지 않는다. */
function fullPlan(look: Look, keep: KeepText) {
  const read = look.reader.of(keep);
  if (!read) return null;
  const { source } = read;
  const mine = (s: LiveSwap) => s.source.kind === source.kind && s.source.id === source.id;
  const swaps = look.swaps(false).filter(s => mine(s) || s.source.at > source.at);
  const us = read.us.filter(u => !swaps.some(s => mine(s) && overlaps(s.keep.range, u)));
  // 다른 전문의 '12쪽' 머리는 이 전문의 쪽을 짚은 말이 아니다.
  const texts = new Set(look.book.keeps(look.projectId).filter(k => k.kind === "full").map(k => `${k.sourceKind}:${k.sourceId}`));
  const pointed = new Map<number, string>();
  for (const s of look.said()) if (!s.button && s.at > source.at && !texts.has(`${s.kind}:${s.id}`)) for (const page of mentionedPages(s.body)) pointed.set(page, s.body);
  return { source, us, swaps, pointed, opts: { swaps: swaps.map(s => s.swap), pages: new Set(pointed.keys()) } };
}
function compare(look: Look, keep: KeepText, plan: NonNullable<ReturnType<typeof fullPlan>>, doc: Doc): Compared {
  const waivers = look.book.waivers(keep.id).map(w => ({ ...w.piece, nowHash: w.nowHash }));
  return compareFull(plan.source.body, plan.us, doc, { ...plan.opts, waivers, known: look.known() });
}

async function lookFull(look: Look, keep: KeepText, files: readonly Candidate<FileRef>[], split: Split | null = null): Promise<FullLook | NoLook | null> {
  const plan = fullPlan(look, keep);
  if (!plan) return null;
  await breath();
  let chosen = chooseFile(plan.source.body, plan.us, files, plan.opts);
  // 글을 나눠 맡았거나 일부만 끝낸 자료면 끝냈다는 문장이 절반 넘게 있으면 된다. 어느 문장을 맡았는지 모르면 한 문장이라도 있는 자료와 견준다.
  if (split && "reason" in chosen) {
    const mine = split.loose ? plan.us : plan.us.filter(u => split.mine.some(r => overlaps(r, u))), part = mine.some(isKept) ? chooseFile(plan.source.body, mine, files, { ...plan.opts, ...(split.loose ? { cover: 0 } : {}) }) : chosen;
    if (!("reason" in part)) chosen = part;
  }
  if ("reason" in chosen) return { kind: "none", keep, file: files[0]?.file ?? null, reason: chosen.reason };
  return { kind: "full", keep, source: plan.source, us: plan.us, swaps: plan.swaps, pointed: plan.pointed, file: chosen.file, doc: chosen.doc, compared: compare(look, keep, plan, chosen.doc) };
}

/** 바꾸기를 볼 자료: 대표가 보던 자료의 새 판이 먼저고, 없으면 글이 절반 넘게 같은 자료다. similar 를 끄면 새 판만 본다. */
async function lookSwap(look: Look, live: LiveSwap, files: readonly Candidate<FileRef>[], similar = true): Promise<SwapLook | NoLook> {
  const { keep } = live, none = (reason: TextNotComparedReason, file: FileRef | null = files[0]?.file ?? null): NoLook => ({ kind: "none", keep, file, reason });
  if (!files.length) return none("no_file");
  await breath();
  const before = keep.contextFileId ? await look.load(keep.contextFileId) : null, root = keep.contextFileId && newestOf(look.store, keep.contextFileId);
  const next = root ? files.filter(f => newestOf(look.store, f.file.id) === root).at(-1) : undefined;
  if (next && !next.doc) return none("few_letters", next.file);
  let hit: { file: FileRef; doc: Doc } | null = next?.doc ? { file: next.file, doc: next.doc } : null;
  if (!hit && similar && before?.doc) {
    const text = before.doc.text.slice(0, 200_000), found = chooseFile(text, units(text), files);
    if ("reason" in found) return none(found.reason);
    hit = found;
  }
  if (hit) return { kind: "swap", keep, live, file: hit.file, result: judgeSwap(live.swap, before?.doc ?? null, hit.doc) };
  // 붙은 것이 그림·PDF·PPT 나 그림만 담은 화면뿐이면 다른 글이 온 것이 아니라 견줄 수 없는 것이다.
  return none(files.every(f => !f.doc || letters(f.doc.text) < 200) ? "few_letters" : "other_text");
}
/** 이 바꾸기를 맡은 항목이 모두 끝났는가. 끝난 뒤에는 뒷말이 없는 자료(다른 자료일 때가 많다)를 알리지 않고, 앞말이 다시 나타난 것만 알린다. */
function swapClosed(look: Look, keep: KeepText): boolean {
  const items = look.book.itemsOfSource(keep.sourceKind, keep.sourceId).filter(i => i.range && overlaps(i.range, keep.range));
  return items.length > 0 && items.every(i => i.state === "done" || i.state === "answered");
}

// ---- 보이는 글 ----

const line = (text: string | null) => clipLine(text ?? "", LINE_MAX);
const placeOf = (keepId: string, n: number, page: number | null, added = false) => `${keepId}:${added ? "+" : ""}${n}${page === null ? "" : ` (${page}쪽)`}`;
const COUNTS = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열"];
const places = (n: number) => COUNTS[n] ? `${COUNTS[n]} 곳` : `${n}곳`;
const swapWords = (s: LiveSwap) => `대표: ${s.swap.gone} → ${s.swap.keep ?? "(없앰)"}`;
function swapLine(l: SwapLook): string {
  const { swap } = l.live;
  return l.result.verdict === "lost" ? `${l.keep.id}:swap '${swap.keep}' 이 없습니다(${swapWords(l.live)})`
    : `${l.keep.id}:swap '${swap.gone}' 이 ${l.result.left}곳 남았습니다(${swapWords(l.live)}). 예: "…${quotedInline(l.result.sample ?? "")}…"`;
}

/** 직원에게 돌려주는 다른 곳. room 줄까지 적고 나머지는 '외 n곳'. */
function wrongLines(keepId: string, missing: readonly Diff[], added: readonly Added[], room: number): string[] {
  const all = [
    ...missing.map(d => [`${placeOf(keepId, d.n, d.page)} ${d.now === null ? "빠짐" : "바뀜"}`, `   대표 글: ${line(d.was)}`, ...(d.now === null ? [] : [`   지금 글: ${line(d.now)}`])]),
    ...added.map(a => [`${placeOf(keepId, a.n, a.page, true)} 대표 글에 없던 문장`, `   지금 글: ${line(a.now)}`]),
  ];
  const shown = all.slice(0, Math.max(0, room)).flatMap(([head, ...rest], i) => [`${i + 1}) ${head}`, ...rest]);
  return all.length > room ? [...shown, `외 ${all.length - Math.max(0, room)}곳`] : shown;
}

/** 다른 곳이 대표가 시킨 대로 바뀐 것이면 그 대표 말. 아니면 null. */
function ownerWordsOf(look: Look, l: FullLook, d: { start: number; end: number; page: number | null; nowHash: string; waived: boolean } & Partial<Pick<Diff, "because" | "direction" | "was">>): string | null {
  if (d.waived) {
    const w = look.book.waivers(l.keep.id).find(x => x.piece.start === d.start && x.piece.end === d.end && x.nowHash === d.nowHash);
    // 결재에서 고른 답으로 푼 곳은 그 선택지의 글이 대표 말이다.
    if (w?.sourceKind === "decision_choice") { const d = look.store.getDecision(w.sourceId); return d?.options.find(o => o.k === d.choice)?.label ?? null; }
    return w ? sourceOf(look.store, w.sourceKind, w.sourceId)?.body.slice(w.quote.start, w.quote.end) ?? null : null;
  }
  const cut = (r: Range) => l.source.body.slice(r.start, r.end);
  if (d.because === "paren" && d.direction) return cut(d.direction);
  if (d.because === "paren" || d.because === "page") return l.us.filter(u => u.why === "paren" && u.page === d.page).map(cut).join(" ") || null;
  if (d.because === "pointed" && d.page !== null) return l.pointed.get(d.page) ?? null;
  if (d.because === "swap") return l.swaps.filter(s => fold(d.was ?? "").t.includes(fold(s.swap.gone).t)).map(s => s.line).join(" / ") || null;
  return null;
}

/** PM 보고 글에 붙는, 전문 하나의 결과. 막을 곳(wrong)·풀린 곳·시킨 대로 바뀐 곳을 다섯까지 세 줄로 보인다. */
function pmLines(look: Look, l: FullLook, v: FullVerdict): string[] {
  const { compared: c, keep, file } = l, wrong = [...v.missing, ...v.ask, ...v.extra];
  const explained = [...c.diffs.filter(d => d.waived), ...c.added.filter(a => a.waived), ...v.tell];
  const show = (list: readonly (Diff | Added)[]) => [...list.slice(0, SHOW_PM).flatMap(d => {
    const added = !("was" in d), words = ownerWordsOf(look, l, d);
    return [`- ${placeOf(keep.id, d.n, d.page, added)}`, `   원래: ${added ? "(없던 문장)" : line(d.was)}`, `   지금: ${d.now === null ? "(빠짐)" : line(d.now)}`,
      ...(words ? [`   ${!d.waived && !added && (d.because === "paren" || d.because === "page") ? "괄호 지시" : "대표 말"}: ${line(words)}`] : [])];
  }), ...(list.length > SHOW_PM ? [`- 외 ${list.length - SHOW_PM}곳`] : [])];
  const head = `[지킬 글] ${keep.id} 전문과 자료 #${file.id}:`;
  return [
    ...(wrong.length ? [`${head} 대표 글과 다른 채 온 곳 ${wrong.length}`, ...show(wrong)] : []),
    ...(explained.length ? [`${head} 막지 않은 다른 곳 ${explained.length}`, ...show(explained)] : []),
    ...(v.many ? [`${head} 대표 글에 없는 문장 ${v.many}개(설명이 섞인 자료로 보고 되묻지 않았습니다)`] : []),
    ...(v.verdict === "retire" ? [`${head} 통과한 뒤 많이 바뀌어 지킬 글에서 내렸습니다. 대표가 새 전문을 주면 다시 견줍니다`] : []),
  ];
}
const WHY_NOT: Record<TextNotComparedReason, string> = { no_file: "견줄 자료가 없습니다", few_letters: "자료에서 글자를 뽑을 수 없습니다(그림으로 된 장표·pdf 등)", other_text: "대표 글과 다른 글입니다", old_tools: "옛 도구를 쓰는 세션입니다" };

// ---- 5-4 직원의 완료(post) ----

/** 보고 하나를 견준 것. 받게 되면 saveTextReview 가 적는다. */
export interface TextReview {
  mode: Exclude<CheckMode, "off">;
  findings: Finding[];
  /** 받은 뒤에 적을 결과(지킬 글마다 하나). */
  runs: Omit<CheckRunInput, "projectId" | "mode" | "place">[];
  /** 처음 통과한 전문, 많이 바뀌어 내릴 전문. */
  passed: string[];
  retired: string[];
  /** 직원의 도구 답과 PM 보고 글에 붙일 줄(on 일 때만). */
  reply: string[];
  report: string[];
}

const WORDS_WHY: Record<Extract<OwnerWords, { ok: false }>["why"], string> = { short: "12자보다 짧습니다", missing: "대표 글에 없습니다", button: "단추 글이라 뜻을 알 수 없습니다", place: "전문보다 앞서 한 말이거나 다른 쪽의 지시입니다" };
const FIX_TEXT = "대표 글대로 고친 새 판을 file 로 올리고 다시 보고하세요. 대표가 바꾸라고 한 곳이면 owner_words 에 조각 번호와 대표의 말을 글자 그대로 넣으세요. 대표 글의 오타로 보이면 그대로 두고 보고에 적으세요.";
const FIX_SWAP = "대표 글대로 고친 새 판을 file 로 올리고 다시 보고하세요. 대표 글의 오타로 보이면 그대로 두고 보고에 적으세요.";
const FIX_WORDS = "owner_words 의 quote 에는 대표가 그 자리를 바꾸라고 쓴 말을 12자 이상 글자 그대로 넣으세요.";
const FIX_FILE = "결과를 글자로 읽을 수 있는 자료(html·md·txt)로 file 에 올리고 file_ids 로 이어 다시 보고하세요. 자료를 만드는 일이 아니라 확인만 했으면 state를 answered로 적으세요.";

/**
 * 견줄 지킬 글과 까닭(0.4.0 A-1).
 * - whole: 이 직원이 그 글을 다 맡았고 맡은 항목을 모두 끝냈다. 글 전체를 견주고 다르면 돌려보낸다.
 * - rest: 더 할 것은 없지만 '못 함'이 있거나 다른 직원과 글을 나눠 맡았다. 이 자료에 있어야 할 문장만 견주고 다르면 돌려보낸다(뒤에 다시 볼 때가 없다).
 * - part: 아직 답하지 않은 항목이 남았다. 끝냈다는 문장을 견줘 PM 에게 보이고 적기만 한다. 마저 끝낸 보고에서 막는다.
 * - answer: 물음에 답만 했다('답함'). 이은 자료가 있으면 견줘 PM 에게 보인다. 이번 턴에 만든 자료(made)가 대표 글을 담았는데 다를 때만 돌려보낸다.
 * must 는 견줄 자료가 있어야 한다. block 은 그 항목이 아직 열려 있다(닫힌 뒤에는 적기만 한다).
 */
interface Scope {
  /** passed 는 전에 통과한 글인가. 앞 요청의 글을 이은 항목이면 이 요청에서 통과한 것만 친다. */
  keep: KeepText; passed: boolean; items: Named[]; why: "whole" | "rest" | "part" | "answer"; must: boolean; block: boolean;
  /** 이 직원이 맡은 그 글의 항목 수와 끝낸 수. */
  total: number; closed: number;
  /** 글의 일부만 이 직원의 몫이면 그 나눔. 전부면 null. */
  split: Split | null;
  /** 보고에 이은 자료로 견줄 수 없을 때 대신 볼 자료: 앞서 끝낸 항목의 보고에 이은 것. */
  extra: string[];
  /** 답만 한 보고일 때, 이번 턴에 이 직원이 올린 자료. */
  made: string[];
}
/** 전문의 문장이 누구 몫인가. 자리는 전문이 든 대표 글의 자리다. */
interface Split {
  /** 앞 요청의 글을 이은 항목이라 어느 문장을 맡았는지 알 수 없다. */
  loose: boolean;
  /** 다른 직원도 이 글을 맡았다. */
  shared: boolean;
  /** 이 직원이 끝냈다고 한 자리, 아직이거나 못 한 자리. */
  mine: Range[]; later: Range[];
  /** 다른 직원이 이미 끝낸 자리(직원마다)와 아직인 자리. */
  others: Range[][]; theirs: Range[];
}
/** 맡은 항목과, 이 직원에게 맡길 때 준 이름. */
type Named = CheckItem & { name: string | null };

/** 이 직원이 맡은 그 지킬 글의 항목과 답(보고를 저장하기 전). 답은 마지막에 맡은 지시의 것이고, PM 이 채워 닫은 것도 답으로 친다. null 이면 아직이다. linkedTo 는 앞 요청의 글을 이은 항목이면 그 요청이다: 그 요청의 이은 항목만 본다. */
function textItemsOf(store: Store, reader: KeepReader, keep: KeepText, memberId: string, linkedTo: string | null | undefined): { item: CheckItem; state: ItemAnswer | null; links: ItemLink[] }[] {
  const book = checksBook(store);
  const items = linkedTo === undefined ? book.itemsOfSource(keep.sourceKind, keep.sourceId) : book.linkedItems(keep.id).filter(i => i.requestId === linkedTo && !isOwn(keep, i));
  return items.flatMap(item => {
    const links = item.state === "not_ask" ? [] : book.links(item.id).filter(l => l.memberId === memberId && store.getDelivery(l.deliveryId)?.status !== "failed");
    if (!links.length || !keepsForItem(store, item, reader).some(k => k.id === keep.id)) return [];
    const closed = item.state === "open" || item.state === "replaced" ? null : item.state;
    return [{ item, state: links.at(-1)!.state ?? closed, links }];
  }).filter(t => t.state !== "not_ask");
}

/** 그 글이 든 대표 말의 항목인가(아니면 다른 요청에서 이은 것이다). */
const isOwn = (keep: KeepText, item: CheckItem) => keep.sourceKind === item.sourceKind && keep.sourceId === item.sourceId;

/** 이 항목이 지킬 문장을 맡았는가(글을 두고 한 말이나 섞인 지시만 맡은 항목이 아니다). 바꾸기는 그 줄을 맡은 항목뿐이다. */
function holdsText(reader: KeepReader, keep: KeepText, item: CheckItem): boolean {
  const read = keep.kind === "full" ? reader.of(keep) : null;
  return !read || read.us.some(u => isKept(u) && !!item.range && overlaps(item.range, u));
}

/** 전문의 문장 가운데 이 직원의 몫이 일부뿐이면 그 나눔. done 은 끝냈다고 한 항목, left 는 아직이거나 '못 함'인 항목이다. */
function splitOf(store: Store, reader: KeepReader, keep: KeepText, memberId: string, linkedTo: string | null | undefined, done: readonly CheckItem[], left: readonly CheckItem[]): Split | null {
  const read = keep.kind === "full" ? reader.of(keep) : null;
  if (!read) return null;
  const book = checksBook(store), mine = new Set([...done, ...left].map(i => i.id)), ranges = (items: readonly CheckItem[]) => items.flatMap(i => i.range ?? []);
  const lastOf = (item: CheckItem) => [...new Map(book.links(item.id).filter(l => l.memberId !== memberId && store.getDelivery(l.deliveryId)?.status !== "failed").map(l => [l.memberId, l])).values()];
  if (linkedTo !== undefined) {
    const shared = book.linkedItems(keep.id).some(i => i.requestId === linkedTo && !isOwn(keep, i) && i.state !== "not_ask" && !mine.has(i.id) && lastOf(i).length > 0);
    return shared || left.length ? { loose: true, shared, mine: [], later: [], others: [], theirs: [] } : null;
  }
  const own = ranges([...done, ...left]), kept = read.us.filter(isKept), rest = kept.filter(u => !own.some(r => overlaps(r, u)));
  const others = new Map<string, Range[]>(), theirs: Range[] = [];
  // 이 직원의 항목이 문장을 하나도 맡지 않았으면(글을 두고 한 말만 맡음) 글 전체가 이 직원의 것이다.
  if (rest.length < kept.length) for (const item of book.itemsOfSource(keep.sourceKind, keep.sourceId)) {
    if (!item.range || item.state === "not_ask" || mine.has(item.id) || !rest.some(u => overlaps(item.range!, u))) continue;
    for (const l of lastOf(item)) {
      const state = l.state ?? (item.state === "open" ? null : item.state);
      if (state === "done" || state === "answered") others.set(l.memberId, [...others.get(l.memberId) ?? [], item.range]);
      else theirs.push(item.range);
    }
  }
  return others.size || theirs.length || left.length ? { loose: false, shared: others.size > 0 || theirs.length > 0, mine: ranges(done), later: ranges(left), others: [...others.values()], theirs } : null;
}

/**
 * 견준 것에서 이 자료에 있어야 할 문장만 남긴다. 그 밖의 문장은 자료에 없으면 넘어가고(left), 있는데 바뀌었으면 막지 않고 보이기만 한다(moved).
 * 다른 직원이 끝낸 몫도 절반 넘게 그대로 들어 있으면 그것까지 담은 자료이므로 함께 지킨다(한 항목만 다른 직원에게 다시 맡겨 전체 새 판이 온 때).
 */
function narrow(l: FullLook, split: Split | null): { compared: Compared; left: number; moved: Set<number> } {
  const c = l.compared, moved = new Set<number>();
  if (!split) return { compared: c, left: 0, moved };
  const differs = new Set(c.diffs.map(d => d.n)), kept = l.us.filter(isKept), owed = new Set<number>(), rest: Unit[] = [], held = (ranges: readonly Range[], u: Unit) => ranges.some(r => overlaps(r, u));
  const groups = split.others.map((): Unit[] => []);
  if (!split.loose) for (const u of kept) {
    if (held(split.mine, u)) owed.add(u.n);
    else if (held(split.later, u) || held(split.theirs, u)) continue;
    else { const group = groups[split.others.findIndex(r => held(r, u))]; (group ?? rest).push(u); }
  }
  for (const group of [...groups, rest]) if (group.filter(u => !differs.has(u.n)).length * 2 > group.length) for (const u of group) owed.add(u.n);
  const gone = new Set<number>();
  const diffs = c.diffs.flatMap((d): Diff[] => {
    if (owed.has(d.n) || d.waived) return [d];
    if (d.now === null || !alike(d.was, d.now)) { gone.add(d.n); return []; }
    if (split.loose || d.soft) return [d];
    moved.add(d.n);
    return [{ ...d, soft: true }];
  });
  // 없는 것이 맞는 문장의 자리에 든 글('이 쪽은 만드는 중')은 낀 문장이 아니다.
  const nextOf = new Map(kept.map((u, i) => [u.n, kept[i + 1]?.n]));
  return { compared: { ...c, diffs, added: c.added.filter(a => !gone.has(nextOf.get(a.n) ?? -1)), total: c.total - c.diffs.filter(d => !d.soft && !d.waived && (gone.has(d.n) || moved.has(d.n))).length }, left: gone.size, moved };
}

/** 이 직원이 그때부터 올린, 글을 읽을 수 있는 자료(최근 것부터). '답함'이라면서 사실은 글을 새로 만든 보고를 가린다. */
function madeSince(store: Store, member: Member, since: string): string[] {
  const rows = store.db.query("SELECT id FROM files WHERE project_id = ? AND member_id = ? AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 20").all(member.projectId, member.id, since) as { id: string }[];
  return rows.map(r => r.id).filter(id => { const file = store.getFile(id); return !!file && kindOf(file) !== null; });
}
const kindOf = (file: FileDoc) => textKindOf(file.kind, file.path && basename(file.path)) ?? file.attachments.map(a => textKindOf(file.kind, a.name)).find(k => k) ?? null;
const FILE_ID = /(?<![A-Za-z0-9_-])f_[A-Za-z0-9_-]+/g;
const fileIdsIn = (text: string | null | undefined) => [...(text ?? "").matchAll(FILE_ID)].map(m => m[0]);

/**
 * 직원의 완료 보고를 저장하기 전에 지킬 글과 견준다(저장 거래 밖). 볼 것이 없거나 꺼졌으면 바로 null 이고, 고장 나면 broken 만 적고 null 이다.
 * 돌려보낼지는 정하지 않는다: 걸린 것(findings)을 checkPost 가 항목 검사와 함께 decideReturn 에 넘긴다.
 */
export async function reviewPostText(store: Store, member: Member, post: CheckedPost): Promise<TextReview | null> {
  if (member.kind !== "worker" || post.kind !== "완료") return null;
  const mode = checkModes(store, member.projectId).text;
  if (mode === "off") return null;
  try {
    const book = checksBook(store), deliveryIds = reportDeliveries(store, member);
    const said = new Map((post.results ?? []).map(r => [r.item.trim().replace(/^#/, ""), r]));
    const late = said.size ? lateItems(store, member, deliveryIds).map(l => ({ item: l.item, answer: null, name: l.name })) : [];
    const assigned = [...new Map([...late, ...book.assigned(deliveryIds, member.id)].map(a => [a.item.id, a])).values()].filter(a => a.item.state !== "replaced" && (a.item.range || book.keepsLinked(a.item.id).length));
    const claims = (id: string) => said.get(id)?.state === "done" || said.get(id)?.state === "answered";
    // 했다고(또는 답했다고) 답한 항목만 본다. 둘 다 항목을 끝낸다. 답이 하나도 없는 보고(항목 검사가 돌려보낸다)는 자료가 맞으면 함께 견줘 한 번에 알려 준다.
    const mine = assigned.filter(a => said.size ? claims(a.item.id) : !a.answer && a.item.state === "open").map((a): Named => ({ ...a.item, name: a.name }));
    if (!mine.length) return null;
    for (const item of new Map(mine.map(i => [`${i.sourceKind}:${i.sourceId}`, i])).values()) await ensureKeeps(store, member.projectId, item.sourceKind, item.sourceId);
    const look = new Look(store, member.projectId), { reader } = look;
    const found = new Map<string, { keep: KeepText; items: Named[]; linkedTo: string | null | undefined }>();
    for (const item of mine) for (const keep of keepsForItem(store, item, reader)) {
      const linkedTo = isOwn(keep, item) ? undefined : item.requestId, key = `${keep.id}:${linkedTo ?? ""}`, s = found.get(key) ?? { keep, items: [], linkedTo };
      s.items.push(item);
      found.set(key, s);
    }
    const scopes = [...found.values()].flatMap(({ keep, items, linkedTo }): Scope[] => {
      const all = textItemsOf(store, reader, keep, member.id, linkedTo), stateNow = (t: (typeof all)[number]) => said.get(t.item.id)?.state ?? t.state;
      const live = all.filter(t => stateNow(t) !== "not_ask"), others = all.filter(t => !items.some(i => i.id === t.item.id)), block = items.some(i => i.state === "open");
      const ended = live.filter(t => stateNow(t) === "done" || stateNow(t) === "answered"), waits = live.some(t => !stateNow(t));
      // '못 함'은 그 글의 문장을 맡은 항목일 때만 글이 비었다는 뜻이다. 섞인 지시('글자 키우기')를 못 했다고 다 쓴 글을 견주지 않으면 볼 때가 다시 오지 않는다.
      const refused = live.filter(t => stateNow(t) === "not_done" && (linkedTo !== undefined || holdsText(reader, keep, t.item)));
      const split = splitOf(store, reader, keep, member.id, linkedTo, (said.size ? ended : live).map(t => t.item), said.size ? [...live.filter(t => !stateNow(t)), ...refused].map(t => t.item) : []);
      const base = { keep, passed: linkedTo === undefined ? !!keep.passedAt : book.passedIn(keep.id, linkedTo), items, total: live.length, closed: ended.length, split, extra: [] as string[], made: [] as string[] };
      if (!said.size) {
        // 답 없이 온 완료: 이 지시들에서 이미 답한 것이 있거나 다른 지시의 것이 남았으면 나머지는 '아직'이다. 견줄 때가 아니다.
        return others.some(t => !t.state || t.links.some(l => l.state && deliveryIds.includes(l.deliveryId))) ? [] : [{ ...base, why: split ? "rest" : "whole", must: false, block }];
      }
      if (waits || (refused.length && keep.kind === "swap")) return [{ ...base, why: "part", must: false, block: false }];
      // 앞 보고에서 일부만 끝냈다고 넘어간 글이면 마지막 답이 '답함'이어도 이제 견준다(뒤에 다시 볼 때가 없다).
      if (items.some(i => said.get(i.id)?.state === "done") || (others.some(t => t.state === "done") && book.leftPartial(keep.id, member.id, linkedTo))) {
        // 앞선 보고에서 먼저 끝낸 항목의 자료도 이 글의 결과다.
        const extra = others.flatMap(t => t.links.flatMap(l => l.state ? [...fileIdsIn(l.ref), ...l.reportMessageId ? store.getReportReferences(member.projectId, l.reportMessageId)?.fileIds ?? [] : []] : []));
        return [{ ...base, why: split ? "rest" : "whole", must: true, block, extra }];
      }
      // 이 턴에 글을 새로 올렸으면 말만 '답함'일 수 있다.
      const made = madeSince(store, member, turnStartAt(store, member.id) ?? all.flatMap(t => t.links.map(l => l.createdAt)).sort()[0] ?? "");
      return [{ ...base, why: "answer", must: false, block, made }];
    });
    if (!scopes.length) return null;
    return await reviewScopes(look, mode, member, post, scopes, deliveryIds, said.size > 0);
  } catch (e) {
    noteBroken(store, { projectId: member.projectId, mode, place: "post", memberId: member.id, runId: runOf(store, member.id) }, e);
    return null;
  }
}

async function reviewScopes(look: Look, mode: TextReview["mode"], member: Member, post: CheckedPost, scopes: readonly Scope[], deliveryIds: string[], answered: boolean): Promise<TextReview> {
  const { store, book } = look, out: TextReview = { mode, findings: [], runs: [], passed: [], retired: [], reply: [], report: [] };
  const base = { memberId: member.id, runId: runOf(store, member.id) }, requestOf = (s: Scope) => s.items.find(i => i.requestId)?.requestId ?? null;
  // 고칠 칸(owner_words)이 없는 옛 도구를 든 세션은 견주지 않는다.
  if (!book.hasCheckTools(member.id)) {
    out.runs = scopes.map(s => ({ ...base, requestId: requestOf(s), keepId: s.keep.id, result: "not_compared", code: "old_tools" }));
    return out;
  }
  const live = new Map(look.swaps(true).map(s => [s.keep.id, s]));
  const refs = (post.results ?? []).flatMap(r => fileIdsIn(r.ref));
  // 이은 자료에 이미 새 판이 있으면 새 판과 견준다: 대표가 보는 것은 새 판이다.
  const linked = [...new Set([...post.fileIds ?? [], ...refs])].map(id => ({ id, now: newestOf(store, id) })), old = linked.filter(f => f.now !== f.id && store.getFile(f.id)?.projectId === look.projectId);
  const attached = await look.loadAll(linked.map(f => f.now)), newer = old.length ? [`이은 자료에 새 판이 있어 새 판과 견줬습니다: ${old.slice(0, 5).map(f => `#${f.id} → #${f.now}`).join(", ")}`] : [];
  const words = (post.ownerWords ?? []).map(w => ({ ...w, at: /^#?(kt_[A-Za-z0-9_-]+):(\+?)(\d+)$/.exec(w.piece.trim()) }));
  const unused = new Set(words);
  let room = SHOW_WORKER, spacing = 0;
  // 한 자료를 못 견주면 그 글의 지킬 글이 모두 같은 말을 한다. 모아서 한 번만 적는다.
  const blind = new Map<string, string[]>(), needFile: Record<"no_file" | "other_text", Scope[]> = { no_file: [], other_text: [] };

  for (const scope of scopes) {
    const { keep } = scope, swap = live.get(keep.id);
    if (keep.kind === "swap" && !swap) continue; // 나중에 온 바꾸기가 이겼다
    const { split } = scope, notYet = `항목 ${scope.total}개 중 ${scope.closed}개만 끝`, progress = { items: scope.total, answered: scope.closed, ...(scope.why === "part" ? { wait: true } : {}) };
    if (scope.why === "part" && swap) {
      out.runs.push({ ...base, requestId: requestOf(scope), keepId: keep.id, result: "not_compared", code: "partial", detail: progress });
      continue;
    }
    const lookAt = (files: readonly Candidate<FileRef>[]): Promise<Looked | null> => swap ? lookSwap(look, swap, files) : lookFull(look, keep, files, split);
    const newest = (ids: readonly string[]) => look.loadAll(ids.map(id => newestOf(store, id)));
    let l: Looked | null, { block } = scope;
    if (scope.why === "answer") {
      // 새로 만든 자료가 대표 글과 다를 때만 돌려보낸다. 확인하느라 이은 앞 자료가 다르거나 대조표에 설명이 섞인 것은 PM 에게 보이기만 한다.
      const made = await newest(scope.made), own = made.length ? await lookAt(made) : null, others = attached.filter(f => !made.some(m => m.file.id === f.file.id));
      block &&= own?.kind === "swap" ? own.result.verdict === "left" || own.result.verdict === "lost" : own?.kind === "full" && judgeFull(narrow(own, split).compared, { passed: scope.passed, asked: true }).missing.length > 0;
      const linkedLook = block ? null : await lookAt(others);
      l = linkedLook && (linkedLook.kind !== "none" || !own) ? linkedLook : own;
    } else {
      l = await lookAt(attached);
      // 이번에 이은 자료에 그 글이 없으면(마지막 항목의 확인 기록 등) 앞서 끝낸 항목의 자료를 본다.
      if (l?.kind === "none" && scope.extra.length && (l.reason === "no_file" || l.reason === "other_text")) { const before = await lookAt(await newest(scope.extra)); if (before && before.kind !== "none") l = before; }
    }
    if (!l) continue;
    const run = { ...base, requestId: requestOf(scope), keepId: keep.id, fileId: l.file?.id ?? null }, holds = scope.items.filter(i => i.state === "open").map(i => i.id);
    const find = (f: Omit<Finding, "mode" | "itemIds" | "keepIds" | "holds">) => { if (block) out.findings.push({ mode, itemIds: [], keepIds: [keep.id], holds, ...f }); };

    if (l.kind === "none") {
      if (!answered) continue;
      if (scope.why === "part") {
        out.runs.push({ ...run, fileId: null, result: "not_compared", code: "partial", detail: progress });
        out.report.push(`[지킬 글] ${keep.id}: ${notYet}나 아직 견주지 않았습니다`);
        continue;
      }
      if (!scope.must) {
        // 물음에 답만 한 보고다. 견줄 자료가 없는 것이 당연하다.
        out.runs.push({ ...run, fileId: null, result: "not_compared", code: "answer_only" });
        if (keep.kind === "full") out.report.push(`[지킬 글] ${keep.id}: 답만 있고 견줄 자료가 없습니다`);
        continue;
      }
      out.runs.push({ ...run, result: "not_compared", code: l.reason });
      if (l.reason !== "no_file") { const key = `자료 #${l.file?.id ?? ""} 를 견주지 못했습니다. ${WHY_NOT[l.reason]}`; blind.set(key, [...blind.get(key) ?? [], keep.id]); }
      if (scope.block && (l.reason === "no_file" || (l.reason === "other_text" && !scope.passed && !book.otherAsked(keep.id, member.projectId)))) needFile[l.reason].push(scope);
      continue;
    }

    if (l.kind === "swap") {
      const { verdict, left } = l.result, wrong = verdict === "left" || verdict === "lost";
      out.runs.push({ ...run, result: wrong || verdict === "few" ? "shown" : "pass", detail: { diffs: wrong ? 1 : 0, left, verdict } });
      if (verdict === "few") out.report.push(`[지킬 글] ${swapLine(l)}`);
      if (wrong) {
        out.report.push(`[지킬 글] 자료 #${l.file.id}: ${swapLine(l)}`);
        find({ code: "owner_text_changed", brief: `대표가 바꾸라고 한 말(${keep.id}:swap)`, fix: FIX_SWAP, detail: { left, verdict },
          what: [verdict === "left" ? `자료 #${l.file.id} 에 대표가 바꾸라고 한 말이 남았습니다.` : `자료 #${l.file.id} 에 대표가 바꿔 쓰라고 한 말이 없습니다.`, ...(room-- > 0 ? [swapLine(l)] : [])] });
      }
      continue;
    }

    // 대표 말로 풀기(5-5). 맞는 인용은 바로 적는다: 다른 까닭으로 돌려보내도 다시 대지 않아도 된다.
    const full: FullLook = l, bad: string[] = [], judge = (f: FullLook) => {
      const seen = narrow(f, split), part = scope.why === "part" || seen.left > 0 || seen.moved.size > 0, c = seen.compared;
      // 일부만 견줄 때는 '통과한 글이 얼마나 바뀌었나'를 재지 않는다. 답만 한 보고로 지킬 글을 내리지도 않는다(다른 자료를 확인한 것일 수 있다).
      const asked = scope.why === "part" || scope.why === "answer" || book.extraAsked(keep.id, deliveryIds), v = judgeFull(c, { passed: scope.passed && !part, asked });
      return { ...seen, part, v: scope.why === "answer" && v.verdict === "retire" ? { ...judgeFull(c, { passed: false, asked }), verdict: "pass" as const } : v };
    };
    const blocking = judge(full).v;
    let waived = false;
    for (const w of words) {
      if (w.at?.[1] !== keep.id) continue;
      unused.delete(w);
      const n = Number(w.at[3]), added = !!w.at[2];
      const targets = (added ? full.compared.added : full.compared.diffs).filter(d => d.n === n && !d.waived);
      if (!targets.length) continue; // 이미 고쳤거나 풀린 곳이다
      const { source } = full, verdict = checkOwnerWords(w.quote, n, { said: { id: source.id, kind: source.kind, body: source.body, at: source.at }, units: full.us }, look.said());
      if (verdict.ok) {
        for (const t of targets) book.addWaiver({ keepId: keep.id, piece: { start: t.start, end: t.end }, nowHash: t.nowHash, sourceKind: verdict.said.kind, sourceId: verdict.said.id, quote: verdict.quote, memberId: member.id });
        waived = true;
      } else if ([...blocking.missing, ...blocking.ask].some(d => targets.includes(d as Diff & Added))) bad.push(`- ${placeOf(keep.id, n, null, added)} "${quotedInline(clipLine(w.quote, 80))}": ${WORDS_WHY[verdict.why]}`);
    }
    // 풀린 곳이 생겼으면 다시 견준다.
    const plan = waived ? fullPlan(look, keep) : null, now = plan ? { ...full, compared: compare(look, keep, plan, full.doc) } : full, { compared: c, v, part, left, moved } = judge(now);
    const wrong = [...v.missing, ...v.ask, ...v.extra], numbers = { total: c.total, kept: c.kept, missing: v.missing.length, added: v.ask.length + v.extra.length, many: v.many, soft: v.tell.length,
      waived: c.diffs.filter(d => d.waived).length + c.added.filter(a => a.waived).length, spacing: c.spacing, pieces: wrong.slice(0, SHOW_APP).map(d => d.n) };
    const tells = v.tell.filter(d => moved.has(d.n)), diffs = wrong.length + tells.length;
    if (part && !diffs) out.runs.push({ ...run, fileId: null, result: "not_compared", code: "partial", detail: { ...progress, same: true } });
    else out.runs.push({ ...run, result: diffs ? "shown" : "pass", detail: { diffs, ...numbers, verdict: v.verdict, ...(part ? { ...progress, part: true, at: [...v.missing, ...tells].slice(0, SHOW_APP).map(d => d.n), addedAt: [...v.ask, ...v.extra].slice(0, SHOW_APP).map(a => a.n) } : {}) } });
    if (!part) { if (v.verdict === "retire") out.retired.push(keep.id); else if (v.clean) out.passed.push(keep.id); }
    out.report.push(...pmLines(look, { ...now, compared: c }, v));
    if (scope.why === "part") {
      out.report.push(`[지킬 글] ${keep.id}: ${notYet}났습니다. 끝낸 문장만 견줬습니다${diffs ? "" : ". 대표 글과 같습니다"}`);
      if (wrong.length) out.reply.push(`남은 항목이 있어 막지 않았지만 자료 #${full.file.id} 이 대표 글과 ${places(wrong.length)} 다릅니다. 모두 끝낸 보고 전에 고치세요: ${[...v.missing.map(d => placeOf(keep.id, d.n, d.page)), ...v.extra.map(a => placeOf(keep.id, a.n, a.page, true))].slice(0, SHOW_PM).join(", ")}${wrong.length > SHOW_PM ? ` 외 ${wrong.length - SHOW_PM}곳` : ""}`);
    } else if (part) {
      const shared = split!.shared, only = `이 자료에 있어야 할 문장만 견줬습니다${left ? `(자료에 없는 나머지 문장 ${left})` : ""}`;
      out.report.push(`[지킬 글] ${keep.id}: ${shared ? `다른 직원과 나눠 맡은 글이라 ${only}. 다 모이면 전체를 직접 견주세요` : `못 한 항목이 있어 ${only}`}`);
    }
    spacing += c.spacing;
    if (v.verdict !== "return" || !block) continue;
    const count = v.missing.length + v.ask.length;
    find({ code: "owner_text_changed", brief: `대표 글과 다른 곳 ${count}(${keep.id})`, fix: FIX_TEXT, detail: { ...numbers, fileId: full.file.id },
      what: [`자료 #${full.file.id} 이 대표가 준 글과 ${places(count)} 다릅니다.`, ...wrongLines(keep.id, v.missing, v.ask, room)],
      ...(v.ask.length ? { onReturn: () => book.noteExtraAsked(keep.id, deliveryIds) } : {}) });
    room -= Math.min(room, count);
    if (bad.length) find({ code: "owner_words_invalid", brief: "근거로 쓸 수 없는 대표 말", fix: FIX_WORDS, what: ["근거로 쓸 수 없는 대표 말입니다.", ...bad] });
  }
  if (newer.length && out.runs.some(r => r.result !== "not_compared")) out.report.unshift(`[지킬 글] ${newer[0]}`);
  for (const f of out.findings) if (f.code === "owner_text_changed") { f.what.push(...newer.splice(0)); break; }
  for (const [why, keeps] of blind) out.report.push(`[지킬 글] ${keeps.join(", ")}: ${why}`);
  for (const reason of ["no_file", "other_text"] as const) {
    const list = needFile[reason], keepIds = list.map(s => s.keep.id), items = new Map(list.flatMap(s => s.items.map(i => [i.id, i])));
    if (!list.length) continue;
    out.findings.push({ mode, code: "item_needs_file", itemIds: [], keepIds, holds: [...items.values()].filter(i => i.state === "open").map(i => i.id), brief: `지킬 글과 견줄 자료 없음(${keepIds.join(", ")})`, fix: FIX_FILE,
      ...(reason === "other_text" ? { detail: { other: keepIds } } : {}),
      what: [reason === "other_text" ? "보고에 이은 자료에 대표가 그대로 쓰라고 준 글이 절반도 없습니다." : "대표가 그대로 쓰라고 준 글이 붙은 항목인데 견줄 자료가 없습니다.",
        ...[...items.values()].map(i => `- ${i.id}${i.name ?? i.text ? ` ${i.name ?? i.text}` : ""} · 지킬 글 ${list.filter(s => s.items.includes(i)).map(s => s.keep.id).join(", ")}`)] });
  }
  if (spacing) out.reply.push(`띄어쓰기가 다른 곳 ${spacing}(막지 않음)`);
  if (unused.size) out.reply.push(`쓰지 않은 owner_words: ${[...unused].slice(0, 5).map(w => clipLine(w.piece, 60)).join(", ")}(이 보고에서 견준 전문의 조각 번호가 아닙니다)`);
  if (mode === "watch") { out.reply = []; out.report = []; }
  return out;
}

/** 받은 보고의 결과를 적는다(보고를 저장하는 거래 안). 통과한 때와 내리기는 watch 에서도 적는다: 켠 뒤와 같은 잣대로 세어 보려는 것이다. */
export function saveTextReview(store: Store, member: Member, review: TextReview | null): { reply: string[]; report: string[] } {
  if (!review) return { reply: [], report: [] };
  try {
    store.transaction(() => {
      const book = checksBook(store);
      for (const run of review.runs) book.record({ ...run, projectId: member.projectId, mode: review.mode, place: "post" });
      for (const id of review.passed) book.keepPassed(id);
      for (const id of review.retired) book.dropKeep(id, { reason: "많이 바뀜" });
      if (review.mode === "on") touchRequests(store, review.runs.map(r => r.requestId));
    });
    return review;
  } catch (e) {
    noteBroken(store, { projectId: member.projectId, mode: review.mode, place: "post", memberId: member.id }, e);
    return { reply: [], report: [] };
  }
}
function touchRequests(store: Store, ids: readonly (string | null | undefined)[]): void {
  for (const id of new Set(ids)) if (id) secretaryBook(store).touch(id);
}

// ---- 자료(file)와 결재 카드(ask): 막지 않는다 ----

/** 자료 하나를 이 프로젝트의 지킬 글과 견준다. 절반 넘게 겹치는 전문과, 그 자료를 보고 한 바꾸기만이다. 이 턴에 맡은 전문은 못 견준 것도 준다. */
async function lookFile(look: Look, member: Member, fileId: string): Promise<{ looks: Looked[]; requestOf: (keep: KeepText) => string | null }> {
  const { store, book } = look, mine = member.kind === "worker" ? book.assigned(reportDeliveries(store, member), member.id).map(a => a.item).filter(i => i.state !== "replaced" && (i.range || book.keepsLinked(i.id).length)) : [];
  for (const item of mine) await ensureKeeps(store, look.projectId, item.sourceKind, item.sourceId);
  const turn = new Set(mine.flatMap(i => keepsForItem(store, i, look.reader)).map(k => k.id)), file = await look.load(fileId), looks: Looked[] = [];
  // 이 턴에 맡은 항목이 앞 요청의 글을 이은 것이면 그 결과는 지금 요청의 것이다.
  const requestOf = (keep: KeepText) => mine.find(i => !isOwn(keep, i) && i.requestId && book.keepsLinked(i.id).some(k => k.id === keep.id))?.requestId ?? book.itemsOfSource(keep.sourceKind, keep.sourceId).find(i => i.requestId)?.requestId ?? null;
  if (!file) return { looks, requestOf };
  for (const keep of book.keeps(look.projectId)) {
    if (keep.kind !== "full") continue;
    const l = await lookFull(look, keep, [file]);
    if (l && (l.kind !== "none" || turn.has(keep.id))) looks.push(l);
  }
  for (const live of look.swaps(true)) {
    const l = await lookSwap(look, live, [file], turn.has(live.keep.id));
    if (l.kind !== "none") looks.push(l);
  }
  return { looks, requestOf };
}

/** 자료나 카드를 견준 결과를 적고, 직원에게 알릴 줄을 돌려준다. */
function noteFileLooks(look: Look, member: Member, mode: TextReview["mode"], place: CheckPlace, looks: readonly Looked[], requestOf: (keep: KeepText) => string | null): string[] {
  const { book } = look, lines: string[] = [];
  let room = SHOW_WORKER;
  look.store.transaction(() => {
    for (const l of looks) {
      const run = { projectId: look.projectId, mode, place, memberId: member.id, requestId: requestOf(l.keep), keepId: l.keep.id, fileId: l.file?.id ?? null };
      if (l.kind === "none") { book.record({ ...run, result: "not_compared", code: l.reason }); continue; }
      if (l.kind === "swap") {
        const wrong = l.result.verdict === "left" || (l.result.verdict === "lost" && !swapClosed(look, l.keep));
        book.record({ ...run, result: wrong ? "shown" : "pass", detail: { diffs: wrong ? 1 : 0, left: l.result.left, verdict: l.result.verdict } });
        if (wrong && room-- > 0) lines.push(swapLine(l));
        continue;
      }
      // 카드와 자료에서는 되묻지 않으니 낀 문장도 다른 곳으로 센다.
      const v = judgeFull(l.compared, { passed: !!l.keep.passedAt, asked: true }), count = v.missing.length + v.extra.length;
      book.record({ ...run, result: count ? "shown" : "pass", detail: { diffs: count, total: l.compared.total, kept: l.compared.kept, missing: v.missing.length, added: v.extra.length, many: v.many, soft: v.tell.length } });
      if (count) { lines.push(`대표가 준 글 ${l.keep.id} 과 ${places(count)} 다릅니다.`, ...wrongLines(l.keep.id, v.missing, v.extra, room)); room -= Math.min(room, count); }
    }
  });
  return lines;
}

/**
 * 자료를 올린 뒤 지킬 글과 견줘 도구 답에 붙일 줄을 만든다(on 일 때만 줄이 있다). 자료는 이미 저장됐고, 막지 않는다.
 * 열린 결재 카드가 이 자료로 옮겨 왔으면 그 카드의 표시도 새로 한다.
 */
export async function checkFile(store: Store, member: Member, fileId: string): Promise<string[]> {
  const mode = checkModes(store, member.projectId).text;
  if (mode === "off") return [];
  try {
    const cards = (store.db.query("SELECT id FROM decisions WHERE project_id = ? AND status = 'open' AND file_id = ?").all(member.projectId, fileId) as { id: string }[]).map(r => r.id);
    const look = new Look(store, member.projectId), { looks, requestOf } = await lookFile(look, member, fileId);
    // 못 견준 것은 카드에서만 뜻이 있다('같음'이라고 하지 않으려는 것이다).
    const lines = noteFileLooks(look, member, mode, cards.length ? "ask" : "file", cards.length ? looks : looks.filter(l => l.kind !== "none"), requestOf);
    if (mode !== "on") return [];
    if (looks.length) for (const id of cards) store.refreshDecision(id);
    return lines.length ? [...lines, "보고하기 전에 고치면 됩니다. 대표가 바꾸라고 한 곳이면 완료 보고의 owner_words 에 조각 번호와 대표의 말을 글자 그대로 넣으세요."] : [];
  } catch (e) {
    noteBroken(store, { projectId: member.projectId, mode, place: "file", memberId: member.id }, e);
    return [];
  }
}

/** 결재 카드가 올라간 뒤 따로, 붙은 자료를 견줘 카드에 표시한다. 카드를 붙잡지 않는다. */
export function checkAskLater(store: Store, member: Member, decision: Decision): void {
  const mode = decision.fileId ? checkModes(store, member.projectId).text : "off";
  if (mode === "off") return;
  setTimeout(() => { void (async () => {
    try {
      const look = new Look(store, member.projectId), { looks, requestOf } = await lookFile(look, member, decision.fileId!);
      noteFileLooks(look, member, mode, "ask", looks, requestOf);
      if (mode !== "on" || !looks.length) return;
      store.refreshDecision(decision.id);
      touchRequests(store, looks.map(l => requestOf(l.keep)));
    } catch (e) {
      try { store.db.query("SELECT 1").get(); } catch { return; } // 서버를 닫는 사이다
      noteBroken(store, { projectId: member.projectId, mode, place: "ask", memberId: member.id }, e);
    }
  })(); }, 0).unref();
}

// ---- 0.4.0 A-2 결재 답을 근거로: 대표 글을 이렇게 바꿔도 되는지 물을 때 조각과 선택지를 이어 둔다 ----

/** ask 도구의 owner_text 한 칸: 이 선택지를 고르면 그 조각을 지금 자료의 글대로 둔다. */
export interface OwnerTextArg { piece: string; option: string }
/** 카드에 붙일 것. detail 은 대표 글과 바꾼 글을 붙인 배경, save 는 카드를 만드는 거래 안에서 부른다. note 는 도구 답에 붙일 글이다. */
export interface AskPieces { detail: string | undefined; save: (decisionId: string) => void; note: string }

/**
 * ask 의 owner_text 를 카드를 만들기 전에 자료와 견줘 본다(거래 밖). 지금 정말 다른 자리만 받는다: 카드에는 서버가 대표 글과 바꾼 글을 그대로 붙인다.
 * 글자 비교가 on 이 아니면 다른 곳을 직원에게 보인 적도 없으므로 카드를 막지 않고 이 칸만 버린다.
 */
export async function ownerTextAsk(store: Store, member: Member, input: { detail?: string; fileId?: string | null; options?: readonly DecisionOption[]; items?: readonly unknown[]; ownerText?: readonly OwnerTextArg[] }): Promise<AskPieces | null> {
  const asked = input.ownerText ?? [];
  if (!asked.length) return null;
  const unused = (why: string): AskPieces => ({ detail: input.detail, save: () => {}, note: ` owner_text 는 쓰지 않았습니다(${why}).` });
  if (checkModes(store, member.projectId).text !== "on") return unused("대표 글과 견주는 검사가 꺼져 있거나 적기만 합니다");
  if (!checksBook(store).canNotePieces()) return unused("서버에 적어 둘 자리가 없습니다");
  const refuse = (why: string) => new ApiError(400, `owner_text 를 받을 수 없습니다. ${why}. 고치거나 owner_text 를 빼고 다시 부르세요`, "owner_words_invalid");
  if (input.items?.length) throw refuse("여러 결정을 담은 카드(items)에는 쓸 수 없습니다. 이 결정만 따로 물으세요");
  if (!input.fileId) throw refuse("바꾼 글이 든 자료를 file_id 로 이으세요");
  try {
    const look = new Look(store, member.projectId), file = await look.load(newestOf(store, input.fileId)), looks = new Map<string, FullLook>();
    if (!file) throw refuse(`자료를 찾을 수 없습니다: ${input.fileId}`);
    const pieces: { option: string; keepId: string; piece: Range; nowHash: string }[] = [], shown = new Map<string, { was: string | null; now: string | null }>();
    for (const { piece, option } of asked) {
      const at = /^#?(kt_[A-Za-z0-9_-]+):(\+?)(\d+)$/.exec(piece.trim()), keep = at ? look.book.keep(at[1]!) : null;
      if (!at || !keep?.on || keep.projectId !== member.projectId || keep.kind !== "full") throw refuse(`조각 번호가 아닙니다: ${clipLine(piece, 60)}. 자료를 올렸을 때나 보고를 돌려받았을 때 알려 준 번호(kt_…:12, 낀 문장은 kt_…:+12)를 넣으세요`);
      if (!input.options?.some(o => o.k === option)) throw refuse(`이 카드에 없는 선택지입니다: ${clipLine(option, 60)}`);
      const l = looks.get(keep.id) ?? await lookFull(look, keep, [file]);
      if (l?.kind !== "full") throw refuse(`자료 #${file.file.id} 를 ${keep.id} 와 견줄 수 없습니다. ${WHY_NOT[l?.reason ?? "other_text"]}`);
      looks.set(keep.id, l);
      const n = Number(at[3]), targets = (at[2] ? l.compared.added : l.compared.diffs).filter(d => d.n === n && !d.waived);
      if (!targets.length) throw refuse(`${keep.id}:${at[2]}${n} 은 지금 자료 #${file.file.id} 에서 대표 글과 다르지 않습니다`);
      for (const d of targets) {
        pieces.push({ option, keepId: keep.id, piece: { start: d.start, end: d.end }, nowHash: d.nowHash });
        shown.set(`${keep.id}:${d.start}:${d.end}:${d.nowHash}`, { was: "was" in d ? d.was : null, now: d.now });
      }
    }
    // 받는 이가 대표라 보고 언어로 쓴다. 글은 AI 가 옮기지 않고 서버가 원문과 자료에서 자른다.
    const [was, now, none] = textLang(store.reportLang()) === "en" ? ["Your text", "Changed text", "(none)"] : ["대표님 글", "바꾼 글", "(없음)"];
    // 대표가 못 본 글까지 받아들인 것이 되지 않게, 길어도 자르지 않는다.
    const whole = (text: string | null) => text === null ? none : clipLine(text, Infinity);
    const lines = [...shown.values()].map(s => `${was}: ${whole(s.was)}\n${now}: ${whole(s.now)}`);
    return { detail: [input.detail, ...lines].filter(Boolean).join("\n\n"), note: "", save: decisionId => { look.book.notePieces(decisionId, member.id, pieces); } };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // 견주다 고장 났다: 결재는 그대로 올린다. 대표가 답해도 저절로 풀리지는 않는다.
    noteBroken(store, { projectId: member.projectId, mode: "on", place: "ask", memberId: member.id, runId: runOf(store, member.id) }, e);
    return unused("대표 글과 견주지 못했습니다");
  }
}

// ---- 9-1 읽기 ----

/** 앱에 싣는 요청에 항목 수와 다른 곳의 수를 더한다. 항목 검사가 on 이 아니면 받은 그대로다. */
export function withItemCounts(store: Store, request: OwnerRequest): OwnerRequest {
  const modes = checkModes(store, request.projectId);
  if (modes.items !== "on") return request;
  const book = checksBook(store), { counts, openNames, notDone, shown } = book.overview(request.id), loose = shown ? looseWords(store, request.projectId, request.id) : [], textDiffs = modes.text === "on" ? countDiffs(book.requestTexts(request.id)) : 0;
  // 센 것은 다 끝났는데 나누지 않은 말이 남았으면 수를 싣지 않는다('2/2 끝'으로 보이지 않게). 못 한 것이 있으면 그것을 알려야 하니 싣는다.
  const counted = shown && !(loose.length && !counts.open && !counts.notDone);
  return {
    ...request,
    ...(counted ? { itemCounts: counts } : {}),
    ...(counted && openNames.length ? { openItemNames: openNames.slice(0, 3) } : {}),
    ...(notDone.length ? { notDoneItems: notDone.slice(0, 3) } : {}),
    ...(textDiffs ? { textDiffs } : {}),
  };
}

/** 요청 하나의 항목 목록(GET …/requests/:requestId/items). 검사가 on 이 아니면 모두 비어 있다. */
export async function requestItems(store: Store, request: OwnerRequest): Promise<RequestItemsResult> {
  const modes = checkModes(store, request.projectId);
  if (modes.items !== "on") return { items: [], skipped: [], texts: [] };
  const book = checksBook(store), look = new Look(store, request.projectId), texts: RequestTextCheck[] = [];
  if (modes.text === "on") for (const run of book.requestTexts(request.id)) {
    const text = await textCheckOf(look, book.keep(run.keepId!)!, run.fileId, run.result === "not_compared" ? PASSED_OVER.includes(run.code) ? "no_file" : run.code as TextNotComparedReason : null, run.result === "pass", run.detail.part ? run.detail : null);
    // 바꾸기는 여럿일 수 있다. 다 된 것과, 같은 자료를 못 견줬다고 이미 말한 것은 되풀이하지 않는다.
    if (text && !(text.swap && (text.compared === "same" || (text.compared === "not_compared" && texts.some(t => t.fileId === text.fileId && t.compared === "not_compared"))))) { const { swap: _, ...row } = text; texts.push(row); }
  }
  return { ...book.listing(request.id), texts };
}

const appText = (text: string | null) => text === null ? null : clipLine(text, APP_TEXT_MAX - 1);
async function textCheckOf(look: Look, keep: KeepText, fileId: string | null, reason: TextNotComparedReason | null, passed: boolean, part: { at?: unknown; addedAt?: unknown } | null): Promise<(RequestTextCheck & { swap: boolean }) | null> {
  const file = fileId ? await look.load(fileId) : null;
  const row = { keepId: keep.id, fileId: file?.file.id ?? null, fileName: file?.file.title ?? null, swap: keep.kind === "swap" }, none = (why: TextNotComparedReason) => ({ ...row, compared: "not_compared" as const, reason: why, diffs: [] });
  if (reason) return none(reason);
  if (!file) return none("no_file");
  if (!file.doc) return none("few_letters");
  if (keep.kind === "swap") {
    const live = look.swaps(false).find(s => s.keep.id === keep.id);
    if (!live) return null;
    const { verdict, sample } = judgeSwap(live.swap, null, file.doc);
    return verdict === "ok" || (verdict === "lost" && passed) ? { ...row, compared: "same", diffs: [] } : { ...row, compared: "different", diffs: [{ was: appText(live.line), now: appText(sample) }] };
  }
  const plan = fullPlan(look, keep);
  if (!plan) return null;
  const compared = compare(look, keep, plan, file.doc), l: FullLook = { kind: "full", keep, ...plan, file: file.file, doc: file.doc, compared };
  // 설명이 섞인 자료(낀 문장이 많음)는 그 문장들을 늘어놓지 않는다.
  const { many } = judgeFull(compared, { passed: !!keep.passedAt, asked: true });
  // 일부만 견준 결과면 그때 다르다고 본 곳만 보인다. 아직 안 한 문장까지 '빠짐'으로 보이지 않게.
  const listed = (list: unknown, n: number) => Array.isArray(list) && list.includes(n);
  const seen = part ? [...compared.diffs.filter(d => listed(part.at, d.n)), ...compared.added.filter(a => listed(part.addedAt, a.n))] : [...compared.diffs, ...compared.added.filter(a => a.waived || !many)];
  const all = seen.map(d => {
    const words = ownerWordsOf(look, l, d);
    return { was: appText("was" in d ? d.was : null), now: appText(d.now), ...(d.page === null ? {} : { page: d.page }), ...(words ? { ownerWords: appText(words)! } : {}) };
  });
  // 시키지 않은 곳을 먼저 보인다: 쉰 곳을 넘어도 그것이 잘리지 않는다.
  const diffs = [...all.filter(d => !d.ownerWords), ...all.filter(d => d.ownerWords)].slice(0, SHOW_APP);
  return { ...row, compared: diffs.length ? "different" : "same", diffs };
}
