// 비서가 답한 뒤에 성공한 일을 대표에게 알린다. 답한 턴의 끝 글은 대표에게 가지 않으므로('네' 한 마디로 끝내게 한다), 그 뒤에 만든 예약이나 적은 기억은 서버가 말하지 않으면 대표가 모른다.
// 여기서는 도구의 결과에서 한 일을 읽고, 이 턴의 비서 글이 이미 그 말을 했는지 본다. 언제 볼지는 secretary-turns.ts 가 정한다.
import { openItems } from "./decision-items.ts";
import { josaKo } from "../shared/server-text.ts";
import type { Member, Message } from "../shared/types.ts";
import { normalizeSpace } from "./delivery-text.ts";
import { recordSecretaryAnswer, type SecretaryAnswerOptions } from "./flows/secretary.ts";
import { schedules } from "./schedules.ts";
import { saySchedule } from "./schedule-tool.ts";
import { localAt } from "./schedule-time.ts";
import { clipLine, secretaryBook } from "./secretary-book.ts";
import type { Store } from "./store.ts";
import { langFor } from "./talk-lang.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

export interface Deed {
  /** 대표에게 할 한 문장(마침표 없이). */
  say: string;
  /** 이 턴의 비서 글들(이어 붙인 것)이 이미 그 말을 했는가. */
  told(said: string): boolean;
  /** 예약이다: 답하기 전에 만들었어도 답에 그 말이 없으면 알린다. 때는 대표가 꼭 확인해야 하는 말이다. */
  schedule?: true;
}

const NAME_MAX = 40;
/** 어느 일에나 붙는 낱말. 같은 낱말이 있어도 그 일을 말한 것이 아니다. */
const COMMON = new Set(["하기", "만들", "고치", "바꾸", "바꾼", "추가", "수정", "변경", "확인", "정리", "요청", "대표", "작업", "내용", "새로", "the", "and", "for", "make", "add", "chan", "upda", "fix"]);
const headsOf = (text: string): string[] => text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => Array.from(word).length > 1).map(word => Array.from(word).slice(0, /[가-힣]/.test(word) ? 2 : 4).join("")).filter(head => !COMMON.has(head));
/** 그 일의 이름에 든 낱말을 하나라도 말했는가. */
const names = (said: string, name: string): boolean => { const heads = headsOf(said); return headsOf(name).some(head => heads.includes(head)); };
/** 긴 한 줄을 말했는가. 낱말 하나만 겹치는 것은 다른 일을 말한 것일 수 있다. */
const covers = (said: string, line: string): boolean => { const heads = headsOf(said), wanted = [...new Set(headsOf(line))]; return wanted.length > 0 && wanted.filter(head => heads.includes(head)).length * 2 > wanted.length; };
const ALL = /둘\s*다|셋\s*다|모두|전부|각각|다\s+(?:맡|전|넘)|\b(?:both|all of)\b/i;

const KO_HOURS = ["열두", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열", "열한"];
/** 그 시각을 말했는가: '10시', '열 시', '22:00', '10 AM'. */
function saysClock(said: string, time: string): boolean {
  const hour = Number(time.slice(0, 2)), minute = time.slice(3), twelve = hour % 12 || 12, hours = [...new Set([hour, twelve])].join("|");
  if (new RegExp(`(?<!\\d)0?(?:${hours}):${minute}(?!\\d)`).test(said)) return true;
  const rest = minute === "00" ? "(?!\\s*\\d+\\s*분|\\s*반)" : minute === "30" ? "\\s*(?:30\\s*분|반)" : `\\s*${Number(minute)}\\s*분`;
  return new RegExp(`(?<![\\d가-힣])(?:0?(?:${hours})|${KO_HOURS[twelve % 12]})\\s*시(?!간)${rest}`).test(said) || minute === "00" && new RegExp(`(?<!\\d)${twelve}\\s*(?:am|pm)\\b`, "i").test(said)
    || hour === 12 && /정오|\bnoon\b/i.test(said) || hour === 0 && /자정|\bmidnight\b/i.test(said);
}
const DAY_WORDS = /오늘|내일|모레|매일|매주|매월|매달|평일|요일|\d+\s*일|(?:분|시간)\s*(?:뒤|후|있다)|\b(?:today|tomorrow|every|daily|weekly|monthly|minutes?|hours?|on (?:mon|tue|wed|thu|fri|sat|sun))/i;
/** 몇 분 뒤로 잡은 예약은 그 말이 곧 때를 말한 것이다. */
const SOON = /(?:분|시간)\s*(?:뒤|후|있다)|\bin (?:an?|half an|\d+) (?:minutes?|hours?)\b/i;

const quoted = (text: string): string => `'${clipLine(text, NAME_MAX).replace(/['‘’]/g, "")}'`;
/** 따옴표 친 이름 뒤의 토씨. */
const topic = (name: string): string => { const bare = name.slice(1, -1); return name + josaKo(bare, "은").slice(bare.length); };
/** '로'와 '으로'. */
const by = (name: string): string => { const code = name.charCodeAt(name.length - 2) - 0xac00, last = code >= 0 && code <= 11171 ? code % 28 : 0; return name + (last && last !== 8 ? "으로" : "로"); };
const json = (text: string): Record<string, unknown> => { try { const value = JSON.parse(text); return value && typeof value === "object" ? value as Record<string, unknown> : {}; } catch { return {}; } };

/** 성공한 도구 부름이 대표에게 알릴 일이면 그 말. 목록 보기, 스스로 대표에게 말하는 부름(reply, offer), 바뀐 것이 없는 부름은 null 이다. */
export function deedOf(store: Store, name: string, args: Record<string, unknown>, result: string): Deed | null {
  const text = (key: string): string => typeof args[key] === "string" ? args[key] as string : "";
  const source = store.getMessage((text("source_message_id") || (Array.isArray(args.source_message_ids) ? String(args.source_message_ids[0] ?? "") : "")).trim().replace(/^#/, ""));
  const ko = langFor(store, source?.body || text("user_quote")) === "ko";
  if (name === "schedule") return scheduleDeed(store, text("action"), json(result), ko, args.in_minutes !== undefined);
  if (name === "remember" || name === "first_talk") {
    const { say, existing } = json(result);
    if (typeof say !== "string" || !say || existing) return null;
    return { say: say.replace(/[.\s]+$/, ""), told: said => name === "remember" ? /기억|기록|적어\s*(?:둘|뒀|놓)|메모|앞으로|잊|지웠|\b(?:remember|noted|forget|forgotten|from now on)\b/i.test(said) : /브리핑|제안|먼저\s*(?:말|여쭤)|\b(?:briefing|suggest)/i.test(said) };
  }
  if (name === "rule" && text("action") !== "list") {
    const add = text("action") === "add", rule = text("text"), once = text("kind") === "decision";
    return { say: add ? ko ? `${once ? "정하신 것을" : "앞으로 지킬 것으로"} 적어 뒀어요: ${clipLine(rule, 120)}` : `I've noted this for the team: ${clipLine(rule, 120)}` : ko ? "그 기록은 뺐어요" : "I've removed that rule",
      told: said => /기억|기록|적어\s*(?:둘|뒀|놓)|앞으로|정(?:했|해\s*(?:둘|뒀))|뺐|뺄게|지웠|\b(?:noted|remember|rule|from now on|removed)\b/i.test(said) || covers(said, rule) };
  }
  if (name === "decision_answer") {
    const decision = store.getDecision(text("decision_id").trim().replace(/^#/, ""));
    if (!decision) return null;
    const title = quoted(decision.title), option = decision.options.find(o => o.k === decision.choice), left = decision.items && args.items ? openItems(decision.items).length : 0;
    const say = args.hold ? ko ? `${title} 결재는 답하실 때까지 시작하지 않을게요` : `I'll hold ${title} until you decide`
      // 항목 가운데 일부만 답했다. 다 끝난 것으로 들리면 남은 것을 잊는다.
      : left ? ko ? `${title} 결재는 말씀하신 것만 답했어요. ${left}가지는 카드에 남아 있어요` : `I passed on what you decided for ${title}. ${left} still open on the card`
      : option ? ko ? `${title} 결재는 ${by(quoted(option.label))} 답했어요` : `I answered ${title} with ${quoted(option.label)}` : ko ? `${title} 결재에 말씀하신 대로 답했어요` : `I passed your answer on ${title}`;
    return { say, told: said => names(said, decision.title) || !!option && said.includes(normalizeSpace(option.label)) || ALL.test(said) || /답(?:했|을?\s*전|으로\s*(?:전|처리))|결재.{0,12}(?:전했|답|처리)/.test(said) };
  }
  if (name === "request" && !text("reply").trim()) {
    const id = /#(rq_[\w-]+)/.exec(result)?.[1], request = id ? secretaryBook(store).request(id) : null, action = text("action");
    // 이미 넘겼거나 이미 취소한 것이면 새로 한 일이 없다.
    if (!request || /이미 (?:넘긴|취소한|실린)/.test(result)) return null;
    const title = quoted(request.summary);
    const partly = /덧붙인 일만 취소/.test(result), built = /본판에 넣지 않게/.test(result);
    const say = partly ? ko ? `${title}에 덧붙인 일만 하지 않을게요. 나머지는 그대로예요` : `I'll skip only what you added to ${title}. The rest stays as is`
      : built ? ko ? `${topic(title)} 이미 만든 것을 프로젝트에 합치지 않게 전했어요` : `I've told them not to merge what was already built for ${title}`
      : action === "create" ? ko ? `${topic(title)} PM에게 맡겼어요` : `I've handed ${title} to the PM` : action === "amend" ? ko ? `${title} 일에 덧붙인 말도 전했어요` : `I've passed on what you added to ${title}` : ko ? `${topic(title)} 그만하라고 전했어요` : `I've told them to stop ${title}`;
    return { say, told: said => names(said, `${request.summary} ${text("note")}`) || ALL.test(said) };
  }
  return null;
}
function scheduleDeed(store: Store, action: string, result: Record<string, unknown>, ko: boolean, soon: boolean): Deed | null {
  const id = (result.schedule as { id?: string } | undefined)?.id;
  if (!id || result.existing || !["create", "update", "pause", "resume", "remove"].includes(action)) return null;
  const s = schedules(store).get(id), name = quoted(s.title);
  if ((action === "create" || action === "update" || action === "resume") && s.nextAt) {
    // 지금부터 얼마 뒤로 잡은 예약은 저장한 시각이 곧 그때다.
    const { time } = localAt(Date.parse(s.nextAt), s.timeZone);
    return { schedule: true, say: saySchedule(store, s), told: said => saysClock(said, time) || soon && SOON.test(said) || names(said, s.title) && DAY_WORDS.test(said) };
  }
  const told = (said: string) => /예약|알림|\b(?:schedule|reminder)/i.test(said) || names(said, s.title);
  if (action === "pause") return { schedule: true, told, say: ko ? `${name} 예약은 멈춰 뒀어요` : `I've paused ${name}` };
  if (action === "remove") return { schedule: true, told, say: ko ? `${name} 예약은 지웠어요` : `I've removed ${name}` };
  return null;
}

/** 아직 말하지 않은 일을 대표에게 한 글로 남긴다. since 는 이 턴이 시작한 때. 남긴 말을 돌려주고, 다 말했으면 null 이다. */
export function tellDeeds(store: Store, secretary: Member, deeds: readonly Deed[], since: string, deliveries?: SecretaryAnswerOptions["deliveries"]): string | null {
  const written = store.db.query<{ id: string; title: string; body: string }, [string, string, string]>(`SELECT id, title, body FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND ${NOT_AI_NOTICE} AND at >= ? ORDER BY at, rowid`).all(secretary.projectId, secretary.id, since);
  const said = normalizeSpace(written.map(m => `${m.title} ${m.body}`).join(" ").normalize("NFC")), untold = deeds.filter(deed => !deed.told(said));
  if (!untold.length) return null;
  const say = [...new Set(untold.map(deed => deed.say))].join(". ").replace(/(?<![.!?])$/, "."), last = written.at(-1), message = last && store.getMessage(last.id);
  // 단추는 비서의 마지막 글에만 살아 있다. 새 글을 남기면 물음이 묻히므로 그 글에 붙인다. 단추의 이름을 적은 줄은 글 끝에 둔다.
  if (message?.choices?.length) store.setMessageBody(message.id, withDeed(message, say));
  else recordSecretaryAnswer(store, secretary, say, { news: false, since, ...(deliveries ? { deliveries } : {}) });
  return say;
}
const withDeed = (message: Message, say: string): string => message.body.trim() ? `${say}\n\n${message.body}` : say;
