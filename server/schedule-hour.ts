// 0.5.0: 대표가 '내일 7시에'라고만 했으면 아침 7시인지 저녁 7시인지 서버도 AI 도 모른다. 비서가 묻지 않고 하나를 골라 예약하면 반은 12시간 어긋난다.
// 둘 다 그럴듯한 5~8시만 본다. '9시에 정리해 줘'는 오전, '2시에 회의'는 오후로 읽는 것이 보통이라 AI 의 판단에 맡긴다.
import { confirmedQuestion } from "./secretary-asked.ts";
import { localAt } from "./schedule-time.ts";
import type { Message, ScheduleWhen } from "../shared/types.ts";
import { ApiError, type Store } from "./store.ts";

const WORDS = ["다섯", "여섯", "일곱", "여덟"] as const;
/** 어느 쪽인지 드러내는 말. 이 말이 있으면 AI 가 읽고 정한다. */
const HALF = /오전|오후|아침|새벽|점심|저녁|밤|출근|퇴근|(?<![a-z])[ap]\.?\s?m(?![a-z])|morning|afternoon|evening|night/i;
/** 5~8시를 말한 자리. '7시간 뒤', '17시', '07:00'(24시간으로 쓴 때)은 아니다. */
const HOUR = /(?<![\d:.])([5-8])(?:\s*시(?!\s*간)|:[0-5]\d(?!\d)|\s*o'?clock)|\bat\s+([5-8])(?![\d:.]*\d|\s*%)|(?<!열)(다섯|여섯|일곱|여덟)\s*시(?!\s*간)/gi;

/** 말에 나온, 오전인지 오후인지 드러나지 않은 시(5~8). 가리는 말이 있으면 없다. */
export function bareHours(texts: readonly string[]): number[] {
  const said = texts.join("\n").normalize("NFC");
  return HALF.test(said) ? [] : [...new Set([...said.matchAll(HOUR)].map(m => m[3] ? WORDS.indexOf(m[3] as (typeof WORDS)[number]) + 5 : Number(m[1] ?? m[2])))];
}

/** 근거 글들이 5~8시라고만 했는데 둘 가운데 하나로 잡으려 하면 거절하고 한 번 묻게 한다. 오늘이고 오전이 이미 지났으면 물을 것이 없다. */
export function requireHalf(store: Store, sources: readonly Message[], when: ScheduleWhen, now: number, zone: string): void {
  const [hour, minute] = when.time.split(":").map(Number) as [number, number], twelve = hour % 12;
  if (twelve < 5 || twelve > 8) return;
  // '오전 7시 맞나요?'에 '응'이라고 했으면 가리는 말은 물은 글에 있다.
  const texts = sources.flatMap(m => { const asked = confirmedQuestion(store, m); return asked ? [m.body, asked.text] : [m.body]; });
  if (!bareHours(texts).includes(twelve)) return;
  const today = localAt(now, zone), half = (h: number) => `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  if (when.repeat === "once" && when.date === today.date && half(twelve) <= today.time) return;
  throw new ApiError(400, `대표가 ${twelve}시라고만 해서 오전인지 오후인지 알 수 없습니다. 예약하지 않았습니다. 짐작하지 말고 대표에게 한 번 물으세요(단추: "오전 ${twelve}시", "오후 ${twelve}시"). 이미 물어서 답을 받았으면 그 답을 한 대표 글 번호도 source_message_ids 에 넣으세요`, "schedule_time_invalid");
}
