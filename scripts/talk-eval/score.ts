// 결과를 모아 갈래마다 센다. 한 줄에 문제 하나인 기록(JSONL)이라 중간에 멈춰도 남은 것만 이어서 돌 수 있다.
import { GROUPS, type Group, isOther, type Question, SIDES } from "./types.ts";

export type Set_ = "dev" | "held-out" | "held-out-2";
export interface TurnLine { owner: string; files?: string[]; news?: string[]; said: string[]; choices: string[]; tools: string[]; change: unknown; wrong: string[]; style: string[]; ms: number }
export interface Line { key: string; id: string; group: Group; set: Set_; round: number; cli: string; model: string; wrong: string[]; style: string[]; ms: number; turns: TurnLine[] }
/** AI 가 매긴 말투와 자연스러움. 1~5. */
export interface ToneLine { key: string; tone: number; natural: number; why: string }
export const keyOf = (q: Pick<Question, "id">, run: { round: number; cli: string; model: string }): string => [run.cli, run.model, run.round, q.id].join(" ");
/** 쓰다 멈춘 마지막 줄은 없는 것으로 본다. */
export const readLines = <T>(text: string): T[] => text.split("\n").flatMap(line => { try { return line.trim() ? [JSON.parse(line) as T] : []; } catch { return []; } });

export interface Row { name: string; all: number; right: number; mannerly: number; tone: number | null; natural: number | null }
const mean = (list: readonly number[]): number | null => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
/** 갈래마다 한 줄, 마지막은 모두. 앞뒤가 반대인 문제를 함께 둔 갈래(SIDES)는 바로 아래에 쪽마다 한 줄씩 더 있다. */
export function score(lines: readonly Line[], tones: readonly ToneLine[]): Row[] {
  const by = new Map(tones.map(tone => [tone.key, tone]));
  const row = (name: string, mine: readonly Line[]): Row => { const heard = mine.flatMap(line => by.get(line.key) ?? []); return { name, all: mine.length, right: mine.filter(line => !line.wrong.length).length, mannerly: mine.filter(line => !line.style.length).length, tone: mean(heard.map(each => each.tone)), natural: mean(heard.map(each => each.natural)) }; };
  return [...(Object.keys(GROUPS) as Group[]).flatMap(group => { const mine = lines.filter(line => line.group === group); return [row(GROUPS[group], mine), ...(SIDES[group] ?? []).map((side, i) => row(`  └ ${side}`, mine.filter(line => isOther(line.id) === !!i)))]; }).filter(each => each.all), row("모두", lines)];
}
