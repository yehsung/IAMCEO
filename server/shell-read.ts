// 0.4.0: 셸 명령을 낱말로 나눈다(permission-explain.ts 가 '무엇에 대한 승인인지'를 말하고, build-detect.ts 가 무거운 빌드인지 보는 데 쓴다).
//
// 셸을 다 흉내 내지는 않는다. 지키는 것은 하나다: 실행되는 것을 빠뜨리지 않거나, 빠뜨렸을 수 있으면 unsure 로 알린다.
// - 이은 명령(&& || ; | & 줄바꿈), 서브셸 ( ), 묶음 { }, 반복·조건, 명령 치환 $( )·` `·<( ) 안의 명령을 모두 꺼낸다.
// - 인용부호 안의 글은 명령으로 읽지 않는다(큰따옴표 안의 $( )·` ` 는 실행되므로 꺼낸다).
// - 변수·와일드카드가 든 낱말은 dyn·glob 로 표시한다. 무엇이 될지 모르므로 부르는 쪽이 이름·개수를 지어내지 않는다.

export interface Word {
  /** 인용부호를 벗긴 글. 변수·치환은 적힌 그대로($X, $(…)) 남는다. */
  text: string;
  /** 명령에 적힌 그대로. */
  src: string;
  /** 변수·명령 치환이 들어 무엇이 될지 모른다. */
  dyn: boolean;
  /** 인용하지 않은 와일드카드(* ? [ ] { , })가 있다. */
  glob: boolean;
  /** 따옴표나 역슬래시로 인용한 부분이 있다(예약어로 읽지 않는다). */
  quoted: boolean;
  /** 이 낱말 안에서 실행되는 명령 치환의 명령들. */
  inner: Command[];
}
export interface Redirect { op: string; target: Word }
export interface Command {
  words: Word[];
  redirects: Redirect[];
  /** 같은 파이프에서 앞에 있는 명령들. 파이프로 받는 것이 없으면 빈 배열. */
  upstream: Command[];
  /** 히어독·히어스트링으로 받는 글. */
  input: { text: string; dyn: boolean } | null;
  /** 되풀이문(while·until·for·select·repeat)의 조건이나 몸 안에 있다. */
  loop?: true;
}
/** in·out: 서브셸의 시작과 끝(안에서 한 cd 는 밖에 미치지 않는다). */
export type ShellItem = Command | "in" | "out";
export interface ShellRead { items: ShellItem[]; /** 다 읽지 못한 부분이 있거나 뜻이 바뀔 수 있는 문법(함수·별칭 등)이 있다. */ unsure: boolean;
  /** 인용하지 않은 자리에 보이지 않거나 빈칸처럼 보이는 글자가 있다: 읽기는 했지만 사람이 보는 명령과 다르다. */ odd: boolean }

/**
 * 눈에 보이지 않거나 보통 빈칸처럼 보이는 글자, 글 순서를 뒤집는 글자(줄바꿈·탭은 뺀다). 셸은 이 글자들을 낱말의 일부로 읽는다.
 * 그래서 화면에서는 `# 뒤가 주석` 처럼 보여도 셸은 그 뒤를 실행할 수 있다. 한글 채움 글자(U+3164 등)와 점자 빈칸(U+2800)도 든다.
 */
export const UNSEEN = String.raw`\u0000-\u0008\u000b-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200c\u200e\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufeff\uffa0`;
const ODD = new RegExp(`[${UNSEEN}]`);
/** 셸이 낱말을 끊는 빈칸. 줄 끝의 CR(CRLF 로 적힌 글)만 함께 넘긴다. */
const blank = (s: string, i: number) => s[i] === " " || s[i] === "\t" || s[i] === "\r" && s[i + 1] === "\n";
/** zsh 는 소문자 path 로도 PATH 를 바꾼다. for path in … 도 그렇다. */
const PATH_NAME = /^(?:PATH|path|fpath|FPATH)$/;

const MAX_DEPTH = 12;
const OPENING = new Set(["if", "while", "until", "for", "select", "case", "repeat", "{"]);
const CLOSING = new Set(["fi", "done", "esac", "}"]);
const LOOPS = new Set(["while", "until", "for", "select", "repeat"]);
/** 뒤에 명령이 바로 오는 예약어. */
const LEADING = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{", "}", "fi", "done", "esac", "always"]);

class Reader {
  readonly items: ShellItem[] = [];
  unsure = false;
  odd = false;
  private i = 0;
  private words: Word[] = [];
  private redirects: Redirect[] = [];
  private input: Command["input"] = null;
  /** 지금 파이프의 첫 명령 자리와, 묶음에 들어가기 전의 자리들. */
  private pipeStart = 0;
  private readonly outer: number[] = [];
  /** outer 와 짝인 여는 말. 되풀이문 안인지 보는 데만 쓴다. */
  private readonly opened: string[] = [];
  private piped = false;
  private docs: { word: string; raw: boolean; tabs: boolean; command: { input: Command["input"] } }[] = [];
  private holder: { input: Command["input"] } = { input: null };

  constructor(private readonly s: string, private readonly depth: number) { if (depth > MAX_DEPTH) { this.unsure = true; this.i = s.length; } }

  /** ` ` 안을 읽는 중이다(여기서 ` 는 끝이다). */
  private tick = false;
  private commands(from: number): Command[] { return this.items.slice(from).filter((item): item is Command => typeof item !== "string"); }

  /** 지금까지 모은 낱말을 명령 하나로 닫는다. */
  private flush(): void {
    let words = this.words;
    const start = this.pipeStart;
    while (words.length && !words[0]!.quoted && LEADING.has(words[0]!.text)) {
      const word = words[0]!.text;
      if (OPENING.has(word)) { this.outer.push(this.pipeStart); this.opened.push(word); } else if (CLOSING.has(word) && this.outer.length) { this.pipeStart = this.outer.pop()!; this.opened.pop(); }
      words = words.slice(1);
    }
    const head = words[0] && !words[0].quoted ? words[0].text : "";
    // for·select·case 의 머리는 실행되지 않는다. case 의 갈래는 모양을 다 읽지 못하므로 모르는 것으로 둔다.
    const loop = words[1]?.text ?? "";
    if (head === "for" || head === "select" || head === "case" || head === "repeat") { this.outer.push(this.pipeStart); this.opened.push(head); words = []; if (head === "case" || head === "repeat" || PATH_NAME.test(loop)) this.unsure = true; }
    if (head === "function" || head === "coproc") { this.unsure = true; words = words.slice(head === "function" ? 2 : 1); }
    if (words.length || this.redirects.length) {
      const command: Command = { words, redirects: this.redirects, upstream: this.piped ? this.commands(Math.max(start, this.items.length - 40)) : [], input: this.holder.input,
        ...(this.opened.some(word => LOOPS.has(word)) ? { loop: true as const } : {}) };
      for (const doc of this.docs) if (doc.command === this.holder) doc.command = command;
      this.items.push(command);
    }
    this.words = []; this.redirects = []; this.holder = { input: null };
  }
  private separate(pipe: boolean): void { this.flush(); this.piped = pipe; if (!pipe) this.pipeStart = this.items.length; }

  /** close: 이 글자에서 끝난다(")" 또는 "`"). null 이면 글 끝까지. */
  list(close: ")" | "`" | null): void {
    const { s } = this;
    let parens = 0;
    this.tick = close === "`";
    while (this.i < s.length) {
      const c = s[this.i]!, next = s[this.i + 1];
      if (close === "`" && c === "`") { this.i++; this.separate(false); return; }
      if (blank(s, this.i)) { this.i++; continue; }
      if (c === "\\" && next === "\n") { this.i += 2; continue; }
      if (c === "\n") { this.i++; this.separate(false); this.heredocs(); continue; }
      if (c === "#") { const end = s.indexOf("\n", this.i); this.i = end < 0 ? s.length : end; continue; }
      let first = 0;
      while (first < this.words.length && LEADING.has(this.words[first]!.src)) first++;
      // [[ … ]] 안의 && | < > ( ) 는 명령을 나누지 않는다.
      const test = this.words[first]?.src === "[[" && this.words.at(-1)?.src !== "]]";
      if (!test) {
        if (c === ";" || c === "&" && next !== ">") { this.i++; if (s[this.i] === c) this.i++; this.separate(false); continue; }
        if (c === "|") { this.i++; if (s[this.i] === "|") { this.i++; this.separate(false); } else { if (s[this.i] === "&") this.i++; this.separate(true); } continue; }
        if (c === "(") {
          if (next === "(" && first === this.words.length) { this.i += 2; this.arithmetic(); this.words.push({ text: ":", src: ":", dyn: false, glob: false, quoted: true, inner: [] }); continue; }
          this.i++; parens++; this.flush(); this.outer.push(this.pipeStart); this.opened.push("("); this.items.push("in"); this.piped = false; this.pipeStart = this.items.length; continue;
        }
        if (c === ")") {
          this.i++;
          if (parens) { parens--; this.flush(); this.items.push("out"); this.pipeStart = this.outer.pop() ?? this.items.length; this.opened.pop(); continue; }
          this.separate(false);
          if (close === ")") return;
          this.unsure = true; continue;
        }
        if (this.redirect()) continue;
      }
      const before = this.i, word = this.word(test);
      if (this.i === before) { this.i++; continue; }
      if (word) this.words.push(word);
    }
    this.separate(false);
    // 닫는 글자를 만나지 못했다.
    if (close || parens || this.docs.length) this.unsure = true;
  }

  private redirect(): boolean {
    const found = /^(?:\d{0,3}(?:<<<|<<-|<<|<>|<&|>>|>\||>&|<|>)|&>>|&>)/.exec(this.s.slice(this.i, this.i + 8));
    if (!found) return false;
    const op = found[0].replace(/^\d+/, "");
    if ((op === "<" || op === ">") && this.s[this.i + found[0].length] === "(") return false;
    this.i += found[0].length;
    while (this.s[this.i] === " " || this.s[this.i] === "\t") this.i++;
    const target = this.word(false);
    if (!target) { this.unsure = true; return true; }
    if (op === "<<" || op === "<<-") this.docs.push({ word: target.text, raw: target.quoted, tabs: op === "<<-", command: this.holder });
    else if (op === "<<<") this.holder.input = { text: target.text, dyn: target.dyn };
    else if (!((op === ">&" || op === "<&") && /^(?:\d+-?|-)$/.test(target.text))) this.redirects.push({ op, target });
    return true;
  }

  private heredocs(): void {
    for (const doc of this.docs.splice(0)) {
      const lines: string[] = [];
      let closed = false;
      while (this.i < this.s.length) {
        const end = this.s.indexOf("\n", this.i), stop = end < 0 ? this.s.length : end, line = this.s.slice(this.i, stop);
        this.i = stop + (end < 0 ? 0 : 1);
        if ((doc.tabs ? line.replace(/^\t+/, "") : line) === doc.word) { closed = true; break; }
        lines.push(line);
      }
      if (!closed) this.unsure = true;
      const text = lines.join("\n");
      let dyn = false;
      // 인용하지 않은 히어독의 $( )·` ` 는 글을 만들며 실행된다.
      if (!doc.raw) { const inner = new Reader(text, this.depth + 1), word = inner.expand(); dyn = word.dyn; this.items.push(...inner.items); this.unsure ||= inner.unsure; this.odd ||= inner.odd; }
      doc.command.input = { text, dyn };
    }
    this.pipeStart = this.items.length;
  }
  /** 큰따옴표 안처럼 읽는다(글 전체). */
  private expand(): Word { const word: Word = { text: "", src: "", dyn: false, glob: false, quoted: true, inner: [] }; while (this.i < this.s.length) if (!this.dollar(word)) this.i++; return word; }

  /** 명령 치환 안의 명령들을 꺼낸다. this.i 는 여는 글자 바로 뒤다. */
  private nested(close: ")" | "`", word: Word): void {
    const inner = new Reader(this.s, this.depth + 1);
    inner.i = Math.max(inner.i, this.i);
    inner.list(close);
    this.i = Math.max(inner.i, this.i); this.unsure ||= inner.unsure; this.odd ||= inner.odd;
    word.dyn = true; word.inner.push(...inner.commands(0));
    this.items.push("in", ...inner.items, "out");
  }
  /** (( )) 의 안. this.i 는 여는 괄호 둘 바로 뒤다. */
  private arithmetic(): void {
    const word: Word = { text: "", src: "", dyn: false, glob: false, quoted: false, inner: [] };
    for (let depth = 2; this.i < this.s.length && depth;) {
      if (this.dollar(word)) continue;
      const c = this.s[this.i++]!;
      depth += c === "(" ? 1 : c === ")" ? -1 : 0;
      if (!depth) return;
    }
    this.unsure = true;
  }
  /** $…·` ` 를 읽었으면 true. 큰따옴표 안에서도 같다. */
  private dollar(word: Word): boolean {
    const { s } = this, from = this.i, c = s[from];
    if (c === "`") { if (this.tick) return false; this.i++; this.nested("`", word); word.text += s.slice(from, this.i); return true; }
    if (c !== "$") return false;
    const next = s[from + 1] ?? "";
    if (next === "(" && s[from + 2] === "(") { this.i += 3; this.arithmetic(); }
    else if (next === "(") { this.i += 2; this.nested(")", word); }
    else if (next === "{") {
      this.i += 2;
      // zsh 의 ${(e)값} 은 값 안의 글을 다시 실행한다.
      if (/^\([^)]*e/.test(s.slice(this.i, this.i + 40))) this.unsure = true;
      // ${PATH:=값}·zsh 의 ${path::=값} 은 읽으면서 그 변수를 바꾼다.
      if (/^(?:PATH|f?path|FPATH|functions|aliases|commands)\b[^}]*?:?=/.test(s.slice(this.i, this.i + 80))) this.unsure = true;
      for (let depth = 1; depth;) {
        if (this.i >= s.length) { this.unsure = true; break; }
        if (s[this.i] === "\\") { this.i += 2; continue; }
        if (this.dollar(word)) continue;
        const one = s[this.i++]!;
        depth += one === "{" ? 1 : one === "}" ? -1 : 0;
      }
    } else { const name = /^\$(?:\w+|[@*#?$!-])/.exec(s.slice(from, from + 200)); if (!name) return false; this.i += name[0].length; }
    word.dyn = true; word.text += s.slice(from, this.i);
    return true;
  }

  private word(test: boolean): Word | null {
    const { s } = this, from = this.i;
    const word: Word = { text: "", src: "", dyn: false, glob: false, quoted: false, inner: [] };
    while (this.i < s.length) {
      const c = s[this.i]!, next = s[this.i + 1] ?? "";
      if (c === "\n" || blank(s, this.i)) break;
      if (this.tick && c === "`") break;
      if (c === "\\") { if (next === "\n") { this.i += 2; continue; } if (this.tick && next === "`") this.unsure = true; word.quoted = true; word.text += next; this.i += 2; continue; }
      if (c === "'") {
        const end = s.indexOf("'", this.i + 1);
        if (end < 0) this.unsure = true;
        word.quoted = true; word.text += s.slice(this.i + 1, end < 0 ? s.length : end); this.i = end < 0 ? s.length : end + 1; continue;
      }
      if (c === "$" && next === "'") {
        // $'\x72m' 처럼 글자를 숨길 수 있다. 풀지 않고 모르는 값으로 둔다.
        this.i += 2; while (this.i < s.length && s[this.i] !== "'") this.i += s[this.i] === "\\" ? 2 : 1;
        this.i++; word.quoted = word.dyn = true; word.text += s.slice(from, this.i); continue;
      }
      if (c === '"' || c === "$" && next === '"') {
        this.i += c === "$" ? 2 : 1; word.quoted = true;
        for (;;) {
          if (this.i >= s.length) { this.unsure = true; break; }
          const one = s[this.i]!;
          if (one === '"') { this.i++; break; }
          if (this.tick && one === "`") { this.unsure = true; break; }
          if (one === "\\") { const after = s[this.i + 1] ?? ""; word.text += after === "\n" ? "" : /[$`"\\]/.test(after) ? after : one + after; this.i += 2; continue; }
          if (!this.dollar(word)) { word.text += one; this.i++; }
        }
        continue;
      }
      if (this.dollar(word)) continue;
      // zsh 는 [[ ]] 안에서도 (#q…) 로 파일을 고르며, 그 안의 e 와 + 는 코드를 실행한다.
      if (test && c === "(" && /^\(#q[^)]*[e+]/.test(s.slice(this.i, this.i + 200))) this.unsure = true;
      if ((c === "<" || c === ">" || c === "=") && next === "(" && this.i === from) { this.i += 2; this.nested(")", word); word.text += s.slice(from, this.i); continue; }
      if (c === "(" && this.i > from && !test) {
        // 배열 값 a=( … ) 은 실행되지 않는다. 함수 정의 f() 는 뒤의 명령 뜻을 바꾼다. 그 밖(zsh 의 파일 고르기)은 코드를 담을 수 있다.
        if (next === ")") { this.i += 2; this.unsure = true; return null; }
        if (/^[A-Za-z_]\w*\+?=$/.test(word.text)) { this.i++; this.array(word); continue; }
        const pick = /^\([A-Za-z0-9./@^,-]{1,12}\)/.exec(s.slice(this.i, this.i + 16));
        if (pick && !/e/.test(pick[0])) { this.i += pick[0].length; word.glob = true; word.text += pick[0]; continue; }
        this.unsure = true; this.i++; this.nested(")", word); continue;
      }
      if ((!test || word.text === "]]") && /[;&|<>()]/.test(c)) break;
      if (/[*?[]/.test(c) || c === "{" && /^\{[^\s{}]*(?:,|\.\.)[^\s{}]*\}/.test(s.slice(this.i, this.i + 300))) word.glob = true;
      // 인용하지 않은 자리의 이런 글자는 사람이 보는 명령과 셸이 읽는 명령을 다르게 만든다.
      if (ODD.test(c)) this.odd = true;
      word.text += c; this.i++;
    }
    word.src = s.slice(from, this.i);
    return this.i === from ? null : word;
  }
  private array(word: Word): void {
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (c === ")") { this.i++; return; }
      if (c === "#") { const end = this.s.indexOf("\n", this.i); this.i = end < 0 ? this.s.length : end; continue; }
      const before = this.i, item = c === "\n" || blank(this.s, this.i) ? null : this.word(false);
      if (item) { word.inner.push(...item.inner); word.dyn ||= item.dyn; }
      if (this.i === before) this.i++;
    }
    this.unsure = true;
  }
}
/** 명령 글을 읽는다. 아주 긴 글은 앞부분만 읽고 unsure 로 알린다. */
export function readShell(text: string, max = 20_000): ShellRead {
  const reader = new Reader(text.slice(0, max), 0);
  reader.list(null);
  return { items: reader.items, unsure: reader.unsure || text.length > max, odd: reader.odd };
}
