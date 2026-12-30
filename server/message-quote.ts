// 0.5.1 답장: 대표가 대화의 한 글을 골라 답하면 그 관계(messages.quote_message_id)를 읽고 글로 만드는 곳.
// - messages.reply_to 와 다르다: 그것은 서버가 적는 '비서 글이 답한 대표 글'이고, 이것은 대표가 고른 원글(비서 글이나 대표 자신의 글)이다.
// - 원글의 말은 대표 글의 본문에 절대 넣지 않는다. 본문만 대표 말의 근거로 보기 때문이다. 여기서 만드는 줄은 모두 '대표 말 아님'이 드러나게 쓴다.
// - 요약을 따로 저장하지 않는다. 읽을 때마다 원글에서 만든다.
// - 비서와 PM 에게 가는 글은 recallable 을 지난다(잊으라고 한 말과 비밀 값을 뺀다). 화면의 요약은 원글이 그대로 보이는 자리라 지나지 않는다.
import type { Database } from "bun:sqlite";
import { fileKindOf, type Attachment, type MessageQuote } from "../shared/types.ts";
import { hasMessageQuotes } from "./db-v34.ts";
import { bracketed, clockTime, dayText, normalizeSpace } from "./delivery-text.ts";
import { clip, plainMarkdown } from "./push/preview.ts";
import { openerStays } from "./opener-consent.ts";
import { fileNameStays, holdsForgotten, recallable, UNNAMED_FILE } from "./recall-cuts.ts";
import { hideSecrets } from "./said-secrets.ts";
import { withoutChoicesLine } from "./secretary-asked.ts";
import { clipLine } from "./secretary-book.ts";
import { ApiError, type Store } from "./store.ts";

/** 화면에 보일 원글 한 줄의 길이와, 그것을 만들려고 읽는 본문의 앞부분. */
const PREVIEW_MAX = 80, PREVIEW_SCAN = 2_000;
/** 인용의 앞과 뒤(글자). 비서의 물음은 글 끝에 오므로 뒤도 남긴다. */
const FOR_SECRETARY = [200, 100] as const, FOR_PM = [130, 70] as const;
const CARRY_MAX = 60;
const NAMES_MAX = 3;

/** 이 글이 답장한 원글의 id. 답장이 아니면 null. */
export function quotedId(db: Database, messageId: string): string | null {
  if (!hasMessageQuotes(db)) return null;
  return db.query<{ id: string | null }, [string]>("SELECT quote_message_id AS id FROM messages WHERE id = ? AND mine = 1").get(messageId)?.id || null;
}

/**
 * 보내기에서 받은 원글 id 를 확인한다. 같은 프로젝트의 대표 대화에 있는 대표 글이나 팀원 글이어야 한다. 쓸 수 없으면 글을 만들기 전에 거절한다:
 * "그거 해 줘"가 가리키는 것 없이 나가면 엉뚱한 일이 시작될 수 있다. 칸이 없는 DB 에서는 이 칸을 모르는 서버처럼 보통 글로 받는다.
 */
export function requireQuoteTarget({ db }: Pick<Store, "db">, projectId: string, id: string | null | undefined): string | null {
  if (!id || !hasMessageQuotes(db)) return null;
  const row = db.query<{ project_id: string; mine: number; member_id: string | null; channel: string | null; kind: string; who: string }, [string]>("SELECT project_id, mine, member_id, channel, kind, who FROM messages WHERE id = ?").get(id);
  if (!row || row.project_id !== projectId || row.channel || !row.mine && (!row.member_id || row.kind === "시스템" || row.who === "시스템")) throw new ApiError(400, "답장하려던 글을 찾을 수 없습니다", "reply_unavailable");
  return id;
}

function parsed<T>(raw: string | null | undefined): T[] {
  try { const value: unknown = raw ? JSON.parse(raw) : null; return Array.isArray(value) ? value as T[] : []; } catch { return []; }
}
const filesOf = (raw: string | null): Attachment[] => parsed<Attachment | string>(raw).filter((file): file is Attachment => !!file && typeof file === "object" && typeof file.name === "string");
const choicesOf = (raw: string | null): string[] => parsed<unknown>(raw).filter((choice): choice is string => typeof choice === "string" && !!choice.trim());

// ---- 화면에 그릴 요약 ----
/** 코드 울타리와 그 안(닫지 않았으면 끝까지). plainMarkdown 은 줄이 여럿인 코드의 뒤쪽을 남겨서 먼저 뺀다. */
const FENCED = /^[ \t]*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*(?:\n(?![ \t]*\1)[^\n]*)*(?:\n[ \t]*\1[^\n]*)?/gm;
/** 팀원 글의 자동 보고 머리. 앱의 말풍선도 뗀다. */
const AUTO_MARK = /^\s*\(자동\) /;
interface PreviewRow { id: string; project_id: string; mine: number; title: string; body: string; attachments: string | null; choices_json: string | null }

/** 원글들의 요약을 한 번에 읽는다. 없는 글과 다른 프로젝트의 글은 gone 이다. */
export function quoteSummaries(db: Database, projectId: string, ids: readonly string[]): Map<string, MessageQuote> {
  const rows = ids.length ? db.query<PreviewRow, [number, string]>("SELECT id, project_id, mine, title, substr(body, 1, ?) AS body, attachments, choices_json FROM messages WHERE id IN (SELECT value FROM json_each(?))").all(PREVIEW_SCAN, JSON.stringify(ids)) : [];
  const found = new Map(rows.filter(row => row.project_id === projectId).map(row => [row.id, row]));
  return new Map(ids.map(id => { const row = found.get(id); return [id, row ? summaryOf(row) : { messageId: id, mine: false, kind: "text", preview: "", gone: true }]; }));
}
/** 앱도 같은 규칙으로 띠와 보내는 중 말풍선을 그린다(ChatReplyText.swift). 한쪽을 고치면 다른 쪽도 고친다. */
function summaryOf(row: PreviewRow): MessageQuote {
  const unmarked = (text: string) => row.mine ? text : text.replace(AUTO_MARK, "");
  const base = { messageId: row.id, mine: !!row.mine, gone: false }, body = unmarked(choicesOf(row.choices_json).length ? withoutChoicesLine(row.body) : row.body);
  // '이 항목으로 대화'로 보낸 글(> 항목 이름, 빈 줄, 글)은 대표가 쓴 말을 보인다.
  const said = unmarked(row.title).trim() || (row.mine ? /^> [^\n]*\n[^\S\n]*\n([\s\S]*\S[\s\S]*)$/.exec(body)?.[1] : null) || body;
  // 표나 코드뿐인 글은 꾸밈을 빼면 남는 것이 없어 그대로 한 줄로 쓴다.
  const text = plainMarkdown(said.replace(/\r\n?/g, "\n").replace(FENCED, "\n")).replace(/^· /, "") || normalizeSpace(said), file = filesOf(row.attachments)[0];
  if (text || !file) return { ...base, kind: "text", preview: clip(text, PREVIEW_MAX) };
  const kind = fileKindOf(file.name, file.mime);
  return kind === "image" ? { ...base, kind: "photo", preview: "" } : kind === "video" ? { ...base, kind: "video", preview: "" } : { ...base, kind: "file", preview: clip(normalizeSpace(file.name), PREVIEW_MAX) };
}

// ---- 비서와 PM 에게 가는 글 ----
interface QuotedRow { id: string; project_id: string; at: string; mine: number; member_id: string | null; title: string; body: string; decision_id: string | null; file_id: string | null; attachments: string | null; choices_json: string | null; recall_cuts_json?: string | null }
/** 이 글이 답장한 원글. 답장이 아니면 null, 원글이 없으면 row 가 null 이다. */
function quotedBy(db: Database, messageId: string): { id: string; row: QuotedRow | null } | null {
  const id = quotedId(db, messageId);
  return id ? { id, row: db.query<QuotedRow, [string, string]>("SELECT * FROM messages WHERE id = ? AND project_id = (SELECT project_id FROM messages WHERE id = ?)").get(id, messageId) } : null;
}
/** 다시 실어도 되는 말, 첨부 이름(감싼 것), 달린 자료, 단추. 잊으라고 한 글이거나 그 말을 옮긴 글이면 null. 단추 가운데 하나라도 그 말이 들었으면 단추는 모두 싣지 않는다(남은 것만 보이면 고를 것을 잘못 안다). */
function saidIn(db: Database, row: QuotedRow): { text: string; files: string[]; doc: string; buttons: string } | null {
  const left = recallable(row);
  if (!left) return null;
  const choices = choicesOf(row.choices_json), text = normalizeSpace([left.title, choices.length ? withoutChoicesLine(left.body) : left.body].join(" "));
  if (!row.mine && (text && holdsForgotten({ db }, row.project_id, text) || !openerStays(db, row.id))) return null;
  const doc = row.file_id ? db.query<{ title: string }, [string, string]>("SELECT title FROM files WHERE id = ? AND project_id = ?").get(row.file_id, row.project_id) : null;
  return { text, files: filesOf(row.attachments).map(file => fileNameStays({ db }, row, file.name) ? bracketed(clipLine(hideSecrets(file.name), 120)) : UNNAMED_FILE),
    buttons: !choices.length ? "" : choices.some(choice => holdsForgotten({ db }, row.project_id, choice)) ? " (단추는 싣지 않는다)" : ` (단추: ${choices.map(hideSecrets).map(bracketed).join(" ")})`,
    doc: doc ? ` (자료 ${holdsForgotten({ db }, row.project_id, doc.title) ? "" : `${bracketed(clipLine(hideSecrets(doc.title), 120))} `}#${row.file_id})` : "" };
}
function shorten(text: string, [head, tail]: readonly [number, number]): string {
  const chars = Array.from(text);
  return chars.length > head + tail ? `${chars.slice(0, head).join("")} … ${chars.slice(-tail).join("")}` : text;
}
const names = (files: readonly string[]): string => `${files.slice(0, NAMES_MAX).join(", ")}${files.length > NAMES_MAX ? ` 외 ${files.length - NAMES_MAX}개` : ""}`;
const onlyFiles = (files: readonly string[]): string => `첨부만 있는 글(${names(files)})`;
/** 글과 함께 온 첨부. '이걸로 해 줘'가 그림을 가리킬 수 있어, 있다는 것과 이름을 알린다. */
const withFiles = (files: readonly string[]): string => files.length ? ` (첨부: ${names(files)})` : "";
const bySecretary = (db: Database, row: QuotedRow): boolean => !row.mine && !!row.member_id && db.query<{ kind: string }, [string]>("SELECT kind FROM members WHERE id = ?").get(row.member_id)?.kind === "secretary";
const nameOf = (db: Database, row: QuotedRow): string => row.mine ? "대표의 앞 글" : bySecretary(db, row) ? "비서의 앞 글" : "대화의 앞 글";

/** 대표 글을 전하는 글 끝에 붙는 한 줄: 어느 글에 단 답장인가. 답장이 아니면 빈 글이다. head 는 어느 글을 두고 하는 말인지다(예약으로 들어온 글은 예약할 때 쓴 글을 가리킨다). */
export function quoteLine({ db }: Pick<Store, "db">, message: { id: string }, head = "\n[서버가 붙임, 대표 말 아님] 위 글은"): string {
  const quoted = quotedBy(db, message.id);
  if (!quoted) return "";
  const { id, row } = quoted;
  if (!row) return `${head} 앞 글 #${id} 에 단 답장인데 그 글을 찾지 못했다. 무엇을 가리키는지 모르면 한 번 묻는다.`;
  const about = `${head} ${nameOf(db, row)} #${id}(${dayText(row.at).slice(0, 5)} ${clockTime(row.at)})에 단 답장이다`, said = saidIn(db, row);
  if (!said || !said.text && !said.files.length && !said.doc) return `${about}. 그 글의 말은 싣지 않는다.`;
  return `${about}: ${said.text ? `${bracketed(shorten(said.text, FOR_SECRETARY))}${withFiles(said.files)}` : said.files.length ? onlyFiles(said.files) : "글 없이 자료만 단 글"}${said.doc}${said.buttons}${row.decision_id ? ` (결재 #${row.decision_id})` : ""} '그거'처럼 가리키는 말은 이 글에서 찾는다. `
    + (row.mine ? `그 말${said.files.length ? "이나 첨부를" : "을"} 근거로 쓸 때는 #${id} 를 함께 든다.` : `「」 안은 ${bySecretary(db, row) ? "비서가 한 말이라" : "대표가 한 말이 아니라서"} 대표 원문이나 허락으로 옮기지 않는다.`);
}

/** PM 에게 넘기는 요청의 대표 원문 바로 아래 줄. 답장이 아니거나 원글이 없으면 null. */
export function quoteNote(db: Database, messageId: string): string | null {
  const row = quotedBy(db, messageId)?.row;
  if (!row) return null;
  const said = saidIn(db, row), name = row.mine ? `대표가 자신의 앞 글 #${row.id}` : `대표가 ${nameOf(db, row)}`;
  if (!said || !said.text && !said.files.length && !said.doc) return `(${name}에 단 답장이다. 그 글의 말은 싣지 않는다)`;
  if (!said.text) return `(${name}, ${said.files.length ? onlyFiles(said.files) : "글 없이 자료만 단 글"}${said.doc}에 단 답장이다)`;
  return `(${name} ${bracketed(shorten(said.text, FOR_PM))}${withFiles(said.files)}${said.doc}에 단 답장이다${row.mine ? "" : ". 「」 안은 대표 원문이 아니다"})`;
}

/** 새 세션에 옮겨 붙이는 앞 대화의 대표 줄 끝. 답장이 아니면 빈 글이다. */
export function quoteCarry(db: Database, messageId: string): string {
  const row = quotedBy(db, messageId)?.row;
  if (!row) return "";
  const text = saidIn(db, row)?.text;
  return ` (${nameOf(db, row)}${text ? ` ${bracketed(clipLine(text, CARRY_MAX))}` : ""}에 단 답장)`;
}
