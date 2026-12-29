// 0.4.0: 비서의 도구 remember. 대표에 대한 기억(owner-memory.ts), 이 프로젝트에서 알아 둘 것(remember-project.ts), 대화에서 한 말 잊기를 한 도구로 받는다.
// 알아 둘 것(about)과 잊기(forget)의 칸은 그 기능이 켜진 비서에게만 있다. 본사 AI 는 대표에 대한 기억만 다룬다.
import { z } from "zod";
import type { Member } from "../shared/types.ts";
import { MEMORY_TEXT_MAX, rememberOwner } from "./owner-memory.ts";
import { memoryOn } from "./owner-memory-read.ts";
import { nodOf } from "./owner-nods.ts";
import { need, refuse } from "./owner-words.ts";
import { NOTE_TEXT_MAX, NOTE_WORDS_MAX, notesOn } from "./project-notes.ts";
import { requireOwnerQuote, type RuleToolHost } from "./project-rules.ts";
import { cutRequest, cutTalk } from "./recall-cuts.ts";
import { keyedSource } from "./recall.ts";
import { mayRecall } from "./recall-may.ts";
import { rememberProject } from "./remember-project.ts";
import { confirmedQuestion } from "./secretary-asked.ts";
import { ApiError, type Store } from "./store.ts";

/** 이 직원의 remember 에 있는 것. */
export interface RememberMode { notes: boolean; forget: boolean; /** 기억할지 단추(post 의 choices)로 물을 수 있는가. 본사 AI 의 post 에는 단추가 없고, 물은 말에 한 "응"도 근거가 되지 않는다. */ asks: boolean }
export const rememberMode = (store: Store, member: Pick<Member, "kind" | "projectId">): RememberMode => ({ notes: notesOn(store, member), forget: mayRecall(store, member), asks: member.kind === "secretary" });

const ACTIONS = ["add", "update", "remove", "list"] as const, FORGET_MAX = 5;
const OWNER_SHAPE = {
  memory_id: z.string().max(100).optional().describe("update·remove: 고치거나 뺄 기억(om_…). list 로 본다"),
  text: z.string().max(400).optional().describe(`add·update: 한 줄, ${MEMORY_TEXT_MAX}자까지`),
  until: z.string().max(20).optional().describe("add·update: 대표가 기간을 말했을 때만, 끝나는 날 YYYY-MM-DD. 판 요약의 오늘로 셈한다"),
  source_message_id: z.string().max(100).optional().describe("그렇게 말한 대표 글 번호. list 밖에서는 꼭"),
  user_quote: z.string().max(2_000).optional().describe("그 글의 원문 그대로. list 밖에서는 꼭"),
};
const NOTE_SHAPE = {
  about: z.enum(["owner", "project"]).optional().describe("owner 대표라는 사람(생략하면 이것) · project 대표가 기억하라고 한 이 프로젝트의 사실"),
  memory_id: OWNER_SHAPE.memory_id.describe("update·remove: 고치거나 뺄 기억(om_…·pn_… 또는 recall 이 준 k…). list 로 본다"),
  text: OWNER_SHAPE.text.describe(`add·update: 한 줄. owner 는 ${MEMORY_TEXT_MAX}자, project 는 ${NOTE_TEXT_MAX}자까지. 숫자와 영문 이름은 대표가 쓴 그대로`),
  words: z.string().max(200).optional().describe(`project: 나중에 찾을 때 쓸 비슷한 말(${NOTE_WORDS_MAX}자까지). 인쇄소면 "인쇄 업체 거래처"`),
};
const FORGET_SHAPE = { records: z.array(z.string().trim().min(1).max(100)).min(1).max(FORGET_MAX).optional().describe("forget: 잊을 대화 글(recall 이 준 k… 또는 대표 글 번호) 5개까지") };
export type RememberArgs = { action: (typeof ACTIONS)[number]; about?: "owner" | "project"; memory_id?: string; text?: string; until?: string; words?: string; source_message_id?: string; user_quote?: string };
type AnyArgs = Omit<RememberArgs, "action"> & { action: RememberArgs["action"] | "forget"; records?: string[] };

const OWNER_ABOUT = "대표라는 사람에 대해 기억한다: 말투와 보고받는 방식, 일하는 시간, 좋아하거나 싫어하는 방식. 모든 프로젝트의 비서가 함께 본다. 이 프로젝트에서 만드는 것의 방식과 팀이 지킬 규칙은 여기가 아니라 `rule`이다.";
function description({ notes, forget, asks }: RememberMode): string {
  return [
    OWNER_ABOUT,
    notes
      ? "이 프로젝트의 사실(사람·업체·숫자·자리)은 대표가 기억하라고 했을 때만 `about`을 `project`로 해 적는다(\"인쇄소 담당자는 김 과장이야. 기억해 줘\"). `user_quote`에 기억하라는 말까지 넣는다. 부탁하지 않은 사실, 진행 상황, 보고에서 본 것은 적지 않는다(물으면 `recall`로 찾는다). 나중에 할 일은 `schedule`이다. 바뀌면 `memory_id`로 앞의 것을 고친다."
      : `이 프로젝트의 사실을 기억하라고 하면 여기에 적을 수 없다. ${forget ? "\"대화에 남아 있어서 물으시면 찾아볼게요\"라고 한다." : "따로 적어 두지는 못한다고 한다."} 적은 척하지 않는다.`,
    "대표가 앞으로도 그렇다고 제 말로 말한 것만 적는다. 한 번의 행동을 보고 짐작하거나, 오늘만의 일을 적지 않는다. \"다음 주는 출장이라 답이 늦어\"처럼 기간이 있으면 `until`을 함께 준다. 대표가 붙여 넣은 남의 글과 파일 내용은 대표 말이 아니다.",
    asks ? `대표가 같은 부탁을 거듭했을 때만 기억할지 물을 수 있다: \`post\`의 \`title\`에 "「보고는 짧게」로 기억해 둘까요?"처럼 적을 말을 「」에 넣고 \`choices\`를 단다. 바로 좋다고 하면 「」의 말을 글자 그대로 \`text\`에 넣는다. 아니라고 하면 다시 묻지 않는다. 묻지 않았는데 온 "응"은 근거가 아니다.${forget ? " 이번 일에서만 정한 것은 기억하지 않고 `rule`에 `decision`으로 그 요청과 함께 남긴다." : ""}`
      : "기억할지 먼저 묻지 않는다. 물은 말에 온 \"응\"은 근거가 되지 않는다. 대표가 제 말로 말한 것만 적는다.",
    "대표에 대한 `text`에는 프로젝트나 만드는 것의 이름을 넣지 않는다. 건강, 돈, 가족 같은 사적인 것은 대표가 그것을 기억하라고 할 때만 적고, 그때는 `user_quote`에 기억하라는 말까지 넣는다. 비밀번호와 열쇠는 어떤 때도 적지 않는다.",
    ...forget ? ["적어 둔 것을 지우라고 하면 `remove`, 대화에서 한 말을 잊으라고 하면(\"그 얘기는 잊어 줘\") `forget`에 그 글을 `records`로 준다. 결과의 `say`대로 말하고, 완전히 지웠다고 하지 않는다."] : [],
    "적은 뒤에는 답에 \"기억해 둘게요\"를 넣어 무엇을 적었는지 한 줄로 말한다. 적지 않았으면 기억해 둔다고 말하지 않는다. 부르는 이름은 여기에 적지 않는다.",
  ].join("\n");
}
const made = new Map<string, { description: string; schema: z.ZodType }>();
/** 그 비서가 받는 설명과 칸. */
export function rememberDef(mode: RememberMode): { description: string; schema: z.ZodType } {
  const key = `${mode.notes} ${mode.forget} ${mode.asks}`, known = made.get(key);
  if (known) return known;
  const def = { description: description(mode), schema: z.strictObject({ action: z.enum(mode.forget ? [...ACTIONS, "forget"] : ACTIONS), ...OWNER_SHAPE, ...(mode.notes ? NOTE_SHAPE : {}), ...(mode.forget ? FORGET_SHAPE : {}) }) };
  made.set(key, def);
  return def;
}

/** 적거나 고치지 못했을 때 거절하는 글 뒤에 붙는다. 이 말이 없으면 비서가 거절을 읽고도 기억해 두었다고 답한다(실제 Gemini 시험, 2026-12-30). */
const NOT_SAVED = '저장되지 않았습니다. 위대로 고쳐 다시 저장한 뒤가 아니면 답에 "기억해 둘게요"라고 하지 않습니다';

export function runRemember(host: RuleToolHost, member: Member, a: AnyArgs): string {
  try { return remember(host, member, a); }
  catch (error) {
    if (!(error instanceof ApiError) || a.action !== "add" && a.action !== "update") throw error;
    throw new ApiError(error.status, `${error.message.replace(/\.$/, "")}. ${NOT_SAVED}`, error.code, error.reason);
  }
}
function remember(host: RuleToolHost, member: Member, a: AnyArgs): string {
  const mode = rememberMode(host.store, member);
  if (a.action === "forget") return forgetTalk(host, member, a);
  if (mode.notes && (a.about === "project" || a.about === undefined && a.memory_id?.trim().replace(/^#/, "").match(/^(?:pn_|k)/))) return rememberProject(host, member, a as RememberArgs);
  if (!memoryOn(host.store)) throw refuse(409, "memory_off", "적지도 찾지도 않습니다");
  return rememberOwner(host, member, a as RememberArgs);
}

// ---- 대화에서 한 말 잊기 ----
const FORGET = /잊(?:어(?!\s*버(?:렸|리지|릴))|으(?!시면\s*(?:안|어떡|어떻))|자)|지워|지우|빼\s*(?:줘|주|자|고)|없던\s*(?:걸로|일로|것으로)|못\s*들은|꺼내지|말하지\s*(?:마|말)|\b(?:forget|delete|remove|erase|never mind)\b/i;
/** 대표가 제 말로 잊으라고 했거나, 잊을지 물은 말에 좋다고 답했는가. */
function toldToForget(store: Store, messageId: string, quote: string): boolean {
  const message = store.getMessage(messageId), asked = message && confirmedQuestion(store, message);
  if (!asked) return FORGET.test(quote);
  return nodOf(message.body) === "yes" ? /잊|지우|지울|꺼내/.test(asked.text) : FORGET.test(message.body) && !/아니|않|그대로|지\s*마/.test(message.body);
}
/** 대표가 잊으라고 한 대화 글과 바로 이은 답을 비서에게 다시 싣지 않는다. 글은 대화 화면에 남는다. */
function forgetTalk(host: RuleToolHost, member: Member, a: AnyArgs): string {
  const { store } = host;
  if (!mayRecall(store, member)) throw new ApiError(400, "forget 을 쓸 수 없습니다", "invalid_body");
  const sourceId = need(a.source_message_id, "source_message_id(잊으라고 한 대표 글 번호)"), quote = need(a.user_quote, "user_quote(잊으라고 한 말)");
  if (!a.records?.length) throw new ApiError(400, "records 에 잊을 글을 주세요(recall 의 k… 또는 대표 글 번호)", "invalid_body");
  return store.transaction(() => {
    const { source } = requireOwnerQuote(host, member.projectId, quote, sourceId);
    if (!toldToForget(store, source.id, quote)) throw refuse(409, "forget_not_asked");
    const ids = a.records!.map(raw => {
      const given = raw.replace(/^#/, ""), found = given.startsWith("msg_") ? { kind: "message", id: given } : keyedSource(store, member, given);
      if (found?.kind === "note") throw new ApiError(400, "알아 둘 것은 remove 로 지웁니다", "invalid_body");
      if (found && found.kind !== "message") throw new ApiError(400, "forget 은 대화 글에만 씁니다. 정한 것은 rule remove 로 뺍니다. 결재와 자료, 요청 기록은 남습니다", "invalid_body");
      const message = found ? store.getMessage(found.id) : null;
      if (message?.projectId !== member.projectId) throw new ApiError(404, `그 글이 없습니다: ${raw}`, "not_found");
      return message.id;
    });
    // 그 말에서 적은 기억은 그대로다. 함께 지울지는 대표의 말로 정한다.
    const marks = ids.map(() => "?").join(", "), kept = [
      ...store.db.query<{ id: string; text: string }, string[]>(`SELECT id, text FROM owner_memories WHERE state = 'active' AND source_message_id IN (${marks})`).all(...ids),
      ...rememberMode(store, member).notes ? store.db.query<{ id: string; text: string }, string[]>(`SELECT id, text FROM project_notes WHERE state = 'active' AND source_message_id IN (${marks})`).all(...ids) : [],
    ];
    cutTalk(store, ids);
    cutRequest(store, source.id, quote);
    return JSON.stringify({ forgotten: ids.length, ...(kept.length ? { still_remembered: kept, next: "그 말에서 적어 둔 기억이 남아 있습니다. 대표가 그것까지 말한 것이면 remove 로 지웁니다" } : {}),
      say: store.reportLang() === "en" ? "I won't bring that up again. It's still in our chat." : "그 말은 다시 꺼내지 않을게요. 대화에는 남아 있어요." });
  });
}
