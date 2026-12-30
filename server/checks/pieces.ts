// 0.3.5 자동 검사: 대표 글을 조각으로 나누고, 항목이 덮지 않은 말을 찾는다. 글자를 맞춰 견주는 fold 도 여기 있다(owner-text.ts 가 함께 쓴다).
// DB·네트워크·서버 상태를 모르는 순수 함수만 둔다. 자리는 모두 받은 글의 UTF-16 자리다(조합형 한글·그림문자·CRLF 가 섞여도).
// 정규식은 이상한 글(빈칸·괄호·줄표 수만 개)에서도 글 길이에 비례해 끝나야 한다: 빈칸 되풀이 앞에는 (?<!\s) 를 두거나 빈칸을 먼저 하나로 줄인다.
import { normalizeQuote } from "../delivery-text.ts";
import { cleanText } from "../text.ts";

export interface Range { start: number; end: number }

/** 두 자리가 겹치는 길이. */
const shared = (a: Range, b: Range): number => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
/** 두 자리가 같은 일을 가리키는가(0.5.1): 겹치는 길이가 짧은 쪽의 절반 이상. 한두 글자 물린 이웃 말은 다른 일이다. */
export const sameTask = (a: Range, b: Range): boolean => shared(a, b) > 0 && shared(a, b) * 2 >= Math.min(a.end - a.start, b.end - b.start);
/** part 가 whole 의 절반 이상을 덮는가(0.5.1). 일 안의 짧은 군말만 짚은 것이면 아니다. */
export const mostlyCovers = (part: Range, whole: Range): boolean => shared(part, whole) * 2 >= whole.end - whole.start;

/** 글자 하나하나가 원문의 어디서 왔는지 아는 글. t 의 i 번째 글자는 원문 start[i] 에서 시작해 end[i] 앞에서 끝난다. */
export interface Mapped { src: string; t: string; start: Uint32Array; end: Uint32Array }

// 자모를 풀어 쓴 한글(맥 파일 이름 등)과 결합 부호를 한 덩어리로 묶는다.
const CLUSTER = /(?:[\u1100-\u1112][\u1161-\u1175][\u11a8-\u11c2]?|[가-힣][\u11a8-\u11c2]?|[^])\p{M}*/gu;

export interface Composed { t: string; start: Uint32Array | null; end: Uint32Array | null }
/** 유니코드 모양(NFC)을 맞춘 글. 이미 맞은 글(거의 모든 글)은 자리 표를 만들지 않는다. */
export function compose(s: string): Composed {
  if (s.normalize("NFC") === s) return { t: s, start: null, end: null };
  const parts: string[] = [], start: number[] = [], end: number[] = [];
  for (const m of s.matchAll(CLUSTER)) {
    const c = m[0].length === 1 ? m[0] : m[0].normalize("NFC");
    parts.push(c);
    // 모양이 그대로인 덩어리(그림문자 등)는 글자마다 제자리를, 바뀐 덩어리는 덩어리 전체를 가리킨다.
    const same = c === m[0];
    for (let k = 0; k < c.length; k++) { start.push(same ? m.index + k : m.index); end.push(same ? m.index + k + 1 : m.index + m[0].length); }
  }
  return { t: parts.join(""), start: Uint32Array.from(start), end: Uint32Array.from(end) };
}
/** compose 한 글의 [a, b) 를 원문 자리로. */
export const back = (c: Composed, a: number, b: number): Range => c.start ? { start: c.start[a]!, end: b > a ? c.end![b - 1]! : c.start[a]! } : { start: a, end: b };

const DROP = "", SPACE = " ";
const shapes = new Map<number, string>();
/** 한글·영문·숫자가 아닌 글자 하나를 맞춘 모양. 안 보이는 글자는 "", 빈칸은 " ". */
function shapeOf(code: number): string {
  let v = shapes.get(code);
  if (v !== undefined) return v;
  const raw = String.fromCodePoint(code), clean = cleanText(raw);
  if (clean === "" || code === 0x200d) v = DROP;
  else if (/\s/.test(clean)) v = SPACE;
  else if (/[“”„‟″«»]/.test(raw)) v = '"';
  else if (/[‘’‚‛′`]/.test(raw)) v = "'";
  else if (/[‐-―−]/.test(raw)) v = "-";
  else if (raw === "…" || raw === "⋯") v = "...";
  else if (raw === "‥") v = "..";
  else v = raw;
  if (shapes.size < 20_000) shapes.set(code, v);
  return v;
}
const plain = (c: number) => (c >= 0xac00 && c <= 0xd7a3) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a);
const utf16 = new TextDecoder("utf-16le", { ignoreBOM: true });

function mapText(src: string, spaces: "drop" | "one"): Mapped {
  const c = compose(src), t = c.t, n = t.length;
  let cap = n + 16, out = new Uint16Array(cap), start = new Uint32Array(cap), end = new Uint32Array(cap), len = 0;
  const put = (code: number, a: number, b: number) => {
    if (len === cap) {
      cap = cap * 2;
      const o = new Uint16Array(cap), s = new Uint32Array(cap), e = new Uint32Array(cap);
      o.set(out); s.set(start); e.set(end); out = o; start = s; end = e;
    }
    out[len] = code; start[len] = c.start ? c.start[a]! : a; end[len] = c.end ? c.end[b - 1]! : b; len++;
  };
  for (let i = 0; i < n; i++) {
    const code = t.charCodeAt(i);
    if (plain(code)) { put(code, i, i + 1); continue; }
    // 굵게 표시(**·__)는 글이 아니라 꾸밈이다. 대표 글이든 결과든 똑같이 뺀다.
    if (spaces === "drop" && (code === 0x2a || code === 0x5f) && t.charCodeAt(i + 1) === code) {
      while (t.charCodeAt(i + 1) === code) i++;
      continue;
    }
    const point = t.codePointAt(i)!, wide = point > 0xffff ? 2 : 1, shape = shapeOf(point);
    if (shape === SPACE) {
      if (spaces === "one" && len > 0) {
        if (out[len - 1] === 0x20) end[len - 1] = c.end ? c.end[i]! : i + 1; else put(0x20, i, i + 1);
      }
    } else if (wide === 2) {
      if (shape !== DROP) { put(code, i, i + 1); put(t.charCodeAt(i + 1), i + 1, i + 2); }
      i++;
    } else for (let k = 0; k < shape.length; k++) put(shape.charCodeAt(k), i, i + 1);
  }
  return { src, t: utf16.decode(out.subarray(0, len)), start: start.slice(0, len), end: end.slice(0, len) };
}

/** 견주기용 글: 유니코드 모양·따옴표·줄표·말줄임표를 맞추고 공백·안 보이는 글자·굵게 표시를 뺀다. */
export const fold = (s: string): Mapped => mapText(s, "drop");
/** fold 한 글의 [a, b) 를 원문 자리로. */
export const rangeOf = (f: Mapped, a: number, b: number): Range => ({ start: f.start[a]!, end: f.end[b - 1]! });

const LETTER = /[\p{L}\p{N}]/u;
/** 글자 수(낱자와 숫자만). 부호·공백·그림문자는 세지 않는다. */
export function letters(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (plain(c)) { n++; continue; }
    if (c < 0x80) continue;
    const point = s.codePointAt(i)!;
    if (point > 0xffff) i++;
    // 풀어 쓴 한글의 가운뎃소리·끝소리는 앞 글자에 딸린 것이다.
    if (point >= 0x1161 && point <= 0x11ff) continue;
    if (LETTER.test(String.fromCodePoint(point))) n++;
  }
  return n;
}

const LINE_END = /\r\n|[\n\r\u0085\u2028\u2029]/g;
/** 줄마다의 자리. 줄바꿈 글자(CRLF 의 CR 도)는 넣지 않는다. */
export function lineRanges(t: string): Range[] {
  const out: Range[] = [];
  let from = 0;
  for (const m of t.matchAll(LINE_END)) { out.push({ start: from, end: m.index }); from = m.index + m[0].length; }
  out.push({ start: from, end: t.length });
  return out;
}

/** 시키는 말투. */
const ASK = /(?:해\s?줘|해\s?봐|봐봐|하자|해라|하라고|하라니|하지\s?마|쓰지\s?마|빼|넣어|넣자|바꿔|바꾸|바꿀|올려|올리|내려|내리|고쳐|고치|지워|만들어|추가|제거|통일|합치|옮기|줄여|늘려|둬|확인|점검|조사해|알려|보여|정리|반영|해야|돼야|되야|있어야|말고|주세요|부탁|좋을\s?듯|될\s?듯|재밌을\s?듯|개선|수정|[가-힣]\s?줘|(?:켜|꺼)(?![가-힣]))/;
const URL_RE = /https?:\/\/\S+/g;
const NUMBER_ONLY = /^ ?\d{1,3}(?:-\d{1,3})? ?(?:쪽|장|페이지|번)? ?[.):：]? ?$/;
const bare = (s: string) => s.normalize("NFC").replace(URL_RE, " ").replace(/[ㄱ-ㅎㅏ-ㅣ]+/g, "").replace(/\s+/g, " ");

/** 시키는 말투가 있는가. */
export const hasAsk = (s: string): boolean => ASK.test(bare(s));
/** 답을 기다리는 말인가: 시키는 말투이거나 물음이다. 설명·불평·감탄은 PM 에게 보이기만 하고 완료를 막지 않는다. */
export const wantsAnswer = (s: string): boolean => hasAsk(s) || /[?？][\s)\]"'”’~ㅋㅎㅠㅜ]*$/.test(bare(s));
/** 뜻 없는 조각(링크·웃음·번호·짧은 감탄)인가. 짧아도 시키는 말투('빼'·'해줘')면 아니다. */
export function noise(s: string): boolean {
  const t = bare(s);
  return NUMBER_ONLY.test(t) || (letters(t) < 6 && !ASK.test(t));
}

const CONN = "(?:아\\s?)?(?:그리고|또한|추가로|그담에|그\\s?다음에?)";
// 이음말 앞은 앞말이 문장 끝처럼 끝날 때만 자른다. '사과 그리고 배'를 두 조각으로 나누지 않는다.
const CUT = new RegExp([
  "(?<=[.?!。？！][\"'”’)\\]]?)\\s+(?=\\S)",
  "(?<=[가-힣][.?!])(?=[가-힣])",
  `(?<=[다요죠줘자해지봐마려켜꿔둬네까돼빼써],?)\\s+(?=${CONN}(?:[\\s,]|$))`,
  "(?<!\\s)\\s+(?=아\\s?맞다)",
].join("|"), "g");

const LEAD = new RegExp(`^${CONN}(?=[\\s,])`);
/** 맨 앞의 이음말('아 그리고')과 앞뒤의 부호·빈칸을 뺀 자리. */
export function core(body: string, r: Range): Range {
  const edge = /[\s,.·!?…。！？~"'“”‘’()]/;
  let { start, end } = r;
  while (start < end && edge.test(body[start]!)) start++;
  const lead = LEAD.exec(body.slice(start, end));
  if (lead) { start += lead[0].length; while (start < end && edge.test(body[start]!)) start++; }
  while (end > start && edge.test(body[end - 1]!)) end--;
  return start < end ? { start, end } : r;
}
/** 거의 같은 자리인가(0.5.1): 이음말·부호·빈칸만 다르거나, 서로 8할 이상 덮고 다른 글자가 여섯보다 적다. 같은 일을 조금 다르게 인용한 것이다. */
export function nearlySame(body: string, a: Range, b: Range): boolean {
  const x = core(body, a), y = core(body, b), both = shared(x, y);
  if (x.start === y.start && x.end === y.end) return true;
  if (both * 5 < Math.max(x.end - x.start, y.end - y.start) * 4) return false;
  const count = (r: Range) => letters(body.slice(r.start, r.end)), mid = count({ start: Math.max(x.start, y.start), end: Math.min(x.end, y.end) });
  return count(x) + count(y) - 2 * mid < 6;
}

function cutPieces(t: string, lines: Range[]): Range[] {
  const out: Range[] = [];
  for (const { start, end } of lines) {
    const line = t.slice(start, end);
    let from = 0;
    const add = (a: number, b: number) => {
      const s = line.slice(a, b), trimmed = s.trim();
      if (trimmed) { const lead = s.length - s.trimStart().length; out.push({ start: start + a + lead, end: start + a + lead + trimmed.length }); }
    };
    for (const m of line.matchAll(CUT)) { add(from, m.index); from = m.index + m[0].length; }
    add(from, line.length);
  }
  return out;
}
/** 대표 글을 문장 조각으로: 줄, 문장 부호 뒤, 이음말('그리고'·'아 맞다') 앞에서 자른다. 뜻 없는 조각도 들어 있다. */
export function pieces(body: string): Range[] {
  const c = compose(body);
  return cutPieces(c.t, lineRanges(c.t)).map(r => back(c, r.start, r.end));
}
/** 뜻 있는 조각만. 둘 이상이면 PM 이 나눠야 하는 글이다. */
export const askPieces = (body: string): Range[] => pieces(body).filter(p => !noise(body.slice(p.start, p.end)));

const LEAD_ONLY = new RegExp(`^${CONN}(?=[\\s,]|$)`);
/** 나눈 일에서 남은 말이 무엇을 말하는가(0.5.1): 이음말을 빼고 네 글자부터('단추 색이랑'). 시키는 말투가 있으면 그 앞에 대상이 있을 때만이다('로고 키워 줘'. '바꿔 주세요'만 남은 것은 아니다). */
function leftover(s: string): boolean {
  const t = bare(s).trim().replace(LEAD_ONLY, ""), ask = ASK.exec(t);
  return ask ? letters(t.slice(0, ask.index)) >= 2 : letters(t) >= 4;
}

/** 덮이지 않은 말. lost 는 비서가 일로 나눴던 자리의 말이라 말투와 상관없이 답이 있어야 한다는 표시다. */
export interface Uncovered extends Range { lost?: true }
/**
 * 항목 자리에 덮이지 않은 말. 한 조각을 일부만 인용했으면 남은 글자가 6개 이상이고 시키는 말투나 물음일 때만 드러낸다(앞머리 감탄사 같은 자투리는 버린다).
 * drafted(0.5.1)는 PM 이 다시 나눠 물러난 비서의 일이 있던 자리다: 그 안에 남은 말('단추 색이랑')은 시키는 말투가 아니거나 짧아도 드러낸다(leftover). 말없이 사라지면 안 된다.
 */
export function uncovered(body: string, items: readonly Range[], drafted: readonly Range[] = []): Uncovered[] {
  const hit = new Uint8Array(body.length);
  for (const r of items) hit.fill(1, Math.max(0, r.start), Math.max(0, r.end));
  const out: Uncovered[] = [], enough = (r: Range) => letters(bare(body.slice(r.start, r.end))) >= 6;
  const lostIn = (r: Range) => drafted.map(d => tidy(body, Math.max(d.start, r.start), Math.max(d.start, r.start, Math.min(d.end, r.end)))).find(l => leftover(body.slice(l.start, l.end)));
  for (const p of askPieces(body)) {
    let from = -1;
    for (let i = p.start; i <= p.end; i++) {
      const open = i < p.end && !hit[i];
      if (open && from < 0) from = i;
      if (open || from < 0) continue;
      const whole = from === p.start && i === p.end;
      const r = whole ? p : tidy(body, from, i);
      const asks = wantsAnswer(body.slice(r.start, r.end)) && (whole || enough(r)), lost = asks ? undefined : lostIn(r);
      if (lost) out.push({ ...(whole ? r : lost), lost: true });
      else if (whole || asks) out.push(r);
      from = -1;
    }
  }
  return out;
}
/** 남은 말 앞뒤의 빈칸과 쉼표·마침표를 뗀다. */
function tidy(s: string, a: number, b: number): Range {
  while (a < b && /[\s,.·]/.test(s[a]!)) a++;
  while (b > a && /[\s,.·]/.test(s[b - 1]!)) b--;
  return { start: a, end: b };
}

/** 인용이 든 자리 모두(원문 자리). 인용은 normalizeQuote 로 맞추고, 원문도 빈칸을 하나로 줄여 찾는다. */
export function quotePlaces(body: string, quote: string): Range[] {
  const q = normalizeQuote(quote).normalize("NFC");
  if (!q) return [];
  const m = mapText(body, "one"), out: Range[] = [];
  // mapText 는 따옴표 모양도 맞추므로 인용도 같은 길로 보낸다.
  const w = mapText(q, "one").t.trim();
  if (!w) return [];
  for (let at = m.t.indexOf(w); at >= 0; at = m.t.indexOf(w, at + w.length)) out.push(rangeOf(m, at, at + w.length));
  return out;
}
/** 인용의 자리 하나. 두 곳 이상이면 아직 덮이지 않은 첫 자리, 모두 덮였으면 첫 자리. 없으면 null. */
export function findQuote(body: string, quote: string, covered: readonly Range[] = []): Range | null {
  const places = quotePlaces(body, quote);
  return places.find(p => !covered.some(c => c.start < p.end && p.start < c.end)) ?? places[0] ?? null;
}

/** 0.5.1: 띄어쓰기나 부호만 다르게 옮긴 인용의 자리. 낱자와 숫자만 견준다. 덮이지 않은 첫 자리, 없으면 첫 자리, 못 찾으면 null. */
export function findLoosely(body: string, quote: string, covered: readonly Range[] = []): Range | null {
  const only = (s: string) => {
    const f = fold(s), at: number[] = [];
    let t = "";
    for (let i = 0; i < f.t.length; i++) if (plain(f.t.charCodeAt(i)) || LETTER.test(f.t[i]!)) { t += f.t[i]; at.push(i); }
    return { f, t, at };
  };
  const q = only(quote).t, b = only(body), places: Range[] = [];
  if (!q) return null;
  for (let i = b.t.indexOf(q); i >= 0; i = b.t.indexOf(q, i + q.length)) places.push(rangeOf(b.f, b.at[i]!, b.at[i + q.length - 1]! + 1));
  return places.find(p => !covered.some(c => c.start < p.end && p.start < c.end)) ?? places[0] ?? null;
}

export interface Sentence extends Range { text: string }
/** 글을 문장으로 나눈다. 마침표가 숫자나 영문 사이에 있으면 끝이 아니다. */
export function sentencesOf(body: string): Sentence[] {
  const out: Sentence[] = [];
  let start = 0;
  const push = (end: number) => { if (body.slice(start, end).trim()) out.push({ start, end, text: body.slice(start, end) }); start = end; };
  for (const found of body.matchAll(/(?:[!?…。！？]|\.(?![A-Za-z0-9]))+|\n+/g)) push(found.index + found[0].length);
  push(body.length);
  return out;
}
