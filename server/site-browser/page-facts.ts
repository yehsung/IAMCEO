// 0.5.0: 팀이 읽는 화면에 대해 우리가 따로 아는 것. 화면 안에서 도는 코드라 바깥의 이름을 쓰지 않는다. 사이트와 떨어진 세계에서 돈다.

export interface FrameFacts {
  title: string;
  /** 닫혀 있어 글이 보이지 않는 details. */
  folded: number;
  canvases: number;
  /** 화면 안에서 따로 내리는 곳(아래에 남은 것이 있는 것만). */
  scrolls: number;
  /** 아이디나 비밀번호를 넣는 로그인 화면인가. */
  login: boolean;
  /** 떠 있는 창 하나만 읽힌다: 뒤의 글은 구조에 나오지 않는다. */
  modal: boolean;
  /** 세로로 합친 칸의 수. 구조에는 첫 줄에만 나온다. */
  spans: number;
  /** 화면에는 보이지만 구조에 없는 글: aria-hidden 인 것, 이름이 따로 있는 칸 안의 도움말(placeholder). */
  veiled: string[];
  /** 다 떴고 스크립트가 하나도 없다: 기다려도 더 나올 것이 없다. */
  inert: boolean;
  /** 화면이 다른 앱을 열려다 막힌 스킴(tab.ts 의 keepOut). 한 번만 준다. */
  app: string;
  area: number;
}
/* eslint-disable */
export function pageFacts(): FrameFacts {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement;
  const shown = (el: any) => { const box = el.getBoundingClientRect(); return box.width > 40 && box.height > 40 && win.getComputedStyle(el).visibility !== "hidden"; };
  const all: any[] = [], walk = (at: any, depth: number) => { for (const el of at.querySelectorAll("*")) { all.push(el); if (el.shadowRoot && depth < 6) walk(el.shadowRoot, depth + 1); } };
  walk(doc, 0);
  let folded = 0, canvases = 0, scrolls = 0, passwords = 0, id = 0, modal = false, spans = 0, room = 20_000;
  const veiled: string[] = [];
  for (const el of all) {
    const tag = el.localName;
    if (tag === "details") { if (!el.open && el.childElementCount > 1) folded++; } else if (tag === "canvas") { if (shown(el)) canvases++; }
    else if (tag === "td" || tag === "th") { if (el.rowSpan > 1) spans++; }
    else if (tag === "input") { if (el.getClientRects().length) { if (el.type === "password") passwords++; else if (/username|webauthn/.test(el.autocomplete || "")) id++; } }
    else if (el !== root && el !== doc.body && el.scrollHeight - el.clientHeight - el.scrollTop > el.clientHeight * 0.5 && el.clientHeight > 100 && /auto|scroll/.test(win.getComputedStyle(el).overflowY)) scrolls++;
    if (!modal && (tag === "dialog" && el.open && el.matches(":modal") || el.getAttribute("aria-modal") === "true" && shown(el))) { const box = el.getBoundingClientRect(), at = (el.getRootNode().elementsFromPoint?.(box.left + box.width / 2, box.top + box.height / 2) || []) as any[]; modal = at.some((one) => one === el || el.contains(one)); }
    if (room > 0 && el.placeholder && (tag === "input" || tag === "textarea") && el.getClientRects().length) {
      const name = String(el.getAttribute("aria-label") || el.labels?.[0]?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60), hint = String(el.placeholder).trim().slice(0, 200);
      if (name && name !== hint) { veiled.push(`${name} 칸의 도움말: ${hint}`); room -= hint.length; }
    }
    if (room > 0 && el.getAttribute("aria-hidden") === "true" && !el.parentElement?.closest('[aria-hidden="true"]') && !el.isContentEditable && !el.querySelector("[contenteditable]")) {
      const box = el.getBoundingClientRect(), text = String(el.innerText || "").trim();
      // 그림 글꼴의 이름(arrow_back)은 글이 아니다.
      if (box.width > 4 && box.height > 4 && text.length > 1 && /[\p{L}\p{N}]/u.test(text) && !/^[a-z][a-z0-9_]*$/.test(text) && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) { veiled.push(...text.split("\n").map((line: string) => line.trim()).filter(Boolean)); room -= text.length; }
    }
  }
  const go = all.some((el) => /^(?:button|a|input)$/.test(el.localName) && /^(?:로그인(?:\s*하기)?|log\s?in|sign\s?in)$/i.test(String(el.innerText || el.value || "").trim()) && el.localName !== "a");
  const world = globalThis as any, app = String(world.__iamceoApp || "");
  world.__iamceoApp = "";
  return { app, title: String(doc.title).slice(0, 200), folded, canvases, scrolls, login: passwords > 0 || id > 0 && go, modal, spans, veiled, inert: doc.readyState === "complete" && !doc.scripts.length, area: win.innerWidth * win.innerHeight };
}
/** 요소의 수. 구조를 읽지 못한 것이 화면이 커서인지 가린다. */
export function pageSize(): number { return (document as any).getElementsByTagName("*").length; }
/** 구조를 읽을 수 없을 만큼 큰 화면에서 보이는 글만 차례대로. 표의 칸은 탭으로 나뉜다. 글을 쓰는 칸은 읽는 동안만 감춘다(비밀 칸일 수 있다). 사이트의 요소는 고치지 않는다. */
export function pageWords(most: number): { text: string; more: boolean } {
  const doc = document as any, roots = [doc, ...[...doc.querySelectorAll("*")].map((el: any) => el.shadowRoot).filter(Boolean)], hide = new CSSStyleSheet();
  hide.replaceSync('[contenteditable]:not([contenteditable="false"]) { display: none !important; }');
  const parts: string[] = [];
  for (const root of roots) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, hide];
    try { for (const one of root === doc ? [doc.body] : root.children) if (one?.innerText && !/^(?:style|script)$/.test(one.localName)) parts.push(String(one.innerText)); } finally { root.adoptedStyleSheets = root.adoptedStyleSheets.filter((sheet: any) => sheet !== hide); }
  }
  const text = parts.join("\n");
  return { text: text.slice(0, most), more: text.length > most };
}
/** 맨 아래를 잠깐 본다. 첫 번(before 없음)은 내려 두고 그때의 모습을, 둘째 번은 달라졌는지를 준다(그리고 앞자리로 돌아간다). 내릴 것이 없으면 null. 앞자리에 있던 줄이 없어졌으면 다시 그릴 때까지 기다린다: 바로 읽으면 보이는 줄만 두는 목록에서 맨 아래 줄이 읽힌다. */
export async function peekEnd(before?: { height: number; text: string; top: number }): Promise<{ height: number; text: string; top: number } | boolean | null> {
  const world = globalThis as any, win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement;
  const text = () => { const all = String(doc.body?.textContent ?? ""); let h = 0; for (let i = 0; i < all.length; i++) h = (Math.imul(h, 31) + all.charCodeAt(i)) | 0; return all.length + ":" + h; };
  if (before) { const now = { height: root.scrollHeight, text: text() }; root.scrollTo({ top: before.top, behavior: "instant" });
    const kept = world.__iamceoTop as [any, string][] | undefined;
    world.__iamceoTop = undefined;
    if (now.height <= before.height + 40 && now.text === before.text) return false;
    if (kept?.length && kept.every(([el, was]) => el.isConnected && el.textContent === was)) return true;
    await Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), new Promise((done) => setTimeout(done, 500))]);
    return true;
  }
  if (root.scrollHeight - win.innerHeight - win.scrollY <= 40) return null;
  // 지금 보이는 줄 몇 개를 기억해 둔다. 화면만큼 큰 것은 줄이 아니라 묶음이라 알 수 없는 것으로 친다(그러면 기다린다).
  const seen = new Set<any>();
  let unsure = false;
  for (const x of [0.25, 0.5, 0.75]) for (let y = 0.1; y < 1; y += 0.16) { const el = doc.elementFromPoint?.(win.innerWidth * x, win.innerHeight * y); if (!el || el === root || el === doc.body) continue; if (el.clientHeight < win.innerHeight / 2) seen.add(el); else unsure = true; }
  world.__iamceoTop = unsure ? [] : [...seen].map((el) => [el, el.textContent]);
  const out = { height: root.scrollHeight, text: text(), top: win.scrollY };
  root.scrollTo({ top: root.scrollHeight, behavior: "instant" });
  await Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), new Promise((done) => setTimeout(done, 120))]);
  return out;
}
/** 한 번 내린다: 바깥 화면과 안쪽의 가장 큰 곳을 화면 하나만큼. 더 내릴 수 없으면 end. top 이면 맨 위로 돌아간다. */
export async function scrollOnce(top: boolean, whole: boolean): Promise<{ end: boolean; height: number; at: number[] }> {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement, wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const inner = [...doc.querySelectorAll("*")].filter((el: any) => el !== root && el !== doc.body && el.clientHeight > 100 && el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(win.getComputedStyle(el).overflowY)).sort((a: any, b: any) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0] as any;
  const spots = [root, inner].filter(Boolean), left = (el: any) => el.scrollHeight - (el === root ? win.innerHeight : el.clientHeight) - el.scrollTop;
  const drawn = (ms: number) => Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), wait(ms)]);
  // 바로 읽을 자리다. 바쁜 Mac 에서는 80ms 안에 다시 그리지 못하기도 한다.
  const settle = () => Promise.all([wait(80), drawn(500)]);
  if (top) { for (const el of spots) el.scrollTo({ top: 0, behavior: "instant" }); await settle(); return { end: false, height: 0, at: spots.map(() => 0) }; }
  // whole 이면 끝까지 쭉 내린다. 화면마다 한 프레임을 그려야 보일 때 불러오는 것들이 움직인다.
  for (let i = 0; i < (whole ? 60 : 1); i++) {
    const go = spots.filter((el) => left(el) > 2);
    if (!go.length) break;
    for (const el of go) el.scrollBy({ top: (el === root ? win.innerHeight : el.clientHeight) * 0.85, behavior: "instant" });
    await (whole ? drawn(120) : settle());
  }
  return { end: spots.every((el) => left(el) <= 2), height: spots.reduce((n, el) => n + el.scrollHeight, 0), at: spots.map((el) => el.scrollTop) };
}
/** scrollOnce 가 적어 둔 자리(at)로 바로 간다. 내리는 곳의 수가 그때와 다르면 가지 않고 false. */
export async function scrollSpot(at: number[]): Promise<boolean> {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement, wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const inner = [...doc.querySelectorAll("*")].filter((el: any) => el !== root && el !== doc.body && el.clientHeight > 100 && el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(win.getComputedStyle(el).overflowY)).sort((a: any, b: any) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0] as any;
  const spots = [root, inner].filter(Boolean);
  if (spots.length !== at.length) return false;
  spots.forEach((el, i) => el.scrollTo({ top: at[i], behavior: "instant" }));
  await Promise.all([wait(80), Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), wait(500)])]);
  return true;
}
/** 맨 아래에서 화면 하나 반만큼 되돌아간다. 이미 맨 아래에 있으면 내려도 화면은 모르므로, 다시 내리기 전에 부른다. */
export async function scrollBack(): Promise<void> {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement;
  for (const el of [root, ...doc.querySelectorAll("*")]) if (el === root || el !== doc.body && el.clientHeight > 100 && el.scrollTop > 0 && /auto|scroll/.test(win.getComputedStyle(el).overflowY)) el.scrollBy({ top: (el === root ? win.innerHeight : el.clientHeight) * -1.5, behavior: "instant" });
  await Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), new Promise((done) => setTimeout(done, 120))]);
}
/** 화면의 스크립트가 할 일을 마치고 쉴 때까지(ms 까지) 기다린다. 곧 쉬면 "rest", 한참 일하다 쉬면 "worked", 끝내 쉬지 않으면 "busy". 바쁜 Mac 에서는 글이 다 보인 뒤에도 스크립트가 화면에 붙는 중이라, 내린 것을 아직 모른다. */
export async function pageRest(ms: number): Promise<"rest" | "worked" | "busy"> {
  const win = window as any, from = performance.now(), late = await new Promise<boolean>((done) => { win.requestIdleCallback((left: any) => done(left.didTimeout), { timeout: ms }); });
  return late ? "busy" : performance.now() - from > 150 ? "worked" : "rest";
}
/* eslint-enable */
