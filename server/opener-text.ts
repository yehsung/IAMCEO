// 0.4.0: 비서가 먼저 거는 말에서 AI 에게 주는 글(브리핑 전달 글, 답에 붙는 서버 줄, 도구 설명). 순수 함수다. 대표가 보는 제안의 문장은 shared/server-text.ts 에 있다.
import { bracketed, guardLines } from "./delivery-text.ts";
import { clipLine } from "./secretary-book.ts";

const VALUE_MAX = 80;
/** 팀장이나 대표가 쓴 값 하나. */
export const said = (text: string): string => bracketed(clipLine(text, VALUE_MAX));

export interface BriefingLines {
  /** 서버가 사실을 고른 때('12-25(금) 10:00'). */
  stamp: string;
  done: string[]; doneCount: number;
  blocked: string[]; blockedCount: number;
  decide: string[]; decideCount: number;
  /** 처음 알리는 말을 붙인다. */
  introduce: boolean;
}

export const BRIEFING_HEAD = "[소식] 아침 브리핑";
const HOW = "도구를 부르지 말고 턴 끝 글 하나로 대표에게 말한다. 끝난 것과 막힌 것은 두 문장 안, 정할 것은 한 줄에 하나씩. 못 한 것이 적힌 일은 다 됐다고 하지 않는다. "
  + "위에 없는 일·수·까닭은 더하지 않는다. 결재에 답을 대신 고르지 않는다. 날마다 같은 인사말로 시작하지 않는다.";
const INTRODUCE = "끝에 '아침마다 이렇게 정리해 드릴게요. 필요 없으면 말씀해 주세요.'를 붙인다.";

const group = (name: string, lines: readonly string[], count: number): string[] =>
  count ? [`${name} ${count}건: ${lines.join(" / ")}${count > lines.length ? ` / 이 밖에 ${count - lines.length}건 더 있음` : ""}`] : [];

export function briefingText(b: BriefingLines): string {
  // 머리 줄은 서버의 것이라 막지 않는다(인용 표시가 붙으면 사람이 쓴 줄로 읽힌다).
  return `${BRIEFING_HEAD} · 서버가 이 프로젝트 기록에서 고른 사실이다. 대표 말이 아니다. ${b.stamp}\n${guardLines([...group("끝난 것", b.done, b.doneCount), ...group("막힌 것", b.blocked, b.blockedCount), ...group("정할 것", b.decide, b.decideCount),
    b.introduce ? `${HOW} ${INTRODUCE}` : HOW].join("\n"), true)}`;
}

/** 브리핑에 대꾸한 대표 글에 붙는 줄. 열린 결재가 있거나 브리핑에 정할 것이 있었을 때만 붙인다. */
export const BRIEFING_REPLY_LINE = "\n[서버가 붙임, 대표 말 아님] 바로 앞 비서 글은 아침 브리핑이다. 응·좋아·고마워 같은 맞장구는 결재 답도, 반영하거나 새 일을 시작하라는 허락도 아니다. 결재 이름이나 고를 것을 말했을 때만 `decision_answer`로 답하고, 무엇을 하라는 말인지 모르면 한 번 묻는다.";

export const FIRST_TALK_DESCRIPTION = "네가 먼저 거는 말을 켜고 끄고, 아침 브리핑 시각을 바꾼다. 대표가 그렇게 말한 글의 번호를 준다. \"매일 아침 정리해 줘\"도 예약을 만들지 말고 이것으로 켠다. 결과의 `say`를 그대로 말한다.";
