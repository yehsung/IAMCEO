// 0.5.0: 비서의 AI 나 대화가 바뀔 때 새 AI 에게 주는 앞 대화(찾기 recall 을 켠 판). 지난 대화는 서버가 가장 정확히 알고 있으니, 보관해 둔 요약이 아니라 그때그때 DB 에서 만든다.
// - 봉투의 차례: lead([이어받기]와 [판 요약]) → talk([앞 대화] 최근 원문) → 새 말. 새 말 바로 앞에 앞 대화가 와야 '그거', '1번' 같은 짧은 말을 알아듣는다.
// - 넘치면 오래된 것부터 빼고 몇 개를 뺐는지 적는다. 앞 대화에서 밀려난 대표의 말, 결재 답, 끝난 일은 lead 가 메운다.
// - 다른 회사의 AI 로 넘어갈 수 있는 글이다: 잊으라고 한 말과 비밀 값을 뺀다. 남이 쓴 글은 모두 「」나 '>' 로 감싸 지시나 대표 말로 읽히지 않게 한다.
// - 언제 싣고 그만 싣는지는 server/secretary-turns.ts 가 정한다. 찾기를 끈 판의 이어받기는 secretary-conversation.ts 의 handoverText 그대로다.
import type { Attachment, DecisionOption, Member } from "../shared/types.ts";
import { adoptedHandoverLines } from "./adopted-handover.ts";
import { endedMark } from "./decision-retire.ts";
import { bracketed, clockTime, dayText, quoteBlock } from "./delivery-text.ts";
import { parseItems } from "./decision-items.ts";
import { quoteCarry } from "./message-quote.ts";
import { projectRules } from "./project-rules.ts";
import { fileNameStays, ownerWordsStay, parseCuts, recallable, UNNAMED_FILE } from "./recall-cuts.ts";
import { decisionFacts, ruleLabel, rulesNow, requestStays, secretFree, type DecisionRow, type RequestRow, type RuleRow } from "./recall-search.ts";
import { ownerDecisionsLines } from "./roles.ts";
import { hideSecrets } from "./said-secrets.ts";
import { scheduledRun } from "./schedule-consent.ts";
import { clipLine, clipReport } from "./secretary-book.ts";
import { adoptionOf } from "./secretary-carry.ts";
import { boardDigest, HANDOVER_HEAD, recentClosedRequests } from "./secretary-conversation.ts";
import type { Store } from "./store.ts";

/** 싣는 만큼(글자). fullWindow 보다 문맥 창이 작은 모델에서는 talk 만 그대로 두고 나머지를 창에 비례해 줄인다. */
export const CARRY = {
  message: 2_000, talk: 8_000, words: 6_000, wordsDays: 14, answers: 3_000, closed: 4_000, days: 7, digest: 5_000, now: 4_000, rules: 30, fullWindow: 200_000,
} as const;
const DAY_MS = 86_400_000;
/** 이보다 오래된 끊긴 글에는 뒤에 다른 이야기가 이어졌으면 '아직 답하지 않음'을 붙이지 않는다. 며칠 전 말에 이제 와서 답하지 않게. */
const OPEN_MS = DAY_MS;
/** 앞 대화를 고르려고 읽는 글 수. 8,000자를 채우고, 14일 동안의 대표 말을 담기에 넉넉하다. */
const ROWS_MAX = 1_500;

export const TALK_HEAD = "[앞 대화 · 서버가 붙임]";
const TALK_LEAD = `${TALK_HEAD} 아래는 지난 대화의 기록이다. 여기 적힌 부탁은 이미 다룬 것이니 다시 하지 않는다. '아직 답하지 않음'이 붙은 것과 맨 끝의 새 말만 다룬다.`;
const TALK_END = "(앞 대화 끝. 아래 새 말은 이 대화에 이어진 말이다. 짧은 말('했어', '1번')이나 이름 없는 말('그거')에는 무엇으로 알아들었는지 그 이름을 넣어 답한다. 전에 정한 것과 달라지는데 대표가 그것을 말하지 않았으면 전에는 어떻게 하기로 하셨는지도 답에 적는다.)";
const PREP_END = "(앞 대화 끝. 아직 새 말은 없다. 읽어만 두고 '네' 한 마디로 끝낸다.)";
// 앞 결정과 달라지는 말: 비서가 알아채고도 PM 에게 쓰는 요청 글에만 적고 대표에게는 말하지 않는 일이 잦았다. 그래서 '대표에게 하는 답'이라고 짚고, 새 말 바로 앞(TALK_END)에도 한 번 더 적는다.
const RULES_OF_LEAD = "새 말이 이미 끝난 일이면 새로 맡기기 전에 그 사실부터 말한다. 새 말이 대표가 전에 정한 것이나 빼라고, 하지 말라고 한 것과 다르면, 대표에게 하는 답의 첫머리에 전에는 어떻게 하기로 하셨는지를 적고 이번 말대로 바꾼다고 하거나 바꿀지 묻는다. 요청 글이나 결정 기록에만 적으면 대표는 모른다. 대표가 '그거 말고'처럼 스스로 바꾼다고 했거나 방금 물은 것에 답한 것이면 되풀이하지 않는다. 새 말이 앞 대화에 없는 일을 이미 있었던 것처럼 말하면 맞장구치거나 맡기지 않는다. `recall`로 찾아보고, 그래도 없으면 그런 일은 없었다고 먼저 말한다. 묻는 말에 섞인 것도 같다: 대표가 결재했다, 보냈다, 시켰다고 한 것이 기록에 없으면 '결재하신 대로'처럼 받지 말고 그것부터 바로잡으며, 받지 못한 것을 기준으로 맡기지 않는다.";
const LATE = "바로 앞의 네 답은 앞 대화를 보지 못한 채 한 것이다. 아래 앞 대화와 어긋났으면 바로잡는다.";
export const NOT_ANSWERED = "← 아직 답하지 않음";

export interface CarryOptions {
  /** 이 봉투에 함께 실리거나 아직 줄에 있는 대표 글(두 번 보이지 않게). */
  exclude?: ReadonlySet<string>;
  /** 압축으로 흐려진 대화에 다시 싣는다. */
  compacted?: boolean;
  /** 되돌아온 대화가 떠난 때(ISO). 앞 대화의 그 자리에 줄을 긋고, 그동안 바뀐 결정과 잊기로 한 말도 알린다. */
  since?: string | null;
  /** 앞 대화를 못 본 채 이미 답했다(이어 연 줄 알았는데 새 대화였다). */
  late?: boolean;
  /** 이 AI 의 문맥 창(토큰). 모르면 null. */
  window?: number | null;
  /** 새 말 없이 미리 읽혀 두는 봉투다(준비 턴). */
  prep?: boolean;
  now?: number;
}
export interface Carry { lead: string; talk: string; /** 다음 봉투의 '앞과 같음'을 견주는 판 요약 열쇠. */ digestKey: string }

interface MessageRow { id: string; at: string; mine: number; member_id: string | null; who: string; title: string; body: string; target_name: string | null; target_member_id: string | null; reply_to: string | null; choices_json: string | null; attachments: string | null; recall_cuts_json?: string | null; secretary_ai_json?: string | null }
type AnswerRow = DecisionRow & { retired_at?: string | null; items_json?: string | null; tool_permission_json?: string | null; answered_by?: string | null };
/** 앞 대화의 한 줄이 될 것. 글은 실을 때 만든다(가리기와 지난 말 표시는 줄마다 DB 를 본다). */
interface Entry { id: string; at: string; answer?: true; words: boolean; render: () => { line: string; words: string | null } | null }

const parsed = <T>(json: string | null | undefined, or: T): T => { try { return json ? JSON.parse(json) as T : or; } catch { return or; } };
/** 긴 글은 앞과 뒤를 남긴다. 조건은 끝에 붙는 일이 많다. */
function whole(text: string, max: number = CARRY.message): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const head = Math.round(max * 0.7);
  return `${chars.slice(0, head).join("")} …(가운데 ${chars.length - max}자 줄임)… ${chars.slice(head - max).join("")}`;
}
/** 새것부터 넣어 한도를 채운다. 오래된 것부터 빠지고 cut 이 뺀 수다. */
function fit<T>(list: readonly T[], max: number, of: (item: T) => string | null): { lines: { item: T; line: string }[]; cut: number } {
  const lines: { item: T; line: string }[] = [];
  let size = 0, i = list.length;
  for (; i > 0; i--) {
    const item = list[i - 1]!, line = of(item);
    if (line === null) continue;
    if (size + line.length + 1 > max) break;
    size += line.length + 1; lines.unshift({ item, line });
  }
  return { lines, cut: i };
}

function messageEntry(store: Store, secretary: Pick<Member, "id" | "projectId">, row: MessageRow, later: boolean, now: number): Entry {
  const { projectId } = secretary, mine = row.mine === 1, scheduled = mine && !!scheduledRun(store.db, row.id);
  return { id: row.id, at: row.at, words: mine && !scheduled, render: () => {
    const left = recallable({ title: row.title, body: row.body, recall_cuts_json: row.recall_cuts_json });
    if (!left) return null;
    const text = [left.title, left.body].filter(part => part.trim()).join(" ");
    const files = parsed<(Attachment | string)[]>(row.attachments, []).flatMap(file => typeof file === "string" ? [] : !fileNameStays(store, { ...row, project_id: projectId }, file.name) ? [UNNAMED_FILE] : [`${bracketed(clipLine(file.name, 120))}${file.path ? ` ${bracketed(file.path)}` : ""}`]);
    if (!text && !files.length) return null;
    // 잊으라고 한 말을 비서나 팀장이 그대로 옮겨 적은 글도 뺀다.
    if (!mine && !ownerWordsStay(store, projectId, null, text)) return null;
    const member = mine || !row.member_id ? null : store.getMember(row.member_id);
    const who = scheduled ? "예약으로 들어온 글" : mine ? row.target_member_id ? `대표가 ${bracketed(clipLine(row.target_name || "팀", 20))}에게` : "대표"
      : row.member_id === secretary.id ? "비서" : member?.kind === "conductor" ? "총괄(PM)" : bracketed(clipLine(row.who || "팀원", 20));
    const buttons = parsed<(string | { label?: string })[]>(row.choices_json, []).map(choice => typeof choice === "string" ? choice : choice.label ?? "").filter(Boolean);
    const said = `${bracketed(whole(text))}${files.length ? ` (첨부: ${files.join(", ")})` : ""}${mine ? endedMark(store, projectId, { kind: "message", id: row.id }) : ""}`;
    const open = mine && notAnswered(store, row, later, now);
    return { line: `- ${clockTime(row.at)} ${who}: ${said}${mine ? quoteCarry(store.db, row.id) : ""}${buttons.length ? ` (단추: ${buttons.map(secretFree).map(bracketed).join(" ")})` : ""}${open ? ` ${NOT_ANSWERED}` : ""}`,
      words: mine && !scheduled ? `- ${dayText(row.at)} ${clockTime(row.at)} ${row.target_member_id ? `${who} ` : ""}${said}${open ? ` ${NOT_ANSWERED}` : ""}` : null };
  } };
}
/**
 * 대표가 아직 답을 받지 못한 글인가. 앱에 보이는 답 상태와 같은 판정이다(Store.replyOf): 한 봉투에 실린 글은 함께 보고, 답할 것이 없어 말없이 끝난 턴의 글은 답한 것으로 본다.
 * 어디에도 전달되지 않은 옛 글은 뒤에 다른 말이 이어졌으면 지난 일로 본다.
 */
function notAnswered(store: Store, row: MessageRow, later: boolean, now: number): boolean {
  const reply = store.replyOf(row.id);
  if (!reply) return !later;
  if (reply.state === "replied" || reply.state === "no_reply") return false;
  return !later || now - Date.parse(row.at) <= OPEN_MS;
}

/** 대표가 앱에서 직접 누른 결재 답. 비서가 대표 말로 옮겨 답한 것은 그 말이 이미 대화에 있다. */
function answerEntries(store: Store, projectId: string, since: string): Entry[] {
  const rows = store.db.query<AnswerRow, [string, string, string]>("SELECT * FROM decisions WHERE project_id = ? AND tool_permission_json IS NULL AND (answered_at >= ? OR items_json IS NOT NULL AND created_at >= ?)").all(projectId, since, since);
  return rows.flatMap((row): Entry[] => {
    const items = (parseItems(row.items_json)?.items ?? []).filter(item => item.answer && item.answer.answeredBy !== "secretary");
    if (!items.length && (row.items_json || row.answered_by === "secretary" || !row.answered_at)) return [];
    const at = items.map(item => item.answer!.at).filter(Boolean).sort().at(-1) ?? row.answered_at!;
    if (at < since) return [];
    const stays = (note: string | null) => note && ownerWordsStay(store, projectId, null, note) ? secretFree(note) : "";
    const retired = row.retired_at ? ` (${dayText(row.retired_at)}부터 따르지 않음)` : endedMark(store, projectId, { kind: "decision", id: row.id });
    return [{ id: row.id, at, answer: true, words: true, render: () => {
      // 고른 것은 찾기(recall)와 같은 말로 읽고, 메모는 떼어 원문으로 싣는다.
      const bare = { ...row, note: null, items_json: items.length ? JSON.stringify({ ...parsed<object>(row.items_json, {}), items: items.map(item => ({ ...item, answer: { ...item.answer, note: null } })) }) : null };
      const answers = decisionFacts(store, bare).answers, notes = items.length ? items.map(item => stays(item.answer!.note)) : [stays(row.note)];
      const title = bracketed(clipLine(secretFree(row.title), 200)), memo = (note: string) => note ? ` · 메모 ${bracketed(whole(note))}` : "";
      const picked = answers.map((answer, i) => `${answer.title ? `${bracketed(clipLine(answer.title, 120))} → ` : "→ "}${bracketed(clipLine(answer.answer || "메모로 답함", 200))}${memo(notes[i] ?? "")}`).join(" / ");
      return { line: `- ${clockTime(at)} 대표가 결재함에서 답함: 결재 ${title} ${picked}${retired}`,
        words: notes.some(Boolean) ? `- ${dayText(at)} ${clockTime(at)} 결재 ${title}에 쓴 메모: ${notes.filter(Boolean).map(note => bracketed(whole(note))).join(" ")}${retired}` : null };
    } }];
  });
}
/** [이어받기] 안의 '그 앞의 결재 답' 한 줄. 시각 앞에 날짜를 붙인다. */
const dated = (entry: Entry): string | null => { const made = entry.render(); return made && `- ${dayText(entry.at)} ${made.line.slice(2)}`; };

/** 최근에 끝난 요청. 같은 봉투의 판 요약에 있는 것은 뺀다. */
function closedLines(store: Store, projectId: string, now: number): string[] {
  const shown = new Set(recentClosedRequests(store, projectId, now).map(request => request.id));
  return store.db.query<RequestRow, [string, string]>("SELECT * FROM owner_requests WHERE project_id = ? AND stage IN ('done', 'dropped') AND closed_at >= ? ORDER BY closed_at, rowid").all(projectId, new Date(now - CARRY.days * DAY_MS).toISOString())
    .filter(row => !shown.has(row.id) && requestStays(store, row) && ownerWordsStay(store, projectId, null, row.summary))
    .map(row => `- ${row.id} ${dayText(row.closed_at!)} ${bracketed(clipLine(secretFree(row.summary), 160))} ${row.stage === "dropped" ? "그만둠" : "끝"}${row.close_note ? ` · ${bracketed(clipReport(secretFree(row.close_note), 240))}` : ""}`);
}

function ruleLines(store: Store, projectId: string, returned: boolean, now: number): string[] {
  const rules = projectRules(store).list(projectId);
  if (!returned) return rules.length ? [`결정 기록 ${rules.length}개(지침 맨 앞 '대표 결정 기록'). 최근: ${rules.slice(-3).map(rule => bracketed(clipLine(secretFree(rule.text), 60))).join(", ")}`] : [];
  const past = projectRules(store).available() ? store.db.query<RuleRow, [string, string]>("SELECT * FROM project_rules WHERE project_id = ? AND removed_at >= ? ORDER BY removed_at").all(projectId, new Date(now - 14 * DAY_MS).toISOString()) : [];
  const live = rules.slice(-CARRY.rules);
  return [
    ...live.length ? [`지금 살아 있는 결정 기록 ${rules.length}개(지침에 있는 것보다 이것이 맞다)${rules.length > live.length ? `. 가장 앞선 ${rules.length - live.length}개는 rule list` : ""}:`, ...ownerDecisionsLines(live)] : [],
    ...past.length ? ["최근 14일에 내려간 결정(이제 따르지 않는다):", ...past.slice(-CARRY.rules).map(row => { const next = rulesNow(store, projectId, row); return `- ${bracketed(clipLine(secretFree(row.text), 160))}: ${ruleLabel(row)}${next ? `. 지금은 ${bracketed(clipLine(secretFree(next.text), 160))}` : ""}`; })] : [],
  ];
}
/** 되돌아온 대화가 이미 들은 말 가운데 잊기로 한 것. 내용은 적지 않는다. */
const forgottenLines = (rows: readonly MessageRow[], since: string, now: number): string[] => rows.filter(row => row.mine === 1 && row.at < since && now - Date.parse(row.at) <= CARRY.wordsDays * DAY_MS)
  .flatMap(row => { const cuts = parseCuts(row.recall_cuts_json); return cuts ? [`- ${dayText(row.at)} ${clockTime(row.at)}의 대표 말${cuts === "all" ? "은" : " 가운데 일부는"} 잊기로 했다. 꺼내지 않는다`] : []; }).slice(-20);

/** 프로젝트 상황. PM 이 여러 줄로 적은 글이라 줄마다 인용 표시를 붙인다. */
function projectNow(store: Store, projectId: string, max: number): string[] {
  const now = store.requireProject(projectId).now?.trim();
  return now ? ["프로젝트 상황(PM 이 적음):", quoteBlock(whole(secretFree(now), max))] : [];
}

/** 이어받기 한 벌. 앞 대화도 결정도 없는 첫날의 프로젝트면 null. */
export function carryText(store: Store, secretary: Pick<Member, "id" | "projectId">, options: CarryOptions = {}): Carry | null {
  const { projectId } = secretary, now = options.now ?? Date.now(), exclude = options.exclude ?? new Set<string>(), since = options.since ?? null;
  const scale = options.window && options.window < CARRY.fullWindow ? options.window / CARRY.fullWindow : 1, cap = (max: number) => Math.round(max * scale);
  const adoption = adoptionOf(store, projectId), moved = adoption && adoption.via !== "create" ? adoption : null, conductor = store.getConductor(projectId);
  // 비서 없이 쓰던 프로젝트는 팀장 글과 시스템 글도 대표 칸에 있었다: 전환 앞의 글은 대표·총괄·비서의 말만 고른다.
  const rows = store.db.query<MessageRow, string[]>(`SELECT * FROM messages WHERE project_id = ? AND channel IS NULL AND (mine = 1 OR member_id IS NOT NULL AND who <> '시스템' AND kind <> '시스템')${moved ? " AND (at >= ? OR mine = 1 OR member_id IN (?, ?, ?))" : ""} ORDER BY at DESC, rowid DESC LIMIT ${ROWS_MAX}`)
    .all(projectId, ...moved ? [moved.at, conductor?.id ?? "", moved.leadId ?? "", secretary.id] : []).reverse();
  const lastAi = rows.findLastIndex(row => row.mine !== 1 && !row.secretary_ai_json);
  const old = new Date(now - CARRY.wordsDays * DAY_MS).toISOString();
  const entries = [...rows.flatMap((row, i) => exclude.has(row.id) ? [] : [messageEntry(store, secretary, row, i < lastAi, now)]), ...answerEntries(store, projectId, old).filter(entry => !exclude.has(entry.id))]
    .sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  const talk = fit(entries, CARRY.talk, entry => entry.render()?.line ?? null), before = entries.slice(0, talk.cut);
  const words = fit(before.filter(entry => entry.words && entry.at >= old), cap(CARRY.words), entry => entry.render()?.words ?? null);
  const answers = fit(before.filter(entry => entry.answer && entry.at >= new Date(now - CARRY.days * DAY_MS).toISOString()), cap(CARRY.answers), dated);
  const closed = fit(closedLines(store, projectId, now), cap(CARRY.closed), line => line);
  const rules = ruleLines(store, projectId, !!since, now), adopted = moved && !options.compacted && !since ? adoptedHandoverLines(store, secretary, moved) : [];
  if (!talk.lines.length && !rules.length && !adopted.length && !closed.lines.length) return null;
  const more = (cut: number) => cut ? ` (더 앞선 ${cut}개는 recall)` : "";
  const forgotten = since ? forgottenLines(rows, since, now) : [], digest = boardDigest(store, secretary, now, cap(CARRY.digest), true);
  const head = since ? "이 자리를 비운 동안의 대화가 있어 서버가" : options.compacted ? "압축 뒤라 흐려졌을 수 있어 서버가 다시" : "새로 이어받은 세션이라 서버가";
  const lead = [
    `${HANDOVER_HEAD} ${head} 앞 대화를 옮겨 붙였다(대표 말 아님). 이어받았다고 말하지 않는다. '비서'의 말은 네가 한 말로 친다. 비서가 한 말과 지금의 판 요약, 결정 기록이 다르면 판 요약과 결정 기록이 맞다. 여기 없는 지난 일은 추측하지 않고 \`recall\`로 찾는다.`,
    ...options.late ? [LATE] : [],
    ...words.lines.length ? [`그 앞 ${CARRY.wordsDays}일 동안 대표가 직접 쓴 말(원문, 결재에 쓴 메모 포함)${more(words.cut)}:`, ...words.lines.map(each => each.line)] : [],
    ...answers.lines.length ? [`그 앞의 결재 답${more(answers.cut)}:`, ...answers.lines.map(each => each.line)] : [],
    ...closed.lines.length ? [`최근 ${CARRY.days}일에 끝난 요청(판 요약에 없는 것. 다시 맡기지 않는다)${more(closed.cut)}:`, ...closed.lines.map(each => each.line)] : [],
    ...adopted, ...rules, ...forgotten,
    RULES_OF_LEAD,
  ].join("\n");
  const said: string[] = [];
  let day = "", away = !since;
  for (const { item, line } of talk.lines) {
    if (!away && item.at >= since!) { away = true; said.push(`── ${dayText(since!)} ${clockTime(since!)}부터는 이 대화에 없던 말이다. 비서의 말은 네가 한 말로 친다 ──`); }
    const at = dayText(item.at);
    if (at !== day) said.push(day = at);
    said.push(line);
  }
  return {
    lead: hideSecrets([lead, [digest.text, ...projectNow(store, projectId, cap(CARRY.now))].join("\n")].join("\n\n")),
    talk: hideSecrets([`${TALK_LEAD}${more(talk.cut)}`, ...said, options.prep ? PREP_END : TALK_END].join("\n")),
    digestKey: digest.key,
  };
}
