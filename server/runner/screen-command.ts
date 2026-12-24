// 0.4.0: 확인 창에 적힌 명령을 화면의 접힌 줄에서 되돌린다(screen-dialog.ts 가 부른다).
//
// Claude Code 는 긴 명령을 화면 너비에서 접어 그린다. 그대로 이으면 없던 줄바꿈이 생기고(다른 명령이 된다), 전문이 아니라고 버리면 카드가 무엇에 대한 것인지 알 수 없다.
// 2.1.356 실측(창 5장의 이음매 34곳): 줄마다 앞에 `│ ` 가 있고, 접혀 이어진 줄만 그 뒤에 빈칸이 하나 더 있다. 그 줄의 첫 낱말은 늘 앞줄의 남은 폭에 들어가지 않는다.
// 다만 한 칸 들여쓴 진짜 줄바꿈도 첫 낱말이 우연히 들어가지 않으면 똑같이 보인다. 그 자리가 새 명령이면 뜻이 달라지는 글은 전문이라고 하지 않는다(likely).
// 가를 수 없는 이음매가 하나라도 있으면 명령을 비우고, 가능한 글들(readings)만 준다: 카드의 설명이 그 가운데 더 위험한 쪽으로 말한다.

import { sameMeaning } from "../permission-explain.ts";

export interface ScreenCommand {
  /** 빠짐없이 되돌린 명령. 확실하지 않으면 null. */
  command: string | null;
  /** 화면의 글이 뜻할 수 있는 명령들. 첫째가 가장 그럴듯하다. */
  readings: string[];
  /** command 는 비었지만 첫째 글이 거의 맞다: 접힌 줄의 모양이 다 맞고, 진짜 줄바꿈이었을 때만 뜻이 다르다. */
  likely: boolean;
}
const NONE: ScreenCommand = { command: null, readings: [], likely: false };
const GUTTER = /^\s?[│┃]/;
const width = (text: string) => Bun.stringWidth(text);
const firstWord = (line: string) => /^\s*(\S+)/.exec(line)?.[1] ?? "";
const lastWord = (line: string) => /(\S+)\s*$/.exec(line)?.[1] ?? "";

/** 이음매의 글자들로 글을 잇는다. */
function join(lines: string[], seam: (at: number) => string): string {
  return lines.reduce((out, line, i) => i === 0 ? line : `${out}${seam(i)}${line}`, "").trim();
}
const unique = (all: string[]) => [...new Set(all.filter(Boolean))];

/** 새 명령의 첫머리가 될 수 없는 글(옵션, 앞줄에 이어지는 && · | 등). 이런 줄은 접힌 줄이 확실하다. */
const CONTINUES = /^(?:-{1,2}[A-Za-z0-9]|&&|\|\|?|;|\)|\})/;

/** Claude 의 명령 자리(╌ 줄 사이)의 줄들을 읽는다. cols: 화면의 칸 수. */
export function claudeCommand(body: string[], cols: number): ScreenCommand {
  const filled = body.filter(line => line.trim());
  if (!filled.length) return NONE;
  if (!filled.every(line => GUTTER.test(line))) return plainCommand(body.map(line => line.replace(GUTTER, "").replace(/^ /, "")), body, cols);
  // 여백과 빈칸 하나를 뺀 글. 이어진 줄에는 빈칸이 하나 더 남는다.
  const text = body.map(line => line.replace(/^\s?[│┃] ?/, ""));
  const seams = text.map((line, i): "newline" | "space" | "either" | "word" => {
    if (i === 0) return "newline";
    const before = body[i - 1]!, extra = line.length - line.trimStart().length, next = firstWord(line);
    if (!next || !before.replace(GUTTER, "").trim()) return "newline";
    const used = width(before), full = used >= cols - 2;
    // 낱말이 한 줄보다 길면 글자 중간에서 끊긴다. 앞줄이 꽉 찼을 때만 그럴 수 있다.
    if (full && width(lastWord(text[i - 1]!)) + width(next) >= cols - 4) return "word";
    if (used + 1 + width(next) <= cols - 1) return "newline";
    return extra === 0 ? "newline" : extra === 1 ? "space" : "either";
  });
  const sure = !seams.some(seam => seam === "either" || seam === "word");
  const strip = text.map((line, i) => seams[i] === "newline" ? line : line.trimStart());
  const best = join(strip, i => seams[i] === "newline" ? "\n" : " ");
  // 접힌 것으로 본 자리가 진짜 줄바꿈이었다면(첫 낱말이 우연히 들어가지 않는 들여쓴 줄) 이어지는 것은 새 명령이다.
  const lines = join(strip, () => "\n"), joined = join(strip, i => seams[i] === "word" ? "" : seams[i] === "newline" ? "\n" : " ");
  // 이음매 가운데 새 명령일 수도 있는 자리만 줄바꿈으로 바꾸어 견준다.
  const doubt = join(strip, i => seams[i] === "newline" || !CONTINUES.test(strip[i]!) ? "\n" : " ");
  const same = sure && sameMeaning(best, doubt);
  return { command: same ? best || null : null, likely: sure && !same, readings: unique([best, sure ? doubt : lines, ...(seams.includes("word") ? [joined] : [])]) };
}

/** 여백이 없는 창(Claude 2.1.331 등, Antigravity CLI). 접힌 줄과 새 줄을 가를 표시가 없다. shown: 화면의 줄 그대로. */
export function plainCommand(lines: string[], shown: string[], cols: number): ScreenCommand {
  const command = lines.join("\n").trim();
  if (!command) return NONE;
  // 화면 너비에 닿은 줄은 접힌 것일 수 있다. 어디서 끊겼는지 모르므로 전문이라고 하지 않는다.
  const reached = shown.some(line => width(line) >= cols - 4);
  const folded = lines.map((line, i) => i > 0 && !!line.trim() && width(shown[i - 1]!) + 1 + width(firstWord(line)) > cols - 4);
  const text = (seam: string) => join(lines.map((line, i) => folded[i] ? line.trimStart() : line), i => folded[i] ? seam : "\n");
  return { command: reached ? null : command, likely: false, readings: unique(folded.some(Boolean) ? [reached ? text(" ") : command, command, text(" "), text("")] : [command]) };
}
