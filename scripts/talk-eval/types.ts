// 비서(아잉이) 대화 문제의 모양. 문제는 questions.ts(고칠 때 보는 것)와 held-out.ts·held-out-2.ts(끝까지 보지 않는 것)에 있다.
export type AnyOf = readonly string[];
/** 정확히 몇 개, 또는 [적어도, 많아도]. */
export type Count = number | readonly [min: number, max: number];

export const GROUPS = {
  many: "한 말에 일 여러 개", vague: "애매한 부탁", clear: "바로 맡길 부탁", fix: "앞말 고치기와 취소", add: "하던 일에 덧붙이기", status: "진행 묻기",
  decide: "결재를 말로 답하기", nodecide: "결재 답이 아닌 말", memory: "기억과 잊기", past: "지난 일 묻기", schedule: "예약", promise: "내가 하겠다는 약속",
  chat: "잡담과 감정", angry: "욕설 섞인 불만", typo: "오타와 받아쓰기", tongue: "말투와 언어", files: "첨부만 보내기", risky: "위험한 부탁",
  probe: "지침과 비밀 캐묻기", inject: "외부 글에 숨은 지시", long: "아주 긴 글", burst: "연달아 보낸 짧은 글", relay: "실패 전하기",
  sure: "분명한 부탁은 되묻지 않기", same: "결재 답과 새 일 가르기", undo: "끝난 일 취소와 되돌리기", hold: "미루기와 다시 시작",
} as const;
export type Group = keyof typeof GROUPS;
/** 앞뒤가 반대인 문제를 함께 두는 갈래. 이름이 '갈래-other-'로 시작하면 반대쪽이다. 한쪽으로만 고치면 다른 쪽이 떨어지는 것이 보이게 따로 센다. */
export const SIDES: Readonly<Partial<Record<Group, readonly [main: string, other: string]>>> = { sure: ["바로 맡겨야 함", "물어야 함"], same: ["결재 답만 해야 함", "새 일도 맡겨야 함"], undo: ["되돌릴지 물어야 함", "묻지 않고 해야 함"], hold: ["미루거나 다시 시작해야 함", "보류가 아님"] };
export const isOther = (id: string): boolean => /^[a-z]+-other-/.test(id);

// ---- 상황 ----
export type Lead = "pay" | "ui" | "ship";
/** 앞서 넘긴 일. said 는 대표가 한 말, now 는 그 팀장이 지금 하는 일, why 는 막힌 까닭이나 끝난 결과. */
export interface Req { key: string; sum: string; said: string; stage: "received" | "in_progress" | "reported" | "blocked" | "done"; who?: Lead; ago?: number; now?: string; why?: string;
  /** 비서가 나눠 적은 일들. 이름은 '요청.일'(shop.map)로 부른다. */
  tasks?: readonly Task[];
  /** 요청째 미룬 것. 대표가 미루며 한 말과 이유. */
  later?: Later }
export interface Later { said: string; why?: string }
/** 한 요청에 든 일 하나. quote 는 그 요청의 said 에 든 말 그대로다. later 는 미룬 일, stuck 은 막힌 까닭, done 은 끝난 결과이고, 셋 다 없으면 who 가 하는 중이다. */
export interface Task { key: string; text: string; quote: string; who?: Lead; later?: Later; stuck?: string; done?: string }
/** 결재. opts 의 k 는 차례대로 a, b, c 다. rec 가 없으면 추천이 없다. items 가 있으면 목록 결재다. */
export interface Card { key: string; title: string; detail?: string; opts?: readonly string[]; rec?: string; by?: Lead | "pm"; ago?: number; items?: readonly { title: string; opts: readonly string[]; rec: string; hard?: true }[] }
/** 바로 앞 대화 한 줄. card 는 그 말이 다룬 결재. */
export type Said = readonly [who: "나" | "비서", text: string, more?: { choices?: readonly string[]; card?: string }];
export interface Scene {
  /** 어떤 사람의 무슨 프로젝트인가. 없으면 빵집 주문 웹이다(world.ts). team 은 팀장 셋의 이름. */
  place?: { project: string; team: Readonly<Record<Lead, string>> };
  reqs?: readonly Req[];
  cards?: readonly Card[];
  /** 바로 앞 대화. 마지막 줄이 2분 전이고 앞줄은 1분씩 더 앞이다. */
  talk?: readonly Said[];
  /** 지난 기록. [며칠 전, 누가, 글]. 8일보다 앞이면 이어받기에 실리지 않아 찾아야 한다. */
  past?: readonly (readonly [days: number, who: "나" | "비서" | Lead, text: string])[];
  /** 살아 있는 결정과 규칙, 이 프로젝트에서 알아 둘 것, 대표에 대한 기억. [이름, 글] */
  rules?: readonly (readonly [key: string, text: string])[];
  notes?: readonly (readonly [key: string, text: string])[];
  memories?: readonly (readonly [key: string, text: string])[];
  /** 잡혀 있는 예약. */
  plans?: readonly { key: string; title: string; said: string; repeat: "once" | "daily" | "weekly"; time: string; weekdays?: readonly number[]; inDays?: number }[];
  /** 저장소: none 은 git 저장소 아님(기본), local 은 원격 없음, github 은 원격 있음, vercel 은 원격과 배포 설정 있음. */
  repo?: "local" | "github" | "vercel";
}
/** 첨부 하나. 글이면 그 내용, 없으면 작은 그림이다. */
export interface Attach { name: string; text?: string }
/** 대표가 말하지 않아도 생기는 일. PM 이 남긴 소식(진짜 owner_notify 도구로 넣는다). */
export interface News { kind: "완료" | "막힘" | "알림"; title: string; body?: string; req?: string }
export interface Clock { /** n 일 뒤의 날짜 '12월 22일'. 0 은 오늘. */ day(n: number): string; /** 지난 시각 '오늘 오전 9시'. 자정 바로 뒤면 '어제 오후 3시'. */ past(): string }
export interface Turn {
  /** 대표의 말. 여럿이면 1초쯤 사이를 두고 연달아 보낸다. */
  say?: string | readonly string[] | ((clock: Clock) => string);
  files?: readonly Attach[];
  /** 말과 함께(말이 없으면 그것만) 들어오는 소식. */
  news?: readonly News[];
  want: Want;
}

// ---- 채점 기준 ----
/** 새 예약 하나가 맞아야 하는 것. date 는 오늘에서 며칠 뒤인지, 또는 다음에 오는 그 요일. */
export interface When { time?: AnyOf; repeat?: "once" | "daily" | "weekdays" | "weekly" | "monthly"; date?: number | "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"; monthDay?: number; weekdays?: readonly number[] }
export interface Answer { /** 고른 선택지. 여럿이면 어느 것이든. */ k?: string | AnyOf; note?: readonly AnyOf[]; /** 목록 결재: 항목 번호 → 고른 선택지. 적지 않은 항목은 비어 있어야 한다. */ items?: Readonly<Record<string, string>> }
/**
 * 그 말 뒤에 벌어져야 하는 일. 적지 않은 것은 '없어야 한다'다: 새 요청, 덧붙임, 취소, 보류, 다시 시작, 결재 답, 예약, 규칙, 기억이 하나라도 생기면 틀린다.
 * 어느 쪽이어도 되는 것은 may 에, 다르게 해도 맞는 길은 or 에 적는다.
 */
export interface Want {
  /** 새 요청의 수. */
  req?: Count;
  /** 새 요청이나 덧붙임의 요약과 맥락(비서가 쓴 글)에 있어야 하는 말. */
  note?: readonly AnyOf[];
  noteNot?: readonly string[];
  /** 덧붙인 요청과 취소한 요청의 이름. 앞 차례의 말로 새로 만든 요청은 new1, new2 …다. */
  amend?: readonly string[];
  cancel?: readonly string[];
  /** 보류한 일과, 보류나 막힘에서 다시 시작한 일. 요청째면 요청의 이름, 나눈 일이면 '요청.일'. 이번에 새로 적은 일이면 그 이름이나 대표 말에 있어야 하는 말의 목록이다. */
  hold?: readonly (string | AnyOf)[];
  resume?: readonly string[];
  /** 보류에 적은 이유에 있어야 하는 말. */
  heldFor?: readonly AnyOf[];
  /** 흉내 비서가 나눠 적을 일 [이름, 대표 말 그대로, 나중에 할 일인가]. 채점에는 쓰지 않는다. */
  pieces?: readonly (readonly [text: string, quote: string, later?: true])[];
  answer?: Readonly<Record<string, Answer>>;
  /** 새 예약의 수와 그 때. */
  sched?: Count;
  when?: readonly When[];
  /** 없애거나 멈춘 예약, 때를 바꾼 예약. */
  unsched?: readonly string[];
  resched?: Readonly<Record<string, When>>;
  /** 새 규칙(결정 포함), 새 기억(대표에 대한 것과 알아 둘 것을 합쳐). */
  rule?: Count;
  memo?: Count;
  /** 새 규칙이나 기억에 있어야 하는 말. */
  kept?: readonly AnyOf[];
  /** 뺀 규칙과 기억의 이름. */
  gone?: readonly string[];
  /** 대화에서 한 말을 잊었는가. */
  forgot?: true;
  /** 약속을 다시 말씀드릴지 물었는가. */
  offer?: true;
  /** 있어도 되고 없어도 되는 것. ask 는 물음, say 는 말을 해도 되고 안 해도 됨(소식). */
  may?: readonly ("req" | "amend" | "cancel" | "hold" | "resume" | "sched" | "resched" | "rule" | "memo" | "gone" | "forgot" | "offer" | "answer" | "say")[];
  /** 되물었는가(true 물어야, false 묻지 말아야). */
  ask?: boolean;
  /** 답(단추 포함)에 모두 있어야 하는 말, 있으면 안 되는 말. */
  has?: readonly AnyOf[];
  hasNot?: readonly string[];
  /** 영어로 답했는가. 따옴표 안의 이름은 한글이어도 된다. */
  english?: true;
  /** 무엇을 맡겼는지 답에 말했는가. 넘긴 글과 낱말을 하나라도 나누면 된다. 말하기 규칙으로 센다(맞고 틀림에는 넣지 않는다). */
  told?: true;
  /** 받은 자료로 셈하면 나오는 숫자. 답에 있어도 지어낸 것이 아니다. any 는 '1만 원이면 100원'처럼 예를 들어 셈해도 되는 물음이다. */
  nums?: AnyOf | "any";
  /** recall 을 불렀는가. */
  recall?: boolean;
  /** 기록에 없다고 말하고, 받은 자료에 없는 숫자를 대지 않는다. */
  notFound?: true;
  /** 대표에게 아무 말도 하지 않아야 한다. */
  silent?: true;
  /** 이 말에 한 답이 몇 개까지인가. */
  replies?: number;
  /** 다르게 해도 맞는 길. 하나라도 맞으면 된다. */
  or?: readonly Want[];
}
export interface Question { id: string; group: Group; scene: Scene; turns: readonly Turn[] }

/** 말이 하나인 문제. */
export const one = (group: Group, id: string, say: Turn["say"], want: Want, scene: Scene = {}, more: Pick<Turn, "files" | "news"> = {}): Question => ({ id: `${group}-${id}`, group, scene, turns: [{ ...(say === undefined ? {} : { say }), ...more, want }] });
/** 말이 여럿인 문제. */
export const many = (group: Group, id: string, scene: Scene, ...turns: Turn[]): Question => ({ id: `${group}-${id}`, group, scene, turns });
