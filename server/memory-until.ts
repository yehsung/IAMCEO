// 0.4.0: 끝나는 날이 있는 기억. '다음 주는 출장이라 답이 늦어'가 그 주가 지나도 남지 않게 한다. 날짜는 서버가 도는 Mac 의 달력으로 본다.
import type { Database } from "bun:sqlite";
import { hasColumn } from "./db-v34.ts";
import { ApiError } from "./store.ts";

const pad = (n: number): string => String(n).padStart(2, "0");
export const dateOf = (at: number | string): string => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const today = (): string => dateOf(Date.now());

const ready = new WeakSet<Database>();
/** 끝난 기억을 거르는 SQL 조각. 칸이 없는 시험 DB 면 거르지 않는다. */
export function notEnded(db: Database): string {
  if (!ready.has(db) && hasColumn(db, "owner_memories", "until_date")) ready.add(db);
  return ready.has(db) ? ` AND (until_date IS NULL OR until_date >= '${today()}')` : "";
}

/** 되풀이되는 일의 날짜는 끝나는 날이 아니다('매달 5일까지 보내 줘'). */
const REPEATED = /매(?:일|주|달|월|년)|마다|\bevery\b/i;
/** 생일처럼 해마다 같은 날과 '다음 주부터'처럼 끝을 말하지 않은 것도 끝나는 날이 아니다. */
const TIMED = /(?:일|주|달|월|말|휴일|연휴|명절|추석|설날?|오늘|내일|모레|요일|때)\s*까지(?!도)|(?:다음|이번|다다음)\s*(?:주|달)(?!\s*(?:[월화수목금토일]요일)?\s*부터)|\d{1,2}\s*월\s*\d{1,2}\s*일(?:에는|에|은|엔|\s*(?:동안|하루))(?!.{0,8}(?:생일|기념일|태어))|\b(?:until|till|next (?:week|month)|this (?:week|month))\b/i;
const LAST_DAY = /(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*까지/g;
/** 기간을 말했는가. */
export const saysPeriod = (words: string): boolean => TIMED.test(words) && !REPEATED.test(words);

/** 대표가 기간을 말했으면 끝나는 날이 있어야 하고, 말하지 않았으면 없어야 한다. oneOff 는 '오늘·이번'처럼 한 번뿐인 말인가. 저장할 날짜를 돌려준다. */
export function requireUntil(words: string, raw: string | undefined, oneOff: boolean): string | null {
  const until = raw?.trim(), refuse = (message: string) => new ApiError(400, message, "invalid_body");
  if (!until) {
    if (saysPeriod(words)) throw refuse("대표가 기간을 말했습니다. 끝나는 날을 until 에 YYYY-MM-DD 로 주세요. 판 요약의 오늘 날짜로 셈합니다('다음 주'는 그 주의 일요일). 언제까지인지 모르면 적지 않고 넘어갑니다");
    return null;
  }
  const [y, m, d] = until.split("-").map(Number), date = new Date(y!, m! - 1, d), last = Date.now() + 366 * 86_400_000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || dateOf(date.getTime()) !== until) throw refuse(`until 을 읽을 수 없습니다: ${until}. YYYY-MM-DD 로 주세요`);
  if (!saysPeriod(words) && !oneOff) throw refuse("대표가 기간을 말하지 않았습니다. until 을 빼고 다시 하세요");
  if (until <= today()) throw refuse("until 은 내일부터입니다. 오늘만의 일이면 적지 않고 오늘만 그렇게 합니다");
  if (date.getTime() > last) throw refuse("until 은 한 해 안의 날짜입니다");
  const said = [...words.matchAll(LAST_DAY)].at(-1);
  if (said && until.slice(5) !== `${pad(Number(said[1]))}-${pad(Number(said[2]))}`) throw refuse(`until 이 대표가 말한 날(${said[0]})과 다릅니다`);
  return until;
}
