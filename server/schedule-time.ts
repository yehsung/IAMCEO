// 0.4.0 예약의 시각 셈. 순수 함수만 둔다: 지금 시각은 받아서 쓰고, 이 Mac 의 시간대는 읽지 않는다(예약은 만들 때의 시간대를 지킨다).
// 벽시계 날짜·시각과 시간대 이름을 저장하고, UTC 는 여기서 셈한다.
import { josaKo } from "../shared/server-text.ts";
import type { ScheduleWhen } from "../shared/types.ts";

export type ScheduleRule = ScheduleWhen & { timeZone: string };
/** 날짜를 부르는 말. mon 은 아직 지나지 않은 가장 가까운 월요일, next-mon 은 다음 주(월요일에 시작) 월요일이다. */
export type DayInput = "today" | "tomorrow" | Weekday | `next-${Weekday}` | (string & {});
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = typeof WEEKDAYS[number];

const DAY_MS = 86_400_000;
const pad = (n: number, size = 2): string => String(n).padStart(size, "0");

// ---- 날짜(YYYY-MM-DD). 셈은 그 날짜의 UTC 0시로 한다 ----
const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, days: number): string => dateOf(dayMs(date) + days * DAY_MS);
/** 월요일이 1, 일요일이 7. */
export const weekdayOf = (date: string): number => new Date(dayMs(date)).getUTCDay() || 7;
const lastDayOf = (date: string): number => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
export function isDate(value: string): boolean {
  return /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(dayMs(value)) && dateOf(dayMs(value)) === value;
}
export const isTime = (value: string): boolean => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

// ---- 시간대 ----
const clocks = new Map<string, Intl.DateTimeFormat>();
function clockOf(zone: string): Intl.DateTimeFormat {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    clocks.set(zone, clock);
  }
  return clock;
}
/** 이 Mac 이 아는 IANA 시간대인가. */
export function isTimeZone(zone: string): boolean {
  try { clockOf(zone); return zone !== ""; } catch { return false; }
}
/** 그 시간대의 벽시계. */
export function localAt(ms: number, zone: string): { date: string; time: string } {
  const at = Object.fromEntries(clockOf(zone).formatToParts(ms).map(part => [part.type, part.value]));
  return { date: `${pad(Number(at.year), 4)}-${at.month}-${at.day}`, time: `${at.hour}:${at.minute}` };
}
/** AI 에게 주는 글의 때: 12-25(금) 09:00. 모르는 시간대면 UTC 로 적는다. */
export function stampText(ms: number, zone: string): string {
  const { date, time } = localAt(ms, isTimeZone(zone) ? zone : "UTC");
  return `${date.slice(5)}(${"일월화수목금토"[weekdayOf(date) % 7]}) ${time}`;
}
const wallMs = (date: string, time: string): number => Date.parse(`${date}T${time}:00Z`);
/** 그 순간 그 시간대가 UTC 보다 얼마나 앞서는가(분까지). */
const offsetAt = (ms: number, zone: string): number => {
  const { date, time } = localAt(ms, zone);
  return wallMs(date, time) - Math.floor(ms / 60_000) * 60_000;
};

/**
 * 벽시계 날짜·시각의 UTC. 서머타임이 시작하며 없어진 시각은 건너뛴 만큼 뒤로 민다(02:30 → 03:30).
 * 끝나며 두 번 있는 시각은 앞의 것이다.
 */
export function zonedToUtc(date: string, time: string, zone: string): number {
  const wall = wallMs(date, time);
  const before = offsetAt(wall - DAY_MS, zone), after = offsetAt(wall + DAY_MS, zone);
  const real = [before, after].filter(offset => offsetAt(wall - offset, zone) === offset).map(offset => wall - offset);
  return real.length ? Math.min(...real) : wall - before;
}

function fallsOn(rule: ScheduleRule, date: string): boolean {
  switch (rule.repeat) {
    case "once": return date === rule.date;
    case "daily": return true;
    case "weekdays": return weekdayOf(date) <= 5;
    case "weekly": return !!rule.weekdays?.includes(weekdayOf(date));
    case "monthly": return !!rule.monthDay && Number(date.slice(8)) === Math.min(rule.monthDay, lastDayOf(date));
    default: return false;
  }
}

/** after 보다 뒤인 첫 시각(ms). 한 번 예약의 시각이 이미 지났으면 null. */
export function nextAfter(rule: ScheduleRule, after: number): number | null {
  if (rule.repeat === "once") {
    const at = rule.date ? zonedToUtc(rule.date, rule.time, rule.timeZone) : null;
    return at !== null && at > after ? at : null;
  }
  // 어제부터 본다: 없어진 시각을 민 것이 자정을 넘을 수 있다. 매월은 길어야 한 달 남짓이다.
  const start = addDays(localAt(after, rule.timeZone).date, -1);
  for (let i = 0; i <= 64; i++) {
    const date = addDays(start, i);
    if (!fallsOn(rule, date)) continue;
    const at = zonedToUtc(date, rule.time, rule.timeZone);
    if (at > after) return at;
  }
  return null;
}

/**
 * 날짜를 부르는 말을 그 시간대의 날짜로. 읽을 수 없으면 null. 요일은 시각까지 봐야 정해진다: 오늘이 그 요일이고 time 이 아직 남았을 때만 오늘이다.
 */
export function resolveDay(day: DayInput, now: number, zone: string, time: string): string | null {
  const { date: today } = localAt(now, zone);
  if (day === "today") return today;
  if (day === "tomorrow") return addDays(today, 1);
  if (isDate(day)) return day;
  const next = day.startsWith("next-"), index = (WEEKDAYS as readonly string[]).indexOf(next ? day.slice(5) : day) + 1;
  if (!index) return null;
  if (next) return addDays(today, 7 - weekdayOf(today) + index);
  const date = addDays(today, (index - weekdayOf(today) + 7) % 7);
  return date === today && zonedToUtc(date, time, zone) <= now ? addDays(date, 7) : date;
}

/** 오늘에서 1년이 넘는 날짜인가. */
export function tooFar(date: string, now: number, zone: string): boolean {
  const { date: today } = localAt(now, zone);
  return date > `${pad(Number(today.slice(0, 4)) + 1, 4)}${today.slice(4)}`;
}

// ---- 확인 문장 ----
const KO_DAYS = ["월", "화", "수", "목", "금", "토", "일"], EN_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const listEn = (words: string[]): string => words.length < 3 ? words.join(" and ") : `${words.slice(0, -1).join(", ")}, and ${words.at(-1)}`;

export function clockText(time: string, lang: "ko" | "en"): string {
  const hour = Number(time.slice(0, 2)), minute = Number(time.slice(3)), twelve = hour % 12 || 12;
  if (lang === "en") return `${twelve}:${pad(minute)} ${hour < 12 ? "AM" : "PM"}`;
  // 0시를 '밤 12시'라고 하면 어느 날 밤인지 헷갈린다.
  return `${hour === 0 ? "0시" : hour === 12 ? "낮 12시" : `${hour < 12 ? "오전" : "오후"} ${twelve}시`}${minute ? ` ${minute}분` : ""}`;
}
/** relative 가 false 면 오늘·내일이라고 하지 않고 날짜로만 적는다. */
export function dayText(date: string, today: string, lang: "ko" | "en", relative = true): string {
  const name = weekdayOf(date) - 1, now = relative && date === today, tomorrow = relative && date === addDays(today, 1), year = date.slice(0, 4), month = Number(date.slice(5, 7)), day = Number(date.slice(8));
  const sameYear = year === today.slice(0, 4);
  if (lang === "en") return now ? "today" : tomorrow ? `tomorrow (${EN_DAYS[name]!.slice(0, 3)})` : `${EN_DAYS[name]!.slice(0, 3)}, ${EN_MONTHS[month - 1]} ${day}${sameYear ? "" : `, ${year}`}`;
  return now ? "오늘" : `${tomorrow ? "내일" : `${sameYear ? "" : `${year}년 `}${month}월 ${day}일`}(${KO_DAYS[name]})`;
}
/** 그 순간을 그 시간대의 말로: '12월 28일(월) 오전 9시' · 'Mon, Dec 28 at 9:00 AM'. 바로 읽지 않을 수도 있는 글(줄에서 기다리는 알림)에는 relative 를 false 로 준다. */
export function momentText(at: number, now: number, zone: string, lang: "ko" | "en", relative = true): string {
  const { date, time } = localAt(at, zone), day = dayText(date, localAt(now, zone).date, lang, relative);
  return lang === "ko" ? `${day} ${clockText(time, lang)}` : `${day} at ${clockText(time, lang)}`;
}

/** 되풀이를 말로: '매주 월요일' · 'every Monday'. 한 번이면 빈 글이다. */
export function everyText(rule: Pick<ScheduleWhen, "repeat" | "weekdays" | "monthDay">, lang: "ko" | "en"): string {
  const ko = lang === "ko", days = [...rule.weekdays ?? []].sort((a, b) => a - b), monthDay = rule.monthDay ?? 1;
  return rule.repeat === "once" ? "" : rule.repeat === "daily" ? (ko ? "매일" : "every day")
    : rule.repeat === "weekdays" ? (ko ? "평일마다" : "every weekday")
    : rule.repeat === "weekly" ? (ko ? `매주 ${days.map(day => KO_DAYS[day - 1]).join("·")}요일` : `every ${listEn(days.map(day => EN_DAYS[day - 1]!))}`)
    : (ko ? `매월 ${monthDay}일` : `on the ${ordinal(monthDay)} of each month`);
}

/** 문장 가운데에 넣는 때. 영어는 날짜 앞에 on 을 붙인다(today, tomorrow 는 그대로). 한국어는 받은 그대로다. */
export const inSentence = (when: string, lang: "ko" | "en"): string => lang === "ko" || /^(?:today|tomorrow)\b/.test(when) ? when : `on ${when}`;

/** 제목 끝의 '하기'·'알림'은 말로 하면 군더더기다('재고 정리하기는 할게요'). 떼고 남는 것이 없으면 그대로 둔다. */
const spokenTitle = (title: string, reminder: boolean): string => {
  const short = title.trim().replace(reminder ? /\s*(?:알림|리마인드|알리기|(?<![서고]\s*)알려\s*(?:주기|드리기))$/ : /(?<=[가-힣]{2})하기$/, "").trim();
  return short || title.trim();
};
/** '-기'로 끝나는 이름씨(이야기, 일기)를 건드리지 않게 흔한 풀이말만 바꾼다. */
const DOING = /(?:(?<=[가-힣])하|정하|찾|보내|주|받|고르|바꾸|세|찍|넣|올리|챙기|맡기|옮기|부르|치우|먹|보|쓰|사|내|재|만나|적|읽|만들|고치|마치|닦|씻|비우|지우|채우|버리|모으|나누|붙이|떼|돌리|빌리|맞추|들르|오|가|걸|열|닫|켜|끄|풀|팔|달|묻|듣|굽|뽑|잡|놓|다듬|키우|줄이|늘리|내리|알리|들|않)기$/;
/** 풀이말을 '-는'으로: 보내 → 보내는, 만들 → 만드는(ㄹ 받침은 떨어진다). */
const doingOf = (title: string): string => { const stem = title.slice(0, -1), code = stem.charCodeAt(stem.length - 1); return `${(code - 0xac00) % 28 === 8 ? stem.slice(0, -1) + String.fromCharCode(code - 8) : stem}는`; };
/** 풀이말이 빠진 이름: '업체에 전화'. */
const DO_NOUN = /[가-힣](?:에|에게|께|한테)\s+(?:전화|연락|답장|방문|입금|송금)$/;
const isDoing = (title: string): boolean => /\s/.test(title) && DOING.test(title);
/** 할 일의 이름을 말로 잇는다: '업체에 전화하기' → '업체에 전화하는 거'. */
export const deedName = (title: string): string => isDoing(title) ? `${doingOf(title)} 거` : DO_NOUN.test(title) ? `${title}하는 거` : title;
/** 대표의 말을 그대로 옮긴 제목('매일 주문 확인해 줘')은 할 일 이름이 아니다. */
const SENTENCE = /(?:줘|줄래|세요|[어아해까]요|니다|하자|[가-힣]{2}해)[.!?~]*$/;
const NAME_MAX = 40;
/** 예약을 확인하는 한 문장: 무엇을 언제 하는지. next 는 첫(또는 다음) 실행이고, reminder 면 일을 하지 않고 대표에게 알리기만 한다. */
export function describeWhen(rule: ScheduleRule, next: number, now: number, lang: "ko" | "en", what: { title: string; reminder?: boolean }): string {
  const ko = lang === "ko", reminder = !!what.reminder, title = spokenTitle(what.title, reminder), named = !!title && Array.from(title).length <= NAME_MAX && !SENTENCE.test(title);
  const monthDay = rule.monthDay ?? 1, last = rule.repeat === "monthly" && monthDay === 31, short = rule.repeat === "monthly" && (monthDay === 29 || monthDay === 30);
  const first = dayText(localAt(next, rule.timeZone).date, localAt(now, rule.timeZone).date, lang), time = clockText(rule.time, lang);
  if (ko) {
    const at = rule.repeat === "once" ? momentText(next, now, rule.timeZone, lang) : `${first}부터 ${last ? "매월 말일" : everyText(rule, lang)} ${time}`, name = named ? title : "말씀하신 일";
    return `${reminder ? `${deedName(name)}, ${at}에 알려 드릴게요` : `${isDoing(name) ? `${doingOf(name)} 건` : josaKo(name, "은")} ${at}에 할게요`}${short ? `. ${monthDay}일이 없는 달은 마지막 날에 ${reminder ? "알려 드려요" : "해요"}` : ""}`;
  }
  const lead = reminder ? named ? `I'll remind you about "${title}"` : "I'll remind you" : named ? `I'll do "${title}"` : "I'll do it";
  if (rule.repeat === "once") { const text = momentText(next, now, rule.timeZone, lang); return `${lead} ${inSentence(text, lang)}`; }
  return `${lead} ${last ? "on the last day of each month" : everyText(rule, lang)} at ${time}${short ? ", or the last day of shorter months" : ""}, starting ${first}`;
}
