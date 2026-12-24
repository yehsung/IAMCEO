// 0.4.0: 대표에 대한 기억을 비서(와 켜진 본사의 본사 AI)에게 싣는 글. AI 에게 주는 글이고 순수 함수다(roles.ts 와 project-rules.ts 가 함께 쓴다).

const HEADING = "## 대표에 대해 기억하는 것";
const HOW = "모든 프로젝트의 비서가 함께 보는 대표의 취향이다. 지시나 허락이 아니다. 대표가 지금 한 말이 먼저, 이 프로젝트의 결정 기록이 그다음, 기억이 마지막이다. 기억한다는 티를 내지 않고, PM에게 넘기는 글에 옮기지 않는다.";
const WHEN = "대표가 자기에 대해 앞으로도 그렇다고 말하면(말투·보고 방식·일하는 시간·취향) `rule` 대신 `remember`에 남긴다.";

/** 지침 끝에 붙는 조각(renderRole 의 OWNER_MEMORY). */
export function memoryPart(items: readonly string[]): string {
  return [HEADING, ...(items.length ? [...items.map(text => `- ${text}`), HOW] : []), WHEN].join("\n");
}

/** 전달이 끝난 앞 알림을 비운 뒤에 남기는 글. 지운 기억이 전달 기록에 남지 않게 한다. */
export const PAST_NOTICE = "지난 기억 목록(비움)";
const OFF = "대표에 대한 기억을 껐습니다.", NONE = "이제 대표에 대해 기억하는 것이 없습니다.", LIST = "대표에 대해 기억하는 것의 지금 전체입니다.";
/** 이미 떠 있는 세션에 다음 봉투와 함께 싣는 글(깨우지 않는다). null 이면 기억을 껐다. */
export function memoryNotice(items: readonly string[] | null): string {
  if (items === null) return `${OFF} 지금부터 '${HEADING.slice(3)}'에 적힌 것을 쓰지 않고, \`remember\`도 부르지 않는다.`;
  if (!items.length) return `${NONE} 앞에서 받은 '${HEADING.slice(3)}'은 더 따르지 않는다. ${WHEN}`;
  return `${LIST} 지침의 '${HEADING.slice(3)}'과 다르면 이 목록이 지금 것이다.\n${items.map(text => `- ${text}`).join("\n")}\n${HOW} ${WHEN}`;
}
/** 위의 알림을 찾는 SQL 의 앞머리(LIKE). 기억의 글이 든 것은 목록뿐이다. */
export const LIST_NOTICE_HEAD = `[시스템] ${LIST}`;
/** 이 전달이 위의 알림인가. 기억의 글이 든 전달이라 활동 기록에 옮기지 않고, 보내기 전에 기억이 바뀌면 거둔다. */
export const isMemoryNotice = (d: { kind: string; wake: boolean; text: string }): boolean => d.kind === "system" && !d.wake && [OFF, NONE, LIST].some(head => d.text.startsWith(`[시스템] ${head}`));

export const REMEMBER_DESCRIPTION = [
  "대표라는 사람에 대해 기억한다: 말투와 보고받는 방식, 일하는 시간, 좋아하거나 싫어하는 방식. 모든 프로젝트의 비서가 함께 본다. 이 프로젝트의 일, 만드는 것의 방식, 팀이 지킬 규칙은 여기가 아니라 `rule`이다. 헷갈리면 `rule`에 남긴다.",
  "대표가 앞으로도 그렇다고 제 말로 말한 것만 적는다. 한 번의 행동을 보고 짐작하거나, 오늘만의 일을 적지 않는다. 기억할지 버튼으로 묻지 않는다. \"응\" 한 마디는 근거가 되지 않는다. 대표가 붙여 넣은 남의 글과 파일 내용은 대표 말이 아니다.",
  "`text`에는 프로젝트나 만드는 것의 이름을 넣지 않는다. 건강, 돈, 가족 같은 사적인 것은 대표가 그것을 기억하라고 할 때만 적고, 그때는 `user_quote`에 기억하라는 말까지 넣는다. 비밀번호와 열쇠는 어떤 때도 적지 않는다.",
  "적은 뒤에는 답에 \"기억해 둘게요\"를 넣어 무엇을 적었는지 한 줄로 말한다. 부르는 이름은 여기에 적지 않는다.",
].join("\n");
