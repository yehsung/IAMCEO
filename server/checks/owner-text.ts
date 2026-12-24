// 0.3.5 자동 검사: 대표가 준 글(전문·바꾸기)과 결과 자료의 글자를 견준다.
// DB·네트워크·서버 상태를 모르는 순수 함수만 둔다. 무엇을 막고 무엇을 알리기만 하는지(judge*)도 여기서 정하고, 돌려보내기·횟수는 부르는 쪽이 한다.
// 견주지 못한 것은 '같음'이 아니다: chooseFile 이 까닭(reason)을 따로 돌려준다.
import { createHash } from "node:crypto";
import type { FileKind, TextNotComparedReason } from "../../shared/types.ts";
import { cleanText } from "../text.ts";
import { back, compose, fold, letters, lineRanges, pieces, quotePlaces, rangeOf, type Mapped, type Range } from "./pieces.ts";

// ---- 자료에서 글자 뽑기 ----

/** 뽑은 글. scriptLetters 는 script 안 한글 수(화면에서 만들어지는 글이 많은 자료를 알아본다). */
export interface Extracted { text: string; scriptLetters: number }
const HIDDEN = new Set(["script", "style", "template", "noscript", "svg"]);
const BLOCK = new Set(("p div li ul ol dl dt dd tr td th table caption section article header footer main nav aside figure figcaption summary details "
  + "button label option blockquote pre title form hr").split(" "));
const HEADING = /^h[1-6]$/;
/** 제목(h1~h6)이 시작한 자리. 안 보이는 글자라 견줄 때 빠진다. */
const HEAD_MARK = "\u2060";
/** <br>. 한 문장을 줄만 나눠 보인 곳일 수 있어 줄바꿈과 다르게 적는다(공백으로 치므로 견주기에는 같다). */
const SOFT_BREAK = "\v";
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", middot: "·", bull: "•", hellip: "…", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
  laquo: "«", raquo: "»", mdash: "—", ndash: "–", minus: "−", times: "×", rarr: "→", larr: "←", copy: "©", reg: "®", trade: "™", deg: "°", shy: "", zwj: "", zwnj: "",
};
const ENTITY = new RegExp(`&(#x[0-9a-f]{1,8}|#[0-9]{1,8}|${Object.keys(ENTITIES).join("|")});`, "gi");

/** html 에서 보이는 글(줄 살림). script·style·template·noscript·svg 는 뺀다. */
export function htmlLines(html: string): Extracted {
  const out: string[] = [];
  let hidden = 0, scripts = 0, scriptLetters = 0;
  new HTMLRewriter().on("*", {
    element(e) {
      const tag = e.tagName;
      if (HIDDEN.has(tag)) {
        if (!e.canHaveContent) return;
        const script = tag === "script";
        hidden++; if (script) scripts++;
        e.onEndTag(() => { hidden--; if (script) scripts--; });
      } else if (hidden) return;
      else if (tag === "br") out.push(SOFT_BREAK);
      else if (HEADING.test(tag)) { out.push("\n" + HEAD_MARK); if (e.canHaveContent) e.onEndTag(() => { out.push("\n"); }); }
      else if (BLOCK.has(tag)) { out.push("\n"); if (e.canHaveContent) e.onEndTag(() => { out.push("\n"); }); }
    },
  }).onDocument({
    // 어느 태그에도 들지 않은 글도 온다.
    text(c) {
      if (!hidden) out.push(c.text);
      else if (scripts) scriptLetters += hangul(c.text);
    },
  }).transform(html);
  const text = out.join("").replace(ENTITY, (all, v: string) => {
    if (v[0] !== "#") return ENTITIES[v.toLowerCase()] ?? all;
    const n = v[1]!.toLowerCase() === "x" ? parseInt(v.slice(2), 16) : parseInt(v.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
  });
  return { text, scriptLetters };
}
function hangul(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c >= 0xac00 && c <= 0xd7a3) n++; }
  return n;
}

/** 글자를 견줄 수 있는 자료인가: html, 그리고 md·txt·csv. 그 밖(pptx·docx·pdf·그림·영상)은 null. */
export function textKindOf(kind: FileKind, name: string | null): "html" | "text" | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name ?? "")?.[1]?.toLowerCase();
  if (kind === "artifact" || ext === "html" || ext === "htm") return "html";
  return kind === "document" || ext === "md" || ext === "markdown" || ext === "txt" || ext === "csv" ? "text" : null;
}
export const extractText = (kind: "html" | "text", raw: string): Extracted => kind === "html" ? htmlLines(raw) : { text: raw, scriptLetters: 0 };

/** 뽑은 글을 자료 id 로 기억한다(최근 것부터 max 개, 글자 합 maxChars 까지). 자리 표는 커서 담지 않는다. */
export class TextMemory {
  private kept = new Map<string, Extracted>();
  private chars = 0;
  constructor(private max = 64, private maxChars = 16_000_000) {}
  get(id: string, make: () => Extracted): Extracted {
    return this.peek(id) ?? this.keep(id, make());
  }
  /** 기억한 것만 본다(자료를 기다려 읽는 쪽은 peek 뒤에 keep 을 쓴다). */
  peek(id: string): Extracted | null {
    const found = this.kept.get(id);
    if (!found) return null;
    this.kept.delete(id); this.kept.set(id, found);
    return found;
  }
  keep(id: string, made: Extracted): Extracted {
    const old = this.kept.get(id);
    if (old) { this.kept.delete(id); this.chars -= old.text.length; }
    if (made.text.length > this.maxChars) return made;
    this.kept.set(id, made); this.chars += made.text.length;
    for (const [old, value] of this.kept) {
      if (this.kept.size <= this.max && this.chars <= this.maxChars) break;
      this.kept.delete(old); this.chars -= value.text.length;
    }
    return made;
  }
}

/** 견줄 준비를 마친 자료. 한 자료를 여러 번 견줄 때 다시 만들지 않는다. */
export interface Doc { text: string; folded: Mapped; notes: () => Range[] }
export function prepare(text: string): Doc {
  let notes: Range[] | null = null;
  return { text, folded: fold(text), notes: () => notes ??= noteRanges(text) };
}

// ---- 전문: 지킬 조각 ----

const PAGE = /^[\s#*[【<]*(\d{1,3})\s*(?:쪽|페이지|장)(?=$|[\s:：.,()\]】>*—–-])[\]】>*]*\s*(?:[:：.]|[—–-](?=\s))?\s*/;
const BULLET = /^\s*(?:#+\s*|[-*•·▪◦]\s+|\d{1,2}\.\s+|\d{1,2}\)\s*|[①-⑳]\s*)/;
/** 전문 안에 섞인 지시 말(지킬 글이 아니다). */
const ORDER = /(?:해\s?줘|해\s?봐|만들어|넣어서|(?:넣어|빼|고쳐|줄여|늘려|지워)\s?줘|바꿔|하면\s?될\s?듯|확정|올려|수정해?)(?:\s?(?:줘|봐|주세요))?[.!~?…ㅋㅎㅠㅜ)\s]*$/;

/**
 * 전문의 조각 하나. n 은 도구 답에 보이는 조각 번호(1부터, 같은 글이면 늘 같다).
 * why: null 지킬 문장 · before 괄호 지시 바로 앞 문장 · paren 괄호 지시 · order 섞인 지시 · head 쪽 머리·번호·글자 4개 미만.
 * soft: 달라도 막지 않고 PM 에게 보이기만 한다(괄호 앞 문장, 괄호가 있는 쪽).
 */
export interface Unit extends Range { n: number; page: number | null; why: null | "before" | "paren" | "order" | "head"; soft: boolean }

/** 한 줄 안의 괄호 덩어리. 안에 괄호가 또 있으면 바깥까지, 닫지 않았으면 줄 끝까지. */
function parens(line: string): Range[] {
  const out: Range[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "(" || c === "（") { if (depth++ === 0) from = i; }
    else if ((c === ")" || c === "）") && depth > 0 && --depth === 0) out.push({ start: from, end: i + 1 });
  }
  if (depth > 0) out.push({ start: from, end: line.length });
  return out;
}

/** 전문을 조각으로 나눈다. 괄호 안 글자가 8개 이상이면 지시로 본다. */
export function units(raw: string): Unit[] {
  const whole = compose(raw), body = whole.t, out: Unit[] = [];
  let page: number | null = null;
  let last = null as Unit | null; // 바로 앞 문장(쪽이 바뀌면 비운다)
  const add = (start: number, end: number, why: Unit["why"]): Unit => {
    const u: Unit = { n: out.length + 1, start, end, page, why, soft: false };
    out.push(u); return u;
  };
  for (const { start, end } of lineRanges(body)) {
    const line = body.slice(start, end), p = PAGE.exec(line);
    if (p) { page = Number(p[1]); last = null; }
    const off = p ? p[0].length : BULLET.exec(line)?.[0].length ?? 0;
    const rest = line.slice(off), base = start + off;
    const sentences = (a: number, b: number) => {
      for (const r of pieces(rest.slice(a, b))) {
        const s = rest.slice(a + r.start, a + r.end);
        const u = add(base + a + r.start, base + a + r.end, letters(s) < 4 ? "head" : ORDER.test(s) ? "order" : null);
        if (!u.why) last = u;
      }
    };
    let from = 0;
    for (const g of parens(rest)) {
      if (letters(rest.slice(g.start, g.end)) < 8) continue;
      sentences(from, g.start);
      if (last) last.why = "before"; // 괄호가 잇따라 와도 바로 앞 문장 하나뿐이다
      add(base + g.start, base + g.start + rest.slice(g.start, g.end).trimEnd().length, "paren");
      from = g.end;
    }
    sentences(from, rest.length);
  }
  // 괄호 지시가 있는 쪽은 쪽 전체를 고치라는 말일 때가 많다: 빠져도 막지 않고 보이기만 한다.
  const marked = new Set(out.filter(u => u.why === "paren" && u.page !== null).map(u => u.page));
  for (const u of out) u.soft = u.why === "before" || (u.why === null && marked.has(u.page));
  return whole.start ? out.map(u => ({ ...u, ...back(whole, u.start, u.end) })) : out;
}
/** 견줄 문장인가(괄호 지시·머리·섞인 지시가 아님). */
const isSentence = (u: Unit) => u.why === null || u.why === "before";

/** 글에서 짚은 쪽 번호('12쪽 문장 줄여', '3~5쪽', '3, 4쪽'). 전문 뒤에 온 대표 글에 쓴다. */
export function mentionedPages(text: string): Set<number> {
  const out = new Set<number>(), t = text.normalize("NFC").replace(/\s+/g, " ");
  for (const m of t.matchAll(/(?<!\d)(\d{1,3}(?: ?[,~∼-] ?\d{1,3}){0,20}) ?(?:쪽|페이지|장)(?!짜리|씩| ?정도| ?이상| ?이하| ?이내)/g)) {
    for (const part of m[1]!.split(",")) {
      const [a, b] = part.split(/[~∼-]/).map(Number);
      if (a === undefined || Number.isNaN(a)) continue;
      for (let n = a; n <= Math.max(a, b || a); n++) out.add(n);
    }
  }
  return out;
}

// ---- 전문이 되는 조건 ----

const FULL_CHARS = 800, FULL_LINES = 10, FULL_SHARE = 0.4;
/** 글의 문장 가운데 seen(앞선 자료의 fold 한 글)에 이미 있는 몫. */
export function seenShare(body: string, seen: readonly string[]): number {
  const mine = units(body).filter(isSentence);
  if (!mine.length) return 0;
  const found = mine.filter(u => { const f = fold(body.slice(u.start, u.end)).t; return seen.some(s => s.includes(f)); });
  return found.length / mine.length;
}
/** 서버가 저절로 '지킬 글'로 삼을 전문인가: 800자·10줄 이상이고 문장의 40% 이상이 앞선 자료에 있다. seen 은 앞의 두 조건을 넘은 뒤에만 부른다. */
export function isFullText(body: string, seen: () => readonly string[]): boolean {
  const probe = fullTextProbe(body);
  return !!probe && seen().some(probe);
}
/** isFullText 를 앞선 자료를 하나씩 읽어 가며 정한다. 길이와 줄 수가 모자라면 null. 준 자료(fold 한 글)까지 합쳐 40% 를 넘으면 true 다. */
export function fullTextProbe(body: string): ((seen: string) => boolean) | null {
  if (body.trim().length < FULL_CHARS || lineRanges(body).filter(l => body.slice(l.start, l.end).trim()).length < FULL_LINES) return null;
  const mine = units(body).filter(isSentence);
  let left = mine.map(u => fold(body.slice(u.start, u.end)).t);
  return seen => {
    left = left.filter(f => !seen.includes(f));
    return mine.length > 0 && (mine.length - left.length) / mine.length >= FULL_SHARE;
  };
}
/** 뒤에 붙인 글을 두고 하는 말('이 글 그대로', '전문을 다시 넣을게'). '이 글은 …'처럼 글 자체의 첫 문장일 수 있는 말만으로는 아니다. */
const ABOUT_TEXT = /[그이]대로\s?(?:써|넣|올|해|만들|반영|사용|보내|붙|실)|(?:이|아래|다음|밑에)\s?(?:글|문구|문장|대본|원고|내용)\s?(?:그대로|대로|을|를|으?로)|(?:전문|원문|본문)(?:을|를|이야|으로|[.:,!]|$|\s(?:그대로|다시|보내|보낼|넣|붙))/;
/** 건네며 시키는 끝말. '확인해 주세요'처럼 손님에게도 하는 말은 넣지 않는다. */
const HANDING_OVER = /(?:(?:써|넣어|올려|바꿔|붙여|만들어|실어|(?:그대로|이대로|반영|사용|교체|적용|게시|등록)\s?해)\s?(?:줘|주세요|줄래|봐|둬|라)?|(?:할|넣을|줄|보낼|붙일|올릴|드릴)\s?게(?:요)?)[.!~:：…ㅋㅎㅠㅜ)\s]*$/;
/**
 * 전문에서 지킬 본문의 자리. 첫 빈 줄 앞의 짧은 덩어리(조각 넷 이하)가 뒤의 글을 건네는 말이면 뺀다: 대표가 AI 에게 한 말까지 결과에 있으라고 하지 않게.
 * 조금이라도 본문일 수 있으면 글 전체다(PM 이 request_items 의 keep 에 시작·끝 인용으로 고칠 수 있다).
 */
export function fullRange(body: string): Range {
  const all = { start: 0, end: body.length }, gap = /\S[^\S\r\n]*(?:\r?\n[^\S\r\n]*){2,}(?=\S)/.exec(body);
  if (!gap) return all;
  const head = body.slice(0, gap.index + 1), start = gap.index + gap[0].length, parts = pieces(head).map(p => head.slice(p.start, p.end));
  if (parts.length > 4 || letters(head) > 200 || letters(body.slice(start)) < letters(head)) return all;
  return parts.some(p => ABOUT_TEXT.test(p)) && parts.some(p => HANDING_OVER.test(p)) ? { start, end: body.length } : all;
}
/** 새 전문이 앞 전문을 갈음하는가(어느 쪽으로든 40% 넘게 겹침). */
export function replacesFull(older: string, newer: string): boolean {
  return seenShare(older, [fold(newer).t]) > FULL_SHARE || seenShare(newer, [fold(older).t]) > FULL_SHARE;
}

// ---- 바꾸기 ----

/** 'A -> B' 한 줄. keep 이 null 이면 앞말을 없애라는 말이다. all 은 '다 바꿔', page 는 '3쪽:' 머리. 자리는 그 줄. */
export interface Swap extends Range { gone: string; keep: string | null; all: boolean; page: number | null }
const SWAP_LINE_MAX = 400;
const TAIL = / ?(?:(?:이?라고|으로|로) ?(?:표현(?:을|를)? ?)?(?:(?:좀|다|전부|모두|싹) ?)*(?:바꿔|바꾸|해|하자|고쳐|통일|변경|수정)(?: ?(?:해|하자|자|줘|주세요|봐|놔|기|야지|요))*[.!~?…ㅋㅎㅠㅜ ]*$| (?:이|가|게) (?:더 )?(?:자연스|나을|좋을|나아).*$)/;
/** 뒷말이 없애라는 말뿐인가. */
const REMOVE = /^(?:제거|삭제|빼|없애|지워|지우)(?:기|자|줘|는|고|도|버려|해|하자|함|할|하기|주세요|게|것|거|좋을|나을|듯|될| )*[.!~?…ㅋㅎㅠㅜ]*$/;
/** 뒷말이 글자 그대로가 아니라 설명인가. */
const LOOSE = /보다는|느낌|식으로|방향|논리|[~～∼]|등등/;
const unquote = (s: string) => s.trim().replace(/^["'“”‘’「」『』`]{1,3}|["'“”‘’「」『』`]{1,3}$/g, "").trim();

/** 화살표(-> → =>)로 나눈 두 말. 화살표가 하나가 아니면 null. */
function splitArrow(line: string): [string, string] | null {
  const found = [...line.matchAll(/->|→|=>/g)];
  if (found.length !== 1) return null;
  const m = found[0]!;
  let a = m.index;
  if (m[0] === "->") while (a > 0 && line[a - 1] === "-") a--;
  if (line[a - 1] === "<") return null; // '<->' 는 바꾸라는 말이 아니다
  return [line.slice(0, a), line.slice(m.index + m[0].length)];
}

/** 대표 글의 한 줄을 바꾸기로 읽는다. 바꾸기가 아니면(화살표 둘 이상, 설명) null. 앞말이 자료에 있는지는 보지 않는다. */
export function parseSwap(line: string): Omit<Swap, "start" | "end"> | null {
  if (line.length > SWAP_LINE_MAX) return null;
  let t = line.normalize("NFC").replace(/\s+/g, " ").trim();
  const p = PAGE.exec(t);
  let page: number | null = null;
  if (p && !/^(?:-|→|=)/.test(t.slice(p[0].length))) { page = Number(p[1]); t = t.slice(p[0].length); }
  t = t.replace(BULLET, "");
  const parts = splitArrow(t);
  if (!parts) return null;
  const gone = unquote(parts[0]), all = /(?:^| )(?:다|전부|모두|싹)(?: |$)/.test(parts[1]);
  let keep = unquote(parts[1].replace(TAIL, ""));
  if (letters(gone) < 2) return null;
  if (REMOVE.test(keep)) return { gone, keep: null, all, page };
  if (!letters(keep) || LOOSE.test(keep)) return null;
  // 말 끝에 붙인 마침표는 바꿀 글이 아니다('우는 -> 노래하는.')
  if (/[^.]\.$/.test(keep) && !gone.endsWith(".")) keep = keep.slice(0, -1);
  return { gone, keep, all, page };
}
/** 대표 글 속의 바꾸기들. 앞말이 대표가 보던 자료(seen)에 실제로 있을 때만이다. */
export function findSwaps(body: string, seen: Doc): Swap[] {
  const out: Swap[] = [];
  for (const { start, end } of lineRanges(body)) {
    const s = parseSwap(body.slice(start, end));
    if (s && findWord(seen, s.gone, { boundary: true }).length) out.push({ ...s, start, end });
  }
  return out;
}

const NOTE_TITLE = /^(?:바꾼 내용|바뀐 내용|변경 내용|변경 사항|바꾼 곳|전후 비교|고친 내용)/;
/** 바꾸기를 셀 때 보지 않는 줄: 화살표가 있는 줄, '바꾼 내용' 같은 제목과 그 아래(다음 제목 앞까지). */
function noteRanges(text: string): Range[] {
  const out: Range[] = [];
  let log = false;
  for (const line of lineRanges(text)) for (const { start, end } of softLines(text, line)) {
    const raw = text.slice(start, Math.min(end, start + 300));
    const heading = raw.trimStart().startsWith(HEAD_MARK) || /^\s*#+\s/.test(raw);
    const title = cleanText(raw).replace(/^[\s#*[【<]+/, "").replace(/^\d{1,2}[.)]\s*/, "");
    // 문장('변경 내용을 저장합니다')이 아니라 제목일 때만 그 아래를 뺀다.
    const isLog = NOTE_TITLE.test(title) && letters(title) <= 14 && !/[다요][.!?]?\s*$/.test(title);
    if (isLog) log = true; else if (heading) log = false;
    if (log || /->|→|=>/.test(text.slice(start, end))) out.push({ start, end });
  }
  return out;
}
function softLines(text: string, line: Range): Range[] {
  const out: Range[] = [];
  let from = line.start;
  // 줄만 잘라서 찾는다. 글 전체에서 찾으면 <br> 이 없는 긴 글에서 줄 수만큼 끝까지 훑는다.
  for (const part of text.slice(line.start, line.end).split(SOFT_BREAK)) { out.push({ start: from, end: from + part.length }); from += part.length + 1; }
  return out;
}

const WORD = /[\p{L}\p{N}]/u;
/** 낱말의 자리들(원문 자리). boundary: 바로 앞이 글자면 다른 낱말로 본다('채우는'의 '우는'). notes: 설명 줄도 본다. */
export function findWord(doc: Doc, word: string, opts: { boundary?: boolean; notes?: boolean } = {}): Range[] {
  const w = fold(word).t, { t } = doc.folded, out: Range[] = [];
  if (!w) return out;
  const skip = opts.notes ? [] : doc.notes();
  let k = 0;
  for (let at = t.indexOf(w); at >= 0; at = t.indexOf(w, at + w.length)) {
    const r = rangeOf(doc.folded, at, at + w.length);
    if (opts.boundary && WORD.test(w[0]!) && r.start > 0 && WORD.test(doc.text[r.start - 1]!)) continue;
    while (k < skip.length && skip[k]!.end <= r.start) k++;
    if (k < skip.length && skip[k]!.start <= r.start) continue;
    out.push(r);
  }
  return out;
}

/**
 * 때 차례로 놓인 바꾸기들을 서로 맞춘다. 나중 것의 앞말이 먼젓것의 뒷말이면(A→B 뒤에 B→C, 거꾸로 돌리는 B→A) 먼젓것을 내린다(null).
 * 앞말이 같은 바꾸기가 다시 와도(A→B 뒤에 A→C) 먼젓것을 내린다. 먼젓것의 뒷말 일부만 바꾸면 그 뒷말을 새 말로 고쳐 견준다.
 */
export function settleSwaps<T extends Pick<Swap, "gone" | "keep">>(list: readonly T[]): (T | null)[] {
  const out: (T | null)[] = [...list], same = (a: string, b: string) => fold(a).t === fold(b).t;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = out[i], b = list[j]!;
    if (!a) break;
    if (same(a.gone, b.gone) || (a.keep !== null && same(a.keep, b.gone))) out[i] = null;
    else if (a.keep !== null) { const keep = applySwap(a.keep, b); if (keep !== a.keep) out[i] = letters(keep) ? { ...a, keep } : null; }
  }
  return out;
}

/** 글에 바꾸기 하나를 덮는다. 이미 뒷말인 곳('손님을 → 단골 손님을'의 '단골 손님을')은 건드리지 않는다. */
export function applySwap(text: string, swap: Pick<Swap, "gone" | "keep">): string {
  const doc: Doc = { text, folded: fold(text), notes: () => [] };
  const already = swap.keep && inside(swap.keep, swap.gone) ? findWord(doc, swap.keep) : [];
  let out = "", from = 0;
  for (const r of findWord(doc, swap.gone, { boundary: true })) {
    if (already.some(k => k.start <= r.start && r.end <= k.end)) continue;
    out += text.slice(from, r.start) + (swap.keep ?? ""); from = r.end;
  }
  return out + text.slice(from);
}
const inside = (long: string, short: string) => fold(long).t.includes(fold(short).t);

/** ok 통과 · left 앞말이 남음(돌려보냄) · lost 앞말도 뒷말도 없음(돌려보냄) · few 거의 다 바꿈(알리기만) */
export interface SwapResult { verdict: "ok" | "left" | "lost" | "few"; left: number; sample: string | null }
/** 바꾸기 판정. before 는 대표가 보던 자료(없으면 null). */
export function judgeSwap(swap: Pick<Swap, "gone" | "keep" | "all" | "page">, before: Doc | null, result: Doc): SwapResult {
  const kept = swap.keep === null || findWord(result, swap.keep, { notes: true }).length > 0;
  if (swap.keep !== null && inside(swap.keep, swap.gone)) return { verdict: kept ? "ok" : "lost", left: 0, sample: null };
  const left = findWord(result, swap.gone, { boundary: true });
  if (!left.length) return { verdict: kept ? "ok" : "lost", left: 0, sample: null };
  const r = left[0]!, was = before ? findWord(before, swap.gone, { boundary: true }).length : 0;
  // '다 바꿔'인데 하나만 남았거나, 쪽을 짚은 바꾸기인데 전보다 줄었으면(다른 쪽의 같은 말) 알리기만 한다.
  const few = (swap.all && left.length === 1 && was >= 3) || (swap.page !== null && kept && left.length < was);
  return { verdict: few ? "few" : "left", left: left.length, sample: shown(result.text.slice(Math.max(0, r.start - 12), r.end + 12)) };
}

// ---- 전문 견주기 ----

/** 대표에게도 보이는 글 모양: 안 보이는 글자를 빼고 빈칸을 하나로. */
const shown = (s: string) => cleanText(s.toWellFormed()).replace(/[\s\ufffd]+/g, " ").trim();
/** 지금 글의 지문. 띄어쓰기·따옴표 모양만 바뀐 것은 같은 지문이다. */
export const fingerprint = (now: string | null): string => createHash("sha256").update(fold(now ?? "").t).digest("hex").slice(0, 32);

/** 대표 말로 풀린 곳(keep_waivers). 낀 문장은 start 와 end 가 둘 다 앞 조각의 끝 자리다. */
export interface Waiver { start: number; end: number; nowHash: string }
export interface CompareOptions {
  /** 전문 뒤에 온 바꾸기(때 차례). */
  swaps?: readonly Pick<Swap, "gone" | "keep">[];
  /** 전문 뒤에 대표가 짚어 말한 쪽. */
  pages?: ReadonlySet<number>;
  waivers?: readonly Waiver[];
  /** 대표가 전에 쓴 글들(fold 한 것을 줄바꿈으로 이은 글). 여기 있는 문장은 낀 문장이 아니다. */
  known?: string;
}
/** 빠지거나 바뀐 문장. now 가 null 이면 빠졌다. soft 는 막지 않고 PM 에게 보일 곳이고 까닭이 because 다. direction 은 바로 뒤 괄호 지시의 자리. */
export interface Diff extends Range {
  n: number; page: number | null; was: string; now: string | null; nowHash: string;
  soft: boolean; because: null | "paren" | "page" | "pointed" | "swap"; direction: Range | null; waived: boolean;
}
/** 대표 글에 없던 문장. n 은 앞 조각의 번호(kt_…:+n), start 와 end 는 앞 조각의 끝 자리. */
export interface Added extends Range { n: number; page: number | null; now: string; nowHash: string; waived: boolean }
export interface Compared {
  /** 막는 데 쓰는 문장 수와 그 가운데 맞은(또는 풀린) 수. */
  total: number; kept: number;
  /** 자료에서 대표 글이 차지하는 몫. */
  share: number;
  /** 띄어쓰기만 다른 곳. */
  spacing: number;
  diffs: Diff[]; added: Added[];
}

const ANCHOR_LETTERS = 8, GAP_MAX = 1500, PAIR_MAX = 60, ADD_SHARE = 0.25;
interface Match { unit: Unit; at: number; len: number }

interface Plan { unit: Unit; wants: string[]; swapped: boolean }
/** 조각마다 찾을 글. 바꾸기에 걸린 문장은 새 글을 먼저, 없으면 옛 글을 찾는다. */
function plan(body: string, us: readonly Unit[], swaps: CompareOptions["swaps"] = []): Plan[] {
  const out: Plan[] = [];
  for (const unit of us) {
    if (unit.why === "paren" || unit.why === "head") continue;
    const was = body.slice(unit.start, unit.end), f = fold(was).t;
    if (!f) continue;
    let text = was;
    for (const s of swaps) text = applySwap(text, s);
    const now = text === was ? f : fold(text).t;
    out.push(now === f ? { unit, wants: [f], swapped: false } : { unit, wants: now ? [now, f] : [f], swapped: true });
  }
  return out;
}

/** 자리가 차례대로 늘어나는 맞은 문장들(가장 많이 잇는 길). 짧은 문장은 우연히 맞으니 넣지 않는다. */
function anchorsOf(plans: readonly Plan[], found: readonly (string | null)[], R: string): Match[] {
  interface Node { unit: Unit; at: number; len: number; prev: Node | null }
  const tails: Node[] = [];
  plans.forEach((p, i) => {
    const f = found[i];
    if (!f || f.length < ANCHOR_LETTERS) return;
    const places: number[] = [];
    for (let at = R.indexOf(f); at >= 0 && places.length < 8; at = R.indexOf(f, at + f.length)) places.push(at);
    for (const at of places.reverse()) {
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid]!.at < at) lo = mid + 1; else hi = mid; }
      tails[lo] = { unit: p.unit, at, len: f.length, prev: lo ? tails[lo - 1]! : null };
    }
  });
  const out: Match[] = [];
  for (let node: Node | null = tails.at(-1) ?? null; node; node = node.prev) out.push(node);
  out.reverse();
  let end = 0;
  return out.filter(m => m.at >= end && ((end = m.at + m.len), true));
}

/** 두 글자씩 끊은 모음. 비슷한 글을 짝지을 때 쓴다. */
function pairsOf(f: string): Set<string> {
  const out = new Set<string>(), n = Math.min(f.length, 500);
  for (let i = 0; i + 1 < n; i++) out.add(f.slice(i, i + 2));
  return out;
}
function likeness(a: Set<string>, b: Set<string>): number {
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  if (!small.size) return 0;
  let n = 0;
  for (const x of small) if (big.has(x)) n++;
  return n / small.size;
}

/** 한 문장을 고쳐 쓴 것으로 볼 만큼 비슷한가. 빠진 문장의 자리에 든 딴 말('만드는 중')을 바뀐 문장으로 보지 않게 한다. */
export const alike = (was: string, now: string): boolean => likeness(pairsOf(fold(was).t), pairsOf(fold(now).t)) >= 0.5;

interface Scrap { text: string; f: string; pairs: Set<string>; used: boolean }
/** 맞은 문장 사이의 글을 문장으로. <br> 로 줄만 나눈 문장은 잇고, 문장이 끝난 뒤의 <br> 은 줄바꿈으로 본다. */
function scraps(raw: string): Scrap[] {
  const t = raw.replace(/[\s\u2060]+/g, gap => /[\n\r]/.test(gap) ? "\n" : gap.includes(SOFT_BREAK) ? SOFT_BREAK : " ")
    .replace(/(?<=[다요까죠.?!:。])\v/g, "\n").replaceAll(SOFT_BREAK, " ");
  const out: Scrap[] = [];
  for (const p of pieces(t)) {
    const text = shown(t.slice(p.start, p.end)).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
    if (letters(text) < 2) continue;
    const f = fold(text).t;
    out.push({ text, f, pairs: pairsOf(f), used: false });
  }
  return out;
}
/** '다·요·까·죠'로 끝나는 문장인가. 부호가 없으면 '수요'·'필요' 같은 이름씨는 뺀다. */
// 메시지·결재 번호를 댄 줄('대표 답 #d_…')은 근거를 적은 주석이지 결과 글이 아니다.
const isStatement = (s: string) => letters(s) >= 12 && !/#(?:msg|d)_[A-Za-z0-9]{6}/.test(s) && (/[다요까죠][.?!。]+["'”’)]*$/.test(s) || (/[다요까죠]$/.test(s) && !/(?:수요|필요|주요|개요|중요|소요|강요)$/.test(s)));

/** 전문과 자료를 견준다. 순서가 바뀐 것은 다른 것으로 치지 않는다. */
export function compareFull(body: string, us: readonly Unit[], doc: Doc, opts: CompareOptions = {}): Compared {
  const R = doc.folded.t, plans = plan(body, us, opts.swaps);
  const found = plans.map(p => p.wants.find(w => R.includes(w)) ?? null);
  const anchors = anchorsOf(plans, found, R);
  const waived = (start: number, end: number, nowHash: string) => !!opts.waivers?.some(w => w.start === start && w.end === end && w.nowHash === nowHash);

  let total = 0, kept = 0, chars = 0, spacing = 0;
  const lost: { p: Plan; now: string[]; pairs: Set<string> }[] = [];
  const at = new Map(anchors.map(m => [m.unit.n, m.at]));
  plans.forEach((p, i) => {
    const f = found[i], hard = p.unit.why === null && !p.unit.soft && !p.swapped && !(p.unit.page !== null && opts.pages?.has(p.unit.page));
    if (hard) total++;
    if (f) {
      chars += f.length; if (hard) kept++;
      if (f === p.wants.at(-1) && isSentence(p.unit)) spacing += spaceDiffs(body.slice(p.unit.start, p.unit.end), doc, at.get(p.unit.n) ?? R.indexOf(f), f.length);
    } else if (isSentence(p.unit)) lost.push({ p, now: [], pairs: pairsOf(p.wants[0]!) });
  });
  const share = R.length ? Math.min(1, chars / R.length) : 0;

  const bodyText = fold(body).t, known = opts.known ?? "", added: Added[] = [], seen = new Set<string>();
  const isOwners = (f: string) => { const x = f.replace(/[.?!。]+$/, ""); return bodyText.includes(x) || known.includes(x); };
  let next = 0; // lost 에서 아직 보지 않은 첫 문장
  for (let k = 0; k <= anchors.length; k++) {
    const a = anchors[k - 1], b = anchors[k], mine: typeof lost = [];
    while (next < lost.length && (!b || lost[next]!.p.unit.n < b.unit.n)) mine.push(lost[next++]!);
    if (!mine.length && (!a || !b || share < ADD_SHARE)) continue;
    const from = a ? a.at + a.len : 0, to = b ? b.at : R.length;
    if (to <= from) continue;
    const between = !!a && !!b && to - from <= GAP_MAX;
    const cut = (x: number, y: number) => { const r = rangeOf(doc.folded, x, y); return scraps(doc.text.slice(r.start, r.end)); };
    // 한쪽이 트였거나 사이가 멀면 맞은 문장 가까운 곳만 보고, 비슷한 글만 짝짓는다.
    const list = to - from <= GAP_MAX ? cut(from, to) : [...(a || !b ? cut(from, from + GAP_MAX) : []), ...(b || !a ? cut(to - GAP_MAX, to) : [])];
    const open = mine.slice(0, PAIR_MAX);
    for (const s of list) {
      if (!open.length || s.f.length < 4) continue;
      let best: (typeof open)[number] | null = null, top = 0.5;
      for (const m of open) { const v = likeness(s.pairs, m.pairs); if (v > top || (v === top && !best)) { best = m; top = v; } }
      if (best) { best.now.push(s.text); s.used = true; }
    }
    if (between) {
      const spare = list.filter(s => !s.used && letters(s.text) >= 8 && !isOwners(s.f));
      for (const m of open) if (!m.now.length && spare.length) { const s = spare.shift()!; s.used = true; m.now.push(s.text); }
    }
    if (!between || share < ADD_SHARE || to - from < 12) continue;
    for (const s of list) {
      if (s.used || !isStatement(s.text) || isOwners(s.f) || seen.has(s.f)) continue;
      seen.add(s.f);
      const end = a.unit.end, nowHash = fingerprint(s.text);
      added.push({ n: a.unit.n, start: end, end, page: a.unit.page, now: s.text, nowHash, waived: waived(end, end, nowHash) });
    }
  }

  const byN = new Map(us.map(u => [u.n, u]));
  const diffs = lost.map(({ p: { unit, swapped }, now }): Diff => {
    const text = now.length ? now.join(" ") : null, nowHash = fingerprint(text), pointed = unit.page !== null && !!opts.pages?.has(unit.page);
    const because = swapped ? "swap" : unit.why === "before" ? "paren" : unit.soft ? "page" : pointed ? "pointed" : null;
    const after = byN.get(unit.n + 1);
    const d: Diff = { n: unit.n, start: unit.start, end: unit.end, page: unit.page, was: shown(body.slice(unit.start, unit.end)), now: text, nowHash, soft: because !== null, because,
      direction: unit.why === "before" && after?.why === "paren" ? { start: after.start, end: after.end } : null, waived: waived(unit.start, unit.end, nowHash) };
    if (d.waived && !d.soft) kept++;
    return d;
  });
  return { total, kept, share, spacing, diffs, added };
}

/** 맞은 문장에서 띄어쓰기가 다른 곳의 수. 자료의 줄바꿈은 화면 모양이라 세지 않는다. */
function spaceDiffs(was: string, doc: Doc, at: number, len: number): number {
  const w = fold(was), d = doc.folded;
  if (w.t.length !== len) return 0;
  let n = 0;
  for (let i = 1; i < len; i++) {
    const a = w.start[i]! > w.end[i - 1]! && /\s/.test(was.slice(w.end[i - 1]!, w.start[i]!));
    const gap = d.start[at + i]! > d.end[at + i - 1]! ? doc.text.slice(d.end[at + i - 1]!, d.start[at + i]!) : "";
    if (a !== /\s/.test(gap) && !/[\n\r\v]/.test(gap)) n++;
  }
  return n;
}

// ---- 판정 ----

/**
 * pass 통과 · return 돌려보냄(return 의 곳들) · retire 통과한 뒤 많이 바뀜(전문을 off 로 내림).
 * clean 이면 막을 다른 곳이 없다(passed_at 을 적는다). tell 은 막지 않고 PM 에게 보일 곳, extra 는 다시 묻지 않고 카드에 한 줄로 보일 낀 문장,
 * many 는 설명이 섞인 자료로 보고 수만 알릴 낀 문장 수.
 */
export interface FullVerdict { verdict: "pass" | "return" | "retire"; clean: boolean; missing: Diff[]; ask: Added[]; tell: Diff[]; extra: Added[]; many: number }
const ADDED_ASK_MAX = 10;
/** passed: 전에 한 번 통과한 전문인가. asked: 이 지시에서 낀 문장을 이미 되물었는가. */
export function judgeFull(c: Compared, state: { passed: boolean; asked: boolean }): FullVerdict {
  const open = c.diffs.filter(d => !d.waived), hard = open.filter(d => !d.soft), soft = open.filter(d => d.soft);
  // 나눗셈의 끝자리에 흔들리지 않게 곱해서 견준다(90%·80% 는 위쪽에 든다).
  const atLeast = (percent: number) => c.kept * 100 >= c.total * percent;
  if (state.passed && hard.length && !atLeast(80)) return { verdict: "retire", clean: false, missing: [], ask: [], tell: open, extra: [], many: 0 };
  const block = hard.length > 0 && (!state.passed || atLeast(90));
  const added = c.added.filter(a => !a.waived), many = added.length > ADDED_ASK_MAX ? added.length : 0;
  const ask = many || state.asked ? [] : added;
  return {
    verdict: block || ask.length ? "return" : "pass", clean: !hard.length, missing: block ? hard : [], ask,
    tell: block ? soft : open, extra: !many && state.asked ? added : [], many,
  };
}

const FEW_LETTERS = 200, COVER = 0.5;
export interface Candidate<T> { file: T; extracted: Extracted | null; doc: Doc | null }
/** 자료 하나를 견줄 거리로. 글자를 뽑지 못하는 자료(pptx·pdf·그림)는 null 을 준다. */
export const candidate = <T>(file: T, extracted: Extracted | null): Candidate<T> => ({ file, extracted, doc: extracted && prepare(extracted.text) });

/**
 * 어느 자료와 견줄까: 지킬 문장의 50% 이상이 든 것 가운데 대표 글이 차지하는 몫이 가장 큰 것. 없으면 못 견준 까닭.
 * 글자가 200개 미만인 자료도 지킬 문장이 다 보이면(짧은 메일·게시물) 견준다. cover 는 절반 대신 쓸 몫이다(0 이면 한 문장이라도 있으면 된다).
 */
export function chooseFile<T>(body: string, us: readonly Unit[], files: readonly Candidate<T>[], opts: Pick<CompareOptions, "swaps" | "pages"> & { cover?: number } = {}):
  { file: T; doc: Doc } | { reason: Exclude<TextNotComparedReason, "old_tools"> } {
  if (!files.length) return { reason: "no_file" };
  const plans = plan(body, us, opts.swaps).filter(p => isSentence(p.unit)), hard = plans.filter(p => !p.unit.soft && !(p.unit.page !== null && opts.pages?.has(p.unit.page)));
  let best: { file: T; doc: Doc; share: number } | null = null, few = false;
  for (const { file, extracted, doc } of files) {
    if (!extracted || !doc) { few = true; continue; }
    const n = letters(extracted.text), R = doc.folded.t;
    if (extracted.scriptLetters > n) { few = true; continue; }
    const hit = new Set(plans.filter(p => p.wants.some(w => R.includes(w))));
    const cover = Math.max(plans.length ? hit.size / plans.length : 0, hard.length ? hard.filter(p => hit.has(p)).length / hard.length : 0);
    if (!hit.size || cover < (opts.cover ?? COVER)) { if (n < FEW_LETTERS) few = true; continue; }
    const share = [...hit].reduce((sum, p) => sum + p.wants[0]!.length, 0) / Math.max(1, R.length);
    if (!best || share > best.share) best = { file, doc, share };
  }
  return best ? { file: best.file, doc: best.doc } : { reason: few ? "few_letters" : "other_text" };
}

// ---- 대표 말로 풀기 ----

export const OWNER_WORDS_MIN = 12;
/** 근거로 찾아볼 대표 말. button 은 단추 글(고른 답). 프로젝트 목표·비서 메모는 넣지 않는다. */
export interface Said { id: string; kind: "message" | "decision_note"; body: string; at: string; button?: boolean }
/** short 12자보다 짧음 · missing 대표 글에 없음 · button 단추 글 · place 전문보다 앞서 한 말이거나 다른 쪽의 지시. */
export type OwnerWords = { ok: true; said: Said; quote: Range } | { ok: false; why: "short" | "missing" | "button" | "place" };
/**
 * 대표 말(quote)로 조각 n 의 다른 곳을 풀 수 있는가. keep.said 는 전문이 든 대표 글이고 others 는 그 밖의 대표 글.
 * 낀 문장은 n 에 앞 조각의 번호를 준다.
 */
export function checkOwnerWords(quote: string, n: number, keep: { said: Said; units: readonly Unit[] }, others: readonly Said[]): OwnerWords {
  if (letters(quote) < OWNER_WORDS_MIN) return { ok: false, why: "short" };
  const { said, units: us } = keep, target = us.find(u => u.n === n);
  let why: "missing" | "button" | "place" = "missing";
  for (const q of quotePlaces(said.body, quote)) {
    why = "place";
    const order = us.find(u => (u.why === "paren" || u.why === "order") && u.start <= q.start && q.end <= u.end);
    if (order && target && nearby(us, order, target)) return { ok: true, said, quote: q };
  }
  const after = Date.parse(said.at);
  for (const o of others) {
    if (o.id === said.id && o.kind === said.kind) continue;
    const q = quotePlaces(o.body, quote)[0];
    if (!q) continue;
    if (o.button) { if (why === "missing") why = "button"; continue; }
    if (Date.parse(o.at) > after) return { ok: true, said: o, quote: q };
    why = "place";
  }
  return { ok: false, why };
}
/** 같은 쪽인가. 쪽이 없는 글이면 바로 앞뒤 문장인가(사이에 다른 문장이 없음). */
function nearby(us: readonly Unit[], order: Unit, target: Unit): boolean {
  if (order.page !== null || target.page !== null) return order.page === target.page;
  const [a, b] = order.n < target.n ? [order.n, target.n] : [target.n, order.n];
  return !us.some(u => u.n > a && u.n < b && isSentence(u));
}
