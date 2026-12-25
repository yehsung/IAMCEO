// 결재 카드에 싣는 글에서 비밀로 보이는 값을 가린다(tool-permission.ts).
//
// 가리면 안 되는 것이 하나 있다: 실행되는 부분. 대표는 카드를 읽고 허용을 정하므로, 돌아갈 명령이 '가린 값' 뒤에 숨으면 안 된다.
// - 가릴 값 안의 $( ) · ` ` · <( ) 는 그대로 보인다(그 밖의 글자만 가린다).
// - 셸·eval·base64 -d 로 이어지는 값(파이프, here-string·here-document, `sh -c`, 변수에 담아 나중에 그리로 보내는 값)은 가리지 않는다.
// 셸 문법을 다 읽지는 못한다(글자 모양으로 대강 나눈다). 그래서 가린 곳의 수를 함께 알리고 카드가 그 수를 적는다.
import type { TextLang } from "../shared/server-text.ts";

export const MASK = "••••";
const PRIVATE_KEY: Record<TextLang, string> = { ko: "[가린 개인 키]", en: "[private key hidden]" };

interface Span { start: number; end: number; key?: boolean }
interface Rule { re: RegExp; /** 값 앞에 남길 글의 묶음 수(1 부터 이어진 묶음). */ keep?: number; /** 값 뒤에 남길 글자 수. */ tail?: number; key?: boolean; test?(value: string): boolean }

let accessCode: () => string = () => "";
/** 서버가 켜질 때 한 번 알려 준다: 지금의 공용 접속 코드와 같은 글자는 이름이 없어도 가린다. 짧은 값은 평범한 낱말까지 지워 보지 않는다. */
export function maskAccessCode(read: () => string): void { accessCode = read; }

/** 흔히 쓰이는 비밀 모양. 지나치게 가리더라도 새는 것보다 낫다. */
const RULES: Rule[] = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, key: true },
  { re: /\b(Bearer|Basic|Token)(\s+)[A-Za-z0-9._~+/=-]{6,}/gi, keep: 2 },
  { re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { re: /\bglpat-[A-Za-z0-9_-]{16,}/g },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { re: /\bnpm_[A-Za-z0-9]{30,}/g },
  // 이 서버의 기기·알림·팀장 열쇠, 로그인 토큰(JWT)
  { re: /\b[dn]k1\.[\w-]{1,200}\.[\w-]{8,}/g },
  { re: /\btk_[A-Za-z0-9_-]{16,}/g },
  { re: /\beyJ[\w-]{8,4000}\.[\w-]{8,}(?:\.[\w-]*)?/g },
  // 주소 안의 사용자:비밀번호@
  { re: /(\/\/[^/\s:@]+:)[^@\s/]+@/g, keep: 1, tail: 1 },
  // 이름이 비밀을 뜻하는 값: TOKEN=…, "password": "따옴표 안 글", api_key: …
  // 앞의 두 조건은 뜻을 바꾸지 않고, 띄어쓰기 없이 긴 글의 글자마다 다시 읽지 않게 한다: 이어진 이름의 맨 앞에서만, 뒤에 = 나 : 가 있을 때만 본다.
  { re: /((?<![A-Za-z0-9_.-])(?=[A-Za-z0-9_.-]+["']?\s*[:=])[A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)("[^"\n]+"|'[^'\n]+'|[^\s"'&;|,}]{3,})/gi, keep: 1 },
  // --password xxx, --token=xxx, --key "따옴표 안 글" 같은 명령 옵션
  { re: /(--?(?:token|password|passwd|secret|api-?key|auth|key)(?:=|\s+))("[^"\n]+"|'[^'\n]+'|[^\s"']{3,})/gi, keep: 1 },
  // 글자와 숫자가 섞인 아주 긴 조각(열쇠·토큰). 경로(/)·점이 든 것은 두고, 40자 커밋 해시는 남는다.
  { re: /[A-Za-z0-9+_-]{48,}={0,2}/g, test: value => /[0-9]/.test(value) && /[A-Za-z]/.test(value) },
];

// ---- 실행되는 글 찾기 ----
interface Mark { at: number; end: number; pipe: boolean }
/** 한 겹의 명령 글: 맨 바깥, $( )·<( )·( )·{ }·` ` 의 안. */
interface Layer { start: number; end: number; parent: Layer | null; close: string; quote: string; marks: Mark[]; docs: { from: number; to: number; head: string }[]; waiting: string[] }

function layersOf(text: string): Layer[] {
  const layer = (start: number, parent: Layer | null, close: string): Layer => ({ start, end: text.length, parent, close, quote: "", marks: [], docs: [], waiting: [] });
  let now = layer(0, null, "");
  const all = [now];
  const push = (start: number, close: string) => { now = layer(start, now, close); all.push(now); };
  const pop = (at: number) => { now.end = at; now = now.parent!; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!, next = text[i + 1];
    if (now.quote === "'") { if (c === "'") now.quote = ""; continue; }
    if (c === "\\") { i++; continue; }
    if (c === "$" && next === "(" || !now.quote && (c === "<" || c === ">") && next === "(") { push(i + 2, ")"); i++; continue; }
    if (c === "`") { if (now.close === "`") pop(i); else push(i + 1, "`"); continue; }
    if (now.quote) { if (c === '"') now.quote = ""; continue; }
    if (c === '"' || c === "'") {
      // 낱말 가운데의 작은따옴표(can't)는 따옴표로 보지 않는다.
      if (c === '"' || !(/[A-Za-z]/.test(text[i - 1] ?? "") && /[a-z]/.test(next ?? ""))) now.quote = c;
      continue;
    }
    if (c === "(" || c === "{" && /\s/.test(next ?? "") && text[i - 1] !== "$") { push(i + 1, c === "(" ? ")" : "}"); continue; }
    if (c === ")" || c === "}") { if (now.close === c) pop(i); continue; }
    if (c === "<" && next === "<") {
      if (text[i + 2] === "<") { i += 2; continue; }
      const word = /^<<-?\s*(["']?)([\w.-]+)\1/.exec(text.slice(i, i + 80));
      if (word) { now.waiting.push(word[2]!); i += word[0].length - 1; }
      continue;
    }
    if (c === "|") { const or = next === "|"; now.marks.push({ at: i, end: i + (or || next === "&" ? 2 : 1), pipe: !or }); if (or || next === "&") i++; continue; }
    if (c === ";" || c === "&" && text[i - 1] !== ">" && text[i - 1] !== "<" && next !== ">") { now.marks.push({ at: i, end: i + 1, pipe: false }); continue; }
    if (c === "\n") {
      let end = i;
      for (const word of now.waiting.splice(0)) {
        const from = end + 1;
        let line = from;
        while (line < text.length) { const stop = text.indexOf("\n", line), to = stop < 0 ? text.length : stop; end = to; if (text.slice(line, to).trim() === word) break; line = to + 1; }
        const head = now.marks.findLast(mark => !mark.pipe)?.end ?? now.start;
        now.docs.push({ from, to: end, head: text.slice(head, i) });
      }
      now.marks.push({ at: i, end: Math.max(end, i + 1), pipe: false });
      i = Math.max(end - 1, i);
    }
  }
  return all;
}

const RUNNER = String.raw`(?:[\w./~-]*\/)?(?:ba|z|da|k|c|tc|fi)?sh`;
const LEAD = String.raw`^\s*(?:\w+=\S*\s+)*(?:(?:sudo|env|command|exec|nohup|time|xargs)\s+(?:-\S+\s+)*)*`;
/** 받은 글을 돌리거나 푸는 명령. */
const SINK = new RegExp(String.raw`${LEAD}(?:${RUNNER}(?![\w.-])|eval\b|(?:source|\.)\s|base64\b[^\n]*\s(?:-\w*[dD]\w*|--decode)\b|openssl\b[^\n]*\s-d\b|xxd\b[^\n]*\s-\w*r|(?:python[\d.]*|node|perl|ruby|php|osascript)\s*-?\s*$)`);
/** 뒤에 오는 글을 돌리는 앞부분: eval …, sh -c …, 코드 안의 base64 풀기. */
const RUNS_NEXT = new RegExp(String.raw`(?:^|[\s;&|("'])(?:eval\s|${RUNNER}\s[^\n]*?-\w*c\s)|b64decode|fromBase64|\batob\(|Buffer\.from`);
const SHELL_HEAD = new RegExp(String.raw`${LEAD}(?:${RUNNER}|source|\.)\s`);
/** 인자를 그대로 흘려보내지 않고 다른 곳에서 받아 오는 명령. 그 인자의 비밀은 파이프 뒤의 셸로 가지 않는다. */
const FETCHES = new RegExp(String.raw`${LEAD}(?:curl|wget|https?|git|gh|ssh|scp|npm|docker|psql|mysql)\b`);
/** 이것이 하나도 없으면 셸로 이어질 수 없다(대개 여기서 끝난다). */
const ANY_RUN = /sh\b|eval|source|base64|openssl|xxd|python|node|perl|ruby|php|osascript|b64|atob|Buffer\.from|(?:^|\s)\.\s|\$\{?\w/;

class Flow {
  private layers: Layer[] | null = null;
  private readonly possible: boolean;
  constructor(private readonly text: string) { this.possible = ANY_RUN.test(text); }

  /** 이 자리의 글이 셸·eval·base64 -d 로 이어지는가. */
  runs(start: number, end: number): boolean {
    if (!this.possible) return false;
    if (this.feeds(start, end)) return true;
    // 변수에 담은 값: 뒤에서 그 변수가 명령 자리에 오거나 셸로 이어지는가.
    const name = /(?:^|[\s;&|(){"'])([A-Za-z_]\w*)=["']?$/.exec(this.text.slice(Math.max(0, start - 80), start))?.[1];
    if (!name) return false;
    let seen = 0;
    for (const use of this.text.slice(end).matchAll(new RegExp(String.raw`\$(?:${name}\b|\{${name}\b)`, "g"))) {
      const at = end + use.index;
      if (this.feeds(at, at + use[0].length, true)) return true;
      if (++seen >= 50) break;
    }
    return false;
  }

  private feeds(start: number, end: number, variable = false): boolean {
    const { text } = this;
    this.layers ??= layersOf(text);
    let layer: Layer | null = this.layers.findLast(one => one.start <= start && start < one.end) ?? null, inner = false;
    for (let at = start; layer; at = layer.start, layer = layer.parent, inner = true) {
      const doc = layer.docs.find(one => one.from <= at && at < one.to);
      if (doc) return doc.head.split("|").some(stage => SINK.test(stage));
      const from = layer.marks.findLast(mark => mark.end <= at)?.end ?? layer.start;
      const rest = layer.marks.filter(mark => mark.at >= (inner ? at : end));
      const stage = text.slice(from, rest[0]?.at ?? layer.end), before = text.slice(from, at);
      if (variable && !inner && /^\s*["']?$/.test(before)) return true;
      if (RUNS_NEXT.test(before) || inner && SHELL_HEAD.test(before) || /<<<\s*["']?[^\s"']*$/.test(before) && SINK.test(stage)) return true;
      if (FETCHES.test(stage)) return false;
      for (let i = 0; rest[i]?.pipe; i++) if (SINK.test(text.slice(rest[i]!.end, rest[i + 1]?.at ?? layer.end))) return true;
    }
    return false;
  }
}

/** 값에서 그대로 실행되는 $( )·` `·<( ) 를 뺀 나머지 자리. 실행되는 부분이 없으면 값 전체다. */
function plainParts(value: string): [number, number][] {
  const parts: [number, number][] = [];
  let from = 0, i = 0;
  while (i < value.length) {
    const tick = value[i] === "`";
    if (!tick && !/^[$<>]\(/.test(value.slice(i, i + 2))) { i++; continue; }
    parts.push([from, i]);
    if (tick) { const close = value.indexOf("`", i + 1); i = close < 0 ? value.length : close + 1; }
    else {
      let depth = 1;
      for (i += 2; i < value.length && depth; i++) depth += value[i] === "(" ? 1 : value[i] === ")" ? -1 : 0;
    }
    from = i;
  }
  if (!parts.length) return [[0, value.length]];
  parts.push([from, value.length]);
  return parts.filter(([a, b]) => /[^\s"'|;&]{3,}/.test(value.slice(a, b)));
}

/** 가릴 자리(겹치는 것은 합친다). all: 실행되는 글인지 보지 않고 모두 가린다(명령을 읽고 정할 사람이 없는 진단 파일). */
function secretSpans(text: string, all = false): Span[] {
  const flow = new Flow(text), spans: Span[] = [];
  /** 여러 줄이면 그 줄만으로도 한 번 더 본다: 앞줄의 짝 없는 따옴표가 뒷줄의 파이프를 가리지 않게. */
  const lines = new Map<number, Flow>();
  const runs = (start: number, end: number): boolean => {
    if (all) return false;
    if (flow.runs(start, end)) return true;
    const from = text.lastIndexOf("\n", start - 1) + 1, stop = text.indexOf("\n", end), to = stop < 0 ? text.length : stop;
    if (from === 0 && to === text.length) return false;
    const line = lines.get(from) ?? new Flow(text.slice(from, to));
    lines.set(from, line);
    return line.runs(start - from, end - from);
  };
  for (const rule of RULES) for (const found of text.matchAll(rule.re)) {
    if (rule.test && !rule.test(found[0])) continue;
    let start = found.index, end = start + found[0].length - (rule.tail ?? 0);
    for (let group = 1; group <= (rule.keep ?? 0); group++) start += found[group]!.length;
    // 따옴표는 남겨 모양을 알아볼 수 있게 한다.
    if (/["']/.test(text[start] ?? "") && end - start > 1 && text[end - 1] === text[start]) { start++; end--; }
    if (rule.key) { spans.push({ start, end, key: true }); continue; }
    if (runs(start, end)) continue;
    for (const [a, b] of all ? [[0, end - start] as const] : plainParts(text.slice(start, end))) spans.push({ start: start + a, end: start + b });
  }
  const code = accessCode();
  if (code.length >= 8) for (let at = text.indexOf(code); at >= 0; at = text.indexOf(code, at + code.length)) if (!runs(at, at + code.length)) spans.push({ start: at, end: at + code.length });
  return merged(spans);
}
function merged(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans.filter(one => one.end > one.start).sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out.at(-1);
    if (last && span.start < last.end) { last.end = Math.max(last.end, span.end); last.key ||= span.key; } else out.push({ ...span });
  }
  return out;
}
function cover(text: string, spans: Span[], lang: TextLang): string {
  let out = "", at = 0;
  for (const span of spans) { out += text.slice(at, span.start) + (span.key ? PRIVATE_KEY[lang] : MASK); at = span.end; }
  return out + text.slice(at);
}

/** 비밀로 보이는 값을 가린 글과 가린 곳의 수. */
export function maskSecrets(text: string, lang: TextLang = "ko"): { text: string; masked: number } {
  const spans = secretSpans(text);
  return { text: cover(text, spans, lang), masked: spans.length };
}
export function redactSecrets(text: string, lang: TextLang = "ko"): string { return maskSecrets(text, lang).text; }
/** 진단 파일처럼 밖으로 보내는 글: 셸로 이어지는 값도 가린다. */
export function redactAll(text: string): string { return cover(text, secretSpans(text, true), "ko"); }

const GUTTER = /^\s*(?:[│┃]\s?\s*)?/;
const OWN_LINE = /^[\s│┃]*(?:[─━╌]{5,}|[╭╰┌└])|^\s*(?:[│┃]\s*)?[❯›>]?\s*\d{1,2}\.\s/;
/**
 * 터미널 화면의 글. 화면 끝에서 접힌 줄을 이어 붙인 글로도 비밀을 찾아 양쪽 줄을 다 가린다.
 * pieces 는 가린 글 조각이다: 같은 화면에서 따로 떼어 낸 글(선택지·설명)에서도 가리는 데 쓴다.
 */
export function maskScreen(lines: string[], shownLines: number): { lines: string[]; masked: number; pieces: string[] } {
  const text = lines.join("\n"), widths = lines.map(line => Bun.stringWidth(line)), width = Math.max(0, ...widths);
  let joined = "", offset = 0;
  const from: number[] = [];
  const take = (start: number, end: number) => { for (let i = start; i < end; i++) from.push(i); joined += text.slice(start, end); };
  lines.forEach((line, k) => {
    const wraps = k > 0 && widths[k - 1]! >= width - 6 && !!line.trim() && !OWN_LINE.test(line) && !OWN_LINE.test(lines[k - 1]!);
    if (k > 0 && !wraps) take(offset - 1, offset);
    take(offset + (wraps ? GUTTER.exec(line)![0].length : 0), offset + line.length);
    offset += line.length + 1;
  });
  const shownFrom = lines.slice(0, Math.max(0, lines.length - shownLines)).reduce((sum, line) => sum + line.length + 1, 0);
  const plain = secretSpans(text), across: Span[] = [];
  let count = 0;
  for (const span of secretSpans(joined)) {
    if (from[span.end - 1]! >= shownFrom) count++;
    for (let i = span.start; i < span.end;) {
      let end = i + 1;
      while (end < span.end && from[end] === from[end - 1]! + 1) end++;
      across.push({ start: from[i]!, end: from[end - 1]! + 1, key: span.key });
      i = end;
    }
  }
  // 개인 키 표시는 줄 수를 줄인다. 줄 자리를 지키려고 화면에서는 줄마다 가린다.
  const spans = merged([...plain, ...across]).flatMap(span => {
    const parts: Span[] = [];
    for (let at = span.start; at < span.end;) { const stop = text.indexOf("\n", at), end = stop < 0 || stop > span.end ? span.end : stop; if (end > at) parts.push({ start: at, end }); at = end + 1; }
    return parts;
  });
  return { lines: cover(text, spans, "ko").split("\n").slice(-shownLines), masked: Math.max(count, plain.filter(span => span.end > shownFrom).length),
    pieces: [...new Set(spans.map(span => text.slice(span.start, span.end)).filter(piece => piece.trim().length >= 4))] };
}
