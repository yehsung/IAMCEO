// 0.3.4: 확인 창 앞에 선 CLI 화면의 공통 판독(화면 카드). 창이 있는지는 정하지 않는다: CLI 가 막힘(blocked)을 알린 화면에만 쓴다(core.ts readDialog).
// 폴더 신뢰·계정 전환·사용 한도 창은 저마다의 판독기가 있어 부르는 쪽이 먼저 거른다.
import type { CoreProvider } from "./providers.ts";
import { claudeCommand, plainCommand } from "./screen-command.ts";

export interface ScreenDialogRow { n: number; label: string; persistent: boolean; deny: boolean; /** 글을 적는 줄(Claude 질문 창의 'Type something.' 등). */ input: boolean }
export interface ScreenDialog {
  /** 창에 보이는 글(고른 표시까지 그대로). 선택지를 못 읽었으면 화면의 끝 30줄. */
  text: string;
  /** 번호 선택지. 못 읽었으면 []. */
  rows: ScreenDialogRow[];
  /** 지금 골라진 번호. 선택지를 못 읽었으면 null. */
  selected: number | null;
  tool: string | null;
  /** 화면에서 확실히 읽은 명령 전문. 접힌 줄을 어디서 이을지 모르면 null. */
  command: string | null;
  /** 0.4.0: 창에 적힌 명령이 뜻할 수 있는 글들(첫째가 가장 그럴듯하다). 카드의 설명을 만드는 데만 쓴다. 명령 창이 아니면 []. */
  readings: string[];
  /** 0.4.0: command 는 비었지만 readings 의 첫째가 거의 맞다(screen-command.ts). */
  likely: boolean;
  /** 0.4.0: 파일을 고치거나 만드는 창이 말하는 파일. 창의 두 곳이 같은 파일을 가리킬 때만 있다. */
  path: string | null;
  description: string | null;
  /** 창의 일부가 보이지 않는다(위가 화면 밖이거나, 창이 접었거나, 카드에 다 싣지 못하거나, 어디까지가 창·명령인지 확실하지 않다). */
  truncated: boolean;
  /** 여러 개를 고르는 창([ ]·[x]). Enter 가 체크만 바꾸고 제출 줄에는 번호가 없어, 카드로는 끝낼 수 없다. */
  multi: boolean;
  /** Claude 가 이만큼(초) 뒤 스스로 거절한다고 적은 창. 아니면 null. */
  closesInSec: number | null;
  /** 지문의 재료: 고른 표시와 시간·진행 표시를 뺀 글. */
  key: string;
}

/** 카드가 보여 주는 화면 줄 수(tool-permission.ts 가 끝에서 이만큼 자른다). */
export const SCREEN_DIALOG_LINES = 30;
/** 마지막 선택지 아래에 올 수 있는 안내 줄 수. 더 있으면 지나간 대화의 번호 목록이다. */
const MAX_FOOTER = 8;
const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b./g;
const RULE = /^\s*[╭╰┌└]?[─━]{5,}/;
const DASHED = /^\s*╌{5,}\s*$/;
/** 질문 창의 머리줄(☐ 색, ← ☐ 색 ☐ 크기 ✔ 제출 →). */
const QUESTION_HEAD = /^\s*(?:←\s*)?[☐☒✔]/;
const CHECK = /^\[[ xX✓✔]\](?:\s|$)/;
const FOLDED = /(?:…|\.\.\.)\s*\(?\+?\d+ (?:more )?lines?\b|\+\d+ more lines?\b/i;
const MARKS: Record<CoreProvider, string> = { claude: "❯", codex: "›", gemini: ">" };
/** "Don't …" 은 넣지 않는다: 거절인지 '앞으로 묻지 않기'인지 첫 낱말로는 모른다. */
const DENY = /^(?:No|Cancel|Deny|Reject|Decline|Exit|Quit)\b/i;
const PERSISTENT = /don['’]t ask(?: me)? again|\balways\b|for this (?:session|conversation|project)|auto[- ]?(?:accept|approve)|switch to (?:auto|accept)|use auto mode|bypass permissions|remember this/i;
const INPUT = /^Type (?:something|here)\b/i;
const DURATION = String.raw`(?:\d+:\d{2}|\d+\s?(?:h|m|s|hours?|min(?:ute)?s?|sec(?:ond)?s?|시간|분|초)(?:\s?\d+\s?(?:m|s|분|초))?)(?![\w-])`;
/** 시간·진행 표시: 같은 창이 떠 있는 동안 저절로 바뀌는 글. */
const TICKING: [RegExp, string][] = [
  [new RegExp(String.raw`\b(in|after|within)\s+${DURATION}`, "gi"), "$1 #"], [new RegExp(String.raw`${DURATION}(\s+(?:left|remaining|elapsed|남음|남았|뒤|후|지남))`, "gi"), "#$1"],
  [/\((?:\d+\s?h\s*)?(?:\d+\s?m\s*)?\d+\s?s\b[^()]*\)/gi, "(#)"], [/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "#"], [/\b\d+(?:\.\d+)?%/g, "#%"], [/[█▉▊▋▌▍▎▏▓▒░]+/g, "#"],
];
/** 도는 표시로 시작하는 진행 줄(✻ Cooking… (12s · …)). 낱말도 바뀌므로 줄째로 뺀다. */
const SPINNER = /^\s*[✢✳✶✻✽·⠁-⣿◐◓◑◒]\s*\S.*(?:…|\.\.\.|\(\d|esc to interrupt)/i;

/**
 * '⚠ Claude Code will automatically block this request in 1:54, …'(2.1.356 실측). 키를 하나라도 누르면 이 문단이 사라진다:
 * 지문에 넣으면 거절로 옮기는 첫 키 뒤에 다른 창으로 읽혀 답을 보내지 못한다. 좁은 화면에서는 여러 줄로 접힌다.
 */
const AUTO_BLOCK = /^\s*⚠\s+Claude Code will\b/;
function autoBlockSeconds(block: string[], provider: CoreProvider, width: number): number | null {
  if (provider !== "claude") return null;
  const at = block.findLastIndex(line => AUTO_BLOCK.test(line));
  // 명령 자리(╌ 줄 사이)에 적힌 같은 글은 창의 말이 아니다.
  if (at < 0 || block.slice(0, at).filter(line => spans(line, width, DASHED)).length % 2) return null;
  const end = block.findIndex((line, i) => i > at && !line.trim());
  const found = /automatically block this request in (?:(\d+):(\d{2})|(\d+)\s?s)\b/.exec(block.slice(at, end < 0 ? undefined : end).map(line => line.trim()).join(" "));
  return found ? found[3] ? Number(found[3]) : Number(found[1]) * 60 + Number(found[2]) : null;
}

/** 창의 제목 → 카드에 쓸 도구 이름(tool-permission.ts 의 이름). 본 것만 적는다. */
const TOOLS: Record<string, string> = {
  "Bash command": "Bash", "Create file": "Write", "Edit file": "Edit", "Overwrite file": "Write", Fetch: "WebFetch",
  // Antigravity CLI(1.5.14): 전체 너비 가로줄 바로 위의 제목.
  Command: "run_command", "Pending edit": "edit_file",
};

function rowPattern(provider: CoreProvider): RegExp { return new RegExp(String.raw`^(\s{0,6}(?:[│┃]\s*)?)(?:(${MARKS[provider]})\s*)?(\s*)(\d{1,2})\.\s+(\S.*)$`); }

interface Found { at: number; /** 이 선택지의 마지막 줄. */ end: number; n: number; selected: boolean; label: string; column: number }

/** 화면 맨 아래의 번호 선택지 묶음(1 부터 차례, 고른 줄 하나). 모양이 조금이라도 다르면 null. */
function menuRows(lines: string[], provider: CoreProvider): Found[] | null {
  const pattern = rowPattern(provider);
  const match = (at: number): Found | null => {
    const found = pattern.exec(lines[at]!);
    return found ? { at, end: at, n: Number(found[4]), selected: !!found[2], label: found[5]!.trim(), column: lines[at]!.search(/\d/) } : null;
  };
  let at = lines.length - 1, below = 0, last: Found | null = null;
  for (; at >= 0 && !last; at--) { last = match(at); if (!last && lines[at]!.trim() && ++below > MAX_FOOTER) return null; }
  if (!last) return null;
  const rows = [last];
  let extra: string[] = [];
  // 마지막 선택지의 이어진 줄(접힌 글·설명)은 그 아래에서 번호보다 깊게 들어간 줄이다.
  for (let i = last.at + 1; i < lines.length && lines[i]!.trim() && lines[i]!.search(/\S/) > last.column; i++) { extra.push(lines[i]!.trim()); last.end = i; }
  last.label = [last.label, ...extra].join(" ");
  for (extra = []; rows[0]!.n > 1; at--) {
    if (at < 0) return null;
    const line = lines[at]!, found = match(at);
    if (found && found.n === rows[0]!.n - 1) { found.label = [found.label, ...extra].join(" "); rows.unshift(found); extra = []; continue; }
    if (!line.trim() || RULE.test(line)) continue;
    if (line.search(/\S/) <= rows[0]!.column) return null;
    extra.unshift(line.trim());
  }
  return rows.length >= 2 && rows.filter(row => row.selected).length === 1 ? rows : null;
}

/** 창 경계로 볼 수 있는 가로줄: 화면 너비에 가깝고 거의 줄로만 된 것. 명령 안의 짧은 가로줄을 경계로 읽지 않는다. */
function spans(line: string, width: number, pattern: RegExp): boolean {
  return pattern.test(line) && Bun.stringWidth(line) >= width - 4 && (line.match(/[─━╌]/g)?.length ?? 0) * 2 >= line.length;
}

/** 창이 시작하는 줄. sure 가 false 면 창의 위쪽이 화면 밖이거나, 찾은 줄이 창의 시작인지 확실하지 않다. */
function dialogStart(lines: string[], first: number, provider: CoreProvider, width: number): { start: number; sure: boolean } {
  // Codex 는 테두리 없이 대화 항목(• › ■) 아래에 창을 그린다.
  if (provider === "codex") {
    const item = lines.findLastIndex((line, i) => i < first && /^[•›■]/.test(line));
    return { start: item + 1, sure: item >= 0 };
  }
  const rules = lines.flatMap((line, i) => i < first && spans(line, width, RULE) && lines.slice(i + 1, first + 1).some(below => below.trim()) ? [i] : []).reverse();
  if (!rules.length) return { start: 0, sure: false };
  if (provider === "gemini") {
    // Antigravity CLI 는 제목이 가로줄 바로 위에 있다.
    const titled = rules.find(i => i > 0 && TOOLS[lines[i - 1]!.trim()]);
    if (titled !== undefined) return { start: titled - 1, sure: true };
    const near = rules[0]!, title = near > 0 && !!lines[near - 1]!.trim() && !lines[near - 2]?.trim();
    return { start: title ? near - 1 : near + 1, sure: title };
  }
  const below = (i: number) => { const at = lines.findIndex((line, k) => k > i && !!line.trim()); return at < 0 ? "" : lines[at]!; };
  const dashes = (i: number) => lines.slice(i + 1, first).filter(line => spans(line, width, DASHED)).length;
  // 질문 창이면 가장 가까운 줄, 아니면 아는 제목이 바로 아래에 있는 줄을 먼저 찾는다(명령 안의 긴 가로줄이 더 가까울 수 있다).
  const near = rules[0]!, start = QUESTION_HEAD.test(below(near)) ? near : rules.find(i => TOOLS[below(i).trim()]) ?? near;
  const count = dashes(start);
  // 명령 창은 ╌ 줄 둘 사이에 명령이 있다. 둘이 아니면 명령이 어디서 끝나는지 모른다.
  return { start: start + 1, sure: below(start).trim() === "Bash command" ? count === 2 : count === 0 || count === 2 };
}

type Details = Pick<ScreenDialog, "command" | "readings" | "likely" | "path" | "description">;
const NO_DETAILS: Details = { command: null, readings: [], likely: false, path: null, description: null };
/** '~ 만들까요?' 물음이 말하는 파일과, 창 머리에 적힌 경로가 같으면 그 경로. */
function askedPath(shown: string | null, question: string[]): string | null {
  const asked = question.map(line => /^\s*Do you want to (?:create|overwrite|make this edit to|edit) (\S.*)\?$/.exec(line)?.[1]).find(Boolean);
  return shown && asked && (shown === asked || shown.endsWith(`/${asked}`)) ? shown : null;
}
/** Antigravity CLI 의 창(1.5.14 실측): 'Requesting permission for:' 아래 세 칸 들여쓴 명령, 파일 창은 `경로  +더한 줄 -뺀 줄`. */
function geminiDetails(block: string[], width: number, rows: number): Details {
  const title = block[0]!.trim(), body = block.slice(2, rows);
  if (TOOLS[title] === "run_command") {
    const at = body.findIndex(line => /^Requesting permission for:$/.test(line.trim())), end = body.findLastIndex(line => /^\S.*\?$/.test(line));
    const lines = at < 0 || end <= at ? [] : body.slice(at + 1, end);
    // 들여쓰지 않은 줄이 끼어 있으면 어디까지가 명령인지 모른다.
    return lines.some(line => line.trim() && !/^ {3}/.test(line)) ? NO_DETAILS : { ...NO_DETAILS, readings: plainCommand(lines.map(line => line.slice(3)), lines, width).readings };
  }
  if (TOOLS[title] !== "Write" && TOOLS[title] !== "edit_file") return NO_DETAILS;
  const first = body.find(line => line.trim()) ?? "";
  return { ...NO_DETAILS, path: Bun.stringWidth(first) < width - 4 ? /^(\S.*?)\s{2,}(?:\+\d+|-\d+)(?:\s[+-]\d+)?$/.exec(first)?.[1] ?? null : null };
}
/** Codex 의 `$ 명령` 자리(빈 줄까지). */
function codexDetails(block: string[], width: number, rows: number): Details {
  const at = block.findIndex((line, i) => i < rows && /^\s*\$ \S/.test(line)), end = block.findIndex((line, i) => i > at && !line.trim());
  if (at < 0 || end < 0 || end > rows) return NO_DETAILS;
  const lines = block.slice(at, end);
  return { ...NO_DETAILS, readings: plainCommand(lines.map((line, i) => i ? line.replace(/^\s{2,4}/, "") : line.replace(/^\s*\$ /, "")), lines, width).readings };
}

function claudeDetails(block: string[], width: number): Details {
  const edge = (line: string) => spans(line, width, DASHED);
  const top = block.findIndex(edge), bottom = block.findIndex((line, i) => i > top && edge(line));
  if (top < 1 || bottom <= top + 1) return NO_DETAILS;
  const description = block.slice(1, top).map(line => line.trim()).filter(line => line && !/^Tip:/.test(line)).join(" ") || null;
  const title = block[0]!.trim();
  if (title !== "Bash command") {
    // 파일 창은 제목 아래 한 줄이 그 파일이다(2.1.331 실측).
    const shown = TOOLS[title] === "Write" || TOOLS[title] === "Edit" ? block.slice(1, top).filter(line => line.trim()) : [];
    return { ...NO_DETAILS, path: shown.length === 1 && Bun.stringWidth(shown[0]!) < width - 4 ? askedPath(shown[0]!.trim(), block.slice(bottom + 1)) : null };
  }
  return { ...claudeCommand(block.slice(top + 1, bottom), width), path: null, description };
}

/**
 * 고른 표시와 시간·진행 표시를 뺀다. 명령이 적힌 줄은 건드리지 않는다: 숫자만 다른 두 명령이 같은 창으로 읽히면 안 된다.
 * 명령 자리: Claude 는 ╌ 줄 사이, Antigravity CLI 는 세 칸 넘게 들어간 줄, Codex 는 `$ ` 로 시작하는 줄부터 빈 줄까지.
 */
function fingerprintKey(block: string[], provider: CoreProvider, width: number): string {
  const mark = rowPattern(provider);
  let inside = false, leaving = false;
  return block.map(line => {
    if (provider === "claude" && spans(line, width, DASHED)) { inside = !inside; leaving = false; return "╌"; }
    if (provider === "codex") inside = /^\s*\$ /.test(line) || inside && !!line.trim();
    const row = mark.exec(line);
    leaving = provider === "claude" && !inside && !row && !!line.trim() && (leaving || AUTO_BLOCK.test(line));
    if (leaving) return "";
    if (row && !(inside && provider === "claude")) return `${row[4]}. ${row[5]!.trim()}`;
    if (inside || provider === "gemini" && /^ {3,}\S/.test(line)) return line;
    if (SPINNER.test(line)) return "";
    return TICKING.reduce((text, [pattern, to]) => text.replace(pattern, to), line.trim());
  }).filter(line => line.trim()).join("\n");
}

/** 막힘을 알린 CLI 의 화면에서 확인 창을 읽는다. 번호 선택지를 못 읽으면 화면의 끝을 그대로 돌려준다. 빈 화면이면 null. cols: 터미널의 칸 수(알면). */
export function screenDialog(screen: string, provider: CoreProvider, cols?: number): ScreenDialog | null {
  const lines = screen.replace(ANSI, "").split(/\r?\n/).map(line => line.trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  if (!lines.length) return null;
  const rows = menuRows(lines, provider), width = Math.min(Math.max(...lines.map(line => Bun.stringWidth(line))), cols ?? Infinity);
  if (!rows) {
    // 아는 제목으로 시작을 찾지 못하면 화면 전체를 창으로 본다. 카드에 다 싣지 못하면 다 보이지 않는 창이다.
    const { start, sure } = dialogStart(lines, lines.length, provider, width), head = lines.slice(start).find(line => line.trim()) ?? "";
    const all = sure && (TOOLS[head.trim()] || QUESTION_HEAD.test(head)) ? lines.slice(start) : lines, block = all.slice(-SCREEN_DIALOG_LINES);
    return { text: block.join("\n"), rows: [], selected: null, tool: null, ...NO_DETAILS, truncated: all.length > SCREEN_DIALOG_LINES,
      multi: all.filter(line => CHECK.test(line.replace(/^\s*(?:[│┃]\s*)?(?:[❯›>]\s*)?(?:\d{1,2}\.\s+)?/, ""))).length >= 2,
      closesInSec: autoBlockSeconds(block, provider, width), key: fingerprintKey(block, provider, width) };
  }
  const { start, sure } = dialogStart(lines, rows[0]!.at, provider, width);
  let block = lines.slice(start);
  while (block.length && !block[0]!.trim()) block = block.slice(1);
  const above = lines.slice(start, rows[0]!.at), list = block.length - (lines.length - start) + above.length;
  const { command, readings, likely, path, description } = !sure ? NO_DETAILS : provider === "claude" ? claudeDetails(block, width) : provider === "gemini" ? geminiDetails(block, width, list) : codexDetails(block, width, list);
  return {
    text: block.join("\n"),
    rows: rows.map(row => {
      const label = row.label.replace(/\s*[│┃]\s*$/, "").replace(/\s{2,}/g, " · ");
      // '앞으로 묻지 않기'를 먼저 본다: 그런 선택지는 거절로 치지 않는다(다 보이지 않는 창에서도 고를 수 있게 되므로).
      const persistent = PERSISTENT.test(label);
      return { n: row.n, label, persistent, deny: !persistent && DENY.test(label), input: INPUT.test(label) };
    }),
    selected: rows.find(row => row.selected)!.n,
    tool: sure ? TOOLS[block[0]!.trim()] ?? null : null, command, readings, likely, path, description,
    truncated: !sure || block.some(line => FOLDED.test(line) || provider === "gemini" && line.endsWith("…")) || command === null && block.length > SCREEN_DIALOG_LINES,
    multi: rows.some(row => CHECK.test(row.label)),
    closesInSec: autoBlockSeconds(block, provider, width),
    // 선택지 아래의 안내 줄은 뺀다: 고른 줄에 따라 바뀐다(Antigravity CLI 1.5.14 실측의 'tab Amend').
    key: fingerprintKey(lines.slice(start, rows.at(-1)!.end + 1), provider, width),
  };
}
