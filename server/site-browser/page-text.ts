// 0.5.0: agent-browser 의 화면 구조(snapshot)를 AI 가 읽을 글로 옮긴다(순수 함수). 줄이는 것은 같은 글이 두 번 나오는 것뿐이고, 요약하거나 자르지 않는다.
//
// - 빼는 것: 이름이 이미 말한 글을 아래에서 되풀이하는 것, 이름도 내용도 없는 묶음, 칸의 이름과 똑같은 이름표, 제목·표 칸의 번호(누르는 것이 아닐 때).
// - 표는 `칸 | 칸` 한 줄이고 빈 칸도 자리를 지킨다. 넘치면 줄 사이에서 나누고, 이어지는 조각에는 표 머리를 다시 적는다.
// - 사이트의 글이 우리의 울타리나 번호, 서버의 표지([시스템]·[대표])를 흉내 내지 못하게 대괄호를 바꾼다.
import { stripControls } from "../text.ts";
import { SECRET_MARK, URL_MARK } from "./bridge.ts";
import type { SecretKind } from "./secret.ts";

export interface PageNode {
  role: string; name: string; value: string; ref: string; level: number; hint: string; url: string;
  checked: "" | "true" | "false" | "mixed"; expanded: boolean | null; selected: boolean; disabled: boolean; required: boolean; click: boolean;
  children: PageNode[];
}
/** head 는 이 줄이 든 표의 머리 줄. */
export interface PageLine { text: string; head?: string }
export interface PageText { lines: PageLine[]; /** 값을 싣지 않은 칸의 갈래. */ secrets: SecretKind[]; /** 안을 읽지 못한 프레임 수. */ emptyFrames: number; /** 접혀 있다고 적힌 것의 수. */ folded: number; canvases: number }

// ---- 읽어 들이기 ----
const LINE = /^( *)- (\S+?)(?: ("(?:[^"\\]|\\.)*"))?(?: \[([^\]]*)\])?(?: hint="((?:[^"\\]|\\.)*)")?(?: (clickable|focusable|editable) \[[^\]]*\])?(?:: ([\s\S]*))?$/;
export function parseSnapshot(tree: string): PageNode {
  const root: PageNode = node("root"), stack: { depth: number; node: PageNode }[] = [{ depth: -1, node: root }];
  for (const line of tree.split("\n")) {
    const m = LINE.exec(line);
    if (!m) { if (line.trim() && !line.startsWith("(")) (stack.at(-1)!.node).children.push({ ...node("StaticText"), name: line.trim() }); continue; }
    const depth = m[1]!.length / 2, one = node(m[2]!.replace(/:$/, ""));
    if (m[3]) try { one.name = JSON.parse(m[3]) as string; } catch { one.name = m[3].slice(1, -1); }
    for (const attr of (m[4] ?? "").split(", ")) {
      const [key, value = ""] = attr.split("=");
      if (key === "ref") one.ref = value; else if (key === "level") one.level = Number(value) || 0; else if (key === "checked") one.checked = value === "true" || value === "false" ? value : "mixed";
      else if (key === "expanded") one.expanded = value === "true"; else if (key === "selected") one.selected = true; else if (key === "disabled") one.disabled = true; else if (key === "required") one.required = true;
    }
    one.hint = (m[5] ?? "").replace(/\\(.)/g, "$1"); one.click = m[6] === "clickable"; one.value = m[7] ?? "";
    if (one.role === "link" && one.value.startsWith(URL_MARK)) { one.url = one.value.slice(1); one.value = ""; }
    while (stack.at(-1)!.depth >= depth) stack.pop();
    stack.at(-1)!.node.children.push(one);
    stack.push({ depth, node: one });
  }
  return root;
}
const node = (role: string): PageNode => ({ role, name: "", value: "", ref: "", level: 0, hint: "", url: "", checked: "", expanded: null, selected: false, disabled: false, required: false, click: false, children: [] });

// ---- 글로 옮기기 ----
/** 서버만 쓰는 표지: 우리의 울타리와, 대표·시스템·다른 직원의 글임을 알리는 머리(delivery-text.ts). 빈칸과 보이지 않는 글자를 뺀 글에서 본다. */
const MARKS = /^(?:웹화면|시스템|대표|代表|총괄|보고|비서|소식|서버|[eg]\d+\])/, BLANK = /[\s\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0\ufe00-\ufe0f]+/gu;
/** 그 표지처럼 보이는 여는 괄호를 바꾼다. 토막을 다 이은 줄에도 한 번 더 부른다: 사이트가 표지를 여러 요소로 나누면 토막마다 보아서는 모른다. 우리가 붙인 번호([e12])는 붙여 쓰므로 남는다. */
export const guardText = (text: string, ours = false): string => /[[［【〔]/.test(text) ? text.replace(/[[［【〔]/g, (open, at: number) => { const rest = text.slice(at + 1, at + 80); return ours && open === "[" && /^e\d+\] /.test(rest) ? open : MARKS.test(rest.replace(BLANK, "").normalize("NFKC")) ? "(" : open; }) : text;
/** 사이트의 글 한 토막. 우리의 표지와 번호처럼 보이는 대괄호를 바꾸고 빈칸을 줄인다. */
export const siteText = (raw: string): string => guardText(stripControls(raw)).replace(/\s+/g, " ").trim();
const norm = (text: string): string => text.replace(/\s+/g, "").toLowerCase();
const INLINE_IN = /^(?:paragraph|listitem|cell|gridcell|columnheader|rowheader|heading|link|button|LabelText|caption|figcaption|Figcaption|term|definition|DescriptionListTerm|DescriptionListDetail|DescriptionListDetails|emphasis|strong|code|mark|subscript|superscript|insertion|deletion|time|option|menuitem|tab|treeitem|DisclosureTriangle|LayoutTableCell|blockquote|Legend|legend|Abbr|Ruby|note|status|alert)$/;
const TABLE = /^(?:table|grid|treegrid|LayoutTable)$/, ROW = /^(?:row|LayoutTableRow)$/, CELL = /^(?:cell|gridcell|columnheader|rowheader|LayoutTableCell)$/, FIELD = /^(?:textbox|searchbox|spinbutton|slider)$/, PRESS = /^(?:link|button|tab|menuitem|treeitem|option|DisclosureTriangle|ColorWell)$/, TICK = /^(?:checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/;
const SKIP = /^(?:separator|LineBreak|MenuListPopup|none|presentation)$/;
const SECRET_NAMES: Record<SecretKind, string> = { password: "비밀번호 칸", code: "인증번호 칸", card: "카드 칸", secret: "가린 칸" };
const OPTIONS = 60;

/** shown 은 보일 글, plain 은 번호와 우리가 붙인 말을 뺀 사이트의 글(되풀이인지 견준다). */
interface Piece { shown: string; plain: string }

class Writer {
  readonly out: PageText = { lines: [], secrets: [], emptyFrames: 0, folded: 0, canvases: 0 };
  /** 칸의 이름들. 같은 글의 이름표는 싣지 않는다. */
  private readonly labels = new Set<string>();
  constructor(root: PageNode, private readonly urls: boolean) {
    const walk = (n: PageNode) => { if ((FIELD.test(n.role) || TICK.test(n.role) || n.role === "combobox" || n.role === "listbox") && n.name) this.labels.add(norm(n.name)); n.children.forEach(walk); };
    walk(root);
    this.block(root, "", undefined);
  }
  private line(text: string, head?: string): void { const one = guardText(text.trimEnd(), true); if (one.trim()) this.out.lines.push(head === undefined ? { text: one } : { text: one, head }); }

  // ---- 한 줄에 드는 것 ----
  private marks(n: PageNode): string {
    if (n.expanded === false) this.out.folded++;
    return `${n.expanded === true ? " (펼침)" : n.expanded === false ? " (접힘)" : ""}${n.selected ? " (고름)" : ""}${n.disabled ? " (못 누름)" : ""}${n.required ? " (꼭)" : ""}`;
  }
  private ref(n: PageNode): string { return n.ref ? `[${n.ref}] ` : ""; }
  private field(n: PageNode): Piece {
    const name = siteText(n.name), label = name ? ` "${name}"` : n.hint ? ` (${siteText(n.hint)})` : "";
    if (n.value.startsWith(SECRET_MARK)) {
      const kind = n.value.slice(1) as SecretKind;
      this.out.secrets.push(kind);
      return { shown: `${this.ref(n)}${SECRET_NAMES[kind] ?? SECRET_NAMES.secret}${label}${this.marks(n)}`, plain: name };
    }
    const value = siteText(n.value || this.inline(n.children, "").plain);
    return { shown: `${this.ref(n)}칸${label}${value && norm(value) !== norm(name) ? ` = "${value}"` : ""}${this.marks(n)}`, plain: `${name} ${value}` };
  }
  private choose(n: PageNode): Piece {
    const options: PageNode[] = [], walk = (x: PageNode) => { for (const c of x.children) if (c.role === "option" || c.role === "MenuListOption") options.push(c); else walk(c); };
    walk(n);
    if (!options.length && n.children.length && !n.value) { const inner = this.inline(n.children, n.name), name = siteText(n.name); return { shown: `${this.ref(n)}고르기${name ? ` "${name}"` : ""}${this.marks(n)} ${inner.shown}`.trimEnd(), plain: `${name} ${inner.plain}` }; }
    const name = siteText(n.name), picked = siteText(n.value) || options.filter(o => o.selected).map(o => siteText(o.name)).join(", "), names = options.map(o => siteText(o.name)), more = names.length - OPTIONS;
    // 접혀 있는 것이 보통이라 접힘 표시를 붙이지 않는다. 고를 것이 이미 모두 적혀 있다.
    return { shown: `${this.ref(n)}고르기${name ? ` "${name}"` : ""}${picked ? ` = ${picked}` : ""}${names.length ? ` (${names.slice(0, OPTIONS).join(" | ")}${more > 0 ? ` | … ${more}개 더 있다. select 의 text 에 이름을 적으면 고른다` : ""})` : ""}${n.disabled ? " (못 누름)" : ""}`, plain: `${name} ${picked}` };
  }
  private one(n: PageNode, said: string): Piece {
    const { role } = n, name = siteText(n.name);
    if (SKIP.test(role)) return { shown: "", plain: "" };
    if (role === "StaticText") return said && said.includes(norm(name)) ? { shown: "", plain: "" } : { shown: name, plain: name };
    // 목록의 번호('3.', '나.')는 글이다. 점만 찍는 것은 뺀다.
    if (role === "ListMarker") { const mark = name || this.inline(n.children, "").plain; return /[\p{L}\p{N}]/u.test(mark) ? { shown: mark, plain: mark } : { shown: "", plain: "" }; }
    if (FIELD.test(role)) return this.field(n);
    if (role === "combobox" && (n.value || n.children.length || !n.name)) return n.value.startsWith(SECRET_MARK) ? this.field(n) : this.choose(n);
    if (role === "combobox") return this.field(n);
    if (TICK.test(role)) {
      const on = n.checked === "true" || n.selected, box = role.endsWith("radio") ? on ? "(•)" : "( )" : n.checked === "mixed" ? "[-]" : on ? "[x]" : "[ ]", inner = this.inline(n.children, name);
      return { shown: `${this.ref(n)}${box} ${name || (n.hint ? `(${siteText(n.hint)})` : "")}${n.disabled ? " (못 누름)" : ""}${inner.shown ? ` ${inner.shown}` : ""}`, plain: `${name} ${inner.plain}` };
    }
    if (role === "image" || role === "img") return name && !(said && said.includes(norm(name))) ? { shown: `(그림 ${name})`, plain: name } : { shown: "", plain: "" };
    if (role === "Canvas" || role === "canvas") { this.out.canvases++; const inner = this.inline(n.children, said); return { shown: `${this.ref(n)}(캔버스${name ? ` ${name}` : ""})${inner.shown ? ` ${inner.shown}` : ""}`, plain: `${name} ${inner.plain}` }; }
    if (/^(?:progressbar|ProgressIndicator|meter|Meter)$/.test(role)) return { shown: `(진행 ${[name, siteText(n.value)].filter(Boolean).join(" = ")})`, plain: `${name} ${n.value}` };
    if (role === "Iframe") { const lines = this.frame(n); return { shown: lines, plain: lines }; }
    const press = n.ref && (PRESS.test(role) || n.click), kind = role === "button" ? "단추 " : role === "tab" ? "탭 " : "";
    const inner = this.inline(n.children, name ? norm(name) : said), body = this.join(name, inner, said);
    if (press) return { shown: `${this.ref(n)}${kind}${body.shown || (n.hint ? `(${siteText(n.hint)})` : "(이름 없음)")}${this.marks(n)}${this.urls && n.url ? ` <${stripControls(n.url).slice(0, 500)}>` : ""}`, plain: body.plain };
    const marks = this.marks(n), value = siteText(n.value);
    return value && !norm(body.plain).includes(norm(value)) ? { shown: `${body.shown}: ${value}${marks}`, plain: `${body.plain} ${value}` } : { shown: body.shown + (body.shown ? marks : ""), plain: body.plain };
  }
  /** 이름과 안의 글을 합친다. 한쪽이 다른 쪽을 품으면 한 번만 적는다. */
  private join(name: string, inner: Piece, said: string): Piece {
    if (!name || said && said.includes(norm(name))) return inner;
    if (!inner.shown) return { shown: name, plain: name };
    return norm(inner.plain).includes(norm(name)) ? inner : { shown: `${name} ${inner.shown}`, plain: `${name} ${inner.plain}` };
  }
  private inline(children: PageNode[], said: string, glue = " "): Piece {
    // 이름이 말한 글은 뺀다. 다만 누를 것이 사이에 있으면 어디에 있던 글인지 알 수 있게 모두 적는다.
    const press = said && children.some(c => this.hasPress(c)), known = press ? "" : norm(said), got = children.map(c => this.one(c, known)).filter(p => p.shown);
    return { shown: got.map(p => p.shown).join(glue), plain: got.map(p => p.plain).join(" ") };
  }
  private hasPress(n: PageNode): boolean { return !!n.ref && (PRESS.test(n.role) || TICK.test(n.role) || FIELD.test(n.role) || n.role === "combobox" || n.click) || n.children.some(c => this.hasPress(c)); }
  private hasTable(n: PageNode): boolean { return n.children.some(c => TABLE.test(c.role) || this.hasTable(c)); }
  private frame(n: PageNode): string { if (!n.children.length) { this.out.emptyFrames++; return ""; } return this.inline(n.children, "").shown; }

  // ---- 여러 줄 ----
  private block(n: PageNode, pad: string, head: string | undefined): void { for (const c of n.children) this.put(c, pad, head); }
  private put(n: PageNode, pad: string, head: string | undefined): void {
    const { role } = n, name = siteText(n.name), nested = n.children.some(c => this.isBlock(c));
    if (SKIP.test(role)) return;
    if (role === "StaticText") {
      // 코드처럼 줄이 든 글은 줄대로 적는다.
      for (const part of n.name.split(/\n/)) this.line(pad + (n.name.includes("\n") ? guardText(stripControls(part)) : siteText(part)), head);
      return;
    }
    if (role === "heading") { const got = this.join(name, this.inline(n.children, name), ""); return this.line(`${pad}${"#".repeat(Math.min(6, n.level || 2))} ${n.click ? this.ref(n) : ""}${got.shown}`, head); }
    if (role === "LabelText" && !n.children.some(c => this.hasPress(c))) { const got = this.join(name, this.inline(n.children, name), ""); if (this.labels.has(norm(got.plain).replace(/[*:：]$/, "")) || this.labels.has(norm(got.plain))) return; return this.line(pad + got.shown, head); }
    if (TABLE.test(role)) return this.table(n, pad);
    if (ROW.test(role)) return this.line(pad + this.row(n), head);
    if (role === "listitem") {
      const flat = n.children.filter(c => !this.isBlock(c)), got = this.join(nested ? "" : name, this.inline(flat, nested ? "" : name), "");
      const numbered = flat[0]?.role === "ListMarker" && !!this.one(flat[0], "").shown;
      if (got.shown) this.line(`${pad}${numbered ? "" : "- "}${n.click ? this.ref(n) : ""}${got.shown}`, head);
      for (const c of n.children) if (this.isBlock(c)) this.put(c, `${pad}  `, head);
      return;
    }
    if (role === "Iframe") {
      if (!n.children.length) { this.out.emptyFrames++; return; }
      this.line(`${pad}(프레임${name ? ` ${name}` : ""})`); this.block(n, pad, undefined); return this.line(`${pad}(프레임 끝)`);
    }
    if (FIELD.test(role) || TICK.test(role) || role === "combobox" || PRESS.test(role) && !(nested && !name)) return this.line(pad + this.one(n, "").shown, head);
    if (INLINE_IN.test(role) && !nested || !n.children.length || n.click && !nested) return this.line(pad + this.one(n, "").shown, head);
    // 이름 있는 묶음: 안에서 다시 말하지 않는 이름만 적는다.
    if (n.click && n.ref) this.line(`${pad}${this.ref(n)}${name || "아래 묶음"}`, head);
    else if (name) { const inside = this.plain(n); if (!inside.includes(norm(name))) this.line(`${pad}(${/dialog/i.test(role) ? "창 " : ""}${name})`, head); }
    this.block(n, pad, head);
  }
  private plain(n: PageNode): string { let text = ""; const walk = (x: PageNode) => { for (const c of x.children) { if (c.name) text += norm(siteText(c.name)); walk(c); } }; walk(n); return text; }
  private isBlock(n: PageNode): boolean { return /^(?:list|table|grid|treegrid|LayoutTable|Iframe|heading|region|form|article|main|tree|listbox|radiogroup|tablist|menu|DescriptionList|Pre|pre)$/.test(n.role) || !INLINE_IN.test(n.role) && !n.ref && n.children.length > 1 && n.children.some(c => this.isBlock(c) || c.role === "paragraph" || c.role === "listitem"); }
  private row(n: PageNode): string {
    const cells = n.children.filter(c => CELL.test(c.role)), rest = n.children.filter(c => !CELL.test(c.role));
    const text = (c: PageNode): string => { const got = this.join(siteText(c.name), this.inline(c.children, c.name, " "), ""), value = siteText(c.value); return `${c.click ? this.ref(c) : ""}${got.shown || value}${this.marks(c)}`.replace(/\|/g, "¦"); };
    const own = cells.length ? cells.map(text).join(" | ") : this.join(siteText(n.name), this.inline(n.children, n.name), "").shown, more = cells.length ? this.inline(rest, "").shown : "";
    return `${n.click ? this.ref(n) : ""}${own}${more ? ` ${more}` : ""}${n.selected ? " (고름)" : ""}`;
  }
  private table(n: PageNode, pad: string): void {
    const name = siteText(n.name), rows: PageNode[] = [], other: PageNode[] = [], walk = (x: PageNode) => { for (const c of x.children) if (ROW.test(c.role)) rows.push(c); else if (/^(?:rowgroup|generic|LayoutTableSection|RowGroup)$/.test(c.role) && c.children.some(k => ROW.test(k.role))) walk(c); else other.push(c); };
    walk(n);
    // 칸 안에 표가 또 있으면(옛 사이트는 화면을 표로 짠다) 한 줄로 이으면 안쪽 표의 칸이 섞인다. 그 줄은 칸마다 풀어 적는다.
    const nests = rows.map(r => r.children.some(c => this.hasTable(c)));
    if (n.role !== "LayoutTable" || !nests.some(Boolean)) this.line(`${pad}표${name ? ` ${name}` : ""}${rows.length ? ` (${rows.length}줄)` : ""}`);
    for (const c of other) if (norm(siteText(c.name) || this.plain(c)) !== norm(name)) this.put(c, pad, undefined);
    let head: string | undefined;
    for (const [i, r] of rows.entries()) {
      if (nests[i]) { for (const c of r.children) if (this.hasTable(c)) this.block(c, pad, undefined); else this.line(pad + this.one(c, "").shown); continue; }
      const text = guardText(pad + this.row(r), true), isHead = r.children.some(c => c.role === "columnheader") && !r.children.some(c => /^(?:cell|gridcell)$/.test(c.role)) || i === 0 && rows.length > 1 && !r.children.some(c => c.click || c.children.some(k => k.ref && k.role !== "StaticText"));
      // 모든 칸이 빈 줄도 자리는 지킨다.
      this.out.lines.push({ text: text.trimEnd() || `${pad}|`, ...(head === undefined || isHead && r.children.some(c => c.role === "columnheader") ? {} : { head }) });
      if (isHead && (head === undefined || r.children.every(c => c.role === "columnheader"))) head = text.trimEnd();
    }
  }
}
export function pageText(tree: string, options: { urls?: boolean } = {}): PageText { return new Writer(parseSnapshot(tree), !!options.urls).out; }

// ---- 나누기 ----
export const PAGE_MAX = 12_000;
const size = (lines: readonly PageLine[]): number => lines.reduce((n, line) => n + line.text.length + 1, 0);
export interface PagePart { text: string; from: number; to: number; total: number }
/** from 번째 글자가 든 줄부터 max 글자까지. 줄 사이에서만 나누고, 표의 가운데서 시작하면 머리를 다시 적는다. 한 줄이 max 보다 길면 그 줄만 글자에서 나눈다. */
export function pagePart(lines: readonly PageLine[], from = 0, max = PAGE_MAX): PagePart {
  const total = size(lines);
  let at = 0, i = 0;
  while (i < lines.length && at + lines[i]!.text.length + 1 <= from) at += lines[i++]!.text.length + 1;
  if (i >= lines.length) return { text: "", from: total, to: total, total };
  const out: string[] = [], first = lines[i]!, inside = from > at ? from - at : 0, start = inside && first.text.length + 1 > max ? from : at;
  let used = 0, end = start;
  if (first.head !== undefined) { out.push(`(표 머리) ${first.head.trim()}`); used += first.head.length + 9; }
  if (start > at || first.text.length + 1 > max) {
    const rest = first.text.slice(start - at), cut = rest.slice(0, max);
    out.push(cut);
    end = start + cut.length + (cut.length === rest.length ? 1 : 0);
    return { text: out.join("\n"), from: start, to: end, total };
  }
  for (; i < lines.length && used + lines[i]!.text.length + 1 <= max; i++) { out.push(lines[i]!.text); used += lines[i]!.text.length + 1; end += lines[i]!.text.length + 1; }
  return { text: out.join("\n"), from: start, to: end, total };
}

// ---- 바뀐 것만 ----
/** 줄을 견주어 바뀐 곳만 적는다. 바뀐 것이 새 화면의 절반을 넘거나 견주기에 너무 다르면 null(전체를 다시 준다). 같으면 "". */
export function pageDiff(before: readonly PageLine[], after: readonly PageLine[]): string | null {
  const a = before.map(l => l.text), b = after.map(l => l.text);
  let top = 0, end = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(top, a.length - end), y = b.slice(top, b.length - end);
  if (!x.length && !y.length) return "";
  const steps = editScript(x, y, 600);
  if (!steps) return null;
  const out: string[] = [];
  let seen: string | undefined = top ? b[top - 1] : undefined, head: string | undefined, heads = top, changed = 0, open = false;
  for (const [op, text] of steps) {
    if (op === "=") { seen = text; heads++; open = false; continue; }
    if (!open) { if (out.length) out.push("…"); if (seen !== undefined) out.push(`  ${seen}`); open = true; }
    if (op === "+") {
      const at = after[heads]?.head;
      if (at !== undefined && at !== head) { out.push(`  (표 머리) ${at.trim()}`); head = at; }
      heads++; out.push(`+ ${text}`); changed += text.length;
    } else out.push(`- ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`);
  }
  return changed * 2 > Math.max(400, size(after)) ? null : out.join("\n");
}
/** Myers. 고친 줄이 limit 를 넘으면 null. */
function editScript(a: readonly string[], b: readonly string[], limit: number): ["=" | "+" | "-", string][] | null {
  const n = a.length, m = b.length, v = new Map<number, number>([[1, 0]]), trace: Map<number, number>[] = [];
  for (let d = 0; d <= Math.min(limit, n + m); d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1, y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v.set(k, x);
      if (x < n || y < m) continue;
      const out: ["=" | "+" | "-", string][] = [];
      for (let at = d, cx = n, cy = m; at >= 0; at--) {
        const was = trace[at]!, ck = cx - cy, pk = ck === -at || ck !== at && (was.get(ck - 1) ?? -1) < (was.get(ck + 1) ?? -1) ? ck + 1 : ck - 1, px = at ? was.get(pk) ?? 0 : 0, py = at ? px - pk : 0;
        while (cx > px && cy > py) { out.push(["=", a[cx - 1]!]); cx--; cy--; }
        if (at) out.push(cx === px ? ["+", b[cy - 1]!] : ["-", a[cx - 1]!]);
        cx = px; cy = py;
      }
      return out.reverse();
    }
  }
  return null;
}

// ---- 찾기 ----
export interface Found { text: string; hits: number; shown: number }
/** 찾는 말이 든 줄과 둘레 3줄. 낱말이 여럿이고 그대로 든 곳이 없으면 낱말이 모두 든 줄을 찾는다. 곳이 많아 FIND_NEAR 자를 넘으면 곳을 빼지 않고 둘레를 줄인다. */
export function pageFind(lines: readonly PageLine[], query: string, max = PAGE_MAX): Found {
  const want = norm(query), words = query.toLowerCase().split(/\s+/).filter(Boolean), plain = lines.map(l => norm(l.text));
  let at = plain.flatMap((text, i) => want && text.includes(want) ? [i] : []);
  if (!at.length && words.length > 1) at = plain.flatMap((text, i) => words.every(w => text.includes(w)) ? [i] : []);
  for (const near of [3, 2, 1]) { const got = around(lines, at, near, FIND_NEAR); if (got.shown === at.length) return got; }
  return around(lines, at, 0, max);
}
const FIND_NEAR = 5_000;
function around(lines: readonly PageLine[], at: readonly number[], near: number, max: number): Found {
  const out: string[] = [];
  let used = 0, last = -1, shown = 0, head: string | undefined;
  for (const i of at) {
    const from = Math.max(last + 1, i - near), to = Math.min(lines.length - 1, i + near), part: string[] = [];
    if (i > last) {
      if (from > last + 1 || !out.length && from > 0) part.push("…");
      if (lines[from]!.head !== undefined && lines[from]!.head !== head) part.push(`(표 머리) ${(head = lines[from]!.head)!.trim()}`);
      for (let k = from; k <= to; k++) part.push(lines[k]!.text);
    }
    const more = part.reduce((n, t) => n + t.length + 1, 0);
    if (used + more > max && shown) break;
    out.push(...part); used += more; last = Math.max(last, to); shown++;
  }
  return { text: out.join("\n"), hits: at.length, shown };
}
