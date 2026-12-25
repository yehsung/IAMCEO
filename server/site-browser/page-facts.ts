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
  area: number;
}
/* eslint-disable */
export function pageFacts(): FrameFacts {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement;
  const shown = (el: any) => { const box = el.getBoundingClientRect(); return box.width > 40 && box.height > 40 && win.getComputedStyle(el).visibility !== "hidden"; };
  const all: any[] = [], walk = (at: any, depth: number) => { for (const el of at.querySelectorAll("*")) { all.push(el); if (el.shadowRoot && depth < 6) walk(el.shadowRoot, depth + 1); } };
  walk(doc, 0);
  let folded = 0, canvases = 0, scrolls = 0, passwords = 0, id = 0;
  for (const el of all) {
    const tag = el.localName;
    if (tag === "details") { if (!el.open && el.childElementCount > 1) folded++; } else if (tag === "canvas") { if (shown(el)) canvases++; }
    else if (tag === "input") { if (el.getClientRects().length) { if (el.type === "password") passwords++; else if (/username|webauthn/.test(el.autocomplete || "")) id++; } }
    else if (el !== root && el !== doc.body && el.scrollHeight - el.clientHeight - el.scrollTop > el.clientHeight * 0.5 && el.clientHeight > 100 && /auto|scroll/.test(win.getComputedStyle(el).overflowY)) scrolls++;
  }
  const go = all.some((el) => /^(?:button|a|input)$/.test(el.localName) && /^(?:로그인(?:\s*하기)?|log\s?in|sign\s?in)$/i.test(String(el.innerText || el.value || "").trim()) && el.localName !== "a");
  return { title: String(doc.title).slice(0, 200), folded, canvases, scrolls, login: passwords > 0 || id > 0 && go, area: win.innerWidth * win.innerHeight };
}
/** 맨 아래를 잠깐 본다. 첫 번(before 없음)은 내려 두고 그때의 모습을, 둘째 번은 달라졌는지를 준다(그리고 앞자리로 돌아간다). 내릴 것이 없으면 null. */
export async function peekEnd(before?: { height: number; text: string; top: number }): Promise<{ height: number; text: string; top: number } | boolean | null> {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement;
  const text = () => { const all = String(doc.body?.textContent ?? ""); let h = 0; for (let i = 0; i < all.length; i++) h = (Math.imul(h, 31) + all.charCodeAt(i)) | 0; return all.length + ":" + h; };
  if (before) { const now = { height: root.scrollHeight, text: text() }; root.scrollTo({ top: before.top, behavior: "instant" }); return now.height > before.height + 40 || now.text !== before.text; }
  if (root.scrollHeight - win.innerHeight - win.scrollY <= 40) return null;
  const out = { height: root.scrollHeight, text: text(), top: win.scrollY };
  root.scrollTo({ top: root.scrollHeight, behavior: "instant" });
  await Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), new Promise((done) => setTimeout(done, 120))]);
  return out;
}
/** 한 번 내린다: 바깥 화면과 안쪽의 가장 큰 곳을 화면 하나만큼. 더 내릴 수 없으면 end. top 이면 맨 위로 돌아간다. */
export async function scrollOnce(top: boolean, whole: boolean): Promise<{ end: boolean; height: number }> {
  const win = window as any, doc = document as any, root = doc.scrollingElement || doc.documentElement, wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const inner = [...doc.querySelectorAll("*")].filter((el: any) => el !== root && el !== doc.body && el.clientHeight > 100 && el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(win.getComputedStyle(el).overflowY)).sort((a: any, b: any) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0] as any;
  const spots = [root, inner].filter(Boolean), left = (el: any) => el.scrollHeight - (el === root ? win.innerHeight : el.clientHeight) - el.scrollTop;
  if (top) { for (const el of spots) el.scrollTo({ top: 0, behavior: "instant" }); await wait(80); return { end: false, height: 0 }; }
  // whole 이면 끝까지 쭉 내린다. 화면마다 한 프레임을 그려야 보일 때 불러오는 것들이 움직인다.
  const drawn = () => Promise.race([new Promise((done) => win.requestAnimationFrame(() => setTimeout(done, 0))), wait(120)]);
  for (let i = 0; i < (whole ? 60 : 1); i++) {
    const go = spots.filter((el) => left(el) > 2);
    if (!go.length) break;
    for (const el of go) el.scrollBy({ top: (el === root ? win.innerHeight : el.clientHeight) * 0.85, behavior: "instant" });
    await (whole ? drawn() : wait(80));
  }
  return { end: spots.every((el) => left(el) <= 2), height: spots.reduce((n, el) => n + el.scrollHeight, 0) };
}
/* eslint-enable */
