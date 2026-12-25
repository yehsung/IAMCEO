// 0.4.0: 비서의 지난 기록 찾기(recall)가 읽는 자리. 한 프로젝트의 대표 말·결정·결재·요청·보고·자료·알아 둘 것을 종류마다 나누어 읽는다.
// - SQLite 질의가 도는 동안 서버가 멈추므로 글은 조각으로 읽고 사이에 이벤트 루프로 돌려준다. 시간을 넘기면 멈추고 못 본 것을 알린다.
//   작은 표와 종류마다 가장 새 조각은 시간과 상관없이 본다. 시간은 찾는 데 쓴 것만 센다: 서버가 바빠 차례를 기다린 것까지 세면 글이 몇 없어도 하나도 못 보고 없다고 하게 된다.
// - 대화의 글은 모두 recallable 을 지난다. 결정·결재에 옮겨 적은 대표 원문은 ownerWordsStay 로 확인한 것만 보이고 맞춘다.
// - 누가 한 말인지 섞지 않는다: 줄마다 대표·비서·팀 가운데 누구의 말인지, 결재는 누가 답했는지 적는다.
import type { DecisionItem, DecisionOption, MessageSource, OwnerRequestStage } from "../shared/types.ts";
import { parseItems } from "./decision-items.ts";
import { dayText } from "./delivery-text.ts";
import { gitHubNote } from "./github-context.ts";
import { letters, quotePlaces, sentencesOf } from "./checks/pieces.ts";
import { dateOf, endedMemories } from "./memory-until.ts";
import { memoryOn } from "./owner-memory-read.ts";
import { v040On } from "./project-flow.ts";
import { activeNotes } from "./project-notes.ts";
import { REQUEST_CLOSED_BY } from "./project-rules.ts";
import { cutsOf, forgottenWords, ownerWordsStay, quoteStays, recallable } from "./recall-cuts.ts";
import { around, bodyForms, looseForm, matchWords, type Match, type Wanted } from "./recall-match.ts";
import { reviewOf } from "./review-notes.ts";
import { hideSecrets, mentionsPassword } from "./said-secrets.ts";
import { originsOf, spokenNow } from "./schedule-consent.ts";
import { confirmedQuestion } from "./secretary-asked.ts";
import { PM_LABEL } from "./secretary.ts";
import { refreshFileSearchIndex, type Store } from "./store.ts";

export type RecallOnly = "owner" | "decisions" | "reports" | "files";
/** 맞은 정도가 같을 때 결과에 나오는 차례이기도 하다. 지금 결정은 맞은 정도와 상관없이 맨 위에 묶는다: 옛말을 먼저 읽고 그것으로 답하지 않게. */
const KINDS = ["note", "rule", "owner", "decision", "past_rule", "request", "report", "secretary", "file"] as const;
export type RecallKind = (typeof KINDS)[number];
/** 대화의 글을 훑는 종류. 글이 쌓일수록 오래 걸린다. */
const LONG: ReadonlySet<RecallKind> = new Set(["owner", "report", "secretary"]);
const ONLY: Record<RecallOnly, readonly RecallKind[]> = { owner: ["owner"], decisions: ["rule", "decision", "past_rule"], reports: ["request", "report"], files: ["file"] };
/** 기간만 주었을 때: 끝난 요청, 결정, 결재. */
const TIMELINE: readonly RecallKind[] = ["rule", "past_rule", "decision", "request"];
export const KIND_NAMES: Record<RecallKind, string> = { note: "알아 둘 것", rule: "지금 결정", owner: "대표 말", decision: "결재", past_rule: "지난 결정", request: "요청", report: "보고", secretary: "비서 말", file: "자료" };

export interface Hit { kind: RecallKind; source: MessageSource; match: Match; label: string; text: string; /** 맞은 말이 기간이 끝난 기억의 바탕이다. */ ended?: true }
export interface Asked {
  wanted: readonly Wanted[];
  /** ISO. to 는 그때보다 앞. */
  from: string | null;
  to: string | null;
  only: RecallOnly | null;
  /** 이번 턴에 받은 대표 글과, 이번 턴이 시작한 때(그 뒤의 비서 글은 찾지 않는다). */
  skip: ReadonlySet<string>;
  before: string | null;
}
export interface Found { hits: Hit[]; /** 시간이 모자라 다 못 본 종류. */ missed: string[]; /** 못 본 글이 시작하는 날(YYYY-MM-DD). 종류마다 다르면 가장 늦은 날. */ resume: string | null; notes: string[]; /** 한 종류라도 한도를 넘어 새것만 봤는가. */ capped: boolean }

/**
 * 종류마다 이만큼까지만 읽어 견준다. 글은 조각마다 chunk 줄을 훑는다.
 * 글에는 색인을 두지 않는다. 지어낸 글(평균 1.2KB)로 재면 글이 늘어도 한 번에 서버를 멈추는 시간은 그대로고(질의 20ms대, 맞은 글을 읽는 일까지 80ms대) 모두 훑는 데 5천 개 45ms, 2만 개 180ms, 4만 개 365ms 였다.
 * 두 글자 색인은 글만 고르는 데 10~45ms 로 빠르지만 DB 가 27~30% 커지고 글을 쓰고 고치고 잊을 때마다 맞춰야 한다. budgetMs 를 4만 개까지 드는 값으로 두는 쪽이 낫다.
 */
export const RECALL_READ = { candidates: 300, /** 낱말마다 본문을 읽을 자료 수. */ files: 20, chunk: 3_000, budgetMs: 400 };

const squashSql = (column: string): string => `replace(replace(replace(lower(${column}), ' ', ''), char(10), ''), char(9), '')`;
const iso = (ms: number): string => new Date(ms).toISOString();
export const secretFree = (text: string | null | undefined): string => text ? hideSecrets(text) : "";
export const said = (text: string, wanted: readonly Wanted[] = [], max = 160): string => `"${around(text, wanted, max).replace(/"/g, "'")}"`;

/** 기다린 시간까지 이만큼 지나면 더 오래된 조각은 보지 않는다. */
const WAIT_MS = 5_000;
/** 이만큼 일했으면 이벤트 루프로 돌려준다. 더 짧은 일은 이어서 한다: 바쁜 서버에서는 한 번 돌려줄 때마다 오래 기다린다. */
const SLICE_MS = 10;
/** 종류를 정하지 않았을 때 낱말마다 본문을 볼 자료 수. */
const BODY_FILES = 4;

export interface Row { id: string; project_id: string; at: string; mine: number; member_id: string | null; who: string; kind: string; title: string; body: string; channel: string | null; reply_to: string | null; target_member_id: string | null; target_name: string | null; choices_json: string | null; recall_cuts_json: string | null }
const ROW = "id, project_id, at, mine, member_id, who, kind, title, body, channel, reply_to, target_member_id, target_name, choices_json, recall_cuts_json";

/** 이 글에서 대표가 쓴 말. 코드 의견과 GitHub 글은 대표가 쓴 부분만 남긴다(파일 이름과 저장소 이름은 대표의 말이 아니다). */
export function spokenText(store: Pick<Store, "db">, row: Row): string | null {
  const left = recallable(row);
  if (!left || !row.mine) return left && [left.title, left.body].filter(Boolean).join("\n");
  const review = reviewOf(store.db, row.id), github = review ? null : gitHubNote(store.db, row.id);
  const own = review ? [review.note ?? "", ...review.items.map(item => item.text)] : github ? [github.said, github.note] : null;
  if (!own) return [left.title, left.body].filter(Boolean).join("\n");
  const stays = own.filter(text => text && (!row.recall_cuts_json || quoteStays(store, row.id, text)));
  return stays.length ? stays.map(hideSecrets).join("\n") : null;
}

/** 이 대표 글이 비서의 물음에 짧게 답한 것이면 그 물음과 함께 보인다('네'만으로는 무엇을 골랐는지 모른다). */
export function pickedText(store: Store, row: Row): { label: string; question: string } | null {
  // 팀장에게 한 말은 비서가 물은 것의 답이 아니다.
  if (row.channel !== null || row.target_member_id) return null;
  const asked = confirmedQuestion(store, { id: row.id, projectId: row.project_id, at: row.at, body: row.body, mine: true });
  if (!asked || quoteStays(store, asked.id, asked.text) === false) return null;
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  return { label: asked.choices.some(choice => flat(choice) === flat(row.body)) ? "대표가 고름" : "대표가 답함", question: hideSecrets(asked.text) };
}

const who = (store: Store, row: Pick<Row, "member_id" | "who">): string => {
  const member = row.member_id ? store.getMember(row.member_id) : null;
  return member?.kind === "conductor" ? PM_LABEL : member?.name ?? row.who ?? "팀";
};
/** 대화 글 하나를 결과 한 줄로. 맞는 말이 없거나 보일 말이 없으면 null. */
export function messageHit(store: Store, row: Row, secretaryId: string, wanted: readonly Wanted[]): Hit | null {
  const text = spokenText(store, row);
  if (!text?.trim()) return null;
  const by = row.mine ? "owner" as const : row.member_id === secretaryId ? "secretary" as const : "team" as const;
  const source: MessageSource = { kind: "message", id: row.id, at: row.at, by }, picked = by === "owner" ? pickedText(store, row) : null;
  const match = matchWords(picked ? `${picked.question}\n${text}` : text, wanted);
  if (wanted.length && !match.words) return null;
  if (picked) return { kind: "owner", source, match, label: picked.label, text: `물음: ${said(picked.question, wanted, 110)} → ${said(text, wanted, 60)}` };
  const label = by === "owner" ? row.target_member_id ? `대표가 ${clip(row.target_name || "팀", 20)}에게 한 말` : "대표 말" : by === "secretary" ? "비서 말" : `보고 · ${clip(who(store, row), 20)}`;
  const over = by === "owner" ? endedPart(store, row.id, text, wanted) : null;
  return { kind: by === "owner" ? "owner" : by === "secretary" ? "secretary" : "report", source, match, label: over ? `${label}, ${over.label}` : label, text: said(text, wanted), ...over?.met ? { ended: true } : {} };
}
/** 기억해 달라는 부탁뿐인 문장. */
const asksMemory = (text: string): boolean => letters(text) <= 14 && /^[\s,.]*(?:(?:그리고|이건|이거|이것|그건|꼭|잘|좀)\s*)*(?:기억|외워|적어|알아)/.test(text);
/**
 * 이 대표 글로 적은 기억의 기간이 끝났다는 표시. 한 글에 다른 말이 함께 있으면 어느 말의 기간이 끝났는지 적는다: 함께 말한 결정까지 끝난 것으로 읽지 않게.
 * met 은 찾은 낱말이 그 말이 든 문장에 있는가.
 */
function endedPart(store: Store, messageId: string, text: string, wanted: readonly Wanted[]): { label: string; met: boolean } | null {
  const memories = memoryOn(store) ? endedMemories(store.db, messageId) : [];
  if (!memories.length) return null;
  const until = (memory: { until: string }) => dayText(`${memory.until}T12:00:00`), found = memories.map(memory => quotePlaces(text, memory.quote)), places = found.flat(), sentences = sentencesOf(text);
  const left = text.split("");
  for (const { start, end } of places) left.fill(" ", start, end);
  const rest = sentences.map(s => left.slice(s.start, s.end).join("")).filter(part => letters(part) && !asksMemory(part));
  // 옮겨 적은 말을 이 글에서 못 찾으면, 한 문장뿐일 때만 그 말로 본다.
  if (rest.length <= (places.length ? 0 : 1)) return { label: `${until(memories.reduce((x, y) => x.until > y.until ? x : y))}까지로 기억했고 그 기간은 끝남`, met: true };
  const near = sentences.filter(s => places.some(p => s.start < p.end && p.start < s.end)).map(s => s.text).join("\n");
  return { label: `이 가운데 ${memories.slice(0, 2).map((memory, i) => `'${clip(secretFree(found[i]!.length ? memory.quote : memory.text), 40).replace(/'/g, "")}'(${until(memory)}까지로 기억함)`).join(", ")}만 기간이 끝남`, met: !wanted.length || !places.length || matchWords(near, wanted).words > 0 };
}
const clip = (text: string, max: number): string => around(text, [], max);

export interface RuleRow { id: string; text: string; quote: string; source_id: string | null; created_at: string; removed_at: string | null; removed_by: string | null; remove_quote: string | null; reason: string | null; superseded_by: string | null }
export const ruleRow = (store: Pick<Store, "db">, projectId: string, id: string): RuleRow | null => store.db.query<RuleRow, [string, string]>("SELECT * FROM project_rules WHERE id = ? AND project_id = ?").get(id, projectId);
/** 이 결정을 대신해 지금 살아 있는 결정. 없으면 null. */
export function rulesNow(store: Pick<Store, "db">, projectId: string, row: RuleRow): RuleRow | null {
  const seen = new Set([row.id]);
  let at: RuleRow | null = row;
  while (at?.superseded_by && !seen.has(at.superseded_by)) { seen.add(at.superseded_by); at = ruleRow(store, projectId, at.superseded_by); }
  return at && at !== row && !at.removed_at ? at : null;
}
export const ruleLabel = (row: RuleRow): string => !row.removed_at ? "결정, 지금" : `결정, ${dayText(row.removed_at)}에 ${row.superseded_by ? "바뀜" : row.removed_by === REQUEST_CLOSED_BY && !row.remove_quote ? "그 일이 끝나 내려감" : "빼서 지금은 따르지 않음"}`;
function ruleHit(store: Store, projectId: string, row: RuleRow, wanted: readonly Wanted[]): Hit | null {
  const quote = ownerWordsStay(store, projectId, row.source_id, row.quote) ? secretFree(row.quote) : "", text = secretFree(row.text), reason = secretFree(row.reason);
  const match = matchWords([text, quote, reason].join("\n"), wanted);
  if (wanted.length && !match.words) return null;
  const now = row.removed_at ? rulesNow(store, projectId, row) : null;
  return { kind: row.removed_at ? "past_rule" : "rule", source: { kind: "rule", id: row.id, at: row.created_at }, match, label: ruleLabel(row),
    text: [`정리한 말: ${around(text, wanted, 90)}`, ...quote ? [`대표 원문: ${said(quote, wanted, 70)}`] : [], ...reason ? [`까닭(비서가 적음): ${clip(reason, 50)}`] : [], ...now ? [`지금은: ${clip(secretFree(now.text), 60)}`] : []].join(" / ") };
}

export interface DecisionRow { id: string; project_id: string; title: string; detail: string; options: string; status: string; choice: string | null; note: string | null; created_at: string; answered_at: string | null; closed_at: string | null; close_kind: string | null; close_reason: string | null; close_quote: string | null; answered_by: string | null; answer_source_message_id: string | null; answer_quote: string | null; items_json: string | null; member_id: string | null; retired_at?: string | null }
const parsed = <T>(json: string | null, or: T): T => { try { return json ? JSON.parse(json) as T : or; } catch { return or; } };
const chosen = (options: readonly DecisionOption[], choice: string | null): string => choice === null ? "" : options.find(o => o.k === choice)?.label ?? choice;
const decidedAt = (row: DecisionRow): string => row.answered_at ?? row.closed_at ?? row.created_at;
/** 결재에서 정해진 것을 말한 이와 함께 푼 것. */
export function decisionFacts(store: Store, row: DecisionRow): { label: string; at: string; answers: { title: string; answer: string }[]; quote: string } {
  const at = decidedAt(row), bySecretary = row.answered_by === "secretary";
  const stays = (sourceId: string | null | undefined, quote: string | null | undefined) => quote && ownerWordsStay(store, row.project_id, sourceId, quote) ? secretFree(quote) : "";
  const quote = bySecretary ? stays(row.answer_source_message_id, row.answer_quote) : row.close_kind === "decided" ? stays(null, row.close_quote) : "";
  // 비서가 옮겨 적은 메모는 대표의 말이 아니다: 근거인 대표 글을 보인다.
  const say = (options: readonly DecisionOption[], choice: string | null, note: string | null, viaSecretary: boolean) =>
    [secretFree(chosen(options, choice)), ...note && !viaSecretary ? [`메모 "${secretFree(note).replace(/"/g, "'")}"`] : []].filter(Boolean).join(", ");
  const itemQuote = (item: DecisionItem) => { const quote = stays(item.answer!.sourceMessageId, item.answer!.quote); return quote && said(quote, [], 60); };
  const items = (parseItems(row.items_json)?.items ?? []).filter(item => item.answer);
  const answers = items.length ? items.map(item => ({ title: secretFree(item.title), answer: say(item.options, item.answer!.choice, item.answer!.note, item.answer!.answeredBy === "secretary") || itemQuote(item) || "답함" }))
    : row.status === "closed" ? [] : [{ title: "", answer: say(parsed<DecisionOption[]>(row.options, []), row.choice, row.note, bySecretary) }];
  return { label: `결재, ${row.status === "closed" ? row.close_kind === "decided" ? "대표가 한 말로 정해져 닫음" : "정하지 않고 닫음" : bySecretary ? "비서가 대표 말로 답함" : "대표가 답함"}${row.retired_at ? `, ${dayText(row.retired_at)}부터 따르지 않음` : ""}`, at, answers, quote };
}
function decisionHit(store: Store, row: DecisionRow, wanted: readonly Wanted[]): Hit | null {
  const facts = decisionFacts(store, row), title = secretFree(row.title);
  const match = matchWords([title, secretFree(row.detail), ...facts.answers.flatMap(a => [a.title, a.answer]), facts.quote].join("\n"), wanted);
  if (wanted.length && !match.words) return null;
  const near = facts.answers.filter(a => matchWords(`${a.title} ${a.answer}`, wanted).words), answers = (near.length ? near : facts.answers).slice(0, 3);
  return { kind: "decision", source: { kind: "decision", id: row.id, at: facts.at, title: clip(title, 100) }, match, label: facts.label,
    text: [`${said(title, wanted, 70)}${answers.length ? ` → ${answers.map(a => clip([a.title, a.answer].filter(Boolean).join(": "), 60)).join("; ")}` : ""}`, ...facts.quote ? [`대표 원문: ${said(facts.quote, wanted, 60)}`] : []].join(" / ") };
}

export interface RequestRow { id: string; summary: string; quote: string; note: string | null; stage: OwnerRequestStage; created_at: string; closed_at: string | null; close_note: string | null; source_message_ids_json: string; result_message_id: string | null }
export const requestLabel = (row: RequestRow): string => row.stage === "done" ? "요청, 끝남" : row.stage === "dropped" ? "요청, 그만둠" : row.stage === "blocked" ? "요청, 막힘" : "요청, 하는 중";
/** 닫은 말을 단계에 맞는 이름으로. 막힘은 끝이 아니고, 다시 하는 중인 요청에 남은 옛 까닭은 싣지 않는다. */
export const closingLine = (row: Pick<RequestRow, "stage">, text: string): string | null => !text ? null : row.stage === "done" || row.stage === "dropped" ? `끝낸 말: ${text}` : row.stage === "blocked" ? `막힌 까닭: ${text}` : null;
const requestedAt = (row: RequestRow): string => row.closed_at ?? row.created_at;
/** 근거인 대표 글을 모두 잊으라고 했으면 그 요청도 꺼내지 않는다. 예약으로 맡긴 일이면 예약할 때 쓴 글을 본다. */
export const requestStays = (store: Pick<Store, "db">, row: RequestRow): boolean => {
  const ids = parsed<string[]>(row.source_message_ids_json, []), forgotten = (id: string) => cutsOf(store, id) === "all";
  return !ids.length || ids.some(id => !forgotten(id) && originsOf(store.db, id).some(origin => !forgotten(origin)));
};
function requestHit(store: Store, row: RequestRow, wanted: readonly Wanted[]): Hit | null {
  if (!requestStays(store, row)) return null;
  const summary = secretFree(row.summary), end = closingLine(row, "-") ? secretFree(row.close_note) : "", match = matchWords(`${summary}\n${secretFree(row.note)}\n${end}`, wanted);
  if (wanted.length && !match.words) return null;
  return { kind: "request", source: { kind: "request", id: row.id, at: requestedAt(row) }, match, label: requestLabel(row), text: [`비서가 정리한 말: ${around(summary, wanted, 90)}`, ...end ? [closingLine(row, around(end, wanted, 70))!] : []].join(" / ") };
}

interface FileRow { id: string; title: string; summary: string; created_at: string }
interface BodyRow extends Omit<FileRow, "summary"> { lost: number }
/** 표의 칸과 줄이 색인의 글에 남지 않는 자료(HTML, 쉼표로 나눈 표). 이름과 값을 이어 볼 수 없다. */
const LOST_CELLS = "(coalesce(f.kind, '') IN ('artifact', 'table') OR f.html IS NOT NULL OR f.path LIKE '%.htm' OR f.path LIKE '%.html' OR f.path LIKE '%.csv' OR f.path LIKE '%.tsv')";
/** 종류마다 나누어 찾는다. words 가 없으면 기간 안의 것을 모두 낸다. */
export async function searchRecords(store: Store, member: { id: string; projectId: string }, asked: Asked, now = () => performance.now()): Promise<Found> {
  const { wanted } = asked, projectId = member.projectId, kinds = asked.only ? ONLY[asked.only] : wanted.length ? KINDS : TIMELINE;
  const started = now(), hits: Hit[] = [], missed: string[] = [], older: string[] = [], notes: string[] = [];
  let worked = 0, since = started, resume: string | null = null;
  const late = () => worked + now() - since > RECALL_READ.budgetMs || now() - started > WAIT_MS;
  const breathe = async () => {
    if (now() - since < SLICE_MS) return;
    worked += now() - since;
    await new Promise<void>(resolve => setImmediate(resolve));
    since = now();
  };
  const within = (at: string) => (!asked.from || at >= asked.from) && (!asked.to || at < asked.to);
  const keep = (hit: Hit | null) => { if (hit && within(hit.source.at)) hits.push(hit); };
  const loose = wanted.map(looseForm), any = (text: string) => loose.length ? `(${loose.map(() => `instr(${text}, ?) > 0`).join(" OR ")})` : "1";
  /** 기간은 질의에서 거른다. 뒤에 거르면 그 뒤에 쌓인 것이 한도를 채워 그 기간의 것을 놓친다. at 은 결과의 때와 같은 식이어야 한다. */
  const during = (at: string) => `${at} >= ? AND ${at} < ?`, span = [asked.from ?? "", asked.to ?? "9999"];
  /** 새것부터 한도보다 하나 더 읽은 줄에서 한도까지만 쓰고, 넘쳤으면 못 본 것을 적는다. */
  const upTo = <T,>(rows: T[], limit: number, name: string, at: (row: T) => string): T[] => {
    if (rows.length <= limit) return rows;
    older.push(`${name}(${dayText(at(rows[limit - 1]!))} 전)`);
    return rows.slice(0, limit);
  };

  /** 글을 새것부터 조각으로 훑는다. */
  const messages = async (where: string, name: string, make: (row: Row) => Hit | null, limit: number = RECALL_READ.candidates) => {
    let to = asked.to ?? "9999", seen = 0, looked: string | null = null;
    for (;;) {
      if (looked && late()) { missed.push(`${name}(${dayText(looked)} 전)`); if (!resume || dateOf(looked) > resume) resume = dateOf(looked); return; }
      const edge = store.db.query<{ at: string }, [string, string, string, number]>("SELECT at FROM messages WHERE project_id = ? AND at < ? AND at >= ? ORDER BY at DESC LIMIT 1 OFFSET ?").get(projectId, to, asked.from ?? "", RECALL_READ.chunk)?.at ?? null;
      const rows = store.db.query<Row, string[]>(`WITH part AS MATERIALIZED (SELECT ${ROW}, ${squashSql("title || char(10) || body")} AS s FROM messages WHERE project_id = ? AND at < ? AND at >= ? AND (${where})) SELECT ${ROW} FROM part WHERE ${any("s")} ORDER BY at DESC`).all(projectId, to, edge ?? asked.from ?? "", ...loose);
      for (const [i, row] of rows.entries()) {
        if (asked.skip.has(row.id) || !row.mine && asked.before && row.at >= asked.before) continue;
        const hit = make(row);
        if (!hit) continue;
        keep(hit);
        if (++seen < limit) continue;
        if (edge || i < rows.length - 1) older.push(`${name}(${dayText(row.at)} 전)`);
        return;
      }
      if (!edge) return;
      to = looked = edge;
      await breathe();
    }
  };
  const answered = new Set<string>();
  /** 비서가 물은 글이 맞으면 대표의 답을 낸다. 답은 '네'뿐이라 그 말로는 찾을 수 없다. */
  const pickedAfter = (row: Row): Hit | null => {
    if (row.mine) return answered.has(row.id) ? null : (answered.add(row.id), messageHit(store, row, member.id, wanted));
    const next = store.db.query<Row, [string, string]>(`SELECT ${ROW} FROM messages WHERE project_id = ? AND mine = 1 AND channel IS NULL AND target_member_id IS NULL AND at > ?${spokenNow(store.db)} ORDER BY at LIMIT 1`).get(projectId, row.at);
    if (!next || answered.has(next.id) || asked.skip.has(next.id)) return null;
    const hit = messageHit(store, next, member.id, wanted);
    if (hit) answered.add(next.id);
    return hit;
  };
  const secretary = member.id.replace(/'/g, "''"), reads: Record<RecallKind, () => void | Promise<void>> = {
    note: () => { if (v040On(store.db, "projectMemory") && memoryOn(store)) for (const row of activeNotes(store, projectId)) {
      const text = secretFree(row.text), match = matchWords(`${text}\n${row.words}`, wanted);
      if (match.words) keep({ kind: "note", source: { kind: "note", id: row.id, at: iso(row.created_at) }, match, label: row.edited_by_owner ? `알아 둘 것, ${dayText(iso(row.updated_at))}에 대표가 고침` : "알아 둘 것", text: said(text) });
    } },
    rule: () => { for (const row of store.db.query<RuleRow, [string]>("SELECT * FROM project_rules WHERE project_id = ? AND removed_at IS NULL").all(projectId)) keep(ruleHit(store, projectId, row, wanted)); },
    past_rule: () => {
      const rows = store.db.query<RuleRow, (string | number)[]>(`SELECT * FROM project_rules WHERE project_id = ? AND removed_at IS NOT NULL AND ${during("created_at")} AND ${any(squashSql("text || char(10) || quote || char(10) || coalesce(reason, '')"))} ORDER BY created_at DESC LIMIT ?`).all(projectId, ...span, ...loose, RECALL_READ.candidates + 1);
      for (const row of upTo(rows, RECALL_READ.candidates, KIND_NAMES.past_rule, row => row.created_at)) keep(ruleHit(store, projectId, row, wanted));
    },
    // 단추로 물은 비서 글도 함께 본다: 대표의 답이 '네'뿐이면 물음에 그 낱말이 있다.
    owner: () => messages(`(mine = 1 OR member_id = '${secretary}' AND choices_json IS NOT NULL AND choices_json NOT IN ('', '[]'))${spokenNow(store.db)}`, KIND_NAMES.owner, pickedAfter),
    decision: () => {
      const at = "coalesce(answered_at, closed_at, created_at)", text = squashSql("title || char(10) || detail || char(10) || options || char(10) || coalesce(choice, '') || char(10) || coalesce(note, '') || char(10) || coalesce(answer_quote, '') || char(10) || coalesce(close_quote, '') || char(10) || coalesce(items_json, '')");
      const rows = store.db.query<DecisionRow, (string | number)[]>(`SELECT * FROM decisions WHERE project_id = ? AND status <> 'open' AND usage_limit_json IS NULL AND tool_permission_json IS NULL AND ${during(at)} AND ${any(text)} ORDER BY ${at} DESC LIMIT ?`).all(projectId, ...span, ...loose, RECALL_READ.candidates + 1);
      for (const row of upTo(rows, RECALL_READ.candidates, KIND_NAMES.decision, decidedAt)) keep(decisionHit(store, row, wanted));
    },
    request: () => {
      const at = "coalesce(closed_at, created_at)", text = squashSql("summary || char(10) || coalesce(note, '') || char(10) || coalesce(close_note, '')");
      const rows = store.db.query<RequestRow, (string | number)[]>(`SELECT * FROM owner_requests WHERE project_id = ? ${wanted.length ? "" : "AND stage IN ('done', 'dropped')"} AND ${during(at)} AND ${any(text)} ORDER BY ${at} DESC LIMIT ?`).all(projectId, ...span, ...loose, RECALL_READ.candidates + 1);
      for (const row of upTo(rows, RECALL_READ.candidates, KIND_NAMES.request, requestedAt)) keep(requestHit(store, row, wanted));
    },
    // 결재를 올린 글은 결재 줄에 있다.
    report: () => messages(`mine = 0 AND member_id IS NOT NULL AND member_id <> '${secretary}' AND NOT (kind = '질문' AND decision_id IS NOT NULL)`, KIND_NAMES.report, row => messageHit(store, row, member.id, wanted)),
    secretary: () => messages(`mine = 0 AND member_id = '${secretary}'`, KIND_NAMES.secretary, row => messageHit(store, row, member.id, wanted)),
    file: () => {
      const rows = store.db.query<FileRow, (string | number)[]>(`SELECT id, title, summary, created_at FROM files WHERE project_id = ? AND replaced_by IS NULL AND ${during("created_at")} AND ${any(squashSql("title || char(10) || summary"))} ORDER BY created_at DESC LIMIT ?`).all(projectId, ...span, ...loose, RECALL_READ.candidates + 1);
      for (const file of upTo(rows, RECALL_READ.candidates, KIND_NAMES.file, row => row.created_at)) {
        const title = secretFree(file.title), text = secretFree(file.summary), match = matchWords(`${title}\n${text}`, wanted);
        if (!wanted.length || match.words) keep(fileHit(file, title, match, text ? `요약: ${around(text, wanted, 90)}` : ""));
      }
    },
  };
  const fileHit = (file: Omit<FileRow, "summary">, title: string, match: Match, text: string): Hit => ({ kind: "file", source: { kind: "file", id: file.id, at: file.created_at, title: clip(title, 100) }, match, label: "자료", text: [said(title, wanted, 70), text].filter(Boolean).join(" · ") });
  const inBody = (w: Wanted, limit: number) => store.db.query<BodyRow, (string | number)[]>(`SELECT f.id, f.title, f.created_at, ${LOST_CELLS} AS lost FROM file_search_fts JOIN file_search_documents d ON d.rowid = file_search_fts.rowid JOIN files f ON f.id = d.file_id WHERE file_search_fts MATCH ? AND d.project_id = ? AND f.replaced_by IS NULL AND ${during("f.created_at")} ORDER BY f.created_at DESC LIMIT ?`).all(`body_fold : (${bodyForms(w).map(form => `"${form.replaceAll('"', '""')}"`).join(" OR ")})`, projectId, ...span, limit);
  const bodyOf = (file: Pick<FileRow, "id">): string => store.db.query<{ body: string }, [string]>("SELECT body FROM file_search_documents WHERE file_id = ?").get(file.id)?.body ?? "";
  /**
   * 자료 본문. 있는 색인으로만 찾는다(세 글자부터, 본문의 앞 65,536자). 표 안의 이름과 값은 제목과 요약에 없어 여기서만 나온다. 제목으로 찾은 자료에는 조각만 덧붙인다.
   * 종류를 정하지 않았으면(deep 이 거짓) 낱말마다 새것 몇만 본다. 긴 본문에는 흔한 말이 다 들어 있으므로, 다른 기록 어디에도 없던 낱말만 맞은 것으로 세고 나머지는 맨 뒤에 붙인다.
   * 이때는 묻지 않은 본문까지 열어 보는 것이라, 잊으라고 한 말로만 남은 낱말과 비밀 값을 가려낼 수 없는 자료는 보지 않는다.
   */
  const bodies = async (deep: boolean) => {
    const met = new Set(hits.flatMap(hit => hit.match.which)), seen = new Set<string>(), name = "자료 본문";
    const long = wanted.filter(w => bodyForms(w).length), hushed = deep ? new Set<Wanted>() : forgottenWords(store, projectId, long.filter(w => !met.has(w))), look = wanted.filter(w => !hushed.has(w));
    if (long.length) refreshFileSearchIndex(store.db, { projectId });
    for (const w of long) for (const file of hushed.has(w) ? [] : deep ? upTo(inBody(w, RECALL_READ.files + 1), RECALL_READ.files, `${name} '${w.word}'`, row => row.created_at) : inBody(w, BODY_FILES)) {
      if (seen.has(file.id)) continue;
      // 낱말마다 다른 데서 찾은 것이 있으면 못 본 본문을 알리지 않는다: 답이 있는데 다시 찾게 된다.
      if (seen.size && late()) { if (deep || long.some(each => !met.has(each))) missed.push(name); return; }
      seen.add(file.id);
      // 가린 뒤에 맞추고 자른다: 비밀 값으로는 찾히지 않아야 하고, 자른 조각에는 '비밀번호는'이 없고 값만 남아 있을 수 있다.
      const text = secretFree(bodyOf(file)), old = hits.find(hit => hit.kind === "file" && hit.source.id === file.id), match = matchWords(text, look), only = match.which.filter(each => !old?.match.which.includes(each));
      await breathe();
      if (!only.length || !deep && file.lost && mentionsPassword(text)) continue;
      const rare = only.filter(each => !met.has(each)), counted = deep ? only.length : rare.length, piece = `본문: ${around(text, rare.length ? rare : only, 90)}`;
      if (old) { old.text += ` · ${piece}`; old.match = { ...old.match, words: old.match.words + counted, which: [...old.match.which, ...only] }; }
      else hits.push(fileHit(file, secretFree(file.title), { words: counted, exact: deep ? match.exact : 0, which: only }, piece));
    }
  };
  // 작은 표부터 읽고 글은 뒤에 읽는다.
  for (const kind of [...kinds].sort((a, b) => Number(LONG.has(a)) - Number(LONG.has(b)))) {
    await reads[kind]();
    await breathe();
  }
  if (wanted.length && (!asked.only || asked.only === "files")) {
    await bodies(asked.only === "files");
    const short = wanted.filter(w => Array.from(looseForm(w)).length < 3), files = () => !!store.db.query("SELECT 1 FROM files WHERE project_id = ? AND replaced_by IS NULL LIMIT 1").get(projectId);
    if (short.length && (asked.only || !hits.length && files())) notes.push(`짧아서 자료 본문에서는 찾지 못한 낱말: ${short.map(w => `'${w.word}'`).join("·")}. 본문은 세 글자부터 찾는다`);
  }
  if (older.length) notes.push(`맞는 것이 많아 새것부터 봤다. 더 오래된 것은 못 봄: ${older.join(", ")}. 기간을 주거나 좁히면 볼 수 있다`);
  return { hits: hits.sort((a, b) => Number(b.kind === "rule") - Number(a.kind === "rule") || b.match.words - a.match.words || Number(b.match.exact > 0) - Number(a.match.exact > 0) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.source.at.localeCompare(a.source.at)), missed, resume, notes, capped: older.length > 0 };
}
