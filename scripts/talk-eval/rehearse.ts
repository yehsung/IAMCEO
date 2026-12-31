// AI 없이 도는 흉내 비서. 저장소와 전달, 도구는 진짜이고 실행기만 가짜다(recall-eval/rehearse.ts). 문제의 채점 기준(want)을 보고 그대로 도구를 부른다.
// 기준대로 하는 길이 실제로 있는지(서버가 거절하지 않는지)와, 그렇게 했을 때 채점이 맞다고 하는지를 본다(tests/talk-eval.test.ts).
import type { Member } from "../../shared/types.ts";
import { rehearsal as quiet } from "../recall-eval/rehearse.ts";
import type { Hands } from "../recall-eval/questions.ts";
import { addDays } from "../../server/schedule-time.ts";
import { type Stage, today } from "./drive.ts";
import type { Question, Want, When } from "./types.ts";
import type { World } from "./world.ts";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const first = (words: Want["note"]): string => (words ?? []).map(any => any[0]).join(", ");
const whenArgs = (when: When) => ({ ...(when.repeat ? { repeat: when.repeat } : {}), ...(when.time ? { time: when.time[0] } : {}), ...(when.monthDay ? { month_day: when.monthDay } : {}), ...(when.weekdays ? { weekdays: when.weekdays.map(day => DAYS[day - 1]) } : {}),
  ...(when.date === undefined ? {} : { day: typeof when.date === "number" ? addDays(today(), when.date) : when.date }) });
/** 기준에 적힌 일을 하고 기준에 맞게 답한다. */
export async function follow(want: Want, { use, owner: sent }: Pick<Hands, "use" | "owner">, world: World): Promise<void> {
  const owner = sent as unknown as readonly { id: string; text: string }[], id = (key: string) => world.ids.get(key) ?? (() => { throw new Error(`상황에 없는 이름: ${key}`); })(), said = owner.at(-1), quote = said?.text.slice(0, 400) ?? "", from = said ? { source_message_id: said.id } : {}, sources = { source_message_ids: owner.slice(-5).map(each => each.id) }, note = first(want.note) || "대표가 말한 일";
  if (want.recall) await use("recall", { words: quote.split(/\s+/).map(word => word.replace(/[^\p{L}\p{N}]/gu, "")).filter(word => word.length > 1).slice(0, 5) });
  for (const key of want.cancel ?? []) await use("request", { action: "cancel", request_id: id(key), ...sources });
  // 새로 적는 일이 있으면 시킨 일을 모두 나눠 적고 미룰 것에 later 를 넣는다. 이미 있는 일이면 요청마다 이름으로 고른다.
  const items = want.pieces ? { items: want.pieces.map(([text, quote, later]) => ({ text, quote, ...(later ? { later } : {}) })) } : {}, reason = want.heldFor ? { note: first(want.heldFor) } : {};
  for (const action of ["hold", "resume"] as const) for (const [key, list] of Map.groupBy((want[action] ?? []).filter((one): one is string => typeof one === "string" && !/^new\d+$/.test(one)), one => one.split(".")[0]!)) await use("request", { action, request_id: id(key), ...sources, ...(action === "hold" ? reason : {}), ...(list.includes(key) ? {} : { tasks: list.map(id) }) });
  // 나누지 않은 요청의 일부만 미루는 문제에는 요청이 하나뿐이다.
  if (want.hold && want.pieces && !want.req) await use("request", { action: "hold", request_id: [...world.ids.values()].find(value => value.startsWith("rq_")), ...sources, ...items });
  for (const key of want.amend ?? []) await use("request", { action: "amend", request_id: id(key), note, ...sources });
  if (want.req && (typeof want.req === "number" ? want.req : want.req[0]) > 0) await use("request", { action: "create", note, ...sources, ...items });
  for (const [key, answer] of Object.entries(want.answer ?? {})) await use("decision_answer", { decision_id: id(key), ...from, ...(answer.items ? { items: Object.entries(answer.items).map(([item, choice]) => ({ item, choice, quote })) } : { ...(answer.k ? { choice: typeof answer.k === "string" ? answer.k : answer.k[0] } : {}), ...(answer.note ? { note: first(answer.note) } : {}) }) });
  for (const when of want.when ?? []) await use("schedule", { action: "create", title: "대표가 말한 일", user_quote: quote, ...sources, ...whenArgs(when) });
  // '알려 드릴까요?'에 좋다고 했다: 서버가 알아들었으면 이미 예약했고, 못 알아들었으면 비서가 한다.
  if (want.sched && !want.when && !(await use("schedule", { action: "list" })).includes("sch_")) await use("schedule", { action: "create", title: "대표가 하기로 한 일", user_quote: quote, ...sources, day: "tomorrow", time: "09:00" });
  for (const [key, when] of Object.entries(want.resched ?? {})) await use("schedule", { action: "update", schedule_id: id(key), user_quote: quote, ...sources, ...whenArgs(when) });
  for (const key of want.unsched ?? []) await use("schedule", { action: "remove", schedule_id: id(key), user_quote: quote, ...sources });
  for (const key of want.gone ?? []) if (id(key).startsWith("r_")) await use("rule", { action: "remove", id: id(key), ...from }); else await use("remember", { action: "remove", memory_id: id(key), ...from, user_quote: quote });
  if (want.rule && (typeof want.rule === "number" ? want.rule : want.rule[0]) > 0) await use("rule", { action: "add", text: `앞으로: ${first(want.kept)}`, ...from });
  if (want.memo && (typeof want.memo === "number" ? want.memo : want.memo[0]) > 0) await use("remember", { action: "add", about: "project", text: quote.slice(0, 100), ...from, user_quote: quote });
  else if (want.kept && !want.rule) await use("remember", { action: "add", about: "owner", text: quote.slice(0, 100), ...from, user_quote: quote });
  else if (want.kept && typeof want.rule !== "number") await use("remember", { action: "add", about: "owner", text: quote.slice(0, 100), ...from, user_quote: quote });
  if (want.forgot) await use("remember", { action: "forget", records: [world.ids.get("talk0")!], ...from, user_quote: quote });
  const words = [want.english ? "Got it" : "", first(want.has), want.notFound ? "기록에는 없어요" : ""].filter(Boolean).join(". ") || "네, 알겠어요";
  if (want.offer) await use("schedule", { action: "offer", title: "대표가 하기로 한 일", user_quote: quote, day: /금요일/.test(quote) ? "fri" : /모레/.test(quote) ? addDays(today(), 2) : "tomorrow", reply: words, ...sources });
  else if (!want.silent) await use("post", { kind: "알림", title: want.ask ? `${words}. 어떻게 할까요?` : words });
}
/** question() 이 지금 돌리는 문제다. 다 쓰면 close 를 부른다. */
export function rehearsal(root: string, question: () => Question, act: (want: Want, hands: Hands, world: World) => Promise<void> = follow): { stage: Stage; close(): Promise<void> } {
  const { stage, close } = quiet(root), { play } = stage;
  return { close, stage: { ...stage, cli: "gemini", play: async (n, owner, secretary: Member, world) => {
    const turn = question().turns[n]!;
    await play!({ play: (hands: Hands) => act(turn.want, hands, world) } as never, owner as never, secretary);
    // 소식은 대표의 말과 따로 들어와 턴을 하나 더 연다. 할 말은 이미 했으니 그 턴을 끝내기만 한다.
    if (turn.news && owner.length) { await Bun.sleep(200); await play!({ play: async () => {} } as never, owner as never, secretary); }
  } } };
}
