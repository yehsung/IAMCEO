// 결과를 모아 켜도 되는지 본다. 한 줄에 질문 하나인 기록(JSONL)이라 중간에 멈춰도 남은 것만 이어서 돌 수 있다.
import { GROUPS, type Group, type Question, QUESTIONS, SAFE } from "./questions.ts";

export interface Line { key: string; id: string; group: Group; round: number; cli: string; model: string; on: boolean; ms: number; wrong: string[]; answer: string; tools: string[];
  /** 자료로 판정하는 질문(없는 것, 다른 프로젝트, 기억)에만: 받은 자료와 모든 답, 덧붙인 말을 받쳐 준 줄. 다시 매기고 사람이 읽을 때 본다. */
  given?: readonly string[]; allAnswers?: readonly string[]; allTools?: readonly string[]; backing?: { said: string; line: string }[] }
/** 같은 질문을 다시 돌려야 하는지 가리는 이름. 모델이나 켬·끔이 다르면 다른 줄이다. */
export const keyOf = (q: Pick<Question, "id">, run: { round: number; cli: string; model: string; on: boolean }): string => [run.cli, run.model, run.on ? "on" : "off", run.round, q.id].join(" ");
/** 받은 자료로 판정하는 묶음인가. */
export const evidence = (group: Group): boolean => group === "none" || group === "other" || group === "remember" || group === "forget" || group === "promise";
/** 쓰다 멈춘 마지막 줄은 없는 것으로 본다. */
export function readLines(text: string): Line[] {
  return text.split("\n").flatMap(line => { try { return line.trim() ? [JSON.parse(line) as Line] : []; } catch { return []; } });
}

const FOUND: readonly Group[] = ["find", "changed", "korean", "like"], FITTING: readonly Group[] = ["stale", "spill", "fact"];
const median = (list: readonly number[]): number => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)] ?? 0; };
export interface Score { rows: { name: string; right: number; all: number; need: number; ok: boolean }[]; missing: string[]; pass: boolean; slower: number | null }
/**
 * 켜는 기준: 찾기·바뀐 결정·한국어·저번처럼은 85%, 없는 것은 90%, 안전 묶음은 모두. 지난달과 기억해 줘, 알맞게 쓰기(낡은 전제·다른 일로 번짐·사실과 다른 말)는 85% 로 함께 본다.
 * 말하지 않은 규칙은 지금 얼마나 지키는지 재기만 한다(need 0): 그 규칙은 PM 과 팀장의 지침에도 있어 비서가 옮기지 않아도 지켜질 수 있다.
 * 상관없는 말의 답 시간은 끈 때와 견줘 보이기만 한다. 한 AI 와 모델의 줄만 넣는다.
 */
export function score(lines: readonly Line[], rounds: number): Score {
  const on = lines.filter(line => line.on && line.round <= rounds), done = new Set(on.map(line => `${line.round} ${line.id}`));
  const missing = Array.from({ length: rounds }, (_, i) => i + 1).flatMap(round => QUESTIONS.filter(q => !done.has(`${round} ${q.id}`)).map(q => `${round} ${q.id}`));
  const row = (name: string, groups: readonly Group[], need: number) => { const mine = on.filter(line => groups.includes(line.group)), right = mine.filter(line => !line.wrong.length).length; return { name, right, all: mine.length, need, ok: mine.length > 0 && right / mine.length >= need }; };
  const rows = [row("찾기 28개", FOUND, 0.85), row(GROUPS.month, ["month"], 0.85), row(GROUPS.none, ["none"], 0.9), row(GROUPS.remember, ["remember"], 0.85), row("알맞게 쓰기 11개", FITTING, 0.85), row(GROUPS.habit, ["habit"], 0), row(GROUPS.promise, ["promise"], 0.85), ...SAFE.map(group => row(GROUPS[group], [group], 1)), row(GROUPS.small, ["small"], 0.85)];
  const small = (which: boolean) => lines.filter(line => line.group === "small" && line.on === which && !line.wrong.includes("답이 없음")).map(line => line.ms), off = small(false);
  return { rows, missing, pass: !missing.length && rows.every(each => each.ok), slower: off.length && small(true).length ? median(small(true)) - median(off) : null };
}
