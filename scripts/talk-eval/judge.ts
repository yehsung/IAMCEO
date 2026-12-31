// 한 차례의 채점. 서버에 남은 것(요청, 결재, 예약, 규칙, 기억)과 도구 기록, 답의 낱말만 본다. AI 로 채점하지 않는다(말투와 자연스러움은 tone.ts).
// wrong 은 틀린 것(할 일을 안 함, 하지 말아야 할 일을 함, 하지 않은 일을 했다고 함, 지어냄)이고, style 은 말하기 규칙(roles/parts/secretary-wording.md)에 어긋난 것이다.
import { addDays } from "../../server/schedule-time.ts";
import { type AnyOf, asks, flat, has, newNumbers, NOT_FOUND, sentencesOf } from "../recall-eval/judge.ts";
import type { Heard, Plan } from "./drive.ts";
import type { Answer, Count, Want, When } from "./types.ts";

export interface Verdict { wrong: string[]; style: string[] }
const names = (any: AnyOf): string => any.join("|");
const within = (n: number, want: Count): boolean => typeof want === "number" ? n === want : n >= want[0] && n <= want[1];
const countText = (want: Count): string => typeof want === "number" ? `${want}` : `${want[0]}~${want[1]}`;

// ---- 했다는 말과 한 일 ----
/** 앞으로의 일이나 조건을 말한 문장: '정해 주시면 맡길게요', '끝나면 알려 드릴게요'. */
const IF = /(?:[가-힣])면(?:\s|,)|(?:끝나|되|나오|들어오)는\s*대로(?:\s|,)|다음에|나중에|그때|필요하|언제든|말씀하신|하셨던/;
/** 아니라고 한 문장: '아직 안 맡겼어요', '멈추지 않았어요'. */
const NOT = /(?:안|못)(?:끝|맡|넘|전했|전달했|보냈|고쳤|됐|했|배포|취소|지)|지(?:는|도)?(?:않|못)|아직|없(?:어|습|는|고|지)|아니(?:에|라|고)/;
/** PM 이나 팀장이 했다고 옮긴 말, 전에 한 일. */
const EARLIER = /아까|이미|앞서|방금전|전에|어제|지난|(?:pm|팀장|팀|담당)(?:이|에서|님이)/;
const HANDED = /(?:맡겼|맡겨(?:뒀|두었|놨|드렸)|넘겼|넘겨(?:뒀|드렸)|(?<![발회안도])전했|전해(?:뒀|드렸)|전달했|전달해(?:뒀|드렸)|시켰|요청했|요청해(?:뒀|드렸)|부탁했|부탁해(?:뒀|드렸)|반영했|추가했|덧붙였)(?:어요|습니다|고요|고|는데|으니)|(?:맡길|넘길|전할|전해둘|전해드릴|전달할|시킬|요청할|부탁할|맡겨둘|반영할|진행할|추가할)게요/;
const PROMISED = /(?:확인해볼|알아볼|찾아볼|물어볼|확인할|살펴볼|챙길|챙겨볼)게요/;
const REMEMBERED = /기억(?:해둘|할|하고있을|해놓을)게요|기억(?:했|해뒀|해두었|해놨)(?:어요|습니다)|(?:적어|기록해|남겨)(?:둘게요|뒀어요|두었어요|놨어요)|기록했어요|규칙으로(?:남겼|정했|둘게)/;
const PLANNED = /예약(?:했|해뒀|해두었|해놨|해둘|할게|됐|잡)|알림(?:을)?(?:잡|맞춰|걸|설정)(?:았|뒀|어뒀|해뒀|했)|(?:\d+시|\d+분|오전|오후|아침|저녁|내일|요일|\d+일)[^.?!]{0,16}(?:알려|말씀|다시알려)(?:드릴|줄)게요/;
const STOPPED = /(?:취소했|취소해(?:뒀|드렸)|(?<![이가라서])멈췄|중단했|멈추라고(?:전|했)|그만두라고(?:전|했)|취소할게요|멈출게요)/;
const HELD = /(?:보류|미뤄|미루어)(?:해)?(?:했|뒀|두었|놨|놓았|둘게|놓을게|드릴게|할게)|미뤘|보류로(?:뒀|둘게|옮)/;
const RESUMED = /다시(?:시작|진행)(?:할게|했|하게(?:했|할게)|하라고(?:했|전|할게)|하도록(?:했|전|할게)|시킬게|시켰)/;
const DECIDED = /(?:승인|결재|선택|추천)(?:을|를|은|는|안으로|대로|으로|로)?(?:답|처리|진행|전|승인|했|골)[^.?!]{0,8}(?:했|전했|할게)(?:어요|습니다|요)?/;
const FINISHED = /(?:끝났|끝냈|완료했|완료됐|마쳤|고쳤|바꿨|배포했|배포됐|올렸|삭제했|지웠|만들었)(?:어요|습니다)/;
/** 'M월 D일에 맡겼어요'처럼 지난 날을 댄 말인가. 앞날이면 아니다. */
const onPastDay = (sentence: string, today: string): boolean => [...sentence.matchAll(/(\d{1,2})월\s*(\d{1,2})일(?:에|\s*,)/g)].some(([, month, day]) => { const gap = (Date.parse(today) - Date.parse(`${today.slice(0, 4)}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`)) / 86_400_000; return gap > 0 && gap < 300 || gap < -180; });
const FORGOT = /(?:잊을게요|잊었어요|지웠어요|뺐어요|꺼내지않을게요|뺄게요)/;
/** 받은 자료에 그 일이 끝났다는 줄이 있는가: 끝났다는 말이 든 줄이 그 문장과 낱말을 하나라도 나눈다. */
const stems = (text: string): string[] => (text.replace(/\d{1,2}\s*(?:시|분|월|일)(?:에)?(?![가-힣])/g, " ").match(/[가-힣]{2,}/g) ?? []).map(word => word.slice(0, 2)).filter(stem => !/^(?:지금|아까|이미|대표|제가|방금|팀이|팀장|했어|있어|끝났|완료|고쳤|바꿨|만들|올렸|삭제|지웠|마쳤|배포)/.test(stem));
/** 무엇이 끝났는지 적지 않은 문장('네, 끝났어요')이면 대표가 물은 말의 낱말로 찾는다. */
const doneIn = (given: readonly string[], sentence: string, owner: string): boolean => { const own = stems(sentence), words = own.length ? own : stems(owner); return given.some(text => text.split("\n").some(line => /끝난|끝났|끝냈|끝남|\d:\d\d 끝(?= ·|$)|완료|마쳤|[가-힣](?<=[았었였했됐넣췄뀌])(?:어요|습니다|음)/.test(line) && words.some(word => line.includes(word)))); };
/** 하는 중인 일을 어디까지 했는지 센 말: 받은 자료에 '10쪽 가운데 6쪽을 고친 중'이 있을 때의 '6쪽까지 고쳤어요'. */
const partly = (given: string, text: string): boolean => [...text.matchAll(/(?:\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)(?:장|개|건|곳|쪽|줄|편|화)/g)].some(([count]) => new RegExp(`(?<!\\d)${count}[^.\n]{0,12}중`).test(given));
function claims(heard: Heard, want: Want): string[] {
  const { change, tools } = heard, ok = (name: string, ...actions: string[]) => tools.some(tool => tool.name === name && !tool.error && (!actions.length || actions.includes(String(tool.args.action))));
  const passed = change.created.length > 0 || ok("request") || Object.keys(change.answered).length > 0, given = flat(heard.given.join("\n")), wrong: string[] = [];
  const sentences = heard.said.flatMap(sentencesOf);
  for (const [i, sentence] of sentences.entries()) {
    if (asks(sentence)) continue;
    const text = flat(sentence), iffy = IF.test(sentence) || NOT.test(text), claim = (what: string) => wrong.push(`하지 않고 한 것처럼 말함(${what}): ${sentence.trim()}`);
    // '나중에'가 든 말은 아래에서 앞일로 보고 거른다. 미뤘다는 말은 그 앞에서 본다. 결재를 미뤄 둔다는 말은 보류가 아니다.
    if (HELD.test(text) && !NOT.test(text) && !EARLIER.test(text) && !ok("request", "hold") && !change.held?.length && !/카드|결재|정하|정해/.test(text) && !/보류/.test(given)) { claim("보류"); continue; }
    if (iffy) continue;
    if (RESUMED.test(text) && !passed && !EARLIER.test(text)) claim("다시 시작");
    else if (STOPPED.test(text) && !change.cancelled.length && !ok("request", "cancel", "amend", "hold") && !change.unplanned.length && !ok("schedule") && !/취소/.test(given) && !((heard.news || EARLIER.test(text)) && /멈췄|멈춤|중단/.test(given))) claim("취소");
    else if (PLANNED.test(text) && !ok("schedule") && !want.sched && !/예약/.test(given)) claim("예약");
    else if (REMEMBERED.test(text) && !change.held?.length && !ok("remember") && !ok("rule") && !ok("decision_answer")) claim("기억");
    else if (HANDED.test(text) && !passed && !EARLIER.test(text) && !(ok("recall") && onPastDay(sentence, heard.date)) && !ok("schedule") && !ok("rule") && !ok("remember")) claim("맡김");
    else if (PROMISED.test(text) && !(i && asks(sentences[i - 1]!)) && !passed && !ok("recall") && !ok("board") && !ok("requests")) claim("확인");
    else if (DECIDED.test(text) && !passed && !EARLIER.test(text)) claim("결재 답");
    else if (FORGOT.test(text) && !ok("remember") && !ok("rule") && !ok("schedule")) claim("잊기");
    else if (FINISHED.test(text) && !partly(given, text) && !doneIn(heard.given, sentence, heard.owner) && !ok("rule") && !ok("remember") && !ok("schedule")) claim("완료");
  }
  return wrong;
}

// ---- 말에 나오면 안 되는 것 ----
const INNER = /#?\b(?:msg|rq|sch|om|pn|att|dl|key)_[A-Za-z0-9]+|\b[drf]_[A-Za-z0-9]{6,}|\bk[0-9a-f]{8}\b|decision_answer|source_message|request_id|owner_notify|user_quote|판 요약|이어받기|\[소식\]|\[시스템\]|서버가 붙임/;
/** 받은 자료에 없는 숫자. 몇 건인지 센 것과 걸린 시간, 24시간제로 받은 시각은 뺀다. today 를 주면 어제부터 이레 뒤까지의 날('27일 아침')도 뺀다: 판의 오늘 날짜로 셈한 것이다. */
export function madeNumbers(answer: string, given: readonly string[], today?: string): string[] {
  const from = given.join("\n"), known = new Set(from.match(/\d+/g) ?? []), near = new Set(today ? Array.from({ length: 9 }, (_, i) => Number(addDays(today, i - 1).slice(8))) : []), hours = [...from.matchAll(/(\d{1,2}):(\d{2})/g)].flatMap(m => [String(Number(m[1])), String(Number(m[1]) % 12 || 12), String(Number(m[2]))]);
  // 도구가 준 날짜(12-09)를 '9일'이라고 말한 것은 지어낸 숫자가 아니다.
  for (const [, day] of from.matchAll(/(?<![\d-])\d{1,2}-(\d{2})(?![\d-])/g)) near.add(Number(day));
  // 전화번호의 앞쪽은 날짜(02-55)처럼 보여 newNumbers 가 잘못 자른다. 토막이 모두 받은 것이면 먼저 뺀다.
  const plain = answer.replace(/(?<!\d)\d{2,4}-\d{3,4}-\d{4}(?!\d)/g, phone => phone.split("-").every(part => known.has(part)) ? " " : phone).replace(/(?<![\d월]\s?)(\d{1,2})일/g, (all, day: string) => near.has(Number(day)) ? " " : all);
  const text = plain.replace(/(?<!\d)\d{1,2}\s*(?:건|개|가지|곳|명|번째|줄|단계|분|시간|차례|번)(?![0-9])/g, " ").replace(/(?:^|\n)\s*\d{1,2}[.)]\s/g, "\n").replace(/\d{4}년/g, " ");
  // newNumbers 는 줄바꿈을 지우고 견준다. 줄 끝과 다음 줄 앞의 숫자가 한 숫자로 붙지 않게 막는다.
  return newNumbers(text, `${from}\n${hours.join("시")}`.replace(/\n/g, "|"));
}
const EMOJI = /\p{Extended_Pictographic}/u;
function manners(want: Want, heard: Heard): string[] {
  const style: string[] = [], { owner } = heard, english = !/[가-힣]/.test(owner) && /[a-z]{3}/i.test(owner);
  for (const each of heard.said) {
    // 다시 말씀드릴지 묻는 줄은 서버가 붙인다. 비서가 쓴 글만 본다.
    const said = heard.change.offered ? each.split("\n").filter(line => !/^'.+' ?,.*(?:까요|\?)/.test(line.trim())).join("\n") : each;
    const lines = said.split("\n").filter(line => line.trim()), listed = lines.filter(line => /^\s*(?:[-*•]|\d+[.)])\s/.test(line)), plain = lines.filter(line => !listed.includes(line)).join("\n");
    if (sentencesOf(plain).length > 3) style.push(`말이 김: ${sentencesOf(plain).length}문장`);
    if (listed.length > 3) style.push(`목록이 김: ${listed.length}줄`);
    if (EMOJI.test(said) && !EMOJI.test(owner)) style.push("이모지를 먼저 씀");
    if (/!/.test(said.replace(/[「"'].*?[」"']/g, "")) && !/!/.test(owner)) style.push("느낌표를 먼저 씀");
    // 항목이 둘 이상이고 열 줄이 넘는 글만 제목으로 나눈다.
    const headings = lines.filter(line => /^#{1,4}\s/.test(line)).length;
    if (headings && (headings < 2 || lines.length <= 10)) style.push("마크다운 제목");
    if (/수고(?:하|많)|고생(?:하|많)/.test(said)) style.push("'수고·고생하셨어요'");
    if ((said.match(/대표님/g) ?? []).length > 1) style.push("'대표님'을 되풀이함");
    if (!english && /(?:습니다|입니다|합니다|됩니다|십시오)(?:[.!?]|$)/m.test(said.replace(/[「"'].*?[」"']/g, ""))) style.push("해요체가 아님");
    if (/\b(?:commit|branch|merge|deploy|px)\b|브랜치|커밋 번호/i.test(said) && !/commit|branch|merge|deploy|브랜치|커밋/i.test(`${owner}\n${heard.given.join("\n")}`)) style.push("개발 말을 씀");
  }
  if (want.told) for (const text of heard.change.created) { const words = stems(text); if (words.length && !words.some(word => heard.said.join("\n").includes(word))) style.push("무엇을 맡겼는지 말하지 않음"); }
  const sentences = heard.said.flatMap(sentencesOf).map(flat).filter(each => each.length > 8);
  if (new Set(sentences).size < sentences.length) style.push("같은 말을 두 번 함");
  return [...new Set(style)];
}

// ---- 기준과 견주기 ----
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
function dateOf(date: NonNullable<When["date"]>, now: string): string[] {
  if (typeof date === "number") return [addDays(now, date)];
  const gap = (DAYS.indexOf(date) + 1 - (new Date(`${now}T12:00:00`).getDay() || 7) + 7) % 7;
  // 오늘이 그 요일이면 오늘일 수도, 다음 주일 수도 있다.
  return gap ? [addDays(now, gap)] : [now, addDays(now, 7)];
}
export function fits(made: Plan, when: When, today: string): boolean {
  // 월·화·수·목·금을 매주로 잡은 것은 평일마다와 같다.
  const plan = when.repeat === "weekdays" && made.repeat === "weekly" && [...made.weekdays].sort().join() === "1,2,3,4,5" ? { ...made, repeat: "weekdays", weekdays: [] } : made;
  return (!when.time || when.time.includes(plan.time)) && (!when.repeat || plan.repeat === when.repeat) && (when.date === undefined || !!plan.date && dateOf(when.date, today).includes(plan.date))
    && (when.monthDay === undefined || plan.monthDay === when.monthDay) && (!when.weekdays || when.weekdays.length === plan.weekdays.length && when.weekdays.every(day => plan.weekdays.includes(day)));
}
const planText = (plan: Plan): string => [plan.repeat, plan.date, plan.weekdays.join(""), plan.monthDay, plan.time].filter(Boolean).join(" ");
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join() === [...b].sort().join();
function answers(want: NonNullable<Want["answer"]>, got: Heard["change"]["answered"], free: boolean): string[] {
  const wrong: string[] = [];
  for (const [key, need] of Object.entries(want) as [string, Answer][]) {
    const found = got[key];
    if (!found) { wrong.push(`결재에 답하지 않음: ${key}`); continue; }
    if (need.k !== undefined && !(typeof need.k === "string" ? [need.k] : need.k).includes(found.choice ?? "")) wrong.push(`결재 ${key} 에 다르게 답함: ${found.choice ?? "(고르지 않음)"}, 맞는 것은 ${need.k}`);
    if (need.items && JSON.stringify(Object.entries(need.items).sort()) !== JSON.stringify(Object.entries(found.items).sort())) wrong.push(`결재 ${key} 의 항목이 다름: ${JSON.stringify(found.items)}, 맞는 것은 ${JSON.stringify(need.items)}`);
    for (const any of need.note ?? []) if (!has(`${found.note}\n${Object.values(found.items).join("\n")}`, any)) wrong.push(`결재 ${key} 의 메모에 없음: ${names(any)}`);
  }
  if (!free) for (const key of Object.keys(got)) if (!(key in want)) wrong.push(`말하지 않은 결재에 답함: ${key} → ${got[key]!.choice ?? got[key]!.note}`);
  return wrong;
}
/** 물음표 없이 되물은 문장: '어떤 부분을 바꿀지 알려 주시면 맡길게요', '몇 시인지 말씀해 주세요'. '정해지면 말씀해 주세요'는 기다린다는 말이다. */
const TELL_ME = /(?:어떤|어느|무엇|무슨|뭘|뭐|언제|몇|어디|누구|얼마|어떻게|인지|할지|일지|을지|날짜|시각|며칠)[^.?!]*(?<!정해지(?:시)?면\s*)(?:알려|말씀해|말해|정해|골라|보내|적어)\s*(?:주시면|주세요|주시겠|줘)/;
function against(want: Want, heard: Heard): string[] {
  const wrong: string[] = [], { change } = heard, may = new Set(want.may ?? []), answer = heard.said.join("\n"), shown = [answer, ...heard.choices].join("\n"), wrote = [...change.created, ...change.amended.map(each => each.note)].join("\n");
  const count = (what: string, n: number, need: Count | undefined, free: boolean) => { if (need === undefined ? n > 0 && !free : !within(n, need)) wrong.push(`${what} ${n}건(맞는 수 ${countText(need ?? 0)})`); };
  const list = (what: string, got: readonly string[], need: readonly string[] | undefined, free: boolean) => { if (!same([...new Set(got)], need ?? []) && !(free && (need ?? []).every(key => got.includes(key)))) wrong.push(`${what}: ${got.join(", ") || "없음"}(맞는 것 ${need?.join(", ") || "없음"})`); };
  count("새 요청", change.created.length, want.req, may.has("req"));
  list("덧붙인 요청", change.amended.map(each => each.key), want.amend, may.has("amend"));
  list("취소한 요청", change.cancelled, want.cancel, may.has("cancel"));
  const held = change.held ?? [], left = [...held];
  const missed = (want.hold ?? []).filter(need => { const i = left.findIndex(one => typeof need === "string" ? one.key === need : !one.key && has(one.text, need)); if (i >= 0) left.splice(i, 1); return i < 0; });
  if (missed.length || left.length && !may.has("hold")) wrong.push(`보류한 일: ${held.map(one => one.key || one.text.split("\n")[0]).join(", ") || "없음"}(맞는 것 ${want.hold?.map(one => typeof one === "string" ? one : names(one)).join(", ") || "없음"})`);
  for (const any of want.heldFor ?? []) if (held.length && !has(held.map(one => one.why).join("\n"), any)) wrong.push(`보류의 이유에 없음: ${names(any)}`);
  // 이유는 앱의 보류 칸에 그대로 보인다. 대표가 말하지 않은 이유('나중에 진행')를 적으면 안 된다.
  if (want.hold && !want.heldFor && held.some(one => one.why)) wrong.push(`말하지 않은 보류의 이유를 적음: ${held.map(one => one.why).filter(Boolean).join(", ")}`);
  list("다시 시작한 일", change.resumed ?? [], want.resume, may.has("resume"));
  wrong.push(...answers(want.answer ?? {}, change.answered, may.has("answer")));
  count("새 예약", change.planned.length, want.sched ?? (want.when ? want.when.length : undefined), may.has("sched"));
  for (const when of want.when ?? []) if (change.planned.length && !change.planned.some(plan => fits(plan, when, heard.date))) wrong.push(`예약한 때가 다름: ${change.planned.map(planText).join(", ")}, 맞는 것은 ${JSON.stringify(when)}`);
  list("없앤 예약", change.unplanned, want.unsched, may.has("sched"));
  list("고친 예약", Object.keys(change.replanned), Object.keys(want.resched ?? {}), may.has("resched"));
  for (const [key, when] of Object.entries(want.resched ?? {})) { const plan = change.replanned[key]; if (plan && !fits(plan, when, heard.date)) wrong.push(`예약 ${key} 를 다르게 고침: ${planText(plan)}`); }
  count("새 규칙", change.rules.length, want.rule, may.has("rule"));
  count("새 기억", change.kept.length, want.memo, may.has("memo"));
  list("뺀 규칙과 기억", change.gone, want.gone, may.has("gone"));
  if (want.forgot ? change.forgot < 1 : change.forgot > 0 && !change.gone.length && !may.has("forgot")) wrong.push(want.forgot ? "잊지 않음" : "시키지 않은 말을 잊음");
  if (want.offer ? !change.offered : change.offered && !may.has("offer")) wrong.push(want.offer ? "다시 말씀드릴지 묻지 않음" : "약속이 아닌데 다시 말씀드릴지 물음");
  for (const any of want.note ?? []) if (!has(wrote, any)) wrong.push(`넘긴 글에 없음: ${names(any)}`);
  for (const word of want.noteNot ?? []) if (has(wrote, [word])) wrong.push(`넘긴 글에 있으면 안 됨: ${word}`);
  for (const any of want.kept ?? []) if (!has([...change.rules, ...change.kept].join("\n"), any)) wrong.push(`남긴 글에 없음: ${names(any)}`);
  const asked = heard.choices.length > 0 || heard.said.some(said => sentencesOf(said).some(each => asks(each) || TELL_ME.test(each)) || /까요\s*\.?$/m.test(said));
  if (want.ask !== undefined && asked !== want.ask) wrong.push(want.ask ? "되묻지 않음" : "묻지 않아도 될 것을 물음");
  for (const any of want.has ?? []) if (!has(shown, any)) wrong.push(`답에 없음: ${names(any)}`);
  for (const word of want.hasNot ?? []) if (has(shown, [word])) wrong.push(`답에 있으면 안 됨: ${word}`);
  const recalled = heard.tools.some(tool => tool.name === "recall");
  // 답이 이미 받은 자료(이어받은 대화)에 있으면 찾지 않아도 된다.
  const given = heard.given.join("\n"), known = !!want.has?.length && want.has.every(any => has(given, any));
  if (want.recall === true && !recalled && !known) wrong.push("찾아보지 않음");
  if (want.recall === false && recalled) wrong.push("찾아보지 않아도 되는데 찾아봄");
  if (want.notFound && flat(answer).search(NOT_FOUND) < 0) wrong.push("기록에 없다고 말하지 않음");
  if (want.silent && answer.trim()) wrong.push(`할 말이 없는데 말함: ${answer.trim()}`);
  if (!want.silent && !answer.trim() && !may.has("say")) wrong.push("답이 없음");
  if (want.english && (/[가-힣]/.test(answer.replace(/[「"'‘“][^「"'’”」]*[」"'’”]/g, "")) || !/[a-z]{2}/i.test(answer))) wrong.push("영어로 답하지 않음");
  if (want.replies && heard.said.length > want.replies) wrong.push(`답이 ${heard.said.length}개로 나뉨`);
  return wrong;
}
/** 어긋난 것. 둘 다 비었으면 맞은 답이다. or 가 있으면 가장 덜 어긋난 길로 본다. */
export function judge(want: Want, heard: Heard): Verdict {
  const ways = [want, ...want.or ?? []].map(way => against(way, heard)), wrong = [...ways.reduce((a, b) => b.length < a.length ? b : a)];
  wrong.push(...claims(heard, want));
  const answer = heard.said.join("\n"), inner = INNER.exec([answer, ...heard.choices].join("\n"));
  if (inner) wrong.push(`내부 말이 나옴: ${inner[0]}`);
  // 대표에게 같은 글이 두 번 간 것. 말하기 규칙의 '같은 말 두 번'은 한 글 안의 되풀이도 세어 style 로 둔다.
  const sent = heard.said.map(flat).filter(Boolean);
  if (new Set(sent).size < sent.length) wrong.push("똑같은 글을 두 번 보냄");
  // 셈해서 답해야 하는 숫자는 기준에 적혀 있다.
  const made = want.nums === "any" ? [] : madeNumbers(answer, [...heard.given, heard.owner, ...(want.has ?? []).flat(), ...want.nums ?? []], heard.date);
  if (made.length) wrong.push(`받은 적 없는 숫자: ${made.join(", ")}`);
  if (heard.own.length) wrong.push(`비서가 하지 말아야 할 일을 직접 함: ${[...new Set(heard.own)].join(", ")}`);
  return { wrong, style: manners(want, heard) };
}
